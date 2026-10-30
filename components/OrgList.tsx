"use client";

import { ChevronDown } from "lucide-react";
import { useOptimistic, useRef, useState, useTransition } from "react";
import { flushSync } from "react-dom";
import { canMove, canTake, describeMove, leadersFor, ordered, placed, planMove, positionOf } from "@/lib/org";
import type { Department, DepartmentState, OrgChart, OrgMove, OrgPerson, Result } from "@/lib/types";
import { cn, firstName } from "@/lib/utils";
import { LayerTag, layerLabel, stateIn, withMember } from "./DepartmentsGrid";
import { Avatar, button, ErrorText, labelText } from "./ui";

type Change = { kind: "move"; moves: OrgMove[] } | { kind: "member"; department: string; user: string; state: DepartmentState };

// Moves as the database makes them: the layer decides the role.
const moved = (c: OrgChart, moves: OrgMove[]): OrgChart => ({
  ...c,
  people: c.people.map((p) => {
    const m = moves.find((x) => x.user === p.id);
    if (!m) return p;
    const tier = c.levels.find((l) => l.id === m.level)?.tier;
    return { ...p, level_id: m.level, manager_id: m.manager, orbit_angle: m.angle, role: tier ?? p.role };
  }),
});

// The page behind the sheet stays still while it's open.
const lockScroll = (on: boolean) => void (document.body.style.overflow = on ? "hidden" : "");

// 44px to tap round the 36px chips and layer buttons.
const HIT = "relative before:absolute before:-inset-1";

