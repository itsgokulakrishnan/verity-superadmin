import { NextRequest, NextResponse } from "next/server";
import { getPool } from "@/lib/admin/db";
import {
  recordAdminAction,
  requireAdminPermission,
} from "@/lib/admin/auth";
import { jsonError } from "@/lib/admin/http";
import { hasAdminPermission } from "@/lib/admin/permissions";
import {
  processDueNotificationCampaigns,
  safeNotificationPath,
} from "@/lib/admin/notifications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function boundedInteger(value: string | null, fallback: number, max: number): number {
  if (!value || !/^\d+$/.test(value)) return fallback;
  return Math.min(Number(value), max);
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "notifications.read");
    const params = request.nextUrl.searchParams;
    const mine = params.get("scope") === "mine";
    const page = boundedInteger(params.get("page"), 1, 100000);
    const pageSize = boundedInteger(params.get("pageSize"), 25, 100);
    const filterValues: unknown[] = [];
    const filters: string[] = [];
    const platform = params.get("platform");
    const category = params.get("category")?.trim();
    const priority = params.get("priority");
    const status = params.get("status");
    const query = params.get("q")?.trim().slice(0, 100);

    if (platform && ["consumer", "business", "administrator"].includes(platform)) {
      filterValues.push(platform);
      filters.push(`activity.platform = $${filterValues.length}`);
    }
    if (category) {
      filterValues.push(category.slice(0, 80));
      filters.push(`activity.category = $${filterValues.length}`);
    }
    if (priority && ["low", "normal", "high", "urgent"].includes(priority)) {
      filterValues.push(priority);
      filters.push(`activity.priority = $${filterValues.length}`);
    }
    if (status && ["read", "unread", "archived"].includes(status)) {
      filterValues.push(status);
      filters.push(`activity.read_status = $${filterValues.length}`);
    }
    const canReadPii = hasAdminPermission(admin.role, "notifications.pii.read");
    if (query) {
      filterValues.push(`%${query}%`);
      filters.push(
        `(activity.title ILIKE $${filterValues.length}
          OR (${canReadPii ? "true" : "false"}::boolean AND activity.body ILIKE $${filterValues.length}))`,
      );
    }
    if (mine) {
      filters.push("activity.platform = 'administrator'");
      filterValues.push(admin.id);
      filters.push(`activity.recipient_user_id = $${filterValues.length}`);
    }

    const itemsWhere = filters.length
      ? `WHERE ${filters.map((filter) => filter.replace(/\$(\d+)/g, (_match, index: string) => `$${Number(index) + 1}`)).join(" AND ")}`
      : "";
    const pageSizeIndex = filterValues.length + 2;
    const offsetIndex = filterValues.length + 3;
    const pool = getPool();
    const summaryQuery = mine
      ? pool.query(
          `SELECT count(*)::int AS total,
                  count(*) FILTER (WHERE read_at IS NULL)::int AS unread,
                  count(*) FILTER (WHERE delivery_status = 'failed')::int AS failed
           FROM public.platform_admin_notifications
           WHERE user_id = $1`,
          [admin.id],
        )
      : pool.query(
          `WITH activity AS (
             SELECT delivery_status,
                    CASE WHEN read_at IS NULL THEN 'unread' ELSE 'read' END AS read_status
             FROM public.consumer_account_notifications
             UNION ALL
             SELECT delivery_status,
                    CASE WHEN status = 'archived' THEN 'archived'
                         WHEN status = 'read' THEN 'read' ELSE 'unread' END
             FROM public.workspace_notifications
             UNION ALL
             SELECT delivery_status,
                    CASE WHEN read_at IS NULL THEN 'unread' ELSE 'read' END
             FROM public.platform_admin_notifications
           )
           SELECT count(*)::int AS total,
                  count(*) FILTER (WHERE read_status = 'unread')::int AS unread,
                  count(*) FILTER (WHERE delivery_status = 'failed')::int AS failed
           FROM activity`,
        );
    const [items, total, categories] = await Promise.all([
      pool.query(
        `WITH activity AS (
           SELECT notification.id::text AS id, 'consumer'::text AS platform,
                  notification.category, notification.title, notification.body,
                  notification.priority, notification.delivery_status,
                  CASE WHEN notification.read_at IS NULL THEN 'unread' ELSE 'read' END AS read_status,
                  1::bigint AS recipient_count,
                  CASE WHEN notification.read_at IS NULL THEN 0 ELSE 1 END::bigint AS read_count,
                  notification.campaign_id::text, notification.created_at,
                  notification.resource_path AS href,
                  notification.user_id AS recipient_user_id
           FROM public.consumer_account_notifications notification
           UNION ALL
           SELECT notification.id::text, 'business'::text, notification.category,
                  notification.title, notification.body, notification.priority,
                  notification.delivery_status,
                  CASE
                    WHEN notification.status = 'archived' THEN 'archived'
                    WHEN COALESCE(recipients.recipient_count, 0) > 0
                     AND recipients.read_count = recipients.recipient_count THEN 'read'
                    ELSE 'unread'
                  END,
                  COALESCE(recipients.recipient_count, 0),
                  COALESCE(recipients.read_count, 0),
                  notification.campaign_id::text, notification.created_at,
                  notification.href,
                  notification.recipient_user_id
           FROM public.workspace_notifications notification
           LEFT JOIN LATERAL (
             SELECT count(*)::bigint AS recipient_count,
                    count(*) FILTER (WHERE read_state.read_at IS NOT NULL)::bigint AS read_count
             FROM public.workspace_memberships member
             LEFT JOIN public.workspace_notification_reads read_state
               ON read_state.notification_id = notification.id
              AND read_state.user_id = member.user_id
             WHERE member.workspace_id = notification.workspace_id
               AND member.status = 'active'
               AND (notification.recipient_user_id IS NULL
                    OR notification.recipient_user_id = member.user_id)
           ) recipients ON true
           UNION ALL
           SELECT notification.id::text, 'administrator'::text, notification.category,
                  notification.title, notification.body, notification.priority,
                  notification.delivery_status,
                  CASE WHEN notification.read_at IS NULL THEN 'unread' ELSE 'read' END,
                  1::bigint,
                  CASE WHEN notification.read_at IS NULL THEN 0 ELSE 1 END::bigint,
                  notification.campaign_id::text, notification.created_at,
                  notification.href,
                  notification.user_id
           FROM public.platform_admin_notifications notification
         )
         SELECT activity.id, activity.platform, activity.category, activity.title,
                CASE WHEN $1::boolean THEN activity.body ELSE NULL END AS body,
                activity.priority, activity.delivery_status, activity.read_status,
                activity.recipient_count::int, activity.read_count::int,
                activity.campaign_id, activity.created_at, activity.href,
                (NOT $1::boolean AND activity.body <> '') AS body_hidden,
                count(*) OVER()::int AS total_count
         FROM activity
         ${itemsWhere}
         ORDER BY activity.created_at DESC, activity.platform, activity.id DESC
         LIMIT $${pageSizeIndex} OFFSET $${offsetIndex}`,
        [canReadPii, ...filterValues, pageSize, (page - 1) * pageSize],
      ),
      summaryQuery,
      pool.query(
        `SELECT category, label, audience, purpose, mandatory, default_enabled
         FROM public.platform_notification_categories
         WHERE active = true
         ORDER BY purpose, label`,
      ),
    ]);

    await recordAdminAction(admin, "notifications.directory.read", "platform_notifications", {
      resultCount: items.rowCount ?? 0,
      page,
    });
    return NextResponse.json({
      items: items.rows.map((item) => ({
        ...item,
        href: safeNotificationPath(item.href) ?? "/admin/notifications",
      })),
      categories: categories.rows,
      pagination: {
        page,
        pageSize,
        total: Number(items.rows[0]?.total_count ?? 0),
        unread: Number(total.rows[0]?.unread ?? 0),
        failed: Number(total.rows[0]?.failed ?? 0),
      },
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return jsonError(error, "Unable to load platform notifications.");
  }
}

