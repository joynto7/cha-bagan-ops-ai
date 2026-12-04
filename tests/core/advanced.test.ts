import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../../src/adapters/config/yaml-config.js";
import { AdvancedCatalog } from "../../src/adapters/fixture/advanced-loader.js";
import { analyzeCase, type AdvancedAnalysis, type LearnedPreference } from "../../src/core/index.js";

const config = loadConfig("config/platform.yaml");
const catalog = new AdvancedCatalog("fixtures");
const run = async (id: string, prefs: LearnedPreference[] = [], cat = catalog): Promise<AdvancedAnalysis> =>
  analyzeCase((await cat.load(id))!, config, prefs);
const top = (a: AdvancedAnalysis) => a.attribution.candidates.find((c) => c.rank === 1)!;

describe("R10 attribution by mechanism over four change sources", () => {
  it("I: pool commit and app deploy both ranked; UO at reporter=source vs 503 at both reporters named", async () => {
    const a = await run("I");
    expect(a.attribution.outcome).toBe("attributed");
    expect(top(a).family).toBe("mesh_pool");
    const ranked = a.attribution.candidates.filter((c) => c.rank !== null);
    expect(ranked.map((c) => c.family)).toEqual(["mesh_pool", "application"]);
    expect(a.attribution.discriminator).toMatch(/UO at reporter=source/);
    expect(a.attribution.discriminator).toMatch(/both reporters/);
    // a Git commit and its GitOps sync are one logical change
    expect(
      top(a)
        .events.map((e) => e.source)
        .sort(),
    ).toEqual(["git", "gitops"]);
  });

  it("J: the hours-old cut is attributed because it binds at peak; the 5-minute-old commit is ruled out", async () => {
    const a = await run("J");
    expect(a.attribution.outcome).toBe("attributed");
    expect(top(a).binding?.holds).toBe(true);
    expect(top(a).leadMinutes).toBeGreaterThan(60);
    const recent = a.attribution.candidates.find((c) => c.verdict === "ruled_out")!;
    expect(recent.leadMinutes).toBeLessThan(top(a).leadMinutes!);
    expect(recent.reasons.join(" ")).toMatch(/recency is not evidence/);
  });

  it("K: flag flip and configmap patch tie → review; every source searched is listed; mesh exonerated", async () => {
    const a = await run("K");
    expect(a.attribution.outcome).toBe("needs_review");
    expect(a.attribution.sourcesSearched.map((s) => s.source)).toEqual([
      "git",
      "gitops",
      "k8s-audit",
      "feature-flag",
    ]);
    const fits = a.attribution.candidates
      .filter((c) => c.verdict === "fits")
      .map((c) => c.change.source)
      .sort();
    expect(fits).toEqual(["feature-flag", "k8s-audit"]);
    expect(a.attribution.exonerated.join(" ")).toMatch(/mesh configuration exonerated/);
  });

  it("L: genuine 503s at both reporters → mesh exonerated, saturated upstream dependency named", async () => {
    const a = await run("L");
    expect(a.attribution.outcome).toBe("dependency");
    expect(a.attribution.dependency?.dependency).toBe("ledger-db");
    expect(a.attribution.exonerated.join(" ")).toMatch(/mesh configuration exonerated/);
  });

  it("P: calibrated insufficient evidence listing what is missing", async () => {
    const a = await run("P");
    expect(a.attribution.outcome).toBe("insufficient_evidence");
    const missing = a.attribution.missing.join(" | ");
    expect(missing).toMatch(/not in the Git history/);
    expect(missing).toMatch(/sampled out/);
    expect(missing).toMatch(/scrape gap/);
  });

  it("variants: missing flags are inferred and sent to review; gRPC, waypoint, ejection extent, authorship, emergency", async () => {
    const stats = await run("V-STATS");
    expect(stats.attribution.outcome).toBe("needs_review");
    expect(stats.classification.groups.some((g) => g.inferred)).toBe(true);
    expect(stats.classification.byClass[0]!.classId).toBe("local_reply_flag_unknown");

    const h2 = await run("V-HTTP2");
    expect(h2.classification.byClass[0]!.classId).toBe("pool_overflow");
    expect(h2.classification.groups.every((g) => g.protocol === "grpc")).toBe(true);

    const amb = await run("V-AMBIENT");
    expect(amb.classification.groups[0]!.reporters).toEqual(["waypoint"]);
    expect(amb.attribution.outcome).toBe("attributed");

    expect((await run("V-EJECT-PARTIAL")).classification.groups[0]!.detail).toMatch(/^partial ejection/);
    expect((await run("V-EJECT-FULL")).classification.groups[0]!.detail).toMatch(/^full ejection/);

    const author = top(await run("V-AUTHOR"));
    expect(author.actors.ambiguity).toMatch(/no single author/);
    expect(author.actors.responsible?.kind).toBe("human");

    const em = top(await run("V-EMERGENCY"));
    expect(em.emergency?.changeRecord).toMatch(/^[A-Z]+-\d+$/);
    expect(em.events.map((e) => e.source).sort()).toEqual(["git", "k8s-audit"]);
  });

  it("actors: author, merger, bot and service account are told apart", async () => {
    const a = await run("I");
    const deploy = a.attribution.candidates.find((c) => c.family === "application")!;
    expect(deploy.actors.author?.kind).toBe("bot");
    expect(deploy.actors.appliedBy?.kind).toBe("service_account");
    expect(deploy.actors.responsible?.kind).toBe("human");
  });
});

