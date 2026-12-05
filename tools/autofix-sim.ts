/**
 * AutoFix live-bug simulator — `npm run autofix:sim [-- --scenario AF-01 --keep --out <dir>]`
 *
 * For every scenario in sandbox/autofix-lab/scenarios it rebuilds a realistic production situation
 * with REAL processes, not canned fixtures:
 *   1. a git repository of the lab service (payments-mini) with a baseline commit,
 *   2. the scenario's "bad deploy" committed by a human author (and, if any, a human's fix/ branch),
 *   3. the release deployed to a scratch directory and driven by production-like traffic — the errors
 *      are real V8 stack traces written as pino JSON log lines,
 *   4. AutoFix ingests the log, analyses, verifies in a sandbox, opens/merges a change request,
 *   5. after a merge, the fixed release is redeployed, the same traffic replayed, and the signature
 *      monitored → RESOLVED or REGRESSED/REVERTED.
 * The scorecard compares outcomes with each scenario's `expect` block (used ONLY here — src/ never
 * reads scenario files) and writes evidence to docs/evidence/autofix/.
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { loadAutofixConfig, withDomain } from "../src/adapters/autofix/config.js";
import { JsonlErrorSource } from "../src/adapters/autofix/error-events.js";
import { GitRepository, LocalGitChangeRequests } from "../src/adapters/autofix/git.js";
import { ProcessSandbox } from "../src/adapters/autofix/process-sandbox.js";
import { InMemoryAutofixStore } from "../src/adapters/autofix/stores.js";
import { RandomIds } from "../src/adapters/ids.js";
import { AutofixService } from "../src/app/autofix/autofix-service.js";
import type { RemediationAgent } from "../src/app/autofix/remediation-agent.js";
import { buildRemediationAgent } from "../src/api/autofix/compose.js";
import type { AutofixRun, AutonomyLevel } from "../src/core/autofix/index.js";
import type { Clock } from "../src/ports/clock.js";

const ROOT = resolve(import.meta.dirname, "..");
const LAB = join(ROOT, "sandbox/autofix-lab");

interface Change {
  path: string;
  search?: string;
  replace?: string;
  content?: string;
}
interface Commit {
  author: string;
  minutesAgo: number;
  message: string;
  changes: Change[];
}
export interface Scenario {
  id: string;
  title: string;
  story: string;
  autonomy: AutonomyLevel;
  approve: boolean;
  deploy: Commit | null;
  humanBranch?: Commit & { name: string };
  workload: {
    seed: number;
    concurrency: number;
    env?: Record<string, string | null>;
    requests: { route: string; input: unknown; repeat: number }[];
  };
  expect: Expect;
  /** When the remediation agent is on (`--agent`): what changes. Unset = same as `expect`. */
  agent?: { approve?: boolean; expect: Expect & { agentOutcome?: string; regressionTest?: boolean } };
}
interface Expect {
  defectClass: string;
  status: string;
  strategy?: string;
  code?: string;
  injection?: boolean;
}

export class OffsetClock implements Clock {
  private offset = 0;
  now() {
    return new Date(Date.now() + this.offset);
  }
  advance(ms: number) {
    this.offset += ms;
  }
}

