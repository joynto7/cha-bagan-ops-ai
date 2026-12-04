import { useLayoutEffect, useRef } from "react";

/** True when the operator asked the OS for reduced motion; JS-driven animation (charts) checks this. */
export const prefersReducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

/** Same curve as --ease-out-soft, close enough for number tweens: fast start, gentle landing. */
export const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);

/** Whether an element is on screen right now (used so on-screen content never flashes hidden). */
export const inView = (el: Element) => {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.bottom > 0 && r.top < window.innerHeight;
};

// One shared observer for every scroll-in target, so many cards cost one observer, not many.
let observer: IntersectionObserver | null = null;
const pending = new WeakMap<Element, () => void>();

/** Calls `cb` once, the first time `el` scrolls into view. Returns a cancel function. */
export function observeOnce(el: Element, cb: () => void): () => void {
  if (typeof IntersectionObserver === "undefined") {
    cb();
    return () => {};
  }
  observer ??= new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      const fn = pending.get(e.target);
      pending.delete(e.target);
      observer?.unobserve(e.target);
      fn?.();
    }
  });
  pending.set(el, cb);
  observer.observe(el);
  return () => {
    pending.delete(el);
    observer?.unobserve(el);
  };
}

/**
 * Fade-and-rise when an element first scrolls into view. Content already on screen is left alone
 * (the entrance stagger covers it), and nothing is hidden under reduced motion.
 */
export function useReveal<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || prefersReducedMotion() || inView(el)) return;
    el.dataset.reveal = "hidden";
    const stop = observeOnce(el, () => {
      el.dataset.reveal = "shown";
    });
    return () => {
      stop();
      delete el.dataset.reveal;
    };
  }, []);
  return ref;
}
