import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { EntityPermissionType, IMetadataProvider, IRunViewProvider, RunViewParams, RunViewResult } from '@memberjunction/core';
import { AdminUsageAnalyticsService, InspectViewerReadScope } from '../services/admin-usage-analytics.service';

const REPO_ROOT = resolve(__dirname, '../../../../../../..');
const ADMIN_DIR = resolve(__dirname, '..');

describe('AdminUsageAnalyticsService.AggregateSnapshot', () => {
    it('computes DAU/WAU/MAU, dormant seats, dashboards/collections accessed, AI spend, and error hotspots', () => {
        const svc = new AdminUsageAnalyticsService();
        const now = new Date('2026-12-15T12:00:00.000Z');
        const hoursAgo = (h: number) => new Date(now.getTime() - h * 3600 * 1000).toISOString();
        const daysAgo = (d: number) => new Date(now.getTime() - d * 24 * 3600 * 1000).toISOString();

        const snap = svc.AggregateSnapshot({
            windowDays: 30,
            now,
            users: [
                { ID: 'u1', Name: 'Elena Rostova', Email: 'elena@example.com', IsActive: true },
                { ID: 'u2', Name: 'Marcus Vance', Email: 'marcus@example.com', IsActive: true },
                { ID: 'u3', Name: 'Dormant User', Email: 'dormant@example.com', IsActive: true },
            ],
            audits: [
                { ID: 'a1', UserID: 'u1', User: 'Elena Rostova', AuditLogType: 'Session Established', Status: 'Success', Details: '{}', __mj_CreatedAt: hoursAgo(2) },
                { ID: 'a2', UserID: 'u2', User: 'Marcus Vance', AuditLogType: 'User Login', Status: 'Success', Details: '{}', __mj_CreatedAt: daysAgo(4) },
                { ID: 'a3', UserID: 'u2', User: 'Marcus Vance', AuditLogType: 'User Login', Status: 'Failed', Details: '{"ip":"192.0.2.1"}', __mj_CreatedAt: hoursAgo(1) },
            ],
            recLogs: [
                { ID: 'r1', UserID: 'u1', Entity: 'MJ: Dashboards', RecordID: 'd1', TotalCount: 5, LatestAt: hoursAgo(3) },
                { ID: 'r2', UserID: 'u1', Entity: 'MJ: Collections', RecordID: 'c1', TotalCount: 3, LatestAt: hoursAgo(4) },
                { ID: 'r3', UserID: 'u2', Entity: 'MJ: Dashboards', RecordID: 'd1', TotalCount: 2, LatestAt: daysAgo(5) },
            ],
            convs: [
                { ID: 'cv1', UserID: 'u1', __mj_CreatedAt: hoursAgo(5) },
                { ID: 'cv2', UserID: 'u1', __mj_CreatedAt: daysAgo(2) },
            ],
            aiRuns: [
                { ID: 'pr1', UserID: 'u1', Cost: 1.25, TotalCost: 1.25, __mj_CreatedAt: hoursAgo(5) },
                { ID: 'pr2', UserID: 'u2', Cost: 0.5, TotalCost: 0.5, __mj_CreatedAt: daysAgo(3) },
            ],
            errors: [
                { ID: 'e1', Category: 'Auth', Message: 'Token expired', __mj_CreatedAt: hoursAgo(1) },
                { ID: 'e2', Category: 'Auth', Message: 'Bad issuer', __mj_CreatedAt: hoursAgo(2) },
            ],
            dashboards: [{ ID: 'd1', Name: 'Executive Pulse' }],
            collections: [{ ID: 'c1', Name: 'Q4 Board Deck' }],
        });

        expect(snap.TotalMembers).toBe(3);
        expect(snap.ActiveMembers).toBe(2);
        expect(snap.DormantMembers).toBe(1);
        expect(snap.DAU).toBe(1);
        expect(snap.WAU).toBe(2);
        expect(snap.MAU).toBe(2);
        expect(snap.Sessions).toBe(2);
        expect(snap.FailedLogins).toBe(1);
        expect(snap.Conversations).toBe(2);
        expect(snap.TotalAISpend).toBe(1.75);
        expect(snap.ErrorCount).toBe(2);
        expect(snap.ErrorHotspots[0]).toMatchObject({ Category: 'Auth', Count: 2 });

        expect(snap.TopDashboards[0]).toMatchObject({ Name: 'Executive Pulse', TotalOpens: 2, LifetimeOpens: 7, UniqueUsers: 2 });
        expect(snap.TopCollections[0]).toMatchObject({ Name: 'Q4 Board Deck', TotalOpens: 1, LifetimeOpens: 3, UniqueUsers: 1 });

        const elena = snap.Members.find((m) => m.UserID === 'u1')!;
        expect(elena.DashboardsAccessed).toBe(1);
        expect(elena.CollectionsAccessed).toBe(1);
        expect(elena.Conversations).toBe(2);
        expect(elena.AISpend).toBe(1.25);
        expect(elena.Activity30d).toHaveLength(30);
        expect(elena.Activity30d[29]).toBeGreaterThan(0);
    });

    it('sums per-run Cost (not TotalCost) so parent + child AI prompt runs are not double-counted', () => {
        const svc = new AdminUsageAnalyticsService();
        const now = new Date('2026-12-15T12:00:00.000Z');
        const snap = svc.AggregateSnapshot({
            windowDays: 30,
            now,
            users: [{ ID: 'u1', Name: 'Elena', Email: 'elena@example.com', IsActive: true }],
            audits: [],
            recLogs: [],
            convs: [],
            aiRuns: [
                // Parent run ($1 own + $2 children = $3 TotalCost) plus its 2 children ($1 each)
                { ID: 'parent', UserID: 'u1', Cost: 1.0, TotalCost: 3.0, __mj_CreatedAt: now.toISOString() },
                { ID: 'child1', UserID: 'u1', Cost: 1.0, TotalCost: 1.0, __mj_CreatedAt: now.toISOString() },
                { ID: 'child2', UserID: 'u1', Cost: 1.0, TotalCost: 1.0, __mj_CreatedAt: now.toISOString() },
            ],
            errors: [],
            dashboards: [],
            collections: [],
        });

        expect(snap.TotalAISpend).toBe(3);
        expect(snap.Members[0].AISpend).toBe(3);
    });

    it('uses separate lastLoginAudits so a user who logged in 10 days ago is not dormant or Never in a 7-day window', () => {
        const svc = new AdminUsageAnalyticsService();
        const now = new Date('2026-12-15T12:00:00.000Z');
        const daysAgo = (d: number) => new Date(now.getTime() - d * 24 * 3600 * 1000).toISOString();

        const snap = svc.AggregateSnapshot({
            windowDays: 7,
            now,
            users: [
                { ID: 'u1', Name: 'Recent Outside 7d', Email: 'recent@example.com', IsActive: true },
                { ID: 'u2', Name: 'Truly Dormant', Email: 'old@example.com', IsActive: true },
            ],
            audits: [], // No logins in the 7-day window
            lastLoginAudits: [
                { ID: 'll1', UserID: 'u1', AuditLogType: 'Session Established', Status: 'Success', __mj_CreatedAt: daysAgo(10) },
                { ID: 'll2', UserID: 'u2', AuditLogType: 'Session Established', Status: 'Success', __mj_CreatedAt: daysAgo(45) },
            ],
            recLogs: [],
            convs: [],
            aiRuns: [],
            errors: [],
            dashboards: [],
            collections: [],
        });

        const u1 = snap.Members.find((m) => m.UserID === 'u1')!;
        const u2 = snap.Members.find((m) => m.UserID === 'u2')!;
        expect(u1.LastLoginAt).not.toBeNull();
        expect(u1.DaysSinceLogin).toBe(10);
        expect(u2.DaysSinceLogin).toBe(45);
        expect(snap.DormantMembers).toBe(1);
    });

    it('does not count Diagnostics Session Started/Stopped as user logins or sessions', () => {
        const svc = new AdminUsageAnalyticsService();
        const now = new Date('2026-12-15T12:00:00.000Z');
        const snap = svc.AggregateSnapshot({
            windowDays: 30,
            now,
            users: [{ ID: 'u1', Name: 'Admin', Email: 'admin@example.com', IsActive: true }],
            audits: [
                { ID: 'a1', UserID: 'u1', AuditLogType: 'Diagnostics Session Started', Status: 'Success', __mj_CreatedAt: now.toISOString() },
                { ID: 'a2', UserID: 'u1', AuditLogType: 'Diagnostics Session Stopped', Status: 'Success', __mj_CreatedAt: now.toISOString() },
                { ID: 'a3', UserID: 'u1', AuditLogType: 'Session Established', Status: 'Success', __mj_CreatedAt: now.toISOString() },
                { ID: 'a4', UserID: 'u1', AuditLogType: 'Login Failed', Status: 'Failed', __mj_CreatedAt: now.toISOString() },
            ],
            recLogs: [],
            convs: [],
            aiRuns: [],
            errors: [],
            dashboards: [],
            collections: [],
        });

        expect(snap.Sessions).toBe(1);
        expect(snap.FailedLogins).toBe(1);
    });

    it('preserves failed and truncated source metadata on AdminUsageSnapshot instead of silently reporting zeros', () => {
        const svc = new AdminUsageAnalyticsService();
        const now = new Date('2026-12-15T12:00:00.000Z');
        const snap = svc.AggregateSnapshot({
            windowDays: 30,
            now,
            users: [],
            audits: [],
            recLogs: [],
            convs: [],
            aiRuns: [],
            errors: [],
            dashboards: [],
            collections: [],
            sources: {
                AuditLogs: { Ok: false, Truncated: false, RowCount: 0, MaxRows: 1000, UnavailableReason: 'Permission denied' },
                PromptRuns: { Ok: true, Truncated: true, RowCount: 2000, MaxRows: 2000, ScopedToViewer: true },
            },
        });

        expect(snap.Sources.AuditLogs.Ok).toBe(false);
        expect(snap.Sources.PromptRuns.Truncated).toBe(true);
        expect(snap.Sources.PromptRuns.ScopedToViewer).toBe(true);
        expect(snap.AnySourceTruncated).toBe(true);
    });

    it('queries MJ: Audit Logs last-login rows with Status = Success (matching the DB CHECK constraint)', async () => {
        const svc = new AdminUsageAnalyticsService();
        const captured: RunViewParams[] = [];
        function emptyResult<T>(): RunViewResult<T> {
            return {
                Success: true,
                Results: [],
                TotalRowCount: 0,
                RowCount: 0,
                ExecutionTime: 0,
                UserViewRunID: '',
                ErrorMessage: '',
            };
        }
        const provider: Pick<IRunViewProvider, 'RunView' | 'RunViews'> = {
            async RunView<T>(_params: RunViewParams): Promise<RunViewResult<T>> {
                return emptyResult<T>();
            },
            async RunViews<T>(params: RunViewParams[]): Promise<RunViewResult<T>[]> {
                captured.push(...params);
                return params.map(() => emptyResult<T>());
            },
        };

        await svc.LoadSnapshot(30, provider as unknown as IMetadataProvider);

        const lastLoginQuery = captured.find(
            (p) => p.EntityName === 'MJ: Audit Logs' && typeof p.ExtraFilter === 'string' && p.ExtraFilter.includes('Session Established'),
        );
        expect(lastLoginQuery).toBeDefined();
        expect(lastLoginQuery?.ExtraFilter).toContain("Status = 'Success'");
        expect(lastLoginQuery?.ExtraFilter).not.toContain("Status = 'Complete'");
    });

    it('backfills per-user latest login rows when the bulk 2000-row last-login query is truncated', async () => {
        const svc = new AdminUsageAnalyticsService();
        const runViewsCalls: RunViewParams[][] = [];
        const recentIso = new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString();
        const olderIso = new Date(Date.now() - 12 * 24 * 3600 * 1000).toISOString();
        const bulkLoginRows = Array.from({ length: 2000 }, (_, idx) => ({
            ID: `ll-${idx}`,
            UserID: 'u-busy',
            AuditLogType: 'Session Established',
            Status: 'Success',
            __mj_CreatedAt: recentIso,
        }));

        function makeResult<T>(results: T[]): RunViewResult<T> {
            return {
                Success: true,
                Results: results,
                TotalRowCount: results.length,
                RowCount: results.length,
                ExecutionTime: 0,
                UserViewRunID: '',
                ErrorMessage: '',
            };
        }

        const provider: Pick<IRunViewProvider, 'RunView' | 'RunViews'> = {
            async RunView<T>(_params: RunViewParams): Promise<RunViewResult<T>> {
                return makeResult<T>([]);
            },
            async RunViews<T>(params: RunViewParams[]): Promise<RunViewResult<T>[]> {
                runViewsCalls.push(params);
                return params.map((p) => {
                    if (p.EntityName === 'MJ: Users') {
                        return makeResult([
                            { ID: 'u-busy', Name: 'Busy User', Email: 'busy@example.com', IsActive: true },
                            { ID: 'u-quiet', Name: 'Quiet User', Email: 'quiet@example.com', IsActive: true },
                        ] as unknown as T[]);
                    }
                    if (p.EntityName === 'MJ: Audit Logs' && p.MaxRows === 2000) {
                        return makeResult(bulkLoginRows as unknown as T[]);
                    }
                    if (p.EntityName === 'MJ: Audit Logs' && p.MaxRows === 1 && typeof p.ExtraFilter === 'string' && p.ExtraFilter.includes('u-quiet')) {
                        return makeResult([
                            { ID: 'll-quiet', UserID: 'u-quiet', AuditLogType: 'Session Established', Status: 'Success', __mj_CreatedAt: olderIso },
                        ] as unknown as T[]);
                    }
                    return makeResult<T>([]);
                });
            },
        };

        const snap = await svc.LoadSnapshot(7, provider as unknown as IMetadataProvider);

        expect(runViewsCalls).toHaveLength(2);
        expect(runViewsCalls[1]).toHaveLength(1);
        expect(runViewsCalls[1][0].MaxRows).toBe(1);
        expect(runViewsCalls[1][0].ExtraFilter).toContain("UserID = 'u-quiet'");
        expect(snap.Sources.LastLogins.Truncated).toBe(false);
        const quiet = snap.Members.find((m) => m.UserID === 'u-quiet');
        expect(quiet?.LastLoginAt).not.toBeNull();
        expect(quiet?.DaysSinceLogin).toBe(12);
    });
});

