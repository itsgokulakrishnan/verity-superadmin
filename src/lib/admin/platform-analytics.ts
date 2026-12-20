import type { PoolClient, QueryResult, QueryResultRow } from "pg";
import type { DateRange } from "@/lib/admin/date-range";
import { getPool } from "@/lib/admin/db";

export const ANALYTICS_REPORT_KEYS = [
  "platform",
  "customers",
  "businesses",
  "reviews",
  "trust_safety",
  "operations",
] as const;

export type AnalyticsReportKey = (typeof ANALYTICS_REPORT_KEYS)[number];

export interface AnalyticsMetric {
  value: number | null;
  sampleSize: number | null;
  coverage: "complete" | "partial" | "unavailable";
}

export interface PlatformAnalytics {
  generatedAt: string;
  range: DateRange & { previousFrom: string; previousTo: string };
  metrics: {
    customers: {
      registered: AnalyticsMetric;
      newRegistrations: AnalyticsMetric;
      activeReviewers: AnalyticsMetric;
      repeatReviewers: AnalyticsMetric;
    };
    businesses: {
      registered: AnalyticsMetric;
      active: AnalyticsMetric;
      inactive: AnalyticsMetric;
      verified: AnalyticsMetric;
      unverified: AnalyticsMetric;
      newRegistrations: AnalyticsMetric;
      claims: AnalyticsMetric;
      verifications: AnalyticsMetric;
    };
    catalogue: {
      products: AnalyticsMetric;
      services: AnalyticsMetric;
    };
    reviews: {
      published: AnalyticsMetric;
      consumerPublished: AnalyticsMetric;
      businessPublished: AnalyticsMetric;
      newPublished: AnalyticsMetric;
      productPublished: AnalyticsMetric;
      servicePublished: AnalyticsMetric;
      verifiedPublished: AnalyticsMetric;
      respondedBusinessReviews: AnalyticsMetric;
      businessResponseRatePercent: number | null;
    };
    trustAndSafety: {
      reportedReviews: AnalyticsMetric;
      openDisputes: AnalyticsMetric;
      reviewRecordsCreated: AnalyticsMetric;
      approvedVerifications: AnalyticsMetric;
      rejectedVerifications: AnalyticsMetric;
    };
    operations: {
      supportTickets: AnalyticsMetric;
      unresolvedSupportTickets: AnalyticsMetric;
      overdueSupportTickets: AnalyticsMetric;
      customerIssueCases: AnalyticsMetric;
      unresolvedCustomerIssueCases: AnalyticsMetric;
      resolvedCustomerIssueCases: AnalyticsMetric;
      customerConfirmedIssues: AnalyticsMetric;
      notificationsGenerated: AnalyticsMetric;
      notificationsRead: AnalyticsMetric;
    };
  };
  comparisons: {
    customersNew: { current: number | null; previous: number | null };
    businessesNew: { current: number | null; previous: number | null };
    reviewsNew: { current: number | null; previous: number | null };
  };
  trends: Array<{
    date: string;
    customers: number;
    businesses: number;
    reviews: number;
  }>;
  ratings: Array<{ rating: number; count: number }>;
  reviewCategories: Array<{ category: string; count: number }>;
  businessCategories: Array<{ category: string; count: number }>;
  notes: string[];
}

type CountRow = { value: string };
type PeriodRow = { current: string; previous: string };

interface AnalyticsExecutor {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<T>>;
  release?: () => void;
}

function serializedClient(client: PoolClient): AnalyticsExecutor {
  let queue = Promise.resolve();
  return {
    query<T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]) {
      const result = queue.then(() => client.query<T>(text, values));
      queue = result.then(() => undefined, () => undefined);
      return result;
    },
  };
}

function metric(
  value: number | null,
  sampleSize: number | null = value,
  coverage: AnalyticsMetric["coverage"] = value === null ? "unavailable" : "complete",
): AnalyticsMetric {
  return { value, sampleSize, coverage };
}

