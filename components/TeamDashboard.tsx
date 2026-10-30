"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { askUpdate } from "@/app/(app)/actions";
import { reachable } from "@/lib/connection";
import { askedLine, canAsk, canExtend, column, COLUMNS, lateBy, latestUpdate, reminderNote, waitingLine } from "@/lib/dashboard";
import type { Dashboard, DashTask, Me } from "@/lib/types";
import { clock, cn, dueLabel, firstName, formatDay, longDay, matches, stamp } from "@/lib/utils";
import { ExtendDialog } from "./ExtendDialog";
import { CountUp } from "./SummaryTiles";
import { useScrollFade } from "./TaskBoard";
import { hours } from "./TaskMeta";
import { Avatars, Badge, button, IconButton, PriorityDot, STATUS, TONE, type Tone } from "./ui";

const OFFLINE = "Couldn’t reach the server. Check your connection and try again.";
const SHOWN = 5; // cards in a column before "Show N more"

// Live but calm: the page's data again every minute while the tab is in view, when it comes back into
// view, and a second after the bell hears of something new (once for a burst, as on the main page).
// What loaded last stays on screen when a refresh brings no dashboard back or can't go out (offline).
// dash and at: as the page loaded them, at being the server's time then. live false: no refreshing (the
// KPI page's Ranking, where each refresh would read everyone's KPI numbers again).
// ponytail: polls every 60 s; realtime on the task history only if a minute is too slow. A refresh
// that fails on the network while the device says it's online is Next's: a full page load.
export function useLive(dash: Dashboard | null, at: string, live = true) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [offline, setOffline] = useState(false);
  const [good, setGood] = useState(dash && { dash, at });
  const [loaded, setLoaded] = useState(at); // a refresh brings a newer page
  if (at !== loaded) {
    setLoaded(at);
    if (dash) setGood({ dash, at });
  }
  const refresh = useCallback(() => {
    // Only if the server really answers: offline, a refresh would load the browser's error page.
    void reachable().then((ok) => {
      setOffline(!ok);
      if (ok) start(() => router.refresh());
    });
  }, [router]);
  const burst = useRef<ReturnType<typeof setTimeout>>(undefined);
  const onLive = useCallback(() => {
    clearTimeout(burst.current);
    burst.current = setTimeout(refresh, 1000);
  }, [refresh]);
  useEffect(() => {
    if (!live) return;
    const inView = () => document.visibilityState === "visible" && refresh();
    const poll = setInterval(inView, 60_000);
    document.addEventListener("visibilitychange", inView);
    return () => {
      clearInterval(poll);
      clearTimeout(burst.current);
      document.removeEventListener("visibilitychange", inView);
    };
  }, [refresh, live]);
  return { dash: good?.dash ?? null, at: good?.at ?? null, failed: offline || !dash, pending, refresh, onLive };
}
export type Live = ReturnType<typeof useLive>;

// The top bar's search on Deadlines: a task's title (often the client's name), or who's on it or gave it.
export const deadlineMatches = (t: DashTask, q: string) => matches(q, t.title, t.created_by.full_name, ...t.assignees.map((a) => a.full_name));