describe("R9 correlation", () => {
  it("joins by trace_id, x-request-id and exemplars; orphan CLIENT spans are evidence", async () => {
    const a = await run("I");
    const j = Object.fromEntries(a.correlation.joins.map((x) => [x.key, x]));
    expect(j.trace_id!.joined).toBe(j.trace_id!.attempted);
    expect(j.x_request_id!.joined).toBeGreaterThan(0);
    expect(j.x_request_id!.gaps.length).toBeGreaterThan(0); // the unjoinable line is reported
    expect(j.exemplar!.joined).toBeGreaterThan(0);
    expect(a.correlation.orphans[0]!.flags).toContain("UO");
    expect(a.correlation.evidence.filter((e) => e.kind !== "change").every((e) => e.queryId)).toBe(true);
  });

  it("bounds its own query load and reports what it skipped", async () => {
    const tight = { ...config, correlate: { ...config.correlate, maxQueries: 3 } };
    const a = analyzeCase((await catalog.load("I"))!, tight);
    expect(a.correlation.budget.executed).toBe(3);
    expect(a.correlation.budget.skipped).toBeGreaterThan(0);
    expect(a.correlation.gaps.join(" ")).toMatch(/query budget/);
  });

  it("O: 15 alerts on 22 services within a minute are one incident with one upstream cause", async () => {
    const a = await run("O");
    expect(a.storm?.incidents).toBe(1);
    expect(a.storm?.alertCount).toBe(15);
    expect(a.storm?.totalServices).toBe(22);
    expect(a.storm?.spanSeconds).toBeLessThanOrEqual(60);
    expect(a.storm?.cause).toBe("ledger-service");
    expect(a.storm?.unexplained).toEqual([]);
  });

  it("N: gray failure — latency SLI fires on two routes, availability on none", async () => {
    const a = await run("N");
    expect(a.routes?.latencyFiring).toHaveLength(2);
    expect(a.routes?.availabilityFiring).toHaveLength(0);
    expect(a.attribution.outcome).toBe("no_failures");
  });
});

describe("R14 correction reuse", () => {
  it("a correction on K breaks the later identical tie on another service, and says so", async () => {
    const k = await run("K");
    const flag = k.attribution.candidates.find((c) => c.change.source === "feature-flag")!;
    const cfg = k.attribution.candidates.find((c) => c.change.source === "k8s-audit")!;
    const sig = (c: typeof flag) => ({
      source: c.change.source,
      objectKind: c.change.objectKind,
      family: c.family,
    });
    const before = await run("V-K-REPEAT");
    expect(before.attribution.outcome).toBe("needs_review");
    const pref: LearnedPreference = {
      id: "FB-test",
      caseId: "K",
      dominantClass: k.classification.byClass[0]!.classId,
      prefer: sig(flag),
      over: [sig(cfg)],
      note: "the flag enabled the code path",
      actor: "sre",
      at: "2026-12-04T00:00:00Z",
    };
    const after = await run("V-K-REPEAT", [pref]);
    expect(after.attribution.outcome).toBe("attributed");
    expect(top(after).change.source).toBe("feature-flag");
    expect(top(after).learned[0]!.note).toMatch(/correction FB-test/);
  });
});

describe("anti-hardcoding: another seed moves IDs, not outcomes", () => {
  let reseeded: AdvancedCatalog;
  beforeAll(() => {
    const out = mkdtempSync(join(tmpdir(), "chabagan-adv-"));
    execFileSync(
      process.execPath,
      ["--import", "tsx", "tools/make-fixtures.ts", "--seed", "7", "--out", out],
      {
        stdio: "ignore",
      },
    );
    reseeded = new AdvancedCatalog(out);
  }, 60_000);

  it("same outcomes, different record IDs", async () => {
    for (const id of ["I", "J", "K", "L", "N", "O", "P"]) {
      const a = await run(id);
      const b = await run(id, [], reseeded);
      expect(b.attribution.outcome, id).toBe(a.attribution.outcome);
      const ids = async (cat: AdvancedCatalog) => {
        const k = (await cat.load(id))!;
        return [...k.responses, ...k.changes, ...k.signals, ...k.alerts, ...k.counters].map((r) => r.id);
      };
      expect(await ids(reseeded)).not.toEqual(await ids(catalog));
    }
  });
});
