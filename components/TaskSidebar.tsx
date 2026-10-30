"use client";

import Image from "next/image";
import { CalendarDays, Check, ChevronDown, ChevronRight, CircleAlert, Download, ImageIcon, Lock, MessageCircleQuestion, Pencil, Play, Plus, Share, Square, Star, Trash2, X } from "lucide-react";
import { startTransition, useEffect, useOptimistic, useRef, useState, type FormEvent, type ReactNode } from "react";
import { loadThread, logTime, removeChecklistItem, removeTime, saveChecklist, tickChecklist, timer } from "@/app/(app)/actions";
import { askedLine } from "@/lib/dashboard";
import { fetchFile } from "@/lib/data/browser";
import { zip, zipNames } from "@/lib/zip";
import type { Attachment, ChecklistItem, Me, Member, Person, Priority, Result, Status, Task, Thread, TimeEntry } from "@/lib/types";
import { gotItPending, goesToReview, isOverdue, latestLine, reviewWait } from "@/lib/tasks";
import { clock, cn, dayOf, daysBetween, dueLabel, fileSize, firstName, formatDay, isMedia, isVoice, longDay, onLeave, shortDate, shortName, today, untilLabel } from "@/lib/utils";
import { showPhoto } from "./Chat";
import { ExportButton } from "./ExportButton";
import { FormatBox } from "./FormatBox";
import { RichText } from "./RichText";
import { hours } from "./TaskMeta";
import {
  Avatar,
  BackCrumb,
  Badge,
  button,
  DateField,
  ErrorText,
  field,
  FileTypeTile,
  IconButton,
  labelText,
  OwnerBadge,
  PeoplePicker,
  Popover,
  PRIORITY,
  STATUS,
  Tabs,
  TONE,
  UnreadBadge,
  type Tone,
} from "./ui";

type Panel = "checklist" | "activity" | "files";
const OFFLINE = "Couldn’t reach the server. Check your connection and try again.";
const MAX_ITEMS = 50; // the database's limit
const HOUR = 3_600_000;

// One checklist change, laid over the list until its reply arrives.
type ItemOp = { save: ChecklistItem } | { tick: string; done: boolean } | { remove: string };
const applyItem = (items: ChecklistItem[], op: ItemOp) =>
  "save" in op
    ? items.some((i) => i.id === op.save.id)
      ? items.map((i) => (i.id === op.save.id ? op.save : i))
      : [...items, op.save]
    : "tick" in op
      ? items.map((i) => (i.id === op.tick ? { ...i, done: op.done } : i))
      : items.filter((i) => i.id !== op.remove);

// 44px tall to tap, the room above and below the 28px pill included.
const addButton =
  "relative inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-13 text-ink-2 ring-1 ring-line before:absolute before:inset-x-0 before:-inset-y-2 hover:bg-field hover:text-ink aria-expanded:bg-field aria-expanded:text-ink";

