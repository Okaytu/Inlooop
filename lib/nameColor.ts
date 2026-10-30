// Sender names in group chats, each in a colour of its own: taken from the person's profile photo
// (the most common strong colour in it) or, with no photo or a black-and-white one, from their id.
// The owner allowed colours outside the design tokens for these names only (17 Oct). Readability
// wins: the hue stays, but it is saturated and darkened (Day) or lightened (Night) until the name
// reads at 4.5:1 on a bubble. Each name is a light-dark() pair, so it follows the page's
// color-scheme (globals.css sets it per appearance) live; a browser without light-dark() keeps the
// grey the name has without a colour.
// Check: node -e 'import("./lib/nameColor.ts").then(({readable:r,contrast:c,NIGHT_BUBBLE:n})=>{for(const x of [[250,235,140],[255,255,255],[30,200,255],[0,0,0],[20,60,20]])if(c(r(x))<4.5||c(r(x,true),n)<4.5)throw x;console.log("ok")})'
type RGB = [number, number, number];

// A little darker than any Day bubble (white over the panel), and a little lighter than any Night
// one (#3a3936, the Night line), so the 4.5:1 holds on all of them.
const BUBBLE: RGB = [242, 242, 242];
export const NIGHT_BUBBLE: RGB = [58, 57, 54];

const luminance = (rgb: RGB) => {
  const [r, g, b] = rgb.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

// WCAG's contrast ratio, 1 to 21.
export function contrast(a: RGB, b: RGB = BUBBLE) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// Hue 0–360, saturation and lightness 0–1.
function toHsl([r, g, b]: RGB): RGB {
  [r, g, b] = [r / 255, g / 255, b / 255];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (!d) return [0, 0, l];
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, d / (1 - Math.abs(2 * l - 1)), l];
}

function fromHsl([h, s, l]: RGB): RGB {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return Math.round((l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255);
  };
  return [f(0), f(8), f(4)];
}

// The same hue, made strong enough to tell apart and dark (or, at night, light) enough to read.
// on: Day's or Night's bubble, or the colour the name really sits on: lightened on a dark one, darkened
// on a light one.
export function readable(rgb: RGB, on: boolean | RGB = false): RGB {
  const [h, s0, l0] = toHsl(rgb);
  const s = Math.max(s0, 0.6);
  const bg = on === true ? NIGHT_BUBBLE : on === false ? BUBBLE : on;
  const night = luminance(bg) < 0.18; // about where black and white text read alike
  let l = l0;
  let out = fromHsl([h, s, l]);
  const step = night ? 0.01 : -0.01;
  while (contrast(out, bg) < 4.5 && (night ? l < 1 : l > 0)) out = fromHsl([h, s, (l = Math.min(1, Math.max(0, l + step)))]);
  return out;
}

// No photo: a hue from the id, spread round the wheel by the golden angle.
function fromId(id: string): RGB {
  let n = 0;
  for (const c of id) n = (n * 31 + c.charCodeAt(0)) >>> 0;
  return fromHsl([(n * 137.508) % 360, 0.65, 0.45]);
}

// The photo drawn at 24px; its strong pixels (not grey, not near black or white) sorted into twelve
// hue slices, and the fullest slice averaged. Null when there are too few: a black-and-white photo.
async function fromPhoto(url: string): Promise<RGB | null> {
  const img = new Image();
  img.crossOrigin = "anonymous"; // the avatars bucket is public and allows it; without it the canvas can't be read
  img.src = url;
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 24;
  const g = canvas.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(img, 0, 0, 24, 24);
  const px = g.getImageData(0, 0, 24, 24).data;
  const slices = new Map<number, { n: number; rgb: RGB }>();
  let strong = 0;
  for (let i = 0; i < px.length; i += 4) {
    const rgb: RGB = [px[i], px[i + 1], px[i + 2]];
    const [h, s, l] = toHsl(rgb);
    if (px[i + 3] < 128 || s < 0.25 || l < 0.12 || l > 0.9) continue;
    strong++;
    const slice = slices.get(Math.round(h / 30) % 12) ?? { n: 0, rgb: [0, 0, 0] };
    slice.n++;
    rgb.forEach((v, j) => (slice.rgb[j] += v));
    slices.set(Math.round(h / 30) % 12, slice);
  }
  if (strong < 24 * 24 * 0.08) return null;
  const top = [...slices.values()].sort((a, b) => b.n - a.n)[0];
  return top.rgb.map((v) => v / top.n) as RGB;
}

const rgb = ([r, g, b]: RGB) => `rgb(${r} ${g} ${b})`;
// One colour on one background, or a light-dark() pair: Day's and Night's bubbles, or the two given.
const css = (c: RGB, on: RGB[] = []) =>
  on.length === 1 ? rgb(readable(c, on[0])) : `light-dark(${rgb(readable(c, on[0] ?? false))}, ${rgb(readable(c, on[1] ?? true))})`;

// Worked out once per photo on each device: kept here for this visit and in localStorage after.
// ponytail: one small entry per photo ever seen, never pruned; clear old ones if that ever matters.
const KEY = "inloop-name-colours-3"; // -3: the photo's own colour, shaded for the bubble (-2 held light-dark pairs)
const known = new Map<string, RGB>();
const working = new Map<string, Promise<RGB>>();
let loaded = false;
const saved = (): Record<string, RGB> => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}");
  } catch {
    return {};
  }
};

// The colour straight away when it's known: always for someone without a photo. on: what the name
// sits on (see css above).
export function knownColor(p: { id: string; avatar_url?: string | null }, on?: RGB[]) {
  if (!p.avatar_url) return css(fromId(p.id), on);
  if (!loaded) {
    loaded = true;
    for (const [url, colour] of Object.entries(saved())) known.set(url, colour);
  }
  const colour = known.get(p.avatar_url);
  return colour ? css(colour, on) : null;
}

// Reads the photo the first time. A photo that won't load or can't be read gets the id's colour
// for this visit, and another try next time.
export function photoColor(id: string, url: string, on?: RGB[]) {
  const job =
    working.get(url) ??
    fromPhoto(url).then(
      (rgb) => {
        const colour = rgb ?? fromId(id);
        try {
          localStorage.setItem(KEY, JSON.stringify({ ...saved(), [url]: colour }));
        } catch {
          // storage full or blocked: worked out again next visit
        }
        return colour;
      },
      () => fromId(id),
    );
  working.set(url, job);
  return job.then((colour) => {
    known.set(url, colour);
    return css(colour, on);
  });
}
