/**
 * Cumulative counters at a fixed step (R8). Pure arithmetic, Prometheus semantics:
 *  - an increase is the difference between consecutive scrapes;
 *  - a drop is a counter reset (process restart): the increase is the new value, not a negative number;
 *  - a missing scrape is NO DATA, never zero; the events counted across a gap are credited to the first
 *    scrape after it, so occurrence totals stay exact while the gap minutes stay visibly empty.
 */

export interface CounterSeries {
  readonly id: string;
  readonly name: string;
  readonly labels: Readonly<Record<string, string>>;
  /** Time of `values[0]` (ISO-8601, UTC). */
  readonly start: string;
  readonly stepSeconds: number;
  /** Cumulative counter value per step; null = the scrape is missing. */
  readonly values: readonly (number | null)[];
}

export interface CounterReset {
  readonly seriesId: string;
  readonly at: string;
  readonly from: number;
  readonly to: number;
}

export interface ScrapeGap {
  readonly from: string;
  readonly to: string;
  readonly steps: number;
}

/** Per-step increases; null where there is no data. */
export type Steps = readonly (number | null)[];

export const timeAt = (start: string, stepSeconds: number, index: number): string =>
  new Date(Date.parse(start) + index * stepSeconds * 1000).toISOString();

export function increases(series: CounterSeries): { steps: Steps; resets: CounterReset[] } {
  const steps: (number | null)[] = [];
  const resets: CounterReset[] = [];
  let last: number | null = null;
  series.values.forEach((v, i) => {
    if (v === null) {
      steps.push(null);
      return;
    }
    if (last === null)
      steps.push(0); // first scrape is the baseline
    else if (v < last) {
      resets.push({
        seriesId: series.id,
        at: timeAt(series.start, series.stepSeconds, i),
        from: last,
        to: v,
      });
      steps.push(v);
    } else steps.push(v - last);
    last = v;
  });
  return { steps, resets };
}

/** Sum aligned step arrays; a step is no-data when any input has no data at that step. */
export function sumSteps(all: readonly Steps[]): Steps {
  if (all.length === 0) return [];
  const n = Math.max(...all.map((s) => s.length));
  return Array.from({ length: n }, (_, i) => {
    let total = 0;
    for (const s of all) {
      const v = s[i];
      if (v === null || v === undefined) return null;
      total += v;
    }
    return total;
  });
}

export function gapsOf(steps: Steps, start: string, stepSeconds: number): ScrapeGap[] {
  const out: ScrapeGap[] = [];
  let from = -1;
  steps.forEach((v, i) => {
    if (v === null && from < 0) from = i;
    if (v !== null && from >= 0) {
      out.push({
        from: timeAt(start, stepSeconds, from),
        to: timeAt(start, stepSeconds, i),
        steps: i - from,
      });
      from = -1;
    }
  });
  if (from >= 0)
    out.push({
      from: timeAt(start, stepSeconds, from),
      to: timeAt(start, stepSeconds, steps.length),
      steps: steps.length - from,
    });
  return out;
}

export function labelsMatch(
  labels: Readonly<Record<string, string>>,
  want: Readonly<Record<string, string>>,
): boolean {
  return Object.entries(want).every(([k, v]) => labels[k] === v);
}
