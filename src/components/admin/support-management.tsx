"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  SUPPORT_CATEGORIES,
  SUPPORT_CATEGORY_LABELS,
  SUPPORT_PRIORITIES,
  SUPPORT_STATUSES,
  type SupportCategory,
  type SupportPriority,
  type SupportStatus,
} from "@/lib/admin/support";

type Ticket = {
  id: string;
  source_type: "consumer_enquiry" | "business_support";
  subject: string;
  category: SupportCategory;
  priority: SupportPriority;
  status: SupportStatus;
  requester_name: string;
  requester_email: string | null;
  business_name: string | null;
  assigned_admin_user_id: string | null;
  first_response_due_at: string | null;
  resolution_due_at: string | null;
  first_response_at: string | null;
  resolved_at: string | null;
  closed_at: string | null;
  escalated_at: string | null;
  duplicate_of_ticket_id: string | null;
  tags: string[];
  created_at: string;
  updated_at: string;
  overdue: boolean;
  unassigned: boolean;
};

type Message = {
  id: string;
  sender_type: string;
  sender_name: string;
  sender_user_id: string | null;
  visibility: "public" | "internal";
  body: string;
  created_at: string;
};

type TicketDetail = {
  ticket: Ticket & {
    initial_message: string;
    requester_user_id: string | null;
    workspace_id: string | null;
    resolution_summary: string | null;
    satisfaction_rating: number | null;
    satisfaction_comment: string | null;
    satisfaction_received_at: string | null;
  };
  account: {
    type: string;
    name?: string | null;
    workspaceId?: string | null;
    ownerUserId?: string | null;
    authenticated?: boolean;
    notice?: string;
  };
  messages: Message[];
  timeline: {
    actor_type: string;
    actor_user_id: string | null;
    event_type: string;
    from_status: string | null;
    to_status: string | null;
    reason: string;
    metadata: Record<string, unknown>;
    created_at: string;
  }[];
  relatedRecords: { resource_type: string; resource_id: string; created_at: string }[];
};

type Analytics = {
  totals: {
    total: number;
    unresolved: number;
    unassigned: number;
    overdue: number;
    average_first_response_minutes: number | string | null;
    average_resolution_minutes: number | string | null;
  };
  byCategory: { category: SupportCategory; total: number }[];
  byPriority: { priority: SupportPriority; total: number }[];
  staffWorkload: { assigned_admin_user_id: string; unresolved: number; total: number }[];
  monthlyTrend: { month: string; created: number; resolved: number }[];
  satisfaction: { responses: number; average_rating: number | string | null; positive: number; negative: number };
};

type Template = { id: string; title: string; body: string; category: SupportCategory | null };
type Assignee = { user_id: string; role: string };
type SlaPolicy = { priority: SupportPriority; first_response_minutes: number; resolution_minutes: number };

