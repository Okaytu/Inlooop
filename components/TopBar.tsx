"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Bell as BellIcon, CalendarClock, CalendarDays, ChartColumn, LogOut, Plus, Search, Timer, Trash2, UserRound, Users } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { useEffect, useEffectEvent, useId, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { loadBell, readNotifications, searchData } from "@/app/(app)/actions";
import { onTopBar, readTopBar } from "@/lib/appearance";
import { signOut } from "@/lib/data/browser";
import { catchInstall } from "@/lib/install";
import { forgetPush, keepPush, pushState, turnOnPush } from "@/lib/push";
import { subscribeNotifications } from "@/lib/data/realtime";
import { IN_CHAT, isOn, isOverdue, search, type SearchTask } from "@/lib/tasks";
import type { Bell as BellData, Me, Notification, Person } from "@/lib/types";
import { cn, dayOf, dueLabel, firstName, onLeave, stamp, today, untilLabel } from "@/lib/utils";
import { Avatar, button, field, IconButton, Logo, menuItem, OwnerBadge, Popover, PriorityDot, ROLE, SearchPill, STATUS } from "./ui";

type SearchData = { tasks: SearchTask[]; people: Person[] };

// A page that narrows what it shows as you type (Deadlines, KPI, a person's KPI page, Team, Bin): what its
// things are called (one, many), what's typed, and how many of them match. The box still offers to search
// every task and person instead (the owner's plan of 24 Oct 2026). placeholder: when "Search <many>" won't do.
export type Narrow = { noun: [string, string]; placeholder?: string; value: string; onChange: (q: string) => void; found: number };

// The same bar on every page: logo, search, bell, New task and your photo.
export function TopBar({
  me,
  bell,
  onLive,
  onOpenTask,
  onPickPerson,
  search: data,
  narrow,
  newTask = true,
}: {
  me: Me;
  bell: BellData | null; // as the page loaded it; null if it couldn't
  onLive?: () => void; // a new notification arrived (the main page refreshes its list)
  onOpenTask?: (taskId: string, chat?: boolean, mention?: boolean) => void; // chat: open its chat too; mention: at the message naming you
  onPickPerson?: (personId: string) => void; // the main page: show their work
  search?: SearchData; // the main page's list; other pages load it the first time search is used
  narrow?: Narrow; // typing narrows this page, rather than finding tasks and people
  newTask?: boolean;
}) {
  const router = useRouter();
  const openTask =
    onOpenTask ?? ((id: string, chat?: boolean, mention?: boolean) => router.push(`/?task=${id}${chat ? "&chat=1" : ""}${mention ? "&at=mention" : ""}`));
  const { ref, hidden, glow } = useHideOnScroll(useTopBarStays());
  const still = useReducedMotion();
  // Going: a quick spring up and away. Coming back: a softer spring that settles with a touch of
  // bounce. The bar only moves (transform): opacity or a filter on the glass or above it would drop
  // its blur, and a half-faded glass shows the page's text through it.
  const spring = still
    ? { duration: 0.15, ease: "easeOut" as const }
    : hidden
      ? { type: "spring" as const, stiffness: 420, damping: 40 }
      : { type: "spring" as const, stiffness: 300, damping: 24, mass: 0.9 };
  // The fade comes in ahead of the bar, so no text shows above it even mid-return.
  const fade = { duration: hidden ? 0.2 : 0.12, ease: "easeOut" as const };
  return (
    // A pill floating over every page, centred, about 60% of the page wide on desktop (--bar-w). It is
    // fixed, so it takes no room: globals.css pads the page by --bar-space so nothing starts under it
    // at rest. The page scrolls under it: the canvas fades in towards
    // the top (opaque above the bar, clear by its bottom), so text glides softly under the glass and
    // never shows above it. Scrolling down sends the bar away (the page gets the whole screen);
    // scrolling up brings it back with a glow sweeping round its edge. Clicks pass by beside the bar.
    <header ref={ref} data-top-bar className="pointer-events-none fixed inset-x-0 top-0 z-30 px-3 pt-3 sm:px-4 sm:pt-4 lg:px-6">
      <motion.div aria-hidden className="bg-canvas bar-fade absolute inset-0" animate={{ opacity: hidden ? 0 : 1 }} transition={fade} />
      <motion.div
        className="pointer-events-auto relative mx-auto w-(--bar-w) origin-top"
        animate={hidden ? { y: "-150%", scale: still ? 1 : 0.94 } : { y: 0, scale: 1 }}
        transition={spring}
      >
        {glow > 0 && (
          <span key={glow} aria-hidden className="bar-glow bar-glow-halo">
            <span><span /></span>
          </span>
        )}
        {/* The photo at the end sits as far from the right edge as from the top and bottom, so it
            rests evenly in the pill's round end. */}
        <div className="glass relative flex h-16 items-center gap-3 rounded-full pl-4 pr-3 sm:h-[76px] sm:pl-6 sm:pr-[18px]">
          <Link href="/" className="shrink-0 rounded-full">
            {/* Below 360px just the logo's loop, so everything fits with the usual spacing. */}
            <Logo icon className="size-[26px] min-[360px]:hidden" />
            <Logo className="h-[26px] max-[359px]:hidden sm:h-[30px]" />
          </Link>
          <QuickFind
            meId={me.id}
            data={data}
            narrow={narrow}
            onTask={(id) => openTask(id)}
            onPerson={onPickPerson ?? ((id) => router.push(`/?person=${id}`))}
          />
          <div className="flex shrink-0 items-center gap-2 sm:ml-auto">
            <Bell meId={me.id} ownerId={me.owner?.id} first={bell} onOpenTask={openTask} onLive={onLive} />
            {newTask && (
              <>
                <Link href="/tasks/new" className={cn(button.primary, "max-sm:hidden")}>
                  <Plus className="size-4" strokeWidth={1.5} aria-hidden />
                  New task
                </Link>
                <Link
                  href="/tasks/new"
                  aria-label="New task"
                  className="press grid size-10 place-items-center rounded-full bg-ink text-white sm:hidden"
                >
                  <Plus className="size-[18px]" strokeWidth={1.5} aria-hidden />
                </Link>
              </>
            )}
            <AccountMenu me={me} />
          </div>
        </div>
        {glow > 0 && (
          <span key={glow} aria-hidden className="bar-glow">
            <span><span /></span>
          </span>
        )}
      </motion.div>
    </header>
  );
}

