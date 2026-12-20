import { NextRequest, NextResponse } from "next/server";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { hasAdminPermission } from "@/lib/admin/permissions";
import { getPool } from "@/lib/admin/db";
import { jsonError } from "@/lib/admin/http";
import type { PoolClient } from "pg";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "moderation.read");
    const pool = getPool();
    const [categories, policies, templates] = await Promise.all([
      pool.query(`SELECT category_key, label, guideline_reference, active, updated_by, updated_at
                  FROM public.platform_admin_moderation_categories ORDER BY label`),
      pool.query(`SELECT id, version, title, policy_text, status, created_by, created_at,
                         activated_by, activated_at
                  FROM public.platform_admin_moderation_policy_versions
                  ORDER BY version DESC`),
      pool.query(`SELECT id, template_key, label, body, active, updated_by, updated_at
                  FROM public.platform_admin_moderation_reason_templates ORDER BY label`),
    ]);
    await recordAdminAction(admin, "moderation.policy.read", "moderation_policy");
    return NextResponse.json({
      categories: categories.rows,
      policies: policies.rows,
      reasonTemplates: templates.rows,
      canManage: hasAdminPermission(admin.role, "moderation.policy.manage"),
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return jsonError(error, "Unable to load moderation policies.");
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const admin = await requireAdminPermission(request, "moderation.policy.manage");
    client = await getPool().connect();
    const payload = await request.json().catch(() => null);
    const operation = payload?.operation;
    await client.query("BEGIN");
    let result;
    if (operation === "policy.create") {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('platform_admin_moderation_policy_version'))");
      const title = typeof payload?.title === "string" ? payload.title.trim() : "";
      const text = typeof payload?.policyText === "string" ? payload.policyText.trim() : "";
      if (title.length < 3 || title.length > 160 || text.length < 20 || text.length > 20000) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Policy title and text do not meet the required length." }, { status: 400 });
      }
      result = await client.query(
        `INSERT INTO public.platform_admin_moderation_policy_versions
           (version, title, policy_text, status, created_by)
         SELECT COALESCE(max(version), 0) + 1, $1, $2, 'draft', $3
         FROM public.platform_admin_moderation_policy_versions
         RETURNING id, version, title, status`,
        [title, text, admin.id],
      );
    } else if (operation === "policy.activate") {
      const versionId = typeof payload?.id === "string" && /^\d+$/.test(payload.id) ? payload.id : null;
      if (!versionId) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "A valid policy version ID is required." }, { status: 400 });
      }
      const target = await client.query(
        `SELECT id, version, status FROM public.platform_admin_moderation_policy_versions
         WHERE id = $1 FOR UPDATE`,
        [versionId],
      );
      if (!target.rowCount) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Policy version not found." }, { status: 404 });
      }
      if (target.rows[0].status === "archived") {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Archived policy versions cannot be reactivated." }, { status: 409 });
      }
      await client.query(
        `UPDATE public.platform_admin_moderation_policy_versions
         SET status = 'archived' WHERE status = 'active' AND id <> $1`,
        [versionId],
      );
      result = await client.query(
        `UPDATE public.platform_admin_moderation_policy_versions
         SET status = 'active', activated_by = $2, activated_at = now()
         WHERE id = $1
         RETURNING id, version, title, status, activated_at`,
        [versionId, admin.id],
      );
    } else if (operation === "category.update") {
      const key = typeof payload?.categoryKey === "string" ? payload.categoryKey.trim() : "";
      const label = typeof payload?.label === "string" ? payload.label.trim() : "";
      const guideline = typeof payload?.guidelineReference === "string" ? payload.guidelineReference.trim() : "";
      const active = typeof payload?.active === "boolean" ? payload.active : null;
      if (!key || label.length < 2 || label.length > 160 || guideline.length > 1000 || active === null) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Category key, label, guideline reference and active state are required." }, { status: 400 });
      }
      result = await client.query(
        `UPDATE public.platform_admin_moderation_categories
         SET label = $2, guideline_reference = $3, active = $4, updated_by = $5, updated_at = now()
         WHERE category_key = $1
         RETURNING category_key, label, guideline_reference, active`,
        [key, label, guideline, active, admin.id],
      );
      if (!result.rowCount) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Moderation category not found." }, { status: 404 });
      }
    } else if (operation === "template.upsert") {
      const key = typeof payload?.templateKey === "string" ? payload.templateKey.trim() : "";
      const label = typeof payload?.label === "string" ? payload.label.trim() : "";
      const body = typeof payload?.body === "string" ? payload.body.trim() : "";
      const active = typeof payload?.active === "boolean" ? payload.active : true;
      if (!/^[a-z0-9_]{2,80}$/.test(key) || label.length < 2 || label.length > 160 || body.length < 5 || body.length > 2000) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Reason template fields do not meet the required format or length." }, { status: 400 });
      }
      result = await client.query(
        `INSERT INTO public.platform_admin_moderation_reason_templates
           (template_key, label, body, active, updated_by)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (template_key) DO UPDATE
         SET label = EXCLUDED.label, body = EXCLUDED.body, active = EXCLUDED.active,
             updated_by = EXCLUDED.updated_by, updated_at = now()
         RETURNING id, template_key, label, body, active`,
        [key, label, body, active, admin.id],
      );
    } else {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Unsupported moderation policy operation." }, { status: 400 });
    }

    await recordAdminAction(admin, `moderation.${String(operation)}`, "moderation_policy", {
      versionId: result.rows[0]?.id ?? null,
    }, client);
    await client.query("COMMIT");
    return NextResponse.json({ result: result.rows[0] }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (client) await client.query("ROLLBACK");
    return jsonError(error, "Unable to update moderation policy.");
  } finally {
    client?.release();
  }
}