interface Props {
  currentAdminUserId: string;
  canReadAnalytics: boolean;
  canManage: boolean;
  canReply: boolean;
  canAddNotes: boolean;
  canAssign: boolean;
  canEscalate: boolean;
  canManageTemplates: boolean;
  canManageSla: boolean;
  canReadFeedback: boolean;
  canReadPii: boolean;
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

function formatDate(value: string | null | undefined): string {
  if (!value) return "Not set";
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? "Not set" : date.toLocaleString();
}

function formatDateTimeInput(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return "";
  const localDate = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return localDate.toISOString().slice(0, 16);
}

function formatMinutes(value: number | string | null): string {
  const minutes = Number(value);
  if (!Number.isFinite(minutes)) return "Not available";
  if (minutes < 60) return `${Math.round(minutes)} min`;
  if (minutes < 1440) return `${(minutes / 60).toFixed(1)} hr`;
  return `${(minutes / 1440).toFixed(1)} days`;
}

function pretty(value: string): string {
  return value.replaceAll("_", " ");
}

function TicketStatus({ value }: { value: string }) {
  return <span className={`business-status status-${value.replaceAll("_", "-")}`}>{pretty(value)}</span>;
}

export function SupportManagement({
  currentAdminUserId,
  canReadAnalytics,
  canManage,
  canReply,
  canAddNotes,
  canAssign,
  canEscalate,
  canManageTemplates,
  canManageSla,
  canReadFeedback,
  canReadPii,
}: Props) {
  const [tab, setTab] = useState<"inbox" | "analytics" | "settings">("inbox");
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [analytics, setAnalytics] = useState<Analytics | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [detail, setDetail] = useState<TicketDetail | null>(null);
  const [assignees, setAssignees] = useState<Assignee[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [priorityFilter, setPriorityFilter] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [sourceFilter, setSourceFilter] = useState("");
  const [unassignedOnly, setUnassignedOnly] = useState(false);
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [sortBy, setSortBy] = useState("created_at");
  const [sortDirection, setSortDirection] = useState("desc");
  const [page, setPage] = useState(1);
  const [pageCount, setPageCount] = useState(1);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [statusDraft, setStatusDraft] = useState<SupportStatus>("open");
  const [priorityDraft, setPriorityDraft] = useState<SupportPriority>("normal");
  const [categoryDraft, setCategoryDraft] = useState<SupportCategory>("general");
  const [assigneeDraft, setAssigneeDraft] = useState("");
  const [dueDraft, setDueDraft] = useState("");
  const [tagsDraft, setTagsDraft] = useState("");
  const [reason, setReason] = useState("");
  const [reply, setReply] = useState("");
  const [internalNote, setInternalNote] = useState("");
  const [resolutionSummary, setResolutionSummary] = useState("");
  const [duplicateTarget, setDuplicateTarget] = useState("");
  const [templateDraft, setTemplateDraft] = useState({ title: "", body: "", category: "" });
  const [relatedType, setRelatedType] = useState("review");
  const [relatedId, setRelatedId] = useState("");
  const [slaDraft, setSlaDraft] = useState<SlaPolicy[]>([]);

  const loadTickets = useCallback(async () => {
    setLoading(true);
    setError("");
    const params = new URLSearchParams({ page: String(page), pageSize: "25", sortBy, sortDirection });
    if (query.trim()) params.set("q", query.trim());
    if (statusFilter) params.set("status", statusFilter);
    if (priorityFilter) params.set("priority", priorityFilter);
    if (categoryFilter) params.set("category", categoryFilter);
    if (sourceFilter) params.set("source", sourceFilter);
    if (unassignedOnly) params.set("unassigned", "true");
    if (overdueOnly) params.set("overdue", "true");
    try {
      const result = await responseJson<{
        tickets: Ticket[];
        analytics: Analytics | null;
        pagination: { pageCount: number };
      }>(await fetch(`/api/admin/support?${params}`, { cache: "no-store" }));
      setTickets(result.tickets);
      setAnalytics(result.analytics);
      setPageCount(Math.max(1, result.pagination.pageCount));
      if (selectedId && !result.tickets.some((ticket) => ticket.id === selectedId)) {
        setSelectedId("");
        setDetail(null);
      }
    } catch (caught) {
      setTickets([]);
      setAnalytics(null);
      setError(caught instanceof Error ? caught.message : "Unable to load support tickets.");
    } finally {
      setLoading(false);
    }
  }, [
    categoryFilter,
    overdueOnly,
    page,
    priorityFilter,
    query,
    selectedId,
    sortBy,
    sortDirection,
    sourceFilter,
    statusFilter,
    unassignedOnly,
  ]);

  const loadDetail = useCallback(async () => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    setDetailLoading(true);
    setError("");
    try {
      const result = await responseJson<TicketDetail>(
        await fetch(`/api/admin/support/${encodeURIComponent(selectedId)}`, { cache: "no-store" }),
      );
      setDetail(result);
      setStatusDraft(result.ticket.status);
      setPriorityDraft(result.ticket.priority);
      setCategoryDraft(result.ticket.category);
      setAssigneeDraft(result.ticket.assigned_admin_user_id ?? "");
      const due = result.ticket.resolution_due_at ? new Date(result.ticket.resolution_due_at) : null;
      setDueDraft(due && !Number.isNaN(due.valueOf()) ? formatDateTimeInput(due.toISOString()) : "");
      setTagsDraft(result.ticket.tags.join(", "));
      setResolutionSummary(result.ticket.resolution_summary ?? "");
      setReason("");
      setReply("");
      setInternalNote("");
    } catch (caught) {
      setDetail(null);
      setError(caught instanceof Error ? caught.message : "Unable to load ticket details.");
    } finally {
      setDetailLoading(false);
    }
  }, [selectedId]);

  useEffect(() => { void loadTickets(); }, [loadTickets]);
  useEffect(() => { void loadDetail(); }, [loadDetail]);

  useEffect(() => {
    let active = true;
    void Promise.all([
      fetch("/api/admin/casework/assignees", { cache: "no-store" }).then(responseJson<{ assignees: Assignee[] }>),
      fetch("/api/admin/support/templates", { cache: "no-store" }).then(responseJson<{ templates: Template[] }>),
      fetch("/api/admin/support/sla", { cache: "no-store" }).then(responseJson<{ policies: SlaPolicy[] }>),
    ]).then(([staff, responses, sla]) => {
      if (!active) return;
      setAssignees(staff.assignees);
      setTemplates(responses.templates);
      setSlaDraft(sla.policies);
    }).catch((caught: unknown) => {
      if (active) setError(caught instanceof Error ? caught.message : "Some support settings could not be loaded.");
    });
    return () => { active = false; };
  }, []);

  function setFilter(setter: (value: string) => void, value: string) {
    setter(value);
    setPage(1);
  }

  async function saveTicket() {
    if (!detail || saving) return;
    const current = detail.ticket;
    const currentDueDraft = current.resolution_due_at
      ? formatDateTimeInput(current.resolution_due_at)
      : "";
    const statusChanged = statusDraft !== current.status;
    const priorityChanged = priorityDraft !== current.priority;
    const categoryChanged = categoryDraft !== current.category;
    const assignmentChanged = canAssign && assigneeDraft !== (current.assigned_admin_user_id ?? "");
    const tagsChanged = tagsDraft !== current.tags.join(", ");
    const resolutionChanged = resolutionSummary !== (current.resolution_summary ?? "");
    const dueChanged = dueDraft !== currentDueDraft;
    const changed = statusChanged || priorityChanged || categoryChanged || assignmentChanged ||
      tagsChanged || resolutionChanged || dueChanged;
    if (changed && reason.trim().length < 5) {
      setError("Enter a reason of at least five characters for ticket changes.");
      return;
    }
    if (["resolved", "closed"].includes(statusDraft) && statusDraft !== current.status &&
        !window.confirm(`Confirm marking this ticket ${statusDraft}?`)) return;
    const tags = tagsDraft.split(",").map((tag) => tag.trim().toLowerCase()).filter(Boolean);
    const relatedRecords = relatedId.trim()
      ? [{ type: relatedType, id: relatedId.trim() }]
      : undefined;
    const duplicate = duplicateTarget.trim() || undefined;
    if (duplicate && !window.confirm(`Close this ticket as a duplicate of #${duplicate}?`)) return;

    setSaving(true);
    setError("");
    setNotice("");
    const payload: Record<string, unknown> = {};
    if (statusChanged) payload.status = statusDraft;
    if (priorityChanged) payload.priority = priorityDraft;
    if (categoryChanged) payload.category = categoryDraft;
    if (assignmentChanged) payload.assignedAdminUserId = assigneeDraft || null;
    if (dueChanged) payload.dueAt = dueDraft ? new Date(dueDraft).toISOString() : null;
    if (tagsChanged) payload.tags = tags;
    if (resolutionChanged) payload.resolutionSummary = resolutionSummary;
    if (changed || relatedRecords || duplicate) payload.reason = reason.trim();
    if (reply.trim()) payload.reply = reply.trim();
    if (internalNote.trim()) payload.internalNote = internalNote.trim();
    if (relatedRecords) payload.relatedRecords = relatedRecords;
    if (duplicate) payload.duplicateOfTicketId = duplicate;

    try {
      const result = await responseJson<{ businessNotified: boolean; customerNotified: boolean }>(
        await fetch(`/api/admin/support/${encodeURIComponent(current.id)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }),
      );
      setNotice(result.businessNotified
        ? "Ticket updated. The business received an in-dashboard notification; no customer notification was sent."
        : "Ticket update saved. No email, WhatsApp or SMS notification was sent.");
      setReply("");
      setInternalNote("");
      setRelatedId("");
      setDuplicateTarget("");
      setReason("");
      await Promise.all([loadTickets(), loadDetail()]);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to update this ticket.");
    } finally {
      setSaving(false);
    }
  }

  async function escalateTicket() {
    if (!detail || !canEscalate) return;
    if (reason.trim().length < 5) {
      setError("Enter a reason of at least five characters to escalate this ticket.");
      return;
    }
    if (!window.confirm("Escalate this ticket and mark its priority urgent?")) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      await responseJson(await fetch(`/api/admin/support/${encodeURIComponent(detail.ticket.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ escalate: true, reason: reason.trim() }),
      }));
      setNotice("Ticket escalated and marked urgent.");
      setReason("");
      await Promise.all([loadTickets(), loadDetail()]);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to escalate this ticket.");
    } finally {
      setSaving(false);
    }
  }

