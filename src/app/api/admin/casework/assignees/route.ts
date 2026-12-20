import { NextRequest, NextResponse } from "next/server";
import { getPool } from "@/lib/admin/db";
import { requireAdminPermission } from "@/lib/admin/auth";
import { jsonError } from "@/lib/admin/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    await requireAdminPermission(request, "cases.read");
    const result = await getPool().query(
      `SELECT user_id, role FROM public.platform_admin_memberships
       WHERE status = 'active' ORDER BY role, user_id`,
    );
    return NextResponse.json({ assignees: result.rows }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return jsonError(error, "Unable to load administrator assignments.");
  }
}
