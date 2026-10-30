// The Ranking's scoring and grouping (lib/rank.ts), checked on hand-made people:
// node design/kpi/rank-check.ts
import assert from "node:assert/strict";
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
const { byOf, entryOf, groupsOf, percentile, rankGroup, teamsOf } = await import("../../lib/rank.ts");
type Entry = import("../../lib/rank.ts").Entry;
type KpiData = import("../../lib/types.ts").KpiData;
type KpiTask = import("../../lib/types.ts").KpiTask;

const H = 3_600_000;
const near = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) < 1e-9, `${what}: ${a} isn't ${b}`);

// Percentiles: the share of the others below, ties counting half ----------------------------------------

assert.equal(percentile(9, [1, 5, 5, 9]), 100, "ahead of everyone");
assert.equal(percentile(1, [1, 5, 5, 9]), 0, "behind everyone");
assert.equal(percentile(5, [1, 5, 5, 9]), 50, "1 below and 1 tied, of 3 others: (1 + ½) / 3");
assert.equal(percentile(2, [2, 2, 2]), 50, "all tied: half");
assert.equal(percentile(3, [3]), null, "no one else to compare with");
assert.equal(percentile(-Infinity, [-Infinity, -2, -1]), 0, "never answered: slower than any answer");

// People -------------------------------------------------------------------------------------------

const none = { critical: 0, high: 0, medium: 0, low: 0 };
const E = (name: string, o: Partial<Entry> = {}): Entry => ({
  person: { id: name, full_name: name, avatar_url: null },
  role: "employee",
  layer: null,
  manager: null,
  finished: 6,
  onTime: { n: 0, of: 0, pct: null },
  firstTime: { n: 0, of: 0, pct: null },
  work: { weight: 10, by: none },
  gotIt: { median: null, n: 0 },
  updates: { asked: 0, answered: 0, median: null },
  ...o,
});
const pc = (pct: number | null) => ({ n: 0, of: pct === null ? 0 : 10, pct });
const byName = (rs: ReturnType<typeof rankGroup>["ranked"]) => Object.fromEntries(rs.map((r) => [r.entry.person.full_name, r]));

// The weights: 40 / 25 / 20 / 15 --------------------------------------------------------------------------

{
  const { ranked } = rankGroup([
    E("Asha", { onTime: pc(80), firstTime: pc(60), work: { weight: 20, by: none }, gotIt: { median: 1 * H, n: 5 } }),
    E("Bilal", { onTime: pc(50), firstTime: pc(100), work: { weight: 10, by: none }, gotIt: { median: 2 * H, n: 5 } }),
  ]);
  const { Asha, Bilal } = byName(ranked);
  assert.deepEqual(
    [Asha.parts.onTime.value, Asha.parts.firstTime.value, Asha.parts.work.value, Asha.parts.quick.value],
    [80, 60, 100, 100],
    "Asha: her on-time and first-time %, more work than Bilal, quicker to see it",
  );
  near(Asha.score, 0.4 * 80 + 0.25 * 60 + 0.2 * 100 + 0.15 * 100, "Asha's score"); // 82
  near(Bilal.score, 0.4 * 50 + 0.25 * 100, "Bilal's score: no points for work or speed"); // 45
  assert.deepEqual([Asha.shown, Asha.rank, Bilal.shown, Bilal.rank], [82, 1, 45, 2]);
  near(Asha.parts.onTime.points, 32, "points = value × share");
  assert.deepEqual([Asha.parts.onTime.share, Asha.parts.quick.share], [0.4, 0.15]);
  assert.equal(Asha.others, 1);
}

// Re-normalising: a part with nothing to go on is left out, the others share its weight ----------------

{
  const { ranked } = rankGroup([
    E("Chen", { onTime: pc(90), firstTime: pc(null), work: { weight: 10, by: none }, gotIt: { median: 1 * H, n: 5 } }),
    E("Dev", { onTime: pc(90), firstTime: pc(90), work: { weight: 10, by: none }, gotIt: { median: 1 * H, n: 5 } }),
  ]);
  const { Chen, Dev } = byName(ranked);
  assert.equal(Chen.parts.firstTime.value, null, "none of Chen's tasks was reviewed");
  assert.deepEqual([Chen.parts.firstTime.share, Chen.parts.firstTime.points], [0, 0]);
  near(Chen.parts.onTime.share, 40 / 75, "on time's share of what's left");
  near(Chen.parts.onTime.share + Chen.parts.work.share + Chen.parts.quick.share, 1, "the shares still make the whole");
  near(Chen.score, (90 * 40 + 50 * 20 + 50 * 15) / 75, "tied with Dev on work and speed: 50 each"); // 71.33
  assert.equal(Chen.shown, 71);
  near(Dev.score, 0.4 * 90 + 0.25 * 90 + 0.2 * 50 + 0.15 * 50, "Dev's score"); // 76
  // Alone in a group: the parts that compare people have no one to compare with.
  const [solo] = rankGroup([E("Esha", { onTime: pc(70), firstTime: pc(50) })]).ranked;
  assert.deepEqual([solo.parts.work.value, solo.parts.quick.value], [null, null]);
  near(solo.score, (70 * 40 + 50 * 25) / 65, "on time and first time alone");
  // Nothing at all to go on: not ranked, with why.
  const blank = rankGroup([E("Farid")]);
  assert.deepEqual([blank.ranked.length, blank.waiting[0].reason], [0, "nothing to score yet: no deadlines, no reviews and no one to compare with"]);
}

