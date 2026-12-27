/**
 * @fileoverview AppState lifecycle coordinator for companion module stores
 * (`MobileInboxStore` and `MobileApprovalsStore`).
 *
 * - On `background` / `inactive`: flushes any armed 10-second Inbox Undo triage commit so
 *   edits are persisted before the OS suspends the process.
 * - On return to `active`: refreshes enabled companion stores (`MJInbox`, `MJApprovals`) when
 *   the MJ session is `ready` so the Inbox list, tab badge, Home KPI pulse, and Pending
 *   Approvals stay fresh after background arrival of notifications or agent requests.
 */

import { useEffect, useRef } from 'react';
import { RefreshEnabledCompanionStores } from '@/host/companion-store-refresh';
import { SubscribeInboxBackgroundFlush } from '@/inbox/inbox-store';
import { useMJ } from '@/providers/mj-provider';

/**
 * Subscribes to `AppState` transitions inside `<MJProviderRoot>` to flush pending inbox
 * triage actions on background and refresh Inbox + Approvals when returning to foreground.
 */
export function UseCompanionStoresLifecycle(): void {
    const { status, stampedBrand } = useMJ();
    const statusRef = useRef(status);
    statusRef.current = status;
    const enabledModulesRef = useRef<readonly string[] | null>(
        stampedBrand.Capabilities.EnabledModules ?? null,
    );
    enabledModulesRef.current = stampedBrand.Capabilities.EnabledModules ?? null;

    useEffect(
        () =>
            SubscribeInboxBackgroundFlush({
                OnForeground: () => {
                    if (statusRef.current !== 'ready') return;
                    void RefreshEnabledCompanionStores(enabledModulesRef.current);
                },
            }),
        [],
    );
}

/** Zero-render boot component mounted inside `<MJProviderRoot>` in `app/_layout.tsx`. */
export function CompanionStoresLifecycleBoot(): null {
    UseCompanionStoresLifecycle();
    return null;
}
