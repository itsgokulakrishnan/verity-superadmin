import "server-only";
import { getPool } from "@/lib/admin/db";
import { existingTables } from "@/lib/admin/schema";
import type { DateRange } from "@/lib/admin/date-range";

type MetricState = "complete" | "partial" | "unavailable";

export interface DashboardMetric {
  value: number | null;
  state: MetricState;
  note?: string;
}

export interface RevenueByCurrency {
  currency: string;
  amountMinor: string;
}

export interface TrendPoint {
  date: string;
  registrations: number;
  reviews: number;
}

export interface ActivityItem {
  id: string;
  action: string;
  resource: string;
  createdAt: string;
  source: "business" | "admin";
}

export interface OverviewData {
  range: DateRange;
  generatedAt: string;
  metrics: {
    businesses: DashboardMetric;
    activeBusinesses: DashboardMetric;
    verifiedBusinesses: DashboardMetric;
    customerRecords: DashboardMetric;
    publishedReviews: DashboardMetric;
    newReviews: DashboardMetric;
    newRegistrations: DashboardMetric;
    pendingModeration: DashboardMetric;
    pendingVerifications: DashboardMetric;
    openDisputes: DashboardMetric;
    activeSubscriptions: DashboardMetric;
    pendingSupportTickets: DashboardMetric;
  };
  revenue: { state: MetricState; byCurrency: RevenueByCurrency[]; note?: string };
  trend: TrendPoint[];
  recentActivity: ActivityItem[];
  dataNotes: string[];
}

async function count(sql: string, values: unknown[] = []): Promise<number> {
  const result = await getPool().query<{ value: string }>(sql, values);
  return Number(result.rows[0]?.value ?? 0);
}

function metric(
  value: number | null,
  state: MetricState,
  note?: string,
): DashboardMetric {
  return { value, state, ...(note ? { note } : {}) };
}

