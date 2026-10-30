// The invite email: design A3, the card with a dark top (owner's pick, 18 Oct 2026; the canvas is kept in
// design/invite/canvas/CardDark.dc.html). Email apps ignore most of the web, so it's tables and inline
// styles, no overflow tricks (each half of the card rounds its own corners), and no pictures at all
// (owner, 18 Oct: a picture can arrive as an attachment, so the brand is the word "Inlooop").
// One fluid column: 520px on a computer, the phone's width on a phone, where the sign-in row drops
// out as in the phone mock, with the intro line. Only Inlooop's colours.
// Check: node design/invite/email-check.ts
export type InviteLetter = {
  name: string; // the person invited
  email: string;
  inviter: { name: string };
  manager: { name: string } | null;
  layer: string | null; // null: placed later
  company: string | null; // COMPANY_NAME, when set
  note: string | null; // the inviter's own words
  link: string; // sets their password; works once
  hours: number; // how long the link works
};
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const first = (s: string) => s.trim().split(/\s+/)[0] ?? s;
const FONT = "Urbanist, 'Helvetica Neue', Helvetica, Arial, sans-serif";

export function inviteEmail(l: InviteLetter) {
  const who = l.inviter.name;
  const subject = `${who} invited you to Inlooop`;
  const where = l.company ? `${l.company}’s Inlooop` : "Inlooop";
  const preheader = `Set your password to join ${where}. The link works once, within ${l.hours} hours.`;
  const row = (label: string, value: string, cls = "") =>
    `<tr${cls}><td class="lab" valign="top" style="width:120px;padding:0 0 10px;font-size:15px;color:#5F5E5A">${label}</td><td valign="top" style="padding:0 0 10px;font-size:15px;color:#393939">${value}</td></tr>`;
  const rows = [
    l.layer ? row("Your layer", esc(l.layer)) : "",
    l.manager ? row("Reports to", esc(l.manager.name)) : "",
    row("Sign in as", `<a href="mailto:${esc(l.email)}" style="color:#393939;text-decoration:none">${esc(l.email)}</a>`, ' class="wide"'),
  ].join("");

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light">
<meta name="format-detection" content="telephone=no,date=no,address=no,email=no">
<title>${esc(subject)}</title>
<link href="https://fonts.googleapis.com/css2?family=Urbanist:wght@400;500&amp;display=swap" rel="stylesheet">
<style>a[x-apple-data-detectors]{color:inherit!important;text-decoration:none!important;font:inherit!important}@media (max-width:560px){.outer{padding:18px 12px!important}.top{padding:22px 18px!important;border-radius:24px 24px 0 0!important}.body{padding:18px!important;border-radius:0 0 24px 24px!important}.hi{font-size:22px!important;padding-bottom:0!important}.brand{font-size:17px!important}.wide{display:none!important}.lab{width:96px!important}}</style>
</head>
<body style="margin:0;padding:0;background:#F7F6F2;font-family:${FONT};color:#393939">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#F7F6F2">
<tr><td align="center" class="outer" style="padding:36px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px;font-family:${FONT}">

<tr><td class="top" style="background:#393939;border-radius:28px 28px 0 0;padding:32px 34px 30px">
  <div class="brand" style="font-size:20px;font-weight:500;color:#FFFFFF">Inlooop</div>
  <div class="hi" style="font-size:28px;font-weight:500;line-height:1.2;color:#FFFFFF;padding:18px 0 18px">${esc(first(l.name))}, you’re invited to Inlooop</div>
  <div class="wide" style="font-size:15px;line-height:1.55;color:#BAB8B0">${esc(who)} added you to ${esc(where)}, where the team gives out tasks, talks them through and shares files.</div>
</td></tr>

<tr><td class="body" style="background:#FFFFFF;border-radius:0 0 28px 28px;padding:28px 34px 30px">
${
  l.note
    ? `  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-bottom:20px"><tr>
    <td style="background:#F1EFE8;border-radius:18px;padding:12px 16px;font-size:15px;line-height:1.5;color:#393939">${esc(l.note).replace(/\n/g, "<br>")}<div style="font-size:13px;color:#5F5E5A;padding-top:6px">${esc(who)}</div></td>
  </tr></table>
`
    : ""
}  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-bottom:10px">${rows}</table>
  <a href="${esc(l.link)}" style="display:block;background:#393939;color:#FFFFFF;text-decoration:none;font-size:16px;font-weight:500;border-radius:999px;padding:15px 24px;text-align:center">Set your password</a>
  <div style="font-size:13px;line-height:1.5;color:#5F5E5A;padding-top:20px">The link works once, within ${l.hours} hours. If it runs out, ask ${esc(first(who))} for a new one.</div>
</td></tr>

<tr><td style="padding:18px 8px 0;font-size:12px;line-height:1.55;color:#5F5E5A;text-align:center">
  Button not working? Copy this into your browser:<br><a href="${esc(l.link)}" style="color:#393939;word-break:break-all">${esc(l.link)}</a><br><br>
  You’re getting this because ${esc(who)} added you to ${esc(where)}. Not expecting it? Ignore this email.
</td></tr>

</table>
</td></tr>
</table>
</body></html>`;

  const text = [
    `Hi ${first(l.name)},`,
    "",
    `${who} added you to ${where}, where the team gives out tasks, talks them through and shares files.`,
    "",
    ...(l.layer ? [`  Your layer: ${l.layer}`] : []),
    ...(l.manager ? [`  Reports to: ${l.manager.name}`] : []),
    `  Sign in as: ${l.email}`,
    ...(l.note ? ["", `"${l.note}"`, `  ${who}`] : []),
    "",
    `Set your password (works once, within ${l.hours} hours; if it runs out, ask ${first(who)} for a new one):`,
    l.link,
    "",
    `You're getting this because ${who} added you to ${where}. Not expecting it? Ignore this email.`,
  ].join("\n");

  return { subject, html, text, fromName: `${who} via Inlooop` };
}
