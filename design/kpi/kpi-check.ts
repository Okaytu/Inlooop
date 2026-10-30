// The KPI page's formulas (lib/kpi.ts, the plan's KPI catalogue #1–#26), checked on a hand-made
// fixture: node design/kpi/kpi-check.ts
// With KPI_DUMP=<file> it also checks person_kpis' real output for the small scenario in
// supabase/tests/rls.sql (Phase 4), written there when psql gets -v kpi_dump=<file>.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
// lib/ imports without extensions (the bundler's way): let Node find the .ts beside them.
registerHooks({
  resolve(spec, ctx, next) {
    try {
      return next(spec, ctx);
    } catch (err) {
      if (spec.startsWith(".") && !/\.[a-z]+$/.test(spec)) return next(`${spec}.ts`, ctx);
      throw err;
    }
  },
});
const K = await import("../../lib/kpi.ts");
const { computeKpis, eventText, few, isFlagged, periodOf, periodProblem, span, weeksEnding, workingDaysAfter, extensionOf, firstDue, handIn } = K;
type KpiData = import("../../lib/types.ts").KpiData;
type KpiEvent = import("../../lib/types.ts").KpiEvent;

// Helpers ------------------------------------------------------------------------------------------

const H = 3_600_000;
assert.equal(span(25 * 60_000), "25 min");
assert.equal(span(200 * 60_000), "3h 20m");
assert.equal(span(60 * 60_000), "1h");
assert.equal(span(24 * H), "1 day");
assert.equal(span(60 * H), "2.5 days");
assert.equal(span(-5), "0 min", "never negative");
assert.equal(few(0), "", "none shows — instead, without a note");
assert.equal(few(1), "(from only 1 task)");
assert.equal(few(4, "review"), "(from only 4 reviews)");
assert.equal(few(5), "", "5 or more: no note");

const TODAY = "2026-10-24"; // a Saturday
assert.deepEqual(periodOf({}, TODAY), { key: "90", from: "2026-07-27", to: TODAY }, "the last 90 days by default, today included");
assert.deepEqual(periodOf({ p: "30" }, TODAY), { key: "30", from: "2026-09-25", to: TODAY });
assert.deepEqual(periodOf({ p: "365" }, TODAY), { key: "365", from: "2025-10-25", to: TODAY });
assert.deepEqual(periodOf({ from: "2026-01-01", to: "2026-03-31", p: "30" }, TODAY), { key: "custom", from: "2026-01-01", to: "2026-03-31" });
assert.equal(periodOf({ from: "2024-10-24", to: TODAY }, TODAY).key, "custom", "exactly 2 years");
for (const [bad, problem] of [
  [{ from: "2026-03-31", to: "2026-01-01" }, "the start is after the end"],
  [{ from: "2026-10-01", to: "2026-10-25" }, "the end is in the future"],
  [{ from: "2024-10-23", to: TODAY }, "it’s longer than 2 years"],
  [{ from: "2026-02-01", to: "2026-02-31" }, "a date is missing or isn’t a real one"],
  [{ from: "x", to: TODAY }, "a date is missing or isn’t a real one"],
  [{ from: "2026-10-01" }, "a date is missing or isn’t a real one"],
  [{ p: "7" }, "it isn’t 30 days, 90 days or 12 months"],
] as const)
  assert.deepEqual(periodOf(bad, TODAY), { key: "90", from: "2026-07-27", to: TODAY, problem }, `a period person_kpis would refuse falls back to 90 days, saying why: ${JSON.stringify(bad)}`);
assert.deepEqual(periodOf({ p: "30", from: "2026-10-20", to: "2026-10-01" }, TODAY), { key: "30", from: "2026-09-25", to: TODAY, problem: "the start is after the end" }, "a bad ?from&to falls back to its ?p");
assert.deepEqual(periodOf({ p: "90" }, TODAY), { key: "90", from: "2026-07-27", to: TODAY }, "nothing wrong: no problem");
assert.equal(periodProblem("2026-10-01", "2026-10-20", TODAY), null, "the custom form's own check");

const weeks = weeksEnding(TODAY);
assert.equal(weeks.length, 12);
assert.deepEqual([weeks[0], weeks[11]], ["2026-08-03", "2026-10-19"], "12 Monday-start weeks, the last holding `to`");
assert.equal(weeksEnding("2026-10-19")[11], "2026-10-19", "a Monday starts its own week");

// Working days: Monday to Saturday, holidays skipped (20 Oct is Dussehra, 2 Oct Gandhi Jayanti).
assert.equal(workingDaysAfter("2026-10-18", "2026-10-18"), 0);
assert.equal(workingDaysAfter("2026-10-18", "2026-10-20"), 1, "Sunday handed in, decided Tuesday (a holiday): 1 working day");
assert.equal(workingDaysAfter("2026-10-01", "2026-10-03"), 1, "a holiday doesn't count, Saturday does");
assert.equal(workingDaysAfter("2026-10-07", "2026-10-12"), 4);

// The fixture ------------------------------------------------------------------------------------
// Tara Rao (an employee), her manager Neel Shah, Arjun Mehta (Top Management) and Priya Nair.
// Period: the last 30 days, 25 Sep – 24 Oct 2026. Times are company time.

