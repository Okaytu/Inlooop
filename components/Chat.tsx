"use client";

import Image from "next/image";
import { AnimatePresence, motion } from "motion/react";
import {
  ArrowLeft,
  ArrowUpRight,
  Ban,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  CornerUpLeft,
  Download,
  Ellipsis,
  ImageIcon,
  Info,
  Mic,
  Pause,
  Pencil,
  Play,
  Plus,
  Reply,
  Square,
  Trash2,
  UserPlus,
  X,
  ExternalLink,
} from "lucide-react";
import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { draftKey, keepDraft, keptDraft, newLine, receivedBy, seenBy, tick, type Tick } from "@/lib/chat";
import { CHAT_STYLE, COMPOSER_RADIUS } from "@/lib/chatLook";
import { EDIT_MINUTES, MAX_UPLOAD_MB, MAX_VOICE_SECONDS } from "@/lib/config";
import { mentionsIn } from "@/lib/mentions";
import { knownColor, photoColor } from "@/lib/nameColor";
import { shrinkPhoto } from "@/lib/photo";
import { latestLine } from "@/lib/tasks";
import type { Attachment, Me, Member, Message, Person, Read, Task, Thread } from "@/lib/types";
import { clock, cn, dayOf, fileKind, fileSize, firstName, isVoice, shortDate, shortName } from "@/lib/utils";
import { canRecord, recordVoice } from "@/lib/voice";
import { Avatar, FileTypeTile, IconButton, menuItem, Popover, ProgressEdge, useEdge } from "./ui";

// add: the creator's @ picks who aren't on the task yet; sending adds them. durationMs: a voice note's length.
export type Draft = { body: string; files: File[]; replyTo: Message | null; mentions: string[]; add: string[]; durationMs?: number };

// Someone else's message (or activity line) since you last read the chat. Unsent and deleted ones don't count.
const isUnread = (m: Message, readAt: string | null, meId: string) =>
  m.sender.id !== meId && !m.status && !m.deleted_at && (!readAt || m.created_at > readAt);
export const unreadIn = (t: Thread, meId: string) => t.messages.filter((m) => isUnread(m, t.my_read_at, meId)).length;

// One person's messages in a row, each within 5 minutes of the last: one name, one photo, one time.
const sameRun = (a?: Message, b?: Message) =>
  !!a &&
  !!b &&
  a.kind === "text" &&
  b.kind === "text" &&
  a.sender.id === b.sender.id &&
  dayOf(a.created_at) === dayOf(b.created_at) &&
  Date.parse(b.created_at) - Date.parse(a.created_at) < 5 * 60_000;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const AND = new Intl.ListFormat("en-GB", { type: "conjunction" });
const atEnd = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight < 80;
const mmss = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
const noResubscribe = () => () => {}; // for "has the page woken (hydrated)?": false on the server's copy

// One voice note plays at a time.
let playing: HTMLAudioElement | null = null;

// The chat's colours are CSS variables (--c-…) on its root (lib/chatLook.ts). owner: the owner's id,
// whose name the chat gives in full with "Owner" (the owner, 27 Oct 2026).
const Look = createContext<{ owner?: string }>({});
// A file or voice note's card, in someone else's bubble or a row.
const CARD = "max-w-full rounded-[var(--c-fileRadius)] [background:var(--c-fileBg)] [border:var(--c-fileBorder)]";

