"use client";

import { Bell as BellIcon, Check, KeyRound, MonitorSmartphone, SunMoon, UserRound } from "lucide-react";
import { motion } from "motion/react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useSyncExternalStore, type ChangeEvent, type FormEvent, type SVGProps } from "react";
import { changeWithCode, renameDevice, saveFeature, sendChangeCode, signOutDevice, signOutOtherDevices, type PasswordResult } from "@/app/(app)/profile/actions";
import { readAppearance, readTopBar, setAppearance, setTopBar, type Appearance, type TopBarMode } from "@/lib/appearance";
import { changeAvatar, removeAvatar, setAway } from "@/lib/data/browser";
import { deviceName } from "@/lib/device";
import { installState, installSubscribe, runInstall, type InstallState } from "@/lib/install";
import { pushState, sendTestPush, turnOffPush, turnOnPush, type PushState } from "@/lib/push";
import type { Bell, Me, SignIn } from "@/lib/types";
import { addDays, clock, cn, formatDay, shortDate, today } from "@/lib/utils";
import { TopBar } from "./TopBar";
import { CodeField, PasswordField, Rule, useWait, waitLabel } from "./AuthForms";
import { Avatar, BackCrumb, Badge, button, DateField, ErrorText, field, labelText, ROLE, Segmented, Steady } from "./ui";

// A 256px square from the middle of the photo, as a JPEG: small enough for slow mobile data.
async function squarePhoto(file: File, size = 256) {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff"; // JPEG has no transparency; without this, see-through areas turn black
  ctx.fillRect(0, 0, size, size);
  ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size);
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn’t read the photo."))), "image/jpeg", 0.85),
  );
}

// The side menu's sections (the owner, 29 Oct 2026): on a computer screen one at a time beside the menu,
// kept in the address (?s=devices); phones and tablets show them all, one under the other.
// The accessibility figure in a circle, as phones show it, drawn as lucide draws: lucide's wheelchair
// blurred into a squiggle at menu size (the owner, 29 Oct).
function AccessibilityIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <circle cx="12" cy="12" r="10" />
      <circle cx="12" cy="7" r="1" />
      <path d="m9.5 17.5 2.5-4.5 2.5 4.5M7.5 9.5l4.5 1.5 4.5-1.5M12 11v2" />
    </svg>
  );
}

const SECTIONS = [
  { key: "you", label: "You", icon: UserRound },
  { key: "appearance", label: "Appearance", icon: SunMoon },
  { key: "notifications", label: "Notifications", icon: BellIcon },
  { key: "password", label: "Password", icon: KeyRound },
  { key: "devices", label: "Devices", icon: MonitorSmartphone },
  { key: "accessibility", label: "Accessibility", icon: AccessibilityIcon },
] as const;
type Section = (typeof SECTIONS)[number]["key"];

