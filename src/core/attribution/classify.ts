/**
 * Classify every 5xx / 429 by Envoy response_flags × reporter (R10). The reporter pairing is the
 * discriminator: a local reply (UO, RL) is written only by the caller-side proxy (sidecar or ambient
 * waypoint) because the request never reached the destination, while a genuine application 503 is
 * written by both the caller and the destination proxy.
 * Handles: stats/flags missing (inferred from reporters, and said so), HTTP/2 and gRPC (status carried in
 * grpc-status), ambient waypoints (the waypoint is the caller-side proxy), partial vs full ejection.
 */
import type { AdvancedCase, Protocol, Reporter, ResponseRecord } from "../model/advanced.js";
import type { PlatformConfig, ResponseClassConfig } from "../model/config.js";

export interface ClassifiedGroup {
  readonly classId: string;
  readonly families: readonly string[];
  readonly meaning: string;
  /** True when the class was inferred because the flag field was missing. */
  readonly inferred: boolean;
  readonly source: string;
  readonly destination: string;
  readonly route: string;
  readonly status: number;
  readonly flags: string;
  readonly reporters: readonly Reporter[];
  readonly protocol: Protocol;
  readonly grpcStatus: number | null;
  readonly count: number;
  readonly firstSeen: string;
  readonly rowIds: readonly string[];
  readonly detail: string | null;
}

export interface Classification {
  readonly groups: readonly ClassifiedGroup[];
  readonly total: number;
  readonly byClass: readonly { readonly classId: string; readonly count: number; readonly share: number }[];
  readonly onset: string | null;
  readonly gaps: readonly string[];
}

/** gRPC carries the outcome in grpc-status; map the ones a mesh produces to their HTTP equivalents. */
const GRPC_TO_HTTP: Readonly<Record<number, number>> = { 14: 503, 8: 429, 4: 504, 13: 500 };

export function effectiveStatus(r: ResponseRecord): number {
  if (r.grpcStatus !== null && r.grpcStatus !== 0) return GRPC_TO_HTTP[r.grpcStatus] ?? 500;
  return r.status;
}

const isFailure = (status: number) => status >= 500 || status === 429;
const callerSide = (r: Reporter) => r === "source" || r === "waypoint";

function seenAtMatches(seenAt: ResponseClassConfig["seenAt"], reporters: ReadonlySet<Reporter>): boolean {
  const hasDest = reporters.has("destination");
  const hasCaller = [...reporters].some(callerSide);
  switch (seenAt) {
    case "local":
      return !hasDest && hasCaller;
    case "both":
      return hasDest && hasCaller;
    case "destination":
      return hasDest;
    default:
      return true;
  }
}

