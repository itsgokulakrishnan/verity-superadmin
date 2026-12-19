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
    if (!["under_review", "approved", "rejected"].includes(status) || reason.length < 5 || reason.length > 2000) {
      return NextResponse.json({ error: "Provide a valid appeal status and reason." }, { status: 400 });
    }

    client = await getPool().connect();
    await client.query("BEGIN");
    const result = await client.query(
      `SELECT id, workspace_id, status FROM public.business_account_appeals WHERE id = $1 FOR UPDATE`,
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
    if (status === "approved") {
      await client.query(
        `UPDATE public.business_workspaces SET status = 'active', updated_at = now()
         WHERE id = $1`,
        [appeal.workspace_id],
      );
      await client.query(
        `INSERT INTO public.workspace_notifications
           (workspace_id, recipient_user_id, category, title, body, status)
         SELECT $1, owner_user_id, 'account', 'Business account reinstated', $2, 'unread'
         FROM public.business_workspaces WHERE id = $1 AND owner_user_id IS NOT NULL`,
        [appeal.workspace_id, `Your account appeal was approved. Reason: ${reason}`],
      );
    }
    await client.query(
      `UPDATE public.business_account_appeals
       SET status = $1, decision_reason = $2, reviewed_by = $3,
           reviewed_at = now(), updated_at = now()
       WHERE id = $4`,
      [status, reason, admin.id, id],
    );
    await client.query(
      `INSERT INTO public.business_account_appeal_history
         (appeal_id, actor_user_id, event_type, from_status, to_status, reason)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, admin.id, status, appeal.status, status, reason],
    );
    await recordAdminAction(admin, `business.account_appeal.${status}`, "business_account_appeal", {
      appealId: Number(id),
      workspaceId: String(appeal.workspace_id),
      reason,
    }, client);
    await client.query("COMMIT");
    return NextResponse.json({ updated: true, status });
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
