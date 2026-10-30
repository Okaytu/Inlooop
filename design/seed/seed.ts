// The 50-person test company (plan of 23 Oct 2026, Phase 2, step S1).
//
//   node design/seed/seed.ts [--seed 20261024] [--now 2026-10-24T06:00:00Z] [--tasks 440]
//
// Deterministic: the same flags give the same bytes (mulberry32; --now defaults to the clock minus
// 5 minutes). Writes design/seed/out/:
//   seed.sql            the loader: one transaction that replays every event in time order as its
//                       person, through the app's own functions, moves what each event stamped back to
//                       its historic time, and checks everything before it commits (README.md)
//   local-accounts.sql  the harness's auth.users rows (live accounts come from accounts.ts)
//   accounts.json       the 50 accounts, for accounts.ts
//   accounts.md         who's who
//   facts.json          per task: what happened and when, the oracle for the KPI phase
// Real people are never named here: the loader only checks they stay untouched.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { HOLIDAYS } from "../../lib/holidays.ts";

const started = Date.now();
const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const NOW = new Date(arg("now", new Date(Date.now() - 5 * 60_000).toISOString())).getTime();
const SEED = Number(arg("seed", "20261024"));
const NTASKS = Number(arg("tasks", "440"));
if (!Number.isFinite(NOW) || !Number.isInteger(SEED) || !(NTASKS >= 200 && NTASKS <= 480)) {
  throw new Error("usage: seed.ts [--seed N] [--now ISO time] [--tasks 200..480]");
}
const DOMAIN = "seed.inloop.test";

// Random, but the same every run ----------------------------------------------------------------
let s = SEED >>> 0;
const rnd = () => {
  s = (s + 0x6d2b79f5) | 0;
  let t = Math.imul(s ^ (s >>> 15), 1 | s);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const ri = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];
const chance = (p: number) => rnd() < p;
const gauss = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
const lognorm = (median: number, sigma = 0.9) => median * Math.exp(sigma * gauss());
const hex = (n: number) => Array.from({ length: n }, () => Math.floor(rnd() * 16).toString(16)).join("");
const uuid = () => `5eed${hex(4)}-${hex(4)}-4${hex(3)}-${"89ab"[Math.floor(rnd() * 4)]}${hex(3)}-${hex(12)}`;
const shuffle = <T>(xs: T[]) => {
  for (let i = xs.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [xs[i], xs[j]] = [xs[j], xs[i]];
  }
  return xs;
};

// Company time (Asia/Kolkata, no daylight saving) ---------------------------------------------------
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, IST = 330 * MIN;
const dayOf = (ms: number) => Math.floor((ms + IST) / DAY); // IST day number
const at = (day: number, h: number, m = 0) => day * DAY - IST + h * HOUR + m * MIN;
const iso = (day: number) => new Date(day * DAY).toISOString().slice(0, 10);
const dow = (day: number) => new Date(day * DAY).getUTCDay();
const TODAY = dayOf(NOW);
const HORIZON = NOW - 3 * MIN; // nothing happens after this
const HOL = new Set(HOLIDAYS.map((h) => h.date));
// Office days: Monday to Friday and the 1st, 3rd and 5th Saturdays, minus the company holidays.
const isWork = (d: number) => {
  const w = dow(d);
  if (w === 0 || HOL.has(iso(d))) return false;
  return w !== 6 || Math.ceil(new Date(d * DAY).getUTCDate() / 7) % 2 === 1;
};
const addWork = (d: number, n: number) => {
  for (; n > 0; ) if (isWork(++d)) n--;
  for (; n < 0; ) if (isWork(--d)) n++;
  return d;
};
const workOnOrBefore = (d: number) => {
  while (!isWork(d)) d--;
  return d;
};
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const dmy = (d: number) => new Date(d * DAY);
const fmtDay = (d: number) => `${WD[dow(d)]} ${dmy(d).getUTCDate()} ${MON[dmy(d).getUTCMonth()]}`;
const isoTime = (ms: number) => new Date(ms).toISOString();

// People ------------------------------------------------------------------------------------------
type Doer = "star" | "steady" | "late" | "mildlate" | "overloaded" | "chatty" | "silent" | "reopened" | "newbie" | "noack" | "lastmin" | "mgr";
type Dept = "fa" | "tax" | "col" | "sn" | "sw" | "ss" | "is" | "ops" | "hr";
type Person = {
  key: string; n: number; first: string; last: string; layer: 0 | 1 | 2; mgr: string | null; depts: Dept[];
  job: string; doer: Doer; note: string; since: number; joined: number | null; leave?: [number, number]; left?: number;
};
const PEOPLE: Person[] = [];
const P: Record<string, Person> = {};
const person = (first: string, last: string, layer: 0 | 1 | 2, mgr: string | null, depts: Dept[], job: string, doer: Doer, note: string, extra: Partial<Person> = {}) => {
  const p: Person = { key: first.toLowerCase(), n: PEOPLE.length + 1, first, last, layer, mgr, depts, job, doer, note, since: TODAY - 96, joined: TODAY - 96, ...extra };
  PEOPLE.push(p);
  P[p.key] = p;
};
person("Rajesh", "Agarwal", 0, null, ["fa", "tax", "col"], "Director, Finance (CFO)", "mgr", "Director, planner; deactivated Imran");
person("Sunita", "Menon", 0, null, ["sn", "sw", "ss", "is"], "Director, Sales", "mgr", "Director, pusher: asks for updates a lot");
person("Vikram", "Desai", 0, null, ["ops", "hr"], "Director, Ops & HR", "mgr", "Director, light touch; gives Ritu private tasks");
person("Anil", "Sharma", 1, "rajesh", ["fa"], "F&A Manager", "mgr", "Planner: plans time, uses checklists");
person("Kavita", "Iyer", 1, "rajesh", ["tax"], "Tax Manager", "mgr", "Strict reviewer: sends work back about 3x more than others (flag); fast; her team has 15 open tasks with 15 deadlines");
person("Irfan", "Shaikh", 1, "rajesh", ["col"], "Collections Manager", "mgr", "Chatty manager; took over Imran's work");
person("Harpreet", "Bedi", 1, "sunita", ["sn"], "Regional Sales Manager, North", "mgr", "Slow reviewer (3-6 working days): work handed in on time ends up late");
person("Snehal", "Patil", 1, "sunita", ["sw"], "Regional Sales Manager, West", "mgr", "Steady");
person("Karthik", "Subramanian", 1, "sunita", ["ss"], "Regional Sales Manager, South", "mgr", "On leave: his team's reviews wait", { leave: [TODAY - 5, TODAY + 3] });
person("Pooja", "Malhotra", 1, "sunita", ["is"], "Inside Sales Manager", "mgr", "Gives out the most work");
person("Deepak", "Chauhan", 1, "vikram", ["ops"], "Ops & Admin Manager", "mgr", "Timer user (one running now)");
person("Ritu", "Kapoor", 1, "vikram", ["hr"], "HR Manager", "mgr", "Planner");
person("Neha", "Joshi", 2, "anil", ["fa"], "AR & billing", "star", "Star");
person("Lakshmi", "Venkatesh", 2, "anil", ["fa"], "Bank & treasury", "silent", "Silent: big unread bell");
person("Priyanka", "Nair", 2, "anil", ["fa"], "Payroll & AP", "overloaded", "Overloaded; forgot her timer this morning");
person("Rahul", "Gupta", 2, "anil", ["fa"], "Junior accountant", "newbie", "New joiner, getting better week by week", { since: TODAY - 23, joined: TODAY - 23 });
person("Sameer", "Kulkarni", 2, "anil", ["fa", "is"], "MIS analyst", "steady", "Steady; in two departments");
person("Fatima", "Ansari", 2, "kavita", ["tax"], "GST executive", "star", "Star");
person("Vivek", "Mehta", 2, "kavita", ["tax"], "GST executive", "reopened", "Often sent back");
person("Suresh", "Babu", 2, "kavita", ["tax"], "TDS executive", "steady", "Steady; timer running now");
person("Divya", "Rao", 2, "kavita", ["tax"], "ROC & audit associate", "steady", "Steady; was on leave earlier this month", { leave: [TODAY - 19, TODAY - 12] });
person("Manoj", "Tiwari", 2, "irfan", ["col"], "Collections, North", "late", "Chronic late");
person("Jyoti", "Yadav", 2, "irfan", ["col"], "Collections, West", "chatty", "Chatty");
person("Arvind", "Krishnan", 2, "irfan", ["col"], "Collections, South", "steady", "Steady");
person("Shweta", "Deshmukh", 2, "irfan", ["col", "fa"], "Credit analyst", "star", "Star; in two departments");
person("Imran", "Qureshi", 2, "irfan", ["col"], "Key accounts", "steady", "Left: deactivated, sign-in blocked; his work went to Irfan", { left: at(TODAY - 29, 11, 5) });
person("Rohit", "Verma", 2, "harpreet", ["sn"], "Delhi NCR", "late", "Chronic late");
person("Gurpreet", "Kaur", 2, "harpreet", ["sn"], "Punjab", "steady", "Steady");
person("Amit", "Chaudhary", 2, "harpreet", ["sn"], "Uttar Pradesh", "noack", "Never taps Got it");
person("Simran", "Arora", 2, "harpreet", ["sn"], "Sales coordinator", "chatty", "Chatty");
person("Nikhil", "Jain", 2, "snehal", ["sw"], "Mumbai", "reopened", "Often sent back");
person("Tejas", "Shah", 2, "snehal", ["sw"], "Ahmedabad", "star", "Star");
person("Prachi", "Bhosale", 2, "snehal", ["sw"], "Pune", "steady", "Steady; on leave now", { leave: [TODAY - 8, TODAY + 2] });
person("Kunal", "Thakkar", 2, "snehal", ["sw"], "Sales trainee", "steady", "Invited, hasn't joined: 2 tasks wait for his Got it", { since: TODAY - 4, joined: null });
person("Srinivas", "Reddy", 2, "karthik", ["ss"], "Hyderabad", "star", "Star");
person("Deepa", "Krishnamurthy", 2, "karthik", ["ss"], "Chennai", "steady", "Steady");
person("Mohan", "Raj", 2, "karthik", ["ss"], "Coimbatore", "silent", "Silent: big unread bell");
person("Anitha", "Gowda", 2, "karthik", ["ss"], "Bengaluru", "chatty", "Chatty");
person("Ankit", "Bansal", 2, "pooja", ["is"], "Inside sales", "chatty", "Chatty (most @mentions)");
person("Ayesha", "Khan", 2, "pooja", ["is"], "Inside sales", "newbie", "New joiner, getting better week by week", { since: TODAY - 26, joined: TODAY - 26 });
person("Siddharth", "Pillai", 2, "pooja", ["is"], "CRM coordinator", "overloaded", "Overloaded");
person("Megha", "Saxena", 2, "pooja", ["is"], "Inside sales", "lastmin", "Last-minute: hands in on the due day after 6 pm");
person("Rakesh", "Pandey", 2, "pooja", ["is"], "Inside sales", "mildlate", "Mildly late");
person("Gaurav", "Mishra", 2, "deepak", ["ops"], "Procurement", "silent", "Silent: big unread bell");
person("Sunil", "Kamble", 2, "deepak", ["ops"], "Admin", "steady", "Steady; on leave now, two tasks moved to Pradeep", { leave: [TODAY - 4, TODAY + 6] });
person("Farhan", "Ali", 2, "deepak", ["ops"], "IT support", "star", "Star (many small tasks); timer running now");
person("Pradeep", "Singh", 2, "deepak", ["ops"], "Logistics & office", "steady", "Steady");
person("Nisha", "Bhatt", 2, "ritu", ["hr"], "Recruitment", "chatty", "Chatty");
person("Swati", "Kulshreshtha", 2, "ritu", ["hr"], "HR & payroll ops", "steady", "Steady");
person("Rohan", "Das", 2, "ritu", ["hr"], "HR trainee", "steady", "Invited, hasn't joined (no tasks)", { since: TODAY - 2, joined: null });
if (PEOPLE.length !== 50 || new Set(PEOPLE.map((p) => p.key)).size !== 50) throw new Error("people: 50 unique first names");
for (const bad of ["nit", "varun", "parth", "neet"]) if (P[bad]) throw new Error(`a seed first name equals a real one: ${bad}`);
const idOf = (k: string) => `5eed0000-0000-4000-8000-${String(P[k].n).padStart(12, "0")}`;
const full = (k: string) => `${P[k].first} ${P[k].last}`;
const email = (k: string) => `${P[k].first}.${P[k].last}@${DOMAIN}`.toLowerCase();
const reportsOf = (k: string) => PEOPLE.filter((p) => p.mgr === k).map((p) => p.key);
const DEPTS: { key: Dept; name: string; lead: string }[] = [
  { key: "fa", name: "Finance & Accounts", lead: "anil" },
  { key: "tax", name: "Taxation", lead: "kavita" },
  { key: "col", name: "Collections", lead: "irfan" },
  { key: "sn", name: "Sales North", lead: "harpreet" },
  { key: "sw", name: "Sales West", lead: "snehal" },
  { key: "ss", name: "Sales South", lead: "karthik" },
  { key: "is", name: "Inside Sales", lead: "pooja" },
  { key: "ops", name: "Operations & Admin", lead: "deepak" },
  { key: "hr", name: "HR", lead: "ritu" },
];
const MANAGERS = PEOPLE.filter((p) => p.layer === 1).map((p) => p.key);

// Who can act when: joined, not on leave, not gone. Actions in office hours on office days
// (overloaded people also evenings and off days); reading 08:00-23:00 any day.
const away = (k: string, d: number) => {
  const p = P[k];
  return p.joined === null || d < p.joined || (p.leave !== undefined && d >= p.leave[0] && d <= p.leave[1]);
};
const gone = (k: string, t: number) => P[k].left !== undefined && t >= P[k].left!;
function act(k: string, t: number, spread = 25): number {
  if (gone(k, t)) return Infinity;
  for (let d = dayOf(t); d < TODAY + 40; d++, t = Math.max(t, at(d, 0))) {
    if (away(k, d)) continue;
    const over = P[k].doer === "overloaded";
    const wins: [number, number][] = isWork(d) ? (over ? [[9.5, 19.5], [20.5, 23]] : [[9.5, 19.5]]) : over ? [[11, 18]] : [];
    for (const [a, b] of wins) {
      const s0 = at(d, 0) + a * HOUR, e0 = at(d, 0) + b * HOUR;
      const r = t < s0 ? Math.min(s0 + rnd() * spread * MIN, e0 - MIN) : t < e0 ? t : null;
      if (r !== null) return gone(k, r) ? Infinity : r;
    }
  }
  return Infinity;
}
// An office time of k's on day d, or on the nearest office day before it, safely before now (what's
// designed for "now" must have happened whatever day and hour the seed is made).
function before(k: string, d: number, h0 = 9.6, h1 = 18.5, margin = 3 * HOUR): number {
  for (let day = Math.min(d, TODAY); day > TODAY - 60; day--) {
    if (!isWork(day) || away(k, day)) continue;
    const t = at(day, 0) + (h0 + rnd() * (h1 - h0)) * HOUR;
    if (t < HORIZON - margin && !gone(k, t)) return t;
  }
  throw new Error(`no office time for ${k} on or before ${iso(d)}`);
}
// The point a fraction f of the way through someone's office time between from and to (so a weekend
// in the middle doesn't pile everything onto Monday morning).
function spread(k: string, from: number, to: number, f: number): number {
  const wins: [number, number][] = [];
  for (let d = dayOf(from); d <= dayOf(to) && d < TODAY + 40; d++) {
    if (away(k, d) || !(isWork(d) || P[k].doer === "overloaded")) continue;
    const a = Math.max(from, at(d, isWork(d) ? 9.5 : 11)), b = Math.min(to, at(d, isWork(d) ? 19.5 : 18));
    if (b > a) wins.push([a, b]);
  }
  let left = f * wins.reduce((x, [a, b]) => x + b - a, 0);
  for (const [a, b] of wins) {
    if (left <= b - a) return act(k, a + left);
    left -= b - a;
  }
  return act(k, from + f * (to - from));
}
function readAt(k: string, t: number): number {
  for (let d = dayOf(t); d < TODAY + 40; d++, t = Math.max(t, at(d, 0))) {
    if (away(k, d)) continue;
    const s0 = at(d, 8), e0 = at(d, 23);
    const r = t < s0 ? s0 + rnd() * 50 * MIN : t < e0 ? t : null;
    if (r !== null) return gone(k, r) ? Infinity : r;
  }
  return Infinity;
}

