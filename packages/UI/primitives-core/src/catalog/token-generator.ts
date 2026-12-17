/**
 * Deterministic cross-platform design token compiler, extractor & emitter.
 * Compiles `styles/tokens.css` from `packages/Angular/Generic/shared/src/lib/_tokens.scss`
 * (the single source of truth) and generates `catalog/tokens.json` and `src/core/tokens.ts`.
 */

import { generate as generateCss, parse as parseCss, type CssNode } from 'css-tree';
import { SortKeysDeep } from './generator.js';

/**
 * Compiles `packages/Angular/Generic/shared/src/lib/_tokens.scss` into the publishable
 * `styles/tokens.css` wrapped in `@layer foundation` under `@layer reset, foundation, primitives;`.
 * Output is deterministic and timestamp-free so Gate G2 enforces byte-for-byte parity.
 */
export function CompileTokensCssFromScss(tokensScss: string): string {
  const normalized = tokensScss.replace(/\r\n/g, '\n').trim();
  const indentedBody = normalized
    .split('\n')
    .map((line) => (line.length > 0 ? `  ${line}` : ''))
    .join('\n');
  return [
    '/* Generated deterministically from packages/Angular/Generic/shared/src/lib/_tokens.scss via `pnpm run catalog:generate`. */',
    '/* Do not edit by hand; modify _tokens.scss and regenerate. */',
    '@layer reset, foundation, primitives;',
    '',
    '@layer foundation {',
    indentedBody,
    '}',
    '',
  ].join('\n');
}

