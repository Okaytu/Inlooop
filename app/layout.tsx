import type { Metadata, Viewport } from "next";
import { Urbanist } from "next/font/google";
import { cookies } from "next/headers";
import { MotionProvider } from "@/components/Motion";
import { APPEARANCE_COOKIE, parseAppearance, parseTopBar, themeColors, TOPBAR_COOKIE } from "@/lib/appearance";
import { APP_NAME } from "@/lib/config";
import "./globals.css";

const urbanist = Urbanist({ subsets: ["latin"], variable: "--font-urbanist" });

export const metadata: Metadata = {
  title: { default: APP_NAME, template: `%s · ${APP_NAME}` },
  description: "Tasks, chat and files for your team.",
};

// Day, Night or Auto, from the cookie lib/appearance.ts writes, so the first HTML already has the
// right look (no flash). Auto leaves data-theme off and globals.css follows the phone.
const appearance = async () => parseAppearance((await cookies()).get(APPEARANCE_COOKIE)?.value);

export async function generateViewport(): Promise<Viewport> {
  const c = themeColors(await appearance());
  return {
    themeColor: [
      { media: "(prefers-color-scheme: light)", color: c.light },
      { media: "(prefers-color-scheme: dark)", color: c.dark },
    ],
    viewportFit: "cover",
  };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const c = await cookies();
  const a = parseAppearance(c.get(APPEARANCE_COOKIE)?.value);
  // Whether the top bar hides as you scroll, from its own cookie: here in the first HTML, so the bar
  // behaves right from the first frame (components/TopBar.tsx reads it).
  const topbar = parseTopBar(c.get(TOPBAR_COOKIE)?.value);
  return (
    <html lang="en" className={urbanist.variable} data-theme={a === "auto" ? undefined : a} data-topbar={topbar}>
      <body className="min-h-dvh font-sans text-15 text-ink antialiased">
        <MotionProvider>{children}</MotionProvider>
      </body>
    </html>
  );
}
