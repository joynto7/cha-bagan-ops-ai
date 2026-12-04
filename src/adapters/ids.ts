import { randomUUID } from "node:crypto";
import type { IdGenerator } from "../app/repositories.js";

/** Random, never derived from fixture content, so substituted IDs or seeds cannot collide with ours. */
export class RandomIds implements IdGenerator {
  next(prefix: string): string {
    return `${prefix}-${randomUUID().slice(0, 8).toUpperCase()}`;
  }
}
