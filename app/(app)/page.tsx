import { cookies } from "next/headers";
import { Suspense } from "react";
import { MainScreen } from "@/components/MainScreen";
import { requireMe } from "@/lib/data/auth";
import { listAssignable, listMyTeam } from "@/lib/data/people";
import { listNotifications, listTasks } from "@/lib/data/tasks";

// Every open task you can see, and the latest finished ones.
export const dynamic = "force-dynamic";

export default async function Home() {
  const me = await requireMe();
  const [{ tasks, more }, assignable, team, bell] = await Promise.all([listTasks(), listAssignable(), listMyTeam(), listNotifications().catch(() => null)]);
  const jar = await cookies();
  const saved = jar.get("inloop-view")?.value;
  const view = (["table", "board", "calendar"] as const).find((v) => v === saved) ?? "table";
  return (
    <Suspense>
      <MainScreen me={me} tasks={tasks} moreDone={more} bell={bell} assignable={assignable} team={team} initialView={view}
        deadlinesOpen={jar.get("inloop-deadlines")?.value !== "closed"}
      />
    </Suspense>
  );
}
