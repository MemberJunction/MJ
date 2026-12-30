/**
 * Thin L1 adapter mounting `@memberjunction/html-editor-core/dom` (`MJHtmlEditorController`)
 * inside Inbox inline Reply and New Message Compose surfaces.
 *
 * Outputs BOTH sanitized rich HTML (`BodyHTML`) and clean plain text (`BodyPlainText` via
 * `FragmentToPlainText`), hides the formatting toolbar by default (revealed cleanly via the
 * sleek `Aa` toggle button), upgrades toolbar buttons to uniform hairline SVG glyphs,
 * keeps `Cmd/Ctrl+B/I/U/K` shortcuts working even when the toolbar is collapsed,
 * supports `Cmd/Ctrl+Enter` send, and respects `AllowRichFormatting: false` for plain-text providers.
 */

import type { HtmlEditorToolbarItem } from '@memberjunction/html-editor-core';
import {
  DEFAULT_BLOCK_SPEC,
  FragmentToPlainText,
  MJHtmlEditorController,
  PlainTextToHtml,
} from '@memberjunction/html-editor-core/dom';
import { CreateBtn, CreateEl, InboxDomListenerBag } from './dom-helpers.js';
import { TryApplyInlineMarkdownShortcut } from './inline-markdown-shortcuts.js';

/** Compact Inbox composer toolbar preset powered by `@memberjunction/html-editor-core`. */
export const INBOX_COMPOSER_TOOLBAR_ITEMS: readonly HtmlEditorToolbarItem[] = [
  'bold',
  'italic',
  'underline',
  'strikethrough',
  'code',
  'separator',
  'bulletList',
  'orderedList',
  'blockquote',
  'separator',
  'link',
  'removeFormat',
];

/** Configuration for {@link CreateInboxRichEditor}. */
export interface InboxRichEditorOptions {
  Document: Document;
  Host: HTMLElement;
  Listeners: InboxDomListenerBag;
  TestId: string;
  Placeholder: string;
  AriaLabel: string;
  InitialPlainText: string;
  InitialHtml?: string | null;
  MinHeight?: string;
  MaxHeight?: string | null;
  Disabled?: boolean;
  /** Whether the active provider supports rich formatting (`SupportsRichFormatting`); defaults to `true`. */
  AllowRichFormatting?: boolean;
  /** Initial formatting toolbar visibility (defaults to `false` — hidden until toggled via `Aa`). */
  InitialShowToolbar?: boolean;
  /** When true (chat channels), pressing Enter submits and Shift+Enter inserts a newline (IME-safe). */
  EnterToSubmit?: boolean;
  OnBodyChange: (plainText: string, html: string | null) => void;
  OnSendShortcut?: () => void;
}

/** Mounted handle wrapping {@link MJHtmlEditorController} for Inbox composers. */
export interface InboxRichEditorHandle {
  WrapperEl: HTMLElement;
  Controller: MJHtmlEditorController;
  SurfaceEl: HTMLElement;
  ToolbarId: string | null;
  GetPlainText: () => string;
  GetHtml: () => string | null;
  HasFocus: () => boolean;
  Focus: () => void;
  /** Focus the editing surface and place a collapsed caret at the very end of the content. */
  FocusAtEnd: () => void;
  IsToolbarVisible: () => boolean;
  SetToolbarVisible: (visible: boolean) => void;
  SetContent: (plainText: string, html?: string | null) => void;
  Destroy: () => void;
}

/** Options for {@link BuildInboxFormatToggleButton}. */
export interface InboxFormatToggleButtonOptions {
  TestId: string;
  IsOpen: boolean;
  ToolbarId?: string | null;
  Disabled?: boolean;
  Compact?: boolean;
  OnToggle: (nextOpen: boolean) => void;
}

