import assert from "node:assert/strict";
import test from "node:test";
import { Pool } from "pg";
import { getTrustSignals, type TrustRule } from "../src/lib/admin/trust-signals";

const expectedHost = "ep-sweet-rice-bebkkoz6.c-9.us-east-2.aws.neon.tech";
const expectedBranchId = "br-falling-frog-be8oqcyu";

test("trust signals, investigation history, false positives and rule versions are database-backed", {
  skip: process.env.TRUST_SAFETY_INTEGRATION !== "1",
}, async () => {
  const connectionString = process.env.DATABASE_URL_UNPOOLED;
  assert.ok(connectionString, "DATABASE_URL_UNPOOLED is required");
  assert.equal(new URL(connectionString).hostname, expectedHost, "Only the authorized development endpoint may be used");
  assert.equal(new URL(connectionString).hostname.includes("-pooler"), false, "Direct database connection is required");

  const pool = new Pool({ connectionString, max: 1 });
  const client = await pool.connect();
  const suffix = `${Date.now()}-${process.pid}`;
  try {
    const identity = await client.query(
      `SELECT current_database() AS database, current_setting('neon.branch_id', true) AS branch_id`,
    );
    assert.equal(identity.rows[0].database, "neondb");
    assert.equal(identity.rows[0].branch_id, expectedBranchId);
    await client.query("BEGIN");

    const workspace = await client.query(
      `INSERT INTO public.business_workspaces (owner_user_id, name, slug)
       VALUES ($1, $2, $3) RETURNING id`,
      [`trust-test-${suffix}`, `Trust integration ${suffix}`, `trust-integration-${suffix}`],
    );
    const workspaceId = String(workspace.rows[0].id);
    await client.query(
      `INSERT INTO public.companies
         (name, slug, domain, category, location, city, mark, description,
          workspace_id, is_sample, listing_status)
       VALUES ($1, $2, $3, 'Trust test', 'Test location', 'Test city', 'TT',
               'Temporary trust integration fixture.', $4, false, 'published')`,
      [`Trust business ${suffix}`, `trust-business-${suffix}`, `trust-${suffix}.example.test`, workspaceId],
    );
    const customer = await client.query(
      `INSERT INTO public.business_customers (workspace_id, name, email)
       VALUES ($1, $2, $3) RETURNING id`,
      [workspaceId, "Temporary trust fixture", `trust-${suffix}@example.test`],
    );
    const customerId = String(customer.rows[0].id);
    const campaign = await client.query(
      `INSERT INTO public.review_campaigns (workspace_id, name, status, settings)
       VALUES ($1, $2, 'active', '{"reward":{"kind":"discount"}}'::jsonb) RETURNING id`,
      [workspaceId, `Trust campaign ${suffix}`],
    );
    const campaignId = String(campaign.rows[0].id);
    const invitations: string[] = [];
    for (let index = 0; index < 10; index += 1) {
      const invitation = await client.query(
        `INSERT INTO public.review_invitations
           (workspace_id, campaign_id, customer_name, email, status, sent_at)
         VALUES ($1, $2, $3, $4, 'sent', now()) RETURNING id`,
        [workspaceId, campaignId, `Invite ${index}`, `trust-${suffix}-${index}@example.test`],
      );
      invitations.push(String(invitation.rows[0].id));
    }

    const baselineAt = await client.query<{ created_at: Date }>(
      `SELECT now() - interval '10 days' AS created_at`,
    );
    for (let index = 0; index < 5; index += 1) {
      await client.query(
        `INSERT INTO public.business_reviews
           (workspace_id, customer_name, rating, title, body, status, created_at)
         VALUES ($1, $2, 2, $3, $4, 'published', $5)`,
        [workspaceId, `Baseline ${index}`, `Baseline ${index}`, `Historical rating ${index}`, baselineAt.rows[0].created_at],
      );
    }

    const recentReviewIds: string[] = [];
    const reviewTimestamp = await client.query<{ created_at: Date }>(
      `SELECT date_trunc('hour', now()) - interval '1 hour' + interval '10 minutes' AS created_at`,
    );
    for (let index = 0; index < 6; index += 1) {
      const review = await client.query(
        `INSERT INTO public.business_reviews
           (workspace_id, customer_name, customer_id, rating, title, body, status,
            campaign_id, invitation_id, created_at)
         VALUES ($1, $2, $3, 5, $4, $5, 'published', $6, $7, $8)
         RETURNING id`,
        [
          workspaceId,
          `Burst reviewer ${index}`,
          index < 3 ? customerId : null,
          index < 2 ? "Identical test title" : `Burst title ${index}`,
          index < 2 ? "Repeated harmless fixture body." : `Burst body ${index}`,
          campaignId,
          invitations[index],
          reviewTimestamp.rows[0].created_at,
        ],
      );
      recentReviewIds.push(String(review.rows[0].id));
    }
    for (let index = 0; index < 6; index += 1) {
      const review = await client.query(
        `INSERT INTO public.business_reviews
           (workspace_id, customer_name, rating, title, body, status, created_at)
         VALUES ($1, 'Repeated display name', 5, $2, $3, 'published', $4)
         RETURNING id`,
        [workspaceId, `Frequency ${index}`, `Unique frequency fixture ${index}`, reviewTimestamp.rows[0].created_at],
      );
      recentReviewIds.push(String(review.rows[0].id));
    }

    const order = await client.query(
      `INSERT INTO public.business_orders (workspace_id, customer_id, external_reference, status)
       VALUES ($1, $2, $3, 'fulfilled') RETURNING id`,
      [workspaceId, customerId, `trust-order-${suffix}`],
    );
    for (const reviewId of recentReviewIds.slice(0, 2)) {
      await client.query(
        `INSERT INTO public.purchase_verifications
           (workspace_id, order_id, business_review_id, status)
         VALUES ($1, $2, $3, 'verified')`,
        [workspaceId, order.rows[0].id, reviewId],
      );
    }

    const category = await client.query(
      `SELECT category_key FROM public.platform_admin_moderation_categories
       WHERE active = true ORDER BY category_key LIMIT 1`,
    );
    assert.ok(category.rowCount, "At least one active moderation category is required for the fixture");
    for (const reviewId of recentReviewIds.slice(0, 3)) {
      const moderationCase = await client.query(
        `INSERT INTO public.platform_admin_moderation_cases
           (review_source, target_type, target_id, category_key, indicator,
            status, completed_at)
         VALUES ('business', 'review', $1, $2, 'manual', 'completed', now())
         RETURNING id`,
        [reviewId, category.rows[0].category_key],
      );
      await client.query(
        `INSERT INTO public.platform_admin_moderation_decisions
           (case_id, review_source, target_type, target_id, action, previous_status,
            new_status, reason, actor_user_id)
         VALUES ($1, 'business', 'review', $2, 'remove', 'published',
                 'removed', 'Temporary trust integration decision.', $3)`,
        [moderationCase.rows[0].id, reviewId, `trust-test-${suffix}`],
      );
    }

    const ruleRows = await client.query<TrustRule>(
      `SELECT rule_key, title, description, enabled, severity, thresholds,
              data_source, unavailable_reason, manual_review_required, version
       FROM public.platform_admin_trust_rules`,
    );
    const testRules = ruleRows.rows.map((rule) => ({
      ...rule,
      enabled: rule.rule_key !== "evidence_reuse",
      thresholds: {
        ...rule.thresholds,
        ...(rule.rule_key === "duplicate_content" ? { minimum_count: 2 } : {}),
        ...(rule.rule_key === "high_frequency" ? { minimum_count: 6, window_hours: 24 } : {}),
        ...(rule.rule_key === "rating_shift" ? {
          minimum_recent_count: 5, window_days: 3, minimum_delta: 1.5, minimum_baseline_count: 5,
        } : {}),
        ...(rule.rule_key === "coordinated_activity" ? {
          minimum_reviews: 5, minimum_reviewers: 4, window_minutes: 60,
        } : {}),
        ...(rule.rule_key === "business_relationship" ? { minimum_reviews: 3, window_days: 30 } : {}),
        ...(rule.rule_key === "invitation_pattern" ? {
          minimum_invitations: 10, minimum_reviews: 6, minimum_conversion_rate: 0.6,
        } : {}),
        ...(rule.rule_key === "incentivized_campaign" ? { minimum_reviews: 1 } : {}),
        ...(rule.rule_key === "repeated_policy_violations" ? { minimum_actions: 3, window_days: 90 } : {}),
      },
    }));
    const signals = await getTrustSignals(client, testRules);
    const detectedRules = new Set(signals.map((signal) => signal.ruleKey));
    for (const ruleKey of [
      "duplicate_content", "high_frequency", "rating_shift", "coordinated_activity",
      "purchase_reuse", "business_relationship", "invitation_pattern",
      "incentivized_campaign", "repeated_policy_violations",
    ]) {
      assert.equal(detectedRules.has(ruleKey), true, `${ruleKey} should produce a transparent signal`);
    }
    assert.equal(detectedRules.has("evidence_reuse"), false, "private evidence checks stay disabled");
    assert.ok(signals.every((signal) => signal.reason.length > 10 && signal.fingerprint.length === 32));

    const relationshipSignal = signals.find((signal) => signal.ruleKey === "business_relationship");
    assert.ok(relationshipSignal);
    const investigation = await client.query(
      `INSERT INTO public.platform_admin_trust_investigations
         (subject_type, workspace_id, customer_id, status, summary, indicators, opened_by)
       VALUES ('customer', $1, $2, 'open', 'Temporary linked customer investigation.',
               $3::jsonb, $4)
       RETURNING id`,
      [
        workspaceId,
        customerId,
        JSON.stringify([{ ruleKey: relationshipSignal.ruleKey, fingerprint: relationshipSignal.fingerprint }]),
        `trust-test-${suffix}`,
      ],
    );
    await client.query(
      `INSERT INTO public.platform_admin_trust_signal_reviews
         (rule_key, signal_fingerprint, subject_type, subject_key, status,
          entity_investigation_id, reviewed_by, reviewed_at)
       VALUES ($1, $2, $3, $4, 'investigating', $5, $6, now())`,
      [
        relationshipSignal.ruleKey,
        relationshipSignal.fingerprint,
        relationshipSignal.subjectType,
        relationshipSignal.subjectKey,
        investigation.rows[0].id,
        `trust-test-${suffix}`,
      ],
    );
    await client.query(
      `INSERT INTO public.platform_admin_trust_investigation_events
         (entity_investigation_id, actor_user_id, event_type, note, changes)
       VALUES ($1, $2, 'assigned', 'Assigned to test administrator.',
               '{"assigned_admin_user_id":"test-admin"}'::jsonb)`,
      [investigation.rows[0].id, `trust-test-${suffix}`],
    );
    const assigned = await client.query(
      `UPDATE public.platform_admin_trust_investigations
       SET assigned_admin_user_id = 'test-admin', status = 'investigating', updated_at = now()
       WHERE id = $1 RETURNING status, assigned_admin_user_id`,
      [investigation.rows[0].id],
    );
    assert.equal(assigned.rows[0].status, "investigating");
    assert.equal(assigned.rows[0].assigned_admin_user_id, "test-admin");

    await client.query("SAVEPOINT duplicate_active_investigation");
    await assert.rejects(
      client.query(
        `INSERT INTO public.platform_admin_trust_investigations
           (subject_type, workspace_id, customer_id, status, summary, opened_by)
         VALUES ('customer', $1, $2, 'open', 'Duplicate active customer case.', $3)`,
        [workspaceId, customerId, `trust-test-${suffix}`],
      ),
      /unique/i,
    );
    await client.query("ROLLBACK TO SAVEPOINT duplicate_active_investigation");

    await client.query(
      `UPDATE public.platform_admin_trust_investigations
       SET status = 'dismissed', resolution = 'Tested and dismissed as a false positive.', updated_at = now()
       WHERE id = $1`,
      [investigation.rows[0].id],
    );
    await client.query(
      `UPDATE public.platform_admin_trust_signal_reviews
       SET status = 'false_positive', review_reason = 'Tested and dismissed as a false positive.',
           reviewed_by = $2, reviewed_at = now()
       WHERE signal_fingerprint = $1`,
      [relationshipSignal.fingerprint, `trust-test-${suffix}`],
    );
    const falsePositive = await client.query(
      `SELECT status, review_reason FROM public.platform_admin_trust_signal_reviews
       WHERE signal_fingerprint = $1`,
      [relationshipSignal.fingerprint],
    );
    assert.equal(falsePositive.rows[0].status, "false_positive");
    assert.match(falsePositive.rows[0].review_reason, /false positive/i);

    const currentRule = await client.query<{ version: number; enabled: boolean; severity: string; thresholds: Record<string, number> }>(
      `SELECT version, enabled, severity, thresholds
       FROM public.platform_admin_trust_rules WHERE rule_key = 'duplicate_content' FOR UPDATE`,
    );
    const nextVersion = Number(currentRule.rows[0].version) + 1;
    await client.query(
      `UPDATE public.platform_admin_trust_rules SET version = $1 WHERE rule_key = 'duplicate_content'`,
      [nextVersion],
    );
    await client.query(
      `INSERT INTO public.platform_admin_trust_rule_versions
         (rule_key, version, enabled, severity, thresholds, changed_by, change_reason)
       VALUES ('duplicate_content', $1, $2, $3, $4::jsonb, $5, 'Temporary integration version.')`,
      [
        nextVersion, currentRule.rows[0].enabled, currentRule.rows[0].severity,
        JSON.stringify(currentRule.rows[0].thresholds), `trust-test-${suffix}`,
      ],
    );
    await client.query("SAVEPOINT immutable_trust_history");
    await assert.rejects(
      client.query(
        `UPDATE public.platform_admin_trust_rule_versions
         SET change_reason = 'modified' WHERE rule_key = 'duplicate_content' AND version = $1`,
        [nextVersion],
      ),
      /append-only/i,
    );
    await client.query("ROLLBACK TO SAVEPOINT immutable_trust_history");

    const audit = await client.query(
      `INSERT INTO public.platform_admin_audit_logs (actor_user_id, action, resource, metadata)
       VALUES ($1, 'trust.integration.test', 'trust_investigation', $2::jsonb)
       RETURNING id`,
      [`trust-test-${suffix}`, JSON.stringify({ investigationId: investigation.rows[0].id })],
    );
    assert.ok(audit.rows[0].id);
  } finally {
    await client.query("ROLLBACK");
    client.release();
    await pool.end();
  }
});
