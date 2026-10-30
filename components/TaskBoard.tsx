"use client";

import { ChevronDown, Lock } from "lucide-react";
import { memo, useEffect, useState, type DragEvent } from "react";
import type { Status, Task } from "@/lib/types";
import { isOverdue, latestLine } from "@/lib/tasks";
import { cn, DRAG_ID, dueLabel, formatDay } from "@/lib/utils";
import { TaskMeta } from "./TaskMeta";
import { Avatars, CRITICAL_EDGE, PriorityDot, STATUS, TONE, UnreadBadge } from "./ui";

const COLUMNS: Status[] = ["todo", "in_progress", "in_review", "done"];
// A column shows its first 20 cards, then "Show N more", as the Deadlines columns do (the owner, 29 Oct):
// a company's board drew hundreds of cards at once, and lagged.
const FIRST = 20;

// A sideways-scrolling row (this board, the Deadlines runway) fades at its right edge while there's
// more to scroll to: the scrollbar is often hidden (Macs, tablets), and a column cut off at the edge
// doesn't say another follows. The mask stays on, solid, at the end: a mask changes how the runway's glass
// columns blur what's behind them, so taking it off there would change their look mid-scroll.
const FADE = "[mask-image:linear-gradient(to_right,#000_calc(100%_-_4rem),transparent)]";
const SOLID = "[mask-image:linear-gradient(#000,#000)]";
export function useScrollFade<T extends HTMLElement>() {
  const [el, setEl] = useState<T | null>(null); // set as the row's ref: the row, once it's on screen
  const [state, setState] = useState<"fits" | "more" | "end">("fits");
  useEffect(() => {
    if (!el) return;
    const check = () =>
      setState(el.scrollWidth <= el.clientWidth + 1 ? "fits" : el.scrollLeft + el.clientWidth < el.scrollWidth - 1 ? "more" : "end");
    const sizes = new ResizeObserver(check); // also runs once as it starts watching
    for (const box of [el, ...el.children]) sizes.observe(box);
    el.addEventListener("scroll", check, { passive: true });
    return () => {
      sizes.disconnect();
      el.removeEventListener("scroll", check);
    };
  }, [el]);
  return [setEl, state === "more" ? FADE : state === "end" ? SOLID : undefined] as const;
}

// While a card is dragged over a column, the column lights up in its status colour.
const DROP: Record<Status, { zone: string; text: string }> = {
  todo: { zone: "outline-ink-2 from-tray/80 to-tray/80", text: "text-ink-2" },
  in_progress: { zone: "outline-blue from-blue-tint/80 to-blue-tint/80", text: "text-blue-label" },
  in_review: { zone: "outline-yellow from-yellow-tint/80 to-yellow-tint/80", text: "text-yellow-label" },
  done: { zone: "outline-green from-green-tint/80 to-green-tint/80", text: "text-green-label" },
};

