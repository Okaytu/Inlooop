"use client";

import { Check, ChevronDown, SlidersHorizontal, Star, X } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { Filters } from "@/lib/tasks";
import type { Person, Priority, Status } from "@/lib/types";
import { cn, firstName } from "@/lib/utils";
import { button, field, IconButton, labelText, Popover, PRIORITY, STATUS } from "./ui";

const CLEAR = { status: "all", priority: "any", tag: "", person: null, starred: false } as const;

// One Filters button beside the list tabs (Status, Priority, Tag, Person, Starred) and the filters
// that are on as chips you can remove. Changes apply as they're made. Returns the button and the
// chips as two items of the row around it, which places them per screen size.
export function FiltersBar({
  filters,
  tags,
  people,
  shown,
  onChange,
}: {
  filters: Filters;
  tags: string[];
  people: Person[];
  shown: number; // tasks listed, said to screen readers after each change
  onChange: (f: Partial<Filters>) => void;
}) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  // A first name, or the full name when two people share it.
  const name = (p: Person) =>
    people.some((o) => o.id !== p.id && firstName(o.full_name) === firstName(p.full_name)) ? p.full_name : firstName(p.full_name);
  const person = people.find((p) => p.id === filters.person);
  const chips = [
    filters.status !== "all" && { key: "status", label: `Status: ${STATUS[filters.status].label}`, off: { status: "all" as const } },
    filters.priority !== "any" && { key: "priority", label: `Priority: ${PRIORITY[filters.priority].label}`, off: { priority: "any" as const } },
    !!filters.tag && { key: "tag", label: `Tag: ${filters.tag}`, off: { tag: "" } },
    !!filters.person && { key: "person", label: `Person: ${person ? name(person) : "someone"}`, off: { person: null } },
    filters.starred && { key: "starred", label: "Starred", off: { starred: false } },
  ].filter((c) => !!c);
  // A removed chip takes its button with it, so focus goes back to Filters.
  const remove = (off: Partial<Filters>) => {
    onChange(off);
    opener.current?.focus();
  };

  return (
    <>
      <div className="relative max-lg:order-2">
        <button
          ref={opener}
          type="button"
          aria-expanded={open}
          aria-label={chips.length ? `Filters, ${chips.length} on` : "Filters"}
          onClick={() => setOpen((o) => !o)}
          className={cn(button.secondary, "h-11 gap-2 px-4")}
        >
          <SlidersHorizontal className="size-4" strokeWidth={1.5} aria-hidden />
          Filters
          {chips.length > 0 && (
            <span aria-hidden className="grid h-5 min-w-5 place-items-center rounded-full bg-ink px-1.5 text-12 text-white">
              {chips.length}
            </span>
          )}
        </button>
        <Popover open={open} onClose={() => setOpen(false)} align="left" className="w-80 max-w-[calc(100vw-24px)]">
          <div className="flex flex-col gap-3 p-2">
            <Select<Filters["status"]>
              label="Status"
              value={filters.status}
              options={[["all", "All"], ...(Object.keys(STATUS) as Status[]).map((s) => [s, STATUS[s].label] as [Status, string])]}
              onChange={(status) => onChange({ status })}
            />
            <Select<Filters["priority"]>
              label="Priority"
              value={filters.priority}
              options={[["any", "Any"], ...(Object.keys(PRIORITY) as Priority[]).map((p) => [p, PRIORITY[p].label] as [Priority, string])]}
              onChange={(priority) => onChange({ priority })}
            />
            {tags.length > 0 && (
              <Select label="Tag" value={filters.tag} options={[["", "Any"], ...tags.map((t) => [t, t] as [string, string])]} onChange={(tag) => onChange({ tag })} />
            )}
            {people.length > 0 && (
              <Select
                label="Person"
                value={filters.person ?? ""}
                options={[["", "Anyone"], ...people.map((p) => [p.id, p.full_name] as [string, string])]}
                onChange={(id) => onChange({ person: id || null })}
              />
            )}
            <label className="flex cursor-pointer items-center gap-3 rounded-field bg-field px-3.5 py-3 has-[:focus-visible]:outline-1 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ink-2">
              <input type="checkbox" checked={filters.starred} onChange={(e) => onChange({ starred: e.target.checked })} className="sr-only" />
              <span
                aria-hidden
                className={cn(
                  "grid size-5 shrink-0 place-items-center rounded-full",
                  filters.starred ? "bg-ink text-white" : "bg-white ring-[1.5px] ring-inset ring-muted",
                )}
              >
                {filters.starred && <Check className="size-3" strokeWidth={2.5} />}
              </span>
              <Star className={cn("size-4 text-ink", filters.starred && "fill-yellow")} strokeWidth={1.5} aria-hidden />
              <span className="text-15 text-ink">Starred only</span>
            </label>
            <div className="flex items-center gap-2 pt-1">
              {chips.length > 0 && (
                <button type="button" onClick={() => onChange(CLEAR)} className="rounded-full px-2 py-1 text-14 text-ink underline underline-offset-2">
                  Clear all
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  opener.current?.focus();
                }}
                className={cn(button.primary, "ml-auto h-10")}
              >
                Done
              </button>
            </div>
          </div>
        </Popover>
      </div>

      {chips.length > 0 && (
        <div role="group" aria-label="Active filters" className="order-3 flex min-w-0 flex-1 basis-48 flex-wrap items-center gap-2 lg:basis-full">
          {chips.map((c) => (
            <span key={c.key} className="inline-flex h-8 min-w-0 max-w-full items-center gap-1 rounded-full bg-white/80 pl-3 pr-1 text-13 text-ink shadow-solid">
              <span className="truncate">{c.label}</span>
              <IconButton ghost size={24} label={`Remove ${c.label}`} onClick={() => remove(c.off)}>
                <X className="size-3.5" strokeWidth={1.5} />
              </IconButton>
            </span>
          ))}
          <button type="button" onClick={() => remove(CLEAR)} className="rounded-full px-2 py-1 text-13 text-ink underline underline-offset-2">
            Clear all
          </button>
        </div>
      )}
      <p role="status" className="sr-only">
        {chips.length ? `${shown} ${shown === 1 ? "task" : "tasks"}` : ""}
      </p>
    </>
  );
}

// A labelled native select: phones get their own picker, keyboards work as usual.
function Select<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: [T, string][];
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className={labelText}>
        {label}
      </label>
      <span className="relative">
        <select id={id} value={value} onChange={(e) => onChange(e.target.value as T)} className={cn(field, "h-11 appearance-none rounded-field pr-10")}>
          {options.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
        <ChevronDown className="pointer-events-none absolute right-3.5 top-1/2 size-4 -translate-y-1/2 text-ink" strokeWidth={1.5} aria-hidden />
      </span>
    </div>
  );
}
