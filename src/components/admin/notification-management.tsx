"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";

type Category = {
  category: string;
  label: string;
  audience: "consumer" | "business" | "administrator" | "all";
  purpose: "transactional" | "promotional";
  mandatory: boolean;
  default_enabled: boolean;
};

type NotificationItem = {
  id: string;
  platform: "consumer" | "business" | "administrator";
  category: string;
  title: string;
  body: string | null;
  body_hidden: boolean;
  href: string;
  priority: string;
  delivery_status: string;
  read_status: string;
  recipient_count: number;
  read_count: number;
  campaign_id: string | null;
  created_at: string;
};

type Template = {
  id: string;
  template_key: string;
  name: string;
  audience: Category["audience"];
  category: string;
  category_label?: string;
  priority: string;
  title_template: string;
  body_template: string;
  href_template: string;
  status: string;
  version: number;
  updated_at: string;
};

type Campaign = {
  id: string;
  name: string;
  audience: Category["audience"];
  category: string;
  category_label?: string;
  purpose: string;
  priority: string;
  title_template: string;
  body_template: string;
  href_template: string;
  status: string;
  scheduled_at: string | null;
  expires_at: string | null;
  targeted: number;
  delivered: number;
  suppressed: number;
  failed: number;
  created_at: string;
  updated_at: string;
};

type Analytics = {
  days: number;
  summary: { generated: number; delivered: number; read: number; failed: number; recent: number };
  categories: { category: string; total: number; delivered: number; failed: number }[];
  priorities: { priority: string; total: number }[];
  trends: { week: string; generated: number; delivered: number; failed: number }[];
  campaigns: { id: string; name: string; status: string; targeted: number; delivered: number; suppressed: number; failed: number }[];
  staffWorkload: { role: string; active_admins: number; unread_notifications: number }[];
};

type Tab = "activity" | "templates" | "campaigns" | "analytics";

const tabs: { value: Tab; label: string }[] = [
  { value: "activity", label: "Notification directory" },
  { value: "templates", label: "Templates" },
  { value: "campaigns", label: "Campaigns" },
  { value: "analytics", label: "Analytics" },
];

const priorities = ["low", "normal", "high", "urgent"] as const;
const audiences = ["consumer", "business", "administrator", "all"] as const;

const blankTemplate = {
  templateKey: "",
  name: "",
  audience: "all" as Category["audience"],
  category: "platform_announcement",
  priority: "normal",
  titleTemplate: "",
  bodyTemplate: "",
  hrefTemplate: "/",
  changeNote: "",
};

const blankCampaign = {
  name: "",
  audience: "all" as Category["audience"],
  category: "platform_announcement",
  priority: "normal",
  templateId: "",
  titleTemplate: "",
  bodyTemplate: "",
  hrefTemplate: "/",
  scheduledAt: "",
  expiresAt: "",
};

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    credentials: "same-origin",
    cache: "no-store",
    headers: { "Content-Type": "application/json", ...init?.headers },
  });
  const payload: unknown = await response.json();
  if (!response.ok) {
    throw new Error(
      typeof payload === "object" && payload !== null && "error" in payload
        ? String(payload.error)
        : "The request could not be completed.",
    );
  }
  return payload as T;
}

function dateLabel(value: string | null | undefined): string {
  if (!value) return "Not scheduled";
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? "Invalid date" : date.toLocaleString();
}

function previewCopy(value: string): string {
  return value
    .replaceAll("{{accountName}}", "Alex")
    .replaceAll("{{businessName}}", "Your business")
    .replaceAll("{{actionUrl}}", "/account");
}

function numberLabel(value: number | string | null | undefined): string {
  const number = Number(value ?? 0);
  return Number.isFinite(number) ? number.toLocaleString() : "0";
}

interface Props {
  canReadAnalytics: boolean;
  canManageTemplates: boolean;
  canManageCampaigns: boolean;
}