// Tasks in status columns. Dragging a card to another column changes its status (an assignee's
// "Done" on work from a level above still goes to review); each card's Move menu does the same on
// touch screens, and the task panel's status menu for keyboards.
function TaskBoardView({
  tasks,
  selectedId,
  onSelect,
  onStatus,
}: {
  tasks: Task[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onStatus: (task: Task, status: Status) => void;
}) {
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<Status | null>(null);
  const [all, setAll] = useState<Partial<Record<Status, boolean>>>({}); // the columns showing every card

  function drop(e: DragEvent, status: Status) {
    e.preventDefault();
    const task = tasks.find((t) => t.id === e.dataTransfer.getData(DRAG_ID));
    setOver(null);
    setDragging(null);
    if (task && task.status !== status) onStatus(task, status);
  }

  const [setRow, fade] = useScrollFade<HTMLDivElement>();

  return (
    // Scrolls sideways when the columns don't fit (tablets). A scroll box clips whatever paints outside
    // it, so the padding (taken back by the negative margins) leaves room for the columns' shadows. From
    // 1024px the four fit, and it's no scroll box: Safari draws one apart from the page, and stopped
    // drawing a board thousands of pixels tall partway down as the page scrolled (the owner, 29 Oct).
    <div ref={setRow} className={cn("-mx-3 -mb-8 flex gap-4 px-3 pb-10 max-lg:overflow-x-auto sm:-mx-4 sm:px-4", fade)}>
      {COLUMNS.map((status) => {
        const column = tasks.filter((t) => t.status === status);
        return (
          <section
            key={status}
            aria-label={`${STATUS[status].label}, ${column.length}`}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(status);
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null);
            }}
            onDrop={(e) => drop(e, status)}
            className={cn(
              "glass-flat flex min-h-[360px] min-w-[232px] flex-1 flex-col gap-3 rounded-tile p-3", // 4 columns fit from 1024px
              // Outline drawn inside the column, so nothing clips it; the tint is a background image,
              // so it sits on the glass instead of fighting it for background-color.
              over === status && cn("bg-linear-to-b outline-2 -outline-offset-2", DROP[status].zone),
            )}
          >
            <h2 className="flex items-center justify-between px-1 pt-0.5">
              <span className={cn("inline-flex h-7 items-center rounded-full px-3 text-13", TONE[STATUS[status].tone])}>
                {STATUS[status].label}
              </span>
              <span className="text-13 text-ink-2">{column.length}</span>
            </h2>
            {(all[status] ? column : column.slice(0, FIRST)).map((t) => (
              // The whole card drags; the link inside opens the task (Cmd/Ctrl-click: in a new tab).
              <div
                key={t.id}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData(DRAG_ID, t.id);
                  e.dataTransfer.effectAllowed = "move";
                  setDragging(t.id);
                }}
                onDragEnd={() => {
                  setDragging(null);
                  setOver(null);
                }}
                className={cn(
                  "lift flex flex-col rounded-card bg-white/90 shadow-solid",
                  t.id === selectedId && "ring-1 ring-ink-2",
                  t.priority === "critical" && CRITICAL_EDGE,
                  dragging === t.id && "opacity-50",
                )}
              >
                <a
                  href={`/?task=${t.id}`}
                  draggable={false} // the card drags, not the link on its own
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // a new tab or window, as any link
                    e.preventDefault();
                    onSelect(t.id);
                  }}
                  aria-current={t.id === selectedId ? "true" : undefined}
                  className="flex flex-col gap-3 rounded-card p-4"
                >
                  <span className="flex w-full items-start gap-2.5">
                    <span className="mt-[5px] flex">
                      <PriorityDot priority={t.priority} />
                    </span>
                    <span className={cn("line-clamp-3 min-w-0 flex-1 text-15 font-medium", t.status === "done" ? "text-ink-2" : "text-ink")}>
                      {t.title}
                    </span>
                    {t.private && (
                      <span className="mt-[3px] flex shrink-0 text-ink-2">
                        <Lock className="size-4" strokeWidth={1.5} aria-hidden />
                        <span className="sr-only">Private</span>
                      </span>
                    )}
                    {t.unread > 0 && <UnreadBadge count={t.unread} />}
                  </span>
                  {t.latest && (
                    <span className="line-clamp-1 w-full text-13 text-ink-2">
                      <span className="text-ink">{t.latest.sender}:</span> {latestLine(t.latest)}
                    </span>
                  )}
                  {t.tags.length > 0 && (
                    <span className="flex flex-wrap gap-1.5">
                      {t.tags.map((tag) => (
                        <span key={tag} className="inline-flex h-6 items-center rounded-full bg-tray px-2.5 text-12 text-ink-2">
                          {tag}
                        </span>
                      ))}
                    </span>
                  )}
                  <span className="flex w-full items-center justify-between gap-2">
                    <Avatars people={t.assignees} status={t.status} size={24} />
                    {/* As on the phone cards: [Timer on] [3/5] [date], so the progress sits beside the date. */}
                    <span className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
                      <TaskMeta task={t} />
                      {t.due_date && (
                        <span className={cn("text-13", isOverdue(t) ? "text-pink-label" : "text-ink-2")}>
                          {t.status === "done" ? formatDay(t.due_date) : dueLabel(t.due_date)}
                        </span>
                      )}
                    </span>
                  </span>
                </a>
                {/* A finger can't drag (the browser's drag is mouse only), so touch screens get a menu. */}
                <label className="relative mx-4 -mt-1 mb-4 hidden h-8 items-center gap-1.5 self-start rounded-full px-3 text-13 text-ink ring-1 ring-line has-[:focus-visible]:outline-1 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ink-2 pointer-coarse:inline-flex">
                  Move
                  <ChevronDown className="size-3.5" strokeWidth={1.5} aria-hidden />
                  <select
                    aria-label={`Move “${t.title}”`}
                    value={t.status}
                    onChange={(e) => onStatus(t, e.target.value as Status)}
                    className="absolute inset-0 cursor-pointer appearance-none opacity-0"
                  >
                    {COLUMNS.map((s) => (
                      <option key={s} value={s}>
                        {STATUS[s].label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            ))}
            {column.length > FIRST && (
              <button
                type="button"
                aria-expanded={!!all[status]}
                onClick={() => setAll({ ...all, [status]: !all[status] })}
                className="press self-start rounded-full px-3 py-1.5 text-13 text-ink hover:bg-white/70"
              >
                {all[status] ? "Show fewer" : `Show ${column.length - FIRST} more`}
              </button>
            )}
            {!column.length && (
              <p className={cn("px-1 py-8 text-center text-13", over === status ? DROP[status].text : "text-ink-2")}>
                {over === status ? "Drop here" : "Nothing here"}
              </p>
            )}
          </section>
        );
      })}
    </div>
  );
}

// Redrawn only when its props change: the main page's list follows a tab switch a moment later (MainScreen).
export const TaskBoard = memo(TaskBoardView);
