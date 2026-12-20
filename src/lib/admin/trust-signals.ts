import type { Pool } from "pg";

type TrustQueryable = Pick<Pool, "query">;

export interface TrustRule {
  rule_key: string;
  title: string;
  description: string;
  enabled: boolean;
  severity: "low" | "medium" | "high";
  thresholds: Record<string, number>;
  data_source: string;
  unavailable_reason: string | null;
  manual_review_required: true;
  version: number;
}

export interface TrustSignal {
  fingerprint: string;
  ruleKey: string;
  title: string;
  severity: TrustRule["severity"];
  subjectType: "review" | "business" | "customer";
  subjectKey: string;
  source: "consumer" | "business" | null;
  reviewId: string | null;
  businessName: string | null;
  reason: string;
  supportingCount: number;
  createdAt: string;
  reviewStatus: "unreviewed" | "investigating" | "false_positive" | "resolved";
  reviewReason: string | null;
}

const REVIEW_CTE = `
  WITH all_reviews AS (
    SELECT 'consumer'::text AS source, review.id::text AS review_id,
           CASE WHEN company.workspace_id IS NOT NULL
             THEN 'workspace:' || company.workspace_id::text
             ELSE 'company:' || review.company_slug END AS business_key,
           COALESCE(company.name, review.company_slug) AS business_name,
           review.reviewer_name AS reviewer_name, review.rating::numeric AS rating,
           review.title, review.body, review.created_at,
           NULL::bigint AS customer_id, NULL::bigint AS order_id,
           NULL::bigint AS campaign_id, NULL::bigint AS invitation_id
    FROM public.reviews review
    LEFT JOIN public.companies company ON company.slug = review.company_slug
    WHERE review.moderation_status = 'published'
      AND review.created_at >= now() - interval '90 days'
    UNION ALL
    SELECT 'business'::text, review.id::text, 'workspace:' || review.workspace_id::text,
           workspace.name, review.customer_name, review.rating::numeric,
           review.title, review.body, review.created_at,
           review.customer_id, review.order_id, review.campaign_id, review.invitation_id
    FROM public.business_reviews review
    JOIN public.business_workspaces workspace ON workspace.id = review.workspace_id
    WHERE review.status = 'published' AND review.moderation_status = 'published'
      AND review.created_at >= now() - interval '90 days'
  ),
  normalized_reviews AS (
    SELECT *, lower(regexp_replace(btrim(coalesce(title, '') || ' ' || coalesce(body, '')),
           '\\s+', ' ', 'g')) AS normalized_content,
           lower(btrim(coalesce(reviewer_name, ''))) AS normalized_reviewer
    FROM all_reviews
  )
`;

function threshold(rule: TrustRule, key: string, fallback: number, min: number, max: number): number {
  const value = rule.thresholds[key];
  const allowsDecimal = key === "minimum_delta" || key === "minimum_conversion_rate";
  return typeof value === "number" && Number.isFinite(value) &&
    (allowsDecimal || Number.isInteger(value)) && value >= min && value <= max
    ? value
    : fallback;
}

type SignalRow = {
  signal_fingerprint: string;
  subject_type: TrustSignal["subjectType"];
  subject_key: string;
  source: TrustSignal["source"];
  review_id: string | null;
  business_name: string | null;
  reason: string;
  supporting_count: string | number;
  created_at: Date;
};

