/**
 * Alert storm → one incident (scenario O). Alerts that fire close together are grouped; the group's single
 * upstream cause is the service that every alerting service depends on (directly or transitively) through
 * the call graph, preferring the deepest one with no alerting dependency of its own. Symptoms are listed
 * under it instead of becoming separate incidents.
 */
import type { AdvancedCase, CaseAlert } from "../model/advanced.js";
import type { PlatformConfig } from "../model/config.js";

export interface StormGrouping {
  readonly totalServices: number;
  readonly alertCount: number;
  readonly alertingServices: readonly string[];
  readonly spanSeconds: number;
  readonly incidents: number;
  readonly cause: string | null;
  readonly explained: number;
  readonly unexplained: readonly string[];
  readonly paths: readonly { readonly service: string; readonly path: readonly string[] }[];
  readonly reading: string;
}

export function groupAlerts(kase: AdvancedCase, config: PlatformConfig): StormGrouping | null {
  if (kase.alerts.length < 2) return null;
  const sorted = [...kase.alerts].sort((a, b) => Date.parse(a.firedAt) - Date.parse(b.firedAt));
  const windowMs = config.correlate.alertGroupWindowSeconds * 1000;
  const groups: CaseAlert[][] = [];
  for (const a of sorted) {
    const last = groups.at(-1);
    if (last && Date.parse(a.firedAt) - Date.parse(last.at(-1)!.firedAt) <= windowMs) last.push(a);
    else groups.push([a]);
  }
  const main = [...groups].sort((a, b) => b.length - a.length)[0]!;
  const alerting = [...new Set(main.map((a) => a.service))];
  const callees = (s: string) => kase.calls.filter((c) => c.from === s).map((c) => c.to);
  const pathTo = (from: string, to: string): string[] | null => {
    const queue: string[][] = [[from]];
    const seen = new Set([from]);
    while (queue.length) {
      const path = queue.shift()!;
      const at = path.at(-1)!;
      if (at === to) return path;
      for (const n of callees(at))
        if (!seen.has(n)) {
          seen.add(n);
          queue.push([...path, n]);
        }
    }
    return null;
  };

  const universe = [...new Set([...kase.services, ...kase.calls.flatMap((c) => [c.from, c.to])])];
  const scored = universe.map((x) => {
    const explained = alerting.filter((s) => pathTo(s, x) !== null);
    const alertingBelow = callees(x).some((c) => alerting.some((a) => pathTo(c, a) !== null));
    return { x, explained, alertingBelow, isAlerting: alerting.includes(x) };
  });
  scored.sort(
    (a, b) =>
      b.explained.length - a.explained.length ||
      Number(a.alertingBelow) - Number(b.alertingBelow) ||
      Number(b.isAlerting) - Number(a.isAlerting),
  );
  const best = scored[0];
  const cause = best && best.explained.length > 1 ? best.x : null;
  const explained = cause ? best!.explained : [];
  const spanSeconds = Math.round((Date.parse(main.at(-1)!.firedAt) - Date.parse(main[0]!.firedAt)) / 1000);
  return {
    totalServices: kase.services.length,
    alertCount: main.length,
    alertingServices: alerting,
    spanSeconds,
    incidents: 1,
    cause,
    explained: explained.length,
    unexplained: alerting.filter((s) => !explained.includes(s)),
    paths: cause ? explained.map((s) => ({ service: s, path: pathTo(s, cause)! })) : [],
    reading: cause
      ? `${main.length} alerts on ${alerting.length} of ${kase.services.length} services within ${spanSeconds}s are ONE incident: ` +
        `${explained.length} of them depend on ${cause}, the deepest alerting dependency with no alerting dependency of its own.`
      : `${main.length} alerts within ${spanSeconds}s grouped as one incident; no single shared upstream explains them.`,
  };
}
