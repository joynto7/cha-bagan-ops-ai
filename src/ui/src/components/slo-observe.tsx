import { useQuery } from "@tanstack/react-query";
import { Download, Gauge, History, Store, TrendingUp, type LucideIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { EmptyState, Pill, Section, Segmented, Stat, thClass, type Tone } from "@/components/panel";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api, exportHref, type BudgetingMethod, type ObserveView } from "@/lib/api";
import { cn } from "@/lib/utils";

type Evaluation = ObserveView["aggregate"][number];
type Tier = Evaluation["tiers"][number];
type Episode = Evaluation["episodes"][number];

const VERDICT_TONE: Record<string, Tone> = {
  fire: "bad",
  guarded: "warn",
  no_data: "warn",
  short_history: "idle",
  ok: "ok",
};
const METHODS = ["occurrences", "timeslices"] as const satisfies readonly BudgetingMethod[];

const TZ = "Asia/Dhaka";
/** "3 Dec, 21:40" in BST. */
const when = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", {
    timeZone: TZ,
    hour12: false,
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-GB", {
    timeZone: TZ,
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
  });
const dayKey = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { timeZone: TZ });
const pct = (x: number | null, d = 2) => (x === null ? "—" : `${(x * 100).toFixed(d)}%`);
const span = (s: number) =>
  s % 86400 === 0 ? `${s / 86400}d` : s % 3600 === 0 ? `${s / 3600}h` : `${s / 60}m`;
const minutesBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 60_000);
/** Server details quote raw UTC instants; show them in BST like the rest of the console. */
const localiseIso = (text: string) =>
  text.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z/g, (iso) => `${when(iso)} BST`);
const titleCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function SloObserve() {
  const [method, setMethod] = useState<BudgetingMethod>("occurrences");
  const v = useQuery({ queryKey: ["observe", method], queryFn: () => api.observe(method) });
  const d = v.data;
  const burningMerchants = d?.merchants.filter((m) => m.firing).length ?? 0;

  return (
    <div className="stagger space-y-6">
      <Section
        icon={Gauge}
        eyebrow="Service level objectives · 72 h"
        title="SLOs over 72 h of 1-minute counters"
        description="Simulated counters with a counter reset and a scrape gap. The same stored data is re-evaluated when the budgeting method or config changes."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Segmented
              value={method}
              options={METHODS}
              onChange={setMethod}
              label={titleCase}
              ariaLabel="Budgeting method"
            />
            <ExportLink href={exportHref("openslo", method)}>OpenSLO</ExportLink>
            <ExportLink href={exportHref("prometheus", method)}>Prometheus rules</ExportLink>
          </div>
        }
      >
        {d ? (
          <>
            <div className="grid gap-3 p-6 pb-0 md:grid-cols-2">
              <Insight
                icon={TrendingUp}
                eyebrow="Leading indicator"
                headline={
                  d.leading.leadMinutes !== null
                    ? `Latency led availability by ${d.leading.leadMinutes} min`
                    : "No lead between the SLIs"
                }
                tone={d.leading.leadMinutes !== null ? "warn" : "idle"}
                meta={
                  d.leading.latencyFirstFire || d.leading.firstErrorBurn ? (
                    <>
                      {d.leading.latencyFirstFire && <span>latency {when(d.leading.latencyFirstFire)}</span>}
                      {d.leading.firstErrorBurn && <span>availability {when(d.leading.firstErrorBurn)}</span>}
                      <span>BST</span>
                    </>
                  ) : undefined
                }
              >
                {d.leading.reading}
              </Insight>
              <Insight
                icon={Store}
                eyebrow="Per-merchant SLI"
                headline={
                  burningMerchants > 0
                    ? `${burningMerchants} merchant${burningMerchants === 1 ? "" : "s"} burning inside a healthy aggregate`
                    : "No merchant burning"
                }
                tone={burningMerchants > 0 ? "bad" : "ok"}
              >
                {d.merchantReading}
              </Insight>
            </div>
            <Timeline data={d.timeline} />
          </>
        ) : v.isError ? (
          <EmptyState icon={Gauge} title="SLO evaluation unavailable" detail={(v.error as Error).message} />
        ) : (
          <div className="space-y-3 p-6">
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-56 w-full" />
          </div>
        )}
      </Section>

      {v.isLoading && (
        <div className="grid gap-6 xl:grid-cols-2">
          <Skeleton className="h-96 w-full rounded-xl" />
          <Skeleton className="h-96 w-full rounded-xl" />
        </div>
      )}
      {d && (
        <>
          <div className="grid gap-6 xl:grid-cols-2">
            {d.aggregate.map((e) => (
              <SloCard key={e.id} e={e} method={method} />
            ))}
          </div>
          <MerchantTable merchants={d.merchants} />
        </>
      )}
    </div>
  );
}

function ExportLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="text-muted-foreground hover:text-foreground hover:bg-muted inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors"
    >
      <Download className="size-3.5" aria-hidden />
      {children}
    </a>
  );
}

function Insight({
  icon: Icon,
  eyebrow,
  headline,
  tone,
  meta,
  children,
}: {
  icon: LucideIcon;
  eyebrow: string;
  headline: string;
  tone: Tone;
  meta?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="bg-muted/30 flex gap-3 rounded-xl border p-4">
      <span
        className={cn(
          "grid size-8 shrink-0 place-items-center rounded-lg",
          tone === "bad" && "bg-sev-1/10 text-bad-ink",
          tone === "warn" && "bg-sev-2/10 text-warn-ink",
          tone === "ok" && "bg-ok/10 text-ok-ink",
          tone === "idle" && "bg-muted text-muted-foreground",
        )}
      >
        <Icon className="size-4" aria-hidden />
      </span>
      <div className="min-w-0">
        <div className="eyebrow">{eyebrow}</div>
        <div className="mt-0.5 text-[14px] font-semibold tracking-[-0.01em]">{headline}</div>
        <p className="text-muted-foreground mt-1 text-xs leading-relaxed">{children}</p>
        {meta && (
          <div className="text-muted-foreground mt-2 flex flex-wrap gap-x-3 gap-y-1 font-mono text-[11px] tabular-nums">
            {meta}
          </div>
        )}
      </div>
    </div>
  );
}

function BurnCell({
  long,
  short,
  threshold,
  active,
}: {
  long: number;
  short: number;
  threshold: number;
  active: boolean;
}) {
  const hot = (x: number) => (x >= threshold ? "text-bad-ink font-semibold" : undefined);
  return (
    <TableCell
      className={cn("text-right tabular-nums", active ? "text-[13px]" : "text-muted-foreground text-xs")}
    >
      <span className={active ? hot(long) : undefined}>{long.toFixed(1)}×</span>
      <span className="text-muted-foreground/60"> / </span>
      <span className={active ? hot(short) : undefined}>{short.toFixed(1)}×</span>
    </TableCell>
  );
}

function TierRow({ t, method }: { t: Tier; method: BudgetingMethod }) {
  return (
    <TableRow className={t.verdict === "fire" ? "bg-sev-1/[0.04]" : undefined}>
      <TableCell className="pl-6">
        <div className="flex items-baseline gap-2">
          <span className="text-[13px] font-semibold">Tier {t.tier}</span>
          <span className="text-muted-foreground text-xs tabular-nums">{t.threshold}×</span>
        </div>
        <div className="text-muted-foreground font-mono text-[11px]">
          {span(t.longWindowSeconds)} & {span(t.shortWindowSeconds)}
        </div>
      </TableCell>
      <BurnCell
        long={t.occurrences.longBurn}
        short={t.occurrences.shortBurn}
        threshold={t.threshold}
        active={method === "occurrences"}
      />
      <BurnCell
        long={t.timeslices.longBurn}
        short={t.timeslices.shortBurn}
        threshold={t.threshold}
        active={method === "timeslices"}
      />
      <TableCell className="pr-6 text-right" title={t.explanation}>
        <Pill tone={VERDICT_TONE[t.verdict] ?? "idle"} pulse={t.verdict === "fire"}>
          {t.verdict.replace("_", " ")}
        </Pill>
      </TableCell>
    </TableRow>
  );
}

function EpisodeItem({ x, last }: { x: Episode; last: boolean }) {
  const tone: Tone = x.kind === "burn" ? "bad" : "warn";
  const label = x.kind === "no_data" ? "No data" : x.kind === "guarded" ? "Guarded" : `Tier ${x.tier}`;
  const end = x.to ? (dayKey(x.to) === dayKey(x.from) ? clock(x.to) : when(x.to)) : "now";
  const mins = x.to ? minutesBetween(x.from, x.to) : null;
  return (
    <li className="relative pb-4 pl-6 last:pb-0">
      {!last && <span className="bg-border absolute top-2 bottom-0 left-[5px] w-px" aria-hidden />}
      <span
        className={cn(
          "ring-card absolute top-[5px] left-0 size-[11px] rounded-full ring-4",
          tone === "bad" ? "bg-sev-1" : "bg-sev-2",
        )}
        aria-hidden
      />
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className={cn("text-[13px] font-semibold", tone === "bad" ? "text-bad-ink" : "text-warn-ink")}>
          {label}
        </span>
        <span className="text-[13px] tabular-nums">
          {when(x.from)} → {end}
        </span>
        <span className="text-muted-foreground text-xs">BST</span>
        {mins !== null && (
          <span className="bg-muted text-muted-foreground rounded-md px-1.5 py-0.5 text-[11px] font-medium tabular-nums">
            {mins} min
          </span>
        )}
      </div>
      <p className="text-muted-foreground mt-0.5 text-xs">{localiseIso(x.detail)}</p>
    </li>
  );
}

