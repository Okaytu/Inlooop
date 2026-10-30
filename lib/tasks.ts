import { workingDaysAfter } from "./kpi";
import { plainOf } from "./richtext";
import { PRIORITIES, type Me, type Member, type Notification, type Person, type Priority, type Task } from "./types";
import { dayOf, daysBetween, formatDay, today } from "./utils";

export type Tab = "to_me" | "by_me" | "team";
export type Tile = "due_today" | "overdue" | "in_progress" | "waiting";
export type Filters = {
  status: Task["status"] | "all";
  priority: Task["priority"] | "any";
  tag: string; // "" for any
  starred: boolean;
  person: string | null; // one person's work: tasks they created or are assigned to, on every tab
  tile: Tile | null;
};
// In this order: the page tells "no filters on" by comparing the two as JSON.
export const NO_FILTERS: Filters = { status: "all", priority: "any", tag: "", starred: false, person: null, tile: null };
const STATUSES: Task["status"][] = ["todo", "in_progress", "in_review", "done"];
const one = <T extends string>(all: readonly T[], v: string | null) => all.find((x) => x === v);

// The list lives in the address (the owner, 27 Oct 2026), so a reload or a shared link shows the same
// one: ?tab=by_me&person=…&status=in_progress&priority=high&tag=GST&starred=1&tile=overdue. Only what
// differs from the plain list is said (null drops it); the tab is said whenever a person is, else
// theirs would be worked out again.
export const listQuery = (tab: Tab, f: Filters): Record<string, string | null> => ({
  tab: tab === "to_me" && !f.person ? null : tab,
  person: f.person,
  status: f.status === "all" ? null : f.status,
  priority: f.priority === "any" ? null : f.priority,
  tag: f.tag || null,
  starred: f.starred ? "1" : null,
  tile: f.tile,
});
export const LIST_KEYS = Object.keys(listQuery("to_me", NO_FILTERS));
// The filters an address asks for; anything it says that isn't one of them reads as no filter.
export const filtersIn = (q: URLSearchParams): Filters => ({
  status: one(STATUSES, q.get("status")) ?? "all",
  priority: one(PRIORITIES, q.get("priority")) ?? "any",
  tag: q.get("tag") ?? "",
  starred: q.get("starred") === "1",
  person: q.get("person") || null,
  tile: one(Object.keys(TILES) as Tile[], q.get("tile")) ?? null,
});

// Who "My team" covers: everyone below a manager, all the way down (my_team), or everyone for Top
// Management. Its tasks are the ones given to them or given by them (20261029120000_team_gives.sql).
export type Ctx = { me: string; team: Set<string> | "everyone" };

// The newest chat message in one line, for the lists and the Chat bar: a file or a voice note sent
// on its own has no text.
// Bell rows that open the task's chat; the rest open the task (the bell, and its pop-ups).
export const IN_CHAT: Notification["kind"][] = ["message", "mention", "update_asked", "reopened", "extended"];
export const latestLine = (l: { body: string; voice: boolean }) => l.body || (l.voice ? "sent a voice note" : "sent a file");

export const isOpen = (t: Pick<Task, "status">) => t.status !== "done";
export const isOverdue = (t: Pick<Task, "status" | "due_date">) => isOpen(t) && !!t.due_date && t.due_date < today();

// "Got it" still pending: one rule for the rows' open loop, the tile and the panel. Only while the
// work is to do or in progress: once it's handed in or done, nobody waits on a Got it.
export const gotItPending = (status: Task["status"], a: { acknowledged_at?: string | null }) =>
  (status === "todo" || status === "in_progress") && a.acknowledged_at === null;

// For whoever handed it in: whose review it waits on, and since the last hand-in (null when that isn't
// known yet), in working days as the review target counts them. on: the day it's read.
export function reviewWait(giver: string, handedIn: string | null, on: string) {
  if (!handedIn) return `Waiting for ${giver}’s review.`;
  const day = dayOf(handedIn);
  if (day === on) return `Waiting for ${giver}’s review since today.`;
  const n = workingDaysAfter(day, on);
  return `Waiting for ${giver}’s review since ${formatDay(day)}${n ? ` (${n} working ${n === 1 ? "day" : "days"})` : ""}.`;
}

