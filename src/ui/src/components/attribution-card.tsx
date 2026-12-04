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
  if (q.isPending) return <p className="text-muted-foreground text-xs">loading {id}…</p>;
  if (q.isError) return <p className="text-xs text-[#dc3c3d]">{(q.error as Error).message}</p>;
  return (
    <pre className="bg-muted max-h-56 overflow-auto rounded p-2 text-[11px] leading-snug">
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
      <Badge variant="outline" className="gap-1 border-[#0aac23] text-[#0aac23]">
        <CircleCheck className="size-3" aria-hidden /> caused by
      </Badge>
    );
  if (a.outcome === "needs_review")
    return (
      <Badge variant="outline" className="gap-1 border-[#fbb315]">
        <CircleHelp className="size-3" aria-hidden /> correlated with — review requested
      </Badge>
    );
  return (
    <Badge variant="outline" className="gap-1 border-[#dc3c3d] text-[#dc3c3d]">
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
          <div className="rounded-md border p-3">
            <div className="font-medium">
              {c.objectKind}/{c.objectName}
            </div>
            <div className="text-muted-foreground font-mono text-xs">{c.field}</div>
            <div className="mt-2 flex items-center gap-2 font-mono">
              <span className="rounded bg-[#dc3c3d]/10 px-2 py-0.5 line-through decoration-[#dc3c3d]/60">
                {c.previousValue}
              </span>
              <span aria-hidden>→</span>
              <span className="rounded bg-[#257de0]/10 px-2 py-0.5 font-semibold">{c.currentValue}</span>
            </div>
            <dl className="mt-3 grid grid-cols-[7rem_1fr] gap-x-3 gap-y-1 text-xs">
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
            <h3 className="mb-1 text-xs font-medium uppercase tracking-wide">Evidence</h3>
            <ul className="space-y-1">
              {a.evidence.map((e) => (
                <li key={`${e.kind}-${e.id}`}>
                  <button
                    type="button"
                    className="hover:bg-muted flex w-full items-start gap-2 rounded px-1 py-0.5 text-left text-xs"
                    onClick={() => setOpen(open === e.id ? null : e.id)}
                    aria-expanded={open === e.id}
                  >
                    <FileSearch className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                    <span>
                      <Badge variant="secondary" className="mr-1 px-1 py-0 text-[10px]">
                        {e.kind}
                      </Badge>
                      <code className="underline">{e.id}</code>{" "}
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
            <h3 className="mb-1 text-xs font-medium uppercase tracking-wide">Ruled out</h3>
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
            <h3 className="mb-1 text-xs font-medium uppercase tracking-wide">Missing evidence</h3>
            <ul className="list-disc space-y-0.5 pl-5 text-xs">
              {a.missingEvidence.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 border-t pt-3">
          {incident.decision ? (
            <p className="text-xs">
              Human decision: <span className="font-medium">{incident.decision.decision}</span> by{" "}
              {incident.decision.actor.role} at {bst(incident.decision.at)}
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
