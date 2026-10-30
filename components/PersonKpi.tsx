"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronDown, CircleAlert, Flag, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import { REVIEW_TARGET_DAYS } from "@/lib/config";
import { computeKpis, days, few, pct, periodProblem, plural, span, when, WEIGHT, type Kpis, type Mode, type Outcome, type Period, type PeriodKey } from "@/lib/kpi";
import type { Bell, KpiData, Me, Person, Priority } from "@/lib/types";
import { cn, dayOf, firstName, formatDay, formatDayYear, hours, matches, today, untilLabel } from "@/lib/utils";
import { TopBar } from "./TopBar";
import { Avatar, BackCrumb, Badge, button, DateField, ErrorText, field, labelText, Narrowed, PRIORITY, ROLE, Segmented, Steady, Tabs } from "./ui";

// One person's KPI (appraisal) page, top to bottom as the plan lists it: who they are, the period,
// four headline facts, the deadlines panel with the punctuality strip (the page's one bold element),
// plain highlights, speed / quality / talking, who sent their work back and why, the last 12 weeks,
// their workload now, every task with its history, how they review and give work, and how it is all
// worked out. Every number comes with a sentence; every colour also has words. No score here: the
// Ranking (KPI › Ranking, Top Management) makes one from these numbers, and shows how.
// The numbers come from lib/kpi.ts.

const PANEL = "flex min-w-0 flex-col gap-4 rounded-panel bg-white/90 p-5 shadow-solid sm:p-6";
const H2 = "text-18 font-medium text-ink";
const NOTE = "text-13 text-ink-2";
// "Critical 8, High 4, Medium 2, Low 1", from the one set of labels and the one set of weights.
const WEIGHTS = (Object.keys(PRIORITY) as Priority[]).map((p) => `${PRIORITY[p].label} ${WEIGHT[p]}`).join(", ");
const FILL: Record<Outcome, string> = { early: "fill-green", on: "fill-yellow", late: "fill-pink", none: "fill-tray" };
const BG: Record<Outcome, string> = { early: "bg-green", on: "bg-yellow", late: "bg-pink", none: "bg-line-strong" };

type Who = (id?: string | null) => Person;
type TaskHref = (id: string) => string;

export function PersonKpi({ me, bell, data, period }: { me: Me; bell: Bell | null; data: KpiData; period: Period }) {
  const k = useMemo(() => computeKpis(data), [data]);
  const who = useMemo<Who>(() => {
    const all = new Map<string, Person>([...data.people, data.person].map((p) => [p.id, p]));
    return (id) => (id && all.get(id)) || { id: id ?? "-", full_name: "Someone" };
  }, [data]);
  // A task opened from here comes back to this page, with this period, when its panel closes.
  const back = encodeURIComponent(`/kpi/${data.person.id}?${period.key === "custom" ? `from=${period.from}&to=${period.to}` : `p=${period.key}`}`);
  const taskHref: TaskHref = (id) => `/?task=${id}&back=${back}`;
  const [q, setQ] = useState(""); // the top bar's search narrows the tasks table
  const narrow = {
    noun: ["task", "tasks"] as [string, string],
    placeholder: `Search ${firstName(data.person.full_name)}’s tasks`,
    value: q,
    onChange: setQ,
    found: k.rows.filter((r) => taskMatches(r, q)).length,
  };
  return (
    <>
      <TopBar me={me} bell={bell} narrow={narrow} />
      <main className="mx-auto flex w-full max-w-[1440px] flex-col gap-6 px-3 pb-14 pt-6 sm:px-4 lg:px-6">
        <Header data={data} />
        {/* Keyed by the period on screen: Back and Forward bring a new one, and the choice follows it. */}
        <PeriodPicker key={`${period.key} ${period.from} ${period.to}`} href={`/kpi/${data.person.id}?`} period={period} />
        <Tiles k={k} />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <Deadlines k={k} taskHref={taskHref} className="lg:col-span-8" />
          <Highlights k={k} className="lg:col-span-4 lg:self-start" />
          <Speed k={k} className="lg:col-span-4" />
          <Quality k={k} className="lg:col-span-4" />
          <Talking k={k} className="lg:col-span-4" />
          <SentBack k={k} who={who} taskHref={taskHref} className="lg:col-span-12" />
          <Weeks k={k} className="lg:col-span-8" />
          <Workload k={k} className="lg:col-span-4" />
          <TaskList k={k} who={who} taskHref={taskHref} q={q} onClear={() => setQ("")} className="lg:col-span-12" />
          {k.giving && <Giving g={k.giving} taskHref={taskHref} className="lg:col-span-12" />}
          <HowWorkedOut className="lg:col-span-12" />
        </div>
      </main>
    </>
  );
}

// A 42501 from person_kpis: not below you, or no such person.
export function NotOnTeam({ me, bell }: { me: Me; bell: Bell | null }) {
  return (
    <>
      <TopBar me={me} bell={bell} />
      <main className="mx-auto flex w-full max-w-[1440px] flex-col gap-6 px-3 pb-14 pt-6 sm:px-4 lg:px-6">
        <BackCrumb end href="/kpi" label="KPI" className="self-end" />
        <div className="rounded-card bg-white/90 p-8 text-center shadow-solid">
          <p className="text-15 text-ink">This person isn’t on your team, or has left.</p>
        </div>
      </main>
    </>
  );
}

const year = (day: string) => day.slice(0, 4);
// "20 – 26 Oct 2026", or with the year on both ends when it straddles one. formatDay already names a
// year that isn't this one, so only the far end gets formatDayYear here.
const range = (from: string, to: string) =>
  year(from) === year(to) ? `${formatDay(from)} – ${formatDayYear(to)}` : `${formatDayYear(from)} – ${formatDayYear(to)}`;
const longDate = (iso: string) => formatDayYear(dayOf(iso));
const spanOr = (msLong: number | null) => (msLong === null ? "—" : span(msLong));
const daysNum = (n: number) => `${n} ${n === 1 ? "day" : "days"}`; // 2.5 days

// Who they are ---------------------------------------------------------------------------------------

function Header({ data }: { data: KpiData }) {
  const p = data.person;
  const away = p.away_until && p.away_until >= data.period.today;
  const place = [p.layer ?? ROLE[p.role], ...p.departments.map((d) => (d.is_lead ? `${d.name} (lead)` : d.name))].join(" · ");
  return (
    <div className="flex items-start gap-5">
      <div className="flex min-w-0 flex-1 items-start gap-4">
        <Avatar person={p} size={56} className="text-15" />
        {/* Ink, not ink-2: this sits on the grey canvas, where ink-2 falls under 4.5:1. */}
        <div className="min-w-0">
          <h1 className="break-words text-24 font-medium text-ink">{p.full_name}</h1>
          <p className="text-15 text-ink">{place}</p>
          <p className="text-15 text-ink">
            {p.manager ? `Reports to ${p.manager.full_name} · ` : ""}
            {p.joined_at ? `In Inlooop since ${longDate(p.joined_at)}` : `Invited ${longDate(p.created_at)} · hasn’t joined yet`}
          </p>
          <p className="mt-2 flex flex-wrap items-center gap-2">
            {away && (
              <Badge tone="neutral" className="h-6 px-2.5 text-12">
                On leave until {untilLabel(p.away_until!)}
              </Badge>
            )}
            {p.deactivated_at && (
              <Badge tone="neutral" className="h-6 px-2.5 text-12">
                Left on {longDate(p.deactivated_at)}
              </Badge>
            )}
            <Link href={`/?tab=team&person=${p.id}`} className="text-15 text-ink underline underline-offset-2">
              See their tasks
            </Link>
          </p>
        </div>
      </div>
      <BackCrumb end href="/kpi" label="KPI" />
    </div>
  );
}

