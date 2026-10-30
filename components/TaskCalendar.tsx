"use client";

import Link from "next/link";
import { ChevronLeft, ChevronRight, Lock, Plus } from "lucide-react";
import { memo, useState, type DragEvent } from "react";
import { HOLIDAYS } from "@/lib/holidays";
import type { Status, Task } from "@/lib/types";
import { isOverdue, sortTasks } from "@/lib/tasks";
import { addDays, cn, daysBetween, DRAG_ID, firstName, today } from "@/lib/utils";
import { button, IconButton, Popover, PRIORITY, PriorityDot, STATUS, Steady, Tabs } from "./ui";

type Mode = "month" | "week";
type Dates = Pick<Task, "start_date" | "due_date">;
// One task's bar in one week row: `span` days from column `col`, in lane `lane`; `before` and
// `after` when the task carries on into the week before or after.
type Piece = { t: Task; col: number; span: number; lane: number; before: boolean; after: boolean };

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const monthName = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
const longDay = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const date = (day: string) => new Date(`${day}T00:00:00Z`);
const mondayOf = (day: string) => addDays(day, -((date(day).getUTCDay() + 6) % 7));
const HOLIDAY = new Map(HOLIDAYS.map((h) => [h.date, h.name]));

// Every day shown: whole weeks (Monday first) covering the month, or one week.
function daysFor(mode: Mode, anchor: string) {
  if (mode === "week") return Array.from({ length: 7 }, (_, i) => addDays(mondayOf(anchor), i));
  const first = `${anchor.slice(0, 8)}01`;
  const start = mondayOf(first);
  const nextMonth = date(first);
  nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
  const end = addDays(nextMonth.toISOString().slice(0, 10), -1);
  const days = [];
  for (let d = start; d <= end || days.length % 7; d = addDays(d, 1)) days.push(d);
  return days;
}

// A task shows from its start date through its due date; with only one of them, on that day.
const first = (t: Task) => t.start_date ?? t.due_date ?? "";
const last = (t: Task) => t.due_date ?? t.start_date ?? "";

// The bars of one week row: each task is one bar across the days it covers this week, in the first
// lane where those days are free. Open before done, then the one starting earlier, then the longer
// one, so long bars sit on top and nothing overlaps.
function layWeek(week: string[], tasks: Task[]): Piece[] {
  const pieces = tasks
    .filter((t) => first(t) <= week[6] && last(t) >= week[0])
    .map((t) => {
      const from = first(t) < week[0] ? week[0] : first(t);
      const to = last(t) > week[6] ? week[6] : last(t);
      return { t, col: daysBetween(week[0], from), span: daysBetween(from, to) + 1, lane: 0, before: from !== first(t), after: to !== last(t) };
    })
    .sort((a, b) => Number(a.t.status === "done") - Number(b.t.status === "done") || a.col - b.col || b.span - a.span);
  const taken: boolean[][] = [];
  for (const p of pieces) {
    while (taken[p.lane]?.slice(p.col, p.col + p.span).some(Boolean)) p.lane++;
    (taken[p.lane] ??= Array(7).fill(false)).fill(true, p.col, p.col + p.span);
  }
  return pieces;
}

// The day under the pointer, from how far across a week row it is.
function dayAt(row: Element, x: number, week: string[]) {
  const r = row.getBoundingClientRect();
  return week[Math.min(6, Math.max(0, Math.floor(((x - r.left) / r.width) * 7)))];
}

// Colours by status, late first: [fill and title, second line]. Every pair reads at 4.5:1 or more.
const TONE: Record<Status, [string, string]> = {
  todo: ["bg-tray text-ink", "text-ink-2"],
  in_progress: ["bg-blue-tint text-blue-strong", "text-blue-label"],
  in_review: ["bg-yellow-tint text-yellow-strong", "text-yellow-label"],
  done: ["bg-green-tint text-green-label", "text-green-label"],
};
const toneOf = (t: Task): [string, string] => (isOverdue(t) ? ["bg-pink-tint text-pink-strong", "text-pink-label"] : TONE[t.status]);

// A drag moves every date by the same number of days (the day you grabbed lands on the day you
// drop on), so a task with a start date keeps its length. A task with no dates gets the drop day
// as its due date; one from the tray moves by its due date.
function moveDates(t: Task, from: string | null, to: string): Dates {
  const grabbed = from ?? t.due_date ?? t.start_date;
  if (!grabbed) return { start_date: null, due_date: to };
  const n = daysBetween(grabbed, to);
  return { start_date: t.start_date && addDays(t.start_date, n), due_date: t.due_date && addDays(t.due_date, n) };
}

