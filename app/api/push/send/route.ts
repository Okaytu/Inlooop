import { timingSafeEqual } from "node:crypto";
import { forgetDevices, pushTarget, type PushTarget } from "@/lib/data/admin";
import { ourMailServer, sendMail } from "@/lib/mail";
import { plainOf } from "@/lib/richtext";
import { taskEmail } from "@/lib/taskEmail";
import { avatarUrl } from "@/lib/data/people";
import { IN_CHAT } from "@/lib/tasks";
import { firstName, longDay } from "@/lib/utils";
import { ourVapid, sendPush } from "@/lib/webpush";

// The database calls this for each new bell row, and each time a chat row counts up (pg_net,
// supabase/migrations/*_push.sql), with PUSH_SECRET. It sends the row to the person's devices as a
// pop-up; public/sw.js shows it and opens the task when it's clicked.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: Request) {
  const secret = process.env.PUSH_SECRET;
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const wanted = Buffer.from(`Bearer ${secret}`);
  if (!secret || given.length !== wanted.length || !timingSafeEqual(given, wanted)) {
    return new Response("Not allowed", { status: 401 });
  }
  const { id } = await request.json().catch(() => ({}));
  if (typeof id !== "string" || !UUID.test(id)) return new Response("No bell row", { status: 400 });

  const target = await pushTarget(id);
  if (!target) return new Response(null, { status: 204 });
  await emailIt(target, new URL(request.url).origin);
  const devices = target.devices ?? [];
  if (!devices.length) return new Response(null, { status: 204 }); // email only: no pop-up to send
  const vapid = ourVapid();
  if (!vapid) return new Response("Push isn't set up", { status: 503 });
  const chat = IN_CHAT.includes(target.kind);
  // A handover goes out with no task: the task has left this person's side, so there is nothing to
  // open, and the bell opens nothing for it either (components/TopBar.tsx). Without a task the
  // pop-up carries no "Open task" and a click only marks it read (public/sw.js).
  const task = target.kind === "handed_over" ? undefined : target.task.id;
  // mention: opening it goes to the message that names them, not the chat's end (H090).
  const popup = JSON.stringify({ ...words(target), id: target.id, task, chat, mention: target.kind === "mention", at: Date.parse(target.created_at) });
  // A newer pop-up from the same chat replaces one still waiting for an offline device.
  const topic = chat ? target.task.id.replaceAll("-", "") : undefined;
  const gone: string[] = [];
  await Promise.all(
    devices.map(async (d) => {
      const res = await sendPush(d, popup, vapid, topic).catch((e: Error) => {
        console.error("push failed:", new URL(d.endpoint).host, e.message);
        return null;
      });
      if (res?.status === 404 || res?.status === 410) gone.push(d.endpoint);
      else if (res && !res.ok) console.error("push refused:", new URL(d.endpoint).host, res.status, await res.text().catch(() => ""));
    }),
  );
  if (gone.length) await forgetDevices(gone);
  return new Response(null, { status: 204 });
}

// The email for a new task, when whoever gave it ticked "send by email" or added this person through the
// chat (push_target hands over what it needs only then). Best effort: a mail that can't go never stops the pop-up. Never to the test
// company's made-up addresses (.test), which only bounce and would spoil the sender's name with Gmail.
async function emailIt(t: PushTarget, origin: string) {
  const e = t.email;
  const server = ourMailServer();
  if (!e || !server || /\.(test|example|invalid)$/i.test(e.to)) return;
  try {
    await sendMail(
      {
        to: e.to,
        ...taskEmail({
          kind: "assigned",
          to: { name: e.name },
          actor: { name: t.actor ?? "Someone" },
          task: { title: t.task.title, link: `${origin}/?task=${t.task.id}` },
          priority: e.priority,
          due: e.due_date ? longDay(e.due_date) : null,
          withWhom: e.with,
          note: e.description ? plainOf(e.description) : null,
          company: process.env.COMPANY_NAME || null,
        }),
      },
      server,
    );
  } catch (err) {
    console.error("email failed:", err instanceof Error ? err.message : err);
  }
}

// The pop-up, task first (the owner's pick): the task's title on top, then who did what, in the
// bell's words (components/TopBar.tsx). The sender's photo as its picture, else Inlooop's mark.
// tag: one pop-up per chat (a new message replaces the last), one per task for everything else.
// stay: these wait on screen until closed; the rest fade into the notification centre. An ask for an
// update is someone asking them directly, so it waits too (the owner, 27 Oct).
// activity (push_target): the chat's newest line is a change someone made, so its count is of updates.
const STAY: PushTarget["kind"][] = ["mention", "assigned", "reopened", "update_asked"];
function words(t: PushTarget & { activity?: boolean }) {
  const who = t.actor ? firstName(t.actor) : "Someone";
  const what = t.text && (t.said ? `: ${t.text}` : ` ${t.text}`);
  const body = {
    message: what ? `${who}${what}` : `${who} sent a message`,
    mention: t.text ? `${who} mentioned you: ${t.text}` : `${who} mentioned you`,
    assigned: `${who} assigned you this task`,
    due_soon: "Due tomorrow",
    update_asked: `${who} asked for an update`,
    reopened: `${who} ${t.back ? "sent it back" : "reopened it"}${t.text ? `: ${t.text}` : ""}`,
    review: `${who} sent it for review`,
    approved: `${who} approved it`,
    finished: `${who} finished it`,
    team_task: `${who} assigned it to ${t.text ? firstName(t.text) : "someone on your team"}`,
    over_time: t.text ? `${who} went over the planned time: ${t.text}` : `${who} went over the planned time`,
    due_in_2_days: "Due in 2 days",
    overdue: t.text ? `Overdue: ${t.text}` : "Overdue",
    extended: t.text ? `${who} extended it: ${t.text}` : `${who} extended it`,
    handed_over: `${who} moved it to someone else`,
    timer_capped: "Your timer stopped at the 24-hour limit. Check your time.",
    binned: `${who} moved it to the bin`,
  }[t.kind];
  return {
    title: t.task.title,
    body: t.kind === "message" && t.count > 1 ? `${body}\n${t.count} new ${t.activity ? "updates" : "messages"}` : body,
    icon: avatarUrl(t.actor_photo) ?? "/brand/icon-192.png",
    tag: `${IN_CHAT.includes(t.kind) ? "chat" : t.kind}-${t.task.id}`,
    stay: STAY.includes(t.kind),
  };
}
