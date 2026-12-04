/**
 * Recovery ladder plan (R4). Every ladder level is evaluated in order, least → most invasive, and each
 * action carries an idempotency class, a reversibility assessment and a blast radius. The recommended
 * action is the first applicable level; "restart the broken-looking service" is never a step.
 * An action may proceed without approval only if it is idempotent, reversible, and does not touch a
 * recent human change, an emergency change, or an object a self-healing controller owns.
 */
import type { Assessment } from "../assess.js";
import type { Attribution } from "../attribution/attribute.js";
import { hostOf } from "../attribution/attribute.js";
import { formatDuration } from "../duration.js";
import type { ActorRole, IdempotencyClass, LadderLevel } from "../model/incident.js";
import { RECOVERY_LADDER } from "../model/incident.js";
import type { PlatformConfig } from "../model/config.js";
import type { AutonomyLevel } from "../model/incident.js";
import type { ObservationSet } from "../model/observations.js";
import type { Verification } from "../verify/verify.js";

export type HoldKind =
  | "human_recency"
  | "emergency_change"
  | "self_heal_conflict"
  | "non_idempotent"
  | "irreversible"
  | "drops_traffic"
  | "autonomy";

export interface Hold {
  readonly kind: HoldKind;
  readonly detail: string;
}

export interface PlannedAction {
  readonly level: LadderLevel;
  readonly applicable: boolean;
  /** Why the level does not fit this failure (only when not applicable). */
  readonly notApplicableReason: string | null;
  readonly description: string;
  readonly target: string | null;
  readonly field: string | null;
  readonly desiredValue: string | null;
  readonly idempotencyClass: IdempotencyClass;
  readonly reversibility: { readonly reversible: boolean; readonly how: string };
  readonly blastRadius: { readonly services: readonly string[]; readonly scope: string };
  readonly holds: readonly Hold[];
  readonly requiresApproval: boolean;
  readonly approverRole: ActorRole | null;
}

export interface RecoveryPlan {
  readonly actions: readonly PlannedAction[];
  readonly recommended: LadderLevel;
  readonly autoEligible: boolean;
  readonly summary: string;
}

const minutes = (ms: number) => formatDuration(Math.max(0, Math.round(ms / 1000)));

interface Context {
  readonly attribution: Attribution;
  readonly assessment: Assessment;
  readonly set: ObservationSet;
  readonly config: PlatformConfig;
  readonly level: AutonomyLevel;
  readonly services: readonly string[];
  /** The last failed verification, when re-planning after an action did not recover the indicator. */
  readonly previous: Verification | null;
}

/** Re-planning after a failed verification: never repeat the action that already ran (no loop). */
function unfitAfter(level: LadderLevel, v: Verification): string | null | undefined {
  if (v.outcome === "symptom_persists")
    switch (level) {
      case "retry_with_backoff":
        return "retries are what keep the overload going after the cause was removed";
      case "circuit_break":
        return null; // shed load so the retry storm can drain
      case "roll_back":
        return `already applied and the cause is removed (${v.causeRemoved.detail})`;
      default:
        return undefined;
    }
  if (v.outcome === "cause_not_removed" && level === "roll_back")
    return `a rollback already ran and did not remove the cause (${v.causeRemoved.detail}); repeating it would loop`;
  return undefined;
}

