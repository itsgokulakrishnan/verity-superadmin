import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { csvCell } from "@/lib/admin/business-domain";
import { getPool } from "@/lib/admin/db";
import { resolveDateRange, type DateRange } from "@/lib/admin/date-range";
import { jsonError } from "@/lib/admin/http";
import {
  ANALYTICS_REPORT_KEYS,
  flattenAnalytics,
  getPlatformAnalytics,
  type AnalyticsReportKey,
} from "@/lib/admin/platform-analytics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isReportKey(value: unknown): value is AnalyticsReportKey {
  return typeof value === "string" &&
    ANALYTICS_REPORT_KEYS.includes(value as AnalyticsReportKey);
}

function parseRange(from: unknown, to: unknown) {
  if ((from !== undefined && typeof from !== "string") ||
      (to !== undefined && typeof to !== "string")) {
    throw new RangeError("Choose valid start and end dates.");
  }
  return resolveDateRange(
    typeof from === "string" ? from : null,
    typeof to === "string" ? to : null,
  );
}

async function writeReportRun(
  client: PoolClient,
  adminUserId: string,
  reportKey: AnalyticsReportKey,
  outputFormat: "csv" | "print",
  recordCount: number,
  range: { from: string; to: string },
): Promise<void> {
  await client.query(
    `INSERT INTO public.platform_admin_report_runs
       (admin_user_id, report_key, output_format, record_count, filters)
     VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [adminUserId, reportKey, outputFormat, recordCount, JSON.stringify(range)],
  );
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const params = request.nextUrl.searchParams;
    const view = params.get("view");
    if (view && view !== "saved" && view !== "history") {
      return NextResponse.json({ error: "Choose a supported analytics view." }, { status: 400 });
    }
    const format = params.get("format");
    if ((format !== null && format !== "csv") || (view !== null && format !== null)) {
      return NextResponse.json({ error: "Choose a supported analytics output." }, { status: 400 });
    }
    const isCsv = format === "csv";
    const admin = await requireAdminPermission(
      request,
      isCsv ? "analytics.export" : view ? "analytics.reports.read" : "analytics.read",
    );

    if (view === "saved" || view === "history") {
      const pool = getPool();
      const result = view === "saved"
        ? await pool.query(
            `SELECT id::text AS id, name, report_key, filters, created_at, updated_at
             FROM public.platform_admin_saved_reports
             WHERE admin_user_id = $1
             ORDER BY updated_at DESC, id DESC
             LIMIT 100`,
            [admin.id],
          )
        : await pool.query(
            `SELECT id::text AS id, report_key, output_format, record_count, filters, created_at
             FROM public.platform_admin_report_runs
             WHERE admin_user_id = $1
             ORDER BY created_at DESC, id DESC
             LIMIT 100`,
            [admin.id],
          );
      return NextResponse.json({ [view]: result.rows }, {
        headers: { "Cache-Control": "no-store" },
      });
    }

    const reportKey = params.get("report") ?? "platform";
    if (!isReportKey(reportKey)) {
      return NextResponse.json({ error: "Choose a supported report." }, { status: 400 });
    }

    let range: DateRange;
    try {
      range = parseRange(params.get("from") ?? undefined, params.get("to") ?? undefined);
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : "Choose valid calendar dates." },
        { status: 400 },
      );
    }

    const pool = getPool();
    const client = await pool.connect();
    try {
      if (isCsv) await client.query("BEGIN");
      const data = await getPlatformAnalytics(range, client);
      if (!isCsv) {
        return NextResponse.json(data, {
          headers: { "Cache-Control": "no-store" },
        });
      }

      const rows = flattenAnalytics(data, reportKey);
      const csv = [
        ["metric", "value", "sample_size", "coverage", "period_from", "period_to"].map(csvCell).join(","),
        ...rows.map((row) => [
          row.metric,
          row.value,
          row.sampleSize,
          row.coverage,
          range.from,
          range.to,
        ].map(csvCell).join(",")),
      ].join("\r\n");
      await writeReportRun(client, admin.id, reportKey, "csv", rows.length, range);
      await recordAdminAction(
        admin,
        "analytics.report.export",
        "platform_admin_report_runs",
        { report: reportKey, format: "csv", recordCount: rows.length, from: range.from, to: range.to },
        client,
      );
      await client.query("COMMIT");

      return new NextResponse(csv, {
        headers: {
          "Cache-Control": "no-store",
          "Content-Disposition": `attachment; filename="verity-${reportKey}-report-${range.from}-to-${range.to}.csv"`,
          "Content-Type": "text/csv; charset=utf-8",
          "X-Content-Type-Options": "nosniff",
        },
      });
    } catch (error) {
      if (isCsv) await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    return jsonError(error, "Unable to load platform analytics.");
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "analytics.reports.manage");
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Provide a valid JSON request." }, { status: 400 });
    }
    if (!isRecord(body) || typeof body.action !== "string") {
      return NextResponse.json({ error: "Choose a valid report action." }, { status: 400 });
    }

    const reportKey = body.reportKey;
    if (!isReportKey(reportKey)) {
      return NextResponse.json({ error: "Choose a supported report." }, { status: 400 });
    }
    const filterValues = isRecord(body.filters) ? body.filters : {};
    let range: DateRange;
    try {
      range = parseRange(filterValues.from, filterValues.to);
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : "Choose valid calendar dates." },
        { status: 400 },
      );
    }

    const pool = getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      if (body.action === "save") {
        const name = typeof body.name === "string" ? body.name.trim() : "";
        if (name.length < 1 || name.length > 100) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "Report names must be 1 to 100 characters." }, { status: 400 });
        }
        const saved = await client.query(
          `INSERT INTO public.platform_admin_saved_reports
             (admin_user_id, name, report_key, filters)
           VALUES ($1, $2, $3, $4::jsonb)
           ON CONFLICT (admin_user_id, lower(name))
           DO UPDATE SET report_key = EXCLUDED.report_key,
                         filters = EXCLUDED.filters,
                         updated_at = now()
           RETURNING id::text AS id, name, report_key, filters, updated_at`,
          [admin.id, name, reportKey, JSON.stringify(range)],
        );
        await recordAdminAction(
          admin,
          "analytics.report.save",
          "platform_admin_saved_reports",
          { report: reportKey, name },
          client,
        );
        await client.query("COMMIT");
        return NextResponse.json({ saved: saved.rows[0] }, {
          headers: { "Cache-Control": "no-store" },
        });
      }

      if (body.action === "generate") {
        if (body.format !== "print") {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "Use CSV export or print for report output." }, { status: 400 });
        }
        const analytics = await getPlatformAnalytics(range, client);
        const recordCount = flattenAnalytics(analytics, reportKey).length;
        await writeReportRun(client, admin.id, reportKey, "print", recordCount, range);
        await recordAdminAction(
          admin,
          "analytics.report.generate",
          "platform_admin_report_runs",
          { report: reportKey, format: "print", recordCount, from: range.from, to: range.to },
          client,
        );
        await client.query("COMMIT");
        return NextResponse.json({ generated: true, recordCount }, {
          headers: { "Cache-Control": "no-store" },
        });
      }

      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Choose a valid report action." }, { status: 400 });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    return jsonError(error, "Unable to save or generate the report.");
  }
}
