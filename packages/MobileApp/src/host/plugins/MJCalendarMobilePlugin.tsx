/**
 * @fileoverview Built-in Mobile Module Plugin registering the standalone User Calendar tab
 * (`calendar`), `BaseMobileResource` surface (`MJCalendarResource`), and `calendar/:eventKey`
 * deep-link handler.
 *
 * Opt-in at the shell tab level (`EnabledByDefault: false`) so default 5-tab companion deployments
 * preserve their exact tab count while Unified Inbox always embeds the Calendar switcher & Today
 * strip, and branded Option A manifests (`['home', 'inbox', 'calendar', 'chats', 'you']`) expose
 * Calendar as a dedicated bottom tab with zero shell edits!
 */

import type { ComponentType } from 'react';
import { RegisterClass } from '@memberjunction/global';
import { BaseMobileResource, type MobileResourceProps } from '@/host/BaseMobileResource';
import {
    BaseMobileModulePlugin,
    type MobileDeepLinkHandler,
    type MobilePluginSessionContext,
    type MobileTabContribution,
} from '@/host/BaseMobileModulePlugin';
import { MobileCalendarStore, UseMobileCalendarTodayCount } from '@/calendar/calendar-store';
import { MobileCalendarScreen } from '@/calendar/MobileCalendarScreen';

/** Driver class key shared between {@link MJCalendarMobileResource} and {@link MJCalendarMobilePlugin}. */
export const MJ_CALENDAR_RESOURCE_DRIVER_CLASS = 'MJCalendarResource';

/** Module key used in `BrandManifest.capabilities.enabledModules`. */
export const MJ_CALENDAR_MODULE_KEY = 'MJCalendar';

/** Reactive badge-count hook for the Calendar tab backed by {@link MobileCalendarStore}. */
export function UseCalendarTodayBadgeCount(): number {
    return UseMobileCalendarTodayCount();
}

function MJCalendarHostedResourceScreen({ NavItem, RouteParams }: MobileResourceProps) {
    const initialEventId = RouteParams?.['eventKey'] ?? NavItem.RecordID ?? null;
    return <MobileCalendarScreen ShowHeader={true} InitialEventID={initialEventId} />;
}

/** Hosted mobile resource rendering the User Calendar Agenda & Day surface. */
@RegisterClass(BaseMobileResource, MJ_CALENDAR_RESOURCE_DRIVER_CLASS)
export class MJCalendarMobileResource extends BaseMobileResource {
    public get Component(): ComponentType<MobileResourceProps> {
        return MJCalendarHostedResourceScreen;
    }

    public override get Title(): string | null {
        return 'Calendar';
    }
}

/** Mobile Module Plugin registering the User Calendar tab & `calendar/:eventKey` deep link. */
@RegisterClass(BaseMobileModulePlugin, MJ_CALENDAR_MODULE_KEY)
export class MJCalendarMobilePlugin extends BaseMobileModulePlugin {
    public get ModuleKey(): string {
        return MJ_CALENDAR_MODULE_KEY;
    }

    public get DisplayName(): string {
        return 'User Calendar';
    }

    public get ApplicationSlug(): string {
        return 'mj-calendar';
    }

    public override get EnabledByDefault(): boolean {
        return false;
    }

    public override get TabContributions(): readonly MobileTabContribution[] {
        return [
            {
                RouteSlug: 'calendar',
                Label: 'Calendar',
                Icon: 'Calendar',
                Order: 18,
                UseBadgeCount: UseCalendarTodayBadgeCount,
                ResourceDriverClass: MJ_CALENDAR_RESOURCE_DRIVER_CLASS,
            },
        ];
    }

    public override get DeepLinkHandlers(): readonly MobileDeepLinkHandler[] {
        return [
            {
                Pattern: 'calendar/:eventKey',
                ResolveRoute: (params) => {
                    const eventKey = params['eventKey']?.trim();
                    if (!eventKey) return null;
                    return {
                        Route: '/plugin/calendar',
                        Params: { id: eventKey, eventKey },
                        DriverClass: MJ_CALENDAR_RESOURCE_DRIVER_CLASS,
                    };
                },
            },
        ];
    }

    public override async OnSessionReady(_ctx: MobilePluginSessionContext): Promise<void> {
        await MobileCalendarStore.Instance.Refresh();
    }
}

/** Tree-shaking guard ensuring `@RegisterClass` side effects execute in production bundles. */
export function LoadMJCalendarMobilePlugin(): void {
    /* intentionally empty — preserves @RegisterClass registration */
}
