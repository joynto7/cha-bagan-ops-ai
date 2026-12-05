/**
 * AutoFix use cases (Pipes & Filters): group → triage → localise → propose → policy → baseline →
 * verify → gate → act (suggest / change request / merge) → monitor → resolve or compensate.
 *
 * The service owns no I/O of its own: every resource comes through a port, so the same pipeline runs
 * against the simulated lab, a local clone, or GitHub + Loki in production.
 */
import {
  buildCandidate,
  checkAutofix,
  checkPatchPolicy,
  fingerprintOf,
  groupSignatures,
  isTerminal,
  localize,
  parseStack,
  proposeCandidates,
  relativeImports,
  transition,
  triage,
  type Actor,
  type AutofixConfig,
  type AutofixDecision,
  type AutofixEventType,
  type AutofixHistoryEvent,
  type AutofixRun,
  type AutofixStatus,
  type Baseline,
  type CandidateRecord,
  type CandidateVerification,
  type CommandResult,
  type ErrorEvent,
  type FileEdit,
  type ErrorSignature,
  type HumanActivity,
  type Localization,
  type PatchCandidate,
  type SuspectChange,
  type Triage,
} from "../../core/autofix/index.js";
import type { Clock } from "../../ports/clock.js";
import type {
  AutofixStore,
  ChangeRequests,
  ErrorSource,
  PatchGenerator,
  Sandbox,
  SandboxWorkspace,
  SourceRepository,
} from "../../ports/autofix.js";
import type { IdGenerator } from "../repositories.js";
import type { AgentEnvironment, RemediationAgent } from "./remediation-agent.js";

export interface VerifyCommands {
  readonly test: string;
  readonly build: string | null;
  /** Replay harness; `{input}` is replaced by the (shell-quoted) path of one captured request. */
  readonly repro: string;
  readonly timeoutMs: number;
}

export interface AutofixRuntime {
  readonly domain: AutofixConfig;
  readonly commands: VerifyCommands;
  readonly branchPrefix: string;
}

export interface AutofixDeps {
  readonly store: AutofixStore;
  readonly repo: SourceRepository;
  readonly sandbox: Sandbox;
  readonly changeRequests: ChangeRequests;
  readonly patcher?: PatchGenerator | null;
  /** Bounded model-driven agent (investigate → fix → verify → review → regression test); preferred over `patcher`. */
  readonly agent?: RemediationAgent | null;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly settings: () => AutofixRuntime;
}

export class AutofixNotFoundError extends Error {}
export class AutofixStateError extends Error {}
export class AutofixForbiddenError extends Error {}

const AGENT: Actor = { id: "autofix", role: "agent" };
const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export interface SignatureView {
  readonly signature: ErrorSignature;
  readonly triage: Triage;
  readonly runId: string | null;
  readonly runStatus: AutofixStatus | null;
}

export class AutofixService {
  constructor(private readonly d: AutofixDeps) {}

  // ---- ingestion ------------------------------------------------------------------------------
  async ingest(events: readonly ErrorEvent[]): Promise<{ added: number }> {
    return { added: await this.d.store.saveEvents(events) };
  }

  /** Pull from a live source (Loki, log file) for a window; duplicates are ignored by id. */
  async poll(source: ErrorSource, since: Date, until: Date): Promise<{ fetched: number; added: number }> {
    const events = await source.fetch(since, until);
    return { fetched: events.length, added: await this.d.store.saveEvents(events) };
  }

  private parsed(events: readonly ErrorEvent[]) {
    const cfg = this.d.settings().domain;
    return events.map((event) => {
      const parsed = parseStack(
        event.stack,
        { errorType: event.errorType, message: event.message },
        cfg.thirdPartyPaths,
      );
      return { event, parsed, fingerprint: fingerprintOf(event.service, parsed) };
    });
  }

  async signatures(): Promise<SignatureView[]> {
    const cfg = this.d.settings().domain;
    const events = await this.d.store.events();
    const byId = new Map(events.map((e) => [e.id, e]));
    const runs = await this.d.store.list();
    return groupSignatures(this.parsed(events), cfg.samplesPerSignature).map((signature) => {
      const run = runs.find((r) => r.signature.fingerprint === signature.fingerprint) ?? null;
      const samples = signature.sampleEventIds.map((id) => byId.get(id)!).filter(Boolean);
      return {
        signature,
        triage: triage(signature, samples, cfg),
        runId: run?.id ?? null,
        runStatus: run?.status ?? null,
      };
    });
  }

  list() {
    return this.d.store.list();
  }

