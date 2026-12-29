/**
 * Pure L0 Luminance-Aware Dark-Mode HTML Email Color Lifting & Background Darkening Engine.
 * Zero DOM, Angular, React, or MemberJunction runtime dependencies.
 * Strictly linear O(n) parsers (zero polynomial backtracking regexes, zero regex `<style>`/`<script>` filtering).
 */

/** WCAG relative luminance ceiling below which dark-mode foreground text colors are lifted. */
export const DARK_MODE_TEXT_LUMINANCE_THRESHOLD = 0.28; // WCAG threshold ensuring dark navy/charcoal/forest text lifts cleanly on dark surfaces

/** Minimum target WCAG relative luminance for lifted chromatic text colors in dark mode. */
const DARK_MODE_LIFTED_TARGET_LUMINANCE = 0.45; // guarantees >= 6:1 contrast against #111827 dark reader surfaces

/** Binary-search precision steps when lifting dark chromatic colors in HSL space (`2^-16` precision). */
const HSL_BISECTION_STEPS = 16;

/** sRGB chroma floor (`(max-min)/255`) distinguishing genuinely chromatic colors from near-black/slate neutrals. */
const CHROMATIC_SRGB_CHROMA_FLOOR = 0.14; // avoids turning slate neutrals like #111827/#1f2937/#0f172a into blue

/** Relative luminance floor above which inline backgrounds are darkened in dark mode so lifted light text stays readable. */
const LIGHT_BACKGROUND_LUMINANCE_THRESHOLD = 0.40; // catches light grays (#eeeeee, #e9ecef), callouts (#e3f2fd), amber (#ffc107), and paper (#fff)

/** Relative luminance floor above which neutral light backgrounds snap directly to the host dark surface color. */
const PAPER_BACKGROUND_LUMINANCE_THRESHOLD = 0.85;

/** Default dark-mode primary foreground fallback when host token is unavailable. */
const DEFAULT_DARK_TEXT_HEX = '#e5e7eb';

/** Default dark-mode surface background fallback when host token is unavailable. */
const DEFAULT_DARK_BG_HEX = '#111827';

/** Standard CSS named colors commonly appearing in corporate/Outlook HTML email signatures & bodies. */
const NAMED_CSS_COLORS: Readonly<Record<string, readonly [number, number, number]>> = {
  black: [0, 0, 0],
  windowtext: [0, 0, 0],
  white: [255, 255, 255],
  navy: [0, 0, 128],
  darkblue: [0, 0, 139],
  mediumblue: [0, 0, 205],
  blue: [0, 0, 255],
  midnightblue: [25, 25, 112],
  darkslateblue: [72, 61, 139],
  indigo: [75, 0, 130],
  purple: [128, 0, 128],
  darkmagenta: [139, 0, 139],
  darkviolet: [148, 0, 211],
  rebeccapurple: [102, 51, 153],
  darkred: [139, 0, 0],
  maroon: [128, 0, 0],
  brown: [165, 42, 42],
  firebrick: [178, 34, 34],
  crimson: [220, 20, 60],
  red: [255, 0, 0],
  saddlebrown: [139, 69, 19],
  sienna: [160, 82, 45],
  chocolate: [210, 105, 30],
  darkgreen: [0, 100, 0],
  green: [0, 128, 0],
  forestgreen: [34, 139, 34],
  darkolivegreen: [85, 107, 47],
  seagreen: [46, 139, 87],
  teal: [0, 128, 128],
  darkcyan: [0, 139, 139],
  darkslategray: [47, 79, 79],
  darkslategrey: [47, 79, 79],
  dimgray: [105, 105, 105],
  dimgrey: [105, 105, 105],
  gray: [128, 128, 128],
  grey: [128, 128, 128],
  slategray: [112, 128, 144],
  slategrey: [112, 128, 144],
  steelblue: [70, 130, 180],
  royalblue: [65, 105, 225],
  olive: [128, 128, 0],
  snow: [255, 250, 250],
  ivory: [255, 255, 240],
  ghostwhite: [248, 248, 255],
  whitesmoke: [245, 245, 245],
  aliceblue: [240, 248, 255],
  seashell: [255, 245, 238],
  floralwhite: [255, 250, 240],
  linen: [250, 240, 230],
  cornsilk: [255, 248, 220],
  lavenderblush: [255, 240, 245],
  mintcream: [245, 255, 250],
  azure: [240, 255, 255],
};

/** Parsed RGBA color channels (`R`, `G`, `B` in `0..255`, `Alpha` in `0..1`). */
export interface ParsedRgbColor {
  R: number;
  G: number;
  B: number;
  Alpha: number;
}

