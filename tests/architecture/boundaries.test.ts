/**
 * Architecture boundary test (statement §19 "Enforce and test it").
 * Fails the build when the domain core (or the ports) import an adapter, framework, DB driver,
 * HTTP client, LLM SDK, telemetry client, Git/Kubernetes library or a Node built-in.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "../..");

function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return tsFiles(full);
    return full.endsWith(".ts") ? [full] : [];
  });
}

function importsOf(source: string): string[] {
  return ts.preProcessFile(source, true, true).importedFiles.map((f) => f.fileName);
}

/** Returns a violation message, or null when the import is allowed for that layer. */
export function checkImport(fromFile: string, specifier: string, allowedRoots: string[]): string | null {
  if (!specifier.startsWith(".")) return `imports package/built-in "${specifier}"`;
  const target = resolve(dirname(fromFile), specifier);
  const ok = allowedRoots.some((r) => target === r || target.startsWith(r + sep));
  return ok
    ? null
    : `imports "${specifier}" → ${relative(ROOT, target)} (outside ${allowedRoots.map((r) => relative(ROOT, r)).join(", ")})`;
}

function violations(layerDir: string, allowedRoots: string[]): string[] {
  return tsFiles(layerDir).flatMap((file) =>
    importsOf(readFileSync(file, "utf8"))
      .map((spec) => checkImport(file, spec, allowedRoots))
      .filter((v): v is string => v !== null)
      .map((v) => `${relative(ROOT, file)} ${v}`),
  );
}

const CORE = join(ROOT, "src/core");
const PORTS = join(ROOT, "src/ports");

describe("hexagonal boundaries", () => {
  it("src/core imports nothing outside src/core (no frameworks, drivers, SDKs, adapters, built-ins)", () => {
    expect(violations(CORE, [CORE])).toEqual([]);
  });

  it("src/ports depends only on src/core and other ports", () => {
    expect(violations(PORTS, [CORE, PORTS])).toEqual([]);
  });

  it("the checker really catches violations (guards against a vacuous pass)", () => {
    const file = join(CORE, "model/example.ts");
    expect(checkImport(file, "../../adapters/fixture/compact-loader.js", [CORE])).toMatch(
      /outside src\/core/,
    );
    expect(checkImport(file, "pg", [CORE])).toMatch(/package/);
    expect(checkImport(file, "node:fs", [CORE])).toMatch(/built-in/);
    expect(checkImport(file, "@anthropic-ai/sdk", [CORE])).toMatch(/package/);
    expect(checkImport(file, "./incident.js", [CORE])).toBeNull();
    expect(importsOf(`import x from "zod"; export * from "./a.js"; const m = await import("pg");`)).toEqual([
      "zod",
      "./a.js",
      "pg",
    ]);
  });
});