const at = (day: string, hm = "10:00") => `${day}T${hm}:00+05:30`;
const [tara, neel, arjun, priya] = ["tara", "neel", "arjun", "priya"];
const NAMES: Record<string, string> = { tara: "Tara Rao", neel: "Neel Shah", arjun: "Arjun Mehta", priya: "Priya Nair" };
type Ev = [KpiEvent["kind"], string, string, string, Partial<KpiEvent>?]; // kind, day, time, actor, extra
type Spec = {
  id: string;
  by: string;
  due: string | null;
  status: "todo" | "in_progress" | "in_review" | "done";
  a: string; // given to Tara (and created, unless created is set)
  created?: string;
  k?: string | null; // her Got it
  done?: string;
  planned?: number;
  minutes?: number;
  events: Ev[];
  msgs?: [string, boolean][];
  with?: string[]; // also on it
  tara?: boolean; // false: not hers (only in Neel's given)
};
const ev = ([kind, day, hm, actor, extra]: Ev): KpiEvent => ({ kind, at: at(day, hm), actor_id: actor, ...extra });
const SPECS: Spec[] = [
  // early, reviewed, first time, over its plan; two messages, one a reply
  { id: "K1", by: neel, due: "2026-10-14", status: "done", a: at("2026-10-09", "09:00"), k: at("2026-10-09", "09:30"), done: at("2026-10-13", "11:00"), planned: 120, minutes: 150,
    events: [["started", "2026-10-10", "10:00", tara], ["submitted", "2026-10-12", "11:00", tara], ["approved", "2026-10-13", "11:00", neel]],
    msgs: [[at("2026-10-10", "12:00"), false], [at("2026-10-11", "12:00"), true]] },
  // on the final due date, 2 days late against the first; extended; approved after the deadline (made late by review)
  { id: "K2", by: neel, due: "2026-10-18", status: "done", a: at("2026-10-10", "09:00"), k: at("2026-10-10", "13:00"), done: at("2026-10-20", "10:00"), planned: 300, minutes: 240,
    events: [["started", "2026-10-11", "10:00", tara], ["due", "2026-10-15", "10:00", neel, { old_due: "2026-10-16", new_due: "2026-10-18", reason: "Client moved the meeting." }],
      ["submitted", "2026-10-18", "16:00", tara], ["approved", "2026-10-20", "10:00", neel]] },
  // sent back twice (a take-back doesn't count), 2 days late
  { id: "K3", by: neel, due: "2026-10-06", status: "done", a: at("2026-09-29", "09:00"), k: at("2026-09-29", "09:05"), done: at("2026-10-08", "15:00"),
    events: [["submitted", "2026-10-04", "10:00", tara], ["taken_back", "2026-10-04", "12:00", tara], ["submitted", "2026-10-05", "10:00", tara],
      ["returned", "2026-10-06", "10:00", neel, { reason: "Totals don't match." }], ["submitted", "2026-10-07", "10:00", tara],
      ["returned", "2026-10-07", "15:00", neel, { reason: "Still off by ₹200." }], ["submitted", "2026-10-08", "10:00", tara], ["approved", "2026-10-08", "15:00", neel]] },
  // no deadline, closed by its giver without a review
  { id: "K4", by: neel, due: null, status: "done", a: at("2026-10-14", "09:00"), k: at("2026-10-14", "10:00"), done: at("2026-10-17", "10:00"),
    events: [["closed", "2026-10-17", "10:00", neel]] },
  // on time at first, reopened after approval: late by 3
  { id: "K5", by: arjun, due: "2026-10-13", status: "done", a: at("2026-10-04", "09:00"), k: at("2026-10-04", "10:00"), done: at("2026-10-16", "11:00"),
    events: [["submitted", "2026-10-13", "10:00", tara], ["approved", "2026-10-13", "12:00", arjun], ["reopened", "2026-10-15", "10:00", arjun, { reason: "One figure is off." }],
      ["submitted", "2026-10-16", "10:00", tara], ["approved", "2026-10-16", "11:00", arjun]] },
  // open, 3 days overdue, extended while already overdue; asked for an update, answered by a message
  { id: "K6", by: neel, due: "2026-10-21", status: "in_progress", a: at("2026-10-19", "09:00"), k: at("2026-10-19", "09:10"),
    events: [["due", "2026-10-19", "10:00", neel, { old_due: "2026-10-18", new_due: "2026-10-21", reason: "Waiting on the auditor." }],
      ["started", "2026-10-20", "10:00", tara], ["update_asked", "2026-10-22", "10:00", neel]],
    msgs: [[at("2026-10-22", "12:00"), false]] },
  // waiting for Neel's review, past its due date (D3: still overdue); an earlier date isn't an extension; an ask left unanswered
  { id: "K7", by: neel, due: "2026-10-23", status: "in_review", a: at("2026-10-20", "09:00"), k: at("2026-10-20", "09:20"),
    events: [["due", "2026-10-21", "10:00", neel, { old_due: "2026-10-24", new_due: "2026-10-23" }], ["submitted", "2026-10-22", "10:00", tara],
      ["update_asked", "2026-10-23", "10:00", neel]] },
  // no Got it yet; its date removed and set again later (an extension, D1)
  { id: "K8", by: neel, due: "2026-10-29", status: "todo", a: at("2026-10-23", "09:00"), k: null,
    events: [["due", "2026-10-23", "10:00", neel, { old_due: "2026-10-27" }], ["due", "2026-10-23", "11:00", neel, { new_due: "2026-10-29", reason: "Vendor holiday." }]] },
  // her own task: hours and messages only
  { id: "K9", by: tara, due: null, status: "done", a: at("2026-10-20", "09:00"), k: at("2026-10-20", "09:00"), done: at("2026-10-21", "10:00"),
    events: [["closed", "2026-10-21", "10:00", tara]], msgs: [[at("2026-10-21", "09:00"), false]] },
  // finished before the period: only in the 12 weeks
  { id: "K10", by: neel, due: "2026-09-08", status: "done", a: at("2026-08-25", "09:00"), k: at("2026-08-25", "09:30"), done: at("2026-09-10", "10:00"),
    events: [["closed", "2026-09-10", "10:00", neel]], msgs: [[at("2026-09-09", "10:00"), false]] },
  // she was added after it was finished: no credit
  { id: "K11", by: neel, due: "2026-10-12", status: "done", created: at("2026-10-10", "09:00"), a: at("2026-10-13", "09:00"), k: at("2026-10-13", "09:15"), done: at("2026-10-12", "10:00"),
    with: [priya], events: [["submitted", "2026-10-11", "10:00", priya], ["approved", "2026-10-12", "10:00", neel]] },
  // shared with Priya, who handed it in: one outcome for both; an ask answered by a move
  { id: "K12", by: neel, due: "2026-10-19", status: "done", a: at("2026-10-15", "09:00"), k: at("2026-10-15", "11:00"), done: at("2026-10-19", "18:00"), with: [priya],
    events: [["update_asked", "2026-10-16", "10:00", neel], ["started", "2026-10-16", "15:00", tara], ["submitted", "2026-10-19", "09:00", priya], ["approved", "2026-10-19", "18:00", neel]] },
  // Priya's alone, reviewed slowly: handed in on time, approved after the deadline
  { id: "K13", by: neel, due: "2026-10-08", status: "done", a: at("2026-10-01", "09:00"), done: at("2026-10-12", "10:00"), with: [priya], tara: false,
    events: [["submitted", "2026-10-07", "10:00", priya], ["approved", "2026-10-12", "10:00", neel]] },
];
const base = (s: Spec) => ({
  id: s.id, title: `Task ${s.id}`, priority: "medium" as const, status: s.status, private: false, created_by: s.by,
  created_at: s.created ?? s.a, due_date: s.due, completed_at: s.done ?? null, events: s.events.map(ev),
});
const people = Object.entries(NAMES).map(([id, full_name]) => ({ id, full_name, avatar_url: null, flagged: false }));
const person = { id: tara, full_name: NAMES.tara, avatar_url: null, role: "employee" as const, layer: "Lower management", manager: { id: neel, full_name: NAMES.neel },
  departments: [], joined_at: at("2026-09-01"), created_at: at("2026-09-01"), deactivated_at: null, away_until: null };
