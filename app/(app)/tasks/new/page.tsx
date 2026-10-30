import type { Metadata } from "next";
import { NewTaskForm } from "@/components/NewTaskForm";
import { requireMe } from "@/lib/data/auth";
import { listNotifications } from "@/lib/data/tasks";
import { listAssignable } from "@/lib/data/people";
import { addDays, today } from "@/lib/utils";

export const metadata: Metadata = { title: "New task" };
export const dynamic = "force-dynamic";

// The calendar's "+" opens /tasks/new?due=YYYY-MM-DD. Only a real day from today on is kept.
// (addDays turns 30 Feb into 2 Mar, so a made-up day doesn't match itself.)
const dueFrom = (d: string | string[] | undefined) =>
  typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) && addDays(d, 0) === d && d >= today()
    ? d
    : "";

export default async function NewTaskPage({ searchParams }: { searchParams: Promise<{ due?: string | string[] }> }) {
  const me = await requireMe();
  // At once, not one after another: the form took 4–9 s to open (H023).
  const [bell, assignable, { due }] = await Promise.all([listNotifications().catch(() => null), listAssignable(), searchParams]);
  return <NewTaskForm me={me} bell={bell} assignable={assignable} initialDue={dueFrom(due)} />;
}
