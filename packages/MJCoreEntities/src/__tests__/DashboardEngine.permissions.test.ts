import { describe, expect, it } from 'vitest';
import { DashboardEngine } from '../engines/dashboards';
import type { MJDashboardEntityExtended } from '../custom/MJDashboardEntityExtended';
import type { MJDashboardPermissionEntity } from '../generated/entity_subclasses';

function makeEngine(
    dashboards: Array<Partial<MJDashboardEntityExtended>>,
    directPerms: Array<Partial<MJDashboardPermissionEntity>> = [],
): DashboardEngine {
    const engine = Object.create(DashboardEngine.prototype) as DashboardEngine;
    const priv = engine as unknown as {
        _dashboards: Array<Partial<MJDashboardEntityExtended>>;
        _dashboardPermissions: Array<Partial<MJDashboardPermissionEntity>>;
        _dashboardCategories: unknown[];
        _dashboardCategoryPermissions: unknown[];
    };
    priv._dashboards = dashboards;
    priv._dashboardPermissions = directPerms;
    priv._dashboardCategories = [];
    priv._dashboardCategoryPermissions = [];
    return engine;
}

describe('DashboardEngine.GetDashboardPermissions — Global vs non-Global scope', () => {
    const OWNER_ID = '11111111-1111-4111-8111-111111111111';
    const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';
    const GLOBAL_DASH_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const APP_DASH_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const PERSONAL_DASH_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

    it('grants CanRead=true and CanEdit=false for Scope === Global dashboards while keeping App and null-scope dashboards restricted', () => {
        const engine = makeEngine([
            { ID: GLOBAL_DASH_ID, Name: 'Organization 360 Insights', UserID: OWNER_ID, Scope: 'Global', CategoryID: null },
            { ID: APP_DASH_ID, Name: 'App Scoped Draft', UserID: OWNER_ID, Scope: 'App', CategoryID: null },
            { ID: PERSONAL_DASH_ID, Name: 'Personal Draft', UserID: OWNER_ID, Scope: null, CategoryID: null },
        ]);

        const globalPerms = engine.GetDashboardPermissions(GLOBAL_DASH_ID, OTHER_USER_ID);
        expect(globalPerms.CanRead).toBe(true);
        expect(globalPerms.CanEdit).toBe(false);
        expect(globalPerms.CanDelete).toBe(false);
        expect(globalPerms.CanShare).toBe(false);
        expect(globalPerms.IsOwner).toBe(false);
        expect(globalPerms.PermissionSource).toBe('global');
        expect(engine.CanUserReadDashboard(GLOBAL_DASH_ID, OTHER_USER_ID)).toBe(true);

        // Non-global Scope='App' and Scope=null dashboards remain strictly denied to non-owners
        for (const restrictedId of [APP_DASH_ID, PERSONAL_DASH_ID]) {
            const restrictedPerms = engine.GetDashboardPermissions(restrictedId, OTHER_USER_ID);
            expect(restrictedPerms.CanRead).toBe(false);
            expect(restrictedPerms.PermissionSource).toBe('none');
            expect(engine.CanUserReadDashboard(restrictedId, OTHER_USER_ID)).toBe(false);
        }

        // GetAccessibleDashboards returns only the Global dashboard for the non-owner, and all three for the owner
        expect(engine.GetAccessibleDashboards(OTHER_USER_ID).map((d) => d.ID)).toEqual([GLOBAL_DASH_ID]);
        expect(engine.GetAccessibleDashboards(OWNER_ID).map((d) => d.ID)).toEqual([GLOBAL_DASH_ID, APP_DASH_ID, PERSONAL_DASH_ID]);
    });

    it('preserves owner full rights, direct permission overrides on Global dashboards, and fails closed on empty userId', () => {
        const engine = makeEngine(
            [{ ID: GLOBAL_DASH_ID, Name: 'Global Record Dashboard', UserID: OWNER_ID, Scope: 'Global', CategoryID: null }],
            [{ DashboardID: GLOBAL_DASH_ID, UserID: OTHER_USER_ID, CanRead: true, CanEdit: true, CanDelete: false, CanShare: true }],
        );

        // Owner keeps full rights
        const ownerPerms = engine.GetDashboardPermissions(GLOBAL_DASH_ID, OWNER_ID);
        expect(ownerPerms).toMatchObject({ CanRead: true, CanEdit: true, CanDelete: true, CanShare: true, IsOwner: true, PermissionSource: 'owner' });

        // Direct permission overrides Global read-only
        const directPerms = engine.GetDashboardPermissions(GLOBAL_DASH_ID, OTHER_USER_ID);
        expect(directPerms).toMatchObject({ CanRead: true, CanEdit: true, CanDelete: false, CanShare: true, IsOwner: false, PermissionSource: 'direct' });

        // Missing/empty userId fails closed even on Global dashboards
        expect(engine.GetDashboardPermissions(GLOBAL_DASH_ID, '').CanRead).toBe(false);
        expect(engine.GetDashboardPermissions(GLOBAL_DASH_ID, '   ').CanRead).toBe(false);
    });
});