const period = { from: "2026-09-25", to: TODAY, since: "2026-08-03", today: TODAY };
const taraData: KpiData = {
  period, person, people, reviews_baseline: 0.25, leave: [],
  tasks: SPECS.filter((s) => s.tara !== false).map((s) => ({
    ...base(s), assigned_at: s.a, acknowledged_at: s.k ?? null, planned_min: s.planned ?? null, minutes: s.minutes ?? 0,
    msgs: (s.msgs ?? []).map(([at, reply]) => ({ at, reply })),
  })),
  given: [],
  time: [{ day: "2026-09-08", minutes: 60 }, { day: "2026-10-10", minutes: 150 }, { day: "2026-10-17", minutes: 240 }, { day: "2026-10-21", minutes: 60 }, { day: "2026-10-22", minutes: 30 }],
};
const k = computeKpis(taraData);

// #1–#6 ---------------------------------------------------------------------------------------------
assert.equal(k.T, 10, "T: her tasks active in the period (not K9, her own; not K10, finished before it)");
assert.equal(k.given.n, 10, "#1 given to her in the period");
assert.deepEqual(k.given.givers.map((g) => `${g.name} ${g.n}`), ["Neel Shah 9", "Arjun Mehta 1"], "#1 by whom, most first");
assert.equal(k.finished, 6, "#2 finished: K1–K5 and K12 (not K11, finished before she was on it)");
assert.deepEqual(k.split.final, { early: 1, on: 2, late: 2, none: 1, onTime: 3, withDue: 5, pct: 60, lateBy: 2.5 }, "#3 #5 #6 against the final deadline");
assert.deepEqual(k.split.first, { early: 1, on: 1, late: 3, none: 1, onTime: 2, withDue: 5, pct: 40, lateBy: 2 }, "#4 #5 #6 against the first deadline");
assert.deepEqual(k.strip.final.map((d) => `${d.id} ${d.o}`).sort(), ["K1 -2", "K12 0", "K2 0", "K3 2", "K4 null", "K5 3"], "the strip's dots: day handed in minus the deadline");

// On time by priority: each finished task with a deadline counted by its priority (Critical 8, High 4,
// Medium 2, Low 1). The plain figures above never move with it.
assert.deepEqual([k.byPriority.final.pct, k.byPriority.first.pct], [60, 40], "all Medium: the same as the plain figure");
assert.deepEqual(k.byPriority.final.late, [], "all Medium: nothing Critical or High was late");
const pri = structuredClone(taraData);
for (const [id, p] of [["K1", "low"], ["K3", "critical"], ["K5", "high"]] as const) pri.tasks.find((t) => t.id === id)!.priority = p;
const kp = computeKpis(pri);
assert.deepEqual(kp.split, k.split, "priority never changes the plain figures");
assert.deepEqual([kp.byPriority.final.pct, kp.byPriority.first.pct], [29, 18],
  "K1 1 + K2 2 + K12 2 of 17 against the final deadline; K1 1 + K12 2 of 17 against the first");
assert.deepEqual(kp.byPriority.final.late.map((x) => `${x.task.id} ${x.days}`), ["K3 2", "K5 3"], "late Critical and High work, Critical first");
assert.deepEqual(kp.byPriority.first.late.map((x) => `${x.task.id} ${x.days}`), ["K3 2", "K5 3"], "K2 is Medium, so it stays off the list");

