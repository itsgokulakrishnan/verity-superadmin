"use client";

import Link from "next/link";
import Image from "next/image";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, Download, Search, ShieldAlert, Star } from "lucide-react";

interface PageResult { page: number; pageSize: number; total: number; pageCount: number }
interface Review {
  id: string;
  source: "consumer" | "business";
  reviewId: string;
  reviewer: string;
  business: string;
  businessReference: string;
  category: string;
  product: string | null;
  service: string | null;
  location: string | null;
  rating: number;
  title: string;
  body: string;
  experienceRatings: Record<string, unknown> | null;
  verificationStatus: string | null;
  moderationStatus: string;
  status: string;
  reported: boolean;
  responseCount: number;
  livingUpdateCount: number;
  mediaCount: number;
  createdAt: string;
  updatedAt: string | null;
}
interface DirectoryResult { reviews: Review[]; pagination: PageResult; sourceNote: string }
interface ReviewDetails {
  review: Record<string, unknown>;
  media: Record<string, unknown>[];
  responses: Record<string, unknown>[];
  livingUpdates: Record<string, unknown>[];
  reports: Record<string, unknown>[];
  legacyReports: Record<string, unknown>[];
  cases: Record<string, unknown>[];
  decisions: Record<string, unknown>[];
  internalNotes: Record<string, unknown>[];
  responseHistory: Record<string, unknown>[];
  categories: { category_key: string; label: string }[];
  reasonTemplates: { id: number; label: string; body: string }[];
  auditEvents: Record<string, unknown>[];
  indicators: {
    duplicateContentMatches: number;
    sameDisplayNameLast24Hours: number;
    sameRatingDisplayNameLast30Days: number;
    repeatedPurchaseEvidenceMatches: number;
    conflictOfInterest: string;
  };
  permissions: { moderate: boolean; assign: boolean; notes: boolean; audit: boolean };
}
interface ModerationCase {
  id: number;
  review_source: "consumer" | "business";
  target_type: string;
  target_id: string;
  category_key: string;
  category: string;
  indicator: string;
  evidence: string;
  status: string;
  priority: string;
  assigned_admin_user_id: string | null;
  reviewer: string;
  business_name: string;
  review_title: string;
  review_body: string;
  report_details: string | null;
}
interface CaseDecisionDraft {
  action: string;
  reason: string;
  publicExplanation: string;
}
interface ManualCaseDraft {
  source: "consumer" | "business";
  targetType: "review" | "response" | "media" | "question" | "answer";
  targetId: string;
  categoryKey: string;
  evidence: string;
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

function dateLabel(value: unknown): string {
  if (typeof value !== "string" || !value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? "—" : date.toLocaleString();
}

function Status({ value }: { value: string }) {
  return <span className={`business-status status-${value.replaceAll("_", "-")}`}>{value.replaceAll("_", " ")}</span>;
}

function Pagination({ page, pagination, onChange }: { page: number; pagination: PageResult | null; onChange: (page: number) => void }) {
  if (!pagination || pagination.pageCount <= 1) return null;
  return <div className="business-pagination">
    <span>Page {page} of {pagination.pageCount} · {pagination.total.toLocaleString()} records</span>
    <div>
      <button className="button-secondary" disabled={page <= 1} onClick={() => onChange(page - 1)}>Previous</button>
      <button className="button-secondary" disabled={page >= pagination.pageCount} onClick={() => onChange(page + 1)}>Next</button>
    </div>
  </div>;
}

export function ReviewManagement({
  reviewRef,
  canExport,
}: {
  reviewRef?: { source: string; id: string };
  canExport: boolean;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [query, setQuery] = useState(searchParams.get("q") || "");
  const [filters, setFilters] = useState({
    status: searchParams.get("status") || "",
    rating: searchParams.get("rating") || "",
    category: searchParams.get("category") || "",
    verification: searchParams.get("verification") || "",
    from: searchParams.get("from") || "",
    to: searchParams.get("to") || "",
    sort: searchParams.get("sort") || "created",
    direction: searchParams.get("direction") || "desc",
  });
  const [page, setPage] = useState(Number(searchParams.get("page") || 1));
  const [result, setResult] = useState<DirectoryResult | null>(null);
  const [details, setDetails] = useState<ReviewDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [action, setAction] = useState("retain");
  const [reason, setReason] = useState("");
  const [publicExplanation, setPublicExplanation] = useState("");
  const [note, setNote] = useState("");
  const [investigationEvidence, setInvestigationEvidence] = useState("");
  const [investigationCategory, setInvestigationCategory] = useState("other_violation");
  const [investigationIndicator, setInvestigationIndicator] = useState("manual");
  const [saving, setSaving] = useState(false);

  const queryString = useMemo(() => {
    const params = new URLSearchParams();
    if (query.trim()) params.set("q", query.trim());
    for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
    params.set("page", String(page));
    params.set("pageSize", "25");
    return params.toString();
  }, [filters, page, query]);

  const loadDirectory = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setResult(await responseJson<DirectoryResult>(
        await fetch(`/api/admin/reviews?${queryString}`, { cache: "no-store" }),
      ));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to load reviews.");
    } finally { setLoading(false); }
  }, [queryString]);

