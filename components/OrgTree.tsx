"use client";

import { ChevronDown, Maximize2, Minimize2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type DragEvent } from "react";
import { canMove, describeMove, ordered, placed, planDrop, positionOf } from "@/lib/org";
import type { OrgChart, OrgMove, OrgPerson, Result } from "@/lib/types";
import { cn, DRAG_ID } from "@/lib/utils";
import { applyMoves, dragPicture } from "./OrgOrbit";
import { Avatar } from "./ui";

// The org chart as a tree (the owner's pick of 26 Oct, shown beside the orbit): the owner on top, every
// manager under the person they report to, each team folded behind "N in team" until you open it.
// Drag a person onto their new manager to move them (the same rules and the same Undo as the ring view;
// on phones, the Org chart tab). Each top-level branch has one colour, taken from
// Inlooop's own tokens (pink is left out: here it means late). Wires are drawn from where the cards
// really are, so they stay right however the page wraps.

const BRANCH = [
  { plate: "bg-blue", line: "var(--color-blue)" },
  { plate: "bg-green-label", line: "var(--color-green-label)" },
  { plate: "bg-yellow-label", line: "var(--color-yellow-label)" },
  { plate: "bg-ink-2", line: "var(--color-ink-2)" },
];

type Node = { p: OrgPerson; kids: Node[]; branch: number };

function buildTree(chart: OrgChart) {
  const people = placed(chart);
  const ids = new Set(people.map((p) => p.id));
  const top = Math.min(...chart.levels.map((l) => l.position));
  const rank = (p: OrgPerson) => positionOf(chart, p.level_id);
  const byName = (a: OrgPerson, b: OrgPerson) =>
    a.full_name.localeCompare(b.full_name);
  const owner = people.find((p) => p.is_owner);
  const reported = (p: OrgPerson) => !!p.manager_id && ids.has(p.manager_id);
  // The top layer's other people report to nobody in the data; the owner stands above them.
  const tops = people
    .filter((p) => !p.is_owner && !reported(p) && rank(p) === top)
    .sort(byName);
  const loose = people
    .filter((p) => !p.is_owner && !reported(p) && rank(p) !== top)
    .sort(byName);
  const seen = new Set<string>();
  const grow = (p: OrgPerson, branch: number): Node => {
    seen.add(p.id); // a manager loop in the data can't recurse forever
    const kids = people
      .filter((k) => k.manager_id === p.id && !seen.has(k.id))
      .sort((a, b) => rank(a) - rank(b) || byName(a, b))
      .map((k) => grow(k, branch));
    return { p, kids, branch };
  };
  const heads = owner
    ? [
        ...people.filter((k) => k.manager_id === owner.id && !k.is_owner),
        ...tops,
      ]
    : tops;
  const branches = heads.map((h, i) => grow(h, i % BRANCH.length));
  const root: Node | null = owner
    ? { p: owner, kids: branches, branch: -1 }
    : null;
  if (owner) seen.add(owner.id);
  return {
    root,
    branches,
    loose,
    unplaced: chart.people.length - people.length,
  };
}