// The task's chat, in its own panel: the messages scroll, the Composer stays pinned below. It stays
// mounted (hidden) while its task is open, so a half-written message survives a look at the details.
// The chat on screen counts as read: when it opens, and for each new message from someone else
// while it's open and the window is in view.
export function ChatPanel({
  task,
  thread,
  loading,
  failed,
  onRetryLoad,
  open,
  me,
  assignable,
  onClose,
  onSend,
  onRetry,
  onDiscard,
  onSaveEdit,
  onDelete,
  onRead,
  canWrite = true,
  toMention = false,
  onMentionShown,
  onRefresh,
}: {
  task: Task;
  thread: Thread;
  loading: boolean; // the chat hasn't arrived yet
  failed: boolean; // and the last try to load it didn't work
  onRetryLoad: () => void;
  open: boolean; // the chat is showing
  me: Me;
  assignable: Member[];
  onClose: () => void;
  onSend: (draft: Draft) => Promise<boolean>;
  onRetry: (m: Message) => void;
  onDiscard: (m: Message) => void;
  onSaveEdit: (m: Message, body: string, mentions: string[]) => Promise<boolean>;
  onDelete: (m: Message) => void;
  onRead: () => void; // "Seen" for the others; the task's unread count and bell items clear
  canWrite?: boolean; // false for someone who asked for an update: they read, they don't write
  toMention?: boolean; // opened from a mention: start at the message that names you
  onMentionShown?: () => void;
  onRefresh?: () => void; // load the chat again, quietly
}) {
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [editing, setEditing] = useState<Message | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const live = useRef<HTMLParagraphElement>(null); // read aloud: new messages from others
  const pinned = useRef(true); // scrolled to the newest message
  const members: Person[] = [task.created_by, ...task.assignees.filter((a) => a.id !== task.created_by.id)];
  const others = members.filter((p) => p.id !== me.id).map((p) => firstName(p.full_name));
  const group = others.length > 1; // names in colour, with photos
  // The creator may also @ people who aren't on the task yet (sending adds them, like Add person).
  const addable =
    task.created_by.id === me.id
      ? assignable.filter((m) => m.id !== me.id && m.status !== "deactivated" && !members.some((p) => p.id === m.id))
      : [];
  // What an @ that finds nobody says, so a name that doesn't come up isn't taken for a broken list (H038).
  const nobody =
    task.created_by.id !== me.id
      ? `Only ${firstName(task.created_by.full_name)} can add people to this task.`
      : others.length
        ? ""
        : "Only you are on this task.";

  // "N new messages" (or updates, lib/chat.ts) goes above the first unread one. It's decided as the
  // chat opens, before that counts as read, and stays put while the chat is open.
  const ready = open && !loading;
  const [opened, setOpened] = useState(false);
  const [newFrom, setNewFrom] = useState<{ id: string; text: string } | null>(null);
  if (ready !== opened) {
    setOpened(ready);
    const unread = ready ? thread.messages.filter((m) => isUnread(m, thread.my_read_at, me.id)) : [];
    setNewFrom(unread.length ? { id: unread[0].id, text: newLine(unread) } : null);
  }

  // Opening starts at the first unread message, or at the end. Not scrollIntoView: while the
  // chat slides in, that would scroll the panel sideways too. Opened from a mention, it starts at the
  // message that names you (your first unread one, else the latest) and lights it up (H090).
  const named = useMemo(() => {
    if (!toMention) return null;
    const mine = thread.messages.filter((m) => m.kind === "text" && !m.deleted_at && m.sender.id !== me.id && m.body.includes(`@${me.full_name}`));
    return (mine.find((m) => isUnread(m, thread.my_read_at, me.id)) ?? mine.at(-1))?.id ?? null;
  }, [toMention, thread.messages, thread.my_read_at, me.id, me.full_name]);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!ready || !el) return;
    const target = named && el.querySelector<HTMLElement>(`[data-message="${CSS.escape(named)}"]`);
    const mark = target || el.querySelector("[data-new-from]");
    el.scrollTop = mark ? el.scrollTop + mark.getBoundingClientRect().top - el.getBoundingClientRect().top - 12 : el.scrollHeight;
    pinned.current = atEnd(el);
    if (target) light(target);
    if (toMention && ready) onMentionShown?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- on opening only, as before
  }, [ready]);

  // At the end, the chat stays at the end when its room changes: a tablet turned, the keyboard, a
  // taller message box or a reply strip (H035). New messages follow below, smoothly.
  useEffect(() => {
    const el = scroller.current!;
    const follow = new ResizeObserver(() => {
      if (pinned.current) el.scrollTop = el.scrollHeight;
    });
    follow.observe(el);
    return () => follow.disconnect();
  }, []);

  // New messages while it's open: follow them when you're at the end or they're yours, and read
  // other people's aloud. (Unsent ones sit at the end, so "new" means not on screen before.)
  const shownIds = useRef<Set<string> | null>(null); // null while the chat is closed
  useLayoutEffect(() => {
    if (!ready) {
      shownIds.current = null;
      return;
    }
    const before = shownIds.current;
    shownIds.current = new Set(thread.messages.map((m) => m.id));
    const fresh = before ? thread.messages.filter((m) => !before.has(m.id)) : []; // none on opening
    if (!fresh.length) return;
    const theirs = fresh.filter((m) => m.sender.id !== me.id);
    const el = scroller.current;
    if (el && (pinned.current || theirs.length < fresh.length)) {
      el.scrollTo({ top: el.scrollHeight, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    }
    const m = theirs.at(-1);
    if (m && live.current) {
      const who = firstName(m.sender.full_name);
      live.current.textContent = m.kind === "activity" ? `${who} ${m.body}` : `${who}: ${latestLine({ body: m.body, voice: m.attachments.some(isVoice) })}`;
    }
  }, [ready, thread.messages, me.id]);

  // Read on opening, then once for each newer message from someone else while the chat is open and
  // the page visible (on coming back too, if something arrived meanwhile). Never twice for the same
  // message: each read moves "Seen" and reloads every other member's open chat.
  const lastOther = thread.messages.findLast((m) => m.sender.id !== me.id && !m.status)?.id ?? "";
  const marked = useRef<string | null>(null);
  const read = useEffectEvent(() => {
    if (document.visibilityState !== "visible" || marked.current === lastOther) return;
    marked.current = lastOther;
    onRead();
  });
  useEffect(() => {
    if (!ready) {
      marked.current = null; // the next opening reads again
      return;
    }
    read();
    const onVisible = () => read();
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [ready, lastOther]);

  // Your newest message's ticks keep up while you look: received isn't pushed to you, and a chat left
  // in the background can miss that it was seen (the owner, 27 Oct). So until it's blue, the chat
  // checks again every 10 s while it's on screen, and as you come back to it.
  // ponytail: polling while waiting; push the others' reads and reaches if the load ever matters.
  const myNewest = thread.messages.findLast((m) => m.kind === "text" && m.sender.id === me.id && !m.status && !m.deleted_at);
  const waiting = ready && !!myNewest && tick(myNewest.created_at, thread.reads) !== "seen";
  const recheck = useEffectEvent(() => document.visibilityState === "visible" && onRefresh?.());
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(recheck, 10_000);
    document.addEventListener("visibilitychange", recheck);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, [waiting]);

  // A voice note stops when the chat closes.
  useEffect(() => {
    if (!open) playing?.pause();
  }, [open]);

  // Desktop: it fills the chat sheet; phones and tablets: the whole screen, the sheet's own surface showing.
  const owner = me.owner?.id;
  const look = useMemo(() => ({ owner }), [owner]);
  return (
    <Look value={look}>
      {/* text-ink: text without a colour of its own follows the chat, not the page around it. */}
      {/* data-chat-root: where Message info opens, over all of it and in its colours. */}
      <div
        data-chat-root
        className="relative flex h-full min-h-0 flex-col text-ink [background:var(--c-bg)]"
        style={CHAT_STYLE}
      >
        {/* Phones and tablets, where the chat has the screen: back, the task's name and who's in
            it. Desktop, beside the task: Chat and who's in it. */}
        <div className={cn("flex shrink-0 items-center gap-3 px-5 pb-3 pt-5 sm:px-6 sm:pt-6 [background:var(--c-headBg)] [border-bottom:var(--c-headLine)]")}>
          <button
            type="button"
            onClick={onClose}
            aria-label="Back to task"
            title="Back to task"
            className={cn(HIT36, "press -ml-1 grid size-10 shrink-0 place-items-center rounded-full lg:hidden [background:var(--c-backBg)] [color:var(--c-backFg)]")}
          >
            <ArrowLeft className="size-[18px]" strokeWidth={1.5} aria-hidden />
          </button>
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-18 font-medium [color:var(--c-headFg)]">
              <span className="lg:hidden">{task.title}</span>
              <span className="max-lg:hidden">Chat</span>
            </h2>
            <p className="truncate text-13 [color:var(--c-headSub)]">{others.length ? AND.format(others) : "Just you"}</p>
          </div>
          <IconButton label="Close chat" size={36} onClick={onClose} className="max-lg:hidden">
            <X className="size-[18px]" strokeWidth={1.5} />
          </IconButton>
        </div>

        {/* The edges fade. */}
        <div
          ref={scroller}
          data-scroller
          onScroll={(e) => {
            pinned.current = atEnd(e.currentTarget);
          }}
          className={cn(
            "relative min-h-0 flex-1 overflow-y-auto overscroll-contain",
            "[mask-image:linear-gradient(to_bottom,transparent,black_12px,black_calc(100%_-_12px),transparent)]",
          )}
        >
          {/* A readable column on tablets, where the chat has the whole screen. */}
          <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col px-4 sm:px-5">
            {loading ? (
              <p className="grid flex-1 place-items-center px-3 py-10 text-center text-15 text-ink-2">
                <span>
                  {failed ? (
                    <>
                      Couldn’t load the chat.{" "}
                      <button type="button" onClick={onRetryLoad} className="text-ink underline underline-offset-2">
                        Try again
                      </button>
                    </>
                  ) : (
                    "Loading the chat…"
                  )}
                </span>
              </p>
            ) : (
              <ChatMessages
                me={me}
                members={members}
                messages={thread.messages}
                reads={thread.reads}
                newFrom={newFrom}
                group={group}
                onReply={(m) => {
                  setEditing(null);
                  setReplyTo(m);
                }}
                onEdit={(m) => {
                  setReplyTo(null);
                  setEditing(m);
                }}
                onDelete={(m) => {
                  if (editing?.id === m.id) setEditing(null);
                  onDelete(m);
                }}
                onRetry={onRetry}
                onDiscard={onDiscard}
                onBroken={onRetryLoad}
              />
            )}
          </div>
        </div>

        {canWrite ? (
        <div className="mx-auto w-full max-w-2xl">
          <Composer
            members={members.filter((p) => p.id !== me.id)}
            addable={editing ? [] : addable}
            nobody={nobody}
            draft={draftKey(me.id, task.id)}
            replyTo={replyTo}
            onCancelReply={() => setReplyTo(null)}
            editing={editing}
            onCancelEdit={() => setEditing(null)}
            onSaveEdit={onSaveEdit}
            active={open}
            onSend={async (d) => {
              const ok = await onSend(d);
              if (!ok && live.current) live.current.textContent = "Message not sent.";
              return ok;
            }}
          />
        </div>
        ) : (
          <p className="mx-auto w-full max-w-2xl px-4 pb-4 text-center text-13 text-ink-2">You can read this chat, but only the people on the task can write in it.</p>
        )}
        <p ref={live} aria-live="polite" className="sr-only" />
      </div>
    </Look>
  );
}

// The button goes away once tapped: keep keyboard focus in the chat.
const stay = (e: { currentTarget: HTMLElement }) => (e.currentTarget.closest("section") as HTMLElement | null)?.focus();
// Room for a finger around the small text buttons under a message: about 44px tall.
const SLOP = "relative before:absolute before:-inset-x-1 before:-inset-y-[15px]";
// 44px to tap for the 32px buttons (Attach, Message actions) and the 36px ones (Send, Play).
const HIT = "relative before:absolute before:-inset-1.5";
const HIT36 = "relative before:absolute before:-inset-1";

// The conversation, with a "N new messages" line above newFrom.
export function ChatMessages({
  me,
  members,
  messages,
  reads,
  newFrom,
  group,
  onReply,
  onEdit,
  onDelete,
  onRetry,
  onDiscard,
  onBroken,
}: {
  me: Person;
  members: Person[];
  messages: Message[];
  reads: Read[]; // everyone else on the task: your messages' ticks
  newFrom: { id: string; text: string } | null;
  group: boolean; // more than one other person: names in their colours, photos beside
  onReply: (m: Message) => void;
  onEdit: (m: Message) => void;
  onDelete: (m: Message) => void;
  onRetry: (m: Message) => void;
  onDiscard: (m: Message) => void;
  onBroken: () => void; // a voice note that won't play: its link may have run out
}) {
  const { owner } = useContext(Look);
  // Your last message the others have (not one still sending, or deleted) always shows its ticks.
  const myLast = messages.findLast((m) => m.kind === "text" && m.sender.id === me.id && !m.status && !m.deleted_at);
  const files = useMemo(() => messages.flatMap((m) => m.attachments), [messages]); // a photo's viewer steps through the chat's
  const [infoId, setInfoId] = useState<string | null>(null); // Message info, open for this message
  const info = messages.find((m) => m.id === infoId);
  // Ticks on your own messages once they've gone: none while sending or not sent, or once deleted.
  const tickOf = (m: Message) => (m.sender.id === me.id && m.kind === "text" && !m.status && !m.deleted_at ? tick(m.created_at, reads) : null);
  const statusOf = (m: Message, withClock: boolean) => (
    <Status m={m} withClock={withClock} tick={tickOf(m)} onRetry={onRetry} onDiscard={onDiscard} />
  );
  const handlersOf = (m: Message) => ({
    onReply: () => onReply(m),
    onEdit: () => onEdit(m),
    onDelete: () => onDelete(m),
    onInfo: () => setInfoId(m.id),
    onBroken,
    onPhoto: (e: MouseEvent, a: Attachment) => showPhoto(e, files, a),
  });

  if (!messages.length) {
    return (
      <p className="grid flex-1 place-items-center px-3 py-10 text-center text-15">
        <span>
          <span className="text-ink">No messages yet.</span>{" "}
          <span className="text-ink-2">Ask a question or share a file to get started.</span>
        </span>
      </p>
    );
  }
  return (
    <div className="pb-4">
      <AnimatePresence initial={false}>
        {messages.map((m, i) => {
          const prev = messages[i - 1];
          const mine = m.sender.id === me.id;
          const run = sameRun(prev, m);
          const status = (withClock: boolean) => statusOf(m, withClock);
          const handlers = handlersOf(m);
          return (
            <motion.div key={m.id} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}>
              {(!prev || dayOf(prev.created_at) !== dayOf(m.created_at)) && (
                <p className="pb-1 pt-3 text-center">
                  <span className={cn("rounded-full px-3 py-1 text-12 [background:var(--c-dayBg)] [color:var(--c-dayFg)]")}>
                    {shortDate(m.created_at)}
                  </span>
                </p>
              )}
              {m.id === newFrom?.id && (
                <p data-new-from className="flex items-center gap-2.5 pb-1 pt-3">
                  <span aria-hidden className="h-px flex-1 [background:var(--c-newLine)]" />
                  <span className={cn("rounded-full px-3 py-1 text-12 [background:var(--c-newBg)] [color:var(--c-newFg)]")}>
                    {newFrom.text}
                  </span>
                  <span aria-hidden className="h-px flex-1 [background:var(--c-newLine)]" />
                </p>
              )}
              {m.kind === "activity" ? (
                <p className="px-4 py-2 text-center text-13 [color:var(--c-act)]">
                  <span>
                    {mine ? "You" : shortName(m.sender, owner)}
                    {!mine && m.sender.id === owner && " · Owner"} {m.body}
                  </span>
                </p>
              ) : (
                // In a group, other people's messages sit beside their photo, shown once per run.
                <div className={cn(run ? "[margin-top:var(--c-gapRun)]" : "mt-3", group && !mine && "relative pl-9")}>
                  {group && !mine && !run && (
                    <span aria-hidden className="absolute left-0 top-0 flex">
                      <Avatar person={m.sender} size={28} />
                    </span>
                  )}
                  {/* The time (and on yours its ticks) sits inside the bubble: on the last of a run, and
                      always on sending, edited and your last one. Not sent goes under it, with its buttons. */}
                  <Bubble
                    m={m}
                    mine={mine}
                    showName={!mine && !run}
                    group={group}
                    people={members}
                    actions={!m.status}
                    stamp={
                      m.status !== "failed" &&
                      (m.status || m === myLast || (m.edited_at && !m.deleted_at) || !sameRun(m, messages[i + 1])) &&
                      status(true)
                    }
                    {...handlers}
                  />
                  {m.status === "failed" && (
                    <p className={cn("mt-1 px-1 text-11 [color:var(--c-meta)]", mine && "text-right")}>
                      {status(true)}
                    </p>
                  )}
                </div>
              )}
            </motion.div>
          );
        })}
      </AnimatePresence>
      {info && (
        <MessageInfo
          m={info}
          reads={reads}
          people={members}
          bubble={<Bubble m={info} mine showName={false} group={group} people={members} actions={false} stamp={statusOf(info, true)} {...handlersOf(info)} />}
          onClose={() => setInfoId(null)}
        />
      )}
    </div>
  );
}

