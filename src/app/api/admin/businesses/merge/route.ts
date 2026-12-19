import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { getPool } from "@/lib/admin/db";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { jsonError } from "@/lib/admin/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const admin = await requireAdminPermission(request, "businesses.merge");
    const body: unknown = await request.json();
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return NextResponse.json({ error: "Select a source and target business." }, { status: 400 });
    }
    const data = body as Record<string, unknown>;
    const sourceId = typeof data.sourceId === "string" || typeof data.sourceId === "number"
      ? String(data.sourceId)
      : "";
    const targetId = typeof data.targetId === "string" || typeof data.targetId === "number"
      ? String(data.targetId)
      : "";
    const reason = typeof data.reason === "string" ? data.reason.trim() : "";
    if (!/^\d+$/.test(sourceId) || !/^\d+$/.test(targetId) ||
        sourceId === targetId || reason.length < 5 || reason.length > 2000) {
      return NextResponse.json({ error: "Provide two different listings and a merge reason." }, { status: 400 });
    }

    client = await getPool().connect();
    await client.query("BEGIN");
    const companies = await client.query(
      `SELECT id, slug, name, workspace_id, claimed, listing_status
       FROM public.companies
       WHERE id = ANY($1::integer[]) AND is_sample = false
       ORDER BY id FOR UPDATE`,
      [[Number(sourceId), Number(targetId)]],
    );
    if (companies.rowCount !== 2) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Both business listings must exist." }, { status: 404 });
    }
    const source = companies.rows.find((row) => String(row.id) === sourceId);
    const target = companies.rows.find((row) => String(row.id) === targetId);
    if (!source || !target || source.workspace_id || target.workspace_id || source.claimed || target.claimed) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Only unclaimed listings without business workspaces can be merged." }, { status: 409 });
    }
    if (source.listing_status === "merged" || target.listing_status === "merged") {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "A previously merged listing cannot be merged again." }, { status: 409 });
    }
    const counts = await client.query(
      `SELECT company.id, company.review_count, count(review.id)::integer AS stored_review_count
       FROM public.companies company
       LEFT JOIN public.reviews review ON review.company_slug = company.slug
       WHERE company.id = ANY($1::integer[])
       GROUP BY company.id`,
      [[source.id, target.id]],
    );
    if (counts.rows.some((row) => row.review_count !== row.stored_review_count)) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "Review totals do not reconcile with the underlying records; merge is blocked to protect ratings and history." },
        { status: 409 },
      );
    }
    const duplicateClaims = await client.query(
      `SELECT requester_user_id FROM public.business_claims
       WHERE company_id = ANY($1::integer[])
         AND status IN ('submitted', 'under_review', 'resubmitted', 'information_requested', 'disputed')
       GROUP BY requester_user_id HAVING count(DISTINCT company_id) > 1`,
      [[source.id, target.id]],
    );
    if (duplicateClaims.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Conflicting ownership claims must be resolved before merging." }, { status: 409 });
    }

    const insertedMerge = await client.query(
      `INSERT INTO public.platform_admin_business_merges
         (source_company_id, target_company_id, actor_user_id, reason)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [source.id, target.id, admin.id, reason],
    );
    const reviews = await client.query(
      `UPDATE public.reviews SET company_slug = $1
       WHERE company_slug = $2
       RETURNING id`,
      [target.slug, source.slug],
    );
    if (reviews.rowCount) {
      await client.query(
        `INSERT INTO public.platform_admin_business_merge_reviews
           (merge_id, review_id, original_company_slug, merged_company_slug)
         SELECT $1, moved.id, $2, $3 FROM unnest($4::integer[]) AS moved(id)`,
        [insertedMerge.rows[0].id, source.slug, target.slug, reviews.rows.map((row) => row.id)],
      );
    }
    await client.query(
      `UPDATE public.business_claims SET company_id = $1
       WHERE company_id = $2`,
      [target.id, source.id],
    );
    await client.query(
      `UPDATE public.company_listing_requests
       SET possible_duplicate_company_id = $1
       WHERE possible_duplicate_company_id = $2`,
      [target.id, source.id],
    );
    await client.query(
      `UPDATE public.company_listing_requests
       SET accepted_company_id = $1
       WHERE accepted_company_id = $2`,
      [target.id, source.id],
    );
    await client.query(
      `UPDATE public.companies target
       SET review_count = aggregate.review_count,
           rating = aggregate.rating,
           updated_at = now()
       FROM (
         SELECT count(*)::integer AS review_count,
                COALESCE(round(avg(rating)::numeric, 1), 0)::numeric(2, 1) AS rating
         FROM public.reviews WHERE company_slug = $1
       ) aggregate
       WHERE target.id = $2`,
      [target.slug, target.id],
    );
    await client.query(
      `UPDATE public.companies
       SET listing_status = 'merged', merged_into_company_id = $1, updated_at = now()
       WHERE id = $2`,
      [target.id, source.id],
    );
    await client.query(
      `UPDATE public.platform_admin_business_merges SET moved_review_count = $1 WHERE id = $2`,
      [reviews.rowCount ?? 0, insertedMerge.rows[0].id],
    );
    await recordAdminAction(admin, "business.listing.merged", "business_merge", {
      mergeId: Number(insertedMerge.rows[0].id),
      sourceCompanyId: source.id,
      targetCompanyId: target.id,
      movedReviews: reviews.rowCount ?? 0,
      reason,
    }, client);
    await client.query("COMMIT");
    return NextResponse.json({
      merged: true,
      sourceSlug: source.slug,
      targetSlug: target.slug,
      movedReviews: reviews.rowCount ?? 0,
    });
  } catch (error) {
    if (client) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Business merge rollback failed:", rollbackError);
      }
    }
    return jsonError(error, "Unable to merge the business listings.");
  } finally {
    client?.release();
  }
}
