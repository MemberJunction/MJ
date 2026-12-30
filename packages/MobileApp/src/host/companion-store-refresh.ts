/**
 * @fileoverview Pure foreground-refresh dispatcher for companion module stores
 * (`MobileInboxStore` and `MobileApprovalsStore`), isolated from UI/Expo provider imports.
 */

import { MobileCalendarStore } from '@/calendar/calendar-store';
import { MobileApprovalsStore } from '@/components/home/approvals-store';
import { MobileModulePluginRegistry } from '@/host/BaseMobileModulePlugin';
import { MobileInboxStore } from '@/inbox/inbox-store';

const INBOX_MODULE_KEY_LOWER = 'mjinbox';
const APPROVALS_MODULE_KEY_LOWER = 'mjapprovals';
const CALENDAR_MODULE_KEY_LOWER = 'mjcalendar';

/**
 * Refreshes enabled companion stores (`MobileInboxStore` and `MobileApprovalsStore`) in
 * parallel based on the active brand's `enabledModules` configuration.
 */
export async function RefreshEnabledCompanionStores(
    enabledModules?: readonly string[] | null,
): Promise<void> {
    const enabledKeys = new Set(
        MobileModulePluginRegistry.Instance.ResolveEnabledPlugins(enabledModules ?? null).map(
            (plugin) => plugin.ModuleKey.toLowerCase(),
        ),
    );
    const tasks: Array<Promise<void>> = [];
    if (enabledKeys.has(INBOX_MODULE_KEY_LOWER)) {
        tasks.push(MobileInboxStore.Instance.Refresh());
    }
    if (enabledKeys.has(APPROVALS_MODULE_KEY_LOWER)) {
        tasks.push(MobileApprovalsStore.Instance.Refresh());
    }
    if (enabledKeys.has(CALENDAR_MODULE_KEY_LOWER) || enabledKeys.has(INBOX_MODULE_KEY_LOWER)) {
        tasks.push(MobileCalendarStore.Instance.Refresh().catch(() => undefined));
    }
    if (tasks.length > 0) {
        await Promise.all(tasks);
    }
}
