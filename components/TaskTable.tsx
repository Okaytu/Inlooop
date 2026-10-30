"use client";

import { memo } from "react";
import { Lock } from "lucide-react";
import type { Task } from "@/lib/types";
import { isOverdue } from "@/lib/tasks";
import { cn, dueLabel, formatDay } from "@/lib/utils";
import { TaskMeta } from "./TaskMeta";
import { Avatars, Badge, PRIORITY, PriorityDot, STATUS, UnreadBadge } from "./ui";

const head = "h-11 px-4 text-left text-13 font-normal text-ink-2 first:pl-5 last:pr-5";
const cell = "px-4 py-3 first:pl-5 last:pr-5";

// The same tasks as the cards, one row each. A click anywhere on the row opens the task;
// the title is the row's real link (its own address), so keyboards and screen readers get it too,
// and Cmd/Ctrl-click, a middle click or "Open in new tab" open it in a new tab.
// showCreator: off on "Assigned by me", where every row would just say you.
function TaskTableView({
  tasks,
  selectedId,
  onSelect,
  showCreator,
}: {
  tasks: Task[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  showCreator: boolean;
}) {
  return (
    <div className="overflow-hidden rounded-card bg-white/90 shadow-solid">
      <table className="w-full table-fixed">
        <thead>
          <tr className="border-b border-line">
            <th scope="col" className={head}>Task</th>
            <th scope="col" className={cn(head, "w-[112px]")}>Priority</th>
            <th scope="col" className={cn(head, "w-[120px]")}>Status</th>
            <th scope="col" className={cn(head, "w-[132px]")}>Assigned to</th>
            {showCreator && (
              <th scope="col" className={cn(head, "w-[160px] max-lg:hidden")}>
                Assigned by
              </th>
            )}
            <th scope="col" className={cn(head, "w-[148px]")}>Due</th>
          </tr>
        </thead>
        <tbody>
          {tasks.map((t) => {
            const done = t.status === "done";
            const selected = t.id === selectedId;
            return (
              <tr
                key={t.id}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // a new tab or window, as any link
                  e.preventDefault(); // a plain click opens the panel here
                  // Focus the title first, so closing the task returns focus to this row.
                  e.currentTarget.querySelector("a")?.focus({ preventScroll: true });
                  onSelect(t.id);
                }}
                className={cn(
                  "cursor-pointer border-b border-line transition-colors last:border-b-0",
                  selected ? "bg-blue-tint" : "hover:bg-field",
                )}
              >
                <th scope="row" className={cn(cell, "text-left font-normal")}>
                  <span className="flex min-w-0 items-center gap-2">
                    <a
                      href={`/?task=${t.id}`}
                      aria-current={selected ? "true" : undefined}
                      // flex-1 pushes the unread badge to the cell's right edge, so badges line up in one column.
                      className={cn("line-clamp-2 min-w-0 flex-1 text-left text-15 font-medium", done ? "text-ink-2" : "text-ink")}
                    >
                      {t.title}
                    </a>
                    {t.private && (
                      <span className="flex shrink-0 text-ink-2">
                        <Lock className="size-4" strokeWidth={1.5} aria-hidden />
                        <span className="sr-only">Private</span>
                      </span>
                    )}
                    {t.unread > 0 && <UnreadBadge count={t.unread} />}
                  </span>
                  <TaskMeta task={t} hours className="mt-1" />
                </th>
                <td className={cell}>
                  <span className="flex items-center gap-2 text-14 text-ink">
                    <PriorityDot priority={t.priority} label={false} />
                    {PRIORITY[t.priority].label}
                  </span>
                </td>
                <td className={cell}>
                  <Badge tone={STATUS[t.status].tone}>{STATUS[t.status].label}</Badge>
                </td>
                <td className={cell}>
                  <Avatars people={t.assignees} status={t.status} />
                </td>
                {showCreator && <td className={cn(cell, "truncate text-14 text-ink-2 max-lg:hidden")}>{t.created_by.full_name}</td>}
                <td className={cn(cell, "whitespace-nowrap text-14", isOverdue(t) ? "text-pink-label" : "text-ink-2")}>
                  {!t.due_date ? "—" : done ? formatDay(t.due_date) : dueLabel(t.due_date)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// Redrawn only when its props change: the main page's list follows a tab switch a moment later (MainScreen).
export const TaskTable = memo(TaskTableView);
