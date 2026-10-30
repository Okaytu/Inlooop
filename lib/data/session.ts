import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

// /api/cron/ checks its own secret (CRON_SECRET), sent by Vercel Cron; /api/push/send its own
// (PUSH_SECRET), sent by the database.
const PUBLIC = ["/login", "/auth/", "/api/cron/", "/api/push/send"];

// Supabase keeps each sign-in's browser (Profile's Where you're signed in) from the request that last
// refreshed or made it: so the person's own browser, not our server's, when that request comes from here.
export const browserAgent = (headers: { get(name: string): string | null }): Record<string, string> => {
  const ua = headers.get("user-agent");
  return ua ? { "User-Agent": ua } : {};
};

// Runs before every page (proxy.ts): refreshes an expiring session cookie and sends people
// who aren't signed in to /login. Pages still check for themselves (requireMe).
export async function refreshSession(request: NextRequest) {
  let response = NextResponse.next({ request });
  const supabase = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
    global: { headers: browserAgent(request.headers) },
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(list, headers) {
        for (const { name, value } of list) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of list) response.cookies.set(name, value, options);
        for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
      },
    },
  });

  const { data } = await supabase.auth.getClaims();
  const path = request.nextUrl.pathname;
  // Sent here after being signed out from another device (getMe): its token still checks out until it
  // expires, so its cookies go now. Only here, so other pages don't wait on the database.
  if (data && path === "/login") {
    const { data: alive } = await supabase.rpc("session_alive");
    if (alive === false) await supabase.auth.signOut({ scope: "local" });
  }
  if (!data && !PUBLIC.some((p) => path.startsWith(p))) {
    // Signed out on /set-password: its link was used or never came, so say how to get a fresh one.
    if (path.startsWith("/set-password")) return NextResponse.redirect(new URL("/login?link=expired", request.url));
    // Anywhere else: back there after signing in (a shared task link, say).
    const want = path + request.nextUrl.search;
    return NextResponse.redirect(new URL(want === "/" ? "/login" : `/login?next=${encodeURIComponent(want)}`, request.url));
  }
  return response;
}
