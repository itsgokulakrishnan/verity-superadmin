import { NextRequest, NextResponse } from "next/server";
import { getPool } from "@/lib/admin/db";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { jsonError } from "@/lib/admin/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    await requireAdminPermission(request, "categories.read");
    const result = await getPool().query(
      `SELECT category.id, category.name, category.status, category.created_at,
              category.updated_at,
              count(company.id)::int AS business_count
       FROM public.platform_admin_business_categories category
       LEFT JOIN public.companies company ON lower(company.category) = lower(category.name)
       GROUP BY category.id ORDER BY category.status, category.name`,
    );
    return NextResponse.json({ categories: result.rows }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return jsonError(error, "Unable to load business categories.");
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "businesses.categories.manage");
    const body: unknown = await request.json();
    if (typeof body !== "object" || body === null || Array.isArray(body) ||
        typeof (body as Record<string, unknown>).name !== "string") {
      return NextResponse.json({ error: "A category name is required." }, { status: 400 });
    }
    const name = ((body as Record<string, unknown>).name as string).trim();
    if (name.length < 2 || name.length > 160) {
      return NextResponse.json({ error: "Category names must be between 2 and 160 characters." }, { status: 400 });
    }
    const result = await getPool().query(
      `INSERT INTO public.platform_admin_business_categories (name, created_by)
       VALUES ($1, $2) ON CONFLICT (name) DO NOTHING
       RETURNING id, name, status, created_at`,
      [name, admin.id],
    );
    if (!result.rowCount) {
      return NextResponse.json({ error: "A category with this name already exists." }, { status: 409 });
    }
    await recordAdminAction(admin, "business.category.created", "business_category", {
      categoryId: result.rows[0].id,
      name,
    });
    return NextResponse.json({ category: result.rows[0] }, { status: 201 });
  } catch (error) {
    return jsonError(error, "Unable to create the business category.");
  }
}

export async function PATCH(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "businesses.categories.manage");
    const body: unknown = await request.json();
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return NextResponse.json({ error: "A category update is required." }, { status: 400 });
    }
    const data = body as Record<string, unknown>;
    const id = typeof data.id === "string" || typeof data.id === "number" ? String(data.id) : "";
    const status = data.status;
    const reason = typeof data.reason === "string" ? data.reason.trim() : "";
    if (!/^\d+$/.test(id) || !["active", "archived"].includes(String(status)) ||
        reason.length < 5 || reason.length > 2000) {
      return NextResponse.json({ error: "Provide a valid category, status, and reason." }, { status: 400 });
    }
    const result = await getPool().query(
      `UPDATE public.platform_admin_business_categories
       SET status = $1, updated_at = now() WHERE id = $2
       RETURNING id, name, status`,
      [status, id],
    );
    if (!result.rowCount) return NextResponse.json({ error: "Business category not found." }, { status: 404 });
    await recordAdminAction(admin, "business.category.status_changed", "business_category", {
      categoryId: Number(id),
      status: String(status),
      reason,
    });
    return NextResponse.json({ category: result.rows[0] });
  } catch (error) {
    return jsonError(error, "Unable to update the business category.");
  }
}
