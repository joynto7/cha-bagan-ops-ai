/**
 * CP6 drills (R7, R13, R17): each injects one fault into the running local stack, watches the platform
 * through its own API and Prometheus, and writes raw timestamped evidence to docs/evidence/cp6/.
 *
 *   npx tsx tools/chaos.ts <drill>
 *
 *   page              mesh error burst → SliPageBurn fires → errors stop → it clears        (14B-1)
 *   worker-stall      SIGSTOP the worker → WorkerStalledOrQueueAged fires → SIGCONT → clears (14B-2)
 *   self-heal         an approved Git action is reverted by the controller → SelfHealRevertedAction
 *                     fires → clears (worker started with SIM_SAGA_FAULTS=corrected/A=self_heal)   (14B-3)
 *   collector-outage  stop Collector A for 90 s during mesh traffic → labelled degraded mode, gap found,
 *                     totals after resume equal what was emitted (no double-counting)             (R7)
 *   pipeline-faults   broken traceparent, split tail sampler, dropped exemplars → each detected   (R7)
 *   backend-down      stop Loki → log queries served by the backup path, labelled degraded       (R13/14C)
 *   llm-down          an API instance whose LLM endpoint is unreachable → breaker opens → labelled (R13)
 *   kill-instance     kill -9 one API instance mid-incident → balancer routes around it, the UI path
 *                     keeps answering, a replayed action is applied once                           (R17)
 *
 * Run it with the same DATABASE_URL as the API instances: the llm-down drill starts a third instance
 * on that store, so its worker and queue state match the others.
 *
 * Assumes: `npm run obs:up`, `npm run api:1`, `npm run api:2`, `npm run worker`, and baseline mesh
 * traffic (`npm run mesh -- --seconds 3600 --error-rate 0.0005`).
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const LB = process.env["LB_URL"] ?? "http://127.0.0.1:8080";
const PROM = process.env["PROM_URL"] ?? "http://127.0.0.1:9090";
const OUT = "docs/evidence/cp6";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toISOString();
const log: { at: string; event: string; data?: unknown }[] = [];
const note = (event: string, data?: unknown) => {
  log.push({ at: now(), event, ...(data === undefined ? {} : { data }) });
  console.log(`${now()}  ${event}${data === undefined ? "" : `  ${JSON.stringify(data)}`}`);
};

async function json(url: string, init?: RequestInit) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
  const text = await res.text();
  try {
    return { status: res.status, body: JSON.parse(text) as Record<string, unknown>, headers: res.headers };
  } catch {
    return { status: res.status, body: { raw: text } as Record<string, unknown>, headers: res.headers };
  }
}
const post = (path: string, body: unknown, role = "on-call-sre", base = LB) =>
  json(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-demo-role": role },
    body: JSON.stringify(body),
  });

async function alertState(name: string): Promise<"firing" | "pending" | "inactive"> {
  const r = await json(`${PROM}/api/v1/alerts`);
  const alerts = (
    (r.body["data"] as { alerts?: { labels: { alertname: string }; state: string }[] })?.alerts ?? []
  ).filter((a) => a.labels.alertname === name);
  if (alerts.some((a) => a.state === "firing")) return "firing";
  return alerts.length ? "pending" : "inactive";
}

async function waitAlert(name: string, want: "firing" | "inactive", timeoutMs: number) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const s = await alertState(name);
    if (s === want) {
      note(`${name} ${want}`, { afterSeconds: Math.round((Date.now() - start) / 1000) });
      return true;
    }
    await sleep(2000);
  }
  note(`${name} did not reach ${want} within ${timeoutMs / 1000}s`);
  return false;
}

function emit(args: string[]): Promise<{ runId: string; entryRequests: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn("npx", ["tsx", "tools/emit-mesh.ts", ...args], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    let out = "";
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.on("exit", () => {
      const last = out.trim().split("\n").pop() ?? "{}";
      try {
        resolve(JSON.parse(last) as { runId: string; entryRequests: number });
      } catch {
        reject(new Error(`emit-mesh output: ${out.slice(-300)}`));
      }
    });
  });
}

const status = async (base = LB) =>
  (await json(`${base}/platform/status`)).body as {
    instance: string;
    mode: string;
    labels: string[];
    selfTelemetry?: unknown;
  };
const compose = (...args: string[]) =>
  execFileSync("docker", ["compose", ...args], { stdio: "pipe" }).toString();
const workerPid = () =>
  execFileSync("pgrep", ["-f", "node.*src/worker.ts"]).toString().trim().split("\n").filter(Boolean).pop()!;

const drills: Record<string, () => Promise<void>> = {
  async page() {
    note("inject: mesh error burst (40% errors for 45 s) at the entry service");
    await emit(["--seconds", "45", "--rps", "20", "--error-rate", "0.4"]);
    await waitAlert("SliPageBurn", "firing", 120_000);
    note("errors stopped; baseline traffic continues — waiting for the 5m window to recover");
    await waitAlert("SliPageBurn", "inactive", 9 * 60_000);
  },

  async "worker-stall"() {
    const pid = workerPid();
    note("inject: SIGSTOP worker", { pid });
    process.kill(Number(pid), "SIGSTOP");
    try {
      await waitAlert("WorkerStalledOrQueueAged", "firing", 120_000);
      note("platform status during stall", await status());
    } finally {
      process.kill(Number(pid), "SIGCONT");
      note("recover: SIGCONT worker", { pid });
    }
    await waitAlert("WorkerStalledOrQueueAged", "inactive", 120_000);
  },

  async "self-heal"() {
    const replay = await post("/scenarios/replay", { scenario: "A", reading: "corrected" });
    const id = (replay.body["incident"] as { id: string }).id;
    note("replayed scenario A", { incident: id });
    await post(`/incidents/${id}/attribution`, { decision: "confirm" });
    const planned = await post(`/incidents/${id}/plans`, {});
    const plan = (planned.body["plan"] ?? planned.body) as {
      id: string;
      actions: { id: string; level: string; applicable: boolean; approverRole: string | null }[];
    };
    const action = plan.actions.find((a) => a.applicable);
    if (!action) throw new Error("no applicable action in the plan");
    note("approve and run through Git", { action: action.id, level: action.level });
    const res = await post(
      `/incidents/${id}/actions`,
      {
        plan_id: plan.id,
        action_id: action.id,
        idempotency_key: `drill-selfheal-${Date.now()}`,
        approve: true,
        channel: "git",
      },
      action.approverRole ?? "platform-engineer",
    );
    note("action accepted", { status: res.status, error: res.body["error"] });
    await waitAlert("SelfHealRevertedAction", "firing", 120_000);
    await waitAlert("SelfHealRevertedAction", "inactive", 5 * 60_000);
  },

  async "collector-outage"() {
    note("start mesh traffic for 150 s (counts kept by the emitter)");
    const run = emit(["--seconds", "150", "--rps", "10", "--error-rate", "0.02"]);
    await sleep(25_000);
    compose("stop", "otelcol-a");
    note("inject: Collector A stopped");
    for (let t = 0; t < 90; t += 15) {
      await sleep(15_000);
      const s = await status();
      note("platform status during outage", {
        mode: s.mode,
        labels: s.labels,
        selfTelemetry: s.selfTelemetry,
      });
    }
    compose("start", "otelcol-a");
    note("recover: Collector A started after 90 s");
    const sent = await run;
    note("emitter finished", sent);
    await sleep(20_000);
    const q = `sum(max_over_time(mesh_requests_total{mesh_run="${sent.runId}",service_name="gateway-edge"}[15m]))`;
    const r = await json(`${PROM}/api/v1/query?query=${encodeURIComponent(q)}`);
    const counted = Number(
      (r.body["data"] as { result: { value: [number, string] }[] }).result[0]?.value[1] ?? NaN,
    );
    note("no double-counting check", {
      emitted: sent.entryRequests,
      countedInPrometheus: counted,
      equal: counted === sent.entryRequests,
      query: q,
    });
    note(
      "pipeline check after the outage",
      (await json(`${LB}/platform/pipeline?minutes=6`)).body["findings"],
    );
    note("platform status after recovery", await status());
  },

  async "pipeline-faults"() {
    for (const fault of ["none", "broken-traceparent", "split-sampler", "drop-exemplars"]) {
      note(`inject: ${fault}`);
      const started = Date.now();
      const sent = await emit([
        "--seconds",
        "25",
        "--rps",
        "10",
        "--error-rate",
        "0.2",
        ...(fault === "none" ? [] : ["--fault", fault]),
      ]);
      await sleep(15_000); // tail-sampling decision wait + batching
      const minutes = Math.ceil((Date.now() - started) / 60_000);
      const report = (await json(`${LB}/platform/pipeline?minutes=${minutes}&run=${sent.runId}`)).body as {
        findings: { kind: string; detected: boolean; detail: string }[];
      };
      note(
        `findings after ${fault}`,
        report.findings.map((f) => ({ kind: f.kind, detected: f.detected, detail: f.detail })),
      );
      note("emitter run", sent);
    }
  },

  async "backend-down"() {
    compose("stop", "loki");
    note("inject: Loki stopped");
    await post("/scenarios/replay", { scenario: "A", reading: "corrected" });
    const r = await json(
      `${LB}/telemetry/query?signal=logs&service=ledger-service&scenario=A&reading=corrected&minutes=60`,
    );
    note("log query while Loki is down", {
      status: r.status,
      provenance: r.body["provenance"],
      count: r.body["count"],
    });
    note("platform status", await status());
    compose("start", "loki");
    note("recover: Loki started");
    await sleep(20_000);
    const after = await json(`${LB}/telemetry/query?signal=logs&service=ledger-service&minutes=10`);
    note("log query after recovery", {
      status: after.status,
      provenance: after.body["provenance"],
      count: after.body["count"],
    });
  },

  async "llm-down"() {
    // A third, temporary instance configured for the LLM adapter with an unreachable endpoint.
    // Whatever reasoning adapter is configured, force `llm`; both providers point at a dead port below.
    const cfg = execFileSync("sed", [
      "/^reasoning:/,/^[^ ]/s/^  adapter: [a-z]* /  adapter: llm /",
      "config/platform.yaml",
    ]).toString();
    const path = join(process.env["TMPDIR"] ?? "/tmp", "platform-llm-down.yaml");
    writeFileSync(path, cfg);
    const child = spawn("node", ["--env-file-if-exists=.env", "--import", "tsx", "src/api/server.ts"], {
      env: {
        ...process.env,
        PORT: "3009",
        INSTANCE_ID: "api-llm-drill",
        PLATFORM_CONFIG: path,
        ANTHROPIC_BASE_URL: "http://127.0.0.1:9",
        LOCAL_LLM_BASE_URL: "http://127.0.0.1:9/v1",
        ANTHROPIC_API_KEY: process.env["ANTHROPIC_API_KEY"] ?? "drill-not-a-key",
      },
      stdio: "ignore",
    });
    note("inject: instance api-llm-drill with an unreachable LLM endpoint", { port: 3009 });
    try {
      await sleep(8000);
      const base = "http://127.0.0.1:3009";
      const replay = await post(
        "/scenarios/replay",
        { scenario: "A", reading: "corrected" },
        "on-call-sre",
        base,
      );
      note("replay through the LLM instance (decisions fall back to rules)", { status: replay.status });
      for (let i = 0; i < 3; i++)
        await post(`/scenarios/replay`, { scenario: "B", reading: "corrected" }, "on-call-sre", base);
      note("platform status on the LLM instance", await status(base));
    } finally {
      child.kill("SIGKILL");
    }
  },

  async "kill-instance"() {
    const replay = await post("/scenarios/replay", { scenario: "F", reading: "corrected" });
    const id = (replay.body["incident"] as { id: string }).id;
    await post(`/incidents/${id}/attribution`, { decision: "confirm" });
    const planned = await post(`/incidents/${id}/plans`, {});
    const plan = (planned.body["plan"] ?? planned.body) as {
      id: string;
      actions: { id: string; applicable: boolean; approverRole: string | null }[];
    };
    const action = plan.actions.find((a) => a.applicable)!;
    const key = `drill-kill-${Date.now()}`;
    const body = {
      plan_id: plan.id,
      action_id: action.id,
      idempotency_key: key,
      approve: true,
      channel: "git",
    };
    const role = action.approverRole ?? "platform-engineer";
    note("mid-incident", { incident: id, action: action.id, idempotencyKey: key });

    // Background UI-like traffic through the balancer.
    const served: Record<string, number> = {};
    let failures = 0;
    let running = true;
    const traffic = (async () => {
      while (running) {
        try {
          const r = await json(`${LB}/incidents/${id}`);
          const by = r.headers.get("x-served-by") ?? "?";
          served[by] = (served[by] ?? 0) + 1;
          if (r.status >= 500) failures += 1;
        } catch {
          failures += 1;
        }
        await sleep(100);
      }
    })();

    const first = await post(`/incidents/${id}/actions`, body, role);
    note("action submitted", { status: first.status, servedBy: first.headers.get("x-served-by") });
    await sleep(3000);
    const victimPort = "3001";
    const pid = execFileSync("lsof", ["-ti", `tcp:${victimPort}`, "-sTCP:LISTEN"])
      .toString()
      .trim()
      .split("\n")[0]!;
    process.kill(Number(pid), "SIGKILL");
    const killedAt = Date.now();
    note("inject: kill -9 api-1", { pid });
    // Replay the same action (same idempotency key) right after the kill.
    const replayed = await post(`/incidents/${id}/actions`, body, role);
    note("replayed the same action", {
      status: replayed.status,
      servedBy: replayed.headers.get("x-served-by"),
      body: replayed.body,
    });
    let downAfter: number | null = null;
    while (Date.now() - killedAt < 20_000) {
      const csv = (await fetch("http://127.0.0.1:8404/stats;csv")).ok
        ? await (await fetch("http://127.0.0.1:8404/stats;csv")).text()
        : "";
      const row = csv.split("\n").find((l) => l.startsWith("api_instances,api-1,"));
      if (row?.split(",")[17]?.startsWith("DOWN")) {
        downAfter = (Date.now() - killedAt) / 1000;
        break;
      }
      await sleep(250);
    }
    note("balancer marked api-1 DOWN", { afterSeconds: downAfter, checkInterval: "inter 2s, fall 2" });
    await sleep(5000);
    running = false;
    await traffic;
    const incident = (await json(`${LB}/incidents/${id}`)).body as {
      execution?: { actions?: { idempotencyKey: string }[] };
    };
    const applied = (incident.execution?.actions ?? []).filter((a) => a.idempotencyKey === key).length;
    note("result", { servedBy: served, clientFailures: failures, actionRecordsForKey: applied });
    note("restart api-1 with: npm run api:1");
  },
};

const name = process.argv[2] ?? "";
const drill = drills[name];
if (!drill) {
  console.error(`usage: tsx tools/chaos.ts <${Object.keys(drills).join("|")}>`);
  process.exit(2);
}
const started = now();
try {
  await drill();
} finally {
  mkdirSync(OUT, { recursive: true });
  const file = join(OUT, `${name}-${started.replace(/[:.]/g, "-")}.json`);
  writeFileSync(
    file,
    JSON.stringify(
      { drill: name, started, finished: now(), label: "measured (local stack, simulated mesh)", log },
      null,
      2,
    ),
  );
  console.log(`evidence → ${file}`);
}
