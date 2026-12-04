/**
 * CP5 use cases (R8, R9, R10, R14): analyse an advanced case, run its cited evidence queries, record operator
 * feedback, measure calibration, write the post-incident review, and evaluate / export SLOs over the 72 h
 * counter history. Everything is recomputed from stored data with the CURRENT config, so changing an
 * objective, a burn tier or the budgeting method re-evaluates the same counters with no re-ingest.
 */
import {
  analyzeCase,
  buildSlis,
  calibrate,
  evalSettings,
  evaluateSli,
  preferencesFrom,
  renderPir,
  toOpenSlo,
  toPrometheusRules,
  type Actor,
  type AdvancedAnalysis,
  type AdvancedCase,
  type BudgetingMethod,
  type Feedback,
  type FeedbackVerdict,
  type PlatformConfig,
  type SloEvaluation,
} from "../core/index.js";
import type { Clock } from "../ports/clock.js";
import type { Reasoning } from "../ports/reasoning.js";
import type {
  AdvancedCaseSource,
  EvidenceLanguage,
  EvidenceQueryAnswer,
  EvidenceQueryRunner,
} from "../ports/telemetry.js";
import type { FeedbackStore } from "./repositories.js";

export class CaseNotFoundError extends Error {
  constructor(readonly caseId: string) {
    super(`no advanced case "${caseId}"`);
  }
}
export class CandidateNotFoundError extends Error {
  constructor(
    readonly caseId: string,
    readonly changeId: string,
  ) {
    super(`case ${caseId} has no candidate change "${changeId}"`);
  }
}
export class FeedbackNotApplicableError extends Error {
  constructor(
    readonly verdict: string,
    readonly outcome: string,
  ) {
    super(`verdict "${verdict}" does not apply to an analysis whose outcome is "${outcome}"`);
  }
}
/** Feedback is a human judgement: the agent role may not record it. */
export class FeedbackForbiddenError extends Error {}

export interface AnalysisView extends AdvancedAnalysis {
  /** Corrections from OTHER cases that this analysis was allowed to reuse. */
  readonly preferencesAvailable: number;
  readonly feedback: readonly Feedback[];
}

export interface ObserveView {
  readonly at: string;
  readonly method: BudgetingMethod;
  readonly aggregate: readonly SloEvaluation[];
  readonly merchants: readonly SloEvaluation[];
  readonly leading: {
    readonly latencyFirstFire: string | null;
    readonly firstErrorBurn: string | null;
    readonly leadMinutes: number | null;
    readonly reading: string;
  };
  readonly merchantReading: string;
  readonly timeline: readonly {
    readonly at: string;
    readonly availability: number | null;
    readonly latency: number | null;
  }[];
}

const ABSTENTIONS = new Set(["needs_review", "insufficient_evidence"]);

export class AdvancedService {
  private seq = 0;

  constructor(
    private readonly cases: AdvancedCaseSource,
    private readonly queries: EvidenceQueryRunner,
    private readonly feedback: FeedbackStore,
    private readonly config: () => PlatformConfig,
    private readonly clock: Clock,
    /** Optional: writes the PIR narrative from computed facts (LLM behind its breaker, or rules). */
    private readonly reasoning?: Reasoning,
  ) {}

  list() {
    return this.cases.list();
  }

  private async kase(id: string): Promise<AdvancedCase> {
    const k = await this.cases.load(id);
    if (!k) throw new CaseNotFoundError(id);
    return k;
  }

  async analysis(id: string): Promise<AnalysisView> {
    const kase = await this.kase(id);
    const all = await this.feedback.list();
    // A case never learns from its own correction: its original decision stays visible and judgeable.
    const preferences = preferencesFrom(all.filter((f) => f.caseId !== id));
    return {
      ...analyzeCase(kase, this.config(), preferences),
      preferencesAvailable: preferences.length,
      feedback: all.filter((f) => f.caseId === id),
    };
  }

  async query(id: string, language: EvidenceLanguage, text: string): Promise<EvidenceQueryAnswer> {
    return this.queries.run(await this.kase(id), language, text);
  }

