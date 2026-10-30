"use server";

import { revalidatePath } from "next/cache";
import { CODE_SAYS } from "@/lib/codeEmail";
import { emailPasswordCode, savePasswordWithCode } from "@/lib/data/admin";
import { checkMyPassword, endOtherSignIns, endSignIn, nameSignIn, requireMe, setFeature, setMyPassword } from "@/lib/data/auth";
import type { Result } from "@/lib/types";

// Where you're signed in: one of your other devices signed out, or all of them; the list then reloads.
// Which device is the browser's word, so it's checked here; the database ends only your own, never this one.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function signOutDevice(id: string): Promise<Result> {
  await requireMe();
  if (typeof id !== "string" || !UUID.test(id)) return { ok: false, error: "That device isn’t in your list." };
  return ended(await endSignIn(id));
}

// Profile › Accessibility: one of your switches, on your account. Every page reads it (getMe).
export async function saveFeature(key: string, on: boolean): Promise<Result> {
  await requireMe();
  if (key !== "home_deadlines" || typeof on !== "boolean") return { ok: false, error: "That setting isn’t one Inlooop has." };
  const error = await setFeature(key, on);
  if (error) return { ok: false, error };
  revalidatePath("/", "layout");
  return { ok: true };
}

// Names one of your devices ("Office laptop"), or puts back the browser's name when it's empty.
export async function renameDevice(id: string, name: string): Promise<Result> {
  await requireMe();
  if (typeof id !== "string" || !UUID.test(id) || typeof name !== "string") return { ok: false, error: "That device isn’t in your list." };
  return ended(await nameSignIn(id, name.slice(0, 100)));
}

export async function signOutOtherDevices(): Promise<Result> {
  await requireMe();
  return ended(await endOtherSignIns());
}

function ended(error: string | null): Result {
  if (error) return { ok: false, error };
  revalidatePath("/profile");
  return { ok: true };
}

// Profile › Password (the owner, 29 Oct 2026): your current password, then a 6-digit code Inlooop emails
// you, then the new password is saved and your other devices are signed out. field: the box at fault.
export type PasswordResult = { error?: string; field?: "current" | "code" | "password" };

const SENDING = "Inlooop couldn’t send the email just now. Try again in a minute.";

export async function sendChangeCode(current: string): Promise<PasswordResult> {
  const me = await requireMe();
  if (typeof current !== "string" || !current) return { error: "Type your current password.", field: "current" };
  const checked = await checkMyPassword(current);
  if (checked === "wrong") return { error: "That isn’t your current password.", field: "current" };
  if (checked === "locked") return { error: "That’s 5 wrong tries. Wait 15 minutes, or sign out and use Forgot password.", field: "current" };
  const sent = await emailPasswordCode("change", { id: me.id, full_name: me.full_name, email: me.email });
  if (sent === "wait") return { error: "A code went less than a minute ago. Check your email, or wait a moment." };
  if (sent === "limit") return { error: "That’s 5 codes this hour, or too many wrong ones today. Try again later." };
  return sent === "sent" ? {} : { error: SENDING };
}

export async function changeWithCode(code: string, password: string): Promise<PasswordResult> {
  const me = await requireMe();
  if (typeof code !== "string" || !/^\d{6}$/.test(code)) return { error: "Type the 6 digits from the email.", field: "code" };
  if (typeof password !== "string" || password.length < 8 || password.length > 72) return { error: "Use 8 to 72 characters.", field: "password" };
  const res = await savePasswordWithCode("change", me.id, code, () => setMyPassword(password));
  if (typeof res === "string" && res !== "ok") return { error: CODE_SAYS[res], field: "code" };
  if (typeof res !== "string") return { error: res.refused, field: "password" };
  await endOtherSignIns(); // in case the sign-in service left any
  revalidatePath("/profile");
  return {};
}
