"use client";

import { Check, Trash2 } from "lucide-react";
import { useOptimistic, useState, useTransition, type FormEvent } from "react";
import { ordered, positionOf } from "@/lib/org";
import type { Department, DepartmentState, OrgChart, OrgPerson, Result, Role } from "@/lib/types";
import { cn, firstName } from "@/lib/utils";
import { Avatar, button, ErrorText, field, IconButton, TONE, type Tone } from "./ui";

// The seeded tiers keep their ring colours (Top blue, Middle green, Lower yellow).
const TIER: Record<Role, Tone> = { top_management: "blue", manager: "green", employee: "yellow" };
// "Top management" → "Top": tags and filters only need the first word of the seeded names.
export const layerLabel = (name: string) => name.replace(/\s+management$/i, "");

export function LayerTag({ chart, person }: { chart: OrgChart; person: OrgPerson }) {
  const level = chart.levels.find((l) => l.id === person.level_id);
  return (
    <span className={cn("shrink-0 rounded-full px-2 py-px text-12", level ? TONE[TIER[person.role]] : TONE.neutral)}>
      {level ? layerLabel(level.name) : "Not placed"}
    </span>
  );
}

export const stateIn = (p: OrgPerson, departmentId: string): DepartmentState => {
  const m = p.departments.find((d) => d.id === departmentId);
  return !m ? "out" : m.is_lead ? "lead" : "member";
};

// A department change as the server makes it: a new lead replaces the old one, who stays a member.
export const withMember = (chart: OrgChart, department: string, user: string, state: DepartmentState): OrgChart => ({
  ...chart,
  people: chart.people.map((p) => {
    if (p.id === user) {
      const rest = p.departments.filter((d) => d.id !== department);
      return { ...p, departments: state === "out" ? rest : [...rest, { id: department, is_lead: state === "lead" }] };
    }
    if (state !== "lead") return p;
    return { ...p, departments: p.departments.map((d) => (d.id === department ? { ...d, is_lead: false } : d)) };
  }),
});

const NEXT: Record<DepartmentState, DepartmentState> = { out: "member", member: "lead", lead: "out" };
const people = (n: number) => (n === 1 ? "1 person" : `${n} people`);
const HIT = "relative before:absolute before:-inset-1.5"; // 44px to tap round a 32px button

type Change =
  | { kind: "member"; department: string; user: string; state: DepartmentState }
  | { kind: "rename"; id: string; name: string }
  | { kind: "delete"; id: string };

