// The persona testers' browser kit (Phase 3 bug hunt, plan of 23 Oct 2026). Each tester agent is one
// of the 50 test people and drives the LIVE app in its own headless Chromium, signed in as itself.
//
//   import { session } from "./kit.mjs";
//   const s = await session("neha.joshi@seed.inloop.test", { phone: false });
//   await s.step("open my tasks", async (page) => { ... });
//   s.note({ severity: "high", title: "...", steps: "...", expected: "...", actual: "...", shot: await s.shot("x") });
//   await s.done();   // writes design/qa/out/<slug>/report.json
//
// Safety, enforced here and not left to the tester:
//   - signs in only as @seed.inloop.test people, with SEED_PASSWORD (node --env-file=.env.local);
//   - blocks every request that names a real person or a real task (ids in out/realids.json,
//     written just before the run), so nobody real gets a task, a mention, a bell row or a pop-up;
//   - blocks changes on the Team page (invites, deactivation, the org chart), password-reset emails
//     and password changes. Blocked requests are listed in the report, never silently.
//
// Playwright comes from the npx cache (no dependency in package.json): see findPlaywright().
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const BASE = process.env.QA_BASE ?? "https://app.inlooop.com";
const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "out");
const DOMAIN = "@seed.inloop.test";

function findPlaywright() {
  const root = join(homedir(), ".npm", "_npx");
  for (const d of existsSync(root) ? readdirSync(root) : []) {
    const p = join(root, d, "node_modules", "playwright");
    if (existsSync(join(p, "package.json"))) return createRequire(import.meta.url)(p);
  }
  throw new Error("Playwright isn't in the npx cache. Run: npx -y playwright@1 --version");
}

function realIds() {
  const file = join(OUT, "realids.json");
  if (!existsSync(file)) throw new Error("design/qa/out/realids.json is missing: the lead writes it before the run.");
  const { people = [], tasks = [] } = JSON.parse(readFileSync(file, "utf8"));
  if (!people.length) throw new Error("realids.json lists no real people: refusing to run unguarded.");
  return [...people, ...tasks].map((id) => id.toLowerCase());
}

