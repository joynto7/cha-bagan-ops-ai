import { CheckCircle2, CircleDashed, CircleX, Undo2 } from "lucide-react";
import { CheckMark } from "@/components/check-mark";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import type { ActionRecord, IncidentRecord, VerificationRecord } from "@/lib/api";
import { bst, count, pct, seconds } from "@/lib/format";

const level = (l: string) => l.replace(/_/g, " ");

function StepIcon({ status }: { status: string }) {
  if (status === "done")
    return <CheckMark ring role="img" className="text-ok-ink size-3.5 shrink-0" aria-label="done" />;
  if (status === "compensated")
    return <Undo2 className="text-warn-ink size-3.5 shrink-0" aria-label="compensated" />;
  return <CircleX className="text-bad-ink size-3.5 shrink-0" aria-label="failed" />;
}

function ActionBlock({ a }: { a: ActionRecord }) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-semibold capitalize">{level(a.level)}</span>
        <Badge variant="outline">{a.channel}</Badge>
        <Badge
          variant={a.status === "failed" ? "destructive" : a.status === "applied" ? "default" : "secondary"}
        >
          {a.status}
        </Badge>
        <span className="text-muted-foreground text-xs">
          {a.requestedBy.id} ({a.requestedBy.role}) · {bst(a.requestedAt)} · key{" "}
          <code>{a.idempotencyKey.slice(0, 8)}</code>
        </span>
      </div>
      {a.edit && (
        <p className="bg-sev-3/[0.12] rounded-lg px-3 py-1.5 text-xs">
          Edited by <b>{a.edit.by.id}</b> ({a.edit.by.role}) before approval: {a.edit.field ?? "value"}{" "}
          {a.edit.from ?? "-"} → <b>{a.edit.to}</b> — “{a.edit.reason}”
        </p>
      )}
      {a.approval && (
        <p className="bg-ok/[0.08] rounded-lg px-3 py-1.5 text-xs">
          Approved by <b>{a.approval.actor.id}</b> ({a.approval.actor.role}): “{a.approval.note}”
        </p>
      )}
      <details className="text-xs">
        <summary className="text-muted-foreground cursor-pointer">
          Safety gate · {a.gate.trail.length} links passed
        </summary>
        <ol className="mt-1.5 list-decimal space-y-0.5 pl-5">
          {a.gate.trail.map((s) => (
            <li key={s.link}>
              <b>{s.link.replace(/_/g, " ")}</b>: {s.detail}
            </li>
          ))}
        </ol>
      </details>
      {a.status === "queued" ? (
        <p className="text-muted-foreground flex items-center gap-1 text-xs">
          <CircleDashed className="text-primary size-3.5 animate-spin" aria-hidden /> Queued in the outbox —
          the worker will apply it
        </p>
      ) : (
        a.outcome && (
          <ol className="space-y-1 text-xs" aria-label="saga steps">
            {a.outcome.steps.map((s, i) => (
              <li
                key={`${s.name}-${i}`}
                className="animate-rise flex items-start gap-1.5"
                style={{ animationDelay: `${i * 60}ms` }}
              >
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
    <div
      className={`rounded-xl border p-3.5 ${ok ? "border-ok/25 bg-ok/[0.05]" : "border-sev-1/25 bg-sev-1/[0.05]"}`}
    >
      <div className="flex items-center gap-1.5 text-sm font-semibold">
        {ok ? (
          <CheckMark ring className="text-ok-ink size-4 shrink-0" aria-hidden />
        ) : (
          <CircleX className="text-bad-ink size-4" aria-hidden />
        )}
        {label}
        <span className={`ml-auto text-xs ${ok ? "text-ok-ink" : "text-bad-ink"}`}>{ok ? "yes" : "no"}</span>
      </div>
      <p className="text-muted-foreground mt-1 text-xs">{detail}</p>
    </div>
  );
}

function VerificationBlock({ v }: { v: VerificationRecord }) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-semibold">Verification</span>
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
      <div
        className="flex h-7 items-end gap-1"
        role="img"
        aria-label={`post-action indicator by bucket: ${v.symptomResolved.buckets.filter((b) => b.meets).length} of ${v.symptomResolved.buckets.length} buckets met the SLO`}
      >
        {v.symptomResolved.buckets.map((b, i) => (
          <div
            key={b.start}
            title={`${bst(b.start)}: SLI ${pct(b.sli, 3)} · ${count(b.failed)} failed of ${count(b.total)} · ${b.meets ? "met" : "missed"}`}
            className={`animate-grow-y h-full flex-1 origin-bottom rounded-md ${b.meets ? "bg-ok/75" : "bg-sev-1/80 stripe-fail"}`}
            style={{ animationDelay: `${Math.min(i, 20) * 25}ms` }}
          />
        ))}
      </div>
      <div className="text-muted-foreground flex gap-4 text-[11px]" aria-hidden>
        <span className="inline-flex items-center gap-1.5">
          <span className="bg-ok/75 size-2.5 rounded-sm" /> met the SLO
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="bg-sev-1/80 stripe-fail size-2.5 rounded-sm" /> missed
        </span>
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
          Applied by the worker on the simulated cluster · cause and symptom verified separately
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
          <div className="border-ok/30 bg-ok/[0.06] animate-rise space-y-1 rounded-xl border p-3 text-sm">
            <p>
              <CheckMark
                ring
                className="text-ok-ink mr-1 inline size-4 align-[-3px]"
                delay={150}
                aria-hidden
              />
              <b>Resolved</b> · {exec.closure.actor.id} ({exec.closure.actor.role}) · {bst(exec.closure.at)} —
              “{exec.closure.note}”
            </p>
            <p className="text-muted-foreground text-xs">Error budget · {exec.closure.budget.statement}</p>
          </div>
        ) : (
          canClose && (
            <div className="flex flex-wrap items-center gap-2">
              <input
                aria-label="closure note"
                className="border-input bg-card focus-visible:border-ring focus-visible:ring-ring/40 h-8 min-w-64 flex-1 rounded-lg border px-2.5 text-sm transition-shadow duration-200 outline-none focus-visible:ring-3"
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
