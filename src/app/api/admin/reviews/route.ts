import { NextRequest, NextResponse } from "next/server";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { csvCell, validCalendarDate } from "@/lib/admin/business-domain";
import { getPool } from "@/lib/admin/db";
import { existingTables } from "@/lib/admin/schema";
import { parseCustomerPage } from "@/lib/admin/customer-directory";
import { jsonError } from "@/lib/admin/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SORT_COLUMNS: Record<string, string> = {
  created: "created_at",
  rating: "rating",
  reviewer: "reviewer_name",
  status: "moderation_status",
};

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "reviews.read");
    const params = request.nextUrl.searchParams;
    const isCsv = params.get("format") === "csv";
    if (isCsv) await requireAdminPermission(request, "reviews.export");
    const tables = await existingTables([
      "reviews", "companies", "business_reviews", "business_workspaces",
      "business_products", "business_services", "business_locations_phase4",
      "purchase_verifications", "review_responses", "review_living_updates",
      "review_media", "platform_public_review_media", "platform_admin_review_reports",
      "platform_admin_moderation_cases",
    ]);

    const sources: string[] = [];
    if (tables.has("reviews") && tables.has("companies")) {
      const consumerMediaCount = tables.has("platform_public_review_media")
        ? `(SELECT count(*)::int FROM platform_public_review_media media
            WHERE media.consumer_review_id = review.id AND media.status = 'published'
              AND media.scan_status = 'clean' AND media.public_url LIKE 'https://%')`
        : "0::int";
      const reports = tables.has("platform_admin_review_reports")
        ? `EXISTS (SELECT 1 FROM platform_admin_review_reports report
             WHERE report.review_source = 'consumer' AND report.target_type = 'review'
               AND report.target_id = review.id::text
               AND report.status IN ('submitted', 'under_review', 'escalated'))`
        : "false";
      sources.push(
        `SELECT 'consumer'::text AS source, review.id::text AS review_id,
                review.reviewer_name, company.name AS business_name,
                company.slug AS business_reference, company.category,
                NULL::text AS product_name, NULL::text AS service_name,
                NULL::text AS location_name, review.rating::text AS rating,
                review.title, review.body, review.aspect_ratings AS experience_ratings,
                review.verification_status AS verification_status,
                review.moderation_status,
                CASE WHEN ${reports} THEN 'reported'
                     WHEN review.moderation_status = 'reported' THEN 'reported'
                     ELSE review.moderation_status END AS display_status,
                review.created_at, NULL::timestamptz AS updated_at,
                (${reports}) AS is_reported,
                0::int AS response_count, 0::int AS living_update_count,
                ${consumerMediaCount} AS media_count
         FROM public.reviews review
         JOIN public.companies company ON company.slug = review.company_slug`,
      );
    }
    if (tables.has("business_reviews") && tables.has("business_workspaces")) {
      const reportExists = tables.has("platform_admin_review_reports")
        ? `EXISTS (SELECT 1 FROM platform_admin_review_reports report
             WHERE report.review_source = 'business' AND report.target_type = 'review'
               AND report.target_id = review.id::text
               AND report.status IN ('submitted', 'under_review', 'escalated'))`
        : "false";
      const responseCount = tables.has("review_responses")
        ? `(SELECT count(*)::int FROM review_responses response
            WHERE response.workspace_id = review.workspace_id
              AND (response.business_review_id = review.id
                   OR (response.business_review_id IS NULL AND response.review_record_id = review.legacy_record_id))
              AND response.status = 'published')`
        : "0::int";
      const updatesCount = tables.has("review_living_updates")
        ? `(SELECT count(*)::int FROM review_living_updates update
            WHERE update.workspace_id = review.workspace_id AND update.review_id = review.id)`
        : "0::int";
      const businessMediaCount = tables.has("review_media")
        ? `(SELECT count(*)::int FROM review_media media
            WHERE media.workspace_id = review.workspace_id AND media.review_id = review.id
              AND media.visibility = 'public' AND media.public_url LIKE 'https://%')`
        : "0::int";
      const purchaseStatus = tables.has("purchase_verifications")
        ? `(SELECT verification.status FROM purchase_verifications verification
            WHERE verification.workspace_id = review.workspace_id
              AND verification.business_review_id = review.id
            ORDER BY verification.updated_at DESC LIMIT 1)`
        : "NULL::text";
      const productJoin = tables.has("business_products")
        ? "LEFT JOIN business_products product ON product.workspace_id = review.workspace_id AND product.id = review.product_id"
        : "LEFT JOIN LATERAL (SELECT NULL::text AS name) product ON true";
      const serviceJoin = tables.has("business_services")
        ? "LEFT JOIN business_services service ON service.workspace_id = review.workspace_id AND service.id = review.service_id"
        : "LEFT JOIN LATERAL (SELECT NULL::text AS name, NULL::bigint AS location_id) service ON true";
      const locationJoin = tables.has("business_locations_phase4")
        ? "LEFT JOIN business_locations_phase4 location ON location.workspace_id = review.workspace_id AND location.id = service.location_id"
        : "LEFT JOIN LATERAL (SELECT NULL::text AS name) location ON true";
      const companyJoin = tables.has("companies")
        ? `LEFT JOIN LATERAL (
             SELECT name, slug, category FROM companies
             WHERE workspace_id = review.workspace_id AND is_sample = false
             ORDER BY id LIMIT 1
           ) company ON true`
        : "LEFT JOIN LATERAL (SELECT NULL::text AS name, NULL::text AS slug, NULL::text AS category) company ON true";
      sources.push(
        `SELECT 'business'::text AS source, review.id::text AS review_id,
                review.customer_name AS reviewer_name,
                COALESCE(company.name, workspace.name) AS business_name,
                COALESCE(company.slug, workspace.slug) AS business_reference,
                COALESCE(NULLIF(review.category, ''), company.category, '') AS category,
                product.name AS product_name, service.name AS service_name,
                location.name AS location_name, review.rating::text AS rating,
                review.title, review.body, '{}'::jsonb AS experience_ratings,
                COALESCE(${purchaseStatus},
                  CASE WHEN review.is_verified THEN 'verified' ELSE 'unverified' END
                ) AS verification_status,
                review.moderation_status,
                CASE WHEN ${reportExists} THEN 'reported'
                     WHEN review.moderation_status = 'reported' THEN 'reported'
                     ELSE review.moderation_status END AS display_status,
                review.created_at, review.updated_at,
                (${reportExists}) AS is_reported,
                ${responseCount} AS response_count, ${updatesCount} AS living_update_count,
                ${businessMediaCount} AS media_count
         FROM public.business_reviews review
         JOIN public.business_workspaces workspace ON workspace.id = review.workspace_id
         ${companyJoin} ${productJoin} ${serviceJoin} ${locationJoin}`,
      );
    }

    if (!sources.length) {
      return NextResponse.json({
        reviews: [],
        pagination: { page: 1, pageSize: 25, total: 0, pageCount: 0 },
        sourceNote: "No persisted review tables are available.",
      }, { headers: { "Cache-Control": "no-store" } });
    }

    const values: unknown[] = [];
    const clauses = ["true"];
    const add = (sql: (placeholder: string) => string, value: unknown) => {
      values.push(value);
      clauses.push(sql(`$${values.length}`));
    };
    const query = params.get("q")?.trim().slice(0, 120) ?? "";
    if (query) {
      values.push(`%${query}%`);
      const pattern = `$${values.length}`;
      values.push(query);
      const exact = `$${values.length}`;
      clauses.push(`(
        title ILIKE ${pattern} OR body ILIKE ${pattern}
        OR reviewer_name ILIKE ${pattern} OR business_name ILIKE ${pattern}
        OR business_reference ILIKE ${pattern} OR review_id = ${exact}
      )`);
    }
    const rating = params.get("rating");
    if (rating && /^[1-5](?:\.0|\.5)?$/.test(rating)) {
      add((placeholder) => `rating::numeric = ${placeholder}::numeric`, rating);
    }
    const category = params.get("category")?.trim();
    if (category) add((placeholder) => `category = ${placeholder}`, category);
    const status = params.get("status");
    if (["pending", "published", "reported", "restricted", "removed"].includes(status || "")) {
      add((placeholder) => `display_status = ${placeholder}`, status);
    }
    const verification = params.get("verification");
    if (verification === "verified") clauses.push("verification_status IN ('verified', 'true')");
    if (verification === "unverified") clauses.push("verification_status IN ('unverified', 'false')");
    if (verification === "pending") clauses.push("verification_status IN ('pending', 'submitted', 'manual_review')");
    for (const [name, operator] of [["from", ">="], ["to", "<"]] as const) {
      const value = params.get(name);
      if (validCalendarDate(value)) {
        add((placeholder) => `created_at ${operator} ${placeholder}::date${name === "to" ? " + interval '1 day'" : ""}`, value);
      }
    }
    const where = clauses.join(" AND ");
    const page = parseCustomerPage(params.get("page"), 1);
    const pageSize = Math.min(100, parseCustomerPage(params.get("pageSize"), 25));
    const sort = SORT_COLUMNS[params.get("sort") || ""] || SORT_COLUMNS.created;
    const direction = params.get("direction") === "asc" ? "ASC" : "DESC";
    const cte = `WITH all_reviews AS (${sources.join(" UNION ALL ")})`;
    const pool = getPool();
    const [count, rows] = await Promise.all([
      pool.query<{ total: string }>(`${cte} SELECT count(*)::text AS total FROM all_reviews WHERE ${where}`, values),
      pool.query(
        `${cte}
         SELECT source, review_id, reviewer_name, business_name, business_reference, category,
                product_name, service_name, location_name, rating, title, body,
                experience_ratings, verification_status, moderation_status, display_status,
                created_at, updated_at, is_reported, response_count, living_update_count, media_count
         FROM all_reviews WHERE ${where}
         ORDER BY ${sort} ${direction} NULLS LAST, source, review_id DESC
         LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
        [...values, isCsv ? 10000 : pageSize, isCsv ? 0 : (page - 1) * pageSize],
      ),
    ]);
    const total = Number(count.rows[0]?.total ?? 0);
    if (isCsv && total > 10000) {
      return NextResponse.json({ error: "Narrow the filters to export 10,000 or fewer reviews." }, { status: 413 });
    }
    await recordAdminAction(admin, isCsv ? "review.directory.export" : "review.directory.read", "review_directory", {
      page,
      resultCount: rows.rowCount ?? 0,
    });

    if (isCsv) {
      const headers = ["Review ID", "Source", "Reviewer", "Business", "Product", "Service", "Location", "Rating", "Category", "Status", "Verification", "Created", "Title", "Content"];
      const csv = [
        headers.map(csvCell).join(","),
        ...rows.rows.map((row) => [
          `${row.source}:${row.review_id}`, row.source, row.reviewer_name, row.business_name,
          row.product_name, row.service_name, row.location_name, row.rating, row.category,
          row.display_status, row.verification_status, row.created_at.toISOString(), row.title, row.body,
        ].map(csvCell).join(",")),
      ].join("\r\n");
      return new NextResponse(`\uFEFF${csv}`, {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": 'attachment; filename="verity-reviews.csv"',
          "Cache-Control": "no-store",
        },
      });
    }
    return NextResponse.json({
      reviews: rows.rows.map((row) => ({
        id: `${row.source}:${row.review_id}`,
        source: row.source,
        reviewId: row.review_id,
        reviewer: row.reviewer_name,
        business: row.business_name,
        businessReference: row.business_reference,
        category: row.category,
        product: row.product_name,
        service: row.service_name,
        location: row.location_name,
        rating: Number(row.rating),
        title: row.title,
        body: row.body,
        experienceRatings: row.experience_ratings,
        verificationStatus: row.verification_status,
        moderationStatus: row.moderation_status,
        status: row.display_status,
        reported: row.is_reported,
        responseCount: row.response_count,
        livingUpdateCount: row.living_update_count,
        mediaCount: row.media_count,
        createdAt: row.created_at.toISOString(),
        updatedAt: row.updated_at?.toISOString() ?? null,
      })),
      pagination: { page, pageSize, total, pageCount: Math.ceil(total / pageSize) },
      sourceNote: "Consumer and business reviews retain their original source IDs and schemas; no review content or rating is edited.",
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return jsonError(error, "Unable to load reviews.");
  }
}
