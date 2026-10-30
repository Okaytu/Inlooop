import "server-only";
import type { Dashboard, DashTask, Department, DepartmentState, KpiData, Level, Member, OrgChart, OrgMove, OrgPerson, Role, TeamCard } from "@/lib/types";
import { getMe } from "./auth";
import { db, dbMessage as message } from "./supabase";

// Profile photos live in the public "avatars" bucket.
export const avatarUrl = (path: string | null) =>
  path ? `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/avatars/${path}` : null;

type Row = {
  id: string;
  full_name: string;
  email: string;
  role: Role;
  manager_id: string | null;
  avatar_path: string | null;
  away_until: string | null;
  joined_at: string | null;
  deactivated_at: string | null;
  open_assigned: number;
  open_created: number;
  late: number;
};

const toMember = (p: Row): Member => ({
  id: p.id,
  full_name: p.full_name,
  email: p.email,
  role: p.role,
  manager_id: p.manager_id,
  avatar_url: avatarUrl(p.avatar_path),
  away_until: p.away_until,
  status: p.deactivated_at ? "deactivated" : p.joined_at ? "active" : "invited",
  open_assigned: p.open_assigned,
  open_created: p.open_created,
  late: p.late,
});

// Everyone, with the work they have open (counted over the tasks the caller can see).
export async function listPeople(): Promise<Member[]> {
  const { data, error } = await (await db()).rpc("people");
  if (error) throw new Error(error.message);
  return (data as Row[]).map(toMember);
}

// The people you may assign (you, plus your team), with the same workload and leave.
export async function listAssignable(): Promise<Member[]> {
  const { data, error } = await (await db()).rpc("assignable_people");
  if (error) throw new Error(error.message);
  return (data as Row[]).map(toMember);
}

// What an invite email says about their layer and their manager.
export async function inviteDetails(levelId: string | null, managerId: string | null) {
  const supabase = await db();
  const [level, boss] = await Promise.all([
    levelId ? supabase.from("levels").select("name").eq("id", levelId).maybeSingle() : null,
    managerId ? supabase.from("profiles").select("full_name").eq("id", managerId).maybeSingle() : null,
  ]);
  return {
    layer: (level?.data?.name as string | undefined) ?? null,
    manager: boss?.data ? { name: boss.data.full_name as string } : null,
  };
}

// Everyone below you, down the manager chain: the main page's "My team".
export async function listMyTeam(): Promise<string[]> {
  const { data, error } = await (await db()).rpc("my_team");
  if (error) throw new Error(error.message);
  return (data as string[] | null) ?? [];
}

export async function getPerson(id: string) {
  const { data } = await (await db())
    .from("profiles")
    .select("email, full_name, joined_at, deactivated_at, level_id, manager_id")
    .eq("id", id)
    .maybeSingle();
  return data as {
    email: string;
    full_name: string;
    joined_at: string | null;
    deactivated_at: string | null;
    level_id: string | null;
    manager_id: string | null;
  } | null;
}

// Role and manager in one change; the database enforces who may report to whom.
export async function deactivatePerson(id: string, toId: string) {
  const { error } = await (await db()).rpc("deactivate_user", { p_user: id, p_to: toId });
  return error && message(error);
}

// Brings a deactivated person back to their place on the team (or not placed yet, their manager gone).
export async function reactivatePerson(id: string) {
  const { error } = await (await db()).rpc("reactivate_user", { p_user: id });
  // The owner's Rejoin said only "Something went wrong" (29 Oct): the database's own words, for the logs.
  if (error) console.error("reactivate_user refused:", error.code, error.message, error.details ?? "");
  return error && message(error);
}

// The team overview: a card for each person you oversee, counted over the tasks you can see. The done
// work and the hours cover the period (company days, both included); with none given, the last 7 days.
// Open, in review and overdue are about now, whatever the period.
export async function listTeamOverview(from?: string, to?: string): Promise<TeamCard[]> {
  const { data, error } = await (await db()).rpc("team_overview", { p_from: from ?? null, p_to: to ?? null });
  if (error) throw new Error(error.message);
  return (data as (Omit<TeamCard, "avatar_url"> & { avatar_path: string | null })[]).map(({ avatar_path, ...card }) => ({
    ...card,
    planned_open_min: card.planned_open_min ?? 0,
    spent_open_min: card.spent_open_min ?? 0,
    avatar_url: avatarUrl(avatar_path),
  }));
}

// One person's KPI page for a period (company days, both included): the facts person_kpis returns.
// Null when you may not see their numbers (42501: not below you, or no such person). Of the people who
// sent their work back, the database says only whether they are flagged (#25): no one else's counts.
type KpiRow = Omit<KpiData, "person" | "people"> & {
  person: Omit<KpiData["person"], "avatar_url"> & { avatar_path: string | null };
  people: { id: string; full_name: string; avatar_path: string | null; flagged?: boolean }[];
};
export async function getPersonKpis(id: string, from: string, to: string): Promise<KpiData | null> {
  const { data, error } = await (await db()).rpc("person_kpis", { p_person: id, p_from: from, p_to: to });
  if (error?.code === "42501") return null;
  if (error) throw new Error(error.message);
  return kpiOf(data as KpiRow);
}

