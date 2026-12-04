import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigError, parseConfigYaml, watchConfig } from "../../src/adapters/config/yaml-config.js";
import { formatDuration, parseDuration } from "../../src/core/index.js";
import { config } from "./helpers.js";

const yamlText = readFileSync("config/platform.yaml", "utf8");

describe("platform config", () => {
  it("loads the shipped config with durations in seconds", () => {
    const c = config();
    expect(c.slo.defaults.objective).toBe(0.999);
    expect(c.burnLadder.tiers.map((t) => [t.burnRate, t.longWindowSeconds, t.shortWindowSeconds])).toEqual([
      [14.4, 3600, 300],
      [6, 21600, 1800],
      [3, 86400, 7200],
      [1, 259200, 21600],
    ]);
    expect(c.exclusions.map((e) => e.id)).toHaveLength(3);
  });

  it("example config has the same shape as the real one", () => {
    const example = readFileSync("config/platform.example.yaml", "utf8");
    expect(() => parseConfigYaml(example, "example")).not.toThrow();
  });

  it("rejects an invalid objective and names the field", () => {
    const bad = yamlText.replace("objective: 0.999", "objective: 99.9");
    expect(() => parseConfigYaml(bad)).toThrow(ConfigError);
    expect(() => parseConfigYaml(bad)).toThrow(/slo\.defaults\.objective/);
  });

  it("rejects a malformed duration", () => {
    const bad = yamlText.replace("long_window: 1h", "long_window: one-hour");
    expect(() => parseConfigYaml(bad)).toThrow(/burn_ladder\.tiers\.0\.long_window/);
  });

  it("parses and formats durations", () => {
    expect(parseDuration("30s")).toBe(30);
    expect(parseDuration("3d")).toBe(259_200);
    expect(formatDuration(3600)).toBe("1h");
    expect(() => parseDuration("5 minutes")).toThrow();
  });

  it("hot-reloads on change and keeps the last good config on a bad edit", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cfg-"));
    const path = join(dir, "platform.yaml");
    writeFileSync(path, yamlText);
    const changes: number[] = [];
    const errors: Error[] = [];
    const watcher = watchConfig(
      path,
      (c) => changes.push(c.slo.defaults.objective),
      (e) => errors.push(e),
      20,
    );
    const until = async (done: () => boolean) => {
      for (let i = 0; i < 200 && !done(); i++) await new Promise((r) => setTimeout(r, 25));
    };
    try {
      expect(watcher.current().slo.defaults.objective).toBe(0.999);
      await new Promise((r) => setTimeout(r, 50)); // let the mtime tick over
      writeFileSync(path, yamlText.replace("objective: 0.999", "objective: 0.99"));
      await until(() => changes.length > 0);
      expect(watcher.current().slo.defaults.objective).toBe(0.99);

      await new Promise((r) => setTimeout(r, 50));
      writeFileSync(path, yamlText.replace("objective: 0.999", "objective: 7"));
      await until(() => errors.length > 0);
      expect(errors[0]).toBeInstanceOf(ConfigError);
      expect(watcher.current().slo.defaults.objective).toBe(0.99);
    } finally {
      watcher.close();
    }
  }, 15_000);
});