export function ProfileScreen({
  me,
  bell,
  awayUntil,
  manager,
  appearance,
  topbar,
  signIns,
  section: asked,
}: {
  me: Me;
  bell: Bell | null;
  awayUntil: string | null;
  manager: string | null;
  appearance: Appearance; // the saved choice, read from its cookie by the page
  topbar: TopBarMode; // same, for the top bar hiding as you scroll
  signIns: SignIn[] | null; // null: they couldn't be read
  section?: string; // ?s= from the address
}) {
  const router = useRouter();
  const [section, setSection] = useState<Section>(() => SECTIONS.find((x) => x.key === asked)?.key ?? "you");
  // Hidden beside the menu unless it is the section open; phones and tablets show every section.
  const shown = (key: Section) => (key === section ? undefined : "lg:hidden");
  function open(key: Section) {
    if (key === section) return;
    setSection(key);
    history.replaceState(null, "", key === "you" ? "/profile" : `/profile?s=${key}`); // null: Next keeps step
    // Picked from further down the page: the new section starts at its top.
    if (window.scrollY > 0) window.scrollTo({ top: 0 });
  }
  const [busy, setBusy] = useState<"photo" | "away" | null>(null);
  const [errors, setErrors] = useState({ photo: "", away: "" });
  const away = !!awayUntil && awayUntil >= today();
  const ended = !!awayUntil && !away; // leave that ran out: nothing to save or end
  const [until, setUntil] = useState(away ? awayUntil : "");
  const [backFrom, setBackFrom] = useState<string | null>(null); // "I’m back" just ended leave until this day: Undo
  const lastAway = addDays(today(), 365); // leave can't run further out than a year

  async function run(kind: "photo" | "away", work: () => Promise<string | null>) {
    setBusy(kind);
    setErrors({ photo: "", away: "" });
    const failed = await work().catch(() =>
      kind === "photo" ? "That file isn’t a photo we can read. Try a JPG or PNG." : "Couldn’t save. Check your connection and try again.",
    );
    setBusy(null);
    if (failed) setErrors((e) => ({ ...e, [kind]: failed }));
    else router.refresh();
  }

  function pickPhoto(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) run("photo", async () => changeAvatar(await squarePhoto(file), me.avatar_url ?? null));
  }

  function saveAway(e: FormEvent) {
    e.preventDefault();
    if (!until || until < today()) return setErrors({ photo: "", away: "Pick today or a later day." });
    // A mistyped year (2062 for 2026) saves silently otherwise, and the team sees you away for decades.
    if (until > lastAway) return setErrors({ photo: "", away: "That’s more than a year away. Check the year you typed." });
    setBackFrom(null);
    run("away", () => setAway(me.id, until));
  }

  return (
    <>
      <TopBar me={me} bell={bell} />
      {/* One column on phones and tablets; from lg the side menu, and beside it the section it has open. */}
      <main className="mx-auto flex w-full max-w-[1136px] flex-col gap-6 px-3 pb-14 pt-6 sm:px-4 lg:px-6">
        <div className="flex items-center gap-5">
          <h1 className="min-w-0 flex-1 text-24 font-medium">Your profile</h1>
          <BackCrumb end href="/" label="Tasks" />
        </div>

        <div className="grid gap-6 lg:grid-cols-[232px_minmax(0,1fr)] lg:items-start">
          <ProfileMenu value={section} onChange={open} />
          <Steady on={section}>
          <div className="flex flex-col gap-6">
            <section className={cn("flex flex-col gap-7 rounded-panel bg-white/90 p-5 shadow-solid sm:p-7", shown("you"))}>
              <div className="flex flex-wrap items-center gap-5">
                <Avatar person={me} size={96} className="text-24" />
                <div className="flex min-w-0 flex-col gap-1">
                  <p className="text-22 font-medium">{me.full_name}</p>
                  <p className="truncate text-15 text-ink-2">{me.email}</p>
                  <p className="text-15 text-ink-2">
                    {ROLE[me.role]}
                    {manager && ` · Reports to ${manager}`}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <label
                  className={cn(
                    button.secondary,
                    "cursor-pointer has-[:disabled]:cursor-default has-[:disabled]:opacity-60 has-[:focus-visible]:outline-1 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ink-2",
                  )}
                >
                  {busy === "photo" ? "Uploading…" : me.avatar_url ? "Change photo" : "Add a photo"}
                  <input type="file" accept="image/*" onChange={pickPhoto} disabled={!!busy} className="sr-only" />
                </label>
                {me.avatar_url && (
                  <button
                    type="button"
                    disabled={!!busy}
                    onClick={() => run("photo", () => removeAvatar(me.avatar_url!))}
                    className="h-10 rounded-full px-3 text-14 text-ink-2 underline underline-offset-[3px] hover:text-ink"
                  >
                    Remove photo
                  </button>
                )}
                <span className="text-13 text-ink-2">Everyone in Inlooop sees your photo.</span>
                {errors.photo && (
                  <div role="alert" className="basis-full">
                    <ErrorText id="photo-error">{errors.photo}</ErrorText>
                  </div>
                )}
              </div>

              <form onSubmit={saveAway} noValidate className="flex flex-col gap-3 border-t border-line pt-6">
                <h2 className="text-18 font-medium">On leave</h2>
                <p role="status" className="text-15 text-ink-2">
                  {away ? (
                    `Your team sees you’re on leave until ${formatDay(awayUntil!)}.`
                  ) : backFrom ? (
                    <>
                      Leave ended. Your team sees you as available.{" "}
                      <button
                        type="button"
                        disabled={!!busy}
                        onClick={() => {
                          const was = backFrom;
                          setBackFrom(null);
                          setUntil(was);
                          run("away", () => setAway(me.id, was));
                        }}
                        className="text-ink underline underline-offset-[3px]"
                      >
                        Undo
                      </button>
                    </>
                  ) : ended ? (
                    `Your leave ended on ${formatDay(awayUntil!)}. Your team sees you as available.`
                  ) : (
                    "Away for a few days? Your team sees it before giving you work."
                  )}
                </p>
                <div className="flex flex-wrap items-end gap-3">
                  <label className="flex flex-col gap-2">
                    <span className={labelText}>Until (including)</span>
                    <DateField
                      min={today()}
                      max={lastAway}
                      value={until}
                      onChange={setUntil}
                      aria-invalid={!!errors.away}
                      aria-describedby={errors.away ? "away-error" : undefined}
                      wrapperClassName="w-[200px]"
                      className={cn(field, "h-12 rounded-field")}
                    />
                  </label>
                  <button type="submit" disabled={!!busy} className={cn(button.primary, "h-12")}>
                    {busy === "away" ? "Saving…" : "Save"}
                  </button>
                  {away && (
                    <button
                      type="button"
                      disabled={!!busy}
                      onClick={() => {
                        setBackFrom(awayUntil);
                        setUntil("");
                        run("away", () => setAway(me.id, null));
                      }}
                      className={cn(button.secondary, "h-12")}
                    >
                      I’m back
                    </button>
                  )}
                </div>
                {errors.away && (
                  <div role="alert">
                    <ErrorText id="away-error">{errors.away}</ErrorText>
                  </div>
                )}
              </form>
            </section>

            <div className={shown("appearance")}>
              <AppearancePicker saved={appearance} savedBar={topbar} />
            </div>
            <div className={cn("flex flex-col gap-6", shown("notifications"))}>
              <DeviceNotifications />
              <InstallApp />
            </div>
            <div className={shown("password")}>
              <PasswordChange email={me.email} />
            </div>
            <div className={shown("devices")}>
              <SignedIn list={signIns} />
            </div>
            <div className={shown("accessibility")}>
              <Features me={me} />
            </div>
          </div>
          </Steady>
        </div>
      </main>
    </>
  );
}