// How people work ------------------------------------------------------------------------------------
// ack: minutes to Got it (median; -1 never); on, early: on-time and early shares; late: mean working
// days late; sb: how often their work is sent back (x the reviewer's rate); log: logged / planned; chat,
// ment: messages and @mentions; read: minutes to open the task after something new (median); seen: the
// chance they open it at all; ext: asks for more time when late; reply: answers an ask; tidy: marks the
// bell read now and then.
type DP = { ack: number; on: number; early: number; late: number; sb: number; log: number; chat: number; ment: number; read: number; seen: number; ext: number; reply: number; tidy: number };
const DOER: Record<Doer, DP> = {
  star: { ack: 10, on: 0.92, early: 0.45, late: 1, sb: 0.5, log: 0.85, chat: 1, ment: 0.12, read: 50, seen: 0.97, ext: 0.6, reply: 0.97, tidy: 0.3 },
  steady: { ack: 90, on: 0.75, early: 0.2, late: 2, sb: 1, log: 1, chat: 1, ment: 0.1, read: 180, seen: 0.88, ext: 0.65, reply: 0.9, tidy: 0.15 },
  late: { ack: 360, on: 0.3, early: 0.05, late: 5, sb: 1.2, log: 1.3, chat: 0.7, ment: 0.04, read: 720, seen: 0.7, ext: 0.55, reply: 0.7, tidy: 0.04 },
  mildlate: { ack: 240, on: 0.5, early: 0.1, late: 2.5, sb: 1, log: 1.15, chat: 0.8, ment: 0.05, read: 300, seen: 0.8, ext: 0.6, reply: 0.85, tidy: 0.08 },
  overloaded: { ack: 180, on: 0.6, early: 0.1, late: 2, sb: 1, log: 1.25, chat: 0.8, ment: 0.05, read: 480, seen: 0.3, ext: 0.7, reply: 0.85, tidy: 0.04 },
  chatty: { ack: 20, on: 0.75, early: 0.2, late: 2, sb: 1, log: 1, chat: 2.2, ment: 0.3, read: 25, seen: 0.98, ext: 0.6, reply: 1, tidy: 0.25 },
  silent: { ack: 60, on: 0.85, early: 0.25, late: 1, sb: 0.6, log: 0.95, chat: 0.2, ment: 0, read: 1500, seen: 0.2, ext: 0.35, reply: 0.6, tidy: 0 },
  reopened: { ack: 30, on: 0.8, early: 0.2, late: 1, sb: 2.4, log: 1.1, chat: 1, ment: 0.1, read: 120, seen: 0.9, ext: 0.6, reply: 0.9, tidy: 0.15 },
  newbie: { ack: 120, on: 0.5, early: 0.1, late: 3, sb: 1.6, log: 1.4, chat: 1.5, ment: 0.1, read: 120, seen: 0.92, ext: 0.6, reply: 0.95, tidy: 0.2 },
  noack: { ack: -1, on: 0.7, early: 0.15, late: 2, sb: 1, log: 1, chat: 0.6, ment: 0.04, read: 360, seen: 0.6, ext: 0.5, reply: 0.8, tidy: 0.04 },
  lastmin: { ack: 240, on: 0.7, early: 0, late: 1, sb: 1, log: 1, chat: 0.8, ment: 0.08, read: 240, seen: 0.8, ext: 0.6, reply: 0.85, tidy: 0.1 },
  mgr: { ack: 45, on: 0.8, early: 0.2, late: 2, sb: 0.8, log: 1, chat: 1, ment: 0.12, read: 90, seen: 0.85, ext: 0.6, reply: 0.95, tidy: 0.3 },
};
// New joiners get better week by week.
const dp = (k: string, t: number): DP => {
  const base = DOER[P[k].doer];
  if (P[k].doer !== "newbie") return base;
  const w = Math.min(4, Math.max(0, (dayOf(t) - P[k].joined!) / 7));
  return { ...base, ack: 120 - 22 * w, on: 0.45 + 0.1 * w, late: 3 - 0.5 * w, sb: 1.8 - 0.25 * w, log: 1.4 - 0.075 * w };
};
type GP = { rev: [number, number] | "slow"; sb: number; ask: number; plan: number; check: number; weight: number; kick: number };
const GIVER: Record<string, GP> = {
  rajesh: { rev: [90, 300], sb: 0.12, ask: 0.6, plan: 0.8, check: 0.5, weight: 0.55, kick: 0.6 },
  sunita: { rev: [120, 360], sb: 0.12, ask: 0.95, plan: 0.4, check: 0.2, weight: 0.45, kick: 0.5 },
  vikram: { rev: [120, 360], sb: 0.11, ask: 0.45, plan: 0.4, check: 0.25, weight: 0.4, kick: 0.4 },
  anil: { rev: [90, 240], sb: 0.11, ask: 0.6, plan: 0.8, check: 0.5, weight: 1.0, kick: 0.6 },
  kavita: { rev: [60, 180], sb: 0.19, ask: 0.9, plan: 0.9, check: 0.8, weight: 1.0, kick: 0.7 },
  irfan: { rev: [60, 240], sb: 0.11, ask: 0.7, plan: 0.4, check: 0.25, weight: 1.0, kick: 0.8 },
  harpreet: { rev: "slow", sb: 0.12, ask: 0.35, plan: 0.2, check: 0.1, weight: 1.5, kick: 0.4 },
  snehal: { rev: [60, 240], sb: 0.09, ask: 0.6, plan: 0.4, check: 0.25, weight: 0.85, kick: 0.5 },
  karthik: { rev: [60, 240], sb: 0.12, ask: 0.6, plan: 0.4, check: 0.25, weight: 0.8, kick: 0.5 },
  pooja: { rev: [45, 150], sb: 0.09, ask: 0.6, plan: 0.6, check: 0.3, weight: 1.6, kick: 0.6 },
  deepak: { rev: [60, 240], sb: 0.11, ask: 0.5, plan: 0.4, check: 0.25, weight: 1.0, kick: 0.5 },
  ritu: { rev: [90, 240], sb: 0.12, ask: 0.6, plan: 0.8, check: 0.5, weight: 0.75, kick: 0.6 },
};

// Words -------------------------------------------------------------------------------------------------
const PARTIES = ["Sharma Distributors", "Patel Enterprises", "Balaji Traders", "Sahyadri Builders", "Shree Ganesh Agencies", "Kaveri Agro", "Om Sai Logistics", "Mehta Polymers", "Gupta Hardware", "Lakshmi Textiles", "Annapurna Foods", "Raghav Steel", "Deccan Pharma", "Vardhman Electricals", "Krishna Motors", "Nandini Dairy", "Sunrise Packaging", "Bharat Tiles", "Ganga Exports", "Coastal Seafoods", "Royal Furnishings", "Saraswati Paper", "Apex Auto Parts", "Sai Krupa Traders", "Jai Hind Cables", "Narmada Chemicals", "Pioneer Pumps", "Silverline Plastics"];
const CITIES: Record<string, string[]> = {
  sn: ["Delhi", "Gurugram", "Noida", "Ludhiana", "Lucknow", "Kanpur", "Jaipur", "Chandigarh"],
  sw: ["Mumbai", "Pune", "Ahmedabad", "Surat", "Nashik", "Thane", "Vadodara"],
  ss: ["Hyderabad", "Chennai", "Coimbatore", "Bengaluru", "Kochi", "Madurai", "Mysuru"],
  any: ["Mumbai", "Delhi", "Pune", "Hyderabad", "Chennai", "Bengaluru", "Ahmedabad", "Jaipur", "Indore", "Nagpur"],
};
const BANKS = ["HDFC", "ICICI", "SBI", "Axis", "Kotak"];
const STATES = ["Maharashtra", "Gujarat", "Karnataka", "Tamil Nadu", "Delhi", "Uttar Pradesh"];
const ROLES = ["Sales executive", "Accounts assistant", "Inside sales associate", "Area sales manager", "HR executive", "Office assistant"];
const CANDS = ["Rohini Kale", "Aditya Rane", "Sneha Pillai", "Kiran Bhat", "Pallavi Joshi", "Manish Tandon", "Tanvi Sood"];
const SURNAMES = ["Khanna", "Bhatia", "Agarwal", "Reddy", "Nair", "Kulkarni", "Chopra", "Mehra"];
const inr = (n: number) => {
  const s0 = String(Math.round(n));
  const last3 = s0.slice(-3), rest = s0.slice(0, -3);
  return "₹" + (rest ? rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",") + "," : "") + last3;
};
type Ctx = Record<string, string>;
const fill = (tpl: string, c: Ctx) => tpl.replace(/\{(\w+)\}/g, (m, k: string) => (k in c ? c[k] : m));

// What gets said, by topic. A task's topic comes from its title (a GST return talks GST, a PF challan
// talks payroll), else from the department of the person doing it. Within a task no line repeats.
//   kick: the giver's first word; q: a question and the giver's answer; early, prog, late: progress as
//   the work goes on; block: what's holding it up; done: the hand-in note; back: why it's sent back;
//   again: why it's reopened after approval; why: why more time is needed.
type Pool = {
  titles: string[]; desc: string[]; kick: string[]; q: [string, string][]; early: string[]; prog: string[]; late: string[];
  block: string[]; done: string[]; back: string[]; again: string[]; why: string[]; tags: string[];
};
const W: Record<string, Pool> = {
  fa: {
    titles: ["Bank reconciliation – {bank} current account – {mon}", "Vendor payment run – {party} and 6 others", "AP ageing review – {mon} close", "Accruals for {mon} – audit, legal and rent", "Fixed asset register – add {mon} purchases", "Customer billing – {party} – {mon} invoices", "Debtors ageing for the credit committee", "Petty cash reconciliation – {city} branch", "Intercompany recon – {party} Pvt Ltd", "Expense claims – {mon} batch", "Prepaid expenses schedule – Q2", "Credit note for {party} – rate difference", "Cash flow forecast – next 4 weeks", "Stock and fire insurance renewal", "Vendor master cleanup – duplicate PANs"],
    desc: ["Use the {bank} statement from the shared drive. Keep the workings in the Q2 folder.", "Auditors will ask for this, so keep the workings clean and referenced.", "Match against the ledger and list anything older than 30 days.", "", "Share the summary sheet first, then the detail."],
    kick: ["{name}, please take this up. Details in the description.", "Auditors will ask for this, keep the workings clean.", "Use the {bank} statement downloaded today.", "{name} pls start today, this is needed for the {mon} close."],
    q: [["Sir, should I include the {party2} entries also?", "Yes, include them."], ["Which period – {mon} only or till date?", "Till date."], ["Do we need the signed copy or is a scan fine?", "Scan is fine for now, original by courier."], ["[bank]The {bank} statement has 2 entries without narration. Should I park them in suspense?", "Park them, and list them separately."]],
    early: ["[bank]Statement received from {bank}, starting the recon.", "Started. Pulling the ledger for {mon}.", "Got the data from AP, working on it."],
    prog: ["Matched all except {n} entries, checking those now.", "{n} of {n2} done.", "Working sheet ready, verifying the totals.", "Half done, rest by tomorrow."],
    late: ["Only {n} entries left, will close today.", "Final check on the totals pending.", "All done except one confirmation."],
    block: ["[bank]Waiting for the {bank} statement, branch says tomorrow.", "Need access to the Q2 folder on the shared drive.", "Tally is very slow today, the server is restarting.", "Waiting for the branch to send their data."],
    done: ["[recon]Recon complete, no open items over 30 days.", "Done. Sheet in the Q2 folder.", "Completed, please check.", "All entries matched ✅ Sharing for review."],
    back: ["Bank recon has 4 unmatched entries over 30 days. Clear them or explain each one.", "The schedule uses September's exchange rate. Please update it to the closing rate.", "Vendor ageing leaves out the debit notes. Include them and run it again.", "Audit fee accrual is missing. Add ₹1,20,000 and share it again.", "Totals don't tie to the trial balance – ₹14,250 difference. Please find it.", "Invoice numbers are missing for 6 entries. The auditors will ask."],
    again: ["Auditor flagged a {amtsmall} difference in this. Reopening – please recheck.", "Found a duplicate entry in the final file. Reopening – please correct."],
    why: ["[bank]The {bank} statement isn't in yet.", "AP hasn't closed the {mon} entries yet.", "The auditor's data request came in between."],
    tags: ["Month-end", "Bank recon", "Audit", "Q2 close", "MIS"],
  },
  gst: {
    titles: ["GST notice reply – ASMT-10 {state}", "e-invoice IRN errors – {party}", "ITC reversal – blocked credits {mon}", "e-way bill mismatch – {party} consignment", "GST refund application – excess cash ledger", "HSN-wise summary check – {mon}", "Vendor GSTIN validation – new vendors {mon}", "GST rate check – new product codes", "ITC mismatch – {party}", "GSTR-1 amendment – {party} invoices"],
    desc: ["Portal deadline is fixed. Don't wait for the last day.", "Use the reconciled purchase register from the shared drive.", "Attach the working and the portal screenshot when done.", "", "Check the notice reference and reply within the time given."],
    kick: ["Portal deadline is fixed, don't wait for the last day.", "{name}, please start today. Use the reconciled purchase register.", "Priority for this week please.", "Check with me before you submit anything on the portal."],
    q: [["Should I file with the late fee or wait for the waiver notification?", "File now, don't wait."], ["Do we claim ITC on the {party2} invoice now or next month?", "Next month, the invoice isn't in 2B yet."], ["The notice mentions FY24-25 also. Should I cover both years?", "Only the year in the notice. Keep it short."], ["Vendor's GSTIN shows cancelled. Should I hold the payment?", "Yes, hold it and inform purchase."], ["2B shows {n} invoices less than our register. Shall I write to the vendors?", "Yes, mail them today with the list."]],
    early: ["Downloaded 2B for {mon}, matching now.", "Started. Pulling the purchase register first.", "Checking the notice and our working from last year."],
    prog: ["Recon done for {n} vendors, {n2} mismatches.", "Draft reply ready, reviewing the annexures.", "{n} invoices still missing in 2B, following up with the vendors."],
    late: ["Uploaded on the portal, validating now.", "Final working ready, one last check.", "All mismatches explained except {n}."],
    block: ["Portal is down since morning.", "OTP is going to the old number, asking IT.", "Purchase register for {mon} isn't final yet."],
    done: ["Filed. ARN shared in the mail.", "Reply submitted on the portal, acknowledgement saved.", "Done, recon sheet in the GST folder.", "Done, please check."],
    back: ["GSTR-1 is missing 3 B2B invoices for {party2}. Add them and share again.", "ITC claimed on a blocked credit (motor vehicle). Reverse it in Table 4B.", "HSN summary doesn't tie to the sales register – ₹18,400 gap.", "The reply cites the wrong notice date. Correct it and attach the reconciliation.", "ITC for {party2} is taken twice in the working. Please correct.", "Place of supply is wrong for the 2 Gujarat invoices. Fix and share again."],
    again: ["Department sent a follow-up query on this. Reopening – please reply with the working.", "Auditor found ITC on 2 cancelled invoices here. Reopening – please reverse."],
    why: ["The portal was down most of yesterday.", "{n} vendors haven't filed their GSTR-1 yet.", "Purchase team hasn't closed the register yet."],
    tags: ["GST", "Compliance", "Urgent"],
  },
  tds: {
    titles: ["TDS default notice (TRACES) – Q1 short deduction", "Form 16A – download and issue for Q1", "TCS on sales – {mon} working", "194Q applicability review – top 20 vendors", "Lower deduction certificate – {party}", "TDS on vendor invoices – check {mon} deductions", "Advance tax working – Q3 estimate"],
    desc: ["Use the vendor ledger and the challans from the TDS folder.", "Check every PAN before filing.", "", "Keep the TRACES download with the working."],
    kick: ["{name}, please take this up. Challans are in the TDS folder.", "Check every PAN before filing please.", "Priority for this week please.", "Check with me before you file anything."],
    q: [["PAN for {party2} is inactive. Deduct at 20%?", "Yes, 20% till they link it."], ["Do we deduct under 194C or 194J on the {party2} invoice?", "194J, it's professional services."], ["Interest is due for 2 days' delay. Pay it with the challan?", "Yes, pay it with the challan."], ["Should Form 16A go by mail or through the portal?", "Mail, with the portal copy attached."]],
    early: ["Started. Pulling the {mon} vendor ledger.", "Downloaded the TRACES report, checking the defaults.", "Collecting the deduction details from AP."],
    prog: ["{n} of {n2} deductees checked.", "Short deduction is only on {n} entries, preparing the correction.", "Challan generated, waiting for the payment."],
    late: ["Correction statement ready, one last check.", "All deductions match 26AS except {n}.", "Final file ready for upload."],
    block: ["TRACES is not loading since morning.", "AP hasn't shared the {mon} invoices yet.", "The DSC has expired, renewing it."],
    done: ["Challan paid, CIN noted in the sheet.", "Return filed, token number in the mail.", "Form 16A issued to all {n2} parties.", "Done, please check."],
    back: ["26Q total doesn't match the challans – ₹3,250 difference under 194J. Please recheck.", "Interest is calculated from the wrong date. Recompute from the due date.", "PAN of two deductees is invalid in the return. Correct before filing.", "194Q is applied below the ₹50 lakh threshold for {party2}. Please correct.", "Challan CIN is missing for {n} entries. Please add."],
    again: ["TRACES shows a short payment of ₹2,140 on this. Reopening – please check.", "Auditor flagged a {amtsmall} difference in this. Reopening – please recheck."],
    why: ["TRACES was down most of yesterday.", "AP hasn't shared the {mon} invoices yet.", "The DSC had expired, renewed only today."],
    tags: ["TDS", "Compliance"],
  },
  pay: {
    titles: ["Overtime register – {mon}", "Leave encashment working – {mon}", "Reimbursement batch – {mon}", "Salary advance recovery schedule"],
    desc: ["Attendance cut-off is the 25th.", "Use the final attendance from HR.", ""],
    kick: ["Attendance cut-off is the 25th, please don't wait for it.", "{name}, please take this up.", "Use the final attendance from HR."],
    q: [["{n} people joined mid-month. Prorate from the joining date?", "Yes, prorate."], ["ESI wage limit is crossed for {n} people. Take them off ESI?", "From next month, as the rules say."], ["Bonus to be paid with the October salary or separately?", "With the October salary."]],
    early: ["Attendance data received, starting.", "Collecting the {mon} attendance from all branches."],
    prog: ["Salary register ready for {n2} people, checking deductions.", "PF working done, ESI pending.", "{n} corrections from the branches, updating."],
    late: ["Bank file ready, waiting for approval.", "Final register ready, cross-checked with last month."],
    block: ["Pune branch hasn't sent the attendance yet.", "EPFO portal is very slow today.", "Two joiners haven't given their bank details."],
    done: ["Challans paid, receipts in the payroll folder.", "Salary file uploaded to the bank ✅", "Done, register shared.", "Completed, please check."],
    back: ["ESI is deducted for 2 people above the wage limit. Please correct.", "Arrears for the 3 promoted people are missing. Add them and run it again.", "PF is calculated on gross instead of basic for the new joiners. Please fix.", "Bank file total doesn't match the register – ₹6,400 difference."],
    again: ["Two people say their arrears are short. Reopening – please check.", "PF challan has the wrong wage month. Reopening – please correct."],
    why: ["Pune branch sent the attendance only today.", "The EPFO portal was down most of yesterday.", "Waiting for the final leave data from HR."],
    tags: ["Payroll", "Compliance"],
  },
  audit: {
    titles: ["Auditor's query list – open points", "Related party schedule – FY25-26", "Fixed asset verification – {city} branch", "Board meeting – Q2 results pack"],
    desc: ["The auditors want this before fieldwork starts.", "Keep one sheet listing what's pending.", ""],
    kick: ["Auditors want this before fieldwork starts.", "{name}, please take this up.", "Keep one sheet listing what's pending."],
    q: [["Auditor wants the original invoices. Scans or originals?", "Scans first, originals on Monday."], ["The board resolution date isn't in the minutes. Whom do I ask?", "Ask the company secretary."]],
    early: ["Got the query list, {n2} points. Starting with the easy ones.", "Pulled the trial balance, mapping the schedules."],
    prog: ["{n} of {n2} queries closed.", "Schedules ready except deferred tax."],
    late: ["Only {n} open points left, all with the auditor.", "Final pack ready, cross-checked with the TB."],
    block: ["The auditor's team isn't available till Thursday.", "The company secretary is on leave."],
    done: ["All queries closed, auditor confirmed.", "Filed on MCA, SRN in the mail.", "Done, pack in the audit folder."],
    back: ["Related party list is missing Coastal Seafoods. Add it and share again.", "Schedule totals don't tie to the trial balance. Please recheck.", "The MGT-7 shareholding table is as of last year. Update it to 31 March."],
    again: ["Auditor came back with 3 more points on this. Reopening.", "Auditor flagged a {amtsmall} difference in this. Reopening – please recheck."],
    why: ["The auditor's team is available only from Thursday.", "The company secretary is on leave till Monday."],
    tags: ["Audit", "Compliance", "Q2 close"],
  },
  col: {
    titles: ["Follow up {party} – {amt} overdue 60+ days", "Cheque bounce – {party} – {amt}", "Ledger confirmation – {party}", "Payment reminders – {city} dealers over 45 days", "Legal notice draft – {party} ({amt})", "Short payment dispute – {party}", "Collection visit – {city} market", "Credit limit review – {party}", "Unapplied receipts – match {n} entries", "Post-dated cheques – deposit schedule", "Settlement proposal – {party}"],
    desc: ["Party has been avoiding calls. Visit if needed.", "Last promise was for the 15th, nothing came.", "Get the signed confirmation, not just an email.", "", "Update the collection tracker after every call."],
    kick: ["Party has been avoiding calls. Please visit if needed.", "Last promise was for the 15th, nothing came.", "{name}, please follow up daily till it's received.", "Escalate to their owner if the accountant doesn't respond."],
    q: [["{party} is asking for a statement first. Shall I send?", "Yes, send the statement today."], ["Can I offer them 2 instalments?", "Okay, 2 instalments max."], ["They're saying the invoice wasn't received. Should I resend?", "Resend it with the delivery proof."]],
    early: ["Called {party}, their accountant will check and call back.", "Sent the statement to {party} this morning."],
    prog: ["Spoke to the accounts head at {party}. Promised {amt} by Monday.", "Visited the {city} office, cheque will be ready Friday.", "Part payment of {amt2} received today."],
    late: ["Balance is only {amt2} now, final cheque promised this week.", "Cheque collected, depositing today."],
    block: ["Their accountant is on leave till Wednesday.", "Owner not picking up calls.", "They want the GST credit note first."],
    done: ["Payment received ✅ {amt} credited today.", "Signed confirmation received.", "Done. Tracker updated.", "Cheque deposited, cleared today."],
    back: ["The ledger confirmation isn't signed by the party. Get the signed copy.", "The follow-up note has no promised payment date. Confirm with the party and update it.", "Amount in the tracker doesn't match the ledger. Please correct it.", "Legal notice has the wrong invoice dates. Please fix before it goes."],
    again: ["{party} disputed the confirmation. Reopening to resolve it.", "The cheque from {party} bounced. Reopening."],
    why: ["Their accountant is on leave till Wednesday.", "{party} asked for a fresh statement first.", "The owner is travelling, back on Monday."],
    tags: ["Collections", "Urgent", "Dealer"],
  },
  sales: {
    titles: ["Quote for {party} – revised, 18% GST separate", "Dealer meet {city} – travel and venue", "Tender – {party} supply contract – documents", "New distributor onboarding – {city}", "Scheme claim – {party} Q2", "Order follow-up – {party} PO {inv}", "Market visit report – {city}", "Price list update – October", "Sample dispatch – {party}", "Competitor pricing check – {city}", "Key account review – {party}"],
    desc: ["Customer wants it by {due}. Keep GST separate.", "Coordinate with logistics for the dates.", "Use the October price list.", "", "Share the draft before sending to the customer."],
    kick: ["Customer wants it by {due}. Keep GST separate in the quote.", "Coordinate with logistics for the dates.", "{name}, please take this up, the customer is waiting.", "Use October's price list only."],
    q: [["{party} wants 30 days credit. Okay to quote?", "Okay, 30 days."], ["Freight to be included or extra?", "Keep it extra."], ["They're asking for 2% extra discount. Allowed?", "1% max, and only for advance payment."]],
    early: ["Spoke to {party}, meeting fixed for Thursday.", "Started, collecting the details from the customer."],
    prog: ["Met the purchase head. Positive.", "[quote]Draft quote ready, checking freight.", "[meet]Dealer confirmed 12 people for the meet.", "[sample]Samples packed, courier tomorrow.", "Shared the details with {party}, waiting for their reply.", "Customer confirmed the details on call."],
    late: ["Customer has verbally agreed, waiting for the PO.", "Final version ready, sending after your OK."],
    block: ["Customer's purchase head is travelling this week.", "Waiting for the freight rate from logistics.", "Tender portal isn't accepting the upload."],
    done: ["[quote]Quote sent to the customer, copy in the mail.", "Report shared.", "[order]Done, PO received ✅", "Completed, please check.", "Done, details in the mail."],
    back: ["[quote]The quote uses the old price list. Use October's, with GST separate.", "[pipeline]Pipeline sheet is missing expected close dates for 6 deals.", "[visit]Visit report has no order value. Add it with the dealer's commitment.", "[tender]Tender documents are missing the signed declaration. Please add it.", "Freight is included in the rate. The customer asked for it separately.", "The customer's GSTIN and billing address are missing. Please add.", "Figures don't match last week's sheet. Please recheck."],
    again: ["[quote]Customer came back – the quote needs the freight line. Reopening.", "{party} wants the delivery schedule too. Reopening.", "Customer asked for changes. Reopening."],
    why: ["The customer's purchase head is travelling this week.", "Logistics hasn't given the freight rate yet.", "{party} moved our meeting to next week."],
    tags: ["Pipeline", "Dealer", "Tender", "Urgent"],
  },
  is: {
    titles: ["Inbound leads follow-up – expo leads", "CRM cleanup – inactive leads", "Demo scheduling – {party}", "Call list – renewals due in {mon}", "Quote revision – {party} (volume discount)", "Webinar leads – qualify and assign", "Lost deals review – reasons", "Upsell list – AMC customers", "Lead source tagging – website forms", "Cold call script update"],
    desc: ["Leads are in the CRM under 'Expo Oct'.", "Prioritise hot leads first.", "Update the status in the CRM after every call.", ""],
    kick: ["Leads are in the CRM under 'Expo Oct'.", "Prioritise the hot leads first.", "{name}, please finish the calls by {due}.", "Update the CRM after every call please."],
    q: [["Should I call the ones marked 'not interested' also?", "No, skip those."], ["{party} wants a demo on Saturday. Okay?", "Okay, I'll join."], ["CRM shows 2 owners for some leads. Whose are they?", "Yours from now."]],
    early: ["Started the calls, {n} done so far.", "Exported the list from the CRM, calling from today."],
    prog: ["Called {n} of {n2}, 4 hot leads.", "Demo fixed for Thursday 3 pm.", "Merged {n} duplicates so far."],
    late: ["Only {n} calls left.", "Summary sheet almost ready."],
    block: ["CRM is logging me out every 10 minutes.", "Numbers in the expo list are incomplete.", "Customer not answering since Monday."],
    done: ["Done, CRM updated.", "All calls done, summary in the sheet.", "Completed ✅ please check.", "Demo done, customer wants the quote."],
    back: ["CRM still has 40 duplicate leads. Merge them before closing.", "The call list is missing the Mumbai leads from the expo.", "Lead status isn't updated for half the calls. Please update.", "The quote revision applies the discount on GST also. Please correct."],
    again: ["Half of these leads are still unassigned in the CRM. Reopening.", "Customer says nobody called back. Reopening – please check."],
    why: ["The CRM was down half of yesterday.", "Half the expo numbers were wrong, getting the right ones.", "{party} wants the demo next week."],
    tags: ["Pipeline", "Urgent"],
  },
  ops: {
    titles: ["Laptops ×{n} for new joiners", "Office AC repair – 3rd floor", "Courier vendor change – rate comparison", "Stationery order – {mon}", "VPN access for the {city} team", "Printer AMC renewal", "Travel booking – {city} dealer meet", "Vehicle insurance renewal – MH 12 {plate}", "Access cards for new joiners", "Internet backup line – ISP quotes", "Pantry vendor – monthly bill check", "Outlook not syncing – {city} branch"],
    desc: ["Get 3 quotes minimum.", "Keep it under {amtsmall}.", "Coordinate with the vendor for a Saturday visit.", ""],
    kick: ["Get 3 quotes minimum.", "Keep the budget under {amtsmall}.", "{name}, please close this by {due}.", "Vendor details are in the description."],
    q: [["Vendor needs 50% advance. Okay?", "Okay, raise the advance request."], ["Dell or Lenovo?", "Lenovo, same as last time."], ["Should I book Saturday for the repair?", "Yes, Saturday is better."]],
    early: ["Called 3 vendors, quotes by tomorrow.", "Checked with the team, starting today."],
    prog: ["2 quotes received, waiting for the third.", "Technician visited, part to be replaced.", "PO raised, delivery Monday.", "Installed on {n} machines."],
    late: ["Delivery today, will install by evening.", "Only the last machine left."],
    block: ["Vendor not picking up calls.", "Part not available, 3 days lead time.", "Waiting for the finance approval."],
    done: ["Delivered and installed.", "Done, invoice sent to accounts.", "Fixed ✅", "Completed, please check."],
    back: ["The comparison needs at least 3 vendors. Add one more.", "Invoice is in the old company name. Get it corrected before payment.", "Asset tags aren't updated in the register. Please update.", "Quote doesn't include installation. Please get the revised one."],
    again: ["The AC is leaking again. Reopening – please call the vendor.", "Invoice came with the wrong GSTIN. Reopening to get it corrected."],
    why: ["The vendor needs 3 more days for delivery.", "The part is out of stock, coming Monday.", "Finance approval is still pending."],
    tags: ["Urgent", "Diwali"],
  },
  hr: {
    titles: ["Recruitment – {role} ({city})", "Interview scheduling – {role}", "Offer letter – {cand}", "Joining formalities – {cand}", "Attendance regularisation – {mon}", "Training calendar – Q3", "Background verification – {n} joiners", "Leave policy update – employee handbook", "Medical insurance – add new joiners"],
    desc: ["Hiring manager is waiting.", "Check with payroll before releasing.", "Share the shortlist first.", ""],
    kick: ["Hiring manager is waiting. Please share profiles by {due}.", "Check with payroll before releasing.", "{name}, please take this up.", "Keep the candidate informed at every step."],
    q: [["CTC band for this role is 6–8 L, right?", "Yes, up to 8."], ["Should I schedule on Saturday also?", "Only if the candidate asks."], ["{cand} wants joining on the 15th. Okay?", "Okay."]],
    early: ["Posted on Naukri, profiles coming in.", "Started, collecting the documents."],
    prog: ["Shortlisted {n} profiles.", "2 interviews done, 2 tomorrow.", "Documents collected, BGV started.", "Draft ready, checking the CTC breakup."],
    late: ["Final round fixed for tomorrow.", "Only the signed copy is pending."],
    block: ["Candidate not responding since Monday.", "Hiring manager hasn't confirmed the panel.", "Waiting for the CTC approval."],
    done: ["Offer released, candidate accepted ✅", "Done, documents filed.", "Completed, please check.", "Calendar shared with all managers."],
    back: ["The offer letter shows the variable pay as fixed. Correct the CTC breakup.", "The interview panel isn't confirmed with the hiring manager.", "BGV form is missing the candidate's signature.", "Joining kit list is missing the laptop request. Please add it."],
    again: ["BGV flagged a gap in {cand}'s documents. Reopening.", "Two managers didn't get the calendar. Reopening – please resend."],
    why: ["The candidate asked for 2 more days.", "The hiring manager is travelling till Thursday.", "CTC approval is still pending."],
    tags: ["Diwali", "Compliance"],
  },
};
// The topic a title talks about, if it says.
const topicOf = (title: string): string | null =>
  /PF|ESI|payroll|bonus|salary|overtime|leave encashment|reimbursement/i.test(title) ? "pay"
    : /GST|ITC|e-invoice|e-way|HSN|LUT|refund|GSTIN/i.test(title) ? "gst"
    : /TDS|26Q|24Q|Form 16|194|TCS|lower deduction|advance tax|ITR|tax audit|3CD|TRACES|tax provision/i.test(title) ? "tds"
    : /AOC|MGT|ROC|PBC|transfer pricing|limited review|auditor|related party|board/i.test(title) ? "audit"
    : null;
