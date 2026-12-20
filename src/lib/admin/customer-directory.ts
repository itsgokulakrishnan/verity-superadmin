import { validCalendarDate } from "@/lib/admin/business-domain";

export function customerKeyParts(value: string): { workspaceId: string; customerId: string } | null {
  const match = /^(\d+):(\d+)$/.exec(value);
  if (!match) return null;
  return { workspaceId: match[1], customerId: match[2] };
}

export function maskEmail(value: string | null): string {
  if (!value) return "—";
  const separator = value.lastIndexOf("@");
  if (separator <= 0) return "••••";
  const local = value.slice(0, separator);
  const domain = value.slice(separator + 1);
  return `${local.slice(0, 1)}•••@${domain}`;
}

export function maskPhone(value: string | null): string {
  if (!value) return "—";
  const digits = value.replace(/\D/g, "");
  return digits.length < 4 ? "••••" : `••••••${digits.slice(-4)}`;
}

export function parseCustomerPage(value: string | null, fallback: number): number {
  if (!value || !/^\d+$/.test(value)) return fallback;
  const page = Number(value);
  return Number.isSafeInteger(page) && page > 0 ? page : fallback;
}

export function customerDateFilter(
  params: URLSearchParams,
  parameter: "from" | "to",
): string | null {
  const value = params.get(parameter);
  return validCalendarDate(value) ? value : null;
}