// Each person's own choice, from Profile → Appearance (lib/appearance.ts): "Always visible" keeps the
// bar put everywhere. The server already put it on <html>, so the first frame is right; picking the
// other one on Profile takes effect at once.
const stayOnServer = () => "stay" as const; // the default: it only hides for someone who turns that on
const useTopBarStays = () => useSyncExternalStore(onTopBar, readTopBar, stayOnServer) === "stay";

// Down the page by more than the bar's height: hidden while scrolling down, back on the first scroll
// up (with the glow). Never hidden at the top, or while anything in the bar has focus (search, the
// bell, the menu) or the pointer is on it. stay: never hidden.
function useHideOnScroll(stay: boolean) {
  const ref = useRef<HTMLElement>(null);
  const [hidden, setHidden] = useState(false);
  const [glow, setGlow] = useState(0);
  useEffect(() => {
    if (stay) return;
    let last = window.scrollY;
    let frame = 0;
    const show = () =>
      setHidden((h) => {
        if (h) setGlow((g) => g + 1);
        return false;
      });
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const y = window.scrollY;
        const busy = ref.current?.matches(":focus-within, :hover");
        if (y < 100 || busy || y < last - 4) show();
        else if (y > last + 4) setHidden(true);
        last = y;
      });
    };
    const header = ref.current;
    window.addEventListener("scroll", onScroll, { passive: true });
    header?.addEventListener("focusin", show);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      header?.removeEventListener("focusin", show);
    };
  }, [stay]);
  return { ref, hidden: hidden && !stay, glow };
}

type Option = { kind: "task"; task: SearchTask } | { kind: "more" } | { kind: "person"; person: Person } | { kind: "everywhere" };

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// "In progress · Tomorrow · from Meera", or "to Ravi +1" on a task you gave. A first name, or the
// full name when two of the people share it.
function taskLine(t: SearchTask, meId: string, people: Person[]) {
  const name = (p: Person) =>
    people.some((o) => o.id !== p.id && firstName(o.full_name) === firstName(p.full_name)) ? p.full_name : firstName(p.full_name);
  const others = t.assignees.filter((a) => a.id !== meId);
  const who =
    t.created_by.id !== meId
      ? `from ${name(t.created_by)}`
      : others.length
        ? `to ${name(others[0])}${others.length > 1 ? ` +${others.length - 1}` : ""}`
        : "";
  return [STATUS[t.status].label, t.status !== "done" && t.due_date && dueLabel(t.due_date), who].filter(Boolean).join(" · ");
}

