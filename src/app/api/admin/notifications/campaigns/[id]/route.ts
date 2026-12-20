import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { getPool } from "@/lib/admin/db";
import { recordAdminAction, requireAdminPermission } from "@/lib/admin/auth";
import { jsonError } from "@/lib/admin/http";
import {
  isRecord,
  NotificationValidationError,
  previewNotificationCampaign,
  deliverNotificationCampaign,
  validateNotificationCopy,
  type NotificationAudience,
  type NotificationPriority,
} from "@/lib/admin/notifications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

function validId(value: string): boolean {
  return /^\d+$/.test(value) && BigInt(value) > 0n;
}

function isAudience(value: unknown): value is NotificationAudience {
  return value === "consumer" || value === "business" ||
    value === "administrator" || value === "all";
}

function isPriority(value: unknown): value is NotificationPriority {
  return value === "low" || value === "normal" || value === "high" || value === "urgent";
}

async function resolveDraft(client: PoolClient, body: Record<string, unknown>, previous?: Record<string, unknown>) {
  const name = typeof body.name === "string" ? body.name.trim() : String(previous?.name ?? "");
  const audience = body.audience ?? previous?.audience;
  if (!isAudience(audience)) throw new NotificationValidationError("Choose a supported campaign audience.");
  const priority = body.priority ?? previous?.priority ?? "normal";
  if (!isPriority(priority)) throw new NotificationValidationError("Choose a supported priority.");
  if (body.templateId !== undefined && body.templateId !== null && body.templateId !== "" &&
      (typeof body.templateId !== "string" || !/^\d+$/.test(body.templateId))) {
    throw new NotificationValidationError("Choose a valid active template.");
  }
  const templateId = body.templateId === null
    ? null
    : typeof body.templateId === "string" && /^\d+$/.test(body.templateId)
      ? body.templateId
      : previous?.template_id ? String(previous.template_id) : null;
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
    : typeof body.category === "string" ? body.category : String(previous?.category ?? "");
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
    titleTemplate: template ? template.title_template : body.titleTemplate ?? previous?.title_template,
    bodyTemplate: template ? template.body_template : body.bodyTemplate ?? previous?.body_template,
    hrefTemplate: template ? template.href_template : body.hrefTemplate ?? previous?.href_template,
  });
  return {
    name: copy.name,
    audience,
    category,
    purpose: rule.rows[0].purpose,
    priority: template ? template.priority : priority,
    templateId: template ? String(template.id) : templateId,
    titleTemplate: copy.titleTemplate,
    bodyTemplate: copy.bodyTemplate,
    hrefTemplate: copy.hrefTemplate,
  };
}

export async function GET(request: NextRequest, context: RouteContext): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const admin = await requireAdminPermission(request, "notifications.read");
    const { id } = await context.params;
    if (!validId(id)) return NextResponse.json({ error: "Campaign not found." }, { status: 404 });
    client = await getPool().connect();
    const [campaign, runs] = await Promise.all([
      client.query(
        `SELECT id::text, template_id::text, name, audience, category, purpose, priority,
                title_template, body_template, href_template, status, scheduled_at,
                expires_at, created_by, updated_by, published_by, published_at,
                created_at, updated_at
         FROM public.platform_notification_campaigns WHERE id = $1`,
        [id],
      ),
      client.query(
        `SELECT id::text, status, targeted_count, delivered_count, suppressed_count,
                failed_count, error_code, started_at, completed_at, triggered_by
         FROM public.platform_notification_campaign_runs
         WHERE campaign_id = $1 ORDER BY started_at DESC`,
        [id],
      ),
    ]);
    if (!campaign.rowCount) return NextResponse.json({ error: "Campaign not found." }, { status: 404 });
    const preview = await previewNotificationCampaign(client, campaign.rows[0]);
    await recordAdminAction(admin, "notification_campaign.read", "platform_notification_campaign", {
      campaignId: id,
    });
    return NextResponse.json({
      campaign: campaign.rows[0],
      runs: runs.rows,
      preview,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return jsonError(error, "Unable to load notification campaign details.");
  } finally {
    client?.release();
  }
}

