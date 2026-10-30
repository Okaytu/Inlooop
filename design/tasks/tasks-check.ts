// The task list's shared rules (lib/tasks.ts): Got it pending, the hand-in's wait, and the search. node design/tasks/tasks-check.ts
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
const { filtersIn, gotItPending, listQuery, NO_FILTERS, reviewWait, search, TILES } = await import("../../lib/tasks.ts");

// Got it: waited on only while the work is to do or in progress.
const ravi = { id: "ravi", full_name: "Ravi Kumar", avatar_url: null, acknowledged_at: null, planned_min: null, spent_min: 0 };
assert.equal(gotItPending("todo", ravi), true);
assert.equal(gotItPending("in_progress", ravi), true);
assert.equal(gotItPending("in_review", ravi), false, "handed in");
assert.equal(gotItPending("done", ravi), false, "done");
assert.equal(gotItPending("todo", { ...ravi, acknowledged_at: "2026-10-21T05:00:00Z" }), false, "tapped");
assert.equal(gotItPending("todo", { acknowledged_at: "self" }), false, "the New task form's you");

// The tile counts exactly the tasks whose rows show the loop.
const task = (status: string) => ({ status, assignees: [ravi] }) as unknown as Parameters<(typeof TILES)["waiting"]>[0];
assert.deepEqual(["todo", "in_progress", "in_review", "done"].map((s) => TILES.waiting(task(s), "by_me", "kavita")), [true, true, false, false]);

// The wait, in working days (Monday to Saturday; 20 Oct is Dussehra).
assert.equal(reviewWait("Kavita", null, "2026-10-24"), "Waiting for Kavita’s review.", "Activity not loaded yet");
assert.equal(reviewWait("Kavita", "2026-10-24T05:00:00Z", "2026-10-24"), "Waiting for Kavita’s review since today.");
assert.equal(reviewWait("Kavita", "2026-10-21T05:00:00Z", "2026-10-24"), "Waiting for Kavita’s review since 21 Oct (3 working days).");
assert.equal(reviewWait("Kavita", "2026-10-23T05:00:00Z", "2026-10-24"), "Waiting for Kavita’s review since 23 Oct (1 working day).");
assert.equal(reviewWait("Kavita", "2026-10-19T05:00:00Z", "2026-10-21"), "Waiting for Kavita’s review since 19 Oct (1 working day).", "a holiday skipped");
assert.equal(reviewWait("Kavita", "2026-10-24T05:00:00Z", "2026-10-25"), "Waiting for Kavita’s review since 24 Oct.", "only a Sunday since");
// After 6:30 PM UTC it's the next day in India.
assert.equal(reviewWait("Kavita", "2026-10-23T19:00:00Z", "2026-10-24"), "Waiting for Kavita’s review since today.");

// Search: titles and tags first, then tasks found only in their description, with the words around it.
const meera = { id: "meera", full_name: "Meera Shah", avatar_url: null };
const found = (id: string, title: string, description: string, tags: string[] = []) =>
  ({ id, title, description, tags, status: "todo", priority: "medium", start_date: null, due_date: null, completed_at: null, created_by: meera, assignees: [] }) as Parameters<typeof search>[0][0];
const list = [
  found("a", "Call the bank", "Ask about the **Bharat Tiles** invoice"),
  found("b", "Bharat Tiles visit", ""),
  found("c", "GST return", "", ["Bharat"]),
  found("d", "Quarterly review", "Before that, chase the overdue invoice for Bharat Tiles, 3 lakh, and get it signed off by Friday at the latest please"),
];
const r = search(list, [], "bharat tiles");
assert.deepEqual(r.tasks.map((t) => t.id), ["b", "a", "d"], "the title first, then descriptions; marks don't break the words");
assert.equal(r.snippets.has("b"), false, "found by its title: no snippet");
assert.equal(r.snippets.get("a"), "Ask about the Bharat Tiles invoice");
assert.equal(r.snippets.get("d"), "…overdue invoice for Bharat Tiles, 3 lakh, and get it signed off by Friday at the latest…");
assert.deepEqual(search(list, [], "bharat").tasks.map((t) => t.id), ["b", "c", "a", "d"], "a tag counts as a title");
assert.equal(search(list, [], "nothing").tasks.length, 0);

// The list in the address: only what's on is said, it reads back the same, and nonsense is no filter.
const said = (tab: Parameters<typeof listQuery>[0], f: Partial<typeof NO_FILTERS>) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(listQuery(tab, { ...NO_FILTERS, ...f }))) if (v !== null) q.set(k, v);
  return q.toString();
};
assert.equal(said("to_me", {}), "");
assert.equal(said("by_me", { status: "in_progress", priority: "high", tag: "GST", starred: true }), "tab=by_me&status=in_progress&priority=high&tag=GST&starred=1");
assert.equal(said("to_me", { person: "ravi", tile: "overdue" }), "tab=to_me&person=ravi&tile=overdue", "the tab said with a person");
const all = { status: "in_review", priority: "critical", tag: "Bank & GST", starred: true, person: "ravi", tile: "waiting" } as const;
assert.deepEqual(filtersIn(new URLSearchParams(said("team", all))), all, "round trip");
assert.equal(JSON.stringify(filtersIn(new URLSearchParams())), JSON.stringify(NO_FILTERS), "same order: the page compares them as JSON");
assert.deepEqual(filtersIn(new URLSearchParams("status=gone&priority=urgent&tile=x&starred=yes&person=")), NO_FILTERS);

console.log("tasks-check: all passed");
