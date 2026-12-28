/**
 * Pure L0 concrete theme & literal palette resolution for `@memberjunction/diagram-core`.
 *
 * Resolves sanitized Brand Kit values, light/dark appearance, browser-computed CSS tokens,
 * and literal Node role tables into concrete hex colors and validated font stacks with
 * WCAG 2.1 contrast enforcement (4.5:1 text, 3.0:1 graphical). Rejects unresolved `var(`,
 * `currentColor`, `url(`, and unsupported font stacks at serialization.
 */
import type { DiagramBadgeTone, DiagramNodeStatus, DiagramThemeBinding, DiagramThemeTokens } from './types.js';

export type DiagramAppearance = 'light' | 'dark';
export type DiagramStandardFontFace = 'Helvetica' | 'Times-Roman' | 'Courier';

export interface DiagramRgbaColor {
    R: number;
    G: number;
    B: number;
    A: number;
}

export interface DiagramTonePalette {
    Fill: string;
    Text: string;
    Border: string;
}

export interface DiagramStatusPalette extends DiagramTonePalette {
    Accent: string;
}

export interface DiagramResolvedFontStack {
    Stack: string;
    PrimaryFamily: string;
    StandardFace: DiagramStandardFontFace;
    Substitution?: string;
}

/** Structural L0 Brand Kit theme input (compatible with `DerivedBrandKitTheme` without importing artifacts-core). */
export interface DiagramBrandThemeInput {
    PrimaryColor?: string;
    AccentColor?: string;
    BackgroundColor?: string;
    SurfaceColor?: string;
    TextColor?: string;
    MutedTextColor?: string;
    BorderColor?: string;
    HeadingFont?: string;
    BodyFont?: string;
}

export interface DiagramThemeResolutionOptions {
    Appearance?: 'system' | DiagramAppearance;
    SystemAppearance?: DiagramAppearance;
    ThemeBinding?: DiagramThemeBinding;
    BrandTheme?: DiagramBrandThemeInput;
    ComputedTokens?: Readonly<Record<string, string>>;
    TokenOverrides?: Partial<DiagramThemeTokens>;
    HeadingFont?: string;
    BodyFont?: string;
    MonoFont?: string;
    /** Enforces WCAG 4.5:1 text and 3.0:1 graphical contrast (default `true`). */
    EnforceContrast?: boolean;
}

export interface DiagramResolvedTheme extends Required<DiagramThemeTokens> {
    Appearance: DiagramAppearance;
    SurfaceSunken: string;
    TextMuted: string;
    Primary: string;
    HeadingFont: string;
    BodyFont: string;
    MonoFont: string;
    Tones: Record<DiagramBadgeTone, DiagramTonePalette>;
    Statuses: Record<DiagramNodeStatus, DiagramStatusPalette>;
    FontSubstitutions: readonly string[];
    CssTokens: Readonly<Record<string, string>>;
}

/** Minimum WCAG 2.1 AA contrast ratio for ordinary text (§5.1). */
export const MIN_TEXT_CONTRAST_RATIO = 4.5;
/** Minimum WCAG 2.1 AA contrast ratio for graphical borders, accents, and edges (§5.1). */
export const MIN_GRAPHICAL_CONTRAST_RATIO = 3.0;
/** Default portable sans-serif stack for stylesheet-free output. */
export const DEFAULT_DIAGRAM_SANS_FONT = 'Helvetica, Arial, sans-serif';
/** Default portable monospace stack for stylesheet-free output. */
export const DEFAULT_DIAGRAM_MONO_FONT = 'Courier New, Courier, monospace';
const MAX_COLOR_NESTING_DEPTH = 12; // Prevents unbounded recursion in nested var()/color-mix() inputs.
const MAX_FONT_STACK_LENGTH = 256; // Guards detached outputs against oversized or injected font stacks.
const CONTRAST_SEARCH_STEPS = 14; // Binary-search steps yielding <0.01% luminance adjustment error.
const WCAG_MIDPOINT_LUMINANCE = 0.1791; // Relative luminance where black and white have equal contrast.