// Under a message: Sending…, Not sent (retry or delete), or its time (rows show it beside the name),
// Edited, and on your own ones their ticks (tick is null on the others).
function Status({
  m,
  withClock,
  tick,
  onRetry,
  onDiscard,
}: {
  m: Message;
  withClock: boolean;
  tick: Tick | null;
  onRetry: (m: Message) => void;
  onDiscard: (m: Message) => void;
}) {
  if (m.status === "sending") return "Sending…";
  if (m.status === "failed") {
    return (
      <>
        <button
          type="button"
          onClick={(e) => {
            stay(e);
            onRetry(m);
          }}
          title={m.error || undefined}
          aria-label={`Not sent: ${m.error || "no connection"}. Tap to retry`}
          className={cn(SLOP, "text-pink-label hover:underline")}
        >
          Not sent · Tap to retry
        </button>
        <span aria-hidden className="mx-3">·</span>
        <button
          type="button"
          onClick={(e) => {
            stay(e);
            onDiscard(m);
          }}
          className={cn(SLOP, "hover:text-ink hover:underline")}
        >
          Delete
        </button>
      </>
    );
  }
  const text = [withClock && clock(m.created_at), m.edited_at && !m.deleted_at && "Edited"].filter(Boolean).join(" · ");
  return tick ? (
    <>
      {text}
      <Ticks state={tick} className={cn("ml-1 align-[-1px]", tick === "seen" ? "[color:var(--c-seen)]" : "[opacity:var(--c-tickDim)]")} />
    </>
  ) : (
    text
  );
}

// WhatsApp's ticks (lib/chat.ts tick), in the colour they're given: one check, or two. Always 18px wide,
// so a second check appearing moves nothing. hidden: a heading says it in words already.
function Ticks({ state, className, hidden = false }: { state: Tick; className?: string; hidden?: boolean }) {
  return (
    <svg
      viewBox="0 0 18 12"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={hidden ? undefined : "img"}
      aria-hidden={hidden || undefined}
      aria-label={hidden ? undefined : state === "seen" ? "Seen by everyone" : state === "received" ? "Received by everyone" : "Sent"}
      className={cn("inline-block h-3 w-[18px] shrink-0", className)}
    >
      {state === "sent" ? (
        <path d="M1.5 6.5l3.2 3.2L11.5 2.5" />
      ) : (
        <>
          <path d="M1 6.5l3.2 3.2L11 2.5" />
          <path d="M7.4 9.7L14.6 2.5" />
        </>
      )}
    </svg>
  );
}

// Message info (the owner, 27 Oct): your message, then who has seen it, who has it but hasn't seen it
// yet and who it hasn't reached, each in a plain line with when. From the message's menu, it opens inside
// the chat panel itself (the owner's pick), over the messages and the box, with Back; the chat behind
// can't be reached until it closes. The times are each person's latest read and latest reach of the app.
function MessageInfo({ m, reads, people, bubble, onClose }: { m: Message; reads: Read[]; people: Person[]; bubble: ReactNode; onClose: () => void }) {
  const layer = useRef<HTMLDivElement>(null);
  const [host] = useState(() => (typeof document === "undefined" ? null : document.querySelector<HTMLElement>("#task-chat [data-chat-root]")));
  useEffect(() => {
    if (!host) return;
    const opener = document.activeElement as HTMLElement | null; // the message's … button
    const behind = [...host.children].filter((el) => el !== layer.current);
    for (const el of behind) el.setAttribute("inert", "");
    layer.current?.focus();
    return () => {
      for (const el of behind) el.removeAttribute("inert");
      opener?.focus();
    };
  }, [host]);
  if (!host) return null;
  const named = reads
    .flatMap((r) => {
      const p = people.find((x) => x.id === r.id);
      return p ? [{ ...r, name: p.full_name }] : [];
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  const part = (title: string, state: Tick, list: typeof named, at: (r: Read) => string | null) =>
    list.length > 0 && (
      <section className="mt-5">
        <h3 className="flex items-center gap-2 text-13 font-medium text-ink">
          <Ticks state={state} hidden className={state === "seen" ? "text-blue" : "text-ink-2"} />
          {title}
        </h3>
        <ul className="mt-1">
          {list.map((r) => {
            const when = at(r);
            return (
              <li key={r.id} className="flex items-baseline justify-between gap-3 py-1.5">
                <span className="min-w-0 truncate text-15 text-ink">{r.name}</span>
                {when && <span className="shrink-0 text-14 text-ink-2">{`${shortDate(when)}, ${clock(when)}`}</span>}
              </li>
            );
          })}
        </ul>
      </section>
    );
  return createPortal(
    <div
      ref={layer}
      role="dialog"
      aria-modal="true"
      aria-labelledby="message-info-title"
      tabIndex={-1}
      // Esc goes back to the chat, not out of it (the panel's own Esc).
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        onClose();
      }}
      className="absolute inset-0 z-30 flex flex-col bg-white text-ink outline-none"
    >
      <div className="flex shrink-0 items-center gap-3 border-b border-line px-5 pb-3 pt-[max(16px,env(safe-area-inset-top))] sm:pt-5">
        <IconButton label="Back to the chat" dark onClick={onClose}>
          <ArrowLeft className="size-[18px]" strokeWidth={1.5} />
        </IconButton>
        <h2 id="message-info-title" className="text-18 font-medium">
          Message info
        </h2>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-[max(20px,env(safe-area-inset-bottom))] pt-3">
        <div className="py-2">{bubble}</div>
        {part("Seen", "seen", named.filter((r) => seenBy(r, m.created_at)), (r) => r.read_at)}
        {part("Received, not seen yet", "received", named.filter((r) => !seenBy(r, m.created_at) && receivedBy(r, m.created_at)), (r) => r.received_at)}
        {part("Not received yet", "sent", named.filter((r) => !receivedBy(r, m.created_at)), () => null)}
        <p className="mt-6 text-13 text-ink-2">
          Two blue ticks once everyone on the task has seen it. Received means it reached their phone or computer.
        </p>
      </div>
    </div>,
    host,
  );
}

// @names in a message. In someone else's, each is in that person's own colour (as their name is in
// a group); in your own bubble, underlined: a colour could fight the bubble's.
function withMentions(text: string, people: Person[], mine: boolean): ReactNode {
  if (!people.length) return text;
  return text.split(new RegExp(`(@(?:${people.map((p) => escapeRe(p.full_name)).join("|")}))`, "g")).map((part, i) =>
    i % 2 ? (
      mine ? (
        <span key={i} className="font-medium underline underline-offset-2 [text-decoration-color:color-mix(in_srgb,currentColor_50%,transparent)]">
          {part}
        </span>
      ) : (
        <Mention key={i} person={people.find((p) => `@${p.full_name}` === part)!} text={part} />
      )
    ) : (
      part
    ),
  );
}