export function NotificationManagement({
  canReadAnalytics,
  canManageTemplates,
  canManageCampaigns,
}: Props) {
  const [tab, setTab] = useState<Tab>("activity");
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [analytics, setAnalytics] = useState<Analytics | null>(null);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [filters, setFilters] = useState({ q: "", category: "", platform: "", priority: "", status: "" });
  const [appliedFilters, setAppliedFilters] = useState(filters);
  const [templateDraft, setTemplateDraft] = useState(blankTemplate);
  const [editingTemplateId, setEditingTemplateId] = useState("");
  const [templateHistory, setTemplateHistory] = useState<{
    name: string;
    revisions: { version: number; change_note: string; changed_by: string; created_at: string }[];
  } | null>(null);
  const [campaignDraft, setCampaignDraft] = useState(blankCampaign);
  const [editingCampaignId, setEditingCampaignId] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const pageSize = 25;
  const campaignCategories = useMemo(
    () => categories.filter((category) =>
      category.audience === "all" || category.audience === campaignDraft.audience),
    [categories, campaignDraft.audience],
  );
  const templateCategories = useMemo(
    () => categories.filter((category) =>
      category.audience === "all" || category.audience === templateDraft.audience),
    [categories, templateDraft.audience],
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
      for (const [key, value] of Object.entries(appliedFilters)) {
        if (value) params.set(key, value);
      }
      const [directory, templateResult, campaignResult, analyticsResult] = await Promise.all([
        requestJson<{
          items: NotificationItem[];
          categories: Category[];
          pagination: { total: number };
        }>(`/api/admin/notifications?${params}`),
        requestJson<{ templates: Template[] }>("/api/admin/notifications/templates"),
        requestJson<{ campaigns: Campaign[] }>("/api/admin/notifications/campaigns"),
        canReadAnalytics
          ? requestJson<Analytics>("/api/admin/notifications/analytics?days=90")
          : Promise.resolve(null),
      ]);
      setItems(directory.items);
      setCategories(directory.categories);
      setTotal(directory.pagination.total);
      setTemplates(templateResult.templates);
      setCampaigns(campaignResult.campaigns);
      setAnalytics(analyticsResult);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Notification data could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [appliedFilters, canReadAnalytics, page]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPage(1);
    setAppliedFilters(filters);
  }

  function clearNotice() {
    setNotice("");
    setError("");
  }

  async function saveTemplate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canManageTemplates) return;
    setBusy(true);
    clearNotice();
    try {
      const body = {
        ...templateDraft,
        status: "draft",
      };
      if (editingTemplateId) {
        await requestJson(`/api/admin/notifications/templates/${editingTemplateId}`, {
          method: "PATCH",
          body: JSON.stringify({ ...body, action: "save" }),
        });
        setNotice("Template revision saved as a draft. Activate it when ready.");
      } else {
        await requestJson("/api/admin/notifications/templates", {
          method: "POST",
          body: JSON.stringify(body),
        });
        setNotice("Template draft created.");
      }
      setTemplateDraft(blankTemplate);
      setEditingTemplateId("");
      await loadData();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Template could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  function editTemplate(template: Template) {
    setEditingTemplateId(template.id);
    setTemplateDraft({
      templateKey: template.template_key,
      name: template.name,
      audience: template.audience,
      category: template.category,
      priority: template.priority,
      titleTemplate: template.title_template,
      bodyTemplate: template.body_template,
      hrefTemplate: template.href_template,
      changeNote: "",
    });
  }

  async function templateAction(template: Template, action: "activate" | "archive") {
    if (!canManageTemplates) return;
    if (action === "archive" && !window.confirm(`Archive “${template.name}”?`)) return;
    setBusy(true);
    clearNotice();
    try {
      await requestJson(`/api/admin/notifications/templates/${template.id}`, {
        method: "PATCH",
        body: JSON.stringify({ action }),
      });
      setNotice(action === "activate" ? "Template activated." : "Template archived.");
      await loadData();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Template action could not be completed.");
    } finally {
      setBusy(false);
    }
  }

  async function loadTemplateHistory(template: Template) {
    clearNotice();
    try {
      const result = await requestJson<{
        revisions: { version: number; change_note: string; changed_by: string; created_at: string }[];
      }>(`/api/admin/notifications/templates/${template.id}`);
      setTemplateHistory({ name: template.name, revisions: result.revisions });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Template history could not be loaded.");
    }
  }

  function editCampaign(campaign: Campaign) {
    setEditingCampaignId(campaign.id);
    setCampaignDraft({
      name: campaign.name,
      audience: campaign.audience,
      category: campaign.category,
      priority: campaign.priority,
      templateId: "",
      titleTemplate: campaign.title_template,
      bodyTemplate: campaign.body_template,
      hrefTemplate: campaign.href_template,
      scheduledAt: campaign.scheduled_at ? new Date(campaign.scheduled_at).toISOString().slice(0, 16) : "",
      expiresAt: campaign.expires_at ? new Date(campaign.expires_at).toISOString().slice(0, 16) : "",
    });
  }

  async function saveCampaign(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canManageCampaigns) return;
    const form = new FormData(event.currentTarget);
    const action = String(form.get("campaignAction") || "save");
    if (action === "publish" && !window.confirm("Publish this notification campaign to its eligible audience now?")) return;
    setBusy(true);
    clearNotice();
    try {
      const payload = {
        name: campaignDraft.name,
        audience: campaignDraft.audience,
        category: campaignDraft.category,
        priority: campaignDraft.priority,
        templateId: campaignDraft.templateId || null,
        titleTemplate: campaignDraft.titleTemplate,
        bodyTemplate: campaignDraft.bodyTemplate,
        hrefTemplate: campaignDraft.hrefTemplate,
      };
      let campaignId = editingCampaignId;
      if (campaignId) {
        await requestJson(`/api/admin/notifications/campaigns/${campaignId}`, {
          method: "PATCH",
          body: JSON.stringify({ ...payload, action: "save" }),
        });
      } else {
        const created = await requestJson<{ campaign: { id: string } }>(
          "/api/admin/notifications/campaigns",
          { method: "POST", body: JSON.stringify(payload) },
        );
        campaignId = created.campaign.id;
      }
      if (action === "schedule") {
        if (!campaignDraft.scheduledAt) throw new Error("Choose a schedule date and time.");
        await requestJson(`/api/admin/notifications/campaigns/${campaignId}`, {
          method: "PATCH",
          body: JSON.stringify({
            action: "schedule",
            scheduledAt: new Date(campaignDraft.scheduledAt).toISOString(),
            expiresAt: campaignDraft.expiresAt ? new Date(campaignDraft.expiresAt).toISOString() : null,
          }),
        });
        setNotice("Campaign scheduled. It will deliver when the scheduled-campaign processor runs.");
      } else if (action === "publish") {
        await requestJson(`/api/admin/notifications/campaigns/${campaignId}`, {
          method: "PATCH",
          body: JSON.stringify({ action: "publish" }),
        });
        setNotice("Campaign published to the in-app feeds. No external delivery was attempted.");
      } else {
        setNotice("Campaign draft saved.");
      }
      setCampaignDraft(blankCampaign);
      setEditingCampaignId("");
      await loadData();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Campaign could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  async function campaignAction(campaign: Campaign, action: "publish" | "cancel") {
    if (!canManageCampaigns) return;
    const prompt = action === "publish"
      ? `Publish “${campaign.name}” now to its eligible audience?`
      : `Cancel “${campaign.name}”?`;
    if (!window.confirm(prompt)) return;
    setBusy(true);
    clearNotice();
    try {
      const result = await requestJson<{ delivery?: { targeted: number; delivered: number; suppressed: number } }>(
        `/api/admin/notifications/campaigns/${campaign.id}`,
        { method: "PATCH", body: JSON.stringify({ action }) },
      );
      setNotice(action === "publish"
        ? `In-app campaign delivered to ${numberLabel(result.delivery?.delivered)} eligible recipients.`
        : "Campaign cancelled.");
      await loadData();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Campaign action could not be completed.");
    } finally {
      setBusy(false);
    }
  }

  async function processDueCampaigns() {
    if (!canManageCampaigns) return;
    setBusy(true);
    clearNotice();
    try {
      const result = await requestJson<{ processed: number; failures: string[]; warning: string | null }>(
        "/api/admin/notifications",
        { method: "POST", body: JSON.stringify({ action: "process_due" }) },
      );
      setNotice(result.warning || `${result.processed} due campaign${result.processed === 1 ? "" : "s"} processed.`);
      await loadData();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Scheduled campaigns could not be processed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="admin-catalog notification-module">
      <header className="module-header">
        <div>
          <p className="eyebrow">Platform operations</p>
          <h1>Platform notifications</h1>
          <p>In-app notification records, delivery operations, templates, and audience analytics.</p>
        </div>
        <button className="button button-secondary" type="button" onClick={() => void loadData()} disabled={loading || busy}>
          Refresh
        </button>
      </header>

      {error && <p className="notification-message notification-error" role="alert">{error}</p>}
      {notice && <p className="notification-message" role="status">{notice}</p>}

      <nav className="admin-tabs" aria-label="Notification management sections">
        {tabs.map((item) => (
          <button
            type="button"
            className={tab === item.value ? "active" : ""}
            key={item.value}
            onClick={() => setTab(item.value)}
          >
            {item.label}
          </button>
        ))}
      </nav>

      {loading ? (
        <section className="admin-panel" aria-live="polite">Loading notification records…</section>
      ) : tab === "activity" ? (
        <section className="admin-panel">
          <h2>Cross-platform notification directory</h2>
          <p className="notification-help">
            Recipient identities and message details are restricted. Consumer and business status is derived from their own read records.
          </p>
          <form className="admin-filter-row notification-filters" onSubmit={applyFilters}>
            <label>Search title or permitted details
              <input value={filters.q} maxLength={100} onChange={(event) => setFilters({ ...filters, q: event.target.value })}/>
            </label>
            <label>Platform
              <select value={filters.platform} onChange={(event) => setFilters({ ...filters, platform: event.target.value })}>
                <option value="">All platforms</option>
                <option value="consumer">Consumer</option>
                <option value="business">Business</option>
                <option value="administrator">Administrator</option>
              </select>
            </label>
            <label>Category
              <select value={filters.category} onChange={(event) => setFilters({ ...filters, category: event.target.value })}>
                <option value="">All categories</option>
                {categories.map((category) => <option value={category.category} key={category.category}>{category.label}</option>)}
              </select>
            </label>
            <label>Priority
              <select value={filters.priority} onChange={(event) => setFilters({ ...filters, priority: event.target.value })}>
                <option value="">All priorities</option>
                {priorities.map((priority) => <option value={priority} key={priority}>{priority}</option>)}
              </select>
            </label>
            <label>Read state
              <select value={filters.status} onChange={(event) => setFilters({ ...filters, status: event.target.value })}>
                <option value="">All states</option>
                <option value="unread">Unread</option>
                <option value="read">Read</option>
                <option value="archived">Archived</option>
              </select>
            </label>
            <button type="submit" className="button button-primary">Apply filters</button>
          </form>

          {items.length ? (
            <div className="admin-table-scroll">
              <table className="admin-table">
                <thead><tr><th>Notification</th><th>Platform</th><th>Priority</th><th>Delivery / read</th><th>Recipients</th><th>Created</th></tr></thead>
                <tbody>{items.map((item) => (
                  <tr key={`${item.platform}-${item.id}`}>
                    <td>
                      <strong>{item.title}</strong>
                      <small>{item.body_hidden ? "Details restricted" : item.body || "No additional details"} · {item.category.replaceAll("_", " ")}</small>
                      {item.href && <a className="text-link" href={item.href}>Open related page</a>}
                    </td>
                    <td>{item.platform}</td>
                    <td><span className={`business-status status-${item.priority}`}>{item.priority}</span></td>
                    <td>{item.delivery_status}<small>{item.read_status}</small></td>
                    <td>{item.read_count}/{item.recipient_count} read</td>
                    <td>{dateLabel(item.created_at)}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          ) : <div className="notification-empty"><strong>No matching notifications</strong><span>Clear filters or wait for a new in-app notification.</span></div>}
          <div className="pagination">
            <span>{numberLabel(total)} records</span>
            <button className="button button-secondary" type="button" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>Previous</button>
            <span>Page {page} of {Math.max(1, Math.ceil(total / pageSize))}</span>
            <button className="button button-secondary" type="button" disabled={page * pageSize >= total} onClick={() => setPage((value) => value + 1)}>Next</button>
          </div>
        </section>
      ) : tab === "templates" ? (
        <div className="notification-columns">
          <section className="admin-panel">
            <h2>{editingTemplateId ? "Edit notification template" : "Create a template draft"}</h2>
            {canManageTemplates ? (
              <form className="notification-form" onSubmit={(event) => void saveTemplate(event)}>
                <div className="notification-form-grid">
                  <label>Template key<input required pattern="[a-z0-9]+(-[a-z0-9]+)*" maxLength={100} disabled={Boolean(editingTemplateId)} value={templateDraft.templateKey} onChange={(event) => setTemplateDraft({ ...templateDraft, templateKey: event.target.value })}/></label>
                  <label>Name<input required minLength={2} maxLength={120} value={templateDraft.name} onChange={(event) => setTemplateDraft({ ...templateDraft, name: event.target.value })}/></label>
                  <label>Audience<select value={templateDraft.audience} onChange={(event) => setTemplateDraft({ ...templateDraft, audience: event.target.value as Category["audience"] })}>{audiences.map((audience) => <option key={audience} value={audience}>{audience}</option>)}</select></label>
                  <label>Category<select value={templateDraft.category} onChange={(event) => setTemplateDraft({ ...templateDraft, category: event.target.value })}>{templateCategories.map((category) => <option key={category.category} value={category.category}>{category.label}</option>)}</select></label>
                  <label>Priority<select value={templateDraft.priority} onChange={(event) => setTemplateDraft({ ...templateDraft, priority: event.target.value })}>{priorities.map((priority) => <option key={priority}>{priority}</option>)}</select></label>
                  <label>In-app destination<input required maxLength={500} value={templateDraft.hrefTemplate} onChange={(event) => setTemplateDraft({ ...templateDraft, hrefTemplate: event.target.value })}/></label>
                </div>
                <label>Title template<input required maxLength={160} value={templateDraft.titleTemplate} onChange={(event) => setTemplateDraft({ ...templateDraft, titleTemplate: event.target.value })}/></label>
                <label>Message template<textarea required maxLength={500} value={templateDraft.bodyTemplate} onChange={(event) => setTemplateDraft({ ...templateDraft, bodyTemplate: event.target.value })}/></label>
                <label>Revision note<input maxLength={500} value={templateDraft.changeNote} onChange={(event) => setTemplateDraft({ ...templateDraft, changeNote: event.target.value })}/></label>
                <p className="notification-help">Supported plain-text variables: <code>{"{{accountName}}"}</code>, <code>{"{{businessName}}"}</code>, and <code>{"{{actionUrl}}"}</code>. HTML is not rendered.</p>
                <div className="notification-preview"><strong>Preview</strong><b>{previewCopy(templateDraft.titleTemplate) || "Notification title"}</b><span>{previewCopy(templateDraft.bodyTemplate) || "Notification copy preview."}</span></div>
                <div className="notification-actions">
                  <button className="button button-primary" disabled={busy} type="submit">{busy ? "Saving…" : editingTemplateId ? "Save new revision" : "Save draft"}</button>
                  {editingTemplateId && <button className="button button-secondary" type="button" onClick={() => { setEditingTemplateId(""); setTemplateDraft(blankTemplate); }}>Discard edit</button>}
                </div>
              </form>
            ) : <p className="notification-help">Template management permission is required to create or change templates.</p>}
          </section>
          <section className="admin-panel">
            <h2>Saved templates</h2>
            {templates.length ? <div className="notification-list">
              {templates.map((template) => <article className="notification-record" key={template.id}>
                <div><strong>{template.name}</strong><small>{template.template_key} · {template.category} · v{template.version}</small><small>{template.audience} · {template.status} · {template.priority}</small></div>
                <div className="notification-actions">
                  <button className="text-link" type="button" onClick={() => void loadTemplateHistory(template)}>History</button>
                  {canManageTemplates && template.status !== "archived" && <>
                    <button className="text-link" type="button" onClick={() => editTemplate(template)}>Edit</button>
                    {template.status !== "active" && <button className="text-link" type="button" disabled={busy} onClick={() => void templateAction(template, "activate")}>Activate</button>}
                    <button className="text-link" type="button" disabled={busy} onClick={() => void templateAction(template, "archive")}>Archive</button>
                  </>}
                </div>
              </article>)}
            </div> : <div className="notification-empty"><strong>No saved templates</strong><span>Create a draft to start a versioned template.</span></div>}
          </section>
        </div>
      ) : tab === "campaigns" ? (
        <div className="notification-columns">
          <section className="admin-panel">
            <h2>{editingCampaignId ? "Edit campaign draft" : "Create an in-app campaign"}</h2>
            {canManageCampaigns ? (
              <form className="notification-form" onSubmit={(event) => void saveCampaign(event)}>
                <div className="notification-form-grid">
                  <label>Campaign name<input required minLength={2} maxLength={120} value={campaignDraft.name} onChange={(event) => setCampaignDraft({ ...campaignDraft, name: event.target.value })}/></label>
                  <label>Audience<select value={campaignDraft.audience} onChange={(event) => setCampaignDraft({ ...campaignDraft, audience: event.target.value as Category["audience"] })}>{audiences.map((audience) => <option key={audience} value={audience}>{audience}</option>)}</select></label>
                  <label>Category<select value={campaignDraft.category} onChange={(event) => setCampaignDraft({ ...campaignDraft, category: event.target.value })}>{campaignCategories.map((category) => <option key={category.category} value={category.category}>{category.label} · {category.purpose}</option>)}</select></label>
                  <label>Priority<select value={campaignDraft.priority} onChange={(event) => setCampaignDraft({ ...campaignDraft, priority: event.target.value })}>{priorities.map((priority) => <option key={priority}>{priority}</option>)}</select></label>
                  <label>Active template<select value={campaignDraft.templateId} onChange={(event) => {
                    const templateId = event.target.value;
                    const template = templates.find((item) => item.id === templateId);
                    setCampaignDraft({
                      ...campaignDraft,
                      templateId,
                      ...(template ? {
                        category: template.category,
                        priority: template.priority,
                        titleTemplate: template.title_template,
                        bodyTemplate: template.body_template,
                        hrefTemplate: template.href_template,
                      } : {}),
                    });
                  }}><option value="">Use custom message</option>{templates.filter((template) => template.status === "active" && (template.audience === "all" || template.audience === campaignDraft.audience)).map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}</select></label>
                  <label>Schedule at (optional)<input type="datetime-local" value={campaignDraft.scheduledAt} onChange={(event) => setCampaignDraft({ ...campaignDraft, scheduledAt: event.target.value })}/></label>
                  <label>Expires at (optional)<input type="datetime-local" value={campaignDraft.expiresAt} onChange={(event) => setCampaignDraft({ ...campaignDraft, expiresAt: event.target.value })}/></label>
                  <label>In-app destination<input required maxLength={500} value={campaignDraft.hrefTemplate} onChange={(event) => setCampaignDraft({ ...campaignDraft, hrefTemplate: event.target.value, templateId: "" })}/></label>
                </div>
                <label>Title<input required maxLength={160} value={campaignDraft.titleTemplate} onChange={(event) => setCampaignDraft({ ...campaignDraft, titleTemplate: event.target.value, templateId: "" })}/></label>
                <label>Message<textarea required maxLength={500} value={campaignDraft.bodyTemplate} onChange={(event) => setCampaignDraft({ ...campaignDraft, bodyTemplate: event.target.value, templateId: "" })}/></label>
                <div className="notification-preview"><strong>Preview · in-app only</strong><b>{previewCopy(campaignDraft.titleTemplate) || "Notification title"}</b><span>{previewCopy(campaignDraft.bodyTemplate) || "Notification message preview."}</span><small>{campaignDraft.audience} audience · {campaignDraft.category}</small></div>
                <p className="notification-help">Scheduled campaigns are processed by an authorized admin action; no persistent scheduler is configured. Email, SMS, WhatsApp and push are not sent.</p>
                <div className="notification-actions">
                  <button className="button button-secondary" name="campaignAction" value="save" type="submit" disabled={busy}>Save draft</button>
                  <button className="button button-secondary" name="campaignAction" value="schedule" type="submit" disabled={busy}>Schedule</button>
                  <button className="button button-primary" name="campaignAction" value="publish" type="submit" disabled={busy}>Publish now</button>
                  {editingCampaignId && <button className="button button-secondary" type="button" onClick={() => { setEditingCampaignId(""); setCampaignDraft(blankCampaign); }}>Discard edit</button>}
                </div>
              </form>
            ) : <p className="notification-help">Campaign management permission is required to create, schedule, publish, or cancel campaigns.</p>}
          </section>
          <section className="admin-panel">
            <div className="notification-panel-heading">
              <h2>Campaign history</h2>
              {canManageCampaigns && <button type="button" className="button button-secondary" disabled={busy} onClick={() => void processDueCampaigns()}>Process due campaigns</button>}
            </div>
            {campaigns.length ? <div className="notification-list">
              {campaigns.map((campaign) => <article className="notification-record" key={campaign.id}>
                <div><strong>{campaign.name}</strong><small>{campaign.audience} · {campaign.category} · {campaign.priority}</small><small>{campaign.status} · scheduled: {dateLabel(campaign.scheduled_at)}</small><small>{numberLabel(campaign.delivered)} delivered / {numberLabel(campaign.targeted)} targeted · {numberLabel(campaign.suppressed)} suppressed · {numberLabel(campaign.failed)} failed</small></div>
                <div className="notification-actions">
                  {canManageCampaigns && campaign.status === "draft" && <button className="text-link" type="button" onClick={() => editCampaign(campaign)}>Edit</button>}
                  {canManageCampaigns && ["draft", "scheduled"].includes(campaign.status) && <button className="text-link" type="button" disabled={busy} onClick={() => void campaignAction(campaign, "publish")}>Publish now</button>}
                  {canManageCampaigns && ["draft", "scheduled"].includes(campaign.status) && <button className="text-link" type="button" disabled={busy} onClick={() => void campaignAction(campaign, "cancel")}>Cancel</button>}
                </div>
              </article>)}
            </div> : <div className="notification-empty"><strong>No campaigns yet</strong><span>Drafts and delivery results will appear here.</span></div>}
          </section>
        </div>
      ) : (
        <section className="admin-panel">
          <h2>Delivery analytics</h2>
          {canReadAnalytics && analytics ? <>
            <div className="notification-metrics">
              <article><span>Generated feed entries</span><strong>{numberLabel(analytics.summary.generated)}</strong></article>
              <article><span>In-app delivered</span><strong>{numberLabel(analytics.summary.delivered)}</strong></article>
              <article><span>Read</span><strong>{numberLabel(analytics.summary.read)}</strong></article>
              <article><span>Failed</span><strong>{numberLabel(analytics.summary.failed)}</strong></article>
              <article><span>Last 90 days</span><strong>{numberLabel(analytics.summary.recent)}</strong></article>
            </div>
            <div className="notification-columns">
              <div><h3>By category</h3>{analytics.categories.length ? analytics.categories.map((row) => <p className="notification-stat-row" key={row.category}><span>{row.category.replaceAll("_", " ")}</span><strong>{numberLabel(row.total)}</strong></p>) : <p className="notification-help">No notification records yet.</p>}</div>
              <div><h3>By priority</h3>{analytics.priorities.length ? analytics.priorities.map((row) => <p className="notification-stat-row" key={row.priority}><span>{row.priority}</span><strong>{numberLabel(row.total)}</strong></p>) : <p className="notification-help">No notification records yet.</p>}</div>
            </div>
            <h3>Historical weekly trend</h3>
            {analytics.trends.length ? <div className="admin-table-scroll"><table className="admin-table"><thead><tr><th>Week</th><th>Generated</th><th>Delivered</th><th>Failed</th></tr></thead><tbody>{analytics.trends.map((row) => <tr key={row.week}><td>{dateLabel(row.week)}</td><td>{numberLabel(row.generated)}</td><td>{numberLabel(row.delivered)}</td><td>{numberLabel(row.failed)}</td></tr>)}</tbody></table></div> : <div className="notification-empty"><strong>No historical data</strong><span>Weekly trends populate from actual notification records.</span></div>}
            <h3>Administrator workload</h3>
            {analytics.staffWorkload.length ? <div className="admin-table-scroll"><table className="admin-table"><thead><tr><th>Role</th><th>Active staff</th><th>Unread admin alerts</th></tr></thead><tbody>{analytics.staffWorkload.map((row) => <tr key={row.role}><td>{row.role.replaceAll("_", " ")}</td><td>{numberLabel(row.active_admins)}</td><td>{numberLabel(row.unread_notifications)}</td></tr>)}</tbody></table></div> : <p className="notification-help">No active administrator workload records.</p>}
            <h3>Campaign performance</h3>
            {analytics.campaigns.length ? <div className="admin-table-scroll"><table className="admin-table"><thead><tr><th>Campaign</th><th>Status</th><th>Targeted</th><th>Delivered</th><th>Suppressed</th><th>Failed</th></tr></thead><tbody>{analytics.campaigns.map((row) => <tr key={row.id}><td>{row.name}</td><td>{row.status}</td><td>{numberLabel(row.targeted)}</td><td>{numberLabel(row.delivered)}</td><td>{numberLabel(row.suppressed)}</td><td>{numberLabel(row.failed)}</td></tr>)}</tbody></table></div> : <p className="notification-help">No campaign runs have been recorded.</p>}
          </> : <div className="notification-empty"><strong>Analytics permission required</strong><span>Ask an administrator to grant notifications analytics access.</span></div>}
        </section>
      )}

      {templateHistory && (
        <div className="notification-history-backdrop" role="presentation" onClick={() => setTemplateHistory(null)}>
          <section className="notification-history-dialog" role="dialog" aria-modal="true" aria-label="Template revision history" onClick={(event) => event.stopPropagation()}>
            <div className="notification-panel-heading"><h2>{templateHistory.name} history</h2><button className="button button-secondary" type="button" onClick={() => setTemplateHistory(null)}>Close</button></div>
            {templateHistory.revisions.length ? <ol>{templateHistory.revisions.map((revision) => <li key={revision.version}><strong>Version {revision.version}</strong><small>{revision.change_note || "No revision note"} · {dateLabel(revision.created_at)}</small></li>)}</ol> : <p>No revision history is available.</p>}
          </section>
        </div>
      )}
    </section>
  );
}
