"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronDown, Flag, Timer } from "lucide-react";
import { useId, useOptimistic, useState, useTransition } from "react";
import { plural, span, WEIGHT, type Period } from "@/lib/kpi";
import { groupsOf, MIN_FINISHED, PART_WEIGHT, rankGroup, teamsOf, type By, type Entry, type PartKey, type Ranked, type Waiting } from "@/lib/rank";
import type { Me, Bell, Dashboard, Priority, ReviewFlag, Role, TeamCard } from "@/lib/types";
import { cn, firstName, matches, today, untilLabel } from "@/lib/utils";
import { HowWorkedOut, PeriodPicker as KpiPeriod } from "./PersonKpi";
import { hours } from "./TaskMeta";
import { useLive } from "./TeamDashboard";
import { TopBar } from "./TopBar";
import { Avatar, BackCrumb, Badge, field, labelText, Narrowed, PRIORITY, ROLE, Segmented, Steady, Tabs } from "./ui";

// The period the cards are counted over, worked out from the address in app/(app)/kpi/page.tsx:
//   p      what the address says: "week", "2026-10" or "2026"
//   from, to  company days (Asia/Kolkata), both included
//   on     in a sentence: "this week (the last 7 days)", "in October 2026", "in 2026"
//   tile   on a card's tiles: "this week", "in Oct 2026", "in 2026"
//   span   the days it covers: "20 – 26 Oct 2026"
//   months, years  what the Month and Year pickers offer, newest first, as [value, label]
export type TeamPeriod = {
  p: string;
  kind: "week" | "month" | "year";
  from: string;
  to: string;
  on: string;
  tile: string;
  span: string;
  months: [string, string][];
  years: [string, string][];
};

// The KPI page (/kpi): a card for each person you oversee, everyone for Top Management, the people
// below them for a manager. Whoever has overdue work comes first, then whoever has the most open. A
// card opens their own KPI page (/kpi/{id}), which links on to their work on the main page. The
// dashboard (dash) brings only the send-back flags here; the deadlines have their own page.
// Done work and hours are counted over the chosen period; open, in review and overdue are about now.
// Top Management can switch to the Ranking (?view=rank), the same page with the same top.
export type KpiView =
  | { kind: "people"; people: TeamCard[]; dash: Dashboard | null; period: TeamPeriod }
  | ({ kind: "rank" } & RankingProps);

export function KpiScreen({ me, bell, view, at }: { me: Me; bell: Bell | null; view: KpiView; at: string }) {
  const cards = view.kind === "people" ? view : null;
  const live = useLive(cards?.dash ?? null, at, !!cards); // the cards and their flags, kept fresh
  const top = me.role === "top_management";
  const router = useRouter();
  const [switching, start] = useTransition();
  const [tab, setTab] = useOptimistic(view.kind); // the tab tapped, while its page loads
  const [q, setQ] = useState(""); // the top bar's search narrows the cards
  const sorted = [...(cards?.people ?? [])].sort((a, b) => b.overdue - a.overdue || b.open_assigned - a.open_assigned);
  const shown = sorted.filter((p) => matches(q, p.full_name, ROLE[p.role]));
  const narrow = { noun: ["person", "people"] as [string, string], value: q, onChange: setQ, found: shown.length };
  return (
    <>
      <TopBar me={me} bell={bell} onLive={cards ? live.onLive : undefined} narrow={cards ? narrow : undefined} />
      <main className="mx-auto flex w-full max-w-[1440px] flex-col gap-6 px-3 pb-14 pt-6 sm:px-4 lg:px-6">
        <div className="flex items-start gap-5">
          <div className="min-w-0 flex-1">
            <h1 className="text-24 font-medium">KPI</h1>
            {/* Ink, not ink-2: this sits on the grey canvas, where ink-2 falls under 4.5:1. */}
            <p className="text-15 text-ink">
              {cards
                ? `${top ? "Everyone’s" : "Your team’s"} work ${cards.period.on}. Open a person for their full KPI page.`
                : `Everyone with ${MIN_FINISHED} or more finished tasks, ranked by a score out of 100 from the numbers on their KPI pages. Open a person for theirs.`}
            </p>
          </div>
          <BackCrumb end href="/" label="Tasks" />
        </div>

        {/* Top Management only. Each view has its own period, so switching starts each at its default. */}
        {top && (
          <div className="flex items-center gap-4">
            <Tabs<KpiView["kind"]>
              id="kpi-view"
              value={tab}
              onChange={(v) =>
                v !== view.kind &&
                start(() => {
                  setTab(v);
                  router.push(v === "rank" ? "/kpi?view=rank" : "/kpi", { scroll: false });
                })
              }
              tabs={[
                { value: "people", label: "People" },
                { value: "rank", label: "Ranking" },
              ]}
              className="w-full sm:w-[320px]"
            />
            <span aria-live="polite" className="shrink-0 text-15 text-ink">
              {switching ? "Loading…" : ""}
            </span>
          </div>
        )}

        {/* The other view never makes the page jump. */}
        <Steady on={view.kind} className="flex flex-col gap-6">
          {view.kind === "people" ? (
            <Cards period={view.period} top={top} q={q} onClear={() => setQ("")} any={sorted.length > 0} shown={shown} flags={live.dash?.review_flags} />
          ) : (
            <Ranking me={me} {...view} />
          )}
        </Steady>
      </main>
    </>
  );
}

