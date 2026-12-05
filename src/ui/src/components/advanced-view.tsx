import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpRight,
  FileSearch,
  FileText,
  GitBranch,
  GitFork,
  ListTree,
  Network,
  Route,
  Scale,
  ShieldQuestion,
  Target,
  TriangleAlert,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { EmptyState, Pill, Section, thClass, type Tone } from "@/components/panel";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api, ApiFailure, pirHref, queryHref, type AnalysisView, type FeedbackVerdict } from "@/lib/api";
import { bstRange, humanTimes } from "@/lib/format";
import { cn } from "@/lib/utils";

type CandidateView = AnalysisView["attribution"]["candidates"][number];

const OUTCOME: Record<string, { label: string; tone: Tone }> = {
  attributed: { label: "Attributed", tone: "ok" },
  dependency: { label: "Upstream dependency", tone: "warn" },
  needs_review: { label: "Needs review", tone: "warn" },
  insufficient_evidence: { label: "Insufficient evidence", tone: "bad" },
  no_failures: { label: "No failures", tone: "idle" },
};
const pct = (x: number) => `${(x * 100).toFixed(x < 0.1 && x > 0 ? 1 : 0)}%`;
const bst = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", {
    timeZone: "Asia/Dhaka",
    hour12: false,
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }) + " BST";
const time = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-GB", {
    timeZone: "Asia/Dhaka",
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
  });
/** `system:serviceaccount:argocd:argocd-application-controller` → its last segment; full name on hover. */
const shortActor = (name: string) => name.split(":").pop() ?? name;
/** The list heading already says "Variants". */
const caseLabel = (title: string) => title.replace(/^Variant:\s*/i, "");

const LANG_TONE: Record<string, string> = {
  LogQL: "text-warn-ink bg-sev-2/10 ring-sev-2/25",
  PromQL: "text-measured bg-measured/10 ring-measured/25",
  TraceQL: "text-primary bg-primary/10 ring-primary/25",
};

export function AdvancedView() {
  const cases = useQuery({ queryKey: ["advanced"], queryFn: api.advancedCases });
  const [selected, setSelected] = useState<string>("I");
  const analysis = useQuery({ queryKey: ["analysis", selected], queryFn: () => api.analysis(selected) });
  const base = cases.data?.cases.filter((c) => !c.variantOf) ?? [];
  const variants = cases.data?.cases.filter((c) => c.variantOf) ?? [];

  return (
    <div className="grid gap-8 lg:grid-cols-[18rem_1fr]">
      <aside className="scroll-thin space-y-7 lg:sticky lg:top-24 lg:max-h-[calc(100svh-8rem)] lg:self-start lg:overflow-y-auto lg:pr-1">
        <section className="space-y-2">
          <div className="flex items-baseline justify-between px-2">
            <h2 className="eyebrow">Scenarios</h2>
            <span className="text-muted-foreground text-[11px]">simulated</span>
          </div>
          {cases.isLoading && <Skeleton className="h-40 w-full" />}
          <CaseList items={base} selected={selected} onSelect={setSelected} />
        </section>
        {variants.length > 0 && (
          <section className="space-y-2">
            <h2 className="eyebrow px-2">Variants</h2>
            <CaseList items={variants} selected={selected} onSelect={setSelected} variant />
          </section>
        )}
        <CalibrationCard />
      </aside>
      <section className="min-w-0 space-y-6">
        {analysis.isLoading && <Skeleton className="h-72 w-full rounded-xl" />}
        {analysis.error && (
          <Card className="card-edge py-0">
            <EmptyState
              icon={TriangleAlert}
              title={(analysis.error as ApiFailure).body?.error ?? "Analysis failed"}
              detail={analysis.error.message}
            />
          </Card>
        )}
        {analysis.data && (
          <div key={analysis.data.caseId} className="stagger space-y-6">
            <Analysis a={analysis.data} />
          </div>
        )}
      </section>
    </div>
  );
}

