import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { TeamScreen } from "@/components/TeamScreen";
import { requireMe } from "@/lib/data/auth";
import { listNotifications } from "@/lib/data/tasks";
import { getOrgChart, listPeople } from "@/lib/data/people";
import { ourMailServer } from "@/lib/mail";

export const metadata: Metadata = { title: "Team" };
export const dynamic = "force-dynamic";

// Top Management only.
export default async function TeamPage() {
  const me = await requireMe();
  if (me.role !== "top_management") redirect("/");
  const [bell, team, chart] = await Promise.all([listNotifications().catch(() => null), listPeople(), getOrgChart()]);
  return <TeamScreen me={me} bell={bell} team={team} chart={chart} byEmail={!!ourMailServer()} />;
}
