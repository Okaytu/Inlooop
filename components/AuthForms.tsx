"use client";

import { useRouter } from "next/navigation";
import { Check, Eye, EyeOff } from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { continueLink } from "@/app/auth/confirm/actions";
import { resetWithCode, sendResetCode } from "@/app/login/actions";
import { setPassword as savePassword, signIn } from "@/lib/data/browser";
import { cn } from "@/lib/utils";
import { button, ErrorText, field, IconButton, labelText, Logo, ProgressEdge, useEdge } from "./ui";

const EMAIL = /^\S+@\S+\.\S+$/;
const CODE = /^\d{6}$/;

// Sign in is the first page anyone meets, so an error has to reach a screen reader: every ErrorText
// here sits in a role="alert", the buttons stay focusable while busy (aria-busy, not disabled, which
// would drop the reading cursor onto the page), and a refused form sends focus to the box at fault.
const focus = (id: string) => document.getElementById(id)?.focus();

export function AuthShell({ footnote, children }: { footnote: ReactNode; children: ReactNode }) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-7 px-4 py-12">
      <Logo className="h-11" />
      <div className="w-full max-w-[420px]">{children}</div>
      <p className="text-center text-13 text-ink">{footnote}</p>
    </main>
  );
}

export function PasswordField({
  id,
  label,
  value,
  onChange,
  autoComplete,
  error,
  extra,
  children,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  autoComplete: string;
  error?: string;
  extra?: ReactNode;
  children?: ReactNode;
}) {
  const [show, setShow] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={id} className={labelText}>
          {label}
        </label>
        {extra}
      </div>
      <div className="relative">
        <input
          id={id}
          type={show ? "text" : "password"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete={autoComplete}
          aria-invalid={!!error}
          aria-describedby={error ? `${id}-error` : undefined}
          className={cn(field, "h-12 rounded-field pr-14")}
        />
        <IconButton
          ghost
          label={show ? "Hide password" : "Show password"}
          size={40}
          onClick={() => setShow((s) => !s)}
          className="absolute right-1 top-1 text-ink-2"
        >
          {show ? <EyeOff className="size-[18px]" strokeWidth={1.5} /> : <Eye className="size-[18px]" strokeWidth={1.5} />}
        </IconButton>
      </div>
      {error && (
        <div role="alert">
          <ErrorText id={`${id}-error`}>{error}</ErrorText>
        </div>
      )}
      {children}
    </div>
  );
}

// Where signing in goes: back to the page they were sent here from (next), only if it's on this site.
// Resolved and compared by origin, as browsers drop tabs and newlines ("/\t/evil.com" is "//evil.com").
function backTo(next?: string) {
  if (!next || /[\x00-\x1f\\]/.test(next)) return "/";
  try {
    const u = new URL(next, location.origin);
    const out = u.pathname + u.search + u.hash;
    // "/.//evil.com" resolves here, but its path comes out as "//evil.com": another site again.
    return u.origin === location.origin && !out.startsWith("//") ? out : "/";
  } catch {
    return "/";
  }
}