const SELF: Record<string, string[]> = {
  any: ["Prepare notes for Monday review", "Clear pending follow-ups", "Update tracker sheet", "Plan next week's calls", "Check mails from auditors", "Call back Mr {surname} re PO"],
  sales: ["Update visit diary", "Book train tickets for the {city} visit", "Call back Mr {surname} re PO", "Prepare dealer list for the {city} trip"],
  tax: ["Read the new GST circular on ITC", "Update the compliance calendar", "Prepare GST training deck"],
  fa: ["Update the cheque register", "File the {mon} vouchers"],
};
const GEN = {
  kick: ["{name}, please take this up.", "Sharing this for action. Ping me if you need any approvals.", "Please close this by {due}. Let me know if anything is stuck.", "{name} pls check and start today."],
  boss: ["Any update on this?", "Please share the draft first.", "Let me know if you need anything from my side.", "Keep me posted.", "Ok", "👍", "Noted", "Good, carry on."],
  thanks: ["Thanks 👍", "Good work.", "Perfect, thanks.", "Approved.", "Noted, thank you.", "Great, thanks {name}.", "👍", "Thanks, well done."],
  fix: ["Ok, will fix.", "Noted, correcting now.", "Sorry, will redo and share.", "Ok, checking.", "Understood, will correct today."],
  refix: ["Corrected, please check.", "Updated as discussed.", "Fixed. Revised file shared.", "Done the changes, please see."],
  reply: ["Working on it, will share by EOD.", "50% done, waiting for 2 confirmations.", "Kal tak ho jayega 🙏", "On it. Stuck on one item, rest is done.", "Sorry for the delay, sending in an hour.", "Will update by evening.", "Almost done, final check pending."],
  hinglish: ["Kal tak ho jayega 🙏", "Thoda time lagega, party ka reply nahi aaya.", "ठीक है, कल तक भेज दूँगा।", "Aaj shaam tak bhej deta hoon."],
  hinDone: ["Ho gaya ✅ check kar lijiye.", "Done hai, check kar lijiye 👍"],
  chatty: ["Also FYI, {party} called again.", "Will update here.", "Just checking, is the format okay?", "Noted the address change also.", "Sharing the draft in a bit 👍", "Thanks for the quick reply!"],
  refuse: ["Sorry, this can't move. Please finish it today.", "Let's not move it. Take help from the team if needed.", "Not possible, it's needed for the review meeting.", "No, it has to go today. Tell me if you're stuck."],
  refuseTax: ["It's a statutory date, it can't move. Please finish today."],
  takeback: ["Taking this back – forgot to attach the copy.", "Taking it back, one sheet is missing. Will resend in an hour.", "Sorry, sent the wrong version. Taking it back."],
};
// A line starting "[word]" is said only on a task whose title has that word, and without the "[word]".
const fits = (title: string, x: string) => !x.startsWith("[") || title.toLowerCase().includes(x.slice(1, x.indexOf("]")).toLowerCase());
const bare = (x: string) => (x.startsWith("[") ? x.slice(x.indexOf("]") + 1).trimStart() : x);
// A line nobody has said on this task yet (from the topic's list, then the general one).
function line(T: { said: Set<string>; ctx: Ctx; title: string }, ...lists: string[][]) {
  for (const xs of lists) {
    const fresh = xs.filter((x) => !T.said.has(x) && fits(T.title, x));
    if (fresh.length) {
      const x = pick(fresh);
      T.said.add(x);
      return fill(bare(x), T.ctx);
    }
  }
  return fill(bare(pick(lists.flat().filter((x) => fits(T.title, x)).concat(GEN.reply))), T.ctx);
}
const typo = (s0: string) => {
  const i = s0.search(/[a-z]{5,}/);
  if (i < 0) return null;
  return s0.slice(0, i + 1) + s0[i + 2] + s0[i + 1] + s0.slice(i + 3);
};

// Tasks and events --------------------------------------------------------------------------------------
type Ev = { at: number; actor: string | null; task: string | null; kind: string; a: Record<string, unknown>; q: number };
type Task = {
  id: string; n: number; creator: string; people: string[]; title: string; desc: string; pri: string; tags: string[];
  start: number | null; due: number | null; priv: boolean; t0: number; dom: string; ctx: Ctx; kind: string;
  evs: Ev[]; items: { id: string; person: string | null; done?: boolean }[]; lastAsk: number; msgs: { id: string; by: string; at: number }[];
  said: Set<string>; // lines already used on this task
  plan?: Record<string, number>;
  since?: Record<string, number>; // when someone added later joined the task
  gap?: { k: string; from: number; to: number }; // taken off the task for a while
};
const TASKS: Task[] = [];
const GLOBAL: Ev[] = [];
let Q = 0;
const emit = (T: Task | null, at0: number, actor: string | null, kind: string, a: Record<string, unknown> = {}) => {
  if (!(at0 < HORIZON)) return false;
  if (T?.gap && actor === T.gap.k && at0 >= T.gap.from && at0 <= T.gap.to) return false;
  (T ? T.evs : GLOBAL).push({ at: Math.round(at0 / 1000) * 1000, actor, task: T ? T.id : null, kind, a, q: Q++ });
  return true;
};
const bucket: Record<string, number> = {}; // send-backs so far against what each reviewer's rate predicts