// The owner's own example (24 Oct): 10 finished tasks, 1 Critical, 1 Low, 8 Medium, one of them handed
// in 2 days late and the rest 2 days early. Delivering the Critical one early and the Low one late must
// not read the same as the reverse, while the plain figure can't tell them apart.
const ten = (late: "critical" | "low"): KpiData => ({
  ...taraData,
  given: [],
  tasks: Array.from({ length: 10 }, (_, i) => {
    const priority = i === 0 ? "critical" : i === 1 ? "low" : "medium";
    const hand = priority === late ? "2026-10-22" : "2026-10-18"; // due 20 Oct: 2 days late, or 2 days early
    return {
      id: `P${i + 1}`, title: `Task P${i + 1}`, priority, status: "done" as const, private: false, created_by: neel,
      created_at: at("2026-10-10", "09:00"), due_date: "2026-10-20", completed_at: at("2026-10-23", "10:00"),
      assigned_at: at("2026-10-10", "09:00"), acknowledged_at: at("2026-10-10", "09:30"), planned_min: null, minutes: 0, msgs: [],
      events: [ev(["submitted", hand, "10:00", tara]), ev(["approved", "2026-10-23", "10:00", neel])],
    };
  }),
});
const [lateLow, lateCritical] = [computeKpis(ten("low")), computeKpis(ten("critical"))];
assert.deepEqual([lateLow.split.final.pct, lateCritical.split.final.pct], [90, 90], "the plain figure can't tell the two apart: 9 of 10 either way");
assert.deepEqual([lateLow.byPriority.final.pct, lateCritical.byPriority.final.pct], [96, 68],
  "by priority: 24 of 25 when only the Low one was late, 17 of 25 when it was the Critical one");
assert.deepEqual(lateCritical.byPriority.final.late.map((x) => `${x.task.title} ${x.days}`), ["Task P1 2"], "the late Critical task is named");
assert.deepEqual(lateLow.byPriority.final.late, [], "a late Low task isn't worth naming");

// No finished task with a deadline: nothing to weigh.
assert.equal(computeKpis({ ...taraData, tasks: taraData.tasks.filter((t) => t.id === "K4"), given: [] }).byPriority.final.pct, null,
  "no finished task had a deadline");
assert.equal(k.strip.first.find((d) => d.id === "K2")!.o, 2);
assert.equal(k.strip.final.find((d) => d.id === "K2")!.label, "Task K2: on the due date (handed in 18 Oct, due 18 Oct)");

// #7 #8 #20 ---------------------------------------------------------------------------------------
assert.deepEqual({ ...k.extensions, list: undefined }, { list: undefined, count: 3, days: 7, overdue: 1, tasks: 3 },
  "#7 extensions: K2 +2, K6 +3 (already overdue), K8 +2 (removed, then set later); K7's earlier date isn't one");
assert.deepEqual(k.extensions.list.map((x) => `${x.task.id} ${x.from}→${x.to} ${x.by}: ${x.reason}`).sort(), [
  "K2 2026-10-16→2026-10-18 Neel Shah: Client moved the meeting.", "K6 2026-10-18→2026-10-21 Neel Shah: Waiting on the auditor.", "K8 2026-10-27→2026-10-29 Neel Shah: Vendor holiday."]);
assert.deepEqual(k.workload, { open: 3, todo: 1, in_progress: 1, in_review: 1, overdue: 2, overdueInReview: 1, oldest: 3, gotItPending: 1 },
  "#8 overdue now (in review counts, D3) and #20 workload now");

// #9–#12 ---------------------------------------------------------------------------------------------
assert.deepEqual(k.speed.gotIt, { median: 30 * 60_000, n: 9, pending: 1 }, "#9 saw it within 30 min, typically; K8 still waiting");
assert.deepEqual(k.speed.starts, { median: 30 * H, n: 7 }, "#10 starts within (first move or hand-in after being given)");
assert.deepEqual(k.speed.handsIn, { median: 147.5 * H, n: 6 }, "#11 hands in after");
assert.deepEqual(k.speed.waited, { median: 9 * H, n: 5 }, "#12 waited for review (not K4, closed without one)");

// #13–#17 ---------------------------------------------------------------------------------------------
assert.deepEqual(k.quality.firstTime, { n: 3, of: 5, pct: 60 }, "#13 approved first time: K1, K2, K12 of the 5 reviewed");
assert.deepEqual(k.quality.sentBack, { n: 2, of: 6, pct: 33, times: 3 }, "#14 sent back: K3 twice, K5 reopened once; the take-back doesn't count");
assert.deepEqual(k.quality.overPlan, { n: 1, of: 2, spent: 390, planned: 420 }, "#15 over planned time");
assert.deepEqual(k.hours, { minutes: 480, days: 4, perDay: 120 }, "#16 hours logged in the period, her own task too");
assert.deepEqual(k.messages, { n: 4, replies: 1, tasks: 3, talked: 2, of: 10, pct: 20 }, "#17 messages (her own task too), talking on 2 of her 10 tasks");