const SIMPLE_CSS_NUMBER_TOKEN_RE = /^\d+(?:\.\d+)?%?$/;
const SIMPLE_CSS_ANGLE_TOKEN_RE = /^-?\d+(?:\.\d+)?(?:deg)?$/;
const SIMPLE_CSS_PERCENT_TOKEN_RE = /^\d+(?:\.\d+)?%$/;
const SIMPLE_CSS_ALPHA_TOKEN_RE = /^(?:\d+(?:\.\d+)?|\.\d+)%?$/;

/** Compute exact WCAG 2.1 sRGB relative luminance (`0` = black, `1` = white). */
export function ComputeRelativeLuminance(r: number, g: number, b: number): number {
  const linearize = (channel: number): number => {
    const srgb = Math.max(0, Math.min(255, channel)) / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

/** Parse hex (`#rgb`, `#rrggbb`, `#rrggbbaa`), `rgb()`, `rgba()`, `hsl()`, `hsla()`, or named CSS color to RGB. */
export function ParseCssColorToRgb(raw: string): ParsedRgbColor | null {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed === 'transparent' || trimmed === 'inherit' || trimmed === 'currentcolor' || trimmed === 'initial') {
    return null;
  }

  const named = NAMED_CSS_COLORS[trimmed];
  if (named) {
    return { R: named[0], G: named[1], B: named[2], Alpha: 1 };
  }

  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(trimmed);
  if (hexMatch) {
    const hex = hexMatch[1]!;
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0]! + hex[0]!, 16);
      const g = parseInt(hex[1]! + hex[1]!, 16);
      const b = parseInt(hex[2]! + hex[2]!, 16);
      const a = hex.length === 4 ? parseInt(hex[3]! + hex[3]!, 16) / 255 : 1;
      return { R: r, G: g, B: b, Alpha: a };
    }
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
    return { R: r, G: g, B: b, Alpha: a };
  }

  return parseFunctionalCssColor(trimmed);
}

/**
 * Strictly O(n) linear parser for CSS `rgb()`, `rgba()`, `hsl()`, and `hsla()` functions
 * supporting both CSS Color 3 comma syntax and CSS Color 4 whitespace/slash syntax without
 * polynomial whitespace-separator regexes.
 */
