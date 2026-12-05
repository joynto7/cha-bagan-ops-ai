/**
 * End-to-end over the simulated live system: real git history, real Node processes, real V8 stack
 * traces, real sandbox runs of the service's own test suite and replay harness, real merges.
 * Each scenario's expected behaviour is declared in sandbox/autofix-lab/scenarios/*.json.
 */
import { describe, expect, it } from "vitest";
import { loadScenarios, runScenario } from "../../tools/autofix-sim.js";

describe("AutoFix lab scenarios (simulated live incidents)", () => {
  for (const scenario of loadScenarios()) {
    it(`${scenario.id}: ${scenario.title}`, async () => {
      const result = await runScenario(scenario);
      const failed = result.checks
        .filter((c) => !c.ok)
        .map((c) => `${c.name}: expected ${String(c.expected)}, got ${String(c.actual)}`);
      expect(failed).toEqual([]);
      if (result.run?.status === "RESOLVED") expect(result.traffic.after?.["server"]).toBe(0);
    }, 60_000);
  }
});
