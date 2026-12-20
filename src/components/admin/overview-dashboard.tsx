"use client";

import Link from "next/link";
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Building2,
  CheckCircle2,
  ClipboardCheck,
  CreditCard,
  FileText,
  MessageSquareText,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Star,
  Users,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { DashboardMetric, OverviewData } from "@/lib/admin/overview";
import { getPreviewOverview } from "@/lib/admin/preview-data";

type Preset = 7 | 30 | 90;

function initialRange(): { from: string; to: string } {
  const end = new Date();
  end.setHours(0, 0, 0, 0);
  const start = new Date(end);
  start.setDate(start.getDate() - 29);
  return {
    from: localDate(start),
    to: localDate(end),
  };
}

function applyPreset(days: Preset): { from: string; to: string } {
  const end = new Date();
  end.setHours(0, 0, 0, 0);
  const start = new Date(end);
  start.setDate(start.getDate() - (days - 1));
  return {
    from: localDate(start),
    to: localDate(end),
  };
}

function localDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function metricText(value: DashboardMetric): string {
  return value.value === null ? "Not tracked" : value.value.toLocaleString("en-IN");
}

function formatCurrency(minor: string, currency: string): string {
  const amount = Number(minor) / 100;
  try {
    return new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toLocaleString("en-IN")}`;
  }
}

function MetricCard({
  label,
  value,
  icon: Icon,
  href,
  preview,
}: {
  label: string;
  value: DashboardMetric;
  icon: typeof Building2;
  href: string;
  preview: boolean;
}) {
  const content = (
    <>
      <span className="metric-icon"><Icon size={17} aria-hidden="true" /></span>
      <span className="metric-label">{label}</span>
      <strong className={value.value === null ? "metric-value unavailable" : "metric-value"}>
        {metricText(value)}
      </strong>
      {value.state === "partial" && <span className="metric-footnote">Partial sources</span>}
      {value.note && <span className="metric-footnote">{value.note}</span>}
    </>
  );
  return (
    <Link className="metric-card" href={preview ? "/preview" : href} title={value.note}>
      {content}
      <ArrowUpRight className="metric-open" size={15} aria-hidden="true" />
    </Link>
  );
}

function PriorityItem({
  title,
  detail,
  count,
  href,
  preview,
}: {
  title: string;
  detail: string;
  count: DashboardMetric;
  href: string;
  preview: boolean;
}) {
  if (count.value === null || count.value === 0) return null;
  return (
    <Link className="priority-item" href={preview ? "/preview" : href}>
      <span className="priority-count">{count.value.toLocaleString("en-IN")}</span>
      <span className="priority-copy">
        <strong>{title}</strong>
        <small>{detail}</small>
      </span>
      <ArrowUpRight size={15} aria-hidden="true" />
    </Link>
  );
}

function TrendChart({ data }: { data: OverviewData["trend"] }) {
  const max = Math.max(1, ...data.map((point) => Math.max(point.registrations, point.reviews)));
  const middleIndex = Math.floor((data.length - 1) / 2);
  return (
    <div className="trend-chart">
      <div className="trend-legend">
        <span><i className="legend-dot registrations" /> Registrations</span>
        <span><i className="legend-dot reviews" /> Published reviews</span>
      </div>
      {data.length === 0 || data.every((item) => item.registrations === 0 && item.reviews === 0) ? (
        <div className="chart-empty">No registrations or published reviews in this range.</div>
      ) : (
        <>
          <div
            className="trend-bars"
            role="img"
            aria-label="Daily business registration and published review counts"
          >
            {data.map((point) => (
              <div className="trend-day" key={point.date} title={`${point.date}: ${point.registrations} registrations, ${point.reviews} reviews`}>
                <div className="trend-bar-pair">
                  <span
                    className="trend-bar registrations"
                    style={{ height: `${Math.max(point.registrations ? 4 : 0, (point.registrations / max) * 100)}%` }}
                  />
                  <span
                    className="trend-bar reviews"
                    style={{ height: `${Math.max(point.reviews ? 4 : 0, (point.reviews / max) * 100)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
          <div className="trend-axis">
            <span>{data[0]?.date}</span>
            <span>{data[middleIndex]?.date}</span>
            <span>{data.at(-1)?.date}</span>
          </div>
        </>
      )}
    </div>
  );
}