function newTask(creator: string, people: string[], o: { title?: string; dom?: string; t0: number; due: number | null; kind?: string; pri?: string; priv?: boolean; start?: number | null; tags?: string[]; desc?: string; ctx?: Ctx }): Task {
  const prim = people.find((p) => p !== creator) ?? creator;
  const home = domOf(prim);
  const pool = W[home === "tax" ? (chance(0.65) ? "gst" : "tds") : ["priyanka", "swati"].includes(prim) && chance(0.35) ? "pay" : home] ?? W.fa;
  const region = ["sn", "sw", "ss"].find((r) => P[prim].depts.includes(r as Dept)) ?? { manoj: "sn", jyoti: "sw", arvind: "ss" }[prim];
  const cityKey = region ?? "any";
  const mon = dmy(dayOf(o.t0) - 20);
  const c: Ctx = {
    party: pick(PARTIES), party2: pick(PARTIES), amt: inr(ri(8, 95) * 10000), amt2: inr(ri(1, 6) * 25000), amtsmall: inr(ri(3, 60) * 500),
    city: pick(CITIES[cityKey]), bank: pick(BANKS), mon: MON[mon.getUTCMonth()], month: MONTH[mon.getUTCMonth()], n: String(ri(2, 9)), n2: String(ri(10, 24)),
    inv: `PO-${ri(4100, 9800)}`, role: pick(ROLES), cand: pick(CANDS), state: pick(STATES), plate: `${pick(["AB", "CK", "EX", "GT"])} ${ri(1000, 9999)}`,
    surname: pick(SURNAMES), name: P[prim].first, boss: P[creator].first, due: o.due !== null ? fmtDay(o.due) : "Friday", ...o.ctx,
  };
  if (o.title) {
    // A title written out: its party, amount and city are the ones the chat talks about.
    c.party = PARTIES.find((x) => o.title!.includes(x)) ?? c.party;
    c.amt = o.title.match(/₹[\d,]+/)?.[0] ?? c.amt;
    c.city = Object.values(CITIES).flat().find((x) => o.title!.includes(x)) ?? c.city;
  }
  if (c.party2 === c.party) c.party2 = PARTIES[(PARTIES.indexOf(c.party) + 3) % PARTIES.length];
  const title = fill(o.title ?? pick(pool.titles), c);
  const dom = topicOf(title) ?? (o.dom && W[o.dom] ? o.dom : home === "tax" ? "gst" : home);
  const T: Task = {
    id: uuid(), n: TASKS.length + 1, creator, people, title, desc: fill(o.desc ?? pick(W[dom].desc), c),
    pri: o.pri ?? (chance(0.25) ? (TASKS.length % 4 === 3 ? "critical" : "high") : chance(0.73) ? "medium" : "low"), tags: o.tags ?? (chance(0.6) ? shuffle([...W[dom].tags]).slice(0, ri(1, 2)) : []),
    start: o.start ?? null, due: o.due, priv: o.priv ?? false, t0: o.t0, dom, ctx: c, kind: o.kind ?? "adhoc", evs: [], items: [], lastAsk: -Infinity, msgs: [], said: new Set(),
  };
  TASKS.push(T);
  return T;
}
function domOf(k: string) {
  const d = P[k].depts[0];
  return ["sn", "sw", "ss"].includes(d) ? "sales" : d;
}

// A chat message. Mentions are written as the app writes them: "@Full Name" in the text.
function say(T: Task, t: number, by: string, body: string, o: { reply?: boolean; mention?: string | null; add?: string[]; edit?: boolean; del?: boolean } = {}) {
  if (!(t < HORIZON)) return null;
  const id = uuid();
  const a: Record<string, unknown> = { id, body };
  let text = body;
  const members = [T.creator, ...T.people].filter((k, i, xs) => xs.indexOf(k) === i && k !== by);
  const ment = o.mention === undefined ? (chance(dp(by, t).ment) ? pick(members) : null) : o.mention;
  if (ment && members.includes(ment)) {
    text = chance(0.5) ? `@${full(ment)} ${body}` : `${body} @${full(ment)}`;
    a.body = text;
    a.mentions = [ment];
  }
  if (o.add?.length) {
    a.add = o.add;
    a.mentions = [...((a.mentions as string[]) ?? []), ...o.add];
    a.body = `${o.add.map((k) => `@${full(k)}`).join(" ")} ${body}`;
  }
  const prev = T.msgs.filter((m) => m.by !== by && m.at < t).at(-1);
  if (prev && (o.reply ?? chance(0.09))) a.reply = prev.id;
  if (o.edit) {
    const wrong = typo(String(a.body));
    if (wrong) {
      a.edit = a.body;
      a.body = wrong;
    }
  }
  if (o.del) a.del = true;
  if (!emit(T, t, by, "msg", a)) return null;
  T.msgs.push({ id, by, at: t });
  return id;
}

// Which reviewers send work back: each review adds its chance to the reviewer's running total, and a
// whole one means a send-back. Rates come out as planned, not as luck has it.
// Kavita stays between 30% and 36%; everyone else sends back at most 4 times (the flag, #25, needs 5
// and twice the typical rate), so the flag means her and only her.
function sendsBack(giver: string, doer: string, t: number) {
  const p = Math.min(0.65, GIVER[giver].sb * dp(doer, t).sb);
  const n = (bucket[`${giver}#n`] ?? 0) + 1, b = bucket[`${giver}#b`] ?? 0;
  bucket[`${giver}#n`] = n;
  bucket[giver] = (bucket[giver] ?? rnd() * 0.5) + p;
  const rate = (b + 1) / Math.max(n, 10);
  const go = giver === "kavita"
    ? (bucket[giver] >= 1 || (n >= 8 && b / n < 0.31)) && rate <= 0.36
    : bucket[giver] >= 1 && b < 4 && rate <= 0.12;
  if (go) {
    bucket[giver] -= 1;
    bucket[`${giver}#b`] = b + 1;
  }
  return go;
}
// A send-back that the story needs (a reopen after approval, a recent send-back): counted the same way.
function mayReopen(giver: string, decision: boolean) {
  const n = (bucket[`${giver}#n`] ?? 0) + (decision ? 1 : 0), b = bucket[`${giver}#b`] ?? 0;
  if (giver !== "kavita" && b >= 4) return false;
  bucket[`${giver}#n`] = n;
  bucket[`${giver}#b`] = b + 1;
  return true;
}
// When the giver reviews a hand-in: Harpreet 3-6 office days later; the rest within hours, mostly the
// same day for work handed in on its due date, and often the same evening for something handed in late.
function reviewAt(g: string, h: number, due: number | null = null) {
  const r = GIVER[g]?.rev ?? [240, 720];
  if (r === "slow") return act(g, at(addWork(dayOf(h), ri(3, 6)), ri(10, 18), ri(0, 59)));
  const evening = h - at(dayOf(h), 17, 30);
  const sameDay = Math.min(h + ri(20, 110) * MIN, at(dayOf(h), 20, 45));
  if (!away(g, dayOf(h)) && sameDay > h && ((due !== null && dayOf(h) >= due && chance(0.75)) || (evening > 0 && evening < 3 * HOUR && chance(0.6)))) return sameDay;
  return act(g, h + lognorm((r[0] + r[1]) / 2, 0.5) * MIN);
}

// Logged time, in entries of 30 minutes to 4 hours on office days, saved that evening.
function logTime(T: Task, k: string, from: number, to: number, total: number) {
  if (!(to > from) || total < 15) return;
  const days: number[] = [];
  for (let d = dayOf(from); d <= dayOf(Math.min(to, HORIZON)); d++) if (!away(k, d) && (isWork(d) || P[k].doer === "overloaded")) days.push(d);
  const chosen = days.filter(() => chance(0.75));
  if (!chosen.length && days.length) chosen.push(days[days.length - 1]);
  let left = total;
  chosen.forEach((d, i) => {
    let m = i === chosen.length - 1 ? left : Math.round((left / (chosen.length - i)) * (0.6 + rnd() * 0.8));
    m = Math.max(15, Math.min(m, 600));
    left -= m;
    const parts = m > 240 ? [Math.round(m / 2), m - Math.round(m / 2)] : [m];
    for (const part of parts) {
      const mins = Math.max(15, Math.round(part / 5) * 5);
      const lo = Math.max(from + 5 * MIN, at(d, 9, 40)), hi = Math.min(to - 2 * MIN, HORIZON - MIN);
      let t = P[k].doer === "overloaded" ? at(d, 20, 30) + rnd() * 120 * MIN : at(d, 17, 30) + rnd() * 110 * MIN;
      t = Math.min(Math.max(t, lo), hi);
      if (t < lo || t > hi || dayOf(t) !== d || gone(k, t)) continue;
      emit(T, t, k, "time", { id: uuid(), day: iso(d), min: Math.min(mins, 1440) });
    }
  });
}

// Talk, ticks and asks while someone works on it, from `from` to `to`.
// stage: which part of the whole job this stretch is, 0 the start to 1 the hand-in (what people say
// follows it: starting, under way, nearly there).
function work(T: Task, from: number, to: number, doing: string[], o: { msgs?: number; ticks?: number; asks?: boolean; time?: boolean; stage?: [number, number] } = {}) {
  const pool = W[T.dom] ?? W.fa;
  const span = Math.min(to, HORIZON) - from;
  if (!(span > 10 * MIN)) return;
  const from0 = (k: string) => Math.max(from, T.since?.[k] ?? 0);
  const lead = doing[0];
  const mult = (dp(lead, from).chat + DOER[P[T.creator].doer].chat) / 2;
  const n = o.msgs ?? Math.round(mult * (T.kind === "self" ? 0 : T.kind === "recurring" ? 2.6 : T.people.length > 1 ? 6 : 4.2) * (0.6 + rnd() * 0.8));
  const end = Math.min(to, HORIZON);
  const [s0, s1] = o.stage ?? [0, 1];
  const fr = Array.from({ length: n }, () => rnd()).sort((x, y) => x - y); // where in this stretch each one comes
  for (const f of fr) {
    const g = s0 + f * (s1 - s0); // where in the whole job
    const stage = g < 0.34 ? pool.early : g < 0.75 ? pool.prog : pool.late;
    const atF = (k: string) => spread(k, from0(k), end, f);
    const qs = pool.q.filter(([q]) => !T.said.has(q) && fits(T.title, q));
    if (T.creator !== lead && qs.length && chance(0.28)) {
      const [q, ans] = pick(qs);
      const t1 = atF(lead);
      if (!(t1 < to)) continue;
      T.said.add(q);
      say(T, t1, lead, fill(bare(q), T.ctx));
      const t2 = act(T.creator, t1 + lognorm(40, 0.8) * MIN);
      if (t2 < to) say(T, t2, T.creator, fill(ans, T.ctx), { reply: chance(0.4) });
      continue;
    }
    const k = chance(0.8) ? pick(doing) : T.creator;
    const t1 = atF(k);
    if (!(t1 < to)) continue;
    const text = k === T.creator ? line(T, GEN.boss)
      : chance(0.06) ? line(T, GEN.hinglish)
      : g > 0.25 && g < 0.8 && chance(0.22) ? line(T, pool.block, pool.prog)
      : P[k].doer === "chatty" && chance(0.25) ? line(T, GEN.chatty)
      : line(T, stage, pool.prog, GEN.reply);
    say(T, t1, k, text, { edit: chance(0.025), del: false });
  }
  // Checklist items ticked by whoever has them (or the lead).
  const open = T.items.filter((it) => !it.done);
  const nt = Math.min(open.length, o.ticks ?? open.length);
  const times = Array.from({ length: nt }, () => from + rnd() * span).sort((x, y) => x - y);
  open.slice(0, nt).forEach((it, i) => {
    const k = it.person && doing.includes(it.person) ? it.person : lead;
    const t1 = act(k, Math.max(times[i], from0(k)));
    if (t1 < to && emit(T, t1, k, "check_tick", { id: it.id })) it.done = true;
  });
  // Asking for an update once it's overdue: the giver, a manager above, or Sunita on sales work.
  if (o.asks !== false && T.due !== null) {
    const askers = [T.creator, P[lead].mgr ?? "", ...(["sn", "sw", "ss", "is"].includes(P[lead].depts[0]) ? ["sunita"] : [])]
      .filter((k, i, xs) => k && xs.indexOf(k) === i && !T.people.includes(k) && !(T.priv && k !== T.creator && P[k].layer !== 0));
    let t = Math.max(from + ri(4, 20) * HOUR, chance(0.45) ? at(T.due, 15, ri(0, 50)) : at(addWork(T.due, 1), 10, ri(0, 50)));
    if (T.creator === "kavita" && askers.includes("kavita")) t = Math.min(t, Math.max(from + ri(4, 20) * HOUR, at(addWork(T.due, -2), 10, 30)));
    while (t < to && t < HORIZON) {
      const k = pick(askers.length ? askers : [""]);
      const rate = k === "sunita" ? 0.8 : k ? GIVER[k]?.ask ?? 0.4 : 0;
      if (k && chance(rate)) {
        const t1 = act(k, t);
        if (t1 < to && t1 >= T.lastAsk + 65 * MIN && emit(T, t1, k, "ask")) {
          T.lastAsk = t1;
          if (chance(dp(lead, t1).reply)) {
            const t2 = act(lead, t1 + lognorm(Math.min(dp(lead, t1).read, 600), 0.7) * MIN);
            if (t2 < to) say(T, t2, lead, chance(0.15) ? line(T, GEN.hinglish, GEN.reply) : line(T, GEN.reply), { reply: false });
          }
        }
      }
      t = at(addWork(dayOf(t), ri(2, 3)), ri(10, 17), ri(0, 59));
    }
  }
  for (const k of doing) {
    if (o.time === false) break;
    const plan = T.plan?.[k];
    const total = plan ? plan * dp(k, from).log * (0.85 + rnd() * 0.3) : T.kind === "self" ? ri(3, 12) * 10 : ri(8, 36) * 10;
    logTime(T, k, from0(k), to, Math.round(total * Math.min(1, span / (2 * DAY) + 0.4)));
  }
}

// The setup right after creating: a plan per person, a checklist, the kickoff, a star.
function setup(T: Task, t: number, o: { items?: number; plan?: boolean } = {}) {
  const g = GIVER[T.creator];
  const C = T.creator;
  const others = T.people.filter((k) => k !== C);
  if (o.plan ?? (g ? chance(g.plan) : chance(0.15))) {
    const plan: Record<string, number> = {};
    for (const k of T.people) {
      plan[k] = T.kind === "self" ? ri(2, 8) * 15 : ri(4, 32) * 15;
      emit(T, act(C, t + ri(4, 25) * MIN), C, "plan", { user: k, min: plan[k] });
    }
    T.plan = plan;
  }
  const ni = o.items ?? ((g ? chance(g.check) : chance(0.15)) ? ri(3, 7) : 0);
  for (let i = 0; i < ni; i++) {
    const it = { id: uuid(), person: others.length ? pick(others) : null };
    T.items.push(it);
    const steps = ["Collect the data", "Prepare the working", "Cross-check totals", "Get sign-off", "Share with {boss}", "Upload / file", "Save the acknowledgement", "Update the tracker", "Send copies to the party", "Close open points"];
    emit(T, t + (2 + i * 0.5) * MIN, C, "check_add", { id: it.id, title: ni > 10 ? PBC[i % PBC.length] : fill(steps[i % steps.length], T.ctx), person: it.person, due: null });
  }
  if (others.length && chance(g ? g.kick : 0.3)) say(T, t + ri(1, 9) * MIN + 30_000, C, line(T, W[T.dom].kick, GEN.kick), { mention: chance(0.3) ? others[0] : null });
  if ((T.pri === "high" || T.pri === "critical") && chance(0.35)) emit(T, t + 40_000, C, "star");
}
const PBC = ["Trial balance (final)", "Bank statements – all accounts", "Bank reconciliations – Mar", "Fixed asset register", "Depreciation schedule", "Debtors ageing", "Creditors ageing", "Ledger confirmations – top 20 debtors", "Ledger confirmations – top 20 creditors", "Inventory valuation", "Stock count sheets", "GST returns – all months", "GST reconciliation (books vs returns)", "TDS returns – all quarters", "Form 26AS reconciliation", "Advance tax challans", "Payroll register", "PF and ESI challans", "Bonus working", "Gratuity valuation", "Leave encashment working", "Loan statements", "Interest workings", "Prepaid expenses", "Provisions schedule", "Contingent liabilities list", "Related party list", "Related party transactions", "Board minutes", "Shareholder register", "MSME vendor list", "MSME interest working", "Foreign currency transactions", "Forex revaluation", "Capital work in progress", "Insurance policies", "Lease agreements", "Rent agreements", "Legal cases list", "CSR spend working", "Deferred tax working", "Income tax computation", "Tax audit annexures", "Cash count certificate", "Petty cash register", "Expense vouchers sample", "Sales invoices sample", "Purchase invoices sample", "Credit notes register", "Management representation letter"];

// Got it for each person given the task (never for Amit, mostly; never for someone not joined).
function acks(T: Task, from: number, pending: string[] = []) {
  const got: Record<string, number> = {};
  for (const k of T.people) {
    if (k === T.creator || pending.includes(k) || P[k].joined === null) continue;
    const d = dp(k, from);
    if (d.ack < 0 && chance(0.85)) continue;
    const t = readAt(k, from + lognorm(d.ack < 0 ? 300 : d.ack) * MIN);
    if (t < HORIZON && !gone(k, t)) {
      emit(T, t, k, "ack");
      got[k] = t;
    }
  }
  return got;
}

// The finish: early, on the due date or late, by how this person works.
function finishDay(k: string, T: Task, startDay: number) {
  const d = dp(k, T.t0);
  if (T.due === null) return { day: addWork(startDay, ri(1, 6)), late: false };
  if (chance(d.on)) {
    const due = workOnOrBefore(T.due);
    if (chance(d.early)) return { day: Math.max(startDay, addWork(due, -ri(1, 3))), late: false };
    return { day: Math.max(startDay, due), late: false };
  }
  return { day: addWork(T.due, Math.max(1, Math.ceil(-Math.log(1 - rnd()) * d.late))), late: true };
}