export function classify(c: AdvancedCase, config: PlatformConfig): Classification {
  const failing = c.responses.filter((r) => isFailure(effectiveStatus(r)));
  const keyOf = (r: ResponseRecord) =>
    [r.source, r.destination, r.route, effectiveStatus(r), r.flags ?? "?"].join("|");
  const buckets = new Map<string, ResponseRecord[]>();
  for (const r of failing) buckets.set(keyOf(r), [...(buckets.get(keyOf(r)) ?? []), r]);

  const gaps = new Set<string>();
  const groups: ClassifiedGroup[] = [];
  // Without response_flags, local replies and application errors on the same route share a bucket. Split by
  // reporter pairing: requests the destination also reported are application errors; the rest never got there.
  const split: ResponseRecord[][] = [];
  for (const rows of buckets.values()) {
    const dest = rows.filter((r) => r.reporter === "destination");
    const caller = rows.filter((r) => callerSide(r.reporter));
    const callerCount = caller.reduce((n, r) => n + r.count, 0);
    const destCount = dest.reduce((n, r) => n + r.count, 0);
    if (rows[0]!.flags !== null || dest.length === 0 || caller.length === 0 || callerCount <= destCount) {
      split.push(rows);
      continue;
    }
    const scale = (r: ResponseRecord, count: number): ResponseRecord => ({ ...r, count });
    split.push([...dest, ...caller.map((r) => scale(r, Math.round((r.count * destCount) / callerCount)))]);
    split.push(caller.map((r) => scale(r, r.count - Math.round((r.count * destCount) / callerCount))));
  }

  for (const rows of split) {
    const first = rows[0]!;
    const reporters = new Set(rows.map((r) => r.reporter));
    // Count each request once: the caller side sees every attempt; fall back to the destination.
    const callerRows = rows.filter((r) => callerSide(r.reporter));
    const count = (callerRows.length > 0 ? callerRows : rows).reduce((n, r) => n + r.count, 0);
    const flags = first.flags;
    const firstSeen = rows.map((r) => r.firstSeen).sort()[0]!;
    let cls: ResponseClassConfig | undefined;
    let families: string[] = [];
    let meaning = "";
    let inferred = false;
    let classId = "unclassified";

    if (flags === null) {
      inferred = true;
      gaps.add(
        "response_flags missing on some access-log rows: classified from which proxies reported them (inferred)",
      );
      if (reporters.has("destination")) {
        cls = config.responseClasses.find((k) => k.seenAt === "both");
      } else {
        const local = config.responseClasses.filter((k) => k.seenAt === "local");
        classId = "local_reply_flag_unknown";
        families = [...new Set(local.map((k) => k.family))];
        meaning = `answered by the caller-side proxy only (flag missing): one of ${local.map((k) => k.id).join(", ")}`;
      }
    } else {
      const flagList = flags.split(",").map((f) => f.trim());
      cls = config.responseClasses.find(
        (k) => k.flags.some((f) => flagList.includes(f)) && seenAtMatches(k.seenAt, reporters),
      );
    }
    if (cls) {
      classId = cls.id;
      families = [cls.family];
      meaning = cls.meaning;
    } else if (classId === "unclassified") {
      meaning = `flags ${flags} reported by ${[...reporters].join("+")}: no class matches`;
    }

    groups.push({
      classId,
      families,
      meaning,
      inferred,
      source: first.source,
      destination: first.destination,
      route: first.route,
      status: effectiveStatus(first),
      flags: flags ?? "?",
      reporters: [...reporters].sort(),
      protocol: first.protocol,
      grpcStatus: first.grpcStatus,
      count,
      firstSeen,
      rowIds: rows.map((r) => r.id),
      detail: ejectionDetail(c, classId, first.destination, config),
    });
  }
  groups.sort((a, b) => b.count - a.count);

  const total = groups.reduce((n, g) => n + g.count, 0);
  const byClassMap = new Map<string, number>();
  for (const g of groups) byClassMap.set(g.classId, (byClassMap.get(g.classId) ?? 0) + g.count);
  const byClass = [...byClassMap.entries()]
    .map(([classId, count]) => ({ classId, count, share: total > 0 ? count / total : 0 }))
    .sort((a, b) => b.count - a.count);
  const onset = groups.map((g) => g.firstSeen).sort()[0] ?? null;
  if (groups.some((g) => g.protocol !== "http1"))
    gaps.add("HTTP/2 / gRPC rows: outcome read from grpc-status, not the HTTP status (always 200 on gRPC)");
  return { groups, total, byClass, onset, gaps: [...gaps] };
}

/** Partial vs full ejection from the healthy-host fraction of the destination cluster. */
function ejectionDetail(
  c: AdvancedCase,
  classId: string,
  destination: string,
  config: PlatformConfig,
): string | null {
  const cls = config.responseClasses.find((k) => k.id === classId);
  if (
    !cls ||
    !config.changes.families.some((f) => f.id === cls.family && f.fields.includes("outlierDetection"))
  )
    return null;
  const series = c.signals.filter(
    (s) => s.name === config.changes.ejectionHealthMetric && Object.values(s.labels).includes(destination),
  );
  const values = series.flatMap((s) => s.points.map((p) => p.value)).filter((v): v is number => v !== null);
  if (values.length === 0) return "ejection extent unknown: no healthy-host fraction series";
  const min = Math.min(...values);
  return min === 0
    ? "full ejection: no healthy host left (every request fails with UH)"
    : `partial ejection: at least ${Math.round(min * 100)}% of hosts stayed healthy (only requests routed to ejected hosts fail)`;
}
