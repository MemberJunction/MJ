import type { ComponentType } from 'react';
import { RegisterClass } from '@memberjunction/global';
import { BaseMobileResource, type MobileResourceProps } from '@/host/BaseMobileResource';
import {
    BaseMobileModulePlugin,
    type MobileDeepLinkHandler,
    type MobilePluginSessionContext,
    type MobileTabContribution,
} from '@/host/BaseMobileModulePlugin';
import { MobileCalendarStore } from '@/calendar/calendar-store';
import { MobileInboxStore, UseMobileInboxUnreadCount } from '@/inbox/inbox-store';
import { MobileInboxScreen } from '@/inbox/MobileInboxScreen';

/** Driver class key shared between {@link MJInboxMobileResource} and {@link MJInboxMobilePlugin}. */
export const MJ_INBOX_RESOURCE_DRIVER_CLASS = 'MJInboxResource';

/** Module key used in `BrandManifest.capabilities.enabledModules`. */
export const MJ_INBOX_MODULE_KEY = 'MJInbox';

/** Reactive badge-count hook for the Inbox tab backed by {@link MobileInboxStore}. */
export function UseInboxUnreadCount(): number {
    return UseMobileInboxUnreadCount();
}

function MJInboxHostedResourceScreen({ NavItem }: MobileResourceProps) {
    return <MobileInboxScreen ShowHeader={false} InitialThreadKey={NavItem.RecordID ?? null} />;
}

/** Hosted mobile resource rendering the Unified Inbox triage surface. */
@RegisterClass(BaseMobileResource, MJ_INBOX_RESOURCE_DRIVER_CLASS)
export class MJInboxMobileResource extends BaseMobileResource {
    public get Component(): ComponentType<MobileResourceProps> {
        return MJInboxHostedResourceScreen;
    }

    public override get Title(): string | null {
        return 'Inbox';
    }
}

/**
 * Built-in Mobile Module Plugin registering the Unified Inbox tab contribution,
 * `BaseMobileResource` surface, and `inbox/:threadKey` deep-link handler.
 */
@RegisterClass(BaseMobileModulePlugin, MJ_INBOX_MODULE_KEY)
export class MJInboxMobilePlugin extends BaseMobileModulePlugin {
    public get ModuleKey(): string {
        return MJ_INBOX_MODULE_KEY;
    }

    public get DisplayName(): string {
        return 'Unified Inbox';
    }

    public get ApplicationSlug(): string {
        return 'mj-inbox';
    }

    public override get TabContributions(): readonly MobileTabContribution[] {
        return [
            {
                RouteSlug: 'inbox',
                Label: 'Inbox',
                Icon: 'Inbox',
                Order: 15,
                UseBadgeCount: UseInboxUnreadCount,
                ResourceDriverClass: MJ_INBOX_RESOURCE_DRIVER_CLASS,
            },
        ];
    }

    public override get DeepLinkHandlers(): readonly MobileDeepLinkHandler[] {
        return [
            {
                Pattern: 'inbox/:threadKey',
                ResolveRoute: (params) => {
                    const threadKey = params['threadKey']?.trim();
                    if (!threadKey) return null;
                    return {
                        Route: '/inbox',
                        Params: { threadKey },
                        DriverClass: MJ_INBOX_RESOURCE_DRIVER_CLASS,
                    };
                },
            },
        ];
    }

    public override async OnSessionReady(_ctx: MobilePluginSessionContext): Promise<void> {
        await MobileInboxStore.Instance.Refresh();
        void MobileCalendarStore.Instance.Refresh().catch(() => undefined);
    }
}

/** Tree-shaking guard ensuring `@RegisterClass` side effects execute in production bundles. */
export function LoadMJInboxMobilePlugin(): void {
    /* intentionally empty — preserves @RegisterClass registration */
}
