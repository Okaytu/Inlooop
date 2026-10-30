// The chat's words, what it keeps in this browser and its ticks (lib/chat.ts), and the seen ticks of its
// look (lib/chatLook.ts), checked: node design/chat/chat-check.ts
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { draftKey, dropUnsent, keepDraft, keepUnsent, keptDraft, keptUnsent, newLine, tick } from "../../lib/chat.ts";
import type { Message } from "../../lib/types.ts";
// lib/ imports without extensions (the bundler's way): let Node find the .ts beside them.
registerHooks({
  resolve(spec, ctx, next) {
    try {
      return next(spec, ctx);
    } catch (err) {
      if (spec.startsWith(".") && !/\.[a-z]+$/.test(spec)) return next(`${spec}.ts`, ctx);
      throw err;
    }
  },
});
const { CHAT_STYLE } = await import("../../lib/chatLook.ts");
const { contrast } = await import("../../lib/nameColor.ts");

// The "new" line counts messages apart from activity lines (H022).
const text = { kind: "text" as const };
const act = { kind: "activity" as const };
assert.equal(newLine([text]), "1 new message");
assert.equal(newLine([text, text]), "2 new messages");
assert.equal(newLine([act]), "1 new update");
assert.equal(newLine([act, act, act]), "3 new updates");
assert.equal(newLine([text, act, act]), "1 new message, 2 updates");
assert.equal(newLine([act, text, text, act]), "2 new messages, 2 updates");

// Unsent text messages and half-typed drafts outlive a reload (H029). A message with files isn't
// kept, and one still sending comes back as Not sent.
const store = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    get length() {
      return store.size;
    },
    key: (i: number) => [...store.keys()][i] ?? null,
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  },
});
const msg = (id: string, at: string, status: Message["status"]): Message => ({
  id, sender: { id: "me", full_name: "Asha Rao" }, kind: "text", body: `hi ${id}`, reply_to: null, attachments: [],
  created_at: `2026-10-27T${at}:00Z`, edited_at: null, deleted_at: null, status,
});
const text1 = { body: "hi", files: [] };
assert.equal(keepUnsent("me", "t1", msg("a2", "10:05", "failed"), text1), true);
assert.equal(keepUnsent("me", "t1", msg("a1", "10:01", "sending"), text1), true);
assert.equal(keepUnsent("me", "t1", msg("b", "10:02", "failed"), { body: "with a photo", files: [{}] }), false, "files can't be kept");
assert.equal(keepUnsent("me", "t2", msg("c", "10:03", "failed"), text1), true);
assert.equal(keepUnsent("me", "t2", msg("d", "10:04", "failed"), undefined), false, "no draft: nothing to retry with");
keepUnsent("other", "t1", msg("e", "10:00", "failed"), text1);
const back = keptUnsent<typeof text1>("me");
assert.deepEqual(Object.fromEntries(Object.entries(back.local).map(([t, l]) => [t, l.map((m) => [m.id, m.status, m.error])])), {
  t1: [["a1", "failed", ""], ["a2", "failed", ""]], // oldest first; one that was still sending comes back as Not sent
  t2: [["c", "failed", ""]],
}, "per person, by task");
assert.deepEqual(back.drafts.get("c"), text1);
for (const id of ["a1", "a2", "c"]) dropUnsent("me", id);
assert.deepEqual([...store.keys()], ["inloop-unsent-other-e"], "sent or thrown away: gone, and nobody else's");
store.clear();
keepDraft(draftKey("me", "t1"), "Half typed\nsecond line");
assert.equal(keptDraft(draftKey("me", "t1")), "Half typed\nsecond line");
assert.equal(keptDraft(draftKey("me", "t2")), "");
keepDraft(draftKey("me", "t1"), "  ");
assert.equal(store.size, 0, "an emptied box clears its draft");
// Storage blocked (a private window, or the server): nothing kept, nothing thrown.
Object.defineProperty(globalThis, "localStorage", { get: () => { throw new Error("blocked"); }, configurable: true });
keepDraft("k", "x");
dropUnsent("me", "a1");
assert.equal(keepUnsent("me", "t1", msg("a1", "10:01", "failed"), text1), false, "not kept, so leaving asks");
assert.equal(keptDraft("k"), "");
assert.deepEqual(keptUnsent("me").local, {});

// Your message's ticks (27 Oct): one when sent, two once it has reached everyone else on the task, blue
// once all of them have seen it. Seen counts as received; nobody else on the task leaves one.
const sent = "2026-10-27T10:00:00.5+00:00"; // the database's own strings, compared as they come
const r = (read_at: string | null, received_at: string | null) => ({ id: "x", read_at, received_at });
assert.equal(tick(sent, []), "sent", "nobody else on the task");
assert.equal(tick(sent, [r(null, null)]), "sent");
assert.equal(tick(sent, [r(null, "2026-10-27T10:00:00.5+00:00")]), "received", "reached in that very moment");
assert.equal(tick(sent, [r(null, "2026-10-27T10:00:01+00:00"), r(null, "2026-10-27T10:00:00.49+00:00")]), "sent", "one still to reach");
assert.equal(tick(sent, [r("2026-10-27T10:01:00+00:00", null), r(null, "2026-10-27T10:00:02+00:00")]), "received", "one seen, one received");
assert.equal(tick(sent, [r("2026-10-27T10:01:00+00:00", null), r("2026-10-27T10:00:00.51+00:00", "2026-10-27T09:00:00+00:00")]), "seen",
  "a read counts as received, whatever the reach before it");
assert.equal(tick(sent, [r("2026-10-27T09:59:00+00:00", "2026-10-27T10:05:00+00:00")]), "received", "read before it was sent");

// Seen ticks stand out on your bubble, which is ink: dark by Day and light by Night, so they take light-dark().
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
assert.equal((CHAT_STYLE as Record<string, string>)["--c-seen"], "light-dark(var(--color-blue-light), #1c7bb8)", "the seen ticks follow Day and Night");
assert.ok(contrast(rgb("#6cb8ec"), rgb("#393939")) >= 3 && contrast(rgb("#1c7bb8"), rgb("#edece8")) >= 3, "the seen ticks read");

console.log("chat: ok");
