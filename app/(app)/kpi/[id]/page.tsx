import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { NotOnTeam, PersonKpi } from "@/components/PersonKpi";
import { TopBar } from "@/components/TopBar";
import { BackCrumb } from "@/components/ui";
import { requireMe } from "@/lib/data/auth";
import { getPersonKpis } from "@/lib/data/people";
import { listNotifications } from "@/lib/data/tasks";
import { periodOf } from "@/lib/kpi";
import { today } from "@/lib/utils";

export const metadata: Metadata = { title: "KPI" };
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

// One person's KPI (appraisal) page: Top Management opens anyone's, a manager the people below
// them; employees are told it isn't theirs, with the way back to their tasks. The period is
// ?p=30|90|365 (the last 30 days, 90 days or 12 months) or ?from&to; the last 90 days by default.
export default async function PersonKpiPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const me = await requireMe();
  if (me.role === "employee")
    return (
      <>
        <TopBar me={me} bell={await listNotifications().catch(() => null)} />
        <main className="mx-auto flex w-full max-w-[1440px] flex-col gap-6 px-3 pb-14 pt-6 sm:px-4 lg:px-6">
          <BackCrumb end href="/" label="Tasks" className="self-end" />
          <div className="rounded-card bg-white/90 p-8 text-center shadow-solid">
            <p className="text-15 text-ink">KPI pages are for managers and Top Management.</p>
          </div>
        </main>
      </>
    );
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const q = await searchParams;
  const period = periodOf({ p: one(q.p), from: one(q.from), to: one(q.to) }, today());
  const [data, bell] = await Promise.all([getPersonKpis(id, period.from, period.to), listNotifications().catch(() => null)]);
  return data ? <PersonKpi me={me} bell={bell} data={data} period={period} /> : <NotOnTeam me={me} bell={bell} />;
}
