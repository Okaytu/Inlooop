"use client";

import { ChevronDown } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { memo } from "react";
import { column, COLUMNS, lateBy } from "@/lib/dashboard";
import { isOpen } from "@/lib/tasks";
import { PRIORITIES, type Task } from "@/lib/types";
import { cn, daysBetween, dueLabel, firstName, today } from "@/lib/utils";
import { useScrollFade } from "./TaskBoard";
import { Column } from "./TeamDashboard";
import { Avatars, Badge, button, PriorityDot, STATUS, TONE, type Tone } from "./ui";

type Due = Task & { due_date: string };

const TONES: Tone[] = ["pink", "green", "neutral", "neutral", "neutral"]; // as the Deadlines page: late pink, today green

// Deadlines on the main page (Profile › Accessibility, the owner, 29 Oct 2026): the open tasks of the tab
// you're on that are overdue or due within the week, by day, laid out as the Deadlines page lays out the
// team's. A bar of day chips with their counts folds them away (the owner's pick of three looks); open
// comes from its cookie, so the first paint has it right. A card opens its task here. page: managers and
// Top Management also get the Deadlines page.
function HomeDeadlinesView({
  tasks,
  page,
  onOpen,
  open,
  onToggle,
}: {
  tasks: Task[];
  page: boolean;
  onOpen: (id: string) => void;
  open: boolean;
  onToggle: () => void;
}) {
  const day = today();
  const soon = tasks
    .filter((t): t is Due => isOpen(t) && !!t.due_date && daysBetween(day, t.due_date) <= 6)
    .sort(
      (a, b) =>
        a.due_date.localeCompare(b.due_date) ||
        PRIORITIES.indexOf(b.priority) - PRIORITIES.indexOf(a.priority) ||
        a.title.localeCompare(b.title),
    );
  const days = COLUMNS.map(() => [] as Due[]);
  for (const t of soon) days[column(t, day)].push(t);
  const [setRow, fade] = useScrollFade<HTMLDivElement>(); // the edge fades while more columns are off to the right

  const chevron = <ChevronDown className={cn("size-5 shrink-0 text-ink-2 transition-transform duration-200", open && "rotate-180")} strokeWidth={1.5} aria-hidden />;
  const openPage = (className: string) =>
    page && (
      <Link href="/deadlines" className={cn(button.secondary, "h-9 shrink-0 px-4 text-14", className)}>
        Open Deadlines
      </Link>
    );

  return (
    <section aria-labelledby="home-deadlines" className="flex flex-col gap-3">
      <div className="glass flex items-center gap-3 rounded-full p-1.5 pl-5">
        {/* A heading holding the button that folds what it heads, as accordions do. */}
        <h2 className="flex min-w-0 flex-1">
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={open}
            aria-controls="home-deadlines-days"
            className="press flex min-w-0 flex-1 items-center gap-3 text-left"
          >
            <span id="home-deadlines" className="shrink-0 text-15 font-medium">
              Deadlines
            </span>
            {/* Phones: the days with something due, scrolling sideways if they still don't fit. */}
            <span className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto [scrollbar-width:none]">
              {COLUMNS.map((label, i) => (
                <span
                  key={label}
                  className={cn("inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full px-3 text-13", TONE[TONES[i]], !days[i].length && "max-sm:hidden")}
                >
                  {label}
                  <span className="font-medium tabular-nums">{days[i].length}</span>
                </span>
              ))}
            </span>
            {chevron}
          </button>
        </h2>
        {openPage("max-sm:hidden")}
      </div>

      <AnimatePresence initial={false}>
        {open && (
          // Opens at its full height at once and fades in: growing its height would lay the page out again
          // on every frame, and with a long list below, that stuttered.
          <motion.div
            id="home-deadlines-days"
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2, ease: "easeOut" }}
          >
            {soon.length ? (
              <div
                ref={setRow}
                role="region"
                aria-label="Deadlines by day"
                tabIndex={0}
                className={cn("-mx-3 flex flex-col gap-4 px-3 pb-2 sm:-mx-4 sm:px-4 md:flex-row md:overflow-x-auto", fade)}
              >
                {COLUMNS.map((label, i) => (
                  <Column
                    key={label}
                    label={label}
                    n={i}
                    total={days[i].length}
                    tasks={days[i]}
                    card={(t) => <Card key={t.id} t={t} day={day} onOpen={onOpen} />}
                  />
                ))}
              </div>
            ) : (
              <p className="glass rounded-tile px-4 py-6 text-center text-14 text-ink-2">Nothing due this week.</p>
            )}
            {openPage("mt-3 sm:hidden")}
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}

// The title opens the task (stretched over the card, as on the Deadlines page).
function Card({ t, day, onOpen }: { t: Due; day: string; onOpen: (id: string) => void }) {
  const late = t.due_date < day;
  return (
    <li className="lift relative flex flex-col gap-2.5 rounded-card bg-white/90 p-4 shadow-solid has-[button:focus-visible]:outline-1 has-[button:focus-visible]:outline-offset-2 has-[button:focus-visible]:outline-ink-2">
      <p className="flex items-start gap-2.5">
        <span className="mt-[5px] flex">
          <PriorityDot priority={t.priority} />
        </span>
        <button
          type="button"
          onClick={() => onOpen(t.id)}
          className="line-clamp-2 min-w-0 flex-1 text-left text-15 font-medium text-ink outline-none after:absolute after:inset-0 after:rounded-card"
        >
          {t.title}
        </button>
      </p>
      <p className="flex min-w-0 items-center gap-2 text-13 text-ink-2">
        <Avatars people={t.assignees} status={t.status} size={24} />
        <span aria-hidden className="truncate">
          {t.assignees.map((a) => firstName(a.full_name)).join(", ")}
        </span>
      </p>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-13">
        <Badge tone={STATUS[t.status].tone} className="h-6 px-2.5 text-12">
          {STATUS[t.status].label}
        </Badge>
        <span className={late ? "text-pink-label" : "text-ink-2"}>{late ? lateBy(t, day) : dueLabel(t.due_date)}</span>
      </p>
    </li>
  );
}

// Redrawn only when its props change (the main page hands it steady handlers).
export const HomeDeadlines = memo(HomeDeadlinesView);
