import { CheckCircle2, CircleDashed, CircleX, Rocket, Undo2 } from "lucide-react";
import { useState } from "react";
import { CheckMark } from "@/components/check-mark";
import { Pill, Section, type Tone } from "@/components/panel";
import { Button } from "@/components/ui/button";
import type { ActionRecord, IncidentRecord, VerificationRecord } from "@/lib/api";
import { bst, count, pct, seconds } from "@/lib/format";
import { cn } from "@/lib/utils";

const level = (l: string) => l.replace(/_/g, " ");
const ACTION_TONE: Record<ActionRecord["status"], Tone> = { queued: "info", applied: "ok", failed: "bad" };

function StepIcon({ status }: { status: string }) {
  if (status === "done")
    return <CheckMark ring role="img" className="text-ok-ink size-3.5 shrink-0" aria-label="done" />;
  if (status === "compensated")
    return <Undo2 className="text-warn-ink size-3.5 shrink-0" aria-label="compensated" />;
  return <CircleX className="text-bad-ink size-3.5 shrink-0" aria-label="failed" />;
}

function ActionBlock({ a }: { a: ActionRecord }) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold capitalize">{level(a.level)}</span>
        <Pill tone={ACTION_TONE[a.status]} pulse={a.status === "queued"}>
          {a.status}
        </Pill>
        <span className="bg-muted/60 text-muted-foreground rounded-md px-1.5 py-px text-[11px] font-medium">
          {a.channel}
        </span>
        <span className="text-muted-foreground text-xs sm:ml-auto">
          {a.requestedBy.id} ({a.requestedBy.role}) · {bst(a.requestedAt)} · key{" "}
          <code>{a.idempotencyKey.slice(0, 8)}</code>
        </span>
      </div>
      {a.edit && (
        <p className="bg-sev-3/[0.12] rounded-lg px-3 py-1.5 text-xs">
          Edited by <b>{a.edit.by.id}</b> ({a.edit.by.role}) before approval: {a.edit.field ?? "value"}{" "}
          {a.edit.from ?? "-"} → <b>{a.edit.to}</b> · “{a.edit.reason}”
        </p>
      )}
      {a.approval && (
        <p className="bg-ok/[0.08] rounded-lg px-3 py-1.5 text-xs">
          Approved by <b>{a.approval.actor.id}</b> ({a.approval.actor.role}): “{a.approval.note}”
        </p>
      )}
      <details className="text-xs">
        <summary className="text-muted-foreground hover:text-foreground cursor-pointer transition-colors select-none">
          Safety gate · {a.gate.trail.length} links passed
        </summary>
        <ol className="mt-2 space-y-1 border-l pl-3">
          {a.gate.trail.map((s) => (
            <li key={s.link} className="[overflow-wrap:anywhere]">
              <span className="font-medium capitalize">{s.link.replace(/_/g, " ")}</span>
              <span className="text-muted-foreground"> · {s.detail}</span>
            </li>
          ))}
        </ol>
      </details>
      {a.status === "queued" ? (
        <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
          <CircleDashed className="text-primary size-3.5 animate-spin" aria-hidden /> Queued in the outbox.
          The worker applies it next.
        </p>
      ) : (
        a.outcome && (
          <ol className="space-y-1 text-xs" aria-label="saga steps">
            {a.outcome.steps.map((s, i) => (
              <li
                key={`${s.name}-${i}`}
                className="animate-rise flex items-start gap-1.5 [overflow-wrap:anywhere]"
                style={{ animationDelay: `${i * 60}ms` }}
              >
                <StepIcon status={s.status} />
                <span>
                  <span className="font-medium capitalize">{s.name.replace(/_/g, " ")}</span>
                  <span className="text-muted-foreground"> · {s.detail}</span>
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
      className={cn(
        "rounded-xl border p-3.5",
        ok ? "border-ok/25 bg-ok/[0.05]" : "border-sev-1/25 bg-sev-1/[0.05]",
      )}
    >
      <div className="flex items-center gap-1.5 text-sm font-semibold">
        {ok ? (
          <CheckMark ring className="text-ok-ink size-4 shrink-0" aria-hidden />
        ) : (
          <CircleX className="text-bad-ink size-4" aria-hidden />
        )}
        {label}
        <span className={cn("ml-auto text-xs", ok ? "text-ok-ink" : "text-bad-ink")}>
          {ok ? "Yes" : "No"}
        </span>
      </div>
      <p className="text-muted-foreground mt-1 text-xs [overflow-wrap:anywhere]">{detail}</p>
    </div>
  );
}

function VerificationBlock({ v }: { v: VerificationRecord }) {
  const met = v.symptomResolved.buckets.filter((b) => b.meets).length;
  return (
    <div className="bg-muted/25 space-y-3 rounded-xl border p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold">Verification</span>
        <Pill tone={v.outcome === "recovered" ? "ok" : "bad"}>{level(v.outcome)}</Pill>
        <span className="text-muted-foreground ml-auto text-xs">{bst(v.at)}</span>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <Check ok={v.causeRemoved.value} label="Cause removed" detail={v.causeRemoved.detail} />
        <Check
          ok={v.symptomResolved.value}
          label="Symptom resolved"
          detail={`${v.symptomResolved.detail} (held ${seconds(v.symptomResolved.heldSeconds)} of ${seconds(v.symptomResolved.requiredSeconds)})`}
        />
      </div>
      <div>
        <div
          className="flex h-7 items-end gap-1"
          role="img"
          aria-label={`post-action indicator by bucket: ${met} of ${v.symptomResolved.buckets.length} buckets met the SLO`}
        >
          {v.symptomResolved.buckets.map((b, i) => (
            <div
              key={b.start}
              title={`${bst(b.start)}: SLI ${pct(b.sli, 3)} · ${count(b.failed)} failed of ${count(b.total)} · ${b.meets ? "met" : "missed"}`}
              className={cn(
                "animate-grow-y h-full flex-1 origin-bottom rounded-md",
                b.meets ? "bg-ok/75" : "bg-sev-1/80 stripe-fail",
              )}
              style={{ animationDelay: `${Math.min(i, 20) * 25}ms` }}
            />
          ))}
        </div>
        <div className="text-muted-foreground mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[11px]">
          <span className="inline-flex items-center gap-1.5">
            <span className="bg-ok/75 size-2.5 rounded-sm" aria-hidden /> met the SLO
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="bg-sev-1/80 stripe-fail size-2.5 rounded-sm" aria-hidden /> missed
          </span>
          <span className="ml-auto tabular-nums">
            {met} of {v.symptomResolved.buckets.length} buckets met
          </span>
        </div>
      </div>
      <p className="text-xs [overflow-wrap:anywhere]">{v.statement}</p>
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
  const queued = exec.actions.some((a) => a.status === "queued");
  const state: [Tone, string] | null = exec.closure
    ? ["ok", "resolved"]
    : recovered
      ? ["ok", "recovered"]
      : queued
        ? ["info", "queued"]
        : exec.verifications.length > 0
          ? ["bad", "not recovered"]
          : null;
  return (
    <Section
      icon={Rocket}
      eyebrow="Saga · verification"
      title={
        <>
          Execution
          {state && (
            <Pill tone={state[0]} pulse={state[1] === "queued"}>
              {state[1]}
            </Pill>
          )}
        </>
      }
      description="Applied by the worker · cause and symptom verified separately"
    >
      <div className="divide-y">
        {exec.actions.map((a) => (
          <div key={a.id} className="space-y-4 p-6">
            <ActionBlock a={a} />
            {exec.verifications
              .filter((v) => v.actionKey === a.idempotencyKey)
              .map((v) => (
                <VerificationBlock key={v.id} v={v} />
              ))}
          </div>
        ))}
        {exec.closure ? (
          <div className="bg-ok/[0.05] animate-rise space-y-1 px-6 py-4 text-sm">
            <p>
              <CheckMark
                ring
                className="text-ok-ink mr-1.5 inline size-4 align-[-3px]"
                delay={150}
                aria-hidden
              />
              <b>Resolved</b> · {exec.closure.actor.id} ({exec.closure.actor.role}) · {bst(exec.closure.at)} ·
              “{exec.closure.note}”
            </p>
            <p className="text-muted-foreground text-xs">Error budget · {exec.closure.budget.statement}</p>
          </div>
        ) : (
          canClose && (
            <form
              className="flex flex-wrap items-center gap-2 px-6 py-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (note.trim()) onClose(note);
              }}
            >
              <input
                aria-label="closure note"
                className="border-input bg-card focus-visible:border-ring focus-visible:ring-ring/40 h-8 min-w-0 flex-1 basis-64 rounded-lg border px-2.5 text-sm transition-shadow duration-200 outline-none focus-visible:ring-3"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
              <Button size="sm" type="submit" disabled={busy || !note.trim()}>
                <CheckCircle2 aria-hidden /> Close incident
              </Button>
            </form>
          )
        )}
      </div>
    </Section>
  );
}
