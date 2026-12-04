import { useQuery } from "@tanstack/react-query";
import { Download, Gauge } from "lucide-react";
import { useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api, exportHref, type BudgetingMethod, type ObserveView } from "@/lib/api";

type Evaluation = ObserveView["aggregate"][number];
const VERDICT_TONE: Record<string, "destructive" | "secondary" | "outline"> = {
  fire: "destructive",
  guarded: "secondary",
  no_data: "secondary",
  short_history: "outline",
  ok: "outline",
};
const bst = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", {
    timeZone: "Asia/Dhaka",
    hour12: false,
    dateStyle: "short",
    timeStyle: "short",
  });
const pct = (x: number | null) => (x === null ? "—" : `${(x * 100).toFixed(2)}%`);

export function SloObserve() {
  const [method, setMethod] = useState<BudgetingMethod>("occurrences");
  const v = useQuery({ queryKey: ["observe", method], queryFn: () => api.observe(method) });
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-3">
            <Gauge className="size-5" aria-hidden /> SLOs over 72 h of 1-minute counters
            <Tabs value={method} onValueChange={(m) => setMethod(m as BudgetingMethod)} className="ml-auto">
              <TabsList>
                <TabsTrigger value="occurrences">Occurrences</TabsTrigger>
                <TabsTrigger value="timeslices">Timeslices</TabsTrigger>
              </TabsList>
            </Tabs>
            <Button asChild size="sm" variant="outline">
              <a href={exportHref("openslo", method)} target="_blank" rel="noreferrer">
                <Download aria-hidden /> OpenSLO
              </a>
            </Button>
            <Button asChild size="sm" variant="outline">
              <a href={exportHref("prometheus", method)} target="_blank" rel="noreferrer">
                <Download aria-hidden /> Prometheus rules
              </a>
            </Button>
          </CardTitle>
          <CardDescription>
            Simulated counters with a counter reset and a scrape gap. The same stored data is re-evaluated
            when the budgeting method or config changes.
          </CardDescription>
        </CardHeader>
        {v.data && (
          <CardContent className="space-y-3">
            <Alert>
              <AlertTitle>Leading indicator</AlertTitle>
              <AlertDescription>
                {v.data.leading.reading}
                {v.data.leading.latencyFirstFire && ` (latency ${bst(v.data.leading.latencyFirstFire)} BST`}
                {v.data.leading.firstErrorBurn && `, availability ${bst(v.data.leading.firstErrorBurn)} BST)`}
              </AlertDescription>
            </Alert>
            <Alert>
              <AlertTitle>Per-merchant SLI</AlertTitle>
              <AlertDescription>{v.data.merchantReading}</AlertDescription>
            </Alert>
            <Timeline data={v.data.timeline} />
          </CardContent>
        )}
      </Card>
      {v.isLoading && <Skeleton className="h-64 w-full" />}
      {v.data && (
        <>
          <div className="grid gap-6 xl:grid-cols-2">
            {v.data.aggregate.map((e) => (
              <TierCard key={e.id} e={e} />
            ))}
          </div>
          <MerchantTable merchants={v.data.merchants} />
        </>
      )}
    </div>
  );
}