const CARD = "flex flex-col gap-4 rounded-panel bg-white/90 p-5 shadow-solid sm:p-7";

const OFFLINE = "Couldn’t reach Inlooop. Check your connection and try again.";

// Profile › Password (the owner, 29 Oct 2026): the current password and the new one, then the 6-digit
// code Inlooop emails, then it's changed and the other devices are signed out. The boxes and their
// checks are the sign-in page's own.
function PasswordChange({ email }: { email: string }) {
  const [step, setStep] = useState<"start" | "code" | "done">("start");
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [code, setCode] = useState("");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<{ current?: string; code?: string; save?: string }>({});
  const wait = useWait();
  const long = password.length >= 8;
  const match = !!password && password === again;
  const focus = (id: string) => document.getElementById(id)?.focus();
  const said = (res: PasswordResult) => setErrors(res.field === "current" ? { current: res.error } : res.field === "code" ? { code: res.error } : { save: res.error });

  async function send(e?: FormEvent) {
    e?.preventDefault();
    if (busy || (step === "code" && wait.left)) return;
    setTried(true);
    const problems = { current: current ? undefined : "Type your current password." };
    setErrors(problems);
    if (problems.current) return focus("current-password");
    if (!long || !match) return focus(long ? "again" : "new-password");
    setBusy(true);
    const res = await sendChangeCode(current).catch(() => ({ error: OFFLINE }) as PasswordResult);
    setBusy(false);
    if (res.error) return said(res);
    wait.start();
    setCode("");
    setStep("code");
  }

  async function change(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!/^\d{6}$/.test(code)) return setErrors({ code: "Type the 6 digits from the email." });
    setBusy(true);
    setErrors({});
    const res = await changeWithCode(code, password).catch(() => ({ error: OFFLINE }) as PasswordResult);
    setBusy(false);
    if (res.error) return said(res);
    setStep("done");
    setCurrent("");
    setPassword("");
    setAgain("");
  }

  return (
    <section aria-labelledby="password" className={CARD}>
      <h2 id="password" className="text-18 font-medium">
        Password
      </h2>
      {step === "done" ? (
        <div role="status" className="flex items-start gap-3">
          <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-full bg-green-tint text-green-strong">
            <Check className="size-5" strokeWidth={1.8} />
          </span>
          <p className="pt-2 text-15 text-ink">Password changed. Your other devices were signed out and will ask for the new one.</p>
        </div>
      ) : step === "start" ? (
        <form onSubmit={send} noValidate className="flex flex-col gap-[18px] lg:max-w-[420px]">
          <p className="text-15 text-ink-2">Change the password you sign in with. To check it’s you, Inlooop emails a code to {email}.</p>
          <PasswordField id="current-password" label="Current password" value={current} onChange={setCurrent} autoComplete="current-password" error={errors.current} />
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
              <ErrorText id="password-error">{errors.save}</ErrorText>
            </div>
          )}
          <button type="submit" aria-busy={busy} className={cn(button.primary, "h-12 self-start")}>
            {busy ? "Sending…" : "Email me a code"}
          </button>
        </form>
      ) : (
        <form onSubmit={change} noValidate className="flex flex-col gap-[18px] lg:max-w-[420px]">
          <p className="text-15 text-ink-2">A 6-digit code from Inlooop is on its way to {email}. It works for 10 minutes.</p>
          <CodeField value={code} onChange={setCode} error={errors.code} />
          {errors.save && (
            <div role="alert">
              <ErrorText id="password-error">{errors.save}</ErrorText>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <button type="submit" aria-busy={busy} className={cn(button.primary, "h-12")}>
              {busy ? "Changing…" : "Change password"}
            </button>
            <button type="button" onClick={() => setStep("start")} className={cn(button.secondary, "h-12")}>
              Cancel
            </button>
          </div>
          <button
            type="button"
            onClick={() => void send()}
            aria-disabled={!!wait.left}
            className={cn("self-start text-13", wait.left ? "text-ink-2" : "underline underline-offset-[3px]")}
          >
            {waitLabel(wait.left)}
          </button>
        </form>
      )}
    </section>
  );
}

