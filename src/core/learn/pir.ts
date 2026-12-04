/**
 * Post-incident review generator (R14). Built only from the analysis and recorded operator feedback, so
 * every statement in it traces back to an evidence item or a query. Markdown, pure string building.
 */
import type { AdvancedAnalysis } from "../advanced/analyze.js";
import type { Feedback } from "./learn.js";

const bullet = (items: readonly string[], empty = "_none_") =>
  items.length ? items.map((i) => `- ${i}`).join("\n") : empty;

export function renderPir(a: AdvancedAnalysis, feedback: readonly Feedback[], generatedAt: string): string {
  const at = a.attribution;
  const top = at.candidates.find((c) => c.rank === 1) ?? null;
  const ruledOut = at.candidates.filter((c) => c.verdict !== "fits");
  const fb = feedback.filter((f) => f.caseId === a.caseId);
  const q = new Map(a.correlation.queries.map((x) => [x.id, x]));
  const timeline = [
    ...at.candidates.map((c) => ({
      t: c.change.effectiveAt,
      what: `${c.change.source}: ${c.change.objectKind}/${c.change.objectName} ${c.change.field ?? "(unreadable)"} ${c.change.from ?? ""} → ${c.change.to ?? ""}`,
    })),
    ...(a.classification.onset
      ? [
          {
            t: a.classification.onset,
            what: `first failure (${a.classification.byClass[0]?.classId ?? "?"})`,
          },
        ]
      : []),
  ].sort((x, y) => Date.parse(x.t) - Date.parse(y.t));

  return [
    `# Post-incident review — ${a.title} (case ${a.caseId})`,
    ``,
    `_Generated ${generatedAt} from recorded evidence. Simulated fixture data. Blameless: actors are named for accountability of the change path, not fault._`,
    ``,
    `## Summary`,
    at.statement,
    ``,
    `**Outcome:** ${at.outcome}${at.wording ? ` (${at.wording})` : ""}`,
    ``,
    `## Impact`,
    `- ${a.classification.total} failing responses: ${a.classification.byClass.map((b) => `${b.classId} ${b.count} (${Math.round(b.share * 100)}%)`).join(", ") || "none"}`,
    ...(a.routes ? [`- ${a.routes.reading}`] : []),
    ...(a.storm ? [`- ${a.storm.reading}`] : []),
    ``,
    `## Timeline (UTC)`,
    bullet(timeline.map((e) => `${e.t} — ${e.what}`)),
    ``,
    `## Cause and mechanism`,
    top
      ? bullet([
          `${top.change.objectKind}/${top.change.objectName} ${top.change.field} ${top.change.from} → ${top.change.to} (${top.change.source})`,
          ...top.reasons,
          ...(top.actors.responsible
            ? [`accountable: ${top.actors.responsible.name} (${top.actors.responsible.kind})`]
            : []),
          ...(top.actors.ambiguity ? [top.actors.ambiguity] : []),
          ...(top.emergency ? [`emergency change record ${top.emergency.changeRecord}`] : []),
          ...top.learned.map((l) => l.note),
        ])
      : at.dependency
        ? bullet([at.dependency.detail])
        : "_No cause claimed._",
    ...(at.discriminator ? [``, `**Discriminator:** ${at.discriminator}`] : []),
    ``,
    `## Ruled out`,
    bullet([
      ...ruledOut.map(
        (c) => `${c.change.objectKind}/${c.change.objectName} (${c.change.source}): ${c.reasons.join("; ")}`,
      ),
      ...at.exonerated,
    ]),
    ``,
    `## Sources searched`,
    bullet(
      at.sourcesSearched.map(
        (s) => `${s.source}: ${s.events} event(s), ${s.fitting} fitting, window ${s.window}`,
      ),
    ),
    ``,
    `## Evidence (each with the query that reproduces it)`,
    bullet(
      a.correlation.evidence
        .filter((e) => e.queryId)
        .slice(0, 25)
        .map((e) => {
          const query = q.get(e.queryId!);
          return `${e.summary} — \`${query?.language}: ${query?.text}\`${query?.executed ? "" : " (not run: query budget)"}`;
        }),
    ),
    ...a.correlation.orphans.map((o) => `- ${o.reading}`),
    ``,
    `## Gaps and what is missing`,
    bullet([...at.missing, ...a.correlation.gaps]),
    ``,
    `## Operator feedback`,
    bullet(fb.map((f) => `${f.at} ${f.actor}: ${f.verdict}${f.note ? ` — ${f.note}` : ""}`)),
    ``,
    `## Action items`,
    bullet(actionItems(a)),
    ``,
  ].join("\n");
}

function actionItems(a: AdvancedAnalysis): string[] {
  const out: string[] = [];
  const at = a.attribution;
  const top = at.candidates.find((c) => c.rank === 1);
  if (top?.binding)
    out.push(
      `Capacity-test ${top.change.objectName} at peak demand before lowering limits; add an alert on demand ≥ 80% of the limit.`,
    );
  if (top?.layer === "application")
    out.push(
      `Gate ${top.change.objectKind} changes on ${top.change.service} behind a canary with an availability SLO check.`,
    );
  if (at.dependency)
    out.push(`Size the ${at.dependency.dependency} pool for peak and alert on pending requests > 0.`);
  if (at.outcome === "insufficient_evidence")
    out.push(
      "Close the evidence gaps listed above (trace sampling for errors, protected Git history, scrape reliability).",
    );
  if (top?.actors.ambiguity) out.push("Require a single accountable author or approver on config changes.");
  if (a.routes?.latencyFiring.length)
    out.push(`Add per-route latency SLOs to paging for ${a.routes.latencyFiring.join(", ")}.`);
  if (a.storm?.cause)
    out.push(
      `Suppress dependent alerts while ${a.storm.cause} is alerting (alert on the cause, list symptoms).`,
    );
  if (out.length === 0) out.push("Review the ranking with the change owners.");
  return out;
}