// Quick-find over every task you can see (any tab, Done and archived too) and the people you work
// with. Picking a task opens it; picking a person shows their work. Desktop: a combobox with the
// results in a popover. Phones: a search icon opening a full-screen search.
// On a page that narrows (narrow), typing narrows the page instead, and the one choice under the box is
// "Search all tasks and people", which turns the box back into quick-find until it is cleared.
function QuickFind({
  meId,
  data,
  narrow,
  onTask,
  onPerson,
}: {
  meId: string;
  data?: SearchData;
  narrow?: Narrow;
  onTask: (id: string) => void;
  onPerson: (id: string) => void;
}) {
  const id = useId();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false); // desktop results
  const [sheet, setSheet] = useState(false); // the phone search
  const [active, setActive] = useState(-1);
  const [all, setAll] = useState(false); // past "Show all N tasks"
  const [loaded, setLoaded] = useState<SearchData | null>(null);
  const [loading, setLoading] = useState<"no" | "yes" | "failed">("no");
  const [everywhere, setEverywhere] = useState(false); // on a page that narrows: searching all instead
  const box = useRef<HTMLInputElement>(null);
  const sheetBox = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const keep = useRef(false); // the phone search closes with the page still narrowed

  const paging = !!narrow && !everywhere;
  const value = paging ? narrow.value : q;
  const text = value.trim();
  const source = data ?? loaded;
  const found = source && !paging ? search(source.tasks, source.people, text) : { tasks: [], people: [], snippets: new Map<string, string>() };
  const tasks = all ? found.tasks : found.tasks.slice(0, 6);
  const more = found.tasks.length - tasks.length;
  const people = found.people.slice(0, 4);
  const options: Option[] = paging
    ? text
      ? [{ kind: "everywhere" }]
      : []
    : [
        ...tasks.map((task) => ({ kind: "task" as const, task })),
        ...(more ? [{ kind: "more" as const }] : []),
        ...people.map((person) => ({ kind: "person" as const, person })),
      ];
  const shown = !!text && (sheet || open);
  const here = narrow && (narrow.found ? `${count(narrow.found, ...narrow.noun)} here` : `No ${narrow.noun[1]} here match “${text}”.`);
  const status = !text
    ? ""
    : paging
      ? here!
      : !source
        ? loading === "failed"
          ? "Couldn’t load search."
          : ""
        : options.length
          ? [found.tasks.length && count(found.tasks.length, "task"), people.length && count(people.length, "person", "people")].filter(Boolean).join(", ")
          : `No tasks or people match “${text}”.`;

  // Pages without the task list fetch it the first time search is used.
  function load() {
    if (data || loaded || loading === "yes") return;
    setLoading("yes");
    searchData().then(
      (res) => {
        if (res.ok) setLoaded({ tasks: res.tasks, people: res.people });
        setLoading(res.ok ? "no" : "failed");
      },
      () => setLoading("failed"),
    );
  }

  function type(v: string) {
    if (paging) narrow.onChange(v);
    else {
      setQ(v);
      if (!v) setEverywhere(false); // cleared: back to narrowing the page
    }
    setOpen(true);
    setActive(-1);
    setAll(false);
    if (!v) (sheet ? sheetBox : box).current?.focus(); // the clear button goes with the text
  }

  function reset() {
    setQ("");
    setOpen(false);
    setActive(-1);
    setAll(false);
    setEverywhere(false);
  }

  // From narrowing the page to finding any task or person, with the same words; the page shows all again.
  function searchEverywhere() {
    setQ(value);
    narrow?.onChange("");
    setEverywhere(true);
    setActive(-1);
    setOpen(true);
    load();
  }

  function pick(o: Option) {
    if (o.kind === "everywhere") return searchEverywhere();
    if (o.kind === "more") return setAll(true); // the next task takes its place, still active
    // The phone search closes first, so focus goes back to its icon, and closing the task returns it there.
    dialog.current?.close();
    reset();
    if (o.kind === "task") onTask(o.task.id);
    else onPerson(o.person.id);
  }

  // Up and Down move through tasks then people and wrap; Enter picks (the first, if none is
  // active); Esc closes the results, then clears the text. On phones Esc closes the search.
  function onKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!shown) return setOpen(true);
      if (!options.length) return;
      const n = options.length;
      const next = e.key === "ArrowDown" ? (active + 1) % n : active <= 0 ? n - 1 : active - 1;
      setActive(next);
      document.getElementById(`${id}-${next}`)?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter") {
      e.preventDefault();
      // Narrowing the page: Enter keeps it, putting the list away (or, on a phone, the search).
      if (paging && active < 0) return sheet ? showHere() : setOpen(false);
      const o = shown && options[Math.max(active, 0)];
      if (o) pick(o);
    } else if (e.key === "Escape" && !sheet) {
      if (shown) setOpen(false);
      else if (paging) narrow.onChange("");
      else {
        setQ("");
        setEverywhere(false);
      }
    }
  }

  // The icon takes focus first (Safari doesn't focus a tapped button), so closing the search, and
  // then any task opened from it, puts focus back there. The page behind stays put: locked on
  // <body>, so it never undoes the open task's lock on <html>.
  function openSheet(icon: HTMLElement) {
    icon.focus();
    setSheet(true);
    document.body.style.overflow = "hidden";
    dialog.current?.showModal();
    sheetBox.current?.focus(); // in the same tap, so iPhones raise the keyboard
    if (!paging) load();
  }

  // The phone search closes on the narrowed page; Cancel instead shows it all again.
  function showHere() {
    keep.current = true;
    dialog.current?.close();
  }

  const label = paging ? (narrow.placeholder ?? `Search ${narrow.noun[1]}`) : "Search tasks and people";
  const combo = {
    role: "combobox",
    "aria-label": label,
    "aria-autocomplete": "list" as const,
    "aria-expanded": shown,
    "aria-controls": `${id}-list`,
    "aria-activedescendant": shown && options[active] ? `${id}-${active}` : undefined,
    placeholder: label,
    autoComplete: "off",
    spellCheck: false,
    enterKeyHint: "search" as const,
    onKeyDown: onKey,
  };

  const everywhereRow = (
    <Choice id={`${id}-0`} active={active === 0} onPick={searchEverywhere}>
      <Search className="size-4 shrink-0 text-ink-2" strokeWidth={1.5} aria-hidden />
      <span className="min-w-0 flex-1 truncate text-15 text-ink">Search all tasks and people for “{text}”</span>
    </Choice>
  );
  const results = paging ? (
    <div className="flex flex-col gap-1">
      <p className="px-3 pb-1 pt-1.5 text-13 text-ink-2">{here}</p>
      <ul id={`${id}-list`} role="listbox" aria-label="Search">
        {everywhereRow}
      </ul>
    </div>
  ) : !source ? (
    loading === "failed" ? (
      <div className="flex items-center justify-between gap-3 px-3 py-2">
        <p className="text-14 text-ink">Couldn’t load search.</p>
        <button type="button" onClick={load} className={cn(button.secondary, "h-9 px-4 text-14")}>
          Try again
        </button>
      </div>
    ) : (
      <p className="px-3 py-3 text-14 text-ink-2">Loading…</p>
    )
  ) : options.length ? (
    <div id={`${id}-list`} role="listbox" aria-label="Tasks and people" className="flex flex-col gap-1">
      {tasks.length > 0 && (
        <ul role="group" aria-labelledby={`${id}-tasks`}>
          <li role="presentation" id={`${id}-tasks`} className="px-3 pb-1 pt-1.5 text-12 text-ink-2">
            Tasks
          </li>
          {tasks.map((t, i) => {
            // Found only in its description: the words around the match say why it's here.
            const snip = found.snippets.get(t.id);
            return (
              <Choice key={t.id} id={`${id}-${i}`} active={active === i} onPick={() => pick(options[i])}>
                <PriorityDot priority={t.priority} />
                <span className="min-w-0 flex-1">
                  <span className={cn("block truncate text-15", t.status === "done" ? "text-ink-2" : "text-ink")}>{t.title}</span>
                  <span className={cn("block truncate text-13", !snip && isOverdue(t) ? "text-pink-label" : "text-ink-2")}>
                    {snip ?? taskLine(t, meId, source.people)}
                  </span>
                </span>
              </Choice>
            );
          })}
          {more > 0 && (
            <Choice id={`${id}-${tasks.length}`} active={active === tasks.length} onPick={() => setAll(true)}>
              <span className="pl-6 text-14 text-ink">Show all {found.tasks.length} tasks</span>
            </Choice>
          )}
        </ul>
      )}
      {people.length > 0 && (
        <ul role="group" aria-labelledby={`${id}-people`}>
          <li role="presentation" id={`${id}-people`} className="px-3 pb-1 pt-1.5 text-12 text-ink-2">
            People
          </li>
          {people.map((p, i) => {
            const busy = source.tasks.filter((t) => t.status !== "done" && isOn(t, p.id)).length;
            const n = tasks.length + (more ? 1 : 0) + i;
            return (
              <Choice key={p.id} id={`${id}-${n}`} active={active === n} onPick={() => pick(options[n])}>
                <Avatar person={p} size={28} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-15 text-ink">{p.full_name}</span>
                  <span className="block text-13 text-ink-2">
                    {onLeave(p) && `On leave till ${untilLabel(p.away_until!)} · `}
                    {busy ? count(busy, "open task") : "No open tasks you can see"}
                  </span>
                </span>
              </Choice>
            );
          })}
        </ul>
      )}
    </div>
  ) : (
    <p className="px-3 py-3 text-14 text-ink-2">No tasks or people match “{text}”.</p>
  );

  return (
    <>
      <div role="search" className="relative min-w-0 max-w-[480px] flex-1 max-sm:hidden sm:ml-3">
        <SearchPill
          {...combo}
          ref={box}
          value={value}
          onChange={type}
          onFocus={() => {
            setOpen(true);
            if (!paging) load();
          }}
          onClick={() => setOpen(true)}
          className="w-full"
        />
        <Popover open={shown && !sheet} onClose={() => setOpen(false)} align="left" className="w-full min-w-[min(400px,calc(100vw-32px))]">
          <div className="max-h-[min(60vh,480px)] overflow-y-auto">{results}</div>
        </Popover>
        <p aria-live="polite" className="sr-only">
          {sheet ? "" : status}
        </p>
      </div>

      <IconButton label="Search" aria-haspopup="dialog" onClick={(e) => openSheet(e.currentTarget)} className="-mr-1 ml-auto sm:hidden">
        <Search className="size-[18px]" strokeWidth={1.5} />
      </IconButton>
      {/* A modal dialog: it covers the page (opaque), keeps focus inside and closes on Esc. */}
      <dialog
        ref={dialog}
        aria-label="Search"
        onClose={() => {
          setSheet(false);
          if (paging && !keep.current) narrow.onChange("");
          keep.current = false;
          reset();
          document.body.style.overflow = "";
        }}
        className="inset-0 m-0 h-full max-h-none w-full max-w-none border-0 bg-frosted p-0 text-ink backdrop:bg-transparent"
      >
        <div className="flex h-full flex-col">
          <div role="search" className="flex items-center gap-2 px-3 pb-3 pt-[max(12px,env(safe-area-inset-top))]">
            <label className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-4 top-1/2 size-[18px] -translate-y-1/2 text-ink-2" strokeWidth={1.5} aria-hidden />
              <input {...combo} ref={sheetBox} type="text" value={value} onChange={(e) => type(e.target.value)} className={cn(field, "h-12 rounded-full pl-11")} />
            </label>
            <button type="button" onClick={() => dialog.current?.close()} className="press h-12 shrink-0 rounded-full px-3 text-15 text-ink">
              Cancel
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-[max(16px,env(safe-area-inset-bottom))]">
            {sheet &&
              (text ? (
                <div className="rounded-card bg-white p-2 shadow-solid">
                  {paging ? (
                    <ul id={`${id}-list`} role="listbox" aria-label="Search">
                      <Choice id={`${id}-here`} active={false} onPick={showHere}>
                        <span className="min-w-0 flex-1 text-15 text-ink">{narrow.found ? `Show ${here}` : here}</span>
                      </Choice>
                      {everywhereRow}
                    </ul>
                  ) : (
                    results
                  )}
                </div>
              ) : (
                <p className="px-3 py-2 text-14 text-ink-2">
                  {paging ? `Type to narrow the ${narrow.noun[1]} on this page.` : "Find tasks by title, tag or description, and people by name."}
                </p>
              ))}
          </div>
          <p aria-live="polite" className="sr-only">
            {sheet ? status : ""}
          </p>
        </div>
      </dialog>
    </>
  );
}