function parseFunctionalCssColor(trimmed: string): ParsedRgbColor | null {
  if (!trimmed.endsWith(')')) return null;
  const openIdx = trimmed.indexOf('(');
  if (openIdx <= 0) return null;
  const fnName = trimmed.slice(0, openIdx);
  if (fnName !== 'rgb' && fnName !== 'rgba' && fnName !== 'hsl' && fnName !== 'hsla') {
    return null;
  }

  const inner = trimmed.slice(openIdx + 1, -1).trim();
  if (!inner) return null;

  const slashParts = inner.split('/');
  if (slashParts.length > 2) return null;
  const colorTokens = slashParts[0]!
    .split(/[,\s]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
  const alphaTokens =
    slashParts.length === 2
      ? slashParts[1]!
          .split(/\s+/)
          .map((t) => t.trim())
          .filter((t) => t.length > 0)
      : [];

  let c1: string;
  let c2: string;
  let c3: string;
  let alphaRaw: string | undefined;

  if (slashParts.length === 2) {
    if (colorTokens.length !== 3 || alphaTokens.length !== 1) return null;
    [c1, c2, c3] = colorTokens as [string, string, string];
    alphaRaw = alphaTokens[0];
  } else {
    if (colorTokens.length !== 3 && colorTokens.length !== 4) return null;
    [c1, c2, c3, alphaRaw] = colorTokens as [string, string, string, string | undefined];
  }

  if (alphaRaw !== undefined && !SIMPLE_CSS_ALPHA_TOKEN_RE.test(alphaRaw)) {
    return null;
  }
  const alpha = alphaRaw !== undefined ? parseAlpha(alphaRaw) : 1;

  if (fnName === 'rgb' || fnName === 'rgba') {
    if (
      !SIMPLE_CSS_NUMBER_TOKEN_RE.test(c1) ||
      !SIMPLE_CSS_NUMBER_TOKEN_RE.test(c2) ||
      !SIMPLE_CSS_NUMBER_TOKEN_RE.test(c3)
    ) {
      return null;
    }
    const parseChannel = (token: string): number =>
      token.endsWith('%') ? Math.round((parseFloat(token) / 100) * 255) : Math.round(parseFloat(token));
    return {
      R: clampByte(parseChannel(c1)),
      G: clampByte(parseChannel(c2)),
      B: clampByte(parseChannel(c3)),
      Alpha: alpha,
    };
  }

  if (
    !SIMPLE_CSS_ANGLE_TOKEN_RE.test(c1) ||
    !SIMPLE_CSS_PERCENT_TOKEN_RE.test(c2) ||
    !SIMPLE_CSS_PERCENT_TOKEN_RE.test(c3)
  ) {
    return null;
  }
  const h = ((parseFloat(c1) % 360) + 360) % 360;
  const s = Math.max(0, Math.min(100, parseFloat(c2))) / 100;
  const l = Math.max(0, Math.min(100, parseFloat(c3))) / 100;
  const [r, g, b] = hslToRgb(h, s, l);
  return { R: r, G: g, B: b, Alpha: alpha };
}

/**
 * Lift a single CSS foreground color for dark-mode readability if its WCAG relative luminance
 * falls below {@link DARK_MODE_TEXT_LUMINANCE_THRESHOLD} (`0.28`).
 * - Neutral/low-chroma dark colors (including near-black slates like `#111827`, `#1f2937`, `#0f172a`)
 *   lift cleanly to `fallbackLightColor` (resolved host primary text hex).
 * - Genuinely chromatic dark colors (e.g. corporate navy `#004B87`, forest green, burgundy) preserve their
 *   hue and natural saturation while raising lightness until relative luminance reaches `>= 0.45`.
 * Returns `null` when the color is already readable or unparseable.
 */
export function LiftColorForDarkMode(
  rawColor: string,
  fallbackLightColor: string = DEFAULT_DARK_TEXT_HEX,
): string | null {
  const parsed = ParseCssColorToRgb(rawColor);
  if (!parsed || parsed.Alpha === 0) {
    return null;
  }
  const lum = ComputeRelativeLuminance(parsed.R, parsed.G, parsed.B);
  if (lum >= DARK_MODE_TEXT_LUMINANCE_THRESHOLD) {
    return null;
  }

  // Use sRGB chroma (max-min)/255 rather than HSL saturation (which inflates at very low lightness
  // and would otherwise turn Tailwind slate body text like #111827/#1f2937 into blue).
  const chroma = (Math.max(parsed.R, parsed.G, parsed.B) - Math.min(parsed.R, parsed.G, parsed.B)) / 255;
  if (chroma < CHROMATIC_SRGB_CHROMA_FLOOR) {
    if (parsed.Alpha < 1) {
      const fb = ParseCssColorToRgb(fallbackLightColor) ?? { R: 229, G: 231, B: 235, Alpha: 1 };
      return `rgba(${fb.R}, ${fb.G}, ${fb.B}, ${roundAlpha(parsed.Alpha)})`;
    }
    return fallbackLightColor;
  }

  const [h, s, l] = rgbToHsl(parsed.R, parsed.G, parsed.B);
  const targetSat = Math.min(0.88, Math.max(0.35, s));
  let lo = Math.max(l, 0.42);
  let hi = 0.92;
  for (let i = 0; i < HSL_BISECTION_STEPS; i++) {
    const mid = (lo + hi) / 2;
    const [mr, mg, mb] = hslToRgb(h, targetSat, mid);
    if (ComputeRelativeLuminance(mr, mg, mb) < DARK_MODE_LIFTED_TARGET_LUMINANCE) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  const [lr, lg, lb] = hslToRgb(h, targetSat, hi);
  if (parsed.Alpha < 1) {
    return `rgba(${lr}, ${lg}, ${lb}, ${roundAlpha(parsed.Alpha)})`;
  }
  return rgbToHex(lr, lg, lb);
}

/**
 * Darken a light inline background (`luminance >= 0.40`, including `#ffffff`, `#eeeeee`, `#e9ecef`,
 * `#e3f2fd`, `#ffc107`) into a dark-mode-safe surface preserving hue so lifted light text always
 * maintains high contrast. Returns `null` if the background is already dark or transparent.
 */
export function DarkenBackgroundForDarkMode(
  rawColor: string,
  hostBgColor: string = DEFAULT_DARK_BG_HEX,
): string | null {
  const parsed = ParseCssColorToRgb(rawColor);
  if (!parsed || parsed.Alpha <= 0.5) {
    return null;
  }
  const lum = ComputeRelativeLuminance(parsed.R, parsed.G, parsed.B);
  if (lum < LIGHT_BACKGROUND_LUMINANCE_THRESHOLD) {
    return null;
  }
  const chroma = (Math.max(parsed.R, parsed.G, parsed.B) - Math.min(parsed.R, parsed.G, parsed.B)) / 255;
  if (lum >= PAPER_BACKGROUND_LUMINANCE_THRESHOLD && chroma < 0.10) {
    return hostBgColor;
  }
  if (chroma < 0.10) {
    const [dr, dg, db] = hslToRgb(220, 0.14, 0.16);
    return parsed.Alpha < 1 ? `rgba(${dr}, ${dg}, ${db}, ${roundAlpha(parsed.Alpha)})` : rgbToHex(dr, dg, db);
  }
  const [h, s] = rgbToHsl(parsed.R, parsed.G, parsed.B);
  const darkSat = Math.min(0.45, Math.max(0.20, s * 0.55));
  const [dr, dg, db] = hslToRgb(h, darkSat, 0.17);
  if (parsed.Alpha < 1) {
    return `rgba(${dr}, ${dg}, ${db}, ${roundAlpha(parsed.Alpha)})`;
  }
  return rgbToHex(dr, dg, db);
}

function resolveHexFallback(color: string, defaultHex: string): string {
  const trimmed = color.trim();
  const parsed = ParseCssColorToRgb(trimmed);
  if (parsed) {
    return rgbToHex(parsed.R, parsed.G, parsed.B);
  }
  return defaultHex;
}

/**
 * Strictly O(n) linear transformer updating CSS blocks inside `<style>...</style>` elements
 * (handling arbitrary whitespace in closing tags like `</style >`) without regex HTML filtering.
 */
function transformStyleElementsForDarkMode(
  html: string,
  safeText: string,
  safeBg: string,
): string {
  const lower = html.toLowerCase();
  if (!lower.includes('<style')) return html;

  const chunks: string[] = [];
  let cursor = 0;

  while (cursor < html.length) {
    const start = lower.indexOf('<style', cursor);
    if (start === -1) {
      chunks.push(html.slice(cursor));
      break;
    }
    const nextCode = start + 6 < lower.length ? lower.charCodeAt(start + 6) : 0;
    if (nextCode > 32 && nextCode !== 62 && nextCode !== 47) {
      chunks.push(html.slice(cursor, start + 6));
      cursor = start + 6;
      continue;
    }
    const openEnd = lower.indexOf('>', start + 6);
    if (openEnd === -1) {
      chunks.push(html.slice(cursor));
      break;
    }
    const closeStart = lower.indexOf('</style', openEnd + 1);
    if (closeStart === -1) {
      chunks.push(html.slice(cursor));
      break;
    }
    const closeEnd = lower.indexOf('>', closeStart + 7);
    if (closeEnd === -1) {
      chunks.push(html.slice(cursor));
      break;
    }

    chunks.push(html.slice(cursor, openEnd + 1));
    const cssBody = html.slice(openEnd + 1, closeStart);
    const transformedCss = cssBody.replace(/\{([^{}]*)\}/g, (_block, decls: string) => {
      return `{${transformCssDeclarationListForDarkMode(decls, safeText, safeBg)}}`;
    });
    chunks.push(transformedCss);
    chunks.push(html.slice(closeStart, closeEnd + 1));
    cursor = closeEnd + 1;
  }

  return chunks.join('');
}

/**
 * Rewrite low-luminance foreground text colors (`style="... color: ..."`, `<font color="...">`,
 * and `<style>` blocks) and light inline backgrounds (`luminance >= 0.40`) across email HTML so
 * corporate/Outlook signatures, callouts, and table cells read effortlessly in dark mode.
 */
export function LiftDarkModeHtmlColors(
  html: string,
  hostTextColor: string = DEFAULT_DARK_TEXT_HEX,
  hostBgColor: string = DEFAULT_DARK_BG_HEX,
): string {
  if (!html) return html;
  const safeText = hostTextColor.trim() || DEFAULT_DARK_TEXT_HEX;
  const safeBg = hostBgColor.trim() || DEFAULT_DARK_BG_HEX;
  const legacyTextHex = resolveHexFallback(safeText, DEFAULT_DARK_TEXT_HEX);
  const legacyBgHex = resolveHexFallback(safeBg, DEFAULT_DARK_BG_HEX);

  // 1. Lift foreground & darken light backgrounds inside inline `style="..."` attributes.
  let out = html.replace(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi, (full, dq: string | undefined, sq: string | undefined) => {
    const quote = dq !== undefined ? '"' : "'";
    const rawStyle = dq ?? sq ?? '';
    const transformed = transformCssDeclarationListForDarkMode(rawStyle, safeText, safeBg);
    return transformed === rawStyle ? full : `style=${quote}${transformed}${quote}`;
  });

  // 2. Lift foreground & darken light backgrounds inside `<style>...</style>` blocks linearly.
  out = transformStyleElementsForDarkMode(out, safeText, safeBg);

  // 3. Lift legacy `<font color="...">` attributes (strictly resolved hex).
  out = out.replace(/<font\b([^>]*)>/gi, (full, attrs: string) => {
    const nextAttrs = attrs.replace(
      /(^|\s)color\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/gi,
      (attrMatch, leadWs: string, dq: string | undefined, sq: string | undefined, bare: string | undefined) => {
        const rawColor = (dq ?? sq ?? bare ?? '').trim();
        const lifted = LiftColorForDarkMode(rawColor, legacyTextHex);
        return lifted ? `${leadWs}color="${resolveHexFallback(lifted, legacyTextHex)}"` : attrMatch;
      },
    );
    return nextAttrs === attrs ? full : `<font${nextAttrs}>`;
  });

  // 4. Darken legacy `bgcolor="..."` attributes (strictly resolved hex).
  out = out.replace(
    /(^|\s)bgcolor\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/gi,
    (attrMatch, leadWs: string, dq: string | undefined, sq: string | undefined, bare: string | undefined) => {
      const rawColor = (dq ?? sq ?? bare ?? '').trim();
      const darkened = DarkenBackgroundForDarkMode(rawColor, legacyBgHex);
      if (darkened) {
        return `${leadWs}bgcolor="${resolveHexFallback(darkened, legacyBgHex)}"`;
      }
      return attrMatch;
    },
  );

  return out;
}

function transformCssDeclarationListForDarkMode(
  declarations: string,
  hostTextColor: string,
  hostBgColor: string,
): string {
  const parts = declarations.split(';');
  let changed = false;

  const nextParts = parts.map((part) => {
    const colonIdx = part.indexOf(':');
    if (colonIdx <= 0) return part;
    const prop = part.slice(0, colonIdx).trim().toLowerCase();
    const rawVal = part.slice(colonIdx + 1).trim();
    if (!rawVal) return part;

    const lowerVal = rawVal.toLowerCase();
    const hasImportant = lowerVal.endsWith('!important');
    const valueOnly = hasImportant ? rawVal.slice(0, rawVal.length - 10).trim() : rawVal;

    if (prop === 'color') {
      const lifted = LiftColorForDarkMode(valueOnly, hostTextColor);
      if (lifted) {
        changed = true;
        return `${part.slice(0, colonIdx)}: ${lifted}${hasImportant ? ' !important' : ''}`;
      }
    } else if (prop === 'background-color' || prop === 'background') {
      const darkened = DarkenBackgroundForDarkMode(valueOnly, hostBgColor);
      if (darkened) {
        changed = true;
        return `${part.slice(0, colonIdx)}: ${darkened}${hasImportant ? ' !important' : ''}`;
      }
    }
    return part;
  });

  return changed ? nextParts.join(';') : declarations;
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Number.isFinite(n) ? n : 0));
}

