/**
 * Severity from measured user impact and burn — never from log volume (R3).
 * SEV-1: a paging tier fires, or would fire within the projection window if the rate holds.
 * SEV-2: user-visible budget burning faster than sustainable, or a degraded internal subset
 *        (unhealthy canary, crash-looping pod) that is named.
 * SEV-3: measurable but within budget (e.g. shed load, a few errors).
 */
import type { PlatformConfig } from "../model/config.js";
import type { Severity } from "../model/incident.js";
import type { LadderReport } from "../burn/ladder.js";
import { formatCount } from "../sli/exclusions.js";
import type { BlastRadius } from "./blast-radius.js";

export interface SeverityAssessment {
  /** null when nothing measurable is wrong. */
  readonly level: Exclude<Severity, "UNATTRIBUTED"> | null;
  readonly reasons: readonly string[];
}

const pct = (rate: number | null) => (rate === null ? "n/a" : `${(rate * 100).toFixed(2)}%`);

export function assessSeverity(
  ladder: LadderReport,
  blast: BlastRadius,
  config: PlatformConfig,
): SeverityAssessment {
  const paging = ladder.tiers.filter((t) => t.action === "page");
  const firing = paging.find((t) => t.fires);
  if (firing) return { level: "SEV-1", reasons: [firing.decision] };

  const imminent = paging.find(
    (t) =>
      t.projectedFireSeconds !== null &&
      t.short.burnRate >= t.threshold &&
      t.projectedFireSeconds <= config.severity.sev1ProjectionWindowSeconds,
  );
  if (imminent) return { level: "SEV-1", reasons: [imminent.decision] };

  const reasons: string[] = [];
  if (ladder.singleWindow.burnRate >= 1) {
    reasons.push(
      `user-visible error rate ${pct(blast.userVisible.rate)} burns budget at ${ladder.singleWindow.burnRate}x`,
    );
  }
  if (blast.canary && !blast.canary.healthy) {
    reasons.push(
      `canary unhealthy: ${formatCount(blast.canary.count)}/${formatCount(blast.canary.total)} failing (${pct(blast.canary.rate)}), excluded from the user-visible SLI`,
    );
  }
  for (const pod of blast.crashLooping) reasons.push(`pod ${pod} is in CrashLoopBackOff`);
  if (reasons.length) return { level: "SEV-2", reasons };

  if (blast.shed && blast.shed.count > 0) {
    reasons.push(`mesh shedding ${pct(blast.shed.rate)} of requests (${formatCount(blast.shed.count)})`);
  }
  if (blast.userVisible.count > 0) {
    reasons.push(
      `${formatCount(blast.userVisible.count)} user-visible errors (${pct(blast.userVisible.rate)}), within budget at ${ladder.singleWindow.burnRate}x`,
    );
  }
  return reasons.length ? { level: "SEV-3", reasons } : { level: null, reasons: ["no measurable impact"] };
}