/** Per-level fit for the attributed failure. Returns null when the level applies. */
function unfit(level: LadderLevel, ctx: Context): string | null {
  const { attribution: a, assessment } = ctx;
  if (ctx.previous) {
    const after = unfitAfter(level, ctx.previous);
    if (after !== undefined) return after;
  }
  const dest = a.destinations.join(", ") || "the upstream";
  switch (level) {
    case "retry_with_backoff":
      return a.failureMode === "pool_overflow"
        ? `retries add load to ${dest}'s overflowing pool and can charge a payment twice`
        : a.failureMode === "upstream_error"
          ? null
          : `the failure is not transient (${a.failureMode}); retrying repeats it`;
    case "refresh":
      return a.failureMode === "host_ejection" && !a.cause
        ? null
        : a.cause
          ? `the fault is in configuration (${a.cause.field}); refreshing endpoints does not change it`
          : "no stale endpoint or cache was observed";
    case "circuit_break":
      return a.failureMode === "pool_overflow"
        ? "the pool limit already sheds like a breaker; breaking harder drops more payments"
        : `breaking the circuit to ${dest} turns partial failure into total failure`;
    case "fall_back":
      return `no fallback route is configured for ${dest}`;
    case "roll_back":
      return a.cause ? previousStateBroken(ctx) : "no attributed change to roll back";
    case "quarantine":
      return assessment.blastRadius.crashLooping.length > 0 && !a.cause
        ? null
        : "no single unhealthy instance to isolate";
    case "escalate":
      return null;
  }
}

/** A rollback only helps if the previous value was healthy (scenario H: the prior revision is broken too). */
function previousStateBroken(ctx: Context): string | null {
  const cause = ctx.attribution.cause!;
  const mech = ctx.config.attribution.mechanisms.find((m) => m.mode === ctx.attribution.failureMode);
  const field = mech?.fields.find((f) => cause.field.includes(f.match));
  if (!field) return null;
  const previousHost = hostOf(cause.previousValue);
  const broken = ctx.set.metrics.find(
    (m) =>
      m.name === field.metric &&
      Object.values(m.labels).some((v) => v.includes("||") && hostOf(v) === previousHost) &&
      (field.when === "zero" ? m.value === 0 : m.value > 0),
  );
  return broken
    ? `the previous value ${cause.previousValue} is also unhealthy (${field.metric} = ${broken.value}, ${broken.id}); rolling back would not restore service`
    : null;
}

function rollbackHolds(ctx: Context): Hold[] {
  const cause = ctx.attribution.cause!;
  const { safety } = ctx.config;
  const holds: Hold[] = [];
  const evaluatedAt = Date.parse(ctx.set.window.end);
  // A change is "recent" from its latest human touch — commit or merge — or from the sync that put
  // it live, whichever is later (§17: commit, merge and sync are recorded separately).
  const bot = new RegExp(safety.botAuthorPattern, "i");
  const { change } = cause;
  const touches = [
    { who: change.author, what: "committed", at: change.committedAt },
    ...(change.merger && change.mergedAt
      ? [{ who: change.merger, what: "merged", at: change.mergedAt }]
      : []),
  ].filter((t) => !bot.test(t.who));
  if (touches.length > 0) {
    const live = [...touches.map((t) => t.at), ...(change.syncedAt ? [change.syncedAt] : [])];
    const latest = Math.max(...live.map((t) => Date.parse(t)));
    const age = evaluatedAt - latest;
    if (age < safety.humanRecencySeconds * 1000) {
      const who = touches
        .map((t) => `${t.who} ${t.what} it ${minutes(evaluatedAt - Date.parse(t.at))}`)
        .join(", ");
      const synced = change.syncedAt ? `, synced ${minutes(evaluatedAt - Date.parse(change.syncedAt))}` : "";
      holds.push({
        kind: "human_recency",
        detail: `${who}${synced} before evaluation (window ${formatDuration(safety.humanRecencySeconds)}); never auto-reverted`,
      });
    }
  }
  const emergency = new RegExp(safety.emergencyPattern).exec(cause.change.message);
  if (emergency || cause.change.isEmergency)
    holds.push({
      kind: "emergency_change",
      detail: `commit message marks an emergency change${emergency?.groups?.["change_record"] ? ` (${emergency.groups["change_record"]})` : ""}; it may be a deliberate mitigation`,
    });
  const owner = ctx.set.controllers.find(
    (c) =>
      c.selfHeal &&
      c.watches.some((w) => cause.change.repository === w || cause.change.repository.startsWith(`${w}/`)),
  );
  if (owner)
    holds.push({
      kind: "self_heal_conflict",
      detail: `${owner.name} (${owner.style}, self-heal on) owns ${cause.change.repository}: a direct cluster change would be reverted within ${formatDuration(ctx.config.safety.selfHealRevertSeconds)}`,
    });
  return holds;
}

