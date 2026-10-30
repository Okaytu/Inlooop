import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthShell, ContinueLinkForm } from "@/components/AuthForms";

export const metadata: Metadata = { title: "Continue" };

// Invite and password-reset links land here (templates: supabase/templates).
export default async function ConfirmPage({ searchParams }: { searchParams: Promise<{ token_hash?: string; type?: string }> }) {
  const { token_hash, type } = await searchParams;
  if (!token_hash || (type !== "invite" && type !== "recovery")) redirect("/login?link=expired");
  return (
    <AuthShell footnote="This link works once.">
      <ContinueLinkForm tokenHash={token_hash} type={type} />
    </AuthShell>
  );
}
