import { EMPTY, Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { AuthorizationInfo, AuthorizationRoleInfo, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import { AdminAnalyticsAuditComponent } from './admin-analytics-audit.component';
import { AdminAuthorizationsResourceComponent } from './admin-authorizations-resource.component';
import { AdminDataSchemaComponent } from './admin-data-schema.component';
import { AdminDevToolsResourceComponent } from './admin-dev-tools-resource.component';
import { AdminIdentityAccessComponent } from './admin-identity-access.component';
import { AdminMonitoringComponent } from './admin-monitoring.component';
import { AdminOverviewResourceComponent } from './admin-overview-resource.component';
import { AdminSystemDevComponent } from './admin-system-dev.component';
import { AdminUsageAnalyticsService } from './services/admin-usage-analytics.service';
import { BuildWatchlistSignals } from './widgets/admin-security-watchlist-widget.component';

describe('BuildWatchlistSignals (DOM)', () => {
    it('emits UNAVAILABLE instead of CLEAR when MJ: Audit Logs could not be read', () => {
        const svc = new AdminUsageAnalyticsService();
        const snap = svc.AggregateSnapshot({
            windowDays: 30,
            now: new Date('2026-12-15T12:00:00.000Z'),
            users: [],
            audits: [],
            recLogs: [],
            convs: [],
            aiRuns: [],
            errors: [],
            dashboards: [],
            collections: [],
            sources: {
                AuditLogs: {
                    Ok: false,
                    Truncated: false,
                    RowCount: 0,
                    MaxRows: 1000,
                    UnavailableReason: 'Read permission denied',
                },
            },
        });

        const signals = BuildWatchlistSignals(snap, null);
        const auditSignal = signals.find((s) => s.Id === 'failed-logins');
        expect(auditSignal).toBeDefined();
        expect(auditSignal?.Badge).toBe('UNAVAILABLE');
        expect(auditSignal?.Tone).toBe('warning');
        expect(auditSignal?.Detail).toContain('Read permission denied');
    });

    it('emits CLEAR when MJ: Audit Logs succeeded with zero failed logins', () => {
        const svc = new AdminUsageAnalyticsService();
        const snap = svc.AggregateSnapshot({
            windowDays: 30,
            now: new Date('2026-12-15T12:00:00.000Z'),
            users: [],
            audits: [],
            recLogs: [],
            convs: [],
            aiRuns: [],
            errors: [],
            dashboards: [],
            collections: [],
        });

        const signals = BuildWatchlistSignals(snap, null);
        const auditSignal = signals.find((s) => s.Id === 'failed-logins');
        expect(auditSignal?.Badge).toBe('CLEAR');
        expect(auditSignal?.Tone).toBe('success');
    });
});

describe('AdminAuthorizationsResourceComponent Owner-only gating (DOM)', () => {
    function makeComponent(isOwner: boolean): AdminAuthorizationsResourceComponent {
        const comp = Object.create(AdminAuthorizationsResourceComponent.prototype) as AdminAuthorizationsResourceComponent;
        comp.Provider = CreateFakeProvider({ currentUser: { IsOwner: isOwner } });
        return comp;
    }

    it('returns false for all mutation gates when the user is a non-Owner Developer', () => {
        const comp = makeComponent(false);
        expect(comp.CanEditAuthorizations).toBe(false);
        expect(comp.CanCreateRoleGrant).toBe(false);
        expect(comp.CanUpdateRoleGrant).toBe(false);
        expect(comp.CanDeleteRoleGrant).toBe(false);
    });

    it('returns true for all mutation gates when the user is an Owner', () => {
        const comp = makeComponent(true);
        expect(comp.CanEditAuthorizations).toBe(true);
        expect(comp.CanCreateRoleGrant).toBe(true);
        expect(comp.CanUpdateRoleGrant).toBe(true);
        expect(comp.CanDeleteRoleGrant).toBe(true);
    });
});

describe('Admin container authorization guards (DOM)', () => {
    const DEV_ROLE_ID = 'R0000000-0000-4000-8000-000000000001';
    const AUTH_ROOT_ID = 'C0711BA4-2682-4BA0-8579-1EA6F1CF7281';

    function makeAuthProvider(options: { isOwner?: boolean; grantRoot?: boolean }): IMetadataProvider {
        const currentUser = {
            ID: 'u-test',
            Name: options.isOwner ? 'Owner User' : 'Standard User',
            Type: options.isOwner ? 'Owner' : 'User',
            IsOwner: Boolean(options.isOwner),
            UserRoles: options.grantRoot ? [{ RoleID: DEV_ROLE_ID, Role: 'Developer' }] : [],
        } as unknown as UserInfo;
        const provider = {
            CurrentUser: currentUser,
            Authorizations: [] as AuthorizationInfo[],
            AuthorizationRoles: options.grantRoot
                ? [new AuthorizationRoleInfo({ ID: 'ar-root', AuthorizationID: AUTH_ROOT_ID, RoleID: DEV_ROLE_ID, Type: 'Allow' })]
                : [],
        } as unknown as IMetadataProvider;
        provider.Authorizations.push(
            new AuthorizationInfo({ ID: AUTH_ROOT_ID, Name: 'Admin: Access', ParentID: null, IsActive: true }, provider),
            new AuthorizationInfo({ ID: 'AD97DAE0-C606-46B6-9CB1-9C6F1BFBCF29', Name: 'Admin: Overview', ParentID: AUTH_ROOT_ID, IsActive: true }, provider),
            new AuthorizationInfo({ ID: '9AC6FEE0-D204-495C-AD8E-8A17235B7C2A', Name: 'Admin: Analytics', ParentID: AUTH_ROOT_ID, IsActive: true }, provider),
            new AuthorizationInfo({ ID: '6A3326AB-9083-4C2B-9152-7F76F4820AE5', Name: 'Admin: Identity & Access', ParentID: AUTH_ROOT_ID, IsActive: true }, provider),
            new AuthorizationInfo({ ID: 'AA4186BF-B55D-4B53-8780-7AA0478DAA48', Name: 'Admin: System & Dev', ParentID: AUTH_ROOT_ID, IsActive: true }, provider),
        );
        return provider;
    }

    function attachBaseResourceStubs(internals: Record<string, unknown>): void {
        internals['destroy$'] = new Subject<void>();
        internals['navigationService'] = {
            QueryParamChanged$: EMPTY,
            ObserveTabQueryParams: () => EMPTY,
            IsTabShowingResource: () => true,
        };
        internals['cdr'] = { markForCheck: vi.fn(), detectChanges: vi.fn() };
        internals['NotifyLoadComplete'] = vi.fn();
    }

    it('blocks AdminOverviewResourceComponent before loading metrics or dashboard when unauthorized', () => {
        const comp = Object.create(AdminOverviewResourceComponent.prototype) as AdminOverviewResourceComponent;
        const internals = comp as unknown as Record<string, unknown>;
        internals['RequiredAuthorizationName'] = 'Admin: Overview';
        attachBaseResourceStubs(internals);
        comp.Provider = makeAuthProvider({ isOwner: false, grantRoot: false });

        expect(comp.IsAuthorized).toBe(false);
        comp.ngOnInit();
        expect(comp.DashboardId).toBeNull();
        expect(comp.IsLoading).toBe(false);
        expect(comp.LoadError).toContain('permission');

        comp.Provider = makeAuthProvider({ isOwner: false, grantRoot: true });
        expect(comp.IsAuthorized).toBe(true);
    });

    it.each([
        ['AdminAnalyticsAuditComponent', AdminAnalyticsAuditComponent, 'Admin: Analytics'],
        ['AdminIdentityAccessComponent', AdminIdentityAccessComponent, 'Admin: Identity & Access'],
        ['AdminSystemDevComponent', AdminSystemDevComponent, 'Admin: System & Dev'],
        ['AdminMonitoringComponent', AdminMonitoringComponent, 'Admin: System & Dev'],
        ['AdminDevToolsResourceComponent', AdminDevToolsResourceComponent, 'Admin: System & Dev'],
        ['AdminDataSchemaComponent', AdminDataSchemaComponent, 'Admin: System & Dev'],
    ] as const)('blocks %s from exposing sections or rendering when missing %s', async (_name, Ctor, expectedAuth) => {
        const comp = Object.create(Ctor.prototype) as InstanceType<typeof Ctor>;
        const internals = comp as unknown as Record<string, unknown>;
        internals['RequiredAuthorizationName'] = expectedAuth;
        internals['Sections'] = [{ id: 's1', label: 'S1', icon: '', description: '' }];
        attachBaseResourceStubs(internals);
        comp.Provider = makeAuthProvider({ isOwner: false, grantRoot: false });

        expect(comp.IsAuthorized).toBe(false);
        expect(comp.VisibleSections).toEqual([]);

        await comp.ngOnInit();
        expect(comp.LoadError).toContain('permission');
        expect(comp.ActiveSection).toBeFalsy();

        comp.Provider = makeAuthProvider({ isOwner: false, grantRoot: true });
        expect(comp.IsAuthorized).toBe(true);
        expect(comp.VisibleSections).toHaveLength(1);
    });
});
