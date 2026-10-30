"use client";

import { X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { extendDeadline } from "@/app/(app)/actions";
import type { Person, Task } from "@/lib/types";
import { addDays, cn, firstName, formatDay, today } from "@/lib/utils";
import { button, DateField, ErrorText, field, IconButton, labelText } from "./ui";

const OFFLINE = "Couldn’t reach the server. Check your connection and try again.";
const AND = new Intl.ListFormat("en-GB", { type: "conjunction" });

// A later due date asks why, as reopening does (MainScreen's ReopenDialog, the same shell): the
// answer goes into the task's chat and the assignees hear of it. For the person who gave the task,
// from the task panel and the calendar. due: the new date, when it was picked already.
export function ExtendDialog({
  task,
  due: picked = "",
  onDone,
  onCancel,
}: {
  task: Pick<Task, "id" | "title" | "due_date"> & { created_by: Person; assignees: Person[] };
  due?: string;
  onDone: (due: string) => void; // extended to this day
  onCancel: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [due, setDue] = useState(picked);
  const [reason, setReason] = useState("");
  const [dueError, setDueError] = useState("");
  const [error, setError] = useState("");
  const [failed, setFailed] = useState(""); // the server's refusal: about the change, not the reason
  const [busy, setBusy] = useState(false);
  // After the current due date and not in the past. The database checks only the first: the test
  // company replays extensions made in the past.
  const after = task.due_date ? addDays(task.due_date, 1) : "";
  const min = after > today() ? after : today();
  const told = task.assignees.filter((a) => a.id !== task.created_by.id).map((a) => firstName(a.full_name));

  useEffect(() => {
    dialog.current?.showModal();
    document.getElementById(picked ? "extend-reason" : "extend-due")?.focus(); // autoFocus runs before the dialog opens
  }, [picked]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setFailed("");
    if (!due || due < min) {
      setDueError(due ? `Choose ${formatDay(min)} or later.` : "Choose the new due date.");
      return document.getElementById("extend-due")?.focus();
    }
    if (!reason.trim()) {
      setError("Say why it needs more time.");
      return document.getElementById("extend-reason")?.focus();
    }
    setBusy(true);
    const res = await extendDeadline(task.id, due, reason.trim()).catch(() => null);
    setBusy(false);
    if (!res?.ok) return setFailed(res?.error ?? OFFLINE); // a refusal shows here, not in a toast behind the dialog
    dialog.current?.close(); // focus goes back to where it was, as on Cancel
    onDone(due);
  }

  return (
    <dialog
      ref={dialog}
      onClose={onCancel}
      aria-labelledby="extend-title"
      className="m-auto w-[min(480px,calc(100%-24px))] rounded-panel bg-white p-0 text-ink shadow-lift backdrop:bg-ink/20 backdrop:backdrop-blur-soft night:backdrop:bg-canvas-bottom/60"
    >
      {/* noValidate: the date box's hidden picker has a min, and below it the browser would quietly
          refuse to send the form. submit() checks the day and says why. */}
      <form onSubmit={submit} noValidate className="flex flex-col gap-4 p-6">
        <div className="flex items-start justify-between gap-3">
          <h2 id="extend-title" className="text-22 font-medium leading-tight">
            Extend the deadline for “{task.title}”?
          </h2>
          <IconButton label="Close" size={32} onClick={() => dialog.current?.close()}>
            <X className="size-4" strokeWidth={1.8} />
          </IconButton>
        </div>
        <div className="flex flex-col gap-2">
          <label htmlFor="extend-due" className={labelText}>
            New due date
          </label>
          <DateField
            id="extend-due"
            value={due}
            min={min}
            onChange={(v) => {
              setDue(v);
              setDueError("");
            }}
            aria-invalid={!!dueError}
            aria-describedby={dueError ? "extend-due-error" : undefined}
            className={cn(field, "h-11 rounded-field")}
          />
          {dueError && (
            <div role="alert">
              <ErrorText id="extend-due-error">{dueError}</ErrorText>
            </div>
          )}
        </div>
        <div className="flex flex-col gap-2">
          <label htmlFor="extend-reason" className={labelText}>
            Why does it need more time?
          </label>
          <textarea
            id="extend-reason"
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
              setError("");
            }}
            maxLength={4000}
            placeholder="Waiting on the bank statements…"
            aria-invalid={!!error}
            aria-describedby={error ? "extend-error" : "extend-help"}
            className={cn(field, "min-h-24 resize-y rounded-field py-3")}
          />
          {error ? (
            <div role="alert">
              <ErrorText id="extend-error">{error}</ErrorText>
            </div>
          ) : (
            <p id="extend-help" className="text-12 text-ink-2">
              It goes into the task’s chat{told.length > 0 && `, and ${AND.format(told)} ${told.length === 1 ? "is" : "are"} told`}.
            </p>
          )}
        </div>
        {failed && (
          <div role="alert">
            <ErrorText id="extend-failed">{failed}</ErrorText>
          </div>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={() => dialog.current?.close()} className={cn(button.secondary, "h-11")}>
            Cancel
          </button>
          <button type="submit" disabled={busy} className={cn(button.primary, "h-11")}>
            {busy ? "Extending…" : "Extend deadline"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
