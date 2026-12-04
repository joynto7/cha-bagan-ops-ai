/**
 * Shared outbound HTTP for the live telemetry adapters: a timeout per call and a query budget per
 * minute, so the platform's own polling stays bounded (14C) and a slow backend fails fast.
 */
export class QueryBudgetExceeded extends Error {
  constructor(limit: number) {
    super(`query budget exhausted (${limit}/min); refusing to add load to the backends`);
  }
}

export class QueryBudget {
  private stamps: number[] = [];
  constructor(private readonly perMinute: () => number) {}
  take() {
    const now = Date.now();
    this.stamps = this.stamps.filter((t) => now - t < 60_000);
    if (this.stamps.length >= this.perMinute()) throw new QueryBudgetExceeded(this.perMinute());
    this.stamps.push(now);
  }
  used() {
    const now = Date.now();
    return this.stamps.filter((t) => now - t < 60_000).length;
  }
}

export async function getJson(url: string, timeoutMs: number, headers: Record<string, string> = {}) {
  const res = await fetch(url, {
    headers: { accept: "application/json", ...headers },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok)
    throw new Error(`${new URL(url).host} answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as unknown;
}

/** True when `url` answers 2xx within the timeout. */
export async function probe(url: string, timeoutMs: number): Promise<{ up: boolean; detail: string }> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    return { up: res.ok, detail: res.ok ? "ok" : `answered ${res.status}` };
  } catch (err) {
    return { up: false, detail: (err as Error).message };
  }
}

export const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000);
