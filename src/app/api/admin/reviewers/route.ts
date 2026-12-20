import { NextRequest, NextResponse } from "next/server";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { getPool } from "@/lib/admin/db";
import { existingTables } from "@/lib/admin/schema";
import { parseCustomerPage } from "@/lib/admin/customer-directory";
import { jsonError } from "@/lib/admin/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "reviewers.read");
    const tables = await existingTables(["reviews", "companies", "business_reviews", "business_workspaces", "platform_admin_reviewer_investigations"]);
    const sources: string[] = [];
    if (tables.has("reviews")) {
      const companyJoin = tables.has("companies")
        ? "LEFT JOIN companies company ON company.slug = review.company_slug"
        : "";
      sources.push(
        `SELECT 'consumer'::text AS source, review.id::text AS review_id,
                review.reviewer_name AS reviewer_name, review.title, review.body,
                review.rating::text AS rating, review.created_at,
                (review.verification_status = 'verified') AS verified,
                COALESCE(company.name, review.company_slug, 'Consumer review') AS context
         FROM reviews review ${companyJoin}`,
      );
    }
    if (tables.has("business_reviews") && tables.has("business_workspaces")) {
      sources.push(
        `SELECT 'business'::text AS source, review.id::text AS review_id,
                review.customer_name AS reviewer_name, review.title, review.body,
                review.rating::text AS rating, review.created_at,
                review.is_verified AS verified, workspace.name AS context
         FROM business_reviews review
         JOIN business_workspaces workspace ON workspace.id = review.workspace_id
         WHERE review.status <> 'hidden'`,
      );
    }
    if (!sources.length) {
      return NextResponse.json({
        reviewers: [],
        investigations: [],
        pagination: { page: 1, pageSize: 25, total: 0, pageCount: 0 },
        sourceNote: "No persisted review sources are available.",
      }, { headers: { "Cache-Control": "no-store" } });
    }

    const params = request.nextUrl.searchParams;
    const query = params.get("q")?.trim().slice(0, 100) ?? "";
    const page = parseCustomerPage(params.get("page"), 1);
    const pageSize = Math.min(100, parseCustomerPage(params.get("pageSize"), 25));
    const values: unknown[] = [];
    const filter = query ? (() => {
      values.push(`%${query}%`);
      return `AND reviewer_name ILIKE $${values.length}`;
    })() : "";
    const union = sources.join("\nUNION ALL\n");
    const cte = `WITH raw_reviews AS (
        ${union}
      ), named_reviews AS (
        SELECT *, lower(btrim(reviewer_name)) AS normalized_name,
               md5(lower(regexp_replace(btrim(coalesce(title, '') || ' ' || coalesce(body, '')), '\\s+', ' ', 'g'))) AS content_fingerprint
        FROM raw_reviews
        WHERE NULLIF(btrim(reviewer_name), '') IS NOT NULL
          AND lower(btrim(reviewer_name)) NOT LIKE 'anonymous%'
      ), scored_reviews AS (
        SELECT *,
          count(*) OVER (PARTITION BY content_fingerprint) AS duplicate_content_count,
          count(*) FILTER (WHERE created_at >= now() - interval '24 hours')
            OVER (PARTITION BY normalized_name) AS last_24_hour_review_count
        FROM named_reviews
      )`;
    const investigationJoin = tables.has("platform_admin_reviewer_investigations")
      ? `LEFT JOIN platform_admin_reviewer_investigations investigation
           ON investigation.review_source = scored_reviews.source
          AND investigation.review_id = scored_reviews.review_id`
      : "LEFT JOIN LATERAL (SELECT NULL::text AS id, NULL::text AS status) investigation ON true";
    const investigationCount = tables.has("platform_admin_reviewer_investigations")
      ? `(SELECT count(*)::text FROM platform_admin_reviewer_investigations investigation
           WHERE investigation.status IN ('open', 'under_review')
             AND EXISTS (SELECT 1 FROM scored_reviews related
               WHERE related.normalized_name = scored_reviews.normalized_name
                 AND related.source = investigation.review_source
                 AND related.review_id = investigation.review_id))`
      : "0::text";
    const pool = getPool();
    const [count, rows, flaggedReviews, investigations] = await Promise.all([
      pool.query<{ total: string }>(
        `${cte} SELECT count(*)::text AS total FROM (
           SELECT normalized_name FROM scored_reviews WHERE true ${filter} GROUP BY normalized_name
         ) reviewers`,
        values,
      ),
      pool.query<{
        reviewer_name: string; review_count: string; verified_count: string;
        last_active: Date; duplicate_count: string; recent_count: string; investigation_count: string;
      }>(
        `${cte}
         SELECT min(reviewer_name) AS reviewer_name, count(*)::text AS review_count,
                count(*) FILTER (WHERE verified)::text AS verified_count,
                max(created_at) AS last_active,
                count(*) FILTER (WHERE duplicate_content_count > 1)::text AS duplicate_count,
                max(last_24_hour_review_count)::text AS recent_count,
                ${investigationCount} AS investigation_count
         FROM scored_reviews WHERE true ${filter}
         GROUP BY normalized_name
         ORDER BY count(*) DESC, max(created_at) DESC, min(reviewer_name)
         LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
        [...values, pageSize, (page - 1) * pageSize],
      ),
      pool.query(
        `${cte}
         SELECT scored_reviews.source, scored_reviews.review_id, scored_reviews.reviewer_name,
                scored_reviews.title, scored_reviews.rating, scored_reviews.created_at,
                scored_reviews.context, scored_reviews.duplicate_content_count,
                scored_reviews.last_24_hour_review_count,
                investigation.id::text AS investigation_id, investigation.status AS investigation_status
         FROM scored_reviews ${investigationJoin}
         WHERE (scored_reviews.duplicate_content_count > 1
                OR scored_reviews.last_24_hour_review_count > 5)
           ${filter}
         ORDER BY scored_reviews.created_at DESC LIMIT 100`,
        values,
      ),
      tables.has("platform_admin_reviewer_investigations")
        ? pool.query(
          `SELECT id::text, review_source, review_id, status, indicator, evidence,
                  resolution, created_by, updated_by, created_at, updated_at
           FROM platform_admin_reviewer_investigations
           WHERE status IN ('open', 'under_review')
           ORDER BY created_at DESC LIMIT 100`,
        )
        : Promise.resolve({ rows: [] }),
    ]);

    await recordAdminAction(admin, "reviewer.directory.read", "reviewer_directory", {
      page,
      resultCount: rows.rowCount ?? 0,
    });
    const total = Number(count.rows[0]?.total ?? 0);
    return NextResponse.json({
      reviewers: rows.rows.map((row) => ({
        displayName: row.reviewer_name,
        reviewCount: Number(row.review_count),
        verifiedReviewCount: Number(row.verified_count),
        lastActive: row.last_active.toISOString(),
        duplicateContentCount: Number(row.duplicate_count),
        recentReviewCount: Number(row.recent_count),
        openInvestigationCount: Number(row.investigation_count || 0),
        indicators: [
          ...(Number(row.duplicate_count) > 0 ? ["duplicate_content"] : []),
          ...(Number(row.recent_count) > 5 ? ["high_frequency"] : []),
        ],
      })),
      flaggedReviews: flaggedReviews.rows.map((row) => ({
        source: row.source,
        reviewId: row.review_id,
        reviewerName: row.reviewer_name,
        title: row.title || "(untitled review)",
        rating: row.rating,
        createdAt: row.created_at.toISOString(),
        context: row.context,
        duplicateContentCount: Number(row.duplicate_content_count),
        last24HourReviewCount: Number(row.last_24_hour_review_count),
        investigationId: row.investigation_id,
        investigationStatus: row.investigation_status,
      })),
      investigations: investigations.rows,
      pagination: { page, pageSize, total, pageCount: Math.ceil(total / pageSize) },
      sourceNote: "Display names are not verified account identities. Indicators are transparent review-only rules and require human investigation; they never trigger account restrictions.",
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return jsonError(error, "Unable to load reviewer activity.");
  }
}
