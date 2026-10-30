// Sending one web push, with Node's own crypto (no package): the message is encrypted for the
// device (RFC 8291, aes128gcm) and signed with our VAPID key (RFC 8292), so the browser's push
// service knows it's from us and can't read it.
// Check: node design/push/webpush-check.ts (RFC 8291's worked example, and a signature round trip).
import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign, type ECDH } from "node:crypto";

export type Device = { endpoint: string; p256dh: string; auth: string };
export type Vapid = { publicKey: string; privateKey: string; subject: string }; // base64url; subject: mailto: or https:

const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const bytes = (s: string) => Buffer.from(s, "base64url");
const hkdf = (ikm: Uint8Array, salt: Uint8Array, info: string | Uint8Array, length: number) =>
  Buffer.from(hkdfSync("sha256", ikm, salt, typeof info === "string" ? Buffer.from(info) : info, length));

// Our VAPID keys from the environment (.env.example); null until they're set.
export function ourVapid(): Vapid | null {
  const v = { publicKey: process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? "", privateKey: process.env.VAPID_PRIVATE_KEY ?? "", subject: process.env.VAPID_SUBJECT ?? "" };
  return v.publicKey && v.privateKey && v.subject ? v : null;
}

// The body a push service delivers to the device: header (salt, record size, our one-off public
// key), then the text and its 0x02 end mark, encrypted in one record. salt and server are for the
// check only.
export function encrypt(text: string, device: Pick<Device, "p256dh" | "auth">, salt = randomBytes(16), server?: ECDH) {
  const ecdh = server ?? createECDH("prime256v1");
  if (!server) ecdh.generateKeys();
  const ua = bytes(device.p256dh);
  const as = ecdh.getPublicKey();
  const ikm = hkdf(ecdh.computeSecret(ua), bytes(device.auth), Buffer.concat([Buffer.from("WebPush: info\0"), ua, as]), 32);
  const cipher = createCipheriv("aes-128-gcm", hkdf(ikm, salt, "Content-Encoding: aes128gcm\0", 16), hkdf(ikm, salt, "Content-Encoding: nonce\0", 12));
  const sealed = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header);
  header.writeUInt32BE(4096, 16);
  header[20] = as.length;
  return Buffer.concat([header, as, sealed]);
}

// "vapid t=…, k=…": a JWT for the push service's origin, good for 12 hours, signed ES256.
export function vapidHeader(endpoint: string, vapid: Vapid, now = Date.now()) {
  const pub = bytes(vapid.publicKey);
  const key = createPrivateKey({
    key: { kty: "EC", crv: "P-256", d: vapid.privateKey, x: b64(pub.subarray(1, 33)), y: b64(pub.subarray(33, 65)) },
    format: "jwk",
  });
  const part = (o: object) => b64(Buffer.from(JSON.stringify(o)));
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: vapid.subject })}`;
  const signature = sign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${unsigned}.${b64(signature)}, k=${vapid.publicKey}`;
}

// The push service's answer: 201 sent; 404 or 410, the device is gone (forget it).
// topic: a newer push with the same one replaces this one while the device is offline (32 chars at most).
export function sendPush(device: Device, text: string, vapid: Vapid, topic?: string) {
  return fetch(device.endpoint, {
    method: "POST",
    headers: {
      Authorization: vapidHeader(device.endpoint, vapid),
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: "86400", // a device offline for longer gets it never: a day-old pop-up is noise
      Urgency: "high",
      ...(topic && { Topic: topic }),
    },
    body: encrypt(text, device),
    signal: AbortSignal.timeout(10_000),
  });
}
