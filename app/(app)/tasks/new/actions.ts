"use server";

import { revalidatePath } from "next/cache";
import { requireMe } from "@/lib/data/auth";
import { MAX_FILES, MAX_UPLOAD_MB } from "@/lib/config";
import { createTask as saveTask, recordFiles, saveChecklistItem, setPlannedTime, signUploads, type NewTask } from "@/lib/data/tasks";
import { takeSteps } from "@/lib/richtext";
import { PRIORITIES } from "@/lib/types";
import type { Result } from "@/lib/types";
import { formatDay, today } from "@/lib/utils";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const day = (d: unknown) => (typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null);

// The values come from the browser, so they're checked here before the database checks
// them again (who may be assigned, private tasks, dates, tags).
// planned: the time needed from each assignee, in minutes (optional), saved once the task exists.
export async function createTask(input: NewTask & { planned?: Record<string, number> }): Promise<Result> {
  await requireMe();
  const title = String(input?.title ?? "").trim();
  const assignees = Array.isArray(input?.assignees) ? [...new Set(input.assignees.map(String))] : [];
  if (!UUID.test(String(input?.id)) || !title || !PRIORITIES.includes(input.priority) || !assignees.length || !assignees.every((a) => UUID.test(a))) {
    return { ok: false, error: "Check the title and who it’s for." };
  }
  // A new task can't start late. The database still allows past due dates — the test company replays real history.
  const dueDate = day(input.dueDate);
  if (dueDate && dueDate < today()) {
    return { ok: false, error: `That date has passed. Choose ${formatDay(today())} or later.` };
  }
  // "[ ] lines" in the description become checklist steps below, and leave the description.
  const { text: description, steps } = takeSteps(String(input.description ?? "").slice(0, 10000));
  const error = await saveTask({
    id: String(input.id),
    title: title.slice(0, 200),
    description,
    priority: input.priority,
    startDate: day(input.startDate),
    dueDate,
    tags: Array.isArray(input.tags) ? input.tags.map(String).slice(0, 50) : [],
    private: input.private === true,
    assignees,
    email: input.email === true,
  });
  if (error) return { ok: false, error };
  // ponytail: a step that doesn't save is lost without a word, as a plan is below; the person sees the checklist.
  for (const step of steps) {
    await saveChecklistItem({ id: crypto.randomUUID(), taskId: String(input.id), title: step, note: "", assigneeId: null, dueDate: null });
  }
  // ponytail: a plan that doesn't save isn't reported here; it can be set again from the task's panel.
  for (const [user, minutes] of Object.entries(input.planned ?? {})) {
    const m = Math.round(Number(minutes));
    if (assignees.includes(user) && m >= 1 && m <= 100000) await setPlannedTime(String(input.id), user, m);
  }
  revalidatePath("/");
  return { ok: true };
}

const MAX_BYTES = MAX_UPLOAD_MB * 1024 * 1024;
type Upload = { path: string; url: string };
type Uploaded = { name: string; path: string; type: string; size: number };

// Upload links for the files picked with a task. Sizes are checked here and by the bucket.
export async function prepareUploads(taskId: string, files: { name: string; size: number }[]): Promise<Result<{ uploads: Upload[] }>> {
  await requireMe();
  if (!UUID.test(String(taskId)) || !Array.isArray(files) || !files.length || files.length > MAX_FILES) {
    return { ok: false, error: `Add up to ${MAX_FILES} files at a time.` };
  }
  if (files.some((f) => !(Number(f?.size) >= 0) || Number(f.size) > MAX_BYTES)) {
    return { ok: false, error: `Each file can be up to ${MAX_UPLOAD_MB} MB.` };
  }
  const signed = await signUploads(String(taskId), files.map((f) => String(f.name ?? "file").slice(0, 255)));
  return "error" in signed ? { ok: false, error: signed.error! } : { ok: true, uploads: signed.uploads };
}

// After the uploads finish: lists the files on the task.
export async function saveFiles(taskId: string, files: Uploaded[]): Promise<Result> {
  const me = await requireMe();
  if (!UUID.test(String(taskId)) || !Array.isArray(files) || !files.length || files.length > MAX_FILES) {
    return { ok: false, error: "Those files can’t be added." };
  }
  const error = await recordFiles(
    String(taskId),
    me.id,
    files.map((f) => ({
      name: String(f?.name ?? "").slice(0, 255) || "file",
      path: String(f.path),
      type: String(f.type || "application/octet-stream").slice(0, 200),
      size: Math.min(MAX_BYTES, Math.max(0, Math.floor(Number(f.size) || 0))),
    })),
  );
  return error ? { ok: false, error } : { ok: true };
}
