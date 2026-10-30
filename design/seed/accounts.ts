// The test company's 50 accounts on the live project (plan of 23 Oct 2026, Phase 2). From the project root:
//   node --env-file=.env.local design/seed/accounts.ts up      make (or update) the 50 accounts, fixed ids
//   node --env-file=.env.local design/seed/accounts.ts files   remove their files from Storage (before cleanup.sql)
//   node --env-file=.env.local design/seed/accounts.ts down    delete the accounts (after cleanup.sql)
// Touches only accounts on @seed.inloop.test. `up` reads out/accounts.json (node design/seed/seed.ts writes
// it) and the shared password SEED_PASSWORD (16 or more characters, in .env.local, never printed).
// createUser sends no email. The invited two get no password and stay unconfirmed; Imran (who left) can't
// sign in, as lib/data/admin.ts blockSignIn does it.
import { readFileSync } from "node:fs";
import { createClient, type User } from "@supabase/supabase-js";

const DOMAIN = "@seed.inloop.test";
const ours = (email: string | undefined | null) => !!email && email.toLowerCase().endsWith(DOMAIN);
const cmd = process.argv[2];
if (!["up", "files", "down"].includes(cmd ?? "")) {
  console.error("usage: node --env-file=.env.local design/seed/accounts.ts up | files | down");
  process.exit(2);
}
type Account = { id: string; email: string; full_name: string; invited: boolean; banned: boolean };
const accounts: Account[] = cmd === "up" ? JSON.parse(readFileSync(new URL("./out/accounts.json", import.meta.url), "utf8")) : [];
if (cmd === "up") {
  const bad = accounts.filter((a) => !/^[a-z]+\.[a-z]+@seed\.inloop\.test$/.test(a.email) || !/^5eed0000-/.test(a.id));
  if (accounts.length !== 50 || bad.length) throw new Error(`refusing: out/accounts.json must list the 50 test accounts only (${bad.map((a) => a.email).join(", ")})`);
  if ((process.env.SEED_PASSWORD ?? "").length < 16) throw new Error("refusing: set SEED_PASSWORD (16 or more characters) in .env.local first");
}
const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SECRET_KEY;
if (!url || !key) throw new Error("run with node --env-file=.env.local (NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY)");
const sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const admin = sb.auth.admin;
const must = <T>(r: { data: T; error: { message: string } | null }, what: string): T => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data;
};

// Every account on the test domain, whoever made it.
async function testUsers() {
  const found: User[] = [];
  for (let page = 1; ; page++) {
    const { users } = must(await admin.listUsers({ page, perPage: 1000 }), "listing accounts");
    found.push(...users.filter((u) => ours(u.email)));
    if (users.length < 1000) return found;
  }
}

if (cmd === "up") {
  const password = process.env.SEED_PASSWORD!;
  for (const a of accounts) {
    const got = await admin.getUserById(a.id);
    if (got.error && got.error.status !== 404) throw new Error(`${a.email}: ${got.error.message}`);
    const existing = got.error ? null : got.data.user;
    if (existing && !ours(existing.email)) throw new Error(`refusing: id ${a.id} belongs to ${existing.email}, not a test account`);
    const attrs = a.invited
      ? { email: a.email, email_confirm: false, user_metadata: { full_name: a.full_name } }
      : { email: a.email, email_confirm: true, password, user_metadata: { full_name: a.full_name } };
    if (existing) must(await admin.updateUserById(a.id, attrs), a.email);
    else must(await admin.createUser({ id: a.id, ...attrs }), a.email);
    if (a.banned) must(await admin.updateUserById(a.id, { ban_duration: "876000h" }), `${a.email} (blocking sign-in)`);
    console.log(`${existing ? "updated" : "made   "} ${a.email}${a.invited ? " (invited, no password)" : ""}${a.banned ? " (sign-in blocked)" : ""}`);
  }
}

if (cmd === "files") {
  // Each test task's folder in "attachments", files test people put on other tasks, and their photo folders.
  const ids = (await testUsers()).map((u) => u.id);
  if (!ids.length) {
    console.log("no test accounts");
    process.exit(0);
  }
  const inFolder = async (bucket: string, prefix: string): Promise<string[]> => {
    const items = must(await sb.storage.from(bucket).list(prefix, { limit: 1000 }), `listing ${bucket}/${prefix}`);
    const out: string[] = [];
    for (const item of items) {
      if (item.id) out.push(`${prefix}/${item.name}`);
      else out.push(...(await inFolder(bucket, `${prefix}/${item.name}`))); // a folder
    }
    return out;
  };
  const remove = async (bucket: string, paths: string[]) => {
    for (let i = 0; i < paths.length; i += 100) must(await sb.storage.from(bucket).remove(paths.slice(i, i + 100)), `removing from ${bucket}`);
    return paths.length;
  };
  const tasks = must(await sb.from("tasks").select("id").in("created_by", ids), "listing test tasks");
  const theirs = must(await sb.from("attachments").select("file_path").in("uploaded_by", ids), "listing their files");
  const files = [...new Set([...(await Promise.all(tasks.map((t) => inFolder("attachments", t.id)))).flat(), ...theirs.map((f) => f.file_path)])];
  const photos = (await Promise.all(ids.map((id) => inFolder("avatars", id)))).flat();
  console.log(`removed ${await remove("attachments", files)} task files and ${await remove("avatars", photos)} photos of ${ids.length} test accounts`);
}

if (cmd === "down") {
  const users = await testUsers();
  if (!users.length) {
    console.log("no test accounts");
    process.exit(0);
  }
  const { count, error } = await sb.from("tasks").select("id", { count: "exact", head: true }).in("created_by", users.map((u) => u.id));
  if (error) throw new Error(`checking for test tasks: ${error.message}`);
  if (count) throw new Error(`refusing: ${count} test tasks are still there. Run accounts.ts files and cleanup.sql first.`);
  for (const u of users) {
    if (!ours(u.email)) continue;
    must(await admin.deleteUser(u.id), u.email!);
    console.log(`deleted ${u.email}`);
  }
  console.log(`${users.length} test accounts deleted`);
}
