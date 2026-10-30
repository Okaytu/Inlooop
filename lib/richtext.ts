// A task's description: plain text with a few simple marks (the owner, 27 Oct 2026), so old tasks, the
// exports and the emails all keep working and nothing has to be converted.
//   **bold**   *italic*   __underline__
//   - a bullet     • a bullet     1. a numbered line
//   [ ] a step: on save it becomes a checklist item and the line leaves the description
// Shown, a web address is a link, "@Name" of someone on the task is picked out, and amounts (₹, $, €, £,
// ¥, or a code such as USD or AED) and dates are highlighted. Pure functions: components/RichText.tsx draws them, components/FormatBox.tsx edits them.
// Check: node design/richtext/richtext-check.ts
export type Inline =
  | { t: "text"; v: string }
  | { t: "b" | "i" | "u"; c: Inline[] }
  | { t: "link"; v: string }
  | { t: "amount" | "date"; v: string }
  | { t: "mention"; v: string };
export type Block =
  | { t: "p"; c: Inline[] }
  | { t: "ul" | "ol"; items: Inline[][] }
  | { t: "todo"; done: boolean; c: Inline[] };

const MONTHS = "Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec|January|February|March|April|June|July|August|September|October|November|December";
const CODES = "INR|USD|EUR|GBP|AED|SGD|AUD|CAD|JPY|CHF|SAR|QAR|NZD|HKD";
const SIZES = "lakhs?|crores?|cr|k|m|mn|million|bn|billion";
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The first of these to match, leftmost, wins; marks open their own text and are read again inside.
function inlineRe(people: string[]) {
  const names = people.filter(Boolean).sort((a, b) => b.length - a.length).map(escapeRe);
  const parts = [
    String.raw`(?<b>\*\*(?=\S)[\s\S]+?(?<=\S)\*\*(?!\*))`,
    String.raw`(?<u>__(?=\S)[\s\S]+?(?<=\S)__)`,
    String.raw`(?<i>(?<![*\w])\*(?![\s*])[^*\n]+?(?<![\s*])\*(?![*\w]))`,
    String.raw`(?<link>https?:\/\/[^\s<>"']+)`,
    ...(names.length ? [String.raw`(?<mention>@(?:${names.join("|")}))`] : []),
    // Rupees, and the common currencies (the owner, 30 Oct 2026): a symbol or a code before the number,
    // or a code after it ("USD 500", "500 AED"); codes only in capitals, so words stay words.
    String.raw`(?<amount>(?:₹|\bRs\.?|\b(?:US|A|C|S)\$|\$|€|£|¥|\b(?:${CODES})\b)\s?\d(?:[\d,]*\d)?(?:\.\d+)?(?:\s?(?:${SIZES})\b)?|\b\d(?:[\d,]*\d)?(?:\.\d+)?(?:\s?(?:${SIZES}))?\s?(?:${CODES})\b)`,
    String.raw`(?<date>\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b|\b\d{1,2}(?:st|nd|rd|th)?\s(?:${MONTHS})\.?(?:\s\d{4})?\b)`,
  ];
  return new RegExp(parts.join("|"), "g");
}

export function parseInline(text: string, people: string[] = []): Inline[] {
  const out: Inline[] = [];
  const re = inlineRe(people);
  let at = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > at) out.push({ t: "text", v: text.slice(at, m.index) });
    const g = m.groups!;
    if (g.b) out.push({ t: "b", c: parseInline(g.b.slice(2, -2), people) });
    else if (g.u) out.push({ t: "u", c: parseInline(g.u.slice(2, -2), people) });
    else if (g.i) out.push({ t: "i", c: parseInline(g.i.slice(1, -1), people) });
    else if (g.link) {
      // Sentence punctuation after an address isn't part of it.
      const url = g.link.replace(/[.,;:!?)\]]+$/, "");
      out.push({ t: "link", v: url });
      if (url.length < g.link.length) out.push({ t: "text", v: g.link.slice(url.length) });
    } else if (g.mention) out.push({ t: "mention", v: g.mention });
    else if (g.amount) out.push({ t: "amount", v: g.amount });
    else if (g.date) out.push({ t: "date", v: g.date });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ t: "text", v: text.slice(at) });
  return out;
}

const BULLET = /^\s*(?:[-•*])\s+(.*)$/;
const NUMBER = /^\s*\d{1,3}[.)]\s+(.*)$/;
const TODO = /^\s*\[( |x|X)?\]\s+(.*)$/;

export function parseBlocks(text: string, people: string[] = []): Block[] {
  const blocks: Block[] = [];
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    const todo = line.match(TODO);
    const bullet = todo ? null : line.match(BULLET);
    const number = todo || bullet ? null : line.match(NUMBER);
    const last = blocks[blocks.length - 1];
    if (todo) blocks.push({ t: "todo", done: todo[1] === "x" || todo[1] === "X", c: parseInline(todo[2], people) });
    else if (bullet || number) {
      const kind = bullet ? "ul" : "ol";
      const item = parseInline((bullet ?? number)![1], people);
      if (last && last.t === kind) last.items.push(item);
      else blocks.push({ t: kind, items: [item] });
    } else if (line.trim() === "") blocks.push({ t: "p", c: [] });
    else blocks.push({ t: "p", c: parseInline(line, people) });
  }
  // Blank lines only space the paragraphs: one at most between two blocks, none at the ends.
  const kept: Block[] = [];
  for (const b of blocks) {
    const blank = b.t === "p" && !b.c.length;
    const prev = kept[kept.length - 1];
    if (blank && (!prev || (prev.t === "p" && !prev.c.length))) continue;
    kept.push(b);
  }
  while (kept.length && kept[kept.length - 1].t === "p" && !(kept[kept.length - 1] as { c: Inline[] }).c.length) kept.pop();
  return kept;
}

// The same text with the marks taken off, for places that can't show them: the PDF and text exports and
// the email. Lists keep a leading dot or their number; a step keeps its box.
export function plainOf(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => {
      const todo = line.match(TODO);
      const bullet = todo ? null : line.match(BULLET);
      const rest = todo ? `${todo[1] && todo[1] !== " " ? "[x]" : "[ ]"} ${todo[2]}` : bullet ? `• ${bullet[1]}` : line;
      return rest
        .replace(/\*\*(?=\S)([\s\S]+?)(?<=\S)\*\*(?!\*)/g, "$1")
        .replace(/__(?=\S)([\s\S]+?)(?<=\S)__/g, "$1")
        .replace(/(?<![*\w])\*(?![\s*])([^*\n]+?)(?<![\s*])\*(?![*\w])/g, "$1");
    })
    .join("\n");
}

// Lines that are steps ("[ ] call the bank"): taken out of the description, to become checklist items.
// Ticked ones ("[x]") are left where they are.
export function takeSteps(text: string): { text: string; steps: string[] } {
  const steps: string[] = [];
  const kept: string[] = [];
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    const m = line.match(/^\s*\[ ?\]\s+(\S.*)$/);
    if (m) steps.push(m[1].trim().slice(0, 200));
    else kept.push(line);
  }
  return { text: steps.length ? kept.join("\n").trim() : text, steps: steps.slice(0, 50) };
}
