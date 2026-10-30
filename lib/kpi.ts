// Every number on a person's KPI page (/kpi/[id]), worked out from what person_kpis returns
// (supabase/migrations/*_person_kpis.sql): the plan's KPI catalogue, #1–#26, each formula once.
// Pure functions, no React; checked by design/kpi/kpi-check.ts.
//
// Words used here, as in the catalogue:
//   a    when the task was given to them (for a task they gave: when they created it)
//   T    their assignments active in the period (given by the end of it, and open, or finished on or
//        after its start), not counting tasks they gave themselves: those count for hours and
//        messages only
//   F    finished in the period: T approved or closed in it, after it was given to them
//   h    the hand-in: the last "sent for review" at or before it was finished and after the last
//        send-back or reopen; without one, when it was finished. On time is judged by h, so the
//        reviewer's time is never counted against them (D3)
//   d    the due date now; d0 the first one (the first date a due-date change moved away from)
import { REVIEW_TARGET_DAYS } from "./config";
import { HOLIDAYS } from "./holidays";
import type { KpiData, KpiEvent, KpiGiven, KpiTask, Priority } from "./types";
import { addDays, clock, dayOf, daysBetween, formatDay, hours } from "./utils";

export type Mode = "final" | "first"; // compare with the due date now, or the first one
export type Outcome = "early" | "on" | "late" | "none";
export type Tone = "blue" | "pink" | "yellow" | "green" | "neutral"; // the Badge tones in components/ui.tsx

const ms = (iso: string) => Date.parse(iso);
const DAY_MS = 86_400_000;

// What each finished task is worth in the by-priority figure (owner, 24 Oct 2026): a Critical task
// handed in late weighs as much as eight late Low ones. Record, so a new level needs a weight.
export const WEIGHT: Record<Priority, number> = { low: 1, medium: 2, high: 4, critical: 8 };

// Small helpers ------------------------------------------------------------------------------------

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
export const pct = (part: number, whole: number) => (whole ? Math.round((100 * part) / whole) : null);
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const days = (n: number) => plural(n, "day");
// Under 5 there are too few to read much into: "(from only 3 tasks)". None shows "—" instead.
export const few = (n: number, unit = "task") => (n > 0 && n < 5 ? `(from only ${plural(n, unit)})` : "");

// A length of time in plain words: "25 min", "3h 20m", "2.5 days".
export function span(msLong: number) {
  const min = Math.max(0, Math.round(msLong / 60_000));
  if (min < 60) return `${min} min`;
  if (min < 24 * 60) return `${Math.floor(min / 60)}h${min % 60 ? ` ${min % 60}m` : ""}`;
  const d = Math.round(min / 144) / 10;
  return d === 1 ? "1 day" : `${d} days`;
}
// "21 Oct, 10:42 AM", company time.
export const when = (iso: string) => `${formatDay(dayOf(iso))}, ${clock(iso)}`;

// Working days: Monday to Saturday, the company holidays skipped.
const HOLIDAY = new Set(HOLIDAYS.map((h) => h.date));
export const isWorkingDay = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay() !== 0 && !HOLIDAY.has(day);
// The working days after `from`, up to and including `to`: 0 on the same day, 1 on the next working day.
export function workingDaysAfter(from: string, to: string) {
  let n = 0;
  for (let d = addDays(from, 1); d <= to; d = addDays(d, 1)) if (isWorkingDay(d)) n++;
  return n;
}

// The period ---------------------------------------------------------------------------------------

