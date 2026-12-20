"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import type { AnalyticsReportKey, PlatformAnalytics } from "@/lib/admin/platform-analytics";

type View = "overview" | "reports";
type SavedReport = {
  id: string;
  name: string;
  report_key: AnalyticsReportKey;
  filters: { from: string; to: string };
  updated_at: string;
};
type ReportRun = {
  id: string;
  report_key: AnalyticsReportKey;
  output_format: "csv" | "print";
  record_count: number;
  filters: { from: string; to: string };
  created_at: string;
};
type FinanceSnapshotData = {
  recurring: Array<{
    currency: string;
    mrr_minor: string;
    arr_minor: string;
    active_paid_subscriptions: number;
  }>;
  recorded: Array<{
    currency: string;
    collected_minor: string;
    refunded_minor: string;
    net_collected_minor: string;
    outstanding_minor: string;
  }>;
  subscriptionActivity: {
    active_trials: number;
    past_due_subscriptions: number;
    cancelled_subscriptions: number;
  };
  churn: {
    churn_rate_percent: string | null;
    tracking_started_at: string | null;
  };
  paymentIntegration: { configured: boolean; note: string };
};

const reportOptions: Array<{ key: AnalyticsReportKey; label: string }> = [
  { key: "platform", label: "Platform overview" },
  { key: "customers", label: "Customer report" },
  { key: "businesses", label: "Business report" },
  { key: "reviews", label: "Review report" },
  { key: "trust_safety", label: "Trust & safety report" },
  { key: "operations", label: "Operations report" },
];

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init });
  const body: unknown = await response.json();
  if (!response.ok) {
    const message = typeof body === "object" && body !== null && "error" in body
      ? String((body as { error: unknown }).error)
      : "The request could not be completed.";
    throw new Error(message);
  }
  return body as T;
}

function metricValue(value: number | string | null): string {
  if (value === null) return "Unavailable";
  return typeof value === "number" ? new Intl.NumberFormat("en").format(value) : value;
}

function MetricCard({
  label,
  value,
  note,
  sampleSize,
}: {
  label: string;
  value: number | string | null;
  note?: string;
  sampleSize?: number | null;
}) {
  return (
    <article className="finance-metric">
      <span>{label}</span>
      <strong>{metricValue(value)}</strong>
      {sampleSize !== undefined && sampleSize !== null && (
        <small>Sample: {metricValue(sampleSize)}</small>
      )}
      {note && <small>{note}</small>}
    </article>
  );
}

function MetricSection({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="finance-panel">
      <div className="finance-panel-heading"><h2>{title}</h2></div>
      <div className="finance-metrics">{children}</div>
    </section>
  );
}

