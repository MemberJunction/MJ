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
    MonoFont?: string;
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
    NoteFill: string;
    NoteBorder: string;
    NoteText: string;
    HeadingFont: string;
    BodyFont: string;
    MonoFont: string;
    Tones: Record<DiagramBadgeTone, DiagramTonePalette>;
    Statuses: Record<DiagramNodeStatus, DiagramStatusPalette>;
    FontSubstitutions: readonly string[];
    CssTokens: Readonly<Record<string, string>>;
}

/** Alias preserving compatibility with `ResolvedDiagramExportTheme` consumers. */
export type ResolvedDiagramExportTheme = DiagramResolvedTheme;

/** Minimum WCAG 2.1 AA contrast ratio for ordinary text (§5.1). */
export const MIN_TEXT_CONTRAST_RATIO = 4.5;
/** Minimum WCAG 2.1 AA contrast ratio for graphical borders, accents, and edges (§5.1). */
export const MIN_GRAPHICAL_CONTRAST_RATIO = 3.0;
/** Default portable sans-serif stack for stylesheet-free output. */
export const DEFAULT_DIAGRAM_SANS_FONT = 'Helvetica, Arial, sans-serif';
/** Default portable serif stack for stylesheet-free output. */
export const DEFAULT_DIAGRAM_SERIF_FONT = 'Times New Roman, Times, serif';
/** Default portable monospace stack for stylesheet-free output. */
export const DEFAULT_DIAGRAM_MONO_FONT = 'Courier New, Courier, monospace';
const MAX_COLOR_NESTING_DEPTH = 12; // Prevents unbounded recursion in nested var()/color-mix() inputs.
const MAX_FONT_STACK_LENGTH = 256; // Guards detached outputs against oversized or injected font stacks.
const CONTRAST_SEARCH_STEPS = 14; // Binary-search steps yielding <0.01% luminance adjustment error.
const ACHROMATIC_EPSILON = 1e-5; // Chroma/saturation floor below which polar hue is powerless per CSS Color 4.
// Strict concrete numeric/unit channel list allowed in CssTokens for inline color-channel var() expansion.
const CONCRETE_CHANNEL_VALUE_RE =
    /^[+-]?(?:\d+\.?\d*|\.\d+)(?:%|deg|rad|grad|turn)?(?:(?:\s*,\s*|\s+)[+-]?(?:\d+\.?\d*|\.\d+)(?:%|deg|rad|grad|turn)?){0,3}$/i;

type Mat3 = readonly [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]];
type Vec3 = readonly [number, number, number];
type HueMode = 'shorter' | 'longer' | 'increasing' | 'decreasing';

const REQUIRED_TONES: readonly DiagramBadgeTone[] = ['neutral', 'brand', 'success', 'warning', 'error', 'info'];
const REQUIRED_STATUSES: readonly DiagramNodeStatus[] = [
    'default', 'success', 'error', 'warning', 'running', 'disabled', 'pending', 'skipped',
];
// All 148 W3C CSS Color 4 named colors plus `transparent`.
const NAMED_COLOR_PAIRS =
    'aliceblue:f0f8ff,antiquewhite:faebd7,aqua:00ffff,aquamarine:7fffd4,azure:f0ffff,beige:f5f5dc,bisque:ffe4c4,' +
    'black:000000,blanchedalmond:ffebcd,blue:0000ff,blueviolet:8a2be2,brown:a52a2a,burlywood:deb887,cadetblue:5f9ea0,' +
    'chartreuse:7fff00,chocolate:d2691e,coral:ff7f50,cornflowerblue:6495ed,cornsilk:fff8dc,crimson:dc143c,cyan:00ffff,' +
    'darkblue:00008b,darkcyan:008b8b,darkgoldenrod:b8860b,darkgray:a9a9a9,darkgreen:006400,darkgrey:a9a9a9,' +
    'darkkhaki:bdb76b,darkmagenta:8b008b,darkolivegreen:556b2f,darkorange:ff8c00,darkorchid:9932cc,darkred:8b0000,' +
    'darksalmon:e9967a,darkseagreen:8fbc8f,darkslateblue:483d8b,darkslategray:2f4f4f,darkslategrey:2f4f4f,' +
    'darkturquoise:00ced1,darkviolet:9400d3,deeppink:ff1493,deepskyblue:00bfff,dimgray:696969,dimgrey:696969,' +
    'dodgerblue:1e90ff,firebrick:b22222,floralwhite:fffaf0,forestgreen:228b22,fuchsia:ff00ff,gainsboro:dcdcdc,' +
    'ghostwhite:f8f8ff,gold:ffd700,goldenrod:daa520,gray:808080,green:008000,greenyellow:adff2f,grey:808080,' +
    'honeydew:f0fff0,hotpink:ff69b4,indianred:cd5c5c,indigo:4b0082,ivory:fffff0,khaki:f0e68c,lavender:e6e6fa,' +
    'lavenderblush:fff0f5,lawngreen:7cfc00,lemonchiffon:fffacd,lightblue:add8e6,lightcoral:f08080,lightcyan:e0ffff,' +
    'lightgoldenrodyellow:fafad2,lightgray:d3d3d3,lightgreen:90ee90,lightgrey:d3d3d3,lightpink:ffb6c1,lightsalmon:ffa07a,' +
    'lightseagreen:20b2aa,lightskyblue:87cefa,lightslategray:778899,lightslategrey:778899,lightsteelblue:b0c4de,' +
    'lightyellow:ffffe0,lime:00ff00,limegreen:32cd32,linen:faf0e6,magenta:ff00ff,maroon:800000,mediumaquamarine:66cdaa,' +
    'mediumblue:0000cd,mediumorchid:ba55d3,mediumpurple:9370db,mediumseagreen:3cb371,mediumslateblue:7b68ee,' +
    'mediumspringgreen:00fa9a,mediumturquoise:48d1cc,mediumvioletred:c71585,midnightblue:191970,mintcream:f5fffa,' +
    'mistyrose:ffe4e1,moccasin:ffe4b5,navajowhite:ffdead,navy:000080,oldlace:fdf5e6,olive:808000,olivedrab:6b8e23,' +
    'orange:ffa500,orangered:ff4500,orchid:da70d6,palegoldenrod:eee8aa,palegreen:98fb98,paleturquoise:afeeee,' +
    'palevioletred:db7093,papayawhip:ffefd5,peachpuff:ffdab9,peru:cd853f,pink:ffc0cb,plum:dda0dd,powderblue:b0e0e6,' +
    'purple:800080,rebeccapurple:663399,red:ff0000,rosybrown:bc8f8f,royalblue:4169e1,saddlebrown:8b4513,salmon:fa8072,' +
    'sandybrown:f4a460,seagreen:2e8b57,seashell:fff5ee,sienna:a0522d,silver:c0c0c0,skyblue:87ceeb,slateblue:6a5acd,' +
    'slategray:708090,slategrey:708090,snow:fffafa,springgreen:00ff7f,steelblue:4682b4,tan:d2b48c,teal:008080,' +
    'thistle:d8bfd8,tomato:ff6347,turquoise:40e0d0,violet:ee82ee,wheat:f5deb3,white:ffffff,whitesmoke:f5f5f5,' +
    'yellow:ffff00,yellowgreen:9acd32';
