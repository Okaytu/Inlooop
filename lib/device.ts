// A sign-in's browser in plain words, from the user agent Supabase kept for it: "Chrome on Mac", "Safari
// on iPhone". Order matters: most browsers also say Safari (and Chrome's relatives Chrome), and iPhones
// say "like Mac OS X", Android "Linux". Safari on an iPad says Mac, as it asks for the desktop site.
// Checked: node design/sessions/device-check.ts
const BROWSERS: [RegExp, string][] = [
  [/Edg(e|A|iOS)?\//, "Edge"],
  [/SamsungBrowser\//, "Samsung Internet"],
  [/OPR\/|Opera/, "Opera"],
  [/Firefox\/|FxiOS\//, "Firefox"],
  [/Chrome\/|CriOS\//, "Chrome"],
  [/Safari\//, "Safari"],
];
const SYSTEMS: [RegExp, string][] = [
  [/iPhone|iPod/, "iPhone"],
  [/iPad/, "iPad"],
  [/Android/, "Android"],
  [/Windows/, "Windows"],
  [/CrOS/, "Chromebook"],
  [/Macintosh|Mac OS X/, "Mac"],
  [/Linux/, "Linux"],
];

const pick = (list: [RegExp, string][], ua: string) => list.find(([re]) => re.test(ua))?.[1];

export function deviceName(userAgent: string | null | undefined) {
  const ua = userAgent ?? "";
  const browser = pick(BROWSERS, ua);
  const system = pick(SYSTEMS, ua);
  return browser && system ? `${browser} on ${system}` : (browser ?? system ?? "Unknown device");
}
