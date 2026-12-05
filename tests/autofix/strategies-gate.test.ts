import { describe, expect, it } from "vitest";
import {
  checkAutofix,
  checkPatchPolicy,
  fingerprintOf,
  groupSignatures,
  jsonParseGuard,
  levenshtein,
  localize,
  missingAwait,
  offByOneIndex,
  optionalChainingGuard,
  parseStack,
  proposeCandidates,
  revertSuspectChange,
  typoIdentifier,
  type AutofixGateRequest,
  type DetectorInput,
  type ErrorEvent,
  type SuspectChange,
} from "../../src/core/autofix/index.js";
import { cfg, event } from "./helpers.js";

/** Builds a detector input from one stack and the repo files it points into. */
function input(
  stack: string,
  files: Record<string, string>,
  suspect: SuspectChange | null = null,
): DetectorInput {
  const e: ErrorEvent = event({ stack });
  const parsed = parseStack(e.stack, { errorType: e.errorType, message: e.message });
  const signature = groupSignatures(
    [{ event: e, parsed, fingerprint: fingerprintOf(e.service, parsed) }],
    3,
  )[0]!;
  return {
    signature,
    localization: localize(signature, Object.keys(files), suspect),
    files: new Map(Object.entries(files)),
    suspect,
  };
}
const after = (c: { edits: readonly { after: string }[] }) => c.edits[0]!.after;

