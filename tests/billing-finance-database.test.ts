import assert from "node:assert/strict";
import test from "node:test";
import { Pool } from "pg";

const expectedHost = "ep-sweet-rice-bebkkoz6.c-9.us-east-2.aws.neon.tech";
const expectedBranchId = "br-falling-frog-be8oqcyu";

test("billing plans, adjustment safeguards and finance records work on the authorized development branch", {
  skip: process.env.BILLING_FINANCE_INTEGRATION !== "1",
}, async () => {
  const connectionString = process.env.DATABASE_URL_UNPOOLED;
  assert.ok(connectionString, "DATABASE_URL_UNPOOLED is required");
  assert.equal(new URL(connectionString).hostname, expectedHost, "Only the authorized development endpoint may be used");
  assert.equal(new URL(connectionString).hostname.includes("-pooler"), false, "A direct database connection is required");

  const pool = new Pool({ connectionString, max: 1 });
  const client = await pool.connect();
  const suffix = `${Date.now()}-${process.pid}`;
  try {
    const identity = await client.query(
      `SELECT current_database() AS database, current_setting('neon.branch_id', true) AS branch_id`,
    );
    assert.equal(identity.rows[0].database, "neondb");
    assert.equal(identity.rows[0].branch_id, expectedBranchId);
    const migration = await client.query(
      `SELECT 1 FROM public.platform_admin_schema_migrations
       WHERE version = '010_admin_billing_finance'`,
    );
    assert.equal(migration.rowCount, 1, "Phase 08 migration is applied");

    await client.query("BEGIN");
    const workspace = await client.query(
      `INSERT INTO public.business_workspaces (owner_user_id, name, slug)
       VALUES ($1, $2, $3) RETURNING id`,
      [`billing-test-${suffix}`, `Billing integration ${suffix}`, `billing-integration-${suffix}`],
    );
    const workspaceId = String(workspace.rows[0].id);
    const code = `integration-${Date.now()}`;
    const firstPlan = await client.query(
      `INSERT INTO public.subscription_plans
         (code, name, description, status, publication_status, version, billing_cycles,
          currency, monthly_amount_minor, annual_amount_minor, trial_days, entitlements, created_by)
       VALUES ($1, 'Integration plan', 'Temporary test plan', 'archived', 'draft', 1,
               '["monthly","annual"]'::jsonb, 'INR', 10000, 100000, 7,
               '{"monthly_review_invitations":50}'::jsonb, $2)
       RETURNING id`,
      [code, `admin-test-${suffix}`],
    );
    const firstPlanId = String(firstPlan.rows[0].id);
    await client.query(
      `UPDATE public.subscription_plans
       SET status = 'active', publication_status = 'published', published_at = now()
       WHERE id = $1`,
      [firstPlanId],
    );
    await client.query(
      `INSERT INTO public.workspace_subscriptions
         (workspace_id, plan_id, plan_code, status, billing_cycle)
       VALUES ($1, $2, $3, 'active', 'monthly')`,
      [workspaceId, firstPlanId, code],
    );
    const baselineEvent = await client.query(
      `SELECT event_type FROM public.platform_admin_subscription_status_events
       WHERE workspace_id = $1 AND subscription_id = (
         SELECT id FROM public.workspace_subscriptions WHERE workspace_id = $1
       )`,
      [workspaceId],
    );
    assert.equal(baselineEvent.rows[0].event_type, "baseline");

    await client.query("SAVEPOINT published_plan_immutability");
    await assert.rejects(
      client.query(
        `UPDATE public.subscription_plans SET monthly_amount_minor = 20000 WHERE id = $1`,
        [firstPlanId],
      ),
      /immutable/i,
    );
    await client.query("ROLLBACK TO SAVEPOINT published_plan_immutability");

    const secondPlan = await client.query(
      `INSERT INTO public.subscription_plans
         (code, name, description, status, publication_status, version, billing_cycles,
          currency, monthly_amount_minor, annual_amount_minor, trial_days, entitlements, created_by)
       VALUES ($1, 'Integration plan v2', 'Temporary test plan', 'archived', 'draft', 2,
               '["monthly"]'::jsonb, 'INR', 12000, 0, 0,
               '{"monthly_review_invitations":75}'::jsonb, $2)
       RETURNING id`,
      [code, `admin-test-${suffix}`],
    );
    await client.query(
      `UPDATE public.subscription_plans
       SET status = 'archived', publication_status = 'archived'
       WHERE id = $1`,
      [firstPlanId],
    );
    await client.query(
      `UPDATE public.subscription_plans
       SET status = 'active', publication_status = 'published', published_at = now()
       WHERE id = $1`,
      [secondPlan.rows[0].id],
    );
    const preservedSubscription = await client.query(
      `SELECT subscription.plan_id, plan.monthly_amount_minor::text AS monthly_amount
       FROM public.workspace_subscriptions subscription
       JOIN public.subscription_plans plan ON plan.id = subscription.plan_id
       WHERE subscription.workspace_id = $1`,
      [workspaceId],
    );
    assert.equal(String(preservedSubscription.rows[0].plan_id), firstPlanId);
    assert.equal(preservedSubscription.rows[0].monthly_amount, "10000");

    await client.query(
      `UPDATE public.workspace_subscriptions
       SET plan_id = $2, plan_code = $3, updated_by = $4
       WHERE workspace_id = $1`,
      [workspaceId, secondPlan.rows[0].id, code, `admin-test-${suffix}`],
    );
    const statusEvent = await client.query(
      `SELECT event_type FROM public.platform_admin_subscription_status_events
       WHERE workspace_id = $1 AND subscription_id = (
         SELECT id FROM public.workspace_subscriptions WHERE workspace_id = $1
       )
       ORDER BY id DESC LIMIT 1`,
      [workspaceId],
    );
    assert.equal(statusEvent.rows[0].event_type, "subscription_change");
    await client.query(
      `UPDATE public.workspace_subscriptions
       SET status = 'cancelled', updated_by = $2 WHERE workspace_id = $1`,
      [workspaceId, `admin-test-${suffix}`],
    );
    const cancellationEvent = await client.query(
      `SELECT event_type, previous_status, next_status
       FROM public.platform_admin_subscription_status_events
       WHERE workspace_id = $1 AND subscription_id = (
         SELECT id FROM public.workspace_subscriptions WHERE workspace_id = $1
       )
       ORDER BY id DESC LIMIT 1`,
      [workspaceId],
    );
    assert.equal(cancellationEvent.rows[0].event_type, "status_change");
    assert.equal(cancellationEvent.rows[0].previous_status, "active");
    assert.equal(cancellationEvent.rows[0].next_status, "cancelled");

    const payment = await client.query(
      `INSERT INTO public.billing_records_phase8
         (workspace_id, kind, amount_minor, currency, status, provider_reference, metadata)
       VALUES ($1, 'payment', 1000, 'INR', 'completed', $2, '{"source":"integration"}'::jsonb)
       RETURNING id`,
      [workspaceId, `payment-${suffix}`],
    );
    await client.query(
      `INSERT INTO public.billing_records_phase8
         (workspace_id, kind, amount_minor, currency, status, invoice_reference)
       VALUES ($1, 'invoice', 1500, 'INR', 'pending', $2)`,
      [workspaceId, `invoice-${suffix}`],
    );
    await client.query(
      `INSERT INTO public.billing_records_phase8
         (workspace_id, kind, amount_minor, currency, status, provider_reference)
       VALUES ($1, 'payment', 300, 'INR', 'failed', $2)`,
      [workspaceId, `failed-payment-${suffix}`],
    );
    await client.query(
      `INSERT INTO public.billing_records_phase8
         (workspace_id, kind, amount_minor, currency, status, provider_reference, metadata)
       VALUES ($1, 'refund', 200, 'INR', 'completed', $2, $3::jsonb)`,
      [
        workspaceId,
        `refund-${suffix}`,
        JSON.stringify({ sourcePaymentId: `payment-${suffix}` }),
      ],
    );
    const financialTotals = await client.query(
      `SELECT
         sum(amount_minor) FILTER (WHERE kind = 'invoice' AND status IN ('pending', 'failed'))::text AS open_invoices,
         sum(amount_minor) FILTER (WHERE kind = 'payment' AND status IN ('pending', 'failed'))::text AS unsettled_payments,
         sum(amount_minor) FILTER (WHERE kind = 'payment' AND status = 'completed')::text AS collected,
         sum(amount_minor) FILTER (WHERE kind = 'refund' AND status = 'completed')::text AS refunded
       FROM public.billing_records_phase8
       WHERE workspace_id = $1 AND currency = 'INR'`,
      [workspaceId],
    );
    assert.equal(financialTotals.rows[0].open_invoices, "1500");
    assert.equal(financialTotals.rows[0].unsettled_payments, "300");
    assert.equal(financialTotals.rows[0].collected, "1000");
    assert.equal(financialTotals.rows[0].refunded, "200");

    const adjustment = await client.query(
      `INSERT INTO public.platform_admin_finance_adjustment_requests
         (workspace_id, subscription_id, adjustment_type, proposed_change, reason, requested_by)
       VALUES ($1, (SELECT id FROM public.workspace_subscriptions WHERE workspace_id = $1),
               'refund', $2::jsonb, 'Temporary maker checker test', $3)
       RETURNING id`,
      [
        workspaceId,
        JSON.stringify({ billingRecordId: String(payment.rows[0].id), amountMinor: 200 }),
        `requester-${suffix}`,
      ],
    );
    await client.query("SAVEPOINT maker_checker");
    await assert.rejects(
      client.query(
        `UPDATE public.platform_admin_finance_adjustment_requests
         SET decided_by = requested_by WHERE id = $1`,
        [adjustment.rows[0].id],
      ),
      /check constraint/i,
    );
    await client.query("ROLLBACK TO SAVEPOINT maker_checker");
    await client.query(
      `UPDATE public.platform_admin_finance_adjustment_requests
       SET decided_by = $2, decision_reason = 'Independent review completed',
           status = 'awaiting_provider', decided_at = now()
       WHERE id = $1`,
      [adjustment.rows[0].id, `reviewer-${suffix}`],
    );
    const independentDecision = await client.query(
      `SELECT status, requested_by <> decided_by AS independent
       FROM public.platform_admin_finance_adjustment_requests WHERE id = $1`,
      [adjustment.rows[0].id],
    );
    assert.equal(independentDecision.rows[0].status, "awaiting_provider");
    assert.equal(independentDecision.rows[0].independent, true);
  } finally {
    await client.query("ROLLBACK");
    client.release();
    await pool.end();
  }
});