function action(level: LadderLevel, ctx: Context): PlannedAction {
  const reason = unfit(level, ctx);
  const cause = ctx.attribution.cause;
  const base = {
    level,
    applicable: reason === null,
    notApplicableReason: reason,
    target: null,
    field: null,
    desiredValue: null,
    holds: [] as Hold[],
  };
  const services = ctx.services;
  let shaped: Omit<PlannedAction, "requiresApproval" | "approverRole">;
  switch (level) {
    case "retry_with_backoff":
      shaped = {
        ...base,
        description: "Retry failed calls with exponential backoff",
        idempotencyClass: "non-idempotent",
        reversibility: { reversible: false, how: "a retried payment write cannot be un-sent" },
        blastRadius: { services, scope: "every caller of the failing route" },
      };
      break;
    case "refresh":
      shaped = {
        ...base,
        description: "Refresh endpoints / caches for the destination",
        idempotencyClass: "idempotent",
        reversibility: { reversible: true, how: "state is rebuilt from the source of truth" },
        blastRadius: { services, scope: "client-side endpoint tables only" },
      };
      break;
    case "circuit_break":
      shaped =
        ctx.previous?.outcome === "symptom_persists"
          ? {
              ...base,
              description: "Shed load at the edge (local rate limit) so the retry storm can drain",
              holds: [
                {
                  kind: "drops_traffic",
                  detail: `cause removed but the symptom persists (${ctx.previous.symptomResolved.detail}); shedding drops a share of user requests until the storm drains`,
                },
              ],
              idempotencyClass: "idempotent",
              reversibility: { reversible: true, how: "remove the edge rate limit" },
              blastRadius: { services, scope: "edge traffic to the failing route" },
            }
          : {
              ...base,
              description: "Open a circuit breaker on the failing route",
              idempotencyClass: "idempotent",
              reversibility: { reversible: true, how: "close the breaker" },
              blastRadius: { services, scope: "one route" },
            };
      break;
    case "fall_back":
      shaped = {
        ...base,
        description: "Serve the route from a fallback",
        idempotencyClass: "idempotent",
        reversibility: { reversible: true, how: "remove the fallback route" },
        blastRadius: { services, scope: "one route" },
      };
      break;
    case "roll_back":
      shaped = {
        ...base,
        description: cause
          ? `Revert ${cause.objectKind}/${cause.objectName} ${cause.field} ${cause.currentValue} → ${cause.previousValue} via a Git pull request`
          : "Revert the attributed change",
        target: cause ? `${cause.objectKind}/${cause.objectName}` : null,
        field: cause?.field ?? null,
        desiredValue: cause?.previousValue ?? null,
        holds: cause && reason === null ? rollbackHolds(ctx) : [],
        idempotencyClass: "idempotent",
        reversibility: {
          reversible: true,
          how: cause
            ? `re-apply ${cause.change.commitSha ? `commit ${cause.change.commitSha}` : cause.change.revisionId} (${cause.field} = ${cause.currentValue})`
            : "re-apply the change",
        },
        blastRadius: {
          services,
          scope: cause
            ? `one field on ${cause.objectKind}/${cause.objectName} (${cause.change.repository}/${cause.change.path})`
            : "one object",
        },
      };
      break;
    case "quarantine":
      shaped = {
        ...base,
        description: `Isolate ${ctx.assessment.blastRadius.crashLooping.join(", ") || "the unhealthy instance"} from traffic`,
        idempotencyClass: "non-idempotent",
        reversibility: { reversible: true, how: "return the instance to the load-balancing pool" },
        blastRadius: { services, scope: "one instance" },
      };
      break;
    case "escalate":
      shaped = {
        ...base,
        description: "Hand the incident to a human with the full evidence bundle",
        idempotencyClass: "idempotent",
        reversibility: { reversible: true, how: "a human resumes or hands back ownership" },
        blastRadius: { services: [], scope: "no system change" },
      };
      break;
  }
  const holds = [...shaped.holds];
  if (shaped.applicable && level !== "escalate") {
    if (shaped.idempotencyClass !== "idempotent")
      holds.push({
        kind: "non_idempotent",
        detail: `${level} is ${shaped.idempotencyClass}: a replay could apply the effect twice`,
      });
    if (!shaped.reversibility.reversible)
      holds.push({ kind: "irreversible", detail: shaped.reversibility.how });
  }
  return withAutonomy(
    { ...shaped, holds, requiresApproval: false, approverRole: null },
    ctx.level,
    ctx.config.autonomy.l3Allowlist,
  );
}

