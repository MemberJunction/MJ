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
  SetContent: (plainText: string, html?: string | null) => void;
  Destroy: () => void;
}

const RICH_MARKUP_TAG_RE = /<(?:b|strong|i|em|u|s|del|strike|ul|ol|li|blockquote|code|pre|a|h[1-6]|img|table|hr)\b/i;

function resolveInitialEditorHtml(plainText: string, html?: string | null): string {
  if (html && html.trim()) {
    return html;
  }
  if (!plainText) {
    return '';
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
      const surfaceText = FragmentToPlainText(controller.SurfaceElement);
      currentPlainText = surfaceText;
      currentHtml = event.Html && event.Html.trim() ? event.Html : null;
      options.OnBodyChange(currentPlainText, currentHtml);
    },
  });

  const surface = controller.SurfaceElement;
  surface.dataset['testid'] = options.TestId;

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
    },
  });

  // Sync programmatic `.value = ...; dispatchEvent(new Event('input'))` edits to the host draft.
  listeners.Add(surface, 'input', () => {
    if (!programmaticPlainPending) {
      return;
    }
    programmaticPlainPending = false;
    options.OnBodyChange(currentPlainText, currentHtml);
  });

  // Wire Cmd/Ctrl+Enter to Send and stop Cmd/Ctrl+K bubbling into workspace search.
  listeners.Add(surface, 'keydown', (evt) => {
    if (options.Disabled) return;
    const keyEvt = evt as KeyboardEvent;
    const mod = keyEvt.metaKey || keyEvt.ctrlKey;
    if (mod && !keyEvt.altKey && keyEvt.key === 'Enter' && options.OnSendShortcut) {
      keyEvt.preventDefault();
      keyEvt.stopPropagation();
      options.OnSendShortcut();
      return;
    }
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
    SetContent: (plainText: string, html?: string | null) => {
      currentPlainText = plainText;
      currentHtml = html && html.trim() ? html : null;
      programmaticPlainPending = false;
      controller.WriteHTML(resolveInitialEditorHtml(plainText, html));
    },
    Destroy: () => {
      controller.Destroy();
      wrapper.remove();
    },
  };
}
