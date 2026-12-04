/**
 * Config adapter: reads `config/platform.yaml`, validates it with zod and translates it into the
 * domain's PlatformConfig. Invalid files are rejected with the path of the offending field.
 * `watchConfig` re-reads on change so indicators recompute on the same stored data (no re-ingest).
 */
import { readFileSync, unwatchFile, watchFile } from "node:fs";
import { parse } from "yaml";
import { z } from "zod";
import { parseDuration } from "../../core/duration.js";
import type { PlatformConfig } from "../../core/model/config.js";

const duration = z.string().refine(
  (s) => {
    try {
      parseDuration(s);
      return true;
    } catch {
      return false;
    }
  },
  { message: "expected a duration such as 30s, 5m, 1h or 3d" },
);
const regex = z.string().refine(
  (s) => {
    try {
      new RegExp(s);
      return true;
    } catch {
      return false;
    }
  },
  { message: "expected a valid regular expression" },
);
const objective = z.number().gt(0).lt(1);
const slo = z.object({
  objective,
  window_days: z.number().int().positive(),
  budgeting_method: z.enum(["occurrences", "timeslices"]),
});

const Schema = z
  .object({
    edge: z.object({
      measured_at: z.string().min(1),
      path: z.array(z.string()).min(1),
      off_edge: z.array(z.string()),
    }),
    sli: z.object({
      metrics: z.object({ total: z.string(), errors: z.string(), service_label: z.string() }),
      aggregate_label_value: z.string(),
    }),
    slo: z.object({ defaults: slo, services: z.record(z.string(), slo.partial()).default({}) }),
    burn_ladder: z.object({
      tiers: z
        .array(
          z.object({
            tier: z.number().int().positive(),
            burn_rate: z.number().positive(),
            long_window: duration,
            short_window: duration,
            action: z.enum(["page", "ticket"]),
          }),
        )
        .min(1),
      missing_long_window_assumption: z.enum(["clean_prior", "sustained"]),
    }),
    exclusions: z.array(
      z.object({
        id: z.string().min(1),
        enabled: z.boolean(),
        description: z.string(),
        request_match: z
          .object({
            field: z.string().min(1),
            equals: z.union([z.string(), z.number(), z.boolean()]).optional(),
            greater_than: z.number().optional(),
          })
          .refine((m) => (m.equals === undefined) !== (m.greater_than === undefined), {
            message: "request_match needs exactly one of equals / greater_than",
          }),
        metric_match: z.object({ label: z.string().min(1), equals: z.string() }),
      }),
    ),
    severity: z.object({
      sev1_requires_page_tier: z.boolean(),
      sev1_projection_window: duration,
      canary_unhealthy_error_rate: z.number().gt(0).lte(1),
    }),
    signals: z.object({
      crashloop: z.object({
        metric: z.string(),
        label: z.string(),
        equals: z.string(),
        subject_label: z.string(),
      }),
      upstream_requests: z.string(),
      upstream_retries: z.string(),
      local_rate_limited: z.string(),
    }),
    safety: z
      .object({
        human_recency_window: duration,
        emergency_pattern: regex,
        bot_author_pattern: regex,
        self_heal_revert_interval: duration,
      })
      .loose(),
    autonomy: z
      .object({
        default_level: z.enum(["L0", "L1", "L2", "L3"]),
        l3_allowlist: z.array(z.string().min(1)),
      })
      .loose(),
    agent_budget: z
      .object({
        per_incident: z.object({
          max_steps: z.number().int().positive(),
          max_tool_calls: z.number().int().positive(),
          max_tokens: z.number().int().positive(),
          max_wall_clock: duration,
        }),
        per_hour: z.object({ max_executed_actions: z.number().int().positive() }),
        loop_detection: z.object({ identical_plan_repeats: z.number().int().positive() }),
      })
      .loose(),
    guardrails: z.object({ input: z.object({ injection_patterns: z.array(regex).min(1) }) }).loose(),
    verification: z
      .object({
        hold_period: duration,
        bucket: duration,
        max_attempts: z.number().int().positive(),
      })
      .loose(),
    attribution: z.object({
      mechanisms: z
        .array(
          z.object({
            mode: z.enum([
              "pool_overflow",
              "host_ejection",
              "deadline_exceeded",
              "upstream_error",
              "rate_limited",
            ]),
            flags: z.array(z.string().min(1)).min(1),
            object_kinds: z.array(z.string().min(1)).min(1),
            meaning: z.string(),
            fields: z
              .array(
                z.object({
                  match: z.string().min(1),
                  metric: z.string().min(1),
                  when: z.enum(["positive", "zero"]),
                }),
              )
              .min(1),
          }),
        )
        .min(1),
      upstream_health: z.object({ replicas_ready: z.string(), ejections: z.string() }),
    }),
    observe: z.object({
      step: duration,
      merchant_label: z.string().min(1),
      route_label: z.string().min(1),
      latency: z.object({ bucket_metric: z.string().min(1), threshold_le: z.string().min(1), objective }),
      low_traffic_min_events: z.number().int().nonnegative(),
      no_data_after: duration,
    }),
    response_classes: z
      .array(
        z.object({
          id: z.string().min(1),
          flags: z.array(z.string().min(1)).min(1),
          seen_at: z.enum(["local", "both", "destination", "any"]),
          family: z.string().min(1),
          meaning: z.string(),
        }),
      )
      .min(1),
    changes: z.object({
      families: z
        .array(
          z.object({
            id: z.string().min(1),
            layer: z.enum(["mesh", "application"]),
            object_kinds: z.array(z.string().min(1)).min(1),
            fields: z.array(z.string().min(1)).min(1),
            demand_metric: z.string().min(1).optional(),
          }),
        )
        .min(1),
      service_account_pattern: regex,
      onset_tolerance: duration,
      binding_tolerance: duration,
      min_share: z.number().gt(0).lte(1),
      ejection_health_metric: z.string().min(1),
    }),
    dependency: z.object({
      saturation: z.array(z.object({ active: z.string(), max: z.string(), waiting: z.string() })),
    }),
    correlate: z.object({
      max_queries: z.number().int().positive(),
      service_aliases: z.array(z.string().min(1)).min(1),
      alert_group_window: duration,
    }),
  })
  .loose()
  .superRefine((c, ctx) => {
    const families = new Set(c.changes.families.map((f) => f.id));
    c.response_classes.forEach((r, i) => {
      if (!families.has(r.family))
        ctx.addIssue({
          code: "custom",
          path: ["response_classes", i, "family"],
          message: `unknown change family "${r.family}"`,
        });
    });
  });