// Web addresses in a message are links; one that points at a PDF is drawn as a file, the way an attached
// PDF is (the owner, 26 Oct). Only http and https; the rest of the text keeps its @mentions.
const URL_RE = /(https?:\/\/[^\s<>"']+)/g;
function withLinks(text: string, people: Person[], mine: boolean): ReactNode {
  return text.split(URL_RE).map((part, i) => {
    if (i % 2 === 0) return <span key={i}>{withMentions(part, people, mine)}</span>;
    const url = part.replace(/[.,;:!?)\]]+$/, ""); // sentence punctuation after a link isn't part of it
    const tail = part.slice(url.length);
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return part;
    }
    // The name comes from whoever wrote the address: a bad % sequence mustn't crash the chat, and invisible or
    // direction-changing characters mustn't dress a link up as something else.
    let seg = u.pathname.split("/").pop() ?? "";
    try {
      seg = decodeURIComponent(seg);
    } catch {
      /* keep it as written */
    }
    const name = seg.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "") || u.hostname;
    return (
      <span key={i}>
        {/\.pdf$/i.test(u.pathname) ? (
          <a
            href={url}
            target="_blank"
            rel="noreferrer noopener"
            className={cn("my-1 flex items-center gap-2.5", !mine && cn(CARD, "py-2 pl-2 pr-3"))}
          >
            <FileLabel name={name} mime="application/pdf" />
            <span className="min-w-0">
              <span className={cn("block truncate text-14", !mine && "[color:var(--c-fileFg)]")}>{name}</span>
              {/* Not an upload: it says it is a link to another site, and names that site in full. */}
              <span className={cn("flex items-start gap-1 break-all text-12", !mine && "[color:var(--c-fileSub)]")}>
                <ExternalLink className="mt-0.5 size-3 shrink-0" strokeWidth={1.5} aria-hidden />
                Link to {u.hostname}
              </span>
            </span>
          </a>
        ) : (
          <a href={url} target="_blank" rel="noreferrer noopener" className="break-all underline underline-offset-2">
            {url}
          </a>
        )}
        {tail}
      </span>
    );
  });
}

// The theme's mention colour until the person's photo has been read on this device.
function Mention({ person, text }: { person: Person; text: string }) {
  const colour = usePersonColor(person, true);
  return (
    <span className="font-medium" style={{ color: colour ?? "var(--c-mention)" }}>
      {text}
    </span>
  );
}

// A person's own colour (lib/nameColor.ts), shaded to read on the chat's bubbles; null while their
// photo is first read (once per device), and whenever `on` is false.
function usePersonColor(person: Person, on: boolean) {
  const colour = on ? knownColor(person, []) : null; // [] : on the app's own bubbles
  const url = on && !colour ? person.avatar_url : null;
  const [, setFound] = useState(0); // the photo's colour is in knownColor's cache now: look again
  useEffect(() => {
    if (!url) return;
    let live = true;
    void photoColor(person.id, url).then(() => live && setFound((n) => n + 1));
    return () => {
      live = false;
    };
  }, [url, person.id]);
  return colour;
}

// A sender's name above their run. In a group chat it's in their own colour (worked out from their
// photo once per device; the usual grey until then), shaded to read on the chat's bubbles.
function SenderName({ person, group }: { person: Person; group: boolean }) {
  const colour = usePersonColor(person, group);
  const { owner } = useContext(Look);
  return (
    <span
      className="mb-0.5 block text-12 font-medium"
      style={{ color: colour ?? "var(--c-meta)" }}
    >
      {shortName(person, owner)}
      {person.id === owner && " · Owner"}
    </span>
  );
}

// A message lit up for a moment, in the theme's own grey: the one a quote or a mention takes you to.
function light(el: HTMLElement) {
  const ring = getComputedStyle(el).getPropertyValue("--c-meta"); // as a colour the animation can use
  el.animate([{ outline: `2px solid ${ring}`, outlineOffset: "2px" }, { outline: "2px solid transparent", outlineOffset: "2px" }], {
    duration: 1600,
    easing: "ease-in",
  });
}

