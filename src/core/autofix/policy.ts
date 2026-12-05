/**
 * Patch policy (output guardrail). A candidate — from a rule, a revert or a model — must stay small,
 * stay out of protected paths, never touch tests to make them pass, and never add the classic ways of
 * hiding a failure (skips, lint/type suppressions, empty catches, process exits, eval).
 * Each violation names the rule so the refusal is explained.
 */
import { addedLines, changedLines, removedLines } from "./diff.js";
import type { AutofixPolicyConfig, PatchCandidate, PatchPolicyResult, PolicyViolation } from "./model.js";

const re = (p: string) => {
  try {
    return new RegExp(p);
  } catch {
    return null;
  }
};

export function checkPatchPolicy(
  candidate: PatchCandidate,
  policy: AutofixPolicyConfig,
  knownFiles: ReadonlySet<string>,
): PatchPolicyResult {
  const violations: PolicyViolation[] = [];
  let added = 0;
  let removed = 0;
  const paths = new Set<string>();
  for (const e of candidate.edits) {
    paths.add(e.path);
    if (e.path.startsWith("/") || e.path.split("/").includes("..") || e.path.includes("\\"))
      violations.push({ rule: "path_escape", detail: `${e.path} is not a plain repository path` });
    if (!knownFiles.has(e.path))
      violations.push({ rule: "unknown_file", detail: `${e.path} does not exist at the deployed revision` });
    for (const p of policy.protectedPaths)
      if (re(p)?.test(e.path))
        violations.push({ rule: "protected_path", detail: `${e.path} matches protected /${p}/` });
    for (const p of policy.testPaths)
      if (re(p)?.test(e.path))
        violations.push({
          rule: "edits_tests",
          detail: `${e.path} is a test (/${p}/): fixes change code, not tests`,
        });
    const delta = changedLines(e.before, e.after);
    added += delta.added;
    removed += delta.removed;
    for (const line of addedLines(e.before, e.after))
      for (const p of policy.forbiddenAddedPatterns)
        if (re(p)?.test(line))
          violations.push({
            rule: "forbidden_pattern",
            detail: `adds /${p}/ in ${e.path}: ${line.trim().slice(0, 80)}`,
          });
    const assertsRemoved = removedLines(e.before, e.after).filter((l) =>
      /\b(assert|expect|invariant)\b/.test(l),
    );
    if (assertsRemoved.length > 0)
      violations.push({
        rule: "removes_assertion",
        detail: `removes ${assertsRemoved.length} assertion line(s) in ${e.path}`,
      });
  }
  if (paths.size > policy.maxFiles)
    violations.push({ rule: "too_many_files", detail: `${paths.size} files > ${policy.maxFiles}` });
  if (added + removed > policy.maxChangedLines)
    violations.push({
      rule: "too_large",
      detail: `${added + removed} changed lines > ${policy.maxChangedLines} (a reviewable fix is small)`,
    });
  if (candidate.edits.length === 0)
    violations.push({ rule: "empty", detail: "the candidate changes nothing" });
  return { allowed: violations.length === 0, violations, stats: { files: paths.size, added, removed } };
}
