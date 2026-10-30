// The browser safety headers (H009), on whatever is deployed. Exits 1 and names what is missing.
//   node design/qa/check-headers.mjs [base-url]      (default: QA_BASE, else the beta site)
const BASE = (process.argv[2] ?? process.env.QA_BASE ?? "https://app.inlooop.com").replace(/\/$/, "");

const wanted = [
  ["content-security-policy", (v) => v?.includes("frame-ancestors 'none'"), "Content-Security-Policy: frame-ancestors 'none'"],
  ["x-content-type-options", (v) => v?.includes("nosniff"), "X-Content-Type-Options: nosniff"],
  ["referrer-policy", (v) => Boolean(v), "a Referrer-Policy"],
  ["permissions-policy", (v) => Boolean(v), "a Permissions-Policy"],
  ["x-powered-by", (v) => v === null, "no X-Powered-By"],
];

const missing = [];
for (const path of ["/login", "/sw.js"]) {
  const res = await fetch(BASE + path, { redirect: "manual" });
  for (const [key, ok, label] of wanted) {
    if (!ok(res.headers.get(key))) missing.push(`${path} — ${label} (got ${res.headers.get(key) ?? "nothing"})`);
  }
}

if (missing.length) {
  console.error(`Missing safety headers on ${BASE}:`);
  for (const line of missing) console.error("  " + line);
  process.exit(1);
}
console.log(`Safety headers in place on ${BASE} (/login, /sw.js).`);
