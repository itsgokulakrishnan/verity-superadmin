import { NextRequest, NextResponse } from "next/server";
import { AdminAccessError, requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { getPool } from "@/lib/admin/db";
import { existingTables } from "@/lib/admin/schema";
import { customerKeyParts, maskEmail, maskPhone } from "@/lib/admin/customer-directory";
import { jsonError } from "@/lib/admin/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ key: string }> },
): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "customers.read");
    const { key } = await context.params;
    const ids = customerKeyParts(key);
    if (!ids) return NextResponse.json({ error: "Customer record ID is invalid." }, { status: 400 });
    const pool = getPool();
    const tables = await existingTables([
      "business_customers", "business_reviews", "business_customer_interactions",
      "business_orders", "purchase_verifications", "purchase_verification_history",
      "review_purchase_evidence", "review_living_updates", "customer_issues",
      "customer_issue_events", "review_disputes", "business_products", "business_services",
      "platform_admin_customer_notes", "platform_admin_customer_privacy_requests",
    ]);
    if (!tables.has("business_customers")) {
      return NextResponse.json({ error: "Customer source records are unavailable." }, { status: 503 });
    }

    let canReadPii = true;
    try {
      await requireAdminPermission(request, "customers.pii.read");
    } catch (error) {
      if (error instanceof AdminAccessError && error.status === 403) canReadPii = false;
      else throw error;
    }
    let canReadNotes = true;
    try {
      await requireAdminPermission(request, "customers.notes.manage");
    } catch (error) {
      if (error instanceof AdminAccessError && error.status === 403) canReadNotes = false;
      else throw error;
    }
    let canReadPrivacy = true;
    try {
      await requireAdminPermission(request, "customers.privacy.manage");
    } catch (error) {
      if (error instanceof AdminAccessError && error.status === 403) canReadPrivacy = false;
      else throw error;
    }

    const customerResult = await pool.query<{
      id: string; workspace_id: string; workspace_name: string; name: string | null;
      email: string | null; phone: string | null; consent: Record<string, unknown>;
      consent_status: string; source: string; created_at: Date; updated_at: Date;
      erased_at: Date | null;
    }>(
      `SELECT customer.id::text, customer.workspace_id::text, workspace.name AS workspace_name,
              customer.name, customer.email, customer.phone, customer.consent,
              customer.consent_status, customer.source, customer.created_at, customer.updated_at,
              customer.erased_at
       FROM business_customers customer
       JOIN business_workspaces workspace ON workspace.id = customer.workspace_id
       WHERE customer.workspace_id = $1 AND customer.id = $2`,
      [ids.workspaceId, ids.customerId],
    );
    const customer = customerResult.rows[0];
    if (!customer) return NextResponse.json({ error: "Customer record was not found." }, { status: 404 });

    const productJoin = tables.has("business_products")
      ? `LEFT JOIN business_products product
           ON product.workspace_id = review.workspace_id AND product.id = review.product_id`
      : "LEFT JOIN LATERAL (SELECT NULL::text AS name) product ON true";
    const serviceJoin = tables.has("business_services")
      ? `LEFT JOIN business_services service
           ON service.workspace_id = review.workspace_id AND service.id = review.service_id`
      : "LEFT JOIN LATERAL (SELECT NULL::text AS name) service ON true";
    const evidenceCount = tables.has("review_purchase_evidence")
      ? `(SELECT count(*)::int FROM review_purchase_evidence evidence
          WHERE evidence.workspace_id = verification.workspace_id
            AND evidence.verification_id = verification.id)`
      : "0::int";
    const [reviews, updates, purchases, purchaseHistory, issues, issueEvents, disputes, interactions, notes, privacyRequests] = await Promise.all([
      tables.has("business_reviews") ? pool.query(
        `SELECT review.id::text, review.title, review.body, review.rating::text,
                review.status, review.is_verified, review.source, review.created_at,
                review.product_id::text, product.name AS product_name,
                review.service_id::text, service.name AS service_name,
                review.order_id::text
         FROM business_reviews review
         ${productJoin}
         ${serviceJoin}
         WHERE review.workspace_id = $1 AND review.customer_id = $2
         ORDER BY review.created_at DESC LIMIT 200`,
        [ids.workspaceId, ids.customerId],
      ) : emptyResult(),
      tables.has("review_living_updates") && tables.has("business_reviews") ? pool.query(
        `SELECT update.id::text, update.review_id::text, update.body, update.source, update.created_at
         FROM review_living_updates update
         JOIN business_reviews review
           ON review.workspace_id = update.workspace_id AND review.id = update.review_id
         WHERE update.workspace_id = $1 AND review.customer_id = $2
         ORDER BY update.created_at DESC LIMIT 200`,
        [ids.workspaceId, ids.customerId],
      ) : emptyResult(),
      tables.has("business_orders") && tables.has("purchase_verifications") ? pool.query(
        `SELECT verification.id::text, verification.status, verification.verification_method,
                verification.created_at, verification.updated_at, verification.reviewed_at,
                verification.rejection_reason, customer_order.id::text AS order_id,
                customer_order.external_reference, customer_order.status AS order_status,
                ${evidenceCount} AS evidence_count
         FROM business_orders customer_order
         JOIN purchase_verifications verification
           ON verification.workspace_id = customer_order.workspace_id
          AND verification.order_id = customer_order.id
         WHERE customer_order.workspace_id = $1 AND customer_order.customer_id = $2
         ORDER BY verification.created_at DESC LIMIT 200`,
        [ids.workspaceId, ids.customerId],
      ) : emptyResult(),
      tables.has("purchase_verification_history") && tables.has("purchase_verifications") && tables.has("business_orders") ? pool.query(
        `SELECT history.id::text, history.verification_id::text, history.event_type,
                history.detail, history.created_at
         FROM purchase_verification_history history
         JOIN purchase_verifications verification
           ON verification.workspace_id = history.workspace_id AND verification.id = history.verification_id
         JOIN business_orders customer_order
           ON customer_order.workspace_id = verification.workspace_id AND customer_order.id = verification.order_id
         WHERE customer_order.workspace_id = $1 AND customer_order.customer_id = $2
         ORDER BY history.created_at DESC LIMIT 200`,
        [ids.workspaceId, ids.customerId],
      ) : emptyResult(),
      tables.has("customer_issues") && tables.has("business_reviews") ? pool.query(
        `SELECT issue.id::text, issue.business_review_id::text, issue.summary, issue.category,
                issue.priority, issue.status, issue.created_at, issue.updated_at,
                issue.business_resolved_at
         FROM customer_issues issue
         JOIN business_reviews review
           ON review.workspace_id = issue.workspace_id AND review.id = issue.business_review_id
         WHERE issue.workspace_id = $1 AND review.customer_id = $2
         ORDER BY issue.updated_at DESC LIMIT 200`,
        [ids.workspaceId, ids.customerId],
      ) : emptyResult(),
      tables.has("customer_issue_events") && tables.has("customer_issues") && tables.has("business_reviews") ? pool.query(
        `SELECT event.id::text, event.issue_id::text, event.event_type, event.message, event.created_at
         FROM customer_issue_events event
         JOIN customer_issues issue ON issue.id = event.issue_id
         JOIN business_reviews review
           ON review.workspace_id = issue.workspace_id AND review.id = issue.business_review_id
         WHERE issue.workspace_id = $1 AND review.customer_id = $2
         ORDER BY event.created_at DESC LIMIT 200`,
        [ids.workspaceId, ids.customerId],
      ) : emptyResult(),
      tables.has("review_disputes") && tables.has("business_reviews") ? pool.query(
        `SELECT dispute.id::text, dispute.review_id::text, dispute.reason, dispute.details,
                dispute.status, dispute.appeal_details, dispute.moderation_decision,
                dispute.moderation_reason, dispute.created_at, dispute.updated_at, dispute.decided_at
         FROM review_disputes dispute
         JOIN business_reviews review
           ON review.workspace_id = dispute.workspace_id AND review.id = dispute.review_id
         WHERE dispute.workspace_id = $1 AND review.customer_id = $2
         ORDER BY dispute.created_at DESC LIMIT 200`,
        [ids.workspaceId, ids.customerId],
      ) : emptyResult(),
      tables.has("business_customer_interactions") ? pool.query(
        `SELECT id::text, interaction_type, summary, author_user_id, created_at
         FROM business_customer_interactions
         WHERE workspace_id = $1 AND customer_id = $2
         ORDER BY created_at DESC LIMIT 200`,
        [ids.workspaceId, ids.customerId],
      ) : emptyResult(),
      tables.has("platform_admin_customer_notes") && canReadNotes ? pool.query(
        `SELECT id::text, author_user_id, body, created_at
         FROM platform_admin_customer_notes
         WHERE workspace_id = $1 AND customer_id = $2
         ORDER BY created_at DESC LIMIT 200`,
        [ids.workspaceId, ids.customerId],
      ) : emptyResult(),
      tables.has("platform_admin_customer_privacy_requests") && canReadPrivacy ? pool.query(
        `SELECT id::text, request_type, status, details, decision_reason,
                submitted_by, reviewed_by, created_at, updated_at, completed_at
         FROM platform_admin_customer_privacy_requests
         WHERE workspace_id = $1 AND customer_id = $2
         ORDER BY created_at DESC LIMIT 200`,
        [ids.workspaceId, ids.customerId],
      ) : emptyResult(),
    ]);
    const timeline = [
      { type: "record created", created_at: customer.created_at, description: "Customer record created." },
      ...reviews.rows.map((row) => ({
        type: "review", created_at: row.created_at, description: `Review recorded: ${String(row.title || "Untitled review")}.`,
      })),
      ...updates.rows.map((row) => ({
        type: "living review update", created_at: row.created_at, description: "A linked review update was recorded.",
      })),
      ...purchases.rows.map((row) => ({
        type: "purchase verification", created_at: row.created_at, description: `Purchase verification ${String(row.status)}.`,
      })),
      ...purchaseHistory.rows.map((row) => ({
        type: "verification event", created_at: row.created_at, description: `Verification event: ${String(row.event_type)}.`,
      })),
      ...issues.rows.map((row) => ({
        type: "customer issue", created_at: row.created_at, description: `Issue opened: ${String(row.category)}.`,
      })),
      ...issueEvents.rows.map((row) => ({
        type: "issue resolution event", created_at: row.created_at, description: `Issue event: ${String(row.event_type)}.`,
      })),
      ...disputes.rows.map((row) => ({
        type: "review dispute", created_at: row.created_at, description: `Review dispute: ${String(row.status)}.`,
      })),
      ...interactions.rows.map((row) => ({
        type: "support interaction", created_at: row.created_at, description: `Workspace interaction: ${String(row.interaction_type)}.`,
      })),
      ...notes.rows.map((row) => ({
        type: "admin note", created_at: row.created_at, description: "An internal administrative note was recorded.",
      })),
      ...privacyRequests.rows.map((row) => ({
        type: "privacy request", created_at: row.created_at, description: `Privacy request ${String(row.request_type)}: ${String(row.status)}.`,
      })),
    ].sort((a, b) => new Date(b.created_at).valueOf() - new Date(a.created_at).valueOf()).slice(0, 300);

    await recordAdminAction(admin, "customer.record.read", "customer_record", {
      customerId: customer.id,
      workspaceId: customer.workspace_id,
      piiVisible: canReadPii,
    });
    return NextResponse.json({
      customer: {
        id: `${customer.workspace_id}:${customer.id}`,
        name: customer.name || "Unnamed customer",
        email: canReadPii ? customer.email : maskEmail(customer.email),
        phone: canReadPii ? customer.phone : maskPhone(customer.phone),
        workspace: customer.workspace_name,
        workspaceId: customer.workspace_id,
        consent: customer.consent,
        consentStatus: customer.consent_status,
        source: customer.source,
        createdAt: customer.created_at.toISOString(),
        updatedAt: customer.updated_at.toISOString(),
        erasedAt: customer.erased_at?.toISOString() ?? null,
        recordStatus: customer.erased_at ? "erased" : "active",
      },
      reviews: reviews.rows,
      livingUpdates: updates.rows,
      purchases: purchases.rows.map((row) => ({
        ...row,
        external_reference: canReadPii ? row.external_reference : null,
        rejection_reason: canReadPii ? row.rejection_reason : null,
      })),
      purchaseHistory: canReadPii ? purchaseHistory.rows : purchaseHistory.rows.map((row) => ({ ...row, detail: "" })),
      issues: canReadPii ? issues.rows : [],
      issueEvents: canReadPii ? issueEvents.rows : [],
      disputes: canReadPii ? disputes.rows : [],
      interactions: canReadPii ? interactions.rows : [],
      notes: notes.rows,
      privacyRequests: privacyRequests.rows,
      timeline,
      limitations: {
        consumerAccount: "This CRM record is not linked to a consumer login account.",
        questions: "Business questions do not store a customer account ID.",
        support: "Business support requests are scoped to a workspace, not a customer record.",
        reports: "Reports against consumer reviews are not linked to a registered customer account.",
      },
      piiVisible: canReadPii,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return jsonError(error, "Unable to load customer details.");
  }
}

function emptyResult(): { rows: never[] } {
  return { rows: [] };
}
