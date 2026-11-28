// Dates are shown in UK time (Europe/London, with summer time).
export const DISPLAY_TZ = "Europe/London";

const dateFmt = new Intl.DateTimeFormat("en-GB", { timeZone: DISPLAY_TZ, day: "numeric", month: "short", year: "numeric" });
const dateTimeFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: DISPLAY_TZ,
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

export function formatDate(d: Date | string | null | undefined) {
  return d ? dateFmt.format(new Date(d)) : "—";
}

export function formatDateTime(d: Date | string | null | undefined) {
  return d ? dateTimeFmt.format(new Date(d)) : "—";
}

export function formatPercent(rate: number | null) {
  return rate == null ? "—" : `${Math.round(rate * 1000) / 10}%`;
}

/** Value for <input type="datetime-local"> in UK time. */
export function toLocalInputValue(d: Date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: DISPLAY_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
}

/** Parses a datetime-local value as UK time (handles summer time). */
export function fromLocalInputValue(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!m) return null;
  const [, y, mo, d, h, mi] = m.map(Number);
  // Start from the UTC reading, then correct by London's offset at that moment.
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const offsetAt = (t: number) => {
    const local = toLocalInputValue(new Date(t));
    const [ly, lmo, ld, lh, lmi] = local.split(/[-T:]/).map(Number);
    return Date.UTC(ly, lmo - 1, ld, lh, lmi) - t;
  };
  let t = guess - offsetAt(guess);
  t = guess - offsetAt(t);
  return new Date(t);
}

/** Default due time for a new reminder: two days from now, in UK time. */
export function defaultReminderDue(now = new Date()) {
  return toLocalInputValue(new Date(now.getTime() + 2 * 86_400_000));
}
