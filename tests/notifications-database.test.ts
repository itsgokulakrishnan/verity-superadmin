import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Pool, type PoolClient } from "pg";
import {
  assertDevelopmentDatabaseBranch,
  getDevelopmentDatabaseConnections,
} from "../scripts/development-database-target.mjs";
import {
  deliverNotificationCampaign,
  previewNotificationCampaign,
} from "../src/lib/admin/notifications";

test("platform notifications create, target, suppress, schedule and synchronize across feeds", {
  skip: process.env.NOTIFICATIONS_INTEGRATION !== "1",
}, async () => {
  const { directConnectionString } = getDevelopmentDatabaseConnections(process.env);
  const pool = new Pool({ connectionString: directConnectionString, max: 2 });
  let client: PoolClient | undefined;
  try {
    await assertDevelopmentDatabaseBranch(pool);
    client = await pool.connect();
    await client.query("BEGIN");
    const suffix = randomUUID();
    const consumer = await client!.query<{ id: string }>(
      `SELECT account.id::text
       FROM neon_auth."user" account
       WHERE account."emailVerified" = true AND account.banned = false
         AND NOT EXISTS (
           SELECT 1 FROM public.platform_admin_memberships admin
           WHERE admin.user_id = account.id::text AND admin.status = 'active'
         )
         AND NOT EXISTS (
           SELECT 1 FROM public.workspace_memberships member
           WHERE member.user_id = account.id::text AND member.status = 'active'
         )
       ORDER BY account.id LIMIT 1`,
    );
    const administrator = await client!.query<{ id: string }>(
      `SELECT membership.user_id AS id
       FROM public.platform_admin_memberships membership
       JOIN neon_auth."user" account ON account.id::text = membership.user_id
       WHERE membership.status = 'active' AND membership.role = 'super_admin'
         AND account."emailVerified" = true AND account.banned = false
       ORDER BY membership.user_id LIMIT 1`,
    );
    assert.ok(consumer.rows[0]);
    assert.ok(administrator.rows[0]);
    const consumerId = consumer.rows[0].id;
    const adminId = administrator.rows[0].id;
    const supportEmail = `notifications-${suffix}@example.test`;

    await client!.query("SAVEPOINT notification_preference_guard");
    await client!.query(
      `INSERT INTO public.platform_notification_preferences (user_id, category, enabled)
       VALUES ($1, 'platform_announcement', true)
       ON CONFLICT (user_id, category) DO UPDATE SET enabled = true, updated_at = now()`,
      [consumerId],
    );
    await assert.rejects(
      client!.query(
        `INSERT INTO public.platform_notification_preferences (user_id, category, enabled)
         VALUES ($1, 'account_security', false)`,
        [consumerId],
      ),
      /Mandatory notification categories cannot be disabled/,
    );
    await client!.query("ROLLBACK TO SAVEPOINT notification_preference_guard");
    await client!.query(
      `INSERT INTO public.platform_notification_preferences (user_id, category, enabled)
       VALUES ($1, 'platform_announcement', true)
       ON CONFLICT (user_id, category) DO UPDATE SET enabled = true, updated_at = now()`,
      [consumerId],
    );
    const preferenceHistory = await client!.query(
      `INSERT INTO public.platform_notification_preference_history
         (user_id, category, enabled, changed_by)
       VALUES ($1, 'platform_announcement', true, $1)
       RETURNING id`,
      [consumerId],
    );
    assert.equal(preferenceHistory.rowCount, 1);

    const createdTemplate = await client!.query(
      `INSERT INTO public.platform_notification_templates
        (template_key, name, audience, category, priority, title_template,
         body_template, href_template, status, created_by, updated_by)
       VALUES ($1, 'Notification test template', 'all', 'support_ticket', 'normal',
               'Support update for {{accountName}}', 'Open {{actionUrl}}',
               '/account', 'active', $2, $2)
       RETURNING id`,
      [`notification-test-${suffix}`, adminId],
    );
    await client!.query(
      `INSERT INTO public.platform_notification_template_revisions
         (template_id, version, snapshot, changed_by, change_note)
       VALUES ($1, 1, jsonb_build_object('name', 'Notification test template'), $2, 'integration test')`,
      [createdTemplate.rows[0].id, adminId],
    );
    const revision = await client!.query(
      `SELECT version FROM public.platform_notification_template_revisions
       WHERE template_id = $1`,
      [createdTemplate.rows[0].id],
    );
    assert.deepEqual(revision.rows.map((row) => row.version), [1]);

    const synchronizedCampaign = await client!.query(
      `INSERT INTO public.platform_notification_campaigns
         (template_id, name, audience, category, purpose, priority,
          title_template, body_template, href_template, created_by, updated_by)
       VALUES ($1, 'Notification synchronization test', 'all', 'support_ticket',
               'transactional', 'normal', 'Update for {{accountName}}',
               'Review {{actionUrl}}', '/account', $2, $2)
       RETURNING id::text`,
      [createdTemplate.rows[0].id, adminId],
    );
    const campaignId = synchronizedCampaign.rows[0].id;
    const audiencePreview = await previewNotificationCampaign(client!, {
      audience: "all",
      category: "support_ticket",
    });
    assert.ok(audiencePreview.targeted >= 2, "consumer and admin audiences should use eligible verified records");
    const delivery = await deliverNotificationCampaign(client!, campaignId, adminId);
    assert.ok(delivery && delivery.delivered >= 2);

    const platformDeliveries = await client!.query(
      `SELECT 'consumer' AS platform, count(*)::int AS count
       FROM public.consumer_account_notifications WHERE campaign_id = $1
       UNION ALL
       SELECT 'business', count(*)::int
       FROM public.workspace_notifications WHERE campaign_id = $1
       UNION ALL
       SELECT 'administrator', count(*)::int
       FROM public.platform_admin_notifications WHERE campaign_id = $1`,
      [campaignId],
    );
    assert.ok(Number(platformDeliveries.rows.find((row) => row.platform === "consumer")?.count) > 0);
    assert.ok(Number(platformDeliveries.rows.find((row) => row.platform === "administrator")?.count) > 0);
    assert.equal(await deliverNotificationCampaign(client!, campaignId, adminId), null);
    const duplicateCheck = await client!.query(
      `SELECT count(*)::int AS count
       FROM (
         SELECT id FROM public.consumer_account_notifications WHERE campaign_id = $1
         UNION ALL
         SELECT id FROM public.workspace_notifications WHERE campaign_id = $1
         UNION ALL
         SELECT id FROM public.platform_admin_notifications WHERE campaign_id = $1
       ) deliveries`,
      [campaignId],
    );
    assert.equal(duplicateCheck.rows[0].count, delivery?.delivered);

    const suppressedCampaign = await client!.query(
      `INSERT INTO public.platform_notification_campaigns
         (name, audience, category, purpose, priority, title_template, body_template,
          href_template, created_by, updated_by)
       VALUES ('Notification preference suppression test', 'consumer', 'review_update',
               'transactional', 'normal', 'Review update', 'A review changed.',
               '/account', $1, $1)
       RETURNING id::text`,
      [adminId],
    );
    await client!.query(
      `INSERT INTO public.platform_notification_preferences (user_id, category, enabled)
       VALUES ($1, 'review_update', false)
       ON CONFLICT (user_id, category) DO UPDATE SET enabled = false, updated_at = now()`,
      [consumerId],
    );
    const suppressedPreview = await previewNotificationCampaign(client!, {
      audience: "consumer",
      category: "review_update",
    });
    assert.equal(suppressedPreview.eligible, 0);
    const suppressedDelivery = await deliverNotificationCampaign(
      client!,
      suppressedCampaign.rows[0].id,
      adminId,
    );
    assert.equal(suppressedDelivery?.delivered, 0);
    assert.equal(suppressedDelivery?.suppressed, suppressedPreview.targeted);

    const workspace = await client!.query(
      `INSERT INTO public.business_workspaces (owner_user_id, name, slug)
       VALUES ($1, 'Notification integration workspace', $2)
       RETURNING id`,
      [consumerId, `notification-test-${suffix}`],
    );
    await client!.query(
      `INSERT INTO public.workspace_memberships (workspace_id, user_id, role, status)
       VALUES ($1, $2, 'owner', 'active')`,
      [workspace.rows[0].id, consumerId],
    );
    const businessCampaign = await client!.query(
      `INSERT INTO public.platform_notification_campaigns
         (name, audience, category, purpose, priority, title_template, body_template,
          href_template, created_by, updated_by)
       VALUES ('Notification business feed test', 'business', 'customer_issue',
               'transactional', 'high', 'Business update', 'Open your issue.',
               '/screens/notifications_activity.html', $1, $1)
       RETURNING id::text`,
      [adminId],
    );
    const businessDelivery = await deliverNotificationCampaign(
      client!,
      businessCampaign.rows[0].id,
      adminId,
    );
    assert.equal(businessDelivery?.delivered, 1);
    const scopedBusinessNotification = await client!.query(
      `SELECT notification.id
       FROM public.workspace_notifications notification
       JOIN public.workspace_memberships member
         ON member.workspace_id = notification.workspace_id
        AND member.user_id = notification.recipient_user_id
       WHERE notification.campaign_id = $1 AND member.user_id = $2`,
      [businessCampaign.rows[0].id, consumerId],
    );
    assert.equal(scopedBusinessNotification.rowCount, 1);

    const scheduledCampaign = await client!.query(
      `INSERT INTO public.platform_notification_campaigns
         (name, audience, category, purpose, priority, title_template, body_template,
          href_template, status, scheduled_at, created_by, updated_by)
       VALUES ('Notification scheduled test', 'administrator', 'account_security',
               'transactional', 'urgent', 'Security notice', 'Review your account.',
               '/admin/notifications', 'scheduled', now() - interval '1 minute', $1, $1)
       RETURNING id::text`,
      [adminId],
    );
    const scheduledDelivery = await deliverNotificationCampaign(
      client!,
      scheduledCampaign.rows[0].id,
      adminId,
      true,
    );
    assert.ok(scheduledDelivery && scheduledDelivery.delivered >= 1);
    const scheduledStatus = await client!.query(
      `SELECT campaign.status, run.status AS run_status
       FROM public.platform_notification_campaigns campaign
       JOIN public.platform_notification_campaign_runs run ON run.campaign_id = campaign.id
       WHERE campaign.id = $1`,
      [scheduledCampaign.rows[0].id],
    );
    assert.deepEqual(scheduledStatus.rows[0], { status: "published", run_status: "completed" });

    const ticket = await client!.query(
      `INSERT INTO public.platform_admin_support_tickets
         (source_type, requester_user_id, requester_name, requester_email, subject,
          initial_message, category, assigned_admin_user_id)
       VALUES ('consumer_enquiry', $1, 'Notification Test User', $2,
               'Notification trigger test', 'A database-backed support notification test.',
               'general', $3)
       RETURNING id`,
      [consumerId, supportEmail, adminId],
    );
    await client!.query(
      `UPDATE public.platform_admin_support_tickets
       SET priority = 'urgent', escalated_at = now(), updated_at = now()
       WHERE id = $1`,
      [ticket.rows[0].id],
    );
    const escalationState = await client!.query(
      `SELECT escalated_at FROM public.platform_admin_support_tickets WHERE id = $1`,
      [ticket.rows[0].id],
    );
    assert.ok(escalationState.rows[0]?.escalated_at, "the escalation update must persist");
    const publicReply = await client!.query(
      `INSERT INTO public.platform_admin_support_messages
         (ticket_id, sender_type, sender_user_id, sender_name, visibility, body)
       VALUES ($1, 'admin', $2, 'Support Agent', 'public', 'We have replied to your request.')
       RETURNING id`,
      [ticket.rows[0].id, adminId],
    );
    await client!.query(
      `INSERT INTO public.platform_admin_support_messages
         (ticket_id, sender_type, sender_user_id, sender_name, visibility, body)
       VALUES ($1, 'admin', $2, 'Support Agent', 'internal', 'Private staff note is not a customer notification.')`,
      [ticket.rows[0].id, adminId],
    );
    const supportNotification = await client!.query(
      `SELECT id, category, title, idempotency_key
       FROM public.consumer_account_notifications
       WHERE idempotency_key = $1`,
      [`support-reply:${publicReply.rows[0].id}`],
    );
    assert.equal(supportNotification.rowCount, 1);
    assert.equal(supportNotification.rows[0].category, "support_ticket");
    const staffNotices = await client!.query(
      `SELECT title, priority FROM public.platform_admin_notifications
       WHERE user_id = $1 AND source = 'event'
         AND href = $2`,
      [adminId, `/admin/support?ticket=${ticket.rows[0].id}`],
    );
    assert.ok(staffNotices.rows.some((row) => row.title === "Support ticket assigned"));
    assert.ok(
      staffNotices.rows.some((row) => row.title === "Support ticket escalated"),
      `expected an escalation notice, received ${JSON.stringify(staffNotices.rows)}`,
    );
    const idempotentMessageCount = await client!.query(
      `SELECT count(*)::int AS count FROM public.consumer_account_notifications
       WHERE user_id = $1 AND category = 'support_ticket'
         AND title = 'A VERITY support agent replied'`,
      [consumerId],
    );
    assert.equal(idempotentMessageCount.rows[0].count, 1);

    await client!.query("ROLLBACK");
    client.release();
    client = undefined;
  } catch (error) {
    if (client) {
      await client.query("ROLLBACK");
      client.release();
      client = undefined;
    }
    throw error;
  } finally {
    if (client) {
      await client.query("ROLLBACK");
      client.release();
    }
    await pool.end();
  }
});
