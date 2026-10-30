import { readNotifications } from "@/app/(app)/actions";
import { readChatOfNotification } from "@/lib/data/tasks";

// A clicked pop-up's bell row turns read, as tapping it in the bell does (public/sw.js calls this,
// with this browser's session). JSON only, so another site can't send it without asking first.
export async function POST(request: Request) {
  if (request.headers.get("content-type") !== "application/json") return new Response(null, { status: 415 });
  const { id } = await request.json().catch(() => ({}));
  const res = await readNotifications({ id });
  // A message's or a mention's pop-up: its chat is read too, so the sender's ticks turn blue.
  if (res.ok) await readChatOfNotification(id);
  return new Response(null, { status: res.ok ? 204 : 400 });
}
