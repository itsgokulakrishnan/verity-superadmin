import { NextRequest, NextResponse } from "next/server";
import { getPool } from "@/lib/admin/db";
import { recordAdminAction, requireAdminPermission } from "@/lib/admin/auth";
import { jsonError } from "@/lib/admin/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "notifications.analytics.read");
    const rawDays = request.nextUrl.searchParams.get("days");
    const days = rawDays && /^\d+$/.test(rawDays) ? Math.min(Number(rawDays), 365) : 90;
    const pool = getPool();
    const [summary, categories, priorities, trends, campaigns, workloads] = await Promise.all([
      pool.query(
        `WITH activity AS (
           SELECT 'consumer'::text AS platform, category, priority, delivery_status,
                  CASE WHEN read_at IS NULL THEN false ELSE true END AS is_read, created_at
           FROM public.consumer_account_notifications
           UNION ALL
           SELECT 'business', notification.category, notification.priority,
                  notification.delivery_status, read_state.read_at IS NOT NULL, notification.created_at
           FROM public.workspace_notifications notification
           JOIN public.workspace_memberships member
             ON member.workspace_id = notification.workspace_id
            AND member.status = 'active'
            AND (notification.recipient_user_id IS NULL OR notification.recipient_user_id = member.user_id)
           LEFT JOIN public.workspace_notification_reads read_state
             ON read_state.notification_id = notification.id AND read_state.user_id = member.user_id
           UNION ALL
           SELECT 'administrator', category, priority, delivery_status,
                  read_at IS NOT NULL, created_at
           FROM public.platform_admin_notifications
         )
         SELECT count(*)::int AS generated,
                count(*) FILTER (WHERE delivery_status = 'delivered')::int AS delivered,
                count(*) FILTER (WHERE is_read)::int AS read,
                count(*) FILTER (WHERE delivery_status = 'failed')::int AS failed,
                count(*) FILTER (WHERE created_at >= now() - ($1::int * interval '1 day'))::int AS recent`,
        [days],
      ),
      pool.query(
        `SELECT category, count(*)::int AS total,
                count(*) FILTER (WHERE delivery_status = 'delivered')::int AS delivered,
                count(*) FILTER (WHERE delivery_status = 'failed')::int AS failed
         FROM (
           SELECT category, delivery_status FROM public.consumer_account_notifications
           UNION ALL
           SELECT notification.category, notification.delivery_status
           FROM public.workspace_notifications notification
           JOIN public.workspace_memberships member
             ON member.workspace_id = notification.workspace_id
            AND member.status = 'active'
            AND (notification.recipient_user_id IS NULL OR notification.recipient_user_id = member.user_id)
           UNION ALL SELECT category, delivery_status FROM public.platform_admin_notifications
         ) activity
         GROUP BY category ORDER BY total DESC, category`,
      ),
      pool.query(
        `SELECT priority, count(*)::int AS total
         FROM (
           SELECT priority FROM public.consumer_account_notifications
           UNION ALL
           SELECT notification.priority
           FROM public.workspace_notifications notification
           JOIN public.workspace_memberships member
             ON member.workspace_id = notification.workspace_id
            AND member.status = 'active'
            AND (notification.recipient_user_id IS NULL OR notification.recipient_user_id = member.user_id)
           UNION ALL SELECT priority FROM public.platform_admin_notifications
         ) activity
         GROUP BY priority ORDER BY
           CASE priority WHEN 'urgent' THEN 1 WHEN 'high' THEN 2
                         WHEN 'normal' THEN 3 ELSE 4 END`,
      ),
      pool.query(
        `SELECT date_trunc('week', created_at)::date::text AS week,
                count(*)::int AS generated,
                count(*) FILTER (WHERE delivery_status = 'delivered')::int AS delivered,
                count(*) FILTER (WHERE delivery_status = 'failed')::int AS failed
         FROM (
           SELECT created_at, delivery_status FROM public.consumer_account_notifications
           UNION ALL
           SELECT notification.created_at, notification.delivery_status
           FROM public.workspace_notifications notification
           JOIN public.workspace_memberships member
             ON member.workspace_id = notification.workspace_id
            AND member.status = 'active'
            AND (notification.recipient_user_id IS NULL OR notification.recipient_user_id = member.user_id)
           UNION ALL SELECT created_at, delivery_status FROM public.platform_admin_notifications
         ) activity
         WHERE created_at >= now() - ($1::int * interval '1 day')
         GROUP BY 1 ORDER BY 1`,
        [days],
      ),
      pool.query(
        `SELECT campaign.id::text, campaign.name, campaign.audience, campaign.category,
                campaign.status, campaign.created_at,
                COALESCE(sum(run.targeted_count), 0)::int AS targeted,
                COALESCE(sum(run.delivered_count), 0)::int AS delivered,
                COALESCE(sum(run.suppressed_count), 0)::int AS suppressed,
                COALESCE(sum(run.failed_count), 0)::int AS failed
         FROM public.platform_notification_campaigns campaign
         LEFT JOIN public.platform_notification_campaign_runs run ON run.campaign_id = campaign.id
         GROUP BY campaign.id
         ORDER BY campaign.created_at DESC
         LIMIT 50`,
      ),
      pool.query(
        `SELECT membership.role, count(DISTINCT membership.user_id)::int AS active_admins,
                count(notification.id) FILTER (WHERE notification.read_at IS NULL)::int AS unread_notifications
         FROM public.platform_admin_memberships membership
         LEFT JOIN public.platform_admin_notifications notification
           ON notification.user_id = membership.user_id
         WHERE membership.status = 'active'
         GROUP BY membership.role
         ORDER BY membership.role`,
      ),
    ]);
    await recordAdminAction(admin, "notifications.analytics.read", "platform_notifications", { days });
    return NextResponse.json({
      days,
      summary: summary.rows[0],
      categories: categories.rows,
      priorities: priorities.rows,
      trends: trends.rows,
      campaigns: campaigns.rows,
      staffWorkload: workloads.rows,
      generatedAt: new Date().toISOString(),
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return jsonError(error, "Unable to calculate notification analytics.");
  }
}
