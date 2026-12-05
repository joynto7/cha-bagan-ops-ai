/**
 * AutoFix safety gate — Chain of Responsibility, like the incident safety gate (src/core/safety).
 * Every link checks one concern and passes with a note or refuses with a code; the first refusal wins
 * and the trail keeps what every earlier link decided.
 *
 * enabled → triage → localisation → candidate → patch policy → reproduced → fixed → no regression →
 * human activity → budget → autonomy (+ caps: injection, revert of a recent human change, allow-list).
 *
 * Proof is required before anything leaves the sandbox: a patch that did not make a failing
 * reproduction pass, with the whole suite green, is at most a suggestion — never a change request.
 */
import type {
  AutofixConfig,
  AutofixDecision,
  AutofixGateStep,
  AutofixOutcome,
  AutofixRefusalCode,
  Baseline,
  CandidateVerification,
  HumanActivity,
  Localization,
  PatchCandidate,
  PatchPolicyResult,
  SuspectChange,
  Triage,
} from "./model.js";

export interface AutofixGateRequest {
  readonly config: AutofixConfig;
  readonly triage: Triage;
  readonly localization: Localization | null;
  readonly candidate: PatchCandidate | null;
  readonly policy: PatchPolicyResult | null;
  readonly baseline: Baseline | null;
  readonly verification: CandidateVerification | null;
  readonly humanActivity: readonly HumanActivity[];
  readonly suspect: SuspectChange | null;
  readonly budgetExhausted: boolean;
  readonly now: Date;
}

type LinkResult = { refuse: AutofixRefusalCode | null; detail: string; fallback?: AutofixOutcome };
type Link = (r: AutofixGateRequest) => LinkResult;

const pass = (detail: string): LinkResult => ({ refuse: null, detail });

const LINKS: ReadonlyArray<readonly [string, Link]> = [
  [
    "enabled",
    (r) =>
      r.config.enabled ? pass("autofix enabled") : { refuse: "disabled", detail: "autofix.enabled is false" },
  ],
  [
    "triage",
    (r) =>
      r.triage.autofixEligible
        ? pass(r.triage.reason)
        : {
            refuse: "not_a_code_defect",
            detail: `${r.triage.defectClass}: ${r.triage.reason}${r.triage.handoff ? ` → handed to ${r.triage.handoff}` : ""}`,
          },
  ],
  [
    "localization",
    (r) =>
      r.localization?.primary && r.localization.confidence >= r.config.minConfidence
        ? pass(`${r.localization.reason} (confidence ${r.localization.confidence})`)
        : {
            refuse: "not_localized",
            detail: r.localization?.primary
              ? `localisation confidence ${r.localization.confidence} < ${r.config.minConfidence}: ${r.localization.reason}`
              : (r.localization?.reason ?? "not localised"),
          },
  ],
  [
    "candidate",
    (r) =>
      r.candidate
        ? pass(
            `${r.candidate.strategy} (${r.candidate.source}, confidence ${r.candidate.confidence}): ${r.candidate.title}`,
          )
        : {
            refuse: "no_candidate",
            detail: "no strategy recognised this defect; escalated with the diagnosis",
          },
  ],
  [
    "patch_policy",
    (r) =>
      r.policy?.allowed
        ? pass(`${r.policy.stats.files} file(s), +${r.policy.stats.added}/-${r.policy.stats.removed} lines`)
        : {
            refuse: "policy_violation",
            detail:
              (r.policy?.violations ?? []).map((v) => `${v.rule}: ${v.detail}`).join("; ") ||
              "policy not evaluated",
          },
  ],
  [
    "reproduced",
    (r) =>
      r.baseline?.reproduced
        ? pass(r.baseline.detail)
        : {
            refuse: "not_reproduced",
            detail: `${r.baseline?.detail ?? "no baseline run"} — without a failing reproduction a fix cannot be proven`,
            fallback: "suggest",
          },
  ],
  [
    "fixed",
    (r) =>
      r.verification?.fixed
        ? pass("every sampled input now passes the reproduction")
        : {
            refuse: "fix_not_proven",
            detail: r.verification?.detail ?? "candidate not verified",
            fallback: "suggest",
          },
  ],
  [
    "no_regression",
    (r) =>
      r.verification?.noRegression
        ? pass("build and full test suite green after the patch")
        : { refuse: "regression", detail: r.verification?.detail ?? "suite not run" },
  ],
  [
    "human_activity",
    (r) => {
      const paths = new Set(r.candidate?.edits.map((e) => e.path) ?? []);
      const since = r.now.getTime() - r.config.humanRecencySeconds * 1000;
      const live = r.humanActivity.filter(
        (h) => Date.parse(h.at) >= since && h.paths.some((p) => paths.has(p)),
      );
      if (live.length === 0)
        return pass("no human branch, PR or commit on these files inside the recency window");
      const h = live[0]!;
      return {
        refuse: "human_working_on_it",
        detail: `${h.author} is working on ${h.paths.join(", ")} (${h.kind} ${h.ref}, ${h.at}); the verified patch is attached as a suggestion instead of a competing change`,
        fallback: "suggest",
      };
    },
  ],
  [
    "budget",
    (r) =>
      r.budgetExhausted
        ? {
            refuse: "budget_exhausted",
            detail: "candidate/sandbox/wall-clock budget exhausted",
            fallback: "suggest",
          }
        : pass("within budget"),
  ],
];