function FinanceSnapshot({ range }: { range: { from: string; to: string } }) {
  const [data, setData] = useState<FinanceSnapshotData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    const params = new URLSearchParams({ ...range, view: "overview" });
    void requestJson<FinanceSnapshotData>(`/api/admin/finance?${params}`)
      .then((result) => { if (active) setData(result); })
      .catch((loadError: unknown) => {
        if (active) setError(loadError instanceof Error ? loadError.message : "Unable to load Finance metrics.");
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [range]);

  function amount(minor: string, currency: string): string {
    const value = Number(minor);
    return Number.isFinite(value)
      ? new Intl.NumberFormat("en-IN", { style: "currency", currency }).format(value / 100)
      : "Unavailable";
  }

  return (
    <section className="finance-panel">
      <div className="finance-panel-heading">
        <div><h2>Revenue and subscriptions</h2><p>Uses the existing Finance calculations for this range.</p></div>
      </div>
      {loading && <p className="finance-empty" role="status">Loading Finance metrics...</p>}
      {error && <p className="finance-empty" role="alert">{error}</p>}
      {!loading && !error && data && (
        <>
          <div className="finance-grid">
            <section className="finance-panel">
              <div className="finance-panel-heading"><h3>Projected recurring revenue</h3></div>
              {data.recurring.length === 0
                ? <p className="finance-empty">No active paid subscriptions are recorded.</p>
                : <div className="business-table-wrap"><table className="business-table">
                  <thead><tr><th>Currency</th><th>MRR estimate</th><th>ARR estimate</th><th>Active paid plans</th></tr></thead>
                  <tbody>{data.recurring.map((row) => <tr key={row.currency}>
                    <td>{row.currency}</td><td>{amount(row.mrr_minor, row.currency)}</td>
                    <td>{amount(row.arr_minor, row.currency)}</td><td>{row.active_paid_subscriptions}</td>
                  </tr>)}</tbody>
                </table></div>}
            </section>
            <section className="finance-panel">
              <div className="finance-panel-heading"><h3>Recorded collections</h3></div>
              {data.recorded.length === 0
                ? <p className="finance-empty">No recorded billing activity in this range.</p>
                : <div className="business-table-wrap"><table className="business-table">
                  <thead><tr><th>Currency</th><th>Collected</th><th>Refunded</th><th>Net collected</th><th>Outstanding</th></tr></thead>
                  <tbody>{data.recorded.map((row) => <tr key={row.currency}>
                    <td>{row.currency}</td><td>{amount(row.collected_minor, row.currency)}</td>
                    <td>{amount(row.refunded_minor, row.currency)}</td>
                    <td>{amount(row.net_collected_minor, row.currency)}</td>
                    <td>{amount(row.outstanding_minor, row.currency)}</td>
                  </tr>)}</tbody>
                </table></div>}
            </section>
          </div>
          <p className="finance-note">
            MRR/ARR are plan-based estimates, not collections. Trials: {data.subscriptionActivity.active_trials};
            {" "}past due: {data.subscriptionActivity.past_due_subscriptions};
            {" "}cancelled: {data.subscriptionActivity.cancelled_subscriptions};
            {" "}churn: {data.churn.churn_rate_percent === null ? "unavailable" : `${data.churn.churn_rate_percent}%`}.
            {" "}{data.paymentIntegration.note}
          </p>
        </>
      )}
    </section>
  );
}

function reportRows(data: PlatformAnalytics, reportKey: AnalyticsReportKey) {
  const rows: Array<{ metric: string; value: number | string | null; sampleSize: number | null; coverage: string }> = [];
  const add = (prefix: string, group: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(group)) {
      if (value && typeof value === "object" && "value" in value) {
        const item = value as { value: number | null; sampleSize: number | null; coverage: string };
        rows.push({ metric: `${prefix}.${key}`, value: item.value, sampleSize: item.sampleSize, coverage: item.coverage });
      } else if (typeof value === "number" || value === null) {
        rows.push({ metric: `${prefix}.${key}`, value, sampleSize: null, coverage: value === null ? "unavailable" : "complete" });
      }
    }
  };
  if (reportKey === "platform" || reportKey === "customers") add("customers", data.metrics.customers);
  if (reportKey === "platform" || reportKey === "businesses") {
    add("businesses", data.metrics.businesses);
    add("catalogue", data.metrics.catalogue);
  }
  if (reportKey === "platform" || reportKey === "reviews") add("reviews", data.metrics.reviews);
  if (reportKey === "platform" || reportKey === "trust_safety") add("trustAndSafety", data.metrics.trustAndSafety);
  if (reportKey === "platform" || reportKey === "operations") add("operations", data.metrics.operations);
  for (const [key, comparison] of Object.entries(data.comparisons)) {
    if (reportKey !== "platform" &&
        !((reportKey === "customers" && key === "customersNew") ||
          (reportKey === "businesses" && key === "businessesNew") ||
          (reportKey === "reviews" && key === "reviewsNew"))) continue;
    rows.push({ metric: `${key}.current`, value: comparison.current, sampleSize: comparison.current, coverage: "complete" });
    rows.push({ metric: `${key}.previous`, value: comparison.previous, sampleSize: comparison.previous, coverage: "complete" });
  }
  return rows;
}

