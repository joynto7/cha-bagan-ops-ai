/**
 * Rank change candidates by MECHANISM, never by recency (R10). Change events come from four sources
 * (Git, GitOps, K8s audit, feature flags); each is tested against the classified failures:
 *   family fit   the changed object/field can produce the observed response class (flags × reporter)
 *   on path      the change configures the destination that produced those failures
 *   timing       it took effect before the onset (a later change cannot be the cause)
 *   binding      a lowered limit is shown to bind: demand first reaches the new limit at the onset,
 *                which explains a cut made hours earlier that only hurts at peak (scenario J)
 * Candidates are ordered by the share of failures they explain. A tie stays a tie (needs review) unless an
 * operator correction for the same failure class names one of the tied kinds (R14 reuse). The most recent
 * change is explicitly ruled out when its mechanism does not fit. Gaps in the evidence (sampled-out
 * traces, rewritten Git history, scrape gaps over the change) lead to a calibrated abstention.
 */
import type { AdvancedCase, ChangeEvent, ChangeSource } from "../model/advanced.js";
import type { ChangeFamilyConfig, PlatformConfig } from "../model/config.js";
import type { Classification, ClassifiedGroup } from "./classify.js";

export type ChangeActorKind = "human" | "bot" | "service_account";
export interface ChangeActor {
  readonly name: string;
  readonly kind: ChangeActorKind;
}

export interface ChangeActors {
  readonly author: ChangeActor | null;
  readonly committer: ChangeActor | null;
  readonly coAuthors: readonly ChangeActor[];
  readonly merger: ChangeActor | null;
  readonly appliedBy: ChangeActor | null;
  /** The human accountable for the change (approver when the author is automation). */
  readonly responsible: ChangeActor | null;
  readonly ambiguity: string | null;
}

export interface ChangeSignature {
  readonly source: ChangeSource;
  readonly objectKind: string;
  readonly family: string | null;
}

/** An operator correction turned into a reusable preference (R14). */
export interface LearnedPreference {
  readonly id: string;
  readonly caseId: string;
  readonly dominantClass: string;
  readonly prefer: ChangeSignature;
  readonly over: readonly ChangeSignature[];
  readonly note: string;
  readonly actor: string;
  readonly at: string;
}

export interface Binding {
  readonly limit: number;
  readonly previous: number;
  readonly bindsAt: string | null;
  readonly demandAtOnset: number | null;
  readonly detail: string;
  readonly holds: boolean | null; // null = cannot tell (no demand data)
}

export type CandidateVerdict = "fits" | "ruled_out" | "unverifiable";

export interface Candidate {
  readonly change: ChangeEvent;
  readonly family: string | null;
  readonly layer: "mesh" | "application" | null;
  readonly explains: readonly { readonly classId: string; readonly count: number }[];
  readonly share: number;
  readonly leadMinutes: number | null;
  readonly binding: Binding | null;
  readonly verdict: CandidateVerdict;
  readonly reasons: readonly string[];
  readonly actors: ChangeActors;
  readonly emergency: { readonly changeRecord: string; readonly linked: readonly string[] } | null;
  readonly learned: readonly { readonly preferenceId: string; readonly note: string }[];
  readonly rank: number | null;
  /** Every raw event folded into this logical change (Git commit, GitOps sync, audit entry, backport). */
  readonly events: readonly { readonly id: string; readonly source: ChangeSource; readonly at: string }[];
}

export interface DependencyFinding {
  readonly service: string;
  readonly dependency: string;
  readonly detail: string;
  readonly evidence: readonly string[];
}

export type RankOutcome =
  "attributed" | "needs_review" | "dependency" | "insufficient_evidence" | "no_failures";

export interface RankedAttribution {
  readonly outcome: RankOutcome;
  readonly wording: "caused by" | "correlated with" | null;
  readonly statement: string;
  readonly candidates: readonly Candidate[];
  readonly discriminator: string | null;
  readonly sourcesSearched: readonly {
    readonly source: ChangeSource;
    readonly events: number;
    readonly fitting: number;
    readonly window: string;
  }[];
  readonly dependency: DependencyFinding | null;
  readonly missing: readonly string[];
  readonly exonerated: readonly string[];
}

