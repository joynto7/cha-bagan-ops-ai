import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  CircleCheck,
  CircleHelp,
  CircleX,
  FileText,
  GitCommitHorizontal,
  ScrollText,
  Waypoints,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { api, type Attribution, type IncidentRecord } from "@/lib/api";
import { bst, humanTimes } from "@/lib/format";

function EvidenceRecord({
  scenario,
  reading,
  id,
}: {
  scenario: string;
  reading: IncidentRecord["reading"];
  id: string;
}) {
  const q = useQuery({
    queryKey: ["evidence", scenario, reading, id],
    queryFn: () => api.evidence(scenario, id, reading),
  });
  if (q.isPending) return <p className="text-muted-foreground animate-pulse pl-6 text-xs">loading {id}…</p>;
  if (q.isError) return <p className="text-bad-ink pl-6 text-xs">{(q.error as Error).message}</p>;
  return (
    <pre className="animate-rise bg-surface scroll-thin mt-1.5 mb-1 ml-8 max-h-56 overflow-auto rounded-lg border p-3 font-mono text-[11px] leading-snug">
      {JSON.stringify(q.data.record, null, 2)}
    </pre>
  );
}

const ROLE_LABEL = {
  distinguishing: "distinguishing",
  leading: "leading",
  supporting: "supporting",
};

const KIND_ICON: Record<string, typeof FileText> = {
  metric: Activity,
  log: ScrollText,
  span: Waypoints,
  revision: GitCommitHorizontal,
};

function Outcome({ a }: { a: Attribution }) {
  if (a.outcome === "attributed")
    return (
      <Badge variant="outline" className="bg-ok/10 border-ok/40 text-ok-ink h-6 gap-1 px-2.5 font-semibold">
        <CircleCheck className="size-3" aria-hidden /> Caused by
      </Badge>
    );
  if (a.outcome === "needs_review")
    return (
      <Badge
        variant="outline"
        className="bg-sev-3/15 border-sev-3/60 text-warn-ink h-6 gap-1 px-2.5 font-semibold"
      >
        <CircleHelp className="size-3" aria-hidden /> Correlated · needs review
      </Badge>
    );
  return (
    <Badge
      variant="outline"
      className="bg-sev-1/10 border-sev-1/40 text-bad-ink h-6 gap-1 px-2.5 font-semibold"
    >
      <CircleX className="size-3" aria-hidden /> Declined
    </Badge>
  );
}