const NAMED_COLORS: Readonly<Record<string, string>> = Object.freeze(
    Object.fromEntries([
        ...NAMED_COLOR_PAIRS.split(',').map((entry) => {
            const [name, hex] = entry.split(':') as [string, string];
            return [name, `#${hex}`] as const;
        }),
        ['transparent', 'rgba(0,0,0,0)'] as const,
    ]),
);
// W3C CSS Color 4 matrices for CIE/RGB conversions.
const D50_WHITE: Vec3 = [0.3457 / 0.3585, 1.0, (1.0 - 0.3457 - 0.3585) / 0.3585];
const LAB_KAPPA = 24389 / 27; // CIE Lab piecewise linear slope constant (W3C CSS Color 4).
const LAB_EPSILON = 216 / 24389; // CIE Lab piecewise threshold constant (W3C CSS Color 4).
const D50_TO_D65: Mat3 = [
    [0.9554734527042182, -0.023098536874261423, 0.0632593086610217],
    [-0.028369706963208136, 1.0099954580058226, 0.021041398966943008],
    [0.012314001688319899, -0.020507696433477912, 1.3303659366080753],
];
const D65_TO_D50: Mat3 = [
    [1.0479298208405488, 0.022946793341019088, -0.05019222954313557],
    [0.029627815688159344, 0.990434484573249, -0.01707382502938514],
    [-0.009243058152591178, 0.015055144896577895, 0.7518742899580008],
];
const LIN_SRGB_TO_XYZ65: Mat3 = [
    [0.4123907992659595, 0.357584339383878, 0.1804807884018343],
    [0.21263900587151036, 0.715168678767756, 0.07219231536073371],
    [0.01933081871559185, 0.11919477979462599, 0.9505321522496607],
];
const XYZ65_TO_LIN_SRGB: Mat3 = [
    [3.2409699419045226, -1.537383177570094, -0.4986107602930034],
    [-0.9692436362808796, 1.8759675015077202, 0.04155505740717559],
    [0.05563007969699366, -0.20397695888897652, 1.0569715142428786],
];
const LIN_P3_TO_XYZ65: Mat3 = [
    [0.4865709486482162, 0.26566769316909306, 0.1982172852343625],
    [0.2289745640697488, 0.6917385218365064, 0.079286914093745],
    [0.0, 0.04511338185890264, 1.043944368900976],
];
const XYZ65_TO_LIN_P3: Mat3 = [
    [2.493496911941425, -0.9313836179191239, -0.40271078445071684],
    [-0.8294889695615747, 1.7626640603183463, 0.023624685841943577],
    [0.03584583024378447, -0.07617238926804182, 0.9568845240076872],
];
const LIN_A98_TO_XYZ65: Mat3 = [
    [0.5766690429101305, 0.1855582379065463, 0.1882286462349947],
    [0.29734497525053605, 0.6273635662554661, 0.07529145849399788],
    [0.02703136138641234, 0.07068885253582723, 0.9913375368376388],
];
const XYZ65_TO_LIN_A98: Mat3 = [
    [2.0415879038107465, -0.5650069742788596, -0.34473135077832956],
    [-0.9692436362808795, 1.8759675015077202, 0.04155505740717557],
    [0.013444280632031142, -0.11836239223101838, 1.0151749943912054],
];
const LIN_PROPHOTO_TO_XYZ50: Mat3 = [
    [0.7977604896723027, 0.13518583717574031, 0.0313493495815248],
    [0.2880711282292934, 0.7118432178101014, 0.00008565396060525902],
    [0.0, 0.0, 0.8251046025104601],
];
const XYZ50_TO_LIN_PROPHOTO: Mat3 = [
    [1.3457989731028281, -0.25558010007997534, -0.05110628506753401],
    [-0.5446224939028347, 1.5082327413132781, 0.02053603239147973],
    [0.0, 0.0, 1.2119675456389454],
];
const LIN_REC2020_TO_XYZ65: Mat3 = [
    [0.6369580483012914, 0.14461690358620832, 0.1688809751641721],
    [0.2627002120112671, 0.6779980715188708, 0.05930171646986196],
    [0.0, 0.028072693049087428, 1.060985057710791],
];
const XYZ65_TO_LIN_REC2020: Mat3 = [
    [1.7166511879712674, -0.35567078377639233, -0.25336628137365974],
    [-0.6666843518324892, 1.6164812366349395, 0.01576854581391113],
    [0.017639857445310783, -0.042770613257808524, 0.9421031212354738],
];
const RECTANGULAR_MIX_SPACES = new Set([
    'srgb', 'srgb-linear', 'display-p3', 'a98-rgb', 'prophoto-rgb', 'rec2020',
    'xyz', 'xyz-d50', 'xyz-d65', 'lab', 'oklab',
]);
const POLAR_MIX_SPACES = new Set(['hsl', 'hwb', 'lch', 'oklch']);
const HUE_MODES = new Set<HueMode>(['shorter', 'longer', 'increasing', 'decreasing']);
const REJECTED_COLOR_KEYWORDS = new Set([
    'currentcolor', 'inherit', 'initial', 'unset', 'revert', 'revert-layer',
]);
const UNSUPPORTED_GENERIC_FONT_FAMILIES = new Set([
    'cursive', 'fantasy', 'emoji', 'math', 'fangsong',
]);
const REJECTED_CSS_FONT_KEYWORDS = new Set([
    'currentcolor', 'inherit', 'initial', 'unset', 'revert', 'revert-layer', 'none', 'auto',
]);
const REJECTED_FONT_FAMILIES = new Set([
    ...REJECTED_CSS_FONT_KEYWORDS,
    ...UNSUPPORTED_GENERIC_FONT_FAMILIES,
]);
const UNSAFE_FONT_STACK_RE =
    /[;{}<>\\()/*@]|(?:\b(?:url|expression|image-set|javascript|vbscript|data|var)\s*[(:])/i;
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
    '--mj-bg-surface-hover': '#f1f5f9', '--mj-bg-surface-active': '#e2e8f0', '--mj-bg-overlay': '#878b95',
    '--mj-border-default': '#cbd5e1', '--mj-border-subtle': '#e2e8f0', '--mj-border-strong': '#64748b',
    '--mj-border-focus': '#0076b6', '--mj-border-error': '#ef4444',
    '--mj-text-primary': '#1e293b', '--mj-text-secondary': '#475569', '--mj-text-muted': '#475569',
    '--mj-text-disabled': '#94a3b8', '--mj-text-inverse': '#ffffff', '--mj-text-link': '#0076b6',
    '--mj-text-link-hover': '#006aa3', '--mj-text-violet': '#6d28d9',
    '--mj-brand-primary': '#0076b6', '--mj-brand-primary-hover': '#006aa3', '--mj-brand-primary-active': '#005a8a',
    '--mj-brand-primary-light': '#3395c8', '--mj-brand-secondary': '#092340', '--mj-brand-secondary-hover': '#004a71',
    '--mj-brand-on-primary': '#ffffff', '--mj-brand-on-secondary': '#ffffff',
    '--mj-brand-accent': '#0076b6', '--mj-brand-accent-hover': '#38a9d9', '--mj-brand-accent-active': '#2490c0',
    '--mj-brand-accent-subtle': '#f0faff', '--mj-brand-on-accent': '#0f172a',
    '--mj-brand-tertiary': '#06b6d4', '--mj-brand-tertiary-hover': '#0891b2', '--mj-brand-tertiary-active': '#0e7490',
    '--mj-brand-tertiary-subtle': '#ecfeff', '--mj-brand-on-tertiary': '#ffffff',
    '--mj-status-success': '#15803d', '--mj-status-success-bg': '#f0fdf4',
    '--mj-status-success-text': '#166534', '--mj-status-success-border': '#15803d',
    '--mj-status-success-hover': '#4ade80', '--mj-status-on-success': '#0f172a',
    '--mj-status-warning': '#b45309', '--mj-status-warning-bg': '#fffbeb',
    '--mj-status-warning-text': '#92400e', '--mj-status-warning-border': '#b45309',
    '--mj-status-warning-hover': '#fbbf24', '--mj-status-on-warning': '#0f172a',
    '--mj-status-error': '#dc2626', '--mj-status-error-bg': '#fef2f2',
    '--mj-status-error-text': '#b91c1c', '--mj-status-error-border': '#dc2626',
    '--mj-status-error-hover': '#f87171', '--mj-status-on-error': '#0f172a',
    '--mj-status-info': '#2563eb', '--mj-status-info-bg': '#eff6ff',
    '--mj-status-info-text': '#1d4ed8', '--mj-status-info-border': '#2563eb',
    '--mj-status-on-info': '#0f172a',
    '--mj-font-family': DEFAULT_DIAGRAM_SANS_FONT, '--mj-font-family-mono': DEFAULT_DIAGRAM_MONO_FONT,
};
const DARK_TOKENS: Readonly<Record<string, string>> = {
    '--mj-bg-page': '#0f172a', '--mj-bg-canvas': '#0f172a', '--mj-bg-surface': '#1e293b',
    '--mj-bg-surface-elevated': '#334155', '--mj-bg-surface-card': '#253347', '--mj-bg-surface-sunken': '#020617',
    '--mj-bg-surface-hover': '#475569', '--mj-bg-surface-active': '#64748b', '--mj-bg-overlay': '#090c12',
    '--mj-border-default': '#334155', '--mj-border-subtle': '#1e293b', '--mj-border-strong': '#64748b',
    '--mj-border-focus': '#2699cc', '--mj-border-error': '#f87171',
    '--mj-text-primary': '#f1f5f9', '--mj-text-secondary': '#cbd5e1', '--mj-text-muted': '#94a3b8',
    '--mj-text-disabled': '#475569', '--mj-text-inverse': '#0f172a', '--mj-text-link': '#4dabd5',
    '--mj-text-link-hover': '#80c3e1', '--mj-text-violet': '#c4b5fd',
    '--mj-brand-primary': '#4dabd5', '--mj-brand-primary-hover': '#4dabd5', '--mj-brand-primary-active': '#80c3e1',
    '--mj-brand-primary-light': '#3395c8', '--mj-brand-secondary': '#38a9d9', '--mj-brand-secondary-hover': '#004a71',
    '--mj-brand-on-primary': '#0f172a', '--mj-brand-on-secondary': '#ffffff',
    '--mj-brand-accent': '#4dabd5', '--mj-brand-accent-hover': '#bae8fd', '--mj-brand-accent-active': '#e0f4fe',
    '--mj-brand-accent-subtle': '#274056', '--mj-brand-on-accent': '#0f172a',
    '--mj-brand-tertiary': '#22d3ee', '--mj-brand-tertiary-hover': '#67e8f9', '--mj-brand-tertiary-active': '#a5f3fc',
    '--mj-brand-tertiary-subtle': '#1a3e52', '--mj-brand-on-tertiary': '#ffffff',
    '--mj-status-success': '#4ade80', '--mj-status-success-bg': '#143326',
    '--mj-status-success-text': '#86efac', '--mj-status-success-border': '#22c55e',
    '--mj-status-success-hover': '#86efac', '--mj-status-on-success': '#0f172a',
    '--mj-status-warning': '#fbbf24', '--mj-status-warning-bg': '#3b2b12',
    '--mj-status-warning-text': '#fde68a', '--mj-status-warning-border': '#f59e0b',
    '--mj-status-warning-hover': '#fcd34d', '--mj-status-on-warning': '#0f172a',
    '--mj-status-error': '#f87171', '--mj-status-error-bg': '#3d1c22',
    '--mj-status-error-text': '#fca5a5', '--mj-status-error-border': '#ef4444',
    '--mj-status-error-hover': '#fca5a5', '--mj-status-on-error': '#0f172a',
    '--mj-status-info': '#60a5fa', '--mj-status-info-bg': '#192b47',
    '--mj-status-info-text': '#93c5fd', '--mj-status-info-border': '#3b82f6',
    '--mj-status-on-info': '#0f172a',
    '--mj-font-family': DEFAULT_DIAGRAM_SANS_FONT, '--mj-font-family-mono': DEFAULT_DIAGRAM_MONO_FONT,
};

const clampByte = (n: number): number => Math.max(0, Math.min(255, Math.round(n)));
const clampUnit = (n: number): number => Math.max(0, Math.min(1, n));
const mulMat3 = (m: Mat3, v: Vec3): Vec3 => [
    m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
    m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
    m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
];

function linearize(channel: number): number {
    const s = Math.max(0, Math.min(255, channel)) / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function srgbToLinear(c: number): number {
    const abs = Math.abs(c);
    return abs <= 0.04045 ? c / 12.92 : Math.sign(c) * Math.pow((abs + 0.055) / 1.055, 2.4);
}

function linearToSrgb(c: number): number {
    const abs = Math.abs(c);
    return abs <= 0.0031308 ? c * 12.92 : Math.sign(c) * (1.055 * Math.pow(abs, 1 / 2.4) - 0.055);
}

function srgbUnitToRgba(rgb: Vec3, alpha: number): DiagramRgbaColor {
    return {
        R: clampByte(clampUnit(rgb[0]) * 255),
        G: clampByte(clampUnit(rgb[1]) * 255),
        B: clampByte(clampUnit(rgb[2]) * 255),
        A: clampUnit(alpha),
    };
}

function linearSrgbToRgba(lin: Vec3, alpha: number): DiagramRgbaColor {
    return srgbUnitToRgba([linearToSrgb(lin[0]), linearToSrgb(lin[1]), linearToSrgb(lin[2])], alpha);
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

function parseNumericComponent(token: string, pctScale: number, numScale = 1): number | null {
    if (token === 'none') return 0;
    if (token.endsWith('%')) {
        const n = Number(token.slice(0, -1));
        return Number.isFinite(n) ? (n / 100) * pctScale : null;
    }
    const n = Number(token);
    return Number.isFinite(n) ? n * numScale : null;
}

function parseAngleDeg(token: string): number | null {
    if (token === 'none') return 0;
    const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(deg|rad|grad|turn)?$/i.exec(token);
    if (!m) return null;
    const v = Number(m[1]);
    if (!Number.isFinite(v)) return null;
    const u = (m[2] ?? 'deg').toLowerCase();
    const deg = u === 'rad' ? (v * 180) / Math.PI : u === 'grad' ? v * 0.9 : u === 'turn' ? v * 360 : v;
    return ((deg % 360) + 360) % 360;
}

function hslToSrgbUnit(h: number, s: number, l: number): Vec3 {
    const hue = ((h % 360) + 360) % 360;
    const sat = clampUnit(s);
    const lit = clampUnit(l);
    const c = (1 - Math.abs(2 * lit - 1)) * sat;
    const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
    const m = lit - c / 2;
    const [r, g, b] =
        hue < 60 ? [c, x, 0] : hue < 120 ? [x, c, 0] : hue < 180 ? [0, c, x]
        : hue < 240 ? [0, x, c] : hue < 300 ? [x, 0, c] : [c, 0, x];
    return [r + m, g + m, b + m];
}

function srgbUnitToHsl(rgb: Vec3): readonly [number | null, number, number] {
    const [r, g, b] = rgb;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    const l = (max + min) / 2;
    if (d < ACHROMATIC_EPSILON) return [null, 0, l];
    const s = d / (1 - Math.abs(2 * l - 1));
    const hRaw = max === r ? ((g - b) / d + (g < b ? 6 : 0)) * 60 : max === g ? ((b - r) / d + 2) * 60 : ((r - g) / d + 4) * 60;
    return [((hRaw % 360) + 360) % 360, s, l];
}

function hwbToSrgbUnit(h: number, w: number, b: number): Vec3 {
    const wc = Math.max(0, w), bc = Math.max(0, b);
    if (wc + bc >= 1) {
        const gray = wc / (wc + bc);
        return [gray, gray, gray];
    }
    const pure = hslToSrgbUnit(h, 1, 0.5);
    const scale = 1 - wc - bc;
    return [pure[0] * scale + wc, pure[1] * scale + wc, pure[2] * scale + wc];
}

function srgbUnitToHwb(rgb: Vec3): readonly [number | null, number, number] {
    const [h] = srgbUnitToHsl(rgb);
    const w = Math.min(rgb[0], rgb[1], rgb[2]);
    const b = 1 - Math.max(rgb[0], rgb[1], rgb[2]);
    return [w + b >= 1 - ACHROMATIC_EPSILON ? null : h, w, b];
}

function labToLinSrgb(L: number, a: number, b: number): Vec3 {
    const f1 = (L + 16) / 116;
    const f0 = a / 500 + f1;
    const f2 = f1 - b / 200;
    const x = f0 ** 3 > LAB_EPSILON ? f0 ** 3 : (116 * f0 - 16) / LAB_KAPPA;
    const y = L > LAB_KAPPA * LAB_EPSILON ? ((L + 16) / 116) ** 3 : L / LAB_KAPPA;
    const z = f2 ** 3 > LAB_EPSILON ? f2 ** 3 : (116 * f2 - 16) / LAB_KAPPA;
    const xyz50: Vec3 = [x * D50_WHITE[0], y * D50_WHITE[1], z * D50_WHITE[2]];
    return mulMat3(XYZ65_TO_LIN_SRGB, mulMat3(D50_TO_D65, xyz50));
}

function linSrgbToLab(lin: Vec3): Vec3 {
    const xyz50 = mulMat3(D65_TO_D50, mulMat3(LIN_SRGB_TO_XYZ65, lin));
    const f = (v: number) => (v > LAB_EPSILON ? Math.cbrt(v) : (LAB_KAPPA * v + 16) / 116);
    const fx = f(xyz50[0] / D50_WHITE[0]), fy = f(xyz50[1] / D50_WHITE[1]), fz = f(xyz50[2] / D50_WHITE[2]);
    return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

function oklabToLinSrgb(L: number, a: number, b: number): Vec3 {
    const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
    const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
    const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
    const l = l_ ** 3, m = m_ ** 3, s = s_ ** 3;
    return [
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
    ];
}

function linSrgbToOklab(lin: Vec3): Vec3 {
    const l = Math.cbrt(0.4122214708 * lin[0] + 0.5363325363 * lin[1] + 0.0514459929 * lin[2]);
    const m = Math.cbrt(0.2119034982 * lin[0] + 0.6806995451 * lin[1] + 0.1073969566 * lin[2]);
    const s = Math.cbrt(0.0883024619 * lin[0] + 0.2817188376 * lin[1] + 0.6299787005 * lin[2]);
    return [
        0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
    ];
}

function predefinedSpaceToLinSrgb(space: string, c: Vec3): Vec3 | null {
    const gamma = (v: number, exp: number) => Math.sign(v) * Math.pow(Math.abs(v), exp);
    switch (space) {
        case 'srgb': return [srgbToLinear(c[0]), srgbToLinear(c[1]), srgbToLinear(c[2])];
        case 'srgb-linear': return c;
        case 'display-p3': return mulMat3(XYZ65_TO_LIN_SRGB, mulMat3(LIN_P3_TO_XYZ65, [srgbToLinear(c[0]), srgbToLinear(c[1]), srgbToLinear(c[2])]));
        case 'a98-rgb': return mulMat3(XYZ65_TO_LIN_SRGB, mulMat3(LIN_A98_TO_XYZ65, [gamma(c[0], 563 / 256), gamma(c[1], 563 / 256), gamma(c[2], 563 / 256)]));
        case 'prophoto-rgb': {
            const pp = (v: number) => (Math.abs(v) <= 16 / 512 ? v / 16 : gamma(v, 1.8));
            return mulMat3(XYZ65_TO_LIN_SRGB, mulMat3(D50_TO_D65, mulMat3(LIN_PROPHOTO_TO_XYZ50, [pp(c[0]), pp(c[1]), pp(c[2])])));
        }
        case 'rec2020': {
            const r20 = (v: number) => (Math.abs(v) < 0.08145 ? v / 4.5 : Math.sign(v) * Math.pow((Math.abs(v) + 0.09929682680944) / 1.09929682680944, 1 / 0.45));
            return mulMat3(XYZ65_TO_LIN_SRGB, mulMat3(LIN_REC2020_TO_XYZ65, [r20(c[0]), r20(c[1]), r20(c[2])]));
        }
        case 'xyz':
        case 'xyz-d65': return mulMat3(XYZ65_TO_LIN_SRGB, c);
        case 'xyz-d50': return mulMat3(XYZ65_TO_LIN_SRGB, mulMat3(D50_TO_D65, c));
        default: return null;
    }
}

function linSrgbToPredefinedSpace(space: string, lin: Vec3): Vec3 {
    const gamma = (v: number, exp: number) => Math.sign(v) * Math.pow(Math.abs(v), exp);
    switch (space) {
        case 'srgb': return [linearToSrgb(lin[0]), linearToSrgb(lin[1]), linearToSrgb(lin[2])];
        case 'srgb-linear': return lin;
        case 'display-p3': {
            const p = mulMat3(XYZ65_TO_LIN_P3, mulMat3(LIN_SRGB_TO_XYZ65, lin));
            return [linearToSrgb(p[0]), linearToSrgb(p[1]), linearToSrgb(p[2])];
        }
        case 'a98-rgb': {
            const a = mulMat3(XYZ65_TO_LIN_A98, mulMat3(LIN_SRGB_TO_XYZ65, lin));
            return [gamma(a[0], 256 / 563), gamma(a[1], 256 / 563), gamma(a[2], 256 / 563)];
        }
        case 'prophoto-rgb': {
            const p = mulMat3(XYZ50_TO_LIN_PROPHOTO, mulMat3(D65_TO_D50, mulMat3(LIN_SRGB_TO_XYZ65, lin)));
            const inv = (v: number) => (Math.abs(v) < 1 / 512 ? 16 * v : gamma(v, 1 / 1.8));
            return [inv(p[0]), inv(p[1]), inv(p[2])];
        }
        case 'rec2020': {
            const r = mulMat3(XYZ65_TO_LIN_REC2020, mulMat3(LIN_SRGB_TO_XYZ65, lin));
            const inv = (v: number) => (Math.abs(v) < 0.0181 ? 4.5 * v : Math.sign(v) * (1.09929682680944 * Math.pow(Math.abs(v), 0.45) - 0.09929682680944));
            return [inv(r[0]), inv(r[1]), inv(r[2])];
        }
        case 'xyz-d50': return mulMat3(D65_TO_D50, mulMat3(LIN_SRGB_TO_XYZ65, lin));
        default: return mulMat3(LIN_SRGB_TO_XYZ65, lin);
    }
}

function parseColorFunctionArgs(body: string, allowComma: boolean): { Chans: string[]; Alpha: number } | null {
    const slashParts = body.split('/');
    if (slashParts.length > 2) return null;
    const hasComma = body.includes(',');
    if (hasComma && (!allowComma || slashParts.length === 2)) return null;
    const chans = hasComma
        ? slashParts[0]!.split(',').map((s) => s.trim())
        : slashParts[0]!.trim().split(/\s+/);
    if (chans.some((c) => !c)) return null;
    const alphaRaw = slashParts[1]?.trim() ?? (hasComma && chans.length === 4 ? chans.pop() : undefined);
    if (slashParts.length === 2 && !alphaRaw) return null;
    const alpha = alphaRaw === undefined ? 1 : parseNumericComponent(alphaRaw, 1, 1);
    return alpha === null ? null : { Chans: chans, Alpha: clampUnit(alpha) };
}

function parseModernColorFn(fn: string, chans: readonly string[], alpha: number): DiagramRgbaColor | null {
    if (fn === 'color') {
        if (chans.length !== 4) return null;
        const c0 = parseNumericComponent(chans[1]!, 1, 1);
        const c1 = parseNumericComponent(chans[2]!, 1, 1);
        const c2 = parseNumericComponent(chans[3]!, 1, 1);
        if (c0 === null || c1 === null || c2 === null) return null;
        const lin = predefinedSpaceToLinSrgb(chans[0]!, [c0, c1, c2]);
        return lin ? linearSrgbToRgba(lin, alpha) : null;
    }
    if (chans.length !== 3) return null;
    if (fn === 'hwb') {
        const h = parseAngleDeg(chans[0]!), w = parseNumericComponent(chans[1]!, 1, 0.01), b = parseNumericComponent(chans[2]!, 1, 0.01);
        return h === null || w === null || b === null ? null : srgbUnitToRgba(hwbToSrgbUnit(h, w, b), alpha);
    }
    if (fn === 'lab' || fn === 'oklab') {
        const isOk = fn === 'oklab';
        const L = parseNumericComponent(chans[0]!, isOk ? 1 : 100, 1);
        const a = parseNumericComponent(chans[1]!, isOk ? 0.4 : 125, 1);
        const b = parseNumericComponent(chans[2]!, isOk ? 0.4 : 125, 1);
        if (L === null || a === null || b === null) return null;
        const clampedL = isOk ? clampUnit(L) : Math.max(0, L);
        return linearSrgbToRgba(isOk ? oklabToLinSrgb(clampedL, a, b) : labToLinSrgb(clampedL, a, b), alpha);
    }
    const isOk = fn === 'oklch';
    const L = parseNumericComponent(chans[0]!, isOk ? 1 : 100, 1);
    const C = parseNumericComponent(chans[1]!, isOk ? 0.4 : 150, 1);
    const H = parseAngleDeg(chans[2]!);
    if (L === null || C === null || H === null) return null;
    const rad = (H * Math.PI) / 180, chroma = Math.max(0, C);
    const clampedL = isOk ? clampUnit(L) : Math.max(0, L);
    const a = chroma * Math.cos(rad), b = chroma * Math.sin(rad);
    return linearSrgbToRgba(isOk ? oklabToLinSrgb(clampedL, a, b) : labToLinSrgb(clampedL, a, b), alpha);
}

/** Parses concrete `#hex`, all 148 CSS named colors, `rgb/rgba()`, `hsl/hsla()`, `hwb()`, `lab()`, `lch()`, `oklab()`, `oklch()`, and `color()`. */
export function ParseDiagramColorRgba(color: string): DiagramRgbaColor | null {
    const raw = color.trim().toLowerCase();
    if (!raw || REJECTED_COLOR_KEYWORDS.has(raw)) return null;
    if (Object.hasOwn(NAMED_COLORS, raw)) {
        return raw === 'transparent' ? { R: 0, G: 0, B: 0, A: 0 } : ParseDiagramColorRgba(NAMED_COLORS[raw]!);
    }
    if (raw.startsWith('#')) return parseHexRgba(raw.slice(1));
    const fnMatch = /^(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(([^()]+)\)$/.exec(raw);
    if (!fnMatch) return null;
    const fn = fnMatch[1]!;
    const parsed = parseColorFunctionArgs(fnMatch[2]!.trim(), fn.startsWith('rgb') || fn.startsWith('hsl'));
    if (!parsed) return null;
    const { Chans: chans, Alpha: alpha } = parsed;
    if (fn.startsWith('rgb')) {
        if (chans.length !== 3) return null;
        const rgb = chans.map((c) => parseNumericComponent(c, 255, 1));
        return rgb.some((c) => c === null) ? null : { R: clampByte(rgb[0]!), G: clampByte(rgb[1]!), B: clampByte(rgb[2]!), A: alpha };
    }
    if (fn.startsWith('hsl')) {
        if (chans.length !== 3) return null;
        const h = parseAngleDeg(chans[0]!), s = parseNumericComponent(chans[1]!, 1, 0.01), l = parseNumericComponent(chans[2]!, 1, 0.01);
        return h === null || s === null || l === null ? null : srgbUnitToRgba(hslToSrgbUnit(h, s, l), alpha);
    }
    return parseModernColorFn(fn, chans, alpha);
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

function interpolateHue(h1: number | null, h2: number | null, t: number, mode: HueMode): number {
    if (h1 === null && h2 === null) return 0;
    if (h1 === null) return h2!;
    if (h2 === null) return h1;
    let a = ((h1 % 360) + 360) % 360;
    let b = ((h2 % 360) + 360) % 360;
    const d = b - a;
    if (mode === 'shorter') {
        if (d > 180) a += 360;
        else if (d < -180) b += 360;
    } else if (mode === 'longer') {
        if (d > 0 && d < 180) a += 360;
        else if (d > -180 && d <= 0) b += 360;
    } else if (mode === 'increasing') {
        if (b < a) b += 360;
    } else if (a < b) {
        a += 360;
    }
    return (((a * (1 - t) + b * t) % 360) + 360) % 360;
}

type MixCoords = readonly [number | null, number, number | null];

function rgbaToMixCoords(c: DiagramRgbaColor, space: string): MixCoords {
    const unit: Vec3 = [c.R / 255, c.G / 255, c.B / 255];
    if (space === 'srgb') return unit;
    if (space === 'hsl') return srgbUnitToHsl(unit);
    if (space === 'hwb') return srgbUnitToHwb(unit);
    const lin: Vec3 = [srgbToLinear(unit[0]), srgbToLinear(unit[1]), srgbToLinear(unit[2])];
    if (space === 'lab') return linSrgbToLab(lin);
    if (space === 'oklab') return linSrgbToOklab(lin);
    if (space === 'lch' || space === 'oklch') {
        const [L, a, b] = space === 'oklch' ? linSrgbToOklab(lin) : linSrgbToLab(lin);
        const C = Math.hypot(a, b);
        const H = C < ACHROMATIC_EPSILON ? null : (((Math.atan2(b, a) * 180) / Math.PI) % 360 + 360) % 360;
        return [L, C, H];
    }
    return linSrgbToPredefinedSpace(space, lin);
}

function mixCoordsToRgba(space: string, v: Vec3, alpha: number): DiagramRgbaColor {
    if (space === 'srgb') return srgbUnitToRgba(v, alpha);
    if (space === 'hsl') return srgbUnitToRgba(hslToSrgbUnit(v[0], v[1], v[2]), alpha);
    if (space === 'hwb') return srgbUnitToRgba(hwbToSrgbUnit(v[0], v[1], v[2]), alpha);
    if (space === 'lab') return linearSrgbToRgba(labToLinSrgb(v[0], v[1], v[2]), alpha);
    if (space === 'oklab') return linearSrgbToRgba(oklabToLinSrgb(v[0], v[1], v[2]), alpha);
    if (space === 'lch' || space === 'oklch') {
        const rad = (v[2] * Math.PI) / 180;
        const a = v[1] * Math.cos(rad), b = v[1] * Math.sin(rad);
        return linearSrgbToRgba(space === 'oklch' ? oklabToLinSrgb(v[0], a, b) : labToLinSrgb(v[0], a, b), alpha);
    }
    return linearSrgbToRgba(predefinedSpaceToLinSrgb(space, v)!, alpha);
}

function parseColorMixSpace(spec: string): { Space: string; HueMode: HueMode; Polar: boolean } | null {
    const m = /^in\s+([\w-]+)(?:\s+(\w+)\s+hue)?$/i.exec(spec.trim());
    if (!m) return null;
    const space = m[1]!.toLowerCase();
    const rawHue = m[2]?.toLowerCase() as HueMode | undefined;
    if (RECTANGULAR_MIX_SPACES.has(space)) {
        return rawHue ? null : { Space: space, HueMode: 'shorter', Polar: false };
    }
    if (POLAR_MIX_SPACES.has(space) && (!rawHue || HUE_MODES.has(rawHue))) {
        return { Space: space, HueMode: rawHue ?? 'shorter', Polar: true };
    }
    return null;
}

function evalColorMix(
    spaceSpec: { Space: string; HueMode: HueMode; Polar: boolean },
    rawA: string,
    rawB: string,
    appearance: DiagramAppearance,
    tokens: Readonly<Record<string, string>>,
    path: string,
    depth: number,
    seen: ReadonlySet<string>,
): DiagramRgbaColor {
    const a = parseMixStop(rawA);
    const b = parseMixStop(rawB);
    if ((a.Pct !== undefined && (a.Pct < 0 || a.Pct > 1)) || (b.Pct !== undefined && (b.Pct < 0 || b.Pct > 1))) {
        throw new Error(`${path}: color-mix percentage out of range`);
    }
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
    const v1 = rgbaToMixCoords(c1, spaceSpec.Space);
    const v2 = rgbaToMixCoords(c2, spaceSpec.Space);
    const premul = (x1: number, x2: number): number => (x1 * c1.A * w1 + x2 * c2.A * w2) / denom;
    const hueIdx: 0 | 2 | null = spaceSpec.Space === 'hsl' || spaceSpec.Space === 'hwb' ? 0 : spaceSpec.Polar ? 2 : null;
    const mixed: [number, number, number] = [0, 0, 0];
    for (const i of [0, 1, 2] as const) {
        mixed[i] = i === hueIdx
            ? interpolateHue(v1[i] ?? null, v2[i] ?? null, w2, spaceSpec.HueMode)
            : premul(v1[i] ?? 0, v2[i] ?? 0);
    }
    return mixCoordsToRgba(spaceSpec.Space, mixed, outA);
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
    if (fn === 'color-mix' && parts.length === 3) {
        const spaceSpec = parseColorMixSpace(parts[0]!);
        if (spaceSpec) return evalColorMix(spaceSpec, parts[1]!, parts[2]!, appearance, tokens, path, depth + 1, seen);
    }
    if (/^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)$/.test(fn) && /var\s*\(/i.test(call[2]!)) {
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

/** Ensures a color string is already an opaque concrete hex literal (`#rgb` or `#rrggbb`) with no alpha or CSS functions. */
export function AssertConcreteCssColor(color: string, path = 'Color'): string {
    if (typeof color !== 'string') throw new Error(`${path}: invalid concrete color`);
    const t = color.trim();
    if (/^(?:var|color-mix|light-dark|url|expression)\(/i.test(t) || REJECTED_COLOR_KEYWORDS.has(t.toLowerCase())) {
        throw new Error(`${path}: non-concrete CSS color "${t}" rejected at serialization`);
    }
    if (/^#[\da-f]{6}$/i.test(t)) return t.toLowerCase();
    if (/^#[\da-f]{3}$/i.test(t)) {
        const h = t.slice(1).toLowerCase();
        return `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`;
    }
    if (/^#(?:[\da-f]{4}|[\da-f]{8})$/i.test(t) || t.toLowerCase() === 'transparent') {
        throw new Error(`${path}: translucent CSS color "${t}" rejected at serialization`);
    }
    throw new Error(`${path}: non-concrete or non-hex CSS color "${t}" rejected at serialization`);
}

interface ParsedFontStack {
    Stack: string;
    Cleaned: string[];
    PrimaryFamily: string;
    StandardFace?: DiagramStandardFontFace;
    FirstKnownIndex: number;
    FirstDirectIndex: number;
    HasDirectFace: boolean;
    LeadingDroppedGeneric?: string;
}

function classifyStandardFace(lower: string): DiagramStandardFontFace | undefined {
    if (KNOWN_MONO.has(lower)) return 'Courier';
    if (KNOWN_SERIF.has(lower)) return 'Times-Roman';
    if (KNOWN_SANS.has(lower)) return 'Helvetica';
    return undefined;
}

function parseFontStack(
    rawStack: string,
    cssTokens: Readonly<Record<string, string>>,
    path: string,
    dropUnsupportedGenerics = false,
): ParsedFontStack {
    const stack = expandInlineVars(rawStack.trim(), cssTokens, path, 0, new Set()).trim();
    if (!stack || stack.length > MAX_FONT_STACK_LENGTH || UNSAFE_FONT_STACK_RE.test(stack)) {
        throw new Error(`${path}: unsupported or unsafe font stack`);
    }
    const cleaned: string[] = [];
    let standardFace: DiagramStandardFontFace | undefined;
    let firstKnownIndex = -1;
    let firstDirectIndex = -1;
    let droppedGeneric: string | undefined;
    let leadingDroppedGeneric: string | undefined;
    for (const raw of stack.split(',').map((s) => s.trim())) {
        const q = /^'([^']+)'$|^"([^"]+)"$/.exec(raw);
        const fam = q ? (q[1] ?? q[2] ?? '').trim() : raw;
        const lower = fam.toLowerCase();
        const invalidFormat =
            (!q && /['"]/.test(raw)) ||
            !fam ||
            fam.startsWith('--') ||
            !/^[a-zA-Z0-9-][a-zA-Z0-9 .-]*$/.test(fam) ||
            !/[a-zA-Z]/.test(fam) ||
            /^\d+(?:\.\d+)?(?:px|pt|em|rem|vh|vw)$/i.test(fam) ||
            REJECTED_CSS_FONT_KEYWORDS.has(lower) ||
            (!dropUnsupportedGenerics && REJECTED_FONT_FAMILIES.has(lower));
        if (invalidFormat) throw new Error(`${path}: unsupported font family "${fam || raw}"`);
        if (dropUnsupportedGenerics && UNSUPPORTED_GENERIC_FONT_FAMILIES.has(lower)) {
            droppedGeneric ??= fam;
            if (cleaned.length === 0) leadingDroppedGeneric ??= fam;
            continue;
        }
        const idx = cleaned.length;
        if (firstDirectIndex < 0 && Object.hasOwn(DIRECT_PDF_FACES, lower)) firstDirectIndex = idx;
        if (!standardFace) {
            const face = classifyStandardFace(lower);
            if (face) {
                standardFace = face;
                firstKnownIndex = idx;
            }
        }
        cleaned.push(fam.includes(' ') ? `'${fam}'` : fam);
    }
    if (cleaned.length === 0) {
        throw new Error(`${path}: unsupported font family "${droppedGeneric ?? stack}"`);
    }
    return {
        Stack: stack,
        Cleaned: cleaned,
        PrimaryFamily: cleaned[0]!.replace(/^'|'$/g, ''),
        StandardFace: standardFace,
        FirstKnownIndex: firstKnownIndex,
        FirstDirectIndex: firstDirectIndex,
        HasDirectFace: firstDirectIndex >= 0,
        LeadingDroppedGeneric: leadingDroppedGeneric,
    };
}

function fallbackFamiliesForFace(face: DiagramStandardFontFace): readonly string[] {
    if (face === 'Courier') return ["'Courier New'", 'Courier', 'monospace'];
    if (face === 'Times-Roman') return ["'Times New Roman'", 'Times', 'serif'];
    return ['Helvetica', 'Arial', 'sans-serif'];
}

function minimalFallbackFamilyForFace(face: DiagramStandardFontFace): string {
    if (face === 'Courier') return 'monospace';
    if (face === 'Times-Roman') return 'serif';
    return 'sans-serif';
}

function fitFontFamiliesToLimit(
    families: readonly string[],
    requiredIndices: ReadonlySet<number>,
    maxLen: number,
): string[] | null {
    const selected = new Set<number>(requiredIndices);
    let curLen = 0;
    let count = 0;
    for (let i = 0; i < families.length; i++) {
        if (!selected.has(i)) continue;
        curLen += (count > 0 ? 2 : 0) + families[i]!.length;
        count++;
    }
    if (curLen > maxLen) return null;
    for (let i = 0; i < families.length; i++) {
        if (selected.has(i)) continue;
        const addedLen = (selected.size > 0 ? 2 : 0) + families[i]!.length;
        if (curLen + addedLen > maxLen) break;
        selected.add(i);
        curLen += addedLen;
    }
    return families.filter((_, i) => selected.has(i));
}

function buildFittedFallbackStack(
    cleaned: readonly string[],
    targetFace: DiagramStandardFontFace,
): string {
    const fullFallback = fallbackFamiliesForFace(targetFace);
    const fullCombined = [...cleaned, ...fullFallback];
    const fullRequired = new Set<number>([0]);
    for (let i = cleaned.length; i < fullCombined.length; i++) fullRequired.add(i);
    const fittedFull = fitFontFamiliesToLimit(fullCombined, fullRequired, MAX_FONT_STACK_LENGTH);
    if (fittedFull) return fittedFull.join(', ');

    const minCombined = [...cleaned, minimalFallbackFamilyForFace(targetFace)];
    const fittedMin = fitFontFamiliesToLimit(minCombined, new Set([0, cleaned.length]), MAX_FONT_STACK_LENGTH);
    return (fittedMin ?? fullCombined).join(', ');
}

/** Validates a CSS font stack, resolves `var(--mj-*)` tokens, and reports standard PDF font substitutions. */
export function ValidateDiagramFontStack(
    rawStack: string,
    cssTokens: Readonly<Record<string, string>> = LIGHT_TOKENS,
    path = 'FontFamily',
): DiagramResolvedFontStack {
    const parsed = parseFontStack(rawStack, cssTokens, path, false);
    if (!parsed.StandardFace || !parsed.HasDirectFace) {
        throw new Error(`${path}: font stack "${parsed.Stack}" lacks a supported portable fallback family`);
    }
    return {
        Stack: parsed.Cleaned.join(', '),
        PrimaryFamily: parsed.PrimaryFamily,
        StandardFace: parsed.StandardFace,
        Substitution:
            DIRECT_PDF_FACES[parsed.PrimaryFamily.toLowerCase()] === parsed.StandardFace
                ? undefined
                : `${parsed.PrimaryFamily} -> ${parsed.StandardFace}`,
    };
}

function resolveThemeFontStack(
    rawStack: string,
    isMonoSlot: boolean,
    cssTokens: Readonly<Record<string, string>>,
    path: string,
): DiagramResolvedFontStack {
    const parsed = parseFontStack(rawStack, cssTokens, path, true);
    const withLeadingSub = (res: DiagramResolvedFontStack): DiagramResolvedFontStack =>
        res.Substitution || !parsed.LeadingDroppedGeneric
            ? res
            : { ...res, Substitution: `${parsed.LeadingDroppedGeneric} -> ${res.StandardFace}` };
    if (parsed.StandardFace && parsed.HasDirectFace) {
        const joined = parsed.Cleaned.join(', ');
        if (joined.length <= MAX_FONT_STACK_LENGTH) {
            return withLeadingSub({
                Stack: joined,
                PrimaryFamily: parsed.PrimaryFamily,
                StandardFace: parsed.StandardFace,
                Substitution:
                    DIRECT_PDF_FACES[parsed.PrimaryFamily.toLowerCase()] === parsed.StandardFace
                        ? undefined
                        : `${parsed.PrimaryFamily} -> ${parsed.StandardFace}`,
            });
        }
        const required = new Set<number>([0, parsed.FirstDirectIndex]);
        if (parsed.FirstKnownIndex >= 0) required.add(parsed.FirstKnownIndex);
        const fitted = fitFontFamiliesToLimit(parsed.Cleaned, required, MAX_FONT_STACK_LENGTH);
        const finalStack = fitted ? fitted.join(', ') : buildFittedFallbackStack(parsed.Cleaned, parsed.StandardFace);
        return withLeadingSub(ValidateDiagramFontStack(finalStack, {}, path));
    }
    const targetFace: DiagramStandardFontFace =
        parsed.StandardFace ??
        (isMonoSlot || parsed.Cleaned.some((f) => /\bmono\b/i.test(f))
            ? 'Courier'
            : parsed.Cleaned.some((f) => /\bserif\b/i.test(f) && !/\bsans\b/i.test(f))
              ? 'Times-Roman'
              : 'Helvetica');
    return withLeadingSub(ValidateDiagramFontStack(buildFittedFallbackStack(parsed.Cleaned, targetFace), {}, path));
}

function mixToTargetLuminance(baseHex: string, targetL: number): string {
    const baseL = ComputeDiagramRelativeLuminance(baseHex) ?? 0.5;
    const ink = targetL >= baseL ? '#ffffff' : '#000000';
    let lo = 0;
    let hi = 1;
    let best = baseHex;
    let bestErr = Math.abs(baseL - targetL);
    for (let i = 0; i < CONTRAST_SEARCH_STEPS; i++) {
        const mid = (lo + hi) / 2;
        const cand = MixDiagramColors(ink, baseHex, mid);
        const l = ComputeDiagramRelativeLuminance(cand) ?? baseL;
        const err = Math.abs(l - targetL);
        if (err < bestErr) {
            bestErr = err;
            best = cand;
        }
        if ((targetL >= baseL && l < targetL) || (targetL < baseL && l > targetL)) lo = mid;
        else hi = mid;
    }
    return best;
}

function grayAtLuminance(targetL: number): string {
    const clamped = clampUnit(targetL);
    const ch = clampByte(linearToSrgb(clamped) * 255);
    return FormatDiagramHexColor({ R: ch, G: ch, B: ch });
}

function searchOptimalMixedBackdropColor(
    fgHex: string,
    backgrounds: readonly string[],
    worst: (fg: string) => number,
): string {
    const lums = backgrounds
        .map((bg) => ComputeDiagramRelativeLuminance(bg) ?? 0.5)
        .sort((a, b) => a - b);
    const candidates: string[] = ['#ffffff', '#000000'];
    for (let i = 0; i < lums.length - 1; i++) {
        const loL = lums[i]!;
        const hiL = lums[i + 1]!;
        const optL = Math.sqrt((loL + 0.05) * (hiL + 0.05)) - 0.05;
        if (optL > 0 && optL < 1) {
            candidates.push(mixToTargetLuminance(fgHex, optL), grayAtLuminance(optL));
        }
    }
    let best = candidates[0]!;
    let bestScore = worst(best);
    for (let i = 1; i < candidates.length; i++) {
        const score = worst(candidates[i]!);
        if (score > bestScore) {
            bestScore = score;
            best = candidates[i]!;
        }
    }
    return best;
}

/** Adjusts `fgHex` toward high-contrast ink when its WCAG contrast against any background falls below `minRatio`. */
export function EnsureDiagramContrast(fgHex: string, backgrounds: readonly string[], minRatio: number): string {
    const worst = (fg: string) => Math.min(...backgrounds.map((bg) => ComputeDiagramContrastRatio(fg, bg)));
    if (worst(fgHex) >= minRatio) return fgHex;
    const whiteScore = worst('#ffffff');
    const darkSlateScore = worst('#0f172a');
    const blackScore = worst('#000000');
    const ink =
        whiteScore >= darkSlateScore && whiteScore >= minRatio
            ? '#ffffff'
            : darkSlateScore >= minRatio
              ? '#0f172a'
              : blackScore >= minRatio
                ? '#000000'
                : undefined;
    if (!ink) return searchOptimalMixedBackdropColor(fgHex, backgrounds, worst);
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
    return worst(best) >= minRatio ? best : searchOptimalMixedBackdropColor(fgHex, backgrounds, worst);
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
        Border: enforce ? EnsureDiagramContrast(Border, [surface, Fill], MIN_GRAPHICAL_CONTRAST_RATIO) : Border,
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
        default: st(accent, {
            Fill: surface,
            Text: ft(textSec, surface),
            Border: enforce ? EnsureDiagramContrast(border, [surface, card], MIN_GRAPHICAL_CONTRAST_RATIO) : border,
        }),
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

function resolveSingleConcreteCssToken(
    key: string,
    rawVal: string,
    appearance: DiagramAppearance,
    rawTokens: Readonly<Record<string, string>>,
    compositeBg: string,
): string | undefined {
    try {
        return ResolveConcreteColor(rawVal, appearance, rawTokens, compositeBg, key);
    } catch {
        // Fall through to check concrete channel lists or portable font stacks.
    }
    try {
        const expanded = expandInlineVars(rawVal.trim(), rawTokens, key, 0, new Set([key])).trim();
        if (CONCRETE_CHANNEL_VALUE_RE.test(expanded)) return expanded;
        return ValidateDiagramFontStack(expanded, {}, key).Stack;
    } catch {
        return undefined;
    }
}

function buildConcreteCssTokenTable(
    rawTokens: Readonly<Record<string, string>>,
    appearance: DiagramAppearance,
    compositeBg: string,
    overrides: Readonly<Record<string, string>>,
): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [key, rawVal] of Object.entries(rawTokens)) {
        const resolved = resolveSingleConcreteCssToken(key, rawVal, appearance, rawTokens, compositeBg);
        if (resolved !== undefined) out[key] = resolved;
    }
    for (const [key, val] of Object.entries(overrides)) out[key] = val;
    return out;
}

function assertConcreteCssTokenValue(value: string, path: string): string {
    if (typeof value !== 'string') throw new Error(`${path}: invalid concrete CSS token`);
    const trimmed = value.trim();
    if (!trimmed) throw new Error(`${path}: empty concrete CSS token`);
    if (/^#[\da-f]{3}$|^#[\da-f]{6}$/i.test(trimmed)) return AssertConcreteCssColor(trimmed, path);
    if (CONCRETE_CHANNEL_VALUE_RE.test(trimmed)) return trimmed;
    return ValidateDiagramFontStack(trimmed, {}, path).Stack;
}

const STRICT_EXPORT_LITERAL_COLOR_RE = /^(?:#[0-9a-f]{3,8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\))$/i;

function assertStrictExportLiteralTokens(tokens: DiagramThemeTokens | undefined): DiagramThemeTokens | undefined {
    if (!tokens) return undefined;
    const out: DiagramThemeTokens = {};
    for (const [key, raw] of Object.entries(tokens) as Array<[keyof DiagramThemeTokens, string | undefined]>) {
        if (raw === undefined) continue;
        const trimmed = raw.trim();
        if (!trimmed) continue;
        if (/var\s*\(|currentColor|url\s*\(/i.test(trimmed)) {
            throw new Error(`Unresolved CSS color "${raw}" is forbidden in standalone diagram export.`);
        }
        if (!STRICT_EXPORT_LITERAL_COLOR_RE.test(trimmed)) {
            throw new Error(`Unsupported export color "${raw}"; expected literal hex or rgb/rgba color.`);
        }
        out[key] = trimmed;
    }
    return out;
}

/** Resolves a stylesheet-free concrete theme from appearance, Brand Kit, computed tokens, and overrides. */
export function ResolveDiagramExportTheme(options?: DiagramThemeResolutionOptions): DiagramResolvedTheme;
export function ResolveDiagramExportTheme(appearance: DiagramAppearance, tokens?: DiagramThemeTokens): DiagramResolvedTheme;
export function ResolveDiagramExportTheme(
    optionsOrAppearance: DiagramThemeResolutionOptions | DiagramAppearance = {},
    tokensArg?: DiagramThemeTokens,
): DiagramResolvedTheme {
    const options: DiagramThemeResolutionOptions =
        typeof optionsOrAppearance === 'string'
            ? {
                  Appearance: optionsOrAppearance,
                  TokenOverrides: assertStrictExportLiteralTokens(tokensArg),
              }
            : optionsOrAppearance;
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

    const heading = resolveThemeFontStack(options.HeadingFont ?? brand?.HeadingFont ?? 'var(--mj-font-family)', false, tokens, 'Theme.HeadingFont');
    const body = resolveThemeFontStack(options.BodyFont ?? brand?.BodyFont ?? 'var(--mj-font-family)', false, tokens, 'Theme.BodyFont');
    const mono = resolveThemeFontStack(options.MonoFont ?? brand?.MonoFont ?? 'var(--mj-font-family-mono)', true, tokens, 'Theme.MonoFont');
    const FontSubstitutions = [
        ...new Set([heading.Substitution, body.Substitution, mono.Substitution].filter((s): s is string => Boolean(s))),
    ];
    const { Tones, Statuses } = buildPalettes(
        appearance, Surface, SurfaceCard, SurfaceSunken, TextSecondary, Border, Accent, tokens, enforce,
    );
    const CssTokens = buildConcreteCssTokenTable(tokens, appearance, Surface, {
        '--mj-bg-canvas': Background, '--mj-bg-surface': Surface, '--mj-bg-surface-card': SurfaceCard,
        '--mj-bg-surface-sunken': SurfaceSunken, '--mj-brand-primary': Primary, '--mj-brand-accent': Accent,
        '--mj-text-primary': TextPrimary, '--mj-text-secondary': TextSecondary, '--mj-text-muted': TextMuted,
        '--mj-border-default': Border, '--mj-border-strong': BorderStrong,
        '--mj-font-family': body.Stack, '--mj-font-family-mono': mono.Stack,
    });
    return {
        Appearance: appearance,
        Background, Surface, SurfaceCard, SurfaceSunken, Border, BorderStrong,
        TextPrimary, TextSecondary, TextMuted, Primary, Accent, EdgeStroke,
        NoteFill: Tones.warning.Fill,
        NoteBorder: Tones.warning.Border,
        NoteText: Tones.warning.Text,
        HeadingFont: heading.Stack, BodyFont: body.Stack, MonoFont: mono.Stack,
        Tones, Statuses, FontSubstitutions, CssTokens,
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
    if (!theme.CssTokens || typeof theme.CssTokens !== 'object' || Array.isArray(theme.CssTokens)) {
        throw new Error('Theme.CssTokens: missing token table');
    }
    for (const [key, val] of Object.entries(theme.CssTokens)) {
        if (!/^--[\w-]+$/.test(key)) throw new Error(`Theme.CssTokens.${key}: invalid custom property name`);
        assertConcreteCssTokenValue(val, `Theme.CssTokens.${key}`);
    }
    ValidateDiagramFontStack(theme.HeadingFont, {}, 'Theme.HeadingFont');
    ValidateDiagramFontStack(theme.BodyFont, {}, 'Theme.BodyFont');
    ValidateDiagramFontStack(theme.MonoFont, {}, 'Theme.MonoFont');
}

/** Deeply clones a validated `DiagramResolvedTheme`, normalizing hex colors and font stacks without aliasing caller objects. */
export function CloneResolvedDiagramTheme(theme: DiagramResolvedTheme): DiagramResolvedTheme {
    const tones = {} as Record<DiagramBadgeTone, DiagramTonePalette>;
    for (const tone of REQUIRED_TONES) {
        const p = theme.Tones[tone];
        tones[tone] = {
            Fill: AssertConcreteCssColor(p.Fill, `Theme.Tones.${tone}.Fill`),
            Text: AssertConcreteCssColor(p.Text, `Theme.Tones.${tone}.Text`),
            Border: AssertConcreteCssColor(p.Border, `Theme.Tones.${tone}.Border`),
        };
    }
    const statuses = {} as Record<DiagramNodeStatus, DiagramStatusPalette>;
    for (const status of REQUIRED_STATUSES) {
        const p = theme.Statuses[status];
        statuses[status] = {
            Accent: AssertConcreteCssColor(p.Accent, `Theme.Statuses.${status}.Accent`),
            Fill: AssertConcreteCssColor(p.Fill, `Theme.Statuses.${status}.Fill`),
            Text: AssertConcreteCssColor(p.Text, `Theme.Statuses.${status}.Text`),
            Border: AssertConcreteCssColor(p.Border, `Theme.Statuses.${status}.Border`),
        };
    }
    const cssTokens: Record<string, string> = {};
    for (const [key, val] of Object.entries(theme.CssTokens)) {
        if (!/^--[\w-]+$/.test(key)) throw new Error(`Theme.CssTokens.${key}: invalid custom property name`);
        cssTokens[key] = assertConcreteCssTokenValue(val, `Theme.CssTokens.${key}`);
    }
    return {
        Appearance: theme.Appearance,
        Background: AssertConcreteCssColor(theme.Background, 'Theme.Background'),
        Surface: AssertConcreteCssColor(theme.Surface, 'Theme.Surface'),
        SurfaceCard: AssertConcreteCssColor(theme.SurfaceCard, 'Theme.SurfaceCard'),
        SurfaceSunken: AssertConcreteCssColor(theme.SurfaceSunken, 'Theme.SurfaceSunken'),
        Border: AssertConcreteCssColor(theme.Border, 'Theme.Border'),
        BorderStrong: AssertConcreteCssColor(theme.BorderStrong, 'Theme.BorderStrong'),
        TextPrimary: AssertConcreteCssColor(theme.TextPrimary, 'Theme.TextPrimary'),
        TextSecondary: AssertConcreteCssColor(theme.TextSecondary, 'Theme.TextSecondary'),
        TextMuted: AssertConcreteCssColor(theme.TextMuted, 'Theme.TextMuted'),
        Primary: AssertConcreteCssColor(theme.Primary, 'Theme.Primary'),
        Accent: AssertConcreteCssColor(theme.Accent, 'Theme.Accent'),
        EdgeStroke: AssertConcreteCssColor(theme.EdgeStroke, 'Theme.EdgeStroke'),
        NoteFill: AssertConcreteCssColor(theme.NoteFill ?? tones.warning.Fill, 'Theme.NoteFill'),
        NoteBorder: AssertConcreteCssColor(theme.NoteBorder ?? tones.warning.Border, 'Theme.NoteBorder'),
        NoteText: AssertConcreteCssColor(theme.NoteText ?? tones.warning.Text, 'Theme.NoteText'),
        HeadingFont: ValidateDiagramFontStack(theme.HeadingFont, {}, 'Theme.HeadingFont').Stack,
        BodyFont: ValidateDiagramFontStack(theme.BodyFont, {}, 'Theme.BodyFont').Stack,
        MonoFont: ValidateDiagramFontStack(theme.MonoFont, {}, 'Theme.MonoFont').Stack,
        Tones: tones,
        Statuses: statuses,
        FontSubstitutions: [...theme.FontSubstitutions],
        CssTokens: cssTokens,
    };
}

function deepFreezeTheme<T>(value: T): T {
    if (value && typeof value === 'object') {
        for (const prop of Object.values(value as Record<string, unknown>)) deepFreezeTheme(prop);
        if (!Object.isFrozen(value)) Object.freeze(value);
    }
    return value;
}

/** Default stylesheet-free light export theme. */
export const LIGHT_DIAGRAM_THEME: Readonly<DiagramResolvedTheme> = deepFreezeTheme(
    ResolveDiagramExportTheme({ Appearance: 'light' }),
);
/** Default stylesheet-free dark export theme. */
export const DARK_DIAGRAM_THEME: Readonly<DiagramResolvedTheme> = deepFreezeTheme(
    ResolveDiagramExportTheme({ Appearance: 'dark' }),
);