// A reply's quote of the message it answers. In your own bubble it keeps the bubble's colours. A tap
// goes to that message and lights it up for a moment; it used to open the reply's own menu, so
// Delete there took the reply instead (H074).
function Quote({ q, place }: { q: NonNullable<Message["reply_to"]>; place: Place }) {
  function show(e: MouseEvent<HTMLElement>) {
    const box = e.currentTarget.closest<HTMLElement>("[data-scroller]");
    const el = box?.querySelector<HTMLElement>(`[data-message="${CSS.escape(q.id)}"]`);
    if (!box || !el) return;
    // As on opening, not scrollIntoView, which would move the panel around the chat too.
    const top = box.scrollTop + el.getBoundingClientRect().top - box.getBoundingClientRect().top - 12;
    box.scrollTo({ top, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    light(el);
  }
  return (
    <button
      type="button"
      onClick={show}
      title="Go to this message"
      className={cn(
        "mb-1.5 block w-full rounded-icon border-l-2 px-2.5 py-1.5 text-left text-13",
        place === "mine"
          ? "[border-color:color-mix(in_srgb,currentColor_50%,transparent)]"
          : "[background:var(--c-fileBg)] [border-color:color-mix(in_srgb,var(--c-fileFg)_25%,transparent)] [color:var(--c-fileSub)]",
      )}
    >
      <span className="block font-medium">{q.sender_name}</span>
      <span className="line-clamp-2">{q.deleted ? "Deleted message" : q.body}</span>
    </button>
  );
}

type Handlers = { onReply: () => void; onEdit: () => void; onDelete: () => void; onInfo: () => void; onBroken: () => void; onPhoto: Opener };
type Opener = (e: MouseEvent, a: Attachment) => void; // a photo's tap: the viewer (see showPhoto)

// Touch screens: a tap on a message opens its menu (the … button stays for screen readers and
// keyboards). Links, buttons and text being selected keep their own tap.
const tapForMenu = (e: MouseEvent, trigger: RefObject<HTMLButtonElement | null>) => {
  if (matchMedia("(pointer: coarse)").matches && !(e.target as Element).closest("a, button") && !getSelection()?.toString()) {
    trigger.current?.click();
  }
};

// The time (Edited, your ticks) in the bubble's last line: it floats right, and drops to a line of its
// own when the text fills the line. tone: someone else's bubble, your own, or neither (a deleted one).
function Stamp({ children, tone }: { children: ReactNode; tone?: "theirs" | "mine" }) {
  return (
    <span
      className={cn(
        "float-right ml-3 mt-[5px] whitespace-nowrap text-11 leading-4",
        tone === "theirs" && "[color:var(--c-meta)]",
        tone === "mine" && "[color:var(--c-mineMeta)]",
      )}
    >
      {children}
    </span>
  );
}

// actions is false for messages that can't be acted on yet (still sending, or not sent).
function Bubble({
  m,
  mine,
  showName,
  group,
  people,
  actions,
  stamp,
  onReply,
  onEdit,
  onDelete,
  onInfo,
  onBroken,
  onPhoto,
}: Handlers & {
  m: Message;
  mine: boolean;
  showName: boolean;
  group: boolean;
  people: Person[];
  actions: boolean;
  stamp: ReactNode; // the time line, or nothing
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  // A deleted message keeps its place, quieter than a real one on both sides, with nothing to act on.
  if (m.deleted_at) {
    return (
      <div className={cn("flex", mine && "justify-end")}>
        <p
          data-message={m.id}
          className={cn(
            "max-w-[85%] px-4 py-2.5 text-14 ring-1 ring-line [background:var(--c-dayBg)] [color:var(--c-dayFg)]",
            mine ? "[border-radius:var(--c-rMine)]" : "[border-radius:var(--c-rTheirs)]",
          )}
        >
          {showName && <SenderName person={m.sender} group={group} />}
          <Ban className="mr-1.5 inline size-3.5 align-[-2px]" strokeWidth={1.5} aria-hidden />
          This message was deleted
          {stamp && <Stamp>{stamp}</Stamp>}
        </p>
      </div>
    );
  }
  const files = m.attachments.length > 0;
  return (
    <div className={cn("group relative flex items-center gap-1.5", mine && "flex-row-reverse")}>
      <div
        data-message={m.id}
        onClick={actions ? (e) => tapForMenu(e, trigger) : undefined}
        className={cn(
          "min-w-0 max-w-[85%] [font-size:var(--c-fs)] [padding:var(--c-pad)]",
          mine
            ? "[background:var(--c-mineBg)] [border-radius:var(--c-rMine)] [border:var(--c-mineBorder)] [color:var(--c-mineFg)]"
            : cn("[background:var(--c-theirsBg)] [border-radius:var(--c-rTheirs)] [border:var(--c-theirsBorder)] [box-shadow:var(--c-shadow)] [color:var(--c-theirsFg)]"),
        )}
      >
        {showName && <SenderName person={m.sender} group={group} />}
        {m.reply_to && <Quote q={m.reply_to} place={mine ? "mine" : "theirs"} />}
        {m.body && (
          <p className="whitespace-pre-wrap break-words">
            {withLinks(m.body, people, mine)}
            {stamp && !files && <Stamp tone={mine ? "mine" : "theirs"}>{stamp}</Stamp>}
          </p>
        )}
        {files && (
          <div className={cn("flex flex-col gap-2", m.body && "mt-2")}>
            {m.attachments.map((a) => (
              <AttachmentView key={a.id} a={a} place={mine ? "mine" : "theirs"} onBroken={onBroken} onPhoto={onPhoto} />
            ))}
          </div>
        )}
        {stamp && files && (
          <p className={cn("-mb-1 mt-0.5 text-right text-11 leading-4", mine ? "[color:var(--c-mineMeta)]" : "[color:var(--c-meta)]")}>{stamp}</p>
        )}
      </div>
      {actions && <MessageActions m={m} mine={mine} trigger={trigger} onReply={onReply} onEdit={onEdit} onDelete={onDelete} onInfo={onInfo} />}
    </div>
  );
}


// A message as Delete names it: its text on one line, cut short, or its file.
const what = (m: Message) => {
  const text = Array.from(m.body.replace(/\s+/g, " ").trim());
  if (text.length) return `“${text.length > 60 ? `${text.slice(0, 60).join("").trimEnd()}…` : text.join("")}”`;
  return m.attachments.some(isVoice) ? "this voice note" : m.attachments[0] ? `“${m.attachments[0].file_name}”` : "this message";
};

// The … beside a message: Reply, Info on your own, and on your own ones still young enough to change,
// Edit and Delete. With a mouse it shows on hover; on touch screens a tap on the message opens the menu instead.
function MessageActions({
  m,
  mine,
  trigger,
  onReply,
  onEdit,
  onDelete,
  onInfo,
}: Omit<Handlers, "onBroken" | "onPhoto"> & { m: Message; mine: boolean; trigger: RefObject<HTMLButtonElement | null> }) {
  // Open, and whether it's still young enough to edit or delete: checked as it opens (the
  // database has the final say).
  const [menu, setMenu] = useState<{ recent: boolean } | null>(null);
  const close = () => setMenu(null);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        onClick={() => setMenu(menu ? null : { recent: Date.now() - Date.parse(m.created_at) < EDIT_MINUTES * 60_000 })}
        aria-label="Message actions"
        title="Message actions"
        aria-expanded={!!menu}
        className={cn(
          HIT,
          "press grid size-8 shrink-0 place-items-center rounded-full text-ink-2 opacity-0 transition-opacity hover:bg-white/70 hover:text-ink focus-visible:opacity-100 group-hover:opacity-100 aria-expanded:bg-white/70 aria-expanded:opacity-100 pointer-coarse:sr-only",
        )}
      >
        <Ellipsis className="size-4" strokeWidth={1.5} />
      </button>
      {/* Under the message, on its side, so it stays inside the narrowest chat column. */}
      <Popover open={!!menu} onClose={close} align={mine ? "right" : "left"} className="w-48">
        <button
          type="button"
          onClick={() => {
            close();
            onReply();
          }}
          className={menuItem}
        >
          <Reply className="size-4 text-ink-2" strokeWidth={1.5} aria-hidden />
          Reply
        </button>
        {/* Who has it and who has seen it. Focus waits on the … button, so it comes back there. */}
        {mine && m.kind === "text" && (
          <button
            type="button"
            onClick={() => {
              close();
              trigger.current?.focus();
              onInfo();
            }}
            className={menuItem}
          >
            <Info className="size-4 text-ink-2" strokeWidth={1.5} aria-hidden />
            Info
          </button>
        )}
        {/* A reason for sending work back, reopening or extending is a record: no Edit or Delete. */}
        {mine && menu?.recent && m.locked && <p className="px-3 py-2 text-13 text-ink-2">Reasons stay as written.</p>}
        {/* Edits change the text only, so a file or voice note sent alone can only go. */}
        {mine && menu?.recent && !m.locked && m.body && (
          <button
            type="button"
            onClick={() => {
              close();
              onEdit();
            }}
            className={menuItem}
          >
            <Pencil className="size-4 text-ink-2" strokeWidth={1.5} aria-hidden />
            Edit
          </button>
        )}
        {mine && menu?.recent && !m.locked && (
          <button
            type="button"
            onClick={() => {
              close();
              trigger.current?.focus();
              // It names the message, so the wrong one can't go unnoticed (it can't be brought back).
              if (confirm(`Delete ${what(m)}? It’s removed for everyone.`)) onDelete();
            }}
            className={menuItem}
          >
            <Trash2 className="size-4 text-ink-2" strokeWidth={1.5} aria-hidden />
            Delete
          </button>
        )}
      </Popover>
    </>
  );
}

// Where an attachment sits: in your own bubble (its colours), someone else's bubble, or a row.
type Place = "mine" | "theirs" | "row";

function AttachmentView({ a, place, onBroken, onPhoto }: { a: Attachment; place: Place; onBroken: () => void; onPhoto: Opener }) {
  const [broken, setBroken] = useState(false);
  const kind = fileKind(a.mime_type, a.file_name);
  // A voice note this browser can't play (WebM on iPhones before iOS 17.4), or whose link ran
  // out, becomes a file to save; the chat reloads once for fresh links.
  if (isVoice(a) && !broken) {
    const note = (
      <VoiceNote
        url={a.url}
        ms={a.duration_ms ?? 0}
        mine={place === "mine"}
        onError={() => {
          setBroken(true);
          onBroken();
        }}
      />
    );
    return place === "row" ? <div className={cn(CARD, "py-2 pl-2 pr-3")}>{note}</div> : note;
  }
  if (kind === "image" || kind === "video") {
    return (
      <a
        href={a.url ?? "#"}
        target="_blank"
        rel="noreferrer"
        onClick={(e) => onPhoto(e, a)}
        aria-label={`Open ${a.file_name}`}
        className={cn(
          "relative grid h-36 w-56 max-w-full place-items-center overflow-hidden rounded-field",
          kind === "image" ? "bg-blue-tint text-blue-label" : "bg-yellow-tint text-yellow-label",
        )}
      >
        {a.url && kind === "image" ? (
          <Image src={a.url} alt="" fill unoptimized sizes="224px" className="object-cover" />
        ) : kind === "video" ? (
          <span className="grid size-11 place-items-center rounded-full bg-white">
            <Play className="size-4 translate-x-px fill-current" strokeWidth={1.5} aria-hidden />
          </span>
        ) : (
          <ImageIcon className="size-7" strokeWidth={1.5} aria-hidden />
        )}
      </a>
    );
  }
  // The saving link: `url` plays audio in place, and browsers ignore `download` across origins,
  // so a tap would leave the app. A file still sending has only `url`, this browser's copy.
  // Someone else's file is a card; yours keeps your bubble's colours.
  const theirs = place !== "mine";
  return (
    <a
      href={a.download ?? a.url ?? "#"}
      download={a.file_name}
      className={cn("flex items-center gap-2.5", theirs && cn(CARD, "py-2 pl-2 pr-3"))}
    >
      <FileLabel name={a.file_name} mime={a.mime_type} />
      <span className="min-w-0">
        <span className={cn("block truncate text-14", theirs && "[color:var(--c-fileFg)]")}>{a.file_name}</span>
        <span className={cn("block text-12", theirs && "[color:var(--c-fileSub)]")}>{fileSize(a.size)}</span>
      </span>
    </a>
  );
}

// A photo opens in Inlooop's own viewer, from the chat or the Files tab, not in a new tab on its
// storage link, so you stay where you were (H085). Videos and other files still open in a tab, and
// a click with ⌘, Ctrl or Shift still does what it does on a link.
const isPhoto = (a: Attachment) => !!a.url && fileKind(a.mime_type, a.file_name) === "image";
let viewing: { photos: Attachment[]; at: number } | null = null;
const viewers = new Set<() => void>();
const view = (v: typeof viewing) => {
  viewing = v;
  for (const f of viewers) f();
};
const watchViewing = (f: () => void) => {
  viewers.add(f);
  return () => void viewers.delete(f);
};
// list: what the viewer steps through (the chat's files, or the Files tab's), a among them.
export function showPhoto(e: MouseEvent, list: Attachment[], a: Attachment) {
  const photos = list.filter(isPhoto);
  const at = photos.findIndex((p) => p.id === a.id);
  if (at < 0 || !viewers.size || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  view({ photos, at });
}

// Where the viewer opens: once on the page, outside the task and chat sheets (a hidden sheet would
// hide it too).
export function PhotoViewer() {
  const v = useSyncExternalStore(watchViewing, () => viewing, () => null);
  return v && <Viewer photos={v.photos} at={v.at} />;
}

// The whole screen, opaque like the phone's other full-screen sheets: the photo, its name and who
// shared it, Download and Close, and the other photos either side (the arrow keys too).
function Viewer({ photos, at }: { photos: Attachment[]; at: number }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const p = photos[at];
  const go = (step: number) => photos[at + step] && view({ photos, at: at + step });
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      onClose={() => view(null)}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") go(-1);
        if (e.key === "ArrowRight") go(1);
      }}
      aria-label={p.file_name}
      className="inset-0 m-0 h-full max-h-none w-full max-w-none border-0 bg-frosted p-0 text-ink backdrop:bg-transparent"
    >
      <div className="flex h-full flex-col">
        <div className="flex items-center gap-2 px-3 pb-3 pt-[max(12px,env(safe-area-inset-top))] sm:px-5">
          <div className="min-w-0 flex-1 px-2">
            <p className="truncate text-15">{p.file_name}</p>
            <p className="truncate text-13 text-ink-2">
              {photos.length > 1 && `${at + 1} of ${photos.length} · `}
              {firstName(p.uploaded_by.full_name)} · {shortDate(p.created_at)}
            </p>
          </div>
          <a
            href={p.download ?? p.url}
            download={p.file_name}
            aria-label={`Download ${p.file_name}`}
            title="Download"
            className="press grid size-10 shrink-0 place-items-center rounded-full bg-white/80 text-ink ring-1 ring-line hover:bg-white"
          >
            <Download className="size-[18px]" strokeWidth={1.5} aria-hidden />
          </a>
          <IconButton label="Close" onClick={() => dialog.current?.close()}>
            <X className="size-[18px]" strokeWidth={1.5} />
          </IconButton>
        </div>
        <div className="min-h-0 flex-1 px-3 pb-[max(16px,env(safe-area-inset-bottom))] sm:px-5">
          <div className="relative size-full">
            <Image key={p.id} src={p.url!} alt={p.file_name} fill unoptimized sizes="100vw" className="object-contain" />
            {photos.length > 1 && (
              <>
                <IconButton label="Previous photo" disabled={at === 0} onClick={() => go(-1)} className="absolute left-0 top-1/2 -translate-y-1/2">
                  <ChevronLeft className="size-[18px]" strokeWidth={1.5} />
                </IconButton>
                <IconButton label="Next photo" disabled={at === photos.length - 1} onClick={() => go(1)} className="absolute right-0 top-1/2 -translate-y-1/2">
                  <ChevronRight className="size-[18px]" strokeWidth={1.5} />
                </IconButton>
              </>
            )}
          </div>
        </div>
      </div>
    </dialog>
  );
}