export type PeriodKey = "30" | "90" | "365" | "custom";
// problem: why the link's own period couldn't be shown, in words (this one is shown instead).
export type Period = { key: PeriodKey; from: string; to: string; problem?: string };
const isDay = (s?: string): s is string => {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
// What stops a period of your own (both days included) being shown, in words, or null: the rules
// person_kpis applies (to at the latest today, at most 2 years apart).
export function periodProblem(from: string | undefined, to: string | undefined, today: string) {
  if (!isDay(from) || !isDay(to)) return "a date is missing or isn’t a real one";
  if (from > to) return "the start is after the end";
  if (to > today) return "the end is in the future";
  if (from < `${Number(to.slice(0, 4)) - 2}${to.slice(4)}`) return "it’s longer than 2 years";
  return null;
}
// ?p=30|90|365 (the last 30 days, 90 days or 12 months, today included), or ?from&to. Anything
// else: the last 90 days (or the ?p given beside a bad ?from&to), with the problem in words.
export function periodOf(q: { p?: string; from?: string; to?: string }, today: string): Period {
  const custom = q.from || q.to ? periodProblem(q.from, q.to, today) : null;
  if ((q.from || q.to) && !custom) return { key: "custom", from: q.from!, to: q.to! };
  const key = q.p === "30" || q.p === "365" ? q.p : "90";
  const problem = custom ?? (q.p && q.p !== key ? "it isn’t 30 days, 90 days or 12 months" : null);
  return { key, from: addDays(today, 1 - Number(key)), to: today, ...(problem && { problem }) };
}

// The Mondays of the 12 weeks ending with the week that holds `to` (company days), oldest first.
export function weeksEnding(to: string, n = 12) {
  const monday = addDays(to, -((new Date(`${to}T00:00:00Z`).getUTCDay() + 6) % 7));
  return Array.from({ length: n }, (_, i) => addDays(monday, (i - n + 1) * 7));
}

// A task's history -----------------------------------------------------------------------------------

const isBack = (e: KpiEvent) => e.kind === "returned" || e.kind === "reopened";

// h: the hand-in that was finished (see the top).
export function handIn(events: KpiEvent[], completedAt: string) {
  const c = ms(completedAt);
  const back = Math.max(-Infinity, ...events.filter((e) => isBack(e) && ms(e.at) <= c).map((e) => ms(e.at)));
  return events.filter((e) => e.kind === "submitted" && ms(e.at) <= c && ms(e.at) > back).at(-1)?.at ?? completedAt;
}

// d0: the first due date, the first date a change moved away from; with no change, the date now.
export const firstDue = (events: KpiEvent[], due: string | null) =>
  events.find((e) => e.kind === "due" && e.old_due)?.old_due ?? due;

// The calendar's Undo (undo_due_change): a later date with no reason, by the same person, straight
// back to the date their own last change moved it earlier from. Not an extension.
function isUndo(events: KpiEvent[], i: number) {
  const { reason, actor_id, old_due, new_due } = events[i];
  const last = events.slice(0, i).findLast((x) => x.kind === "due");
  return !reason && !!old_due && !!new_due && old_due < new_due && !!last && last.actor_id === actor_id && last.new_due === old_due && last.old_due === new_due;
}

// A due-date change that moved it later, from the date it had (or, with none then, the one removed
// last, as the database judges an Extend), and by how many days. Null for anything else.
export function extensionOf(events: KpiEvent[], i: number) {
  const e = events[i];
  if (e.kind !== "due" || !e.new_due || isUndo(events, i)) return null;
  let from = e.old_due ?? null;
  for (let j = i - 1; !from && j >= 0; j--) if (events[j].kind === "due" && !events[j].new_due) from = events[j].old_due ?? null;
  return from && e.new_due > from ? { from, to: e.new_due, days: daysBetween(from, e.new_due) } : null;
}

// The facts of one task, for the formulas below.
export type Facts<T extends KpiTask | KpiGiven = KpiTask | KpiGiven> = {
  t: T;
  own: boolean; // they gave it themselves
  a: string; // when it was given to them (or, for a task they gave, created)
  aDay: string;
  since: KpiEvent[]; // its history from a on
  done: boolean;
  cDay: string | null;
  h: string | null; // the hand-in: once finished, or the send for review it is waiting on (D3)
  hDay: string | null;
  d: string | null;
  d0: string | null;
  completion: "approved" | "closed" | null; // approved after review, or closed (by its giver, or an assignee on their level)
  c: string | null; // when it was finished: approved or closed, or (deleted while waiting for review) handed in
  deleted: KpiEvent | null; // in the bin: who put it there and when (it still counts: real work was done on it)
  backs: KpiEvent[]; // sent back or reopened, since a (taking it back yourself doesn't count)
  reviewed: boolean; // finished, and its giver decided on it at least once since a
  leave: KpiData["leave"]; // their leave, on a task that is theirs alone (else none): those days are never late
  worked: Set<string>; // days they wrote on it or changed it (not the hand-in itself): not leave days for it
};
export function factsOf<T extends KpiTask | KpiGiven>(t: T, a: string, me: string, leave: KpiData["leave"] = []): Facts<T> {
  const submitted = t.events.findLast((e) => e.kind === "submitted")?.at ?? null;
  // Deleted while waiting for review: the work was handed in, so it counts as finished that day (the
  // owner, 27 Oct: deleting a task mustn't take someone's finished work out of their numbers).
  const binnedInReview = !!t.deleted_at && t.status === "in_review" && !!submitted;
  const done = (t.status === "done" && !!t.completed_at) || binnedInReview;
  const c = t.status === "done" && t.completed_at ? t.completed_at : binnedInReview ? submitted : null;
  const since = t.events.filter((e) => ms(e.at) >= ms(a));
  // Waiting for review, the work is already handed in: show that day, never a dash (D3).
  const h = t.status === "done" && t.completed_at ? handIn(t.events, t.completed_at) : t.status === "in_review" ? submitted : null;
  const end = t.events.findLast((e) => e.kind === "approved" || e.kind === "closed");
  return {
    t,
    own: t.created_by === me,
    a,
    aDay: dayOf(a),
    since,
    done,
    cDay: c ? dayOf(c) : null,
    h,
    hDay: h && dayOf(h),
    d: t.due_date,
    d0: firstDue(t.events, t.due_date),
    completion: done && end ? (end.kind as "approved" | "closed") : null,
    c,
    deleted: t.deleted_at ? (t.events.findLast((e) => e.kind === "binned") ?? { kind: "binned", at: t.deleted_at }) : null,
    backs: since.filter(isBack),
    reviewed: done && since.some((e) => e.kind === "approved" || isBack(e)),
    leave,
    worked: new Set([...t.msgs.map((m) => dayOf(m.at)), ...t.events.filter((e) => e.actor_id === me && e.at !== h).map((e) => dayOf(e.at))]),
  };
}
const deadline = (f: Facts, mode: Mode) => (mode === "final" ? f.d : f.d0);

// How late it was handed in against the deadline, in days (below 0: early; null: no deadline), and the
// days of their leave after the deadline, which are left out of it (the owner, 27 Oct 2026): 3 days late
// with 2 of them on leave is 1 day late; all of them on leave counts as on the due date. Not a way out of
// lateness: leave they set themselves counts only for stretches set by the deadline (so marking yourself
// away once you're late, or stretching a leave then, changes nothing), and a day they worked on the task
// isn't a leave day for it.
export function lateness(f: Facts, mode: Mode) {
  const due = deadline(f, mode);
  if (!due) return null;
  const counts = (l: KpiData["leave"][number]) => !l.self || (l.set ?? l.from) <= due;
  let leave = 0;
  for (let d = addDays(due, 1); d <= f.hDay!; d = addDays(d, 1)) {
    if (!f.worked.has(d) && f.leave.some((l) => counts(l) && d >= l.from && d <= l.until)) leave++;
  }
  return { days: daysBetween(due, f.hDay!) - leave, leave };
}
// Early, on the due date, or late.
const vs = (f: Facts, mode: Mode): Outcome => {
  const l = lateness(f, mode);
  return !l ? "none" : l.days < 0 ? "early" : l.days === 0 ? "on" : "late";
};
const finishedBetween = (f: Facts, lo: string, hi: string) => f.done && f.cDay! >= lo && f.cDay! <= hi && ms(f.c!) > ms(f.a);

// #3–#6: early / on the due date / late / no deadline, on time, and how late when late.
export function splitOf(fs: Facts[], mode: Mode) {
  const n = { early: 0, on: 0, late: 0, none: 0 };
  for (const f of fs) n[vs(f, mode)]++;
  const withDue = n.early + n.on + n.late;
  const late = fs.filter((f) => vs(f, mode) === "late").map((f) => lateness(f, mode)!.days);
  return { ...n, onTime: n.early + n.on, withDue, pct: pct(n.early + n.on, withDue), lateBy: median(late) };
}

// On time by priority: #3 with each finished task counted by the priority it has now, so delivering a
// Critical task early and a Low one late doesn't read the same as the reverse. pct is the weight handed
// in on or before the deadline over the weight of the finished tasks that had one (null: none did).
// late: their Critical and High work handed in late, Critical first, then the latest.
export function byPriorityOf(fs: Facts[], mode: Mode) {
  const dated = fs.filter((f) => vs(f, mode) !== "none");
  const late = dated.filter((f) => vs(f, mode) === "late");
  const w = (xs: Facts[]) => xs.reduce((s, f) => s + WEIGHT[f.t.priority], 0);
  return {
    pct: pct(w(dated) - w(late), w(dated)),
    late: late
      .filter((f) => WEIGHT[f.t.priority] >= WEIGHT.high)
      .map((f) => ({ task: f.t, days: lateness(f, mode)!.days }))
      .sort((x, y) => WEIGHT[y.task.priority] - WEIGHT[x.task.priority] || y.days - x.days),
  };
}

// #25: sends work back far more than other reviewers. At least 10 reviews and 5 send-backs, at
// twice the typical rate or more.
export const isFlagged = (r: { decided: number; sent_back: number }, baseline: number | null) =>
  baseline !== null && r.decided >= 10 && r.sent_back >= 5 && r.sent_back / r.decided >= 2 * baseline;

// Words -------------------------------------------------------------------------------------------

const withReason = (text: string, reason?: string) => (reason ? `${text}: “${reason}”` : text);

// One event in plain words, by `who`; i is its place in the task's history (for a due-date change).
export function eventText(events: KpiEvent[], i: number, who: string) {
  const e = events[i];
  switch (e.kind) {
    case "started":
      return `${who} moved it to In progress`;
    case "to_do":
      return `${who} moved it back to To do`;
    case "submitted":
      return `${who} sent it for review`;
    case "taken_back":
      return `${who} took it back from review`;
    case "returned":
      return withReason(`Sent back by ${who}`, e.reason);
    case "reopened":
      return withReason(`Reopened by ${who}`, e.reason);
    case "approved":
      return `Approved by ${who}`;
    case "closed":
      return `Marked done by ${who}`;
    case "update_asked":
      return `${who} asked for an update`;
    case "binned":
      return `Deleted by ${who}`;
    case "restored":
      return `Brought back from the bin by ${who}`;
    case "due": {
      const ext = extensionOf(events, i);
      if (ext) return withReason(`Deadline moved ${formatDay(ext.from)} → ${formatDay(ext.to)} by ${who}`, e.reason);
      if (!e.new_due) return `${who} removed the deadline`;
      if (!e.old_due) return `${who} set the deadline to ${formatDay(e.new_due)}`;
      if (isUndo(events, i)) return `${who} put the deadline back to ${formatDay(e.new_due)}`;
      return `${who} moved the deadline earlier, ${formatDay(e.old_due)} → ${formatDay(e.new_due)}`;
    }
  }
}

// A task's result in one badge (the final deadline): how early or late it was handed in, or where it
// stands now.
export function resultOf(f: Facts, today: string): { label: string; tone: Tone } {
  if (f.done) {
    const l = lateness(f, "final");
    if (!l) return { label: "No deadline", tone: "neutral" };
    const o = l.days;
    return o < 0
      ? { label: `${days(-o)} early`, tone: "green" }
      : o === 0
        ? { label: l.leave ? "On time · on leave" : "On the due date", tone: "yellow" }
        : { label: `${days(o)} late`, tone: "pink" };
  }
  if (f.d && f.d < today) return { label: `${days(daysBetween(f.d, today))} overdue`, tone: "pink" };
  if (f.t.status === "in_review") return { label: "Waiting for review", tone: "yellow" };
  if (f.d) return { label: f.d === today ? "Due today" : `Due ${formatDay(f.d)}`, tone: "blue" };
  return f.t.status === "in_progress" ? { label: "In progress", tone: "blue" } : { label: "To do", tone: "neutral" };
}

export type Line = { at: string | null; day: string; who: string | null; text: string; late?: boolean };

// #26: one assignment's evidence, oldest first: given, seen, each change in words (with reasons,
// review waits and update answers), and "Deadline passed" where it was handed in after the due
// date or is still open past it.
export function timeline(f: Facts<KpiTask>, me: string, today: string, name: (id?: string) => string): Line[] {
  const t = f.t;
  const lines: Line[] = [{ at: f.a, day: f.aDay, who: t.created_by, text: `Given by ${name(t.created_by)}` }];
  if (t.acknowledged_at && !f.own)
    lines.push({ at: t.acknowledged_at, day: dayOf(t.acknowledged_at), who: me, text: `Saw it after ${span(ms(t.acknowledged_at) - ms(f.a))}` });
  const answers = [...t.msgs.map((m) => ms(m.at)), ...t.events.filter((e) => e.actor_id === me).map((e) => ms(e.at))];
  t.events.forEach((e, i) => {
    if (ms(e.at) < ms(f.a)) return;
    let text = eventText(t.events, i, name(e.actor_id));
    if (e.kind === "approved") {
      const sub = t.events.slice(0, i).findLast((s) => s.kind === "submitted");
      if (sub) text += ` (waited ${span(ms(e.at) - ms(sub.at))})`;
    }
    if (e.kind === "update_asked") {
      const next = Math.min(...answers.filter((x) => x > ms(e.at)));
      text += next - ms(e.at) <= DAY_MS ? `, answered after ${span(next - ms(e.at))}` : ", not answered within a day";
    }
    lines.push({ at: e.at, day: dayOf(e.at), who: e.actor_id ?? null, text });
  });
  lines.sort((x, y) => ms(x.at!) - ms(y.at!));
  if (f.d && (f.done ? f.hDay! > f.d : f.d < today)) {
    const i = lines.findIndex((l) => l.day > f.d!);
    const lateBy = f.done ? lateness(f, "final")! : null;
    lines.splice(i < 0 ? lines.length : i, 0, {
      at: null,
      day: f.d,
      who: null,
      text: `Deadline passed (${formatDay(f.d)})${lateBy?.leave ? `; ${days(lateBy.leave)} on leave after it, not counted as late` : ""}`,
      late: !lateBy || lateBy.days > 0,
    });
  }
  return lines;
}

// Everything on the page --------------------------------------------------------------------------

export type Kpis = ReturnType<typeof computeKpis>;

export function computeKpis(data: KpiData) {
  const { from, to, today } = data.period;
  const me = data.person.id;
  const inP = (day: string) => day >= from && day <= to;
  const people = new Map([...data.people, { ...data.person, flagged: false }].map((p) => [p.id, p]));
  const name = (id?: string | null) => (id && people.get(id)?.full_name) || "Someone";

  const all = data.tasks.map((t) => factsOf(t, t.assigned_at, me, t.solo ? data.leave : []));
  const theirs = all.filter((f) => !f.own); // given to them by someone else
  const T = theirs.filter((f) => (f.done || !f.deleted) && f.aDay <= to && (!f.done || f.cDay! >= from));
  const F = T.filter((f) => finishedBetween(f, from, to));
  const open = theirs.filter((f) => !f.done && !f.deleted); // now, whenever given
  const newInP = T.filter((f) => inP(f.aDay));

  // #1 Given: work given to them in the period, and by whom (the top 3).
  const givers = [...count(newInP.map((f) => f.t.created_by))].map(([id, n]) => ({ id, name: name(id), n }));

  // #2–#6 Finished, on time (against the final and the first deadline), the split, late by.
  const split = { final: splitOf(F, "final"), first: splitOf(F, "first") };
  // A separate key: the plain figures above never change with priority.
  const byPriority = { final: byPriorityOf(F, "final"), first: byPriorityOf(F, "first") };
  const strip = (mode: Mode) =>
    F.map((f) => {
      const due = deadline(f, mode);
      const l = lateness(f, mode);
      const o = l && l.days;
      const leave = l?.leave ? `, ${days(l.leave)} on leave not counted` : "";
      return {
        id: f.t.id,
        title: f.t.title,
        o,
        outcome: vs(f, mode),
        label: `${f.t.title}: ${o === null ? "no deadline" : o < 0 ? `${days(-o)} early` : o === 0 ? (leave ? "on time" : "on the due date") : `${days(o)} late`} (handed in ${formatDay(f.hDay!)}${due ? `, due ${formatDay(due)}` : ""}${leave})`,
      };
    });

  // #7 Deadlines extended: due-date changes that moved a deadline of theirs later in the period.
  const extensions = T.flatMap((f) =>
    f.t.events.flatMap((e, i) => {
      const ext = ms(e.at) >= ms(f.a) && inP(dayOf(e.at)) ? extensionOf(f.t.events, i) : null;
      return ext ? [{ task: f.t, at: e.at, by: name(e.actor_id), ...ext, overdue: ext.from < dayOf(e.at), reason: e.reason ?? null }] : [];
    }),
  );

  // #8 Overdue now (in review too, D3) and #20 workload now.
  const overdue = open.filter((f) => f.d && f.d < today);
  const workload = {
    open: open.length,
    todo: open.filter((f) => f.t.status === "todo").length,
    in_progress: open.filter((f) => f.t.status === "in_progress").length,
    in_review: open.filter((f) => f.t.status === "in_review").length,
    overdue: overdue.length,
    overdueInReview: overdue.filter((f) => f.t.status === "in_review").length,
    oldest: overdue.length ? Math.max(...overdue.map((f) => daysBetween(f.d!, today))) : null,
    gotItPending: open.filter((f) => !f.t.acknowledged_at).length,
  };

  // #9 Saw it within (acknowledged_at: a Got it, or opening the task), #10 starts within, #11 hands in after, #12 waited for review.
  const gotIt = newInP.filter((f) => f.t.acknowledged_at).map((f) => ms(f.t.acknowledged_at!) - ms(f.a));
  const starts = newInP.flatMap((f) => {
    const s = f.since.find((e) => e.kind === "started" || e.kind === "submitted");
    return s ? [ms(s.at) - ms(f.a)] : [];
  });
  const handsIn = F.map((f) => ms(f.h!) - ms(f.a));
  const waited = F.filter((f) => f.completion === "approved").map((f) => ms(f.c!) - ms(f.h!));

  // #13 Approved first time, #14 sent back, #15 over planned time.
  const reviewed = F.filter((f) => f.reviewed);
  const firstTime = reviewed.filter((f) => !f.backs.length).length;
  const sentBack = F.filter((f) => f.backs.length);
  const planned = F.filter((f) => f.t.planned_min);

  // #16 Hours logged (their own tasks too).
  const logged = data.time.filter((d) => inP(d.day) && d.minutes > 0);
  const minutes = logged.reduce((s, d) => s + d.minutes, 0);

  // #17 Messages (on all their tasks), and talking on T.
  const msgs = all.flatMap((f) => f.t.msgs.filter((m) => inP(dayOf(m.at))).map((m) => ({ id: f.t.id, reply: m.reply })));
  const talked = T.filter((f) => f.t.msgs.some((m) => inP(dayOf(m.at))));

  // #18 Update requests: answered when they wrote or moved the task within 24 hours.
  const asks = T.flatMap((f) =>
    f.since
      .filter((e) => e.kind === "update_asked" && inP(dayOf(e.at)))
      .map((e) => {
        const next = Math.min(
          ...[...f.t.msgs.map((m) => ms(m.at)), ...f.t.events.filter((x) => x.actor_id === me).map((x) => ms(x.at))].filter((x) => x > ms(e.at)),
        );
        return next - ms(e.at);
      }),
  );
  const answered = asks.filter((w) => w <= DAY_MS);

  // #19 Last 12 weeks: finished by outcome (final deadline), and hours. A week over before the day
  // they joined (with nothing in it) is "before they joined", not a week without work.
  const joined = dayOf(data.person.joined_at ?? data.person.created_at);
  const weeks = weeksEnding(to).map((start) => {
    const end = addDays(start, 6);
    const n = { early: 0, on: 0, late: 0, none: 0 };
    for (const f of theirs.filter((f) => finishedBetween(f, start, end))) n[vs(f, "final")]++;
    const week = {
      start,
      soFar: start <= today && today <= end,
      ...n,
      finished: n.early + n.on + n.late + n.none,
      minutes: data.time.filter((d) => d.day >= start && d.day <= end).reduce((s, d) => s + d.minutes, 0),
    };
    return { ...week, before: end < joined && !week.finished && !week.minutes };
  });

  // #24 Who sent their work back, with why.
  const backs = T.flatMap((f) => f.backs.filter((e) => inP(dayOf(e.at))).map((e) => ({ task: f.t, e, by: name(e.actor_id) })))
    .sort((x, y) => ms(y.e.at) - ms(x.e.at));
  const byWhom = [...count(backs.map((b) => b.e.actor_id ?? ""))].map(([id, n]) => ({ id, name: name(id), n }));
  const top = byWhom[0];
  const backsNote =
    top && top.n / backs.length >= 0.7 && people.get(top.id)?.flagged
      ? `Most send-backs came from ${top.name}, who sends work back more than other reviewers.`
      : null;

  // #21–#25 Reviewing and giving work: the tasks they gave others, active in the period.
  const gv = data.given.map((t) => factsOf(t, t.created_at, me));
  const G = gv.filter((f) => (f.done || !f.deleted) && f.aDay <= to && (!f.done || f.cDay! >= from));
  const gNew = G.filter((f) => inP(f.aDay));
  const gDone = G.filter((f) => f.done && inP(f.cDay!));
  const mineInP = (e: KpiEvent) => e.actor_id === me && inP(dayOf(e.at));
  const decisions = G.flatMap((f) =>
    f.t.events
      .filter((e) => mineInP(e) && (e.kind === "approved" || e.kind === "returned"))
      .map((e) => {
        const sub = f.t.events.findLast((s) => s.kind === "submitted" && ms(s.at) <= ms(e.at));
        return sub ? { wait: ms(e.at) - ms(sub.at), within: workingDaysAfter(dayOf(sub.at), dayOf(e.at)) <= REVIEW_TARGET_DAYS } : null;
      }),
  );
  const timed = decisions.filter((r) => r !== null);
  const theirBacks = G.flatMap((f) =>
    f.t.events.filter((e) => mineInP(e) && isBack(e)).map((e) => ({ task: f.t, e, to: f.t.assignees.filter((a) => a.id !== me).map((a) => name(a.id)) })),
  ).sort((x, y) => ms(y.e.at) - ms(x.e.at));
  const waiting = gv
    .filter((f) => f.t.status === "in_review" && !f.deleted)
    .map((f) => ({ f, since: f.t.events.findLast((s) => s.kind === "submitted")?.at ?? f.a }));
  const review = { decided: decisions.length, sent_back: theirBacks.length };
  const giving = G.length
    ? {
        given: gNew.length,
        people: new Set(gNew.flatMap((f) => f.t.assignees.map((a) => a.id)).filter((id) => id !== me)).size,
        finished: splitOf(gDone, "final"),
        finishedCount: gDone.length,
        reviews: decisions.length,
        withinTarget: timed.filter((r) => r.within).length,
        timed: timed.length,
        reviewTime: median(timed.map((r) => r.wait)),
        waiting: waiting.length,
        waitingOverdue: waiting.filter((w) => w.f.d && w.f.d < today).length,
        oldestWait: waiting.length ? Math.max(...waiting.map((w) => daysBetween(dayOf(w.since), today))) : null, // days
        madeLate: gDone
          .filter((f) => f.completion === "approved" && f.d && f.hDay! <= f.d && f.cDay! > f.d)
          .map((f) => ({ task: f.t, handedIn: f.hDay!, due: f.d!, approved: f.cDay! })),
        // Handed in on time too, but not counted in #23, so its number can be traced: sent back and
        // handed in again after the deadline, or still waiting for their review past it.
        notMadeLate: [
          ...gDone.flatMap((f) => {
            const first = f.since.find((e) => e.kind === "submitted");
            return f.completion === "approved" && f.d && f.hDay! > f.d && f.backs.length && first && dayOf(first.at) <= f.d
              ? [{ task: f.t, note: `Handed in ${formatDay(dayOf(first.at))}, ${f.backs.at(-1)!.kind === "reopened" ? "reopened" : "sent back"}, handed in again ${formatDay(f.hDay!)} · due ${formatDay(f.d)}` }]
              : [];
          }),
          ...waiting
            .filter((w) => w.f.d && w.f.d < today && dayOf(w.since) <= w.f.d)
            .map((w) => ({ task: w.f.t, note: `Handed in ${formatDay(dayOf(w.since))} · due ${formatDay(w.f.d!)} · still waiting for their review` })),
        ],
        sentBack: theirBacks,
        rate: decisions.length ? theirBacks.length / decisions.length : null,
        baseline: data.reviews_baseline,
        flagged: isFlagged(review, data.reviews_baseline),
        extensions: G.flatMap((f) => f.t.events.flatMap((e, i) => (mineInP(e) && extensionOf(f.t.events, i)) || [])),
        asks: G.reduce((s, f) => s + f.t.events.filter((e) => mineInP(e) && e.kind === "update_asked").length, 0),
      }
    : null;

  // The tasks table and its timelines (#26).
  const rows = [...T]
    .sort((x, y) => ms(y.a) - ms(x.a))
    .map((f) => ({
      f,
      giver: name(f.t.created_by),
      deleted: f.deleted ? { by: f.deleted.actor_id ? name(f.deleted.actor_id) : null, day: dayOf(f.deleted.at) } : null,
      result: resultOf(f, today),
      finished: finishedBetween(f, from, to),
      // Late is what they handed in late, the same tasks as #3–#6; open overdue work is #8, not theirs.
      late: finishedBetween(f, from, to) && vs(f, "final") === "late",
      took: f.h ? ms(f.h) - ms(f.a) : null,
      lines: timeline(f, me, today, name),
    }));

  // Highlights: up to 5 facts, always in this order, no adjectives. Seen (a Got it, or opening the
  // task): the open work not seen yet first; the typical time only from 3 tasks, as one task's time says little.
  const gotItLine = [
    workload.gotItPending ? `${plural(workload.gotItPending, "open task hasn’t", "open tasks haven’t")} been seen yet.` : "",
    gotIt.length >= 3 ? `Typically saw a task within ${span(median(gotIt)!)} of being given it.` : "",
  ].filter(Boolean).join(" ");
  const highlights = [
    F.length
      ? `Finished ${plural(F.length, "task")}${split.final.withDue ? `; ${split.final.onTime} of ${split.final.withDue} on or before the deadline` : ", none with a deadline"}.`
      : "No tasks finished in this period.",
    gotItLine,
    F.length ? (sentBack.length ? `${plural(sentBack.length, "finished task was", "finished tasks were")} sent back or reopened.` : "No finished task was sent back or reopened.") : null,
    workload.overdue ? `${workload.overdue} overdue now; the oldest is ${days(workload.oldest!)} late.` : null,
    minutes ? `Logged ${hours(minutes)} on ${days(logged.length)}.` : null,
  ].filter((s): s is string => !!s);

  return {
    period: data.period,
    T: T.length,
    given: { n: newInP.length, givers: givers.slice(0, 3) },
    finished: F.length,
    split,
    byPriority,
    strip: { final: strip("final"), first: strip("first") },
    extensions: {
      list: extensions,
      count: extensions.length,
      days: extensions.reduce((s, x) => s + x.days, 0),
      overdue: extensions.filter((x) => x.overdue).length,
      tasks: new Set(extensions.map((x) => x.task.id)).size,
    },
    workload,
    speed: {
      gotIt: { median: median(gotIt), n: gotIt.length, pending: workload.gotItPending },
      starts: { median: median(starts), n: starts.length },
      handsIn: { median: median(handsIn), n: handsIn.length },
      waited: { median: median(waited), n: waited.length },
    },
    quality: {
      firstTime: { n: firstTime, of: reviewed.length, pct: pct(firstTime, reviewed.length) },
      sentBack: { n: sentBack.length, of: F.length, pct: pct(sentBack.length, F.length), times: sentBack.reduce((s, f) => s + f.backs.length, 0) },
      overPlan: {
        n: planned.filter((f) => f.t.minutes > f.t.planned_min!).length,
        of: planned.length,
        spent: planned.reduce((s, f) => s + f.t.minutes, 0),
        planned: planned.reduce((s, f) => s + f.t.planned_min!, 0),
      },
    },
    hours: { minutes, days: logged.length, perDay: logged.length ? Math.round(minutes / logged.length) : null },
    messages: {
      n: msgs.length,
      replies: msgs.filter((m) => m.reply).length,
      tasks: new Set(msgs.map((m) => m.id)).size,
      talked: talked.length,
      of: T.length,
      pct: pct(talked.length, T.length),
    },
    updates: { asked: asks.length, answered: answered.length, median: median(answered) },
    weeks,
    joined,
    backs: { list: backs, byWhom, note: backsNote },
    giving,
    rows,
    highlights,
  };
}

// Tallies, most first (ties by first seen).
function count(ids: string[]) {
  const m = new Map<string, number>();
  for (const id of ids) m.set(id, (m.get(id) ?? 0) + 1);
  return new Map([...m].sort((a, b) => b[1] - a[1]));
}
