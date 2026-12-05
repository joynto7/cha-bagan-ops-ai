/**
 * AutoFix run stores: in-memory (tests) and a JSON-file store (single-node runs without Postgres).
 * Runs are written whole (their history is append-only inside); events are de-duplicated by id.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AutofixRun, ErrorEvent } from "../../core/autofix/index.js";
import type { AutofixStore } from "../../ports/autofix.js";

export class InMemoryAutofixStore implements AutofixStore {
  private readonly runs = new Map<string, AutofixRun>();
  private readonly evts = new Map<string, ErrorEvent>();
  async save(run: AutofixRun) {
    this.runs.set(run.id, run);
  }
  async get(id: string) {
    return this.runs.get(id) ?? null;
  }
  async list() {
    return [...this.runs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  async findByKey(key: string) {
    return (await this.list()).find((r) => r.key === key) ?? null;
  }
  async saveEvents(events: readonly ErrorEvent[]) {
    let added = 0;
    for (const e of events)
      if (!this.evts.has(e.id)) {
        this.evts.set(e.id, e);
        added++;
      }
    return added;
  }
  async events() {
    return [...this.evts.values()];
  }
}

export class FileAutofixStore implements AutofixStore {
  private readonly memory = new InMemoryAutofixStore();
  private readonly file: string;
  constructor(dir: string) {
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, "autofix-state.json");
    if (existsSync(this.file)) {
      const state = JSON.parse(readFileSync(this.file, "utf8")) as {
        runs: AutofixRun[];
        events: ErrorEvent[];
      };
      for (const r of state.runs) void this.memory.save(r);
      void this.memory.saveEvents(state.events);
    }
  }
  private async flush() {
    const tmp = `${this.file}.tmp`;
    writeFileSync(
      tmp,
      JSON.stringify({ runs: await this.memory.list(), events: await this.memory.events() }),
    );
    renameSync(tmp, this.file); // atomic replace: a crash never leaves a half-written state file
  }
  async save(run: AutofixRun) {
    await this.memory.save(run);
    await this.flush();
  }
  get(id: string) {
    return this.memory.get(id);
  }
  list() {
    return this.memory.list();
  }
  findByKey(key: string) {
    return this.memory.findByKey(key);
  }
  async saveEvents(events: readonly ErrorEvent[]) {
    const n = await this.memory.saveEvents(events);
    if (n > 0) await this.flush();
    return n;
  }
  events() {
    return this.memory.events();
  }
}