// #18 #19 ---------------------------------------------------------------------------------------------
assert.deepEqual(k.updates, { asked: 3, answered: 2, median: 3.5 * H }, "#18 asks: K6 answered by a message in 2h, K12 by a move in 5h, K7 not");
const w = Object.fromEntries(k.weeks.map((x) => [x.start, `${x.early} ${x.on} ${x.late} ${x.none} ${x.minutes}${x.soFar ? " so far" : ""}`]));
assert.equal(w["2026-09-07"], "0 0 1 0 60", "#19 K10, finished before the period, still counts in its week");
assert.equal(w["2026-10-05"], "0 0 1 0 150");
assert.equal(w["2026-10-12"], "1 0 1 1 240", "K11 (finished before she was on it) doesn't count");
assert.equal(w["2026-10-19"], "0 2 0 0 90 so far");
assert.equal(k.weeks.reduce((s, x) => s + x.finished, 0), 7);
// She joined on 1 Sep: the four weeks over before it are "before they joined", not weeks without work;
// the week holding the day is hers.
assert.equal(k.joined, "2026-09-01");
assert.deepEqual(k.weeks.filter((x) => x.before).map((x) => x.start), ["2026-08-03", "2026-08-10", "2026-08-17", "2026-08-24"]);
const invited = computeKpis({ ...taraData, person: { ...person, joined_at: null, created_at: at("2026-10-01") } });
assert.equal(invited.joined, "2026-10-01", "not joined yet: the day she was added");
assert.deepEqual(invited.weeks.filter((x) => x.before).map((x) => x.start), ["2026-08-03", "2026-08-10", "2026-08-17", "2026-08-24", "2026-08-31", "2026-09-14", "2026-09-21"],
  "a week with work in it (7 Sep: K10 and an hour) is never hidden as before they joined");

// #24 -----------------------------------------------------------------------------------------------
assert.deepEqual(k.backs.list.map((b) => `${b.task.id} ${b.e.kind} ${b.by}: ${b.e.reason}`), [
  "K5 reopened Arjun Mehta: One figure is off.", "K3 returned Neel Shah: Still off by ₹200.", "K3 returned Neel Shah: Totals don't match."], "#24 who sent it back and why, newest first");
assert.deepEqual(k.backs.byWhom.map((b) => `${b.name} ${b.n}`), ["Neel Shah 2", "Arjun Mehta 1"]);
assert.equal(k.backs.note, null, "no note: nobody is flagged");
const flaggedNeel = { ...taraData, people: people.map((p) => ({ ...p, flagged: p.id === neel })) };
assert.equal(computeKpis(flaggedNeel).backs.note, null, "flagged, but 2 of 3 (67%) is under 70%: no note");
const allNeel = structuredClone(flaggedNeel);
allNeel.tasks.find((t) => t.id === "K5")!.events.find((e) => e.kind === "reopened")!.actor_id = neel;
assert.equal(computeKpis(allNeel).backs.note, "Most send-backs came from Neel Shah, who sends work back more than other reviewers.", "#24 the note");

// #26 and the words ------------------------------------------------------------------------------------
const lines = (id: string) => k.rows.find((r) => r.f.t.id === id)!.lines.map((l) => l.text);
assert.deepEqual(lines("K2"), [
  "Given by Neel Shah", "Saw it after 4h", "Tara Rao moved it to In progress",
  "Deadline moved 16 Oct → 18 Oct by Neel Shah: “Client moved the meeting.”", "Tara Rao sent it for review", "Approved by Neel Shah (waited 1.8 days)"], "#26 K2's timeline");
assert.deepEqual(lines("K3").slice(2), [
  "Tara Rao sent it for review", "Tara Rao took it back from review", "Tara Rao sent it for review", "Sent back by Neel Shah: “Totals don't match.”",
  "Deadline passed (6 Oct)", "Tara Rao sent it for review", "Sent back by Neel Shah: “Still off by ₹200.”", "Tara Rao sent it for review", "Approved by Neel Shah (waited 5h)"],
  "#26 handed in after the deadline: the deadline passes between the lines");
assert.deepEqual(lines("K6").slice(-2), ["Deadline passed (21 Oct)", "Neel Shah asked for an update, answered after 2h"], "still open past the deadline");
assert.deepEqual(lines("K7").slice(-2), ["Neel Shah asked for an update, not answered within a day", "Deadline passed (23 Oct)"],
  "in review past its date is still open (D3): the deadline passed");
assert.deepEqual(lines("K8"), ["Given by Neel Shah", "Neel Shah removed the deadline", "Deadline moved 27 Oct → 29 Oct by Neel Shah: “Vendor holiday.”"]);
const e = (kind: KpiEvent["kind"], extra: Partial<KpiEvent> = {}): KpiEvent => ({ kind, at: at("2026-10-10"), ...extra });
assert.equal(eventText([e("to_do")], 0, "Ravi"), "Ravi moved it back to To do");
assert.equal(eventText([e("closed")], 0, "Ravi"), "Marked done by Ravi");
assert.equal(eventText([e("reopened")], 0, "Ravi"), "Reopened by Ravi", "no reason recorded: none shown");
assert.equal(eventText([e("due", { new_due: "2026-10-12" })], 0, "Ravi"), "Ravi set the deadline to 12 Oct");
assert.equal(eventText([e("due", { old_due: "2026-10-12", new_due: "2026-10-11" })], 0, "Ravi"), "Ravi moved the deadline earlier, 12 Oct → 11 Oct");
assert.deepEqual(k.rows.map((r) => `${r.f.t.id} ${r.result.label}`), [
  "K8 Due 29 Oct", "K7 1 day overdue", "K6 3 days overdue", "K12 On the due date", "K4 No deadline", "K11 1 day early", "K2 On the due date", "K1 2 days early", "K5 3 days late", "K3 2 days late"],
  "the table: her tasks, newest given first, with each one's result");

