"use client";

import Link from "next/link";
import { AnimatePresence, motion } from "motion/react";
import { ArrowLeft, CalendarDays, Check, CircleAlert, MessageCircle, Search, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentProps, type CSSProperties, type ReactNode } from "react";
import { gotItPending } from "@/lib/tasks";
import type { Member, Person, Priority, Role, Status } from "@/lib/types";
import { cn, daysBetween, fileKind, initials, today, untilLabel, type FileKind } from "@/lib/utils";

export type Tone = "blue" | "pink" | "critical" | "yellow" | "green" | "neutral";

export const TONE: Record<Tone, string> = {
  blue: "bg-blue-tint text-blue-strong",
  pink: "bg-pink-tint text-pink-strong",
  // Critical only: the deep red already in the palette, filled. About 10:1 in both themes
  // (white on #791f1f in Day, #262523 on #f7c1c1 in Night). "pink" stays High's. The ring makes it
  // the heaviest mark at Night too, where the tokens flip and the fill comes out paler than High's
  // (the owner, 26 Oct): a ring just inside the badge, in the text's own colour, so it is white on the
  // deep red by day and dark on the pale red at night. Inside, so a row of badges still lines up.
  critical: "bg-pink-strong text-white outline-2 -outline-offset-2 outline-current",
  yellow: "bg-yellow-tint text-yellow-strong",
  green: "bg-green-tint text-green-strong",
  neutral: "bg-tray text-ink-2",
};

export const STATUS: Record<Status, { label: string; tone: Tone }> = {
  todo: { label: "To do", tone: "neutral" },
  in_progress: { label: "In progress", tone: "blue" },
  in_review: { label: "In review", tone: "yellow" }, // waiting on the creator, like "Waiting on Got it"
  done: { label: "Done", tone: "green" },
};

// Key order sets the order of the Filters list and the task panel's picker: Critical first.
export const PRIORITY: Record<Priority, { label: string; tone: Tone; dot: string }> = {
  critical: { label: "Critical", tone: "critical", dot: "bg-pink-strong" },
  high: { label: "High", tone: "pink", dot: "bg-pink" },
  medium: { label: "Medium", tone: "yellow", dot: "bg-yellow" },
  low: { label: "Low", tone: "green", dot: "bg-green" },
};

// Size and shape come from .btn in globals.css, so `cn(button.primary, "h-9 px-4")` really is smaller.
export const button = {
  primary: "btn lift bg-ink text-white",
  secondary: "btn lift bg-white text-ink ring-1 ring-line",
};

// The focus ring sits inside the row, so a scrolling menu (the bell) can't cut its sides.
export const menuItem =
  "flex w-full items-center gap-3 rounded-field px-3 py-2.5 text-left text-15 text-ink hover:bg-field focus-visible:-outline-offset-2";

export const ROLE: Record<Role, string> = {
  employee: "Employee",
  manager: "Manager",
  top_management: "Top Management",
};

// Form inputs on solid cards. Add height and radius where used (h-12 rounded-field, or rounded-full for pills).
export const field =
  "w-full border border-line bg-field px-[18px] text-15 text-ink placeholder:text-ink-2 max-lg:text-16 aria-[invalid=true]:border-[1.5px] aria-[invalid=true]:border-pink-label";
export const labelText = "text-13 text-ink-2";

export function ErrorText({ id, children }: { id: string; children: ReactNode }) {
  return (
    <p id={id} className="flex items-center gap-1.5 text-13 text-pink-label">
      <CircleAlert className="size-4 shrink-0" strokeWidth={1.5} aria-hidden />
      {children}
    </p>
  );
}

