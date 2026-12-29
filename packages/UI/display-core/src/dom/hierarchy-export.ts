/**
 * Pure L1 Hierarchy SVG & browser Canvas 2D PNG export helpers powered by
 * `@memberjunction/diagram-core` (`BuildDiagramScene`, `RenderDiagramSceneToSvg`,
 * `ResolveDiagramExportTheme`) and `@memberjunction/diagram-core/dom`
 * (`ExportDiagramPng`) (§5.6, §3.3).
 *
 * Emits stylesheet-free concrete SVG and Retina 2× PNG from the exact same
 * `DiagramScene` geometry rendered by `MJHierarchyController` — zero unresolved
 * `var(` tokens and zero hardcoded theme overrides.
 */

import {
  BuildDiagramScene,
  RenderDiagramSceneToSvg,
  ResolveConcreteColor,
  ResolveDiagramExportTheme,
  type DiagramAppearance,
  type DiagramDocument,
  type DiagramResolvedTheme,
  type DiagramScene,
} from '@memberjunction/diagram-core';
import {
  ExportDiagramPng,
  type DiagramPngExportOptions,
  type DiagramCanvasLike,
  type DiagramPngExportResult,
} from '@memberjunction/diagram-core/dom';
import {
  BuildHierarchyDiagramDocument,
  type HierarchyDiagramDocumentOptions,
  type HierarchyDiagramLayoutLike,
} from '../engines/diagram-hierarchy.js';

/** Options for resolving concrete export theme tokens for a hierarchy diagram. */
export interface HierarchyExportOptions extends HierarchyDiagramDocumentOptions {
  Appearance?: 'system' | DiagramAppearance;
  RootElement?: HTMLElement | null;
  Padding?: number;
}

/** Result returned by {@link ExportHierarchyAsSvg}. */
export interface HierarchySvgExportResult {
  Svg: string;
  Width: number;
  Height: number;
  Scene: DiagramScene;
  Document: DiagramDocument;
  Theme: DiagramResolvedTheme;
}

/** Result returned by {@link ExportHierarchyAsPng}. */
export interface HierarchyPngExportResult extends DiagramPngExportResult {
  Scene: DiagramScene;
  Document: DiagramDocument;
  Theme: DiagramResolvedTheme;
}

const DEFAULT_EXPORT_PADDING_PX = 36; // Outer margin around exported hierarchy bounds matching diagram-core scene padding

const HIERARCHY_CSS_TOKEN_NAMES: readonly string[] = [
  '--mj-bg-page',
  '--mj-bg-surface',
  '--mj-bg-surface-card',
  '--mj-bg-surface-sunken',
  '--mj-border-default',
  '--mj-border-strong',
  '--mj-text-primary',
  '--mj-text-secondary',
  '--mj-text-muted',
  '--mj-brand-primary',
  '--mj-status-info',
  '--mj-status-success',
  '--mj-status-warning',
  '--mj-status-error',
];

/**
 * Resolves concrete export theme colors for a hierarchy diagram using browser
 * computed CSS custom properties when available and falling back to the literal
 * `@memberjunction/diagram-core` palette in Node/headless environments.
 */
export function ResolveHierarchyExportTheme(
  rootElement?: HTMLElement | null,
  appearance?: 'system' | DiagramAppearance,
): DiagramResolvedTheme {
  const computedTokens = readComputedDesignTokens(rootElement);
  const resolvedAppearance = detectHierarchyAppearance(rootElement, appearance);
  return ResolveDiagramExportTheme({
    Appearance: resolvedAppearance,
    ComputedTokens: computedTokens,
    EnforceContrast: true,
  });
}

/**
 * Builds the immutable `DiagramScene` for the active hierarchy layout so SVG
 * and PNG exports share identical coordinates, groups, and orthogonal link paths.
 */
