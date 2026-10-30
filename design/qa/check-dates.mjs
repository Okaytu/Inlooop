// H013: a date in another year must keep its year, everywhere, and only once.
//   node design/qa/check-dates.mjs
// Node runs the .ts files straight (type stripping); the hook adds the extension their imports leave off.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

registerHooks({
  resolve: (spec, ctx, next) => next(spec.startsWith(".") && !/\.[a-z]+$/.test(spec) ? `${spec}.ts` : spec, ctx),
});

const { addDays, formatDay, formatDayYear, today, untilLabel } = await import("../../lib/utils.ts");
const { conversationTxt } = await import("../../lib/export.ts");

const year = /\d{4}/;
assert.doesNotMatch(formatDay(today()), year, "today shouldn't carry the year");
assert.doesNotMatch(untilLabel(addDays(today(), 10)), year, "a day this year shouldn't carry the year");
assert.match(formatDay("2062-10-26"), /2062/, "another year must show");
// The KPI pages always name the year, this one included, and never twice.
assert.equal(formatDayYear(today()).match(/\d{4}/g)?.length, 1, "formatDayYear names the year once");
assert.equal(formatDayYear("2062-10-26"), "26 Oct 2062");
assert.match(untilLabel("2062-10-26"), /2062/, "leave in another year must show it");

// The record names the year once per date, never "26 Oct 2062 2062".
const who = { id: "p1", full_name: "Prachi Bhosale", avatar_url: null };
const dates = (task) => {
  const txt = conversationTxt({
    task: {
      title: "Year typo", description: "", priority: "medium", status: "todo",
      start_date: null, due_date: null, tags: [], private: false, created_by: who,
      assignees: [], checklist: [], created_at: "2026-10-26T04:00:00.000Z", completed_at: null, ...task,
    },
    messages: [], attachments: [], time: [],
  });
  return txt.split(/\r?\n/).find((l) => l.startsWith("DATES"));
};
assert.equal(dates({ due_date: "2062-10-26" }), "DATES     Due 26 Oct 2062");
// A range names the year once, on the far end, whichever year it is.
assert.equal(dates({ start_date: "2062-10-20", due_date: "2062-10-26" }), "DATES     20 Oct – 26 Oct 2062");
assert.equal(dates({ start_date: "2062-12-28", due_date: "2063-01-03" }), "DATES     28 Dec 2062 – 3 Jan 2063");

console.log("H013 dates: ok");
