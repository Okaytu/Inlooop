// Checks lib/webpush.ts: encryption against RFC 8291's worked example (Section 5 and Appendix A),
// and that a VAPID header verifies with its own public key. node design/push/webpush-check.ts
import assert from "node:assert/strict";
import { createECDH, createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { encrypt, vapidHeader } from "../../lib/webpush.ts";

const clean = (s: string) => s.replace(/\s/g, "");
const server = createECDH("prime256v1");
server.setPrivateKey(Buffer.from("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", "base64url"));
const body = encrypt(
  "When I grow up, I want to be a watermelon",
  { p256dh: clean("BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcx aOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4"), auth: "BTBZMqHH6r4Tts7J_aSIgg" },
  Buffer.from("DGv6ra1nlYgDCS1FRnbzlw", "base64url"),
  server,
);
// Section 5's message, as sent to the push service.
const expected = clean(`DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml
  mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT
  pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN`);
assert.equal(body.toString("base64url"), expected, "RFC 8291 example");

// A fresh key pair, as the app keeps it: public = the uncompressed point, private = d, both base64url.
const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const jwk = privateKey.export({ format: "jwk" });
const publicKey = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]).toString("base64url");
const header = vapidHeader("https://fcm.googleapis.com/fcm/send/abc", { publicKey, privateKey: jwk.d!, subject: "https://inloop.example" });
const [, jwt, k] = header.match(/^vapid t=([^,]+), k=(.+)$/)!;
assert.equal(k, publicKey);
const [h, c, s] = jwt.split(".");
const claims = JSON.parse(Buffer.from(c, "base64url").toString());
assert.equal(claims.aud, "https://fcm.googleapis.com");
assert.equal(claims.sub, "https://inloop.example");
assert.ok(claims.exp > Date.now() / 1000 && claims.exp <= Date.now() / 1000 + 24 * 3600, "exp within 24 h (the push services' limit)");
const pub = createPublicKey({ key: { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y }, format: "jwk" });
assert.ok(verify("sha256", Buffer.from(`${h}.${c}`), { key: pub, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url")), "ES256 signature");
console.log("webpush: ok");
