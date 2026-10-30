import type { RealtimeChannel } from "@supabase/supabase-js";
import { createBrowserClient } from "@supabase/ssr";

// Live updates: the only file that knows about Supabase Realtime (on AWS, swap it for a socket
// or a short poll behind the same function). The browser's one Supabase client, shared with
// browser.ts, so its socket uses the signed-in person's session.
const supabase = () =>
  createBrowserClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!);

// Calls onChange whenever the task's chat changes for you: a message or activity line, an edit,
// a delete, or someone reading it ("Seen"). ponytail: every change reloads the whole thread; apply
// the event's row instead if chats get long.
export function subscribeTask(taskId: string, onChange: () => void): () => void {
  const filter = `task_id=eq.${taskId}`;
  return listen(`task:${taskId}`, [{ table: "messages", filter }, { table: "task_reads", filter }], onChange);
}

// Calls onChange when a bell row arrives for you or one changes (read on another device). On AWS:
// a 10–15 s poll behind this same function.
export function subscribeNotifications(meId: string, onChange: () => void): () => void {
  return listen(`bell:${meId}`, [{ table: "notifications", filter: `user_id=eq.${meId}` }], onChange);
}

// One live feed: onChange on each change to these tables (as rows), also each time the subscription
// (re)starts and when the page comes back into view, since Realtime never replays what was missed.
// Bursts arrive as one call. The database decides who hears what. Returns the stop.
function listen(name: string, tables: { table: string; filter: string }[], onChange: () => void): () => void {
  const sb = supabase();
  let channel: RealtimeChannel | null = null;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retry = 2000;
  const changed = () => {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(onChange, 300);
  };
  const join = async () => {
    await sb.realtime.setAuth(); // listen as the signed-in person, not with the publishable key
    if (stopped) return;
    // A fresh topic each time: closing a channel finishes later, and reusing its topic would hand it back.
    const ch: RealtimeChannel = sb.channel(`${name}:${crypto.randomUUID()}`, { config: { postgres_changes_options: { wait: true } } });
    for (const { table, filter } of tables) ch.on("postgres_changes", { event: "*", schema: "public", table, filter }, changed);
    channel = ch;
    ch.subscribe((status) => {
      if (stopped || channel !== ch) return; // a channel already left
      if (status === "SUBSCRIBED") {
        retry = 2000;
        changed(); // with wait: true, once changes really flow
      }
      // The server closed it (an expired token after sleep): join again, backing off. Errors and
      // timeouts the client rejoins by itself. Never leave the channel from in here: leaving a dead
      // channel reports CLOSED again at once, which would loop.
      if (status === "CLOSED") {
        channel = null;
        setTimeout(() => void join(), retry);
        retry = Math.min(retry * 2, 30_000);
      }
    });
  };
  const onVisible = () => document.visibilityState === "visible" && changed();
  document.addEventListener("visibilitychange", onVisible);
  void join();
  return () => {
    stopped = true;
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", onVisible);
    if (channel) void sb.removeChannel(channel);
  };
}
