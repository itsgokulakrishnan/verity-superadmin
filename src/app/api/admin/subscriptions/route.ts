import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { getPool } from "@/lib/admin/db";
import { jsonError } from "@/lib/admin/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ENTITLEMENTS = new Set([
  "monthly_review_invitations",
  "locations",
  "team_members",
  "products",
  "services",
  "widgets",
  "campaigns",
  "automations",
  "report_exports",
  "advanced_analytics",
  "integrations",
]);
const BOOLEAN_ENTITLEMENTS = new Set(["advanced_analytics", "integrations"]);
const CYCLES = new Set(["monthly", "annual"]);
const STATUSES = new Set(["active", "trialing", "past_due", "cancelled", "expired", "inactive"]);

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positiveInt(value: string | null, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function dateParam(value: string | null): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.valueOf()) || date.toISOString().slice(0, 10) !== value ? null : value;
}

function validPlan(payload: Record<string, unknown>) {
  const code = typeof payload.code === "string" ? payload.code.trim().toLowerCase() : "";
  const name = typeof payload.name === "string" ? payload.name.trim() : "";
  const description = typeof payload.description === "string" ? payload.description.trim() : "";
  const cycles = Array.isArray(payload.billingCycles) ? [...new Set(payload.billingCycles)] : [];
  const monthlyAmount = Number(payload.monthlyAmountMinor);
  const annualAmount = Number(payload.annualAmountMinor);
  const trialDays = Number(payload.trialDays);
  const entitlements = payload.entitlements;
  const providerRefs = {};

  if (!/^[a-z0-9_-]{2,80}$/.test(code) || name.length < 2 || name.length > 160 || description.length > 2000) {
    return { error: "Provide a valid plan code, name, and description." };
  }
  if (!cycles.length || cycles.some((cycle) => typeof cycle !== "string" || !CYCLES.has(cycle))) {
    return { error: "Select one or more supported billing cycles." };
  }
  if (!Number.isSafeInteger(monthlyAmount) || monthlyAmount < 0 ||
      !Number.isSafeInteger(annualAmount) || annualAmount < 0 ||
      (code === "free" && (monthlyAmount !== 0 || annualAmount !== 0))) {
    return { error: "Set valid non-negative INR minor-unit prices; the free plan must remain zero-priced." };
  }
  if (!Number.isInteger(trialDays) || trialDays < 0 || trialDays > 365) {
    return { error: "Trial days must be an integer between 0 and 365." };
  }
  if (!isObject(entitlements)) return { error: "Provide a valid feature entitlement object." };
  for (const [key, value] of Object.entries(entitlements)) {
    if (!ENTITLEMENTS.has(key) ||
        (BOOLEAN_ENTITLEMENTS.has(key) ? typeof value !== "boolean"
          : !Number.isSafeInteger(value) || Number(value) < -1)) {
      return { error: `Invalid entitlement value for ${key}.` };
    }
  }
  return {
    plan: {
      code,
      name,
      description,
      cycles,
      monthlyAmount,
      annualAmount,
      trialDays,
      entitlements,
      providerRefs,
    },
  };
}

