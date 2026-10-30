import type { Message, Read } from "./types";

// Your message's ticks (the owner, 27 Oct): one when sent, two once it has reached everyone else on the
// task, two in blue once all of them have seen it. Seen means it reached them too. Nobody else on it:
// one, as there is no one for it to reach.
export type Tick = "sent" | "received" | "seen";
export const seenBy = (r: Read, at: string) => !!r.read_at && r.read_at >= at;
export const receivedBy = (r: Read, at: string) => seenBy(r, at) || (!!r.received_at && r.received_at >= at);
export const tick = (at: string, reads: Read[]): Tick =>
  !reads.length ? "sent" : reads.every((r) => seenBy(r, at)) ? "seen" : reads.every((r) => receivedBy(r, at)) ? "received" : "sent";

// The line above the first unread one says what is new: messages, activity lines ("updates": an
// approval, a new due date) or both. Called messages, a lone approval read as a note (H022).
export function newLine(unread: Pick<Message, "kind">[]) {
  const n = (k: number, word: string) => `${k} ${word}${k === 1 ? "" : "s"}`;
  const texts = unread.filter((m) => m.kind === "text").length;
  const updates = unread.length - texts;
  return !updates ? n(texts, "new message") : !texts ? n(updates, "new update") : `${n(texts, "new message")}, ${n(updates, "update")}`;
}

// Unsent messages are kept in this browser's storage as well, so a reload or a closed tab doesn't
// lose them (H029): they come back as Not sent. One entry per message, so two tabs never write over
// each other's. Text only, since a file can't be stored: false when it isn't kept (it has files, or
// storage is blocked or full), and then leaving the page asks first.
const UNSENT = (me: string) => `inloop-unsent-${me}-`;
export function keepUnsent(me: string, task: string, m: Message, d: { files: unknown[] } | undefined) {
  if (!d || d.files.length) return false;
  try {
    localStorage.setItem(UNSENT(me) + m.id, JSON.stringify({ task, m: { ...m, status: "failed", error: "" }, d }));
    return true;
  } catch {
    return false;
  }
}
// Sent, or thrown away.
export function dropUnsent(me: string, id: string) {
  try {
    localStorage.removeItem(UNSENT(me) + id);
  } catch {
    // storage blocked: nothing was kept
  }
}
// All of one person's, by task and oldest first, each with its draft.
export function keptUnsent<D>(me: string) {
  const local: Record<string, Message[]> = {};
  const drafts = new Map<string, D>();
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(UNSENT(me))) continue;
      const { task, m, d }: { task: string; m: Message; d: D } = JSON.parse(localStorage.getItem(key)!);
      (local[task] ??= []).push(m);
      drafts.set(m.id, d);
    }
    for (const list of Object.values(local)) list.sort((a, b) => a.created_at.localeCompare(b.created_at));
  } catch {
    // storage blocked (or on the server): nothing kept
  }
  return { local, drafts };
}

// A message half typed in a task's chat, kept the same way until it's sent or cleared.
export const draftKey = (me: string, task: string) => `inloop-draft-${me}-${task}`;
export function keptDraft(key: string) {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}
export function keepDraft(key: string, text: string) {
  try {
    if (text.trim()) localStorage.setItem(key, text);
    else localStorage.removeItem(key);
  } catch {
    // storage full or blocked: kept while the page is open
  }
}