// A file's type (PDF, XLS, DOC or its extension) on a small tile in the theme's file colours.
function FileLabel({ name, mime }: { name: string; mime: string }) {
  const kind = fileKind(mime, name);
  return (
    <span
      aria-hidden
      className="grid size-9 shrink-0 place-items-center rounded-icon text-11 font-medium uppercase [background:var(--c-fileIconBg)] [color:var(--c-fileIconFg)]"
    >
      {kind === "pdf" ? "PDF" : kind === "sheet" ? "XLS" : kind === "doc" ? "DOC" : (name.split(".").pop() ?? "file").slice(0, 4)}
    </span>
  );
}

// The waveform's bars, as drawn in the design: a picture of a voice note, not of this one.
const BARS = [8, 14, 20, 12, 22, 16, 10, 18, 24, 14, 9, 16, 20, 12, 8, 14, 18, 10, 6, 12];

// Round play button, bars that fill as it plays, and the time: the note's length (stored when it
// was recorded, since the files often carry none) or, while it plays, how far in.
function VoiceNote({ url, ms, mine, onError }: { url?: string; ms: number; mine: boolean; onError?: () => void }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [on, setOn] = useState(false);
  const [at, setAt] = useState(0);
  const total = ms / 1000;
  const played = total ? Math.min(1, at / total) * BARS.length : 0;

  function toggle() {
    const el = audio.current;
    if (!el) return;
    if (!el.paused) return el.pause();
    if (playing && playing !== el) playing.pause();
    playing = el;
    el.play().catch(() => null); // a file that can't play fires `error` below
  }

  return (
    <div className="flex w-56 max-w-full items-center gap-3">
      <audio
        ref={audio}
        src={url}
        preload="none"
        onPlay={() => setOn(true)}
        onPause={() => setOn(false)}
        onEnded={() => setAt(0)}
        onTimeUpdate={(e) => setAt(e.currentTarget.currentTime)}
        onError={onError}
      />
      <IconButton
        dark={!mine}
        label={on ? "Pause voice note" : `Play voice note, ${mmss(total)}`}
        size={36}
        onClick={toggle}
        className={cn(HIT36, !mine && "[background:var(--c-voicePlay)]! [color:var(--c-voicePlayFg)]!")}
      >
        {on ? (
          <Pause className="size-4 fill-current" strokeWidth={1.5} />
        ) : (
          <Play className="size-4 translate-x-px fill-current" strokeWidth={1.5} />
        )}
      </IconButton>
      <span aria-hidden className="flex h-6 min-w-0 flex-1 items-center gap-[3px] overflow-hidden">
        {BARS.map((h, i) => (
          <span
            key={i}
            className={cn(
              "w-[3px] shrink-0 rounded-[2px]",
              mine
                ? i < played
                  ? "[background:currentColor]"
                  : "[background:color-mix(in_srgb,currentColor_40%,transparent)]"
                : i < played
                  ? "[background:var(--c-fileFg)]"
                  : "[background:var(--c-voiceBar)]",
            )}
            style={{ height: h }}
          />
        ))}
      </span>
      <span aria-hidden className={cn("text-12 tabular-nums", !mine && "[color:var(--c-fileSub)]")}>
        {mmss(on ? at : total)}
      </span>
    </div>
  );
}

type Voice = { phase: "recording" } | { phase: "recorded"; file: File; durationMs: number; url: string };
// take goes up with every start and every drop: a take that's no longer the latest is thrown away.
type Takes = { take: number; asking: boolean; recorder: Awaited<ReturnType<typeof recordVoice>> | null; preview: string | null };

// Stops recording (the mic light goes off), drops a take still waiting for the mic, and lets go of the preview.
function release(r: Takes) {
  r.take++;
  r.recorder?.cancel();
  r.recorder = null;
  if (r.preview) URL.revokeObjectURL(r.preview);
  r.preview = null;
}

