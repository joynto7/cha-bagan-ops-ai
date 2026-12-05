/**
 * Minimal line diff (LCS) producing a unified diff for review and the changed-line counts the patch
 * policy budgets. Patches are applied as whole-file contents, so the diff is for people, not for `patch`.
 */
import type { FileEdit } from "./model.js";

type Op = { readonly kind: " " | "-" | "+"; readonly text: string };

function lines(text: string): string[] {
  if (text === "") return [];
  const l = text.split("\n");
  if (l[l.length - 1] === "") l.pop();
  return l;
}

function lcsOps(a: readonly string[], b: readonly string[]): Op[] {
  // Trim the common head and tail first so the DP only sees the changed middle.
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  )
    tail++;
  const am = a.slice(head, a.length - tail);
  const bm = b.slice(head, b.length - tail);
  const ops: Op[] = a.slice(0, head).map((text) => ({ kind: " ", text }));
  if (am.length * bm.length > 4_000_000) {
    ops.push(
      ...am.map((text) => ({ kind: "-" as const, text })),
      ...bm.map((text) => ({ kind: "+" as const, text })),
    );
  } else {
    const n = am.length;
    const m = bm.length;
    const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        dp[i]![j] = am[i] === bm[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (am[i] === bm[j]) {
        ops.push({ kind: " ", text: am[i]! });
        i++;
        j++;
      } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) ops.push({ kind: "-", text: am[i++]! });
      else ops.push({ kind: "+", text: bm[j++]! });
    }
    while (i < n) ops.push({ kind: "-", text: am[i++]! });
    while (j < m) ops.push({ kind: "+", text: bm[j++]! });
  }
  ops.push(...a.slice(a.length - tail).map((text) => ({ kind: " " as const, text })));
  return ops;
}

export function changedLines(before: string, after: string): { added: number; removed: number } {
  const ops = lcsOps(lines(before), lines(after));
  return {
    added: ops.filter((o) => o.kind === "+").length,
    removed: ops.filter((o) => o.kind === "-").length,
  };
}

export function addedLines(before: string, after: string): string[] {
  return lcsOps(lines(before), lines(after))
    .filter((o) => o.kind === "+")
    .map((o) => o.text);
}

export function removedLines(before: string, after: string): string[] {
  return lcsOps(lines(before), lines(after))
    .filter((o) => o.kind === "-")
    .map((o) => o.text);
}

export function unifiedDiff(edit: FileEdit, context = 3): string {
  const ops = lcsOps(lines(edit.before), lines(edit.after));
  const out = [`--- a/${edit.path}`, `+++ b/${edit.path}`];
  const changed = ops.map((o, i) => (o.kind !== " " ? i : -1)).filter((i) => i >= 0);
  if (changed.length === 0) return "";
  // Group changes whose context windows touch into one hunk.
  const hunks: [number, number][] = [];
  for (const i of changed) {
    const last = hunks[hunks.length - 1];
    if (last && i - last[1] <= context * 2) last[1] = i;
    else hunks.push([i, i]);
  }
  for (const [s, e] of hunks) {
    const from = Math.max(0, s - context);
    const to = Math.min(ops.length - 1, e + context);
    let aStart = 1;
    let bStart = 1;
    for (let k = 0; k < from; k++) {
      if (ops[k]!.kind !== "+") aStart++;
      if (ops[k]!.kind !== "-") bStart++;
    }
    const slice = ops.slice(from, to + 1);
    const aLen = slice.filter((o) => o.kind !== "+").length;
    const bLen = slice.filter((o) => o.kind !== "-").length;
    out.push(
      `@@ -${aLen === 0 ? aStart - 1 : aStart},${aLen} +${bLen === 0 ? bStart - 1 : bStart},${bLen} @@`,
    );
    for (const o of slice) out.push(`${o.kind}${o.text}`);
  }
  return out.join("\n") + "\n";
}

export function diffOf(edits: readonly FileEdit[]): string {
  return edits.map((e) => unifiedDiff(e)).join("");
}

/**
 * Applies one search/replace edit (the format a model is asked to answer in). The search text must
 * occur exactly once, so an answer can never silently edit the wrong place.
 */
export function applySearchReplace(
  text: string,
  search: string,
  replace: string,
): { ok: true; text: string } | { ok: false; reason: string } {
  if (search.length === 0) return { ok: false, reason: "empty search text" };
  const first = text.indexOf(search);
  if (first === -1) return { ok: false, reason: "search text not found in the file" };
  if (text.indexOf(search, first + 1) !== -1) return { ok: false, reason: "search text is not unique" };
  return { ok: true, text: text.slice(0, first) + replace + text.slice(first + search.length) };
}