// person_kpis' answer with photos as addresses, as the KPI pages and the Ranking take it.
function kpiOf({ person, people, ...rest }: KpiRow): KpiData {
  const { avatar_path, ...p } = person;
  return {
    ...rest,
    person: { ...p, avatar_url: avatarUrl(avatar_path) },
    people: people.map(({ id, full_name, avatar_path, flagged }) => ({
      id,
      full_name,
      avatar_url: avatarUrl(avatar_path),
      flagged: flagged === true,
    })),
  };
}

// The KPI page's Ranking: every active person's KPI facts for the period (people who've left, and
// invites not yet taken up, are left out). Top Management only: null for anyone else, whatever they ask.
// ponytail: every person's tasks come back to work the numbers out (about 1 MB for 50 people); a SQL
// version of the scores if the company grows past a few hundred.
export async function getRankFacts(from: string, to: string): Promise<KpiData[] | null> {
  if ((await getMe())?.role !== "top_management") return null;
  const people = (await listPeople()).filter((p) => p.status === "active");
  // Ten people a request, the requests side by side (person_kpis_many, 20261029160000_rank_batch.sql):
  // one request each queued for the database's few connections.
  const batches = Array.from({ length: Math.ceil(people.length / 10) }, (_, i) => people.slice(i * 10, i * 10 + 10).map((p) => p.id));
  const supabase = await db();
  const answers = await Promise.all(
    batches.map(async (ids) => {
      const { data, error } = await supabase.rpc("person_kpis_many", { p_people: ids, p_from: from, p_to: to });
      if (error) throw new Error(error.message);
      return Object.values(data as Record<string, KpiRow>).map(kpiOf);
    }),
  );
  return answers.flat();
}

// The extra details your profile page shows.
export async function getProfile(id: string) {
  const supabase = await db();
  const { data } = await supabase.from("profiles").select("away_until, manager_id").eq("id", id).maybeSingle();
  const { data: boss } = data?.manager_id
    ? await supabase.from("profiles").select("full_name").eq("id", data.manager_id).maybeSingle()
    : { data: null };
  return { awayUntil: (data?.away_until as string | null) ?? null, manager: (boss?.full_name as string | undefined) ?? null };
}

// The org chart (Team › Org chart, design/orgchart/PLAN.md): layers, active people with their place
// and departments, and the departments.
export async function getOrgChart(): Promise<OrgChart> {
  const { data, error } = await (await db()).rpc("org_chart");
  if (error) throw new Error(error.message);
  const chart = data as { levels: Level[]; departments: Department[]; people: (Omit<OrgPerson, "avatar_url"> & { avatar_path: string | null })[] };
  return {
    levels: chart.levels,
    departments: chart.departments,
    people: chart.people.map(({ avatar_path, ...p }) => ({ ...p, avatar_url: avatarUrl(avatar_path) })),
  };
}

// A move and its knock-on changes, all or nothing.
export async function movePeople(moves: OrgMove[]) {
  const { error } = await (await db()).rpc("move_people", { p_moves: moves });
  return error && message(error);
}

// The whole list of layers, from the middle out (id null: a new one; one left out: removed).
export async function saveLevels(levels: { id: string | null; name: string; tier: Role }[]) {
  const { error } = await (await db()).rpc("save_levels", { p_levels: levels });
  return error && message(error);
}

export async function createDepartment(name: string) {
  const { error } = await (await db()).rpc("create_department", { p_name: name });
  return error && message(error);
}

export async function renameDepartment(id: string, name: string) {
  const { error } = await (await db()).rpc("rename_department", { p_id: id, p_name: name });
  return error && message(error);
}

export async function deleteDepartment(id: string) {
  const { error } = await (await db()).rpc("delete_department", { p_id: id });
  return error && message(error);
}

// Out, a member, or its lead (the old lead stays a member).
export async function setDepartmentMember(departmentId: string, userId: string, state: DepartmentState) {
  const { error } = await (await db()).rpc("set_department_member", { p_department: departmentId, p_user: userId, p_state: state });
  return error && message(error);
}

export async function transferOwnership(userId: string) {
  const { error } = await (await db()).rpc("transfer_ownership", { p_user: userId });
  return error && message(error);
}

// The team dashboard (team_dashboard): the headline counts, the deadline runway and the reviewers on
// your team who send work back far more often than others.
type DashPerson = { id: string; full_name: string; avatar_path: string | null };
type DashRow = Omit<Dashboard, "runway"> & {
  runway: (Omit<DashTask, "created_by" | "assignees"> & {
    created_by: DashPerson;
    assignees: (DashPerson & { acknowledged_at: string | null })[];
  })[];
};
const dashPerson = ({ id, full_name, avatar_path }: DashPerson) => ({ id, full_name, avatar_url: avatarUrl(avatar_path) });

export async function getTeamDashboard(): Promise<Dashboard> {
  const { data, error } = await (await db()).rpc("team_dashboard");
  if (error) throw new Error(error.message);
  const d = data as DashRow;
  return {
    ...d,
    runway: d.runway.map((t) => ({
      ...t,
      created_by: dashPerson(t.created_by),
      assignees: t.assignees.map((a) => ({ ...dashPerson(a), acknowledged_at: a.acknowledged_at })),
    })),
  };
}
