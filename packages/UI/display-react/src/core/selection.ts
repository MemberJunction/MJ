/**
 * Shared selection controller hook ensuring every L1R widget synchronously fires
 * `OnBeforeSelectionChange` / `OnAfterSelectionChange` and honors `args.Cancel`.
 */

import { useCallback, useMemo, useState } from 'react';
import {
  AfterSelectionChangeEventArgs,
  BeforeSelectionChangeEventArgs,
} from './events.js';

/** Controlled/uncontrolled selection state returned by {@link UseSelectionController}. */
export interface SelectionControllerResult {
  ActiveSelectedKeys: ReadonlySet<string>;
  CommitSelection: (nextKeys: readonly string[]) => boolean;
}

/**
 * Manages widget selection with synchronous cancellable `OnBeforeSelectionChange`
 * and `OnAfterSelectionChange` dispatch.
 */
export function UseSelectionController(
  source: string,
  controlledKeys?: readonly string[],
  onBefore?: (args: BeforeSelectionChangeEventArgs) => void,
  onAfter?: (args: AfterSelectionChangeEventArgs) => void,
): SelectionControllerResult {
  const [internalSelected, setInternalSelected] = useState<Set<string>>(
    () => new Set(controlledKeys ?? []),
  );

  const activeSelectedKeys = useMemo<ReadonlySet<string>>(
    () => (controlledKeys ? new Set(controlledKeys) : internalSelected),
    [controlledKeys, internalSelected],
  );

  const commitSelection = useCallback(
    (nextKeys: readonly string[]): boolean => {
      const previousKeys = Array.from(activeSelectedKeys);
      const before = new BeforeSelectionChangeEventArgs(source, previousKeys, nextKeys);
      onBefore?.(before);
      if (before.Cancel) return false;
      setInternalSelected(new Set(nextKeys));
      onAfter?.(new AfterSelectionChangeEventArgs(source, nextKeys));
      return true;
    },
    [source, activeSelectedKeys, onBefore, onAfter],
  );

  return { ActiveSelectedKeys: activeSelectedKeys, CommitSelection: commitSelection };
}
