"use server";

import { redirect } from "next/navigation";
import { verifyEmailLink } from "@/lib/data/auth";

// Uses the one-time link only when the person taps Continue (a POST), never when a link
// preview or email scanner merely fetches the page.
export async function continueLink(form: FormData) {
  const type = form.get("type");
  const tokenHash = form.get("token_hash");
  if ((type !== "invite" && type !== "recovery") || typeof tokenHash !== "string" || !tokenHash) {
    redirect("/login?link=expired");
  }
  if (!(await verifyEmailLink(tokenHash, type))) redirect("/login?link=expired");
  redirect("/set-password");
}