// D3: work waiting for review is already handed in, and the Late tab counts only what she handed in
// late, so it can never disagree with the split above (K7: sent 22 Oct, due 23 Oct, still in review).
const k7 = k.rows.find((r) => r.f.t.id === "K7")!;
assert.equal(k7.f.hDay, "2026-10-22", "in review: handed in the day she sent it, not “—”");
assert.equal(k7.late, false, "past its date, but the reviewer has it: not her lateness");
assert.equal(k.rows.filter((r) => r.late).length, k.split.final.late, "the Late tab and the split count the same tasks");
assert.equal(firstDue([e("due", { new_due: "2026-10-12" }), e("due", { old_due: "2026-10-12", new_due: "2026-10-14" })], "2026-10-14"), "2026-10-12", "a first date set later is the first deadline");
assert.equal(firstDue([], null), null, "no deadline, ever");
assert.equal(extensionOf([e("due", { new_due: "2026-10-12" })], 0), null, "a first date isn't an extension");
// The calendar's Undo (20261027110000_sendback_date_undo.sql): moved earlier, then straight back, no reason.
const undone = [e("due", { actor_id: "n", old_due: "2026-10-14", new_due: "2026-10-11" }), e("due", { actor_id: "n", old_due: "2026-10-11", new_due: "2026-10-14" })];
assert.equal(extensionOf(undone, 1), null, "an undone move earlier isn't an extension");
assert.equal(eventText(undone, 1, "Neel"), "Neel put the deadline back to 14 Oct");
assert.deepEqual(extensionOf([undone[0], { ...undone[1], reason: "More time." }], 1), { from: "2026-10-11", to: "2026-10-14", days: 3 },
  "the same dates with a reason are an Extend");
assert.equal(handIn([], at("2026-10-12")), at("2026-10-12"), "never sent for review: handed in when finished");

// Highlights: up to 5, in order, no adjectives.
assert.deepEqual(k.highlights, [
  "Finished 6 tasks; 3 of 5 on or before the deadline.", "1 open task hasn’t been seen yet. Typically saw a task within 30 min of being given it.",
  "2 finished tasks were sent back or reopened.", "2 overdue now; the oldest is 3 days late.", "Logged 8h on 4 days."]);
// Got it from fewer than 3 tasks: no typical time, only what's still waiting (K1 has one, K8 none).
const twoGiven = computeKpis({ ...taraData, tasks: taraData.tasks.filter((t) => t.id === "K1" || t.id === "K8") });
assert.deepEqual([twoGiven.given.n, twoGiven.speed.gotIt.n], [2, 1], "the typical time's sample: tasks with a Got it, not all given");
assert.equal(twoGiven.highlights[1], "1 open task hasn’t been seen yet.", "one task's time isn't a highlight");
const allTapped = computeKpis({ ...taraData, tasks: taraData.tasks.filter((t) => t.id === "K1") });
assert.equal(allTapped.highlights.some((h) => /seen|saw/.test(h)), false, "nothing waiting, too few to say: no seen line");

// #21–#25: Neel's page, from the tasks he gave -------------------------------------------------------------
const neelData: KpiData = {
  ...taraData,
  person: { ...person, id: neel, full_name: NAMES.neel, role: "manager", manager: null },
  tasks: [],
  given: SPECS.filter((s) => s.by === neel).map((s) => ({
    ...base(s), msgs: [],
    assignees: [...(s.tara === false ? [] : [tara]), ...(s.with ?? [])].map((id) => ({ id, assigned_at: id === tara ? s.a : s.created ?? s.a, acknowledged_at: null, planned_min: null })),
  })),
  time: [],
};
const g = computeKpis(neelData).giving!;
assert.equal(g.given, 10, "#21 given in the period (not K10)");
assert.equal(g.people, 2, "to Tara and Priya");
assert.equal(g.finishedCount, 7);
assert.deepEqual([g.finished.onTime, g.finished.withDue, g.finished.none], [5, 6, 1], "#21 finished on time: by the hand-in, whatever the review took; K4 had no deadline (7 = 6 + 1)");
assert.deepEqual({ reviews: g.reviews, within: g.withinTarget, timed: g.timed, time: g.reviewTime }, { reviews: 8, within: 7, timed: 8, time: 24 * H },
  "#22 reviews decided within 2 working days: all but K13 (4 working days)");
assert.deepEqual({ waiting: g.waiting, overdue: g.waitingOverdue, oldest: g.oldestWait }, { waiting: 1, overdue: 1, oldest: 2 }, "#22 K7 waits for his review now (2 days), past its date");
assert.deepEqual(g.madeLate.map((m) => `${m.task.id} ${m.handedIn} ${m.due} ${m.approved}`), ["K2 2026-10-18 2026-10-18 2026-10-20", "K13 2026-10-07 2026-10-08 2026-10-12"],
  "#23 made late by review: handed in on time, approved after the deadline");
assert.deepEqual(g.notMadeLate.map((m) => `${m.task.id} ${m.note}`), [
  "K3 Handed in 4 Oct, sent back, handed in again 8 Oct · due 6 Oct", "K7 Handed in 22 Oct · due 23 Oct · still waiting for their review"],
  "#23 traced: handed in on time but not counted (late after a send-back; still in review past the date)");
