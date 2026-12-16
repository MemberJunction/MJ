/**
 * @fileoverview Pure focus-guard and keyboard shortcut mapping helpers for LiveKit meetings.
 * Ensures meeting hotkeys (`M`, `V`, hold-`Space` PTT, `H`, `S`, `C`, `?`) execute only when
 * keyboard focus sits outside editable form fields, chat composers, and `contenteditable` surfaces.
 *
 * @module @memberjunction/ng-livekit-room
 */

/** Meeting action triggered by a keyboard shortcut. */
export type MeetingShortcutAction =
  | 'toggle-mic'
  | 'toggle-camera'
  | 'push-to-talk'
  | 'toggle-hand'
  | 'toggle-screen-share'
  | 'toggle-chat'
  | 'toggle-help';

/** Metadata describing one keyboard shortcut for rendering in the shortcut help overlay. */
export interface MeetingShortcutDefinition {
  /** Keycap label shown in the UI (`M`, `V`, `Space`, `H`, `S`, `C`, `?`). */
  Key: string;
  /** Short action title. */
  Label: string;
  /** Detailed description of the shortcut behavior. */
  Description: string;
  /** Mapped {@link MeetingShortcutAction}. */
  Action: MeetingShortcutAction;
}

/** Complete ordered list of supported LiveKit meeting keyboard shortcuts. */
export const MEETING_SHORTCUT_DEFINITIONS: readonly MeetingShortcutDefinition[] = [
  { Key: 'M', Label: 'Mute / Unmute', Description: 'Toggle your microphone', Action: 'toggle-mic' },
  { Key: 'V', Label: 'Camera', Description: 'Turn your camera on or off', Action: 'toggle-camera' },
  { Key: 'Space', Label: 'Push-to-Talk', Description: 'Hold while muted to speak temporarily', Action: 'push-to-talk' },
  { Key: 'H', Label: 'Raise Hand', Description: 'Raise or lower your hand', Action: 'toggle-hand' },
  { Key: 'S', Label: 'Share Screen', Description: 'Start or stop sharing your screen', Action: 'toggle-screen-share' },
  { Key: 'C', Label: 'Chat', Description: 'Open or close the meeting chat panel', Action: 'toggle-chat' },
  { Key: '?', Label: 'Shortcuts', Description: 'Show or hide this keyboard shortcut guide', Action: 'toggle-help' },
];

const EDITABLE_TAG_NAMES = new Set(['INPUT', 'TEXTAREA', 'SELECT']);
const EDITABLE_ANCESTOR_SELECTOR = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]';

/**
 * Returns `true` when `target` (or any ancestor) is an editable input, textarea, select, or
 * `contenteditable` element where meeting hotkeys must yield to normal typing.
 */
export function IsEditableFocusTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') {
    return false;
  }
  const el = target as Partial<HTMLElement>;
  const tagName = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (EDITABLE_TAG_NAMES.has(tagName)) {
    return true;
  }
  if (el.isContentEditable === true) {
    return true;
  }
  if (typeof el.getAttribute === 'function') {
    const attr = el.getAttribute('contenteditable');
    if (attr !== null && attr.toLowerCase() !== 'false') {
      return true;
    }
  }
  if (typeof el.closest === 'function') {
    return el.closest(EDITABLE_ANCESTOR_SELECTOR) !== null;
  }
  return false;
}

/**
 * Interactive controls whose own keyboard activation (Space / Enter) must never double as a meeting hotkey: pressing
 * Space on a focused button activates the button — it must not also open the microphone.
 */