// One search result. Focus stays in the box: the box points at the active one.
function Choice({ id, active, onPick, children }: { id: string; active: boolean; onPick: () => void; children: ReactNode }) {
  return (
    <li
      id={id}
      role="option"
      aria-selected={active}
      onMouseDown={(e) => e.preventDefault()} // keeps focus in the box
      onClick={onPick}
      className={cn("flex min-h-11 cursor-pointer items-center gap-3 rounded-field px-3 py-2", active ? "bg-field" : "hover:bg-field")}
    >
      {children}
    </li>
  );
}

// What a bell row says. The task's title stands out; a reopen's reason follows as a quote. A chat row
// whose newest line is a change someone made ("Anil changed the status to To do") is an update, not a
// message: activity, from my_notifications.
function describe(n: Notification & { activity?: boolean }, ownerId: string | undefined) {
  const who = !n.actor ? "Someone" : n.actor.id === ownerId ? <>{n.actor.full_name} <OwnerBadge /></> : firstName(n.actor.full_name);
  const title = <span className="font-medium">{n.task.title}</span>;
  switch (n.kind) {
    case "assigned":
      return <>{who} assigned you {title}</>;
    case "mention":
      return <>{who} mentioned you in {title}</>;
    case "message":
      return n.activity ? (
        <>{n.count > 1 ? `${n.count} new updates` : "New update"} on {title}</>
      ) : (
        <>{n.count > 1 ? `${n.count} new messages` : "New message"} in {title}</>
      );
    case "due_soon":
      return <>{title} is due tomorrow</>;
    case "update_asked":
      return <>{who} asked for an update on {title}</>;
    case "reopened":
      return n.back ? <>{who} sent {title} back</> : <>{who} reopened {title}</>;
    case "review":
      return <>{who} sent {title} for review</>;
    case "approved":
      return <>{who} approved {title}</>;
    case "finished":
      return <>{who} finished {title}</>;
    case "team_task": // to someone of yours, by someone they don't report to (preview: their name)
      return <>{who} assigned {firstName(n.preview ?? "") || "someone"} {title}</>;
    case "over_time":
      return <>{who} went over the planned time on {title}</>;
    case "due_in_2_days":
      return <>{title} is due in 2 days</>;
    case "overdue":
      return <>{title} is overdue</>;
    case "extended":
      return <>{who} extended {title}</>;
    case "handed_over":
      return <>{who} moved {title} to someone else</>;
    case "timer_capped":
      return <>Your timer on {title} stopped at the 24-hour limit. Check your time.</>;
    case "binned": // the owner put a task you created in the bin
      return <>{who} moved {title} to the bin</>;
  }
}

