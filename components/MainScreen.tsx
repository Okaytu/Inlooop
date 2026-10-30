"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import { Plus, X } from "lucide-react";
import { useCallback, useDeferredValue, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import {
  acknowledge,
  askUpdate,
  changeStatus,
  deleteTaskMessage,
  editTaskMessage,
  loadThread,
  markRead,
  moveToBin,
  reopen,
  restore,
  saveTask,
  saw,
  sendTaskMessage,
  star,
  undoMove,
} from "@/app/(app)/actions";
import { prepareUploads } from "@/app/(app)/tasks/new/actions";
import { dropUnsent, keepUnsent, keptUnsent } from "@/lib/chat";
import { putFile, removeUnsentFiles } from "@/lib/data/browser";
import { subscribeTask } from "@/lib/data/realtime";
import { reachable } from "@/lib/connection";
import type { Attachment, Me, Member, Message, Bell, Person, Result, Status, Task, Thread } from "@/lib/types";
import { dayGroups, filtersIn, goesToReview, gotItPending, LIST_KEYS, listQuery, NO_FILTERS, peopleIn, tileCounts, visibleTasks, type Ctx, type Filters, type Tab } from "@/lib/tasks";
import { addDays, cn, daysBetween, firstName, formatDay, isVoice, longDay, today } from "@/lib/utils";
import { ChatPanel, PhotoViewer, unreadIn, type Draft } from "./Chat";
import { ExtendDialog } from "./ExtendDialog";
import { FiltersBar } from "./Filters";
import { HomeDeadlines } from "./HomeDeadlines";
import { SummaryTiles } from "./SummaryTiles";
import { TaskCard } from "./TaskCard";
import { TaskSidebar } from "./TaskSidebar";
import { TaskBoard } from "./TaskBoard";
import { TaskCalendar } from "./TaskCalendar";
import { TaskTable } from "./TaskTable";
import { TopBar } from "./TopBar";
import { BackCrumb, button, DateField, ErrorText, field, IconButton, labelText, LoadingScreen, rememberTasksUrl, Steady, Tabs } from "./ui";

const EMPTY_THREAD: Thread = { messages: [], attachments: [], reads: [], my_read_at: null, time: [] };
// The chat as the task's details show it (Activity, the Chat bar): with your own changes it hasn't
// got yet at the end (see notes).
const withNotes = (t: Thread | undefined, notes: { m: Message }[] = []) =>
  !t ? EMPTY_THREAD : notes.length ? { ...t, messages: [...t.messages, ...notes.map((n) => n.m)] } : t;
// How many times the chat says someone did this (an activity line's words).
const linesOf = (t: Thread | undefined, by: string, body: string) =>
  t?.messages.filter((m) => m.kind === "activity" && m.sender.id === by && m.body === body).length ?? 0;

const list = { hidden: {}, show: { transition: { staggerChildren: 0.04 } } };
const OFFLINE = "Couldn’t reach the server. Check your connection and try again.";
const LATER = "To move the due date later, use Extend and say why."; // the database's refusal (D1)
const CHANGED = "This task was changed elsewhere, so your change wasn’t saved. Check it and try again.";
const TAB_NAME: Record<Tab, string> = { to_me: "Assigned to me", by_me: "Assigned by me", team: "My team" };

// What a refused change compares, to tell "it changed elsewhere" (another tab, device or person)
// from a plain no.
const facts = (t: Task) => JSON.stringify([t.status, t.priority, t.start_date, t.due_date, t.title, t.assignees.map((a) => a.id)]);

// The lines the database writes in a task's chat for a change (supabase task_activity and
// assignee_activity), word for word: your own show in Activity before the chat reloads.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// gave: you gave the task (out of review it is then "approved this task" or "sent this back"; else "marked this
// done" or "took this back from review").
const statusLine = (from: Status, to: Status, gave: boolean) =>
  to === "in_review"
    ? "sent this for review"
    : to === "done"
      ? from === "in_review" && gave
        ? "approved this task"
        : "marked this done"
      : from === "in_review"
        ? gave
          ? "sent this back"
          : "took this back from review"
        : from === "done"
          ? "reopened this task"
          : `changed the status to ${to === "todo" ? "To do" : "In progress"}`;
const dayMonth = (day: string) => `${Number(day.slice(8))} ${MONTHS[Number(day.slice(5, 7)) - 1]}`; // 'FMDD Mon'
const dueLine = (due: string | null) => (due ? `changed the due date to ${dayMonth(due)}` : "removed the due date");

export type View = "table" | "board" | "calendar";

// Whether the screen is at least md (768px) wide, once the app is awake; null before that (the server's
// page and hydration), when both the table and the phone cards are drawn and CSS shows the right one.
// After that only the one on screen is drawn, so a tab switch doesn't also build the hidden one.
const wideQuery = () => matchMedia("(min-width: 768px)");
function useWide() {
  return useSyncExternalStore<boolean | null>(
    (changed) => {
      const q = wideQuery();
      q.addEventListener("change", changed);
      return () => q.removeEventListener("change", changed);
    },
    () => wideQuery().matches,
    () => null,
  );
}
// The latest pick in this tab. Back/Forward replays Next's cached page, whose initialView
// predates the pick; this keeps the pick. Set only in the click handler, so hydration is safe.
let picked: View | null = null;
let folded: boolean | null = null; // the home-page deadlines opened or closed, kept the same way
// The tab and filters you left, kept the same way (set after render), so coming back from Profile,
// Team or the Bin to a plain address shows the list as you left it. A reload keeps what the address says.
let keptTab: Tab | null = null;
let keptFilters: Filters | null = null;
// Unsent messages with their drafts and stored files (`local` below) outlive a visit to another
// page (the text ones a reload too, from storage). Per person: a sign-in after an expired session
// doesn't reload the page.
type Stored = { name: string; path: string; type: string; size: number };
const unsentBy = new Map<string, { local: Record<string, Message[]>; drafts: Map<string, Draft>; stored: Map<File, Stored> }>();

type Toast = { text: string; action?: { label: string; run: () => void } };

// Whether the app has woken (hydrated): false while the server's HTML is all there is, then true.
const noResubscribe = () => () => {};

// The panel's layers live in the address, ?task=id and then &chat=1, so links, reloads and the
// phone's Back work. Closing steps Back only when the entries really below are those layers: read
// from the Navigation API, or without it (Safari before 26.2) from `trail`, the addresses this
// page pushed itself since the last Back or Forward it didn't start. Not a count in history.state:
// Next 16.4.2 drops custom keys from the entry after every server action that revalidates.
type Nav = { currentEntry: NavigationHistoryEntry | null; entries(): NavigationHistoryEntry[] };
const trail: string[] = [];
let ownPops = 0; // our own history.go calls whose popstate is still to come
// An address with its query in one order, so the same place always compares equal.
const path = (url: string) => {
  const u = new URL(url, location.href);
  u.searchParams.sort();
  return u.pathname + u.search;
};
const below = (n: number) => {
  const nav = (window as Window & { navigation?: Nav }).navigation;
  const i = nav?.currentEntry?.index ?? -1;
  // An earlier page load in this tab isn't ours to step back to: going there would reload the page.
  const urls = nav && i >= 0 ? nav.entries().slice(0, i).map((e) => (e.url && e.sameDocument ? path(e.url) : "")) : trail;
  return urls.slice(-n).reverse(); // nearest first
};
// The address as this page last set it or saw it change (Back, Forward, a link): the panel and the
// list follow it at once. Next's copy (useSearchParams) moves only when its router commits, which
// anything else in flight holds back (a refresh, a server action, a checklist save, a Back still
// loading the page), and a tap on a task did nothing for seconds, or after a lost connection at all.
let addr = new URLSearchParams();
let follow: (p: URLSearchParams) => void = () => {}; // the page's setter while it's on screen
const moved = (url: string) => {
  addr = new URL(url, location.href).searchParams;
  follow(addr);
};
// Always state null: Next keeps useSearchParams in step only for a fresh state object.
const pushUrl = (url: string) => {
  trail.push(path(location.href));
  history.pushState(null, "", url);
  moved(url);
};
const replaceUrl = (url: string) => {
  history.replaceState(null, "", url);
  moved(url);
};
// This address with some of its query changed (null drops one): what isn't named stays.
const place = (set: Record<string, string | null>) => {
  const q = new URLSearchParams(addr);
  for (const [k, v] of Object.entries(set)) {
    if (v === null) q.delete(k);
    else q.set(k, v);
  }
  const s = q.toString();
  return s ? `/?${s}` : "/";
};
// Where a task opened from a KPI page or Deadlines goes on closing (?back=, a path on this site);
// anything else is ignored.
const backTo = () => {
  const b = addr.get("back");
  if (!b) return null;
  try {
    const u = new URL(b, location.origin);
    return u.origin === location.origin && /^\/(kpi\/|deadlines(\/|$))/.test(u.pathname) ? u.pathname + u.search : null;
  } catch {
    return null; // not an address at all
  }
};
// The list's tab and filters in the address (lib/tasks.ts listQuery). Replaced, not pushed: a filter
// isn't a step Back.
const showList = (t: Tab, f: Filters) => replaceUrl(place(listQuery(t, f)));
const stepBack = (n: number) => {
  trail.splice(-n);
  ownPops++;
  history.go(-n);
};

// The panel's two sheets, the task and its chat, share a surface and a slide.
const SURFACE = "bg-frosted shadow-glass lg:rounded-panel lg:bg-white/70 lg:bg-none lg:backdrop-blur-glass";
const SHEET = "absolute inset-0 flex flex-col overflow-hidden duration-300 ease-out motion-reduce:transition-none";

export function MainScreen({
  me,
  tasks: serverTasks,
  moreDone,
  bell,
  assignable,
  team,
  initialView,
  deadlinesOpen,
}: {
  me: Me;
  tasks: Task[];
  moreDone: boolean; // older finished tasks were left out of the list
  bell: Bell | null;
  assignable: Member[];
  team: string[]; // everyone below you (my_team)
  initialView: View;
  deadlinesOpen: boolean; // from its cookie, so the first paint has it right
}) {
  // The server's list with quick local changes laid over it, so taps feel instant. Every change
  // refreshes the list from the server, which then replaces the local copy. A refused change waits
  // for that fresh copy to say whether the task had changed elsewhere (see run).
  const [tasks, setTasks] = useState(serverTasks);
  const [fromServer, setFromServer] = useState(serverTasks);
  const [refused, setRefused] = useState<{ id: string; was: string; reason: string } | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  // Tasks binned here, until the server's own list agrees they are gone: a read sent before the
  // bin committed lands afterwards and would otherwise put the row back.
  const gone = useRef(new Set<string>());
  if (serverTasks !== fromServer) {
    setFromServer(serverTasks);
    for (const id of gone.current) if (!serverTasks.some((t) => t.id === id)) gone.current.delete(id);
    setTasks(gone.current.size ? serverTasks.filter((t) => !gone.current.has(t.id)) : serverTasks);
    if (refused) {
      const now = serverTasks.find((t) => t.id === refused.id);
      setRefused(null);
      setToast({ text: !now || facts(now) !== refused.was ? CHANGED : refused.reason });
    }
  }
  const [threads, setThreads] = useState<Record<string, Thread | undefined>>({});
  const [failed, setFailed] = useState<string | null>(null); // a task whose chat didn't load
  const [view, setView] = useState(() => picked ?? initialView);
  const [reopening, setReopening] = useState<Task | null>(null);
  // Extend: the task, the day picked for it ("" from the panel's button), and whether a calendar
  // drag moved its start date too.
  const [extending, setExtending] = useState<{ task: Task; due: string; moveStart: boolean } | null>(null);
  // The server paints the list before the browser has the app's code, and until then every tap
  // does nothing. False until hydration, which marks the page busy and fades it (see globals.css).
  const live = useSyncExternalStore(noResubscribe, () => true, () => false);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(t);
  }, [toast]);
  // A fresh copy slow to come: the refusal's own reason.
  useEffect(() => {
    if (!refused) return;
    const t = setTimeout(() => {
      setRefused(null);
      setToast({ text: refused.reason });
    }, 4000);
    return () => clearTimeout(t);
  }, [refused]);

  // Remembered in a cookie so the page renders in the right view straight away.
  const wide = useWide();
  const [dlOpen, setDlOpen] = useState(() => (folded === null ? deadlinesOpen : !folded));
  function toggleDeadlines() {
    folded = dlOpen;
    setDlOpen(!dlOpen);
    document.cookie = `inloop-deadlines=${dlOpen ? "closed" : "open"}; path=/; max-age=31536000; samesite=lax`;
  }

  function changeView(v: View) {
    picked = v;
    setView(v);
    document.cookie = `inloop-view=${v}; path=/; max-age=31536000; samesite=lax`;
  }

  // My team: the work of everyone below a manager, all the way down, or everyone's work for Top
  // Management. Employees don't get the tab.
  const ctx: Ctx = useMemo(
    () => ({ me: me.id, team: me.role === "top_management" ? "everyone" : new Set(team) }),
    [me.id, me.role, team],
  );
  // Everyone you may assign plus everyone on a task you can see, without you: search and the
  // Person filter offer the same people.
  const people = useMemo(() => peopleIn(tasks, assignable, me), [tasks, assignable, me]);

  // The address (see addr): the page's own the moment it changes it, and the real one whenever Next's
  // copy moves. Not Next's copy itself: it commits late when something else is in flight, so it can
  // bring back an address the page has since left (the Back from closing a chat, landing after a new
  // tap on the Chat card), which closed what was just opened. By the time this effect runs, the
  // browser's address is up to date, whether the move was stale or a real navigation (the logo).
  const router = useRouter();
  const nextParams = useSearchParams();
  const [params, setParams] = useState<URLSearchParams>(nextParams);
  useEffect(() => {
    if (location.pathname === "/" && path(location.href) !== path(`?${addr}`)) moved(location.href);
  }, [nextParams]);
  useLayoutEffect(() => {
    addr = params;
  }, [params]);
  // The open task and its chat live in the address: Back on other pages returns to it.
  useEffect(() => {
    const s = params.toString();
    rememberTasksUrl(s ? `/?${s}` : "/");
  }, [params]);

  // The tab and the filters live in the address too (?tab=, &person=, &status= and so on), so a
  // reload, a new tab or a link ("See their tasks") shows the same list. A person without a tab (the
  // search on another page) shows on the tab with most of their work; finished tasks gone from the
  // list don't count. The handlers read addr (see below), so two changes in one go both count.
  const tabs: Tab[] = me.role === "employee" ? ["to_me", "by_me"] : ["to_me", "by_me", "team"];
  const work = (t: Tab, id: string) => visibleTasks(tasks, t, ctx, { ...NO_FILTERS, person: id }).length;
  const best = (id: string) => tabs.reduce((a, b) => (work(b, id) > work(a, id) ? b : a));
  // A new copy only when they change, so opening a task (the address moves) doesn't redraw the list.
  const asked = filtersIn(params);
  const [filters, setFilters] = useState(asked);
  if (JSON.stringify(asked) !== JSON.stringify(filters)) setFilters(asked);
  const who = filters.person;
  const tab: Tab = tabs.find((t) => t === params.get("tab")) ?? (who ? best(who) : "to_me");
  useEffect(() => {
    keptTab = tab;
    keptFilters = filters;
  }, [tab, filters]);
  const filter = (f: Partial<Filters>) => showList(tab, { ...filtersIn(addr), ...f });
  const selectTab = (t: Tab) => showList(t, { ...filtersIn(addr), tile: null }); // the other filters stay
  // Picking a person in search shows their work on the tab with most of it, as search counts all of it.
  const pickPerson = (id: string) => showList(best(id), { ...filtersIn(addr), person: id, tile: null });

  // The active tag stays an option after its last task drops it, so the filter can still clear it.
  const tags = useMemo(
    () => [...new Set([...tasks.flatMap((t) => t.tags), ...(filters.tag ? [filters.tag] : [])])].sort((a, b) => a.localeCompare(b)),
    [tasks, filters.tag],
  );

  const selectedId = params.get("task");
  const [lastId, setLastId] = useState(selectedId); // keeps the panel filled while it slides away
  if (selectedId && selectedId !== lastId) setLastId(selectedId); // once the URL change has gone through
  const shown = tasks.find((t) => t.id === (selectedId ?? lastId)) ?? null;
  // The chat is for the people on the task and the owner, who write in it, and for whoever asked for an
  // update on it, who can read it.
  const isMember = (t: Task) => t.created_by.id === me.id || t.assignees.some((a) => a.id === me.id);
  const writes = (t: Task) => isMember(t) || me.is_owner;
  const reads = (t: Task) => writes(t) || !!t.asked_by_me;

  // The list follows the tab, view and filters a moment after them: a click moves the pill at once, and
  // the long list redraws behind it without holding the page up (the owner, 29 Oct 2026: "why so much
  // lag"). The table, board and calendar redraw only when their own props change (memo, and the steady
  // handlers below).
  const listTab = useDeferredValue(tab);
  const listFilters = useDeferredValue(filters);
  const listView = useDeferredValue(view);
  const visible = useMemo(() => visibleTasks(tasks, listTab, ctx, listFilters), [tasks, listTab, ctx, listFilters]);
  // The deadlines above the list (Profile › Accessibility) follow the tab, not the filters.
  const inThisTab = useMemo(() => visibleTasks(tasks, listTab, ctx, NO_FILTERS), [tasks, listTab, ctx]);
  // Counted over what the filters show (all but the tile itself), so a tile's number is what it opens.
  const counts = useMemo(
    () => tileCounts(visibleTasks(tasks, listTab, ctx, { ...listFilters, tile: null }), listTab, ctx),
    [tasks, listTab, ctx, listFilters],
  );
  const filtered = JSON.stringify(filters) !== JSON.stringify(NO_FILTERS);

  const open = !!selectedId;
  const chatOpen = open && params.get("chat") === "1" && !!shown && reads(shown);
  // Each open (a tap, the bell, Back or Forward) loads the chat afresh, so new replies show and
  // "Seen" covers only what's on screen. Reset here, so the chat never takes the old copy as ready.
  const openId = open ? (shown?.id ?? null) : null;
  const [openedId, setOpenedId] = useState(openId);
  // Opening a task given to you counts as its Got it (the owner, 27 Oct), while it's waited on: the
  // server's time, once, and Activity says "saw this task". The panel shows it as it opened until it
  // closes or you tap Got it, so the card doesn't vanish as the list catches up.
  const toSee = (id: string | null) => {
    const mine = shown?.assignees.find((a) => a.id === me.id);
    return id && shown && mine && gotItPending(shown.status, mine) ? id : null;
  };
  const [sawId, setSawId] = useState(() => toSee(openId)); // opened with the page too (a link, the bell elsewhere)
  if (openId !== openedId) {
    setOpenedId(openId);
    if (openId) setThreads((all) => ({ ...all, [openId]: undefined }));
    setSawId(toSee(openId));
  }
  const asOpened = (t: Task) =>
    t.id === sawId ? { ...t, assignees: t.assignees.map((a) => (a.id === me.id ? { ...a, acknowledged_at: null } : a)) } : t;
  const panel = useRef<HTMLElement>(null);
  const chatPanel = useRef<HTMLElement>(null);
  const opener = useRef<HTMLElement | null>(null);

  // Back and Forward move the panel and the list at once (see addr); one that leaves the page takes
  // the panel away as it goes. One this page didn't start: what it pushed is no longer what's below.
  // Coming back from another page to a plain address (the logo): the list as you left it. A layout
  // effect, so a tap as soon as the list shows already opens the task: Next starts following the
  // address a moment later.
  useLayoutEffect(() => {
    trail.length = 0;
    ownPops = 0;
    follow = setParams;
    const onPop = () => {
      if (ownPops) ownPops--;
      else trail.length = 0;
      moved(location.pathname === "/" ? location.href : place({ task: null, chat: null, back: null }));
    };
    window.addEventListener("popstate", onPop);
    // Nothing of the list in the address (the logo, a task opened from another page): as you left it.
    const kept = keptTab && keptFilters && !LIST_KEYS.some((k) => addr.has(k)) && place(listQuery(keptTab, keptFilters));
    if (kept && kept !== place({})) replaceUrl(kept);
    return () => {
      follow = () => {};
      window.removeEventListener("popstate", onPop);
    };
  }, []);

  // Opened from a mention (the bell, a pop-up, or &at=mention from another page or a fresh window): the
  // chat opens at the message that names you, not at its end (H090). Once: the address forgets it.
  const [mentionFor, setMentionFor] = useState(() => (params.get("at") === "mention" ? params.get("task") : null));
  useLayoutEffect(() => {
    if (addr.has("at")) replaceUrl(place({ at: null }));
  }, []);

  // The handlers below read addr, which moves the moment they change the address, not React's copy,
  // which catches up a render later. So close, closeChat and escape never change, and the focus
  // effect stays put. Switching tasks keeps the list's tab, person and way back; the panel's chat goes.
  function select(id: string, chat = false, mention = false) {
    setMentionFor(mention ? id : null);
    if (addr.has("task")) replaceUrl(place({ task: id, chat: null })); // switching tasks inside the open panel
    else {
      opener.current = document.activeElement as HTMLElement | null;
      pushUrl(place({ task: id, chat: null, back: null })); // so Back closes the panel
    }
    // The bell opens the chat as a second step, so Back goes chat, task, list.
    const task = tasks.find((t) => t.id === id);
    if (chat && task && reads(task)) pushUrl(place({ chat: "1" }));
  }

  const openChat = useCallback(() => {
    if (addr.has("task") && addr.get("chat") !== "1") pushUrl(place({ chat: "1" })); // a double click pushes once
  }, []);

  const closeChat = useCallback(() => {
    if (addr.get("chat") !== "1") return;
    const url = place({ chat: null });
    if (below(1)[0] === path(url)) stepBack(1);
    else replaceUrl(url); // opened from a link: nothing of ours below
  }, []);

  // Closes the task, and its chat with it: back to the list, or to the KPI or Deadlines page it was
  // opened from (?back=).
  const close = useCallback(() => {
    if (!addr.has("task")) return;
    const back = backTo();
    const home = place({ task: null, chat: null, back: null });
    const layers = addr.get("chat") === "1" ? [place({ chat: null }), back ?? home] : [back ?? home];
    const under = below(layers.length);
    if (layers.every((url, i) => under[i] === path(url))) return stepBack(layers.length);
    replaceUrl(home); // opened from a link: nothing of ours below
    if (back) router.replace(back);
  }, [router]);

  // Esc closes the chat, then the task, unless a menu inside is open: then Esc is that menu's
  // (Safari doesn't focus buttons on click, so the focused element can't tell us). Handled on the
  // panel itself (onKeyDown below) so controls that use Esc, like the tag box, can stop it; React
  // listens on `document`, so a document listener would fire whatever they did.
  const escape = useCallback(() => {
    if (panel.current?.querySelector("[aria-expanded=true]")) return;
    if (addr.get("chat") === "1") closeChat();
    else close();
  }, [close, closeChat]);

  // A chat link for someone not on the task (or a task you can't see) drops the chat, so Esc and
  // Back close in one step.
  useEffect(() => {
    if (open && params.get("chat") === "1" && !chatOpen) replaceUrl(place({ chat: null }));
  }, [open, chatOpen, params]);

  // While the panel is open: focus moves into it (unless it's there already, like the bell's way
  // into the chat) and the page behind stops scrolling. On close, focus returns to the card that
  // opened it.
  useEffect(() => {
    if (!open) {
      if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
      return;
    }
    if (!panel.current?.contains(document.activeElement)) panel.current?.focus({ preventScroll: true });
    // Focus can fall to <body> when the focused button disappears; Esc should still close.
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && e.target === document.body && escape();
    document.documentElement.style.overflow = "hidden";
    document.addEventListener("keydown", onKey);
    return () => {
      document.documentElement.style.overflow = "";
      document.removeEventListener("keydown", onKey);
    };
  }, [open, escape]);

  // Opening the chat: with a mouse or keyboard, straight into the message box; on touch screens
  // the chat itself, so the keyboard doesn't jump up. Closing it puts focus back on the Chat bar.
  const chatWas = useRef(false);
  useEffect(() => {
    if (chatWas.current === chatOpen) return;
    chatWas.current = chatOpen;
    const chat = chatPanel.current;
    if (chatOpen) (matchMedia("(hover: hover)").matches ? chat?.querySelector("textarea") : chat)?.focus({ preventScroll: true });
    else if (open && (chat?.contains(document.activeElement) || document.activeElement === document.body)) {
      document.getElementById("chat-bar")?.focus({ preventScroll: true });
    }
  }, [chatOpen, open]);

  // Messages this browser hasn't got saved yet, by task: still sending, or not sent and waiting
  // for a retry. Each keeps its draft, and the files it already put in storage so a retry doesn't
  // upload them twice. Kept in unsentBy, so they're still here after a visit to another page, and the
  // text ones in this browser's storage too (lib/chat.ts), so a reload brings them back as Not sent.
  const [kept] = useState(() => unsentBy.get(me.id) ?? unsentBy.set(me.id, { ...keptUnsent<Draft>(me.id), stored: new Map() }).get(me.id)!);
  const local = useRef(kept.local);
  const drafts = useRef(kept.drafts);
  const stored = useRef(kept.stored);

  // Done with an unsent message (saved, or thrown away): its draft, stored files and previews go.
  const forget = useCallback((taskId: string, m: Message) => {
    local.current[taskId] = (local.current[taskId] ?? []).filter((x) => x.id !== m.id);
    for (const f of drafts.current.get(m.id)?.files ?? []) stored.current.delete(f);
    drafts.current.delete(m.id);
    for (const a of m.attachments) if (a.url) URL.revokeObjectURL(a.url);
    dropUnsent(me.id, m.id);
  }, [me.id]);
  // Leaving the page (a reload, closing the tab) asks first while something unsent can't be kept:
  // a message with files, or any when this browser won't store them. Text ones come back as Not sent.
  useEffect(() => {
    const ask = (e: BeforeUnloadEvent) => {
      const kept = Object.entries(local.current).every(([task, list]) => list.every((m) => keepUnsent(me.id, task, m, drafts.current.get(m.id))));
      if (!kept) e.preventDefault();
    };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [me.id]);

  // A task's chat loads each time it is opened, again after anything that adds to it, and on
  // every live change.
  const requested = useRef(new Set<string>());
  const loadingNow = useRef(new Set<string>());
  const again = useRef(new Set<string>());
  const linksAt = useRef<Record<string, number>>({});
  const lastAct = useRef<Record<string, string>>({}); // the newest activity line, by task
  const ours = useRef(new Set<string>()); // tasks this page changed since their chat last loaded
  const readTo = useRef<Record<string, string>>({}); // read up to here, until the server's my_read_at says so
  // Your edits and deletes on their way, by message: a load asked for before one lands would put the
  // old text back (H089), so loads show these over what they bring until the change has gone through.
  const changing = useRef(new Map<string, Message>());
  // Your own changes show in Activity at once, until the chat loads with the real line: a load
  // waits behind every change made before it (server actions run one at a time), seconds when the
  // server is busy. before: how many such lines of yours the chat had when you made the change.
  const [notes, setNotes] = useState<Record<string, { m: Message; before: number }[]>>({});
  const meId = me.id;
  // Something new in the bell (a task given to you, a message elsewhere): the list, its unread
  // badges and latest lines refresh, once for a burst.
  const liveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const onLive = useCallback(() => {
    clearTimeout(liveTimer.current);
    // Only if the server really answers: offline (or on a line that only claims to be online), a
    // refresh would load the browser's error page in place of the app.
    liveTimer.current = setTimeout(() => void reachable().then((ok) => ok && router.refresh()), 1000);
  }, [router]);
  useEffect(() => () => clearTimeout(liveTimer.current), []);
  // Back in view, in focus or online, the list catches up with what changed meanwhile, your own
  // changes in another tab or on another device too: the bell hears only other people's. And every
  // minute while it's on screen, so a window nobody touches doesn't sit on an old list (changes to
  // the tasks themselves aren't pushed).
  // Back online, a message that didn't go for want of a connection goes again by itself, as a tap on
  // Not sent would, once the server really answers (H021). One the server refused (it says why) waits for you.
  const resend = useEffectEvent(() => {
    for (const [id, list] of Object.entries(local.current)) {
      const task = tasks.find((t) => t.id === id);
      for (const m of list) if (task && m.status === "failed" && !m.error) retry(task, m);
    }
  });
  useEffect(() => {
    const catchUp = () => document.visibilityState === "visible" && onLive();
    const online = () => {
      catchUp();
      void reachable().then((ok) => ok && resend());
    };
    const poll = setInterval(catchUp, 60_000);
    document.addEventListener("visibilitychange", catchUp);
    window.addEventListener("focus", catchUp);
    window.addEventListener("online", online);
    return () => {
      clearInterval(poll);
      document.removeEventListener("visibilitychange", catchUp);
      window.removeEventListener("focus", catchUp);
      window.removeEventListener("online", online);
    };
  }, [onLive]);
  const loadOnce = useCallback(
    async (id: string) => {
      setFailed((f) => (f === id ? null : f));
      const res = await loadThread(id).catch(() => null);
      if (!res?.ok) return setFailed(id);
      const { thread } = res;
      // The task changed (status, due date, people, Got it) other than from this page, by someone
      // else or by you in another tab: its details reload too. This page's changes did already.
      const act = thread.messages.findLast((m) => m.kind === "activity")?.id ?? "";
      const own = ours.current.delete(id);
      if (id in lastAct.current && lastAct.current[id] !== act && !own) router.refresh();
      lastAct.current[id] = act;
      setNotes((all) => (all[id]?.length ? { ...all, [id]: all[id].filter((n) => linesOf(thread, meId, n.m.body) <= n.before) } : all));
      // A load sent before your read lands still counts what you've read as read.
      const to = readTo.current[id];
      if (to && !(thread.my_read_at && thread.my_read_at >= to)) thread.my_read_at = to;
      // Unsent messages stay at the end. One that did land (only its reply got lost) is the saved one now.
      const saved = new Set(thread.messages.map((m) => m.id));
      for (const m of local.current[id] ?? []) if (saved.has(m.id)) forget(id, m);
      const unsent = local.current[id] ?? [];
      // An edit or delete still on its way stays as you made it, and a deleted message's files stay out of Files.
      const onScreen = thread.messages.map((m) => changing.current.get(m.id) ?? m);
      const gone = new Set(thread.messages.flatMap((m) => (changing.current.get(m.id)?.deleted_at ? m.attachments.map((a) => a.id) : [])));
      // Links already on screen stay while they're fresh: every load signs new ones, and a new
      // link reloads the photo. They last an hour, so after 50 minutes the new ones take over.
      const keep = Date.now() - (linksAt.current[id] ?? 0) < 50 * 60_000;
      if (!keep) linksAt.current[id] = Date.now();
      setThreads((all) => {
        const had = new Map(keep ? (all[id]?.attachments ?? []).map((a) => [a.id, a]) : []);
        const link = (a: Attachment) => {
          const old = had.get(a.id);
          return old ? { ...a, url: old.url, download: old.download } : a;
        };
        const messages = onScreen.map((m) => ({ ...m, attachments: m.attachments.map(link) }));
        const attachments = thread.attachments.filter((a) => !gone.has(a.id)).map(link);
        return { ...all, [id]: { ...thread, attachments, messages: [...messages, ...unsent] } };
      });
      // The list's badge and preview follow the chat. The preview is clipped as task_list clips it
      // (140 characters), since screen readers read all of it.
      const last = onScreen.findLast((m) => m.kind === "text" && !m.deleted_at);
      const latest = last && {
        sender: firstName(last.sender.full_name),
        body: Array.from(last.body).slice(0, 140).join(""),
        at: last.created_at,
        voice: last.attachments.some(isVoice),
      };
      setTasks((all) => all.map((t) => (t.id === id ? { ...t, unread: unreadIn(thread, meId), latest: latest ?? null } : t)));
    },
    [forget, meId, router],
  );
  const refreshThread = useCallback(
    async (id: string) => {
      requested.current.add(id);
      // One load per task at a time (server actions run one by one anyway): a call made while one
      // runs asks for one more pass when it ends, so the newest state arrives without a queue.
      if (loadingNow.current.has(id)) return void again.current.add(id);
      loadingNow.current.add(id);
      try {
        do {
          again.current.delete(id);
          await loadOnce(id);
        } while (again.current.has(id));
      } finally {
        loadingNow.current.delete(id);
      }
    },
    [loadOnce],
  );
  // Before the chat loads (server actions go one at a time), so its "saw this task" is in the first
  // load rather than appearing under you; and as this page's own line, it reloads nothing.
  useEffect(() => {
    if (!sawId) return;
    ours.current.add(sawId);
    void saw(sawId).catch(() => null);
  }, [sawId]);
  useEffect(() => {
    if (openId) void refreshThread(openId);
  }, [openId, refreshThread]);

  // Live while a task of yours is open (the database tells no one else): new messages, edits and
  // "Seen" reach the chat, and the Chat bar, Activity and Files while the chat is closed.
  const liveId = open && shown && reads(shown) ? shown.id : null;
  useEffect(() => {
    if (!liveId) return;
    return subscribeTask(liveId, () => void refreshThread(liveId));
  }, [liveId, refreshThread]);

  const self: Person = { id: me.id, full_name: me.full_name, avatar_url: me.avatar_url };
  const patch = (id: string, p: Partial<Task>) => setTasks((all) => all.map((t) => (t.id === id ? { ...t, ...p } : t)));

  // Shows the change at once, then asks the server. A refusal puts back just this task (changes
  // to others made meanwhile stay) and says why: in a toast, or wherever the caller asks. It may
  // have changed elsewhere (another tab, device or person): the list reloads to show it as it is
  // now, and the toast waits for that to say which it was. line: its line in Activity (see notes), or
  // lines, in the order the database writes them.
  async function run(id: string, action: () => Promise<Result>, show?: () => void, say?: (text: string) => void, line?: string | string[]) {
    // Offline, say so at once instead of waiting for the request to fail.
    if (!navigator.onLine) {
      if (say) say(OFFLINE);
      else setToast({ text: OFFLINE });
      return false;
    }
    const old = tasks.find((t) => t.id === id);
    const added = [line ?? []].flat().map((body): { m: Message; before: number } => ({
      m: { id: crypto.randomUUID(), sender: self, kind: "activity", body, reply_to: null, attachments: [], created_at: new Date().toISOString(), edited_at: null, deleted_at: null },
      before: linesOf(threads[id], meId, body),
    }));
    const refuse = (text: string, offline = false) => {
      if (show && old) setTasks((all) => [...all.filter((t) => t.id !== id), old]);
      if (added.length) setNotes((all) => ({ ...all, [id]: (all[id] ?? []).filter((n) => !added.includes(n)) }));
      if (!offline) router.refresh();
      if (say) say(text);
      else if (offline || !old) setToast({ text });
      else setRefused({ id, was: facts(old), reason: text });
    };
    if (added.length) setNotes((all) => ({ ...all, [id]: [...(all[id] ?? []), ...added] }));
    show?.();
    try {
      const res = await action();
      if (res.ok) {
        ours.current.add(id);
        return true;
      }
      refuse(res.error);
    } catch {
      refuse(OFFLINE, true);
    }
    return false;
  }
  const thenRefresh = (id: string) => (ok: boolean) => {
    if (ok && requested.current.has(id)) void refreshThread(id);
  };

  // Reopening a task under review or done asks what needs fixing first: any move but approving it,
  // a Done card dragged back to In review included.
  const isReopen = (t: Task, next: Status) =>
    t.created_by.id === me.id && (t.status === "in_review" || t.status === "done") && next !== "done";

  function setStatus(task: Task, next: Status) {
    if (next === task.status) return;
    if (task.created_by.id !== me.id && !task.assignees.some((a) => a.id === me.id)) {
      return setToast({ text: "Only the people on this task can change its status." });
    }
    if (isReopen(task, next)) return setReopening(task);
    if (next === "in_review" && task.created_by.id === me.id) {
      return setToast({ text: "You gave this task, so mark it Done when it's finished." });
    }
    const status = next === "done" && goesToReview(task, me, assignable) ? "in_review" : next;
    // Done on a task already in review stays in review: nothing to send, no Activity line.
    if (status === task.status) return;
    void run(
      task.id,
      // The status this screen showed goes with it, so a screen left open can't undo a newer change.
      () => changeStatus(task.id, next, task.status),
      () => patch(task.id, { status, completed_at: status === "done" ? new Date().toISOString() : null }),
      undefined,
      statusLine(task.status, status, task.created_by.id === me.id),
    ).then((ok) => {
      thenRefresh(task.id)(ok);
      // Handed in: say what happened and who acts next ("In review" alone means little to someone new).
      if (ok && status === "in_review") setToast({ text: `Sent to ${firstName(task.created_by.full_name)} to check. They’ll approve it or send it back.` });
    });
  }

  function gotIt(task: Task) {
    const now = new Date().toISOString();
    const opened = sawId === task.id; // opening it counted already: Activity says "saw this task"
    setSawId(null);
    void run(
      task.id,
      () => acknowledge(task.id),
      () => patch(task.id, { assignees: task.assignees.map((a) => (a.id === me.id ? { ...a, acknowledged_at: now } : a)) }),
      undefined,
      opened ? undefined : "tapped Got it",
    ).then(thenRefresh(task.id));
  }

  // due: a new due date as well (an Extend, for the same reason), or "".
  async function sendReopen(task: Task, reason: string, due: string, say: (text: string) => void) {
    const back = statusLine(task.status, "in_progress", task.created_by.id === me.id);
    const ok = await run(
      task.id,
      () => reopen(task.id, reason, due || undefined),
      () => patch(task.id, { status: "in_progress", completed_at: null, ...(due ? { due_date: due } : {}) }),
      say,
      // The new date's line comes first (reopen_task).
      due && task.due_date ? [`extended the due date from ${dayMonth(task.due_date)} to ${dayMonth(due)}`, back] : back,
    );
    thenRefresh(task.id)(ok);
    return ok;
  }

  // The panel's edits: a star is personal; everything else sends just what changed (undefined:
  // unchanged). A later due date goes through Extend, which asks why: anything else in the same
  // change saves first, and a start date the calendar moved with it once the extension has.
  function edit(task: Task, p: Partial<Task>): Promise<boolean> {
    if ("starred" in p) return run(task.id, () => star(task.id, !!p.starred), () => patch(task.id, { starred: !!p.starred }));
    const { due_date: due, start_date: start, ...rest } = p;
    if (due && task.due_date && due > task.due_date) {
      if (task.status === "done") {
        setToast({ text: "This task is done, so its due date can’t move later." }); // Extend would refuse it too
        return Promise.resolve(false);
      }
      const first = Object.keys(rest).length ? edit(task, rest) : Promise.resolve(true);
      return first.then((ok) => {
        if (ok) setExtending({ task, due, moveStart: start !== undefined && start !== task.start_date });
        return ok;
      });
    }
    // Its line in Activity: the new due date, or the person added or taken off.
    const them = p.assignees;
    const added = them?.find((a) => !task.assignees.some((b) => b.id === a.id));
    const gone = them && task.assignees.find((a) => !them.some((b) => b.id === a.id));
    const line =
      due !== undefined && due !== task.due_date ? dueLine(due) : added ? `added ${added.full_name}` : gone ? `removed ${gone.full_name}` : undefined;
    const saved = run(
      task.id,
      () =>
        saveTask({
          id: task.id,
          title: p.title,
          description: p.description,
          priority: p.priority,
          startDate: p.start_date,
          dueDate: p.due_date,
          tags: p.tags,
          private: p.private,
          assignees: p.assignees?.map((a) => a.id),
        }),
      () => patch(task.id, p),
      // A date given again after it was removed, later than the one it had: that is Extend too.
      (text) => (text === LATER && p.due_date ? setExtending({ task, due: p.due_date, moveStart: false }) : setToast({ text })),
      line,
    );
    void saved.then(thenRefresh(task.id));
    return saved;
  }

  // A calendar drag. Earlier gets a toast with Undo: the date back on its own would need Extend.
  // The Undo runs later, from this render's copy of the list, so it shows and takes back its change
  // itself rather than have run put back that older copy of the task.
  function move(task: Task, dates: Pick<Task, "start_date" | "due_date">) {
    void edit(task, dates).then((ok) => {
      const { due_date: was, start_date: from } = task;
      if (!ok || !was || !dates.due_date || dates.due_date >= was) return;
      const start = dates.start_date !== from ? from : null;
      setToast({
        text: `Now due ${longDay(dates.due_date)}.`,
        action: {
          label: "Undo",
          run: () => {
            patch(task.id, { due_date: was, ...(start ? { start_date: start } : {}) });
            void run(
              task.id,
              () => undoMove(task.id, was, start ?? undefined),
              undefined,
              (text) => {
                patch(task.id, dates);
                setToast({ text });
              },
              `put the due date back to ${dayMonth(was)}`,
            ).then(thenRefresh(task.id));
          },
        },
      });
    });
  }

  function nudge(task: Task) {
    void run(
      task.id,
      () => askUpdate(task.id),
      () => patch(task.id, { update_asked_at: new Date().toISOString() }),
      undefined,
      "asked for an update",
    ).then(thenRefresh(task.id));
  }

  // The list stays (not the page it was opened from), for the toast's Undo.
  function bin(task: Task) {
    if (addr.has("back")) replaceUrl(place({ back: null }));
    close();
    gone.current.add(task.id);
    // The toast now, not after the round trip: the one-tap Undo is there while the row leaves.
    setToast({
      text: "Moved to the bin.",
      action: {
        label: "Undo",
        run: () => {
          gone.current.delete(task.id);
          void run(task.id, () => restore(task.id));
        },
      },
    });
    void run(task.id, () => moveToBin(task.id), () => setTasks((all) => all.filter((t) => t.id !== task.id))).then((ok) => {
      if (!ok) gone.current.delete(task.id);
    });
  }

  // The chat is on screen: "Seen" for the others, and the task's unread count and bell items clear.
  // Read here at once too: the server's my_read_at comes a second later, and a chat reopened
  // before then would show the same "N new messages" line again.
  function markSeen(task: Task) {
    const at = threads[task.id]?.messages.findLast((m) => !m.status)?.created_at;
    if (at) {
      readTo.current[task.id] = at;
      setThreads((all) => {
        const t = all[task.id];
        return t && !(t.my_read_at && t.my_read_at >= at) ? { ...all, [task.id]: { ...t, my_read_at: at } } : all;
      });
    }
    if (task.unread) patch(task.id, { unread: 0 });
    void markRead(task.id).catch(() => null);
  }

  // Shows the task's unsent messages at the end of its chat (once the chat has loaded; a load
  // adds them itself).
  function showLocal(taskId: string, list: Message[]) {
    local.current[taskId] = list;
    for (const m of list) keepUnsent(me.id, taskId, m, drafts.current.get(m.id));
    setThreads((all) => {
      const t = all[taskId];
      return t ? { ...all, [taskId]: { ...t, messages: [...t.messages.filter((m) => !m.status), ...list] } } : all;
    });
  }
  function putLocal(taskId: string, m: Message) {
    const list = local.current[taskId] ?? [];
    showLocal(taskId, list.some((x) => x.id === m.id) ? list.map((x) => (x.id === m.id ? m : x)) : [...list, m]);
  }

  // Sending: the message shows at once as "Sending…". Its files go to the task's folder first,
  // then the message and the files are saved together. Anything failing leaves it in the chat as
  // "Not sent · Tap to retry", and a retry sends the same id again, which the database saves once.
  async function send(task: Task, d: Draft, id: string = crypto.randomUUID()) {
    const was = local.current[task.id]?.find((m) => m.id === id);
    const now = new Date().toISOString();
    const m: Message = was
      ? { ...was, status: "sending", error: undefined }
      : {
          id,
          sender: self,
          kind: "text",
          body: d.body,
          created_at: now,
          edited_at: null,
          deleted_at: null,
          status: "sending",
          reply_to: d.replyTo
            ? {
                id: d.replyTo.id,
                sender_name: firstName(d.replyTo.sender.full_name),
                body: d.replyTo.body || d.replyTo.attachments[0]?.file_name || "",
                deleted: false,
              }
            : null,
          attachments: d.files.map((f, i) => ({
            id: `${id}-${i}`,
            file_name: f.name,
            mime_type: f.type || "application/octet-stream",
            size: f.size,
            duration_ms: d.durationMs ?? null,
            uploaded_by: self,
            created_at: now,
            url: URL.createObjectURL(f),
          })),
        };
    drafts.current.set(id, d);
    putLocal(task.id, m);
    let error: string | null = null; // why it didn't send; "" when offline, which "Not sent" says already
    try {
      if (!navigator.onLine) throw new Error("offline"); // "Not sent" at once, as when the request fails
      const todo = d.files.filter((f) => !stored.current.has(f));
      if (todo.length) {
        const prep = await prepareUploads(task.id, todo.map((f) => ({ name: f.name, size: f.size })));
        if (!prep.ok) error = prep.error;
        else {
          const sent = await Promise.all(todo.map((f, i) => putFile(prep.uploads[i].url, f)));
          todo.forEach((f, i) => {
            if (sent[i]) stored.current.set(f, { name: f.name, path: prep.uploads[i].path, type: f.type || "application/octet-stream", size: f.size });
          });
          if (!sent.every(Boolean)) error = "Some files didn’t upload.";
        }
      }
      if (error === null) {
        const files = d.files.map((f) => ({ ...stored.current.get(f)!, durationMs: d.durationMs }));
        const res = await sendTaskMessage({ id, taskId: task.id, body: d.body, replyTo: d.replyTo?.id ?? null, mentions: d.mentions, add: d.add, files });
        if (!res.ok) error = res.error;
      }
    } catch {
      error = "";
    }
    if (error !== null) {
      putLocal(task.id, { ...m, status: "failed", error });
      setToast({ text: error || OFFLINE }); // the button's tooltip never shows on phones
      return false;
    }
    forget(task.id, m);
    await refreshThread(task.id);
    return true;
  }

  // Edits and deletes show at once; a refusal puts the message back and says why.
  // Either way the chat reloads after, which also brings back the files of a delete that failed.
  async function changeMessage(task: Task, m: Message, next: Message, action: () => Promise<Result>) {
    const put = (x: Message) =>
      setThreads((all) => {
        const t = all[task.id];
        if (!t) return all;
        const gone = new Set(x.deleted_at ? m.attachments.map((a) => a.id) : []); // out of Files too
        const messages = t.messages.map((y) => (y.id === x.id ? x : y));
        return { ...all, [task.id]: { ...t, messages, attachments: t.attachments.filter((a) => !gone.has(a.id)) } };
      });
    put(next);
    changing.current.set(m.id, next);
    const res = await action().catch(() => null);
    // The load below is asked for after it, so it has the change (or not). A later change to the same message stays.
    if (changing.current.get(m.id) === next) changing.current.delete(m.id);
    if (!res?.ok) {
      put(m);
      setToast({ text: res?.error ?? OFFLINE });
    }
    void refreshThread(task.id);
    return !!res?.ok;
  }

  const editMessage = (task: Task, m: Message, body: string, mentions: string[]) =>
    changeMessage(task, m, { ...m, body, edited_at: new Date().toISOString() }, () => editTaskMessage(m.id, body, mentions));

  function deleteMessage(task: Task, m: Message) {
    const gone = { ...m, body: "", attachments: [], deleted_at: new Date().toISOString() };
    void changeMessage(task, m, gone, () => deleteTaskMessage(m.id));
  }

  function retry(task: Task, m: Message) {
    const d = drafts.current.get(m.id);
    if (d) void send(task, d, m.id);
  }

  // Its stored files go too. One that did land keeps its files: they're listed, and the storage
  // rules let an uploader remove only files nothing lists.
  function discard(task: Task, m: Message) {
    const paths = (drafts.current.get(m.id)?.files ?? []).flatMap((f) => stored.current.get(f)?.path ?? []);
    void removeUnsentFiles(paths).catch(() => null);
    forget(task.id, m);
    showLocal(task.id, local.current[task.id] ?? []);
  }

  const empty =
    tab === "to_me"
      ? "Tasks assigned to you will show up here."
      : tab === "by_me"
        ? me.role === "employee"
          ? "Tasks you give yourself or others show up here."
          : "Create a task and assign it to your team."
        : "Work given to your team will show up here.";
  // Nothing for the person asked for, with no other filter on ("See their tasks"): say why. Their
  // tasks are on another tab, or the ones here were finished over a week ago, or there are none.
  const only = !visible.length && who && JSON.stringify({ ...filters, person: null }) === JSON.stringify(NO_FILTERS) ? who : null;
  const name = firstName(people.find((p) => p.id === who)?.full_name ?? "") || "this person";
  const elsewhere = only ? tabs.find((t) => work(t, only)) : undefined;
  const done = !!only && visibleTasks(tasks, tab, ctx, { ...NO_FILTERS, person: only, status: "done" }).length > 0;
  // Where closing the task goes: the list, or the page it was opened from (?back=, see close).
  const from = params.get("back") ?? "";
  const closeLabel = from.startsWith("/kpi/") ? "KPI" : from.startsWith("/deadlines") ? "Deadlines" : "Tasks";
  const [headline, hint] = elsewhere
    ? [`Nothing for ${name} here.`, `Their tasks are on ${TAB_NAME[elsewhere]}.`]
    : done
      ? [`Nothing open for ${name} here.`, "Their tasks here were finished over a week ago."]
      : only
        ? [`Nothing for ${name} here.`, "They have no open tasks you can see."]
        : filtered
          ? ["No tasks match.", "Try another filter."]
          : ["Nothing here yet.", empty];


  // The same functions from render to render, each calling the newest code, so the memoised lists and
  // the deadlines skip a redraw when nothing of theirs changed.
  const newest = useRef({ select, setStatus, move, toggleDeadlines });
  useLayoutEffect(() => {
    newest.current = { select, setStatus, move, toggleDeadlines };
  });
  const steady = useMemo(
    () => ({
      select: (id: string, chat?: boolean, mention?: boolean) => newest.current.select(id, chat, mention),
      open: (id: string) => newest.current.select(id),
      setStatus: (task: Task, next: Status) => newest.current.setStatus(task, next),
      move: (task: Task, dates: Pick<Task, "start_date" | "due_date">) => newest.current.move(task, dates),
      toggleDeadlines: () => newest.current.toggleDeadlines(),
    }),
    [],
  );
  return (
    <>
      {/* Everything behind the sidebar goes inert while it is open, so focus stays in the sidebar. */}
      {/* Opened or reloaded: the page is drawn before it can be used, so the logo stays until it can
          (the owner, 29 Oct: nothing half-loaded). */}
      {!live && <LoadingScreen />}
      <div inert={open} aria-busy={!live}>
        <TopBar me={me} bell={bell} onLive={onLive} onOpenTask={select} onPickPerson={pickPerson} search={{ tasks, people }} />

        <main className="mx-auto flex w-full max-w-[1440px] flex-col gap-4 px-3 pb-10 pt-4 sm:px-4 lg:px-6">
          <h1 className="sr-only">Tasks</h1>
          {/* 1024px and up: list tabs, Filters, views, then the chips on a line of their own. Tablets:
              the tabs and views, then Filters and the chips. Phones: the tabs, then Filters and the chips. */}
          <div className="flex flex-wrap items-center gap-3">
            <Tabs
              id="list-tabs"
              value={tab}
              onChange={selectTab}
              tabs={
                me.role === "employee"
                  ? [
                      { value: "to_me", label: "Assigned to me" },
                      { value: "by_me", label: "Assigned by me" },
                    ]
                  : [
                      { value: "to_me", label: <Short short="To me" long="Assigned to me" /> },
                      { value: "by_me", label: <Short short="By me" long="Assigned by me" /> },
                      { value: "team", label: <Short short="Team" long="My team" /> },
                    ]
              }
              className="w-full sm:max-w-[420px]"
            />
            <FiltersBar filters={filters} tags={tags} people={people} shown={visible.length} onChange={filter} />
            {/* Phones get the card list instead: the table, board and calendar need a wider screen. */}
            <Tabs
              id="view-tabs"
              value={view}
              onChange={changeView}
              tabs={[
                { value: "table", label: "Table" },
                { value: "board", label: "Board" },
                { value: "calendar", label: "Calendar" },
              ]}
              className="ml-auto w-[300px] max-md:hidden max-lg:order-1"
            />
          </div>
          {/* Another tab, view or filter never makes the page jump: one hold over the deadlines, the
              tiles and the list, so a switch measures the page once. */}
          <Steady on={`${listTab} ${listView} ${JSON.stringify(listFilters)}`} className="flex flex-col gap-4">
          {me.features.home_deadlines && (
            <HomeDeadlines tasks={inThisTab} page={me.role !== "employee"} onOpen={steady.open} open={dlOpen} onToggle={steady.toggleDeadlines} />
          )}
          <SummaryTiles counts={counts} tab={listTab} active={listFilters.tile} onSelect={(tile) => filter({ tile })} />

            {visible.length ? (
              <>
                {wide !== false && (
                <div className="max-md:hidden">
                  {listView === "table" && (
                    <TaskTable tasks={visible} selectedId={selectedId} onSelect={steady.select} showCreator={listTab !== "by_me"} />
                  )}
                  {listView === "board" && <TaskBoard tasks={visible} selectedId={selectedId} onSelect={steady.select} onStatus={steady.setStatus} />}
                  {listView === "calendar" && (
                    <TaskCalendar tasks={visible} selectedId={selectedId} onSelect={steady.select} meId={me.id} onMove={steady.move} />
                  )}
                </div>
                )}
                {/* Phones: the cards under day headings, in list order. */}
                {/* Not hidden before the app wakes: the server's cards would sit invisible until then. */}
                {wide !== true && (
              <motion.div key={listTab} variants={list} initial={live ? "hidden" : false} animate="show" className="flex flex-col gap-6 md:hidden">
                  {dayGroups(visible).map((g) => (
                    <section key={g.label} className="flex flex-col gap-3">
                      <h2 className="px-1 text-14 text-ink">{g.label}</h2>
                      <ul className="flex flex-col gap-4">
                        {g.tasks.map((t) => (
                          <TaskCard key={t.id} task={t} selected={t.id === selectedId} onSelect={select} />
                        ))}
                      </ul>
                    </section>
                  ))}
                </motion.div>
                )}
              </>
            ) : (
              <div className="rounded-card bg-white/90 p-8 text-center shadow-solid">
                <p className="text-15">
                  <span className="text-ink">{headline}</span> <span className="text-ink-2">{hint}</span>
                </p>
                {elsewhere ? (
                  <button type="button" onClick={() => selectTab(elsewhere)} className={cn(button.secondary, "mt-4")}>
                    Show them
                  </button>
                ) : done ? (
                  <button type="button" onClick={() => filter({ status: "done" })} className={cn(button.secondary, "mt-4")}>
                    Show done tasks
                  </button>
                ) : filtered ? (
                  <button type="button" onClick={() => filter(NO_FILTERS)} className={cn(button.secondary, "mt-4")}>
                    Clear filters
                  </button>
                ) : (
                  tab === "by_me" && (
                    <Link href="/tasks/new" className={cn(button.primary, "mt-4")}>
                      <Plus className="size-4" strokeWidth={1.5} aria-hidden />
                      New task
                    </Link>
                  )
                )}
              </div>
            )}
          </Steady>
          {/* The list holds every open task, then the latest finished ones: say when it left some out. */}
          {moreDone && <p className="px-1 text-center text-13 text-ink-2">Older finished tasks aren’t shown here.</p>}
        </main>
      </div>

      {/* Desktop: dims and softly blurs the page; a click closes the task and its chat. */}
      <div
        aria-hidden
        onClick={close}
        className={cn(
          "fixed inset-0 z-40 bg-ink/20 backdrop-blur-soft night:bg-canvas-bottom/60 duration-300 ease-out motion-reduce:transition-none max-lg:hidden",
          open ? "visible opacity-100 transition-opacity" : "invisible opacity-0 transition-[opacity,visibility]",
        )}
      />

      {/* The panel: a frame holding two sheets, the task and its chat. Desktop: two floating glass
          sheets; opening the chat glides the task one step left and slides the chat in where it
          was. Phones and tablets: each sheet fills the screen, opaque, and the chat slides over the
          task. The frame never fades or filters: the sheets carry the blur, and browsers drop a
          blur inside anything that does. */}
      <aside
        ref={panel}
        tabIndex={-1}
        onKeyDown={(e) => e.key === "Escape" && escape()}
        role="dialog"
        aria-modal="true"
        aria-label={shown?.title ?? "Task details"}
        className={cn(
          "fixed inset-0 z-50 outline-none max-lg:overflow-hidden lg:inset-y-4 lg:left-auto lg:right-4 lg:w-[440px]",
          // Visible at once when opening (so focus can land); hidden only after the slide-out ends.
          open ? "visible" : "invisible transition-[visibility] duration-300 motion-reduce:transition-none",
        )}
      >
        {/* Under the open chat on phones and tablets it turns invisible once covered (out of Tab
            and screen readers, keeping its scroll spot), and is back at once when the chat closes. */}
        <div
          className={cn(
            SURFACE,
            SHEET,
            !open
              ? "invisible translate-x-full opacity-0 transition-[translate,opacity,visibility] lg:translate-x-[calc(100%+1rem)]"
              : chatOpen
                ? "transition-[translate,visibility] max-lg:invisible lg:-translate-x-[calc(100%+1rem)]"
                : "translate-x-0 opacity-100 transition-[translate,opacity]",
          )}
        >
          {/* The fade is for opening and deleting. A different task swaps in at once (keyed below)
              while the panel is still hidden, so the slide never shows the previous task. */}
          <AnimatePresence initial={false}>
            {shown && (
              <motion.div
                key="task"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.18, ease: "easeOut" }}
                className="flex h-full min-h-0 flex-col"
              >
                <TaskSidebar
                  key={shown.id}
                  task={asOpened(shown)}
                  thread={withNotes(threads[shown.id], notes[shown.id])}
                  loading={!threads[shown.id]}
                  failed={failed === shown.id}
                  onRetry={() => void refreshThread(shown.id)}
                  onToast={(text) => setToast({ text })}
                  otherTimer={tasks.find((t) => t.id !== shown.id && t.time.running_since)?.title ?? null}
                  me={me}
                  assignable={assignable}
                  chatOpen={chatOpen}
                  closeLabel={closeLabel}
                  onClose={close}
                  onOpenChat={openChat}
                  onStatus={(s) => setStatus(shown, s)}
                  onAcknowledge={() => gotIt(shown)}
                  onReview={(approve) => (approve ? setStatus(shown, "done") : setReopening(shown))}
                  onPatch={(p) => edit(shown, p)}
                  onExtend={() => setExtending({ task: shown, due: "", moveStart: false })}
                  onAskUpdate={() => nudge(shown)}
                  onDelete={() => bin(shown)}
                />
              </motion.div>
            )}
          </AnimatePresence>
          {/* A link to a task that was deleted or isn't shared with you: say so, with a way back. */}
          {open && !shown && !serverTasks.some((t) => t.id === selectedId) && (
            <div className="flex flex-col items-start gap-4 px-5 pt-5 sm:px-6 sm:pt-6">
              <BackCrumb label={closeLabel} onClick={close} />
              <p className="text-15">
                <span className="text-ink">This task isn’t available.</span>{" "}
                <span className="text-ink-2">It was deleted, or it isn’t shared with you.</span>
              </p>
            </div>
          )}
        </div>
        {/* One chat per open task, hidden rather than removed when closed: the draft survives a
            look at the details, and another task starts fresh. */}
        <section
          ref={chatPanel}
          id="task-chat"
          aria-label="Chat"
          tabIndex={-1}
          className={cn(
            SURFACE,
            SHEET,
            "outline-none",
            chatOpen
              ? "translate-x-0 opacity-100 transition-[translate,opacity]"
              : "invisible translate-x-full opacity-0 transition-[translate,opacity,visibility] lg:translate-x-[calc(100%+1rem)]",
          )}
        >
          {shown && reads(shown) && (
            <ChatPanel
              key={shown.id}
              task={shown}
              thread={threads[shown.id] ?? EMPTY_THREAD}
              loading={!threads[shown.id]}
              failed={failed === shown.id}
              onRetryLoad={() => void refreshThread(shown.id)}
              onRefresh={() => void refreshThread(shown.id)}
              open={chatOpen}
              me={me}
              assignable={assignable}
              onClose={closeChat}
              onSend={(d) => send(shown, d)}
              onRetry={(m) => retry(shown, m)}
              onDiscard={(m) => discard(shown, m)}
              onSaveEdit={(m, body, mentions) => editMessage(shown, m, body, mentions)}
              onDelete={(m) => deleteMessage(shown, m)}
              canWrite={writes(shown)}
              onRead={() => writes(shown) && markSeen(shown)}
              toMention={mentionFor === shown.id}
              onMentionShown={() => setMentionFor(null)}
            />
          )}
        </section>
      </aside>
      <PhotoViewer />

      {reopening && (
        <ReopenDialog
          task={reopening}
          onClose={() => setReopening(null)}
          onReopen={async (reason, due, say) => {
            const ok = await sendReopen(reopening, reason, due, say);
            if (ok) setReopening(null);
            return ok;
          }}
        />
      )}

      {extending && (
        <ExtendDialog
          task={extending.task}
          due={extending.due}
          onCancel={() => setExtending(null)}
          onDone={(due) => {
            const { task, due: picked, moveStart } = extending;
            setExtending(null);
            setToast({ text: `Now due ${longDay(due)}.` });
            // From the late banner, which goes now the task isn't late: focus waits in the panel.
            if (!picked) panel.current?.focus({ preventScroll: true });
            ours.current.add(task.id);
            // The new date now: the Dates row, the late banner, the list row and the later-date
            // comparison all read this one state, and ours.current holds back the refresh.
            patch(task.id, { due_date: due });
            thenRefresh(task.id)(true);
            // The start follows by as many days as the due date moved, so the task keeps its length.
            // Not shown before it saves: this copy of the task is from before the extension, and
            // putting it back after a refusal would bring the old due date back with it.
            if (moveStart && task.start_date && task.due_date) {
              const startDate = addDays(task.start_date, daysBetween(task.due_date, due));
              void run(task.id, () => saveTask({ id: task.id, startDate })).then(thenRefresh(task.id));
            }
          }}
        />
      )}

      <div
        aria-live="polite"
        className={cn(
          // Bottom left, in line with the page (the owner, 24 Oct), clear of the panels on the right.
          "pointer-events-none fixed inset-x-0 bottom-[max(1rem,env(safe-area-inset-bottom))] z-[60] flex justify-start px-3 sm:px-4 lg:px-6",
          // Phones: above the Chat bar, or under the chat's header, clear of its newest message (maybe
          // the one that didn't send).
          open && (chatOpen ? "max-lg:bottom-auto max-lg:top-24" : "max-lg:bottom-32"),
        )}
      >
        <AnimatePresence>
          {toast && (
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 8 }}
              className="pointer-events-auto flex max-w-[480px] items-center gap-3 rounded-full bg-ink py-2 pl-5 pr-2 text-14 text-white shadow-lift"
            >
              <span className="min-w-0 flex-1">{toast.text}</span>
              {toast.action && (
                <button
                  type="button"
                  onClick={() => {
                    toast.action!.run();
                    setToast(null);
                  }}
                  className="press rounded-full px-3 py-1.5 text-14 text-white underline underline-offset-2"
                >
                  {toast.action.label}
                </button>
              )}
              <IconButton dark label="Dismiss" size={32} onClick={() => setToast(null)} className="hover:bg-white/10">
                <X className="size-4" strokeWidth={1.5} />
              </IconButton>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </>
  );
}