const SOURCES: readonly ChangeSource[] = ["git", "gitops", "k8s-audit", "feature-flag"];
const ms = (iso: string) => Date.parse(iso);
const minutes = (a: number, b: number) => Math.round((a - b) / 60_000);

export function actorOf(name: string | null, config: PlatformConfig): ChangeActor | null {
  if (!name) return null;
  if (new RegExp(config.changes.serviceAccountPattern).test(name)) return { name, kind: "service_account" };
  if (new RegExp(config.safety.botAuthorPattern, "i").test(name)) return { name, kind: "bot" };
  return { name, kind: "human" };
}

export function actorsOf(c: ChangeEvent, config: PlatformConfig): ChangeActors {
  const author = actorOf(c.author, config);
  const committer = actorOf(c.committer, config);
  const merger = actorOf(c.merger, config);
  const appliedBy = actorOf(c.appliedBy, config);
  const coAuthors = c.coAuthors.map((n) => actorOf(n, config)).filter((a): a is ChangeActor => a !== null);
  const humans = [author, ...coAuthors].filter((a): a is ChangeActor => a?.kind === "human");
  let ambiguity: string | null = null;
  if (humans.length > 1)
    ambiguity = `authorship shared by ${humans.map((h) => h.name).join(", ")}: no single author is named`;
  else if (author && committer && committer.kind === "human" && author.name !== committer.name)
    ambiguity = `authored by ${author.name} but committed by ${committer.name}`;
  const responsible =
    c.source === "k8s-audit" || c.source === "feature-flag"
      ? appliedBy?.kind === "human"
        ? appliedBy
        : (merger ?? null)
      : author?.kind === "human" && !ambiguity
        ? author
        : merger?.kind === "human"
          ? merger
          : (humans[0] ?? null);
  return { author, committer, coAuthors, merger, appliedBy, responsible, ambiguity };
}

function familyOf(c: ChangeEvent, config: PlatformConfig): ChangeFamilyConfig | null {
  const kind = config.changes.families.filter((f) => f.objectKinds.includes(c.objectKind));
  if (c.field === null) return kind.length === 1 ? kind[0]! : null;
  return kind.find((f) => f.fields.some((x) => c.field!.includes(x))) ?? null;
}

function bindingOf(
  c: ChangeEvent,
  family: ChangeFamilyConfig,
  onset: number,
  kase: AdvancedCase,
  config: PlatformConfig,
): Binding | null {
  const to = Number(c.to);
  const from = Number(c.from);
  if (!family.demandMetric || !Number.isFinite(to) || !Number.isFinite(from) || to >= from) return null;
  const points = kase.signals
    .filter((s) => s.name === family.demandMetric && Object.values(s.labels).includes(c.service))
    .flatMap((s) => s.points)
    .filter((p) => ms(p.at) >= ms(c.effectiveAt))
    .sort((a, b) => ms(a.at) - ms(b.at));
  const known = points.filter((p) => p.value !== null);
  if (known.length === 0)
    return {
      limit: to,
      previous: from,
      bindsAt: null,
      demandAtOnset: null,
      holds: null,
      detail: `${family.demandMetric} has no data after the change: cannot tell when the lowered limit binds`,
    };
  const hit = known.find((p) => (p.value ?? 0) >= to);
  const atOnset = [...known].reverse().find((p) => ms(p.at) <= onset) ?? known[0]!;
  const tol = config.changes.bindingToleranceSeconds * 1000;
  if (!hit)
    return {
      limit: to,
      previous: from,
      bindsAt: null,
      demandAtOnset: atOnset.value,
      holds: false,
      detail: `${family.demandMetric} never reached the new limit ${to} (peak ${Math.max(...known.map((p) => p.value ?? 0))})`,
    };
  const holds = Math.abs(ms(hit.at) - onset) <= tol;
  const lead = minutes(ms(hit.at), ms(c.effectiveAt));
  return {
    limit: to,
    previous: from,
    bindsAt: hit.at,
    demandAtOnset: atOnset.value,
    holds,
    detail: holds
      ? `limit cut ${from} → ${to}; ${family.demandMetric} first reached ${to} at ${hit.at}, ${lead} min after the change and at the onset — the cut binds only at this demand`
      : `limit cut ${from} → ${to}; demand first reached it at ${hit.at}, not at the onset`,
  };
}