// The open task. Everything above the Chat bar scrolls as one column (details first, then the
// tabs, which stick to the top); the Chat bar stays pinned below and opens the chat beside the
// task (desktop) or over it (phones and tablets).
export function TaskSidebar({
  task,
  thread,
  loading,
  failed,
  onRetry,
  onToast,
  otherTimer,
  me,
  assignable,
  chatOpen,
  closeLabel,
  onClose,
  onOpenChat,
  onStatus,
  onAcknowledge,
  onReview,
  onPatch,
  onExtend,
  onAskUpdate,
  onDelete,
}: {
  task: Task;
  thread: Thread;
  loading: boolean; // the chat hasn't arrived yet
  failed: boolean; // and the last try to load it didn't work
  onRetry: () => void; // loads the thread again: after a failed load, and after a time change
  onToast: (text: string) => void;
  otherTimer: string | null; // the title of another task your timer runs on: starting one here stops it
  me: Me;
  assignable: Member[];
  chatOpen: boolean;
  closeLabel: string; // where closing goes: Tasks, or the page it was opened from
  onClose: () => void;
  onOpenChat: () => void;
  onStatus: (status: Status) => void;
  onAcknowledge: () => void;
  onReview: (approve: boolean) => void;
  onPatch: (patch: Partial<Task>) => Promise<boolean>;
  onExtend: () => void; // opens Extend, which asks for the new day and why
  onAskUpdate: () => void;
  onDelete: () => void;
}) {
  const [panel, setPanel] = useState<Panel>(
    task.checklist.length && (task.created_by.id === me.id || task.assignees.some((a) => a.id === me.id) || me.is_owner) ? "checklist" : "activity",
  );
  const [editing, setEditing] = useState(false);
  const [stuck, setStuck] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const tabsAt = useRef<HTMLDivElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);

  const isCreator = task.created_by.id === me.id;
  const mine = task.assignees.find((a) => a.id === me.id);
  const member = isCreator || !!mine; // the people on it: status, time, Got it
  // Chat, files and the checklist: the people on it, and the owner (who reads and writes all of them).
  const inside = member || me.is_owner;
  // Reading the chat, files and activity: those, and whoever asked for an update on the task.
  const reads = inside || !!task.asked_by_me;
  const isOpen = task.status !== "done"; // a done task's checklist and time stay as they were
  const canChange = member && isOpen;
  const canTick = inside && isOpen; // the checklist
  const daysLate = isOverdue(task) ? daysBetween(task.due_date!, today()) : 0;
  const latest = task.latest;

  // Checklist ticks and edits and the timer show at once and save one at a time, each with values
  // (never a toggle or the whole checklist). The optimistic copy stays until every pending change
  // has its reply, which brings the fresh list, so quick ticks never flicker back. A refusal or a
  // lost connection puts back what the server has and says why.
  const [items, changeItems] = useOptimistic(task.checklist, applyItem);
  const [time, setTime] = useOptimistic(task.time);
  const progress = inside ? { done: items.filter((i) => i.done).length, total: items.length } : task.progress;
  const people = [task.created_by, ...task.assignees.filter((a) => a.id !== task.created_by.id)];

  function save(show: () => void, action: () => Promise<Result>, then?: () => void) {
    return new Promise<boolean>((resolve) =>
      startTransition(async () => {
        if (!navigator.onLine) {
          // Offline: say so now instead of waiting for the request to fail.
          onToast(OFFLINE);
          return resolve(false);
        }
        show();
        const res = await action().catch(() => ({ ok: false, error: OFFLINE }) as const);
        if (res.ok) then?.();
        else onToast(res.error);
        resolve(res.ok);
      }),
    );
  }
  const saveItem = (i: ChecklistItem) =>
    save(
      () => changeItems({ save: i }),
      () => saveChecklist({ id: i.id, taskId: task.id, title: i.title, note: i.note, assigneeId: i.assignee?.id ?? null, dueDate: i.due_date }),
    );
  const tickItem = (i: ChecklistItem) =>
    void save(
      () => changeItems({ tick: i.id, done: !i.done }),
      () => tickChecklist(i.id, !i.done),
    );
  const removeItem = (i: ChecklistItem) =>
    void save(
      () => changeItems({ remove: i.id }),
      () => removeChecklistItem(i.id),
    );
  // One timer per person: starting it here stops yours on any other task, and the toast says so.
  // Clicks wait for the reply: a double click on Start would otherwise read its second click as
  // Stop and log a minute nobody worked.
  const timing = useRef(false);
  function toggleTimer() {
    if (timing.current) return;
    timing.current = true;
    const start = !time.running_since;
    void save(
      () => setTime({ ...time, running_since: start ? new Date().toISOString() : null }),
      () => timer(task.id, start),
      () => {
        if (start && otherTimer) onToast(`Stopped your timer on “${otherTimer}”.`);
        onRetry(); // the hours per person
      },
    ).finally(() => (timing.current = false));
  }
  // With only activity lines so far, the newest one: never "No messages yet." beside an unread count.
  const line = thread.messages.findLast((m) => m.kind === "activity");
  const preview = latest
    ? `${latest.sender}: ${latestLine(latest)}`
    : line
      ? `${line.sender.id === me.id ? "You" : firstName(line.sender.full_name)} ${line.body}`
      : loading
        ? failed
          ? "Couldn’t load the chat."
          : "Loading…"
        : "No messages yet.";

  function show(next: Panel) {
    setPanel(next);
    // Already scrolled past the details: start the new tab right under the tabs.
    if (stuck && scroller.current && tabsAt.current) scroller.current.scrollTop = tabsAt.current.offsetTop;
  }

  // Buttons that disappear once tapped (Got it, Approve): keep keyboard focus inside the panel.
  const keepFocus = (e: { currentTarget: HTMLElement }) => (e.currentTarget.closest("[role=dialog]") as HTMLElement | null)?.focus();

  function review(e: { currentTarget: HTMLElement }, approve: boolean) {
    if (approve) keepFocus(e); // Reopen stays until its dialog succeeds, so focus returns to it
    onReview(approve);
  }

  // The owner deletes anyone's task too (the owner, 30 Oct); its creator is told.
  function remove() {
    const told = isCreator ? "" : ` ${firstName(task.created_by.full_name)} will be told.`;
    if (confirm(`Move “${task.title}” to the bin?${told} You can restore it from the bin for 30 days.`)) onDelete();
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 px-5 pt-5 sm:px-6 sm:pt-6">
        <BackCrumb label={closeLabel} onClick={onClose} className="lg:hidden" />
        <span className="relative ml-auto flex items-center gap-2">
          <IconButton label="Star" aria-pressed={task.starred} size={36} onClick={() => onPatch({ starred: !task.starred })}>
            <Star className={cn("size-[18px]", task.starred && "fill-yellow")} strokeWidth={1.5} />
          </IconButton>
          <ShareButton task={task} />
          {isCreator && task.status === "done" && <ExportButton task={task} />}
          {isCreator && (
            <IconButton
              ref={editButton}
              label="Edit task"
              aria-pressed={editing}
              size={36}
              onClick={() => setEditing((e) => !e)}
              className="aria-pressed:bg-ink aria-pressed:text-white aria-pressed:ring-ink"
            >
              <Pencil className="size-[18px]" strokeWidth={1.5} />
            </IconButton>
          )}
          {(isCreator || me.is_owner) && (
            <IconButton label="Move to bin" size={36} onClick={remove}>
              <Trash2 className="size-[18px]" strokeWidth={1.5} />
            </IconButton>
          )}
          <IconButton label="Close task" size={36} onClick={onClose} className="max-lg:hidden">
            <X className="size-[18px]" strokeWidth={1.5} />
          </IconButton>
        </span>
      </div>

      <div
        ref={scroller}
        onScroll={(e) => setStuck(!!tabsAt.current && e.currentTarget.scrollTop > tabsAt.current.offsetTop)}
        className="relative flex min-h-0 flex-1 scroll-pb-4 scroll-pt-18 flex-col overflow-y-auto overscroll-contain [mask-image:linear-gradient(to_bottom,transparent,black_12px,black_calc(100%_-_12px),transparent)]"
      >
        <div className="px-5 pt-4 sm:px-6">
          {editing ? (
            <EditForm
              task={task}
              onSave={async (patch) => {
                if (!(await onPatch(patch))) return; // a failed save keeps the form and what was typed
                setEditing(false);
                editButton.current?.focus();
              }}
              onCancel={() => {
                setEditing(false);
                editButton.current?.focus();
              }}
              onDelete={remove}
            />
          ) : (
            <>
              <h2 className="text-22 font-medium text-ink">{task.title}</h2>
              {task.description && <Description text={task.description} people={[task.created_by, ...task.assignees].map((p) => p.full_name)} />}
            </>
          )}

          {mine && gotItPending(task.status, mine) && (
            <div className="mt-4 flex flex-wrap items-center gap-3 rounded-card bg-white/90 p-3 pl-4 shadow-solid">
              <p className="min-w-0 flex-1 text-14">
                <span className="text-ink">
                  {isCreator ? "This is assigned to you." : `${firstName(task.created_by.full_name)} assigned this to you.`}
                </span>{" "}
                <span className="text-ink-2">Tap Got it so everyone knows you’ve seen it.</span>
              </p>
              <button
                type="button"
                onClick={(e) => {
                  keepFocus(e);
                  onAcknowledge();
                }}
                className={cn(button.primary, "h-9 px-4")}
              >
                <Check className="size-4" strokeWidth={1.5} aria-hidden />
                Got it
              </button>
            </div>
          )}

          {/* Late work the person who gave it can give more time. */}
          {isCreator && daysLate > 0 && (task.status === "todo" || task.status === "in_progress") && (
            <div className="mt-4 flex flex-wrap items-center gap-3 rounded-card bg-white/90 p-3 pl-4 shadow-solid">
              <p className="min-w-0 flex-1 text-14 text-ink">
                This was due {longDay(task.due_date!)},{" "}
                <span className="text-pink-label">
                  {daysLate} {daysLate === 1 ? "day" : "days"} ago
                </span>
                .
              </p>
              <button type="button" onClick={onExtend} className={cn(button.primary, "h-9 px-4")}>
                Extend deadline
              </button>
            </div>
          )}

          {!mine && (task.status === "todo" || task.status === "in_progress") && (
            <AskForUpdate
              askedAt={task.update_asked_at}
              onAsk={(e) => {
                keepFocus(e); // the button gives way to when you asked
                onAskUpdate();
              }}
            />
          )}

          {isCreator && task.status === "in_review" && (
            <div className="mt-4 flex flex-wrap items-center gap-3 rounded-card bg-white/90 p-3 pl-4 shadow-solid">
              <p className="min-w-0 flex-1 text-14 text-ink">Waiting for your review.</p>
              <span className="flex gap-2">
                <button type="button" onClick={(e) => review(e, false)} className={cn(button.secondary, "h-9 px-4")}>
                  Reopen
                </button>
                <button type="button" onClick={(e) => review(e, true)} className={cn(button.primary, "h-9 px-4")}>
                  Approve
                </button>
              </span>
            </div>
          )}

          {/* Handed in: who acts next, and how long it has waited (since the last hand-in in Activity). */}
          {mine && !isCreator && task.status === "in_review" && (
            <div className="mt-4 rounded-card bg-white/90 p-3 pl-4 shadow-solid">
              <p className="text-14">
                <span className="text-ink">
                  {reviewWait(
                    firstName(task.created_by.full_name),
                    thread.messages.findLast((m) => m.kind === "activity" && m.body === "sent this for review")?.created_at ?? null,
                    today(),
                  )}
                </span>{" "}
                <span className="text-ink-2">They’ll approve it or send it back.</span>
              </p>
            </div>
          )}
        </div>

        <dl className="mx-5 mt-4 flex flex-col rounded-card bg-white/90 px-4 py-2.5 shadow-solid sm:mx-6">
          <Row label="Status">
            <StatusControl status={task.status} review={goesToReview(task, me, assignable)} canChange={member && (isCreator || task.status !== "done")} onChange={onStatus} />
          </Row>
          <Row label="Priority">
            {isCreator ? (
              <BadgeSelect
                label="Priority"
                text={priorityText(task.priority)}
                tone={PRIORITY[task.priority].tone}
                value={task.priority}
                // Built from PRIORITY, so Critical is an option here too: a hidden select whose value
                // matches no option can't be set back, and some browsers show it blank.
                options={(Object.keys(PRIORITY) as Priority[]).map((p) => ({ value: p, label: PRIORITY[p].label }))}
                onChange={(priority) => onPatch({ priority })}
              />
            ) : (
              <Badge tone={PRIORITY[task.priority].tone}>{priorityText(task.priority)}</Badge>
            )}
          </Row>
          <Row label="Dates">
            <Dates task={task} canEdit={isCreator} onPatch={onPatch} />
          </Row>
          <Row label="Assigned to">
            <Assignees task={task} me={me} canEdit={isCreator} assignable={assignable} onPatch={onPatch} />
          </Row>
          <Row label="Tags">
            <Tags tags={task.tags} canEdit={isCreator} onChange={(tags) => onPatch({ tags })} />
          </Row>
          {(canChange || time.total_min > 0 || time.running_since || task.assignees.some((a) => a.planned_min != null)) && (
            <Row label="Time">
              <Time
                task={task}
                time={time}
                entries={thread.time}
                loading={loading}
                me={me}
                canTrack={canChange}
                onTimer={toggleTimer}
                onSaved={onRetry}
              />
            </Row>
          )}
          {progress.total > 0 && (
            <Row label="Checklist">
              <Progress {...progress} onClick={inside ? () => show("checklist") : undefined} />
            </Row>
          )}
          {task.private && (
            <Row label="Private">
              <span className="inline-flex items-center gap-1.5 text-14 text-ink">
                <Lock className="size-4 shrink-0 text-ink-2" strokeWidth={1.5} aria-hidden />
                Only the people on it and Top Management
              </span>
            </Row>
          )}
          <Row label="Assigned by">
            <span className="inline-flex items-center gap-2 text-14 text-ink">
              <Avatar person={task.created_by} size={24} />
              <span>
                {isCreator ? "You" : task.created_by.full_name} <span className="text-ink-2">· {shortDate(task.created_at)}</span>
              </span>
            </span>
          </Row>
        </dl>
        {/* On a task someone else gave: why the dates and details are plain text, and how to ask for more time. */}
        {!isCreator && (
          <p className="mx-5 mt-2 px-4 text-13 text-ink-2 sm:mx-6">
            Only {firstName(task.created_by.full_name)} can change the dates and details.
            {mine && task.due_date && (task.status === "todo" || task.status === "in_progress") && (
              <>
                {" "}Need more time?{" "}
                <button type="button" onClick={onOpenChat} className="text-ink underline underline-offset-2">
                  Ask in the chat
                </button>
              </>
            )}
          </p>
        )}

        {reads ? (
          <>
            {!inside && (
              <p className="mx-5 mt-4 rounded-field bg-white/70 p-4 text-14 text-ink-2 sm:mx-6">
                You asked for an update, so you can read this chat and its files. Only {firstName(task.created_by.full_name)} and the people on the task can write in it.
              </p>
            )}
            <div ref={tabsAt} aria-hidden className="mt-4" />
            <div
              className={cn(
                "sticky top-0 z-10 px-5 py-3 transition-[background-color,box-shadow] duration-200 sm:px-6",
                stuck && "bg-white/70 shadow-solid backdrop-blur-glass",
              )}
            >
              <Tabs
                id={`panel-${task.id}`}
                value={panel}
                onChange={show}
                tabs={[
                  ...(inside ? [{ value: "checklist" as const, label: "Checklist" }] : []),
                  { value: "activity", label: "Activity" },
                  { value: "files", label: "Files" },
                ]}
              />
            </div>
            {/* At least a panel tall, so a short tab can't pull the scroll back: the tabs (and the
                sliding pill, which animates between screen positions) stay put when you switch. */}
            <div className="flex min-h-full flex-1 flex-col px-5 sm:px-6">
              {loading && panel !== "checklist" && (
                <p className="grid flex-1 place-items-center px-3 py-10 text-center text-15 text-ink-2">
                  {failed ? (
                    <span>
                      Couldn’t load this.{" "}
                      <button type="button" onClick={onRetry} className="text-ink underline underline-offset-2">
                        Try again
                      </button>
                    </span>
                  ) : (
                    "Loading…"
                  )}
                </p>
              )}
              {panel === "checklist" && (
                <Checklist items={items} people={people} canChange={canTick} onSave={saveItem} onTick={tickItem} onRemove={removeItem} />
              )}
              {panel === "activity" && !loading && <Activity task={task} thread={thread} me={me} />}
              {/* Voice notes stay in the chat: not in Files or Download all. */}
              {panel === "files" && !loading && <Files task={task} items={thread.attachments.filter((a) => !isVoice(a))} />}
            </div>
          </>
        ) : (
          <p className="mx-5 mb-6 mt-4 rounded-field bg-white/70 p-4 text-14 sm:mx-6">
            <span className="text-ink">Chat, files and the checklist are private to this task.</span>{" "}
            <span className="text-ink-2">Only {firstName(task.created_by.full_name)} and the assignees can see them.</span>
          </p>
        )}
      </div>

      {/* Where the message box was: the chat's unread count and newest message. Hidden on desktop
          while the chat is open beside it. Never aria-expanded: Esc ignores the panel while
          anything in it is expanded. */}
      {reads && (
        <div className={cn("shrink-0 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-1 sm:px-5 sm:pb-5", chatOpen && "lg:hidden")}>
          <button
            id="chat-bar"
            type="button"
            aria-controls="task-chat"
            onClick={onOpenChat}
            aria-label={`Chat${task.unread ? `, ${task.unread} unread` : ""}. ${preview}`}
            className="lift flex min-h-16 w-full items-center gap-3 rounded-card bg-white/90 py-3 pl-5 pr-4 text-left shadow-solid"
          >
            <span className="min-w-0 flex-1">
              <span className="block text-15 text-ink">Chat</span>
              <span className="block truncate text-14 text-ink-2">
                {latest ? (
                  <>
                    <span className="text-ink">{latest.sender}:</span> {latestLine(latest)}
                  </>
                ) : (
                  preview
                )}
              </span>
            </span>
            {task.unread > 0 && <UnreadBadge count={task.unread} />}
            <ChevronRight className="size-[18px] shrink-0 text-ink-2" strokeWidth={1.5} aria-hidden />
          </button>
        </div>
      )}
    </div>
  );
}

