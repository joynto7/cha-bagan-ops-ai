/**
 * SLO evaluation over 1-minute counters (R8). For one SLI (good events / valid events per step) it reports,
 * at the evaluation time and across the whole history:
 *  - all four multi-window burn tiers, under BOTH budgeting methods side by side —
 *    Occurrences (bad events / events) and Timeslices (bad minutes / minutes with data);
 *  - a low-traffic guard: a tier is "guarded" (not judged) when its short window holds too few events;
 *  - no-data: a scrape gap at least `noDataAfter` long is an alert of its own, never a silent "OK";
 *  - alert episodes (when each tier first fired and for how long) and counter resets.
 */
import type { BudgetingMethod, BurnTierConfig, PlatformConfig } from "../model/config.js";
import type { CounterReset, ScrapeGap, Steps } from "./counters.js";
import { gapsOf, timeAt } from "./counters.js";

export type SliKind = "availability" | "latency";

export interface SliInput {
  readonly id: string;
  readonly kind: SliKind;
  /** What the SLI is about, e.g. "gateway-edge", "merchant=M-1", "route=/v1/x". */
  readonly subject: string;
  readonly objective: number;
  readonly start: string;
  readonly stepSeconds: number;
  readonly good: Steps;
  readonly total: Steps;
  readonly resets: readonly CounterReset[];
}

export interface EvalSettings {
  readonly tiers: readonly BurnTierConfig[];
  readonly method: BudgetingMethod;
  readonly lowTrafficMinEvents: number;
  readonly noDataAfterSeconds: number;
  readonly windowDays: number;
  readonly stepSeconds: number;
}

/** Evaluation settings from the current config; `method` overrides the configured budgeting method. */
export function evalSettings(config: PlatformConfig, method?: BudgetingMethod): EvalSettings {
  return {
    tiers: config.burnLadder.tiers,
    method: method ?? config.slo.defaults.budgetingMethod,
    lowTrafficMinEvents: config.observe.lowTrafficMinEvents,
    noDataAfterSeconds: config.observe.noDataAfterSeconds,
    windowDays: config.slo.defaults.windowDays,
    stepSeconds: config.observe.stepSeconds,
  };
}

export type TierVerdict = "fire" | "ok" | "guarded" | "no_data" | "short_history";

export interface MethodBurn {
  readonly longBurn: number;
  readonly shortBurn: number;
  readonly verdict: TierVerdict;
}

export interface TierState {
  readonly tier: number;
  readonly threshold: number;
  readonly longWindowSeconds: number;
  readonly shortWindowSeconds: number;
  readonly shortEvents: number;
  readonly longEvents: number;
  /** Fraction of the long window's steps that have data. */
  readonly coverage: number;
  readonly occurrences: MethodBurn;
  readonly timeslices: MethodBurn;
  /** Verdict under the configured budgeting method. */
  readonly verdict: TierVerdict;
  readonly explanation: string;
}

export interface AlertEpisode {
  readonly kind: "burn" | "no_data" | "guarded";
  readonly tier: number | null;
  readonly from: string;
  readonly to: string | null; // null = still active at the evaluation time
  readonly detail: string;
}

export interface SloEvaluation {
  readonly id: string;
  readonly kind: SliKind;
  readonly subject: string;
  readonly objective: number;
  readonly method: BudgetingMethod;
  readonly at: string;
  readonly events: number;
  readonly badEvents: number;
  readonly goodRatio: number | null;
  readonly tiers: readonly TierState[];
  readonly firing: boolean;
  readonly episodes: readonly AlertEpisode[];
  readonly firstFire: string | null;
  readonly gaps: readonly ScrapeGap[];
  readonly resets: readonly CounterReset[];
  /** Share of the full SLO-window error budget spent by the bad events in this history. */
  readonly budgetSpent: number;
}

interface Prefix {
  readonly good: number[];
  readonly total: number[];
  readonly covered: number[];
  readonly badSlices: number[];
}

