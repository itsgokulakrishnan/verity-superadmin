import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { getPool } from "@/lib/admin/db";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { jsonError } from "@/lib/admin/http";
import { checkEvidenceStorageHealth } from "@/lib/admin/evidence-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const admin = await requireAdminPermission(request, "businesses.claims.manage");
    const { id } = await context.params;
    if (!/^\d+$/.test(id)) return NextResponse.json({ error: "Invalid claim identifier." }, { status: 400 });
    const body: unknown = await request.json();
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return NextResponse.json({ error: "A claim decision is required." }, { status: 400 });
    }
    const data = body as Record<string, unknown>;
    const status = typeof data.status === "string" ? data.status : "";
    const reason = typeof data.reason === "string" ? data.reason.trim() : "";
    const informationRequested = typeof data.informationRequested === "string"
      ? data.informationRequested.trim()
      : "";
    const assignee = typeof data.assignedAdminUserId === "string" ? data.assignedAdminUserId : null;
    if (!["under_review", "information_requested", "disputed", "rejected", "approved"].includes(status) ||
        reason.length < 5 || reason.length > 2000 ||
        (status === "information_requested" && (informationRequested.length < 5 || informationRequested.length > 2000))) {
      return NextResponse.json({ error: "Provide a valid claim status and reason." }, { status: 400 });
    }
    if (status === "approved" && !(await checkEvidenceStorageHealth())) {
      return NextResponse.json(
        { error: "Claim approval is disabled until both R2 buckets and the malware scanner pass the live health check." },
        { status: 409 },
      );
    }

    client = await getPool().connect();
    await client.query("BEGIN");
    const result = await client.query(
      `SELECT id, company_id, workspace_id, requester_user_id, status FROM public.business_claims
       WHERE id = $1 AND company_id IS NOT NULL FOR UPDATE`,
      [id],
    );
    if (!result.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Business claim not found." }, { status: 404 });
    }
    const claim = result.rows[0];
    if (["approved", "rejected", "withdrawn", "transferred"].includes(claim.status)) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "This claim already has a final decision." }, { status: 409 });
    }
    if (assignee) {
      const activeAdmin = await client.query(
        `SELECT 1 FROM public.platform_admin_memberships WHERE user_id = $1 AND status = 'active'`,
        [assignee],
      );
      if (!activeAdmin.rowCount) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "The selected administrator is not active." }, { status: 400 });
      }
    }
    if (status === "approved") {
      if (!claim.workspace_id) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "This claim is not linked to an active business workspace." }, { status: 409 });
      }
      const company = await client.query(
        `SELECT id, claimed, workspace_id FROM public.companies WHERE id = $1 FOR UPDATE`,
        [claim.company_id],
      );
      if (!company.rowCount || company.rows[0].claimed || company.rows[0].workspace_id) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "This listing is already claimed or unavailable." }, { status: 409 });
      }
      const workspace = await client.query(
        `SELECT id FROM public.business_workspaces WHERE id = $1 AND status = 'active'`,
        [claim.workspace_id],
      );
      if (!workspace.rowCount) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "The claimant workspace is not active." }, { status: 409 });
      }
      const competing = await client.query(
        `SELECT id FROM public.business_claims
         WHERE company_id = $1 AND id <> $2
           AND status IN ('submitted', 'under_review', 'resubmitted', 'information_requested', 'disputed')
         LIMIT 1`,
        [claim.company_id, id],
      );
      if (competing.rowCount) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Resolve competing ownership claims before approving this claim." }, { status: 409 });
      }
      const evidence = await client.query(
        `SELECT count(*) FILTER (
                  WHERE storage_status = 'available' AND scan_status = 'clean'
                    AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL
                    AND (retention_expires_at > now() OR legal_hold)
                )::int AS reviewed_count,
                count(*) FILTER (
                  WHERE storage_status IN ('awaiting_upload', 'pending_scan', 'scanning')
                )::int AS pending_count
         FROM public.platform_evidence_objects
         WHERE business_claim_id = $1 AND evidence_kind = 'business_claim'`,
        [id],
      );
      if (evidence.rows[0].reviewed_count < 1 || evidence.rows[0].pending_count > 0) {
        await client.query("ROLLBACK");
        return NextResponse.json(
          { error: "At least one clean ownership document must have an administrative review record, and no evidence upload may be pending." },
          { status: 409 },
        );
      }
      await client.query(
        `UPDATE public.companies
         SET claimed = true, workspace_id = $2, claimed_at = now(), updated_at = now()
         WHERE id = $1`,
        [claim.company_id, claim.workspace_id],
      );
      await client.query(
        `INSERT INTO public.workspace_notifications
           (workspace_id, recipient_user_id, category, title, body)
         VALUES ($1, $2, 'business_claim', 'Business claim approved', $3)`,
        [claim.workspace_id, claim.requester_user_id, `Ownership claim ${id} was approved. Business identity verification remains separate.`],
      );
    }
    await client.query(
      `UPDATE public.business_claims
       SET status = $1, decision_reason = $2, information_requested = NULLIF($3, ''),
           assigned_admin_user_id = COALESCE($4, assigned_admin_user_id),
           reviewed_by = $5, reviewed_at = now(), updated_at = now()
       WHERE id = $6`,
      [status, reason, status === "information_requested" ? informationRequested : "", assignee, admin.id, id],
    );
    await client.query(
      `INSERT INTO public.business_claim_history
         (claim_id, actor_user_id, event_type, from_status, to_status, reason)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, admin.id, status, claim.status, status, status === "information_requested" ? informationRequested : reason],
    );
    await recordAdminAction(admin, `business.claim.${status}`, "business_claim", {
      claimId: Number(id),
      companyId: claim.company_id,
      reason,
    }, client);
    await client.query("COMMIT");
    return NextResponse.json({ updated: true, status });
  } catch (error) {
    if (client) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Business claim rollback failed:", rollbackError);
      }
    }
    return jsonError(error, "Unable to update the business claim.");
  } finally {
    client?.release();
  }
}