  async get(id: string): Promise<AutofixRun> {
    const run = await this.d.store.get(id);
    if (!run) throw new AutofixNotFoundError(`no autofix run ${id}`);
    return run;
  }

  /** Worker entry: analyse every signature above the noise floor that has no run at its release yet. */
  async analyzePending(actor: Actor = AGENT): Promise<AutofixRun[]> {
    const cfg = this.d.settings().domain;
    const out: AutofixRun[] = [];
    for (const view of await this.signatures()) {
      if (view.signature.count < cfg.minEvents) continue;
      if (view.runStatus && !isTerminal(view.runStatus)) continue;
      const { run, replayed } = await this.analyze(view.signature.fingerprint, actor);
      if (!replayed) out.push(run);
    }
    return out;
  }

  // ---- the pipeline -----------------------------------------------------------------------------
  async analyze(fingerprint: string, actor: Actor = AGENT): Promise<{ run: AutofixRun; replayed: boolean }> {
    const { domain: cfg, commands, branchPrefix } = this.d.settings();
    const started = this.d.clock.now();
    const events = await this.d.store.events();
    const parsed = this.parsed(events);
    const signature = groupSignatures(parsed, cfg.samplesPerSignature).find(
      (s) => s.fingerprint === fingerprint,
    );
    if (!signature) throw new AutofixNotFoundError(`no error signature ${fingerprint}`);
    if (signature.count < cfg.minEvents && actor.role === "agent")
      throw new AutofixStateError(`signature has ${signature.count} event(s) < min_events ${cfg.minEvents}`);

    // Release → revision: the most recent release label the events carry.
    const latestRelease = [...signature.releases].pop() ?? null;
    const resolved = latestRelease ? await this.d.repo.resolve(latestRelease) : null;
    const revision = resolved ?? (await this.d.repo.head());
    const key = `${fingerprint}@${revision}`;
    const existing = await this.d.store.findByKey(key);
    if (existing) return { run: existing, replayed: true }; // idempotent: never a second PR for one defect

    const byId = new Map(events.map((e) => [e.id, e]));
    const samples = signature.sampleEventIds.map((id) => byId.get(id)).filter((e): e is ErrorEvent => !!e);
    let run = this.newRun(key, signature, revision, started, actor, latestRelease, resolved);

    // 1. Triage
    const t = triage(signature, samples, cfg);
    run = this.step(run, "TRIAGED", "triaged", actor, `${t.defectClass}: ${t.reason}`, {
      patch: { triage: t },
    });
    if (t.injection.flagged)
      run = this.event(
        run,
        "injection_flagged",
        actor,
        `suspected instructions to an agent in production text (${new Set(t.injection.matches.map((m) => m.pattern)).size} pattern(s), ${t.injection.matches.length} place(s)) — recorded as evidence, not followed`,
        t.injection,
      );
    if (!t.autofixEligible) return this.finish(run, cfg, { triage: t, localization: null }, actor);

    // 2. Localise against the repository at the deployed revision
    const repoFiles = await this.d.repo.listFiles(revision);
    const suspect = await this.d.repo.suspectChange(revision);
    const loc = localize(signature, repoFiles, suspect);
    run = { ...run, localization: loc, suspect: suspect ? summarize(suspect) : null };
    if (!loc.primary || loc.confidence < cfg.minConfidence)
      return this.finish(run, cfg, { triage: t, localization: loc }, actor);
    run = this.step(run, "LOCALIZED", "localized", actor, loc.reason, {
      data: { primary: loc.primary, confidence: loc.confidence },
    });

    // 3. Propose candidates (rules + revert), check policy
    const files = await this.contextFiles(revision, loc, repoFiles);
    const known = new Set(repoFiles);
    const candidates = proposeCandidates({ signature, localization: loc, files, suspect }).slice(
      0,
      cfg.budget.maxCandidates,
    );
    run = this.step(
      run,
      "PATCHING",
      "candidates_proposed",
      actor,
      `${candidates.length} candidate(s): ${candidates.map((c) => c.strategy).join(", ") || "none"}`,
      { data: candidates.map((c) => ({ id: c.id, strategy: c.strategy, confidence: c.confidence })) },
    );
    let records: CandidateRecord[] = candidates.map((c) => ({
      candidate: c,
      policy: checkPatchPolicy(c, cfg.policy, known),
      verification: null,
    }));
    run = { ...run, candidates: records, usage: { ...run.usage, candidates: records.length } };
    run = this.event(
      run,
      "policy_checked",
      actor,
      records
        .map(
          (r) =>
            `${r.candidate.strategy}: ${r.policy.allowed ? "allowed" : r.policy.violations.map((v) => v.rule).join("+")}`,
        )
        .join("; ") || "no candidates",
    );

    const humanActivity = await this.d.repo.humanActivity(
      [...new Set([loc.primary.path, ...candidates.flatMap((c) => c.edits.map((e) => e.path))])],
      new Date(started.getTime() - cfg.humanRecencySeconds * 1000),
      revision,
    );
    run = { ...run, humanActivity };

    // 4. Baseline + verification in the sandbox
    let baseline: Baseline | null = null;
    let budgetExhausted = false;
    const usage = { sandboxRuns: 0, modelTokens: 0 };
    const deadline = started.getTime() + cfg.budget.maxWallClockSeconds * 1000;
    const canRun = (n: number) =>
      usage.sandboxRuns + n <= cfg.budget.maxSandboxRuns && this.d.clock.now().getTime() < deadline;
    const runIn = async (ws: SandboxWorkspace, label: string, command: string): Promise<CommandResult> => {
      usage.sandboxRuns++;
      return ws.run(label, command, commands.timeoutMs);
    };

    const allowed = () => records.filter((r) => r.policy.allowed);
    // Sandbox time is spent when there is something to prove: a policy-clean candidate, or a model to ask.
    let preferredId: string | null = null;
    if ((allowed().length > 0 || this.d.patcher || this.d.agent) && canRun(samples.length + 2)) {
      run = this.step(
        run,
        "VERIFYING",
        "baseline_run",
        actor,
        "replaying production samples on the unpatched revision",
      );
      baseline = await this.baseline(revision, samples, commands, runIn);
      run = { ...run, baseline };
      run = this.event(run, "baseline_run", actor, baseline.detail);
      const reproducing = samples.filter((_, i) => baseline!.reproBefore[i]?.exitCode === 1);

      const verifyAll = async () => {
        for (const rec of allowed()) {
          if (rec.verification) continue;
          if (!canRun(reproducing.length + 2)) {
            budgetExhausted = true;
            break;
          }
          const v = await this.verify(
            revision,
            rec.candidate,
            reproducing,
            commands,
            runIn,
            (baseline?.testsBefore?.exitCode ?? 0) !== 0,
          );
          records = records.map((r) => (r.candidate.id === rec.candidate.id ? { ...r, verification: v } : r));
          run = this.event(run, "candidate_verified", actor, `${rec.candidate.strategy}: ${v.detail}`, {
            candidateId: v.candidateId,
            passed: v.passed,
          });
          if (v.passed) break;
        }
      };
      if (baseline.reproduced) await verifyAll();

      // Remediation agent, only when no rule candidate was proven.
      if (
        baseline.reproduced &&
        this.d.agent &&
        !records.some((r) => r.verification?.passed) &&
        canRun(reproducing.length + 2)
      ) {
        const suiteWasRed = (baseline.testsBefore?.exitCode ?? 0) !== 0;
        const env: AgentEnvironment = {
          signature,
          localization: loc,
          suspect,
          samples: reproducing,
          files,
          knownFiles: repoFiles,
          cfg,
          suiteWasGreen: !suiteWasRed,
          readFile: (path) => this.d.repo.readFile(revision, path),
          verify: async (candidate) => {
            if (!canRun(reproducing.length + 2)) {
              budgetExhausted = true;
              return null;
            }
            return this.verify(revision, candidate, reproducing, commands, runIn, suiteWasRed);
          },
          proveTest: async (test, fix) =>
            canRun(2) ? this.proveRegressionTest(revision, test, fix, commands, runIn) : null,
          timeLeft: () => this.d.clock.now().getTime() < deadline,
          record: (type, note, data) => {
            run = this.event(run, type, actor, note, data);
          },
        };
        run = this.event(run, "candidates_proposed", actor, `remediation agent ${this.d.agent.name} started`);
        const result = await this.d.agent.run(env);
        records = [...records, ...result.records];
        preferredId = result.preferredId;
        usage.modelTokens += result.trace.tokens;
        run = { ...run, agent: result.trace };
        run = this.event(
          run,
          "agent_step",
          actor,
          `agent finished: ${result.trace.outcome} after ${result.trace.attempts} attempt(s), ${result.trace.steps.length} step(s)${result.trace.regressionTest?.proven ? "; regression test proven" : ""}`,
        );
      }

      // Optional single-shot model candidate, only when no rule candidate was proven and no agent ran.
      if (
        baseline.reproduced &&
        !this.d.agent &&
        this.d.patcher &&
        !records.some((r) => r.verification?.passed) &&
        records.length < cfg.budget.maxCandidates + 1 &&
        canRun(reproducing.length + 2)
      ) {
        const llm = await this.d.patcher.propose({ signature, localization: loc, files, suspect, samples });
        usage.modelTokens += llm.patch?.tokens ?? 0;
        if (llm.patch) {
          const c = buildCandidate({
            strategy: "model_patch",
            source: "llm",
            title: llm.patch.title,
            rationale: llm.patch.rationale,
            confidence: 0.55,
            edits: llm.patch.edits,
          });
          records = [
            ...records,
            { candidate: c, policy: checkPatchPolicy(c, cfg.policy, known), verification: null },
          ];
          run = this.event(run, "candidates_proposed", actor, `model candidate from ${this.d.patcher.name}`, {
            id: c.id,
          });
          await verifyAll();
        } else
          run = this.event(
            run,
            "candidates_proposed",
            actor,
            `model gave no usable candidate: ${llm.reason}`,
          );
      }
    } else if (allowed().length === 0 && records.length > 0) {
      run = this.event(
        run,
        "policy_checked",
        actor,
        "every candidate violates the patch policy; nothing to verify",
      );
    }
    if (this.d.clock.now().getTime() >= deadline) budgetExhausted = true;

    const chosen =
      records.find((r) => r.candidate.id === preferredId) ??
      records.find((r) => r.verification?.passed && r.policy.allowed) ??
      records.find((r) => r.policy.allowed) ??
      records[0] ??
      null;
    run = {
      ...run,
      candidates: records,
      chosenCandidateId: chosen?.candidate.id ?? null,
      usage: { sandboxRuns: usage.sandboxRuns, candidates: records.length, modelTokens: usage.modelTokens },
    };

    // 5. Gate and act
    return this.finish(
      run,
      cfg,
      {
        triage: t,
        localization: loc,
        chosen,
        baseline,
        humanActivity,
        suspect,
        budgetExhausted: budgetExhausted && !chosen?.verification?.passed,
      },
      actor,
      branchPrefix,
    );
  }

