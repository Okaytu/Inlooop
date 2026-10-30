import "server-only";
import { createHash, randomInt } from "node:crypto";
import { createClient, type AuthError } from "@supabase/supabase-js";
import type { Notification } from "@/lib/types";
import { CODE_MINUTES, codeEmail } from "@/lib/codeEmail";
import { INVITE_HOURS } from "@/lib/config";
import { inviteEmail, type InviteLetter } from "@/lib/inviteEmail";
import { ourMailServer, sendMail } from "@/lib/mail";
import { ourVapid, sendPush, type Device } from "@/lib/webpush";
import { db } from "./supabase";

// The secret key bypasses every rule: only server actions that have checked the caller, and
// the daily clean-up, use this.
const service = () =>
  createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
const admin = () => service().auth.admin;

// An invite: a one-time link that sets their password, made here (not by Supabase's own email). With
// a mail server set up (lib/mail.ts) it goes to them in the invite email (lib/inviteEmail.ts);
// without one, or when sending fails, Top Management gets the link to send themselves.
// notJoined: the caller has checked this person hasn't set a password yet. Someone who opened an
// invite link (confirming their email) can't get another invite, so they get a set-password link.
// Never pass it for someone who has joined: the link would sign the inviter into their account.
export async function invite(
  email: string,
  data: { full_name: string; invited_by: string },
  origin: string,
  notJoined = false,
  letter?: Omit<InviteLetter, "link" | "hours" | "email">,
) {
  let made = await admin().generateLink({ type: "invite", email, options: { data } });
  let type = "invite";
  if (made.error?.code === "email_exists" && notJoined) {
    made = await admin().generateLink({ type: "recovery", email });
    type = "recovery";
  }
  if (made.error) return { error: inviteError(made.error) };
  const link = `${origin}/auth/confirm?token_hash=${made.data.properties.hashed_token}&type=${type}`;
  const server = ourMailServer();
  if (!server || !letter) return { userId: made.data.user.id, link, warning: null };
  try {
    await sendMail({ to: email, ...inviteEmail({ ...letter, email, link, hours: INVITE_HOURS }) }, server);
    return { userId: made.data.user.id, link: null, warning: null };
  } catch (e) {
    console.error("invite email failed:", (e as Error).message);
    return { userId: made.data.user.id, link, warning: "Couldn’t email it, so send them this link yourself." };
  }
}

// Password codes (the owner, 29 Oct 2026; 20261029170000_password_codes.sql): 6 digits made here, kept only
// as a hash, emailed by Inlooop itself (lib/codeEmail.ts), never by Supabase. Not to a .test address: no
// mailbox can exist there (the test company), so it would only bounce back to Inlooop's own inbox.
const codeHash = (userId: string, code: string) => createHash("sha256").update(`${userId}:${code}`).digest("hex");
export type CodePerson = { id: string; full_name: string; email: string };

// The active person with this email (emails are kept in lower case), or null.
export async function activePersonByEmail(email: string): Promise<CodePerson | null> {
  const { data } = await service().from("profiles").select("id, full_name, email").eq("email", email.toLowerCase()).is("deactivated_at", null).maybeSingle();
  return data;
}

// "sent", or why not: "wait" (one went less than a minute ago), "limit" (5 this hour, or 10 wrong today), "none" (not active),
// "mail" (no mail server, or it refused; the code is kept, so the minute's wait still applies).
export async function emailPasswordCode(kind: "reset" | "change", p: CodePerson) {
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const { data, error } = await service().rpc("save_password_code", { p_user: p.id, p_kind: kind, p_hash: codeHash(p.id, code) });
  if (error) throw new Error(error.message);
  if (data !== "ok") return data as "wait" | "limit" | "none";
  if (p.email.endsWith(".test")) return "sent";
  const server = ourMailServer();
  try {
    if (!server) throw new Error("no mail server is set up");
    await sendMail({ to: p.email, ...codeEmail({ kind, name: p.full_name, code, minutes: CODE_MINUTES }) }, server);
    return "sent";
  } catch (e) {
    console.error("password code email failed:", (e as Error).message);
    // Nothing went, so nothing to wait for: the code is cancelled and asking again works straight away
    // (the owner, 30 Oct, was told one was on its way when Gmail had refused it). Its counts stay.
    await service().rpc("cancel_password_code", { p_user: p.id, p_kind: kind });
    return "mail";
  }
}