function signatureOf(c: Candidate): ChangeSignature {
  return { source: c.change.source, objectKind: c.change.objectKind, family: c.family };
}
const sameSig = (a: ChangeSignature, b: ChangeSignature) =>
  a.source === b.source && a.objectKind === b.objectKind && a.family === b.family;

const describe = (c: ChangeEvent) =>
  `${c.objectKind}/${c.objectName}${c.field ? ` ${c.field} ${c.from ?? "?"} → ${c.to ?? "?"}` : " (content unreadable)"}` +
  ` [${c.source}${c.sha ? ` ${c.sha.slice(0, 8)}` : ""}, effective ${c.effectiveAt}]`;

export function rankChanges(
  kase: AdvancedCase,
  cls: Classification,
  config: PlatformConfig,
  preferences: readonly LearnedPreference[] = [],
): RankedAttribution {
  const missing: string[] = [...cls.gaps];
  const window = `${kase.window.start} – ${kase.window.end}`;
  const onset = cls.onset ? ms(cls.onset) : ms(kase.window.end);
  const tol = config.changes.onsetToleranceSeconds * 1000;
  const dominant = cls.byClass[0]?.classId ?? null;
  const emergencyRe = new RegExp(config.safety.emergencyPattern);

  // Evidence gaps that bear on any attribution.
  const gitShas = new Set(kase.changes.filter((c) => c.source === "git" && c.sha).map((c) => c.sha!));
  const rewritten = kase.changes.filter((c) => c.source === "gitops" && c.sha && !gitShas.has(c.sha));
  for (const c of rewritten)
    missing.push(
      `GitOps synced ${c.sha!.slice(0, 8)} to ${c.objectKind}/${c.objectName}, but that commit is not in the Git history (rewritten or force-pushed): its diff and author cannot be read`,
    );
  const sampleTraces = new Set(
    cls.groups.flatMap((g) =>
      kase.responses.filter((r) => g.rowIds.includes(r.id)).flatMap((r) => r.traceIds),
    ),
  );
  const spanTraces = new Set(kase.spans.map((s) => s.traceId));
  const tracedFailures = [...sampleTraces].filter((t) => spanTraces.has(t)).length;
  if (sampleTraces.size > 0 && tracedFailures === 0)
    missing.push(
      `traces sampled out: none of ${sampleTraces.size} failing trace IDs has a span, so the request path cannot be confirmed`,
    );

  const logical = logicalChanges(kase.changes);
  const eventsOf = new Map(logical.map((l) => [l.change.id, l.events]));
  const candidates: Candidate[] = logical.map(({ change: c }) => {
    const family = familyOf(c, config);
    const reasons: string[] = [];
    const eff = ms(c.effectiveAt);
    const leadMinutes = minutes(onset, eff);
    const actors = actorsOf(c, config);
    const recordMatch = emergencyRe.exec(c.message)?.groups?.["change_record"] ?? null;
    const changeRecord = c.changeRecord ?? recordMatch;
    const emergency = changeRecord
      ? {
          changeRecord,
          linked: kase.changes
            .filter(
              (o) =>
                o.id !== c.id &&
                (o.changeRecord === changeRecord ||
                  emergencyRe.exec(o.message)?.groups?.["change_record"] === changeRecord),
            )
            .map((o) => o.id),
        }
      : null;
    const base = {
      change: c,
      family: family?.id ?? null,
      layer: family?.layer ?? null,
      leadMinutes,
      actors,
      events: eventsOf.get(c.id) ?? [],
    };
    const scrapeGap = kase.signals.length > 0 && signalsMissingAround(kase, eff);

    if (c.field === null) {
      reasons.push("the changed field cannot be read, so its mechanism cannot be tested");
      if (scrapeGap) reasons.push("and every metric series has a scrape gap around the change");
      return {
        ...base,
        explains: [],
        share: 0,
        binding: null,
        verdict: "unverifiable",
        reasons,
        emergency,
        learned: [],
        rank: null,
      };
    }
    if (scrapeGap)
      missing.push(`scrape gap over ${describe(c)}: no metric sample within 5 min of it taking effect`);
    if (eff > onset + tol) {
      reasons.push(`took effect ${-leadMinutes} min after the failures began`);
      return {
        ...base,
        explains: [],
        share: 0,
        binding: null,
        verdict: "ruled_out",
        reasons,
        emergency,
        learned: [],
        rank: null,
      };
    }
    if (!family) {
      reasons.push(`no configured change family covers ${c.objectKind} ${c.field}`);
      return {
        ...base,
        explains: [],
        share: 0,
        binding: null,
        verdict: "ruled_out",
        reasons,
        emergency,
        learned: [],
        rank: null,
      };
    }
    const fitting = cls.groups.filter((g) => g.families.includes(family.id) && g.destination === c.service);
    if (fitting.length === 0) {
      const wouldProduce = config.responseClasses.filter((k) => k.family === family.id);
      const sameFamilyElsewhere = cls.groups.some((g) => g.families.includes(family.id));
      reasons.push(
        sameFamilyElsewhere
          ? `right mechanism but configures ${c.service}, not the destination that failed`
          : `a ${family.id} change produces ${wouldProduce.map((k) => `${k.id} (${k.flags.join("/")}, seen at ${k.seenAt})`).join(" or ")}; ` +
              `observed instead: ${cls.byClass.map((b) => `${b.classId} ×${b.count}`).join(", ") || "none"}`,
      );
      return {
        ...base,
        explains: [],
        share: 0,
        binding: null,
        verdict: "ruled_out",
        reasons,
        emergency,
        learned: [],
        rank: null,
      };
    }
    const explains = fitting.map((g) => ({ classId: g.classId, count: g.count }));
    const share = cls.total > 0 ? fitting.reduce((n, g) => n + g.count, 0) / cls.total : 0;
    const binding = bindingOf(c, family, onset, kase, config);
    if (binding?.holds === false) {
      reasons.push(binding.detail);
      return {
        ...base,
        explains,
        share,
        binding,
        verdict: "ruled_out",
        reasons,
        emergency,
        learned: [],
        rank: null,
      };
    }
    reasons.push(
      `explains ${fitting.reduce((n, g) => n + g.count, 0)} of ${cls.total} failures (${fitting.map((g) => `${g.classId} at ${g.reporters.join("+")}`).join(", ")})`,
    );
    if (binding) reasons.push(binding.detail);
    return {
      ...base,
      explains,
      share,
      binding,
      verdict: "fits",
      reasons,
      emergency,
      learned: [],
      rank: null,
    };
  });

  // #50: two revisions of the same object and field — the later one is the operative value and a rival.
  const fits = candidates.filter((c) => c.verdict === "fits");
  const rivalsSameField: string[] = [];
  for (const a of fits)
    for (const b of fits)
      if (
        a !== b &&
        a.change.objectName === b.change.objectName &&
        a.change.field === b.change.field &&
        a.change.to !== b.change.to &&
        ms(a.change.effectiveAt) < ms(b.change.effectiveAt)
      )
        rivalsSameField.push(`${describe(a.change)} was revised again by ${describe(b.change)}`);

  // Order: share explained (mechanism), then learned preference; never effective time.
  const learnedFor = (c: Candidate) =>
    preferences.filter((p) => p.dominantClass === dominant && sameSig(p.prefer, signatureOf(c)));
  const ordered = [...fits].sort((a, b) => b.share - a.share || learnedFor(b).length - learnedFor(a).length);
  const top = ordered[0] ?? null;
  const tied = top
    ? ordered.filter(
        (c) =>
          c !== top &&
          Math.abs(c.share - top.share) < 1e-9 &&
          `${c.change.objectKind}/${c.change.objectName}` !==
            `${top.change.objectKind}/${top.change.objectName}`,
      )
    : [];
  // A tie is broken only by a correction that preferred the top's kind over every tied kind.
  const breaking = top
    ? learnedFor(top).filter((p) => tied.every((t) => p.over.some((o) => sameSig(o, signatureOf(t)))))
    : [];
  const tieBroken = tied.length > 0 && breaking.length > 0;

  const ranked: Candidate[] = ordered.map((c, i) => ({
    ...c,
    rank: i + 1,
    learned:
      c === top && tieBroken
        ? breaking.map((p) => ({
            preferenceId: p.id,
            note: `tie broken by correction ${p.id} (case ${p.caseId}, ${p.actor}): ${p.note}`,
          }))
        : [],
  }));
  const others = candidates.filter((c) => c.verdict !== "fits");
  // Recency is never a reason; the most recent change before the onset is named and ruled out explicitly.
  const before = candidates
    .filter((c) => (c.leadMinutes ?? -1) >= 0)
    .sort((a, b) => a.leadMinutes! - b.leadMinutes!);
  const mostRecent = before[0];
  const annotated = others.map((c) =>
    c === mostRecent && c.verdict === "ruled_out"
      ? {
          ...c,
          reasons: [
            ...c.reasons,
            `the most recent change (${c.leadMinutes} min before onset) — ruled out by mechanism, recency is not evidence`,
          ],
        }
      : c,
  );
  const all = [...ranked, ...annotated];
  const recentRuledOut = mostRecent?.verdict === "ruled_out" ? mostRecent : null;

  const sourcesSearched = SOURCES.map((source) => ({
    source,
    events: kase.changes.filter((c) => c.source === source).length,
    fitting: ranked.flatMap((c) => c.events).filter((e) => e.source === source).length,
    window,
  }));
  const exonerated = exonerate(cls, all, config);
  const discriminator = discriminate(cls, ranked[0] ?? null, [...ranked.slice(1), ...annotated], config);

  if (cls.total === 0)
    return finish(
      "no_failures",
      null,
      "No 5xx or 429 responses in the window: nothing to attribute to a change.",
    );

  if (!top) {
    const dep = dependencyOf(kase, cls, config);
    if (dep && missing.length === 0)
      return finish(
        "dependency",
        "caused by",
        `Upstream dependency: ${dep.detail}. No change in ${SOURCES.join(", ")} fits the mechanism${exonerated.length ? `; ${exonerated.join("; ")}` : ""}.`,
        dep,
      );
    const unverifiable = candidates.filter((c) => c.verdict === "unverifiable");
    if (unverifiable.length > 0 || missing.length > 0) {
      for (const u of unverifiable) missing.push(`${describe(u.change)}: ${u.reasons.join(" ")}`);
      return finish(
        "insufficient_evidence",
        null,
        `Insufficient evidence to attribute ${cls.total} failures (${cls.byClass.map((b) => b.classId).join(", ")}). Missing: ${missing.join("; ")}.`,
        dep,
      );
    }
    missing.push("no change in any source fits the observed mechanism");
    return finish("needs_review", null, `No change explains the failures; human review requested.`, dep);
  }

  if (tied.length > 0 && !tieBroken)
    missing.push(
      `${tied.length + 1} candidates explain the same failures: ${[top, ...tied].map((c) => describe(c.change)).join(" and ")}`,
    );
  missing.push(...rivalsSameField);
  if (top.share < config.changes.minShare)
    missing.push(`the top candidate explains only ${Math.round(top.share * 100)}% of failures`);
  if (top.binding?.holds === null) missing.push(top.binding.detail);
  if (top.actors.ambiguity) missing.push(top.actors.ambiguity);
  const inferredOnly = top.explains.every((e) => cls.groups.find((g) => g.classId === e.classId)?.inferred);
  const blocking = missing.filter(
    (m) => !m.startsWith("HTTP/2") && !(top.actors.ambiguity && m === top.actors.ambiguity),
  );
  const confident = blocking.length === 0 && !inferredOnly;
  const who = top.actors.responsible
    ? `; responsible: ${top.actors.responsible.name}${top.actors.ambiguity ? ` (${top.actors.ambiguity})` : ""}`
    : "";
  const emergency = top.emergency
    ? `; emergency change tied to change record ${top.emergency.changeRecord}${top.emergency.linked.length ? ` (also ${top.emergency.linked.length} linked event(s))` : ""}`
    : "";
  const wording = confident ? "caused by" : "correlated with";
  return finish(
    confident ? "attributed" : "needs_review",
    wording,
    `${cls.byClass[0]?.classId ?? "failures"} ${wording} ${describe(top.change)}${who}${emergency}.` +
      (top.binding?.holds ? ` ${top.binding.detail}.` : "") +
      (tieBroken
        ? ` Tie with ${tied.map((t) => describe(t.change)).join(", ")} broken by operator correction ${breaking.map((b) => `${b.id} (case ${b.caseId})`).join(", ")} — mechanism alone could not separate them.`
        : "") +
      (ranked.length > 1 ? ` Ranked ${ranked.length} candidates by mechanism.` : "") +
      (recentRuledOut
        ? ` Most recent change ruled out: ${describe(recentRuledOut.change)} — ${recentRuledOut.reasons[0]}.`
        : "") +
      (discriminator ? ` Discriminator: ${discriminator}` : "") +
      (confident
        ? ""
        : ` Review requested: ${blocking.join("; ") || "classes inferred without response flags"}.`),
  );

  function finish(
    outcome: RankOutcome,
    w: RankedAttribution["wording"],
    statement: string,
    dependency: DependencyFinding | null = null,
  ): RankedAttribution {
    return {
      outcome,
      wording: w,
      statement,
      candidates: all,
      discriminator,
      sourcesSearched,
      dependency,
      missing: [...new Set(missing)],
      exonerated,
    };
  }
}

