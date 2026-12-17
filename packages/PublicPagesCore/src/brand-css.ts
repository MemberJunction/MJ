/**
 * @fileoverview Compiles a BrandKit `Style` + `WebTokens` (+ page `ThemeTokenOverrides`) into safe
 * semantic `--mj-page-*` CSS custom properties, with a WCAG 2.1 contrast audit and automatic
 * accessible on-color selection.
 * @module @memberjunction/public-pages-core
 */
import { IsSafeCssValue, QuoteCssFontFamily, SanitizeThemeTokenOverrides } from './css.js';
import type { IBrandColorInput, IBrandKitStyleInput, IBrandWebTokensInput } from './types.js';

/** WCAG 2.1 AA minimum contrast for normal body text. */
export const WCAG_AA_NORMAL_TEXT_RATIO = 4.5; // WCAG 2.1 SC 1.4.3 threshold for normal-size text
/** WCAG 2.1 AA minimum contrast for large text and UI components. */
export const WCAG_AA_LARGE_TEXT_RATIO = 3; // WCAG 2.1 SC 1.4.3 / 1.4.11 threshold for large text and non-text UI
/** Dark accessible on-color used when white text fails contrast. */
export const ACCESSIBLE_DARK_FOREGROUND = '#111111';
/** Light accessible on-color used when dark text fails contrast. */
export const ACCESSIBLE_LIGHT_FOREGROUND = '#ffffff';

/** Neutral defaults when a BrandKit supplies no palette (all pairs pass AA). */
export const DEFAULT_PAGE_PALETTE: Readonly<Record<PagePaletteRole, string>> = Object.freeze({
    Primary: '#1f5fbf',
    Accent: '#0f766e',
    Background: '#ffffff',
    Surface: '#f5f7fa',
    Text: '#1a1f2b',
    Muted: '#4b5565',
    Border: '#d5dbe3',
});

/** Default border radius when `WebTokens.BorderRadiusPx` is unset. */
export const DEFAULT_BORDER_RADIUS_PX = 8; // Visual default matching MJ's standard medium radius token
/** Largest accepted `WebTokens.BorderRadiusPx`. */
export const MAX_BORDER_RADIUS_PX = 64; // ResourceGuard: larger radii are visually meaningless and clamp here
/** Radius used for `ButtonStyle: 'pill'` buttons. */
const PILL_RADIUS_PX = 999; // CSS idiom: any radius larger than half the button height renders a full pill

/** Semantic palette roles the compiler understands. */
export type PagePaletteRole = 'Primary' | 'Accent' | 'Background' | 'Surface' | 'Text' | 'Muted' | 'Border';

/** Synonyms in BrandKit palette names mapped to semantic roles (lower-cased, spaces removed). */
const PALETTE_ROLE_SYNONYMS: Record<string, PagePaletteRole> = {
    primary: 'Primary', brand: 'Primary', brandprimary: 'Primary', main: 'Primary',
    accent: 'Accent', secondary: 'Accent', highlight: 'Accent',
    background: 'Background', bg: 'Background', page: 'Background', canvas: 'Background',
    surface: 'Surface', card: 'Surface', panel: 'Surface',
    text: 'Text', foreground: 'Text', body: 'Text', ink: 'Text',
    muted: 'Muted', subtle: 'Muted', textmuted: 'Muted', secondarytext: 'Muted',
    border: 'Border', divider: 'Border', outline: 'Border',
};

/** RGB triple (0–255 channels). */
export interface RgbColor {
    R: number;
    G: number;
    B: number;
}

/** One contrast pair evaluated by the audit. */
export interface ContrastCheck {
    /** Pair label (for example `Text on Background`). */
    Pair: string;
    Foreground: string;
    Background: string;
    /** Exact (unrounded) WCAG contrast ratio — the value `Passes` is decided from. */
    Ratio: number;
    /**
     * Ratio for display only, truncated (never rounded up) to two decimals so a failing pair can
     * never be shown with a passing-looking number (4.498575 displays as `4.49`, not `4.50`).
     */
    RatioDisplay: string;
    /** Threshold applied to this pair. */
    Required: number;
    /** Text-size / element class the threshold was chosen for. */
    Usage: ContrastUsage;
    Passes: boolean;
}