// The code checked, then the new password saved (save: its refusal, or null), then the code used up: a
// password the sign-in service refuses keeps the code for another go. The sign-in service signs devices
// out as it saves: every one when the server saves it (Forgot password; this one signs in next), every
// other one when the person does (Profile), so here their pop-ups go too. After Forgot password the email
// counts as confirmed (they typed what was sent there) and an invite never opened counts as joined.
// "ok", the code's trouble, or the refusal.
export async function savePasswordWithCode(kind: "reset" | "change", userId: string, code: string, save: () => Promise<string | null>) {
  const db = service();
  const { data, error } = await db.rpc("check_password_code", { p_user: userId, p_kind: kind, p_hash: codeHash(userId, code) });
  if (error) throw new Error(error.message);
  if (data !== "ok") return data as "wrong" | "tries" | "day" | "expired" | "none";
  const refused = await save();
  if (refused) return { refused };
  await db.rpc("end_password_code", { p_user: userId });
  if (kind === "change") {
    await db.rpc("forget_signed_out_devices", { p_user: userId });
    return "ok" as const;
  }
  await db.rpc("end_all_sessions", { p_user: userId });
  await db.from("profiles").update({ joined_at: new Date().toISOString() }).eq("id", userId).is("joined_at", null);
  return "ok" as const;
}

// Forgot password's save, by the server: signs out every device.
export async function resetPassword(userId: string, password: string) {
  const { error } = await admin().updateUserById(userId, { password, email_confirm: true });
  return error && error.message;
}

// Stops a deactivated person from signing in again (about 100 years).
export async function blockSignIn(userId: string) {
  const { error } = await admin().updateUserById(userId, { ban_duration: "876000h" });
  return error && "They are deactivated, but blocking their sign-in failed. Try again.";
}

// Lets someone brought back sign in again, with the password they had.
export async function unblockSignIn(userId: string) {
  const { error } = await admin().updateUserById(userId, { ban_duration: "none" });
  return error && "They’re back on the team, but opening their sign-in failed. Try again.";
}

// Removes a deactivated person for good: their sign-in, profile, devices and bell. Not someone with
// history in Inlooop (tasks given or received, chat, files, logged time, checklist items): their name
// stays on that history, so they stay deactivated. The error to show, or null.
export async function removePerson(id: string) {
  const db = service();
  const uses = (table: string, column: string) => db.from(table).select("*", { count: "exact", head: true }).eq(column, id);
  const found = await Promise.all([
    uses("tasks", "created_by"),
    uses("tasks", "made_by"), // tasks they made that moved on when they left
    uses("task_assignees", "user_id"),
    uses("messages", "sender_id"),
    uses("attachments", "uploaded_by"),
    uses("time_entries", "user_id"),
    uses("checklist_items", "assignee_id"),
  ]);
  if (found.some((r) => r.error)) return "Couldn’t check their history. Try again.";
  if (found.some((r) => (r.count ?? 0) > 0)) {
    return "They have tasks, chat, files or time in Inlooop, so their name stays on that history. They stay deactivated and can’t sign in.";
  }
  const reads = await db.from("task_reads").delete().eq("user_id", id); // "Seen" markers aren't history
  if (reads.error) return "Couldn’t remove them. Try again.";
  const { error } = await admin().deleteUser(id);
  return error && "Couldn’t remove them. Try again.";
}

function inviteError(e: AuthError) {
  if (e.code === "email_exists" || e.code === "user_already_exists") return "That email already has an account.";
  if (e.code === "email_address_invalid") return "That email address can’t receive mail. Check it.";
  return "Couldn’t create the invite. Try again.";
}

// A task's whole folder of files. The whole folder goes, so files that were uploaded but never listed go too.
async function removeFolder(id: string) {
  const files = service().storage.from("attachments");
  const inFolder = async (prefix: string): Promise<string[]> => {
    const { data, error } = await files.list(prefix, { limit: 1000 });
    if (error) throw new Error(error.message);
    const found: string[] = [];
    for (const item of data) {
      if (item.id) found.push(`${prefix}/${item.name}`);
      else found.push(...(await inFolder(`${prefix}/${item.name}`))); // a folder
    }
    return found;
  };
  const paths = await inFolder(id);
  if (paths.length) {
    const { error } = await files.remove(paths);
    if (error) throw new Error(error.message);
  }
  return paths.length;
}

// Tasks for good, their files first. Only for ids already checked: the daily clean-up's, or eraseBinned's.
async function erase(ids: string[]) {
  let removed = 0;
  for (const id of ids) {
    removed += await removeFolder(id);
    const { error: e } = await service().from("tasks").delete().eq("id", id);
    if (e) throw new Error(e.message);
  }
  return { tasks: ids.length, files: removed };
}

// Binned tasks with real work on them (finished, handed in, or with time logged by someone it was given
// to): they never go for good, as that work counts in people's numbers (the owner, 27 Oct 2026). Only
// for ids the caller may already see.
export async function keptForRecord(ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const { data, error } = await service().rpc("tasks_kept", { p_ids: ids });
  if (error) throw new Error(error.message);
  return new Set(data as string[]);
}

