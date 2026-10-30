import type { Metadata } from "next";
import { BinScreen } from "@/components/BinScreen";
import { keptForRecord } from "@/lib/data/admin";
import { requireMe } from "@/lib/data/auth";
import { listNotifications, listTasks } from "@/lib/data/tasks";

export const metadata: Metadata = { title: "Bin" };
export const dynamic = "force-dynamic";

// Your deleted tasks (everyone's, for Top Management).
export default async function BinPage() {
  const me = await requireMe();
  const [bell, { tasks }] = await Promise.all([listNotifications().catch(() => null), listTasks(true)]);
  // Can't tell: every task shows Delete, and the server still refuses the kept ones.
  const kept = await keptForRecord(tasks.map((t) => t.id)).catch(() => new Set<string>());
  return <BinScreen me={me} bell={bell} tasks={tasks} kept={[...kept]} />;
}
