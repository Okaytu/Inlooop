"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { blockSignIn, invite, removePerson, unblockSignIn } from "@/lib/data/admin";
import { requireMe } from "@/lib/data/auth";
import {
  createDepartment,
  deactivatePerson,
  deleteDepartment,
  getPerson,
  inviteDetails,
  movePeople,
  reactivatePerson,
  renameDepartment,
  saveLevels,
  setDepartmentMember,
  transferOwnership,
} from "@/lib/data/people";
import type { DepartmentState, OrgMove, Result, Role } from "@/lib/types";

const ROLES: Role[] = ["employee", "manager", "top_management"];
const NOT_ALLOWED = { ok: false, error: "Only Top Management can manage the team." } as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isId = (v: unknown): v is string => typeof v === "string" && UUID.test(v);
const idOrNull = (v: unknown) => v === null || isId(v);


// Everything here is Top Management only. The database enforces it again; this check matters
// most for the admin calls, which bypass the database rules.
async function topManagement() {
  const me = await requireMe();
  return me.role === "top_management" ? me : null;
}

// Where invite links should point: this site, as the browser reached it.
async function siteOrigin() {
  const h = await headers();
  return h.get("origin") ?? `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
}

export async function inviteMember(
  name: string,
  email: string,
  levelId: string | null, // the layer they join; null: place them later (the org chart's tray)
  managerId: string | null,
  note = "", // the inviter's own words, in the invite email
): Promise<Result<{ link: string | null; warning: string | null }>> {
  const me = await topManagement();
  if (!me) return NOT_ALLOWED;
  const made = await inviteOne(me, { name, email, levelId, managerId }, String(note), await siteOrigin());
  revalidatePath("/team");
  return "error" in made ? { ok: false, error: made.error } : { ok: true, link: made.link, warning: made.warning };
}

// Several people at once (Team › Invite › Several people). Someone whose manager is in the same list
// (managerEmail) is invited after them, so the list's order doesn't matter. Each person's own result:
// emailed (link null), a link to send, or why not.
export type BulkInvite = { name: string; email: string; levelId: string | null; managerId: string | null; managerEmail: string | null };
export type BulkResult = { email: string; link: string | null; warning: string | null; error: string | null };
export async function inviteMany(rows: BulkInvite[], note = ""): Promise<Result<{ results: BulkResult[] }>> {
  const me = await topManagement();
  if (!me) return NOT_ALLOWED;
  if (!Array.isArray(rows) || !rows.length || rows.length > 100) return { ok: false, error: "Invite between 1 and 100 people at a time." };
  const origin = await siteOrigin();
  const made = new Map<string, string>(); // email → their new id
  const results = new Map<string, BulkResult>();
  let left = rows.map((r) => ({ ...r, email: String(r?.email ?? "").trim().toLowerCase() }));
  while (left.length) {
    const ready = left.filter((r) => !r.managerEmail || made.has(String(r.managerEmail).toLowerCase()));
    if (!ready.length) break; // their managers couldn't be invited
    for (const r of ready) {
      const managerId = r.managerEmail ? made.get(String(r.managerEmail).toLowerCase())! : r.managerId;
      const res = await inviteOne(me, { ...r, managerId }, String(note), origin);
      if ("error" in res) results.set(r.email, { email: r.email, link: null, warning: null, error: res.error });
      else {
        made.set(r.email, res.userId);
        results.set(r.email, { email: r.email, link: res.link, warning: res.warning, error: null });
      }
    }
    left = left.filter((r) => !ready.includes(r));
  }
  for (const r of left) results.set(r.email, { email: r.email, link: null, warning: null, error: "Their manager couldn’t be invited." });
  revalidatePath("/team");
  return { ok: true, results: rows.map((r) => results.get(String(r?.email ?? "").trim().toLowerCase())!) };
}

// One invite: checks, the account and its link (emailed when a mail server is set up), then their place.
async function inviteOne(
  me: NonNullable<Awaited<ReturnType<typeof topManagement>>>,
  row: { name: string; email: string; levelId: string | null; managerId: string | null },
  note: string,
  origin: string,
): Promise<{ error: string } | { userId: string; link: string | null; warning: string | null }> {
  const fullName = String(row.name ?? "").trim().slice(0, 100);
  const address = String(row.email ?? "").trim().toLowerCase();
  if (!fullName || !/^\S+@\S+\.\S+$/.test(address) || !idOrNull(row.levelId) || !idOrNull(row.managerId)) {
    return { error: "Check the name, email and layer." };
  }
  const { layer, manager } = await inviteDetails(row.levelId, row.levelId ? row.managerId : null);
  const made = await invite(address, { full_name: fullName, invited_by: me.full_name }, origin, false, {
    name: fullName,
    inviter: { name: me.full_name },
    manager,
    layer,
    company: process.env.COMPANY_NAME?.trim() || null,
    note: note.trim().slice(0, 500) || null,
  });
  if ("error" in made) return { error: made.error! };
  // New accounts start with no layer; put them on theirs now.
  const error = row.levelId ? await movePeople([{ user: made.userId, level: row.levelId, manager: row.managerId, angle: null }]) : null;
  const placed = error && `Their place wasn’t saved (${error}). Set it on the org chart.`;
  return { userId: made.userId, link: made.link, warning: [made.warning, placed].filter(Boolean).join(" ") || null };
}

// Sends the invite again (or makes a fresh link; the old one stops working).
export async function resendInvite(id: string): Promise<Result<{ link: string | null }>> {
  const me = await topManagement();
  if (!me) return NOT_ALLOWED;
  const person = await getPerson(String(id));
  if (!person || person.deactivated_at) return { ok: false, error: "That person isn’t on the team." };
  if (person.joined_at) return { ok: false, error: `${person.full_name} has already joined.` };
  const { layer, manager } = await inviteDetails(person.level_id, person.level_id ? person.manager_id : null);
  const made = await invite(person.email, { full_name: person.full_name, invited_by: me.full_name }, await siteOrigin(), true, {
    name: person.full_name,
    inviter: { name: me.full_name },
    manager,
    layer,
    company: process.env.COMPANY_NAME?.trim() || null,
    note: null,
  });
  if ("error" in made) return { ok: false, error: made.error! };
  return { ok: true, link: made.link };
}

// Moving their work and blocking their sign-in are separate steps; a retry finishes the block
// even when the first try already deactivated them.
export async function deactivateMember(id: string, toId: string): Promise<Result> {
  if (!(await topManagement())) return NOT_ALLOWED;
  const moved = await deactivatePerson(String(id), String(toId));
  const gone = !!(await getPerson(String(id)))?.deactivated_at;
  const error = gone ? await blockSignIn(String(id)) : moved;
  revalidatePath("/team");
  return error ? { ok: false, error } : { ok: true };
}

// Brings a deactivated person back (Rejoin). Like deactivating, two steps: a retry opens their sign-in
// even when the first try already brought them back. The work moved to others stays with them.
export async function rejoinMember(id: string): Promise<Result> {
  if (!(await topManagement())) return NOT_ALLOWED;
  const back = await reactivatePerson(String(id));
  const active = (await getPerson(String(id)))?.deactivated_at === null;
  const error = active ? await unblockSignIn(String(id)) : back;
  revalidatePath("/team");
  return error ? { ok: false, error } : { ok: true };
}

// Removes a deactivated person for good, when they have no history in Inlooop (removePerson).
export async function removeMember(id: string): Promise<Result> {
  if (!(await topManagement())) return NOT_ALLOWED;
  const person = await getPerson(String(id));
  if (!person) return { ok: false, error: "That person isn’t on the team." };
  if (!person.deactivated_at) return { ok: false, error: "Deactivate them first." };
  const error = await removePerson(String(id));
  revalidatePath("/team");
  return error ? { ok: false, error } : { ok: true };
}

// The org chart. Every value comes from the browser, so each is checked here; the database checks who
// may move whom (the owner rules) and that everyone still reports to someone nearer the middle.
const BAD = { ok: false, error: "That change isn’t possible." } as const;
const done = (error: string | null): Result => {
  if (error) return { ok: false, error };
  revalidatePath("/team");
  return { ok: true };
};

export async function moveTeam(moves: OrgMove[]): Promise<Result> {
  if (!(await topManagement())) return NOT_ALLOWED;
  const ok =
    Array.isArray(moves) &&
    moves.length > 0 &&
    moves.length <= 500 &&
    moves.every((m) => m && isId(m.user) && idOrNull(m.level) && idOrNull(m.manager) && (m.angle === null || (Number.isFinite(m.angle) && Math.abs(m.angle) <= 720)));
  if (!ok) return BAD;
  return done(await movePeople(moves.map((m) => ({ user: m.user, level: m.level, manager: m.manager, angle: m.angle }))));
}

export async function saveTeamLevels(levels: { id: string | null; name: string; tier: Role }[]): Promise<Result> {
  if (!(await topManagement())) return NOT_ALLOWED;
  const ok =
    Array.isArray(levels) &&
    levels.length >= 1 &&
    levels.length <= 12 &&
    levels.every((l) => l && idOrNull(l.id) && typeof l.name === "string" && l.name.trim().length >= 1 && l.name.trim().length <= 40 && ROLES.includes(l.tier));
  if (!ok) return { ok: false, error: "Give every layer a name of up to 40 characters." };
  return done(await saveLevels(levels.map((l) => ({ id: l.id, name: l.name.trim(), tier: l.tier }))));
}

const deptName = (v: unknown) => (typeof v === "string" && v.trim().length >= 1 && v.trim().length <= 40 ? v.trim() : null);

export async function addDepartment(name: string): Promise<Result> {
  if (!(await topManagement())) return NOT_ALLOWED;
  const clean = deptName(name);
  return clean ? done(await createDepartment(clean)) : { ok: false, error: "Give the department a name of up to 40 characters." };
}

export async function renameTeamDepartment(id: string, name: string): Promise<Result> {
  if (!(await topManagement())) return NOT_ALLOWED;
  const clean = deptName(name);
  if (!isId(id)) return BAD;
  return clean ? done(await renameDepartment(id, clean)) : { ok: false, error: "Give the department a name of up to 40 characters." };
}

export async function removeDepartment(id: string): Promise<Result> {
  if (!(await topManagement())) return NOT_ALLOWED;
  return isId(id) ? done(await deleteDepartment(id)) : BAD;
}

export async function setTeamDepartment(departmentId: string, userId: string, state: DepartmentState): Promise<Result> {
  if (!(await topManagement())) return NOT_ALLOWED;
  if (!isId(departmentId) || !isId(userId) || !["out", "member", "lead"].includes(state)) return BAD;
  return done(await setDepartmentMember(departmentId, userId, state));
}

export async function handOverOwnership(userId: string): Promise<Result> {
  if (!(await topManagement())) return NOT_ALLOWED;
  return isId(userId) ? done(await transferOwnership(userId)) : BAD;
}
