import type { OverviewData } from "@/lib/admin/overview";

export function getPreviewOverview(range: OverviewData["range"]): OverviewData {
  const start = new Date(`${range.from}T00:00:00.000Z`);
  const end = new Date(`${range.to}T00:00:00.000Z`);
  const days = Number.isNaN(start.valueOf()) || Number.isNaN(end.valueOf())
    ? 7
    : Math.min(14, Math.max(1, Math.floor((end.valueOf() - start.valueOf()) / 86_400_000) + 1));
  const sampleAnchor = Number.isNaN(end.valueOf())
    ? new Date("2026-12-20T12:00:00.000Z")
    : new Date(`${range.to}T12:00:00.000Z`);

  const metric = (value: number, state: "complete" | "partial" = "complete") => ({ value, state });
  const sampleActivityTime = (minutesAgo: number) =>
    new Date(sampleAnchor.valueOf() - minutesAgo * 60_000).toISOString();

  return {
    range,
    generatedAt: sampleAnchor.toISOString(),
    metrics: {
      businesses: metric(1248),
      activeBusinesses: metric(932),
      verifiedBusinesses: metric(418),
      customerRecords: metric(5872, "partial"),
      publishedReviews: metric(18340, "partial"),
      newReviews: metric(326),
      newRegistrations: metric(74),
      pendingModeration: metric(18),
      pendingVerifications: metric(23),
      openDisputes: metric(7),
      activeSubscriptions: metric(641),
      pendingSupportTickets: {
        value: null,
        state: "unavailable",
        note: "Ticket status tracking is not available.",
      },
    },
    revenue: {
      state: "complete",
      byCurrency: [{ currency: "INR", amountMinor: "28475000" }],
      note: "Illustrative preview value; not connected to payment records.",
    },
    trend: Array.from({ length: days }, (_, index) => {
      const date = new Date(start);
      date.setUTCDate(date.getUTCDate() + index);
      return {
        date: date.toISOString().slice(0, 10),
        registrations: [3, 5, 2, 8, 6, 4, 7][index % 7],
        reviews: [12, 17, 9, 21, 15, 13, 19][index % 7],
      };
    }),
    recentActivity: [
      {
        id: "preview-business-registration",
        action: "business registered",
        resource: "Sample business",
        createdAt: sampleActivityTime(18),
        source: "business",
      },
      {
        id: "preview-verification-reviewed",
        action: "verification reviewed",
        resource: "Sample verification",
        createdAt: sampleActivityTime(74),
        source: "admin",
      },
      {
        id: "preview-review-published",
        action: "review published",
        resource: "Sample review",
        createdAt: sampleActivityTime(180),
        source: "business",
      },
    ],
    dataNotes: [
      "All displayed figures and activity are illustrative preview data; no platform records were queried.",
    ],
  };
}
