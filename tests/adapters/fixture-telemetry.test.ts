import { describe, expect, it } from "vitest";
import { FixtureCatalog } from "../../src/adapters/fixture/catalog.js";
import { FixtureTelemetry } from "../../src/adapters/fixture/telemetry.js";
import { FixedClock, SystemClock } from "../../src/adapters/clock.js";

const catalog = new FixtureCatalog("fixtures");
const load = async (id: string) => (await catalog.load(id, "corrected"))!;
const rangeOf = (set: { window: { start: string; end: string } }) => ({
  from: set.window.start,
  to: set.window.end,
});

describe("fixture catalog", () => {
  it("lists all eight scenarios for both readings", async () => {
    expect((await catalog.list("part1")).map((s) => s.id).join("")).toBe("ABCDEFGH");
    expect((await catalog.list("corrected")).every((s) => s.reading === "corrected")).toBe(true);
  });

  it("returns null for an unknown scenario", async () => {
    expect(await catalog.load("Z", "corrected")).toBeNull();
  });
});

describe("MetricsQuery contract (fixture)", () => {
  it("filters by name and labels and states its provenance", async () => {
    const set = await load("B");
    const t = new FixtureTelemetry(set);
    const r = await t.series("http_requests_total", { rollout: "canary" }, rangeOf(set));
    expect(r.items).toHaveLength(1);
    expect(r.items[0]!.labels["rollout"]).toBe("canary");
    expect(r.provenance).toEqual({
      adapter: "fixture",
      query: `scenario-B http_requests_total{rollout="canary"}`,
      degraded: false,
    });
  });

  it("returns nothing outside the window", async () => {
    const set = await load("A");
    const r = await new FixtureTelemetry(set).series(
      "http_requests_total",
      {},
      {
        from: "2020-01-01T00:00:00Z",
        to: "2020-01-01T00:05:00Z",
      },
    );
    expect(r.items).toHaveLength(0);
  });
});

describe("LogQuery contract (fixture)", () => {
  it("filters by service and text, with provenance", async () => {
    const set = await load("A");
    const t = new FixtureTelemetry(set);
    const service = set.logs[0]!.service;
    const all = await t.lines(service, rangeOf(set));
    expect(all.items.length).toBeGreaterThan(0);
    expect(all.items.every((l) => l.service === service)).toBe(true);
    const none = await t.lines(service, rangeOf(set), "no-such-text-in-any-line");
    expect(none.items).toHaveLength(0);
    expect(none.provenance.query).toContain(`|= "no-such-text-in-any-line"`);
  });
});

describe("TraceQuery contract (fixture)", () => {
  it("filters spans by trace id", async () => {
    const set = await load("A");
    const traceId = set.spans[0]!.traceId;
    const r = await new FixtureTelemetry(set).spans(rangeOf(set), { traceId });
    expect(r.items.length).toBeGreaterThan(0);
    expect(r.items.every((s) => s.traceId === traceId)).toBe(true);
    expect(r.provenance.adapter).toBe("fixture");
  });
});

describe("ChangeEvent contract (fixture)", () => {
  it("returns revisions up to the range end and the GitOps controllers", async () => {
    const set = await load("A");
    const t = new FixtureTelemetry(set);
    const revisions = await t.revisions(rangeOf(set));
    expect(revisions.length).toBe(set.revisions.length);
    expect(await t.revisions({ from: set.window.start, to: "2000-01-01T00:00:00Z" })).toHaveLength(0);
    expect((await t.controllers()).length).toBeGreaterThan(0);
  });
});

describe("Clock", () => {
  it("fixed clock is deterministic and can advance", () => {
    const c = new FixedClock(new Date("2026-12-02T20:05:00Z"));
    expect(c.now().toISOString()).toBe("2026-12-02T20:05:00.000Z");
    c.advance(60_000);
    expect(c.now().toISOString()).toBe("2026-12-02T20:06:00.000Z");
    expect(new SystemClock().now()).toBeInstanceOf(Date);
  });
});
