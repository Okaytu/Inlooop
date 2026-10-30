"use client";

import { animate, motion, useMotionValue, useReducedMotion, useTransform } from "motion/react";
import { useEffect, type ReactNode } from "react";
import type { Tab, Tile } from "@/lib/tasks";
import { cn } from "@/lib/utils";

// "Got it" never splits across lines; phones get a shorter label that fits half the screen, and
// screen readers always hear the full one.
const gotIt = <span className="whitespace-nowrap">“Got it”</span>;
const TILES: { key: Tile; label: ReactNode; tile: string; number: string }[] = [
  { key: "due_today", label: "Due today", tile: "bg-green-tint text-green-label", number: "text-green-strong" },
  { key: "overdue", label: "Overdue", tile: "bg-pink-tint text-pink-label", number: "text-pink-strong" },
  { key: "in_progress", label: "In progress", tile: "bg-blue-tint text-blue-label", number: "text-blue-strong" },
  {
    key: "waiting",
    label: (
      <>
        <span aria-hidden className="sm:hidden">No {gotIt} yet</span>
        <span className="max-sm:sr-only">Waiting on {gotIt}</span>
      </>
    ),
    tile: "bg-yellow-tint text-yellow-label", number: "text-yellow-strong" },
];
// On Assigned to me the tile counts tasks still waiting on your own Got it: new work for you, not
// someone you wait on.
const NEW_FOR_YOU = (
  <>
    <span aria-hidden className="sm:hidden">New for you</span>
    <span className="max-sm:sr-only">New for you · tap {gotIt}</span>
  </>
);

// Today summary: each tile is also a quick filter for the list below.
export function SummaryTiles({
  counts,
  tab,
  active,
  onSelect,
}: {
  counts: Record<Tile, number>;
  tab: Tab;
  active: Tile | null;
  onSelect: (tile: Tile | null) => void;
}) {
  return (
    <div role="group" aria-label="Today" className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
      {TILES.map((t) => (
        <button
          key={t.key}
          type="button"
          aria-pressed={active === t.key}
          onClick={() => onSelect(active === t.key ? null : t.key)}
          className={cn(
            "lift flex h-24 flex-col justify-between rounded-tile p-4 text-left shadow-solid sm:px-5",
            t.tile,
            active === t.key && "ring-[1.5px] ring-current",
          )}
        >
          <span className="text-15">{t.key === "waiting" && tab === "to_me" ? NEW_FOR_YOU : t.label}</span>
          <CountUp value={counts[t.key]} className={cn("text-32 font-medium tabular-nums", t.number)} />
        </button>
      ))}
    </div>
  );
}

export function CountUp({ value, className }: { value: number; className?: string }) {
  const count = useMotionValue(0);
  const text = useTransform(count, (v) => Math.round(v).toString());
  const reduce = useReducedMotion();
  useEffect(() => {
    if (reduce) return count.set(value);
    const controls = animate(count, value, { duration: 0.6, ease: "easeOut" });
    return () => controls.stop();
  }, [value, reduce, count]);
  return <motion.span className={className}>{text}</motion.span>;
}
