import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { getPool } from "@/lib/admin/db";
import { jsonError } from "@/lib/admin/http";
import { isSameOriginMutation } from "@/lib/admin/auth-proxy";
import { checkEvidenceStorageHealth } from "@/lib/admin/evidence-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const origin = process.env.ADMIN_APP_URL || "http://localhost:3000";
    if (!isSameOriginMutation(request.headers.get("origin"), origin)) {
      return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
    }
    const { id } = await context.params;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
      return NextResponse.json({ error: "Invalid evidence identifier." }, { status: 400 });
    }
    const admin = await requireAdminPermission(request, "businesses.evidence.review");
    const body: unknown = await request.json();
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return NextResponse.json({ error: "A review reason is required." }, { status: 400 });
    }
    const reason = typeof (body as Record<string, unknown>).reason === "string"
      ? String((body as Record<string, unknown>).reason).trim()
      : "";
    if (reason.length < 5 || reason.length > 2000) {
      return NextResponse.json({ error: "Provide a review reason between 5 and 2000 characters." }, { status: 400 });
    }
    if (!(await checkEvidenceStorageHealth())) {
      return NextResponse.json({ error: "Evidence review is unavailable until R2 and ClamAV pass the live health check." }, { status: 503 });
    }
    client = await getPool().connect();
    await client.query("BEGIN");
    const result = await client.query(
      `SELECT evidence.id, evidence.evidence_kind, evidence.storage_status,
              evidence.scan_status, evidence.reviewed_by,
              EXISTS (
                SELECT 1 FROM public.platform_evidence_access_logs access
                WHERE access.evidence_id = evidence.id
                  AND access.actor_user_id = $2
                  AND access.action = 'download_signed_url'
                  AND access.outcome = 'success'
              ) AS downloaded_by_reviewer
       FROM public.platform_evidence_objects evidence
       WHERE evidence.id = $1 FOR UPDATE OF evidence`,
      [id, admin.id],
    );
    const evidence = result.rows[0] as {
      evidence_kind: string;
      storage_status: string;
      scan_status: string;
      reviewed_by: string | null;
      downloaded_by_reviewer: boolean;
    } | undefined;
    if (!evidence) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Evidence record not found." }, { status: 404 });
    }
    if (!["business_claim", "business_verification"].includes(evidence.evidence_kind) ||
        evidence.storage_status !== "available" || evidence.scan_status !== "clean") {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Only clean, available ownership or business-verification evidence can be reviewed." }, { status: 409 });
    }
    if (evidence.reviewed_by) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "This evidence already has an administrative review record." }, { status: 409 });
    }
    if (!evidence.downloaded_by_reviewer) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Download and inspect the protected document before recording its review." }, { status: 409 });
    }
    await client.query(
      `UPDATE public.platform_evidence_objects
       SET reviewed_by = $2, reviewed_at = now(), updated_at = now()
       WHERE id = $1`,
      [id, admin.id],
    );
    await client.query(
      `INSERT INTO public.platform_evidence_access_logs
         (evidence_id, actor_kind, actor_user_id, action, outcome, reason)
       VALUES ($1, 'admin', $2, 'review_marked', 'success', $3)`,
      [id, admin.id, reason],
    );
    await recordAdminAction(admin, "evidence.review.recorded", "platform_evidence", {
      evidenceId: id,
      evidenceKind: evidence.evidence_kind,
      reason,
    }, client);
    await client.query("COMMIT");
    return NextResponse.json({ reviewed: true });
  } catch (error) {
    if (client) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Evidence review rollback failed:", rollbackError);
      }
    }
    return jsonError(error, "Unable to record the evidence review.");
  } finally {
    client?.release();
  }
}
