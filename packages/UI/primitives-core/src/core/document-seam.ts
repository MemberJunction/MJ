/**
 * Framework-free DOCUMENT injection seam (P1).
 * Never accesses bare `window.document` so core and React Native remain DOM-free.
 */

/** Minimal structural representation of a DOM `<style>` element. */
export interface StructuralStyleElement {
  id: string;
  nonce?: string;
  textContent: string | null;
}

/** Minimal structural representation of a DOM element for event dispatch and focus management. */
/** Minimal structural style object for visually-hidden live regions. */
export interface StructuralElementStyle {
  position?: string;
  width?: string;
  height?: string;
  padding?: string;
  margin?: string;
  overflow?: string;
  clip?: string;
  clipPath?: string;
  whiteSpace?: string;
  border?: string;
}

export interface StructuralElement {
  tagName: string;
  id?: string;
  isConnected?: boolean;
  textContent?: string | null;
  style?: StructuralElementStyle;
  getAttribute?(name: string): string | null;
  setAttribute?(name: string, value: string): void;
  removeAttribute?(name: string): void;
  dispatchEvent?(event: object): boolean;
  querySelector?(selector: string): StructuralElement | null;
  querySelectorAll?(selector: string): ArrayLike<StructuralElement>;
  closest?(selector: string): StructuralElement | null;
  focus?(): void;
  click?(): void;
  remove?(): void;
}

/** Minimal structural representation of a DOM Document passed via explicit DI or host seam. */
export interface StructuralDocument {
  head?: { appendChild(node: StructuralStyleElement): void } | null;
  body?: { appendChild(node: StructuralElement): void } | null;
  getElementById(id: string): StructuralStyleElement | StructuralElement | null;
  createElement(tagName: string): StructuralStyleElement & StructuralElement;
}

interface GlobalWithOptionalDocument {
  document?: StructuralDocument;
}

/**
 * Resolves a structural document from an explicit DI-injected argument first, falling back to
 * `globalThis.document` only when running in a browser-like environment (returns `null` in RN/Node).
 */
export function ResolveDocument(providedDoc?: StructuralDocument | null): StructuralDocument | null {
  if (providedDoc !== undefined) {
    return providedDoc;
  }
  const candidate = (globalThis as GlobalWithOptionalDocument).document;
  if (candidate && typeof candidate.createElement === 'function' && typeof candidate.getElementById === 'function') {
    return candidate;
  }
  return null;
}

/**
 * Idempotently injects a `<style id="...">` element into `doc.head` with an optional CSP nonce.
 * Returns `false` cleanly when `doc` or `doc.head` is unavailable (e.g. React Native or SSR without DOM).
 */
export function EnsurePrimitiveStylesheet(
  doc: StructuralDocument | null,
  styleId: string,
  cssText: string,
  nonce?: string | null,
): boolean {
  if (!doc || !doc.head) {
    return false;
  }
  const existing = doc.getElementById(styleId);
  if (existing) {
    return true;
  }
  const styleEl = doc.createElement('style');
  styleEl.id = styleId;
  if (nonce) {
    styleEl.nonce = nonce;
  }
  styleEl.textContent = cssText;
  doc.head.appendChild(styleEl);
  return true;
}

/**
 * Dispatches a bubbling, composed `CustomEvent` when running in a DOM-capable host.
 */
export function DispatchPrimitiveElementEvent<TDetail>(
  host: StructuralElement | null | undefined,
  eventName: string,
  detail: TDetail,
): void {
  if (!host || typeof host.dispatchEvent !== 'function') {
    return;
  }
  const CustomEventCtor = (
    globalThis as { CustomEvent?: new <T>(type: string, init?: { bubbles?: boolean; composed?: boolean; detail?: T }) => object }
  ).CustomEvent;
  if (typeof CustomEventCtor !== 'function') {
    return;
  }
  host.dispatchEvent(
    new CustomEventCtor<TDetail>(eventName, {
      bubbles: true,
      composed: true,
      detail,
    }),
  );
}
