// Inviting several people at once (Team › Invite › Several people): reading the list someone pasted
// (from Excel: tabs; a CSV file or typed: commas) and checking each line before anything is sent.
// Columns: name, email, then optional layer and who they report to, matched by name. Pure, so the
// preview updates as they type; the server checks it all again. Check: node design/invite/bulk-check.ts
import type { Level } from "./types";

export type Line = { name: string; email: string; layer: string; manager: string };
export type Checked = Line & {
  levelId: string | null; // null: placed later
  managerId: string | null; // someone already in Inlooop
  managerEmail: string | null; // or someone earlier in this list
  managerName: string | null;
  problem: string | null; // why this line can't be sent yet
};
type Person = { id: string; full_name: string; level_id: string | null };

export const TEMPLATE = "Name,Email,Layer,Reports to\nKavya Menon,kavya@company.com,Lower management,Parth\n";

// One line's cells; "quoted, cells" keep their commas. ponytail: a quoted cell can't span lines (a
// pasted spreadsheet never does that); use a CSV library if real files ever need it.
function cells(line: string) {
  const sep = line.includes("\t") ? "\t" : ",";
  const out: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted && c === '"' && line[i + 1] === '"') {
      cell += '"'; // "" inside quotes is one "
      i++;
    } else if (quoted && c === '"') quoted = false;
    else if (quoted) cell += c;
    else if (c === '"' && !cell.trim()) quoted = true;
    else if (c === sep) {
      out.push(cell);
      cell = "";
    } else cell += c;
  }
  return [...out, cell].map((x) => x.trim());
}

export function readList(text: string): Line[] {
  const rows = text.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim()).map(cells);
  if (rows[0] && /name/i.test(rows[0][0]) && /mail/i.test(rows[0][1] ?? "")) rows.shift(); // a heading row
  return rows.map(([name = "", email = "", layer = "", manager = ""]) => ({ name, email: email.toLowerCase(), layer, manager }));
}

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();
const firstWord = (s: string) => plain(s).split(" ")[0] ?? "";
const firstName = (s: string) => s.trim().split(/\s+/)[0] ?? s;

// "Lower", "lower mgt" or "Lower management" all find Lower management; "later" means place them later.
function findLayer(text: string, levels: Level[]): { id: string | null } | { problem: string } {
  const t = plain(text);
  if (["later", "place later", "not placed", "not placed yet"].includes(t)) return { id: null };
  const exact = levels.filter((l) => plain(l.name) === t);
  const loose = exact.length ? exact : levels.filter((l) => firstWord(l.name) === firstWord(text));
  return loose.length === 1 ? { id: loose[0].id } : { problem: `No layer called “${text}”.` };
}

export function checkList(lines: Line[], ctx: Parameters<typeof checkLines>[1]): Checked[] {
  const rows = checkLines(lines, ctx);
  // Someone whose manager is a line still to fix waits for it.
  return rows.map((r) => {
    const boss = r.managerEmail ? rows.find((o) => o.email === r.managerEmail) : null;
    return boss?.problem && !r.problem ? { ...r, problem: `Fix ${firstName(boss.name)}’s line first.` } : r;
  });
}

function checkLines(
  lines: Line[],
  ctx: { levels: Level[]; people: Person[]; emails: string[]; defaults: { levelId: string | null; managerId: string | null } },
): Checked[] {
  const position = (id: string | null) => ctx.levels.find((l) => l.id === id)?.position ?? -1;
  const taken = new Set(ctx.emails.map((e) => e.toLowerCase()));
  // Layers first: a manager in the same list needs theirs.
  const placed = lines.map((l) => {
    if (!l.layer) return { level: ctx.defaults.levelId, problem: null };
    const found = findLayer(l.layer, ctx.levels);
    return "problem" in found ? { level: null, problem: found.problem } : { level: found.id, problem: null };
  });
  return lines.map((l, i) => {
    const levelId = placed[i].level;
    const base = { ...l, levelId, managerId: null, managerEmail: null, managerName: null };
    const earlier = lines.slice(0, i).find((o) => o.email === l.email);
    const problem =
      (!l.name && "Add their name.") ||
      (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(l.email) && "Check this email.") ||
      (earlier && `Same email as ${firstName(earlier.name) || "an earlier line"}.`) ||
      (taken.has(l.email) && "Already in Inlooop.") ||
      placed[i].problem;
    if (problem) return { ...base, problem };
    if (!levelId || position(levelId) <= 0) return { ...base, problem: null }; // placed later, or the centre: no manager

    // Who they report to: named (someone in Inlooop, or earlier or later in this list), else the
    // default manager, else the nearest leader inside, as a single invite would.
    if (l.manager) {
      const want = plain(l.manager);
      const inloop = ctx.people.map((p) => ({ id: p.id, email: null as string | null, name: p.full_name, level: p.level_id }));
      const listed = lines.map((o, j) => ({ id: null as string | null, email: o.email, name: o.name, level: placed[j].level })).filter((_, j) => j !== i);
      const everyone = [...inloop, ...listed];
      const full = everyone.filter((p) => plain(p.name) === want);
      const byFirst = full.length ? full : everyone.filter((p) => firstWord(p.name) === want);
      if (!byFirst.length) return { ...base, problem: `No one called “${l.manager}”.` };
      if (byFirst.length > 1) return { ...base, problem: `More than one “${l.manager}”: write their full name.` };
      const boss = byFirst[0];
      if (position(boss.level) < 0 || position(boss.level) >= position(levelId)) {
        return { ...base, problem: `${firstName(boss.name)} isn’t in a layer above them.` };
      }
      return { ...base, managerId: boss.id, managerEmail: boss.email, managerName: boss.name, problem: null };
    }
    const leaders = ctx.people.filter((p) => position(p.level_id) >= 0 && position(p.level_id) < position(levelId));
    const boss = leaders.find((p) => p.id === ctx.defaults.managerId) ?? leaders.sort((a, b) => position(b.level_id) - position(a.level_id))[0];
    return { ...base, managerId: boss?.id ?? null, managerName: boss?.full_name ?? null, problem: null };
  });
}