function enumerateDays(range: DateRange): string[] {
  const days: string[] = [];
  const cursor = new Date(`${range.from}T00:00:00.000Z`);
  const end = new Date(`${range.to}T00:00:00.000Z`);
  while (cursor <= end) {
    days.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return days;
}

async function dailyCounts(
  table: string,
  range: DateRange,
): Promise<Map<string, number>> {
  const result = await getPool().query<{ date: string; value: string }>(
    `SELECT to_char(created_at::date, 'YYYY-MM-DD') AS date, count(*)::text AS value
     FROM public.${table}
     WHERE created_at >= $1::date
       AND created_at < ($2::date + interval '1 day')
     GROUP BY created_at::date`,
    [range.from, range.to],
  );
  return new Map(result.rows.map((row) => [row.date, Number(row.value)]));
}

export async function getOverview(range: DateRange): Promise<OverviewData> {
  const names = [
    "business_workspaces",
    "business_verifications",
    "business_claims",
    "business_customers",
    "business_reviews",
    "companies",
    "reviews",
    "review_disputes",
    "workspace_subscriptions",
    "billing_records_phase8",
    "business_support_requests",
    "audit_logs",
    "platform_admin_audit_logs",
  ] as const;
  const tables = await existingTables(names);
  const dataNotes: string[] = [];

  const workspaceCounts = tables.has("business_workspaces")
    ? await Promise.all([
        count("SELECT count(*)::text AS value FROM public.business_workspaces WHERE status <> 'deleted'"),
        count("SELECT count(*)::text AS value FROM public.business_workspaces WHERE status = 'active'"),
        tables.has("business_verifications")
          ? count(
              `SELECT count(*)::text AS value
               FROM public.business_workspaces w
               WHERE w.status = 'active'
                 AND EXISTS (
                   SELECT 1 FROM public.business_verifications v
                   WHERE v.workspace_id = w.id AND v.status = 'approved'
                 )`,
            )
          : Promise.resolve(null),
        count(
          `SELECT count(*)::text AS value
           FROM public.business_workspaces
           WHERE created_at >= $1::date AND created_at < ($2::date + interval '1 day')`,
          [range.from, range.to],
        ),
      ])
    : [null, null, null, null];
  if (tables.has("business_workspaces")) {
      dataNotes.push("Business totals count registered business workspaces.");
  }

  const customerRecords = tables.has("business_customers")
    ? await count("SELECT count(*)::text AS value FROM public.business_customers")
    : null;
  if (!tables.has("business_customers")) {
    dataNotes.push("Customer accounts are not distinguished in the current platform identity model.");
  } else {
    dataNotes.push(
      "Customer total is business-scoped customer records, not unique consumer accounts.",
    );
  }

  const publicReviewCount = tables.has("companies") && tables.has("reviews")
    ? await count(
        `SELECT count(*)::text AS value
         FROM public.reviews r
         JOIN public.companies c ON c.slug = r.company_slug
         WHERE c.is_sample = false`,
      )
    : null;
  const businessReviewCount = tables.has("business_reviews")
    ? await count(
        "SELECT count(*)::text AS value FROM public.business_reviews WHERE status = 'published'",
      )
    : null;
  const publishedReviewSources = [publicReviewCount, businessReviewCount].filter(
    (value): value is number => value !== null,
  );
  const publishedReviews =
    publishedReviewSources.length > 0
      ? publishedReviewSources.reduce((sum, value) => sum + value, 0)
      : null;
  const publishedReviewState: MetricState =
    publishedReviewSources.length > 0 ? "partial" : "unavailable";
  if (publishedReviewState === "partial") {
    dataNotes.push(
      publishedReviewSources.length === 2
        ? "Review totals sum the consumer and business review sources; cross-source deduplication is not available."
        : "Published review total includes only the review source currently available.",
    );
  }

  const dateReviewCounts = await Promise.all([
    tables.has("reviews") && tables.has("companies")
      ? count(
          `SELECT count(*)::text AS value
           FROM public.reviews r
           JOIN public.companies c ON c.slug = r.company_slug
           WHERE c.is_sample = false
             AND r.created_at >= $1::date
             AND r.created_at < ($2::date + interval '1 day')`,
          [range.from, range.to],
        )
      : Promise.resolve(null),
    tables.has("business_reviews")
      ? count(
          `SELECT count(*)::text AS value
           FROM public.business_reviews
           WHERE status = 'published'
             AND created_at >= $1::date
             AND created_at < ($2::date + interval '1 day')`,
          [range.from, range.to],
        )
      : Promise.resolve(null),
  ]);
  const newReviewSources = dateReviewCounts.filter(
    (value): value is number => value !== null,
  );

  const pendingModeration = tables.has("business_reviews")
    ? await count("SELECT count(*)::text AS value FROM public.business_reviews WHERE status = 'pending'")
    : null;
  const verificationCounts = await Promise.all([
    tables.has("business_verifications")
      ? count(
          "SELECT count(*)::text AS value FROM public.business_verifications WHERE status IN ('pending', 'submitted')",
        )
      : Promise.resolve(null),
    tables.has("business_claims")
      ? count(
          "SELECT count(*)::text AS value FROM public.business_claims WHERE status IN ('submitted', 'under_review', 'resubmitted')",
        )
      : Promise.resolve(null),
  ]);
  const verificationSources = verificationCounts.filter(
    (value): value is number => value !== null,
  );
  const openDisputes = tables.has("review_disputes")
    ? await count(
        `SELECT count(*)::text AS value FROM public.review_disputes
         WHERE status IN ('submitted', 'under_review', 'appeal_submitted')`,
      )
    : null;
  const activeSubscriptions = tables.has("workspace_subscriptions")
    ? await count(
        "SELECT count(*)::text AS value FROM public.workspace_subscriptions WHERE status IN ('active', 'trialing')",
      )
    : null;

  const revenueRows: { rows: RevenueByCurrency[] } = tables.has("billing_records_phase8")
    ? await getPool().query<RevenueByCurrency>(
        `SELECT upper(currency) AS currency,
                sum(CASE WHEN kind = 'refund' THEN -amount_minor ELSE amount_minor END)::text AS "amountMinor"
         FROM public.billing_records_phase8
         WHERE status = 'completed' AND kind IN ('payment', 'refund')
           AND created_at >= $1::date
           AND created_at < ($2::date + interval '1 day')
           AND currency IS NOT NULL AND amount_minor IS NOT NULL
         GROUP BY upper(currency)
         ORDER BY upper(currency)`,
        [range.from, range.to],
      )
    : { rows: [] };
  const revenueState: MetricState = tables.has("billing_records_phase8")
    ? "complete"
    : "unavailable";

  const businessTrend = tables.has("business_workspaces")
    ? await dailyCounts("business_workspaces", range)
    : new Map<string, number>();
  const publicReviewTrend =
    tables.has("reviews") && tables.has("companies")
      ? await getPool().query<{ date: string; value: string }>(
          `SELECT to_char(r.created_at::date, 'YYYY-MM-DD') AS date, count(*)::text AS value
           FROM public.reviews r
           JOIN public.companies c ON c.slug = r.company_slug
           WHERE c.is_sample = false
             AND r.created_at >= $1::date
             AND r.created_at < ($2::date + interval '1 day')
           GROUP BY r.created_at::date`,
          [range.from, range.to],
        ).then((result) => new Map(result.rows.map((row) => [row.date, Number(row.value)])))
      : new Map<string, number>();
  const businessReviewTrend = tables.has("business_reviews")
    ? await getPool().query<{ date: string; value: string }>(
        `SELECT to_char(created_at::date, 'YYYY-MM-DD') AS date, count(*)::text AS value
         FROM public.business_reviews
         WHERE status = 'published'
           AND created_at >= $1::date
           AND created_at < ($2::date + interval '1 day')
         GROUP BY created_at::date`,
        [range.from, range.to],
      ).then((result) => new Map(result.rows.map((row) => [row.date, Number(row.value)])))
    : new Map<string, number>();

  const activityQueries: Promise<ActivityItem[]>[] = [];
  if (tables.has("audit_logs")) {
    activityQueries.push(
      getPool()
        .query<{ id: string; action: string; resource: string | null; created_at: Date }>(
          `SELECT id::text, action, resource, created_at
           FROM public.audit_logs
           ORDER BY created_at DESC, id DESC
           LIMIT 8`,
        )
        .then((result) =>
          result.rows.map((row) => ({
            id: `business-${row.id}`,
            action: row.action,
            resource: row.resource || "platform",
            createdAt: row.created_at.toISOString(),
            source: "business" as const,
          })),
        ),
    );
  }
  if (tables.has("platform_admin_audit_logs")) {
    activityQueries.push(
      getPool()
        .query<{ id: string; action: string; resource: string; created_at: Date }>(
          `SELECT id::text, action, resource, created_at
           FROM public.platform_admin_audit_logs
           ORDER BY created_at DESC, id DESC
           LIMIT 8`,
        )
        .then((result) =>
          result.rows.map((row) => ({
            id: `admin-${row.id}`,
            action: row.action,
            resource: row.resource,
            createdAt: row.created_at.toISOString(),
            source: "admin" as const,
          })),
        ),
    );
  }
  const activities = (await Promise.all(activityQueries))
    .flat()
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .slice(0, 8);

  const trendPoints = enumerateDays(range).map((date) => ({
    date,
    registrations: businessTrend.get(date) ?? 0,
    reviews: (publicReviewTrend.get(date) ?? 0) + (businessReviewTrend.get(date) ?? 0),
  }));
  const supportMetric = metric(
    null,
    "unavailable",
    tables.has("business_support_requests")
      ? "Support submissions have no status field, so pending tickets cannot be measured."
      : "No support-ticket table is configured.",
  );
  if (supportMetric.note) dataNotes.push(supportMetric.note);

  return {
    range,
    generatedAt: new Date().toISOString(),
    metrics: {
      businesses: metric(workspaceCounts[0], tables.has("business_workspaces") ? "complete" : "unavailable"),
      activeBusinesses: metric(workspaceCounts[1], tables.has("business_workspaces") ? "complete" : "unavailable"),
      verifiedBusinesses: metric(
        workspaceCounts[2],
        tables.has("business_workspaces") && tables.has("business_verifications")
          ? "complete"
          : "unavailable",
      ),
      customerRecords: metric(
        customerRecords,
        customerRecords === null ? "unavailable" : "complete",
        customerRecords === null
          ? "Consumer account registrations are not tracked by the current customer app."
          : "Business-scoped customer records; not unique consumer accounts.",
      ),
      publishedReviews: metric(publishedReviews, publishedReviewState),
      newReviews: metric(
        newReviewSources.length ? newReviewSources.reduce((sum, value) => sum + value, 0) : null,
        newReviewSources.length > 0 ? "partial" : "unavailable",
        newReviewSources.length === 2
          ? "Source records summed; cross-source deduplication is not available."
          : newReviewSources.length === 1
            ? "Only one review source is currently available."
            : undefined,
      ),
      newRegistrations: metric(
        workspaceCounts[3],
        tables.has("business_workspaces") ? "complete" : "unavailable",
        "Business workspace registrations in the selected range.",
      ),
      pendingModeration: metric(pendingModeration, pendingModeration === null ? "unavailable" : "complete"),
      pendingVerifications: metric(
        verificationSources.length
          ? verificationSources.reduce((sum, value) => sum + value, 0)
          : null,
        verificationSources.length === 2
          ? "complete"
          : verificationSources.length === 1
            ? "partial"
            : "unavailable",
      ),
      openDisputes: metric(openDisputes, openDisputes === null ? "unavailable" : "complete"),
      activeSubscriptions: metric(
        activeSubscriptions,
        activeSubscriptions === null ? "unavailable" : "complete",
      ),
      pendingSupportTickets: supportMetric,
    },
    revenue: {
      state: revenueState,
      byCurrency: revenueRows.rows,
      ...(revenueState === "unavailable"
        ? { note: "Recorded payments are not available in the current database schema." }
        : {}),
    },
    trend: trendPoints,
    recentActivity: activities,
    dataNotes,
  };
}