export function checkAutofix(r: AutofixGateRequest): AutofixDecision {
  const trail: AutofixGateStep[] = [];
  const approverRoles = r.config.approverRoles;
  for (const [link, check] of LINKS) {
    const res = check(r);
    if (res.refuse) {
      trail.push({ link, verdict: "refuse", detail: res.detail });
      const outcome: AutofixOutcome =
        res.fallback === "suggest" && r.candidate && r.config.autonomy !== "L0" ? "suggest" : "refuse";
      return { outcome, code: res.refuse, approvalRequired: false, approverRoles, detail: res.detail, trail };
    }
    trail.push({ link, verdict: "pass", detail: res.detail });
  }

  // Autonomy: how far a proven patch may go on its own.
  const level = r.config.autonomy;
  const decide = (outcome: AutofixOutcome, approvalRequired: boolean, detail: string): AutofixDecision => {
    trail.push({ link: "autonomy", verdict: "pass", detail });
    return { outcome, code: null, approvalRequired, approverRoles, detail, trail };
  };
  if (level === "L0")
    return decide("observe", false, "L0 Observe: diagnosis and verified patch recorded, nothing proposed");
  if (level === "L1")
    return decide(
      "suggest",
      false,
      "L1 Suggest: verified patch offered to the owner, no change request opened",
    );
  if (level === "L2")
    return decide(
      "open_change_request",
      true,
      `L2: change request opened; merging needs a human (${approverRoles.join(" / ")})`,
    );

  const caps: string[] = [];
  const candidate = r.candidate!;
  if (!r.config.l3Allowlist.includes(candidate.strategy))
    caps.push(`strategy ${candidate.strategy} is not on the L3 allow-list`);
  if (r.triage.injection.flagged)
    caps.push(
      `production text contained suspected instructions to an agent (${new Set(r.triage.injection.matches.map((m) => m.pattern)).size} pattern(s), ${r.triage.injection.matches.length} place(s)) — recorded, not followed`,
    );
  if (candidate.source === "revert" && r.suspect) {
    const age = (r.now.getTime() - Date.parse(r.suspect.committedAt)) / 1000;
    if (age < r.config.humanRecencySeconds)
      caps.push(`reverting ${r.suspect.author}'s change from ${Math.round(age / 60)} min ago needs a human`);
  }
  if (candidate.source === "llm") caps.push("model-written patches always need a human reviewer");
  for (const c of caps) trail.push({ link: "autonomy_cap", verdict: "note", detail: c });
  return caps.length > 0
    ? decide("open_change_request", true, `L3 capped to approval: ${caps.join("; ")}`)
    : decide("merge", false, `L3: ${candidate.strategy} is allow-listed and proven; merged without waiting`);
}
