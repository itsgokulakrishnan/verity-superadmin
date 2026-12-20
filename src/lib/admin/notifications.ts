import type { Pool, PoolClient } from "pg";

export const NOTIFICATION_VARIABLES = ["accountName", "businessName", "actionUrl"] as const;
export type NotificationVariable = (typeof NOTIFICATION_VARIABLES)[number];
export type NotificationPriority = "low" | "normal" | "high" | "urgent";
export type NotificationAudience = "consumer" | "business" | "administrator" | "all";

export function isAudience(value: unknown): value is NotificationAudience {
  return value === "consumer" || value === "business" ||
    value === "administrator" || value === "all";
}

export function isPriority(value: unknown): value is NotificationPriority {
  return value === "low" || value === "normal" || value === "high" || value === "urgent";
}

export class NotificationValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotificationValidationError";
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function safeNotificationPath(value: unknown): string | null {
  if (
    typeof value !== "string" ||
    value.length > 500 ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    /[\u0000-\u001f<>\\]/.test(value)
  ) {
    return null;
  }
  const rawPath = value.split(/[?#]/, 1)[0].replaceAll("{{actionUrl}}", "/account");
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(rawPath);
  } catch {
    return null;
  }
  if (decodedPath.split("/").some((segment) => segment === "." || segment === "..")) return null;
  const withoutVariables = value.replaceAll("{{actionUrl}}", "/account");
  if (!withoutVariables.startsWith("/") || withoutVariables.startsWith("//")) return null;
  try {
    const url = new URL(withoutVariables, "https://verity.invalid");
    if (url.origin !== "https://verity.invalid" || url.pathname.split("/").includes("..")) return null;
  } catch {
    return null;
  }
  return value;
}

export function validateTemplateVariables(value: string): NotificationVariable[] {
  const variables = [...value.matchAll(/{{([A-Za-z][A-Za-z0-9]*)}}/g)]
    .map((match) => match[1]);
  const unique = [...new Set(variables)];
  if (unique.some((variable) => !NOTIFICATION_VARIABLES.includes(variable as NotificationVariable))) {
    throw new NotificationValidationError("Use only {{accountName}}, {{businessName}}, and {{actionUrl}} variables.");
  }
  if (value.replace(/{{[A-Za-z][A-Za-z0-9]*}}/g, "").includes("{{") ||
      value.replace(/{{[A-Za-z][A-Za-z0-9]*}}/g, "").includes("}}")) {
    throw new NotificationValidationError("Dynamic variables must use the exact {{variableName}} format.");
  }
  return unique as NotificationVariable[];
}

export function validateNotificationCopy(input: {
  name: unknown;
  titleTemplate: unknown;
  bodyTemplate: unknown;
  hrefTemplate: unknown;
}): {
  name: string;
  titleTemplate: string;
  bodyTemplate: string;
  hrefTemplate: string;
  variables: NotificationVariable[];
} {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const titleTemplate = typeof input.titleTemplate === "string" ? input.titleTemplate.trim() : "";
  const bodyTemplate = typeof input.bodyTemplate === "string" ? input.bodyTemplate.trim() : "";
  const hrefTemplate = typeof input.hrefTemplate === "string" ? input.hrefTemplate.trim() : "";
  if (name.length < 2 || name.length > 120) {
    throw new NotificationValidationError("Template or campaign name must be between 2 and 120 characters.");
  }
  if (titleTemplate.length < 1 || titleTemplate.length > 160) {
    throw new NotificationValidationError("Notification title must be between 1 and 160 characters.");
  }
  if (bodyTemplate.length < 1 || bodyTemplate.length > 500) {
    throw new NotificationValidationError("Notification body must be between 1 and 500 characters.");
  }
  if (!safeNotificationPath(hrefTemplate)) {
    throw new NotificationValidationError("Use a safe, same-platform path for the notification link.");
  }
  const variables = [
    ...new Set([
      ...validateTemplateVariables(titleTemplate),
      ...validateTemplateVariables(bodyTemplate),
      ...validateTemplateVariables(hrefTemplate),
    ]),
  ];
  if (validateTemplateVariables(hrefTemplate).some((variable) => variable !== "actionUrl")) {
    throw new NotificationValidationError("Notification links may use only the {{actionUrl}} variable.");
  }
  return { name, titleTemplate, bodyTemplate, hrefTemplate, variables };
}

type CampaignRow = {
  id: string;
  name: string;
  audience: NotificationAudience;
  category: string;
  purpose: "transactional" | "promotional";
  priority: NotificationPriority;
  title_template: string;
  body_template: string;
  href_template: string;
  status: string;
  scheduled_at: Date | null;
  expires_at: Date | null;
};

type DeliveryCounts = {
  targeted: number;
  delivered: number;
  suppressed: number;
};

export async function previewNotificationCampaign(
  client: PoolClient,
  campaign: Pick<CampaignRow, "audience" | "category">,
): Promise<{ targeted: number; eligible: number }> {
  const counts: { targeted: number; eligible: number }[] = [];
  if (campaign.audience === "consumer" || campaign.audience === "all") {
    const result = await client.query<{ targeted: string; eligible: string }>(
      `SELECT count(*)::text AS targeted,
              count(*) FILTER (
                WHERE category.mandatory OR COALESCE(preference.enabled, category.default_enabled)
              )::text AS eligible
       FROM neon_auth."user" account
       CROSS JOIN public.platform_notification_categories category
       LEFT JOIN public.platform_notification_preferences preference
         ON preference.user_id = account.id::text AND preference.category = category.category
       WHERE category.category = $1 AND category.active = true
         AND account."emailVerified" = true AND account.banned = false
         AND NOT EXISTS (
           SELECT 1 FROM public.platform_admin_memberships admin
           WHERE admin.user_id = account.id::text AND admin.status = 'active'
         )
         AND NOT EXISTS (
           SELECT 1 FROM public.workspace_memberships member
           WHERE member.user_id = account.id::text AND member.status = 'active'
         )`,
      [campaign.category],
    );
    counts.push({
      targeted: Number(result.rows[0]?.targeted ?? 0),
      eligible: Number(result.rows[0]?.eligible ?? 0),
    });
  }
  if (campaign.audience === "business" || campaign.audience === "all") {
    const result = await client.query<{ targeted: string; eligible: string }>(
      `SELECT count(*)::text AS targeted,
              count(*) FILTER (
                WHERE category.mandatory OR COALESCE(preference.enabled, category.default_enabled)
              )::text AS eligible
       FROM public.workspace_memberships member
       JOIN public.business_workspaces workspace
         ON workspace.id = member.workspace_id AND workspace.status = 'active'
       JOIN neon_auth."user" account ON account.id::text = member.user_id
       CROSS JOIN public.platform_notification_categories category
       LEFT JOIN public.platform_notification_preferences preference
         ON preference.user_id = member.user_id AND preference.category = category.category
       WHERE member.status = 'active'
         AND account."emailVerified" = true AND account.banned = false
         AND category.category = $1 AND category.active = true`,
      [campaign.category],
    );
    counts.push({
      targeted: Number(result.rows[0]?.targeted ?? 0),
      eligible: Number(result.rows[0]?.eligible ?? 0),
    });
  }
  if (campaign.audience === "administrator" || campaign.audience === "all") {
    const result = await client.query<{ targeted: string; eligible: string }>(
      `SELECT count(*)::text AS targeted,
              count(*) FILTER (
                WHERE category.mandatory OR COALESCE(preference.enabled, category.default_enabled)
              )::text AS eligible
       FROM public.platform_admin_memberships membership
       JOIN neon_auth."user" account ON account.id::text = membership.user_id
       CROSS JOIN public.platform_notification_categories category
       LEFT JOIN public.platform_notification_preferences preference
         ON preference.user_id = membership.user_id AND preference.category = category.category
       WHERE membership.status = 'active'
         AND account."emailVerified" = true AND account.banned = false
         AND category.category = $1 AND category.active = true`,
      [campaign.category],
    );
    counts.push({
      targeted: Number(result.rows[0]?.targeted ?? 0),
      eligible: Number(result.rows[0]?.eligible ?? 0),
    });
  }
  return counts.reduce(
    (total, current) => ({
      targeted: total.targeted + current.targeted,
      eligible: total.eligible + current.eligible,
    }),
    { targeted: 0, eligible: 0 },
  );
}

function isDue(row: CampaignRow): boolean {
  return row.status === "scheduled" &&
    row.scheduled_at !== null &&
    row.scheduled_at.valueOf() <= Date.now();
}

async function deliverConsumerCampaign(
  client: PoolClient,
  campaign: CampaignRow,
): Promise<DeliveryCounts> {
  const target = await client.query<{ count: string }>(
    `SELECT count(*)::text AS count
     FROM neon_auth."user" account
     WHERE account."emailVerified" = true
       AND account.banned = false
       AND NOT EXISTS (
         SELECT 1 FROM public.platform_admin_memberships admin
         WHERE admin.user_id = account.id::text AND admin.status = 'active'
       )
       AND NOT EXISTS (
         SELECT 1 FROM public.workspace_memberships member
         WHERE member.user_id = account.id::text AND member.status = 'active'
       )`,
  );
  const eligible = await client.query(
    `INSERT INTO public.consumer_account_notifications
       (user_id, notification_type, category, title, body, resource_path,
        purpose, priority, delivery_status, campaign_id, idempotency_key)
     SELECT account.id::text,
            $2,
            $2,
            left(replace(replace(replace($3, '{{accountName}}', COALESCE(NULLIF(account.name, ''), 'there')),
              '{{businessName}}', ''), '{{actionUrl}}', $6), 160),
            left(replace(replace(replace($4, '{{accountName}}', COALESCE(NULLIF(account.name, ''), 'there')),
              '{{businessName}}', ''), '{{actionUrl}}', $6), 500),
            replace(replace(replace($6, '{{accountName}}', COALESCE(NULLIF(account.name, ''), 'there')),
              '{{businessName}}', ''), '{{actionUrl}}', '/account'),
            $5, $7, 'delivered', $1::bigint,
            'campaign:' || ($1::bigint)::text || ':consumer:' || account.id::text
     FROM neon_auth."user" account
     LEFT JOIN public.platform_notification_preferences preference
       ON preference.user_id = account.id::text AND preference.category = $2
     JOIN public.platform_notification_categories category
       ON category.category = $2 AND category.active = true
     WHERE account."emailVerified" = true
       AND account.banned = false
       AND NOT EXISTS (
         SELECT 1 FROM public.platform_admin_memberships admin
         WHERE admin.user_id = account.id::text AND admin.status = 'active'
       )
       AND NOT EXISTS (
         SELECT 1 FROM public.workspace_memberships member
         WHERE member.user_id = account.id::text AND member.status = 'active'
       )
       AND (category.mandatory OR COALESCE(preference.enabled, category.default_enabled))
     ON CONFLICT (idempotency_key)
       WHERE idempotency_key IS NOT NULL DO NOTHING
     RETURNING id`,
    [
      campaign.id,
      campaign.category,
      campaign.title_template,
      campaign.body_template,
      campaign.purpose,
      campaign.href_template,
      campaign.priority,
    ],
  );
  const targeted = Number(target.rows[0]?.count ?? 0);
  return {
    targeted,
    delivered: eligible.rowCount ?? 0,
    suppressed: Math.max(0, targeted - (eligible.rowCount ?? 0)),
  };
}

async function deliverBusinessCampaign(
  client: PoolClient,
  campaign: CampaignRow,
): Promise<DeliveryCounts> {
  const target = await client.query<{ count: string }>(
    `SELECT count(*)::text AS count
     FROM public.workspace_memberships member
     JOIN public.business_workspaces workspace
       ON workspace.id = member.workspace_id AND workspace.status = 'active'
     JOIN neon_auth."user" account ON account.id::text = member.user_id
     WHERE member.status = 'active'
       AND account."emailVerified" = true AND account.banned = false`,
  );
  const inserted = await client.query(
    `INSERT INTO public.workspace_notifications
       (workspace_id, recipient_user_id, category, title, body, href,
        purpose, priority, delivery_status, campaign_id, idempotency_key)
     SELECT member.workspace_id,
            member.user_id,
            $2,
            left(replace(replace(replace($3, '{{accountName}}', COALESCE(NULLIF(account.name, ''), 'there')),
              '{{businessName}}', workspace.name), '{{actionUrl}}', $6), 160),
            left(replace(replace(replace($4, '{{accountName}}', COALESCE(NULLIF(account.name, ''), 'there')),
              '{{businessName}}', workspace.name), '{{actionUrl}}', $6), 500),
            replace(replace(replace($6, '{{accountName}}', COALESCE(NULLIF(account.name, ''), 'there')),
              '{{businessName}}', workspace.name), '{{actionUrl}}', '/screens/notifications_activity.html'),
            $5, $7, 'delivered', $1::bigint,
            'campaign:' || ($1::bigint)::text || ':business:' || member.workspace_id::text || ':' || member.user_id
     FROM public.workspace_memberships member
     JOIN public.business_workspaces workspace
       ON workspace.id = member.workspace_id AND workspace.status = 'active'
     JOIN neon_auth."user" account ON account.id::text = member.user_id
     LEFT JOIN public.platform_notification_preferences preference
       ON preference.user_id = member.user_id AND preference.category = $2
     JOIN public.platform_notification_categories category
       ON category.category = $2 AND category.active = true
     WHERE member.status = 'active'
       AND account."emailVerified" = true AND account.banned = false
       AND (category.mandatory OR COALESCE(preference.enabled, category.default_enabled))
     ON CONFLICT (campaign_id, workspace_id, recipient_user_id)
       WHERE campaign_id IS NOT NULL AND recipient_user_id IS NOT NULL DO NOTHING
     RETURNING id`,
    [
      campaign.id,
      campaign.category,
      campaign.title_template,
      campaign.body_template,
      campaign.purpose,
      campaign.href_template,
      campaign.priority,
    ],
  );
  const targeted = Number(target.rows[0]?.count ?? 0);
  return {
    targeted,
    delivered: inserted.rowCount ?? 0,
    suppressed: Math.max(0, targeted - (inserted.rowCount ?? 0)),
  };
}

async function deliverAdminCampaign(
  client: PoolClient,
  campaign: CampaignRow,
): Promise<DeliveryCounts> {
  const target = await client.query<{ count: string }>(
    `SELECT count(*)::text AS count
     FROM public.platform_admin_memberships membership
     JOIN neon_auth."user" account ON account.id::text = membership.user_id
     WHERE membership.status = 'active'
       AND account."emailVerified" = true AND account.banned = false`,
  );
  const inserted = await client.query(
    `INSERT INTO public.platform_admin_notifications
       (user_id, category, title, body, href, priority, source,
        delivery_status, campaign_id, idempotency_key)
     SELECT membership.user_id,
            $2,
            left(replace(replace(replace($3, '{{accountName}}', COALESCE(NULLIF(account.name, ''), 'there')),
              '{{businessName}}', ''), '{{actionUrl}}', $5), 160),
            left(replace(replace(replace($4, '{{accountName}}', COALESCE(NULLIF(account.name, ''), 'there')),
              '{{businessName}}', ''), '{{actionUrl}}', $5), 500),
            replace(replace(replace($5, '{{accountName}}', COALESCE(NULLIF(account.name, ''), 'there')),
              '{{businessName}}', ''), '{{actionUrl}}', '/admin/notifications'),
            $6, 'campaign', 'delivered', $1::bigint,
            'campaign:' || ($1::bigint)::text || ':administrator:' || membership.user_id
     FROM public.platform_admin_memberships membership
     JOIN neon_auth."user" account ON account.id::text = membership.user_id
     LEFT JOIN public.platform_notification_preferences preference
       ON preference.user_id = membership.user_id AND preference.category = $2
     JOIN public.platform_notification_categories category
       ON category.category = $2 AND category.active = true
     WHERE membership.status = 'active'
       AND account."emailVerified" = true AND account.banned = false
       AND (category.mandatory OR COALESCE(preference.enabled, category.default_enabled))
     ON CONFLICT (idempotency_key)
       WHERE idempotency_key IS NOT NULL DO NOTHING
     RETURNING id`,
    [
      campaign.id,
      campaign.category,
      campaign.title_template,
      campaign.body_template,
      campaign.href_template,
      campaign.priority,
    ],
  );
  const targeted = Number(target.rows[0]?.count ?? 0);
  return {
    targeted,
    delivered: inserted.rowCount ?? 0,
    suppressed: Math.max(0, targeted - (inserted.rowCount ?? 0)),
  };
}

export async function deliverNotificationCampaign(
  client: PoolClient,
  campaignId: string,
  actorId: string | null,
  requireDue = false,
): Promise<{ targeted: number; delivered: number; suppressed: number } | null> {
  const result = await client.query<CampaignRow>(
    `SELECT campaign.id::text, campaign.name, campaign.audience, campaign.category,
            campaign.purpose, campaign.priority, campaign.title_template,
            campaign.body_template, campaign.href_template, campaign.status,
            campaign.scheduled_at, campaign.expires_at
     FROM public.platform_notification_campaigns campaign
     WHERE campaign.id = $1
     FOR UPDATE`,
    [campaignId],
  );
  const campaign = result.rows[0];
  if (!campaign) throw new NotificationValidationError("Campaign not found.");
  if (campaign.status === "published") return null;
  if (campaign.status === "cancelled") {
    throw new NotificationValidationError("Cancelled campaigns cannot be published.");
  }
  if (requireDue && !isDue(campaign)) return null;
  if (!requireDue && campaign.status !== "draft" && !isDue(campaign)) {
    throw new NotificationValidationError("Only a draft or due scheduled campaign can be published.");
  }
  if (campaign.expires_at && campaign.expires_at.valueOf() <= Date.now()) {
    await client.query(
      `UPDATE public.platform_notification_campaigns
       SET status = 'cancelled', updated_at = now(), updated_by = COALESCE($2, updated_by)
       WHERE id = $1`,
      [campaign.id, actorId],
    );
    return { targeted: 0, delivered: 0, suppressed: 0 };
  }

  await client.query(
    `INSERT INTO public.platform_notification_campaign_runs
       (campaign_id, status, triggered_by)
     VALUES ($1, 'running', $2)`,
    [campaign.id, actorId],
  );

  const counts: DeliveryCounts[] = [];
  if (campaign.audience === "consumer" || campaign.audience === "all") {
    counts.push(await deliverConsumerCampaign(client, campaign));
  }
  if (campaign.audience === "business" || campaign.audience === "all") {
    counts.push(await deliverBusinessCampaign(client, campaign));
  }
  if (campaign.audience === "administrator" || campaign.audience === "all") {
    counts.push(await deliverAdminCampaign(client, campaign));
  }

  const aggregate = counts.reduce(
    (total, current) => ({
      targeted: total.targeted + current.targeted,
      delivered: total.delivered + current.delivered,
      suppressed: total.suppressed + current.suppressed,
    }),
    { targeted: 0, delivered: 0, suppressed: 0 },
  );
  await client.query(
    `UPDATE public.platform_notification_campaign_runs
     SET status = 'completed', targeted_count = $2, delivered_count = $3,
         suppressed_count = $4, completed_at = now()
     WHERE id = (
       SELECT id FROM public.platform_notification_campaign_runs
       WHERE campaign_id = $1 AND status = 'running'
       ORDER BY id DESC LIMIT 1
     )`,
    [campaign.id, aggregate.targeted, aggregate.delivered, aggregate.suppressed],
  );
  await client.query(
    `UPDATE public.platform_notification_campaigns
     SET status = 'published', published_by = $2, published_at = now(),
         updated_by = COALESCE($2, updated_by), updated_at = now()
     WHERE id = $1`,
    [campaign.id, actorId],
  );
  return aggregate;
}

export async function processDueNotificationCampaigns(
  pool: Pool,
  actorId: string | null = null,
): Promise<{ processed: number; failures: string[] }> {
  const due = await pool.query<{ id: string }>(
    `SELECT id::text
     FROM public.platform_notification_campaigns
     WHERE status = 'scheduled' AND scheduled_at <= now()
     ORDER BY scheduled_at, id
     LIMIT 25`,
  );
  let processed = 0;
  const failures: string[] = [];
  for (const { id } of due.rows) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await deliverNotificationCampaign(client, id, actorId, true);
      await client.query("COMMIT");
      if (result) processed += 1;
    } catch (error) {
      await client.query("ROLLBACK");
      failures.push(id);
      await pool.query(
        `INSERT INTO public.platform_notification_campaign_runs
           (campaign_id, status, failed_count, error_code, triggered_by, completed_at)
         VALUES ($1, 'failed', 1, $2, $3, now())`,
        [
          id,
          error instanceof Error && "code" in error && typeof error.code === "string"
            ? error.code.slice(0, 80)
            : "delivery_failed",
          actorId,
        ],
      );
    } finally {
      client.release();
    }
  }
  return { processed, failures };
}
