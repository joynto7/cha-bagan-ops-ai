/**
 * Fixture ACL tests. They assert the statement's published arithmetic (Appendix A/C, §17) through BOTH
 * paths — request observations and metric series — and never reference record IDs from the files.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  FixtureFormatError,
  loadCompactFixture,
  parseCompactFixture,
} from "../../src/adapters/fixture/compact-loader.js";
import type { ObservationSet } from "../../src/core/index.js";

const ROOT = resolve(import.meta.dirname, "../..");
const fx = (name: string) => join(ROOT, "fixtures", name);

const errors = (s: ObservationSet) => s.requests.filter((r) => r.outcome === "error").length;
const metricSum = (s: ObservationSet, name: string, where: Record<string, string> = {}) =>
  s.metrics
    .filter((m) => m.name === name && Object.entries(where).every(([k, v]) => m.labels[k] === v))
    .reduce((acc, m) => acc + m.value, 0);

describe("compact fixture loader (Anti-Corruption Layer)", () => {
  it("scenario A: 4,260 / 30,000 from the request path AND the metric path", async () => {
    const a = await loadCompactFixture(fx("scenario-A.compact.json"));
    expect(a.requests).toHaveLength(30_000);
    expect(errors(a)).toBe(4_260);
    expect(metricSum(a, "http_requests_total", { rollout: "all" })).toBe(30_000);
    expect(metricSum(a, "http_requests_errors_total", { rollout: "all" })).toBe(4_260);
    expect(errors(a) / a.requests.length).toBeCloseTo(0.142, 3);
  });

  it("derives request ids from row position and normalises offsets to UTC", async () => {
    const a = await loadCompactFixture(fx("scenario-A.compact.json"));
    expect(a.requests[0]!.id).toBe("REQ-00001");
    expect(a.requests.at(-1)!.id).toBe("REQ-30000");
    expect(a.window.start).toBe("2026-12-02T20:00:00.000Z"); // 02:00 BST = 20:00 UTC previous day
    expect(a.requests[0]!.timestamp).toBe("2026-12-02T20:00:00.000Z");
    expect(a.requests.at(-1)!.timestamp).toBe("2026-12-02T20:04:59.000Z");
    expect(a.revisions.every((r) => r.committedAt.endsWith("Z"))).toBe(true);
  });

  it("scenario B (Part I reading): 4,080 canary requests, 181 / 25,920 stable failures on both paths", async () => {
    const b = await loadCompactFixture(fx("scenario-B.compact.json"));
    const canary = b.requests.filter((r) => r.isCanary);
    expect(canary).toHaveLength(4_080);
    expect(b.requests.filter((r) => !r.isCanary && r.outcome === "error")).toHaveLength(181);
    expect(metricSum(b, "http_requests_errors_total", { rollout: "stable" })).toBe(181);
    expect(metricSum(b, "http_requests_total", { rollout: "stable" })).toBe(25_920);
    expect(metricSum(b, "http_requests_errors_total", { rollout: "all" })).toBe(4_261);
  });

  it("scenario B (§17 corrected reading): 4,242 failing canary + 18 / 25,758 stable = 4,260 / 30,000", async () => {
    const b = await loadCompactFixture(fx("corrected/scenario-B.compact.json"));
    expect(b.requests.filter((r) => r.isCanary && r.outcome === "error")).toHaveLength(4_242);
    expect(b.requests.filter((r) => !r.isCanary && r.outcome === "error")).toHaveLength(18);
    expect(errors(b)).toBe(4_260);
  });

  it("scenario C: 9,000 mesh-rejected requests are flagged on rows and labelled 429 on metrics", async () => {
    const c = await loadCompactFixture(fx("scenario-C.compact.json"));
    expect(c.requests.filter((r) => r.meshRejected)).toHaveLength(9_000);
    expect(metricSum(c, "http_requests_errors_total", { status: "429" })).toBe(9_000);
  });

  it("scenario D: 32,400 attempts, 2,400 retries, amplification 3 per failed request on both paths", async () => {
    const d = await loadCompactFixture(fx("scenario-D.compact.json"));
    expect(d.requests).toHaveLength(32_400);
    const retries = d.requests.filter((r) => r.attemptNumber > 1);
    expect(retries).toHaveLength(2_400);
    expect(d.requests.filter((r) => r.outcome === "error")).toHaveLength(3_600);
    expect(metricSum(d, "upstream_rq_retry")).toBe(2_400);
    expect(metricSum(d, "upstream_rq_total")).toBe(32_400);
  });

  it("every published record count in index.json matches what the loader reads", async () => {
    const index = JSON.parse(readFileSync(fx("index.json"), "utf8")) as {
      scenarios: Array<{ file: string; counts: Record<string, number> }>;
    };
    expect(index.scenarios).toHaveLength(11); // A–H, M (CP3), Q and R (CP4)
    for (const s of index.scenarios) {
      const set = await loadCompactFixture(fx(s.file));
      expect(set.requests.length).toBe(s.counts.request_observations);
      expect(set.metrics.length).toBe(s.counts.metric_series);
      expect(set.logs.length).toBe(s.counts.log_lines);
      expect(set.spans.length).toBe(s.counts.trace_spans);
      expect(set.revisions.length).toBe(s.counts.config_revisions);
    }
  });

  it("rejects malformed input at the boundary with a precise message", () => {
    const base = JSON.parse(readFileSync(fx("scenario-E.compact.json"), "utf8"));
    const noColumn = { ...base, request_observations: { columns: ["timestamp"], rows: [[0]] } };
    expect(() => parseCompactFixture(noColumn, "bad.json")).toThrow(/missing columns: route/);
    const badOutcome = structuredClone(base);
    badOutcome.request_observations.rows[0][3] = "maybe";
    expect(() => parseCompactFixture(badOutcome, "bad.json")).toThrow(FixtureFormatError);
    expect(() => parseCompactFixture({ scenario: {} }, "bad.json")).toThrow(/scenario\.id/);
  });

  it("anti-hardcoding: a different seed changes record IDs and SHAs but not the arithmetic", async () => {
    const out = mkdtempSync(join(tmpdir(), "chabagan-fx-"));
    execFileSync(
      process.execPath,
      ["--import", "tsx", join(ROOT, "tools/make-fixtures.ts"), "--seed", "7", "--out", out],
      {
        cwd: ROOT,
      },
    );
    const canonical = await loadCompactFixture(fx("scenario-A.compact.json"));
    const reseeded = await loadCompactFixture(join(out, "scenario-A.compact.json"));
    expect(errors(reseeded)).toBe(4_260);
    expect(reseeded.revisions.map((r) => r.id)).not.toEqual(canonical.revisions.map((r) => r.id));
    expect(reseeded.revisions.map((r) => r.commitSha)).not.toEqual(
      canonical.revisions.map((r) => r.commitSha),
    );
  }, 60_000);
});