  private async contextFiles(revision: string, loc: Localization, repoFiles: readonly string[]) {
    const set = new Set(repoFiles);
    const files = new Map<string, string>();
    for (const f of loc.frames.slice(0, 8)) {
      if (files.has(f.path)) continue;
      const text = await this.d.repo.readFile(revision, f.path);
      if (text === null) continue;
      files.set(f.path, text);
      for (const dep of relativeImports(f.path, text, set).slice(0, 10)) {
        if (files.has(dep)) continue;
        const t = await this.d.repo.readFile(revision, dep);
        if (t !== null) files.set(dep, t);
      }
    }
    return files;
  }

  /** The agent's new test: it must fail on the deployed revision and pass with the fix. */
  private async proveRegressionTest(
    revision: string,
    test: FileEdit,
    fix: readonly FileEdit[],
    commands: VerifyCommands,
    runIn: (ws: SandboxWorkspace, label: string, command: string) => Promise<CommandResult>,
  ): Promise<{ before: CommandResult; after: CommandResult }> {
    const inWorkspace = async (edits: readonly FileEdit[], label: string) => {
      const ws = await this.d.sandbox.open(revision);
      try {
        await ws.writeFiles(edits);
        return await runIn(ws, label, commands.test);
      } finally {
        await ws.close();
      }
    };
    const before = await inWorkspace([test], "regression-test-before");
    const after = await inWorkspace([...fix, test], "regression-test-after");
    return { before, after };
  }