// expired: they arrived from an invite or reset link that no longer works. next: the page they wanted.
export function SignInForm({ expired = false, next }: { expired?: boolean; next?: string }) {
  const router = useRouter();
  const [mode, setMode] = useState<"signin" | "reset" | "code">(expired ? "reset" : "signin");
  const [linkExpired, setLinkExpired] = useState(expired);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<{ email?: string; password?: string }>({});
  const [busy, setBusy] = useState(false);
  const edge = useEdge();
  const reset = mode === "reset";

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    // Typed or filled in by the browser before the page woke up: the box has it, the state doesn't yet.
    const typed = (id: string, value: string) => value || ((document.getElementById(id) as HTMLInputElement | null)?.value ?? "");
    const mail = typed("email", email);
    const pass = reset ? password : typed("password", password);
    if (mail !== email) setEmail(mail);
    if (pass !== password) setPassword(pass);
    const problems = {
      email: EMAIL.test(mail.trim()) ? undefined : "Enter the email your invite was sent to.",
      password: !reset && !pass ? "Enter your password." : undefined,
    };
    setErrors(problems);
    if (problems.email || problems.password) return focus(problems.email ? "email" : "password");
    setBusy(true);
    edge.start();
    const error = reset ? (await sendResetCode(mail.trim()).catch(() => ({ error: OFFLINE }))).error : await signIn(mail.trim(), pass);
    if (error) {
      edge.stop();
      setBusy(false);
      setErrors(reset ? { email: error } : { password: error });
      focus(reset ? "email" : "password");
      return;
    }
    edge.finish();
    if (!reset) return router.replace(backTo(next));
    setBusy(false);
    setMode("code");
  }

  function goTo(next: "signin" | "reset") {
    setMode(next);
    setErrors({});
    setLinkExpired(false);
  }

  return (
    <div className="relative rounded-panel bg-white shadow-solid">
      {mode === "code" ? (
        <ResetCode email={email.trim()} onBack={() => goTo("reset")} />      ) : (
        <form onSubmit={submit} noValidate className="flex flex-col gap-[18px] px-6 pb-8 pt-8 sm:px-[34px]">
          <div className="flex flex-col gap-1">
            {/* An invited person who never had a password lands here too, so "reset" would be wrong. */}
            <h1 className="text-24 font-medium">{!reset ? "Sign in" : linkExpired ? "Get a new link" : "Reset your password"}</h1>
            <p className="text-15 text-ink-2">
              {!reset
                ? "Use the email your invite was sent to."
                : linkExpired
                  ? "That invite or reset link has expired or was already used. Enter your email and we’ll send a code to set your password."
                  : "We’ll email you a 6-digit code to set a new one."}
            </p>
          </div>

          <div className="flex flex-col gap-2">
            <label htmlFor="email" className={labelText}>
              Email
            </label>
            <input
              id="email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@yourcompany.com"
              aria-invalid={!!errors.email}
              aria-describedby={errors.email ? "email-error" : undefined}
              className={cn(field, "h-12 rounded-field")}
            />
            {errors.email && (
              <div role="alert">
                <ErrorText id="email-error">{errors.email}</ErrorText>
              </div>
            )}
          </div>

          {!reset && (
            <PasswordField
              id="password"
              label="Password"
              value={password}
              onChange={setPassword}
              autoComplete="current-password"
              error={errors.password}
              extra={
                <button type="button" onClick={() => goTo("reset")} className="text-13 underline underline-offset-[3px]">
                  Forgot password?
                </button>
              }
            />
          )}

          <button type="submit" aria-busy={busy} className={cn(button.primary, "mt-1 h-12 w-full")}>
            {busy ? (reset ? "Sending…" : "Signing in…") : reset ? "Email me a code" : "Sign in"}
          </button>
          {reset && (
            <button type="button" onClick={() => goTo("signin")} className="self-center text-13 underline underline-offset-[3px]">
              Back to sign in
            </button>
          )}
        </form>
      )}
      <ProgressEdge phase={edge.phase} radius={28} />
    </div>
  );
}

const OFFLINE = "Couldn’t reach Inlooop. Check your connection and try again.";

// A new code can be asked for a minute after the last one: the seconds still to wait, and the start.
export function useWait() {
  const [until, setUntil] = useState(0);
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (until <= now) return;
    const t = setTimeout(() => setNow(Date.now()), 1000);
    return () => clearTimeout(t);
  }, [until, now]);
  return {
    left: Math.max(0, Math.ceil((until - now) / 1000)),
    start: () => {
      const t = Date.now();
      setNow(t);
      setUntil(t + 60_000);
    },
  };
}
export const waitLabel = (left: number) => (left ? `Send a new code in 0:${String(left).padStart(2, "0")}` : "Send a new code");