function signalsMissingAround(kase: AdvancedCase, at: number): boolean {
  const near = kase.signals.flatMap((s) => s.points).filter((p) => Math.abs(ms(p.at) - at) <= 5 * 60_000);
  return near.length > 0 && near.every((p) => p.value === null);
}

function discriminate(
  cls: Classification,
  top: Candidate | null,
  others: readonly Candidate[],
  config: PlatformConfig,
): string | null {
  if (!top) return null;
  const rival = others.find((o) => o.family && o.family !== top.family);
  if (!rival) return null;
  const topGroups = cls.groups.filter((g) => g.families.includes(top.family!));
  const rivalClasses = config.responseClasses.filter((k) => k.family === rival.family);
  const rivalCount = cls.groups
    .filter((g) => g.families.includes(rival.family!))
    .reduce((n, g) => n + g.count, 0);
  const topCount = topGroups.reduce((n, g) => n + g.count, 0);
  const shape = (g: ClassifiedGroup) =>
    `${g.flags === "-" ? "no flag" : g.flags} at reporter=${g.reporters.join("+")}`;
  return (
    `${topCount} failures are ${[...new Set(topGroups.map(shape))].join(", ")} (${top.family}); ` +
    `${describe(rival.change)} would show ${rivalClasses
      .map(
        (k) =>
          `${k.flags.includes("-") ? "unflagged 5xx" : k.flags.join("/")} at ${k.seenAt === "both" ? "both reporters" : `reporter=${k.seenAt}`}`,
      )
      .join(" or ")} — observed ${rivalCount}.`
  );
}

