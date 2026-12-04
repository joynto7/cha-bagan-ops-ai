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
