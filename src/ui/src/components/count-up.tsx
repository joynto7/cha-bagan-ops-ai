import { useLayoutEffect, useRef } from "react";
import { easeOutCubic, inView, observeOnce, prefersReducedMotion } from "@/lib/motion";

type Format = (n: number | null | undefined) => string;

/** Formats like `String(v)` for the final value, with the same number of decimals on the way. */
export const plain =
  (v: number | null | undefined): Format =>
  (n) => {
    if (n === v || n === null || n === undefined || v === null || v === undefined) return String(n);
    const decimals = String(v).split(".")[1]?.length ?? 0;
    return n.toFixed(decimals);
  };

/**
 * A number that counts up when it first scrolls into view, and from its old value when it changes.
 * Display only: the DOM always lands on exactly `format(value)`, the same text as without motion.
 * Skipped under reduced motion, for non-numbers, and when nothing changed.
 */
export function CountUp({
  value,
  format,
  duration = 750,
  className,
}: {
  value: number | null | undefined;
  format: Format;
  duration?: number;
  className?: string;
}) {
  const text = format(value);
  const ref = useRef<HTMLSpanElement>(null);
  const last = useRef<number | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    const node = el?.firstChild;
    const target = value;
    if (
      !el ||
      !(node instanceof Text) ||
      target === null ||
      target === undefined ||
      !Number.isFinite(target)
    ) {
      last.current = target ?? null;
      return;
    }
    const start = last.current ?? 0;
    last.current = target;
    if (prefersReducedMotion() || start === target) return;

    let raf = 0;
    let finished = false;
    const run = () => {
      const t0 = performance.now();
      node.nodeValue = format(start);
      const tick = (now: number) => {
        // rAF stamps the frame start, which can precede t0: clamp so the first frame never undershoots.
        const p = Math.min(1, Math.max(0, (now - t0) / duration));
        node.nodeValue = p < 1 ? format(start + (target - start) * easeOutCubic(p)) : text;
        if (p < 1) raf = requestAnimationFrame(tick);
        else finished = true;
      };
      raf = requestAnimationFrame(tick);
    };
    const stop = inView(el) ? (run(), () => {}) : observeOnce(el, run);
    return () => {
      stop();
      cancelAnimationFrame(raf);
      node.nodeValue = text;
      // Interrupted (re-render, StrictMode remount): let the next run replay from the same start.
      if (!finished) last.current = start;
    };
    // `format` is a pure formatter (often an inline arrow); `text` already captures its output.
  }, [value, text, duration]);

  return (
    <span ref={ref} className={className}>
      {text}
    </span>
  );
}
