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
  ResolveDiagramExportTheme,
  type DiagramAppearance,
  type DiagramDocument,
  type DiagramResolvedTheme,
  type DiagramScene,
} from '@memberjunction/diagram-core';
import {
  ExportDiagramPng,
  type DiagramPngExportOptions,
  type DiagramPngExportResult,
} from '@memberjunction/diagram-core/dom';
import {
  BuildHierarchyDiagramDocument,
  HIERARCHY_ROUTE_OPTIONS,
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
  const theme = ResolveHierarchyExportTheme(options?.RootElement, options?.Appearance);
  const document = BuildHierarchyDiagramDocument(layout, options);
  const scene = BuildDiagramScene(document, undefined, theme, {
    Padding: options?.Padding ?? DEFAULT_EXPORT_PADDING_PX,
    RouteRadius: HIERARCHY_ROUTE_OPTIONS.Radius,
    RouteOffset: HIERARCHY_ROUTE_OPTIONS.Offset,
    RouteClearance: HIERARCHY_ROUTE_OPTIONS.Clearance,
    IncludeGroupHeaderObstacles: HIERARCHY_ROUTE_OPTIONS.IncludeGroupHeaderObstacles,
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
  const svg = RenderDiagramSceneToSvg(Scene, {
    ClipPathPrefix: 'mj-hc-export',
    IncludeDimensions: true,
  });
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
  const png = await ExportDiagramPng(Scene, {
    Scale: options?.Scale,
    TransparentBackground: options?.TransparentBackground,
    MaxPixels: options?.MaxPixels,
    CreateCanvas: options?.CreateCanvas,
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

function readComputedDesignTokens(rootElement?: HTMLElement | null): Record<string, string> {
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
    for (const token of HIERARCHY_CSS_TOKEN_NAMES) {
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
