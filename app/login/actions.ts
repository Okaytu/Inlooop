"use server";

import { after } from "next/server";
import { CODE_SAYS } from "@/lib/codeEmail";
import { activePersonByEmail, emailPasswordCode, resetPassword, savePasswordWithCode } from "@/lib/data/admin";

// Forgot password with a 6-digit code that Inlooop emails (the owner, 29 Oct 2026). Anyone can ask, so every
// email gets the same answer, as quickly, whether or not it has an account (a code that's "on its way" if
// it does): the code is made and sent after the answer, and a failed send is only logged. field: the box at fault.
export type CodeResult = { error?: string; field?: "code" | "password" };

const EMAIL = /^\S+@\S+\.\S+$/;
const CODE = /^\d{6}$/;
const goodPassword = (p: unknown): p is string => typeof p === "string" && p.length >= 8 && p.length <= 72;

export async function sendResetCode(email: string): Promise<CodeResult> {
  if (typeof email !== "string" || email.length > 254 || !EMAIL.test(email.trim())) return { error: "Enter the email your invite was sent to." };
  after(async () => {
    const person = await activePersonByEmail(email.trim());
    if (person) await emailPasswordCode("reset", person);
  });
  return {};
}

// The code and the new password; the browser then signs in with it (every other device is signed out).
export async function resetWithCode(email: string, code: string, password: string): Promise<CodeResult> {
  if (typeof code !== "string" || !CODE.test(code)) return { error: "Type the 6 digits from the email.", field: "code" };
  if (!goodPassword(password)) return { error: "Use 8 to 72 characters.", field: "password" };
  const person = typeof email === "string" && EMAIL.test(email.trim()) ? await activePersonByEmail(email.trim()) : null;
  if (!person) return { error: CODE_SAYS.none, field: "code" };
  const res = await savePasswordWithCode("reset", person.id, code, () => resetPassword(person.id, password));
  if (res === "ok") return {};
  return typeof res === "string" ? { error: CODE_SAYS[res], field: "code" } : { error: res.refused, field: "password" };
}
