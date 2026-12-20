import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { getPool } from "@/lib/admin/db";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { hasAdminPermission } from "@/lib/admin/permissions";
import { jsonError } from "@/lib/admin/http";
import { SUPPORT_PRIORITIES } from "@/lib/admin/support";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    await requireAdminPermission(request, "support.read");
    const result = await getPool().query(
      `SELECT priority, first_response_minutes, resolution_minutes, updated_at
       FROM public.platform_admin_support_sla_policies
       ORDER BY CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END`,
    );
    return NextResponse.json({ policies: result.rows }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return jsonError(error, "Unable to load support response deadlines.");
  }
}

export async function PATCH(request: NextRequest): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const admin = await requireAdminPermission(request, "support.read");
    if (!hasAdminPermission(admin.role, "support.sla.manage")) {
      return NextResponse.json({ error: "You do not have permission to change support deadlines." }, { status: 403 });
    }
    const payload: unknown = await request.json().catch(() => null);
    if (typeof payload !== "object" || payload === null || Array.isArray(payload) ||
      !Array.isArray((payload as Record<string, unknown>).policies)) {
      return NextResponse.json({ error: "Provide response and resolution deadlines for each priority." }, { status: 400 });
    }
    const policies = (payload as { policies: unknown[] }).policies;
    if (policies.length !== SUPPORT_PRIORITIES.length) {
      return NextResponse.json({ error: "Provide exactly one deadline policy for each priority." }, { status: 400 });
    }
    const normalized = policies.map((policy) => {
      if (typeof policy !== "object" || policy === null || Array.isArray(policy)) return null;
      const row = policy as Record<string, unknown>;
      return {
        priority: typeof row.priority === "string" ? row.priority : "",
        firstResponseMinutes: row.firstResponseMinutes,
        resolutionMinutes: row.resolutionMinutes,
      };
    });
    if (
      normalized.some((policy) => !policy ||
        !SUPPORT_PRIORITIES.includes(policy.priority as (typeof SUPPORT_PRIORITIES)[number]) ||
        !Number.isInteger(policy.firstResponseMinutes) ||
        Number(policy.firstResponseMinutes) < 1 || Number(policy.firstResponseMinutes) > 100800 ||
        !Number.isInteger(policy.resolutionMinutes) ||
        Number(policy.resolutionMinutes) < 1 || Number(policy.resolutionMinutes) > 201600) ||
      new Set(normalized.map((policy) => policy?.priority)).size !== SUPPORT_PRIORITIES.length ||
      SUPPORT_PRIORITIES.some((priority) => !normalized.some((policy) => policy?.priority === priority))
    ) {
      return NextResponse.json({ error: "Each priority must have valid response and resolution deadlines." }, { status: 400 });
    }

    client = await getPool().connect();
    await client.query("BEGIN");
    for (const policy of normalized) {
      if (!policy) continue;
      await client.query(
        `INSERT INTO public.platform_admin_support_sla_policies
           (priority, first_response_minutes, resolution_minutes, updated_by, updated_at)
         VALUES ($1, $2, $3, $4, now())
         ON CONFLICT (priority) DO UPDATE
           SET first_response_minutes = EXCLUDED.first_response_minutes,
               resolution_minutes = EXCLUDED.resolution_minutes,
               updated_by = EXCLUDED.updated_by,
               updated_at = now()`,
        [policy.priority, policy.firstResponseMinutes, policy.resolutionMinutes, admin.id],
      );
    }
    await recordAdminAction(admin, "support.sla.update", "support_sla_policies", {
      priorityCount: normalized.length,
    }, client);
    await client.query("COMMIT");
    return NextResponse.json({ updated: true });
  } catch (error) {
    if (client) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Support SLA rollback failed:", rollbackError);
      }
    }
    return jsonError(error, "Unable to update support response deadlines.");
  } finally {
    client?.release();
  }
}
