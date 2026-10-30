import { TIMEZONE } from "./config";

// What a drag carries: a private type only Inlooop reads. Plain text would let the drop land anywhere
// (a Desktop drop saved the person's id as a file); Firefox still needs some data set to start a drag.
export const DRAG_ID = "application/x-inloop-id";

export const cn = (...classes: (string | false | null | undefined)[]) => classes.filter(Boolean).join(" ");

// Dates. Due dates are plain YYYY-MM-DD; "today" is the company's day in TIMEZONE.
// Built from formatToParts so server and browser always produce identical strings.
const zoned = new Intl.DateTimeFormat("en-US", {
  timeZone: TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});
const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: "UTC" });
const dayMonth = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const dayMonthYear = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

const parts = (date: Date) =>
  Object.fromEntries(zoned.formatToParts(date).map((p) => [p.type, p.value])) as Record<string, string>;

export const dayOf = (iso: string | Date) => {
  const p = parts(new Date(iso));
  return `${p.year}-${p.month}-${p.day}`;
};
export const today = () => dayOf(new Date());

export const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

// "21 Oct" in the year we're in, "26 Oct 2062" in any other, so a typed year can't read as a day just
// past. A date the browser let through that isn't real (a 5-digit year) shows as typed instead of crashing.
export const formatDay = (day: string) => {
  const d = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return day;
  return (day.slice(0, 4) === today().slice(0, 4) ? dayMonth : dayMonthYear).format(d);
};
// "21 Oct 2026", always with the year: for the KPI pages, where a period or a hand-in date is read months later.
export const formatDayYear = (day: string) => {
  const d = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? day : dayMonthYear.format(d);
};
// "Wed 21 Oct".
export const longDay = (day: string) => `${weekday.format(new Date(`${day}T00:00:00Z`))} ${formatDay(day)}`;

export function dueLabel(due: string) {
  const d = daysBetween(today(), due);
  if (d < 0) return `${-d} ${d === -1 ? "day" : "days"} overdue`;
  if (d === 0) return "Due today";
  if (d === 1) return "Tomorrow";
  return d < 7 ? weekday.format(new Date(`${due}T00:00:00Z`)) : formatDay(due);
}

// For "On leave till …": today, tomorrow, a weekday this week, or a date.
export function untilLabel(day: string) {
  const d = daysBetween(today(), day);
  return d <= 0 ? "today" : d === 1 ? "tomorrow" : dueLabel(day);
}

export const clock = (iso: string) => {
  const p = parts(new Date(iso));
  return `${p.hour}:${p.minute} ${p.dayPeriod}`;
};

export function shortDate(iso: string) {
  const d = daysBetween(dayOf(iso), today());
  return d === 0 ? "Today" : d === 1 ? "Yesterday" : formatDay(dayOf(iso));
}

// Today → time, otherwise the date.
export const stamp = (iso: string) => (dayOf(iso) === today() ? clock(iso) : shortDate(iso));

// Logged time: "45m", "2h", "2h 5m".
export const hours = (min: number) => (min < 60 ? `${min}m` : `${Math.floor(min / 60)}h${min % 60 ? ` ${min % 60}m` : ""}`);

export const fileSize = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join("");

export const firstName = (name: string) => name.split(/\s+/)[0];
// How the bell, the chat and Activity name someone: a first name, but the owner (outside the chain) in
// full, so nobody takes them for a colleague; an "Owner" label goes beside it (the owner, 27 Oct 2026).
export const shortName = (p: { id: string; full_name: string }, ownerId: string | undefined) =>
  p.id === ownerId ? p.full_name : firstName(p.full_name);
// On leave today or later (a past day means back).
export const onLeave = (p: { away_until?: string | null }) => !!p.away_until && p.away_until >= today();

// A page narrowed from the top bar's search (Deadlines, KPI, Team, Bin): does any of these contain what was
// typed? Nothing typed matches everything.
export function matches(text: string, ...fields: (string | null | undefined)[]) {
  const q = text.trim().toLocaleLowerCase();
  return !q || fields.some((f) => !!f && f.toLocaleLowerCase().includes(q));
}

export type FileKind = "image" | "video" | "pdf" | "sheet" | "doc" | "other";

export function fileKind(mime: string, name: string): FileKind {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (mime === "application/pdf" || ext === "pdf") return "pdf";
  if (/sheet|excel|csv/.test(mime) || ["xls", "xlsx", "csv", "numbers"].includes(ext)) return "sheet";
  if (/word|document|rtf|text\/plain/.test(mime) || ["doc", "docx", "txt", "rtf", "odt", "pages"].includes(ext)) return "doc";
  return "other";
}

export const isMedia = (a: { mime_type: string; file_name: string }) => {
  const kind = fileKind(a.mime_type, a.file_name);
  return kind === "image" || kind === "video";
};

// A voice note is the one kind of file with a length.
export const isVoice = (a: { duration_ms: number | null }) => !!a.duration_ms;
