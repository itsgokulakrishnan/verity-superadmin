import { NextRequest, NextResponse } from "next/server";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { getPool } from "@/lib/admin/db";
import { parseCustomerPage } from "@/lib/admin/customer-directory";
import { jsonError } from "@/lib/admin/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "moderation.read");
    const params = request.nextUrl.searchParams;
    const values: unknown[] = [];
    const clauses = ["true"];
    const add = (sql: (placeholder: string) => string, value: unknown) => {
      values.push(value);
      clauses.push(sql(`$${values.length}`));
    };
    const status = params.get("status");
    if (["pending", "under_review", "escalated", "completed"].includes(status || "")) {
      add((placeholder) => `moderation_case.status = ${placeholder}`, status);
    } else {
      clauses.push("moderation_case.status <> 'completed'");
    }
    const priority = params.get("priority");
    if (["low", "normal", "high", "urgent"].includes(priority || "")) {
      add((placeholder) => `moderation_case.priority = ${placeholder}`, priority);
    }
    const category = params.get("category")?.trim();
    if (category) add((placeholder) => `moderation_case.category_key = ${placeholder}`, category);
    const query = params.get("q")?.trim().slice(0, 120);
    if (query) {
      values.push(`%${query}%`);
      clauses.push(`(
        COALESCE(consumer_review.title, '') ILIKE $${values.length}
        OR COALESCE(consumer_review.body, '') ILIKE $${values.length}
        OR COALESCE(business_review.title, '') ILIKE $${values.length}
        OR COALESCE(business_review.body, '') ILIKE $${values.length}
        OR COALESCE(business_response.body, '') ILIKE $${values.length}
        OR COALESCE(business_question.question, '') ILIKE $${values.length}
        OR COALESCE(business_answer.body, '') ILIKE $${values.length}
        OR COALESCE(consumer_review.reviewer_name, '') ILIKE $${values.length}
        OR COALESCE(business_review.customer_name, '') ILIKE $${values.length}
        OR COALESCE(business_question.customer_name, '') ILIKE $${values.length}
        OR report.details ILIKE $${values.length}
        OR moderation_case.target_id = $${values.length + 1}
      )`);
      values.push(query);
    }
    const page = parseCustomerPage(params.get("page"), 1);
    const pageSize = Math.min(100, parseCustomerPage(params.get("pageSize"), 25));
    const where = clauses.join(" AND ");
    const pool = getPool();
    const base = `FROM public.platform_admin_moderation_cases moderation_case
      JOIN public.platform_admin_moderation_categories category
        ON category.category_key = moderation_case.category_key
      LEFT JOIN public.platform_admin_review_reports report ON report.id = moderation_case.report_id
      LEFT JOIN public.reviews consumer_review
        ON moderation_case.review_source = 'consumer'
        AND moderation_case.target_type = 'review'
        AND consumer_review.id::text = moderation_case.target_id
      LEFT JOIN public.business_reviews business_review
        ON moderation_case.review_source = 'business'
        AND moderation_case.target_type = 'review'
        AND business_review.id::text = moderation_case.target_id
      LEFT JOIN public.review_responses business_response
        ON moderation_case.review_source = 'business'
        AND moderation_case.target_type = 'response'
        AND business_response.id::text = moderation_case.target_id
      LEFT JOIN public.review_media business_media
        ON moderation_case.review_source = 'business'
        AND moderation_case.target_type = 'media'
        AND business_media.id::text = moderation_case.target_id
      LEFT JOIN public.business_questions business_question
        ON moderation_case.review_source = 'business'
        AND moderation_case.target_type = 'question'
        AND business_question.id::text = moderation_case.target_id
      LEFT JOIN public.business_question_answers business_answer
        ON moderation_case.review_source = 'business'
        AND moderation_case.target_type = 'answer'
        AND business_answer.id::text = moderation_case.target_id
      LEFT JOIN public.companies consumer_company
        ON consumer_company.slug = consumer_review.company_slug
      LEFT JOIN public.business_workspaces business
        ON business.id = COALESCE(
          business_review.workspace_id,
          business_response.workspace_id,
          business_media.workspace_id,
          business_question.workspace_id,
          business_answer.workspace_id
        )`;
    const [count, records, stats, categories] = await Promise.all([
      pool.query<{ total: string }>(`SELECT count(*)::text AS total ${base} WHERE ${where}`, values),
      pool.query(
        `SELECT moderation_case.id, moderation_case.review_source, moderation_case.target_type,
                moderation_case.target_id, moderation_case.category_key, category.label AS category,
                category.guideline_reference, moderation_case.indicator, moderation_case.evidence,
                moderation_case.status, moderation_case.priority, moderation_case.assigned_admin_user_id,
                moderation_case.created_at, moderation_case.updated_at, moderation_case.due_at,
                report.id AS report_id, report.reporter_type, report.reporter_user_id,
                report.details AS report_details, report.status AS report_status,
                consumer_review.reviewer_name AS consumer_reviewer,
                business_review.customer_name AS business_reviewer,
                business_question.customer_name AS questioner,
                COALESCE(consumer_company.name, business.name) AS business_name,
                COALESCE(consumer_review.title, business_review.title,
                         business_response.body, business_question.question,
                         business_answer.body, business_media.media_type || ' media') AS review_title,
                COALESCE(consumer_review.body, business_review.body,
                         business_response.body, business_question.question,
                         business_answer.body) AS review_body,
                COALESCE(consumer_review.rating, business_review.rating) AS rating
         ${base} WHERE ${where}
         ORDER BY CASE moderation_case.priority
                    WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
                  moderation_case.created_at ASC, moderation_case.id ASC
         LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
        [...values, pageSize, (page - 1) * pageSize],
      ),
      pool.query(
        `SELECT
           count(*) FILTER (WHERE status <> 'completed')::int AS pending,
           count(*) FILTER (WHERE status = 'under_review')::int AS under_review,
           count(*) FILTER (WHERE status = 'escalated')::int AS escalated,
           count(*) FILTER (WHERE status = 'completed')::int AS completed
         FROM public.platform_admin_moderation_cases`,
      ),
      pool.query(
        `SELECT category_key, label, guideline_reference
         FROM public.platform_admin_moderation_categories
         WHERE active = true ORDER BY label`,
      ),
    ]);
    await recordAdminAction(admin, "moderation.queue.read", "moderation_queue", {
      resultCount: records.rowCount ?? 0,
      page,
    });
    const total = Number(count.rows[0]?.total ?? 0);
    return NextResponse.json({
      cases: records.rows.map((row) => ({
        ...row,
        reviewer: row.consumer_reviewer ?? row.business_reviewer ?? row.questioner ?? "Unknown reviewer",
        source: row.review_source,
      })),
      categories: categories.rows,
      stats: stats.rows[0],
      pagination: { page, pageSize, total, pageCount: Math.ceil(total / pageSize) },
      notifications: "Business decisions appear in the existing workspace notification feed. Consumer customers have no linked account or contact channel for proactive notifications.",
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return jsonError(error, "Unable to load the moderation queue.");
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "reviews.moderate");
    const payload = await request.json().catch(() => null);
    const source = payload?.source;
    const targetType = ["review", "response", "media", "question", "answer"].includes(payload?.targetType)
      ? payload.targetType
      : "review";
    const targetId = typeof payload?.targetId === "string" && /^\d+$/.test(payload.targetId)
      ? payload.targetId
      : null;
    const indicator = payload?.indicator;
    const evidence = typeof payload?.evidence === "string" ? payload.evidence.trim() : "";
    const categoryKey = typeof payload?.categoryKey === "string" ? payload.categoryKey.trim() : "";
    const allowedIndicators = ["duplicate_content", "high_frequency", "rating_pattern", "evidence_reuse", "conflict_of_interest", "manual"];
    if (!["consumer", "business"].includes(source) || (targetType !== "review" && source !== "business") || !targetId
        || !allowedIndicators.includes(indicator) || evidence.length < 5 || evidence.length > 5000
        || !categoryKey) {
      return NextResponse.json({ error: "Select a valid content target, indicator and category, and provide evidence (5–5,000 characters)." }, { status: 400 });
    }
    const pool = getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const targetQueries: Record<string, string> = source === "consumer"
        ? { review: "SELECT id FROM public.reviews WHERE id = $1 FOR UPDATE" }
        : {
          review: "SELECT id FROM public.business_reviews WHERE id = $1 FOR UPDATE",
          response: "SELECT id FROM public.review_responses WHERE id = $1 FOR UPDATE",
          media: "SELECT id FROM public.review_media WHERE id = $1 FOR UPDATE",
          question: "SELECT id FROM public.business_questions WHERE id = $1 FOR UPDATE",
          answer: "SELECT id FROM public.business_question_answers WHERE id = $1 FOR UPDATE",
        };
      const target = await client.query(targetQueries[targetType], [targetId]);
      if (!target.rowCount) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Content target not found." }, { status: 404 });
      }
      const category = await client.query(
        `SELECT 1 FROM public.platform_admin_moderation_categories
         WHERE category_key = $1 AND active = true`,
        [categoryKey],
      );
      if (!category.rowCount) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Choose an active moderation category." }, { status: 400 });
      }
      const existing = await client.query(
        `SELECT id FROM public.platform_admin_moderation_cases
         WHERE review_source = $1 AND target_type = $2 AND target_id = $3
           AND status <> 'completed' LIMIT 1`,
        [source, targetType, targetId],
      );
      if (existing.rowCount) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "An active moderation case already exists for this content." }, { status: 409 });
      }
      const created = await client.query(
        `INSERT INTO public.platform_admin_moderation_cases
           (review_source, target_type, target_id, category_key, indicator, evidence)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, review_source, target_type, target_id, category_key, indicator, evidence, status, priority, created_at`,
        [source, targetType, targetId, categoryKey, indicator, evidence],
      );
      await recordAdminAction(admin, "moderation.case.opened", "moderation_case", {
        caseId: created.rows[0].id,
        source,
        targetType,
        targetId,
        indicator,
      }, client);
      await client.query("COMMIT");
      return NextResponse.json({ case: created.rows[0] }, { status: 201, headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    return jsonError(error, "Unable to open a moderation case.");
  }
}

export async function PATCH(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "moderation.assign");
    const payload = await request.json().catch(() => null);
    const caseId = typeof payload?.caseId === "string" && /^\d+$/.test(payload.caseId)
      ? payload.caseId
      : null;
    const assignee = payload?.assigneeUserId === null
      ? null
      : typeof payload?.assigneeUserId === "string" ? payload.assigneeUserId.trim() : undefined;
    if (!caseId || assignee === undefined || (assignee !== null && !assignee)) {
      return NextResponse.json({ error: "A valid caseId and assigneeUserId (or null) are required." }, { status: 400 });
    }
    const pool = getPool();
    if (assignee) {
      const membership = await pool.query(
        `SELECT 1 FROM public.platform_admin_memberships
         WHERE user_id = $1 AND status = 'active' LIMIT 1`,
        [assignee],
      );
      if (!membership.rowCount) {
        return NextResponse.json({ error: "The assignee is not an active administrator." }, { status: 400 });
      }
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query(
        `UPDATE public.platform_admin_moderation_cases
         SET assigned_admin_user_id = $2, updated_at = now()
         WHERE id = $1
         RETURNING id, assigned_admin_user_id, status, updated_at`,
        [caseId, assignee],
      );
      if (!result.rowCount) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Moderation case not found." }, { status: 404 });
      }
      await recordAdminAction(admin, assignee ? "moderation.case.assigned" : "moderation.case.unassigned", "moderation_case", {
        caseId: Number(caseId),
        assigneeUserId: assignee,
      }, client);
      await client.query("COMMIT");
      return NextResponse.json({ case: result.rows[0] }, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    return jsonError(error, "Unable to update the moderator assignment.");
  }
}