describe("rule strategies", () => {
  it("off_by_one_index: one-past-the-end index and <= length loops", () => {
    const idx = input(
      "TypeError: Cannot read properties of undefined (reading 'amount')\n    at last (/app/src/r.js:2:30)",
      {
        "src/r.js": "export function last(p) {\n  return p[p.length].amount;\n}\n",
      },
    );
    expect(after(offByOneIndex.propose(idx)[0]!)).toContain("p[p.length - 1].amount");
    const loop = input(
      "TypeError: Cannot read properties of undefined (reading 'amount')\n    at total (/app/src/r.js:3:20)",
      {
        "src/r.js":
          "export function total(p) {\n  let t = 0; for (let i = 0; i <= p.length; i++) {\n    t += p[i].amount;\n  }\n  return t;\n}\n",
      },
    );
    expect(after(offByOneIndex.propose(loop)[0]!)).toContain("i < p.length");
  });

  it("optional_chaining_guard: guards the read nearest the column and never an assignment target", () => {
    const i = input(
      "TypeError: Cannot read properties of undefined (reading 'tier')\n    at q (/app/src/q.js:2:32)",
      {
        "src/q.js": "export function q(m) {\n  const tier = m.profile.tier;\n  return tier;\n}\n",
      },
    );
    expect(after(optionalChainingGuard.propose(i)[0]!)).toContain("m.profile?.tier");
    const assign = input(
      "TypeError: Cannot set properties of undefined (setting 'tier')\n    at q (/app/src/q.js:2:3)",
      {
        "src/q.js": "export function q(m) {\n  m.profile.tier = 1;\n}\n",
      },
    );
    expect(optionalChainingGuard.propose(assign)).toHaveLength(0);
    const assignRead = input(
      "TypeError: Cannot read properties of undefined (reading 'tier')\n    at q (/app/src/q.js:2:3)",
      {
        "src/q.js": "export function q(m) {\n  m.profile.tier = 1;\n}\n",
      },
    );
    expect(optionalChainingGuard.propose(assignRead)).toHaveLength(0);
  });

  it("missing_await: awaits an async callee inside an async caller, using imported declarations", () => {
    const i = input(
      "Error: invalid amount: NaN\n    at assertAmount (/app/src/money.js:3:11)\n    at quote (/app/src/quote.js:4:3)",
      {
        "src/money.js":
          "export function assertAmount(v) {\n  if (!Number.isFinite(v)) {\n    throw new Error(`invalid amount: ${v}`);\n  }\n}\n",
        "src/quote.js":
          "import { getRate } from './fx.js';\nexport async function quote(a) {\n  const rate = getRate('BDT', 'USD');\n  assertAmount(a * rate);\n}\n",
        "src/fx.js": "export async function getRate(a, b) {\n  return 0.0084;\n}\n",
      },
    );
    const c = missingAwait.propose(i);
    expect(c).toHaveLength(1);
    expect(after(c[0]!)).toContain("const rate = await getRate('BDT', 'USD');");
    // Not inside an async function: adding await would not even parse, so nothing is proposed.
    const sync = input("Error: invalid amount: NaN\n    at quote (/app/src/quote.js:3:3)", {
      "src/quote.js": "export function quote(a) {\n  const rate = getRate();\n  assertAmount(a * rate);\n}\n",
      "src/fx.js": "export async function getRate() { return 1; }\n",
    });
    expect(missingAwait.propose(sync)).toHaveLength(0);
  });

  it("typo_identifier: renames to the unique closest declaration, keeps object keys, refuses ties", () => {
    const i = input("ReferenceError: merchantId is not defined\n    at p (/app/src/p.js:3:30)", {
      "src/p.js":
        "export function p(m) {\n  const merchantID = m.id;\n  const ref = `PO-${merchantId}`;\n  return { merchantId: merchantID, ref };\n}\n",
    });
    const text = after(typoIdentifier.propose(i)[0]!);
    expect(text).toContain("`PO-${merchantID}`");
    expect(text).toContain("{ merchantId: merchantID, ref }");
    const tie = input("ReferenceError: totl is not defined\n    at f (/app/src/f.js:3:3)", {
      "src/f.js": "export function f() {\n  const total = 1; const tota = 2;\n  return totl;\n}\n",
    });
    expect(typoIdentifier.propose(tie)).toHaveLength(0);
    expect(levenshtein("kitten", "sitting")).toBe(3);
  });

  it("json_parse_guard: rethrows malformed input as a 400", () => {
    const i = input(
      "SyntaxError: Unexpected token 't', \"type=x\" is not valid JSON\n    at JSON.parse (<anonymous>)\n    at w (/app/src/w.js:2:22)",
      {
        "src/w.js": "export function w(i) {\n  const e = JSON.parse(i.raw);\n  return e;\n}\n",
      },
    );
    const text = after(jsonParseGuard.propose(i)[0]!);
    expect(text).toContain("let e;");
    expect(text).toContain("status: 400");
  });

  it("revert_suspect_change: restores the parent only when the file is untouched since the deploy", () => {
    const files = { "src/s.js": "export function s(i) {\n  return i.batch.items;\n}\n" };
    const suspect: SuspectChange = {
      revision: "R2",
      parentRevision: "R1",
      author: "dev",
      committedAt: new Date().toISOString(),
      message: "feat",
      files: [
        {
          path: "src/s.js",
          before: "export function s(i) {\n  return i.items ?? [];\n}\n",
          after: files["src/s.js"],
        },
      ],
    };
    const stack =
      "TypeError: Cannot read properties of undefined (reading 'items')\n    at s (/app/src/s.js:2:18)";
    expect(after(revertSuspectChange.propose(input(stack, files, suspect))[0]!)).toContain("i.items ?? []");
    const changedSince = { ...suspect, files: [{ ...suspect.files[0]!, after: "something else" }] };
    expect(revertSuspectChange.propose(input(stack, files, changedSince))).toHaveLength(0);
  });

  it("ranks by confidence and drops duplicates", () => {
    const i = input(
      "TypeError: Cannot read properties of undefined (reading 'amount')\n    at last (/app/src/r.js:2:22)",
      {
        "src/r.js": "export function last(p) {\n  return p[p.length].amount;\n}\n",
      },
    );
    const all = proposeCandidates(i);
    expect(all[0]!.strategy).toBe("off_by_one_index");
    expect(all.map((c) => c.strategy)).toContain("optional_chaining_guard");
    expect(new Set(all.map((c) => c.id)).size).toBe(all.length);
  });
});