  async recordFeedback(
    id: string,
    input: { verdict: FeedbackVerdict; changeId?: string; note: string },
    actor: Actor,
  ): Promise<Feedback> {
    if (actor.role === "agent" || actor.role === "system")
      throw new FeedbackForbiddenError("feedback on an analysis is recorded by a named human");
    const a = await this.analysis(id);
    const outcome = a.attribution.outcome;
    const abstained = ABSTENTIONS.has(outcome);
    if ((input.verdict === "abstention_right" || input.verdict === "abstention_wrong") && !abstained)
      throw new FeedbackNotApplicableError(input.verdict, outcome);
    if (input.verdict === "confirmed" && abstained)
      throw new FeedbackNotApplicableError(input.verdict, outcome);

    let chosen: Feedback["chosen"] = null;
    let rejected: Feedback["rejected"] = [];
    if (input.changeId) {
      const pick = a.attribution.candidates.find(
        (c) => c.change.id === input.changeId || c.events.some((e) => e.id === input.changeId),
      );
      if (!pick) throw new CandidateNotFoundError(id, input.changeId);
      const sig = (c: typeof pick) => ({
        source: c.change.source,
        objectKind: c.change.objectKind,
        family: c.family,
      });
      chosen = sig(pick);
      rejected = a.attribution.candidates.filter((c) => c !== pick && c.verdict === "fits").map(sig);
    }
    const f: Feedback = {
      id: `FB-${this.clock.now().getTime().toString(36)}-${++this.seq}`,
      caseId: id,
      verdict: input.verdict,
      outcome,
      dominantClass: a.classification.byClass[0]?.classId ?? null,
      chosen,
      rejected,
      note: input.note,
      actor: actor.id,
      at: this.clock.now().toISOString(),
    };
    await this.feedback.add(f);
    return f;
  }

  /** Re-runs every executed evidence query of every case: a path is valid when it returns a cited record. */
  async calibration() {
    let valid = 0;
    let total = 0;
    const broken: string[] = [];
    for (const entry of await this.cases.list()) {
      const kase = await this.kase(entry.id);
      const a = analyzeCase(kase, this.config());
      const byId = new Map(a.correlation.queries.map((q) => [q.id, q]));
      for (const e of a.correlation.evidence) {
        const q = e.queryId ? byId.get(e.queryId) : undefined;
        if (!q || !q.executed) continue;
        total++;
        try {
          const r = this.queries.run(kase, q.language, q.text);
          if (e.refIds.some((ref) => r.ids.includes(ref))) valid++;
          else broken.push(`${entry.id} ${q.language}: ${q.text}`);
        } catch {
          broken.push(`${entry.id} ${q.language}: ${q.text} (did not parse)`);
        }
      }
    }
    return { ...calibrate(await this.feedback.list(), { valid, total }), brokenPaths: broken.slice(0, 20) };
  }

  async pir(id: string): Promise<string> {
    const a = await this.analysis(id);
    const pir = renderPir(a, a.feedback, this.clock.now().toISOString());
    return this.reasoning ? `${pir.trimEnd()}\n\n${await this.narrative(this.reasoning, a)}\n` : pir;
  }

  /**
   * The narrative is written by the Reasoning port from facts the core already computed — never from raw
   * logs, commit messages or PR text — so the model sees no untrusted telemetry and adds no facts. It is
   * labelled with the adapter that answered; the sections above stay authoritative.
   */
  private async narrative(reasoning: Reasoning, a: AnalysisView): Promise<string> {
    const at = a.attribution;
    const top = at.candidates.find((c) => c.rank === 1) ?? null;
    const facts: Record<string, unknown> = {
      outcome: at.outcome,
      wording: at.wording,
      statement: at.statement,
      top_candidate: top
        ? `${top.change.source} ${top.change.objectKind}/${top.change.objectName} ${top.change.field ?? "?"}`
        : null,
      ruled_out: at.candidates.filter((c) => c.verdict !== "fits").length,
      discriminator: at.discriminator,
      failing_responses: a.classification.total,
      dependency: at.dependency ? JSON.stringify(at.dependency) : null,
      missing_evidence: at.missing.length ? at.missing.join("; ") : null,
      operator_corrections: a.feedback.length,
    };
    const status = await reasoning.status();
    const head = `## Narrative (reasoning adapter: ${status.adapter}${status.available ? "" : " — unavailable, rules answered"})`;
    const note =
      "_Written from the computed facts above only; it adds no facts. If it disagrees with a section above, that section is correct._";
    try {
      const n = await reasoning.narrate(facts);
      const unknowns = n.unknowns.length ? `\n\n**Unknowns:** ${n.unknowns.join(", ")}` : "";
      return `${head}\n${note}\n\n${n.narrative}${unknowns}`;
    } catch (err) {
      return `${head}\n_Narrative unavailable: ${(err as Error).message}. The review above is complete without it._`;
    }
  }

