import { NextRequest, NextResponse } from "next/server";
import { getPool } from "@/lib/admin/db";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { hasAdminPermission } from "@/lib/admin/permissions";
import { jsonError } from "@/lib/admin/http";
import { parseCustomerPage } from "@/lib/admin/customer-directory";
import {
  isSupportCategory,
  isSupportPriority,
  isSupportStatus,
} from "@/lib/admin/support";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "support.read");
    const canReadAnalytics = hasAdminPermission(admin.role, "support.analytics.read");
    const canReadPii = hasAdminPermission(admin.role, "support.pii.read");
    const canReadFeedback = hasAdminPermission(admin.role, "support.feedback.read");
    const params = request.nextUrl.searchParams;
    const values: unknown[] = [canReadPii];
    const clauses: string[] = [];
    const add = (clause: (placeholder: string) => string, value: unknown) => {
      values.push(value);
      clauses.push(clause(`$${values.length}`));
    };

    const query = params.get("q")?.trim().slice(0, 120);
    if (query) {
      values.push(`%${query}%`);
      clauses.push(`(
        ticket.subject ILIKE $${values.length}
        OR ticket.initial_message ILIKE $${values.length}
        OR ticket.category ILIKE $${values.length}
        OR workspace.name ILIKE $${values.length}
        OR (CASE WHEN $1::boolean THEN COALESCE(ticket.requester_name, '') ELSE '' END) ILIKE $${values.length}
        OR (CASE WHEN $1::boolean THEN COALESCE(ticket.requester_email, '') ELSE '' END) ILIKE $${values.length}
        OR ticket.id::text = $${values.length + 1}
      )`);
      values.push(query);
    }

    const status = params.get("status");
    if (status) {
      if (!isSupportStatus(status)) {
        return NextResponse.json({ error: "Choose a valid ticket status." }, { status: 400 });
      }
      add((placeholder) => `ticket.status = ${placeholder}`, status);
    }

    const priority = params.get("priority");
    if (priority) {
      if (!isSupportPriority(priority)) {
        return NextResponse.json({ error: "Choose a valid ticket priority." }, { status: 400 });
      }
      add((placeholder) => `ticket.priority = ${placeholder}`, priority);
    }

    const category = params.get("category");
    if (category) {
      if (!isSupportCategory(category)) {
        return NextResponse.json({ error: "Choose a valid ticket category." }, { status: 400 });
      }
      add((placeholder) => `ticket.category = ${placeholder}`, category);
    }

    const source = params.get("source");
    if (source) {
      if (!["consumer_enquiry", "business_support"].includes(source)) {
        return NextResponse.json({ error: "Choose a valid ticket source." }, { status: 400 });
      }
      add((placeholder) => `ticket.source_type = ${placeholder}`, source);
    }

    if (params.get("unassigned") === "true") {
      clauses.push("ticket.assigned_admin_user_id IS NULL");
    }
    if (params.get("overdue") === "true") {
      clauses.push(`ticket.status NOT IN ('resolved', 'closed')
        AND (
          (ticket.first_response_at IS NULL AND ticket.first_response_due_at < now())
          OR ticket.resolution_due_at < now()
        )`);
    }

    const page = parseCustomerPage(params.get("page"), 1);
    const pageSize = Math.min(100, parseCustomerPage(params.get("pageSize"), 25));
    const sortBy = params.get("sortBy") || "created_at";
    const sortColumns: Record<string, string> = {
      created_at: "ticket.created_at",
      updated_at: "ticket.updated_at",
      due_at: "ticket.resolution_due_at",
      priority: "CASE ticket.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END",
    };
    if (!(sortBy in sortColumns)) {
      return NextResponse.json({ error: "Choose a supported ticket sort order." }, { status: 400 });
    }
    const sortDirection = params.get("sortDirection") === "asc" ? "ASC" : "DESC";
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const base = `FROM public.platform_admin_support_tickets ticket
      LEFT JOIN public.business_workspaces workspace ON workspace.id = ticket.workspace_id`;
    const pool = getPool();
    const [count, records, totals, categories, priorities, workload, trends, satisfaction] = await Promise.all([
      pool.query<{ total: string }>(`SELECT count(*)::text AS total ${base} ${where}`, values),
      pool.query(
        `SELECT ticket.id::text AS id, ticket.source_type, ticket.subject, ticket.category,
                ticket.priority, ticket.status, ticket.assigned_admin_user_id,
                ticket.first_response_due_at, ticket.resolution_due_at,
                ticket.first_response_at, ticket.resolved_at, ticket.closed_at,
                ticket.escalated_at, ticket.duplicate_of_ticket_id::text,
                ticket.tags, ticket.created_at, ticket.updated_at,
                CASE WHEN $1::boolean THEN ticket.requester_name
                     WHEN ticket.source_type = 'business_support' THEN workspace.name
                     ELSE 'Customer' END AS requester_name,
                CASE WHEN $1::boolean THEN ticket.requester_email ELSE NULL END AS requester_email,
                workspace.id::text AS workspace_id, workspace.name AS business_name,
                (ticket.assigned_admin_user_id IS NULL) AS unassigned,
                (
                  ticket.status NOT IN ('resolved', 'closed')
                  AND (
                    (ticket.first_response_at IS NULL AND ticket.first_response_due_at < now())
                    OR ticket.resolution_due_at < now()
                  )
                ) AS overdue
         ${base} ${where}
         ORDER BY ${sortColumns[sortBy]} ${sortDirection} NULLS LAST,
                  ticket.created_at DESC, ticket.id DESC
         LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
        [...values, pageSize, (page - 1) * pageSize],
      ),
      pool.query(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE status NOT IN ('resolved', 'closed'))::int AS unresolved,
                count(*) FILTER (WHERE assigned_admin_user_id IS NULL AND status NOT IN ('resolved', 'closed'))::int AS unassigned,
                count(*) FILTER (
                  WHERE status NOT IN ('resolved', 'closed')
                    AND ((first_response_at IS NULL AND first_response_due_at < now())
                      OR resolution_due_at < now())
                )::int AS overdue,
                round((avg(extract(epoch FROM (first_response_at - created_at)) / 60)
                  FILTER (WHERE first_response_at IS NOT NULL))::numeric, 1) AS average_first_response_minutes,
                round((avg(extract(epoch FROM (
                  COALESCE(resolution.first_resolved_at, ticket.resolved_at) - ticket.created_at
                )) / 60) FILTER (
                  WHERE resolution.first_resolved_at IS NOT NULL OR ticket.resolved_at IS NOT NULL
                ))::numeric, 1) AS average_resolution_minutes
         FROM public.platform_admin_support_tickets ticket
         LEFT JOIN LATERAL (
           SELECT min(event.created_at) AS first_resolved_at
           FROM public.platform_admin_support_events event
           WHERE event.ticket_id = ticket.id
             AND event.to_status IN ('resolved', 'closed')
             AND event.event_type <> 'ticket_imported'
         ) resolution ON true`,
      ),
      pool.query(
        `SELECT category, count(*)::int AS total
         FROM public.platform_admin_support_tickets GROUP BY category ORDER BY total DESC, category`,
      ),
      pool.query(
        `SELECT priority, count(*)::int AS total
         FROM public.platform_admin_support_tickets GROUP BY priority ORDER BY total DESC, priority`,
      ),
      pool.query(
        `SELECT COALESCE(assigned_admin_user_id, 'unassigned') AS assigned_admin_user_id,
                count(*) FILTER (WHERE status NOT IN ('resolved', 'closed'))::int AS unresolved,
                count(*)::int AS total
         FROM public.platform_admin_support_tickets
         GROUP BY assigned_admin_user_id
         ORDER BY unresolved DESC, assigned_admin_user_id`,
      ),
      pool.query(
        `WITH monthly AS (
           SELECT date_trunc('month', created_at) AS month, count(*)::int AS created, 0::int AS resolved
           FROM public.platform_admin_support_tickets
           WHERE created_at >= date_trunc('month', now()) - interval '5 months'
           GROUP BY date_trunc('month', created_at)
           UNION ALL
           SELECT date_trunc('month', event.created_at) AS month, 0::int AS created,
                  count(DISTINCT event.ticket_id)::int AS resolved
           FROM public.platform_admin_support_events event
           WHERE event.to_status IN ('resolved', 'closed')
             AND event.event_type <> 'ticket_imported'
             AND event.created_at >= date_trunc('month', now()) - interval '5 months'
           GROUP BY date_trunc('month', event.created_at)
         )
         SELECT month::date::text AS month, sum(created)::int AS created, sum(resolved)::int AS resolved
         FROM monthly
         GROUP BY month
         ORDER BY month`,
      ),
      pool.query(
        `SELECT CASE WHEN $1::boolean THEN count(*) FILTER (WHERE satisfaction_rating IS NOT NULL)::int ELSE NULL END AS responses,
                CASE WHEN $1::boolean THEN round(avg(satisfaction_rating)::numeric, 2) ELSE NULL END AS average_rating,
                CASE WHEN $1::boolean THEN count(*) FILTER (WHERE satisfaction_rating >= 4)::int ELSE NULL END AS positive,
                CASE WHEN $1::boolean THEN count(*) FILTER (WHERE satisfaction_rating <= 2)::int ELSE NULL END AS negative
         FROM public.platform_admin_support_tickets`,
        [canReadFeedback],
      ),
    ]);

    await recordAdminAction(admin, "support.directory.read", "support_tickets", {
      resultCount: records.rowCount ?? 0,
      page,
      piiVisible: canReadPii,
    });
    const total = Number(count.rows[0]?.total ?? 0);
    return NextResponse.json({
      tickets: records.rows,
      analytics: canReadAnalytics ? {
        totals: totals.rows[0],
        byCategory: categories.rows,
        byPriority: priorities.rows,
        staffWorkload: workload.rows,
        monthlyTrend: trends.rows,
        satisfaction: canReadFeedback
          ? satisfaction.rows[0]
          : { responses: null, average_rating: null, positive: null, negative: null },
      } : null,
      pagination: { page, pageSize, total, pageCount: Math.ceil(total / pageSize) },
      customerIdentityNotice: "Consumer enquiries are contact-detail records only; persistent consumer authentication and customer accounts are not implemented.",
      customerNotifications: "Customer notifications are not sent. Email, WhatsApp and SMS integrations remain disabled.",
      attachments: "Uploads are disabled until secure storage and file scanning are configured.",
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return jsonError(error, "Unable to load support tickets.");
  }
}