const near = (id: string, change: (t: KpiData["given"][number]) => void) => {
  const d = structuredClone(neelData);
  change(d.given.find((t) => t.id === id)!);
  return computeKpis(d).giving!.notMadeLate.map((m) => m.task.id);
};
assert.deepEqual(near("K3", (t) => { t.due_date = "2026-10-04"; }), ["K3", "K7"], "first handed in on the due date: on time");
assert.deepEqual(near("K3", (t) => { t.events = t.events.filter((e) => e.kind !== "returned"); }), ["K7"], "taken back by her, never sent back: not listed");
assert.deepEqual(near("K7", (t) => { t.due_date = "2026-10-21"; }), ["K3"], "in review, but handed in after its date: not listed");
assert.deepEqual(near("K7", (t) => { t.due_date = "2026-10-25"; }), ["K3"], "in review, handed in on time, not due yet: not listed");
assert.deepEqual([g.sentBack.length, g.rate, g.baseline, g.flagged], [2, 0.25, 0.25, false], "#25 sends back 2 of 8 against a typical 25%: no flag");
assert.deepEqual(g.sentBack.map((b) => `${b.task.id} ${b.to.join(", ")}: ${b.e.reason}`), ["K3 Tara Rao: Still off by ₹200.", "K3 Tara Rao: Totals don't match."]);
assert.deepEqual([g.extensions.length, g.extensions.reduce((s, x) => s + x.days, 0), g.asks], [3, 7, 3], "#21 his extensions (+days) and asks");
assert.equal(computeKpis(taraData).giving, null, "nothing given to others: no section");

// #25 the flag: 10 reviews, 5 send-backs, twice the typical rate.
assert.equal(isFlagged({ decided: 10, sent_back: 5 }, 0.25), true);
assert.equal(isFlagged({ decided: 10, sent_back: 5 }, 0.26), false, "under twice the typical rate");
assert.equal(isFlagged({ decided: 9, sent_back: 5 }, 0.1), false, "fewer than 10 reviews");
assert.equal(isFlagged({ decided: 20, sent_back: 4 }, 0.05), false, "fewer than 5 send-backs");
assert.equal(isFlagged({ decided: 10, sent_back: 5 }, null), false, "no typical rate to compare with");
const strict = structuredClone(neelData);
for (const t of strict.given) if (t.id === "K1") for (let i = 0; i < 4; i++)
  t.events.push(ev(["submitted", "2026-10-21", `1${i}:00`, tara]), ev(["returned", "2026-10-21", `1${i}:30`, neel, { reason: `Redo ${i}` }]));
const s = computeKpis(strict).giving!;
assert.deepEqual([s.reviews, s.sentBack.length, s.flagged], [12, 6, true], "12 reviews, 6 send-backs (50%) against 25%: flagged");

// person_kpis' own output for the rls.sql scenario --------------------------------------------------------
if (process.env.KPI_DUMP) {
  const dump = JSON.parse(readFileSync(process.env.KPI_DUMP, "utf8")) as { tara: KpiData; neel: KpiData };
  const fix = (d: KpiData) => ({ ...d, people: d.people.map((p) => ({ ...p, flagged: false })) });
  const t = computeKpis(fix(dump.tara));
  assert.equal(t.finished, 5, "dump: Tara finished 5");
  assert.deepEqual([t.split.final.early, t.split.final.on, t.split.final.late, t.split.final.none], [1, 1, 2, 1], "dump: against the final deadline");
  assert.deepEqual([t.split.first.early, t.split.first.on, t.split.first.late], [1, 0, 3], "dump: against the first");
  assert.equal(t.split.final.lateBy, 2);
  assert.deepEqual([t.quality.sentBack.n, t.quality.sentBack.times, t.quality.firstTime.n, t.quality.firstTime.of], [2, 2, 2, 4], "dump: sent back and first time");
  assert.deepEqual([t.extensions.count, t.extensions.days], [1, 2], "dump: one extension, 2 days");
  assert.equal(t.speed.waited.median, 14 * H, "dump: waited for review, typically 14h (1h, 5h, 23h, 48h)");
  assert.equal(t.speed.gotIt.median, 30 * 60_000, "dump: Got it within 30 min");
  assert.equal(t.workload.overdue, 2, "dump: K6 and K7 overdue now");
  assert.equal(t.hours.minutes, 210, "dump: 150 + 60 minutes, her own task too");
  assert.deepEqual([t.updates.asked, t.updates.answered], [1, 1]);
  const n = computeKpis(fix(dump.neel)).giving!;
  assert.equal(n.madeLate.map((m) => m.task.title).join(), "GST filing", "dump: made late by review");
  assert.equal(n.reviews, 4);
  console.log("person_kpis dump: checks passed");
}

// Done work always counts (the owner, 27 Oct): the owner's own case, 9 easy tasks and 1 hard one done on
// time; the manager deletes the hard one. It must still count, with who deleted it in its history, and
// the person's figures must not change.
const deletedHard = (d: KpiData): KpiData => ({
  ...d,
  tasks: d.tasks.map((t) =>
    t.id === "P1" ? { ...t, deleted_at: at("2026-10-23", "12:00"), events: [...t.events, ev(["binned", "2026-10-23", "12:00", neel])] } : t,
  ),
});
const before = computeKpis(ten("low"));
const after = computeKpis(deletedHard(ten("low")));
assert.deepEqual([after.finished, after.split.final.pct, after.byPriority.final.pct], [before.finished, before.split.final.pct, before.byPriority.final.pct],
  "deleting a finished Critical task changes nothing in the person's numbers");
const kept = after.rows.find((r) => r.f.t.id === "P1")!;
assert.deepEqual(kept.deleted, { by: "Neel Shah", day: "2026-10-23" }, "its row says who deleted it and when");
assert.equal(kept.lines.at(-1)!.text, "Deleted by Neel Shah", "and its history ends with it");
// Deleted while waiting for review: the work was handed in, so it counts as finished on that day.
const inReview: KpiData = {
  ...taraData,
  given: [],
  tasks: [{
    id: "R1", title: "Handed in, then deleted", priority: "high", status: "in_review", private: false, created_by: neel,
    created_at: at("2026-10-10", "09:00"), due_date: "2026-10-20", completed_at: null, deleted_at: at("2026-10-22", "09:00"),
    assigned_at: at("2026-10-10", "09:00"), acknowledged_at: at("2026-10-10", "09:30"), planned_min: null, minutes: 0, msgs: [],
    events: [ev(["submitted", "2026-10-19", "10:00", tara]), ev(["binned", "2026-10-22", "09:00", neel])],
  }],
};
const ir = computeKpis(inReview);
assert.deepEqual([ir.finished, ir.split.final.early, ir.workload.open, ir.workload.overdue], [1, 1, 0, 0],
  "a task deleted while waiting for review counts as handed in a day early, and is neither open nor overdue");