type LifeOpts = { takeBack?: boolean; reopenDone?: boolean; edit?: "pri" | "earlier" | "first" | "title" | "add" | "readd" | "remove"; atAdd?: boolean; ext?: boolean; bin?: string; returns?: number };
// A task that runs its course: given, Got it, started, worked on, handed in, reviewed (sent back
// and redone, maybe), approved; or, for your own task, closed. False if it can't end before now.
function lifeDone(T: Task, o: LifeOpts = {}): boolean {
  const C = T.creator;
  const self = T.people.length === 1 && T.people[0] === C;
  const lead = T.people.find((k) => k !== C) ?? C;
  let t = T.t0;
  let dueAt = t; // when the due date last changed, so a request for more time comes after it
  const saved = { due: T.due, title: T.title, people: [...T.people], b: { ...bucket }, items: T.items.map((i) => ({ ...i })), lastAsk: T.lastAsk };
  const fail = () => {
    T.due = saved.due; T.title = saved.title; T.people = saved.people; T.items = saved.items; T.lastAsk = saved.lastAsk;
    for (const k of Object.keys(bucket)) delete bucket[k];
    Object.assign(bucket, saved.b);
    T.evs = []; T.msgs = []; T.gap = undefined; T.since = undefined; T.plan = undefined;
    return false;
  };
  if (o.edit === "title") {
    const wrong = typo(T.title);
    if (wrong) {
      const right = T.title;
      T.title = wrong;
      emit(T, t, C, "create", createArgs(T));
      T.title = right;
      emit(T, act(C, t + ri(3, 40) * MIN), C, "edit", { title: right });
    } else emit(T, t, C, "create", createArgs(T));
  } else if (o.edit === "first" && T.due !== null) {
    const due = T.due;
    T.due = null;
    emit(T, t, C, "create", createArgs(T));
    T.due = due;
    dueAt = act(C, t + ri(60, 600) * MIN);
    emit(T, dueAt, C, "edit", { due: iso(due) });
  } else emit(T, t, C, "create", createArgs(T));
  setup(T, t);
  if (o.bin) {
    // Binned by mistake within the hour, brought back a day or two later (by its giver, or by Top
    // management); the work starts from there.
    const tb = Math.max(t + ri(30, 80) * MIN, ...T.evs.map((e) => e.at + 2 * MIN));
    const tr = act(o.bin, tb + ri(20, 50) * HOUR);
    if (!(tr < HORIZON - 4 * DAY)) return fail();
    emit(T, tb, C, "bin");
    emit(T, tr, o.bin, "restore");
    t = tr;
  }
  if (o.edit === "pri") emit(T, act(C, t + ri(30, 900) * MIN), C, "edit", { pri: T.pri === "high" ? "critical" : "high" });
  if (o.edit === "remove" && T.due !== null) {
    const te = act(C, t + ri(60, 600) * MIN);
    dueAt = Math.max(dueAt, te);
    emit(T, te, C, "edit", { due: null });
    say(T, te + 40_000, C, "Removing the date for now – no fixed deadline from the customer yet.", { mention: null });
    T.due = null;
  }
  if (o.edit === "earlier" && T.due !== null) {
    const te = act(C, t + ri(60, 900) * MIN);
    const nd = Math.max(dayOf(te) + 1, T.start ?? 0, addWork(T.due, -ri(1, 2)));
    if (nd < T.due) {
      T.due = nd;
      dueAt = Math.max(dueAt, te);
      emit(T, te, C, "edit", { due: iso(nd) });
      say(T, te + 40_000, C, `Client moved the meeting up, so this is now due ${fmtDay(nd)}.`, { mention: null });
    }
  }
  if (self) {
    const ts = act(C, t + ri(5, 600) * MIN);
    if (!Number.isFinite(ts)) return fail();
    emit(T, ts, C, "status", { to: "in_progress", expect: "in_progress" });
    const fd = finishDay(C, T, dayOf(ts));
    const tc = act(C, Math.max(ts + ri(30, 180) * MIN, at(fd.day, ri(10, 18), ri(0, 59))));
    if (!(tc < HORIZON - HOUR)) return fail();
    work(T, ts, tc, [C], { msgs: chance(0.15) ? 1 : 0, asks: false });
    emit(T, tc, C, "status", { to: "done", expect: "done" });
    return true;
  }
  const got = acks(T, t);
  if (o.edit === "add" || o.atAdd || o.edit === "readd") {
    const extra = reportsOf(C).filter((k) => !T.people.includes(k) && !away(k, dayOf(t)) && !gone(k, t + 3 * DAY) && P[k].joined !== null);
    if (extra.length && P[C].layer === 1) {
      const k = pick(extra);
      const ta = act(C, t + ri(120, 1800) * MIN);
      if (o.atAdd) say(T, ta, C, "please help with this one.", { add: [k] });
      else emit(T, ta, C, "edit", { to: [...T.people, k] });
      T.people = [...T.people, k];
      T.since = { ...T.since, [k]: ta + MIN };
      const g2 = readAt(k, ta + MIN + lognorm(Math.max(dp(k, ta).ack, 120)) * MIN);
      if (dp(k, ta).ack > 0 && emit(T, g2, k, "ack")) got[k] = g2;
      if (o.edit === "readd") {
        // Taken off by mistake, then put back the next day (and taps Got it again).
        const tr = act(C, g2 + ri(60, 240) * MIN);
        emit(T, tr, C, "edit", { to: T.people.filter((x) => x !== k) });
        const tb = act(C, tr + ri(18, 30) * HOUR);
        T.gap = { k, from: tr - MIN, to: tb + 2 * MIN };
        emit(T, tb, C, "edit", { to: T.people });
        say(T, tb + MIN, C, `Sorry ${P[k].first}, removed you by mistake yesterday. Added back.`, { mention: null });
        const g3 = readAt(k, tb + MIN + lognorm(Math.max(dp(k, tb).ack, 30)) * MIN);
        if (dp(k, tb).ack > 0 && emit(T, g3, k, "ack")) got[k] = g3;
      }
    }
  }
  const ts = act(lead, Math.max(got[lead] ?? t + lognorm(240) * MIN, T.start !== null ? at(T.start, 9, 45) : 0) + (chance(0.5) ? rnd() * 90 * MIN : DAY * rnd()));
  if (!Number.isFinite(ts) || gone(lead, ts)) return fail();
  emit(T, ts, lead, "status", { to: "in_progress", expect: "in_progress" });
  const doing = T.people.filter((k) => k !== C || T.people.length === 1);
  // When it's handed in, and whether the giver gives more time first.
  const fd = finishDay(lead, T, dayOf(ts));
  let h = P[lead].doer === "lastmin" && !fd.late && T.due !== null ? at(fd.day, 18, ri(5, 50)) : at(fd.day, chance(0.75) ? ri(10, 15) : ri(16, 18), ri(0, 59));
  h = act(lead, Math.max(h, ts + ri(60, 240) * MIN));
  if (!Number.isFinite(h)) return fail();
  if (fd.late && T.due !== null && (o.ext || chance(dp(lead, t).ext))) {
    const overdue = chance(0.3);
    let ta = act(lead, overdue ? at(addWork(T.due, 1), ri(10, 16)) : at(addWork(T.due, -1), ri(10, 17)));
    if (!(ta > Math.max(ts, dueAt))) ta = act(lead, Math.max(ts, dueAt) + ri(60, 240) * MIN);
    if (ta < h - 2 * HOUR) {
      const nd = Math.max(dayOf(h) + (chance(0.25) ? -1 : 0), T.due + 1);
      const why = line(T, W[T.dom].why);
      say(T, ta, lead, askMore(nd, why), { mention: null });
      const tx = act(C, ta + lognorm(120, 0.6) * MIN);
      if (tx < h - HOUR) {
        if (chance(0.82)) {
          emit(T, tx, C, "extend", { due: iso(nd), why: `${why} Moving it to ${fmtDay(nd)}.` });
          T.due = nd;
        } else say(T, tx, C, line(T, ["gst", "tds"].includes(T.dom) ? [...GEN.refuseTax, ...GEN.refuse] : GEN.refuse), { reply: true });
      }
    }
  } else if (!fd.late && T.due !== null && chance(0.06)) {
    // Asks for a few more days in good time, gets them, and uses them: on time now, late against the
    // first date.
    let ta = act(lead, at(addWork(T.due, -1), ri(10, 16)));
    if (!(ta > Math.max(ts, dueAt))) ta = act(lead, Math.max(ts, dueAt) + ri(60, 240) * MIN);
    const nd = addWork(T.due, ri(1, 3));
    const tx = act(C, ta + lognorm(120, 0.6) * MIN);
    const h2 = act(lead, at(nd, ri(10, 15), ri(0, 59)));
    if (tx < h2 - 2 * HOUR && h2 < HORIZON - DAY) {
      const why = line(T, W[T.dom].why);
      say(T, ta, lead, askMore(nd, why), { mention: null });
      emit(T, tx, C, "extend", { due: iso(nd), why: `${why} Moving it to ${fmtDay(nd)}.` });
      T.due = nd;
      h = h2;
    }
  }
  work(T, ts, h, doing);
  // Hand-in and review, round by round.
  let returns = 0;
  for (;;) {
    if (gone(lead, h) || !(h < HORIZON)) return fail();
    if (chance(0.7)) say(T, h - ri(1, 4) * MIN, lead, chance(0.08) ? line(T, GEN.hinDone) : line(T, W[T.dom].done));
    emit(T, h, lead, "status", { to: "done", expect: "in_review" });
    if (o.takeBack && returns === 0) {
      const tb = h + ri(10, 50) * MIN;
      say(T, tb - 40_000, lead, line(T, GEN.takeback));
      emit(T, tb, lead, "status", { to: "in_progress", expect: "in_progress" });
      h = act(lead, tb + ri(60, 180) * MIN);
      if (!(h < HORIZON)) return fail();
      emit(T, h, lead, "status", { to: "done", expect: "in_review" });
      o.takeBack = false;
    }
    const r = reviewAt(C, h, T.due);
    if (!(r < HORIZON - 30 * MIN)) return fail();
    if ((returns < (o.returns ?? 0) && mayReopen(C, true)) || (returns < 3 && sendsBack(C, lead, r))) {
      emit(T, r, C, "reopen", { why: line(T, W[T.dom].back) });
      returns++;
      const tf = act(lead, r + lognorm(60, 0.7) * MIN);
      if (chance(0.7)) say(T, tf, lead, line(T, GEN.fix), { reply: chance(0.3) });
      const h2 = act(lead, r + (0.5 + rnd() * 1.5) * DAY);
      work(T, r, h2, doing, { msgs: ri(0, 1), stage: [0.8, 1] });
      h = h2;
      if (chance(0.6)) say(T, h - 2 * MIN, lead, line(T, GEN.refix));
      continue;
    }
    emit(T, r, C, "status", { to: "done", expect: "done" });
    if (chance(0.5)) say(T, r + ri(1, 5) * MIN, C, line(T, GEN.thanks), { mention: null });
    if (o.reopenDone && mayReopen(C, false)) {
      const ro = act(C, r + ri(1, 8) * DAY);
      const rh = act(lead, ro + (0.5 + rnd()) * DAY);
      const rr = reviewAt(C, rh, T.due);
      if (!(rr < HORIZON - 30 * MIN)) return fail();
      emit(T, ro, C, "reopen", { why: line(T, W[T.dom].again) });
      say(T, act(lead, ro + lognorm(90) * MIN), lead, line(T, GEN.fix));
      work(T, ro, rh, doing, { msgs: 0, stage: [0.8, 1] });
      emit(T, rh, lead, "status", { to: "done", expect: "in_review" });
      emit(T, rr, C, "status", { to: "done", expect: "done" });
    }
    // Someone who leaves the company finishes their work first (only the designed handovers don't).
    const end = Math.max(...T.evs.map((e) => e.at));
    if ([C, ...T.people].some((k) => P[k].left !== undefined && end >= P[k].left!)) return fail();
    return true;
  }
}
const askMore = (nd: number, why: string) => `${pick(["Can we move this to", "Sir, can we shift this to", "Need till"])} ${fmtDay(nd)}? ${why}`;
const createArgs = (T: Task) => ({ title: T.title, desc: T.desc, pri: T.pri, due: T.due === null ? null : iso(T.due), to: T.people, start: T.start === null ? null : iso(T.start), tags: T.tags, private: T.priv });

// A task that is still open now: to do (Got it or not), in progress, or waiting for review.
type Open = { state: "todo" | "prog" | "review"; pending?: string[]; handIn?: number; returned?: boolean; extended?: number; items?: number; ticks?: number };
function lifeOpen(T: Task, o: Open) {
  const C = T.creator;
  const lead = T.people.find((k) => k !== C) ?? C;
  emit(T, T.t0, C, "create", createArgs(T));
  setup(T, T.t0, { items: o.items });
  const got = T.people.length === 1 && lead === C ? { [C]: T.t0 } : acks(T, T.t0, o.pending ?? []);
  if (o.state === "todo") {
    work(T, T.t0 + 30 * MIN, HORIZON, [lead], { msgs: o.pending?.length ? 0 : ri(0, 2), ticks: 0, time: false });
    return;
  }
  let ts = act(lead, Math.max(got[lead] ?? T.t0 + lognorm(200) * MIN, T.start !== null ? at(T.start, 9, 45) : 0) + rnd() * 120 * MIN);
  if (!(ts < HORIZON - HOUR)) ts = act(lead, T.t0 + 20 * MIN); // started before tapping Got it
  if (!(ts < HORIZON - HOUR)) throw new Error(`open task ${T.title}: can't start before now`);
  emit(T, ts, lead, "status", { to: "in_progress", expect: "in_progress" });
  const doing = T.people.filter((k) => k !== C || T.people.length === 1);
  let from = ts;
  if (o.extended !== undefined && T.due !== null) {
    // Asked for more time once already, and is late again.
    const ta = act(lead, at(addWork(T.due, -1), ri(10, 16)));
    const why = line(T, W[T.dom].why);
    say(T, ta, lead, askMore(o.extended, why), { mention: null });
    const tx = act(C, ta + lognorm(120, 0.6) * MIN);
    work(T, from, tx, doing, { ticks: 1, stage: [0, 0.45] });
    emit(T, tx, C, "extend", { due: iso(o.extended), why: `${why} Moving it to ${fmtDay(o.extended)}.` });
    T.due = o.extended;
    from = tx;
  }
  if (o.returned) {
    // Handed in lately and sent back since: the latest office day (at least one back) when it fits,
    // handed in late morning and sent back that afternoon.
    mayReopen(C, true);
    let h1 = 0, r1 = Infinity;
    for (let back = 1; back < 8 && !(r1 < HORIZON - 2 * HOUR && h1 > from + 3 * HOUR); back++) {
      h1 = before(lead, addWork(TODAY, -back), 10, 13);
      r1 = act(C, h1 + ri(60, 240) * MIN);
    }
    if (!(r1 < HORIZON - 2 * HOUR && h1 > from + 3 * HOUR)) throw new Error(`open task ${T.title}: no room for the send-back`);
    work(T, from, h1, doing, { ticks: 2, stage: [from === ts ? 0 : 0.45, 0.95] });
    emit(T, h1, lead, "status", { to: "done", expect: "in_review" });
    emit(T, r1, C, "reopen", { why: line(T, W[T.dom].back) });
    say(T, act(lead, r1 + lognorm(60) * MIN), lead, line(T, GEN.fix), { reply: true });
    from = r1;
  }
  if (o.state === "review") {
    const h = o.handIn! > from + 30 * MIN ? o.handIn! : from + ri(40, 90) * MIN;
    if (!(h < HORIZON - 30 * MIN)) throw new Error(`open task ${T.title}: can't hand in before now`);
    work(T, from, h, doing, { ticks: 99 });
    say(T, h - 2 * MIN, lead, line(T, W[T.dom].done));
    emit(T, h, lead, "status", { to: "done", expect: "in_review" });
    // Waiting: nudges and reads only.
    if (T.due !== null && T.due < TODAY && chance(0.6)) say(T, act(lead, h + 2 * DAY), lead, pick(["Sir, please check when you get a minute.", "Gentle reminder, this is waiting for your review.", "Any update on this?"]), { mention: C });
    return;
  }
  work(T, from, HORIZON, doing, { ticks: o.ticks ?? ri(0, 3), stage: [from === ts ? 0 : o.returned ? 0.8 : 0.45, 0.85] });
}

// The company's work -----------------------------------------------------------------------------------
const W0 = TODAY - 90; // the story starts 90 days back
const officeT = (k: string, d: number) => act(k, at(d, 9, 30) + rnd() * 9 * HOUR);
const canGet = (k: string, t: number) => !away(k, dayOf(t)) && !gone(k, t + 6 * DAY) && P[k].joined !== null && dayOf(t) >= P[k].joined! + 1;
const leadDays = (k: string) => (P[k].key === "farhan" ? ri(0, 2) : ri(2, 8));

