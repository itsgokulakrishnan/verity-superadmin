import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { getPool } from "@/lib/admin/db";
import { jsonError } from "@/lib/admin/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const INDICATORS = new Set(["duplicate_content", "high_frequency", "manual_report", "other"]);

export async function POST(request: NextRequest): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const admin = await requireAdminPermission(request, "reviewers.investigate");
    const body: unknown = await request.json();
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return NextResponse.json({ error: "Investigation details are required." }, { status: 400 });
    }
    const data = body as Record<string, unknown>;
    const reviewSource = data.reviewSource === "consumer" || data.reviewSource === "business" ? data.reviewSource : "";
    const reviewId = typeof data.reviewId === "string" ? data.reviewId.trim() : "";
    const indicator = typeof data.indicator === "string" ? data.indicator : "";
    const evidence = typeof data.evidence === "string" ? data.evidence.trim() : "";
    if (!reviewSource || !/^\d+$/.test(reviewId) || !INDICATORS.has(indicator)
        || evidence.length < 5 || evidence.length > 5000) {
      return NextResponse.json({ error: "Choose a valid review source and indicator and provide specific evidence (5–5,000 characters)." }, { status: 400 });
    }

    client = await getPool().connect();
    await client.query("BEGIN");
    const reviewTable = reviewSource === "consumer" ? "reviews" : "business_reviews";
    const exists = await client.query(`SELECT 1 FROM ${reviewTable} WHERE id = $1 LIMIT 1`, [reviewId]);
    if (!exists.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "The referenced review no longer exists." }, { status: 404 });
    }
    const saved = await client.query<{ id: string }>(
      `INSERT INTO platform_admin_reviewer_investigations
         (review_source, review_id, indicator, evidence, created_by)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (review_source, review_id) DO UPDATE
       SET indicator = EXCLUDED.indicator, evidence = EXCLUDED.evidence,
           status = 'open', resolution = NULL, updated_by = EXCLUDED.created_by,
           updated_at = now()
       RETURNING id::text`,
      [reviewSource, reviewId, indicator, evidence, admin.id],
    );
    await recordAdminAction(admin, "reviewer.investigation.opened", "review_investigation", {
      investigationId: saved.rows[0].id,
      reviewSource,
      reviewId,
      indicator,
    }, client);
    await client.query(
      `INSERT INTO platform_admin_trust_investigation_events
         (reviewer_investigation_id, actor_user_id, event_type, note, changes)
       VALUES ($1, $2, 'created', $3, $4::jsonb)`,
      [saved.rows[0].id, admin.id, evidence, JSON.stringify({ reviewSource, reviewId, indicator })],
    );
    await client.query("COMMIT");
    return NextResponse.json({ investigationId: saved.rows[0].id }, { status: 201 });
  } catch (error) {
    try {
      if (client) await client.query("ROLLBACK");
    } catch (rollbackError) {
      console.error("Reviewer investigation rollback failed:", rollbackError);
    }
    return jsonError(error, "Unable to open reviewer investigation.");
  } finally {
    client?.release();
  }
}

export async function PATCH(request: NextRequest): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const admin = await requireAdminPermission(request, "reviewers.investigate");
    const body: unknown = await request.json();
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return NextResponse.json({ error: "Investigation update is required." }, { status: 400 });
    }
    const data = body as Record<string, unknown>;
    const id = typeof data.id === "string" && /^\d+$/.test(data.id) ? data.id : "";
    const status = data.status === "under_review" || data.status === "closed" ? data.status : "";
    const resolution = typeof data.resolution === "string" ? data.resolution.trim() : "";
    if (!id || !status || resolution.length < 5 || resolution.length > 5000) {
      return NextResponse.json({ error: "Provide a valid investigation, status, and a reasoned resolution." }, { status: 400 });
    }
    client = await getPool().connect();
    await client.query("BEGIN");
    const current = await client.query<{ status: string }>(
      `SELECT status FROM platform_admin_reviewer_investigations
       WHERE id = $1 FOR UPDATE`,
      [id],
    );
    if (!current.rowCount || current.rows[0].status === "closed") {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Investigation was not found or is already closed." }, { status: 404 });
    }
    const updated = await client.query(
      `UPDATE platform_admin_reviewer_investigations
       SET status = $2, resolution = $3, updated_by = $4, updated_at = now()
       WHERE id = $1 AND status <> 'closed'
       RETURNING id::text`,
      [id, status, resolution, admin.id],
    );
    if (!updated.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Investigation was not found or is already closed." }, { status: 404 });
    }
    await client.query(
      `INSERT INTO platform_admin_trust_investigation_events
         (reviewer_investigation_id, actor_user_id, event_type, note, changes)
       VALUES ($1, $2, 'status_changed', $3, $4::jsonb)`,
      [id, admin.id, resolution, JSON.stringify({ from: current.rows[0].status, to: status })],
    );
    if (status === "closed") {
      await client.query(
        `UPDATE platform_admin_trust_signal_reviews
         SET status = 'resolved', review_reason = $2, reviewed_by = $3, reviewed_at = now()
         WHERE reviewer_investigation_id = $1 AND status = 'investigating'`,
        [id, resolution, admin.id],
      );
    }
    await recordAdminAction(admin, `reviewer.investigation.${status}`, "review_investigation", {
      investigationId: id,
      resolution,
    }, client);
    await client.query("COMMIT");
    return NextResponse.json({ id, status });
  } catch (error) {
    try {
      if (client) await client.query("ROLLBACK");
    } catch (rollbackError) {
      console.error("Reviewer investigation rollback failed:", rollbackError);
    }
    return jsonError(error, "Unable to update reviewer investigation.");
  } finally {
    client?.release();
  }
}
