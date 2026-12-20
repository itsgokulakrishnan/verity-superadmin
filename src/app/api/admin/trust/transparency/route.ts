import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { getPool } from "@/lib/admin/db";
import { jsonError } from "@/lib/admin/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function buildSnapshot() {
  const pool = getPool();
  const [reviews, decisions, appeals, verifications] = await Promise.all([
    pool.query(
      `SELECT
         (SELECT count(*)::int FROM public.reviews WHERE moderation_status = 'published') +
         (SELECT count(*)::int FROM public.business_reviews
           WHERE status = 'published' AND moderation_status = 'published') AS published_reviews,
         (SELECT count(*)::int FROM public.reviews
           WHERE moderation_status = 'published' AND verification_status = 'verified') +
         (SELECT count(*)::int FROM public.business_reviews
           WHERE status = 'published' AND moderation_status = 'published' AND is_verified) AS verified_reviews`,
    ),
    pool.query(
      `SELECT action, count(*)::int AS total
       FROM public.platform_admin_moderation_decisions
       WHERE created_at >= now() - interval '90 days'
       GROUP BY action ORDER BY action`,
    ),
    pool.query(
      `SELECT appeal_type, status, count(*)::int AS total
       FROM (
         SELECT 'review'::text AS appeal_type, appeal_status AS status
         FROM public.review_disputes WHERE appeal_status IS NOT NULL AND updated_at >= now() - interval '90 days'
         UNION ALL
         SELECT 'business_verification', status
         FROM public.business_verification_appeals WHERE updated_at >= now() - interval '90 days'
         UNION ALL
         SELECT 'business_account', status
         FROM public.business_account_appeals WHERE updated_at >= now() - interval '90 days'
       ) recent_appeals
       GROUP BY appeal_type, status ORDER BY appeal_type, status`,
    ),
    pool.query(
      `SELECT status, count(*)::int AS total
       FROM public.business_verifications
       WHERE created_at >= now() - interval '90 days'
       GROUP BY status ORDER BY status`,
    ),
  ]);
  return {
    periodDays: 90,
    publishedReviews: Number(reviews.rows[0]?.published_reviews ?? 0),
    verifiedReviews: Number(reviews.rows[0]?.verified_reviews ?? 0),
    moderationOutcomes: decisions.rows,
    appealOutcomes: appeals.rows,
    businessVerificationOutcomes: verifications.rows,
    evidenceDependentDecisions: "Not included; evidence storage, scanning and retention are not configured.",
    published: false,
  };
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "trust.transparency.read");
    const reports = await getPool().query(
      `SELECT id::text, period_start, period_end, metrics, status, generated_by, created_at
       FROM public.platform_admin_trust_transparency_reports
       ORDER BY created_at DESC LIMIT 50`,
    );
    const snapshot = await buildSnapshot();
    await recordAdminAction(admin, "trust.transparency.read", "trust_transparency");
    return NextResponse.json({ reports: reports.rows, currentSnapshot: snapshot }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return jsonError(error, "Unable to load trust transparency data.");
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const admin = await requireAdminPermission(request, "trust.transparency.manage");
    const snapshot = await buildSnapshot();
    client = await getPool().connect();
    await client.query("BEGIN");
    const saved = await client.query(
      `INSERT INTO public.platform_admin_trust_transparency_reports
         (period_start, period_end, metrics, generated_by, status)
       VALUES ((current_date - 89), current_date, $1::jsonb, $2, 'draft')
       RETURNING id::text, period_start, period_end, metrics, status, created_at`,
      [JSON.stringify(snapshot), admin.id],
    );
    await recordAdminAction(admin, "trust.transparency.draft_created", "trust_transparency_report", {
      reportId: saved.rows[0].id,
      periodDays: 90,
    }, client);
    await client.query("COMMIT");
    return NextResponse.json({ report: saved.rows[0] }, {
      status: 201,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (client) await client.query("ROLLBACK");
    return jsonError(error, "Unable to prepare a transparency report draft.");
  } finally {
    client?.release();
  }
}
