"use client";

import { CalendarClock, Check, ChevronDown, Copy, Ellipsis, Trash2, Upload, UserCheck, UserX, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useOptimistic, useRef, useState, useTransition, type FormEvent } from "react";
import {
  addDepartment,
  deactivateMember,
  inviteMany,
  inviteMember,
  moveTeam,
  removeDepartment,
  rejoinMember,
  removeMember,
  renameTeamDepartment,
  resendInvite,
  saveTeamLevels,
  setTeamDepartment,
} from "@/app/(app)/team/actions";
import { checkList, readList, TEMPLATE } from "@/lib/bulkInvite";
import { leadersFor, ordered, planMove, positionOf } from "@/lib/org";
import { setAway } from "@/lib/data/browser";
import type { Bell, Me, Member, OrgChart, OrgMove } from "@/lib/types";
import { addDays, cn, firstName, matches, today, untilLabel } from "@/lib/utils";
import { DepartmentsGrid } from "./DepartmentsGrid";
import { OrgList } from "./OrgList";
import { OrgOrbit } from "./OrgOrbit";
import { OrgTree } from "./OrgTree";
import { TopBar } from "./TopBar";
import {
  Avatar,
  BackCrumb,
  Badge,
  button,
  DateField,
  ErrorText,
  field,
  IconButton,
  labelText,
  menuItem,
  Narrowed,
  Popover,
  ProgressEdge,
  ROLE,
  Steady,
  Tabs,
  useEdge,
} from "./ui";

type View = "people" | "chart" | "departments" | "tree";