async function saveFinanceHistory(
  client: PoolClient,
  adminId: string,
  entityType: "plan" | "subscription",
  entityId: string,
  action: string,
  reason: string,
  previous: Record<string, unknown>,
  next: Record<string, unknown>,
  workspaceId: number | null = null,
) {
  await client.query(
    `INSERT INTO public.platform_admin_finance_history
       (entity_type, entity_id, workspace_id, actor_admin_user_id, action, reason,
        previous_value, next_value)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)`,
    [entityType, entityId, workspaceId, adminId, action, reason, JSON.stringify(previous), JSON.stringify(next)],
  );
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "subscriptions.read");
    const params = request.nextUrl.searchParams;
    const view = params.get("view") || "subscriptions";
    const pool = getPool();

    if (view === "plans") {
      const plans = await pool.query(
        `SELECT plan.id::text, plan.code, plan.name, plan.description, plan.status,
                plan.publication_status, plan.version, plan.billing_cycles, plan.currency,
                plan.monthly_amount_minor::text, plan.annual_amount_minor::text,
                plan.trial_days, plan.entitlements,
                plan.created_by, plan.created_at, plan.updated_at, plan.published_at,
                count(subscription.id)::int AS subscriber_count
         FROM public.subscription_plans plan
         LEFT JOIN public.workspace_subscriptions subscription ON subscription.plan_id = plan.id
         GROUP BY plan.id
         ORDER BY plan.code, plan.version DESC`,
      );
      return NextResponse.json({ plans: plans.rows }, { headers: { "Cache-Control": "no-store" } });
    }

    if (view === "adjustments") {
      const adjustments = await pool.query(
        `SELECT request.id::text, request.workspace_id::text, workspace.name AS workspace_name,
                request.subscription_id::text, request.adjustment_type, request.proposed_change,
                request.reason, request.status, request.requested_by, request.decided_by,
                request.decision_reason, request.provider_reference,
                request.created_at, request.decided_at
         FROM public.platform_admin_finance_adjustment_requests request
         LEFT JOIN public.business_workspaces workspace ON workspace.id = request.workspace_id
         ORDER BY CASE request.status WHEN 'pending' THEN 0 ELSE 1 END, request.created_at DESC
         LIMIT 200`,
      );
      return NextResponse.json({ adjustments: adjustments.rows }, { headers: { "Cache-Control": "no-store" } });
    }

    if (view === "history") {
      const workspaceId = params.get("workspaceId");
      if (workspaceId && !/^\d+$/.test(workspaceId)) {
        return NextResponse.json({ error: "Use a valid workspace ID." }, { status: 400 });
      }
      const values: string[] = [];
      const filter = workspaceId ? "WHERE workspace_id = $1" : "";
      if (workspaceId) values.push(workspaceId);
      const history = await pool.query(
        `SELECT id::text, entity_type, entity_id, workspace_id::text,
                actor_admin_user_id, action, reason, previous_value, next_value, created_at
         FROM public.platform_admin_finance_history
         ${filter}
         ORDER BY created_at DESC, id DESC
         LIMIT 200`,
        values,
      );
      return NextResponse.json({ history: history.rows, workspaceId }, { headers: { "Cache-Control": "no-store" } });
    }

    if (view !== "subscriptions" && view !== "usage") {
      return NextResponse.json({ error: "Unsupported subscription view." }, { status: 400 });
    }

    const page = positiveInt(params.get("page"), 1);
    const pageSize = Math.min(100, positiveInt(params.get("pageSize"), 25));
    const search = (params.get("q") || "").trim().slice(0, 160);
    const status = params.get("status") || "";
    const planCode = (params.get("plan") || "").trim().slice(0, 80);
    const from = dateParam(params.get("from"));
    const to = dateParam(params.get("to"));
    if (status && !STATUSES.has(status)) {
      return NextResponse.json({ error: "Unsupported subscription status." }, { status: 400 });
    }
    if (params.has("from") && !from || params.has("to") && !to) {
      return NextResponse.json({ error: "Use valid calendar dates for subscription filters." }, { status: 400 });
    }
    if (from && to && from > to) {
      return NextResponse.json({ error: "The start date must not follow the end date." }, { status: 400 });
    }

    const values: unknown[] = [];
    const where: string[] = [];
    if (search) {
      values.push(`%${search.replaceAll("%", "\\%").replaceAll("_", "\\_")}%`);
      where.push(`(workspace.name ILIKE $${values.length} ESCAPE '\\'
        OR workspace.id::text = $${values.length}
        OR subscription.plan_code ILIKE $${values.length} ESCAPE '\\')`);
    }
    if (status === "expired") {
      where.push(`(
        (subscription.status = 'cancelled'
          AND COALESCE(subscription.cancellation_effective_at, subscription.current_period_end) <= now())
        OR (subscription.status = 'trialing' AND subscription.trial_ends_at <= now())
        OR (subscription.is_complimentary AND subscription.complimentary_until <= now())
        OR (subscription.cancel_at_period_end
          AND COALESCE(subscription.cancellation_effective_at, subscription.current_period_end) <= now())
      )`);
    } else if (status) {
      values.push(status);
      where.push(`subscription.status = $${values.length}`);
    }
    if (planCode) {
      values.push(planCode);
      where.push(`subscription.plan_code = $${values.length}`);
    }
    if (from) {
      values.push(from);
      where.push(`subscription.created_at >= $${values.length}::date`);
    }
    if (to) {
      values.push(to);
      where.push(`subscription.created_at < ($${values.length}::date + interval '1 day')`);
    }
    const filterSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const count = await pool.query(
      `SELECT count(*)::int AS total
       FROM public.workspace_subscriptions subscription
       JOIN public.business_workspaces workspace ON workspace.id = subscription.workspace_id
       ${filterSql}`,
      values,
    );
    const pageValues = [...values, pageSize, (page - 1) * pageSize];
    const records = await pool.query(
      view === "subscriptions"
        ? `SELECT subscription.id::text, subscription.workspace_id::text, workspace.name AS business_name,
                  workspace.slug AS workspace_slug, subscription.plan_id::text,
                  subscription.plan_code, plan.name AS plan_name, plan.version AS plan_version,
                  plan.currency, plan.monthly_amount_minor::text, plan.annual_amount_minor::text,
                  subscription.status,
                  CASE WHEN (subscription.status = 'cancelled'
                             AND COALESCE(subscription.cancellation_effective_at,
                                          subscription.current_period_end) <= now())
                             OR (subscription.status = 'trialing' AND subscription.trial_ends_at <= now())
                             OR (subscription.is_complimentary
                                 AND subscription.complimentary_until <= now())
                             OR (subscription.cancel_at_period_end
                                 AND COALESCE(subscription.cancellation_effective_at,
                                              subscription.current_period_end) <= now())
                       THEN 'expired' ELSE subscription.status END AS display_status,
                  subscription.billing_cycle, subscription.current_period_end,
                  subscription.trial_ends_at, subscription.grace_ends_at,
                  subscription.cancel_at_period_end, subscription.cancellation_effective_at,
                  subscription.scheduled_plan_id::text, scheduled.code AS scheduled_plan_code,
                  subscription.scheduled_effective_at, subscription.provider_subscription_ref,
                  subscription.payment_provider, subscription.is_complimentary,
                  subscription.complimentary_until, subscription.created_at, subscription.updated_at,
                  COALESCE(usage.used, 0)::int AS current_monthly_invitation_usage,
                  COALESCE(plan.entitlements->>'monthly_review_invitations', '-1') AS monthly_invitation_limit
           FROM public.workspace_subscriptions subscription
           JOIN public.business_workspaces workspace ON workspace.id = subscription.workspace_id
           LEFT JOIN public.subscription_plans plan ON plan.id = subscription.plan_id
           LEFT JOIN public.subscription_plans scheduled ON scheduled.id = subscription.scheduled_plan_id
           LEFT JOIN LATERAL (
             SELECT sum(event.quantity)::int AS used
             FROM public.subscription_usage_events event
             WHERE event.workspace_id = subscription.workspace_id
               AND event.feature_key = 'monthly_review_invitations'
               AND event.occurred_at >= date_trunc('month', now())
           ) usage ON true
           ${filterSql}
           ORDER BY subscription.updated_at DESC, subscription.id DESC
           LIMIT $${pageValues.length - 1} OFFSET $${pageValues.length}`
        : `SELECT workspace.id::text AS workspace_id, workspace.name AS business_name,
                  workspace.slug AS workspace_slug, subscription.id::text AS subscription_id,
                  subscription.plan_code, plan.name AS plan_name, subscription.status,
                  usage.feature_key, sum(usage.used)::bigint AS used,
                  max(usage.period_end) AS latest_period_end
           FROM public.workspace_subscriptions subscription
           JOIN public.business_workspaces workspace ON workspace.id = subscription.workspace_id
           LEFT JOIN public.subscription_plans plan ON plan.id = subscription.plan_id
           JOIN public.subscription_usage usage ON usage.workspace_id = subscription.workspace_id
           ${filterSql}
           GROUP BY workspace.id, workspace.name, workspace.slug, subscription.id,
                    subscription.plan_code, plan.name, subscription.status, usage.feature_key
           ORDER BY workspace.name, usage.feature_key
           LIMIT $${pageValues.length - 1} OFFSET $${pageValues.length}`,
      pageValues,
    );
    await recordAdminAction(admin, `subscriptions.${view}.read`, "subscriptions", {
      page,
      pageSize,
      resultCount: records.rowCount ?? 0,
    });
    return NextResponse.json({
      subscriptions: view === "subscriptions" ? records.rows : undefined,
      usage: view === "usage" ? records.rows : undefined,
      pagination: {
        page,
        pageSize,
        total: Number(count.rows[0].total),
        pageCount: Math.max(1, Math.ceil(Number(count.rows[0].total) / pageSize)),
      },
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return jsonError(error, "Unable to load subscription administration data.");
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const admin = await requireAdminPermission(request, "subscriptions.manage");
    const payload: unknown = await request.json().catch(() => null);
    if (!isObject(payload)) return NextResponse.json({ error: "A subscription management action is required." }, { status: 400 });
    const operation = typeof payload.operation === "string" ? payload.operation : "";
    const reason = typeof payload.reason === "string" ? payload.reason.trim() : "";
    if (reason.length < 5 || reason.length > 2000) {
      return NextResponse.json({ error: "A reason between 5 and 2,000 characters is required." }, { status: 400 });
    }

    client = await getPool().connect();
    await client.query("BEGIN");

    if (operation === "plan.save") {
      const validated = validPlan(payload);
      if (!validated.plan) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: validated.error }, { status: 400 });
      }
      const plan = validated.plan;
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [plan.code]);
      let saved;
      const requestedId = typeof payload.id === "string" && /^\d+$/.test(payload.id) ? payload.id : null;
      if (requestedId) {
        const selected = await client.query(
          "SELECT * FROM public.subscription_plans WHERE id = $1 FOR UPDATE",
          [requestedId],
        );
        if (!selected.rowCount) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "Subscription plan version not found." }, { status: 404 });
        }
        const current = selected.rows[0];
        if (current.code !== plan.code) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "A plan version cannot be edited into a different plan code." }, { status: 400 });
        }
        if (current.publication_status === "draft") {
          saved = await client.query(
            `UPDATE public.subscription_plans
             SET name = $2, description = $3, billing_cycles = $4::jsonb,
                 currency = 'INR', monthly_amount_minor = $5, annual_amount_minor = $6,
                 trial_days = $7, entitlements = $8::jsonb, provider_plan_refs = $9::jsonb,
                 updated_at = now()
             WHERE id = $1 RETURNING *`,
            [requestedId, plan.name, plan.description, JSON.stringify(plan.cycles),
              plan.monthlyAmount, plan.annualAmount, plan.trialDays,
              JSON.stringify(plan.entitlements), JSON.stringify(plan.providerRefs)],
          );
        } else {
          const created = await client.query(
            `INSERT INTO public.subscription_plans
               (code, name, description, status, publication_status, version, billing_cycles,
                currency, monthly_amount_minor, annual_amount_minor, trial_days, entitlements,
                provider_plan_refs, created_by)
             VALUES ($1, $2, $3, 'archived', 'draft',
                     (SELECT COALESCE(max(version), 0) + 1
                      FROM public.subscription_plans WHERE code = $1),
                     $4::jsonb, 'INR', $5, $6, $7, $8::jsonb, $9::jsonb, $10)
             RETURNING *`,
            [plan.code, plan.name, plan.description, JSON.stringify(plan.cycles),
              plan.monthlyAmount, plan.annualAmount, plan.trialDays,
              JSON.stringify(plan.entitlements), JSON.stringify(plan.providerRefs), admin.id],
          );
          saved = created;
        }
      } else {
        const existing = await client.query(
          `SELECT id::text, publication_status
           FROM public.subscription_plans WHERE code = $1
           ORDER BY version DESC FOR UPDATE`,
          [plan.code],
        );
        const draft = existing.rows.find((row) => row.publication_status === "draft");
        if (draft) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "This plan already has a draft. Open that version to continue editing." }, { status: 409 });
        }
        const created = await client.query(
          `INSERT INTO public.subscription_plans
             (code, name, description, status, publication_status, version, billing_cycles,
              currency, monthly_amount_minor, annual_amount_minor, trial_days, entitlements,
              provider_plan_refs, created_by)
           VALUES ($1, $2, $3, 'archived', 'draft',
                   (SELECT COALESCE(max(version), 0) + 1
                    FROM public.subscription_plans WHERE code = $1),
                   $4::jsonb, 'INR', $5, $6, $7, $8::jsonb, $9::jsonb, $10)
           RETURNING *`,
          [plan.code, plan.name, plan.description, JSON.stringify(plan.cycles),
            plan.monthlyAmount, plan.annualAmount, plan.trialDays,
            JSON.stringify(plan.entitlements), JSON.stringify(plan.providerRefs), admin.id],
        );
        saved = created;
      }

      const result = saved.rows[0];
      await saveFinanceHistory(
        client, admin.id, "plan", String(result.id), "plan.draft_saved", reason, {},
        { code: result.code, version: result.version, publicationStatus: result.publication_status },
      );
      await recordAdminAction(admin, "subscriptions.plan.draft_saved", "subscription_plan", {
        planId: Number(result.id), code: result.code, version: result.version, reason,
      }, client);
      await client.query("COMMIT");
      return NextResponse.json({ plan: result }, { status: 201, headers: { "Cache-Control": "no-store" } });
    }

    if (operation === "plan.publish" || operation === "plan.archive") {
      const id = typeof payload.id === "string" && /^\d+$/.test(payload.id) ? payload.id : null;
      if (!id) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "A valid plan version is required." }, { status: 400 });
      }
      const codeResult = await client.query("SELECT code FROM public.subscription_plans WHERE id = $1", [id]);
      if (!codeResult.rowCount) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Subscription plan version not found." }, { status: 404 });
      }
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [codeResult.rows[0].code]);
      const selected = await client.query(
        "SELECT * FROM public.subscription_plans WHERE id = $1 FOR UPDATE",
        [id],
      );
      const current = selected.rows[0];
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [current.code]);
      if (operation === "plan.publish") {
        if (current.publication_status !== "draft") {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "Only draft plan versions can be published." }, { status: 409 });
        }
        if (current.code === "free" &&
            (Number(current.monthly_amount_minor) !== 0 || Number(current.annual_amount_minor) !== 0)) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "The free plan must remain zero-priced." }, { status: 400 });
        }
        await client.query(
          `UPDATE public.subscription_plans
           SET status = 'archived', publication_status = 'archived', updated_at = now()
           WHERE code = $1 AND publication_status = 'published'`,
          [current.code],
        );
        const published = await client.query(
          `UPDATE public.subscription_plans
           SET status = 'active', publication_status = 'published',
               published_at = now(), updated_at = now()
           WHERE id = $1 RETURNING *`,
          [id],
        );
        const next = published.rows[0];
        await saveFinanceHistory(client, admin.id, "plan", String(id), "plan.published", reason,
          { publicationStatus: current.publication_status },
          { publicationStatus: next.publication_status, version: next.version });
        await recordAdminAction(admin, "subscriptions.plan.published", "subscription_plan", {
          planId: Number(id), code: next.code, version: next.version, reason,
        }, client);
        await client.query("COMMIT");
        return NextResponse.json({ plan: next }, { headers: { "Cache-Control": "no-store" } });
      }
      if (current.code === "free") {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "The required free plan cannot be archived." }, { status: 409 });
      }
      if (current.publication_status !== "published") {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Only a published plan can be archived." }, { status: 409 });
      }
      await client.query(
        `UPDATE public.subscription_plans
         SET status = 'archived', publication_status = 'archived', updated_at = now()
         WHERE id = $1`,
        [id],
      );
      await saveFinanceHistory(client, admin.id, "plan", String(id), "plan.archived", reason,
        { publicationStatus: current.publication_status },
        { publicationStatus: "archived", existingSubscribersPreserved: true });
      await recordAdminAction(admin, "subscriptions.plan.archived", "subscription_plan", {
        planId: Number(id), code: current.code, version: current.version, reason,
      }, client);
      await client.query("COMMIT");
      return NextResponse.json({ id, archived: true }, { headers: { "Cache-Control": "no-store" } });
    }

    if (operation === "subscription.cancel" || operation === "subscription.schedule_free") {
      const workspaceId = typeof payload.workspaceId === "string" && /^\d+$/.test(payload.workspaceId)
        ? payload.workspaceId : null;
      if (!workspaceId) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "A valid business workspace is required." }, { status: 400 });
      }
      const selected = await client.query(
        `SELECT subscription.*, plan.code AS current_code, plan.name AS current_plan
         FROM public.workspace_subscriptions subscription
         LEFT JOIN public.subscription_plans plan ON plan.id = subscription.plan_id
         WHERE subscription.workspace_id = $1 FOR UPDATE OF subscription`,
        [workspaceId],
      );
      if (!selected.rowCount) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Subscription not found." }, { status: 404 });
      }
      const current = selected.rows[0];
      if (operation === "subscription.cancel") {
        if (current.status === "cancelled" || current.cancel_at_period_end) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "This subscription is already cancelled or scheduled for cancellation." }, { status: 409 });
        }
        if (current.provider_subscription_ref) {
          await client.query("ROLLBACK");
          return NextResponse.json({
            error: "This subscription is managed by a payment provider. Use the existing Business billing cancellation flow; Admin cannot cancel it without provider confirmation.",
          }, { status: 409 });
        }
        const effectiveAt = current.current_period_end || new Date();
        await client.query(
          `UPDATE public.workspace_subscriptions
           SET cancel_at_period_end = true, cancellation_effective_at = $2,
               updated_by = $3, updated_at = now()
           WHERE workspace_id = $1`,
          [workspaceId, effectiveAt, admin.id],
        );
        await client.query(
          `INSERT INTO public.workspace_notifications
             (workspace_id, recipient_user_id, category, title, body)
           SELECT id, owner_user_id, 'billing', 'Subscription cancellation scheduled',
                  'An administrator scheduled a change to your subscription. Review billing details in your business dashboard.'
           FROM public.business_workspaces WHERE id = $1`,
          [workspaceId],
        );
        await saveFinanceHistory(client, admin.id, "subscription", String(current.id),
          "subscription.cancel_scheduled", reason,
          { status: current.status, cancelAtPeriodEnd: current.cancel_at_period_end },
          { cancelAtPeriodEnd: true, cancellationEffectiveAt: effectiveAt.toISOString() },
          Number(workspaceId));
        await recordAdminAction(admin, "subscriptions.cancel_scheduled", "workspace_subscription", {
          subscriptionId: Number(current.id), workspaceId: Number(workspaceId), reason,
        }, client);
        await client.query("COMMIT");
        return NextResponse.json({ scheduled: true, effectiveAt }, { headers: { "Cache-Control": "no-store" } });
      }

      const freePlan = await client.query(
        `SELECT id, code FROM public.subscription_plans
         WHERE code = 'free' AND publication_status = 'published' AND status = 'active'
         ORDER BY version DESC LIMIT 1`,
      );
      if (!freePlan.rowCount) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "The published free plan is unavailable." }, { status: 503 });
      }
      if (current.plan_code === "free") {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "This workspace already uses the free plan." }, { status: 409 });
      }
      if (current.provider_subscription_ref) {
        await client.query("ROLLBACK");
        return NextResponse.json({
          error: "This subscription is managed by a payment provider. A plan change must be confirmed by the existing Business billing flow.",
        }, { status: 409 });
      }
      if (current.scheduled_plan_id || current.cancel_at_period_end) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Resolve the existing scheduled subscription change before requesting another." }, { status: 409 });
      }
      if (current.current_period_end && new Date(current.current_period_end) > new Date()) {
        await client.query(
          `UPDATE public.workspace_subscriptions
           SET scheduled_plan_id = $2, scheduled_billing_cycle = 'monthly',
               scheduled_effective_at = current_period_end,
               updated_by = $3, updated_at = now()
           WHERE workspace_id = $1`,
          [workspaceId, freePlan.rows[0].id, admin.id],
        );
        await saveFinanceHistory(client, admin.id, "subscription", String(current.id),
          "subscription.free_downgrade_scheduled", reason,
          { planCode: current.plan_code },
          { planCode: "free", effectiveAt: new Date(current.current_period_end).toISOString() },
          Number(workspaceId));
        await recordAdminAction(admin, "subscriptions.free_downgrade_scheduled", "workspace_subscription", {
          subscriptionId: Number(current.id), workspaceId: Number(workspaceId), reason,
        }, client);
        await client.query(
          `INSERT INTO public.workspace_notifications
             (workspace_id, recipient_user_id, category, title, body)
           SELECT id, owner_user_id, 'billing', 'Subscription plan change scheduled',
                  'A change to the free plan is scheduled at the end of the current billing period.'
           FROM public.business_workspaces WHERE id = $1`,
          [workspaceId],
        );
        await client.query("COMMIT");
        return NextResponse.json({ scheduled: true, effectiveAt: current.current_period_end });
      }
      await client.query(
        `UPDATE public.workspace_subscriptions
         SET plan_id = $2, plan_code = 'free', status = 'active',
             billing_cycle = 'monthly', is_complimentary = false, complimentary_until = NULL,
             scheduled_plan_id = NULL, scheduled_billing_cycle = NULL, scheduled_effective_at = NULL,
             cancel_at_period_end = false, cancellation_effective_at = NULL,
             updated_by = $3, updated_at = now()
         WHERE workspace_id = $1`,
        [workspaceId, freePlan.rows[0].id, admin.id],
      );
      await saveFinanceHistory(client, admin.id, "subscription", String(current.id),
        "subscription.free_downgrade", reason, { planCode: current.plan_code }, { planCode: "free" },
        Number(workspaceId));
      await recordAdminAction(admin, "subscriptions.free_downgrade", "workspace_subscription", {
        subscriptionId: Number(current.id), workspaceId: Number(workspaceId), reason,
      }, client);
      await client.query(
        `INSERT INTO public.workspace_notifications
           (workspace_id, recipient_user_id, category, title, body)
         SELECT id, owner_user_id, 'billing', 'Subscription changed to the free plan',
                'An administrator changed this workspace subscription to the free plan.'
         FROM public.business_workspaces WHERE id = $1`,
        [workspaceId],
      );
      await client.query("COMMIT");
      return NextResponse.json({ scheduled: false, planCode: "free" }, { headers: { "Cache-Control": "no-store" } });
    }

    await client.query("ROLLBACK");
    return NextResponse.json({ error: "Choose a supported subscription action." }, { status: 400 });
  } catch (error) {
    if (client) await client.query("ROLLBACK");
    if (isObject(error) && error.code === "23505") {
      return NextResponse.json({ error: "This plan version conflicts with an existing record." }, { status: 409 });
    }
    return jsonError(error, "Unable to complete the subscription action.");
  } finally {
    client?.release();
  }
}
