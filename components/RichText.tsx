"use client";

import { Square, SquareCheck } from "lucide-react";
import type { ReactNode } from "react";
import { parseBlocks, type Inline } from "@/lib/richtext";
import { cn } from "@/lib/utils";

// A description as it shows (lib/richtext.ts has the marks). Links open in a new tab; an @name of someone
// on the task, a ₹ amount and a date are picked out with the app's own tints. Nothing here can run markup:
// every piece is text in an element we chose.
function draw(nodes: Inline[]): ReactNode[] {
  return nodes.map((n, i) => {
    switch (n.t) {
      case "text":
        return n.v;
      case "b":
        return <strong key={i} className="font-medium">{draw(n.c)}</strong>;
      case "i":
        return <em key={i}>{draw(n.c)}</em>;
      case "u":
        return <span key={i} className="underline underline-offset-2">{draw(n.c)}</span>;
      case "link":
        return (
          <a key={i} href={n.v} target="_blank" rel="noreferrer noopener" className="break-all underline underline-offset-2">
            {n.v}
          </a>
        );
      case "mention":
        return <span key={i} className="font-medium text-blue-label">{n.v}</span>;
      case "amount":
        return <span key={i} className="rounded-icon bg-yellow-tint px-1 font-medium text-yellow-label">{n.v}</span>;
      case "date":
        return <span key={i} className="rounded-icon bg-blue-tint px-1 text-blue-label">{n.v}</span>;
    }
  });
}

export function RichText({ text, people = [], className }: { text: string; people?: string[]; className?: string }) {
  const blocks = parseBlocks(text, people);
  return (
    <div className={cn("flex flex-col gap-1.5 break-words", className)}>
      {blocks.map((b, i) => {
        if (b.t === "p") return b.c.length ? <p key={i}>{draw(b.c)}</p> : <div key={i} aria-hidden className="h-1.5" />;
        if (b.t === "todo")
          return (
            <p key={i} className="flex items-start gap-2">
              {b.done ? <SquareCheck className="mt-0.5 size-4 shrink-0 text-green-label" strokeWidth={1.5} aria-label="Done" /> : <Square className="mt-0.5 size-4 shrink-0 text-ink-2" strokeWidth={1.5} aria-label="To do" />}
              <span className={cn(b.done && "text-ink-2 line-through")}>{draw(b.c)}</span>
            </p>
          );
        const List = b.t === "ul" ? "ul" : "ol";
        return (
          <List key={i} className={cn("flex flex-col gap-1 pl-5", b.t === "ul" ? "list-disc" : "list-decimal")}>
            {b.items.map((it, j) => (
              <li key={j}>{draw(it)}</li>
            ))}
          </List>
        );
      })}
    </div>
  );
}
