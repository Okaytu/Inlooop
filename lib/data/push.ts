import "server-only";
import { db, dbMessage } from "./supabase";

// Notifications on this device (lib/push.ts): its push address, saved for the signed-in person, or
// removed. The database checks it's a browser's own push service (save_push).
export async function savePushDevice(d: { endpoint: string; p256dh: string; auth: string }) {
  const { error } = await (await db()).rpc("save_push", { p_endpoint: d.endpoint, p_p256dh: d.p256dh, p_auth: d.auth });
  return error && dbMessage(error);
}

export async function removePushDevice(endpoint: string) {
  const { error } = await (await db()).rpc("remove_push", { p_endpoint: endpoint });
  return error && dbMessage(error);
}