describe('InspectViewerReadScope', () => {
    function makeProvider(canRead: boolean, exemptFromRls: boolean): IMetadataProvider {
        const fakeEntity = {
            Name: 'MJ: Conversations',
            GetUserPermisions: vi.fn(() => ({ CanRead: canRead })),
            UserExemptFromRowLevelSecurity: vi.fn((_user: unknown, type: EntityPermissionType) => {
                expect(type).toBe(EntityPermissionType.Read);
                return exemptFromRls;
            }),
        };
        return {
            CurrentUser: { ID: 'u-viewer', Name: 'Viewer' },
            Entities: [fakeEntity],
        } as unknown as IMetadataProvider;
    }

    it('returns canRead false and scopedToViewer true when user cannot read the entity', () => {
        expect(InspectViewerReadScope(makeProvider(false, false), 'MJ: Conversations')).toEqual({
            canRead: false,
            scopedToViewer: true,
        });
    });

    it('returns scopedToViewer true when entity read is filtered by Row-Level Security', () => {
        expect(InspectViewerReadScope(makeProvider(true, false), 'MJ: Conversations')).toEqual({
            canRead: true,
            scopedToViewer: true,
        });
    });

    it('returns scopedToViewer false when user is exempt from Row-Level Security on Read', () => {
        expect(InspectViewerReadScope(makeProvider(true, true), 'MJ: Conversations')).toEqual({
            canRead: true,
            scopedToViewer: false,
        });
    });
});

