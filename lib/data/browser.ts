import { createBrowserClient } from "@supabase/ssr";
import type { AuthError } from "@supabase/supabase-js";

// Sign-in calls go from the person's own browser, so Supabase's per-address limits on
// attempts apply to each person (and each attacker), not to our server's address.
const supabase = () =>
  createBrowserClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!);

// Each returns an error to show, or null.
export async function signIn(email: string, password: string) {
  const { error } = await supabase().auth.signInWithPassword({ email, password });
  return error && message(error);
}

// Saving a password is what makes someone "joined" on the Team page.
export async function setPassword(password: string) {
  const { error } = await supabase().auth.updateUser({ password });
  if (error) return message(error);
  await supabase().rpc("mark_joined");
  return null;
}

// Which sign-in this browser is on (the session_id in its token), read here without asking the server,
// so lib/push.ts can save the device's pop-ups again under each new one. Null when signed out.
export async function signInId(): Promise<string | null> {
  const token = (await supabase().auth.getSession()).data.session?.access_token;
  try {
    return token ? JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).session_id ?? null : null;
  } catch {
    return null;
  }
}

// This device only; their other devices stay signed in.
export async function signOut() {
  await supabase().auth.signOut({ scope: "local" });
}

function message(error: AuthError) {
  switch (error.code) {
    case "invalid_credentials":
      return "That email and password don’t match. First time here? Use the link in your invite email, or tap Forgot password? for a new one.";
    case "user_banned":
      return "This account is deactivated. Ask Top Management if that’s a mistake.";
    case "email_not_confirmed":
      return "Open your invite email to set a password first.";
    case "same_password":
      return "That’s your current password. Choose a new one.";
    case "weak_password":
      return error.message;
    case "over_request_rate_limit":
    case "over_email_send_rate_limit":
      return "Too many tries. Wait a few minutes, then try again.";
    default:
      return "Something went wrong. Check your connection and try again.";
  }
}

// Your profile photo: a small square JPEG, made in the browser, uploaded into your own folder.
export async function changeAvatar(photo: Blob, oldUrl: string | null) {
  const sb = supabase();
  const { data } = await sb.auth.getSession(); // only names the folder; storage checks it against your sign-in
  const uid = data.session?.user.id;
  if (!uid) return "You’re signed out. Sign in again.";
  const path = `${uid}/${crypto.randomUUID()}.jpg`;
  const up = await sb.storage.from("avatars").upload(path, photo, { contentType: "image/jpeg" });
  if (up.error) return "Couldn’t upload the photo. Try again.";
  const { error } = await sb.rpc("set_my_avatar", { p_path: path });
  if (error) return "Couldn’t save the photo. Try again.";
  await removePhotoFile(oldUrl);
  return null;
}

export async function removeAvatar(oldUrl: string) {
  const { error } = await supabase().rpc("set_my_avatar", { p_path: null });
  if (error) return "Couldn’t remove the photo. Try again.";
  await removePhotoFile(oldUrl);
  return null;
}

const removePhotoFile = async (url: string | null) => {
  const path = url?.split("/avatars/")[1];
  if (path) await supabase().storage.from("avatars").remove([path]);
};

// On leave until a day (null: back). For yourself, your reports, or anyone if Top Management.
export async function setAway(personId: string, until: string | null) {
  const { error } = await supabase().rpc("set_away", { p_person: personId, p_until: until });
  return error && (error.code === "42501" ? error.message : "Couldn’t save. Try again.");
}

// Files stored for a chat message that never sent, when it's deleted. The storage rules let only
// their uploader remove them, and only while nothing lists them.
export async function removeUnsentFiles(paths: string[]) {
  if (paths.length) await supabase().storage.from("attachments").remove(paths);
}

// Sends one file to a signed upload URL (from signUploads), the way Supabase's own client
// does, but with XMLHttpRequest so the page can show progress (0 to 1). True when stored.
export function putFile(url: string, file: File, onProgress?: (done: number) => void): Promise<boolean> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("x-upsert", "false");
    xhr.timeout = 15 * 60_000; // a stalled upload gives up (25 MB takes about 7 minutes on a slow connection)
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    // loadend follows every ending: done, error, abort and timeout (a dropped network often ends in "timeout").
    xhr.onloadend = () => resolve(xhr.status >= 200 && xhr.status < 300);
    const body = new FormData();
    body.append("cacheControl", "3600");
    body.append("", file);
    xhr.send(body);
  });
}

// One stored file, from its signed link, for "Download all" and Export (whose Cancel aborts it).
// Throws when it can't be had.
export async function fetchFile(url: string, signal?: AbortSignal) {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`Couldn’t fetch the file (${res.status}).`);
  return res.blob();
}