/** Cross-platform token export document written to `catalog/tokens.json`. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CrossPlatformTokensDocument {
  coarsePointer: Record<string, string>;
  controlHeights: {
    coarse: Record<string, number>;
    desktop: Record<string, number>;
  };
  dark: Record<string, string>;
  iconSizes: Record<string, number>;
  light: Record<string, string>;
  packageName: '@memberjunction/ui-primitives-core';
  radii: Record<string, number>;
  resolved: {
    dark: Record<string, string>;
    light: Record<string, string>;
  };
  schemaVersion: '1.0.0';
  sourceFile: 'styles/tokens.css';
  spacing: Record<string, number>;
  typography: {
    fontWeights: Record<string, string>;
    lineHeights: Record<string, number>;
    sizes: Record<string, number>;
  };
}

interface ParsedCssTokenSets {
  light: Record<string, string>;
  dark: Record<string, string>;
  coarsePointer: Record<string, string>;
}

interface RgbColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function linearToSrgbByte(linear: number): number {
  const clamped = clamp01(linear);
  const srgb = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return Math.round(clamp01(srgb) * 255);
}

function oklchToRgb(lInput: number, cInput: number, hDeg: number, alpha: number): RgbColor {
  const hRad = (hDeg * Math.PI) / 180;
  const a = cInput * Math.cos(hRad);
  const b = cInput * Math.sin(hRad);

  const lPrime = lInput + 0.3963377774 * a + 0.2158037573 * b;
  const mPrime = lInput - 0.1055613458 * a - 0.0638541728 * b;
  const sPrime = lInput - 0.0894841775 * a - 1.291485548 * b;

  const l = lPrime * lPrime * lPrime;
  const m = mPrime * mPrime * mPrime;
  const s = sPrime * sPrime * sPrime;

  const rLin = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const gLin = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const bLin = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;

  return {
    r: linearToSrgbByte(rLin),
    g: linearToSrgbByte(gLin),
    b: linearToSrgbByte(bLin),
    a: clamp01(alpha),
  };
}

function formatRgbColor(rgb: RgbColor): string {
  if (rgb.a < 1) {
    const roundedAlpha = Math.round(rgb.a * 1000) / 1000;
    return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${roundedAlpha})`;
  }
  const toHex = (n: number): string => n.toString(16).padStart(2, '0');
  return `#${toHex(rgb.r)}${toHex(rgb.g)}${toHex(rgb.b)}`;
}

function parseHexToRgb(hex: string): RgbColor | null {
  const clean = hex.trim().slice(1);
  if (clean.length !== 6) {
    return null;
  }
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) {
    return null;
  }
  return { r, g, b, a: 1 };
}

function parseOklchExpression(expr: string): RgbColor | null {
  const match = expr
    .trim()
    .match(/^oklch\(\s*([0-9.]+%?)\s+([0-9.]+)\s+([0-9.]+)(?:\s*\/\s*([0-9.]+%?))?\s*\)$/i);
  if (!match) {
    return null;
  }
  const rawL = match[1] ?? '0';
  const l = rawL.endsWith('%') ? Number.parseFloat(rawL) / 100 : Number.parseFloat(rawL);
  const c = Number.parseFloat(match[2] ?? '0');
  const h = Number.parseFloat(match[3] ?? '0');
  const rawAlpha = match[4];
  const alpha = rawAlpha
    ? rawAlpha.endsWith('%')
      ? Number.parseFloat(rawAlpha) / 100
      : Number.parseFloat(rawAlpha)
    : 1;
  return oklchToRgb(l, c, h, alpha);
}

function srgbByteToLinear(byteVal: number): number {
  const s = clamp01(byteVal / 255);
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function parseColorLiteralToRgb(value: string): RgbColor | null {
  const trimmed = value.trim().toLowerCase();
  if (trimmed === 'transparent') {
    return { r: 0, g: 0, b: 0, a: 0 };
  }
  if (trimmed.startsWith('#')) {
    return parseHexToRgb(trimmed);
  }
  if (trimmed.startsWith('rgba(') && trimmed.endsWith(')')) {
    const parts = trimmed.slice(5, -1).split(',').map((p) => Number.parseFloat(p.trim()));
    const [r, g, b, a] = parts;
    if (
      parts.length === 4 &&
      r !== undefined &&
      g !== undefined &&
      b !== undefined &&
      a !== undefined &&
      !Number.isNaN(r) &&
      !Number.isNaN(g) &&
      !Number.isNaN(b) &&
      !Number.isNaN(a)
    ) {
      return { r, g, b, a: clamp01(a) };
    }
  }
  return null;
}

function parseColorMixArgs(expr: string): { space: 'srgb' | 'srgb-linear'; left: string; pct: number; right: string } | null {
  const lower = expr.toLowerCase();
  if (!lower.startsWith('color-mix(') || !expr.endsWith(')')) {
    return null;
  }
  const inner = expr.slice('color-mix('.length, -1).trim();
  // Split top-level comma-separated arguments (respecting nested var(...) parentheses)
  const args: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ',' && depth === 0) {
      args.push(inner.slice(start, i).trim());
      start = i + 1;
    }
  }
  args.push(inner.slice(start).trim());
  const [rawSpace, leftArg, rightArg] = args;
  if (args.length !== 3 || rawSpace === undefined || leftArg === undefined || rightArg === undefined) {
    return null;
  }
  const spaceHeader = rawSpace.toLowerCase().replace(/\s+/g, ' ');
  const space: 'srgb' | 'srgb-linear' | null =
    spaceHeader === 'in srgb' ? 'srgb' : spaceHeader === 'in srgb-linear' ? 'srgb-linear' : null;
  if (!space) {
    return null;
  }
  const pctIdx = leftArg.lastIndexOf(' ');
  if (pctIdx < 0 || !leftArg.endsWith('%')) {
    return null;
  }
  const pct = Number.parseFloat(leftArg.slice(pctIdx + 1, -1));
  if (Number.isNaN(pct)) {
    return null;
  }
  return {
    space,
    left: leftArg.slice(0, pctIdx).trim(),
    pct: pct / 100,
    right: rightArg,
  };
}

function resolveColorExpression(
  rawValue: string,
  tokenMap: Readonly<Record<string, string>>,
  visited: Set<string>,
): string {
  const trimmed = rawValue.trim();

  if (trimmed.startsWith('var(') && trimmed.endsWith(')')) {
    const inner = trimmed.slice(4, -1).trim();
    const commaIdx = inner.indexOf(',');
    const refName = (commaIdx >= 0 ? inner.slice(0, commaIdx) : inner).trim();
    const fallback = commaIdx >= 0 ? inner.slice(commaIdx + 1).trim() : null;
    if (refName.startsWith('--mj-')) {
      if (!visited.has(refName) && tokenMap[refName]) {
        visited.add(refName);
        return resolveColorExpression(tokenMap[refName], tokenMap, visited);
      }
      return fallback !== null ? resolveColorExpression(fallback, tokenMap, visited) : trimmed;
    }
  }

  const oklch = parseOklchExpression(trimmed);
  if (oklch) {
    return formatRgbColor(oklch);
  }

  const mix = parseColorMixArgs(trimmed);
  if (mix) {
    const colorA = resolveColorExpression(mix.left, tokenMap, new Set(visited));
    const colorB = resolveColorExpression(mix.right, tokenMap, new Set(visited));
    const rgbA = parseColorLiteralToRgb(colorA);
    const rgbB = parseColorLiteralToRgb(colorB);
    if (rgbA && rgbB) {
      const p = mix.pct;
      const q = 1 - p;
      const outA = rgbA.a * p + rgbB.a * q;
      if (outA <= 0) {
        return formatRgbColor({ r: 0, g: 0, b: 0, a: 0 });
      }
      if (mix.space === 'srgb-linear') {
        const rLin = (srgbByteToLinear(rgbA.r) * rgbA.a * p + srgbByteToLinear(rgbB.r) * rgbB.a * q) / outA;
        const gLin = (srgbByteToLinear(rgbA.g) * rgbA.a * p + srgbByteToLinear(rgbB.g) * rgbB.a * q) / outA;
        const bLin = (srgbByteToLinear(rgbA.b) * rgbA.a * p + srgbByteToLinear(rgbB.b) * rgbB.a * q) / outA;
        return formatRgbColor({
          r: linearToSrgbByte(rLin),
          g: linearToSrgbByte(gLin),
          b: linearToSrgbByte(bLin),
          a: outA,
        });
      }
      return formatRgbColor({
        r: Math.round((rgbA.r * rgbA.a * p + rgbB.r * rgbB.a * q) / outA),
        g: Math.round((rgbA.g * rgbA.a * p + rgbB.g * rgbB.a * q) / outA),
        b: Math.round((rgbA.b * rgbA.a * p + rgbB.b * rgbB.a * q) / outA),
        a: outA,
      });
    }
  }

  return trimmed;
}

function collectRuleDeclarations(ruleNode: CssNode): Record<string, string> {
  const decls: Record<string, string> = {};
  if (ruleNode.type !== 'Rule') {
    return decls;
  }
  for (const child of ruleNode.block.children) {
    if (child.type === 'Declaration' && child.property.startsWith('--mj-')) {
      decls[child.property] = generateCss(child.value).trim();
    }
  }
  return decls;
}

function parseTokensCssSets(tokensCss: string): ParsedCssTokenSets {
  const ast = parseCss(tokensCss);
  const light: Record<string, string> = {};
  const dark: Record<string, string> = {};
  const coarsePointer: Record<string, string> = {};

  const visitNodes = (node: CssNode, inCoarseMedia: boolean): void => {
    if (node.type === 'Atrule' && node.name === 'media') {
      const prelude = node.prelude ? generateCss(node.prelude) : '';
      const nextCoarse = inCoarseMedia || (prelude.includes('pointer') && prelude.includes('coarse'));
      if (node.block) {
        for (const child of node.block.children) {
          visitNodes(child, nextCoarse);
        }
      }
      return;
    }

    if (node.type === 'Atrule' && node.name === 'layer' && node.block) {
      for (const child of node.block.children) {
        visitNodes(child, inCoarseMedia);
      }
      return;
    }

    if (node.type === 'StyleSheet') {
      for (const child of node.children) {
        visitNodes(child, inCoarseMedia);
      }
      return;
    }

    if (node.type === 'Rule') {
      const selectorText = generateCss(node.prelude).trim();
      const decls = collectRuleDeclarations(node);
      if (inCoarseMedia && selectorText === ':root') {
        Object.assign(coarsePointer, decls);
      } else if (selectorText === ':root') {
        Object.assign(light, decls);
      } else if (selectorText === "[data-theme='dark']" || selectorText === '[data-theme="dark"]') {
        Object.assign(dark, decls);
      }
    }
  };

  visitNodes(ast, false);
  return { light, dark, coarsePointer };
}

function parseLengthToPx(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === '0') {
    return 0;
  }
  if (trimmed.endsWith('px')) {
    const num = Number.parseFloat(trimmed.slice(0, -2));
    return Number.isNaN(num) ? null : num;
  }
  if (trimmed.endsWith('rem')) {
    const num = Number.parseFloat(trimmed.slice(0, -3));
    return Number.isNaN(num) ? null : Math.round(num * 16 * 1000) / 1000;
  }
  return null;
}

function parsePxPrefixMap(
  source: Readonly<Record<string, string>>,
  prefix: string,
): Record<string, number> {
  const result: Record<string, number> = {};
  for (const [key, val] of Object.entries(source)) {
    if (key.startsWith(prefix)) {
      const suffix = key.slice(prefix.length);
      const px = parseLengthToPx(val);
      if (px !== null) {
        result[suffix] = px;
      }
    }
  }
  return result;
}

function resolveThemeValues(
  mergedMap: Readonly<Record<string, string>>,
): Record<string, string> {
  const resolved: Record<string, string> = {};
  for (const key of Object.keys(mergedMap).sort()) {
    resolved[key] = resolveColorExpression(mergedMap[key] ?? '', mergedMap, new Set([key]));
  }
  return resolved;
}

/**
 * Parses `styles/tokens.css` into the deterministic cross-platform token document.
 */
