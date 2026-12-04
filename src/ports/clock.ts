/** Driven: time. Injected so scenario replays and recency rules are deterministic. */
export interface Clock {
  now(): Date;
}
