import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { getPool } from "@/lib/admin/db";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { hasAdminPermission } from "@/lib/admin/permissions";
import { jsonError } from "@/lib/admin/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> },
): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const { slug } = await context.params;
    const body: unknown = await request.json();
    if (!isRecord(body) || typeof body.action !== "string") {
      return NextResponse.json({ error: "Choose a business action." }, { status: 400 });
    }

    const admin = await requireAdminPermission(request, "businesses.read");
    const action = body.action;
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (reason.length < 5 || reason.length > 2000) {
      return NextResponse.json({ error: "A reason of at least five characters is required." }, { status: 400 });
    }
    const neededPermission = action === "set_visibility"
      ? "businesses.listings.manage"
      : action === "assign"
        ? "businesses.assign"
        : action === "note"
          ? "businesses.notes.manage"
          : "businesses.account.manage";
    if (!hasAdminPermission(admin.role, neededPermission)) {
      return NextResponse.json({ error: "You do not have permission to perform this action." }, { status: 403 });
    }

    client = await getPool().connect();
    await client.query("BEGIN");
    const found = await client.query<{
      id: number;
      slug: string;
      workspace_id: string | null;
      owner_user_id: string | null;
    }>(
      `SELECT c.id, c.slug, c.workspace_id::text, w.owner_user_id
       FROM public.companies c
       LEFT JOIN public.business_workspaces w ON w.id = c.workspace_id
       WHERE c.is_sample = false AND (c.slug = $1 OR c.id::text = $1 OR w.id::text = $1)
       FOR UPDATE OF c`,
      [slug],
    );
    if (!found.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Business listing not found." }, { status: 404 });
    }
    const business = found.rows[0];
    let auditAction = "";
    let metadata: Record<string, string | number | boolean | null> = {
      companyId: business.id,
      reason,
    };

    if (action === "set_visibility") {
      const listingStatus = body.listingStatus;
      if (!["published", "hidden", "archived"].includes(String(listingStatus))) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Choose a valid public listing status." }, { status: 400 });
      }
      await client.query(
        `UPDATE public.companies SET listing_status = $1, updated_at = now() WHERE id = $2`,
        [listingStatus, business.id],
      );
      auditAction = "business.listing.visibility_changed";
      metadata = { ...metadata, listingStatus: String(listingStatus) };
    } else if (action === "set_account_status") {
      if (!business.workspace_id) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "An unclaimed listing has no business account to change." }, { status: 409 });
      }
      const status = body.accountStatus;
      if (!["active", "suspended", "archived"].includes(String(status))) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Choose active, suspended, or archived." }, { status: 400 });
      }
      await client.query(
        `UPDATE public.business_workspaces SET status = $1, updated_at = now() WHERE id = $2`,
        [status, business.workspace_id],
      );
      if (business.owner_user_id) {
        await client.query(
          `INSERT INTO public.workspace_notifications
             (workspace_id, recipient_user_id, category, title, body, status)
           VALUES ($1, $2, 'account', $3, $4, 'unread')`,
          [
            business.workspace_id,
            business.owner_user_id,
            status === "active" ? "Business account restored" : status === "suspended" ? "Business account suspended" : "Business account archived",
            `Your account status changed. Reason: ${reason}`,
          ],
        );
      }
      auditAction = `business.account.${String(status)}`;
      metadata = { ...metadata, accountStatus: String(status) };
    } else if (action === "restrict") {
      if (!business.workspace_id) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "An unclaimed listing has no business account to restrict." }, { status: 409 });
      }
      const permission = body.restriction;
      const allowed = [
        "workspace.manage", "members.manage", "records.write",
        "records.delete", "onboarding.write", "purchase_verification.review",
      ];
      if (typeof permission !== "string" || !allowed.includes(permission)) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Choose a valid account restriction." }, { status: 400 });
      }
      const expiry = typeof body.expiresAt === "string" ? new Date(body.expiresAt) : null;
      if (body.expiresAt !== undefined && (!expiry || Number.isNaN(expiry.valueOf()) || expiry <= new Date())) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Restriction expiry must be a future date." }, { status: 400 });
      }
      await client.query(
        `INSERT INTO public.platform_admin_workspace_restrictions
           (workspace_id, permission, reason, imposed_by, expires_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (workspace_id, permission) WHERE revoked_at IS NULL
         DO UPDATE SET reason = EXCLUDED.reason, imposed_by = EXCLUDED.imposed_by,
                       expires_at = EXCLUDED.expires_at`,
        [business.workspace_id, permission, reason, admin.id, expiry],
      );
      auditAction = "business.account.restricted";
      metadata = { ...metadata, restriction: permission, expiresAt: expiry?.toISOString() ?? null };
    } else if (action === "restore_restriction") {
      if (!business.workspace_id) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "An unclaimed listing has no business account to restore." }, { status: 409 });
      }
      const permission = body.restriction;
      if (typeof permission !== "string") {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Choose a restriction to restore." }, { status: 400 });
      }
      const updated = await client.query(
        `UPDATE public.platform_admin_workspace_restrictions
         SET revoked_by = $1, revoked_at = now()
         WHERE workspace_id = $2 AND permission = $3 AND revoked_at IS NULL`,
        [admin.id, business.workspace_id, permission],
      );
      if (!updated.rowCount) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "No active restriction was found." }, { status: 404 });
      }
      auditAction = "business.account.restriction_restored";
      metadata = { ...metadata, restriction: permission };
    } else if (action === "assign") {
      const assigned = body.assignedAdminUserId;
      const priority = body.priority ?? "normal";
      if ((assigned !== null && typeof assigned !== "string") ||
          !["low", "normal", "high", "urgent"].includes(String(priority))) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Choose a valid assignee and priority." }, { status: 400 });
      }
      if (typeof assigned === "string") {
        const membership = await client.query(
          `SELECT 1 FROM public.platform_admin_memberships WHERE user_id = $1 AND status = 'active'`,
          [assigned],
        );
        if (!membership.rowCount) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "The selected administrator is not active." }, { status: 400 });
        }
      }
      await client.query(
        `INSERT INTO public.platform_admin_business_assignments
           (company_id, assigned_admin_user_id, priority, updated_by, updated_at)
         VALUES ($1, $2, $3, $4, now())
         ON CONFLICT (company_id) DO UPDATE SET
           assigned_admin_user_id = EXCLUDED.assigned_admin_user_id,
           priority = EXCLUDED.priority, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [business.id, assigned, priority, admin.id],
      );
      auditAction = "business.assignment.changed";
      metadata = { ...metadata, assignedAdminUserId: assigned, priority: String(priority) };
    } else if (action === "note") {
      const note = typeof body.note === "string" ? body.note.trim() : "";
      if (note.length < 1 || note.length > 5000) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Notes must be between 1 and 5,000 characters." }, { status: 400 });
      }
      await client.query(
        `INSERT INTO public.platform_admin_business_notes (company_id, author_user_id, body)
         VALUES ($1, $2, $3)`,
        [business.id, admin.id, note],
      );
      auditAction = "business.note.added";
      metadata = { companyId: business.id, noteLength: note.length };
    } else {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "This business action is not supported." }, { status: 400 });
    }

    await recordAdminAction(admin, auditAction, "business", metadata, client);
    await client.query("COMMIT");
    return NextResponse.json({ updated: true, action: auditAction });
  } catch (error) {
    if (client) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Business action rollback failed:", rollbackError);
      }
    }
    return jsonError(error, "Unable to update the business.");
  } finally {
    client?.release();
  }
}
