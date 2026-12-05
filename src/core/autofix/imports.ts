/**
 * Which repository files a source file imports (relative specifiers only), so strategies such as
 * `missing_await` can see the declarations of what the failing code calls. Pure path arithmetic —
 * no node:path in the domain.
 */
function join(dir: string, rel: string): string {
  const parts = dir.split("/").filter(Boolean);
  for (const seg of rel.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/");
}

const SPECIFIERS = [
  /\bimport\s+(?:[^'"]*?\s+from\s+)?["']([^"']+)["']/g,
  /\bexport\s+[^'"]*?\s+from\s+["']([^"']+)["']/g,
  /\brequire\(\s*["']([^"']+)["']\s*\)/g,
  /\bimport\(\s*["']([^"']+)["']\s*\)/g,
];
const EXTENSIONS = ["", ".ts", ".tsx", ".js", ".mjs", ".cjs", "/index.ts", "/index.js", "/index.mjs"];

export function relativeImports(path: string, text: string, repoFiles: ReadonlySet<string>): string[] {
  const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  const found = new Set<string>();
  for (const re of SPECIFIERS)
    for (const m of text.matchAll(re)) {
      const spec = m[1]!;
      if (!spec.startsWith(".")) continue;
      const base = join(dir, spec);
      // TS sources import "./x.js" for "./x.ts".
      const stems = [base, base.replace(/\.(m|c)?js$/, "")];
      const hit = stems.flatMap((s) => EXTENSIONS.map((e) => s + e)).find((c) => repoFiles.has(c));
      if (hit) found.add(hit);
    }
  return [...found];
}
