import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { getPool } from "@/lib/admin/db";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { jsonError } from "@/lib/admin/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const admin = await requireAdminPermission(request, "businesses.account.manage");
    const { id } = await context.params;
    if (!/^\d+$/.test(id)) return NextResponse.json({ error: "Invalid appeal identifier." }, { status: 400 });
    const body: unknown = await request.json();
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return NextResponse.json({ error: "An appeal decision is required." }, { status: 400 });
    }
    const data = body as Record<string, unknown>;
    const status = typeof data.status === "string" ? data.status : "";
    const reason = typeof data.reason === "string" ? data.reason.trim() : "";
    if (!["under_review", "awaiting_information", "escalated", "approved", "rejected"].includes(status) ||
        reason.length < 5 || reason.length > 2000) {
      return NextResponse.json({ error: "Provide a valid appeal status and reason." }, { status: 400 });
    }

    client = await getPool().connect();
    await client.query("BEGIN");
    const result = await client.query(
      `SELECT appeal.id, appeal.workspace_id, appeal.status,
              appeal.assigned_admin_user_id,
              COALESCE(appeal.original_decision_by, original_decision.actor_user_id) AS original_decision_by
       FROM public.business_account_appeals appeal
       LEFT JOIN LATERAL (
         SELECT id FROM public.companies
         WHERE workspace_id = appeal.workspace_id ORDER BY id LIMIT 1
       ) company ON true
       LEFT JOIN LATERAL (
         SELECT actor_user_id FROM public.platform_admin_audit_logs
         WHERE resource = 'business'
           AND metadata->>'companyId' = company.id::text
           AND action IN ('business.account.suspended', 'business.account.archived')
         ORDER BY created_at DESC LIMIT 1
       ) original_decision ON true
       WHERE appeal.id = $1 FOR UPDATE OF appeal`,
      [id],
    );
    if (!result.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Business account appeal not found." }, { status: 404 });
    }
    const appeal = result.rows[0];
    if (["approved", "rejected"].includes(appeal.status)) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "This appeal already has a final decision." }, { status: 409 });
    }
    if (["approved", "rejected"].includes(status) &&
        appeal.assigned_admin_user_id !== admin.id) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Assign this appeal to yourself as an independent reviewer before deciding it." }, { status: 409 });
    }
    if (["approved", "rejected"].includes(status) && !appeal.original_decision_by) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "The original account decision-maker cannot be verified; escalate this appeal for records review." }, { status: 409 });
    }
    if (["approved", "rejected"].includes(status) &&
        appeal.original_decision_by && appeal.original_decision_by === admin.id) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "The original decision-maker cannot review this appeal." }, { status: 409 });
    }
    if (status === "approved") {
      const restored = await client.query(
        `UPDATE public.business_workspaces SET status = 'active', updated_at = now()
         WHERE id = $1`,
        [appeal.workspace_id],
      );
      if (!restored.rowCount) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "The business account could not be restored." }, { status: 409 });
      }
    }
    await client.query(
      `UPDATE public.business_account_appeals
       SET status = $1, decision_reason = CASE
             WHEN $1 IN ('approved', 'rejected') THEN $2 ELSE decision_reason END,
           reviewed_by = CASE WHEN $1 IN ('approved', 'rejected') THEN $3 ELSE reviewed_by END,
           reviewed_at = CASE WHEN $1 IN ('approved', 'rejected') THEN now() ELSE reviewed_at END,
           independent_reviewer_user_id = CASE WHEN $1 IN ('approved', 'rejected') THEN $3 ELSE independent_reviewer_user_id END,
           updated_at = now()
       WHERE id = $4`,
      [status, reason, admin.id, id],
    );
    await client.query(
      `INSERT INTO public.business_account_appeal_history
         (appeal_id, actor_user_id, event_type, from_status, to_status, reason)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, admin.id, status, appeal.status, status, reason],
    );
    await client.query(
      `INSERT INTO public.platform_admin_appeal_events
         (appeal_type, appeal_id, actor_user_id, event_type, from_status, to_status, reason)
       VALUES ('business_account', $1, $2, $3, $4, $5, $6)`,
      [id, admin.id, status, appeal.status, status, reason],
    );
    await client.query(
      `INSERT INTO public.workspace_notifications
         (workspace_id, recipient_user_id, category, title, body, status)
       SELECT $1, owner_user_id, 'account', 'Business account appeal updated', $2, 'unread'
       FROM public.business_workspaces WHERE id = $1 AND owner_user_id IS NOT NULL`,
      [
        appeal.workspace_id,
        status === "approved"
          ? `Your account appeal was approved and account access was restored. Reason: ${reason}`
          : `Your account appeal was ${status.replaceAll("_", " ")}. Reason: ${reason}`,
      ],
    );
    await recordAdminAction(admin, `business.account_appeal.${status}`, "business_account_appeal", {
      appealId: Number(id),
      workspaceId: String(appeal.workspace_id),
      reason,
    }, client);
    await client.query("COMMIT");
    return NextResponse.json({ updated: true, status, businessNotified: true, customerNotified: false });
  } catch (error) {
    if (client) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Business appeal rollback failed:", rollbackError);
      }
    }
    return jsonError(error, "Unable to update the business appeal.");
  } finally {
    client?.release();
  }
}
