import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { getPool } from "@/lib/admin/db";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { hasAdminPermission } from "@/lib/admin/permissions";
import { jsonError } from "@/lib/admin/http";
import { isSupportCategory } from "@/lib/admin/support";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    await requireAdminPermission(request, "support.read");
    const result = await getPool().query(
      `SELECT id::text AS id, title, body, category, created_by, created_at, updated_at
       FROM public.platform_admin_support_templates
       ORDER BY updated_at DESC, id DESC`,
    );
    return NextResponse.json({ templates: result.rows }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return jsonError(error, "Unable to load support response templates.");
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const admin = await requireAdminPermission(request, "support.read");
    if (!hasAdminPermission(admin.role, "support.templates.manage")) {
      return NextResponse.json({ error: "You do not have permission to manage response templates." }, { status: 403 });
    }
    const payload: unknown = await request.json().catch(() => null);
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
      return NextResponse.json({ error: "A response template is required." }, { status: 400 });
    }
    const body = payload as Record<string, unknown>;
    const title = typeof body.title === "string" ? body.title.trim() : "";
    const text = typeof body.body === "string" ? body.body.trim() : "";
    const category = body.category === null || body.category === undefined
      ? null
      : typeof body.category === "string" ? body.category : "";
    if (
      title.length < 2 || title.length > 120 ||
      text.length < 1 || text.length > 5000 ||
      (category !== null && !isSupportCategory(category))
    ) {
      return NextResponse.json({ error: "Provide a valid template title, response and optional category." }, { status: 400 });
    }
    client = await getPool().connect();
    await client.query("BEGIN");
    const result = await client.query(
      `INSERT INTO public.platform_admin_support_templates (title, body, category, created_by)
       VALUES ($1, $2, $3, $4)
       RETURNING id::text AS id, title, body, category, created_at`,
      [title, text, category, admin.id],
    );
    await recordAdminAction(admin, "support.template.create", "support_template", {
      templateId: Number(result.rows[0].id),
      category,
    }, client);
    await client.query("COMMIT");
    return NextResponse.json({ template: result.rows[0] }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (client) {
      try { await client.query("ROLLBACK"); } catch (rollbackError) {
        console.error("Support template rollback failed:", rollbackError);
      }
    }
    return jsonError(error, "Unable to save the response template.");
  } finally {
    client?.release();
  }
}

export async function DELETE(request: NextRequest): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const admin = await requireAdminPermission(request, "support.read");
    if (!hasAdminPermission(admin.role, "support.templates.manage")) {
      return NextResponse.json({ error: "You do not have permission to manage response templates." }, { status: 403 });
    }
    const id = request.nextUrl.searchParams.get("id") || "";
    if (!/^\d+$/.test(id)) {
      return NextResponse.json({ error: "Choose a valid response template." }, { status: 400 });
    }
    client = await getPool().connect();
    await client.query("BEGIN");
    const result = await client.query(
      `DELETE FROM public.platform_admin_support_templates WHERE id = $1 RETURNING id`,
      [id],
    );
    if (!result.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Response template not found." }, { status: 404 });
    }
    await recordAdminAction(admin, "support.template.delete", "support_template", {
      templateId: Number(id),
    }, client);
    await client.query("COMMIT");
    return NextResponse.json({ deleted: true });
  } catch (error) {
    if (client) {
      try { await client.query("ROLLBACK"); } catch (rollbackError) {
        console.error("Support template rollback failed:", rollbackError);
      }
    }
    return jsonError(error, "Unable to delete the response template.");
  } finally {
    client?.release();
  }
}