function parseAlpha(token: string): number {
  const cleaned = token.trim();
  if (!cleaned) return 1;
  const val = cleaned.endsWith('%') ? parseFloat(cleaned) / 100 : parseFloat(cleaned);
  return Math.max(0, Math.min(1, Number.isFinite(val) ? val : 1));
}

function roundAlpha(alpha: number): string {
  return Number(alpha.toFixed(3)).toString();
}

function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (c: number) => clampByte(Math.round(c)).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) {
    return [0, 0, l];
  }
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) {
    h = (gn - bn) / d + (gn < bn ? 6 : 0);
  } else if (max === gn) {
    h = (bn - rn) / d + 2;
  } else {
    h = (rn - gn) / d + 4;
  }
  return [h * 60, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (h < 60) {
    [r1, g1, b1] = [c, x, 0];
  } else if (h < 120) {
    [r1, g1, b1] = [x, c, 0];
  } else if (h < 180) {
    [r1, g1, b1] = [0, c, x];
  } else if (h < 240) {
    [r1, g1, b1] = [0, x, c];
  } else if (h < 300) {
    [r1, g1, b1] = [x, 0, c];
  } else {
    [r1, g1, b1] = [c, 0, x];
  }
  return [
    clampByte(Math.round((r1 + m) * 255)),
    clampByte(Math.round((g1 + m) * 255)),
    clampByte(Math.round((b1 + m) * 255)),
  ];
}
