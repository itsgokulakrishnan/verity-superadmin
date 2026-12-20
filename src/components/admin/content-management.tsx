"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { CmsMarkdown } from "@/components/admin/cms-markdown";
import {
  type CmsAudience,
  type CmsContentKind,
} from "@/lib/admin/cms";

type CmsItem = {
  id: string;
  content_kind: CmsContentKind;
  slug: string;
  audience: CmsAudience;
  title: string;
  summary: string;
  body_markdown?: string;
  category_id: string | null;
  category_name: string | null;
  surface: string | null;
  placement_key: string | null;
  status: string;
  scheduled_at: string | null;
  expires_at: string | null;
  effective_at: string | null;
  visible: boolean;
  featured: boolean;
  is_faq: boolean;
  sort_order: number;
  seo_title: string;
  seo_description: string;
  canonical_path: string | null;
  open_graph_title: string;
  open_graph_description: string;
  no_index: boolean;
  revision_number: number;
  approved_revision: number | null;
  approved_by: string | null;
  approved_at: string | null;
  author_user_id: string;
  assigned_editor_user_id: string | null;
  editor_user_id: string;
  editorial_note: string;
  created_at: string;
  updated_at: string;
  published_at: string | null;
  has_live_version?: boolean;
  live_revision_number?: string | null;
};

type CmsCategory = {
  id: string;
  content_kind: string;
  audience: string;
  name: string;
  slug: string;
  parent_id: string | null;
  parent_name?: string | null;
  sort_order: number;
  active?: boolean;
};
type CmsStaff = { user_id: string; role: string };
type CmsRevision = {
  id: string;
  revision_number: number;
  change_type: string;
  editor_user_id: string;
  change_note: string;
  created_at: string;
};
type CmsEvent = {
  actor_user_id: string;
  event_type: string;
  from_status: string | null;
  to_status: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
};
type CmsNavigation = {
  id: string;
  location: "header" | "footer";
  audience: CmsAudience;
  group_label: string;
  label: string;
  href: string;
  sort_order: number;
  visible: boolean;
  status: string;
};
type CmsRedirect = {
  id: string;
  source_path: string;
  destination_path: string;
  status_code: number;
  status: string;
};
type CmsMedia = {
  media_id: string;
  public_url: string;
  media_type: string;
  scan_status: string;
  reference_id: string | null;
  alt_text: string | null;
  content_id: string | null;
  content_title: string | null;
};
type CmsConfig = {
  categories: CmsCategory[];
  navigation: CmsNavigation[];
  redirects: CmsRedirect[];
  approvedMedia: CmsMedia[];
  uploadsEnabled: false;
};
type CmsAnalytics = {
  total: number;
  drafts: number;
  published: number;
  scheduled: number;
  archived: number;
  help_articles: number;
  policies: number;
  past_schedule: number;
};
type CmsDraft = {
  contentKind: CmsContentKind;
  slug: string;
  audience: CmsAudience;
  title: string;
  summary: string;
  bodyMarkdown: string;
  categoryId: string;
  surface: string;
  placementKey: string;
  visible: boolean;
  featured: boolean;
  isFaq: boolean;
  sortOrder: string;
  seoTitle: string;
  seoDescription: string;
  canonicalPath: string;
  openGraphTitle: string;
  openGraphDescription: string;
  noIndex: boolean;
  expiresAt: string;
  effectiveAt: string;
  assignedEditorUserId: string;
  editorialNote: string;
};

const kinds: { value: CmsContentKind; label: string }[] = [
  { value: "page", label: "Informational page" },
  { value: "section", label: "Homepage / page section" },
  { value: "help_article", label: "Help article / FAQ" },
  { value: "policy", label: "Legal / policy" },
  { value: "announcement", label: "Announcement" },
];
const tabs = [
  ["pages", "Pages"],
  ["sections", "Sections"],
  ["help_article", "Help Centre"],
  ["policy", "Legal & Policies"],
  ["announcement", "Announcements"],
  ["navigation", "Navigation"],
  ["categories", "Categories"],
  ["redirects", "Redirects"],
  ["media", "Media"],
  ["analytics", "Analytics"],
] as const;
type Tab = (typeof tabs)[number][0];

const blankDraft = (contentKind: CmsContentKind): CmsDraft => ({
  contentKind,
  slug: "",
  audience: "consumer",
  title: "",
  summary: "",
  bodyMarkdown: "",
  categoryId: "",
  surface: contentKind === "section" ? "home" : "",
  placementKey: "",
  visible: true,
  featured: false,
  isFaq: false,
  sortOrder: "0",
  seoTitle: "",
  seoDescription: "",
  canonicalPath: "",
  openGraphTitle: "",
  openGraphDescription: "",
  noIndex: false,
  expiresAt: "",
  effectiveAt: "",
  assignedEditorUserId: "",
  editorialNote: "",
});

