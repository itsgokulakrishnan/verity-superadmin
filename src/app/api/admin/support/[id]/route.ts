import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { getPool } from "@/lib/admin/db";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { hasAdminPermission } from "@/lib/admin/permissions";
import { jsonError } from "@/lib/admin/http";
import {
  isSupportCategory,
  isSupportPriority,
  isSupportStatus,
  normalizeSupportTags,
} from "@/lib/admin/support";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type RouteContext = { params: Promise<{ id: string }> };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function GET(request: NextRequest, context: RouteContext): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "support.read");
    const canReadPii = hasAdminPermission(admin.role, "support.pii.read");
    const canReadFeedback = hasAdminPermission(admin.role, "support.feedback.read");
    const { id } = await context.params;
    if (!/^\d+$/.test(id)) {
      return NextResponse.json({ error: "Support ticket not found." }, { status: 404 });
    }

    const pool = getPool();
    const [ticket, messages, events, links] = await Promise.all([
      pool.query(
        `SELECT ticket.id::text AS id, ticket.source_type, ticket.business_support_request_id::text,
                ticket.workspace_id::text, ticket.requester_user_id, ticket.subject,
                ticket.initial_message, ticket.category, ticket.priority, ticket.status,
                ticket.assigned_admin_user_id, ticket.tags, ticket.first_response_due_at,
                ticket.resolution_due_at, ticket.first_response_at, ticket.resolved_at,
                ticket.closed_at, ticket.escalated_at, ticket.duplicate_of_ticket_id::text,
                ticket.resolution_summary,
                CASE WHEN $3::boolean THEN ticket.satisfaction_rating ELSE NULL END AS satisfaction_rating,
                CASE WHEN $3::boolean THEN ticket.satisfaction_comment ELSE NULL END AS satisfaction_comment,
                CASE WHEN $3::boolean THEN ticket.satisfaction_received_at ELSE NULL END AS satisfaction_received_at,
                ticket.created_at, ticket.updated_at,
                CASE WHEN $2::boolean THEN ticket.requester_name
                     WHEN ticket.source_type = 'business_support' THEN workspace.name
                     ELSE 'Customer' END AS requester_name,
                CASE WHEN $2::boolean THEN ticket.requester_email ELSE NULL END AS requester_email,
                workspace.name AS business_name,
                CASE WHEN $2::boolean THEN workspace.owner_user_id ELSE NULL END AS business_owner_user_id
         FROM public.platform_admin_support_tickets ticket
         LEFT JOIN public.business_workspaces workspace ON workspace.id = ticket.workspace_id
         WHERE ticket.id = $1`,
        [id, canReadPii, canReadFeedback],
      ),
      pool.query(
        `SELECT id::text AS id, sender_type, sender_user_id, sender_name, visibility, body, created_at
         FROM public.platform_admin_support_messages
         WHERE ticket_id = $1
         ORDER BY created_at, id`,
        [id],
      ),
      pool.query(
        `SELECT id::text AS id, actor_type, actor_user_id, event_type, from_status,
                to_status, reason, metadata, created_at
         FROM public.platform_admin_support_events
         WHERE ticket_id = $1
         ORDER BY created_at DESC, id DESC`,
        [id],
      ),
      pool.query(
        `SELECT resource_type, resource_id, linked_by, created_at
         FROM public.platform_admin_support_ticket_links
         WHERE ticket_id = $1
         ORDER BY created_at DESC, id DESC`,
        [id],
      ),
    ]);

    if (!ticket.rowCount) {
      return NextResponse.json({ error: "Support ticket not found." }, { status: 404 });
    }
    await recordAdminAction(admin, "support.ticket.read", "support_ticket", {
      ticketId: Number(id),
      piiVisible: canReadPii,
    });
    const record = ticket.rows[0];
    return NextResponse.json({
      ticket: record,
      account: record.source_type === "business_support"
        ? {
            type: "business",
            name: record.business_name,
            workspaceId: record.workspace_id,
            ownerUserId: record.business_owner_user_id,
          }
        : {
            type: "consumer_enquiry",
            authenticated: false,
            notice: "This enquiry is not linked to a persistent consumer account or authenticated customer identity.",
          },
      messages: messages.rows,
      timeline: events.rows,
      resolutionHistory: events.rows.filter((event) =>
        ["resolved", "reopened", "closed"].includes(String(event.event_type)) ||
        ["resolved", "closed"].includes(String(event.to_status)),
      ),
      relatedRecords: links.rows,
      attachmentNotice: "Attachments are disabled until secure storage and malware scanning are configured.",
      customerNotifications: "No customer notification was sent; email, WhatsApp and SMS integrations are deferred.",
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return jsonError(error, "Unable to load the support ticket.");
  }
}

