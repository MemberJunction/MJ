/**
 * @fileoverview Lightweight React context publishing whether {@link AppLockGate} is currently engaged.
 *
 * Kept in its own React-only module so UI sheets (such as {@link NotetakerSummarySheet}) can read
 * lock state without transitively importing native biometric modules.
 */

import { createContext, useContext } from 'react';

/** Context whose value is `true` while {@link AppLockGate} is covering the screen. */
export const AppLockContext = createContext<boolean>(false);

/**
 * Returns `true` while {@link AppLockGate} is engaged so native modal sheets can hide
 * themselves while locked and reappear seamlessly once the user authenticates.
 */
export function UseIsAppLocked(): boolean {
    try {
        return useContext(AppLockContext);
    } catch {
        // Pure-Node unit tests sometimes invoke function components directly outside a React render.
        return false;
    }
}