export function BuildCrossPlatformTokensDocument(tokensCss: string): CrossPlatformTokensDocument {
  const sets = parseTokensCssSets(tokensCss);
  const mergedDark: Record<string, string> = { ...sets.light, ...sets.dark };
  const resolvedLight = resolveThemeValues(sets.light);
  const resolvedDark = resolveThemeValues(mergedDark);

  const spacing = parsePxPrefixMap(sets.light, '--mj-space-');
  const iconSizes = parsePxPrefixMap(sets.light, '--mj-icon-size-');
  const controlHeightsDesktop = parsePxPrefixMap(sets.light, '--mj-control-height-');
  const controlHeightsCoarse = {
    ...controlHeightsDesktop,
    ...parsePxPrefixMap(sets.coarsePointer, '--mj-control-height-'),
  };

  const radii: Record<string, number> = {};
  for (const key of ['sm', 'md', 'lg', 'full']) {
    const val = sets.light[`--mj-radius-${key}`];
    if (val?.endsWith('px')) {
      radii[key] = Number.parseFloat(val);
    }
  }
  for (const roleKey of ['control', 'surface', 'overlay', 'pill']) {
    const resolvedVal = resolvedLight[`--mj-radius-${roleKey}`];
    if (resolvedVal?.endsWith('px')) {
      radii[roleKey] = Number.parseFloat(resolvedVal);
    }
  }

  const textSizes = parsePxPrefixMap(sets.light, '--mj-text-');
  const fontWeights: Record<string, string> = {};
  for (const key of ['medium', 'semibold', 'bold']) {
    const val = sets.light[`--mj-font-${key}`];
    if (val) {
      fontWeights[key] = val;
    }
  }

  const lineHeights: Record<string, number> = {};
  for (const key of ['tight', 'normal']) {
    const val = sets.light[`--mj-leading-${key}`];
    if (val) {
      const parsed = Number.parseFloat(val);
      if (!Number.isNaN(parsed)) {
        lineHeights[key] = parsed;
      }
    }
  }

  return SortKeysDeep({
    coarsePointer: sets.coarsePointer,
    controlHeights: {
      coarse: controlHeightsCoarse,
      desktop: controlHeightsDesktop,
    },
    dark: sets.dark,
    iconSizes,
    light: sets.light,
    packageName: '@memberjunction/ui-primitives-core',
    radii,
    resolved: {
      dark: resolvedDark,
      light: resolvedLight,
    },
    schemaVersion: '1.0.0',
    sourceFile: 'styles/tokens.css',
    spacing,
    typography: {
      fontWeights,
      lineHeights,
      sizes: textSizes,
    },
  });
}