// A label that shortens on the smallest phones, where three long tabs don't fit.
function Short({ short, long }: { short: string; long: string }) {
  return (
    <>
      <span className="min-[360px]:hidden">{short}</span>
      <span className="max-[359px]:hidden">{long}</span>
    </>
  );
}

// Reopening asks what needs fixing; the answer goes into the task's chat. Due today or past, it
// offers a new due date too (the owner, 27 Oct): an Extend, for the same reason.
function ReopenDialog({
  task,
  onClose,
  onReopen,
}: {
  task: Task;
  onClose: () => void;
  onReopen: (reason: string, due: string, say: (text: string) => void) => Promise<boolean>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [reason, setReason] = useState("");
  const [due, setDue] = useState(""); // "": the date stays
  const [error, setError] = useState("");
  const [dueError, setDueError] = useState("");
  const [busy, setBusy] = useState(false);
  const late = task.due_date && task.due_date <= today() ? task.due_date : null;
  const min = addDays(today(), 1); // after the due date (today or past) and not in the past

  useEffect(() => {
    dialog.current?.showModal();
    document.getElementById("reopen-reason")?.focus(); // autoFocus runs before the dialog opens
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!reason.trim()) return setError("Say what needs fixing, so they know what to change.");
    if (due && due < min) {
      setDueError(`Choose ${formatDay(min)} or later.`);
      return document.getElementById("reopen-due")?.focus();
    }
    setBusy(true);
    await onReopen(reason.trim(), due, setError); // a refusal shows here, not in a toast behind the dialog
    setBusy(false);
  }

  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      aria-labelledby="reopen-title"
      className="m-auto w-[min(480px,calc(100%-24px))] rounded-panel bg-white p-0 text-ink shadow-lift backdrop:bg-ink/20 backdrop:backdrop-blur-soft night:backdrop:bg-canvas-bottom/60"
    >
      {/* noValidate: the date box's hidden picker has a min, and below it the browser would quietly
          refuse to send the form. submit() checks the day and says why. */}
      <form onSubmit={submit} noValidate className="flex flex-col gap-4 p-6">
        <div className="flex items-start justify-between gap-3">
          <h2 id="reopen-title" className="text-22 font-medium leading-tight">
            Reopen “{task.title}”?
          </h2>
          <IconButton label="Close" size={32} onClick={() => dialog.current?.close()}>
            <X className="size-4" strokeWidth={1.8} />
          </IconButton>
        </div>
        <div className="flex flex-col gap-2">
          <label htmlFor="reopen-reason" className={labelText}>
            What needs fixing?
          </label>
          <textarea
            id="reopen-reason"
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
              setError("");
            }}
            maxLength={4000}
            placeholder="The totals don’t match the sheet…"
            aria-invalid={!!error}
            aria-describedby={error ? "reopen-error" : "reopen-help"}
            className={cn(field, "min-h-24 resize-y rounded-field py-3")}
          />
          {error ? (
            <div role="alert">
              <ErrorText id="reopen-error">{error}</ErrorText>
            </div>
          ) : (
            <p id="reopen-help" className="text-12 text-ink-2">
              It goes into the task’s chat, and the task moves back to In progress.
            </p>
          )}
        </div>
        {late && (
          <div className="flex flex-col gap-2">
            <label htmlFor="reopen-due" className={labelText}>
              New due date
            </label>
            <DateField
              id="reopen-due"
              value={due}
              min={min}
              onChange={(v) => {
                setDue(v);
                setDueError("");
              }}
              aria-invalid={!!dueError}
              aria-describedby={dueError ? "reopen-due-error" : "reopen-due-help"}
              className={cn(field, "h-11 rounded-field")}
            />
            {dueError ? (
              <div role="alert">
                <ErrorText id="reopen-due-error">{dueError}</ErrorText>
              </div>
            ) : (
              <p id="reopen-due-help" className="text-12 text-ink-2">
                It’s due {formatDay(late)}. Give a new date, or leave it and it stays overdue.
              </p>
            )}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={() => dialog.current?.close()} className={cn(button.secondary, "h-11")}>
            Cancel
          </button>
          <button type="submit" disabled={busy} className={cn(button.primary, "h-11")}>
            {busy ? "Reopening…" : "Reopen"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
