/**
 * One AutoFix run: everything decided about one error signature at one release, plus its append-only
 * history (Event Sourcing — the history is the source of truth for what happened and who did it).
 */
import type { AgentTrace } from "./agent.js";
import type { AutofixEventType, AutofixStatus } from "./lifecycle.js";
import type {
  Actor,
  AutofixDecision,
  Baseline,
  CandidateVerification,
  ErrorSignature,
  HumanActivity,
  Localization,
  PatchCandidate,
  PatchPolicyResult,
  SuspectChange,
  Triage,
} from "./model.js";

export interface AutofixHistoryEvent {
  readonly type: AutofixEventType;
  readonly at: string;
  readonly actor: Actor;
  readonly note: string;
  readonly data?: unknown;
}

export interface ChangeRequestRecord {
  readonly id: string;
  readonly url: string | null;
  readonly branch: string;
  readonly headRevision: string;
  readonly mergedRevision: string | null;
  readonly revertRevision: string | null;
}

export interface CandidateRecord {
  readonly candidate: PatchCandidate;
  readonly policy: PatchPolicyResult;
  readonly verification: CandidateVerification | null;
}

export interface AutofixRun {
  readonly id: string;
  /** Idempotency key: `${fingerprint}@${revision}`. Re-analysing returns this run, never a second PR. */
  readonly key: string;
  readonly status: AutofixStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly service: string;
  readonly revision: string | null;
  readonly signature: ErrorSignature;
  readonly triage: Triage | null;
  readonly localization: Localization | null;
  readonly suspect:
    | (Pick<SuspectChange, "revision" | "parentRevision" | "author" | "committedAt" | "message"> & {
        readonly paths: readonly string[];
      })
    | null;
  readonly baseline: Baseline | null;
  readonly candidates: readonly CandidateRecord[];
  readonly chosenCandidateId: string | null;
  readonly decision: AutofixDecision | null;
  readonly humanActivity: readonly HumanActivity[];
  readonly changeRequest: ChangeRequestRecord | null;
  readonly monitor: {
    readonly startedAt: string;
    readonly fixRevision: string;
    readonly eventsAfterFix: number;
    readonly checkedAt: string | null;
  } | null;
  readonly usage: { readonly sandboxRuns: number; readonly candidates: number; readonly modelTokens: number };
  /** Present when the remediation agent ran: its steps, review and regression test. */
  readonly agent?: AgentTrace | null;
  readonly history: readonly AutofixHistoryEvent[];
}