export async function PATCH(request: NextRequest, context: RouteContext): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const admin = await requireAdminPermission(request, "notifications.campaigns.manage");
    const { id } = await context.params;
    if (!validId(id)) return NextResponse.json({ error: "Campaign not found." }, { status: 404 });
    const body: unknown = await request.json();
    if (!isRecord(body) || typeof body.action !== "string") {
      throw new NotificationValidationError("Choose a valid campaign action.");
    }
    if (!["save", "schedule", "publish", "cancel"].includes(body.action)) {
      throw new NotificationValidationError("Choose a supported campaign action.");
    }
    const pool = getPool();
    client = await pool.connect();
    await client.query("BEGIN");
    const currentResult = await client.query(
      `SELECT * FROM public.platform_notification_campaigns WHERE id = $1 FOR UPDATE`,
      [id],
    );
    const current = currentResult.rows[0];
    if (!current) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Campaign not found." }, { status: 404 });
    }
    let updated = current;
    let counts: { targeted: number; delivered: number; suppressed: number } | null = null;
    const action = body.action;

    if (action === "save") {
      if (current.status !== "draft") {
        throw new NotificationValidationError("Only draft campaigns can be edited.");
      }
      const campaign = await resolveDraft(client, body, current);
      const result = await client.query(
        `UPDATE public.platform_notification_campaigns
         SET template_id = $2, name = $3, audience = $4, category = $5,
             purpose = $6, priority = $7, title_template = $8, body_template = $9,
             href_template = $10, updated_by = $11, updated_at = now()
         WHERE id = $1
         RETURNING id::text, name, audience, category, purpose, priority,
                   title_template, body_template, href_template, status, updated_at`,
        [
          id, campaign.templateId, campaign.name, campaign.audience, campaign.category,
          campaign.purpose, campaign.priority, campaign.titleTemplate, campaign.bodyTemplate,
          campaign.hrefTemplate, admin.id,
        ],
      );
      updated = result.rows[0];
    } else if (action === "schedule") {
      if (!["draft", "scheduled"].includes(current.status)) {
        throw new NotificationValidationError("Only draft or scheduled campaigns can be scheduled.");
      }
      const scheduledAt = typeof body.scheduledAt === "string" ? new Date(body.scheduledAt) : null;
      if (!scheduledAt || Number.isNaN(scheduledAt.valueOf()) || scheduledAt <= new Date()) {
        throw new NotificationValidationError("Choose a future schedule date and time.");
      }
      const expiresAt = typeof body.expiresAt === "string" && body.expiresAt
        ? new Date(body.expiresAt)
        : null;
      if (expiresAt && (Number.isNaN(expiresAt.valueOf()) || expiresAt <= scheduledAt)) {
        throw new NotificationValidationError("Expiry must be later than the scheduled delivery time.");
      }
      const result = await client.query(
        `UPDATE public.platform_notification_campaigns
         SET status = 'scheduled', scheduled_at = $2, expires_at = $3,
             updated_by = $4, updated_at = now()
         WHERE id = $1
         RETURNING id::text, name, audience, category, purpose, priority, status,
                   scheduled_at, expires_at, updated_at`,
        [id, scheduledAt.toISOString(), expiresAt?.toISOString() ?? null, admin.id],
      );
      updated = result.rows[0];
    } else if (action === "publish") {
      if (current.status === "published") {
        throw new NotificationValidationError("This campaign has already been published.");
      }
      counts = await deliverNotificationCampaign(client, id, admin.id);
      updated = (await client.query(
        `SELECT id::text, name, audience, category, purpose, priority, status,
                scheduled_at, published_at, updated_at
         FROM public.platform_notification_campaigns WHERE id = $1`,
        [id],
      )).rows[0];
    } else {
      if (!["draft", "scheduled"].includes(current.status)) {
        throw new NotificationValidationError("Only draft or scheduled campaigns can be cancelled.");
      }
      const result = await client.query(
        `UPDATE public.platform_notification_campaigns
         SET status = 'cancelled', updated_by = $2, updated_at = now()
         WHERE id = $1
         RETURNING id::text, name, audience, category, purpose, priority, status,
                   scheduled_at, updated_at`,
        [id, admin.id],
      );
      updated = result.rows[0];
    }

    await recordAdminAction(admin, `notification_campaign.${action}`, "platform_notification_campaign", {
      campaignId: id,
      status: updated.status,
      delivered: counts?.delivered ?? null,
      targeted: counts?.targeted ?? null,
    }, client);
    await client.query("COMMIT");
    return NextResponse.json({ campaign: updated, delivery: counts });
  } catch (error) {
    if (client) await client.query("ROLLBACK");
    if (error instanceof NotificationValidationError || error instanceof SyntaxError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return jsonError(error, "Unable to update notification campaign.");
  } finally {
    client?.release();
  }
}
