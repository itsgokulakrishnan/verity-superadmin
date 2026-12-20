import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { checkEvidenceStorageHealth } from "@/lib/admin/evidence-storage";
import { getPool } from "@/lib/admin/db";
import { jsonError } from "@/lib/admin/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validThresholds(value: unknown, current: Record<string, number>): value is Record<string, number> {
  if (!isObject(value) || Object.keys(value).length !== Object.keys(current).length) return false;
  for (const [key, existing] of Object.entries(current)) {
    const candidate = value[key];
    if (typeof candidate !== "number" || !Number.isFinite(candidate)) return false;
    if (key === "minimum_delta") {
      if (candidate < 0.5 || candidate > 4) return false;
    } else if (key === "minimum_conversion_rate") {
      if (candidate < 0.1 || candidate > 1) return false;
    } else if (!Number.isInteger(candidate) || candidate < 1 || candidate > 10000) {
      return false;
    }
    if (typeof existing !== "number") return false;
  }
  return true;
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "trust.rules.manage");
    const pool = getPool();
    const [rules, versions] = await Promise.all([
      pool.query(
        `SELECT rule_key, title, description, enabled, severity, thresholds,
                data_source, unavailable_reason, manual_review_required, version, updated_at
         FROM public.platform_admin_trust_rules ORDER BY title`,
      ),
      pool.query(
        `SELECT rule_key, version, enabled, severity, thresholds, changed_by,
                change_reason, created_at
         FROM public.platform_admin_trust_rule_versions
         ORDER BY created_at DESC LIMIT 200`,
      ),
    ]);
    await recordAdminAction(admin, "trust.rules.read", "trust_rules");
    return NextResponse.json({ rules: rules.rows, versions: versions.rows }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return jsonError(error, "Unable to load trust rule configuration.");
  }
}

export async function PATCH(request: NextRequest): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const admin = await requireAdminPermission(request, "trust.rules.manage");
    const payload: unknown = await request.json().catch(() => null);
    if (!isObject(payload)) return NextResponse.json({ error: "A trust rule update is required." }, { status: 400 });
    const ruleKey = typeof payload.ruleKey === "string" && /^[a-z][a-z0-9_]{2,79}$/.test(payload.ruleKey)
      ? payload.ruleKey : "";
    const enabled = typeof payload.enabled === "boolean" ? payload.enabled : null;
    const severity = ["low", "medium", "high"].includes(String(payload.severity))
      ? String(payload.severity) as "low" | "medium" | "high"
      : null;
    const reason = typeof payload.reason === "string" ? payload.reason.trim() : "";
    if (!ruleKey || enabled === null || !severity || reason.length < 5 || reason.length > 1000) {
      return NextResponse.json({ error: "Provide a valid rule, enabled state, severity and reason (5–1,000 characters)." }, { status: 400 });
    }

    client = await getPool().connect();
    await client.query("BEGIN");
    const current = await client.query<{
      rule_key: string;
      enabled: boolean;
      severity: string;
      thresholds: Record<string, number>;
      version: number;
      manual_review_required: boolean;
    }>(
      `SELECT rule_key, enabled, severity, thresholds, version, manual_review_required
       FROM public.platform_admin_trust_rules WHERE rule_key = $1 FOR UPDATE`,
      [ruleKey],
    );
    if (!current.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Trust rule not found." }, { status: 404 });
    }
    const rule = current.rows[0];
    const thresholds = payload.thresholds === undefined ? rule.thresholds : payload.thresholds;
    if (!validThresholds(thresholds, rule.thresholds)) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Threshold values must match the rule schema and remain within safe bounds." }, { status: 400 });
    }
    if (!rule.manual_review_required) {
      await client.query("ROLLBACK");
      throw new Error("Trust signals must always require manual review.");
    }
    if (ruleKey === "evidence_reuse" && enabled) {
      const healthy = await checkEvidenceStorageHealth();
      if (!healthy) {
        await client.query("ROLLBACK");
        return NextResponse.json({
          error: "Evidence fingerprint checks cannot be enabled until private storage, scanning and retention pass the deployment health check.",
        }, { status: 409 });
      }
    }

    const version = Number(rule.version) + 1;
    const updated = await client.query(
      `UPDATE public.platform_admin_trust_rules
       SET enabled = $2, severity = $3, thresholds = $4::jsonb,
           version = $5, updated_by = $6, updated_at = now(),
           unavailable_reason = CASE
             WHEN rule_key = 'evidence_reuse' AND $2 THEN NULL
             ELSE unavailable_reason
           END
       WHERE rule_key = $1
       RETURNING rule_key, enabled, severity, thresholds, version, unavailable_reason`,
      [ruleKey, enabled, severity, JSON.stringify(thresholds), version, admin.id],
    );
    await client.query(
      `INSERT INTO public.platform_admin_trust_rule_versions
         (rule_key, version, enabled, severity, thresholds, changed_by, change_reason)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)`,
      [ruleKey, version, enabled, severity, JSON.stringify(thresholds), admin.id, reason],
    );
    await recordAdminAction(admin, "trust.rule.updated", "trust_rule", {
      ruleKey,
      version,
      enabled,
      severity,
      reason,
    }, client);
    await client.query("COMMIT");
    return NextResponse.json({ rule: updated.rows[0] }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (client) await client.query("ROLLBACK");
    return jsonError(error, "Unable to update the trust rule.");
  } finally {
    client?.release();
  }
}