// For whoever gave the work or oversees it: one tap nudges the people doing it (noted in the
// chat), and "Asked today, 4:05 PM" saves chasing twice. The database takes one ask an hour, so in
// the hour after one, when it was and when you can ask again stand in the button's place (as on
// the Deadlines cards), and the button comes back once the hour has run.
function AskForUpdate({ askedAt, onAsk }: { askedAt: string | null; onAsk: (e: { currentTarget: HTMLElement }) => void }) {
  const [now, setNow] = useState(() => new Date().toISOString());
  const asked = askedLine({ update_asked_at: askedAt }, now);
  useEffect(() => {
    if (!asked) return;
    const t = setTimeout(() => setNow(new Date().toISOString()), Date.parse(askedAt!) + HOUR - Date.parse(now));
    return () => clearTimeout(t);
  }, [asked, askedAt, now]);
  const when = !askedAt
    ? ""
    : dayOf(askedAt) === today()
      ? `today, ${clock(askedAt)}`
      : shortDate(askedAt) === "Yesterday"
        ? "yesterday"
        : `on ${shortDate(askedAt)}`;
  return (
    <div className="mt-4 flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1">
      {!asked && (
        <button type="button" onClick={onAsk} className={cn(button.secondary, "h-9 gap-1.5 px-4 text-14")}>
          <MessageCircleQuestion className="size-4" strokeWidth={1.5} aria-hidden />
          Ask for an update
        </button>
      )}
      <span role="status" className="text-13 text-ink-2">
        {asked ? `${asked} · you can ask again after ${clock(new Date(Date.parse(askedAt!) + HOUR).toISOString())}` : when && `Asked ${when}`}
      </span>
    </div>
  );
}

// One labelled line of the details card. Positioned, so a row's popover opens full width under it.
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="relative flex items-start gap-3 py-1.5">
      <dt className="w-21 shrink-0 text-13 leading-7 text-ink-2">{label}</dt>
      <dd className="flex min-h-7 min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1.5">{children}</dd>
    </div>
  );
}

