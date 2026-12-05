import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, type ReactNode } from "react";
import { ArrowRight, Hand, ListChecks } from "lucide-react";
import { Pill, type Tone } from "@/components/panel";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { AgentPanel } from "@/components/agent-panel";
import { AttributionCard } from "@/components/attribution-card";
import { ExecutionCard } from "@/components/execution-card";
import { LifecycleStepper } from "@/components/lifecycle-stepper";
import { RecoveryPlanCard } from "@/components/recovery-plan";
import { api, ApiFailure, type AttributionReview, type IncidentRecord } from "@/lib/api";

/** Status tone follows meaning: amber waits on a human, red is escalated, green only once resolved. */
const STATUS_TONE: Partial<Record<IncidentRecord["status"], Tone>> = {
  AWAITING_APPROVAL: "warn",
  NEEDS_REVIEW: "warn",
  ESCALATED: "bad",
  RESOLVED: "ok",
};

const waiting = (i: IncidentRecord | undefined) =>
  !!i &&
  (i.status === "EXECUTING" ||
    (i.status === "VERIFYING" &&
      (i.execution?.verifications.length ?? 0) <
        (i.execution?.actions.filter((a) => a.status === "applied").length ?? 0)));

export type WorkflowPane = "attribution" | "response";

/** Lifecycle states that wait on a person, and where that person acts. */
const HUMAN_STEP: Partial<
  Record<string, { title: string; detail: string; cta: string; pane: WorkflowPane }>
> = {
  NEEDS_REVIEW: {
    title: "Attribution needs your review",
    detail: "Not confident enough to attribute alone. Confirm or correct the cause.",
    cta: "Review cause",
    pane: "attribution",
  },
  AWAITING_APPROVAL: {
    title: "Recovery plan awaits your approval",
    detail: "The safety gate is holding an action. Nothing runs until you approve it.",
    cta: "Open plan",
    pane: "response",
  },
  ESCALATED: {
    title: "Escalated to a human",
    detail: "The agent handed over. Read the response trail before acting.",
    cta: "Open response",
    pane: "response",
  },
};

/**
 * Attribute → review → plan → execute → verify → close, driven against the API; all of it lands in the history.
 * Every part stays mounted; `pane` only chooses which group is shown, so polling and idempotency keys survive.
 */
