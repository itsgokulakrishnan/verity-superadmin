import { NextRequest, NextResponse } from "next/server";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { getPool } from "@/lib/admin/db";
import { jsonError } from "@/lib/admin/http";
import type { PoolClient } from "pg";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };
const ACTIONS = [
  "retain", "dismiss_report", "request_clarification", "request_correction",
  "restrict", "remove", "restore", "escalate",
] as const;
type DecisionAction = (typeof ACTIONS)[number];

export async function POST(request: NextRequest, { params }: RouteContext): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const admin = await requireAdminPermission(request, "reviews.moderate");
    client = await getPool().connect();
    const { id } = await params;
    if (!/^\d+$/.test(id)) return NextResponse.json({ error: "Moderation case not found." }, { status: 404 });
    const payload = await request.json().catch(() => null);
    const action = payload?.action as DecisionAction;
    const reason = typeof payload?.reason === "string" ? payload.reason.trim() : "";
    const explanation = typeof payload?.publicExplanation === "string" ? payload.publicExplanation.trim() : "";
    if (!ACTIONS.includes(action)) {
      return NextResponse.json({ error: "Choose a supported moderation action." }, { status: 400 });
    }
    if (["request_clarification", "request_correction"].includes(action)) {
      return NextResponse.json({
        error: "Customer request delivery is not integrated. No request or moderation decision was recorded.",
      }, { status: 501 });
    }
    if (reason.length < 5 || reason.length > 5000) {
      return NextResponse.json({ error: "A decision reason between 5 and 5,000 characters is required." }, { status: 400 });
    }
    if (["restrict", "remove"].includes(action) && (explanation.length < 5 || explanation.length > 2000)) {
      return NextResponse.json({ error: "A public explanation between 5 and 2,000 characters is required for content restrictions or removal." }, { status: 400 });
    }

    await client.query("BEGIN");
    const caseResult = await client.query(
      `SELECT id, report_id, review_source, target_type, target_id, status
       FROM public.platform_admin_moderation_cases
       WHERE id = $1 FOR UPDATE`,
      [id],
    );
    const moderationCase = caseResult.rows[0];
    if (!moderationCase) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Moderation case not found." }, { status: 404 });
    }
    if (moderationCase.target_type !== "review") {
      await client.query("ROLLBACK");
      return NextResponse.json({
        error: "This target type does not yet support synchronized moderation actions. No changes were made.",
      }, { status: 501 });
    }
    if (moderationCase.status === "completed") {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "This case is already completed." }, { status: 409 });
    }

    let previousStatus: string;
    if (moderationCase.review_source === "consumer") {
      const current = await client.query(
        "SELECT moderation_status FROM public.reviews WHERE id = $1 FOR UPDATE",
        [moderationCase.target_id],
      );
      if (!current.rowCount) throw new Error("The consumer review for this case no longer exists.");
      previousStatus = current.rows[0].moderation_status;
    } else {
      const current = await client.query(
        "SELECT moderation_status FROM public.business_reviews WHERE id = $1 FOR UPDATE",
        [moderationCase.target_id],
      );
      if (!current.rowCount) throw new Error("The business review for this case no longer exists.");
      previousStatus = current.rows[0].moderation_status;
    }

    let nextStatus = previousStatus;
    if (action === "restrict") nextStatus = "restricted";
    if (action === "remove") nextStatus = "removed";
    if (action === "restore") nextStatus = "published";
    if (["retain", "dismiss_report"].includes(action) && previousStatus === "reported") {
      nextStatus = "published";
    }
    if (moderationCase.review_source === "consumer") {
      await client.query(
        "UPDATE public.reviews SET moderation_status = $2 WHERE id = $1",
        [moderationCase.target_id, nextStatus],
      );
      if (nextStatus !== previousStatus) {
        await client.query(
          `UPDATE public.companies company
           SET rating = COALESCE(summary.average_rating, 0),
               review_count = COALESCE(summary.review_count, 0)
           FROM (
             SELECT company_slug, round(avg(rating)::numeric, 1) AS average_rating,
                    count(*)::int AS review_count
             FROM public.reviews
             WHERE moderation_status = 'published'
             GROUP BY company_slug
           ) summary
           WHERE company.slug = summary.company_slug`,
        );
        await client.query(
          `UPDATE public.companies company
           SET rating = 0, review_count = 0
           WHERE NOT EXISTS (
             SELECT 1 FROM public.reviews review
             WHERE review.company_slug = company.slug
               AND review.moderation_status = 'published'
           )`,
        );
      }
    } else {
      const businessStatus = nextStatus === "published" ? "published"
        : nextStatus === "pending" ? "pending" : "hidden";
      await client.query(
        `UPDATE public.business_reviews
         SET moderation_status = $2, status = $3, updated_at = now()
         WHERE id = $1`,
        [moderationCase.target_id, nextStatus, businessStatus],
      );
    }

    const policy = await client.query(
      `SELECT id, version FROM public.platform_admin_moderation_policy_versions
       WHERE status = 'active' ORDER BY version DESC LIMIT 1`,
    );
    if (!policy.rowCount) throw new Error("There is no active moderation policy version.");
    const decision = await client.query(
      `INSERT INTO public.platform_admin_moderation_decisions
         (case_id, review_source, target_type, target_id, action, previous_status,
          new_status, reason, public_explanation, policy_version_id, actor_user_id)
       VALUES ($1, $2, 'review', $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING id, action, previous_status, new_status, created_at`,
      [
        id, moderationCase.review_source, moderationCase.target_id, action,
        previousStatus, nextStatus, reason, explanation, policy.rows[0].id, admin.id,
      ],
    );

    if (moderationCase.report_id && ["dismiss_report", "retain", "restrict", "remove", "restore"].includes(action)) {
      await client.query(
        `UPDATE public.platform_admin_review_reports
         SET status = $2, updated_at = now()
         WHERE id = $1 AND status IN ('submitted', 'under_review', 'escalated')`,
        [moderationCase.report_id, action === "dismiss_report" ? "dismissed" : "resolved"],
      );
    } else if (moderationCase.report_id && action === "escalate") {
      await client.query(
        `UPDATE public.platform_admin_review_reports
         SET status = 'escalated', updated_at = now()
         WHERE id = $1 AND status IN ('submitted', 'under_review')`,
        [moderationCase.report_id],
      );
    } else if (moderationCase.report_id) {
      await client.query(
        `UPDATE public.platform_admin_review_reports
         SET status = 'under_review', updated_at = now()
         WHERE id = $1 AND status = 'submitted'`,
        [moderationCase.report_id],
      );
    }
    if (moderationCase.review_source === "business" && moderationCase.report_id) {
      const legacyStatus = ["restrict", "remove"].includes(action)
        ? "decision_removed"
        : ["retain", "dismiss_report", "restore"].includes(action)
          ? "decision_upheld"
          : action === "escalate" ? "under_review" : "under_review";
      const legacyDecision = legacyStatus === "decision_removed" ? "removed"
        : legacyStatus === "decision_upheld" ? "upheld" : null;
      await client.query(
        `UPDATE public.review_disputes dispute
         SET status = $2,
             moderation_decision = $3,
             moderation_reason = CASE WHEN $3 IS NULL THEN moderation_reason ELSE $4 END,
             moderator_user_id = CASE WHEN $3 IS NULL THEN moderator_user_id ELSE $5 END,
             decided_at = CASE WHEN $3 IS NULL THEN decided_at ELSE now() END,
             updated_at = now()
         WHERE dispute.id = (
           SELECT legacy_dispute_id FROM public.platform_admin_review_reports WHERE id = $1
         )`,
        [moderationCase.report_id, legacyStatus, legacyDecision, reason, admin.id],
      );
    }
    const caseStatus = action === "escalate" ? "escalated"
      : ["retain", "dismiss_report", "restrict", "remove", "restore"].includes(action) ? "completed"
        : "under_review";
    await client.query(
      `UPDATE public.platform_admin_moderation_cases
       SET status = $2, updated_at = now(),
           completed_at = CASE WHEN $2 = 'completed' THEN now() ELSE NULL END
       WHERE id = $1`,
      [id, caseStatus],
    );
    await recordAdminAction(admin, `moderation.decision.${action}`, "moderation_case", {
      caseId: Number(id),
      decisionId: decision.rows[0].id,
      source: moderationCase.review_source,
      reviewId: moderationCase.target_id,
      previousStatus,
      newStatus: nextStatus,
      policyVersion: policy.rows[0].version,
    }, client);
    await client.query("COMMIT");
    return NextResponse.json({
      decision: decision.rows[0],
      caseStatus,
      policyVersion: policy.rows[0].version,
      customerNotified: false,
      notificationNote: "Customer notification delivery is not integrated; no notification was sent.",
      publicExplanationPublished: false,
      publicationNote: "Public explanation publication is not integrated; the explanation is stored for authorized review only.",
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (client) await client.query("ROLLBACK");
    return jsonError(error, "Unable to record the moderation decision.");
  } finally {
    client?.release();
  }
}