export function PlatformAnalytics({
  canExport,
  canReadReports,
  canManageReports,
  canReadFinance,
  canExportFinance,
  initialRange,
}: {
  canExport: boolean;
  canReadReports: boolean;
  canManageReports: boolean;
  canReadFinance: boolean;
  canExportFinance: boolean;
  initialRange: { from: string; to: string };
}) {
  const [view, setView] = useState<View>("overview");
  const [from, setFrom] = useState(initialRange.from);
  const [to, setTo] = useState(initialRange.to);
  const [appliedRange, setAppliedRange] = useState(initialRange);
  const [data, setData] = useState<PlatformAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reportKey, setReportKey] = useState<AnalyticsReportKey>("platform");
  const [reportName, setReportName] = useState("");
  const [savedReports, setSavedReports] = useState<SavedReport[]>([]);
  const [reportRuns, setReportRuns] = useState<ReportRun[]>([]);
  const [reportsLoading, setReportsLoading] = useState(false);
  const [reportsError, setReportsError] = useState("");
  const [reportMessage, setReportMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [printing, setPrinting] = useState(false);

  const loadReports = useCallback(async () => {
    if (!canReadReports) return;
    try {
      const [saved, history] = await Promise.all([
        requestJson<{ saved: SavedReport[] }>("/api/admin/analytics?view=saved"),
        requestJson<{ history: ReportRun[] }>("/api/admin/analytics?view=history"),
      ]);
      setSavedReports(saved.saved);
      setReportRuns(history.history);
    } catch (loadError) {
      setReportsError(loadError instanceof Error ? loadError.message : "Unable to load report history.");
    } finally {
      setReportsLoading(false);
    }
  }, [canReadReports]);

  useEffect(() => {
    let active = true;
    const params = new URLSearchParams(appliedRange);
    void requestJson<PlatformAnalytics>(`/api/admin/analytics?${params}`)
      .then((result) => {
        if (active) setData(result);
      })
      .catch((loadError: unknown) => {
        if (active) setError(loadError instanceof Error ? loadError.message : "Unable to load platform analytics.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [appliedRange]);
  useEffect(() => {
    if (!printing) return;
    const resetPrinting = () => setPrinting(false);
    window.addEventListener("afterprint", resetPrinting);
    return () => window.removeEventListener("afterprint", resetPrinting);
  }, [printing]);

  function applyRange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!from || !to || from > to) {
      setError("Choose a valid date range with the start date on or before the end date.");
      return;
    }
    setLoading(true);
    setError("");
    setAppliedRange({ from, to });
  }

  async function saveReport() {
    setSaving(true);
    setReportMessage("");
    setReportsError("");
    try {
      await requestJson("/api/admin/analytics", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save",
          name: reportName,
          reportKey,
          filters: appliedRange,
        }),
      });
      setReportName("");
      setReportMessage("Report configuration saved.");
      setReportsLoading(true);
      await loadReports();
    } catch (saveError) {
      setReportsError(saveError instanceof Error ? saveError.message : "Unable to save this report.");
    } finally {
      setSaving(false);
    }
  }

  async function printReport() {
    setReportMessage("");
    setReportsError("");
    try {
      await requestJson("/api/admin/analytics", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "generate",
          reportKey,
          format: "print",
          filters: appliedRange,
        }),
      });
      setReportsLoading(true);
      await loadReports();
      setPrinting(true);
      window.setTimeout(() => window.print(), 50);
    } catch (printError) {
      setReportsError(printError instanceof Error ? printError.message : "Unable to prepare the printable report.");
    }
  }

  function selectSavedReport(report: SavedReport) {
    setReportKey(report.report_key);
    setFrom(report.filters.from);
    setTo(report.filters.to);
    setLoading(true);
    setError("");
    setAppliedRange(report.filters);
    setView("overview");
  }

  const reportUrl = `/api/admin/analytics?format=csv&report=${encodeURIComponent(reportKey)}&from=${encodeURIComponent(appliedRange.from)}&to=${encodeURIComponent(appliedRange.to)}`;
  const printableRows = data ? reportRows(data, reportKey) : [];
  const comparisonLabel = data
    ? `${data.range.previousFrom} to ${data.range.previousTo}`
    : "Previous period";

  return (
    <section className="finance-module platform-analytics">
      <header className="finance-heading">
        <div>
          <p className="eyebrow">Platform reporting</p>
          <h1>Platform Analytics</h1>
          <p>Database-backed measures with explicit coverage and period comparisons.</p>
        </div>
        {canReadFinance && (
          <Link className="button button-secondary" href="/admin/finance">
            Open Finance analytics
          </Link>
        )}
      </header>

      <nav className="finance-tabs" aria-label="Analytics sections">
        <button type="button" aria-current={view === "overview" ? "page" : undefined} onClick={() => setView("overview")}>
          Overview
        </button>
        {canReadReports && (
          <button type="button" aria-current={view === "reports" ? "page" : undefined} onClick={() => {
            setReportsError("");
            setReportsLoading(true);
            setView("reports");
            void loadReports();
          }}>
            Reports Centre
          </button>
        )}
      </nav>

      <form className="finance-period" onSubmit={applyRange}>
        <label>From <input type="date" value={from} max={to} onChange={(event) => setFrom(event.target.value)} required /></label>
        <label>To <input type="date" value={to} min={from} onChange={(event) => setTo(event.target.value)} required /></label>
        <button className="button button-primary" type="submit">Apply range</button>
      </form>

      {view === "overview" && (
        <>
          {loading && <div className="finance-empty" role="status">Loading platform metrics…</div>}
          {error && <div className="finance-empty" role="alert">{error}</div>}
          {!loading && !error && data && (
            <>
              <p className="finance-note">
                Current period: {data.range.from}–{data.range.to}. Previous period: {comparisonLabel}.
                Counts use UTC calendar days. Reports contain aggregate metrics only.
              </p>
              <div className="finance-grid">
                <MetricSection title="Customers">
                  <MetricCard label="Registered consumer profiles" value={data.metrics.customers.registered.value} />
                  <MetricCard label="New registrations" value={data.metrics.customers.newRegistrations.value} note={`Previous period: ${metricValue(data.comparisons.customersNew.previous)}`} />
                  <MetricCard label="Active reviewers" value={data.metrics.customers.activeReviewers.value} note="Linked consumer accounts with published reviews in this range" sampleSize={data.metrics.customers.activeReviewers.sampleSize} />
                  <MetricCard label="Repeat reviewers" value={data.metrics.customers.repeatReviewers.value} note="Linked consumer accounts with multiple published reviews" sampleSize={data.metrics.customers.repeatReviewers.sampleSize} />
                </MetricSection>
                <MetricSection title="Businesses and catalogue">
                  <MetricCard label="Registered workspaces" value={data.metrics.businesses.registered.value} />
                  <MetricCard label="Active workspaces" value={data.metrics.businesses.active.value} />
                  <MetricCard label="Inactive workspaces" value={data.metrics.businesses.inactive.value} />
                  <MetricCard label="Verified businesses" value={data.metrics.businesses.verified.value} />
                  <MetricCard label="Unverified businesses" value={data.metrics.businesses.unverified.value} />
                  <MetricCard label="New registrations" value={data.metrics.businesses.newRegistrations.value} note={`Previous period: ${metricValue(data.comparisons.businessesNew.previous)}`} />
                  <MetricCard label="Business claims" value={data.metrics.businesses.claims.value} />
                  <MetricCard label="Verification requests" value={data.metrics.businesses.verifications.value} />
                  <MetricCard label="Active products" value={data.metrics.catalogue.products.value} />
                  <MetricCard label="Active services" value={data.metrics.catalogue.services.value} />
                </MetricSection>
                <MetricSection title="Reviews and responses">
                  <MetricCard label="Published reviews" value={data.metrics.reviews.published.value} note="Consumer and business source records; not deduplicated" sampleSize={data.metrics.reviews.published.sampleSize} />
                  <MetricCard label="Consumer reviews" value={data.metrics.reviews.consumerPublished.value} />
                  <MetricCard label="Business reviews" value={data.metrics.reviews.businessPublished.value} />
                  <MetricCard label="New published reviews" value={data.metrics.reviews.newPublished.value} note={`Previous period: ${metricValue(data.comparisons.reviewsNew.previous)}`} />
                  <MetricCard label="Product reviews in range" value={data.metrics.reviews.productPublished.value} />
                  <MetricCard label="Service reviews in range" value={data.metrics.reviews.servicePublished.value} />
                  <MetricCard label="Verified published reviews" value={data.metrics.reviews.verifiedPublished.value} sampleSize={data.metrics.reviews.verifiedPublished.sampleSize} />
                  <MetricCard label="Business reviews with replies" value={data.metrics.reviews.respondedBusinessReviews.value} sampleSize={data.metrics.reviews.respondedBusinessReviews.sampleSize} />
                  <MetricCard label="Business review response rate" value={data.metrics.reviews.businessResponseRatePercent === null ? null : `${data.metrics.reviews.businessResponseRatePercent}%`} sampleSize={data.metrics.reviews.respondedBusinessReviews.sampleSize} note={data.metrics.reviews.businessResponseRatePercent === null ? "No published business reviews in this period" : "Based on published business reviews in this period"} />
                </MetricSection>
                <MetricSection title="Trust, safety, and operations">
                  <MetricCard label="Open review reports" value={data.metrics.trustAndSafety.reportedReviews.value} />
                  <MetricCard label="Open disputes" value={data.metrics.trustAndSafety.openDisputes.value} />
                  <MetricCard label="Review records created in range" value={data.metrics.trustAndSafety.reviewRecordsCreated.value} note="Consumer and business review sources" />
                  <MetricCard label="Approvals in range" value={data.metrics.trustAndSafety.approvedVerifications.value} />
                  <MetricCard label="Rejections in range" value={data.metrics.trustAndSafety.rejectedVerifications.value} />
                  <MetricCard label="All support tickets" value={data.metrics.operations.supportTickets.value} />
                  <MetricCard label="Unresolved support tickets" value={data.metrics.operations.unresolvedSupportTickets.value} />
                  <MetricCard label="Overdue support tickets" value={data.metrics.operations.overdueSupportTickets.value} />
                  <MetricCard label="All customer issue cases" value={data.metrics.operations.customerIssueCases.value} />
                  <MetricCard label="Unresolved customer issues" value={data.metrics.operations.unresolvedCustomerIssueCases.value} />
                  <MetricCard label="Resolved customer issues" value={data.metrics.operations.resolvedCustomerIssueCases.value} />
                  <MetricCard label="Customer-confirmed issues" value={data.metrics.operations.customerConfirmedIssues.value} />
                  <MetricCard label="In-app notifications generated" value={data.metrics.operations.notificationsGenerated.value} />
                  <MetricCard label="In-app notifications read" value={data.metrics.operations.notificationsRead.value} sampleSize={data.metrics.operations.notificationsRead.sampleSize} />
                </MetricSection>
              </div>

              {canReadFinance && <FinanceSnapshot key={`${appliedRange.from}:${appliedRange.to}`} range={appliedRange} />}

              <section className="finance-panel">
                <div className="finance-panel-heading">
                  <div><h2>Registration and review trends</h2><p>Daily database records in the selected UTC range.</p></div>
                </div>
                {data.trends.every((point) => point.customers === 0 && point.businesses === 0 && point.reviews === 0)
                  ? <p className="finance-empty">No registrations or published reviews in this period.</p>
                  : (
                    <div className="business-table-wrap">
                      <table className="business-table">
                        <thead><tr><th>Date</th><th>Customers</th><th>Businesses</th><th>Reviews</th></tr></thead>
                        <tbody>{data.trends.slice(-14).map((point) => (
                          <tr key={point.date}><td>{point.date}</td><td>{point.customers}</td><td>{point.businesses}</td><td>{point.reviews}</td></tr>
                        ))}</tbody>
                      </table>
                    </div>
                  )}
              </section>

              <div className="finance-grid platform-analytics-breakdowns">
                <section className="finance-panel">
                  <div className="finance-panel-heading"><h2>Ratings</h2></div>
                  {data.ratings.length === 0
                    ? <p className="finance-empty">No published review ratings are available.</p>
                    : <div className="business-table-wrap"><table className="business-table"><thead><tr><th>Rating</th><th>Reviews</th></tr></thead><tbody>{data.ratings.map((row) => <tr key={row.rating}><td>{row.rating}</td><td>{row.count}</td></tr>)}</tbody></table></div>}
                </section>
                <section className="finance-panel">
                  <div className="finance-panel-heading"><h2>Reviews by category</h2></div>
                  {data.reviewCategories.length === 0
                    ? <p className="finance-empty">No published review categories are available.</p>
                    : <div className="business-table-wrap"><table className="business-table"><thead><tr><th>Category</th><th>Reviews</th></tr></thead><tbody>{data.reviewCategories.map((row) => <tr key={row.category}><td>{row.category}</td><td>{row.count}</td></tr>)}</tbody></table></div>}
                </section>
                <section className="finance-panel">
                  <div className="finance-panel-heading"><h2>Listings by category</h2></div>
                  {data.businessCategories.length === 0
                    ? <p className="finance-empty">No business categories are available.</p>
                    : <div className="business-table-wrap"><table className="business-table"><thead><tr><th>Category</th><th>Listings</th></tr></thead><tbody>{data.businessCategories.map((row) => <tr key={row.category}><td>{row.category}</td><td>{row.count}</td></tr>)}</tbody></table></div>}
                </section>
              </div>

              <section className="finance-panel">
                <div className="finance-panel-heading"><h2>Metric coverage and limitations</h2></div>
                <ul className="analytics-notes">{data.notes.map((note) => <li key={note}>{note}</li>)}</ul>
              </section>
            </>
          )}
        </>
      )}

      {view === "reports" && canReadReports && (
        <section className="finance-grid analytics-reports">
          <section className="finance-panel">
            <div className="finance-panel-heading">
              <div><h2>Reports Centre</h2><p>Save aggregate report filters, export CSV, or prepare a printable report.</p></div>
            </div>
            <label className="analytics-report-field">
              Report
              <select value={reportKey} onChange={(event) => setReportKey(event.target.value as AnalyticsReportKey)}>
                {reportOptions.map((option) => <option key={option.key} value={option.key}>{option.label}</option>)}
              </select>
            </label>
            {canManageReports && (
              <div className="analytics-report-actions">
                <label className="analytics-report-field">Configuration name
                  <input value={reportName} maxLength={100} onChange={(event) => setReportName(event.target.value)} placeholder="e.g. Monthly review report" />
                </label>
                <button className="button button-primary" type="button" disabled={saving || !reportName.trim()} onClick={() => void saveReport()}>
                  {saving ? "Saving…" : "Save configuration"}
                </button>
              </div>
            )}
            <div className="analytics-report-actions">
              {canExport && <a className="button button-secondary" href={reportUrl}>Export CSV</a>}
              {canManageReports && <button className="button button-secondary" type="button" disabled={!data || loading} onClick={() => void printReport()}>Prepare printable report</button>}
            </div>
            {reportMessage && <p className="finance-note" role="status">{reportMessage}</p>}
            {reportsError && <p className="finance-empty" role="alert">{reportsError}</p>}
            <p className="finance-note">
              Scheduled report execution and external delivery are not enabled. CSV contains aggregate metrics, never customer or business contact details.
            </p>
          </section>
          {canReadFinance && (
            <section className="finance-panel">
              <div className="finance-panel-heading">
                <div><h2>Finance report</h2><p>Finance metrics and billing exports stay in the existing Finance module.</p></div>
              </div>
              <div className="analytics-report-actions">
                <Link className="button button-secondary" href="/admin/finance">Open Finance analytics</Link>
                {canExportFinance && <a className="button button-secondary" href="/api/admin/finance?view=export">Export billing records</a>}
              </div>
              <p className="finance-note">Billing exports use Finance permissions and are written to the Admin audit log.</p>
            </section>
          )}
          <section className="finance-panel">
            <div className="finance-panel-heading"><h2>Saved configurations</h2></div>
            {reportsLoading ? <p className="finance-empty" role="status">Loading saved reports…</p>
              : savedReports.length === 0 ? <p className="finance-empty">No saved report configurations.</p>
                : <div className="analytics-report-list">{savedReports.map((report) => (
                  <button type="button" key={report.id} onClick={() => selectSavedReport(report)}>
                    <strong>{report.name}</strong><span>{reportOptions.find((option) => option.key === report.report_key)?.label}</span>
                    <small>{report.filters.from} to {report.filters.to}</small>
                  </button>
                ))}</div>}
          </section>
          <section className="finance-panel analytics-history">
            <div className="finance-panel-heading"><h2>Report generation history</h2></div>
            {reportsLoading ? <p className="finance-empty" role="status">Loading report history…</p>
              : reportRuns.length === 0 ? <p className="finance-empty">No reports have been generated.</p>
                : <div className="business-table-wrap"><table className="business-table"><thead><tr><th>Report</th><th>Format</th><th>Rows</th><th>Period</th><th>Generated</th></tr></thead>
                  <tbody>{reportRuns.map((run) => (
                    <tr key={run.id}>
                      <td>{reportOptions.find((option) => option.key === run.report_key)?.label}</td>
                      <td>{run.output_format}</td><td>{run.record_count}</td>
                      <td>{run.filters.from}–{run.filters.to}</td><td>{new Date(run.created_at).toLocaleString()}</td>
                    </tr>
                  ))}</tbody></table></div>}
          </section>
        </section>
      )}

      {printing && data && (
        <section className="analytics-print">
          <p className="eyebrow">VERITY Super Admin</p>
          <h1>{reportOptions.find((option) => option.key === reportKey)?.label}</h1>
          <p>Period: {appliedRange.from} to {appliedRange.to}</p>
          <table>
            <thead><tr><th>Metric</th><th>Value</th><th>Sample size</th><th>Coverage</th></tr></thead>
            <tbody>{printableRows.map((row) => (
              <tr key={row.metric}>
                <td>{row.metric}</td><td>{metricValue(row.value)}</td>
                <td>{metricValue(row.sampleSize)}</td><td>{row.coverage}</td>
              </tr>
            ))}</tbody>
          </table>
          <ul>{data.notes.map((note) => <li key={note}>{note}</li>)}</ul>
        </section>
      )}
    </section>
  );
}
