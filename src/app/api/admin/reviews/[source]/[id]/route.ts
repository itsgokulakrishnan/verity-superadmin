import { NextRequest, NextResponse } from "next/server";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { hasAdminPermission } from "@/lib/admin/permissions";
import { getPool } from "@/lib/admin/db";
import { existingTables } from "@/lib/admin/schema";
import { jsonError } from "@/lib/admin/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ source: string; id: string }> };

function parseReview(source: string, id: string): { source: "consumer" | "business"; id: string } | null {
  if ((source !== "consumer" && source !== "business") || !/^\d+$/.test(id)) return null;
  return { source, id };
}

export async function GET(request: NextRequest, { params }: RouteContext): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "reviews.read");
    const { source: rawSource, id } = await params;
    const parsed = parseReview(rawSource, id);
    if (!parsed) return NextResponse.json({ error: "Review not found." }, { status: 404 });
    const { source } = parsed;
    const tables = await existingTables([
      "reviews", "companies", "business_reviews", "business_workspaces",
      "business_products", "business_services", "business_locations_phase4",
      "purchase_verifications", "review_responses", "review_response_history",
      "review_living_updates", "review_media", "platform_public_review_media",
      "platform_admin_review_reports", "platform_admin_moderation_cases",
      "platform_admin_moderation_decisions", "platform_admin_moderation_policy_versions",
      "platform_admin_review_internal_notes", "review_disputes", "platform_evidence_objects",
      "platform_admin_audit_logs",
    ]);
    const pool = getPool();
    const canReadModeration = hasAdminPermission(admin.role, "moderation.read");
    const canReadNotes = hasAdminPermission(admin.role, "moderation.notes.read");
    let review: Record<string, unknown> | undefined;
    let media: unknown[] = [];
    let responses: unknown[] = [];
    let responseHistory: unknown[] = [];
    let livingUpdates: unknown[] = [];
    let purchaseStatus: string | null = null;
    let legacyReports: unknown[] = [];
    let indicators = {
      duplicateContentMatches: 0,
      sameDisplayNameLast24Hours: 0,
      sameRatingDisplayNameLast30Days: 0,
      repeatedPurchaseEvidenceMatches: 0,
      conflictOfInterest: "Not assessable: reviewer identity is not linked to business ownership records.",
    };

    if (source === "consumer" && tables.has("reviews") && tables.has("companies")) {
      const result = await pool.query(
        `SELECT review.id::text AS id, review.reviewer_name AS reviewer,
                review.company_slug AS business_reference, company.name AS business,
                company.category, review.rating, review.title, review.body,
                review.aspect_ratings AS experience_ratings, review.experience_type,
                review.verification_status, review.moderation_status,
                review.created_at, NULL::timestamptz AS updated_at
         FROM public.reviews review
         JOIN public.companies company ON company.slug = review.company_slug
         WHERE review.id = $1`,
        [id],
      );
      review = result.rows[0];
      if (review && tables.has("platform_public_review_media")) {
        const files = await pool.query(
          `SELECT media.id, media.media_type, media.public_url, media.status,
                  media.scan_status, media.created_at
           FROM public.platform_public_review_media media
           WHERE media.consumer_review_id = $1 AND media.status = 'published'
             AND media.scan_status = 'clean' AND media.public_url LIKE 'https://%'
           ORDER BY media.created_at`,
          [id],
        );
        media = files.rows;
      }
    } else if (source === "business" && tables.has("business_reviews") && tables.has("business_workspaces")) {
      const companyJoin = tables.has("companies")
        ? `LEFT JOIN LATERAL (
             SELECT name, category FROM public.companies
             WHERE workspace_id = review.workspace_id AND is_sample = false
             ORDER BY id LIMIT 1
           ) company ON true`
        : "LEFT JOIN LATERAL (SELECT NULL::text AS name, NULL::text AS category) company ON true";
      const productJoin = tables.has("business_products")
        ? `LEFT JOIN public.business_products product
             ON product.workspace_id = review.workspace_id AND product.id = review.product_id`
        : "LEFT JOIN LATERAL (SELECT NULL::text AS name) product ON true";
      const serviceJoin = tables.has("business_services")
        ? `LEFT JOIN public.business_services service
             ON service.workspace_id = review.workspace_id AND service.id = review.service_id`
        : "LEFT JOIN LATERAL (SELECT NULL::text AS name, NULL::bigint AS location_id) service ON true";
      const locationJoin = tables.has("business_locations_phase4")
        ? `LEFT JOIN public.business_locations_phase4 location
             ON location.workspace_id = review.workspace_id AND location.id = service.location_id`
        : "LEFT JOIN LATERAL (SELECT NULL::text AS name) location ON true";
      const result = await pool.query(
        `SELECT review.id::text AS id, review.customer_name AS reviewer,
                workspace.slug AS business_reference,
                COALESCE(company.name, workspace.name) AS business,
                COALESCE(NULLIF(review.category, ''), company.category, '') AS category,
                review.rating, review.title, review.body, '{}'::jsonb AS experience_ratings,
                review.source AS experience_type, review.is_verified, review.legacy_record_id,
                review.moderation_status, review.status AS publication_status,
                review.created_at, review.updated_at,
                product.name AS product, service.name AS service,
                location.name AS location
         FROM public.business_reviews review
         JOIN public.business_workspaces workspace ON workspace.id = review.workspace_id
         ${companyJoin} ${productJoin} ${serviceJoin} ${locationJoin}
         WHERE review.id = $1`,
        [id],
      );
      review = result.rows[0];
      if (review) {
        const workspaceId = await pool.query<{ workspace_id: string }>(
          "SELECT workspace_id::text FROM public.business_reviews WHERE id = $1",
          [id],
        );
        const workspace = workspaceId.rows[0]?.workspace_id;
        if (tables.has("purchase_verifications")) {
          const verification = await pool.query(
            `SELECT status, created_at, updated_at
             FROM public.purchase_verifications
             WHERE workspace_id = $1 AND business_review_id = $2
             ORDER BY updated_at DESC`,
            [workspace, id],
          );
          purchaseStatus = verification.rows[0]?.status ?? null;
        }
        if (tables.has("review_media")) {
          const files = await pool.query(
            `SELECT id, media_type, public_url, visibility, created_at
             FROM public.review_media
             WHERE workspace_id = $1 AND review_id = $2
               AND visibility = 'public' AND public_url LIKE 'https://%'
             ORDER BY created_at`,
            [workspace, id],
          );
          media = files.rows;
        }
        if (tables.has("review_responses")) {
          const resultResponses = await pool.query(
            `SELECT response.id, response.body, response.status, response.created_at,
                    response.updated_at, response.published_at
             FROM public.review_responses response
             WHERE response.workspace_id = $1
               AND (response.business_review_id = $2
                    OR (response.business_review_id IS NULL AND response.review_record_id = $3))
               AND ($4::boolean OR response.status = 'published')
             ORDER BY response.created_at DESC`,
            [workspace, id, review.legacy_record_id, canReadModeration],
          );
          responses = resultResponses.rows;
          if (canReadModeration && tables.has("review_response_history")) {
            const history = await pool.query(
              `SELECT history.id, history.actor_user_id, history.body, history.status, history.recorded_at
               FROM public.review_response_history history
               JOIN public.review_responses response
                 ON response.workspace_id = history.workspace_id AND response.id = history.response_id
               WHERE history.workspace_id = $1
                 AND (response.business_review_id = $2
                      OR (response.business_review_id IS NULL AND response.review_record_id = $3))
               ORDER BY history.recorded_at DESC`,
              [workspace, id, review.legacy_record_id],
            );
            responseHistory = history.rows;
          }
        }
        if (tables.has("review_living_updates")) {
          const resultUpdates = await pool.query(
            `SELECT id, body, source, created_at FROM public.review_living_updates
             WHERE workspace_id = $1 AND review_id = $2 ORDER BY created_at DESC`,
            [workspace, id],
          );
          livingUpdates = resultUpdates.rows;
        }
        if (tables.has("review_disputes")) {
          const disputes = await pool.query(
            `SELECT id, reason, details, status, appeal_details, moderation_decision,
                    moderation_reason, created_at, updated_at, decided_at
             FROM public.review_disputes WHERE workspace_id = $1 AND review_id = $2
             ORDER BY created_at DESC`,
            [workspace, id],
          );
          legacyReports = disputes.rows;
        }
      }
    }

    if (!review) return NextResponse.json({ error: "Review not found." }, { status: 404 });
    if (source === "consumer") {
      const [duplicates, frequency, ratingPattern] = await Promise.all([
        pool.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM public.reviews other
           WHERE other.id <> $1 AND length(trim(other.body)) > 0
             AND lower(regexp_replace(trim(other.body), '\\s+', ' ', 'g')) =
                 lower(regexp_replace(trim($2::text), '\\s+', ' ', 'g'))`,
          [id, review.body],
        ),
        pool.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM public.reviews other
           WHERE lower(trim(other.reviewer_name)) = lower(trim($1))
             AND other.created_at >= now() - interval '24 hours'`,
          [review.reviewer],
        ),
        pool.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM public.reviews other
           WHERE lower(trim(other.reviewer_name)) = lower(trim($1))
             AND other.rating = $2 AND other.created_at >= now() - interval '30 days'`,
          [review.reviewer, review.rating],
        ),
      ]);
      indicators = {
        ...indicators,
        duplicateContentMatches: Number(duplicates.rows[0]?.count ?? 0),
        sameDisplayNameLast24Hours: Number(frequency.rows[0]?.count ?? 0),
        sameRatingDisplayNameLast30Days: Number(ratingPattern.rows[0]?.count ?? 0),
      };
    } else {
      const [duplicates, frequency, ratingPattern, repeatedEvidence] = await Promise.all([
        pool.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM public.business_reviews other
           WHERE other.id <> $1 AND length(trim(other.body)) > 0
             AND lower(regexp_replace(trim(other.body), '\\s+', ' ', 'g')) =
                 lower(regexp_replace(trim($2::text), '\\s+', ' ', 'g'))`,
          [id, review.body],
        ),
        pool.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM public.business_reviews other
           WHERE lower(trim(other.customer_name)) = lower(trim($1))
             AND other.created_at >= now() - interval '24 hours'`,
          [review.reviewer],
        ),
        pool.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM public.business_reviews other
           WHERE lower(trim(other.customer_name)) = lower(trim($1))
             AND other.rating = $2 AND other.created_at >= now() - interval '30 days'`,
          [review.reviewer, review.rating],
        ),
        tables.has("platform_evidence_objects") && tables.has("purchase_verifications")
          ? pool.query<{ count: string }>(
              `SELECT count(DISTINCT other.purchase_verification_id)::text AS count
               FROM public.platform_evidence_objects current
               JOIN public.platform_evidence_objects other
                 ON other.sha256 = current.sha256 AND other.id <> current.id
                AND other.evidence_kind = 'purchase_evidence'
               JOIN public.purchase_verifications current_verification
                 ON current_verification.id = current.purchase_verification_id
               JOIN public.purchase_verifications other_verification
                 ON other_verification.id = other.purchase_verification_id
               WHERE current.evidence_kind = 'purchase_evidence'
                 AND current_verification.business_review_id = $1
                 AND current.storage_status = 'available' AND other.storage_status = 'available'`,
              [id],
            )
          : Promise.resolve({ rows: [{ count: "0" }] }),
      ]);
      indicators = {
        ...indicators,
        duplicateContentMatches: Number(duplicates.rows[0]?.count ?? 0),
        sameDisplayNameLast24Hours: Number(frequency.rows[0]?.count ?? 0),
        sameRatingDisplayNameLast30Days: Number(ratingPattern.rows[0]?.count ?? 0),
        repeatedPurchaseEvidenceMatches: Number(repeatedEvidence.rows[0]?.count ?? 0),
      };
    }
    const [reports, cases, decisions, notes, categories, reasonTemplates, auditEvents] = await Promise.all([
      canReadModeration && tables.has("platform_admin_review_reports")
        ? pool.query(
            `SELECT report.id, report.target_type, report.category_key, category.label AS category,
                    report.details, report.reporter_type, report.status, report.created_at,
                    report.updated_at, report.reporter_user_id
             FROM public.platform_admin_review_reports report
             JOIN public.platform_admin_moderation_categories category
               ON category.category_key = report.category_key
             WHERE report.review_source = $1 AND report.target_id = $2
             ORDER BY report.created_at DESC`,
            [source, id],
          ).then((result) => result.rows)
        : Promise.resolve([]),
      canReadModeration && tables.has("platform_admin_moderation_cases")
        ? pool.query(
            `SELECT id, status, priority, indicator, evidence, assigned_admin_user_id,
                    created_at, updated_at, due_at, completed_at
             FROM public.platform_admin_moderation_cases
             WHERE review_source = $1 AND target_id = $2
             ORDER BY created_at DESC`,
            [source, id],
          ).then((result) => result.rows)
        : Promise.resolve([]),
      canReadModeration && tables.has("platform_admin_moderation_decisions")
        ? pool.query(
            `SELECT decision.id, decision.action, decision.previous_status,
                    decision.new_status, decision.reason, decision.public_explanation,
                    decision.actor_user_id, decision.created_at, policy.version AS policy_version
             FROM public.platform_admin_moderation_decisions decision
             LEFT JOIN public.platform_admin_moderation_policy_versions policy
               ON policy.id = decision.policy_version_id
             WHERE decision.review_source = $1 AND decision.target_id = $2
             ORDER BY decision.created_at DESC`,
            [source, id],
          ).then((result) => result.rows)
        : Promise.resolve([]),
      canReadNotes && tables.has("platform_admin_review_internal_notes")
        ? pool.query(
            `SELECT id, author_user_id, body, created_at
             FROM public.platform_admin_review_internal_notes
             WHERE review_source = $1 AND review_id = $2 ORDER BY created_at DESC`,
            [source, id],
          ).then((result) => result.rows)
        : Promise.resolve([]),
      canReadModeration
        ? pool.query(
            `SELECT category_key, label FROM public.platform_admin_moderation_categories
             WHERE active = true ORDER BY label`,
          ).then((result) => result.rows)
        : Promise.resolve([]),
      canReadModeration
        ? pool.query(
            `SELECT id, template_key, label, body
             FROM public.platform_admin_moderation_reason_templates
             WHERE active = true ORDER BY label`,
          ).then((result) => result.rows)
        : Promise.resolve([]),
      hasAdminPermission(admin.role, "audit.read") && tables.has("platform_admin_audit_logs")
        ? pool.query(
            `SELECT id, actor_user_id, action, resource, metadata, created_at
             FROM public.platform_admin_audit_logs
             WHERE metadata->>'reviewId' = $1
               AND metadata->>'source' = $2
             ORDER BY created_at DESC LIMIT 100`,
            [id, source],
          ).then((result) => result.rows)
        : Promise.resolve([]),
    ]);
    await recordAdminAction(admin, "review.details.read", "review", { source, reviewId: id });
    return NextResponse.json({
      review: { ...review, purchaseVerificationStatus: purchaseStatus },
      media,
      responses,
      responseHistory,
      livingUpdates,
      indicators,
      reports: canReadModeration ? reports : [],
      legacyReports: canReadModeration ? legacyReports : [],
      cases,
      decisions,
      internalNotes: notes,
      categories,
      reasonTemplates,
      auditEvents,
      permissions: {
        moderate: hasAdminPermission(admin.role, "reviews.moderate"),
        assign: hasAdminPermission(admin.role, "moderation.assign"),
        notes: hasAdminPermission(admin.role, "moderation.notes.manage"),
        audit: hasAdminPermission(admin.role, "audit.read"),
      },
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return jsonError(error, "Unable to load review details.");
  }
}