// byEmail: invites go out by email (a mail server is set up, lib/mail.ts); otherwise Top Management
// gets links to send.
// chart: the org chart (layers, places, departments). People: the list, invites and deactivation;
// Org chart: the orbit (phones: a list); Departments: who's in which; Tree: the same chart top to bottom.
export function TeamScreen({
  me,
  bell,
  team: saved,
  chart,
  byEmail,
}: {
  me: Me;
  bell: Bell | null;
  team: Member[];
  chart: OrgChart;
  byEmail: boolean;
}) {
  // Manager changes show at once and last until the refreshed list arrives.
  const [team, addMove] = useOptimistic(saved, (list: Member[], mv: Pick<Member, "id" | "manager_id">) =>
    list.map((m) => (m.id === mv.id ? { ...m, ...mv } : m)),
  );
  const [, startMove] = useTransition();
  const [view, setView] = useState<View>("people");
  const router = useRouter();
  const [rowError, setRowError] = useState<{ id: string; text: string } | null>(null);
  const [q, setQ] = useState("");
  const [leaving, setLeaving] = useState<Member | null>(null);
  const [showDeactivated, setShowDeactivated] = useState(false);

  const current = team.filter((m) => m.status !== "deactivated");
  const shown = current.filter((m) => matches(q, m.full_name, m.email));
  const deactivated = team.filter((m) => m.status === "deactivated");
  // Grouped by reporting line: Top Management first, then everyone under each manager.
  const groups = [
    { id: "top", title: "Top Management", people: shown.filter((m) => m.role === "top_management") },
    ...current
      .filter((m) => m.role !== "employee")
      .map((boss) => ({
        id: boss.id,
        title: `Reports to ${boss.full_name}`,
        people: shown.filter((m) => m.manager_id === boss.id && m.role !== "top_management"),
      })),
    {
      id: "none",
      title: "No manager yet",
      people: shown.filter((m) => m.role !== "top_management" && !current.some((b) => b.id === m.manager_id)),
    },
  ].filter((g) => g.people.length);

  // The row can move to another group; keep keyboard focus on the select that was used.
  const refocus = (id: string | undefined) => {
    if (id) requestAnimationFrame(() => document.getElementById(id)?.focus());
  };

  // A row's layer or manager, saved with the org chart's own rules (lib/org.ts): someone moved to
  // another layer reports to the nearest leader inside, and their people follow.
  function place(m: Member, moves: OrgMove[]) {
    const focused = document.activeElement?.id;
    setRowError(null);
    startMove(async () => {
      const own = moves.find((x) => x.user === m.id);
      if (own) addMove({ id: m.id, manager_id: own.manager });
      refocus(focused);
      try {
        const res = await moveTeam(moves);
        if (!res.ok) setRowError({ id: m.id, text: res.error });
      } catch {
        setRowError({ id: m.id, text: "Couldn’t save. Check your connection and try again." });
      }
      refocus(focused);
    });
  }
  // An org chart change. A refusal reloads the chart too: it usually means the page is behind (someone
  // was moved or removed meanwhile), and the fresh chart shows why.
  const save = async (fn: () => Promise<{ ok: boolean; error?: string }>) => {
    try {
      const res = (await fn()) as { ok: true } | { ok: false; error: string };
      if (!res.ok) router.refresh();
      return res;
    } catch {
      return { ok: false as const, error: "Couldn’t reach the server. Check your connection and try again." };
    }
  };

  return (
    <>
      {/* Its search narrows the people list, which it shows if another view is open. */}
      <TopBar
        me={me}
        bell={bell}
        narrow={{
          noun: ["person", "people"],
          value: q,
          onChange: (v) => {
            setQ(v);
            if (v.trim()) setView("people");
          },
          found: shown.length,
        }}
      />
      <main className="mx-auto flex w-full max-w-[1440px] flex-col gap-6 px-3 pb-14 pt-6 sm:px-4 lg:px-6">
        {/* Back stays on the first line, under your photo: below 1024px the tabs take a line of their own. */}
        <div className="flex flex-wrap items-start gap-x-5 gap-y-4">
          <div className="min-w-0 flex-1">
            <h1 className="text-24 font-medium">Team</h1>
            <p className="text-15 text-ink">Invite people and choose who they report to.</p>
          </div>
          <BackCrumb end href="/" label="Tasks" className="lg:order-last" />
          <Tabs
            id="team-view"
            className="max-lg:basis-full lg:self-center"
            value={view}
            onChange={setView}
            tabs={[
              { value: "people", label: "People" },
              { value: "chart", label: "Org chart" },
              { value: "departments", label: "Departments" },
              { value: "tree", label: "Tree" },
            ]}
          />
        </div>

        {/* Another view never makes the page jump. */}
        <Steady on={view} className="flex flex-col gap-6">
          {view === "chart" && (
            <>
              <div className="max-lg:hidden">
                <OrgOrbit
                  chart={chart}
                  meId={me.id}
                  onMove={(moves) => save(() => moveTeam(moves))}
                  onSaveLevels={(levels) => save(() => saveTeamLevels(levels))}
                  onSetMember={(d, u, st) => save(() => setTeamDepartment(d, u, st))}
                />
              </div>
              <div className="lg:hidden">
                <OrgList
                  chart={chart}
                  meId={me.id}
                  onMove={(moves) => save(() => moveTeam(moves))}
                  onSetMember={(d, u, st) => save(() => setTeamDepartment(d, u, st))}
                />
              </div>
            </>
          )}
          {view === "tree" && <OrgTree chart={chart} meId={me.id} onMove={(moves) => save(() => moveTeam(moves))} />}
          {view === "departments" && (
            <DepartmentsGrid
              chart={chart}
              canEdit
              onSetMember={(d, u, st) => save(() => setTeamDepartment(d, u, st))}
              onCreate={(name) => save(() => addDepartment(name))}
              onRename={(id, name) => save(() => renameTeamDepartment(id, name))}
              onDelete={(id) => save(() => removeDepartment(id))}
            />
          )}

          <div className={cn("flex flex-wrap items-start gap-6", view !== "people" && "hidden")}>
            <InviteCard team={team} chart={chart} byEmail={byEmail} />

            <section
              aria-labelledby="people-title"
              className="flex min-w-0 flex-[999_1_560px] flex-col gap-5 rounded-panel bg-white/90 p-4 shadow-solid sm:p-6"
            >
              <div className="flex flex-wrap items-center gap-3">
                <h2 id="people-title" className="text-18 font-medium">
                  People
                </h2>
                <span className="text-13 text-ink-2">{q.trim() ? `${shown.length} of ${current.length} people` : `${current.length} people`}</span>
              </div>
              <Narrowed q={q} onClear={() => setQ("")} />

              {groups.map((g) => (
                <div key={g.id} className="flex flex-col gap-2">
                  <h3 className="text-13 text-ink-2">
                    {g.title} ({g.people.length})
                  </h3>
                  <ul className="flex flex-col gap-2">
                    {g.people.map((m) => (
                      <PersonRow
                        key={m.id}
                        m={m}
                        me={me}
                        byEmail={byEmail}
                        error={rowError?.id === m.id ? rowError.text : null}
                        chart={chart}
                        onLevel={(levelId) => place(m, planMove(chart, m.id, levelId, null))}
                        onManager={(id) => place(m, planMove(chart, m.id, chart.people.find((p) => p.id === m.id)?.level_id ?? null, null, id))}
                        onDeactivate={() => setLeaving(m)}
                      />
                    ))}
                  </ul>
                </div>
              ))}
              {!groups.length && <p className="py-6 text-center text-14 text-ink-2">No one matches “{q}”.</p>}

              {deactivated.length > 0 && (
                <div className="flex flex-col gap-2">
                  <button
                    type="button"
                    aria-expanded={showDeactivated}
                    onClick={() => setShowDeactivated((s) => !s)}
                    className="inline-flex h-9 items-center gap-1.5 self-start rounded-full px-3 text-14 text-ink-2 hover:bg-field hover:text-ink"
                  >
                    Deactivated ({deactivated.length})
                    <ChevronDown
                      className={cn("size-3.5 transition-transform", showDeactivated && "rotate-180")}
                      strokeWidth={1.5}
                      aria-hidden
                    />
                  </button>
                  {showDeactivated && (
                    <ul className="flex flex-col gap-2">
                      {deactivated.map((m) => (
                        <DeactivatedRow key={m.id} person={m} />
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </section>
          </div>
        </Steady>
      </main>

      {leaving && (
        <DeactivateDialog
          key={leaving.id}
          person={leaving}
          team={team}
          onCancel={() => setLeaving(null)}
          onConfirm={async (to) => {
            try {
              const res = await deactivateMember(leaving.id, to);
              if (res.ok) setLeaving(null);
              return res.ok ? null : res.error;
            } catch {
              return "Couldn’t reach the server. Check your connection and try again.";
            }
          }}
        />
      )}
    </>
  );
}

// Someone deactivated. Rejoin brings them back (their place on the team, their old password; the work
// moved to others stays there). Remove deletes them for good, which the server allows only when they
// have no history in Inlooop; otherwise it says why and they stay here.
function DeactivatedRow({ person }: { person: Member }) {
  const [busy, setBusy] = useState<"rejoin" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function run(kind: "rejoin" | "remove", ask: string) {
    if (!confirm(ask)) return;
    setBusy(kind);
    setError(null);
    try {
      const res = await (kind === "rejoin" ? rejoinMember : removeMember)(person.id);
      if (!res.ok) setError(res.error);
    } catch {
      setError("Couldn’t reach the server. Check your connection and try again.");
    }
    setBusy(null);
  }
  return (
    <li className="flex flex-col gap-1.5 rounded-field bg-field px-3 py-2.5">
      <div className="flex items-center gap-3">
        <span className="flex min-w-0 flex-1 items-center gap-3 opacity-70">
          <Avatar person={person} size={36} className="text-12" />
          <span className="min-w-0 flex-1">
            <span className="block text-15">{person.full_name}</span>
            <span className="block truncate text-13 text-ink-2">{person.email}</span>
          </span>
          <span className="text-13 text-ink-2 max-sm:hidden">Can’t sign in</span>
        </span>
        <button
          type="button"
          disabled={!!busy}
          onClick={() =>
            void run(
              "rejoin",
              `Bring ${person.full_name} back? They can sign in again with the password they had, and go back to their place on the team. Tasks moved to others stay with them.`,
            )
          }
          className="press inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3 text-14 text-ink hover:bg-white disabled:opacity-60"
        >
          <UserCheck className="size-4" strokeWidth={1.5} aria-hidden />
          {busy === "rejoin" ? "Bringing back…" : "Rejoin"}
        </button>
        <button
          type="button"
          disabled={!!busy}
          onClick={() => void run("remove", `Remove ${person.full_name} from Inlooop for good? This can’t be undone.`)}
          className="press inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3 text-14 text-pink-label hover:bg-pink-tint disabled:opacity-60"
        >
          <Trash2 className="size-4" strokeWidth={1.5} aria-hidden />
          {busy === "remove" ? "Removing…" : "Remove"}
        </button>
      </div>
      {error && (
        <div role="alert">
          <ErrorText id={`remove-${person.id}`}>{error}</ErrorText>
        </div>
      )}
    </li>
  );
}

// One person (name, email, layer, manager), or several at once from a pasted list (BulkInvite). With
// email on, an optional note goes into the invite email.
function InviteCard({ team, chart, byEmail }: { team: Member[]; chart: OrgChart; byEmail: boolean }) {
  const [mode, setMode] = useState<"one" | "many">("one");
  const edge = useEdge();
  return (
    <section
      aria-labelledby="invite-title"
      className={cn("relative rounded-panel bg-white shadow-solid", mode === "one" ? "flex-[1_1_400px] lg:max-w-[420px]" : "basis-full")}
    >
      {/* The tabs stay put under the title in both modes: the card widens for Several people, and
          tabs that moved with it would send the sliding pill flying across the card. */}
      <div className="flex flex-col items-start gap-3 px-4 pt-7 sm:px-[30px]">
        <h2 id="invite-title" className="text-18 font-medium">
          Invite people
        </h2>
        <Tabs
          id="invite-mode"
          value={mode}
          onChange={setMode}
          tabs={[
            { value: "one", label: "One person" },
            { value: "many", label: "Several people" },
          ]}
          className="w-full sm:w-auto"
        />
      </div>
      {mode === "one" ? <InviteOne team={team} chart={chart} byEmail={byEmail} edge={edge} /> : <BulkInvite team={team} chart={chart} byEmail={byEmail} edge={edge} />}
      <ProgressEdge phase={edge.phase} radius={28} />
    </section>
  );
}

function InviteOne({ team, chart, byEmail, edge }: { team: Member[]; chart: OrgChart; byEmail: boolean; edge: ReturnType<typeof useEdge> }) {
  const layers = ordered(chart.levels);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  // The layer they join ("" = place them later, from the org chart's tray).
  const [levelId, setLevelId] = useState(layers[layers.length - 1]?.id ?? "");
  const [managerId, setManagerId] = useState("");
  const [errors, setErrors] = useState<{ name?: string; email?: string; form?: string }>({});
  const [sent, setSent] = useState<{ name: string; link: string | null; warning: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const managers = levelId && positionOf(chart, levelId) > 0 ? leadersFor(chart, "", levelId) : [];
  const manager = managers.find((m) => m.id === managerId) ?? managers[0];

  async function submit(e: FormEvent) {
    e.preventDefault();
    const clean = email.trim().toLowerCase();
    const next = {
      name: name.trim() ? undefined : "Add their full name.",
      email: !/^\S+@\S+\.\S+$/.test(clean)
        ? "Enter a work email like name@company.com."
        : team.some((m) => m.email === clean)
          ? `${clean} is already on the team.`
          : undefined,
    };
    setErrors(next);
    setSent(null);
    if (next.name || next.email) return;
    setBusy(true);
    edge.start();
    try {
      const res = await inviteMember(name.trim(), clean, levelId || null, manager?.id ?? null, note);
      if (!res.ok) {
        edge.stop();
        setErrors({ form: res.error });
        return;
      }
      edge.finish();
      setSent({ name: firstName(name.trim()), link: res.link, warning: res.warning });
      setName("");
      setEmail("");
      setNote("");
    } catch {
      edge.stop();
      setErrors({ form: "Couldn’t reach the server. Check your connection and try again." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-[18px] px-4 pb-7 pt-5 sm:px-[30px]">

      <div className="flex flex-col gap-2">
        <label htmlFor="inv-name" className={labelText}>
          Full name
        </label>
        <input
          id="inv-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Kavya Menon"
          autoComplete="off"
          aria-invalid={!!errors.name}
          aria-describedby={errors.name ? "inv-name-error" : undefined}
          className={cn(field, "h-12 rounded-field")}
        />
        {errors.name && (
          <div role="alert">
            <ErrorText id="inv-name-error">{errors.name}</ErrorText>
          </div>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <label htmlFor="inv-email" className={labelText}>
          Work email
        </label>
        <input
          id="inv-email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="kavya@yourcompany.com"
          autoComplete="off"
          aria-invalid={!!errors.email}
          aria-describedby={errors.email ? "inv-email-error" : undefined}
          className={cn(field, "h-12 rounded-field")}
        />
        {errors.email && (
          <div role="alert">
            <ErrorText id="inv-email-error">{errors.email}</ErrorText>
          </div>
        )}
      </div>

      <div role="radiogroup" aria-labelledby="inv-layer" className="flex flex-col gap-2">
        <span id="inv-layer" className={labelText}>
          Layer
        </span>
        <div className="flex flex-wrap gap-1.5">
          {[...layers.map((l) => ({ id: l.id, name: l.name })), { id: "", name: "Place later" }].map((l) => (
            <button
              key={l.id || "later"}
              type="button"
              role="radio"
              aria-checked={levelId === l.id}
              onClick={() => setLevelId(l.id)}
              className={cn("press h-9 rounded-full px-3.5 text-14", levelId === l.id ? "bg-ink text-white" : "bg-field ring-1 ring-line")}
            >
              {l.name}
            </button>
          ))}
        </div>
        {!levelId && <p className="text-12 text-ink-2">They’ll wait in the org chart’s “Not placed yet” tray.</p>}
      </div>

      {manager && (
        <label className="relative flex h-[52px] cursor-pointer items-center gap-3 rounded-full border border-line bg-field pl-5 pr-[18px] has-[:focus-visible]:outline-1 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ink-2">
          <span className="flex flex-1 flex-col leading-tight">
            <span className="text-12 text-ink-2">Reports to</span>
            <span className="text-16">{manager.full_name}</span>
          </span>
          <ChevronDown className="size-4" strokeWidth={1.5} aria-hidden />
          <select
            aria-label="Reports to"
            value={manager.id}
            onChange={(e) => setManagerId(e.target.value)}
            className="absolute inset-0 cursor-pointer appearance-none opacity-0"
          >
            {managers.map((m) => (
              <option key={m.id} value={m.id}>
                {m.full_name}
              </option>
            ))}
          </select>
        </label>
      )}
      {byEmail && (
        <div className="flex flex-col gap-2">
          <label htmlFor="inv-note" className={labelText}>
            Add a note (optional)
          </label>
          <textarea
            id="inv-note"
            rows={2}
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Welcome aboard! Your first tasks are waiting."
            className={cn(field, "resize-none rounded-field py-3 leading-normal")}
          />
        </div>
      )}
      <p className="-mt-2 text-12 text-ink-2">
        {byEmail
          ? "They’ll get an email with a link to set their password. It works once, within 24 hours."
          : "You’ll get a link to send them. It works once, within 24 hours."}
      </p>

      {errors.form && (
        <div role="alert">
          <ErrorText id="inv-error">{errors.form}</ErrorText>
        </div>
      )}
      <button type="submit" disabled={busy} className={cn(button.primary, "h-11 w-full")}>
        {busy ? "Sending…" : "Send invite"}
      </button>
      <div role="status" className="-mt-2 min-h-5 text-13">
        {sent &&
          (sent.link ? (
            <div className="flex flex-col gap-2 rounded-field bg-field p-3.5">
              <p className="text-ink">Send {sent.name} this link. It works once, within 24 hours.</p>
              <CopyLink link={sent.link} />
            </div>
          ) : (
            <p className="text-green-label">Invite sent to {sent.name}.</p>
          ))}
        {sent?.warning && (
          <div role="alert">
            <ErrorText id="inv-warning">{sent.warning}</ErrorText>
          </div>
        )}
      </div>
    </form>
  );
}

// Several people from a pasted list or a CSV file (lib/bulkInvite.ts reads and checks it as they
// type). Lines with a problem wait; the rest go when they press Invite. Anyone without a layer or a
// manager of their own gets the defaults below the preview.
function BulkInvite({ team, chart, byEmail, edge }: { team: Member[]; chart: OrgChart; byEmail: boolean; edge: ReturnType<typeof useEdge> }) {
  const layers = ordered(chart.levels);
  const [text, setText] = useState("");
  const [levelId, setLevelId] = useState(layers[layers.length - 1]?.id ?? "");
  const [managerId, setManagerId] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ name: string; email: string; link: string | null; warning: string | null; error: string | null }[]>([]);
  const managers = levelId && positionOf(chart, levelId) > 0 ? leadersFor(chart, "", levelId) : [];
  const manager = managers.find((m) => m.id === managerId) ?? managers[0];
  const rows = checkList(readList(text), {
    levels: chart.levels,
    people: chart.people,
    emails: team.map((m) => m.email),
    defaults: { levelId: levelId || null, managerId: manager?.id ?? null },
  });
  const ready = rows.filter((r) => !r.problem);
  const layerName = (id: string | null) => layers.find((l) => l.id === id)?.name ?? "Place later";
  // Removes one line from the list (its "Remove" button).
  const drop = (email: string, name: string) =>
    setText((t) => readList(t).filter((l) => !(l.email === email && l.name === name)).map((l) => [l.name, l.email, l.layer, l.manager].filter(Boolean).join(", ")).join("\n"));

  async function send() {
    setBusy(true);
    setError("");
    edge.start();
    try {
      const res = await inviteMany(
        ready.map((r) => ({ name: r.name, email: r.email, levelId: r.levelId, managerId: r.managerId, managerEmail: r.managerEmail })),
        note,
      );
      if (!res.ok) {
        edge.stop();
        setError(res.error);
        return;
      }
      edge.finish();
      setDone(res.results.map((r, i) => ({ ...r, name: ready[i].name })));
      // What went stays in the results; what didn't stays in the list to fix and send again.
      const sent = new Set(res.results.filter((r) => !r.error).map((r) => r.email));
      setText((t) => readList(t).filter((l) => !sent.has(l.email)).map((l) => [l.name, l.email, l.layer, l.manager].filter(Boolean).join(", ")).join("\n"));
    } catch {
      edge.stop();
      setError("Couldn’t reach the server. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-[18px] px-4 pb-7 pt-5 sm:px-[30px]">
      <div className="flex flex-col gap-2">
        <label htmlFor="bulk-list" className={labelText}>
          Paste one person per line: name, email, and if you like their layer and who they report to
        </label>
        <textarea
          id="bulk-list"
          rows={5}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={"Kavya Menon, kavya@company.com, Lower, Parth\nRohan Shah, rohan@company.com, Middle"}
          className={cn(field, "resize-y rounded-field py-3 leading-relaxed")}
        />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-14 text-ink-2">or</span>
        <label className={cn(button.secondary, "h-10 cursor-pointer has-[:focus-visible]:outline-1 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ink-2")}>
          <Upload className="size-4" strokeWidth={1.5} aria-hidden />
          Upload a spreadsheet (CSV)
          <input
            type="file"
            accept=".csv,text/csv,text/plain"
            className="sr-only"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) setText(await file.text());
            }}
          />
        </label>
        <a href={`data:text/csv;charset=utf-8,${encodeURIComponent(TEMPLATE)}`} download="Inlooop invite list.csv" className="text-14 text-ink underline underline-offset-[3px]">
          Download the template
        </a>
      </div>
      <p className="-mt-2 text-12 text-ink-2">From Excel or Google Sheets: copy the rows and paste them above, or save the sheet as CSV.</p>

      {rows.length > 0 && (
        <div className="flex flex-col gap-2 border-t border-line pt-[18px]">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-15 font-medium">Preview</h3>
            {ready.length > 0 && <span className="rounded-full bg-green-tint px-2.5 py-1 text-13 text-green-strong">{ready.length} ready</span>}
            {rows.length > ready.length && <span className="rounded-full bg-pink-tint px-2.5 py-1 text-13 text-pink-strong">{rows.length - ready.length} to fix</span>}
          </div>
          <div aria-hidden className="hidden grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.3fr)] gap-x-3 px-3 text-13 text-ink-2 sm:grid">
            <span>Person</span>
            <span>Layer</span>
            <span>Reports to</span>
          </div>
          <ul aria-label="People to invite" className="flex flex-col gap-1.5">
            {rows.map((r, i) => (
              <li
                key={`${i}-${r.email}`}
                className={cn(
                  "grid gap-x-3 gap-y-1 rounded-field px-3 py-2.5 text-14 sm:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.3fr)] sm:items-center",
                  r.problem ? "bg-pink-tint" : "bg-field",
                )}
              >
                <span className="flex min-w-0 flex-col">
                  <span className="truncate font-medium">{r.name || "No name"}</span>
                  <span className={cn("truncate", r.problem ? "text-pink-strong" : "text-ink-2")}>{r.email || "No email"}</span>
                </span>
                <span className="text-ink-2 sm:text-ink">{r.problem ? "" : layerName(r.levelId)}</span>
                <span className="text-ink-2 sm:text-ink">{r.problem ? "" : (r.managerName ?? "")}</span>
                {r.problem ? (
                  <span className="flex flex-wrap items-center gap-x-3 text-pink-strong">
                    {r.problem}
                    <button type="button" onClick={() => drop(r.email, r.name)} className="underline underline-offset-[3px]">
                      Remove
                    </button>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 text-green-label">
                    <Check className="size-4" strokeWidth={1.5} aria-hidden />
                    Ready
                  </span>
                )}
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap items-center gap-2 text-14 text-ink-2">
            No layer given? They go in
            <RowSelect
              id="bulk-layer"
              label="Layer for people without one"
              value={levelId}
              options={[...layers.map((l) => ({ value: l.id, label: l.name })), { value: "", label: "Place later" }]}
              onChange={setLevelId}
            />
            {manager && (
              <>
                reporting to
                <RowSelect
                  id="bulk-manager"
                  label="Manager for people without one"
                  value={manager.id}
                  options={managers.map((m) => ({ value: m.id, label: m.full_name }))}
                  onChange={setManagerId}
                />
              </>
            )}
          </div>
        </div>
      )}

      {byEmail && (
        <div className="flex flex-col gap-2 border-t border-line pt-[18px]">
          <label htmlFor="bulk-note" className={labelText}>
            Add a note (optional)
          </label>
          <textarea
            id="bulk-note"
            rows={2}
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Welcome aboard! Your first tasks are waiting."
            className={cn(field, "resize-none rounded-field py-3 leading-normal")}
          />
          <p className="text-12 text-ink-2">It goes into everyone’s invite email, signed with your name.</p>
        </div>
      )}

      {error && (
        <div role="alert">
          <ErrorText id="bulk-error">{error}</ErrorText>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-4">
        <p className="min-w-[200px] flex-1 text-12 text-ink-2">
          {byEmail
            ? "Each person gets an email with a link to set their password. It works once, within 24 hours."
            : "You’ll get a link for each person to send them. Each works once, within 24 hours."}
          {rows.length > ready.length && " Lines to fix wait until they’re fixed."}
        </p>
        <button type="button" disabled={busy || !ready.length} onClick={() => void send()} className={cn(button.primary, "h-11 px-6")}>
          {busy ? "Inviting…" : `Invite ${ready.length || ""} ${ready.length === 1 ? "person" : "people"}`.replace("  ", " ")}
        </button>
      </div>

      {done.length > 0 && (
        <div role="status" className="flex flex-col gap-2 rounded-field bg-field p-3.5 text-14">
          {done.map((d) => (
            <div key={d.email} className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <span className="font-medium">{d.name}</span>
              {d.error ? (
                <span className="text-pink-label">{d.error}</span>
              ) : d.link ? (
                <>
                  <span className="text-ink-2">{d.warning ?? "Send them this link."}</span>
                  <CopyLink link={d.link} compact />
                </>
              ) : (
                <span className="text-green-label">Invite sent{d.warning ? `. ${d.warning}` : ""}</span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function PersonRow({
  m,
  me,
  byEmail,
  error,
  chart,
  onLevel,
  onManager,
  onDeactivate,
}: {
  m: Member;
  me: Me;
  byEmail: boolean;
  error: string | null;
  chart: OrgChart;
  onLevel: (levelId: string | null) => void;
  onManager: (id: string) => void;
  onDeactivate: () => void;
}) {
  const isMe = m.id === me.id;
  // Their place on the org chart: the layer decides what they can do; managers are people nearer the middle.
  const place = chart.people.find((p) => p.id === m.id);
  const layers = ordered(chart.levels);
  const layer = layers.find((l) => l.id === place?.level_id);
  const managers = place?.level_id ? leadersFor(chart, m.id, place.level_id) : [];
  const [link, setLink] = useState<string | null>(null);
  const [resend, setResend] = useState({ busy: false, note: "", failed: false });
  const away = m.away_until && m.away_until >= today();
  // Leave they couldn't set themselves (an unexpected absence): the day it runs to, while the row asks.
  const router = useRouter();
  const [leave, setLeave] = useState<string | null>(null);
  const [leaveNote, setLeaveNote] = useState({ busy: false, error: "" });
  async function saveLeave(until: string | null) {
    if (until !== null && (!until || until < today())) return setLeaveNote({ busy: false, error: "Pick today or a later day." });
    if (until && until > addDays(today(), 365)) return setLeaveNote({ busy: false, error: "That’s more than a year away. Check the year you typed." });
    setLeaveNote({ busy: true, error: "" });
    const failed = await setAway(m.id, until).catch(() => "Couldn’t save. Check your connection and try again.");
    setLeaveNote({ busy: false, error: failed ?? "" });
    if (failed) return;
    setLeave(null);
    router.refresh();
  }

  async function again() {
    setResend({ busy: true, note: "", failed: false });
    try {
      const res = await resendInvite(m.id);
      if (!res.ok) return setResend({ busy: false, note: res.error, failed: true });
      if (res.link) setLink(res.link);
      setResend({ busy: false, note: res.link ? "New link ready. The old one no longer works." : "Sent again.", failed: false });
    } catch {
      setResend({ busy: false, note: "Couldn’t reach the server. Try again.", failed: true });
    }
  }

  return (
    <li className="flex flex-wrap items-center gap-3 rounded-field bg-field px-3 py-2.5">
      <Avatar person={m} size={36} className="text-12" />
      <span className="flex min-w-[200px] flex-1 flex-col">
        <span className="flex flex-wrap items-center gap-2">
          <span className="text-15 font-medium">
            {m.full_name}
            {isMe && " (you)"}
          </span>
          {m.status === "invited" && (
            <Badge tone="yellow" className="h-6 px-2.5 text-12">
              Invited
            </Badge>
          )}
          {away && (
            <Badge tone="neutral" className="h-6 px-2.5 text-12">
              On leave till {untilLabel(m.away_until!)}
            </Badge>
          )}
        </span>
        <span className="truncate text-13 text-ink-2">{m.email}</span>
        {m.status === "active" && (m.open_assigned > 0 || m.late > 0) && (
          <span className="text-13 text-ink-2">
            {m.open_assigned} open
            {m.late > 0 && <span className="text-pink-label"> · {m.late} late</span>}
          </span>
        )}
      </span>
      {m.status === "invited" &&
        (link ? (
          <CopyLink link={link} compact autoFocus />
        ) : (
          <button
            type="button"
            onClick={again}
            disabled={resend.busy}
            className="h-9 rounded-full px-3 text-14 underline underline-offset-[3px] hover:bg-white disabled:opacity-60"
          >
            {resend.busy ? "Making a link…" : byEmail ? "Resend invite" : "New invite link"}
          </button>
        ))}
      {isMe ? (
        <>
          <Badge tone="neutral">{layer?.name ?? ROLE[m.role]}</Badge>
          {layer?.position === 0 && <span className="text-13 text-ink-2">No manager</span>}
        </>
      ) : (
        <>
          <RowSelect
            id={`layer-${m.id}`}
            label={`Layer for ${m.full_name}`}
            value={place?.level_id ?? ""}
            options={[...layers.map((l) => ({ value: l.id, label: l.name })), { value: "", label: "Not placed yet" }]}
            onChange={(v) => onLevel(v || null)}
          />
          {!layer ? null : layer.position === 0 ? (
            <span className="text-13 text-ink-2">No manager</span>
          ) : (
            <RowSelect
              id={`mgr-${m.id}`}
              label={`${m.full_name} reports to`}
              prefix="Reports to"
              value={m.manager_id ?? ""}
              options={managers.map((b) => ({ value: b.id, label: b.full_name }))}
              onChange={onManager}
            />
          )}
          <RowMenu name={m.full_name} onLeave={() => setLeave(away ? m.away_until : "")} onDeactivate={onDeactivate} />
        </>
      )}
      {leave !== null && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void saveLeave(leave);
          }}
          noValidate
          className="flex basis-full flex-wrap items-end gap-3 pt-1"
        >
          <label className="flex flex-col gap-1.5">
            <span className={labelText}>{firstName(m.full_name)} is on leave until (including)</span>
            <DateField
              min={today()}
              max={addDays(today(), 365)}
              value={leave}
              onChange={setLeave}
              autoFocus
              aria-invalid={!!leaveNote.error}
              aria-describedby={leaveNote.error ? `leave-${m.id}` : undefined}
              wrapperClassName="w-[200px]"
              className={cn(field, "h-11 rounded-field bg-white")}
            />
          </label>
          <button type="submit" disabled={leaveNote.busy} className={cn(button.primary, "h-11")}>
            {leaveNote.busy ? "Saving…" : "Save"}
          </button>
          {away && (
            <button type="button" disabled={leaveNote.busy} onClick={() => void saveLeave(null)} className={cn(button.secondary, "h-11")}>
              End leave
            </button>
          )}
          <button type="button" onClick={() => setLeave(null)} className={cn(button.secondary, "h-11")}>
            Cancel
          </button>
          {leaveNote.error && (
            <div role="alert" className="basis-full">
              <ErrorText id={`leave-${m.id}`}>{leaveNote.error}</ErrorText>
            </div>
          )}
        </form>
      )}
      {resend.note &&
        (resend.failed ? (
          <div role="alert" className="basis-full">
            <ErrorText id={`resend-${m.id}`}>{resend.note}</ErrorText>
          </div>
        ) : (
          <p role="status" className="basis-full text-13 text-ink-2">
            {resend.note}
          </p>
        ))}
      {error && (
        <div role="alert" className="basis-full">
          <ErrorText id={`err-${m.id}`}>{error}</ErrorText>
        </div>
      )}
    </li>
  );
}

// Compact pill with a native select on top (native pickers on phones, keyboard support for free).
function RowSelect<T extends string>({
  id,
  label,
  prefix,
  value,
  options,
  onChange,
}: {
  id: string;
  label: string;
  prefix?: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <label className="relative inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full bg-white pl-3.5 pr-3 text-14 ring-1 ring-line has-[:focus-visible]:outline-1 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ink-2">
      {prefix && <span className="text-ink-2">{prefix}</span>}
      {options.find((o) => o.value === value)?.label ?? "Choose"}
      <ChevronDown className="size-3.5" strokeWidth={1.5} aria-hidden />
      <select
        id={id}
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value as T)}
        className="absolute inset-0 cursor-pointer appearance-none opacity-0"
      >
        {!options.some((o) => o.value === value) && <option value={value}>Choose</option>}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function RowMenu({ name, onLeave, onDeactivate }: { name: string; onLeave: () => void; onDeactivate: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative ml-auto">
      <IconButton ghost label={`More for ${name}`} size={36} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Ellipsis className="size-[18px]" strokeWidth={1.5} />
      </IconButton>
      <Popover open={open} onClose={() => setOpen(false)} className="w-48">
        <button
          type="button"
          className={menuItem}
          onClick={() => {
            setOpen(false);
            onLeave();
          }}
        >
          <CalendarClock className="size-[18px]" strokeWidth={1.5} aria-hidden />
          Set leave…
        </button>
        <button
          type="button"
          className={cn(menuItem, "text-pink-label")}
          onClick={() => {
            setOpen(false);
            onDeactivate();
          }}
        >
          <UserX className="size-[18px]" strokeWidth={1.5} aria-hidden />
          Deactivate
        </button>
      </Popover>
    </div>
  );
}

// Native <dialog>: focus trap, Esc to close and an inert page behind come with the platform.
function DeactivateDialog({
  person,
  team,
  onCancel,
  onConfirm,
}: {
  person: Member;
  team: Member[];
  onCancel: () => void;
  onConfirm: (toId: string) => Promise<string | null>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const rank = { employee: 1, manager: 2, top_management: 3 };
  const candidates = team
    .filter((m) => m.status === "active" && m.id !== person.id && rank[m.role] >= rank[person.role])
    .sort((a, b) => Number(b.manager_id === person.manager_id) - Number(a.manager_id === person.manager_id));
  const [to, setTo] = useState(candidates[0]?.id ?? "");
  const first = firstName(person.full_name);
  const reports = team.filter((m) => m.status !== "deactivated" && m.manager_id === person.id).length;
  const target = candidates.find((c) => c.id === to);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  return (
    <dialog
      ref={dialog}
      onClose={onCancel}
      aria-labelledby="deact-title"
      aria-describedby="deact-desc"
      className="m-auto w-[min(480px,calc(100%-24px))] rounded-panel bg-white p-0 text-ink shadow-lift backdrop:bg-ink/20 backdrop:backdrop-blur-soft night:backdrop:bg-canvas-bottom/60"
    >
      <div className="flex flex-col gap-[18px] px-6 pb-6 pt-7 sm:px-[30px]">
        <div className="flex items-start justify-between gap-3">
          <h2 id="deact-title" className="text-22 font-medium leading-tight">
            Deactivate {person.full_name}?
          </h2>
          <IconButton label="Close" size={32} onClick={() => dialog.current?.close()}>
            <X className="size-4" strokeWidth={1.8} />
          </IconButton>
        </div>
        <p id="deact-desc" className="text-15 text-ink-2">
          {first} won’t be able to sign in anymore. Their messages and files stay in each task’s chat. Private tasks go back to the Top Management person who made them.
        </p>

        <label className="relative flex h-[52px] cursor-pointer items-center gap-3 rounded-full border border-line bg-field pl-5 pr-[18px] has-[:focus-visible]:outline-1 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ink-2">
          <span className="flex flex-1 flex-col leading-tight">
            <span className="text-12 text-ink-2">Move {first}’s open work to</span>
            <span className="text-16">{target ? `${target.full_name} (${ROLE[target.role]})` : "No one available"}</span>
          </span>
          <ChevronDown className="size-4" strokeWidth={1.5} aria-hidden />
          <select
            aria-label={`Move ${first}’s open work to`}
            value={to}
            onChange={(e) => setTo(e.target.value)}
            className="absolute inset-0 cursor-pointer appearance-none opacity-0"
          >
            {candidates.map((c) => (
              <option key={c.id} value={c.id}>
                {c.full_name} ({ROLE[c.role]})
              </option>
            ))}
          </select>
        </label>

        <ul className="flex flex-col gap-1.5 rounded-field bg-field px-4 py-3.5 text-14">
          <li className="flex justify-between gap-3">
            <span>Open tasks assigned to {first}</span>
            <span className="font-medium">{person.open_assigned}</span>
          </li>
          <li className="flex justify-between gap-3">
            <span>Open tasks {first} created</span>
            <span className="font-medium">{person.open_created}</span>
          </li>
          <li className="flex justify-between gap-3">
            <span>People who report to {first}</span>
            <span className="font-medium">{reports}</span>
          </li>
        </ul>

        {error && (
          <div role="alert">
            <ErrorText id="deact-error">{error}</ErrorText>
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-3 pt-0.5">
          <button type="button" onClick={() => dialog.current?.close()} className={cn(button.secondary, "h-11")}>
            Cancel
          </button>
          <button
            type="button"
            disabled={!to || busy}
            onClick={async () => {
              setBusy(true);
              setError((await onConfirm(to)) ?? "");
              setBusy(false);
            }}
            className="lift inline-flex h-11 items-center rounded-full bg-pink-tint px-5 text-15 text-pink-strong shadow-solid disabled:opacity-40"
          >
            {busy ? "Deactivating…" : `Deactivate ${first}`}
          </button>
        </div>
      </div>
    </dialog>
  );
}

// A one-time invite link with a copy button (used until email is set up).
function CopyLink({ link, compact = false, autoFocus = false }: { link: string; compact?: boolean; autoFocus?: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      autoFocus={autoFocus}
      onClick={async () => {
        await navigator.clipboard.writeText(link);
        setCopied(true);
      }}
      className={cn(button.secondary, compact ? "h-9 px-3.5 text-14" : "h-10 self-start")}
    >
      {copied ? <Check className="size-4" strokeWidth={1.5} aria-hidden /> : <Copy className="size-4" strokeWidth={1.5} aria-hidden />}
      {copied ? "Link copied" : "Copy invite link"}
    </button>
  );
}
