// Checks lib/bulkInvite.ts: reading pasted lists and the problems each line can have.
// node design/invite/bulk-check.ts
import assert from "node:assert/strict";
import { checkList, readList } from "../../lib/bulkInvite.ts";

const levels = [
  { id: "L0", name: "Top management", position: 0, tier: "top_management" as const, count: 1 },
  { id: "L1", name: "Middle management", position: 1, tier: "manager" as const, count: 1 },
  { id: "L2", name: "Lower management", position: 2, tier: "employee" as const, count: 0 },
];
const people = [
  { id: "nit", full_name: "Nit Gami", level_id: "L0" },
  { id: "parth", full_name: "Parth Shah", level_id: "L1" },
];
const ctx = { levels, people, emails: ["parth@company.com"], defaults: { levelId: "L2", managerId: "parth" } };

// Excel paste (tabs), a heading row, quotes and commas.
assert.deepEqual(readList("Name\tEmail\tLayer\tReports to\nKavya Menon\tKAVYA@company.com\tLower\tParth\n"), [
  { name: "Kavya Menon", email: "kavya@company.com", layer: "Lower", manager: "Parth" },
]);
assert.deepEqual(readList('"Rao, Arjun",arjun@company.com\n\n  Meera Iyer , meera@company.com , later '), [
  { name: "Rao, Arjun", email: "arjun@company.com", layer: "", manager: "" },
  { name: "Meera Iyer", email: "meera@company.com", layer: "later", manager: "" },
]);

const list = checkList(
  readList(`Kavya Menon, kavya@company.com, Lower, Parth
Rohan Shah, rohan@company.com, Middle
Meera Iyer, meera@company.com
Arjun Rao, kavya@company.com
, nobody@company.com
Sam, not-an-email
Old Hand, parth@company.com
Ana, ana@company.com, Interns
Ben, ben@company.com, Lower, Rohan
Cy, cy@company.com, Middle, Kavya
Dee, dee@company.com, later, Parth
Eve, eve@company.com, Lower, Zed`),
  ctx,
);
const show = list.map((r) => r.problem ?? `${r.levelId ?? "later"} ${r.managerId ?? r.managerEmail ?? "-"}`);
assert.deepEqual(show, [
  "L2 parth", // layer by its first word, manager by first name
  "L1 nit", // no manager given: the default isn't above Middle, so the nearest leader inside
  "L2 parth", // no layer: the default layer and manager
  "Same email as Kavya.",
  "Add their name.",
  "Check this email.",
  "Already in Inlooop.",
  "No layer called “Interns”.",
  "L2 rohan@company.com", // reports to someone earlier in the same list
  "Kavya isn’t in a layer above them.",
  "later -", // placed later: no manager
  "No one called “Zed”.",
]);
assert.equal(checkList(readList("Zoe, zoe@company.com, Lower, Parth"), { ...ctx, people: [...people, { id: "p2", full_name: "Parth Rao", level_id: "L1" }] })[0].problem,
  "More than one “Parth”: write their full name.");
assert.equal(checkList(readList("Hal, hal@company.com, Lower, Ivy\nIvy, bad-email, Middle"), ctx)[0].problem, "Fix Ivy’s line first.");
console.log("bulk invite: ok");
