// The KPI page's Ranking (Top Management only, the owner, 29 Oct 2026): a score out of 100 for each
// person, from the numbers on their own KPI page (computeKpis in lib/kpi.ts, never worked out again),
// ranked within the group they're compared with. Pure functions, no React; checked by
// design/kpi/rank-check.ts.
//
// The four parts, each 0–100, over F (their tasks finished in the period, as lib/kpi.ts defines it):
//   On time            #3: handed in on or before the final deadline, of F with a deadline
//   Right first time   #13: approved without a send-back or reopen, of F that went through a review
//   Work finished      Σ WEIGHT[priority] over F, as the share of the others in the group below them
//   Quick to respond   #9 (typically saw new work within) and #18 (typically answered an update ask
//                      within), each as the share of the others in the group slower than them, averaged
// A part with nothing to go on is left out and the others share its weight. Hours and messages are
// left out on purpose: they say how much someone logs or talks, not how the work went.
import { computeKpis, plural, WEIGHT } from "./kpi";
import type { KpiData, Person, Priority, Role } from "./types";

export type PartKey = "onTime" | "firstTime" | "work" | "quick";
export const PART_WEIGHT: Record<PartKey, number> = { onTime: 40, firstTime: 25, work: 20, quick: 15 };
export const MIN_FINISHED = 5; // fewer finished tasks in the period: not ranked yet

// One person's facts for the rank, from their KPI page's numbers. Small and plain, so the page sends
// these to the browser rather than everyone's tasks.
export type Entry = {
  person: Person;
  role: Role;
  layer: string | null;
  manager: { id: string; full_name: string } | null;
  finished: number; // F
  onTime: { n: number; of: number; pct: number | null }; // #3, the final deadline
  firstTime: { n: number; of: number; pct: number | null }; // #13
  work: { weight: number; by: Record<Priority, number> }; // Σ WEIGHT over F, and how many of each priority
  gotIt: { median: number | null; n: number }; // #9, ms
  updates: { asked: number; answered: number; median: number | null }; // #18: answered within a day, ms
};

export function entryOf(data: KpiData): Entry {
  const k = computeKpis(data);
  const by: Record<Priority, number> = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const r of k.rows) if (r.finished) by[r.f.t.priority]++; // the rows marked finished are F
  const p = data.person;
  return {
    person: { id: p.id, full_name: p.full_name, avatar_url: p.avatar_url ?? null },
    role: p.role,
    layer: p.layer,
    manager: p.manager,
    finished: k.finished,
    onTime: { n: k.split.final.onTime, of: k.split.final.withDue, pct: k.split.final.pct },
    firstTime: k.quality.firstTime,
    work: { weight: (Object.keys(by) as Priority[]).reduce((s, x) => s + by[x] * WEIGHT[x], 0), by },
    gotIt: { median: k.speed.gotIt.median, n: k.speed.gotIt.n },
    updates: k.updates,
  };
}

// The share of the others in `group` below x, ties counting half, 0–100: ahead of everyone is 100,
// behind everyone 0. `group` holds x itself once. Null with no one else to compare with.
export function percentile(x: number, group: number[]) {
  const others = group.length - 1;
  if (others < 1) return null;
  const below = group.filter((v) => v < x).length;
  const tied = group.filter((v) => v === x).length - 1;
  return (100 * (below + tied / 2)) / others;
}

// #18 for the comparison: their typical answer, or, asked but never answered within a day, slower
// than any answer. Null: nobody asked them.
const answerTime = (e: Entry) => (!e.updates.asked ? null : e.updates.answered ? e.updates.median! : Infinity);

// value: 0–100, null with nothing to go on; share: its part of the score (0–1), the weights
// re-normalised over the parts with a value; points: value × share.
export type Part = { value: number | null; share: number; points: number };
export type Ranked = {
  entry: Entry;
  parts: Record<PartKey, Part>;
  quick: { gotIt: number | null; updates: number | null }; // the two halves of Quick to respond, 0–100
  others: number; // the others ranked in the group
  score: number; // exact; shown rounded
  shown: number;
  rank: number; // equal shown scores share one
};
export type Waiting = { entry: Entry; reason: string };

