"use client";

import { Bold, Italic, List, ListChecks, ListOrdered, Underline } from "lucide-react";
import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { field } from "./ui";

// The description's text box with a small toolbar (the owner, 27 Oct 2026). It is still plain text: the
// buttons only write the marks of lib/richtext.ts around what is selected (Cmd or Ctrl with B, I, U do
// the same), and Enter at the end of a list line starts the next one (Enter on an empty one ends the list).
const MARKS = { b: "**", i: "*", u: "__" } as const;
const LIST = /^(\s*)(?:(-|•)|(\d{1,3})[.)]|(\[ \]|\[x\]|\[X\]))\s+/;

const TOOL = "grid size-9 place-items-center rounded-full text-ink-2 hover:bg-white hover:text-ink focus-visible:-outline-offset-2";
// A toolbar button: it doesn't take focus from the text (mouse down is cancelled), so the selection stays.
function Btn({ label, hint, onClick, children }: { label: string; hint?: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-label={label} title={hint ? `${label} (${hint})` : label} onMouseDown={(e) => e.preventDefault()} onClick={onClick} className={TOOL}>
      {children}
    </button>
  );
}

export function FormatBox({
  id,
  value,
  onChange,
  max,
  placeholder,
  className,
  autoGrow = false,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  max?: number;
  placeholder?: string;
  className?: string;
  autoGrow?: boolean; // the box grows with its text (Edit); a fixed one that you can drag taller (New task)
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  // Where the cursor goes once the new text is drawn. Set before the browser handles the next key press
  // (a layout effect, not a frame later), or the first letter typed after a button lands in the wrong place.
  const caret = useRef<[number, number] | null>(null);
  useLayoutEffect(() => {
    if (!caret.current || !box.current) return;
    box.current.focus();
    box.current.setSelectionRange(...caret.current);
    caret.current = null;
  }, [value]);

  function put(next: string, from: number, to: number) {
    caret.current = [from, to];
    onChange(next);
  }

  function mark(kind: keyof typeof MARKS) {
    const el = box.current;
    if (!el) return;
    const m = MARKS[kind];
    const { selectionStart: a, selectionEnd: z } = el;
    const picked = value.slice(a, z);
    // Already wrapped: take the marks off again.
    if (a >= m.length && value.slice(a - m.length, a) === m && value.slice(z, z + m.length) === m) {
      return put(value.slice(0, a - m.length) + picked + value.slice(z + m.length), a - m.length, z - m.length);
    }
    put(value.slice(0, a) + m + picked + m + value.slice(z), a + m.length, z + m.length);
  }

  // Put a prefix on every selected line (or take it off when they all have it).
  function lines(prefix: (n: number) => string, has: RegExp) {
    const el = box.current;
    if (!el) return;
    const a = value.lastIndexOf("\n", el.selectionStart - 1) + 1;
    const zEnd = value.indexOf("\n", el.selectionEnd);
    const z = zEnd === -1 ? value.length : zEnd;
    const rows = value.slice(a, z).split("\n");
    const all = rows.every((r) => has.test(r));
    const next = rows.map((r, n) => (all ? r.replace(LIST, "$1") : `${prefix(n + 1)}${r.replace(LIST, "$1")}`)).join("\n");
    put(value.slice(0, a) + next + value.slice(z), a + next.length, a + next.length);
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    const el = e.currentTarget;
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === "b" || k === "i" || k === "u") {
        e.preventDefault();
        return mark(k);
      }
    }
    if (e.key !== "Enter" || e.shiftKey || e.metaKey || e.ctrlKey || el.selectionStart !== el.selectionEnd) return;
    const at = el.selectionStart;
    const start = value.lastIndexOf("\n", at - 1) + 1;
    const line = value.slice(start, at);
    const m = line.match(LIST);
    if (!m) return;
    e.preventDefault();
    if (line.slice(m[0].length).trim() === "") {
      // An empty list line: Enter ends the list.
      return put(value.slice(0, start) + value.slice(at), start, start);
    }
    const next = m[3] ? `${m[1]}${Number(m[3]) + 1}. ` : m[4] ? `${m[1]}[ ] ` : `${m[1]}${m[2]} `;
    put(value.slice(0, at) + "\n" + next + value.slice(at), at + 1 + next.length, at + 1 + next.length);
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div role="toolbar" aria-label="Format the description" className="flex w-fit items-center gap-0.5 rounded-full bg-tray p-0.5">
        <Btn label="Bold" hint="Cmd or Ctrl+B" onClick={() => mark("b")}>
          <Bold className="size-4" strokeWidth={1.5} />
        </Btn>
        <Btn label="Italic" hint="Cmd or Ctrl+I" onClick={() => mark("i")}>
          <Italic className="size-4" strokeWidth={1.5} />
        </Btn>
        <Btn label="Underline" hint="Cmd or Ctrl+U" onClick={() => mark("u")}>
          <Underline className="size-4" strokeWidth={1.5} />
        </Btn>
        <span aria-hidden className="mx-1 h-4 w-px bg-line-strong" />
        <Btn label="Bullet list" onClick={() => lines(() => "- ", /^\s*[-•]\s/)}>
          <List className="size-4" strokeWidth={1.5} />
        </Btn>
        <Btn label="Numbered list" onClick={() => lines((n) => `${n}. `, /^\s*\d{1,3}[.)]\s/)}>
          <ListOrdered className="size-4" strokeWidth={1.5} />
        </Btn>
        <Btn label="Checklist step" hint="becomes a checklist item when saved" onClick={() => lines(() => "[ ] ", /^\s*\[ \]\s/)}>
          <ListChecks className="size-4" strokeWidth={1.5} />
        </Btn>
      </div>
      <textarea
        ref={box}
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKey}
        maxLength={max}
        placeholder={placeholder}
        className={cn(field, autoGrow ? "min-h-24 field-sizing-content" : "h-24", "resize-y rounded-field py-3.5", className)}
      />
    </div>
  );
}
