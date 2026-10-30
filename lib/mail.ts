// Sending one email over SMTP with Node's own sockets (no package). Gmail today (smtp.gmail.com, port
// 465, an app password); Resend or Amazon SES once the company's domain is set up. All three speak
// SMTP over TLS on 465, so moving is a change of settings (.env.example), not of code.
// Check: node design/invite/mail-check.ts (a pretend mail server, the whole conversation).
import { randomBytes } from "node:crypto";
import { connect as tlsConnect } from "node:tls";
import type { Duplex } from "node:stream";

export type Mail = { to: string; fromName: string; subject: string; text: string; html: string; replyTo?: string };
export type MailServer = { host: string; port: number; user: string; pass: string; from: string };

// Our mail server from the environment; null until it's set (then invites fall back to links).
export function ourMailServer(): MailServer | null {
  const { SMTP_HOST: host, SMTP_PORT: port, SMTP_USER: user, SMTP_PASS: pass, MAIL_FROM: from } = process.env;
  return host && user && pass && from ? { host, port: Number(port) || 465, user, pass: pass.replace(/\s/g, ""), from } : null;
}

const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ").trim();
// A header value that may hold any language: RFC 2047's base64 form.
const word = (s: string) => `=?UTF-8?B?${Buffer.from(oneLine(s)).toString("base64")}?=`;
const base64Lines = (s: string) => Buffer.from(s).toString("base64").replace(/.{1,76}/g, "$&\r\n");

// The message itself. Both parts are base64, so no line can start with a lone "." (which would end
// the message early) and no line runs too long.
export function message(mail: Mail, from: string, now = new Date()) {
  const boundary = `inloop-${randomBytes(12).toString("hex")}`;
  const domain = from.split("@")[1] ?? "inloop";
  // The text and HTML versions.
  const body = [
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    base64Lines(mail.text),
    `--${boundary}`,
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    base64Lines(mail.html),
    `--${boundary}--`,
  ];
  return [
    `From: ${word(mail.fromName)} <${oneLine(from)}>`,
    `To: <${oneLine(mail.to)}>`,
    ...(mail.replyTo ? [`Reply-To: <${oneLine(mail.replyTo)}>`] : []),
    `Subject: ${word(mail.subject)}`,
    `Date: ${now.toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${randomBytes(16).toString("hex")}@${domain}>`,
    "MIME-Version: 1.0",
    ...body,
    "",
  ].join("\r\n");
}

// One email: greeting, EHLO, AUTH PLAIN, MAIL FROM, RCPT TO, DATA, QUIT. Throws with the server's
// own words when it refuses. open: the socket, for the check (a plain one to a pretend server).
export async function sendMail(mail: Mail, server: MailServer, open: (s: MailServer) => Duplex = (s) => tlsConnect({ host: s.host, port: s.port, servername: s.host })) {
  if (/[\r\n<>]/.test(mail.to) || !/^\S+@\S+\.\S+$/.test(mail.to)) throw new Error("That email address can't be used.");
  const socket = open(server);
  socket.setEncoding("utf8");
  let buffer = "";
  const waiting: ((line: string) => void)[] = [];
  const failed = new Promise<never>((_, reject) => {
    socket.on("error", reject);
    socket.on("close", () => reject(new Error("The mail server closed the connection.")));
    setTimeout(() => reject(new Error("The mail server didn't answer in time.")), 20_000).unref();
  });
  failed.catch(() => {}); // read where it's raced below
  socket.on("data", (chunk: string) => {
    buffer += chunk;
    // A reply ends on a line whose code is followed by a space ("250 OK"; "250-…" lines continue it).
    let end;
    while ((end = buffer.search(/^\d{3} .*\r\n/m)) !== -1) {
      const close = buffer.indexOf("\r\n", end) + 2;
      const reply = buffer.slice(0, close);
      buffer = buffer.slice(close);
      waiting.shift()?.(reply);
    }
  });
  const reply = () => Promise.race([new Promise<string>((resolve) => waiting.push(resolve)), failed]);
  async function say(line: string | null, ok: number[]) {
    const answer = reply();
    if (line !== null) socket.write(`${line}\r\n`);
    const text = await answer;
    const code = Number(text.match(/(\d{3}) [^\r\n]*\r\n$/)?.[1]); // the reply's last line
    if (!ok.includes(code)) throw new Error(`The mail server refused it: ${oneLine(text).slice(0, 200)}`);
  }
  try {
    await say(null, [220]);
    await say("EHLO inloop", [250]);
    await say(`AUTH PLAIN ${Buffer.from(`\0${server.user}\0${server.pass}`).toString("base64")}`, [235]);
    await say(`MAIL FROM:<${server.from}>`, [250]);
    await say(`RCPT TO:<${mail.to}>`, [250, 251]);
    await say("DATA", [354]);
    await say(`${message(mail, server.from)}\r\n.`, [250]);
    await say("QUIT", [221]).catch(() => {}); // sent already; a server that hangs up first is fine
  } finally {
    socket.destroy();
  }
}