  private async baseline(
    revision: string,
    samples: readonly ErrorEvent[],
    commands: VerifyCommands,
    runIn: (ws: SandboxWorkspace, label: string, command: string) => Promise<CommandResult>,
  ): Promise<Baseline> {
    const ws = await this.d.sandbox.open(revision);
    try {
      const reproBefore: CommandResult[] = [];
      for (const [i, s] of samples.entries()) {
        const path = await ws.writeInput(`sample-${i}`, { route: s.route, input: s.input, eventId: s.id });
        reproBefore.push(
          await runIn(ws, `repro-before[${i}]`, commands.repro.replaceAll("{input}", quote(path))),
        );
      }
      const failing = reproBefore.filter((r) => r.exitCode === 1).length;
      const harnessErrors = reproBefore.filter((r) => r.exitCode !== 0 && r.exitCode !== 1).length;
      // The suite on the unpatched revision tells "the patch broke it" apart from "it was already red".
      const testsBefore = failing > 0 ? await runIn(ws, "tests-before", commands.test) : null;
      const suite = testsBefore
        ? testsBefore.exitCode === 0
          ? "; test suite green before the patch"
          : `; test suite ALREADY FAILING before the patch (${testsBefore.timedOut ? "timeout" : `exit ${testsBefore.exitCode}`})`
        : "";
      return {
        reproBefore,
        reproduced: failing > 0,
        testsBefore,
        detail:
          failing > 0
            ? `${failing}/${samples.length} production sample(s) fail on the deployed revision (reproduced)${suite}`
            : `0/${samples.length} sample(s) fail in isolation${harnessErrors ? ` (${harnessErrors} harness error(s))` : ""} — the failure depends on state, timing or concurrency the replay does not have`,
      };
    } finally {
      await ws.close();
    }
  }