// The 6 digits from the email, in one box: phones offer the code from the email or a text above the
// keyboard (one-time-code), and a pasted "482 913" keeps its digits.
export function CodeField({ value, onChange, error }: { value: string; onChange: (v: string) => void; error?: string }) {
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor="code" className={labelText}>
        Code from the email
      </label>
      <input
        id="code"
        inputMode="numeric"
        autoComplete="one-time-code"
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 6))}
        aria-invalid={!!error}
        aria-describedby={error ? "code-error" : undefined}
        className={cn(field, "h-14 rounded-field text-center text-24 tracking-[0.4em] tabular-nums")}
      />
      {error && (
        <div role="alert">
          <ErrorText id="code-error">{error}</ErrorText>
        </div>
      )}
    </div>
  );
}

// Forgot password, after the email: the code and the new password on one screen. Saving signs you in
// and signs out your other devices (the owner, 29 Oct 2026).
function ResetCode({ email, onBack }: { email: string; onBack: () => void }) {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<{ code?: string; save?: string }>({});
  const [resent, setResent] = useState(false);
  const wait = useWait();
  const edge = useEdge();
  const long = password.length >= 8;
  const match = !!password && password === again;
  useEffect(() => wait.start(), []); // eslint-disable-line react-hooks/exhaustive-deps -- once: a code was just sent

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setTried(true);
    setResent(false);
    const bad = CODE.test(code) ? undefined : "Type the 6 digits from the email.";
    setErrors({ code: bad });
    if (bad) return focus("code");
    if (!long || !match) return focus(long ? "again" : "new-password");
    setBusy(true);
    edge.start();
    const res = await resetWithCode(email, code, password).catch(() => ({ error: OFFLINE, field: undefined }));
    if (res.error) {
      edge.stop();
      setBusy(false);
      setErrors(res.field === "code" ? { code: res.error } : { save: res.error });
      return focus(res.field === "code" ? "code" : "new-password");
    }
    // Saved, and every device signed out: this one signs in with the new password.
    const failed = await signIn(email, password);
    if (failed) {
      edge.stop();
      setBusy(false);
      setErrors({ save: `Your new password is saved, but signing in failed: ${failed}` });
      return;
    }
    edge.finish();
    router.replace("/");
  }

  async function resend() {
    if (wait.left || busy) return;
    setErrors({});
    wait.start();
    const res = await sendResetCode(email).catch(() => ({ error: OFFLINE }));
    if (res.error) setErrors({ code: res.error });
    else setResent(true);
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-[18px] px-6 pb-8 pt-8 sm:px-[34px]">
      <div className="flex flex-col gap-1">
        <h1 className="text-24 font-medium">Check your email</h1>
        <p className="text-15 text-ink-2">
          If there’s an Inlooop account for {email}, a 6-digit code is on its way from Inlooop. It works for 10 minutes.
        </p>
      </div>
      <CodeField value={code} onChange={setCode} error={errors.code} />
      <PasswordField id="new-password" label="New password" value={password} onChange={setPassword} autoComplete="new-password">
        <Rule id="rule-long" ok={long} failed={tried && !long}>
          At least 8 characters
        </Rule>
      </PasswordField>
      <PasswordField id="again" label="Type it again" value={again} onChange={setAgain} autoComplete="new-password">
        <Rule id="rule-match" ok={match} failed={tried && !match}>
          Passwords match
        </Rule>
      </PasswordField>
      {errors.save && (
        <div role="alert">
          <ErrorText id="save-error">{errors.save}</ErrorText>
        </div>
      )}
      <button type="submit" aria-busy={busy} className={cn(button.primary, "mt-1 h-12 w-full")}>
        {busy ? "Saving…" : "Save and sign in"}
      </button>
      <p role="status" className="sr-only">
        {resent ? "A new code is on its way." : ""}
      </p>
      <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-13">
        <button type="button" onClick={resend} aria-disabled={!!wait.left} className={wait.left ? "text-ink-2" : "underline underline-offset-[3px]"}>
          {resent && !wait.left ? "Sent. Send another" : waitLabel(wait.left)}
        </button>
        <button type="button" onClick={onBack} className="underline underline-offset-[3px]">
          Use another email
        </button>
      </div>
      <ProgressEdge phase={edge.phase} radius={28} />
    </form>
  );
}

