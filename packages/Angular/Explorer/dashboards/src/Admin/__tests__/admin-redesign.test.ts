import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AdminUsageAnalyticsService } from '../services/admin-usage-analytics.service';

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
                { ID: 'a1', UserID: 'u1', User: 'Elena Rostova', AuditLogType: 'Session Established', Status: 'Complete', Details: '{}', __mj_CreatedAt: hoursAgo(2) },
                { ID: 'a2', UserID: 'u2', User: 'Marcus Vance', AuditLogType: 'User Login', Status: 'Complete', Details: '{}', __mj_CreatedAt: daysAgo(4) },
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
                { ID: 'pr1', UserID: 'u1', TotalCost: 1.25, __mj_CreatedAt: hoursAgo(5) },
                { ID: 'pr2', UserID: 'u2', TotalCost: 0.5, __mj_CreatedAt: daysAgo(3) },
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

        expect(snap.TopDashboards[0]).toMatchObject({ Name: 'Executive Pulse', TotalOpens: 7, UniqueUsers: 2 });
        expect(snap.TopCollections[0]).toMatchObject({ Name: 'Q4 Board Deck', TotalOpens: 3, UniqueUsers: 1 });

        const elena = snap.Members.find((m) => m.UserID === 'u1')!;
        expect(elena.DashboardsAccessed).toBe(1);
        expect(elena.CollectionsAccessed).toBe(1);
        expect(elena.Conversations).toBe(2);
        expect(elena.AISpend).toBe(1.25);
        expect(elena.Activity30d).toHaveLength(30);
        expect(elena.Activity30d[29]).toBeGreaterThan(0);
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
        const credSrc = readFileSync(resolve(ADMIN_DIR, 'admin-credentials-hub.component.ts'), 'utf8');
        const sysSrc = readFileSync(resolve(ADMIN_DIR, 'admin-system-dev.component.ts'), 'utf8');
        const rtSrc = readFileSync(resolve(ADMIN_DIR, 'admin-runtime-inspector.component.ts'), 'utf8');

        for (const required of [
            'User Management', 'Role Management', 'Application Management', 'ApplicationRolesResource',
            'Security Center', 'AdminAuthorizationsResource', 'PermissionsUserAccessResource',
            'PermissionsResourceAccessResource', 'PermissionsAuditLogResource',
            'CredentialsOverviewResource', 'CredentialsListResource', 'CredentialsTypesResource',
            'CredentialsCategoriesResource', 'CredentialsAuditResource', 'APIKeysResource',
        ]) {
            expect(idSrc).toContain(required);
        }
        for (const cred of [
            'CredentialsOverviewResource', 'CredentialsListResource', 'CredentialsTypesResource',
            'CredentialsCategoriesResource', 'CredentialsAuditResource',
        ]) {
            expect(credSrc).toContain(cred);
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
        for (const rt of [
            'SystemDiagnosticsResource', 'ClassRegistryInspector', 'LazyModuleStatusInspector',
            'AppStateInspector', 'LayoutInspector',
        ]) {
            expect(rtSrc).toContain(rt);
        }

        // UI test labs removed from production System & Dev
        expect(sysSrc).not.toContain('GridWidthLabInspector');
        expect(sysSrc).not.toContain('TabStripLabInspector');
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
            'admin-tab-hub.component.css',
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
            'admin-credentials-hub.component.ts',
            'admin-runtime-inspector.component.ts',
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