const RICH_MARKUP_TAG_RE = /<(?:b|strong|i|em|u|s|del|strike|ul|ol|li|blockquote|code|pre|a|h[1-6]|img|table|hr)\b/i;
const IME_COMPOSITION_GUARD_WINDOW_MS = 50; // guards Safari WebKit bug 165004 where compositionend fires just before confirming Enter keydown
const IME_PROCESS_KEY_CODE = 229; // VK_PROCESSKEY reported during IME composition on keydown
const SVG_NS = 'http://www.w3.org/2000/svg';
const RICH_FORMAT_SHORTCUT_KEYS = new Set(['b', 'i', 'u', 'k', '[', ']', '`', '\\']);
const RICH_FORMAT_SHORTCUT_CODES = new Set([
  'KeyB',
  'KeyI',
  'KeyU',
  'KeyK',
  'BracketLeft',
  'BracketRight',
  'Backquote',
  'Backslash',
]);
const RICH_FORMAT_SHIFT_SHORTCUT_KEYS = new Set(['x', '7', '8', '9', '&', '*', '(', '>', '.']);
const RICH_FORMAT_SHIFT_SHORTCUT_CODES = new Set(['KeyX', 'Digit7', 'Digit8', 'Digit9', 'Period']);
const RICH_FORMAT_BEFOREINPUT_TYPES = new Set([
  'insertOrderedList',
  'insertUnorderedList',
]);

let nextRichEditorToolbarSeq = 0;

/** Crisp uniform 16x16 hairline SVG path primitives for modern Inbox composer formatting controls. */
interface SvgGlyphSpec {
  Paths: ReadonlyArray<string>;
  Circles?: ReadonlyArray<readonly [number, number, number]>;
}

const MODERN_TOOLBAR_GLYPHS: Readonly<Record<string, SvgGlyphSpec>> = {
  bold: {
    Paths: [
      'M4.75 3.25h4.25a2.35 2.35 0 0 1 0 4.7H4.75V3.25Z',
      'M4.75 7.95h4.75a2.4 2.4 0 0 1 0 4.8H4.75V7.95Z',
    ],
  },
  italic: {
    Paths: ['M6.5 3.25h5', 'M4.5 12.75h5', 'M9.25 3.25 6.75 12.75'],
  },
  underline: {
    Paths: ['M4.75 3.25v4.25a3.25 3.25 0 0 0 6.5 0V3.25', 'M3.75 13h8.5'],
  },
  strikethrough: {
    Paths: [
      'M11.2 5.1c-.35-1.1-1.45-1.85-3.1-1.85-1.7 0-2.95.85-2.95 2.15 0 1.2.95 1.8 2.85 2.2',
      'M4.65 10.85c.45 1.15 1.65 1.9 3.45 1.9 1.85 0 3.1-.85 3.1-2.2 0-.65-.25-1.15-.7-1.55',
      'M2.75 8h10.5',
    ],
  },
  code: {
    Paths: ['M5.5 4.75 2.5 8l3 3.25', 'M10.5 4.75 13.5 8l-3 3.25', 'M8.9 3.75 7.1 12.25'],
  },
  bulletList: {
    Paths: ['M6.25 4.25h7', 'M6.25 8h7', 'M6.25 11.75h7'],
    Circles: [
      [3.3, 4.25, 0.9],
      [3.3, 8, 0.9],
      [3.3, 11.75, 0.9],
    ],
  },
  orderedList: {
    Paths: [
      'M6.5 4.25h6.75',
      'M6.5 8h6.75',
      'M6.5 11.75h6.75',
      'M2.85 3.6 3.75 3v2.6',
      'M2.75 7.55c0-.45.38-.8.9-.8s.85.32.85.75c0 .35-.2.62-.55.88L2.75 9.25h1.85',
      'M2.8 11.15h1.55l-.85.85c.55.05.95.35.95.85s-.4.85-1 .85c-.45 0-.8-.2-.95-.45',
    ],
  },
  blockquote: {
    Paths: ['M3.25 3.5v9', 'M6.25 5h6.5', 'M6.25 8h5.25', 'M6.25 11h6'],
  },
  link: {
    Paths: [
      'M6.75 9.25 9.25 6.75',
      'M5.75 11.75 4.25 13.25a2.12 2.12 0 0 1-3-3l1.5-1.5',
      'M10.25 4.25 11.75 2.75a2.12 2.12 0 0 1 3 3l-1.5 1.5',
      'M6.5 5.25 5.25 6.5',
      'M10.75 9.5 9.5 10.75',
    ],
  },
  removeFormat: {
    Paths: ['M4.5 3.5h8.25', 'M8.5 3.5 6.25 12.25', 'M3.25 12.75 12.75 3.25', 'M10.25 10.25 12.75 12.75', 'M12.75 10.25 10.25 12.75'],
  },
};