function dayBefore(value: string): string {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

function shiftDays(value: string, days: number): string {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

async function count(
  client: AnalyticsExecutor,
  sql: string,
  values: unknown[] = [],
): Promise<number> {
  const result = await client.query<CountRow>(sql, values);
  return Number(result.rows[0]?.value ?? 0);
}

async function countInPeriod(
  client: AnalyticsExecutor,
  sql: string,
  range: DateRange,
): Promise<number> {
  return count(client, sql, [range.from, range.to]);
}

async function periodCounts(
  client: AnalyticsExecutor,
  sql: string,
  range: DateRange,
  previous: DateRange,
): Promise<{ current: number; previous: number }> {
  const result = await client.query<PeriodRow>(sql, [
    range.from,
    range.to,
    previous.from,
    previous.to,
  ]);
  return {
    current: Number(result.rows[0]?.current ?? 0),
    previous: Number(result.rows[0]?.previous ?? 0),
  };
}

export async function getPlatformAnalytics(
  range: DateRange,
  client?: PoolClient,
): Promise<PlatformAnalytics> {
  const ownsClient = !client;
  const queryClient: AnalyticsExecutor = client
    ? serializedClient(client)
    : getPool();
  const days = Math.floor(
    (Date.parse(`${range.to}T00:00:00.000Z`) - Date.parse(`${range.from}T00:00:00.000Z`)) / 86400000,
  ) + 1;
  const previous = {
    from: shiftDays(range.from, -days),
    to: dayBefore(range.from),
  };
  try {
    const [
      businessTotals,
      customerTotal,
      reviewTotals,
      productTotal,
      serviceTotal,
      claimTotal,
      verificationTotal,
      reportedTotal,
      disputeTotal,
      moderationTotal,
      supportTotals,
      notificationTotals,
      customerIssueTotals,
      customerPeriods,
      businessPeriods,
      reviewPeriods,
      reviewRows,
      ratingRows,
      businessCategoryRows,
      categoryRows,
      trendRows,
    ] = await Promise.all([
      queryClient.query(
        `SELECT count(*) FILTER (WHERE workspace.status <> 'deleted')::int AS registered,
                count(*) FILTER (WHERE workspace.status = 'active')::int AS active,
                count(*) FILTER (WHERE workspace.status NOT IN ('active', 'deleted'))::int AS inactive,
                count(*) FILTER (WHERE workspace.status <> 'deleted' AND EXISTS (
                  SELECT 1 FROM public.business_verifications verification
                  WHERE verification.workspace_id = workspace.id
                    AND verification.status = 'approved'
                ))::int AS verified,
                count(*) FILTER (WHERE workspace.status <> 'deleted' AND NOT EXISTS (
                  SELECT 1 FROM public.business_verifications verification
                  WHERE verification.workspace_id = workspace.id
                    AND verification.status = 'approved'
                ))::int AS unverified
         FROM public.business_workspaces workspace`,
      ),
      count(queryClient, "SELECT count(*)::text AS value FROM public.consumer_user_profiles"),
      queryClient.query(
        `WITH published AS (
           SELECT 'consumer'::text AS source, review.rating::int AS rating,
                  review.verification_status = 'verified' AS verified,
                  review.reviewer_user_id::text AS reviewer_id,
                  COALESCE(NULLIF(company.category, ''), 'Uncategorized') AS category,
                  NULL::bigint AS product_id,
                  NULL::bigint AS service_id,
                  review.created_at
           FROM public.reviews review
           JOIN public.companies company ON company.slug = review.company_slug
           WHERE company.is_sample = false
             AND review.moderation_status = 'published'
           UNION ALL
           SELECT 'business'::text, review.rating::int, review.is_verified,
                  NULL::text,
                  COALESCE(NULLIF(review.category, ''), 'Uncategorized'),
                  review.product_id,
                  review.service_id,
                  review.created_at
           FROM public.business_reviews review
           WHERE review.status = 'published'
             AND review.moderation_status = 'published'
         )
         SELECT count(*)::int AS total,
                count(*) FILTER (WHERE source = 'consumer')::int AS consumer_total,
                count(*) FILTER (WHERE source = 'business')::int AS business_total,
                count(*) FILTER (WHERE product_id IS NOT NULL
                  AND created_at >= ($1::date::timestamp AT TIME ZONE 'UTC')
                  AND created_at < (($2::date + interval '1 day')::timestamp AT TIME ZONE 'UTC'))::int AS product_total,
                count(*) FILTER (WHERE service_id IS NOT NULL
                  AND created_at >= ($1::date::timestamp AT TIME ZONE 'UTC')
                  AND created_at < (($2::date + interval '1 day')::timestamp AT TIME ZONE 'UTC'))::int AS service_total,
                count(*) FILTER (WHERE verified
                  AND created_at >= ($1::date::timestamp AT TIME ZONE 'UTC')
                  AND created_at < (($2::date + interval '1 day')::timestamp AT TIME ZONE 'UTC'))::int AS verified_total,
                count(DISTINCT reviewer_id) FILTER (
                  WHERE reviewer_id IS NOT NULL
                    AND created_at >= ($1::date::timestamp AT TIME ZONE 'UTC')
                    AND created_at < (($2::date + interval '1 day')::timestamp AT TIME ZONE 'UTC')
                )::int AS active_reviewers,
                count(DISTINCT reviewer_id) FILTER (
                  WHERE reviewer_id IS NOT NULL
                )::int AS unique_linked_reviewers
         FROM published`,
        [range.from, range.to],
      ),
      count(
        queryClient,
        `SELECT count(*)::text AS value
         FROM public.business_products product
         JOIN public.business_workspaces workspace ON workspace.id = product.workspace_id
         WHERE product.status = 'active' AND product.admin_listing_status = 'approved'
           AND workspace.status = 'active'`,
      ),
      count(
        queryClient,
        `SELECT count(*)::text AS value
         FROM public.business_services service
         JOIN public.business_workspaces workspace ON workspace.id = service.workspace_id
         WHERE service.status = 'active' AND service.admin_listing_status = 'approved'
           AND workspace.status = 'active'`,
      ),
      count(
        queryClient,
        "SELECT count(*)::text AS value FROM public.business_claims",
      ),
      count(
        queryClient,
        "SELECT count(*)::text AS value FROM public.business_verifications",
      ),
      count(
        queryClient,
        `SELECT count(*)::text AS value FROM public.platform_admin_review_reports
         WHERE status IN ('submitted', 'under_review', 'escalated')`,
      ),
      count(
        queryClient,
        `SELECT count(*)::text AS value FROM public.review_disputes
         WHERE status IN ('submitted', 'under_review', 'appeal_submitted')`,
      ),
      count(
        queryClient,
        `SELECT count(*)::text AS value FROM (
           SELECT review.created_at
           FROM public.reviews review
           WHERE review.created_at >= ($1::date::timestamp AT TIME ZONE 'UTC')
             AND review.created_at < (($2::date + interval '1 day')::timestamp AT TIME ZONE 'UTC')
           UNION ALL
           SELECT review.created_at
           FROM public.business_reviews review
           WHERE review.created_at >= ($1::date::timestamp AT TIME ZONE 'UTC')
             AND review.created_at < (($2::date + interval '1 day')::timestamp AT TIME ZONE 'UTC')
         ) moderated_records`,
        [range.from, range.to],
      ),
      queryClient.query(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE status NOT IN ('resolved', 'closed'))::int AS unresolved,
                count(*) FILTER (
                  WHERE status NOT IN ('resolved', 'closed')
                    AND (
                      (first_response_at IS NULL AND first_response_due_at < now())
                      OR resolution_due_at < now()
                    )
                )::int AS overdue
         FROM public.platform_admin_support_tickets`,
      ),
      queryClient.query(
        `SELECT count(*)::int AS generated,
                count(*) FILTER (WHERE read_at IS NOT NULL)::int AS read
         FROM public.platform_admin_notifications
         WHERE created_at >= ($1::date::timestamp AT TIME ZONE 'UTC')
           AND created_at < (($2::date + interval '1 day')::timestamp AT TIME ZONE 'UTC')`,
        [range.from, range.to],
      ),
      queryClient.query(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE admin_case.status NOT IN ('resolved', 'closed'))::int AS unresolved,
                count(*) FILTER (WHERE admin_case.status = 'resolved')::int AS resolved,
                count(*) FILTER (WHERE issue.customer_confirmed_at IS NOT NULL)::int AS customer_confirmed
         FROM public.platform_admin_customer_issue_cases admin_case
         JOIN public.customer_issues issue ON issue.id = admin_case.issue_id`,
      ),
      periodCounts(
        queryClient,
        `SELECT count(*) FILTER (
                  WHERE created_at >= ($1::date::timestamp AT TIME ZONE 'UTC')
                    AND created_at < (($2::date + interval '1 day')::timestamp AT TIME ZONE 'UTC')
                )::text AS current,
                count(*) FILTER (
                  WHERE created_at >= ($3::date::timestamp AT TIME ZONE 'UTC')
                    AND created_at < (($4::date + interval '1 day')::timestamp AT TIME ZONE 'UTC')
                )::text AS previous
         FROM public.consumer_user_profiles`,
        range,
        previous,
      ),
      periodCounts(
        queryClient,
        `SELECT count(*) FILTER (
                  WHERE created_at >= ($1::date::timestamp AT TIME ZONE 'UTC')
                    AND created_at < (($2::date + interval '1 day')::timestamp AT TIME ZONE 'UTC')
                )::text AS current,
                count(*) FILTER (
                  WHERE created_at >= ($3::date::timestamp AT TIME ZONE 'UTC')
                    AND created_at < (($4::date + interval '1 day')::timestamp AT TIME ZONE 'UTC')
                )::text AS previous
         FROM public.business_workspaces
         WHERE status <> 'deleted'`,
        range,
        previous,
      ),
      periodCounts(
        queryClient,
        `WITH published_reviews AS (
           SELECT review.created_at
           FROM public.reviews review
           JOIN public.companies company ON company.slug = review.company_slug
           WHERE company.is_sample = false AND review.moderation_status = 'published'
           UNION ALL
           SELECT review.created_at
           FROM public.business_reviews review
           WHERE review.status = 'published' AND review.moderation_status = 'published'
         )
         SELECT count(*) FILTER (
                  WHERE created_at >= ($1::date::timestamp AT TIME ZONE 'UTC')
                    AND created_at < (($2::date + interval '1 day')::timestamp AT TIME ZONE 'UTC')
                )::text AS current,
                count(*) FILTER (
                  WHERE created_at >= ($3::date::timestamp AT TIME ZONE 'UTC')
                    AND created_at < (($4::date + interval '1 day')::timestamp AT TIME ZONE 'UTC')
                )::text AS previous
         FROM published_reviews`,
        range,
        previous,
      ),
      queryClient.query(
        `SELECT count(*) FILTER (
                  WHERE source = 'business' AND EXISTS (
                    SELECT 1 FROM public.review_responses response
                    WHERE response.workspace_id = source.workspace_id
                      AND response.business_review_id = source.id
                      AND response.status = 'published'
                      AND response.moderation_status = 'published'
                  )
                )::int AS responded_business_reviews,
                count(*) FILTER (WHERE source = 'business')::int AS business_reviews
         FROM (
           SELECT 'consumer'::text AS source, NULL::bigint AS workspace_id, NULL::bigint AS id
           FROM public.reviews review
           JOIN public.companies company ON company.slug = review.company_slug
           WHERE company.is_sample = false AND review.moderation_status = 'published'
             AND review.created_at >= ($1::date::timestamp AT TIME ZONE 'UTC')
             AND review.created_at < (($2::date + interval '1 day')::timestamp AT TIME ZONE 'UTC')
           UNION ALL
           SELECT 'business'::text, review.workspace_id, review.id
           FROM public.business_reviews review
           WHERE review.status = 'published' AND review.moderation_status = 'published'
             AND review.created_at >= ($1::date::timestamp AT TIME ZONE 'UTC')
             AND review.created_at < (($2::date + interval '1 day')::timestamp AT TIME ZONE 'UTC')
         ) source`,
        [range.from, range.to],
      ),
      queryClient.query(
        `WITH published AS (
           SELECT review.rating::int AS rating, review.created_at
           FROM public.reviews review
           JOIN public.companies company ON company.slug = review.company_slug
           WHERE company.is_sample = false AND review.moderation_status = 'published'
           UNION ALL
           SELECT review.rating::int, review.created_at
           FROM public.business_reviews review
           WHERE review.status = 'published' AND review.moderation_status = 'published'
         )
         SELECT rating, count(*)::int AS count
         FROM published
         WHERE created_at >= ($1::date::timestamp AT TIME ZONE 'UTC')
           AND created_at < (($2::date + interval '1 day')::timestamp AT TIME ZONE 'UTC')
         GROUP BY rating ORDER BY rating`,
        [range.from, range.to],
      ),
      queryClient.query(
        `SELECT COALESCE(NULLIF(company.category, ''), 'Uncategorized') AS category,
                count(*)::int AS count
         FROM public.companies company
         WHERE company.is_sample = false
         GROUP BY COALESCE(NULLIF(company.category, ''), 'Uncategorized')
         ORDER BY count DESC, category
         LIMIT 12`,
      ),
      queryClient.query(
        `WITH published AS (
           SELECT COALESCE(NULLIF(company.category, ''), 'Uncategorized') AS category,
                  review.created_at
           FROM public.reviews review
           JOIN public.companies company ON company.slug = review.company_slug
           WHERE company.is_sample = false AND review.moderation_status = 'published'
           UNION ALL
           SELECT COALESCE(NULLIF(review.category, ''), 'Uncategorized'), review.created_at
           FROM public.business_reviews review
           WHERE review.status = 'published' AND review.moderation_status = 'published'
         )
         SELECT category, count(*)::int AS count
         FROM published
         WHERE created_at >= ($1::date::timestamp AT TIME ZONE 'UTC')
           AND created_at < (($2::date + interval '1 day')::timestamp AT TIME ZONE 'UTC')
         GROUP BY category ORDER BY count DESC, category LIMIT 12`,
        [range.from, range.to],
      ),
      queryClient.query(
        `WITH dates AS (
           SELECT generate_series($1::date, $2::date, interval '1 day')::date AS date
         ), customers AS (
           SELECT (created_at AT TIME ZONE 'UTC')::date AS date, count(*)::int AS total
           FROM public.consumer_user_profiles
           WHERE created_at >= ($1::date::timestamp AT TIME ZONE 'UTC')
             AND created_at < (($2::date + interval '1 day')::timestamp AT TIME ZONE 'UTC')
           GROUP BY (created_at AT TIME ZONE 'UTC')::date
         ), businesses AS (
           SELECT (created_at AT TIME ZONE 'UTC')::date AS date, count(*)::int AS total
           FROM public.business_workspaces
           WHERE status <> 'deleted'
             AND created_at >= ($1::date::timestamp AT TIME ZONE 'UTC')
             AND created_at < (($2::date + interval '1 day')::timestamp AT TIME ZONE 'UTC')
           GROUP BY (created_at AT TIME ZONE 'UTC')::date
         ), reviews AS (
           SELECT (created_at AT TIME ZONE 'UTC')::date AS date, count(*)::int AS total
           FROM (
             SELECT review.created_at
             FROM public.reviews review
             JOIN public.companies company ON company.slug = review.company_slug
             WHERE company.is_sample = false AND review.moderation_status = 'published'
             UNION ALL
             SELECT review.created_at
             FROM public.business_reviews review
             WHERE review.status = 'published' AND review.moderation_status = 'published'
           ) published
           WHERE created_at >= ($1::date::timestamp AT TIME ZONE 'UTC')
             AND created_at < (($2::date + interval '1 day')::timestamp AT TIME ZONE 'UTC')
           GROUP BY (created_at AT TIME ZONE 'UTC')::date
         )
         SELECT dates.date::text AS date,
                COALESCE(customers.total, 0)::int AS customers,
                COALESCE(businesses.total, 0)::int AS businesses,
                COALESCE(reviews.total, 0)::int AS reviews
         FROM dates
         LEFT JOIN customers USING (date)
         LEFT JOIN businesses USING (date)
         LEFT JOIN reviews USING (date)
         ORDER BY dates.date`,
        [range.from, range.to],
      ),
    ]);

    const business = businessTotals.rows[0] as {
      registered: number;
      active: number;
      inactive: number;
      verified: number;
      unverified: number;
    };
    const review = reviewTotals.rows[0] as {
      total: number;
      consumer_total: number;
      business_total: number;
      product_total: number;
      service_total: number;
      verified_total: number;
      active_reviewers: number;
      unique_linked_reviewers: number;
    };
    const support = supportTotals.rows[0] as {
      total: number;
      unresolved: number;
      overdue: number;
    };
    const notifications = notificationTotals.rows[0] as {
      generated: number;
      read: number;
    };
    const customerIssues = customerIssueTotals.rows[0] as {
      total: number;
      unresolved: number;
      resolved: number;
      customer_confirmed: number;
    };
    const reviewResponse = reviewRows.rows[0] as {
      responded_business_reviews: number;
      business_reviews: number;
    };
    const newReviewCount = reviewPeriods.current;
    const notes = [
      "Business registrations count business workspaces; active and verified states use existing workspace and approved-verification records.",
      "Business category counts use non-sample company listing records and are not deduplicated across workspaces.",
      "Consumer totals count registered consumer profiles. Active and repeat contributors include only published consumer reviews linked to an account; historical email addresses are never used to link reviews.",
      "Published review totals sum consumer and business review tables. Cross-source duplicate detection is unavailable, so these are source-record counts, not deduplicated people or experiences.",
      "Customer geographic distribution is unavailable because consumer profiles do not contain a reliable location field.",
      "Traffic, session engagement, retention cohorts, false-positive rates, moderation turnaround, and product-level experience ratings are unavailable from the current source records.",
      "Business response rate covers published business reviews with a published response in the selected period; consumer-review response coverage is unavailable.",
      "Business and product/service category metrics use the current listing and review records; historical industry classifications are not versioned.",
      "Support and notification totals come from the shared in-app platform records. External delivery, website traffic, and push metrics are not included.",
      "Revenue, MRR, ARR, collections, refunds, and churn use the existing Finance module definitions; no alternate estimates are calculated here.",
    ];

    return {
      generatedAt: new Date().toISOString(),
      range: {
        ...range,
        previousFrom: previous.from,
        previousTo: previous.to,
      },
      metrics: {
        customers: {
          registered: metric(await customerTotal),
          newRegistrations: metric(customerPeriods.current, customerPeriods.current),
          activeReviewers: metric(Number(review.active_reviewers), Number(review.active_reviewers), "partial"),
          repeatReviewers: metric(
            Number(review.unique_linked_reviewers) > 0
              ? await count(
                  queryClient,
                  `SELECT count(*)::text AS value FROM (
                     SELECT reviewer_user_id
                     FROM public.reviews review
                     JOIN public.companies company ON company.slug = review.company_slug
                     WHERE review.moderation_status = 'published'
                       AND company.is_sample = false
                       AND review.reviewer_user_id IS NOT NULL
                     GROUP BY reviewer_user_id HAVING count(*) > 1
                   ) repeat_reviewers`,
                )
              : 0,
            Number(review.unique_linked_reviewers),
            "partial",
          ),
        },
        businesses: {
          registered: metric(Number(business.registered)),
          active: metric(Number(business.active)),
          inactive: metric(Number(business.inactive)),
          verified: metric(Number(business.verified)),
          unverified: metric(Number(business.unverified)),
          newRegistrations: metric(businessPeriods.current),
          claims: metric(await claimTotal),
          verifications: metric(await verificationTotal),
        },
        catalogue: {
          products: metric(await productTotal),
          services: metric(await serviceTotal),
        },
        reviews: {
          published: metric(Number(review.total), Number(review.total), "partial"),
          consumerPublished: metric(Number(review.consumer_total)),
          businessPublished: metric(Number(review.business_total)),
          newPublished: metric(newReviewCount, newReviewCount, "partial"),
          productPublished: metric(Number(review.product_total)),
          servicePublished: metric(Number(review.service_total)),
          verifiedPublished: metric(Number(review.verified_total), newReviewCount, "partial"),
          respondedBusinessReviews: metric(
            Number(reviewResponse.responded_business_reviews),
            Number(reviewResponse.business_reviews),
            "partial",
          ),
          businessResponseRatePercent: Number(reviewResponse.business_reviews) === 0
            ? null
            : Number((
                (Number(reviewResponse.responded_business_reviews) /
                  Number(reviewResponse.business_reviews)) * 100
              ).toFixed(1)),
        },
        trustAndSafety: {
          reportedReviews: metric(await reportedTotal),
          openDisputes: metric(await disputeTotal),
          reviewRecordsCreated: metric(await moderationTotal),
          approvedVerifications: metric(
            await countInPeriod(
              queryClient,
              `SELECT count(*)::text AS value FROM public.business_verifications
               WHERE status = 'approved'
                 AND updated_at >= ($1::date::timestamp AT TIME ZONE 'UTC')
                 AND updated_at < (($2::date + interval '1 day')::timestamp AT TIME ZONE 'UTC')`,
              range,
            ),
          ),
          rejectedVerifications: metric(
            await countInPeriod(
              queryClient,
              `SELECT count(*)::text AS value FROM public.business_verifications
               WHERE status = 'rejected'
                 AND updated_at >= ($1::date::timestamp AT TIME ZONE 'UTC')
                 AND updated_at < (($2::date + interval '1 day')::timestamp AT TIME ZONE 'UTC')`,
              range,
            ),
          ),
        },
        operations: {
          supportTickets: metric(Number(support.total)),
          unresolvedSupportTickets: metric(Number(support.unresolved)),
          overdueSupportTickets: metric(Number(support.overdue)),
          customerIssueCases: metric(Number(customerIssues.total)),
          unresolvedCustomerIssueCases: metric(Number(customerIssues.unresolved)),
          resolvedCustomerIssueCases: metric(Number(customerIssues.resolved)),
          customerConfirmedIssues: metric(Number(customerIssues.customer_confirmed)),
          notificationsGenerated: metric(Number(notifications.generated)),
          notificationsRead: metric(Number(notifications.read), Number(notifications.generated)),
        },
      },
      comparisons: {
        customersNew: customerPeriods,
        businessesNew: businessPeriods,
        reviewsNew: reviewPeriods,
      },
      trends: trendRows.rows.map((row) => ({
        date: String(row.date).slice(0, 10),
        customers: Number(row.customers),
        businesses: Number(row.businesses),
        reviews: Number(row.reviews),
      })),
      ratings: ratingRows.rows.map((row) => ({
        rating: Number(row.rating),
        count: Number(row.count),
      })),
      reviewCategories: categoryRows.rows.map((row) => ({
        category: String(row.category),
        count: Number(row.count),
      })),
      businessCategories: businessCategoryRows.rows.map((row) => ({
        category: String(row.category),
        count: Number(row.count),
      })),
      notes,
    };
  } finally {
    if (ownsClient) queryClient.release?.();
  }
}

export function flattenAnalytics(
  data: PlatformAnalytics,
  reportKey: AnalyticsReportKey,
): Array<{ metric: string; value: number | string | null; sampleSize: number | null; coverage: string }> {
  const rows: Array<{ metric: string; value: number | string | null; sampleSize: number | null; coverage: string }> = [];
  const add = (prefix: string, group: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(group)) {
      if (value && typeof value === "object" && "value" in value) {
        const item = value as AnalyticsMetric;
        rows.push({
          metric: `${prefix}.${key}`,
          value: item.value,
          sampleSize: item.sampleSize,
          coverage: item.coverage,
        });
      } else if (typeof value === "number" || value === null) {
        rows.push({ metric: `${prefix}.${key}`, value, sampleSize: null, coverage: value === null ? "unavailable" : "complete" });
      }
    }
  };

  if (reportKey === "platform" || reportKey === "customers") add("customers", data.metrics.customers);
  if (reportKey === "platform" || reportKey === "businesses") {
    add("businesses", data.metrics.businesses);
    add("catalogue", data.metrics.catalogue);
  }
  if (reportKey === "platform" || reportKey === "reviews") add("reviews", data.metrics.reviews);
  if (reportKey === "platform" || reportKey === "trust_safety") add("trustAndSafety", data.metrics.trustAndSafety);
  if (reportKey === "platform" || reportKey === "operations") add("operations", data.metrics.operations);
  for (const [key, comparison] of Object.entries(data.comparisons)) {
    if (reportKey !== "platform" &&
        !((reportKey === "customers" && key === "customersNew") ||
          (reportKey === "businesses" && key === "businessesNew") ||
          (reportKey === "reviews" && key === "reviewsNew"))) continue;
    rows.push({ metric: `${key}.current`, value: comparison.current, sampleSize: comparison.current, coverage: "complete" });
    rows.push({ metric: `${key}.previous`, value: comparison.previous, sampleSize: comparison.previous, coverage: "complete" });
  }
  return rows;
}
