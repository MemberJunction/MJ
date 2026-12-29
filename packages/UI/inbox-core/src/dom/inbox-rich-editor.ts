/**
 * Thin L1 adapter mounting `@memberjunction/html-editor-core/dom` (`MJHtmlEditorController`)
 * inside Inbox inline Reply and New Message Compose surfaces.
 *
 * Outputs BOTH sanitized rich HTML (`BodyHTML`) and clean plain text (`BodyPlainText` via
 * `FragmentToPlainText`), supports `Cmd/Ctrl+Enter` send, stops `Cmd/Ctrl+K` propagation so
 * the editor's inline link popover does not conflict with workspace search, and exposes a
 * compatible `.value` accessor on the editing surface for programmatic/test interop.
 */

import type { HtmlEditorToolbarItem } from '@memberjunction/html-editor-core';
import {
  DEFAULT_BLOCK_SPEC,
  FragmentToPlainText,
  MJHtmlEditorController,
  PlainTextToHtml,
} from '@memberjunction/html-editor-core/dom';
import { CreateEl, InboxDomListenerBag } from './dom-helpers.js';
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
  /** Initial formatting toolbar visibility (defaults to `true`). */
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
  GetPlainText: () => string;
  GetHtml: () => string | null;
  HasFocus: () => boolean;
  Focus: () => void;
  /** Focus the editing surface and place a collapsed caret at the very end of the content. */
  FocusAtEnd: () => void;
  SetToolbarVisible: (visible: boolean) => void;
  SetContent: (plainText: string, html?: string | null) => void;
  Destroy: () => void;
}

const RICH_MARKUP_TAG_RE = /<(?:b|strong|i|em|u|s|del|strike|ul|ol|li|blockquote|code|pre|a|h[1-6]|img|table|hr)\b/i;
const IME_COMPOSITION_GUARD_WINDOW_MS = 50; // guards Safari WebKit bug 165004 where compositionend fires just before confirming Enter keydown
const IME_PROCESS_KEY_CODE = 229; // VK_PROCESSKEY reported during IME composition on keydown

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
  const wrapper = CreateEl(doc, 'div', 'mj-inbox-rich-editor');
  host.appendChild(wrapper);

  let currentPlainText = options.InitialPlainText;
  let currentHtml: string | null =
    options.InitialHtml && options.InitialHtml.trim() ? options.InitialHtml : null;
  let programmaticPlainPending = false;

  const syncEmptyPlaceholder = (): void => {
    const isEmpty = !currentPlainText.trim() && !(currentHtml && currentHtml.trim());
    surface.classList.toggle('mj-he-surface--empty', isEmpty);
  };

  const controller = new MJHtmlEditorController(wrapper, {
    Config: {
      SanitizeProfile: 'email',
      BrPolicy: 'normalize',
      AddLinks: true,
    },
    InitialHtml: resolveInitialEditorHtml(options.InitialPlainText, options.InitialHtml),
    ToolbarItems: INBOX_COMPOSER_TOOLBAR_ITEMS,
    ShowToolbar: true,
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
      currentHtml = event.Html && event.Html.trim() ? event.Html : null;
      syncEmptyPlaceholder();
      options.OnBodyChange(currentPlainText, currentHtml);
    },
  });

  const surface = controller.SurfaceElement;
  surface.dataset['testid'] = options.TestId;
  syncEmptyPlaceholder();

  const setToolbarVisible = (visible: boolean): void => {
    const toolbarHost = wrapper.querySelector<HTMLElement>('.mj-he-toolbar-host');
    const toolbar = wrapper.querySelector<HTMLElement>('.mj-he-toolbar');
    if (toolbarHost) {
      toolbarHost.hidden = !visible;
      toolbarHost.style.display = visible ? '' : 'none';
    }
    if (toolbar) {
      toolbar.hidden = !visible;
      toolbar.style.display = visible ? '' : 'none';
    }
  };
  if (options.InitialShowToolbar === false) {
    setToolbarVisible(false);
  }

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
      currentHtml = serialized && RICH_MARKUP_TAG_RE.test(serialized) ? serialized : null;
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
    if (options.Disabled || isComposingIme || (evt as InputEvent).isComposing) {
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

  // Stop Cmd/Ctrl+K in bubble phase AFTER `MJHtmlEditorController` handles it on `surface`
  // so its inline link popover opens without leaking up to the parent workspace search shortcut.
  listeners.Add(surface, 'keydown', (evt) => {
    if (options.Disabled) return;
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
    SetToolbarVisible: setToolbarVisible,
    SetContent: (plainText: string, html?: string | null) => {
      currentPlainText = plainText;
      currentHtml = html && html.trim() ? html : null;
      programmaticPlainPending = false;
      controller.WriteHTML(resolveInitialEditorHtml(plainText, html) ?? '');
      syncEmptyPlaceholder();
    },
    Destroy: () => {
      controller.Destroy();
      wrapper.remove();
    },
  };
}