// The people cards, narrowed by the top bar's search (any: there's someone to narrow).
function Cards({
  period,
  top,
  q,
  onClear,
  any,
  shown,
  flags,
}: {
  period: TeamPeriod;
  top: boolean;
  q: string;
  onClear: () => void;
  any: boolean;
  shown: TeamCard[];
  flags?: ReviewFlag[];
}) {
  return (
    <>
      {/* Keyed by the period on screen: Back and Forward bring a new one, and the buttons follow it. */}
      <PeriodPicker key={period.p} period={period} />
      <Narrowed q={q} onClear={onClear} />

      {shown.length ? (
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-3 xl:grid-cols-4">
          {shown.map((p) => (
            <PersonCard key={p.id} p={p} period={period} flag={flags?.find((f) => f.person_id === p.id)} />
          ))}
        </ul>
      ) : (
        <div className="rounded-card bg-white/90 p-8 text-center shadow-solid">
          <p className="text-15">
            {any ? (
              <span className="text-ink">No one matches “{q.trim()}”.</span>
            ) : top ? (
              <>
                <span className="text-ink">No one else is on the team yet.</span>{" "}
                <Link href="/team" className="text-ink-2 underline underline-offset-2">
                  Invite people on the Team page.
                </Link>
              </>
            ) : (
              <>
                <span className="text-ink">No one reports to you yet.</span>{" "}
                <span className="text-ink-2">When Top Management adds people to your team, their work shows here.</span>
              </>
            )}
          </p>
        </div>
      )}
    </>
  );
}

// Week, Month or Year, and which month or year — the same look as the person KPI page's period bar.
// Choosing one puts it in the address, so a reload or a shared link shows the same thing.
function PeriodPicker({ period }: { period: TeamPeriod }) {
  const router = useRouter();
  const [loading, start] = useTransition();
  const [kind, setKind] = useState(period.kind);
  const go = (p: string) => start(() => router.push(`/kpi?p=${p}`, { scroll: false }));
  const month = period.kind === "month" ? period.p : period.months[0][0];
  const year = period.kind === "year" ? period.p : period.years[0][0];
  return (
    <section aria-label="Period" className="flex flex-col gap-3 rounded-panel bg-white/90 p-4 shadow-solid sm:p-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:gap-4">
        <div className="min-w-0 max-w-[360px] flex-1">
          <Segmented<TeamPeriod["kind"]>
            legend="Period"
            name="period"
            value={kind}
            options={[
              { value: "week", label: "Week" },
              { value: "month", label: "Month" },
              { value: "year", label: "Year" },
            ]}
            onChange={(v) => {
              setKind(v);
              go(v === "week" ? "week" : v === "month" ? month : year);
            }}
          />
        </div>
        {kind === "month" && <Choice label="Month" value={month} options={period.months} onChange={go} />}
        {kind === "year" && <Choice label="Year" value={year} options={period.years} onChange={go} />}
      </div>
      <p className="text-15 text-ink" aria-live="polite">
        {period.span} · Counts the tasks you can see{loading ? " · Loading…" : ""}
      </p>
    </section>
  );
}