const REQUIRED_TONES: readonly DiagramBadgeTone[] = ['neutral', 'brand', 'success', 'warning', 'error', 'info'];
const REQUIRED_STATUSES: readonly DiagramNodeStatus[] = [
    'default', 'success', 'error', 'warning', 'running', 'disabled', 'pending', 'skipped',
];
const NAMED_COLORS: Readonly<Record<string, string>> = {
    black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', blue: '#0000ff',
    yellow: '#ffff00', orange: '#ffa500', purple: '#800080', pink: '#ffc0cb', gray: '#808080',
    grey: '#808080', silver: '#c0c0c0', navy: '#000080', teal: '#008080', cyan: '#00ffff',
    aqua: '#00ffff', maroon: '#800000', olive: '#808000', lime: '#00ff00', fuchsia: '#ff00ff',
    magenta: '#ff00ff', indigo: '#4b0082', violet: '#ee82ee', coral: '#ff7f50', crimson: '#dc143c',
    gold: '#ffd700', ivory: '#fffff0', snow: '#fffafa', slategray: '#708090', steelblue: '#4682b4',
    midnightblue: '#191970', darkblue: '#00008b', darkgreen: '#006400', darkred: '#8b0000',
    lightgray: '#d3d3d3', lightgrey: '#d3d3d3', darkgray: '#a9a9a9', darkgrey: '#a9a9a9',
    transparent: 'rgba(0,0,0,0)',
};
const REJECTED_COLOR_KEYWORDS = new Set([
    'currentcolor', 'inherit', 'initial', 'unset', 'revert', 'revert-layer',
]);
const REJECTED_FONT_FAMILIES = new Set([
    'currentcolor', 'inherit', 'initial', 'unset', 'revert', 'revert-layer',
    'cursive', 'fantasy', 'emoji', 'math', 'fangsong', 'none', 'auto',
]);
const DIRECT_PDF_FACES: Readonly<Record<string, DiagramStandardFontFace>> = {
    helvetica: 'Helvetica', arial: 'Helvetica', 'sans-serif': 'Helvetica',
    times: 'Times-Roman', 'times new roman': 'Times-Roman', serif: 'Times-Roman',
    courier: 'Courier', 'courier new': 'Courier', monospace: 'Courier',
};
const KNOWN_SANS = new Set([
    'helvetica', 'helvetica neue', 'arial', 'liberation sans', 'dejavu sans', 'segoe ui',
    'roboto', 'inter', 'montserrat', 'open sans', 'lato', 'source sans 3', 'source sans pro',
    'system-ui', '-apple-system', 'blinkmacsystemfont', 'sans-serif',
]);
const KNOWN_SERIF = new Set([
    'times', 'times new roman', 'georgia', 'garamond', 'playfair display', 'lora',
    'merriweather', 'liberation serif', 'serif',
]);
const KNOWN_MONO = new Set([
    'courier', 'courier new', 'sf mono', 'jetbrains mono', 'consolas', 'menlo',
    'liberation mono', 'monospace',
]);

const LIGHT_TOKENS: Readonly<Record<string, string>> = {
    '--mj-bg-page': '#f8fafc', '--mj-bg-canvas': '#f8fafc', '--mj-bg-surface': '#ffffff',
    '--mj-bg-surface-elevated': '#ffffff', '--mj-bg-surface-card': '#f1f5f9', '--mj-bg-surface-sunken': '#e2e8f0',
    '--mj-border-default': '#cbd5e1', '--mj-border-subtle': '#e2e8f0', '--mj-border-strong': '#64748b',
    '--mj-text-primary': '#1e293b', '--mj-text-secondary': '#475569', '--mj-text-muted': '#475569',
    '--mj-text-inverse': '#ffffff', '--mj-brand-primary': '#0076b6', '--mj-brand-secondary': '#092340',
    '--mj-brand-accent': '#0076b6', '--mj-status-success': '#15803d', '--mj-status-success-bg': '#f0fdf4',
    '--mj-status-success-text': '#166534', '--mj-status-success-border': '#15803d',
    '--mj-status-warning': '#b45309', '--mj-status-warning-bg': '#fffbeb',
    '--mj-status-warning-text': '#92400e', '--mj-status-warning-border': '#b45309',
    '--mj-status-error': '#dc2626', '--mj-status-error-bg': '#fef2f2',
    '--mj-status-error-text': '#b91c1c', '--mj-status-error-border': '#dc2626',
    '--mj-status-info': '#2563eb', '--mj-status-info-bg': '#eff6ff',
    '--mj-status-info-text': '#1d4ed8', '--mj-status-info-border': '#2563eb',
    '--mj-font-family': DEFAULT_DIAGRAM_SANS_FONT, '--mj-font-family-mono': DEFAULT_DIAGRAM_MONO_FONT,
};
const DARK_TOKENS: Readonly<Record<string, string>> = {
    '--mj-bg-page': '#0f172a', '--mj-bg-canvas': '#0f172a', '--mj-bg-surface': '#1e293b',
    '--mj-bg-surface-elevated': '#334155', '--mj-bg-surface-card': '#253347', '--mj-bg-surface-sunken': '#020617',
    '--mj-border-default': '#334155', '--mj-border-subtle': '#1e293b', '--mj-border-strong': '#64748b',
    '--mj-text-primary': '#f1f5f9', '--mj-text-secondary': '#cbd5e1', '--mj-text-muted': '#94a3b8',
    '--mj-text-inverse': '#0f172a', '--mj-brand-primary': '#4dabd5', '--mj-brand-secondary': '#38a9d9',
    '--mj-brand-accent': '#4dabd5', '--mj-status-success': '#4ade80', '--mj-status-success-bg': '#143326',
    '--mj-status-success-text': '#86efac', '--mj-status-success-border': '#22c55e',
    '--mj-status-warning': '#fbbf24', '--mj-status-warning-bg': '#3b2b12',
    '--mj-status-warning-text': '#fde68a', '--mj-status-warning-border': '#f59e0b',
    '--mj-status-error': '#f87171', '--mj-status-error-bg': '#3d1c22',
    '--mj-status-error-text': '#fca5a5', '--mj-status-error-border': '#ef4444',
    '--mj-status-info': '#60a5fa', '--mj-status-info-bg': '#192b47',
    '--mj-status-info-text': '#93c5fd', '--mj-status-info-border': '#3b82f6',
    '--mj-font-family': DEFAULT_DIAGRAM_SANS_FONT, '--mj-font-family-mono': DEFAULT_DIAGRAM_MONO_FONT,
};

