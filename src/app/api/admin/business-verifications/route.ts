import { NextRequest, NextResponse } from "next/server";
import { getPool } from "@/lib/admin/db";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { jsonError } from "@/lib/admin/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "businesses.verification.manage");
    const status = request.nextUrl.searchParams.get("status");
    const allowed = ["pending", "submitted", "under_review", "information_requested", "resubmitted", "approved", "rejected", "expired"];
    if (status && status !== "all" && !allowed.includes(status)) {
      return NextResponse.json({ error: "Invalid verification status filter." }, { status: 400 });
    }
    const values: string[] = [];
    const where = status && status !== "all" ? `AND verification.status = $${values.push(status)}` : "";
    const result = await getPool().query(
      `SELECT verification.id, verification.workspace_id::text, verification.method,
              verification.status, verification.rejection_reason, verification.decision_reason,
              verification.information_requested, verification.assigned_admin_user_id,
              verification.created_at, verification.updated_at, verification.reviewed_at,
              verification.expires_at,
              workspace.name AS workspace_name,
              workspace.owner_user_id, company.id AS company_id, company.slug AS company_slug,
              company.name AS company_name, company.domain,
              CASE WHEN $${values.length + 1}::boolean THEN company.gstin ELSE NULL END AS gstin,
              (SELECT count(*)::int FROM public.business_verification_evidence evidence
               WHERE evidence.verification_id = verification.id) AS evidence_count
       FROM public.business_verifications verification
       JOIN public.business_workspaces workspace ON workspace.id = verification.workspace_id
       LEFT JOIN public.companies company ON company.workspace_id = workspace.id
       ${where}
       ORDER BY CASE WHEN verification.status IN ('pending', 'submitted', 'resubmitted', 'under_review', 'information_requested') THEN 0 ELSE 1 END,
                verification.created_at DESC
       LIMIT 250`,
      [...values, admin.role === "super_admin" || admin.role === "verification_officer"],
    );
    await recordAdminAction(admin, "business.verifications.read", "business_verifications", {
      resultCount: result.rowCount ?? 0,
    });
    return NextResponse.json(
      {
        verifications: result.rows,
        evidenceStorageAvailable: process.env.VERITY_EVIDENCE_STORAGE_READY === "true",
        evidenceLimitation: process.env.VERITY_EVIDENCE_STORAGE_READY === "true"
          ? null
          : "Private evidence storage has not passed the deployment health check.",
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return jsonError(error, "Unable to load business verifications.");
  }
}