  async observe(method?: BudgetingMethod): Promise<ObserveView> {
    const config = this.config();
    const counters = await this.cases.counters72h();
    const settings = evalSettings(config, method);
    const aggregate = buildSlis(counters, config, null).inputs.map((i) => evaluateSli(i, settings));
    const merchants = buildSlis(counters, config, config.observe.merchantLabel).inputs.map((i) =>
      evaluateSli(i, settings),
    );
    const latency = aggregate.find((e) => e.kind === "latency");
    const avail = aggregate.find((e) => e.kind === "availability");
    const lt = latency?.firstFire ?? null;
    const at = avail?.firstFire ?? null;
    const lead = lt && at ? Math.round((Date.parse(at) - Date.parse(lt)) / 60_000) : null;
    const firing = merchants.filter((m) => m.firing);
    const guarded = merchants.filter((m) => m.tiers.some((t) => t.verdict === "guarded"));

    // Hourly good ratio of the aggregate SLIs, for the timeline chart.
    const { inputs } = buildSlis(counters, config, null);
    const bucket = 60 * 60;
    const timeline: { at: string; availability: number | null; latency: number | null }[] = [];
    const ref = inputs[0];
    if (ref) {
      const per = Math.max(1, Math.round(bucket / ref.stepSeconds));
      for (let i = 0; i < ref.total.length; i += per) {
        const ratio = (kind: string) => {
          const s = inputs.find((x) => x.kind === kind);
          if (!s) return null;
          let g = 0;
          let t = 0;
          let seen = false;
          for (let j = i; j < Math.min(i + per, s.total.length); j++) {
            const tv = s.total[j];
            const gv = s.good[j];
            if (tv === null || tv === undefined || gv === null || gv === undefined) continue;
            seen = true;
            t += tv;
            g += gv;
          }
          return seen && t > 0 ? g / t : null;
        };
        timeline.push({
          at: new Date(Date.parse(ref.start) + i * ref.stepSeconds * 1000).toISOString(),
          availability: ratio("availability"),
          latency: ratio("latency"),
        });
      }
    }

    return {
      at: avail?.at ?? latency?.at ?? this.clock.now().toISOString(),
      method: settings.method,
      aggregate,
      merchants,
      leading: {
        latencyFirstFire: lt,
        firstErrorBurn: at,
        leadMinutes: lead,
        reading:
          lt && at && lead !== null && lead > 0
            ? `queueing showed on the latency SLI ${lead} min before the availability SLI burned: latency is the leading indicator`
            : "no latency lead observed in this history",
      },
      merchantReading:
        firing.length > 0
          ? `${firing.map((m) => m.subject).join(", ")} ${firing.length === 1 ? "is" : "are"} burning (${firing
              .map((m) => {
                const t = m.tiers[0]!;
                return `${Math.round(t.occurrences.shortBurn * (1 - m.objective) * 100)}% failing in the last ${t.shortWindowSeconds / 60} min, ${t.occurrences.shortBurn.toFixed(0)}x burn`;
              })
              .join(", ")}) while the aggregate is ${avail?.firing ? "also burning" : "healthy"}` +
            (guarded.length
              ? `; ${guarded.map((g) => g.subject).join(", ")} held by the low-traffic guard`
              : "")
          : "no merchant SLO is burning",
      timeline,
    };
  }

  async export(format: "openslo" | "prometheus", method?: BudgetingMethod): Promise<string> {
    const config = this.config();
    const counters = await this.cases.counters72h();
    const defs = [
      ...buildSlis(counters, config, null).definitions,
      ...buildSlis(counters, config, config.observe.merchantLabel).definitions,
    ];
    const s = evalSettings(config, method);
    const settings = {
      tiers: s.tiers,
      method: s.method,
      windowDays: s.windowDays,
      lowTrafficMinEvents: s.lowTrafficMinEvents,
      noDataAfterSeconds: s.noDataAfterSeconds,
    };
    return format === "openslo" ? toOpenSlo(defs, settings) : toPrometheusRules(defs, settings);
  }
}
