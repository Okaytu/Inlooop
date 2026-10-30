import "server-only";
import type { Attachment, Bell, ChecklistItem, Message, Notification, Person, Priority, Status, Task, Thread, TimeEntry } from "@/lib/types";
import { removeTaskFiles } from "./admin";
import { avatarUrl } from "./people";
import { db, dbMessage } from "./supabase";

export type NewTask = {
  id: string; // chosen by the browser, so a retried save can't make a second task
  title: string;
  description: string;
  priority: Priority;
  startDate: string | null;
  dueDate: string | null;
  tags: string[];
  private: boolean;
  assignees: string[];
  email?: boolean; // also email each assignee (create_task_emailed)
};

// The task and its people in one transaction. The database checks who may be assigned, who
// may make a private task, the dates and the tags. Returns an error to show, or null.
export async function createTask(t: NewTask) {
  const { error } = await (await db()).rpc(t.email ? "create_task_emailed" : "create_task", {
    p_id: t.id,
    p_title: t.title,
    p_description: t.description,
    p_priority: t.priority,
    p_due_date: t.dueDate,
    p_assignees: t.assignees,
    p_start_date: t.startDate,
    p_tags: t.tags,
    p_private: t.private,
  });
  return error && dbMessage(error);
}

// Task files live in the private "attachments" bucket at {task id}/{random}/{safe name}: the
// first folder ties a file to its task's access rules, the random one avoids clashes.
const BUCKET = "attachments";
const safeName = (name: string) => name.replace(/[^\w.-]+/g, "_").slice(-120) || "file";

// One signed upload URL per file (valid 2 hours). Storage signs only for people on the task.
export async function signUploads(taskId: string, names: string[]) {
  const bucket = (await db()).storage.from(BUCKET);
  const signed = await Promise.all(
    names.map(async (name) => {
      const path = `${taskId}/${crypto.randomUUID()}/${safeName(name)}`;
      const { data, error } = await bucket.createSignedUploadUrl(path);
      return error ? null : { path, url: data.signedUrl };
    }),
  );
  return signed.every((s) => s !== null) ? { uploads: signed } : { error: "You can’t add files to this task." };
}

// Puts uploaded files on the task. The database checks the uploader, that they're on the
// task, and that every path sits in the task's folder.
export async function recordFiles(
  taskId: string,
  uploaderId: string,
  files: { name: string; path: string; type: string; size: number }[],
) {
  // A retry after a lost reply sends the same paths again: they're listed once.
  const { error } = await (await db()).from("attachments").upsert(
    files.map((f) => ({ task_id: taskId, uploaded_by: uploaderId, file_name: f.name, file_path: f.path, mime_type: f.type, size: f.size })),
    { onConflict: "file_path", ignoreDuplicates: true },
  );
  return error && dbMessage(error);
}

type PersonRow = { id: string; full_name: string; avatar_path: string | null };
const person = (p: PersonRow): Person => ({ id: p.id, full_name: p.full_name, avatar_url: avatarUrl(p.avatar_path) });

type TaskRow = Omit<Task, "created_by" | "assignees" | "checklist" | "time"> & {
  created_by: PersonRow & { away_until: string | null };
  assignees: (PersonRow & { away_until: string | null; acknowledged_at: string | null; planned_min?: number | null; spent_min?: number })[];
  checklist: (Omit<ChecklistItem, "assignee"> & { assignee: PersonRow | null })[];
  logged: Task["time"]; // the list's column for Task.time (SQL can't name a column "time")
  more_done: boolean; // the same on every row: older finished tasks were left out
};

// Every open task you can see and the latest finished ones, 500 in all unless there is more open work
// (or, with bin, the ones in your bin), in one query. more: older finished tasks were left out.
export async function listTasks(bin = false): Promise<{ tasks: Task[]; more: boolean }> {
  const { data, error } = await (await db()).rpc("task_list", { p_bin: bin });
  if (error) throw new Error(error.message);
  let more = false;
  const tasks = (data as TaskRow[]).map(({ logged, more_done, ...t }) => {
    more ||= more_done;
    return {
      ...t,
      created_by: { ...person(t.created_by), away_until: t.created_by.away_until },
      assignees: t.assignees.map((a) => ({ ...person(a), away_until: a.away_until, acknowledged_at: a.acknowledged_at, planned_min: a.planned_min ?? null, spent_min: a.spent_min ?? 0 })),
      checklist: t.checklist.map((c) => ({ ...c, assignee: c.assignee && person(c.assignee) })),
      time: logged,
    };
  });
  return { tasks, more };
}

