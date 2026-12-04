import { describe, expect, it } from "vitest";
import { FixedClock } from "../../src/adapters/clock.js";
import { AdvancedCatalog } from "../../src/adapters/fixture/advanced-loader.js";
import { InMemoryFeedback } from "../../src/adapters/memory/stores.js";
import { FixtureEvidenceQuery } from "../../src/adapters/query/case-query.js";
import { RulesReasoning } from "../../src/adapters/reasoning/rules.js";
import { AdvancedService } from "../../src/app/advanced.js";
import type { Reasoning } from "../../src/ports/reasoning.js";
import { harness } from "./harness.js";

describe("AdvancedService: feedback is human-only", () => {
  it("the agent role is refused even when called in-process", async () => {
    const h = harness();
    const svc = new AdvancedService(
      new AdvancedCatalog("fixtures"),
      new FixtureEvidenceQuery(),
      new InMemoryFeedback(),
      h.config,
      new FixedClock(new Date("2026-12-04T10:00:00Z")),
    );
    await expect(
      svc.recordFeedback("I", { verdict: "confirmed", note: "" }, { id: "agent", role: "agent" }),
    ).rejects.toThrow(/named human/);
  });
});

describe("AdvancedService: PIR narrative from the Reasoning port (R14 + LLM)", () => {
  const service = (reasoning?: Reasoning) =>
    new AdvancedService(
      new AdvancedCatalog("fixtures"),
      new FixtureEvidenceQuery(),
      new InMemoryFeedback(),
      harness().config,
      new FixedClock(new Date("2026-12-04T10:00:00Z")),
      reasoning,
    );

  it("without a reasoning adapter the PIR has no narrative section", async () => {
    expect(await service().pir("J")).not.toMatch(/## Narrative/);
  });

  it("labels the adapter that answered and passes computed facts only", async () => {
    const seen: Record<string, unknown>[] = [];
    const rules = new RulesReasoning();
    const spy = Object.assign(Object.create(rules) as Reasoning, {
      narrate: (facts: Readonly<Record<string, unknown>>) => {
        seen.push({ ...facts });
        return rules.narrate(facts);
      },
    });
    const pir = await service(spy).pir("J");
    expect(pir).toMatch(/## Narrative \(reasoning adapter: rules\)/);
    expect(pir).toMatch(/adds no facts/);
    expect(Object.keys(seen[0]!).sort()).toEqual(
      [
        "dependency",
        "discriminator",
        "failing_responses",
        "missing_evidence",
        "operator_corrections",
        "outcome",
        "ruled_out",
        "statement",
        "top_candidate",
        "wording",
      ].sort(),
    );
  });

  it("a failing model leaves the review complete and says so", async () => {
    const broken = Object.assign(Object.create(new RulesReasoning()) as Reasoning, {
      narrate: () => Promise.reject(new Error("model timed out")),
    });
    const pir = await service(broken).pir("J");
    expect(pir).toMatch(/## Ruled out/);
    expect(pir).toMatch(/Narrative unavailable: model timed out/);
  });
});
