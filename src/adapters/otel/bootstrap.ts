/**
 * Self-telemetry wiring shared by the API and the worker (R13): one tracer (OTLP/HTTP → Collector)
 * and one metrics registry per process, plus decorators for the Reasoning (LLM call spans) and
 * Remediation (tool call spans, self-heal revert counter) ports.
 */
import { hostname } from "node:os";
import type { Reasoning } from "../../ports/reasoning.js";
import type { Remediation, RemediationOutcome } from "../../ports/remediation.js";
import { instrument } from "./instrument.js";
import { createPlatformMetrics, type PlatformMetrics } from "./platform-metrics.js";
import { Tracer } from "./tracer.js";

export function createSelfTelemetry(service: "chabagan-api" | "chabagan-worker", instance: string) {
  const endpoint = process.env["OTEL_EXPORTER_OTLP_ENDPOINT"] ?? "http://127.0.0.1:4318";
  const tracer = new Tracer(
    {
      "service.name": service,
      "service.instance.id": instance,
      "service.version": "0.1.0",
      "host.name": hostname(),
    },
    endpoint === "off" ? null : endpoint.replace(/\/$/, ""),
  ).start();
  return { tracer, metrics: createPlatformMetrics() };
}

/** Every Reasoning call becomes an LLM span with the adapter that really answered. */
export function traceReasoning(tracer: Tracer, metrics: PlatformMetrics, reasoning: Reasoning): Reasoning {
  return instrument(tracer, reasoning, "llm", {
    kind: "client",
    attrs: (method) => ({ "gen_ai.operation.name": method }),
    onResult: (method, _r, set) => {
      if (method === "status") return;
      void reasoning.status().then((s) => {
        metrics.llmCalls.inc({ adapter: s.adapter, operation: method, outcome: "ok" });
      });
      set({ "gen_ai.outcome": "ok" });
    },
    onError: (method) => metrics.llmCalls.inc({ adapter: "unknown", operation: method, outcome: "error" }),
  });
}

const selfHealed = (o: unknown) =>
  !!o &&
  typeof o === "object" &&
  "steps" in o &&
  (o as RemediationOutcome).steps.some((s) => s.name === "self_heal");

/** Every Remediation call becomes a tool span; a self-healing revert is counted (14B alert 3). */
export function traceRemediation(
  tracer: Tracer,
  metrics: PlatformMetrics,
  remediation: Remediation,
): Remediation {
  return instrument(tracer, remediation, "tool.remediation", {
    kind: "client",
    attrs: (_m, args) => {
      const a = args[0] as { action?: string; target?: string; idempotencyKey?: string } | undefined;
      return a && typeof a === "object"
        ? {
            "tool.action": String(a.action ?? ""),
            "tool.target": String(a.target ?? ""),
            "idempotency.key": String(a.idempotencyKey ?? ""),
          }
        : {};
    },
    onResult: (method, result, set) => {
      metrics.toolCalls.inc({ operation: method, outcome: "ok" });
      if (selfHealed(result)) {
        metrics.selfHealReverts.inc();
        set({ "remediation.self_heal_reverted": true });
        tracer.log("WARN", "self-healing controller reverted a platform action", {
          "tool.operation": method,
        });
      }
    },
    onError: (method) => metrics.toolCalls.inc({ operation: method, outcome: "error" }),
  });
}