const clampByte = (n: number): number => Math.max(0, Math.min(255, Math.round(n)));
const clampUnit = (n: number): number => Math.max(0, Math.min(1, n));

function linearize(channel: number): number {
    const s = Math.max(0, Math.min(255, channel)) / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

/** Formats RGB channels to a lowercase 6-digit hex literal (`#rrggbb`). */
export function FormatDiagramHexColor(rgb: Pick<DiagramRgbaColor, 'R' | 'G' | 'B'>): string {
    const h = (n: number) => clampByte(n).toString(16).padStart(2, '0');
    return `#${h(rgb.R)}${h(rgb.G)}${h(rgb.B)}`;
}

function parseHexRgba(hex: string): DiagramRgbaColor | null {
    if (!/^[\da-f]+$/.test(hex)) return null;
    if (hex.length === 3 || hex.length === 4) {
        return {
            R: parseInt(hex[0]! + hex[0]!, 16),
            G: parseInt(hex[1]! + hex[1]!, 16),
            B: parseInt(hex[2]! + hex[2]!, 16),
            A: hex.length === 4 ? parseInt(hex[3]! + hex[3]!, 16) / 255 : 1,
        };
    }
    if (hex.length === 6 || hex.length === 8) {
        return {
            R: parseInt(hex.slice(0, 2), 16),
            G: parseInt(hex.slice(2, 4), 16),
            B: parseInt(hex.slice(4, 6), 16),
            A: hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1,
        };
    }
    return null;
}

function parseUnit(token: string, pctOnly = false): number | null {
    if (token.endsWith('%')) {
        const n = Number(token.slice(0, -1));
        return Number.isFinite(n) ? clampUnit(n / 100) : null;
    }
    if (pctOnly) return null;
    const n = Number(token);
    return Number.isFinite(n) ? clampUnit(n) : null;
}

function parseRgbChannel(token: string): number | null {
    if (token.endsWith('%')) {
        const n = Number(token.slice(0, -1));
        return Number.isFinite(n) ? clampByte((n / 100) * 255) : null;
    }
    const n = Number(token);
    return Number.isFinite(n) ? clampByte(n) : null;
}

function parseHslChannels(chans: readonly string[], alpha: number): DiagramRgbaColor | null {
    const hm = /^([+-]?(?:\d+\.?\d*|\.\d+))(deg|rad|grad|turn)?$/.exec(chans[0]!);
    const s = parseUnit(chans[1]!, true);
    const l = parseUnit(chans[2]!, true);
    if (!hm || s === null || l === null) return null;
    const v = Number(hm[1]);
    const u = hm[2] ?? 'deg';
    const rawDeg = u === 'rad' ? (v * 180) / Math.PI : u === 'grad' ? v * 0.9 : u === 'turn' ? v * 360 : v;
    const h = ((rawDeg % 360) + 360) % 360;
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = l - c / 2;
    const [r, g, b] =
        h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x]
        : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
    return { R: clampByte((r + m) * 255), G: clampByte((g + m) * 255), B: clampByte((b + m) * 255), A: alpha };
}

/** Parses concrete `#hex`, `rgb/rgba()`, `hsl/hsla()`, or standard named colors. */
export function ParseDiagramColorRgba(color: string): DiagramRgbaColor | null {
    const raw = color.trim().toLowerCase();
    if (!raw || REJECTED_COLOR_KEYWORDS.has(raw)) return null;
    if (Object.hasOwn(NAMED_COLORS, raw)) {
        return raw === 'transparent' ? { R: 0, G: 0, B: 0, A: 0 } : ParseDiagramColorRgba(NAMED_COLORS[raw]!);
    }
    if (raw.startsWith('#')) return parseHexRgba(raw.slice(1));
    const fn = /^(rgba?|hsla?)\(([^()]+)\)$/.exec(raw);
    if (!fn) return null;
    const body = fn[2]!.trim();
    const slashParts = body.split('/');
    if (slashParts.length > 2) return null;
    const hasComma = body.includes(',');
    if (hasComma && slashParts.length === 2) return null;
    const chans = hasComma
        ? slashParts[0]!.split(',').map((s) => s.trim())
        : slashParts[0]!.trim().split(/\s+/);
    if (chans.some((c) => !c) || chans.length < 3 || chans.length > 4) return null;
    if (slashParts.length === 2 && chans.length !== 3) return null;
    const alphaRaw = slashParts[1]?.trim() ?? chans[3];
    const alpha = alphaRaw === undefined ? 1 : parseUnit(alphaRaw);
    if (alpha === null) return null;
    if (fn[1]!.startsWith('hsl')) return parseHslChannels(chans, alpha);
    const rgb = chans.slice(0, 3).map(parseRgbChannel);
    return rgb.some((c) => c === null) ? null : { R: rgb[0]!, G: rgb[1]!, B: rgb[2]!, A: alpha };
}

