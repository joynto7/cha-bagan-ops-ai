import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpRight,
  FileText,
  GitBranch,
  Network,
  Scale,
  ShieldQuestion,
  TriangleAlert,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api, ApiFailure, pirHref, queryHref, type AnalysisView, type FeedbackVerdict } from "@/lib/api";
import { bstRange, humanTimes } from "@/lib/format";
import { cn } from "@/lib/utils";

const OUTCOME: Record<string, { label: string; className: string }> = {
  attributed: { label: "Attributed", className: "bg-ok/12 text-ok-ink ring-ok/30" },
  dependency: { label: "Upstream dependency", className: "bg-measured/12 text-measured ring-measured/30" },
  needs_review: { label: "Correlated · needs review", className: "bg-sev-2/15 text-warn-ink ring-sev-2/35" },
  insufficient_evidence: {
    label: "Insufficient evidence",
    className: "bg-sev-1/10 text-bad-ink ring-sev-1/30",
  },
  no_failures: { label: "No failures to attribute", className: "bg-muted text-muted-foreground ring-border" },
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

const LANG_TONE: Record<string, string> = {
  LogQL: "text-sev-2 bg-sev-2/10 ring-sev-2/25",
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
    <div className="grid gap-8 lg:grid-cols-[19rem_1fr]">
      <aside className="scroll-thin space-y-8 lg:sticky lg:top-24 lg:max-h-[calc(100svh-8rem)] lg:self-start lg:overflow-y-auto lg:pr-1">
        <section className="space-y-3">
          <div className="flex items-baseline justify-between px-1">
            <h2 className="eyebrow">Advanced scenarios</h2>
            <span className="text-muted-foreground text-[11px]">simulated</span>
          </div>
          {cases.isLoading && <Skeleton className="h-40 w-full" />}
          <CaseList items={base} selected={selected} onSelect={setSelected} />
          {variants.length > 0 && <h3 className="eyebrow px-1 pt-3">Variants</h3>}
          <CaseList items={variants} selected={selected} onSelect={setSelected} />
        </section>
        <CalibrationCard />
      </aside>
      <section className="min-w-0 space-y-6">
        {analysis.isLoading && <Skeleton className="h-64 w-full" />}
        {analysis.error && (
          <Alert variant="destructive">
            <AlertTitle>{(analysis.error as ApiFailure).body?.error ?? "error"}</AlertTitle>
            <AlertDescription>{analysis.error.message}</AlertDescription>
          </Alert>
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
}: {
  items: { id: string; title: string; variantOf: string | null }[];
  selected: string;
  onSelect: (id: string) => void;
}) {
  return (
    <div className="space-y-px">
      {items.map((c) => (
        <button
          key={c.id}
          type="button"
          onClick={() => onSelect(c.id)}
          aria-pressed={selected === c.id}
          title={c.title}
          className={cn(
            "flex w-full cursor-pointer items-center gap-3 rounded-lg px-2 py-[7px] text-left text-[13px] transition-colors duration-150",
            selected === c.id
              ? "bg-muted text-foreground font-medium"
              : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
          )}
        >
          <span
            className={cn(
              "grid h-5 min-w-5 shrink-0 place-items-center rounded px-1 font-mono text-[10px] font-semibold transition-colors",
              selected === c.id
                ? "bg-primary text-primary-foreground"
                : "bg-secondary text-secondary-foreground ring-1 ring-border",
            )}
          >
            {c.id.replace(/^V-/, "")}
          </span>
          <span className="line-clamp-1">{c.title}</span>
        </button>
      ))}
    </div>
  );
}

function Pill({ children, className, title }: { children: ReactNode; className?: string; title?: string }) {
  return (
    <span
      title={title}
      className={cn(
        "bg-surface inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[11px] whitespace-nowrap",
        className,
      )}
    >
      {children}
    </span>
  );
}

function Analysis({ a }: { a: AnalysisView }) {
  const at = a.attribution;
  const o = OUTCOME[at.outcome] ?? { label: at.outcome, className: "bg-muted ring-border" };
  const ranked = at.candidates.filter((c) => c.rank !== null);
  const ruled = at.candidates.filter((c) => c.rank === null);
  // The statement ends with the discriminator; show it once, in its own block.
  const lead =
    at.discriminator && at.statement.includes(`Discriminator: ${at.discriminator}`)
      ? at.statement.replace(`Discriminator: ${at.discriminator}`, "").trim()
      : at.statement;
  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2.5">
            <span className="text-lg">Case {a.caseId}</span>
            <span
              className={cn(
                "rounded-full px-2.5 py-0.5 text-[11px] font-semibold ring-1 ring-inset",
                o.className,
              )}
            >
              {o.label}
            </span>
            {a.variantOf && <Badge variant="outline">variant of {a.variantOf}</Badge>}
            <Button asChild size="sm" variant="outline" className="ml-auto rounded-lg">
              <a href={pirHref(a.caseId)} target="_blank" rel="noreferrer">
                <FileText aria-hidden /> Post-incident review
              </a>
            </Button>
          </CardTitle>
          <CardDescription>
            {a.title} · {bstRange(a.window.start, a.window.end)}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 text-sm">
          <p className="leading-relaxed [overflow-wrap:anywhere]">{humanTimes(lead)}</p>
          {at.discriminator && (
            <div className="bg-surface/70 rounded-xl border p-4">
              <div className="eyebrow mb-1.5">Discriminator</div>
              <p className="leading-relaxed [overflow-wrap:anywhere]">{humanTimes(at.discriminator)}</p>
            </div>
          )}
          {at.exonerated.map((e) => (
            <p key={e} className="text-muted-foreground flex gap-2 text-[13px]">
              <span className="text-ok-ink">✓</span> {humanTimes(e)}
            </p>
          ))}
          {at.missing.length > 0 && (
            <div>
              <div className="eyebrow mb-1.5">Missing / gaps</div>
              <ul className="text-muted-foreground list-disc space-y-0.5 pl-5 text-[13px]">
                {at.missing.map((m) => (
                  <li key={m}>{humanTimes(m)}</li>
                ))}
              </ul>
            </div>
          )}
        </CardContent>
      </Card>

      {a.classification.groups.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Failures by flag × reporter</CardTitle>
            <CardDescription>
              5xx / 429 · {a.classification.total.toLocaleString()} failing responses · onset{" "}
              {a.classification.onset ? bst(a.classification.onset) : "—"}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Class</TableHead>
                  <TableHead>Call</TableHead>
                  <TableHead>Status · flags</TableHead>
                  <TableHead>Reported by</TableHead>
                  <TableHead className="text-right">Count</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {a.classification.groups.map((g) => (
                  <TableRow key={g.rowIds.join()}>
                    <TableCell className="py-3 align-top">
                      <span className="font-medium">{g.classId}</span>
                      {g.inferred && (
                        <Badge variant="secondary" className="ml-2">
                          inferred
                        </Badge>
                      )}
                      <p className="text-muted-foreground max-w-xs text-xs whitespace-normal">
                        {g.detail ?? g.meaning}
                      </p>
                    </TableCell>
                    <TableCell className="py-3 align-top text-xs">
                      {g.source} → {g.destination}
                      <br />
                      <span className="text-muted-foreground">
                        {g.route} · {g.protocol}
                      </span>
                    </TableCell>
                    <TableCell className="py-3 align-top tabular-nums">
                      {g.status}
                      {g.grpcStatus !== null && (
                        <span className="text-muted-foreground"> (grpc {g.grpcStatus})</span>
                      )}{" "}
                      · <code>{g.flags}</code>
                    </TableCell>
                    <TableCell className="py-3 align-top">{g.reporters.join(" + ")}</TableCell>
                    <TableCell className="py-3 text-right align-top font-semibold tabular-nums">
                      {g.count.toLocaleString()}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {at.candidates.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="flex flex-wrap items-center gap-2">
              <GitBranch className="text-muted-foreground size-4" aria-hidden /> Change candidates
              <span className="text-muted-foreground text-xs font-normal">
                ranked by mechanism, not recency
              </span>
            </CardTitle>
            <CardDescription className="flex flex-wrap items-center gap-1.5 pt-1">
              <span className="text-xs">Searched</span>
              {at.sourcesSearched.map((s) => (
                <Pill key={s.source} className={s.events === 0 ? "text-muted-foreground" : undefined}>
                  {s.source} <b className="text-foreground tabular-nums">{s.events}</b>
                </Pill>
              ))}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {[...ranked, ...ruled].map((c) => {
              const actors = [
                c.actors.author && { k: "author", v: `${c.actors.author.name} (${c.actors.author.kind})` },
                c.actors.coAuthors.length > 0 && {
                  k: "co-authors",
                  v: c.actors.coAuthors.map((x) => x.name).join(", "),
                },
                c.actors.merger && { k: "merged", v: c.actors.merger.name },
                c.actors.appliedBy && {
                  k: "applied",
                  v: `${shortActor(c.actors.appliedBy.name)} (${c.actors.appliedBy.kind})`,
                  full: c.actors.appliedBy.name,
                },
                c.actors.responsible && { k: "accountable", v: c.actors.responsible.name },
                c.emergency && { k: "emergency", v: `change record ${c.emergency.changeRecord}` },
              ].filter(Boolean) as { k: string; v: string; full?: string }[];
              return (
                <div
                  key={c.change.id}
                  className={cn(
                    "space-y-3 rounded-xl border p-4 text-sm",
                    c.rank === 1 &&
                      "border-primary/45 bg-primary/[0.04] shadow-[inset_3px_0_0_var(--primary)]",
                  )}
                >
                  <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
                    <span
                      className={cn(
                        "rounded-md px-1.5 py-0.5 font-mono text-[11px] font-semibold",
                        c.verdict === "fits"
                          ? "bg-primary text-primary-foreground"
                          : c.verdict === "unverifiable"
                            ? "bg-sev-1/12 text-bad-ink"
                            : "bg-muted text-muted-foreground",
                      )}
                    >
                      {c.rank ? `#${c.rank}` : c.verdict.replace("_", " ")}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold">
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
                      <div className="w-28 shrink-0 text-right">
                        <div className="text-xs">
                          explains <b className="tabular-nums">{pct(c.share)}</b>
                        </div>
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
                        <Pill title={bst(e.at)}>
                          {e.source} <span className="text-foreground tabular-nums">{time(e.at)}</span>
                        </Pill>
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
                        <span
                          className="bg-foreground/35 mt-[7px] size-1 shrink-0 rounded-full"
                          aria-hidden
                        />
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
                          <dd>{x.v}</dd>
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
            })}
          </CardContent>
        </Card>
      )}

      {at.dependency && (
        <Alert>
          <AlertTitle>Upstream dependency named</AlertTitle>
          <AlertDescription>{humanTimes(at.dependency.detail)}</AlertDescription>
        </Alert>
      )}
      {a.storm && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Network className="text-muted-foreground size-4" aria-hidden /> Alert storm → one incident
            </CardTitle>
            <CardDescription>{a.storm.reading}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            <div className="flex flex-wrap gap-1.5">
              <Pill>
                cause <b className="text-foreground">{a.storm.cause ?? "none"}</b>
              </Pill>
              <Pill>
                explains{" "}
                <b className="text-foreground tabular-nums">
                  {a.storm.explained}/{a.storm.alertCount}
                </b>{" "}
                alerts
              </Pill>
              <Pill>
                within <b className="text-foreground tabular-nums">{a.storm.spanSeconds}s</b>
              </Pill>
            </div>
            <ul className="text-muted-foreground columns-2 space-y-0.5">
              {a.storm.paths.map((p) => (
                <li key={p.service}>{p.path.join(" → ")}</li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
      {a.routes && (
        <Card>
          <CardHeader>
            <CardTitle>Per-route SLOs</CardTitle>
            <CardDescription>{a.routes.reading}</CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Route</TableHead>
                  <TableHead>SLI</TableHead>
                  <TableHead className="text-right">Good</TableHead>
                  <TableHead>Tier 1</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {a.routes.evaluations.map((e) => (
                  <TableRow key={e.id}>
                    <TableCell>{e.subject.replace("route=", "")}</TableCell>
                    <TableCell>{e.kind}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {e.goodRatio === null ? "—" : pct(e.goodRatio)}
                    </TableCell>
                    <TableCell className="whitespace-normal">
                      <Badge variant={e.firing ? "destructive" : "outline"}>{e.tiers[0]?.verdict}</Badge>{" "}
                      <span className="text-muted-foreground text-xs">{e.tiers[0]?.explanation}</span>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      <Correlation a={a} />
      <FeedbackCard a={a} />
    </>
  );
}

function Correlation({ a }: { a: AnalysisView }) {
  const c = a.correlation;
  const q = new Map(c.queries.map((x) => [x.id, x]));
  return (
    <Card>
      <CardHeader>
        <CardTitle>Evidence queries</CardTitle>
        <CardDescription>
          {c.budget.executed}/{c.budget.max} run
          {c.budget.skipped > 0 && ` · ${c.budget.skipped} skipped`} · each opens the exact query
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5 text-sm">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {c.joins.map((j) => {
            const full = j.attempted > 0 && j.joined === j.attempted;
            return (
              <div key={j.key} className="bg-surface/70 rounded-xl border px-3.5 py-3">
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
            className="border-measured/25 bg-measured/[0.06] rounded-xl border px-4 py-3 text-[13px]"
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
          {c.evidence
            .filter((e) => e.queryId)
            .map((e) => {
              const query = q.get(e.queryId!)!;
              return (
                <li key={e.id} className="flex items-start gap-3 px-3 py-2.5 text-xs">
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
                    <code className="text-muted-foreground mt-0.5 block truncate" title={query.text}>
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
                    <span className="text-muted-foreground shrink-0">not run (budget)</span>
                  )}
                </li>
              );
            })}
        </ul>
      </CardContent>
    </Card>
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
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldQuestion className="text-muted-foreground size-4" aria-hidden /> Operator feedback
          <span className="text-muted-foreground text-xs font-normal">R14</span>
        </CardTitle>
        <CardDescription>
          Stored as a fact. A correction breaks ties in later cases of the same failure class — never this
          case, never over mechanism · {a.preferencesAvailable} available from other cases
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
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
                Correct: this was the cause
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
      </CardContent>
    </Card>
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
    <section className="space-y-3">
      <div className="flex items-baseline justify-between px-1">
        <h2 className="eyebrow flex items-center gap-1.5">
          <Scale className="size-3" aria-hidden /> Calibration
        </h2>
        {cal.data && <span className="text-muted-foreground text-[11px]">{cal.data.judged} judged</span>}
      </div>
      <div className="bg-card card-edge rounded-xl border p-4">
        {cal.isLoading && <Skeleton className="h-16 w-full" />}
        {cal.data && (
          <dl className="space-y-2.5 text-[13px]">
            {rows.map(([label, r]) => (
              <div key={label} className="flex items-baseline justify-between gap-3">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="text-right tabular-nums">
                  {!r || r.value === null ? (
                    <span className="text-muted-foreground text-xs">not judged yet</span>
                  ) : (
                    <>
                      <b>{pct(r.value)}</b>{" "}
                      <span className="text-muted-foreground text-xs">
                        {r.numerator}/{r.denominator}
                      </span>
                    </>
                  )}
                </dd>
              </div>
            ))}
          </dl>
        )}
        <p className="text-muted-foreground mt-3 border-t pt-3 text-[11px]">
          From operator verdicts and re-run queries — no answer key
        </p>
      </div>
    </section>
  );
}
