import { CheckCircle2, CircleDashed, CircleX, Undo2 } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import type { ActionRecord, IncidentRecord, VerificationRecord } from "@/lib/api";
import { bst, count, pct, seconds } from "@/lib/format";

const level = (l: string) => l.replace(/_/g, " ");

function StepIcon({ status }: { status: string }) {
  if (status === "done") return <CheckCircle2 className="size-3.5 text-[#0aac23]" aria-label="done" />;
  if (status === "compensated") return <Undo2 className="size-3.5 text-[#f18a59]" aria-label="compensated" />;
  return <CircleX className="size-3.5 text-[#e2422f]" aria-label="failed" />;
}

function ActionBlock({ a }: { a: ActionRecord }) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium">{level(a.level)}</span>
        <Badge variant="outline">{a.channel}</Badge>
        <Badge
          variant={a.status === "failed" ? "destructive" : a.status === "applied" ? "default" : "secondary"}
        >
          {a.status}
        </Badge>
        <span className="text-muted-foreground text-xs">
          requested by {a.requestedBy.id} ({a.requestedBy.role}) · {bst(a.requestedAt)} · key{" "}
          <code>{a.idempotencyKey.slice(0, 8)}</code>
        </span>
      </div>
      {a.edit && (
        <p className="text-xs">
          Edited by <b>{a.edit.by.id}</b> ({a.edit.by.role}) before approval: {a.edit.field ?? "value"}{" "}
          {a.edit.from ?? "-"} → <b>{a.edit.to}</b> — “{a.edit.reason}”
        </p>
      )}
      {a.approval && (
        <p className="text-xs">
          Approved by <b>{a.approval.actor.id}</b> ({a.approval.actor.role}): “{a.approval.note}”
        </p>
      )}
      <details className="text-xs">
        <summary className="text-muted-foreground cursor-pointer">
          Safety gate — {a.gate.trail.length} links passed
        </summary>
        <ol className="mt-1 list-decimal space-y-0.5 pl-5">
          {a.gate.trail.map((s) => (
            <li key={s.link}>
              <b>{s.link.replace(/_/g, " ")}</b>: {s.detail}
            </li>
          ))}
        </ol>
      </details>
      {a.status === "queued" ? (
        <p className="text-muted-foreground flex items-center gap-1 text-xs">
          <CircleDashed className="size-3.5 animate-spin" aria-hidden /> queued in the outbox — the worker
          applies it
        </p>
      ) : (
        a.outcome && (
          <ol className="space-y-1 text-xs" aria-label="saga steps">
            {a.outcome.steps.map((s, i) => (
              <li key={`${s.name}-${i}`} className="flex items-start gap-1.5">
                <StepIcon status={s.status} />
                <span>
                  <b>{s.name.replace(/_/g, " ")}</b> — {s.detail}
                </span>
              </li>
            ))}
          </ol>
        )
      )}
    </div>
  );
}

function Check({ ok, label, detail }: { ok: boolean; label: string; detail: string }) {
  return (
    <div className="rounded-md border p-3">
      <div className="flex items-center gap-1.5 text-sm font-medium">
        {ok ? (
          <CheckCircle2 className="size-4 text-[#0aac23]" aria-hidden />
        ) : (
          <CircleX className="size-4 text-[#e2422f]" aria-hidden />
        )}
        {label}: {ok ? "yes" : "no"}
      </div>
      <p className="text-muted-foreground mt-1 text-xs">{detail}</p>
    </div>
  );
}

function VerificationBlock({ v }: { v: VerificationRecord }) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium">Verification</span>
        <Badge variant={v.outcome === "recovered" ? "default" : "destructive"}>{level(v.outcome)}</Badge>
        <span className="text-muted-foreground text-xs">{bst(v.at)}</span>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <Check ok={v.causeRemoved.value} label="Cause removed" detail={v.causeRemoved.detail} />
        <Check
          ok={v.symptomResolved.value}
          label="Symptom resolved"
          detail={`${v.symptomResolved.detail} (held ${seconds(v.symptomResolved.heldSeconds)} of ${seconds(v.symptomResolved.requiredSeconds)})`}
        />
      </div>
      <div className="flex gap-1" aria-label="post-action indicator by bucket">
        {v.symptomResolved.buckets.map((b) => (
          <div
            key={b.start}
            title={`${bst(b.start)}: SLI ${pct(b.sli, 3)} · ${count(b.failed)} failed of ${count(b.total)}`}
            className={`h-6 flex-1 rounded-sm ${b.meets ? "bg-[#0aac23]/70" : "bg-[#e2422f]/70"}`}
          />
        ))}
      </div>
      <p className="text-xs">{v.statement}</p>
    </div>
  );
}

/** Execution, verification and closure: what ran, how, and whether it actually recovered. */
export function ExecutionCard({
  incident,
  busy,
  onClose,
}: {
  incident: IncidentRecord;
  busy: boolean;
  onClose: (note: string) => void;
}) {
  const [note, setNote] = useState("Indicator recovered and held; closing.");
  const exec = incident.execution;
  if (!exec || (exec.actions.length === 0 && !exec.closure)) return null;
  const recovered = exec.verifications.some((v) => v.outcome === "recovered");
  const canClose = incident.status === "VERIFYING" && recovered && !exec.closure;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Execution &amp; verification</CardTitle>
        <CardDescription>
          Applied by the worker through the simulated cluster (labelled simulated). Cause removed and symptom
          resolved are checked separately.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {exec.actions.map((a) => (
          <div key={a.id} className="space-y-3">
            <ActionBlock a={a} />
            {exec.verifications
              .filter((v) => v.actionKey === a.idempotencyKey)
              .map((v) => (
                <VerificationBlock key={v.id} v={v} />
              ))}
            <Separator />
          </div>
        ))}
        {exec.closure ? (
          <div className="space-y-1 text-sm">
            <p>
              <b>Resolved</b> by {exec.closure.actor.id} ({exec.closure.actor.role}) · {bst(exec.closure.at)}{" "}
              — “{exec.closure.note}”
            </p>
            <p className="text-xs">Error budget: {exec.closure.budget.statement}</p>
          </div>
        ) : (
          canClose && (
            <div className="flex flex-wrap items-center gap-2">
              <input
                aria-label="closure note"
                className="border-input h-8 min-w-64 flex-1 rounded-md border bg-transparent px-2 text-sm"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
              <Button size="sm" disabled={busy || !note.trim()} onClick={() => onClose(note)}>
                <CheckCircle2 aria-hidden /> Close incident
              </Button>
            </div>
          )
        )}
      </CardContent>
    </Card>
  );
}