function exonerate(cls: Classification, all: readonly Candidate[], config: PlatformConfig): string[] {
  const out: string[] = [];
  const meshFamilies = new Set(config.changes.families.filter((f) => f.layer === "mesh").map((f) => f.id));
  const meshFailures = cls.groups.filter((g) => g.families.some((f) => meshFamilies.has(f)));
  if (cls.total > 0 && meshFailures.length === 0) {
    const meshChanges = all.filter((c) => c.layer === "mesh");
    out.push(
      `mesh configuration exonerated: no failure carries a mesh flag and every failure was reported by the destination too` +
        (meshChanges.length ? ` (${meshChanges.length} mesh change(s) ruled out)` : ""),
    );
  }
  return out;
}

function dependencyOf(
  kase: AdvancedCase,
  cls: Classification,
  config: PlatformConfig,
): DependencyFinding | null {
  const failingServices = new Set(cls.groups.map((g) => g.destination));
  for (const sig of config.dependency.saturation) {
    for (const svc of failingServices) {
      const series = (name: string) =>
        kase.signals.filter((s) => s.name === name && s.labels["service"] === svc);
      const active = series(sig.active);
      const max = series(sig.max);
      const waiting = series(sig.waiting);
      if (active.length === 0 || max.length === 0) continue;
      const last = (ss: typeof active) => Math.max(...ss.flatMap((s) => s.points.map((p) => p.value ?? 0)));
      const a = last(active);
      const m = last(max);
      const w = waiting.length ? last(waiting) : 0;
      if (a >= m && m > 0) {
        const dependency = active[0]!.labels["dependency"] ?? peerOf(kase, svc) ?? "its datastore";
        return {
          service: svc,
          dependency,
          detail: `${svc} → ${dependency} is saturated (${sig.active} ${a}/${m}, ${w} requests waiting); ${svc} answers 503 itself`,
          evidence: [...active, ...max, ...waiting].map((s) => s.id),
        };
      }
    }
  }
  return null;
}

