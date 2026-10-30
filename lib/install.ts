// Installing Inlooop as an app (the owner, 26 Oct): installed, its notifications come from "Inlooop" with our
// logo instead of the browser's icon. Chrome offers the install in a one-time event early in the page's
// life, so it's caught here from the top bar (on every page) and kept until Profile asks for it.
// Safari has no such event: it is File, Add to Dock (Mac) or Share, Add to Home Screen (iPhone, iPad).
type Prompt = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };

let offered: Prompt | null = null;
let caught = false;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

export function catchInstall() {
  if (caught || typeof window === "undefined") return;
  caught = true;
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    offered = e as Prompt;
    changed();
  });
  window.addEventListener("appinstalled", () => {
    offered = null;
    changed();
  });
}

export type InstallState = "installed" | "ready" | "safari-mac" | "apple-touch" | "other";

export const installSubscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

export function installState(): InstallState {
  const ua = navigator.userAgent;
  const standalone = matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  if (standalone) return "installed";
  if (offered) return "ready";
  if (/iPhone|iPad|iPod/.test(ua) || (/Mac/.test(ua) && navigator.maxTouchPoints > 1)) return "apple-touch";
  if (/Safari/.test(ua) && !/Chrome|Chromium|Edg|OPR|Firefox/.test(ua)) return "safari-mac";
  return "other";
}

export async function runInstall() {
  if (!offered) return;
  const p = offered;
  offered = null;
  changed();
  await p.prompt();
  await p.userChoice;
}
