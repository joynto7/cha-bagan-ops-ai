import type { MetricSeries } from "../model/observations.js";

/**
 * Picks the leaf series of one metric so nothing is counted twice. A series whose label equals the
 * aggregate value (e.g. `rollout=all`) is a roll-up of its siblings; when sibling slices for the same
 * label exist (`rollout=stable`, `rollout=canary`) the roll-up is dropped and the slices are summed.
 */
export function leafSeries(series: readonly MetricSeries[], aggregateValue: string): MetricSeries[] {
  let leaves = [...series];
  const labelKeys = new Set(leaves.flatMap((s) => Object.keys(s.labels)));
  for (const key of labelKeys) {
    const hasSlices = leaves.some((s) => key in s.labels && s.labels[key] !== aggregateValue);
    const hasRollup = leaves.some((s) => s.labels[key] === aggregateValue);
    if (hasSlices && hasRollup) leaves = leaves.filter((s) => s.labels[key] !== aggregateValue);
  }
  return leaves;
}

export const sumValues = (series: readonly MetricSeries[]): number =>
  series.reduce((total, s) => total + s.value, 0);
