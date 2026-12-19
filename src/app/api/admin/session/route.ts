import { NextRequest, NextResponse } from "next/server";
import {
  requireAdminPermission,
  recordAdminAction,
} from "@/lib/admin/auth";
import { permissionsForRole } from "@/lib/admin/permissions";
import { jsonError } from "@/lib/admin/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "admin.access");
    await recordAdminAction(admin, "admin.session_verified", "authentication");
    return NextResponse.json(
      {
        user: { id: admin.id, name: admin.name, email: admin.email },
        role: admin.role,
        permissions: permissionsForRole(admin.role),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return jsonError(error, "Unable to verify admin access.");
  }
}