// 1. Open work now, designed (state at load time). Due offsets are days from today.
const PRESENT: [string, string, Open["state"], number | null, Partial<Open> & { title?: string; dom?: string; created?: number; priv?: boolean; timer?: boolean; tags?: string[]; desc?: string }][] = [
  // Overdue, being worked on
  ["irfan", "manoj", "prog", -14, { extended: -9, title: "Follow up Sharma Distributors – ₹4,80,000 overdue 60+ days", created: -19 }],
  ["irfan", "manoj", "prog", -6, {}], ["irfan", "manoj", "prog", -3, {}], ["rajesh", "manoj", "prog", -2, { title: "Key account dues – Raghav Steel – ₹12,40,000" }], ["irfan", "manoj", "todo", -1, {}],
  ["harpreet", "rohit", "prog", -6, {}], ["harpreet", "rohit", "prog", -4, {}], ["harpreet", "rohit", "prog", -2, {}], ["sunita", "rohit", "prog", -1, { title: "Dealer meet Delhi – final headcount and venue" }],
  ["pooja", "rakesh", "prog", -5, {}], ["pooja", "rakesh", "prog", -3, {}], ["pooja", "rakesh", "prog", -1, {}],
  ["snehal", "prachi", "prog", -6, { created: -14 }], ["snehal", "prachi", "prog", -4, { created: -12 }], ["snehal", "prachi", "todo", -2, { created: -10 }],
  ["anil", "priyanka", "prog", -3, {}], ["anil", "priyanka", "prog", -1, { title: "Payroll processing – {cur}" }],
  ["deepak", "sunil", "prog", -5, { created: -9 }], ["deepak", "sunil", "prog", -2, { created: -8 }],
  ["harpreet", "amit", "prog", -7, { created: -21, pending: ["amit"], title: "Scheme claim – Krishna Motors Q2" }],
  // Waiting for review, past due (the reviewer is slow or away)
  ["harpreet", "gurpreet", "review", -2, { handIn: -3 }], ["harpreet", "simran", "review", -1, { handIn: -2 }],
  ["karthik", "deepa", "review", -6, { handIn: -9, created: -16 }], ["karthik", "anitha", "review", -3, { handIn: -6, created: -13 }], ["karthik", "mohan", "review", -1, { handIn: -6, created: -12 }],
  // Waiting for review, not yet due
  ["karthik", "srinivas", "review", 3, { handIn: -6, created: -11 }], ["anil", "neha", "review", 2, { handIn: -1 }], ["snehal", "tejas", "review", 4, { handIn: -1 }],
  ["deepak", "farhan", "review", 1, { handIn: -1 }], ["ritu", "nisha", "review", 3, { handIn: -1 }], ["pooja", "ankit", "review", 2, { handIn: -1 }],
  ["pooja", "megha", "review", 0, { handIn: -1 }], ["vikram", "ritu", "review", 5, { handIn: -2, title: "Annual training budget – FY27 draft" }], ["sunita", "snehal", "review", 2, { handIn: -1, title: "West region – Q3 target split by dealer" }],
  // Due today, tomorrow and in 2 days
  ["pooja", "siddharth", "prog", 0, {}], ["anil", "sameer", "prog", 0, { title: "MIS pack – {prev} (revised)" }], ["irfan", "jyoti", "prog", 0, {}], ["deepak", "pradeep", "todo", 0, {}], ["ritu", "swati", "prog", 0, {}], ["rajesh", "irfan", "prog", 0, { title: "Collections review – top 25 overdue parties" }],
  ["pooja", "ayesha", "prog", 1, {}], ["anil", "lakshmi", "todo", 1, { pending: ["lakshmi"], created: -1 }], ["irfan", "arvind", "prog", 1, {}], ["harpreet", "gurpreet", "prog", 1, {}], ["snehal", "nikhil", "prog", 1, {}], ["deepak", "gaurav", "todo", 1, { pending: ["gaurav"], created: -1 }],
  ["pooja", "siddharth", "todo", 2, { pending: ["siddharth"], created: -1 }], ["anil", "rahul", "prog", 2, {}], ["irfan", "shweta", "prog", 2, {}], ["karthik", "deepa", "prog", 2, { created: -8 }], ["sunita", "harpreet", "prog", 2, { title: "North region – dealer scheme closure Q2" }],
  // Got it still pending
  ["harpreet", "amit", "todo", 5, { pending: ["amit"], created: -6 }], ["harpreet", "amit", "todo", 8, { pending: ["amit"], created: -4 }], ["harpreet", "amit", "prog", 3, { pending: ["amit"], created: -7 }],
  ["snehal", "kunal", "todo", 4, { pending: ["kunal"], created: -3, title: "Product training – complete the 5 modules" }], ["snehal", "kunal", "todo", 6, { pending: ["kunal"], created: -2, title: "Shadow Nikhil on Mumbai dealer visits" }],
  ["sunita", "mohan", "todo", 6, { pending: ["mohan"], created: -9, title: "Coimbatore dealer list – update contacts" }], ["pooja", "rakesh", "todo", 4, { pending: ["rakesh"], created: -1 }],
  // More open work across the company
  ["pooja", "ankit", "prog", 6, { returned: true, created: -9 }], ["pooja", "megha", "prog", 9, {}], ["pooja", "ayesha", "todo", 7, {}], ["pooja", "siddharth", "prog", 6, {}],
  ["anil", "neha+sameer", "prog", 8, { title: "Statutory audit – PBC list FY25-26", items: 50, ticks: 22, created: -12, desc: "LONG" }], ["anil", "priyanka", "prog", 5, { timer: true }], ["anil", "priyanka", "todo", 10, {}],
  ["irfan", "shweta", "prog", 9, {}], ["deepak", "farhan", "prog", 4, { timer: true }], ["deepak", "deepak", "prog", 3, { timer: true, title: "Office AC AMC renewal – vendor comparison" }],
  ["ritu", "swati", "prog", 6, { title: "Diwali bonus computation", tags: ["Diwali", "Payroll"] }], ["vikram", "ritu", "prog", 12, { priv: true, title: "Appraisal cycle kickoff – FY26-27 (confidential)" }],
  ["rajesh", "anil+kavita", "prog", 7, { title: "Q2 close – audit schedules and provisions" }], ["sunita", "pooja", "prog", 14, { priv: true, title: "Inside sales incentive scheme – draft (confidential)" }],
  ["snehal", "tejas", "prog", 8, {}], ["snehal", "nikhil", "prog", 5, { returned: true, created: -10 }], ["neha", "neha", "prog", 3, { title: "Prepare notes for Monday review" }], ["siddharth", "siddharth", "prog", 1, { title: "Clear pending CRM follow-ups" }],
];
// Kavita's team: 15 open tasks with 15 different deadlines, from 2 to 27 days out.
const KAVITA_15: [string, string, Open["state"], Partial<Open> & { timer?: boolean }][] = [
  ["fatima", "GSTR-1 – {cur}", "prog", {}], ["vivek", "GSTR-3B – {cur}", "prog", { returned: true }], ["suresh", "TDS 26Q/24Q – Q2 FY26-27", "prog", { timer: true }],
  ["divya", "AOC-4 / MGT-7 – FY25-26", "prog", {}], ["fatima", "ITR-6 (audit case) – FY25-26", "prog", {}], ["vivek", "GSTR-2B vs purchase register recon – {cur}", "prog", {}],
  ["suresh", "TDS challan 281 – {cur}", "todo", {}], ["divya", "Statutory audit queries – Q2 limited review", "prog", {}], ["fatima", "GST annual return GSTR-9 – FY25-26 prep", "todo", {}],
  ["vivek", "e-invoice IRN errors – Coastal Seafoods", "prog", {}], ["suresh", "Form 16A – issue for Q2", "todo", {}], ["divya", "Transfer pricing documentation – FY25-26", "prog", {}],
  ["fatima", "GST notice reply – ASMT-10 Maharashtra", "prog", {}], ["vivek", "LUT renewal for exports FY26-27", "todo", {}], ["suresh", "Lower deduction certificate – Deccan Pharma", "prog", {}],
];
const curMon = `${MON[dmy(TODAY).getUTCMonth()]} ${dmy(TODAY).getUTCFullYear()}`;
const prevMon = `${MON[dmy(TODAY - 31).getUTCMonth()]} ${dmy(TODAY - 31).getUTCFullYear()}`;
const LONG_DESC = "Statutory audit for FY25-26. The auditors (Mehta & Rao LLP) want the PBC items below before fieldwork starts.\n\n" +
  Array.from({ length: 24 }, (_, i) => `${i + 1}. ${PBC[i]} – soft copy in the audit folder, with the working and the ledger extract. Mark anything not applicable with a reason.`).join("\n") +
  "\n\nKeep one sheet listing what's pending, who has it and when it's expected. Don't send anything directly to the auditors without a check.";
const timers: { task: Task; who: string }[] = [];
const presentTasks: Task[] = [];
for (const [c, who, state, dd, x] of PRESENT) {
  const people = who.split("+");
  const lead = people.find((k) => k !== c) ?? c;
  const due = dd === null ? null : TODAY + dd;
  const createdDay = x.created !== undefined ? TODAY + x.created : x.handIn !== undefined ? TODAY + x.handIn - ri(3, 7) : Math.min(state === "prog" ? TODAY - 3 : TODAY - 1, (due ?? TODAY) - ri(4, 10));
  const t0 = before(c, Math.max(createdDay, TODAY - 22), 9.6, 16, 8 * HOUR);
  const title = x.title?.replace("{cur}", curMon).replace("{prev}", prevMon);
  const T = newTask(c, people, { t0, due, title, dom: x.dom, priv: x.priv, tags: x.tags, kind: lead === c ? "self" : "adhoc", desc: x.desc === "LONG" ? LONG_DESC : undefined });
  const handIn = x.handIn !== undefined ? before(lead, TODAY + x.handIn, 11, 18.5) : undefined;
  lifeOpen(T, { state, pending: x.pending, handIn, returned: x.returned, extended: x.extended !== undefined ? TODAY + x.extended : undefined, items: x.items, ticks: x.ticks });
  if (x.timer) timers.push({ task: T, who: lead });
  presentTasks.push(T);
}
{
  const days = shuffle(Array.from({ length: 26 }, (_, i) => TODAY + 2 + i)).slice(0, 15).sort((a, b) => a - b);
  KAVITA_15.forEach(([who, title, state, x], i) => {
    const t0 = before("kavita", TODAY - (x.returned ? 12 : ri(2, 16)), 9.75, 16.5, 8 * HOUR);
    const T = newTask("kavita", [who], { t0, due: days[i], title: title.replace("{cur}", curMon), dom: "tax", tags: shuffle(["GST", "TDS", "Compliance"]).slice(0, 1) });
    lifeOpen(T, { state, returned: x.returned });
    if (x.timer) timers.push({ task: T, who });
    presentTasks.push(T);
  });
}

// 2. Monthly and weekly work, done in the past.
const histTasks: Task[] = [];
// A past task's life, moved a week earlier at a time until it ends before now (and only to weeks when
// its giver and people were there).
const tryLife = (T: Task, o: LifeOpts = {}) => {
  for (let k = 0; k < 8; k++) {
    const there = !away(T.creator, dayOf(T.t0)) && !gone(T.creator, T.t0) && T.people.every((p) => p === T.creator || canGet(p, T.t0));
    if (there && lifeDone(T, { ...o })) return true;
    T.t0 -= 7 * DAY;
    if (T.due !== null) T.due -= 7;
    if (T.start !== null) T.start -= 7;
    if (dayOf(T.t0) < W0) break;
  }
  TASKS.splice(TASKS.indexOf(T), 1);
  return false;
};
const monthly: [string, string, string, number, number][] = [
  // [giver, people, title, due day of month, months after the period]
  ["kavita", "fatima", "GSTR-1 – {m}", 11, 1], ["kavita", "vivek", "GSTR-3B – {m}", 20, 1], ["kavita", "suresh", "TDS challan 281 – {m}", 7, 1],
  ["kavita", "fatima+vivek", "GSTR-2B vs purchase register recon – {m}", 14, 1], ["anil", "lakshmi", "Bank reconciliation – HDFC/ICICI/SBI – {m}", 5, 1],
  ["anil", "sameer", "MIS pack – {m}", 7, 1], ["anil", "priyanka", "Payroll processing – {m}", 28, 0], ["ritu", "swati", "PF & ESI challans – {m}", 15, 1],
];
for (let mo = -4; mo <= 0; mo++) {
  const base = dmy(TODAY);
  for (const [g, who, title, dom, after] of monthly) {
    const period = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + mo, 1));
    const dueDate = new Date(Date.UTC(period.getUTCFullYear(), period.getUTCMonth() + after, dom));
    const due = Math.floor(dueDate.getTime() / DAY);
    const created = addWork(due, -ri(4, 6));
    if (created < W0 + 1 || due >= TODAY - 1) continue;
    const T = newTask(g, who.split("+"), { t0: officeT(g, created), due, title: title.replace("{m}", `${MON[period.getUTCMonth()]} ${period.getUTCFullYear()}`), kind: "recurring", tags: g === "kavita" ? ["GST", "Compliance"].slice(0, ri(1, 2)) : ["Month-end"] });
    if (tryLife(T)) histTasks.push(T);
  }
}
{
  // Weekly: one per week each, Monday to Wednesday.
  let w = 0;
  for (let d = W0 + 1; d < TODAY - 6; d++) {
    if (dow(d) !== 1) continue;
    w++;
    const wk = Math.ceil(((d - Math.floor(Date.UTC(dmy(d).getUTCFullYear(), 0, 1) / DAY)) + 1) / 7);
    const region = ["North", "West", "South"][w % 3];
    const col = ["manoj", "jyoti", "arvind"][w % 3];
    const specs: [string, string[], string][] = [
      ["irfan", [col], `Collection plan – ${region} – wk ${wk}`],
      ["karthik", ["srinivas", "deepa"], `Pipeline update – South – wk ${wk}`],
      ["pooja", [["ankit", "ayesha", "megha"][w % 3]], `Inbound leads follow-up ${dmy(d).getUTCDate()}–${dmy(d + 4).getUTCDate()} ${MON[dmy(d).getUTCMonth()]}`],
    ];
    for (const [g, ppl, title] of specs) {
      const day = isWork(d) ? d : addWork(d, 1);
      if (ppl.some((k) => !canGet(k, at(day, 10)))) continue;
      if (away(g, day)) continue;
      const T = newTask(g, ppl, { t0: officeT(g, day), due: addWork(day, 2), title, kind: "recurring", tags: [g === "irfan" ? "Collections" : "Pipeline"] });
      if (tryLife(T)) histTasks.push(T);
    }
  }
}
// One-offs with a date of their own.
const ONE_OFF: [string, string, string, number, LifeOpts & { items?: number; priv?: boolean; dom?: string }][] = [
  ["kavita", "suresh", "Advance tax – 2nd instalment", -39, {}], ["kavita", "divya", "Tax audit – Form 3CD FY25-26", -24, { reopenDone: true }],
  ["anil", "neha+sameer", "Q1 limited review – auditor queries", -72, {}], ["deepak", "pradeep", "Independence Day – office decoration", -71, {}],
  ["pooja", "ankit", "Ganesh Chaturthi – client greetings list", -52, {}], ["sunita", "harpreet+snehal+karthik", "Q2 dealer scheme closure", -25, { dom: "sales" }],
  ["vikram", "deepak", "Half-yearly stock audit – Bhiwandi warehouse", -33, { dom: "ops" }], ["rajesh", "anil", "Audit fee negotiation (confidential)", -45, { priv: true, dom: "fa" }],
  ["rajesh", "kavita", "Tax provision – Q1 (confidential)", -60, { priv: true, dom: "tax" }], ["vikram", "ritu", "Salary revision proposals – FY27 (confidential)", -20, { priv: true, dom: "hr" }],
  ["vikram", "ritu", "Exit interview summary – Q2 (confidential)", -15, { priv: true, dom: "hr" }], ["sunita", "pooja", "Renewal pipeline – AMC customers (confidential)", -30, { priv: true, dom: "is" }],
  ["rajesh", "anil+kavita+irfan", "Annual budget FY27 – first cut", -18, { dom: "fa" }], ["vikram", "deepak+ritu", "Diwali celebration – arrangements and budget", -6, { dom: "ops" }],
  ["kavita", "vivek", "GSTR-1 amendment – Patel Enterprises invoices", -48, {}], ["anil", "neha", "Customer billing – Annapurna Foods – Sep invoices", -30, { edit: "readd" }], ["kavita", "vivek", "ITC mismatch – Saraswati Paper", -27, { returns: 2, reopenDone: true }],
];
for (const [g, who, title, dd, o] of ONE_OFF) {
  const due = TODAY + dd;
  const T = newTask(g, who.split("+"), { t0: officeT(g, addWork(due, -ri(5, 9))), due, title, priv: o.priv, dom: o.dom, kind: "oneoff" });
  if (tryLife(T, o)) histTasks.push(T);
}
// The rest: everyday work given by managers and directors, and people's own tasks.
const nAdhoc = NTASKS - presentTasks.length - histTasks.length - 10 - 2; // 10 binned now, 2 for Imran below
const givers = Object.keys(GIVER);
const wsum = givers.reduce((a, g) => a + GIVER[g].weight, 0);
const special: LifeOpts[] = [
  ...Array.from({ length: 6 }, () => ({ takeBack: true })), ...Array.from({ length: 5 }, () => ({ reopenDone: true })),
  ...["pri", "pri", "pri", "pri", "pri", "earlier", "earlier", "earlier", "earlier", "earlier", "first", "first", "first", "first", "title", "title", "title", "add", "add", "add", "readd", "remove", "remove"].map((e) => ({ edit: e as LifeOpts["edit"] })),
  { atAdd: true }, { atAdd: true }, { atAdd: true }, { atAdd: true }, ...Array.from({ length: 16 }, () => ({ ext: true })),
];
let made = 0, guard = 0, restoreLeft = 6;
while (made < nAdhoc && guard++ < nAdhoc * 20) {
  const self = chance(0.15);
  let creator: string, people: string[];
  let t0: number;
  if (self) {
    creator = pick(PEOPLE.filter((p) => p.layer > 0 && p.joined !== null && p.key !== "kunal" && p.key !== "rohan").map((p) => p.key));
    people = [creator];
    t0 = officeT(creator, ri(Math.max(W0 + 1, (P[creator].joined ?? 0) + 2), TODAY - 4));
  } else {
    let r = rnd() * wsum;
    creator = givers.find((g) => (r -= GIVER[g].weight) < 0) ?? "pooja";
    t0 = officeT(creator, ri(W0 + 1, TODAY - 5));
    if (!(t0 < NOW)) continue;
    const pool = P[creator].layer === 0
      ? (chance(0.7) ? MANAGERS.filter((m) => reportsOf(creator).includes(m)) : PEOPLE.filter((p) => p.layer === 2 && reportsOf(creator).includes(p.mgr!)).map((p) => p.key))
      : reportsOf(creator);
    const ok = pool.filter((k) => canGet(k, t0));
    if (!ok.length) continue;
    const weight = (k: string) => (P[k].doer === "overloaded" ? 2 : P[k].doer === "star" ? 1.3 : P[k].doer === "newbie" ? 0.7 : P[k].key === "farhan" ? 1.6 : 1);
    const wt = ok.reduce((a, k) => a + weight(k), 0);
    let r2 = rnd() * wt;
    const first = ok.find((k) => (r2 -= weight(k)) < 0) ?? ok[0];
    people = [first];
    if (chance(0.13) && ok.length > 1) people.push(pick(ok.filter((k) => k !== first)));
    if (P[creator].layer === 1 && chance(0.04)) people.push(creator);
  }
  if (away(creator, dayOf(t0)) || gone(creator, t0)) continue;
  const lead = people.find((k) => k !== creator) ?? creator;
  const due = chance(0.1) ? null : addWork(dayOf(t0), self ? ri(0, 3) : leadDays(lead));
  const start = due !== null && chance(0.3) ? Math.min(due, dayOf(t0) + ri(0, 2)) : null;
  const titlePool = self ? [...SELF.any, ...(SELF[domOf(creator)] ?? [])] : undefined;
  const T = newTask(creator, people, { t0, due, start, kind: self ? "self" : "adhoc", title: titlePool ? pick(titlePool) : undefined, desc: self ? "" : undefined, tags: self ? [] : undefined, pri: self ? "low" : undefined });
  let o: LifeOpts = !self && people.length === 1 && special.length && chance(0.25) ? special.shift()! : {};
  if (o.reopenDone && !["irfan", "anil", "deepak", "karthik", "ritu", "pooja"].includes(creator)) {
    special.push(o);
    o = {};
  }
  if (!self && people.length === 1 && restoreLeft > 0 && dayOf(t0) >= TODAY - 22 && dayOf(t0) <= TODAY - 8) {
    o = { bin: restoreLeft === 6 && ["pooja", "harpreet", "snehal"].includes(creator) ? "sunita" : creator };
    if (o.bin === creator && restoreLeft === 6) o = {};
  }
  if (tryLife(T, o)) {
    histTasks.push(T);
    made++;
    if (o.bin) restoreLeft--;
  }
}

