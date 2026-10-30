import { NextResponse, type NextRequest } from "next/server";
import { refreshSession } from "@/lib/data/session";

// Once the app has its own address (APP_ORIGIN on Vercel, e.g. https://app.inlooop.com), the old one sends
// every page there, path and all, so shared links and bookmarks keep working. Not /api/: the database's
// pop-ups, Vercel Cron and the pop-ups already on people's devices still call the old address.
const OLD_HOST = "inloop-beta.vercel.app";

export function proxy(request: NextRequest) {
  const to = process.env.APP_ORIGIN;
  if (to && request.headers.get("host") === OLD_HOST && !request.nextUrl.pathname.startsWith("/api/")) {
    // The path goes onto the new address, never in front of it ("//elsewhere.com" stays a path there).
    const url = new URL(to);
    url.pathname = request.nextUrl.pathname;
    url.search = request.nextUrl.search;
    return NextResponse.redirect(url, 308);
  }
  return refreshSession(request);
}

export const config = {
  // Everything except build files, images, fonts, the install manifest and the service worker.
  matcher: ["/((?!_next/static|_next/image|manifest.webmanifest|sw.js|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|ttf)$).*)"],
};
