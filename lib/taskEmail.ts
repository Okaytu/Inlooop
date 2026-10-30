// The emails a task sends: the same card as the invite (lib/inviteEmail.ts, the owner's pick of
// 18 Oct 2026), so every letter from Inlooop looks like the same company. Tables and inline styles,
// no pictures, Inlooop's colours only. One fluid column: 520px on a computer, the phone's width on a
// phone, where the wider rows drop out.
//
// Kinds, in the order they matter to someone reading their inbox:
//   assigned  you have been given a task
//   due       it is due in 2 days, tomorrow, or it is overdue
//   review    work you gave has been handed in
//   sent_back your work has been sent back, with the reason
//   extended  its deadline moved, with the reason
//
// Check: node design/email/task-email-check.ts
export type TaskLetter = {
  kind: "assigned" | "due" | "review" | "sent_back" | "extended";
  to: { name: string };
  actor: { name: string }; // who did it
  task: { title: string; link: string };
  priority: "low" | "medium" | "high" | "critical";
  due: string | null; // already written out, e.g. "Fri 30 Oct"
  firstDue?: string | null; // for extended: the date it moved from
  withWhom: string[]; // the other people on it, by first name
  reason?: string | null; // a send-back's or an extension's reason, in their words
  note?: string | null; // the task's own description, trimmed
  company: string | null;
};

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const first = (s: string) => s.trim().split(/\s+/)[0] ?? s;
const FONT = "Urbanist, 'Helvetica Neue', Helvetica, Arial, sans-serif";
const PRIORITY: Record<TaskLetter["priority"], { word: string; bg: string; ink: string }> = {
  critical: { word: "Critical", bg: "#791F1F", ink: "#FFFFFF" },
  high: { word: "High", bg: "#FCEBEB", ink: "#A32D2D" },
  medium: { word: "Medium", bg: "#FAEEDA", ink: "#854F0B" },
  low: { word: "Low", bg: "#EAF3DE", ink: "#3B6D11" },
};

// What the letter is about, in the person's own words: the subject line, the big line on the dark top,
// the sentence under it, and what the button says.
function words(l: TaskLetter) {
  const who = first(l.actor.name);
  const you = first(l.to.name);
  switch (l.kind) {
    case "assigned":
      return {
        subject: `${l.actor.name} gave you: ${l.task.title}`,
        head: `${you}, you have a new task`,
        intro: `${who} gave you this${l.due ? `, due ${l.due}` : ""}.`,
        button: "Open the task",
      };
    case "due":
      return {
        subject: `Due ${l.due}: ${l.task.title}`,
        head: `${you}, this is due ${l.due}`,
        intro: `${who} gave you this task. Let them know in the chat if it needs more time.`,
        button: "Open the task",
      };
    case "review":
      return {
        subject: `${l.actor.name} handed in: ${l.task.title}`,
        head: `${you}, this is waiting for you`,
        intro: `${who} handed this in. Approve it, or send it back and say what needs fixing.`,
        button: "Review the work",
      };
    case "sent_back":
      return {
        subject: `${l.actor.name} sent back: ${l.task.title}`,
        head: `${you}, this came back to you`,
        intro: `${who} sent it back and said why.`,
        button: "Open the task",
      };
    case "extended":
      return {
        subject: `Now due ${l.due}: ${l.task.title}`,
        head: `${you}, the deadline moved`,
        intro: `${who} moved it${l.firstDue ? ` from ${l.firstDue}` : ""} to ${l.due}, and said why.`,
        button: "Open the task",
      };
  }
}

