// Export a finished task: one .zip holding a folder named after the task with Report.pdf (built here
// with jspdf, loaded only when exporting), Conversation.txt (a formal record) and the files, each named
// "17 Oct – Esha – quotes.pdf". Built in the browser; no React, no Supabase. It's an archive, so dates
// are always absolute ("17 Oct 2026", never "Today") and in India time.
// ponytail: everything is held in memory; stream to disk if exports ever pass a few hundred MB.
import { APP_NAME, TIMEZONE } from "./config";
import { plainOf } from "./richtext";
import type { Priority, Status } from "./types";
import { clock, dayOf, fileSize, firstName, formatDay, isMedia, isVoice } from "./utils";
import { zip, zipNames, type ZipEntry } from "./zip";

// What the export reads. Task, Message, Attachment and Phase 8's Thread.time all fit as they are:
// exportTask({ task, messages: thread.messages, attachments: thread.attachments, time: thread.time }, …)
type Who = { id: string; full_name: string };
export type ExportFile = {
  id: string;
  file_name: string;
  mime_type: string;
  size: number;
  duration_ms: number | null; // a voice note's length
  uploaded_by: Who;
  created_at: string;
  download?: string; // the signed link that always downloads
};
type ExportMessage = {
  sender: Who;
  kind: "text" | "activity";
  body: string;
  reply_to: { sender_name: string; body: string; deleted: boolean } | null;
  attachments: ExportFile[];
  created_at: string;
  edited_at: string | null;
  deleted_at: string | null;
  status?: string; // still sending, or not sent: left out
};
export type ExportInput = {
  task: {
    title: string;
    description: string;
    priority: Priority;
    status: Status;
    start_date: string | null;
    due_date: string | null;
    tags: string[];
    private: boolean;
    created_by: Who;
    // planned_min: the time planned for them (null: none); spent_min: their finished minutes.
    assignees: (Who & { acknowledged_at: string | null; planned_min: number | null; spent_min: number })[];
    checklist: { title: string; note: string; assignee: Who | null; due_date: string | null; done: boolean }[];
    created_at: string;
    completed_at: string | null;
  };
  messages: ExportMessage[]; // oldest first, as the thread loads them
  attachments: ExportFile[]; // all the task's files, those added with the task (no message) included
  time: { person: Who; minutes: number | null }[]; // time entries (null while running): for anyone not assigned who logged time
  missing?: string[]; // ids of files to export without ("Export without it"): listed as "(not included)"
};

export type ExportEntry =
  | { path: string; kind: "report" }
  | { path: string; kind: "text" }
  | { path: string; kind: "file"; attachment: ExportFile };
export type ExportPlan = { folder: string; zipName: string; entries: ExportEntry[]; size: number }; // size: the files' bytes

// Labels as in components/ui (a React module, so not imported here).
const STATUS: Record<Status, string> = { todo: "To do", in_progress: "In progress", in_review: "In review", done: "Done" };
const PRIORITY: Record<Priority, string> = { critical: "Critical", high: "High", medium: "Medium", low: "Low" };

// At most `max` UTF-16 units (what zipNames' 150 and Windows' 260 count), cut by whole characters:
// never half an emoji, or a Hindi letter without its vowel sign.
const SEG = new Intl.Segmenter("en", { granularity: "grapheme" });
const cut = (s: string, max: number) => {
  if (s.length <= max) return s;
  let kept = "";
  for (const { segment } of SEG.segment(s)) {
    if (kept.length + segment.length > max - 1) break;
    kept += segment;
  }
  return kept.trimEnd() + "…";
};
// A long file name keeps its extension, so "17 Oct – Esha – " survives zipNames' 150-character cut.
const shorten = (name: string) => {
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 && name.length - dot <= 10 ? name.slice(dot) : "";
  return cut(name.slice(0, name.length - ext.length), 60 - ext.length) + ext;
};
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
// The start of a quoted message on one line, cut at a word: "Draft is ready…".
const quote = (s: string, max = 20) => {
  const one = oneLine(s);
  if (one.length <= max) return one;
  const head = cut(one, max + 2).slice(0, -1);
  const space = head.lastIndexOf(" ");
  return (space > max / 2 ? head.slice(0, space) : head).replace(/[\s.,;:!?…]+$/, "") + "…";
};