// A labelled native select: phones get their own picker, keyboards work as usual.
function Choice({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: [string, string][];
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1.5 sm:w-[200px]">
      <label htmlFor={id} className={labelText}>
        {label}
      </label>
      <span className="relative">
        <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className={cn(field, "h-12 appearance-none rounded-field pr-10")}>
          {options.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
        <ChevronDown className="pointer-events-none absolute right-3.5 top-1/2 size-4 -translate-y-1/2 text-ink" strokeWidth={1.5} aria-hidden />
      </span>
    </div>
  );
}

// The name is the link, stretched over the whole card, so the card opens with one tap while
// screen readers still read the numbers on their own. It covers the card, so nothing on it can show a
// tooltip: the flag's figures are written out, and named in the link too.
function PersonCard({ p, period, flag }: { p: TeamCard; period: TeamPeriod; flag?: ReviewFlag }) {
  const away = p.away_until && p.away_until >= today();
  const total = p.open_assigned + p.done_7d;
  const rates = flag && `${flag.sent_back_pct}% against a typical ${flag.typical_pct}%`;
  return (
    <li className="lift relative flex flex-col gap-4 rounded-card bg-white/90 p-4 shadow-solid has-[:focus-visible]:outline-1 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ink-2 sm:p-5">
      <div className="flex items-center gap-3">
        <Avatar person={p} size={44} className="text-13" />
        <div className="min-w-0 flex-1">
          <h2 className="break-words text-16 font-medium text-ink">
            <Link
              href={`/kpi/${p.id}`}
              aria-label={`${p.full_name}: ${p.open_assigned} open, ${p.overdue} overdue${rates ? `, sends work back often (${rates})` : ""}`}
              className="outline-none after:absolute after:inset-0 after:rounded-card"
            >
              {p.full_name}
            </Link>
          </h2>
          <p className="text-13 text-ink-2">{ROLE[p.role]}</p>
        </div>
      </div>

      {(away || p.running || flag || !p.joined_at) && (
        <p className="-mt-1 flex flex-wrap gap-2">
          {!p.joined_at && (
            <Badge tone="yellow" className="h-6 px-2.5 text-12">
              Invited
            </Badge>
          )}
          {away && (
            <Badge tone="neutral" className="h-6 px-2.5 text-12">
              On leave until {untilLabel(p.away_until!)}
            </Badge>
          )}
          {/* The running-timer mark from TaskMeta. */}
          {p.running && (
            <span className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full bg-ink px-2.5 text-12 text-white">
              <Timer className="size-3.5" strokeWidth={1.5} aria-hidden />
              Timer on
            </span>
          )}
          {/* A reviewer who sends work back far more often than the others (KPI #25), the figures beside it. */}
          {rates && (
            <>
              <Badge tone="pink" className="h-6 px-2.5 text-12">
                <Flag className="size-3.5" strokeWidth={1.5} aria-hidden />
                Sends work back often
              </Badge>
              <span className="self-center text-12 tabular-nums text-pink-label">{rates}</span>
            </>
          )}
        </p>
      )}

      <dl className="grid grid-cols-2 gap-2">
        <Stat label="Open" value={p.open_assigned} note={p.in_review > 0 ? `${p.in_review} in review` : undefined} />
        <Stat label={`Done ${period.tile}`} value={p.done_7d} />
        <Stat label="Overdue" value={p.overdue} alert={p.overdue > 0} />
        <Stat label={`Hours ${period.tile}`} value={hours(p.minutes_7d)} />
      </dl>

      {/* What they've logged on their open tasks, against the time planned for them there. */}
      {p.planned_open_min > 0 && (
        <p className="flex flex-wrap items-baseline gap-x-2 text-13">
          <span className="text-ink-2">
            Logged <span className="tabular-nums text-ink">{hours(p.spent_open_min)}</span> of{" "}
            <span className="tabular-nums text-ink">{hours(p.planned_open_min)}</span> planned on open tasks
          </span>
          {p.spent_open_min > p.planned_open_min && (
            <span className="text-pink-label">over by {hours(p.spent_open_min - p.planned_open_min)}</span>
          )}
        </p>
      )}

      {/* Done in the period against everything open or done in it; at the foot, so bars line up
          across a row. */}
      {total > 0 && (
        <div className="mt-auto flex items-center gap-3">
          <span aria-hidden className="h-1.5 flex-1 overflow-hidden rounded-full bg-tray">
            <span className="block h-full rounded-full bg-green" style={{ width: `${(p.done_7d / total) * 100}%` }} />
          </span>
          <span className="shrink-0 text-12 tabular-nums text-ink-2">
            {p.done_7d} of {total} done
          </span>
        </div>
      )}
    </li>
  );
}

// One labelled number. Overdue work turns its tile pink.
function Stat({ label, value, note, alert = false }: { label: string; value: number | string; note?: string; alert?: boolean }) {
  return (
    <div className={cn("flex flex-col rounded-field px-3 py-2.5", alert ? "bg-pink-tint" : "bg-field")}>
      <dt className={cn("text-13", alert ? "text-pink-label" : "text-ink-2")}>{label}</dt>
      <dd className={cn("text-22 font-medium tabular-nums", alert ? "text-pink-strong" : "text-ink")}>{value}</dd>
      {note && <dd className="text-12 text-yellow-label">{note}</dd>}
    </div>
  );
}

// The Ranking ----------------------------------------------------------------------------------------
// Top Management only (app/(app)/kpi/page.tsx reads it for no one else): everyone's score out of 100,
// from the numbers on their own KPI page, within the group they're compared with (lib/rank.ts). The
// period is the person KPI page's, the comparison is chosen here, and both stay in the address.

export type RankingProps = { entries: Entry[]; period: Period; by: By; team: string | null };

const PANEL = "flex min-w-0 flex-col gap-4 rounded-panel bg-white/90 p-5 shadow-solid sm:p-6";
const H2 = "text-18 font-medium text-ink";
const NOTE = "text-13 text-ink-2";
const TIER: Record<Role, string> = { top_management: "Top Management", manager: "Managers", employee: "Employees" };
const PART: Record<PartKey, string> = { onTime: "On time", firstTime: "Right first time", work: "Work finished", quick: "Quick to respond" };
const PARTS = Object.keys(PART_WEIGHT) as PartKey[];
const PRIORITIES = Object.keys(PRIORITY) as Priority[]; // Critical first
// "Critical 8, High 4, Medium 2, Low 1", as on the person KPI page.
const WEIGHTS = PRIORITIES.map((p) => `${PRIORITY[p].label} ${WEIGHT[p]}`).join(", ");
const place = (e: Entry) => e.layer ?? ROLE[e.role];
const share = (s: number) => `${Math.round(s * 100)}%`;
const tenth = (x: number) => String(Math.round(x * 10) / 10);

function Ranking({ me, entries, period, by: askedBy, team: askedTeam }: RankingProps & { me: Me }) {
  const teams = teamsOf(entries);
  const [by, setBy] = useState(askedBy);
  // A team asked for in the address, or yours, or the first.
  const [team, setTeam] = useState<string | null>(() => (teams.find((t) => t.id === askedTeam) ?? teams.find((t) => t.id === me.id) ?? teams[0])?.id ?? null);
  const periodQuery = period.key === "custom" ? `from=${period.from}&to=${period.to}` : `p=${period.key}`;
  const groupQuery = (b: By, t: string | null) => `view=rank${b === "level" ? "" : `&by=${b}`}${b === "team" && t ? `&team=${t}` : ""}`;
  // The scores are already here: another comparison only changes the address, not the page.
  const choose = (b: By, t: string | null) => {
    setBy(b);
    setTeam(t);
    history.replaceState(null, "", `/kpi?${groupQuery(b, t)}&${periodQuery}`); // null: Next keeps step
  };
  const groups = groupsOf(entries, by, team).map((g) => ({ ...g, ...rankGroup(g.entries) }));
  const waiting = groups.flatMap((g) => g.waiting);
  const title = (key: string) =>
    by === "company" ? "Whole company" : by === "team" ? `${teams.find((t) => t.id === key)?.full_name ?? "Their"}’s team` : TIER[key as Role];
  const kpiHref = (id: string) => `/kpi/${id}?${periodQuery}`;
  return (
    <>
      {/* Keyed by the period on screen: Back and Forward bring a new one, and the choice follows it. */}
      <KpiPeriod key={`${period.key} ${period.from} ${period.to}`} href={`/kpi?${groupQuery(by, team)}&`} period={period} />
      <section aria-label="Compared with" className="flex flex-col gap-3 rounded-panel bg-white/90 p-4 shadow-solid sm:flex-row sm:items-end sm:gap-4 sm:p-5">
        <div className="min-w-0 max-w-[480px] flex-1">
          <Segmented<By>
            legend="Compare with"
            name="compare"
            value={by}
            options={[
              { value: "level", label: "Same level" },
              { value: "company", label: "Whole company" },
              { value: "team", label: "Same team" },
            ]}
            onChange={(b) => choose(b, team)}
          />
        </div>
        {by === "team" && team && (
          <Choice label="Whose team" value={team} options={teams.map((t) => [t.id, `${t.full_name} (${t.n})`])} onChange={(t) => choose("team", t)} />
        )}
      </section>

      {/* Another comparison never makes the page jump. */}
      <Steady on={`${by} ${team}`} className="flex flex-col gap-6">
        {groups.map((g) => (
          <RankList key={g.key} id={`rank-${g.key}`} title={title(g.key)} ranked={g.ranked} waiting={g.waiting.length} kpiHref={kpiHref} />
        ))}
        {!groups.length && (
          <div className="rounded-card bg-white/90 p-8 text-center shadow-solid">
            <p className="text-15 text-ink">{by === "team" ? "No one reports to a manager yet." : "No one is on the team yet."}</p>
          </div>
        )}
        {waiting.length > 0 && <NotRanked waiting={waiting} kpiHref={kpiHref} />}
      </Steady>

      <HowWorkedOut title="How the rank is worked out" rules={RANK_RULES} />
    </>
  );
}

// One group, ranked: a table on computers, a card each on phones and tablets. A row opens how its
// score is worked out.
function RankList({ id, title, ranked, waiting, kpiHref }: { id: string; title: string; ranked: Ranked[]; waiting: number; kpiHref: (id: string) => string }) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (pid: string) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(pid)) n.delete(pid);
      else n.add(pid);
      return n;
    });
  const head = "h-11 px-3 text-left text-13 font-normal text-ink-2 first:pl-5 last:pr-5";
  const cell = "px-3 py-3 align-top first:pl-5 last:pr-5";
  return (
    <section aria-labelledby={id} className={cn(PANEL, "px-0 sm:px-0")}>
      <h2 id={id} className={cn(H2, "px-5 sm:px-6")}>
        {title} <span className="text-ink-2">{ranked.length} ranked</span>
      </h2>
      {!ranked.length ? (
        <p className="px-5 text-15 text-ink sm:px-6">
          No one here has finished {MIN_FINISHED} tasks in this period yet{waiting ? "; they’re under Not ranked yet." : "."}
        </p>
      ) : (
        <>
          {/* Phones and tablets: a card each. */}
          <ul className="grid grid-cols-1 gap-3 px-3 md:grid-cols-2 lg:hidden">
            {ranked.map((r) => {
              const pid = r.entry.person.id;
              return (
                <li key={pid} className="flex min-w-0 flex-col gap-3 rounded-card bg-field p-4">
                  <div className="flex items-center gap-3">
                    <span className="shrink-0 text-18 font-medium tabular-nums text-ink">#{r.rank}</span>
                    <Avatar person={r.entry.person} size={40} className="text-13" />
                    <div className="min-w-0 flex-1">
                      <Link href={kpiHref(pid)} className="break-words text-15 font-medium text-ink underline-offset-2 hover:underline">
                        {r.entry.person.full_name}
                      </Link>
                      <p className={NOTE}>{place(r.entry)}</p>
                    </div>
                    <p className="flex shrink-0 flex-col items-end">
                      <span className="text-24 font-medium tabular-nums text-ink">{r.shown}</span>
                      <span className={NOTE}>score</span>
                    </p>
                  </div>
                  <dl className="grid grid-cols-2 gap-x-3 gap-y-2.5">
                    {PARTS.map((k) => {
                      const c = cellOf(k, r);
                      return (
                        <div key={k} className="flex min-w-0 flex-col">
                          <dt className={NOTE}>{PART[k]}</dt>
                          <dd className="text-15 font-medium tabular-nums text-ink">{c.value}</dd>
                          <dd className={NOTE}>{c.note}</dd>
                        </div>
                      );
                    })}
                  </dl>
                  <button
                    type="button"
                    aria-expanded={open.has(pid)}
                    aria-controls={`m-${id}-${pid}`}
                    onClick={() => toggle(pid)}
                    className="press inline-flex items-center gap-1 self-start rounded-full text-14 text-ink"
                  >
                    {open.has(pid) ? "Hide how it’s worked out" : "How it’s worked out"}
                    <ChevronDown className={cn("size-4 transition-transform", open.has(pid) && "rotate-180")} strokeWidth={1.5} aria-hidden />
                  </button>
                  {open.has(pid) && <Breakdown id={`m-${id}-${pid}`} r={r} />}
                </li>
              );
            })}
          </ul>
          {/* Computers: a table; a row's button opens how its score is worked out, below it. */}
          <table className="w-full table-fixed max-lg:hidden">
            <thead>
              <tr className="border-b border-line">
                <th scope="col" className={cn(head, "w-[76px]")}>
                  Rank
                </th>
                <th scope="col" className={head}>
                  Person
                </th>
                <th scope="col" className={cn(head, "w-[84px]")}>
                  Score
                </th>
                {PARTS.map((k) => (
                  <th key={k} scope="col" className={cn(head, "w-[156px] xl:w-[184px]")}>
                    {PART[k]} <span className="tabular-nums">{PART_WEIGHT[k]}%</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ranked.map((r) => {
                const pid = r.entry.person.id;
                return [
                  <tr key={pid} className="border-b border-line last:border-0">
                    <td className={cn(cell, "text-18 font-medium tabular-nums text-ink")}>#{r.rank}</td>
                    <td className={cell}>
                      <div className="flex items-start gap-2">
                        <button
                          type="button"
                          aria-expanded={open.has(pid)}
                          aria-controls={`t-${id}-${pid}`}
                          aria-label={`${open.has(pid) ? "Hide" : "Show"} how ${r.entry.person.full_name}’s score is worked out`}
                          onClick={() => toggle(pid)}
                          className="press -ml-1 mt-1 grid size-7 shrink-0 place-items-center rounded-full text-ink-2 hover:bg-tray hover:text-ink"
                        >
                          <ChevronDown className={cn("size-4 transition-transform", open.has(pid) && "rotate-180")} strokeWidth={1.5} aria-hidden />
                        </button>
                        <Avatar person={r.entry.person} size={36} className="text-12" />
                        <div className="min-w-0">
                          <Link href={kpiHref(pid)} className="line-clamp-2 break-words text-15 text-ink underline-offset-2 hover:underline">
                            {r.entry.person.full_name}
                          </Link>
                          <span className={cn(NOTE, "block")}>{place(r.entry)}</span>
                        </div>
                      </div>
                    </td>
                    <td className={cn(cell, "text-22 font-medium tabular-nums text-ink")}>{r.shown}</td>
                    {PARTS.map((k) => {
                      const c = cellOf(k, r);
                      return (
                        <td key={k} className={cell}>
                          <span className="block text-15 tabular-nums text-ink">{c.value}</span>
                          <span className={cn(NOTE, "block")}>{c.note}</span>
                        </td>
                      );
                    })}
                  </tr>,
                  open.has(pid) && (
                    <tr key={`${pid}-how`} className="border-b border-line bg-field/60">
                      <td colSpan={3 + PARTS.length} className="px-5 py-4 sm:pl-[88px]">
                        <Breakdown id={`t-${id}-${pid}`} r={r} />
                      </td>
                    </tr>
                  ),
                ];
              })}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}

// A part in a row: its value, and what it is made of.
function cellOf(k: PartKey, r: Ranked): { value: string; note: string } {
  const e = r.entry;
  const v = r.parts[k].value;
  if (k === "onTime") return v === null ? { value: "—", note: "No deadlines" } : { value: `${v}%`, note: `${e.onTime.n} of ${e.onTime.of} on time` };
  if (k === "firstTime") return v === null ? { value: "—", note: "None reviewed" } : { value: `${v}%`, note: `${e.firstTime.n} of ${e.firstTime.of} first time` };
  if (k === "work") return { value: v === null ? "—" : `Ahead of ${v}%`, note: `${plural(e.finished, "task")}, weighing ${e.work.weight}` };
  return { value: v === null ? "—" : `Ahead of ${v}%`, note: speedOf(e) || "No times yet" };
}
// "Got it in 25 min · updates in 2h"
const speedOf = (e: Entry) =>
  [
    e.gotIt.median !== null && `Got it in ${span(e.gotIt.median)}`,
    e.updates.asked > 0 && (e.updates.answered ? `updates in ${span(e.updates.median!)}` : "updates not answered"),
  ]
    .filter(Boolean)
    .join(" · ");

// How one score is worked out: each part's value in words, its points and weight, then the sum.
function Breakdown({ id, r }: { id: string; r: Ranked }) {
  const e = r.entry;
  const used = PARTS.filter((k) => r.parts[k].value !== null);
  const out = PARTS.filter((k) => r.parts[k].value === null);
  return (
    <div id={id} className="flex max-w-[920px] flex-col gap-3">
      <h3 className="text-15 font-medium text-ink">How {firstName(e.person.full_name)}’s score is worked out</h3>
      <dl className="flex flex-col gap-2.5">
        {PARTS.map((k) => {
          const p = r.parts[k];
          return (
            <div key={k} className="grid gap-x-4 gap-y-0.5 sm:grid-cols-[150px_minmax(0,1fr)_auto]">
              <dt className="text-14 font-medium text-ink">{PART[k]}</dt>
              <dd className="text-14 text-ink-2">{whyOf(k, r)}</dd>
              <dd className="text-14 tabular-nums text-ink sm:text-right">
                {p.value === null ? "Left out" : `${p.value} points × ${share(p.share)} = ${tenth(p.points)}`}
              </dd>
            </div>
          );
        })}
      </dl>
      {out.length > 0 && (
        <p className={NOTE}>
          {out.map((k) => `${PART[k]} (${PART_WEIGHT[k]}%)`).join(" and ")} had nothing to go on, so the other parts share {out.length > 1 ? "their" : "its"} weight:{" "}
          {used.map((k) => `${PART[k].toLowerCase()} ${PART_WEIGHT[k]}% becomes ${share(r.parts[k].share)}`).join(", ")}.
        </p>
      )}
      <p className="text-14 tabular-nums text-ink">
        Score: {used.map((k) => tenth(r.parts[k].points)).join(" + ")} = {tenth(r.score)}, shown as <span className="font-medium">{r.shown}</span>.
      </p>
    </div>
  );
}

// A part's value in plain words.
function whyOf(k: PartKey, r: Ranked) {
  const e = r.entry;
  const v = r.parts[k].value;
  if (k === "onTime")
    return v === null
      ? "None of their finished tasks had a deadline."
      : `${e.onTime.n} of ${e.onTime.of} finished tasks with a deadline handed in on or before it: ${v}%.`;
  if (k === "firstTime")
    return v === null
      ? "None of their finished tasks went through a review."
      : `${e.firstTime.n} of ${e.firstTime.of} reviewed tasks approved without being sent back or reopened: ${v}%.`;
  if (k === "work") {
    const mix = PRIORITIES.filter((p) => e.work.by[p]).map((p) => `${e.work.by[p]} ${PRIORITY[p].label}`).join(", ");
    const made = `${plural(e.finished, "finished task")} weighing ${e.work.weight} (${mix})`;
    return v === null ? `${made}; no one else here to compare with.` : `${made}: ahead of ${v}% of the ${plural(r.others, "other")}.`;
  }
  const seen = e.gotIt.median !== null && r.quick.gotIt !== null && `Saw new work within ${span(e.gotIt.median)}: ahead of ${Math.round(r.quick.gotIt)}%`;
  const asked =
    r.quick.updates !== null &&
    (e.updates.answered
      ? `answered asks for an update within ${span(e.updates.median!)}: ahead of ${Math.round(r.quick.updates)}%`
      : `didn’t answer ${plural(e.updates.asked, "ask")} for an update within a day: ahead of ${Math.round(r.quick.updates)}%`);
  if (seen && asked) return `${seen}; ${asked}. The two averaged: ${v}.`;
  if (seen) return `${seen}.${e.updates.asked ? "" : " Nobody asked them for an update."}`;
  if (asked) return `${asked[0].toUpperCase()}${asked.slice(1)}.`;
  return "No Got it or update times to compare with the others yet.";
}

// The people in the groups shown who can't be ranked yet, and why.
function NotRanked({ waiting, kpiHref }: { waiting: Waiting[]; kpiHref: (id: string) => string }) {
  return (
    <section aria-labelledby="not-ranked" className={PANEL}>
      <div className="flex flex-col gap-1">
        <h2 id="not-ranked" className={H2}>
          Not ranked yet <span className="text-ink-2">{waiting.length}</span>
        </h2>
        <p className={NOTE}>A rank needs {MIN_FINISHED} or more tasks finished in the period.</p>
      </div>
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {waiting.map(({ entry: e, reason }) => (
          <li key={e.person.id} className="flex min-w-0 items-center gap-3 rounded-card bg-field p-3">
            <Avatar person={e.person} size={36} className="text-12" />
            <div className="min-w-0">
              <Link href={kpiHref(e.person.id)} className="break-words text-15 text-ink underline-offset-2 hover:underline">
                {e.person.full_name}
              </Link>
              <p className={NOTE}>{place(e)}</p>
              <p className="text-13 text-ink">{`${reason[0].toUpperCase()}${reason.slice(1)}`}</p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

const RANK_RULES: [string, string][] = [
  ["Who is ranked", `Everyone on the team who finished ${MIN_FINISHED} or more tasks in the period. Anyone with fewer is under Not ranked yet, with how many they finished. People who have left aren’t included.`],
  ["Compared with", "Same level: Top Management with Top Management, managers with managers, employees with employees, each ranked on its own. Whole company: everyone together. Same team: the people who report to the same manager, without the manager. Work finished, quick to respond and the rank all depend on who else is in the group."],
  ["The score", `Out of 100, from four parts, each out of 100: on time counts ${PART_WEIGHT.onTime}%, right first time ${PART_WEIGHT.firstTime}%, work finished ${PART_WEIGHT.work}% and quick to respond ${PART_WEIGHT.quick}%. A part with nothing to go on (none of their tasks was reviewed, say) is left out and the others share its weight, so nobody loses points for it.`],
  ["On time", "Of their finished tasks with a deadline, the share handed in on or before the final deadline, exactly as on their KPI page: waiting for review never counts against them, and leave after the deadline is left out the same way."],
  ["Right first time", "Of their finished tasks that went through a review, the share approved without being sent back or reopened."],
  ["Work finished", `Each finished task counts by its priority: ${WEIGHTS}. The points are the share of the others in the group who finished less: ahead of everyone is 100, behind everyone is 0, and a tie counts as half.`],
  ["Quick to respond", "How fast they typically saw new work (tapped Got it or opened it), and how fast they typically answered an ask for an update. Each is compared with the others in the group the same way, faster scoring higher, and the two are averaged. With no asks for an update, it’s Got it alone. An ask not answered within a day counts as slower than any answer."],
  ["The rank", "Highest score first. People on the same whole-number score share a rank, and the next one skips: two at #1, then #3."],
  ["Left out on purpose", "Hours logged and messages written. They say how much someone logs or talks, not how well the work went."],
  ["The period", "As on the KPI pages: company days (India time), both ends included, counting the tasks you can see. A name opens that person’s KPI page for the same period."],
];