  private async verify(
    revision: string,
    candidate: PatchCandidate,
    reproducing: readonly ErrorEvent[],
    commands: VerifyCommands,
    runIn: (ws: SandboxWorkspace, label: string, command: string) => Promise<CommandResult>,
    suiteWasRed = false,
  ): Promise<CandidateVerification> {
    const ws = await this.d.sandbox.open(revision);
    try {
      await ws.writeFiles(candidate.edits);
      const build = commands.build ? await runIn(ws, "build", commands.build) : null;
      if (build && build.exitCode !== 0)
        return {
          candidateId: candidate.id,
          applied: true,
          build,
          tests: null,
          reproAfter: [],
          fixed: false,
          noRegression: false,
          passed: false,
          detail: `build failed (${build.exitCode ?? "timeout"})`,
        };
      const reproAfter: CommandResult[] = [];
      for (const [i, s] of reproducing.entries()) {
        const path = await ws.writeInput(`sample-${i}`, { route: s.route, input: s.input, eventId: s.id });
        reproAfter.push(
          await runIn(ws, `repro-after[${i}]`, commands.repro.replaceAll("{input}", quote(path))),
        );
      }
      const fixed = reproAfter.length > 0 && reproAfter.every((r) => r.exitCode === 0);
      if (!fixed)
        return {
          candidateId: candidate.id,
          applied: true,
          build,
          tests: null,
          reproAfter,
          fixed,
          noRegression: false,
          passed: false,
          detail: `reproduction still fails for ${reproAfter.filter((r) => r.exitCode !== 0).length}/${reproAfter.length} sample(s)`,
        };
      const tests = await runIn(ws, "tests", commands.test);
      const noRegression = tests.exitCode === 0;
      return {
        candidateId: candidate.id,
        applied: true,
        build,
        tests,
        reproAfter,
        fixed,
        noRegression,
        passed: fixed && noRegression,
        detail: noRegression
          ? `reproduction passes for ${reproAfter.length}/${reproAfter.length} sample(s); test suite green`
          : suiteWasRed
            ? `reproduction passes but the test suite fails (${tests.timedOut ? "timeout" : `exit ${tests.exitCode}`}); it was already failing before the patch, so no regression-free proof is possible`
            : `reproduction passes but the test suite fails (${tests.timedOut ? "timeout" : `exit ${tests.exitCode}`}) — regression`,
      };
    } finally {
      await ws.close();
    }
  }

  private async finish(
    runIn: AutofixRun,
    cfg: AutofixConfig,
    f: {
      triage: Triage;
      localization: Localization | null;
      chosen?: CandidateRecord | null;
      baseline?: Baseline | null;
      humanActivity?: readonly HumanActivity[];
      suspect?: SuspectChange | null;
      budgetExhausted?: boolean;
    },
    actor: Actor,
    branchPrefix = "autofix/",
  ): Promise<{ run: AutofixRun; replayed: boolean }> {
    let run = runIn;
    const decision: AutofixDecision = checkAutofix({
      config: cfg,
      triage: f.triage,
      localization: f.localization,
      candidate: f.chosen?.candidate ?? null,
      policy: f.chosen?.policy ?? null,
      baseline: f.baseline ?? null,
      verification: f.chosen?.verification ?? null,
      humanActivity: f.humanActivity ?? [],
      suspect: f.suspect ?? null,
      budgetExhausted: f.budgetExhausted ?? false,
      now: this.d.clock.now(),
    });
    run = this.event(
      { ...run, decision },
      "gate_decided",
      actor,
      `${decision.outcome}${decision.code ? ` (${decision.code})` : ""}: ${decision.detail}`,
      decision.trail,
    );

    if (decision.code === "not_a_code_defect") {
      run = this.step(
        run,
        "HANDED_OFF",
        "handed_off",
        actor,
        `${f.triage.defectClass} → ${f.triage.handoff ?? "owner"}: ${f.triage.reason}`,
      );
    } else if (decision.outcome === "refuse") {
      run = this.step(run, "ESCALATED", "escalated", actor, `${decision.code}: ${decision.detail}`);
    } else if (decision.outcome === "observe" || decision.outcome === "suggest") {
      run = this.step(
        run,
        "SUGGESTED",
        "gate_decided",
        actor,
        decision.outcome === "observe"
          ? "L0: recorded for the owner, nothing proposed"
          : "patch attached as a suggestion for the owner",
      );
    } else {
      run = await this.openChange(run, branchPrefix, actor);
      if (decision.outcome === "merge")
        run = await this.mergeAndMonitor(
          run,
          { id: "autofix", role: "agent" },
          "L3 auto-merge: allow-listed strategy, verified in the sandbox",
        );
    }
    await this.d.store.save(run);
    return { run, replayed: false };
  }