// Profile › Accessibility: parts of Inlooop each person turns on or off, kept on their account so they
// follow them to every device (20261029150000_features.sql). Each saves the moment it is flipped; a
// refusal flips it back and says why.
function Features({ me }: { me: Me }) {
  const [on, setOn] = useState(me.features.home_deadlines);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function flip(next: boolean) {
    setOn(next);
    setBusy(true);
    setError("");
    const res = await saveFeature("home_deadlines", next).catch(() => null);
    setBusy(false);
    if (res?.ok) return;
    setOn(!next);
    setError(res?.error ?? "Couldn’t save. Check your connection and try again.");
  }
  return (
    <section aria-labelledby="accessibility" className={CARD}>
      <h2 id="accessibility" className="text-18 font-medium">
        Accessibility
      </h2>
      <p className="text-15 text-ink-2">Turn parts of Inlooop on or off. They follow your account to every device.</p>
      <div className="flex items-start gap-4 border-t border-line pt-4">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <p id="feature-deadlines" className="text-15 text-ink">
            Deadlines on the home page
          </p>
          <p id="feature-deadlines-note" className="text-13 text-ink-2">
            Overdue, today, tomorrow, in 2 days and the rest of the week, above your task list. It follows the tab you’re on.
          </p>
        </div>
        <Switch on={on} busy={busy} onChange={flip} labelledBy="feature-deadlines" describedBy="feature-deadlines-note" />
      </div>
      {error && (
        <div role="alert">
          <ErrorText id="features-error">{error}</ErrorText>
        </div>
      )}
    </section>
  );
}

// An on/off switch made of the app's own parts: a pill track (tray off, ink on) and a round knob.
function Switch({
  on,
  busy,
  onChange,
  labelledBy,
  describedBy,
}: {
  on: boolean;
  busy: boolean;
  onChange: (on: boolean) => void;
  labelledBy: string;
  describedBy: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      disabled={busy}
      onClick={() => onChange(!on)}
      className={cn(
        "press relative inline-flex h-8 w-14 shrink-0 items-center rounded-full p-1 transition-colors duration-200 focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-ink-2 disabled:opacity-60",
        on ? "bg-ink" : "bg-tray ring-1 ring-line",
      )}
    >
      <span
        className={cn(
          "size-6 rounded-full bg-white shadow-solid ring-1 ring-line transition-transform duration-200 motion-reduce:transition-none",
          on && "translate-x-6",
        )}
      />
    </button>
  );
}