const NONE: BellData = { items: [], unread: 0 };
// What says something new arrived: a new newest row, a chat row counting up, or the unread count moving.
const mark = (b: BellData) => `${b.unread}:${b.items[0]?.id}:${b.items[0]?.count}:${b.items[0]?.created_at}`;

// The bell: live (a new row reloads it, as does opening it), Today and Earlier, tap to open the
// task (marked read at once), Mark all read. A popover from 640px; on phones a full-screen sheet.
// first: as the page loaded it (null: it couldn't). onLive: something new arrived.
function Bell({
  meId,
  ownerId,
  first,
  onOpenTask,
  onLive,
}: {
  meId: string;
  ownerId: string | undefined;
  first: BellData | null;
  onOpenTask: (taskId: string, chat?: boolean, mention?: boolean) => void;
  onLive?: () => void;
}) {
  const router = useRouter();
  const [bell, setBell] = useState(first ?? NONE);
  const [failed, setFailed] = useState(!first);
  const [loaded, setLoaded] = useState(first); // a page refresh brings a newer one
  if (first !== loaded) {
    setLoaded(first);
    if (first) {
      setBell(first);
      setFailed(false);
    }
  }
  const [open, setOpen] = useState(false); // the popover
  const [sheet, setSheet] = useState(false); // the phone's sheet
  const [error, setError] = useState("");
  const button = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const sheetHeading = useRef<HTMLHeadingElement>(null);
  const asks = useRef(0); // only the latest reload's answer counts
  const last = useRef(mark(bell));
  useEffect(() => {
    last.current = mark(bell);
  }, [bell]);

  // Read aloud, politely, when the unread count goes up.
  const [heard, setHeard] = useState(bell.unread);
  const [said, setSaid] = useState("");
  if (bell.unread !== heard) {
    setHeard(bell.unread);
    setSaid(bell.unread > heard ? `${bell.unread} unread ${bell.unread === 1 ? "notification" : "notifications"}` : ""); // cleared, so the same count is said again
  }

  async function reload() {
    const n = ++asks.current;
    const fresh = await loadBell();
    if (n !== asks.current) return;
    setFailed(!fresh);
    if (!fresh) return;
    const news = mark(fresh) !== last.current;
    setBell(fresh);
    if (news) onLive?.();
  }
  useEffect(catchInstall, []); // Chrome's one-time install offer, kept for Profile's Install button
  const onFeed = useEffectEvent(() => void reload());
  useEffect(() => subscribeNotifications(meId, () => onFeed()), [meId]);

  // A clicked pop-up (public/sw.js) opens its task here, as tapping its row would, and the worker
  // can ask what's open here (no pop-up for the chat you're reading). Once a visit, this device's
  // pop-ups stay set up (where they're on).
  const onPopup = useEffectEvent((task: string, chat: boolean, mention: boolean) => {
    setOpen(false);
    dialog.current?.close();
    onOpenTask(task, chat, mention);
  });
  useEffect(() => {
    void keepPush().catch(() => {});
    if (!("serviceWorker" in navigator)) return;
    const sw = navigator.serviceWorker;
    const on = (e: MessageEvent) => {
      if (e.data?.type === "inloop-where") e.ports[0]?.postMessage(location.href); // what's open here, for public/sw.js
      else if (e.data?.type === "inloop-open" && typeof e.data.task === "string") onPopup(e.data.task, !!e.data.chat, !!e.data.mention);
      else if (e.data?.type === "inloop-bell") onFeed(); // a pop-up's "Mark as read": the bell catches up now
    };
    sw.addEventListener("message", on);
    sw.startMessages();
    return () => sw.removeEventListener("message", on);
  }, []);

  const unread = bell.unread;
  const read = (b: BellData, id?: string): BellData => {
    const now = new Date().toISOString();
    const items = b.items.map((n) => (!n.read_at && (!id || n.id === id) ? { ...n, read_at: now } : n));
    return { items, unread: id ? b.unread - (b.items.some((n) => n.id === id && !n.read_at) ? 1 : 0) : 0 };
  };

  function show(el: HTMLElement) {
    setError("");
    void reload();
    if (matchMedia("(min-width: 640px)").matches) return setOpen((o) => !o);
    el.focus();
    setSheet(true);
    document.body.style.overflow = "hidden";
    dialog.current?.showModal();
  }

  // The row's task opens (its chat for chat things); the bell closes first and keeps focus. A handover
  // row opens nothing: the task has left this person's side.
  function pick(id: string) {
    const n = bell.items.find((x) => x.id === id);
    if (!n) return;
    if (!n.read_at) {
      setBell((b) => read(b, n.id));
      asks.current++; // a reload already on its way would bring it back as unread
      void readNotifications({ id: n.id }).then((res) => void (res.ok || reload())); // opening a chat clears the task's rows too
    }
    if (n.kind === "handed_over") return;
    setOpen(false);
    dialog.current?.close();
    button.current?.focus();
    // A task in the bin opens where it can be brought back.
    if (n.kind === "binned") return router.push("/bin");
    onOpenTask(n.task.id, IN_CHAT.includes(n.kind), n.kind === "mention");
  }

  async function readAll(focus: HTMLElement | null) {
    const upTo = bell.items[0]?.created_at; // the database's own time string
    if (!upTo) return;
    setBell((b) => read(b));
    asks.current++;
    setError("");
    focus?.focus(); // the button goes away
    const res = await readNotifications({ upTo });
    if (!res.ok) {
      setError("Couldn’t mark them read. Try again.");
      void reload();
    }
  }

  const list = <BellList bell={bell} ownerId={ownerId} failed={failed} error={error} onPick={pick} onRetry={() => void reload()} />;

  // place: where the button is, so focus goes to that heading once it's gone.
  const readAllButton = (place: "popover" | "sheet") =>
    unread > 0 && (
      <button type="button" onClick={() => void readAll((place === "sheet" ? sheetHeading : heading).current)} className="press min-h-9 rounded-full px-3 text-13 text-ink hover:bg-white/70">
        Mark all read
      </button>
    );

  return (
    <div className="relative">
      <IconButton
        ref={button}
        label={unread ? `Notifications, ${unread} unread` : "Notifications"}
        aria-expanded={open || sheet}
        onClick={(e) => show(e.currentTarget)}
      >
        <BellIcon className="size-[18px]" strokeWidth={1.5} />
      </IconButton>
      {/* Red, so unread notifications stand out (white on pink-label is about 7:1). */}
      {unread > 0 && (
        <span
          aria-hidden
          className="pointer-events-none absolute -right-1 -top-1 grid h-5 min-w-5 place-items-center rounded-full bg-pink-label px-1 text-11 text-white ring-2 ring-white"
        >
          {unread > 9 ? "9+" : unread}
        </span>
      )}
      <p aria-live="polite" className="sr-only">
        {said}
      </p>
      <Popover open={open} onClose={() => setOpen(false)} className="w-[360px]">
        <div className="flex min-h-11 items-center justify-between pb-1 pl-3">
          <h2 ref={heading} tabIndex={-1} className="text-15 font-medium outline-none">
            Notifications
          </h2>
          {readAllButton("popover")}
        </div>
        <PushAsk />
        {/* The bottom edge fades, so rows further down show there are more; the padding lets the last one clear it. */}
        <div className="max-h-[min(60vh,480px)] overflow-y-auto pb-4 [mask-image:linear-gradient(to_bottom,black_calc(100%_-_16px),transparent)]">
          {list}
        </div>
      </Popover>
      {/* Phones: an opaque full-screen sheet that keeps focus inside and closes on Esc. */}
      <dialog
        ref={dialog}
        aria-labelledby="bell-sheet-title"
        onClose={() => {
          setSheet(false);
          document.body.style.overflow = "";
        }}
        className="inset-0 m-0 h-full max-h-none w-full max-w-none border-0 bg-frosted p-0 text-ink backdrop:bg-transparent"
      >
        <div className="flex h-full flex-col">
          <div className="flex items-center gap-2 px-4 pb-2 pt-[max(16px,env(safe-area-inset-top))]">
            <h2 id="bell-sheet-title" ref={sheetHeading} tabIndex={-1} className="flex-1 text-18 font-medium outline-none">
              Notifications
            </h2>
            {readAllButton("sheet")}
            <button type="button" onClick={() => dialog.current?.close()} className="press h-11 rounded-full px-3 text-15 text-ink">
              Done
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-[max(16px,env(safe-area-inset-bottom))]">
            {sheet && <PushAsk />}
            {sheet && <div className="rounded-card bg-white p-2 shadow-solid">{list}</div>}
          </div>
        </div>
      </dialog>
    </div>
  );
}