// The period: a choice of three, or two dates of your own. Choosing loads the page again, at href
// followed by the period ("/kpi/{id}?", or the Ranking's "/kpi?view=rank&").
export function PeriodPicker({ href, period }: { href: string; period: Period }) {
  const router = useRouter();
  const [loading, start] = useTransition();
  const [key, setKey] = useState<PeriodKey>(period.key);
  const [from, setFrom] = useState(period.from);
  const [to, setTo] = useState(period.to);
  const [error, setError] = useState("");
  const go = (query: string) => start(() => router.push(`${href}${query}`, { scroll: false }));
  return (
    <section aria-label="Period" className="flex flex-col gap-3 rounded-panel bg-white/90 p-4 shadow-solid sm:p-5">
      <div className="max-w-[560px]">
        <Segmented<PeriodKey>
          legend="Period"
          name="period"
          value={key}
          options={[
            { value: "30", label: "30 days" },
            { value: "90", label: "90 days" },
            { value: "365", label: "12 months" },
            { value: "custom", label: "Custom" },
          ]}
          onChange={(v) => {
            setKey(v);
            setError("");
            if (v !== "custom") return go(`p=${v}`);
            setFrom(period.from); // start from the dates on screen
            setTo(period.to);
          }}
        />
      </div>
      {key === "custom" && (
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            // What the boxes say: a day that doesn't exist (31/02) never reaches from or to.
            const typed = new FormData(e.currentTarget);
            const wrong = [typed.get("from"), typed.get("to")].map((v) => String(v ?? "")).find((t, i) => t && t !== [from, to][i].split("-").reverse().join("/"));
            const problem = periodProblem(from, to, today());
            if (wrong) return setError(`${wrong} isn’t a date. Enter it as dd/mm/yyyy.`);
            if (!from || !to) return setError("Enter both dates, as dd/mm/yyyy.");
            if (problem) return setError(`Can’t show that period: ${problem}.`);
            setError("");
            go(`from=${from}&to=${to}`);
          }}
          // As wide as the period bar above, edge to edge: From and To share the width, Show at the end
          // (below them on a phone).
          className="grid max-w-[560px] grid-cols-2 items-end gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
        >
          <label className="flex min-w-0 flex-col gap-1.5">
            <span className={labelText}>From</span>
            <DateField name="from" value={from} onChange={setFrom} max={to || today()} aria-invalid={!!error} aria-describedby={error ? "period-error" : undefined} className={cn(field, "h-12 rounded-field")} wrapperClassName="w-full" />
          </label>
          <label className="flex min-w-0 flex-col gap-1.5">
            <span className={labelText}>To</span>
            <DateField name="to" value={to} onChange={setTo} min={from} max={today()} aria-invalid={!!error} aria-describedby={error ? "period-error" : undefined} className={cn(field, "h-12 rounded-field")} wrapperClassName="w-full" />
          </label>
          <button type="submit" className={cn(button.primary, "h-12 max-sm:col-span-2")}>
            Show
          </button>
          {error && (
            <div role="alert" className="col-span-full">
              <ErrorText id="period-error">{error}</ErrorText>
            </div>
          )}
        </form>
      )}
      {period.problem && (
        // A note about the link, not something they did: spoken as status, not as an alert.
        <div role="status">
          <ErrorText id="period-link">
            This link’s period can’t be shown ({period.problem}), so this is the last {period.key === "365" ? "12 months" : `${period.key} days`}.
          </ErrorText>
        </div>
      )}
      <p className="text-15 text-ink" aria-live="polite">
        {range(period.from, period.to)} · Counts the tasks you can see{loading ? " · Loading…" : ""}
      </p>
    </section>
  );
}

// The four headline facts ------------------------------------------------------------------------------

function Tile({ label, value, note, tile = "bg-white/90 text-ink-2", number = "text-ink" }: { label: string; value: ReactNode; note: string; tile?: string; number?: string }) {
  return (
    <div className={cn("flex min-h-24 flex-col gap-1 rounded-tile p-4 shadow-solid sm:px-5", tile)}>
      <span className="text-15">{label}</span>
      <span className={cn("text-32 font-medium tabular-nums", number)}>{value}</span>
      <span className="text-13">{note}</span>
    </div>
  );
}

function Tiles({ k }: { k: Kpis }) {
  const s = k.split.final;
  const q = k.quality.firstTime;
  return (
    <section aria-label="In this period" className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        {/* Plain figures, never counted up: a glance or a screenshot of this page is evidence. */}
        <Tile label="Finished" value={k.finished} note={k.finished ? "approved or closed in this period" : "none in this period"} />
        <Tile
          label="On time"
          tile="bg-green-tint text-green-label"
          number="text-green-strong"
          value={s.pct === null ? "—" : `${s.pct}%`}
          note={
            s.withDue
              ? `${s.onTime} of ${s.withDue} on or before the deadline · ${k.byPriority.final.pct}% by priority ${few(s.withDue)}`
              : "no finished task had a deadline"
          }
        />
        <Tile
          label="Approved first time"
          value={q.pct === null ? "—" : `${q.pct}%`}
          note={q.of ? `${q.n} of ${q.of} reviewed tasks never sent back ${few(q.of)}` : "no reviewed tasks"}
        />
        <Tile
          label="Hours logged"
          tile="bg-blue-tint text-blue-label"
          number="text-blue-strong"
          value={k.hours.minutes ? hours(k.hours.minutes) : "—"}
          note={k.hours.days ? `on ${days(k.hours.days)}, ${hours(k.hours.perDay!)} a day` : "no time logged"}
        />
      </div>
      {k.finished < 5 && (
        <p className="text-15 text-ink">
          {k.finished ? `Only ${plural(k.finished, "finished task")} in this period: too few to read much into.` : "No finished tasks in this period."}
        </p>
      )}
    </section>
  );
}

// Deadlines: the punctuality strip ------------------------------------------------------------------------