function prefix(input: SliInput): Prefix {
  const n = input.total.length;
  const p: Prefix = { good: [0], total: [0], covered: [0], badSlices: [0] };
  for (let i = 0; i < n; i++) {
    const t = input.total[i] ?? null;
    const g = input.good[i] ?? null;
    const has = t !== null && g !== null;
    const tv = has ? t : 0;
    const gv = has ? Math.min(g, t) : 0;
    p.good.push(p.good[i]! + gv);
    p.total.push(p.total[i]! + tv);
    p.covered.push(p.covered[i]! + (has ? 1 : 0));
    // Timeslices: a minute is bad when its own good ratio misses the objective (no events = good minute).
    const bad = has && tv > 0 && gv / tv < input.objective ? 1 : 0;
    p.badSlices.push(p.badSlices[i]! + bad);
  }
  return p;
}

interface Window {
  readonly events: number;
  readonly bad: number;
  readonly covered: number;
  readonly badSlices: number;
  readonly steps: number;
}

function windowAt(p: Prefix, end: number, steps: number): Window {
  const from = Math.max(0, end - steps);
  return {
    events: p.total[end]! - p.total[from]!,
    bad: p.total[end]! - p.total[from]! - (p.good[end]! - p.good[from]!),
    covered: p.covered[end]! - p.covered[from]!,
    badSlices: p.badSlices[end]! - p.badSlices[from]!,
    steps: end - from,
  };
}

const budget = (objective: number) => 1 - objective;
const occBurn = (w: Window, objective: number) => (w.events > 0 ? w.bad / w.events / budget(objective) : 0);
const sliceBurn = (w: Window, objective: number) =>
  w.covered > 0 ? w.badSlices / w.covered / budget(objective) : 0;

function judge(
  long: Window,
  short: Window,
  tier: BurnTierConfig,
  objective: number,
  settings: EvalSettings,
): { occurrences: MethodBurn; timeslices: MethodBurn } {
  const base = (lb: number, sb: number): MethodBurn => {
    let verdict: TierVerdict;
    if (long.steps < Math.round(tier.longWindowSeconds / settings.stepSeconds)) verdict = "short_history";
    else if (short.covered === 0) verdict = "no_data";
    else if (short.events < settings.lowTrafficMinEvents) verdict = "guarded";
    else verdict = lb >= tier.burnRate && sb >= tier.burnRate ? "fire" : "ok";
    return { longBurn: lb, shortBurn: sb, verdict };
  };
  return {
    occurrences: base(occBurn(long, objective), occBurn(short, objective)),
    timeslices: base(sliceBurn(long, objective), sliceBurn(short, objective)),
  };
}

const fmt = (n: number) => (Math.round(n * 10) / 10).toString();