// Done tasks leave the list after 7 days but stay findable by search and the Done filter.
const isArchived = (t: Task) =>
  !isOpen(t) && !!t.completed_at && Date.now() - Date.parse(t.completed_at) > 7 * 86_400_000;

// Whether my Done on this task goes to its giver to approve: yes, unless I gave it or the giver is on
// my level (the owner, 29 Oct 2026; guard_task decides). A giver on my level is always someone I may
// assign, so the list I may assign says their level.
export const goesToReview = (t: Pick<Task, "created_by">, me: Pick<Me, "id" | "role">, assignable: Pick<Member, "id" | "role">[]) =>
  t.created_by.id !== me.id && assignable.find((p) => p.id === t.created_by.id)?.role !== me.role;

// The person created the task or is assigned to it: what the Person filter means.
export const isOn = (t: Pick<Task, "created_by" | "assignees">, id: string) =>
  t.created_by.id === id || t.assignees.some((a) => a.id === id);

export const inTab = (t: Task, tab: Tab, ctx: Ctx) =>
  tab === "to_me"
    ? t.assignees.some((a) => a.id === ctx.me)
    : tab === "by_me"
      ? t.created_by.id === ctx.me
      : ctx.team === "everyone" || ctx.team.has(t.created_by.id) || t.assignees.some((a) => (ctx.team as Set<string>).has(a.id));

export const TILES: Record<Tile, (t: Task, tab: Tab, me: string) => boolean> = {
  due_today: (t) => isOpen(t) && t.due_date === today(),
  overdue: isOverdue,
  in_progress: (t) => t.status === "in_progress",
  // "Got it" still pending: mine on tasks given to me, anyone else's on the other tabs.
  waiting: (t, tab, me) => t.assignees.some((a) => gotItPending(t.status, a) && (tab === "to_me" ? a.id === me : a.id !== me)),
};

export function tileCounts(tasks: Task[], tab: Tab, ctx: Ctx) {
  const mine = tasks.filter((t) => inTab(t, tab, ctx) && !isArchived(t));
  return Object.fromEntries(
    (Object.keys(TILES) as Tile[]).map((k) => [k, mine.filter((t) => TILES[k](t, tab, ctx.me)).length]),
  ) as Record<Tile, number>;
}

export function visibleTasks(tasks: Task[], tab: Tab, ctx: Ctx, f: Filters) {
  return sortTasks(
    tasks.filter(
      (t) =>
        inTab(t, tab, ctx) &&
        (f.status === "all" || t.status === f.status) &&
        (f.priority === "any" || t.priority === f.priority) &&
        (!f.tag || t.tags.includes(f.tag)) &&
        (!f.starred || t.starred) &&
        (!f.person || isOn(t, f.person)) &&
        (!f.tile || TILES[f.tile](t, tab, ctx.me)) &&
        (!isArchived(t) || f.status === "done"),
    ),
  );
}

type Sortable = Pick<Task, "title" | "status" | "priority" | "start_date" | "due_date">;

// The day a task goes by in the list: its due date, or for a task with only a start date, that
// start (today once it has begun: it isn't late, it has no due date).
const dayKey = (t: Sortable) => t.due_date ?? (t.start_date && (t.start_date < today() ? today() : t.start_date));

// List order: overdue first, then soonest due, then undated, done last.
export function sortTasks<T extends Sortable>(tasks: T[]): T[] {
  const group = (t: T) => (!isOpen(t) ? 3 : isOverdue(t) ? 0 : dayKey(t) ? 1 : 2);
  return [...tasks].sort(
    (a, b) => group(a) - group(b) || (dayKey(a) ?? "").localeCompare(dayKey(b) ?? "") || tieBreak(a, b),
  );
}

// Record, so adding a level without a rank is a type error (an unranked level would sort as NaN,
// which drops priority out of the order altogether).
const RANK: Record<Priority, number> = { critical: 0, high: 1, medium: 2, low: 3 };

// Same group, due the same day: higher priority first, then by title so the order stays put.
function tieBreak(a: Sortable, b: Sortable): number {
  return RANK[a.priority] - RANK[b.priority] || a.title.localeCompare(b.title);
}

const weekdayName = new Intl.DateTimeFormat("en-GB", { weekday: "long", timeZone: "UTC" });

