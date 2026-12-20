"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";

type Tab = "disputes" | "appeals" | "issues";
type QueueItem = Record<string, unknown> & {
  id?: string;
  type?: string;
  case_type?: string;
  status?: string;
  case_status?: string;
  priority?: string;
  assigned_admin_user_id?: string | null;
};
type TimelineEntry = {
  event_type: string;
  actor_user_id: string | null;
  reason: string;
  created_at: string;
  source?: string;
};

interface Props {
  currentAdminUserId: string;
  canReadDisputes: boolean;
  canManageDisputes: boolean;
  canReadAppeals: boolean;
  canReviewModerationAppeals: boolean;
  canReviewVerificationAppeals: boolean;
  canReviewAccountAppeals: boolean;
  canReadCustomerIssues: boolean;
  canManageCustomerIssues: boolean;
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

function text(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

function Status({ value }: { value: unknown }) {
  const current = text(value) || "unknown";
  return <span className={`business-status status-${current.replaceAll("_", "-")}`}>{current.replaceAll("_", " ")}</span>;
}

function formatDate(value: unknown): string {
  if (typeof value !== "string" || !value) return "Not set";
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? "Not set" : date.toLocaleString();
}

export function DisputeManagement({
  currentAdminUserId,
  canReadDisputes,
  canManageDisputes,
  canReadAppeals,
  canReviewModerationAppeals,
  canReviewVerificationAppeals,
  canReviewAccountAppeals,
  canReadCustomerIssues,
  canManageCustomerIssues,
}: Props) {
  const availableTabs = useMemo(() => [
    ...(canReadDisputes ? [{ key: "disputes" as const, label: "Disputes" }] : []),
    ...(canReadAppeals ? [{ key: "appeals" as const, label: "Appeals" }] : []),
    ...(canReadCustomerIssues ? [{ key: "issues" as const, label: "Customer issues" }] : []),
  ], [canReadAppeals, canReadCustomerIssues, canReadDisputes]);
  const [tab, setTab] = useState<Tab>(availableTabs[0]?.key ?? "disputes");
  const [rows, setRows] = useState<QueueItem[]>([]);
  const [assignees, setAssignees] = useState<{ user_id: string; role: string }[]>([]);
  const [selected, setSelected] = useState<QueueItem | null>(null);
  const [timeline, setTimeline] = useState<TimelineEntry[]>([]);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [priorityFilter, setPriorityFilter] = useState("");
  const [page, setPage] = useState(1);
  const [pageCount, setPageCount] = useState(1);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [statusDraft, setStatusDraft] = useState("");
  const [priorityDraft, setPriorityDraft] = useState("normal");
  const [assigneeDraft, setAssigneeDraft] = useState("");
  const [dueDraft, setDueDraft] = useState("");
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");

  useEffect(() => {
    if (!availableTabs.some((item) => item.key === tab) && availableTabs[0]) {
      setTab(availableTabs[0].key);
    }
  }, [availableTabs, tab]);

  const loadAssignees = useCallback(async () => {
    try {
      const result = await responseJson<{ assignees: { user_id: string; role: string }[] }>(
        await fetch("/api/admin/casework/assignees", { cache: "no-store" }),
      );
      setAssignees(result.assignees);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to load administrator assignments.");
    }
  }, []);

  const loadRows = useCallback(async () => {
    setLoading(true);
    setError("");
    const params = new URLSearchParams({ page: String(page), pageSize: "25" });
    if (query.trim()) params.set("q", query.trim());
    if (statusFilter) params.set("status", statusFilter);
    if (priorityFilter) params.set("priority", priorityFilter);
    const url = tab === "disputes"
      ? `/api/admin/disputes?${params}`
      : tab === "appeals"
        ? "/api/admin/appeals"
        : `/api/admin/customer-issues?${params}`;
    try {
      const result = await responseJson<Record<string, unknown>>(await fetch(url, { cache: "no-store" }));
      const items = (tab === "disputes" ? result.disputes : tab === "appeals" ? result.appeals : result.issues);
      const list = Array.isArray(items) ? items as QueueItem[] : [];
      const visible = tab === "appeals"
        ? list.filter((item) =>
            (!statusFilter || text(item.status) === statusFilter) &&
            (!priorityFilter || text(item.priority) === priorityFilter) &&
            (!query.trim() || JSON.stringify(item).toLowerCase().includes(query.trim().toLowerCase())),
          )
        : list;
      const count = tab === "appeals" ? Math.max(1, Math.ceil(visible.length / 25))
        : typeof result.pagination === "object" && result.pagination !== null && "pageCount" in result.pagination
          ? Number((result.pagination as { pageCount: number }).pageCount) : 1;
      setRows(tab === "appeals" ? visible.slice((page - 1) * 25, page * 25) : visible);
      setPageCount(count);
      if (selected) {
        const selectedId = text(selected.id ?? selected.issue_id);
        const selectedType = text(selected.type ?? selected.case_type);
        const fresh = list.find((item) =>
          text(item.id ?? item.issue_id) === selectedId &&
          text(item.type ?? item.case_type) === selectedType,
        );
        if (fresh) setSelected(fresh);
      }
    } catch (caught) {
      setRows([]);
      setError(caught instanceof Error ? caught.message : "Unable to load case records.");
    } finally {
      setLoading(false);
    }
  }, [page, priorityFilter, query, selected, statusFilter, tab]);

  useEffect(() => { void loadAssignees(); }, [loadAssignees]);
  useEffect(() => { void loadRows(); }, [loadRows]);

  const selectedKind = selected ? text(selected.type ?? selected.case_type) : "";
  const selectedId = selected ? text(selected.id ?? selected.issue_id) : "";
  const appealFinal = selected && tab === "appeals" &&
    (["approved", "rejected"].includes(text(selected.status)) ||
      (text(selected.status) === "escalated" && Boolean(selected.reviewed_at)));
  const canEditSelected = selected && (
    (tab === "disputes" && ["business_dispute", "customer_report"].includes(selectedKind) && canManageDisputes) ||
    (tab === "appeals" && !appealFinal && (
      (selectedKind === "review_dispute" && canReviewModerationAppeals) ||
      (selectedKind === "business_verification" && canReviewVerificationAppeals) ||
      (selectedKind === "business_account" && canReviewAccountAppeals)
    )) ||
    (tab === "issues" && canManageCustomerIssues)
  );
  const appealCanDecide = Boolean(
    selected && tab === "appeals" &&
    text(selected.assigned_admin_user_id) === currentAdminUserId &&
    assigneeDraft === currentAdminUserId &&
    text(selected.original_decision_by) &&
    text(selected.original_decision_by) !== currentAdminUserId,
  );

  useEffect(() => {
    if (!selected) {
      setTimeline([]);
      return;
    }
    setStatusDraft(text(selected.case_status ?? selected.status ?? selected.admin_status));
    setPriorityDraft(text(selected.priority ?? selected.admin_priority) || "normal");
    setAssigneeDraft(text(selected.assigned_admin_user_id ?? selected.admin_assigned_user_id));
    const due = text(selected.due_at ?? selected.admin_due_at);
    const dueDate = due ? new Date(due) : null;
    setDueDraft(dueDate && !Number.isNaN(dueDate.valueOf()) ? dueDate.toISOString().slice(0, 10) : "");
    setReason("");
    setNote("");
    setTimeline([]);
    const selectedType = text(selected.type ?? selected.case_type);
    const selectedRecordId = text(selected.id ?? selected.issue_id);
    const detailUrl = tab === "disputes" && selectedType === "business_dispute"
      ? `/api/admin/disputes/${selectedRecordId}`
      : tab === "appeals"
        ? `/api/admin/appeals/${selectedType}/${selectedRecordId}`
        : tab === "issues"
          ? `/api/admin/customer-issues/${selectedRecordId}`
          : null;
    if (!detailUrl) {
      setDetailLoading(false);
      return;
    }
    let active = true;
    setDetailLoading(true);
    void fetch(detailUrl, { cache: "no-store" })
      .then(responseJson<{ timeline?: TimelineEntry[] }>)
      .then((result) => { if (active) setTimeline(result.timeline ?? []); })
      .catch((caught: unknown) => {
        if (active) setError(caught instanceof Error ? caught.message : "Unable to load case history.");
      })
      .finally(() => { if (active) setDetailLoading(false); });
    return () => { active = false; };
  }, [selected, tab]);

  async function saveCase() {
    if (!selected || !canEditSelected) return;
    setSaving(true);
    setError("");
    setNotice("");
    const hasFields = statusDraft !== text(selected.case_status ?? selected.status ?? selected.admin_status) ||
      priorityDraft !== text(selected.priority ?? selected.admin_priority) ||
      assigneeDraft !== text(selected.assigned_admin_user_id ?? selected.admin_assigned_user_id) ||
      dueDraft !== (text(selected.due_at ?? selected.admin_due_at).slice(0, 10));
    if (hasFields && reason.trim().length < 5) {
      setSaving(false);
      setError("Enter a reason of at least five characters for case changes.");
      return;
    }
    try {
      if (tab === "disputes") {
        const payload: Record<string, unknown> = {
          type: selectedKind,
          id: selectedId,
          reason: reason.trim(),
          note: note.trim() || undefined,
        };
        if (hasFields) {
          Object.assign(payload, {
            priority: priorityDraft,
            assignedAdminUserId: assigneeDraft || null,
            dueAt: dueDraft ? new Date(`${dueDraft}T23:59:59.999Z`).toISOString() : null,
          });
          if (selectedKind !== "customer_report") payload.status = statusDraft;
        }
        await responseJson(await fetch("/api/admin/disputes", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }));
      } else if (tab === "appeals") {
        await responseJson(await fetch(`/api/admin/appeals/${selectedKind}/${selectedId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            status: hasFields ? statusDraft : undefined,
            priority: hasFields ? priorityDraft : undefined,
            assignedAdminUserId: hasFields ? (assigneeDraft || null) : undefined,
            dueAt: hasFields ? (dueDraft ? new Date(`${dueDraft}T23:59:59.999Z`).toISOString() : null) : undefined,
            reason: reason.trim(),
            note: note.trim() || undefined,
          }),
        }));
      } else {
        await responseJson(await fetch(`/api/admin/customer-issues/${selectedId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            status: hasFields ? statusDraft : undefined,
            priority: hasFields ? priorityDraft : undefined,
            assignedAdminUserId: hasFields ? (assigneeDraft || null) : undefined,
            dueAt: hasFields ? (dueDraft ? new Date(`${dueDraft}T23:59:59.999Z`).toISOString() : null) : undefined,
            reason: reason.trim(),
            note: note.trim() || undefined,
          }),
        }));
      }
      setNotice(note.trim() && !hasFields ? "Internal note saved." : "Case updated.");
      await loadRows();
      setNote("");
      setReason("");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to update this case.");
    } finally {
      setSaving(false);
    }
  }

  async function decideAppeal(status: "approved" | "rejected" | "escalated") {
    if (!selected || tab !== "appeals") return;
    if (reason.trim().length < 5) {
      setError("Enter a decision reason of at least five characters.");
      return;
    }
    const prompt = status === "approved" && selectedKind === "review_dispute"
      ? "Accept this appeal for independent reconsideration? This will reopen the existing moderation case; it will not change public visibility or ratings."
      : status === "approved" && selectedKind === "business_verification"
        ? "Accept this appeal and reopen the rejected request for fresh review? This will not grant a verification badge."
        : `Confirm ${status} for this appeal?`;
    if (!window.confirm(prompt)) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      await responseJson(await fetch(`/api/admin/appeals/${selectedKind}/${selectedId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, reason: reason.trim() }),
      }));
      setNotice("Appeal decision recorded. The affected business workspace was notified; no customer notification was sent.");
      await loadRows();
      setReason("");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to decide this appeal.");
    } finally {
      setSaving(false);
    }
  }

  const title = tab === "disputes" ? "Dispute management" : tab === "appeals" ? "Appeal management" : "Customer resolution oversight";
  const subheading = tab === "disputes"
    ? "Investigate business disputes and customer-submitted reports using the shared moderation record."
    : tab === "appeals"
      ? "Review appeals independently; accepted review appeals return to moderation without changing visibility."
      : "Track business and platform case state separately from business-reported and customer-confirmed resolution.";
  const selectedStatus = selected ? text(selected.case_status ?? selected.status ?? selected.admin_status) : "";

  return (
    <section className="business-module casework-module">
      <header className="business-page-heading">
        <div>
          <p className="eyebrow">Trust &amp; safety</p>
          <h1>{title}</h1>
          <p>{subheading}</p>
        </div>
      </header>
      <nav className="casework-tabs" aria-label="Case management sections">
        {availableTabs.map((item) => (
          <button key={item.key} type="button" className={tab === item.key ? "active" : ""}
            aria-current={tab === item.key ? "page" : undefined}
            onClick={() => { setTab(item.key); setPage(1); setSelected(null); setError(""); setNotice(""); }}>
            {item.label}
          </button>
        ))}
      </nav>
      {tab === "issues" && (
        <div className="casework-notice">
          Business resolution and customer confirmation are independent records. Admin actions never set customer confirmation.
        </div>
      )}
      {tab === "appeals" && (
        <div className="casework-notice">
          Evidence-dependent business verification approval remains disabled. Accepting a verification appeal only reopens the request for fresh review.
        </div>
      )}
      <div className="business-filters">
        <label className="business-search">
          <span>Search cases</span>
          <input value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }}
            placeholder="Business, case, review or reason" />
        </label>
        <label>
          <span>Status</span>
          <select value={statusFilter} onChange={(event) => { setStatusFilter(event.target.value); setPage(1); }}>
            <option value="">All statuses</option>
            {(tab === "issues"
              ? ["pending", "investigating", "awaiting_information", "resolved", "closed", "escalated"]
              : tab === "appeals"
                ? ["submitted", "under_review", "awaiting_information", "escalated", "approved", "rejected"]
                : ["pending", "investigating", "awaiting_information", "resolved", "closed", "escalated", "under_review", "completed"]
            ).map((value) => <option key={value} value={value}>{value.replaceAll("_", " ")}</option>)}
          </select>
        </label>
        <label>
          <span>Priority</span>
          <select value={priorityFilter} onChange={(event) => { setPriorityFilter(event.target.value); setPage(1); }}>
            <option value="">All priorities</option>
            {["low", "normal", "high", "urgent"].map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
      </div>
      {error && <div className="business-state error-state" role="alert">{error}</div>}
      {notice && <div className="casework-success" role="status">{notice}</div>}
      <div className="casework-layout">
        <div className="business-table-wrap">
          {loading ? <p className="business-loading" role="status">Loading cases…</p> : rows.length === 0 ? (
            <div className="business-empty">No matching records.</div>
          ) : (
            <table className="business-table">
              <thead><tr>
                <th scope="col">Case</th>
                <th scope="col">Business / summary</th>
                <th scope="col">Priority</th>
                <th scope="col">Status</th>
                <th scope="col">Assigned</th>
              </tr></thead>
              <tbody>
                {rows.map((item, index) => {
                  const id = text(item.id ?? item.issue_id);
                  const kind = text(item.case_type ?? item.type);
                  const caseStatus = text(item.case_status ?? item.status ?? item.admin_status);
                  const rowKey = `${kind}:${id}`;
                  const active = selected && text(selected.id ?? selected.issue_id) === id &&
                    text(selected.case_type ?? selected.type) === kind;
                  return (
                    <tr key={rowKey || index} className={active ? "casework-selected" : ""}>
                      <td>
                        <button className="casework-row-link" type="button" onClick={() => setSelected(item)}>
                          {kind.replaceAll("_", " ")} · {id}
                        </button>
                        <small>{formatDate(item.created_at)}</small>
                      </td>
                      <td>
                        <strong>{text(item.business_name) || "Business not linked"}</strong>
                        <small>{text(item.review_title ?? item.summary ?? item.reason) || "No summary"}</small>
                      </td>
                      <td><Status value={item.priority ?? item.admin_priority} /></td>
                      <td><Status value={caseStatus} /></td>
                      <td><small>{text(item.assigned_admin_user_id ?? item.admin_assigned_user_id) || "Unassigned"}</small></td>
                    </tr>
                  );
                })}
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
        {selected && (
          <aside className="business-panel casework-detail" aria-label="Selected case details">
            <div className="casework-detail-heading">
              <div>
                <p className="eyebrow">Case details</p>
                <h2>{text(selected.business_name) || "Business not linked"}</h2>
              </div>
              <Status value={selectedStatus} />
            </div>
            <dl className="business-definition-list">
              <div><dt>Case ID</dt><dd>{selectedId}</dd></div>
              <div><dt>Type</dt><dd>{selectedKind.replaceAll("_", " ")}</dd></div>
              <div><dt>Priority</dt><dd>{text(selected.priority ?? selected.admin_priority) || "normal"}</dd></div>
              <div><dt>Due</dt><dd>{formatDate(selected.due_at ?? selected.admin_due_at)}</dd></div>
              <div><dt>Source status</dt><dd>{text(selected.source_status ?? selected.business_status) || "Not recorded"}</dd></div>
              {tab === "issues" && <>
                <div><dt>Business resolved</dt><dd>{formatDate(selected.business_resolved_at)}</dd></div>
                <div><dt>Customer confirmed</dt><dd>{selected.customer_confirmed_at ? formatDate(selected.customer_confirmed_at) : "Not confirmed"}</dd></div>
              </>}
              <div><dt>Summary</dt><dd>{text(selected.description ?? selected.summary ?? selected.reason) || "No summary recorded."}</dd></div>
            </dl>
            {selectedKind === "customer_report" && tab === "disputes" && (
              <Link className="button-secondary casework-action-link" href="/admin/moderation">
                Open existing moderation queue
              </Link>
            )}
            {canEditSelected && (
              <form className="casework-form" onSubmit={(event) => { event.preventDefault(); void saveCase(); }}>
                {selectedKind !== "customer_report" && (
                  <label>
                    <span>Case status</span>
                    <select value={statusDraft} onChange={(event) => setStatusDraft(event.target.value)}>
                      {(tab === "appeals"
                        ? ["submitted", "under_review", "awaiting_information", "escalated"]
                        : ["pending", "investigating", "awaiting_information", "resolved", "closed", "escalated"]
                      ).map((value) => <option key={value} value={value}>{value.replaceAll("_", " ")}</option>)}
                    </select>
                  </label>
                )}
                <label>
                  <span>Priority</span>
                  <select value={priorityDraft} onChange={(event) => setPriorityDraft(event.target.value)}>
                    {["low", "normal", "high", "urgent"].map((value) => <option key={value} value={value}>{value}</option>)}
                  </select>
                </label>
                <label>
                  <span>Assigned independent reviewer / staff</span>
                  <select value={assigneeDraft} onChange={(event) => setAssigneeDraft(event.target.value)}>
                    <option value="">Unassigned</option>
                    {assignees.map((item) => (
                      <option key={item.user_id} value={item.user_id}>{item.user_id} · {item.role.replaceAll("_", " ")}</option>
                    ))}
                  </select>
                </label>
                {tab === "appeals" && (
                  <button className="button-secondary" type="button" onClick={() => setAssigneeDraft(currentAdminUserId)}>
                    Assign to me
                  </button>
                )}
                <label>
                  <span>Resolution deadline</span>
                  <input type="date" value={dueDraft} onChange={(event) => setDueDraft(event.target.value)} />
                </label>
                <label>
                  <span>Reason for case changes</span>
                  <textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={3} maxLength={2000} />
                </label>
                {selectedKind !== "customer_report" && (
                  <label>
                    <span>Internal note</span>
                    <textarea value={note} onChange={(event) => setNote(event.target.value)} rows={3} maxLength={5000} />
                  </label>
                )}
                <button className="button-primary" type="submit" disabled={saving}>
                  {saving ? "Saving…" : "Save case"}
                </button>
              </form>
            )}
            {tab === "appeals" && canEditSelected && (
              <div className="casework-decision-actions">
                {!appealCanDecide && <p className="casework-notice">
                  Assign this appeal to yourself as an independent reviewer, different from the original decision-maker, before deciding it.
                </p>}
                <button type="button" className="button-primary" disabled={saving || !appealCanDecide} onClick={() => void decideAppeal("approved")}>
                  {selectedKind === "review_dispute" ? "Accept & reopen review" : selectedKind === "business_verification" ? "Accept & reopen verification" : "Approve & restore account"}
                </button>
                <button type="button" className="button-secondary" disabled={saving || !appealCanDecide} onClick={() => void decideAppeal("rejected")}>Reject appeal</button>
                <button type="button" className="button-secondary" disabled={saving || !appealCanDecide} onClick={() => void decideAppeal("escalated")}>Escalate</button>
              </div>
            )}
            <section className="casework-timeline">
              <h3>Activity timeline</h3>
              {detailLoading ? <p className="business-loading">Loading history…</p> : timeline.length === 0 ? (
                <p className="business-empty">No recorded activity yet.</p>
              ) : (
                <ol>
                  {timeline.map((event, index) => (
                    <li key={`${event.source ?? "event"}:${event.created_at}:${index}`}>
                      <div><strong>{event.event_type.replaceAll("_", " ")}</strong><time>{formatDate(event.created_at)}</time></div>
                      <small>{event.actor_user_id || "System"}{event.source ? ` · ${event.source.replaceAll("_", " ")}` : ""}</small>
                      {event.reason && <p>{event.reason}</p>}
                    </li>
                  ))}
                </ol>
              )}
            </section>
          </aside>
        )}
      </div>
    </section>
  );
}
