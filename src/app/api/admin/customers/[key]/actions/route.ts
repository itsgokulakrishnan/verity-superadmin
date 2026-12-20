import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { getPool } from "@/lib/admin/db";
import { customerKeyParts } from "@/lib/admin/customer-directory";
import { jsonError } from "@/lib/admin/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const REQUEST_TYPES = new Set(["access", "export", "erasure", "correction", "anonymization"]);
const REQUEST_STATUSES = new Set(["under_review", "approved", "rejected"]);

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ key: string }> },
): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const body: unknown = await request.json();
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return NextResponse.json({ error: "A customer action is required." }, { status: 400 });
    }
    const data = body as Record<string, unknown>;
    const action = typeof data.action === "string" ? data.action : "";
    const { key } = await context.params;
    const ids = customerKeyParts(key);
    if (!ids) return NextResponse.json({ error: "Customer record ID is invalid." }, { status: 400 });
    const permission = action === "note" ? "customers.notes.manage" : "customers.privacy.manage";
    const admin = await requireAdminPermission(request, permission);
    const pool = getPool();
    client = await pool.connect();
    await client.query("BEGIN");
    const customer = await client.query(
      "SELECT 1 FROM business_customers WHERE workspace_id = $1 AND id = $2",
      [ids.workspaceId, ids.customerId],
    );
    if (!customer.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Customer record was not found." }, { status: 404 });
    }

    if (action === "note") {
      const note = typeof data.note === "string" ? data.note.trim() : "";
      if (note.length < 3 || note.length > 5000) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Internal notes must contain between 3 and 5,000 characters." }, { status: 400 });
      }
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO platform_admin_customer_notes (workspace_id, customer_id, author_user_id, body)
         VALUES ($1, $2, $3, $4) RETURNING id::text`,
        [ids.workspaceId, ids.customerId, admin.id, note],
      );
      await recordAdminAction(admin, "customer.note.created", "customer_record", {
        customerId: ids.customerId,
        workspaceId: ids.workspaceId,
        noteId: inserted.rows[0].id,
      }, client);
      await client.query("COMMIT");
      return NextResponse.json({ noteId: inserted.rows[0].id }, { status: 201 });
    }

    const reason = typeof data.reason === "string" ? data.reason.trim() : "";
    if (reason.length < 5 || reason.length > 5000) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "A reason of at least five characters is required." }, { status: 400 });
    }
    if (action === "privacy_request") {
      const requestType = typeof data.requestType === "string" ? data.requestType : "";
      if (!REQUEST_TYPES.has(requestType)) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Choose a supported privacy request type." }, { status: 400 });
      }
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO platform_admin_customer_privacy_requests
           (workspace_id, customer_id, request_type, details, submitted_by)
         VALUES ($1, $2, $3, $4, $5) RETURNING id::text`,
        [ids.workspaceId, ids.customerId, requestType, reason, admin.id],
      );
      await recordAdminAction(admin, "customer.privacy_request.recorded", "customer_record", {
        customerId: ids.customerId,
        workspaceId: ids.workspaceId,
        requestId: inserted.rows[0].id,
        requestType,
      }, client);
      await client.query("COMMIT");
      return NextResponse.json({ requestId: inserted.rows[0].id }, { status: 201 });
    }
    if (action === "privacy_decision") {
      const requestId = typeof data.requestId === "string" && /^\d+$/.test(data.requestId) ? data.requestId : "";
      const status = typeof data.status === "string" ? data.status : "";
      if (!requestId || !REQUEST_STATUSES.has(status)) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "A valid privacy request and review status are required." }, { status: 400 });
      }
      const updated = await client.query(
        `UPDATE platform_admin_customer_privacy_requests
         SET status = $4, decision_reason = $5, reviewed_by = $6, updated_at = now()
         WHERE id = $1 AND workspace_id = $2 AND customer_id = $3
           AND status IN ('submitted', 'under_review')
         RETURNING id`,
        [requestId, ids.workspaceId, ids.customerId, status, reason, admin.id],
      );
      if (!updated.rowCount) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "The privacy request is missing or has already received a final decision." }, { status: 409 });
      }
      await recordAdminAction(admin, `customer.privacy_request.${status}`, "customer_record", {
        customerId: ids.customerId,
        workspaceId: ids.workspaceId,
        requestId,
        reason,
      }, client);
      await client.query("COMMIT");
      return NextResponse.json({ status });
    }

    await client.query("ROLLBACK");
    return NextResponse.json({ error: "Unsupported customer action." }, { status: 400 });
  } catch (error) {
    try {
      if (client) await client.query("ROLLBACK");
    } catch (rollbackError) {
      console.error("Customer action rollback failed:", rollbackError);
    }
    return jsonError(error, "Unable to update the customer record.");
  } finally {
    client?.release();
  }
}