  private async openChange(runIn: AutofixRun, branchPrefix: string, actor: Actor): Promise<AutofixRun> {
    let run = runIn;
    const rec = run.candidates.find((c) => c.candidate.id === run.chosenCandidateId);
    if (!rec || !run.revision) throw new AutofixStateError("no chosen candidate to propose");
    const branch = `${branchPrefix}${run.id.toLowerCase()}-${rec.candidate.strategy.replace(/_/g, "-")}`;
    // A proven regression test written by the agent travels with the agent's fix as a NEW file.
    const test = run.agent?.regressionTest;
    const extra: FileEdit[] =
      rec.candidate.strategy === "agent_patch" && test?.proven
        ? [{ path: test.path, before: "", after: test.content }]
        : [];
    const ref = await this.d.changeRequests.open({
      runId: run.id,
      baseRevision: run.revision,
      branch,
      title: `fix(${run.service}): ${rec.candidate.title}`.slice(0, 120),
      body: changeRequestBody(run, rec),
      edits: [...rec.candidate.edits, ...extra],
    });
    run = { ...run, changeRequest: { ...ref, mergedRevision: null, revertRevision: null } };
    return this.step(
      run,
      "AWAITING_APPROVAL",
      "change_request_opened",
      actor,
      `${this.d.changeRequests.name} change request ${ref.id} on ${ref.branch}${ref.url ? ` — ${ref.url}` : ""}`,
    );
  }

  private async mergeAndMonitor(runIn: AutofixRun, actor: Actor, note: string): Promise<AutofixRun> {
    let run = runIn;
    const cr = run.changeRequest!;
    const merged = await this.d.changeRequests.merge(
      { id: cr.id, url: cr.url, branch: cr.branch, headRevision: cr.headRevision },
      note,
    );
    run = { ...run, changeRequest: { ...cr, mergedRevision: merged.revision } };
    run = this.step(run, "MERGED", "merged", actor, `${note} → ${merged.revision.slice(0, 12)}`);
    const now = this.d.clock.now().toISOString();
    run = {
      ...run,
      monitor: { startedAt: now, fixRevision: merged.revision, eventsAfterFix: 0, checkedAt: null },
    };
    return this.step(
      run,
      "MONITORING",
      "monitoring_started",
      actor,
      `watching the signature for the monitor window after ${merged.revision.slice(0, 12)} is deployed`,
    );
  }

  // ---- human checkpoints ------------------------------------------------------------------------
  private authorize(actor: Actor, action: string) {
    const cfg = this.d.settings().domain;
    if (actor.role === "agent" || actor.role === "system")
      throw new AutofixForbiddenError(`${action} needs a human; the ${actor.role} role cannot ${action}`);
    if (!cfg.approverRoles.includes(actor.role))
      throw new AutofixForbiddenError(
        `${action} needs one of ${cfg.approverRoles.join(", ")}; ${actor.role} cannot`,
      );
  }

  async approve(id: string, actor: Actor, note: string): Promise<AutofixRun> {
    let run = await this.get(id);
    this.authorize(actor, "approve");
    if (run.status !== "AWAITING_APPROVAL")
      throw new AutofixStateError(`run ${id} is ${run.status}, not AWAITING_APPROVAL`);
    run = this.event(run, "approved", actor, note || "approved");
    run = await this.mergeAndMonitor(
      run,
      actor,
      `approved by ${actor.id} (${actor.role})${note ? `: ${note}` : ""}`,
    );
    await this.d.store.save(run);
    return run;
  }