  const detailPath = reviewRef
    ? `/api/admin/reviews/${encodeURIComponent(reviewRef.source)}/${encodeURIComponent(reviewRef.id)}`
    : null;
  const loadDetails = useCallback(async () => {
    if (!detailPath) return;
    setLoading(true);
    setError("");
    try {
      setDetails(await responseJson<ReviewDetails>(await fetch(detailPath, { cache: "no-store" })));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to load review details.");
    } finally { setLoading(false); }
  }, [detailPath]);

  useEffect(() => {
    if (reviewRef) void loadDetails();
    else void loadDirectory();
  }, [reviewRef, loadDirectory, loadDetails]);

  async function addNote() {
    if (!detailPath || !note.trim()) return;
    setSaving(true); setError(""); setNotice("");
    try {
      await responseJson(await fetch(detailPath, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: note }),
      }));
      setNote("");
      setNotice("Internal note saved.");
      await loadDetails();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to save the note.");
    } finally { setSaving(false); }
  }

  async function recordDecision() {
    if (!details || !reason.trim()) return;
    const caseRecord = details.cases.find((item) => typeof item.id === "number" && item.status !== "completed");
    if (!caseRecord) {
      setError("A moderation case is required before a decision can be recorded.");
      return;
    }
    if (!window.confirm(`Confirm moderation action: ${action.replaceAll("_", " ")}?`)) return;
    setSaving(true); setError(""); setNotice("");
    try {
      await responseJson(await fetch(`/api/admin/moderation/cases/${caseRecord.id}/decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, reason, publicExplanation }),
      }));
      setReason("");
      setPublicExplanation("");
      setNotice("Decision recorded. No customer notification was sent.");
      await loadDetails();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to record the decision.");
    } finally { setSaving(false); }
  }

  async function openInvestigation() {
    if (!reviewRef || !investigationEvidence.trim()) return;
    setSaving(true); setError(""); setNotice("");
    try {
      await responseJson(await fetch("/api/admin/moderation/cases", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: reviewRef.source,
          targetId: reviewRef.id,
          indicator: investigationIndicator,
          categoryKey: investigationCategory,
          evidence: investigationEvidence,
        }),
      }));
      setInvestigationEvidence("");
      setNotice("Manual investigation opened.");
      await loadDetails();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to open the investigation.");
    } finally { setSaving(false); }
  }

  if (reviewRef) {
    if (loading && !details) return <section className="customer-module"><p className="business-loading" role="status">Loading review details…</p></section>;
    const review = details?.review;
    const permissions = details?.permissions;
    return <section className="customer-module">
      <button className="business-back-link" onClick={() => router.push("/admin/reviews")}><ArrowLeft size={16} /> Review directory</button>
      {error && <div className="business-state error-state" role="alert">{error}</div>}
      {notice && <div className="business-state success-state" role="status">{notice}</div>}
      {!review ? <div className="business-state">Review details could not be loaded.</div> : <>
        <header className="business-page-heading">
          <div><p className="eyebrow">{reviewRef.source} review · ID {reviewRef.id}</p><h1>{String(review.title || "Untitled review")}</h1>
            <p>{String(review.reviewer || "Unknown reviewer")} · {String(review.business || "Unknown business")} · {dateLabel(review.created_at)}</p></div>
          <div className="business-heading-actions">
            <Status value={String(review.moderation_status)} />
            <span className="customer-rating"><Star size={15} fill="currentColor" /> {String(review.rating)}</span>
          </div>
        </header>
        <div className="customer-source-note">
          VERITY does not change customer review text or ratings. Reports and rule-based indicators are investigation signals, not proof.
          Plan payments and negative ratings do not determine moderation outcomes.
        </div>
        <div className="customer-details-grid">
          <article className="business-panel">
            <h2>Original review</h2>
            <p className="review-detail-content">{String(review.body || "")}</p>
            <h3>Review edit history</h3>
            <p className="customer-small-note">The source review schema does not retain prior content revisions. Only the original persisted text is shown; no edit history is fabricated.</p>
            <dl className="customer-definition-list">
              <dt>Reviewer</dt><dd>{String(review.reviewer || "—")}</dd>
              <dt>Business</dt><dd>{String(review.business || "—")}</dd>
              <dt>Category</dt><dd>{String(review.category || "—")}</dd>
              <dt>Experience type</dt><dd>{String(review.experience_type || "—")}</dd>
              {typeof review.product === "string" && review.product ? <><dt>Product</dt><dd>{review.product}</dd></> : null}
              {typeof review.service === "string" && review.service ? <><dt>Service</dt><dd>{review.service}</dd></> : null}
              {typeof review.location === "string" && review.location ? <><dt>Location</dt><dd>{review.location}</dd></> : null}
              <dt>Purchase verification</dt><dd>{String(review.purchaseVerificationStatus || review.verification_status || review.is_verified || "unverified")}</dd>
              <dt>Published state</dt><dd>{String(review.publication_status || review.moderation_status)}</dd>
            </dl>
            {typeof review.experience_ratings === "object" && review.experience_ratings !== null
              ? <><h3>Experience ratings</h3><pre className="review-json">{JSON.stringify(review.experience_ratings, null, 2)}</pre></>
              : null}
          </article>
          <article className="business-panel">
            <h2>Media ({details?.media.length ?? 0})</h2>
            {!details?.media.length && <p className="customer-empty">No public, clean media attachments are available.</p>}
            <div className="review-media-grid">{details?.media.map((item) => (
              <a key={String(item.id)} href={String(item.public_url)} target="_blank" rel="noreferrer">
                {item.media_type === "image"
                  ? <Image src={String(item.public_url)} width={300} height={300} unoptimized alt="Review attachment" />
                  : <video src={String(item.public_url)} controls preload="metadata" />}
                <small>{String(item.media_type)} · {String(item.status || item.visibility)}</small>
              </a>
            ))}</div>
            <p className="customer-small-note">Private purchase evidence and object storage keys are not exposed.</p>
            <h2>Business responses</h2>
            {!details?.responses.length && <p className="customer-empty">No business responses are recorded.</p>}
            {details?.responses.map((item) => <article className="customer-record-item" key={String(item.id)}>
              <Status value={String(item.status)} /><p>{String(item.body)}</p><small>{dateLabel(item.created_at)}</small>
            </article>)}
            {details?.responseHistory.length ? <><h3>Response edit history</h3>{details.responseHistory.map((item) => <article className="customer-record-item" key={`response-history-${String(item.id)}`}>
              <Status value={String(item.status)} /><p>{String(item.body)}</p><small>{dateLabel(item.recorded_at)} · {String(item.actor_user_id)}</small>
            </article>)}</> : null}
            <h2>Living Review updates</h2>
            {!details?.livingUpdates.length && <p className="customer-empty">No Living Review updates are recorded.</p>}
            {details?.livingUpdates.map((item) => <article className="customer-record-item" key={String(item.id)}>
              <p>{String(item.body)}</p><small>{String(item.source)} · {dateLabel(item.created_at)}</small>
            </article>)}
          </article>
        </div>
        <div className="customer-details-grid">
          <article className="business-panel">
            <h2>Rule-based investigation signals</h2>
            <p className="customer-small-note">These indicators are factual record matches, not a fraud verdict or account-risk score.</p>
            <dl className="customer-definition-list">
              <dt>Matching review text</dt><dd>{details?.indicators.duplicateContentMatches ?? "—"}</dd>
              <dt>Same display name · 24h</dt><dd>{details?.indicators.sameDisplayNameLast24Hours ?? "—"}</dd>
              <dt>Same rating · 30d</dt><dd>{details?.indicators.sameRatingDisplayNameLast30Days ?? "—"}</dd>
              {reviewRef.source === "business" && <><dt>Repeated purchase evidence</dt><dd>{details?.indicators.repeatedPurchaseEvidenceMatches ?? "—"}</dd></>}
              <dt>Potential conflict</dt><dd>{details?.indicators.conflictOfInterest || "—"}</dd>
            </dl>
          </article>
          <article className="business-panel">
            <h2>Reports and legacy disputes</h2>
            {!details?.reports.length && !details?.legacyReports.length && <p className="customer-empty">No reports or disputes are linked to this review.</p>}
            {details?.reports.map((item) => <article className="customer-record-item" key={`report-${String(item.id)}`}>
              <Status value={String(item.status)} /><p><strong>{String(item.category)}</strong> · {String(item.reporter_type)}</p>
              <p>{String(item.details)}</p><small>{dateLabel(item.created_at)}</small>
            </article>)}
            {details?.legacyReports.map((item) => <article className="customer-record-item" key={`legacy-${String(item.id)}`}>
              <Status value={String(item.status)} /><p>{String(item.reason)}: {String(item.details)}</p>
              {item.appeal_details ? <p>Appeal: {String(item.appeal_details)}</p> : null}
            </article>)}
          </article>
          <article className="business-panel">
            <h2>Moderation history</h2>
            {!details?.decisions.length && <p className="customer-empty">No moderation decisions are recorded.</p>}
            {details?.decisions.map((item) => <article className="customer-record-item" key={String(item.id)}>
              <Status value={String(item.action)} /><p>{String(item.reason)}</p>
              <p>{String(item.previous_status)} → {String(item.new_status)} · Policy v{String(item.policy_version ?? "—")}</p>
              {item.public_explanation ? <p>Public explanation: {String(item.public_explanation)}</p> : null}
              <small>{dateLabel(item.created_at)} · {String(item.actor_user_id)}</small>
            </article>)}
          </article>
        </div>
        {permissions?.audit && <article className="business-panel">
          <h2>Administrative activity timeline</h2>
          {!details?.auditEvents.length && <p className="customer-empty">No linked administrative events are recorded.</p>}
          {details?.auditEvents.map((item) => <article className="customer-record-item" key={String(item.id)}>
            <Status value={String(item.action)} /><p>{String(item.resource)}</p>
            <small>{dateLabel(item.created_at)} · {String(item.actor_user_id)}</small>
          </article>)}
        </article>}
        {permissions?.moderate && <article className="business-panel review-decision-panel">
          <h2>Record moderation decision</h2>
          {details?.cases.some((item) => item.status !== "completed") ? <form className="customer-note-form" onSubmit={(event) => { event.preventDefault(); void recordDecision(); }}>
            <select value={action} onChange={(event) => setAction(event.target.value)} aria-label="Moderation action">
              <option value="retain">Retain content</option><option value="dismiss_report">Dismiss report</option>
              <option value="request_clarification" disabled>Request clarification (delivery not connected)</option>
              <option value="request_correction" disabled>Request correction (delivery not connected)</option>
              <option value="restrict">Restrict visibility</option><option value="remove">Remove content</option>
              <option value="restore">Restore content</option><option value="escalate">Escalate case</option>
            </select>
            <select defaultValue="" aria-label="Use a standard moderation reason" onChange={(event) => {
              const template = details?.reasonTemplates.find((item) => String(item.id) === event.target.value);
              if (template) setReason(template.body);
            }}>
              <option value="">Select a standard reason (optional)</option>
              {details?.reasonTemplates.map((template) => <option key={template.id} value={template.id}>{template.label}</option>)}
            </select>
            <textarea value={reason} onChange={(event) => setReason(event.target.value)} maxLength={5000} required placeholder="Required internal decision rationale with applicable evidence." />
            {["restrict", "remove"].includes(action) && <textarea value={publicExplanation} onChange={(event) => setPublicExplanation(event.target.value)} maxLength={2000} required placeholder="Public explanation shown for restricted or removed content." />}
            <p className="customer-small-note">This updates visibility and the immutable decision log. Customer notices and public explanation display are not integrated; no notifications are sent.</p>
            <button className="button-primary" disabled={saving || reason.trim().length < 5}>Confirm decision</button>
          </form> : <>
            <p className="customer-empty">Open a documented manual investigation before recording a decision.</p>
            <div className="customer-note-form">
              <select value={investigationIndicator} onChange={(event) => setInvestigationIndicator(event.target.value)} aria-label="Investigation indicator">
                <option value="manual">Manual review</option><option value="duplicate_content">Duplicate content</option>
                <option value="high_frequency">Unusual frequency</option><option value="rating_pattern">Rating pattern</option>
                {reviewRef.source === "business" && <option value="evidence_reuse">Repeated purchase evidence</option>}
                <option value="conflict_of_interest">Potential conflict of interest</option>
              </select>
              <select value={investigationCategory} onChange={(event) => setInvestigationCategory(event.target.value)} aria-label="Investigation category">
                {details?.categories.map((item) => <option key={item.category_key} value={item.category_key}>{item.label}</option>)}
              </select>
              <textarea value={investigationEvidence} onChange={(event) => setInvestigationEvidence(event.target.value)} maxLength={5000} placeholder="Document the specific records or context prompting investigation." />
              <button className="button-secondary" disabled={saving || investigationEvidence.trim().length < 5} onClick={() => void openInvestigation()}>Open manual investigation</button>
            </div>
          </>}
        </article>}
        {permissions?.notes && <article className="business-panel">
          <h2>Internal moderation notes</h2>
          <div className="customer-note-form"><textarea value={note} onChange={(event) => setNote(event.target.value)} maxLength={5000} placeholder="Private factual note for authorized moderators." />
            <button className="button-secondary" disabled={saving || !note.trim()} onClick={() => void addNote()}>Add internal note</button></div>
          {!details?.internalNotes.length && <p className="customer-empty">No internal notes recorded.</p>}
          {details?.internalNotes.map((item) => <article className="customer-record-item" key={String(item.id)}>
            <p>{String(item.body)}</p><small>{dateLabel(item.created_at)} · {String(item.author_user_id)}</small>
          </article>)}
        </article>}
      </>}
    </section>;
  }

  const reviews = result?.reviews ?? [];
  return <section className="customer-module">
    <header className="business-page-heading">
      <div><p className="eyebrow">Review administration</p><h1>Review directory</h1>
        <p>Search consumer and business reviews without changing their original text or ratings.</p></div>
      <div className="business-heading-actions">{canExport && <a className="button-secondary" href={`/api/admin/reviews?${queryString}&format=csv`}><Download size={15} /> Export filtered CSV</a>}</div>
    </header>
    {error && <div className="business-state error-state" role="alert">{error}</div>}
    {notice && <div className="business-state success-state" role="status">{notice}</div>}
    <form className="business-filters" onSubmit={(event) => { event.preventDefault(); setPage(1); }}>
      <label className="business-search"><Search size={16} aria-hidden="true" /><span className="visually-hidden">Search reviews</span>
        <input value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} placeholder="Search review, reviewer, business or ID" /></label>
      <select aria-label="Moderation status" value={filters.status} onChange={(event) => { setFilters({ ...filters, status: event.target.value }); setPage(1); }}>
        <option value="">All statuses</option><option value="published">Published</option><option value="pending">Pending</option>
        <option value="reported">Reported</option><option value="restricted">Restricted</option><option value="removed">Removed</option>
      </select>
      <select aria-label="Rating" value={filters.rating} onChange={(event) => { setFilters({ ...filters, rating: event.target.value }); setPage(1); }}>
        <option value="">All ratings</option>{[5, 4, 3, 2, 1].map((rating) => <option key={rating} value={rating}>{rating} stars</option>)}
      </select>
      <select aria-label="Verification status" value={filters.verification} onChange={(event) => { setFilters({ ...filters, verification: event.target.value }); setPage(1); }}>
        <option value="">Any verification</option><option value="verified">Verified purchase</option>
        <option value="unverified">Unverified</option><option value="pending">Verification pending</option>
      </select>
      <input aria-label="Category" value={filters.category} onChange={(event) => { setFilters({ ...filters, category: event.target.value }); setPage(1); }} placeholder="Category" />
      <label>From <input type="date" value={filters.from} onChange={(event) => { setFilters({ ...filters, from: event.target.value }); setPage(1); }} /></label>
      <label>To <input type="date" value={filters.to} onChange={(event) => { setFilters({ ...filters, to: event.target.value }); setPage(1); }} /></label>
      <select aria-label="Sort reviews" value={filters.sort} onChange={(event) => setFilters({ ...filters, sort: event.target.value })}>
        <option value="created">Created date</option><option value="rating">Rating</option><option value="reviewer">Reviewer</option><option value="status">Status</option>
      </select>
      <select aria-label="Sort direction" value={filters.direction} onChange={(event) => setFilters({ ...filters, direction: event.target.value })}>
        <option value="desc">Descending</option><option value="asc">Ascending</option>
      </select>
    </form>
    <p className="customer-source-note">{result?.sourceNote || "Loading source information…"}</p>
    {loading && <p className="business-loading" role="status">Loading reviews…</p>}
    {!loading && !reviews.length && <div className="business-state"><ShieldAlert size={20} /> No review records match these filters.</div>}
    {reviews.length > 0 && <div className="business-table-wrap"><table className="business-table">
      <thead><tr><th>Review</th><th>Reviewer & business</th><th>Rating</th><th>Verification</th><th>Status</th><th>Activity</th></tr></thead>
      <tbody>{reviews.map((review) => <tr key={review.id}>
        <td><Link className="business-name-link" href={`/admin/reviews/${review.source}/${review.reviewId}`}>{review.title || "Untitled review"}</Link>
          <small>{review.body.slice(0, 130)}{review.body.length > 130 ? "…" : ""}</small>
          <small>{review.source} · {review.mediaCount} media · {review.responseCount} responses · {review.livingUpdateCount} updates</small></td>
        <td>{review.reviewer}<small>{review.business} · {review.category}</small></td>
        <td><span className="customer-rating"><Star size={14} fill="currentColor" /> {review.rating}</span></td>
        <td>{review.verificationStatus || "—"}</td>
        <td><Status value={review.status} />{review.reported && <small>Active report</small>}</td>
        <td>{dateLabel(review.createdAt)}</td>
      </tr>)}</tbody>
    </table></div>}
    <Pagination page={page} pagination={result?.pagination ?? null} onChange={setPage} />
  </section>;
}

export function ModerationManagement() {
  const [cases, setCases] = useState<ModerationCase[]>([]);
  const [stats, setStats] = useState<Record<string, number>>({});
  const [categories, setCategories] = useState<{ category_key: string; label: string }[]>([]);
  const [pagination, setPagination] = useState<PageResult | null>(null);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const [category, setCategory] = useState("");
  const [query, setQuery] = useState("");
  const [assignees, setAssignees] = useState<Record<number, string>>({});
  const [decisionDrafts, setDecisionDrafts] = useState<Record<number, CaseDecisionDraft>>({});
  const [manualCase, setManualCase] = useState<ManualCaseDraft>({
    source: "business", targetType: "review", targetId: "", categoryKey: "", evidence: "",
  });
  const [savingDecision, setSavingDecision] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const loadQueue = useCallback(async () => {
    setLoading(true); setError("");
    const params = new URLSearchParams({ page: String(page), pageSize: "25" });
    if (status) params.set("status", status);
    if (category) params.set("category", category);
    if (query.trim()) params.set("q", query.trim());
    try {
      const result = await responseJson<{
        cases: ModerationCase[];
        stats: Record<string, number>;
        categories: { category_key: string; label: string }[];
        pagination: PageResult;
      }>(await fetch(`/api/admin/moderation/cases?${params}`, { cache: "no-store" }));
      setCases(result.cases); setStats(result.stats); setCategories(result.categories); setPagination(result.pagination);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to load moderation cases.");
    } finally { setLoading(false); }
  }, [category, page, query, status]);
  useEffect(() => { void loadQueue(); }, [loadQueue]);

  async function saveAssignment(item: ModerationCase) {
    setError(""); setNotice("");
    try {
      await responseJson(await fetch("/api/admin/moderation/cases", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ caseId: String(item.id), assigneeUserId: assignees[item.id]?.trim() || null }),
      }));
      setNotice(`Assignment updated for case ${item.id}.`);
      await loadQueue();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to update assignment.");
    }
  }

  function updateDecision(item: ModerationCase, changes: Partial<CaseDecisionDraft>) {
    setDecisionDrafts((current) => ({
      ...current,
      [item.id]: { ...(current[item.id] || { action: "retain", reason: "", publicExplanation: "" }), ...changes },
    }));
  }

  async function recordCaseDecision(item: ModerationCase) {
    const draft = decisionDrafts[item.id] || { action: "retain", reason: "", publicExplanation: "" };
    if (["restrict", "remove", "restore"].includes(draft.action)
        && !window.confirm(`Confirm ${draft.action} for ${item.target_type} ${item.target_id}?`)) return;
    setSavingDecision(item.id); setError(""); setNotice("");
    try {
      const result = await responseJson<{ businessOwnerNotified: boolean; publicExplanationPublished: boolean }>(
        await fetch(`/api/admin/moderation/cases/${item.id}/decision`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: draft.action,
            reason: draft.reason,
            publicExplanation: draft.publicExplanation,
          }),
        }),
      );
      setNotice(result.businessOwnerNotified
        ? `Decision recorded. The business workspace was notified${result.publicExplanationPublished ? " and the public explanation is available." : "."}`
        : `Decision recorded. No consumer notification was sent${result.publicExplanationPublished ? "; the public explanation is available." : "."}`);
      await loadQueue();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to record the moderation decision.");
    } finally { setSavingDecision(null); }
  }

  async function createManualCase(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(""); setNotice("");
    try {
      await responseJson(await fetch("/api/admin/moderation/cases", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...manualCase,
          indicator: "manual",
        }),
      }));
      setManualCase((current) => ({ ...current, targetId: "", evidence: "" }));
      setNotice("Investigation case created.");
      await loadQueue();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to create the investigation case.");
    }
  }

  return <section className="customer-module">
    <header className="business-page-heading">
      <div><p className="eyebrow">Trust & safety</p><h1>Moderation queue</h1>
        <p>Investigate reported and rule-indicated content. Indicators are not proof and never automatically suspend accounts.</p></div>
    </header>
    <nav className="business-heading-actions" aria-label="Moderation administration">
      <Link className="button-secondary" href="/admin/moderation">Case queue</Link>
      <Link className="button-secondary" href="/admin/moderation/analytics">Analytics</Link>
      <Link className="button-secondary" href="/admin/moderation/policies">Policies & templates</Link>
    </nav>
    {error && <div className="business-state error-state" role="alert">{error}</div>}
    {notice && <div className="business-state success-state" role="status">{notice}</div>}
    <div className="review-stats-grid">
      {["pending", "under_review", "escalated", "completed"].map((key) => <article className="business-panel" key={key}>
        <span>{key.replaceAll("_", " ")}</span><strong>{Number(stats[key] || 0).toLocaleString()}</strong>
      </article>)}
    </div>
    <div className="business-filters">
      <label className="business-search"><Search size={16} aria-hidden="true" /><span className="visually-hidden">Search moderation cases</span>
        <input value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} placeholder="Search review, reporter or case ID" /></label>
      <select aria-label="Case status" value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }}>
        <option value="">Open cases</option><option value="pending">Pending</option><option value="under_review">Under review</option>
        <option value="escalated">Escalated</option><option value="completed">Completed</option>
      </select>
      <select aria-label="Report category" value={category} onChange={(event) => { setCategory(event.target.value); setPage(1); }}>
        <option value="">All categories</option>{categories.map((item) => <option key={item.category_key} value={item.category_key}>{item.label}</option>)}
      </select>
    </div>
    <form className="customer-note-form" onSubmit={(event) => void createManualCase(event)}>
      <h2>Open a manual investigation</h2>
      <div className="business-filters">
        <label>Source<select value={manualCase.source} onChange={(event) => setManualCase({
          ...manualCase,
          source: event.target.value as ManualCaseDraft["source"],
          targetType: event.target.value === "consumer" && manualCase.targetType !== "review" ? "review" : manualCase.targetType,
        })}><option value="business">Business</option><option value="consumer">Consumer</option></select></label>
        <label>Content type<select value={manualCase.targetType} onChange={(event) => setManualCase({ ...manualCase, targetType: event.target.value as ManualCaseDraft["targetType"] })}>
          <option value="review">Review</option>
          {manualCase.source === "business" && <><option value="response">Business response</option><option value="media">Review photo or video</option><option value="question">Question</option><option value="answer">Answer</option></>}
        </select></label>
        <label>Content ID<input required inputMode="numeric" pattern="[0-9]+" value={manualCase.targetId} onChange={(event) => setManualCase({ ...manualCase, targetId: event.target.value })} /></label>
        <label>Category<select required value={manualCase.categoryKey} onChange={(event) => setManualCase({ ...manualCase, categoryKey: event.target.value })}>
          <option value="">Choose category</option>{categories.map((item) => <option key={item.category_key} value={item.category_key}>{item.label}</option>)}
        </select></label>
      </div>
      <label>Investigation evidence<textarea required minLength={5} maxLength={5000} value={manualCase.evidence} onChange={(event) => setManualCase({ ...manualCase, evidence: event.target.value })} /></label>
      <button className="button-secondary" disabled={!manualCase.categoryKey}>Create case</button>
    </form>
    {loading && <p className="business-loading" role="status">Loading moderation cases…</p>}
    {!loading && !cases.length && <div className="business-state"><ShieldAlert size={20} /> No moderation cases match these filters.</div>}
    <div className="review-case-list">{cases.map((item) => <article className="business-panel review-case" key={item.id}>
      <header><div><p className="eyebrow">Case {item.id} · {item.review_source} · {item.target_type}</p>
        <h2>{item.review_title || item.category}</h2><p>{item.reviewer} · {item.business_name || "Business unavailable"}</p></div>
        <div className="business-heading-actions"><Status value={item.status} /><Status value={item.priority} /></div></header>
      <p>{item.review_body || "No content text is associated with this target."}</p>
      <dl className="customer-definition-list"><dt>Category</dt><dd>{item.category}</dd><dt>Indicator</dt><dd>{item.indicator}</dd>
        <dt>Reported reason</dt><dd>{item.report_details || item.evidence || "No supporting details submitted."}</dd></dl>
      <div className="business-heading-actions">
        {item.target_type === "review" && <Link className="button-secondary" href={`/admin/reviews/${item.review_source}/${item.target_id}`}>Review details</Link>}
        {item.status !== "completed" && <div className="review-assignment">
          <input value={assignees[item.id] ?? item.assigned_admin_user_id ?? ""} onChange={(event) => setAssignees({ ...assignees, [item.id]: event.target.value })} placeholder="Active admin user ID" aria-label={`Assign case ${item.id}`} />
          <button className="button-secondary" onClick={() => void saveAssignment(item)}>Save assignment</button>
        </div>}
      </div>
      {item.status !== "completed" && <form className="customer-note-form" onSubmit={(event) => { event.preventDefault(); void recordCaseDecision(item); }}>
        <h3>Record decision</h3>
        <label>Action<select value={decisionDrafts[item.id]?.action || "retain"} onChange={(event) => updateDecision(item, { action: event.target.value })}>
          <option value="retain">Retain content</option><option value="dismiss_report">Dismiss report</option>
          <option value="restrict">Restrict content</option><option value="remove">Remove content</option>
          <option value="restore">Restore content</option><option value="escalate">Escalate case</option>
        </select></label>
        <label>Internal decision reason<textarea required minLength={5} maxLength={5000} value={decisionDrafts[item.id]?.reason || ""} onChange={(event) => updateDecision(item, { reason: event.target.value })} /></label>
        {["restrict", "remove"].includes(decisionDrafts[item.id]?.action || "") && <label>Public explanation<textarea required minLength={5} maxLength={2000} value={decisionDrafts[item.id]?.publicExplanation || ""} onChange={(event) => updateDecision(item, { publicExplanation: event.target.value })} /></label>}
        <button className="button-secondary" disabled={savingDecision === item.id}>Record decision</button>
      </form>}
    </article>)}</div>
    <Pagination page={page} pagination={pagination} onChange={setPage} />
    <p className="customer-small-note">Business workspace members receive an in-app notice when a business decision is recorded. Consumer reviews are not linked to customer accounts or contact channels, so proactive customer notifications are not available.</p>
  </section>;
}

export function ModerationAnalytics() {
  const [data, setData] = useState<{
    reportCategories: Record<string, unknown>[];
    resolution: Record<string, unknown>;
    moderatorWorkload: Record<string, unknown>[];
    decisions: Record<string, unknown>[];
    weeklyReports: Record<string, unknown>[];
    summary: { pendingReports: number; removed: number; restored: number };
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    fetch("/api/admin/moderation/analytics", { cache: "no-store" })
      .then(responseJson<typeof data>)
      .then((result) => { if (active) setData(result); })
      .catch((caught: unknown) => { if (active) setError(caught instanceof Error ? caught.message : "Unable to load moderation analytics."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);
  return <section className="customer-module">
    <header className="business-page-heading"><div><p className="eyebrow">Trust & safety</p><h1>Moderation analytics</h1>
      <p>All metrics are calculated from stored reports, cases and immutable decisions.</p></div></header>
    <nav className="business-heading-actions" aria-label="Moderation administration">
      <Link className="button-secondary" href="/admin/moderation">Case queue</Link>
      <Link className="button-secondary" href="/admin/moderation/analytics">Analytics</Link>
      <Link className="button-secondary" href="/admin/moderation/policies">Policies & templates</Link>
    </nav>
    {error && <div className="business-state error-state" role="alert">{error}</div>}
    {loading && <p className="business-loading" role="status">Calculating moderation metrics…</p>}
    {!loading && data && <>
      <div className="review-stats-grid">
        <article className="business-panel"><span>Completed cases</span><strong>{String(data.resolution?.completed_cases ?? 0)}</strong></article>
        <article className="business-panel"><span>Average resolution (minutes)</span><strong>{String(data.resolution?.average_resolution_minutes ?? "—")}</strong></article>
        <article className="business-panel"><span>Pending reports</span><strong>{data.summary.pendingReports}</strong></article>
        <article className="business-panel"><span>Removed / restored</span><strong>{data.summary.removed} / {data.summary.restored}</strong></article>
      </div>
      <div className="customer-details-grid">
        <article className="business-panel"><h2>Reports by category</h2>
          <div className="business-table-wrap"><table className="business-table"><thead><tr><th>Category</th><th>Total</th><th>Open</th></tr></thead>
            <tbody>{data.reportCategories.map((row) => <tr key={String(row.category_key)}><td>{String(row.label)}</td><td>{String(row.report_count)}</td><td>{String(row.open_count)}</td></tr>)}</tbody>
          </table></div>
        </article>
        <article className="business-panel"><h2>Moderator workload</h2>
          {!data.moderatorWorkload.length && <p className="customer-empty">No assigned cases are on record.</p>}
          <div className="business-table-wrap"><table className="business-table"><thead><tr><th>Administrator ID</th><th>Open</th><th>High priority</th></tr></thead>
            <tbody>{data.moderatorWorkload.map((row, index) => <tr key={`${String(row.assigned_admin_user_id)}-${index}`}>
              <td>{String(row.assigned_admin_user_id || "Unassigned")}</td><td>{String(row.open_cases)}</td><td>{String(row.priority_cases)}</td></tr>)}</tbody>
          </table></div>
        </article>
        <article className="business-panel"><h2>Moderation decisions</h2>
          <div className="customer-record-list">{data.decisions.map((row) => <article className="customer-record-item" key={String(row.action)}>
            <strong>{String(row.action).replaceAll("_", " ")}</strong><p>{String(row.total)} total · {String(row.last_30_days)} in last 30 days</p>
          </article>)}</div>
        </article>
        <article className="business-panel"><h2>Weekly reports · last 90 days</h2>
          <div className="customer-record-list">{data.weeklyReports.map((row) => <article className="customer-record-item" key={String(row.week)}>
            <strong>{String(row.week)}</strong><p>{String(row.reports)} reports</p>
          </article>)}</div>
        </article>
      </div>
    </>}
  </section>;
}

interface PolicyData {
  categories: Record<string, unknown>[];
  policies: Record<string, unknown>[];
  reasonTemplates: Record<string, unknown>[];
  canManage: boolean;
}

export function ModerationPolicyManagement() {
  const [data, setData] = useState<PolicyData | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [title, setTitle] = useState("");
  const [policyText, setPolicyText] = useState("");
  const [templateKey, setTemplateKey] = useState("");
  const [templateLabel, setTemplateLabel] = useState("");
  const [templateBody, setTemplateBody] = useState("");

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try { setData(await responseJson<PolicyData>(await fetch("/api/admin/moderation/policies", { cache: "no-store" }))); }
    catch (caught) { setError(caught instanceof Error ? caught.message : "Unable to load moderation policies."); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function mutate(payload: Record<string, unknown>) {
    setSaving(true); setError(""); setNotice("");
    try {
      await responseJson(await fetch("/api/admin/moderation/policies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }));
      setNotice("Moderation policy configuration saved.");
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to save moderation policy.");
    } finally { setSaving(false); }
  }

  return <section className="customer-module">
    <header className="business-page-heading"><div><p className="eyebrow">Trust & safety</p><h1>Moderation policies</h1>
      <p>Versioned guidelines and reason templates help keep decisions consistent and appealable.</p></div></header>
    <nav className="business-heading-actions" aria-label="Moderation administration">
      <Link className="button-secondary" href="/admin/moderation">Case queue</Link>
      <Link className="button-secondary" href="/admin/moderation/analytics">Analytics</Link>
      <Link className="button-secondary" href="/admin/moderation/policies">Policies & templates</Link>
    </nav>
    {error && <div className="business-state error-state" role="alert">{error}</div>}
    {notice && <div className="business-state success-state" role="status">{notice}</div>}
    {loading && <p className="business-loading" role="status">Loading policy versions…</p>}
    {data && <>
      <div className="customer-details-grid">
        <article className="business-panel"><h2>Policy version history</h2>
          <div className="customer-record-list">{data.policies.map((item) => <article className="customer-record-item" key={String(item.id)}>
            <div className="business-heading-actions"><strong>v{String(item.version)} · {String(item.title)}</strong><Status value={String(item.status)} /></div>
            <p>{String(item.policy_text)}</p><small>Created {dateLabel(item.created_at)} · By {String(item.created_by)}</small>
            {data.canManage && item.status === "draft" && <button className="button-secondary" disabled={saving} onClick={() => {
              if (window.confirm(`Activate moderation policy version ${String(item.version)}?`)) void mutate({ operation: "policy.activate", id: String(item.id) });
            }}>Activate version</button>}
          </article>)}</div>
          {data.canManage && <form className="customer-note-form" onSubmit={(event) => {
            event.preventDefault();
            void mutate({ operation: "policy.create", title, policyText });
          }}>
            <h3>Create draft policy version</h3>
            <input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={160} required placeholder="Policy title" />
            <textarea value={policyText} onChange={(event) => setPolicyText(event.target.value)} minLength={20} maxLength={20000} required placeholder="Document moderation principles and guidelines." />
            <button className="button-secondary" disabled={saving}>Create draft</button>
          </form>}
        </article>
        <article className="business-panel"><h2>Report categories</h2>
          <p className="customer-small-note">Categories already used by reports are retained as history; changing a label does not rewrite old decisions.</p>
          <div className="customer-record-list">{data.categories.map((item) => <article className="customer-record-item" key={String(item.category_key)}>
            <strong>{String(item.label)}</strong><p>{String(item.guideline_reference || "No guideline reference set.")}</p>
            <Status value={item.active ? "active" : "archived"} />
            {data.canManage && <button className="button-secondary" disabled={saving} onClick={() => {
              const label = window.prompt("Category label", String(item.label));
              if (label === null) return;
              const guidelineReference = window.prompt("Guideline reference", String(item.guideline_reference || ""));
              if (guidelineReference === null) return;
              void mutate({ operation: "category.update", categoryKey: item.category_key, label, guidelineReference, active: item.active });
            }}>Edit label / guideline</button>}
          </article>)}</div>
        </article>
      </div>
      <article className="business-panel"><h2>Standard moderation reasons</h2>
        <div className="customer-details-grid">{data.reasonTemplates.map((item) => <article className="customer-record-item" key={String(item.template_key)}>
          <strong>{String(item.label)}</strong><p>{String(item.body)}</p><Status value={item.active ? "active" : "archived"} />
        </article>)}</div>
        {data.canManage && <form className="customer-note-form" onSubmit={(event) => {
          event.preventDefault();
          void mutate({ operation: "template.upsert", templateKey, label: templateLabel, body: templateBody, active: true });
          setTemplateKey(""); setTemplateLabel(""); setTemplateBody("");
        }}>
          <h3>Add or update a reason template</h3>
          <input value={templateKey} onChange={(event) => setTemplateKey(event.target.value)} pattern="[a-z0-9_]{2,80}" required placeholder="template_key" />
          <input value={templateLabel} onChange={(event) => setTemplateLabel(event.target.value)} maxLength={160} required placeholder="Template label" />
          <textarea value={templateBody} onChange={(event) => setTemplateBody(event.target.value)} minLength={5} maxLength={2000} required placeholder="Standard reason text" />
          <button className="button-secondary" disabled={saving}>Save template</button>
        </form>}
      </article>
    </>}
  </section>;
}