// The side menu, from lg: the section open beside it marked as the tabs mark theirs (the dark pill slides).
function ProfileMenu({ value, onChange }: { value: Section; onChange: (key: Section) => void }) {
  return (
    <nav aria-label="Profile" className="hidden flex-col gap-1 rounded-panel bg-white/90 p-2 shadow-solid lg:sticky lg:top-28 lg:flex">
      {SECTIONS.map(({ key, label, icon: Icon }) => {
        const on = key === value;
        return (
          <button
            key={key}
            type="button"
            aria-current={on ? "true" : undefined}
            onClick={() => onChange(key)}
            className={cn(
              "relative flex h-11 items-center gap-3 rounded-full px-4 text-left text-15 transition-colors duration-200 focus-visible:-outline-offset-2",
              on ? "text-white motion-safe:delay-100" : "text-ink-2 hover:bg-field hover:text-ink",
            )}
          >
            {on && <motion.span layoutId="profile-menu" layoutDependency={value} className="absolute inset-0 rounded-full bg-ink" />}
            <Icon className="relative size-[18px] shrink-0" strokeWidth={1.5} aria-hidden />
            <span className="relative">{label}</span>
          </button>
        );
      })}
    </nav>
  );
}

// Day, Night or Auto for the whole app, on this device (lib/appearance.ts keeps it in a cookie).
// The page reads the cookie too, so the first paint already shows the saved choice.
const never = () => () => {};
function AppearancePicker({ saved, savedBar }: { saved: Appearance; savedBar: TopBarMode }) {
  const stored = useSyncExternalStore(never, readAppearance, () => saved);
  const [picked, setPicked] = useState<Appearance | null>(null);
  const storedBar = useSyncExternalStore(never, readTopBar, () => savedBar);
  const [pickedBar, setPickedBar] = useState<TopBarMode | null>(null);
  return (
    <section aria-labelledby="appearance" className={CARD}>
      <h2 id="appearance" className="text-18 font-medium">
        Appearance
      </h2>
      <div className="flex flex-col gap-4 lg:max-w-[560px]">
      <Segmented
        legend="Show Inlooop in"
        name="appearance"
        value={picked ?? stored}
        options={[
          { value: "day", label: "Day" },
          { value: "night", label: "Night" },
          { value: "auto", label: "Auto" },
        ]}
        onChange={(a) => {
          setAppearance(a);
          setPicked(a);
        }}
      />
      <p className="text-13 text-ink-2">Auto follows your phone’s light or dark setting.</p>
      <Segmented
        legend="Top bar"
        name="topbar"
        value={pickedBar ?? storedBar}
        options={[
          { value: "stay", label: "Always visible" },
          { value: "hide", label: "Hides when scrolling" },
        ]}
        onChange={(t) => {
          setTopBar(t);
          setPickedBar(t);
        }}
      />
      <p className="text-13 text-ink-2">
        The bar with your search and photo stays where it is. Turn on hiding and it slides away as you read down a page,
        and comes back the moment you scroll up.
      </p>
      </div>
    </section>
  );
}

// Pop-ups on this device for everything that lands in the bell (lib/push.ts), and a test one.
const PUSH_SAYS: Record<PushState, string> = {
  on: "On. Messages, @mentions and everything else in your bell pop up on this device, even when Inlooop is in the background.",
  off: "Get a pop-up on this device when something new lands in your bell, even when Inlooop is in the background.",
  blocked: "Your browser is blocking notifications from Inlooop. Allow them in this site’s settings (the icon beside the address), then reload this page.",
  install: "On iPhone and iPad, add Inlooop to your Home Screen first (Share, then Add to Home Screen), open it from there and turn them on.",
  unsupported: "This browser can’t show notifications.",
};
const INSTALL_SAYS: Record<InstallState, string> = {
  installed: "Inlooop is installed on this device. Its notifications now come from Inlooop, with its own icon.",
  ready: "Install Inlooop on this device: it opens in its own window and its notifications come from Inlooop, with its own icon, instead of from your browser.",
  "safari-mac": "In Safari, choose File, then Add to Dock. Inlooop then opens in its own window, and its notifications come from Inlooop, with its own icon, instead of from Safari.",
  "apple-touch": "Tap Share, then Add to Home Screen. Open Inlooop from there and its notifications come from Inlooop, with its own icon.",
  other: "Your browser offers this in its address bar or menu (look for Install Inlooop). Installed, Inlooop opens in its own window and its notifications come from Inlooop, with its own icon.",
};