describe('Admin redesign metadata & zero-loss structural guards', () => {
    it('configures Admin with 4 authorization-gated top-level tabs and 4 compiled reusable widgets', () => {
        const adminApp = JSON.parse(readFileSync(resolve(REPO_ROOT, 'metadata/applications/.admin-application.json'), 'utf8')) as {
            fields: { DefaultNavItems: Array<{ Label: string; DriverClass: string; AuthorizationName?: string; isDefault?: boolean }> };
            relatedEntities: { 'MJ: Components': Array<{ fields: { Name: string; ExecutionMode: string; SupportedSurfaces: string } }> };
        };

        const navs = adminApp.fields.DefaultNavItems;
        expect(navs.map((n) => n.Label)).toEqual(['Overview', 'Analytics & Audit', 'Identity & Access', 'System & Dev']);
        expect(navs.find((n) => n.isDefault)?.Label).toBe('Overview');
        for (const n of navs) {
            expect(n.AuthorizationName).toBeTruthy();
        }

        const widgets = adminApp.relatedEntities['MJ: Components'].map((c) => c.fields);
        expect(widgets.map((w) => w.Name)).toEqual([
            'SystemHealthWidget',
            'AdminMemberAdoptionWidget',
            'AdminTopMembersWidget',
            'AdminSecurityWatchlistWidget',
            'AdminRuntimeTelemetryWidget',
        ]);
        for (const w of widgets) {
            expect(w.ExecutionMode).toBe('Compiled');
            expect(w.SupportedSurfaces).toContain('home');
            expect(w.SupportedSurfaces).toContain('dashboard');
        }
    });

    it('ships a valid card-grid Admin Overview metadata dashboard referencing the 4 compiled widgets', () => {
        const dash = JSON.parse(readFileSync(resolve(REPO_ROOT, 'metadata/dashboards/.admin-overview-dashboard.json'), 'utf8')) as {
            fields: { Name: string; Type: string; UIConfigDetails: string };
        };
        expect(dash.fields.Name).toBe('Admin Overview');
        expect(dash.fields.Type).toBe('Config');

        const ui = JSON.parse(dash.fields.UIConfigDetails) as {
            layoutMode: string;
            cardGrid: { globalLayout: { placements: Array<{ widgetRef: { compiledWidgetClassName: string } }> } };
        };
        expect(ui.layoutMode).toBe('card-grid');
        expect(ui.cardGrid.globalLayout.placements.map((p) => p.widgetRef.compiledWidgetClassName)).toEqual([
            'AdminMemberAdoptionWidget',
            'AdminRuntimeTelemetryWidget',
            'AdminTopMembersWidget',
            'AdminSecurityWatchlistWidget',
        ]);
    });

    it('moves ERD to Data Explorer gated by Data Explorer: ERD authorization', () => {
        const de = JSON.parse(readFileSync(resolve(REPO_ROOT, 'metadata/applications/.data-explorer-application.json'), 'utf8')) as {
            fields: { DefaultNavItems: Array<{ Label: string; ResourceType: string; RecordID?: string; AuthorizationName?: string }> };
        };
        const erd = de.fields.DefaultNavItems.find((n) => n.Label === 'ERD');
        expect(erd).toBeDefined();
        expect(erd?.ResourceType).toBe('Dashboards');
        expect(erd?.RecordID).toBe('F4C9433E-F36B-1410-8DAB-00021F8B792E');
        expect(erd?.AuthorizationName).toBe('Data Explorer: ERD');
    });

    it('preserves all production Admin sections across Identity & Access and System & Dev and excludes UI Labs', () => {
        const idSrc = readFileSync(resolve(ADMIN_DIR, 'admin-identity-access.component.ts'), 'utf8');
        const sysSrc = readFileSync(resolve(ADMIN_DIR, 'admin-system-dev.component.ts'), 'utf8');

        for (const required of [
            'User Management', 'Role Management', 'Application Management', 'ApplicationRolesResource',
            'Security Center', 'AdminAuthorizationsResource', 'PermissionsUserAccessResource',
            'PermissionsResourceAccessResource', 'PermissionsAuditLogResource',
            'CredentialsOverviewResource', 'CredentialsListResource', 'CredentialsTypesResource',
            'CredentialsCategoriesResource', 'CredentialsAuditResource', 'APIKeysResource',
        ]) {
            expect(idSrc).toContain(required);
        }
        for (const sys of [
            'HealthObservatoryResource', 'TelemetrySharingResource', 'SQL Logging',
            'AdminLimitsResource', 'AdminMetadataOverridesResource', 'DatabaseDesignerDashboard',
            'GraphQLConsoleInspector', 'EventMonitorInspector', 'SettingsExplorerInspector',
            'SystemDiagnosticsResource', 'ClassRegistryInspector', 'LazyModuleStatusInspector',
            'AppStateInspector', 'LayoutInspector',
        ]) {
            expect(sysSrc).toContain(sys);
        }

        // UI test labs removed from production System & Dev
        expect(sysSrc).not.toContain('GridWidthLabInspector');
        expect(sysSrc).not.toContain('TabStripLabInspector');

        // Every Admin container enforces its nav item authorization before rendering.
        expect(readFileSync(resolve(ADMIN_DIR, 'admin-overview-resource.component.ts'), 'utf8')).toContain("RequiredAuthorizationName = 'Admin: Overview'");
        expect(readFileSync(resolve(ADMIN_DIR, 'admin-analytics-audit.component.ts'), 'utf8')).toContain("RequiredAuthorizationName = 'Admin: Analytics'");
        expect(idSrc).toContain("RequiredAuthorizationName = 'Admin: Identity & Access'");
        expect(sysSrc).toContain("RequiredAuthorizationName = 'Admin: System & Dev'");
        expect(readFileSync(resolve(ADMIN_DIR, 'admin-monitoring.component.ts'), 'utf8')).toContain("RequiredAuthorizationName = 'Admin: System & Dev'");
        expect(readFileSync(resolve(ADMIN_DIR, 'admin-dev-tools-resource.component.ts'), 'utf8')).toContain("RequiredAuthorizationName = 'Admin: System & Dev'");
        expect(readFileSync(resolve(ADMIN_DIR, 'admin-data-schema.component.ts'), 'utf8')).toContain("RequiredAuthorizationName = 'Admin: System & Dev'");

        // Authorizations editor Deny text does not claim Deny overrides inherited Allow for server checks.
        const authzHtml = readFileSync(resolve(ADMIN_DIR, 'admin-authorizations-resource.component.html'), 'utf8');
        expect(authzHtml).not.toContain('overrides inherited Allow');
        expect(authzHtml).toContain('inherited parent Allow may still apply for server checks');
    });

    it('uses Users terminology (never Members), fluid wide viewports, and UserInfoEngine persistence', () => {
        const uiFiles = [
            resolve(ADMIN_DIR, 'admin-analytics-audit.component.ts'),
            resolve(ADMIN_DIR, 'admin-overview-resource.component.html'),
            resolve(ADMIN_DIR, 'analytics/admin-usage-members.component.html'),
            resolve(ADMIN_DIR, 'analytics/admin-usage-ai.component.html'),
            resolve(ADMIN_DIR, 'widgets/admin-top-members-widget.component.html'),
            resolve(REPO_ROOT, 'metadata/applications/.admin-application.json'),
            resolve(REPO_ROOT, 'metadata/dashboards/.admin-overview-dashboard.json'),
            resolve(REPO_ROOT, 'metadata/authorizations/.admin-authorizations.json'),
        ];
        for (const f of uiFiles) {
            const content = readFileSync(f, 'utf8');
            expect(content, `${f} should use Users terminology instead of Members`).not.toMatch(/\b(Active Members|Most Active Members|Member Adoption|Member Activity|Per-Member|All .* Members|Search members|No members|Loading member|<th>Member<\/th>)\b/);
        }

        const cssFiles = [
            resolve(ADMIN_DIR, 'admin-authorizations-resource.component.css'),
            resolve(ADMIN_DIR, 'analytics/admin-usage-members.component.css'),
            resolve(ADMIN_DIR, 'telemetry-sharing.component.css'),
            resolve(REPO_ROOT, 'packages/Angular/Explorer/explorer-settings/src/lib/shared/styles/_modern-directory.css'),
        ];
        for (const f of cssFiles) {
            const css = readFileSync(f, 'utf8');
            expect(css, `${f} must not cap wide viewports at 1400px`).not.toContain('max-width: 1400px');
        }
    });

    it('uses zero raw color literals and zero browser storage across all new Admin redesign files', () => {
        const rawColorPattern = /#[0-9a-fA-F]{3,8}\b|\b(?:rgb|rgba|hsl|hsla)\s*\(/g;
        const filesToCheck = [
            'admin-overview-resource.component.css',
            'admin-authorizations-resource.component.css',
            'analytics/admin-usage-members.component.css',
            'widgets/admin-member-adoption-widget.component.css',
            'widgets/admin-top-members-widget.component.css',
            'widgets/admin-security-watchlist-widget.component.css',
        ];
        for (const rel of filesToCheck) {
            const content = readFileSync(resolve(ADMIN_DIR, rel), 'utf8');
            expect(content.match(rawColorPattern), `Raw color literal found in ${rel}`).toBeNull();
        }

        const tsFiles = [
            'admin-overview-resource.component.ts',
            'admin-analytics-audit.component.ts',
            'admin-system-dev.component.ts',
            'admin-authorizations-resource.component.ts',
            'services/admin-usage-analytics.service.ts',
        ];
        for (const rel of tsFiles) {
            const content = readFileSync(resolve(ADMIN_DIR, rel), 'utf8');
            expect(content).not.toContain('localStorage');
            expect(content).not.toContain('sessionStorage');
        }
    });
});