// Segmented choice built on real radio inputs (arrow keys and screen readers work natively).
// Labels may wrap on narrow phones ("Top Management" doesn’t fit a 320px screen on one line).
export function Segmented<T extends string>({
  legend,
  name,
  value,
  options,
  onChange,
}: {
  legend: string;
  name: string;
  value: T;
  options: { value: T; label: string; selected?: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="min-w-0">
      <legend className={cn(labelText, "mb-2")}>{legend}</legend>
      <div className="flex h-12 rounded-full bg-tray p-1">
        {options.map((o) => (
          <label
            key={o.value}
            className={cn(
              "grid flex-auto cursor-pointer place-items-center rounded-full px-2 text-center text-14 leading-tight transition-colors sm:whitespace-nowrap has-[:focus-visible]:outline-1 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ink-2",
              o.value === value ? (o.selected ?? "bg-ink text-white") : "text-ink-2 hover:text-ink",
            )}
          >
            <input
              type="radio"
              name={name}
              value={o.value}
              checked={o.value === value}
              onChange={() => onChange(o.value)}
              className="sr-only"
            />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

// Dark round back button with a two-line label ("Back" above the place name).
// Where the task list was last, with its open task and chat (?task=…&chat=1), so "Back · Tasks" on
// Profile, Team, the Bin and Overview returns there. Set by MainScreen after render, so a fresh
// page load (server and browser both "/") stays in step. A reload starts at "/".
let tasksUrl = "/";
export const rememberTasksUrl = (url: string) => {
  tasksUrl = url;
};

// end: at the right of a page as wide as the top bar, the label first and the circle right under your
// photo in the bar (its right padding: pr-3, sm:pr-[18px] in TopBar). Without it, the circle comes first
// (a panel's top left).
export function BackCrumb({
  label,
  href,
  onClick,
  className,
  end = false,
}: {
  label: string;
  href?: string;
  onClick?: () => void;
  className?: string;
  end?: boolean;
}) {
  const inner = (
    <>
      <span className="grid size-10 place-items-center rounded-full bg-ink text-white">
        <ArrowLeft className="size-[18px]" strokeWidth={1.5} aria-hidden />
      </span>
      <span className="leading-tight">
        <span className="block text-12 text-ink">Back</span>
        <span className="block text-15 text-ink">{label}</span>
      </span>
    </>
  );
  const cls = cn(
    "press flex shrink-0 items-center gap-3 rounded-full",
    end ? "mr-3 flex-row-reverse pl-2 text-right sm:mr-[18px]" : "pr-2 text-left", // flush with the top bar and the cards below
    className,
  );
  return href ? (
    <Link href={href === "/" ? tasksUrl : href} className={cls}>
      {inner}
    </Link>
  ) : (
    <button type="button" onClick={onClick} className={cls}>
      {inner}
    </button>
  );
}

// The search box sits inside the glass top bar: lighter white, no second blur.
const glassPill =
  "rounded-full shadow-solid ring-1 ring-white/70 has-[:focus-visible]:outline-1 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ink-2";

// Drawn inline (public/brand/logo-full.svg) so its ink follows Day and Night. icon: just the loop.
export function Logo({ className, icon = false }: { className?: string; icon?: boolean }) {
  return (
    <svg
      role="img"
      aria-label="Inlooop"
      viewBox={icon ? "0 0 120 120" : "0 0 457 120"}
      width={icon ? 120 : 457}
      height={120}
      className={cn("w-auto", className ?? "h-[26px] sm:h-[30px]")}
    >
      <circle cx="60" cy="60" r="44" fill="none" strokeWidth="9" strokeLinecap="round" strokeDasharray="236.5 40" transform="rotate(-64 60 60)" className="stroke-ink" />
      <circle cx="60" cy="16" r="9" className="fill-yellow" />
      <rect x="54" y="41" width="12" height="44" rx="6" className="fill-ink" />
      {!icon && <path className="fill-ink" d="M156.38 84.05L156.38 36.05L164.45 36.05L164.45 84.05L156.38 84.05ZM160.51 28.22L160.51 28.22Q158.59 28.22 157.30 26.98Q156 25.73 156 23.86L156 23.86Q156 21.98 157.30 20.74Q158.59 19.49 160.46 19.49L160.46 19.49Q162.34 19.49 163.63 20.74Q164.93 21.98 164.93 23.86L164.93 23.86Q164.93 25.73 163.66 26.98Q162.38 28.22 160.51 28.22ZM218.21 54.19L218.21 54.19L218.21 84.05L210.14 84.05L210.14 55.97Q210.14 52.32 208.37 49.34Q206.59 46.37 203.62 44.62Q200.64 42.86 196.99 42.86L196.99 42.86Q193.39 42.86 190.39 44.62Q187.39 46.37 185.62 49.34Q183.84 52.32 183.84 55.97L183.84 55.97L183.84 84.05L175.78 84.05L175.78 36.05L183.84 36.05L183.84 42.05Q186.38 38.69 190.27 36.70Q194.16 34.70 198.72 34.70L198.72 34.70Q204.10 34.70 208.54 37.32Q212.98 39.94 215.59 44.35Q218.21 48.77 218.21 54.19ZM236.40 84.05L228.34 84.05L228.34 12.05L236.40 12.05L236.40 84.05ZM268.61 85.30L268.61 85.30Q261.98 85.30 256.54 81.89Q251.09 78.48 247.85 72.74Q244.61 67.01 244.61 60.05L244.61 60.05Q244.61 54.77 246.48 50.18Q248.35 45.60 251.64 42.12Q254.93 38.64 259.30 36.67Q263.66 34.70 268.61 34.70L268.61 34.70Q275.23 34.70 280.68 38.11Q286.13 41.52 289.37 47.28Q292.61 53.04 292.61 60.05L292.61 60.05Q292.61 65.28 290.74 69.84Q288.86 74.40 285.58 77.88Q282.29 81.36 277.94 83.33Q273.60 85.30 268.61 85.30ZM268.61 77.23L268.61 77.23Q273.12 77.23 276.74 74.86Q280.37 72.48 282.46 68.57Q284.54 64.66 284.54 60.05L284.54 60.05Q284.54 55.34 282.41 51.41Q280.27 47.47 276.67 45.12Q273.07 42.77 268.61 42.77L268.61 42.77Q264.10 42.77 260.50 45.14Q256.90 47.52 254.78 51.46Q252.67 55.39 252.67 60.05L252.67 60.05Q252.67 64.85 254.83 68.76Q256.99 72.67 260.64 74.95Q264.29 77.23 268.61 77.23ZM321.41 85.30L321.41 85.30Q314.78 85.30 309.34 81.89Q303.89 78.48 300.65 72.74Q297.41 67.01 297.41 60.05L297.41 60.05Q297.41 54.77 299.28 50.18Q301.15 45.60 304.44 42.12Q307.73 38.64 312.10 36.67Q316.46 34.70 321.41 34.70L321.41 34.70Q328.03 34.70 333.48 38.11Q338.93 41.52 342.17 47.28Q345.41 53.04 345.41 60.05L345.41 60.05Q345.41 65.28 343.54 69.84Q341.66 74.40 338.38 77.88Q335.09 81.36 330.74 83.33Q326.40 85.30 321.41 85.30ZM321.41 77.23L321.41 77.23Q325.92 77.23 329.54 74.86Q333.17 72.48 335.26 68.57Q337.34 64.66 337.34 60.05L337.34 60.05Q337.34 55.34 335.21 51.41Q333.07 47.47 329.47 45.12Q325.87 42.77 321.41 42.77L321.41 42.77Q316.90 42.77 313.30 45.14Q309.70 47.52 307.58 51.46Q305.47 55.39 305.47 60.05L305.47 60.05Q305.47 64.85 307.63 68.76Q309.79 72.67 313.44 74.95Q317.09 77.23 321.41 77.23ZM374.21 85.3L374.21 85.3Q367.58 85.3 362.14 81.89Q356.69 78.48 353.45 72.74Q350.21 67.01 350.21 60.05L350.21 60.05Q350.21 54.77 352.08 50.18Q353.95 45.6 357.24 42.12Q360.53 38.64 364.9 36.67Q369.26 34.7 374.21 34.7L374.21 34.7Q380.83 34.7 386.28 38.11Q391.73 41.52 394.97 47.28Q398.21 53.04 398.21 60.05L398.21 60.05Q398.21 65.28 396.34 69.84Q394.46 74.4 391.18 77.88Q387.89 81.36 383.54 83.33Q379.2 85.3 374.21 85.3ZM374.21 77.23L374.21 77.23Q378.72 77.23 382.34 74.86Q385.97 72.48 388.06 68.57Q390.14 64.66 390.14 60.05L390.14 60.05Q390.14 55.34 388.01 51.41Q385.87 47.47 382.27 45.12Q378.67 42.77 374.21 42.77L374.21 42.77Q369.7 42.77 366.1 45.14Q362.5 47.52 360.38 51.46Q358.27 55.39 358.27 60.05L358.27 60.05Q358.27 64.85 360.43 68.76Q362.59 72.67 366.24 74.95Q369.89 77.23 374.21 77.23ZM414.29 75.94L414.29 108.05L406.22 108.05L406.22 36.05L414.29 36.05L414.29 44.26Q416.74 40.03 420.82 37.42Q424.9 34.8 430.51 34.8L430.51 34.8Q435.74 34.8 440.33 36.77Q444.91 38.74 448.37 42.22Q451.82 45.7 453.79 50.26Q455.76 54.82 455.76 60.05L455.76 60.05Q455.76 65.28 453.79 69.89Q451.82 74.5 448.37 77.98Q444.91 81.46 440.33 83.42Q435.74 85.39 430.51 85.39L430.51 85.39Q424.9 85.39 420.82 82.78Q416.74 80.16 414.29 75.94L414.29 75.94ZM430.42 42.62L430.42 42.62Q425.76 42.62 422.26 44.98Q418.75 47.33 416.86 51.26Q414.96 55.2 414.96 60.05L414.96 60.05Q414.96 64.85 416.86 68.83Q418.75 72.82 422.23 75.17Q425.71 77.52 430.42 77.52L430.42 77.52Q435.07 77.52 438.96 75.19Q442.85 72.86 445.2 68.9Q447.55 64.94 447.55 60.05L447.55 60.05Q447.55 55.25 445.25 51.29Q442.94 47.33 439.06 44.98Q435.17 42.62 430.42 42.62Z" />}
    </svg>
  );
}

// What shows until a page is ready (the owner, 26 and 29 Oct): the logo alone, in the middle of the
// screen. Fixed to the screen rather than laid out in the page, so it can't drift as the page streams in
// behind it. It breathes gently so a long wait doesn't look frozen, and holds still for anyone who asks
// for less motion. The word "Loading" is there for screen readers only.
export function LoadingScreen() {
  return (
    <div role="status" aria-label="Loading" className="pointer-events-none fixed inset-0 z-50 grid place-items-center bg-canvas px-4">
      <Logo className="h-8 motion-safe:animate-breathe sm:h-9" />
    </div>
  );
}

export function Badge({ tone, className, children }: { tone: Tone; className?: string; children: ReactNode }) {
  return (
    <span className={cn("inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3 text-13", TONE[tone], className)}>
      {children}
    </span>
  );
}

// Beside the owner's full name in the bell and Activity (the owner, 27 Oct 2026).
export const OwnerBadge = () => (
  <Badge tone="neutral" className="h-5 px-2 text-12">
    Owner
  </Badge>
);

// Unread chat messages on a task, for cards and table rows.
export function UnreadBadge({ count }: { count: number }) {
  return (
    // Fixed minimum width so badges line up edge to edge down a list, whatever the number.
    <span className="inline-flex h-6 min-w-11 shrink-0 items-center justify-center gap-1 rounded-full bg-ink px-2 text-12 text-white">
      {/* Up 0.5px: the bubble's tail pulls its weight down; measured level with the digits at 2x and 3x. */}
      <MessageCircle className="size-3.5 -translate-y-[0.5px]" strokeWidth={1.5} aria-hidden />
      {count}
      <span className="sr-only">unread</span>
    </span>
  );
}

// A 12px dot, 8px with `small`. Critical gets the deep red with an "!" cut out of it, so the shape
// tells it from High even at night, where pink-strong is the paler of the two.
// label={false} for when the word already sits beside the dot.
// A Critical task's card carries a red border (the owner, 26 Oct): inside the card's edge, so it never
// changes the card's size, and pink-label because it reads as red in Day and in Night (the deep red of
// the mark itself turns pale at night).
export const CRITICAL_EDGE = "outline-2 -outline-offset-2 outline-pink-label";

export function PriorityDot({ priority, small = false, label = true }: { priority: Priority; small?: boolean; label?: boolean }) {
  const a11y = label ? { role: "img", "aria-label": `${PRIORITY[priority].label} priority` } : { "aria-hidden": true };
  if (priority === "critical") {
    // Drawn one step larger and pulled back in, so the ring fills the same 12px (or 8px) box.
    return <CircleAlert {...a11y} strokeWidth={1.5} className={cn("-m-0.5 shrink-0 fill-pink-strong text-white", small ? "size-3" : "size-4")} />;
  }
  return <span {...a11y} className={cn("shrink-0 rounded-full", small ? "size-2" : "size-3", PRIORITY[priority].dot)} />;
}

// A photo URL that 404s (a broken upload, a deleted file) used to leave a blank circle: the browser
// never fires a JS event for a failed CSS background-image, so nothing told this span to fall back.
// A plain Image() probes the URL first, and initials show unless it has actually loaded. A module-level
// cache of URLs seen to load: once true, always true for the session, so a photo already shown never
// re-probes (same pattern as Chat.tsx's usePersonColor).
const loadedPhotos = new Set<string>();
function useLoads(url: string | null | undefined) {
  const [, bump] = useState(0);
  useEffect(() => {
    if (!url || loadedPhotos.has(url)) return;
    let live = true;
    const img = new Image();
    img.onload = () => {
      loadedPhotos.add(url);
      if (live) bump((n) => n + 1);
    };
    img.src = url;
    return () => {
      live = false;
    };
  }, [url]);
  return !!url && loadedPhotos.has(url);
}

export function Avatar({
  person,
  size = 28,
  pending = false,
  className,
}: {
  person: Person;
  size?: number;
  pending?: boolean;
  className?: string;
}) {
  const loaded = useLoads(person.avatar_url);
  return (
    <span
      title={pending ? `${person.full_name} hasn’t tapped Got it` : person.full_name}
      className={cn(
        // align-middle: a photo has no text to sit on the baseline, so inside a plain button it would
        // ride a few px high and stretch the button (the account menu in the top bar).
        "relative inline-grid shrink-0 place-items-center rounded-full bg-white bg-cover bg-center align-middle text-11 text-ink ring-1 ring-line",
        className,
      )}
      style={{ width: size, height: size, backgroundImage: loaded ? `url("${person.avatar_url}")` : undefined }}
    >
      {!loaded && initials(person.full_name)}
      <AnimatePresence initial={false}>{pending && <OpenLoop />}</AnimatePresence>
    </span>
  );
}

// The logo's open loop: this person hasn't tapped "Got it" yet. When they do, the loop closes.
function OpenLoop() {
  const close = { duration: 0.45, ease: "easeOut" } as const;
  return (
    <motion.svg
      aria-hidden
      viewBox="0 0 34 34"
      className="pointer-events-none absolute -inset-[3px] overflow-visible"
      exit={{ opacity: 0, transition: { delay: 0.5, duration: 0.25 } }}
    >
      <motion.circle
        cx="17"
        cy="17"
        r="15.75"
        fill="none"
        stroke="var(--color-ink)"
        strokeWidth="1.5"
        strokeLinecap="round"
        transform="rotate(-72.7 17 17)"
        initial={{ pathLength: 0.904 }}
        animate={{ pathLength: 0.904 }}
        exit={{ pathLength: 1, transition: close }}
      />
      <motion.circle cx="17" cy="1.25" r="2" fill="var(--color-yellow)" exit={{ scale: 0, transition: close }} />
    </motion.svg>
  );
}

// status: the task's, as Got it is only waited on while it's being worked on (to do: the New task
// form's preview).
export function Avatars({
  people,
  status = "todo",
  max = 3,
  size = 28,
}: {
  people: (Person & { acknowledged_at?: string | null })[];
  status?: Status;
  max?: number;
  size?: number;
}) {
  const shown = people.length > max ? people.slice(0, max - 1) : people;
  const rest = people.length - shown.length;
  const pending = (p: (typeof people)[number]) => gotItPending(status, p);
  const waiting = people.filter(pending);
  return (
    <span className="flex items-center">
      <span className="sr-only">
        Assigned to {people.map((p) => p.full_name).join(", ")}
        {waiting.length > 0 && `. Waiting on Got it from ${waiting.map((p) => p.full_name).join(", ")}`}
      </span>
      <span aria-hidden className="flex items-center gap-1.5">
        {shown.map((p) => (
          <Avatar key={p.id} person={p} size={size} pending={pending(p)} />
        ))}
        {rest > 0 && (
          <span
            style={{ width: size, height: size }}
            className="inline-grid place-items-center rounded-full bg-tray text-11 text-ink-2 ring-1 ring-line"
          >
            +{rest}
          </span>
        )}
      </span>
    </span>
  );
}

// A date box that always reads dd/mm/yyyy. The browser's own date box follows the computer's
// language, which is month-first on most machines. Type the date (the slashes fill in), or pick
// it from the calendar button, which opens the browser's own picker. value and onChange are
// YYYY-MM-DD ("" for none) as before; onChange fires only for a complete, real date or a cleared
// box. min and max only limit the picker: forms and the database check the rest, as they did.
const isoToText = (iso: string) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : "");
// A separator typed after a one-digit day or month pads it, so 5/11/2026 reads 05/11/2026 (it was 51/12/026).
const masked = (raw: string) => {
  const parts = raw.split(/\D+/);
  let d = "";
  parts.forEach((p, i) => (d += i < parts.length - 1 && p.length === 1 && (d.length === 0 || d.length === 2) ? `0${p}` : p));
  d = d.slice(0, 8);
  return [d.slice(0, 2), d.slice(2, 4), d.slice(4)].filter(Boolean).join("/");
};
// The digits the box shows for what was typed (ddmmyyyy), for a form that keeps its own count of them.
export const dateDigits = (raw: string) => masked(raw).replace(/\D/g, "");
function textToIso(text: string) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text);
  if (!m) return null;
  const iso = `${m[3]}-${m[2]}-${m[1]}`;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : null; // no 31/02
}

// report: what's typed but isn't a date stays in the box with a note under it, and the form it is in
// won't save until it's put right (it used to go back to the saved date, so a step saved with no date).
// False for a form that says so itself (New task).
export function DateField({
  value,
  onChange,
  min,
  max = "9999-12-31",
  report = true,
  className,
  wrapperClassName,
  ref,
  ...props
}: Omit<ComponentProps<"input">, "value" | "onChange" | "min" | "max" | "type"> & {
  value: string;
  onChange: (iso: string) => void;
  min?: string;
  max?: string;
  report?: boolean;
  wrapperClassName?: string;
}) {
  const [text, setText] = useState(isoToText(value));
  const [shown, setShown] = useState(value);
  const [bad, setBad] = useState(false);
  if (value !== shown) {
    // Changed from outside (the picker, a reset, a save): show it.
    setShown(value);
    setText(isoToText(value));
    setBad(false);
  }
  const box = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const noteId = useId();
  // While it shows, the form around it doesn't save: its handler would take the last good date.
  useEffect(() => {
    const form = box.current?.form;
    if (!form || !bad || !report) return;
    const stop = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      box.current?.focus();
    };
    form.addEventListener("submit", stop);
    return () => form.removeEventListener("submit", stop);
  }, [bad, report]);
  return (
    <span className={cn("relative block", wrapperClassName)}>
      <input
        {...props}
        ref={(el) => {
          box.current = el; // its own, and the caller's (Add time focuses it)
          if (typeof ref === "function") ref(el);
          else if (ref) ref.current = el;
        }}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        placeholder="dd/mm/yyyy"
        maxLength={10}
        value={text}
        aria-invalid={(report && bad) || props["aria-invalid"]}
        aria-describedby={report && bad ? noteId : props["aria-describedby"]}
        onChange={(e) => {
          const t = masked(e.target.value);
          setText(t);
          setBad(false);
          const iso = t ? textToIso(t) : "";
          if (iso !== null && iso !== value) onChange(iso);
        }}
        onBlur={(e) => {
          // A two-digit year is this century's: 05/11/26 is 05/11/2026.
          const full = /^\d{2}\/\d{2}\/\d{2}$/.test(text) ? `${text.slice(0, 6)}20${text.slice(6)}` : text;
          const iso = full ? textToIso(full) : "";
          if (full !== text && iso) {
            setText(full);
            if (iso !== value) onChange(iso);
          } else if (text && !iso) {
            if (report) setBad(true);
            else setText(isoToText(value)); // half-typed: back to the saved date
          }
          props.onBlur?.(e);
        }}
        className={cn(className, "pr-12")}
      />
      <button
        type="button"
        aria-label="Pick a date"
        title="Pick a date"
        disabled={props.disabled}
        onClick={() => {
          const el = picker.current;
          if (!el) return;
          try {
            el.showPicker();
          } catch {
            el.click(); // browsers without showPicker
          }
        }}
        className="press absolute right-1.5 top-1/2 grid size-9 -translate-y-1/2 place-items-center rounded-full text-ink-2 hover:bg-tray hover:text-ink"
      >
        <CalendarDays className="size-[18px]" strokeWidth={1.5} aria-hidden />
      </button>
      <input
        ref={picker}
        type="date"
        tabIndex={-1}
        aria-hidden
        value={value}
        min={min}
        max={max}
        onChange={(e) => e.target.value !== value && onChange(e.target.value)}
        className="pointer-events-none absolute bottom-0 right-0 size-px opacity-0"
      />
      {report && bad && (
        <span role="alert" className="mt-1.5 block">
          <ErrorText id={noteId}>“{text}” isn’t a real date. Type it as dd/mm/yyyy.</ErrorText>
        </span>
      )}
    </span>
  );
}

export function IconButton({
  label,
  dark = false,
  ghost = false,
  size = 40,
  className,
  children,
  ...props
}: ComponentProps<"button"> & { label: string; dark?: boolean; ghost?: boolean; size?: number }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      style={{ width: size, height: size }}
      className={cn(
        "press grid shrink-0 place-items-center rounded-full disabled:pointer-events-none disabled:opacity-40",
        dark ? "bg-ink text-white" : ghost ? "hover:bg-white/70" : "bg-white/80 text-ink ring-1 ring-line hover:bg-white",
        size === 36 && "relative before:absolute before:-inset-1", // 44px to tap round a 36px button
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

// The top bar's search box. Anything else given (ref, role, aria-*, key handlers) goes on the input;
// `end` sits before the clear button (the "/" hint).
export function SearchPill({
  value,
  onChange,
  className,
  end,
  ...input
}: Omit<ComponentProps<"input">, "value" | "onChange"> & { value: string; onChange: (v: string) => void; end?: ReactNode }) {
  return (
    <label className={cn(glassPill, "flex h-[52px] flex-1 items-center gap-2 bg-white/60 pl-4 pr-2", className)}>
      <Search className="size-[18px] shrink-0 text-ink-2" strokeWidth={1.5} aria-hidden />
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Search tasks"
        aria-label="Search tasks"
        {...input}
        className="min-w-0 flex-1 bg-transparent text-15 text-ink outline-none placeholder:text-ink-2 max-lg:text-16"
      />
      {end}
      {value && (
        <IconButton ghost label="Clear search" size={32} onClick={() => onChange("")}>
          <X className="size-4" strokeWidth={1.5} />
        </IconButton>
      )}
    </label>
  );
}

// On phones the top bar's search hides behind an icon, so a page it narrows says so, with a way back.
export function Narrowed({ q, onClear }: { q: string; onClear: () => void }) {
  if (!q.trim()) return null;
  return (
    <p className="flex items-center gap-3 text-15 text-ink sm:hidden">
      <span className="min-w-0 truncate">Showing matches for “{q.trim()}”</span>
      <button type="button" onClick={onClear} className="shrink-0 underline underline-offset-2">
        Show all
      </button>
    </p>
  );
}

// What a tab, view, period or filter shows. Switching never makes the page jump (the owner's standing rule,
// 24 and 26 Oct 2026): when `on` changes and the new content is shorter, this keeps the room the old one
// had, so the page can't shrink under the reader (which scrolls them up) and nothing below moves. The spare
// room goes by itself once it is out of sight, below the bottom of the screen or of the panel that scrolls,
// where taking it away moves nothing on screen. It never leaves you looking at nothing: past the end of
// the new content, you're taken to its start (the owner, 29 Oct). Give it a key to start afresh.
export function Steady({ on, className, children }: { on: unknown; className?: string; children: ReactNode }) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const last = useRef({ on, height: 0 });
  const letGo = useRef(() => {});
  const seen = useRef((): boolean => true);

  useEffect(() => {
    const o = outer.current!;
    const i = inner.current!;
    let scroller: HTMLElement | null = o.parentElement;
    while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    const target = scroller ?? window;
    // Some of the content is in sight: it ends below the top of the panel that scrolls, or of the page
    // under the top bar (the page's scroll padding).
    seen.current = () =>
      o.getBoundingClientRect().top + i.offsetHeight >
      (scroller ? scroller.getBoundingClientRect().top : parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0);
    letGo.current = () => {
      if (!o.style.minHeight) return;
      const bottom = scroller ? scroller.getBoundingClientRect().bottom : window.innerHeight;
      // Out of sight below, or all there is on screen (scrolled past the content): either way it goes.
      if (o.getBoundingClientRect().top + i.offsetHeight >= bottom || !seen.current()) o.style.minHeight = "";
    };
    // Its height as it was before each change: a change's layout effect runs before this hears of it.
    const watch = new ResizeObserver(() => {
      last.current.height = o.offsetHeight;
      letGo.current();
    });
    watch.observe(o);
    watch.observe(i);
    const check = () => letGo.current();
    target.addEventListener("scroll", check, { passive: true });
    window.addEventListener("resize", check);
    return () => {
      watch.disconnect();
      target.removeEventListener("scroll", check);
      window.removeEventListener("resize", check);
    };
  }, []);

  useLayoutEffect(() => {
    if (Object.is(last.current.on, on)) return;
    last.current.on = on;
    outer.current!.style.minHeight = `${last.current.height}px`;
    // You were further down than the new content reaches (a person picked in the search, far down a long
    // list): the room kept would be all you saw, so it opens where it starts, as a new page would.
    if (!seen.current()) outer.current!.scrollIntoView({ block: "start" });
    letGo.current();
  }, [on]);

  return (
    <div ref={outer}>
      <div ref={inner} className={className}>
        {children}
      </div>
    </div>
  );
}

// Segmented pill tabs; the dark pill slides between options.
export function Tabs<T extends string>({
  id,
  tabs,
  value,
  onChange,
  className,
}: {
  id: string;
  tabs: { value: T; label: ReactNode }[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <div role="tablist" className={cn("flex h-11 shrink-0 rounded-full bg-tray p-1", className)}>
      {tabs.map((t) => {
        const active = t.value === value;
        return (
          <button
            key={t.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(t.value)}
            // The tray's padding counts too: 44px to tap, the tray's full height.
            className={cn(
              "relative flex-auto whitespace-nowrap rounded-full px-2 text-15 transition-colors duration-200 before:absolute before:inset-x-0 before:-inset-y-1 sm:px-4",
              active ? "text-white motion-safe:delay-100" : "text-ink-2 hover:text-ink",
            )}
          >
            {active && <motion.span layoutId={id} layoutDependency={value} className="absolute inset-0 rounded-full bg-ink" />}
            <span className="relative">{t.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export type EdgePhase = "idle" | "running" | "done" | "leaving" | "failed";

// Signature edge for forms and the composer (styles in globals.css). Hidden at rest.
// Place inside a `relative` card; `radius` is the card's corner radius.
export function ProgressEdge({ phase, radius, fillMs = 1600 }: { phase: EdgePhase; radius: number; fillMs?: number }) {
  return (
    <span
      aria-hidden
      data-phase={phase}
      className="edge-wrap"
      style={{ "--r": `${radius}px`, "--edge-fill": `${fillMs}ms` } as CSSProperties}
    >
      <span className="edge edge-spectrum edge-track" />
      <span className="edge-halo">
        <span className="edge edge-spectrum edge-fill" />
      </span>
      <span className="edge edge-spectrum edge-fill" />
      <span className="edge edge-ok" />
    </span>
  );
}

// Drives ProgressEdge: start() when work begins, finish() when it is done, stop() when it
// failed (the line fades out; the form shows the error).
export function useEdge() {
  const [phase, setPhase] = useState<EdgePhase>("idle");
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach(clearTimeout);
  }, []);
  const later = (ms: number, next: EdgePhase) => {
    const t = setTimeout(() => {
      timers.current.delete(t);
      setPhase(next);
    }, ms);
    timers.current.add(t);
  };
  const reset = (next: EdgePhase) => {
    timers.current.forEach(clearTimeout);
    timers.current.clear();
    setPhase(next);
  };
  return {
    phase,
    start: () => reset("running"),
    finish() {
      setPhase("done");
      later(1300, "leaving");
      later(1800, "idle");
    },
    stop() {
      reset("failed");
      later(450, "idle");
    },
  };
}

const KIND_TONE: Record<FileKind, Tone> = {
  pdf: "pink",
  sheet: "green",
  doc: "blue",
  image: "blue",
  video: "yellow",
  other: "yellow",
};

export function FileTypeTile({ name, mime, size = 40 }: { name: string; mime: string; size?: number }) {
  const kind = fileKind(mime, name);
  const label =
    kind === "pdf" ? "PDF" : kind === "sheet" ? "XLS" : kind === "doc" ? "DOC" : (name.split(".").pop() ?? "file").slice(0, 4);
  return (
    <span
      aria-hidden
      style={{ width: size, height: size }}
      className={cn("grid shrink-0 place-items-center rounded-icon text-11 uppercase", TONE[KIND_TONE[kind]])}
    >
      {label}
    </span>
  );
}

const POPOVER = { shut: { opacity: 0, scale: 0.96 }, open: { opacity: 1, scale: 1 } };
const reveal = (el: HTMLElement | null) =>
  el?.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });

// Small floating panel anchored to a `relative` wrapper; closes on an outside click, when focus
// moves out, or on Escape.
export function Popover({
  open,
  onClose,
  align = "right",
  className,
  children,
}: {
  open: boolean;
  onClose: () => void;
  align?: "left" | "right";
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Inside a scrolling panel a popover can open below what's visible: bring it into view once it has
  // grown to its full size (measured mid-scale, its bottom comes up short and can end under the
  // panel's faded edge), and again whenever what's in it grows.
  const settled = useRef(false);
  useEffect(() => {
    const el = ref.current;
    if (!open || !el) return;
    settled.current = false;
    const watch = new ResizeObserver(() => settled.current && reveal(el));
    watch.observe(el);
    return () => watch.disconnect();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      const target = e.target as Node;
      // Safari doesn't focus a tapped button, so focus lands on the panel around it instead; a
      // container getting focus isn't focus moving elsewhere.
      if (e.type === "focusin" && ref.current && target.contains(ref.current)) return;
      if (!ref.current?.parentElement?.contains(target)) onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside); // keyboard focus moving out closes it too
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          ref={ref}
          variants={POPOVER}
          initial="shut"
          animate="open"
          exit="shut"
          transition={{ duration: 0.16, ease: "easeOut" }}
          onAnimationComplete={(to) => {
            if (to !== "open") return;
            settled.current = true;
            reveal(ref.current);
          }}
          // Esc inside the popover closes just the popover (not the task panel around it) and puts
          // focus back on the button that opened it.
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.stopPropagation();
            (ref.current?.parentElement?.querySelector("[aria-expanded=true]") as HTMLElement | null)?.focus();
            onClose();
          }}
          className={cn(
            "absolute top-full z-50 mt-2 rounded-card bg-white p-2 shadow-lift ring-1 ring-line",
            align === "left" ? "left-0 origin-top-left" : "right-0 origin-top-right",
            className,
          )}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

// Searchable list of people with a tick on the chosen ones, for use inside a Popover
// (Assign to on a new task, Add person on an open one). Each shows their open and late work
// and any leave, so work goes to whoever has room.
export function PeoplePicker({
  id,
  me,
  options,
  chosen,
  onToggle,
}: {
  id: string;
  me: Person;
  options: Member[];
  chosen: Set<string>;
  onToggle: (m: Member) => void;
}) {
  const [q, setQ] = useState("");
  const matches = options.filter((m) => m.full_name.toLowerCase().includes(q.trim().toLowerCase()));
  // Opening the list puts the cursor in the search box, so you can type a name at once (the owner, 26 Oct).
  // Not on a touch screen, where it would raise the keyboard over the list before anyone asked for it.
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (matchMedia("(hover: hover)").matches) search.current?.focus({ preventScroll: true });
  }, []);
  return (
    <>
      <div className="relative mb-1.5">
        <Search className="pointer-events-none absolute left-3.5 top-3 size-4 text-ink-2" strokeWidth={1.5} aria-hidden />
        <input
          ref={search}
          aria-label="Search people"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault(); // pick a person; don't submit the form the picker sits in
            if (q.trim() && matches[0] && !chosen.has(matches[0].id)) onToggle(matches[0]);
          }}
          placeholder="Search people"
          className={cn(field, "h-10 rounded-full pl-10 text-14")}
        />
      </div>
      <ul id={id} className="max-h-72 overflow-y-auto">
        {matches.map((m) => (
          <li key={m.id}>
            <button
              type="button"
              aria-pressed={chosen.has(m.id)}
              onClick={() => onToggle(m)}
              className={cn("flex w-full items-center gap-2.5 rounded-field px-2.5 py-2 text-left hover:bg-field focus-visible:-outline-offset-2", chosen.has(m.id) && "bg-field")}
            >
              <Avatar person={m} size={28} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-14">
                  {m.full_name}
                  {m.id === me.id && " (you)"}
                </span>
                <span className="block text-12 text-ink-2">
                  {ROLE[m.role]}
                  {m.status === "invited" ? " · Invited" : ` · ${m.open_assigned} open`}
                  {m.late > 0 && <span className="text-pink-label"> · {m.late} late</span>}
                </span>
                {m.away_until && daysBetween(today(), m.away_until) >= 0 && (
                  <span className="block text-12 text-yellow-label">On leave till {untilLabel(m.away_until)}</span>
                )}
              </span>
              <span
                aria-hidden
                className={cn(
                  "grid size-5 shrink-0 place-items-center rounded-full",
                  chosen.has(m.id) ? "bg-ink text-white" : "ring-[1.5px] ring-inset ring-muted",
                )}
              >
                {chosen.has(m.id) && <Check className="size-3" strokeWidth={2.5} />}
              </span>
            </button>
          </li>
        ))}
        {!matches.length && <li className="px-3 py-4 text-center text-13 text-ink-2">No one matches “{q}”.</li>}
      </ul>
    </>
  );
}
