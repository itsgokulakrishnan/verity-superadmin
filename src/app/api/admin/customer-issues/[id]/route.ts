import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { getPool } from "@/lib/admin/db";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { hasAdminPermission } from "@/lib/admin/permissions";
import { jsonError } from "@/lib/admin/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type RouteContext = { params: Promise<{ id: string }> };
const statuses = ["pending", "investigating", "awaiting_information", "resolved", "closed", "escalated"] as const;
const priorities = ["low", "normal", "high", "urgent"] as const;

export async function GET(request: NextRequest, context: RouteContext): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "customer_issues.read");
    const { id } = await context.params;
    if (!/^\d+$/.test(id)) return NextResponse.json({ error: "Customer issue not found." }, { status: 404 });
    const pool = getPool();
    const canReadReporter = hasAdminPermission(admin.role, "customers.pii.read");
    const record = await pool.query(
      `SELECT admin_case.id::text AS case_id, issue.id::text AS issue_id,
              issue.workspace_id::text AS workspace_id, workspace.name AS business_name,
              CASE WHEN $2::boolean THEN issue.reporter_name ELSE NULL END AS reporter_name,
              issue.summary, issue.category, issue.priority AS business_priority,
              issue.status AS business_status, issue.assigned_user_id AS business_assignee,
              issue.due_at AS business_due_at, issue.business_resolved_at,
              issue.customer_confirmed_at, issue.reopened_at, issue.created_at AS issue_created_at,
              admin_case.status, admin_case.priority, admin_case.assigned_admin_user_id,
              admin_case.due_at, admin_case.created_at, admin_case.updated_at,
              review.id::text AS business_review_id, review.title AS review_title,
              review.rating, review.moderation_status AS review_visibility
       FROM public.platform_admin_customer_issue_cases admin_case
       JOIN public.customer_issues issue ON issue.id = admin_case.issue_id
       JOIN public.business_workspaces workspace ON workspace.id = issue.workspace_id
       LEFT JOIN public.business_reviews review
         ON review.workspace_id = issue.workspace_id AND review.id = issue.business_review_id
       WHERE admin_case.issue_id = $1`,
      [id, canReadReporter],
    );
    if (!record.rowCount) return NextResponse.json({ error: "Customer issue not found." }, { status: 404 });
    const events = await pool.query(
      `SELECT event_type, actor_user_id, message AS reason, created_at, 'business'::text AS source
       FROM public.customer_issue_events WHERE issue_id = $1
       UNION ALL
       SELECT event.event_type, event.actor_user_id, event.reason, event.created_at, 'admin'::text AS source
       FROM public.platform_admin_customer_issue_events event
       JOIN public.platform_admin_customer_issue_cases admin_case ON admin_case.id = event.case_id
       WHERE admin_case.issue_id = $1
       ORDER BY created_at ASC`,
      [id],
    );
    await recordAdminAction(admin, "customer_issues.case.read", "customer_issue", {
      issueId: Number(id),
    });
    return NextResponse.json({
      issue: record.rows[0],
      timeline: events.rows,
      resolutionNotice: "Customer confirmation is an independent customer action; Admin case decisions do not create or alter it.",
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return jsonError(error, "Unable to load the customer issue.");
  }
}