type FileRow = Omit<Attachment, "uploaded_by" | "url" | "download"> & { file_path: string; uploaded_by: PersonRow };
type MessageRow = Omit<Message, "sender" | "attachments" | "status" | "error"> & { sender: PersonRow; attachments: FileRow[] };

// Photos (not SVG), videos and audio (voice notes) open in the browser; anything else, SVG
// included, only ever downloads, so an uploaded HTML or SVG file never opens as a page on our address.
const opensInline = (mime: string) =>
  (mime.startsWith("image/") && mime !== "image/svg+xml") || mime.startsWith("video/") || mime.startsWith("audio/");

type TimeRow = Omit<TimeEntry, "person"> & { person: PersonRow };

// A task's chat and files, with links that work for an hour, and its time entries. Chat and files
// are for members only (anyone else gets an empty chat); the time entries are for everyone who can
// see the task.
export async function getThread(taskId: string): Promise<Thread> {
  const supabase = await db();
  const [{ data, error }, times] = await Promise.all([
    supabase.rpc("task_thread", { p_task: taskId }),
    supabase.rpc("task_time", { p_task: taskId }),
  ]);
  if (error) throw new Error(error.message);
  if (times.error) throw new Error(times.error.message);
  const raw = data as Omit<Thread, "messages" | "attachments" | "made_by"> & {
    messages: MessageRow[];
    attachments: FileRow[];
    made_by: PersonRow | null;
  };
  const bucket = supabase.storage.from(BUCKET);
  const all = raw.attachments.map((f) => f.file_path);
  const media = raw.attachments.filter((f) => opensInline(f.mime_type)).map((f) => f.file_path);
  const [saves, opens] = await Promise.all([
    all.length ? bucket.createSignedUrls(all, 3600, { download: true }) : { data: [] },
    media.length ? bucket.createSignedUrls(media, 3600) : { data: [] },
  ]);
  const save = new Map((saves.data ?? []).map((l) => [l.path, l.signedUrl]));
  // Saved under its own name (Hindi included), not the storage path's ASCII-only copy: the download
  // parameter sits outside the signature, so each link can carry its file's name.
  const named = (f: FileRow) => {
    const url = save.get(f.file_path);
    if (!url) return undefined;
    const u = new URL(url);
    u.searchParams.set("download", f.file_name);
    return u.toString();
  };
  const open = new Map((opens.data ?? []).map((l) => [l.path, l.signedUrl]));
  const file = (f: FileRow): Attachment => ({
    id: f.id,
    file_name: f.file_name,
    mime_type: f.mime_type,
    size: f.size,
    duration_ms: f.duration_ms,
    uploaded_by: person(f.uploaded_by),
    created_at: f.created_at,
    url: open.get(f.file_path) ?? save.get(f.file_path) ?? undefined,
    download: named(f),
  });
  return {
    // Field by field, so nothing the app doesn't use passes through.
    messages: raw.messages.map((m) => ({
      id: m.id,
      sender: person(m.sender),
      kind: m.kind,
      body: m.body,
      reply_to: m.reply_to,
      attachments: m.attachments.map(file),
      created_at: m.created_at,
      edited_at: m.edited_at,
      deleted_at: m.deleted_at,
      locked: m.locked,
    })),
    attachments: raw.attachments.map(file),
    reads: (raw.reads ?? []).map((r) => ({ id: r.id, read_at: r.read_at, received_at: r.received_at })), // none: a database before the ticks
    my_read_at: raw.my_read_at,
    time: (times.data as TimeRow[]).map((e) => ({ ...e, person: person(e.person) })),
    made_by: raw.made_by && person(raw.made_by),
  };
}

// The changes below each return an error to show, or null. The database decides who may
// do what (an assignee's "done" goes to review, only the creator edits, and so on).

// from: the status the screen showed. A screen left open has an old one, so its change doesn't
// land and can't undo what happened meanwhile (the caller's list then says it changed elsewhere).
export async function setTaskStatus(id: string, status: Status, from?: Status) {
  const q = (await db()).from("tasks").update({ status }, { count: "exact" }).eq("id", id);
  const { error, count } = await (from ? q.eq("status", from) : q);
  if (error) return dbMessage(error);
  return count ? null : "You can’t change this task.";
}

export async function acknowledgeTask(id: string, meId: string) {
  const { error } = await (await db())
    .from("task_assignees")
    .update({ acknowledged_at: new Date().toISOString() })
    .eq("task_id", id)
    .eq("user_id", meId)
    .is("acknowledged_at", null);
  return error && dbMessage(error);
}

// due: a later due date with it (an Extend, for the same reason); null: the date stays.
export async function reopenTask(id: string, reason: string, due: string | null) {
  const { error } = await (await db()).rpc("reopen_task", { p_task: id, p_reason: reason, ...(due ? { p_due: due } : {}) });
  return error && dbMessage(error);
}

