/**
 * Learning (R14). Operator feedback on an analysis is stored as a fact; this module turns it into
 *  - calibration: attribution precision, correct-abstention rate and evidence-path validity — measured
 *    from what operators recorded and from re-running every evidence query, never from a hidden answer key;
 *  - reusable preferences: a correction ("the cause was the flag flip, not the configmap patch") becomes a
 *    tie-breaker for later analyses with the same dominant failure class. It never overrides mechanism.
 */
import type { ChangeSignature, LearnedPreference, RankOutcome } from "../attribution/rank.js";

export type FeedbackVerdict = "confirmed" | "corrected" | "abstention_right" | "abstention_wrong";

export interface Feedback {
  readonly id: string;
  readonly caseId: string;
  readonly verdict: FeedbackVerdict;
  /** What the system said when the operator judged it. */
  readonly outcome: RankOutcome;
  readonly dominantClass: string | null;
  /** For "corrected": the change the operator says caused it, and the ones it was confused with. */
  readonly chosen: ChangeSignature | null;
  readonly rejected: readonly ChangeSignature[];
  readonly note: string;
  readonly actor: string;
  readonly at: string;
}

export function preferencesFrom(feedback: readonly Feedback[]): LearnedPreference[] {
  return feedback
    .filter((f) => f.verdict === "corrected" && f.chosen && f.dominantClass)
    .map((f) => ({
      id: f.id,
      caseId: f.caseId,
      dominantClass: f.dominantClass!,
      prefer: f.chosen!,
      over: f.rejected,
      note: f.note,
      actor: f.actor,
      at: f.at,
    }));
}

export interface Rate {
  readonly numerator: number;
  readonly denominator: number;
  readonly value: number | null; // null = nothing judged yet
}

export interface Calibration {
  readonly attributionPrecision: Rate;
  readonly correctAbstention: Rate;
  readonly evidencePathValidity: Rate;
  readonly judged: number;
  readonly explanation: readonly string[];
}

const rate = (n: number, d: number): Rate => ({ numerator: n, denominator: d, value: d > 0 ? n / d : null });
const ABSTAINING: readonly RankOutcome[] = ["needs_review", "insufficient_evidence"];

export function calibrate(
  feedback: readonly Feedback[],
  evidencePaths: { readonly valid: number; readonly total: number },
): Calibration {
  // Latest verdict per case wins (an operator may revise a judgement).
  const latest = new Map<string, Feedback>();
  for (const f of [...feedback].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) latest.set(f.caseId, f);
  const judged = [...latest.values()];
  const claims = judged.filter((f) => f.outcome === "attributed" || f.outcome === "dependency");
  const confirmed = claims.filter((f) => f.verdict === "confirmed").length;
  // An abstention is judged only by an explicit right/wrong verdict; a later correction resolves it but
  // does not say whether abstaining was the right call.
  const abstained = judged.filter(
    (f) =>
      ABSTAINING.includes(f.outcome) &&
      (f.verdict === "abstention_right" || f.verdict === "abstention_wrong"),
  );
  const rightAbstain = abstained.filter((f) => f.verdict === "abstention_right").length;
  return {
    attributionPrecision: rate(confirmed, claims.length),
    correctAbstention: rate(rightAbstain, abstained.length),
    evidencePathValidity: rate(evidencePaths.valid, evidencePaths.total),
    judged: judged.length,
    explanation: [
      `precision = claims an operator confirmed / claims judged (${confirmed}/${claims.length})`,
      `correct abstention = abstentions an operator agreed with / abstentions judged (${rightAbstain}/${abstained.length})`,
      `evidence-path validity = evidence queries that re-run and return the cited records / all evidence queries (${evidencePaths.valid}/${evidencePaths.total})`,
    ],
  };
}
