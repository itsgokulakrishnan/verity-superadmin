import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { getPool } from "@/lib/admin/db";
import { recordAdminAction, requireAdminPermission } from "@/lib/admin/auth";
import { jsonError } from "@/lib/admin/http";
import type { CmsContentKind } from "@/lib/admin/cms";
import { CmsValidationError, parseCmsContentInput } from "@/lib/admin/cms-input";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };
type CmsRow = Record<string, unknown> & {
  id: string;
  content_kind: CmsContentKind;
  status: string;
  revision_number: number;
  approved_revision: number | null;
};

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function contentId(value: string): string | null {
  return /^\d+$/.test(value) && BigInt(value) > 0n ? value : null;
}

async function loadContent(client: PoolClient, id: string, lock = false): Promise<CmsRow | null> {
  const result = await client.query(
    `SELECT content.*, category.name AS category_name
     FROM public.platform_admin_cms_content content
     LEFT JOIN public.platform_admin_cms_categories category ON category.id = content.category_id
     WHERE content.id = $1 ${lock ? "FOR UPDATE OF content" : ""}`,
    [id],
  );
  return (result.rows[0] as CmsRow | undefined) ?? null;
}

function publicationSnapshot(
  row: CmsRow,
  status: "published" | "scheduled",
  scheduleAt: string | null,
  publishedAt: string | null,
): Record<string, unknown> {
  const {
    id, content_kind, slug, audience, title, summary, body_markdown,
    category_id, category_name, surface, placement_key, visible, featured,
    is_faq, sort_order, seo_title, seo_description, canonical_path,
    open_graph_title, open_graph_description, no_index, revision_number,
    approved_revision, expires_at, effective_at,
  } = row;
  return {
    id: String(id), content_kind, slug, audience, title, summary, body_markdown,
    category_id, category_name, surface, placement_key, visible, featured,
    is_faq, sort_order, seo_title, seo_description, canonical_path,
    open_graph_title, open_graph_description, no_index, revision_number,
    approved_revision, expires_at, effective_at, status, scheduled_at: scheduleAt,
    published_at: publishedAt,
  };
}

