"use client";

import { useState } from "react";
import type { Bell, Dashboard, Me } from "@/lib/types";
import { deadlineMatches, TeamDashboard, useLive } from "./TeamDashboard";
import { TopBar } from "./TopBar";
import { BackCrumb, Narrowed } from "./ui";

// The team's deadlines (/deadlines), kept fresh: everyone's for Top Management, the people below them
// for a manager. Each person's own numbers are on the KPI page (/kpi).
export function DeadlinesScreen({ me, bell, dash, at }: { me: Me; bell: Bell | null; dash: Dashboard | null; at: string }) {
  const live = useLive(dash, at);
  const [q, setQ] = useState(""); // the top bar's search narrows the runway
  const found = live.dash?.runway.filter((t) => deadlineMatches(t, q)).length ?? 0;
  return (
    <>
      <TopBar me={me} bell={bell} onLive={live.onLive} narrow={{ noun: ["deadline", "deadlines"], value: q, onChange: setQ, found }} />
      <main className="mx-auto flex w-full max-w-[1440px] flex-col gap-6 px-3 pb-14 pt-6 sm:px-4 lg:px-6">
        <div className="flex items-start gap-5">
          <div className="min-w-0 flex-1">
            <h1 className="text-24 font-medium">Deadlines</h1>
            {/* Ink, not ink-2: this sits on the grey canvas, where ink-2 falls under 4.5:1. */}
            <p className="text-15 text-ink">
              {me.role === "top_management" ? "Everyone’s" : "Your team’s"} open work: what’s overdue, what’s due this week,
              and what’s waiting for review.
            </p>
          </div>
          <BackCrumb end href="/" label="Tasks" />
        </div>
        <Narrowed q={q} onClear={() => setQ("")} />
        <TeamDashboard me={me} live={live} q={q} />
      </main>
    </>
  );
}
