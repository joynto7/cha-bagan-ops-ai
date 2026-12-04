/**
 * Remediation through Git as a Saga (R11), simulated: revert commit → pull request → human approval →
 * CI → merge → controller sync confirmed. Each completed step has a compensation; when a step fails,
 * the completed ones are compensated in reverse order and the outcome says where it stopped.
 * A direct channel goes straight to the cluster (and meets the self-heal controller there).
 */
import type { PostActionWindow } from "../../core/index.js";
import type {
  Remediation,
  RemediationCommand,
  RemediationOutcome,
  SagaStep,
} from "../../ports/remediation.js";
import type { SimulatedCluster } from "./simulated-cluster.js";

/**
 * Fault injection for demos and tests: make one saga step fail for an environment, or
 * `self_heal`: the controller reverts the change right after syncing it.
 */
export type SagaFaults = Readonly<Record<string, string>>; // environment → step name

const shortHash = (s: string) => {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return (h >>> 0).toString(16).padStart(8, "0").slice(0, 7);
};

export class GitOpsRemediation implements Remediation {
  private readonly compensations = new Map<string, () => Promise<void>>();

  constructor(
    private readonly cluster: SimulatedCluster,
    private readonly faults: SagaFaults = {},
  ) {}

  async execute(command: RemediationCommand): Promise<RemediationOutcome> {
    const replay = this.cluster.seen(command.idempotencyKey);
    if (replay) return replay;
    if (command.channel === "direct" || command.action === "circuit_break")
      return this.cluster.apply(command, "direct");
    if (command.dryRun)
      return {
        idempotencyKey: command.idempotencyKey,
        applied: false,
        replayed: false,
        detail: "dry run: the revert PR would be opened; nothing changed",
        steps: [],
      };

    const sha = shortHash(command.idempotencyKey);
    const steps: SagaStep[] = [];
    const undo: Array<{ name: string; run: () => Promise<string> }> = [];
    const inject = this.faults[command.environment];

    const run = async (
      name: string,
      detail: string,
      compensation?: () => Promise<string>,
      guard?: string,
    ) => {
      if (guard || inject === name) {
        steps.push({ name, status: "failed", detail: guard ?? `${name} failed (injected fault)` });
        return false;
      }
      steps.push({ name, status: "done", detail });
      if (compensation) undo.push({ name, run: compensation });
      return true;
    };

    const ok =
      (await run(
        "revert_commit",
        `commit ${sha} reverts ${command.field} to ${command.desiredValue} on ${command.target}`,
        async () => `revert commit ${sha} dropped`,
      )) &&
      (await run(
        "pull_request",
        `pull request opened for ${sha}`,
        async () => `pull request for ${sha} closed`,
      )) &&
      (await run(
        "approval",
        `approved by ${command.approval?.actor.id} (${command.approval?.actor.role})`,
        undefined,
        command.approval ? undefined : "no human approval recorded; a Git remediation is never self-approved",
      )) &&
      (await run("ci", "checks passed")) &&
      (await run("merge", `merged ${sha}`, async () => `merge of ${sha} reverted by a follow-up commit`));

    let applied: RemediationOutcome | null = null;
    if (ok) {
      if (inject === "sync_confirmed")
        steps.push({
          name: "sync_confirmed",
          status: "failed",
          detail: "controller did not confirm the sync (injected fault)",
        });
      else {
        applied = await this.cluster.apply(command, "controller");
        steps.push({
          name: "sync_confirmed",
          status: applied.applied ? "done" : "failed",
          detail: applied.applied ? `controller synced: ${applied.detail}` : applied.detail,
        });
        if (applied.applied && inject === "self_heal") {
          // Injected fault: the controller tracks a stale revision and reconciles our synced change
          // back. The platform sees its own action reverted (14B alert 3) and the saga compensates.
          await this.cluster.undo(command.idempotencyKey);
          steps.push({
            name: "self_heal",
            status: "failed",
            detail:
              "the GitOps controller reconciled the object back to a stale revision after the sync (injected fault)",
          });
        } else if (applied.applied)
          undo.push({
            name: "sync_confirmed",
            run: async () => (await this.cluster.undo(command.idempotencyKey)).detail,
          });
      }
    }

    const succeeded = steps.every((s) => s.status === "done");
    if (!succeeded)
      for (const step of [...undo].reverse())
        steps.push({ name: step.name, status: "compensated", detail: await step.run() });
    else
      this.compensations.set(
        command.idempotencyKey,
        async () => void (await this.cluster.undo(command.idempotencyKey)),
      );

    const failedStep = steps.find((s) => s.status === "failed");
    return this.cluster.remember({
      idempotencyKey: command.idempotencyKey,
      applied: succeeded,
      replayed: false,
      detail: succeeded
        ? `reverted through Git (${sha}); ${applied?.detail}`
        : `saga stopped at ${failedStep?.name}: ${failedStep?.detail}; completed steps compensated`,
      before: applied?.before,
      after: applied?.after,
      steps,
    });
  }

  async compensate(idempotencyKey: string): Promise<RemediationOutcome> {
    const undo = this.compensations.get(idempotencyKey);
    if (!undo) return this.cluster.undo(idempotencyKey);
    this.compensations.delete(idempotencyKey);
    await undo();
    return {
      idempotencyKey,
      applied: true,
      replayed: false,
      detail: "compensated: a new revert commit restored the previous value",
      steps: [{ name: "compensate", status: "compensated", detail: "previous value restored through Git" }],
    };
  }

  observeAfter(
    environment: string,
    _target: string,
    _field: string | null,
    seconds: number,
    bucketSeconds: number,
  ): Promise<PostActionWindow> {
    return this.cluster.observeAfter(environment, seconds, bucketSeconds);
  }
}