async function insertEvent(
  client: PoolClient,
  row: CmsRow,
  actorId: string,
  eventType: string,
  fromStatus: string | null,
  toStatus: string | null,
  metadata: Record<string, string | number | boolean | null> = {},
): Promise<void> {
  await client.query(
    `INSERT INTO public.platform_admin_cms_events
      (content_id, actor_user_id, event_type, from_status, to_status, metadata)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [row.id, actorId, eventType, fromStatus, toStatus, JSON.stringify(metadata)],
  );
}

export async function GET(request: NextRequest, context: RouteContext): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "content.read");
    const { id: rawId } = await context.params;
    const id = contentId(rawId);
    if (!id) return NextResponse.json({ error: "Content item not found." }, { status: 404 });
    const pool = getPool();
    const [item, revisions, events, media] = await Promise.all([
      pool.query(
        `SELECT content.*, category.name AS category_name,
                (content.published_snapshot IS NOT NULL) AS has_live_version,
                content.published_snapshot ->> 'revision_number' AS live_revision_number
         FROM public.platform_admin_cms_content content
         LEFT JOIN public.platform_admin_cms_categories category ON category.id = content.category_id
         WHERE content.id = $1`,
        [id],
      ),
      pool.query(
        `SELECT id::text, revision_number, change_type, editor_user_id, change_note, created_at
         FROM public.platform_admin_cms_revisions
         WHERE content_id = $1 ORDER BY revision_number DESC`,
        [id],
      ),
      pool.query(
        `SELECT actor_user_id, event_type, from_status, to_status, metadata, created_at
         FROM public.platform_admin_cms_events
         WHERE content_id = $1 ORDER BY created_at DESC, id DESC`,
        [id],
      ),
      pool.query(
        `SELECT reference.id::text, reference.media_source, reference.media_id,
                reference.alt_text, reference.created_by, reference.created_at
         FROM public.platform_admin_cms_media_references reference
         WHERE reference.content_id = $1 ORDER BY reference.created_at DESC`,
        [id],
      ),
    ]);
    if (!item.rowCount) return NextResponse.json({ error: "Content item not found." }, { status: 404 });
    await recordAdminAction(admin, "content.item.read", "cms_content", { contentId: id });
    return NextResponse.json({
      item: item.rows[0],
      revisions: revisions.rows,
      events: events.rows,
      mediaReferences: media.rows,
      uploadsEnabled: false,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return jsonError(error, "Unable to load CMS content details.");
  }
}

export async function PATCH(request: NextRequest, context: RouteContext): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const { id: rawId } = await context.params;
    const id = contentId(rawId);
    if (!id) return NextResponse.json({ error: "Content item not found." }, { status: 404 });
    const body: unknown = await request.json();
    if (!record(body) || typeof body.action !== "string") {
      return NextResponse.json({ error: "Choose a valid content action." }, { status: 400 });
    }

    const action = body.action;
    if (!["save", "approve", "publish", "schedule", "archive", "restore"].includes(action)) {
      return NextResponse.json({ error: "Choose a supported content action." }, { status: 400 });
    }
    const requiredPermission = action === "approve" ? "content.approve"
      : action === "publish" || action === "schedule" || action === "archive" ? "content.publish"
        : "content.edit";
    const admin = await requireAdminPermission(request, requiredPermission);
    const pool = getPool();
    client = await pool.connect();
    await client.query("BEGIN");
    const current = await loadContent(client, id, true);
    if (!current) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Content item not found." }, { status: 404 });
    }

    let updated: CmsRow | undefined;
    let changeType: string | null = null;
    let nextStatus = current.status;

    if (action === "save") {
      const input = parseCmsContentInput(body.content);
      if (input.contentKind !== current.content_kind) {
        throw new CmsValidationError("A content item cannot change type after creation.");
      }
      if (current.status === "archived") {
        throw new CmsValidationError("Archived content must be restored by a new content item.");
      }
      if (input.categoryId !== null) {
        const category = await client.query(
          `SELECT 1 FROM public.platform_admin_cms_categories
           WHERE id = $1 AND active = true AND content_kind = $2
             AND audience IN ('all', $3)`,
          [input.categoryId, input.contentKind, input.audience],
        );
        if (!category.rowCount) {
          throw new CmsValidationError("The selected category is unavailable for this content type.");
        }
      }
      if (input.assignedEditorUserId) {
        const editor = await client.query(
          `SELECT 1 FROM public.platform_admin_memberships
           WHERE user_id = $1 AND status = 'active'`,
          [input.assignedEditorUserId],
        );
        if (!editor.rowCount) throw new CmsValidationError("The assigned editor must be an active admin.");
      }
      nextStatus = "draft";
      const revision = current.revision_number + 1;
      const result = await client.query(
        `UPDATE public.platform_admin_cms_content
         SET slug = $2, audience = $3, title = $4, summary = $5, body_markdown = $6,
             category_id = $7, surface = $8, placement_key = $9, status = 'draft',
             scheduled_at = NULL, scheduled_snapshot = NULL, visible = $10, featured = $11,
             is_faq = $12, sort_order = $13, seo_title = $14, seo_description = $15,
             canonical_path = $16, open_graph_title = $17, open_graph_description = $18,
             no_index = $19, expires_at = $20, effective_at = $21, revision_number = $22,
             approved_revision = NULL, approved_by = NULL, approved_at = NULL,
             assigned_editor_user_id = $23, editor_user_id = $24, editorial_note = $25,
             updated_at = now()
         WHERE id = $1 RETURNING *`,
        [
          id, input.slug, input.audience, input.title, input.summary, input.bodyMarkdown,
          input.categoryId, input.surface, input.placementKey, input.visible,
          input.featured, input.isFaq, input.sortOrder, input.seoTitle,
          input.seoDescription, input.canonicalPath, input.openGraphTitle,
          input.openGraphDescription, input.noIndex, input.expiresAt, input.effectiveAt,
          revision, input.assignedEditorUserId, admin.id, input.editorialNote,
        ],
      );
      updated = result.rows[0] as CmsRow;
      changeType = "edited";
      await client.query(
        `INSERT INTO public.platform_admin_cms_revisions
          (content_id, revision_number, change_type, snapshot, editor_user_id, change_note)
         VALUES ($1, $2, 'edited', $3::jsonb, $4, $5)`,
        [id, revision, JSON.stringify(updated), admin.id, input.editorialNote],
      );
      await insertEvent(client, updated, admin.id, "edited", current.status, "draft", {
        revisionNumber: revision,
        previousLiveVersionPreserved: current.published_snapshot !== null,
      });
    } else if (action === "approve") {
      if (current.content_kind !== "policy") {
        throw new CmsValidationError("Only legal and policy content needs approval.");
      }
      const result = await client.query(
        `UPDATE public.platform_admin_cms_content
         SET approved_revision = revision_number, approved_by = $2, approved_at = now(),
             editor_user_id = $2, updated_at = now()
         WHERE id = $1 RETURNING *`,
        [id, admin.id],
      );
      updated = result.rows[0] as CmsRow;
      changeType = "approved";
      await insertEvent(client, updated, admin.id, "approved", current.status, current.status, {
        approvedRevision: current.revision_number,
      });
    } else if (action === "publish" || action === "schedule") {
      if (current.content_kind === "policy" && current.approved_revision !== current.revision_number) {
        throw new CmsValidationError("Approve this exact policy revision before publishing or scheduling it.");
      }
      const scheduleAt = action === "schedule" && typeof body.scheduledAt === "string"
        ? new Date(body.scheduledAt)
        : null;
      if (action === "schedule" && (!scheduleAt || Number.isNaN(scheduleAt.valueOf()) || scheduleAt <= new Date())) {
        throw new CmsValidationError("Choose a future publication date and time.");
      }
      const isScheduled = Boolean(scheduleAt);
      const status = isScheduled ? "scheduled" : "published";
      const liveAt = isScheduled ? scheduleAt!.toISOString() : null;
      const publishedAt = isScheduled ? null : new Date().toISOString();
      const snapshot = publicationSnapshot(current, status, liveAt, publishedAt);
      const result = await client.query(
        `UPDATE public.platform_admin_cms_content
         SET status = $2, scheduled_at = $3,
             published_at = CASE WHEN $2 = 'published' THEN now() ELSE published_at END,
             published_snapshot = CASE WHEN $2 = 'published' THEN $4::jsonb ELSE published_snapshot END,
             scheduled_snapshot = CASE WHEN $2 = 'scheduled' THEN $4::jsonb ELSE NULL END,
             editor_user_id = $5, updated_at = now()
         WHERE id = $1 RETURNING *`,
        [id, status, liveAt, JSON.stringify(snapshot), admin.id],
      );
      updated = result.rows[0] as CmsRow;
      nextStatus = status;
      changeType = isScheduled ? "scheduled" : "published";
      await insertEvent(client, updated, admin.id, changeType, current.status, status, {
        revisionNumber: current.revision_number,
        scheduledAt: liveAt,
        approvedRevision: current.approved_revision,
      });
    } else if (action === "archive") {
      const result = await client.query(
        `UPDATE public.platform_admin_cms_content
         SET status = 'archived', scheduled_at = NULL, scheduled_snapshot = NULL,
             published_snapshot = NULL, editor_user_id = $2, updated_at = now()
         WHERE id = $1 RETURNING *`,
        [id, admin.id],
      );
      updated = result.rows[0] as CmsRow;
      nextStatus = "archived";
      changeType = "archived";
      await insertEvent(client, updated, admin.id, "archived", current.status, "archived");
    } else if (action === "restore") {
      const revisionId = typeof body.revisionId === "string" && /^\d+$/.test(body.revisionId)
        ? body.revisionId
        : null;
      if (!revisionId) throw new CmsValidationError("Choose a valid revision to restore.");
      const revision = await client.query(
        `SELECT snapshot FROM public.platform_admin_cms_revisions
         WHERE id = $1 AND content_id = $2`,
        [revisionId, id],
      );
      const snapshot = revision.rows[0]?.snapshot as Record<string, unknown> | undefined;
      if (!snapshot) throw new CmsValidationError("The selected revision was not found.");
      const input = parseCmsContentInput({
        ...snapshot,
        contentKind: snapshot.content_kind,
        categoryId: snapshot.category_id,
        bodyMarkdown: snapshot.body_markdown,
        isFaq: snapshot.is_faq,
        canonicalPath: snapshot.canonical_path,
        openGraphTitle: snapshot.open_graph_title,
        openGraphDescription: snapshot.open_graph_description,
        noIndex: snapshot.no_index,
        expiresAt: snapshot.expires_at,
        effectiveAt: snapshot.effective_at,
        assignedEditorUserId: snapshot.assigned_editor_user_id,
        editorialNote: `Restored from revision ${revisionId}`,
      });
      if (input.contentKind !== current.content_kind) {
        throw new CmsValidationError("The selected revision has an incompatible content type.");
      }
      const revisionNumber = current.revision_number + 1;
      const result = await client.query(
        `UPDATE public.platform_admin_cms_content
         SET slug = $2, audience = $3, title = $4, summary = $5, body_markdown = $6,
             category_id = $7, surface = $8, placement_key = $9, status = 'draft',
             scheduled_at = NULL, scheduled_snapshot = NULL, visible = $10, featured = $11,
             is_faq = $12, sort_order = $13, seo_title = $14, seo_description = $15,
             canonical_path = $16, open_graph_title = $17, open_graph_description = $18,
             no_index = $19, expires_at = $20, effective_at = $21,
             revision_number = $22, approved_revision = NULL, approved_by = NULL,
             approved_at = NULL, assigned_editor_user_id = $23, editor_user_id = $24,
             editorial_note = $25, updated_at = now()
         WHERE id = $1 RETURNING *`,
        [
          id, input.slug, input.audience, input.title, input.summary, input.bodyMarkdown,
          input.categoryId, input.surface, input.placementKey, input.visible, input.featured,
          input.isFaq, input.sortOrder, input.seoTitle, input.seoDescription, input.canonicalPath,
          input.openGraphTitle, input.openGraphDescription, input.noIndex, input.expiresAt,
          input.effectiveAt, revisionNumber, input.assignedEditorUserId, admin.id,
          input.editorialNote,
        ],
      );
      updated = result.rows[0] as CmsRow;
      changeType = "restored";
      await client.query(
        `INSERT INTO public.platform_admin_cms_revisions
          (content_id, revision_number, change_type, snapshot, editor_user_id, change_note)
         VALUES ($1, $2, 'restored', $3::jsonb, $4, $5)`,
        [id, revisionNumber, JSON.stringify(updated), admin.id, input.editorialNote],
      );
      await insertEvent(client, updated, admin.id, "restored", current.status, "draft", {
        sourceRevisionId: revisionId,
        revisionNumber,
        previousLiveVersionPreserved: current.published_snapshot !== null,
      });
    }

    if (!updated) throw new CmsValidationError("The content action did not return an updated record.");
    await recordAdminAction(admin, `content.${changeType}`, "cms_content", {
      contentId: id,
      contentKind: current.content_kind,
      fromStatus: current.status,
      toStatus: nextStatus,
      revisionNumber: updated.revision_number,
    }, client);
    await client.query("COMMIT");
    return NextResponse.json({ item: updated }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (client) await client.query("ROLLBACK");
    if (error instanceof CmsValidationError || error instanceof SyntaxError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
      return NextResponse.json({ error: "A content item already uses this slug, canonical path, or section placement." }, { status: 409 });
    }
    return jsonError(error, "Unable to update CMS content.");
  } finally {
    client?.release();
  }
}
