export interface DateRange {
  from: string;
  to: string;
}

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

export function resolveDateRange(
  from: string | null,
  to: string | null,
  now = new Date(),
): DateRange {
  if ((from === null) !== (to === null)) {
    throw new RangeError("Choose both a start date and an end date.");
  }
  if (from && to) {
    if (!isCalendarDate(from) || !isCalendarDate(to)) {
      throw new RangeError("Enter valid calendar dates.");
    }
    if (from > to) throw new RangeError("The start date must be on or before the end date.");
    const span = (Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / 86400000;
    if (span > 365) throw new RangeError("The selected range cannot exceed 366 days.");
    return { from, to };
  }

  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - 29);
  return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) };
}
