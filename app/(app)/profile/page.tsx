import type { Metadata } from "next";
import { cookies } from "next/headers";
import { ProfileScreen } from "@/components/ProfileScreen";
import { APPEARANCE_COOKIE, parseAppearance, parseTopBar, TOPBAR_COOKIE } from "@/lib/appearance";
import { listSignIns, requireMe } from "@/lib/data/auth";
import { listNotifications } from "@/lib/data/tasks";
import { getProfile } from "@/lib/data/people";

export const metadata: Metadata = { title: "Your profile" };
export const dynamic = "force-dynamic";

// ?s=devices and the like: the side menu's section to open (ProfileScreen checks it).
export default async function ProfilePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const me = await requireMe();
  const { s } = await searchParams;
  // At once, not one after another (H082).
  const [{ awayUntil, manager }, bell, c, signIns] = await Promise.all([
    getProfile(me.id),
    listNotifications().catch(() => null),
    cookies(),
    listSignIns().catch(() => null),
  ]);
  const appearance = parseAppearance(c.get(APPEARANCE_COOKIE)?.value);
  const topbar = parseTopBar(c.get(TOPBAR_COOKIE)?.value);
  return (
    <ProfileScreen me={me} bell={bell} awayUntil={awayUntil} manager={manager} appearance={appearance} topbar={topbar} signIns={signIns} section={typeof s === "string" ? s : undefined} />
  );
}