function peerOf(kase: AdvancedCase, service: string): string | null {
  const s = kase.spans.find(
    (s) => s.service === service && s.spanKind === "CLIENT" && (s.statusCode ?? 0) >= 500,
  );
  const peer = s?.attributes["peer.service"];
  return typeof peer === "string" ? peer : null;
}

const APPLY: readonly ChangeSource[] = ["gitops", "k8s-audit", "feature-flag"];

/**
 * Fold raw events into logical changes: a Git commit and the GitOps sync that applied it, or an emergency
 * kubectl patch and its later Git backport, are ONE change seen in several sources. The cluster-side event
 * (sync / apply / flip) gives the effective time; Git gives author, committer and merger.
 */
export function logicalChanges(
  events: readonly ChangeEvent[],
): { change: ChangeEvent; events: Candidate["events"] }[] {
  const key = (e: ChangeEvent) =>
    e.field === null ? `sha:${e.sha ?? e.id}` : [e.objectKind, e.objectName, e.field, e.from, e.to].join("|");
  const groups = new Map<string, ChangeEvent[]>();
  for (const e of events) groups.set(key(e), [...(groups.get(key(e)) ?? []), e]);
  return [...groups.values()].map((list) => {
    const byTime = [...list].sort((a, b) => ms(a.effectiveAt) - ms(b.effectiveAt));
    const apply = byTime.find((e) => APPLY.includes(e.source)) ?? byTime[0]!;
    const git = byTime.find((e) => e.source === "git");
    const change: ChangeEvent = {
      ...apply,
      sha: git?.sha ?? apply.sha,
      author: git?.author ?? apply.author,
      committer: git?.committer ?? apply.committer,
      coAuthors: git?.coAuthors ?? apply.coAuthors,
      merger: git?.merger ?? apply.merger,
      changeRecord: list.find((e) => e.changeRecord)?.changeRecord ?? null,
      message: list.map((e) => e.message).join(" | "),
    };
    return { change, events: byTime.map((e) => ({ id: e.id, source: e.source, at: e.effectiveAt })) };
  });
}
