"use client";

import Link, { useLinkStatus } from "next/link";
import { Camera, Check, CircleAlert, Lock, Mail, X } from "lucide-react";
import { FormatBox } from "./FormatBox";
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent, type KeyboardEvent } from "react";
import { createTask, prepareUploads, saveFiles } from "@/app/(app)/tasks/new/actions";
import { MAX_FILES, MAX_UPLOAD_MB } from "@/lib/config";
import { putFile } from "@/lib/data/browser";
import { shrinkPhoto } from "@/lib/photo";
import type { Me, Member, Bell, Priority } from "@/lib/types";
import { cn, daysBetween, dueLabel, fileSize, firstName, formatDay, initials, today, untilLabel } from "@/lib/utils";
import { TopBar } from "./TopBar";
import {
  Avatar,
  Avatars,
  button,
  DateField as DateInput,
  dateDigits,
  ErrorText,
  field,
  FileTypeTile,
  IconButton,
  labelText,
  PeoplePicker,
  Popover,
  PriorityDot,
  ProgressEdge,
  Segmented,
  useEdge,
} from "./ui";

const PRIORITIES: { value: Priority; label: string; selected: string }[] = [
  { value: "low", label: "Low", selected: "bg-green-tint text-green-strong" },
  { value: "medium", label: "Medium", selected: "bg-yellow-tint text-yellow-strong" },
  { value: "high", label: "High", selected: "bg-pink-tint text-pink-strong" },
  { value: "critical", label: "Critical", selected: "bg-pink-strong text-white" },
];
const CHIP_TINTS = [
  "bg-blue-tint text-blue-strong",
  "bg-yellow-tint text-yellow-strong",
  "bg-green-tint text-green-strong",
  "bg-pink-tint text-pink-strong",
];
const MAX_BYTES = MAX_UPLOAD_MB * 1024 * 1024;
const MAX_TAGS = 10;

const joinNames = (names: string[]) =>
  names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? "");
const onLeave = (m: Member) => !!m.away_until && daysBetween(today(), m.away_until) >= 0;
// The error for a date box whose typed digits (ddmmyyyy) aren't the date it holds (YYYY-MM-DD, "" for none).
const notADate = (digits: string | undefined, iso: string, which: string) =>
  digits !== undefined && digits !== iso.slice(8, 10) + iso.slice(5, 7) + iso.slice(0, 4)
    ? `“${[digits.slice(0, 2), digits.slice(2, 4), digits.slice(4)].filter(Boolean).join("/")}” isn’t a real date. Type the ${which} date as dd/mm/yyyy.`
    : undefined;

