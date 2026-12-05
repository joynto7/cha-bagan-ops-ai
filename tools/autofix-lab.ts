/**
 * Interactive AutoFix lab — sets up a "live" incident you can work through in the console.
 *
 *   npm run autofix:lab -- --scenario AF-01      fresh repo + bad deploy + production traffic → errors.jsonl
 *   npm run autofix:api                          console on http://127.0.0.1:3100/autofix → Poll → Analyze → Approve
 *   npm run autofix:lab -- --scenario AF-01 --redeploy   deploy the repo's current main (the fix) and replay traffic
 *   (console) "Check monitor window"             → RESOLVED once the window has passed (or set monitor.window: 10s)
 *
 * Everything lives under .data/autofix/ (git-ignored): live-repo/, errors.jsonl, autofix-state.json.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { deployAndDrive, loadScenarios, prepareRepo } from "./autofix-sim.js";

const ROOT = resolve(import.meta.dirname, "..");
const DATA = resolve(process.env["AUTOFIX_DATA_DIR"] ?? join(ROOT, ".data/autofix"));
const REPO = resolve(process.env["AUTOFIX_REPO"] ?? join(DATA, "live-repo"));
const LOG = resolve(process.env["AUTOFIX_ERRORS_FILE"] ?? join(DATA, "errors.jsonl"));

const args = process.argv.slice(2);
const id = args[args.indexOf("--scenario") + 1];
if (!args.includes("--scenario") || !id) {
  console.log("usage: npm run autofix:lab -- --scenario AF-01 [--redeploy]\n\nscenarios:");
  for (const s of loadScenarios()) console.log(`  ${s.id}  ${s.title}`);
  process.exit(1);
}
const scenario = loadScenarios([id])[0];
if (!scenario) throw new Error(`unknown scenario ${id}`);
mkdirSync(DATA, { recursive: true });
const work = join(DATA, "deploys");

if (args.includes("--redeploy")) {
  const main = execFileSync("git", ["-C", REPO, "rev-parse", "main"], { encoding: "utf8" }).trim();
  rmSync(join(work, "redeploy"), { recursive: true, force: true });
  const r = deployAndDrive(work, REPO, main, "redeploy", scenario, LOG);
  console.log(`redeployed main ${main.slice(0, 12)}: ${JSON.stringify(r.stats)} → ${LOG}`);
} else {
  for (const p of [REPO, LOG, join(DATA, "autofix-state.json"), work])
    rmSync(p, { recursive: true, force: true });
  const release = prepareRepo(scenario, REPO);
  const r = deployAndDrive(work, REPO, release, "release", scenario, LOG);
  console.log(`${scenario.id} — ${scenario.title}\n${scenario.story}\n`);
  console.log(`repo     ${REPO} (release ${release.slice(0, 12)})`);
  console.log(`traffic  ${JSON.stringify(r.stats)}  →  ${r.errors} error log line(s) in ${LOG}`);
  console.log(
    `\nnext: npm run autofix:api   then open http://127.0.0.1:3100/autofix and press "Poll error source"`,
  );
  if (scenario.autonomy !== "L2")
    console.log(
      `(this scenario is designed for autonomy ${scenario.autonomy}: set it in config/autofix.yaml)`,
    );
}