// The Deadlines page (/deadlines): when it was read, four headline numbers, and the deadline runway
// (the page's one bold element). Colour means time, as everywhere: pink late, yellow waiting for review, green
// finished, blue being worked on.
export function TeamDashboard({ me, live, q = "" }: { me: Me; live: Live; q?: string }) {
  const { dash, at } = live;
  const runway = dash ? dash.runway.filter((t) => deadlineMatches(t, q)) : [];
  const [extending, setExtending] = useState<DashTask | null>(null);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(""), 6000);
    return () => clearTimeout(t);
  }, [notice]);

  return (
    <>
      <div className="-mt-2 flex flex-wrap items-center gap-x-1 text-13 text-ink">
        {live.pending ? <span>Updating…</span> : at && !live.failed && <span>Updated {clock(at)}</span>}
        {/* Said aloud only when it changes: a failed refresh, once, not each minute. */}
        <span role="status" className="text-pink-label">
          {live.failed && at ? `Couldn’t update. Showing ${clock(at)}.` : ""}
        </span>
        <IconButton label="Refresh now" ghost size={32} onClick={live.refresh} disabled={live.pending}>
          <RefreshCw className="size-4" strokeWidth={1.5} aria-hidden />
        </IconButton>
      </div>

      {dash ? (
        <>
          <Tiles counts={dash.counts} />
          <section aria-labelledby="deadlines" className="flex flex-col gap-4">
            <div>
              <h2 id="deadlines" className="text-18 font-medium">Next 7 days</h2>
              {/* Ink, not ink-2: this sits on the grey canvas. */}
              <p className="text-15 text-ink">Open work due in the next 7 days, and anything overdue.</p>
            </div>
            {runway.length ? (
              <Runway dash={dash} tasks={runway} narrowed={!!q.trim()} at={at!} me={me} onExtend={setExtending} onChanged={live.refresh} />
            ) : (
              <p className="rounded-card bg-white/90 p-8 text-center text-15 text-ink shadow-solid">
                {q.trim() ? `No deadlines match “${q.trim()}”.` : "Nothing is overdue, and nothing is due in the next 7 days."}
              </p>
            )}
            <NotShown counts={dash.counts} />
          </section>
        </>
      ) : (
        <div className="rounded-card bg-white/90 p-8 text-center shadow-solid">
          <p className="text-15 text-ink">Couldn’t load the deadlines.</p>
          <button type="button" onClick={live.refresh} disabled={live.pending} className={cn(button.secondary, "mt-4")}>
            {live.pending ? "Trying…" : "Try again"}
          </button>
        </div>
      )}

      {extending && (
        <ExtendDialog
          task={extending}
          onCancel={() => setExtending(null)}
          onDone={(due) => {
            setNotice(`“${extending.title}” is now due ${longDay(due)}.`);
            setExtending(null);
            live.refresh();
          }}
        />
      )}

      {/* At the foot of the screen, as the main page's notes: the card may have been far down a long runway. */}
      <div role="status" className="pointer-events-none fixed inset-x-0 bottom-[max(1rem,env(safe-area-inset-bottom))] z-[60] flex justify-start px-3 sm:px-4 lg:px-6">
        {notice && <p className="max-w-[480px] rounded-full bg-ink px-5 py-3 text-14 text-white shadow-lift">{notice}</p>}
      </div>
    </>
  );
}

const TILES = [
  { key: "overdue", label: "Overdue", tile: "bg-pink-tint text-pink-label", number: "text-pink-strong" },
  { key: "in_review", label: "Waiting for review", tile: "bg-yellow-tint text-yellow-label", number: "text-yellow-strong" },
  { key: "finished_7d", label: "Finished, last 7 days", tile: "bg-green-tint text-green-label", number: "text-green-strong" },
] as const;
// The main page's tile look, as plain facts (not filters: the runway sorts by time already). At least
// h-24, so a label may wrap on a phone.
const tile = "flex min-h-24 flex-col justify-between gap-2 rounded-tile p-4 shadow-solid sm:px-5";
const number = "text-32 font-medium tabular-nums";

function Tiles({ counts }: { counts: Dashboard["counts"] }) {
  const timers = counts.running_now === 0 ? "No timers on" : `${counts.running_now} ${counts.running_now === 1 ? "timer" : "timers"} on`;
  return (
    <dl className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
      {TILES.map((t) => (
        <div key={t.key} className={cn(tile, t.tile)}>
          <dt className="text-15">{t.label}</dt>
          <dd>
            <CountUp value={counts[t.key]} className={cn(number, t.number)} />
          </dd>
        </div>
      ))}
      <div className={cn(tile, "bg-blue-tint text-blue-label")}>
        <dt className="text-15">Logged today</dt>
        <dd className="flex flex-wrap items-baseline justify-between gap-x-3">
          <span className={cn(number, "text-blue-strong")}>{hours(counts.minutes_today)}</span>
          <span className="text-13">{timers}</span>
        </dd>
      </div>
    </dl>
  );
}

