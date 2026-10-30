// The org chart's rules, shared by the orbit (desktop) and the list (phones). Pure functions: the
// database checks everything again (design/orgchart/PLAN.md).
import type { Level, OrgChart, OrgMove, OrgPerson } from "./types";

// Layers from the centre out.
export const ordered = (levels: Level[]) => [...levels].sort((a, b) => a.position - b.position);
export const positionOf = (chart: OrgChart, levelId: string | null) => chart.levels.find((l) => l.id === levelId)?.position ?? -1;
export const placed = (chart: OrgChart) => chart.people.filter((p) => p.level_id && positionOf(chart, p.level_id) >= 0);

// Who may change whom: the owner anyone but themselves; Top management everyone outside the centre.
export const canMove = (me: OrgPerson | undefined, p: OrgPerson) => !!me && !p.is_owner && (me.is_owner || p.role !== "top_management");
// Only the owner puts people in the centre layer.
export const canTake = (me: OrgPerson | undefined, level: Level) => !!me && (me.is_owner || level.position !== 0);

// Where each placed face sits, in degrees (−90 is the top): where it was dropped, else the
// team-by-team layout (each team inside its leader's slice).
export function angles(chart: OrgChart): Record<string, number> {
  const on = placed(chart);
  const ids = new Set(on.map((p) => p.id));
  const kids = (id: string) => on.filter((p) => p.manager_id === id);
  const slot: Record<string, number> = {};
  let cursor = 0;
  const lay = (p: OrgPerson) => {
    const ch = kids(p.id);
    if (!ch.length) {
      slot[p.id] = cursor + 0.5;
      cursor += 1;
      return;
    }
    const start = cursor;
    ch.forEach(lay);
    slot[p.id] = (start + cursor) / 2;
  };
  on.filter((p) => !p.manager_id || !ids.has(p.manager_id))
    .sort((a, b) => Number(b.is_owner) - Number(a.is_owner))
    .forEach(lay);
  return Object.fromEntries(on.map((p) => [p.id, p.orbit_angle ?? -90 + (slot[p.id] / Math.max(cursor, 1)) * 360]));
}

// An angle as the database keeps it: 0 up to (not including) 360.
export const norm = (a: number) => Math.round(((((a % 360) + 360) % 360) * 100)) / 100 % 360;

// How far apart two angles are, the short way round.
export const gap = (a: number, b: number) => Math.abs(((((a - b) % 360) + 540) % 360) - 180);

// Moving someone to a layer (null: back to the tray), at an angle. Everyone else keeps their spot:
// faces still on the automatic layout are pinned where they are, so nobody jumps. The mover reports
// to the nearest face in the nearest layer inside (unless a manager is given); anyone they led who'd
// now be level with them or inside them goes to the nearest face inside *them*.
export function planMove(chart: OrgChart, userId: string, levelId: string | null, angle: number | null, manager?: string | null): OrgMove[] {
  const at = angles(chart);
  const me = chart.people.find((p) => p.id === userId);
  if (!me) return [];
  const pos = positionOf(chart, levelId);
  const to = levelId ? (angle ?? at[userId] ?? -90) : null;
  const nearest = (from: number, a: number) => {
    for (let k = from - 1; k >= 0; k--) {
      const ring = placed(chart).filter((m) => m.id !== userId && positionOf(chart, m.level_id) === k);
      if (ring.length) return ring.sort((x, y) => gap(at[x.id], a) - gap(at[y.id], a))[0].id;
    }
    return null;
  };
  const moves = new Map<string, OrgMove>();
  // Pin everyone still on the automatic layout first.
  for (const p of placed(chart)) {
    if (p.orbit_angle == null && p.id !== userId) moves.set(p.id, { user: p.id, level: p.level_id, manager: p.manager_id, angle: norm(at[p.id]) });
  }
  const boss = !levelId || pos === 0 ? null : manager !== undefined ? manager : nearest(pos, to ?? -90);
  moves.set(userId, { user: userId, level: levelId, manager: boss, angle: to === null ? null : norm(to) });
  for (const r of placed(chart)) {
    if (r.manager_id !== userId || r.id === userId) continue;
    const rp = positionOf(chart, r.level_id);
    if (levelId && rp > pos) continue; // still outside them: they keep their leader
    moves.set(r.id, { user: r.id, level: r.level_id, manager: nearest(rp, at[r.id]), angle: norm(at[r.id]) });
  }
  return [...moves.values()];
}

// What dropping `userId` onto `targetId` in the tree would do, or null if it can't be done: they would
// report to the target, staying on their own layer if it is further out than the target's, else moving to
// the layer just outside it (their face lands beside the target's in the ring view). Not onto themselves
// or anyone who reports, however far down, to them; only people `me` may move; nothing if it changes
// nothing.
export function planDrop(chart: OrgChart, me: OrgPerson | undefined, userId: string, targetId: string): OrgMove[] | null {
  const p = chart.people.find((x) => x.id === userId);
  const t = chart.people.find((x) => x.id === targetId);
  if (!p || !t || userId === targetId || !canMove(me, p)) return null;
  let hops = 0;
  for (let b = t.manager_id; b && hops < 100; hops++) {
    if (b === userId) return null; // a team can't report to its own member
    b = chart.people.find((x) => x.id === b)?.manager_id ?? null;
  }
  const tp = positionOf(chart, t.level_id);
  if (tp < 0) return null;
  const level = positionOf(chart, p.level_id) > tp ? p.level_id : ordered(chart.levels).find((l) => l.position > tp)?.id;
  if (!level) return null;
  if (p.manager_id === targetId && level === p.level_id) return null;
  return planMove(chart, userId, level, angles(chart)[targetId] ?? null, targetId);
}

// People who could lead someone on this layer: everyone on a layer nearer the centre.
export const leadersFor = (chart: OrgChart, userId: string, levelId: string | null) => {
  const pos = positionOf(chart, levelId);
  return placed(chart).filter((m) => m.id !== userId && positionOf(chart, m.level_id) < pos && pos > 0);
};

// A move's knock-on effects in words, for the toast ("Ravi moved to Middle management, reporting to Nit.").
export function describeMove(chart: OrgChart, userId: string, moves: OrgMove[]) {
  const name = (id: string | null) => chart.people.find((p) => p.id === id)?.full_name.split(" ")[0] ?? "";
  const m = moves.find((x) => x.user === userId);
  const p = chart.people.find((x) => x.id === userId);
  if (!m || !p) return "";
  if (!m.level) return `${name(userId)} is back in Not placed yet.`;
  const layer = chart.levels.find((l) => l.id === m.level)?.name ?? "";
  const where = m.level === p.level_id ? `${name(userId)} moved` : `${name(userId)} moved to ${layer}`;
  return `${where}${m.manager ? `, reporting to ${name(m.manager)}` : ""}.`;
}
