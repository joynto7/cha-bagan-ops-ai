/**
 * Simulated cluster (fault-injection harness, labelled simulated). Holds the live value of the faulty
 * object's field per environment, models the GitOps controller, and emits the telemetry that follows
 * from whatever value is actually running — so verification depends on state, never on a scenario id.
 *
 * The plant model comes from the fixture's `plant` section and is validated here (ACL); the domain
 * never sees it. A direct change to an object a self-healing controller owns is reverted by that
 * controller (two controllers fighting, scenario G); a change synced from Git is kept.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { IndicatorBucket, PostActionWindow } from "../../core/index.js";
import type { Clock } from "../../ports/clock.js";
import type { RemediationCommand, RemediationOutcome, SagaStep } from "../../ports/remediation.js";

const PlantSchema = z.object({
  object: z.string(),
  field: z.string(),
  value: z.string(),
  repository: z.string(),
  faulty_values: z.array(z.string()),
  requests_per_minute: z.number().positive(),
  fault: z.object({
    failure_ratio: z.number().min(0).max(1),
    retries_per_failure: z.number().int().min(0),
    metric: z.object({ name: z.string(), labels: z.record(z.string(), z.string()), per_minute: z.number() }),
  }),
  healthy_metric_value: z.number(),
  after_fix: z.object({
    failure_ratio: z.number().min(0).max(1),
    retries_per_failure: z.number().int().min(0),
    drained_by: z.string().optional(),
    shed_ratio: z.number().min(0).max(1).optional(),
  }),
});
type Plant = z.infer<typeof PlantSchema>;

const FileSchema = z
  .object({
    plant: PlantSchema.optional(),
    controllers: z
      .array(
        z.object({
          name: z.string(),
          style: z.string(),
          self_heal: z.boolean(),
          watches: z.array(z.string()),
        }),
      )
      .default([]),
  })
  .loose();

interface EnvState {
  readonly plant: Plant | null;
  readonly selfHeal: { name: string; style: string } | null;
  value: string | null;
  shedding: boolean;
  changedAt: Date;
  readonly log: { at: string; value: string | null; by: string }[];
}

export class UnknownEnvironmentError extends Error {
  constructor(environment: string) {
    super(`no simulated system for environment "${environment}"`);
    this.name = "UnknownEnvironmentError";
  }
}

export class SimulatedCluster {
  private readonly envs = new Map<string, EnvState>();
  private readonly outcomes = new Map<string, RemediationOutcome>();
  private readonly applied = new Map<
    string,
    { environment: string; before: string | null; shedding: boolean }
  >();

  constructor(
    private readonly fixturesDir: string,
    private readonly clock: Clock,
    private readonly selfHealRevertSeconds: number,
  ) {}

  /** `<reading>/<scenario>` → that scenario's plant; loaded once, then kept as live state. */
  async env(environment: string): Promise<EnvState> {
    const known = this.envs.get(environment);
    if (known) return known;
    const [reading, scenario] = environment.split("/");
    if (!reading || !scenario || !/^[A-Z]$/.test(scenario)) throw new UnknownEnvironmentError(environment);
    const dir = reading === "corrected" ? join(this.fixturesDir, "corrected") : this.fixturesDir;
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(join(dir, `scenario-${scenario}.compact.json`), "utf8"));
    } catch {
      throw new UnknownEnvironmentError(environment);
    }
    const file = FileSchema.parse(raw);
    const plant = file.plant ?? null;
    const owner = plant
      ? file.controllers.find(
          (c) =>
            c.self_heal &&
            c.watches.some((w) => plant.repository === w || plant.repository.startsWith(`${w}/`)),
        )
      : undefined;
    const state: EnvState = {
      plant,
      selfHeal: owner ? { name: owner.name, style: owner.style } : null,
      value: plant?.value ?? null,
      shedding: false,
      changedAt: this.clock.now(),
      log: [],
    };
    this.envs.set(environment, state);
    return state;
  }

  seen(key: string): RemediationOutcome | undefined {
    const original = this.outcomes.get(key);
    return original ? { ...original, replayed: true } : undefined;
  }

  remember(outcome: RemediationOutcome): RemediationOutcome {
    if (!outcome.replayed) this.outcomes.set(outcome.idempotencyKey, outcome);
    return outcome;
  }

  /** Apply a change. `via` is who applies it: "direct" (kubectl-style) or the GitOps controller syncing Git. */
  async apply(command: RemediationCommand, via: "direct" | "controller"): Promise<RemediationOutcome> {
    const replay = this.seen(command.idempotencyKey);
    if (replay) return replay;
    const env = await this.env(command.environment);
    const steps: SagaStep[] = [];
    const before = env.value;

    if (command.action === "circuit_break") {
      env.shedding = true;
      env.changedAt = this.clock.now();
      steps.push({
        name: "apply",
        status: "done",
        detail: `edge local rate limit enabled on ${command.target}`,
      });
      this.applied.set(command.idempotencyKey, { environment: command.environment, before, shedding: false });
      return this.remember({
        idempotencyKey: command.idempotencyKey,
        applied: true,
        replayed: false,
        detail: "load shedding enabled at the edge",
        before: { shedding: false },
        after: { shedding: true },
        steps,
      });
    }

    const plant = env.plant;
    if (
      !plant ||
      command.target !== plant.object ||
      command.field !== plant.field ||
      command.desiredValue === undefined
    )
      return this.remember({
        idempotencyKey: command.idempotencyKey,
        applied: false,
        replayed: false,
        detail: `${command.target} ${command.field ?? ""} is not a changeable field in this system`,
        steps: [{ name: "apply", status: "failed", detail: "unknown target or field" }],
      });

    env.value = command.desiredValue;
    env.changedAt = this.clock.now();
    env.log.push({ at: env.changedAt.toISOString(), value: env.value, by: via });
    steps.push({
      name: "apply",
      status: "done",
      detail: `${plant.object} ${plant.field}: ${before} → ${env.value} (${via})`,
    });

    if (via === "direct" && env.selfHeal) {
      // The controller reconciles the object back to what Git says, within its self-heal interval.
      env.value = before;
      env.log.push({ at: env.changedAt.toISOString(), value: before, by: env.selfHeal.name });
      steps.push({
        name: "self_heal",
        status: "failed",
        detail: `${env.selfHeal.name} (${env.selfHeal.style}, self-heal) reverted the out-of-band change to ${before} within ${this.selfHealRevertSeconds}s`,
      });
    }
    const kept = env.value === command.desiredValue;
    this.applied.set(command.idempotencyKey, {
      environment: command.environment,
      before,
      shedding: env.shedding,
    });
    return this.remember({
      idempotencyKey: command.idempotencyKey,
      applied: kept,
      replayed: false,
      detail: kept
        ? `${plant.object} ${plant.field} is now ${env.value}`
        : `the change did not stick: ${steps.at(-1)!.detail}`,
      before: { [plant.field]: before },
      after: { [plant.field]: env.value },
      steps,
    });
  }

  async undo(key: string): Promise<RemediationOutcome> {
    const record = this.applied.get(key);
    if (!record)
      return {
        idempotencyKey: key,
        applied: false,
        replayed: false,
        detail: "nothing to compensate",
        steps: [],
      };
    const env = await this.env(record.environment);
    const was = env.value;
    env.value = record.before;
    env.shedding = record.shedding;
    env.changedAt = this.clock.now();
    this.applied.delete(key);
    return {
      idempotencyKey: key,
      applied: true,
      replayed: false,
      detail: `compensated: value restored ${was} → ${env.value}`,
      steps: [{ name: "compensate", status: "compensated", detail: `restored ${env.value}` }],
    };
  }

  /** Telemetry after the last change: the fault reproduces while a faulty value runs. */
  async observeAfter(environment: string, seconds: number, bucketSeconds: number): Promise<PostActionWindow> {
    const env = await this.env(environment);
    const plant = env.plant;
    if (!plant) return { observedValue: null, buckets: [], metrics: [] };
    const faulty = env.value !== null && plant.faulty_values.includes(env.value);
    const drained = !faulty && env.shedding && plant.after_fix.drained_by === "circuit_break";
    const ratio = faulty ? plant.fault.failure_ratio : drained ? 0 : plant.after_fix.failure_ratio;
    const retries = faulty
      ? plant.fault.retries_per_failure
      : drained
        ? 0
        : plant.after_fix.retries_per_failure;
    const perBucket = Math.round((plant.requests_per_minute * bucketSeconds) / 60);
    const shed = drained ? Math.round(perBucket * (plant.after_fix.shed_ratio ?? 0)) : 0;
    const start = env.changedAt.getTime();
    const buckets: IndicatorBucket[] = [];
    for (let i = 0; i * bucketSeconds < seconds; i++) {
      const total = perBucket - shed; // shed requests are mesh rejections, excluded from the SLI
      const failed = Math.round(total * ratio);
      buckets.push({
        start: new Date(start + i * bucketSeconds * 1000).toISOString(),
        end: new Date(start + (i + 1) * bucketSeconds * 1000).toISOString(),
        total,
        failed,
        retried: failed * retries,
      });
    }
    const metricValue = faulty
      ? Math.round((plant.fault.metric.per_minute * seconds) / 60)
      : plant.healthy_metric_value;
    return {
      observedValue: env.value,
      buckets,
      metrics: [
        {
          id: `SIM-${environment}-${start}`,
          name: plant.fault.metric.name,
          labels: plant.fault.metric.labels,
          value: metricValue,
        },
      ],
    };
  }
}