// Installing Inlooop as an app. Its notifications then carry Inlooop's own icon, which a website can't give
// them from inside a browser.
function InstallApp() {
  const state = useSyncExternalStore(installSubscribe, installState, () => null);
  if (!state) return null;
  return (
    <section aria-labelledby="install-app" className={CARD}>
      <h2 id="install-app" className="text-18 font-medium">
        Install Inlooop as an app
      </h2>
      <p className="text-15 text-ink-2">{INSTALL_SAYS[state]}</p>
      {state === "ready" && (
        <div>
          <button type="button" onClick={() => void runInstall()} className={button.primary}>
            Install
          </button>
        </div>
      )}
    </section>
  );
}

function DeviceNotifications() {
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState<"on" | "off" | "test" | null>(null);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);
  useEffect(() => {
    let live = true;
    void pushState().then((s) => live && setState(s));
    return () => {
      live = false;
    };
  }, []);
  async function run(kind: "on" | "off" | "test") {
    setBusy(kind);
    setError("");
    setSent(false);
    const err = await (kind === "on" ? turnOnPush() : kind === "off" ? turnOffPush() : sendTestPush());
    setBusy(null);
    if (err) setError(err);
    else setSent(kind === "test");
    setState(await pushState());
  }
  return (
    <section aria-labelledby="device-notifications" className={CARD}>
      <h2 id="device-notifications" className="text-18 font-medium">
        Notifications on this device
      </h2>
      <p role="status" className="text-15 text-ink-2">
        {state ? PUSH_SAYS[state] : "\u00a0"}
      </p>
      {(state === "on" || state === "off") && (
        <div className="flex flex-wrap items-center gap-3">
          {state === "off" ? (
            <button type="button" disabled={!!busy} onClick={() => void run("on")} className={button.primary}>
              {busy === "on" ? "Turning on…" : "Turn on"}
            </button>
          ) : (
            <>
              <button type="button" disabled={!!busy} onClick={() => void run("test")} className={button.secondary}>
                {busy === "test" ? "Sending…" : "Send a test"}
              </button>
              <button type="button" disabled={!!busy} onClick={() => void run("off")} className={button.secondary}>
                {busy === "off" ? "Turning off…" : "Turn off"}
              </button>
            </>
          )}
        </div>
      )}
      {sent && <p className="text-13 text-ink-2">Sent. Nothing showed up? Check that your computer allows notifications from your browser (on a Mac: System Settings, then Notifications).</p>}
      {error && (
        <div role="alert">
          <ErrorText id="push-error">{error}</ErrorText>
        </div>
      )}
    </section>
  );
}

// "Active now", "Active 5 min ago", "Active at 3:40 PM" (earlier today), "Active yesterday", "Active 3 Oct".
// A sign-in's last use is its token's latest refresh, so up to an hour behind: this device is in use now.
function lastActive(s: SignIn) {
  const min = Math.floor((Date.now() - Date.parse(s.active_at)) / 60_000);
  if (s.current || min < 2) return "Active now";
  if (min < 60) return `Active ${min} min ago`;
  const day = shortDate(s.active_at);
  return day === "Today" ? `Active at ${clock(s.active_at)}` : `Active ${day === "Yesterday" ? "yesterday" : day}`;
}
// "Signed in today, 12:05 PM", "Signed in 21 Oct, 4:30 PM": the time tells two sign-ins on one kind of
// device apart (the owner, 29 Oct 2026).
const signedInOn = (iso: string) => {
  const day = shortDate(iso);
  return `Signed in ${day === "Today" || day === "Yesterday" ? day.toLowerCase() : day}, ${clock(iso)}`;
};