async function querySignals(
  pool: TrustQueryable,
  rule: TrustRule,
): Promise<SignalRow[]> {
  const t = (key: string, fallback: number, min = 1, max = 365): number =>
    threshold(rule, key, fallback, min, max);
  let sql: string;
  let values: unknown[] = [];

  switch (rule.rule_key) {
    case "duplicate_content":
      sql = `${REVIEW_CTE}
        SELECT md5('duplicate_content:' || md5(normalized_content)) AS signal_fingerprint,
               'review'::text AS subject_type,
               (array_agg('review:' || source || ':' || review_id ORDER BY created_at DESC))[1] AS subject_key,
               (array_agg(source ORDER BY created_at DESC))[1] AS source,
               (array_agg(review_id ORDER BY created_at DESC))[1] AS review_id,
               NULL::text AS business_name,
               'The same normalized title/body fingerprint appears in ' || count(*)::text ||
                 ' published reviews from the last 90 days; inspect the source records manually.' AS reason,
               count(*)::int AS supporting_count, max(created_at) AS created_at
        FROM normalized_reviews
        WHERE normalized_content <> ''
        GROUP BY md5(normalized_content)
        HAVING count(*) >= $1
        ORDER BY max(created_at) DESC LIMIT 100`;
      values = [t("minimum_count", 2, 2, 100)];
      break;
    case "high_frequency":
      sql = `${REVIEW_CTE}
        SELECT md5('high_frequency:' || md5(normalized_reviewer) || ':' ||
                   to_char(date_trunc('day', max(created_at)), 'YYYY-MM-DD')) AS signal_fingerprint,
               'review'::text AS subject_type,
               (array_agg('review:' || source || ':' || review_id ORDER BY created_at DESC))[1] AS subject_key,
               (array_agg(source ORDER BY created_at DESC))[1] AS source,
               (array_agg(review_id ORDER BY created_at DESC))[1] AS review_id,
               NULL::text AS business_name,
               'The same unverified display name is attached to ' || count(*)::text ||
                 ' published reviews in the configured time window; names do not establish account identity.' AS reason,
               count(*)::int AS supporting_count, max(created_at) AS created_at
        FROM normalized_reviews
        WHERE normalized_reviewer <> ''
          AND created_at >= now() - ($1::int * interval '1 hour')
        GROUP BY normalized_reviewer
        HAVING count(*) >= $2
        ORDER BY max(created_at) DESC LIMIT 100`;
      values = [t("window_hours", 24, 1, 168), t("minimum_count", 6, 2, 100)];
      break;
    case "rating_shift":
      sql = `${REVIEW_CTE}
        SELECT md5('rating_shift:' || business_key || ':' ||
                   to_char(date_trunc('day', now()), 'YYYY-MM-DD')) AS signal_fingerprint,
               'business'::text AS subject_type, business_key AS subject_key,
               NULL::text AS source, NULL::text AS review_id,
               business_name,
               'Recent average rating differs from the preceding baseline by ' ||
                 round(abs(recent_average - baseline_average)::numeric, 2)::text ||
                 ' points across ' || recent_count::text || ' recent reviews; rating movement is not proof of manipulation.' AS reason,
               recent_count::int AS supporting_count, created_at
        FROM (
          SELECT business_key, max(business_name) AS business_name,
                 avg(rating) FILTER (WHERE created_at >= now() - ($1::int * interval '1 day')) AS recent_average,
                 avg(rating) FILTER (WHERE created_at < now() - ($1::int * interval '1 day')) AS baseline_average,
                 count(*) FILTER (WHERE created_at >= now() - ($1::int * interval '1 day')) AS recent_count,
                 count(*) FILTER (WHERE created_at < now() - ($1::int * interval '1 day')) AS baseline_count,
                 max(created_at) AS created_at
          FROM normalized_reviews
          GROUP BY business_key
        ) rating_windows
        WHERE recent_count >= $2 AND baseline_count >= $3
          AND abs(recent_average - baseline_average) >= $4
        ORDER BY created_at DESC LIMIT 100`;
      values = [
        t("window_days", 3, 1, 30),
        t("minimum_recent_count", 5, 2, 500),
        t("minimum_baseline_count", 5, 2, 500),
        threshold(rule, "minimum_delta", 1.5, 0.5, 4),
      ];
      break;
    case "coordinated_activity":
      sql = `${REVIEW_CTE}
        SELECT md5('coordinated_activity:' || business_key || ':' ||
                   floor(extract(epoch FROM created_at) / ($1::int * 60))::text) AS signal_fingerprint,
               'business'::text AS subject_type, business_key AS subject_key,
               NULL::text AS source, NULL::text AS review_id,
               max(business_name) AS business_name,
               count(*)::text || ' reviews from ' || count(DISTINCT normalized_reviewer)::text ||
                 ' distinct display names landed in one ' || $1::text ||
                 '-minute window; display names are not verified identities.' AS reason,
               count(*)::int AS supporting_count, max(created_at) AS created_at
        FROM normalized_reviews
        WHERE normalized_reviewer <> ''
        GROUP BY business_key, floor(extract(epoch FROM created_at) / ($1::int * 60))
        HAVING count(*) >= $2 AND count(DISTINCT normalized_reviewer) >= $3
        ORDER BY max(created_at) DESC LIMIT 100`;
      values = [
        t("window_minutes", 60, 5, 1440),
        t("minimum_reviews", 5, 3, 100),
        t("minimum_reviewers", 4, 2, 100),
      ];
      break;
    case "purchase_reuse":
      sql = `SELECT md5('purchase_reuse:' || verification.workspace_id::text || ':' ||
                         verification.order_id::text) AS signal_fingerprint,
                    'review'::text AS subject_type,
                    'review:business:' || (array_agg(verification.business_review_id::text
                       ORDER BY verification.updated_at DESC))[1] AS subject_key,
                    'business'::text AS source,
                    (array_agg(verification.business_review_id::text
                       ORDER BY verification.updated_at DESC))[1] AS review_id,
                    workspace.name AS business_name,
                    'One order reference is linked to ' || count(DISTINCT verification.business_review_id)::text ||
                      ' verified business reviews; no private evidence files were opened.' AS reason,
                    count(DISTINCT verification.business_review_id)::int AS supporting_count,
                    max(verification.updated_at) AS created_at
             FROM public.purchase_verifications verification
             JOIN public.business_workspaces workspace ON workspace.id = verification.workspace_id
             WHERE verification.status = 'verified' AND verification.order_id IS NOT NULL
             GROUP BY verification.workspace_id, verification.order_id, workspace.name
             HAVING count(DISTINCT verification.business_review_id) >= $1
             ORDER BY max(verification.updated_at) DESC LIMIT 100`;
      values = [t("minimum_reviews", 2, 2, 100)];
      break;
    case "business_relationship":
      sql = `SELECT md5('business_relationship:' || review.workspace_id::text || ':' ||
                         review.customer_id::text || ':' ||
                         to_char(date_trunc('day', max(review.created_at)), 'YYYY-MM-DD')) AS signal_fingerprint,
                    'customer'::text AS subject_type,
                    'workspace:' || review.workspace_id::text || ':customer:' || review.customer_id::text AS subject_key,
                    'business'::text AS source,
                    (array_agg(review.id::text ORDER BY review.created_at DESC))[1] AS review_id,
                    workspace.name AS business_name,
                    'A linked customer account submitted ' || count(*)::text ||
                      ' published reviews for one business in the configured window; this may be legitimate.' AS reason,
                    count(*)::int AS supporting_count, max(review.created_at) AS created_at
             FROM public.business_reviews review
             JOIN public.business_workspaces workspace ON workspace.id = review.workspace_id
             WHERE review.customer_id IS NOT NULL
               AND review.status = 'published' AND review.moderation_status = 'published'
               AND review.created_at >= now() - ($1::int * interval '1 day')
             GROUP BY review.workspace_id, review.customer_id, workspace.name
             HAVING count(*) >= $2
             ORDER BY max(review.created_at) DESC LIMIT 100`;
      values = [t("window_days", 30, 1, 180), t("minimum_reviews", 3, 2, 100)];
      break;
    case "invitation_pattern":
      sql = `WITH campaign_invites AS (
               SELECT invitation.workspace_id, invitation.campaign_id,
                      count(*) FILTER (WHERE invitation.status IN
                        ('sent', 'delivered', 'opened', 'completed')) AS invitations
               FROM public.review_invitations invitation
               WHERE invitation.campaign_id IS NOT NULL
               GROUP BY invitation.workspace_id, invitation.campaign_id
             ), campaign_reviews AS (
               SELECT review.workspace_id, review.campaign_id,
                      count(*) AS review_count,
                      count(DISTINCT invitation.id) AS converted_invitations,
                      max(review.created_at) AS latest_review
               FROM public.business_reviews review
               LEFT JOIN public.review_invitations invitation
                 ON invitation.id = review.invitation_id
                AND invitation.workspace_id = review.workspace_id
                AND invitation.campaign_id = review.campaign_id
               WHERE review.campaign_id IS NOT NULL
                 AND review.status = 'published' AND review.moderation_status = 'published'
                 AND review.created_at >= now() - interval '90 days'
               GROUP BY review.workspace_id, review.campaign_id
             )
             SELECT md5('invitation_pattern:' || invites.workspace_id::text || ':' ||
                        invites.campaign_id::text) AS signal_fingerprint,
                    'business'::text AS subject_type, 'workspace:' || invites.workspace_id::text AS subject_key,
                    NULL::text AS source, NULL::text AS review_id,
                    workspace.name AS business_name,
                    round((campaign_reviews.converted_invitations::numeric /
                           NULLIF(invites.invitations, 0)), 2)::text ||
                      ' of recorded invitations resulted in linked reviews; unusual conversion requires context and does not establish gating.' AS reason,
                    campaign_reviews.review_count::int AS supporting_count,
                    campaign_reviews.latest_review AS created_at
             FROM campaign_invites invites
             JOIN campaign_reviews ON campaign_reviews.workspace_id = invites.workspace_id
               AND campaign_reviews.campaign_id = invites.campaign_id
             JOIN public.business_workspaces workspace ON workspace.id = invites.workspace_id
             WHERE invites.invitations >= $1
               AND campaign_reviews.review_count >= $2
               AND campaign_reviews.converted_invitations::numeric /
                     NULLIF(invites.invitations, 0) >= $3
             ORDER BY campaign_reviews.latest_review DESC LIMIT 100`;
      values = [
        t("minimum_invitations", 10, 5, 10000),
        t("minimum_reviews", 6, 3, 1000),
        threshold(rule, "minimum_conversion_rate", 0.6, 0.1, 1),
      ];
      break;
    case "incentivized_campaign":
      sql = `SELECT md5('incentivized_campaign:' || review.workspace_id::text || ':' ||
                         review.campaign_id::text) AS signal_fingerprint,
                    'business'::text AS subject_type, 'workspace:' || review.workspace_id::text AS subject_key,
                    NULL::text AS source, NULL::text AS review_id,
                    workspace.name AS business_name,
                    'A review-linked campaign contains an incentive-related setting key; values and private campaign content are not returned.' AS reason,
                    count(*)::int AS supporting_count, max(review.created_at) AS created_at
             FROM public.business_reviews review
             JOIN public.business_workspaces workspace ON workspace.id = review.workspace_id
             JOIN public.review_campaigns campaign
               ON campaign.id = review.campaign_id AND campaign.workspace_id = review.workspace_id
             WHERE review.campaign_id IS NOT NULL
               AND review.status = 'published' AND review.moderation_status = 'published'
               AND review.created_at >= now() - interval '90 days'
               AND campaign.settings ?| ARRAY[
                 'incentive', 'reward', 'discount', 'coupon', 'compensation', 'gift', 'free_product'
               ]
             GROUP BY review.workspace_id, review.campaign_id, workspace.name
             HAVING count(*) >= $1
             ORDER BY max(review.created_at) DESC LIMIT 100`;
      values = [t("minimum_reviews", 1, 1, 1000)];
      break;
    case "repeated_policy_violations":
      sql = `SELECT md5('repeated_policy_violations:' || review.workspace_id::text || ':' ||
                         max(decision.id)::text) AS signal_fingerprint,
                    'business'::text AS subject_type, 'workspace:' || review.workspace_id::text AS subject_key,
                    NULL::text AS source, NULL::text AS review_id,
                    workspace.name AS business_name,
                    count(*)::text || ' upheld review restrictions/removals were recorded in the configured period; no account restriction is applied by this rule.' AS reason,
                    count(*)::int AS supporting_count, max(decision.created_at) AS created_at
             FROM public.platform_admin_moderation_decisions decision
             JOIN public.platform_admin_moderation_cases moderation_case
               ON moderation_case.id = decision.case_id
              AND moderation_case.review_source = decision.review_source
              AND moderation_case.target_type = decision.target_type
              AND moderation_case.target_id = decision.target_id
             JOIN public.business_reviews review
               ON decision.review_source = 'business'
              AND decision.target_type = 'review'
              AND review.id::text = decision.target_id
             JOIN public.business_workspaces workspace ON workspace.id = review.workspace_id
             WHERE decision.action IN ('restrict', 'remove')
               AND decision.new_status IN ('restricted', 'removed')
               AND decision.created_at >= now() - ($1::int * interval '1 day')
             GROUP BY review.workspace_id, workspace.name
             HAVING count(*) >= $2
             ORDER BY max(decision.created_at) DESC LIMIT 100`;
      values = [t("window_days", 90, 1, 365), t("minimum_actions", 3, 2, 100)];
      break;
    default:
      return [];
  }

  const result = await pool.query<SignalRow>(sql, values);
  return result.rows;
}

