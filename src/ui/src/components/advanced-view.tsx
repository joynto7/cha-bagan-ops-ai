import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, FileText, GitBranch, Network, Scale, ShieldQuestion } from "lucide-react";
import { useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api, ApiFailure, pirHref, queryHref, type AnalysisView, type FeedbackVerdict } from "@/lib/api";
import { cn } from "@/lib/utils";

const OUTCOME: Record<string, { label: string; tone: "default" | "secondary" | "destructive" | "outline" }> =
  {
    attributed: { label: "Attributed · caused by", tone: "default" },
    dependency: { label: "Upstream dependency", tone: "default" },
    needs_review: { label: "Needs review · correlated with", tone: "secondary" },
    insufficient_evidence: { label: "Insufficient evidence", tone: "destructive" },
    no_failures: { label: "No failures to attribute", tone: "outline" },
  };
const pct = (x: number) => `${(x * 100).toFixed(x < 0.1 && x > 0 ? 1 : 0)}%`;
const bst = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", {
    timeZone: "Asia/Dhaka",
    hour12: false,
    dateStyle: "short",
    timeStyle: "short",
  }) + " BST";

export function AdvancedView() {
  const cases = useQuery({ queryKey: ["advanced"], queryFn: api.advancedCases });
  const [selected, setSelected] = useState<string>("I");
  const analysis = useQuery({ queryKey: ["analysis", selected], queryFn: () => api.analysis(selected) });
  const base = cases.data?.cases.filter((c) => !c.variantOf) ?? [];
  const variants = cases.data?.cases.filter((c) => c.variantOf) ?? [];

  return (
    <div className="grid gap-6 lg:grid-cols-[18rem_1fr]">
      <aside className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle>Advanced scenarios</CardTitle>
            <CardDescription>Simulated fixtures · I–P and R10 variants</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {cases.isLoading && <Skeleton className="h-40 w-full" />}
            <CaseList items={base} selected={selected} onSelect={setSelected} />
            {variants.length > 0 && (
              <p className="text-muted-foreground pt-2 text-xs font-medium uppercase">Variants</p>
            )}
            <CaseList items={variants} selected={selected} onSelect={setSelected} />
          </CardContent>
        </Card>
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
        {analysis.data && <Analysis a={analysis.data} />}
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
    <div className="space-y-1">
      {items.map((c) => (
        <button
          key={c.id}
          type="button"
          onClick={() => onSelect(c.id)}
          className={cn(
            "hover:bg-muted flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm",
            selected === c.id && "bg-muted font-medium",
          )}
        >
          <span className="bg-secondary grid h-6 min-w-6 shrink-0 place-items-center rounded px-1 text-[10px] font-semibold">
            {c.id.replace(/^V-/, "")}
          </span>
          <span className="line-clamp-2">{c.title}</span>
        </button>
      ))}
    </div>
  );
}

