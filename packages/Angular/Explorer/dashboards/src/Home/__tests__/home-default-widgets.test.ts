import '@angular/compiler';
import { describe, expect, it, vi, afterEach } from 'vitest';
import type { IMetadataProvider } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { MJGlobal } from '@memberjunction/global';
import { BaseDashboardPart, DiscoverCompiledWidgets } from '@memberjunction/ng-dashboard-viewer';
import { LoadHomeDefaultWidgets } from '../../core-dashboards.module';
import {
    HOME_NOTIFICATIONS_SUMMARY_WIDGET_CLASS,
    HOME_PINNED_SHORTCUTS_WIDGET_CLASS,
    HOME_QUICK_ACCESS_WIDGET_CLASS,
} from '../home-layered-layout';
import { HomeNotificationsSummaryWidgetComponent } from '../home-notifications-summary-widget.component';
import { HomePinnedShortcutsWidgetComponent } from '../home-pinned-shortcuts-widget.component';
import {
    HomeQuickAccessWidgetComponent,
    IsApplicationAccessibleForUser,
} from '../home-quick-access-widget.component';

describe('Core Home Compiled Angular Default Widgets (Registration & Access)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('registers all three compiled Angular default widgets in ClassFactory under BaseDashboardPart', () => {
        LoadHomeDefaultWidgets();

        const qaReg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseDashboardPart, HOME_QUICK_ACCESS_WIDGET_CLASS);
        const psReg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseDashboardPart, HOME_PINNED_SHORTCUTS_WIDGET_CLASS);
        const nsReg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseDashboardPart, HOME_NOTIFICATIONS_SUMMARY_WIDGET_CLASS);

        expect(qaReg?.SubClass).toBe(HomeQuickAccessWidgetComponent);
        expect(psReg?.SubClass).toBe(HomePinnedShortcutsWidgetComponent);
        expect(nsReg?.SubClass).toBe(HomeNotificationsSummaryWidgetComponent);

        const discovered = DiscoverCompiledWidgets(BaseDashboardPart);
        const names = discovered.map(d => d.CompiledWidgetClassName);
        expect(names).toContain(HOME_QUICK_ACCESS_WIDGET_CLASS);
        expect(names).toContain(HOME_PINNED_SHORTCUTS_WIDGET_CLASS);
        expect(names).toContain(HOME_NOTIFICATIONS_SUMMARY_WIDGET_CLASS);
    });

    it('exposes complete WidgetDiscoveryMetadata supporting home and dashboard surfaces', () => {
        expect(HomeQuickAccessWidgetComponent.WidgetDiscoveryMetadata.SupportedSurfaces).toEqual(['home', 'dashboard']);
        expect(HomePinnedShortcutsWidgetComponent.WidgetDiscoveryMetadata.SupportedSurfaces).toEqual(['home', 'dashboard']);
        expect(HomeNotificationsSummaryWidgetComponent.WidgetDiscoveryMetadata.SupportedSurfaces).toEqual(['home', 'dashboard']);
    });

    it('filters applications using UserInfoEngine access and installation status', () => {
        const engine = UserInfoEngine.Instance;
        vi.spyOn(engine, 'IsPermissionConstrained', 'get').mockReturnValue(false);
        vi.spyOn(engine, 'UserHasApplicationAccess').mockImplementation((id: string) => id !== 'app-denied-role');
        vi.spyOn(engine, 'CheckUserApplicationAccess').mockImplementation((id: string) => {
            if (id === 'app-inactive') return 'installed_inactive';
            if (id === 'app-denied-role') return 'not_authorized';
            return 'installed_active';
        });
        vi.spyOn(UserInfoEngine, 'GetProviderInstance').mockReturnValue(engine);
        const providerPartial: Partial<IMetadataProvider> = {
            EntityByName: () => undefined,
            Entities: [],
        };
        const provider = providerPartial as IMetadataProvider;

        expect(IsApplicationAccessibleForUser('app-ok', provider)).toBe(true);
        expect(IsApplicationAccessibleForUser('app-denied-role', provider)).toBe(false);
        expect(IsApplicationAccessibleForUser('app-inactive', provider)).toBe(false);
    });
});
