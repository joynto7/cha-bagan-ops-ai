import { useQuery } from "@tanstack/react-query";
import { CircleCheck, CircleHelp, CircleX, FileSearch } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { api, type Attribution, type IncidentRecord } from "@/lib/api";
import { bst } from "@/lib/format";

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
    <pre className="animate-rise bg-secondary/50 scroll-thin mt-1 ml-6 max-h-56 overflow-auto rounded-lg border p-2.5 text-[11px] leading-snug">
      {JSON.stringify(q.data.record, null, 2)}
    </pre>
  );
}

const ROLE_LABEL = {
  distinguishing: "distinguishing",
  leading: "leading indicator",
  supporting: "supporting",
};

function Outcome({ a }: { a: Attribution }) {
  if (a.outcome === "attributed")
    return (
      <Badge variant="outline" className="bg-ok/10 border-ok/40 text-ok-ink h-6 gap-1 px-2.5 font-semibold">
        <CircleCheck className="size-3" aria-hidden /> caused by
      </Badge>
    );
  if (a.outcome === "needs_review")
    return (
      <Badge
        variant="outline"
        className="bg-sev-3/15 border-sev-3/60 text-warn-ink h-6 gap-1 px-2.5 font-semibold"
      >
        <CircleHelp className="size-3" aria-hidden /> correlated with — review requested
      </Badge>
    );
  return (
    <Badge
      variant="outline"
      className="bg-sev-1/10 border-sev-1/40 text-bad-ink h-6 gap-1 px-2.5 font-semibold"
    >
      <CircleX className="size-3" aria-hidden /> attribution declined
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
          Attribution <Outcome a={a} />
          <span className="text-muted-foreground text-xs font-normal">
            mode <code>{a.failureMode}</code>
            {a.flags.length > 0 && <> · flags {a.flags.join(", ")}</>}
          </span>
        </CardTitle>
        <CardDescription>{a.mechanism ?? "No mechanism matched the observed proxy flags."}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5 text-sm">
        {c && (
          <div className="bg-secondary/40 rounded-xl border p-4">
            <div className="font-semibold">
              {c.objectKind}/{c.objectName}
            </div>
            <div className="text-muted-foreground font-mono text-xs">{c.field}</div>
            <div className="mt-3 flex flex-wrap items-center gap-2 font-mono">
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
            <dl className="mt-4 grid grid-cols-[7rem_1fr] gap-x-3 gap-y-1.5 border-t pt-3 text-xs">
              <dt className="text-muted-foreground">change event</dt>
              <dd>
                {c.change.commitSha ? (
                  <>
                    commit <code>{c.change.commitSha}</code>
                  </>
                ) : (
                  c.change.revisionId
                )}{" "}
                · {c.change.repository}/{c.change.path}
              </dd>
              <dt className="text-muted-foreground">message</dt>
              <dd className="italic">“{c.change.message}”</dd>
              <dt className="text-muted-foreground">author</dt>
              <dd>{c.change.author}</dd>
              <dt className="text-muted-foreground">merged by</dt>
              <dd>{c.change.merger ?? "—"}</dd>
              <dt className="text-muted-foreground">committed</dt>
              <dd>{bst(c.change.committedAt)}</dd>
              <dt className="text-muted-foreground">merged</dt>
              <dd>{c.change.mergedAt ? bst(c.change.mergedAt) : "—"}</dd>
              <dt className="text-muted-foreground">synced</dt>
              <dd>{c.change.syncedAt ? bst(c.change.syncedAt) : "—"}</dd>
            </dl>
            {a.related.length > 0 && (
              <p className="text-muted-foreground mt-2 text-xs">
                Same change also set:{" "}
                {a.related.map((r) => `${r.field} ${r.previousValue} → ${r.currentValue}`).join("; ")}
              </p>
            )}
          </div>
        )}

        {a.distinguishingMetric && (
          <p className="text-xs">
            Distinguishing metric <code>{a.distinguishingMetric}</code>
            {a.leadingIndicator && (
              <>
                {" "}
                · leading indicator <code>{a.leadingIndicator}</code>
              </>
            )}
          </p>
        )}

        {a.evidence.length > 0 && (
          <div>
            <h3 className="text-muted-foreground mb-1.5 text-[11px] font-semibold tracking-wide uppercase">
              Evidence
            </h3>
            <ul className="space-y-1">
              {a.evidence.map((e) => (
                <li key={`${e.kind}-${e.id}`}>
                  <button
                    type="button"
                    className="hover:bg-accent aria-expanded:bg-accent flex w-full cursor-pointer items-start gap-2 rounded-lg px-1.5 py-1 text-left text-xs transition-colors duration-200"
                    onClick={() => setOpen(open === e.id ? null : e.id)}
                    aria-expanded={open === e.id}
                  >
                    <FileSearch className="text-primary mt-0.5 size-3.5 shrink-0" aria-hidden />
                    <span>
                      <Badge variant="secondary" className="mr-1 px-1 py-0 text-[10px]">
                        {e.kind}
                      </Badge>
                      <code className="decoration-primary/40 underline underline-offset-2">{e.id}</code>{" "}
                      <span className="text-muted-foreground">({ROLE_LABEL[e.role]})</span> {e.summary}
                    </span>
                  </button>
                  {open === e.id && (
                    <EvidenceRecord scenario={incident.scenarioId} reading={incident.reading} id={e.id} />
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        {a.ruledOut.length > 0 && (
          <div>
            <h3 className="text-muted-foreground mb-1.5 text-[11px] font-semibold tracking-wide uppercase">
              Ruled out
            </h3>
            <ul className="space-y-1 text-xs">
              {a.ruledOut.map((r) => (
                <li key={r.alternative} className="flex gap-2">
                  <CircleX className="mt-0.5 size-3.5 shrink-0 text-[#a3a3a3]" aria-hidden />
                  <span>
                    <span className="font-medium">{r.alternative}</span> — {r.reason}
                    {r.evidence.length > 0 && (
                      <span className="text-muted-foreground"> ({r.evidence.join(", ")})</span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {a.missingEvidence.length > 0 && (
          <div>
            <h3 className="text-muted-foreground mb-1.5 text-[11px] font-semibold tracking-wide uppercase">
              Missing evidence
            </h3>
            <ul className="list-disc space-y-0.5 pl-5 text-xs">
              {a.missingEvidence.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 border-t pt-4">
          {incident.decision ? (
            <p className="bg-primary/[0.07] rounded-lg px-3 py-1.5 text-xs">
              Human decision: <span className="text-primary font-semibold">{incident.decision.decision}</span>{" "}
              by {incident.decision.actor.role} at {bst(incident.decision.at)}
            </p>
          ) : awaiting ? (
            <>
              <p className="text-muted-foreground mr-auto text-xs">
                Generated by the pipeline — not a confirmed cause until a human confirms it.
              </p>
              <Button size="sm" disabled={busy} onClick={onConfirm}>
                Confirm cause
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => onDecline("operator wants more evidence before acting")}
              >
                Decline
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
