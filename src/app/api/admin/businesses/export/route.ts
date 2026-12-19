import { NextRequest, NextResponse } from "next/server";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { businessDirectoryFilter } from "@/lib/admin/business-directory";
import { csvCell } from "@/lib/admin/business-domain";
import { getPool } from "@/lib/admin/db";
import { jsonError } from "@/lib/admin/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "businesses.export");
    const { values, where } = businessDirectoryFilter(
      request.nextUrl.searchParams,
      admin.role === "super_admin" || admin.role === "verification_officer",
    );
    const result = await getPool().query<{
      id: number;
      slug: string;
      name: string;
      domain: string;
      category: string;
      city: string;
      location: string;
      rating: string;
      review_count: number;
      claimed: boolean;
      verified: boolean;
      listing_status: string;
      account_status: string;
      created_at: Date | null;
    }>(
      `SELECT c.id, c.slug, c.name, c.domain, c.category, c.city, c.location,
              c.rating::text, c.review_count, c.claimed,
              (c.verified AND (c.verification_expires_at IS NULL OR c.verification_expires_at > now())) AS verified,
              c.listing_status,
              COALESCE(w.status, CASE WHEN c.claimed THEN 'claimed' ELSE 'unclaimed' END) AS account_status,
              c.created_at
       FROM public.companies c
       LEFT JOIN public.business_workspaces w ON w.id = c.workspace_id
       WHERE ${where}
       ORDER BY c.created_at DESC NULLS LAST, c.id DESC
       LIMIT 10000`,
      values,
    );
    const header = [
      "Business ID", "Slug", "Business name", "Website", "Category", "City",
      "Location", "Rating", "Review count", "Claimed", "Identity verified",
      "Listing status", "Account status", "Registered at",
    ];
    const lines = [
      header.map(csvCell).join(","),
      ...result.rows.map((row) => [
        row.id, row.slug, row.name, row.domain, row.category, row.city, row.location,
        row.rating, row.review_count, row.claimed, row.verified, row.listing_status,
        row.account_status, row.created_at?.toISOString() ?? "",
      ].map(csvCell).join(",")),
    ];
    await recordAdminAction(admin, "business.directory.exported", "business_directory", {
      resultCount: result.rowCount ?? 0,
    });
    return new NextResponse(`${lines.join("\r\n")}\r\n`, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="verity-business-directory.csv"',
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return jsonError(error, "Unable to export the business directory.");
  }
}
