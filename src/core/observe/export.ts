/**
 * Export the evaluated SLOs as OpenSLO documents or Prometheus alerting rules (R8). The same SLI
 * definitions, objective, budgeting method and burn ladder that the evaluator uses produce the text, so
 * what is exported is what is evaluated. Pure string building; YAML is written by hand (no library).
 */
import type { BudgetingMethod, BurnTierConfig } from "../model/config.js";
import type { SliKind } from "./slo-eval.js";

export interface SliDefinition {
  readonly id: string;
  readonly kind: SliKind;
  readonly subject: string;
  readonly objective: number;
  /** PromQL selector for valid events, e.g. `http_requests_total{service="gateway-edge"}`. */
  readonly totalSelector: string;
  /** PromQL selector for good events (latency bucket) or null when bad events are counted instead. */
  readonly goodSelector: string | null;
  /** PromQL selector for bad events (errors counter) or null when good events are counted. */
  readonly badSelector: string | null;
}

export interface ExportSettings {
  readonly tiers: readonly BurnTierConfig[];
  readonly method: BudgetingMethod;
  readonly windowDays: number;
  readonly lowTrafficMinEvents: number;
  readonly noDataAfterSeconds: number;
}

const dur = (seconds: number) =>
  seconds % 86_400 === 0
    ? `${seconds / 86_400}d`
    : seconds % 3600 === 0
      ? `${seconds / 3600}h`
      : `${Math.round(seconds / 60)}m`;
const q = (s: string) => JSON.stringify(s);
const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

function errorRatio(def: SliDefinition, window: string): string {
  const total = `sum(increase(${def.totalSelector}[${window}]))`;
  if (def.badSelector) return `(sum(increase(${def.badSelector}[${window}])) / ${total})`;
  return `(1 - sum(increase(${def.goodSelector ?? def.totalSelector}[${window}])) / ${total})`;
}

export function toPrometheusRules(defs: readonly SliDefinition[], s: ExportSettings): string {
  const lines = ["groups:"];
  for (const def of defs) {
    const budget = 1 - def.objective;
    lines.push(`  - name: slo-${slug(def.id)}`, "    rules:");
    for (const t of s.tiers) {
      const long = dur(t.longWindowSeconds);
      const short = dur(t.shortWindowSeconds);
      const threshold = +(t.burnRate * budget).toPrecision(6);
      lines.push(
        `      - alert: ${slug(def.id)}-burn-tier-${t.tier}`,
        `        expr: |`,
        `          ${errorRatio(def, long)} > ${threshold}`,
        `          and ${errorRatio(def, short)} > ${threshold}`,
        `          and sum(increase(${def.totalSelector}[${short}])) >= ${s.lowTrafficMinEvents}`,
        `        labels: { severity: ${t.action}, tier: "${t.tier}", sli: ${q(def.kind)} }`,
        `        annotations:`,
        `          summary: ${q(`${def.kind} SLO ${def.subject}: ${t.burnRate}x burn over ${long} and ${short}`)}`,
        `          method: ${q(s.method)}`,
      );
    }
    lines.push(
      `      - alert: ${slug(def.id)}-no-data`,
      `        expr: absent_over_time(${def.totalSelector}[${dur(s.noDataAfterSeconds)}])`,
      `        labels: { severity: page, sli: ${q(def.kind)} }`,
      `        annotations:`,
      `          summary: ${q(`no scrapes for ${def.subject}: the SLO cannot be judged`)}`,
    );
  }
  return lines.join("\n") + "\n";
}

export function toOpenSlo(defs: readonly SliDefinition[], s: ExportSettings): string {
  const docs = defs.map((def) => {
    const ratio = def.badSelector
      ? [
          "      ratioMetric:",
          "        counter: true",
          "        bad:",
          "          metricSource:",
          "            type: Prometheus",
          `            spec: { query: ${q(def.badSelector)} }`,
        ]
      : [
          "      ratioMetric:",
          "        counter: true",
          "        good:",
          "          metricSource:",
          "            type: Prometheus",
          `            spec: { query: ${q(def.goodSelector ?? def.totalSelector)} }`,
        ];
    return [
      "apiVersion: openslo/v1",
      "kind: SLO",
      "metadata:",
      `  name: ${slug(def.id)}`,
      `  displayName: ${q(`${def.kind} ${def.subject}`)}`,
      "spec:",
      `  service: ${q(def.subject)}`,
      `  budgetingMethod: ${s.method === "occurrences" ? "Occurrences" : "Timeslices"}`,
      "  timeWindow:",
      `    - duration: ${s.windowDays}d`,
      "      isRolling: true",
      "  indicator:",
      `    metadata: { name: ${slug(def.id)}-sli }`,
      "    spec:",
      ...ratio,
      "        total:",
      "          metricSource:",
      "            type: Prometheus",
      `            spec: { query: ${q(def.totalSelector)} }`,
      "  objectives:",
      `    - target: ${def.objective}`,
      ...(s.method === "timeslices"
        ? [`      timeSliceTarget: ${def.objective}`, "      timeSliceWindow: 1m"]
        : []),
      "  alertPolicies:",
      ...s.tiers.map(
        (t) =>
          `    - { kind: AlertPolicy, metadata: { name: ${slug(def.id)}-tier-${t.tier} }, spec: { conditions: [ { kind: AlertCondition, spec: { condition: { kind: burnrate, op: gte, threshold: ${t.burnRate}, lookbackWindow: ${dur(t.longWindowSeconds)}, alertAfter: ${dur(t.shortWindowSeconds)} } } } ] } }`,
      ),
    ].join("\n");
  });
  return docs.join("\n---\n") + "\n";
}