/** Formats `catalog/tokens.json` deterministically with sorted keys and trailing newline. */
export function FormatTokensJson(doc: CrossPlatformTokensDocument): string {
  return `${JSON.stringify(SortKeysDeep(doc), null, 2)}\n`;
}

/**
 * Generates deterministic, pure-ES2022 `src/core/tokens.ts` exports for Wave S2 MobileApp and RealtimeWidget.
 */
export function GenerateCoreTokensTs(doc: CrossPlatformTokensDocument): string {
  const lines: string[] = [
    '// Generated deterministically from packages/Angular/Generic/shared/src/lib/_tokens.scss via `pnpm run catalog:generate`.',
    '// Zero timestamps. Do not edit manually; modify _tokens.scss and regenerate.',
    '',
    `export const MJ_TOKENS_LIGHT = ${JSON.stringify(doc.light, null, 2)} as const;`,
    '',
    `export const MJ_TOKENS_DARK = ${JSON.stringify(doc.dark, null, 2)} as const;`,
    '',
    `export const MJ_TOKENS_COARSE_POINTER = ${JSON.stringify(doc.coarsePointer, null, 2)} as const;`,
    '',
    `export const MJ_RESOLVED_TOKENS_LIGHT = ${JSON.stringify(doc.resolved.light, null, 2)} as const;`,
    '',
    `export const MJ_RESOLVED_TOKENS_DARK = ${JSON.stringify(doc.resolved.dark, null, 2)} as const;`,
    '',
    `export const MJ_CONTROL_HEIGHTS = ${JSON.stringify(doc.controlHeights, null, 2)} as const;`,
    '',
    `export const MJ_ICON_SIZES = ${JSON.stringify(doc.iconSizes, null, 2)} as const;`,
    '',
    `export const MJ_SPACING = ${JSON.stringify(doc.spacing, null, 2)} as const;`,
    '',
    `export const MJ_RADII = ${JSON.stringify(doc.radii, null, 2)} as const;`,
    '',
    `export const MJ_TYPOGRAPHY = ${JSON.stringify(doc.typography, null, 2)} as const;`,
    '',
    'export type MJDesignTokenName = keyof typeof MJ_TOKENS_LIGHT;',
  ];
  return `${lines.join('\n')}\n`;
}