// The phone list's headings, over a list already in sortTasks order: Overdue, Today, Tomorrow,
// the weekday for 2-6 days ahead, Later, No due date, Done.
export function dayGroups(tasks: Task[]) {
  const label = (t: Task) => {
    if (!isOpen(t)) return "Done";
    if (isOverdue(t)) return "Overdue";
    const day = dayKey(t);
    if (!day) return "No due date";
    const d = daysBetween(today(), day);
    return d === 0 ? "Today" : d === 1 ? "Tomorrow" : d < 7 ? weekdayName.format(new Date(`${day}T00:00:00Z`)) : "Later";
  };
  const groups: { label: string; tasks: Task[] }[] = [];
  for (const t of tasks) {
    const l = label(t);
    if (groups.at(-1)?.label !== l) groups.push({ label: l, tasks: [] });
    groups.at(-1)!.tasks.push(t);
  }
  return groups;
}

// What the top bar's search needs of a task (pages without the list load just this).
export type SearchTask = Pick<
  Task,
  "id" | "title" | "description" | "tags" | "status" | "priority" | "start_date" | "due_date" | "completed_at" | "created_by" | "assignees"
>;

// Everyone you might look for or filter by: the extra people (those you may assign), the owner and
// everyone on the tasks, once each, without you, by name, with their leave.
export function peopleIn(tasks: SearchTask[], extra: Person[], me: Pick<Me, "id" | "owner">): Person[] {
  const all = new Map<string, Person>();
  for (const p of [...extra, ...(me.owner ? [me.owner] : []), ...tasks.flatMap((t) => [t.created_by, ...t.assignees])]) {
    if (p.id !== me.id && !all.has(p.id)) all.set(p.id, { id: p.id, full_name: p.full_name, avatar_url: p.avatar_url, away_until: p.away_until });
  }
  return [...all.values()].sort((a, b) => a.full_name.localeCompare(b.full_name));
}

// The search: tasks by title or tag, then those found only in their description (the owner, 27 Oct
// 2026), each in list order; people by name (those with a word starting with the text first, so "es"
// finds Esha before Vanessa). Any tab, Done and archived tasks too. snippets: for a task found only in
// its description, the words around the match, so its result shows why.
// No accent stripping: it would break Devanagari vowel signs.
// ponytail: the descriptions are read again on every keystroke; cache their plain text if a big list lags.
export function search<T extends SearchTask>(tasks: T[], people: Person[], text: string) {
  const q = text.trim().toLocaleLowerCase();
  const snippets = new Map<string, string>();
  if (!q) return { tasks: [] as T[], people: [] as Person[], snippets };
  const has = (s: string) => s.toLocaleLowerCase().includes(q);
  const named = (t: T) => has(t.title) || t.tags.some(has);
  for (const t of tasks) {
    const s = !named(t) && snippet(t.description, q);
    if (s) snippets.set(t.id, s);
  }
  const word = (p: Person) => (p.full_name.toLocaleLowerCase().split(/\s+/).some((w) => w.startsWith(q)) ? 0 : 1);
  return {
    tasks: [...sortTasks(tasks.filter(named)), ...sortTasks(tasks.filter((t) => snippets.has(t.id)))],
    people: people.filter((p) => has(p.full_name)).sort((a, b) => word(a) - word(b)),
    snippets,
  };
}

// The description's words around the first match, on one line: "…invoice for Bharat Tiles, 3 lakh…".
// Read without its marks (**bold**), so they never come between the words. A few words before, so the
// match stays in view on a phone, more after; cut at a space. q: in lower case.
function snippet(description: string, q: string): string | null {
  const plain = plainOf(description).replace(/\s+/g, " ").trim();
  const at = plain.toLocaleLowerCase().indexOf(q);
  if (at < 0) return null;
  let from = Math.max(0, at - 24);
  let to = Math.min(plain.length, at + q.length + 60);
  const before = plain.indexOf(" ", from);
  if (from > 0 && before >= 0 && before < at) from = before + 1;
  const after = plain.lastIndexOf(" ", to);
  if (to < plain.length && after >= at + q.length) to = after;
  return `${from > 0 ? "…" : ""}${plain.slice(from, to).trim()}${to < plain.length ? "…" : ""}`;
}