  /** A human promotes a suggestion (even an unproven one) to a change request — their call, recorded. */
  async propose(id: string, actor: Actor, note: string): Promise<AutofixRun> {
    let run = await this.get(id);
    this.authorize(actor, "propose");
    if (run.status !== "SUGGESTED") throw new AutofixStateError(`run ${id} is ${run.status}, not SUGGESTED`);
    run = this.event(
      run,
      "approved",
      actor,
      `promoted the suggestion to a change request${note ? `: ${note}` : ""}`,
    );
    run = await this.openChange(run, this.d.settings().branchPrefix, actor);
    await this.d.store.save(run);
    return run;
  }

  async reject(id: string, actor: Actor, reason: string): Promise<AutofixRun> {
    let run = await this.get(id);
    this.authorize(actor, "reject");
    if (run.status !== "AWAITING_APPROVAL")
      throw new AutofixStateError(`run ${id} is ${run.status}, not AWAITING_APPROVAL`);
    run = this.step(run, "REJECTED", "rejected", actor, reason || "rejected");
    await this.d.store.save(run);
    return run;
  }

  /**
   * Post-fix verification: the signature must stay below `max_events_after_fix` for the whole window
   * after the fix is deployed. A regression is compensated (revert), never retried in a loop.
   */
  async monitor(id: string, actor: Actor = AGENT): Promise<AutofixRun> {
    let run = await this.get(id);
    if (run.status !== "MONITORING" || !run.monitor)
      throw new AutofixStateError(`run ${id} is ${run.status}, not MONITORING`);
    const cfg = this.d.settings().domain;
    const now = this.d.clock.now();
    const since = Date.parse(run.monitor.startedAt);
    const after = this.parsed(await this.d.store.events()).filter(
      (p) => p.fingerprint === run.signature.fingerprint && Date.parse(p.event.timestamp) >= since,
    ).length;
    run = { ...run, monitor: { ...run.monitor, eventsAfterFix: after, checkedAt: now.toISOString() } };
    const elapsed = (now.getTime() - since) / 1000;
    if (after > cfg.monitor.maxEventsAfterFix) {
      run = this.step(
        run,
        "REGRESSED",
        "regressed",
        actor,
        `${after} event(s) of the signature after the fix > ${cfg.monitor.maxEventsAfterFix}`,
      );
      const cr = run.changeRequest!;
      const reverted = await this.d.changeRequests.revert(
        { id: cr.id, url: cr.url, branch: cr.branch, headRevision: cr.headRevision },
        `AutoFix run ${run.id}: the signature kept firing after the fix (${after} events). Compensating.`,
      );
      run = { ...run, changeRequest: { ...cr, revertRevision: reverted.revision } };
      run = this.step(
        run,
        "REVERTED",
        "reverted",
        actor,
        `fix reverted → ${reverted.revision.slice(0, 12)}${reverted.url ? ` (${reverted.url})` : ""}; a human owns it now`,
      );
    } else if (elapsed >= cfg.monitor.windowSeconds) {
      run = this.step(
        run,
        "RESOLVED",
        "resolved",
        actor,
        `${after} event(s) in ${Math.round(elapsed)}s after the fix (window ${cfg.monitor.windowSeconds}s) — recovery verified`,
      );
    } else {
      run = this.event(
        run,
        "monitor_checked",
        actor,
        `${after} event(s) so far, ${Math.round(cfg.monitor.windowSeconds - elapsed)}s of the window left`,
      );
    }
    await this.d.store.save(run);
    return run;
  }

  // ---- event sourcing helpers -------------------------------------------------------------------
  private newRun(
    key: string,
    signature: ErrorSignature,
    revision: string,
    at: Date,
    actor: Actor,
    release: string | null,
    resolved: string | null,
  ): AutofixRun {
    const iso = at.toISOString();
    return {
      id: this.d.ids.next("AF"),
      key,
      status: "DETECTED",
      createdAt: iso,
      updatedAt: iso,
      service: signature.service,
      revision,
      signature,
      triage: null,
      localization: null,
      suspect: null,
      baseline: null,
      candidates: [],
      chosenCandidateId: null,
      decision: null,
      humanActivity: [],
      changeRequest: null,
      monitor: null,
      usage: { sandboxRuns: 0, candidates: 0, modelTokens: 0 },
      history: [
        {
          type: "errors_grouped",
          at: iso,
          actor,
          note: `${signature.count} ${signature.errorType} event(s) grouped (${signature.firstSeen} → ${signature.lastSeen}); release ${release ?? "unknown"}${resolved ? "" : ` → analysing ${revision.slice(0, 12)} (release not found in the repository)`}`,
        },
      ],
    };
  }

