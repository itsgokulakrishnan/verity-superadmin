import { NextRequest, NextResponse } from "next/server";
import { getPool } from "@/lib/admin/db";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { jsonError } from "@/lib/admin/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "businesses.account.manage");
    const status = request.nextUrl.searchParams.get("status");
    const values: string[] = [];
    const where = status && status !== "all"
      ? `WHERE appeal.status = $${values.push(status)}`
      : "";
    const result = await getPool().query(
      `SELECT appeal.id, appeal.workspace_id::text, appeal.requester_user_id,
              appeal.reason, appeal.status, appeal.assigned_admin_user_id,
              appeal.decision_reason, appeal.created_at, appeal.updated_at,
              appeal.reviewed_at, workspace.name AS workspace_name,
              company.id AS company_id, company.slug AS company_slug,
              company.name AS company_name
       FROM public.business_account_appeals appeal
       JOIN public.business_workspaces workspace ON workspace.id = appeal.workspace_id
       LEFT JOIN public.companies company ON company.workspace_id = workspace.id
       ${where}
       ORDER BY CASE WHEN appeal.status IN ('submitted', 'under_review') THEN 0 ELSE 1 END,
                appeal.created_at DESC
       LIMIT 250`,
      values,
    );
    await recordAdminAction(admin, "business.account_appeals.read", "business_account_appeals", {
      resultCount: result.rowCount ?? 0,
    });
    return NextResponse.json({ appeals: result.rows }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return jsonError(error, "Unable to load business account appeals.");
  }
}