export const MEETING_SHORTCUT_INTERACTIVE_SELECTOR = [
  'button',
  'a[href]',
  'input',
  'select',
  'textarea',
  'summary',
  '[role="button"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="option"]',
  '[role="tab"]',
  '[role="switch"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="slider"]',
  '[role="textbox"]',
  '[contenteditable]:not([contenteditable="false"])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

/**
 * Explicit shortcut surfaces: focusable meeting containers (the room root, its stage) that exist to receive meeting
 * hotkeys, so their own `tabindex` never disqualifies them. Hosts may mark another container with
 * `data-meet-shortcut-surface`.
 */
export const MEETING_SHORTCUT_SURFACE_SELECTOR = '.lk-room, .lk-room__stage, [data-meet-shortcut-surface]';

/** Type guard: whether an event target is a DOM node (as opposed to `window` or another non-DOM target). */
function isDomNode(target: EventTarget): target is Node {
  return typeof (target as Partial<Node>).nodeType === 'number';
}

/**
 * True for targets that mean "focus is on the page itself": `window` (any non-DOM target), the `document`, `<html>`
 * and `<body>`.
 */
function isDocumentLevelTarget(target: EventTarget): boolean {
  if (!isDomNode(target)) {
    return true;
  }
  if (target.nodeType === 9) {
    return true; // Node.DOCUMENT_NODE
  }
  const doc = target.ownerDocument;
  return !!doc && (target === doc.body || target === doc.documentElement);
}

/**
 * Returns `true` when `target` sits on (or inside) an interactive control — a button, link, form field, ARIA widget or
 * focusable element — whose own keyboard activation must win over meeting hotkeys. Explicit shortcut surfaces
 * ({@link MEETING_SHORTCUT_SURFACE_SELECTOR}) are not controls.
 */
export function IsInteractiveShortcutTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object' || isDocumentLevelTarget(target)) {
    return false;
  }
  const el = target as Partial<Element>;
  if (typeof el.closest !== 'function') {
    return false;
  }
  const control = el.closest(MEETING_SHORTCUT_INTERACTIVE_SELECTOR);
  if (!control) {
    return false;
  }
  return !control.matches(MEETING_SHORTCUT_SURFACE_SELECTOR);
}

/**
 * Whether a keyboard event may drive meeting hotkeys at all: not already handled (`defaultPrevented`), not typed into
 * an editable field or onto an interactive control, and — when `surface` is given — originating either at the page
 * level (`<body>` / `window`) or inside that meeting surface (never in an unrelated overlay or another part of the app).
 */
export function IsMeetingShortcutEvent(event: KeyboardEvent, surface?: Element | null): boolean {
  if (event.defaultPrevented) {
    return false;
  }
  const target = event.target;
  if (IsEditableFocusTarget(target) || IsInteractiveShortcutTarget(target)) {
    return false;
  }
  if (typeof document !== 'undefined' && IsEditableFocusTarget(document.activeElement)) {
    return false;
  }
  if (!surface || !target || isDocumentLevelTarget(target)) {
    return true;
  }
  return isDomNode(target) && surface.contains(target);
}

/**
 * Resolves a `KeyboardEvent` to a {@link MeetingShortcutAction}, or `null` if the event was already handled, focus is
 * inside an editable element or on an interactive control, the event came from outside `surface` (when given),
 * modifier keys (`Ctrl`/`Meta`/`Alt`) are held, or the key is unmapped.
 */
export function ResolveMeetingShortcut(event: KeyboardEvent, surface?: Element | null): MeetingShortcutAction | null {
  if (event.ctrlKey || event.metaKey || event.altKey) {
    return null;
  }
  if (!IsMeetingShortcutEvent(event, surface)) {
    return null;
  }
  if (event.code === 'Space' || event.key === ' ') {
    return 'push-to-talk';
  }
  if (event.key === '?' || (event.key === '/' && event.shiftKey)) {
    return 'toggle-help';
  }
  switch (event.key.toLowerCase()) {
    case 'm':
      return 'toggle-mic';
    case 'v':
      return 'toggle-camera';
    case 'h':
      return 'toggle-hand';
    case 's':
      return 'toggle-screen-share';
    case 'c':
      return 'toggle-chat';
    default:
      return null;
  }
}

/**
 * Returns `true` when `element` is attached to a document and neither it nor any ancestor is hidden with
 * `display: none` / `visibility: hidden`. A room kept mounted while minimized (CSS-hidden) is not rendered, so its
 * window-level shortcuts must not fire.
 */
export function IsElementRendered(element: Element | null | undefined): boolean {
  if (!element || !element.isConnected) {
    return false;
  }
  const view = element.ownerDocument?.defaultView;
  if (!view || typeof view.getComputedStyle !== 'function') {
    return true;
  }
  for (let node: Element | null = element; node; node = node.parentElement) {
    const style = view.getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden') {
      return false;
    }
  }
  return true;
}
