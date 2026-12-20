import { NextRequest, NextResponse } from "next/server";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { getPool } from "@/lib/admin/db";
import { jsonError } from "@/lib/admin/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "moderation.analytics.read");
    const pool = getPool();
    const [reports, resolution, workload, decisions, trends] = await Promise.all([
      pool.query(
        `SELECT category.category_key, category.label,
                count(report.id)::int AS report_count,
                count(report.id) FILTER (WHERE report.status IN ('submitted', 'under_review', 'escalated'))::int AS open_count
         FROM public.platform_admin_moderation_categories category
         LEFT JOIN public.platform_admin_review_reports report
           ON report.category_key = category.category_key
         GROUP BY category.category_key, category.label
         ORDER BY report_count DESC, category.label`,
      ),
      pool.query(
        `SELECT count(*)::int AS completed_cases,
                round(avg(extract(epoch FROM (completed_at - created_at)) / 60)::numeric, 1) AS average_resolution_minutes
         FROM public.platform_admin_moderation_cases
         WHERE status = 'completed' AND completed_at IS NOT NULL`,
      ),
      pool.query(
        `SELECT assigned_admin_user_id, count(*)::int AS open_cases,
                count(*) FILTER (WHERE priority IN ('high', 'urgent'))::int AS priority_cases
         FROM public.platform_admin_moderation_cases
         WHERE status <> 'completed'
         GROUP BY assigned_admin_user_id
         ORDER BY open_cases DESC`,
      ),
      pool.query(
        `SELECT action, count(*)::int AS total,
                count(*) FILTER (WHERE created_at >= now() - interval '30 days')::int AS last_30_days
         FROM public.platform_admin_moderation_decisions
         GROUP BY action ORDER BY total DESC`,
      ),
      pool.query(
        `SELECT date_trunc('week', created_at)::date AS week,
                count(*)::int AS reports
         FROM public.platform_admin_review_reports
         WHERE created_at >= now() - interval '90 days'
         GROUP BY date_trunc('week', created_at)
         ORDER BY week`,
      ),
    ]);
    await recordAdminAction(admin, "moderation.analytics.read", "moderation_analytics");
    const actionCount = (action: string) => Number(decisions.rows.find((row) => row.action === action)?.total ?? 0);
    return NextResponse.json({
      reportCategories: reports.rows,
      resolution: resolution.rows[0],
      moderatorWorkload: workload.rows,
      decisions: decisions.rows,
      weeklyReports: trends.rows,
      summary: {
        pendingReports: reports.rows.reduce((total, row) => total + Number(row.open_count), 0),
        removed: actionCount("remove"),
        restored: actionCount("restore"),
      },
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return jsonError(error, "Unable to load moderation analytics.");
  }
}