export async function getTrustSignals(
  pool: Pick<Pool, "query">,
  rules: TrustRule[],
): Promise<TrustSignal[]> {
  const enabledRules = rules.filter((rule) => rule.enabled);
  const rows: { rule: TrustRule; row: SignalRow }[] = [];
  for (const rule of enabledRules) {
    const matches = await querySignals(pool, rule);
    rows.push(...matches.map((row) => ({ rule, row })));
  }
  if (!rows.length) return [];

  const reviews = await pool.query<{
    signal_fingerprint: string;
    status: TrustSignal["reviewStatus"];
    review_reason: string | null;
  }>(
    `SELECT signal_fingerprint, status, review_reason
     FROM public.platform_admin_trust_signal_reviews
     WHERE signal_fingerprint = ANY($1::text[])`,
    [rows.map(({ row }) => row.signal_fingerprint)],
  );
  const reviewByFingerprint = new Map(reviews.rows.map((review) => [review.signal_fingerprint, review]));
  return rows
    .map(({ rule, row }) => {
      const disposition = reviewByFingerprint.get(row.signal_fingerprint);
      return {
        fingerprint: row.signal_fingerprint,
        ruleKey: rule.rule_key,
        title: rule.title,
        severity: rule.severity,
        subjectType: row.subject_type,
        subjectKey: row.subject_key,
        source: row.source,
        reviewId: row.review_id,
        businessName: row.business_name,
        reason: row.reason,
        supportingCount: Number(row.supporting_count),
        createdAt: row.created_at.toISOString(),
        reviewStatus: disposition?.status ?? "unreviewed",
        reviewReason: disposition?.review_reason ?? null,
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 250);
}
