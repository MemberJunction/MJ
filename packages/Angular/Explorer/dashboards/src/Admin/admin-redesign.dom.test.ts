import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { EMPTY, Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { AuthorizationInfo, AuthorizationRoleInfo, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { NavigationService } from '@memberjunction/ng-shared';
import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import { HealthObservatoryService } from '../HealthObservatory/services/health-observatory.service';
import { AdminAnalyticsAuditComponent } from './admin-analytics-audit.component';
import { AdminAuthorizationsResourceComponent } from './admin-authorizations-resource.component';
import { AdminDataSchemaComponent } from './admin-data-schema.component';
import { AdminDevToolsResourceComponent } from './admin-dev-tools-resource.component';
import { AdminIdentityAccessComponent } from './admin-identity-access.component';
import { AdminMonitoringComponent } from './admin-monitoring.component';
import { AdminOverviewResourceComponent } from './admin-overview-resource.component';
import { AdminSystemDevComponent } from './admin-system-dev.component';
import { BaseAdminContainerComponent } from './base-admin-container.component';
import { AdminUsageAnalyticsService } from './services/admin-usage-analytics.service';
import { AdminMemberAdoptionWidgetComponent } from './widgets/admin-member-adoption-widget.component';
import { AdminRuntimeTelemetryWidgetComponent } from './widgets/admin-runtime-telemetry-widget.component';
import { AdminSecurityWatchlistWidgetComponent, BuildWatchlistSignals } from './widgets/admin-security-watchlist-widget.component';
import { AdminTopMembersWidgetComponent } from './widgets/admin-top-members-widget.component';
import { SystemHealthWidgetComponent } from '../SystemDiagnostics/system-health-widget.component';
import { EntityAdminDashboardComponent } from '../EntityAdmin/entity-admin-dashboard.component';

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
            new AuthorizationInfo({ ID: '17A92163-B57D-4D30-AAD0-7AB019E14826', Name: 'Admin: Analytics: Usage', ParentID: '9AC6FEE0-D204-495C-AD8E-8A17235B7C2A', IsActive: true }, provider),
            new AuthorizationInfo({ ID: 'BC639E71-18B9-4F75-BE88-D0A505CFF2C3', Name: 'Admin: Analytics: Audit Log', ParentID: '9AC6FEE0-D204-495C-AD8E-8A17235B7C2A', IsActive: true }, provider),
            new AuthorizationInfo({ ID: '6A3326AB-9083-4C2B-9152-7F76F4820AE5', Name: 'Admin: Identity & Access', ParentID: AUTH_ROOT_ID, IsActive: true }, provider),
            new AuthorizationInfo({ ID: 'AA4186BF-B55D-4B53-8780-7AA0478DAA48', Name: 'Admin: System & Dev', ParentID: AUTH_ROOT_ID, IsActive: true }, provider),
        );
        return provider;
    }

    function constructInInjectionContext<T>(factory: () => T): T {
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn(), detectChanges: vi.fn() } },
                {
                    provide: NavigationService,
                    useValue: {
                        QueryParamChanged$: EMPTY,
                        ResourceReattached$: EMPTY,
                        ObserveTabQueryParams: () => EMPTY,
                        IsTabShowingResource: () => true,
                        UpdateTabQueryParams: vi.fn(),
                    },
                },
                { provide: AdminUsageAnalyticsService, useValue: new AdminUsageAnalyticsService() },
                {
                    provide: HealthObservatoryService,
                    useValue: {
                        LatestHealthReport$: EMPTY,
                        RunHealthCheck: vi.fn(async () => null),
                    },
                },
            ],
        });
        return TestBed.runInInjectionContext(factory);
    }

    it('blocks AdminOverviewResourceComponent before loading metrics or dashboard when unauthorized', () => {
        const comp = constructInInjectionContext(() => new AdminOverviewResourceComponent());
        const internals = comp as unknown as Record<string, unknown>;
        internals['NotifyLoadComplete'] = vi.fn();
        comp.Provider = makeAuthProvider({ isOwner: false, grantRoot: false });

        expect(comp.RequiredAuthorizationName).toBe('Admin: Overview');
        expect(comp.IsAuthorized).toBe(false);
        comp.ngOnInit();
        expect(comp.DashboardId).toBeNull();
        expect(comp.IsLoading).toBe(false);
        expect(comp.LoadError).toContain('permission');

        comp.Provider = makeAuthProvider({ isOwner: false, grantRoot: true });
        expect(comp.IsAuthorized).toBe(true);
    });

    const adminContainerCases: Array<[string, () => BaseAdminContainerComponent, string]> = [
        ['AdminAnalyticsAuditComponent', () => new AdminAnalyticsAuditComponent(), 'Admin: Analytics'],
        ['AdminIdentityAccessComponent', () => new AdminIdentityAccessComponent(), 'Admin: Identity & Access'],
        ['AdminSystemDevComponent', () => new AdminSystemDevComponent(), 'Admin: System & Dev'],
        ['AdminMonitoringComponent', () => new AdminMonitoringComponent(), 'Admin: System & Dev'],
        ['AdminDevToolsResourceComponent', () => new AdminDevToolsResourceComponent(), 'Admin: System & Dev'],
        ['AdminDataSchemaComponent', () => new AdminDataSchemaComponent(), 'Admin: System & Dev'],
    ];

    it.each(adminContainerCases)('enforces real RequiredAuthorizationName on %s and blocks render, deep links, and section switches when missing %s', async (_name, createInstance, expectedAuth) => {
        const comp = constructInInjectionContext(createInstance);
        const internals = comp as unknown as Record<string, unknown>;
        internals['NotifyLoadComplete'] = vi.fn();
        comp.Provider = makeAuthProvider({ isOwner: false, grantRoot: false });

        expect(comp.RequiredAuthorizationName).toBe(expectedAuth);
        expect(comp.IsAuthorized).toBe(false);
        expect(comp.VisibleSections).toEqual([]);

        await comp.ngOnInit();
        expect(comp.LoadError).toContain('permission');
        expect(comp.ActiveSection).toBe('');

        // Deep-link and section-switch attempts must be ignored while unauthorized.
        const firstSection = comp.Sections[0];
        (comp as unknown as { OnQueryParamsChanged(p: Record<string, string>, s: 'deeplink'): void }).OnQueryParamsChanged(
            { section: firstSection.id },
            'deeplink',
        );
        await comp.OnSectionClick(firstSection);
        await comp.NavigateToSection(firstSection.id);
        expect(comp.ActiveSection).toBe('');

        comp.Provider = makeAuthProvider({ isOwner: false, grantRoot: true });
        expect(comp.IsAuthorized).toBe(true);
        expect(comp.VisibleSections.length).toBeGreaterThan(0);
    });

    it('blocks OnSectionClick and OnQueryParamsChanged for a child section whose authorization is missing', async () => {
        const comp = constructInInjectionContext(() => new AdminAnalyticsAuditComponent());
        const internals = comp as unknown as Record<string, unknown>;
        internals['NotifyLoadComplete'] = vi.fn();

        // Grant only Admin: Analytics: Usage (not Admin: Analytics: Audit Log) plus parent Admin: Analytics.
        const usageRoleId = 'R0000000-0000-4000-8000-000000000099';
        const analyticsAuthId = '9AC6FEE0-D204-495C-AD8E-8A17235B7C2A';
        const usageAuthId = '17A92163-B57D-4D30-AAD0-7AB019E14826';
        const auditAuthId = 'BC639E71-18B9-4F75-BE88-D0A505CFF2C3';
        const currentUser = {
            ID: 'u-usage-only',
            Name: 'Usage Viewer',
            Type: 'User',
            IsOwner: false,
            UserRoles: [{ RoleID: usageRoleId, Role: 'Analyst' }],
        } as unknown as UserInfo;
        const provider = {
            CurrentUser: currentUser,
            Authorizations: [] as AuthorizationInfo[],
            AuthorizationRoles: [
                new AuthorizationRoleInfo({ ID: 'ar-an', AuthorizationID: analyticsAuthId, RoleID: usageRoleId, Type: 'Allow' }),
                new AuthorizationRoleInfo({ ID: 'ar-us', AuthorizationID: usageAuthId, RoleID: usageRoleId, Type: 'Allow' }),
                new AuthorizationRoleInfo({ ID: 'ar-au', AuthorizationID: auditAuthId, RoleID: usageRoleId, Type: 'Deny' }),
            ],
        } as unknown as IMetadataProvider;
        provider.Authorizations.push(
            new AuthorizationInfo({ ID: analyticsAuthId, Name: 'Admin: Analytics', ParentID: null, IsActive: true }, provider),
            new AuthorizationInfo({ ID: usageAuthId, Name: 'Admin: Analytics: Usage', ParentID: analyticsAuthId, IsActive: true }, provider),
            new AuthorizationInfo({ ID: auditAuthId, Name: 'Admin: Analytics: Audit Log', ParentID: analyticsAuthId, IsActive: true }, provider),
        );
        comp.Provider = provider;

        expect(comp.IsAuthorized).toBe(true);
        expect(comp.VisibleSections.map((s) => s.id)).not.toContain('audit');

        const auditSection = comp.Sections.find((s) => s.id === 'audit')!;
        (comp as unknown as { OnQueryParamsChanged(p: Record<string, string>, s: 'deeplink'): void }).OnQueryParamsChanged(
            { section: 'audit' },
            'deeplink',
        );
        await comp.OnSectionClick(auditSection);
        expect(comp.ActiveSection).not.toBe('audit');
    });

    it('blocks all 5 Admin widgets from loading data when the user lacks authorization', async () => {
        const analyticsSvc = new AdminUsageAnalyticsService();
        const loadSnapshotSpy = vi.spyOn(analyticsSvc, 'LoadSnapshot').mockRejectedValue(new Error('should not be called'));
        const observatoryMock = {
            LatestHealthReport$: EMPTY,
            RunHealthCheck: vi.fn(async () => null),
            GetObservatoryMinuteSeries: vi.fn(async () => null),
            GetRecentRingBufferEvents: vi.fn(async () => []),
            GetOtelStatus: vi.fn(async () => null),
        };
        const cdrMock = { markForCheck: vi.fn(), detectChanges: vi.fn() };

        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
            providers: [
                { provide: ChangeDetectorRef, useValue: cdrMock },
                { provide: AdminUsageAnalyticsService, useValue: analyticsSvc },
                { provide: HealthObservatoryService, useValue: observatoryMock },
                { provide: NavigationService, useValue: { SwitchToApp: vi.fn(), OpenNavItemByName: vi.fn() } },
            ],
        });

        const unauthorizedProvider = makeAuthProvider({ isOwner: false, grantRoot: false });
        const authorizedProvider = makeAuthProvider({ isOwner: false, grantRoot: true });

        const adoption = TestBed.runInInjectionContext(() => new AdminMemberAdoptionWidgetComponent(cdrMock as unknown as ChangeDetectorRef));
        adoption.Provider = unauthorizedProvider;
        expect(adoption.IsAuthorized).toBe(false);
        await adoption.loadContent();
        expect(adoption.ErrorMessage).toContain('permission');
        expect(adoption.Snapshot).toBeNull();

        const topMembers = TestBed.runInInjectionContext(() => new AdminTopMembersWidgetComponent(cdrMock as unknown as ChangeDetectorRef));
        topMembers.Provider = unauthorizedProvider;
        expect(topMembers.IsAuthorized).toBe(false);
        await topMembers.loadContent();
        expect(topMembers.ErrorMessage).toContain('permission');
        expect(topMembers.Members).toEqual([]);

        const watchlist = TestBed.runInInjectionContext(() => new AdminSecurityWatchlistWidgetComponent(cdrMock as unknown as ChangeDetectorRef));
        watchlist.Provider = unauthorizedProvider;
        expect(watchlist.IsAuthorized).toBe(false);
        await watchlist.loadContent();
        expect(watchlist.ErrorMessage).toContain('permission');
        expect(watchlist.Signals).toEqual([]);

        const telemetry = TestBed.runInInjectionContext(() => new AdminRuntimeTelemetryWidgetComponent(cdrMock as unknown as ChangeDetectorRef));
        telemetry.Provider = unauthorizedProvider;
        expect(telemetry.IsAuthorized).toBe(false);
        await telemetry.loadContent();
        expect(telemetry.ErrorMessage).toContain('permission');
        expect(telemetry.Points).toEqual([]);

        const sysHealth = TestBed.runInInjectionContext(() => new SystemHealthWidgetComponent(cdrMock as unknown as ChangeDetectorRef));
        sysHealth.Provider = unauthorizedProvider;
        expect(sysHealth.IsAuthorized).toBe(false);
        await sysHealth.loadContent();
        expect(sysHealth.ErrorMessage).toContain('permission');
        expect(sysHealth.Signals).toEqual([]);

        expect(loadSnapshotSpy).not.toHaveBeenCalled();
        expect(observatoryMock.RunHealthCheck).not.toHaveBeenCalled();
        expect(observatoryMock.GetObservatoryMinuteSeries).not.toHaveBeenCalled();

        // Authorized users pass the gate on every widget.
        for (const widget of [adoption, topMembers, watchlist, telemetry, sysHealth]) {
            widget.Provider = authorizedProvider;
            expect(widget.IsAuthorized).toBe(true);
        }
    });

    it('blocks EntityAdminDashboardComponent when the user lacks Data Explorer: ERD authorization', () => {
        const setAgentContext = vi.fn();
        const setAgentClientTools = vi.fn();
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn(), detectChanges: vi.fn() } },
                {
                    provide: NavigationService,
                    useValue: {
                        SetAgentContext: setAgentContext,
                        SetAgentClientTools: setAgentClientTools,
                    },
                },
            ],
        });

        const erdAuthId = '85C33D4A-A985-4434-A05E-52EB377A6621';
        const unauthorizedProvider = makeAuthProvider({ isOwner: false, grantRoot: false });
        unauthorizedProvider.Authorizations.push(
            new AuthorizationInfo({ ID: erdAuthId, Name: 'Data Explorer: ERD', ParentID: null, IsActive: true }, unauthorizedProvider),
        );

        const comp = TestBed.runInInjectionContext(() => new EntityAdminDashboardComponent());
        comp.Provider = unauthorizedProvider;

        expect(comp.RequiredAuthorizationName).toBe('Data Explorer: ERD');
        expect(comp.IsAuthorized).toBe(false);

        comp.ngAfterViewInit();
        expect(comp.error).toContain('permission');
        expect(setAgentContext).not.toHaveBeenCalled();
        expect(setAgentClientTools).not.toHaveBeenCalled();

        const authorizedProvider = makeAuthProvider({ isOwner: true, grantRoot: false });
        authorizedProvider.Authorizations.push(
            new AuthorizationInfo({ ID: erdAuthId, Name: 'Data Explorer: ERD', ParentID: null, IsActive: true }, authorizedProvider),
        );
        comp.Provider = authorizedProvider;
        expect(comp.IsAuthorized).toBe(true);
    });
});
