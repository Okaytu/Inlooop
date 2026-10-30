// Checks lib/mail.ts against a pretend mail server on this machine: the conversation in order, the
// login, and a message whose parts decode back to what was sent; then a refusal surfacing the
// server's words. node design/invite/mail-check.ts
import assert from "node:assert/strict";
import { connect, createServer, type AddressInfo } from "node:net";
import { sendMail } from "../../lib/mail.ts";

function pretend(refuseRcpt = false) {
  const said: string[] = [];
  let data = "";
  const server = createServer((s) => {
    let inData = false;
    let buf = "";
    s.write("220 pretend.example ready\r\n");
    s.on("data", (chunk) => {
      buf += chunk.toString();
      if (inData) {
        const end = buf.indexOf("\r\n.\r\n");
        if (end === -1) return;
        data = buf.slice(0, end);
        buf = buf.slice(end + 5);
        inData = false;
        s.write("250 2.0.0 queued\r\n");
      }
      let nl;
      while (!inData && (nl = buf.indexOf("\r\n")) !== -1) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 2);
        said.push(line);
        if (line.startsWith("EHLO")) s.write("250-pretend.example\r\n250-AUTH PLAIN LOGIN\r\n250 SMTPUTF8\r\n");
        else if (line.startsWith("AUTH PLAIN")) s.write("235 2.7.0 Accepted\r\n");
        else if (line.startsWith("MAIL FROM")) s.write("250 2.1.0 OK\r\n");
        else if (line.startsWith("RCPT TO")) s.write(refuseRcpt ? "550-5.1.1 The email account that you tried to reach\r\n550 5.1.1 does not exist.\r\n" : "250 2.1.5 OK\r\n");
        else if (line === "DATA") { s.write("354 Go ahead\r\n"); inData = true; }
        else if (line === "QUIT") { s.write("221 2.0.0 Bye\r\n"); s.end(); }
      }
    });
  });
  return new Promise<{ port: number; said: string[]; data: () => string; close: () => void }>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve({ port: (server.address() as AddressInfo).port, said, data: () => data, close: () => server.close() })));
}

const mail = { to: "kavya@company.com", fromName: "Nit Gami via Inlooop", subject: "Nit Gami invited you to Inlooop · ✓", text: "Hi Kavya,\n.\nA line that starts with a dot.", html: "<p>Hi Kavya — welcome</p>" };
const p = await pretend();
await sendMail(mail, { host: "127.0.0.1", port: p.port, user: "team@gmail.com", pass: "abcd efgh ijkl mnop".replace(/\s/g, ""), from: "team@gmail.com" }, (s) => connect(s.port, s.host));
assert.deepEqual(p.said.map((l) => l.split(" ")[0]), ["EHLO", "AUTH", "MAIL", "RCPT", "DATA", "QUIT"]);
assert.equal(Buffer.from(p.said[1].split(" ")[2], "base64").toString(), "\0team@gmail.com\0abcdefghijklmnop", "AUTH PLAIN");
assert.equal(p.said[2], "MAIL FROM:<team@gmail.com>");
assert.equal(p.said[3], "RCPT TO:<kavya@company.com>");
const raw = p.data();
const subject = raw.match(/^Subject: =\?UTF-8\?B\?([^?]+)\?=/m)![1];
assert.equal(Buffer.from(subject, "base64").toString(), mail.subject, "subject in any language");
const boundary = raw.match(/boundary="([^"]+)"/)![1];
const parts = raw.split(`--${boundary}`).slice(1, -1).map((part) => {
  const [head, body] = part.split("\r\n\r\n");
  return { type: head.match(/Content-Type: ([^;]+)/)![1], body: Buffer.from(body.replace(/\s/g, ""), "base64").toString() };
});
assert.deepEqual(parts, [{ type: "text/plain", body: mail.text }, { type: "text/html", body: mail.html }]);
assert.ok(!/^\./m.test(raw), "no line starts with a dot");
assert.ok(raw.split("\r\n").every((l) => l.length <= 998), "no line too long");
p.close();

const q = await pretend(true);
await assert.rejects(
  sendMail(mail, { host: "127.0.0.1", port: q.port, user: "u", pass: "p", from: "team@gmail.com" }, (s) => connect(s.port, s.host)),
  /refused it: 550-5\.1\.1 The email account .* does not exist/,
);
q.close();

await assert.rejects(sendMail({ ...mail, to: "x@y.com\r\nRCPT TO:<z@z.com>" }, { host: "h", port: 1, user: "u", pass: "p", from: "f@g.com" }), /can't be used/);
console.log("mail: ok");
