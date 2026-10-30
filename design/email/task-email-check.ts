// The task emails (lib/taskEmail.ts), checked: node design/email/task-email-check.ts
import assert from "node:assert/strict";
import { taskEmail, type TaskLetter } from "../../lib/taskEmail.ts";

const base: TaskLetter = {
  kind: "assigned", to: { name: "Neha Joshi" }, actor: { name: "Anil Sharma" },
  task: { title: "GST return <b>Sept</b> & more", link: "https://inloop-beta.vercel.app/?task=t1" },
  priority: "critical", due: "Fri 30 Oct", withWhom: ["Priyanka"], note: "Reconcile 2B first.", company: null,
};

// Every kind has its own subject, names the task and links to it.
for (const kind of ["assigned", "due", "review", "sent_back", "extended"] as const) {
  const m = taskEmail({ ...base, kind, reason: kind === "sent_back" || kind === "extended" ? "Because." : null });
  assert.ok(m.subject.includes("GST return"), `${kind}: subject names the task`);
  assert.ok(m.html.includes(base.task.link) && m.text.includes(base.task.link), `${kind}: links to the task`);
  assert.ok(m.fromName.endsWith("via Inlooop"), `${kind}: from name`);
}
// What people type never becomes markup.
const m = taskEmail(base);
assert.ok(!m.html.includes("<b>Sept</b>"), "a task title is escaped in the html");
assert.ok(m.html.includes("&#60;b&#62;Sept"), "…as text");
// Critical shows its mark; no due date means no Due row.
assert.match(m.html, /! Critical/);
assert.ok(!taskEmail({ ...base, due: null }).html.includes(">Due<"), "no due date, no Due row");
console.log("task emails: all checks passed");
