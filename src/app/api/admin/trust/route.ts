import { NextRequest, NextResponse } from "next/server";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { getPool } from "@/lib/admin/db";
import { jsonError } from "@/lib/admin/http";
import { hasAdminPermission } from "@/lib/admin/permissions";
import { getTrustSignals, type TrustRule } from "@/lib/admin/trust-signals";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "trust.read");
    const pool = getPool();
    const ruleResult = await pool.query<TrustRule>(
      `SELECT rule_key, title, description, enabled, severity, thresholds,
              data_source, unavailable_reason, manual_review_required, version
       FROM public.platform_admin_trust_rules
       ORDER BY title`,
    );
    const rules = ruleResult.rows;
    const [signals, reviews, investigations, safetyCases, reports, verifications,
      purchaseVerifications, decisions, appeals, weeklyReports, activity] = await Promise.all([
      getTrustSignals(pool, rules),
      pool.query(
        `SELECT
           (SELECT count(*) FROM public.reviews WHERE moderation_status = 'published') +
           (SELECT count(*) FROM public.business_reviews
             WHERE status = 'published' AND moderation_status = 'published') AS published_reviews,
           (SELECT count(*) FROM public.reviews
             WHERE moderation_status = 'published' AND verification_status = 'verified') +
           (SELECT count(*) FROM public.business_reviews
             WHERE status = 'published' AND moderation_status = 'published' AND is_verified) AS verified_reviews,
           (SELECT count(*) FROM public.reviews
             WHERE created_at >= now() - interval '30 days') +
           (SELECT count(*) FROM public.business_reviews
             WHERE created_at >= now() - interval '30 days') AS recent_reviews`,
      ),
      pool.query(
        `SELECT
           (SELECT count(*) FROM public.platform_admin_reviewer_investigations
             WHERE status IN ('open', 'under_review', 'awaiting_information', 'escalated')) +
           (SELECT count(*) FROM public.platform_admin_trust_investigations
             WHERE status IN ('open', 'investigating', 'awaiting_information', 'escalated')) AS active,
           (SELECT count(*) FROM public.platform_admin_reviewer_investigations
             WHERE status = 'escalated') +
           (SELECT count(*) FROM public.platform_admin_trust_investigations
             WHERE status = 'escalated') AS escalated,
           (SELECT count(*) FROM public.platform_admin_trust_signal_reviews
             WHERE status = 'false_positive') AS false_positives`,
      ),
      pool.query(
        `SELECT count(*) AS active
         FROM public.platform_admin_moderation_cases
         WHERE status IN ('pending', 'under_review', 'escalated')`,
      ),
      pool.query(
        `SELECT count(*) FILTER (WHERE report.status IN ('submitted', 'under_review', 'escalated')) AS open,
                count(DISTINCT business_review.workspace_id) FILTER (
                  WHERE report.status IN ('submitted', 'under_review', 'escalated')
                ) AS businesses_with_reported_reviews
         FROM public.platform_admin_review_reports report
         LEFT JOIN public.business_reviews business_review
           ON report.review_source = 'business'
          AND report.target_type = 'review'
          AND business_review.id::text = report.target_id`,
      ),
      pool.query(
        `SELECT status, count(*)::int AS total,
                count(*) FILTER (WHERE expires_at IS NOT NULL AND expires_at <= now())::int AS expired
         FROM public.business_verifications
         GROUP BY status ORDER BY status`,
      ),
      pool.query(
        `SELECT status, count(*)::int AS total
         FROM public.purchase_verifications
         GROUP BY status ORDER BY status`,
      ),
      pool.query(
        `SELECT action, count(*)::int AS total,
                count(*) FILTER (WHERE created_at >= now() - interval '30 days')::int AS last_30_days
         FROM public.platform_admin_moderation_decisions
         GROUP BY action ORDER BY action`,
      ),
      pool.query(
        `SELECT 'review'::text AS appeal_type, appeal_status AS status, count(*)::int AS total
         FROM public.review_disputes WHERE appeal_status IS NOT NULL GROUP BY appeal_status
         UNION ALL
         SELECT 'business_verification', status, count(*)::int
         FROM public.business_verification_appeals GROUP BY status
         UNION ALL
         SELECT 'business_account', status, count(*)::int
         FROM public.business_account_appeals GROUP BY status`,
      ),
      pool.query(
        `SELECT date_trunc('week', created_at)::date AS week,
                count(*)::int AS reports
         FROM public.platform_admin_review_reports
         WHERE created_at >= now() - interval '12 weeks'
         GROUP BY date_trunc('week', created_at)
         ORDER BY week`,
      ),
      pool.query(
        `SELECT event_type AS action, actor_user_id, created_at
         FROM public.platform_admin_trust_investigation_events
         ORDER BY created_at DESC LIMIT 10`,
      ),
    ]);

    await recordAdminAction(admin, "trust.dashboard.read", "trust_dashboard", {
      signals: signals.length,
      activeInvestigations: Number(investigations.rows[0]?.active ?? 0),
    });

    const canReadSensitive = hasAdminPermission(admin.role, "trust.sensitive.read");
    const canReadVerification = hasAdminPermission(admin.role, "trust.verification.read");
    const canReadTransparency = hasAdminPermission(admin.role, "trust.transparency.read");
    const canManageRules = hasAdminPermission(admin.role, "trust.rules.manage");
    const visibleRules = canManageRules
      ? rules
      : rules.map((rule) => ({ ...rule, thresholds: {} }));
    const totalReviews = Number(reviews.rows[0]?.published_reviews ?? 0);
    const verifiedReviews = Number(reviews.rows[0]?.verified_reviews ?? 0);
    const openModerationCases = Number(safetyCases.rows[0]?.active ?? 0);
    const activeInvestigations = Number(investigations.rows[0]?.active ?? 0);
    return NextResponse.json({
      metrics: {
        publishedReviews: totalReviews,
        verifiedReviews,
        recentReviews: Number(reviews.rows[0]?.recent_reviews ?? 0),
        suspiciousSignals: signals.filter((signal) => signal.reviewStatus === "unreviewed").length,
        activeInvestigations,
        escalatedInvestigations: Number(investigations.rows[0]?.escalated ?? 0),
        falsePositiveDismissals: Number(investigations.rows[0]?.false_positives ?? 0),
        openModerationCases,
        unresolvedSafetyCases: activeInvestigations + openModerationCases,
        openReports: Number(reports.rows[0]?.open ?? 0),
        businessesWithReportedReviews: Number(reports.rows[0]?.businesses_with_reported_reviews ?? 0),
      },
      verification: canReadVerification ? {
        business: verifications.rows,
        purchase: purchaseVerifications.rows,
        evidenceStorageReady: process.env.VERITY_EVIDENCE_STORAGE_READY === "true",
        evidenceApprovalsEnabled: false,
        note: "Evidence-dependent decisions remain disabled until private storage, scanning and retention pass the deployment health check.",
      } : null,
      transparency: canReadTransparency ? {
        publishedReviews: totalReviews,
        verifiedReviews,
        verifiedShare: totalReviews === 0 ? null : Number((verifiedReviews / totalReviews).toFixed(4)),
        moderationDecisions: decisions.rows,
        appeals: appeals.rows,
        latestWeeklyReports: weeklyReports.rows,
        reportPublication: "Draft snapshots only; this endpoint does not publish public reports.",
      } : null,
      rules: visibleRules,
      signals: canReadSensitive ? signals : [],
      trends: { weeklyReports: weeklyReports.rows },
      recentActivity: activity.rows.map((row) => ({
        ...row,
        actor_user_id: canReadSensitive ? row.actor_user_id : null,
      })),
      capabilities: {
        manageInvestigations: hasAdminPermission(admin.role, "trust.investigations.manage"),
        manageRules: hasAdminPermission(admin.role, "trust.rules.manage"),
        readTransparency: hasAdminPermission(admin.role, "trust.transparency.read"),
        manageTransparency: hasAdminPermission(admin.role, "trust.transparency.manage"),
        readVerification: hasAdminPermission(admin.role, "trust.verification.read"),
        sensitive: canReadSensitive,
      },
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return jsonError(error, "Unable to load trust and safety data.");
  }
}
