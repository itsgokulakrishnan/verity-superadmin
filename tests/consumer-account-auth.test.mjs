import assert from "node:assert/strict";
import test from "node:test";
import { Pool } from "pg";
import {
  assertDevelopmentDatabaseBranch,
  getDevelopmentDatabaseConnections,
} from "../scripts/development-database-target.mjs";

test("consumer account schema and public support notifications stay user-scoped", {
  skip: process.env.CONSUMER_AUTH_INTEGRATION !== "1",
}, async () => {
  const { directConnectionString } = getDevelopmentDatabaseConnections(process.env);
  const pool = new Pool({ connectionString: directConnectionString, max: 1 });
  const client = await pool.connect();
  const userId = `consumer-auth-test-${Date.now()}-${process.pid}`;

  try {
    await client.query("BEGIN");
    await assertDevelopmentDatabaseBranch(client);

    const reviewColumn = await client.query(
      `SELECT column_name
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'reviews'
         AND column_name = 'reviewer_user_id'`,
    );
    assert.equal(reviewColumn.rowCount, 1);

    await client.query(
      `INSERT INTO consumer_user_profiles (user_id, display_name)
       VALUES ($1, 'Auth test user')`,
      [userId],
    );
    const profile = await client.query(
      "SELECT display_name FROM consumer_user_profiles WHERE user_id = $1",
      [userId],
    );
    assert.equal(profile.rows[0]?.display_name, "Auth test user");

    const ticket = await client.query(
      `INSERT INTO platform_admin_support_tickets
         (source_type, requester_user_id, requester_name, requester_email, subject, initial_message, category)
       VALUES ('consumer_enquiry', $1, 'Auth test user', 'auth-test@example.invalid',
               'Auth integration test', 'Testing public and internal replies.', 'general')
       RETURNING id`,
      [userId],
    );
    const ticketId = ticket.rows[0].id;

    await client.query(
      `INSERT INTO platform_admin_support_messages
         (ticket_id, sender_type, sender_user_id, sender_name, visibility, body)
       VALUES ($1, 'admin', 'test-admin', 'Support agent', 'internal', 'Internal-only note.')`,
      [ticketId],
    );
    const afterInternalNote = await client.query(
      "SELECT id FROM consumer_account_notifications WHERE user_id = $1",
      [userId],
    );
    assert.equal(afterInternalNote.rowCount, 0);

    await client.query(
      `INSERT INTO platform_admin_support_messages
         (ticket_id, sender_type, sender_user_id, sender_name, visibility, body)
       VALUES ($1, 'admin', 'test-admin', 'Support agent', 'public', 'Public support response.')`,
      [ticketId],
    );
    const [notifications, publicReplies, internalReplies] = await Promise.all([
      client.query(
        "SELECT notification_type, resource_path FROM consumer_account_notifications WHERE user_id = $1",
        [userId],
      ),
      client.query(
        `SELECT id
         FROM platform_admin_support_messages
         WHERE ticket_id = $1 AND sender_type = 'admin' AND visibility = 'public'`,
        [ticketId],
      ),
      client.query(
        `SELECT id
         FROM platform_admin_support_messages
         WHERE ticket_id = $1 AND sender_type = 'admin' AND visibility = 'internal'`,
        [ticketId],
      ),
    ]);
    assert.equal(notifications.rowCount, 1);
    assert.equal(notifications.rows[0].notification_type, "support_reply");
    assert.equal(notifications.rows[0].resource_path, `/account?ticket=${ticketId}`);
    assert.equal(publicReplies.rowCount, 1);
    assert.equal(internalReplies.rowCount, 1);
  } finally {
    await client.query("ROLLBACK");
    client.release();
    await pool.end();
  }
});