const LONG = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const longDay = (day: string) => {
  const p = Object.fromEntries(LONG.formatToParts(new Date(`${day}T00:00:00Z`)).map((x) => [x.type, x.value]));
  return `${p.weekday} ${p.day} ${p.month} ${p.year}`; // "Saturday 17 October 2026", the same in every browser
};
const H23 = new Intl.DateTimeFormat("en-GB", { timeZone: TIMEZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const hm = (iso: string | Date) => {
  const p = Object.fromEntries(H23.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${p.hour}:${p.minute}`; // "09:05": always five wide, so the record's text lines up under it
};
const DMY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const DM = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const date = (day: string) => DMY.format(new Date(`${day}T00:00:00Z`)); // "17 Oct 2026": the record always names the year, once
const dayMonth = (day: string) => DM.format(new Date(`${day}T00:00:00Z`)); // "17 Oct": only for the near end of a range the far end dates
const when = (iso: string) => `${date(dayOf(iso))}, ${clock(iso)}`; // "17 Oct 2026, 10:42 AM"
const dates = (start: string | null, due: string | null) =>
  start && due
    ? `${start.slice(0, 4) === due.slice(0, 4) ? dayMonth(start) : date(start)} – ${date(due)}` // "17 Oct – 21 Oct 2026"
    : due ? `Due ${date(due)}` : start ? `Starts ${date(start)}` : "No dates";
const hours = (min: number) => (min < 60 ? `${min}m` : `${Math.floor(min / 60)}h${min % 60 ? ` ${min % 60}m` : ""}`); // as in the task panel
const mmss = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor((ms / 1000) % 60)).padStart(2, "0")}`; // as in the chat

const sent = (messages: ExportMessage[]) => messages.filter((m) => !m.status);
const FOLDERS = ["Documents", "Photos and videos", "Voice notes"] as const;
const folderOf = (a: ExportFile) => (isVoice(a) ? FOLDERS[2] : isMedia(a) ? FOLDERS[1] : FOLDERS[0]);

// Every file once (the thread's list and the messages' own); filesOf leaves out any exported without.
const allFiles = ({ messages, attachments }: ExportInput) =>
  [...new Map([...attachments, ...sent(messages).flatMap((m) => m.attachments)].map((a) => [a.id, a])).values()];
const filesOf = (input: ExportInput) => allFiles(input).filter((a) => !input.missing?.includes(a.id));

// The zip's layout: "<task title>/Report.pdf", "/Conversation.txt", "/Files/<folder>/<name>". Paths are
// relative to the folder. zipNames per folder: no "/" or "..", nothing Windows refuses, "(2)" for repeats.
// The title folder stays to 50 characters and each file near 80, so paths fit Windows' 260.
export function exportPlan(input: ExportInput): ExportPlan {
  const files = filesOf(input);
  const entries: ExportEntry[] = [
    { path: "Report.pdf", kind: "report" },
    { path: "Conversation.txt", kind: "text" },
  ];
  for (const folder of FOLDERS) {
    const list = files.filter((a) => folderOf(a) === folder);
    const names = zipNames(list.map((a) => `${formatDay(dayOf(a.created_at))} – ${firstName(a.uploaded_by.full_name)} – ${shorten(a.file_name)}`));
    list.forEach((a, i) => entries.push({ path: `Files/${folder}/${names[i]}`, kind: "file", attachment: a }));
  }
  const folder = zipNames([cut(input.task.title, 50)])[0];
  return { folder, zipName: `${folder}.zip`, entries, size: files.reduce((n, a) => n + a.size, 0) };
}

const pathsOf = (plan: ExportPlan) => new Map(plan.entries.flatMap((e) => (e.kind === "file" ? [[e.attachment.id, e.path] as const] : [])));
// Files added with the task itself: on the task but in no message.
function taskFiles(input: ExportInput) {
  const inChat = new Set(sent(input.messages).flatMap((m) => m.attachments.map((a) => a.id)));
  return input.attachments.filter((a) => !inChat.has(a.id));
}

// reopen_task writes "sent this back" (from review) or "reopened this task" (from done) and the creator's
// reason (a text message) in one transaction. An assignee's take-back writes "took this back from review"
// with no reason; only a text from the same person within 2 seconds counts.
function reasonFor(list: ExportMessage[], i: number) {
  const [m, next] = [list[i], list[i + 1]];
  const ok =
    (m.body === "reopened this task" || m.body === "sent this back") && next?.kind === "text" && next.sender.id === m.sender.id && !next.deleted_at && next.body &&
    Date.parse(next.created_at) - Date.parse(m.created_at) < 2000;
  return ok ? next.body : null;
}

// Each assignee's finished minutes against their plan, then anyone else who logged time (the person
// who gave it, someone since taken off), from the entries (a running timer's null is skipped).
type TimeRow = { name: string; spent: number; planned: number | null };
function timeRows({ task, time }: ExportInput): TimeRow[] {
  const rows: TimeRow[] = task.assignees.map((a) => ({ name: a.full_name, spent: a.spent_min, planned: a.planned_min }));
  const others = new Map<string, TimeRow>();
  for (const { person, minutes } of time) {
    if (!minutes || task.assignees.some((a) => a.id === person.id)) continue;
    const row = others.get(person.id) ?? others.set(person.id, { name: person.full_name, spent: 0, planned: null }).get(person.id)!;
    row.spent += minutes;
  }
  return [...rows, ...others.values()];
}
const overBy = (r: TimeRow) => (r.planned != null && r.spent > r.planned ? r.spent - r.planned : 0);

// Plain text for searching and archiving: a formal record (design/timebudget/PLAN.md). A byte-order mark
// and CRLF, so Notepad and TextEdit read Hindi as UTF-8. Times are 24-hour, so every message's text
// starts 7 characters in, under the sender.
export function conversationTxt(input: ExportInput, plan = exportPlan(input), at = new Date()) {
  const { task } = input;
  const paths = pathsOf(plan);
  const pad = " ".repeat(7);
  const fileLine = (a: ExportFile) =>
    `${pad}[${isVoice(a) ? `voice note ${mmss(a.duration_ms ?? 0)}` : "file"}] ${paths.get(a.id) ?? `${a.file_name} (not included)`}`;
  const ticked = task.checklist.filter((i) => i.done).length;
  const time = timeRows(input).map((r) => {
    const over = overBy(r);
    return `${r.name} ${hours(r.spent)}${r.planned != null ? ` of ${hours(r.planned)}` : ""}${over ? ` (over by ${hours(over)})` : ""}`;
  });
  const lines = [
    `TASK      ${oneLine(task.title)}`,
    `STATUS    ${STATUS[task.status]}${task.status === "done" && task.completed_at ? ` · approved ${date(dayOf(task.completed_at))}` : ""}`,
    `ASSIGNED  ${task.created_by.full_name} → ${task.assignees.map((a) => a.full_name).join(", ") || "no one"}`,
    `DATES     ${dates(task.start_date, task.due_date)}`,
    `TIME      ${time.join(" · ") || "none logged"}`,
    `CHECKLIST ${task.checklist.length ? `${ticked} of ${task.checklist.length} done` : "none"}`,
  ];
  let day = "";
  const block = (iso: string, rows: string[]) => {
    if (dayOf(iso) !== day) {
      day = dayOf(iso);
      lines.push("", `================ ${longDay(day)} ================`);
    }
    lines.push("", ...rows);
  };

  block(task.created_at, [`${hm(task.created_at)}  ${task.created_by.full_name} created this task`, ...taskFiles(input).map(fileLine)]);
  const list = sent(input.messages);
  const reasons = new Set<number>(); // reopen reasons, written on their "reopened" line instead
  list.forEach((m, i) => {
    if (reasons.has(i)) return;
    const head = `${hm(m.created_at)}  ${m.sender.full_name}`;
    if (m.kind === "activity") {
      const reason = reasonFor(list, i);
      if (reason) reasons.add(i + 1);
      return block(m.created_at, [`${head} ${oneLine(m.body)}${reason ? `: "${oneLine(reason)}"` : ""}`]);
    }
    const reply = m.reply_to && `(replying to ${firstName(m.reply_to.sender_name)}: ${m.reply_to.deleted ? "a deleted message" : `"${quote(m.reply_to.body)}"`})`;
    const edited = m.edited_at && !m.deleted_at && "(edited)";
    const body = m.deleted_at ? ["This message was deleted"] : m.body ? m.body.split(/\r\n?|\n/) : [];
    block(m.created_at, [
      [head, reply, edited].filter(Boolean).join("  "),
      ...body.map((l) => `${pad}${l}`.trimEnd()),
      ...(m.deleted_at ? [] : m.attachments.map(fileLine)),
    ]);
  });
  lines.push("", `Exported from ${APP_NAME} on ${date(dayOf(at))} at ${hm(at)}. Times are India time.`);
  return "\uFEFF" + (lines.join("\n") + "\n").replace(/\r\n?|\n/g, "\r\n");
}

// Report.pdf. Urbanist 400 and 500 (public/fonts, OFL), since jspdf's own fonts can't draw → “ ” –.
// Urbanist has no ₹ (written "Rs" here), Hindi or emoji: those show as "[?]", with a note on the cover,
// and Conversation.txt keeps every character. Colours are the app's tokens (app/globals.css); red only
// for time over plan.
type Weight = "normal" | "medium";
type Fonts = { regular: string; medium: string }; // the TTFs, base64
type TextOpts = { size?: number; weight?: Weight; color?: string; x?: number; bar?: boolean };
const [INK, INK2, LINE, FIELD, RED] = ["#393939", "#5F5E5A", "#E5E3DC", "#F7F6F2", "#A32D2D"]; // ink, ink-2, line, field, pink-label
const [W, H, M, TOP, BOTTOM] = [595.28, 841.89, 56, 64, 841.89 - 64]; // A4 in points, 20 mm sides
const [SIZE, SMALL] = [10.5, 9];
const lh = (size: number) => size * 1.45;
const LH = lh(SIZE);

export async function reportPdf(input: ExportInput, plan: ExportPlan, at: Date, fonts: Fonts): Promise<ArrayBuffer> {
  const { jsPDF } = await import("jspdf"); // here, so it loads on the first export and never with the app
  const { task } = input;
  const doc = new jsPDF({ unit: "pt", format: "a4", compress: true });
  doc.addFileToVFS("Urbanist-Regular.ttf", fonts.regular);
  doc.addFont("Urbanist-Regular.ttf", "Urbanist", "normal");
  doc.addFileToVFS("Urbanist-Medium.ttf", fonts.medium);
  doc.addFont("Urbanist-Medium.ttf", "Urbanist", "medium");
  doc.setProperties({ title: task.title, creator: APP_NAME });
  doc.setFont("Urbanist", "normal");
  // What Urbanist can draw, from jspdf's reading of the font (not in its types). Without it, draw all.
  const codes = (doc.getFont() as { metadata?: { cmap?: { unicode?: { codeMap?: Record<number, number> } } } }).metadata?.cmap?.unicode?.codeMap;
  let lost = false; // some text became "[?]": said in page 1's footer
  const clean = (s: string) =>
    [...s.replace(/₹\s?/g, "Rs ").replace(/\t/g, "    ")]
      .map((ch) => (!codes || /\s/.test(ch) || codes[ch.codePointAt(0)!] ? ch : "\uE000"))
      .join("")
      .replace(/\uE000+/g, () => {
        lost = true;
        return "[?]";
      });

  const paths = pathsOf(plan);
  const list = sent(input.messages);
  let y = TOP;
  let inset = 0; // inside the summary card
  let dry = false; // measuring the card, not drawing
  const style = (size = SIZE, weight: Weight = "normal", color = INK) => {
    doc.setFont("Urbanist", weight);
    doc.setFontSize(size);
    doc.setTextColor(color);
  };
  const wrap = (s: string, width: number): string[] => doc.splitTextToSize(clean(s), width);
  const put = (s: string, x: number, top = y) => {
    if (!dry && s) doc.text(clean(s), x, top, { baseline: "top" });
  };
  // Called before every line with the height it needs, so a line is never cut across pages.
  const room = (h: number) => {
    if (!dry && y + h > BOTTOM) {
      doc.addPage();
      y = TOP;
    }
  };
  // Wrapped text, x points in from the margin. bar: a reply's grey line down its left.
  const text = (s: string, { size = SIZE, weight = "normal", color = INK, x = 0, bar = false }: TextOpts = {}) => {
    const left = M + inset + x;
    style(size, weight, color);
    for (const row of wrap(s, W - M - inset - left)) {
      room(lh(size));
      put(row, left);
      if (bar && !dry) {
        doc.setFillColor(LINE);
        doc.rect(left - 8, y, 2, lh(size), "F");
      }
      y += lh(size);
    }
  };
  // A label and its value side by side; extra: words in red after the value.
  const pair = (label: string, value: string, { col = 120, labelColor = INK2, extra = "" } = {}) => {
    const x = M + inset;
    style();
    const labels = wrap(label, col - 12);
    const values = wrap(value, W - M - inset - x - col - doc.getTextWidth(extra));
    for (let i = 0; i < Math.max(labels.length, values.length); i++) {
      room(LH);
      style(SIZE, "normal", labelColor);
      put(labels[i] ?? "", x);
      style();
      put(values[i] ?? "", x + col);
      if (extra && i === values.length - 1) {
        const dx = doc.getTextWidth(values[i]);
        style(SIZE, "normal", RED);
        put(extra, x + col + dx);
      }
      y += LH;
    }
    y += 3;
  };
  const heading = (s: string) => {
    y += 22;
    room(lh(13) + 10 + LH * 2); // never a heading alone at the foot of a page
    style(13, "medium");
    put(s, M);
    y += lh(13);
    doc.setDrawColor(LINE);
    doc.setLineWidth(0.75);
    doc.line(M, y, W - M, y);
    y += 10;
  };
  const sub = (s: string) => {
    y += 6;
    room(lh(SMALL) + 4 + LH * 2);
    style(SMALL, "medium", INK2);
    put(s, M);
    y += lh(SMALL) + 4;
  };
  // draw() on a field-coloured card, measured first; one that can't fit a page goes without the card.
  const card = (draw: () => void) => {
    const [pad, top] = [14, y];
    inset = pad;
    dry = true;
    draw();
    dry = false;
    const h = y - top + 2 * pad;
    y = top;
    if (h <= BOTTOM - TOP) {
      room(h);
      doc.setFillColor(FIELD);
      doc.roundedRect(M, y, W - 2 * M, h, 15, 15, "F"); // 15 pt: the app's 20 px card radius
    }
    y += pad;
    draw();
    y += pad;
    inset = 0;
  };
  function byDay<T>(items: T[], iso: (x: T) => string, draw: (x: T) => void) {
    let day = "";
    for (const x of items) {
      if (dayOf(iso(x)) !== day) sub(longDay((day = dayOf(iso(x)))));
      draw(x);
    }
  }
  const fileRef = (a: ExportFile, x: number, note = "") => {
    const path = paths.get(a.id);
    room(lh(SMALL) * 2); // the name with its path
    const name = `${isVoice(a) ? `Voice note ${mmss(a.duration_ms ?? 0)}` : a.file_name} · ${fileSize(a.size)}`;
    text(path ? name : `${name} (not included)`, { x, size: SMALL, color: path ? INK : INK2 });
    if (path) text(path + note, { x, size: SMALL, color: INK2 });
  };

  // 1. The cover.
  style(SMALL, "normal", INK2);
  put(`${APP_NAME} · Task report · exported ${when(at.toISOString())}, India time`, M);
  y += lh(SMALL) + 10;
  style(22, "medium");
  for (const row of wrap(task.title, W - 2 * M)) {
    room(27.5);
    put(row, M);
    y += 27.5;
  }
  y += 12;
  pair("Status", task.status === "done" && task.completed_at ? `Done · approved ${when(task.completed_at)}` : STATUS[task.status]);
  pair("Priority", PRIORITY[task.priority]);
  pair("Dates", dates(task.start_date, task.due_date));
  pair("Given by", `${task.created_by.full_name} · ${when(task.created_at)}`);
  if (task.private) pair("Private", "Yes");
  if (!task.assignees.length) pair("Assigned to", "No one");
  task.assignees.forEach((a, i) =>
    pair(i ? "" : "Assigned to", `${a.full_name} · ${a.acknowledged_at ? `Got it ${when(a.acknowledged_at)}` : "didn’t tap Got it"}`),
  );

  // 2. The summary.
  heading("Summary");
  const rows = timeRows(input);
  const files = plan.entries.flatMap((e) => (e.kind === "file" ? [e.attachment] : []));
  const left = allFiles(input).filter((a) => !paths.has(a.id));
  const ticked = task.checklist.filter((i) => i.done).length;
  card(() => {
    for (const r of rows) {
      const over = overBy(r);
      const value = r.planned == null ? `${hours(r.spent)} · no plan` : `${hours(r.spent)} of ${hours(r.planned)}${over ? ", " : ""}`;
      pair(r.name, value, { labelColor: INK, extra: over ? `over by ${hours(over)}` : "" });
    }
    const planned = rows.reduce((n, r) => n + (r.planned ?? 0), 0);
    if (rows.length > 1) pair("Total", `${hours(rows.reduce((n, r) => n + r.spent, 0))}${planned ? ` of ${hours(planned)} planned` : ""}`);
    if (!rows.length) pair("Time", "None logged");
    pair("Checklist", task.checklist.length ? `${ticked} of ${task.checklist.length} done` : "No checklist");
    pair("Files", `${files.length ? `${files.length} in the zip` : "None"}${left.length ? ` · ${left.length} not included` : ""}`);
  });

  // 3. Description and tags.
  heading("Description");
  text(task.description ? plainOf(task.description) : "No description.", { color: task.description ? INK : INK2 });
  if (task.tags.length) {
    y += 8;
    pair("Tags", task.tags.join(", "));
  }

  // 4. The checklist: a drawn tick for done (the font has none) and muted text, a ring for open.
  if (task.checklist.length) {
    heading("Checklist");
    for (const item of task.checklist) {
      const meta = [item.assignee?.full_name, item.due_date && `due ${date(item.due_date)}`, item.done && "done"].filter(Boolean).join(" · ");
      room(LH + (meta || item.note ? lh(SMALL) : 0)); // the item with its first detail
      const [cx, cy] = [M + 5, y + 6];
      doc.setDrawColor(INK2);
      doc.setLineWidth(0.9);
      if (item.done) doc.lines([[2.6, 2.8], [5.4, -6.2]], cx - 4, cy, [1, 1], "S");
      else doc.circle(cx, cy, 4, "S");
      text(item.title, { x: 18, color: item.done ? INK2 : INK });
      if (meta) text(meta, { x: 18, size: SMALL, color: INK2 });
      if (item.note) text(item.note, { x: 18, size: SMALL, color: INK2 });
      y += 6;
    }
  }

  // 5. The activity timeline.
  heading("Activity");
  const events = [
    { iso: task.created_at, line: `${task.created_by.full_name} created this task`, reason: null as string | null },
    ...list.flatMap((m, i) => (m.kind === "activity" ? [{ iso: m.created_at, line: `${m.sender.full_name} ${m.body}`, reason: reasonFor(list, i) }] : [])),
  ];
  byDay(events, (e) => e.iso, (e) => {
    if (e.reason) room(LH * 2);
    pair(clock(e.iso), e.line, { col: 64 });
    if (e.reason) {
      y -= 3;
      text(`“${e.reason}”`, { x: 64, color: INK2 });
      y += 3;
    }
  });

  // 6. The conversation by day.
  heading("Conversation");
  const texts = list.filter((m) => m.kind === "text");
  if (!texts.length) text("No messages.", { color: INK2 });
  byDay(texts, (m) => m.created_at, (m) => {
    const said = m.reply_to && `${m.reply_to.sender_name}: ${m.reply_to.deleted ? "This message was deleted" : cut(oneLine(m.reply_to.body), 200)}`;
    style(SMALL);
    room(LH * 2 + (said ? wrap(said, W - 2 * M - 10).length * lh(SMALL) + 2 : 0)); // the sender, the quote and the first line
    style(SIZE, "medium");
    put(m.sender.full_name, M);
    const dx = doc.getTextWidth(clean(m.sender.full_name));
    style(SIZE, "normal", INK2);
    put(`${clock(m.created_at)}${m.edited_at && !m.deleted_at ? " (edited)" : ""}`, M + dx + 8);
    y += LH;
    if (said) {
      text(said, { x: 10, size: SMALL, color: INK2, bar: true });
      y += 2;
    }
    if (m.deleted_at) text("This message was deleted", { color: INK2 });
    else {
      if (m.body) text(m.body);
      for (const a of m.attachments) fileRef(a, 10);
    }
    y += 10;
  });

  // 7. Every file, with its place in the zip.
  heading("Files");
  const withTask = new Set(taskFiles(input).map((a) => a.id));
  if (!files.length && !left.length) text("No files.", { color: INK2 });
  for (const a of [...files, ...left]) {
    fileRef(a, 0, withTask.has(a.id) ? " · added with the task" : "");
    y += 6;
  }

  // Page numbers, and the title from page 2.
  const n = doc.getNumberOfPages();
  style(SMALL, "normal", INK2);
  const title = wrap(task.title, W - 2 * M);
  for (let i = 1; i <= n; i++) {
    doc.setPage(i);
    if (i > 1) put(title.length > 1 ? `${title[0].trimEnd()}…` : title[0], M, 32);
    else if (lost) put("[?] marks text this font can’t show, such as Hindi or emoji. Conversation.txt has it all.", M, H - 40);
    doc.text(`Page ${i} of ${n}`, W - M, H - 40, { baseline: "top", align: "right" });
  }
  return doc.output("arraybuffer");
}

const base64 = (bytes: Uint8Array) => {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
};
// The fonts are fetched (and jspdf loaded) only now, so neither weighs on the app.
async function reportBlob(input: ExportInput, plan: ExportPlan, at: Date, signal?: AbortSignal) {
  try {
    const [regular, medium] = await Promise.all(
      ["Regular", "Medium"].map(async (w) => {
        const res = await fetch(`/fonts/Urbanist-${w}.ttf`, { signal });
        if (!res.ok || res.redirected) throw new Error(`Urbanist-${w}.ttf: ${res.status}`); // redirected: signed out, sent to /login
        return base64(new Uint8Array(await res.arrayBuffer()));
      }),
    );
    return new Blob([await reportPdf(input, plan, at, { regular, medium })], { type: "application/pdf" });
  } catch (err) {
    signal?.throwIfAborted(); // Cancel isn't a failure
    throw new ExportError("Couldn’t make the report. Check your connection and try again.", undefined, err);
  }
}

// What the UI shows when the export stops. `file` is set when that file couldn't be fetched, for
// "Try again" and "Export without it" (pass its id in `missing`).
export class ExportError extends Error {
  file?: ExportFile;
  constructor(message: string, file?: ExportFile, cause?: unknown) {
    super(message, { cause });
    this.name = "ExportError";
    this.file = file;
  }
}
const TOO_BIG =
  "These files are too big to put in one zip on this device (a zip holds at most 4 GB and 65,535 files). Download them from the Files tab instead.";

// The whole download. Files are fetched one at a time through fetchFile (each attachment's `download`
// link, with the attachment for a retry on a fresh link); onProgress(done, total) runs before the first
// and after each. A file that can't be fetched stops the export with an ExportError: never a partial zip.
export async function exportTask(
  input: ExportInput,
  fetchFile: (url: string, file: ExportFile) => Promise<Blob>,
  onProgress?: (done: number, total: number) => void,
  signal?: AbortSignal,
): Promise<{ blob: Blob; fileName: string }> {
  const at = new Date();
  const plan = exportPlan(input);
  if (plan.entries.length > 0xffff || plan.size > 0xffffffff) throw new ExportError(TOO_BIG);
  const total = plan.entries.length - 2;
  let done = 0;
  onProgress?.(0, total);

  const entries: ZipEntry[] = [];
  for (const e of plan.entries) {
    const name = `${plan.folder}/${e.path}`;
    if (e.kind === "report") entries.push({ name, data: await reportBlob(input, plan, at, signal), modified: at });
    else if (e.kind === "text") entries.push({ name, data: new Blob([conversationTxt(input, plan, at)], { type: "text/plain" }), modified: at });
    else {
      const a = e.attachment;
      signal?.throwIfAborted();
      let data: Blob;
      try {
        if (!a.download) throw new Error("No download link");
        data = await fetchFile(a.download, a);
      } catch (err) {
        signal?.throwIfAborted(); // Cancel isn't a failure
        throw new ExportError(`Couldn’t get “${a.file_name}”.`, a, err);
      }
      entries.push({ name, data, modified: new Date(a.created_at) });
      onProgress?.(++done, total);
    }
  }
  signal?.throwIfAborted();
  try {
    return { blob: await zip(entries), fileName: plan.zipName };
  } catch (err) {
    throw new ExportError(TOO_BIG, undefined, err);
  }
}
