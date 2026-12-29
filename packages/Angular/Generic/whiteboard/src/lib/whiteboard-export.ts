/**
 * Thin Angular-layer facade delegating whiteboard-export to `@memberjunction/whiteboard-core` (L0).
 * Preserves `@memberjunction/ng-whiteboard` public TypeScript surface with zero duplicated engine logic.
 */

import {
  RenderMarkdownInert as Core_RenderMarkdownInert,
  BuildWhiteboardExportHtml as Core_BuildWhiteboardExportHtml,
  BuildWhiteboardExportSvg as Core_BuildWhiteboardExportSvg,
  BuildWhiteboardExportSvgPages as Core_BuildWhiteboardExportSvgPages,
  BuildWhiteboardExportHtmlAllPages as Core_BuildWhiteboardExportHtmlAllPages,
  type WhiteboardExportOptions as Core_WhiteboardExportOptions,
  type WhiteboardPageExport as Core_WhiteboardPageExport,
} from '@memberjunction/whiteboard-core';

export const RenderMarkdownInert = Core_RenderMarkdownInert;
export const BuildWhiteboardExportHtml = Core_BuildWhiteboardExportHtml;
export const BuildWhiteboardExportSvg = Core_BuildWhiteboardExportSvg;
export const BuildWhiteboardExportSvgPages = Core_BuildWhiteboardExportSvgPages;
export const BuildWhiteboardExportHtmlAllPages = Core_BuildWhiteboardExportHtmlAllPages;
export type WhiteboardExportOptions = Core_WhiteboardExportOptions;
export type WhiteboardPageExport = Core_WhiteboardPageExport;