function NotShown({ counts }: { counts: Dashboard["counts"] }) {
  const parts = [
    counts.open_no_due > 0 && `${counts.open_no_due} with no due date`,
    counts.due_later > 0 && `${counts.due_later} due later`,
  ].filter(Boolean);
  return parts.length > 0 && <p className="text-13 text-ink">Not shown: {parts.join(" · ")}.</p>;
}

const TONES: Tone[] = ["pink", "green", "neutral", "neutral", "neutral"]; // as the main page: late pink, due today green

// Columns side by side from 768px, as the board's: they scroll sideways when they don't fit, the
// padding (taken back by the negative margins) leaving room for their shadows. Phones stack them
// as day groups, skipping empty ones.
// tasks: the runway, or what the top bar's search narrowed it to (narrowed: then each column counts those).
function Runway({
  dash,
  tasks,
  narrowed,
  at,
  me,
  onExtend,
  onChanged,
}: {
  dash: Dashboard;
  tasks: DashTask[];
  narrowed: boolean;
  at: string;
  me: Me;
  onExtend: (t: DashTask) => void;
  onChanged: () => void;
}) {
  const days = COLUMNS.map(() => [] as DashTask[]);
  for (const t of tasks) days[column(t, dash.today)].push(t); // already in order: by date, priority, title
  const [setRow, fade] = useScrollFade<HTMLDivElement>(); // the edge fades while more columns are off to the right
  return (
    <div
      ref={setRow}
      role="region"
      aria-label="Deadlines by day"
      tabIndex={0}
      className={cn("-mx-3 -mb-8 flex flex-col gap-4 px-3 pb-10 sm:-mx-4 sm:px-4 md:flex-row md:overflow-x-auto", fade)}
    >
      {COLUMNS.map((label, i) => (
        <Column
          key={label}
          label={label}
          n={i}
          total={narrowed ? days[i].length : (dash.counts.columns?.[i] ?? days[i].length)}
          tasks={days[i]}
          reminder={i === 3 ? reminderNote(dash.today, at) : undefined}
          card={(t) => <Card key={t.id} t={t} me={me} today={dash.today} at={at} onExtend={() => onExtend(t)} onChanged={onChanged} />}
        />
      ))}
    </div>
  );
}

// total: all the column's tasks; the dashboard brings at most 40 of them, so a pile in one column
// (a flood of overdue work) can't crowd out the others. reminder: in 2 days, the morning's reminder to
// the people on it and its giver. The main page's deadlines use it too (HomeDeadlines), with their own cards.
export function Column<T>({ label, n, total, tasks, reminder, card }: { label: string; n: number; total: number; tasks: T[]; reminder?: string; card: (t: T) => ReactNode }) {
  const [all, setAll] = useState(false);
  return (
    <section
      aria-labelledby={`runway-${n}`}
      className={cn(
        "glass flex flex-col gap-3 rounded-tile p-3 md:min-w-[232px] md:flex-1", // 5 columns fit from 1280px
        reminder && "outline-2 -outline-offset-2 outline-dashed outline-line-strong",
        !tasks.length && "max-md:hidden",
      )}
    >
      <h3 id={`runway-${n}`} className="flex items-center justify-between px-1 pt-0.5">
        <span className={cn("inline-flex h-7 items-center rounded-full px-3 text-13", TONE[TONES[n]])}>{label}</span>
        <span className="text-13 text-ink-2">{total}</span>
      </h3>
      {reminder && <p className="-mt-1.5 px-1 text-12 text-ink-2">{reminder}</p>}
      {tasks.length ? (
        <ul className="flex flex-col gap-3">{(all ? tasks : tasks.slice(0, SHOWN)).map((t) => card(t))}</ul>
      ) : (
        <p className="px-1 py-8 text-center text-13 text-ink-2">{n === 0 ? "Nothing overdue" : "Nothing"}</p>
      )}
      {tasks.length > SHOWN && (
        <button
          type="button"
          aria-expanded={all}
          onClick={() => setAll(!all)}
          className="press self-start rounded-full px-3 py-1.5 text-13 text-ink hover:bg-white/70"
        >
          {all ? "Show fewer" : `Show ${tasks.length - SHOWN} more`}
        </button>
      )}
      {total > tasks.length && <p className="px-1 text-12 text-ink-2">{total - tasks.length} more not shown here</p>}
    </section>
  );
}