/**
 * What a contrast pair is used for, which decides its WCAG 2.1 AA threshold: `normal-text`
 * (body copy, muted copy, normal-size links) needs 4.5:1; `large-text-or-ui` (≥24px / ≥18.66px bold
 * text, and non-text UI such as button borders and focus rings) needs 3:1.
 */
export type ContrastUsage = 'normal-text' | 'large-text-or-ui';

/** WCAG contrast audit returned with compiled CSS. */
export interface ContrastReport {
    /** True when every checked pair meets its threshold (after on-color auto-remediation). */
    PassesAA: boolean;
    Checks: ContrastCheck[];
    /** Human-readable warnings (failing pairs, remediations applied, rejected overrides). */
    Warnings: string[];
}

/** Input to {@link CompileBrandKitCssVariables}. */
export interface CompileBrandKitCssInput {
    Style?: IBrandKitStyleInput | null;
    WebTokens?: IBrandWebTokensInput | null;
    /** `IPageSpec.ThemeTokenOverrides` layered last (validated `--mj-*` names and safe values only). */
    ThemeTokenOverrides?: Record<string, string> | null;
    /** CSS selector the variables are scoped to (default `:root`). */
    Selector?: string;
}

/** Output of {@link CompileBrandKitCssVariables}. */
export interface CompiledBrandKitCss {
    /** Final variable map (name → value) after overrides. */
    Variables: Record<string, string>;
    /** `selector { --name: value; ... }` ready for a nonce-protected `<style>`. */
    CssText: string;
    Contrast: ContrastReport;
    /** Resolved semantic palette after defaults. */
    Palette: Record<PagePaletteRole, string>;
}

