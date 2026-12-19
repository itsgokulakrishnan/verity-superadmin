import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity, recordAdminAction } from "@/lib/admin/auth";
import { getPool } from "@/lib/admin/db";
import { jsonError } from "@/lib/admin/http";
import { signPrivateEvidenceDownload, verifyPrivateEvidenceHash } from "@/lib/admin/evidence-storage";
import { hasAdminPermission, type AdminPermission } from "@/lib/admin/permissions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface EvidenceRow {
  id: string;
  evidence_kind: string;
  object_key: string;
  file_name: string;
  scan_status: string;
  storage_status: string;
  sha256: string;
  retention_expires_at: Date | null;
}

function readPermission(kind: string): AdminPermission | null {
  if (kind === "invoice" || kind === "receipt") return "finance.evidence.read";
  if (["business_claim", "business_verification", "purchase_evidence"].includes(kind)) {
    return "businesses.evidence.read";
  }
  return null;
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  try {
    const { id } = await context.params;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
      return NextResponse.json({ error: "Invalid evidence identifier." }, { status: 400 });
    }
    const admin = await getAdminIdentity(request);
    if (!admin) return NextResponse.json({ error: "Sign in with an authorized admin account." }, { status: 401 });
    const result = await getPool().query<EvidenceRow>(
      `SELECT id, evidence_kind, object_key, file_name, sha256, scan_status,
              storage_status, retention_expires_at
       FROM public.platform_evidence_objects
       WHERE id = $1 AND storage_status = 'available' AND scan_status = 'clean'
         AND object_key IS NOT NULL
         AND (legal_hold OR retention_expires_at > now())
       LIMIT 1`,
      [id],
    );
    const evidence = result.rows[0];
    if (!evidence) return NextResponse.json({ error: "Available evidence was not found." }, { status: 404 });
    const permission = readPermission(evidence.evidence_kind);
    if (!permission) return NextResponse.json({ error: "Evidence access is not available." }, { status: 403 });
    if (!hasAdminPermission(admin.role, permission)) {
      await getPool().query(
        `INSERT INTO public.platform_evidence_access_logs
           (evidence_id, actor_kind, actor_user_id, action, outcome, reason)
         VALUES ($1, 'admin', $2, 'access_denied', 'denied', 'Role lacks permission for this evidence type.')`,
        [id, admin.id],
      );
      return NextResponse.json({ error: "You do not have permission to access this evidence." }, { status: 403 });
    }
    if (process.env.VERITY_EVIDENCE_STORAGE_READY !== "true") {
      return NextResponse.json(
        { error: "Evidence storage has not passed its deployment health check." },
        { status: 503 },
      );
    }
    if (!(await verifyPrivateEvidenceHash(evidence.object_key, evidence.sha256))) {
      await getPool().query(
        `INSERT INTO public.platform_evidence_access_logs
           (evidence_id, actor_kind, actor_user_id, action, outcome, reason)
         VALUES ($1, 'admin', $2, 'access_denied', 'denied', 'Stored object hash does not match the clean scan record.')`,
        [id, admin.id],
      );
      return NextResponse.json({ error: "Stored evidence integrity could not be verified." }, { status: 409 });
    }
    const url = await signPrivateEvidenceDownload(evidence.object_key, evidence.file_name);
    await getPool().query(
      `INSERT INTO public.platform_evidence_access_logs
         (evidence_id, actor_kind, actor_user_id, action, outcome)
       VALUES ($1, 'admin', $2, 'download_signed_url', 'success')`,
      [id, admin.id],
    );
    await recordAdminAction(admin, "evidence.download_url.issued", "platform_evidence", {
      evidenceId: id,
      evidenceKind: evidence.evidence_kind,
      expiresInSeconds: 60,
    });
    return NextResponse.json(
      { url, expiresIn: 60, fileName: evidence.file_name },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return jsonError(error, "Unable to provide secure evidence access.");
  }
}
