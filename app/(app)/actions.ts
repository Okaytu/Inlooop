"use server";

import { revalidatePath } from "next/cache";
import { MAX_VOICE_SECONDS } from "@/lib/config";
import { requireMe } from "@/lib/data/auth";
import {
  acknowledgeTask,
  askForUpdate,
  binTask,
  deleteChecklistItem,
  deleteMessage,
  deleteTime,
  editMessage,
  extendDueDate,
  getTaskForEdit,
  getThread,
  listNotifications,
  listTasks,
  markNotificationsRead,
  markTaskRead,
  reopenTask,
  restoreTask,
  saveChecklistItem,
  saveTime,
  sawTask,
  sendMessage,
  setTaskStatus,
  setTimer,
  starTask,
  tickChecklistItem,
  undoDueChange,
  updateTask,
  type ChecklistEdit,
  type TaskEdit,
  type TimeEdit,
} from "@/lib/data/tasks";
import { listAssignable } from "@/lib/data/people";
import { takeSteps } from "@/lib/richtext";
import { eraseBinned, sendTestPush } from "@/lib/data/admin";
import { removePushDevice, savePushDevice } from "@/lib/data/push";
import { peopleIn, type SearchTask } from "@/lib/tasks";
import { PRIORITIES } from "@/lib/types";
import type { Bell, Person, Result, Status, Thread } from "@/lib/types";

// The main page and the task panel. Every value comes from the browser, so each is checked
// here; the database checks who may do what again. Changes refresh the page's task list.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUSES: Status[] = ["todo", "in_progress", "in_review", "done"];
const BAD = { ok: false, error: "That change isn’t possible." } as const;
const isId = (v: unknown): v is string => typeof v === "string" && UUID.test(v);
const day = (d: unknown) => (typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null);

// One change, then the list refreshes so everyone's view of it matches the database.
async function change(work: () => Promise<string | null>): Promise<Result> {
  await requireMe();
  const error = await work();
  if (error) return { ok: false, error };
  revalidatePath("/");
  return { ok: true };
}

export async function loadThread(taskId: string): Promise<Result<{ thread: Thread }>> {
  await requireMe();
  if (!isId(taskId)) return BAD;
  try {
    return { ok: true, thread: await getThread(taskId) };
  } catch {
    return { ok: false, error: "Couldn’t load the chat. Try again." };
  }
}

// The top bar's search on pages without the task list: the list's tasks (every open one you can see,
// and the latest finished; not the bin), cut down to what a result shows and its description (searched
// too), and the people you may look for. No chats or emails.
export async function searchData(): Promise<Result<{ tasks: SearchTask[]; people: Person[] }>> {
  const me = await requireMe();
  try {
    const [{ tasks: all }, assignable] = await Promise.all([listTasks(), listAssignable()]);
    const tasks = all.map((t): SearchTask => ({
      id: t.id,
      title: t.title,
      description: t.description,
      tags: t.tags,
      status: t.status,
      priority: t.priority,
      start_date: t.start_date,
      due_date: t.due_date,
      completed_at: t.completed_at,
      created_by: t.created_by,
      assignees: t.assignees,
    }));
    return { ok: true, tasks, people: peopleIn(tasks, assignable, me) };
  } catch {
    return { ok: false, error: "Couldn’t load search. Try again." };
  }
}

// from: the status the screen showed, so a screen left open can't put back what changed since.
export async function changeStatus(taskId: string, status: Status, from?: Status) {
  if (!isId(taskId) || !STATUSES.includes(status)) return BAD;
  if (from !== undefined && !STATUSES.includes(from)) return BAD;
  return change(() => setTaskStatus(taskId, status, from));
}

export async function acknowledge(taskId: string): Promise<Result> {
  const me = await requireMe();
  if (!isId(taskId)) return BAD;
  return change(() => acknowledgeTask(taskId, me.id));
}

// Opening a task given to you counts as its Got it (the database checks it's yours and still waited
// on). No refresh: the panel keeps its card for this look (MainScreen).
export async function saw(taskId: string): Promise<Result> {
  await requireMe();
  if (!isId(taskId)) return BAD;
  const error = await sawTask(taskId);
  return error ? { ok: false, error } : { ok: true };
}

// due: a new due date as well, later than the one it has (the database checks that).
export async function reopen(taskId: string, reason: string, due?: string) {
  const why = String(reason ?? "").trim().slice(0, 4000);
  if (!isId(taskId) || !why) return { ok: false, error: "Say what needs fixing." } as const;
  if (due !== undefined && !day(due)) return BAD;
  const res = await change(() => reopenTask(taskId, why, due ?? null));
  if (res.ok && due) revalidatePath("/deadlines");
  return res;
}

// The calendar's Undo: the due date a drag just moved earlier comes back, and the start date it
// moved with it. The database checks it is your own move, made just now.
export async function undoMove(taskId: string, due: string, start?: string): Promise<Result> {
  if (!isId(taskId) || !day(due) || (start !== undefined && !day(start))) return BAD;
  return change(() => undoDueChange(taskId, due, start ?? null));
}