// Deleted before it was finished (it was kept for its hours): not finished, not open, not overdue.
const unfinished: KpiData = { ...inReview, tasks: [{ ...inReview.tasks[0], status: "in_progress", events: [ev(["binned", "2026-10-22", "09:00", neel])] }] };
const un = computeKpis(unfinished);
assert.deepEqual([un.finished, un.workload.open, un.workload.overdue, un.rows.length], [0, 0, 0, 0],
  "unfinished work in the bin is neither finished, open nor overdue, and isn't a row");
assert.equal(eventText([ev(["restored", "2026-10-24", "10:00", neel])], 0, "Neel"), "Brought back from the bin by Neel");

// Leave doesn't make work late (the owner, 27 Oct): due 20 Oct, handed in 23 Oct, 3 days after it. Days of
// her leave after the deadline don't count on a task that is hers alone; on a shared one they do.
const onLeave = (leave: KpiData["leave"], solo = true): KpiData => ({
  ...taraData,
  given: [],
  leave,
  tasks: [{
    id: "L1", title: "Stock audit", priority: "high", status: "done", private: false, created_by: neel,
    created_at: at("2026-10-10", "09:00"), due_date: "2026-10-20", completed_at: at("2026-10-23", "18:00"),
    assigned_at: at("2026-10-10", "09:00"), acknowledged_at: at("2026-10-10", "09:30"), planned_min: null, minutes: 0, msgs: [], solo,
    events: [ev(["submitted", "2026-10-23", "10:00", tara]), ev(["approved", "2026-10-23", "18:00", neel])],
  }],
});
const leaveOf = (d: KpiData) => {
  const kk = computeKpis(d);
  const row = kk.rows[0];
  return { o: kk.strip.final[0].o, late: kk.split.final.late, on: kk.split.final.on, lateBy: kk.split.final.lateBy, result: row.result.label,
    passed: row.lines.find((l) => l.text.startsWith("Deadline passed"))!, label: kk.strip.final[0].label, byPriority: kk.byPriority.final.late.map((x) => x.days) };
};
const noLeave = leaveOf(onLeave([]));
assert.deepEqual([noLeave.o, noLeave.late, noLeave.result, noLeave.passed.late], [3, 1, "3 days late", true], "no leave: 3 days late");
const two = leaveOf(onLeave([{ from: "2026-10-21", until: "2026-10-22" }]));
assert.deepEqual([two.o, two.late, two.lateBy, two.result, two.byPriority], [1, 1, 1, "1 day late", [1]], "2 of the 3 days on leave: 1 day late");
assert.equal(two.label, "Stock audit: 1 day late (handed in 23 Oct, due 20 Oct, 2 days on leave not counted)");
assert.deepEqual([two.passed.text, two.passed.late], ["Deadline passed (20 Oct); 2 days on leave after it, not counted as late", true]);
const all3 = leaveOf(onLeave([{ from: "2026-10-18", until: "2026-10-25" }]));
assert.deepEqual([all3.o, all3.late, all3.on, all3.result, all3.passed.late, all3.byPriority], [0, 0, 1, "On time · on leave", false, []],
  "every day after the deadline on leave: on time, counted as on the due date");
assert.equal(all3.label, "Stock audit: on time (handed in 23 Oct, due 20 Oct, 3 days on leave not counted)");
const split = leaveOf(onLeave([{ from: "2026-10-19", until: "2026-10-21" }, { from: "2026-10-23", until: "2026-10-23" }]));
assert.equal(split.o, 1, "two stretches of leave: only the 22nd counts");
const shared = leaveOf(onLeave([{ from: "2026-10-21", until: "2026-10-22" }], false));
assert.deepEqual([shared.o, shared.result], [3, "3 days late"], "someone else is on it too: leave doesn't change it");
const upToDue = leaveOf(onLeave([{ from: "2026-10-15", until: "2026-10-20" }]));
assert.equal(upToDue.o, 3, "leave up to the deadline changes nothing");
// Not a way out of lateness: leave you set yourself after the deadline, or a day you worked on it.
const lateSelf = leaveOf(onLeave([{ from: "2026-10-21", until: "2026-10-22", self: true }]));
assert.equal(lateSelf.o, 3, "leave she set herself once already late excuses nothing");
const earlySelf = leaveOf(onLeave([{ from: "2026-10-19", until: "2026-10-22", self: true, set: "2026-10-19" }]));
assert.equal(earlySelf.o, 1, "leave she set herself before the deadline still counts");
const stretched = leaveOf(onLeave([{ from: "2026-10-19", until: "2026-10-20", self: true, set: "2026-10-19" }, { from: "2026-10-21", until: "2026-10-22", self: true, set: "2026-10-23" }]));
assert.equal(stretched.o, 3, "her own leave stretched once already late excuses nothing");
const busy = onLeave([{ from: "2026-10-21", until: "2026-10-22" }]);
busy.tasks[0].msgs = [{ at: at("2026-10-22", "11:00"), reply: false }];
assert.equal(leaveOf(busy).o, 2, "a day she wrote on the task isn't a leave day for it");

console.log("kpi-check: all checks passed");