function createHairlineSvgIcon(doc: Document, spec: SvgGlyphSpec): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.6');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('mj-inbox-fmt-svg');

  for (const d of spec.Paths) {
    const path = doc.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
  }
  for (const [cx, cy, r] of spec.Circles ?? []) {
    const circle = doc.createElementNS(SVG_NS, 'circle');
    circle.setAttribute('cx', String(cx));
    circle.setAttribute('cy', String(cy));
    circle.setAttribute('r', String(r));
    circle.setAttribute('fill', 'currentColor');
    circle.setAttribute('stroke', 'none');
    svg.appendChild(circle);
  }
  return svg;
}

function upgradeToolbarButtonsToModernIcons(doc: Document, wrapper: HTMLElement): void {
  const buttons = wrapper.querySelectorAll<HTMLButtonElement>('.mj-he-toolbar-button[data-command]');
  for (const btn of buttons) {
    const cmd = btn.getAttribute('data-command') ?? '';
    const spec = MODERN_TOOLBAR_GLYPHS[cmd];
    if (!spec) continue;
    btn.replaceChildren(createHairlineSvgIcon(doc, spec));
  }
}

/**
 * Build the sleek, uniform `Aa` Formatting options toggle button shared by inline Email Reply,
 * Chat Reply, and the `+ Compose` modal.
 */
export function BuildInboxFormatToggleButton(
  doc: Document,
  listeners: InboxDomListenerBag,
  options: InboxFormatToggleButtonOptions,
): HTMLButtonElement {
  const btn = CreateBtn(
    doc,
    options.Compact
      ? 'mj-inbox-icon-btn mj-inbox-format-toggle-btn mj-inbox-chat-format-btn'
      : 'mj-inbox-icon-btn mj-inbox-format-toggle-btn',
    '',
    options.TestId,
  );
  const labelSpan = CreateEl(doc, 'span', 'mj-inbox-format-toggle-glyph', 'Aa');
  labelSpan.setAttribute('aria-hidden', 'true');
  btn.appendChild(labelSpan);

  btn.title = 'Formatting options';
  btn.setAttribute('aria-label', 'Formatting options');
  btn.setAttribute('aria-expanded', String(options.IsOpen));
  btn.setAttribute('aria-pressed', String(options.IsOpen));
  if (options.ToolbarId) {
    btn.setAttribute('aria-controls', options.ToolbarId);
  }
  btn.disabled = Boolean(options.Disabled);

  listeners.Add(btn, 'mousedown', (evt) => {
    // Keep editor caret/selection intact when revealing or hiding formatting controls.
    evt.preventDefault();
  });
  listeners.Add(btn, 'click', () => {
    if (btn.disabled) return;
    const nextOpen = btn.getAttribute('aria-expanded') !== 'true';
    btn.setAttribute('aria-expanded', String(nextOpen));
    btn.setAttribute('aria-pressed', String(nextOpen));
    options.OnToggle(nextOpen);
  });

  return btn;
}

function isSelectionInsideListItem(doc: Document, surface: HTMLElement): boolean {
  const sel = doc.defaultView?.getSelection?.() ?? doc.getSelection?.();
  if (!sel || sel.rangeCount === 0) return false;
  let node: Node | null = sel.anchorNode;
  while (node && node !== surface) {
    if (node.nodeType === 1 && (node as Element).tagName.toUpperCase() === 'LI') {
      return true;
    }
    node = node.parentNode;
  }
  return false;
}

function resolveInitialEditorHtml(plainText: string, html?: string | null): string | undefined {
  if (html && html.trim()) {
    return html;
  }
  if (!plainText) {
    return undefined;
  }
  return PlainTextToHtml(plainText, DEFAULT_BLOCK_SPEC, false);
}

/**
 * Mount `@memberjunction/html-editor-core`'s `MJHtmlEditorController` into `options.Host`
 * configured for Inbox email & chat composition.
 */