// With meId and onMove, the creator can drag their open tasks onto today or a later day (desktop
// only: phones get the card list). The database still decides who may change a task.
function TaskCalendarView({
  tasks,
  selectedId,
  onSelect,
  meId,
  onMove,
}: {
  tasks: Task[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  meId?: string;
  onMove?: (task: Task, dates: Dates) => void;
}) {
  const [mode, setMode] = useState<Mode>("month");
  const [anchor, setAnchor] = useState(today);
  const [drag, setDrag] = useState<{ id: string; from: string | null } | null>(null); // from: the day grabbed, null from the tray
  const [over, setOver] = useState<string | null>(null);
  const [more, setMore] = useState<string | null>(null); // the day whose "+N more" list is open
  const days = daysFor(mode, anchor);
  const weeks = Array.from({ length: days.length / 7 }, (_, w) => days.slice(w * 7, w * 7 + 7));
  const now = today();
  const month = anchor.slice(0, 7);
  const isWeek = mode === "week";
  const lanes = isWeek ? Infinity : 3; // a month row shows three lanes, then "+N more"
  const dated = sortTasks(tasks.filter((t) => first(t)));
  const late = sortTasks(tasks.filter(isOverdue));
  const undated = sortTasks(tasks.filter((t) => !first(t)));
  const canMove = (t: Task) => !!onMove && t.created_by.id === meId && t.status !== "done";

  function move(step: number) {
    if (mode === "week") return setAnchor(addDays(anchor, 7 * step));
    const d = date(`${month}-01`);
    d.setUTCMonth(d.getUTCMonth() + step);
    setAnchor(d.toISOString().slice(0, 10));
  }

  // Reset here as well as on dragend: the bar moves to another day, so its dragend may never come.
  function drop(e: DragEvent, day: string) {
    e.preventDefault();
    setDrag(null);
    setOver(null);
    setMore(null);
    const t = drag && tasks.find((x) => x.id === drag.id);
    if (!drag || !t || !canMove(t) || day < now) return;
    const next = moveDates(t, drag.from, day);
    if (next.start_date !== t.start_date || next.due_date !== t.due_date) onMove?.(t, next);
  }

  // The whole bar or chip drags; `grabbed` says which day it was picked up by (null from the tray).
  const dragProps = (t: Task, grabbed: (e: DragEvent<HTMLElement>) => string | null) => ({
    draggable: canMove(t),
    onDragStart: (e: DragEvent<HTMLElement>) => {
      e.dataTransfer.setData(DRAG_ID, t.id); // Firefox only drags with some data set
      e.dataTransfer.effectAllowed = "move";
      setDrag({ id: t.id, from: grabbed(e) });
    },
    onDragEnd: () => {
      setDrag(null);
      setOver(null);
    },
  });
  const ring = (t: Task) => t.id === selectedId && "ring-1 ring-ink-2";
  const startOnly = (t: Task) => !!t.start_date && !t.due_date;
  const title = (t: Task) => (
    <>
      {startOnly(t) && <span className="sr-only">Starts </span>}
      {t.title}
    </>
  );
  // A private task's lock goes before its title, where a long title can't cut it off.
  const lock = (t: Task) =>
    t.private && (
      <span className="flex shrink-0">
        <Lock aria-hidden className="size-3.5" strokeWidth={1.5} />
        <span className="sr-only">Private</span>
      </span>
    );

  // A task as a bar across its days in a week row; a chevron and a square end where it carries on
  // into the week before or after. Week view adds a second line: who has it and how urgent it is.
  function bar(p: Piece, week: string[]) {
    const { t } = p;
    const [fill, sub] = toneOf(t);
    const who = t.assignees.map((a) => firstName(a.full_name)).join(", ");
    return (
      <button
        key={t.id}
        type="button"
        onClick={() => onSelect(t.id)}
        title={t.title}
        aria-current={t.id === selectedId ? "true" : undefined}
        {...dragProps(t, (e) => dayAt(e.currentTarget.parentElement ?? e.currentTarget, e.clientX, week))}
        style={{ gridColumn: `${p.col + 1} / span ${p.span}`, gridRow: p.lane + 2 }}
        className={cn(
          "flex min-w-0 items-center gap-1 text-left",
          isWeek ? "py-1 text-13" : "h-6 text-12",
          fill,
          p.before ? "rounded-l-none pl-1" : "ml-1 rounded-l-field pl-2",
          p.after ? "rounded-r-none pr-1" : "mr-1 rounded-r-field pr-2",
          startOnly(t) && "border border-dashed border-line-strong",
          ring(t),
          drag?.id === t.id && "opacity-50",
        )}
      >
        {p.before && <ChevronLeft aria-hidden className="size-3.5 shrink-0" strokeWidth={2} />}
        {lock(t)}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className={cn("truncate", isWeek && "font-medium", t.status === "done" && "line-through")}>{title(t)}</span>
          {isWeek && <span className={cn("truncate text-12", sub)}>{[who, PRIORITY[t.priority].label].filter(Boolean).join(" · ")}</span>}
        </span>
        <span className="sr-only">, {isOverdue(t) ? "late" : STATUS[t.status].label}</span>
        {p.after && <ChevronRight aria-hidden className="size-3.5 shrink-0" strokeWidth={2} />}
      </button>
    );
  }

  // A task as a pill, in the tray and in a day's "+N more" list.
  function chip(t: Task, grabbed: string | null, then?: () => void) {
    return (
      <button
        key={t.id}
        type="button"
        onClick={() => {
          then?.();
          onSelect(t.id);
        }}
        title={t.title}
        aria-current={t.id === selectedId ? "true" : undefined}
        {...dragProps(t, () => grabbed)}
        className={cn(
          "flex h-6 min-w-0 max-w-64 items-center gap-1.5 rounded-full px-2 text-left text-12",
          toneOf(t)[0],
          startOnly(t) && "border border-dashed border-line-strong",
          ring(t),
          drag?.id === t.id && "opacity-50",
        )}
      >
        <PriorityDot priority={t.priority} small label={false} />
        {lock(t)}
        <span className={cn("truncate", t.status === "done" && "line-through")}>{title(t)}</span>
      </button>
    );
  }

  // A day's top: in week view the weekday over a big date; today blue, its date in a filled circle.
  // The holiday is a plain-text chip (so screen readers read it too): beside the date in a month,
  // beside the weekday in a week, where there's more room.
  function head(day: string, i: number) {
    const holiday = HOLIDAY.get(day);
    const isToday = day === now;
    const outside = !isWeek && day.slice(0, 7) !== month;
    const tag = holiday && (
      <span title={holiday} className="min-w-0 truncate rounded-full bg-white px-1.5 py-px text-12 text-ink-2 ring-1 ring-line">
        {holiday}
      </span>
    );
    const dateLine = (
      <div className="flex min-w-0 items-center gap-1.5">
        <span
          className={cn(
            "grid shrink-0 place-items-center rounded-full",
            isWeek ? "size-10 text-22" : "size-6 text-13",
            isToday ? "bg-blue text-white" : outside ? "text-ink-2" : "text-ink",
          )}
        >
          {Number(day.slice(8))}
        </span>
        {!isWeek && tag}
        {day >= now && (
          <Link
            href={`/tasks/new?due=${day}`}
            prefetch={false} // a month shows about 35 of these
            aria-label={`New task due ${longDay.format(date(day))}${holiday ? `, ${holiday}` : ""}`}
            className="ml-auto grid size-6 shrink-0 place-items-center rounded-full text-ink-2 opacity-0 hover:bg-tray hover:text-ink focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
          >
            <Plus className="size-4" strokeWidth={1.5} />
          </Link>
        )}
      </div>
    );
    if (!isWeek) return <div className="h-8 px-1.5 pt-1">{dateLine}</div>;
    return (
      <div className="flex h-18 flex-col gap-0.5 px-2 pt-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className={cn("shrink-0 text-13", isToday ? "text-blue-label" : "text-ink-2")}>{WEEKDAYS[i]}</span>
          {tag}
        </div>
        {dateLine}
      </div>
    );
  }

  const tray = [
    { label: "Late", list: late },
    { label: "No date", list: undated },
  ].filter((g) => g.list.length);
  return (
    <section aria-label="Calendar" className="flex flex-col gap-4 rounded-panel bg-white/90 p-4 shadow-solid sm:p-5">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="min-w-[150px] text-18 font-medium" aria-live="polite">
          {mode === "month" ? monthName.format(date(`${month}-01`)) : `Week of ${days[0].slice(8)} ${monthName.format(date(days[0]))}`}
        </h2>
        <div className="flex items-center gap-1.5">
          <IconButton label={mode === "month" ? "Previous month" : "Previous week"} size={36} onClick={() => move(-1)}>
            <ChevronLeft className="size-[18px]" strokeWidth={1.5} />
          </IconButton>
          <IconButton label={mode === "month" ? "Next month" : "Next week"} size={36} onClick={() => move(1)}>
            <ChevronRight className="size-[18px]" strokeWidth={1.5} />
          </IconButton>
          <button type="button" onClick={() => setAnchor(today())} className={cn(button.secondary, "h-9 px-4 text-14")}>
            Today
          </button>
        </div>
        <Tabs
          id="calendar-mode"
          value={mode}
          onChange={setMode}
          tabs={[
            { value: "month", label: "Month" },
            { value: "week", label: "Week" },
          ]}
          className="ml-auto w-[180px]"
        />
      </div>

      {/* Another month or week never makes the page jump (Steady). */}
      <Steady on={`${mode} ${anchor}`} className="flex flex-col gap-4">
        {/* No overflow-hidden here, so a "+N more" list can spill out; the corner cells round themselves. */}
        <div
          className="rounded-field border border-line"
          onDragLeave={(e) => {
            // Safari never says where the pointer went, so check it really left the calendar.
            const r = e.currentTarget.getBoundingClientRect();
            if (e.clientX < r.left || e.clientX >= r.right || e.clientY < r.top || e.clientY >= r.bottom) setOver(null);
          }}
        >
          {!isWeek && (
            <div className="grid grid-cols-7 rounded-t-field border-b border-line bg-field">
              {WEEKDAYS.map((w) => (
                <div key={w} className="px-2 py-2 text-13 text-ink-2">
                  {w}
                </div>
              ))}
            </div>
          )}
          {weeks.map((week, w) => {
            const pieces = layWeek(week, dated);
            const shown = pieces.filter((p) => p.lane < lanes);
            const on = (p: Piece, i: number) => p.col <= i && i < p.col + p.span;
            const hidden = week.map((_, i) => pieces.filter((p) => p.lane >= lanes && on(p, i)).length);
            const rows = Math.max(0, ...shown.map((p) => p.lane + 1));
            const tracks = rows + (hidden.some(Boolean) ? 1 : 0);
            const lastRow = w === weeks.length - 1;
            return (
              // One week: day cells fill every row behind the bars; row 1 is the dates, then a row per
              // lane (and one for "+N more"), then the space left. Only today and later take a drop.
              <div
                key={week[0]}
                onDragOver={(e) => {
                  if (!drag) return;
                  const day = dayAt(e.currentTarget, e.clientX, week);
                  if (day < now) return setOver(null);
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  setOver(day);
                }}
                onDrop={(e) => drop(e, dayAt(e.currentTarget, e.clientX, week))}
                style={{ gridTemplateRows: `${isWeek ? "4.5rem" : "2rem"} ${tracks ? `repeat(${tracks}, auto) ` : ""}minmax(0.375rem, 1fr)` }}
                className={cn(
                  "grid grid-cols-7",
                  isWeek ? "min-h-[360px] gap-y-1" : "min-h-[112px] gap-y-0.5",
                  !lastRow && "border-b border-line",
                )}
              >
                {week.map((day, i) => (
                  <div
                    key={day}
                    style={{ gridColumn: i + 1, gridRow: "1 / -1" }}
                    className={cn(
                      "group min-w-0 border-line",
                      i < 6 && "border-r",
                      over === day ? "bg-blue-tint/60 outline-2 -outline-offset-2 outline-blue" : HOLIDAY.has(day) && "bg-field",
                      lastRow && i === 0 && "rounded-bl-field",
                      lastRow && i === 6 && "rounded-br-field",
                      isWeek && i === 0 && "rounded-tl-field",
                      isWeek && i === 6 && "rounded-tr-field",
                    )}
                  >
                    {head(day, i)}
                  </div>
                ))}
                {shown.map((p) => bar(p, week))}
                {week.map(
                  (day, i) =>
                    hidden[i] > 0 && (
                      <div key={day} className="relative min-w-0 px-1" style={{ gridColumn: i + 1, gridRow: rows + 2 }}>
                        <button
                          type="button"
                          aria-expanded={more === day}
                          onClick={() => setMore(more === day ? null : day)}
                          className="rounded-full px-1.5 text-12 text-blue-label hover:bg-blue-tint"
                        >
                          +{hidden[i]} more<span className="sr-only"> on {longDay.format(date(day))}</span>
                        </button>
                        <Popover open={more === day} onClose={() => setMore(null)} align={i < 4 ? "left" : "right"} className="w-64">
                          <p className="px-2 pb-2 pt-1 text-13 text-ink-2">{longDay.format(date(day))}</p>
                          <div className="flex flex-col gap-1">
                            {pieces
                              .filter((p) => on(p, i))
                              .sort((a, b) => a.lane - b.lane)
                              .map((p) => chip(p.t, day, () => setMore(null)))}
                          </div>
                        </Popover>
                      </div>
                    ),
                )}
              </div>
            );
          })}
        </div>

        {/* Late tasks and tasks with no date, ready to drag onto a day. */}
        {tray.map((g) => (
          <div key={g.label} role="group" aria-label={`${g.label}, ${g.list.length}`} className="flex flex-wrap items-center gap-1.5">
            <span aria-hidden className="mr-1.5 text-13 text-ink-2">
              {g.label} · {g.list.length}
            </span>
            {g.list.map((t) => chip(t, null))}
          </div>
        ))}
      </Steady>
    </section>
  );
}

// Redrawn only when its props change: the main page's list follows a tab switch a moment later (MainScreen).
export const TaskCalendar = memo(TaskCalendarView);
