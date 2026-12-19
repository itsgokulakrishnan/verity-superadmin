import { NextRequest, NextResponse } from "next/server";
import { getPool } from "@/lib/admin/db";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { jsonError } from "@/lib/admin/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "businesses.claims.read");
    const status = request.nextUrl.searchParams.get("status");
    const allowed = ["submitted", "under_review", "resubmitted", "information_requested", "disputed", "approved", "rejected"];
    if (status && status !== "all" && !allowed.includes(status)) {
      return NextResponse.json({ error: "Invalid claim status filter." }, { status: 400 });
    }
    const values: string[] = [];
    const where = status && status !== "all" ? `AND claim.status = $${values.push(status)}` : "";
    const result = await getPool().query(
      `SELECT claim.id, claim.status, claim.requester_user_id,
              claim.claimant_name, claim.claimant_email, claim.claimant_phone,
              claim.business_relationship, claim.decision_reason,
              claim.information_requested, claim.assigned_admin_user_id,
              claim.created_at, claim.updated_at, company.id AS company_id,
              company.slug AS company_slug, company.name AS company_name,
              company.domain, company.claimed, company.workspace_id::text AS existing_workspace_id,
              claimant.name AS workspace_name, claimant.slug AS workspace_slug
       FROM public.business_claims claim
       LEFT JOIN public.companies company ON company.id = claim.company_id
       LEFT JOIN public.business_workspaces claimant ON claimant.id = claim.workspace_id
       WHERE claim.company_id IS NOT NULL ${where}
       ORDER BY CASE WHEN claim.status IN ('submitted', 'under_review', 'resubmitted', 'information_requested', 'disputed') THEN 0 ELSE 1 END,
                claim.created_at DESC
       LIMIT 250`,
      values,
    );
    await recordAdminAction(admin, "business.claims.read", "business_claims", {
      resultCount: result.rowCount ?? 0,
    });
    return NextResponse.json(
      {
        claims: result.rows.map((row) => ({
          ...row,
          claimantEmail: admin.role === "super_admin" || admin.role === "verification_officer"
            ? row.claimant_email
            : null,
          claimantPhone: admin.role === "super_admin" || admin.role === "verification_officer"
            ? row.claimant_phone
            : null,
          claimant_email: undefined,
          claimant_phone: undefined,
        })),
        privateEvidenceAvailable: process.env.VERITY_EVIDENCE_STORAGE_READY === "true",
        evidenceLimitation: process.env.VERITY_EVIDENCE_STORAGE_READY === "true"
          ? null
          : "Private evidence storage has not passed the deployment health check.",
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return jsonError(error, "Unable to load business claims.");
  }
}