export class ConfigError extends Error {
  constructor(
    readonly source: string,
    message: string,
  ) {
    super(`${source}: ${message}`);
    this.name = "ConfigError";
  }
}

/** Validates parsed YAML (an unknown value) and maps it to the domain shape. */
export function toPlatformConfig(input: unknown, source = "config"): PlatformConfig {
  const result = Schema.safeParse(input);
  if (!result.success) {
    const issue = result.error.issues[0]!;
    throw new ConfigError(source, `${issue.path.join(".") || "(root)"}: ${issue.message}`);
  }
  const c = result.data;
  const services = Object.fromEntries(
    Object.entries(c.slo.services).map(([name, s]) => [
      name,
      {
        ...(s.objective !== undefined && { objective: s.objective }),
        ...(s.window_days !== undefined && { windowDays: s.window_days }),
        ...(s.budgeting_method !== undefined && { budgetingMethod: s.budgeting_method }),
      },
    ]),
  );
  return {
    edge: { measuredAt: c.edge.measured_at, path: c.edge.path, offEdge: c.edge.off_edge },
    sli: {
      totalMetric: c.sli.metrics.total,
      errorsMetric: c.sli.metrics.errors,
      serviceLabel: c.sli.metrics.service_label,
      aggregateLabelValue: c.sli.aggregate_label_value,
    },
    slo: {
      defaults: {
        objective: c.slo.defaults.objective,
        windowDays: c.slo.defaults.window_days,
        budgetingMethod: c.slo.defaults.budgeting_method,
      },
      services,
    },
    burnLadder: {
      tiers: c.burn_ladder.tiers.map((t) => ({
        tier: t.tier,
        burnRate: t.burn_rate,
        longWindowSeconds: parseDuration(t.long_window),
        shortWindowSeconds: parseDuration(t.short_window),
        action: t.action,
      })),
      missingLongWindowAssumption: c.burn_ladder.missing_long_window_assumption,
    },
    exclusions: c.exclusions.map((e) => ({
      id: e.id,
      enabled: e.enabled,
      description: e.description,
      requestMatch: {
        field: e.request_match.field,
        ...(e.request_match.equals !== undefined && { equals: e.request_match.equals }),
        ...(e.request_match.greater_than !== undefined && { greaterThan: e.request_match.greater_than }),
      },
      metricMatch: e.metric_match,
    })),
    severity: {
      sev1RequiresPageTier: c.severity.sev1_requires_page_tier,
      sev1ProjectionWindowSeconds: parseDuration(c.severity.sev1_projection_window),
      canaryUnhealthyErrorRate: c.severity.canary_unhealthy_error_rate,
    },
    signals: {
      crashloop: {
        metric: c.signals.crashloop.metric,
        label: c.signals.crashloop.label,
        equals: c.signals.crashloop.equals,
        subjectLabel: c.signals.crashloop.subject_label,
      },
      upstreamRequests: c.signals.upstream_requests,
      upstreamRetries: c.signals.upstream_retries,
      localRateLimited: c.signals.local_rate_limited,
    },
    safety: {
      humanRecencySeconds: parseDuration(c.safety.human_recency_window),
      emergencyPattern: c.safety.emergency_pattern,
      botAuthorPattern: c.safety.bot_author_pattern,
      selfHealRevertSeconds: parseDuration(c.safety.self_heal_revert_interval),
    },
    autonomy: { defaultLevel: c.autonomy.default_level, l3Allowlist: c.autonomy.l3_allowlist },
    agentBudget: {
      maxSteps: c.agent_budget.per_incident.max_steps,
      maxToolCalls: c.agent_budget.per_incident.max_tool_calls,
      maxTokens: c.agent_budget.per_incident.max_tokens,
      maxWallClockSeconds: parseDuration(c.agent_budget.per_incident.max_wall_clock),
      maxExecutedActionsPerHour: c.agent_budget.per_hour.max_executed_actions,
      identicalRepeats: c.agent_budget.loop_detection.identical_plan_repeats,
    },
    guardrails: { injectionPatterns: c.guardrails.input.injection_patterns },
    verification: {
      holdPeriodSeconds: parseDuration(c.verification.hold_period),
      bucketSeconds: parseDuration(c.verification.bucket),
      maxAttempts: c.verification.max_attempts,
    },
    attribution: {
      mechanisms: c.attribution.mechanisms.map((m) => ({
        mode: m.mode,
        flags: m.flags,
        objectKinds: m.object_kinds,
        meaning: m.meaning,
        fields: m.fields,
      })),
      upstreamHealth: {
        replicasReady: c.attribution.upstream_health.replicas_ready,
        ejections: c.attribution.upstream_health.ejections,
      },
    },
    observe: {
      stepSeconds: parseDuration(c.observe.step),
      merchantLabel: c.observe.merchant_label,
      routeLabel: c.observe.route_label,
      latency: {
        bucketMetric: c.observe.latency.bucket_metric,
        thresholdLe: c.observe.latency.threshold_le,
        objective: c.observe.latency.objective,
      },
      lowTrafficMinEvents: c.observe.low_traffic_min_events,
      noDataAfterSeconds: parseDuration(c.observe.no_data_after),
    },
    responseClasses: c.response_classes.map((r) => ({
      id: r.id,
      flags: r.flags,
      seenAt: r.seen_at,
      family: r.family,
      meaning: r.meaning,
    })),
    changes: {
      families: c.changes.families.map((f) => ({
        id: f.id,
        layer: f.layer,
        objectKinds: f.object_kinds,
        fields: f.fields,
        demandMetric: f.demand_metric ?? null,
      })),
      serviceAccountPattern: c.changes.service_account_pattern,
      onsetToleranceSeconds: parseDuration(c.changes.onset_tolerance),
      bindingToleranceSeconds: parseDuration(c.changes.binding_tolerance),
      minShare: c.changes.min_share,
      ejectionHealthMetric: c.changes.ejection_health_metric,
    },
    dependency: { saturation: c.dependency.saturation },
    correlate: {
      maxQueries: c.correlate.max_queries,
      serviceAliases: c.correlate.service_aliases,
      alertGroupWindowSeconds: parseDuration(c.correlate.alert_group_window),
    },
    raw: c as Record<string, unknown>,
  };
}

