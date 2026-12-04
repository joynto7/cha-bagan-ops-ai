/**
 * SIMULATED advanced fixtures for CP5 (statement §18, §21): scenarios I, J, K, L, N, O, P, the R10 variants
 * (fixtures/advanced/variants/) and 72 h of 1-minute counters for the R8 SLO evaluator.
 * Called from tools/make-fixtures.ts with the same seed. A different seed moves every record ID, SHA, trace
 * ID, change-record number, actor-independent count and timestamp jitter; the platform hard-codes none of it.
 * Ground truth is NOT written anywhere: the files hold telemetry and change events only.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type Rand = () => number;

export function writeAdvanced(root: string, seed: number): void {
  let a = (seed ^ 0x5bd1e995) >>> 0;
  const rand: Rand = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const hex = (n: number) => Array.from({ length: n }, () => Math.floor(rand() * 16).toString(16)).join("");
  const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
  let counter = int(100, 600);
  const id = (prefix: string) => `${prefix}-${++counter}`;
  const jitter = int(0, 9); // minutes; moves every timeline with the seed

  const dir = join(root, "advanced");
  const vdir = join(dir, "variants");
  mkdirSync(vdir, { recursive: true });
  const index: Record<string, unknown>[] = [];

  // ------------------------------------------------------------------ builders
  const base = Date.parse("2026-12-04T03:00:00Z") + jitter * 60_000;
  const t = (min: number) => new Date(base + min * 60_000).toISOString();
  const trace = () => hex(32);
  const spanId = () => hex(16);

  interface Case {
    id: string;
    title: string;
    variant_of: string | null;
    window: { start: string; end: string };
    services: string[];
    calls: { from: string; to: string }[];
    responses: unknown[];
    changes: unknown[];
    signals: unknown[];
    spans: unknown[];
    logs: unknown[];
    alerts: unknown[];
    counters: unknown;
  }
  const newCase = (
    idv: string,
    title: string,
    start: number,
    end: number,
    services: string[],
    variantOf: string | null = null,
  ): Case => ({
    id: idv,
    title,
    variant_of: variantOf,
    window: { start: t(start), end: t(end) },
    services,
    calls: [],
    responses: [],
    changes: [],
    signals: [],
    spans: [],
    logs: [],
    alerts: [],
    counters: null,
  });

  interface RespOpts {
    protocol?: "http1" | "http2" | "grpc";
    grpc?: number | null;
    traces?: string[];
    requests?: string[];
  }
  const resp = (
    c: Case,
    reporter: string,
    source: string,
    destination: string,
    route: string,
    status: number,
    flags: string | null,
    count: number,
    from: number,
    to: number,
    o: RespOpts = {},
  ) =>
    c.responses.push({
      id: id("ACC"),
      first_seen: t(from),
      last_seen: t(to),
      reporter,
      source,
      destination,
      route,
      status,
      response_flags: flags,
      grpc_status: o.grpc ?? null,
      protocol: o.protocol ?? "http1",
      count,
      trace_ids: o.traces ?? [],
      request_ids: o.requests ?? [],
    });

  interface ChangeOpts {
    source: "git" | "gitops" | "k8s-audit" | "feature-flag";
    at: number;
    kind: string;
    name: string;
    service: string;
    field: string | null;
    from: string | null;
    to: string | null;
    sha?: string | null;
    author?: string | null;
    committer?: string | null;
    coAuthors?: string[];
    merger?: string | null;
    appliedBy?: string | null;
    changeRecord?: string | null;
    message: string;
  }
  const change = (c: Case, o: ChangeOpts) =>
    c.changes.push({
      id: id("CHG-EVT"),
      source: o.source,
      effective_at: t(o.at),
      recorded_at: t(o.at),
      object_kind: o.kind,
      object_name: o.name,
      service: o.service,
      field: o.field,
      from: o.from,
      to: o.to,
      sha: o.sha ?? null,
      author: o.author ?? null,
      committer: o.committer ?? o.author ?? null,
      co_authors: o.coAuthors ?? [],
      merger: o.merger ?? null,
      applied_by: o.appliedBy ?? null,
      change_record: o.changeRecord ?? null,
      message: o.message,
    });
  /** A Git commit plus the GitOps sync that applied it (two events, one SHA). */
  const gitopsChange = (c: Case, o: Omit<ChangeOpts, "source">, mergeLeadMin = 3) => {
    const sha = o.sha ?? hex(40);
    change(c, { ...o, source: "git", at: o.at - mergeLeadMin, sha });
    change(c, {
      ...o,
      source: "gitops",
      sha,
      appliedBy: "system:serviceaccount:argocd:argocd-application-controller",
    });
  };

  const signal = (
    c: Case,
    name: string,
    labels: Record<string, string>,
    from: number,
    minutes: number,
    step: number,
    value: (min: number) => number | null,
    exemplars: Record<number, string> = {},
  ) =>
    c.signals.push({
      id: id("SIG"),
      name,
      labels,
      start: t(from),
      step_seconds: step * 60,
      values: Array.from({ length: Math.floor(minutes / step) }, (_, i) => value(from + i * step)),
      exemplars,
    });

  /** CLIENT span (+ optional SERVER child) for one call. */
  const call = (
    c: Case,
    traceId: string,
    caller: string,
    callee: string,
    at: number,
    status: number | null,
    flags: string,
    reached: boolean,
    requestId?: string,
    extra: Record<string, string | number | boolean> = {},
  ) => {
    const client = spanId();
    c.spans.push({
      id: id("SPN"),
      trace_id: traceId,
      span_id: client,
      parent_span_id: null,
      service: caller,
      span_kind: "CLIENT",
      started_at: t(at),
      status_code: status,
      attributes: {
        "peer.service": `outbound|8080||${callee}.prod.svc.cluster.local`,
        "envoy.response_flags": flags,
        ...(requestId ? { "http.request_id": requestId } : {}),
        ...extra,
      },
    });
    if (reached)
      c.spans.push({
        id: id("SPN"),
        trace_id: traceId,
        span_id: spanId(),
        parent_span_id: client,
        service: callee,
        span_kind: "SERVER",
        started_at: t(at),
        status_code: status,
        attributes: { "envoy.response_flags": "-" },
      });
  };
  const log = (
    c: Case,
    service: string,
    level: string,
    at: number,
    message: string,
    traceId: string | null,
    requestId: string | null = null,
  ) =>
    c.logs.push({
      id: id("LOG"),
      at: t(at),
      service,
      level,
      message,
      trace_id: traceId,
      request_id: requestId,
      labels: { app: service },
    });

  const save = (c: Case, sub: string, requirements: string[]) => {
    const file = `${sub}case-${c.id}.json`;
    writeFileSync(join(dir, file), JSON.stringify(c));
    index.push({ id: c.id, title: c.title, file, variant_of: c.variant_of, requirements });
  };

  const human = (n: number) =>
    ["rahim.dev", "nadia.lead", "tanvir.pm", "farhana.sre", "mitu.dev", "sakib.ops"][n]!;
  const ARGO = "system:serviceaccount:argocd:argocd-application-controller";
  const ROUTES = [
    "/v1/transfers",
    "/v1/fx-quote",
    "/v1/balance",
    "/v1/kyc/verify",
    "/v1/statements",
    "/v1/merchants",
  ];

  // ------------------------------------------------------------------ I / pool overflow vs app deploy
  /** Shared shape for I and its variants: a pool cut and an app deploy 6 minutes apart; UO dominates. */
  function poolVsDeploy(
    cid: string,
    title: string,
    variantOf: string | null,
    o: {
      flags?: (f: string) => string | null;
      callerReporter?: string;
      protocol?: "http1" | "grpc";
      poolField?: string;
      poolFrom?: string;
      poolTo?: string;
      demandPeak?: number;
      authorship?: { author: string; coAuthors: string[]; committer: string };
      emergency?: boolean;
    } = {},
  ): Case {
    const c = newCase(cid, title, 0, 30, ["gateway-edge", "payments-api", "ledger-service"], variantOf);
    c.calls.push(
      { from: "gateway-edge", to: "payments-api" },
      { from: "payments-api", to: "ledger-service" },
    );
    const onset = 20;
    const flags = o.flags ?? ((f: string) => f);
    const rep = o.callerReporter ?? "source";
    const grpc = o.protocol === "grpc";
    const uo = int(3900, 4400);
    const app = int(25, 60);
    const uoTraces = Array.from({ length: 4 }, trace);
    const appTraces = Array.from({ length: 2 }, trace);
    const reqs = Array.from({ length: 2 }, () => `${hex(8)}-${hex(4)}-${hex(4)}`);
    const st = (s: number) => (grpc ? 200 : s);
    const opts = (traces: string[], requests: string[] = []) => ({
      protocol: o.protocol ?? "http1",
      grpc: grpc ? 14 : null,
      traces,
      requests,
    });
    resp(
      c,
      rep,
      "gateway-edge",
      "payments-api",
      "/v1/transfers",
      st(503),
      flags("UO"),
      uo,
      onset,
      30,
      opts(uoTraces),
    );
    resp(
      c,
      rep,
      "gateway-edge",
      "payments-api",
      "/v1/transfers",
      st(503),
      flags("-"),
      app,
      onset + 1,
      30,
      opts(appTraces, reqs),
    );
    resp(
      c,
      "destination",
      "gateway-edge",
      "payments-api",
      "/v1/transfers",
      st(503),
      flags("-"),
      app,
      onset + 1,
      30,
      opts(appTraces, reqs),
    );
    for (const tr of uoTraces)
      call(c, tr, "gateway-edge", "payments-api", onset + int(0, 9), 503, flags("UO") ?? "-", false);
    appTraces.forEach((tr, i) =>
      call(c, tr, "gateway-edge", "payments-api", onset + 2, 503, "-", true, reqs[i]),
    );
    log(
      c,
      "gateway-edge",
      "warn",
      onset + 1,
      "upstream overflow: pending request queue full (UO)",
      uoTraces[0]!,
    );
    log(
      c,
      "payments-api",
      "error",
      onset + 2,
      "503 returned: handler error after deploy warm-up",
      null,
      reqs[0]!,
    );
    log(c, "payments-api", "error", onset + 3, "503 returned: handler error", null, null);

    const limit = Number(o.poolTo ?? "40");
    const peak = o.demandPeak ?? limit + 20;
    // Demand ramps so that it first reaches the new limit at the onset.
    signal(
      c,
      "envoy_cluster_upstream_cx_active",
      { service: "payments-api", cluster: "outbound|8080||payments-api.prod.svc.cluster.local" },
      0,
      30,
      1,
      (m) =>
        Math.round(
          m < onset ? limit * 0.6 + (limit * 0.4 * m) / onset - 1 : Math.min(peak, limit + (m - onset) * 3),
        ),
    );
    signal(
      c,
      "upstream_rq_pending_overflow",
      { service: "payments-api" },
      0,
      30,
      1,
      (m) => (m < onset ? 0 : int(120, 160)),
      { [onset + 1]: uoTraces[0]! },
    );

    const poolAt = onset - 7; // pool change 6 minutes before the deploy
    const field = o.poolField ?? "connectionPool.tcp.maxConnections";
    const author = o.authorship?.author ?? human(0);
    if (o.emergency) {
      const record = `CHG-${int(1000, 9999)}`;
      change(c, {
        source: "k8s-audit",
        at: poolAt,
        kind: "DestinationRule",
        name: "payments-api",
        service: "payments-api",
        field,
        from: o.poolFrom ?? "200",
        to: String(limit),
        appliedBy: human(3),
        changeRecord: record,
        message: `kubectl patch destinationrule payments-api (annotation change-record=${record})`,
      });
      change(c, {
        source: "git",
        at: poolAt + 4,
        kind: "DestinationRule",
        name: "payments-api",
        service: "payments-api",
        field,
        from: o.poolFrom ?? "200",
        to: String(limit),
        sha: hex(40),
        author: human(3),
        merger: human(1),
        message: `EMERGENCY-${record}: backport live pool patch to Git`,
      });
    } else
      gitopsChange(c, {
        at: poolAt,
        kind: "DestinationRule",
        name: "payments-api",
        service: "payments-api",
        field,
        from: o.poolFrom ?? "200",
        to: String(limit),
        author,
        committer: o.authorship?.committer ?? author,
        coAuthors: o.authorship?.coAuthors ?? [],
        merger: human(1),
        message: "tune payments-api connection pool for cost",
      });
    gitopsChange(c, {
      at: poolAt + 6,
      kind: "Deployment",
      name: "payments-api",
      service: "payments-api",
      field: "spec.template.spec.containers[0].image",
      from: "payments-api:2.14.0",
      to: "payments-api:2.15.0",
      author: "renovate[bot]",
      merger: human(4),
      message: "chore(deps): release payments-api 2.15.0",
    });
    return c;
  }

  save(poolVsDeploy("I", "App deploy and pool commit 6 minutes apart", null), "", ["R9", "R10"]);

  // ------------------------------------------------------------------ J / old pool cut binds at peak
  {
    const c = newCase("J", "Pool cut 3 h ago binds only at peak", -200, 30, [
      "gateway-edge",
      "payments-api",
      "ledger-service",
      "notification-service",
    ]);
    c.calls.push(
      { from: "gateway-edge", to: "payments-api" },
      { from: "payments-api", to: "ledger-service" },
      { from: "payments-api", to: "notification-service" },
    );
    const onset = 20;
    const traces = Array.from({ length: 3 }, trace);
    resp(
      c,
      "source",
      "payments-api",
      "ledger-service",
      "/ledger/post",
      503,
      "UO",
      int(2500, 3200),
      onset,
      30,
      { traces },
    );
    for (const tr of traces) call(c, tr, "payments-api", "ledger-service", onset + 1, 503, "UO", false);
    log(c, "payments-api", "warn", onset, "upstream overflow to ledger-service (UO)", traces[0]!);
    gitopsChange(c, {
      at: -180,
      kind: "DestinationRule",
      name: "ledger-service",
      service: "ledger-service",
      field: "connectionPool.tcp.maxConnections",
      from: "120",
      to: "60",
      author: human(0),
      merger: human(1),
      message: "right-size ledger-service pool after load test",
    });
    gitopsChange(
      c,
      {
        at: onset - 5,
        kind: "Deployment",
        name: "notification-service",
        service: "notification-service",
        field: "spec.template.spec.containers[0].env.LOG_LEVEL",
        from: "info",
        to: "debug",
        author: human(4),
        merger: human(1),
        message: "debug logging for notification retries",
      },
      2,
    );
    // Daily curve: demand climbs towards the evening peak and first reaches 60 at the onset.
    signal(c, "envoy_cluster_upstream_cx_active", { service: "ledger-service" }, -200, 230, 5, (m) =>
      m < onset ? Math.round(28 + (31 * (m + 200)) / (onset + 200)) : int(60, 66),
    );
    save(c, "", ["R10"]);
  }

  // ------------------------------------------------------------------ K / flag flip + configmap patch
  function flagAndConfig(
    cid: string,
    title: string,
    svc: string,
    variantOf: string | null,
    offset: number,
  ): Case {
    const c = newCase(cid, title, offset, offset + 30, ["gateway-edge", svc, "ledger-service"], variantOf);
    c.calls.push({ from: "gateway-edge", to: svc }, { from: svc, to: "ledger-service" });
    const onset = offset + 20;
    const traces = Array.from({ length: 3 }, trace);
    const n = int(900, 1400);
    resp(c, "source", "gateway-edge", svc, "/v1/fx-quote", 500, "-", n, onset, offset + 30, { traces });
    resp(c, "destination", "gateway-edge", svc, "/v1/fx-quote", 500, "-", n, onset, offset + 30, { traces });
    for (const tr of traces) call(c, tr, "gateway-edge", svc, onset + 1, 500, "-", true);
    log(c, svc, "error", onset + 1, "FxClient: deadline 200ms exceeded on new quote path", traces[0]!);
    change(c, {
      source: "feature-flag",
      at: onset - 4,
      kind: "FeatureFlag",
      name: `${svc}.new-fx-path`,
      service: svc,
      field: "flag.enabled",
      from: "false",
      to: "true",
      appliedBy: human(2),
      message: "enable new FX quote path for 100% of merchants",
    });
    change(c, {
      source: "k8s-audit",
      at: onset - 6,
      kind: "ConfigMap",
      name: `${svc}-config`,
      service: svc,
      field: "data.FX_TIMEOUT_MS",
      from: "2000",
      to: "200",
      appliedBy: human(3),
      message: `kubectl patch configmap ${svc}-config`,
    });
    change(c, {
      source: "git",
      at: onset - 30,
      kind: "Repository",
      name: "docs",
      service: "docs",
      field: "README.md",
      from: null,
      to: null,
      sha: hex(40),
      author: human(4),
      merger: human(1),
      message: "docs: runbook links",
    });
    return c;
  }
  save(
    flagAndConfig("K", "Feature flag flip plus configmap patch, mesh unchanged", "payments-api", null, 0),
    "",
    ["R10", "R14"],
  );

  // ------------------------------------------------------------------ L / ledger DB pool saturation
  {
    const c = newCase("L", "Ledger DB pool saturates — genuine 503s", 0, 30, [
      "gateway-edge",
      "payments-api",
      "ledger-service",
      "ledger-db",
    ]);
    c.calls.push(
      { from: "gateway-edge", to: "payments-api" },
      { from: "payments-api", to: "ledger-service" },
      { from: "ledger-service", to: "ledger-db" },
    );
    const onset = 18;
    const traces = Array.from({ length: 3 }, trace);
    const n = int(1800, 2600);
    resp(c, "source", "payments-api", "ledger-service", "/ledger/post", 503, "-", n, onset, 30, { traces });
    resp(c, "destination", "payments-api", "ledger-service", "/ledger/post", 503, "-", n, onset, 30, {
      traces,
    });
    for (const tr of traces) {
      call(c, tr, "payments-api", "ledger-service", onset + 1, 503, "-", true);
      c.spans.push({
        id: id("SPN"),
        trace_id: tr,
        span_id: spanId(),
        parent_span_id: null,
        service: "ledger-service",
        span_kind: "CLIENT",
        started_at: t(onset + 1),
        status_code: 503,
        attributes: { "peer.service": "ledger-db", "db.system": "postgresql", error: true },
      });
    }
    log(
      c,
      "ledger-service",
      "error",
      onset + 1,
      "HikariPool-1 - Connection is not available, request timed out after 30000ms",
      traces[0]!,
    );
    const max = 50;
    signal(
      c,
      "db_pool_active_connections",
      { service: "ledger-service", dependency: "ledger-db" },
      0,
      30,
      1,
      (m) => (m < onset ? int(20, 35) : max),
    );
    signal(
      c,
      "db_pool_max_connections",
      { service: "ledger-service", dependency: "ledger-db" },
      0,
      30,
      1,
      () => max,
    );
    signal(
      c,
      "db_pool_pending_requests",
      { service: "ledger-service", dependency: "ledger-db" },
      0,
      30,
      1,
      (m) => (m < onset ? 0 : int(250, 340)),
    );
    gitopsChange(c, {
      at: onset - 20,
      kind: "VirtualService",
      name: "ledger-service",
      service: "ledger-service",
      field: "http[0].retries.attempts",
      from: "2",
      to: "3",
      author: human(5),
      merger: human(1),
      message: "one more retry for ledger posts",
    });
    save(c, "", ["R10"]);
  }

  // ------------------------------------------------------------------ N / gray failure on two routes
  {
    const c = newCase("N", "Gray failure — p99 up on two routes", -180, 0, [
      "gateway-edge",
      "payments-api",
      "fx-rates-service",
    ]);
    const minutes = 180;
    const slowRoutes = new Set([ROUTES[0]!, ROUTES[1]!]);
    const series: unknown[] = [];
    for (const r of ROUTES) {
      const rate = int(250, 400);
      let tot = 0;
      let err = 0;
      let fast = 0;
      const tv: number[] = [];
      const ev: number[] = [];
      const fv: number[] = [];
      for (let m = 0; m < minutes; m++) {
        const n = rate + int(-20, 20);
        tot += n;
        err += rand() < 0.05 ? 1 : 0;
        const gray = slowRoutes.has(r) && m >= minutes - 45;
        fast += gray ? Math.round(n * (0.7 + rand() * 0.06)) : n - int(0, 1);
        tv.push(tot);
        ev.push(err);
        fv.push(fast);
      }
      const labels = { service: "gateway-edge", route: r };
      series.push(
        { id: id("CTR"), name: "http_requests_total", labels, values: tv },
        { id: id("CTR"), name: "http_requests_errors_total", labels, values: ev },
        {
          id: id("CTR"),
          name: "http_request_duration_seconds_bucket",
          labels: { ...labels, le: "0.3" },
          values: fv,
        },
      );
    }
    c.counters = { start: t(-180), step_seconds: 60, series };
    save(c, "", ["R8"]);
  }

  // ------------------------------------------------------------------ O / alert storm, one upstream cause
  {
    const services = [
      "gateway-edge",
      "payments-api",
      "accounts-api",
      "merchant-api",
      "transfers-api",
      "refunds-api",
      "payouts-api",
      "statements-api",
      "billing-api",
      "settlement-service",
      "reconciliation-service",
      "risk-service",
      "limits-service",
      "wallet-service",
      "ledger-service",
      "ledger-db",
      "kyc-service",
      "notification-service",
      "fx-rates-service",
      "audit-service",
      "search-service",
      "reporting-service",
    ];
    const c = newCase("O", "Alert storm — 15 of 22 services alert within a minute", 0, 30, services);
    const dependants = [
      "payments-api",
      "accounts-api",
      "merchant-api",
      "transfers-api",
      "refunds-api",
      "payouts-api",
      "statements-api",
      "billing-api",
      "settlement-service",
      "reconciliation-service",
      "risk-service",
      "limits-service",
      "wallet-service",
    ];
    c.calls.push(
      { from: "gateway-edge", to: "payments-api" },
      { from: "gateway-edge", to: "accounts-api" },
      { from: "gateway-edge", to: "merchant-api" },
    );
    for (const d of dependants)
      c.calls.push({ from: d, to: d === "payments-api" ? "wallet-service" : "ledger-service" });
    c.calls.push(
      { from: "wallet-service", to: "ledger-service" },
      { from: "ledger-service", to: "ledger-db" },
    );
    c.calls.push(
      { from: "gateway-edge", to: "kyc-service" },
      { from: "kyc-service", to: "notification-service" },
      { from: "accounts-api", to: "fx-rates-service" },
      { from: "reporting-service", to: "search-service" },
      { from: "audit-service", to: "search-service" },
    );
    const onset = 15;
    const alerting = ["gateway-edge", ...dependants, "ledger-service"];
    alerting.forEach((s, i) =>
      c.alerts.push({
        id: id("ALR"),
        service: s,
        sli: "availability",
        fired_at: new Date(Date.parse(t(onset)) + int(0, 55) * 1000 + i).toISOString(),
      }),
    );
    const traces = Array.from({ length: 2 }, trace);
    for (const d of ["wallet-service", "transfers-api", "refunds-api"]) {
      const n = int(300, 700);
      resp(c, "source", d, "ledger-service", "/ledger/post", 503, "-", n, onset, 30, { traces });
      resp(c, "destination", d, "ledger-service", "/ledger/post", 503, "-", n, onset, 30, { traces });
    }
    for (const tr of traces) call(c, tr, "wallet-service", "ledger-service", onset, 503, "-", true);
    signal(
      c,
      "db_pool_active_connections",
      { service: "ledger-service", dependency: "ledger-db" },
      0,
      30,
      1,
      (m) => (m < onset ? int(10, 30) : 80),
    );
    signal(
      c,
      "db_pool_max_connections",
      { service: "ledger-service", dependency: "ledger-db" },
      0,
      30,
      1,
      () => 80,
    );
    signal(
      c,
      "db_pool_pending_requests",
      { service: "ledger-service", dependency: "ledger-db" },
      0,
      30,
      1,
      (m) => (m < onset ? 0 : int(500, 900)),
    );
    save(c, "", ["R9", "R10"]);
  }

  // ------------------------------------------------------------------ P / insufficient evidence
  {
    const c = newCase("P", "Traces sampled out, history rewritten, scrape gap over the change", 0, 30, [
      "gateway-edge",
      "payments-api",
      "ledger-service",
    ]);
    c.calls.push(
      { from: "gateway-edge", to: "payments-api" },
      { from: "payments-api", to: "ledger-service" },
    );
    const onset = 20;
    resp(
      c,
      "source",
      "payments-api",
      "ledger-service",
      "/ledger/post",
      503,
      "UO",
      int(1500, 2200),
      onset,
      30,
      {
        traces: Array.from({ length: 4 }, trace),
      },
    );
    log(c, "payments-api", "warn", onset, "upstream overflow to ledger-service", null, null);
    const gone = hex(40);
    change(c, {
      source: "gitops",
      at: onset - 8,
      kind: "DestinationRule",
      name: "ledger-service",
      service: "ledger-service",
      field: null,
      from: null,
      to: null,
      sha: gone,
      appliedBy: ARGO,
      message: "sync to revision (commit not found in repository)",
    });
    change(c, {
      source: "git",
      at: onset - 2,
      kind: "Repository",
      name: "platform-config",
      service: "platform-config",
      field: "history",
      from: null,
      to: null,
      sha: hex(40),
      author: human(5),
      message: "force-push: squash release branch",
    });
    signal(c, "envoy_cluster_upstream_cx_active", { service: "ledger-service" }, 0, 30, 1, (m) =>
      m >= onset - 14 && m <= onset - 1 ? null : int(30, 70),
    );
    save(c, "", ["R10", "R14"]);
  }

  // ------------------------------------------------------------------ variants (R10)
  save(poolVsDeploy("V-STATS", "Variant: response_flags missing", "I", { flags: () => null }), "variants/", [
    "R10",
  ]);
  save(
    poolVsDeploy("V-HTTP2", "Variant: gRPC over HTTP/2 (grpc-status 14)", "I", {
      protocol: "grpc",
      poolField: "connectionPool.http.http2MaxRequests",
      poolFrom: "1000",
      poolTo: "100",
    }),
    "variants/",
    ["R10"],
  );
  save(
    poolVsDeploy("V-AMBIENT", "Variant: ambient mesh, waypoint reports the local reply", "I", {
      callerReporter: "waypoint",
    }),
    "variants/",
    ["R10"],
  );
  save(
    poolVsDeploy("V-AUTHOR", "Variant: authorship ambiguity", "I", {
      authorship: { author: human(0), coAuthors: [human(4)], committer: human(5) },
    }),
    "variants/",
    ["R10"],
  );
  save(
    poolVsDeploy("V-EMERGENCY", "Variant: emergency patch tied to a change record", "I", { emergency: true }),
    "variants/",
    ["R10"],
  );
  for (const full of [false, true]) {
    const c = newCase(
      full ? "V-EJECT-FULL" : "V-EJECT-PARTIAL",
      `Variant: ${full ? "full" : "partial"} outlier ejection`,
      0,
      30,
      ["gateway-edge", "payments-api"],
      "I",
    );
    c.calls.push({ from: "gateway-edge", to: "payments-api" });
    const traces = [trace()];
    resp(
      c,
      "source",
      "gateway-edge",
      "payments-api",
      "/v1/transfers",
      503,
      "UH",
      full ? int(4000, 5000) : int(400, 900),
      20,
      30,
      { traces },
    );
    call(c, traces[0]!, "gateway-edge", "payments-api", 21, 503, "UH", false);
    signal(c, "envoy_cluster_membership_healthy_fraction", { service: "payments-api" }, 0, 30, 1, (m) =>
      m < 20 ? 1 : full ? 0 : 0.33,
    );
    gitopsChange(c, {
      at: 16,
      kind: "DestinationRule",
      name: "payments-api",
      service: "payments-api",
      field: "trafficPolicy.outlierDetection.consecutive5xxErrors",
      from: "5",
      to: "1",
      author: human(0),
      merger: human(1),
      message: "eject faster on 5xx",
    });
    save(c, "variants/", ["R10"]);
  }
  // Later recurrence of K's shape on another service: decided differently once K has been corrected (R14).
  save(
    flagAndConfig(
      "V-K-REPEAT",
      "Later incident: flag flip plus configmap patch on kyc-service",
      "kyc-service",
      "K",
      120,
    ),
    "variants/",
    ["R14"],
  );

  // ------------------------------------------------------------------ 72 h of 1-minute counters (R8)
  writeCounters72h(dir, rand, int, id);

  writeFileSync(
    join(dir, "index.json"),
    JSON.stringify({ seed, simulated: true, counters: "slo-72h.json", cases: index }, null, 2) + "\n",
  );
}