function SloCard({ e, method }: { e: Evaluation; method: BudgetingMethod }) {
  const meets = e.goodRatio !== null && e.goodRatio >= e.objective;
  const spent = Math.min(1, Math.max(0, e.budgetSpent));
  return (
    <Card className="card-edge gap-0 overflow-hidden py-0">
      <div className="flex items-start justify-between gap-4 px-6 pt-5 pb-4">
        <div className="min-w-0">
          <div className="eyebrow">{e.kind} SLO</div>
          <h3 className="mt-0.5 truncate font-mono text-[15px] font-semibold">{e.subject}</h3>
        </div>
        <Pill tone={e.firing ? "bad" : "ok"} pulse={e.firing}>
          {e.firing ? "burning" : "healthy now"}
        </Pill>
      </div>

      <div className="bg-border grid grid-cols-2 gap-px border-t sm:grid-cols-4 xl:grid-cols-2 2xl:grid-cols-4 [&>*]:bg-card">
        <Stat label="Objective" value={pct(e.objective)} hint={`${e.events.toLocaleString()} events`} />
        <Stat
          label="Good"
          value={pct(e.goodRatio)}
          tone={e.goodRatio === null ? undefined : meets ? "ok" : "bad"}
          hint={`${e.badEvents.toLocaleString()} bad`}
        />
        <div className="min-w-0 px-6 py-4">
          <div className="eyebrow">Budget spent</div>
          <div
            className={cn(
              "mt-2 text-[24px] leading-none font-semibold tracking-[-0.02em] tabular-nums",
              spent >= 1 ? "text-bad-ink" : spent >= 0.5 ? "text-warn-ink" : undefined,
            )}
          >
            {(e.budgetSpent * 100).toFixed(1)}%
          </div>
          <div className="bg-muted mt-2.5 h-1.5 overflow-hidden rounded-full">
            <div
              className={cn(
                "h-full rounded-full",
                spent >= 1 ? "bg-sev-1" : spent >= 0.5 ? "bg-sev-2" : "bg-primary",
              )}
              style={{ width: `${Math.max(2, spent * 100)}%` }}
            />
          </div>
        </div>
        <Stat
          label="Data quality"
          value={
            <span className="text-[17px]">
              {e.resets.length} reset{e.resets.length === 1 ? "" : "s"}
            </span>
          }
          hint={`${e.gaps.length} scrape gap${e.gaps.length === 1 ? "" : "s"} handled`}
        />
      </div>

      <div className="border-t">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className={thClass}>Burn tier</TableHead>
              {METHODS.map((m) => (
                <TableHead
                  key={m}
                  className={cn(thClass, "text-right", m === method && "text-primary")}
                  title={m === method ? "budgeting method in use" : undefined}
                >
                  {m} <span className="font-normal normal-case opacity-70">long / short</span>
                </TableHead>
              ))}
              <TableHead className={cn(thClass, "text-right")}>Verdict</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {e.tiers.map((t) => (
              <TierRow key={t.tier} t={t} method={method} />
            ))}
          </TableBody>
        </Table>
      </div>

      <div className="border-t px-6 py-5">
        <div className="mb-3 flex items-center gap-2">
          <History className="text-muted-foreground size-4" aria-hidden />
          <span className="text-[13px] font-semibold">Alert history</span>
          <span className="text-muted-foreground text-xs">
            {e.episodes.length} episode{e.episodes.length === 1 ? "" : "s"}
          </span>
        </div>
        {e.episodes.length === 0 ? (
          <p className="text-muted-foreground text-xs">No alert fired in the 72 h history.</p>
        ) : (
          <ol>
            {e.episodes.map((x, i) => (
              <EpisodeItem key={`${x.kind}-${x.tier}-${x.from}`} x={x} last={i === e.episodes.length - 1} />
            ))}
          </ol>
        )}
      </div>
    </Card>
  );
}

