import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { getPool } from "@/lib/admin/db";
import { jsonError } from "@/lib/admin/http";
import { hasAdminPermission } from "@/lib/admin/permissions";
import { validCalendarDate } from "@/lib/admin/business-domain";
import { getTrustSignals, type TrustRule, type TrustSignal } from "@/lib/admin/trust-signals";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type InvestigationKind = "review" | "entity";
type ReviewStatus = "open" | "under_review" | "awaiting_information" | "escalated" | "resolved" | "dismissed" | "closed";
type EntityStatus = "open" | "investigating" | "awaiting_information" | "escalated" | "resolved" | "dismissed";

const REVIEW_STATUSES = new Set<ReviewStatus>([
  "open", "under_review", "awaiting_information", "escalated", "resolved", "dismissed", "closed",
]);
const ENTITY_STATUSES = new Set<EntityStatus>([
  "open", "investigating", "awaiting_information", "escalated", "resolved", "dismissed",
]);
const PRIORITIES = new Set(["low", "normal", "high", "urgent"]);
const INDICATORS: Record<string, string> = {
  duplicate_content: "duplicate_content",
  high_frequency: "high_frequency",
  rating_shift: "rating_pattern",
  coordinated_activity: "coordinated_campaign",
  purchase_reuse: "evidence_reuse",
  business_relationship: "conflict_of_interest",
  invitation_pattern: "invitation_pattern",
  incentivized_campaign: "incentive_signal",
  repeated_policy_violations: "repeated_policy_violations",
  evidence_reuse: "evidence_reuse",
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function findCurrentSignal(fingerprint: unknown): Promise<TrustSignal | null> {
  if (typeof fingerprint !== "string" || !/^[a-f0-9]{32}$/.test(fingerprint)) return null;
  const pool = getPool();
  const result = await pool.query<TrustRule>(
    `SELECT rule_key, title, description, enabled, severity, thresholds,
            data_source, unavailable_reason, manual_review_required, version
     FROM public.platform_admin_trust_rules`,
  );
  const signals = await getTrustSignals(pool, result.rows);
  return signals.find((signal) => signal.fingerprint === fingerprint) ?? null;
}

async function addEvent(
  client: PoolClient,
  kind: InvestigationKind,
  id: string,
  actorId: string,
  eventType: string,
  note: string,
  changes: Record<string, string | number | null>,
): Promise<void> {
  const column = kind === "review" ? "reviewer_investigation_id" : "entity_investigation_id";
  await client.query(
    `INSERT INTO public.platform_admin_trust_investigation_events
       (${column}, actor_user_id, event_type, note, changes)
     VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [id, actorId, eventType, note, JSON.stringify(changes)],
  );
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "trust.read");
    const canReadSensitive = hasAdminPermission(admin.role, "trust.sensitive.read");
    if (!canReadSensitive) {
      return NextResponse.json({ error: "You do not have permission to access investigation details." }, { status: 403 });
    }
    const pool = getPool();
    const kind = request.nextUrl.searchParams.get("kind");
    const id = request.nextUrl.searchParams.get("id");
    if (id) {
      if ((kind !== "review" && kind !== "entity") || !/^\d+$/.test(id)) {
        return NextResponse.json({ error: "A valid investigation type and ID are required." }, { status: 400 });
      }
      const table = kind === "review"
        ? "public.platform_admin_reviewer_investigations"
        : "public.platform_admin_trust_investigations";
      const selected = await pool.query(
        kind === "review"
          ? `SELECT id::text, 'review'::text AS kind, review_source, review_id,
                    status, priority, assigned_admin_user_id, due_at, created_at, updated_at,
                    evidence AS summary, resolution
             FROM ${table} WHERE id = $1`
          : `SELECT investigation.id::text, 'entity'::text AS kind, investigation.subject_type,
                    investigation.workspace_id, investigation.company_slug, investigation.customer_id,
                    COALESCE(workspace.name, company.name) AS subject_label,
                    investigation.status, investigation.priority, investigation.assigned_admin_user_id,
                    investigation.due_at, investigation.created_at, investigation.updated_at,
                    investigation.summary, investigation.resolution
             FROM ${table} investigation
             LEFT JOIN public.business_workspaces workspace ON workspace.id = investigation.workspace_id
             LEFT JOIN public.companies company ON company.slug = investigation.company_slug
             WHERE investigation.id = $1`,
        [id],
      );
      if (!selected.rowCount) return NextResponse.json({ error: "Investigation not found." }, { status: 404 });
      const column = kind === "review" ? "reviewer_investigation_id" : "entity_investigation_id";
      const events = await pool.query(
        `SELECT id::text, actor_user_id, event_type, note, changes, created_at
         FROM public.platform_admin_trust_investigation_events
         WHERE ${column} = $1 ORDER BY created_at DESC LIMIT 100`,
        [id],
      );
      await recordAdminAction(admin, "trust.investigation.timeline.read", "trust_investigation", {
        investigationId: Number(id),
        kind,
      });
      const result = selected.rows[0] as Record<string, unknown>;
      return NextResponse.json({
        investigation: {
          ...result,
          summary: canReadSensitive ? result.summary : "Restricted investigation details.",
          resolution: canReadSensitive ? result.resolution : null,
        },
        timeline: events.rows.map((event) => ({
          ...event,
          actor_user_id: canReadSensitive ? event.actor_user_id : null,
          note: canReadSensitive ? event.note : "",
        })),
      }, { headers: { "Cache-Control": "no-store" } });
    }

    const [reviewCases, entityCases] = await Promise.all([
      pool.query(
        `SELECT id::text, 'review'::text AS kind, review_source, review_id,
                status, priority, assigned_admin_user_id, due_at, created_at, updated_at,
                evidence AS summary
         FROM public.platform_admin_reviewer_investigations
         WHERE status NOT IN ('closed', 'resolved', 'dismissed')
         ORDER BY CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1
                    WHEN 'normal' THEN 2 ELSE 3 END, created_at DESC
         LIMIT 100`,
      ),
      pool.query(
        `SELECT investigation.id::text, 'entity'::text AS kind, investigation.subject_type,
                investigation.workspace_id, investigation.company_slug, investigation.customer_id,
                COALESCE(workspace.name, company.name) AS subject_label,
                investigation.status, investigation.priority, investigation.assigned_admin_user_id,
                investigation.due_at, investigation.created_at, investigation.updated_at,
                investigation.summary
         FROM public.platform_admin_trust_investigations investigation
         LEFT JOIN public.business_workspaces workspace ON workspace.id = investigation.workspace_id
         LEFT JOIN public.companies company ON company.slug = investigation.company_slug
         WHERE investigation.status NOT IN ('resolved', 'dismissed')
         ORDER BY CASE investigation.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1
                    WHEN 'normal' THEN 2 ELSE 3 END, investigation.created_at DESC
         LIMIT 100`,
      ),
    ]);
    await recordAdminAction(admin, "trust.investigations.read", "trust_investigations", {
      reviewCases: reviewCases.rowCount ?? 0,
      entityCases: entityCases.rowCount ?? 0,
    });
    const cases = [...reviewCases.rows, ...entityCases.rows]
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
      .map((item) => ({
        ...item,
        summary: canReadSensitive ? item.summary : "Restricted investigation details.",
        assigned_admin_user_id: item.assigned_admin_user_id ?? null,
      }));
    return NextResponse.json({ investigations: cases }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return jsonError(error, "Unable to load trust investigations.");
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const admin = await requireAdminPermission(request, "trust.investigations.manage");
    const payload: unknown = await request.json().catch(() => null);
    if (!isObject(payload)) return NextResponse.json({ error: "A signal action is required." }, { status: 400 });
    const operation = payload.operation;
    const signal = await findCurrentSignal(payload.fingerprint);
    if (!signal) {
      return NextResponse.json({ error: "The signal is no longer active or does not exist." }, { status: 404 });
    }
    if (operation === "signal.dismiss") {
      const reason = typeof payload.reason === "string" ? payload.reason.trim() : "";
      if (reason.length < 5 || reason.length > 2000) {
        return NextResponse.json({ error: "A false-positive reason between 5 and 2,000 characters is required." }, { status: 400 });
      }
      if (signal.reviewStatus === "investigating") {
        return NextResponse.json({ error: "Resolve the linked investigation before dismissing this signal." }, { status: 409 });
      }
      client = await getPool().connect();
      await client.query("BEGIN");
      try {
        const saved = await client.query(
          `INSERT INTO public.platform_admin_trust_signal_reviews
             (rule_key, signal_fingerprint, subject_type, subject_key, status,
              review_reason, reviewed_by, reviewed_at)
           VALUES ($1, $2, $3, $4, 'false_positive', $5, $6, now())
           ON CONFLICT (signal_fingerprint) DO UPDATE
           SET status = 'false_positive', review_reason = EXCLUDED.review_reason,
               reviewed_by = EXCLUDED.reviewed_by, reviewed_at = now()
           WHERE platform_admin_trust_signal_reviews.status <> 'investigating'
           RETURNING id`,
          [signal.ruleKey, signal.fingerprint, signal.subjectType, signal.subjectKey, reason, admin.id],
        );
        if (!saved.rowCount) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "This signal is attached to an active investigation." }, { status: 409 });
        }
        await recordAdminAction(admin, "trust.signal.false_positive", "trust_signal", {
          ruleKey: signal.ruleKey,
          fingerprint: signal.fingerprint,
          reason,
        }, client);
        await client.query("COMMIT");
        return NextResponse.json({ status: "false_positive" }, { headers: { "Cache-Control": "no-store" } });
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
      finally {
        client.release();
        client = undefined;
      }
    }

    if (operation !== "signal.open") {
      return NextResponse.json({ error: "Choose a supported investigation action." }, { status: 400 });
    }
    if (signal.reviewStatus === "false_positive") {
      return NextResponse.json({ error: "This signal was dismissed as a false positive." }, { status: 409 });
    }
    if (signal.reviewStatus === "investigating") {
      return NextResponse.json({ error: "This signal is already attached to an investigation." }, { status: 409 });
    }

    client = await getPool().connect();
    await client.query("BEGIN");
    const indicator = INDICATORS[signal.ruleKey];
    if (!indicator) throw new Error("The signal has no supported investigation indicator.");
    const priority = signal.severity === "high" ? "high" : signal.severity === "low" ? "low" : "normal";
    let investigationId: string;
    let kind: InvestigationKind;

    if (signal.subjectType === "review") {
      const match = /^review:(consumer|business):(\d+)$/.exec(signal.subjectKey);
      if (!match) throw new Error("The review signal reference is invalid.");
      const [, source, reviewId] = match;
      const table = source === "consumer" ? "public.reviews" : "public.business_reviews";
      const exists = await client.query(`SELECT 1 FROM ${table} WHERE id = $1`, [reviewId]);
      if (!exists.rowCount) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "The referenced review no longer exists." }, { status: 404 });
      }
      const saved = await client.query<{ id: string }>(
        `INSERT INTO public.platform_admin_reviewer_investigations
           (review_source, review_id, status, indicator, evidence, priority, created_by)
         VALUES ($1, $2, 'open', $3, $4, $5, $6)
         ON CONFLICT (review_source, review_id) DO UPDATE
         SET status = 'open', indicator = EXCLUDED.indicator, evidence = EXCLUDED.evidence,
             priority = EXCLUDED.priority, resolution = NULL, updated_by = EXCLUDED.created_by,
             updated_at = now()
         RETURNING id::text`,
        [source, reviewId, indicator, signal.reason, priority, admin.id],
      );
      investigationId = saved.rows[0].id;
      kind = "review";
    } else {
      const summary = `${signal.title}: ${signal.reason}`;
      const details: { workspaceId: string | null; companySlug: string | null; customerId: string | null } = {
        workspaceId: null,
        companySlug: null,
        customerId: null,
      };
      if (signal.subjectType === "customer") {
        const match = /^workspace:(\d+):customer:(\d+)$/.exec(signal.subjectKey);
        if (!match) throw new Error("The customer signal reference is invalid.");
        [, details.workspaceId, details.customerId] = match;
      } else {
        const workspace = /^workspace:(\d+)$/.exec(signal.subjectKey);
        const company = /^company:([a-z0-9-]{2,180})$/.exec(signal.subjectKey);
        if (workspace) details.workspaceId = workspace[1];
        else if (company) details.companySlug = company[1];
        else throw new Error("The business signal reference is invalid.");
      }
      const existing = await client.query<{ id: string }>(
        `SELECT id::text FROM public.platform_admin_trust_investigations
         WHERE subject_type = $1
           AND workspace_id IS NOT DISTINCT FROM $2::bigint
           AND customer_id IS NOT DISTINCT FROM $3::bigint
           AND company_slug IS NOT DISTINCT FROM $4::text
           AND status IN ('open', 'investigating', 'awaiting_information', 'escalated')
         LIMIT 1 FOR UPDATE`,
        [signal.subjectType, details.workspaceId, details.customerId, details.companySlug],
      );
      if (existing.rowCount) {
        investigationId = existing.rows[0].id;
        await client.query(
          `UPDATE public.platform_admin_trust_investigations
           SET indicators = indicators || $2::jsonb,
               priority = CASE WHEN $3 = 'high' AND priority IN ('low', 'normal')
                 THEN 'high' ELSE priority END,
               updated_by = $4, updated_at = now()
           WHERE id = $1`,
          [
            investigationId,
            JSON.stringify([{
              ruleKey: signal.ruleKey,
              title: signal.title,
              severity: signal.severity,
              reason: signal.reason,
              supportingCount: signal.supportingCount,
              fingerprint: signal.fingerprint,
            }]),
            priority,
            admin.id,
          ],
        );
      } else {
        const saved = await client.query<{ id: string }>(
          `INSERT INTO public.platform_admin_trust_investigations
             (subject_type, workspace_id, company_slug, customer_id, status, priority,
              summary, indicators, opened_by)
           VALUES ($1, $2, $3, $4, 'open', $5, $6, $7::jsonb, $8)
           RETURNING id::text`,
          [
            signal.subjectType, details.workspaceId, details.companySlug, details.customerId,
            priority, summary,
            JSON.stringify([{
            ruleKey: signal.ruleKey,
            title: signal.title,
            severity: signal.severity,
            reason: signal.reason,
            supportingCount: signal.supportingCount,
            fingerprint: signal.fingerprint,
            }]),
            admin.id,
          ],
        );
        investigationId = saved.rows[0].id;
      }
      kind = "entity";
    }

    const linkedColumn = kind === "review" ? "reviewer_investigation_id" : "entity_investigation_id";
    await client.query(
      `INSERT INTO public.platform_admin_trust_investigation_events
         (${linkedColumn}, actor_user_id, event_type, note, changes)
       VALUES ($1, $2, 'signal_attached', $3, $4::jsonb)`,
      [
        investigationId,
        admin.id,
        signal.reason,
        JSON.stringify({ ruleKey: signal.ruleKey, signalFingerprint: signal.fingerprint }),
      ],
    );
    const linkedReviewId = kind === "review" ? investigationId : null;
    const linkedEntityId = kind === "entity" ? investigationId : null;
    const disposition = await client.query(
      `INSERT INTO public.platform_admin_trust_signal_reviews
         (rule_key, signal_fingerprint, subject_type, subject_key, status,
          reviewer_investigation_id, entity_investigation_id, reviewed_by, reviewed_at)
       VALUES ($1, $2, $3, $4, 'investigating', $5, $6, $7, now())
       ON CONFLICT (signal_fingerprint) DO UPDATE
       SET status = 'investigating', reviewer_investigation_id = EXCLUDED.reviewer_investigation_id,
           entity_investigation_id = EXCLUDED.entity_investigation_id,
           review_reason = NULL, reviewed_by = EXCLUDED.reviewed_by, reviewed_at = now()
       WHERE platform_admin_trust_signal_reviews.status <> 'false_positive'
       RETURNING id`,
      [
        signal.ruleKey, signal.fingerprint, signal.subjectType, signal.subjectKey,
        linkedReviewId, linkedEntityId, admin.id,
      ],
    );
    if (!disposition.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "The signal was dismissed as a false positive." }, { status: 409 });
    }
    await recordAdminAction(admin, "trust.investigation.opened", "trust_investigation", {
      investigationId: Number(investigationId),
      kind,
      ruleKey: signal.ruleKey,
      signalFingerprint: signal.fingerprint,
    }, client);
    await client.query("COMMIT");
    return NextResponse.json({ investigationId, kind }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (client) await client.query("ROLLBACK");
    if (isObject(error) && error.code === "23505") {
      return NextResponse.json({ error: "An active investigation already exists for this subject." }, { status: 409 });
    }
    return jsonError(error, "Unable to create the trust investigation.");
  } finally {
    client?.release();
  }
}

export async function PATCH(request: NextRequest): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const admin = await requireAdminPermission(request, "trust.investigations.manage");
    const payload: unknown = await request.json().catch(() => null);
    if (!isObject(payload)) return NextResponse.json({ error: "An investigation update is required." }, { status: 400 });
    const kind = payload.kind === "review" || payload.kind === "entity" ? payload.kind : null;
    const id = typeof payload.id === "string" && /^\d+$/.test(payload.id) ? payload.id : null;
    const operation = payload.operation === "note" ? "note" : "update";
    const reason = typeof payload.reason === "string" ? payload.reason.trim() : "";
    const status = typeof payload.status === "string" ? payload.status : null;
    const priority = typeof payload.priority === "string" ? payload.priority : null;
    const hasAssignee = Object.prototype.hasOwnProperty.call(payload, "assignedAdminUserId");
    const assignee = !hasAssignee ? undefined
      : payload.assignedAdminUserId === null ? null
        : typeof payload.assignedAdminUserId === "string" ? payload.assignedAdminUserId.trim() : undefined;
    const hasDueAt = Object.prototype.hasOwnProperty.call(payload, "dueAt");
    const dueAt = !hasDueAt ? undefined
      : payload.dueAt === null ? null
        : typeof payload.dueAt === "string" && validCalendarDate(payload.dueAt)
          ? payload.dueAt : undefined;
    if (!kind || !id || reason.length > 5000 ||
        (operation === "note" && (reason.length < 1 || reason.length > 5000)) ||
        (operation === "update" && !reason && status !== null) ||
        (status && !(kind === "review" ? REVIEW_STATUSES : ENTITY_STATUSES).has(status as never)) ||
        (priority && !PRIORITIES.has(priority)) ||
        (hasAssignee && assignee === undefined) || (assignee !== null && assignee !== undefined && !assignee) ||
        (hasDueAt && dueAt === undefined)) {
      return NextResponse.json({ error: "Provide valid investigation fields and an explanatory note or change reason." }, { status: 400 });
    }
    if (operation === "update" && !status && !priority && !hasAssignee && !hasDueAt) {
      return NextResponse.json({ error: "Choose at least one investigation field to update." }, { status: 400 });
    }
    if (status && ["resolved", "dismissed", "closed", "escalated"].includes(status) && reason.length < 5) {
      return NextResponse.json({ error: "A decision reason between 5 and 5,000 characters is required." }, { status: 400 });
    }
    if (assignee) {
      const membership = await getPool().query(
        `SELECT 1 FROM public.platform_admin_memberships
         WHERE user_id = $1 AND status = 'active' LIMIT 1`,
        [assignee],
      );
      if (!membership.rowCount) return NextResponse.json({ error: "The assignee is not an active administrator." }, { status: 400 });
    }

    client = await getPool().connect();
    await client.query("BEGIN");
    const table = kind === "review"
      ? "public.platform_admin_reviewer_investigations"
      : "public.platform_admin_trust_investigations";
    const current = await client.query(
      `SELECT id::text, status, priority, assigned_admin_user_id, due_at
       FROM ${table} WHERE id = $1 FOR UPDATE`,
      [id],
    );
    if (!current.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Investigation not found." }, { status: 404 });
    }
    const previous = current.rows[0] as {
      status: string; priority: string; assigned_admin_user_id: string | null; due_at: Date | null;
    };
    if (["resolved", "dismissed", "closed"].includes(previous.status) && operation === "update") {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "This investigation is already closed." }, { status: 409 });
    }
    if (operation === "note") {
      await addEvent(client, kind, id, admin.id, "note_added", reason, {});
    } else {
      const nextStatus = status ?? previous.status;
      const nextPriority = priority ?? previous.priority;
      const nextAssignee = !hasAssignee ? previous.assigned_admin_user_id : assignee ?? null;
      const nextDueAt = dueAt === undefined ? previous.due_at : dueAt;
      if (kind === "review") {
        await client.query(
          `UPDATE ${table}
           SET status = $2, priority = $3, assigned_admin_user_id = $4,
               due_at = $5, updated_by = $6, updated_at = now(),
               resolution = CASE WHEN $2 IN ('resolved', 'dismissed', 'closed') THEN $7 ELSE resolution END
           WHERE id = $1`,
          [id, nextStatus, nextPriority, nextAssignee, nextDueAt, admin.id,
            ["resolved", "dismissed", "closed"].includes(nextStatus) ? reason : null],
        );
      } else {
        await client.query(
          `UPDATE ${table}
           SET status = $2, priority = $3, assigned_admin_user_id = $4,
               due_at = $5, updated_by = $6, updated_at = now(),
               resolution = CASE WHEN $2 IN ('resolved', 'dismissed') THEN $7 ELSE resolution END
           WHERE id = $1`,
          [id, nextStatus, nextPriority, nextAssignee, nextDueAt, admin.id,
            ["resolved", "dismissed"].includes(nextStatus) ? reason : null],
        );
      }
      if (nextStatus !== previous.status) {
        await addEvent(client, kind, id, admin.id,
          nextStatus === "escalated" ? "escalated" : "status_changed", reason,
          { from: previous.status, to: nextStatus });
        if (["resolved", "dismissed", "closed"].includes(nextStatus)) {
          await client.query(
            `UPDATE public.platform_admin_trust_signal_reviews
             SET status = $2, review_reason = $3, reviewed_by = $4, reviewed_at = now()
             WHERE ${kind === "review" ? "reviewer_investigation_id" : "entity_investigation_id"} = $1
               AND status = 'investigating'`,
            [id, nextStatus === "dismissed" ? "false_positive" : "resolved", reason, admin.id],
          );
        }
      }
      if (nextPriority !== previous.priority) {
        await addEvent(client, kind, id, admin.id, "priority_changed", reason,
          { from: previous.priority, to: nextPriority });
      }
      if (nextAssignee !== previous.assigned_admin_user_id) {
        await addEvent(client, kind, id, admin.id, "assigned", reason,
          { from: previous.assigned_admin_user_id, to: nextAssignee });
      }
    }
    await recordAdminAction(admin, operation === "note" ? "trust.investigation.note" : "trust.investigation.updated",
      "trust_investigation", { investigationId: Number(id), kind }, client);
    await client.query("COMMIT");
    return NextResponse.json({ id, kind, updated: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (client) await client.query("ROLLBACK");
    return jsonError(error, "Unable to update the trust investigation.");
  } finally {
    client?.release();
  }
}
