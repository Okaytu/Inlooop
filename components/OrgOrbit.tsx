"use client";

import { ArrowDown, ArrowUp, ChevronDown, Lock, Search, X } from "lucide-react";
import { useRef, useState, type DragEvent, type FormEvent, type ReactNode } from "react";
import { angles, canMove, canTake, describeMove, leadersFor, ordered, placed, planMove, positionOf } from "@/lib/org";
import type { DepartmentState, Level, OrgChart, OrgMove, OrgPerson, Result, Role } from "@/lib/types";
import { cn, DRAG_ID, firstName } from "@/lib/utils";
import { Avatar, button } from "./ui";

// The org chart as an orbit (design/orgchart/PLAN.md; the canvas's Orbit D1 boards). Top management
// in the middle, each ring out the next layer, every team inside its leader's slice. Drag a face to a
// ring: it stays exactly where it's dropped and reports to the nearest face in the ring inside. Tap a
// face to light up its chain; pick a department to light up its people. Desktop only: phones get
// OrgList. Every change saves at once, with Undo.

export type LayerDraft = { id: string | null; name: string; tier: Role };

// Ring sizes, in % of the square orbit's width: the outer edge and the centre layer's edge.
const OUT = 46;
const IN = 14;

// The first three layers keep the app's tints (Top blue, Middle green, Lower yellow); layers you add
// alternate the two quiet greys.
function paint(layer: Level, layers: Level[]) {
  if (layer.position === 0) return { bg: "var(--color-blue-tint)", ink: "var(--color-blue-strong)", ring: "var(--color-blue-label)" };
  const firstManager = layers.find((l) => l.tier === "manager");
  const lastEmployee = layers.findLast((l) => l.tier === "employee");
  if (layer.id === firstManager?.id) return { bg: "var(--color-green-tint)", ink: "var(--color-green-strong)", ring: "var(--color-green-label)" };
  if (layer.id === lastEmployee?.id) return { bg: "var(--color-yellow-tint)", ink: "var(--color-yellow-strong)", ring: "var(--color-yellow-label)" };
  return layer.position % 2
    ? { bg: "var(--color-field)", ink: "var(--color-ink)", ring: "var(--color-ink-2)" }
    : { bg: "var(--color-tray)", ink: "var(--color-ink)", ring: "var(--color-ink-2)" };
}

// The chart as it'll be once these moves land (shown at once; the server has the final say).
export function applyMoves(chart: OrgChart, moves: OrgMove[]): OrgChart {
  const by = new Map(moves.map((m) => [m.user, m]));
  return {
    ...chart,
    people: chart.people.map((p) => {
      const m = by.get(p.id);
      if (!m) return p;
      const tier = chart.levels.find((l) => l.id === m.level)?.tier;
      return { ...p, level_id: m.level, manager_id: m.manager, orbit_angle: m.angle, role: tier ?? p.role };
    }),
  };
}