export function CreateInboxRichEditor(options: InboxRichEditorOptions): InboxRichEditorHandle {
  const { Document: doc, Host: host, Listeners: listeners } = options;
  const allowRichFormatting = options.AllowRichFormatting !== false;
  const wrapper = CreateEl(doc, 'div', 'mj-inbox-rich-editor');
  wrapper.dataset['richFormatting'] = String(allowRichFormatting);
  host.appendChild(wrapper);

  let currentPlainText = options.InitialPlainText;
  let currentHtml: string | null =
    allowRichFormatting && options.InitialHtml && options.InitialHtml.trim()
      ? options.InitialHtml
      : null;
  let programmaticPlainPending = false;
  let toolbarVisible = allowRichFormatting && options.InitialShowToolbar === true;

  const syncEmptyPlaceholder = (): void => {
    const isEmpty = !currentPlainText.trim() && !(currentHtml && currentHtml.trim());
    surface.classList.toggle('mj-he-surface--empty', isEmpty);
  };

  const controller = new MJHtmlEditorController(wrapper, {
    Config: {
      SanitizeProfile: 'email',
      BrPolicy: 'normalize',
      AddLinks: allowRichFormatting,
    },
    InitialHtml: resolveInitialEditorHtml(
      options.InitialPlainText,
      allowRichFormatting ? options.InitialHtml : null,
    ),
    ToolbarItems: INBOX_COMPOSER_TOOLBAR_ITEMS,
    ShowToolbar: allowRichFormatting,
    Placeholder: options.Placeholder,
    AriaLabel: options.AriaLabel,
    MinHeight: options.MinHeight ?? '5.5rem',
    MaxHeight: options.MaxHeight === undefined ? '18rem' : (options.MaxHeight ?? undefined),
    Disabled: Boolean(options.Disabled),
    OnContentChange: (event) => {
      if (!event.IsUserChange) {
        return;
      }
      programmaticPlainPending = false;
      const surfaceText = FragmentToPlainText(controller.SurfaceElement).replace(/\u200B/g, '');
      currentPlainText = surfaceText;
      currentHtml =
        allowRichFormatting && event.Html && event.Html.trim() ? event.Html : null;
      syncEmptyPlaceholder();
      options.OnBodyChange(currentPlainText, currentHtml);
    },
  });

  const surface = controller.SurfaceElement;
  surface.dataset['testid'] = options.TestId;
  syncEmptyPlaceholder();

  let toolbarId: string | null = null;
  if (allowRichFormatting) {
    upgradeToolbarButtonsToModernIcons(doc, wrapper);
    const toolbarEl = wrapper.querySelector<HTMLElement>('.mj-he-toolbar');
    if (toolbarEl) {
      toolbarId = `mj-inbox-fmt-toolbar-${++nextRichEditorToolbarSeq}`;
      toolbarEl.id = toolbarId;
    }
  }

  // Hide ONLY `.mj-he-toolbar` (never `.mj-he-toolbar-host`) so Cmd/Ctrl+K can still mount
  // the inline Link Editor popover visibly inside `.mj-he-toolbar-host` while collapsed.
  const setToolbarVisible = (visible: boolean): void => {
    toolbarVisible = allowRichFormatting && visible;
    wrapper.dataset['toolbarOpen'] = String(toolbarVisible);
    const toolbar = wrapper.querySelector<HTMLElement>('.mj-he-toolbar');
    if (toolbar) {
      toolbar.hidden = !toolbarVisible;
      toolbar.style.display = toolbarVisible ? '' : 'none';
    }
  };
  setToolbarVisible(toolbarVisible);

  // Expose a clean `.value` accessor on the editing surface so programmatic scripts & DOM
  // tests can read/write plain text seamlessly alongside rich WYSIWYG editing.
  Object.defineProperty(surface, 'value', {
    configurable: true,
    get: (): string => currentPlainText,
    set: (nextPlain: string): void => {
      const normalized = typeof nextPlain === 'string' ? nextPlain : String(nextPlain ?? '');
      currentPlainText = normalized;
      const rendered = normalized ? PlainTextToHtml(normalized, DEFAULT_BLOCK_SPEC, false) : '';
      controller.WriteHTML(rendered);
      const serialized = controller.GetHTML();
      // Only carry BodyHTML from programmatic plain-text writes when rich markup exists;
      // otherwise leave null so server Markdown-to-HTML renders bullets/formatting cleanly.
      currentHtml =
        allowRichFormatting && serialized && RICH_MARKUP_TAG_RE.test(serialized)
          ? serialized
          : null;
      programmaticPlainPending = true;
      syncEmptyPlaceholder();
    },
  });

  // Track IME composition state so both live Markdown shortcuts and Enter-to-submit are IME-safe.
  let isComposingIme = false;
  let lastCompositionEndAt: number | null = null;
  listeners.Add(surface, 'compositionstart', () => {
    isComposingIme = true;
  });
  listeners.Add(surface, 'compositionend', (evt) => {
    isComposingIme = false;
    lastCompositionEndAt = evt.timeStamp;
  });

  // Sync programmatic `.value = ...; dispatchEvent(new Event('input'))` edits to the host draft,
  // and convert live inline Markdown shortcuts (`code`, ```code```, **bold**, *italic*) as the user types.
  listeners.Add(surface, 'input', (evt) => {
    if (programmaticPlainPending) {
      programmaticPlainPending = false;
      options.OnBodyChange(currentPlainText, currentHtml);
      return;
    }
    if (!allowRichFormatting || options.Disabled || isComposingIme || (evt as InputEvent).isComposing) {
      return;
    }
    if (TryApplyInlineMarkdownShortcut(doc, surface)) {
      const nextPlain = FragmentToPlainText(controller.SurfaceElement).replace(/\u200B/g, '');
      const nextSerialized = controller.GetHTML();
      currentPlainText = nextPlain;
      currentHtml = nextSerialized && nextSerialized.trim() ? nextSerialized : null;
      syncEmptyPlaceholder();
      options.OnBodyChange(currentPlainText, currentHtml);
    }
  });

  // Intercept Cmd/Ctrl+Enter (and IME-safe Enter in chat mode) in CAPTURE phase on `wrapper`
  // so it runs BEFORE `@memberjunction/html-editor-core`'s own keydown handler on `surface`
  // and never splits text or inserts a stray newline before sending.
  // Also block ALL rich-text formatting shortcuts, beforeinput format commands, and rich HTML
  // paste when AllowRichFormatting is false.
  listeners.Add(
    wrapper,
    'keydown',
    (evt) => {
      if (options.Disabled) return;
      const target = evt.target;
      if (!(target === surface || (target instanceof Node && surface.contains(target)))) {
        return;
      }
      const keyEvt = evt as KeyboardEvent;
      const mod = keyEvt.metaKey || keyEvt.ctrlKey;
      const lowerKey = keyEvt.key.toLowerCase();
      const keyCode = keyEvt.code ?? '';
      if (
        !allowRichFormatting &&
        mod &&
        !keyEvt.altKey &&
        ((!keyEvt.shiftKey &&
          (RICH_FORMAT_SHORTCUT_KEYS.has(lowerKey) || RICH_FORMAT_SHORTCUT_CODES.has(keyCode))) ||
          (keyEvt.shiftKey &&
            (RICH_FORMAT_SHIFT_SHORTCUT_KEYS.has(lowerKey) ||
              RICH_FORMAT_SHIFT_SHORTCUT_CODES.has(keyCode))))
      ) {
        keyEvt.preventDefault();
        keyEvt.stopImmediatePropagation();
        return;
      }
      if (mod && !keyEvt.altKey && keyEvt.key === 'Enter' && options.OnSendShortcut) {
        keyEvt.preventDefault();
        keyEvt.stopImmediatePropagation();
        options.OnSendShortcut();
        return;
      }
      if (
        options.EnterToSubmit &&
        options.OnSendShortcut &&
        keyEvt.key === 'Enter' &&
        !keyEvt.shiftKey &&
        !mod &&
        !keyEvt.altKey &&
        !isSelectionInsideListItem(doc, surface)
      ) {
        if (keyEvt.isComposing) {
          return;
        }
        const isImeConfirm =
          keyEvt.keyCode === IME_PROCESS_KEY_CODE ||
          (lastCompositionEndAt !== null &&
            Math.abs(keyEvt.timeStamp - lastCompositionEndAt) < IME_COMPOSITION_GUARD_WINDOW_MS);
        if (isImeConfirm) {
          keyEvt.preventDefault();
          keyEvt.stopImmediatePropagation();
          return;
        }
        keyEvt.preventDefault();
        keyEvt.stopImmediatePropagation();
        options.OnSendShortcut();
        return;
      }
    },
    { capture: true },
  );

  if (!allowRichFormatting) {
    listeners.Add(
      wrapper,
      'beforeinput',
      (evt) => {
        if (options.Disabled) return;
        const target = evt.target;
        if (!(target === surface || (target instanceof Node && surface.contains(target)))) {
          return;
        }
        const inputType = (evt as InputEvent).inputType ?? '';
        if (inputType.startsWith('format') || RICH_FORMAT_BEFOREINPUT_TYPES.has(inputType)) {
          evt.preventDefault();
          evt.stopImmediatePropagation();
        }
      },
      { capture: true },
    );

    listeners.Add(
      wrapper,
      'paste',
      (evt) => {
        if (options.Disabled) return;
        const target = evt.target;
        if (!(target === surface || (target instanceof Node && surface.contains(target)))) {
          return;
        }
        const clipEvt = evt as ClipboardEvent;
        const pastedPlain = clipEvt.clipboardData?.getData('text/plain') ?? '';
        clipEvt.preventDefault();
        clipEvt.stopImmediatePropagation();
        if (!pastedPlain) return;

        // R2-M8: Insert plain text in place without rewriting the whole editor so caret position
        // and native undo history remain intact.
        let inserted = false;
        if (typeof doc.execCommand === 'function') {
          try {
            inserted = doc.execCommand('insertText', false, pastedPlain);
          } catch {
            inserted = false;
          }
        }
        if (!inserted) {
          const sel = doc.defaultView?.getSelection?.() ?? doc.getSelection?.();
          if (sel && sel.rangeCount > 0) {
            const range = sel.getRangeAt(0);
            if (surface.contains(range.commonAncestorContainer)) {
              range.deleteContents();
              const textNode = doc.createTextNode(pastedPlain);
              range.insertNode(textNode);
              range.setStartAfter(textNode);
              range.collapse(true);
              sel.removeAllRanges();
              sel.addRange(range);
              inserted = true;
            }
          }
        }
        if (!inserted) {
          const textNode = doc.createTextNode(pastedPlain);
          surface.appendChild(textNode);
          const sel = doc.defaultView?.getSelection?.() ?? doc.getSelection?.();
          if (sel && typeof doc.createRange === 'function') {
            const range = doc.createRange();
            range.setStartAfter(textNode);
            range.collapse(true);
            sel.removeAllRanges();
            sel.addRange(range);
          }
        }
        currentPlainText = FragmentToPlainText(controller.SurfaceElement).replace(/\u200B/g, '');
        currentHtml = null;
        syncEmptyPlaceholder();
        options.OnBodyChange(currentPlainText, null);
      },
      { capture: true },
    );
  }

  // Stop Cmd/Ctrl+K in bubble phase AFTER `MJHtmlEditorController` handles it on `surface`
  // so its inline link popover opens without leaking up to the parent workspace search shortcut.
  listeners.Add(surface, 'keydown', (evt) => {
    if (options.Disabled || !allowRichFormatting) return;
    const keyEvt = evt as KeyboardEvent;
    const mod = keyEvt.metaKey || keyEvt.ctrlKey;
    if (mod && !keyEvt.altKey && !keyEvt.shiftKey && keyEvt.key.toLowerCase() === 'k') {
      keyEvt.stopPropagation();
    }
  });

  return {
    WrapperEl: wrapper,
    Controller: controller,
    SurfaceEl: surface,
    ToolbarId: toolbarId,
    GetPlainText: () => currentPlainText,
    GetHtml: () => currentHtml,
    HasFocus: () => controller.HasFocus || doc.activeElement === surface || surface.contains(doc.activeElement),
    Focus: () => controller.Focus(),
    FocusAtEnd: () => {
      controller.Focus();
      const sel = doc.defaultView?.getSelection?.() ?? doc.getSelection?.();
      if (sel && typeof doc.createRange === 'function') {
        const range = doc.createRange();
        range.selectNodeContents(surface);
        range.collapse(false);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      surface.scrollTop = surface.scrollHeight;
    },
    IsToolbarVisible: () => toolbarVisible,
    SetToolbarVisible: setToolbarVisible,
    SetContent: (plainText: string, html?: string | null) => {
      currentPlainText = plainText;
      currentHtml = allowRichFormatting && html && html.trim() ? html : null;
      programmaticPlainPending = false;
      controller.WriteHTML(resolveInitialEditorHtml(plainText, currentHtml) ?? '');
      syncEmptyPlaceholder();
    },
    Destroy: () => {
      controller.Destroy();
      wrapper.remove();
    },
  };
}