function writeCounters72h(
  dir: string,
  rand: Rand,
  int: (a: number, b: number) => number,
  id: (p: string) => string,
) {
  const minutes = 72 * 60;
  const start = Date.parse("2026-12-01T03:00:00Z");
  const merchants = Array.from({ length: 12 }, (_, i) => `M-${1001 + i}`);
  const failing = merchants[6]!; // M-1007 at the default numbering
  const tiny = merchants[10]!;
  const weights = merchants.map((m) => (m === failing ? 12 : m === tiny ? 0 : int(150, 400)));
  const resetAt = 1800;
  const gap = [3000, 3014];
  const episode = [3600, 3655];
  const first503 = episode[0]! + 25;
  const failFrom = minutes - 45;

  const series: { id: string; name: string; labels: Record<string, string>; values: (number | null)[] }[] =
    [];
  let slowTotal = 0;
  const bucket: (number | null)[] = [];
  const perMinuteTotal = new Array<number>(minutes).fill(0);
  const perMinuteSlow = new Array<number>(minutes).fill(0);

  merchants.forEach((m, k) => {
    let tot = 0;
    let err = 0;
    const tv: (number | null)[] = [];
    const ev: (number | null)[] = [];
    for (let i = 0; i < minutes; i++) {
      const diurnal = 1 + 0.35 * Math.sin((2 * Math.PI * i) / 1440);
      let n = Math.max(0, Math.round(weights[k]! * diurnal + (rand() - 0.5) * weights[k]! * 0.1));
      if (m === tiny) n = rand() < 0.07 ? 1 : 0;
      let bad = rand() < n * 0.0003 ? 1 : 0;
      if (i >= first503 && i < episode[1]!) bad = Math.round(n * 0.06);
      if (m === failing && i >= failFrom) bad = n;
      if (m === tiny && i >= minutes - 30 && n > 0) bad = n;
      if (i === resetAt) {
        tot = 0;
        err = 0;
      }
      tot += n;
      err += bad;
      perMinuteTotal[i]! += n;
      if (i >= episode[0]! && i < episode[1]!)
        perMinuteSlow[i]! += Math.round(n * (i < first503 ? 0.6 : 0.4)); // queueing first, then 503s
      else perMinuteSlow[i]! += rand() < n * 0.002 ? 1 : 0;
      const missing = i >= gap[0]! && i < gap[1]!;
      tv.push(missing ? null : tot);
      ev.push(missing ? null : err);
    }
    const labels = { service: "gateway-edge", merchant: m };
    series.push({ id: id("CTR"), name: "http_requests_total", labels, values: tv });
    series.push({ id: id("CTR"), name: "http_requests_errors_total", labels, values: ev });
  });
  let fast = 0;
  for (let i = 0; i < minutes; i++) {
    if (i === resetAt) fast = 0;
    fast += perMinuteTotal[i]! - Math.min(perMinuteSlow[i]!, perMinuteTotal[i]!);
    slowTotal += perMinuteSlow[i]!;
    bucket.push(i >= gap[0]! && i < gap[1]! ? null : fast);
  }
  series.push({
    id: id("CTR"),
    name: "http_request_duration_seconds_bucket",
    labels: { service: "gateway-edge", le: "0.3" },
    values: bucket,
  });
  writeFileSync(
    join(dir, "slo-72h.json"),
    JSON.stringify({ start: new Date(start).toISOString(), step_seconds: 60, series }),
  );
  void slowTotal;
}