function draftFrom(item: CmsItem): CmsDraft {
  return {
    contentKind: item.content_kind,
    slug: item.slug,
    audience: item.audience,
    title: item.title,
    summary: item.summary,
    bodyMarkdown: item.body_markdown ?? "",
    categoryId: item.category_id ?? "",
    surface: item.surface ?? "",
    placementKey: item.placement_key ?? "",
    visible: item.visible,
    featured: item.featured,
    isFaq: item.is_faq,
    sortOrder: String(item.sort_order),
    seoTitle: item.seo_title,
    seoDescription: item.seo_description,
    canonicalPath: item.canonical_path ?? "",
    openGraphTitle: item.open_graph_title,
    openGraphDescription: item.open_graph_description,
    noIndex: item.no_index,
    expiresAt: item.expires_at ? new Date(item.expires_at).toISOString().slice(0, 16) : "",
    effectiveAt: item.effective_at ? new Date(item.effective_at).toISOString().slice(0, 16) : "",
    assignedEditorUserId: item.assigned_editor_user_id ?? "",
    editorialNote: item.editorial_note,
  };
}

async function responseJson<T>(response: Response): Promise<T> {
  const body: unknown = await response.json();
  if (!response.ok) {
    const message = typeof body === "object" && body !== null && "error" in body
      ? String((body as { error: unknown }).error)
      : "The request could not be completed.";
    throw new Error(message);
  }
  return body as T;
}

function dateLabel(value: string | null | undefined): string {
  if (!value) return "Not set";
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? "Not set" : date.toLocaleString();
}

interface Props {
  canEdit: boolean;
  canPublish: boolean;
  canApprove: boolean;
  canManageSettings: boolean;
  canReadMedia: boolean;
  canReadAnalytics: boolean;
}