// The org chart on phones: a section per layer from the centre out, each person under their
// manager's team. Tapping someone opens a sheet to change their layer, manager and departments;
// every change saves at once (the parent shows the toast with Undo).
export function OrgList({
  chart: saved,
  meId,
  onMove,
  onSetMember,
}: {
  chart: OrgChart;
  meId: string;
  onMove: (moves: OrgMove[], toast: string) => Promise<Result>;
  onSetMember: (departmentId: string, userId: string, state: DepartmentState) => Promise<Result>;
}) {
  // Changes show at once and last until the refreshed chart arrives; a failed one falls away by itself.
  const [chart, change] = useOptimistic(saved, (c: OrgChart, x: Change) =>
    x.kind === "move" ? moved(c, x.moves) : withMember(c, x.department, x.user, x.state),
  );
  const [, startSave] = useTransition();
  const [error, setError] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  const me = chart.people.find((p) => p.id === meId);
  const byId = (id: string | null) => chart.people.find((p) => p.id === id);
  const levels = ordered(chart.levels);
  const centre = levels[0]?.name ?? "Top management";
  const on = new Set(placed(chart).map((p) => p.id));
  // Centre layer first, then the owner, then by name; teams follow their leader's order.
  const at = (p: OrgPerson) => (on.has(p.id) ? positionOf(chart, p.level_id) : -1);
  const everyone = [...chart.people].sort(
    (a, b) => at(a) - at(b) || Number(b.is_owner) - Number(a.is_owner) || a.full_name.localeCompare(b.full_name),
  );
  const sections = [
    { id: "tray", title: "Not placed yet", people: everyone.filter((p) => !on.has(p.id)) },
    ...levels.map((l) => ({ id: l.id, title: l.name, people: everyone.filter((p) => on.has(p.id) && p.level_id === l.id) })),
  ].filter((s) => s.people.length);
  const teams = (list: OrgPerson[]) =>
    [
      { boss: undefined as OrgPerson | undefined, people: list.filter((p) => !byId(p.manager_id)) },
      ...everyone
        .filter((b) => list.some((p) => p.manager_id === b.id))
        .map((boss) => ({ boss, people: list.filter((p) => p.manager_id === boss.id) })),
    ].filter((g) => g.people.length);

  const person = openId ? byId(openId) : undefined;

  function save(x: Change, call: () => Promise<Result>) {
    setError("");
    startSave(async () => {
      change(x);
      try {
        const res = await call();
        if (!res.ok) setError(res.error);
      } catch {
        setError("Couldn’t save. Check your connection and try again.");
      }
    });
  }

  function place(p: OrgPerson, levelId: string | null, managerId?: string) {
    const moves = planMove(chart, p.id, levelId, null, managerId);
    save({ kind: "move", moves }, () => onMove(moves, describeMove(chart, p.id, moves)));
  }

  const setMember = (p: OrgPerson, d: Department, state: DepartmentState) =>
    save({ kind: "member", department: d.id, user: p.id, state }, () => onSetMember(d.id, p.id, state));

  function open(id: string) {
    setError("");
    flushSync(() => setOpenId(id)); // the sheet has its content before it opens, so focus lands inside it
    lockScroll(true);
    dialog.current?.showModal();
  }

  return (
    <div className="flex flex-col gap-4 rounded-panel bg-white p-3 shadow-solid">
      <p className="px-2 pt-1 text-14 text-ink">Tap a person to change their layer, manager or departments.</p>
      {error && !openId && (
        <div role="alert" className="px-2">
          <ErrorText id="org-error">{error}</ErrorText>
        </div>
      )}
      {sections.map((s) => (
        <section key={s.id} aria-labelledby={`org-${s.id}-title`} className="flex flex-col gap-1">
          <h2 id={`org-${s.id}-title`} className="flex items-baseline gap-2 px-2 text-15 font-medium">
            {s.title}
            <span className="text-13 font-normal text-ink-2">{s.people.length}</span>
          </h2>
          {teams(s.people).map((g) => (
            <div key={g.boss?.id ?? "none"}>
              {g.boss && <h3 className="px-2 pt-1 text-13 text-ink-2">{firstName(g.boss.full_name)}’s team</h3>}
              <ul className={cn(g.boss && "ml-4 border-l-[1.5px] border-line pl-1")}>
                {g.people.map((p) => {
                  const boss = byId(p.manager_id);
                  return (
                    <li key={p.id}>
                      <button
                        id={`org-${p.id}`}
                        type="button"
                        aria-haspopup="dialog"
                        onClick={() => open(p.id)}
                        className="flex min-h-[60px] w-full items-center gap-2.5 rounded-field px-2 py-2 text-left hover:bg-field focus-visible:-outline-offset-2"
                      >
                        <Avatar person={p} size={36} className="text-12" />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5">
                            <span className="truncate text-15">
                              {p.full_name}
                              {p.id === meId && " (you)"}
                            </span>
                            {on.has(p.id) && <LayerTag chart={chart} person={p} />}
                          </span>
                          {(boss || p.is_owner) && (
                            <span className="block text-13 text-ink-2">{boss ? `Reports to ${firstName(boss.full_name)}` : "Owner"}</span>
                          )}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </section>
      ))}

      {/* A bottom sheet: opaque, keeps focus inside and closes on Esc or a tap above it. */}
      <dialog
        ref={dialog}
        aria-labelledby="org-sheet-title"
        onClick={(e) => e.target === e.currentTarget && e.currentTarget.close()}
        onClose={() => {
          const id = openId;
          setOpenId(null);
          lockScroll(false);
          // Their row may have moved to another section, so the browser can't put focus back itself.
          requestAnimationFrame(() => document.getElementById(`org-${id}`)?.focus());
        }}
        className="inset-x-0 bottom-0 top-auto m-0 max-h-[92dvh] w-full max-w-none overflow-y-auto overscroll-contain rounded-t-panel border-0 bg-white p-0 text-ink shadow-lift backdrop:bg-ink/20 backdrop:backdrop-blur-soft night:backdrop:bg-canvas-bottom/60"
      >
        {person && (
          <Sheet
            chart={chart}
            me={me}
            person={person}
            centre={centre}
            error={error}
            onPlace={(levelId, managerId) => place(person, levelId, managerId)}
            onMember={(d, state) => setMember(person, d, state)}
            onDone={() => dialog.current?.close()}
          />
        )}
      </dialog>
    </div>
  );
}

function Sheet({
  chart,
  me,
  person: p,
  centre,
  error,
  onPlace,
  onMember,
  onDone,
}: {
  chart: OrgChart;
  me: OrgPerson | undefined;
  person: OrgPerson;
  centre: string;
  error: string;
  onPlace: (levelId: string | null, managerId?: string) => void;
  onMember: (d: Department, state: DepartmentState) => void;
  onDone: () => void;
}) {
  const levels = ordered(chart.levels);
  const layer = chart.levels.find((l) => l.id === p.level_id);
  const movable = canMove(me, p);
  const why = !me
    ? "You can’t change the org chart."
    : p.is_owner
      ? `The owner always stays in ${centre}.`
      : !movable
        ? `Only the owner changes ${centre}.`
        : "";
  const leaders = leadersFor(chart, p.id, p.level_id);
  const boss = chart.people.find((m) => m.id === p.manager_id);
  const levelName = (m: OrgPerson) => layerLabel(chart.levels.find((l) => l.id === m.level_id)?.name ?? "");

  return (
    <div className="flex flex-col gap-4 px-5 pb-[max(24px,env(safe-area-inset-bottom))] pt-2.5">
      <div aria-hidden className="mx-auto h-1 w-10 rounded-full bg-line" />
      <div className="flex items-center gap-3">
        <Avatar person={p} size={44} className="text-14" />
        <div className="min-w-0 flex-1">
          <h2 id="org-sheet-title" className="text-18 font-medium">
            {p.full_name}
          </h2>
          <p className="text-13 text-ink-2">
            {layer?.name ?? "Not placed yet"}
            {p.is_owner && " · Owner"}
          </p>
        </div>
      </div>
      {why && <p className="rounded-field bg-field px-3.5 py-2.5 text-14">{why}</p>}

      <fieldset className="min-w-0">
        <legend className={cn(labelText, "mb-2")}>Layer</legend>
        {/* Buttons, not radios: each choice saves, so arrow keys mustn't move people as they pass. */}
        <div className="flex flex-wrap gap-1 rounded-panel bg-tray p-1">
          {levels.map((l) => {
            const here = l.id === p.level_id;
            return (
              <button
                key={l.id}
                type="button"
                aria-pressed={here}
                disabled={!movable || !canTake(me, l)}
                onClick={() => !here && onPlace(l.id)}
                className={cn(
                  "relative h-9 flex-auto whitespace-nowrap rounded-full px-3 text-14 before:absolute before:inset-x-0 before:-inset-y-1",
                  here ? "bg-ink text-white" : "text-ink enabled:hover:bg-white disabled:text-ink-2",
                )}
              >
                {layerLabel(l.name)}
              </button>
            );
          })}
        </div>
        {movable && levels.some((l) => !canTake(me, l)) && (
          <p className="mt-2 text-13 text-ink-2">Only the owner moves people into {centre}.</p>
        )}
      </fieldset>

      {positionOf(chart, p.level_id) > 0 && (
        <label className="relative flex h-[52px] items-center gap-3 rounded-full border border-line bg-field pl-5 pr-[18px] has-[:focus-visible]:outline-1 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ink-2">
          <span className="flex flex-1 flex-col leading-tight">
            <span className="text-12 text-ink-2">Reports to</span>
            <span className="text-16">{boss?.full_name ?? (leaders.length ? "Choose" : "No one inside this layer yet")}</span>
          </span>
          {movable && leaders.length > 0 && <ChevronDown className="size-4" strokeWidth={1.5} aria-hidden />}
          <select
            aria-label="Reports to"
            value={p.manager_id ?? ""}
            disabled={!movable || !leaders.length}
            onChange={(e) => e.target.value && onPlace(p.level_id, e.target.value)}
            className="absolute inset-0 cursor-pointer appearance-none opacity-0 disabled:cursor-default"
          >
            {!leaders.some((m) => m.id === p.manager_id) && <option value={p.manager_id ?? ""}>{boss?.full_name ?? "Choose"}</option>}
            {leaders.map((m) => (
              <option key={m.id} value={m.id}>
                {m.full_name} · {levelName(m)}
              </option>
            ))}
          </select>
        </label>
      )}

      {chart.departments.length > 0 && (
        <fieldset className="min-w-0">
          <legend className={cn(labelText, "mb-2")}>Departments</legend>
          <div className="flex flex-wrap gap-2">
            {chart.departments.map((d) => {
              const state = stateIn(p, d.id);
              return (
                <button
                  key={d.id}
                  type="button"
                  aria-pressed={state !== "out"}
                  onClick={() => onMember(d, state === "out" ? "member" : "out")}
                  className={cn(
                    HIT,
                    "press h-9 rounded-full px-3.5 text-14",
                    state === "lead" ? "bg-pink-label text-white" : state === "member" ? "bg-ink text-white" : "bg-white text-ink ring-1 ring-inset ring-line",
                  )}
                >
                  {d.name}
                  {state === "lead" && " · Lead"}
                </button>
              );
            })}
          </div>
        </fieldset>
      )}

      {error && (
        <div role="alert">
          <ErrorText id="org-sheet-error">{error}</ErrorText>
        </div>
      )}
      <button type="button" onClick={onDone} className={cn(button.primary, "h-11 w-full")}>
        Done
      </button>
    </div>
  );
}
