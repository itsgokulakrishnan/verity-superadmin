import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { csvCell, validCalendarDate } from "@/lib/admin/business-domain";
import { getPool } from "@/lib/admin/db";
import { jsonError } from "@/lib/admin/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positiveInt(value: string | null, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function isoDate(value: unknown): Date | null {
  if (typeof value !== "string" || !value) return null;
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? null : date;
}

function validGstin(value: string): boolean {
  return /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(value);
}

async function writeHistory(
  client: PoolClient,
  adminId: string,
  entityType: "adjustment" | "promotion" | "tax_rule",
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

function badRequest(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const params = request.nextUrl.searchParams;
    const view = params.get("view") || "overview";
    const admin = view === "overview"
      ? await (async () => {
        try {
          return await requireAdminPermission(request, "finance.read");
        } catch {
          return await requireAdminPermission(request, "finance.analytics.read");
        }
      })()
      : await requireAdminPermission(request, view === "profiles"
        ? "finance.billing_details.read"
        : "finance.read");
    const pool = getPool();

    if (view === "overview") {
      const start = params.get("from");
      const end = params.get("to");
      if (start && !validCalendarDate(start) || end && !validCalendarDate(end)) {
        return badRequest("Use valid calendar dates for the financial period.");
      }
      if (start && end && start > end) {
        return badRequest("The start date must not follow the end date.");
      }
      const periodStart = start || new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10);
      const periodEnd = end || new Date().toISOString().slice(0, 10);
      const subscriptionValues = await pool.query(
        `SELECT plan.currency,
                COALESCE(sum(CASE subscription.billing_cycle
                  WHEN 'annual' THEN plan.annual_amount_minor::numeric / 12
                  ELSE plan.monthly_amount_minor::numeric END), 0)::numeric(24,2)::text AS mrr_minor,
                (COALESCE(sum(CASE subscription.billing_cycle
                  WHEN 'annual' THEN plan.annual_amount_minor::numeric / 12
                  ELSE plan.monthly_amount_minor::numeric END), 0) * 12)::numeric(26,2)::text AS arr_minor,
                count(*)::int AS active_paid_subscriptions
         FROM public.workspace_subscriptions subscription
         JOIN public.subscription_plans plan ON plan.id = subscription.plan_id
         WHERE subscription.status = 'active'
           AND NOT subscription.is_complimentary
           AND (CASE subscription.billing_cycle
             WHEN 'annual' THEN plan.annual_amount_minor ELSE plan.monthly_amount_minor END) > 0
         GROUP BY plan.currency
         ORDER BY plan.currency`,
      );
      const revenue = await pool.query(
        `SELECT record.currency,
                COALESCE(sum(record.amount_minor) FILTER (
                  WHERE record.kind = 'invoice' AND record.status <> 'cancelled'), 0)::text AS invoiced_minor,
                COALESCE(sum(record.amount_minor) FILTER (
                  WHERE record.kind = 'invoice'
                    AND record.status IN ('pending', 'failed')), 0)::text AS open_invoices_minor,
                COALESCE(sum(record.amount_minor) FILTER (
                  WHERE record.kind = 'credit' AND record.status = 'completed'), 0)::text AS credits_minor,
                COALESCE(sum(record.amount_minor) FILTER (
                  WHERE record.kind = 'payment' AND record.status = 'completed'), 0)::text AS collected_minor,
                COALESCE(sum(record.amount_minor) FILTER (
                  WHERE record.kind = 'refund' AND record.status = 'completed'), 0)::text AS refunded_minor,
                (COALESCE(sum(record.amount_minor) FILTER (
                   WHERE record.kind = 'invoice' AND record.status <> 'cancelled'), 0)
                 - COALESCE(sum(record.amount_minor) FILTER (
                   WHERE record.kind = 'credit' AND record.status = 'completed'), 0))::text AS net_invoiced_minor,
                (COALESCE(sum(record.amount_minor) FILTER (
                   WHERE record.kind = 'payment' AND record.status = 'completed'), 0)
                 - COALESCE(sum(record.amount_minor) FILTER (
                   WHERE record.kind = 'refund' AND record.status = 'completed'), 0))::text AS net_collected_minor,
                COALESCE(sum(record.amount_minor) FILTER (
                  WHERE record.kind = 'payment'
                    AND record.status IN ('pending', 'failed')), 0)::text AS outstanding_minor,
                count(*) FILTER (WHERE record.kind = 'invoice')::int AS invoice_count,
                count(*) FILTER (WHERE record.kind = 'payment' AND record.status = 'failed')::int AS failed_payment_count,
                count(*) FILTER (WHERE record.kind = 'refund' AND record.status = 'completed')::int AS refund_count
         FROM public.billing_records_phase8 record
         WHERE record.created_at >= $1::date
           AND record.created_at < ($2::date + interval '1 day')
         GROUP BY record.currency
         ORDER BY record.currency`,
        [periodStart, periodEnd],
      );
      const planRevenue = await pool.query(
        `SELECT plan.code AS plan_code, plan.name AS plan_name, plan.currency,
                count(subscription.id)::int AS active_subscriptions,
                COALESCE(sum(CASE subscription.billing_cycle
                  WHEN 'annual' THEN plan.annual_amount_minor::numeric / 12
                  ELSE plan.monthly_amount_minor::numeric END), 0)::numeric(24,2)::text AS mrr_minor
         FROM public.workspace_subscriptions subscription
         JOIN public.subscription_plans plan ON plan.id = subscription.plan_id
         WHERE subscription.status = 'active' AND NOT subscription.is_complimentary
           AND (CASE subscription.billing_cycle
             WHEN 'annual' THEN plan.annual_amount_minor ELSE plan.monthly_amount_minor END) > 0
         GROUP BY plan.code, plan.name, plan.currency
         ORDER BY mrr_minor::numeric DESC, plan.code`,
      );
      const subscriptionActivity = await pool.query(
        `SELECT
           count(*) FILTER (WHERE subscription.created_at >= $1::date
             AND (CASE subscription.billing_cycle WHEN 'annual' THEN plan.annual_amount_minor
                  ELSE plan.monthly_amount_minor END) > 0
             AND NOT subscription.is_complimentary)::int AS new_paid_subscriptions,
           count(*) FILTER (WHERE subscription.status = 'trialing')::int AS active_trials,
           count(*) FILTER (WHERE subscription.status = 'past_due')::int AS past_due_subscriptions,
           count(*) FILTER (WHERE subscription.status = 'cancelled')::int AS cancelled_subscriptions
         FROM public.workspace_subscriptions subscription
         LEFT JOIN public.subscription_plans plan ON plan.id = subscription.plan_id`,
        [periodStart],
      );
      const churn = await pool.query(
        `WITH boundary AS (
           SELECT $1::date AS period_start
         ), events_at_start AS (
           SELECT DISTINCT ON (event.subscription_id)
                  event.subscription_id, event.next_status, event.plan_id, event.is_complimentary
           FROM public.platform_admin_subscription_status_events event, boundary
           WHERE event.occurred_at <= boundary.period_start
           ORDER BY event.subscription_id, event.occurred_at DESC, event.id DESC
         ), active_at_start AS (
           SELECT count(*)::int AS count
           FROM events_at_start event
           JOIN public.subscription_plans plan ON plan.id = event.plan_id
           WHERE event.next_status IN ('active', 'past_due')
             AND NOT event.is_complimentary
             AND (plan.monthly_amount_minor > 0 OR plan.annual_amount_minor > 0)
         ), cancelled AS (
           SELECT count(*)::int AS count
           FROM public.platform_admin_subscription_status_events event
           JOIN public.subscription_plans plan ON plan.id = event.plan_id
           CROSS JOIN boundary
           WHERE event.event_type = 'status_change'
             AND event.next_status = 'cancelled'
             AND event.previous_status IN ('active', 'past_due')
             AND event.occurred_at >= boundary.period_start
             AND NOT event.is_complimentary
             AND (plan.monthly_amount_minor > 0 OR plan.annual_amount_minor > 0)
         ), history AS (
           SELECT min(occurred_at) FILTER (WHERE event_type = 'baseline') AS tracking_started_at
           FROM public.platform_admin_subscription_status_events
         )
         SELECT active_at_start.count AS paid_subscriptions_at_period_start,
                cancelled.count AS paid_cancellations,
                CASE WHEN history.tracking_started_at <= boundary.period_start
                           AND active_at_start.count > 0
                     THEN round(cancelled.count::numeric / active_at_start.count * 100, 2)::text
                     ELSE NULL END AS churn_rate_percent,
                history.tracking_started_at
         FROM active_at_start, cancelled, history, boundary`,
        [periodStart],
      );
      const trend = await pool.query(
        `SELECT date_trunc('week', record.created_at)::date AS week,
                record.currency,
                COALESCE(sum(CASE
                  WHEN record.kind = 'payment' AND record.status = 'completed' THEN record.amount_minor
                  WHEN record.kind = 'refund' AND record.status = 'completed' THEN -record.amount_minor
                  ELSE 0 END), 0)::text AS net_collected_minor
         FROM public.billing_records_phase8 record
         WHERE record.created_at >= date_trunc('week', now()) - interval '11 weeks'
           AND record.kind IN ('payment', 'refund')
         GROUP BY 1, 2
         ORDER BY 1, 2`,
      );
      await recordAdminAction(admin, "finance.overview.read", "finance_metrics", { periodStart, periodEnd });
      return NextResponse.json({
        period: { from: periodStart, to: periodEnd },
        recurring: subscriptionValues.rows,
        recorded: revenue.rows,
        byPlan: planRevenue.rows,
        subscriptionActivity: subscriptionActivity.rows[0],
        churn: churn.rows[0],
        trends: trend.rows,
        paymentIntegration: { configured: false, note: "No payment provider is configured by this Admin workspace." },
      }, { headers: { "Cache-Control": "no-store" } });
    }

    if (view === "records" || view === "export") {
      if (view === "export") {
        await requireAdminPermission(request, "finance.export");
      }
      const page = positiveInt(params.get("page"), 1);
      const pageSize = view === "export" ? 10000 : Math.min(100, positiveInt(params.get("pageSize"), 25));
      const search = (params.get("q") || "").trim().slice(0, 160);
      const kind = params.get("kind") || "";
      const status = params.get("status") || "";
      const values: unknown[] = [];
      const where: string[] = [];
      if (kind) {
        if (!["invoice", "payment", "refund", "credit"].includes(kind)) return badRequest("Unsupported billing record type.");
        values.push(kind);
        where.push(`record.kind = $${values.length}`);
      }
      if (status) {
        if (!["pending", "completed", "failed", "cancelled"].includes(status)) return badRequest("Unsupported billing record status.");
        values.push(status);
        where.push(`record.status = $${values.length}`);
      }
      if (search) {
        values.push(`%${search.replaceAll("%", "\\%").replaceAll("_", "\\_")}%`);
        where.push(`(workspace.name ILIKE $${values.length} ESCAPE '\\'
          OR record.invoice_reference ILIKE $${values.length} ESCAPE '\\'
          OR record.provider_reference ILIKE $${values.length} ESCAPE '\\')`);
      }
      const filterSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
      const count = await pool.query(
        `SELECT count(*)::int AS total
         FROM public.billing_records_phase8 record
         JOIN public.business_workspaces workspace ON workspace.id = record.workspace_id
         ${filterSql}`,
        values,
      );
      if (view === "export" && Number(count.rows[0].total) > pageSize) {
        return badRequest("More than 10,000 billing records match. Add filters and export smaller date or status ranges.", 413);
      }
      const rows = await pool.query(
        `SELECT record.id::text, record.workspace_id::text, workspace.name AS business_name,
                record.kind, record.invoice_reference, record.amount_minor::text,
                record.currency, record.status, record.subtotal_minor::text,
                record.tax_minor::text, record.tax_details, record.refund_minor::text,
                record.billing_period_start, record.billing_period_end,
                record.provider_reference, record.created_at, record.updated_at
         FROM public.billing_records_phase8 record
         JOIN public.business_workspaces workspace ON workspace.id = record.workspace_id
         ${filterSql}
         ORDER BY record.created_at DESC, record.id DESC
         LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
        [...values, pageSize, (page - 1) * pageSize],
      );
      if (view === "export") {
        const header = [
          "record_id", "business_name", "workspace_id", "kind", "invoice_reference",
          "amount_minor", "currency", "status", "subtotal_minor", "tax_minor",
          "refund_minor", "billing_period_start", "billing_period_end",
          "provider_reference", "created_at",
        ];
        const body = rows.rows.map((row) => [
          row.id, row.business_name, row.workspace_id, row.kind, row.invoice_reference,
          row.amount_minor, row.currency, row.status, row.subtotal_minor, row.tax_minor,
          row.refund_minor, row.billing_period_start?.toISOString() ?? "",
          row.billing_period_end?.toISOString() ?? "", row.provider_reference,
          row.created_at.toISOString(),
        ]);
        await recordAdminAction(admin, "finance.records.export", "billing_records", {
          rowCount: rows.rowCount ?? 0, kind, status,
        });
        return new NextResponse([header, ...body].map((line) => line.map(csvCell).join(",")).join("\r\n"), {
          headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": 'attachment; filename="verity-billing-records.csv"',
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
      await recordAdminAction(admin, "finance.records.read", "billing_records", { resultCount: rows.rowCount ?? 0 });
      return NextResponse.json({
        records: rows.rows,
        pagination: {
          page, pageSize, total: Number(count.rows[0].total),
          pageCount: Math.max(1, Math.ceil(Number(count.rows[0].total) / pageSize)),
        },
      }, { headers: { "Cache-Control": "no-store" } });
    }

    if (view === "profiles") {
      const profiles = await pool.query(
        `SELECT profile.workspace_id::text, workspace.name AS business_name,
                profile.billing_name, profile.billing_email, profile.billing_phone,
                profile.address, profile.gstin, profile.tax_exempt,
                profile.updated_by, profile.updated_at
         FROM public.billing_profiles profile
         JOIN public.business_workspaces workspace ON workspace.id = profile.workspace_id
         ORDER BY profile.updated_at DESC
         LIMIT 200`,
      );
      await recordAdminAction(admin, "finance.billing_profiles.read", "billing_profiles", {
        resultCount: profiles.rowCount ?? 0,
      });
      return NextResponse.json({ profiles: profiles.rows }, { headers: { "Cache-Control": "no-store" } });
    }

    if (view === "tax") {
      const rules = await pool.query(
        `SELECT id::text, country_code, region_code, tax_name, tax_rate_bps,
                is_inclusive, status, effective_from, effective_to
         FROM public.billing_tax_rules
         ORDER BY country_code, region_code, effective_from DESC
         LIMIT 200`,
      );
      return NextResponse.json({
        rules: rules.rows,
        note: "Tax rules are configuration records only; they do not recalculate existing invoices.",
      }, { headers: { "Cache-Control": "no-store" } });
    }

    if (view === "promotions") {
      const [promotions, redemptions] = await Promise.all([
        pool.query(
        `SELECT promotion.id::text, promotion.code, promotion.name, promotion.description,
                promotion.discount_type, promotion.discount_value, promotion.currency,
                promotion.eligible_plan_codes, promotion.starts_at, promotion.ends_at,
                promotion.max_redemptions, promotion.status, promotion.created_by,
                promotion.created_at, promotion.updated_at,
                count(redemption.id)::int AS redemption_count
         FROM public.platform_admin_promotions promotion
         LEFT JOIN public.platform_admin_promotion_redemptions redemption
           ON redemption.promotion_id = promotion.id
         GROUP BY promotion.id
         ORDER BY promotion.created_at DESC
         LIMIT 200`,
        ),
        pool.query(
          `SELECT redemption.id::text, promotion.code AS promotion_code,
                  redemption.workspace_id::text, workspace.name AS business_name,
                  redemption.amount_minor::text, redemption.currency, redemption.redeemed_at
           FROM public.platform_admin_promotion_redemptions redemption
           JOIN public.platform_admin_promotions promotion ON promotion.id = redemption.promotion_id
           JOIN public.business_workspaces workspace ON workspace.id = redemption.workspace_id
           ORDER BY redemption.redeemed_at DESC
           LIMIT 200`,
        ),
      ]);
      return NextResponse.json({
        promotions: promotions.rows,
        redemptions: redemptions.rows,
        note: "Redemptions are recorded only from a verified payment-provider event. Checkout promotion application is not enabled.",
      }, { headers: { "Cache-Control": "no-store" } });
    }

    if (view === "adjustments") {
      await requireAdminPermission(request, "finance.adjustments.request");
      const requests = await pool.query(
        `SELECT request.id::text, request.workspace_id::text, workspace.name AS business_name,
                request.subscription_id::text, request.adjustment_type, request.proposed_change,
                request.reason, request.status, request.requested_by, request.decided_by,
                request.decision_reason, request.provider_reference,
                request.created_at, request.decided_at
         FROM public.platform_admin_finance_adjustment_requests request
         JOIN public.business_workspaces workspace ON workspace.id = request.workspace_id
         ORDER BY CASE request.status WHEN 'pending' THEN 0 ELSE 1 END, request.created_at DESC
         LIMIT 200`,
      );
      return NextResponse.json({ adjustments: requests.rows }, { headers: { "Cache-Control": "no-store" } });
    }

    return badRequest("Unsupported finance view.");
  } catch (error) {
    return jsonError(error, "Unable to load finance administration data.");
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const payload: unknown = await request.json().catch(() => null);
    if (!isObject(payload)) return badRequest("A finance administration action is required.");
    const operation = typeof payload.operation === "string" ? payload.operation : "";
    const reason = typeof payload.reason === "string" ? payload.reason.trim() : "";
    if (reason.length < 5 || reason.length > 2000) return badRequest("A reason between 5 and 2,000 characters is required.");

    if (operation === "profile.update") {
      const admin = await requireAdminPermission(request, "finance.billing_details.manage");
      const workspaceId = typeof payload.workspaceId === "string" && /^\d+$/.test(payload.workspaceId)
        ? payload.workspaceId : null;
      if (!workspaceId) return badRequest("A valid business workspace is required.");
      const billingName = typeof payload.billingName === "string" ? payload.billingName.trim() : "";
      const billingEmail = typeof payload.billingEmail === "string" ? payload.billingEmail.trim() : "";
      const billingPhone = typeof payload.billingPhone === "string" ? payload.billingPhone.trim() : "";
      const gstin = typeof payload.gstin === "string" ? payload.gstin.trim().toUpperCase() : "";
      if (billingName.length > 160 || billingEmail.length > 254 || billingPhone.length > 40 ||
          (billingEmail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(billingEmail)) ||
          (gstin && !validGstin(gstin))) return badRequest("Check the billing contact details and GSTIN.");
      const address = isObject(payload.address) ? payload.address : {};
      if (JSON.stringify(address).length > 4000 ||
          Object.values(address).some((value) => typeof value !== "string" || value.length > 300)) {
        return badRequest("Billing address fields must be short text values.");
      }
      client = await getPool().connect();
      await client.query("BEGIN");
      await client.query(
        "SELECT * FROM public.billing_profiles WHERE workspace_id = $1 FOR UPDATE",
        [workspaceId],
      );
      const previous = await client.query(
        `SELECT billing_name, gstin FROM public.billing_profiles WHERE workspace_id = $1`,
        [workspaceId],
      );
      const updated = await client.query(
        `INSERT INTO public.billing_profiles
           (workspace_id, billing_name, billing_email, billing_phone, address, gstin, tax_exempt, updated_by)
         VALUES ($1, $2, $3, $4, $5::jsonb, NULLIF($6, ''), $7, $8)
         ON CONFLICT (workspace_id) DO UPDATE
         SET billing_name = EXCLUDED.billing_name, billing_email = EXCLUDED.billing_email,
             billing_phone = EXCLUDED.billing_phone, address = EXCLUDED.address,
             gstin = EXCLUDED.gstin, tax_exempt = EXCLUDED.tax_exempt,
             updated_by = EXCLUDED.updated_by, updated_at = now()
         RETURNING workspace_id`,
        [workspaceId, billingName, billingEmail, billingPhone, JSON.stringify(address),
          gstin, payload.taxExempt === true, admin.id],
      );
      await client.query(
        `INSERT INTO public.platform_admin_finance_history
           (entity_type, entity_id, workspace_id, actor_admin_user_id, action, reason,
            previous_value, next_value)
         VALUES ('subscription', $1, $2, $3, 'billing_profile.updated', $4, $5::jsonb, $6::jsonb)`,
        [workspaceId, Number(workspaceId), admin.id, reason,
          JSON.stringify({ billingName: previous.rows[0]?.billing_name ?? null, gstinPresent: Boolean(previous.rows[0]?.gstin) }),
          JSON.stringify({ billingName, gstinPresent: Boolean(gstin) })],
      );
      await recordAdminAction(admin, "finance.billing_profile.updated", "billing_profile", {
        workspaceId: Number(workspaceId), gstinPresent: Boolean(gstin), reason,
      }, client);
      await client.query("COMMIT");
      return NextResponse.json({ workspaceId: updated.rows[0].workspace_id, updated: true });
    }

    if (operation === "tax.create" || operation === "tax.archive") {
      const admin = await requireAdminPermission(request, "finance.tax.manage");
      client = await getPool().connect();
      await client.query("BEGIN");
      if (operation === "tax.create") {
        const countryCode = typeof payload.countryCode === "string" ? payload.countryCode.trim().toUpperCase() : "";
        const regionCode = typeof payload.regionCode === "string" ? payload.regionCode.trim().toUpperCase() : "";
        const taxName = typeof payload.taxName === "string" ? payload.taxName.trim() : "";
        const rateBps = Number(payload.taxRateBps);
        const effectiveFrom = isoDate(payload.effectiveFrom);
        const effectiveTo = payload.effectiveTo === null || payload.effectiveTo === ""
          ? null : isoDate(payload.effectiveTo);
        if (!/^[A-Z]{2}$/.test(countryCode) || regionCode.length > 32 ||
            taxName.length < 2 || taxName.length > 80 ||
            !Number.isInteger(rateBps) || rateBps < 0 || rateBps > 10000 ||
            !effectiveFrom ||
            (payload.effectiveTo && !effectiveTo) || (effectiveTo && effectiveTo <= effectiveFrom)) {
          await client.query("ROLLBACK");
          return badRequest("Provide valid tax rule details and an effective range.");
        }
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
          [`${countryCode}:${regionCode}:${taxName}`],
        );
        const overlap = await client.query(
          `SELECT 1
           FROM public.billing_tax_rules
           WHERE country_code = $1 AND region_code = $2 AND tax_name = $3
             AND status = 'active'
             AND tstzrange(effective_from, COALESCE(effective_to, 'infinity'::timestamptz), '[)')
                 && tstzrange($4::timestamptz, COALESCE($5::timestamptz, 'infinity'::timestamptz), '[)')
           LIMIT 1`,
          [countryCode, regionCode, taxName, effectiveFrom, effectiveTo],
        );
        if (overlap.rowCount) {
          await client.query("ROLLBACK");
          return badRequest("An active rule with this name already overlaps the selected effective period.", 409);
        }
        const inserted = await client.query(
          `INSERT INTO public.billing_tax_rules
             (country_code, region_code, tax_name, tax_rate_bps, is_inclusive, status,
              effective_from, effective_to)
           VALUES ($1, $2, $3, $4, $5, 'active', $6, $7)
           RETURNING id::text, country_code, region_code, tax_name, tax_rate_bps, is_inclusive,
                     status, effective_from, effective_to`,
          [countryCode, regionCode, taxName, rateBps, payload.isInclusive === true, effectiveFrom, effectiveTo],
        );
        const rule = inserted.rows[0];
        await writeHistory(client, admin.id, "tax_rule", rule.id, "tax_rule.created", reason, {}, {
          countryCode, regionCode, taxName, taxRateBps: rateBps, isInclusive: rule.is_inclusive,
        });
        await recordAdminAction(admin, "finance.tax_rule.created", "billing_tax_rule", {
          taxRuleId: Number(rule.id), countryCode, regionCode, reason,
        }, client);
        await client.query("COMMIT");
        return NextResponse.json({ rule }, { status: 201 });
      }
      const id = typeof payload.id === "string" && /^\d+$/.test(payload.id) ? payload.id : null;
      if (!id) {
        await client.query("ROLLBACK");
        return badRequest("A valid tax rule is required.");
      }
      const current = await client.query("SELECT * FROM public.billing_tax_rules WHERE id = $1 FOR UPDATE", [id]);
      if (!current.rowCount) {
        await client.query("ROLLBACK");
        return badRequest("Tax rule not found.", 404);
      }
      if (current.rows[0].status !== "active") {
        await client.query("ROLLBACK");
        return badRequest("Only active tax rules can be archived.", 409);
      }
      const archived = await client.query(
        `UPDATE public.billing_tax_rules SET status = 'archived'
         WHERE id = $1 RETURNING id::text, status`,
        [id],
      );
      await writeHistory(client, admin.id, "tax_rule", id, "tax_rule.archived", reason,
        { status: current.rows[0].status }, { status: archived.rows[0].status });
      await recordAdminAction(admin, "finance.tax_rule.archived", "billing_tax_rule", {
        taxRuleId: Number(id), reason,
      }, client);
      await client.query("COMMIT");
      return NextResponse.json({ rule: archived.rows[0] });
    }

    if (operation.startsWith("promotion.")) {
      const admin = await requireAdminPermission(request, "finance.promotions.manage");
      client = await getPool().connect();
      await client.query("BEGIN");
      if (operation === "promotion.save") {
        const id = typeof payload.id === "string" && /^\d+$/.test(payload.id) ? payload.id : null;
        const code = typeof payload.code === "string" ? payload.code.trim().toUpperCase() : "";
        const name = typeof payload.name === "string" ? payload.name.trim() : "";
        const description = typeof payload.description === "string" ? payload.description.trim().slice(0, 1000) : "";
        const discountType = payload.discountType;
        const discountValue = Number(payload.discountValue);
        const startsAt = isoDate(payload.startsAt);
        const endsAt = isoDate(payload.endsAt);
        const eligiblePlanCodes = Array.isArray(payload.eligiblePlanCodes)
          ? [...new Set(payload.eligiblePlanCodes.filter((value): value is string =>
            typeof value === "string" && /^[a-z0-9_-]{2,80}$/.test(value)))]
          : [];
        const maxRedemptions = payload.maxRedemptions === null || payload.maxRedemptions === ""
          ? null : Number(payload.maxRedemptions);
        if (!/^[A-Z0-9][A-Z0-9_-]{1,39}$/.test(code) ||
            name.length < 2 || name.length > 120 || description.length > 1000 ||
            !["percentage", "fixed", "trial_days"].includes(String(discountType)) ||
            !Number.isInteger(discountValue) || discountValue <= 0 ||
            (discountType === "percentage" && discountValue > 10000) ||
            (discountType === "trial_days" && discountValue > 365) ||
            (discountType === "fixed" && discountValue > 1000000000) ||
            !startsAt || !endsAt || endsAt <= startsAt ||
            (maxRedemptions !== null && (!Number.isInteger(maxRedemptions) || maxRedemptions <= 0)) ||
            (Array.isArray(payload.eligiblePlanCodes) && eligiblePlanCodes.length !== payload.eligiblePlanCodes.length)) {
          await client.query("ROLLBACK");
          return badRequest("Provide valid promotion code, discount, plan eligibility, and validity dates.");
        }
        if (eligiblePlanCodes.length) {
          const eligible = await client.query(
            `SELECT count(DISTINCT code)::int AS count FROM public.subscription_plans
             WHERE code = ANY($1::text[]) AND publication_status = 'published' AND status = 'active'`,
            [eligiblePlanCodes],
          );
          if (eligible.rows[0].count !== eligiblePlanCodes.length) {
            await client.query("ROLLBACK");
            return badRequest("All eligible plans must be currently published.");
          }
        }
        if (id) {
          const current = await client.query(
            `SELECT promotion.status, promotion.code, count(redemption.id)::int AS redemption_count
             FROM public.platform_admin_promotions promotion
             LEFT JOIN public.platform_admin_promotion_redemptions redemption
               ON redemption.promotion_id = promotion.id
             WHERE promotion.id = $1
             GROUP BY promotion.id
             FOR UPDATE OF promotion`,
            [id],
          );
          if (!current.rowCount || current.rows[0].status !== "draft" &&
              !(current.rows[0].status === "paused" && current.rows[0].redemption_count === 0)) {
            await client.query("ROLLBACK");
            return badRequest("Only an unused draft or paused promotion can be edited.", current.rowCount ? 409 : 404);
          }
        }
        const saved = await client.query(
          id
            ? `UPDATE public.platform_admin_promotions
               SET code = $2, name = $3, description = $4, discount_type = $5,
                   discount_value = $6, eligible_plan_codes = $7, starts_at = $8,
                   ends_at = $9, max_redemptions = $10, updated_at = now()
               WHERE id = $1
               RETURNING id::text, code, name, status`
            : `INSERT INTO public.platform_admin_promotions
                 (code, name, description, discount_type, discount_value, eligible_plan_codes,
                  starts_at, ends_at, max_redemptions, status, created_by)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'draft', $10)
               RETURNING id::text, code, name, status`,
          id
            ? [id, code, name, description, discountType, discountValue, eligiblePlanCodes, startsAt, endsAt, maxRedemptions]
            : [code, name, description, discountType, discountValue, eligiblePlanCodes, startsAt, endsAt, maxRedemptions, admin.id],
        );
        const promotion = saved.rows[0];
        await writeHistory(client, admin.id, "promotion", promotion.id, id ? "promotion.updated" : "promotion.created",
          reason, {}, { code, status: promotion.status });
        await recordAdminAction(admin, id ? "finance.promotion.updated" : "finance.promotion.created",
          "platform_admin_promotion", { promotionId: Number(promotion.id), code, reason }, client);
        await client.query("COMMIT");
        return NextResponse.json({ promotion }, { status: id ? 200 : 201 });
      }
      const id = typeof payload.id === "string" && /^\d+$/.test(payload.id) ? payload.id : null;
      const nextStatus = operation === "promotion.publish" ? "active"
        : operation === "promotion.pause" ? "paused"
          : operation === "promotion.archive" ? "archived" : null;
      if (!id || !nextStatus) {
        await client.query("ROLLBACK");
        return badRequest("Choose a supported promotion action.");
      }
      const current = await client.query(
        "SELECT * FROM public.platform_admin_promotions WHERE id = $1 FOR UPDATE",
        [id],
      );
      if (!current.rowCount) {
        await client.query("ROLLBACK");
        return badRequest("Promotion not found.", 404);
      }
      const promotion = current.rows[0];
      if (nextStatus === "active" &&
          (promotion.status !== "draft" && promotion.status !== "paused" ||
           new Date(promotion.ends_at) <= new Date())) {
        await client.query("ROLLBACK");
        return badRequest("Only a valid draft or paused promotion with a future end date can be published.", 409);
      }
      if ((nextStatus === "paused" && promotion.status !== "active") ||
          (nextStatus === "archived" && promotion.status === "archived")) {
        await client.query("ROLLBACK");
        return badRequest("This promotion cannot make that status transition.", 409);
      }
      if (nextStatus === "active" && promotion.max_redemptions !== null) {
        const redemptions = await client.query(
          "SELECT count(*)::int AS count FROM public.platform_admin_promotion_redemptions WHERE promotion_id = $1",
          [id],
        );
        if (redemptions.rows[0].count >= promotion.max_redemptions) {
          await client.query("ROLLBACK");
          return badRequest("The promotion has reached its redemption limit.", 409);
        }
      }
      const updated = await client.query(
        `UPDATE public.platform_admin_promotions
         SET status = $2, updated_at = now()
         WHERE id = $1 RETURNING id::text, code, status`,
        [id, nextStatus],
      );
      await writeHistory(client, admin.id, "promotion", id, `promotion.${nextStatus}`, reason,
        { status: promotion.status }, { status: nextStatus });
      await recordAdminAction(admin, `finance.promotion.${nextStatus}`, "platform_admin_promotion", {
        promotionId: Number(id), code: promotion.code, reason,
      }, client);
      await client.query("COMMIT");
      return NextResponse.json({ promotion: updated.rows[0] });
    }

    if (operation === "adjustment.request" || operation === "adjustment.decide") {
      const admin = operation === "adjustment.request"
        ? await requireAdminPermission(request, "finance.adjustments.request")
        : await requireAdminPermission(request, "finance.adjustments.approve");
      client = await getPool().connect();
      await client.query("BEGIN");
      if (operation === "adjustment.request") {
        const workspaceId = typeof payload.workspaceId === "string" && /^\d+$/.test(payload.workspaceId)
          ? payload.workspaceId : null;
        const adjustmentType = payload.adjustmentType;
        const proposed = isObject(payload.proposedChange) ? payload.proposedChange : null;
        if (!workspaceId || !["trial_extension", "complimentary_subscription", "credit_note", "refund"].includes(String(adjustmentType)) || !proposed) {
          await client.query("ROLLBACK");
          return badRequest("Choose a valid business and adjustment type.");
        }
        const subscription = await client.query(
          `SELECT subscription.id::text, subscription.status, subscription.plan_id::text,
                  subscription.trial_ends_at, subscription.billing_cycle,
                  subscription.provider_subscription_ref
           FROM public.workspace_subscriptions subscription
           WHERE subscription.workspace_id = $1 FOR UPDATE`,
          [workspaceId],
        );
        if (!subscription.rowCount) {
          await client.query("ROLLBACK");
          return badRequest("Business subscription not found.", 404);
        }
        const subscriptionId: string = subscription.rows[0].id;
        let normalized: Record<string, string | number>;
        let alreadyRefunded = 0n;
        if (adjustmentType === "trial_extension") {
          const days = Number(proposed.days);
          const trialEndsAt = subscription.rows[0].trial_ends_at
            ? new Date(subscription.rows[0].trial_ends_at).getTime() : 0;
          if (subscription.rows[0].status !== "trialing" || trialEndsAt <= Date.now() ||
              !Number.isInteger(days) || days < 1 || days > 90) {
            await client.query("ROLLBACK");
            return badRequest("An unexpired trial can be extended by 1–90 days only.");
          }
          normalized = { days };
        } else if (adjustmentType === "complimentary_subscription") {
          const planVersionId = typeof proposed.planVersionId === "string" && /^\d+$/.test(proposed.planVersionId)
            ? proposed.planVersionId : "";
          const days = Number(proposed.days);
          if (!planVersionId || !Number.isInteger(days) || days < 1 || days > 365 ||
              subscription.rows[0].provider_subscription_ref) {
            await client.query("ROLLBACK");
            return badRequest("Select a published paid plan, a 1–365 day term, and ensure no provider-managed subscription is active.");
          }
          const plan = await client.query(
            `SELECT id, code FROM public.subscription_plans
             WHERE id = $1 AND status = 'active' AND publication_status = 'published'
               AND (monthly_amount_minor > 0 OR annual_amount_minor > 0)`,
            [planVersionId],
          );
          if (!plan.rowCount) {
            await client.query("ROLLBACK");
            return badRequest("Complimentary access must use a currently published paid plan.", 404);
          }
          normalized = { planVersionId, days };
        } else {
          const billingRecordId = typeof proposed.billingRecordId === "string" && /^\d+$/.test(proposed.billingRecordId)
            ? proposed.billingRecordId : "";
          const amountMinor = Number(proposed.amountMinor);
          if (!billingRecordId || !Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
            await client.query("ROLLBACK");
            return badRequest("Select an actual billing record and a positive INR minor-unit amount.");
          }
          const bill = await client.query(
            `SELECT id, kind, status, amount_minor, currency, provider_reference
             FROM public.billing_records_phase8
             WHERE id = $1 AND workspace_id = $2 FOR UPDATE`,
            [billingRecordId, workspaceId],
          );
          const expectedKind = adjustmentType === "refund" ? "payment" : "invoice";
          if (!bill.rowCount || bill.rows[0].kind !== expectedKind ||
              bill.rows[0].status !== "completed" || bill.rows[0].currency !== "INR" ||
              bill.rows[0].amount_minor === null ||
              BigInt(amountMinor) > BigInt(bill.rows[0].amount_minor)) {
            await client.query("ROLLBACK");
            return badRequest("The adjustment must refer to a completed matching billing record and not exceed its amount.");
          }
          normalized = { billingRecordId, amountMinor };
          if (adjustmentType === "refund") {
            const unlinkedRefunds = await client.query(
              `SELECT count(*)::int AS count
               FROM public.billing_records_phase8
               WHERE workspace_id = $1 AND kind = 'refund' AND status = 'completed'
                 AND currency = 'INR' AND metadata->>'sourcePaymentId' IS NULL`,
              [workspaceId],
            );
            if (unlinkedRefunds.rows[0].count > 0) {
              await client.query("ROLLBACK");
              return badRequest("Existing completed refunds lack payment linkage. Reconcile those records before requesting another refund.", 409);
            }
            const completedRefunds = await client.query(
              `SELECT COALESCE(sum(amount_minor), 0)::text AS amount
               FROM public.billing_records_phase8
               WHERE workspace_id = $1 AND kind = 'refund' AND status = 'completed'
                 AND metadata->>'sourcePaymentId' = $2`,
              [workspaceId, bill.rows[0].provider_reference],
            );
            alreadyRefunded = BigInt(completedRefunds.rows[0].amount);
          }
          const reserved = await client.query(
            `SELECT COALESCE(sum((request.proposed_change->>'amountMinor')::numeric), 0)::text AS amount
             FROM public.platform_admin_finance_adjustment_requests request
             WHERE request.workspace_id = $1
               AND request.adjustment_type = $2 AND request.status IN ('pending', 'awaiting_provider')
               AND request.id <> COALESCE($3::bigint, 0)
               AND request.proposed_change->>'billingRecordId' = $4::text`,
            [workspaceId, adjustmentType, null, bill.rows[0].id],
          );
          if (BigInt(amountMinor) + BigInt(reserved.rows[0].amount) + alreadyRefunded >
              BigInt(bill.rows[0].amount_minor)) {
            await client.query("ROLLBACK");
            return badRequest("The remaining billing record balance is not sufficient for this adjustment.", 409);
          }
        }
        const created = await client.query(
          `INSERT INTO public.platform_admin_finance_adjustment_requests
             (workspace_id, subscription_id, adjustment_type, proposed_change, reason, requested_by)
           VALUES ($1, $2, $3, $4::jsonb, $5, $6)
           RETURNING id::text, status, adjustment_type, created_at`,
          [workspaceId, subscriptionId, adjustmentType, JSON.stringify(normalized), reason, admin.id],
        );
        const adjustment = created.rows[0];
        await writeHistory(client, admin.id, "adjustment", adjustment.id, "adjustment.requested", reason, {},
          { type: adjustmentType, status: adjustment.status }, Number(workspaceId));
        await recordAdminAction(admin, "finance.adjustment.requested", "finance_adjustment", {
          requestId: Number(adjustment.id), workspaceId: Number(workspaceId),
          adjustmentType: String(adjustmentType), reason,
        }, client);
        await client.query("COMMIT");
        return NextResponse.json({ adjustment }, { status: 201 });
      }

      const id = typeof payload.id === "string" && /^\d+$/.test(payload.id) ? payload.id : null;
      const decision = payload.decision;
      const decisionReason = typeof payload.decisionReason === "string" ? payload.decisionReason.trim() : "";
      if (!id || !["approve", "reject"].includes(String(decision)) ||
          decisionReason.length < 5 || decisionReason.length > 2000) {
        await client.query("ROLLBACK");
        return badRequest("Provide a valid request, decision, and decision reason.");
      }
      const selected = await client.query(
        `SELECT request.*, subscription.status AS subscription_status,
                subscription.trial_ends_at, subscription.billing_cycle,
                subscription.provider_subscription_ref
         FROM public.platform_admin_finance_adjustment_requests request
         LEFT JOIN public.workspace_subscriptions subscription ON subscription.id = request.subscription_id
         WHERE request.id = $1 FOR UPDATE OF request`,
        [id],
      );
      if (!selected.rowCount) {
        await client.query("ROLLBACK");
        return badRequest("Adjustment request not found.", 404);
      }
      const requestRow = selected.rows[0];
      if (requestRow.status !== "pending") {
        await client.query("ROLLBACK");
        return badRequest("This adjustment has already been decided.", 409);
      }
      if (requestRow.requested_by === admin.id) {
        await client.query("ROLLBACK");
        return badRequest("A different administrator must approve or reject this request.", 403);
      }
      if (decision === "reject") {
        await client.query(
          `UPDATE public.platform_admin_finance_adjustment_requests
           SET status = 'rejected', decided_by = $2, decision_reason = $3, decided_at = now()
           WHERE id = $1`,
          [id, admin.id, decisionReason],
        );
      } else if (requestRow.adjustment_type === "trial_extension") {
        if (requestRow.subscription_status !== "trialing" || !requestRow.trial_ends_at ||
            new Date(requestRow.trial_ends_at) <= new Date()) {
          await client.query("ROLLBACK");
          return badRequest("The trial has ended or changed; review the request again.", 409);
        }
        const days = Number(requestRow.proposed_change.days);
        await client.query(
          `UPDATE public.workspace_subscriptions
           SET trial_ends_at = COALESCE(trial_ends_at, now()) + ($2::int * interval '1 day'),
               updated_by = $3, updated_at = now()
           WHERE id = $1`,
          [requestRow.subscription_id, days, admin.id],
        );
        await client.query(
          `UPDATE public.platform_admin_finance_adjustment_requests
           SET status = 'approved', decided_by = $2, decision_reason = $3, decided_at = now()
           WHERE id = $1`,
          [id, admin.id, decisionReason],
        );
      } else if (requestRow.adjustment_type === "complimentary_subscription") {
        if (requestRow.provider_subscription_ref) {
          await client.query("ROLLBACK");
          return badRequest("A provider-managed subscription must be reconciled before complimentary access.", 409);
        }
        const planVersionId = String(requestRow.proposed_change.planVersionId);
        const days = Number(requestRow.proposed_change.days);
        const plan = await client.query(
          `SELECT id, code, billing_cycles FROM public.subscription_plans
           WHERE id = $1 AND status = 'active' AND publication_status = 'published'
             AND (monthly_amount_minor > 0 OR annual_amount_minor > 0)`,
          [planVersionId],
        );
        if (!plan.rowCount) {
          await client.query("ROLLBACK");
          return badRequest("The requested plan version is no longer published.", 409);
        }
        const billingCycles = Array.isArray(plan.rows[0].billing_cycles)
          ? plan.rows[0].billing_cycles.filter((cycle: unknown): cycle is "monthly" | "annual" =>
            cycle === "monthly" || cycle === "annual")
          : [];
        if (!billingCycles.length) {
          await client.query("ROLLBACK");
          return badRequest("The selected plan has no supported billing cycle.", 409);
        }
        const billingCycle = billingCycles.includes(requestRow.billing_cycle)
          ? requestRow.billing_cycle
          : billingCycles.includes("monthly") ? "monthly" : billingCycles[0];
        await client.query(
          `UPDATE public.workspace_subscriptions
           SET plan_id = $2, plan_code = $3, status = 'active',
               billing_cycle = $4,
               is_complimentary = true, complimentary_until = now() + ($5::int * interval '1 day'),
               current_period_end = now() + ($5::int * interval '1 day'),
               scheduled_plan_id = NULL, scheduled_billing_cycle = NULL, scheduled_effective_at = NULL,
               cancel_at_period_end = false, cancellation_effective_at = NULL,
               updated_by = $6, updated_at = now()
           WHERE id = $1`,
          [requestRow.subscription_id, plan.rows[0].id, plan.rows[0].code,
            billingCycle, days, admin.id],
        );
        await client.query(
          `UPDATE public.platform_admin_finance_adjustment_requests
           SET status = 'approved', decided_by = $2, decision_reason = $3, decided_at = now()
           WHERE id = $1`,
          [id, admin.id, decisionReason],
        );
        await client.query(
          `INSERT INTO public.workspace_notifications
             (workspace_id, recipient_user_id, category, title, body)
           SELECT id, owner_user_id, 'billing', 'Complimentary subscription access granted',
                  'An administrator granted time-limited complimentary access. No payment was recorded.'
           FROM public.business_workspaces WHERE id = $1`,
          [requestRow.workspace_id],
        );
      } else if (requestRow.adjustment_type === "credit_note") {
        const source = await client.query(
          `SELECT * FROM public.billing_records_phase8
           WHERE id = $1 AND workspace_id = $2 AND kind = 'invoice'
             AND status = 'completed' FOR UPDATE`,
          [requestRow.proposed_change.billingRecordId, requestRow.workspace_id],
        );
        if (!source.rowCount) {
          await client.query("ROLLBACK");
          return badRequest("The source invoice is no longer eligible for a credit note.", 409);
        }
        const amountMinor = Number(requestRow.proposed_change.amountMinor);
        if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 ||
            source.rows[0].amount_minor === null) {
          await client.query("ROLLBACK");
          return badRequest("The stored credit request is invalid and requires reconciliation.", 409);
        }
        const priorCredits = await client.query(
        `SELECT COALESCE(sum(record.amount_minor), 0)::text AS used
         FROM public.billing_records_phase8 record
         WHERE record.workspace_id = $2 AND record.kind = 'credit'
           AND record.status = 'completed'
           AND record.metadata->>'sourceInvoiceId' = $1::text`,
        [source.rows[0].id, requestRow.workspace_id],
        );
        const otherPendingCredits = await client.query(
        `SELECT COALESCE(sum((request.proposed_change->>'amountMinor')::numeric), 0)::text AS reserved
         FROM public.platform_admin_finance_adjustment_requests request
         WHERE request.workspace_id = $1 AND request.adjustment_type = 'credit_note'
           AND request.status = 'pending' AND request.id <> $2
           AND request.proposed_change->>'billingRecordId' = $3::text`,
        [requestRow.workspace_id, id, source.rows[0].id],
        );
        if (BigInt(amountMinor) > BigInt(source.rows[0].amount_minor) -
          BigInt(priorCredits.rows[0].used) - BigInt(otherPendingCredits.rows[0].reserved)) {
          await client.query("ROLLBACK");
          return badRequest("The remaining invoice balance is not sufficient for this credit note.", 409);
        }
        const credit = await client.query(
          `INSERT INTO public.billing_records_phase8
             (workspace_id, kind, amount_minor, currency, status, invoice_reference,
              subtotal_minor, metadata)
           VALUES ($1, 'credit', $2, 'INR', 'completed', $3, $2,
                   jsonb_build_object('sourceInvoiceId', $4::text,
                                      'adjustmentRequestId', $5::text,
                                      'adminReason', $6))
           RETURNING id::text, invoice_reference, amount_minor::text`,
          [requestRow.workspace_id, amountMinor, `VRT-CN-${Date.now()}-${id}`, source.rows[0].id, id, decisionReason],
        );
        await client.query(
          `UPDATE public.platform_admin_finance_adjustment_requests
           SET status = 'approved', decided_by = $2, decision_reason = $3, decided_at = now()
           WHERE id = $1`,
          [id, admin.id, decisionReason],
        );
        await recordAdminAction(admin, "finance.credit_note.issued", "billing_record", {
          creditRecordId: Number(credit.rows[0].id), requestId: Number(id), reason: decisionReason,
        }, client);
      } else if (requestRow.adjustment_type === "refund") {
        const billingRecordId = typeof requestRow.proposed_change.billingRecordId === "string"
          ? requestRow.proposed_change.billingRecordId : "";
        const amountMinor = Number(requestRow.proposed_change.amountMinor);
        if (!billingRecordId || !Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
          await client.query("ROLLBACK");
          return badRequest("The stored refund request is invalid and requires reconciliation.", 409);
        }
        const payment = await client.query(
          `SELECT id, amount_minor, currency, provider_reference
           FROM public.billing_records_phase8
           WHERE id = $1 AND workspace_id = $2 AND kind = 'payment' AND status = 'completed'
           FOR UPDATE`,
          [billingRecordId, requestRow.workspace_id],
        );
        if (!payment.rowCount || payment.rows[0].currency !== "INR" ||
            payment.rows[0].amount_minor === null ||
            typeof payment.rows[0].provider_reference !== "string") {
          await client.query("ROLLBACK");
          return badRequest("The source payment is no longer eligible for a refund.", 409);
        }
        const unlinkedRefunds = await client.query(
          `SELECT count(*)::int AS count
           FROM public.billing_records_phase8
           WHERE workspace_id = $1 AND kind = 'refund' AND status = 'completed'
             AND currency = 'INR' AND metadata->>'sourcePaymentId' IS NULL`,
          [requestRow.workspace_id],
        );
        if (unlinkedRefunds.rows[0].count > 0) {
          await client.query("ROLLBACK");
          return badRequest("Existing completed refunds lack payment linkage. Reconcile those records before approving another refund.", 409);
        }
        const [completedRefunds, otherRequests] = await Promise.all([
          client.query(
            `SELECT COALESCE(sum(amount_minor), 0)::text AS amount
             FROM public.billing_records_phase8
             WHERE workspace_id = $1 AND kind = 'refund' AND status = 'completed'
               AND metadata->>'sourcePaymentId' = $2`,
            [requestRow.workspace_id, payment.rows[0].provider_reference],
          ),
          client.query(
            `SELECT COALESCE(sum((proposed_change->>'amountMinor')::numeric), 0)::text AS amount
             FROM public.platform_admin_finance_adjustment_requests
             WHERE workspace_id = $1 AND adjustment_type = 'refund'
               AND status IN ('pending', 'awaiting_provider') AND id <> $2
               AND proposed_change->>'billingRecordId' = $3`,
            [requestRow.workspace_id, id, billingRecordId],
          ),
        ]);
        if (BigInt(amountMinor) + BigInt(completedRefunds.rows[0].amount) +
            BigInt(otherRequests.rows[0].amount) > BigInt(payment.rows[0].amount_minor)) {
          await client.query("ROLLBACK");
          return badRequest("The remaining payment balance is not sufficient for this refund.", 409);
        }
        await client.query(
          `UPDATE public.platform_admin_finance_adjustment_requests
           SET status = 'awaiting_provider', decided_by = $2, decision_reason = $3, decided_at = now()
           WHERE id = $1`,
          [id, admin.id, decisionReason],
        );
      } else {
        await client.query("ROLLBACK");
        return badRequest("This adjustment type cannot be approved.", 409);
      }
      await writeHistory(client, admin.id, "adjustment", id, `adjustment.${decision}`, decisionReason,
        { status: requestRow.status }, {
          status: requestRow.adjustment_type === "refund" && decision === "approve" ? "awaiting_provider" : decision,
          type: requestRow.adjustment_type,
        }, Number(requestRow.workspace_id));
      await recordAdminAction(admin, `finance.adjustment.${decision}`, "finance_adjustment", {
        requestId: Number(id), workspaceId: Number(requestRow.workspace_id),
        adjustmentType: requestRow.adjustment_type, reason: decisionReason,
      }, client);
      await client.query("COMMIT");
      return NextResponse.json({
        id,
        status: requestRow.adjustment_type === "refund" && decision === "approve" ? "awaiting_provider" : decision === "approve" ? "approved" : "rejected",
      }, { headers: { "Cache-Control": "no-store" } });
    }

    return badRequest("Choose a supported finance operation.");
  } catch (error) {
    if (client) await client.query("ROLLBACK");
    if (isObject(error) && error.code === "23505") {
      return badRequest("A record with the same code or provider reference already exists.", 409);
    }
    return jsonError(error, "Unable to complete the finance action.");
  } finally {
    client?.release();
  }
}
