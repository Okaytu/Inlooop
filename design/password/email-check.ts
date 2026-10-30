// The password code email (lib/codeEmail.ts): node design/password/email-check.ts
import assert from "node:assert/strict";
import { codeEmail } from "../../lib/codeEmail.ts";

const reset = codeEmail({ kind: "reset", name: "Kavita <Iyer>", code: "042913", minutes: 10 });
assert.equal(reset.fromName, "Inlooop", "the sender isn't Inlooop");
assert.equal(reset.subject, "042913 is your Inlooop code");
assert.ok(reset.html.includes(">042 913<") && reset.text.includes("042 913"), "the code isn't in both parts, spaced");
assert.ok(reset.html.includes("on the sign-in page") && reset.text.includes("for 10 minutes"));
assert.ok(!reset.html.includes("<Iyer>") && reset.html.includes("Hi Kavita"), "the name isn't escaped, or not the first name");
assert.ok(!/<a\s/.test(reset.html), "the email has a link to open");
const change = codeEmail({ kind: "change", name: "Anil", code: "100000", minutes: 10 });
assert.ok(change.html.includes("Profile › Password") && change.html.includes("Someone who knows your password"));
console.log("code email: all checks passed");