export function Rule({ id, ok, failed, children }: { id: string; ok: boolean; failed: boolean; children: ReactNode }) {
  return (
    <p id={id} className={cn("flex items-center gap-2 text-13", ok ? "text-green-label" : failed ? "text-pink-label" : "text-ink-2")}>
      <span
        aria-hidden
        className={cn(
          "grid size-[18px] place-items-center rounded-full",
          ok ? "bg-green-tint" : "ring-[1.5px] ring-inset ring-line-strong",
        )}
      >
        {ok && <Check className="size-3" strokeWidth={3} />}
      </span>
      {children}
    </p>
  );
}

// reset: they came from "Forgot password" rather than an invite.
export function SetPasswordForm({ name, inviter, reset = false }: { name: string; inviter?: string; reset?: boolean }) {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const edge = useEdge();
  const long = password.length >= 8;
  const match = !!password && password === again;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setTried(true);
    setError("");
    if (!long || !match) return focus(long ? "again" : "new-password");
    setBusy(true);
    edge.start();
    const failed = await savePassword(password);
    if (failed) {
      edge.stop();
      setBusy(false);
      setError(failed);
      return;
    }
    edge.finish();
    router.replace("/");
  }

  return (
    <div className="relative rounded-panel bg-white shadow-solid">
      <form onSubmit={submit} noValidate className="flex flex-col gap-[18px] px-6 pb-8 pt-8 sm:px-[34px]">
        <div className="flex flex-col gap-1">
          <h1 className="text-24 font-medium">{reset ? "Set a new password" : "Set your password"}</h1>
          <p className="text-15 text-ink-2">
            {reset
              ? `Welcome back, ${name}.`
              : inviter
                ? `Welcome, ${name}. ${inviter} invited you to Inlooop.`
                : `Welcome to Inlooop, ${name}.`}
          </p>
        </div>
        <PasswordField id="new-password" label="New password" value={password} onChange={setPassword} autoComplete="new-password">
          <Rule id="rule-long" ok={long} failed={tried && !long}>
            At least 8 characters
          </Rule>
        </PasswordField>
        <PasswordField id="again" label="Type it again" value={again} onChange={setAgain} autoComplete="new-password">
          <Rule id="rule-match" ok={match} failed={tried && !match}>
            Passwords match
          </Rule>
        </PasswordField>
        {error && (
          <div role="alert">
            <ErrorText id="save-error">{error}</ErrorText>
          </div>
        )}
        <button type="submit" aria-busy={busy} className={cn(button.primary, "mt-1 h-12 w-full")}>
          {busy ? "Saving…" : "Save password"}
        </button>
      </form>
      <ProgressEdge phase={edge.phase} radius={28} />
    </div>
  );
}

// The page an invite or reset link opens. The link is used only when they tap Continue,
// so link previews (WhatsApp, Slack, email scanners) can't use it up.
export function ContinueLinkForm({ tokenHash, type }: { tokenHash: string; type: "invite" | "recovery" }) {
  const invite = type === "invite";
  return (
    <form action={continueLink} className="flex flex-col gap-[18px] rounded-panel bg-white px-6 pb-8 pt-8 shadow-solid sm:px-[34px]">
      <input type="hidden" name="token_hash" value={tokenHash} />
      <input type="hidden" name="type" value={type} />
      <div className="flex flex-col gap-1">
        <h1 className="text-24 font-medium">{invite ? "You’re invited to Inlooop" : "Reset your password"}</h1>
        <p className="text-15 text-ink-2">{invite ? "Continue to choose your password." : "Continue to choose a new password."}</p>
      </div>
      <ContinueButton />
    </form>
  );
}

function ContinueButton() {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      aria-busy={pending}
      onClick={(e) => pending && e.preventDefault()}
      className={cn(button.primary, "mt-1 h-12 w-full")}
    >
      {pending ? "Opening…" : "Continue"}
    </button>
  );
}