function TierCard({ e }: { e: Evaluation }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {e.kind} · {e.subject}
          <Badge variant={e.firing ? "destructive" : "outline"} className="ml-auto">
            {e.firing ? "burning" : "healthy now"}
          </Badge>
        </CardTitle>
        <CardDescription>
          objective {(e.objective * 100).toFixed(2)}% · good {pct(e.goodRatio)} of {e.events.toLocaleString()}{" "}
          events · budget spent {(e.budgetSpent * 100).toFixed(1)}% · {e.resets.length} counter reset(s) ·{" "}
          {e.gaps.length} scrape gap(s)
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Tier</TableHead>
              <TableHead className="text-right">Occurrences</TableHead>
              <TableHead className="text-right">Timeslices</TableHead>
              <TableHead>Verdict</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {e.tiers.map((t) => (
              <TableRow key={t.tier}>
                <TableCell>
                  {t.tier} <span className="text-muted-foreground text-xs">{t.threshold}x</span>
                </TableCell>
                <TableCell className="text-right text-xs tabular-nums">
                  {t.occurrences.longBurn.toFixed(1)}x / {t.occurrences.shortBurn.toFixed(1)}x
                </TableCell>
                <TableCell className="text-right text-xs tabular-nums">
                  {t.timeslices.longBurn.toFixed(1)}x / {t.timeslices.shortBurn.toFixed(1)}x
                </TableCell>
                <TableCell title={t.explanation}>
                  <Badge variant={VERDICT_TONE[t.verdict] ?? "outline"}>{t.verdict.replace("_", " ")}</Badge>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <div>
          <p className="text-sm font-medium">Alert history</p>
          <ul className="text-muted-foreground space-y-0.5 text-xs">
            {e.episodes.length === 0 && <li>none</li>}
            {e.episodes.map((x) => (
              <li key={`${x.kind}-${x.tier}-${x.from}`}>
                <Badge variant={x.kind === "burn" ? "destructive" : "secondary"} className="mr-1">
                  {x.kind === "no_data" ? "no data" : x.kind === "guarded" ? "guarded" : `tier ${x.tier}`}
                </Badge>
                {bst(x.from)} → {x.to ? bst(x.to) : "now"} BST · {x.detail}
              </li>
            ))}
          </ul>
        </div>
      </CardContent>
    </Card>
  );
}

function MerchantTable({ merchants }: { merchants: readonly Evaluation[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Per-merchant availability</CardTitle>
        <CardDescription>
          A merchant can burn inside a healthy aggregate; low-traffic merchants are guarded
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Merchant</TableHead>
              <TableHead className="text-right">Events (72 h)</TableHead>
              <TableHead className="text-right">Good</TableHead>
              <TableHead>Tiers 1–4 now</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {merchants.map((m) => (
              <TableRow key={m.id} className={m.firing ? "bg-destructive/5" : undefined}>
                <TableCell className="font-medium">{m.subject.replace("merchant=", "")}</TableCell>
                <TableCell className="text-right tabular-nums">{m.events.toLocaleString()}</TableCell>
                <TableCell className="text-right tabular-nums">{pct(m.goodRatio)}</TableCell>
                <TableCell className="space-x-1">
                  {m.tiers.map((t) => (
                    <Badge key={t.tier} variant={VERDICT_TONE[t.verdict] ?? "outline"} title={t.explanation}>
                      {t.verdict.replace("_", " ")}
                    </Badge>
                  ))}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

/** Hourly good ratio of both aggregate SLIs. One axis (both are ratios); gaps are drawn as breaks. */
function Timeline({ data }: { data: ObserveView["timeline"] }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 720;
  const H = 180;
  const pad = { l: 44, r: 12, t: 10, b: 22 };
  const values = data.flatMap((d) => [d.availability, d.latency]).filter((x): x is number => x !== null);
  const min = Math.min(0.9, ...values);
  const x = (i: number) => pad.l + (i / Math.max(1, data.length - 1)) * (W - pad.l - pad.r);
  const y = (v: number) => pad.t + (1 - (v - min) / (1 - min)) * (H - pad.t - pad.b);
  const path = (key: "availability" | "latency") =>
    data
      .map((d, i) => {
        const v = d[key];
        if (v === null) return "";
        const prev = i > 0 ? data[i - 1]![key] : null;
        return `${prev === null ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
      })
      .join(" ");
  const series = [
    {
      key: "availability" as const,
      label: "Availability (good / valid)",
      color: "oklch(0.55 0.15 250)",
      dash: "",
    },
    {
      key: "latency" as const,
      label: "Latency (≤ threshold / valid)",
      color: "oklch(0.62 0.17 50)",
      dash: "5 3",
    },
  ];
  const h = hover !== null ? data[hover] : null;
  return (
    <figure className="space-y-2">
      <figcaption className="flex flex-wrap items-center gap-4 text-xs">
        <span className="font-medium">Hourly good ratio, aggregate</span>
        {series.map((s) => (
          <span key={s.key} className="inline-flex items-center gap-1.5">
            <svg width="18" height="6" aria-hidden>
              <line x1="0" y1="3" x2="18" y2="3" stroke={s.color} strokeWidth="2" strokeDasharray={s.dash} />
            </svg>
            {s.label}
          </span>
        ))}
        {h && (
          <span className="text-muted-foreground ml-auto tabular-nums">
            {bst(h.at)} BST · availability {pct(h.availability)} · latency {pct(h.latency)}
          </span>
        )}
      </figcaption>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full"
        role="img"
        aria-label="Hourly good ratio over 72 hours"
      >
        {[min, (min + 1) / 2, 1].map((v) => (
          <g key={v}>
            <line x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} stroke="currentColor" strokeOpacity="0.1" />
            <text x={pad.l - 6} y={y(v) + 3} textAnchor="end" fontSize="10" fill="currentColor" opacity="0.6">
              {(v * 100).toFixed(1)}%
            </text>
          </g>
        ))}
        {[0, 24, 48, 71].map((i) =>
          data[i] ? (
            <text
              key={i}
              x={x(i)}
              y={H - 6}
              textAnchor="middle"
              fontSize="10"
              fill="currentColor"
              opacity="0.6"
            >
              {bst(data[i]!.at)}
            </text>
          ) : null,
        )}
        {series.map((s) => (
          <path
            key={s.key}
            d={path(s.key)}
            fill="none"
            stroke={s.color}
            strokeWidth="2"
            strokeDasharray={s.dash}
            strokeLinejoin="round"
          />
        ))}
        {hover !== null && (
          <line
            x1={x(hover)}
            x2={x(hover)}
            y1={pad.t}
            y2={H - pad.b}
            stroke="currentColor"
            strokeOpacity="0.3"
          />
        )}
        {data.map((_, i) => (
          <rect
            key={i}
            x={x(i) - (W - pad.l - pad.r) / data.length / 2}
            y={pad.t}
            width={(W - pad.l - pad.r) / data.length}
            height={H - pad.t - pad.b}
            fill="transparent"
            onMouseEnter={() => setHover(i)}
            onMouseLeave={() => setHover(null)}
          />
        ))}
      </svg>
    </figure>
  );
}
