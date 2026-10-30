import { Clock, ListChecks, Timer } from "lucide-react";
import type { Task } from "@/lib/types";
import { cn, hours } from "@/lib/utils";

export { hours }; // logged time, "45m", "2h", "2h 5m" (lib/utils.ts)

// While your own timer runs on a task, "Timer on" in the panel's running-timer style (dark, never
// a tinted status badge); its logged time, where `hours` asks for it; and its checklist progress
// ("3/5", green once all are done). The progress comes last, so beside a date it sits in the same
// place on every card, timer or not. Nothing when there is nothing to show.
export function TaskMeta({ task, hours: withHours = false, className }: { task: Task; hours?: boolean; className?: string }) {
  const { done, total } = task.progress;
  const logged = withHours && task.time.total_min > 0;
  // Someone has spent more than the time planned for them (a running timer counts once stopped).
  const over = task.assignees.some((a) => a.planned_min != null && a.spent_min > a.planned_min);
  if (!total && !logged && !over && !task.time.running_since) return null;
  return (
    <span className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 text-13 text-ink-2", className)}>
      {task.time.running_since && (
        <span className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full bg-ink px-2.5 text-12 text-white">
          <Timer className="size-3.5" strokeWidth={1.5} aria-hidden />
          Timer on
        </span>
      )}
      {logged && (
        <span className="inline-flex items-center gap-1">
          <Clock className="size-4 shrink-0" strokeWidth={1.5} aria-hidden />
          {hours(task.time.total_min)}
          <span className="sr-only"> logged</span>
        </span>
      )}
      {over && (
        <span className="inline-flex h-6 shrink-0 items-center rounded-full bg-pink-tint px-2.5 text-12 text-pink-strong">
          Over time
        </span>
      )}
      {total > 0 && (
        <span className={cn("inline-flex items-center gap-1 tabular-nums", done === total && "text-green-label")}>
          <ListChecks className="size-4 shrink-0" strokeWidth={1.5} aria-hidden />
          {done}/{total}
          <span className="sr-only"> checklist items done</span>
        </span>
      )}
    </span>
  );
}
