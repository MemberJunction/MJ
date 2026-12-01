import { IsSafeHref } from '../engine/format/links';
import { HtmlEditorCommand, HtmlEditorToolbarItem } from '../html-editor.types';

/**
 * What the toolbar knows about each command: how to draw it and how to describe it.
 *
 * Kept as data rather than template branches so a host can render its own toolbar from
 * the same table, and so the accessible names live in exactly one place.
 */
export interface HtmlEditorCommandDescriptor {
    Command: HtmlEditorCommand;
    /** Accessible name and tooltip text. */
    Label: string;
    /** Font Awesome class list. */
    Icon: string;
    /** Small text drawn beside the icon — the heading level. */
    Badge?: string;
    /** Keyboard shortcut, shown in the tooltip. `Mod` is Cmd on Apple platforms, Ctrl elsewhere. */
    Shortcut?: string;
    /** Whether the button reflects a pressed state for the current selection. */
    IsToggle: boolean;
}

/** The toolbar layout used when the host supplies none. */
export const DEFAULT_TOOLBAR_ITEMS: readonly HtmlEditorToolbarItem[] = [
    'bold',
    'italic',
    'underline',
    'strikethrough',
    'separator',
    'heading1',
    'heading2',
    'heading3',
    'separator',
    'bulletList',
    'orderedList',
    'blockquote',
    'separator',
    'link',
    'removeFormat',
    'separator',
    'undo',
    'redo',
];

/** Descriptor for every command the toolbar can surface. */
export const HTML_EDITOR_COMMAND_DESCRIPTORS: Readonly<Record<HtmlEditorCommand, HtmlEditorCommandDescriptor>> = {
    bold: { Command: 'bold', Label: 'Bold', Icon: 'fa-solid fa-bold', Shortcut: 'Mod+B', IsToggle: true },
    italic: { Command: 'italic', Label: 'Italic', Icon: 'fa-solid fa-italic', Shortcut: 'Mod+I', IsToggle: true },
    underline: { Command: 'underline', Label: 'Underline', Icon: 'fa-solid fa-underline', Shortcut: 'Mod+U', IsToggle: true },
    strikethrough: {
        Command: 'strikethrough',
        Label: 'Strikethrough',
        Icon: 'fa-solid fa-strikethrough',
        Shortcut: 'Mod+Shift+X',
        IsToggle: true,
    },
    code: { Command: 'code', Label: 'Inline code', Icon: 'fa-solid fa-code', IsToggle: true },
    blockquote: { Command: 'blockquote', Label: 'Quote', Icon: 'fa-solid fa-quote-right', Shortcut: 'Mod+]', IsToggle: true },
    orderedList: {
        Command: 'orderedList',
        Label: 'Numbered list',
        Icon: 'fa-solid fa-list-ol',
        Shortcut: 'Mod+Shift+7',
        IsToggle: true,
    },
    bulletList: {
        Command: 'bulletList',
        Label: 'Bulleted list',
        Icon: 'fa-solid fa-list-ul',
        Shortcut: 'Mod+Shift+8',
        IsToggle: true,
    },
    heading1: { Command: 'heading1', Label: 'Heading 1', Icon: 'fa-solid fa-heading', Badge: '1', IsToggle: true },
    heading2: { Command: 'heading2', Label: 'Heading 2', Icon: 'fa-solid fa-heading', Badge: '2', IsToggle: true },
    heading3: { Command: 'heading3', Label: 'Heading 3', Icon: 'fa-solid fa-heading', Badge: '3', IsToggle: true },
    link: { Command: 'link', Label: 'Link', Icon: 'fa-solid fa-link', IsToggle: true },
    removeFormat: { Command: 'removeFormat', Label: 'Clear formatting', Icon: 'fa-solid fa-eraser', IsToggle: false },
    undo: { Command: 'undo', Label: 'Undo', Icon: 'fa-solid fa-rotate-left', Shortcut: 'Mod+Z', IsToggle: false },
    redo: { Command: 'redo', Label: 'Redo', Icon: 'fa-solid fa-rotate-right', Shortcut: 'Mod+Shift+Z', IsToggle: false },
};

