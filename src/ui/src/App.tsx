import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  ChartNoAxesColumn,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Gauge,
  GitMerge,
  Hand,
  History,
  Leaf,
  Microscope,
  Moon,
  OctagonX,
  Play,
  Radar,
  RefreshCw,
  Server,
  ShieldAlert,
  Siren,
  Sun,
  UserRound,
  Workflow,
} from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { BlastRadius } from "@/components/blast-radius";
import { BurnLadder } from "@/components/burn-ladder";
import { CountUp, plain } from "@/components/count-up";
import { ExclusionWaterfall } from "@/components/exclusion-waterfall";
import { HistoryTimeline } from "@/components/history-timeline";
import { IncidentWorkflow, type WorkflowPane } from "@/components/incident-workflow";
import { SeverityBadge } from "@/components/severity-badge";
import { SliCard } from "@/components/sli-card";
import { AdvancedView } from "@/components/advanced-view";
import { PlatformView } from "@/components/platform-view";
import { SloObserve } from "@/components/slo-observe";
import { headerAction } from "@/components/panel";
import {
  api,
  ApiFailure,
  ROLES,
  setRole,
  type Assessment,
  type DemoRole,
  type IncidentSummary,
  type Reading,
} from "@/lib/api";
import { bst, count, pct } from "@/lib/format";
import { usePersistentFlag, useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";

/** Segments sit above the sliding pill, so their own active fill is switched off. */
const SEGMENT = "z-10 data-active:bg-transparent! data-active:shadow-none!";

type Page = "incidents" | "advanced" | "slo" | "platform";
type Section = WorkflowPane | "impact" | "timeline";

const NAV: { id: Page; label: string; Icon: typeof Siren; blurb: string }[] = [
  {
    id: "incidents",
    label: "Incidents",
    Icon: Siren,
    blurb: "Replay a scenario and take it to verified recovery",
  },
  {
    id: "advanced",
    label: "Correlate & attribute",
    Icon: GitMerge,
    blurb: "Find the change behind a failure, with evidence",
  },
  {
    id: "slo",
    label: "SLOs · 72 h",
    Icon: Gauge,
    blurb: "72 h of 1-minute counters, re-evaluated on config change",
  },
  {
    id: "platform",
    label: "Platform",
    Icon: Server,
    blurb: "Dependencies, alerts and the collection pipeline",
  },
];

const SECTIONS: { id: Section; label: string; Icon: typeof Siren }[] = [
  { id: "attribution", label: "Attribution", Icon: Microscope },
  { id: "response", label: "Response", Icon: Workflow },
  { id: "impact", label: "Impact", Icon: ChartNoAxesColumn },
  { id: "timeline", label: "Timeline", Icon: History },
];

/** Severity tint for the incident header, always paired with the labelled badge. */
const SEV_TINT: Record<string, string> = {
  "SEV-1": "var(--sev-1)",
  "SEV-2": "var(--sev-2)",
  "SEV-3": "var(--sev-3)",
};
const SEV_RAIL: Record<string, string> = { "SEV-1": "bg-sev-1", "SEV-2": "bg-sev-2", "SEV-3": "bg-sev-3" };

function Metric({
  label,
  children,
  hint,
  tone,
}: {
  label: string;
  children: ReactNode;
  hint: ReactNode;
  tone?: "bad" | "warn" | "ok";
}) {
  return (
    <div className="min-w-0 py-4 pr-4 pl-5 first:pl-0 max-xl:[&:nth-child(3)]:pl-0">
      <div className="eyebrow">{label}</div>
      <div
        className={cn(
          "mt-2 truncate text-[26px] leading-none font-semibold tracking-[-0.02em] tabular-nums",
          tone === "bad" && "text-bad-ink",
          tone === "warn" && "text-warn-ink",
          tone === "ok" && "text-ok-ink",
        )}
      >
        {children}
      </div>
      <div className="text-muted-foreground mt-2 truncate text-xs tabular-nums">{hint}</div>
    </div>
  );
}

function SectionTabs({ value, onChange }: { value: Section; onChange: (s: Section) => void }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const at = SECTIONS.findIndex((s) => s.id === value);
    const to =
      e.key === "ArrowRight"
        ? at + 1
        : e.key === "ArrowLeft"
          ? at - 1
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? SECTIONS.length - 1
              : null;
    if (to === null) return;
    e.preventDefault();
    const n = (to + SECTIONS.length) % SECTIONS.length;
    onChange(SECTIONS[n]!.id);
    refs.current[n]?.focus();
  };
  return (
    <div
      role="tablist"
      aria-label="Incident sections"
      className="scroll-thin flex gap-1 overflow-x-auto border-b"
      onKeyDown={onKeyDown}
    >
      {SECTIONS.map((s, n) => {
        const active = value === s.id;
        return (
          <button
            key={s.id}
            ref={(el) => {
              refs.current[n] = el;
            }}
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(s.id)}
            className={cn(
              "relative inline-flex h-10 shrink-0 cursor-pointer items-center gap-2 px-3 text-[13px] font-medium transition-colors duration-150",
              active ? "text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            <s.Icon className={cn("size-4", active && "text-primary")} aria-hidden />
            {s.label}
            {active && (
              <span aria-hidden className="bg-primary absolute inset-x-2 -bottom-px h-0.5 rounded-full" />
            )}
          </button>
        );
      })}
    </div>
  );
}

function EmptyIncident() {
  return (
    <Card className="animate-rise">
      <CardContent className="flex flex-col items-center gap-4 py-24 text-center">
        <span className="relative grid size-14 place-items-center">
          <span className="bg-primary/10 absolute inset-0 rounded-full" aria-hidden />
          <span
            className="animate-beacon border-primary/30 absolute inset-0 rounded-full border"
            aria-hidden
          />
          <Radar className="text-primary relative size-6" aria-hidden />
        </span>
        <div className="space-y-1.5">
          <p className="text-base font-semibold tracking-tight">No incident in view</p>
          <p className="text-muted-foreground max-w-sm text-sm">
            Pick a scenario and replay it to see the SLI, burn ladder, blast radius, attribution and plan.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}

export default function App() {
  const qc = useQueryClient();
  const [role, setRoleState] = useState<DemoRole>("on-call-sre");
  const [reading, setReading] = useState<Reading>("corrected");
  const [selected, setSelected] = useState<string | null>(null);
  const [view, setView] = useState<{ assessment: Assessment; incidentId: string | null } | null>(null);
  const [page, setPage] = useState<Page>("incidents");
  const [section, setSection] = useState<Section>("attribution");
  const { theme, toggle: toggleTheme } = useTheme();
  const [collapsed, setCollapsed] = usePersistentFlag("cb-sidebar-collapsed", false);
  // null = follow the selection (open while a resolved incident is in view); a click pins the choice.
  const [resolvedPref, setResolvedPref] = useState<boolean | null>(null);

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
      setSection("attribution");
      void qc.invalidateQueries({ queryKey: ["incidents"] });
      if (r.incident) void qc.invalidateQueries({ queryKey: ["history", r.incident.id] });
    },
  });
  const recompute = useMutation({
    mutationFn: (id: string) => api.recompute(id),
    onSuccess: (i) => {
      setView({ assessment: i.assessment, incidentId: i.id });
      void qc.invalidateQueries({ queryKey: ["history", i.id] });
      void qc.invalidateQueries({ queryKey: ["incidents"] });
    },
  });
  const openIncident = useMutation({
    mutationFn: (id: string) => api.incident(id),
    onSuccess: (i) => {
      setSelected(i.scenarioId);
      setReading(i.reading);
      setView({ assessment: i.assessment, incidentId: i.id });
      setSection("attribution");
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

  // Keyboard: 1–4 switch views (ignored while typing or with modifiers).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      const n = Number(e.key);
      if (n >= 1 && n <= NAV.length) setPage(NAV[n - 1]!.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const error = (replay.error ?? openIncident.error ?? recompute.error ?? kill.error) as ApiFailure | null;
  const a = view?.assessment;
  const nav = NAV.find((n) => n.id === page)!;
  const incidentCount = incidents.data?.incidents.length ?? 0;
  const firing = a?.ladder.tiers.filter((t) => t.fires).length ?? 0;
  const sli = a?.sli.requests.value.sli ?? null;
  const tint = SEV_TINT[a?.severity.level ?? ""] ?? "var(--ok)";
  const scenarioTitle = scenarios.data?.scenarios.find((s) => s.id === a?.scenarioId)?.title;
  const list = incidents.data?.incidents ?? [];
  const queue = [
    { key: "needs", label: "Needs you", items: list.filter((i) => NEEDS_HUMAN.has(i.status)) },
    {
      key: "active",
      label: "In progress",
      items: list.filter((i) => i.status !== "RESOLVED" && !NEEDS_HUMAN.has(i.status)),
    },
    { key: "resolved", label: "Resolved", items: list.filter((i) => i.status === "RESOLVED") },
  ];
  const resolvedOpen = resolvedPref ?? list.some((i) => i.status === "RESOLVED" && i.id === view?.incidentId);
  const setShowResolved = (open: boolean) => setResolvedPref(open);

  const impact = a && (
    <div className="space-y-6">
      <div className="grid items-start gap-6 xl:grid-cols-[22rem_1fr]">
        <SliCard a={a} />
        <BlastRadius a={a} />
      </div>
      <ExclusionWaterfall a={a} />
      <BurnLadder a={a} />
    </div>
  );

  return (
    <div className="text-foreground flex min-h-svh">
      {/* ── Sidebar ─────────────────────────────────────────────────────────────────────────── */}
      <aside
        className={cn(
          "bg-sidebar sticky top-0 hidden h-svh shrink-0 flex-col border-r transition-[width] duration-300 ease-(--ease-out-soft) lg:flex",
          collapsed ? "w-[4.25rem]" : "w-60",
        )}
        aria-label="Primary"
      >
        <div className={cn("flex h-16 items-center gap-2.5 px-4", collapsed && "justify-center px-0")}>
          <span className="bg-brand text-brand-foreground grid size-8 shrink-0 place-items-center rounded-lg">
            <Leaf className="size-[18px]" aria-hidden />
          </span>
          {!collapsed && (
            <div className="min-w-0 leading-tight">
              <div className="truncate text-[13px] font-semibold tracking-tight">Cha-Bagan Ops AI</div>
              <div className="text-muted-foreground truncate text-[11px]">Incident command</div>
            </div>
          )}
        </div>

        <nav className="flex-1 space-y-0.5 overflow-y-auto px-3 py-2">
          {NAV.map((n, i) => {
            const active = page === n.id;
            const item = (
              <button
                key={n.id}
                type="button"
                onClick={() => setPage(n.id)}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "relative flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-[13px] font-medium transition-colors duration-150",
                  active
                    ? "bg-sidebar-accent text-sidebar-accent-foreground"
                    : "text-muted-foreground hover:bg-sidebar-accent/50 hover:text-foreground",
                  collapsed && "justify-center px-0",
                )}
              >
                <n.Icon className={cn("size-4 shrink-0", active && "text-primary")} aria-hidden />
                {!collapsed && <span className="truncate">{n.label}</span>}
                {!collapsed && n.id === "incidents" && incidentCount > 0 && (
                  <span className="text-muted-foreground ml-auto font-mono text-[11px] tabular-nums">
                    {incidentCount}
                  </span>
                )}
                {collapsed && n.id === "incidents" && incidentCount > 0 && (
                  <span className="bg-primary absolute top-2 right-2.5 size-1.5 rounded-full" aria-hidden />
                )}
              </button>
            );
            return collapsed ? (
              <Tooltip key={n.id}>
                <TooltipTrigger asChild>{item}</TooltipTrigger>
                <TooltipContent side="right">
                  {n.label} <span className="opacity-60">· {i + 1}</span>
                </TooltipContent>
              </Tooltip>
            ) : (
              item
            );
          })}
        </nav>

        <div className="space-y-0.5 px-3 py-3">
          {!collapsed && (
            <p className="text-muted-foreground px-2.5 pb-2 text-[11px]">Simulated fixtures · times in BST</p>
          )}
          <SidebarAction
            collapsed={collapsed}
            label={theme === "dark" ? "Light theme" : "Dark theme"}
            onClick={toggleTheme}
            Icon={theme === "dark" ? Sun : Moon}
          />
          <SidebarAction
            collapsed={collapsed}
            label={collapsed ? "Expand sidebar" : "Collapse"}
            onClick={() => setCollapsed(!collapsed)}
            Icon={collapsed ? ChevronsRight : ChevronsLeft}
          />
        </div>
      </aside>

      {/* ── Main column ─────────────────────────────────────────────────────────────────────── */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="glass relative z-40 border-b md:sticky md:top-0">
          <div className="flex min-h-16 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 sm:px-8">
            <div className="mr-auto flex w-full min-w-0 items-center gap-3 sm:w-auto">
              <span className="bg-brand text-brand-foreground grid size-8 shrink-0 place-items-center rounded-lg lg:hidden">
                <Leaf className="size-[18px]" aria-hidden />
              </span>
              <div className="min-w-0">
                <h1 className="truncate text-[15px] leading-tight font-semibold tracking-tight">
                  {nav.label}
                </h1>
                <p className="text-muted-foreground hidden truncate text-xs md:block">{nav.blurb}</p>
              </div>
            </div>

            <Select
              value={role}
              onValueChange={(v) => {
                setRole(v as DemoRole);
                setRoleState(v as DemoRole);
              }}
            >
              <SelectTrigger
                className="bg-card min-w-0 flex-1 rounded-lg sm:w-48 sm:flex-none"
                aria-label="Acting role"
              >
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
              size="icon"
              variant="outline"
              className="rounded-lg lg:hidden"
              onClick={toggleTheme}
              aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            >
              {theme === "dark" ? <Sun aria-hidden /> : <Moon aria-hidden />}
            </Button>

            <Button
              size="sm"
              variant="outline"
              disabled={kill.isPending || !controls.isSuccess}
              onClick={() => kill.mutate(!killed)}
              title={
                killed
                  ? `On since ${controls.data?.changedAt ?? ""} (${controls.data?.changedBy?.id ?? ""}): every incident is at L0`
                  : "Drop every incident to L0; running agents stop within one step"
              }
              className={cn(
                "h-8 rounded-lg px-3 font-semibold",
                !killed &&
                  "border-sev-1/35 text-bad-ink hover:border-sev-1 hover:bg-sev-1 bg-transparent hover:text-white",
                killed && "border-sev-1 bg-sev-1 hover:bg-sev-1/90 animate-alarm text-white hover:text-white",
              )}
            >
              <OctagonX aria-hidden /> {killed ? "Resume agent" : "Kill switch"}
            </Button>
          </div>

          {/* Narrow screens: the sidebar folds into a scrollable segment row. */}
          <nav
            className="scroll-thin flex gap-1 overflow-x-auto px-4 pb-3 sm:px-8 lg:hidden"
            aria-label="Views"
          >
            {NAV.map((n) => (
              <button
                key={n.id}
                type="button"
                onClick={() => setPage(n.id)}
                aria-current={page === n.id ? "page" : undefined}
                className={cn(
                  "inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors",
                  page === n.id ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/60",
                )}
              >
                <n.Icon className={cn("size-3.5", page === n.id && "text-primary")} aria-hidden />
                {n.label}
              </button>
            ))}
          </nav>

          {killed && (
            <div className="bg-sev-1 animate-fade text-white" role="status">
              <div className="flex items-center gap-2 px-4 py-1.5 text-xs font-medium sm:px-8">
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

        {page !== "incidents" && (
          <main key={page} className="animate-fade mx-auto w-full max-w-[96rem] px-4 py-8 sm:px-8">
            {page === "advanced" && <AdvancedView />}
            {page === "platform" && <PlatformView />}
            {page === "slo" && <SloObserve />}
          </main>
        )}

        <main
          className={cn(
            "mx-auto grid w-full max-w-[96rem] gap-8 px-4 py-8 sm:px-8 lg:grid-cols-[19rem_1fr]",
            page !== "incidents" && "hidden",
          )}
        >
          <aside className="scroll-thin space-y-8 lg:sticky lg:top-24 lg:max-h-[calc(100svh-8rem)] lg:self-start lg:overflow-y-auto lg:pr-1 lg:pb-2">
            {/* Scenario launcher */}
            <section className="animate-rise space-y-3" aria-labelledby="scn-h">
              <h2 id="scn-h" className="eyebrow px-1">
                Scenarios
              </h2>
              <Tabs value={reading} onValueChange={(v) => setReading(v as Reading)}>
                <TabsList className="relative w-full">
                  {/* One pill slides between the two readings on a soft spring. */}
                  <span
                    aria-hidden
                    className={cn(
                      "bg-elevated absolute inset-y-[3px] left-[3px] w-[calc(50%-3px)] rounded-md shadow-[0_1px_2px_oklch(0_0_0/0.15)] ring-1 ring-border",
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
              <div className="scroll-thin -mx-1 space-y-px px-1 lg:max-h-[17rem] lg:overflow-y-auto">
                {scenarios.isLoading && <Skeleton className="h-40 w-full" />}
                {scenarios.data?.scenarios.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setSelected(s.id)}
                    aria-pressed={selected === s.id}
                    title={s.title}
                    className={cn(
                      "flex w-full cursor-pointer items-center gap-3 rounded-lg px-2 py-[7px] text-left text-[13px] transition-colors duration-150",
                      selected === s.id
                        ? "bg-muted text-foreground font-medium"
                        : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                    )}
                  >
                    <span
                      className={cn(
                        "grid size-5 shrink-0 place-items-center rounded font-mono text-[10.5px] font-semibold transition-colors",
                        selected === s.id
                          ? "bg-primary text-primary-foreground"
                          : "bg-secondary text-secondary-foreground ring-1 ring-border",
                      )}
                    >
                      {s.id}
                    </span>
                    <span className="line-clamp-1">{s.title}</span>
                  </button>
                ))}
              </div>
              <Button
                className="h-9 w-full rounded-lg"
                disabled={!selected || replay.isPending}
                onClick={() => selected && replay.mutate(selected)}
              >
                <Play aria-hidden className={cn(replay.isPending && "animate-pulse")} />{" "}
                {replay.isPending ? "Replaying…" : `Replay ${selected ?? ""}`}
              </Button>
            </section>

            {/* Incident queue: what needs a person first, work in flight next, closed work folded away. */}
            <section className="animate-rise space-y-3 [animation-delay:60ms]" aria-labelledby="inc-h">
              <div className="flex items-baseline justify-between px-1">
                <h2 id="inc-h" className="eyebrow flex items-center gap-1.5">
                  <Activity className="size-3" aria-hidden /> Incidents
                </h2>
                {!!incidentCount && (
                  <span className="text-muted-foreground font-mono text-[11px] tabular-nums">
                    {incidentCount}
                  </span>
                )}
              </div>
              {incidents.isLoading && <Skeleton className="h-24 w-full" />}
              {incidents.data?.incidents.length === 0 && (
                <p className="text-muted-foreground px-1 text-[13px]">No incidents yet. Replay a scenario.</p>
              )}
              {queue.map((g) => {
                if (g.items.length === 0) return null;
                const folded = g.key === "resolved" && !resolvedOpen;
                return (
                  <div key={g.key} className="space-y-1">
                    {g.key === "resolved" ? (
                      <button
                        type="button"
                        onClick={() => setShowResolved(!resolvedOpen)}
                        aria-expanded={!folded}
                        className="text-muted-foreground hover:text-foreground flex w-full cursor-pointer items-center gap-1.5 px-1 pt-1 text-[11px] font-medium transition-colors"
                      >
                        <ChevronRight
                          className={cn("size-3.5 transition-transform duration-200", !folded && "rotate-90")}
                          aria-hidden
                        />
                        {g.label}
                        <span className="font-mono tabular-nums">{g.items.length}</span>
                      </button>
                    ) : (
                      <div
                        className={cn(
                          "flex items-center gap-1.5 px-1 pt-1 text-[11px] font-medium",
                          g.key === "needs" ? "text-warn-ink" : "text-muted-foreground",
                        )}
                      >
                        {g.key === "needs" && <Hand className="size-3.5" aria-hidden />}
                        {g.label}
                        <span className="font-mono tabular-nums">{g.items.length}</span>
                      </div>
                    )}
                    {!folded &&
                      g.items.map((i) => (
                        <IncidentRow
                          key={i.id}
                          i={i}
                          active={view?.incidentId === i.id}
                          onOpen={() => openIncident.mutate(i.id)}
                        />
                      ))}
                  </div>
                );
              })}
            </section>
          </aside>

          <section ref={detailRef} className="min-w-0 scroll-mt-28 space-y-6">
            {error && (
              <Alert variant="destructive">
                <AlertTitle>{error.body?.error ?? "error"}</AlertTitle>
                <AlertDescription>{error.message}</AlertDescription>
              </Alert>
            )}
            {!a && <EmptyIncident />}
            {a && (
              <div key={`${a.scenarioId}:${view?.incidentId ?? ""}`} className="stagger space-y-6">
                {/* Incident header */}
                <Card className="relative gap-0 overflow-hidden py-0" style={{ ["--tint" as string]: tint }}>
                  <div
                    aria-hidden
                    className="pointer-events-none absolute inset-0 [background:radial-gradient(36rem_12rem_at_0%_0%,color-mix(in_oklch,var(--tint)_10%,transparent),transparent_70%)]"
                  />
                  <div className="relative px-6 pt-6">
                    <div className="flex flex-wrap items-start gap-3">
                      <div className="min-w-0 space-y-1.5">
                        <p className="text-muted-foreground flex flex-wrap items-center gap-x-1.5 text-xs">
                          <span className="eyebrow">Scenario {a.scenarioId}</span>
                          <span aria-hidden>·</span>
                          <span>{a.sli.measuredAt}</span>
                          {view?.incidentId && (
                            <>
                              <span aria-hidden>·</span>
                              <code>{view.incidentId}</code>
                            </>
                          )}
                        </p>
                        <h2 className="flex flex-wrap items-center gap-3 text-[22px] leading-tight font-semibold tracking-[-0.02em]">
                          {scenarioTitle ?? `Scenario ${a.scenarioId}`}
                          <SeverityBadge level={a.severity.level} size="lg" />
                        </h2>
                      </div>
                      {view?.incidentId && (
                        <button
                          type="button"
                          className={cn(headerAction, "ml-auto")}
                          disabled={recompute.isPending}
                          onClick={() => recompute.mutate(view.incidentId!)}
                          title="Re-evaluate the stored data with the current config"
                        >
                          <RefreshCw className={cn(recompute.isPending && "animate-spin")} aria-hidden />
                          {recompute.isPending ? "Recomputing…" : "Recompute"}
                        </button>
                      )}
                    </div>

                    <div className="mt-6 grid grid-cols-2 border-t xl:grid-cols-4 [&>*+*]:border-l max-xl:[&>*:nth-child(3)]:border-l-0 max-xl:[&>*:nth-child(n+3)]:border-t">
                      <Metric
                        label="User-visible SLI"
                        tone={sli !== null && sli >= a.objective ? "ok" : "bad"}
                        hint={`objective ${pct(a.objective, 1)}`}
                      >
                        <CountUp value={sli} format={(n) => pct(n, 3)} duration={900} />
                      </Metric>
                      <Metric
                        label="Single-window burn"
                        tone={a.ladder.singleWindow.burnRate >= 1 ? "warn" : undefined}
                        hint={`budget ${(a.ladder.errorBudget * 100).toFixed(2)}%`}
                      >
                        <CountUp
                          value={a.ladder.singleWindow.burnRate}
                          format={plain(a.ladder.singleWindow.burnRate)}
                        />
                        ×
                      </Metric>
                      <Metric
                        label="Tiers firing"
                        tone={firing > 0 ? "bad" : undefined}
                        hint="both windows must exceed"
                      >
                        {firing}
                        <span className="text-muted-foreground text-lg font-normal">
                          {" "}
                          / {a.ladder.tiers.length}
                        </span>
                      </Metric>
                      <Metric
                        label="User-visible impact"
                        hint={`${count(a.blastRadius.userVisible.count)} / ${count(a.blastRadius.userVisible.total)} requests`}
                      >
                        <CountUp value={a.blastRadius.userVisible.rate} format={pct} />
                      </Metric>
                    </div>
                  </div>
                  <div className="relative border-t px-6 py-4">
                    <div className="eyebrow mb-2" title="Measured impact and burn, never log volume">
                      Severity basis
                    </div>
                    <ul className="space-y-1 text-[13px]">
                      {a.severity.reasons.map((r) => (
                        <li key={r} className="flex gap-2.5">
                          <span
                            className="mt-[7px] size-1.5 shrink-0 rounded-full bg-[var(--tint)]"
                            aria-hidden
                          />
                          <span>{r}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </Card>

                {view?.incidentId ? (
                  <>
                    <IncidentWorkflow
                      key={view.incidentId}
                      incidentId={view.incidentId}
                      pane={section === "attribution" || section === "response" ? section : null}
                      onPlanned={() => setSection("response")}
                      onGoTo={setSection}
                      tabs={<SectionTabs value={section} onChange={setSection} />}
                    />
                    <div className={section === "impact" ? "" : "hidden"}>{impact}</div>
                    <div className={section === "timeline" ? "" : "hidden"}>
                      <HistoryTimeline incidentId={view.incidentId} />
                    </div>
                  </>
                ) : (
                  impact
                )}
              </div>
            )}
          </section>
        </main>
      </div>
    </div>
  );
}

/** The badge already shows the severity; drop it from the summary line. */
const brief = (summary: string) => summary.replace(/^SEV-\d+\s+at\s+/i, "");

function IncidentRow({ i, active, onOpen }: { i: IncidentSummary; active: boolean; onOpen: () => void }) {
  const resolved = i.status === "RESOLVED";
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-pressed={active}
      className={cn(
        "relative w-full cursor-pointer rounded-lg py-2.5 pr-2.5 pl-4 text-left text-xs transition-colors duration-150",
        active ? "bg-muted" : "hover:bg-muted/60",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "absolute top-3 bottom-3 left-1.5 w-[3px] rounded-full",
          resolved ? "bg-neutral-mark/40" : (SEV_RAIL[i.severity ?? ""] ?? "bg-ok"),
        )}
      />
      <div className="flex items-center gap-2">
        <SeverityBadge level={i.severity} muted={resolved} />
        <code className="text-muted-foreground truncate text-[11px]">{i.id}</code>
        <StatusPill status={i.status} />
      </div>
      <p
        className={cn("mt-1 line-clamp-1", resolved ? "text-muted-foreground/70" : "text-muted-foreground")}
        title={i.summary}
      >
        {brief(i.summary)}
      </p>
    </button>
  );
}

function SidebarAction({
  collapsed,
  label,
  onClick,
  Icon,
}: {
  collapsed: boolean;
  label: string;
  onClick: () => void;
  Icon: typeof Siren;
}) {
  const btn = (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className={cn(
        "text-muted-foreground hover:bg-sidebar-accent/50 hover:text-foreground flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-xs font-medium transition-colors",
        collapsed && "justify-center px-0",
      )}
    >
      <Icon className="size-4 shrink-0" aria-hidden />
      {!collapsed && label}
    </button>
  );
  return collapsed ? (
    <Tooltip>
      <TooltipTrigger asChild>{btn}</TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  ) : (
    btn
  );
}

// Lifecycle state as a coloured dot + label: amber when a human is needed, blue while the agent works,
// green once verified. Colour never carries the meaning alone — the label is always shown.
const NEEDS_HUMAN = new Set(["AWAITING_APPROVAL", "NEEDS_REVIEW", "ESCALATED"]);
function StatusPill({ status }: { status: string }) {
  const tone =
    status === "RESOLVED"
      ? { dot: "bg-ok", text: "text-ok-ink" }
      : NEEDS_HUMAN.has(status)
        ? { dot: "bg-sev-2 animate-pulse", text: "text-warn-ink" }
        : { dot: "bg-measured", text: "text-foreground/80" };
  return (
    <span
      className={cn(
        "ml-auto inline-flex shrink-0 items-center gap-1.5 text-[10px] font-semibold tracking-[0.05em] uppercase",
        tone.text,
      )}
    >
      <span className={cn("size-1.5 rounded-full", tone.dot)} aria-hidden />
      {status.replace(/_/g, " ")}
    </span>
  );
}