// People × departments. Each circle cycles out → in (dark) → lead (red) → out, and saves at once.
export function DepartmentsGrid({
  chart: saved,
  canEdit,
  onSetMember,
  onCreate,
  onRename,
  onDelete,
}: {
  chart: OrgChart;
  canEdit: boolean;
  onSetMember: (departmentId: string, userId: string, state: DepartmentState) => Promise<Result>;
  onCreate: (name: string) => Promise<Result>;
  onRename: (id: string, name: string) => Promise<Result>;
  onDelete: (id: string) => Promise<Result>;
}) {
  // Changes show at once and last until the refreshed chart arrives; a failed one falls away by itself.
  const [chart, change] = useOptimistic(saved, (c: OrgChart, x: Change) =>
    x.kind === "member"
      ? withMember(c, x.department, x.user, x.state)
      : {
          ...c,
          departments:
            x.kind === "delete"
              ? c.departments.filter((d) => d.id !== x.id)
              : c.departments.map((d) => (d.id === x.id ? { ...d, name: x.name } : d)),
        },
  );
  const [, startSave] = useTransition();
  const [adding, startAdd] = useTransition();
  const [error, setError] = useState("");
  const [said, setSaid] = useState(""); // read aloud: the circle's new state
  const [filter, setFilter] = useState("all");
  const [newName, setNewName] = useState("");
  const [editing, setEditing] = useState<string | null>(null);

  const layers = ordered(chart.levels).filter((l) => chart.people.some((p) => p.level_id === l.id));
  const show = layers.some((l) => l.id === filter) ? filter : "all"; // the layer emptied: back to All
  // Centre layer first, people not placed yet last.
  const at = (p: OrgPerson) => (p.level_id && positionOf(chart, p.level_id) >= 0 ? positionOf(chart, p.level_id) : 1e9);
  const everyone = [...chart.people].sort((a, b) => at(a) - at(b) || a.full_name.localeCompare(b.full_name));
  const shown = everyone.filter((p) => show === "all" || p.level_id === show);
  const leadOf = (d: Department) => chart.people.find((p) => stateIn(p, d.id) === "lead");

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

  function tap(p: OrgPerson, d: Department) {
    const state = NEXT[stateIn(p, d.id)];
    const was = leadOf(d);
    const who = firstName(p.full_name);
    setSaid(
      state === "member"
        ? `${who} added to ${d.name}.`
        : state === "lead"
          ? `${who} now leads ${d.name}${was ? ` (was ${firstName(was.full_name)})` : ""}.`
          : `${who} taken out of ${d.name}.`,
    );
    save({ kind: "member", department: d.id, user: p.id, state }, () => onSetMember(d.id, p.id, state));
  }

  function rename(d: Department, value: string) {
    setEditing(null);
    const name = value.trim();
    if (name && name !== d.name) save({ kind: "rename", id: d.id, name }, () => onRename(d.id, name));
  }

  function remove(d: Department) {
    if (!confirm(`Delete ${d.name}? No one is in it.`)) return;
    document.getElementById("dept-new")?.focus(); // the button goes away
    save({ kind: "delete", id: d.id }, () => onDelete(d.id));
  }

  function add(e: FormEvent) {
    e.preventDefault();
    const name = newName.trim();
    if (!name) return;
    setError("");
    startAdd(async () => {
      try {
        const res = await onCreate(name);
        if (res.ok) setNewName("");
        else setError(res.error);
      } catch {
        setError("Couldn’t save. Check your connection and try again.");
      }
    });
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* On the canvas, so ink (ink-2 is under 4.5:1 there). */}
        <p className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-15 text-ink">
          {canEdit && <span>Tap once to add, again to make them the lead, a third time to take them out.</span>}
          <span className="inline-flex items-center gap-1.5 text-13">
            <span aria-hidden className="size-3.5 rounded-full bg-ink" />
            In it
          </span>
          <span className="inline-flex items-center gap-1.5 text-13">
            <span aria-hidden className="size-3.5 rounded-full bg-pink-label" />
            Lead
          </span>
        </p>
        {layers.length > 1 && (
          // Real radios: arrow keys move between layers; a filter can change as you go.
          <fieldset className="min-w-0">
            <legend className="sr-only">Show layer</legend>
            <div className="flex flex-wrap gap-1 rounded-panel bg-tray p-1">
              {[{ id: "all", name: "All" }, ...layers].map((o) => (
                <label
                  key={o.id}
                  className={cn(
                    "relative grid h-9 cursor-pointer place-items-center whitespace-nowrap rounded-full px-4 text-14 before:absolute before:inset-x-0 before:-inset-y-1 has-[:focus-visible]:outline-1 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ink-2",
                    o.id === show ? "bg-ink text-white" : "text-ink hover:bg-white",
                  )}
                >
                  <input type="radio" name="dept-layer" value={o.id} checked={o.id === show} onChange={() => setFilter(o.id)} className="sr-only" />
                  {layerLabel(o.name)}
                </label>
              ))}
            </div>
          </fieldset>
        )}
      </div>

      <section aria-label="Departments" className="overflow-hidden rounded-panel bg-white shadow-solid">
        {error && (
          <div role="alert" className="px-4 pt-4 sm:px-5">
            <ErrorText id="dept-error">{error}</ErrorText>
          </div>
        )}
        <p role="status" className="sr-only">
          {said}
        </p>
        {/* Phones scroll the table sideways; names stay put. */}
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-15">
            <thead>
              <tr className="border-b border-line">
                <th
                  scope="col"
                  className="sticky left-0 z-10 min-w-44 bg-white px-4 pb-3.5 pt-5 text-left align-bottom text-13 font-normal text-ink-2 sm:min-w-[260px] sm:px-5"
                >
                  {show === "all" ? people(everyone.length) : `${shown.length} of ${people(everyone.length)}`}
                </th>
                {/* Layers in a column of their own, so the tags line up whatever the name's length. */}
                <th scope="col" className="px-3 pb-3.5 pt-5 text-left align-bottom text-13 font-normal text-ink-2">
                  Layer
                </th>
                {chart.departments.map((d) => {
                  const count = chart.people.filter((p) => stateIn(p, d.id) !== "out").length;
                  const lead = leadOf(d);
                  return (
                    <th key={d.id} scope="col" className="min-w-32 px-3 pb-3.5 pt-[18px] text-center align-bottom font-normal sm:min-w-[170px]">
                      {editing === d.id ? (
                        // Uncontrolled: Enter and Esc both end in blur, which saves only a changed name.
                        <input
                          autoFocus
                          defaultValue={d.name}
                          maxLength={40}
                          aria-label={`Rename ${d.name}`}
                          onFocus={(e) => e.currentTarget.select()}
                          onBlur={(e) => rename(d, e.currentTarget.value)}
                          onKeyDown={(e) => {
                            if (e.key !== "Enter" && e.key !== "Escape") return;
                            e.preventDefault();
                            if (e.key === "Escape") e.currentTarget.value = d.name;
                            e.currentTarget.blur();
                            requestAnimationFrame(() => document.getElementById(`dept-${d.id}`)?.focus());
                          }}
                          className={cn(field, "h-11 rounded-full text-center")}
                        />
                      ) : canEdit ? (
                        <button
                          id={`dept-${d.id}`}
                          type="button"
                          title={`Rename ${d.name}`}
                          onClick={() => setEditing(d.id)}
                          className="relative text-15 font-medium underline-offset-[3px] before:absolute before:inset-x-0 before:-inset-y-3 hover:underline"
                        >
                          {d.name}
                        </button>
                      ) : (
                        <span className="block text-15 font-medium">{d.name}</span>
                      )}
                      <span className="block text-13 text-ink-2">{count ? people(count) : "No one yet"}</span>
                      <span className="block text-12 text-ink-2">{lead ? `Led by ${firstName(lead.full_name)}` : "No lead yet"}</span>
                      {canEdit && !count && (
                        <IconButton label={`Delete ${d.name}`} size={32} onClick={() => remove(d)} className={cn(HIT, "mx-auto mt-1.5")}>
                          <Trash2 className="size-4" strokeWidth={1.5} />
                        </IconButton>
                      )}
                    </th>
                  );
                })}
                <td className="w-full min-w-[220px] px-4 py-3.5 align-bottom sm:px-5">
                  {canEdit && (
                    <form onSubmit={add} className="flex gap-2">
                      <input
                        id="dept-new"
                        value={newName}
                        onChange={(e) => setNewName(e.target.value)}
                        maxLength={40}
                        placeholder="New department"
                        aria-label="New department name"
                        autoComplete="off"
                        className={cn(field, "h-11 min-w-0 flex-1 rounded-full")}
                      />
                      <button type="submit" disabled={adding} className={cn(button.primary, "h-11 px-4 disabled:opacity-60")}>
                        {adding ? "Adding…" : "Add"}
                      </button>
                    </form>
                  )}
                </td>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {shown.map((p) => {
                const mine = chart.departments.filter((d) => stateIn(p, d.id) !== "out").length;
                return (
                  <tr key={p.id} className="group hover:bg-field">
                    <th scope="row" className="sticky left-0 z-10 bg-white px-4 py-2 text-left font-normal group-hover:bg-field sm:px-5">
                      <span className="flex items-center gap-2.5">
                        <Avatar person={p} size={32} />
                        <span className="min-w-0">{p.full_name}</span>
                      </span>
                    </th>
                    <td className="whitespace-nowrap px-3 py-2">
                      <LayerTag chart={chart} person={p} />
                    </td>
                    {chart.departments.map((d) => (
                      <td key={d.id} className="px-3 py-1 text-center">
                        <Circle person={p} department={d} state={stateIn(p, d.id)} onTap={canEdit ? () => tap(p, d) : undefined} />
                      </td>
                    ))}
                    <td className="w-full px-4 py-1 text-13 text-ink-2 sm:px-5">
                      {mine > 1 ? `In ${mine} departments` : mine ? "" : "No department yet"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

// One person in one department: an empty ring, dark with a tick (in it) or red with a tick (lead).
// Without onTap it only shows the state.
function Circle({
  person,
  department,
  state,
  onTap,
}: {
  person: OrgPerson;
  department: Department;
  state: DepartmentState;
  onTap?: () => void;
}) {
  const now =
    state === "lead"
      ? `${person.full_name} leads ${department.name}`
      : state === "member"
        ? `${person.full_name} is in ${department.name}`
        : `${person.full_name} isn’t in ${department.name}`;
  const dot = (
    <span
      aria-hidden
      className={cn(
        "grid size-[26px] place-items-center rounded-full text-white",
        state === "lead" ? "bg-pink-label" : state === "member" ? "bg-ink" : "ring-[1.5px] ring-inset ring-muted",
      )}
    >
      {state !== "out" && <Check className="size-3.5" strokeWidth={2} />}
    </span>
  );
  if (!onTap)
    return (
      <span role="img" aria-label={now} title={now} className="mx-auto grid size-11 place-items-center">
        {dot}
      </span>
    );
  const label = `${now}. ${state === "out" ? "Tap to add them" : state === "member" ? "Tap to make them the lead" : "Tap to take them out"}`;
  return (
    <button type="button" aria-label={label} title={label} onClick={onTap} className="press mx-auto grid size-11 place-items-center rounded-full hover:bg-tray">
      {dot}
    </button>
  );
}
