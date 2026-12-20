import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { getPool } from "@/lib/admin/db";
import { recordAdminAction, requireAdminPermission } from "@/lib/admin/auth";
import { jsonError } from "@/lib/admin/http";
import {
  isRecord,
  NotificationValidationError,
  validateNotificationCopy,
  type NotificationAudience,
  type NotificationPriority,
} from "@/lib/admin/notifications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isAudience(value: unknown): value is NotificationAudience {
  return value === "consumer" || value === "business" ||
    value === "administrator" || value === "all";
}

function isPriority(value: unknown): value is NotificationPriority {
  return value === "low" || value === "normal" || value === "high" || value === "urgent";
}

async function categoryIsActive(client: PoolClient, category: string): Promise<boolean> {
  const result = await client.query(
    `SELECT audience FROM public.platform_notification_categories
     WHERE category = $1 AND active = true`,
    [category],
  );
  return Boolean(result.rowCount);
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "notifications.read");
    const result = await getPool().query(
      `SELECT template.id::text, template.template_key, template.name, template.audience,
              template.category, category.label AS category_label, category.purpose,
              category.audience AS category_audience,
              template.priority, template.title_template, template.body_template,
              template.href_template, template.status, template.version,
              template.created_by, template.updated_by, template.created_at, template.updated_at
       FROM public.platform_notification_templates template
       JOIN public.platform_notification_categories category
         ON category.category = template.category
       ORDER BY template.updated_at DESC, template.id DESC
       LIMIT 200`,
    );
    await recordAdminAction(admin, "notification_templates.read", "platform_notification_templates", {
      resultCount: result.rowCount ?? 0,
    });
    return NextResponse.json({ templates: result.rows }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return jsonError(error, "Unable to load notification templates.");
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const admin = await requireAdminPermission(request, "notifications.templates.manage");
    const body: unknown = await request.json();
    if (!isRecord(body)) throw new NotificationValidationError("Provide a notification template.");
    const copy = validateNotificationCopy({
      name: body.name,
      titleTemplate: body.titleTemplate,
      bodyTemplate: body.bodyTemplate,
      hrefTemplate: body.hrefTemplate,
    });
    const key = typeof body.templateKey === "string" ? body.templateKey.trim() : "";
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(key) || key.length > 100) {
      throw new NotificationValidationError("Use a lowercase, hyphen-separated template key.");
    }
    if (!isAudience(body.audience)) {
      throw new NotificationValidationError("Choose a supported template audience.");
    }
    if (!isPriority(body.priority ?? "normal")) {
      throw new NotificationValidationError("Choose a supported notification priority.");
    }
    const category = typeof body.category === "string" ? body.category : "";
    const status = body.status === "active" ? "active" : "draft";
    const pool = getPool();
    client = await pool.connect();
    await client.query("BEGIN");
    if (!await categoryIsActive(client, category)) {
      throw new NotificationValidationError("Choose an active notification category.");
    }
    const categoryAudience = await client.query<{ audience: string }>(
      `SELECT audience FROM public.platform_notification_categories WHERE category = $1`,
      [category],
    );
    if (categoryAudience.rows[0]?.audience !== "all" &&
        categoryAudience.rows[0]?.audience !== body.audience) {
      throw new NotificationValidationError("The category does not support this audience.");
    }
    const created = await client.query(
      `INSERT INTO public.platform_notification_templates
        (template_key, name, audience, category, priority, title_template, body_template,
         href_template, status, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)
       RETURNING id::text, template_key, name, audience, category, priority,
                 title_template, body_template, href_template, status, version`,
      [
        key,
        copy.name,
        body.audience,
        category,
        body.priority ?? "normal",
        copy.titleTemplate,
        copy.bodyTemplate,
        copy.hrefTemplate,
        status,
        admin.id,
      ],
    );
    const template = created.rows[0];
    await client.query(
      `INSERT INTO public.platform_notification_template_revisions
         (template_id, version, snapshot, changed_by, change_note)
       VALUES ($1, 1, $2::jsonb, $3, $4)`,
      [template.id, JSON.stringify(template), admin.id, typeof body.changeNote === "string" ? body.changeNote.slice(0, 500) : ""],
    );
    await recordAdminAction(admin, "notification_template.created", "platform_notification_template", {
      templateId: template.id,
      category,
      status,
    }, client);
    await client.query("COMMIT");
    return NextResponse.json({ template, variables: copy.variables }, { status: 201 });
  } catch (error) {
    if (client) await client.query("ROLLBACK");
    if (error instanceof NotificationValidationError || error instanceof SyntaxError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
      return NextResponse.json({ error: "That template key is already in use." }, { status: 409 });
    }
    return jsonError(error, "Unable to create notification template.");
  } finally {
    client?.release();
  }
}
