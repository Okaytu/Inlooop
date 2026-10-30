import type { Metadata } from "next";
import { AuthShell, SignInForm } from "@/components/AuthForms";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ link?: string; next?: string }> }) {
  const { link, next } = await searchParams;
  return (
    <AuthShell footnote="No account yet? Ask your manager for an invite.">
      <SignInForm expired={link === "expired"} next={next} />
    </AuthShell>
  );
}
