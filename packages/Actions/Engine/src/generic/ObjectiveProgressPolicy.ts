import { AsyncLocalStorage } from 'node:async_hooks';
import { IsValidUUID, NormalizeUUID } from '@memberjunction/global';

/** Host-authorized interval between confirmed, distinct receipts, in milliseconds. */
export interface ObjectiveProgressPolicy {
   readonly InactivityTimeoutMs: number;
}

const policies = new Map<string, ObjectiveProgressPolicy>();
const runPolicy = new AsyncLocalStorage<{ policy?: ObjectiveProgressPolicy }>();
export const ActiveAction = new AsyncLocalStorage<((ms: number) => void) | undefined>();
const listeners = new AsyncLocalStorage<ReadonlyArray<(key: string) => void>>();

export function ValidateProgressPolicy(policy: ObjectiveProgressPolicy): ObjectiveProgressPolicy {
   if (!Number.isSafeInteger(policy.InactivityTimeoutMs) || policy.InactivityTimeoutMs <= 0) {
      throw new Error('An objective progress window must be a positive integer in milliseconds.');
   }
   return Object.freeze({ InactivityTimeoutMs: policy.InactivityTimeoutMs });
}

/** Register an exact class action ID in trusted host bootstrap on every executing worker. */
export function RegisterObjectiveProgressAction(actionId: string, policy: ObjectiveProgressPolicy): void {
   if (!IsValidUUID(actionId)) throw new Error('A valid action ID is required.');
   policies.set(NormalizeUUID(actionId), ValidateProgressPolicy(policy));
}

/** A server-only scope for a run. It never opts an unregistered action or agent in. */
export async function RunWithObjectiveProgressPolicy<T>(policy: ObjectiveProgressPolicy, work: () => Promise<T>): Promise<T> {
   const scope: { policy?: ObjectiveProgressPolicy } = { policy: ValidateProgressPolicy(policy) };
   // A durable worker can only read the trusted launch policy after entering the class.
   // Bind that first scope once, without restarting the clock during hydration.
   if (!GetCurrentObjectiveProgressPolicy()) ActiveAction.getStore()?.(policy.InactivityTimeoutMs);
   try {
      return await runPolicy.run(scope, work);
   } finally {
      scope.policy = undefined;
   }
}

export function GetCurrentObjectiveProgressPolicy(): ObjectiveProgressPolicy | undefined {
   return runPolicy.getStore()?.policy;
}

export function ActionProgressPolicy(actionId: string): ObjectiveProgressPolicy | undefined {
   const registered = actionId && policies.get(NormalizeUUID(actionId));
   return registered ? GetCurrentObjectiveProgressPolicy() ?? registered : undefined;
}

// Node timers accept signed 32-bit delays. Long windows must not overflow into a one-ms timer.
const timerRangeMs = 2 ** 31 - 1;

/** Monotonic deadline. A delayed event loop cannot revive an expired run. */
export function StartProgressDeadline(durationMs: number, expire: () => void) {
   const start = performance.now();
   let deadline = start + durationMs;
   let bound = false;
   let timer: ReturnType<typeof setTimeout>;
   function arm() {
      timer = setTimeout(() => {
         if (performance.now() < deadline) arm();
         else expire();
      }, Math.min(timerRangeMs, Math.max(1, Math.ceil(deadline - performance.now()))));
   }
   arm();
   return {
      Stop: () => clearTimeout(timer),
      Bind: (ms: number) => {
         if (bound || performance.now() >= deadline) return;
         bound = true;
         durationMs = ms;
         deadline = start + durationMs;
         clearTimeout(timer);
         if (performance.now() >= deadline) expire();
         else arm();
      },
      Duration: () => durationMs,
      Renew: () => {
         const now = performance.now();
         if (now >= deadline) return false;
         bound = true;
         deadline = now + durationMs;
         clearTimeout(timer);
         arm();
         return true;
      },
   };
}

/** Publishes only from the protected class path. Never exported by the package entry point. */
export function NotifyProgress(key: string): void {
   for (const receive of listeners.getStore() ?? []) receive(key);
}

/**
 * Keeps an enclosing registered agent protected during suspended provider/action waits.
 * A receipt replayed by a second invocation remains a duplicate in the enclosing scope.
 */
export async function RunWithObjectiveProgressGuard<T>(
   policy: ObjectiveProgressPolicy, controller: AbortController, work: () => Promise<T>
): Promise<T> {
   const { InactivityTimeoutMs } = ValidateProgressPolicy(policy);
   const seen = new Set<string>();
   const deadline = StartProgressDeadline(InactivityTimeoutMs, () => controller.abort('No new verified progress within the inactivity window'));
   let active = true;
   const receive = (key: string) => {
      if (active && !controller.signal.aborted && !seen.has(key) && deadline.Renew()) seen.add(key);
   };
   try {
      return await listeners.run([...(listeners.getStore() ?? []), receive], work);
   } finally {
      active = false;
      deadline.Stop();
      seen.clear();
   }
}