function Deadlines({ k, taskHref, className }: { k: Kpis; taskHref: TaskHref; className?: string }) {
  const [mode, setMode] = useState<Mode>("final");
  const s = k.split[mode];
  const other = k.split[mode === "final" ? "first" : "final"];
  const b = k.byPriority[mode]; // the same share, each task counted by its priority
  const x = k.extensions;
  const summary = `${plural(k.finished, "finished task")}: ${s.early} early, ${s.on} on the due date, ${s.late} late, ${s.none} with no deadline`;
  return (
    <section aria-labelledby="deadlines" className={cn(PANEL, className)}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h2 id="deadlines" className={H2}>
          Deadlines
        </h2>
        <div className="w-full sm:w-[340px]">
          <Segmented<Mode>
            legend="Compare with"
            name="compare"
            value={mode}
            options={[
              { value: "final", label: "Final deadline" },
              { value: "first", label: "First deadline" },
            ]}
            onChange={setMode}
          />
        </div>
      </div>
      {k.finished ? (
        <>
          <Strip dots={k.strip[mode]} summary={summary} taskHref={taskHref} />
          <SplitBar s={s} />
        </>
      ) : (
        <p className="text-15 text-ink">No finished tasks in this period, so there is nothing to place on the line.</p>
      )}
      <ul className="flex flex-col gap-1.5 text-15 text-ink">
        {s.withDue > 0 && (
          <li>
            Finished {s.onTime} of {s.withDue} on or before the {mode === "final" ? "deadline" : "first deadline"}. <span className={NOTE}>{few(s.withDue)}</span>
          </li>
        )}
        {s.withDue > 0 && (
          <li>
            By priority, {b.pct}% on or before the {mode === "final" ? "deadline" : "first deadline"}: each task counts by its priority ({WEIGHTS}).{" "}
            <span className={NOTE}>{few(s.withDue)}</span>
          </li>
        )}
        {b.late.length > 0 && (
          <li className="flex items-start gap-2">
            <CircleAlert className="mt-0.5 size-4 shrink-0 text-pink-label" strokeWidth={1.5} aria-hidden />
            <span>
              Critical or High work handed in late:{" "}
              {b.late.slice(0, 3).map(({ task, days: n }, i) => (
                <span key={task.id}>
                  {i > 0 ? ", " : ""}
                  <Link href={taskHref(task.id)} className="underline-offset-2 hover:underline">
                    {task.title}
                  </Link>
                  {` (${PRIORITY[task.priority].label}, ${days(n)} late)`}
                </span>
              ))}
              {b.late.length > 3 ? `, and ${b.late.length - 3} more (see Late in the tasks below)` : ""}.
            </span>
          </li>
        )}
        {s.lateBy !== null && <li>When late, typically by {daysNum(s.lateBy)}.</li>}
        {other.withDue > 0 && (
          <li>
            Against the {mode === "final" ? "first" : "final"} deadline: {other.onTime} of {other.withDue}.
          </li>
        )}
        <li>
          {x.count
            ? `Deadlines were moved later ${plural(x.count, "time")} on ${plural(x.tasks, "task")}, ${days(x.days)} in all${x.overdue ? `; ${x.overdue} of those when the task was already overdue` : ""}.`
            : "No deadline of theirs was moved later in this period."}
        </li>
        <li className={NOTE}>On time is judged by the day they handed the work in: time waiting for review isn’t counted against them.</li>
      </ul>
      {x.list.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="text-15 font-medium text-ink">Why deadlines moved</h3>
          <ul className="flex flex-col gap-2">
            {x.list.map((e) => (
              <li key={e.task.id + e.at} className="rounded-field bg-field px-3 py-2.5">
                <p className="text-15 text-ink">
                  <Link href={taskHref(e.task.id)} className="underline-offset-2 hover:underline">
                    {e.task.title}
                  </Link>
                  : {formatDay(e.from)} → {formatDay(e.to)} (+{days(e.days)}){e.overdue ? ", already overdue" : ""}
                </p>
                <p className={NOTE}>
                  {e.by} · {when(e.at)}
                  {e.reason ? ` · “${e.reason}”` : ""}
                </p>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

// Every finished task is a dot: left of the due line early, on it on the date, right of it late, by
// days (10 or more at the ends). Dots pile up where tasks do. A dot opens its task, and says so at
// once (the main page takes a moment); Tab reaches the dots left to right and Enter opens one. The
// table below has every task too.
const COL = 24;
const R = 9;
const STEP = 20;
const PAD = 8;
const STACK = 8;
function Strip({ dots, summary, taskHref }: { dots: Kpis["strip"]["final"]; summary: string; taskHref: TaskHref }) {
  const router = useRouter();
  const [opening, start] = useTransition();
  const [tapped, setTapped] = useState<(typeof dots)[number] | null>(null);
  const cols = new Map<number, typeof dots>();
  for (const d of dots) {
    if (d.o === null) continue;
    const c = Math.max(-10, Math.min(10, d.o));
    cols.set(c, [...(cols.get(c) ?? []), d]);
  }
  const tallest = Math.min(STACK, Math.max(1, ...[...cols.values()].map((v) => v.length)));
  const W = PAD * 2 + COL * 21;
  const H = 12 + tallest * STEP + 10;
  const x = (o: number) => PAD + (o + 10) * COL + COL / 2;
  const base = H - 10 - R;
  return (
    <figure className="mx-auto flex w-full max-w-[640px] flex-col gap-1.5">
      {/* A group, not an image: the dots inside are links. */}
      <svg role="group" aria-label={summary} viewBox={`0 0 ${W} ${H}`} className="h-auto w-full">
        <line x1={PAD} x2={W - PAD} y1={H - 3} y2={H - 3} className="stroke-line-strong" strokeWidth={1} />
        <line x1={x(0)} x2={x(0)} y1={2} y2={H - 3} className="stroke-ink-2" strokeWidth={1.5} strokeDasharray="3 3" />
        {[...cols].sort((a, b) => a[0] - b[0]).map(([o, list]) => {
          const shown = list.length > STACK ? list.slice(0, STACK - 1) : list;
          return (
            <g key={o}>
              {shown.map((d, i) => (
                <a
                  key={d.id}
                  href={taskHref(d.id)}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // a new tab or window, as any link
                    e.preventDefault();
                    setTapped(d);
                    start(() => router.push(taskHref(d.id)));
                  }}
                  className="group cursor-pointer outline-hidden"
                >
                  <title>{d.label}</title>
                  {/* Focused or opening: an ink edge instead of the white one. */}
                  <circle
                    cx={x(o)}
                    cy={base - i * STEP}
                    r={R}
                    strokeWidth={2}
                    className={cn(opening && tapped?.id === d.id ? "stroke-ink" : "stroke-white group-focus-visible:stroke-ink", FILL[d.outcome])}
                  />
                </a>
              ))}
              {shown.length < list.length && (
                <text x={x(o)} y={base - shown.length * STEP + 4} textAnchor="middle" className="fill-ink-2 text-12">
                  +{list.length - shown.length}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      <div>
        <div aria-hidden className="grid grid-cols-3 text-12 text-ink-2">
          <span>10+ days early</span>
          <span className="text-center">Due date</span>
          <span className="text-right">10+ days late</span>
        </div>
        {/* Always there (empty, it takes no room), so a screen reader hears it too. */}
        <p aria-live="polite" className="text-13 text-ink">
          {opening && tapped ? `Opening ${tapped.title}…` : ""}
        </p>
      </div>
    </figure>
  );
}

function SplitBar({ s }: { s: Kpis["split"]["final"] }) {
  const parts: [Outcome, number, string][] = [
    ["early", s.early, "early"],
    ["on", s.on, "on the due date"],
    ["late", s.late, "late"],
  ];
  return (
    <div className="flex flex-col gap-2">
      {s.withDue > 0 && (
        <div aria-hidden className="flex h-2.5 gap-0.5 overflow-hidden rounded-full">
          {parts.map(([o, n]) => n > 0 && <span key={o} className={BG[o]} style={{ width: `${(100 * n) / s.withDue}%` }} />)}
        </div>
      )}
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-13 text-ink-2">
        {parts.map(([o, n, label]) => (
          <Key key={o} className={BG[o]}>
            {n} {label}
          </Key>
        ))}
        {s.none > 0 && <li>{s.none} with no deadline</li>}
      </ul>
    </div>
  );
}

function Key({ className, children }: { className: string; children: ReactNode }) {
  return (
    <li className="inline-flex items-center gap-1.5">
      <span aria-hidden className={cn("size-2.5 rounded-full", className)} />
      {children}
    </li>
  );
}

// Plain facts, speed, quality, talking ------------------------------------------------------------------

function Highlights({ k, className }: { k: Kpis; className?: string }) {
  return (
    <section aria-labelledby="highlights" className={cn(PANEL, className)}>
      <h2 id="highlights" className={H2}>
        Highlights
      </h2>
      <ul className="flex list-disc flex-col gap-2.5 pl-5 text-15 text-ink marker:text-ink-2">
        {k.highlights.map((h) => (
          <li key={h}>{h}</li>
        ))}
      </ul>
    </section>
  );
}

function Fact({ label, value, note }: { label: string; value: ReactNode; note?: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-13 text-ink-2">{label}</dt>
      <dd className="text-22 font-medium tabular-nums text-ink">{value}</dd>
      {note && <dd className={NOTE}>{note}</dd>}
    </div>
  );
}

function Panel({ id, title, className, children }: { id: string; title: string; className?: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className={cn(PANEL, className)}>
      <h2 id={id} className={H2}>
        {title}
      </h2>
      <dl className="flex flex-col gap-4">{children}</dl>
    </section>
  );
}

function Speed({ k, className }: { k: Kpis; className?: string }) {
  const s = k.speed;
  const given = k.given.n;
  // The typical time is over the tasks they've seen, which may be fewer than those given.
  const sample = !s.gotIt.n
    ? given
      ? `Given ${plural(given, "task")} in this period; none seen yet.`
      : "No tasks were given to them in this period."
    : s.gotIt.n === given
      ? `Typically, over the ${plural(given, "task")} given to them in this period.`
      : `Typically, over the ${s.gotIt.n} of ${given} tasks given in this period that they’ve seen.`;
  return (
    <Panel id="speed" title="Speed" className={className}>
      <Fact
        label="Saw it within"
        value={spanOr(s.gotIt.median)}
        note={`${sample} ${few(s.gotIt.n)} ${s.gotIt.pending ? `${plural(s.gotIt.pending, "open task hasn’t", "open tasks haven’t")} been seen yet.` : ""}`}
      />
      <Fact label="Starts work within" value={spanOr(s.starts.median)} note={`From being given a task to moving it to In progress or handing it in. ${few(s.starts.n)}`} />
      <Fact label="Hands in after" value={spanOr(s.handsIn.median)} note={`From being given a task to handing in the work that was approved. ${few(s.handsIn.n)}`} />
      <Fact label="Waited for review" value={spanOr(s.waited.median)} note={`The reviewer’s time, not counted against them. ${few(s.waited.n)}`} />
    </Panel>
  );
}

function Quality({ k, className }: { k: Kpis; className?: string }) {
  const q = k.quality;
  return (
    <Panel id="quality" title="Quality" className={className}>
      <Fact
        label="Approved first time"
        value={q.firstTime.of ? `${q.firstTime.n} of ${q.firstTime.of}` : "—"}
        note={q.firstTime.of ? `${q.firstTime.pct}% of their reviewed tasks went through without being sent back or reopened. ${few(q.firstTime.of)}` : "No finished task went through a review."}
      />
      <Fact
        label="Sent back or reopened"
        value={q.sentBack.of ? `${q.sentBack.n} of ${q.sentBack.of}` : "—"}
        // Times on these finished tasks only; the Sent back section counts every one in the period, open work too.
        note={q.sentBack.n ? `${plural(q.sentBack.times, "time")} on these finished tasks. Taking work back from review themselves doesn’t count.` : "Taking work back from review themselves doesn’t count."}
      />
      <Fact
        label="Over planned time"
        value={q.overPlan.of ? `${q.overPlan.n} of ${q.overPlan.of}` : "—"}
        note={q.overPlan.of ? `Logged ${hours(q.overPlan.spent)} against ${hours(q.overPlan.planned)} planned on those tasks. ${few(q.overPlan.of)}` : "No finished task had time planned for them."}
      />
    </Panel>
  );
}

function Talking({ k, className }: { k: Kpis; className?: string }) {
  const m = k.messages;
  const u = k.updates;
  return (
    <Panel id="talking" title="Talking and updates" className={className}>
      <Fact
        label="Messages written"
        value={m.n}
        note={m.n ? `On ${plural(m.tasks, "task")}; ${plural(m.replies, "was a reply", "were replies")}. They wrote on ${m.talked} of their ${m.of} tasks${m.pct === null ? "" : ` (${m.pct}%)`}.` : "No messages in this period."}
      />
      <Fact
        label="Asked for an update"
        value={u.asked}
        note={u.asked ? `Answered ${u.answered} within a day${u.median === null ? "" : `, typically in ${span(u.median)}`}, by a message or by moving the task.` : "Nobody asked them for an update in this period."}
      />
    </Panel>
  );
}

// Sent back: who and why (#24) ----------------------------------------------------------------------------

function SentBack({ k, who, taskHref, className }: { k: Kpis; who: Who; taskHref: TaskHref; className?: string }) {
  const b = k.backs;
  return (
    <section aria-labelledby="sent-back" className={cn(PANEL, className)}>
      <h2 id="sent-back" className={H2}>
        Sent back
      </h2>
      {b.list.length ? (
        <>
          <p className="text-15 text-ink">
            Their work was sent back or reopened {plural(b.list.length, "time")} in this period, open tasks included: {b.byWhom.map((x) => `${x.name} ${x.n}`).join(", ")}.
          </p>
          {b.note && (
            <p className="flex items-start gap-2 text-15 text-ink">
              <Flag className="mt-0.5 size-4 shrink-0 text-pink-label" strokeWidth={1.5} aria-hidden />
              {b.note}
            </p>
          )}
          <ul className="grid gap-2 md:grid-cols-2">
            {b.list.map(({ task, e, by }) => (
              <li key={task.id + e.at} className="flex items-start gap-3 rounded-field bg-field px-3 py-2.5">
                <span aria-hidden>
                  <Avatar person={who(e.actor_id)} size={28} />
                </span>
                <div className="min-w-0">
                  <p className="text-15 text-ink">
                    <Link href={taskHref(task.id)} className="underline-offset-2 hover:underline">
                      {task.title}
                    </Link>
                  </p>
                  <p className={NOTE}>
                    {e.kind === "returned" ? "Sent back" : "Reopened"} by {by} · {when(e.at)}
                  </p>
                  <p className="text-15 text-ink">{e.reason ? `“${e.reason}”` : "No reason was recorded."}</p>
                </div>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="text-15 text-ink">Nothing they handed in was sent back or reopened in this period.</p>
      )}
    </section>
  );
}

// Last 12 weeks and workload now ---------------------------------------------------------------------------

// A week over before they joined: shaded the height of the chart, no bar, so it can't pass for a week
// without work.
const BEFORE = "before they joined";
const BEFORE_BG = "bg-field ring-1 ring-inset ring-line";
const before = <span className={cn("block h-full rounded-sm", BEFORE_BG)} />;

function Weeks({ k, className }: { k: Kpis; className?: string }) {
  const w = k.weeks;
  const maxF = Math.max(4, ...w.map((x) => x.finished));
  const maxM = Math.max(300, ...w.map((x) => x.minutes));
  const labels = (
    <div aria-hidden className="grid grid-cols-12 gap-1.5 text-11 text-ink-2">
      {w.map((x, i) => (
        <span key={x.start} className="whitespace-nowrap">
          {i % 3 === 0 ? formatDay(x.start) : ""}
        </span>
      ))}
    </div>
  );
  return (
    <section aria-labelledby="weeks" className={cn(PANEL, className)}>
      <h2 id="weeks" className={H2}>
        Last 12 weeks
      </h2>
      <div className="grid gap-6 sm:grid-cols-2">
        <figure className="flex flex-col gap-1.5">
          <figcaption className="flex justify-between text-13 text-ink-2">
            <span className="text-ink">Finished per week</span>
            <span>top: {plural(maxF, "task")}</span>
          </figcaption>
          <div aria-hidden className="grid h-32 grid-cols-12 items-end gap-1.5 border-b border-line">
            {w.map((x) => (
              <div key={x.start} className="flex h-full flex-col-reverse" title={`${formatDay(x.start)}: ${x.before ? BEFORE : plural(x.finished, "task")}`}>
                {x.before ? before : (["early", "on", "late", "none"] as const).map((o) => x[o] > 0 && <span key={o} className={cn("block rounded-sm", BG[o])} style={{ height: `${(100 * x[o]) / maxF}%` }} />)}
              </div>
            ))}
          </div>
          {labels}
        </figure>
        <figure className="flex flex-col gap-1.5">
          <figcaption className="flex justify-between text-13 text-ink-2">
            <span className="text-ink">Hours per week</span>
            <span>top: {hours(maxM)}</span>
          </figcaption>
          <div aria-hidden className="grid h-32 grid-cols-12 items-end gap-1.5 border-b border-line">
            {w.map((x) => (
              <div key={x.start} className="flex h-full flex-col justify-end" title={`${formatDay(x.start)}: ${x.before ? BEFORE : hours(x.minutes)}`}>
                {x.before ? before : x.minutes > 0 && <span className="block rounded-sm bg-blue" style={{ height: `${(100 * x.minutes) / maxM}%` }} />}
              </div>
            ))}
          </div>
          {labels}
        </figure>
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-13 text-ink-2">
        <Key className={BG.early}>early</Key>
        <Key className={BG.on}>on the due date</Key>
        <Key className={BG.late}>late</Key>
        <Key className={BG.none}>no deadline</Key>
        <Key className="bg-blue">hours</Key>
        {w.some((x) => x.before) && <Key className={BEFORE_BG}>{BEFORE}, {formatDay(k.joined)}</Key>}
        <li>Weeks start on Monday; the last one is {w.at(-1)!.soFar ? "this week, so far" : `the week of ${formatDay(w.at(-1)!.start)}`}.</li>
      </ul>
      <div className="sr-only">
        <table>
          <caption>Finished tasks and hours per week</caption>
          <thead>
            <tr>
              <th scope="col">Week of</th>
              <th scope="col">Finished</th>
              <th scope="col">Early</th>
              <th scope="col">On the due date</th>
              <th scope="col">Late</th>
              <th scope="col">Hours</th>
            </tr>
          </thead>
          <tbody>
            {w.map((x) => (
              <tr key={x.start}>
                <th scope="row">{formatDay(x.start)}{x.soFar ? " (so far)" : ""}{x.before ? ` (${BEFORE})` : ""}</th>
                <td>{x.finished}</td>
                <td>{x.early}</td>
                <td>{x.on}</td>
                <td>{x.late}</td>
                <td>{hours(x.minutes)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Workload({ k, className }: { k: Kpis; className?: string }) {
  const l = k.workload;
  const parts: [string, number, string][] = [
    ["bg-blue", l.in_progress, "in progress"],
    ["bg-yellow", l.in_review, "in review"],
    ["bg-tray ring-1 ring-inset ring-line-strong", l.todo, "to do"],
  ];
  return (
    <section aria-labelledby="workload" className={cn(PANEL, className)}>
      <h2 id="workload" className={H2}>
        Workload now
      </h2>
      <p className="text-22 font-medium tabular-nums text-ink">{plural(l.open, "open task")}</p>
      {l.open > 0 && (
        <div aria-hidden className="flex h-2.5 gap-0.5 overflow-hidden rounded-full">
          {parts.map(([c, n]) => n > 0 && <span key={c} className={cn("rounded-full", c)} style={{ width: `${(100 * n) / l.open}%` }} />)}
        </div>
      )}
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-13 text-ink-2">
        {parts.map(([c, n, label]) => (
          <Key key={label} className={c}>
            {n} {label}
          </Key>
        ))}
      </ul>
      <ul className="flex flex-col gap-1.5 text-15 text-ink">
        <li className={l.overdue ? "text-pink-label" : undefined}>
          {l.overdue
            ? `${l.overdue} overdue now${l.overdueInReview ? ` (${l.overdueInReview} waiting for review)` : ""}; the oldest is ${days(l.oldest!)} late.`
            : "Nothing overdue."}
        </li>
        {l.gotItPending > 0 && <li>{plural(l.gotItPending, "task")} not seen yet.</li>}
        <li>
          Given {plural(k.given.n, "task")} in this period{k.given.givers.length ? `: ${k.given.givers.map((g) => `${g.name} ${g.n}`).join(", ")}` : ""}.
        </li>
      </ul>
    </section>
  );
}

// Every task, with its history (#26) -------------------------------------------------------------------

type TabKey = "all" | "finished" | "late" | "reopened" | "open";
type Row = Kpis["rows"][number];
const TABS: [TabKey, string, (r: Row) => boolean][] = [
  ["all", "All", () => true],
  ["finished", "Finished", (r) => r.finished],
  ["late", "Late", (r) => r.late],
  ["reopened", "Sent back", (r) => r.f.backs.length > 0],
  ["open", "Open", (r) => !r.f.done],
];

// A task that was deleted but still counts (done work always counts, the owner, 27 Oct): who deleted it
// and when, where everyone looking at this person's numbers can see it.
function DeletedNote({ d }: { d: { by: string | null; day: string } }) {
  return (
    <span className="mt-1 flex items-center gap-1.5 text-13 text-ink-2">
      <Trash2 className="size-3.5 shrink-0" strokeWidth={1.5} aria-hidden />
      Deleted{d.by ? ` by ${d.by}` : ""}, {formatDay(d.day)} · still counts, as the work was done
    </span>
  );
}

// The top bar's search on a person's KPI page: the task's title (often the client's name) or who gave it.
const taskMatches = (r: Kpis["rows"][number], q: string) => matches(q, r.f.t.title, r.giver);

function TaskList({
  k,
  who,
  taskHref,
  q,
  onClear,
  className,
}: {
  k: Kpis;
  who: Who;
  taskHref: TaskHref;
  q: string;
  onClear: () => void;
  className?: string;
}) {
  const [tab, setTab] = useState<TabKey>("all");
  const [open, setOpen] = useState<Set<string>>(new Set());
  const mine = k.rows.filter((r) => taskMatches(r, q));
  const rows = mine.filter(TABS.find((t) => t[0] === tab)![2]);
  // The table is far down the page: starting to narrow it brings it into view.
  const section = useRef<HTMLElement>(null);
  const narrowing = !!q.trim();
  useEffect(() => {
    if (narrowing) section.current?.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }, [narrowing]);
  const toggle = (id: string) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const head = "h-11 px-3 text-left text-13 font-normal text-ink-2 first:pl-5 last:pr-5";
  const cell = "px-3 py-3 align-top first:pl-5 last:pr-5";
  return (
    <section ref={section} aria-labelledby="tasks" className={cn(PANEL, "px-0 sm:px-0", className)}>
      <div className="flex flex-col gap-3 px-5 sm:px-6">
        <h2 id="tasks" className={H2}>
          Tasks <span className="text-ink-2">{k.T}</span>
        </h2>
        <Narrowed q={q} onClear={onClear} />
        <div className="-mx-1 overflow-x-auto px-1 pb-1">
          <Tabs<TabKey>
            id="kpi-tasks"
            value={tab}
            onChange={setTab}
            className="w-max min-w-full sm:min-w-0"
            tabs={TABS.map(([v, label, keep]) => ({ value: v, label: `${label} ${mine.filter(keep).length}` }))}
          />
        </div>
      </div>
      {/* Another tab never makes the page jump. */}
      <Steady on={tab}>
        {!rows.length ? (
          <p className="px-5 text-15 text-ink sm:px-6">{narrowing ? `No tasks here match “${q.trim()}”.` : "No tasks here in this period."}</p>
        ) : (
          <>
            {/* Phones: a card each. */}
            <ul className="flex flex-col gap-3 px-3 md:hidden">
              {rows.map((r) => (
                <li key={r.f.t.id} className="flex flex-col gap-1.5 rounded-card bg-field p-4">
                  <div className="flex items-start justify-between gap-3">
                    {r.deleted ? (
                      <span className="min-w-0 break-words text-15 font-medium text-ink">{r.f.t.title}</span>
                    ) : (
                      <Link href={taskHref(r.f.t.id)} className="min-w-0 break-words text-15 font-medium text-ink">
                        {r.f.t.title}
                      </Link>
                    )}
                    <Result r={r} />
                  </div>
                  <p className={NOTE}>
                    from {r.giver} · given {formatDay(r.f.aDay)} · {PRIORITY[r.f.t.priority].label}
                  </p>
                  {r.deleted && <DeletedNote d={r.deleted} />}
                  <p className="text-14 text-ink">
                    {r.f.d ? `Due ${formatDay(r.f.d)}` : "No deadline"}
                    {r.f.d0 && r.f.d0 !== r.f.d ? ` (was ${formatDay(r.f.d0)})` : ""}
                    {r.f.hDay ? ` · handed in ${formatDay(r.f.hDay)}, took ${span(r.took!)}` : ""}
                  </p>
                  <p className={NOTE}>
                    {hours(r.f.t.minutes)}
                    {r.f.t.planned_min ? ` of ${hours(r.f.t.planned_min)}` : ""} · {plural(r.f.t.msgs.length, "message")} · sent back {r.f.backs.length}
                  </p>
                  <button
                    type="button"
                    aria-expanded={open.has(r.f.t.id)}
                    aria-controls={`m-${r.f.t.id}`}
                    onClick={() => toggle(r.f.t.id)}
                    className="press mt-1 inline-flex items-center gap-1 self-start rounded-full text-14 text-ink"
                  >
                    {open.has(r.f.t.id) ? "Hide its history" : "Show its history"}
                    <ChevronDown className={cn("size-4 transition-transform", open.has(r.f.t.id) && "rotate-180")} strokeWidth={1.5} aria-hidden />
                  </button>
                  {open.has(r.f.t.id) && <Timeline id={`m-${r.f.t.id}`} lines={r.lines} who={who} />}
                </li>
              ))}
            </ul>
            {/* Wider screens: a table; a row's button opens its history below it. */}
            <table className="w-full table-fixed max-md:hidden">
              <thead>
                <tr className="border-b border-line">
                  <th scope="col" className={head}>
                    Task
                  </th>
                  <th scope="col" className={cn(head, "w-[92px] max-lg:hidden")}>
                    Given
                  </th>
                  <th scope="col" className={cn(head, "w-[104px]")}>
                    Due
                  </th>
                  <th scope="col" className={cn(head, "w-[124px]")}>
                    Handed in
                  </th>
                  <th scope="col" className={cn(head, "w-[160px]")}>
                    Result
                  </th>
                  <th scope="col" className={cn(head, "w-[96px]")}>
                    Sent back
                  </th>
                  <th scope="col" className={cn(head, "w-[112px]")}>
                    Time
                  </th>
                  <th scope="col" className={cn(head, "w-[84px] max-lg:hidden")}>
                    Messages
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const id = r.f.t.id;
                  return [
                    <tr key={id} className="border-b border-line last:border-0">
                      <td className={cell}>
                        <div className="flex items-start gap-2">
                          <button
                            type="button"
                            aria-expanded={open.has(id)}
                            aria-controls={`t-${id}`}
                            aria-label={`${open.has(id) ? "Hide" : "Show"} the history of ${r.f.t.title}`}
                            onClick={() => toggle(id)}
                            className="press -ml-1 grid size-7 shrink-0 place-items-center rounded-full text-ink-2 hover:bg-tray hover:text-ink"
                          >
                            <ChevronDown className={cn("size-4 transition-transform", open.has(id) && "rotate-180")} strokeWidth={1.5} aria-hidden />
                          </button>
                          <div className="min-w-0">
                            {r.deleted ? (
                              <span className="line-clamp-2 break-words text-15 text-ink">{r.f.t.title}</span>
                            ) : (
                              <Link href={taskHref(id)} className="line-clamp-2 break-words text-15 text-ink underline-offset-2 hover:underline">
                                {r.f.t.title}
                              </Link>
                            )}
                            <span className={cn(NOTE, "block")}>
                              from {r.giver} · {PRIORITY[r.f.t.priority].label}
                            </span>
                            {r.deleted && <DeletedNote d={r.deleted} />}
                          </div>
                        </div>
                      </td>
                      <td className={cn(cell, "text-14 text-ink max-lg:hidden")}>{formatDay(r.f.aDay)}</td>
                      <td className={cn(cell, "text-14 text-ink")}>
                        {r.f.d ? formatDay(r.f.d) : "—"}
                        {r.f.d0 && r.f.d0 !== r.f.d && <span className={cn(NOTE, "block")}>was {formatDay(r.f.d0)}</span>}
                      </td>
                      <td className={cn(cell, "text-14 text-ink")}>
                        {r.f.hDay ? formatDay(r.f.hDay) : "—"}
                        {r.took !== null && <span className={cn(NOTE, "block")}>took {span(r.took)}</span>}
                      </td>
                      <td className={cell}>
                        <Result r={r} />
                      </td>
                      <td className={cn(cell, "text-14 tabular-nums text-ink")}>{r.f.backs.length}</td>
                      <td className={cn(cell, "text-14 tabular-nums text-ink")}>
                        {hours(r.f.t.minutes)}
                        {r.f.t.planned_min ? <span className={cn(NOTE, "block")}>of {hours(r.f.t.planned_min)}</span> : null}
                      </td>
                      <td className={cn(cell, "text-14 tabular-nums text-ink max-lg:hidden")}>{r.f.t.msgs.length}</td>
                    </tr>,
                    open.has(id) && (
                      <tr key={`${id}-history`} className="border-b border-line bg-field/60">
                        <td colSpan={8} className="px-5 py-4 sm:pl-14">
                          <Timeline id={`t-${id}`} lines={r.lines} who={who} />
                        </td>
                      </tr>
                    ),
                  ];
                })}
              </tbody>
            </table>
          </>
        )}
      </Steady>
    </section>
  );
}

function Result({ r }: { r: Row }) {
  return (
    <span className="flex flex-wrap gap-1.5">
      <Badge tone={r.result.tone} className="h-6 px-2.5 text-12">
        {r.result.label}
      </Badge>
      {r.f.t.status === "in_review" && r.result.tone === "pink" && (
        <Badge tone="yellow" className="h-6 px-2.5 text-12">
          In review
        </Badge>
      )}
    </span>
  );
}

function Timeline({ id, lines, who }: { id: string; lines: Row["lines"]; who: Who }) {
  return (
    <ol id={id} className="flex flex-col gap-2.5">
      {lines.map((l, i) => (
        <li key={i} className="flex items-start gap-2.5">
          <span aria-hidden className="mt-0.5 shrink-0">
            {l.who ? <Avatar person={who(l.who)} size={24} className="text-[10px]" /> : <span className="block size-6 rounded-full bg-pink-tint ring-1 ring-pink" />}
          </span>
          <div className="min-w-0">
            <p className={cn("break-words text-14", l.late ? "text-pink-label" : "text-ink")}>{l.text}</p>
            <p className="text-12 text-ink-2">{l.at ? when(l.at) : `End of ${formatDay(l.day)}`}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

// Reviewing and giving work (#21–#25) -----------------------------------------------------------------------

function Giving({ g, taskHref, className }: { g: NonNullable<Kpis["giving"]>; taskHref: TaskHref; className?: string }) {
  const ratePct = g.rate === null ? null : Math.round(100 * g.rate);
  // The rate counts reopens of approved work too, though a reopen isn't a review: both are named.
  const returned = g.sentBack.filter((b) => b.e.kind === "returned").length;
  const reopened = g.sentBack.length - returned;
  // A typical rate of 0 means most reviewers sent nothing back: said in words, never "a typical 0%".
  const typical = !g.baseline ? null : g.baseline < 0.005 ? "under 1%" : `${Math.round(100 * g.baseline)}%`;
  return (
    <section aria-labelledby="giving" className={cn(PANEL, className)}>
      <h2 id="giving" className={H2}>
        Reviewing and giving work
      </h2>
      <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Fact label="Gave" value={plural(g.given, "task")} note={`To ${plural(g.people, "person", "people")} in this period.`} />
        <Fact
          label="Finished on time"
          value={g.finished.withDue ? `${g.finished.onTime} of ${g.finished.withDue}` : "—"}
          note={
            g.finishedCount
              ? `Of the ${plural(g.finishedCount, "task")} they gave that were finished in this period${g.finished.none ? ` (${g.finished.none} had no deadline)` : ""}, judged by the hand-in. ${few(g.finished.withDue)}`
              : "None of the tasks they gave was finished in this period."
          }
        />
        <Fact
          label={`Reviews within ${REVIEW_TARGET_DAYS} working days`}
          value={g.timed ? `${pct(g.withinTarget, g.timed)}%` : "—"}
          note={g.timed ? `${g.withinTarget} of ${plural(g.timed, "review")} decided in time; typically ${span(g.reviewTime!)} after the hand-in. ${few(g.timed, "review")}` : "No reviews decided in this period."}
        />
        <Fact
          label="Waiting for their review"
          value={g.waiting}
          note={g.waiting ? `The oldest for ${g.oldestWait ? days(g.oldestWait) : "under a day"}${g.waitingOverdue ? `; ${g.waitingOverdue} past ${g.waitingOverdue === 1 ? "its" : "their"} due date` : ""}.` : "Nothing waiting now."}
        />
      </dl>

      <div className="flex flex-col gap-2">
        <h3 className="text-15 font-medium text-ink">Made late by review</h3>
        <p className="text-15 text-ink">
          {g.madeLate.length
            ? `${plural(g.madeLate.length, "task was", "tasks were")} handed in on time but approved after the deadline: the delay was the review’s.`
            : "No task handed in on time was approved after its deadline."}
        </p>
        {g.madeLate.length > 0 && (
          <ul className="flex flex-col gap-1.5">
            {g.madeLate.map((m) => (
              <li key={m.task.id} className="rounded-field bg-field px-3 py-2.5 text-15 text-ink">
                <Link href={taskHref(m.task.id)} className="underline-offset-2 hover:underline">
                  {m.task.title}
                </Link>
                <span className={cn(NOTE, "block")}>
                  Handed in {formatDay(m.handedIn)} · due {formatDay(m.due)} · approved {formatDay(m.approved)}
                </span>
              </li>
            ))}
          </ul>
        )}
        {g.notMadeLate.length > 0 && (
          <>
            <p className="text-15 text-ink">Not counted: handed in on time, but then sent back and handed in again after the deadline, or still waiting for their review.</p>
            <ul className="flex flex-col gap-1.5">
              {g.notMadeLate.map((m) => (
                <li key={m.task.id} className="rounded-field bg-field px-3 py-2.5 text-15 text-ink">
                  <Link href={taskHref(m.task.id)} className="underline-offset-2 hover:underline">
                    {m.task.title}
                  </Link>
                  <span className={cn(NOTE, "block")}>{m.note}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <h3 className="text-15 font-medium text-ink">Sending work back</h3>
        <p className="text-15 text-ink">
          {g.reviews
            ? `${returned ? `Sent work back ${plural(returned, "time")}` : "Sent no work back"}${
                reopened ? ` and reopened approved work ${plural(reopened, "time")}: ${g.sentBack.length} against` : " in"
              } ${plural(g.reviews, "review")} decided (${ratePct}%). ${few(g.reviews, "review")}`
            : `Decided no reviews in this period${reopened ? `, and reopened approved work ${plural(reopened, "time")}` : ""}.`}{" "}
          {g.baseline === null
            ? "There aren’t enough reviews across the company yet to say what’s typical."
            : typical
              ? `Typical for reviewers: ${typical}.`
              : "Most reviewers sent no work back in this period."}
        </p>
        {g.flagged && (
          <p className="flex items-start gap-2 rounded-field bg-pink-tint px-3 py-2.5 text-15 text-pink-strong">
            <Flag className="mt-0.5 size-4 shrink-0" strokeWidth={1.5} aria-hidden />
            Sends work back far more often than other reviewers ({ratePct}%{typical ? ` against a typical ${typical}` : ", while most sent none back"}).
          </p>
        )}
        {g.sentBack.length > 0 && (
          <ul className="grid gap-2 md:grid-cols-2">
            {g.sentBack.map(({ task, e, to }) => (
              <li key={task.id + e.at} className="rounded-field bg-field px-3 py-2.5">
                <p className="text-15 text-ink">
                  <Link href={taskHref(task.id)} className="underline-offset-2 hover:underline">
                    {task.title}
                  </Link>
                </p>
                <p className={NOTE}>
                  {e.kind === "returned" ? "Sent back" : "Reopened"}
                  {to.length ? ` to ${to.join(", ")}` : ""} · {when(e.at)}
                </p>
                <p className="text-15 text-ink">{e.reason ? `“${e.reason}”` : "No reason was recorded."}</p>
              </li>
            ))}
          </ul>
        )}
      </div>

      <p className="text-15 text-ink">
        {g.extensions.length
          ? `Moved ${plural(g.extensions.length, "deadline")} later (${days(g.extensions.reduce((s, x) => s + x.days, 0))} in all)`
          : "Moved no deadline later"}{" "}
        and {g.asks ? `asked for updates ${plural(g.asks, "time")}` : "asked for no updates"} on the tasks they gave.
      </p>
    </section>
  );
}

// How these numbers are worked out ---------------------------------------------------------------------

const RULES: [string, string][] = [
  ["The period", "Company days (India time), both ends included. Only tasks you can see count; tasks in the bin never do."],
  ["Their tasks", "Tasks someone else gave them that were open during the period. Tasks they gave themselves count only for hours and messages."],
  ["Seen", "When they first opened the task or its chat, or tapped Got it."],
  ["Finished", "Approved or closed during the period, after the task was given to them."],
  ["Handed in", "The last time they sent it for review before it was approved, after any send-back. A task that never went for review counts as handed in when it was finished. A task still waiting for review shows the day it was sent."],
  ["Early, on the due date, late", "The day it was handed in against the deadline: the final one (the date now) or the first one (the date before any change). Waiting for review is the reviewer’s time and never counts against them. A task shared by several people has one result for all of them."],
  ["Leave", "Days they were on leave after the deadline don’t count as late on a task that was theirs alone: 3 days late with 2 of them on leave is 1 day late, and all of them on leave counts as on the due date. Leave they set themselves counts only if it had begun by the due date, and a day they worked on the task isn’t a leave day for it. Leave counts from 27 Oct 2026, when Inlooop began recording it."],
  ["Deleted tasks", "A task stays in these numbers after it is deleted if the work on it was done: finished, handed in, or with time logged by the person. Its row says who deleted it and when. Deleted work never counts as open or overdue."],
  ["On time by priority", `The same share, but each finished task with a deadline counts by its priority: ${WEIGHTS}, so one late Critical task weighs as much as eight late Low ones. It uses the priority the task has now, which the person who gave it can still change.`],
  ["Typically", "The middle value: half were quicker, half slower."],
  ["Approved first time", "Reviewed tasks that were never sent back or reopened."],
  ["Sent back", "The person who gave the task sent it back from review or reopened it after approval. Taking work back from review yourself doesn’t count. Each one keeps the reason given, shown with who gave it; these reasons are the only chat text on this page."],
  ["Deadlines extended", "The due date moved later, with the reason given. Moving it earlier doesn’t count."],
  ["Update requests", "Answered when they wrote in the chat or moved the task within 24 hours of the ask."],
  [`Reviews within ${REVIEW_TARGET_DAYS} working days`, "A review (an approval or a send-back) decided within 2 working days of the hand-in. Working days are Monday to Saturday, company holidays skipped."],
  ["Made late by review", "Handed in on or before the deadline, but approved after it: the delay was the reviewer’s. Work sent back and handed in again after the deadline, or still waiting for review, is listed under it but not counted."],
  ["Sending work back", "Send-backs plus reopens of approved work, against the reviews decided (approvals and send-backs; a reopen isn’t a review). Flagged with 10 or more reviews, 5 or more send-backs and reopens, and at least twice the typical rate: the middle rate of everyone who decided 5 or more reviews in the period, across the company."],
  ["Small numbers", "Fewer than 5 adds “(from only 3 tasks)”; none shows “—”."],
  ["No score on this page", "People do different work, and a single number hides the evidence, so each figure here leads to the tasks behind it. Top Management’s Ranking (KPI › Ranking) puts four of these numbers into a score out of 100 and shows how each one counts."],
];

// Also the KPI page's Ranking, with its own title and rules (KpiScreen.tsx).
export function HowWorkedOut({ className, title = "How these numbers are worked out", rules = RULES }: { className?: string; title?: string; rules?: [string, string][] }) {
  return (
    // Not a flex box like the other panels (Safari lays a closed details out with room below it): the
    // padding sits on the row you click, so closed it is just that row, centred.
    <details className={cn("group min-w-0 rounded-panel bg-white/90 shadow-solid", className)}>
      <summary className="flex cursor-pointer items-center justify-between gap-3 rounded-panel p-5 text-18 font-medium text-ink sm:p-6 [&::-webkit-details-marker]:hidden">
        {title}
        <ChevronDown className="size-5 shrink-0 text-ink-2 transition-transform group-open:rotate-180" strokeWidth={1.5} aria-hidden />
      </summary>
      <dl className="grid gap-x-8 gap-y-3 px-5 pb-5 sm:px-6 sm:pb-6 md:grid-cols-2">
        {rules.map(([term, text]) => (
          <div key={term}>
            <dt className="text-15 font-medium text-ink">{term}</dt>
            <dd className="text-15 text-ink-2">{text}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