/** Computes WCAG 2.1 relative luminance (`0..1`) for a concrete color, or `null` if unparseable. */
export function ComputeDiagramRelativeLuminance(color: string): number | null {
    const rgb = ParseDiagramColorRgba(color);
    return rgb ? 0.2126 * linearize(rgb.R) + 0.7152 * linearize(rgb.G) + 0.0722 * linearize(rgb.B) : null;
}

/** Computes the WCAG 2.1 contrast ratio (`1..21`) between two concrete colors. */
export function ComputeDiagramContrastRatio(foreground: string, background: string): number {
    const l1 = ComputeDiagramRelativeLuminance(foreground);
    const l2 = ComputeDiagramRelativeLuminance(background);
    if (l1 === null || l2 === null) throw new Error('Cannot compute contrast ratio for non-concrete colors');
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/** Blends two concrete colors in sRGB (`weightA` in `[0..1]`), returning `#rrggbb`. */
export function MixDiagramColors(colorA: string, colorB: string, weightA: number): string {
    const a = ParseDiagramColorRgba(colorA);
    const b = ParseDiagramColorRgba(colorB);
    if (!a || !b) throw new Error('MixDiagramColors requires concrete colors');
    const w = clampUnit(weightA);
    return FormatDiagramHexColor({
        R: a.R * w + b.R * (1 - w),
        G: a.G * w + b.G * (1 - w),
        B: a.B * w + b.B * (1 - w),
    });
}

function splitTopCommas(body: string): string[] | null {
    const out: string[] = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < body.length; i++) {
        if (body[i] === '(') depth++;
        else if (body[i] === ')' && --depth < 0) return null;
        else if (body[i] === ',' && depth === 0) {
            out.push(body.slice(start, i).trim());
            start = i + 1;
        }
    }
    return depth === 0 ? [...out, body.slice(start).trim()] : null;
}