/** L3 may run allowlisted levels within guardrails: there a traffic-dropping step needs no human. */
const waivedAt = (level: AutonomyLevel, action: LadderLevel, allowlist: readonly string[]) =>
  level === "L3" && allowlist.includes(action);

/**
 * Re-derives the autonomy hold and the approval need of one planned action for an autonomy level —
 * the same rule as the safety gate's autonomy link, so a plan never promises what the gate refuses.
 * Used when the plan is built and again when an operator changes the incident's autonomy level.
 */
export function withAutonomy(
  action: PlannedAction,
  level: AutonomyLevel,
  allowlist: readonly string[],
): PlannedAction {
  const runnable = action.applicable && action.level !== "escalate";
  const waived = waivedAt(level, action.level, allowlist);
  const holds = action.holds.filter((h) => h.kind !== "autonomy");
  if (runnable && !waived)
    holds.push({
      kind: "autonomy",
      detail: `autonomy ${level} needs a human approval for ${action.level.replace(/_/g, " ")}`,
    });
  const blocking = holds.filter((h) => !(h.kind === "drops_traffic" && waived));
  const requiresApproval = runnable && blocking.length > 0;
  return {
    ...action,
    holds,
    requiresApproval,
    approverRole: requiresApproval
      ? action.level === "roll_back"
        ? "platform-engineer"
        : "on-call-sre"
      : null,
  };
}

/** A stored plan re-evaluated at another autonomy level (ids and order kept). */
export function planAtAutonomy<P extends { readonly actions: readonly PlannedAction[] }>(
  plan: P,
  level: AutonomyLevel,
  allowlist: readonly string[],
): P {
  return { ...plan, actions: plan.actions.map((a) => withAutonomy(a, level, allowlist)) };
}

export function planRecovery(
  attribution: Attribution,
  assessment: Assessment,
  set: ObservationSet,
  config: PlatformConfig,
  previous: Verification | null = null,
  level: AutonomyLevel = config.autonomy.defaultLevel,
): RecoveryPlan {
  const services = [
    ...new Set([
      ...attribution.destinations,
      ...assessment.blastRadius.affectedServices.map((s) => s.service),
    ]),
  ];
  const ctx: Context = { attribution, assessment, set, config, services, previous, level };
  const actions = RECOVERY_LADDER.map((level) => action(level, ctx));
  const recommended = actions.find((a) => a.applicable)!;
  const autoEligible = recommended.level !== "escalate" && !recommended.requiresApproval;
  const summary =
    recommended.level === "escalate"
      ? `escalate: no lower ladder level fits — ${
          actions.find((a) => a.level === "roll_back")?.notApplicableReason ?? "nothing to act on"
        }.`
      : `${recommended.level}: ${recommended.description}. ` +
        (recommended.requiresApproval
          ? `Held for ${recommended.approverRole} approval: ${recommended.holds.map((h) => h.detail).join("; ")}.`
          : "Idempotent, reversible and not touching a recent human change: may proceed within the autonomy level.");
  return { actions, recommended: recommended.level, autoEligible, summary };
}