// Puts back the due date you just moved earlier, and the start date with it (null: as it is now).
export async function undoDueChange(id: string, due: string, start: string | null) {
  const { error } = await (await db()).rpc("undo_due_change", { p_task: id, p_due: due, p_start: start });
  return error && dbMessage(error);
}

// A later due date, with the reason: it goes into the task's chat, and the assignees hear of it.
export async function extendDueDate(id: string, due: string, reason: string) {
  const { error } = await (await db()).rpc("extend_due_date", { p_task: id, p_due: due, p_reason: reason });
  return error && dbMessage(error);
}

export type TaskEdit = Omit<NewTask, "id"> & { id: string };

// Everything update_task takes, as the database has it now, so an edit can send only what it
// changed. null: no such task that you can see.
export async function getTaskForEdit(id: string): Promise<TaskEdit | null> {
  const { data, error } = await (await db())
    .from("tasks")
    .select("title, description, priority, start_date, due_date, tags, private, task_assignees(user_id)")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  const t = data as Pick<Task, "title" | "description" | "priority" | "start_date" | "due_date" | "tags" | "private"> & {
    task_assignees: { user_id: string }[];
  };
  return {
    id,
    title: t.title,
    description: t.description,
    priority: t.priority,
    startDate: t.start_date,
    dueDate: t.due_date,
    tags: t.tags,
    private: t.private,
    assignees: t.task_assignees.map((a) => a.user_id),
  };
}

export async function updateTask(t: TaskEdit) {
  const { error } = await (await db()).rpc("update_task", {
    p_id: t.id,
    p_title: t.title,
    p_description: t.description,
    p_priority: t.priority,
    p_start_date: t.startDate,
    p_due_date: t.dueDate,
    p_tags: t.tags,
    p_private: t.private,
    p_assignees: t.assignees,
  });
  return error && dbMessage(error);
}

export async function starTask(id: string, meId: string, on: boolean) {
  const stars = (await db()).from("task_stars");
  const { error } = on
    ? await stars.upsert({ user_id: meId, task_id: id }, { onConflict: "user_id,task_id", ignoreDuplicates: true })
    : await stars.delete().eq("user_id", meId).eq("task_id", id);
  return error && dbMessage(error);
}

export async function askForUpdate(id: string) {
  const { error } = await (await db()).rpc("ask_for_update", { p_task: id });
  return error && dbMessage(error);
}

export async function binTask(id: string) {
  const { error } = await (await db()).rpc("bin_task", { p_task: id });
  return error && dbMessage(error);
}

export async function restoreTask(id: string) {
  const { error } = await (await db()).rpc("restore_task", { p_task: id });
  return error && dbMessage(error);
}

// Your bell (my_notifications): every unread row (up to 100) and the latest 30 on tasks you can see, newest first, a chat's
// row stepping back while its newest line has a row of its own, and the unread count.
// The bell loads on every page and again on each live change to it, so the app has reached you: your
// messages' ticks hear it (mark_received; its failing never stops the bell).
export async function listNotifications(): Promise<Bell> {
  const supabase = await db();
  const [{ data, error }] = await Promise.all([supabase.rpc("my_notifications"), supabase.rpc("mark_received")]);
  if (error) throw new Error(error.message);
  const bell = data as { unread: number; items: (Omit<Notification, "actor"> & { actor: PersonRow | null })[] };
  return { unread: bell.unread, items: bell.items.map((n) => ({ ...n, actor: n.actor && person(n.actor) })) };
}

// One of your bell rows read, or all of them up to the newest one shown. upTo is the database's own
// timestamp string: through a JS Date it would lose its microseconds and miss rows from that moment.
export async function markNotificationsRead(which: { id: string } | { upTo: string }) {
  const unread = (await db()).from("notifications").update({ read_at: new Date().toISOString() }).is("read_at", null);
  const { error } = await ("id" in which ? unread.eq("id", which.id) : unread.lte("created_at", which.upTo));
  return error && dbMessage(error);
}

// A chat's pop-up read with "Mark as read" (app/api/push/read): for a message or a mention, which the pop-up
// showed, the chat counts as read, as opening it would, so its sender sees blue ticks (the owner, 27 Oct).
// Your own bell row, so the database's rules find it only for you.
export async function readChatOfNotification(id: string) {
  const { data } = await (await db()).from("notifications").select("task_id, kind").eq("id", id).maybeSingle();
  if (data?.task_id && (data.kind === "message" || data.kind === "mention")) return markTaskRead(data.task_id as string);
  return null;
}

