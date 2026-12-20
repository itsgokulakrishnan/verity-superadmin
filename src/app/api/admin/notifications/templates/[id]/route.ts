import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { getPool } from "@/lib/admin/db";
import { recordAdminAction, requireAdminPermission } from "@/lib/admin/auth";
import { jsonError } from "@/lib/admin/http";
import {
  isAudience,
  isPriority,
  isRecord,
  NotificationValidationError,
  validateNotificationCopy,
} from "@/lib/admin/notifications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

function validId(value: string): boolean {
  return /^\d+$/.test(value) && BigInt(value) > 0n;
}

export async function GET(request: NextRequest, context: RouteContext): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "notifications.read");
    const { id } = await context.params;
    if (!validId(id)) return NextResponse.json({ error: "Template not found." }, { status: 404 });
    const [template, revisions] = await Promise.all([
      getPool().query(
        `SELECT id::text, template_key, name, audience, category, priority,
                title_template, body_template, href_template, status, version,
                created_by, updated_by, created_at, updated_at
         FROM public.platform_notification_templates WHERE id = $1`,
        [id],
      ),
      getPool().query(
        `SELECT id::text, version, snapshot, changed_by, change_note, created_at
         FROM public.platform_notification_template_revisions
         WHERE template_id = $1 ORDER BY version DESC`,
        [id],
      ),
    ]);
    if (!template.rowCount) return NextResponse.json({ error: "Template not found." }, { status: 404 });
    await recordAdminAction(admin, "notification_template.read", "platform_notification_template", { templateId: id });
    return NextResponse.json({ template: template.rows[0], revisions: revisions.rows }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return jsonError(error, "Unable to load notification template history.");
  }
}

export async function PATCH(request: NextRequest, context: RouteContext): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const admin = await requireAdminPermission(request, "notifications.templates.manage");
    const { id } = await context.params;
    if (!validId(id)) return NextResponse.json({ error: "Template not found." }, { status: 404 });
    const body: unknown = await request.json();
    if (!isRecord(body) || typeof body.action !== "string") {
      throw new NotificationValidationError("Choose a valid template action.");
    }
    const action = body.action;
    if (!["save", "activate", "archive"].includes(action)) {
      throw new NotificationValidationError("Choose a supported template action.");
    }
    const pool = getPool();
    client = await pool.connect();
    await client.query("BEGIN");
    const current = await client.query(
      `SELECT * FROM public.platform_notification_templates WHERE id = $1 FOR UPDATE`,
      [id],
    );
    const template = current.rows[0];
    if (!template) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Template not found." }, { status: 404 });
    }
    let updated = template;
    const changeNote = typeof body.changeNote === "string" ? body.changeNote.trim().slice(0, 500) : "";

    if (action === "save") {
      if (template.status === "archived") {
        throw new NotificationValidationError("Archived templates cannot be edited.");
      }
      const copy = validateNotificationCopy({
        name: body.name,
        titleTemplate: body.titleTemplate,
        bodyTemplate: body.bodyTemplate,
        hrefTemplate: body.hrefTemplate,
      });
      if (!isAudience(body.audience) || !isPriority(body.priority ?? template.priority)) {
        throw new NotificationValidationError("Choose a supported audience and priority.");
      }
      const category = typeof body.category === "string" ? body.category : "";
      const activeCategory = await client.query<{ audience: string }>(
        `SELECT audience FROM public.platform_notification_categories
         WHERE category = $1 AND active = true`,
        [category],
      );
      if (!activeCategory.rowCount) {
        throw new NotificationValidationError("Choose an active notification category.");
      }
      if (activeCategory.rows[0].audience !== "all" &&
          activeCategory.rows[0].audience !== body.audience) {
        throw new NotificationValidationError("The category does not support this audience.");
      }
      const version = Number(template.version) + 1;
      const result = await client.query(
        `UPDATE public.platform_notification_templates
         SET name = $2, audience = $3, category = $4, priority = $5,
             title_template = $6, body_template = $7, href_template = $8,
             status = 'draft', version = $9, updated_by = $10, updated_at = now()
         WHERE id = $1
         RETURNING id::text, template_key, name, audience, category, priority,
                   title_template, body_template, href_template, status, version`,
        [
          id, copy.name, body.audience, category, body.priority ?? template.priority,
          copy.titleTemplate, copy.bodyTemplate, copy.hrefTemplate, version, admin.id,
        ],
      );
      updated = result.rows[0];
      await client.query(
        `INSERT INTO public.platform_notification_template_revisions
          (template_id, version, snapshot, changed_by, change_note)
         VALUES ($1, $2, $3::jsonb, $4, $5)`,
        [id, version, JSON.stringify(updated), admin.id, changeNote],
      );
    } else {
      const nextStatus = action === "activate" ? "active" : "archived";
      if (action === "activate" && template.status === "archived") {
        throw new NotificationValidationError("Archived templates cannot be reactivated.");
      }
      const result = await client.query(
        `UPDATE public.platform_notification_templates
         SET status = $2, updated_by = $3, updated_at = now()
         WHERE id = $1
         RETURNING id::text, template_key, name, audience, category, priority,
                   title_template, body_template, href_template, status, version`,
        [id, nextStatus, admin.id],
      );
      updated = result.rows[0];
    }

    await recordAdminAction(admin, `notification_template.${action}`, "platform_notification_template", {
      templateId: id,
      version: Number(updated.version),
      status: updated.status,
    }, client);
    await client.query("COMMIT");
    return NextResponse.json({ template: updated });
  } catch (error) {
    if (client) await client.query("ROLLBACK");
    if (error instanceof NotificationValidationError || error instanceof SyntaxError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return jsonError(error, "Unable to update notification template.");
  } finally {
    client?.release();
  }
}