// The bell's one-time ask: pop-ups on this device. Gone once answered either way; Profile keeps the
// switch. Browsers only ask after a click, so Inlooop can't ask by itself.
const ASKED = "inloop-push-asked";
function PushAsk() {
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    void pushState().then((s) => {
      let asked = false;
      try {
        asked = !!localStorage.getItem(ASKED);
      } catch {
        // storage blocked: ask
      }
      if (live) setShow(s === "off" && !asked);
    });
    return () => {
      live = false;
    };
  }, []);
  if (!show) return null;
  const done = () => {
    try {
      localStorage.setItem(ASKED, "1");
    } catch {
      // storage blocked: it asks again next time
    }
    setShow(false);
  };
  async function turnOn() {
    setBusy(true);
    setError("");
    const err = await turnOnPush();
    setBusy(false);
    if (err) setError(err);
    else done();
  }
  return (
    <div className="mx-1 mb-2 flex flex-col gap-2 rounded-field bg-field p-3">
      <p className="text-14 text-ink">Get a pop-up on this device when something new comes in, even with Inlooop in the background.</p>
      {error && (
        <p role="alert" className="text-13 text-pink-label">
          {error}
        </p>
      )}
      <div className="flex items-center gap-2">
        <button type="button" disabled={busy} onClick={() => void turnOn()} className={cn(button.primary, "h-9 px-4 text-13")}>
          {busy ? "Turning on…" : "Turn on"}
        </button>
        <button type="button" onClick={done} className="press h-9 rounded-full px-3 text-13 text-ink hover:bg-white/70">
          Not now
        </button>
      </div>
    </div>
  );
}

