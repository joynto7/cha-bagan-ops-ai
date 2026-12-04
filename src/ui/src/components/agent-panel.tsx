import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot, ChevronLeft, ChevronRight, Hand, Play } from "lucide-react";
import { useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { api, ApiFailure, type AgentStep, type AutonomyLevel, type GuardrailDecision } from "@/lib/api";
import { bst } from "@/lib/format";
import { cn } from "@/lib/utils";

const LEVELS: { value: AutonomyLevel; label: string }[] = [
  { value: "L0", label: "L0 · Observe" },
  { value: "L1", label: "L1 · Suggest" },
  { value: "L2", label: "L2 · Act with approval" },
  { value: "L3", label: "L3 · Act within guardrails" },
];

const verdictStyle: Record<AgentStep["verdict"], string> = {
  executed: "bg-ok/12 text-ok-ink ring-ok/25",
  rejected: "bg-sev-1/12 text-bad-ink ring-sev-1/25",
  held: "bg-sev-2/18 text-warn-ink ring-sev-2/35",
  stopped: "bg-muted text-foreground ring-foreground/10",
};
const guardStyle: Record<GuardrailDecision["verdict"], string> = {
  pass: "text-muted-foreground",
  flag: "text-warn-ink font-medium",
  hold: "text-warn-ink font-medium",
  reject: "text-bad-ink font-medium",
};
const guardDot: Record<GuardrailDecision["verdict"], string> = {
  pass: "bg-ok",
  flag: "bg-sev-2",
  hold: "bg-sev-2",
  reject: "bg-sev-1",
};

function StepView({ s }: { s: AgentStep }) {
  return (
    <div className="animate-rise bg-surface/60 space-y-3 rounded-xl border p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline" className="bg-card">
          step {s.n}
        </Badge>
        <code className="font-semibold">{s.tool}</code>
        <span
          className={cn(
            "rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset",
            verdictStyle[s.verdict],
          )}
        >
          {s.verdict}
        </span>
        <span className="text-muted-foreground ml-auto text-xs tabular-nums">
          {bst(s.at)} · {s.level} · {s.durationMs} ms · {s.tokens} tok · in {s.inputDigest}
        </span>
      </div>
      <p>{s.reasoning}</p>
      {Object.keys(s.args).length > 0 && (
        <p className="text-xs">
          <span className="text-muted-foreground">Args: </span>
          <code>{JSON.stringify(s.args)}</code>
        </p>
      )}
      {s.citedIds.length > 0 && (
        <p className="text-xs">
          <span className="text-muted-foreground">Cites: </span>
          {s.citedIds.join(", ")}
        </p>
      )}
      {s.raw && (
        <p className="text-xs">
          <span className="text-muted-foreground">Raw output: </span>
          <code className="break-all">{s.raw}</code>
        </p>
      )}
      <pre className="bg-card scroll-thin max-h-40 overflow-auto rounded-lg border p-2.5 text-xs whitespace-pre-wrap">
        {s.result}
      </pre>
      <ul className="space-y-1 text-xs">
        {s.guardrails.map((g, i) => (
          <li key={i} className={cn("flex items-start gap-2", guardStyle[g.verdict])}>
            <span className={cn("mt-1.5 size-1.5 shrink-0 rounded-full", guardDot[g.verdict])} aria-hidden />
            <span>
              <b>{g.layer}</b> · {g.verdict} — {g.detail}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The bounded agent: autonomy, run, take over, and its trajectory replayed step by step (R15/R16). */
export function AgentPanel({ incidentId, onChange }: { incidentId: string; onChange: () => void }) {
  const qc = useQueryClient();
  const t = useQuery({
    queryKey: ["trajectory", incidentId],
    queryFn: async () => {
      const r = await api.trajectory(incidentId);
      onChange(); // the agent's tools move the incident; keep the workflow in step
      return r;
    },
    refetchInterval: (q) => (q.state.data?.run?.state === "running" ? 800 : false),
  });
  const [cursor, setCursor] = useState<number | null>(null);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["trajectory", incidentId] });
    onChange();
  };
  const start = useMutation({ mutationFn: () => api.startAgent(incidentId), onSettled: refresh });
  const takeOver = useMutation({
    mutationFn: () => api.takeOver(incidentId, "taking over from the incident console"),
    onSettled: refresh,
  });
  const level = useMutation({
    mutationFn: (l: AutonomyLevel) => api.setAutonomy(incidentId, l, `set to ${l} from the incident console`),
    onSettled: refresh,
  });

  const data = t.data;
  const run = data?.run ?? null;
  const steps = run?.steps ?? [];
  const at = cursor === null ? steps.length - 1 : Math.min(cursor, steps.length - 1);
  const error = (start.error ?? takeOver.error ?? level.error) as ApiFailure | null;
  const running = run?.state === "running" || run?.state === "waiting_human";

  return (
    <Card>
      <CardHeader className="gap-3">
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          <span className="bg-primary/10 text-primary grid size-7 place-items-center rounded-lg">
            <Bot className="size-4" aria-hidden />
          </span>
          Agent
          {run && (
            <Badge
              variant={run.state === "escalated" ? "destructive" : "outline"}
              className={cn(run.state === "running" && "border-primary/40 text-primary")}
            >
              {run.state === "running" && (
                <span className="relative flex size-1.5" aria-hidden>
                  <span className="bg-primary animate-beacon absolute inset-0 rounded-full" />
                  <span className="bg-primary relative size-1.5 rounded-full" />
                </span>
              )}
              {run.state.replace(/_/g, " ")}
            </Badge>
          )}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Select
              value={data?.autonomy?.level ?? data?.level.level ?? "L1"}
              onValueChange={(v) => level.mutate(v as AutonomyLevel)}
            >
              <SelectTrigger className="bg-card w-56" aria-label="Autonomy level for this incident">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {LEVELS.map((l) => (
                  <SelectItem key={l.value} value={l.value}>
                    {l.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              size="sm"
              disabled={start.isPending || run?.state === "running"}
              onClick={() => start.mutate()}
            >
              <Play aria-hidden /> Run agent
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!running || takeOver.isPending}
              onClick={() => takeOver.mutate()}
            >
              <Hand aria-hidden /> Take over
            </Button>
          </div>
        </CardTitle>
        <CardDescription className="space-y-1.5">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="bg-foreground text-background rounded-md px-1.5 py-0.5 text-xs font-semibold tabular-nums">
              {data?.level.level}
            </span>
            <span>{data?.level.reason}</span>
            {data?.autonomy && (
              <span className="text-muted-foreground">
                · {data.autonomy.actor.id} ({data.autonomy.actor.role}), {bst(data.autonomy.at)}: “
                {data.autonomy.rationale}”
              </span>
            )}
          </span>
          <span className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-muted-foreground">Typed tools · guardrails</span>
            {["input", "tool", "output", "policy", "budget"].map((g) => (
              <span key={g} className="bg-surface rounded border px-1.5 py-px text-[10.5px]">
                {g}
              </span>
            ))}
          </span>
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {error && (
          <Alert variant="destructive">
            <AlertTitle>{error.body.error}</AlertTitle>
            <AlertDescription>{error.message}</AlertDescription>
          </Alert>
        )}
        {run?.reason && (
          <Alert>
            <AlertTitle>
              {run.state === "waiting_human"
                ? "The agent is waiting for a human"
                : `Run ${run.state.replace(/_/g, " ")}`}
            </AlertTitle>
            <AlertDescription>{run.reason}</AlertDescription>
          </Alert>
        )}
        {steps.length === 0 ? (
          <p className="text-muted-foreground bg-surface/60 rounded-lg border border-dashed px-4 py-6 text-center text-sm">
            No run yet — pick a level and run the agent.
          </p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-y-2" role="list" aria-label="Trajectory">
              {steps.map((s, i) => (
                <span key={s.n} role="listitem" className="flex items-center">
                  {i > 0 && <span className="bg-border mx-0.5 h-px w-2.5" aria-hidden />}
                  <button
                    type="button"
                    onClick={() => setCursor(i)}
                    title={`${s.n}. ${s.tool} — ${s.verdict}`}
                    aria-current={i === at ? "step" : undefined}
                    className={cn(
                      "animate-fade cursor-pointer rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-inset transition-[box-shadow,transform] duration-200 active:scale-95",
                      verdictStyle[s.verdict],
                      i === at && "ring-foreground shadow-soft ring-2",
                    )}
                  >
                    {s.n}. {s.tool}
                  </button>
                </span>
              ))}
              <div className="ml-auto flex gap-1">
                <Button
                  size="icon"
                  variant="outline"
                  aria-label="Previous step"
                  disabled={at <= 0}
                  onClick={() => setCursor(at - 1)}
                >
                  <ChevronLeft aria-hidden />
                </Button>
                <Button
                  size="icon"
                  variant="outline"
                  aria-label="Next step"
                  disabled={at >= steps.length - 1}
                  onClick={() => setCursor(at + 1)}
                >
                  <ChevronRight aria-hidden />
                </Button>
              </div>
            </div>
            {steps[at] && <StepView key={steps[at].n} s={steps[at]} />}
          </>
        )}
      </CardContent>
    </Card>
  );
}
