// The chat's look: Inlooop's own, made of the app's tokens, so it follows Day and Night (the owner,
// 30 Oct 2026: one plain look for everyone). Chat.tsx reads each value as a CSS variable, --c-{name}.
import type { CSSProperties } from "react";

// Inlooop's colours mixed from the app's own: ink and white swap places in Night.
const ink = (n: number) => `color-mix(in srgb, var(--color-ink) ${n}%, transparent)`;
const white = (n: number) => `color-mix(in srgb, var(--color-white) ${n}%, transparent)`;
const NONE = "0 solid transparent";

const VARS = {
  bg: "none",
  headFg: "var(--color-ink)", headSub: "var(--color-ink-2)", headBg: "transparent", headLine: NONE,
  backBg: "var(--color-ink)", backFg: "var(--color-white)",
  // Your time and ticks at 72%; the bubble is ink, dark in Day and light in Night. Seen: the light blue
  // on a dark bubble, Inlooop's blue as Day has it on a light one.
  mineBg: "var(--color-ink)", mineFg: "var(--color-white)", mineMeta: white(72), mineBorder: NONE,
  seen: "light-dark(var(--color-blue-light), #1c7bb8)", tickDim: "1",
  theirsBg: white(90), theirsFg: "var(--color-ink)", theirsBorder: NONE, shadow: "var(--shadow-solid)",
  rMine: "18px 18px 6px 18px", rTheirs: "18px 18px 18px 6px", pad: "10px 14px", fs: "15px", gapRun: "4px",
  meta: "var(--color-ink-2)", act: "var(--color-ink-2)", dayBg: white(60), dayFg: "var(--color-ink-2)",
  newBg: "var(--color-ink)", newFg: "var(--color-white)", newLine: ink(18), mention: "var(--color-blue-label)",
  fileBg: ink(5), fileFg: "var(--color-ink)", fileSub: "var(--color-ink-2)", fileIconBg: "var(--color-pink-tint)", fileIconFg: "var(--color-pink-label)",
  fileRadius: "12px", fileBorder: NONE,
  voicePlay: "var(--color-ink)", voicePlayFg: "var(--color-white)", voiceBar: ink(42),
  compBg: white(70), compBorder: NONE, compRadius: "22px", compShadow: "var(--shadow-glass)", compFg: "var(--color-ink)", iconFg: "var(--color-ink)",
  plusBg: "transparent", plusBorder: "1px solid var(--color-line)", sendBg: "var(--color-ink)", sendFg: "var(--color-white)",
};

export const CHAT_STYLE = Object.fromEntries(Object.entries(VARS).map(([k, v]) => [`--c-${k}`, v])) as CSSProperties;
export const COMPOSER_RADIUS = 22; // for the composer's ProgressEdge