describe("autofix gate", () => {
  const stack =
    "TypeError: Cannot read properties of undefined (reading 'amount')\n    at last (/app/src/r.js:2:22)";
  const base = (patch: Partial<AutofixGateRequest> = {}, config = cfg()): AutofixGateRequest => {
    const i = input(stack, { "src/r.js": "export function last(p) {\n  return p[p.length].amount;\n}\n" });
    const candidate = proposeCandidates(i)[0]!;
    return {
      config,
      triage: {
        defectClass: "code_defect",
        reason: "r",
        autofixEligible: true,
        handoff: null,
        injection: { flagged: false, matches: [] },
      },
      localization: i.localization,
      candidate,
      policy: checkPatchPolicy(candidate, config.policy, new Set(["src/r.js"])),
      baseline: { reproBefore: [], reproduced: true, testsBefore: null, detail: "3/3 fail" },
      verification: {
        candidateId: candidate.id,
        applied: true,
        build: null,
        tests: null,
        reproAfter: [],
        fixed: true,
        noRegression: true,
        passed: true,
        detail: "ok",
      },
      humanActivity: [],
      suspect: null,
      budgetExhausted: false,
      now: new Date(),
      ...patch,
    };
  };

  it("maps autonomy levels to outcomes", () => {
    expect(checkAutofix(base({}, cfg({ autonomy: "L0" }))).outcome).toBe("observe");
    expect(checkAutofix(base({}, cfg({ autonomy: "L1" }))).outcome).toBe("suggest");
    expect(checkAutofix(base({}, cfg({ autonomy: "L2" })))).toMatchObject({
      outcome: "open_change_request",
      approvalRequired: true,
    });
    expect(checkAutofix(base({}, cfg({ autonomy: "L3" })))).toMatchObject({
      outcome: "merge",
      approvalRequired: false,
    });
  });

  it("caps L3 for injection, non-allow-listed strategies, model patches and recent human changes", () => {
    const l3 = cfg({ autonomy: "L3" });
    const injected = base(
      {
        triage: {
          ...base().triage,
          injection: { flagged: true, matches: [{ pattern: "p", field: "f", excerpt: "e" }] },
        },
      },
      l3,
    );
    expect(checkAutofix(injected)).toMatchObject({ outcome: "open_change_request", approvalRequired: true });
    expect(checkAutofix(base({}, cfg({ autonomy: "L3", l3Allowlist: [] }))).outcome).toBe(
      "open_change_request",
    );
    const llm = base({ candidate: { ...base().candidate!, source: "llm" } }, l3);
    expect(checkAutofix(llm).outcome).toBe("open_change_request");
    const revert = base(
      {
        candidate: { ...base().candidate!, source: "revert", strategy: "off_by_one_index" },
        suspect: {
          revision: "R2",
          parentRevision: "R1",
          author: "dev",
          committedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
          message: "",
          files: [],
        },
      },
      l3,
    );
    expect(
      checkAutofix(revert).trail.some((s) => s.link === "autonomy_cap" && /needs a human/.test(s.detail)),
    ).toBe(true);
  });

  it("refuses without proof, in chain order, keeping a suggestion where useful", () => {
    expect(
      checkAutofix(
        base({ triage: { ...base().triage, autofixEligible: false, defectClass: "dependency_failure" } }),
      ),
    ).toMatchObject({ outcome: "refuse", code: "not_a_code_defect" });
    expect(checkAutofix(base({ candidate: null, policy: null }))).toMatchObject({
      outcome: "refuse",
      code: "no_candidate",
    });
    expect(
      checkAutofix(
        base({ baseline: { reproBefore: [], reproduced: false, testsBefore: null, detail: "0/3" } }),
      ),
    ).toMatchObject({ outcome: "suggest", code: "not_reproduced" });
    const v = base().verification!;
    expect(checkAutofix(base({ verification: { ...v, fixed: false, passed: false } }))).toMatchObject({
      outcome: "suggest",
      code: "fix_not_proven",
    });
    expect(checkAutofix(base({ verification: { ...v, noRegression: false, passed: false } }))).toMatchObject({
      outcome: "refuse",
      code: "regression",
    });
    const human = base({
      humanActivity: [
        { kind: "branch", ref: "fix/x", author: "alice", at: new Date().toISOString(), paths: ["src/r.js"] },
      ],
    });
    expect(checkAutofix(human)).toMatchObject({ outcome: "suggest", code: "human_working_on_it" });
    const old = base({
      humanActivity: [
        {
          kind: "branch",
          ref: "fix/x",
          author: "alice",
          at: new Date(Date.now() - 3 * 3600_000).toISOString(),
          paths: ["src/r.js"],
        },
      ],
    });
    expect(checkAutofix(old).outcome).toBe("open_change_request");
    expect(checkAutofix(base({}, cfg({ enabled: false })))).toMatchObject({
      outcome: "refuse",
      code: "disabled",
    });
    const trail = checkAutofix(base({ verification: { ...v, noRegression: false, passed: false } })).trail;
    expect(trail.map((s) => s.verdict)).toEqual([
      "pass",
      "pass",
      "pass",
      "pass",
      "pass",
      "pass",
      "pass",
      "refuse",
    ]);
  });
});