// Quick to respond: Got it and update answers, each a percentile, averaged ---------------------------

{
  const ask = (answered: number, median: number | null) => ({ asked: 2, answered, median });
  const { ranked } = rankGroup([
    E("Gita", { gotIt: { median: 10 * 60_000, n: 5 }, updates: ask(2, 1 * H) }),
    E("Hari", { gotIt: { median: 1 * H, n: 5 }, updates: ask(2, 3 * H) }),
    E("Ira", { gotIt: { median: 2 * H, n: 5 } }), // nobody asked her for an update
    E("Jai", { gotIt: { median: 2 * H, n: 5 }, updates: ask(0, null) }), // asked, never answered within a day
  ]);
  const { Gita, Hari, Ira, Jai } = byName(ranked);
  assert.deepEqual([Gita.quick.gotIt, Gita.quick.updates, Gita.parts.quick.value], [100, 100, 100], "quickest at both");
  near(Hari.quick.gotIt!, 200 / 3, "Hari: ahead of Ira and Jai on Got it");
  assert.equal(Hari.quick.updates, 50, "ahead of Jai, behind Gita");
  assert.equal(Hari.parts.quick.value, Math.round((200 / 3 + 50) / 2));
  assert.deepEqual([Ira.quick.gotIt, Ira.quick.updates, Ira.parts.quick.value], [100 / 6, null, 17], "no update asks: Got it alone (tied with Jai)");
  assert.deepEqual([Jai.quick.updates, Jai.parts.quick.value], [0, Math.round((100 / 6 + 0) / 2)], "an ask never answered is the slowest");
}

// Work finished: the priority weight, against the others --------------------------------------------

{
  const w = (weight: number) => ({ work: { weight, by: none } });
  const { ranked } = rankGroup([E("Kiran", w(30)), E("Lata", w(12)), E("Mani", w(12)), E("Nisha", w(4))]);
  const { Kiran, Lata, Mani, Nisha } = byName(ranked);
  assert.deepEqual([Kiran.parts.work.value, Lata.parts.work.value, Mani.parts.work.value, Nisha.parts.work.value], [100, 50, 50, 0], "ties count half");
}

// The 5-task rule -----------------------------------------------------------------------------------

{
  const { ranked, waiting } = rankGroup([
    E("Om", { finished: 5, onTime: pc(100), work: { weight: 5, by: none } }),
    E("Pia", { finished: 4, onTime: pc(100), work: { weight: 400, by: none } }),
    E("Ravi", { finished: 1 }),
    E("Sara", { finished: 0 }),
    E("Tej", { finished: 9, onTime: pc(80), work: { weight: 50, by: none } }),
  ]);
  assert.deepEqual(ranked.map((r) => r.entry.person.full_name).sort(), ["Om", "Tej"], "5 finished tasks is enough");
  assert.deepEqual(
    waiting.map((w) => [w.entry.person.full_name, w.reason]),
    [["Pia", "4 finished tasks; 5 needed"], ["Ravi", "1 finished task; 5 needed"], ["Sara", "0 finished tasks; 5 needed"]],
  );
  assert.equal(byName(ranked).Om.parts.work.value, 0, "only the ranked are compared: Pia's 400 doesn't count");
  assert.equal(byName(ranked).Om.others, 1);
}

// Shared ranks ----------------------------------------------------------------------------------------

{
  const { ranked } = rankGroup([
    E("Uma", { onTime: pc(70) }),
    E("Zoya", { onTime: pc(80) }),
    E("Vik", { onTime: pc(80) }),
    E("Yash", { onTime: pc(60) }),
  ]);
  // The same work (all tied at 50) and nothing else to go on: (on time × 40 + 50 × 20) / 60.
  assert.deepEqual(
    ranked.map((r) => [r.entry.person.full_name, r.shown, r.rank]),
    [["Vik", 70, 1], ["Zoya", 70, 1], ["Uma", 63, 3], ["Yash", 57, 4]],
    "equal scores share a rank (by name within it); the next rank skips",
  );
  // Equal once rounded: 74.1 and 73.8 both show 74.
  const a = rankGroup([E("A", { onTime: pc(100), firstTime: pc(52) }), E("B", { onTime: pc(100), firstTime: pc(51) })]).ranked;
  assert.ok(a[0].score !== a[1].score);
  assert.deepEqual(a.map((r) => [r.shown, r.rank]), [[74, 1], [74, 1]], "rounded scores that match share a rank");
}

// The three groupings ------------------------------------------------------------------------------