// Only what changed comes from the browser (undefined: unchanged). It's laid over the task as the
// database has it now, so a tab left open can't put back what changed since, an Extend included.
// ponytail: a read, then a write; a change landing in the moment between can still be undone.
// update_task taking only the changed fields would close that.
export async function saveTask(changed: Pick<TaskEdit, "id"> & Partial<TaskEdit>) {
  if (!isId(changed?.id)) return BAD;
  return change(async () => {
    let now: TaskEdit | null;
    try {
      now = await getTaskForEdit(changed.id);
    } catch {
      return "Something went wrong. Try again."; // as a refused save says it, not "offline"
    }
    if (!now) return BAD.error;
    const edit: TaskEdit = { ...now, ...Object.fromEntries(Object.entries(changed).filter(([, v]) => v !== undefined)) };
    const title = String(edit.title ?? "").trim();
    const assignees = Array.isArray(edit.assignees) ? [...new Set(edit.assignees.map(String))] : [];
    if (!title || !PRIORITIES.includes(edit.priority) || !assignees.length || !assignees.every(isId)) return BAD.error;
    // "[ ] lines" typed into the description become checklist steps and leave it (only when it was edited).
    const { text: description, steps } = changed.description !== undefined ? takeSteps(String(edit.description ?? "").slice(0, 10000)) : { text: String(edit.description ?? "").slice(0, 10000), steps: [] };
    const error = await updateTask({
      id: edit.id,
      title: title.slice(0, 200),
      description,
      priority: edit.priority,
      startDate: day(edit.startDate),
      dueDate: day(edit.dueDate),
      tags: Array.isArray(edit.tags) ? edit.tags.map(String).slice(0, 50) : [],
      private: edit.private === true,
      assignees,
    });
    if (error) return error;
    for (const step of steps) {
      await saveChecklistItem({ id: crypto.randomUUID(), taskId: edit.id, title: step, note: "", assigneeId: null, dueDate: null });
    }
    return null;
  });
}

// Moving the due date later, from the person who gave the task, with why. The database checks the
// rest: who may, which tasks, and that the day is later.
export async function extendDeadline(taskId: string, due: string, reason: string): Promise<Result> {
  const why = String(reason ?? "").trim().slice(0, 4000);
  if (!isId(taskId) || !day(due)) return BAD;
  if (!why) return { ok: false, error: "Say why it needs more time." };
  const res = await change(() => extendDueDate(taskId, due, why));
  if (res.ok) revalidatePath("/deadlines");
  return res;
}

export async function star(taskId: string, on: boolean): Promise<Result> {
  const me = await requireMe();
  if (!isId(taskId)) return BAD;
  return change(() => starTask(taskId, me.id, on === true));
}

export async function askUpdate(taskId: string) {
  if (!isId(taskId)) return BAD;
  return change(() => askForUpdate(taskId));
}

export async function moveToBin(taskId: string) {
  if (!isId(taskId)) return BAD;
  return change(() => binTask(taskId));
}

export async function restore(taskId: string): Promise<Result> {
  if (!isId(taskId)) return BAD;
  const res = await change(() => restoreTask(taskId));
  if (res.ok) revalidatePath("/bin");
  return res;
}

// Delete from the bin for good: some tasks (Delete) or everything shown (Delete all). The ids are the ones on
// screen; the server only erases those that are in this person's bin.
export async function deleteForGood(taskIds: string[]): Promise<Result<{ deleted: number }>> {
  await requireMe();
  if (!Array.isArray(taskIds) || !taskIds.length || taskIds.length > 500 || !taskIds.every(isId)) return BAD;
  const res = await eraseBinned([...new Set(taskIds)]);
  if (res.deleted === undefined) return { ok: false, error: res.error ?? "Couldn’t delete it. Try again." };
  revalidatePath("/bin");
  return { ok: true, deleted: res.deleted };
}

// The bell, fresh: when something new arrives, and each time it opens. null: it couldn't load.
export async function loadBell(): Promise<Bell | null> {
  await requireMe();
  return listNotifications().catch(() => null);
}

// A bell row tapped, or Mark all read (up to the newest row shown, as the database wrote its time).
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;
export async function readNotifications(which: { id: string } | { upTo: string }): Promise<Result> {
  await requireMe();
  const ok = which && ("id" in which ? isId(which.id) : typeof which.upTo === "string" && STAMP.test(which.upTo));
  if (!ok) return BAD;
  const error = await markNotificationsRead("id" in which ? { id: which.id } : { upTo: which.upTo });
  return error ? { ok: false, error } : { ok: true };
}

// Notifications on this device (lib/push.ts): its push address, saved for you, or removed.
export async function savePush(d: { endpoint: string; p256dh: string; auth: string }): Promise<Result> {
  await requireMe();
  if (typeof d?.endpoint !== "string" || typeof d.p256dh !== "string" || typeof d.auth !== "string") return BAD;
  const error = await savePushDevice({ endpoint: d.endpoint, p256dh: d.p256dh, auth: d.auth });
  return error ? { ok: false, error } : { ok: true };
}