export function NewTaskForm({
  me,
  bell,
  assignable,
  initialDue = "",
}: {
  me: Me;
  bell: Bell | null;
  assignable: Member[];
  initialDue?: string; // from the calendar's "+"
}) {
  const mine = () => assignable.filter((m) => m.id === me.id); // you start on it
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [assignees, setAssignees] = useState(mine);
  const youByDefault = useRef(true); // you're on it as the default, not because you picked yourself
  const [priority, setPriority] = useState<Priority>("medium");
  const [start, setStart] = useState("");
  const [due, setDue] = useState(initialDue);
  // Digits typed in each date box. The box passes on only a whole, real date or an emptied box, so
  // anything else typed there is kept here and stops the save instead of being dropped.
  const [typed, setTyped] = useState<{ start?: string; due?: string }>({});
  const [tags, setTags] = useState<string[]>([]);
  // Time needed from each assignee, as typed ("" = not planned).
  const [planned, setPlanned] = useState<Record<string, { h: string; m: string }>>({});
  const [isPrivate, setPrivate] = useState(false);
  const [byEmail, setByEmail] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [rejected, setRejected] = useState<File[]>([]);
  const [progress, setProgress] = useState<number[]>([]); // per file while it uploads, 0 to 1
  const [failed, setFailed] = useState<File[]>([]); // saved task, but these didn't upload
  const [retrying, setRetrying] = useState(false);
  const [adding, setAdding] = useState(0); // picked photos still being made smaller
  const [errors, setErrors] = useState<{ title?: string; assignees?: string; start?: string; due?: string; dates?: string; files?: string; save?: string }>({});
  const [phase, setPhase] = useState<"editing" | "saving" | "created">("editing");
  // Leaving with something typed asks once more, in place (Cancel, or the × at the top).
  const [discarding, setDiscarding] = useState(false);
  const leaveRow = useRef<HTMLDivElement>(null);
  const filled =
    !!(title.trim() || description.trim() || start || (due && due !== initialDue) || tags.length || files.length) ||
    assignees.some((a) => a.id !== me.id) ||
    Object.values(planned).some((p) => p.h || p.m);
  const askFirst = (e: { preventDefault: () => void }) => {
    if (!filled || discarding) return;
    e.preventDefault();
    setDiscarding(true);
    requestAnimationFrame(() => {
      leaveRow.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      leaveRow.current?.querySelector("button")?.focus();
    });
  };
  const taskId = useRef<string | null>(null); // kept across retries, so a retry can't make a second task
  const [createdId, setCreatedId] = useState<string | null>(null); // for "View task"
  // Files already in storage, so a retry only lists them instead of uploading them again.
  const stored = useRef(new Map<File, { name: string; path: string; type: string; size: number }>());
  const edge = useEdge();
  const submitButton = useRef<HTMLButtonElement>(null);
  const createdHeading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (phase === "created") createdHeading.current?.focus();
  }, [phase]);

  // A failed save brings focus back to the button (the fieldset dropped it while saving).
  useEffect(() => {
    if (errors.save) submitButton.current?.focus();
  }, [errors.save]);

  // Photos shrink as they're added, so the list shows the size that will really upload.
  // Create waits while they shrink, so no photo is left out of the save.
  async function addFiles(list: FileList | null) {
    if (!list?.length || phase !== "editing") return; // a file dropped mid-save would never be sent
    const picked = [...list]; // copied now: the input is cleared right after this call
    setAdding((n) => n + 1);
    const all = await Promise.all(picked.map(shrinkPhoto));
    setAdding((n) => n - 1);
    setFiles((current) => [...current, ...all.filter((f) => f.size <= MAX_BYTES)]);
    setRejected((current) => [...current, ...all.filter((f) => f.size > MAX_BYTES)]);
    setErrors((e) => ({ ...e, files: undefined }));
  }

  // Signed upload links, then each file straight to storage with progress, then the rows.
  // Returns the files that didn't make it.
  async function upload(id: string, list: File[]): Promise<File[]> {
    if (!list.length) return [];
    const send = list.filter((f) => !stored.current.has(f));
    setProgress(list.map((f) => (stored.current.has(f) ? 1 : 0)));
    try {
      if (send.length) {
        const prep = await prepareUploads(id, send.map((f) => ({ name: f.name, size: f.size })));
        if (!prep.ok) return list;
        await Promise.all(
          send.map(async (f, i) => {
            const at = list.indexOf(f);
            const ok = await putFile(prep.uploads[i].url, f, (p) => setProgress((all) => all.map((v, j) => (j === at ? p : v))));
            if (ok) stored.current.set(f, { name: f.name, path: prep.uploads[i].path, type: f.type, size: f.size });
          }),
        );
      }
      const done = list.filter((f) => stored.current.has(f));
      if (done.length && !(await saveFiles(id, done.map((f) => stored.current.get(f)!))).ok) return list;
      return list.filter((f) => !stored.current.has(f));
    } catch {
      return list;
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const next = {
      title: title.trim() ? undefined : "Add a title so people know what this task is.",
      assignees: assignees.length ? undefined : "Choose at least one person.",
      start: notADate(typed.start, start, "start"),
      due: notADate(typed.due, due, "due") ?? (due && due < today() ? `That date has passed. Choose ${formatDay(today())} or later.` : undefined),
      dates: start && due && start > due ? "The start date is after the due date." : undefined,
      files: files.length > MAX_FILES ? `Attach up to ${MAX_FILES} files. Remove ${files.length - MAX_FILES}.` : undefined,
    };
    setErrors(next);
    // Focus the first field to fix: it scrolls into view and its error is read out.
    const first = next.title ? "nt-title" : next.assignees ? "nt-assign-add" : next.start || next.dates ? "nt-start" : next.due ? "nt-due" : next.files ? "nt-files" : null;
    if (first) return document.getElementById(first)?.focus();
    setPhase("saving");
    edge.start();
    const id = (taskId.current ??= crypto.randomUUID());
    let error: string | null = null;
    try {
      const saved = await createTask({
        id,
        title,
        description,
        priority,
        startDate: start || null,
        dueDate: due || null,
        tags,
        private: isPrivate,
        email: byEmail,
        assignees: assignees.map((a) => a.id),
        planned: Object.fromEntries(
          assignees
            .map((a) => [a.id, (Number(planned[a.id]?.h) || 0) * 60 + (Number(planned[a.id]?.m) || 0)] as const)
            .filter(([, min]) => min > 0),
        ),
      });
      if (!saved.ok) error = saved.error;
    } catch {
      error = "Couldn’t reach the server. Check your connection and try again.";
    }
    if (error) {
      edge.stop();
      setPhase("editing");
      setErrors({ save: error });
      return;
    }
    setFailed(await upload(id, files));
    setCreatedId(id);
    edge.finish();
    setPhase("created");
  }

  async function retry() {
    setRetrying(true);
    const left = await upload(taskId.current!, failed);
    setFailed(left);
    setRetrying(false);
    if (!left.length) createdHeading.current?.focus(); // the button that had focus is gone
  }

  function reset() {
    taskId.current = null;
    setCreatedId(null);
    stored.current.clear();
    setTitle("");
    setDescription("");
    setAssignees(mine());
    youByDefault.current = true;
    setPriority("medium");
    setStart("");
    setDue("");
    setTyped({});
    setTags([]);
    setPlanned({});
    setPrivate(false);
    setByEmail(false);
    setFiles([]);
    setRejected([]);
    setProgress([]);
    setFailed([]);
    setErrors({});
    setPhase("editing");
  }

  const others = assignees.filter((a) => a.id !== me.id);
  const who = joinNames(others.map((a) => firstName(a.full_name)));
  const saving = phase === "saving";
  const dates = start && due ? `${formatDay(start)} – ${formatDay(due)}` : due ? dueLabel(due) : start ? `Starts ${formatDay(start)}` : "";

  return (
    <>
      <TopBar me={me} bell={bell} newTask={false} />
      <main
        // A file dropped beside the drop zone mustn't open in the tab and lose the form (text drops into fields still work).
        onDragOver={(e) => e.dataTransfer.types.includes("Files") && e.preventDefault()}
        onDrop={(e) => e.dataTransfer.types.includes("Files") && e.preventDefault()}
        className="mx-auto w-full max-w-[560px] px-3 pb-14 pt-6 sm:px-0"
      >
        <div className="relative rounded-panel bg-white shadow-solid">
          {phase === "created" ? (
            <section aria-labelledby="nt-created" className="flex flex-col gap-5 px-5 pb-7 pt-7 sm:px-[30px]">
              <div className="flex items-start justify-between gap-3">
                <span aria-hidden className="grid size-14 place-items-center rounded-full bg-green-tint text-green-strong">
                  <Check className="size-6" strokeWidth={1.8} />
                </span>
                <CloseLink />
              </div>
              <div className="flex flex-col gap-1.5">
                <h1 id="nt-created" ref={createdHeading} tabIndex={-1} className="text-24 font-medium outline-none">
                  Task created
                </h1>
                <p className="text-15 text-ink-2">
                  {who ? `${who} will see it in their list and get a notification.` : "It’s in your list under Assigned to me."}
                </p>
              </div>
              <div className="flex flex-col gap-3.5 rounded-card bg-field p-5">
                <span className="flex items-start gap-3">
                  <span className="mt-[5px] flex">
                    <PriorityDot priority={priority} />
                  </span>
                  <span className="min-w-0 flex-1 text-18 font-medium">{title}</span>
                  {isPrivate && (
                    <span className="inline-flex shrink-0 items-center gap-1 text-13 text-ink-2">
                      <Lock className="size-3.5" strokeWidth={1.5} aria-hidden />
                      Private
                    </span>
                  )}
                </span>
                {tags.length > 0 && (
                  <span className="flex flex-wrap gap-1.5">
                    {tags.map((t) => (
                      <span key={t} className="inline-flex h-6 items-center rounded-full bg-white px-2.5 text-12 text-ink-2 ring-1 ring-line">
                        {t}
                      </span>
                    ))}
                  </span>
                )}
                <span className="flex flex-wrap items-center gap-3">
                  <Avatars people={assignees.map((a) => ({ ...a, acknowledged_at: a.id === me.id ? "self" : null }))} />
                  {who && <span className="text-13 text-ink-2">Waiting on “Got it” from {who}</span>}
                  {dates && <span className="ml-auto text-14 text-ink-2">{dates}</span>}
                </span>
              </div>
              {failed.length > 0 && (
                <div role="alert" className="flex flex-wrap items-center gap-3 rounded-field bg-pink-tint p-3.5 pl-4">
                  <p className="min-w-0 flex-1 break-words text-14 text-pink-strong">
                    {failed.length === 1 ? "1 file didn’t upload" : `${failed.length} files didn’t upload`}: {failed.map((f) => f.name).join(", ")}.
                  </p>
                  <button type="button" onClick={retry} disabled={retrying} className={cn(button.secondary, "h-9 px-4 text-14")}>
                    {retrying ? "Uploading…" : "Upload again"}
                  </button>
                </div>
              )}
              <div className="flex flex-wrap justify-end gap-3 pt-1">
                <button type="button" onClick={reset} disabled={retrying} className={cn(button.secondary, "h-11 max-sm:flex-auto")}>
                  Create another
                </button>
                <Link href={`/?task=${createdId}`} className={cn(button.primary, "h-11 max-sm:flex-auto")}>
                  View task
                </Link>
              </div>
            </section>
          ) : (
            <form onSubmit={submit} noValidate>
              {/* Disabled while saving, so what's sent is what's on screen. */}
              <fieldset disabled={saving} className="flex min-w-0 flex-col gap-5 px-5 pb-7 pt-7 sm:px-[30px]">
                <div className="flex min-h-8 items-center justify-between gap-3">
                  <h1 className="text-24 font-medium">New task</h1>
                  {!saving && <CloseLink onClick={askFirst} />}
                </div>

                <div className="flex flex-col gap-2">
                  <label htmlFor="nt-title" className={labelText}>
                    Title
                  </label>
                  <input
                    id="nt-title"
                    autoFocus
                    value={title}
                    onChange={(e) => {
                      setTitle(e.target.value);
                      setErrors((all) => ({ ...all, title: undefined }));
                    }}
                    maxLength={200}
                    placeholder="Prepare Q4 vendor report"
                    aria-invalid={!!errors.title}
                    aria-describedby={errors.title ? "nt-title-error" : undefined}
                    className={cn(field, "h-12 rounded-field")}
                  />
                  {errors.title && (
                    <div role="alert">
                      <ErrorText id="nt-title-error">{errors.title}</ErrorText>
                    </div>
                  )}
                </div>

                <div className="flex flex-col gap-2">
                  <label htmlFor="nt-description" className={labelText}>
                    Description
                  </label>
                  <FormatBox id="nt-description" value={description} onChange={setDescription} max={10000} placeholder="Add details, links, or steps…" />
                  <p className="text-12 text-ink-2">A line that starts with [ ] becomes a step in the task’s checklist.</p>
                </div>

                <AssigneeField
                  me={me}
                  options={assignable}
                  value={assignees}
                  error={errors.assignees}
                  onChange={(next) => {
                    // Giving it to someone takes you off, unless you then pick yourself too.
                    setAssignees(youByDefault.current && next.length > assignees.length ? next.filter((m) => m.id !== me.id) : next);
                    youByDefault.current = false;
                    setErrors((e) => ({ ...e, assignees: undefined }));
                  }}
                />

                {assignees.length > 0 && (
                  <fieldset className="flex flex-col gap-2">
                    <legend className={cn(labelText, "mb-2")}>
                      Time needed <span className="text-ink-2">(optional)</span>
                    </legend>
                    {assignees.map((a) => {
                      const v = planned[a.id] ?? { h: "", m: "" };
                      const set = (k: "h" | "m", raw: string) =>
                        setPlanned((all) => ({ ...all, [a.id]: { ...v, [k]: raw.replace(/\D/g, "").slice(0, k === "m" ? 2 : 4) } }));
                      // max-w and pl/pr, not w-16 and px-3: field's w-full and px-[18px] come later in the CSS and would win.
                      return (
                        <div key={a.id} className="flex items-center gap-2">
                          <span className="min-w-0 flex-1 truncate text-15">{a.id === me.id ? "You" : a.full_name}</span>
                          <input
                            inputMode="numeric"
                            aria-label={`Hours needed from ${a.full_name}`}
                            value={v.h}
                            onChange={(e) => set("h", e.target.value)}
                            placeholder="0"
                            className={cn(field, "h-11 max-w-16 rounded-field pl-3 pr-3 text-center")}
                          />
                          <span className="text-14 text-ink-2">h</span>
                          <input
                            inputMode="numeric"
                            aria-label={`Minutes needed from ${a.full_name}`}
                            value={v.m}
                            onChange={(e) => set("m", e.target.value)}
                            placeholder="0"
                            className={cn(field, "h-11 max-w-16 rounded-field pl-3 pr-3 text-center")}
                          />
                          <span className="text-14 text-ink-2">m</span>
                        </div>
                      );
                    })}
                  </fieldset>
                )}

                <EmailToggle checked={byEmail} onChange={setByEmail} />
                {me.role === "top_management" && <PrivateToggle checked={isPrivate} onChange={setPrivate} />}

                <div className="flex flex-col gap-2">
                  <div className="grid gap-5 sm:grid-cols-2">
                    <DateField
                      id="nt-start"
                      label="Start date"
                      value={start}
                      max={due || undefined}
                      error={errors.start}
                      invalid={!!errors.dates}
                      onType={(digits) => {
                        setTyped((t) => ({ ...t, start: digits }));
                        setErrors((all) => ({ ...all, start: undefined }));
                      }}
                      onChange={(v) => {
                        setStart(v);
                        setTyped((t) => ({ ...t, start: undefined }));
                        setErrors((all) => ({ ...all, start: undefined, dates: undefined }));
                      }}
                    />
                    <DateField
                      id="nt-due"
                      label="Due date"
                      value={due}
                      min={start > today() ? start : today()}
                      error={errors.due}
                      invalid={!!errors.dates}
                      onType={(digits) => {
                        setTyped((t) => ({ ...t, due: digits }));
                        setErrors((all) => ({ ...all, due: undefined }));
                      }}
                      onChange={(v) => {
                        setDue(v);
                        setTyped((t) => ({ ...t, due: undefined }));
                        setErrors((all) => ({ ...all, due: undefined, dates: undefined }));
                      }}
                    />
                  </div>
                  {errors.dates && (
                    <div role="alert">
                      <ErrorText id="nt-dates-error">{errors.dates}</ErrorText>
                    </div>
                  )}
                </div>

                <Segmented legend="Priority" name="priority" value={priority} options={PRIORITIES} onChange={setPriority} />

                <TagsField value={tags} onChange={setTags} />

                <Attachments
                  files={files}
                  rejected={rejected}
                  progress={saving ? progress : []}
                  error={errors.files}
                  onAdd={addFiles}
                  onRemove={(i) => {
                    setFiles((all) => all.filter((_, j) => j !== i));
                    setErrors((e) => ({ ...e, files: undefined }));
                  }}
                  onDismiss={(i) => setRejected((all) => all.filter((_, j) => j !== i))}
                />

                {errors.save && (
                  <div role="alert">
                    <ErrorText id="nt-save-error">{errors.save}</ErrorText>
                  </div>
                )}

                <div ref={leaveRow} className="flex flex-wrap items-center justify-end gap-3 pt-1">
                  {/* Hidden while saving: leaving then wouldn't stop the task being made. */}
                  {!saving &&
                    (discarding ? (
                      <>
                        <span className="mr-auto text-14 text-ink">Discard this task? What you typed goes.</span>
                        <button type="button" onClick={() => setDiscarding(false)} className={cn(button.secondary, "h-11")}>
                          Keep editing
                        </button>
                        <Link href="/" className={cn(button.secondary, "h-11 text-pink-label")}>
                          <Leaving label="Discard" />
                        </Link>
                      </>
                    ) : (
                      <Link href="/" onClick={askFirst} className={cn(button.secondary, "h-11")}>
                        <Leaving label="Cancel" />
                      </Link>
                    ))}
                  <button ref={submitButton} type="submit" disabled={adding > 0} className={cn(button.primary, "h-11 min-w-[132px]")}>
                    {saving ? (files.length ? "Uploading…" : "Creating…") : adding ? "Adding photos…" : "Create task"}
                  </button>
                </div>
              </fieldset>
            </form>
          )}
          <ProgressEdge phase={edge.phase} radius={28} />
        </div>
      </main>
    </>
  );
}

