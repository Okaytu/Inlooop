import type { Metadata } from "next";
import { DeadlinesScreen } from "@/components/DeadlinesScreen";
import { TopBar } from "@/components/TopBar";
import { BackCrumb } from "@/components/ui";
import { requireMe } from "@/lib/data/auth";
import { listNotifications } from "@/lib/data/tasks";
import { getTeamDashboard } from "@/lib/data/people";

export const metadata: Metadata = { title: "Deadlines" };
export const dynamic = "force-dynamic";

// Top Management (everyone) and managers (everyone below them). Employees have no team to look over,
// and are told so, with the way back to their tasks.
// The page refreshes itself every minute: when it can't load the dashboard, it keeps the last one it
// showed (null), and at says when this one was read.
export default async function DeadlinesPage() {
  const me = await requireMe();
  if (me.role === "employee")
    return (
      <>
        <TopBar me={me} bell={await listNotifications().catch(() => null)} />
        <main className="mx-auto flex w-full max-w-[1440px] flex-col gap-6 px-3 pb-14 pt-6 sm:px-4 lg:px-6">
          <BackCrumb end href="/" label="Tasks" className="self-end" />
          <div className="rounded-card bg-white/90 p-8 text-center shadow-solid">
            <p className="text-15 text-ink">The Deadlines page is for managers and Top Management.</p>
          </div>
        </main>
      </>
    );
  const [dash, bell] = await Promise.all([getTeamDashboard().catch(() => null), listNotifications().catch(() => null)]);
  return <DeadlinesScreen me={me} bell={bell} dash={dash} at={new Date().toISOString()} />;
}
