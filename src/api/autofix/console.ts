/**
 * Minimal AutoFix operator console served at GET /autofix (one self-contained page, no build step).
 * All production text is inserted with textContent — never as HTML — because it is untrusted.
 */
export const CONSOLE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>CHA-BAGAN OPS AI · AutoFix</title>
<style>
  :root { --bg:#0f1412; --panel:#161d1a; --line:#25302b; --text:#e4ece8; --muted:#8fa39a; --accent:#3fbf8a; --warn:#e0a84a; --bad:#e26464; --info:#6aa8e0; font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--text); font-size:14px; }
  header { display:flex; align-items:center; gap:16px; padding:14px 22px; border-bottom:1px solid var(--line); position:sticky; top:0; background:var(--bg); z-index:2; }
  header h1 { font-size:16px; margin:0; letter-spacing:.02em; }
  header h1 span { color:var(--accent); }
  header .grow { flex:1; }
  select, button { background:var(--panel); color:var(--text); border:1px solid var(--line); border-radius:8px; padding:7px 12px; font:inherit; cursor:pointer; }
  button:hover { border-color:var(--accent); }
  button.primary { background:var(--accent); color:#06140d; border-color:var(--accent); font-weight:600; }
  button.danger { border-color:var(--bad); color:var(--bad); }
  main { display:grid; grid-template-columns: minmax(340px, 1fr) minmax(420px, 1.4fr); gap:18px; padding:18px 22px; }
  section { background:var(--panel); border:1px solid var(--line); border-radius:12px; padding:14px 16px; margin-bottom:18px; }
  h2 { font-size:13px; text-transform:uppercase; letter-spacing:.08em; color:var(--muted); margin:0 0 10px; }
  table { width:100%; border-collapse:collapse; }
  td, th { text-align:left; padding:7px 6px; border-bottom:1px solid var(--line); vertical-align:top; }
  th { color:var(--muted); font-weight:500; font-size:12px; }
  tr.click { cursor:pointer; } tr.click:hover td { background:#1b2420; }
  .pill { display:inline-block; padding:2px 8px; border-radius:999px; font-size:11px; font-weight:600; border:1px solid currentColor; }
  .ok { color:var(--accent); } .warn { color:var(--warn); } .bad { color:var(--bad); } .info { color:var(--info); } .muted { color:var(--muted); }
  pre { background:#0b0f0d; border:1px solid var(--line); border-radius:8px; padding:10px; overflow:auto; font:12px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; white-space:pre; }
  .add { color:var(--accent); } .del { color:var(--bad); } .hunk { color:var(--info); }
  .kv { display:grid; grid-template-columns:150px 1fr; gap:6px 12px; margin-bottom:10px; }
  .kv div:nth-child(odd) { color:var(--muted); }
  .trail li { margin:3px 0; } ol.history { padding-left:18px; } ol.history li { margin:4px 0; }
  .actions { display:flex; gap:8px; flex-wrap:wrap; margin:10px 0; }
  #toast { position:fixed; bottom:18px; right:18px; background:var(--panel); border:1px solid var(--line); border-radius:10px; padding:10px 14px; max-width:520px; display:none; }
  .empty { color:var(--muted); padding:16px 0; }
  @media (max-width: 980px) { main { grid-template-columns: 1fr; } }
</style>
</head>
<body>
<header>
  <h1>CHA-BAGAN OPS AI · <span>AutoFix</span></h1>
  <span class="muted" id="cfg"></span>
  <div class="grow"></div>
  <label class="muted">Acting as
    <select id="role">
      <option>on-call-sre</option><option>platform-engineer</option><option selected>service-owner</option><option>engineering-manager</option>
    </select>
  </label>
  <button id="poll">Poll error source</button>
  <button id="refresh">Refresh</button>
</header>
<main>
  <div>
    <section><h2>Error signatures</h2><div id="sigs" class="empty">Loading…</div></section>
    <section><h2>Runs</h2><div id="runs" class="empty">No runs yet.</div></section>
  </div>
  <div><section><h2>Run detail</h2><div id="detail" class="empty">Select a run.</div></section></div>
</main>
<div id="toast"></div>
<script>
const $ = (id) => document.getElementById(id);
const el = (tag, attrs = {}, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) { if (k === "class") n.className = v; else if (k.startsWith("on")) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v); } for (const k of kids.flat()) n.append(k instanceof Node ? k : document.createTextNode(k == null ? "" : String(k))); return n; };
const tone = (s) => ({ RESOLVED:"ok", MERGED:"ok", MONITORING:"info", AWAITING_APPROVAL:"warn", SUGGESTED:"warn", HANDED_OFF:"muted", ESCALATED:"bad", REGRESSED:"bad", REVERTED:"bad", REJECTED:"muted" })[s] || "info";
let selected = null;
function toast(msg, bad) { const t = $("toast"); t.textContent = msg; t.style.display = "block"; t.style.borderColor = bad ? "var(--bad)" : "var(--line)"; clearTimeout(t._h); t._h = setTimeout(() => t.style.display = "none", 5000); }
async function api(method, path, body) {
  const res = await fetch(path, { method, headers: { "content-type": "application/json", "x-demo-role": $("role").value }, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((json.error || res.status) + ": " + (json.message || ""));
  return json;
}
function diffView(diff) { const pre = el("pre"); for (const line of diff.split("\\n")) pre.append(el("span", { class: line.startsWith("@@") ? "hunk" : line.startsWith("+") && !line.startsWith("+++") ? "add" : line.startsWith("-") && !line.startsWith("---") ? "del" : "" }, line + "\\n")); return pre; }
async function loadSigs() {
  const { signatures } = await api("GET", "/autofix/signatures");
  const box = $("sigs"); box.className = ""; box.replaceChildren();
  if (!signatures.length) { box.className = "empty"; box.textContent = "No error events yet — POST /autofix/events or Poll."; return; }
  const t = el("table", {}, el("tr", {}, el("th", {}, "Signature"), el("th", {}, "Events"), el("th", {}, "Triage"), el("th", {}, "")));
  for (const s of signatures) {
    const sig = s.signature;
    t.append(el("tr", {},
      el("td", {}, el("div", {}, sig.errorType + ": " + sig.normalizedMessage.slice(0, 90)), el("div", { class: "muted" }, sig.service + " · " + (sig.routes.join(", ") || "-") + " · " + sig.fingerprint)),
      el("td", {}, String(sig.count)),
      el("td", {}, el("span", { class: "pill " + (s.triage.autofixEligible ? "ok" : "muted") }, s.triage.defectClass), s.triage.injection.flagged ? el("div", { class: "warn" }, "⚠ injection flagged") : ""),
      el("td", {}, s.runId ? el("button", { onclick: () => select(s.runId) }, s.runStatus) : el("button", { class: "primary", onclick: () => analyze(sig.fingerprint) }, "Analyze"))));
  }
  box.append(t);
}
async function loadRuns() {
  const { runs } = await api("GET", "/autofix/runs");
  const box = $("runs"); box.replaceChildren(); box.className = runs.length ? "" : "empty";
  if (!runs.length) { box.textContent = "No runs yet."; return; }
  const t = el("table", {}, el("tr", {}, el("th", {}, "Run"), el("th", {}, "Status"), el("th", {}, "Error"), el("th", {}, "Gate")));
  for (const r of runs) t.append(el("tr", { class: "click", onclick: () => select(r.id) }, el("td", {}, r.id), el("td", {}, el("span", { class: "pill " + tone(r.status) }, r.status)), el("td", {}, r.errorType + " ×" + r.count), el("td", {}, (r.outcome || "-") + (r.code ? " (" + r.code + ")" : ""))));
  box.append(t);
}
async function analyze(fp) { toast("Analysing… (sandbox runs the tests)"); try { const r = await api("POST", "/autofix/runs", { fingerprint: fp }); toast(r.replayed ? "Existing run returned (idempotent)" : "Run " + r.run.id + " → " + r.run.status); await refresh(); select(r.run.id); } catch (e) { toast(e.message, true); } }
async function act(id, action, body) { try { const r = await api("POST", "/autofix/runs/" + id + "/" + action, body); toast(action + " → " + r.status); await refresh(); select(id); } catch (e) { toast(e.message, true); } }
async function select(id) {
  selected = id;
  const r = await api("GET", "/autofix/runs/" + id);
  const box = $("detail"); box.className = ""; box.replaceChildren();
  const chosen = r.candidates.find((c) => c.candidate.id === r.chosenCandidateId);
  box.append(el("div", { class: "kv" },
    el("div", {}, "Run"), el("div", {}, r.id + "  ", el("span", { class: "pill " + tone(r.status) }, r.status)),
    el("div", {}, "Signature"), el("div", {}, r.signature.count + " × " + r.signature.errorType + ": " + r.signature.normalizedMessage),
    el("div", {}, "Revision"), el("div", {}, (r.revision || "").slice(0, 12)),
    el("div", {}, "Triage"), el("div", {}, r.triage ? r.triage.defectClass + " — " + r.triage.reason : "-"),
    el("div", {}, "Localised"), el("div", {}, r.localization ? r.localization.reason + " (" + r.localization.confidence + ")" : "-"),
    el("div", {}, "Baseline"), el("div", {}, r.baseline ? r.baseline.detail : "-"),
    el("div", {}, "Decision"), el("div", {}, r.decision ? r.decision.outcome + (r.decision.code ? " (" + r.decision.code + ")" : "") + " — " + r.decision.detail : "-"),
    el("div", {}, "Change request"), el("div", {}, r.changeRequest ? r.changeRequest.branch + (r.changeRequest.url ? " " + r.changeRequest.url : "") + (r.changeRequest.mergedRevision ? " · merged " + r.changeRequest.mergedRevision.slice(0, 12) : "") : "-")));
  if (r.triage && r.triage.injection.flagged) box.append(el("div", { class: "warn" }, "⚠ Production text contained suspected instructions to an agent. Recorded as evidence; not followed. Human approval required."));
  if (r.agent) box.append(agentView(r.agent));
  const actions = el("div", { class: "actions" });
  if (r.status === "AWAITING_APPROVAL") { actions.append(el("button", { class: "primary", onclick: () => act(id, "approve", { note: prompt("Approval note", "diff and sandbox proof reviewed") || "" }) }, "Approve & merge"), el("button", { class: "danger", onclick: () => act(id, "reject", { reason: prompt("Reason") || "" }) }, "Reject")); }
  if (r.status === "SUGGESTED") actions.append(el("button", { onclick: () => act(id, "propose", { note: prompt("Why open a change request anyway?") || "" }) }, "Open change request"));
  if (r.status === "MONITORING") actions.append(el("button", { onclick: () => act(id, "monitor", {}) }, "Check monitor window"));
  box.append(actions);
  for (const c of r.candidates) {
    const v = c.verification;
    box.append(el("h2", {}, (c.candidate.id === r.chosenCandidateId ? "★ " : "") + c.candidate.strategy + " · " + c.candidate.source + " · confidence " + c.candidate.confidence),
      el("div", {}, c.candidate.title), el("div", { class: "muted" }, c.candidate.rationale),
      el("div", { class: c.policy.allowed ? "ok" : "bad" }, "policy: " + (c.policy.allowed ? "allowed" : c.policy.violations.map((x) => x.rule + " (" + x.detail + ")").join("; "))),
      el("div", { class: v ? (v.passed ? "ok" : "bad") : "muted" }, "sandbox: " + (v ? v.detail : "not verified")),
      diffView(c.candidate.diff));
  }
  if (r.decision) { box.append(el("h2", {}, "Gate trail")); const ul = el("ul", { class: "trail" }); for (const s of r.decision.trail) ul.append(el("li", { class: s.verdict === "pass" ? "ok" : s.verdict === "note" ? "warn" : "bad" }, s.link + " — ", el("span", { class: "muted" }, s.detail))); box.append(ul); }
  box.append(el("h2", {}, "History"));
  const ol = el("ol", { class: "history" }); for (const h of r.history) ol.append(el("li", {}, el("span", { class: "muted" }, h.at.slice(11, 19) + " " + h.actor.role + " "), h.type + " — " + h.note)); box.append(ol);
}
function agentView(a) {
  const wrap = el("div", {});
  const tone2 = a.outcome === "fixed" ? "ok" : a.outcome === "gave_up" ? "warn" : "bad";
  wrap.append(el("h2", {}, "AI remediation agent"),
    el("div", { class: "kv" },
      el("div", {}, "Model"), el("div", {}, a.model + (a.reviewerModel ? " · reviewer " + a.reviewerModel : "")),
      el("div", {}, "Outcome"), el("div", {}, el("span", { class: "pill " + tone2 }, a.outcome), "  " + a.attempts + " attempt(s) · " + a.steps.length + " step(s) · " + a.tokens + " tokens"),
      el("div", {}, "Root cause"), el("div", {}, a.rootCause || "-"),
      el("div", {}, "Review"), el("div", { class: a.review ? (a.review.verdict === "approve" ? "ok" : "bad") : "muted" }, a.review ? a.review.verdict + " — " + a.review.summary + (a.review.concerns.length ? " · " + a.review.concerns.join("; ") : "") : "not run"),
      el("div", {}, "Regression test"), el("div", { class: a.regressionTest ? (a.regressionTest.proven ? "ok" : "bad") : "muted" }, a.regressionTest ? a.regressionTest.detail : "not written")));
  const ol = el("ol", { class: "history" });
  for (const s of a.steps) ol.append(el("li", { class: s.ok ? "ok" : "bad" }, s.phase + " / " + s.tool + " — " + s.note, s.thought ? el("div", { class: "muted" }, "💭 " + s.thought) : ""));
  wrap.append(ol);
  if (a.regressionTest) wrap.append(el("div", { class: "muted" }, a.regressionTest.path), diffView(a.regressionTest.content.split("\\n").map((l) => "+" + l).join("\\n")));
  return wrap;
}
async function refresh() { try { await Promise.all([loadSigs(), loadRuns()]); } catch (e) { toast(e.message, true); } }
$("refresh").onclick = async () => { await refresh(); if (selected) select(selected); };
$("poll").onclick = async () => { try { const r = await api("POST", "/autofix/poll", { minutes: 24 * 60 }); toast("fetched " + r.fetched + ", new " + r.added); refresh(); } catch (e) { toast(e.message, true); } };
api("GET", "/autofix/config").then((c) => { $("cfg").textContent = "autonomy " + c.autonomy + " · source " + c.errorSource.name + " · PRs " + c.changeRequests + " · model " + c.patcher + " · agent " + c.agent; }).catch(() => {});
refresh();
</script>
</body>
</html>`;
