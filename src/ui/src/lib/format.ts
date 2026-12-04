export const pct = (rate: number | null | undefined, digits = 2) =>
  rate === null || rate === undefined ? "n/a" : `${(rate * 100).toFixed(digits)}%`;

export const count = (n: number) => n.toLocaleString("en-US");

/** Stored in UTC, shown in BST (Asia/Dhaka, UTC+6). */
export const bst = (iso: string) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Dhaka",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date(iso)) + " BST";

export function seconds(s: number): string {
  if (s >= 86_400 && s % 86_400 === 0) return `${s / 86_400}d`;
  if (s >= 3600 && s % 3600 === 0) return `${s / 3600}h`;
  if (s < 120) return `${s}s`;
  return s < 7200 ? `${Math.round(s / 60)}m` : `~${Math.round(s / 3600)}h`;
}

const shortBst = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Dhaka",
  day: "2-digit",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/** Display only: ISO-8601 UTC stamps inside free text read as "04 Dec, 09:22 BST". */
export const humanTimes = (text: string) =>
  text.replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z\b/g, (iso) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? iso : `${shortBst.format(d)} BST`;
  });

/** "04 Dec, 09:02 – 09:32 BST" when both ends fall on the same BST day. */
export function bstRange(start: string, end: string): string {
  const a = shortBst.formatToParts(new Date(start));
  const b = shortBst.formatToParts(new Date(end));
  const day = (p: Intl.DateTimeFormatPart[]) =>
    p
      .filter((x) => x.type === "day" || x.type === "month")
      .map((x) => x.value)
      .join(" ");
  const time = (p: Intl.DateTimeFormatPart[]) =>
    p
      .filter((x) => x.type === "hour" || x.type === "minute")
      .map((x) => x.value)
      .join(":");
  return day(a) === day(b)
    ? `${day(a)}, ${time(a)} – ${time(b)} BST`
    : `${day(a)}, ${time(a)} – ${day(b)}, ${time(b)} BST`;
}