/** Parses `#rgb`, `#rrggbb` (case-insensitive). Returns null for anything else. */
export function ParseHexColor(value: string | null | undefined): RgbColor | null {
    if (typeof value !== 'string') {
        return null;
    }
    const hex = value.trim().replace(/^#/, '');
    if (/^[0-9a-f]{3}$/i.test(hex)) {
        return { R: parseInt(hex[0] + hex[0], 16), G: parseInt(hex[1] + hex[1], 16), B: parseInt(hex[2] + hex[2], 16) };
    }
    if (/^[0-9a-f]{6}$/i.test(hex)) {
        return { R: parseInt(hex.slice(0, 2), 16), G: parseInt(hex.slice(2, 4), 16), B: parseInt(hex.slice(4, 6), 16) };
    }
    return null;
}

/** Normalizes a parseable hex color to lowercase `#rrggbb`, or null. */
export function NormalizeHexColor(value: string | null | undefined): string | null {
    const rgb = ParseHexColor(value);
    if (!rgb) {
        return null;
    }
    return `#${[rgb.R, rgb.G, rgb.B].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

/** CSS hex color syntax: `#` then 3, 4, 6 or 8 hex digits (the forms CSS Color 4 accepts). */
const CSS_HEX_COLOR_PATTERN = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
/** Hex digits WITHOUT the leading `#` — invalid as a CSS color, even though {@link ParseHexColor} reads it. */
const BARE_HEX_COLOR_PATTERN = /^(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/** True when `value` is a syntactically valid CSS hex color (`#000`, `#0000`, `#000000`, `#00000000`). */
export function IsCssHexColor(value: string | null | undefined): boolean {
    return typeof value === 'string' && CSS_HEX_COLOR_PATTERN.test(value.trim());
}

/** True when `value` is hex digits missing their `#` (`000000`), which a browser drops as invalid CSS. */
export function IsBareHexColor(value: string | null | undefined): boolean {
    return typeof value === 'string' && BARE_HEX_COLOR_PATTERN.test(value.trim());
}

/**
 * Normalizes an EMITTED CSS color value for the contrast audit: lowercase `#rrggbb` only when the
 * value is a valid, opaque CSS hex color (`#rgb` / `#rrggbb`). Returns null for bare hex (`000000` is
 * not valid CSS, so auditing it as black would certify a color the browser never renders), for
 * alpha hex (`#rgba` / `#rrggbbaa`, whose effective color depends on what is behind it), and for
 * anything else. Unlike {@link NormalizeHexColor} — which reads BrandKit palette data and always
 * re-emits a `#` form — this is what the audit uses for values that are written to CSS verbatim.
 */
export function NormalizeCssHexColor(value: string | null | undefined): string | null {
    if (!IsCssHexColor(value)) {
        return null;
    }
    return NormalizeHexColor(value);
}

/** WCAG 2.1 relative luminance of an sRGB color. */
export function RelativeLuminance(color: RgbColor): number {
    const channel = (c: number): number => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * channel(color.R) + 0.7152 * channel(color.G) + 0.0722 * channel(color.B);
}

/**
 * Exact (unrounded) WCAG 2.1 contrast ratio (1–21) between two hex colors; 1 when either is
 * unparseable. Compare THIS value against thresholds — never a rounded one (`#76767f` on white is
 * 4.498575:1, which rounds to 4.50 but fails AA). Use {@link FormatContrastRatio} for display.
 */
export function ContrastRatio(foreground: string, background: string): number {
    const fg = ParseHexColor(foreground);
    const bg = ParseHexColor(background);
    if (!fg || !bg) {
        return 1;
    }
    const l1 = RelativeLuminance(fg);
    const l2 = RelativeLuminance(bg);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/** Decimal places shown for a contrast ratio (WCAG thresholds are stated to one/two decimals). */
const CONTRAST_DISPLAY_DECIMALS = 2; // Display precision only; classification always uses the exact ratio
/** Absorbs binary floating-point noise (e.g. 4.4999999999 for an exact 4.5) before truncating. */
const CONTRAST_DISPLAY_EPSILON = 1e-9; // Far below any meaningful luminance difference; prevents 4.5 displaying as 4.49

/**
 * Formats a contrast ratio for humans, truncating (not rounding) to two decimals so the displayed
 * number never overstates a failing ratio: `4.498575` → `'4.49'`, `21` → `'21.00'`.
 */
export function FormatContrastRatio(ratio: number): string {
    const factor = Math.pow(10, CONTRAST_DISPLAY_DECIMALS);
    return (Math.floor(ratio * factor + CONTRAST_DISPLAY_EPSILON) / factor).toFixed(CONTRAST_DISPLAY_DECIMALS);
}

/**
 * Accessible text color for a background: white when it reaches 4.5:1, otherwise `#111111`
 * when that does, otherwise whichever of the two contrasts more.
 */
export function PickAccessibleForeground(background: string): string {
    const white = ContrastRatio(ACCESSIBLE_LIGHT_FOREGROUND, background);
    if (white >= WCAG_AA_NORMAL_TEXT_RATIO) {
        return ACCESSIBLE_LIGHT_FOREGROUND;
    }
    const dark = ContrastRatio(ACCESSIBLE_DARK_FOREGROUND, background);
    if (dark >= WCAG_AA_NORMAL_TEXT_RATIO) {
        return ACCESSIBLE_DARK_FOREGROUND;
    }
    return white >= dark ? ACCESSIBLE_LIGHT_FOREGROUND : ACCESSIBLE_DARK_FOREGROUND;
}

/** Maps a BrandKit palette onto semantic roles (first match per role wins), filling defaults. */
export function ResolvePagePalette(palette: IBrandColorInput[] | null | undefined): Record<PagePaletteRole, string> {
    const resolved: Record<PagePaletteRole, string> = { ...DEFAULT_PAGE_PALETTE };
    const assigned = new Set<PagePaletteRole>();
    for (const color of palette ?? []) {
        const role = PALETTE_ROLE_SYNONYMS[(color?.Name ?? '').toLowerCase().replace(/[\s_-]/g, '')];
        const hex = NormalizeHexColor(color?.Value);
        if (role && hex && !assigned.has(role)) {
            resolved[role] = hex;
            assigned.add(role);
        }
    }
    return resolved;
}

/** Palette-role custom properties: overriding one changes the EFFECTIVE palette the audit checks. */
const PALETTE_ROLE_VARIABLES: Readonly<Record<string, PagePaletteRole>> = {
    '--mj-page-primary': 'Primary',
    '--mj-page-accent': 'Accent',
    '--mj-page-bg': 'Background',
    '--mj-page-surface': 'Surface',
    '--mj-page-text': 'Text',
    '--mj-page-text-muted': 'Muted',
    '--mj-page-border': 'Border',
};

/** Accessible on-color variables and the palette role each sits on. */
const ON_COLOR_VARIABLES: ReadonlyArray<readonly [string, PagePaletteRole]> = [
    ['--mj-page-on-primary', 'Primary'],
    ['--mj-page-on-accent', 'Accent'],
];

/**
 * Compiles BrandKit tokens into safe `--mj-page-*` custom properties plus a contrast report.
 *
 * `ThemeTokenOverrides` are merged FIRST: an override of a palette-role token (for example
 * `--mj-page-primary`) replaces that role in the effective palette, the accessible `--mj-page-on-*`
 * foregrounds are derived from the effective colors (unless explicitly overridden too), and the
 * WCAG audit runs against exactly the values the page will render with.
 */
export function CompileBrandKitCssVariables(input: CompileBrandKitCssInput = {}): CompiledBrandKitCss {
    const warnings: string[] = [];
    const overrides = sanitizeThemeOverrides(input.ThemeTokenOverrides ?? null, warnings);
    const palette = ResolvePagePalette(input.Style?.Palette);
    const unverified = applyPaletteOverrides(palette, overrides, warnings);
    const variables: Record<string, string> = {
        ...buildPaletteVariables(palette),
        ...buildTypographyVariables(input.Style?.Typography ?? []),
        ...buildShapeVariables(input.WebTokens ?? null),
        ...overrides,
    };
    const checks = buildContrastChecks(palette, variables, warnings, new Set(Object.keys(overrides)));
    const selector = sanitizeSelector(input.Selector);
    const body = Object.entries(variables).map(([name, value]) => `${name}: ${value};`).join(' ');
    return {
        Variables: variables,
        CssText: `${selector} { ${body} }`,
        Contrast: { PassesAA: unverified.length === 0 && checks.every((c) => c.Passes), Checks: checks, Warnings: warnings },
        Palette: palette,
    };
}

function buildPaletteVariables(palette: Record<PagePaletteRole, string>): Record<string, string> {
    return {
        '--mj-page-primary': palette.Primary,
        '--mj-page-on-primary': PickAccessibleForeground(palette.Primary),
        '--mj-page-accent': palette.Accent,
        '--mj-page-on-accent': PickAccessibleForeground(palette.Accent),
        '--mj-page-bg': palette.Background,
        '--mj-page-surface': palette.Surface,
        '--mj-page-text': palette.Text,
        '--mj-page-text-muted': palette.Muted,
        '--mj-page-border': palette.Border,
    };
}

const SYSTEM_FONT_STACK = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const MONO_FONT_STACK = 'ui-monospace, "SFMono-Regular", Menlo, monospace';

function buildTypographyVariables(typography: IBrandKitStyleInput['Typography']): Record<string, string> {
    const find = (roles: string[]): string | null => {
        const face = (typography ?? []).find((t) => roles.includes((t?.Role ?? '').toLowerCase()));
        return face ? QuoteCssFontFamily(face.FontFamily) : null;
    };
    const body = find(['body', 'text', 'paragraph']);
    const heading = find(['headline', 'heading', 'display', 'title']);
    const mono = find(['monospace', 'mono', 'code']);
    return {
        '--mj-page-font-body': body ? `${body}, ${SYSTEM_FONT_STACK}` : SYSTEM_FONT_STACK,
        '--mj-page-font-heading': heading ? `${heading}, ${SYSTEM_FONT_STACK}` : body ? `${body}, ${SYSTEM_FONT_STACK}` : SYSTEM_FONT_STACK,
        '--mj-page-font-mono': mono ? `${mono}, ${MONO_FONT_STACK}` : MONO_FONT_STACK,
    };
}

/** Section padding per density, in rem. */
const DENSITY_SPACING_REM: Record<NonNullable<IBrandWebTokensInput['Density']>, string> = {
    compact: '2rem',
    comfortable: '3.5rem',
    spacious: '5rem',
};

function buildShapeVariables(tokens: IBrandWebTokensInput | null): Record<string, string> {
    const rawRadius = tokens?.BorderRadiusPx;
    const radius = typeof rawRadius === 'number' && Number.isFinite(rawRadius)
        ? Math.min(Math.max(Math.round(rawRadius), 0), MAX_BORDER_RADIUS_PX)
        : DEFAULT_BORDER_RADIUS_PX;
    const buttonRadius = tokens?.ButtonStyle === 'pill' ? PILL_RADIUS_PX : tokens?.ButtonStyle === 'square' ? 0 : radius;
    const density = tokens?.Density && DENSITY_SPACING_REM[tokens.Density] ? tokens.Density : 'comfortable';
    return {
        '--mj-page-radius': `${radius}px`,
        '--mj-page-button-radius': `${buttonRadius}px`,
        '--mj-page-section-spacing': DENSITY_SPACING_REM[density],
    };
}

/**
 * Folds palette-role overrides into `palette` (mutated). Valid opaque CSS hex values (`#rgb`,
 * `#rrggbb`) become the effective role color; other values (for example `var(--x)` or alpha hex
 * `#rrggbbaa`) still render but cannot be audited, so they are returned as unverified roles and
 * reported. Bare hex never reaches here — {@link rejectBareHexColorOverrides} removed it.
 */
function applyPaletteOverrides(palette: Record<PagePaletteRole, string>, overrides: Record<string, string>, warnings: string[]): PagePaletteRole[] {
    const unverified: PagePaletteRole[] = [];
    for (const [name, value] of Object.entries(overrides)) {
        const role = PALETTE_ROLE_VARIABLES[name];
        if (!role) continue;
        const hex = NormalizeCssHexColor(value);
        if (hex) {
            palette[role] = hex;
        } else {
            unverified.push(role);
            warnings.push(`Theme token override '${name}' is not an opaque hex color, so its WCAG contrast could not be verified.`);
        }
    }
    return unverified;
}

function buildContrastChecks(
    palette: Record<PagePaletteRole, string>,
    variables: Record<string, string>,
    warnings: string[],
    overridden: ReadonlySet<string>,
): ContrastCheck[] {
    const normal: ContrastUsage = 'normal-text';
    const large: ContrastUsage = 'large-text-or-ui';
    const pairs: Array<[string, string, string, ContrastUsage]> = [
        ['Text on Background', palette.Text, palette.Background, normal],
        ['Text on Surface', palette.Text, palette.Surface, normal],
        ['Muted text on Background', palette.Muted, palette.Background, normal],
        ['Muted text on Surface', palette.Muted, palette.Surface, normal],
        ['On-primary on Primary', variables['--mj-page-on-primary'], palette.Primary, normal],
        ['On-accent on Accent', variables['--mj-page-on-accent'], palette.Accent, normal],
        // `a{color:var(--mj-page-primary)}` styles normal-size body links, so they need 4.5:1.
        ['Primary links on Background', palette.Primary, palette.Background, normal],
        ['Primary links on Surface', palette.Primary, palette.Surface, normal],
        // Stat values, button borders and focus rings are large text / non-text UI (3:1).
        ['Primary large text/UI on Background', palette.Primary, palette.Background, large],
    ];
    const checks = pairs.map(([pair, fg, bg, usage]): ContrastCheck => {
        const ratio = auditedContrastRatio(fg, bg);
        const required = usage === normal ? WCAG_AA_NORMAL_TEXT_RATIO : WCAG_AA_LARGE_TEXT_RATIO;
        return { Pair: pair, Foreground: fg, Background: bg, Ratio: ratio, RatioDisplay: FormatContrastRatio(ratio), Required: required, Usage: usage, Passes: ratio >= required };
    });
    for (const check of checks.filter((c) => !c.Passes)) {
        warnings.push(`${check.Pair} contrast ${check.RatioDisplay}:1 is below the WCAG AA ${check.Required}:1 minimum for ${check.Usage === normal ? 'normal-size text' : 'large text / UI'}.`);
    }
    for (const [variable, role] of ON_COLOR_VARIABLES) {
        if (!overridden.has(variable) && variables[variable] === ACCESSIBLE_DARK_FOREGROUND) {
            warnings.push(`${role} is light; on-${role.toLowerCase()} text switched to ${ACCESSIBLE_DARK_FOREGROUND} for AA contrast.`);
        }
    }
    return checks;
}

/**
 * Contrast ratio of two values exactly as they are EMITTED into CSS: each must be a valid opaque CSS
 * hex color, otherwise the pair scores 1 (fails) — the audit never reads a color the browser would not.
 */
function auditedContrastRatio(foreground: string, background: string): number {
    const fg = NormalizeCssHexColor(foreground);
    const bg = NormalizeCssHexColor(background);
    return fg && bg ? ContrastRatio(fg, bg) : 1;
}

function sanitizeThemeOverrides(overrides: Record<string, string> | null, warnings: string[]): Record<string, string> {
    const sanitized = SanitizeThemeTokenOverrides(overrides);
    for (const rejected of sanitized.Rejected) {
        warnings.push(`Theme token override '${rejected}' was rejected (only safe --mj-* names and values are allowed).`);
    }
    return rejectBareHexColorOverrides({ ...sanitized.Tokens }, warnings);
}

/** Color tokens whose value must be a valid CSS color: every palette role plus the on-colors. */
const COLOR_TOKEN_VARIABLES: ReadonlySet<string> = new Set<string>([...Object.keys(PALETTE_ROLE_VARIABLES), ...ON_COLOR_VARIABLES.map(([name]) => name)]);

/**
 * Drops color-token overrides written as bare hex (`000000`): CSS ignores them, so the page would
 * render the default/derived color while an audit that read them as hex would certify a color that
 * is never shown. Dropping them keeps the emitted CSS and the audit on the same (fallback) value.
 * Other `--mj-*` tokens are left alone — a bare `600` or `123` is a legitimate unitless value there.
 */
function rejectBareHexColorOverrides(tokens: Record<string, string>, warnings: string[]): Record<string, string> {
    for (const [name, value] of Object.entries(tokens)) {
        if (COLOR_TOKEN_VARIABLES.has(name) && IsBareHexColor(value)) {
            delete tokens[name];
            warnings.push(`Theme token override '${name}' value '${value}' is hex without a leading '#', which is not a valid CSS color; it was ignored and the BrandKit or default color is used instead (write '#${value}').`);
        }
    }
    return tokens;
}

/** Accepts `:root`, `html`, `body`, or a simple `.class`/`#id`/`[data-x]` selector; else `:root`. */
function sanitizeSelector(selector: string | undefined): string {
    if (!selector) {
        return ':root';
    }
    const trimmed = selector.trim();
    return /^(?::root|html|body|[.#][a-zA-Z][\w-]*|\[data-[a-z][\w-]*(?:="[\w-]*")?\])$/.test(trimmed) ? trimmed : ':root';
}

/** True when the compiled value is a safe CSS value (helper for consumers building their own CSS). */
export function IsCompiledTokenValueSafe(value: string): boolean {
    return IsSafeCssValue(value);
}