export function OverviewDashboard({ preview = false }: { preview?: boolean }) {
  const [range, setRange] = useState(initialRange);
  const [preset, setPreset] = useState<Preset | "custom">(30);
  const [data, setData] = useState<OverviewData | null>(() =>
    preview ? getPreviewOverview(initialRange()) : null,
  );
  const [loading, setLoading] = useState(!preview);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (!range.from || !range.to) return;
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams(range);
      const response = await fetch(`/api/admin/overview?${params}`, {
        cache: "no-store",
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Unable to load platform metrics.");
      setData(payload as OverviewData);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to load platform metrics.");
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [range]);

  useEffect(() => {
    if (preview) {
      setData(getPreviewOverview(range));
      setLoading(false);
      return;
    }
    void load();
  }, [load, preview, range]);

  const metrics = data?.metrics;
  const activityEmpty = data?.recentActivity.length === 0;
  const revenueLabel = useMemo(() => {
    if (!data) return "—";
    if (data.revenue.state === "unavailable") return "Not tracked";
    if (!data.revenue.byCurrency.length) return "No completed payments";
    return data.revenue.byCurrency
      .map((item) => formatCurrency(item.amountMinor, item.currency))
      .join(" · ");
  }, [data]);

  function choosePreset(days: Preset) {
    setPreset(days);
    setRange(applyPreset(days));
  }

  return (
    <div className="overview-page">
      <div className="page-heading">
        <div>
          <p className="eyebrow">Platform operations</p>
          <h1>Overview</h1>
          <p className="page-description">
            {preview
              ? "Illustrative dashboard preview. No live platform records are connected."
              : "A live view of registered activity and work requiring attention."}
          </p>
        </div>
        <div className="date-filter" aria-label="Dashboard date range">
          <div className="preset-buttons" role="group" aria-label="Date range presets">
            {([7, 30, 90] as const).map((days) => (
              <button
                type="button"
                key={days}
                className={preset === days ? "preset-button selected" : "preset-button"}
                aria-pressed={preset === days}
                onClick={() => choosePreset(days)}
              >
                {days}D
              </button>
            ))}
          </div>
          <label>
            <span className="visually-hidden">Start date</span>
            <input
              type="date"
              value={range.from}
              onChange={(event) => {
                setPreset("custom");
                setRange((current) => ({ ...current, from: event.target.value }));
              }}
            />
          </label>
          <span className="date-range-divider" aria-hidden="true">to</span>
          <label>
            <span className="visually-hidden">End date</span>
            <input
              type="date"
              value={range.to}
              onChange={(event) => {
                setPreset("custom");
                setRange((current) => ({ ...current, to: event.target.value }));
              }}
            />
          </label>
          <button type="button" className="icon-button refresh-button" aria-label="Refresh dashboard" onClick={() => void load()} disabled={loading || preview}>
            <RefreshCw size={15} className={loading ? "spin" : ""} />
          </button>
        </div>
      </div>

      {preview && (
        <aside className="preview-data-banner" role="note">
          <strong>Local preview — sample data only</strong>
          <span>These figures are illustrative and are not live VERITY statistics.</span>
        </aside>
      )}
      {loading && !data && (
        <div className="loading-panel" role="status">
          <span className="loading-spinner" />
          <span>Loading platform records…</span>
        </div>
      )}
      {error && (
        <div className="error-panel" role="alert">
          <AlertTriangle size={18} />
          <div><strong>Dashboard data is unavailable</strong><span>{error}</span></div>
          <button type="button" className="button button-secondary" onClick={() => void load()}>Retry</button>
        </div>
      )}

      {data && metrics && (
        <>
          <section className="metrics-section" aria-label="Platform totals">
            <div className="section-heading">
              <h2>Platform totals</h2>
              <span className="data-stamp">
                {preview
                  ? "Sample data"
                  : `Updated ${new Date(data.generatedAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}`}
              </span>
            </div>
            <div className="metrics-grid">
              <MetricCard label="Registered businesses" value={metrics.businesses} icon={Building2} href="/admin/businesses" preview={preview} />
              <MetricCard label="Active businesses" value={metrics.activeBusinesses} icon={CheckCircle2} href="/admin/businesses" preview={preview} />
              <MetricCard label="Verified businesses" value={metrics.verifiedBusinesses} icon={ShieldCheck} href="/admin/verification" preview={preview} />
              <MetricCard label="Customer records" value={metrics.customerRecords} icon={Users} href="/admin/customers" preview={preview} />
              <MetricCard label="Published reviews" value={metrics.publishedReviews} icon={Star} href="/admin/reviews" preview={preview} />
            </div>
          </section>

          <section className="metrics-section" aria-label="Selected date range activity">
            <div className="section-heading">
              <h2>Activity &amp; queues</h2>
              <span className="range-label">{data.range.from} – {data.range.to}</span>
            </div>
            <div className="metrics-grid secondary-metrics">
              <MetricCard label="New reviews" value={metrics.newReviews} icon={Star} href="/admin/reviews" preview={preview} />
              <MetricCard label="New business registrations" value={metrics.newRegistrations} icon={Building2} href="/admin/businesses" preview={preview} />
              <MetricCard label="Pending moderation" value={metrics.pendingModeration} icon={ShieldAlert} href="/admin/moderation" preview={preview} />
              <MetricCard label="Pending verification" value={metrics.pendingVerifications} icon={ClipboardCheck} href="/admin/verification" preview={preview} />
              <MetricCard label="Open disputes & appeals" value={metrics.openDisputes} icon={MessageSquareText} href="/admin/disputes" preview={preview} />
              <MetricCard label="Active subscriptions" value={metrics.activeSubscriptions} icon={CreditCard} href="/admin/subscriptions" preview={preview} />
              <MetricCard label="Pending support tickets" value={metrics.pendingSupportTickets} icon={FileText} href="/admin/support" preview={preview} />
            </div>
          </section>

          <section className="dashboard-grid">
            <article className="panel trend-panel">
              <div className="panel-heading">
                <div>
                  <h2>Platform growth</h2>
                  <p>Registrations and published reviews by day</p>
                </div>
                <Activity size={18} aria-hidden="true" />
              </div>
              <TrendChart data={data.trend} />
            </article>
            <article className="panel revenue-panel">
              <div className="panel-heading">
                <div>
                  <h2>Recorded revenue</h2>
                  <p>Completed payment transactions, net of recorded refunds</p>
                </div>
                <WalletIcon />
              </div>
              <strong className="revenue-value">{revenueLabel}</strong>
              <p className="revenue-caption">
                {data.revenue.note || "Shown by original transaction currency; no currency conversion applied."}
              </p>
              <Link className="panel-link" href={preview ? "/preview" : "/admin/finance"}>
                View finance records <ArrowUpRight size={15} />
              </Link>
            </article>
          </section>

          <section className="dashboard-grid operations-grid">
            <article className="panel priority-panel">
              <div className="panel-heading">
                <div>
                  <h2>Priority action centre</h2>
                  <p>Open work based on current platform records</p>
                </div>
                <span className="priority-heading-icon"><AlertTriangle size={17} /></span>
              </div>
              <div className="priority-list">
                <PriorityItem title="Moderation requests" detail="Reviews waiting for a moderation decision" count={metrics.pendingModeration} href="/admin/moderation" preview={preview} />
                <PriorityItem title="Business verification" detail="Verification and ownership requests" count={metrics.pendingVerifications} href="/admin/verification" preview={preview} />
                <PriorityItem title="Disputes and appeals" detail="Reports requiring review" count={metrics.openDisputes} href="/admin/disputes" preview={preview} />
                {metrics.pendingSupportTickets.value === null && (
                  <div className="priority-unavailable">
                    <span className="priority-count unavailable-count">—</span>
                    <span className="priority-copy"><strong>Support queue</strong><small>{metrics.pendingSupportTickets.note}</small></span>
                  </div>
                )}
                {metrics.pendingModeration.value === 0 && metrics.pendingVerifications.value === 0 && metrics.openDisputes.value === 0 && (
                  <div className="priority-clear"><CheckCircle2 size={17} />No pending moderation, verification, or dispute actions.</div>
                )}
              </div>
            </article>
            <article className="panel activity-panel">
              <div className="panel-heading">
                <div>
                  <h2>Recent platform activity</h2>
                  <p>Recorded business and admin audit events</p>
                </div>
                <Link className="panel-icon-link" href={preview ? "/preview" : "/admin/audit"} aria-label="View audit logs"><ArrowUpRight size={16} /></Link>
              </div>
              {activityEmpty ? (
                <div className="activity-empty">
                  <Activity size={20} aria-hidden="true" />
                  <strong>No activity recorded</strong>
                  <span>Platform audit events will appear here when available.</span>
                </div>
              ) : (
                <ol className="activity-list">
                  {data.recentActivity.map((item) => (
                    <li key={item.id}>
                      <span className={`activity-dot ${item.source}`} />
                      <span className="activity-copy">
                        <strong>{item.action.replace(/[._]/g, " ")}</strong>
                        <small>{item.resource} · {item.source === "admin" ? "Admin" : "Business"}</small>
                      </span>
                      <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}</time>
                    </li>
                  ))}
                </ol>
              )}
            </article>
          </section>

          <section className="quick-links-section" aria-labelledby="quick-links-title">
            <div className="section-heading">
              <h2 id="quick-links-title">Quick administrative shortcuts</h2>
            </div>
            <div className="quick-links">
              <Link href={preview ? "/preview" : "/admin/verification"}><ClipboardCheck size={17} /> Review verifications <ArrowUpRight size={14} /></Link>
              <Link href={preview ? "/preview" : "/admin/moderation"}><ShieldAlert size={17} /> Open moderation <ArrowUpRight size={14} /></Link>
              <Link href={preview ? "/preview" : "/admin/support"}><MessageSquareText size={17} /> Support workspace <ArrowUpRight size={14} /></Link>
              <Link href={preview ? "/preview" : "/admin/audit"}><FileText size={17} /> Admin audit trail <ArrowUpRight size={14} /></Link>
            </div>
          </section>

          {data.dataNotes.length > 0 && (
            <aside className="data-notes" aria-label="Metric limitations">
              <strong>Data notes</strong>
              <ul>
                {data.dataNotes.map((note) => <li key={note}>{note}</li>)}
              </ul>
            </aside>
          )}
          {loading && (
            <div className="refreshing-indicator" role="status">
              <span className="loading-spinner small" /> Refreshing metrics…
            </div>
          )}
        </>
      )}
    </div>
  );
}

function WalletIcon() {
  return <CreditCard size={18} aria-hidden="true" />;
}