export async function PATCH(request: NextRequest, context: RouteContext): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const { id } = await context.params;
    if (!/^\d+$/.test(id)) {
      return NextResponse.json({ error: "Support ticket not found." }, { status: 404 });
    }

    const payload: unknown = await request.json().catch(() => null);
    if (!isRecord(payload)) {
      return NextResponse.json({ error: "A support ticket update is required." }, { status: 400 });
    }

    const status = typeof payload.status === "string" ? payload.status : undefined;
    const priority = typeof payload.priority === "string" ? payload.priority : undefined;
    const category = typeof payload.category === "string" ? payload.category : undefined;
    const assignee = payload.assignedAdminUserId === null
      ? null
      : typeof payload.assignedAdminUserId === "string"
        ? payload.assignedAdminUserId.trim()
        : undefined;
    const dueAt = payload.dueAt === null
      ? null
      : typeof payload.dueAt === "string" ? new Date(payload.dueAt) : undefined;
    const reason = typeof payload.reason === "string" ? payload.reason.trim() : "";
    const reply = typeof payload.reply === "string" ? payload.reply.trim() : "";
    const internalNote = typeof payload.internalNote === "string" ? payload.internalNote.trim() : "";
    const resolutionSummary = typeof payload.resolutionSummary === "string"
      ? payload.resolutionSummary.trim()
      : undefined;
    const tags = payload.tags === undefined ? undefined : normalizeSupportTags(payload.tags);
    const escalate = payload.escalate === true;
    const duplicateOfTicketId = payload.duplicateOfTicketId === null
      ? null
      : typeof payload.duplicateOfTicketId === "string" ? payload.duplicateOfTicketId.trim() : undefined;
    const changesStatus = status !== undefined;
    const changesPriority = priority !== undefined;
    const changesCategory = category !== undefined;
    const changesAssignment = assignee !== undefined;
    const changesDeadline = dueAt !== undefined;
    const changesTags = tags !== undefined;
    const changesResolution = resolutionSummary !== undefined;
    const links = Array.isArray(payload.relatedRecords) ? payload.relatedRecords : [];
    const hasOperation = changesStatus || changesPriority || changesCategory || changesAssignment || changesDeadline ||
      changesTags || changesResolution || escalate || duplicateOfTicketId !== undefined ||
      reply.length > 0 || internalNote.length > 0 || links.length > 0;

    if (
      !hasOperation ||
      (status !== undefined && !isSupportStatus(status)) ||
      (priority !== undefined && !isSupportPriority(priority)) ||
      (category !== undefined && !isSupportCategory(category)) ||
      (assignee !== undefined && assignee !== null && !assignee) ||
      (dueAt instanceof Date && Number.isNaN(dueAt.valueOf())) ||
      (reply.length > 5000) ||
      (internalNote.length > 5000) ||
      (resolutionSummary !== undefined && resolutionSummary.length > 5000) ||
      (payload.tags !== undefined && tags === null) ||
      (payload.relatedRecords !== undefined && !Array.isArray(payload.relatedRecords)) ||
      (duplicateOfTicketId !== undefined && duplicateOfTicketId !== null && !/^\d+$/.test(duplicateOfTicketId)) ||
      links.length > 8 ||
      (      (changesStatus || changesPriority || changesCategory || changesAssignment || changesDeadline || changesTags || changesResolution ||
        escalate || duplicateOfTicketId !== undefined || links.length > 0) && (reason.length < 5 || reason.length > 2000))
    ) {
      return NextResponse.json({ error: "Provide valid ticket fields and a reason of at least five characters for ticket changes." }, { status: 400 });
    }

    const admin = await requireAdminPermission(request, "support.read");
    if ((changesStatus || changesPriority || changesCategory || changesDeadline || changesTags || changesResolution || duplicateOfTicketId !== undefined) &&
      !hasAdminPermission(admin.role, "support.manage")) {
      return NextResponse.json({ error: "You do not have permission to manage support tickets." }, { status: 403 });
    }
    if (changesAssignment && !hasAdminPermission(admin.role, "support.assign")) {
      return NextResponse.json({ error: "You do not have permission to assign support tickets." }, { status: 403 });
    }
    if (reply && !hasAdminPermission(admin.role, "support.reply")) {
      return NextResponse.json({ error: "You do not have permission to reply to support tickets." }, { status: 403 });
    }
    if (internalNote && !hasAdminPermission(admin.role, "support.note")) {
      return NextResponse.json({ error: "You do not have permission to add internal notes." }, { status: 403 });
    }
    if (escalate && !hasAdminPermission(admin.role, "support.escalate")) {
      return NextResponse.json({ error: "You do not have permission to escalate support tickets." }, { status: 403 });
    }

    if (assignee) {
      const active = await getPool().query(
        `SELECT 1 FROM public.platform_admin_memberships WHERE user_id = $1 AND status = 'active'`,
        [assignee],
      );
      if (!active.rowCount) {
        return NextResponse.json({ error: "The selected administrator is not active." }, { status: 400 });
      }
    }

    client = await getPool().connect();
    await client.query("BEGIN");
    const found = await client.query(
      `SELECT id, source_type, workspace_id, requester_user_id, status, priority,
              assigned_admin_user_id, first_response_at, resolved_at, closed_at,
              duplicate_of_ticket_id
       FROM public.platform_admin_support_tickets
       WHERE id = $1
       FOR UPDATE`,
      [id],
    );
    if (!found.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Support ticket not found." }, { status: 404 });
    }
    const current = found.rows[0];
    const nextStatus = status ?? current.status;
    const nextPriority = escalate ? "urgent" : priority ?? current.priority;
    const nextAssignee = assignee === undefined ? current.assigned_admin_user_id : assignee;
    const autoAssignedStatus = changesAssignment && !changesStatus
      ? (nextAssignee && current.status === "open" ? "assigned"
        : !nextAssignee && current.status === "assigned" ? "open" : nextStatus)
      : nextStatus;
    const finalStatus = reply ? (status ?? "awaiting_response") : autoAssignedStatus;
    const reopened = ["resolved", "closed"].includes(String(current.status)) &&
      finalStatus !== current.status && !["resolved", "closed"].includes(finalStatus);
    const nextResolvedAt = finalStatus === "resolved" ? current.resolved_at ?? new Date() : reopened ? null : current.resolved_at;
    const nextClosedAt = finalStatus === "closed" ? current.closed_at ?? new Date() : reopened ? null : current.closed_at;
    const hasTicketFields = changesStatus || changesPriority || changesCategory || changesAssignment || changesDeadline ||
      changesTags || changesResolution || escalate || duplicateOfTicketId !== undefined || reply;
    const updated = await client.query(
      `UPDATE public.platform_admin_support_tickets
       SET status = $2,
           priority = $3,
           assigned_admin_user_id = $4,
           resolution_due_at = CASE WHEN $5::boolean THEN $6::timestamptz ELSE resolution_due_at END,
           tags = CASE WHEN $7::boolean THEN $8::text[] ELSE tags END,
           resolution_summary = CASE WHEN $9::boolean THEN NULLIF($10::text, '') ELSE resolution_summary END,
           duplicate_of_ticket_id = CASE WHEN $11::boolean THEN $12::bigint ELSE duplicate_of_ticket_id END,
           first_response_at = CASE WHEN $13::boolean THEN COALESCE(first_response_at, now()) ELSE first_response_at END,
           resolved_at = $14,
           closed_at = $15,
           escalated_at = CASE WHEN $16::boolean THEN COALESCE(escalated_at, now()) ELSE escalated_at END,
           updated_at = now(),
           category = CASE WHEN $17::boolean THEN $18::text ELSE category END
       WHERE id = $1
       RETURNING id::text AS id, status, priority, assigned_admin_user_id, resolution_due_at, tags`,
      [
        id,
        finalStatus,
        nextPriority,
        nextAssignee,
        changesDeadline,
        dueAt ?? null,
        changesTags,
        tags ?? [],
        changesResolution,
        resolutionSummary ?? null,
        duplicateOfTicketId !== undefined,
        duplicateOfTicketId,
        Boolean(reply),
        nextResolvedAt,
        nextClosedAt,
        escalate,
        changesCategory,
        category ?? null,
      ],
    );

    if (duplicateOfTicketId) {
      const duplicate = await client.query(
        `SELECT id FROM public.platform_admin_support_tickets
         WHERE id = $1 AND id <> $2 AND duplicate_of_ticket_id IS NULL
         FOR UPDATE`,
        [duplicateOfTicketId, id],
      );
      if (!duplicate.rowCount) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Choose an existing, non-duplicate ticket other than this ticket." }, { status: 400 });
      }
      await client.query(
        `UPDATE public.platform_admin_support_tickets SET status = 'closed', closed_at = now(), updated_at = now()
         WHERE id = $1`,
        [id],
      );
      updated.rows[0].status = "closed";
    }

    if (reply) {
      await client.query(
        `INSERT INTO public.platform_admin_support_messages
           (ticket_id, sender_type, sender_user_id, sender_name, visibility, body)
         VALUES ($1, 'admin', $2, $3, 'public', $4)`,
        [id, admin.id, admin.name, reply],
      );
    }
    if (internalNote) {
      await client.query(
        `INSERT INTO public.platform_admin_support_messages
           (ticket_id, sender_type, sender_user_id, sender_name, visibility, body)
         VALUES ($1, 'admin', $2, $3, 'internal', $4)`,
        [id, admin.id, admin.name, internalNote],
      );
    }

    if (changesStatus || reopened) {
      await client.query(
        `INSERT INTO public.platform_admin_support_events
           (ticket_id, actor_type, actor_user_id, event_type, from_status, to_status, reason)
         VALUES ($1, 'admin', $2, $3, $4, $5, $6)`,
        [id, admin.id, reopened ? "reopened" : "status_changed", current.status, finalStatus, reason],
      );
    }
    if (changesPriority || escalate) {
      await client.query(
        `INSERT INTO public.platform_admin_support_events
           (ticket_id, actor_type, actor_user_id, event_type, reason, metadata)
         VALUES ($1, 'admin', $2, $3, $4, $5::jsonb)`,
        [id, admin.id, escalate ? "escalated" : "priority_changed", reason, JSON.stringify({ priority: nextPriority })],
      );
    }
    if (changesAssignment) {
      await client.query(
        `INSERT INTO public.platform_admin_support_events
           (ticket_id, actor_type, actor_user_id, event_type, reason, metadata)
         VALUES ($1, 'admin', $2, 'assigned', $3, $4::jsonb)`,
        [id, admin.id, reason, JSON.stringify({ assignedAdminUserId: nextAssignee })],
      );
    }
    if (changesCategory || changesDeadline || changesTags || changesResolution || duplicateOfTicketId !== undefined) {
      await client.query(
        `INSERT INTO public.platform_admin_support_events
           (ticket_id, actor_type, actor_user_id, event_type, reason, metadata)
         VALUES ($1, 'admin', $2, $3, $4, $5::jsonb)`,
        [
          id,
          admin.id,
          duplicateOfTicketId ? "duplicate_linked" : changesResolution ? "resolution_recorded" : changesCategory ? "category_changed" : "ticket_updated",
          reason,
          JSON.stringify({
            dueAt: changesDeadline ? (dueAt ?? null) : undefined,
            tags: changesTags ? tags : undefined,
            category: changesCategory ? category : undefined,
            duplicateOfTicketId: duplicateOfTicketId ?? undefined,
          }),
        ],
      );
    }
    if (reply) {
      await client.query(
        `INSERT INTO public.platform_admin_support_events
           (ticket_id, actor_type, actor_user_id, event_type, from_status, to_status, reason)
         VALUES ($1, 'admin', $2, 'public_reply', $3, $4, 'Public response sent.')`,
        [id, admin.id, current.status, finalStatus],
      );
    }
    if (internalNote) {
      await client.query(
        `INSERT INTO public.platform_admin_support_events
           (ticket_id, actor_type, actor_user_id, event_type, reason)
         VALUES ($1, 'admin', $2, 'internal_note', 'Internal note added.')`,
        [id, admin.id],
      );
    }

    for (const rawLink of links) {
      if (!isRecord(rawLink) || typeof rawLink.type !== "string" ||
          typeof rawLink.id !== "string" || !/^\d+$/.test(rawLink.id)) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Related records must have a supported type and numeric ID." }, { status: 400 });
      }
      const type = rawLink.type;
      const tableByType: Record<string, string> = {
        review: "business_reviews",
        subscription: "workspace_subscriptions",
        verification: "business_verifications",
        dispute: "review_disputes",
      };
      const table = tableByType[type];
      if (!table || !current.workspace_id) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Related records can only be linked to a business ticket." }, { status: 400 });
      }
      const target = await client.query(
        `SELECT 1 FROM public.${table} WHERE id::text = $1 AND workspace_id = $2`,
        [rawLink.id, current.workspace_id],
      );
      if (!target.rowCount) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "The related record was not found in this business workspace." }, { status: 400 });
      }
      await client.query(
        `INSERT INTO public.platform_admin_support_ticket_links
           (ticket_id, resource_type, resource_id, linked_by)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (ticket_id, resource_type, resource_id) DO NOTHING`,
        [id, type, rawLink.id, admin.id],
      );
    }

    if (hasTicketFields || internalNote || links.length) {
      await recordAdminAction(admin, "support.ticket.update", "support_ticket", {
        ticketId: Number(id),
        status: finalStatus,
        priority: nextPriority,
        category: category ?? null,
        assignedAdminUserId: nextAssignee,
        publicReply: Boolean(reply),
        internalNote: Boolean(internalNote),
        escalated: escalate,
        customerNotificationSent: false,
      }, client);
    }

    const notifyBusiness = current.source_type === "business_support" &&
      (Boolean(reply) || changesStatus || reopened);
    if (notifyBusiness) {
      await client.query(
        `INSERT INTO public.workspace_notifications
           (workspace_id, recipient_user_id, category, title, body, status)
         VALUES ($1, $2, 'support', $3, $4, 'unread')`,
        [
          current.workspace_id,
          current.requester_user_id,
          reply ? "VERITY Support replied" : "Your support ticket was updated",
          `Ticket #${id} is now ${String(finalStatus).replaceAll("_", " ")}.`,
        ],
      );
    }

    await client.query("COMMIT");
    return NextResponse.json({
      updated: true,
      ticket: updated.rows[0],
      businessNotified: notifyBusiness,
      customerNotified: false,
      attachmentsEnabled: false,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (client) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Support ticket rollback failed:", rollbackError);
      }
    }
    return jsonError(error, "Unable to update the support ticket.");
  } finally {
    client?.release();
  }
}
