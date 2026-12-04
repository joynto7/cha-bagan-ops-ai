import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Activity, OctagonX, Play, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { BlastRadius } from "@/components/blast-radius";
import { BurnLadder } from "@/components/burn-ladder";
import { ExclusionWaterfall } from "@/components/exclusion-waterfall";
import { HistoryTimeline } from "@/components/history-timeline";
import { IncidentWorkflow } from "@/components/incident-workflow";
import { SeverityBadge } from "@/components/severity-badge";
import { SliCard } from "@/components/sli-card";
import { api, ApiFailure, ROLES, setRole, type Assessment, type DemoRole, type Reading } from "@/lib/api";
import { cn } from "@/lib/utils";

export default function App() {
  const qc = useQueryClient();
  const [role, setRoleState] = useState<DemoRole>("on-call-sre");
  const [reading, setReading] = useState<Reading>("corrected");
  const [selected, setSelected] = useState<string | null>(null);
  const [view, setView] = useState<{ assessment: Assessment; incidentId: string | null } | null>(null);

  const ready = useQuery({ queryKey: ["ready"], queryFn: api.ready, refetchInterval: 5000, retry: false });
  const scenarios = useQuery({ queryKey: ["scenarios", reading], queryFn: () => api.scenarios(reading) });
  const incidents = useQuery({ queryKey: ["incidents"], queryFn: api.incidents, refetchInterval: 5000 });
  const controls = useQuery({ queryKey: ["controls"], queryFn: api.controls, refetchInterval: 5000 });
  const kill = useMutation({
    mutationFn: (on: boolean) =>
      api.killSwitch(on, on ? "kill switch pressed in the console" : "agent resumed from the console"),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["controls"] });
      void qc.invalidateQueries({ queryKey: ["trajectory"] });
    },
  });
  const killed = controls.data?.killSwitch ?? false;

  const replay = useMutation({
    mutationFn: (id: string) => api.replay(id, reading),
    onSuccess: (r) => {
      setView({ assessment: r.incident?.assessment ?? r.assessment, incidentId: r.incident?.id ?? null });
      void qc.invalidateQueries({ queryKey: ["incidents"] });
      if (r.incident) void qc.invalidateQueries({ queryKey: ["history", r.incident.id] });
    },
  });
  const openIncident = useMutation({
    mutationFn: (id: string) => api.incident(id),
    onSuccess: (i) => {
      setSelected(i.scenarioId);
      setReading(i.reading);
      setView({ assessment: i.assessment, incidentId: i.id });
    },
  });

  // On narrow screens the results stack below the scenario list; bring them into view.
  const detailRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = detailRef.current;
    if (!view || !el) return;
    const top = el.getBoundingClientRect().top;
    if (top < 0 || top > window.innerHeight / 3) el.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [view]);

  const error = (replay.error ?? openIncident.error ?? kill.error) as ApiFailure | null;
  const a = view?.assessment;

  return (
    <div className="bg-background text-foreground min-h-svh">
      <header className="border-b">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-4 px-6 py-4">
          <div className="mr-auto">
            <h1 className="flex items-center gap-2 text-lg font-semibold tracking-tight">
              <Activity className="size-5" aria-hidden /> CHA-BAGAN OPS AI
            </h1>
            <p className="text-muted-foreground text-xs">
              Incident commander for the Kolapata Pay service mesh
            </p>
          </div>
          <Button
            size="sm"
            variant={killed ? "outline" : "destructive"}
            disabled={kill.isPending || !controls.isSuccess}
            onClick={() => kill.mutate(!killed)}
            title={
              killed
                ? `On since ${controls.data?.changedAt ?? ""} (${controls.data?.changedBy?.id ?? ""}): every incident is at L0`
                : "Drop every incident to L0; running agents stop within one step"
            }
          >
            <OctagonX aria-hidden /> {killed ? "Kill switch ON · resume agent" : "Kill switch"}
          </Button>
          <Badge variant={ready.isSuccess ? "outline" : "destructive"}>
            {ready.isSuccess ? "API ready · store up" : "API not ready"}
          </Badge>
          <Select
            value={role}
            onValueChange={(v) => {
              setRole(v as DemoRole);
              setRoleState(v as DemoRole);
            }}
          >
            <SelectTrigger className="w-52" aria-label="Acting role">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ROLES.map((r) => (
                <SelectItem key={r.value} value={r.value}>
                  {r.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </header>

      <main className="mx-auto grid max-w-7xl gap-6 px-6 py-6 lg:grid-cols-[18rem_1fr]">
        <aside className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Scenarios</CardTitle>
              <CardDescription>Replay simulated fixtures through Observe</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <Tabs value={reading} onValueChange={(v) => setReading(v as Reading)}>
                <TabsList className="w-full">
                  <TabsTrigger value="corrected">Corrected (Part II)</TabsTrigger>
                  <TabsTrigger value="part1">Part I</TabsTrigger>
                </TabsList>
              </Tabs>
              <div className="space-y-1">
                {scenarios.isLoading && <Skeleton className="h-40 w-full" />}
                {scenarios.data?.scenarios.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setSelected(s.id)}
                    className={cn(
                      "hover:bg-muted flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm",
                      selected === s.id && "bg-muted font-medium",
                    )}
                  >
                    <span className="bg-secondary grid size-6 shrink-0 place-items-center rounded text-xs font-semibold">
                      {s.id}
                    </span>
                    {s.title}
                  </button>
                ))}
              </div>
              <Button
                className="w-full"
                disabled={!selected || replay.isPending}
                onClick={() => selected && replay.mutate(selected)}
              >
                <Play aria-hidden /> {replay.isPending ? "Replaying…" : `Replay ${selected ?? ""}`}
              </Button>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Incidents</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {incidents.data?.incidents.length === 0 && (
                <p className="text-muted-foreground text-sm">No incidents yet. Replay a scenario.</p>
              )}
              {incidents.data?.incidents.map((i) => (
                <button
                  key={i.id}
                  type="button"
                  onClick={() => openIncident.mutate(i.id)}
                  className={cn(
                    "hover:bg-muted w-full space-y-1 rounded-md border px-3 py-2 text-left text-xs",
                    view?.incidentId === i.id && "border-foreground",
                  )}
                >
                  <div className="flex items-center gap-2">
                    <SeverityBadge level={i.severity} />
                    <code className="text-muted-foreground">{i.id}</code>
                    <span className="ml-auto">{i.status}</span>
                  </div>
                  <p className="text-muted-foreground line-clamp-2">{i.summary}</p>
                </button>
              ))}
            </CardContent>
          </Card>
        </aside>

        <section ref={detailRef} className="min-w-0 scroll-mt-4 space-y-6">
          {error && (
            <Alert variant="destructive">
              <AlertTitle>{error.body?.error ?? "error"}</AlertTitle>
              <AlertDescription>{error.message}</AlertDescription>
            </Alert>
          )}
          {!a && (
            <Card>
              <CardContent className="text-muted-foreground py-16 text-center text-sm">
                Pick a scenario and replay it to see the SLI, burn ladder, blast radius, attribution and plan.
              </CardContent>
            </Card>
          )}
          {a && (
            <>
              <Card>
                <CardHeader>
                  <CardTitle className="flex flex-wrap items-center gap-3">
                    Scenario {a.scenarioId}
                    <SeverityBadge level={a.severity.level} />
                    {view?.incidentId && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="ml-auto"
                        onClick={() =>
                          api.recompute(view.incidentId!).then((i) => {
                            setView({ assessment: i.assessment, incidentId: i.id });
                            void qc.invalidateQueries({ queryKey: ["history", i.id] });
                            void qc.invalidateQueries({ queryKey: ["incidents"] });
                          })
                        }
                      >
                        <RefreshCw aria-hidden /> Recompute with current config
                      </Button>
                    )}
                  </CardTitle>
                  <CardDescription>
                    Why this severity (measured impact and burn, never log volume):
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <ul className="list-disc space-y-1 pl-5 text-sm">
                    {a.severity.reasons.map((r) => (
                      <li key={r}>{r}</li>
                    ))}
                  </ul>
                </CardContent>
              </Card>
              {view?.incidentId && <IncidentWorkflow key={view.incidentId} incidentId={view.incidentId} />}
              <div className="grid gap-6 xl:grid-cols-[22rem_1fr]">
                <SliCard a={a} />
                <ExclusionWaterfall a={a} />
              </div>
              <BurnLadder a={a} />
              <div className="grid gap-6 xl:grid-cols-2">
                <BlastRadius a={a} />
                {view?.incidentId && <HistoryTimeline incidentId={view.incidentId} />}
              </div>
            </>
          )}
        </section>
      </main>
    </div>
  );
}
