"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { deleteForGood, restore } from "@/app/(app)/actions";
import type { Me, Bell, Task } from "@/lib/types";
import { cn, dayOf, daysBetween, firstName, matches, shortDate, today } from "@/lib/utils";
import { TopBar } from "./TopBar";
import { BackCrumb, button, ErrorText, Narrowed } from "./ui";

// Deleted tasks wait here for 30 days: their creator or Top Management can bring them back, or delete
// them now (one, or all) with their files. After 30 days the daily clean-up does it. A task with work
// done on it is kept for the record instead (it counts in people's numbers): it can come back, but never
// goes for good; only its files go after 30 days.
// A delete asks once more where the button was, so nothing moves and no pop-up is needed.
const DANGER = "btn lift bg-pink-strong text-white";
export function BinScreen({ me, bell, tasks: shown, kept: keptIds }: { me: Me; bell: Bell | null; tasks: Task[]; kept: string[] }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [restored, setRestored] = useState<Task | null>(null);
  const [erased, setErased] = useState<string | null>(null);
  const [ask, setAsk] = useState<string | null>(null); // a task id, or "all": waiting for the second yes
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set()); // deleted just now, until the page catches up
  const heading = useRef<HTMLHeadingElement>(null);
  const [q, setQ] = useState(""); // the top bar's search narrows the bin
  const all = shown.filter((t) => !gone.has(t.id));
  const tasks = all.filter((t) => matches(q, t.title, t.created_by.full_name));
  const kept = new Set(keptIds);
  const deletable = tasks.filter((t) => !kept.has(t.id));

  async function eraseNow(ids: string[], key: string) {
    setBusy(key);
    setError("");
    setErased(null);
    setRestored(null);
    try {
      const res = await deleteForGood(ids);
      if (!res.ok) return setError(res.error);
      setGone((g) => new Set([...g, ...ids]));
      setErased(res.deleted === 1 ? "Deleted for good." : `${res.deleted} tasks deleted for good.`);
      setAsk(null);
      heading.current?.focus(); // the row that had focus is gone
    } catch {
      setError("Couldn’t reach the server. Check your connection and try again.");
    } finally {
      setBusy(null);
    }
  }

  async function bringBack(task: Task) {
    setBusy(task.id);
    setError("");
    try {
      const res = await restore(task.id);
      if (!res.ok) return setError(res.error);
      // Its row (and the button that had focus) goes at once, not when the page catches up, so focus
      // moves to the heading.
      setGone((g) => new Set([...g, task.id]));
      setRestored(task);
      heading.current?.focus();
    } catch {
      setError("Couldn’t reach the server. Check your connection and try again.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <TopBar
        me={me}
        bell={bell}
        narrow={{ noun: ["deleted task", "deleted tasks"], placeholder: "Search the bin", value: q, onChange: setQ, found: tasks.length }}
      />
      {/* As wide as the top bar, so Back sits under your photo; the page itself is narrower. */}
      {/* Back sits under the top bar's photo: the bar's own width (--bar-w), not the page's. */}
      <div className="mx-auto flex w-full max-w-[1440px] px-3 pt-3 sm:px-4 lg:px-6">
        <div className="mx-auto flex w-(--bar-w) justify-end">
          <BackCrumb end href="/" label="Tasks" />
        </div>
      </div>
      <main className="mx-auto flex w-full max-w-[880px] flex-col gap-6 px-3 pb-14 pt-3 sm:px-4">
        <div>
          <h1 ref={heading} tabIndex={-1} className="text-24 font-medium outline-none">
            Bin
          </h1>
          <p className="text-15 text-ink">Deleted tasks stay here for 30 days, then go for good with their files.</p>
          {kept.size > 0 && (
            <p className="mt-1 text-15 text-ink-2">
              A task someone did work on is kept for the record, as it counts in their numbers. It can come back, but only its files go.
            </p>
          )}
          {/* Always in the page, so screen readers announce what appears in it. */}
          <p role="status" className="text-15 text-ink">
            {erased && <span className="mt-2 block">{erased}</span>}
            {restored && (
              <span className="mt-2 block">
                “{restored.title}” is back in the task list.{" "}
                <Link href={`/?task=${restored.id}`} className="underline underline-offset-2">
                  Open it
                </Link>
              </span>
            )}
          </p>
        </div>
        {error && (
          <div role="alert">
            <ErrorText id="bin-error">{error}</ErrorText>
          </div>
        )}
        <Narrowed q={q} onClear={() => setQ("")} />
        {/* Not while narrowed: "all" would mean only some of them. */}
        {deletable.length > 0 && !q.trim() && (
          <div className="flex min-h-10 flex-wrap items-center justify-end gap-3">
            {ask === "all" ? (
              <>
                <p className="mr-auto text-14 text-ink">
                  Delete {deletable.length === tasks.length ? "all " : ""}
                  {deletable.length} for good? Their chats and files go too. This can’t be undone.
                  {deletable.length < tasks.length && ` The ${tasks.length - deletable.length} kept for the record stay.`}
                </p>
                <button type="button" onClick={() => setAsk(null)} disabled={busy === "all"} className={cn(button.secondary, "h-10")}>
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void eraseNow(deletable.map((t) => t.id), "all")}
                  disabled={busy === "all"}
                  className={cn(DANGER, "h-10")}
                >
                  {busy === "all" ? "Deleting…" : "Delete all for good"}
                </button>
              </>
            ) : (
              <button type="button" onClick={() => setAsk("all")} disabled={!!busy} className={cn(button.secondary, "h-10 text-pink-label")}>
                Delete all
              </button>
            )}
          </div>
        )}
        {tasks.length ? (
          <ul className="flex flex-col gap-3">
            {tasks.map((t) => {
              const left = 30 - daysBetween(dayOf(t.deleted_at!), today());
              const day = shortDate(t.deleted_at!);
              const when = day === "Today" ? "today" : day === "Yesterday" ? "yesterday" : `on ${day}`;
              return (
                <li key={t.id} className="flex flex-wrap items-center gap-3 rounded-card bg-white/90 p-4 pl-5 shadow-solid">
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-16 font-medium text-ink">{t.title}</span>
                    <span className="block text-13 text-ink-2">
                      Deleted {when}
                      {t.created_by.id !== me.id && ` · ${firstName(t.created_by.full_name)}’s task`} ·{" "}
                      {kept.has(t.id)
                        ? "kept for the record"
                        : left > 1
                          ? `gone for good in ${left} days`
                          : left === 1
                            ? "gone for good tomorrow"
                            : "goes for good today"}
                    </span>
                  </span>
                  {ask === t.id ? (
                    <>
                      <span className="text-14 text-ink">Delete for good?</span>
                      <button type="button" onClick={() => setAsk(null)} disabled={busy === t.id} className={cn(button.secondary, "h-10")}>
                        Cancel
                      </button>
                      <button type="button" onClick={() => void eraseNow([t.id], t.id)} disabled={busy === t.id} className={cn(DANGER, "h-10")}>
                        {busy === t.id ? "Deleting…" : "Yes, delete"}
                      </button>
                    </>
                  ) : (
                    <>
                      <button type="button" onClick={() => bringBack(t)} disabled={!!busy} className={cn(button.secondary, "h-10")}>
                        {busy === t.id ? "Restoring…" : "Restore"}
                      </button>
                      {!kept.has(t.id) && (
                        <button type="button" onClick={() => setAsk(t.id)} disabled={!!busy} className={cn(button.secondary, "h-10 text-pink-label")}>
                          Delete
                        </button>
                      )}
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="rounded-card bg-white/90 p-8 text-center shadow-solid">
            {all.length ? (
              <p className="text-15 text-ink">No deleted tasks match “{q.trim()}”.</p>
            ) : (
              <p className="text-15">
                <span className="text-ink">The bin is empty.</span>{" "}
                <span className="text-ink-2">Tasks you delete stay here for 30 days.</span>
              </p>
            )}
          </div>
        )}
      </main>
    </>
  );
}