// Ranks one group: those with MIN_FINISHED or more finished tasks, compared with each other; the rest
// wait, with why.
export function rankGroup(entries: Entry[]): { ranked: Ranked[]; waiting: Waiting[] } {
  const ok = entries.filter((e) => e.finished >= MIN_FINISHED);
  const waiting: Waiting[] = entries
    .filter((e) => e.finished < MIN_FINISHED)
    .map((e) => ({ entry: e, reason: `${plural(e.finished, "finished task")}; ${MIN_FINISHED} needed` }));
  const works = ok.map((e) => e.work.weight);
  // Faster is higher: compared as minus the time.
  const seen = ok.flatMap((e) => (e.gotIt.median === null ? [] : [-e.gotIt.median]));
  const answers = ok.flatMap((e) => (answerTime(e) === null ? [] : [-answerTime(e)!]));
  const ranked: Ranked[] = [];
  for (const e of ok) {
    const gotIt = e.gotIt.median === null ? null : percentile(-e.gotIt.median, seen);
    const updates = answerTime(e) === null ? null : percentile(-answerTime(e)!, answers);
    const halves = [gotIt, updates].filter((v) => v !== null);
    const work = percentile(e.work.weight, works);
    const values: Record<PartKey, number | null> = {
      onTime: e.onTime.pct,
      firstTime: e.firstTime.pct,
      work: work === null ? null : Math.round(work),
      quick: halves.length ? Math.round(halves.reduce((s, v) => s + v, 0) / halves.length) : null,
    };
    const keys = Object.keys(PART_WEIGHT) as PartKey[];
    const total = keys.reduce((s, k) => s + (values[k] === null ? 0 : PART_WEIGHT[k]), 0);
    if (!total) {
      waiting.push({ entry: e, reason: "nothing to score yet: no deadlines, no reviews and no one to compare with" });
      continue;
    }
    const parts = Object.fromEntries(
      keys.map((k) => {
        const share = values[k] === null ? 0 : PART_WEIGHT[k] / total;
        return [k, { value: values[k], share, points: (values[k] ?? 0) * share }];
      }),
    ) as Record<PartKey, Part>;
    const score = keys.reduce((s, k) => s + parts[k].points, 0);
    ranked.push({ entry: e, parts, quick: { gotIt, updates }, others: ok.length - 1, score, shown: Math.round(score), rank: 0 });
  }
  ranked.sort((a, b) => b.shown - a.shown || a.entry.person.full_name.localeCompare(b.entry.person.full_name));
  // ponytail: O(n²), fine for a company's people
  for (const r of ranked) r.rank = 1 + ranked.filter((x) => x.shown > r.shown).length;
  return { ranked, waiting };
}

// Compared with: their own level (each tier ranked on its own), the whole company, or one manager's
// direct reports.
export type By = "level" | "company" | "team";
export const byOf = (v: string | undefined): By => (v === "company" || v === "team" ? v : "level");
export const TIERS: Role[] = ["top_management", "manager", "employee"];

// key: the tier, "company", or the manager's id.
export function groupsOf(entries: Entry[], by: By, team: string | null): { key: string; entries: Entry[] }[] {
  if (by === "company") return [{ key: "company", entries }];
  if (by === "team") return team ? [{ key: team, entries: entries.filter((e) => e.manager?.id === team) }] : [];
  return TIERS.map((r) => ({ key: r, entries: entries.filter((e) => e.role === r) })).filter((g) => g.entries.length);
}

// Everyone someone reports to, by name, with how many report to them.
export function teamsOf(entries: Entry[]) {
  const m = new Map<string, { id: string; full_name: string; n: number }>();
  for (const e of entries) if (e.manager) m.set(e.manager.id, { ...e.manager, n: (m.get(e.manager.id)?.n ?? 0) + 1 });
  return [...m.values()].sort((a, b) => a.full_name.localeCompare(b.full_name));
}
