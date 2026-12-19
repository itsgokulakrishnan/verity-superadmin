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
    const admin = await requireAdminPermission(request, "businesses.verification.manage");
    const { id } = await context.params;
    if (!/^\d+$/.test(id)) return NextResponse.json({ error: "Invalid verification identifier." }, { status: 400 });
    const body: unknown = await request.json();
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return NextResponse.json({ error: "A verification decision is required." }, { status: 400 });
    }
    const data = body as Record<string, unknown>;
    const status = typeof data.status === "string" ? data.status : "";
    const reason = typeof data.reason === "string" ? data.reason.trim() : "";
    const informationRequested = typeof data.informationRequested === "string"
      ? data.informationRequested.trim()
      : "";
    const assignee = typeof data.assignedAdminUserId === "string" ? data.assignedAdminUserId : null;
    const expiresAt = typeof data.expiresAt === "string" ? new Date(data.expiresAt) : null;
    if (!["under_review", "information_requested", "rejected", "approved"].includes(status) ||
        reason.length < 5 || reason.length > 2000 ||
        (status === "information_requested" && (informationRequested.length < 5 || informationRequested.length > 2000)) ||
        (status === "approved" && (!expiresAt || Number.isNaN(expiresAt.valueOf()) || expiresAt <= new Date()))) {
      return NextResponse.json({ error: "Provide a valid verification status, reason, and expiry for approval." }, { status: 400 });
    }
    if (status === "approved" && !(await checkEvidenceStorageHealth())) {
      return NextResponse.json(
        { error: "Verification approval is disabled until both R2 buckets and the malware scanner pass the live health check." },
        { status: 409 },
      );
    }

    client = await getPool().connect();
    await client.query("BEGIN");
    const result = await client.query(
      `SELECT id, workspace_id, status, method, payload FROM public.business_verifications
       WHERE id = $1 FOR UPDATE`,
      [id],
    );
    if (!result.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Verification request not found." }, { status: 404 });
    }
    const verification = result.rows[0];
    if (["approved", "rejected", "expired"].includes(verification.status)) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "This verification request already has a final decision." }, { status: 409 });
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
    const gstin = typeof verification.payload?.reference === "string"
      ? verification.payload.reference.trim().toUpperCase()
      : "";
    if (status === "approved" && verification.method === "gstin" &&
        !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gstin)) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "The stored GSTIN reference is invalid; request resubmission before approval." }, { status: 409 });
    }
    if (status === "approved") {
      if (!expiresAt) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "A valid verification expiry is required for approval." }, { status: 400 });
      }
      if (!["document", "gstin"].includes(verification.method)) {
        await client.query("ROLLBACK");
        return NextResponse.json(
          { error: "Email and domain verification remain disabled until a real verification challenge is configured." },
          { status: 409 },
        );
      }
      const company = await client.query(
        `SELECT id, verified, verification_expires_at FROM public.companies
         WHERE workspace_id = $1 AND claimed = true
         FOR UPDATE`,
        [verification.workspace_id],
      );
      if (company.rowCount !== 1) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "A single claimed business listing must be linked to this workspace first." }, { status: 409 });
      }
      if (company.rows[0].verified &&
          (!company.rows[0].verification_expires_at || company.rows[0].verification_expires_at > new Date())) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "The linked business identity is already verified and has not expired." }, { status: 409 });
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
         WHERE business_verification_id = $1
           AND evidence_kind = 'business_verification'`,
        [id],
      );
      if (evidence.rows[0].reviewed_count < 1 || evidence.rows[0].pending_count > 0) {
        await client.query("ROLLBACK");
        return NextResponse.json(
          { error: "At least one clean business document must have an administrative review record, and no evidence upload may be pending." },
          { status: 409 },
        );
      }
      await client.query(
        `UPDATE public.companies
         SET verified = true, verified_at = now(), verification_expires_at = $2,
             gstin = CASE WHEN $3 = 'gstin' THEN upper($4) ELSE gstin END,
             updated_at = now()
         WHERE id = $1`,
        [
          company.rows[0].id,
          expiresAt,
          verification.method,
          gstin,
        ],
      );
      const owner = await client.query(
        `SELECT owner_user_id FROM public.business_workspaces WHERE id = $1`,
        [verification.workspace_id],
      );
      await client.query(
        `INSERT INTO public.workspace_notifications
           (workspace_id, recipient_user_id, category, title, body)
         VALUES ($1, $2, 'business_verification', 'Business identity verification approved', $3)`,
        [verification.workspace_id, owner.rows[0]?.owner_user_id || null, `Business verification request ${id} was approved until ${expiresAt.toISOString()}.`],
      );
    }
    await client.query(
      `UPDATE public.business_verifications
       SET status = $1, rejection_reason = CASE WHEN $1 = 'rejected' THEN $2 ELSE NULL END,
           decision_reason = $2, information_requested = NULLIF($3, ''),
           assigned_admin_user_id = COALESCE($4, assigned_admin_user_id),
           reviewed_by = $5, reviewed_at = now(), updated_at = now()
       WHERE id = $6`,
      [status, reason, status === "information_requested" ? informationRequested : "", assignee, admin.id, id],
    );
    await client.query(
      `INSERT INTO public.business_verification_history
         (verification_id, actor_user_id, event_type, from_status, to_status, reason)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, admin.id, status, verification.status, status, status === "information_requested" ? informationRequested : reason],
    );
    await recordAdminAction(admin, `business.verification.${status}`, "business_verification", {
      verificationId: Number(id),
      workspaceId: String(verification.workspace_id),
      method: verification.method,
      reason,
    }, client);
    await client.query("COMMIT");
    return NextResponse.json({ updated: true, status });
  } catch (error) {
    if (client) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Business verification rollback failed:", rollbackError);
      }
    }
    return jsonError(error, "Unable to update business verification.");
  } finally {
    client?.release();
  }
}
