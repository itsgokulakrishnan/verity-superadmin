import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { getPool } from "@/lib/admin/db";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import type { AdminPermission } from "@/lib/admin/permissions";
import { jsonError } from "@/lib/admin/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type AppealType = "review_dispute" | "business_verification" | "business_account";
type RouteContext = { params: Promise<{ type: string; id: string }> };
const priorities = ["low", "normal", "high", "urgent"] as const;
const workflowStatuses = ["under_review", "awaiting_information", "escalated"] as const;
const finalStatuses = ["approved", "rejected", "escalated"] as const;
const permissionByType: Record<AppealType, AdminPermission> = {
  review_dispute: "appeals.moderation.review",
  business_verification: "appeals.business_verification.review",
  business_account: "appeals.business_account.review",
};

function isAppealType(type: string): type is AppealType {
  return type === "review_dispute" || type === "business_verification" || type === "business_account";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function GET(request: NextRequest, context: RouteContext): Promise<NextResponse> {
  try {
    const { type, id } = await context.params;
    if (!isAppealType(type) || !/^\d+$/.test(id)) {
      return NextResponse.json({ error: "Appeal not found." }, { status: 404 });
    }
    const admin = await requireAdminPermission(request, permissionByType[type]);
    const pool = getPool();
    let result;
    let timeline;
    if (type === "review_dispute") {
      result = await pool.query(
        `SELECT dispute.id::text, dispute.workspace_id::text AS workspace_id,
                dispute.review_id::text AS target_id, workspace.name AS business_name,
                dispute.appeal_status AS status, dispute.appeal_details AS reason,
                dispute.appeal_priority AS priority,
                dispute.appeal_assigned_user_id AS assigned_admin_user_id,
                dispute.appeal_due_at AS due_at,
                dispute.moderator_user_id AS original_decision_by,
                dispute.moderation_decision AS original_decision,
                dispute.moderation_reason AS original_decision_reason,
                dispute.appeal_decision_reason AS decision_reason,
                dispute.appeal_reviewed_by AS reviewed_by,
                dispute.appeal_reviewed_at AS reviewed_at,
                dispute.created_at, dispute.updated_at,
                review.title AS review_title, review.body AS review_body, review.rating,
                review.status AS content_status, review.moderation_status
         FROM public.review_disputes dispute
         JOIN public.business_workspaces workspace ON workspace.id = dispute.workspace_id
         JOIN public.business_reviews review
           ON review.workspace_id = dispute.workspace_id AND review.id = dispute.review_id
         WHERE dispute.id = $1 AND dispute.appeal_status IS NOT NULL`,
        [id],
      );
      timeline = await pool.query(
        `SELECT event_type, actor_user_id, reason, created_at, source
         FROM (
           SELECT 'business_dispute_submitted'::text AS event_type,
                  dispute.reporter_user_id AS actor_user_id, dispute.details AS reason,
                  dispute.created_at, 'business'::text AS source
           FROM public.review_disputes dispute WHERE dispute.id = $1
           UNION ALL
           SELECT 'moderation_' || decision.action, decision.actor_user_id,
                  decision.reason, decision.created_at, 'moderation'::text
           FROM public.platform_admin_moderation_decisions decision
           JOIN public.platform_admin_moderation_cases moderation_case ON moderation_case.id = decision.case_id
           JOIN public.platform_admin_review_reports report ON report.id = moderation_case.report_id
           WHERE report.legacy_dispute_id = $1
           UNION ALL
           SELECT event.event_type, event.actor_user_id, event.reason, event.created_at, 'appeal'::text
           FROM public.platform_admin_appeal_events event
           WHERE event.appeal_type = 'review_dispute' AND event.appeal_id = $1
           UNION ALL
           SELECT audit.action, audit.actor_user_id, COALESCE(audit.metadata->>'reason', ''),
                  audit.created_at, 'admin_audit'::text
           FROM public.platform_admin_audit_logs audit
           WHERE audit.resource = 'review_dispute' AND audit.resource_id = $1::text
         ) events ORDER BY created_at ASC`,
        [id],
      );
    } else if (type === "business_verification") {
      result = await pool.query(
        `SELECT appeal.id::text, appeal.workspace_id::text AS workspace_id,
                appeal.verification_id::text AS target_id, workspace.name AS business_name,
                appeal.status, appeal.reason, appeal.priority, appeal.assigned_admin_user_id,
                appeal.due_at, verification.method, verification.status AS verification_status,
                verification.reviewed_by AS original_decision_by,
                verification.decision_reason AS original_decision_reason,
                appeal.decision_reason, appeal.reviewed_by, appeal.reviewed_at,
                appeal.created_at, appeal.updated_at
         FROM public.business_verification_appeals appeal
         JOIN public.business_workspaces workspace ON workspace.id = appeal.workspace_id
         JOIN public.business_verifications verification
           ON verification.workspace_id = appeal.workspace_id AND verification.id = appeal.verification_id
         WHERE appeal.id = $1`,
        [id],
      );
      timeline = await pool.query(
        `SELECT event_type, actor_user_id, reason, created_at, source FROM (
           SELECT history.event_type, history.actor_user_id, history.reason, history.created_at,
                  'verification'::text AS source
           FROM public.business_verification_history history
           JOIN public.business_verification_appeals appeal
             ON appeal.verification_id = history.verification_id
           WHERE appeal.id = $1
           UNION ALL
           SELECT history.event_type, history.actor_user_id, history.reason, history.created_at,
                  'business_appeal'::text
           FROM public.business_verification_appeal_history history WHERE history.appeal_id = $1
           UNION ALL
           SELECT event.event_type, event.actor_user_id, event.reason, event.created_at,
                  'admin_appeal'::text
           FROM public.platform_admin_appeal_events event
           WHERE event.appeal_type = 'business_verification' AND event.appeal_id = $1
         ) events ORDER BY created_at ASC`,
        [id],
      );
    } else {
      result = await pool.query(
        `SELECT appeal.id::text, appeal.workspace_id::text AS workspace_id,
                workspace.name AS business_name, workspace.status AS account_status,
                appeal.status, appeal.reason, appeal.priority,
                appeal.assigned_admin_user_id, appeal.due_at,
                appeal.original_decision_by, appeal.original_decision_audit_id,
                appeal.original_decision_action, appeal.independent_reviewer_user_id,
                appeal.decision_reason, appeal.reviewed_by, appeal.reviewed_at,
                appeal.created_at, appeal.updated_at
         FROM public.business_account_appeals appeal
         JOIN public.business_workspaces workspace ON workspace.id = appeal.workspace_id
         WHERE appeal.id = $1`,
        [id],
      );
      timeline = await pool.query(
        `SELECT event_type, actor_user_id, reason, created_at, source FROM (
           SELECT history.event_type, history.actor_user_id, history.reason, history.created_at,
                  'business_appeal'::text AS source
           FROM public.business_account_appeal_history history WHERE history.appeal_id = $1
           UNION ALL
           SELECT event.event_type, event.actor_user_id, event.reason, event.created_at,
                  'admin_appeal'::text
           FROM public.platform_admin_appeal_events event
           WHERE event.appeal_type = 'business_account' AND event.appeal_id = $1
           UNION ALL
           SELECT audit.action, audit.actor_user_id, COALESCE(audit.metadata->>'reason', ''),
                  audit.created_at, 'original_decision'::text
           FROM public.platform_admin_audit_logs audit
           JOIN public.business_account_appeals appeal
             ON appeal.id = $1 AND audit.id = appeal.original_decision_audit_id
         ) events ORDER BY created_at ASC`,
        [id],
      );
    }
    if (!result.rowCount) return NextResponse.json({ error: "Appeal not found." }, { status: 404 });
    await recordAdminAction(admin, `appeal.${type}.read`, type, { appealId: Number(id) });
    return NextResponse.json({ appeal: result.rows[0], timeline: timeline.rows }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return jsonError(error, "Unable to load appeal details.");
  }
}

async function validateAssignee(client: PoolClient, userId: string | null, originalReviewer: string | null) {
  if (!userId) return;
  if (userId === originalReviewer) {
    throw Object.assign(new Error("The original decision-maker cannot review this appeal."), { status: 409 });
  }
  const active = await client.query(
    `SELECT 1 FROM public.platform_admin_memberships WHERE user_id = $1 AND status = 'active'`,
    [userId],
  );
  if (!active.rowCount) {
    throw Object.assign(new Error("The selected administrator is not active."), { status: 400 });
  }
}

export async function PATCH(request: NextRequest, context: RouteContext): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const { type, id } = await context.params;
    if (!isAppealType(type) || !/^\d+$/.test(id)) {
      return NextResponse.json({ error: "Appeal not found." }, { status: 404 });
    }
    const admin = await requireAdminPermission(request, permissionByType[type]);
    const payload: unknown = await request.json().catch(() => null);
    if (!isRecord(payload)) return NextResponse.json({ error: "An appeal update is required." }, { status: 400 });
    const assignee = payload.assignedAdminUserId === null
      ? null
      : typeof payload.assignedAdminUserId === "string" ? payload.assignedAdminUserId.trim() : undefined;
    const priority = typeof payload.priority === "string" ? payload.priority : undefined;
    const dueAt = payload.dueAt === null
      ? null
      : typeof payload.dueAt === "string" ? new Date(payload.dueAt) : undefined;
    const status = typeof payload.status === "string" ? payload.status : undefined;
    const reason = typeof payload.reason === "string" ? payload.reason.trim() : "";
    const note = typeof payload.note === "string" ? payload.note.trim() : "";
    const hasChanges = assignee !== undefined || priority !== undefined || dueAt !== undefined || status !== undefined;
    if ((!hasChanges && !note) ||
        (assignee !== undefined && assignee !== null && !assignee) ||
        (priority !== undefined && !priorities.includes(priority as (typeof priorities)[number])) ||
        (dueAt instanceof Date && Number.isNaN(dueAt.valueOf())) ||
        (status !== undefined && !workflowStatuses.includes(status as (typeof workflowStatuses)[number])) ||
        (hasChanges && (reason.length < 5 || reason.length > 2000)) ||
        note.length > 5000) {
      return NextResponse.json({ error: "Provide valid appeal fields and a reason between 5 and 2,000 characters." }, { status: 400 });
    }

    client = await getPool().connect();
    await client.query("BEGIN");
    let row: Record<string, unknown> | undefined;
    let originalReviewer: string | null = null;
    let currentStatus = "";
    let workspaceId = "";
    let assigneeColumn = "";
    let priorityColumn = "";
    let dueColumn = "";
    let sourceTable = "";
    if (type === "review_dispute") {
      const found = await client.query(
        `SELECT id, workspace_id::text, appeal_status AS status,
                appeal_assigned_user_id AS assigned_admin_user_id,
                appeal_priority AS priority, appeal_due_at AS due_at,
                moderator_user_id AS original_decision_by,
                appeal_reviewed_at AS reviewed_at
         FROM public.review_disputes WHERE id = $1 FOR UPDATE`,
        [id],
      );
      row = found.rows[0];
      assigneeColumn = "appeal_assigned_user_id";
      priorityColumn = "appeal_priority";
      dueColumn = "appeal_due_at";
      sourceTable = "review_disputes";
    } else if (type === "business_verification") {
      const found = await client.query(
        `SELECT id, workspace_id::text, status, assigned_admin_user_id, priority, due_at, reviewed_at
         FROM public.business_verification_appeals WHERE id = $1 FOR UPDATE`,
        [id],
      );
      row = found.rows[0];
      assigneeColumn = "assigned_admin_user_id";
      priorityColumn = "priority";
      dueColumn = "due_at";
      sourceTable = "business_verification_appeals";
    } else {
      const found = await client.query(
        `SELECT appeal.id, appeal.workspace_id::text, appeal.status,
                appeal.assigned_admin_user_id, appeal.priority, appeal.due_at,
                COALESCE(appeal.original_decision_by, original_decision.actor_user_id) AS original_decision_by,
                appeal.reviewed_at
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
      row = found.rows[0];
      assigneeColumn = "assigned_admin_user_id";
      priorityColumn = "priority";
      dueColumn = "due_at";
      sourceTable = "business_account_appeals";
    }
    if (!row) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Appeal not found." }, { status: 404 });
    }
    currentStatus = String(row.status ?? "");
    workspaceId = String(row.workspace_id ?? "");
    originalReviewer = typeof row.original_decision_by === "string" ? row.original_decision_by : null;
    if (!["submitted", "under_review", "awaiting_information", "escalated"].includes(currentStatus) ||
        (currentStatus === "escalated" && row.reviewed_at)) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "This appeal has already reached a final decision." }, { status: 409 });
    }
    const nextAssignee = assignee === undefined ? String(row.assigned_admin_user_id ?? "") || null : assignee;
    await validateAssignee(client, nextAssignee, originalReviewer);
    const nextPriority = priority ?? String(row.priority ?? "normal");
    const nextDueAt = dueAt === undefined ? row.due_at ?? null : dueAt;
    const nextStatus = status ?? currentStatus;
    let businessNotified = false;

    if (type === "review_dispute") {
      await client.query(
        `UPDATE public.review_disputes
         SET ${assigneeColumn} = $2, ${priorityColumn} = $3, ${dueColumn} = $4,
             appeal_status = $5, updated_at = now()
         WHERE id = $1`,
        [id, nextAssignee, nextPriority, nextDueAt, nextStatus],
      );
    } else {
      await client.query(
        `UPDATE public.${sourceTable}
         SET ${assigneeColumn} = $2, ${priorityColumn} = $3, ${dueColumn} = $4,
             status = $5, updated_at = now()
         WHERE id = $1`,
        [id, nextAssignee, nextPriority, nextDueAt, nextStatus],
      );
      if (type === "business_account") {
        await client.query(
          `UPDATE public.business_account_appeals
           SET independent_reviewer_user_id = $2 WHERE id = $1`,
          [id, nextAssignee],
        );
      }
    }
    if (type === "business_verification" && hasChanges) {
      await client.query(
        `INSERT INTO public.business_verification_appeal_history
           (appeal_id, actor_user_id, event_type, from_status, to_status, reason)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [id, admin.id, status ?? "assigned", currentStatus, nextStatus, reason],
      );
    } else if (type === "business_account" && hasChanges) {
      await client.query(
        `INSERT INTO public.business_account_appeal_history
           (appeal_id, actor_user_id, event_type, from_status, to_status, reason)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [id, admin.id, status ?? (assignee !== undefined ? "assigned" : "updated"), currentStatus, nextStatus, reason],
      );
    }
    if (hasChanges) await client.query(
      `INSERT INTO public.platform_admin_appeal_events
         (appeal_type, appeal_id, actor_user_id, event_type, from_status, to_status, reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [type, id, admin.id, status ?? (assignee !== undefined ? "assigned" : priority !== undefined ? "priority_changed" : "due_date_changed"), currentStatus, nextStatus, reason],
    );
    if (note) {
      await client.query(
        `INSERT INTO public.platform_admin_appeal_events
           (appeal_type, appeal_id, actor_user_id, event_type, from_status, to_status, reason)
         VALUES ($1, $2, $3, 'internal_note', $4, $4, $5)`,
        [type, id, admin.id, currentStatus, note],
      );
    }
    if (status !== undefined && status !== currentStatus) {
      const notification = await client.query(
        `INSERT INTO public.workspace_notifications
           (workspace_id, recipient_user_id, category, title, body, status)
         SELECT id, owner_user_id, $2, $3, $4, 'unread'
         FROM public.business_workspaces
         WHERE id = $1 AND owner_user_id IS NOT NULL`,
        [
          workspaceId,
          type === "business_verification" ? "business_verification"
            : type === "business_account" ? "account" : "dispute",
          "Business appeal status updated",
          `Your appeal status is now ${nextStatus.replaceAll("_", " ")}. Reason: ${reason}`,
        ],
      );
      businessNotified = Boolean(notification.rowCount);
    }
    await recordAdminAction(admin, `appeal.${type}.${note && !hasChanges ? "note_added" : status ?? "updated"}`, type, {
      appealId: Number(id),
      workspaceId,
      fromStatus: currentStatus,
      toStatus: nextStatus,
      assignedAdminUserId: nextAssignee,
      priority: nextPriority,
      ...(hasChanges ? { reason } : {}),
      ...(note ? { noteLength: note.length } : {}),
    }, client);
    await client.query("COMMIT");
    return NextResponse.json({ updated: true, status: nextStatus, businessNotified });
  } catch (error) {
    if (client) {
      try { await client.query("ROLLBACK"); } catch (rollbackError) {
        console.error("Appeal update rollback failed:", rollbackError);
      }
    }
    return jsonError(error, "Unable to update the appeal.");
  } finally {
    client?.release();
  }
}

export async function POST(request: NextRequest, context: RouteContext): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const { type, id } = await context.params;
    if (!isAppealType(type) || !/^\d+$/.test(id)) {
      return NextResponse.json({ error: "Appeal not found." }, { status: 404 });
    }
    const admin = await requireAdminPermission(request, permissionByType[type]);
    const payload: unknown = await request.json().catch(() => null);
    if (!isRecord(payload)) return NextResponse.json({ error: "An appeal decision is required." }, { status: 400 });
    const status = typeof payload.status === "string" ? payload.status : "";
    const reason = typeof payload.reason === "string" ? payload.reason.trim() : "";
    if (!finalStatuses.includes(status as (typeof finalStatuses)[number]) ||
        reason.length < 5 || reason.length > 2000) {
      return NextResponse.json({ error: "Choose an appeal outcome and provide a reason between 5 and 2,000 characters." }, { status: 400 });
    }

    client = await getPool().connect();
    await client.query("BEGIN");
    let current: Record<string, unknown> | undefined;
    let originalReviewer: string | null = null;
    let assignee: string | null = null;
    let workspaceId = "";
    if (type === "review_dispute") {
      const found = await client.query(
        `SELECT id, workspace_id::text, appeal_status AS status,
                appeal_assigned_user_id AS assigned_admin_user_id,
                moderator_user_id AS original_decision_by, review_id,
                appeal_reviewed_at AS reviewed_at
         FROM public.review_disputes WHERE id = $1 FOR UPDATE`,
        [id],
      );
      current = found.rows[0];
      if (current) {
        await client.query(
          `SELECT id FROM public.business_reviews
           WHERE workspace_id = $1 AND id = $2 FOR UPDATE`,
          [current.workspace_id, current.review_id],
        );
      }
    } else if (type === "business_verification") {
      const found = await client.query(
        `SELECT appeal.id, appeal.workspace_id::text, appeal.status,
                appeal.assigned_admin_user_id, verification.reviewed_by AS original_decision_by,
                appeal.verification_id, verification.status AS verification_status,
                appeal.reviewed_at
         FROM public.business_verification_appeals appeal
         JOIN public.business_verifications verification
           ON verification.workspace_id = appeal.workspace_id AND verification.id = appeal.verification_id
         WHERE appeal.id = $1 FOR UPDATE OF appeal, verification`,
        [id],
      );
      current = found.rows[0];
    } else {
      const found = await client.query(
        `SELECT appeal.id, appeal.workspace_id::text, appeal.status,
                appeal.assigned_admin_user_id,
                workspace.status AS account_status,
                COALESCE(appeal.original_decision_by, original_decision.actor_user_id) AS original_decision_by,
                appeal.reviewed_at
         FROM public.business_account_appeals appeal
         JOIN public.business_workspaces workspace ON workspace.id = appeal.workspace_id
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
      current = found.rows[0];
    }
    if (!current) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Appeal not found." }, { status: 404 });
    }
    const previousStatus = String(current.status ?? "");
    originalReviewer = typeof current.original_decision_by === "string" ? current.original_decision_by : null;
    assignee = typeof current.assigned_admin_user_id === "string" ? current.assigned_admin_user_id : null;
    workspaceId = String(current.workspace_id ?? "");
    if (!["submitted", "under_review", "awaiting_information", "escalated"].includes(previousStatus) ||
        (previousStatus === "escalated" && current.reviewed_at)) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "This appeal already has a final decision." }, { status: 409 });
    }
    if (!originalReviewer) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "The original decision-maker cannot be verified; escalate this appeal for records review." }, { status: 409 });
    }
    if (originalReviewer && originalReviewer === admin.id) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "The original decision-maker cannot review this appeal." }, { status: 409 });
    }
    if (!assignee || assignee !== admin.id) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Assign this appeal to yourself as an independent reviewer before deciding it." }, { status: 409 });
    }
    let businessNotified = false;
    if (type === "review_dispute") {
      if (status === "approved") {
        await client.query(
          `UPDATE public.review_disputes
           SET status = 'under_review', admin_status = 'investigating',
               appeal_status = 'approved', appeal_decision_reason = $2,
               appeal_reviewed_by = $3, appeal_reviewed_at = now(), updated_at = now()
           WHERE id = $1`,
          [id, reason, admin.id],
        );
        await client.query(
          `UPDATE public.platform_admin_review_reports
           SET status = 'under_review', updated_at = now()
           WHERE legacy_dispute_id = $1`,
          [id],
        );
        const reopenedCase = await client.query(
          `UPDATE public.platform_admin_moderation_cases
           SET status = 'under_review', completed_at = NULL, updated_at = now()
           WHERE report_id = (
             SELECT id FROM public.platform_admin_review_reports WHERE legacy_dispute_id = $1
           )
           RETURNING id`,
          [id],
        );
        if (!reopenedCase.rowCount) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "The original moderation case could not be reopened; the appeal was not recorded." }, { status: 409 });
        }
      } else {
        await client.query(
          `UPDATE public.review_disputes
           SET appeal_status = $2, appeal_decision_reason = $3,
               appeal_reviewed_by = $4, appeal_reviewed_at = now(), updated_at = now()
           WHERE id = $1`,
          [id, status, reason, admin.id],
        );
      }
      await client.query(
        `INSERT INTO public.workspace_notifications
           (workspace_id, category, title, body, status)
         VALUES ($1, 'dispute', 'Review dispute appeal updated', $2, 'unread')`,
        [
          workspaceId,
          status === "approved"
            ? "Your appeal was accepted for independent reconsideration. The existing moderation workflow will make any visibility decision."
            : `Your review dispute appeal was ${status}. Reason: ${reason}`,
        ],
      );
      businessNotified = true;
    } else if (type === "business_verification") {
      if (status === "approved") {
        if (current.verification_status !== "rejected") {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "Only a rejected identity-verification request can be reopened by appeal." }, { status: 409 });
        }
        await client.query(
          `UPDATE public.business_verifications
           SET status = 'resubmitted', updated_at = now()
           WHERE id = $1 AND workspace_id = $2`,
          [current.verification_id, workspaceId],
        );
        await client.query(
          `INSERT INTO public.business_verification_history
             (verification_id, actor_user_id, event_type, from_status, to_status, reason)
           VALUES ($1, $2, 'appeal_reopened', 'rejected', 'resubmitted', $3)`,
          [current.verification_id, admin.id, reason],
        );
      }
      await client.query(
        `UPDATE public.business_verification_appeals
         SET status = $2, decision_reason = $3, reviewed_by = $4,
             reviewed_at = now(), updated_at = now()
         WHERE id = $1`,
        [id, status, reason, admin.id],
      );
      await client.query(
        `INSERT INTO public.business_verification_appeal_history
           (appeal_id, actor_user_id, event_type, from_status, to_status, reason)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [id, admin.id, status, previousStatus, status, reason],
      );
      await client.query(
        `INSERT INTO public.workspace_notifications
           (workspace_id, recipient_user_id, category, title, body, status)
         SELECT $1, owner_user_id, 'business_verification',
                'Business identity verification appeal updated', $2, 'unread'
         FROM public.business_workspaces WHERE id = $1`,
        [
          workspaceId,
          status === "approved"
            ? "Your appeal was accepted and the verification request has been reopened for fresh review. No verification badge was granted by this appeal."
            : `Your business verification appeal was ${status}. Reason: ${reason}`,
        ],
      );
      businessNotified = true;
    } else {
      await client.query(
        `UPDATE public.business_account_appeals
         SET status = $2, decision_reason = $3, reviewed_by = $4,
             reviewed_at = now(), updated_at = now()
         WHERE id = $1`,
        [id, status, reason, admin.id],
      );
      if (status === "approved") {
        if (!["suspended", "archived"].includes(String(current.account_status))) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "The business account is no longer suspended or archived; refresh its current state before deciding." }, { status: 409 });
        }
        const restored = await client.query(
          `UPDATE public.business_workspaces SET status = 'active', updated_at = now()
           WHERE id = $1 AND status IN ('suspended', 'archived')
           RETURNING id`,
          [workspaceId],
        );
        if (!restored.rowCount) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "The business account status changed before the appeal could be applied." }, { status: 409 });
        }
      }
      await client.query(
        `INSERT INTO public.business_account_appeal_history
           (appeal_id, actor_user_id, event_type, from_status, to_status, reason)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [id, admin.id, status, previousStatus, status, reason],
      );
      await client.query(
        `INSERT INTO public.workspace_notifications
           (workspace_id, recipient_user_id, category, title, body, status)
         SELECT $1, owner_user_id, 'account', 'Business account appeal updated', $2, 'unread'
         FROM public.business_workspaces WHERE id = $1 AND owner_user_id IS NOT NULL`,
        [workspaceId, status === "approved" ? `Your appeal was approved. Reason: ${reason}` : `Your appeal was ${status}. Reason: ${reason}`],
      );
      businessNotified = true;
    }
    await client.query(
      `INSERT INTO public.platform_admin_appeal_events
         (appeal_type, appeal_id, actor_user_id, event_type, from_status, to_status, reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [type, id, admin.id, status, previousStatus, status, reason],
    );
    await recordAdminAction(admin, `appeal.${type}.${status}`, type, {
      appealId: Number(id),
      workspaceId,
      fromStatus: previousStatus,
      status,
      reason,
      reopenedForIndependentReview: type === "review_dispute" && status === "approved",
      verificationGranted: false,
    }, client);
    await client.query("COMMIT");
    return NextResponse.json({
      updated: true,
      status,
      businessNotified,
      customerNotified: false,
      publicContentChanged: false,
      verificationGranted: false,
    });
  } catch (error) {
    if (client) {
      try { await client.query("ROLLBACK"); } catch (rollbackError) {
        console.error("Appeal decision rollback failed:", rollbackError);
      }
    }
    return jsonError(error, "Unable to record the appeal decision.");
  } finally {
    client?.release();
  }
}