function Description({ text, people }: { text: string; people: string[] }) {
  const [more, setMore] = useState(false);
  const long = text.length > 160 || text.split("\n").length > 3;
  return (
    <div className="mt-2 text-15 text-ink">
      <div className={cn(long && !more && "max-h-[4.6rem] overflow-hidden")}>
        <RichText text={text} people={people} />
      </div>
      {long && (
        <button type="button" onClick={() => setMore((m) => !m)} className="mt-1 text-13 text-ink-2 underline underline-offset-2 hover:text-ink">
          {more ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  );
}

// Title and description in place, for the creator. Delete lives here too.
function EditForm({
  task,
  onSave,
  onCancel,
  onDelete,
}: {
  task: Task;
  onSave: (patch: Partial<Task>) => void | Promise<void>;
  onCancel: () => void;
  onDelete: () => void;
}) {
  const [opened] = useState(task); // as the form opened: only what's changed since is saved
  const [title, setTitle] = useState(task.title);
  const [description, setDescription] = useState(task.description);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) return setError("Give the task a title.");
    // A field left alone keeps what the task has now, even if this copy of it is old.
    const patch: Partial<Task> = {};
    if (title !== opened.title) patch.title = title.trim();
    if (description !== opened.description) patch.description = description.trim();
    if (!Object.keys(patch).length) return onCancel();
    setSaving(true);
    await onSave(patch);
    setSaving(false);
  }

  return (
    <form
      onSubmit={save}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation(); // cancel the edit, keep the panel open
        onCancel();
      }}
      noValidate
      className="flex flex-col gap-3"
    >
      <div className="flex flex-col gap-1.5">
        <label htmlFor="edit-title" className={labelText}>
          Title
        </label>
        <input
          id="edit-title"
          autoFocus
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={200}
          aria-invalid={!!error}
          aria-describedby={error ? "edit-title-error" : undefined}
          className={cn(field, "h-12 rounded-field")}
        />
        {error && (
          <div role="alert">
            <ErrorText id="edit-title-error">{error}</ErrorText>
          </div>
        )}
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="edit-description" className={labelText}>
          Description
        </label>
        <FormatBox id="edit-description" value={description} onChange={setDescription} autoGrow />
        <p className="text-12 text-ink-2">A line that starts with [ ] becomes a step in the checklist when you save.</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onDelete}
          className="press -ml-2 inline-flex h-9 items-center gap-1.5 rounded-full px-2 text-14 text-pink-label hover:bg-pink-tint"
        >
          <Trash2 className="size-4" strokeWidth={1.5} aria-hidden />
          Delete task
        </button>
        <span className="ml-auto flex gap-2">
          <button type="button" onClick={onCancel} className={cn(button.secondary, "h-9 px-4")}>
            Cancel
          </button>
          <button type="submit" disabled={saving} className={cn(button.primary, "h-9 px-4")}>
            {saving ? "Saving…" : "Save"}
          </button>
        </span>
      </div>
    </form>
  );
}

// The phone's share sheet (WhatsApp, Mail…) where there is one; otherwise copies the link.
function ShareButton({ task }: { task: Task }) {
  const [copied, setCopied] = useState(false);
  async function share() {
    const url = `${location.origin}/?task=${task.id}`;
    try {
      if (navigator.share) return await navigator.share({ title: task.title, url });
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Share sheet dismissed, or the clipboard refused: nothing to undo.
    }
  }
  return (
    <>
      <IconButton label={copied ? "Link copied" : "Share task"} size={36} onClick={share}>
        {copied ? <Check className="size-[18px]" strokeWidth={1.5} /> : <Share className="size-[18px]" strokeWidth={1.5} />}
      </IconButton>
      <span role="status" className="sr-only">
        {copied ? "Link copied" : ""}
      </span>
    </>
  );
}

// The word, with the "!" ahead of it on Critical (the deep red alone reads as High at night).
const priorityText = (p: Priority) => (
  <>
    {p === "critical" && <CircleAlert className="size-3.5" strokeWidth={1.5} aria-hidden />}
    {PRIORITY[p].label}
  </>
);

// A badge that is really a <select>: the native picker on phones, arrow keys on desktop.
function BadgeSelect<T extends string>({
  label,
  text,
  tone,
  value,
  options,
  onChange,
}: {
  label: string;
  text: ReactNode;
  tone: Tone;
  value: T;
  options: { value: T; label: string; disabled?: boolean }[];
  onChange: (value: T) => void;
}) {
  return (
    <label
      className={cn(
        "relative inline-flex h-7 items-center gap-1 rounded-full pl-3 pr-2 text-13 has-[:focus-visible]:outline-1 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ink-2",
        TONE[tone],
      )}
    >
      {text}
      <ChevronDown className="size-3.5" strokeWidth={1.5} aria-hidden />
      {/* 44px tall to tap on a touch screen. Not with a mouse, where the browser's list opens
          against the select's own edges and would sit off the badge. */}
      <select
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value as T)}
        className="absolute inset-0 cursor-pointer appearance-none opacity-0 pointer-coarse:-inset-y-2"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value} disabled={o.disabled}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

// An assignee's "Done" goes to the creator for review, unless they're on the same level (goesToReview).
function StatusControl({
  status,
  review,
  canChange,
  onChange,
}: {
  status: Status;
  review: boolean;
  canChange: boolean;
  onChange: (status: Status) => void;
}) {
  const { label, tone } = STATUS[status];
  if (!canChange) return <Badge tone={tone}>{label}</Badge>;
  return (
    <BadgeSelect
      label="Status"
      text={label}
      tone={tone}
      value={status}
      onChange={onChange}
      options={[
        { value: "todo", label: "To do" },
        { value: "in_progress", label: "In progress" },
        ...(status === "in_review" ? [{ value: "in_review" as const, label: "In review", disabled: true }] : []),
        { value: "done", label: review ? "Done (sends for review)" : "Done" },
      ]}
    />
  );
}

// "14 Oct – 21 Oct", flagged when the due date is close or past. The creator changes both dates in a popover.
function Dates({ task, canEdit, onPatch }: { task: Task; canEdit: boolean; onPatch: (patch: Partial<Task>) => void }) {
  const [open, setOpen] = useState(false);
  // An emptied due box is saved as "no due date" when the popover closes, not at once: a date typed
  // over it is then still compared with the saved one, so a later one goes through Extend. The ref
  // saves it once: Esc reaches close() twice (the popover's key handler and its document listener).
  const [cleared, setCleared] = useState(false);
  const removing = useRef(false);
  const toggle = useRef<HTMLButtonElement>(null);
  function close() {
    setOpen(false);
    setCleared(false);
    if (!removing.current) return;
    removing.current = false;
    void onPatch({ due_date: null });
  }
  const { start_date: start, due_date: due } = task;
  const late = isOverdue(task);
  const left = due && task.status !== "done" ? daysBetween(today(), due) : null;
  const soon = left === 0 ? "today" : left === 1 ? "tomorrow" : null;
  const text = start && due ? `${formatDay(start)} – ${formatDay(due)}` : due ? `Due ${soon ?? formatDay(due)}` : start ? `Starts ${formatDay(start)}` : "No dates";
  // "Due today" already says it; a range or a late date gets the reminder after it.
  const note = late && due ? dueLabel(due) : start && soon ? `due ${soon}` : null;
  const value = (
    <>
      <CalendarDays className="size-4 shrink-0 text-ink-2" strokeWidth={1.5} aria-hidden />
      <span className={start || due ? "text-ink" : "text-ink-2"}>
        {text}
        {note && <span className={late ? "text-pink-label" : "text-ink-2"}> · {note}</span>}
      </span>
    </>
  );
  if (!canEdit) return <span className="inline-flex flex-wrap items-center gap-x-2 text-14">{value}</span>;
  return (
    <>
      <button
        ref={toggle}
        type="button"
        aria-expanded={open}
        aria-label={`Dates: ${text}${note ? `, ${note}` : ""}. Change`}
        onClick={() => (open ? close() : setOpen(true))}
        className="-mx-2 inline-flex min-h-7 flex-wrap items-center gap-x-2 rounded-full px-2 text-left text-14 hover:bg-field aria-expanded:bg-field"
      >
        {value}
      </button>
      <Popover open={open} onClose={close} align="left" className="w-full max-w-80">
        <div className="flex flex-col gap-3 p-2">
          <label className="flex flex-col gap-1.5">
            <span className={labelText}>Start date</span>
            <DateField
              value={start ?? ""}
              max={due ?? "9999-12-31"}
              onChange={(v) => (v || null) !== start && void onPatch({ start_date: v || null })}
              className={cn(field, "h-11 rounded-field")}
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className={labelText}>Due date</span>
            <DateField
              value={cleared ? "" : (due ?? "")}
              min={start ?? undefined}
              onChange={(v) => {
                setCleared(!v);
                removing.current = !v;
                if (!v || v === due) return;
                // A later day opens Extend in the popover's place; focus waits on this button for it.
                if (due && v > due) {
                  toggle.current?.focus();
                  setOpen(false);
                }
                void onPatch({ due_date: v });
              }}
              className={cn(field, "h-11 rounded-field")}
            />
          </label>
        </div>
      </Popover>
    </>
  );
}