export async function POST(request: NextRequest, { params }: RouteContext): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "moderation.notes.manage");
    const { source: rawSource, id } = await params;
    const parsed = parseReview(rawSource, id);
    if (!parsed) return NextResponse.json({ error: "Review not found." }, { status: 404 });
    const payload = await request.json().catch(() => null);
    const body = typeof payload?.body === "string" ? payload.body.trim() : "";
    if (body.length < 1 || body.length > 5000) {
      return NextResponse.json({ error: "Internal notes must be between 1 and 5,000 characters." }, { status: 400 });
    }
    const pool = getPool();
    const exists = await pool.query(
      parsed.source === "consumer"
        ? "SELECT 1 FROM public.reviews WHERE id = $1"
        : "SELECT 1 FROM public.business_reviews WHERE id = $1",
      [id],
    );
    if (!exists.rowCount) return NextResponse.json({ error: "Review not found." }, { status: 404 });
    const result = await pool.query(
      `INSERT INTO public.platform_admin_review_internal_notes
         (review_source, review_id, author_user_id, body)
       VALUES ($1, $2, $3, $4)
       RETURNING id, author_user_id, body, created_at`,
      [parsed.source, id, admin.id, body],
    );
    await recordAdminAction(admin, "review.internal_note.created", "review", {
      source: parsed.source, reviewId: id, noteId: result.rows[0].id,
    });
    return NextResponse.json({ note: result.rows[0] }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return jsonError(error, "Unable to save the internal note.");
  }
}
