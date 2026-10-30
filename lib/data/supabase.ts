import "server-only";
import { createServerClient } from "@supabase/ssr";
import type { PostgrestError } from "@supabase/supabase-js";
import { cookies, headers } from "next/headers";
import { browserAgent } from "./session";

// A Supabase client acting as the person whose session cookies came with this request.
// Every query through it runs under the database's row level security.
export async function db() {
  const [store, sent] = await Promise.all([cookies(), headers()]);
  return createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
    global: { headers: browserAgent(sent) },
    cookies: {
      getAll: () => store.getAll(),
      setAll(list) {
        try {
          for (const { name, value, options } of list) store.set(name, value, options);
        } catch {
          // Pages can't set cookies; proxy.ts has already refreshed the session for this request.
        }
      },
    },
  });
}

// Our own database errors are written for people; anything else gets a plain fallback.
export function dbMessage(error: PostgrestError) {
  // The dates' range check (tasks_dates_sane and the like, 20261024082022_qa_fixes_1.sql).
  if (error.code === "23514" && error.message.includes('_sane"')) return "Check the year: dates go from 1900 to 9999.";
  return ["P0001", "23514", "22023", "42501"].includes(error.code) ? error.message : "Something went wrong. Try again.";
}
