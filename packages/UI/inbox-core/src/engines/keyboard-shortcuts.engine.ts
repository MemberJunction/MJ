/**
 * Pure L0 Keyboard Shortcut dispatcher and shortcut reference catalog.
 * Supports: c, j/k, e, u, r, a, f, l, s, z, Cmd/Ctrl+K, ?, Escape.
 */

/** Canonical Inbox keyboard command identifiers. */
export type InboxKeyboardCommand =
  | 'Compose'
  | 'NextThread'
  | 'PrevThread'
  | 'Archive'
  | 'ToggleUnread'
  | 'Reply'
  | 'ReplyAll'
  | 'Forward'
  | 'OpenTagPicker'
  | 'AttachToRecord'
  | 'Snooze'
  | 'UndoOutbox'
  | 'OpenSearch'
  | 'OpenShortcuts'
  | 'CloseModal';

/** Normalized keyboard event payload (DOM-free for L0 unit testing). */
export interface InboxKeyEventInput {
  Key: string;
  MetaKey: boolean;
  CtrlKey: boolean;
  AltKey: boolean;
  ShiftKey: boolean;
  IsEditableTarget: boolean;
}

/** Descriptor displayed in the `?` Keyboard Shortcuts modal. */
export interface InboxShortcutDescriptor {
  Keys: string;
  Label: string;
  Command: InboxKeyboardCommand;
}

/** Authoritative catalog of Inbox keyboard shortcuts. */
export const INBOX_KEYBOARD_SHORTCUTS: ReadonlyArray<InboxShortcutDescriptor> = [
  { Keys: 'c', Label: 'Compose new message', Command: 'Compose' },
  { Keys: 'j / k', Label: 'Next / previous thread', Command: 'NextThread' },
  { Keys: 'e', Label: 'Archive thread', Command: 'Archive' },
  { Keys: 'u', Label: 'Toggle read / unread', Command: 'ToggleUnread' },
  { Keys: 'r', Label: 'Reply to thread', Command: 'Reply' },
  { Keys: 'a', Label: 'Reply all', Command: 'ReplyAll' },
  { Keys: 'f', Label: 'Forward thread', Command: 'Forward' },
  { Keys: 'l', Label: 'Tag / label thread', Command: 'OpenTagPicker' },
  { Keys: 'Shift+L', Label: 'Attach to MJ record', Command: 'AttachToRecord' },
  { Keys: 's', Label: 'Snooze thread', Command: 'Snooze' },
  { Keys: 'z', Label: 'Undo queued send', Command: 'UndoOutbox' },
  { Keys: '⌘K', Label: 'Unified search', Command: 'OpenSearch' },
  { Keys: '?', Label: 'Keyboard shortcuts', Command: 'OpenShortcuts' },
];

/** Map a normalized keyboard event to an {@link InboxKeyboardCommand} or `null`. */
export function ResolveInboxKeyboardCommand(
  input: InboxKeyEventInput,
): InboxKeyboardCommand | null {
  const keyLower = input.Key.toLowerCase();

  if (keyLower === 'escape') {
    return 'CloseModal';
  }

  if ((input.MetaKey || input.CtrlKey) && keyLower === 'k') {
    return 'OpenSearch';
  }

  // Never hijack single-key shortcuts while typing inside inputs, textareas, or selects.
  if (input.IsEditableTarget || input.MetaKey || input.CtrlKey || input.AltKey) {
    return null;
  }

  if (input.Key === '?') {
    return 'OpenShortcuts';
  }

  switch (keyLower) {
    case 'c':
      return 'Compose';
    case 'j':
      return 'NextThread';
    case 'k':
      return 'PrevThread';
    case 'e':
      return 'Archive';
    case 'u':
      return 'ToggleUnread';
    case 'r':
      return 'Reply';
    case 'a':
      return 'ReplyAll';
    case 'f':
      return 'Forward';
    case 'l':
      return input.ShiftKey ? 'AttachToRecord' : 'OpenTagPicker';
    case 's':
      return 'Snooze';
    case 'z':
      return 'UndoOutbox';
    default:
      return null;
  }
}