export function AttributionCard({
  incident,
  busy,
  onConfirm,
  onDecline,
}: {
  incident: IncidentRecord;
  busy: boolean;
  onConfirm: () => void;
  onDecline: (reason: string) => void;
}) {
  const a = incident.attribution;
  const [open, setOpen] = useState<string | null>(null);
  if (!a) return null;
  const c = a.cause;
  const awaiting = incident.status === "ATTRIBUTED" && !incident.decision;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          Root cause <Outcome a={a} />
          <span className="ml-auto flex flex-wrap items-center gap-1.5">
            <Chip label="mode">{a.failureMode}</Chip>
            {a.flags.length > 0 && <Chip label="flags">{a.flags.join(", ")}</Chip>}
          </span>
        </CardTitle>
        <CardDescription>{a.mechanism ?? "No mechanism matched the observed proxy flags."}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6 text-sm">
        {c && (
          <div className="bg-surface/60 overflow-hidden rounded-xl border">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-3 p-4">
              <div className="min-w-0">
                <div className="font-semibold">
                  {c.objectKind}/{c.objectName}
                </div>
                <div className="text-muted-foreground font-mono text-xs break-all">{c.field}</div>
              </div>
              <div className="ml-auto flex items-center gap-2 font-mono">
                <span className="bg-sev-1/10 text-bad-ink decoration-sev-1/60 rounded-md px-2.5 py-1 line-through">
                  {c.previousValue}
                </span>
                <span aria-hidden className="text-muted-foreground">
                  →
                </span>
                <span className="bg-measured/10 ring-measured/25 rounded-md px-2.5 py-1 font-semibold ring-1 ring-inset">
                  {c.currentValue}
                </span>
              </div>
            </div>
            <div className="space-y-3 border-t px-4 py-3 text-xs">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <GitCommitHorizontal className="text-muted-foreground size-3.5" aria-hidden />
                {c.change.commitSha ? (
                  <code className="font-semibold">{c.change.commitSha}</code>
                ) : (
                  c.change.revisionId
                )}
                <span className="text-muted-foreground break-all">
                  {c.change.repository}/{c.change.path}
                </span>
              </p>
              <p className="italic">“{c.change.message}”</p>
              <p className="text-muted-foreground">
                by <span className="text-foreground">{c.change.author}</span> · merged by{" "}
                <span className="text-foreground">{c.change.merger ?? "—"}</span>
              </p>
              <ol className="grid grid-cols-3 gap-2" aria-label="Change timeline">
                {(
                  [
                    ["Committed", c.change.committedAt],
                    ["Merged", c.change.mergedAt],
                    ["Synced", c.change.syncedAt],
                  ] as const
                ).map(([label, at]) => (
                  <li key={label} className="bg-card rounded-lg border px-2.5 py-2">
                    <div className="eyebrow">{label}</div>
                    <div className="mt-0.5 tabular-nums">{at ? bst(at) : "—"}</div>
                  </li>
                ))}
              </ol>
              {a.related.length > 0 && (
                <p className="text-muted-foreground">
                  Also set:{" "}
                  {a.related.map((r) => `${r.field} ${r.previousValue} → ${r.currentValue}`).join("; ")}
                </p>
              )}
            </div>
          </div>
        )}

        {a.distinguishingMetric && (
          <div className="flex flex-wrap gap-1.5 text-xs">
            <Chip label="distinguishing">{a.distinguishingMetric}</Chip>
            {a.leadingIndicator && <Chip label="leading">{a.leadingIndicator}</Chip>}
          </div>
        )}

        {a.evidence.length > 0 && (
          <section>
            <h3 className="eyebrow mb-2">Evidence · {a.evidence.length}</h3>
            <ul className="divide-y rounded-xl border">
              {a.evidence.map((e) => {
                const Icon = KIND_ICON[e.kind] ?? FileText;
                return (
                  <li key={`${e.kind}-${e.id}`}>
                    <button
                      type="button"
                      className="hover:bg-muted/50 aria-expanded:bg-muted/50 flex w-full cursor-pointer items-start gap-3 px-3 py-2.5 text-left text-xs transition-colors duration-150"
                      onClick={() => setOpen(open === e.id ? null : e.id)}
                      aria-expanded={open === e.id}
                      title={`${e.kind} · open the record`}
                    >
                      <Icon className="text-primary mt-0.5 size-3.5 shrink-0" aria-hidden />
                      <code className="text-foreground w-16 shrink-0 font-semibold">{e.id}</code>
                      <span className="min-w-0 flex-1">{humanTimes(e.summary)}</span>
                      <span
                        className={
                          e.role === "supporting"
                            ? "text-muted-foreground shrink-0 text-[10.5px]"
                            : "bg-primary/10 text-primary shrink-0 rounded px-1.5 py-px text-[10.5px] font-medium"
                        }
                      >
                        {ROLE_LABEL[e.role]}
                      </span>
                    </button>
                    {open === e.id && (
                      <EvidenceRecord scenario={incident.scenarioId} reading={incident.reading} id={e.id} />
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {a.ruledOut.length > 0 && (
          <section>
            <h3 className="eyebrow mb-2">Ruled out</h3>
            <ul className="space-y-1.5 text-xs">
              {a.ruledOut.map((r) => (
                <li key={r.alternative} className="flex gap-2">
                  <CircleX className="text-neutral-mark mt-0.5 size-3.5 shrink-0" aria-hidden />
                  <span>
                    <span className="font-medium">{r.alternative}</span>
                    <span className="text-muted-foreground"> — {r.reason}</span>
                    {r.evidence.length > 0 && (
                      <span className="text-muted-foreground"> ({r.evidence.join(", ")})</span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {a.missingEvidence.length > 0 && (
          <section>
            <h3 className="eyebrow mb-2">Missing evidence</h3>
            <ul className="list-disc space-y-0.5 pl-5 text-xs">
              {a.missingEvidence.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          </section>
        )}

        <div className="flex flex-wrap items-center gap-2 border-t pt-4">
          {incident.decision ? (
            <p className="flex items-center gap-2 text-xs">
              <CircleCheck className="text-ok-ink size-4" aria-hidden />
              <span className="text-foreground font-semibold capitalize">{incident.decision.decision}</span>
              <span className="text-muted-foreground">
                · {incident.decision.actor.role} · {bst(incident.decision.at)}
              </span>
            </p>
          ) : awaiting ? (
            <>
              <p className="text-muted-foreground mr-auto text-xs">
                Pipeline finding — unconfirmed until a human confirms it.
              </p>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => onDecline("operator wants more evidence before acting")}
              >
                Decline
              </Button>
              <Button size="sm" disabled={busy} onClick={onConfirm}>
                Confirm cause
              </Button>
            </>
          ) : (
            <p className="text-muted-foreground text-xs">Waiting for a reviewer to supply the cause.</p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function Chip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="bg-surface inline-flex h-6 items-center gap-1.5 rounded-md border px-2 text-[11px] font-normal">
      <span className="text-muted-foreground">{label}</span>
      <code className="text-foreground">{children}</code>
    </span>
  );
}