function MerchantTable({ merchants }: { merchants: readonly Evaluation[] }) {
  return (
    <Section
      icon={Store}
      eyebrow="Per-merchant SLI"
      title="Per-merchant availability"
      description="A merchant can burn inside a healthy aggregate; low-traffic merchants are guarded"
    >
      {merchants.length === 0 ? (
        <EmptyState icon={Store} title="No merchant series in the window" />
      ) : (
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className={thClass}>Merchant</TableHead>
              <TableHead className={cn(thClass, "text-right")}>Events (72 h)</TableHead>
              <TableHead className={cn(thClass, "text-right")}>Good</TableHead>
              <TableHead className={thClass}>Tiers 1–4 now</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {merchants.map((m) => (
              <TableRow key={m.id} className={m.firing ? "bg-sev-1/[0.04]" : undefined}>
                <TableCell className="pl-6">
                  <div className="flex items-center gap-2">
                    <span
                      className={cn("size-1.5 rounded-full", m.firing ? "bg-sev-1" : "bg-ok")}
                      aria-hidden
                    />
                    <span className="font-mono text-[13px] font-medium">
                      {m.subject.replace("merchant=", "")}
                    </span>
                  </div>
                </TableCell>
                <TableCell className="text-right tabular-nums">{m.events.toLocaleString()}</TableCell>
                <TableCell
                  className={cn(
                    "text-right tabular-nums",
                    m.goodRatio !== null && m.goodRatio < m.objective && "text-bad-ink font-semibold",
                  )}
                >
                  {pct(m.goodRatio)}
                </TableCell>
                <TableCell className="pr-6">
                  <div className="flex flex-wrap gap-1.5">
                    {m.tiers.map((t) => (
                      <span key={t.tier} title={`Tier ${t.tier}: ${t.explanation}`}>
                        <Pill tone={VERDICT_TONE[t.verdict] ?? "idle"}>
                          <span className="opacity-60">T{t.tier}</span> {t.verdict.replace("_", " ")}
                        </Pill>
                      </span>
                    ))}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Section>
  );
}

/**
 * Hourly good ratio of both aggregate SLIs. One axis (both are ratios); gaps are drawn as breaks.
 * The plot stretches to the card width, so text lives in HTML (never scaled with the SVG).
 */
function Timeline({ data }: { data: ObserveView["timeline"] }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 1000;
  const H = 240;
  const values = data.flatMap((d) => [d.availability, d.latency]).filter((x): x is number => x !== null);
  // Round the floor down to a 5 % step so the axis reads as clean numbers.
  const min = Math.min(0.95, Math.floor(Math.min(1, ...values) * 20) / 20);
  const xf = (i: number) => i / Math.max(1, data.length - 1);
  const yf = (v: number) => 1 - (v - min) / (1 - min);
  const series = [
    {
      key: "availability" as const,
      label: "Availability",
      sub: "good / valid",
      color: "var(--series-a)",
      dash: "",
    },
    {
      key: "latency" as const,
      label: "Latency",
      sub: "≤ threshold / valid",
      color: "var(--series-b)",
      dash: "6 4",
    },
  ];
  const path = (key: "availability" | "latency") =>
    data
      .map((d, i) => {
        const v = d[key];
        if (v === null) return "";
        const prev = i > 0 ? data[i - 1]![key] : null;
        return `${prev === null ? "M" : "L"}${(xf(i) * W).toFixed(1)},${(yf(v) * H).toFixed(1)}`;
      })
      .join(" ");
  const area = (key: "availability" | "latency") => {
    const pts = data.map((d, i) => (d[key] === null ? null : ([xf(i) * W, yf(d[key]!) * H] as const)));
    const valid = pts.filter((p): p is readonly [number, number] => p !== null);
    if (valid.length < 2) return "";
    return `M${valid[0]![0]},0 ${valid.map(([x, y]) => `L${x.toFixed(1)},${y.toFixed(1)}`).join(" ")} L${valid.at(-1)![0]},0 Z`;
  };
  const ticks = [1, (1 + min) / 2, min];
  const xTicks = [0, 24, 48, data.length - 1].filter((i, k, a) => data[i] && a.indexOf(i) === k);
  const h = hover !== null ? data[hover] : null;

  return (
    <figure className="px-6 pt-5 pb-6">
      <figcaption className="mb-4 flex flex-wrap items-center gap-x-5 gap-y-2">
        <span className="text-[13px] font-semibold">Hourly good ratio · aggregate</span>
        {series.map((s) => (
          <span key={s.key} className="text-muted-foreground inline-flex items-center gap-2 text-xs">
            <svg width="20" height="6" aria-hidden>
              <line
                x1="0"
                y1="3"
                x2="20"
                y2="3"
                stroke={s.color}
                strokeWidth="2.5"
                strokeDasharray={s.dash}
              />
            </svg>
            <span className="text-foreground font-medium">{s.label}</span>
            <span>{s.sub}</span>
          </span>
        ))}
      </figcaption>

      <div className="flex gap-3">
        <div
          className="text-muted-foreground relative w-12 shrink-0 text-right text-[11px] tabular-nums"
          style={{ height: H }}
        >
          {ticks.map((v) => (
            <span key={v} className="absolute right-0 -translate-y-1/2" style={{ top: `${yf(v) * 100}%` }}>
              {(v * 100).toFixed(1)}%
            </span>
          ))}
        </div>
        <div className="relative min-w-0 flex-1">
          <svg
            viewBox={`0 0 ${W} ${H}`}
            preserveAspectRatio="none"
            className="block w-full overflow-visible"
            style={{ height: H }}
            role="img"
            aria-label="Hourly good ratio over 72 hours"
            onMouseLeave={() => setHover(null)}
          >
            <defs>
              {series.map((s) => (
                <linearGradient key={s.key} id={`slo-fill-${s.key}`} x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0%" stopColor={s.color} stopOpacity="0.04" />
                  <stop offset="100%" stopColor={s.color} stopOpacity="0.22" />
                </linearGradient>
              ))}
            </defs>
            {ticks.map((v) => (
              <line
                key={v}
                x1={0}
                x2={W}
                y1={yf(v) * H}
                y2={yf(v) * H}
                stroke="currentColor"
                strokeOpacity={v === min ? 0.14 : 0.07}
                strokeDasharray={v === min ? "" : "3 4"}
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {series.map((s) => (
              <path key={`a-${s.key}`} d={area(s.key)} fill={`url(#slo-fill-${s.key})`} />
            ))}
            {series.map((s) => (
              <path
                key={s.key}
                d={path(s.key)}
                fill="none"
                stroke={s.color}
                strokeWidth="2"
                strokeDasharray={s.dash}
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {hover !== null && (
              <line
                x1={xf(hover) * W}
                x2={xf(hover) * W}
                y1={0}
                y2={H}
                stroke="currentColor"
                strokeOpacity="0.25"
                vectorEffect="non-scaling-stroke"
              />
            )}
            {data.map((_, i) => (
              <rect
                key={i}
                x={xf(i) * W - W / data.length / 2}
                y={0}
                width={W / data.length}
                height={H}
                fill="transparent"
                onMouseEnter={() => setHover(i)}
              />
            ))}
          </svg>

          {h &&
            hover !== null &&
            series.map((s) =>
              h[s.key] === null ? null : (
                <span
                  key={s.key}
                  className="ring-card pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2"
                  style={{ left: `${xf(hover) * 100}%`, top: yf(h[s.key]!) * H, background: s.color }}
                  aria-hidden
                />
              ),
            )}
          {h && hover !== null && (
            <div
              className="bg-popover text-popover-foreground pointer-events-none absolute top-2 z-10 rounded-lg border px-3 py-2 text-xs shadow-lg"
              style={
                xf(hover) > 0.6
                  ? { right: `calc(${(1 - xf(hover)) * 100}% + 12px)` }
                  : { left: `calc(${xf(hover) * 100}% + 12px)` }
              }
            >
              <div className="mb-1 font-medium tabular-nums">{when(h.at)} BST</div>
              {series.map((s) => (
                <div key={s.key} className="flex items-center justify-between gap-4 tabular-nums">
                  <span className="text-muted-foreground inline-flex items-center gap-1.5">
                    <span className="size-2 rounded-full" style={{ background: s.color }} aria-hidden />
                    {s.label}
                  </span>
                  <span className="font-medium">{pct(h[s.key])}</span>
                </div>
              ))}
            </div>
          )}

          <div className="text-muted-foreground relative mt-2 h-4 text-[11px] tabular-nums">
            {xTicks.map((i, k) => (
              <span
                key={i}
                className={cn(
                  "absolute whitespace-nowrap",
                  k === 0 ? "" : k === xTicks.length - 1 ? "-translate-x-full" : "-translate-x-1/2",
                )}
                style={{ left: `${xf(i) * 100}%` }}
              >
                {when(data[i]!.at)}
              </span>
            ))}
          </div>
        </div>
      </div>
    </figure>
  );
}
