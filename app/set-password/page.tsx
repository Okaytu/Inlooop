import type { Metadata } from "next";
import { AuthShell, SetPasswordForm } from "@/components/AuthForms";
import { hasJoined, invitedBy, requireMe } from "@/lib/data/auth";
import { firstName } from "@/lib/utils";

export const metadata: Metadata = { title: "Set your password" };

// The invite or reset link (app/auth/confirm) has already signed them in.
export default async function SetPasswordPage() {
  const me = await requireMe();
  return (
    <AuthShell footnote={`Signing in as ${me.email}`}>
      <SetPasswordForm name={firstName(me.full_name)} inviter={await invitedBy()} reset={await hasJoined()} />
    </AuthShell>
  );
}