// A link's words while the list it opens is still loading, so the press shows it counted.
function Leaving({ label }: { label: string }) {
  const { pending } = useLinkStatus();
  return pending ? "Opening tasks…" : label;
}

function CloseLink({ onClick }: { onClick?: (e: { preventDefault: () => void }) => void }) {
  return (
    <Link
      href="/"
      onClick={onClick}
      aria-label="Close and go back to tasks"
      className="press grid size-8 shrink-0 place-items-center rounded-full bg-field ring-1 ring-line"
    >
      <X className="size-4" strokeWidth={1.8} aria-hidden />
    </Link>
  );
}

// error: this box's own (what's typed isn't a date); invalid: it's part of the dates error below both.
function DateField({
  id,
  label,
  value,
  min,
  max,
  error,
  invalid,
  onType,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  min?: string;
  max?: string;
  error?: string;
  invalid: boolean;
  onType: (digits: string) => void; // every keystroke, as the digits the box will show
  onChange: (v: string) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className={labelText}>
        {label}
      </label>
      <DateInput
        id={id}
        min={min}
        max={max ?? "9999-12-31"} // without a max, Chrome's picker takes 5- and 6-digit years
        value={value}
        onChange={onChange}
        onInput={(e) => onType(dateDigits(e.currentTarget.value))}
        report={false}
        aria-invalid={!!error || invalid}
        aria-describedby={error ? `${id}-error` : invalid ? "nt-dates-error" : undefined}
        className={cn(field, "h-12 rounded-full")}
      />
      {error && (
        <div role="alert">
          <ErrorText id={`${id}-error`}>{error}</ErrorText>
        </div>
      )}
    </div>
  );
}