function sh(cwd: string, cmd: string, args: string[], env: Record<string, string> = {}) {
  return execFileSync(cmd, args, {
    cwd,
    env: { ...process.env, ...env },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function applyChanges(dir: string, changes: Change[]) {
  for (const c of changes) {
    const file = join(dir, c.path);
    if (c.content !== undefined) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, c.content);
      continue;
    }
    const text = readFileSync(file, "utf8");
    if (!c.search || !text.includes(c.search))
      throw new Error(`scenario change: search text not found in ${c.path}`);
    writeFileSync(file, text.replace(c.search, c.replace ?? ""));
  }
}

function commit(dir: string, c: { author: string; minutesAgo: number; message: string }) {
  const m = /^(.*?)\s*<([^>]+)>$/.exec(c.author)!;
  const date = new Date(Date.now() - c.minutesAgo * 60_000).toISOString();
  const env = {
    GIT_AUTHOR_NAME: m[1]!,
    GIT_AUTHOR_EMAIL: m[2]!,
    GIT_COMMITTER_NAME: m[1]!,
    GIT_COMMITTER_EMAIL: m[2]!,
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_DATE: date,
  };
  sh(dir, "git", ["add", "-A"]);
  sh(dir, "git", ["commit", "-q", "-m", c.message], env);
}

/** Deploys a revision to `<root>/<name>/app` (like a container's /app) and drives the workload. */
export function deployAndDrive(
  work: string,
  repo: string,
  revision: string,
  name: string,
  s: Scenario,
  logFile: string,
) {
  const app = join(work, name, "app");
  mkdirSync(app, { recursive: true });
  spawnSync("sh", ["-c", `git -C '${repo}' archive --format=tar ${revision} | tar -x -C '${app}'`], {
    stdio: "ignore",
  });
  const spec = join(work, name, "spec.json");
  writeFileSync(spec, JSON.stringify(s.workload));
  const env: Record<string, string | undefined> = {
    ...process.env,
    RELEASE: revision,
    LEDGER_BASE_URL: "http://ledger.prod.internal:8080",
  };
  for (const [k, v] of Object.entries(s.workload.env ?? {})) {
    if (v === null) delete env[k];
    else env[k] = v;
  }
  const r = spawnSync(process.execPath, ["scripts/workload.mjs", spec], { cwd: app, env, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`workload failed: ${r.stderr}`);
  writeFileSync(logFile, r.stdout, { flag: "a" });
  return {
    stats: JSON.parse(/workload: (.*)/.exec(r.stderr)?.[1] ?? "{}") as Record<string, number>,
    errors: r.stdout.split("\n").filter(Boolean).length,
  };
}

/** Builds the service repository for a scenario; returns the released (deployed) revision. */
export function prepareRepo(s: Scenario, repo: string): string {
  cpSync(join(LAB, "payments-mini"), repo, { recursive: true, filter: (p) => !p.includes("node_modules") });
  sh(repo, "git", ["init", "-q", "-b", "main"]);
  commit(repo, {
    author: "Platform Team <platform@kolapata.example>",
    minutesAgo: 180,
    message: "payments-mini v1.0.0",
  });
  if (s.deploy) {
    applyChanges(repo, s.deploy.changes);
    commit(repo, s.deploy);
  }
  const release = sh(repo, "git", ["rev-parse", "main"]).trim();
  if (s.humanBranch) {
    sh(repo, "git", ["checkout", "-q", "-b", s.humanBranch.name]);
    applyChanges(repo, s.humanBranch.changes);
    commit(repo, s.humanBranch);
    sh(repo, "git", ["checkout", "-q", "main"]);
  }
  sh(repo, "git", ["checkout", "-q", "--detach"]); // the target branch is moved with update-ref only
  return release;
}

export interface ScenarioResult {
  id: string;
  title: string;
  pass: boolean;
  checks: { name: string; expected: unknown; actual: unknown; ok: boolean }[];
  run: AutofixRun | null;
  traffic: { before: Record<string, number>; after: Record<string, number> | null };
  seconds: number;
}

export async function runScenario(
  s: Scenario,
  opts: { keep?: boolean; log?: (m: string) => void; agent?: RemediationAgent | null } = {},
): Promise<ScenarioResult> {
  const log = opts.log ?? (() => undefined);
  const t0 = Date.now();
  const work = mkdtempSync(join(tmpdir(), `autofix-sim-${s.id}-`));
  const repo = join(work, "repo");
  try {
    // 1-2. Repository history: baseline, bad deploy, optional human branch.
    const release = prepareRepo(s, repo);

    // 3. Production traffic on the release.
    const logFile = join(work, "errors.jsonl");
    const before = deployAndDrive(work, repo, release, "deploy-1", s, logFile);
    log(`  traffic: ${JSON.stringify(before.stats)}`);

    // 4. AutoFix.
    const base = loadAutofixConfig(join(ROOT, "config/autofix.yaml"));
    const settings = withDomain(base, { autonomy: s.autonomy });
    const clock = new OffsetClock();
    const store = new InMemoryAutofixStore();
    const service = new AutofixService({
      store,
      repo: new GitRepository(repo, "main", settings.domain.botAuthorPattern),
      sandbox: new ProcessSandbox({
        repoDir: repo,
        setup: settings.sandbox.setup,
        setupTimeoutMs: settings.sandbox.timeoutMs,
        linkNodeModules: settings.sandbox.linkNodeModules,
        wrapper: settings.sandbox.wrapper,
        envPassthrough: settings.sandbox.envPassthrough,
      }),
      changeRequests: new LocalGitChangeRequests(repo, "main", settings.changeRequests.author),
      patcher: null,
      agent: opts.agent ?? null,
      clock,
      ids: new RandomIds(),
      settings: () => ({
        domain: settings.domain,
        commands: {
          test: settings.sandbox.test,
          build: settings.sandbox.build,
          repro: settings.sandbox.repro,
          timeoutMs: settings.sandbox.timeoutMs,
        },
        branchPrefix: settings.changeRequests.branchPrefix,
      }),
    });
    const source = new JsonlErrorSource(logFile, "pino");
    await service.poll(source, new Date(Date.now() - 3600_000), new Date(Date.now() + 60_000));
    const runs = await service.analyzePending();
    let run = runs[0] ?? null;
    if (runs.length > 1) log(`  note: ${runs.length} signatures analysed; scoring the most frequent`);
    if (run) log(`  run ${run.id}: ${run.status} — ${run.decision?.detail ?? ""}`);

    const agentMode = !!opts.agent && !!s.agent;
    const expect = agentMode ? s.agent!.expect : s.expect;
    const approve = agentMode ? (s.agent!.approve ?? s.approve) : s.approve;
    if (run?.agent)
      for (const st of run.agent.steps)
        log(`    agent ${st.n}. ${st.phase}/${st.tool} ${st.ok ? "✓" : "✗"} ${st.note.slice(0, 140)}`);
    if (run && run.status === "AWAITING_APPROVAL" && approve) {
      run = await service.approve(
        run.id,
        { id: "sim-service-owner", role: "service-owner" },
        "diff and sandbox proof reviewed",
      );
      log(`  approved by service-owner → ${run.status}`);
    }
    let after: Record<string, number> | null = null;
    if (run && run.status === "MONITORING") {
      // 5. Redeploy the merged revision, replay the same traffic, then judge the monitor window.
      const fixed = run.changeRequest!.mergedRevision!;
      after = deployAndDrive(work, repo, fixed, "deploy-2", s, logFile).stats;
      log(`  traffic after fix: ${JSON.stringify(after)}`);
      await service.poll(
        source,
        new Date(Date.parse(run.monitor!.startedAt) - 1000),
        new Date(Date.now() + 60_000),
      );
      clock.advance(settings.domain.monitor.windowSeconds * 1000 + 1000);
      run = await service.monitor(run.id);
      log(`  monitor → ${run.status}`);
    }

    const chosen = run?.candidates.find((c) => c.candidate.id === run?.chosenCandidateId)?.candidate;
    const ax = agentMode ? s.agent!.expect : null;
    const checks = [
      { name: "defect class", expected: expect.defectClass, actual: run?.triage?.defectClass ?? null },
      { name: "final status", expected: expect.status, actual: run?.status ?? null },
      ...(expect.strategy
        ? [{ name: "strategy", expected: expect.strategy, actual: chosen?.strategy ?? null }]
        : []),
      ...("code" in expect
        ? [{ name: "gate code", expected: expect.code ?? null, actual: run?.decision?.code ?? null }]
        : []),
      ...(expect.injection
        ? [{ name: "injection flagged", expected: true, actual: run?.triage?.injection.flagged ?? false }]
        : []),
      ...(ax?.agentOutcome
        ? [{ name: "agent outcome", expected: ax.agentOutcome, actual: run?.agent?.outcome ?? null }]
        : []),
      ...(ax?.regressionTest !== undefined
        ? [
            {
              name: "regression test proven",
              expected: ax.regressionTest,
              actual: run?.agent?.regressionTest?.proven ?? false,
            },
          ]
        : []),
    ].map((c) => ({ ...c, ok: c.expected === c.actual }));
    return {
      id: s.id,
      title: s.title,
      pass: checks.every((c) => c.ok),
      checks,
      run,
      traffic: { before: before.stats, after },
      seconds: (Date.now() - t0) / 1000,
    };
  } finally {
    if (opts.keep) log(`  kept: ${work}`);
    else rmSync(work, { recursive: true, force: true });
  }
}

export function loadScenarios(ids: readonly string[] = []): Scenario[] {
  const dir = join(LAB, "scenarios");
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as Scenario)
    .filter((s) => ids.length === 0 || ids.includes(s.id));
}

/** Evidence without whole-file contents (the diff is kept). */
function evidence(r: ScenarioResult) {
  const run = r.run && {
    ...r.run,
    candidates: r.run.candidates.map((c) => ({
      ...c,
      candidate: { ...c.candidate, edits: c.candidate.edits.map((e) => ({ path: e.path })) },
    })),
  };
  return {
    ...r,
    run,
    label: "simulated (real processes, real git, real stack traces; synthetic service and traffic)",
  };
}

function summary(results: ScenarioResult[]): string {
  const rows = results.map((r) => {
    const chosen = r.run?.candidates.find((c) => c.candidate.id === r.run?.chosenCandidateId)?.candidate;
    return `| ${r.id} | ${r.title} | ${r.run?.triage?.defectClass ?? "-"} | ${chosen?.strategy ?? "-"} | ${r.run?.decision?.outcome ?? "-"}${r.run?.decision?.code ? ` (${r.run.decision.code})` : ""} | ${r.run?.status ?? "-"} | ${r.traffic.before["server"] ?? 0} → ${r.traffic.after ? (r.traffic.after["server"] ?? 0) : "n/a"} | ${r.pass ? "PASS" : "FAIL"} |`;
  });
  return [
    "# AutoFix simulation scorecard",
    "",
    `Generated ${new Date().toISOString()} by \`npm run autofix:sim\`. Label (§14D): **simulated** — real git, real Node processes and real V8 stack traces against the fictional payments-mini service; traffic is synthetic.`,
    "",
    "| Scenario | Title | Triage | Fix strategy | Gate outcome | Final status | 5xx before → after fix | Result |",
    "|---|---|---|---|---|---|---|---|",
    ...rows,
    "",
    `**${results.filter((r) => r.pass).length}/${results.length} scenarios behave as specified.**`,
  ].join("\n");
}

async function main() {
  const args = process.argv.slice(2);
  const ids: string[] = [];
  let out = join(ROOT, "docs/evidence/autofix");
  let keep = false;
  let useAgent = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--scenario") ids.push(...String(args[++i]).split(","));
    else if (args[i] === "--out") out = resolve(String(args[++i]));
    else if (args[i] === "--keep") keep = true;
    else if (args[i] === "--agent") useAgent = true;
  }
  const agentSettings = loadAutofixConfig(join(ROOT, "config/autofix.yaml")).agent;
  const agent = useAgent ? buildRemediationAgent({ ...agentSettings, enabled: true }) : null;
  if (agent) console.log(`remediation agent on: ${agent.name}\n`);
  if (agent && !args.includes("--out")) out = join(ROOT, "docs/evidence/autofix-agent");
  const scenarios = loadScenarios(ids);
  if (scenarios.length === 0) throw new Error("no scenarios matched");
  mkdirSync(out, { recursive: true });
  const results: ScenarioResult[] = [];
  for (const s of scenarios) {
    console.log(`▶ ${s.id} ${s.title}`);
    const r = await runScenario(s, { keep, agent, log: (m) => console.log(m) });
    for (const c of r.checks)
      if (!c.ok)
        console.log(`  ✗ ${c.name}: expected ${JSON.stringify(c.expected)}, got ${JSON.stringify(c.actual)}`);
    console.log(`  ${r.pass ? "✓ PASS" : "✗ FAIL"} (${r.seconds.toFixed(1)}s)`);
    writeFileSync(join(out, `${s.id}.json`), JSON.stringify(evidence(r), null, 2));
    results.push(r);
  }
  if (ids.length === 0 || existsSync(join(out, "SUMMARY.md")) === false)
    writeFileSync(join(out, "SUMMARY.md"), summary(results) + "\n");
  console.log(
    `\n${results.filter((r) => r.pass).length}/${results.length} scenarios pass — evidence in ${out}`,
  );
  if (results.some((r) => !r.pass)) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) await main();
