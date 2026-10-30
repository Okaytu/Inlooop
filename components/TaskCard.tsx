"use client";

import { Lock } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import type { Task } from "@/lib/types";
import { isOverdue, latestLine } from "@/lib/tasks";
import { cn, dueLabel } from "@/lib/utils";
import { TaskMeta } from "./TaskMeta";
import { Avatars, CRITICAL_EDGE, PriorityDot, STATUS, UnreadBadge } from "./ui";

const rise = { hidden: { opacity: 0, y: 8 }, show: { opacity: 1, y: 0 } };

// A link to the task's own address, so a long press or "Open in new tab" works as on any link; a
// plain tap opens the panel here.
export function TaskCard({ task, selected, onSelect }: { task: Task; selected: boolean; onSelect: (id: string) => void }) {
  const done = task.status === "done";
  const showStatus = done || task.status === "in_review" || !task.due_date;
  return (
    <motion.li variants={rise}>
      <a
        href={`/?task=${task.id}`}
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // a new tab or window, as any link
          e.preventDefault();
          onSelect(task.id);
        }}
        aria-current={selected ? "true" : undefined}
        className={cn("lift relative flex w-full flex-col gap-3.5 rounded-card bg-white/90 p-5 text-left shadow-solid", task.priority === "critical" && CRITICAL_EDGE)}
      >
        <AnimatePresence>
          {selected && (
            <motion.span
              initial={{ opacity: 0, scale: 1.015 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0 }}
              className="pointer-events-none absolute inset-0 rounded-card ring-1 ring-ink-2"
            />
          )}
        </AnimatePresence>
        <span className="flex w-full items-start gap-3">
          <span className="mt-[5px] flex">
            <PriorityDot priority={task.priority} />
          </span>
          <span className={cn("line-clamp-2 min-w-0 flex-1 text-18 font-medium", done ? "text-ink-2" : "text-ink")}>
            {task.title}
          </span>
          {task.private && (
            <span className="mt-[3px] flex shrink-0 text-ink-2">
              <Lock className="size-4" strokeWidth={1.5} aria-hidden />
              <span className="sr-only">Private</span>
            </span>
          )}
          {task.unread > 0 && <UnreadBadge count={task.unread} />}
        </span>
        {task.latest && (
          <span className="-mt-1.5 line-clamp-1 w-full text-14 text-ink-2">
            <span className="text-ink">{task.latest.sender}:</span> {latestLine(task.latest)}
          </span>
        )}
        <span className="flex w-full items-center justify-between gap-3">
          <Avatars people={task.assignees} status={task.status} />
          <span className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
            <TaskMeta task={task} />
            <span className={cn("text-14", isOverdue(task) ? "text-pink-label" : "text-ink-2")}>
              {showStatus || !task.due_date ? STATUS[task.status].label : dueLabel(task.due_date)}
            </span>
          </span>
        </span>
      </a>
    </motion.li>
  );
}