function Assignees({
  task,
  me,
  canEdit,
  assignable,
  onPatch,
}: {
  task: Task;
  me: Me;
  canEdit: boolean;
  assignable: Member[];
  onPatch: (patch: Partial<Task>) => void;
}) {
  const [open, setOpen] = useState(false);
  const chosen = new Set(task.assignees.map((a) => a.id));
  const waiting = task.assignees.filter((a) => gotItPending(task.status, a) && a.id !== me.id);

  // A task always keeps at least one assignee.
  function toggle(m: Member) {
    if (!chosen.has(m.id)) {
      onPatch({ assignees: [...task.assignees, { id: m.id, full_name: m.full_name, avatar_url: m.avatar_url, away_until: m.away_until, acknowledged_at: null, planned_min: null, spent_min: 0 }] });
    } else if (task.assignees.length > 1) {
      onPatch({ assignees: task.assignees.filter((a) => a.id !== m.id) });
    }
  }

  return (
    <>
      {task.assignees.map((a) => (
        <span key={a.id} className="inline-flex items-center gap-1.5 text-14 text-ink">
          <Avatar person={a} size={24} pending={gotItPending(task.status, a)} />
          {firstName(a.full_name)}
          {a.id === me.id && " (you)"}
          {onLeave(a) && (
            <Badge tone="neutral" className="h-5 px-2 text-12">
              On leave till {untilLabel(a.away_until!)}
            </Badge>
          )}
        </span>
      ))}
      {canEdit && (
        <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className={addButton}>
          <Plus className="size-3.5" strokeWidth={1.5} aria-hidden />
          Add person
        </button>
      )}
      {(waiting.length > 0 || task.assignees.every((a) => a.acknowledged_at)) && (
        <span className="basis-full text-12 text-ink-2">
          {waiting.length ? `Waiting on ${waiting.map((a) => firstName(a.full_name)).join(", ")} to tap Got it` : "Everyone’s in the looop"}
        </span>
      )}
      {canEdit && (
        <Popover open={open} onClose={() => setOpen(false)} align="left" className="w-full max-w-80">
          <PeoplePicker id={`people-${task.id}`} me={me} options={assignable} chosen={chosen} onToggle={toggle} />
        </Popover>
      )}
    </>
  );
}

function Tags({ tags, canEdit, onChange }: { tags: string[]; canEdit: boolean; onChange: (tags: string[]) => void }) {
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState("");
  const addTag = useRef<HTMLButtonElement>(null);

  function commit() {
    const tag = text.trim();
    if (tag && !tags.some((t) => t.toLowerCase() === tag.toLowerCase())) onChange([...tags, tag]);
    setText("");
    setAdding(false);
  }

  return (
    <>
      {tags.map((t) => (
        <span key={t} className={cn("inline-flex h-7 max-w-full items-center rounded-full bg-tray text-13 text-ink-2", canEdit ? "pl-3 pr-0.5" : "px-3")}>
          <span className="truncate" title={t}>
            {t}
          </span>
          {canEdit && (
            <IconButton
              ghost
              label={`Remove tag ${t}`}
              size={24}
              onClick={() => {
                onChange(tags.filter((x) => x !== t));
                addTag.current?.focus();
              }}
            >
              <X className="size-3" strokeWidth={2} />
            </IconButton>
          )}
        </span>
      ))}
      {!tags.length && !canEdit && <span className="text-14 text-ink-2">None</span>}
      {canEdit &&
        (adding ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              commit();
            }}
          >
            <input
              autoFocus
              value={text}
              onChange={(e) => setText(e.target.value)}
              onBlur={commit}
              onKeyDown={(e) => {
                if (e.key !== "Escape") return;
                e.stopPropagation(); // close the tag box, keep the panel open
                setText("");
                setAdding(false);
              }}
              maxLength={24}
              placeholder="New tag"
              aria-label="New tag"
              className="h-7 w-32 rounded-full border border-line bg-field px-3 text-13 text-ink placeholder:text-ink-2 max-lg:text-16"
            />
          </form>
        ) : (
          <button ref={addTag} type="button" onClick={() => setAdding(true)} className={addButton}>
            <Plus className="size-3.5" strokeWidth={1.5} aria-hidden />
            Add tag
          </button>
        ))}
    </>
  );
}

const stopwatch = (s: number) => {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const two = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
};

// Hours per person from finished entries, most first (a running timer counts once it stops).
function byPerson(entries: TimeEntry[]) {
  const by = new Map<string, { person: Person; minutes: number }>();
  for (const e of entries) {
    if (!e.minutes) continue;
    const row = by.get(e.person.id) ?? by.set(e.person.id, { person: e.person, minutes: 0 }).get(e.person.id)!;
    row.minutes += e.minutes;
  }
  return [...by.values()].sort((a, b) => b.minutes - a.minutes);
}

