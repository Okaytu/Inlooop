import type { Metadata } from "next";
import { KpiScreen, type TeamPeriod } from "@/components/KpiScreen";
import { TopBar } from "@/components/TopBar";
import { BackCrumb } from "@/components/ui";
import { requireMe } from "@/lib/data/auth";
import { listNotifications } from "@/lib/data/tasks";
import { getRankFacts, getTeamDashboard, listTeamOverview } from "@/lib/data/people";
import { periodOf } from "@/lib/kpi";
import { byOf, entryOf } from "@/lib/rank";
import { addDays, formatDay, formatDayYear, today } from "@/lib/utils";

export const metadata: Metadata = { title: "KPI" };
export const dynamic = "force-dynamic";

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const first = (day: string) => day.slice(0, 7);
const earlier = (a: string, b: string) => (a < b ? a : b);
const yearOf = (day: string) => day.slice(0, 4);

const monthLabel = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
const monthShort = new Intl.DateTimeFormat("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
const named = (f: Intl.DateTimeFormat, month: string) => f.format(new Date(`${month}-01T00:00:00Z`));

// The month n months from "YYYY-MM", and its last company day.
const shiftMonth = (month: string, n: number) => {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
};
const lastDay = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};
// The days a period covers: "20 – 26 Oct 2026", or with the year on both when it straddles one.
const spanOf = (from: string, to: string) =>
  yearOf(from) === yearOf(to) ? `${formatDay(from)} – ${formatDayYear(to)}` : `${formatDayYear(from)} – ${formatDayYear(to)}`;
// A link to a month or year outside the pickers' range still works: it joins the list.
const withChosen = (list: string[], chosen: string) => (list.includes(chosen) ? list : [...list, chosen].sort().reverse());

const MONTHS_BACK = 24;

// ?p=week (the last 7 days, the default), ?p=2026-10 (that month) or ?p=2026 (that year). Anything
// else, or a month or year still to come, is the week. The months on offer are the last 24; the years,
// those they fall in — ponytail: a year of the company's own, read from its first task, when anyone
// wants to look back further than that.
function teamPeriod(p: string | undefined, now: string): TeamPeriod {
  const thisMonth = first(now);
  const back = Array.from({ length: MONTHS_BACK }, (_, i) => shiftMonth(thisMonth, -i));
  const years = [...new Set(back.map(yearOf))];
  const lists = (months: string[], ys: string[]) => ({
    months: months.map((m) => [m, named(monthLabel, m)] as [string, string]),
    years: ys.map((y) => [y, y] as [string, string]),
  });
  if (p && /^\d{4}-(0[1-9]|1[0-2])$/.test(p) && p <= thisMonth)
    return {
      p,
      kind: "month",
      from: `${p}-01`,
      to: earlier(lastDay(p), now),
      on: `in ${named(monthLabel, p)}`,
      tile: `in ${named(monthShort, p)}`,
      span: spanOf(`${p}-01`, earlier(lastDay(p), now)),
      ...lists(withChosen(back, p), years),
    };
  if (p && /^\d{4}$/.test(p) && p <= yearOf(now))
    return {
      p,
      kind: "year",
      from: `${p}-01-01`,
      to: earlier(`${p}-12-31`, now),
      on: `in ${p}`,
      tile: `in ${p}`,
      span: spanOf(`${p}-01-01`, earlier(`${p}-12-31`, now)),
      ...lists(back, withChosen(years, p)),
    };
  return {
    p: "week",
    kind: "week",
    from: addDays(now, -6),
    to: now,
    on: "this week (the last 7 days)",
    tile: "this week",
    span: spanOf(addDays(now, -6), now),
    ...lists(back, years),
  };
}

// A card for each person you oversee (Top Management: everyone; a manager: everyone below them), each
// opening their KPI page, counted over the period in the address. The dashboard is read for its
// send-back flags (#25); without it the cards show, just unflagged. Employees are told the page isn't
// theirs, with the way back to their tasks. Top Management also has the Ranking (?view=rank).
export default async function KpiPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const me = await requireMe();
  if (me.role === "employee")
    return (
      <>
        <TopBar me={me} bell={await listNotifications().catch(() => null)} />
        <main className="mx-auto flex w-full max-w-[1440px] flex-col gap-6 px-3 pb-14 pt-6 sm:px-4 lg:px-6">
          <BackCrumb end href="/" label="Tasks" className="self-end" />
          <div className="rounded-card bg-white/90 p-8 text-center shadow-solid">
            <p className="text-15 text-ink">KPI pages are for managers and Top Management.</p>
          </div>
        </main>
      </>
    );
  const q = await searchParams;
  // The Ranking: everyone's KPI numbers for the person KPI page's period (?p=30|90|365 or ?from&to),
  // scored here so only the facts behind each score reach the browser. Anyone but Top Management who
  // asks for it gets the cards, as before (and getRankFacts gives them nothing).
  if (me.role === "top_management" && one(q.view) === "rank") {
    const period = periodOf({ p: one(q.p), from: one(q.from), to: one(q.to) }, today());
    const [facts, bell] = await Promise.all([getRankFacts(period.from, period.to), listNotifications().catch(() => null)]);
    return (
      <KpiScreen
        me={me}
        bell={bell}
        view={{ kind: "rank", entries: (facts ?? []).map(entryOf), period, by: byOf(one(q.by)), team: one(q.team) ?? null }}
        at={new Date().toISOString()}
      />
    );
  }
  const period = teamPeriod(one(q.p), today());
  const [people, dash, bell] = await Promise.all([
    listTeamOverview(period.from, period.to),
    getTeamDashboard().catch(() => null),
    listNotifications().catch(() => null),
  ]);
  return <KpiScreen me={me} bell={bell} view={{ kind: "people", people, dash, period }} at={new Date().toISOString()} />;
}
