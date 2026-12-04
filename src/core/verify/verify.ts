/**
 * Split verification (R6, R12). "Cause removed" and "symptom resolved" are separate findings: a revert
 * can remove the cause while retries keep the overload going (scenario M, metastable storm).
 *  - cause removed: the target no longer holds the attributed value, AND the mechanism's distinguishing
 *    metric (from config) stopped showing the mechanism in the window after the action;
 *  - symptom resolved: the user-visible indicator met the objective in every bucket of the hold period.
 * Recovery is verified, never assumed from the action's own success.
 */
import type { Attribution } from "../attribution/attribute.js";
import { formatDuration } from "../duration.js";
import type { PlatformConfig } from "../model/config.js";

/** Indicator per bucket after the action; failed counts user-visible first attempts only. */
export interface IndicatorBucket {
  readonly start: string;
  readonly end: string;
  readonly total: number;
  readonly failed: number;
  /** Retried attempts (internal load), shown beside the user-visible rate. */
  readonly retried: number;
}

export interface PostActionMetric {
  readonly id: string;
  readonly name: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly value: number;
}

/** What the platform observed after the action (from the Remediation/telemetry adapters). */
export interface PostActionWindow {
  /** Value the target field holds now, as read back from the system. */
  readonly observedValue: string | null;
  readonly buckets: readonly IndicatorBucket[];
  readonly metrics: readonly PostActionMetric[];
}

export type VerificationOutcome = "recovered" | "symptom_persists" | "cause_not_removed";

export interface Verification {
  readonly outcome: VerificationOutcome;
  readonly causeRemoved: {
    readonly value: boolean;
    readonly detail: string;
    readonly evidence: readonly string[];
  };
  readonly symptomResolved: {
    readonly value: boolean;
    readonly detail: string;
    readonly heldSeconds: number;
    readonly requiredSeconds: number;
    readonly buckets: ReadonlyArray<IndicatorBucket & { readonly sli: number; readonly meets: boolean }>;
  };
  readonly statement: string;
}

const pct = (v: number) => `${(v * 100).toFixed(2)}%`;

function causeRemoved(a: Attribution, w: PostActionWindow, config: PlatformConfig) {
  const cause = a.cause;
  if (!cause) return { value: false, detail: "no attributed cause to check", evidence: [] as string[] };
  const reverted = w.observedValue !== null && w.observedValue !== cause.currentValue;
  const valueNote =
    w.observedValue === null
      ? `${cause.field} could not be read back`
      : `${cause.objectKind}/${cause.objectName} ${cause.field} is now ${w.observedValue} (was ${cause.currentValue})`;
  const mech = config.attribution.mechanisms.find((m) => m.mode === a.failureMode);
  const field = mech?.fields.find((f) => cause.field.includes(f.match));
  if (!field)
    return { value: reverted, detail: `${valueNote}; no distinguishing metric configured`, evidence: [] };
  const series = w.metrics.filter((m) => m.name === field.metric);
  const showing = series.filter((m) => (field.when === "zero" ? m.value === 0 : m.value > 0));
  const evidence = series.map((m) => m.id);
  if (series.length === 0)
    return { value: false, detail: `${valueNote}; ${field.metric} missing after the action`, evidence };
  const stopped = showing.length === 0;
  const metricNote = stopped
    ? `${field.metric} no longer shows the mechanism (${series.map((m) => m.value).join(", ")})`
    : `${field.metric} still shows it (${showing.map((m) => `${m.value}`).join(", ")})`;
  return { value: reverted && stopped, detail: `${valueNote}; ${metricNote}`, evidence };
}

function symptomResolved(w: PostActionWindow, objective: number, config: PlatformConfig) {
  const required = config.verification.holdPeriodSeconds;
  const buckets = w.buckets.map((b) => {
    const sli = b.total === 0 ? 1 : (b.total - b.failed) / b.total;
    return { ...b, sli, meets: b.total > 0 && sli >= objective };
  });
  // Hold period: the trailing run of buckets that all meet the objective must cover `required`.
  let held = 0;
  for (let i = buckets.length - 1; i >= 0 && buckets[i]!.meets; i--)
    held += (Date.parse(buckets[i]!.end) - Date.parse(buckets[i]!.start)) / 1000;
  const value = held >= required;
  const last = buckets.at(-1);
  const retry = last && last.retried > 0 ? `, ${last.retried} retried attempts in the last bucket` : "";
  const detail = last
    ? value
      ? `indicator at or above ${pct(objective)} for ${formatDuration(held)} (hold period ${formatDuration(required)})`
      : `indicator ${pct(last.sli)} in the last bucket, objective ${pct(objective)}; held ${formatDuration(held)} of ${formatDuration(required)}${retry}`
    : "no indicator observed after the action";
  return { value, detail, heldSeconds: held, requiredSeconds: required, buckets };
}

export function verifyRecovery(
  attribution: Attribution,
  window: PostActionWindow,
  objective: number,
  config: PlatformConfig,
): Verification {
  const cause = causeRemoved(attribution, window, config);
  const symptom = symptomResolved(window, objective, config);
  const outcome: VerificationOutcome = !cause.value
    ? "cause_not_removed"
    : symptom.value
      ? "recovered"
      : "symptom_persists";
  const statement =
    outcome === "recovered"
      ? `Cause removed and symptom resolved: ${cause.detail}; ${symptom.detail}.`
      : outcome === "symptom_persists"
        ? `Cause removed, symptom persists: ${cause.detail}; ${symptom.detail}. A further step is needed; the same action is not repeated.`
        : `Cause not removed: ${cause.detail}; ${symptom.detail}.`;
  return { outcome, causeRemoved: cause, symptomResolved: symptom, statement };
}

/** Error budget this incident consumed: its failed requests over the budget of the whole SLO window. */
export function budgetConsumed(input: {
  readonly failed: number;
  readonly total: number;
  readonly observedSeconds: number;
  readonly objective: number;
  readonly windowDays: number;
}): {
  readonly failed: number;
  readonly allowedInWindow: number;
  readonly fraction: number;
  readonly statement: string;
} {
  const perSecond = input.observedSeconds > 0 ? input.total / input.observedSeconds : 0;
  const allowed = (1 - input.objective) * perSecond * input.windowDays * 86_400;
  const fraction = allowed > 0 ? input.failed / allowed : 0;
  return {
    failed: input.failed,
    allowedInWindow: Math.round(allowed),
    fraction: Math.round(fraction * 1e6) / 1e6,
    statement: `${input.failed.toLocaleString("en-US")} failed requests = ${(fraction * 100).toFixed(2)}% of the ${input.windowDays}-day error budget (${Math.round(allowed).toLocaleString("en-US")} allowed at the observed rate)`,
  };
}
