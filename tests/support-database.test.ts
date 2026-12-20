import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Pool, type PoolClient } from "pg";
import {
  assertDevelopmentDatabaseBranch,
  getDevelopmentDatabaseConnections,
} from "../scripts/development-database-target.mjs";
import { hasAdminPermission, isActiveAdminMembership } from "../src/lib/admin/permissions";

test("support tickets synchronize business conversations, decisions and permissions in PostgreSQL", {
  skip: process.env.SUPPORT_INTEGRATION !== "1",
}, async () => {
  const { directConnectionString } = getDevelopmentDatabaseConnections(process.env);
  const pool = new Pool({ connectionString: directConnectionString, max: 1 });
  let client: PoolClient | undefined;
  try {
    await assertDevelopmentDatabaseBranch(pool);
    client = await pool.connect();
    await client.query("BEGIN");

    const suffix = randomUUID();
    const ownerId = `support-owner-${suffix}`;
    const adminId = `support-admin-${suffix}`;
    const email = `support-${suffix}@example.test`;
    const workspace = await client.query(
      `INSERT INTO public.business_workspaces (owner_user_id, name, slug)
       VALUES ($1, 'Support integration workspace', $2)
       RETURNING id`,
      [ownerId, `support-test-${suffix}`],
    );
    const workspaceId = workspace.rows[0].id;
    await client.query(
      `INSERT INTO public.platform_admin_memberships (user_id, role, status)
       VALUES ($1, 'support_agent', 'active')`,
      [adminId],
    );

    const request = await client.query(
      `INSERT INTO public.business_support_requests
         (owner_user_id, workspace_id, topic, subject, details)
       VALUES ($1, $2, 'API & Webhook Integration', 'Support synchronization test',
               'A database-backed support request for the integration test.')
       RETURNING id`,
      [ownerId, workspaceId],
    );
    const ticketResult = await client.query(
      `SELECT id, source_type, status, category, first_response_due_at, resolution_due_at
       FROM public.platform_admin_support_tickets
       WHERE business_support_request_id = $1`,
      [request.rows[0].id],
    );
    assert.equal(ticketResult.rowCount, 1);
    const ticket = ticketResult.rows[0];
    assert.equal(ticket.source_type, "business_support");
    assert.equal(ticket.category, "integrations_technical");
    assert.equal(ticket.status, "open");
    assert.ok(ticket.first_response_due_at);
    assert.ok(ticket.resolution_due_at);

    const activeAssignee = await client.query(
      `SELECT 1 FROM public.platform_admin_memberships
       WHERE user_id = $1 AND status = 'active'`,
      [adminId],
    );
    assert.equal(activeAssignee.rowCount, 1);
    await client.query(
      `UPDATE public.platform_admin_support_tickets
       SET assigned_admin_user_id = $2, status = 'assigned'
       WHERE id = $1`,
      [ticket.id, adminId],
    );
    await client.query(
      `INSERT INTO public.platform_admin_support_events
         (ticket_id, actor_type, actor_user_id, event_type, from_status, to_status, reason)
       VALUES ($1, 'admin', $2, 'status_changed', 'open', 'assigned', 'Assigned to support agent.')`,
      [ticket.id, adminId],
    );
    let source = await client.query(
      `SELECT status, assigned_admin_user_id
       FROM public.business_support_requests WHERE id = $1`,
      [request.rows[0].id],
    );
    assert.equal(source.rows[0].status, "assigned");
    assert.equal(source.rows[0].assigned_admin_user_id, adminId);

    await client.query(
      `INSERT INTO public.platform_admin_support_messages
         (ticket_id, sender_type, sender_user_id, sender_name, visibility, body)
       VALUES ($1, 'admin', $2, 'Support Agent', 'public', 'We are reviewing your request.')`,
      [ticket.id, adminId],
    );
    await client.query(
      `INSERT INTO public.platform_admin_support_messages
         (ticket_id, sender_type, sender_user_id, sender_name, visibility, body)
       VALUES ($1, 'admin', $2, 'Support Agent', 'internal', 'Check the tenant configuration.')`,
      [ticket.id, adminId],
    );
    await client.query(
      `UPDATE public.platform_admin_support_tickets
       SET status = 'awaiting_response', first_response_at = now()
       WHERE id = $1`,
      [ticket.id],
    );
    await client.query(
      `INSERT INTO public.platform_admin_support_events
         (ticket_id, actor_type, actor_user_id, event_type, from_status, to_status, reason)
       VALUES ($1, 'admin', $2, 'status_changed', 'assigned', 'awaiting_response', 'Requested more details.')`,
      [ticket.id, adminId],
    );
    await client.query(
      `UPDATE public.platform_admin_support_tickets
       SET priority = 'urgent', escalated_at = now()
       WHERE id = $1`,
      [ticket.id],
    );
    await client.query(
      `INSERT INTO public.platform_admin_support_events
         (ticket_id, actor_type, actor_user_id, event_type, reason)
       VALUES ($1, 'admin', $2, 'escalated', 'Urgent impact requires escalation.')`,
      [ticket.id, adminId],
    );
    const escalation = await client.query(
      `SELECT priority, escalated_at FROM public.platform_admin_support_tickets WHERE id = $1`,
      [ticket.id],
    );
    assert.equal(escalation.rows[0].priority, "urgent");
    assert.ok(escalation.rows[0].escalated_at);

    await client.query(
      `UPDATE public.platform_admin_support_tickets
       SET status = 'resolved', resolved_at = now(), resolution_summary = 'Configuration guidance sent.'
       WHERE id = $1`,
      [ticket.id],
    );
    await client.query(
      `INSERT INTO public.platform_admin_support_events
         (ticket_id, actor_type, actor_user_id, event_type, from_status, to_status, reason)
       VALUES ($1, 'admin', $2, 'status_changed', 'awaiting_response', 'resolved', 'Configuration guidance sent.')`,
      [ticket.id, adminId],
    );
    source = await client.query(
      `SELECT status, resolved_at FROM public.business_support_requests WHERE id = $1`,
      [request.rows[0].id],
    );
    assert.equal(source.rows[0].status, "resolved");
    assert.ok(source.rows[0].resolved_at);

    await client.query(
      `INSERT INTO public.platform_admin_support_messages
         (ticket_id, sender_type, sender_user_id, sender_name, visibility, body)
       VALUES ($1, 'business', $2, 'Business team', 'public', 'The guidance worked; thank you.')`,
      [ticket.id, ownerId],
    );
    await client.query(
      `UPDATE public.platform_admin_support_tickets
       SET status = 'in_progress', resolved_at = NULL, closed_at = NULL
       WHERE id = $1`,
      [ticket.id],
    );
    await client.query(
      `INSERT INTO public.platform_admin_support_events
         (ticket_id, actor_type, actor_user_id, event_type, from_status, to_status, reason)
       VALUES ($1, 'business', $2, 'reopened', 'resolved', 'in_progress', 'Issue persists after the fix.')`,
      [ticket.id, ownerId],
    );
    const portalView = await client.query(
      `SELECT message.body
       FROM public.platform_admin_support_messages message
       WHERE message.ticket_id = $1 AND message.visibility = 'public'
       ORDER BY message.created_at, message.id`,
      [ticket.id],
    );
    assert.equal(portalView.rowCount, 3);
    assert.ok(portalView.rows.some((message) => message.body === "The guidance worked; thank you."));
    assert.ok(!portalView.rows.some((message) => message.body.includes("tenant configuration")));
    source = await client.query(
      `SELECT status FROM public.business_support_requests WHERE id = $1`,
      [request.rows[0].id],
    );
    assert.equal(source.rows[0].status, "in_progress");
    const history = await client.query(
      `SELECT event_type, to_status
       FROM public.platform_admin_support_events
       WHERE ticket_id = $1
       ORDER BY created_at, id`,
      [ticket.id],
    );
    assert.ok(history.rows.some((event) => event.event_type === "escalated"));
    assert.ok(history.rows.some((event) => event.event_type === "reopened"));
    assert.ok(history.rows.some((event) => event.to_status === "resolved"));

    const notification = await client.query(
      `INSERT INTO public.workspace_notifications
         (workspace_id, recipient_user_id, category, title, body, status)
       VALUES ($1, $2, 'support', 'Support ticket updated', 'Ticket status changed.', 'unread')
       RETURNING id`,
      [workspaceId, ownerId],
    );
    assert.ok(notification.rowCount);
    await client.query(
      `INSERT INTO public.platform_admin_audit_logs (actor_user_id, action, resource, resource_id)
       VALUES ($1, 'support.ticket.update', 'support_ticket', $2)`,
      [adminId, String(ticket.id)],
    );

    const consumerTicket = await client.query(
      `INSERT INTO public.platform_admin_support_tickets
         (source_type, requester_name, requester_email, requester_email_hash, subject,
          initial_message, category, feedback_token_hash)
       VALUES ('consumer_enquiry', 'Consumer test', $1, repeat('a', 64),
               'Consumer account enquiry', 'Consumer contact form integration test.',
               'account_login', repeat('b', 64))
       RETURNING id, requester_user_id, workspace_id`,
      [email],
    );
    assert.equal(consumerTicket.rows[0].requester_user_id, null);
    assert.equal(consumerTicket.rows[0].workspace_id, null);
    await client.query(
      `UPDATE public.platform_admin_support_tickets
       SET satisfaction_rating = 5, satisfaction_received_at = now(), feedback_token_hash = NULL
       WHERE id = $1 AND source_type = 'consumer_enquiry'`,
      [consumerTicket.rows[0].id],
    );
    const feedback = await client.query(
      `SELECT satisfaction_rating FROM public.platform_admin_support_tickets WHERE id = $1`,
      [consumerTicket.rows[0].id],
    );
    assert.equal(feedback.rows[0].satisfaction_rating, 5);

    const analytics = await client.query(
      `SELECT count(*)::int AS total,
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
    );
    assert.equal(analytics.rows[0].total, 2);
    assert.ok(Number(analytics.rows[0].average_resolution_minutes) >= 0);
    const trends = await client.query(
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
       FROM monthly GROUP BY month ORDER BY month`,
    );
    assert.equal(trends.rows.reduce((sum, month) => sum + month.created, 0), 2);
    assert.equal(trends.rows.reduce((sum, month) => sum + month.resolved, 0), 1);
    const resolutionHistory = history.rows.filter((event) =>
      ["resolved", "reopened", "closed"].includes(event.event_type) ||
      ["resolved", "closed"].includes(event.to_status),
    );
    assert.equal(resolutionHistory.length, 2);

    assert.equal(hasAdminPermission("support_agent", "support.reply"), true);
    assert.equal(hasAdminPermission("support_agent", "support.note"), true);
    assert.equal(hasAdminPermission("analyst", "support.reply"), false);
    assert.equal(hasAdminPermission("moderator", "support.read"), false);
    assert.equal(isActiveAdminMembership({ role: "support_agent", status: "active" }), true);
    assert.equal(isActiveAdminMembership({ role: "support_agent", status: "suspended" }), false);

    await client.query("ROLLBACK");
  } catch (error) {
    if (client) await client.query("ROLLBACK");
    throw error;
  } finally {
    client?.release();
    await pool.end();
  }
});
