import { ActiveAction, NotifyProgress, type StartProgressDeadline } from './ObjectiveProgressPolicy';
import type { RunActionParams } from '@memberjunction/actions-base';
import type { BaseAction } from './BaseAction';

/** Internal only. No renewal handle is placed on action inputs or passed to runtime code. */
interface ProgressWindow {
   params: RunActionParams;
   action?: BaseAction;
   deadline: ReturnType<typeof StartProgressDeadline>;
   seen: Set<string>;
}

// Each invocation gets a new chained signal, even when a caller reuses its parameters.
const windows = new WeakMap<AbortSignal, ProgressWindow>();

export function OpenProgressWindow(signal: AbortSignal, params: RunActionParams, deadline: ReturnType<typeof StartProgressDeadline>): void {
   windows.set(signal, { params, deadline, seen: new Set() });
}

export function CloseProgressWindow(signal: AbortSignal): void {
   windows.delete(signal);
}

export async function RunWithProgress(action: BaseAction, params: RunActionParams) {
   const signal = params.AbortSignal;
   const window = signal && windows.get(signal);
   if (!window || window.params !== params) return ActiveAction.run(undefined, () => action.Run(params));
   window.action = action;
   try {
      return await ActiveAction.run(ms => {
         if (signal && !signal.aborted && windows.get(signal) === window && window.action === action) window.deadline.Bind(ms);
      }, () => action.Run(params));
   } finally {
      window.action = undefined;
   }
}

export function ReportMilestone(action: BaseAction, params: RunActionParams, milestoneKey: string): boolean {
   const signal = params.AbortSignal;
   if (!signal || signal.aborted || typeof milestoneKey !== 'string') return false;
   const window = windows.get(signal);
   if (!window || window.params !== params || window.action !== action) return false;
   const key = milestoneKey.trim();
   if (!key || window.seen.has(key) || !window.deadline.Renew()) return false;
   window.seen.add(key);
   NotifyProgress(key);
   return true;
}
