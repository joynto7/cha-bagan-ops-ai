/** Shared panel primitives for every console page: card shell, pills, stats, empty states, segments. */
import type { LucideIcon } from "lucide-react";
import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/** ok = healthy/done · warn = waits on a human · bad = failing · info = the agent is working · idle = neutral. */
export type Tone = "ok" | "warn" | "bad" | "info" | "idle";

export const toneText: Record<Tone, string> = {
  ok: "text-ok-ink",
  warn: "text-warn-ink",
  bad: "text-bad-ink",
  info: "text-foreground",
  idle: "text-muted-foreground",
};
export const toneDot: Record<Tone, string> = {
  ok: "bg-ok",
  warn: "bg-sev-2",
  bad: "bg-sev-1",
  info: "bg-measured",
  idle: "bg-muted-foreground/50",
};
export const tonePill: Record<Tone, string> = {
  ok: "border-ok/25 bg-ok/10 text-ok-ink",
  warn: "border-sev-2/25 bg-sev-2/10 text-warn-ink",
  bad: "border-sev-1/25 bg-sev-1/10 text-bad-ink",
  info: "border-measured/25 bg-measured/10 text-foreground",
  idle: "border-border bg-muted text-muted-foreground",
};

/** Status as dot + label: colour never carries the meaning alone. */
export function Pill({
  tone,
  children,
  pulse,
  title,
}: {
  tone: Tone;
  children: ReactNode;
  pulse?: boolean;
  title?: string;
}) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-semibold tracking-wide whitespace-nowrap",
        tonePill[tone],
      )}
    >
      <span className="relative flex size-1.5" aria-hidden>
        {pulse && <span className={cn("animate-beacon absolute inset-0 rounded-full", toneDot[tone])} />}
        <span className={cn("relative size-1.5 rounded-full", toneDot[tone])} />
      </span>
      {children}
    </span>
  );
}

/** Card shell: icon, eyebrow, title and description on the left; actions on the right; body below a rule. */
export function Section({
  icon: Icon,
  eyebrow,
  title,
  description,
  actions,
  className,
  children,
}: {
  icon: LucideIcon;
  eyebrow: string;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <Card className={cn("gap-0 overflow-hidden py-0", className)}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3 px-6 pt-5 pb-4">
        <div className="flex min-w-0 items-start gap-3">
          <span className="bg-primary/10 text-primary ring-primary/15 grid size-9 shrink-0 place-items-center rounded-xl ring-1">
            <Icon className="size-[18px]" aria-hidden />
          </span>
          <div className="min-w-0">
            <div className="eyebrow">{eyebrow}</div>
            <h2 className="mt-0.5 flex flex-wrap items-center gap-2 text-[15px] font-semibold tracking-[-0.01em]">
              {title}
            </h2>
            {description && (
              <p className="text-muted-foreground mt-1 text-xs [overflow-wrap:anywhere]">{description}</p>
            )}
          </div>
        </div>
        {actions}
      </div>
      {children && <div className="border-t">{children}</div>}
    </Card>
  );
}

export function Stat({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: Tone;
}) {
  return (
    <div className="min-w-0 px-6 py-4">
      <div className="eyebrow">{label}</div>
      <div
        className={cn(
          "mt-2 truncate text-[24px] leading-none font-semibold tracking-[-0.02em] tabular-nums",
          tone && tone !== "idle" && tone !== "info" && toneText[tone],
        )}
      >
        {value}
      </div>
      {hint && <div className="text-muted-foreground mt-2 truncate text-xs tabular-nums">{hint}</div>}
    </div>
  );
}

export function EmptyState({
  icon: Icon,
  title,
  detail,
}: {
  icon: LucideIcon;
  title: string;
  detail?: string;
}) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
      <span className="bg-muted text-muted-foreground grid size-10 place-items-center rounded-full">
        <Icon className="size-5" aria-hidden />
      </span>
      <div className="text-sm font-medium">{title}</div>
      {detail && <div className="text-muted-foreground max-w-md text-xs">{detail}</div>}
    </div>
  );
}

/** A radio group drawn as segments; arrow keys move the choice, Tab enters and leaves the group. */
export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  label = (v) => String(v),
  ariaLabel = "Window",
}: {
  value: T;
  options: readonly T[];
  onChange: (v: T) => void;
  label?: (v: T) => ReactNode;
  ariaLabel?: string;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step =
      e.key === "ArrowRight" || e.key === "ArrowDown"
        ? 1
        : e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? -1
          : 0;
    if (!step) return;
    e.preventDefault();
    const next = (options.indexOf(value) + step + options.length) % options.length;
    onChange(options[next]!);
    refs.current[next]?.focus();
  };
  return (
    <div
      className="bg-muted inline-flex rounded-lg p-0.5"
      role="radiogroup"
      aria-label={ariaLabel}
      onKeyDown={onKeyDown}
    >
      {options.map((m, i) => (
        <button
          key={m}
          ref={(el) => {
            refs.current[i] = el;
          }}
          type="button"
          role="radio"
          aria-checked={m === value}
          tabIndex={m === value ? 0 : -1}
          onClick={() => onChange(m)}
          className={cn(
            "h-7 cursor-pointer rounded-md px-3 text-xs font-medium tabular-nums transition-all duration-150",
            m === value ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {label(m)}
        </button>
      ))}
    </div>
  );
}

/** A small outlined action for card headers (exports, recompute, open in new tab). */
export const headerAction =
  "text-muted-foreground hover:text-foreground hover:bg-muted inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-3.5";

export const thClass = "eyebrow h-9 first:pl-6 last:pr-6";