export function OrgOrbit({
  chart: saved,
  meId,
  onMove,
  onSaveLevels,
  onSetMember,
}: {
  chart: OrgChart;
  meId: string;
  onMove: (moves: OrgMove[], toast: string) => Promise<Result>;
  onSaveLevels: (levels: LayerDraft[]) => Promise<Result>;
  onSetMember: (departmentId: string, userId: string, state: DepartmentState) => Promise<Result>;
}) {
  // What's on screen: the saved chart, plus changes still on their way.
  const [chart, setChart] = useState(saved);
  const [seen, setSeen] = useState(saved);
  if (saved !== seen) {
    setSeen(saved);
    setChart(saved);
  }
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null); // a layer id, or "tray"
  const [selected, setSelected] = useState<string | null>(null);
  const [dept, setDept] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [toast, setToast] = useState<{ text: string; undo: OrgMove[] | null } | null>(null);
  const [error, setError] = useState("");
  const orbit = useRef<HTMLDivElement>(null);

  const me = chart.people.find((p) => p.id === meId);
  const layers = ordered(chart.levels);
  const n = layers.length;
  const edge = layers.map((_, i) => (n === 1 ? OUT : IN + ((OUT - IN) * i) / (n - 1)));
  const radius = edge.map((e, i) => (i === 0 ? e * 0.5 : (edge[i - 1] + e) / 2));
  const at = angles(chart);
  const on = placed(chart);
  const tray = chart.people.filter((p) => !p.level_id || positionOf(chart, p.level_id) < 0);
  const byId = (id: string | null) => chart.people.find((p) => p.id === id);
  const point = (p: OrgPerson) => {
    const a = (at[p.id] * Math.PI) / 180;
    const r = radius[positionOf(chart, p.level_id)];
    return { x: 50 + r * Math.cos(a), y: 50 + r * Math.sin(a) };
  };

  // Saves moves; shows them at once, rolls back if the server says no.
  async function apply(moves: OrgMove[], text: string, undoable = true) {
    if (!moves.length) return;
    const before = chart;
    const undo = moves.map((m) => {
      const p = before.people.find((x) => x.id === m.user)!;
      return { user: m.user, level: p.level_id, manager: p.manager_id, angle: p.orbit_angle };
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
  const moveTo = (personId: string, levelId: string | null, angle: number | null) => {
    const moves = planMove(chart, personId, levelId, angle);
    void apply(moves, describeMove(chart, personId, moves));
  };

  // Where a drag is over the orbit: which layer, and at what angle.
  function spot(e: DragEvent) {
    const r = orbit.current?.getBoundingClientRect();
    if (!r) return null;
    const x = ((e.clientX - r.left) / r.width) * 100 - 50;
    const y = ((e.clientY - r.top) / r.width) * 100 - 50;
    const i = edge.findIndex((ed) => Math.hypot(x, y) <= ed);
    return i < 0 ? null : { layer: layers[i], angle: (Math.atan2(y, x) * 180) / Math.PI };
  }
  const dragging = drag ? byId(drag) : undefined;
  const allowed = (layer: Level) => !!dragging && canMove(me, dragging) && canTake(me, layer);

  // What's lit: a selected face's chain (managers up to the middle, everyone under them), else a
  // department's people, else a search. The rest dims.
  let lit: Set<string> | null = null;
  if (selected) {
    lit = new Set([selected]);
    for (let b = byId(selected)?.manager_id ?? null; b; b = byId(b)?.manager_id ?? null) lit.add(b);
    const down = (id: string) => on.filter((k) => k.manager_id === id).forEach((k) => (lit!.add(k.id), down(k.id)));
    down(selected);
  } else if (dept) lit = new Set(chart.people.filter((p) => p.departments.some((d) => d.id === dept)).map((p) => p.id));
  else if (query.trim()) lit = new Set(chart.people.filter((p) => p.full_name.toLowerCase().includes(query.trim().toLowerCase())).map((p) => p.id));

  // Lines: each person to their manager; a department's people joined in a ring ("constellation").
  const line = (a: { x: number; y: number }, b: { x: number; y: number }) => ({
    left: a.x,
    top: a.y,
    len: Math.hypot(b.x - a.x, b.y - a.y),
    deg: (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI,
  });
  const lines = on
    .filter((p) => p.manager_id && on.some((m) => m.id === p.manager_id))
    .map((p) => {
      const strong = !!lit && !dept && lit.has(p.id) && lit.has(p.manager_id!);
      return { id: p.id, ...line(point(byId(p.manager_id)!), point(p)), style: strong ? "solid" : "faint", dim: !!lit && !strong };
    });
  const constellation =
    dept && !selected
      ? (() => {
          const ring = on.filter((p) => p.departments.some((d) => d.id === dept)).sort((a, b) => at[a.id] - at[b.id]);
          return ring.length > 1 ? ring.map((p, i) => ({ id: `c-${p.id}`, ...line(point(p), point(ring[(i + 1) % ring.length])) })) : [];
        })()
      : [];
  const litCount = lit?.size ?? 0;

  const sp = selected ? byId(selected) : undefined;
  const chain: string[] = [];
  for (let b = sp?.manager_id ?? null; b; b = byId(b)?.manager_id ?? null) chain.push(firstName(byId(b)?.full_name ?? ""));

  return (
    <div className="flex flex-wrap items-start gap-4">
      <aside className="flex w-[340px] flex-none flex-col gap-4 max-xl:w-full">
        <section className="rounded-card bg-white/90 p-[18px] shadow-solid">
          <label className="flex h-11 items-center gap-2 rounded-full border border-line bg-field px-4">
            <Search className="size-4 shrink-0 text-ink-2" strokeWidth={1.5} aria-hidden />
            <input
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setSelected(null);
                setDept(null);
              }}
              placeholder="Find a person"
              aria-label="Find a person"
              className="min-w-0 flex-1 bg-transparent text-15 outline-none placeholder:text-ink-2"
            />
          </label>
          {chart.departments.length > 0 && (
            <>
              <p className="mb-2 mt-4 text-13">Department</p>
              <div className="flex flex-wrap gap-1.5">
                {[{ id: null as string | null, name: "All" }, ...chart.departments].map((d) => (
                  <button
                    key={d.id ?? "all"}
                    type="button"
                    aria-pressed={dept === d.id}
                    onClick={() => {
                      setDept(d.id);
                      setSelected(null);
                    }}
                    className={cn("press h-9 rounded-full px-3 text-13", dept === d.id ? "bg-ink text-white" : "bg-white ring-1 ring-line")}
                  >
                    {d.name}
                  </button>
                ))}
              </div>
            </>
          )}
          <p className="mt-3 text-13 text-ink-2">
            {sp
              ? `${firstName(sp.full_name)}’s chain: ${litCount} ${litCount === 1 ? "person" : "people"} lit.`
              : dept
                ? `${chart.departments.find((d) => d.id === dept)?.name}: ${litCount} people, joined across layers.`
                : query.trim()
                  ? `${litCount} found.`
                  : "Tap a face to light up their chain. Drag a face to another ring to move them."}
          </p>
        </section>

        {sp ? (
          <PersonPanel
            chart={chart}
            me={me}
            person={sp}
            chain={chain}
            onLevel={(levelId) => moveTo(sp.id, levelId, null)}
            onManager={(managerId) => {
              const moves = planMove(chart, sp.id, sp.level_id, null, managerId);
              void apply(moves, describeMove(chart, sp.id, moves));
            }}
            onSetMember={onSetMember}
            onClose={() => setSelected(null)}
          />
        ) : (
          <Layers chart={chart} me={me} onSave={onSaveLevels} />
        )}
      </aside>
      <section aria-label="Org chart" className="min-w-0 flex-[999_1_560px] rounded-panel bg-white/40 p-4">
        {/* A square: every position below is a % of its width, so the orbit scales with the page. */}
        <div
          ref={orbit}
          onDragOver={(e) => {
            const s = drag ? spot(e) : null;
            if (!s || !allowed(s.layer)) return setOver(null);
            e.preventDefault();
            if (over !== s.layer.id) setOver(s.layer.id);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null);
          }}
          onDrop={(e) => {
            e.preventDefault();
            const s = spot(e);
            const id = drag;
            setDrag(null);
            setOver(null);
            if (id && s && allowed(s.layer)) moveTo(id, s.layer.id, s.angle);
          }}
          className="relative mx-auto aspect-square w-full max-w-[880px]"
        >
          {[...layers].reverse().map((l) => {
            const i = l.position;
            const c = paint(l, layers);
            return (
              <div
                key={l.id}
                aria-hidden
                className="absolute rounded-full shadow-[inset_0_0_0_1px_rgba(255,255,255,0.8)]"
                style={{
                  left: `${50 - edge[i]}%`,
                  top: `${50 - edge[i]}%`,
                  width: `${2 * edge[i]}%`,
                  height: `${2 * edge[i]}%`,
                  background: c.bg,
                  outline: over === l.id ? `2px dashed ${c.ink}` : "none",
                  outlineOffset: -4,
                }}
              />
            );
          })}
          {layers.map((l) => (
            <p
              key={l.id}
              className="pointer-events-none absolute -translate-x-1/2 whitespace-nowrap text-12 font-medium"
              style={{ left: "50%", top: `calc(${50 - edge[l.position]}% + 8px)`, color: paint(l, layers).ink }}
            >
              {l.name} · {on.filter((p) => p.level_id === l.id).length}
            </p>
          ))}
          {[...lines, ...constellation.map((c) => ({ ...c, style: "dashed" as const, dim: false }))].map((ln) => (
            <div
              key={ln.id}
              aria-hidden
              className="pointer-events-none absolute h-0 origin-top-left"
              style={{
                left: `${ln.left}%`,
                top: `${ln.top}%`,
                width: `${ln.len}%`,
                transform: `rotate(${ln.deg}deg)`,
                borderTop:
                  ln.style === "solid"
                    ? "2px solid var(--color-ink)"
                    : ln.style === "dashed"
                      ? "1.5px dashed var(--color-ink)"
                      : `1px solid color-mix(in srgb, var(--color-ink) ${ln.dim ? 8 : 22}%, transparent)`,
              }}
            />
          ))}
          {on.map((p) => {
            const pos = positionOf(chart, p.level_id);
            const size = pos === 0 ? 52 : pos === 1 ? 44 : on.filter((x) => x.level_id === p.level_id).length > 24 ? 32 : 36;
            const c = point(p);
            const movable = canMove(me, p);
            const isLit = !lit || lit.has(p.id);
            const showName = pos <= 1 || (!!lit && lit.has(p.id) && litCount <= 12);
            const layer = layers[pos];
            // The ring is a border, inside the face's own box: the browser's drag picture is a snapshot
            // of that box, and a ring drawn outside it (a shadow) came out cut off.
            const ringW = selected === p.id ? 4 : pos >= 2 ? 2 : 3;
            return (
              <div key={p.id}>
                <button
                  type="button"
                  draggable={movable}
                  onDragStart={(e) => {
                    if (!movable) return e.preventDefault();
                    e.dataTransfer.setData(DRAG_ID, p.id);
                    e.dataTransfer.effectAllowed = "move";
                    dragPicture(e);
                    setDrag(p.id);
                    setToast(null);
                  }}
                  onDragEnd={() => {
                    setDrag(null);
                    setOver(null);
                  }}
                  onClick={() => {
                    setSelected(selected === p.id ? null : p.id);
                    setDept(null);
                  }}
                  aria-pressed={selected === p.id}
                  aria-label={`${p.full_name}, ${layer.name}${p.is_owner ? ", owner" : ""}. Select to see their chain`}
                  title={p.full_name}
                  className={cn("absolute -translate-x-1/2 -translate-y-1/2 rounded-full transition-opacity", movable ? "cursor-grab" : "cursor-pointer")}
                  style={{
                    left: `${c.x}%`,
                    top: `${c.y}%`,
                    opacity: drag === p.id ? 0.5 : isLit ? 1 : 0.22,
                    border: `${ringW}px solid ${paint(layer, layers).ring}`,
                    boxShadow: "0 6px 16px rgba(0,0,0,.12)",
                  }}
                >
                  <Avatar person={p} size={size} className={cn("ring-0", pos === 0 ? "text-14" : pos === 1 ? "text-13" : "text-11")} />
                </button>
                {showName && (
                  <span
                    className="pointer-events-none absolute -translate-x-1/2 whitespace-nowrap rounded-full bg-white/95 px-2 text-12 shadow-solid transition-opacity"
                    style={{ left: `${c.x}%`, top: `calc(${c.y}% + ${size / 2 + ringW + 4}px)`, opacity: isLit ? 1 : 0.22 }}
                  >
                    {firstName(p.full_name)}
                  </span>
                )}
              </div>
            );
          })}
        </div>

        <div
          onDragOver={(e) => {
            if (!dragging || !canMove(me, dragging) || !dragging.level_id) return;
            e.preventDefault();
            setOver("tray");
          }}
          onDragLeave={() => over === "tray" && setOver(null)}
          onDrop={(e) => {
            e.preventDefault();
            const id = drag;
            setDrag(null);
            setOver(null);
            if (id && dragging?.level_id) moveTo(id, null, null);
          }}
          className={cn(
            "mt-4 flex min-h-24 flex-wrap items-center gap-4 rounded-card bg-white/80 px-5 py-3 ring-1 ring-line",
            over === "tray" && "outline-dashed outline-2 -outline-offset-4 outline-ink",
          )}
        >
          <div className="w-40 flex-none">
            <p className="text-15 font-medium">Not placed yet</p>
            <p className="text-13 text-ink-2">{tray.length ? `${tray.length} waiting` : "No one waiting"}</p>
          </div>
          {tray.map((p) => (
            <span key={p.id} className="flex flex-col items-center gap-1">
              <button
                type="button"
                draggable={canMove(me, p)}
                onDragStart={(e) => {
                  e.dataTransfer.setData(DRAG_ID, p.id);
                  dragPicture(e);
                  setDrag(p.id);
                  setToast(null);
                }}
                onDragEnd={() => {
                  setDrag(null);
                  setOver(null);
                }}
                onClick={() => setSelected(p.id)}
                aria-label={`${p.full_name}, not placed yet. Drag onto a ring, or select to place`}
                className="cursor-grab rounded-full border-2 border-line-strong"
              >
                <Avatar person={p} size={44} className="text-13 ring-0" />
              </button>
              <span className="text-12">{firstName(p.full_name)}</span>
            </span>
          ))}
          {!tray.length && <p className="text-14 text-ink-2">New people you invite with “Place later” wait here.</p>}
        </div>
      </section>

      {(toast || error) && (
        // Bottom left, as every notice of this kind (MainScreen's toast).
        <div role="status" className="fixed bottom-[max(1.5rem,env(safe-area-inset-bottom))] left-3 z-40 flex max-w-[calc(100vw-1.5rem)] items-center gap-3 rounded-full bg-ink py-2 pl-5 pr-2 text-15 text-white shadow-lift sm:left-4 lg:left-6">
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
    </div>
  );
}

const byIdIn = (chart: OrgChart, id: string | null) => chart.people.find((p) => p.id === id);

// The selected person: their layer, who they report to, their departments, their chain.
function PersonPanel({
  chart,
  me,
  person,
  chain,
  onLevel,
  onManager,
  onSetMember,
  onClose,
}: {
  chart: OrgChart;
  me: OrgPerson | undefined;
  person: OrgPerson;
  chain: string[];
  onLevel: (levelId: string) => void;
  onManager: (managerId: string) => void;
  onSetMember: (departmentId: string, userId: string, state: DepartmentState) => Promise<Result>;
  onClose: () => void;
}) {
  const movable = canMove(me, person);
  const layers = ordered(chart.levels);
  const leaders = leadersFor(chart, person.id, person.level_id);
  const team = chart.people.filter((p) => p.manager_id === person.id).length;
  const [deps, setDeps] = useState(person.departments);
  const [was, setWas] = useState(person.departments);
  if (person.departments !== was) {
    setWas(person.departments);
    setDeps(person.departments);
  }
  return (
    <section aria-labelledby="org-person" className="rounded-card bg-white/90 p-[18px] shadow-solid">
      <div className="flex items-center gap-3">
        <Avatar person={person} size={44} className="text-14" />
        <div className="min-w-0 flex-1">
          <h2 id="org-person" className="truncate text-18 font-medium">
            {person.full_name}
          </h2>
          <p className="text-13 text-ink-2">{layers.find((l) => l.id === person.level_id)?.name ?? "Not placed yet"}</p>
        </div>
        <button type="button" aria-label="Close" onClick={onClose} className="press grid size-11 place-items-center rounded-full text-ink-2 hover:bg-field">
          <X className="size-[18px]" strokeWidth={1.5} />
        </button>
      </div>
      {!movable && (
        <p className="mt-3 flex items-center gap-2 rounded-field bg-field px-3.5 py-2.5 text-14">
          <Lock className="size-4 shrink-0 text-ink-2" strokeWidth={1.5} aria-hidden />
          {person.is_owner ? "The owner always stays in the middle." : "Only the owner changes Top management."}
        </p>
      )}
      <p className="mb-2 mt-4 text-13">Layer</p>
      <div role="radiogroup" aria-label="Layer" className="flex flex-col gap-1.5">
        {layers.map((l) => {
          const on = person.level_id === l.id;
          return (
            <button
              key={l.id}
              type="button"
              role="radio"
              aria-checked={on}
              disabled={!movable || !canTake(me, l)}
              onClick={() => !on && onLevel(l.id)}
              className={cn(
                "press flex h-10 items-center justify-between rounded-full px-4 text-14 disabled:cursor-not-allowed",
                on ? "bg-ink text-white" : "bg-white ring-1 ring-line disabled:text-ink-2",
              )}
            >
              {l.name}
              <span className={cn("text-12", on ? "text-white/80" : "text-ink-2")}>{l.tier === "top_management" ? "Sees everything" : l.tier === "manager" ? "Sees their people’s tasks" : "Sees their own tasks"}</span>
            </button>
          );
        })}
      </div>
      {person.level_id && positionOf(chart, person.level_id) > 0 && (
        // The app's own field (as in the invite form): the browser's arrow sat on the edge.
        <label className="relative mt-4 flex h-[52px] items-center gap-3 rounded-full border border-line bg-field pl-5 pr-[18px] has-[:focus-visible]:outline-1 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ink-2">
          <span className="flex min-w-0 flex-1 flex-col leading-tight">
            <span className="text-12 text-ink-2">Reports to</span>
            <span className="truncate text-15">{byIdIn(chart, person.manager_id)?.full_name ?? "No one yet"}</span>
          </span>
          {movable && <ChevronDown className="size-4 shrink-0" strokeWidth={1.5} aria-hidden />}
          <select
            aria-label="Reports to"
            value={person.manager_id ?? ""}
            disabled={!movable}
            onChange={(e) => e.target.value && onManager(e.target.value)}
            className="absolute inset-0 cursor-pointer appearance-none opacity-0 disabled:cursor-default"
          >
            {!person.manager_id && <option value="">No one yet</option>}
            {leaders.map((m) => (
              <option key={m.id} value={m.id}>
                {m.full_name} · {layers.find((l) => l.id === m.level_id)?.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {chart.departments.length > 0 && (
        <>
          <p className="mb-2 mt-4 text-13">Departments</p>
          <div className="flex flex-wrap gap-2">
            {chart.departments.map((d) => {
              const mine = deps.find((x) => x.id === d.id);
              return (
                <button
                  key={d.id}
                  type="button"
                  aria-pressed={!!mine}
                  disabled={!movable && !me?.is_owner}
                  onClick={async () => {
                    const before = deps;
                    setDeps(mine ? deps.filter((x) => x.id !== d.id) : [...deps, { id: d.id, is_lead: false }]);
                    const res = await onSetMember(d.id, person.id, mine ? "out" : "member");
                    if (!res.ok) setDeps(before);
                  }}
                  className={cn("press h-9 rounded-full px-3.5 text-14", mine ? (mine.is_lead ? "bg-pink-label text-white" : "bg-ink text-white") : "bg-white ring-1 ring-line")}
                >
                  {d.name}
                  {mine?.is_lead && " · lead"}
                </button>
              );
            })}
          </div>
        </>
      )}
      <p className="mt-4 text-14">{chain.length ? `Reports to ${chain.join(" → ")}` : person.level_id ? "In the middle: reports to no one." : "Not placed yet."}</p>
      <p className="mt-1 text-14 text-ink-2">{team ? `Leads ${team} ${team === 1 ? "person" : "people"}` : "Leads no one yet"}</p>
    </section>
  );
}

// The layers, from the middle out: rename, reorder, remove empty ones, add your own.
function Layers({ chart, me, onSave }: { chart: OrgChart; me: OrgPerson | undefined; onSave: (levels: LayerDraft[]) => Promise<Result> }) {
  const layers = ordered(chart.levels);
  const [name, setName] = useState("");
  const [tier, setTier] = useState<Role>("manager");
  const [after, setAfter] = useState(layers[layers.length - 2]?.id ?? layers[0]?.id);
  const [error, setError] = useState("");
  const edit = !!me && (me.is_owner || me.role === "top_management");
  const draft = (): LayerDraft[] => layers.map((l) => ({ id: l.id, name: l.name, tier: l.tier }));
  // Going out from the middle, what a layer may do never goes back up.
  const fits = (list: LayerDraft[]) => {
    const rank = { top_management: 3, manager: 2, employee: 1 };
    return list.every((l, i) => (i === 0 ? l.tier === "top_management" : l.tier !== "top_management" && rank[l.tier] <= rank[list[i - 1].tier]));
  };
  async function save(list: LayerDraft[]) {
    if (!fits(list)) return setError("A layer that sees its people’s tasks can’t sit outside one that sees only its own.");
    setError("");
    const res = await onSave(list);
    if (!res.ok) setError(res.error);
  }
  function add(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    const list = draft();
    list.splice(list.findIndex((l) => l.id === after) + 1, 0, { id: null, name: name.trim(), tier });
    void save(list).then(() => setName(""));
  }
  return (
    <section aria-labelledby="org-layers" className="rounded-card bg-white/90 p-[18px] shadow-solid">
      <h2 id="org-layers" className="text-18 font-medium">
        Layers
      </h2>
      <p className="mb-2 mt-1 text-13 text-ink-2">From the middle out. People report to someone in a layer nearer the middle.</p>
      <ol>
        {layers.map((l, i) => {
          const count = chart.people.filter((p) => p.level_id === l.id).length;
          const c = paint(l, layers);
          return (
            <li key={l.id} className="flex min-h-11 items-center gap-1 border-t border-line">
              <span aria-hidden className="size-3.5 shrink-0 rounded-full" style={{ background: c.bg, boxShadow: `inset 0 0 0 2px ${c.ring}` }} />
              <input
                defaultValue={l.name}
                disabled={!edit}
                aria-label={`Name of the layer ${l.name}`}
                onBlur={(e) => {
                  const v = e.target.value.trim();
                  if (v && v !== l.name) void save(draft().map((d) => (d.id === l.id ? { ...d, name: v } : d)));
                  else e.target.value = l.name;
                }}
                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                className="ml-1 h-9 min-w-0 flex-1 rounded-icon bg-transparent px-1.5 text-14 hover:bg-field focus:bg-field"
              />
              <span className="w-5 text-right text-13 text-ink-2">{count}</span>
              <IconBtn label={`Move ${l.name} one ring in`} disabled={!edit || i <= 1} onClick={() => void save(swap(draft(), i, i - 1))}>
                <ArrowUp className="size-4" strokeWidth={1.5} />
              </IconBtn>
              <IconBtn label={`Move ${l.name} one ring out`} disabled={!edit || i === 0 || i === layers.length - 1} onClick={() => void save(swap(draft(), i, i + 1))}>
                <ArrowDown className="size-4" strokeWidth={1.5} />
              </IconBtn>
              <IconBtn
                label={i === 0 ? "The middle layer always stays" : count ? `Move ${l.name}’s people out first` : `Remove ${l.name}`}
                disabled={!edit || i === 0 || count > 0}
                onClick={() => void save(draft().filter((d) => d.id !== l.id))}
              >
                <X className="size-4" strokeWidth={1.5} />
              </IconBtn>
            </li>
          );
        })}
      </ol>
      {edit && (
        <form onSubmit={add} className="mt-3 flex flex-col gap-3 border-t border-line pt-3">
          <label className="block">
            <span className="mb-1.5 block text-13">New layer</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="For example, Supervisors"
              maxLength={40}
              className="h-11 w-full rounded-field border border-line bg-field px-3.5 text-15 placeholder:text-ink-2"
            />
          </label>
          <div role="radiogroup" aria-label="What its people can do">
            <span className="mb-1.5 block text-13">Its people can</span>
            <div className="flex flex-wrap gap-1.5">
              {(["manager", "employee"] as const).map((t) => (
                <button key={t} type="button" role="radio" aria-checked={tier === t} onClick={() => setTier(t)} className={pill(tier === t)}>
                  {t === "manager" ? "See their people’s tasks" : "See their own tasks"}
                </button>
              ))}
            </div>
          </div>
          <div role="radiogroup" aria-label="Goes after">
            <span className="mb-1.5 block text-13">Goes after</span>
            <div className="flex flex-wrap gap-1.5">
              {layers.map((l) => (
                <button key={l.id} type="button" role="radio" aria-checked={after === l.id} onClick={() => setAfter(l.id)} className={pill(after === l.id)}>
                  {l.name}
                </button>
              ))}
            </div>
          </div>
          <button type="submit" className={cn(button.primary, "self-start")}>
            Add layer
          </button>
        </form>
      )}
      {error && (
        <p role="alert" className="mt-2 text-13 text-pink-label">
          {error}
        </p>
      )}
    </section>
  );
}

// The face under the pointer while dragging: a plain copy of it, off screen. Left to itself the browser
// snapshots the face in place, and with the transform that centres it Chrome sometimes gave up and
// showed its own globe icon instead (or cut the ring off).
export function dragPicture(e: DragEvent) {
  const face = e.currentTarget as HTMLElement;
  const { width, height } = face.getBoundingClientRect();
  const copy = face.cloneNode(true) as HTMLElement;
  Object.assign(copy.style, { position: "fixed", left: "-1000px", top: "-1000px", transform: "none", opacity: "1", margin: "0" });
  document.body.appendChild(copy);
  e.dataTransfer.setDragImage(copy, width / 2, height / 2);
  setTimeout(() => copy.remove(), 0);
}

const pill = (on: boolean) => cn("press h-9 rounded-full px-3 text-13", on ? "bg-ink text-white" : "bg-white ring-1 ring-line");
const swap = <T,>(list: T[], a: number, b: number) => {
  const next = [...list];
  [next[a], next[b]] = [next[b], next[a]];
  return next;
};

function IconBtn({ label, disabled, onClick, children }: { label: string; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="press relative grid size-7 place-items-center rounded-full text-ink-2 before:absolute before:-inset-2 hover:bg-field hover:text-ink disabled:opacity-35"
    >
      {children}
    </button>
  );
}