// Also sends each person it is for an email, the task's details and a button that opens it. Off until ticked.
function EmailToggle({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-field bg-field p-3.5 has-[:focus-visible]:outline-1 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ink-2">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="sr-only" />
      <span
        aria-hidden
        className={cn(
          "mt-0.5 grid size-5 shrink-0 place-items-center rounded-full",
          checked ? "bg-ink text-white" : "bg-white ring-[1.5px] ring-inset ring-muted",
        )}
      >
        {checked && <Check className="size-3" strokeWidth={2.5} />}
      </span>
      <span className="min-w-0">
        <span className="flex items-center gap-1.5 text-15 text-ink">
          <Mail className="size-3.5" strokeWidth={1.5} aria-hidden />
          Also send it by email
        </span>
        <span className="block text-13 text-ink-2">Each person it’s for gets an email with the task and a button to open it. People you add later in the chat are emailed automatically.</span>
      </span>
    </label>
  );
}

// Top Management only: the task stays out of the assignees' managers' lists.
function PrivateToggle({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-field bg-field p-3.5 has-[:focus-visible]:outline-1 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ink-2">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="sr-only" />
      <span
        aria-hidden
        className={cn(
          "mt-0.5 grid size-5 shrink-0 place-items-center rounded-full",
          checked ? "bg-ink text-white" : "bg-white ring-[1.5px] ring-inset ring-muted",
        )}
      >
        {checked && <Check className="size-3" strokeWidth={2.5} />}
      </span>
      <span className="min-w-0">
        <span className="flex items-center gap-1.5 text-15 text-ink">
          <Lock className="size-3.5" strokeWidth={1.5} aria-hidden />
          Private task
        </span>
        <span className="block text-13 text-ink-2">Only the people on it and Top Management can see it. Their manager can’t.</span>
      </span>
    </label>
  );
}

