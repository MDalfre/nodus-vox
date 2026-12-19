// One colour per person, the same on every computer: it comes from their PeerId.

/** The page background (`--bg` in App.css), which names must stand out against. */
const BACKGROUND: Rgb = [0x0f, 0x14, 0x16];
/** WCAG AA for normal text. */
const MIN_CONTRAST = 4.5;

type Rgb = [number, number, number];

function hslToRgb(h: number, s: number, l: number): Rgb {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [f(0), f(8), f(4)].map((v) => Math.round(v * 255)) as Rgb;
}

/** Relative luminance, as WCAG defines it. */
function luminance(rgb: Rgb) {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: Rgb, b: Rgb) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/** A small string hash (FNV-1a): fast, and spreads similar ids apart. */
function hash(text: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

const cache = new Map<string, string>();

/**
 * Hue from the id; saturation and lightness fixed. Blues are darker to the eye at the same
 * lightness, so the lightness goes up until the contrast is enough.
 */
export function personColor(id: string) {
  let color = cache.get(id);
  if (!color) {
    const hue = hash(id) % 360;
    let lightness = 0.68;
    let rgb = hslToRgb(hue, 0.6, lightness);
    while (contrast(rgb, BACKGROUND) < MIN_CONTRAST && lightness < 0.95) {
      lightness += 0.02;
      rgb = hslToRgb(hue, 0.6, lightness);
    }
    color = `rgb(${rgb.join(" ")})`;
    cache.set(id, color);
  }
  return color;
}
