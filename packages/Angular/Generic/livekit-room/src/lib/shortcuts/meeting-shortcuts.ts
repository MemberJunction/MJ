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
 * Resolves a `KeyboardEvent` to a {@link MeetingShortcutAction}, or `null` if focus is inside
 * an editable element, modifier keys (`Ctrl`/`Meta`/`Alt`) are held, or the key is unmapped.
 */
export function ResolveMeetingShortcut(event: KeyboardEvent): MeetingShortcutAction | null {
  if (event.ctrlKey || event.metaKey || event.altKey) {
    return null;
  }
  if (IsEditableFocusTarget(event.target)) {
    return null;
  }
  if (typeof document !== 'undefined' && IsEditableFocusTarget(document.activeElement)) {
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
