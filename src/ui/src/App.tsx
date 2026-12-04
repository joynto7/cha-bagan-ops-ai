import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Inbox, Leaf, OctagonX, Play, RefreshCw, ShieldAlert, UserRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
import { AdvancedView } from "@/components/advanced-view";
import { PlatformBanner, PlatformView } from "@/components/platform-view";
import { SloObserve } from "@/components/slo-observe";
import { api, ApiFailure, ROLES, setRole, type Assessment, type DemoRole, type Reading } from "@/lib/api";
import { bst } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Segments sit above the sliding pill, so their own active fill is switched off. */
const SEGMENT = "z-10 data-active:bg-transparent! data-active:shadow-none!";

/** Severity edge colour for the scenario summary card. */
const SEV_EDGE: Record<string, string> = {
  "SEV-1": "before:bg-sev-1",
  "SEV-2": "before:bg-sev-2",
  "SEV-3": "before:bg-sev-3",
};

export default function App() {
  const qc = useQueryClient();
  const [role, setRoleState] = useState<DemoRole>("on-call-sre");
  const [reading, setReading] = useState<Reading>("corrected");
  const [selected, setSelected] = useState<string | null>(null);
  const [view, setView] = useState<{ assessment: Assessment; incidentId: string | null } | null>(null);
  const [page, setPage] = useState<"incidents" | "advanced" | "slo" | "platform">("incidents");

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
    <div className="text-foreground min-h-svh">
      <header className="glass relative z-40 border-b md:sticky md:top-0">
        <div className="mx-auto flex max-w-[88rem] flex-wrap items-center gap-3 px-4 py-3 sm:px-6">
          <div className="mr-auto flex items-center gap-3">
            <span className="bg-primary text-primary-foreground grid size-9 place-items-center rounded-xl shadow-[0_4px_14px_-4px_var(--primary)]">
              <Leaf className="size-5" aria-hidden />
            </span>
            <div>
              <h1 className="text-[15px] leading-tight font-semibold tracking-tight">
                CHA-BAGAN <span className="text-primary">OPS AI</span>
              </h1>
              <p className="text-muted-foreground text-xs">
                Incident commander for the Kolapata Pay service mesh
              </p>
            </div>
          </div>

          <Tabs value={page} onValueChange={(p) => setPage(p as typeof page)}>
            <TabsList className="rounded-full">
              <TabsTrigger value="incidents">Incidents</TabsTrigger>
              <TabsTrigger value="advanced">Correlate &amp; attribute</TabsTrigger>
              <TabsTrigger value="slo">SLOs · 72 h</TabsTrigger>
              <TabsTrigger value="platform">Platform</TabsTrigger>
            </TabsList>
          </Tabs>

          <span
            className={cn(
              "inline-flex h-8 items-center gap-2 rounded-full border px-3 text-xs font-medium",
              ready.isSuccess ? "bg-card text-ok-ink" : "border-destructive/30 bg-destructive/5 text-bad-ink",
            )}
            role="status"
          >
            <span
              className={cn("size-2 shrink-0 rounded-full", ready.isSuccess ? "bg-ok" : "bg-sev-1")}
              aria-hidden
            />
            {ready.isSuccess ? "API ready · store up" : "API not ready"}
          </span>

          <Select
            value={role}
            onValueChange={(v) => {
              setRole(v as DemoRole);
              setRoleState(v as DemoRole);
            }}
          >
            <SelectTrigger className="bg-card w-56 rounded-full" aria-label="Acting role">
              <UserRound className="text-muted-foreground size-4" aria-hidden />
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
            className={cn(
              "h-8 rounded-full px-3.5 font-semibold",
              !killed && "bg-sev-1 hover:bg-sev-1/90 text-white shadow-[0_2px_10px_-3px_var(--sev-1)]",
              killed && "border-sev-1/40 text-bad-ink animate-alarm",
            )}
          >
            <OctagonX aria-hidden /> {killed ? "Resume agent" : "Kill switch"}
          </Button>
        </div>
        {killed && (
          <div className="bg-sev-1 animate-fade text-white" role="status">
            <div className="mx-auto flex max-w-[88rem] items-center gap-2 px-4 py-1.5 text-xs font-medium sm:px-6">
              <ShieldAlert className="size-4 shrink-0" aria-hidden />
              Kill switch is ON — every incident is held at L0 and agents stop within one step
              {controls.data?.changedBy?.id && (
                <span className="opacity-80">
                  {" "}
                  · {controls.data.changedBy.id} at{" "}
                  {controls.data.changedAt ? bst(controls.data.changedAt) : ""}
                </span>
              )}
            </div>
          </div>
        )}
      </header>
      <PlatformBanner />

      {page === "advanced" && (
        <main className="mx-auto max-w-[88rem] px-4 py-6 sm:px-6">
          <AdvancedView />
        </main>
      )}
      {page === "platform" && (
        <main className="mx-auto max-w-[88rem] px-4 py-6 sm:px-6">
          <PlatformView />
        </main>
      )}
      {page === "slo" && (
        <main className="mx-auto max-w-[88rem] px-4 py-6 sm:px-6">
          <SloObserve />
        </main>
      )}
      <main
        className={cn(
          "mx-auto grid max-w-[88rem] gap-6 px-4 py-6 sm:px-6 lg:grid-cols-[19rem_1fr]",
          page !== "incidents" && "hidden",
        )}
      >
        <aside className="scroll-thin space-y-5 lg:sticky lg:top-24 lg:max-h-[calc(100svh-7rem)] lg:self-start lg:overflow-y-auto lg:pr-1 lg:pb-2">
          <Card className="animate-rise">
            <CardHeader>
              <CardTitle>Scenarios</CardTitle>
              <CardDescription>Replay simulated fixtures through Observe</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <Tabs value={reading} onValueChange={(v) => setReading(v as Reading)}>
                <TabsList className="relative w-full">
                  {/* One pill slides between the two readings on a soft spring. */}
                  <span
                    aria-hidden
                    className={cn(
                      "bg-background absolute inset-y-[3px] left-[3px] w-[calc(50%-3px)] rounded-md shadow-sm",
                      "transition-transform duration-500 ease-(--ease-spring)",
                      reading === "part1" && "translate-x-full",
                    )}
                  />
                  <TabsTrigger value="corrected" className={SEGMENT}>
                    Corrected (Part II)
                  </TabsTrigger>
                  <TabsTrigger value="part1" className={SEGMENT}>
                    Part I
                  </TabsTrigger>
                </TabsList>
              </Tabs>
              <div className="scroll-thin -mx-1 space-y-0.5 px-1 py-1 lg:max-h-[17.5rem] lg:overflow-y-auto">
                {scenarios.isLoading && <Skeleton className="h-40 w-full" />}
                {scenarios.data?.scenarios.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setSelected(s.id)}
                    aria-pressed={selected === s.id}
                    className={cn(
                      "group/scn flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-[13px] transition-[background-color,color,transform] duration-200 ease-(--ease-out-soft) active:scale-[0.98] active:duration-75",
                      "hover:bg-accent",
                      selected === s.id && "bg-primary/[0.08] text-foreground font-medium",
                    )}
                  >
                    <span
                      className={cn(
                        "grid size-6 shrink-0 place-items-center rounded-md text-xs font-semibold transition-colors duration-200",
                        selected === s.id
                          ? "bg-primary text-primary-foreground"
                          : "bg-secondary text-secondary-foreground group-hover/scn:bg-card",
                      )}
                    >
                      {s.id}
                    </span>
                    <span className="line-clamp-2">{s.title}</span>
                  </button>
                ))}
              </div>
              <Button
                className="h-9 w-full rounded-xl"
                disabled={!selected || replay.isPending}
                onClick={() => selected && replay.mutate(selected)}
              >
                <Play aria-hidden className={cn(replay.isPending && "animate-pulse")} />{" "}
                {replay.isPending ? "Replaying…" : `Replay ${selected ?? ""}`}
              </Button>
            </CardContent>
          </Card>

          <Card className="animate-rise [animation-delay:60ms]">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                Incidents
                {!!incidents.data?.incidents.length && (
                  <span className="bg-secondary text-secondary-foreground rounded-full px-2 py-0.5 text-[11px] tabular-nums">
                    {incidents.data.incidents.length}
                  </span>
                )}
              </CardTitle>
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
                  aria-pressed={view?.incidentId === i.id}
                  className={cn(
                    "bg-card w-full cursor-pointer space-y-1.5 rounded-xl border px-3 py-2.5 text-left text-xs transition-[border-color,box-shadow,background-color,transform] duration-200 ease-(--ease-out-soft) active:scale-[0.985] active:duration-75",
                    "hover:shadow-soft hover:border-foreground/20",
                    view?.incidentId === i.id && "border-primary/60 ring-primary/15 shadow-soft ring-4",
                  )}
                >
                  <div className="flex items-center gap-2">
                    <SeverityBadge level={i.severity} />
                    <code className="text-muted-foreground truncate">{i.id}</code>
                    <span className="bg-secondary text-secondary-foreground ml-auto shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold tracking-wide uppercase">
                      {i.status.replace(/_/g, " ")}
                    </span>
                  </div>
                  <p className="text-muted-foreground line-clamp-2">{i.summary}</p>
                </button>
              ))}
            </CardContent>
          </Card>
        </aside>

        <section ref={detailRef} className="min-w-0 scroll-mt-24 space-y-6">
          {error && (
            <Alert variant="destructive">
              <AlertTitle>{error.body?.error ?? "error"}</AlertTitle>
              <AlertDescription>{error.message}</AlertDescription>
            </Alert>
          )}
          {!a && (
            <Card className="animate-rise">
              <CardContent className="flex flex-col items-center gap-3 py-20 text-center">
                <span className="bg-accent text-primary grid size-12 place-items-center rounded-2xl">
                  <Inbox className="size-6" aria-hidden />
                </span>
                <p className="text-base font-semibold tracking-tight">No incident in view</p>
                <p className="text-muted-foreground max-w-sm text-sm">
                  Pick a scenario and replay it to see the SLI, burn ladder, blast radius, attribution and
                  plan.
                </p>
              </CardContent>
            </Card>
          )}
          {a && (
            <div key={`${a.scenarioId}:${view?.incidentId ?? ""}`} className="stagger space-y-6">
              <Card
                className={cn(
                  "relative before:absolute before:inset-y-0 before:left-0 before:w-1",
                  SEV_EDGE[a.severity.level ?? ""] ?? "before:bg-ok",
                )}
              >
                <CardHeader>
                  <CardTitle className="flex flex-wrap items-center gap-3 text-xl">
                    Scenario {a.scenarioId}
                    <SeverityBadge level={a.severity.level} size="lg" />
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
                  <ul className="space-y-1.5 text-sm">
                    {a.severity.reasons.map((r) => (
                      <li key={r} className="flex gap-2">
                        <span className="bg-foreground/40 mt-2 size-1.5 shrink-0 rounded-full" aria-hidden />
                        <span>{r}</span>
                      </li>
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
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