function expandInlineVars(
    expr: string,
    tokens: Readonly<Record<string, string>>,
    path: string,
    depth: number,
    seen: ReadonlySet<string>,
): string {
    if (depth > MAX_COLOR_NESTING_DEPTH) throw new Error(`${path}: CSS variable nesting limit exceeded`);
    const idx = expr.search(/var\s*\(/i);
    if (idx < 0) return expr;
    const open = expr.indexOf('(', idx);
    let nest = 0;
    let close = -1;
    for (let i = open; i < expr.length; i++) {
        if (expr[i] === '(') nest++;
        else if (expr[i] === ')' && --nest === 0) {
            close = i;
            break;
        }
    }
    if (close < 0) throw new Error(`${path}: malformed var() expression`);
    const inner = expr.slice(open + 1, close).trim();
    const comma = inner.indexOf(',');
    const name = (comma < 0 ? inner : inner.slice(0, comma)).trim();
    const fallback = comma < 0 ? undefined : inner.slice(comma + 1).trim();
    if (!/^--[\w-]+$/.test(name)) throw new Error(`${path}: invalid CSS variable "${name}"`);
    if (seen.has(name)) throw new Error(`${path}: cyclic CSS variable "${name}"`);
    const replacement =
        tokens[name] !== undefined
            ? expandInlineVars(tokens[name]!, tokens, path, depth + 1, new Set([...seen, name]))
            : fallback
              ? expandInlineVars(fallback, tokens, path, depth + 1, seen)
              : undefined;
    if (replacement === undefined) throw new Error(`${path}: unresolved CSS variable "${name}"`);
    return expandInlineVars(expr.slice(0, idx) + replacement + expr.slice(close + 1), tokens, path, depth + 1, seen);
}

function parseMixStop(raw: string): { Color: string; Pct?: number } {
    const leading = /^(\d+\.?\d*|\.\d+)%\s+(.+)$/.exec(raw);
    if (leading) return { Color: leading[2]!.trim(), Pct: Number(leading[1]) / 100 };
    const trailing = /^(.+?)\s+(\d+\.?\d*|\.\d+)%$/.exec(raw);
    return trailing ? { Color: trailing[1]!.trim(), Pct: Number(trailing[2]) / 100 } : { Color: raw };
}

function evalColorMix(
    rawA: string,
    rawB: string,
    linear: boolean,
    appearance: DiagramAppearance,
    tokens: Readonly<Record<string, string>>,
    path: string,
    depth: number,
    seen: ReadonlySet<string>,
): DiagramRgbaColor {
    const a = parseMixStop(rawA);
    const b = parseMixStop(rawB);
    const p1 = a.Pct ?? (b.Pct === undefined ? 0.5 : clampUnit(1 - b.Pct));
    const p2 = b.Pct ?? (a.Pct === undefined ? 0.5 : clampUnit(1 - p1));
    const sum = p1 + p2;
    if (sum <= 0) throw new Error(`${path}: invalid color-mix percentages`);
    const w1 = p1 / sum;
    const w2 = p2 / sum;
    const c1 = resolveColorRgba(a.Color, appearance, tokens, path, depth, seen);
    const c2 = resolveColorRgba(b.Color, appearance, tokens, path, depth, seen);
    const denom = c1.A * w1 + c2.A * w2;
    const outA = clampUnit(denom * (sum < 1 ? sum : 1));
    if (outA <= 0 || denom <= 0) return { R: 0, G: 0, B: 0, A: 0 };
    const mix = (v1: number, v2: number): number => {
        if (!linear) return (v1 * c1.A * w1 + v2 * c2.A * w2) / denom;
        const lin = (linearize(v1) * c1.A * w1 + linearize(v2) * c2.A * w2) / denom;
        return (lin <= 0.0031308 ? lin * 12.92 : 1.055 * Math.pow(lin, 1 / 2.4) - 0.055) * 255;
    };
    return { R: clampByte(mix(c1.R, c2.R)), G: clampByte(mix(c1.G, c2.G)), B: clampByte(mix(c1.B, c2.B)), A: outA };
}

function resolveColorRgba(
    input: string,
    appearance: DiagramAppearance,
    tokens: Readonly<Record<string, string>>,
    path: string,
    depth: number,
    seen: ReadonlySet<string>,
): DiagramRgbaColor {
    if (depth > MAX_COLOR_NESTING_DEPTH) throw new Error(`${path}: color resolution nesting limit exceeded`);
    const trimmed = input.trim();
    if (!trimmed || /[;{}<>\\]|(?:\b(?:url|expression|image-set|javascript|vbscript)\s*\()/i.test(trimmed)) {
        throw new Error(`${path}: unsafe CSS color`);
    }
    if (REJECTED_COLOR_KEYWORDS.has(trimmed.toLowerCase())) {
        throw new Error(`${path}: unresolved CSS keyword "${trimmed}"`);
    }
    const direct = ParseDiagramColorRgba(trimmed);
    if (direct) return direct;
    const call = /^([a-z-]+)\((.+)\)$/i.exec(trimmed);
    const parts = call ? splitTopCommas(call[2]!.trim()) : null;
    if (!call || !parts) throw new Error(`${path}: unsupported CSS color "${trimmed}"`);
    const fn = call[1]!.toLowerCase();
    if (fn === 'var') {
        const name = parts[0]!;
        if (!/^--[\w-]+$/.test(name) || parts.length > 2) throw new Error(`${path}: invalid CSS variable "${name}"`);
        if (seen.has(name)) throw new Error(`${path}: cyclic CSS variable "${name}"`);
        if (tokens[name] !== undefined) {
            return resolveColorRgba(tokens[name]!, appearance, tokens, path, depth + 1, new Set([...seen, name]));
        }
        if (parts.length === 2 && parts[1]!) {
            return resolveColorRgba(parts[1]!, appearance, tokens, path, depth + 1, seen);
        }
        throw new Error(`${path}: unresolved CSS variable "${name}"`);
    }
    if (fn === 'light-dark' && parts.length === 2) {
        const chosen = appearance === 'dark' ? parts[1]! : parts[0]!;
        return resolveColorRgba(chosen, appearance, tokens, path, depth + 1, seen);
    }
    if (fn === 'color-mix' && parts.length === 3 && /^in +(?:srgb|srgb-linear)$/i.test(parts[0]!)) {
        const isLinear = parts[0]!.toLowerCase().includes('srgb-linear');
        return evalColorMix(parts[1]!, parts[2]!, isLinear, appearance, tokens, path, depth + 1, seen);
    }
    if (/^(?:rgba?|hsla?)$/.test(fn) && /var\s*\(/i.test(call[2]!)) {
        const expanded = `${fn}(${expandInlineVars(call[2]!, tokens, path, depth + 1, seen)})`;
        const parsed = ParseDiagramColorRgba(expanded);
        if (parsed) return parsed;
    }
    throw new Error(`${path}: unresolved CSS color expression "${trimmed}"`);
}

/** Resolves any supported CSS color expression to a concrete `#rrggbb` literal; fails closed on unresolved tokens. */
export function ResolveConcreteColor(
    input: string,
    appearance: DiagramAppearance,
    cssTokens: Readonly<Record<string, string>>,
    compositeBg?: string,
    path = 'Color',
): string {
    const rgba = resolveColorRgba(input, appearance, cssTokens, path, 0, new Set());
    if (rgba.A >= 0.999) return FormatDiagramHexColor(rgba);
    const fallbackBg = appearance === 'dark' ? '#0f172a' : '#ffffff';
    const bg = ParseDiagramColorRgba(compositeBg ?? fallbackBg) ?? { R: 255, G: 255, B: 255, A: 1 };
    const a = clampUnit(rgba.A);
    return FormatDiagramHexColor({
        R: rgba.R * a + bg.R * (1 - a),
        G: rgba.G * a + bg.G * (1 - a),
        B: rgba.B * a + bg.B * (1 - a),
    });
}

/** Ensures a color string is already a concrete literal (no `var(`, `currentColor`, `url(`, or CSS functions). */
export function AssertConcreteCssColor(color: string, path = 'Color'): string {
    const t = color.trim();
    if (/^(?:var|color-mix|light-dark|url|expression)\(/i.test(t) || REJECTED_COLOR_KEYWORDS.has(t.toLowerCase())) {
        throw new Error(`${path}: non-concrete CSS color "${t}" rejected at serialization`);
    }
    const parsed = ParseDiagramColorRgba(t);
    if (!parsed) throw new Error(`${path}: invalid concrete color "${t}"`);
    return FormatDiagramHexColor(parsed);
}

/** Validates a CSS font stack, resolves `var(--mj-*)` tokens, and reports standard PDF font substitutions. */
export function ValidateDiagramFontStack(
    rawStack: string,
    cssTokens: Readonly<Record<string, string>> = LIGHT_TOKENS,
    path = 'FontFamily',
): DiagramResolvedFontStack {
    const stack = expandInlineVars(rawStack.trim(), cssTokens, path, 0, new Set()).trim();
    if (
        !stack ||
        stack.length > MAX_FONT_STACK_LENGTH ||
        /[;{}<>\\()/*@]|(?:\b(?:url|expression|javascript|data|var)\b)/i.test(stack)
    ) {
        throw new Error(`${path}: unsupported or unsafe font stack`);
    }
    const cleaned: string[] = [];
    let standardFace: DiagramStandardFontFace | undefined;
    for (const raw of stack.split(',').map((s) => s.trim())) {
        const q = /^'([^']+)'$|^"([^"]+)"$/.exec(raw);
        const fam = q ? (q[1] ?? q[2] ?? '').trim() : raw;
        const invalidFormat =
            (!q && /['"]/.test(raw)) ||
            !fam ||
            fam.startsWith('--') ||
            !/^[a-zA-Z0-9-][a-zA-Z0-9 .-]*$/.test(fam) ||
            !/[a-zA-Z]/.test(fam) ||
            /^\d+(?:\.\d+)?(?:px|pt|em|rem|vh|vw)$/i.test(fam) ||
            REJECTED_FONT_FAMILIES.has(fam.toLowerCase());
        if (invalidFormat) throw new Error(`${path}: unsupported font family "${fam || raw}"`);
        const lower = fam.toLowerCase();
        if (!standardFace) {
            standardFace = KNOWN_MONO.has(lower)
                ? 'Courier'
                : KNOWN_SERIF.has(lower)
                  ? 'Times-Roman'
                  : KNOWN_SANS.has(lower)
                    ? 'Helvetica'
                    : undefined;
        }
        cleaned.push(fam.includes(' ') ? `'${fam}'` : fam);
    }
    if (!standardFace) throw new Error(`${path}: font stack "${stack}" lacks a supported portable fallback family`);
    const primary = cleaned[0]!.replace(/^'|'$/g, '');
    return {
        Stack: cleaned.join(', '),
        PrimaryFamily: primary,
        StandardFace: standardFace,
        Substitution: DIRECT_PDF_FACES[primary.toLowerCase()] === standardFace ? undefined : `${primary} -> ${standardFace}`,
    };
}

/** Adjusts `fgHex` toward high-contrast ink when its WCAG contrast against any background falls below `minRatio`. */
export function EnsureDiagramContrast(fgHex: string, backgrounds: readonly string[], minRatio: number): string {
    const worst = (fg: string) => Math.min(...backgrounds.map((bg) => ComputeDiagramContrastRatio(fg, bg)));
    if (worst(fgHex) >= minRatio) return fgHex;
    const avgLum = backgrounds.reduce((s, bg) => s + (ComputeDiagramRelativeLuminance(bg) ?? 1), 0) / backgrounds.length;
    const ink = avgLum < WCAG_MIDPOINT_LUMINANCE ? '#ffffff' : '#0f172a';
    let lo = 0;
    let hi = 1;
    let best = ink;
    for (let i = 0; i < CONTRAST_SEARCH_STEPS; i++) {
        const mid = (lo + hi) / 2;
        const cand = MixDiagramColors(ink, fgHex, mid);
        if (worst(cand) >= minRatio) {
            best = cand;
            hi = mid;
        } else {
            lo = mid;
        }
    }
    return worst(best) >= minRatio ? best : worst('#ffffff') >= worst('#000000') ? '#ffffff' : '#000000';
}

/** Merges literal Node role defaults with browser-computed CSS token values. */
export function BuildDiagramCssTokenTable(
    appearance: DiagramAppearance,
    computedTokens?: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
    const merged: Record<string, string> = { ...(appearance === 'dark' ? DARK_TOKENS : LIGHT_TOKENS) };
    for (const [key, val] of Object.entries(computedTokens ?? {})) {
        if (/^--[\w-]+$/.test(key) && typeof val === 'string' && val.trim()) merged[key] = val.trim();
    }
    return merged;
}

function buildPalettes(
    appearance: DiagramAppearance,
    surface: string,
    card: string,
    sunken: string,
    textSec: string,
    border: string,
    accent: string,
    tokens: Readonly<Record<string, string>>,
    enforce: boolean,
): { Tones: Record<DiagramBadgeTone, DiagramTonePalette>; Statuses: Record<DiagramNodeStatus, DiagramStatusPalette> } {
    const r = (tok: string) => ResolveConcreteColor(`var(${tok})`, appearance, tokens, surface, tok);
    const ft = (fg: string, bg: string) => (enforce ? EnsureDiagramContrast(fg, [bg], MIN_TEXT_CONTRAST_RATIO) : fg);
    const fg = (c: string, bg: string) => (enforce ? EnsureDiagramContrast(c, [bg], MIN_GRAPHICAL_CONTRAST_RATIO) : c);
    const tone = (Fill: string, Text: string, Border: string): DiagramTonePalette => ({
        Fill,
        Text: ft(Text, Fill),
        Border: fg(Border, surface),
    });
    const brandFill = MixDiagramColors(accent, surface, appearance === 'dark' ? 0.22 : 0.12);
    const Tones: Record<DiagramBadgeTone, DiagramTonePalette> = {
        neutral: tone(sunken, textSec, border),
        brand: tone(brandFill, accent, accent),
        success: tone(r('--mj-status-success-bg'), r('--mj-status-success-text'), r('--mj-status-success-border')),
        warning: tone(r('--mj-status-warning-bg'), r('--mj-status-warning-text'), r('--mj-status-warning-border')),
        error: tone(r('--mj-status-error-bg'), r('--mj-status-error-text'), r('--mj-status-error-border')),
        info: tone(r('--mj-status-info-bg'), r('--mj-status-info-text'), r('--mj-status-info-border')),
    };
    const st = (acc: string, t: DiagramTonePalette): DiagramStatusPalette => ({ Accent: fg(acc, surface), ...t });
    const Statuses: Record<DiagramNodeStatus, DiagramStatusPalette> = {
        default: st(accent, { Fill: surface, Text: ft(textSec, surface), Border: fg(border, card) }),
        success: st(r('--mj-status-success'), Tones.success),
        warning: st(r('--mj-status-warning'), Tones.warning),
        error: st(r('--mj-status-error'), Tones.error),
        running: st(r('--mj-status-info'), Tones.info),
        disabled: st(r('--mj-border-strong'), Tones.neutral),
        pending: st(r('--mj-status-warning'), Tones.warning),
        skipped: st(r('--mj-border-strong'), Tones.neutral),
    };
    return { Tones, Statuses };
}

/** Resolves a stylesheet-free concrete theme from appearance, Brand Kit, computed tokens, and overrides. */
export function ResolveDiagramExportTheme(options: DiagramThemeResolutionOptions = {}): DiagramResolvedTheme {
    const rawApp = options.Appearance ?? options.ThemeBinding?.Appearance ?? 'light';
    const appearance: DiagramAppearance = rawApp === 'system' ? (options.SystemAppearance ?? 'light') : rawApp;
    const tokens = BuildDiagramCssTokenTable(appearance, options.ComputedTokens);
    const enforce = options.EnforceContrast !== false;
    const brand = options.BrandTheme;
    const ov = { ...options.ThemeBinding?.Tokens, ...options.TokenOverrides };
    const role = (a: string | undefined, b: string | undefined, tok: string, bg?: string, path = tok) =>
        ResolveConcreteColor(a ?? b ?? `var(${tok})`, appearance, tokens, bg, path);

    const Background = role(ov.Background, brand?.BackgroundColor, '--mj-bg-canvas', undefined, 'Theme.Background');
    const Surface = role(ov.Surface, brand?.SurfaceColor, '--mj-bg-surface', Background, 'Theme.Surface');
    const SurfaceCard = role(
        ov.SurfaceCard,
        brand?.SurfaceColor ? MixDiagramColors(Surface, Background, 0.5) : undefined,
        '--mj-bg-surface-card',
        Background,
        'Theme.SurfaceCard',
    );
    const SurfaceSunken = ResolveConcreteColor('var(--mj-bg-surface-sunken)', appearance, tokens, Background, 'Theme.SurfaceSunken');
    const Border = role(ov.Border, brand?.BorderColor, '--mj-border-default', Surface, 'Theme.Border');
    let BorderStrong = role(ov.BorderStrong, brand?.BorderColor, '--mj-border-strong', Surface, 'Theme.BorderStrong');
    let TextPrimary = role(ov.TextPrimary, brand?.TextColor, '--mj-text-primary', Surface, 'Theme.TextPrimary');
    let TextSecondary = role(ov.TextSecondary, brand?.MutedTextColor, '--mj-text-secondary', Surface, 'Theme.TextSecondary');
    let TextMuted = role(undefined, brand?.MutedTextColor, '--mj-text-muted', Surface, 'Theme.TextMuted');
    let Primary = role(ov.Accent, brand?.PrimaryColor, '--mj-brand-primary', Surface, 'Theme.Primary');
    let Accent = role(ov.Accent, brand?.AccentColor ?? brand?.PrimaryColor, '--mj-brand-accent', Surface, 'Theme.Accent');
    let EdgeStroke = role(ov.EdgeStroke, undefined, '--mj-border-strong', Background, 'Theme.EdgeStroke');

    if (enforce) {
        TextPrimary = EnsureDiagramContrast(TextPrimary, [Background, Surface, SurfaceCard], MIN_TEXT_CONTRAST_RATIO);
        TextSecondary = EnsureDiagramContrast(TextSecondary, [Background, Surface, SurfaceCard], MIN_TEXT_CONTRAST_RATIO);
        TextMuted = EnsureDiagramContrast(TextMuted, [Background, Surface], MIN_TEXT_CONTRAST_RATIO);
        Primary = EnsureDiagramContrast(Primary, [Background, Surface], MIN_GRAPHICAL_CONTRAST_RATIO);
        Accent = EnsureDiagramContrast(Accent, [Background, Surface], MIN_GRAPHICAL_CONTRAST_RATIO);
        BorderStrong = EnsureDiagramContrast(BorderStrong, [Background, Surface, SurfaceCard], MIN_GRAPHICAL_CONTRAST_RATIO);
        EdgeStroke = EnsureDiagramContrast(EdgeStroke, [Background, Surface], MIN_GRAPHICAL_CONTRAST_RATIO);
    }

    const heading = ValidateDiagramFontStack(options.HeadingFont ?? brand?.HeadingFont ?? 'var(--mj-font-family)', tokens, 'Theme.HeadingFont');
    const body = ValidateDiagramFontStack(options.BodyFont ?? brand?.BodyFont ?? 'var(--mj-font-family)', tokens, 'Theme.BodyFont');
    const mono = ValidateDiagramFontStack(options.MonoFont ?? 'var(--mj-font-family-mono)', tokens, 'Theme.MonoFont');
    const FontSubstitutions = [
        ...new Set([heading.Substitution, body.Substitution, mono.Substitution].filter((s): s is string => Boolean(s))),
    ];
    const { Tones, Statuses } = buildPalettes(
        appearance, Surface, SurfaceCard, SurfaceSunken, TextSecondary, Border, Accent, tokens, enforce,
    );
    return {
        Appearance: appearance,
        Background, Surface, SurfaceCard, SurfaceSunken, Border, BorderStrong,
        TextPrimary, TextSecondary, TextMuted, Primary, Accent, EdgeStroke,
        HeadingFont: heading.Stack, BodyFont: body.Stack, MonoFont: mono.Stack,
        Tones, Statuses, FontSubstitutions,
        CssTokens: {
            ...tokens,
            '--mj-bg-canvas': Background, '--mj-bg-surface': Surface, '--mj-bg-surface-card': SurfaceCard,
            '--mj-brand-primary': Primary, '--mj-brand-accent': Accent, '--mj-text-primary': TextPrimary,
            '--mj-text-secondary': TextSecondary, '--mj-border-default': Border, '--mj-border-strong': BorderStrong,
        },
    };
}

/** Fail-closed validation for externally supplied `DiagramResolvedTheme` objects before serialization. */
export function ValidateResolvedDiagramTheme(theme: DiagramResolvedTheme): void {
    const keys = [
        'Background', 'Surface', 'SurfaceCard', 'SurfaceSunken', 'Border', 'BorderStrong',
        'TextPrimary', 'TextSecondary', 'TextMuted', 'Primary', 'Accent', 'EdgeStroke',
    ] as const;
    for (const key of keys) AssertConcreteCssColor(theme[key], `Theme.${key}`);
    for (const tone of REQUIRED_TONES) {
        const p = theme.Tones?.[tone];
        if (!p) throw new Error(`Theme.Tones.${tone}: missing tone palette`);
        AssertConcreteCssColor(p.Fill, `Theme.Tones.${tone}.Fill`);
        AssertConcreteCssColor(p.Text, `Theme.Tones.${tone}.Text`);
        AssertConcreteCssColor(p.Border, `Theme.Tones.${tone}.Border`);
    }
    for (const status of REQUIRED_STATUSES) {
        const p = theme.Statuses?.[status];
        if (!p) throw new Error(`Theme.Statuses.${status}: missing status palette`);
        AssertConcreteCssColor(p.Accent, `Theme.Statuses.${status}.Accent`);
        AssertConcreteCssColor(p.Fill, `Theme.Statuses.${status}.Fill`);
        AssertConcreteCssColor(p.Text, `Theme.Statuses.${status}.Text`);
        AssertConcreteCssColor(p.Border, `Theme.Statuses.${status}.Border`);
    }
    ValidateDiagramFontStack(theme.HeadingFont, theme.CssTokens, 'Theme.HeadingFont');
    ValidateDiagramFontStack(theme.BodyFont, theme.CssTokens, 'Theme.BodyFont');
    ValidateDiagramFontStack(theme.MonoFont, theme.CssTokens, 'Theme.MonoFont');
}

/** Default stylesheet-free light export theme. */
export const LIGHT_DIAGRAM_THEME: Readonly<DiagramResolvedTheme> = Object.freeze(
    ResolveDiagramExportTheme({ Appearance: 'light' }),
);
/** Default stylesheet-free dark export theme. */
export const DARK_DIAGRAM_THEME: Readonly<DiagramResolvedTheme> = Object.freeze(
    ResolveDiagramExportTheme({ Appearance: 'dark' }),
);
