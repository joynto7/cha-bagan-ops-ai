/**
 * Decorators that give every pipeline stage, tool call and LLM call its own span (R13) without the
 * use cases knowing about telemetry: the composition root wraps the objects it hands out.
 */
import type { Attrs, Tracer } from "./tracer.js";

/**
 * Wraps every method of `target` so each call runs in a span named `<prefix>.<method>`.
 * `attrs` may derive span attributes from the call's arguments.
 */
export function instrument<T extends object>(
  tracer: Tracer,
  target: T,
  prefix: string,
  options: {
    attrs?: (method: string, args: readonly unknown[]) => Attrs;
    onResult?: (method: string, result: unknown, set: (a: Attrs) => void) => void;
    onError?: (method: string, error: unknown) => void;
    kind?: "internal" | "client";
  } = {},
): T {
  return new Proxy(target, {
    get(obj, prop, receiver) {
      const value = Reflect.get(obj, prop, receiver) as unknown;
      if (typeof value !== "function" || typeof prop !== "string" || prop === "constructor") return value;
      return function (this: unknown, ...args: unknown[]) {
        return tracer.span(
          `${prefix}.${prop}`,
          { "code.function": prop, ...(options.attrs?.(prop, args) ?? {}) },
          async (set) => {
            try {
              const result = await (value as (...a: unknown[]) => unknown).apply(obj, args);
              options.onResult?.(prop, result, set);
              return result;
            } catch (err) {
              options.onError?.(prop, err);
              throw err;
            }
          },
          { kind: options.kind ?? "internal" },
        );
      };
    },
  });
}

/** Span attributes for an incident-scoped call: the first string argument is the incident id. */
export const incidentAttrs = (_m: string, args: readonly unknown[]): Attrs =>
  typeof args[0] === "string" ? { "incident.id": args[0] } : {};
