"use client";

import Link from "next/link";
import { button, Logo } from "@/components/ui";

// A page that couldn't load (the database too slow, or something broken on the server): said in the
// app's look, with a way to try again, instead of the framework's bare error page. The server's log
// has the details.
export default function PageError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-[480px] flex-col items-center justify-center gap-6 px-4 py-10 text-center">
      <Logo className="h-[30px]" />
      <div className="flex w-full flex-col items-center gap-4 rounded-panel bg-white/90 p-8 shadow-solid">
        <h1 className="text-22 font-medium text-ink">This page didn’t load</h1>
        <p className="text-15 text-ink-2">The server was too slow or ran into a problem. Nothing you saved is lost.</p>
        <div className="flex flex-wrap justify-center gap-3">
          <button type="button" onClick={retry} className={button.primary}>
            Try again
          </button>
          <Link href="/" className={button.secondary}>
            Your tasks
          </Link>
        </div>
      </div>
    </main>
  );
}
