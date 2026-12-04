/**
 * Multi-window, multi-burn-rate ladder (R1). Every tier produces a recorded decision.
 * Burn rate = observed error rate / error budget (1 - objective).
 *
 * A window longer than the observed data is filled by a stated assumption (§17 erratum 5):
 * - clean_prior: the unobserved part had the same request rate and no errors;
 * - sustained:   the unobserved part had the same error rate as the observed part.
 */
import { formatDuration } from "../duration.js";
import type { BurnTierConfig, LongWindowAssumption } from "../model/config.js";

export interface WindowBurn {
  readonly windowSeconds: number;
  /** Share of the window covered by observed data (1 = fully observed). */
  readonly coverage: number;
  readonly errorRate: number;
  readonly burnRate: number;
  /** Set when part of the window had to be assumed. */
  readonly assumption: string | null;
}

export interface TierDecision {
  readonly tier: number;
  readonly threshold: number;
  readonly action: "page" | "ticket";
  readonly long: WindowBurn;
  readonly short: WindowBurn;
  readonly fires: boolean;
  /**
   * If the observed rate continues, seconds after the observation ends until both windows cross the
   * threshold; 0 when already firing, null when the observed rate can never reach it.
   */
  readonly projectedFireSeconds: number | null;
  readonly decision: string;
}

export interface LadderInput {
  readonly errors: number;
  readonly total: number;
  readonly observedSeconds: number;
  readonly objective: number;
  readonly tiers: readonly BurnTierConfig[];
  readonly assumption: LongWindowAssumption;
}

export interface LadderReport {
  readonly objective: number;
  readonly errorBudget: number;
  readonly observedSeconds: number;
  readonly assumption: LongWindowAssumption;
  /** Error rate and burn over just the observed data, shown beside the two-window ladder. */
  readonly singleWindow: { readonly errorRate: number; readonly burnRate: number };
  readonly tiers: readonly TierDecision[];
  /** The most urgent (lowest-numbered) firing tier, if any. */
  readonly firing: TierDecision | null;
}

const approx = (seconds: number) => (seconds < 120 ? `${seconds}s` : `~${Math.round(seconds / 60)}m`);
const round = (n: number, places = 4) => Math.round(n * 10 ** places) / 10 ** places;

function windowBurn(
  windowSeconds: number,
  observedRate: number,
  observedSeconds: number,
  budget: number,
  assumption: LongWindowAssumption,
): WindowBurn {
  const coverage = Math.min(1, observedSeconds / windowSeconds);
  const errorRate = coverage === 1 || assumption === "sustained" ? observedRate : observedRate * coverage;
  const missing = formatDuration(Math.max(0, windowSeconds - observedSeconds));
  return {
    windowSeconds,
    coverage: round(coverage),
    errorRate,
    burnRate: round(errorRate / budget, 2),
    assumption:
      coverage === 1
        ? null
        : assumption === "clean_prior"
          ? `${missing} before the data assumed clean at the same request rate`
          : `${missing} before the data assumed to fail at the observed rate`,
  };
}

/**
 * Seconds after the observation until a window's burn reaches `threshold`, if the observed rate
 * continues. Under clean_prior the window's error share grows linearly as observed time accumulates.
 */
function secondsToReach(
  windowSeconds: number,
  observedRate: number,
  observedSeconds: number,
  threshold: number,
  budget: number,
  assumption: LongWindowAssumption,
): number | null {
  const needed = threshold * budget;
  if (observedRate < needed) return null;
  if (assumption === "sustained" || observedSeconds >= windowSeconds) return 0;
  return Math.max(0, Math.ceil((needed * windowSeconds) / observedRate - observedSeconds));
}

export function evaluateLadder(input: LadderInput): LadderReport {
  const budget = 1 - input.objective;
  const rate = input.total > 0 ? input.errors / input.total : 0;
  const tiers = [...input.tiers]
    .sort((a, b) => a.tier - b.tier)
    .map((t): TierDecision => {
      const long = windowBurn(t.longWindowSeconds, rate, input.observedSeconds, budget, input.assumption);
      const short = windowBurn(t.shortWindowSeconds, rate, input.observedSeconds, budget, input.assumption);
      // Compare the exact burn, not the 2-place display value (14.396x must not count as 14.4x).
      const meets = (w: WindowBurn) => w.errorRate / budget >= t.burnRate - 1e-9;
      const fires = meets(long) && meets(short);
      const reach = (w: number) =>
        secondsToReach(w, rate, input.observedSeconds, t.burnRate, budget, input.assumption);
      const l = reach(t.longWindowSeconds);
      const s = reach(t.shortWindowSeconds);
      const projectedFireSeconds = fires ? 0 : l === null || s === null ? null : Math.max(l, s);
      const windows = `${formatDuration(t.longWindowSeconds)} ${long.burnRate}x / ${formatDuration(t.shortWindowSeconds)} ${short.burnRate}x`;
      const decision = fires
        ? `tier ${t.tier} fires (${t.action}): ${windows} both >= ${t.burnRate}x`
        : projectedFireSeconds !== null
          ? `tier ${t.tier} not firing: ${windows} vs ${t.burnRate}x; fires in ${approx(projectedFireSeconds)} if sustained`
          : `tier ${t.tier} not firing: ${windows} below ${t.burnRate}x`;
      return {
        tier: t.tier,
        threshold: t.burnRate,
        action: t.action,
        long,
        short,
        fires,
        projectedFireSeconds,
        decision,
      };
    });
  return {
    objective: input.objective,
    errorBudget: round(budget, 6),
    observedSeconds: input.observedSeconds,
    assumption: input.assumption,
    singleWindow: { errorRate: rate, burnRate: round(rate / budget, 2) },
    tiers,
    firing: tiers.find((t) => t.fires) ?? null,
  };
}
