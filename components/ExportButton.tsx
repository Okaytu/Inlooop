"use client";

import { FolderDown } from "lucide-react";
import { useRef, useState } from "react";
import { loadThread } from "@/app/(app)/actions";
import { fetchFile } from "@/lib/data/browser";
import { ExportError, exportPlan, exportTask, type ExportFile } from "@/lib/export";
import type { Task, Thread } from "@/lib/types";
import { cn, fileSize } from "@/lib/utils";
import { button, ErrorText, IconButton, Popover } from "./ui";

type State =
  | { step: "loading" }
  | { step: "ready"; note?: string } // note: "Cancelled."
  | { step: "working"; done: number; total: number }
  | { step: "failed"; message: string; file?: ExportFile } // file: the one that couldn't be had
  | { step: "saved"; name: string };

// Export a Done task as one zip: Report.pdf, Conversation.txt and every file (lib/export.ts). For
// its creator only. Opening it loads the thread afresh, for links that work for the next hour and
// the latest time entries, and says how much there is before anything downloads. The parent must
// be positioned: the popover opens under it.
export function ExportButton({ task }: { task: Task }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<State>({ step: "loading" });
  const [thread, setThread] = useState<Thread | null>(null);
  const [missing, setMissing] = useState<string[]>([]); // files to export without
  const stop = useRef<AbortController | null>(null);

  const input = (t: Thread, without: string[]) => ({ task, messages: t.messages, attachments: t.attachments, time: t.time, missing: without });

  async function prepare() {
    setState({ step: "loading" });
    setMissing([]);
    const res = await loadThread(task.id).catch(() => null);
    if (!res?.ok) return setState({ step: "failed", message: res ? "Couldn’t load the task. Try again." : "Couldn’t reach the server. Check your connection and try again." });
    setThread(res.thread);
    setState({ step: "ready" });
  }

  function toggle() {
    if (open) return setOpen(false);
    setOpen(true);
    if (state.step !== "working") void prepare(); // a running export carries on behind a closed popover
  }

  async function run(t: Thread, without: string[]) {
    const ctrl = new AbortController();
    stop.current = ctrl;
    setMissing(without);
    setState({ step: "working", done: 0, total: 0 });
    // A link that fails gets one more try with a fresh one: they last an hour, and a long export
    // or a retry can outlive the ones loaded on opening.
    const get = async (url: string, file: ExportFile) => {
      try {
        return await fetchFile(url, ctrl.signal);
      } catch (err) {
        ctrl.signal.throwIfAborted();
        const res = await loadThread(task.id).catch(() => null);
        const all = res?.ok ? [...res.thread.attachments, ...res.thread.messages.flatMap((m) => m.attachments)] : [];
        const fresh = all.find((a) => a.id === file.id)?.download;
        if (!fresh) throw err;
        return fetchFile(fresh, ctrl.signal);
      }
    };
    try {
      const { blob, fileName } = await exportTask(input(t, without), get, (done, total) => setState({ step: "working", done, total }), ctrl.signal);
      // As Download all saves its zip: a link to the file, clicked, and let go of a minute later.
      const url = URL.createObjectURL(blob);
      Object.assign(document.createElement("a"), { href: url, download: fileName }).click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setState({ step: "saved", name: fileName });
    } catch (err) {
      if (ctrl.signal.aborted) setState({ step: "ready", note: "Cancelled." });
      else if (err instanceof ExportError) setState({ step: "failed", message: err.message, file: err.file });
      else setState({ step: "failed", message: "Couldn’t make the zip. Try again." });
    } finally {
      if (stop.current === ctrl) stop.current = null;
    }
  }

  const plan = thread && exportPlan(input(thread, missing));
  const files = plan ? plan.entries.filter((e) => e.kind === "file").length : 0;
  const status =
    state.step === "loading"
      ? "Loading…"
      : state.step === "working"
        ? state.total
          ? `Preparing… ${state.done} of ${state.total}`
          : "Preparing…"
        : state.step === "saved"
          ? `Saved “${state.name}”.`
          : state.step === "ready"
            ? `${state.note ? `${state.note} ` : ""}${files ? `${files} ${files === 1 ? "file" : "files"} · ${fileSize(plan!.size)}` : "No files, just the report and the chat."}`
            : "";

  return (
    <>
      <IconButton label="Export task" aria-expanded={open} size={36} onClick={toggle} className="aria-expanded:bg-field">
        <FolderDown className="size-[18px]" strokeWidth={1.5} />
      </IconButton>
      <Popover open={open} onClose={() => setOpen(false)} className="w-72 max-w-[calc(100vw-40px)]">
        {/* Focusable, so a Safari click on a button here stays inside and doesn't close the popover. */}
        <div tabIndex={-1} className="flex flex-col gap-3 p-2 outline-none">
          <p className="text-14">
            <span className="text-ink">Export this task</span>{" "}
            <span className="text-ink-2">as one zip: a report, the chat and every file.</span>
          </p>
          <p role="status" className="text-13 text-ink-2">
            {status}
          </p>
          {state.step === "working" && (
            <span aria-hidden className="h-1.5 overflow-hidden rounded-full bg-tray">
              <span
                className="block h-full rounded-full bg-ink transition-[width] duration-300"
                style={{ width: `${state.total ? (state.done / state.total) * 100 : 0}%` }}
              />
            </span>
          )}
          {state.step === "failed" && (
            <div role="alert">
              <ErrorText id={`export-error-${task.id}`}>{state.message}</ErrorText>
            </div>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            {state.step === "ready" && thread && (
              <button type="button" onClick={() => void run(thread, missing)} className={cn(button.primary, "h-9 px-4")}>
                Export
              </button>
            )}
            {state.step === "working" && (
              <button type="button" onClick={() => stop.current?.abort()} className={cn(button.secondary, "h-9 px-4")}>
                Cancel
              </button>
            )}
            {state.step === "failed" && state.file && thread && (
              <button type="button" onClick={() => void run(thread, [...missing, state.file!.id])} className={cn(button.secondary, "h-9 px-4")}>
                Export without it
              </button>
            )}
            {state.step === "failed" && (
              <button
                type="button"
                onClick={() => void (state.file && thread ? run(thread, missing) : prepare())}
                className={cn(button.primary, "h-9 px-4")}
              >
                Try again
              </button>
            )}
          </div>
        </div>
      </Popover>
    </>
  );
}