// Chips for the chosen people plus a searchable list of everyone you may assign, with each
// person's workload. Anyone on leave gets a warning (it doesn't stop you).
function AssigneeField({
  me,
  options,
  value,
  error,
  onChange,
}: {
  me: Me;
  options: Member[];
  value: Member[];
  error?: string;
  onChange: (next: Member[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const chosen = new Set(value.map((m) => m.id));
  const toggle = (m: Member) => onChange(chosen.has(m.id) ? value.filter((v) => v.id !== m.id) : [...value, m]);
  const name = (m: Member) => (m.id === me.id ? `${firstName(m.full_name)} (you)` : firstName(m.full_name));
  const away = value.filter(onLeave);

  return (
    <div className="flex flex-col gap-2">
      <span id="nt-assign-label" className={labelText}>
        Assign to
      </span>
      <div className="relative">
        <div
          role="group"
          aria-labelledby="nt-assign-label"
          aria-describedby={error ? "nt-assign-error" : "nt-assign-help"}
          className={cn(
            "flex min-h-[52px] flex-wrap items-center gap-2 rounded-tile border bg-field px-3 py-2",
            error ? "border-[1.5px] border-pink-label" : "border-line",
          )}
        >
          {value.map((m) => (
            <span key={m.id} className="inline-flex h-8 items-center gap-1.5 rounded-full bg-white pl-1 text-13 ring-1 ring-line">
              {m.avatar_url ? (
                <Avatar person={m} size={22} />
              ) : (
                <span
                  aria-hidden
                  className={cn(
                    "grid size-[22px] place-items-center rounded-full text-11",
                    CHIP_TINTS[options.findIndex((o) => o.id === m.id) % CHIP_TINTS.length],
                  )}
                >
                  {initials(m.full_name)}
                </span>
              )}
              {name(m)}
              <IconButton ghost label={`Remove ${m.full_name}`} size={28} onClick={() => toggle(m)} className="text-ink-2">
                <X className="size-3" strokeWidth={2} />
              </IconButton>
            </span>
          ))}
          <button
            id="nt-assign-add"
            type="button"
            aria-expanded={open}
            aria-controls="nt-people"
            aria-describedby={error ? "nt-assign-error" : undefined}
            onClick={() => setOpen((o) => !o)}
            className="h-8 rounded-full px-3 text-13 text-ink-2 hover:bg-tray hover:text-ink aria-expanded:bg-tray aria-expanded:text-ink"
          >
            + Add
          </button>
        </div>
        <Popover open={open} onClose={() => setOpen(false)} align="left" className="w-80 max-w-full">
          <PeoplePicker id="nt-people" me={me} options={options} chosen={chosen} onToggle={toggle} />
        </Popover>
      </div>
      {error ? (
        <div role="alert">
          <ErrorText id="nt-assign-error">{error}</ErrorText>
        </div>
      ) : (
        <p id="nt-assign-help" className="text-12 text-ink-2">
          {
            {
              top_management: "You can assign anyone in Top, Middle or Lower management.",
              manager: "You can assign anyone in Middle or Lower management.",
              employee: "You can assign yourself and anyone in Lower management.",
            }[me.role]
          }
        </p>
      )}
      <div aria-live="polite" className="flex flex-col gap-1">
        {away.map((m) => (
          <p key={m.id} className="flex items-center gap-1.5 text-13 text-yellow-label">
            <CircleAlert className="size-4 shrink-0" strokeWidth={1.5} aria-hidden />
            {m.id === me.id ? "You’re" : `${firstName(m.full_name)} is`} on leave till {untilLabel(m.away_until!)}.
          </p>
        ))}
      </div>
    </div>
  );
}

// Short labels such as "Finance" or "Client A". Enter or a comma adds one; Backspace in the
// empty box removes the last.
function TagsField({ value, onChange }: { value: string[]; onChange: (tags: string[]) => void }) {
  const [text, setText] = useState("");

  function add(raw: string) {
    const tag = raw.trim();
    if (tag && value.length < MAX_TAGS && !value.some((t) => t.toLowerCase() === tag.toLowerCase())) onChange([...value, tag]);
    setText("");
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      e.preventDefault(); // a tag, not a submit
      add(text);
    } else if (e.key === "Backspace" && !text && value.length) {
      onChange(value.slice(0, -1));
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <label htmlFor="nt-tags" className={labelText}>
        Tags
      </label>
      <div className="flex min-h-[52px] flex-wrap items-center gap-2 rounded-tile border border-line bg-field px-3 py-2 has-[input:focus-visible]:outline-1 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-ink-2">
        {value.map((t) => (
          <span key={t} className="inline-flex h-8 items-center rounded-full bg-white pl-3 text-13 ring-1 ring-line">
            {t}
            <IconButton ghost label={`Remove tag ${t}`} size={28} onClick={() => onChange(value.filter((x) => x !== t))} className="text-ink-2">
              <X className="size-3" strokeWidth={2} />
            </IconButton>
          </span>
        ))}
        {value.length < MAX_TAGS && (
          <input
            id="nt-tags"
            value={text}
            onChange={(e) => (e.target.value.endsWith(",") ? add(e.target.value.slice(0, -1)) : setText(e.target.value))}
            onKeyDown={onKeyDown}
            onBlur={() => add(text)}
            maxLength={24}
            placeholder={value.length ? "" : "Finance, Client A…"}
            aria-describedby="nt-tags-help"
            className="h-8 min-w-24 flex-1 bg-transparent px-1 text-15 text-ink outline-none placeholder:text-ink-2 max-lg:text-16"
          />
        )}
      </div>
      <p id="nt-tags-help" className="text-12 text-ink-2">
        Press Enter after each tag. Up to {MAX_TAGS}.
      </p>
    </div>
  );
}

// Drop zone plus the picked files (with upload progress while saving). On phones a camera
// button opens the back camera. Files over the limit are listed with a reason and never uploaded.
function Attachments({
  files,
  rejected,
  progress,
  error,
  onAdd,
  onRemove,
  onDismiss,
}: {
  files: File[];
  rejected: File[];
  progress: number[];
  error?: string;
  onAdd: (list: FileList | null) => void;
  onRemove: (index: number) => void;
  onDismiss: (index: number) => void;
}) {
  const [dragging, setDragging] = useState(false);
  const camera = useRef<HTMLInputElement>(null);
  const picked = (e: ChangeEvent<HTMLInputElement>) => {
    onAdd(e.target.files);
    e.target.value = "";
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <span className={labelText}>Attachments</span>
        <button
          type="button"
          onClick={() => camera.current?.click()}
          className="hidden h-8 items-center gap-1.5 rounded-full px-3 text-13 text-ink ring-1 ring-line hover:bg-field pointer-coarse:inline-flex"
        >
          <Camera className="size-4" strokeWidth={1.5} aria-hidden />
          Take photo
        </button>
        <input ref={camera} type="file" accept="image/*" capture="environment" className="sr-only" tabIndex={-1} aria-hidden onChange={picked} />
      </div>
      <label
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          onAdd(e.dataTransfer.files);
        }}
        className={cn(
          "flex h-20 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-card border border-dashed bg-field text-center transition-colors has-[:focus-visible]:outline-1 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ink-2",
          dragging ? "border-blue bg-blue-tint" : "border-line-strong",
        )}
      >
        <span className="text-14 text-ink-2">
          Drop files here or <span className="text-ink underline underline-offset-2">browse</span>
        </span>
        <span className="text-12 text-ink-2">
          Up to {MAX_FILES} files, {MAX_UPLOAD_MB} MB each. Photos are made smaller.
        </span>
        <input
          id="nt-files"
          type="file"
          multiple
          aria-invalid={!!error}
          aria-describedby={error ? "nt-files-error" : undefined}
          className="sr-only"
          onChange={picked}
        />
      </label>
      {(files.length > 0 || rejected.length > 0) && (
        <ul className="flex flex-col gap-2">
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`} className="flex items-center gap-3 rounded-field bg-field p-2.5">
              <FileTypeTile name={f.name} mime={f.type} size={36} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-14">{f.name}</span>
                <span className="block text-12 text-ink-2">
                  {fileSize(f.size)}
                  {progress[i] !== undefined && ` · ${progress[i] < 1 ? `Uploading ${Math.round(progress[i] * 100)}%` : "Uploaded"}`}
                </span>
              </span>
              <IconButton label={`Remove ${f.name}`} size={32} onClick={() => onRemove(i)}>
                <X className="size-3.5" strokeWidth={1.8} />
              </IconButton>
            </li>
          ))}
          {rejected.map((f, i) => (
            <li key={`${f.name}-${i}`} className="flex items-center gap-3 rounded-field bg-pink-tint p-2.5">
              <FileTypeTile name={f.name} mime={f.type} size={36} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-14">{f.name}</span>
                <span className="block text-12 text-pink-label">
                  {fileSize(f.size)} is over the {MAX_UPLOAD_MB} MB limit. Remove it or send a smaller file.
                </span>
              </span>
              <IconButton label={`Dismiss ${f.name}`} size={32} onClick={() => onDismiss(i)}>
                <X className="size-3.5" strokeWidth={1.8} />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <div role="alert">
          <ErrorText id="nt-files-error">{error}</ErrorText>
        </div>
      )}
    </div>
  );
}
