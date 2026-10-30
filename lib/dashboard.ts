import { latestLine } from "./tasks";
import type { DashTask } from "./types";
import { clock, daysBetween, dayOf, firstName, formatDay } from "./utils";

// The team dashboard's words and rules (components/TeamDashboard.tsx), kept apart so
// design/dashboard/dashboard-check.ts can check them. today: the company day the dashboard was read on;
// at: the moment it was read, by the server's clock.

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const HOUR = 3_600_000;

// The runway's columns: Overdue, Today, Tomorrow, In 2 days (when the 9 AM reminder goes out), In 3–7 days.
export const COLUMNS = ["Overdue", "Today", "Tomorrow", "In 2 days", "In 3–7 days"] as const;
export const column = (t: Pick<DashTask, "due_date">, today: string) =>
  Math.min(Math.max(daysBetween(today, t.due_date) + 1, 0), 4);

// The "In 2 days" note. The database's reminder job runs at 9 AM India time (03:30 UTC); after that
// today's reminder has gone out.
export const reminderNote = (today: string, at: string) =>
  `Reminder ${Date.parse(at) < Date.parse(`${today}T09:00:00+05:30`) ? "goes" : "went"} out at 9 AM`;

export const lateBy = (t: Pick<DashTask, "due_date">, today: string) => `${plural(daysBetween(t.due_date, today), "day")} late`;

// In review after its due date: when it was handed in, and whose review it waits on. The wait is the
// reviewer's, not the person's (D3).
export function waitingLine(t: DashTask, today: string, meId: string) {
  if (t.status !== "in_review" || !t.handed_in_at || t.due_date >= today) return null;
  const days = daysBetween(dayOf(t.handed_in_at), today);
  const whose = t.created_by.id === meId ? "your" : `${firstName(t.created_by.full_name)}’s`;
  return `Handed in ${formatDay(dayOf(t.handed_in_at))} · waiting for ${whose} review, ${days ? plural(days, "day") : "since today"}`;
}

const DID: Record<Exclude<NonNullable<DashTask["last_event"]>["kind"], "due">, string> = {
  started: "started it",
  to_do: "moved it back to To do",
  submitted: "handed it in",
  taken_back: "took it back from review",
  returned: "sent it back",
  approved: "approved it",
  closed: "marked it done",
  reopened: "reopened it",
  update_asked: "asked for an update",
  binned: "deleted it",
  restored: "brought it back from the bin",
};

// The newer of the last change and the last chat message. The people on the task read the message;
// anyone else only that someone wrote. Neither: how long it has gone without one since it was given.
// who leads the line (null: no name, or nobody signed in); at: when (null for the silence).
export function latestUpdate(t: DashTask, today: string): { who: string | null; what: string; at: string | null } {
  const e = t.last_event;
  const m = t.last_message;
  if (m && !(e && Date.parse(e.at) > Date.parse(m.at))) {
    return m.body === null
      ? { who: m.sender, what: m.voice ? "sent a voice note" : "wrote in the chat", at: m.at }
      : { who: `${m.sender}:`, what: latestLine({ body: m.body, voice: m.voice }), at: m.at };
  }
  if (e) {
    const what = e.kind !== "due" ? DID[e.kind] : e.new_due ? `moved the due date to ${formatDay(e.new_due)}` : "removed the due date";
    return { who: e.actor, what: e.actor ? what : what[0].toUpperCase() + what.slice(1), at: e.at };
  }
  const days = daysBetween(dayOf(t.created_at), today);
  const ago = days === 0 ? " today" : days === 1 ? " yesterday" : `, ${days} days ago`;
  return { who: null, what: `No update since it was given${ago}`, at: null };
}

// Extend: you gave it, it's still being worked on, and it's overdue or due within 2 days.
export const canExtend = (t: DashTask, today: string) =>
  t.mine && (t.status === "todo" || t.status === "in_progress") && daysBetween(today, t.due_date) <= 2;

// Ask for an update: you aren't on it, and it's still being worked on.
export const canAsk = (t: DashTask, meId: string) =>
  (t.status === "todo" || t.status === "in_progress") && !t.assignees.some((a) => a.id === meId);

// The database takes one ask an hour, so in the hour after one the card says when, in place of the
// button; null once the hour has run. mine: when you asked from this card, by this device's clock.
// Nobody else can ask in the hour after you, so while it runs the ask is yours.
export function askedLine(t: Pick<DashTask, "update_asked_at">, at: string, mine?: string) {
  const inHour = (iso?: string | null) => !!iso && Date.parse(iso) > Date.parse(at) - HOUR;
  const you = inHour(mine);
  const when = inHour(t.update_asked_at) ? t.update_asked_at! : you ? mine! : null;
  return when && `${you ? "You asked" : "Asked"} for an update at ${clock(when)}`;
}