function Analysis({ a }: { a: AnalysisView }) {
  const at = a.attribution;
  const o = OUTCOME[at.outcome] ?? { label: at.outcome, tone: "outline" as const };
  const ranked = at.candidates.filter((c) => c.rank !== null);
  const ruled = at.candidates.filter((c) => c.rank === null);
  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-3">
            Case {a.caseId} <Badge variant={o.tone}>{o.label}</Badge>
            {a.variantOf && <Badge variant="outline">variant of {a.variantOf}</Badge>}
            <Button asChild size="sm" variant="outline" className="ml-auto">
              <a href={pirHref(a.caseId)} target="_blank" rel="noreferrer">
                <FileText aria-hidden /> Post-incident review
              </a>
            </Button>
          </CardTitle>
          <CardDescription>
            {a.title} · window {bst(a.window.start)} – {bst(a.window.end)}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p className="leading-relaxed">{at.statement}</p>
          {at.discriminator && (
            <p className="bg-muted rounded-md p-3">
              <span className="font-medium">Discriminator: </span>
              {at.discriminator}
            </p>
          )}
          {at.exonerated.map((e) => (
            <p key={e} className="text-muted-foreground">
              ✓ {e}
            </p>
          ))}
          {at.missing.length > 0 && (
            <div>
              <p className="font-medium">Missing / gaps</p>
              <ul className="text-muted-foreground list-disc pl-5">
                {at.missing.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            </div>
          )}
        </CardContent>
      </Card>

      {a.classification.groups.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>5xx / 429 by response_flags × reporter</CardTitle>
            <CardDescription>
              {a.classification.total.toLocaleString()} failing responses · onset{" "}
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
                    <TableCell className="align-top">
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
                    <TableCell className="align-top text-xs">
                      {g.source} → {g.destination}
                      <br />
                      <span className="text-muted-foreground">
                        {g.route} · {g.protocol}
                      </span>
                    </TableCell>
                    <TableCell className="align-top tabular-nums">
                      {g.status}
                      {g.grpcStatus !== null && (
                        <span className="text-muted-foreground"> (grpc {g.grpcStatus})</span>
                      )}{" "}
                      · <code>{g.flags}</code>
                    </TableCell>
                    <TableCell className="align-top">{g.reporters.join(" + ")}</TableCell>
                    <TableCell className="text-right align-top tabular-nums">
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
            <CardTitle className="flex items-center gap-2">
              <GitBranch className="size-4" aria-hidden /> Change candidates — ranked by mechanism, not
              recency
            </CardTitle>
            <CardDescription>
              Sources searched:{" "}
              {at.sourcesSearched
                .map((s) => `${s.source} (${s.events} event${s.events === 1 ? "" : "s"})`)
                .join(" · ")}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {[...ranked, ...ruled].map((c) => (
              <div
                key={c.change.id}
                className={cn("rounded-md border p-3 text-sm", c.rank === 1 && "border-foreground")}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Badge
                    variant={
                      c.verdict === "fits"
                        ? "default"
                        : c.verdict === "unverifiable"
                          ? "destructive"
                          : "outline"
                    }
                  >
                    {c.rank ? `#${c.rank}` : c.verdict.replace("_", " ")}
                  </Badge>
                  <span className="font-medium">
                    {c.change.objectKind}/{c.change.objectName}
                  </span>
                  <code className="text-xs">
                    {c.change.field ?? "(unreadable)"} {c.change.from ?? "?"} → {c.change.to ?? "?"}
                  </code>
                  {c.share > 0 && (
                    <span className="ml-auto text-xs tabular-nums">explains {pct(c.share)}</span>
                  )}
                </div>
                <p className="text-muted-foreground mt-1 text-xs">
                  {c.events.map((e) => `${e.source} ${bst(e.at)}`).join(" → ")}
                  {c.leadMinutes !== null && ` · ${c.leadMinutes} min before onset`}
                  {c.family && ` · family ${c.family}`}
                </p>
                <ul className="mt-1 list-disc pl-5 text-xs">
                  {c.reasons.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                  {c.learned.map((l) => (
                    <li key={l.preferenceId} className="font-medium">
                      {l.note}
                    </li>
                  ))}
                </ul>
                <p className="text-muted-foreground mt-1 text-xs">
                  {[
                    c.actors.author && `author ${c.actors.author.name} (${c.actors.author.kind})`,
                    c.actors.coAuthors.length > 0 &&
                      `co-authors ${c.actors.coAuthors.map((x) => x.name).join(", ")}`,
                    c.actors.merger && `merged by ${c.actors.merger.name}`,
                    c.actors.appliedBy &&
                      `applied by ${c.actors.appliedBy.name} (${c.actors.appliedBy.kind})`,
                    c.actors.responsible && `accountable: ${c.actors.responsible.name}`,
                    c.emergency && `emergency · change record ${c.emergency.changeRecord}`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                {c.actors.ambiguity && <p className="mt-1 text-xs text-amber-700">⚠ {c.actors.ambiguity}</p>}
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {at.dependency && (
        <Alert>
          <AlertTitle>Upstream dependency named</AlertTitle>
          <AlertDescription>{at.dependency.detail}</AlertDescription>
        </Alert>
      )}
      {a.storm && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Network className="size-4" aria-hidden /> Alert storm → one incident
            </CardTitle>
            <CardDescription>{a.storm.reading}</CardDescription>
          </CardHeader>
          <CardContent className="text-xs">
            <p className="mb-2">
              Cause: <span className="font-medium">{a.storm.cause ?? "none"}</span> · explains{" "}
              {a.storm.explained} of {a.storm.alertCount} alerts within {a.storm.spanSeconds}s
            </p>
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
                    <TableCell>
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
        <CardTitle>Evidence by query · joins · gaps</CardTitle>
        <CardDescription>
          Query budget {c.budget.executed}/{c.budget.max} run
          {c.budget.skipped > 0 && ` · ${c.budget.skipped} skipped`} · every link opens the exact query
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <div className="grid gap-2 sm:grid-cols-4">
          {c.joins.map((j) => (
            <div key={j.key} className="rounded-md border p-2">
              <p className="text-muted-foreground text-xs">{j.key.replace("_", "-")}</p>
              <p className="font-semibold tabular-nums">
                {j.joined}/{j.attempted}
              </p>
            </div>
          ))}
        </div>
        {c.orphans.map((o) => (
          <p key={`${o.caller}-${o.callee}`} className="bg-muted rounded-md p-2 text-xs">
            {o.reading}
          </p>
        ))}
        {c.gaps.length > 0 && (
          <ul className="list-disc pl-5 text-xs text-amber-700">
            {c.gaps.map((g) => (
              <li key={g}>{g}</li>
            ))}
          </ul>
        )}
        <ul className="space-y-1">
          {c.evidence
            .filter((e) => e.queryId)
            .map((e) => {
              const query = q.get(e.queryId!)!;
              return (
                <li key={e.id} className="flex items-start gap-2 text-xs">
                  <Badge variant="outline" className="shrink-0">
                    {query.language}
                  </Badge>
                  <span className="min-w-0 flex-1">
                    {e.summary}
                    <code className="text-muted-foreground block truncate">{query.text}</code>
                  </span>
                  {query.executed ? (
                    <a
                      className="text-primary inline-flex shrink-0 items-center gap-1 underline"
                      href={queryHref(a.caseId, query.language, query.text)}
                      target="_blank"
                      rel="noreferrer"
                    >
                      open <ExternalLink className="size-3" aria-hidden />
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
          <ShieldQuestion className="size-4" aria-hidden /> Operator feedback (R14)
        </CardTitle>
        <CardDescription>
          Recorded as a fact; a correction becomes a tie-breaker for later cases with the same failure class
          (never for this case, never over mechanism). {a.preferencesAvailable} correction(s) from other cases
          available.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <input
          className="border-input w-full rounded-md border bg-transparent px-3 py-1.5 text-sm"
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
                <SelectTrigger className="w-72" aria-label="Actual cause">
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
          <ul className="text-muted-foreground list-disc pl-5 text-xs">
            {a.feedback.map((f) => (
              <li key={f.id}>
                {bst(f.at)} · {f.actor} · {f.verdict}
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
  const rate = (r?: { value: number | null; numerator: number; denominator: number }) =>
    !r || r.value === null ? "not judged yet" : `${pct(r.value)} (${r.numerator}/${r.denominator})`;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Scale className="size-4" aria-hidden /> Calibration
        </CardTitle>
        <CardDescription>From operator verdicts and re-run evidence queries — no answer key</CardDescription>
      </CardHeader>
      <CardContent className="space-y-1 text-sm">
        {cal.isLoading && <Skeleton className="h-16 w-full" />}
        {cal.data && (
          <>
            <p>
              Attribution precision:{" "}
              <span className="font-semibold">{rate(cal.data.attributionPrecision)}</span>
            </p>
            <p>
              Correct abstention: <span className="font-semibold">{rate(cal.data.correctAbstention)}</span>
            </p>
            <p>
              Evidence-path validity:{" "}
              <span className="font-semibold">{rate(cal.data.evidencePathValidity)}</span>
            </p>
            <p className="text-muted-foreground text-xs">{cal.data.judged} case(s) judged</p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
