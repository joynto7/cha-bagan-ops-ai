/**
 * Safety gate (R4/R5), Chain of Responsibility. Every link looks at one concern and either passes
 * with a note or refuses with a code and a reason a person can act on. The first refusal wins, and
 * the trail records what every link before it decided, so a refusal is always explained.
 *
 * Order (CLAUDE.md §4): human recency → emergency → self-heal ownership → idempotency → blast radius →
 * autonomy → approval. A recent human change is checked first so the caller is told about the person.
 */
import type { PlannedAction } from "../decide/recovery-plan.js";
import type { Actor, AutonomyLevel } from "../model/incident.js";

/** Distinct refusals: each has a different remedy (§12 — never one opaque conflict). */
export type RefusalCode =
  | "recent_human_change" // a human changed the target too recently for an automatic action
  | "approval_required" // a named role must approve this exact action first
  | "self_heal_conflict" // another controller owns the object; a direct change would be reverted
  | "not_applicable"; // the ladder level does not fit this failure

/** How the change reaches the system: a Git revert PR the GitOps controller syncs, or a direct apply. */
export type Channel = "git" | "direct";

export interface Approval {
  readonly actor: Actor;
  readonly at: string;
  readonly note: string;
}

export interface GateRequest {
  readonly action: PlannedAction;
  readonly channel: Channel;
  readonly approval: Approval | null;
  readonly autonomy: AutonomyLevel;
  readonly l3Allowlist: readonly string[];
}

export interface GateStep {
  readonly link: string;
  readonly verdict: "pass" | "refuse";
  readonly detail: string;
}

export interface GateDecision {
  readonly allowed: boolean;
  readonly code: RefusalCode | null;
  readonly detail: string;
  readonly approverRole: string | null;
  readonly trail: readonly GateStep[];
}

type Link = (r: GateRequest) => { refuse: RefusalCode | null; detail: string };

const hold = (r: GateRequest, kind: string) => r.action.holds.find((h) => h.kind === kind);
/** A named human holding the action's approver role (or engineering-manager) — never the agent. */
const humanApproved = (r: GateRequest) =>
  r.approval !== null &&
  r.approval.actor.role !== "agent" &&
  r.approval.actor.role !== "system" &&
  [r.action.approverRole ?? "on-call-sre", "engineering-manager"].includes(r.approval.actor.role);

const LINKS: ReadonlyArray<readonly [string, Link]> = [
  [
    "applicability",
    (r) =>
      r.action.applicable
        ? { refuse: null, detail: `${r.action.level} fits this failure` }
        : { refuse: "not_applicable", detail: r.action.notApplicableReason ?? "level does not fit" },
  ],
  [
    "human_recency",
    (r) => {
      const h = hold(r, "human_recency");
      if (!h) return { refuse: null, detail: "no human change inside the recency window" };
      return humanApproved(r)
        ? { refuse: null, detail: `${h.detail} — a human (${r.approval!.actor.role}) approved acting anyway` }
        : { refuse: "recent_human_change", detail: `${h.detail}; offered for review instead of acting` };
    },
  ],
  [
    "emergency",
    (r) => {
      const h = hold(r, "emergency_change");
      if (!h) return { refuse: null, detail: "not an emergency change" };
      return humanApproved(r)
        ? { refuse: null, detail: `${h.detail} — approved by ${r.approval!.actor.role}` }
        : { refuse: "approval_required", detail: h.detail };
    },
  ],
  [
    "self_heal_ownership",
    (r) => {
      const h = hold(r, "self_heal_conflict");
      if (!h) return { refuse: null, detail: "no self-healing controller owns the target" };
      // A direct change would be reverted by the controller (two controllers fighting). Going through
      // Git makes the controller apply our revert instead of undoing it; approval does not change that.
      return r.channel === "direct"
        ? { refuse: "self_heal_conflict", detail: `${h.detail}; refused: two controllers would contend` }
        : { refuse: null, detail: `${h.detail}; going through Git so the controller syncs the revert` };
    },
  ],
  [
    "idempotency",
    (r) => {
      const h = hold(r, "non_idempotent") ?? hold(r, "irreversible");
      if (!h) return { refuse: null, detail: `${r.action.idempotencyClass}, ${r.action.reversibility.how}` };
      return humanApproved(r)
        ? { refuse: null, detail: `${h.detail} — approved by ${r.approval!.actor.role}` }
        : { refuse: "approval_required", detail: h.detail };
    },
  ],
  ["blast_radius", (r) => ({ refuse: null, detail: `scope: ${r.action.blastRadius.scope}` })],
  [
    "autonomy",
    (r) => {
      if (humanApproved(r)) return { refuse: null, detail: `executing at L2: a named human approved` };
      if (r.autonomy === "L3" && r.l3Allowlist.includes(r.action.level))
        return { refuse: null, detail: `L3 allows ${r.action.level} within guardrails` };
      return {
        refuse: "approval_required",
        detail: `autonomy ${r.autonomy} does not allow ${r.action.level} without a human approval`,
      };
    },
  ],
  [
    "approval",
    (r) =>
      r.action.requiresApproval && !humanApproved(r)
        ? {
            refuse: "approval_required",
            detail: r.approval
              ? `${r.approval.actor.role} cannot approve ${r.action.level}; held for ${r.action.approverRole} approval`
              : `held for ${r.action.approverRole} approval`,
          }
        : {
            refuse: null,
            detail: r.approval ? `approved by ${r.approval.actor.role}` : "no approval needed",
          },
  ],
];

export function checkSafety(request: GateRequest): GateDecision {
  const trail: GateStep[] = [];
  for (const [link, run] of LINKS) {
    const { refuse, detail } = run(request);
    trail.push({ link, verdict: refuse ? "refuse" : "pass", detail });
    if (refuse)
      return {
        allowed: false,
        code: refuse,
        detail,
        approverRole: request.action.approverRole ?? "on-call-sre",
        trail,
      };
  }
  return { allowed: true, code: null, detail: "every safety link passed", approverRole: null, trail };
}