// The bin's daily clean-up, for tasks deleted more than 30 days ago: they go for good, their files first.
// A task kept for the record stays, with its chat, but its files still go, as the bin promised.
export async function purgeBin() {
  const sb = service();
  const cutoff = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const { data: tasks, error } = await sb.from("tasks").select("id").lt("deleted_at", cutoff).is("purged_at", null);
  if (error) throw new Error(error.message);
  const ids = tasks.map((t) => t.id as string);
  const kept = await keptForRecord(ids);
  const gone = await erase(ids.filter((id) => !kept.has(id)));
  let files = 0;
  for (const id of kept) {
    files += await removeFolder(id);
    const { error: a } = await sb.from("attachments").delete().eq("task_id", id);
    if (a) throw new Error(a.message);
    const { error: t } = await sb.from("tasks").update({ purged_at: new Date().toISOString() }).eq("id", id);
    if (t) throw new Error(t.message);
  }
  return { tasks: gone.tasks, files: gone.files + files, kept: kept.size };
}

// Delete from the bin now, for the person who asked (the Bin's Delete and Delete all). Only tasks that are
// in the bin and that this person can see there, which is who can restore them: their creator and Top
// Management. Their own session does the looking, so the database's rules decide; the secret key only
// does the erasing. Tasks kept for the record are left. Returns how many went, or an error to show.
export async function eraseBinned(ids: string[]) {
  const { data, error } = await (await db()).from("tasks").select("id").in("id", ids).not("deleted_at", "is", null);
  if (error) return { error: "Couldn’t check the bin. Try again." };
  const mine = (data ?? []).map((t) => t.id as string);
  if (!mine.length) return { error: "That task isn’t in your bin any more." };
  try {
    const kept = await keptForRecord(mine);
    const go = mine.filter((id) => !kept.has(id));
    if (!go.length) return { error: "Work was done on it, and that counts in people’s numbers, so it stays for the record." };
    return { deleted: (await erase(go)).tasks };
  } catch {
    return { error: "Couldn’t delete it. Try again." };
  }
}

// A deleted chat message's files. delete_message, run as its sender, returned exactly these paths;
// the storage rules let only a task's creator delete files, hence the secret key. Only paths of the
// shape signUploads makes ({task}/{random}/{name}) are touched.
export async function removeTaskFiles(paths: string[]) {
  const ours = paths.filter((p) => /^[0-9a-f-]{36}\/[0-9a-f-]{36}\/[^/]+$/.test(p));
  if (!ours.length) return;
  const { error } = await service().storage.from("attachments").remove(ours);
  // ponytail: a failed removal leaves files nothing lists; the bin's clean-up takes the folder with its task
  if (error) console.error("removeTaskFiles", error.message);
}

// One bell row as a pop-up, and the devices to send it to (push_target); null: nothing to send.
// For /api/push/send only, which the database calls with its secret.
export type PushTarget = {
  id: string;
  kind: Notification["kind"];
  count: number;
  created_at: string;
  task: { id: string; title: string };
  actor: string | null; // full name
  actor_photo: string | null; // avatar_path
  text: string | null;
  said: boolean; // text is their words ("Ravi: …"), not what they did ("Ravi sent a file")
  back?: boolean; // reopened: sent back from review, not reopened after approval
  devices: Device[] | null;
  // Only for a new task whose giver asked for email, or who was added through the chat (push_target).
  email: { to: string; name: string; priority: "low" | "medium" | "high" | "critical"; due_date: string | null; description: string; with: string[] } | null;
};
export async function pushTarget(id: string) {
  const { data, error } = await service().rpc("push_target", { p_id: id });
  if (error) throw new Error(error.message);
  return data as PushTarget | null;
}

// Devices their push service says are gone (uninstalled, cleared, or turned off in the browser).
export async function forgetDevices(endpoints: string[]) {
  const { error } = await service().from("push_subscriptions").delete().in("endpoint", endpoints);
  if (error) console.error("forgetting devices failed:", error.message);
}

// A pop-up to one of this person's devices (Profile's "Send a test", and right after turning them
// on); the error to show, or null.
export async function sendTestPush(userId: string, endpoint: string) {
  const vapid = ourVapid();
  if (!vapid) return "Notifications aren’t set up on the server yet.";
  const { data } = await service().from("push_subscriptions").select("endpoint, p256dh, auth").eq("user_id", userId).eq("endpoint", endpoint).maybeSingle();
  if (!data) return "Notifications are off on this device.";
  const popup = { title: "Inlooop", body: "Notifications are on. New messages and everything in your bell will pop up like this.", tag: "inloop-test", at: Date.now() };
  const res = await sendPush(data, JSON.stringify(popup), vapid).catch(() => null);
  if (res?.status === 404 || res?.status === 410) {
    await forgetDevices([endpoint]);
    return "This device stopped taking notifications. Turn them on again.";
  }
  return res?.ok ? null : "Couldn’t send it. Try again.";
}