export function Composer({
  members,
  addable,
  nobody,
  draft,
  replyTo,
  onCancelReply,
  editing,
  onCancelEdit,
  onSaveEdit,
  active,
  onSend,
}: {
  members: Person[]; // the others on the task
  addable: Member[]; // people the creator can @ onto the task
  nobody: string; // said when an @ matches no one ("" says nothing)
  draft: string; // where what's typed is kept in this browser (lib/chat.ts)
  replyTo: Message | null;
  onCancelReply: () => void;
  editing: Message | null; // your message whose text is in the box
  onCancelEdit: () => void;
  onSaveEdit: (m: Message, body: string, mentions: string[]) => Promise<boolean>; // false: refused (a toast says why)
  active: boolean; // the chat is showing; leaving it drops a voice note being made
  onSend: (draft: Draft) => Promise<boolean>; // false: it didn't send (the chat says so under it)
}) {
  const [text, setText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [adding, setAdding] = useState(0); // picked photos still being made smaller
  const [error, setError] = useState("");
  const [mention, setMention] = useState<{ query: string; index: number } | null>(null);
  const [mentioned, setMentioned] = useState<Person[]>([]);
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const edge = useEdge();
  const [run, setRun] = useState(0);
  const sends = useRef(0);

  // Editing: the message's text comes into the box, and the half-written one comes back after.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [stash, setStash] = useState("");
  if ((editing?.id ?? null) !== editingId) {
    setEditingId(editing?.id ?? null);
    setMention(null);
    if (editing) {
      if (!editingId) setStash(text);
      setText(editing.body);
    } else setText(stash);
  }
  // What's typed is kept in this browser too, until it's sent or cleared, so a reload or a closed tab
  // doesn't lose it (H029). It comes back once the page has woken: the server's copy has an empty box.
  const woke = useSyncExternalStore(noResubscribe, () => true, () => false);
  const [restored, setRestored] = useState(false);
  if (woke && !restored) {
    setRestored(true);
    setText(keptDraft(draft));
  }
  useEffect(() => {
    if (restored) keepDraft(draft, editing ? stash : text);
  }, [restored, draft, editing, stash, text]);

  // Reply and Edit (from a message's menu) carry on in the box.
  useEffect(() => {
    if (replyTo || editing) input.current?.focus();
  }, [replyTo, editing]);

  // A voice note: recording, then recorded (to play back, send or delete). Leaving the chat or the
  // task drops it and frees the microphone.
  const [voice, setVoice] = useState<Voice | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const takes = useRef<Takes>({ take: 0, asking: false, recorder: null, preview: null });
  if (!active && voice) setVoice(null);
  useEffect(() => {
    const r = takes.current;
    if (active) return () => release(r);
  }, [active]);
  const recording = voice?.phase === "recording";
  useEffect(() => {
    if (!recording) return;
    const from = performance.now();
    const tick = setInterval(() => setElapsed((performance.now() - from) / 1000), 250);
    return () => clearInterval(tick);
  }, [recording]);

  const isAdd = (p: Person) => addable.some((a) => a.id === p.id);
  // People on the task first, then the ones @ would add.
  const matches = mention
    ? [...members, ...addable].filter((p) => p.full_name.toLowerCase().includes(mention.query.toLowerCase())).slice(0, 6)
    : [];
  const activeIndex = mention && matches.length ? Math.min(mention.index, matches.length - 1) : -1;
  const listOpen = activeIndex >= 0;
  const noOne = mention && !matches.length ? nobody : ""; // in the list's place
  const adds = mentioned.filter((p) => isAdd(p) && text.includes(`@${p.full_name}`));

  function update(value: string, caret: number) {
    setText(value);
    const m = /(?:^|\s)@([^\s@]*)$/.exec(value.slice(0, caret));
    setMention(m ? { query: m[1], index: 0 } : null);
  }

  // The name goes in and the caret right after it before the next key is handled. Placed a frame
  // later, keys typed straight after the pick had landed at the end, then the caret jumped back
  // and split the message.
  function pick(p: Person) {
    const caret = input.current?.selectionStart ?? text.length;
    const before = text.slice(0, caret).replace(/@[^\s@]*$/, `@${p.full_name} `);
    flushSync(() => {
      setText(before + text.slice(caret));
      setMention(null);
    });
    input.current?.focus();
    input.current?.setSelectionRange(before.length, before.length);
    setMentioned((all) => (all.some((x) => x.id === p.id) ? all : [...all, p]));
  }

  // Photos are made smaller first, as on a new task.
  async function addFiles(list: FileList | null) {
    if (!list?.length) return;
    const picked = [...list]; // copied now: the input is cleared right after this call
    setAdding((n) => n + 1);
    const all = await Promise.all(picked.map(shrinkPhoto));
    setAdding((n) => n - 1);
    const tooBig = all.filter((f) => f.size > MAX_UPLOAD_MB * 1024 * 1024);
    setError(tooBig.length ? `${tooBig.map((f) => f.name).join(", ")}: over ${MAX_UPLOAD_MB} MB, not added.` : "");
    setFiles((current) => [...current, ...all.filter((f) => !tooBig.includes(f))]);
  }

  // Files dropped anywhere on the chat are attached, as the paperclip does (not while editing a message
  // or recording). Only real files count: dragging text or a person over it does nothing.
  const form = useRef<HTMLFormElement>(null);
  const [dropping, setDropping] = useState(false);
  const canDrop = !editing && !voice;
  const take = useEffectEvent((list: FileList | null) => void addFiles(list));
  useEffect(() => {
    const root = form.current?.closest("section");
    if (!root || !canDrop) return;
    const files = (e: globalThis.DragEvent) => !!e.dataTransfer?.types.includes("Files");
    let depth = 0;
    const over = (e: globalThis.DragEvent) => files(e) && e.preventDefault();
    const enter = (e: globalThis.DragEvent) => {
      if (files(e)) {
        depth++;
        setDropping(true);
      }
    };
    const leave = (e: globalThis.DragEvent) => {
      if (files(e) && --depth <= 0) {
        depth = 0;
        setDropping(false);
      }
    };
    const drop = (e: globalThis.DragEvent) => {
      if (!files(e)) return;
      e.preventDefault();
      depth = 0;
      setDropping(false);
      take(e.dataTransfer?.files ?? null);
    };
    root.addEventListener("dragover", over);
    root.addEventListener("dragenter", enter);
    root.addEventListener("dragleave", leave);
    root.addEventListener("drop", drop);
    return () => {
      root.removeEventListener("dragover", over);
      root.removeEventListener("dragenter", enter);
      root.removeEventListener("dragleave", leave);
      root.removeEventListener("drop", drop);
    };
  }, [canDrop]);

  // The box clears at once (the message shows in the chat while it sends); the edge fills until
  // the send is done, then turns green, or fades if it didn't go.
  async function go(draft: Draft) {
    if (edge.phase !== "idle") setRun((n) => n + 1); // a quick second send replays the sweep from the start
    edge.start();
    onCancelReply();
    const n = ++sends.current;
    const ok = await onSend(draft);
    if (n !== sends.current) return; // a later send has the edge now
    if (ok) edge.finish();
    else edge.stop();
  }

  function submit() {
    const body = text.trim();
    if ((!body && !files.length) || adding) return;
    // The same rule the bubbles highlight by: a name typed in full counts, picked or not. Only
    // picks can put someone on the task, so `add` stays on `adds`.
    const named = mentionsIn(body, members, mentioned);
    setText("");
    setFiles([]);
    setMentioned([]);
    setError("");
    if (matchMedia("(hover: hover)").matches) input.current?.focus(); // a clicked Send disables itself and drops focus
    void go({ body, files, replyTo, mentions: named.map((p) => p.id), add: adds.map((p) => p.id) });
  }

  // Saving keeps the box until the database agrees; a refusal leaves the text to fix or cancel.
  async function save() {
    const body = text.trim();
    if (!editing || !body || edge.phase === "running") return;
    if (body === editing.body) return onCancelEdit();
    edge.start();
    const ok = await onSaveEdit(editing, body, mentionsIn(body, members, mentioned).map((p) => p.id)); // a name added now is told
    if (!ok) return edge.stop();
    edge.finish();
    onCancelEdit();
  }

  async function record() {
    const t = takes.current;
    if (t.asking || t.recorder) return;
    if (!canRecord()) return setError("This browser can’t record voice notes.");
    setError("");
    t.asking = true;
    const n = ++t.take;
    try {
      const r = await recordVoice(() => void stop()); // 2 minutes, the page hidden, or the mic gone
      if (n !== t.take) return r.cancel(); // dropped while the browser asked
      t.recorder = r;
      setElapsed(0);
      setVoice({ phase: "recording" });
    } catch (e) {
      if (n === t.take) {
        setError(e instanceof DOMException && e.name === "NotAllowedError" ? "Allow the microphone for this site to record a voice note." : "Couldn’t record. Try again.");
      }
    } finally {
      t.asking = false;
    }
  }

  async function stop() {
    const t = takes.current;
    const r = t.recorder;
    if (!r) return;
    t.recorder = null;
    const n = t.take;
    const { file, durationMs } = await r.stop();
    if (n !== t.take) return;
    if (!file.size) {
      setVoice(null);
      return setError("Couldn’t record. Try again.");
    }
    t.preview = URL.createObjectURL(file);
    setVoice({ phase: "recorded", file, durationMs, url: t.preview });
  }

  // Back to the message box: with a mouse, straight into it; on touch screens the chat, so the
  // keyboard doesn't jump up.
  function drop() {
    release(takes.current);
    setVoice(null);
    requestAnimationFrame(() => (matchMedia("(hover: hover)").matches ? input.current : (input.current?.closest("section") as HTMLElement | null))?.focus());
  }

  function sendVoice() {
    if (voice?.phase !== "recorded") return;
    void go({ body: "", files: [voice.file], replyTo, mentions: [], add: [], durationMs: voice.durationMs });
    drop();
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (mention && listOpen) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const step = e.key === "ArrowDown" ? 1 : -1;
        setMention({ ...mention, index: (activeIndex + step + matches.length) % matches.length });
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        pick(matches[activeIndex]);
        return;
      }
      if (e.key === "Escape") {
        e.stopPropagation(); // close the list, not the chat
        return setMention(null);
      }
    }
    if (noOne && e.key === "Escape") {
      e.stopPropagation(); // the same for the line saying no one matches
      return setMention(null);
    }
    if (editing && e.key === "Escape") {
      e.stopPropagation(); // stop editing, not close the chat
      return onCancelEdit();
    }
    // Enter sends (or saves) on desktop; on touch keyboards it stays a new line. With nothing changed
    // yet the edit stays open: that Enter was meant as a new line, and ending the edit sent the next
    // one as a new message (H084).
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && matchMedia("(hover: hover)").matches) {
      e.preventDefault();
      if (!editing) submit();
      else if (text.trim() !== editing.body) void save();
    }
  }

  return (
    <div className="relative shrink-0 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-1 sm:px-5 sm:pb-5">
      <AnimatePresence>
        {listOpen && (
          <motion.ul
            key="list"
            id="mention-list"
            role="listbox"
            aria-label={addable.length ? "People you can mention or add" : "People on this task"}
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.96 }}
            transition={{ duration: 0.16, ease: "easeOut" }}
            className="absolute bottom-full left-4 z-10 mb-2 w-72 origin-bottom-left rounded-card bg-white p-1.5 shadow-lift ring-1 ring-line sm:left-5"
          >
            {matches.map((p, i) => (
              <li
                key={p.id}
                id={`mention-${p.id}`}
                role="option"
                aria-selected={i === activeIndex}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(p);
                }}
                className={cn(
                  "flex cursor-pointer items-center gap-3 rounded-field px-2.5 py-2 text-15",
                  i === activeIndex && "bg-field",
                )}
              >
                <Avatar person={p} size={28} />
                <span className="min-w-0">
                  <span className="block truncate">{p.full_name}</span>
                  {isAdd(p) && <span className="block text-12 text-ink-2">Not on this task · sending adds them</span>}
                </span>
              </li>
            ))}
          </motion.ul>
        )}
        {noOne && (
          <motion.p
            key="nobody"
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.96 }}
            transition={{ duration: 0.16, ease: "easeOut" }}
            className="absolute bottom-full left-4 z-10 mb-2 w-72 origin-bottom-left rounded-card bg-white px-3.5 py-2.5 text-13 text-ink-2 shadow-lift ring-1 ring-line sm:left-5"
          >
            {noOne}
          </motion.p>
        )}
      </AnimatePresence>

      <form
        ref={form}
        onSubmit={(e) => {
          e.preventDefault();
          if (editing) void save();
          else submit();
        }}
        onKeyDown={(e) => {
          if (voice && e.key === "Escape") {
            e.stopPropagation(); // drop the voice note, not close the chat
            drop();
          }
        }}
        className={cn(
          "relative [background:var(--c-compBg)] [border-radius:var(--c-compRadius)] [border:var(--c-compBorder)] [box-shadow:var(--c-compShadow)] has-[textarea:focus-visible]:outline-1 has-[textarea:focus-visible]:outline-offset-2 has-[textarea:focus-visible]:outline-ink-2",
          dropping && "outline-2 outline-dashed outline-offset-2 outline-ink-2",
        )}
      >
        {editing && (
          <div className="flex items-center gap-2 px-5 pt-3 text-13 text-ink-2">
            <Pencil className="size-4 shrink-0" strokeWidth={1.5} aria-hidden />
            <p className="min-w-0 flex-1 truncate">
              Editing message
              {/* Keyboards only: on touch screens Enter is a new line already, and there's no Esc. */}
              <span className="pointer-coarse:hidden"> · Shift+Enter for a new line · Esc to cancel</span>
            </p>
            <IconButton ghost label="Cancel editing" size={24} onClick={onCancelEdit}>
              <X className="size-3.5" strokeWidth={1.5} />
            </IconButton>
          </div>
        )}
        {replyTo && (
          <div className="flex items-center gap-2 px-5 pt-3 text-13 text-ink-2">
            <CornerUpLeft className="size-4 shrink-0" strokeWidth={1.5} aria-hidden />
            <p className="min-w-0 flex-1 truncate">
              Replying to <span className="font-medium text-ink">{firstName(replyTo.sender.full_name)}</span>:{" "}
              {replyTo.body || (replyTo.attachments.some(isVoice) ? "Voice note" : replyTo.attachments[0]?.file_name)}
            </p>
            <IconButton ghost label="Cancel reply" size={24} onClick={onCancelReply}>
              <X className="size-3.5" strokeWidth={1.5} />
            </IconButton>
          </div>
        )}
        {adds.length > 0 && !voice && (
          <p className="flex items-center gap-2 px-5 pt-3 text-13 text-ink-2">
            <UserPlus className="size-4 shrink-0" strokeWidth={1.5} aria-hidden />
            <span className="min-w-0">
              Sending adds <span className="text-ink">{AND.format(adds.map((p) => firstName(p.full_name)))}</span> to this task.
            </span>
          </p>
        )}
        {files.length > 0 && !editing && !voice && (
          <div className="flex flex-wrap items-center gap-2.5 px-5 pt-4">
            {files.map((f, i) => (
              <span key={`${f.name}-${i}`} className="relative" title={f.name}>
                <FileTypeTile name={f.name} mime={f.type} />
                <button
                  type="button"
                  aria-label={`Remove ${f.name}`}
                  onClick={() => setFiles((all) => all.filter((_, j) => j !== i))}
                  className="press absolute -right-1.5 -top-1.5 grid size-5 place-items-center rounded-full bg-ink text-white ring-2 ring-white"
                >
                  <X className="size-3" strokeWidth={2} />
                </button>
              </span>
            ))}
            <IconButton label="Add more files" onClick={() => picker.current?.click()}>
              <Plus className="size-4" strokeWidth={1.5} />
            </IconButton>
          </div>
        )}
        {voice ? (
          // The recorder takes the box's place: Trash, then the time (or the note to play back), then Stop or Send.
          <div className="flex min-h-[92px] items-center gap-3 px-3.5 py-3.5">
            <IconButton
              label={recording ? "Cancel recording" : "Delete voice note"}
              size={36}
              onClick={drop}
              className={HIT36}
            >
              <Trash2 className="size-4" strokeWidth={1.5} />
            </IconButton>
            {voice.phase === "recording" ? (
              <>
                <span aria-hidden className="size-2.5 shrink-0 rounded-full bg-pink-label motion-safe:animate-pulse" />
                <p className="min-w-0 flex-1 text-13 text-ink-2">
                  <span aria-hidden className="text-15 tabular-nums text-ink">
                    {mmss(elapsed)}
                  </span>{" "}
                  of {mmss(MAX_VOICE_SECONDS)}
                </p>
                <IconButton dark autoFocus label="Stop recording" size={36} onClick={() => void stop()} className={HIT36}>
                  <Square className="size-3.5 fill-current" strokeWidth={1.5} />
                </IconButton>
              </>
            ) : (
              <>
                <div className="min-w-0 flex-1">
                  <VoiceNote url={voice.url} ms={voice.durationMs} mine={false} />
                  {voice.durationMs >= MAX_VOICE_SECONDS * 1000 && <p className="mt-1 text-12 text-ink-2">2-minute limit reached</p>}
                </div>
                <IconButton dark autoFocus label="Send voice note" size={36} onClick={sendVoice} className={cn(HIT36, "[background:var(--c-sendBg)]! [color:var(--c-sendFg)]!")}>
                  <ArrowUpRight className="size-[18px]" strokeWidth={1.5} />
                </IconButton>
              </>
            )}
          </div>
        ) : (
          <>
            <textarea
              ref={input}
              value={text}
              rows={1}
              onChange={(e) => update(e.target.value, e.target.selectionStart)}
              onKeyDown={onKeyDown}
              placeholder="Write a message…"
              aria-label="Message"
              aria-autocomplete="list"
              aria-controls={listOpen ? "mention-list" : undefined}
              aria-activedescendant={listOpen ? `mention-${matches[activeIndex].id}` : undefined}
              className="block max-h-40 w-full resize-none bg-transparent px-5 pb-1 pt-3.5 text-15 outline-none field-sizing-content [color:var(--c-compFg)] placeholder:text-ink-2 max-lg:text-16"
            />
            {error && (
              <p role="alert" className="px-5 pt-1 text-12 text-pink-label">
                {error}
              </p>
            )}
            {/* gap-3: the buttons' 44px touch areas don't overlap. */}
            <div className="flex items-center gap-3 px-3.5 pb-3.5 pt-1">
              {!editing && (
                <>
                  <IconButton ghost label="Attach files" size={32} className={cn(HIT, "[background:var(--c-plusBg)]! [border:var(--c-plusBorder)] [color:var(--c-iconFg)]")} onClick={() => picker.current?.click()}>
                    <Plus className="size-4" strokeWidth={1.5} />
                  </IconButton>
                  {/* Touch screens only: the phone's camera, straight into the message. */}
                  <span className="hidden pointer-coarse:contents">
                    <IconButton ghost label="Take a photo" size={32} className={cn(HIT, "[background:var(--c-plusBg)]! [border:var(--c-plusBorder)] [color:var(--c-iconFg)]")} onClick={() => camera.current?.click()}>
                      <Camera className="size-4" strokeWidth={1.5} />
                    </IconButton>
                  </span>
                </>
              )}
              {/* One round button: the mic while the box is empty, Send once there's something to send. */}
              {!editing && !adding && !text.trim() && !files.length ? (
                <IconButton
                  key="mic"
                  dark
                  label="Record a voice note"
                  size={36}
                  onClick={() => void record()}
                  className={cn(HIT36, "ml-auto [background:var(--c-sendBg)]! [color:var(--c-sendFg)]!")}
                >
                  <Mic className="size-[18px]" strokeWidth={1.5} />
                </IconButton>
              ) : (
                <IconButton
                  key="send"
                  dark
                  label={editing ? "Save changes" : adding ? "Adding photos…" : "Send"}
                  size={36}
                  type="submit"
                  disabled={editing ? !text.trim() : adding > 0}
                  className={cn(HIT36, "ml-auto [background:var(--c-sendBg)]! [color:var(--c-sendFg)]!")}
                >
                  {editing ? <Check className="size-[18px]" strokeWidth={1.5} /> : <ArrowUpRight className="size-[18px]" strokeWidth={1.5} />}
                </IconButton>
              )}
            </div>
          </>
        )}
        <p role="status" className="sr-only">
          {voice?.phase === "recording" ? "Recording" : voice?.phase === "recorded" ? `Voice note recorded, ${mmss(voice.durationMs / 1000)}` : noOne}
        </p>
        <ProgressEdge key={run} phase={edge.phase} radius={COMPOSER_RADIUS} fillMs={600} />
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            void addFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <input
          ref={camera}
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          onChange={(e) => {
            void addFiles(e.target.files);
            e.target.value = "";
          }}
        />
      </form>
    </div>
  );
}
