import { NextRequest, NextResponse } from "next/server";
import { getPool } from "@/lib/admin/db";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { hasAdminPermission } from "@/lib/admin/permissions";
import { jsonError } from "@/lib/admin/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "appeals.read");
    const pool = getPool();
    const appeals: Record<string, unknown>[] = [];
    if (hasAdminPermission(admin.role, "appeals.moderation.review")) {
      const result = await pool.query(
        `SELECT 'review_dispute'::text AS type, dispute.id::text AS id,
                dispute.workspace_id::text AS workspace_id, workspace.name AS business_name,
                dispute.review_id::text AS target_id, review.title AS review_title,
                review.body AS review_body, review.status AS content_status,
                review.moderation_status, dispute.status AS source_status,
                dispute.appeal_status AS status, dispute.appeal_details AS reason,
                dispute.appeal_assigned_user_id AS assigned_admin_user_id,
                dispute.appeal_priority AS priority, dispute.appeal_due_at AS due_at,
                dispute.moderator_user_id AS original_decision_by,
                dispute.moderation_decision AS original_decision,
                dispute.moderation_reason AS original_decision_reason,
                dispute.appeal_reviewed_by AS reviewed_by,
                dispute.appeal_decision_reason AS decision_reason,
                dispute.appeal_reviewed_at AS reviewed_at,
                dispute.created_at, dispute.updated_at
         FROM public.review_disputes dispute
         JOIN public.business_workspaces workspace ON workspace.id = dispute.workspace_id
         JOIN public.business_reviews review
           ON review.workspace_id = dispute.workspace_id AND review.id = dispute.review_id
         WHERE dispute.appeal_status IS NOT NULL
         ORDER BY CASE WHEN dispute.appeal_status IN ('submitted', 'under_review', 'awaiting_information', 'escalated') THEN 0 ELSE 1 END,
                  dispute.appeal_priority DESC, dispute.created_at DESC
         LIMIT 250`,
      );
      appeals.push(...result.rows);
    }
    if (hasAdminPermission(admin.role, "appeals.business_verification.review")) {
      const result = await pool.query(
        `SELECT 'business_verification'::text AS type, appeal.id::text AS id,
                appeal.workspace_id::text AS workspace_id, workspace.name AS business_name,
                appeal.verification_id::text AS target_id, verification.method,
                verification.status AS source_status, appeal.status, appeal.reason,
                appeal.assigned_admin_user_id, appeal.priority, appeal.due_at,
                verification.reviewed_by AS original_decision_by,
                verification.decision_reason AS original_decision_reason,
                appeal.reviewed_by, appeal.decision_reason, appeal.reviewed_at,
                appeal.created_at, appeal.updated_at
         FROM public.business_verification_appeals appeal
         JOIN public.business_workspaces workspace ON workspace.id = appeal.workspace_id
         JOIN public.business_verifications verification
           ON verification.workspace_id = appeal.workspace_id AND verification.id = appeal.verification_id
         ORDER BY CASE WHEN appeal.status IN ('submitted', 'under_review', 'awaiting_information', 'escalated') THEN 0 ELSE 1 END,
                  appeal.priority DESC, appeal.created_at DESC
         LIMIT 250`,
      );
      appeals.push(...result.rows);
    }
    if (hasAdminPermission(admin.role, "appeals.business_account.review")) {
      const result = await pool.query(
        `SELECT 'business_account'::text AS type, appeal.id::text AS id,
                appeal.workspace_id::text AS workspace_id, workspace.name AS business_name,
                company.slug AS business_slug, workspace.status AS account_status,
                appeal.requester_user_id, appeal.status, appeal.reason,
                appeal.assigned_admin_user_id, appeal.priority, appeal.due_at,
                COALESCE(appeal.original_decision_by, original_decision.actor_user_id) AS original_decision_by,
                COALESCE(appeal.original_decision_audit_id, original_decision.id) AS original_decision_audit_id,
                COALESCE(appeal.original_decision_action, original_decision.action) AS original_decision_action,
                appeal.independent_reviewer_user_id, appeal.reviewed_by,
                appeal.decision_reason, appeal.reviewed_at,
                appeal.created_at, appeal.updated_at
         FROM public.business_account_appeals appeal
         JOIN public.business_workspaces workspace ON workspace.id = appeal.workspace_id
         LEFT JOIN LATERAL (
           SELECT id, slug FROM public.companies
           WHERE workspace_id = workspace.id ORDER BY id LIMIT 1
         ) company ON true
         LEFT JOIN LATERAL (
           SELECT id, actor_user_id, action
           FROM public.platform_admin_audit_logs
           WHERE resource = 'business'
             AND metadata->>'companyId' = company.id::text
             AND action IN ('business.account.suspended', 'business.account.archived')
           ORDER BY created_at DESC LIMIT 1
         ) original_decision ON true
         ORDER BY CASE WHEN appeal.status IN ('submitted', 'under_review', 'awaiting_information', 'escalated') THEN 0 ELSE 1 END,
                  appeal.priority DESC, appeal.created_at DESC
         LIMIT 250`,
      );
      appeals.push(...result.rows);
    }
    await recordAdminAction(admin, "appeals.directory.read", "appeal_directory", {
      resultCount: appeals.length,
    });
    return NextResponse.json({ appeals }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return jsonError(error, "Unable to load appeals.");
  }
}
