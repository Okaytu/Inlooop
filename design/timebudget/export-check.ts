// Conversation.txt's formal record (lib/export.ts, format in PLAN.md), checked: node design/timebudget/export-check.ts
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
const { conversationTxt, exportPlan } = await import("../../lib/export.ts");

const P = (id: string, full_name: string) => ({ id, full_name });
const [nit, ravi, priya] = [P("nit", "Nit Gami"), P("ravi", "Ravi Kumar"), P("priya", "Priya Nair")];
const msg = (sender: object, created_at: string, body: string, extra = {}) => ({
  sender, kind: "text", body, reply_to: null, attachments: [], created_at, edited_at: null, deleted_at: null, ...extra,
});
const budget = { id: "f1", file_name: "q4-budget.pdf", mime_type: "application/pdf", size: 120_000, duration_ms: null, uploaded_by: priya, created_at: "2026-10-20T05:28:00Z", download: "x" };
const voice = { id: "f2", file_name: "voice.webm", mime_type: "audio/webm", size: 9_000, duration_ms: 42_000, uploaded_by: ravi, created_at: "2026-10-21T04:00:00Z", download: "x" };
const input = {
  task: {
    title: "Q4 vendor report", description: "", priority: "high", status: "done", start_date: "2026-10-17", due_date: "2026-10-21", tags: [], private: false,
    created_by: nit,
    assignees: [
      { ...ravi, acknowledged_at: null, planned_min: 240, spent_min: 250 },
      { ...priya, acknowledged_at: null, planned_min: 120, spent_min: 111 },
    ],
    checklist: Array.from({ length: 5 }, (_, i) => ({ title: `Step ${i}`, note: "", assignee: null, due_date: null, done: true })),
    created_at: "2026-10-17T03:45:00Z", completed_at: "2026-10-21T10:40:00Z",
  },
  messages: [
    msg(ravi, "2026-10-20T05:12:00Z", "Draft is ready. Adding the freight numbers tonight."),
    msg(priya, "2026-10-20T05:28:00Z", "@Nit Gami the budget sheet is in.", {
      reply_to: { sender_name: "Ravi Kumar", body: "Draft is ready. Adding the freight numbers tonight.", deleted: false }, attachments: [budget],
    }),
    msg(ravi, "2026-10-20T05:35:00Z", "changed the status to In review", { kind: "activity" }),
    msg(nit, "2026-10-20T09:00:00Z", "sent this back", { kind: "activity" }),
    msg(nit, "2026-10-20T09:00:01Z", "Totals do not match."),
    msg(nit, "2026-10-21T03:30:00Z", "reopened this task", { kind: "activity" }),
    msg(nit, "2026-10-21T03:30:01Z", "Freight is missing.\nAdd it please."),
    msg(ravi, "2026-10-21T04:00:00Z", "Two lines\nhere", { edited_at: "2026-10-21T04:01:00Z", attachments: [voice] }),
    msg(priya, "2026-10-21T04:05:00Z", "", { deleted_at: "2026-10-21T04:06:00Z" }),
    msg(priya, "2026-10-21T04:07:00Z", "unsent", { status: "failed" }),
  ],
  attachments: [budget, voice],
  time: [],
};

const txt = conversationTxt(input as never, exportPlan(input as never), new Date("2026-10-22T06:00:00Z"));
assert.ok(txt.startsWith("\uFEFF"), "UTF-8 byte-order mark");
assert.ok(!/[^\r]\n/.test(txt) && txt.endsWith("\r\n"), "CRLF line endings only");
const lines = txt.slice(1).split("\r\n");
assert.deepEqual(lines.slice(0, 6), [
  "TASK      Q4 vendor report",
  "STATUS    Done · approved 21 Oct 2026",
  "ASSIGNED  Nit Gami → Ravi Kumar, Priya Nair",
  "DATES     17 Oct – 21 Oct 2026",
  "TIME      Ravi Kumar 4h 10m of 4h (over by 10m) · Priya Nair 1h 51m of 2h",
  "CHECKLIST 5 of 5 done",
]);
const after = (line: string, n = 4) => lines.slice(lines.indexOf(line), lines.indexOf(line) + n);
assert.deepEqual(after("================ Saturday 17 October 2026 ================", 3), [
  "================ Saturday 17 October 2026 ================", "", "09:15  Nit Gami created this task",
]);
// The plan's sample, line for line.
assert.deepEqual(after("================ Tuesday 20 October 2026 ================", 11), [
  "================ Tuesday 20 October 2026 ================",
  "",
  "10:42  Ravi Kumar",
  "       Draft is ready. Adding the freight numbers tonight.",
  "",
  '10:58  Priya Nair  (replying to Ravi: "Draft is ready…")',
  "       @Nit Gami the budget sheet is in.",
  "       [file] Files/Documents/20 Oct – Priya – q4-budget.pdf",
  "",
  "11:05  Ravi Kumar changed the status to In review",
  "",
]);
// A reopen's reason on its line (and not again as a message); edits, voice notes, deletions; unsent left out.
assert.ok(lines.includes('09:00  Nit Gami reopened this task: "Freight is missing. Add it please."'));
assert.ok(!lines.includes("       Freight is missing."));
assert.ok(lines.includes('14:30  Nit Gami sent this back: "Totals do not match."'));
assert.ok(!lines.includes("       Totals do not match."));
assert.deepEqual(after("09:30  Ravi Kumar  (edited)", 4), [
  "09:30  Ravi Kumar  (edited)", "       Two lines", "       here", "       [voice note 0:42] Files/Voice notes/21 Oct – Ravi – voice.webm",
]);
assert.deepEqual(after("09:35  Priya Nair", 2), ["09:35  Priya Nair", "       This message was deleted"]);
assert.ok(!txt.includes("unsent"));
// Every message's text sits 7 in, under the sender.
const LAYOUT = /^((TASK|STATUS|ASSIGNED|DATES|TIME|CHECKLIST) +\S|=+ .+ =+$|\d\d:\d\d  \S| {7}\S|Exported )/;
for (const l of lines) assert.ok(!l || LAYOUT.test(l), `layout: ${l}`);
// Exported without a file: named, not linked.
const without = conversationTxt({ ...input, missing: ["f1"] } as never, undefined, new Date());
assert.ok(without.includes("       [file] q4-budget.pdf (not included)"));
console.log("export record: all checks passed");