// The bell's rows in Today and Earlier, or why there are none.
function BellList({
  bell,
  ownerId,
  failed,
  error,
  onPick,
  onRetry,
}: {
  bell: BellData;
  ownerId: string | undefined;
  failed: boolean;
  error: string;
  onPick: (id: string) => void;
  onRetry: () => void;
}) {
  const day = today();
  const groups = [
    { name: "Today", items: bell.items.filter((n) => dayOf(n.created_at) === day) },
    { name: "Earlier", items: bell.items.filter((n) => dayOf(n.created_at) !== day) },
  ].filter((g) => g.items.length);
  return (
    <>
      {error && (
        <p role="alert" className="px-3 pb-1 text-13 text-pink-label">
          {error}
        </p>
      )}
      {failed && !bell.items.length ? (
        <p className="px-3 py-6 text-center text-14 text-ink-2">
          Couldn’t load notifications.{" "}
          <button type="button" onClick={onRetry} className="text-ink underline underline-offset-2">
            Try again
          </button>
        </p>
      ) : groups.length ? (
        groups.map((g) => (
          <section key={g.name} aria-label={g.name}>
            <p aria-hidden className="px-3 pb-1 pt-2 text-12 text-ink-2">
              {g.name}
            </p>
            <ul>
              {g.items.map((n) => (
                <li key={n.id}>
                  <button type="button" onClick={() => onPick(n.id)} className={cn(menuItem, "min-h-11 items-start")}>
                    {n.actor ? (
                      <Avatar person={n.actor} size={32} />
                    ) : (
                      // A reminder (or a timer that stopped by itself): pink once the task is late.
                      <span
                        className={cn(
                          "grid size-8 shrink-0 place-items-center rounded-full",
                          n.kind === "overdue" ? "bg-pink-tint text-pink-strong" : "bg-yellow-tint text-yellow-strong",
                        )}
                      >
                        {n.kind === "timer_capped" ? (
                          <Timer className="size-4" strokeWidth={1.5} aria-hidden />
                        ) : (
                          <CalendarDays className="size-4" strokeWidth={1.5} aria-hidden />
                        )}
                      </span>
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block text-14">{describe(n, ownerId)}</span>
                      {n.preview && (
                        <span className="line-clamp-2 text-13 text-ink-2">{n.kind === "reopened" ? `“${n.preview}”` : n.preview}</span>
                      )}
                      <span className="mt-0.5 block text-12 text-ink-2">{stamp(n.created_at)}</span>
                    </span>
                    {!n.read_at && (
                      <>
                        <span aria-hidden className="mt-2 size-2 shrink-0 rounded-full bg-ink" />
                        <span className="sr-only">Unread.</span>
                      </>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))
      ) : (
        <p className="px-3 py-6 text-center text-14 text-ink-2">You’re all caught up.</p>
      )}
    </>
  );
}

function AccountMenu({ me }: { me: Me }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button
        type="button"
        aria-label="Account"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="press rounded-full"
      >
        <Avatar person={me} size={40} className="text-13" />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} className="w-64">
        <div className="px-3 pb-2 pt-1.5">
          <p className="text-15 font-medium">{me.full_name}</p>
          <p className="truncate text-13 text-ink-2">{me.email}</p>
          <p className="text-13 text-ink-2">{ROLE[me.role]}</p>
        </div>
        <Link href="/profile" className={menuItem}>
          <UserRound className="size-[18px]" strokeWidth={1.5} aria-hidden />
          Profile
        </Link>
        {me.role === "top_management" && (
          <Link href="/team" className={menuItem}>
            <Users className="size-[18px]" strokeWidth={1.5} aria-hidden />
            Team
          </Link>
        )}
        {me.role !== "employee" && (
          <>
            {/* With the deadlines on the home page (Profile › Accessibility), their Open Deadlines is the way there. */}
            {!me.features.home_deadlines && (
              <Link href="/deadlines" className={menuItem}>
                <CalendarClock className="size-[18px]" strokeWidth={1.5} aria-hidden />
                Deadlines
              </Link>
            )}
            <Link href="/kpi" className={menuItem}>
              <ChartColumn className="size-[18px]" strokeWidth={1.5} aria-hidden />
              KPI
            </Link>
          </>
        )}
        <Link href="/bin" className={menuItem}>
          <Trash2 className="size-[18px]" strokeWidth={1.5} aria-hidden />
          Bin
        </Link>
        <button
          type="button"
          onClick={async () => {
            await forgetPush(); // this device stops getting their pop-ups
            await signOut();
            window.location.replace("/login"); // a full load, so nothing of this session stays in memory
          }}
          className={menuItem}
        >
          <LogOut className="size-[18px]" strokeWidth={1.5} aria-hidden />
          Sign out
        </button>
      </Popover>
    </div>
  );
}
