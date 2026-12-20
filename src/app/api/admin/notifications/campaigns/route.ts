import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { getPool } from "@/lib/admin/db";
import { recordAdminAction, requireAdminPermission } from "@/lib/admin/auth";
import { jsonError } from "@/lib/admin/http";
import {
  isRecord,
  NotificationValidationError,
  previewNotificationCampaign,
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

async function campaignFields(client: PoolClient, body: Record<string, unknown>) {
  const audience = body.audience;
  if (!isAudience(audience)) throw new NotificationValidationError("Choose a supported campaign audience.");
  if (!isPriority(body.priority ?? "normal")) throw new NotificationValidationError("Choose a supported priority.");
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (body.templateId !== undefined && body.templateId !== null && body.templateId !== "" &&
      (typeof body.templateId !== "string" || !/^\d+$/.test(body.templateId))) {
    throw new NotificationValidationError("Choose a valid active template.");
  }
  const templateId = typeof body.templateId === "string" && /^\d+$/.test(body.templateId)
    ? body.templateId
    : null;
  let template: Record<string, unknown> | null = null;
  if (templateId) {
    const result = await client.query(
      `SELECT id::text, audience, category, priority, title_template, body_template, href_template
       FROM public.platform_notification_templates
       WHERE id = $1 AND status = 'active'`,
      [templateId],
    );
    template = result.rows[0] ?? null;
    if (!template) throw new NotificationValidationError("Choose an active template.");
    if (template.audience !== "all" && template.audience !== audience) {
      throw new NotificationValidationError("The selected template does not support this audience.");
    }
  }
  const category = template
    ? String(template.category)
    : typeof body.category === "string" ? body.category : "";
  const rule = await client.query<{ purpose: "transactional" | "promotional"; audience: string }>(
    `SELECT purpose, audience FROM public.platform_notification_categories
     WHERE category = $1 AND active = true`,
    [category],
  );
  if (!rule.rowCount) throw new NotificationValidationError("Choose an active notification category.");
  if (rule.rows[0].audience !== "all" && rule.rows[0].audience !== audience) {
    throw new NotificationValidationError("The category does not support this audience.");
  }
  const copy = validateNotificationCopy({
    name,
    titleTemplate: template ? template.title_template : body.titleTemplate,
    bodyTemplate: template ? template.body_template : body.bodyTemplate,
    hrefTemplate: template ? template.href_template : body.hrefTemplate,
  });
  return {
    name: copy.name,
    audience,
    category,
    purpose: rule.rows[0].purpose,
    priority: template ? template.priority : body.priority ?? "normal",
    templateId: template ? String(template.id) : null,
    titleTemplate: copy.titleTemplate,
    bodyTemplate: copy.bodyTemplate,
    hrefTemplate: copy.hrefTemplate,
  };
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "notifications.read");
    const result = await getPool().query(
      `SELECT campaign.id::text, campaign.name, campaign.audience, campaign.category,
              category.label AS category_label, campaign.purpose, campaign.priority,
              campaign.status, campaign.scheduled_at, campaign.expires_at,
              campaign.created_by, campaign.updated_by, campaign.published_by,
              campaign.published_at, campaign.created_at, campaign.updated_at,
              COALESCE(sum(run.targeted_count), 0)::int AS targeted,
              COALESCE(sum(run.delivered_count), 0)::int AS delivered,
              COALESCE(sum(run.suppressed_count), 0)::int AS suppressed,
              COALESCE(sum(run.failed_count), 0)::int AS failed
       FROM public.platform_notification_campaigns campaign
       JOIN public.platform_notification_categories category
         ON category.category = campaign.category
       LEFT JOIN public.platform_notification_campaign_runs run
         ON run.campaign_id = campaign.id
       GROUP BY campaign.id, category.label
       ORDER BY campaign.updated_at DESC, campaign.id DESC
       LIMIT 200`,
    );
    await recordAdminAction(admin, "notification_campaigns.read", "platform_notification_campaigns", {
      resultCount: result.rowCount ?? 0,
    });
    return NextResponse.json({ campaigns: result.rows }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return jsonError(error, "Unable to load notification campaigns.");
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const admin = await requireAdminPermission(request, "notifications.campaigns.manage");
    const body: unknown = await request.json();
    if (!isRecord(body)) throw new NotificationValidationError("Provide a notification campaign.");
    const pool = getPool();
    client = await pool.connect();
    await client.query("BEGIN");
    const campaign = await campaignFields(client, body);
    const created = await client.query(
      `INSERT INTO public.platform_notification_campaigns
        (template_id, name, audience, category, purpose, priority,
         title_template, body_template, href_template, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)
       RETURNING id::text, name, audience, category, purpose, priority,
                 title_template, body_template, href_template, status, created_at`,
      [
        campaign.templateId,
        campaign.name,
        campaign.audience,
        campaign.category,
        campaign.purpose,
        campaign.priority,
        campaign.titleTemplate,
        campaign.bodyTemplate,
        campaign.hrefTemplate,
        admin.id,
      ],
    );
    const row = created.rows[0];
    const preview = await previewNotificationCampaign(client, row);
    await recordAdminAction(admin, "notification_campaign.created", "platform_notification_campaign", {
      campaignId: row.id,
      audience: row.audience,
      category: row.category,
      estimatedRecipients: preview.eligible,
    }, client);
    await client.query("COMMIT");
    return NextResponse.json({ campaign: row, preview }, { status: 201 });
  } catch (error) {
    if (client) await client.query("ROLLBACK");
    if (error instanceof NotificationValidationError || error instanceof SyntaxError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return jsonError(error, "Unable to create notification campaign.");
  } finally {
    client?.release();
  }
}