{
  const neel = { id: "neel", full_name: "Neel Shah" };
  const arjun = { id: "arjun", full_name: "Arjun Mehta" };
  const people = [
    E("Arjun", { role: "top_management" }),
    E("Neel", { role: "manager", manager: arjun }),
    E("Tara", { manager: neel }),
    E("Priya", { manager: neel }),
    E("Ravi", { manager: arjun }),
  ];
  const names = (g: { entries: Entry[] }) => g.entries.map((e) => e.person.full_name);
  const level = groupsOf(people, "level", null);
  assert.deepEqual(level.map((g) => [g.key, names(g)]), [
    ["top_management", ["Arjun"]],
    ["manager", ["Neel"]],
    ["employee", ["Tara", "Priya", "Ravi"]],
  ], "same level: Top with Top, managers with managers, employees with employees");
  assert.deepEqual(groupsOf(people.slice(2), "level", null).map((g) => g.key), ["employee"], "a level with nobody on it isn't shown");
  assert.deepEqual(groupsOf(people, "company", null).map(names), [["Arjun", "Neel", "Tara", "Priya", "Ravi"]], "whole company: everyone");
  assert.deepEqual(groupsOf(people, "team", "neel").map(names), [["Tara", "Priya"]], "same team: Neel's direct reports, not Neel");
  assert.deepEqual(groupsOf(people, "team", "arjun").map(names), [["Neel", "Ravi"]], "a manager in Arjun's team sits beside an employee");
  assert.deepEqual(groupsOf(people, "team", null), [], "no team picked: nothing");
  assert.deepEqual(teamsOf(people), [{ ...arjun, n: 2 }, { ...neel, n: 2 }], "the teams on offer, by their manager's name");
  assert.deepEqual([byOf("company"), byOf("team"), byOf("level"), byOf(undefined), byOf("x")], ["company", "team", "level", "level", "level"]);
}

// From a KPI page's numbers (computeKpis): the same F, on time and first time --------------------------

{
  const at = (day: string, hm = "10:00") => `${day}T${hm}:00+05:30`;
  const task = (id: string, priority: KpiTask["priority"], due: string | null, done: string | null, events: [KpiTask["events"][number]["kind"], string][]): KpiTask => ({
    id,
    title: id,
    priority,
    status: done ? "done" : "in_progress",
    private: false,
    created_by: "neel",
    created_at: at("2026-10-01", "09:00"),
    due_date: due,
    completed_at: done && at(done, "18:00"),
    events: events.map(([kind, day]) => ({ kind, at: at(day), actor_id: kind === "submitted" ? "tara" : "neel" })),
    msgs: [],
    assigned_at: at("2026-10-01", "09:00"),
    acknowledged_at: at("2026-10-01", "09:30"),
    planned_min: null,
    minutes: 0,
    solo: true,
  });
  const data: KpiData = {
    period: { from: "2026-09-30", to: "2026-10-29", since: "2026-08-03", today: "2026-10-29" },
    person: {
      id: "tara",
      full_name: "Tara Rao",
      avatar_url: null,
      role: "employee",
      layer: "Associates",
      manager: { id: "neel", full_name: "Neel Shah" },
      departments: [],
      joined_at: at("2026-01-01"),
      created_at: at("2026-01-01"),
      deactivated_at: null,
      away_until: null,
    },
    tasks: [
      task("T1", "critical", "2026-10-10", "2026-10-10", [["submitted", "2026-10-09"], ["approved", "2026-10-10"]]), // on time, first time
      task("T2", "high", "2026-10-10", "2026-10-12", [["submitted", "2026-10-12"], ["approved", "2026-10-12"]]), // late, first time
      task("T3", "medium", null, "2026-10-13", [["closed", "2026-10-13"]]), // no deadline, no review
      task("T4", "low", "2026-10-15", "2026-10-16", [["submitted", "2026-10-14"], ["returned", "2026-10-14"], ["submitted", "2026-10-15"], ["approved", "2026-10-16"]]), // on the day, sent back
      task("T5", "low", "2026-10-20", "2026-10-19", [["submitted", "2026-10-19"], ["approved", "2026-10-19"]]), // early, first time
      task("T6", "high", "2026-11-05", null, [["started", "2026-10-02"]]), // still open: not F
    ],
    given: [],
    time: [],
    leave: [],
    people: [{ id: "neel", full_name: "Neel Shah", flagged: false }],
    reviews_baseline: null,
  };
  const e = entryOf(data);
  assert.equal(e.finished, 5);
  assert.deepEqual(e.work, { weight: 8 + 4 + 2 + 1 + 1, by: { critical: 1, high: 1, medium: 1, low: 2 } }, "Σ WEIGHT over F, the open High left out");
  assert.deepEqual(e.onTime, { n: 3, of: 4, pct: 75 }, "#3 against the final deadline, over F with one");
  assert.deepEqual(e.firstTime, { n: 3, of: 4, pct: 75 }, "#13 over the reviewed");
  assert.deepEqual(e.gotIt, { median: 30 * 60_000, n: 6 }, "#9 over the tasks given in the period");
  assert.deepEqual([e.role, e.layer, e.manager?.id], ["employee", "Associates", "neel"]);
}

console.log("rank-check: all checks passed");
