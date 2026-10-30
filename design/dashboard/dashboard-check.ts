// The team dashboard's card words and rules (lib/dashboard.ts), checked: node design/dashboard/dashboard-check.ts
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
const { askedLine, canAsk, canExtend, column, lateBy, latestUpdate, reminderNote, waitingLine } = await import("../../lib/dashboard.ts");

const today = "2026-10-24";
const kavita = { id: "kavita", full_name: "Kavita Rao" };
const ravi = { id: "ravi", full_name: "Ravi Kumar", acknowledged_at: null };
const task = (over = {}) => ({
  id: "t1", title: "GST return", priority: "high", status: "in_progress", due_date: "2026-10-20", first_due: "2026-10-20",
  mine: true, update_asked_at: null, handed_in_at: null, created_at: "2026-10-21T04:00:00Z", created_by: kavita,
  assignees: [ravi], last_event: null, last_message: null, ...over,
}) as Parameters<typeof latestUpdate>[0];

// Columns: overdue, today, tomorrow, in 2 days, then the rest of the week.
assert.deepEqual(["2026-10-20", "2026-10-24", "2026-10-25", "2026-10-26", "2026-10-27", "2026-10-31"].map((d) => column({ due_date: d }, today)),
  [0, 1, 2, 3, 4, 4]);
assert.equal(lateBy({ due_date: "2026-10-20" }, today), "4 days late");
assert.equal(lateBy({ due_date: "2026-10-23" }, today), "1 day late");

// In review after its due date, the wait is the reviewer's.
const inReview = task({ status: "in_review", handed_in_at: "2026-10-21T05:00:00Z" });
assert.equal(waitingLine(inReview, today, "nit"), "Handed in 21 Oct · waiting for Kavita’s review, 3 days");
assert.equal(waitingLine(inReview, today, "kavita"), "Handed in 21 Oct · waiting for your review, 3 days");
assert.equal(waitingLine(task({ status: "in_review", handed_in_at: "2026-10-24T05:00:00Z" }), today, "nit"),
  "Handed in 24 Oct · waiting for Kavita’s review, since today");
assert.equal(waitingLine(task({ status: "in_review", handed_in_at: "2026-10-21T05:00:00Z", due_date: "2026-10-24" }), today, "nit"), null, "not late yet");
assert.equal(waitingLine(task(), today, "nit"), null, "not in review");

// The latest update: the newer of the last change and the last message; text only for the people on it.
const said = { sender: "Ravi", at: "2026-10-23T05:00:00Z", body: "Sent the sheet", voice: false };
const moved = { kind: "due", at: "2026-10-22T05:00:00Z", actor: "Kavita", new_due: "2026-10-28" } as const;
assert.deepEqual(latestUpdate(task({ last_message: said, last_event: moved }), today), { who: "Ravi:", what: "Sent the sheet", at: said.at });
assert.deepEqual(latestUpdate(task({ last_message: { ...said, body: null } }), today), { who: "Ravi", what: "wrote in the chat", at: said.at });
assert.deepEqual(latestUpdate(task({ last_message: { ...said, body: null, voice: true } }), today).what, "sent a voice note");
assert.deepEqual(latestUpdate(task({ last_message: { ...said, body: "", voice: true } }), today).what, "sent a voice note");
assert.deepEqual(latestUpdate(task({ last_message: said, last_event: { ...moved, at: "2026-10-24T05:00:00Z" } }), today),
  { who: "Kavita", what: "moved the due date to 28 Oct", at: "2026-10-24T05:00:00Z" });
assert.deepEqual(latestUpdate(task({ last_event: { kind: "started", at: said.at, actor: null, new_due: null } }), today).what, "Started it",
  "nobody signed in: no name");
assert.deepEqual(latestUpdate(task({ last_event: { ...moved, new_due: null } }), today).what, "removed the due date");
assert.deepEqual(latestUpdate(task(), today), { who: null, what: "No update since it was given, 3 days ago", at: null });
assert.equal(latestUpdate(task({ created_at: "2026-10-24T03:00:00Z" }), today).what, "No update since it was given today");
assert.equal(latestUpdate(task({ created_at: "2026-10-23T03:00:00Z" }), today).what, "No update since it was given yesterday");

// Extend: you gave it, still being worked on, overdue or due within 2 days. Ask: you aren't on it, still being worked on.
assert.equal(canExtend(task(), today), true);
assert.equal(canExtend(task({ due_date: "2026-10-26" }), today), true);
assert.equal(canExtend(task({ due_date: "2026-10-27" }), today), false);
assert.equal(canExtend(task({ mine: false }), today), false);
assert.equal(canExtend(task({ status: "in_review" }), today), false);
assert.equal(canAsk(task(), "kavita"), true);
assert.equal(canAsk(task(), "ravi"), false);
assert.equal(canAsk(task({ status: "in_review" }), "kavita"), false);

// The "In 2 days" note: the reminder goes out at 9 AM India time (03:30 UTC), then it has gone.
assert.equal(reminderNote(today, "2026-10-23T19:00:00Z"), "Reminder goes out at 9 AM", "12:30 AM");
assert.equal(reminderNote(today, "2026-10-24T03:29:59Z"), "Reminder goes out at 9 AM", "8:59 AM");
assert.equal(reminderNote(today, "2026-10-24T03:30:00Z"), "Reminder went out at 9 AM", "9 AM");
assert.equal(reminderNote(today, "2026-10-24T09:45:00Z"), "Reminder went out at 9 AM", "3:15 PM");

// Asked for an update in the last hour (read at 4 PM): no button, and "You" only for an ask from this card.
const at = "2026-10-24T10:30:00Z";
assert.equal(askedLine(task(), at), null, "never asked");
assert.equal(askedLine(task({ update_asked_at: "2026-10-24T09:29:00Z" }), at), null, "61 minutes ago: ask again");
assert.equal(askedLine(task({ update_asked_at: "2026-10-24T09:57:00Z" }), at), "Asked for an update at 3:27 PM", "after a reload");
assert.equal(askedLine(task(), at, "2026-10-24T10:31:00Z"), "You asked for an update at 4:01 PM", "before the refresh");
assert.equal(askedLine(task({ update_asked_at: "2026-10-24T10:30:59Z" }), "2026-10-24T10:31:05Z", "2026-10-24T10:31:00Z"),
  "You asked for an update at 4:00 PM", "the database's time once it's in");
assert.equal(askedLine(task({ update_asked_at: "2026-10-24T11:40:00Z" }), "2026-10-24T11:41:00Z", "2026-10-24T10:31:00Z"),
  "Asked for an update at 5:10 PM", "an hour on, someone else's");
assert.equal(askedLine(task({ update_asked_at: "2026-10-24T10:30:59Z" }), "2026-10-24T11:32:00Z", "2026-10-24T10:31:00Z"), null,
  "your hour has run");

console.log("dashboard-check: all passed");