export function taskEmail(l: TaskLetter) {
  const w = words(l);
  const where = l.company ? `${l.company}’s Inlooop` : "Inlooop";
  const p = PRIORITY[l.priority];
  const preheader = `${l.task.title}${l.due ? ` · due ${l.due}` : ""}`;
  const row = (label: string, value: string, cls = "") =>
    `<tr${cls}><td class="lab" valign="top" style="width:120px;padding:0 0 10px;font-size:15px;color:#5F5E5A">${label}</td><td valign="top" style="padding:0 0 10px;font-size:15px;color:#393939">${value}</td></tr>`;
  const rows = [
    row("Task", `<strong style="font-weight:500">${esc(l.task.title)}</strong>`),
    l.due ? row(l.kind === "extended" ? "Now due" : "Due", esc(l.due)) : "",
    row(
      "Priority",
      `<span style="display:inline-block;background:${p.bg};color:${p.ink};border-radius:999px;padding:3px 12px;font-size:13px">${l.priority === "critical" ? "! " : ""}${p.word}</span>`,
    ),
    l.withWhom.length ? row("With", esc(l.withWhom.join(", ")), ' class="wide"') : "",
    row(l.kind === "review" || l.kind === "sent_back" ? "From" : "Given by", esc(l.actor.name), ' class="wide"'),
  ].join("");

  // A quote block: the send-back or extension reason, or the task's own description.
  const quote = l.reason || l.note;
  const quoteBlock = quote
    ? `  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-bottom:20px"><tr>
    <td style="background:#F1EFE8;border-radius:18px;padding:12px 16px;font-size:15px;line-height:1.5;color:#393939">${esc(quote).replace(/\n/g, "<br>")}${l.reason ? `<div style="font-size:13px;color:#5F5E5A;padding-top:6px">${esc(l.actor.name)}</div>` : ""}</td>
  </tr></table>
`
    : "";

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light">
<meta name="format-detection" content="telephone=no,date=no,address=no,email=no">
<title>${esc(w.subject)}</title>
<link href="https://fonts.googleapis.com/css2?family=Urbanist:wght@400;500&amp;display=swap" rel="stylesheet">
<style>a[x-apple-data-detectors]{color:inherit!important;text-decoration:none!important;font:inherit!important}@media (max-width:560px){.outer{padding:18px 12px!important}.top{padding:22px 18px!important;border-radius:24px 24px 0 0!important}.body{padding:18px!important;border-radius:0 0 24px 24px!important}.hi{font-size:22px!important;padding-bottom:0!important}.brand{font-size:17px!important}.wide{display:none!important}.lab{width:96px!important}}</style>
</head>
<body style="margin:0;padding:0;background:#F7F6F2;font-family:${FONT};color:#393939">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#F7F6F2">
<tr><td align="center" class="outer" style="padding:36px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px;font-family:${FONT}">

<tr><td class="top" style="background:#393939;border-radius:28px 28px 0 0;padding:32px 34px 30px">
  <div class="brand" style="font-size:20px;font-weight:500;color:#FFFFFF">Inlooop</div>
  <div class="hi" style="font-size:28px;font-weight:500;line-height:1.2;color:#FFFFFF;padding:18px 0 18px">${esc(w.head)}</div>
  <div class="wide" style="font-size:15px;line-height:1.55;color:#BAB8B0">${esc(w.intro)}</div>
</td></tr>

<tr><td class="body" style="background:#FFFFFF;border-radius:0 0 28px 28px;padding:28px 34px 30px">
${quoteBlock}  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-bottom:10px">${rows}</table>
  <a href="${esc(l.task.link)}" style="display:block;background:#393939;color:#FFFFFF;text-decoration:none;font-size:16px;font-weight:500;border-radius:999px;padding:15px 24px;text-align:center">${esc(w.button)}</a>
  <div style="font-size:13px;line-height:1.5;color:#5F5E5A;padding-top:20px">Reply in the task’s chat so everyone on it can see. Replying to this email goes nowhere.</div>
</td></tr>

<tr><td style="padding:18px 8px 0;font-size:12px;line-height:1.55;color:#5F5E5A;text-align:center">
  Button not working? Copy this into your browser:<br><a href="${esc(l.task.link)}" style="color:#393939;word-break:break-all">${esc(l.task.link)}</a><br><br>
  You’re getting this because you’re on this task in ${esc(where)}. Turn these off in Inlooop under Profile.
</td></tr>

</table>
</td></tr>
</table>
</body></html>`;

  const text = [
    `Hi ${first(l.to.name)},`,
    "",
    w.intro,
    "",
    `  Task: ${l.task.title}`,
    ...(l.due ? [`  ${l.kind === "extended" ? "Now due" : "Due"}: ${l.due}`] : []),
    `  Priority: ${PRIORITY[l.priority].word}`,
    ...(l.withWhom.length ? [`  With: ${l.withWhom.join(", ")}`] : []),
    `  ${l.kind === "review" || l.kind === "sent_back" ? "From" : "Given by"}: ${l.actor.name}`,
    ...(quote ? ["", `"${quote}"`, ...(l.reason ? [`  ${l.actor.name}`] : [])] : []),
    "",
    `${w.button}:`,
    l.task.link,
    "",
    "Reply in the task's chat so everyone on it can see. Replying to this email goes nowhere.",
    `You're getting this because you're on this task in ${where}. Turn these off in Inlooop under Profile.`,
  ].join("\n");

  return { subject: w.subject, html, text, fromName: `${l.actor.name} via Inlooop` };
}