export function parseConfigYaml(text: string, source = "config"): PlatformConfig {
  let doc: unknown;
  try {
    doc = parse(text);
  } catch (err) {
    throw new ConfigError(source, `invalid YAML: ${(err as Error).message}`);
  }
  return toPlatformConfig(doc, source);
}

export function loadConfig(path: string): PlatformConfig {
  return parseConfigYaml(readFileSync(path, "utf8"), path);
}

export interface ConfigWatcher {
  current(): PlatformConfig;
  close(): void;
}

/**
 * Hot reload: re-reads the file on change. A bad edit is reported through `onError` and the last
 * good config stays active, so a typo never takes the platform down.
 */
export function watchConfig(
  path: string,
  onChange: (config: PlatformConfig) => void,
  onError: (error: Error) => void = () => {},
  pollMs = 200,
): ConfigWatcher {
  let active = loadConfig(path);
  // Polling (not fs.watch) so editors that truncate-then-write never hand us a half-written file.
  const listener = (curr: { mtimeMs: number }, prev: { mtimeMs: number }) => {
    if (curr.mtimeMs === prev.mtimeMs) return;
    try {
      active = loadConfig(path);
      onChange(active);
    } catch (err) {
      onError(err as Error);
    }
  };
  watchFile(path, { interval: pollMs }, listener);
  return { current: () => active, close: () => unwatchFile(path, listener) };
}
