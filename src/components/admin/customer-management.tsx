"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, Download, Search, ShieldAlert, Users } from "lucide-react";

interface Props {
  keyId?: string;
  canExport: boolean;
  canManageNotes: boolean;
  canManagePrivacy: boolean;
  canInvestigate: boolean;
}

interface PageResult {
  page: number;
  pageSize: number;
  total: number;
  pageCount: number;
}

interface Customer {
  id: string;
  name: string;
  email: string;
  phone: string;
  workspace: string;
  createdAt: string;
  lastActivity: string | null;
  reviewCount: number;
  purchaseCount: number;
  verifiedPurchaseCount: number;
  consentStatus: string;
  status: string;
}

interface Reviewer {
  displayName: string;
  reviewCount: number;
  verifiedReviewCount: number;
  lastActive: string;
  duplicateContentCount: number;
  recentReviewCount: number;
  openInvestigationCount: number;
  indicators: string[];
}

interface CustomerDetails {
  customer: Customer & {
    workspaceId: string;
    updatedAt: string;
    erasedAt: string | null;
    consent: Record<string, unknown>;
    source: string;
    recordStatus: string;
  };
  reviews: Record<string, unknown>[];
  livingUpdates: Record<string, unknown>[];
  purchases: Record<string, unknown>[];
  purchaseHistory: Record<string, unknown>[];
  issues: Record<string, unknown>[];
  issueEvents: Record<string, unknown>[];
  disputes: Record<string, unknown>[];
  interactions: Record<string, unknown>[];
  notes: Record<string, unknown>[];
  privacyRequests: Record<string, unknown>[];
  timeline: Record<string, unknown>[];
  limitations: Record<string, string>;
  piiVisible: boolean;
}