export async function PATCH(request: NextRequest, context: RouteContext): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const admin = await requireAdminPermission(request, "customer_issues.manage");
    const { id } = await context.params;
    if (!/^\d+$/.test(id)) return NextResponse.json({ error: "Customer issue not found." }, { status: 404 });
    const payload: unknown = await request.json().catch(() => null);
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
      return NextResponse.json({ error: "A customer issue update is required." }, { status: 400 });
    }
    const body = payload as Record<string, unknown>;
    const status = typeof body.status === "string" ? body.status : undefined;
    const priority = typeof body.priority === "string" ? body.priority : undefined;
    const assignee = body.assignedAdminUserId === null
      ? null
      : typeof body.assignedAdminUserId === "string" ? body.assignedAdminUserId.trim() : undefined;
    const dueAt = body.dueAt === null
      ? null
      : typeof body.dueAt === "string" ? new Date(body.dueAt) : undefined;
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    const note = typeof body.note === "string" ? body.note.trim() : "";
    const changed = status !== undefined || priority !== undefined || assignee !== undefined || dueAt !== undefined;
    if (!changed && !note ||
        (status !== undefined && !statuses.includes(status as (typeof statuses)[number])) ||
        (priority !== undefined && !priorities.includes(priority as (typeof priorities)[number])) ||
        (assignee !== undefined && assignee !== null && !assignee) ||
        (dueAt instanceof Date && Number.isNaN(dueAt.valueOf())) ||
        (note.length > 5000) ||
        (changed && (reason.length < 5 || reason.length > 2000))) {
      return NextResponse.json({ error: "Provide valid case fields, and a reason of at least five characters for case changes." }, { status: 400 });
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
    const found = await client.query(
      `SELECT admin_case.id AS case_id, admin_case.workspace_id, admin_case.status,
              admin_case.priority, admin_case.assigned_admin_user_id, admin_case.due_at,
              issue.status AS business_status, issue.customer_confirmed_at,
              workspace.owner_user_id
       FROM public.platform_admin_customer_issue_cases admin_case
       JOIN public.customer_issues issue ON issue.id = admin_case.issue_id
       JOIN public.business_workspaces workspace ON workspace.id = issue.workspace_id
       WHERE admin_case.issue_id = $1 FOR UPDATE OF admin_case, issue`,
      [id],
    );
    if (!found.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Customer issue not found." }, { status: 404 });
    }
    const current = found.rows[0];
    const nextStatus = status ?? current.status;
    const nextPriority = priority ?? current.priority;
    const nextAssignee = assignee === undefined ? current.assigned_admin_user_id : assignee;
    const nextDueAt = dueAt === undefined ? current.due_at : dueAt;
    const reopened = ["resolved", "closed"].includes(String(current.status)) &&
      ["pending", "investigating", "awaiting_information"].includes(nextStatus);
    await client.query(
      `UPDATE public.platform_admin_customer_issue_cases
       SET status = $2, priority = $3, assigned_admin_user_id = $4, due_at = $5, updated_at = now()
       WHERE id = $1`,
      [current.case_id, nextStatus, nextPriority, nextAssignee, nextDueAt],
    );
    if (reopened && current.business_status === "resolved") {
      await client.query(
        `UPDATE public.customer_issues
         SET status = 'reopened', reopened_at = now(), updated_at = now()
         WHERE id = $1`,
        [id],
      );
      await client.query(
        `INSERT INTO public.customer_issue_events (issue_id, actor_user_id, event_type, message)
         VALUES ($1, $2, 'administratively_reopened', $3)`,
        [id, admin.id, reason],
      );
    }
    if (note) {
      await client.query(
        `INSERT INTO public.platform_admin_customer_issue_events
           (case_id, actor_user_id, event_type, reason)
         VALUES ($1, $2, 'internal_note', $3)`,
        [current.case_id, admin.id, note],
      );
    }
    if (changed) {
      const eventType = status !== undefined && (status !== current.status || reopened)
        ? (reopened ? "reopened" : "status_changed")
        : assignee !== undefined ? "assigned"
          : priority !== undefined ? "priority_changed" : "due_date_changed";
      await client.query(
        `INSERT INTO public.platform_admin_customer_issue_events
           (case_id, actor_user_id, event_type, from_status, to_status, reason)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [current.case_id, admin.id, eventType, current.status, nextStatus, reason],
      );
      await recordAdminAction(admin, `customer_issue.${eventType}`, "customer_issue", {
        issueId: Number(id),
        fromStatus: current.status,
        toStatus: nextStatus,
        priority: nextPriority,
        assignedAdminUserId: nextAssignee,
        reason,
        customerConfirmationPreserved: current.customer_confirmed_at !== null,
      }, client);
    }
    if (note) {
      await recordAdminAction(admin, "customer_issue.internal_note", "customer_issue", {
        issueId: Number(id),
        noteLength: note.length,
      }, client);
    }
    const notifyBusiness = Boolean((status && status !== current.status) || reopened);
    if (notifyBusiness) {
      await client.query(
        `INSERT INTO public.workspace_notifications
           (workspace_id, recipient_user_id, category, title, body, status)
         VALUES ($1, $2, 'customer_issue', $3, $4, 'unread')`,
        [
          current.workspace_id,
          current.owner_user_id,
          reopened ? "Customer issue reopened by platform review" : "Customer issue case updated",
          `The platform case for issue ${id} is now ${nextStatus.replaceAll("_", " ")}. ${reason}`,
        ],
      );
    }
    await client.query("COMMIT");
    return NextResponse.json({
      updated: true,
      status: nextStatus,
      businessNotified: notifyBusiness,
      customerNotified: false,
      customerConfirmationChanged: false,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (client) {
      try { await client.query("ROLLBACK"); } catch (rollbackError) {
        console.error("Customer issue rollback failed:", rollbackError);
      }
    }
    return jsonError(error, "Unable to update the customer issue.");
  } finally {
    client?.release();
  }
}