// 3. Edge cases on purpose.
{
  const plain = (T: Task) => T.kind === "adhoc" && !T.evs.some((e) => e.kind === "edit");
  const t200 = histTasks.find((T) => plain(T) && T.creator === "rajesh") ?? histTasks.find(plain)!;
  let long = "Reconcile the inter-branch stock transfers between the Bhiwandi warehouse, the Pune depot and the Chennai depot for Q1 and Q2 FY26-27, with the GST on each transfer, the e-way bills and the open debit notes";
  long = long.slice(0, 200).trimEnd();
  t200.title = long.padEnd(200, ".");
  t200.evs.find((e) => e.kind === "create")!.a.title = t200.title;
  const t10 = histTasks.find((T) => plain(T) && T.creator === "pooja" && T !== t200)!;
  t10.tags = ["Q2-close-reconciliation", "Inside-sales-pipeline-q3", "Dealer-scheme-north-2026", "CRM-cleanup-inactive-lds", "Expo-leads-october-batch", "Webinar-leads-qualify-01", "Renewals-due-november-26", "Upsell-AMC-customers-top", "Lost-deals-review-reason", "Cold-call-script-update-2"].map((x) => x.padEnd(24, "x").slice(0, 24));
  t10.evs.find((e) => e.kind === "create")!.a.tags = t10.tags;
  // A Sunday due date, and a start date equal to the due date.
  const sun = histTasks.find((T) => T.kind === "adhoc" && T.due !== null && T.creator === "deepak" && !T.evs.some((e) => e.kind === "extend" || e.kind === "edit"));
  if (sun && dow(sun.due!) !== 0) {
    const d = sun.due! + ((7 - dow(sun.due!)) % 7);
    const ce = sun.evs.find((e) => e.kind === "create")!;
    if (d > dayOf(sun.t0) && sun.evs.every((e) => e.kind !== "status" || dayOf(e.at) <= d + 3)) {
      sun.due = d;
      ce.a.due = iso(d);
      ce.a.start = null;
      sun.start = null;
    }
  }
  const same = histTasks.find((T) => T.kind === "adhoc" && T.start !== null && T.due !== null && T.start < T.due && !T.evs.some((e) => e.kind === "edit" || e.kind === "extend"));
  if (same) {
    same.start = same.due;
    same.evs.find((e) => e.kind === "create")!.a.start = iso(same.due!);
  }
  // A message deleted at once by its sender, then answered anyway.
  const del = histTasks.find((T) => T.people.length === 1 && T.people[0] !== T.creator && T.msgs.length >= 2 && T.creator === "irfan");
  if (del) {
    const s0 = del.evs.find((e) => e.kind === "status" && e.a.to === "in_progress")!;
    const id = say(del, s0.at + 20 * MIN, del.people[0], "Sent the statement to Om Sai Logistics by mistake, ignore", { del: true, mention: null });
    say(del, s0.at + 50 * MIN, del.creator, "What was this about?", { reply: false, mention: null });
    del.evs.at(-1)!.a.reply = id;
  }
  // A few more messages deleted or corrected at once.
  let nd = 0;
  for (const T of histTasks) {
    if (nd >= 5) break;
    const m = T.evs.find((e) => e.kind === "msg" && !e.a.edit && !e.a.del && !e.a.add && String(e.a.body).length > 25);
    if (m && chance(0.3)) {
      m.a.del = true;
      nd++;
    }
  }
}

// 4. Bins: 10 tasks made by mistake and binned, and 6 binned and brought back, all in the last 25 days.
for (let i = 0; i < 10; i++) {
  const g = pick(["pooja", "anil", "irfan", "deepak", "snehal", "ritu", "harpreet", "kavita"]);
  const day = addWork(TODAY - ri(4, 24), 0);
  const t0 = officeT(g, isWork(day) ? day : addWork(day, 1));
  if (!(t0 < NOW - 2 * HOUR)) continue;
  const ok = reportsOf(g).filter((k) => canGet(k, t0));
  if (!ok.length) continue;
  const T = newTask(g, [pick(ok)], { t0, due: addWork(dayOf(t0), ri(2, 5)), kind: "binned" });
  if (chance(0.5)) T.title += " (duplicate)";
  emit(T, t0, g, "create", createArgs(T));
  const tb = t0 + ri(5, 110) * MIN;
  if (chance(0.5)) say(T, tb - MIN, g, pick(["Created this twice by mistake, deleting.", "Wrong person, will make a new one.", "Ignore this one, sorry."]), { mention: null });
  emit(T, tb, g, "bin");
}
// 5. Imran leaves: his two open tasks and his own handover notes go to Irfan.
{
  const left = P.imran.left!;
  const A = newTask("irfan", ["imran"], { t0: officeT("irfan", TODAY - 36), due: TODAY - 24, title: "Key accounts – Raghav Steel ledger reconciliation", dom: "col" });
  emit(A, A.t0, "irfan", "create", createArgs(A));
  setup(A, A.t0, { plan: false, items: 3 });
  emit(A, readAt("imran", A.t0 + 40 * MIN), "imran", "ack");
  const sa = act("imran", A.t0 + 3 * HOUR);
  emit(A, sa, "imran", "status", { to: "in_progress", expect: "in_progress" });
  work(A, sa, left - HOUR, ["imran"], { msgs: 3, ticks: 1, asks: false });
  const B = newTask("rajesh", ["imran"], { t0: officeT("rajesh", TODAY - 34), due: TODAY - 22, title: "Key accounts – Q2 balance confirmations (top 10 parties)", dom: "col" });
  emit(B, B.t0, "rajesh", "create", createArgs(B));
  setup(B, B.t0, { plan: true, items: 0 });
  emit(B, readAt("imran", B.t0 + 30 * MIN), "imran", "ack");
  const sb = act("imran", B.t0 + 2 * HOUR);
  emit(B, sb, "imran", "status", { to: "in_progress", expect: "in_progress" });
  work(B, sb, left - HOUR, ["imran"], { msgs: 2, asks: false });
  const Cn = newTask("imran", ["imran"], { t0: officeT("imran", TODAY - 31), due: TODAY - 28, title: "Handover notes – key accounts", dom: "col", kind: "self", desc: "" });
  emit(Cn, Cn.t0, "imran", "create", createArgs(Cn));
  emit(Cn, Cn.t0 + 20 * MIN, "imran", "status", { to: "in_progress", expect: "in_progress" });
  logTime(Cn, "imran", Cn.t0, left - HOUR, 180);
  emit(null, left, "rajesh", "deactivate", { user: "imran", to: "irfan", tasks: [A.id, B.id, Cn.id] });
  for (const T of [A, B, Cn]) {
    T.people = T.people.map((k) => (k === "imran" ? "irfan" : k)).filter((k, i, xs) => xs.indexOf(k) === i);
    T.since = { irfan: left };
    if (T.creator === "imran") T.creator = "irfan";
    emit(T, left + 1000, null, "_deact");
    emit(T, readAt("irfan", left + ri(30, 90) * MIN), "irfan", "ack");
  }
  const ca = act("irfan", left + DAY);
  say(A, ca, "irfan", "Taking this over from Imran. Ledger from Raghav Steel received, matching now.", { mention: null });
  work(A, ca, ca + 3 * DAY, ["irfan"], { msgs: 0, asks: false });
  emit(A, act("irfan", ca + 3 * DAY), "irfan", "status", { to: "done", expect: "done" });
  const cb = act("irfan", left + 2 * HOUR);
  work(B, cb, cb + 5 * DAY, ["irfan"], { msgs: 1, asks: false });
  const hb = act("irfan", cb + 5 * DAY);
  emit(B, hb, "irfan", "status", { to: "done", expect: "in_review" });
  emit(B, reviewAt("rajesh", hb), "rajesh", "status", { to: "done", expect: "done" });
  emit(Cn, act("irfan", left + 3 * HOUR), "irfan", "status", { to: "done", expect: "done" });
  histTasks.push(A, B, Cn);
}

// 6. Sunil goes on leave and Deepak moves two of his tasks to Pradeep; others go on leave too.
{
  emit(null, act("deepak", at(TODAY - 5, 16)), "deepak", "away", { user: "sunil", until: iso(TODAY + 6) });
  for (let i = 0; i < 2; i++) {
    const t0 = officeT("deepak", TODAY - 12 + i);
    const T = newTask("deepak", ["sunil"], { t0, due: TODAY + 2 + i * 3, dom: "ops" });
    emit(T, t0, "deepak", "create", createArgs(T));
    setup(T, t0, { plan: false });
    emit(T, readAt("sunil", t0 + 30 * MIN), "sunil", "ack");
    const st = act("sunil", t0 + 2 * HOUR);
    emit(T, st, "sunil", "status", { to: "in_progress", expect: "in_progress" });
    work(T, st, at(TODAY - 5, 15), ["sunil"], { msgs: 1, asks: false });
    const te = act("deepak", at(TODAY - 3, 11));
    emit(T, te, "deepak", "edit", { to: ["pradeep"] });
    say(T, te + MIN, "deepak", "Sunil is on leave till " + fmtDay(TODAY + 6) + ". Pradeep, please take this over.", { mention: "pradeep" });
    T.people = ["pradeep"];
    T.since = { pradeep: te };
    emit(T, readAt("pradeep", te + 40 * MIN), "pradeep", "ack");
    work(T, act("pradeep", te + 2 * HOUR), HORIZON, ["pradeep"], { msgs: 1 });
    presentTasks.push(T);
  }
  emit(null, act("kavita", at(TODAY - 21, 15)), "kavita", "away", { user: "divya", until: iso(TODAY - 12) });
  emit(null, act("karthik", at(TODAY - 6, 17)), "karthik", "away", { user: "karthik", until: iso(TODAY + 3) });
  emit(null, act("snehal", at(TODAY - 9, 12)), "snehal", "away", { user: "prachi", until: iso(TODAY + 2) });
}

// 7. Running timers now: three started an hour or two ago, Priyanka's this morning and forgotten.
for (const { task, who } of timers) {
  let t = NOW - ri(60, 120) * MIN;
  if (who === "priyanka") {
    let d = TODAY;
    while (!isWork(d) || at(d, 9, 15) > NOW - 2 * HOUR) d--;
    t = at(d, 9, 15);
  }
  const busy = task.evs.filter((e) => e.kind === "status").at(-1)!;
  if (busy.at > t) t = busy.at + 10 * MIN;
  emit(task, t, who, "timer");
}

// 8. Stars by people on and above the work, and Sunita's on sales work.
for (const T of TASKS) {
  if (T.evs.some((e) => e.kind === "bin")) continue;
  for (const k of T.people) if (k !== T.creator && chance(0.1)) emit(T, readAt(k, Math.max(T.t0 + DAY, (T.since?.[k] ?? 0) + HOUR)), k, "star");
  if (P[T.people[0]].depts.some((d) => ["sn", "sw", "ss", "is"].includes(d)) && T.creator !== "sunita" && (T.pri === "high" || T.pri === "critical") && chance(0.25)) emit(T, readAt("sunita", T.t0 + 3 * HOUR), "sunita", "star");
}

// Reads: after each burst, everyone else on the task opens it after their usual delay (and always
// before they act). The 09:00 job's reminders go in at 09:00 each day.
const NOTIFIES = new Set(["create", "ack", "status", "reopen", "extend", "edit", "ask", "msg"]);
for (const T of TASKS) {
  T.evs.sort((a, b) => a.at - b.at || a.q - b.q);
  for (let i = 1; i < T.evs.length; i++) if (T.evs[i].at <= T.evs[i - 1].at) T.evs[i].at = T.evs[i - 1].at + 1000;
  const reads: Ev[] = [];
  let members = new Set<string>();
  let binned = false;
  const lastNote: Record<string, number> = {}, lastRead: Record<string, number> = {}, next: Record<string, number> = {};
  for (const e of T.evs) {
    if (e.kind === "create") members = new Set([e.actor!, ...(e.a.to as string[])]);
    if (e.kind === "edit" && e.a.to) members = new Set([e.actor!, ...(e.a.to as string[])]);
    if (e.kind === "msg" && e.a.add) for (const k of e.a.add as string[]) members.add(k);
    if (e.kind === "_deact") members = new Set([T.creator, ...T.people]);
    if (e.kind === "bin") binned = true;
    if (e.kind === "restore") binned = false;
    for (const k of members) if (next[k] !== undefined && next[k] <= e.at) { lastRead[k] = next[k]; delete next[k]; }
    const k0 = e.actor;
    if (k0 && members.has(k0) && (lastNote[k0] ?? 0) > (lastRead[k0] ?? 0) && next[k0] === undefined && e.kind !== "create") {
      const r = Math.max(lastNote[k0] + 5000, e.at - ri(1, 4) * MIN);
      if (r < e.at) { reads.push({ at: r, actor: k0, task: T.id, kind: "read", a: {}, q: Q++ }); lastRead[k0] = r; }
    }
    if (!NOTIFIES.has(e.kind)) continue;
    for (const k of members) {
      if (k === k0 || P[k].joined === null || gone(k, e.at) || (binned && k !== T.creator)) continue;
      lastNote[k] = e.at;
      if (next[k] !== undefined) continue;
      if (!chance(P[k].layer === 0 ? 0.35 : dp(k, e.at).seen)) continue; // didn't open it this time
      const r = readAt(k, e.at + lognorm(dp(k, e.at).read, 0.8) * MIN);
      if (r < HORIZON && !gone(k, r)) { next[k] = r; reads.push({ at: r, actor: k, task: T.id, kind: "read", a: {}, q: Q++ }); }
    }
  }
  T.evs.push(...reads);
}
// "Mark all read" in the bell, for the tidy ones.
for (const p of PEOPLE) {
  const rate = p.layer === 0 ? 0.03 : DOER[p.doer].tidy;
  if (!rate || p.joined === null) continue;
  for (let d = Math.max(W0, p.joined); d <= TODAY; d += ri(2, 5)) if (chance(rate * 1.1)) {
    const t = readAt(p.key, at(d, ri(8, 21), ri(0, 59)));
    if (t < HORIZON && !gone(p.key, t)) emit(null, t, p.key, "bell_read");
  }
}
for (let d = W0; d <= TODAY; d++) emit(null, at(d, 9), null, "remind", { day: iso(d) });

// All events in time order, at least a second apart -------------------------------------------------------
const EVENTS: Ev[] = [...GLOBAL, ...TASKS.flatMap((T) => T.evs)].sort((a, b) => a.at - b.at || a.q - b.q);
for (let i = 1; i < EVENTS.length; i++) if (EVENTS[i].at < EVENTS[i - 1].at + 1000) EVENTS[i].at = EVENTS[i - 1].at + 1000;
while (EVENTS.length && EVENTS.at(-1)!.at >= HORIZON) EVENTS.pop();

