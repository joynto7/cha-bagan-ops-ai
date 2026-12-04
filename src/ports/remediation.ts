/**
 * Driven: applies remediation (Command + Saga, R5/R11). Adapters: a simulated cluster (direct apply,
 * with a self-healing controller) and a GitOps revert-PR saga on top of it. Every command carries an
 * idempotency key: a replayed key returns the original outcome and applies nothing a second time.
 */
import type { Approval, Channel, IdempotencyClass, LadderLevel, PostActionWindow } from "../core/index.js";

export interface RemediationCommand {
  readonly idempotencyKey: string;
  readonly incidentId: string;
  /** Which system is acted on (for the simulated harness: `<reading>/<scenario>`). */
  readonly environment: string;
  readonly action: LadderLevel;
  readonly target: string; // e.g. "DestinationRule/ledger-service"
  readonly field?: string;
  readonly desiredValue?: string;
  readonly idempotencyClass: IdempotencyClass;
  readonly channel: Channel;
  readonly approval: Approval | null;
  readonly dryRun: boolean;
}

/** One step of the saga, recorded whether it ran, failed or was compensated. */
export interface SagaStep {
  readonly name: string;
  readonly status: "done" | "failed" | "compensated";
  readonly detail: string;
}

export interface RemediationOutcome {
  readonly idempotencyKey: string;
  readonly applied: boolean;
  readonly replayed: boolean; // true when the key was seen before: original outcome returned, no second effect
  readonly detail: string;
  readonly before?: unknown;
  readonly after?: unknown;
  readonly steps: readonly SagaStep[];
}

export interface Remediation {
  execute(command: RemediationCommand): Promise<RemediationOutcome>;
  /** Saga compensation: undo a previously applied command. */
  compensate(idempotencyKey: string): Promise<RemediationOutcome>;
  /** Read the target back and observe the indicator after the action, bucketed for the hold period. */
  observeAfter(
    environment: string,
    target: string,
    field: string | null,
    seconds: number,
    bucketSeconds: number,
  ): Promise<PostActionWindow>;
}