export function IncidentWorkflow({
  incidentId,
  pane = "attribution",
  tabs,
  onPlanned,
  onGoTo,
}: {
  incidentId: string;
  pane?: WorkflowPane | null;
  /** Rendered between the status card and the panes (the console's section tabs). */
  tabs?: ReactNode;
  /** Called once a recovery plan is proposed, so the console can bring the plan into view. */
  onPlanned?: () => void;
  /** Brings a pane into view from the "needs you" prompt in the status card. */
  onGoTo?: (pane: WorkflowPane) => void;
}) {
  const qc = useQueryClient();
  const incident = useQuery({
    queryKey: ["incident", incidentId],
    queryFn: async () => {
      const record = await api.incident(incidentId);
      void qc.invalidateQueries({ queryKey: ["history", incidentId] });
      return record;
    },
    // The worker applies and verifies asynchronously (outbox); poll until it has.
    refetchInterval: (q) => (waiting(q.state.data) ? 1000 : false),
  });
  // One idempotency key per planned action: a retried or double-clicked run replays, never re-applies.
  const keys = useRef(new Map<string, string>());
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["incident", incidentId] });
    void qc.invalidateQueries({ queryKey: ["history", incidentId] });
    void qc.invalidateQueries({ queryKey: ["incidents"] });
  };
  const review = useMutation({
    mutationFn: (r: AttributionReview) => api.review(incidentId, r),
    onSuccess: refresh,
  });
  const plan = useMutation({
    mutationFn: () => api.plan(incidentId),
    onSuccess: () => {
      refresh();
      onPlanned?.();
    },
  });
  const act = useMutation({
    mutationFn: ({
      planId,
      actionId,
      approve,
      edit,
    }: {
      planId: string;
      actionId: string;
      approve: boolean;
      edit?: { desired_value: string; reason: string };
    }) => {
      const id = `${actionId}:${approve}:${edit?.desired_value ?? ""}`;
      const key = keys.current.get(id) ?? crypto.randomUUID();
      keys.current.set(id, key);
      return api.act(incidentId, {
        plan_id: planId,
        action_id: actionId,
        idempotency_key: key,
        approve,
        ...(approve && { note: "approved from the incident console" }),
        ...(edit && { edit }),
      });
    },
    onSettled: refresh,
  });
  const close = useMutation({
    mutationFn: (note: string) => api.close(incidentId, note),
    onSettled: refresh,
  });

  if (incident.isPending) return <Skeleton className="h-40 w-full" />;
  if (incident.isError) return null;
  const i = incident.data;
  const error = (review.error ?? plan.error ?? act.error ?? close.error) as ApiFailure | null;
  const busy = review.isPending || plan.isPending || act.isPending || close.isPending;
  const canRun = i.status === "PLANNING" || i.status === "AWAITING_APPROVAL";
  const canPlan =
    i.status === "ATTRIBUTED" &&
    (i.decision?.decision === "confirmed" || i.decision?.decision === "corrected");

  const ask = HUMAN_STEP[i.status];

  return (
    <>
      <Card className="gap-0 overflow-hidden py-0">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-6 pt-5">
          <span className="eyebrow">Lifecycle</span>
          <span key={i.status} className="animate-pop">
            <Pill tone={STATUS_TONE[i.status] ?? "info"} pulse={i.status === "EXECUTING"}>
              {i.status.replace(/_/g, " ").toLowerCase()}
            </Pill>
          </span>
          {canPlan && (
            <Button size="sm" className="ml-auto" disabled={busy} onClick={() => plan.mutate()}>
              <ListChecks aria-hidden /> Propose recovery plan
            </Button>
          )}
        </div>
        <div className="px-6 pt-4 pb-4">
          <LifecycleStepper key={i.id} status={i.status} />
        </div>
        {/* Like incident.io's and PagerDuty's "next step" prompts: when the lifecycle is waiting on a person,
            say so in the header with one action, instead of leaving it inside a tab. */}
        {ask && pane !== ask.pane && (
          <div className="border-sev-2/25 bg-sev-2/[0.06] animate-rise flex flex-wrap items-center gap-3 border-t px-6 py-3">
            <span className="bg-sev-2/15 text-warn-ink grid size-7 shrink-0 place-items-center rounded-md">
              <Hand className="size-4" aria-hidden />
            </span>
            <div className="min-w-0 flex-1 text-sm">
              <div className="text-foreground font-medium">{ask.title}</div>
              <div className="text-muted-foreground text-xs">{ask.detail}</div>
            </div>
            {onGoTo && (
              <Button size="sm" variant="outline" className="bg-card" onClick={() => onGoTo(ask.pane)}>
                {ask.cta} <ArrowRight aria-hidden />
              </Button>
            )}
          </div>
        )}
        {error && (
          <div className="border-t px-6 py-4">
            <Alert variant="destructive">
              <AlertTitle>{error.body.error}</AlertTitle>
              <AlertDescription>
                {error.message}
                {Array.isArray(error.body.detail["gate"]) && (
                  <ol className="mt-1.5 list-decimal space-y-0.5 pl-5 text-xs">
                    {(error.body.detail["gate"] as { link: string; verdict: string; detail: string }[]).map(
                      (s) => (
                        <li key={s.link}>
                          <b>{s.link.replace(/_/g, " ")}</b>: {s.verdict} · {s.detail}
                        </li>
                      ),
                    )}
                  </ol>
                )}
              </AlertDescription>
            </Alert>
          </div>
        )}
      </Card>
      {tabs}
      <div className={pane === "attribution" ? "space-y-6" : "hidden"}>
        <AttributionCard
          incident={i}
          busy={busy}
          onConfirm={() => review.mutate({ decision: "confirm" })}
          onDecline={(reason) => review.mutate({ decision: "decline", reason })}
        />
      </div>
      <div className={pane === "response" ? "space-y-6" : "hidden"}>
        <AgentPanel incidentId={incidentId} onChange={refresh} />
        {i.plan && (
          <RecoveryPlanCard
            plan={i.plan}
            busy={busy}
            {...(canRun && {
              onRun: (a, approve) => act.mutate({ planId: i.plan!.id, actionId: a.id, approve }),
              onEdit: (a, value, reason) =>
                act.mutate({
                  planId: i.plan!.id,
                  actionId: a.id,
                  approve: true,
                  edit: { desired_value: value, reason },
                }),
            })}
          />
        )}
        <ExecutionCard incident={i} busy={busy} onClose={(note) => close.mutate(note)} />
      </div>
    </>
  );
}
