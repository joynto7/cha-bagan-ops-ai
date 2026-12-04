import { describe, expect, it } from "vitest";
import { buildApi } from "../../src/api/app.js";
import { FixedClock } from "../../src/adapters/clock.js";
import { AdvancedCatalog } from "../../src/adapters/fixture/advanced-loader.js";
import { FixtureCatalog } from "../../src/adapters/fixture/catalog.js";
import { InMemoryFeedback } from "../../src/adapters/memory/stores.js";
import { FixtureEvidenceQuery } from "../../src/adapters/query/case-query.js";
import { AdvancedService } from "../../src/app/advanced.js";
import { harness } from "../app/harness.js";

function setup() {
  const h = harness();
  const advanced = new AdvancedService(
    new AdvancedCatalog("fixtures"),
    new FixtureEvidenceQuery(),
    new InMemoryFeedback(),
    h.config,
    new FixedClock(new Date("2026-12-04T10:00:00Z")),
  );
  return buildApi({
    service: h.service,
    observe: h.observe,
    incidents: h.incidents,
    observations: h.observations,
    catalog: new FixtureCatalog("fixtures"),
    config: h.config,
    ready: async () => true,
    advanced,
  });
}
const SRE = { "x-demo-role": "on-call-sre" };

describe("API: advanced analysis (R9, R10, R14)", () => {
  it("lists cases and variants; unknown case is 404 case_not_found", async () => {
    const app = setup();
    const list = (await app.inject({ method: "GET", url: "/advanced" })).json().cases;
    expect(list.length).toBeGreaterThanOrEqual(15);
    expect(list.filter((c: { variantOf: string | null }) => c.variantOf).length).toBeGreaterThanOrEqual(8);
    const nf = await app.inject({ method: "GET", url: "/advanced/ZZ/analysis" });
    expect(nf.statusCode).toBe(404);
    expect(nf.json().error).toBe("case_not_found");
  });

  it("an evidence link opens the real query and returns the cited records; bad query is 400", async () => {
    const app = setup();
    const a = (await app.inject({ method: "GET", url: "/advanced/I/analysis" })).json();
    for (const e of a.correlation.evidence.filter((x: { queryId: string | null }) => x.queryId)) {
      const q = a.correlation.queries.find((x: { id: string }) => x.id === e.queryId);
      const r = await app.inject({
        method: "GET",
        url: "/advanced/I/query",
        query: { lang: q.language, q: q.text },
      });
      expect(r.statusCode).toBe(200);
      expect(e.refIds.some((id: string) => r.json().ids.includes(id))).toBe(true);
    }
    const bad = await app.inject({
      method: "GET",
      url: "/advanced/I/query",
      query: { lang: "PromQL", q: "sum(rate(" },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe("invalid_query");
  });

  it("feedback validation: 400 missing change_id / agent role, 404 unknown change, 409 wrong verdict", async () => {
    const app = setup();
    const post = (id: string, payload: object, headers = SRE) =>
      app.inject({ method: "POST", url: `/advanced/${id}/feedback`, payload, headers });
    expect((await post("I", { verdict: "corrected" })).statusCode).toBe(400);
    expect((await post("I", { verdict: "corrected", change_id: "nope" })).json().error).toBe(
      "change_not_found",
    );
    // the agent is not a demo role: refused at the boundary (field validation comes first, §12)
    expect((await post("I", { verdict: "confirmed" }, { "x-demo-role": "agent" })).statusCode).toBe(400);
    const wrong = await post("I", { verdict: "abstention_right" });
    expect(wrong.statusCode).toBe(409);
    expect((await post("I", { verdict: "confirmed", note: "UO at source only" })).statusCode).toBe(201);
  });

  it("a correction on K visibly changes the later V-K-REPEAT decision; calibration counts the judgements", async () => {
    const app = setup();
    const later = async () =>
      (await app.inject({ method: "GET", url: "/advanced/V-K-REPEAT/analysis" })).json();
    expect((await later()).attribution.outcome).toBe("needs_review");
    const k = (await app.inject({ method: "GET", url: "/advanced/K/analysis" })).json();
    const flag = k.attribution.candidates.find(
      (c: { change: { source: string } }) => c.change.source === "feature-flag",
    );
    const fb = await app.inject({
      method: "POST",
      url: "/advanced/K/feedback",
      payload: { verdict: "corrected", change_id: flag.change.id, note: "flag enabled the 200 ms path" },
      headers: SRE,
    });
    expect(fb.statusCode).toBe(201);
    const after = await later();
    expect(after.attribution.outcome).toBe("attributed");
    expect(after.attribution.statement).toMatch(/tie broken by correction|caused by FeatureFlag/);
    const top = after.attribution.candidates.find((c: { rank: number | null }) => c.rank === 1);
    expect(top.learned[0].note).toMatch(/correction/);
    // K itself keeps its original decision
    expect(
      (await app.inject({ method: "GET", url: "/advanced/K/analysis" })).json().attribution.outcome,
    ).toBe("needs_review");

    await app.inject({
      method: "POST",
      url: "/advanced/P/feedback",
      payload: { verdict: "abstention_right" },
      headers: SRE,
    });
    await app.inject({
      method: "POST",
      url: "/advanced/J/feedback",
      payload: { verdict: "confirmed" },
      headers: SRE,
    });
    const cal = (await app.inject({ method: "GET", url: "/calibration" })).json();
    expect(cal.attributionPrecision).toMatchObject({ numerator: 1, denominator: 1 });
    expect(cal.correctAbstention.numerator).toBe(1);
    expect(cal.evidencePathValidity.value).toBe(1);
  });

  it("PIR is markdown built from the analysis", async () => {
    const r = await setup().inject({ method: "GET", url: "/advanced/J/pir" });
    expect(r.headers["content-type"]).toMatch(/markdown/);
    expect(r.body).toMatch(/^# Post-incident review/);
    expect(r.body).toMatch(/## Ruled out/);
    expect(r.body).toMatch(/LogQL: /);
  });
});

describe("API: SLO evaluation and export over 72 h (R8)", () => {
  it("merchant burning inside a healthy aggregate, low-traffic guard, no-data alert, latency leads", async () => {
    const v = (await setup().inject({ method: "GET", url: "/observe/slo" })).json();
    const agg = v.aggregate.find((e: { kind: string }) => e.kind === "availability");
    expect(agg.firing).toBe(false);
    expect(v.merchants.filter((m: { firing: boolean }) => m.firing)).toHaveLength(1);
    expect(
      v.merchants.some((m: { tiers: { verdict: string }[] }) => m.tiers.some((t) => t.verdict === "guarded")),
    ).toBe(true);
    expect(agg.episodes.some((e: { kind: string }) => e.kind === "no_data")).toBe(true);
    expect(agg.resets.length).toBeGreaterThan(0);
    expect(v.leading.leadMinutes).toBeGreaterThan(0);
    expect(v.timeline.length).toBe(72);
  });

  it("budgeting method switch recomputes the same data; export is YAML in both formats", async () => {
    const app = setup();
    const ts = (await app.inject({ method: "GET", url: "/observe/slo?method=timeslices" })).json();
    expect(ts.method).toBe("timeslices");
    const prom = await app.inject({ method: "GET", url: "/observe/slo/export?format=prometheus" });
    expect(prom.body).toMatch(/^groups:/);
    const slo = await app.inject({
      method: "GET",
      url: "/observe/slo/export?format=openslo&method=timeslices",
    });
    expect(slo.body).toMatch(/budgetingMethod: Timeslices/);
    expect((await app.inject({ method: "GET", url: "/observe/slo/export?format=xml" })).statusCode).toBe(400);
  });
});