function CaseList({
  items,
  selected,
  onSelect,
  variant,
}: {
  items: { id: string; title: string; variantOf: string | null }[];
  selected: string;
  onSelect: (id: string) => void;
  variant?: boolean;
}) {
  return (
    <div className="space-y-px">
      {items.map((c) => {
        const on = selected === c.id;
        return (
          <button
            key={c.id}
            type="button"
            onClick={() => onSelect(c.id)}
            aria-pressed={on}
            title={`${c.id} · ${c.title}`}
            className={cn(
              "flex w-full cursor-pointer items-start gap-2.5 rounded-lg px-2 py-2 text-left text-[13px] leading-snug transition-colors duration-150",
              on
                ? "bg-primary/10 text-foreground font-medium"
                : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
            )}
          >
            {variant ? (
              <GitFork
                className={cn("mt-px size-4 shrink-0", on ? "text-primary" : "text-muted-foreground/70")}
                aria-hidden
              />
            ) : (
              <span
                className={cn(
                  "grid size-5 shrink-0 place-items-center rounded-md font-mono text-[10px] font-semibold transition-colors",
                  on ? "bg-primary text-primary-foreground" : "bg-muted text-foreground/70",
                )}
              >
                {c.id}
              </span>
            )}
            <span className="line-clamp-2 min-w-0">{caseLabel(c.title)}</span>
          </button>
        );
      })}
    </div>
  );
}

function Chip({ children, className, title }: { children: ReactNode; className?: string; title?: string }) {
  return (
    <span
      title={title}
      className={cn(
        "bg-muted/60 inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] whitespace-nowrap",
        className,
      )}
    >
      {children}
    </span>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="eyebrow">{label}</div>
      <div className="mt-1 truncate text-[13px] font-medium">{children}</div>
    </div>
  );
}

/** The rank-1 change, pulled out of the prose into the facts an operator scans first. */
function RootCause({ c }: { c: CandidateView }) {
  const owner = c.actors.responsible?.name ?? c.actors.author?.name ?? null;
  return (
    <div className="border-primary/25 bg-primary/[0.04] relative overflow-hidden rounded-xl border">
      <div className="bg-primary absolute inset-y-0 left-0 w-[3px]" aria-hidden />
      <div className="flex flex-wrap items-start justify-between gap-4 px-5 pt-4 pb-3">
        <div className="min-w-0">
          <div className="text-primary flex items-center gap-1.5 text-[11px] font-semibold tracking-wider uppercase">
            <Target className="size-3.5" aria-hidden /> Root cause
          </div>
          <div className="mt-1 text-[17px] font-semibold tracking-[-0.01em] [overflow-wrap:anywhere]">
            {c.change.objectKind}/{c.change.objectName}
          </div>
          <code className="text-muted-foreground mt-0.5 block text-xs [overflow-wrap:anywhere]">
            {c.change.field ?? "(unreadable)"}{" "}
            <span className="text-foreground font-semibold">
              {c.change.from ?? "?"} → {c.change.to ?? "?"}
            </span>
          </code>
        </div>
        {c.share > 0 && (
          <div className="w-32 shrink-0 text-right">
            <div className="text-[22px] leading-none font-semibold tabular-nums">{pct(c.share)}</div>
            <div className="text-muted-foreground mt-1 text-[11px]">of failures explained</div>
            <div className="bg-muted mt-2 h-1.5 overflow-hidden rounded-full">
              <div
                className="bg-primary animate-fill-x h-full origin-left rounded-full"
                style={{ width: `${Math.max(2, c.share * 100)}%` }}
              />
            </div>
          </div>
        )}
      </div>
      <div className="grid grid-cols-2 gap-4 border-t px-5 py-3 sm:grid-cols-4">
        <Fact label="Failure class">
          <span className="font-mono">{c.explains[0]?.classId ?? "—"}</span>
        </Fact>
        <Fact label="Source">
          <span className="font-mono">{c.change.source}</span>
        </Fact>
        <Fact label="Lead">{c.leadMinutes !== null ? `${c.leadMinutes} min before onset` : "—"}</Fact>
        <Fact label="Accountable">{owner ?? "—"}</Fact>
      </div>
    </div>
  );
}