// Records that you read the chat ("Seen") and clears the task's notifications.
export async function markTaskRead(id: string) {
  const { error } = await (await db()).rpc("mark_task_read", { p_task: id });
  return error && dbMessage(error);
}

// A pop-up reached one of your devices (app/api/push/received).
export async function markReceived() {
  const { error } = await (await db()).rpc("mark_received");
  return error && dbMessage(error);
}

// You opened a task given to you: your Got it, if it's still waited on (the database decides).
export async function sawTask(id: string) {
  const { error } = await (await db()).rpc("saw_task", { p_task: id });
  return error && dbMessage(error);
}

// A chat message with its files (already uploaded with signUploads) in one transaction. add: the
// creator's @ picks who aren't on the task yet; they join it as assignees first. durationMs marks
// a voice note.
export async function sendMessage(m: {
  id: string;
  taskId: string;
  body: string;
  replyTo: string | null;
  mentions: string[];
  add: string[];
  files: { name: string; path: string; type: string; size: number; durationMs: number | null }[];
}) {
  const { error } = await (await db()).rpc("send_message", {
    p_id: m.id,
    p_task: m.taskId,
    p_body: m.body,
    p_reply_to: m.replyTo,
    p_mentions: m.mentions,
    p_add: m.add,
    p_files: m.files.map((f) => ({ file_name: f.name, file_path: f.path, mime_type: f.type, size: f.size, duration_ms: f.durationMs })),
  });
  return error && dbMessage(error);
}

// Your own text message, for 15 minutes after sending (the database checks who and when). Someone named
// in it for the first time is told, as when sending.
export async function editMessage(id: string, body: string, mentions: string[]) {
  const { error } = await (await db()).rpc("edit_message", { p_id: id, p_body: body, p_mentions: mentions });
  return error && dbMessage(error);
}

// Deletes your own message (same 15 minutes): the database wipes it and hands back its stored
// files, which go too. The sender may not be the task's creator, who alone may delete files.
export async function deleteMessage(id: string) {
  const { data, error } = await (await db()).rpc("delete_message", { p_id: id });
  if (error) return dbMessage(error);
  await removeTaskFiles((data as string[] | null) ?? []);
  return null;
}

// Checklist items and time, one at a time: never a whole checklist, so two people ticking at once
// can't overwrite each other. The browser picks a new id for each new item or entry, so a retried
// save adds it once; a change sends its id again with every field. The database checks that you're
// on the task, that it's open (not done, not in the bin), the limits and whose time it is.

export type ChecklistEdit = {
  id: string;
  taskId: string;
  title: string;
  note: string;
  assigneeId: string | null; // someone on the task, or no one
  dueDate: string | null; // YYYY-MM-DD
};

export async function saveChecklistItem(i: ChecklistEdit) {
  const { error } = await (await db()).rpc("save_checklist_item", {
    p_id: i.id,
    p_task: i.taskId,
    p_title: i.title,
    p_note: i.note,
    p_person: i.assigneeId,
    p_due: i.dueDate,
  });
  return error && dbMessage(error);
}

// Ticked off (done) or back on: a value, so a retried tap can't undo itself.
export async function tickChecklistItem(id: string, done: boolean) {
  const { error } = await (await db()).rpc("tick_checklist_item", { p_id: id, p_done: done });
  return error && dbMessage(error);
}

export async function deleteChecklistItem(id: string) {
  const { error } = await (await db()).rpc("delete_checklist_item", { p_id: id });
  return error && dbMessage(error);
}

// Your timer on a task. Starting it stops your timer on any other task; a timer counts at most 24 hours.
export async function setTimer(taskId: string, running: boolean) {
  const { error } = await (await db()).rpc(running ? "start_timer" : "stop_timer", { p_task: taskId });
  return error && dbMessage(error);
}

export type TimeEdit = {
  id: string; // new: time added by hand; an existing entry of yours: its correction
  taskId: string;
  day: string; // YYYY-MM-DD, company time: from the task's first day up to today
  minutes: number; // 1 to 1440
};

export async function saveTime(e: TimeEdit) {
  const { error } = await (await db()).rpc("save_time", { p_id: e.id, p_task: e.taskId, p_day: e.day, p_minutes: e.minutes });
  return error && dbMessage(error);
}

// The time the person who gave the task plans for one assignee (null: no plan). Changing it lets a
// fresh "went over" notice go out.
export async function setPlannedTime(taskId: string, userId: string, minutes: number | null) {
  const { error } = await (await db()).rpc("set_planned_time", { p_task: taskId, p_user: userId, p_minutes: minutes });
  return error && dbMessage(error);
}

export async function deleteTime(id: string) {
  const { error } = await (await db()).rpc("delete_time", { p_id: id });
  return error && dbMessage(error);
}