export function OrgTree({
  chart: saved,
  meId,
  onMove,
}: {
  chart: OrgChart;
  meId: string;
  onMove: (moves: OrgMove[], toast: string) => Promise<Result>;
}) {
  // What's on screen: the saved chart, plus a move still on its way.
  const [chart, setChart] = useState(saved);
  const [seen, setSeen] = useState(saved);
  if (saved !== seen) {
    setSeen(saved);
    setChart(saved);
  }
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; undo: OrgMove[] | null } | null>(null);
  const [error, setError] = useState("");
  const me = chart.people.find((x) => x.id === meId);
  const { root, branches, loose, unplaced } = useMemo(
    () => buildTree(chart),
    [chart],
  );
  const layers = useMemo(
    () => new Map(ordered(chart.levels).map((l) => [l.id, l.name])),
    [chart.levels],
  );
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const board = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const wires = useRef<SVGSVGElement>(null);
  const els = useRef(new Map<string, HTMLElement>());
  const scroller = useRef<HTMLDivElement>(null);
  // The tree is wider than the page once teams are open: start with the owner in view, not the left edge.
  const centre = () => {
    const sc = scroller.current;
    if (sc) sc.scrollLeft = (sc.scrollWidth - sc.clientWidth) / 2;
  };
  useEffect(centre, []);

  // Teams that fold: a manager whose people all have no team of their own.
  const folding: string[] = [];
  const walk = (n: Node) => {
    if (n.kids.length && n.kids.every((k) => !k.kids.length))
      folding.push(n.p.id);
    n.kids.forEach(walk);
  };
  (root ? [root] : branches).forEach(walk);
  const allOpen = folding.length > 0 && folding.every((id) => open.has(id));

  const toggle = (id: string) =>
    setOpen((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  // Saves a move; shows it at once, rolls back if the server says no (as the ring view does).
  async function apply(moves: OrgMove[], text: string, undoable = true) {
    if (!moves.length) return;
    const before = chart;
    const undo = moves.map((m) => {
      const q = before.people.find((x) => x.id === m.user)!;
      return { user: m.user, level: q.level_id, manager: q.manager_id, angle: q.orbit_angle };
    });
    setChart(applyMoves(before, moves));
    setError("");
    setToast(null);
    const res = await onMove(moves, text);
    if (!res.ok) {
      setChart(before);
      setError(res.error);
      return;
    }
    setToast({ text, undo: undoable ? undo : null });
  }
  const plan = (id: string, target: string) => planDrop(chart, me, id, target);
  const grab = (q: OrgPerson) =>
    canMove(me, q)
      ? {
          draggable: true,
          onDragStart: (e: DragEvent) => {
            e.dataTransfer.setData(DRAG_ID, q.id);
            e.dataTransfer.effectAllowed = "move";
            dragPicture(e);
            setDrag(q.id);
            setToast(null);
          },
          onDragEnd: () => {
            setDrag(null);
            setOver(null);
          },
        }
      : {};
  const aim = (id: string) => ({
    onDragOver: (e: DragEvent) => {
      if (!drag || !plan(drag, id)) return;
      e.preventDefault();
      if (over !== id) setOver(id);
    },
    onDragLeave: (e: DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as globalThis.Node | null)) setOver((o) => (o === id ? null : o));
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      const moves = drag ? plan(drag, id) : null;
      const who = drag;
      setDrag(null);
      setOver(null);
      if (moves && who) void apply(moves, describeMove(chart, who, moves));
    },
  });

  // While a person is being dragged, holding them near an edge slides the tree that way (and the page,
  // near the top or bottom), faster the closer to the edge: the manager you want is often off screen.
  // The browser only half does this for a scrolling box inside a page, so it is done here, a frame at a time.
  useEffect(() => {
    if (!drag) return;
    let x = -1;
    let y = -1;
    let frame = 0;
    const EDGE = 90;
    const FAST = 24;
    const track = (e: globalThis.DragEvent) => {
      x = e.clientX;
      y = e.clientY;
    };
    // How far to move for a pointer `pos` px along an axis `size` px long: 0 in the middle.
    const push = (pos: number, size: number) =>
      pos < EDGE ? -Math.ceil(((EDGE - Math.max(pos, 0)) / EDGE) * FAST) : pos > size - EDGE ? Math.ceil(((Math.min(pos, size) - (size - EDGE)) / EDGE) * FAST) : 0;
    const step = () => {
      const sc = scroller.current;
      if (sc && x >= 0) {
        const r = sc.getBoundingClientRect();
        if (y >= r.top && y <= r.bottom) sc.scrollLeft += push(x - r.left, r.width);
        const dy = push(y, window.innerHeight);
        if (dy) (document.fullscreenElement ?? document.scrollingElement)?.scrollBy(0, dy);
      }
      frame = requestAnimationFrame(step);
    };
    document.addEventListener("dragover", track);
    frame = requestAnimationFrame(step);
    return () => {
      document.removeEventListener("dragover", track);
      cancelAnimationFrame(frame);
    };
  }, [drag]);

  // Leaving or entering full screen reflows the page in one jump: hold the tree back for a moment, put
  // it back in the middle, and bring it in softly.
  useEffect(() => {
    const settle = () => {
      const st = stage.current;
      if (!st) return;
      const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
      st.style.transition = "none";
      st.style.opacity = "0";
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          centre();
          st.style.transition = calm ? "none" : "opacity 240ms ease-out";
          st.style.opacity = "1";
        }),
      );
    };
    document.addEventListener("fullscreenchange", settle);
    return () => document.removeEventListener("fullscreenchange", settle);
  }, []);

  useEffect(() => {
    const st = stage.current;
    const svg = wires.current;
    if (!st || !svg) return;
    const at = (el: Element) => {
      const b = st.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      return {
        l: r.left - b.left,
        t: r.top - b.top,
        b: r.bottom - b.top,
        cx: r.left + r.width / 2 - b.left,
        cy: r.top + r.height / 2 - b.top,
      };
    };
    const NS = "http://www.w3.org/2000/svg";
    const line = (d: string, stroke: string, w: number) => {
      const p = document.createElementNS(NS, "path");
      p.setAttribute("d", d);
      p.setAttribute("stroke", stroke);
      p.setAttribute("stroke-width", String(w));
      p.setAttribute("fill", "none");
      p.setAttribute("stroke-linecap", "round");
      svg.appendChild(p);
    };
    // Down, a soft S, down: the curve from a card's foot into the middle of its report's photo.
    const curve = (x1: number, y1: number, x2: number, y2: number) => {
      const k = (y2 - y1) * 0.55;
      return `M${x1},${y1} C${x1},${y1 + k} ${x2},${y2 - k} ${x2},${y2}`;
    };
    const draw = () => {
      svg.replaceChildren();
      const walkWires = (n: Node) => {
        const card = els.current.get(n.p.id);
        if (!card || !n.kids.length) return;
        const colour = n.branch < 0 ? "" : BRANCH[n.branch].line;
        const from = at(card);
        const team = n.kids.every((k) => !k.kids.length);
        if (team) {
          const chip = els.current.get(`chip:${n.p.id}`);
          const list = els.current.get(`list:${n.p.id}`);
          if (!chip || !list) return;
          const c = at(chip);
          const box = at(list);
          const stops = n.kids
            .map((k) => els.current.get(k.p.id))
            .filter((e): e is HTMLElement => !!e)
            .map(at);
          if (!stops.length) return;
          const x = box.l + 10;
          const top = box.t - 10;
          const last = stops[stops.length - 1];
          const r = 8;
          line(
            `M${c.cx},${c.b} L${c.cx},${top - r} Q${c.cx},${top} ${c.cx - r},${top} L${x + r},${top} Q${x},${top} ${x},${top + r} L${x},${last.cy - r} Q${x},${last.cy} ${x + r},${last.cy} L${last.l},${last.cy}`,
            colour,
            2,
          );
          stops
            .slice(0, -1)
            .forEach((s) => line(`M${x},${s.cy} L${s.l},${s.cy}`, colour, 2));
          return;
        }
        n.kids.forEach((k) => {
          const kid = els.current.get(k.p.id);
          if (!kid) return;
          const to = at(kid);
          // Into the middle of the photo, which sits on the card's top edge.
          line(
            curve(from.cx, from.b, to.cx, to.t + 25),
            BRANCH[k.branch].line,
            1.75,
          );
          walkWires(k);
        });
      };
      if (root) walkWires(root);
      else branches.forEach(walkWires);
    };
    draw();
    // Opening a team, a resize or a late font all change the layout: redraw from the new positions.
    const watch = new ResizeObserver(draw);
    watch.observe(st);
    void document.fonts.ready.then(draw);
    return () => watch.disconnect();
  }, [root, branches, open]);

  const card = (n: Node, big = false) => {
    const colour = n.branch < 0 ? "bg-ink" : BRANCH[n.branch].plate;
    const role = n.p.is_owner
      ? "Owner"
      : (n.p.level_id && layers.get(n.p.level_id)) || "";
    return (
      <div
        ref={(el) =>
          void (el ? els.current.set(n.p.id, el) : els.current.delete(n.p.id))
        }
        {...grab(n.p)}
        {...aim(n.p.id)}
        className={cn(
          "relative z-10 flex flex-col items-center",
          big ? "w-[168px]" : "w-[148px]",
          canMove(me, n.p) && "cursor-grab",
          drag === n.p.id && "opacity-50",
        )}
      >
        <Avatar
          person={n.p}
          size={big ? 58 : 50}
          className="z-10 -mb-[25px] text-16 shadow-solid"
        />
        <div
          className={cn(
            "flex w-full flex-col items-center gap-1.5 rounded-card bg-white px-2.5 pb-3 shadow-solid transition-shadow",
            big ? "pt-9" : "pt-[31px]",
            over === n.p.id && "ring-2 ring-blue",
          )}
        >
          <span
            title={n.p.full_name}
            className={cn(
              "w-full truncate rounded-full px-2 py-1.5 text-center text-13 font-medium text-white",
              colour,
            )}
          >
            {n.p.full_name}
          </span>
          <span className="text-12 text-ink-2">{role}</span>
        </div>
      </div>
    );
  };

  const branch = (n: Node, big = false): React.ReactNode => {
    const team = n.kids.length > 0 && n.kids.every((k) => !k.kids.length);
    return (
      <div
        key={n.p.id}
        className={cn("flex flex-col items-center", team && "min-w-[172px]")}
      >
        {card(n, big)}
        {team && (
          <>
            <button
              type="button"
              ref={(el) =>
                void (el
                  ? els.current.set(`chip:${n.p.id}`, el)
                  : els.current.delete(`chip:${n.p.id}`))
              }
              onClick={() => toggle(n.p.id)}
              aria-expanded={open.has(n.p.id)}
              {...aim(n.p.id)}
              className={cn(
                "press relative z-10 mt-3 inline-flex h-8 items-center gap-1.5 rounded-full bg-white px-3 text-12 text-ink-2",
                over === n.p.id ? "ring-2 ring-blue" : "ring-1 ring-line",
              )}
            >
              {n.kids.length} in team
              <ChevronDown
                className={cn(
                  "size-3 transition-transform",
                  open.has(n.p.id) && "rotate-180",
                )}
                strokeWidth={1.5}
                aria-hidden
              />
            </button>
            {open.has(n.p.id) && (
              <div
                ref={(el) =>
                  void (el
                    ? els.current.set(`list:${n.p.id}`, el)
                    : els.current.delete(`list:${n.p.id}`))
                }
                className="mt-[22px] flex flex-col gap-2.5 self-stretch pl-[26px]"
              >
                {n.kids.map((k) => (
                  <div
                    key={k.p.id}
                    ref={(el) =>
                      void (el
                        ? els.current.set(k.p.id, el)
                        : els.current.delete(k.p.id))
                    }
                    {...grab(k.p)}
                    {...aim(k.p.id)}
                    className={cn(
                      "relative z-10 flex w-[146px] items-center gap-2 rounded-field bg-white py-1.5 pl-1.5 pr-2.5 shadow-solid",
                      canMove(me, k.p) && "cursor-grab",
                      drag === k.p.id && "opacity-50",
                      over === k.p.id && "ring-2 ring-blue",
                    )}
                  >
                    <Avatar person={k.p} size={30} />
                    <span className="flex min-w-0 flex-col leading-tight">
                      <span
                        className="truncate text-13 font-medium"
                        title={k.p.full_name}
                      >
                        {k.p.full_name}
                      </span>
                      <span className="truncate text-11 text-ink-2">
                        {(k.p.level_id && layers.get(k.p.level_id)) || ""}
                      </span>
                    </span>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
        {n.kids.length > 0 && !team && (
          <div className="mt-[72px] flex items-start justify-center gap-7">
            {n.kids.map((k) => branch(k))}
          </div>
        )}
      </div>
    );
  };

  if (!root && !branches.length) {
    return (
      <p className="rounded-panel bg-white/40 p-6 text-15 text-ink">
        Nobody is placed on the org chart yet. Place people in Org chart first.
      </p>
    );
  }

  return (
    <>
      <Outline
        root={root}
        branches={branches}
        layers={layers}
        loose={loose}
        unplaced={unplaced}
      />
      <section
        ref={board}
        aria-label="Org chart as a tree"
        className="relative min-w-0 rounded-panel bg-white/40 p-4 pt-16 fullscreen:overflow-auto fullscreen:rounded-none fullscreen:bg-canvas fullscreen:p-6 fullscreen:pt-16 max-lg:hidden"
      >
        <FullScreenButton target={board} />
        {folding.length > 0 && (
          <button
            type="button"
            onClick={() => {
              setOpen(allOpen ? new Set() : new Set(folding));
              requestAnimationFrame(() => requestAnimationFrame(centre));
            }}
            className="press absolute left-4 top-4 z-10 inline-flex h-9 items-center rounded-full bg-white/90 px-3 text-13 text-ink shadow-solid"
          >
            {allOpen ? "Fold all teams" : "Open all teams"}
          </button>
        )}
        {chart.people.some((x) => canMove(me, x)) && (
          <p className="pointer-events-none absolute inset-x-0 top-[22px] mx-auto w-fit max-w-[40%] text-center text-13 text-ink-2 max-xl:hidden">
            Drag a person onto their new manager.
          </p>
        )}
        {drag && (
          <>
            <span aria-hidden className="pointer-events-none absolute inset-y-16 left-0 z-20 w-20 rounded-l-panel bg-linear-to-r from-ink/10 to-transparent" />
            <span aria-hidden className="pointer-events-none absolute inset-y-16 right-0 z-20 w-20 rounded-r-panel bg-linear-to-l from-ink/10 to-transparent" />
          </>
        )}
        <div ref={scroller} className="overflow-x-auto pb-2">
          <div
            ref={stage}
            className="relative mx-auto w-max min-w-full px-2 pt-2"
          >
            <svg
              ref={wires}
              aria-hidden
              className="pointer-events-none absolute inset-0 size-full overflow-visible"
            />
            <div className="relative flex justify-center">
              {root ? (
                branch(root, true)
              ) : (
                <div className="flex items-start gap-7">
                  {branches.map((b) => branch(b))}
                </div>
              )}
            </div>
          </div>
        </div>
        {(loose.length > 0 || unplaced > 0) && (
          <div className="mt-6 flex flex-col gap-1 text-13 text-ink-2">
            {loose.length > 0 && (
              <p>
                Not under anyone yet: {loose.map((p) => p.full_name).join(", ")}
                . Choose their manager in Org chart.
              </p>
            )}
            {unplaced > 0 && (
              <p>
                {unplaced} {unplaced === 1 ? "person isn’t" : "people aren’t"}{" "}
                on a layer yet. Place them in Org chart.
              </p>
            )}
          </div>
        )}
      </section>
      {(toast || error) && (
        // Bottom left, as every notice of this kind (MainScreen's toast).
        <div
          role="status"
          className="fixed bottom-[max(1.5rem,env(safe-area-inset-bottom))] left-3 z-40 flex max-w-[calc(100vw-1.5rem)] items-center gap-3 rounded-full bg-ink py-2 pl-5 pr-2 text-15 text-white shadow-lift sm:left-4 lg:left-6"
        >
          {error || toast?.text}
          {toast?.undo && !error && (
            <button type="button" onClick={() => void apply(toast.undo!, "Undone.", false)} className="press h-9 rounded-full bg-white/15 px-4">
              Undo
            </button>
          )}
          <button
            type="button"
            aria-label="Dismiss"
            onClick={() => {
              setToast(null);
              setError("");
            }}
            className="press grid size-9 place-items-center rounded-full"
          >
            <X className="size-4" strokeWidth={1.5} />
          </button>
        </div>
      )}
    </>
  );
}

// The same tree for phones and tablets: one row per person, each team indented under its manager on a
// spine in the branch's colour. A row with a team folds and opens it; the owner and their direct
// reports start open.
function Outline({
  root,
  branches,
  layers,
  loose,
  unplaced,
}: {
  root: Node | null;
  branches: Node[];
  layers: Map<string, string>;
  loose: OrgPerson[];
  unplaced: number;
}) {
  const heads = root ? [root] : branches;
  const withTeam: string[] = [];
  const walk = (n: Node) => {
    if (n.kids.length) withTeam.push(n.p.id);
    n.kids.forEach(walk);
  };
  heads.forEach(walk);
  // Open by default: the owner (the top of the tree).
  const [open, setOpen] = useState<ReadonlySet<string>>(
    () => new Set(root ? [root.p.id] : []),
  );
  const allOpen = withTeam.length > 0 && withTeam.every((id) => open.has(id));
  const toggle = (id: string) =>
    setOpen((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const row = (n: Node, depth: number): React.ReactNode => {
    const has = n.kids.length > 0;
    const isOpen = open.has(n.p.id);
    const line = n.branch < 0 ? "var(--color-ink)" : BRANCH[n.branch].line;
    const role = n.p.is_owner
      ? "Owner"
      : (n.p.level_id && layers.get(n.p.level_id)) || "";
    const face = (
      <>
        <Avatar
          person={n.p}
          size={depth === 0 ? 44 : 36}
          className="shrink-0 shadow-solid"
        />
        <span className="flex min-w-0 flex-1 flex-col text-left leading-tight">
          <span className="truncate text-15 font-medium">{n.p.full_name}</span>
          <span className="truncate text-13 text-ink-2">
            {has ? `${role} · ${n.kids.length} in team` : role}
          </span>
        </span>
        {has && (
          <ChevronDown
            className={cn(
              "size-4 shrink-0 text-ink-2 transition-transform",
              isOpen && "rotate-180",
            )}
            strokeWidth={1.5}
            aria-hidden
          />
        )}
      </>
    );
    return (
      <li key={n.p.id}>
        {has ? (
          <button
            type="button"
            onClick={() => toggle(n.p.id)}
            aria-expanded={isOpen}
            className="press flex min-h-14 w-full items-center gap-3 rounded-card bg-white px-3 py-2 shadow-solid"
          >
            {face}
          </button>
        ) : (
          <div className="flex min-h-14 w-full items-center gap-3 rounded-card bg-white px-3 py-2 shadow-solid">
            {face}
          </div>
        )}
        {has && isOpen && (
          <ul
            className="ml-5 mt-2 flex flex-col gap-2 border-l-2 pl-3"
            style={{
              borderColor:
                n.kids[0] && n.kids[0].branch >= 0
                  ? BRANCH[n.kids[0].branch].line
                  : line,
            }}
          >
            {n.kids.map((k) => row(k, depth + 1))}
          </ul>
        )}
      </li>
    );
  };

  return (
    <section
      aria-label="Org chart as an outline"
      className="flex flex-col gap-4 rounded-panel bg-white/40 p-4 lg:hidden"
    >
      {withTeam.length > 0 && (
        <button
          type="button"
          onClick={() => setOpen(allOpen ? new Set() : new Set(withTeam))}
          className="press self-start rounded-full bg-white/90 px-3 py-2 text-13 text-ink shadow-solid"
        >
          {allOpen ? "Fold all teams" : "Open all teams"}
        </button>
      )}
      <ul className="flex flex-col gap-2">{heads.map((h) => row(h, 0))}</ul>
      {(loose.length > 0 || unplaced > 0) && (
        <div className="flex flex-col gap-1 text-13 text-ink-2">
          {loose.length > 0 && (
            <p>
              Not under anyone yet: {loose.map((p) => p.full_name).join(", ")}.
              Choose their manager in Org chart.
            </p>
          )}
          {unplaced > 0 && (
            <p>
              {unplaced} {unplaced === 1 ? "person isn’t" : "people aren’t"} on
              a layer yet. Place them in Org chart.
            </p>
          )}
        </div>
      )}
    </section>
  );
}

// Fills the screen with the chart, for a company with a lot of people (the owner, 26 Oct). The browser
// does the work, so Esc leaves and the app keeps its state; the label follows what the browser is
// actually showing, not what we asked for. Hidden where the browser can't do it.
const onFullScreen = (fn: () => void) => {
  document.addEventListener("fullscreenchange", fn);
  return () => document.removeEventListener("fullscreenchange", fn);
};
const never = () => () => {};
const no = () => false;

function FullScreenButton({ target }: { target: React.RefObject<HTMLElement | null> }) {
  const can = useSyncExternalStore(never, () => document.fullscreenEnabled, no);
  const full = useSyncExternalStore(onFullScreen, () => document.fullscreenElement === target.current, no);
  if (!can) return null;
  const Icon = full ? Minimize2 : Maximize2;
  return (
    <button
      type="button"
      onClick={() => {
        if (full) void document.exitFullscreen();
        else void target.current?.requestFullscreen().catch(() => {});
      }}
      className="press absolute right-4 top-4 z-10 inline-flex h-9 items-center gap-2 rounded-full bg-white/90 px-3 text-13 text-ink shadow-solid"
    >
      <Icon className="size-4" strokeWidth={1.5} aria-hidden />
      {full ? "Leave full screen" : "Full screen"}
    </button>
  );
}
