// Day, Night or Auto (follows the phone's light/dark setting; the default). Kept in a cookie so the
// server paints the very first frame in the right look (app/layout.tsx). Day and Night put
// data-theme on <html>; Auto puts none and globals.css follows prefers-color-scheme, live.
export type Appearance = "day" | "night" | "auto";

export const APPEARANCE_COOKIE = "inloop-appearance";

export const parseAppearance = (v: string | undefined): Appearance => (v === "day" || v === "night" ? v : "auto");

// The phone's browser bar: the top of the canvas. One colour for Day or Night; Auto keeps both and
// the meta's media query picks.
const BAR = { day: "#d9d9d9", night: "#22211f" };
export const themeColors = (a: Appearance) => ({
  light: a === "night" ? BAR.night : BAR.day,
  dark: a === "day" ? BAR.day : BAR.night,
});

// The top bar: "stay" keeps it there (the default, the owner's choice of 26 Oct), "hide" sends it away
// as you scroll down for anyone who turns that on. Each person's own choice, from Profile. Kept in a
// cookie like the look above, so the server puts data-topbar on <html> and the first painted frame
// already behaves (app/layout.tsx); components/TopBar.tsx reads that attribute, and setTopBar changes
// it live, no reload.
export type TopBarMode = "hide" | "stay";

export const TOPBAR_COOKIE = "inloop-topbar";

export const parseTopBar = (v: string | undefined): TopBarMode => (v === "hide" ? "hide" : "stay");

export const readTopBar = (): TopBarMode =>
  typeof document === "undefined" ? "stay" : parseTopBar(document.documentElement.dataset.topbar);

// Every bar on the page follows the choice the moment it is made.
export const onTopBar = (fn: () => void) => {
  window.addEventListener(TOPBAR_COOKIE, fn);
  return () => window.removeEventListener(TOPBAR_COOKIE, fn);
};

export function setTopBar(t: TopBarMode): void {
  document.cookie = `${TOPBAR_COOKIE}=${t}; path=/; max-age=31536000; samesite=lax`;
  document.documentElement.dataset.topbar = t;
  window.dispatchEvent(new Event(TOPBAR_COOKIE));
}

export function readAppearance(): Appearance {
  if (typeof document === "undefined") return "auto";
  return parseAppearance(document.cookie.match(/(?:^|;\s*)inloop-appearance=([^;]*)/)?.[1]);
}

// Saves the choice for a year and repaints straight away, no reload.
export function setAppearance(a: Appearance): void {
  document.cookie = `${APPEARANCE_COOKIE}=${a}; path=/; max-age=31536000; samesite=lax`;
  if (a === "auto") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.dataset.theme = a;
  const c = themeColors(a);
  for (const m of document.querySelectorAll('meta[name="theme-color"]')) {
    m.setAttribute("content", m.getAttribute("media")?.includes("dark") ? c.dark : c.light);
  }
}
