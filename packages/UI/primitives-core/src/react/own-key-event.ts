import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

/**
 * True when a key event belongs to the interactive host itself: pressed on the host, not on a control
 * nested inside it, and without a modifier key, so shortcuts such as Cmd+Enter stay the browser's.
 */
export function IsOwnUnmodifiedKeyEvent(event: ReactKeyboardEvent<HTMLElement>): boolean {
  const hasModifier = event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;
  return event.target === event.currentTarget && !hasModifier;
}