export async function PATCH(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "notifications.read");
    const body: unknown = await request.json();
    if (
      typeof body !== "object" || body === null || Array.isArray(body) ||
      !("notificationId" in body) || typeof body.notificationId !== "string" ||
      !/^\d+$/.test(body.notificationId)
    ) {
      return NextResponse.json({ error: "Choose a valid administrator notification." }, { status: 400 });
    }
    const result = await getPool().query(
      `UPDATE public.platform_admin_notifications
       SET read_at = COALESCE(read_at, now())
       WHERE id = $1 AND user_id = $2
       RETURNING id`,
      [body.notificationId, admin.id],
    );
    if (!result.rowCount) {
      return NextResponse.json({ error: "Notification not found for this administrator." }, { status: 404 });
    }
    await recordAdminAction(admin, "notification.mark_read", "platform_admin_notification", {
      notificationId: body.notificationId,
    });
    return NextResponse.json({ read: true });
  } catch (error) {
    return jsonError(error, "Unable to update administrator notification.");
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "notifications.campaigns.manage");
    const body: unknown = await request.json();
    if (
      typeof body !== "object" || body === null || Array.isArray(body) ||
      !("action" in body) || body.action !== "process_due"
    ) {
      return NextResponse.json({ error: "Choose a supported notification action." }, { status: 400 });
    }
    const pool = getPool();
    const outcome = await processDueNotificationCampaigns(pool, admin.id);
    await recordAdminAction(admin, "notification_campaigns.process_due", "platform_notification_campaigns", {
      processed: outcome.processed,
      failed: outcome.failures.length,
    });
    return NextResponse.json({
      processed: outcome.processed,
      failures: outcome.failures,
      warning: outcome.failures.length
        ? "Some due campaigns failed and were recorded for investigation."
        : null,
    }, { status: outcome.failures.length ? 207 : 200 });
  } catch (error) {
    return jsonError(error, "Unable to process scheduled notification campaigns.");
  }
}