  async function saveTemplate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const result = await responseJson<{ template: Template }>(await fetch("/api/admin/support/templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: templateDraft.title,
          body: templateDraft.body,
          category: templateDraft.category || null,
        }),
      }));
      setTemplates((current) => [result.template, ...current]);
      setTemplateDraft({ title: "", body: "", category: "" });
      setNotice("Saved response template created.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to save the response template.");
    } finally {
      setSaving(false);
    }
  }

  async function deleteTemplate(id: string) {
    if (!window.confirm("Delete this saved response template?")) return;
    setSaving(true);
    setError("");
    try {
      await responseJson(await fetch(`/api/admin/support/templates?id=${encodeURIComponent(id)}`, { method: "DELETE" }));
      setTemplates((current) => current.filter((template) => template.id !== id));
      setNotice("Saved response template deleted.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to delete the response template.");
    } finally {
      setSaving(false);
    }
  }

  async function saveSla(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");
    try {
      await responseJson(await fetch("/api/admin/support/sla", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          policies: slaDraft.map((policy) => ({
            priority: policy.priority,
            firstResponseMinutes: Number(policy.first_response_minutes),
            resolutionMinutes: Number(policy.resolution_minutes),
          })),
        }),
      }));
      setNotice("Support response and resolution deadlines updated. Existing ticket deadlines are unchanged.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to update support deadlines.");
    } finally {
      setSaving(false);
    }
  }

  const total = Number(analytics?.totals.total ?? 0);
  const unresolved = Number(analytics?.totals.unresolved ?? 0);
  const csat = analytics?.satisfaction.average_rating;
  const overdue = Number(analytics?.totals.overdue ?? 0);
  const showError = Boolean(error);

  return (
    <section className="business-module support-module">
      <header className="business-page-heading">
        <div>
          <p className="eyebrow">Operations</p>
          <h1>Platform support</h1>
          <p>One inbox for consumer enquiries and business support, backed by shared ticket conversations and audit history.</p>
        </div>
      </header>

      <nav className="casework-tabs" aria-label="Support sections">
        {([
          ["inbox", "Inbox"],
          ...(canReadAnalytics ? [["analytics", "Analytics"] as const] : []),
          ["settings", "SLA & templates"],
        ] as const).map(([key, label]) => (
          <button key={key} type="button" className={tab === key ? "active" : ""}
            aria-current={tab === key ? "page" : undefined}
            onClick={() => { setTab(key); setError(""); setNotice(""); }}>
            {label}
          </button>
        ))}
      </nav>

      <div className="casework-notice">
        Consumer enquiries are not linked to persistent customer accounts. Attachments are disabled until secure storage and scanning are configured. Customer email, WhatsApp and SMS notifications are not sent.
      </div>

      {canReadAnalytics && analytics && (
        <div className="support-metric-grid" aria-label="Support metrics">
          <article><span>Total tickets</span><strong>{total}</strong></article>
          <article><span>Unresolved</span><strong>{unresolved}</strong></article>
          <article><span>Overdue</span><strong>{overdue}</strong></article>
          <article><span>Average first response</span><strong>{formatMinutes(analytics.totals.average_first_response_minutes)}</strong></article>
          <article><span>Average resolution</span><strong>{formatMinutes(analytics.totals.average_resolution_minutes)}</strong></article>
          {canReadFeedback && <article><span>Customer satisfaction</span><strong>{csat === null || csat === undefined ? "No feedback" : `${Number(csat).toFixed(2)} / 5`}</strong></article>}
        </div>
      )}

      {showError && <div className="business-state error-state" role="alert">{error}</div>}
      {notice && <div className="casework-success" role="status">{notice}</div>}

      {tab === "inbox" && (
        <>
          <div className="business-filters support-filters">
            <label className="business-search">
              <span>Search tickets</span>
              <input value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }}
                placeholder="Subject, message, business or ticket ID" />
            </label>
            <label><span>Status</span>
              <select value={statusFilter} onChange={(event) => setFilter(setStatusFilter, event.target.value)}>
                <option value="">All statuses</option>
                {SUPPORT_STATUSES.map((value) => <option key={value} value={value}>{pretty(value)}</option>)}
              </select>
            </label>
            <label><span>Category</span>
              <select value={categoryFilter} onChange={(event) => setFilter(setCategoryFilter, event.target.value)}>
                <option value="">All categories</option>
                {SUPPORT_CATEGORIES.map((value) => <option key={value} value={value}>{SUPPORT_CATEGORY_LABELS[value]}</option>)}
              </select>
            </label>
            <label><span>Priority</span>
              <select value={priorityFilter} onChange={(event) => setFilter(setPriorityFilter, event.target.value)}>
                <option value="">All priorities</option>
                {SUPPORT_PRIORITIES.map((value) => <option key={value} value={value}>{value}</option>)}
              </select>
            </label>
            <label><span>Source</span>
              <select value={sourceFilter} onChange={(event) => setFilter(setSourceFilter, event.target.value)}>
                <option value="">All sources</option>
                <option value="consumer_enquiry">Consumer enquiry</option>
                <option value="business_support">Business support</option>
              </select>
            </label>
            <label><span>Sort by</span>
              <select value={sortBy} onChange={(event) => setFilter(setSortBy, event.target.value)}>
                <option value="created_at">Created</option>
                <option value="updated_at">Recently updated</option>
                <option value="due_at">Resolution deadline</option>
                <option value="priority">Priority</option>
              </select>
            </label>
            <label><span>Direction</span>
              <select value={sortDirection} onChange={(event) => setFilter(setSortDirection, event.target.value)}>
                <option value="desc">Newest first</option>
                <option value="asc">Oldest first</option>
              </select>
            </label>
            <label className="support-check-filter">
              <input type="checkbox" checked={unassignedOnly} onChange={(event) => { setUnassignedOnly(event.target.checked); setPage(1); }} />
              Unassigned
            </label>
            <label className="support-check-filter">
              <input type="checkbox" checked={overdueOnly} onChange={(event) => { setOverdueOnly(event.target.checked); setPage(1); }} />
              Overdue
            </label>
          </div>
          <div className="casework-layout support-layout">
            <div className="business-table-wrap">
              {loading ? <p className="business-loading" role="status">Loading support tickets…</p> :
                tickets.length === 0 ? <div className="business-empty">No support tickets match these filters.</div> : (
                  <table className="business-table">
                    <thead><tr><th>Ticket</th><th>Requester / business</th><th>Priority</th><th>Status</th><th>Assigned</th><th>Deadline</th></tr></thead>
                    <tbody>
                      {tickets.map((ticket) => (
                        <tr key={ticket.id} className={selectedId === ticket.id ? "casework-selected" : ""}>
                          <td>
                            <button type="button" className="casework-row-link" onClick={() => setSelectedId(ticket.id)}>
                              VER-{ticket.id} · {ticket.subject}
                            </button>
                            <small>{ticket.source_type === "business_support" ? "Business" : "Consumer"} · {formatDate(ticket.created_at)}</small>
                          </td>
                          <td><strong>{ticket.business_name || ticket.requester_name}</strong>
                            <small>{SUPPORT_CATEGORY_LABELS[ticket.category]}{ticket.overdue ? " · Overdue" : ""}</small>
                          </td>
                          <td><TicketStatus value={ticket.priority} /></td>
                          <td><TicketStatus value={ticket.status} /></td>
                          <td><small>{ticket.assigned_admin_user_id || "Unassigned"}</small></td>
                          <td><small>{formatDate(ticket.resolution_due_at)}</small></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              {!loading && pageCount > 1 && (
                <div className="business-pagination">
                  <span>Page {page} of {pageCount}</span>
                  <div>
                    <button className="button-secondary" type="button" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>Previous</button>
                    <button className="button-secondary" type="button" disabled={page >= pageCount} onClick={() => setPage((value) => value + 1)}>Next</button>
                  </div>
                </div>
              )}
            </div>

            {selectedId && (
              <aside className="business-panel casework-detail support-detail" aria-label="Selected support ticket">
                {detailLoading ? <p className="business-loading" role="status">Loading ticket details…</p> : detail ? (
                  <>
                    <div className="casework-detail-heading">
                      <div><p className="eyebrow">Ticket VER-{detail.ticket.id}</p><h2>{detail.ticket.subject}</h2></div>
                      <TicketStatus value={detail.ticket.status} />
                    </div>
                    <dl className="business-definition-list">
                      <div><dt>Source</dt><dd>{detail.ticket.source_type === "business_support" ? "Business support" : "Consumer enquiry"}</dd></div>
                      <div><dt>Requester</dt><dd>{detail.ticket.business_name || detail.ticket.requester_name}</dd></div>
                      {canReadPii && <div><dt>Contact email</dt><dd>{detail.ticket.requester_email || "Not provided"}</dd></div>}
                      {detail.account.type === "business" && <>
                        <div><dt>Workspace</dt><dd>{detail.account.name || detail.ticket.workspace_id}</dd></div>
                        {canReadPii && <div><dt>Business account ID</dt><dd>{detail.account.ownerUserId || "Not available"}</dd></div>}
                      </>}
                      <div><dt>Category</dt><dd>{SUPPORT_CATEGORY_LABELS[detail.ticket.category]}</dd></div>
                      <div><dt>Created</dt><dd>{formatDate(detail.ticket.created_at)}</dd></div>
                      <div><dt>First response deadline</dt><dd>{formatDate(detail.ticket.first_response_due_at)}</dd></div>
                      <div><dt>Resolution deadline</dt><dd>{formatDate(detail.ticket.resolution_due_at)}</dd></div>
                      {detail.ticket.escalated_at && <div><dt>Escalated</dt><dd>{formatDate(detail.ticket.escalated_at)}</dd></div>}
                      {detail.ticket.duplicate_of_ticket_id && <div><dt>Duplicate of</dt><dd>VER-{detail.ticket.duplicate_of_ticket_id}</dd></div>}
                    </dl>
                    {detail.account.notice && <p className="casework-notice">{detail.account.notice}</p>}

                    <section className="support-conversation" aria-label="Ticket conversation">
                      <h3>Conversation</h3>
                      {detail.messages.length ? detail.messages.map((message) => (
                        <article key={message.id} className={`support-message ${message.visibility === "internal" ? "support-message-internal" : ""}`}>
                          <div><strong>{message.sender_name}</strong><time>{formatDate(message.created_at)}</time></div>
                          {message.visibility === "internal" && <span className="support-internal-label">Internal note · hidden from requester</span>}
                          <p>{message.body}</p>
                        </article>
                      )) : <p className="business-empty">No conversation messages are recorded.</p>}
                    </section>

                    {(detail.relatedRecords.length > 0 || canManage) && (
                      <section className="support-related-records">
                        <h3>Related records</h3>
                        {detail.relatedRecords.length ? detail.relatedRecords.map((record) => (
                          <p key={`${record.resource_type}:${record.resource_id}`}>
                            {pretty(record.resource_type)} · {record.resource_id}
                          </p>
                        )) : <p className="business-empty">No records have been linked.</p>}
                      </section>
                    )}

                    {(detail.ticket.satisfaction_rating !== null || detail.ticket.satisfaction_comment) && canReadFeedback && (
                      <section className="support-related-records">
                        <h3>Customer feedback</h3>
                        <p>{detail.ticket.satisfaction_rating ?? "No rating"} / 5 · {formatDate(detail.ticket.satisfaction_received_at)}</p>
                        {detail.ticket.satisfaction_comment && <p>{detail.ticket.satisfaction_comment}</p>}
                      </section>
                    )}

                    {canManage && (
                      <form className="casework-form support-edit-form" onSubmit={(event) => { event.preventDefault(); void saveTicket(); }}>
                        <h3>Ticket management</h3>
                        <label><span>Status</span>
                          <select value={statusDraft} onChange={(event) => setStatusDraft(event.target.value as SupportStatus)}>
                            {SUPPORT_STATUSES.map((value) => <option key={value} value={value}>{pretty(value)}</option>)}
                          </select>
                        </label>
                        <label><span>Priority</span>
                          <select value={priorityDraft} onChange={(event) => setPriorityDraft(event.target.value as SupportPriority)}>
                            {SUPPORT_PRIORITIES.map((value) => <option key={value} value={value}>{value}</option>)}
                          </select>
                        </label>
                        <label><span>Category</span>
                          <select value={categoryDraft} onChange={(event) => setCategoryDraft(event.target.value as SupportCategory)}>
                            {SUPPORT_CATEGORIES.map((value) => <option key={value} value={value}>{SUPPORT_CATEGORY_LABELS[value]}</option>)}
                          </select>
                        </label>
                        {canAssign && <label><span>Assigned support staff</span>
                          <select value={assigneeDraft} onChange={(event) => setAssigneeDraft(event.target.value)}>
                            <option value="">Unassigned</option>
                            {assignees.map((staff) => <option key={staff.user_id} value={staff.user_id}>{staff.user_id} · {pretty(staff.role)}</option>)}
                          </select>
                        </label>}
                        {canAssign && <button className="button-secondary" type="button" onClick={() => setAssigneeDraft(currentAdminUserId)}>
                          Assign to me
                        </button>}
                        <label><span>Resolution deadline</span>
                          <input type="datetime-local" value={dueDraft} onChange={(event) => setDueDraft(event.target.value)} />
                        </label>
                        <label><span>Tags (comma separated)</span>
                          <input value={tagsDraft} onChange={(event) => setTagsDraft(event.target.value)} placeholder="urgent-follow-up, privacy" />
                        </label>
                        <label><span>Resolution summary</span>
                          <textarea value={resolutionSummary} onChange={(event) => setResolutionSummary(event.target.value)} rows={2} maxLength={5000} />
                        </label>
                        <label><span>Reason for ticket changes</span>
                          <textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={2} maxLength={2000} />
                        </label>
                        {canReply && <>
                          <label><span>Public reply</span>
                            {templates.length > 0 && <select aria-label="Insert a saved response" value="" onChange={(event) => {
                              const template = templates.find((item) => item.id === event.target.value);
                              if (template) setReply(template.body);
                            }}>
                              <option value="">Insert saved response…</option>
                              {templates.filter((template) => !template.category || template.category === detail.ticket.category)
                                .map((template) => <option key={template.id} value={template.id}>{template.title}</option>)}
                            </select>}
                            <textarea value={reply} onChange={(event) => setReply(event.target.value)} rows={4} maxLength={5000} placeholder="Reply to the requester" />
                          </label>
                        </>}
                        {canAddNotes && <label><span>Internal note · hidden from requester</span>
                          <textarea value={internalNote} onChange={(event) => setInternalNote(event.target.value)} rows={3} maxLength={5000} />
                        </label>}
                        <details>
                          <summary>Link a business record</summary>
                          <label><span>Record type</span>
                            <select value={relatedType} onChange={(event) => setRelatedType(event.target.value)}>
                              <option value="review">Review</option>
                              <option value="subscription">Subscription</option>
                              <option value="verification">Verification request</option>
                              <option value="dispute">Dispute</option>
                            </select>
                          </label>
                          <label><span>Record ID</span>
                            <input value={relatedId} onChange={(event) => setRelatedId(event.target.value)} inputMode="numeric" />
                          </label>
                        </details>
                        <label><span>Duplicate of ticket ID (optional)</span>
                          <input value={duplicateTarget} onChange={(event) => setDuplicateTarget(event.target.value)} inputMode="numeric" />
                        </label>
                        {canEscalate && <button className="button-secondary" type="button" disabled={saving} onClick={() => void escalateTicket()}>
                          Escalate as urgent
                        </button>}
                        <button className="button-primary" type="submit" disabled={saving}>
                          {saving ? "Saving…" : "Save ticket"}
                        </button>
                        <p className="support-private-note">Internal notes are not returned by the business portal. Attachments remain disabled.</p>
                      </form>
                    )}

                    <section className="casework-timeline">
                      <h3>Activity timeline</h3>
                      {detail.timeline.length ? <ol>{detail.timeline.map((event, index) => (
                        <li key={`${event.event_type}:${event.created_at}:${index}`}>
                          <div><strong>{pretty(event.event_type)}</strong><time>{formatDate(event.created_at)}</time></div>
                          <small>{event.actor_type}{event.actor_user_id ? ` · ${event.actor_user_id}` : ""}</small>
                          {event.reason && <p>{event.reason}</p>}
                        </li>
                      ))}</ol> : <p className="business-empty">No ticket activity recorded.</p>}
                    </section>
                  </>
                ) : <p className="business-empty">Select a ticket to view its conversation and history.</p>}
              </aside>
            )}
          </div>
          {!loading && pageCount > 1 && !selectedId && (
            <div className="business-pagination">
              <span>Page {page} of {pageCount}</span>
              <div>
                <button className="button-secondary" type="button" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>Previous</button>
                <button className="button-secondary" type="button" disabled={page >= pageCount} onClick={() => setPage((value) => value + 1)}>Next</button>
              </div>
            </div>
          )}
        </>
      )}

      {tab === "analytics" && analytics && (
        <div className="support-analytics-grid">
          <section className="business-panel">
            <h2>Tickets by category</h2>
            {analytics.byCategory.length ? analytics.byCategory.map((row) => (
              <p key={row.category}>{SUPPORT_CATEGORY_LABELS[row.category]} <strong>{row.total}</strong></p>
            )) : <p className="business-empty">No support records yet.</p>}
          </section>
          <section className="business-panel">
            <h2>Tickets by priority</h2>
            {analytics.byPriority.length ? analytics.byPriority.map((row) => (
              <p key={row.priority}>{row.priority} <strong>{row.total}</strong></p>
            )) : <p className="business-empty">No support records yet.</p>}
          </section>
          <section className="business-panel">
            <h2>Staff workload</h2>
            {analytics.staffWorkload.length ? analytics.staffWorkload.map((row) => (
              <p key={row.assigned_admin_user_id}>{row.assigned_admin_user_id} · {row.unresolved} unresolved <strong>{row.total} total</strong></p>
            )) : <p className="business-empty">No assigned tickets yet.</p>}
          </section>
          {canReadFeedback && <section className="business-panel">
            <h2>Customer satisfaction</h2>
            <p>{analytics.satisfaction.responses} verified feedback responses</p>
            <p>Positive (4–5): {analytics.satisfaction.positive} · Negative (1–2): {analytics.satisfaction.negative}</p>
            <strong>{csat === null || csat === undefined ? "No feedback received" : `${Number(csat).toFixed(2)} / 5 average`}</strong>
          </section>}
          <section className="business-panel support-trend-panel">
            <h2>Historical ticket trend</h2>
            <div className="support-trend-table">
              {analytics.monthlyTrend.length ? analytics.monthlyTrend.map((row) => (
                <p key={row.month}>{row.month} · {row.created} created · {row.resolved} resolved</p>
              )) : <p className="business-empty">No historical ticket records yet.</p>}
            </div>
          </section>
        </div>
      )}

      {tab === "settings" && (
        <div className="support-settings-grid">
          <section className="business-panel">
            <h2>Response and resolution deadlines</h2>
            <p>These policies apply to newly created tickets. Existing ticket deadlines remain unchanged unless an administrator edits them.</p>
            <form className="casework-form" onSubmit={(event) => { void saveSla(event); }}>
              {slaDraft.map((policy, index) => (
                <div className="support-sla-row" key={policy.priority}>
                  <strong>{policy.priority}</strong>
                  <label><span>First response (minutes)</span>
                    <input type="number" min={1} max={100800} value={policy.first_response_minutes}
                      disabled={!canManageSla}
                      onChange={(event) => setSlaDraft((current) => current.map((item, row) =>
                        row === index ? { ...item, first_response_minutes: Number(event.target.value) } : item))}
                    />
                  </label>
                  <label><span>Resolution (minutes)</span>
                    <input type="number" min={1} max={201600} value={policy.resolution_minutes}
                      disabled={!canManageSla}
                      onChange={(event) => setSlaDraft((current) => current.map((item, row) =>
                        row === index ? { ...item, resolution_minutes: Number(event.target.value) } : item))}
                    />
                  </label>
                </div>
              ))}
              {canManageSla && <button className="button-primary" type="submit" disabled={saving}>
                {saving ? "Saving…" : "Save deadline policies"}
              </button>}
            </form>
          </section>
          <section className="business-panel">
            <h2>Saved response templates</h2>
            <div className="support-template-list">
              {templates.length ? templates.map((template) => (
                <article key={template.id}>
                  <strong>{template.title}</strong>
                  <p>{template.body}</p>
                  {canManageTemplates && <button className="button-secondary" type="button" disabled={saving} onClick={() => void deleteTemplate(template.id)}>Delete</button>}
                </article>
              )) : <p className="business-empty">No saved responses yet.</p>}
            </div>
            {canManageTemplates && <form className="casework-form" onSubmit={(event) => { void saveTemplate(event); }}>
              <h3>Create response template</h3>
              <label><span>Title</span>
                <input value={templateDraft.title} onChange={(event) => setTemplateDraft((current) => ({ ...current, title: event.target.value }))} maxLength={120} required />
              </label>
              <label><span>Category</span>
                <select value={templateDraft.category} onChange={(event) => setTemplateDraft((current) => ({ ...current, category: event.target.value }))}>
                  <option value="">All categories</option>
                  {SUPPORT_CATEGORIES.map((category) => <option key={category} value={category}>{SUPPORT_CATEGORY_LABELS[category]}</option>)}
                </select>
              </label>
              <label><span>Response body</span>
                <textarea value={templateDraft.body} onChange={(event) => setTemplateDraft((current) => ({ ...current, body: event.target.value }))} rows={4} maxLength={5000} required />
              </label>
              <button className="button-primary" type="submit" disabled={saving}>Save template</button>
            </form>}
          </section>
        </div>
      )}

      {canReadAnalytics && !analytics && !loading && !error && <div className="business-empty">Support metrics are unavailable until support records are loaded.</div>}
      {pageCount > 1 && tab === "inbox" && selectedId && (
        <div className="business-pagination">
          <span>Page {page} of {pageCount}</span>
          <div>
            <button className="button-secondary" type="button" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>Previous</button>
            <button className="button-secondary" type="button" disabled={page >= pageCount} onClick={() => setPage((value) => value + 1)}>Next</button>
          </div>
        </div>
      )}
      {!currentAdminUserId && <p className="support-private-note">Administrator identity is unavailable.</p>}
    </section>
  );
}