interface FlaggedReview {
  source: string;
  reviewId: string;
  reviewerName: string;
  title: string;
  rating: string;
  createdAt: string;
  context: string;
  duplicateContentCount: number;
  last24HourReviewCount: number;
  investigationId: string | null;
  investigationStatus: string | null;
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

function formattedDate(value: unknown): string {
  if (typeof value !== "string" || !value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? "—" : date.toLocaleString();
}

function Status({ value }: { value: string }) {
  return <span className={`business-status status-${value.replaceAll("_", "-")}`}>{value.replaceAll("_", " ")}</span>;
}

function RecordList({
  rows,
  empty,
  fields,
}: {
  rows: Record<string, unknown>[];
  empty: string;
  fields: string[];
}) {
  if (!rows.length) return <p className="customer-empty">{empty}</p>;
  return <div className="customer-record-list">{rows.map((row, index) => (
    <article key={String(row.id || index)} className="customer-record-item">
      {fields.map((field) => {
        const value = row[field];
        if (value === null || value === undefined || value === "") return null;
        const formatted = field.endsWith("_at") ? formattedDate(value) : String(value);
        return <p key={field}><strong>{field.replaceAll("_", " ")}:</strong> {formatted}</p>;
      })}
    </article>
  ))}</div>;
}

export function CustomerManagement({
  keyId,
  canExport,
  canManageNotes,
  canManagePrivacy,
  canInvestigate,
}: Props) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [view, setView] = useState(searchParams.get("view") === "reviewers" ? "reviewers" : "customers");
  const [query, setQuery] = useState(searchParams.get("q") || "");
  const [filters, setFilters] = useState({
    status: searchParams.get("status") || "",
    verification: searchParams.get("verification") || "",
    reviewActivity: searchParams.get("reviewActivity") || "",
    from: searchParams.get("from") || "",
    to: searchParams.get("to") || "",
    sort: searchParams.get("sort") || "activity",
    direction: searchParams.get("direction") || "desc",
  });
  const [page, setPage] = useState(Number(searchParams.get("page") || 1));
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [customerPagination, setCustomerPagination] = useState<PageResult | null>(null);
  const [details, setDetails] = useState<CustomerDetails | null>(null);
  const [reviewers, setReviewers] = useState<Reviewer[]>([]);
  const [flaggedReviews, setFlaggedReviews] = useState<FlaggedReview[]>([]);
  const [investigations, setInvestigations] = useState<Record<string, unknown>[]>([]);
  const [reviewerPagination, setReviewerPagination] = useState<PageResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [note, setNote] = useState("");
  const [privacyType, setPrivacyType] = useState("access");
  const [privacyReason, setPrivacyReason] = useState("");

  const filtersQuery = useMemo(() => {
    const params = new URLSearchParams();
    if (query.trim()) params.set("q", query.trim());
    for (const [name, value] of Object.entries(filters)) if (value) params.set(name, value);
    params.set("page", String(page));
    params.set("pageSize", "25");
    return params.toString();
  }, [filters, page, query]);

  const loadCustomers = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await responseJson<{
        customers: Customer[];
        pagination: PageResult;
      }>(await fetch(`/api/admin/customers?${filtersQuery}`, { cache: "no-store" }));
      setCustomers(result.customers);
      setCustomerPagination(result.pagination);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to load customer records.");
    } finally {
      setLoading(false);
    }
  }, [filtersQuery]);

  const loadDetails = useCallback(async () => {
    if (!keyId) return;
    setLoading(true);
    setError("");
    try {
      setDetails(await responseJson<CustomerDetails>(
        await fetch(`/api/admin/customers/${encodeURIComponent(keyId)}`, { cache: "no-store" }),
      ));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to load customer details.");
    } finally {
      setLoading(false);
    }
  }, [keyId]);

  const loadReviewers = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await responseJson<{
        reviewers: Reviewer[];
        flaggedReviews: FlaggedReview[];
        investigations: Record<string, unknown>[];
        pagination: PageResult;
      }>(await fetch(`/api/admin/reviewers?q=${encodeURIComponent(query.trim())}&page=${page}&pageSize=25`, { cache: "no-store" }));
      setReviewers(result.reviewers);
      setFlaggedReviews(result.flaggedReviews);
      setInvestigations(result.investigations);
      setReviewerPagination(result.pagination);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to load reviewer activity.");
    } finally {
      setLoading(false);
    }
  }, [page, query]);

  useEffect(() => {
    if (keyId) void loadDetails();
    else if (view === "reviewers") void loadReviewers();
    else void loadCustomers();
  }, [keyId, loadCustomers, loadDetails, loadReviewers, view]);

  async function submitCustomerAction(action: string, values: Record<string, unknown>) {
    if (!keyId) return;
    setError("");
    setNotice("");
    try {
      await responseJson(await fetch(`/api/admin/customers/${encodeURIComponent(keyId)}/actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...values }),
      }));
      setNotice(action === "note" ? "Internal note recorded." : "Privacy request record updated.");
      await loadDetails();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to complete the customer action.");
    }
  }

  async function createPrivacyRequest(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!window.confirm("Record this customer privacy request? This creates an auditable request record and does not export or erase data.")) return;
    await submitCustomerAction("privacy_request", { requestType: privacyType, reason: privacyReason });
    setPrivacyReason("");
  }

  async function updatePrivacyRequest(id: string, status: string) {
    const reason = window.prompt(`Record the reason for marking this request ${status.replaceAll("_", " ")}.`);
    if (!reason || reason.trim().length < 5) return;
    if (!window.confirm(`Confirm ${status.replaceAll("_", " ")} for privacy request ${id}?`)) return;
    await submitCustomerAction("privacy_decision", { requestId: id, status, reason });
  }

  async function addReviewerInvestigation(review: FlaggedReview) {
    if (!canInvestigate || !window.confirm(`Open a manual investigation for ${review.reviewerName}'s review ${review.reviewId}? No customer account action will be taken.`)) return;
    const evidence = window.prompt("Record the observed evidence and why it merits human review.");
    if (!evidence || evidence.trim().length < 5) return;
    const indicator = review.duplicateContentCount > 1 ? "duplicate_content" : "high_frequency";
    setError("");
    try {
      await responseJson(await fetch("/api/admin/reviewers/investigations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reviewSource: review.source, reviewId: review.reviewId, indicator, evidence }),
      }));
      setNotice("Manual review investigation recorded.");
      await loadReviewers();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to open the investigation.");
    }
  }

  async function updateInvestigation(row: Record<string, unknown>, status: string) {
    const resolution = window.prompt("Record the evidence reviewed and the reason for this investigation update.");
    if (!resolution || resolution.trim().length < 5) return;
    try {
      await responseJson(await fetch("/api/admin/reviewers/investigations", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: String(row.id), status, resolution }),
      }));
      setNotice(`Investigation marked ${status.replaceAll("_", " ")}.`);
      await loadReviewers();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to update the investigation.");
    }
  }

  if (keyId) {
    return <CustomerDetailsView
      details={details}
      loading={loading}
      error={error}
      notice={notice}
      canManageNotes={canManageNotes}
      canManagePrivacy={canManagePrivacy}
      note={note}
      onNoteChange={setNote}
      onAddNote={() => {
        if (!note.trim()) return;
        void submitCustomerAction("note", { note: note.trim() });
        setNote("");
      }}
      privacyType={privacyType}
      onPrivacyTypeChange={setPrivacyType}
      privacyReason={privacyReason}
      onPrivacyReasonChange={setPrivacyReason}
      onCreatePrivacyRequest={createPrivacyRequest}
      onPrivacyDecision={updatePrivacyRequest}
      onBack={() => router.push("/admin/customers")}
    />;
  }

  return (
    <section className="customer-module">
      <header className="business-page-heading">
        <div>
          <p className="eyebrow">Customer & reviewer administration</p>
          <h1>{view === "reviewers" ? "Reviewer activity" : "Customer records"}</h1>
          <p>Access is permission-checked and audited; customer accounts are not represented by anonymous review names.</p>
        </div>
        <div className="business-heading-actions">
          {view === "customers" && canExport && <a className="button-secondary" href={`/api/admin/customers?${filtersQuery}&format=csv`}><Download size={15} /> Export filtered CSV</a>}
        </div>
      </header>
      {error && <div className="business-state error-state" role="alert">{error}</div>}
      {notice && <div className="business-state success-state" role="status">{notice}</div>}
      <div className="business-queue-nav" aria-label="Customer administration views">
        <button className="button-secondary" aria-pressed={view === "customers"} onClick={() => { setView("customers"); setPage(1); }}>Customer records</button>
        <button className="button-secondary" aria-pressed={view === "reviewers"} onClick={() => { setView("reviewers"); setPage(1); }}>Reviewer activity</button>
      </div>
      {view === "customers" ? <>
        <div className="customer-source-note">
          <strong>Data scope:</strong> the consumer site currently has no persistent customer accounts. This directory contains actual business-workspace customer records, scoped by workspace; it does not claim to be a unique consumer account list.
        </div>
        <form className="business-filters" onSubmit={(event) => { event.preventDefault(); setPage(1); }}>
          <label className="business-search">
            <Search size={16} aria-hidden="true" />
            <span className="visually-hidden">Search customer records</span>
            <input value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} placeholder="Search name, permitted email/mobile or record ID" />
          </label>
          <select aria-label="Customer record status" value={filters.status} onChange={(event) => { setFilters({ ...filters, status: event.target.value }); setPage(1); }}>
            <option value="">All record states</option><option value="active">Active CRM record</option><option value="erased">Erased CRM record</option>
          </select>
          <select aria-label="Purchase verification status" value={filters.verification} onChange={(event) => { setFilters({ ...filters, verification: event.target.value }); setPage(1); }}>
            <option value="">All purchase activity</option><option value="verified">Has verified purchase</option><option value="unverified">Unverified purchase only</option><option value="none">No purchase verification</option>
          </select>
          <select aria-label="Review activity" value={filters.reviewActivity} onChange={(event) => { setFilters({ ...filters, reviewActivity: event.target.value }); setPage(1); }}>
            <option value="">All review activity</option><option value="active">Has reviews</option><option value="none">No linked reviews</option>
          </select>
          <select aria-label="Sort customer records" value={filters.sort} onChange={(event) => { setFilters({ ...filters, sort: event.target.value }); setPage(1); }}>
            <option value="activity">Last activity</option><option value="created">Registration date</option><option value="reviews">Review count</option><option value="name">Name</option>
          </select>
          <select aria-label="Sort direction" value={filters.direction} onChange={(event) => { setFilters({ ...filters, direction: event.target.value }); setPage(1); }}>
            <option value="desc">Descending</option><option value="asc">Ascending</option>
          </select>
          <label>From <input type="date" value={filters.from} onChange={(event) => setFilters({ ...filters, from: event.target.value })} /></label>
          <label>To <input type="date" value={filters.to} onChange={(event) => setFilters({ ...filters, to: event.target.value })} /></label>
        </form>
        {loading && <p className="business-loading" role="status">Loading customer records…</p>}
        {!loading && customers.length === 0 && <div className="business-state"><Users size={20} /> No customer records match these filters.</div>}
        {customers.length > 0 && <div className="business-table-wrap">
          <table className="business-table">
            <thead><tr><th>Customer record</th><th>Workspace</th><th>Reviews</th><th>Purchases</th><th>Consent</th><th>Last activity</th><th>Created</th></tr></thead>
            <tbody>{customers.map((customer) => <tr key={customer.id}>
              <td><Link className="business-name-link" href={`/admin/customers/${encodeURIComponent(customer.id)}`}>{customer.name}</Link><small>{customer.email} · {customer.phone} · ID {customer.id}</small></td>
              <td>{customer.workspace}</td>
              <td>{customer.reviewCount}</td>
              <td>{customer.verifiedPurchaseCount} verified / {customer.purchaseCount}</td>
              <td><Status value={customer.consentStatus} /></td>
              <td>{formattedDate(customer.lastActivity)}</td>
              <td>{formattedDate(customer.createdAt)}</td>
            </tr>)}</tbody>
          </table>
        </div>}
        {customerPagination && <Pagination pagination={customerPagination} page={page} setPage={setPage} />}
      </> : <>
        <div className="customer-source-note">
          <strong>Transparent indicators:</strong> identical normalized review text across records and more than five reviews with the same display name in the last 24 hours are surfaced for human review only. Names are not verified identities; no indicator automatically restricts an account.
        </div>
        <label className="business-search customer-reviewer-search"><Search size={16} aria-hidden="true" /><span className="visually-hidden">Search reviewer display names</span><input value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} placeholder="Search reviewer display name" /></label>
        {loading && <p className="business-loading" role="status">Loading reviewer contributions…</p>}
        {!loading && reviewers.length === 0 && <div className="business-state">No named reviewer records are available.</div>}
        {reviewers.length > 0 && <div className="business-table-wrap"><table className="business-table">
          <thead><tr><th>Public display name</th><th>Contribution history</th><th>Verified purchases</th><th>Rule indicators</th><th>Activity</th></tr></thead>
          <tbody>{reviewers.map((reviewer) => <tr key={reviewer.displayName}>
            <td>{reviewer.displayName}<small>Display name only; no verified account link</small></td>
            <td>{reviewer.reviewCount} reviews</td>
            <td>{reviewer.verifiedReviewCount}</td>
            <td>{reviewer.indicators.length ? reviewer.indicators.map((indicator) => <Status key={indicator} value={indicator} />) : "None"}
              {reviewer.openInvestigationCount > 0 && <small>{reviewer.openInvestigationCount} open investigation(s)</small>}
            </td>
            <td>{formattedDate(reviewer.lastActive)}</td>
          </tr>)}</tbody>
        </table></div>}
        {reviewerPagination && <Pagination pagination={reviewerPagination} page={page} setPage={setPage} />}
        <h2 className="customer-subheading"><ShieldAlert size={18} /> Rule-based review investigation queue</h2>
        {flaggedReviews.length === 0 && <p className="customer-empty">No reviews currently match the displayed indicators.</p>}
        {flaggedReviews.map((review) => <article className="customer-flagged-review" key={`${review.source}:${review.reviewId}`}>
          <div><strong>{review.reviewerName}</strong><p>{review.title} · {review.rating}/5 · {review.context}</p><small>{review.source} review {review.reviewId} · {formattedDate(review.createdAt)}</small>
            <p>Evidence: {review.duplicateContentCount} matching normalized content record(s); {review.last24HourReviewCount} reviews by this display name in 24 hours.</p>
          </div>
          {review.investigationId
            ? <Status value={review.investigationStatus || "open"} />
            : canInvestigate && <button className="button-secondary" onClick={() => void addReviewerInvestigation(review)}>Open investigation</button>}
        </article>)}
        {investigations.length > 0 && <section className="customer-investigations">
          <h2 className="customer-subheading">Open manual investigations</h2>
          {investigations.map((item) => <article className="customer-flagged-review" key={String(item.id)}>
            <div><strong>{String(item.indicator).replaceAll("_", " ")}</strong><p>{String(item.evidence)}</p><small>{String(item.review_source)} review {String(item.review_id)} · {formattedDate(item.created_at)}</small></div>
            <div className="business-heading-actions"><Status value={String(item.status)} />
              {canInvestigate && <><button className="button-secondary" onClick={() => void updateInvestigation(item, "under_review")}>Mark under review</button><button className="button-secondary" onClick={() => void updateInvestigation(item, "closed")}>Close with resolution</button></>}
            </div>
          </article>)}
        </section>}
      </>}
    </section>
  );
}