export function BuildHierarchyExportScene(
  layout: HierarchyDiagramLayoutLike,
  options?: HierarchyExportOptions,
): { Scene: DiagramScene; Document: DiagramDocument; Theme: DiagramResolvedTheme } {
  const extraTokens = collectReferencedCssTokens(layout, options?.DefaultColor);
  const computedTokens = readComputedDesignTokens(options?.RootElement, extraTokens);
  const resolvedAppearance = detectHierarchyAppearance(options?.RootElement, options?.Appearance);
  const theme = ResolveDiagramExportTheme({
    Appearance: resolvedAppearance,
    ComputedTokens: computedTokens,
    EnforceContrast: true,
  });
  const rawDocument = BuildHierarchyDiagramDocument(layout, options);
  const document = sanitizeHierarchyDocumentColors(rawDocument, theme, computedTokens);
  const scene = BuildDiagramScene(document, undefined, theme, {
    Padding: options?.Padding ?? DEFAULT_EXPORT_PADDING_PX,
  });
  return { Scene: scene, Document: document, Theme: theme };
}

/** Builds a clean download filename for an exported hierarchy SVG or PNG asset. */
export function BuildHierarchyExportFileName(title: string | undefined, format: 'svg' | 'png'): string {
  const stem = (title ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const safeStem = stem.length > 0 ? stem : 'hierarchy-diagram';
  return `${safeStem}.${format}`;
}

/**
 * Triggers a browser file download for an exported hierarchy SVG/PNG payload and
 * revokes the temporary object URL deterministically.
 */
export function DownloadHierarchyExportFile(
  content: string | Blob | Uint8Array,
  mimeType: string,
  fileName: string,
  targetDocument?: Document | null,
): boolean {
  const doc = targetDocument ?? (typeof document !== 'undefined' ? document : null);
  if (!doc?.body || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return false;
  }
  let blob: Blob;
  if (content instanceof Blob) {
    blob = content;
  } else if (content instanceof Uint8Array) {
    const copy = new Uint8Array(content.byteLength);
    copy.set(content);
    blob = new Blob([copy.buffer], { type: mimeType });
  } else {
    blob = new Blob([content], { type: mimeType });
  }
  const objectUrl = URL.createObjectURL(blob);
  const anchor = doc.createElement('a');
  anchor.href = objectUrl;
  anchor.download = fileName;
  anchor.style.display = 'none';
  try {
    doc.body.appendChild(anchor);
    anchor.click();
    return true;
  } finally {
    anchor.remove();
    if (typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(objectUrl);
    }
  }
}

/**
 * Exports the active hierarchy layout as standalone, stylesheet-free SVG via
 * `@memberjunction/diagram-core`'s `BuildDiagramScene` + `RenderDiagramSceneToSvg`.
 */
export function ExportHierarchyAsSvg(
  layout: HierarchyDiagramLayoutLike,
  options?: HierarchyExportOptions,
): HierarchySvgExportResult {
  const { Scene, Document, Theme } = BuildHierarchyExportScene(layout, options);
  const baseSvg = RenderDiagramSceneToSvg(Scene, {
    ClipPathPrefix: 'mj-hc-export',
    IncludeDimensions: true,
  });
  const svg = injectGroupHeaderLabelsOverlay(baseSvg, Scene, Theme);
  return {
    Svg: svg,
    Width: Scene.ViewBox.Width,
    Height: Scene.ViewBox.Height,
    Scene,
    Document,
    Theme,
  };
}

/**
 * Exports the active hierarchy layout as a browser Canvas 2D PNG via
 * `@memberjunction/diagram-core/dom`'s `ExportDiagramPng`.
 */
export async function ExportHierarchyAsPng(
  layout: HierarchyDiagramLayoutLike,
  options?: HierarchyExportOptions & DiagramPngExportOptions,
): Promise<HierarchyPngExportResult> {
  const { Scene, Document, Theme } = BuildHierarchyExportScene(layout, options);
  const requestedScale = options?.Scale ?? 2;
  const wrappedCreateCanvas = (width: number, height: number): DiagramCanvasLike => {
    const baseCanvas: DiagramCanvasLike = options?.CreateCanvas
      ? options.CreateCanvas(width, height)
      : (() => {
          if (typeof document === 'undefined') {
            throw new Error('Hierarchy PNG export requires a browser canvas or CreateCanvas option.');
          }
          const el = document.createElement('canvas');
          el.width = width;
          el.height = height;
          return el;
        })();

    let overlayPainted = false;
    const paintOverlayOnce = (): void => {
      if (overlayPainted || !Scene.Groups || Scene.Groups.length === 0) return;
      overlayPainted = true;
      const ctx = baseCanvas.getContext('2d');
      if (!ctx) return;
      const vb = Scene.ViewBox;
      const effectiveScale = vb.Width > 0 ? width / vb.Width : requestedScale;
      ctx.save();
      ctx.scale(effectiveScale, effectiveScale);
      ctx.translate(-vb.X, -vb.Y);
      for (const g of Scene.Groups) {
        const labelText = g.Subtitle ? `${g.Label} · ${g.Subtitle}` : g.Label;
        if (!labelText) continue;
        const pillX = Number((g.Bounds.X + 8).toFixed(1));
        const pillY = Number((g.Bounds.Y + 6).toFixed(1));
        const approxWidth = Math.min(Math.max(48, labelText.length * 7.2 + 16), Math.max(48, g.Bounds.Width - 16));
        const pillH = 20;
        const textX = Number((g.Bounds.X + 14).toFixed(1));
        const textY = Number((g.Bounds.Y + 20).toFixed(1));
        ctx.save();
        ctx.globalAlpha = 0.94;
        ctx.fillStyle = Theme.Surface;
        ctx.fillRect(pillX, pillY, Number(approxWidth.toFixed(1)), pillH);
        ctx.restore();
        ctx.fillStyle = Theme.TextPrimary;
        ctx.font = `600 12px ${Theme.BodyFont}`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
        ctx.fillText(labelText, textX, textY);
      }
      ctx.restore();
    };

    const origToBlob = typeof baseCanvas.toBlob === 'function' ? baseCanvas.toBlob.bind(baseCanvas) : undefined;
    const origConvertToBlob =
      typeof baseCanvas.convertToBlob === 'function' ? baseCanvas.convertToBlob.bind(baseCanvas) : undefined;

    if (origToBlob) {
      baseCanvas.toBlob = (callback, type) => {
        paintOverlayOnce();
        origToBlob(callback, type);
      };
    }
    if (origConvertToBlob) {
      baseCanvas.convertToBlob = (opts) => {
        paintOverlayOnce();
        return origConvertToBlob(opts);
      };
    }
    return baseCanvas;
  };

  const png = await ExportDiagramPng(Scene, {
    Scale: options?.Scale,
    TransparentBackground: options?.TransparentBackground,
    MaxPixels: options?.MaxPixels,
    CreateCanvas: wrappedCreateCanvas,
    FontsReady: options?.FontsReady,
  });
  return {
    ...png,
    Scene,
    Document,
    Theme,
  };
}

// ---------------------------------------------------------------------------
// Private helpers
// ---------------------------------------------------------------------------

function detectHierarchyAppearance(
  rootElement?: HTMLElement | null,
  explicit?: 'system' | DiagramAppearance,
): DiagramAppearance {
  if (explicit === 'light' || explicit === 'dark') return explicit;
  const doc = rootElement?.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
  const docTheme = doc?.documentElement?.dataset?.['theme'];
  if (docTheme === 'dark') return 'dark';
  if (docTheme === 'light') return 'light';
  const view = doc?.defaultView;
  if (view && typeof view.matchMedia === 'function') {
    try {
      if (view.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
    } catch {
      // Ignore matchMedia restrictions in headless environments
    }
  }
  return 'light';
}

function collectReferencedCssTokens(
  layout: HierarchyDiagramLayoutLike,
  defaultColor?: string,
): string[] {
  const tokens = new Set<string>();
  const inspect = (raw?: string): void => {
    if (!raw) return;
    const matches = raw.matchAll(/--[a-zA-Z0-9_-]+/g);
    for (const m of matches) {
      if (m[0]) tokens.add(m[0]);
    }
  };
  inspect(defaultColor);
  for (const n of layout.Nodes) inspect(n.Color);
  for (const g of layout.Groups) inspect(g.AccentColor);
  return Array.from(tokens);
}

function readComputedDesignTokens(
  rootElement?: HTMLElement | null,
  extraTokens: readonly string[] = [],
): Record<string, string> {
  const result: Record<string, string> = {};
  const doc = rootElement?.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
  const view = doc?.defaultView;
  if (!doc || !view || typeof view.getComputedStyle !== 'function') {
    return result;
  }
  const target = rootElement ?? doc.documentElement;
  if (!target) return result;
  try {
    const style = view.getComputedStyle(target);
    const allTokens = new Set<string>([...HIERARCHY_CSS_TOKEN_NAMES, ...extraTokens]);
    for (const token of allTokens) {
      const val = style.getPropertyValue(token).trim();
      if (val && !val.includes('var(')) {
        result[token] = val;
      }
    }
  } catch {
    // Fallback cleanly to literal diagram-core export palette
  }
  return result;
}

function resolveSingleExportColor(
  rawColor: string | undefined,
  theme: DiagramResolvedTheme,
  mergedTokens: Readonly<Record<string, string>>,
  fallbackColor: string,
): string {
  if (!rawColor) return fallbackColor;
  const trimmed = rawColor.trim();
  if (!trimmed) return fallbackColor;
  try {
    return ResolveConcreteColor(trimmed, theme.Appearance, mergedTokens, theme.Surface);
  } catch {
    return fallbackColor;
  }
}

function sanitizeHierarchyDocumentColors(
  doc: DiagramDocument,
  theme: DiagramResolvedTheme,
  computedTokens: Readonly<Record<string, string>>,
): DiagramDocument {
  const defaultAccent = theme.Primary;
  const mergedTokens: Record<string, string> = {
    ...theme.CssTokens,
    ...computedTokens,
  };
  return {
    ...doc,
    Nodes: doc.Nodes.map((node) => ({
      ...node,
      AccentColor: resolveSingleExportColor(node.AccentColor, theme, mergedTokens, defaultAccent),
    })),
    Groups: (doc.Groups ?? []).map((group) => ({
      ...group,
      AccentColor: resolveSingleExportColor(group.AccentColor, theme, mergedTokens, defaultAccent),
    })),
  };
}

function escapeXmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function injectGroupHeaderLabelsOverlay(
  svg: string,
  scene: DiagramScene,
  theme: DiagramResolvedTheme,
): string {
  if (!scene.Groups || scene.Groups.length === 0) return svg;
  const closeIdx = svg.lastIndexOf('</svg>');
  if (closeIdx < 0) return svg;
  const parts: string[] = ['<g class="mj-hc-group-labels" data-layer="group-header-overlay">'];
  for (const g of scene.Groups) {
    const labelText = g.Subtitle ? `${g.Label} · ${g.Subtitle}` : g.Label;
    if (!labelText) continue;
    const pillX = Number((g.Bounds.X + 8).toFixed(1));
    const pillY = Number((g.Bounds.Y + 6).toFixed(1));
    const approxWidth = Math.min(Math.max(48, labelText.length * 7.2 + 16), Math.max(48, g.Bounds.Width - 16));
    const pillH = 20;
    const textX = Number((g.Bounds.X + 14).toFixed(1));
    const textY = Number((g.Bounds.Y + 20).toFixed(1));
    parts.push(
      `<rect class="mj-hc-group-label-bg" x="${pillX}" y="${pillY}" width="${Number(approxWidth.toFixed(1))}" height="${pillH}" rx="4" ry="4" fill="${escapeXmlText(theme.Surface)}" fill-opacity="0.94" />`,
    );
    parts.push(
      `<text class="mj-hc-group-label" x="${textX}" y="${textY}" fill="${escapeXmlText(theme.TextPrimary)}" font-family="${escapeXmlText(theme.BodyFont)}" font-size="12" font-weight="600">${escapeXmlText(labelText)}</text>`,
    );
  }
  parts.push('</g>');
  return `${svg.slice(0, closeIdx)}${parts.join('')}${svg.slice(closeIdx)}`;
}