// timezoneId: the device's clock, India by default (another one tests the company-day boundaries).
// fresh: a sign-in of its own, neither read from nor saved to the person's shared session file, so it
// can run beside that person's tester.
export async function session(email, { phone = false, label = "", timezoneId = "Asia/Kolkata", fresh = false } = {}) {
  if (!email.endsWith(DOMAIN)) throw new Error(`Testers sign in only as ${DOMAIN} people, not ${email}.`);
  if (!process.env.SEED_PASSWORD) throw new Error("SEED_PASSWORD is missing: run with node --env-file=.env.local.");
  const guarded = realIds();
  const slug = email.split("@")[0] + (label ? `-${label}` : phone ? "-phone" : "");
  const dir = join(OUT, slug);
  mkdirSync(dir, { recursive: true });
  // One sign-in per person, shared by their desktop and phone runs: the sign-in service allows only
  // about 30 sign-ins per 5 minutes from one machine, and 50 testers share this one.
  const state = fresh ? null : join(OUT, `${email.split("@")[0]}.state.json`);

  const { chromium } = findPlaywright();
  const browser = await chromium.launch();
  const context = await browser.newContext({
    ...(phone
      ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
      : { viewport: { width: 1440, height: 900 } }),
    locale: "en-IN",
    timezoneId,
    ...(state && existsSync(state) ? { storageState: state } : {}),
  });
  const report = { email, phone, started: new Date().toISOString(), steps: [], notes: [], console: [], failed: [], blocked: [] };

  await context.route("**/*", (route) => {
    const req = route.request();
    const url = req.url();
    const body = (req.postData() ?? "").toLowerCase();
    const path = new URL(url).pathname;
    const why =
      url.includes("/auth/v1/recover") ? "password-reset email"
      : url.includes("/auth/v1/user") && req.method() === "PUT" ? "password change"
      : req.method() === "POST" && path.startsWith("/team") ? "a change on the Team page (invites, deactivation, org chart)"
      : guarded.some((id) => body.includes(id) || url.toLowerCase().includes(id)) && req.method() !== "GET" ? "names a real person or task"
      : null;
    if (why) {
      report.blocked.push({ at: new Date().toISOString(), why, method: req.method(), path });
      return route.abort("blockedbyclient");
    }
    return route.continue();
  });

  const page = await context.newPage();
  page.on("console", (m) => m.type() === "error" && report.console.push({ text: m.text().slice(0, 500), url: page.url() }));
  page.on("pageerror", (e) => report.console.push({ text: `page error: ${e.message}`.slice(0, 500), url: page.url() }));
  page.on("requestfailed", (r) => {
    const f = r.failure()?.errorText ?? "";
    if (!f.includes("blockedbyclient") && !f.includes("ERR_ABORTED")) report.failed.push({ url: r.url().slice(0, 200), error: f });
  });
  page.on("response", (r) => r.status() >= 500 && report.failed.push({ url: r.url().slice(0, 200), status: r.status() }));

  let shots = 0;
  const s = {
    page,
    context,
    report,
    BASE,
    // A screenshot, saved beside the report; returns its path for a note.
    async shot(name = "shot") {
      const file = join(dir, `${String(++shots).padStart(2, "0")}-${name.replace(/[^a-z0-9-]+/gi, "-")}.png`);
      await page.screenshot({ path: file, fullPage: false }).catch(() => {});
      return file;
    },
    // One user action, timed. A failure is recorded (with a screenshot), not thrown, so the run goes on.
    async step(name, fn) {
      const t = Date.now();
      try {
        await fn(page);
        report.steps.push({ name, ok: true, ms: Date.now() - t });
        return true;
      } catch (e) {
        const shot = await s.shot(`fail-${name}`);
        report.steps.push({ name, ok: false, ms: Date.now() - t, error: String(e?.message ?? e).slice(0, 800), shot });
        return false;
      }
    },
    // A finding: severity (critical | high | medium | low), title, steps, expected, actual, shot, and
    // kind (bug | ux | copy | speed | idea).
    note(n) {
      report.notes.push({ at: new Date().toISOString(), url: page.url(), ...n });
    },
    // Signed in already (a saved session that still works)? Then nothing to do. Otherwise sign in,
    // waiting and trying again when the sign-in service says too many tries (up to about 4 minutes).
    async signIn() {
      return s.step("sign in", async (p) => {
        await p.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
        if (!new URL(p.url()).pathname.startsWith("/login")) return;
        for (let attempt = 0; ; attempt++) {
          await p.goto(`${BASE}/login`, { waitUntil: "domcontentloaded" });
          // Typed before the page is live, the email is wiped when it starts up: wait, then check.
          await p.waitForLoadState("networkidle").catch(() => {});
          for (let i = 0; i < 3 && (await p.inputValue("#email")) !== email; i++) {
            await p.fill("#email", email);
            await p.fill("#password", process.env.SEED_PASSWORD);
            await p.waitForTimeout(300);
          }
          await p.getByRole("button", { name: "Sign in", exact: true }).click();
          const ok = await p.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 20_000 }).then(() => true, () => false);
          if (ok) break;
          const text = (await p.locator("body").innerText().catch(() => "")).toLowerCase();
          if (attempt >= 4 || !/too many|rate limit|try again (later|in)/.test(text)) {
            throw new Error(`sign-in failed: ${text.match(/[^\n]*(wrong|invalid|not|couldn|blocked|confirm)[^\n]*/)?.[0] ?? "still on the sign-in page"}`);
          }
          await p.waitForTimeout(30_000 * (attempt + 1));
        }
        if (state) await context.storageState({ path: state });
      });
    },
    async done() {
      report.finished = new Date().toISOString();
      writeFileSync(join(dir, "report.json"), JSON.stringify(report, null, 2));
      // The newest session for this person's next run: the sign-in service rotates its refresh token, and
      // an old one used again ends the session. (So one person's runs go one at a time.)
      if (state) await context.storageState({ path: state }).catch(() => {});
      await browser.close();
      return join(dir, "report.json");
    },
  };
  return s;
}
