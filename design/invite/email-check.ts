// Checks lib/inviteEmail.ts: what people type (names, the note) can't break out of the email, and both
// parts carry the link. Writes the email to OUT, if given, to look at. node design/invite/email-check.ts
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { inviteEmail } from "../../lib/inviteEmail.ts";

const letter = {
  name: "Kavya<script>alert(1)</script> Menon",
  email: "kavya@company.com",
  inviter: { name: "Nit Gami" },
  manager: { name: "Parth" },
  layer: "Lower management",
  company: null,
  note: "Welcome aboard, Kavya!\nYour first tasks are waiting for you. <b>hi</b> \"quoted\" & done",
  link: "https://inloop-beta.vercel.app/auth/confirm?token_hash=abc&type=invite",
  hours: 24,
};
const e = inviteEmail(letter);
assert.equal(e.subject, "Nit Gami invited you to Inlooop");
assert.equal(e.fromName, "Nit Gami via Inlooop");
assert.ok(!e.html.includes("<script>") && !e.html.includes("<b>hi</b>"), "typed text is escaped");
assert.ok(e.html.includes("Kavya&#60;script&#62;"), "and still shown");
assert.ok(e.html.includes("token_hash=abc&#38;type=invite"), "the link, escaped for HTML");
assert.ok(e.text.includes(letter.link) && e.text.includes("Reports to: Parth"), "the plain part has the link and the details");
assert.ok(!inviteEmail({ ...letter, note: null, manager: null, layer: null }).html.includes("Reports to"), "no manager, no row");
assert.ok(!e.html.includes("<img") && !("inline" in e), "no pictures at all: none can arrive as an attachment");
assert.ok(e.html.includes('href="mailto:kavya@company.com" style="color:#393939;text-decoration:none"'), "their address can’t turn into a blue link");
if (process.env.OUT) writeFileSync(process.env.OUT, inviteEmail({ ...letter, name: "Kavya Menon", note: "Welcome aboard, Kavya! Your first tasks are waiting for you." }).html);
console.log("invite email: ok");
