// The password code email (the owner, 29 Oct 2026): from Inlooop, never from Supabase, and a 6-digit code
// to type in the app instead of a link to open. The same card as the invite (lib/inviteEmail.ts): tables
// and inline styles, no pictures, Inlooop's colours only, 520px on a computer, the phone's width on a phone.
//   reset   Forgot password, on the sign-in page
//   change  Profile › Password, after the current password
// Check: node design/password/email-check.ts
export type CodeLetter = { kind: "reset" | "change"; name: string; code: string; minutes: number };

export const CODE_MINUTES = 10;
// What the app says when a typed code doesn't do (lib/data/admin.ts, savePasswordWithCode).
export const CODE_SAYS: Record<"wrong" | "tries" | "day" | "expired" | "none", string> = {
  wrong: "That code isn’t right. Check the email and type it again.",
  tries: "That’s 5 wrong tries. Send a new code.",
  day: "That’s too many wrong codes today. Try again tomorrow, or ask your manager to help.",
  expired: "That code has run out: they last 10 minutes. Send a new one.",
  none: "That code isn’t right. Check the email and type it again.", // nothing waiting: said as a wrong one
};

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const first = (s: string) => s.trim().split(/\s+/)[0] ?? s;
const FONT = "Urbanist, 'Helvetica Neue', Helvetica, Arial, sans-serif";

export function codeEmail(l: CodeLetter) {
  const reset = l.kind === "reset";
  const spaced = `${l.code.slice(0, 3)} ${l.code.slice(3)}`; // 482 913: easier to read and to type
  const subject = `${l.code} is your Inlooop code`;
  const hi = reset ? "Your code to reset your password" : "Your code to change your password";
  const where = reset ? "on the sign-in page" : "in Profile › Password";
  const preheader = `Type ${spaced} ${where}. It works for ${l.minutes} minutes.`;
  const notYou = reset
    ? "Didn’t ask for this? Ignore this email: your password stays as it is. Someone may have typed your email by mistake."
    : "Didn’t ask for this? Someone who knows your password may be trying to change it. Sign in and change it yourself, or tell your manager.";

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light">
<meta name="format-detection" content="telephone=no,date=no,address=no,email=no">
<title>${esc(subject)}</title>
<link href="https://fonts.googleapis.com/css2?family=Urbanist:wght@400;500&amp;display=swap" rel="stylesheet">
<style>a[x-apple-data-detectors]{color:inherit!important;text-decoration:none!important;font:inherit!important}@media (max-width:560px){.outer{padding:18px 12px!important}.top{padding:22px 18px!important;border-radius:24px 24px 0 0!important}.body{padding:18px!important;border-radius:0 0 24px 24px!important}.hi{font-size:22px!important}.brand{font-size:17px!important}.code{font-size:30px!important}}</style>
</head>
<body style="margin:0;padding:0;background:#F7F6F2;font-family:${FONT};color:#393939">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#F7F6F2">
<tr><td align="center" class="outer" style="padding:36px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px;font-family:${FONT}">

<tr><td class="top" style="background:#393939;border-radius:28px 28px 0 0;padding:32px 34px 30px">
  <div class="brand" style="font-size:20px;font-weight:500;color:#FFFFFF">Inlooop</div>
  <div class="hi" style="font-size:28px;font-weight:500;line-height:1.2;color:#FFFFFF;padding:18px 0 0">${esc(hi)}</div>
</td></tr>

<tr><td class="body" style="background:#FFFFFF;border-radius:0 0 28px 28px;padding:28px 34px 30px">
  <div style="font-size:15px;line-height:1.55;color:#393939;padding-bottom:18px">Hi ${esc(first(l.name))}, type this code ${esc(where)}:</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
    <td class="code" align="center" style="background:#F1EFE8;border-radius:18px;padding:18px 16px;font-size:36px;font-weight:500;letter-spacing:6px;color:#393939;font-variant-numeric:tabular-nums">${esc(spaced)}</td>
  </tr></table>
  <div style="font-size:13px;line-height:1.5;color:#5F5E5A;padding-top:18px">It works for ${l.minutes} minutes, once. Inlooop never asks for this code by phone, chat or email.</div>
</td></tr>

<tr><td style="padding:18px 8px 0;font-size:12px;line-height:1.55;color:#5F5E5A;text-align:center">${esc(notYou)}</td></tr>

</table>
</td></tr>
</table>
</body></html>`;

  const text = [
    `Hi ${first(l.name)},`,
    "",
    `${hi}. Type this code ${where}:`,
    "",
    `    ${spaced}`,
    "",
    `It works for ${l.minutes} minutes, once. Inlooop never asks for this code by phone, chat or email.`,
    "",
    notYou,
  ].join("\n");

  return { subject, html, text, fromName: "Inlooop" };
}
