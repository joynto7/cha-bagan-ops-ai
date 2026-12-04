/** Lists and loads the replayable scenarios from a fixture directory's `index.json`. */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { ObservationSet } from "../../core/index.js";
import { FixtureFormatError, loadCompactFixture } from "./compact-loader.js";

import type { Reading } from "../../app/repositories.js";

export type { Reading };

const IndexSchema = z.object({
  scenarios: z.array(z.object({ id: z.string(), title: z.string(), file: z.string() }).loose()),
});

export interface ScenarioEntry {
  readonly id: string;
  readonly title: string;
  readonly reading: Reading;
}

export class FixtureCatalog {
  constructor(private readonly root: string) {}

  private dir(reading: Reading) {
    return reading === "corrected" ? join(this.root, "corrected") : this.root;
  }

  private async index(reading: Reading) {
    const path = join(this.dir(reading), "index.json");
    const parsed = IndexSchema.safeParse(JSON.parse(await readFile(path, "utf8")));
    if (!parsed.success) throw new FixtureFormatError(path, parsed.error.issues[0]?.message ?? "bad index");
    return parsed.data.scenarios;
  }

  async list(reading: Reading): Promise<ScenarioEntry[]> {
    return (await this.index(reading)).map((s) => ({ id: s.id, title: s.title, reading }));
  }

  /** Returns null for an unknown scenario id so callers can answer 404 rather than crash. */
  async load(scenarioId: string, reading: Reading): Promise<ObservationSet | null> {
    const entry = (await this.index(reading)).find((s) => s.id === scenarioId);
    return entry ? loadCompactFixture(join(this.dir(reading), entry.file)) : null;
  }
}
