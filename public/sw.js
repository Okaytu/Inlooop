// Inlooop's service worker: pop-ups only (no offline copy of the app). The server sends one push per
// new bell row (app/api/push/send/route.ts); this shows it, unless that very task (its chat, for chat
// things) is open in front of you, and opens it when clicked. Registered by lib/push.ts.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

const windows = () => self.clients.matchAll({ type: "window", includeUncontrolled: true });

// Where a window really is. Inlooop changes its address without reloading, and a worker only sees the
// address a page loaded with, so it asks the page (components/TopBar.tsx answers). No answer in half a
// second: treat it as elsewhere, and show the pop-up.
const whereIs = (w) =>
  new Promise((resolve) => {
    const ch = new MessageChannel();
    const timer = setTimeout(() => resolve(null), 500);
    ch.port1.onmessage = (e) => {
      clearTimeout(timer);
      resolve(typeof e.data === "string" ? e.data : null);
    };
    w.postMessage({ type: "inloop-where" }, [ch.port2]);
  });

// You're looking at it: that task (its chat, for chat things) open in the window you're using.
async function looking(n) {
  for (const w of await windows()) {
    if (!w.focused || w.visibilityState !== "visible") continue;
    const at = await whereIs(w);
    if (!at) continue;
    const q = new URL(at).searchParams;
    if (q.get("task") === n.task && (!n.chat || q.get("chat") === "1")) return true;
  }
  return false;
}

self.addEventListener("push", (e) => {
  let n = null;
  try {
    n = e.data && e.data.json();
  } catch {
    return;
  }
  if (!n || !n.title) return;
  // It reached this device, shown or not: the sender's ticks hear it (app/api/push/received).
  const got = fetch("/api/push/received", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }).catch(() => {});
  e.waitUntil(Promise.all([
    got,
    (async () => {
      if (await looking(n)) return;
      await self.registration.showNotification(n.title, {
        body: n.body || undefined,
        tag: n.tag,
        renotify: true, // a newer message replacing the last one still says so
        icon: n.icon || "/brand/icon-192.png", // the sender's photo, else Inlooop's mark
        requireInteraction: !!n.stay, // @mentions, new and reopened tasks wait until closed
        timestamp: n.at,
        actions: n.task ? [{ action: "open", title: n.chat ? "Open chat" : "Open task" }, { action: "read", title: "Mark as read" }] : [],
        data: { id: n.id, task: n.task, chat: n.chat, mention: !!n.mention },
      });
    })(),
  ]));
});

// Marks its bell row read. "Mark as read" stops there, and so does a pop-up with no task to open (a
// handover: the task has left your side); a click or "Open" then opens the task in the Inlooop window
// you have (through the page, so it opens as the bell would), or in a new one.
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const { id, task, chat, mention } = e.notification.data || {};
  // Once it is read, every open Inlooop window's bell catches up at once, rather than whenever its live
  // feed hears of it: "Mark as read" seemed to do nothing while the bell still showed the row.
  const read = fetch("/api/push/read", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) })
    .then(async (r) => {
      if (!r.ok) return;
      for (const w of await windows()) if (new URL(w.url).origin === self.location.origin) w.postMessage({ type: "inloop-bell" });
    })
    .catch(() => {});
  if (!task || e.action === "read") return e.waitUntil(read);
  e.waitUntil(
    (async () => {
      const open = (await windows()).filter((w) => new URL(w.url).origin === self.location.origin);
      const win = open.find((w) => w.focused) || open[0];
      if (win) {
        await win.focus();
        win.postMessage({ type: "inloop-open", task, chat, mention });
      } else {
        await self.clients.openWindow(`/?task=${task}${chat ? "&chat=1" : ""}${mention ? "&at=mention" : ""}`);
      }
      await read;
    })(),
  );
});
