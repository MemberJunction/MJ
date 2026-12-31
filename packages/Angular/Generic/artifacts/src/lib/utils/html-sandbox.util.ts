/**
 * Thin Angular-layer facade delegating DOMPurify HTML/SVG sanitization and sandboxed
 * preview/print utilities to `@memberjunction/artifacts-core/dom` (L1).
 */

import {
  BuildSandboxedHtmlDocument as CoreBuildSandboxedHtmlDocument,
  EscapeHtml as CoreEscapeHtml,
  OpenHtmlInSandboxedWindow as CoreOpenHtmlInSandboxedWindow,
  PrintHtmlInSandboxedIframe as CorePrintHtmlInSandboxedIframe,
  SanitizeHtmlForSandboxedFrame as CoreSanitizeHtmlForSandboxedFrame,
  SanitizeSvgForSandboxedFrame as CoreSanitizeSvgForSandboxedFrame,
} from '@memberjunction/artifacts-core/dom';

export const EscapeHtml = CoreEscapeHtml;
export const SanitizeHtmlForSandboxedFrame = CoreSanitizeHtmlForSandboxedFrame;
export const SanitizeSvgForSandboxedFrame = CoreSanitizeSvgForSandboxedFrame;
export const BuildSandboxedHtmlDocument = CoreBuildSandboxedHtmlDocument;
export const OpenHtmlInSandboxedWindow = CoreOpenHtmlInSandboxedWindow;
export const PrintHtmlInSandboxedIframe = CorePrintHtmlInSandboxedIframe;
