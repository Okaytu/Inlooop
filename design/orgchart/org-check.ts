// The org chart move rules (lib/org.ts), checked: node design/orgchart/org-check.ts
import assert from "node:assert/strict";
import { angles, planMove, planDrop, canMove, canTake, norm } from "../../lib/org.ts";
import type { OrgChart } from "../../lib/types.ts";
const L = (id: string, position: number, tier: string) => ({ id, name: id, position, tier, count: 0 });
const P = (id: string, level: string | null, manager: string | null, extra = {}) => ({ id, full_name: id + " X", role: "employee", level_id: level, manager_id: manager, orbit_angle: null, is_owner: false, status: "active", departments: [], ...extra });
const chart = {
  levels: [L("top", 0, "top_management"), L("mid", 1, "manager"), L("low", 2, "employee")],
  departments: [],
  people: [P("nit", "top", null, { is_owner: true, role: "top_management" }), P("meera", "top", null, { role: "top_management" }), P("ravi", "mid", "nit", { role: "manager" }), P("priya", "mid", "meera", { role: "manager" }), P("asha", "low", "ravi"), P("kiran", "low", "ravi"), P("esha", "low", "priya"), P("new", null, null)],
} as unknown as OrgChart;
const at = angles(chart);
assert.equal(Object.keys(at).length, 7, "placed people get angles; the tray doesn't");
// Ravi down to Lower at 10°: lands at 10°, reports to the nearest middle face; Asha/Kiran (level with him now) go to the nearest face inside them.
const m = planMove(chart, "ravi", "low", 10);
const r = m.find((x) => x.user === "ravi")!;
assert.equal(r.angle, 10); assert.equal(r.level, "low"); assert.equal(r.manager, "priya");
for (const id of ["asha", "kiran"]) assert.equal(m.find((x) => x.user === id)!.manager, "priya");
// Everyone else is pinned where they were (nobody jumps).
for (const id of ["nit", "meera", "priya", "esha"]) assert.equal(m.find((x) => x.user === id)!.angle, norm(at[id]));
// Angles go to the database as 0 ≤ a < 360.
for (const x of m) assert.ok(x.angle === null || (x.angle >= 0 && x.angle < 360), "angle in range");
assert.equal(norm(-90), 270); assert.equal(norm(360), 0); assert.equal(norm(-0.001), 0);
// From the tray onto Middle near Meera.
const n = planMove(chart, "new", "mid", at.meera);
assert.equal(n.find((x) => x.user === "new")!.manager, "meera");
// Back to the tray: no layer, no manager; their people move inward.
const t = planMove(chart, "ravi", null, null);
assert.deepEqual(t.find((x) => x.user === "ravi"), { user: "ravi", level: null, manager: null, angle: null });
assert.equal(t.find((x) => x.user === "asha")!.manager, "priya", "their people go to the nearest face one ring in");
// Permissions: the owner can't be moved; top management can't move each other or fill the middle.
const meera = chart.people[1], nit = chart.people[0];
assert.equal(canMove(meera, nit), false); assert.equal(canMove(meera, chart.people[1]), false); assert.equal(canMove(meera, chart.people[2]), true);
assert.equal(canMove(nit, meera), true); assert.equal(canTake(meera, chart.levels[0]), false); assert.equal(canTake(nit, chart.levels[0]), true);
// Dropping a person onto a manager in the tree (planDrop).
const nitP = chart.people[0], meeraP = chart.people[1];
const who = (moves: ReturnType<typeof planDrop>, id: string) => moves!.find((x) => x.user === id)!;
// A lower person onto another middle manager: keeps their layer, reports to them, and lands beside them in the ring.
const d1 = planDrop(chart, nitP, "asha", "priya");
assert.equal(who(d1, "asha").level, "low"); assert.equal(who(d1, "asha").manager, "priya"); assert.equal(who(d1, "asha").angle, norm(at.priya));
// A lower person onto the owner: stays on their layer (it is further out than the owner's) and reports to them directly.
const d2 = planDrop(chart, nitP, "asha", "nit");
assert.equal(who(d2, "asha").level, "low"); assert.equal(who(d2, "asha").manager, "nit");
// A middle manager onto a middle peer: needs the layer just outside it (Lower), and their own people move inward.
const d3 = planDrop(chart, nitP, "ravi", "priya");
assert.equal(who(d3, "ravi").level, "low"); assert.equal(who(d3, "ravi").manager, "priya");
assert.equal(who(d3, "asha").manager !== "ravi", true, "the people he led, now level with him, go to the nearest face inside");
// Onto someone on the outermost layer there is no layer beyond to move to: refused.
assert.equal(planDrop(chart, nitP, "ravi", "esha"), null, "no layer beyond Lower");
assert.equal(planDrop(chart, nitP, "esha", "asha"), null, "a peer on the outermost layer");
// Onto themselves, onto their own team (even far down), or when it changes nothing: refused.
assert.equal(planDrop(chart, nitP, "ravi", "ravi"), null);
assert.equal(planDrop(chart, nitP, "ravi", "asha"), null, "a manager under their own report");
assert.equal(planDrop(chart, nitP, "asha", "ravi"), null, "already reports to them, on that layer");
// Who may be moved: nobody moves the owner. (Only Top management reaches the Team page; the database checks who may change whom.)
assert.equal(planDrop(chart, meeraP, "nit", "ravi"), null, "the owner can't be moved");
// An unplaced target can't be a manager.
assert.equal(planDrop(chart, nitP, "asha", "new"), null);
console.log("org rules: all checks passed");