// The time on the task, in all and per person, for everyone who can see it. The people on an open
// task also get their own start/stop timer and "Add time": time by hand, and their own entries to
// correct or remove.
function Time({
  task,
  time,
  entries,
  loading,
  me,
  canTrack,
  onTimer,
  onSaved,
}: {
  task: Task;
  time: Task["time"];
  entries: TimeEntry[];
  loading: boolean; // the entries haven't arrived yet
  me: Me;
  canTrack: boolean;
  onTimer: () => void;
  onSaved: () => void;
}) {
  const [open, setOpen] = useState(false);
  const running = time.running_since;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [running]);
  const elapsed = running ? Math.max(0, Math.floor((now - Date.parse(running)) / 1000)) : 0;
  const people = byPerson(entries);
  const name = (p: Person) =>
    p.id === me.id
      ? "You"
      : people.some((o) => o.person.id !== p.id && firstName(o.person.full_name) === firstName(p.full_name))
        ? p.full_name
        : firstName(p.full_name);

  // Each assignee's time against what was planned for them when the task was given (your running
  // timer counts as it goes), then anyone else who logged time. Over the plan: "Over by …" in red.
  const spent = new Map(people.map((p) => [p.person.id, p.minutes]));
  const live = (id: string) => (running && id === me.id ? Math.floor(elapsed / 60) : 0);
  const rows = [
    ...task.assignees.map((a) => ({ person: a as Person, planned: a.planned_min, spent: (spent.get(a.id) ?? 0) + live(a.id), assignee: true })),
    ...people
      .filter((p) => !task.assignees.some((a) => a.id === p.person.id))
      .map((p) => ({ person: p.person, planned: null as number | null, spent: p.minutes + live(p.person.id), assignee: false })),
  ].filter((r) => r.spent > 0 || r.planned != null);
  const planned = task.assignees.reduce((sum, a) => sum + (a.planned_min ?? 0), 0);
  // The lines added up, your running timer too, so the total and the lines under it always agree.
  // The task's own total (which a stop or an added hour leaves as it was) only until they arrive.
  const total = loading ? time.total_min : rows.reduce((sum, r) => sum + r.spent, 0);

  return (
    <>
      <span className={cn("text-14", total ? "text-ink" : "text-ink-2")} suppressHydrationWarning>
        {total ? hours(total) : "None yet"}
        {planned > 0 && <span className="text-ink-2"> of {hours(planned)} planned</span>}
      </span>
      {canTrack && (
        <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className={addButton}>
          <Plus className="size-3.5" strokeWidth={1.5} aria-hidden />
          Add time
        </button>
      )}
      {/* Right after its button, so Tab goes from Add time into it, not on through the row. */}
      {canTrack && (
        <Popover open={open} onClose={() => setOpen(false)} align="left" className="w-full max-w-80">
          <TimeLog task={task} mine={entries.filter((e) => e.person.id === me.id).reverse()} onSaved={onSaved} />
        </Popover>
      )}
      {canTrack && (
        <button
          type="button"
          onClick={onTimer}
          aria-label={running ? "Stop timer" : "Start timer"}
          className={cn(
            "press relative inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-13 tabular-nums before:absolute before:-inset-1.5", // 44px to tap
            running ? "bg-ink text-white" : "bg-white text-ink ring-1 ring-line hover:bg-field",
          )}
        >
          {running ? (
            <Square className="size-3 fill-current" strokeWidth={1.5} aria-hidden />
          ) : (
            <Play className="size-3 fill-current" strokeWidth={1.5} aria-hidden />
          )}
          {/* The page can render on the server, whose clock is a moment behind. */}
          <span suppressHydrationWarning>{running ? stopwatch(elapsed) : "Start"}</span>
        </button>
      )}
      {rows.length > 0 && (
        <ul className="flex basis-full flex-col gap-1">
          {rows.map((r) => {
            const over = r.planned != null && r.spent > r.planned;
            return (
              <li key={r.person.id} className="flex flex-wrap items-center gap-x-2 text-13">
                <span className="text-ink">{name(r.person)}</span>
                <span className="text-ink-2 tabular-nums" suppressHydrationWarning>
                  {r.planned != null ? `${hours(r.spent)} of ${hours(r.planned)}` : hours(r.spent)}
                </span>
                {over && (
                  <span className="text-pink-label" suppressHydrationWarning>
                    Over by {hours(r.spent - r.planned!)}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

// Your own time on the task, newest first, and a form to add time by hand (any day from the
// task's first up to today) or correct an entry. A running timer is corrected by stopping it.
function TimeLog({ task, mine, onSaved }: { task: Task; mine: TimeEntry[]; onSaved: () => void }) {
  const [editing, setEditing] = useState<TimeEntry | null>(null);
  const [day, setDay] = useState(today);
  const [h, setH] = useState("");
  const [m, setM] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const newId = useRef<string | null>(null); // kept until saved, so a retry after a lost reply adds the time once
  // Opening it puts the cursor in Day, as Add person does in its search. Not on a touch screen,
  // where it would raise the keyboard before anyone asked for it.
  const dayField = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (matchMedia("(hover: hover)").matches) dayField.current?.focus({ preventScroll: true });
  }, []);

  function edit(e: TimeEntry) {
    setEditing(e);
    setDay(e.day);
    setH(String(Math.floor(e.minutes! / 60)));
    setM(String(e.minutes! % 60));
    setError("");
  }
  function reset() {
    setEditing(null);
    setDay(today());
    setH("");
    setM("");
    setError("");
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const minutes = Math.round((Number(h) || 0) * 60 + (Number(m) || 0));
    if (!(minutes >= 1 && minutes <= 1440)) return setError("Log between 1 minute and 24 hours at a time.");
    if (!day) return setError("Choose a day up to today.");
    setBusy(true);
    const id = editing?.id ?? (newId.current ??= crypto.randomUUID());
    const res = await logTime({ id, taskId: task.id, day, minutes }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return setError(res?.error ?? OFFLINE);
    if (!editing) newId.current = null;
    reset();
    onSaved();
  }

  async function remove(e: TimeEntry) {
    if (!confirm(`Remove ${hours(e.minutes!)} on ${formatDay(e.day)}?`)) return;
    const res = await removeTime(e.id).catch(() => null);
    if (!res?.ok) return setError(res?.error ?? OFFLINE);
    if (editing?.id === e.id) reset();
    onSaved();
  }

  const number = cn(field, "h-11 rounded-field px-3.5 tabular-nums");
  return (
    // Focusable, so a Safari click on a button here (which doesn't focus the button) moves focus to
    // this box rather than out to the panel, which would close the popover mid-save.
    <div tabIndex={-1} className="flex flex-col gap-3 p-2 outline-none">
      {mine.length > 0 && (
        <div>
          <h3 className={labelText}>Your time</h3>
          <ul className="-mx-1 mt-1 max-h-44 overflow-y-auto">
            {mine.map((e) => (
              <li key={e.id} className="flex items-center gap-1 rounded-field py-0.5 pl-1">
                <span className="min-w-0 flex-1 text-14 text-ink">
                  {formatDay(e.day)} <span className="text-ink-2">· {e.minutes ? hours(e.minutes) : "timer running"}</span>
                </span>
                {e.minutes && (
                  <>
                    <IconButton ghost label={`Change ${hours(e.minutes)} on ${formatDay(e.day)}`} size={36} onClick={() => edit(e)}>
                      <Pencil className="size-4" strokeWidth={1.5} />
                    </IconButton>
                    <IconButton ghost label={`Remove ${hours(e.minutes)} on ${formatDay(e.day)}`} size={36} onClick={() => void remove(e)}>
                      <Trash2 className="size-4" strokeWidth={1.5} />
                    </IconButton>
                  </>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      <form onSubmit={submit} noValidate className="flex flex-col gap-2.5">
        <h3 className="text-14 text-ink">{editing ? `Change ${formatDay(editing.day)}’s time` : "Add time"}</h3>
        <label className="flex flex-col gap-1.5">
          <span className={labelText}>Day</span>
          <DateField ref={dayField} value={day} min={dayOf(task.created_at)} max={today()} onChange={setDay} className={cn(field, "h-11 rounded-field")} />
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1.5">
            <span className={labelText}>Hours</span>
            <input type="number" inputMode="numeric" min={0} max={24} value={h} onChange={(e) => setH(e.target.value)} placeholder="0" className={number} />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className={labelText}>Minutes</span>
            <input type="number" inputMode="numeric" min={0} max={59} step={5} value={m} onChange={(e) => setM(e.target.value)} placeholder="0" className={number} />
          </label>
        </div>
        {error && (
          <div role="alert">
            <ErrorText id={`time-error-${task.id}`}>{error}</ErrorText>
          </div>
        )}
        <div className="flex justify-end gap-2">
          {editing && (
            <button type="button" onClick={reset} className={cn(button.secondary, "h-9 px-4")}>
              Cancel
            </button>
          )}
          <button type="submit" disabled={busy} className={cn(button.primary, "h-9 px-4")}>
            {busy ? "Saving…" : editing ? "Save" : "Add"}
          </button>
        </div>
      </form>
    </div>
  );
}

function Progress({ done, total, onClick }: { done: number; total: number; onClick?: () => void }) {
  const inner = (
    <>
      <span className="h-1.5 min-w-16 flex-1 overflow-hidden rounded-full bg-tray">
        <span className="block h-full rounded-full bg-green" style={{ width: `${(done / total) * 100}%` }} />
      </span>
      <span className="text-14 text-ink">
        {done} of {total} done
      </span>
    </>
  );
  return onClick ? (
    <button type="button" onClick={onClick} className="flex w-full items-center gap-3 rounded-full text-left" aria-label={`Checklist: ${done} of ${total} done. Open checklist`}>
      {inner}
    </button>
  ) : (
    <span className="flex w-full items-center gap-3">{inner}</span>
  );
}

// Everyone on the task adds, changes, removes and ticks items while it is open: a tap on the step
// ticks it, its pencil opens it to change it. Up to 50 items, in the order they were added.
function Checklist({
  items,
  people,
  canChange,
  onSave,
  onTick,
  onRemove,
}: {
  items: ChecklistItem[];
  people: Person[];
  canChange: boolean;
  onSave: (item: ChecklistItem) => Promise<boolean>;
  onTick: (item: ChecklistItem) => void;
  onRemove: (item: ChecklistItem) => void;
}) {
  const [text, setText] = useState("");
  // The item opened to change: as it was, or as it was typed when its save was refused.
  const [editing, setEditing] = useState<ChecklistItem | null>(null);
  const done = items.filter((i) => i.done).length;
  const pct = items.length ? Math.round((done / items.length) * 100) : 0;

  // The box empties at once and keeps focus for the next step. A refused add puts the text back,
  // unless something new was typed meanwhile.
  async function add(e: FormEvent) {
    e.preventDefault();
    const title = text.trim();
    if (!title) return;
    setText("");
    const ok = await onSave({ id: crypto.randomUUID(), title, note: "", assignee: null, due_date: null, done: false });
    if (!ok) setText((t) => t || title);
  }

  return (
    <div className="flex flex-col gap-3 pb-6 pt-1">
      {items.length ? (
        <div>
          <p className="mb-1.5 flex justify-between text-13 text-ink-2">
            <span>
              {done} of {items.length} done
            </span>
            <span>{pct}%</span>
          </p>
          <div className="h-2 overflow-hidden rounded-full bg-white/80 ring-1 ring-line">
            <div className="h-full rounded-full bg-green transition-[width] duration-300" style={{ width: `${pct}%` }} />
          </div>
        </div>
      ) : (
        <p className="py-6 text-center text-15">
          {canChange ? (
            <>
              <span className="text-ink">Add the first step.</span> <span className="text-ink-2">Break the task into steps everyone can tick off.</span>
            </>
          ) : (
            <span className="text-ink-2">No checklist on this task.</span>
          )}
        </p>
      )}
      <ul className="flex flex-col gap-2">
        {items.map((i) => {
          const late = !i.done && !!i.due_date && i.due_date < today();
          if (editing?.id === i.id) {
            return (
              <li key={i.id}>
                <ItemEditor
                  item={editing}
                  people={people}
                  // Closes at once with the change in the list, as adding does. A refused save opens
                  // it again with what was typed, unless another item was opened meanwhile.
                  onSave={async (next) => {
                    setEditing(null);
                    if (!(await onSave(next))) setEditing((e) => e ?? next);
                  }}
                  onClose={() => setEditing(null)}
                  onRemove={() => {
                    if (!confirm(`Remove “${i.title}” from the checklist?`)) return;
                    setEditing(null);
                    onRemove(i);
                  }}
                />
              </li>
            );
          }
          const body = (
            <>
              <span className={cn("block text-15", i.done ? "text-ink-2 line-through" : "text-ink")}>{i.title}</span>
              {i.note && <span className="mt-0.5 block whitespace-pre-wrap text-13 text-ink-2">{i.note}</span>}
              {(i.assignee || i.due_date) && (
                <span className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-13 text-ink-2">
                  {i.assignee && (
                    <span className="inline-flex items-center gap-1.5">
                      <Avatar person={i.assignee} size={20} />
                      {firstName(i.assignee.full_name)}
                    </span>
                  )}
                  {i.due_date && (
                    <span className={cn("inline-flex items-center gap-1", late && "text-pink-label")}>
                      <CalendarDays className="size-3.5" strokeWidth={1.5} aria-hidden />
                      {dueLabel(i.due_date)}
                    </span>
                  )}
                </span>
              )}
            </>
          );
          return (
            <li key={i.id} className={cn("flex items-start rounded-field bg-white/90 py-0.5 pl-0.5 shadow-solid", canChange ? "pr-1" : "pr-3")}>
              {/* The whole step is the tick's label, so a tap on its words ticks it too (the owner, 27 Oct
                  2026); the pencil at its end opens it to change it. */}
              <label className={cn("flex min-w-0 flex-1 items-start", canChange && "cursor-pointer")}>
                <span className="grid size-11 shrink-0 place-items-center">
                  <input type="checkbox" checked={i.done} disabled={!canChange} onChange={() => onTick(i)} aria-label={i.title} className="peer sr-only" />
                  <span
                    aria-hidden
                    className={cn(
                      "grid size-5 place-items-center rounded-full peer-focus-visible:outline-1 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ink-2",
                      i.done ? "bg-ink text-white" : "ring-[1.5px] ring-inset ring-muted",
                    )}
                  >
                    {i.done && <Check className="size-3" strokeWidth={2.5} />}
                  </span>
                </span>
                <span className="min-w-0 flex-1 py-2.5 pl-0.5">{body}</span>
              </label>
              {canChange && (
                <IconButton ghost label={`Edit ${i.title}`} size={36} onClick={() => setEditing(i)} className="mt-1">
                  <Pencil className="size-4" strokeWidth={1.5} />
                </IconButton>
              )}
            </li>
          );
        })}
      </ul>
      {canChange &&
        (items.length < MAX_ITEMS ? (
          <form onSubmit={add} className="flex items-center gap-2">
            <input
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={200}
              placeholder={items.length ? "Add a step" : "The first step"}
              aria-label="Add a checklist item"
              className={cn(field, "h-11 flex-1 rounded-full")}
            />
            <IconButton dark label="Add item" type="submit" disabled={!text.trim()}>
              <Plus className="size-[18px]" strokeWidth={1.5} />
            </IconButton>
          </form>
        ) : (
          <p className="text-13 text-ink-2">A checklist holds up to {MAX_ITEMS} items. Remove one to add another.</p>
        ))}
    </div>
  );
}

// One item opened in place: title, note, who (someone on the task) and when. Esc cancels; Save
// closes it at once (a refused save opens it again with what was typed).
function ItemEditor({
  item,
  people,
  onSave,
  onClose,
  onRemove,
}: {
  item: ChecklistItem;
  people: Person[];
  onSave: (item: ChecklistItem) => void;
  onClose: () => void;
  onRemove: () => void;
}) {
  const [title, setTitle] = useState(item.title);
  const [note, setNote] = useState(item.note);
  const [who, setWho] = useState(item.assignee?.id ?? "");
  const [due, setDue] = useState(item.due_date ?? "");
  const [error, setError] = useState("");
  // Someone who has left the task stays a choice while the item names them, so changing only the
  // title still saves.
  const choices = item.assignee && !people.some((p) => p.id === item.assignee!.id) ? [...people, item.assignee] : people;
  const id = `item-${item.id}`;

  function save(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) return setError("Give the item a title.");
    onSave({ ...item, title: title.trim(), note: note.trim(), assignee: choices.find((p) => p.id === who) ?? null, due_date: due || null });
  }

  return (
    <form
      onSubmit={save}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation(); // close the item, keep the panel open
        onClose();
      }}
      noValidate
      className="flex flex-col gap-3 rounded-field bg-white p-3 shadow-solid ring-1 ring-line"
    >
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-title`} className={labelText}>
          Step
        </label>
        <input
          id={`${id}-title`}
          autoFocus
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            setError("");
          }}
          maxLength={200}
          aria-invalid={!!error}
          aria-describedby={error ? `${id}-error` : undefined}
          className={cn(field, "h-11 rounded-field")}
        />
        {error && (
          <div role="alert">
            <ErrorText id={`${id}-error`}>{error}</ErrorText>
          </div>
        )}
      </div>
      <label className="flex flex-col gap-1.5">
        <span className={labelText}>Note</span>
        <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} className={cn(field, "min-h-11 resize-y rounded-field py-2.5 field-sizing-content")} />
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label className="flex min-w-0 flex-col gap-1.5">
          <span className={labelText}>Person</span>
          <span className="relative flex">
            <select value={who} onChange={(e) => setWho(e.target.value)} className={cn(field, "h-11 appearance-none truncate rounded-field pl-3.5 pr-9")}>
              <option value="">No one</option>
              {choices.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.full_name}
                </option>
              ))}
            </select>
            <ChevronDown className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-ink-2" strokeWidth={1.5} aria-hidden />
          </span>
        </label>
        <label className="flex min-w-0 flex-col gap-1.5">
          <span className={labelText}>Due</span>
          <DateField value={due} onChange={setDue} wrapperClassName="min-w-0" className={cn(field, "h-11 min-w-0 rounded-field px-3.5")} />
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onRemove}
          className="press -ml-2 inline-flex h-9 items-center gap-1.5 rounded-full px-2 text-14 text-pink-label hover:bg-pink-tint"
        >
          <Trash2 className="size-4" strokeWidth={1.5} aria-hidden />
          Remove
        </button>
        <span className="ml-auto flex gap-2">
          <button type="button" onClick={onClose} className={cn(button.secondary, "h-9 px-4")}>
            Cancel
          </button>
          <button type="submit" className={cn(button.primary, "h-9 px-4")}>
            Save
          </button>
        </span>
      </div>
    </form>
  );
}

// Everything that happened on the task, newest first, grouped by day.
function Activity({ task, thread, me }: { task: Task; thread: Thread; me: Me }) {
  const events = [
    { id: "created", who: thread.made_by ?? task.created_by, text: "created this task", at: task.created_at }, // made_by: before a handover
    // Not messages still sending (or not sent), and not deleted ones.
    ...thread.messages.flatMap((m) =>
      m.status || m.deleted_at
        ? []
        : m.kind === "activity"
          ? [{ id: m.id, who: m.sender, text: m.body, at: m.created_at }]
          : m.attachments.length
            ? [
                {
                  id: m.id,
                  who: m.sender,
                  text: m.attachments.some(isVoice)
                    ? "sent a voice note"
                    : m.attachments.length > 1
                      ? `shared ${m.attachments.length} files`
                      : `shared ${m.attachments[0].file_name}`,
                  at: m.created_at,
                },
              ]
            : [],
    ),
  ].sort((a, b) => b.at.localeCompare(a.at));

  const days: { day: string; events: typeof events }[] = [];
  for (const e of events) {
    if (days.at(-1)?.day !== dayOf(e.at)) days.push({ day: dayOf(e.at), events: [] });
    days.at(-1)!.events.push(e);
  }

  return (
    <div className="flex flex-col gap-5 pb-6 pt-1">
      {days.map((d) => (
        <section key={d.day}>
          <h3 className="mb-2.5 text-13 text-ink-2">{shortDate(d.events[0].at)}</h3>
          {/* The thin line joins the avatars into a timeline. */}
          <ol className="relative flex flex-col gap-3.5 before:absolute before:bottom-3 before:left-3 before:top-3 before:w-px before:bg-line-strong">
            {d.events.map((e) => (
              <li key={e.id} className="relative flex items-start gap-3">
                <Avatar person={e.who} size={24} />
                <p className="min-w-0 flex-1 text-14 leading-6">
                  <span className="text-ink">{e.who.id === me.id ? "You" : shortName(e.who, me.owner?.id)}</span>{" "}
                  {e.who.id !== me.id && e.who.id === me.owner?.id && <><OwnerBadge />{" "}</>}
                  <span className="break-words text-ink-2">{e.text}</span>
                </p>
                <span className="shrink-0 text-12 leading-6 text-ink-2">{clock(e.at)}</span>
              </li>
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}

const MEDIA_TONES = ["bg-blue-tint text-blue-label", "bg-yellow-tint text-yellow-label", "bg-green-tint text-green-label"];

// ponytail: the zip is built in memory, which a phone may not have for more than this; above it
// each file downloads on its own. Stream the zip to disk if big task folders turn up.
const ZIP_LIMIT = 200 * 1024 * 1024;

// Photos and videos as tiles, then documents, with one button to download the lot as a zip.
function Files({ task, items }: { task: Task; items: Attachment[] }) {
  const [preparing, setPreparing] = useState<string | null>(null); // "Preparing… 3 of 12"
  const [failed, setFailed] = useState(false);

  // Fresh links first (the ones on screen may be close to their hour), then one file at a time,
  // so only one is on its way at once. Voice notes stay in the chat.
  async function downloadAll() {
    setFailed(false);
    setPreparing("Preparing…");
    try {
      const res = await loadThread(task.id);
      if (!res.ok) throw new Error(res.error);
      const files = res.thread.attachments.filter((a) => !isVoice(a));
      const save = (href: string, name: string) => Object.assign(document.createElement("a"), { href, download: name }).click();
      if (files.reduce((n, a) => n + a.size, 0) > ZIP_LIMIT) {
        for (const a of files) if (a.download) save(a.download, a.file_name); // the links download, since `download` is ignored across origins
        return;
      }
      const data: Blob[] = [];
      for (const a of files) {
        if (!a.download) throw new Error("No link");
        setPreparing(`Preparing… ${data.length + 1} of ${files.length}`);
        data.push(await fetchFile(a.download));
      }
      const names = zipNames(files.map((a) => a.file_name));
      const blob = await zip(files.map((a, i) => ({ name: names[i], data: data[i], modified: new Date(a.created_at) })));
      const url = URL.createObjectURL(blob);
      save(url, `${zipNames([task.title])[0].slice(0, 80).trim()}.zip`);
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      setFailed(true);
    } finally {
      setPreparing(null);
    }
  }

  if (!items.length) {
    return (
      <p className="grid flex-1 place-items-center px-3 py-10 text-center text-15">
        <span>
          <span className="text-ink">No files yet.</span>{" "}
          <span className="text-ink-2">Photos, videos and documents shared in chat show up here.</span>
        </span>
      </p>
    );
  }
  const media = items.filter(isMedia);
  const docs = items.filter((a) => !isMedia(a));

  return (
    <div className="flex flex-col gap-4 pb-6 pt-1">
      <div className="flex items-center justify-between gap-3">
        <p role="status" className="text-13 text-ink-2">
          {preparing ?? `${items.length} ${items.length === 1 ? "file" : "files"}`}
        </p>
        <button
          type="button"
          onClick={() => void downloadAll()}
          disabled={!!preparing}
          className={cn(button.secondary, "h-9 gap-1.5 px-3.5 text-14 disabled:opacity-60")}
        >
          <Download className="size-4" strokeWidth={1.5} aria-hidden />
          Download all
        </button>
      </div>
      {failed && (
        <div role="alert">
          <ErrorText id="files-error">Couldn’t download the files. Try again.</ErrorText>
        </div>
      )}
      {media.length > 0 && (
        <ul className="grid grid-cols-3 gap-3">
          {media.map((a, i) => {
            const video = a.mime_type.startsWith("video/");
            return (
              <li key={a.id}>
                <a
                  href={a.url ?? "#"}
                  target="_blank"
                  onClick={(e) => showPhoto(e, media, a)}
                  rel="noreferrer"
                  title={`${a.file_name}, ${firstName(a.uploaded_by.full_name)}, ${shortDate(a.created_at)}`}
                  aria-label={`Open ${a.file_name}`}
                  className={cn("lift relative grid aspect-square place-items-center overflow-hidden rounded-field shadow-solid", MEDIA_TONES[i % 3])}
                >
                  {a.url && !video ? (
                    <Image src={a.url} alt="" fill unoptimized sizes="160px" className="object-cover" />
                  ) : video ? (
                    <span className="grid size-11 place-items-center rounded-full bg-white">
                      <Play className="size-4 translate-x-px fill-current" strokeWidth={1.5} aria-hidden />
                    </span>
                  ) : (
                    <ImageIcon className="size-7" strokeWidth={1.5} aria-hidden />
                  )}
                </a>
              </li>
            );
          })}
        </ul>
      )}
      {docs.length > 0 && (
        <ul className="flex flex-col gap-2">
          {docs.map((a) => (
            <li key={a.id} className="flex items-center gap-3 rounded-field bg-white/90 p-2.5 pr-3 shadow-solid">
              <FileTypeTile name={a.file_name} mime={a.mime_type} size={36} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-14 text-ink">{a.file_name}</p>
                {/* The time and size tell apart a file sent again under the same name. */}
                <p className="text-12 text-ink-2">
                  {firstName(a.uploaded_by.full_name)} · {shortDate(a.created_at)} · {clock(a.created_at)} · {fileSize(a.size)}
                </p>
              </div>
              <a
                href={a.download ?? "#"}
                download={a.file_name}
                aria-label={`Download ${a.file_name}`}
                title="Download"
                className="press grid size-8 shrink-0 place-items-center rounded-full bg-white text-ink ring-1 ring-line"
              >
                <Download className="size-4" strokeWidth={1.5} aria-hidden />
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