// The title opens the task (stretched over the card, as on the person cards), and closing it comes
// back here; the buttons sit above it. mine: when you asked for an update from this card.
function Card({ t, me, today, at, onExtend, onChanged }: { t: DashTask; me: Me; today: string; at: string; onExtend: () => void; onChanged: () => void }) {
  const [ask, setAsk] = useState<{ busy?: boolean; mine?: string; error?: string; at?: string }>({});
  const late = t.due_date < today;
  const wait = waitingLine(t, today, me.id);
  const latest = latestUpdate(t, today);
  const extend = canExtend(t, today);
  const asking = canAsk(t, me.id);
  const asked = asking && askedLine(t, at, ask.mine);

  async function nudge() {
    setAsk({ busy: true });
    const res = await askUpdate(t.id).catch(() => null);
    setAsk(res?.ok ? { mine: new Date().toISOString() } : { error: res?.error ?? OFFLINE, at });
    // A refusal refreshes too (someone asked meanwhile, one an hour, or the task moved on), and the
    // refreshed card then says so, so the refusal shows only until then: an hour on, it is no longer true.
    if (res) onChanged();
  }

  return (
    <li className="lift relative flex flex-col gap-2.5 rounded-card bg-white/90 p-4 shadow-solid has-[a:focus-visible]:outline-1 has-[a:focus-visible]:outline-offset-2 has-[a:focus-visible]:outline-ink-2">
      <p className="flex items-start gap-2.5">
        <span className="mt-[5px] flex">
          <PriorityDot priority={t.priority} />
        </span>
        <Link
          href={`/?task=${t.id}&back=%2Fdeadlines`}
          className="line-clamp-2 min-w-0 flex-1 text-15 font-medium text-ink outline-none after:absolute after:inset-0 after:rounded-card"
        >
          {t.title}
        </Link>
      </p>
      <p className="flex min-w-0 items-center gap-2 text-13 text-ink-2">
        <Avatars people={t.assignees} status={t.status} size={24} />
        <span aria-hidden className="truncate">{t.assignees.map((a) => firstName(a.full_name)).join(", ")}</span>
      </p>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-13">
        <Badge tone={STATUS[t.status].tone} className="h-6 px-2.5 text-12">
          {STATUS[t.status].label}
        </Badge>
        {/* Handed in and waiting for review: the wait is the reviewer's (D3), so it says that, not "late". */}
        {wait ? (
          <span className="text-yellow-label">{wait}</span>
        ) : (
          <span className={late ? "text-pink-label" : "text-ink-2"}>{late ? lateBy(t, today) : dueLabel(t.due_date)}</span>
        )}
        {t.first_due !== t.due_date && <span className="text-ink-2">· first due {formatDay(t.first_due)}</span>}
      </p>
      <p className="line-clamp-2 text-13 text-ink-2">
        {latest.who && <span className="text-ink">{latest.who} </span>}
        {latest.what}
        {latest.at && ` · ${stamp(latest.at)}`}
      </p>
      {(extend || asking) && (
        <div className="relative z-10 flex flex-wrap items-center gap-2">
          {extend && (
            <button type="button" onClick={onExtend} className={cn(button.secondary, "h-8 px-3 text-13")}>
              Extend
            </button>
          )}
          {asking &&
            (asked ? (
              <span className="text-13 text-ink-2">{asked}</span>
            ) : (
              <button
                type="button"
                onClick={() => void nudge()}
                disabled={ask.busy}
                className={cn(button.secondary, "h-8 px-3 text-13 disabled:opacity-40")}
              >
                Ask for an update
              </button>
            ))}
        </div>
      )}
      {ask.error && ask.at === at && !asked && (
        <p role="alert" className="relative z-10 text-12 text-pink-label">
          {ask.error}
        </p>
      )}
    </li>
  );
}
