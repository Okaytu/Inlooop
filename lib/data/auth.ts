import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import type { Me, SignIn } from "@/lib/types";
import { avatarUrl } from "./people";
import { db, dbMessage } from "./supabase";

// The signed-in person, once per request. Deactivated people get null too: the database
// hides every row from them, their own profile included.
export const getMe = cache(async (): Promise<Me | null> => {
  const supabase = await db();
  const { data: session } = await supabase.auth.getClaims();
  if (!session) return null;
  const [{ data }, { data: owner }, { data: alive }, { data: features }] = await Promise.all([
    supabase.from("profiles").select("id, full_name, email, role, is_owner, avatar_path").eq("id", session.claims.sub).maybeSingle(),
    supabase.from("profiles").select("id, full_name, avatar_path, away_until").eq("is_owner", true).maybeSingle(),
    supabase.rpc("session_alive"),
    supabase.rpc("my_features"),
  ]);
  // Signed out from another device (Profile, Where you're signed in): the token checks out here until it
  // expires, but its sign-in is gone. Its cookies go where a response can still set them (actions and
  // route handlers; pages can't, so the proxy does it on /login). Only a clear "no" counts: an error
  // (a database without the function yet, say) lets them in as before.
  if (alive === false) {
    await supabase.auth.signOut({ scope: "local" });
    return null;
  }
  if (!data) return null;
  const { avatar_path, ...me } = data;
  return {
    ...me,
    avatar_url: avatarUrl(avatar_path),
    owner: owner && { id: owner.id, full_name: owner.full_name, avatar_url: avatarUrl(owner.avatar_path), away_until: owner.away_until },
    features: { home_deadlines: (features as Record<string, unknown> | null)?.home_deadlines === true },
  };
});

// Whether they've set a password before: the set-password page welcomes newcomers and says
// "set a new password" to everyone else.
export async function hasJoined() {
  const me = await getMe();
  if (!me) return false;
  const { data } = await (await db()).from("profiles").select("joined_at").eq("id", me.id).maybeSingle();
  return !!data?.joined_at;
}

// Who sent their invite, for the welcome line (display only; set by the inviter).
export async function invitedBy() {
  const { data } = await (await db()).auth.getClaims();
  const name = data?.claims.user_metadata?.invited_by;
  return typeof name === "string" ? name : undefined;
}

// Profile › Accessibility: one of your switches on or off.
export async function setFeature(key: string, on: boolean) {
  const { error } = await (await db()).rpc("set_feature", { p_key: key, p_on: on });
  return error && dbMessage(error);
}

// Where you're signed in: each device's sign-in, this one first, then the latest used.
export async function listSignIns(): Promise<SignIn[]> {
  const { data, error } = await (await db()).rpc("my_sessions");
  if (error) throw new Error(error.message);
  return data as SignIn[];
}

// Signs one of your other devices out, or all of them: Inlooop there asks for the password again.
export async function endSignIn(id: string) {
  const { error } = await (await db()).rpc("end_session", { p_id: id });
  return error && dbMessage(error);
}

// Your own name for one of your devices (this one too); an empty one puts back the browser's.
export async function nameSignIn(id: string, name: string) {
  const { error } = await (await db()).rpc("name_session", { p_id: id, p_name: name });
  return error && dbMessage(error);
}

// Your current password, checked by the database (20261029170000_password_codes.sql) without signing in
// anywhere: "ok", "wrong", or "locked" (5 wrong in 15 minutes).
export async function checkMyPassword(password: string) {
  const { data, error } = await (await db()).rpc("check_my_password", { p_password: password });
  if (error) throw new Error(error.message);
  return data as "ok" | "wrong" | "locked";
}

// Your new password, saved as you: the sign-in service keeps this device and signs out the others.
export async function setMyPassword(password: string) {
  const { error } = await (await db()).auth.updateUser({ password });
  return error && error.message;
}

export async function endOtherSignIns() {
  const { error } = await (await db()).rpc("end_other_sessions");
  return error && dbMessage(error);
}

// For pages: the signed-in person, or off to sign in.
export const requireMe = async () => (await getMe()) ?? redirect("/login");

// The link in an invite or password-reset email. Signs the person in on success.
export async function verifyEmailLink(tokenHash: string, type: "invite" | "recovery") {
  const supabase = await db();
  const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type });
  return !error;
}
