// The description's marks (lib/richtext.ts), checked: node design/richtext/richtext-check.ts
import assert from "node:assert/strict";
import { parseBlocks, parseInline, plainOf, takeSteps } from "../../lib/richtext.ts";

const kinds = (t: string, people: string[] = []) => parseInline(t, people).map((n) => n.t);
// Marks
assert.deepEqual(kinds("a **bold** and *italic* and __under__ end"), ["text", "b", "text", "i", "text", "u", "text"]);
assert.deepEqual(parseInline("**bold *and italic***")[0], { t: "b", c: [{ t: "text", v: "bold " }, { t: "i", c: [{ t: "text", v: "and italic" }] }] });
// A lone star, a star in a sum or a list marker isn't a mark
assert.deepEqual(kinds("2 * 3 = 6 and 4*5"), ["text"]);
assert.deepEqual(kinds("**  not bold  **"), ["text"]);
// Links lose the punctuation after them
const link = parseInline("see https://avantifeeds.com/a/FY-26.pdf, thanks");
assert.deepEqual(link.slice(0, 2), [{ t: "text", v: "see " }, { t: "link", v: "https://avantifeeds.com/a/FY-26.pdf" }]);
assert.equal(link.slice(2).map((n) => (n as { v: string }).v).join(""), ", thanks");
// Amounts and dates
const m = parseInline("Pay ₹12,40,000 by 30 Oct or Rs. 4,80,000 on 27/10/2026, thanks");
assert.deepEqual(m.filter((n) => n.t === "amount" || n.t === "date").map((n) => (n as { v: string }).v), ["₹12,40,000", "30 Oct", "Rs. 4,80,000", "27/10/2026"]);
assert.deepEqual(kinds("version 3 of 12 items"), ["text"], "plain numbers are left alone");
// Other currencies: a symbol or a code before, a code after; codes in capitals only
const money = parseInline("Budget $5,000 or US$4.5k, €200, £1,000, ¥30000, AED 750, 2.5k USD, 900 SGD and $1.2m; the usd tab and 12 aud stay text");
assert.deepEqual(money.filter((n) => n.t === "amount").map((n) => (n as { v: string }).v),
  ["$5,000", "US$4.5k", "€200", "£1,000", "¥30000", "AED 750", "2.5k USD", "900 SGD", "$1.2m"]);
assert.deepEqual(kinds("Paid Rs 500 and ₹2 crore"), ["text", "amount", "text", "amount"], "rupees as before");
// Mentions: only people given, longest name first
assert.deepEqual(parseInline("ask @Anil Sharma and @Nobody", ["Anil", "Anil Sharma"]).filter((n) => n.t === "mention"), [{ t: "mention", v: "@Anil Sharma" }]);
// Blocks
const b = parseBlocks("Intro\n- one\n- **two**\n\n1. first\n2. second\n[ ] call the bank\n[x] done thing\n\n\nEnd");
assert.deepEqual(b.map((x) => x.t), ["p", "ul", "p", "ol", "todo", "todo", "p", "p"]);
assert.equal((b[1] as { items: unknown[] }).items.length, 2);
assert.equal((b[5] as { done: boolean }).done, true);
// Plain text for exports and emails
assert.equal(plainOf("**Pay** *now* __please__\n- a\n[ ] b\n[x] c"), "Pay now please\n• a\n[ ] b\n[x] c");
// Steps leave the description and become checklist items
assert.deepEqual(takeSteps("Do these:\n[ ] call the bank\n[ ]  send the sheet\n[x] already done\n- keep"), { text: "Do these:\n[x] already done\n- keep", steps: ["call the bank", "send the sheet"] });
assert.deepEqual(takeSteps("no steps here"), { text: "no steps here", steps: [] });
console.log("richtext: all checks passed");
