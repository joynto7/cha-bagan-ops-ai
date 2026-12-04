import type { SVGProps } from "react";
import { cn } from "@/lib/utils";

/**
 * A tick that draws itself in when it appears (a step just completed), optionally inside a ring.
 * Same geometry as lucide's Check / CircleCheck so it sits in the same places.
 */
export function CheckMark({
  ring = false,
  delay = 0,
  className,
  strokeWidth = 2,
  ...props
}: SVGProps<SVGSVGElement> & { ring?: boolean; delay?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn("size-4", className)}
      {...props}
    >
      {ring && (
        <circle
          cx="12"
          cy="12"
          r="10"
          className="animate-pop"
          style={{ animationDelay: `${delay}ms`, transformBox: "fill-box", transformOrigin: "center" }}
        />
      )}
      <path
        d={ring ? "m9 12 2 2 4-4" : "M20 6 9 17l-5-5"}
        pathLength={1}
        className="animate-draw"
        style={{ animationDelay: `${delay + (ring ? 120 : 0)}ms` }}
      />
    </svg>
  );
}
