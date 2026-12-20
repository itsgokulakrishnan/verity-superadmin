import { NextRequest, NextResponse } from "next/server";
import { getPool } from "@/lib/admin/db";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { hasAdminPermission } from "@/lib/admin/permissions";
import { jsonError } from "@/lib/admin/http";
import { parseCustomerPage } from "@/lib/admin/customer-directory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const statuses = ["pending", "investigating", "awaiting_information", "resolved", "closed", "escalated"] as const;
const priorities = ["low", "normal", "high", "urgent"] as const;

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "customer_issues.read");
    const canReadReporter = hasAdminPermission(admin.role, "customers.pii.read");
    const params = request.nextUrl.searchParams;
    const values: unknown[] = [canReadReporter];
    const clauses = ["true"];
    const add = (clause: (placeholder: string) => string, value: unknown) => {
      values.push(value);
      clauses.push(clause(`$${values.length}`));
    };
    const query = params.get("q")?.trim().slice(0, 120);
    if (query) {
      values.push(`%${query}%`);
      clauses.push(`(
        issue.summary ILIKE $${values.length}
        OR issue.category ILIKE $${values.length}
        OR workspace.name ILIKE $${values.length}
        OR review.title ILIKE $${values.length}
        OR review.body ILIKE $${values.length}
        OR (CASE WHEN $1::boolean THEN COALESCE(issue.reporter_name, '') ELSE '' END) ILIKE $${values.length}
        OR issue.id::text = $${values.length + 1}
      )`);
      values.push(query);
    }
    const status = params.get("status");
    if (statuses.includes(status as (typeof statuses)[number])) {
      add((placeholder) => `admin_case.status = ${placeholder}`, status);
    }
    const priority = params.get("priority");
    if (priorities.includes(priority as (typeof priorities)[number])) {
      add((placeholder) => `admin_case.priority = ${placeholder}`, priority);
    }
    const page = parseCustomerPage(params.get("page"), 1);
    const pageSize = Math.min(100, parseCustomerPage(params.get("pageSize"), 25));
    const where = clauses.join(" AND ");
    const base = `FROM public.platform_admin_customer_issue_cases admin_case
      JOIN public.customer_issues issue ON issue.id = admin_case.issue_id
      JOIN public.business_workspaces workspace ON workspace.id = issue.workspace_id
      LEFT JOIN public.business_reviews review
        ON review.workspace_id = issue.workspace_id AND review.id = issue.business_review_id`;
    const pool = getPool();
    const [count, records, stats] = await Promise.all([
      pool.query<{ total: string }>(`SELECT count(*)::text AS total ${base} WHERE ${where}`, values),
      pool.query(
        `SELECT admin_case.id::text AS case_id, issue.id::text AS issue_id,
                issue.workspace_id::text AS workspace_id, workspace.name AS business_name,
                CASE WHEN $1::boolean THEN issue.reporter_name ELSE NULL END AS reporter_name,
                issue.summary, issue.category, issue.priority AS business_priority,
                issue.status AS business_status, issue.assigned_user_id AS business_assignee,
                issue.due_at AS business_due_at, issue.business_resolved_at,
                issue.customer_confirmed_at, issue.reopened_at,
                admin_case.status, admin_case.priority, admin_case.assigned_admin_user_id,
                admin_case.due_at, admin_case.created_at, admin_case.updated_at,
                review.id::text AS business_review_id, review.title AS review_title,
                review.rating, review.moderation_status AS review_visibility
         ${base} WHERE ${where}
         ORDER BY CASE admin_case.priority
                    WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
                  COALESCE(admin_case.due_at, issue.created_at) ASC, issue.created_at DESC
         LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
        [...values, pageSize, (page - 1) * pageSize],
      ),
      pool.query(
        `SELECT count(*) FILTER (WHERE status NOT IN ('resolved', 'closed'))::int AS open,
                count(*) FILTER (WHERE status = 'investigating')::int AS investigating,
                count(*) FILTER (WHERE status = 'awaiting_information')::int AS awaiting_information,
                count(*) FILTER (WHERE status = 'escalated')::int AS escalated,
                count(*) FILTER (WHERE status = 'resolved')::int AS resolved
         FROM public.platform_admin_customer_issue_cases`,
      ),
    ]);
    await recordAdminAction(admin, "customer_issues.directory.read", "customer_issue_cases", {
      resultCount: records.rowCount ?? 0,
      page,
    });
    const total = Number(count.rows[0]?.total ?? 0);
    return NextResponse.json({
      issues: records.rows,
      stats: stats.rows[0],
      pagination: { page, pageSize, total, pageCount: Math.ceil(total / pageSize) },
      resolutionNotice: "Business resolution and customer confirmation are shown as separate source records; Admin actions never set customer confirmation.",
      customerNotifications: "Customer accounts and notification channels are not available; no customer notification is sent.",
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return jsonError(error, "Unable to load customer issue cases.");
  }
}