export function ContentManagement(props: Props) {
  const [tab, setTab] = useState<Tab>("pages");
  const [items, setItems] = useState<CmsItem[]>([]);
  const [categories, setCategories] = useState<CmsCategory[]>([]);
  const [staff, setStaff] = useState<CmsStaff[]>([]);
  const [config, setConfig] = useState<CmsConfig | null>(null);
  const [analytics, setAnalytics] = useState<CmsAnalytics | null>(null);
  const [selected, setSelected] = useState<CmsItem | null>(null);
  const [revisions, setRevisions] = useState<CmsRevision[]>([]);
  const [events, setEvents] = useState<CmsEvent[]>([]);
  const [draft, setDraft] = useState<CmsDraft>(blankDraft("page"));
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [preview, setPreview] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [scheduledAt, setScheduledAt] = useState("");
  const [categoryDraft, setCategoryDraft] = useState({
    id: "", contentKind: "help_article", audience: "all", name: "", slug: "", parentId: "", sortOrder: "0",
  });
  const [navigationDraft, setNavigationDraft] = useState({
    id: "", location: "header", audience: "consumer", groupLabel: "", label: "", href: "", sortOrder: "0",
    visible: true, status: "draft",
  });
  const [redirectDraft, setRedirectDraft] = useState({
    id: "", sourcePath: "", destinationPath: "", statusCode: "301", status: "draft",
  });
  const [mediaContentId, setMediaContentId] = useState("");
  const [mediaAltText, setMediaAltText] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [content, settings] = await Promise.all([
        responseJson<{
          items: CmsItem[];
          categories: CmsCategory[];
          staff: CmsStaff[];
          analytics: CmsAnalytics | null;
        }>(await fetch("/api/admin/content", { cache: "no-store" })),
        responseJson<CmsConfig>(await fetch("/api/admin/content/config", { cache: "no-store" })),
      ]);
      setItems(content.items);
      setCategories(content.categories);
      setStaff(content.staff);
      setAnalytics(content.analytics);
      setConfig(settings);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "CMS data could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const contentKind = tab === "pages" ? "page"
    : tab === "sections" ? "section"
      : tab === "help_article" ? "help_article"
        : tab === "policy" ? "policy"
          : tab === "announcement" ? "announcement"
            : null;
  const filteredItems = useMemo(() => items.filter((item) =>
    (!contentKind || item.content_kind === contentKind) &&
    (!statusFilter || item.status === statusFilter) &&
    (!query.trim() || `${item.title} ${item.slug} ${item.summary}`.toLowerCase().includes(query.trim().toLowerCase())),
  ), [contentKind, items, query, statusFilter]);
  const visibleCategories = categories.filter((category) =>
    category.content_kind === draft.contentKind && category.active !== false,
  );

  async function loadDetail(id: string) {
    setError("");
    try {
      const detail = await responseJson<{
        item: CmsItem;
        revisions: CmsRevision[];
        events: CmsEvent[];
      }>(await fetch(`/api/admin/content/${id}`, { cache: "no-store" }));
      setSelected(detail.item);
      setDraft(draftFrom(detail.item));
      setRevisions(detail.revisions);
      setEvents(detail.events);
      setPreview(false);
      setNotice("");
    } catch (detailError) {
      setError(detailError instanceof Error ? detailError.message : "Content details could not be loaded.");
    }
  }

  function newContent(kind: CmsContentKind) {
    setSelected(null);
    setRevisions([]);
    setEvents([]);
    setDraft(blankDraft(kind));
    setPreview(false);
    setNotice("");
    setError("");
  }

  function updateDraft<Key extends keyof CmsDraft>(key: Key, value: CmsDraft[Key]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  async function saveContent(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!props.canEdit) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(selected ? `/api/admin/content/${selected.id}` : "/api/admin/content", {
        method: selected ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(selected ? { action: "save", content: draft } : draft),
      });
      const saved = await responseJson<{ item: CmsItem }>(response);
      setNotice("Draft saved. The currently published version remains live until a new version is published.");
      await load();
      await loadDetail(String(saved.item.id));
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Draft could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  async function contentAction(action: "approve" | "publish" | "schedule" | "archive" | "restore", revisionId?: string) {
    if (!selected) return;
    const confirmation = action === "publish" ? "Publish this exact content version to its selected audience?"
      : action === "schedule" ? "Schedule this content version for the selected date and time?"
        : action === "archive" ? "Archive this item and remove its live content from public pages?"
          : action === "restore" ? "Restore this revision as a new draft? The live version will remain unchanged."
            : "Approve this exact policy revision for publication?";
    if (!window.confirm(confirmation)) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`/api/admin/content/${selected.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          scheduledAt: action === "schedule" ? new Date(scheduledAt).toISOString() : undefined,
          revisionId,
        }),
      });
      await responseJson<{ item: CmsItem }>(response);
      setNotice(action === "approve" ? "Policy revision approved."
        : action === "publish" ? "Content published."
          : action === "schedule" ? "Publication scheduled."
            : action === "archive" ? "Content archived."
              : "Revision restored as a draft.");
      await load();
      await loadDetail(selected.id);
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : "The content action could not be completed.");
    } finally {
      setSaving(false);
    }
  }

  async function saveConfiguration(
    resource: string,
    value: Record<string, unknown>,
    action = "save",
  ) {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      await responseJson(await fetch("/api/admin/content/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resource, action, ...value }),
      }));
      setNotice("Configuration saved.");
      await load();
    } catch (configError) {
      setError(configError instanceof Error ? configError.message : "Configuration could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  async function archiveCategory(category: CmsCategory) {
    if (!window.confirm(`Archive the category “${category.name}”?`)) return;
    setSaving(true);
    try {
      await responseJson(await fetch("/api/admin/content/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resource: "category", action: "archive", id: category.id }),
      }));
      await load();
    } catch (archiveError) {
      setError(archiveError instanceof Error ? archiveError.message : "Category could not be archived.");
    } finally {
      setSaving(false);
    }
  }

  const fieldClass = "admin-cms-field";
  const sectionTab = tabs.find(([key]) => key === tab)?.[1] ?? "Content";

  return (
    <section className="admin-cms">
      <header className="admin-cms-header">
        <div>
          <p className="eyebrow">Admin workspace</p>
          <h1>Content Management</h1>
          <p>Draft, review, publish and audit public platform content.</p>
        </div>
        <button className="button button-secondary" type="button" onClick={() => void load()} disabled={loading}>
          Refresh
        </button>
      </header>

      <nav className="admin-cms-tabs" aria-label="Content management sections">
        {tabs.map(([key, label]) => (
          <button key={key} type="button" aria-pressed={tab === key} onClick={() => {
            setTab(key);
            setError("");
            setNotice("");
          }}>{label}</button>
        ))}
      </nav>

      {error && <div className="error-panel" role="alert">{error}</div>}
      {notice && <p className="admin-cms-notice" role="status">{notice}</p>}
      {loading ? <div className="loading-panel" role="status">Loading CMS records…</div> : (
        <>
          {["pages", "sections", "help_article", "policy", "announcement"].includes(tab) && (
            <div className="admin-cms-workspace">
              <section className="panel admin-cms-list">
                <div className="panel-heading">
                  <div><h2>{sectionTab}</h2><p>{filteredItems.length} matching database records</p></div>
                  {props.canEdit && contentKind && <button className="button button-primary" type="button" onClick={() => newContent(contentKind)}>Create draft</button>}
                </div>
                <div className="admin-cms-filters">
                  <label>Search<input className={fieldClass} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Title, slug, or summary"/></label>
                  <label>Status<select className={fieldClass} value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
                    <option value="">All statuses</option>
                    {["draft", "published", "scheduled", "archived"].map((status) => <option key={status}>{status}</option>)}
                  </select></label>
                </div>
                {filteredItems.length ? <div className="admin-table-scroll"><table className="admin-table">
                  <thead><tr><th>Title</th><th>Audience</th><th>Status</th><th>Revision</th><th>Updated</th></tr></thead>
                  <tbody>{filteredItems.map((item) => <tr key={item.id}>
                    <td><button className="text-link" type="button" onClick={() => void loadDetail(item.id)}>{item.title}</button><small>/{item.slug}{item.has_live_version ? " · live version retained" : ""}</small></td>
                    <td>{item.audience}</td><td><span className={`status-${item.status}`}>{item.status}</span></td>
                    <td>{item.revision_number}{item.approved_revision === item.revision_number ? " · approved" : ""}</td>
                    <td>{dateLabel(item.updated_at)}</td>
                  </tr>)}</tbody>
                </table></div> : <div className="admin-cms-empty"><strong>No matching content</strong><span>Create a draft or adjust the search and status filters.</span></div>}
              </section>

              <section className="panel admin-cms-editor">
                <div className="panel-heading"><div><h2>{selected ? "Edit draft" : "New draft"}</h2><p>{selected ? `Revision ${selected.revision_number} · ${selected.status}` : "Unpublished until an authorized publisher approves it."}</p></div>
                  {selected && <button className="button button-secondary" type="button" onClick={() => newContent(selected.content_kind)}>New</button>}
                </div>
                {!selected && !contentKind ? <p>Select a content section to create an item.</p> : (
                  <>
                    {selected?.content_kind === "policy" && <p className="admin-cms-warning">Policy publication requires an explicit approval step. Generated legal text is never published automatically.</p>}
                    <div className="admin-cms-editor-actions">
                      {props.canEdit && <button className="button button-secondary" type="button" onClick={() => setPreview(!preview)}>{preview ? "Edit" : "Preview"}</button>}
                      {selected?.content_kind === "policy" && props.canApprove && selected.approved_revision !== selected.revision_number && <button className="button button-secondary" type="button" disabled={saving} onClick={() => void contentAction("approve")}>Approve revision</button>}
                      {selected && props.canPublish && selected.status !== "archived" && <>
                        <button className="button button-primary" type="button" disabled={saving || (selected.content_kind === "policy" && selected.approved_revision !== selected.revision_number)} onClick={() => void contentAction("publish")}>Publish</button>
                        <button className="button button-secondary" type="button" disabled={saving || !scheduledAt || (selected.content_kind === "policy" && selected.approved_revision !== selected.revision_number)} onClick={() => void contentAction("schedule")}>Schedule</button>
                        <button className="button button-secondary" type="button" disabled={saving} onClick={() => void contentAction("archive")}>Archive</button>
                      </>}
                    </div>
                    {preview ? <article className="admin-cms-preview">
                      <p className="eyebrow">{draft.audience} · {draft.contentKind.replaceAll("_", " ")}</p>
                      <h2>{draft.title || "Untitled preview"}</h2>
                      {draft.summary && <p className="admin-cms-preview-summary">{draft.summary}</p>}
                      <CmsMarkdown value={draft.bodyMarkdown}/>
                      <small>This preview is private to the signed-in Admin editor.</small>
                    </article> : (
                      <form className="admin-cms-form" onSubmit={(event) => void saveContent(event)}>
                        <label>Content type<select className={fieldClass} value={draft.contentKind} disabled={Boolean(selected)} onChange={(event) => setDraft(blankDraft(event.target.value as CmsContentKind))}>
                          {kinds.map((kind) => <option key={kind.value} value={kind.value}>{kind.label}</option>)}
                        </select></label>
                        <label>Audience<select className={fieldClass} value={draft.audience} onChange={(event) => updateDraft("audience", event.target.value as CmsAudience)}>
                          <option value="consumer">Consumers</option><option value="business">Businesses</option><option value="all">Consumers and businesses</option>
                        </select></label>
                        <label>Slug<input className={fieldClass} required pattern="[a-z0-9]+(-[a-z0-9]+)*" maxLength={100} value={draft.slug} onChange={(event) => updateDraft("slug", event.target.value)} placeholder="privacy-policy"/></label>
                        <label>Title<input className={fieldClass} required maxLength={180} value={draft.title} onChange={(event) => updateDraft("title", event.target.value)}/></label>
                        {draft.contentKind === "section" && <>
                          <label>Page surface<input className={fieldClass} required value={draft.surface} onChange={(event) => updateDraft("surface", event.target.value)} placeholder="home"/></label>
                          <label>Section placement<input className={fieldClass} required value={draft.placementKey} onChange={(event) => updateDraft("placementKey", event.target.value)} placeholder="hero"/></label>
                        </>}
                        {(draft.contentKind === "help_article" || draft.contentKind === "policy") && <label>Category<select className={fieldClass} value={draft.categoryId} onChange={(event) => updateDraft("categoryId", event.target.value)}>
                          <option value="">No category</option>{visibleCategories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
                        </select></label>}
                        <label className="admin-cms-wide">Summary<input className={fieldClass} maxLength={500} value={draft.summary} onChange={(event) => updateDraft("summary", event.target.value)}/></label>
                        <label className="admin-cms-wide">Rich text (safe Markdown)<textarea className={`${fieldClass} admin-cms-body`} maxLength={100000} value={draft.bodyMarkdown} onChange={(event) => updateDraft("bodyMarkdown", event.target.value)} placeholder={"## Heading\n\nWrite plain text or supported Markdown. HTML and embedded images are disabled."}/></label>
                        <label>Sort order<input className={fieldClass} type="number" value={draft.sortOrder} onChange={(event) => updateDraft("sortOrder", event.target.value)}/></label>
                        <label>Assign editor<select className={fieldClass} value={draft.assignedEditorUserId} onChange={(event) => updateDraft("assignedEditorUserId", event.target.value)}>
                          <option value="">No assigned editor</option>{staff.map((member) => <option key={member.user_id} value={member.user_id}>{member.user_id} · {member.role}</option>)}
                        </select></label>
                        {draft.contentKind === "policy" && <label>Effective date<input className={fieldClass} type="datetime-local" value={draft.effectiveAt} onChange={(event) => updateDraft("effectiveAt", event.target.value)}/></label>}
                        {draft.contentKind === "announcement" && <label>Expiry date<input className={fieldClass} type="datetime-local" value={draft.expiresAt} onChange={(event) => updateDraft("expiresAt", event.target.value)}/></label>}
                        <label>Scheduled publish date<input className={fieldClass} type="datetime-local" value={scheduledAt} onChange={(event) => setScheduledAt(event.target.value)}/></label>
                        <label>Canonical path<input className={fieldClass} value={draft.canonicalPath} onChange={(event) => updateDraft("canonicalPath", event.target.value)} placeholder="/about"/></label>
                        <label>SEO title<input className={fieldClass} maxLength={180} value={draft.seoTitle} onChange={(event) => updateDraft("seoTitle", event.target.value)}/></label>
                        <label className="admin-cms-wide">SEO description<input className={fieldClass} maxLength={320} value={draft.seoDescription} onChange={(event) => updateDraft("seoDescription", event.target.value)}/></label>
                        <label>Open Graph title<input className={fieldClass} maxLength={180} value={draft.openGraphTitle} onChange={(event) => updateDraft("openGraphTitle", event.target.value)}/></label>
                        <label>Open Graph description<input className={fieldClass} maxLength={320} value={draft.openGraphDescription} onChange={(event) => updateDraft("openGraphDescription", event.target.value)}/></label>
                        <label className="admin-cms-check"><input type="checkbox" checked={draft.visible} onChange={(event) => updateDraft("visible", event.target.checked)}/> Visible when published</label>
                        <label className="admin-cms-check"><input type="checkbox" checked={draft.featured} onChange={(event) => updateDraft("featured", event.target.checked)}/> Featured content</label>
                        {draft.contentKind === "help_article" && <label className="admin-cms-check"><input type="checkbox" checked={draft.isFaq} onChange={(event) => updateDraft("isFaq", event.target.checked)}/> Frequently asked question</label>}
                        <label className="admin-cms-check"><input type="checkbox" checked={draft.noIndex} onChange={(event) => updateDraft("noIndex", event.target.checked)}/> Exclude from search indexing</label>
                        <label className="admin-cms-wide">Editorial note<textarea className={fieldClass} maxLength={2000} value={draft.editorialNote} onChange={(event) => updateDraft("editorialNote", event.target.value)}/></label>
                        {props.canEdit && <div className="admin-cms-form-actions"><button className="button button-primary" disabled={saving}>{saving ? "Saving…" : "Save draft"}</button></div>}
                      </form>
                    )}
                    {selected?.has_live_version && <p className="admin-cms-live-note">A previously published revision remains live while this draft is edited.</p>}
                    {selected && revisions.length > 0 && <section className="admin-cms-history">
                      <h3>Revision history</h3>
                      <ul>{revisions.map((revision) => <li key={revision.id}>
                        <span><strong>Revision {revision.revision_number}</strong> · {revision.change_type} · {dateLabel(revision.created_at)}<small>{revision.change_note || `Editor ${revision.editor_user_id}`}</small></span>
                        {props.canEdit && revision.revision_number !== selected.revision_number && <button className="button button-secondary" type="button" disabled={saving} onClick={() => void contentAction("restore", revision.id)}>Restore as draft</button>}
                      </li>)}</ul>
                    </section>}
                    {selected && events.length > 0 && <section className="admin-cms-history">
                      <h3>Publication and activity history</h3>
                      <ul>{events.map((event, index) => <li key={`${event.event_type}-${event.created_at}-${index}`}>
                        <span><strong>{event.event_type.replaceAll("_", " ")}</strong> · {dateLabel(event.created_at)}<small>{event.from_status || "new"} → {event.to_status || "unchanged"} · Admin {event.actor_user_id}</small></span>
                      </li>)}</ul>
                    </section>}
                  </>
                )}
              </section>
            </div>
          )}

          {tab === "navigation" && <div className="admin-cms-workspace">
            <section className="panel admin-cms-list">
              <div className="panel-heading"><div><h2>Header and footer links</h2><p>Only published, visible links are returned to public sites.</p></div></div>
              {config?.navigation.length ? <div className="admin-table-scroll"><table className="admin-table">
                <thead><tr><th>Label</th><th>Location</th><th>Audience</th><th>Status</th><th/></tr></thead>
                <tbody>{config.navigation.map((link) => <tr key={link.id}>
                  <td>{link.label}<small>{link.group_label} · {link.href}</small></td><td>{link.location}</td><td>{link.audience}</td><td>{link.status}</td>
                  <td><button className="button button-secondary" type="button" onClick={() => setNavigationDraft({
                    id: link.id, location: link.location, audience: link.audience, groupLabel: link.group_label,
                    label: link.label, href: link.href, sortOrder: String(link.sort_order), visible: link.visible, status: link.status,
                  })}>Edit</button></td>
                </tr>)}</tbody>
              </table></div> : <div className="admin-cms-empty"><strong>No configured navigation overrides</strong><span>Public sites keep their current navigation until a link is explicitly published.</span></div>}
            </section>
            <section className="panel admin-cms-editor">
              <div className="panel-heading"><div><h2>{navigationDraft.id ? "Edit navigation link" : "Add navigation link"}</h2></div>
                <button className="button button-secondary" type="button" onClick={() => setNavigationDraft({ id: "", location: "header", audience: "consumer", groupLabel: "", label: "", href: "", sortOrder: "0", visible: true, status: "draft" })}>New</button>
              </div>
              <form className="admin-cms-form" onSubmit={(event) => {
                event.preventDefault();
                void saveConfiguration("navigation", { ...navigationDraft, sortOrder: Number(navigationDraft.sortOrder) });
              }}>
                <label>Location<select className={fieldClass} value={navigationDraft.location} onChange={(event) => setNavigationDraft({ ...navigationDraft, location: event.target.value })}><option>header</option><option>footer</option></select></label>
                <label>Audience<select className={fieldClass} value={navigationDraft.audience} onChange={(event) => setNavigationDraft({ ...navigationDraft, audience: event.target.value })}><option value="consumer">Consumer</option><option value="business">Business</option><option value="all">All</option></select></label>
                <label>Group label<input className={fieldClass} value={navigationDraft.groupLabel} onChange={(event) => setNavigationDraft({ ...navigationDraft, groupLabel: event.target.value })}/></label>
                <label>Link label<input className={fieldClass} required value={navigationDraft.label} onChange={(event) => setNavigationDraft({ ...navigationDraft, label: event.target.value })}/></label>
                <label>Internal path<input className={fieldClass} required value={navigationDraft.href} onChange={(event) => setNavigationDraft({ ...navigationDraft, href: event.target.value })} placeholder="/help"/></label>
                <label>Order<input className={fieldClass} type="number" value={navigationDraft.sortOrder} onChange={(event) => setNavigationDraft({ ...navigationDraft, sortOrder: event.target.value })}/></label>
                <label>Status<select className={fieldClass} value={navigationDraft.status} onChange={(event) => setNavigationDraft({ ...navigationDraft, status: event.target.value })}><option>draft</option><option>published</option><option>archived</option></select></label>
                <label className="admin-cms-check"><input type="checkbox" checked={navigationDraft.visible} onChange={(event) => setNavigationDraft({ ...navigationDraft, visible: event.target.checked })}/> Visible</label>
                {props.canManageSettings && <div className="admin-cms-form-actions"><button className="button button-primary" disabled={saving}>Save navigation</button></div>}
              </form>
            </section>
          </div>}

          {tab === "categories" && <div className="admin-cms-workspace">
            <section className="panel admin-cms-list">
              <div className="panel-heading"><div><h2>Content categories</h2><p>Parent categories and subcategories for help and policy content.</p></div></div>
              <div className="admin-table-scroll"><table className="admin-table">
                <thead><tr><th>Name</th><th>Type</th><th>Audience</th><th>Parent</th><th>Order</th><th>Status</th><th/></tr></thead>
                <tbody>{config?.categories.map((category) => <tr key={category.id}>
                  <td>{category.name}<small>{category.slug}</small></td><td>{category.content_kind.replaceAll("_", " ")}</td><td>{category.audience}</td>
                  <td>{category.parent_name || "Top level"}</td><td>{category.sort_order}</td><td>{category.active ? "active" : "archived"}</td>
                  <td><button className="button button-secondary" type="button" onClick={() => setCategoryDraft({
                    id: category.id, contentKind: category.content_kind, audience: category.audience,
                    name: category.name, slug: category.slug, parentId: category.parent_id || "", sortOrder: String(category.sort_order),
                  })}>Edit</button>{category.active && <button className="button button-quiet" type="button" disabled={saving} onClick={() => void archiveCategory(category)}>Archive</button>}</td>
                </tr>)}</tbody>
              </table></div>
            </section>
            <section className="panel admin-cms-editor">
              <div className="panel-heading"><div><h2>{categoryDraft.id ? "Edit category" : "Add category"}</h2></div>
                <button className="button button-secondary" type="button" onClick={() => setCategoryDraft({ id: "", contentKind: "help_article", audience: "all", name: "", slug: "", parentId: "", sortOrder: "0" })}>New</button>
              </div>
              <form className="admin-cms-form" onSubmit={(event) => {
                event.preventDefault();
                void saveConfiguration("category", { ...categoryDraft, sortOrder: Number(categoryDraft.sortOrder) });
              }}>
                <label>Content type<select className={fieldClass} value={categoryDraft.contentKind} onChange={(event) => setCategoryDraft({ ...categoryDraft, contentKind: event.target.value })}><option value="help_article">Help article</option><option value="policy">Policy</option></select></label>
                <label>Audience<select className={fieldClass} value={categoryDraft.audience} onChange={(event) => setCategoryDraft({ ...categoryDraft, audience: event.target.value })}><option value="all">All</option><option value="consumer">Consumer</option><option value="business">Business</option></select></label>
                <label>Name<input className={fieldClass} required value={categoryDraft.name} onChange={(event) => setCategoryDraft({ ...categoryDraft, name: event.target.value })}/></label>
                <label>Slug<input className={fieldClass} required pattern="[a-z0-9]+(-[a-z0-9]+)*" value={categoryDraft.slug} onChange={(event) => setCategoryDraft({ ...categoryDraft, slug: event.target.value })}/></label>
                <label>Parent category<select className={fieldClass} value={categoryDraft.parentId} onChange={(event) => setCategoryDraft({ ...categoryDraft, parentId: event.target.value })}>
                  <option value="">Top level</option>{categories.filter((category) => category.id !== categoryDraft.id && category.content_kind === categoryDraft.contentKind && category.active !== false).map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
                </select></label>
                <label>Order<input className={fieldClass} type="number" value={categoryDraft.sortOrder} onChange={(event) => setCategoryDraft({ ...categoryDraft, sortOrder: event.target.value })}/></label>
                {props.canManageSettings && <div className="admin-cms-form-actions"><button className="button button-primary" disabled={saving}>Save category</button></div>}
              </form>
            </section>
          </div>}

          {tab === "redirects" && <div className="admin-cms-workspace">
            <section className="panel admin-cms-list">
              <div className="panel-heading"><div><h2>URL redirects</h2><p>Same-site redirects only; cycles and canonical collisions are rejected.</p></div></div>
              {config?.redirects.length ? <div className="admin-table-scroll"><table className="admin-table">
                <thead><tr><th>From</th><th>To</th><th>Code</th><th>Status</th><th/></tr></thead>
                <tbody>{config.redirects.map((redirect) => <tr key={redirect.id}>
                  <td>{redirect.source_path}</td><td>{redirect.destination_path}</td><td>{redirect.status_code}</td><td>{redirect.status}</td>
                  <td><button className="button button-secondary" type="button" onClick={() => setRedirectDraft({
                    id: redirect.id, sourcePath: redirect.source_path, destinationPath: redirect.destination_path,
                    statusCode: String(redirect.status_code), status: redirect.status,
                  })}>Edit</button></td>
                </tr>)}</tbody>
              </table></div> : <div className="admin-cms-empty"><strong>No redirects configured</strong><span>No URL redirect records are active.</span></div>}
            </section>
            <section className="panel admin-cms-editor">
              <div className="panel-heading"><div><h2>{redirectDraft.id ? "Edit redirect" : "Add redirect"}</h2></div>
                <button className="button button-secondary" type="button" onClick={() => setRedirectDraft({ id: "", sourcePath: "", destinationPath: "", statusCode: "301", status: "draft" })}>New</button>
              </div>
              <form className="admin-cms-form" onSubmit={(event) => {
                event.preventDefault();
                void saveConfiguration("redirect", { ...redirectDraft, statusCode: Number(redirectDraft.statusCode) });
              }}>
                <label>Source path<input className={fieldClass} required value={redirectDraft.sourcePath} onChange={(event) => setRedirectDraft({ ...redirectDraft, sourcePath: event.target.value })} placeholder="/old-page"/></label>
                <label>Destination path<input className={fieldClass} required value={redirectDraft.destinationPath} onChange={(event) => setRedirectDraft({ ...redirectDraft, destinationPath: event.target.value })} placeholder="/new-page"/></label>
                <label>Redirect code<select className={fieldClass} value={redirectDraft.statusCode} onChange={(event) => setRedirectDraft({ ...redirectDraft, statusCode: event.target.value })}><option value="301">301 · permanent</option><option value="302">302 · temporary</option></select></label>
                <label>Status<select className={fieldClass} value={redirectDraft.status} onChange={(event) => setRedirectDraft({ ...redirectDraft, status: event.target.value })}><option>draft</option><option>published</option><option>archived</option></select></label>
                {props.canManageSettings && <div className="admin-cms-form-actions"><button className="button button-primary" disabled={saving}>Save redirect</button></div>}
              </form>
            </section>
          </div>}

          {tab === "media" && <section className="panel admin-cms-media">
            <div className="panel-heading"><div><h2>Approved media directory</h2><p>Only published, clean-scanned public images are listed. Uploads are disabled.</p></div></div>
            {!props.canReadMedia ? <div className="admin-cms-empty"><strong>Media permission required</strong><span>Your role cannot inspect media references.</span></div>
              : config?.approvedMedia.length ? <div className="admin-cms-media-grid">{config.approvedMedia.map((media) => <article key={media.media_id}>
                <img src={media.public_url} alt={media.alt_text || "Approved public media asset"} loading="lazy" referrerPolicy="no-referrer"/>
                <p><strong>{media.media_type}</strong> · clean scan</p>
                {media.content_title && <small>Used by {media.content_title} · {media.alt_text}</small>}
                <label>CMS item<select className={fieldClass} value={mediaContentId} onChange={(event) => setMediaContentId(event.target.value)}>
                  <option value="">Choose content</option>{items.filter((item) => item.status !== "archived").map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
                </select></label>
                <label>Alternative text<input className={fieldClass} value={mediaAltText} onChange={(event) => setMediaAltText(event.target.value)} maxLength={250}/></label>
                {props.canManageSettings && <button className="button button-secondary" type="button" disabled={!mediaContentId || !mediaAltText.trim() || saving} onClick={() => void saveConfiguration("media-reference", {
                  contentId: mediaContentId, mediaSource: "platform_public_review_media", mediaId: media.media_id, altText: mediaAltText,
                }, "reference")}>Reference asset</button>}
              </article>)}</div> : <div className="admin-cms-empty"><strong>No eligible public images</strong><span>The development database currently contains no clean-scanned published review images. No upload control is available.</span></div>}
          </section>}

          {tab === "analytics" && <section className="panel admin-cms-analytics">
            <div className="panel-heading"><div><h2>Content analytics</h2><p>Counts are calculated from current CMS database rows and revision history.</p></div></div>
            {!props.canReadAnalytics ? <div className="admin-cms-empty"><strong>Analytics permission required</strong><span>Your role cannot view editorial metrics.</span></div>
              : analytics ? <div className="admin-cms-metrics">
                {[
                  ["Total records", analytics.total],
                  ["Drafts", analytics.drafts],
                  ["Published", analytics.published],
                  ["Scheduled", analytics.scheduled],
                  ["Archived", analytics.archived],
                  ["Help articles", analytics.help_articles],
                  ["Policies", analytics.policies],
                  ["Schedules past due", analytics.past_schedule],
                ].map(([label, value]) => <article key={label}><span>{label}</span><strong>{value}</strong></article>)}
              </div> : <div className="admin-cms-empty"><strong>Analytics are unavailable</strong><span>Refresh to load current database metrics.</span></div>}
          </section>}
        </>
      )}
    </section>
  );
}