// Replay the story with the database's rules, to catch a story the database would refuse, and to
// write down what happened (facts.json) and how each task ends (checked before commit) -------------------
type F = {
  id: string; title: string; creator: string; created: string; private: boolean; firstDue: string | null; finalDue: string | null;
  status: string; binned: boolean; completedAt: string | null; updatedAt: string; deletedAt: string | null;
  assignees: { id: string; name: string; added: string; removed: string | null; gotIt: string | null; plannedMin: number | null; loggedMin: number }[];
  events: { kind: string; at: string; by: string | null; reason?: string; from?: string | null; to?: string | null }[];
};
const byId = new Map(TASKS.map((T) => [T.id, T]));
const facts = new Map<string, F & { _st: { status: string; due: number | null; creator: string; asg: Map<string, { added: number; ack: number | null; removed: number | null; plan: number | null; log: number }>; binned: boolean; lastAsk: number; done: Set<string>; items: number; updated: number; completed: number | null; deleted: number | null; createdDay: number; msgs: Set<string> } }>();
const name = (k: string | null) => (k ? full(k) : null);
const stamp = (ms: number) => isoTime(ms);
let timersNow = 0;
const fail = (e: Ev, why: string) => {
  if (process.env.SEED_DEBUG) for (const x of EVENTS.filter((y) => y.task === e.task)) console.error(isoTime(x.at), x.kind, x.actor, JSON.stringify(x.a).slice(0, 90));
  throw new Error(`story check: event at ${isoTime(e.at)} (${e.kind} by ${e.actor} on ${byId.get(e.task ?? "")?.title ?? "-"}): ${why}`);
};
const canAssign = (by: string, k: string) => k === by || (P[by].layer === 0 && P[k].layer > 0) || (P[by].layer === 1 && P[k].mgr === by);
for (const e of EVENTS) {
  if (e.kind === "remind" || e.kind === "bell_read" || e.kind === "away" || e.kind === "_deact") continue;
  // Nothing said or written keeps a template token: a "[word]" for the title, or a "{party}" not filled in.
  for (const v of Object.values(e.a)) if (typeof v === "string" && /\[\w+\]|\{\w+\}/.test(v)) fail(e, `a template token in "${v}"`);
  if (e.actor && (gone(e.actor, e.at) || away(e.actor, dayOf(e.at)) && e.kind !== "read" && e.kind !== "away")) fail(e, "the person can't act now");
  if (e.kind === "deactivate") {
    for (const f of facts.values()) {
      const st = f._st;
      if (st.status === "done") continue;
      const im = st.asg.get("imran");
      if (im && im.removed === null) {
        im.removed = e.at;
        const ir = st.asg.get("irfan");
        if (!ir || ir.removed !== null) st.asg.set("irfan", { added: e.at, ack: null, removed: null, plan: null, log: ir?.log ?? 0 });
      }
      if (st.creator === "imran") { st.creator = "irfan"; st.updated = e.at; }
    }
    continue;
  }
  const T = byId.get(e.task!)!;
  let f = facts.get(T.id)!;
  const by = e.actor!;
  if (e.kind === "create") {
    const a = e.a;
    for (const k of a.to as string[]) if (!canAssign(by, k)) fail(e, `can't assign ${k}`);
    if (a.private && P[by].layer !== 0) fail(e, "private by non-TM");
    f = {
      id: T.id, title: String(a.title), creator: full(by), created: stamp(e.at), private: Boolean(a.private), firstDue: (a.due as string) ?? null, finalDue: null,
      status: "todo", binned: false, completedAt: null, updatedAt: "", deletedAt: null, assignees: [], events: [],
      _st: { status: "todo", due: a.due ? Math.floor(Date.parse(String(a.due)) / DAY) : null, creator: by, asg: new Map(), binned: false, lastAsk: -Infinity, done: new Set(), items: 0, updated: e.at, completed: null, deleted: null, createdDay: dayOf(e.at), msgs: new Set() },
    };
    for (const k of a.to as string[]) f._st.asg.set(k, { added: e.at, ack: k === by ? e.at : null, removed: null, plan: null, log: 0 });
    facts.set(T.id, f);
    continue;
  }
  if (!f) fail(e, "before the task exists");
  const st = f._st;
  const asg = (k: string) => { const x = st.asg.get(k); return x && x.removed === null ? x : null; };
  const member = (k: string) => k === st.creator || (asg(k) !== null && !st.binned);
  const open = () => st.status !== "done" && !st.binned;
  const above = (m: string, k: string) => P[k].mgr === m || (P[k].mgr !== null && P[P[k].mgr!].mgr === m);
  const sees = (k: string) => P[k].layer === 0 || k === st.creator
    || (!st.binned && (asg(k) !== null || (P[k].layer === 1 && !f.private && [...st.asg].some(([x, v]) => v.removed === null && above(k, x)))));
  switch (e.kind) {
    case "read": break;
    case "star": if (!sees(by)) fail(e, "star: can't see the task"); break;
    case "plan": if (by !== st.creator || st.binned || !asg(String(e.a.user))) fail(e, "plan"); asg(String(e.a.user))!.plan = Number(e.a.min); break;
    case "ack": { const x = asg(by); if (!x || x.ack !== null) fail(e, "ack: not pending"); x!.ack = e.at; break; }
    case "status": {
      if (!member(by)) fail(e, "status: not on the task");
      const to = String(e.a.to);
      let next = to;
      let kind = "";
      if (by !== st.creator) {
        if (st.status === "done") fail(e, "assignee reopens");
        if (to === "done") next = "in_review";
      } else if (["in_review", "done"].includes(st.status) && next !== "done" && next !== st.status) fail(e, "creator reopens without reopen_task");
      else if (next === "in_review" && st.status !== "in_review") fail(e, "creator sends for review");
      if (next === st.status) fail(e, `no change (${next})`);
      kind = next === "in_review" ? "submitted" : next === "done" && st.status === "in_review" ? "approved" : next === "done" ? "closed" : st.status === "in_review" ? (by !== st.creator ? "taken_back" : "returned") : st.status === "done" ? "reopened" : next === "in_progress" ? "started" : "to_do";
      if (next !== e.a.expect) fail(e, `expected ${e.a.expect}, would be ${next}`);
      st.status = next;
      st.completed = next === "done" ? e.at : null;
      st.updated = e.at;
      f.events.push({ kind, at: stamp(e.at), by: name(by) });
      break;
    }
    case "reopen": {
      if (by !== st.creator || st.binned || !["in_review", "done"].includes(st.status)) fail(e, "reopen");
      f.events.push({ kind: st.status === "in_review" ? "returned" : "reopened", at: stamp(e.at), by: name(by), reason: String(e.a.why) });
      st.status = "in_progress"; st.completed = null; st.updated = e.at;
      break;
    }
    case "extend": {
      const nd = Math.floor(Date.parse(String(e.a.due)) / DAY);
      if (by !== st.creator || !open() || st.due === null || nd <= st.due) fail(e, "extend");
      f.events.push({ kind: "due", at: stamp(e.at), by: name(by), from: iso(st.due!), to: String(e.a.due), reason: String(e.a.why) });
      st.due = nd; st.updated = e.at;
      break;
    }
    case "edit": {
      if (by !== st.creator || st.binned) fail(e, "edit");
      if ("due" in e.a) {
        const nd = e.a.due === null ? null : Math.floor(Date.parse(String(e.a.due)) / DAY);
        if (nd !== null && st.due !== null && nd > st.due) fail(e, "a later date without Extend");
        if (nd !== st.due) f.events.push({ kind: "due", at: stamp(e.at), by: name(by), from: st.due === null ? null : iso(st.due), to: nd === null ? null : iso(nd) });
        if (f.firstDue === null && nd !== null) f.firstDue = iso(nd);
        st.due = nd;
      }
      if (e.a.to) {
        const to = e.a.to as string[];
        for (const k of to) if (!asg(k) && !canAssign(by, k)) fail(e, `edit: can't assign ${k}`);
        for (const [k, x] of st.asg) if (x.removed === null && !to.includes(k)) x.removed = e.at;
        for (const k of to) if (!asg(k)) st.asg.set(k, { added: e.at, ack: k === by ? e.at : null, removed: null, plan: null, log: st.asg.get(k)?.log ?? 0 });
      }
      st.updated = e.at;
      break;
    }
    case "ask": {
      if (asg(by) || !open() || !sees(by) || e.at < st.lastAsk + HOUR || (by === st.creator && st.status === "in_review")) fail(e, "ask");
      st.lastAsk = e.at; st.updated = e.at;
      f.events.push({ kind: "update_asked", at: stamp(e.at), by: name(by) });
      break;
    }
    case "msg": {
      if (!member(by)) fail(e, "message: not on the task");
      if (e.a.add) {
        if (by !== st.creator) fail(e, "@-add by non-creator");
        for (const k of e.a.add as string[]) if (!asg(k)) { if (!canAssign(by, k)) fail(e, "@-add"); st.asg.set(k, { added: e.at, ack: null, removed: null, plan: null, log: 0 }); }
      }
      if (e.a.reply && !st.msgs.has(String(e.a.reply))) fail(e, "reply to a message not in this chat");
      st.msgs.add(String(e.a.id));
      break;
    }
    case "time": {
      if (!member(by) || !open()) fail(e, "time: closed or not on it");
      const d = Math.floor(Date.parse(String(e.a.day)) / DAY);
      if (d > dayOf(e.at) || d < st.createdDay || d > TODAY) fail(e, "time: day out of range");
      const x = st.asg.get(by);
      if (x) x.log += Number(e.a.min);
      else (st as unknown as { creatorLog?: number }).creatorLog = ((st as unknown as { creatorLog?: number }).creatorLog ?? 0) + Number(e.a.min);
      break;
    }
    case "check_add": if (!member(by) || !open() || st.items >= 50) fail(e, "checklist add"); if (e.a.person && !member(String(e.a.person))) fail(e, "checklist person"); st.items++; break;
    case "check_tick": if (!member(by) || !open()) fail(e, "checklist tick"); break;
    case "timer": if (!member(by) || !open()) fail(e, "timer"); timersNow++; break;
    case "bin": if (by !== st.creator || st.binned) fail(e, "bin"); st.binned = true; st.deleted = e.at; st.updated = e.at; break;
    case "restore": if ((by !== st.creator && P[by].layer !== 0) || !st.binned) fail(e, "restore"); st.binned = false; st.deleted = null; st.updated = e.at; break;
    default: fail(e, "unknown kind");
  }
}
const FACTS: F[] = [...facts.values()].map((f) => {
  const st = f._st;
  return {
    ...f, _st: undefined, finalDue: st.due === null ? null : iso(st.due), status: st.status, binned: st.binned, creator: full(st.creator),
    completedAt: st.completed === null ? null : stamp(st.completed), updatedAt: stamp(st.updated), deletedAt: st.deleted === null ? null : stamp(st.deleted),
    assignees: [...st.asg].map(([k, x]) => ({ id: idOf(k), name: full(k), added: stamp(x.added), removed: x.removed === null ? null : stamp(x.removed), gotIt: x.ack === null ? null : stamp(x.ack), plannedMin: x.plan, loggedMin: x.log })),
  } as F;
});

// Stats -----------------------------------------------------------------------------------------------------
const cnt = (k: string) => EVENTS.filter((e) => e.kind === k).length;
const live = [...facts.values()].filter((f) => !f._st.binned);
const openT = live.filter((f) => f._st.status !== "done");
const dueIn = (n: number) => openT.filter((f) => f._st.due === TODAY + n && f._st.status !== "in_review").length;
const rev: Record<string, { reviews: number; back: number }> = {};
for (const f of facts.values()) for (const ev of f.events) {
  const g = ev.by;
  if (!g || !["approved", "returned", "reopened"].includes(ev.kind)) continue;
  rev[g] ??= { reviews: 0, back: 0 };
  if (ev.kind !== "reopened") rev[g].reviews++;
  if (ev.kind !== "approved") rev[g].back++;
}
const madeLate: Record<string, number> = {};
for (const f of facts.values()) {
  const st = f._st;
  if (st.status !== "done" || st.due === null) continue;
  const subs = f.events.filter((x) => x.kind === "submitted");
  const lastSub = subs.at(-1);
  const appr = f.events.filter((x) => x.kind === "approved").at(-1);
  if (lastSub && appr && dayOf(Date.parse(lastSub.at)) <= st.due && dayOf(Date.parse(appr.at)) > st.due) madeLate[full(st.creator)] = (madeLate[full(st.creator)] ?? 0) + 1;
}
const stats = {
  tasks: facts.size, done: live.filter((f) => f._st.status === "done").length, open: openT.length, binnedNow: [...facts.values()].filter((f) => f._st.binned).length,
  restored: cnt("restore"), private: [...facts.values()].filter((f) => f.private).length,
  self: TASKS.filter((T) => T.people.length === 1 && T.people[0] === T.creator).length, multi: TASKS.filter((T) => T.people.length > 1).length,
  todo: openT.filter((f) => f._st.status === "todo").length, inProgress: openT.filter((f) => f._st.status === "in_progress").length,
  inReview: openT.filter((f) => f._st.status === "in_review").length, inReviewPastDue: openT.filter((f) => f._st.status === "in_review" && f._st.due !== null && f._st.due < TODAY).length,
  overdue: openT.filter((f) => f._st.due !== null && f._st.due < TODAY).length, dueToday: dueIn(0), dueTomorrow: dueIn(1), dueIn2Days: dueIn(2),
  gotItPending: openT.reduce((a, f) => a + [...f._st.asg].filter(([k, x]) => x.removed === null && x.ack === null && k !== f._st.creator).length, 0),
  timers: timersNow, events: EVENTS.length, messages: cnt("msg"), mentions: EVENTS.filter((e) => e.kind === "msg" && e.a.mentions).length,
  replies: EVENTS.filter((e) => e.kind === "msg" && e.a.reply).length, edited: EVENTS.filter((e) => e.kind === "msg" && e.a.edit).length, deleted: EVENTS.filter((e) => e.kind === "msg" && e.a.del).length,
  extensions: cnt("extend"), returns: [...facts.values()].reduce((a, f) => a + f.events.filter((x) => x.kind === "returned").length, 0),
  reopens: [...facts.values()].reduce((a, f) => a + f.events.filter((x) => x.kind === "reopened").length, 0), takeBacks: [...facts.values()].reduce((a, f) => a + f.events.filter((x) => x.kind === "taken_back").length, 0),
  asks: cnt("ask"), timeEntries: cnt("time"), hours: Math.round(EVENTS.filter((e) => e.kind === "time").reduce((a, e) => a + Number(e.a.min), 0) / 60),
  checklist: cnt("check_add"), ticks: cnt("check_tick"), plans: cnt("plan"), acks: cnt("ack"), reads: cnt("read"), bellReads: cnt("bell_read"), stars: cnt("star"), edits: cnt("edit"),
  kavitaOpen: openT.filter((f) => [...f._st.asg.keys()].some((k) => P[k].mgr === "kavita")).length,
  kavitaDeadlines: new Set(openT.filter((f) => [...f._st.asg.keys()].some((k) => P[k].mgr === "kavita")).map((f) => f._st.due)).size,
  reviewers: Object.fromEntries(Object.entries(rev).map(([g, x]) => [g, `${x.back}/${x.reviews} = ${Math.round((100 * x.back) / Math.max(1, x.reviews))}%`])),
  madeLateByReview: madeLate,
};
{
  const decided = Object.entries(rev).filter(([, x]) => x.reviews >= 5).map(([, x]) => x.back / x.reviews).sort((a, b) => a - b);
  const typical = decided.length % 2 ? decided[decided.length >> 1] : (decided[decided.length / 2 - 1] + decided[decided.length / 2]) / 2;
  const flagged = Object.entries(rev).filter(([, x]) => x.reviews >= 10 && x.back >= 5 && x.back / x.reviews >= 2 * typical).map(([g]) => g);
  if (flagged.join() !== "Kavita Iyer") throw new Error(`the send-back flag would be on ${flagged.join(", ") || "nobody"}, not on Kavita alone: generate with another --seed`);
  if (!(madeLate["Harpreet Bedi"] >= 3) || Object.entries(madeLate).some(([g, x]) => g !== "Harpreet Bedi" && x >= madeLate["Harpreet Bedi"]))
    throw new Error(`Harpreet's slow reviews don't stand out (${JSON.stringify(madeLate)}): generate with another --seed`);
}
const createdBefore55 = [...facts.values()].filter((f) => dayOf(Date.parse(f.created)) < TODAY - 55 && f._st.status !== "done" && !f._st.binned);
if (createdBefore55.length) throw new Error(`tasks made before day -55 still open: ${createdBefore55.map((f) => f.title).join("; ")}`);

// Files -------------------------------------------------------------------------------------------------------
const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "out");
mkdirSync(OUT, { recursive: true });
const q = (v: unknown) => (v === null || v === undefined ? "null" : `'${String(v).replace(/'/g, "''")}'`);
const uid = (k: string | null) => (k ? `'${idOf(k)}'` : "null");
const ids = (v: unknown) => (Array.isArray(v) ? v.map((k) => idOf(String(k))) : v);
const jsonArgs = (e: Ev) => {
  const a: Record<string, unknown> = { ...e.a };
  for (const k of ["to", "add", "mentions"]) if (a[k]) a[k] = ids(a[k]);
  if (e.kind === "deactivate") a.to = idOf(String(a.to));
  for (const k of ["user", "person"]) if (a[k]) a[k] = idOf(String(a[k]));
  if (a.tasks) delete a.tasks;
  return JSON.stringify(a);
};
const sqlEvents = EVENTS.filter((e) => !e.kind.startsWith("_"));
const lines: string[] = [];
const out = (x: string) => lines.push(x);
out(`-- Inlooop test company: generated by design/seed/seed.ts --seed ${SEED} --now ${isoTime(NOW)} --tasks ${NTASKS}. Don't edit.`);
out(`-- ${sqlEvents.length} events. One transaction: refused, it changes nothing. See design/seed/README.md.`);
out(`\\set ON_ERROR_STOP on`);
out(`\\set QUIET on`);
out(`\\encoding UTF8`);
out(`begin;`);
out(`set local statement_timeout = 0;`);
out(`set local lock_timeout = '5s';`);
out(`set local idle_in_transaction_session_timeout = 0;`);
out(`set local request.jwt.claims = '';`);
out(`create temp table seed_people (id uuid primary key, email text not null, full_name text not null, pos int not null, mgr uuid, created timestamptz not null, joined timestamptz) on commit drop;`);
out(`insert into seed_people values\n` + PEOPLE.map((p) => `(${uid(p.key)}, ${q(email(p.key))}, ${q(full(p.key))}, ${p.layer}, ${uid(p.mgr)}, ${q(isoTime(at(p.since, 10)))}, ${p.joined === null ? "null" : q(isoTime(at(p.joined, 10, 30)))})`).join(",\n") + ";");
out(`create temp table seed_depts (name text primary key, lead uuid not null, members uuid[] not null) on commit drop;`);
out(`insert into seed_depts values\n` + DEPTS.map((d) => `(${q(d.name)}, ${uid(d.lead)}, array[${PEOPLE.filter((p) => p.depts.includes(d.key)).map((p) => uid(p.key)).join(", ")}]::uuid[])`).join(",\n") + ";");
out(`create temp table seed_ev (n int primary key, at timestamptz not null, actor uuid, task uuid, kind text not null, a jsonb not null) on commit drop;`);
for (let i = 0; i < sqlEvents.length; i += 1000) {
  out(`insert into seed_ev values\n` + sqlEvents.slice(i, i + 1000).map((e, j) => `(${i + j + 1}, ${q(isoTime(e.at))}, ${uid(e.actor)}, ${e.task ? `'${e.task}'` : "null"}, ${q(e.kind)}, ${q(jsonArgs(e))})`).join(",\n") + ";");
}
out(`create temp table seed_tasks (id uuid primary key) on commit drop;`);
out(`insert into seed_tasks select task from seed_ev where kind = 'create';`);
out(`create temp table seed_expect (id uuid primary key, status text not null, binned boolean not null, due date, people text not null, acked text not null, updated_at timestamptz not null, completed_at timestamptz, deleted_at timestamptz) on commit drop;`);
const exp = [...facts.values()].map((f) => {
  const st = f._st;
  const cur = [...st.asg].filter(([, x]) => x.removed === null);
  const people = cur.map(([k]) => idOf(k)).sort().join(",");
  const acked = cur.filter(([, x]) => x.ack !== null).map(([k]) => idOf(k)).sort().join(",");
  return `('${f.id}', ${q(st.status)}, ${st.binned}, ${st.due === null ? "null" : q(iso(st.due))}, ${q(people)}, ${q(acked)}, ${q(stamp(st.updated))}, ${st.completed === null ? "null" : q(stamp(st.completed))}, ${st.deleted === null ? "null" : q(stamp(st.deleted))})`;
});
for (let i = 0; i < exp.length; i += 500) out(`insert into seed_expect values\n${exp.slice(i, i + 500).join(",\n")};`);
out(readFileSync(join(HERE, "player.sql"), "utf8"));
out(`commit;`);
writeFileSync(join(OUT, "seed.sql"), lines.join("\n") + "\n");

writeFileSync(join(OUT, "local-accounts.sql"), [
  `-- The 50 test accounts for the local test database only (live: node --env-file=.env.local design/seed/accounts.ts up).`,
  `insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at) values`,
  PEOPLE.map((p) => `  (${uid(p.key)}, ${q(email(p.key))}, ${q(JSON.stringify({ full_name: full(p.key) }))}, ${p.joined === null ? "null" : "now()"})`).join(",\n") + ";",
].join("\n") + "\n");
writeFileSync(join(OUT, "accounts.json"), JSON.stringify(PEOPLE.map((p) => ({ id: idOf(p.key), email: email(p.key), full_name: full(p.key), invited: p.joined === null, banned: p.left !== undefined })), null, 1) + "\n");
const layerName = ["Top management", "Middle management", "Lower management"];
writeFileSync(join(OUT, "accounts.md"), [
  `# Inlooop test company: who's who`, ``, `Generated ${isoTime(NOW)} (seed ${SEED}). All on @${DOMAIN}, one shared password (SEED_PASSWORD in .env.local).`, ``,
  `| Name | Email | Layer | Reports to | Departments (lead ★) | Job | What to look for |`, `|---|---|---|---|---|---|---|`,
  ...PEOPLE.map((p) => `| ${full(p.key)} | ${email(p.key)} | ${layerName[p.layer]} | ${p.mgr ? full(p.mgr) : "–"} | ${p.depts.map((d) => DEPTS.find((x) => x.key === d)!.name + (DEPTS.find((x) => x.key === d)!.lead === p.key ? " ★" : "")).join(", ")} | ${p.job} | ${p.note}${p.leave && p.leave[1] >= TODAY ? ` (until ${fmtDay(p.leave[1])})` : ""} |`),
  ``, `Sign in as Sunita (director), Kavita (15 deadlines), Neha (star), Manoj (chronic late), Priyanka (overloaded) or Ayesha (new joiner), in a private window.`,
].join("\n") + "\n");
writeFileSync(join(OUT, "facts.json"), JSON.stringify({ generated: isoTime(NOW), seed: SEED, today: iso(TODAY), people: PEOPLE.map((p) => ({ id: idOf(p.key), name: full(p.key), layer: p.layer, manager: p.mgr ? idOf(p.mgr) : null, archetype: p.doer, note: p.note })), stats, tasks: FACTS }, null, 1) + "\n");

console.log(`seed ${SEED}, now ${isoTime(NOW)} (${fmtDay(TODAY)} IST), ${Date.now() - started} ms`);
console.log(JSON.stringify(stats, null, 1));