export function evaluateSli(input: SliInput, settings: EvalSettings): SloEvaluation {
  const p = prefix(input);
  const n = input.total.length;
  const stepsOf = (seconds: number) => Math.max(1, Math.round(seconds / input.stepSeconds));
  const at = timeAt(input.start, input.stepSeconds, n);
  const pick = (j: { occurrences: MethodBurn; timeslices: MethodBurn }) =>
    settings.method === "occurrences" ? j.occurrences : j.timeslices;

  const tiers: TierState[] = settings.tiers.map((tier) => {
    const long = windowAt(p, n, stepsOf(tier.longWindowSeconds));
    const short = windowAt(p, n, stepsOf(tier.shortWindowSeconds));
    const j = judge(long, short, tier, input.objective, settings);
    const chosen = pick(j);
    const explanation =
      chosen.verdict === "short_history"
        ? `only ${Math.round((long.steps * input.stepSeconds) / 3600)}h of history for a ${tier.longWindowSeconds / 3600}h window: not judged`
        : chosen.verdict === "no_data"
          ? `no scrapes in the last ${tier.shortWindowSeconds / 60} min: no data, not "healthy"`
          : chosen.verdict === "guarded"
            ? `only ${short.events} events in the ${tier.shortWindowSeconds / 60}-min window (< ${settings.lowTrafficMinEvents}): too little traffic to judge`
            : `burn ${fmt(chosen.longBurn)}x long / ${fmt(chosen.shortBurn)}x short vs ${tier.burnRate}x`;
    return {
      tier: tier.tier,
      threshold: tier.burnRate,
      longWindowSeconds: tier.longWindowSeconds,
      shortWindowSeconds: tier.shortWindowSeconds,
      shortEvents: short.events,
      longEvents: long.events,
      coverage: long.steps > 0 ? long.covered / long.steps : 0,
      occurrences: j.occurrences,
      timeslices: j.timeslices,
      verdict: chosen.verdict,
      explanation,
    };
  });

  // Episodes across the whole history (configured method).
  const episodes: AlertEpisode[] = [];
  for (const tier of settings.tiers) {
    let openAt: number | null = null;
    let guardAt: number | null = null;
    for (let end = 1; end <= n; end++) {
      const long = windowAt(p, end, stepsOf(tier.longWindowSeconds));
      const short = windowAt(p, end, stepsOf(tier.shortWindowSeconds));
      const verdict = pick(judge(long, short, tier, input.objective, settings)).verdict;
      if (verdict === "fire" && openAt === null) openAt = end;
      if (verdict !== "fire" && openAt !== null) {
        episodes.push(burnEpisode(input, tier, openAt, end));
        openAt = null;
      }
      // A guarded tier is recorded only when the raw ratio would have fired (the guard suppressed a page).
      const rawFire =
        short.events > 0 &&
        occBurn(long, input.objective) >= tier.burnRate &&
        occBurn(short, input.objective) >= tier.burnRate;
      const suppressed = verdict === "guarded" && rawFire;
      if (suppressed && guardAt === null) guardAt = end;
      if (!suppressed && guardAt !== null) {
        episodes.push(guardEpisode(input, tier, guardAt, end, settings));
        guardAt = null;
      }
    }
    if (openAt !== null) episodes.push(burnEpisode(input, tier, openAt, null));
    if (guardAt !== null) episodes.push(guardEpisode(input, tier, guardAt, null, settings));
  }

  const gaps = gapsOf(input.total, input.start, input.stepSeconds);
  const noDataSteps = stepsOf(settings.noDataAfterSeconds);
  for (const g of gaps.filter((g) => g.steps >= noDataSteps)) {
    const raisedAt = new Date(Date.parse(g.from) + settings.noDataAfterSeconds * 1000).toISOString();
    const ongoing = Date.parse(g.to) >= Date.parse(at);
    episodes.push({
      kind: "no_data",
      tier: null,
      from: raisedAt,
      to: ongoing ? null : g.to,
      detail: `no scrapes from ${g.from} for ${g.steps} min (alert after ${settings.noDataAfterSeconds / 60} min without data)`,
    });
  }
  episodes.sort((a, b) => Date.parse(a.from) - Date.parse(b.from));

  const events = p.total[n]!;
  const bad = events - p.good[n]!;
  const historyDays = (n * input.stepSeconds) / 86_400;
  const allowed =
    events * budget(input.objective) * (historyDays > 0 ? settings.windowDays / historyDays : 1);
  const firstFire = episodes.find((e) => e.kind === "burn")?.from ?? null;
  return {
    id: input.id,
    kind: input.kind,
    subject: input.subject,
    objective: input.objective,
    method: settings.method,
    at,
    events,
    badEvents: bad,
    goodRatio: events > 0 ? (events - bad) / events : null,
    tiers,
    firing: tiers.some((t) => t.verdict === "fire"),
    episodes,
    firstFire,
    gaps,
    resets: input.resets,
    budgetSpent: allowed > 0 ? bad / allowed : 0,
  };
}

function burnEpisode(input: SliInput, tier: BurnTierConfig, from: number, to: number | null): AlertEpisode {
  return {
    kind: "burn",
    tier: tier.tier,
    from: timeAt(input.start, input.stepSeconds, from),
    to: to === null ? null : timeAt(input.start, input.stepSeconds, to),
    detail: `tier ${tier.tier} (${tier.burnRate}x over ${tier.longWindowSeconds / 3600}h and ${tier.shortWindowSeconds / 60}m) on ${input.kind} ${input.subject}`,
  };
}

function guardEpisode(
  input: SliInput,
  tier: BurnTierConfig,
  from: number,
  to: number | null,
  settings: EvalSettings,
): AlertEpisode {
  return {
    kind: "guarded",
    tier: tier.tier,
    from: timeAt(input.start, input.stepSeconds, from),
    to: to === null ? null : timeAt(input.start, input.stepSeconds, to),
    detail: `tier ${tier.tier} would fire on ${input.subject}, but its short window has fewer than ${settings.lowTrafficMinEvents} events: low-traffic guard, not paged`,
  };
}
