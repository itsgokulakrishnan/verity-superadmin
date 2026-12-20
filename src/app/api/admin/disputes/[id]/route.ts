import { NextRequest, NextResponse } from "next/server";
import { getPool } from "@/lib/admin/db";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { jsonError } from "@/lib/admin/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, context: RouteContext): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "disputes.read");
    const { id } = await context.params;
    if (!/^\d+$/.test(id)) return NextResponse.json({ error: "Business dispute not found." }, { status: 404 });
    const pool = getPool();
    const result = await pool.query(
      `SELECT dispute.id::text, dispute.workspace_id::text AS workspace_id,
              dispute.review_id::text AS review_id, dispute.reason AS category,
              dispute.details, dispute.status AS source_status, dispute.admin_status,
              dispute.admin_priority, dispute.admin_assigned_user_id, dispute.admin_due_at,
              dispute.appeal_status, dispute.appeal_details, dispute.moderation_decision,
              dispute.moderation_reason, dispute.moderator_user_id, dispute.decided_at,
              dispute.created_at, dispute.updated_at,
              workspace.name AS business_name, review.customer_name AS reviewer,
              review.title AS review_title, review.body AS review_body, review.rating,
              review.status AS review_status, review.moderation_status,
              report.id::text AS report_id, moderation_case.id::text AS moderation_case_id
       FROM public.review_disputes dispute
       JOIN public.business_workspaces workspace ON workspace.id = dispute.workspace_id
       JOIN public.business_reviews review
         ON review.workspace_id = dispute.workspace_id AND review.id = dispute.review_id
       LEFT JOIN public.platform_admin_review_reports report ON report.legacy_dispute_id = dispute.id
       LEFT JOIN public.platform_admin_moderation_cases moderation_case ON moderation_case.report_id = report.id
       WHERE dispute.id = $1`,
      [id],
    );
    if (!result.rowCount) return NextResponse.json({ error: "Business dispute not found." }, { status: 404 });
    const timeline = await pool.query(
      `SELECT event_type, actor_user_id, reason, created_at, source
       FROM (
         SELECT 'business_submitted'::text AS event_type, dispute.reporter_user_id AS actor_user_id,
                dispute.details AS reason, dispute.created_at, 'business'::text AS source
         FROM public.review_disputes dispute WHERE dispute.id = $1
         UNION ALL
         SELECT event.event_type, event.actor_user_id, event.reason, event.created_at, 'appeal'::text
         FROM public.platform_admin_appeal_events event
         WHERE event.appeal_type = 'review_dispute' AND event.appeal_id = $1
         UNION ALL
         SELECT audit.action, audit.actor_user_id, COALESCE(audit.metadata->>'reason', ''),
                audit.created_at, 'admin_audit'::text
         FROM public.platform_admin_audit_logs audit
         WHERE audit.resource = 'review_dispute' AND audit.resource_id = $1::text
         UNION ALL
         SELECT 'internal_note', note.author_user_id, note.body, note.created_at, 'admin_note'::text
         FROM public.platform_admin_dispute_notes note WHERE note.dispute_id = $1
         UNION ALL
         SELECT 'moderation_' || decision.action, decision.actor_user_id, decision.reason,
                decision.created_at, 'moderation'::text
         FROM public.platform_admin_moderation_decisions decision
         JOIN public.platform_admin_moderation_cases moderation_case ON moderation_case.id = decision.case_id
         JOIN public.platform_admin_review_reports report ON report.id = moderation_case.report_id
         WHERE report.legacy_dispute_id = $1
       ) events
       ORDER BY created_at ASC`,
      [id],
    );
    await recordAdminAction(admin, "dispute.case.read", "review_dispute", {
      disputeId: Number(id),
    });
    return NextResponse.json({ dispute: result.rows[0], timeline: timeline.rows }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return jsonError(error, "Unable to load dispute details.");
  }
}
