import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { getPool } from "@/lib/admin/db";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { jsonError } from "@/lib/admin/http";
import { parseCustomerPage } from "@/lib/admin/customer-directory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const priorities = ["low", "normal", "high", "urgent"] as const;
const caseStatuses = ["pending", "investigating", "awaiting_information", "resolved", "closed", "escalated"] as const;

const disputeRecords = `
  SELECT 'business_dispute'::text AS case_type, dispute.id::text AS id,
         dispute.workspace_id::text AS workspace_id, dispute.review_id::text AS target_id,
         dispute.reason AS category, dispute.details AS description,
         dispute.status AS source_status, dispute.admin_status AS case_status,
         dispute.admin_priority AS priority,
         dispute.admin_assigned_user_id AS assigned_admin_user_id,
         dispute.admin_due_at AS due_at, dispute.appeal_status,
         dispute.created_at, dispute.updated_at,
         workspace.name AS business_name, review.customer_name AS reporter_name,
         review.title AS review_title, review.body AS review_body, review.rating,
         review.status AS content_status, review.moderation_status,
         moderation_case.id::text AS moderation_case_id,
         report.id::text AS report_id
  FROM public.review_disputes dispute
  JOIN public.business_workspaces workspace ON workspace.id = dispute.workspace_id
  JOIN public.business_reviews review
    ON review.workspace_id = dispute.workspace_id AND review.id = dispute.review_id
  LEFT JOIN public.platform_admin_review_reports report
    ON report.legacy_dispute_id = dispute.id
  LEFT JOIN public.platform_admin_moderation_cases moderation_case
    ON moderation_case.report_id = report.id
  UNION ALL
  SELECT 'customer_report'::text AS case_type, report.id::text AS id,
         COALESCE(workspace.id::text, consumer_company.workspace_id::text) AS workspace_id,
         report.target_id, category.label AS category, report.details AS description,
         report.status AS source_status, moderation_case.status AS case_status,
         moderation_case.priority, moderation_case.assigned_admin_user_id,
         moderation_case.due_at, NULL::text AS appeal_status,
         report.created_at, report.updated_at,
         COALESCE(workspace.name, consumer_company.name) AS business_name,
         COALESCE(consumer_review.reviewer_name, business_review.customer_name,
                  business_question.customer_name) AS reporter_name,
         COALESCE(consumer_review.title, business_review.title, business_response.body,
                  business_question.question, business_answer.body,
                  business_media.media_type || ' media') AS review_title,
         COALESCE(consumer_review.body, business_review.body, business_response.body,
                  business_question.question, business_answer.body) AS review_body,
         COALESCE(consumer_review.rating, business_review.rating) AS rating,
         COALESCE(consumer_review.moderation_status, business_review.moderation_status,
                  business_response.moderation_status, business_media.moderation_status,
                  business_question.moderation_status, business_answer.moderation_status) AS content_status,
         COALESCE(consumer_review.moderation_status, business_review.moderation_status,
                  business_response.moderation_status, business_media.moderation_status,
                  business_question.moderation_status, business_answer.moderation_status) AS moderation_status,
         moderation_case.id::text AS moderation_case_id, report.id::text AS report_id
  FROM public.platform_admin_review_reports report
  JOIN public.platform_admin_moderation_categories category
    ON category.category_key = report.category_key
  LEFT JOIN public.platform_admin_moderation_cases moderation_case
    ON moderation_case.report_id = report.id
  LEFT JOIN public.reviews consumer_review
    ON report.review_source = 'consumer' AND report.target_type = 'review'
    AND consumer_review.id::text = report.target_id
  LEFT JOIN public.business_reviews business_review
    ON report.review_source = 'business' AND report.target_type = 'review'
    AND business_review.id::text = report.target_id
  LEFT JOIN public.review_responses business_response
    ON report.review_source = 'business' AND report.target_type = 'response'
    AND business_response.id::text = report.target_id
  LEFT JOIN public.review_media business_media
    ON report.review_source = 'business' AND report.target_type = 'media'
    AND business_media.id::text = report.target_id
  LEFT JOIN public.business_questions business_question
    ON report.review_source = 'business' AND report.target_type = 'question'
    AND business_question.id::text = report.target_id
  LEFT JOIN public.business_question_answers business_answer
    ON report.review_source = 'business' AND report.target_type = 'answer'
    AND business_answer.id::text = report.target_id
  LEFT JOIN public.companies consumer_company ON consumer_company.slug = consumer_review.company_slug
  LEFT JOIN public.business_workspaces workspace
    ON workspace.id = COALESCE(
      business_review.workspace_id, business_response.workspace_id, business_media.workspace_id,
      business_question.workspace_id, business_answer.workspace_id
    )
  WHERE report.reporter_type = 'customer' AND report.legacy_dispute_id IS NULL
)`;

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "disputes.read");
    const params = request.nextUrl.searchParams;
    const values: unknown[] = [];
    const clauses = ["true"];
    const add = (clause: (placeholder: string) => string, value: unknown) => {
      values.push(value);
      clauses.push(clause(`$${values.length}`));
    };
    const query = params.get("q")?.trim().slice(0, 120);
    if (query) {
      values.push(`%${query}%`);
      clauses.push(`(
        records.business_name ILIKE $${values.length}
        OR records.category ILIKE $${values.length}
        OR records.description ILIKE $${values.length}
        OR COALESCE(records.review_title, '') ILIKE $${values.length}
        OR COALESCE(records.review_body, '') ILIKE $${values.length}
        OR COALESCE(records.reporter_name, '') ILIKE $${values.length}
        OR records.id = $${values.length + 1}
        OR records.target_id = $${values.length + 1}
      )`);
      values.push(query);
    }
    const status = params.get("status");
    if (status && status !== "all") add((placeholder) => `records.case_status = ${placeholder}`, status);
    const caseType = params.get("type");
    if (caseType === "business_dispute" || caseType === "customer_report") {
      add((placeholder) => `records.case_type = ${placeholder}`, caseType);
    }
    const priority = params.get("priority");
    if (priorities.includes(priority as (typeof priorities)[number])) {
      add((placeholder) => `records.priority = ${placeholder}`, priority);
    }

    const page = parseCustomerPage(params.get("page"), 1);
    const pageSize = Math.min(100, parseCustomerPage(params.get("pageSize"), 25));
    const where = clauses.join(" AND ");
    const pool = getPool();
    const [count, rows, assignees] = await Promise.all([
      pool.query<{ total: string }>(`SELECT count(*)::text AS total FROM (${disputeRecords}) records WHERE ${where}`, values),
      pool.query(
        `SELECT records.* FROM (${disputeRecords}) records WHERE ${where}
         ORDER BY CASE records.priority
                    WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
                  records.created_at DESC, records.id DESC
         LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
        [...values, pageSize, (page - 1) * pageSize],
      ),
      pool.query(
        `SELECT user_id, role FROM public.platform_admin_memberships
         WHERE status = 'active' ORDER BY role, user_id`,
      ),
    ]);
    await recordAdminAction(admin, "disputes.directory.read", "dispute_directory", {
      resultCount: rows.rowCount ?? 0,
      page,
    });
    const total = Number(count.rows[0]?.total ?? 0);
    return NextResponse.json({
      disputes: rows.rows,
      assignees: assignees.rows,
      pagination: { page, pageSize, total, pageCount: Math.ceil(total / pageSize) },
      customerNotifications: "Customer identities and notification channels are not available; no customer notification is sent.",
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return jsonError(error, "Unable to load disputes.");
  }
}

export async function PATCH(request: NextRequest): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const admin = await requireAdminPermission(request, "disputes.manage");
    const payload: unknown = await request.json().catch(() => null);
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
      return NextResponse.json({ error: "A dispute update is required." }, { status: 400 });
    }
    const body = payload as Record<string, unknown>;
    const id = typeof body.id === "string" && /^\d+$/.test(body.id) ? body.id : "";
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    const status = typeof body.status === "string" ? body.status : undefined;
    const priority = typeof body.priority === "string" ? body.priority : undefined;
    const assignee = body.assignedAdminUserId === null
      ? null
      : typeof body.assignedAdminUserId === "string" ? body.assignedAdminUserId.trim() : undefined;
    const dueAt = body.dueAt === null
      ? null
      : typeof body.dueAt === "string" ? new Date(body.dueAt) : undefined;
    const note = typeof body.note === "string" ? body.note.trim() : "";
    if (!["business_dispute", "customer_report"].includes(String(body.type)) || !id ||
        (status !== undefined && !caseStatuses.includes(status as (typeof caseStatuses)[number])) ||
        (priority !== undefined && !priorities.includes(priority as (typeof priorities)[number])) ||
        (assignee === undefined && priority === undefined && dueAt === undefined && status === undefined && !note) ||
        (assignee !== undefined && assignee !== null && !assignee) ||
        (dueAt instanceof Date && Number.isNaN(dueAt.valueOf())) ||
        (note && note.length > 5000) ||
        ((status !== undefined || priority !== undefined || assignee !== undefined || dueAt !== undefined) &&
          (reason.length < 5 || reason.length > 2000))) {
      return NextResponse.json({ error: "Provide valid dispute fields and a reason for case changes." }, { status: 400 });
    }
    if (assignee) {
      const active = await getPool().query(
        `SELECT 1 FROM public.platform_admin_memberships WHERE user_id = $1 AND status = 'active'`,
        [assignee],
      );
      if (!active.rowCount) return NextResponse.json({ error: "The selected administrator is not active." }, { status: 400 });
    }

    client = await getPool().connect();
    await client.query("BEGIN");
    if (body.type === "customer_report") {
      if (status !== undefined || note) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Customer report decisions and notes remain in the existing moderation workflow." }, { status: 409 });
      }
      const current = await client.query(
        `SELECT report.id, moderation_case.id AS case_id,
                moderation_case.priority, moderation_case.assigned_admin_user_id,
                moderation_case.due_at, moderation_case.status
         FROM public.platform_admin_review_reports report
         JOIN public.platform_admin_moderation_cases moderation_case ON moderation_case.report_id = report.id
         WHERE report.id = $1 AND report.reporter_type = 'customer'
           AND report.legacy_dispute_id IS NULL
         FOR UPDATE OF moderation_case`,
        [id],
      );
      if (!current.rowCount) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Customer moderation report not found." }, { status: 404 });
      }
      const existing = current.rows[0];
      const nextPriority = priority ?? existing.priority;
      const nextAssignee = assignee === undefined ? existing.assigned_admin_user_id : assignee;
      const nextDueAt = dueAt === undefined ? existing.due_at : dueAt;
      const updated = await client.query(
        `UPDATE public.platform_admin_moderation_cases
         SET priority = $2, assigned_admin_user_id = $3, due_at = $4, updated_at = now()
         WHERE id = $1
         RETURNING id, priority, assigned_admin_user_id, due_at, status, updated_at`,
        [existing.case_id, nextPriority, nextAssignee, nextDueAt],
      );
      await recordAdminAction(admin, "disputes.customer_report.assignment_updated", "moderation_case", {
        reportId: Number(id),
        caseId: Number(existing.case_id),
        assignedAdminUserId: nextAssignee,
        priority: nextPriority,
        dueAt: nextDueAt,
        reason,
      }, client);
      await client.query("COMMIT");
      return NextResponse.json({ dispute: updated.rows[0] });
    }
    const found = await client.query(
      `SELECT id, workspace_id, admin_status, admin_priority, admin_assigned_user_id, admin_due_at
       FROM public.review_disputes WHERE id = $1 FOR UPDATE`,
      [id],
    );
    if (!found.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Business dispute not found." }, { status: 404 });
    }
    const current = found.rows[0];
    const nextStatus = status ?? current.admin_status;
    const nextPriority = priority ?? current.admin_priority;
    const nextAssignee = assignee === undefined ? current.admin_assigned_user_id : assignee;
    const nextDueAt = dueAt === undefined ? current.admin_due_at : dueAt;
    const updated = await client.query(
      `UPDATE public.review_disputes
       SET admin_status = $2, admin_priority = $3, admin_assigned_user_id = $4,
           admin_due_at = $5, updated_at = now()
       WHERE id = $1
       RETURNING id, admin_status, admin_priority, admin_assigned_user_id, admin_due_at, updated_at`,
      [id, nextStatus, nextPriority, nextAssignee, nextDueAt],
    );
    if (note) {
      await client.query(
        `INSERT INTO public.platform_admin_dispute_notes (dispute_id, author_user_id, body)
         VALUES ($1, $2, $3)`,
        [id, admin.id, note],
      );
    }
    const changed = status !== undefined || priority !== undefined || assignee !== undefined || dueAt !== undefined;
    if (changed) {
      await recordAdminAction(admin, "dispute.case.updated", "review_dispute", {
        disputeId: Number(id),
        fromStatus: current.admin_status,
        toStatus: nextStatus,
        priority: nextPriority,
        assignedAdminUserId: nextAssignee,
        dueAt: nextDueAt,
        reason,
      }, client);
    }
    if (note) {
      await recordAdminAction(admin, "dispute.note.added", "review_dispute", {
        disputeId: Number(id),
        noteLength: note.length,
      }, client);
    }
    if (status && status !== current.admin_status && ["awaiting_information", "resolved", "closed"].includes(status)) {
      const workspace = await client.query(
        `SELECT owner_user_id FROM public.business_workspaces WHERE id = $1`,
        [current.workspace_id],
      );
      await client.query(
        `INSERT INTO public.workspace_notifications
           (workspace_id, recipient_user_id, category, title, body, status)
         VALUES ($1, $2, 'dispute', $3, $4, 'unread')`,
        [
          current.workspace_id,
          workspace.rows[0]?.owner_user_id ?? null,
          status === "awaiting_information" ? "Additional information requested for a dispute" : "Business dispute status updated",
          `Dispute ${id} is now ${status.replaceAll("_", " ")}. ${reason}`,
        ],
      );
    }
    await client.query("COMMIT");
    return NextResponse.json({ dispute: updated.rows[0], businessNotified: Boolean(status && status !== current.admin_status && ["awaiting_information", "resolved", "closed"].includes(status)) });
  } catch (error) {
    if (client) {
      try { await client.query("ROLLBACK"); } catch (rollbackError) {
        console.error("Dispute update rollback failed:", rollbackError);
      }
    }
    return jsonError(error, "Unable to update the dispute.");
  } finally {
    client?.release();
  }
}