// Where you're signed in: every device on your account, this one first, and any other signed out from
// here. That device then lands on the sign-in page at its next page or change (getMe), and its pop-ups
// stop at once (20261029100000_sessions.sql).
// Any of them, this one too, can have your own name ("Office laptop"); the browser's stays underneath.
function SignedIn({ list }: { list: SignIn[] | null }) {
  const [busy, setBusy] = useState<string | null>(null); // the device being signed out or renamed, or "others"
  const [error, setError] = useState("");
  const [naming, setNaming] = useState<{ id: string; text: string } | null>(null); // the name being typed
  async function rename(e: FormEvent) {
    e.preventDefault();
    if (!naming) return;
    setBusy(naming.id);
    setError("");
    const res = await renameDevice(naming.id, naming.text).catch(() => null);
    setBusy(null);
    if (!res?.ok) return setError(res?.error ?? "Couldn’t reach the server. Try again.");
    setNaming(null);
  }
  const others = list?.filter((s) => !s.current).length ?? 0;
  async function end(id: string | null, ask: string) {
    if (!confirm(ask)) return;
    setBusy(id ?? "others");
    setError("");
    const res = await (id ? signOutDevice(id) : signOutOtherDevices()).catch(() => null);
    setBusy(null);
    if (!res?.ok) setError(res?.error ?? "Couldn’t reach the server. Try again.");
  }
  return (
    <section aria-labelledby="signed-in" className={CARD}>
      <h2 id="signed-in" className="text-18 font-medium">
        Where you’re signed in
      </h2>
      {!list ? (
        <p className="text-15 text-ink-2">Couldn’t load your devices. Reload the page to try again.</p>
      ) : (
        <>
          <p className="text-15 text-ink-2">Signed in somewhere you don’t use any more, or don’t recognise? Sign it out here.</p>
          <ul className="flex flex-col divide-y divide-line border-y border-line">
            {list.map((s) => {
              const browser = deviceName(s.user_agent);
              const name = s.name ?? browser;
              const editing = naming?.id === s.id;
              return (
                <li key={s.id} className="flex items-center gap-4 py-4">
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    {editing ? (
                      <form onSubmit={rename} className="flex flex-wrap items-center gap-2 pb-1">
                        <input
                          autoFocus
                          value={naming.text}
                          maxLength={40}
                          placeholder={browser}
                          aria-label={`Name for ${browser}`}
                          onChange={(e) => setNaming({ id: s.id, text: e.target.value })}
                          onKeyDown={(e) => e.key === "Escape" && setNaming(null)}
                          className={cn(field, "h-10 min-w-0 flex-1 basis-[200px] rounded-field")}
                        />
                        <button type="submit" disabled={!!busy} className={button.primary}>
                          {busy === s.id ? "Saving…" : "Save"}
                        </button>
                        <button type="button" disabled={!!busy} onClick={() => setNaming(null)} className={button.secondary}>
                          Cancel
                        </button>
                      </form>
                    ) : (
                      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-15 text-ink">
                        <span className="min-w-0 break-words">{name}</span>
                        {s.current && (
                          <Badge tone="blue" className="h-6 px-2.5 text-12">
                            This device
                          </Badge>
                        )}
                      </p>
                    )}
                    <p className="text-13 text-ink-2" suppressHydrationWarning>
                      {s.name && `${browser} · `}
                      {lastActive(s)} · {signedInOn(s.created_at)}
                    </p>
                  </div>
                  {!editing && (
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={!!busy}
                        aria-label={`Rename ${name}`}
                        onClick={() => {
                          setError("");
                          setNaming({ id: s.id, text: s.name ?? "" });
                        }}
                        className="h-10 rounded-full px-3 text-14 text-ink-2 underline underline-offset-[3px] hover:text-ink"
                      >
                        Rename
                      </button>
                      {!s.current && (
                        <button
                          type="button"
                          disabled={!!busy}
                          onClick={() => void end(s.id, `Sign out of ${name}? Inlooop there will ask for the password again.`)}
                          className={button.secondary}
                        >
                          {busy === s.id ? "Signing out…" : "Sign out"}
                        </button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {others > 0 && (
            <div>
              <button
                type="button"
                disabled={!!busy}
                onClick={() =>
                  void end(
                    null,
                    others === 1
                      ? "Sign out of your other device? Inlooop there will ask for the password again."
                      : `Sign out of all ${others} other devices? Inlooop on each will ask for the password again.`,
                  )
                }
                className={button.secondary}
              >
                {busy === "others" ? "Signing out…" : "Sign out of all other devices"}
              </button>
            </div>
          )}
          {error && (
            <div role="alert">
              <ErrorText id="signed-in-error">{error}</ErrorText>
            </div>
          )}
        </>
      )}
    </section>
  );
}