export async function removePush(endpoint: string): Promise<Result> {
  await requireMe();
  if (typeof endpoint !== "string") return BAD;
  const error = await removePushDevice(endpoint);
  return error ? { ok: false, error } : { ok: true };
}

// A pop-up to one of your own devices, so you can see notifications work there.
export async function testPush(endpoint: string): Promise<Result> {
  const me = await requireMe();
  if (typeof endpoint !== "string") return BAD;
  const error = await sendTestPush(me.id, endpoint);
  return error ? { ok: false, error } : { ok: true };
}

// Opening a task's chat: "Seen" for the others, and its notifications clear.
export async function markRead(taskId: string): Promise<Result> {
  await requireMe();
  if (!isId(taskId)) return BAD;
  const error = await markTaskRead(taskId);
  return error ? { ok: false, error } : { ok: true };
}

// A voice note's length in whole milliseconds, at most the limit (a recorder stops a hair late).
const voiceMs = (v: unknown) =>
  typeof v === "number" && v >= 1 ? Math.min(Math.round(v), MAX_VOICE_SECONDS * 1000) : null;

export async function sendTaskMessage(m: {
  id: string;
  taskId: string;
  body: string;
  replyTo: string | null;
  mentions: string[];
  add: string[]; // the creator's @ picks who aren't on the task yet
  files: { name: string; path: string; type: string; size: number; durationMs?: number | null }[];
}) {
  const body = String(m?.body ?? "").slice(0, 4000);
  const files = Array.isArray(m?.files) ? m.files.slice(0, 20) : [];
  const mentions = Array.isArray(m?.mentions) ? m.mentions.filter(isId).slice(0, 50) : [];
  const add = Array.isArray(m?.add) ? [...new Set(m.add.filter(isId))].slice(0, 20) : [];
  if (!isId(m?.id) || !isId(m.taskId) || (m.replyTo !== null && !isId(m.replyTo)) || (!body.trim() && !files.length)) return BAD;
  return change(() =>
    sendMessage({
      id: m.id,
      taskId: m.taskId,
      body,
      replyTo: m.replyTo,
      mentions,
      add,
      files: files.map((f) => ({
        name: String(f?.name ?? "").slice(0, 255) || "file",
        path: String(f.path),
        type: String(f.type || "application/octet-stream").slice(0, 200),
        size: Math.max(0, Math.floor(Number(f.size) || 0)),
        durationMs: voiceMs(f.durationMs),
      })),
    }),
  );
}

// Your own message, for 15 minutes. Empty text is fine on a message with files (the database decides).
// mentions: who the new text names, as when sending; only the newly named are told.
export async function editTaskMessage(id: string, body: string, mentions: string[] = []) {
  if (!isId(id)) return BAD;
  const named = Array.isArray(mentions) ? mentions.filter(isId).slice(0, 50) : [];
  return change(() => editMessage(id, String(body ?? "").trim().slice(0, 4000), named));
}

export async function deleteTaskMessage(id: string) {
  if (!isId(id)) return BAD;
  return change(() => deleteMessage(id));
}

// Checklist and time: one item or entry per call, and values rather than toggles, so a retried tap
// can't undo itself. The browser picks crypto.randomUUID() for a new item or entry; a change sends
// its id again with every field. Each refreshes the list (progress and time totals); the panel then
// reloads the thread for the entries per person.

export async function saveChecklist(i: ChecklistEdit) {
  const title = String(i?.title ?? "").trim();
  const assigneeId = i?.assigneeId ?? null;
  if (!isId(i?.id) || !isId(i.taskId) || !title || (assigneeId !== null && !isId(assigneeId))) return BAD;
  return change(() =>
    saveChecklistItem({
      id: i.id,
      taskId: i.taskId,
      title: title.slice(0, 200),
      note: String(i.note ?? "").trim().slice(0, 1000),
      assigneeId,
      dueDate: day(i.dueDate),
    }),
  );
}

export async function tickChecklist(id: string, done: boolean) {
  if (!isId(id)) return BAD;
  return change(() => tickChecklistItem(id, done === true));
}

export async function removeChecklistItem(id: string) {
  if (!isId(id)) return BAD;
  return change(() => deleteChecklistItem(id));
}

export async function timer(taskId: string, running: boolean) {
  if (!isId(taskId)) return BAD;
  return change(() => setTimer(taskId, running === true));
}

export async function logTime(e: TimeEdit) {
  const date = day(e?.day);
  const minutes = Math.round(Number(e?.minutes));
  if (!isId(e?.id) || !isId(e.taskId) || !date) return BAD;
  if (!(minutes >= 1 && minutes <= 1440)) return { ok: false, error: "Log between 1 minute and 24 hours at a time." } as const;
  return change(() => saveTime({ id: e.id, taskId: e.taskId, day: date, minutes }));
}

export async function removeTime(id: string) {
  if (!isId(id)) return BAD;
  return change(() => deleteTime(id));
}