function Pagination({
  pagination,
  page,
  setPage,
}: {
  pagination: PageResult;
  page: number;
  setPage: (page: number) => void;
}) {
  return <div className="business-pagination">
    <span>{pagination.total.toLocaleString()} records · page {page} of {Math.max(pagination.pageCount, 1)}</span>
    <div><button className="button-secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
      <button className="button-secondary" disabled={page >= pagination.pageCount} onClick={() => setPage(page + 1)}>Next</button></div>
  </div>;
}

function CustomerDetailsView({
  details,
  loading,
  error,
  notice,
  canManageNotes,
  canManagePrivacy,
  note,
  onNoteChange,
  onAddNote,
  privacyType,
  onPrivacyTypeChange,
  privacyReason,
  onPrivacyReasonChange,
  onCreatePrivacyRequest,
  onPrivacyDecision,
  onBack,
}: {
  details: CustomerDetails | null;
  loading: boolean;
  error: string;
  notice: string;
  canManageNotes: boolean;
  canManagePrivacy: boolean;
  note: string;
  onNoteChange: (value: string) => void;
  onAddNote: () => void;
  privacyType: string;
  onPrivacyTypeChange: (value: string) => void;
  privacyReason: string;
  onPrivacyReasonChange: (value: string) => void;
  onCreatePrivacyRequest: (event: React.FormEvent<HTMLFormElement>) => void;
  onPrivacyDecision: (id: string, status: string) => void;
  onBack: () => void;
}) {
  if (loading && !details) return <section className="customer-module"><p className="business-loading" role="status">Loading customer details…</p></section>;
  return <section className="customer-module">
    <button className="business-back-link" onClick={onBack}><ArrowLeft size={16} /> Customer directory</button>
    {error && <div className="business-state error-state" role="alert">{error}</div>}
    {notice && <div className="business-state success-state" role="status">{notice}</div>}
    {!details ? <div className="business-state">Customer record details could not be loaded.</div> : <>
      <header className="business-page-heading">
        <div><p className="eyebrow">Customer record · {details.customer.workspace}</p><h1>{details.customer.name}</h1>
          <p>Workspace-scoped record {details.customer.id} · created {formattedDate(details.customer.createdAt)}</p></div>
        <Status value={details.customer.recordStatus} />
      </header>
      <div className="customer-source-note"><strong>Account controls unavailable:</strong> this record is not linked to consumer authentication. Suspension, restrictions, profile edits, customer notifications and session revocation remain disabled until consumer account identity and sync APIs exist. No review or rating is editable here.</div>
      <div className="customer-details-grid">
        <article className="business-panel"><h2>Personal record</h2>
          <dl className="customer-definition-list"><dt>Name</dt><dd>{details.customer.name}</dd>
            <dt>Email</dt><dd>{details.customer.email}</dd><dt>Mobile</dt><dd>{details.customer.phone}</dd>
            <dt>Email verification</dt><dd>Not tracked in this record source</dd><dt>Mobile verification</dt><dd>Not tracked in this record source</dd>
            <dt>Record source</dt><dd>{details.customer.source}</dd><dt>Consent status</dt><dd>{details.customer.consentStatus}</dd>
            <dt>Consent preferences</dt><dd>{JSON.stringify(details.customer.consent)}</dd><dt>Last updated</dt><dd>{formattedDate(details.customer.updatedAt)}</dd>
          </dl>
        </article>
        <article className="business-panel"><h2>Public reviewer profile</h2>
          <p className="customer-empty">No account-linked public reviewer profile is available. Review display names are not used to infer identity.</p>
        </article>
        <article className="business-panel"><h2>Activity summary</h2>
          <p>{details.reviews.length} linked business reviews · {details.purchases.length} purchase-verification records · {details.issues.length} linked customer issues · {details.disputes.length} linked disputes</p>
        </article>
      </div>
      <div className="customer-details-grid">
        <article className="business-panel"><h2>Business, product & service review history ({details.reviews.length})</h2>
          <RecordList rows={details.reviews} empty="No business reviews are linked to this customer record." fields={["title", "body", "rating", "status", "is_verified", "source", "product_name", "service_name", "created_at"]} />
        </article>
        <article className="business-panel"><h2>Living Review updates ({details.livingUpdates.length})</h2>
          <RecordList rows={details.livingUpdates} empty="No review updates are linked." fields={["body", "source", "created_at"]} />
        </article>
        <article className="business-panel"><h2>Purchase verification history ({details.purchases.length})</h2>
          <RecordList rows={details.purchases} empty="No purchase-verification records are linked." fields={["status", "verification_method", "order_status", "evidence_count", "rejection_reason", "created_at", "reviewed_at"]} />
          <p className="customer-small-note">Private evidence files, storage keys, hashes and document contents are never exposed in this screen.</p>
        </article>
        <article className="business-panel"><h2>Verification events</h2>
          <RecordList rows={details.purchaseHistory} empty="No verification events are recorded." fields={["event_type", "detail", "created_at"]} />
        </article>
        <article className="business-panel"><h2>Customer issues & resolution ({details.issues.length})</h2>
          <RecordList rows={details.issues} empty="No issues are linked to this customer's reviews." fields={["summary", "category", "priority", "status", "created_at", "business_resolved_at"]} />
          <RecordList rows={details.issueEvents} empty="No issue resolution events are recorded." fields={["event_type", "message", "created_at"]} />
        </article>
        <article className="business-panel"><h2>Reports, disputes & appeals ({details.disputes.length})</h2>
          <RecordList rows={details.disputes} empty="No disputes are linked to this customer's reviews." fields={["reason", "details", "status", "appeal_details", "moderation_decision", "moderation_reason", "created_at", "decided_at"]} />
        </article>
        <article className="business-panel"><h2>Support interactions ({details.interactions.length})</h2>
          <RecordList rows={details.interactions} empty="No workspace interaction history is linked." fields={["interaction_type", "summary", "created_at"]} />
          <p className="customer-small-note">{details.limitations.support}</p>
        </article>
        <article className="business-panel"><h2>Questions & answers</h2>
          <p className="customer-empty">{details.limitations.questions}</p>
        </article>
        <article className="business-panel"><h2>Support tickets</h2>
          <p className="customer-empty">{details.limitations.support}</p>
        </article>
        <article className="business-panel"><h2>Internal administrative notes ({details.notes.length})</h2>
          {canManageNotes && <div className="customer-note-form"><textarea value={note} onChange={(event) => onNoteChange(event.target.value)} maxLength={5000} placeholder="Record an internal, factual note." aria-label="Internal administrative note" /><button className="button-secondary" onClick={onAddNote} disabled={note.trim().length < 3}>Add note</button></div>}
          <RecordList rows={details.notes} empty="No internal notes recorded." fields={["body", "created_at"]} />
        </article>
        <article className="business-panel"><h2>Privacy request history ({details.privacyRequests.length})</h2>
          {canManagePrivacy && <form className="customer-note-form" onSubmit={onCreatePrivacyRequest}>
            <select aria-label="Privacy request type" value={privacyType} onChange={(event) => onPrivacyTypeChange(event.target.value)}>
              <option value="access">Personal data access</option><option value="export">Data export</option><option value="erasure">Account deletion / erasure</option><option value="correction">Personal information correction</option><option value="anonymization">Data anonymization</option>
            </select>
            <textarea required minLength={5} maxLength={5000} value={privacyReason} onChange={(event) => onPrivacyReasonChange(event.target.value)} placeholder="Document the customer's request and how it was received." aria-label="Privacy request details" />
            <button className="button-secondary" type="submit">Record request</button>
          </form>}
          {details.privacyRequests.map((item) => <article key={String(item.id)} className="customer-record-item">
            <p><strong>{String(item.request_type).replaceAll("_", " ")}</strong> · <Status value={String(item.status)} /></p>
            <p>{String(item.details || "")}</p><small>Recorded {formattedDate(item.created_at)}{item.decision_reason ? ` · Decision: ${String(item.decision_reason)}` : ""}</small>
            {canManagePrivacy && ["submitted", "under_review"].includes(String(item.status)) && <div className="business-heading-actions">
              <button className="button-secondary" onClick={() => onPrivacyDecision(String(item.id), "under_review")}>Under review</button>
              <button className="button-secondary" onClick={() => onPrivacyDecision(String(item.id), "approved")}>Approve request</button>
              <button className="button-secondary" onClick={() => onPrivacyDecision(String(item.id), "rejected")}>Reject request</button>
            </div>}
          </article>)}
          <p className="customer-small-note">Recording or approving a request does not execute an account export, deletion or anonymization. Do not mark one completed until an approved, verified consumer data workflow is connected.</p>
        </article>
      </div>
      <article className="business-panel"><h2>Account activity timeline</h2>
        {!details.timeline.length ? <p className="customer-empty">No activity events are available.</p> : <ol className="customer-timeline">
          {details.timeline.map((event, index) => <li key={`${String(event.type)}:${String(event.created_at)}:${index}`}>
            <span className="activity-dot" aria-hidden="true" /><div><strong>{String(event.type)}</strong><p>{String(event.description)}</p></div><time>{formattedDate(event.created_at)}</time>
          </li>)}
        </ol>}
      </article>
    </>}
  </section>;
}