/** Tooltip text: the label, plus the shortcut spelled for this platform. */
export function DescribeCommand(descriptor: HtmlEditorCommandDescriptor, isMac: boolean): string {
    if (!descriptor.Shortcut) {
        return descriptor.Label;
    }
    const shortcut = descriptor.Shortcut.replace('Mod', () => (isMac ? '⌘' : 'Ctrl'));
    return `${descriptor.Label} (${shortcut})`;
}

/** `aria-keyshortcuts` value: modifier names per the ARIA spec, or null when there is none. */
export function AriaKeyShortcuts(descriptor: HtmlEditorCommandDescriptor, isMac: boolean): string | null {
    if (!descriptor.Shortcut) {
        return null;
    }
    return descriptor.Shortcut.replace('Mod', () => (isMac ? 'Meta' : 'Control'));
}

/**
 * Turn what a user typed into a link field into a safe `href`.
 *
 * A bare host gets `https://`, a bare address gets `mailto:`; allowed schemes (`http:`,
 * `https:`, `mailto:`, `tel:`) and relative references (`/`, `#`, `?`) are kept. Unsafe
 * schemes (`javascript:`, `data:`, `vbscript:`, etc.) and blank input return `''` so the
 * caller treats them as invalid / remove rather than writing an XSS payload to the DOM.
 */
export function NormalizeHref(input: string): string {
    const value = input.trim();
    if (value === '' || /[\u0000-\u001F\u007F]/.test(value)) {
        return '';
    }
    if (/^(\/|#|\?)/.test(value)) {
        return value;
    }
    if (isBareHostWithPort(value)) {
        return `https://${value}`;
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
        return IsSafeHref(value) ? value : '';
    }
    if (isBareEmailAddress(value)) {
        return `mailto:${value}`;
    }
    return `https://${value}`;
}

/**
 * Linear-time check for a bare `host:port[/path]` (e.g. `localhost:4200` or
 * `example.com:8080/path`) so it is normalized with `https://` instead of being misread as an
 * unknown URI scheme like `localhost:`.
 */
function isBareHostWithPort(value: string): boolean {
    const colon = value.indexOf(':');
    if (colon <= 0) {
        return false;
    }
    const host = value.slice(0, colon);
    const lowerHost = host.toLowerCase();
    const isLocalhost = lowerHost === 'localhost';
    if (!isLocalhost) {
        if (!host.includes('.') || host.startsWith('.') || host.endsWith('.') || host.includes('..')) {
            return false;
        }
    }
    for (let i = 0; i < host.length; i += 1) {
        const ch = host.charCodeAt(i);
        const valid =
            (ch >= 65 && ch <= 90) ||
            (ch >= 97 && ch <= 122) ||
            (ch >= 48 && ch <= 57) ||
            ch === 45 || // '-'
            ch === 46; // '.'
        if (!valid) {
            return false;
        }
    }
    // Port must be 1..5 ASCII digits, followed by end-of-string or `/`, `?`, `#`.
    let portEnd = colon + 1;
    while (portEnd < value.length) {
        const ch = value.charCodeAt(portEnd);
        if (ch < 48 || ch > 57) {
            break;
        }
        portEnd += 1;
    }
    const portLen = portEnd - (colon + 1);
    if (portLen === 0 || portLen > 5) {
        return false;
    }
    if (portEnd < value.length) {
        const next = value.charCodeAt(portEnd);
        if (next !== 47 && next !== 63 && next !== 35) { // '/', '?', '#'
            return false;
        }
    }
    for (let i = portEnd; i < value.length; i += 1) {
        if (value.charCodeAt(i) <= 32) {
            return false;
        }
    }
    return true;
}

/** Linear-time check for a bare email address (`local@domain.tld`) with no whitespace or `/`. */
function isBareEmailAddress(value: string): boolean {
    const at = value.indexOf('@');
    if (at <= 0 || at !== value.lastIndexOf('@')) {
        return false;
    }
    const domain = value.slice(at + 1);
    if (domain.length < 3 || domain.startsWith('.') || domain.endsWith('.') || !domain.includes('.') || domain.includes('..')) {
        return false;
    }
    for (let i = 0; i < value.length; i += 1) {
        const ch = value.charCodeAt(i);
        if (ch <= 32 || ch === 47) {
            return false;
        }
    }
    return true;
}
