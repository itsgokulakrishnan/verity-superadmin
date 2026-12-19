import { NextRequest, NextResponse } from "next/server";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { resolveDateRange } from "@/lib/admin/date-range";
import { jsonError } from "@/lib/admin/http";
import { getOverview } from "@/lib/admin/overview";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "overview.read");
    const params = request.nextUrl.searchParams;
    const range = resolveDateRange(params.get("from"), params.get("to"));
    const overview = await getOverview(range);
    await recordAdminAction(admin, "overview.read", "overview", {
      from: range.from,
      to: range.to,
    });
    return NextResponse.json(overview, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof RangeError) {
      return NextResponse.json(
        { error: error.message },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    return jsonError(error, "Unable to load platform overview.");
  }
}
