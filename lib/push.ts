// Notifications on this device, the browser side: whether they're on here, turning them on and off,
// and keeping this device's push address saved for whoever is signed in. The server sends to it
// (app/api/push/send/route.ts) and public/sw.js shows the pop-ups.
import { removePush, savePush, testPush } from "@/app/(app)/actions";
import { signInId } from "@/lib/data/browser";

// install: iPhones and iPads get notifications only in Inlooop added to the Home Screen.
export type PushState = "unsupported" | "install" | "blocked" | "off" | "on";

const BLOCKED = "Your browser is blocking notifications from Inlooop. Allow them in this site’s settings, then try again.";
const supported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const appleTouch = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const register = () => navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
const current = async () => (await (await navigator.serviceWorker.getRegistration("/"))?.pushManager.getSubscription()) ?? null;

// Our public key (NEXT_PUBLIC_VAPID_PUBLIC_KEY, base64url) as the browser wants it.
const ourKey = () => Uint8Array.from(atob((process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? "").replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const sameKey = (sub: PushSubscription) => {
  const k = sub.options.applicationServerKey;
  return !!k && new Uint8Array(k).join() === ourKey().join();
};

// The browser's push service (Google's, for Chrome) is now and then slow to answer: give up after 30
// seconds rather than leave the button spinning.
const SLOW = "Your browser’s notification service didn’t answer. Try again in a minute.";
const within = <T,>(work: Promise<T>, ms: number) =>
  Promise.race([work, new Promise<never>((_, fail) => setTimeout(() => fail(new Error(SLOW)), ms))]);

async function save(sub: PushSubscription) {
  const { keys } = sub.toJSON();
  const res = await savePush({ endpoint: sub.endpoint, p256dh: keys?.p256dh ?? "", auth: keys?.auth ?? "" }).catch(() => null);
  return res?.ok ? null : (res?.error ?? "Couldn’t reach the server. Try again.");
}

export async function pushState(): Promise<PushState> {
  if (!supported()) return appleTouch() ? "install" : "unsupported";
  if (Notification.permission === "denied") return "blocked";
  return Notification.permission === "granted" && (await current().catch(() => null)) ? "on" : "off";
}

// After a click (browsers ask only then): permission, this device's push address, and a first
// pop-up so you see what they look like. The error to show, or null.
export async function turnOnPush(): Promise<string | null> {
  if (!supported()) return "This browser can’t show notifications.";
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return permission === "denied" ? BLOCKED : "Notifications weren’t allowed yet. Try again when you’re ready.";
  try {
    const reg = await register();
    await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (sub && !sameKey(sub)) {
      await sub.unsubscribe(); // made with an old key: it can't be reused
      sub = null;
    }
    sub ??= await within(reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: ourKey() }), 30_000);
    const error = await save(sub);
    if (!error) void sendTestPush();
    return error;
  } catch (e) {
    return why(e);
  }
}

// What went wrong, in words, instead of one message for everything. The browser's own error name is the
// diagnosis (it is also logged), so a failure we haven't met says its name rather than hiding it.
function why(e: unknown) {
  console.error("Turning notifications on failed:", e);
  if (e instanceof Error && e.message === SLOW) return SLOW;
  switch (e instanceof Error ? e.name : "") {
    case "NotAllowedError":
      return "Your browser or computer didn’t allow notifications for Inlooop. Check this site’s notification setting in your browser, and Inlooop’s in your computer’s notification settings, then try again.";
    case "AbortError":
    case "NetworkError":
      return "Your browser couldn’t reach its notification service. Check your connection and try again.";
    case "InvalidStateError":
      return "Reload this page and try again.";
    default:
      return `Couldn’t turn notifications on here${e instanceof Error && e.name ? ` (${e.name})` : ""}. Try again.`;
  }
}

export async function turnOffPush(): Promise<string | null> {
  const sub = await current().catch(() => null);
  if (!sub) return null;
  const res = await removePush(sub.endpoint).catch(() => null);
  if (!res?.ok) return res?.error ?? "Couldn’t reach the server. Try again.";
  await sub.unsubscribe().catch(() => {});
  return null;
}

// A pop-up to this device only, to check it shows.
export async function sendTestPush(): Promise<string | null> {
  const sub = await current().catch(() => null);
  if (!sub) return "Notifications are off on this device.";
  const res = await testPush(sub.endpoint).catch(() => null);
  return res?.ok ? null : (res?.error ?? "Couldn’t reach the server. Try again.");
}

// Before signing out: this device stops getting your pop-ups. Never holds up signing out.
export async function forgetPush() {
  if (supported()) await turnOffPush().catch(() => {});
}

// Once a visit (per tab) and sign-in, where they're on: the newest service worker, and the address saved
// again under whoever is signed in now (one browser, one person) and this sign-in. Signing the device out
// from another one takes its pop-ups with it; signing in here again, even in the same tab, saves them
// again. Nothing where they're off.
export async function keepPush() {
  if (!supported() || Notification.permission !== "granted") return;
  const signIn = (await signInId().catch(() => null)) ?? "unknown";
  try {
    if (sessionStorage.getItem("inloop-push-kept") === signIn) return;
    sessionStorage.setItem("inloop-push-kept", signIn);
  } catch {
    // storage blocked: do it every time instead
  }
  const sub = await (await register()).pushManager.getSubscription();
  if (sub && sameKey(sub)) await save(sub);
}