  private event(
    run: AutofixRun,
    type: AutofixEventType,
    actor: Actor,
    note: string,
    data?: unknown,
  ): AutofixRun {
    const at = this.d.clock.now().toISOString();
    const e: AutofixHistoryEvent =
      data === undefined ? { type, at, actor, note } : { type, at, actor, note, data };
    return { ...run, updatedAt: at, history: [...run.history, e] };
  }

  private step(
    run: AutofixRun,
    to: AutofixStatus,
    type: AutofixEventType,
    actor: Actor,
    note: string,
    opts: { readonly patch?: Partial<AutofixRun>; readonly data?: unknown } = {},
  ): AutofixRun {
    const status = transition(run.status, to);
    return this.event({ ...run, ...opts.patch, status }, type, actor, note, opts.data);
  }
}

function summarize(s: SuspectChange): AutofixRun["suspect"] {
  return {
    revision: s.revision,
    parentRevision: s.parentRevision,
    author: s.author,
    committedAt: s.committedAt,
    message: s.message.slice(0, 500),
    paths: s.files.map((f) => f.path),
  };
}

/** The PR description: everything a reviewer needs, with production text clearly fenced as data. */
export function changeRequestBody(run: AutofixRun, rec: CandidateRecord): string {
  const v = rec.verification;
  const cmd = (r: CommandResult | null) =>
    r
      ? `\`${r.command}\` → ${r.timedOut ? "timeout" : `exit ${r.exitCode}`} (${r.durationMs} ms)`
      : "not run";
  const lines = [
    `## AutoFix run ${run.id}`,
    "",
    `**Signature** \`${run.signature.fingerprint}\` — ${run.signature.count} × \`${run.signature.errorType}\` in \`${run.service}\` between ${run.signature.firstSeen} and ${run.signature.lastSeen}; routes: ${run.signature.routes.join(", ") || "n/a"}.`,
    `**Triage** ${run.triage?.defectClass}: ${run.triage?.reason}`,
    `**Localised** ${run.localization?.reason} (confidence ${run.localization?.confidence})`,
    run.suspect
      ? `**Suspect deploy** \`${run.suspect.revision.slice(0, 12)}\` by ${run.suspect.author} at ${run.suspect.committedAt}`
      : "**Suspect deploy** none (latent defect or new input)",
    "",
    `### Fix — ${rec.candidate.strategy} (${rec.candidate.source}, confidence ${rec.candidate.confidence})`,
    rec.candidate.rationale,
    "",
    "```diff",
    rec.candidate.diff.trimEnd(),
    "```",
    "",
    "### Proof (sandbox at the deployed revision)",
    `- Baseline: ${run.baseline?.detail ?? "not run"}`,
    ...(v
      ? [
          `- After patch: ${v.detail}`,
          ...v.reproAfter.map((r) => `  - ${r.label}: ${cmd(r)}`),
          `- Tests: ${cmd(v.tests)}`,
          ...(v.build ? [`- Build: ${cmd(v.build)}`] : []),
        ]
      : ["- Not verified (see the run's gate trail)."]),
    "",
    ...agentSection(run, rec),
    "### Gate",
    ...(run.decision?.trail ?? []).map(
      (s) =>
        `- ${s.verdict === "pass" ? "✅" : s.verdict === "note" ? "ℹ️" : "⛔"} **${s.link}** — ${s.detail}`,
    ),
  ];
  if (run.triage?.injection.flagged)
    lines.push(
      "",
      "> ⚠️ Production text in these errors contained suspected instructions to an AI agent. They were recorded as evidence and **not followed**. A human approval is required.",
    );
  lines.push("", "_Opened by CHA-BAGAN OPS AI AutoFix. Production messages and inputs are untrusted data._");
  return lines.join("\n");
}

/** PR section for agent-written fixes: root cause, how the agent got there, review and regression test. */
function agentSection(run: AutofixRun, rec: CandidateRecord): string[] {
  const a = run.agent;
  if (!a || rec.candidate.strategy !== "agent_patch") return [];
  return [
    "### Remediation agent",
    `- Model: \`${a.model}\`${a.reviewerModel ? `, reviewer \`${a.reviewerModel}\`` : ""}; ${a.steps.length} step(s), ${a.attempts} fix attempt(s), ${a.tokens} tokens`,
    `- Root cause: ${a.rootCause ?? "n/a"}`,
    `- Review: ${a.review ? `**${a.review.verdict}** — ${a.review.summary}${a.review.concerns.length ? ` (concerns: ${a.review.concerns.join("; ")})` : ""}` : "not run"}`,
    `- Regression test: ${a.regressionTest ? `${a.regressionTest.proven ? "✅" : "⛔"} ${a.regressionTest.detail}` : "not written"}`,
    "",
  ];
}