function Analysis({ a }: { a: AnalysisView }) {
  const at = a.attribution;
  const o = OUTCOME[at.outcome] ?? { label: at.outcome, tone: "idle" as Tone };
  const ranked = at.candidates.filter((c) => c.rank !== null);
  const ruled = at.candidates.filter((c) => c.rank === null);
  const top = at.outcome === "attributed" ? ranked.find((c) => c.rank === 1) : undefined;
  // The statement ends with the discriminator (shown in its own block); its opening clause names the
  // cause, which the root-cause panel already shows; "Ranked N candidates" repeats the candidates card.
  let why = at.statement;
  if (at.discriminator) why = why.replace(`Discriminator: ${at.discriminator}`, "");
  why = why.replace(/\s*Ranked \d+ candidates? by mechanism\./, "");
  if (top) why = why.replace(/^.*?;\s*responsible:\s*\S+?\.\s+/, "");
  why = why.trim();
  const groups = a.classification.groups;
  const maxCount = Math.max(1, ...groups.map((g) => g.count));

  return (
    <>
      <Card className="card-edge relative gap-0 overflow-hidden py-0">
        <div className="hairline-t absolute inset-x-0 top-0 h-px" aria-hidden />
        <div className="flex flex-wrap items-start justify-between gap-4 px-6 pt-6 pb-5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="eyebrow">Case {a.caseId}</span>
              <Pill tone={o.tone}>{o.label}</Pill>
              {a.variantOf && (
                <span className="text-muted-foreground inline-flex items-center gap-1 text-[11px]">
                  <GitFork className="size-3" aria-hidden /> of {a.variantOf}
                </span>
              )}
            </div>
            <h2 className="mt-1.5 text-[20px] font-semibold tracking-[-0.02em]">{caseLabel(a.title)}</h2>
            <p className="text-muted-foreground mt-1 text-xs tabular-nums">
              {bstRange(a.window.start, a.window.end)}
              {a.classification.total > 0 && (
                <>
                  {" · "}
                  {a.classification.total.toLocaleString()} failing
                  {a.classification.onset && ` · onset ${time(a.classification.onset)}`}
                </>
              )}
            </p>
          </div>
          <a
            href={pirHref(a.caseId)}
            target="_blank"
            rel="noreferrer"
            className="text-muted-foreground hover:text-foreground hover:bg-muted inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors"
          >
            <FileText className="size-3.5" aria-hidden /> Post-incident review
          </a>
        </div>

        <div className="space-y-4 border-t px-6 py-5">
          {top && <RootCause c={top} />}
          {(why || at.discriminator) && (
            <div className={cn("grid gap-3", why && at.discriminator && "md:grid-cols-2")}>
              {why && (
                <div className="rounded-xl border p-4">
                  <div className="eyebrow mb-1.5">Why</div>
                  <p className="text-[13px] leading-relaxed [overflow-wrap:anywhere]">{humanTimes(why)}</p>
                </div>
              )}
              {at.discriminator && (
                <div className="bg-muted/30 rounded-xl border p-4">
                  <div className="eyebrow mb-1.5">Discriminator</div>
                  <p className="text-[13px] leading-relaxed [overflow-wrap:anywhere]">
                    {humanTimes(at.discriminator)}
                  </p>
                </div>
              )}
            </div>
          )}
          {at.exonerated.length > 0 && (
            <ul className="space-y-1">
              {at.exonerated.map((e) => (
                <li key={e} className="text-muted-foreground flex gap-2 text-[13px]">
                  <span className="text-ok-ink">✓</span> {humanTimes(e)}
                </li>
              ))}
            </ul>
          )}
          {at.missing.length > 0 && (
            <div className="border-sev-2/25 bg-sev-2/[0.05] rounded-xl border p-4">
              <div className="text-warn-ink mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold tracking-wider uppercase">
                <TriangleAlert className="size-3.5" aria-hidden /> Missing evidence
              </div>
              <ul className="space-y-0.5 text-[13px]">
                {at.missing.map((m) => (
                  <li key={m}>{humanTimes(m)}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </Card>

      {groups.length > 0 && (
        <Section
          icon={ListTree}
          eyebrow="Classification"
          title="Failures by flag × reporter"
          description={`5xx / 429 · ${a.classification.total.toLocaleString()} responses`}
        >
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className={thClass}>Class</TableHead>
                <TableHead className={thClass}>Call</TableHead>
                <TableHead className={thClass}>Status</TableHead>
                <TableHead className={thClass}>Reporter</TableHead>
                <TableHead className={cn(thClass, "w-40 text-right")}>Count</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {groups.map((g) => (
                <TableRow key={g.rowIds.join()}>
                  <TableCell className="py-3 pl-6" title={g.detail ?? g.meaning}>
                    <span className="font-mono text-[13px] font-medium">{g.classId}</span>
                    {g.inferred && (
                      <span className="bg-sev-2/10 text-warn-ink ml-2 rounded px-1.5 py-0.5 text-[10px] font-semibold">
                        inferred
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="py-3 text-xs">
                    <div>
                      {g.source} <span className="text-muted-foreground">→</span> {g.destination}
                    </div>
                    <div className="text-muted-foreground font-mono text-[11px]">
                      {g.route} · {g.protocol}
                    </div>
                  </TableCell>
                  <TableCell className="py-3">
                    <div className="flex items-center gap-1.5 tabular-nums">
                      <span className="font-medium">{g.status}</span>
                      {g.flags && g.flags !== "-" && (
                        <code className="bg-muted rounded px-1.5 py-0.5 text-[11px] font-semibold">
                          {g.flags}
                        </code>
                      )}
                      {g.grpcStatus !== null && (
                        <span className="text-muted-foreground text-[11px]">grpc {g.grpcStatus}</span>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="py-3">
                    <div className="flex flex-wrap gap-1">
                      {g.reporters.map((r) => (
                        <Chip key={r}>{r}</Chip>
                      ))}
                    </div>
                  </TableCell>
                  <TableCell className="py-3 pr-6 text-right">
                    <div className="font-semibold tabular-nums">{g.count.toLocaleString()}</div>
                    <div className="bg-muted mt-1.5 ml-auto h-1 w-24 overflow-hidden rounded-full">
                      <div
                        className="bg-primary/70 h-full rounded-full"
                        style={{ width: `${Math.max(3, (g.count / maxCount) * 100)}%` }}
                      />
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Section>
      )}

      {at.candidates.length > 0 && (
        <Section
          icon={GitBranch}
          eyebrow="Change candidates"
          title="Ranked by mechanism"
          actions={
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              {at.sourcesSearched.map((s) => (
                <Chip key={s.source} className={s.events === 0 ? "text-muted-foreground" : undefined}>
                  {s.source} <b className="text-foreground tabular-nums">{s.events}</b>
                </Chip>
              ))}
            </div>
          }
        >
          <div className="space-y-3 p-6">
            {[...ranked, ...ruled].map((c) => (
              <CandidateCard key={c.change.id} c={c} />
            ))}
          </div>
        </Section>
      )}

      {at.dependency && (
        <Section icon={Network} eyebrow="Dependency" title="Upstream dependency named">
          <p className="px-6 py-4 text-[13px]">{humanTimes(at.dependency.detail)}</p>
        </Section>
      )}
      {a.storm && (
        <Section
          icon={Network}
          eyebrow="Alert storm"
          title="One incident behind the storm"
          description={a.storm.reading}
        >
          <div className="space-y-3 px-6 py-4 text-xs">
            <div className="flex flex-wrap gap-1.5">
              <Chip>
                cause <b className="text-foreground">{a.storm.cause ?? "none"}</b>
              </Chip>
              <Chip>
                <b className="text-foreground tabular-nums">
                  {a.storm.explained}/{a.storm.alertCount}
                </b>{" "}
                alerts explained
              </Chip>
              <Chip>
                within <b className="text-foreground tabular-nums">{a.storm.spanSeconds}s</b>
              </Chip>
            </div>
            <ul className="text-muted-foreground columns-2 space-y-0.5 font-mono text-[11px]">
              {a.storm.paths.map((p) => (
                <li key={p.service}>{p.path.join(" → ")}</li>
              ))}
            </ul>
          </div>
        </Section>
      )}
      {a.routes && (
        <Section icon={Route} eyebrow="Per-route SLOs" title="Routes" description={a.routes.reading}>
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className={thClass}>Route</TableHead>
                <TableHead className={thClass}>SLI</TableHead>
                <TableHead className={cn(thClass, "text-right")}>Good</TableHead>
                <TableHead className={thClass}>Tier 1</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {a.routes.evaluations.map((e) => (
                <TableRow key={e.id}>
                  <TableCell className="pl-6 font-mono text-[13px]">
                    {e.subject.replace("route=", "")}
                  </TableCell>
                  <TableCell>{e.kind}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {e.goodRatio === null ? "—" : pct(e.goodRatio)}
                  </TableCell>
                  <TableCell className="pr-6" title={e.tiers[0]?.explanation}>
                    <Pill tone={e.firing ? "bad" : "ok"}>{e.tiers[0]?.verdict.replace("_", " ")}</Pill>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Section>
      )}

      <Correlation a={a} />
      <FeedbackCard a={a} />
    </>
  );
}

function CandidateCard({ c }: { c: CandidateView }) {
  const actors = [
    c.actors.author && { k: "author", v: `${c.actors.author.name} (${c.actors.author.kind})` },
    c.actors.coAuthors.length > 0 && { k: "co-authors", v: c.actors.coAuthors.map((x) => x.name).join(", ") },
    c.actors.merger && { k: "merged", v: c.actors.merger.name },
    c.actors.appliedBy && {
      k: "applied",
      v: `${shortActor(c.actors.appliedBy.name)} (${c.actors.appliedBy.kind})`,
      full: c.actors.appliedBy.name,
    },
    c.actors.responsible && { k: "accountable", v: c.actors.responsible.name },
    c.emergency && { k: "emergency", v: `change record ${c.emergency.changeRecord}` },
  ].filter(Boolean) as { k: string; v: string; full?: string }[];
  const first = c.rank === 1;
  return (
    <div
      className={cn(
        "space-y-3 rounded-xl border p-4 text-sm",
        first && "border-primary/35 bg-primary/[0.03]",
        c.rank === null && "bg-muted/20",
      )}
    >
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <span
          className={cn(
            "rounded-md px-1.5 py-0.5 font-mono text-[11px] font-semibold",
            c.verdict === "fits"
              ? first
                ? "bg-primary text-primary-foreground"
                : "bg-primary/15 text-primary"
              : c.verdict === "unverifiable"
                ? "bg-sev-1/12 text-bad-ink"
                : "bg-muted text-muted-foreground",
          )}
        >
          {c.rank ? `#${c.rank}` : c.verdict.replace("_", " ")}
        </span>
        <div className="min-w-0 flex-1">
          <div className={cn("font-semibold", c.rank === null && "text-muted-foreground")}>
            {c.change.objectKind}/{c.change.objectName}
          </div>
          <code className="text-muted-foreground mt-0.5 block text-xs [overflow-wrap:anywhere]">
            {c.change.field ?? "(unreadable)"}{" "}
            <span className="text-foreground">
              {c.change.from ?? "?"} → {c.change.to ?? "?"}
            </span>
          </code>
        </div>
        {c.share > 0 && (
          <div className="w-24 shrink-0 text-right">
            <div className="text-xs font-semibold tabular-nums">{pct(c.share)}</div>
            <div className="bg-muted mt-1 h-1 overflow-hidden rounded-full">
              <div
                className="bg-primary animate-fill-x h-full origin-left rounded-full"
                style={{ width: `${Math.max(2, c.share * 100)}%` }}
              />
            </div>
          </div>
        )}
      </div>
      <div className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-xs">
        {c.events.map((e, i) => (
          <span key={`${e.source}-${i}`} className="inline-flex items-center gap-1.5">
            {i > 0 && <span aria-hidden>→</span>}
            <Chip title={bst(e.at)}>
              {e.source} <span className="text-foreground tabular-nums">{time(e.at)}</span>
            </Chip>
          </span>
        ))}
        {c.leadMinutes !== null && <span>· {c.leadMinutes} min before onset</span>}
        {c.family && (
          <span>
            · <code>{c.family}</code>
          </span>
        )}
      </div>
      <ul className="space-y-1 text-[13px]">
        {c.reasons.map((r) => (
          <li key={r} className="flex gap-2">
            <span className="bg-foreground/30 mt-[7px] size-1 shrink-0 rounded-full" aria-hidden />
            <span className="[overflow-wrap:anywhere]">{humanTimes(r)}</span>
          </li>
        ))}
        {c.learned.map((l) => (
          <li key={l.preferenceId} className="flex gap-2 font-medium">
            <span className="bg-primary mt-[7px] size-1 shrink-0 rounded-full" aria-hidden />
            <span>{l.note}</span>
          </li>
        ))}
      </ul>
      {actors.length > 0 && (
        <dl className="flex flex-wrap gap-x-4 gap-y-1 border-t pt-2.5 text-xs">
          {actors.map((x) => (
            <div key={x.k} className="flex gap-1.5" title={x.full}>
              <dt className="text-muted-foreground">{x.k}</dt>
              <dd className="font-medium">{x.v}</dd>
            </div>
          ))}
        </dl>
      )}
      {c.actors.ambiguity && (
        <p className="text-warn-ink flex items-center gap-1.5 text-xs">
          <TriangleAlert className="size-3.5" aria-hidden /> {c.actors.ambiguity}
        </p>
      )}
    </div>
  );
}

function Correlation({ a }: { a: AnalysisView }) {
  const c = a.correlation;
  const q = new Map(c.queries.map((x) => [x.id, x]));
  const [all, setAll] = useState(false);
  const rows = c.evidence.filter((e) => e.queryId);
  const LIMIT = 6;
  const shown = all ? rows : rows.slice(0, LIMIT);
  return (
    <Section
      icon={FileSearch}
      eyebrow="Evidence"
      title="Evidence queries"
      description={`${c.budget.executed}/${c.budget.max} run${c.budget.skipped > 0 ? ` · ${c.budget.skipped} skipped` : ""}`}
    >
      <div className="space-y-4 p-6 text-sm">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {c.joins.map((j) => {
            const full = j.attempted > 0 && j.joined === j.attempted;
            return (
              <div key={j.key} className="rounded-xl border px-3.5 py-3">
                <div className="eyebrow normal-case">{j.key.replace("_", "-")} join</div>
                <div className="mt-1 flex items-baseline gap-1 text-lg font-semibold tabular-nums">
                  {j.joined}
                  <span className="text-muted-foreground text-sm font-normal">/ {j.attempted}</span>
                </div>
                <div className="bg-muted mt-2 h-1 overflow-hidden rounded-full">
                  <div
                    className={cn("h-full rounded-full", full ? "bg-ok" : "bg-sev-2")}
                    style={{ width: `${j.attempted ? (j.joined / j.attempted) * 100 : 0}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
        {c.orphans.map((o) => (
          <p
            key={`${o.caller}-${o.callee}`}
            className="border-measured/25 bg-measured/[0.05] rounded-xl border px-4 py-3 text-[13px]"
          >
            {o.reading}
          </p>
        ))}
        {c.gaps.length > 0 && (
          <ul className="space-y-1 text-xs">
            {c.gaps.map((g) => (
              <li key={g} className="text-warn-ink flex items-center gap-1.5">
                <TriangleAlert className="size-3.5 shrink-0" aria-hidden /> {g}
              </li>
            ))}
          </ul>
        )}
        <ul className="divide-y rounded-xl border">
          {shown.map((e) => {
            const query = q.get(e.queryId!)!;
            return (
              <li
                key={e.id}
                className="hover:bg-muted/30 flex items-start gap-3 px-3.5 py-2.5 text-xs transition-colors"
              >
                <span
                  className={cn(
                    "mt-px w-16 shrink-0 rounded px-1.5 py-0.5 text-center font-mono text-[10.5px] font-semibold ring-1 ring-inset",
                    LANG_TONE[query.language] ?? "bg-muted ring-border",
                  )}
                >
                  {query.language}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="[overflow-wrap:anywhere]">{e.summary}</span>
                  <code
                    className="text-muted-foreground mt-0.5 block truncate text-[11px]"
                    title={query.text}
                  >
                    {query.text}
                  </code>
                </span>
                {query.executed ? (
                  <a
                    className="text-muted-foreground hover:text-primary hover:bg-primary/10 inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 transition-colors"
                    href={queryHref(a.caseId, query.language, query.text)}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={`open ${query.language} query`}
                  >
                    open <ArrowUpRight className="size-3.5" aria-hidden />
                  </a>
                ) : (
                  <span className="text-muted-foreground shrink-0">skipped</span>
                )}
              </li>
            );
          })}
          {rows.length > LIMIT && (
            <li>
              <button
                type="button"
                onClick={() => setAll((v) => !v)}
                className="text-muted-foreground hover:text-foreground hover:bg-muted/40 w-full px-3.5 py-2 text-center text-xs font-medium transition-colors"
              >
                {all ? "Show fewer" : `Show all ${rows.length} queries`}
              </button>
            </li>
          )}
        </ul>
      </div>
    </Section>
  );
}

function FeedbackCard({ a }: { a: AnalysisView }) {
  const qc = useQueryClient();
  const fits = a.attribution.candidates.filter((c) => c.verdict === "fits");
  const [changeId, setChangeId] = useState<string>(fits[0]?.change.id ?? "");
  const [note, setNote] = useState("");
  const send = useMutation({
    mutationFn: (verdict: FeedbackVerdict) =>
      api.feedback(a.caseId, { verdict, note, ...(verdict === "corrected" && { change_id: changeId }) }),
    onSuccess: () => {
      setNote("");
      void qc.invalidateQueries({ queryKey: ["analysis"] });
      void qc.invalidateQueries({ queryKey: ["calibration"] });
    },
  });
  const abstained =
    a.attribution.outcome === "needs_review" || a.attribution.outcome === "insufficient_evidence";
  return (
    <Section
      icon={ShieldQuestion}
      eyebrow="Operator feedback · R14"
      title="Was this right?"
      description={`Corrections break ties in later cases of the same class, never over mechanism · ${a.preferencesAvailable} learned`}
    >
      <div className="space-y-3 p-6 text-sm">
        <input
          className="border-input bg-card focus-visible:border-ring focus-visible:ring-ring/40 h-9 w-full rounded-lg border px-3 text-sm transition-shadow outline-none focus-visible:ring-3"
          placeholder="Note (why)"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={500}
        />
        <div className="flex flex-wrap items-center gap-2">
          {!abstained && (
            <Button size="sm" disabled={send.isPending} onClick={() => send.mutate("confirmed")}>
              Confirm
            </Button>
          )}
          {abstained && (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={send.isPending}
                onClick={() => send.mutate("abstention_right")}
              >
                Abstention was right
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={send.isPending}
                onClick={() => send.mutate("abstention_wrong")}
              >
                Should have attributed
              </Button>
            </>
          )}
          {fits.length > 0 && (
            <>
              <Select value={changeId} onValueChange={setChangeId}>
                <SelectTrigger className="bg-card w-72" aria-label="Actual cause">
                  <SelectValue placeholder="Actual cause" />
                </SelectTrigger>
                <SelectContent>
                  {fits.map((c) => (
                    <SelectItem key={c.change.id} value={c.change.id}>
                      {c.change.source}: {c.change.objectKind}/{c.change.objectName}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                size="sm"
                variant="secondary"
                disabled={send.isPending || !changeId}
                onClick={() => send.mutate("corrected")}
              >
                This was the cause
              </Button>
            </>
          )}
        </div>
        {send.error && <p className="text-destructive text-xs">{send.error.message}</p>}
        {a.feedback.length > 0 && (
          <ul className="text-muted-foreground space-y-1 border-t pt-3 text-xs">
            {a.feedback.map((f) => (
              <li key={f.id}>
                {bst(f.at)} · {f.actor} · <span className="text-foreground font-medium">{f.verdict}</span>
                {f.note && ` — ${f.note}`}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Section>
  );
}

function CalibrationCard() {
  const cal = useQuery({ queryKey: ["calibration"], queryFn: api.calibration });
  const rows = cal.data
    ? ([
        ["Attribution precision", cal.data.attributionPrecision],
        ["Correct abstention", cal.data.correctAbstention],
        ["Evidence-path validity", cal.data.evidencePathValidity],
      ] as const)
    : [];
  return (
    <section className="space-y-2">
      <div className="flex items-baseline justify-between px-2">
        <h2
          className="eyebrow flex items-center gap-1.5"
          title="From operator verdicts and re-run queries — no answer key"
        >
          <Scale className="size-3" aria-hidden /> Calibration
        </h2>
        {cal.data && <span className="text-muted-foreground text-[11px]">{cal.data.judged} judged</span>}
      </div>
      <div className="bg-card card-edge divide-y rounded-xl border">
        {cal.isLoading && <Skeleton className="m-4 h-16" />}
        {rows.map(([label, r]) => (
          <div key={label} className="flex items-baseline justify-between gap-3 px-4 py-2.5 text-[13px]">
            <span className="text-muted-foreground">{label}</span>
            <span className="text-right tabular-nums">
              {!r || r.value === null ? (
                <span className="text-muted-foreground/70">—</span>
              ) : (
                <>
                  <b>{pct(r.value)}</b>{" "}
                  <span className="text-muted-foreground text-[11px]">
                    {r.numerator}/{r.denominator}
                  </span>
                </>
              )}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}
