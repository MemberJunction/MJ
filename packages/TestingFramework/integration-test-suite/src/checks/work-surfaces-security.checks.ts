/**
 * @fileoverview Cross-database (SQL Server + PostgreSQL) security integration checks for Chief of
 * Staff Work Surfaces & Observed Work Activity (`work-surfaces-security`, IT229; F7, F8, F10, F12,
 * R1–R4, B1–B4, SF1–SF3).
 *
 * Proves on BOTH real SQL Server and real PostgreSQL built from migrations:
 * - `WS1`: API owner isolation (Alice positive control; Bob, Developer, and Owner/Admin zero rows
 *   and Load denied on `MJ: Work Activities`; Bob, Developer, and Owner/Admin zero rows on Alice's
 *   `MJ: User Work Surface Preferences`; `CanCreate = 0` on `MJ: Work Activities`; `RecordChange`
 *   count = 0 after live CRUD on both entities).
 * - `WS2`: Raw-SQL non-exempt DB role proof (`cdp_UI`, `cdp_Developer`, `cdp_Integration`) verifying
 *   positive control for `cdp_UI` and exact permission errors (`Msg 229` on SQL Server / `SQLSTATE
 *   42501` on PostgreSQL) on unauthorized view SELECTs (`vwWorkActivities`,
 *   `vwUserWorkSurfacePreferences`) and routine EXECUTE calls, plus zero `PUBLIC` EXECUTE grants on PG.
 * - `WS3`: Live end-to-end Remote Operations proof (`WorkSurface.AdminSetOptIn`,
 *   `WorkSurface.DisconnectPreference`) exercising all 5 R1 conditions, SF1 admin create channel
 *   refusal, B3 sticky opt-out survival over Delete, and B4 atomic disconnect purge.
 */
import {
    DatabaseProviderBase,
    RunView,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    ERR_ADMIN_CANNOT_MODIFY_USER_PRIVACY_SCOPE,
    ERR_ADMIN_CANNOT_PRESELECT_CHANNELS,
    ERR_USER_OPTED_OUT_STICKY,
    ERR_USER_OPTED_OUT_STICKY_DELETE,
    type MJAuditLogEntity,
    type MJUserEntity,
    type MJUserRoleEntity,
    type MJUserWorkSurfacePreferenceEntity,
    type MJWorkActivityEntity,
    type MJWorkSurfaceTypeEntity,
    USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
    WORK_ACTIVITY_ENTITY_NAME,
    WORK_SURFACE_ADMIN_OPT_IN_AUDIT_LOG_TYPE_ID,
    WORK_SURFACE_TYPE_ENTITY_NAME,
    WorkSurfaceAdminSetOptInOperation,
    WorkSurfaceDisconnectPreferenceOperation,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { Assert, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';
import {
    DeleteRecordChangesForEntityRecord,
    DeleteRecordChangesForUser,
    ExecDialectSQL,
    IsPostgresProvider,
    QuoteIdent,
    QuoteTable,
    type SecurityCleanupFn,
} from './canon-wave2-security.fixtures';
import { CheckSensitiveEntityDatabasePrivileges } from './sensitive-entity-grants.helpers';

const BUNDLE = 'work-surfaces-security';

async function resolveSystemUser(ctx: IntegrationCheckContext): Promise<UserInfo> {
    const sys =
        (await WellKnownUserSource.Instance.GetSystemUser(ctx.Provider)) ??
        UserCache.Instance.GetSystemUser();
    Assert(sys != null, 'System user must be available for work-surfaces-security integration check');
    return sys!;
}

async function lookupRoleIdByName(ctx: IntegrationCheckContext, roleName: string): Promise<string> {
    const roleTable = QuoteTable(ctx, 'Role');
    const idCol = QuoteIdent(ctx, 'ID');
    const nameCol = QuoteIdent(ctx, 'Name');
    const rows = await ExecDialectSQL<{ ID: string }>(
        ctx,
        `SELECT ${idCol} AS ${idCol} FROM ${roleTable} WHERE LOWER(${nameCol}) = LOWER('${EscapeSQLString(roleName)}')`
    );
    Assert(rows.length > 0, `Standard role '${roleName}' must exist in database`);
    return rows[0].ID;
}

async function createTempUserWithRoles(
    ctx: IntegrationCheckContext,
    systemUser: UserInfo,
    cleanups: SecurityCleanupFn[],
    opts: { tag: string; label: string; userType: MJUserEntity['Type']; roleNames: readonly string[] }
): Promise<UserInfo> {
    const userRec = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', systemUser);
    userRec.NewRecord();
    userRec.Name = `ws-${opts.label}-${opts.tag}`.slice(0, 100);
    userRec.FirstName = 'WS';
    userRec.LastName = opts.label;
    userRec.Email = `ws-${opts.label}-${opts.tag}@integration.test`.toLowerCase();
    userRec.Type = opts.userType;
    userRec.IsActive = true;
    Assert(
        await userRec.Save(),
        `Failed creating temp user '${opts.label}': ${userRec.LatestResult?.CompleteMessage}`
    );

    const roleIds: string[] = [];
    for (const roleName of opts.roleNames) {
        const roleId = await lookupRoleIdByName(ctx, roleName);
        roleIds.push(roleId);
        const ur = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', systemUser);
        ur.NewRecord();
        ur.UserID = userRec.ID;
        ur.RoleID = roleId;
        Assert(
            await ur.Save(),
            `Failed assigning role '${roleName}' to '${opts.label}': ${ur.LatestResult?.CompleteMessage}`
        );
    }

    cleanups.push(async () => {
        const safeUserId = EscapeSQLString(userRec.ID);
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'WorkActivity')} WHERE ${QuoteIdent(ctx, 'OwnerUserID')} = '${safeUserId}'`
        );
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'UserWorkSurfacePreference')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}' OR ${QuoteIdent(ctx, 'AdminOptedInByUserID')} = '${safeUserId}'`
        );
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'AuditLog')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`
        );
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'UserRole')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`
        );
        await DeleteRecordChangesForUser(ctx, userRec.ID);
        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Users', userRec.ID);
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'User')} WHERE ${QuoteIdent(ctx, 'ID')} = '${safeUserId}'`
        );
    });

    await UserCache.Instance.Refresh(ctx.Provider as DatabaseProviderBase);
    const loaded = UserCache.Instance.Users.find((u) => UUIDsEqual(u.ID, userRec.ID));
    Assert(loaded != null, `Temp user '${opts.label}' missing from UserCache after refresh`);
    Assert(loaded!.UserRoles.length >= roleIds.length, `Temp user '${opts.label}' missing expected roles`);
    return loaded!;
}

async function createTempSurfaceType(
    ctx: IntegrationCheckContext,
    systemUser: UserInfo,
    cleanups: SecurityCleanupFn[],
    tag: string
): Promise<MJWorkSurfaceTypeEntity> {
    const st = await ctx.Provider.GetEntityObject<MJWorkSurfaceTypeEntity>(
        WORK_SURFACE_TYPE_ENTITY_NAME,
        systemUser
    );
    st.NewRecord();
    st.Code = `WSIT_${tag}`.slice(0, 50);
    st.Name = `Work Surface IT ${tag}`.slice(0, 100);
    st.Description = 'Temporary integration-test work surface type';
    st.Category = 'Mail';
    st.ConnectedAccountProvider = null;
    st.DriverClass = 'MicrosoftMailSurface';
    st.SupportsChannelSelection = true;
    st.SupportsDirectMessages = true;
    st.SupportsPushNotifications = false;
    st.IsEnabledForOrg = true;
    st.DefaultDailyCostCapUSD = 1.0;
    st.IsActive = true;
    Assert(await st.Save(), `Failed creating temp WorkSurfaceType: ${st.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        const safeId = EscapeSQLString(st.ID);
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'WorkActivity')} WHERE ${QuoteIdent(ctx, 'WorkSurfaceTypeID')} = '${safeId}'`
        );
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'UserWorkSurfacePreference')} WHERE ${QuoteIdent(ctx, 'WorkSurfaceTypeID')} = '${safeId}'`
        );
        await DeleteRecordChangesForEntityRecord(ctx, WORK_SURFACE_TYPE_ENTITY_NAME, st.ID);
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'WorkSurfaceType')} WHERE ${QuoteIdent(ctx, 'ID')} = '${safeId}'`
        );
    });
    return st;
}

async function runCleanups(cleanups: SecurityCleanupFn[], ctx: IntegrationCheckContext): Promise<void> {
    for (let i = cleanups.length - 1; i >= 0; i--) {
        try {
            await cleanups[i]();
        } catch (err) {
            console.warn(
                `[work-surfaces-security] teardown step ${i} failed:`,
                err instanceof Error ? err.message : String(err)
            );
        }
    }
    try {
        await UserCache.Instance.Refresh(ctx.Provider as DatabaseProviderBase);
    } catch (err) {
        console.warn(
            '[work-surfaces-security] UserCache.Refresh failed during teardown:',
            err instanceof Error ? err.message : String(err)
        );
    }
}

/**
 * WS1: Real DB API isolation (Alice positive control; Bob, Developer, and Owner/Admin negative
 * controls on `MJ: Work Activities` & `MJ: User Work Surface Preferences`) and F8 zero `RecordChange`.
 */
async function checkApiIsolationAndRecordChanges(ctx: IntegrationCheckContext): Promise<void> {
    const cleanups: SecurityCleanupFn[] = [];
    const tag = `${Date.now().toString(36)}a`;
    const systemUser = await resolveSystemUser(ctx);
    const rv = RunView.FromMetadataProvider(ctx.Provider);

    try {
        const alice = await createTempUserWithRoles(ctx, systemUser, cleanups, {
            tag,
            label: 'alice',
            userType: 'User',
            roleNames: ['UI'],
        });
        const bob = await createTempUserWithRoles(ctx, systemUser, cleanups, {
            tag,
            label: 'bob',
            userType: 'User',
            roleNames: ['UI'],
        });
        const devUser = await createTempUserWithRoles(ctx, systemUser, cleanups, {
            tag,
            label: 'dev',
            userType: 'User',
            roleNames: ['Developer'],
        });
        const adminUser = await createTempUserWithRoles(ctx, systemUser, cleanups, {
            tag,
            label: 'admin',
            userType: 'Owner',
            roleNames: ['UI', 'Developer'],
        });
        const surfaceType = await createTempSurfaceType(ctx, systemUser, cleanups, tag);

        // Create Alice's preference under Alice (positive control)
        const pref = await ctx.Provider.GetEntityObject<MJUserWorkSurfacePreferenceEntity>(
            USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
            alice
        );
        pref.NewRecord();
        pref.UserID = alice.ID;
        pref.WorkSurfaceTypeID = surfaceType.ID;
        pref.IsEnabled = true;
        pref.IncludeDirectMessages = false;
        pref.DailyCostCapUSD = 0.75;
        pref.ExclusionsJSON = JSON.stringify({ senders: ['private-contact@example.com'] });
        Assert(await pref.Save(), `WS1: Alice failed creating own preference: ${pref.LatestResult?.CompleteMessage}`);

        // Update Alice's preference to exercise RecordChange tracking (must stay 0 per F8)
        pref.DailyCostCapUSD = 0.5;
        Assert(await pref.Save(), `WS1: Alice failed updating own preference: ${pref.LatestResult?.CompleteMessage}`);

        // Seed Alice's WorkActivity row under System
        const act = await ctx.Provider.GetEntityObject<MJWorkActivityEntity>(
            WORK_ACTIVITY_ENTITY_NAME,
            systemUser
        );
        act.NewRecord();
        act.OwnerUserID = alice.ID;
        act.WorkSurfaceTypeID = surfaceType.ID;
        act.ActivityKind = 'Email';
        act.ExternalItemKey = `ws1-key-${tag}`;
        act.SubjectOrTitle = 'Alice confidential summary';
        act.Summary = 'Short metadata summary';
        act.OccurredAt = new Date();
        act.IsObservedContent = true;
        act.AttentionStatus = 'Pending';
        Assert(await act.Save(), `WS1: System failed creating Alice WorkActivity: ${act.LatestResult?.CompleteMessage}`);

        // Positive control: Alice reads her own WorkActivity and Preference
        const aliceActView = await rv.RunView<MJWorkActivityEntity>(
            {
                EntityName: WORK_ACTIVITY_ENTITY_NAME,
                ExtraFilter: `ID='${EscapeSQLString(act.ID)}'`,
                ResultType: 'entity_object',
                BypassCache: true,
            },
            alice
        );
        Assert(
            aliceActView.Success && aliceActView.Results.length === 1 && UUIDsEqual(aliceActView.Results[0].ID, act.ID),
            `WS1 positive control failed: Alice must see her own WorkActivity`
        );
        const aliceActLoad = await ctx.Provider.GetEntityObject<MJWorkActivityEntity>(WORK_ACTIVITY_ENTITY_NAME, alice);
        Assert(await aliceActLoad.Load(act.ID), 'WS1 positive control failed: Alice must Load her own WorkActivity');

        const alicePrefView = await rv.RunView<MJUserWorkSurfacePreferenceEntity>(
            {
                EntityName: USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
                ExtraFilter: `ID='${EscapeSQLString(pref.ID)}'`,
                ResultType: 'entity_object',
                BypassCache: true,
            },
            alice
        );
        Assert(
            alicePrefView.Success && alicePrefView.Results.length === 1,
            'WS1 positive control failed: Alice must see her own preference'
        );

        // Negative controls: Bob, Developer, and Owner/Admin read ZERO rows and Load denied on MJ: Work Activities
        for (const [label, actor, expectPermissionDenied] of [
            ['Bob', bob, false],
            ['Developer', devUser, true],
            ['Owner/Admin', adminUser, false],
        ] as const) {
            const viewRes = await rv.RunView<MJWorkActivityEntity>(
                {
                    EntityName: WORK_ACTIVITY_ENTITY_NAME,
                    ExtraFilter: `ID='${EscapeSQLString(act.ID)}'`,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                actor
            );
            if (expectPermissionDenied) {
                Assert(
                    !viewRes.Success &&
                        (viewRes.ErrorMessage ?? '').toLowerCase().includes('does not have read permissions'),
                    `WS1 isolation failure: ${label} must be denied read permission on WorkActivity (got Success=${viewRes.Success}, msg=${viewRes.ErrorMessage})`
                );
            } else {
                Assert(
                    viewRes.Success && viewRes.Results.length === 0,
                    `WS1 isolation failure: ${label} RunView must succeed with 0 rows (got Success=${viewRes.Success}, rows=${viewRes.Results?.length})`
                );
            }

            const loadObj = await ctx.Provider.GetEntityObject<MJWorkActivityEntity>(WORK_ACTIVITY_ENTITY_NAME, actor);
            let loadOk = false;
            try {
                loadOk = await loadObj.Load(act.ID);
            } catch {
                loadOk = false;
            }
            Assert(!loadOk, `WS1 isolation failure: ${label} loaded Alice WorkActivity via Load()`);

            // SF2: Bob, Developer, and Owner/Admin also read ZERO rows on Alice's UserWorkSurfacePreference
            const prefViewRes = await rv.RunView<MJUserWorkSurfacePreferenceEntity>(
                {
                    EntityName: USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
                    ExtraFilter: `ID='${EscapeSQLString(pref.ID)}'`,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                actor
            );
            if (expectPermissionDenied) {
                Assert(
                    !prefViewRes.Success &&
                        (prefViewRes.ErrorMessage ?? '').toLowerCase().includes('does not have read permissions'),
                    `WS1 SF2 failure: ${label} must be denied read permission on UserWorkSurfacePreference (got Success=${prefViewRes.Success}, msg=${prefViewRes.ErrorMessage})`
                );
            } else {
                Assert(
                    prefViewRes.Success && prefViewRes.Results.length === 0,
                    `WS1 SF2 failure: ${label} RunView on Alice preference must succeed with 0 rows (got Success=${prefViewRes.Success}, rows=${prefViewRes.Results?.length})`
                );
            }

            const prefLoadObj = await ctx.Provider.GetEntityObject<MJUserWorkSurfacePreferenceEntity>(
                USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
                actor
            );
            let prefLoadOk = false;
            try {
                prefLoadOk = await prefLoadObj.Load(pref.ID);
            } catch {
                prefLoadOk = false;
            }
            Assert(!prefLoadOk, `WS1 SF2 failure: ${label} loaded Alice's preference row via Load()`);
        }

        // Alice CanCreate = 0 on MJ: Work Activities
        const forged = await ctx.Provider.GetEntityObject<MJWorkActivityEntity>(WORK_ACTIVITY_ENTITY_NAME, alice);
        forged.NewRecord();
        forged.OwnerUserID = alice.ID;
        forged.WorkSurfaceTypeID = surfaceType.ID;
        forged.ActivityKind = 'Email';
        forged.ExternalItemKey = `forged-${tag}`;
        forged.OccurredAt = new Date();
        forged.IsObservedContent = true;
        forged.AttentionStatus = 'Pending';
        let forgedSaved = false;
        try {
            forgedSaved = await forged.Save();
        } catch {
            forgedSaved = false;
        }
        Assert(!forgedSaved, 'WS1: Alice direct WorkActivity create must be refused (CanCreate = 0)');

        // F8: RecordChange count MUST be 0 for both entities after live create & update
        const prefEntity = ctx.Provider.EntityByName(USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME);
        const actEntity = ctx.Provider.EntityByName(WORK_ACTIVITY_ENTITY_NAME);
        Assert(prefEntity != null && actEntity != null, 'WS1: work surface entity metadata must be loaded');
        Assert(prefEntity!.TrackRecordChanges === false, 'WS1 F8: UserWorkSurfacePreference.TrackRecordChanges must be false');
        Assert(actEntity!.TrackRecordChanges === false, 'WS1 F8: WorkActivity.TrackRecordChanges must be false');

        const rcTable = QuoteTable(ctx, 'RecordChange');
        const entIdCol = QuoteIdent(ctx, 'EntityID');
        const recIdCol = QuoteIdent(ctx, 'RecordID');
        const rcRows = await ExecDialectSQL<{ Cnt: number | string }>(
            ctx,
            `SELECT COUNT(*) AS ${QuoteIdent(ctx, 'Cnt')} FROM ${rcTable}
             WHERE (${entIdCol} = '${EscapeSQLString(prefEntity!.ID)}' AND LOWER(${recIdCol}) LIKE '%${EscapeSQLString(pref.ID.toLowerCase())}%')
                OR (${entIdCol} = '${EscapeSQLString(actEntity!.ID)}' AND LOWER(${recIdCol}) LIKE '%${EscapeSQLString(act.ID.toLowerCase())}%')`
        );
        const rcCount = Number(rcRows[0]?.Cnt ?? -1);
        Assert(rcCount === 0, `WS1 F8 failure: expected 0 RecordChange rows, found ${rcCount}`);
    } finally {
        await runCleanups(cleanups, ctx);
    }
}

/**
 * WS2: Real raw-SQL non-exempt DB role proof (`cdp_UI`, `cdp_Developer`, `cdp_Integration`) on
 * BOTH SQL Server (`Msg 229`) and PostgreSQL (`SQLSTATE 42501` + zero `PUBLIC` routine grants).
 */
async function checkRawSqlDatabasePrivileges(ctx: IntegrationCheckContext): Promise<void> {
    const schema = ctx.Schema || '__mj';
    const tag = Date.now().toString(36);

    // 0. SF3 CodeGen-survival guard (both SQL Server & PostgreSQL):
    // CodeGen's GenerateViewPermissionsForTarget grants view SELECT to every role that has an
    // EntityPermission row regardless of CanRead. Assert ZERO Developer/Integration EntityPermission
    // rows exist on MJ: User Work Surface Preferences and MJ: Work Activities so future CodeGen
    // runs never silently re-grant SELECT on vwUserWorkSurfacePreferences or vwWorkActivities.
    const epTable = QuoteTable(ctx, 'EntityPermission');
    const roleTable = QuoteTable(ctx, 'Role');
    const epEntityCol = QuoteIdent(ctx, 'EntityID');
    const epRoleCol = QuoteIdent(ctx, 'RoleID');
    const roleIdCol = QuoteIdent(ctx, 'ID');
    const roleNameCol = QuoteIdent(ctx, 'Name');
    const strayEpRows = await ExecDialectSQL<{ Cnt: number | string }>(
        ctx,
        `SELECT COUNT(*) AS ${QuoteIdent(ctx, 'Cnt')}
         FROM ${epTable} ep
         JOIN ${roleTable} r ON r.${roleIdCol} = ep.${epRoleCol}
         WHERE ep.${epEntityCol} IN ('FE0748AD-CE46-4B79-AAAC-BD39B752F581', 'C3438C1A-E6C6-44D2-8B6B-C121681388A2')
           AND r.${roleNameCol} IN ('Developer', 'Integration')`
    );
    const strayEpCount = Number(strayEpRows[0]?.Cnt ?? -1);
    Assert(
        strayEpCount === 0,
        `WS2 SF3 CodeGen-survival failure: expected 0 Developer/Integration EntityPermission rows on WorkActivity/UserWorkSurfacePreference, found ${strayEpCount}`
    );

    if (IsPostgresProvider(ctx)) {
        // 1. Verify zero PUBLIC (=X) EXECUTE grants on all 9 work-surface routines
        const publicAclRows = await ExecDialectSQL<{ RoutineName: string }>(
            ctx,
            `SELECT p.proname AS "RoutineName"
             FROM pg_proc p
             JOIN pg_namespace n ON n.oid = p.pronamespace
             WHERE n.nspname = '${EscapeSQLString(schema)}'
               AND p.proname IN (
                 'spCreateUserWorkSurfacePreference', 'spUpdateUserWorkSurfacePreference', 'spDeleteUserWorkSurfacePreference',
                 'spCreateWorkActivity', 'spUpdateWorkActivity', 'spDeleteWorkActivity',
                 'spCreateWorkSurfaceType', 'spUpdateWorkSurfaceType', 'spDeleteWorkSurfaceType'
               )
               AND (p.proacl IS NULL OR EXISTS (SELECT 1 FROM unnest(p.proacl) acl WHERE acl::text LIKE '=X%'))`
        );
        Assert(
            publicAclRows.length === 0,
            `WS2 PG: PUBLIC EXECUTE must be revoked on all 9 routines; found on: ${publicAclRows.map((r) => r.RoutineName).join(', ')}`
        );

        // 2. Verify positive controls (cdp_UI SELECT) and exact SQLSTATE 42501 blocks on non-exempt roles
        const pgChecks = await ExecDialectSQL<{ CheckName: string; Outcome: string }>(
            ctx,
            `WITH probes(check_name, role_name, sql_stmt, expect_code) AS (
               VALUES
                 ('pos_ui_select_pref', 'cdp_UI', 'SELECT "ID" FROM "${schema}"."vwUserWorkSurfacePreferences" LIMIT 1', 'OK'),
                 ('pos_ui_select_act', 'cdp_UI', 'SELECT "ID" FROM "${schema}"."vwWorkActivities" LIMIT 1', 'OK'),
                 ('neg_dev_select_act', 'cdp_Developer', 'SELECT "ID" FROM "${schema}"."vwWorkActivities" LIMIT 1', '42501'),
                 ('neg_dev_select_pref', 'cdp_Developer', 'SELECT "ID" FROM "${schema}"."vwUserWorkSurfacePreferences" LIMIT 1', '42501'),
                 ('neg_int_select_act', 'cdp_Integration', 'SELECT "ID" FROM "${schema}"."vwWorkActivities" LIMIT 1', '42501'),
                 ('neg_int_select_pref', 'cdp_Integration', 'SELECT "ID" FROM "${schema}"."vwUserWorkSurfacePreferences" LIMIT 1', '42501')
             )
             SELECT
               p.check_name AS "CheckName",
               CASE
                 WHEN p.expect_code = 'OK' THEN
                   CASE WHEN has_table_privilege(p.role_name, CASE WHEN p.check_name LIKE '%pref' THEN '"${schema}"."vwUserWorkSurfacePreferences"' ELSE '"${schema}"."vwWorkActivities"' END, 'SELECT')
                     THEN 'OK' ELSE 'UNEXPECTED_DENY' END
                 ELSE
                   CASE WHEN NOT has_table_privilege(p.role_name, CASE WHEN p.check_name LIKE '%pref' THEN '"${schema}"."vwUserWorkSurfacePreferences"' ELSE '"${schema}"."vwWorkActivities"' END, 'SELECT')
                     THEN '42501' ELSE 'UNEXPECTED_ALLOW' END
               END AS "Outcome"
             FROM probes p`
        );
        for (const row of pgChecks) {
            const expected = row.CheckName.startsWith('pos_') ? 'OK' : '42501';
            Assert(row.Outcome === expected, `WS2 PG privilege check '${row.CheckName}' expected ${expected}, got ${row.Outcome}`);
        }

        // 3. Execute live SET LOCAL ROLE statements inside rolled-back subtransactions verifying
        // exact runtime SQLSTATE 42501 on views, base tables, and functions (never masked by schema USAGE).
        // For cdp_UI positive controls, view SELECT is verified via has_table_privilege() above and live
        // SELECT is executed against the base tables this feature grants (UserWorkSurfacePreference,
        // WorkActivity); security_invoker views also join core tables (User, Entity, ConversationDetail)
        // whose base-table grants are managed outside this feature.
        const livePgExecProbes: ReadonlyArray<{
            name: string;
            role: string;
            stmt: string;
            expectedDeniedMsg?: string;
            forbiddenDeniedMsg?: string;
        }> = [
            { name: 'live_ui_select_table_pref', role: 'cdp_UI', stmt: `PERFORM 1 FROM "${schema}"."UserWorkSurfacePreference" LIMIT 1`, forbiddenDeniedMsg: 'permission denied for table UserWorkSurfacePreference' },
            { name: 'live_ui_select_table_act', role: 'cdp_UI', stmt: `PERFORM 1 FROM "${schema}"."WorkActivity" LIMIT 1`, forbiddenDeniedMsg: 'permission denied for table WorkActivity' },
            { name: 'live_dev_select_act', role: 'cdp_Developer', stmt: `PERFORM 1 FROM "${schema}"."vwWorkActivities" LIMIT 1`, expectedDeniedMsg: 'permission denied for view vwWorkActivities' },
            { name: 'live_dev_select_pref', role: 'cdp_Developer', stmt: `PERFORM 1 FROM "${schema}"."vwUserWorkSurfacePreferences" LIMIT 1`, expectedDeniedMsg: 'permission denied for view vwUserWorkSurfacePreferences' },
            { name: 'live_dev_select_table_pref', role: 'cdp_Developer', stmt: `PERFORM 1 FROM "${schema}"."UserWorkSurfacePreference" LIMIT 1`, expectedDeniedMsg: 'permission denied for table UserWorkSurfacePreference' },
            { name: 'live_dev_select_table_act', role: 'cdp_Developer', stmt: `PERFORM 1 FROM "${schema}"."WorkActivity" LIMIT 1`, expectedDeniedMsg: 'permission denied for table WorkActivity' },
            { name: 'live_int_select_act', role: 'cdp_Integration', stmt: `PERFORM 1 FROM "${schema}"."vwWorkActivities" LIMIT 1`, expectedDeniedMsg: 'permission denied for view vwWorkActivities' },
            { name: 'live_int_select_pref', role: 'cdp_Integration', stmt: `PERFORM 1 FROM "${schema}"."vwUserWorkSurfacePreferences" LIMIT 1`, expectedDeniedMsg: 'permission denied for view vwUserWorkSurfacePreferences' },
            { name: 'live_int_select_table_pref', role: 'cdp_Integration', stmt: `PERFORM 1 FROM "${schema}"."UserWorkSurfacePreference" LIMIT 1`, expectedDeniedMsg: 'permission denied for table UserWorkSurfacePreference' },
            { name: 'live_int_select_table_act', role: 'cdp_Integration', stmt: `PERFORM 1 FROM "${schema}"."WorkActivity" LIMIT 1`, expectedDeniedMsg: 'permission denied for table WorkActivity' },
            { name: 'live_ui_create_act', role: 'cdp_UI', stmt: `PERFORM "${schema}"."spCreateWorkActivity"(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL)`, expectedDeniedMsg: 'permission denied for function spCreateWorkActivity' },
            { name: 'live_dev_delete_act', role: 'cdp_Developer', stmt: `PERFORM "${schema}"."spDeleteWorkActivity"('00000000-0000-0000-0000-000000000000'::uuid)`, expectedDeniedMsg: 'permission denied for function spDeleteWorkActivity' },
            { name: 'live_dev_delete_st', role: 'cdp_Developer', stmt: `PERFORM "${schema}"."spDeleteWorkSurfaceType"('00000000-0000-0000-0000-000000000000'::uuid)`, expectedDeniedMsg: 'permission denied for function spDeleteWorkSurfaceType' },
            { name: 'live_int_create_st', role: 'cdp_Integration', stmt: `PERFORM "${schema}"."spCreateWorkSurfaceType"(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL)`, expectedDeniedMsg: 'permission denied for function spCreateWorkSurfaceType' },
        ];
        for (const probe of livePgExecProbes) {
            let caughtCode: string | null = null;
            let caughtMsg = '';
            try {
                // Grant temporary USAGE inside a block that ALWAYS rolls back via custom exception
                // so the probe tests object-level view/function ACLs without mutating schema grants.
                await ExecDialectSQL(
                    ctx,
                    `DO $$
                     DECLARE
                       v_code TEXT := 'OK';
                       v_msg  TEXT := '';
                     BEGIN
                       EXECUTE 'GRANT USAGE ON SCHEMA "${schema}" TO "${probe.role}"';
                       BEGIN
                         SET LOCAL ROLE "${probe.role}";
                         ${probe.stmt};
                       EXCEPTION WHEN OTHERS THEN
                         v_code := SQLSTATE;
                         v_msg  := SQLERRM;
                       END;
                       RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'PROBE_RESULT|' || v_code || '|' || v_msg;
                     END $$;`
                );
            } catch (err) {
                const pgErr = err as { message?: string };
                const raw = pgErr.message ?? String(err);
                const match = raw.match(/PROBE_RESULT\|([^|]*)\|(.*)/);
                if (match) {
                    caughtCode = match[1] === 'OK' ? null : match[1];
                    caughtMsg = match[2];
                } else {
                    throw err;
                }
            }
            if (probe.expectedDeniedMsg) {
                Assert(
                    caughtCode === '42501' &&
                        caughtMsg.toLowerCase().includes(probe.expectedDeniedMsg.toLowerCase()),
                    `WS2 PG live probe '${probe.name}' under role ${probe.role} must fail with SQLSTATE 42501 '${probe.expectedDeniedMsg}', got code=${caughtCode ?? 'OK'} msg='${caughtMsg}'`
                );
            } else if (probe.forbiddenDeniedMsg) {
                Assert(
                    caughtCode === null,
                    `WS2 PG positive control '${probe.name}' under role ${probe.role} must succeed without error, got code=${caughtCode} msg='${caughtMsg}'`
                );
            }
        }
        return;
    }

    // SQL Server: create temporary WITHOUT LOGIN users in each non-exempt DB role and verify EXECUTE AS USER
    const uUi = `ws_it_ui_${tag}`;
    const uDev = `ws_it_dev_${tag}`;
    const uInt = `ws_it_int_${tag}`;
    try {
        await ExecDialectSQL(
            ctx,
            `CREATE USER [${uUi}] WITHOUT LOGIN; ALTER ROLE [cdp_UI] ADD MEMBER [${uUi}];
             CREATE USER [${uDev}] WITHOUT LOGIN; ALTER ROLE [cdp_Developer] ADD MEMBER [${uDev}];
             CREATE USER [${uInt}] WITHOUT LOGIN; ALTER ROLE [cdp_Integration] ADD MEMBER [${uInt}];`
        );

        const ssProbes: ReadonlyArray<{ name: string; user: string; stmt: string; expectDenied: boolean }> = [
            { name: 'pos_ui_select_pref', user: uUi, stmt: `DECLARE @v1 UNIQUEIDENTIFIER; SELECT TOP 1 @v1 = [ID] FROM [${schema}].[vwUserWorkSurfacePreferences]`, expectDenied: false },
            { name: 'pos_ui_select_act', user: uUi, stmt: `DECLARE @v2 UNIQUEIDENTIFIER; SELECT TOP 1 @v2 = [ID] FROM [${schema}].[vwWorkActivities]`, expectDenied: false },
            { name: 'neg_dev_select_act', user: uDev, stmt: `DECLARE @v3 UNIQUEIDENTIFIER; SELECT TOP 1 @v3 = [ID] FROM [${schema}].[vwWorkActivities]`, expectDenied: true },
            { name: 'neg_dev_select_pref', user: uDev, stmt: `DECLARE @v4 UNIQUEIDENTIFIER; SELECT TOP 1 @v4 = [ID] FROM [${schema}].[vwUserWorkSurfacePreferences]`, expectDenied: true },
            { name: 'neg_int_select_act', user: uInt, stmt: `DECLARE @v5 UNIQUEIDENTIFIER; SELECT TOP 1 @v5 = [ID] FROM [${schema}].[vwWorkActivities]`, expectDenied: true },
            { name: 'neg_int_select_pref', user: uInt, stmt: `DECLARE @v6 UNIQUEIDENTIFIER; SELECT TOP 1 @v6 = [ID] FROM [${schema}].[vwUserWorkSurfacePreferences]`, expectDenied: true },
            { name: 'neg_ui_select_table_pref', user: uUi, stmt: `DECLARE @v7 UNIQUEIDENTIFIER; SELECT TOP 1 @v7 = [ID] FROM [${schema}].[UserWorkSurfacePreference]`, expectDenied: true },
            { name: 'neg_ui_select_table_act', user: uUi, stmt: `DECLARE @v8 UNIQUEIDENTIFIER; SELECT TOP 1 @v8 = [ID] FROM [${schema}].[WorkActivity]`, expectDenied: true },
            { name: 'neg_dev_select_table_pref', user: uDev, stmt: `DECLARE @v9 UNIQUEIDENTIFIER; SELECT TOP 1 @v9 = [ID] FROM [${schema}].[UserWorkSurfacePreference]`, expectDenied: true },
            { name: 'neg_dev_select_table_act', user: uDev, stmt: `DECLARE @v10 UNIQUEIDENTIFIER; SELECT TOP 1 @v10 = [ID] FROM [${schema}].[WorkActivity]`, expectDenied: true },
            { name: 'neg_int_select_table_pref', user: uInt, stmt: `DECLARE @v11 UNIQUEIDENTIFIER; SELECT TOP 1 @v11 = [ID] FROM [${schema}].[UserWorkSurfacePreference]`, expectDenied: true },
            { name: 'neg_int_select_table_act', user: uInt, stmt: `DECLARE @v12 UNIQUEIDENTIFIER; SELECT TOP 1 @v12 = [ID] FROM [${schema}].[WorkActivity]`, expectDenied: true },
            { name: 'neg_ui_create_act', user: uUi, stmt: `EXEC [${schema}].[spCreateWorkActivity] @OwnerUserID='00000000-0000-0000-0000-000000000000'`, expectDenied: true },
            { name: 'neg_dev_delete_act', user: uDev, stmt: `EXEC [${schema}].[spDeleteWorkActivity] @ID='00000000-0000-0000-0000-000000000000'`, expectDenied: true },
            { name: 'neg_dev_delete_st', user: uDev, stmt: `EXEC [${schema}].[spDeleteWorkSurfaceType] @ID='00000000-0000-0000-0000-000000000000'`, expectDenied: true },
            { name: 'neg_int_create_st', user: uInt, stmt: `EXEC [${schema}].[spCreateWorkSurfaceType] @Code='X'`, expectDenied: true },
        ];

        for (const probe of ssProbes) {
            const rows = await ExecDialectSQL<{ ErrNum: number }>(
                ctx,
                `DECLARE @err INT = 0;
                 EXECUTE AS USER = '${probe.user}';
                 BEGIN TRY
                     ${probe.stmt};
                 END TRY
                 BEGIN CATCH
                     SET @err = ERROR_NUMBER();
                 END CATCH
                 REVERT;
                 SELECT @err AS [ErrNum];`
            );
            const errNum = Number(rows[0]?.ErrNum ?? -1);
            if (probe.expectDenied) {
                Assert(
                    errNum === 229,
                    `WS2 SQL Server probe '${probe.name}' must fail with Msg 229, got ${errNum}`
                );
            } else {
                Assert(
                    errNum === 0,
                    `WS2 SQL Server positive control '${probe.name}' must succeed (0), got ${errNum}`
                );
            }
        }
    } finally {
        await ExecDialectSQL(
            ctx,
            `IF USER_ID('${uUi}') IS NOT NULL DROP USER [${uUi}];
             IF USER_ID('${uDev}') IS NOT NULL DROP USER [${uDev}];
             IF USER_ID('${uInt}') IS NOT NULL DROP USER [${uInt}];`
        );
    }
}

/**
 * WS3: Live end-to-end Remote Operations proof exercising all 5 R1 conditions, SF1 admin-create
 * channel refusal, B3 sticky opt-out survival over Delete, and B4 atomic disconnect purge.
 */
async function checkRemoteOperationsAndR1Lifecycle(ctx: IntegrationCheckContext): Promise<void> {
    const cleanups: SecurityCleanupFn[] = [];
    const tag = `${Date.now().toString(36)}c`;
    const systemUser = await resolveSystemUser(ctx);
    const rv = RunView.FromMetadataProvider(ctx.Provider);

    try {
        const alice = await createTempUserWithRoles(ctx, systemUser, cleanups, {
            tag,
            label: 'alice3',
            userType: 'User',
            roleNames: ['UI'],
        });
        const bob = await createTempUserWithRoles(ctx, systemUser, cleanups, {
            tag,
            label: 'bob3',
            userType: 'User',
            roleNames: ['UI'],
        });
        const admin = await createTempUserWithRoles(ctx, systemUser, cleanups, {
            tag,
            label: 'admin3',
            userType: 'Owner',
            roleNames: ['UI', 'Developer'],
        });
        const surfaceType = await createTempSurfaceType(ctx, systemUser, cleanups, tag);

        const adminOp = new WorkSurfaceAdminSetOptInOperation();
        const discOp = new WorkSurfaceDisconnectPreferenceOperation();

        // 1. Non-admin Bob refused at Remote Operation Authorize()
        const bobRes = await adminOp.Execute(
            { TargetUserID: alice.ID, WorkSurfaceTypeID: surfaceType.ID, IsEnabled: true },
            { provider: ctx.Provider, user: bob }
        );
        Assert(!bobRes.Success && bobRes.ResultCode === 'FORBIDDEN', `WS3: Bob must be FORBIDDEN, got ${bobRes.ResultCode}`);

        // 2. SF1: Admin cannot pre-select channels when creating Alice's preference row
        const preselectRes = await adminOp.Execute(
            {
                TargetUserID: alice.ID,
                WorkSurfaceTypeID: surfaceType.ID,
                IsEnabled: true,
                SelectedChannelsJSON: JSON.stringify([{ id: 'C_ENG', name: 'eng' }]),
            },
            { provider: ctx.Provider, user: admin }
        );
        Assert(
            preselectRes.Success &&
                preselectRes.Output?.Success === false &&
                preselectRes.Output?.ErrorCode === ERR_ADMIN_CANNOT_PRESELECT_CHANNELS,
            `WS3 SF1: expected ${ERR_ADMIN_CANNOT_PRESELECT_CHANNELS}, got ${preselectRes.Output?.ErrorCode}`
        );

        // 3. R1 #1 & #3: Admin opt-in succeeds via Remote Operation, stamps WHO/WHEN, writes durable MJ: Audit Logs
        const optInRes = await adminOp.Execute(
            { TargetUserID: alice.ID, WorkSurfaceTypeID: surfaceType.ID, IsEnabled: true },
            { provider: ctx.Provider, user: admin }
        );
        Assert(
            optInRes.Success && optInRes.Output?.Success === true && Boolean(optInRes.Output?.PreferenceID) && Boolean(optInRes.Output?.AuditLogID),
            `WS3 R1: admin opt-in failed: ${optInRes.Output?.ErrorMessage ?? optInRes.ErrorMessage}`
        );
        const prefId = optInRes.Output!.PreferenceID!;
        const auditLogId = optInRes.Output!.AuditLogID!;

        const alicePref = await ctx.Provider.GetEntityObject<MJUserWorkSurfacePreferenceEntity>(
            USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
            alice
        );
        Assert(await alicePref.Load(prefId), 'WS3 R1 #1: Alice must load admin-created preference');
        Assert(
            UUIDsEqual(alicePref.AdminOptedInByUserID, admin.ID) && alicePref.AdminOptedInAt != null,
            'WS3 R1 #1: AdminOptedInByUserID and AdminOptedInAt must be persisted for WHO & WHEN notice'
        );

        const auditRec = await ctx.Provider.GetEntityObject<MJAuditLogEntity>('MJ: Audit Logs', systemUser);
        Assert(await auditRec.Load(auditLogId), 'WS3 R1 #3: durable AuditLog record must exist in DB');
        Assert(
            UUIDsEqual(auditRec.AuditLogTypeID, WORK_SURFACE_ADMIN_OPT_IN_AUDIT_LOG_TYPE_ID) &&
                UUIDsEqual(auditRec.UserID, admin.ID) &&
                UUIDsEqual(auditRec.RecordID, prefId),
            'WS3 R1 #3: AuditLog must record Work Surface Admin Opt-In type, admin UserID, and preference RecordID'
        );

        // 4. R1 #4: Seed a WorkActivity for Alice and confirm Admin who opted her in has ZERO read access
        const act = await ctx.Provider.GetEntityObject<MJWorkActivityEntity>(WORK_ACTIVITY_ENTITY_NAME, systemUser);
        act.NewRecord();
        act.OwnerUserID = alice.ID;
        act.WorkSurfaceTypeID = surfaceType.ID;
        act.ActivityKind = 'Email';
        act.ExternalItemKey = `ws3-act-${tag}`;
        act.SubjectOrTitle = 'Alice private note';
        act.Summary = 'Summary';
        act.OccurredAt = new Date();
        act.IsObservedContent = true;
        act.AttentionStatus = 'Pending';
        Assert(await act.Save(), `WS3: failed creating WorkActivity: ${act.LatestResult?.CompleteMessage}`);

        const adminActView = await rv.RunView<MJWorkActivityEntity>(
            {
                EntityName: WORK_ACTIVITY_ENTITY_NAME,
                ExtraFilter: `ID='${EscapeSQLString(act.ID)}'`,
                ResultType: 'simple',
                BypassCache: true,
            },
            admin
        );
        Assert(
            adminActView.Success === true && adminActView.Results.length === 0,
            `WS3 R1 #4: opting Alice in must return 0 MJ: Work Activities rows to admin under owner RLS (got Success=${adminActView.Success}, rows=${adminActView.Results?.length}, err=${adminActView.ErrorMessage})`
        );
        const adminActLoad = await ctx.Provider.GetEntityObject<MJWorkActivityEntity>(
            WORK_ACTIVITY_ENTITY_NAME,
            admin
        );
        Assert(
            !(await adminActLoad.Load(act.ID)),
            'WS3 R1 #4: admin direct Load() of Alice WorkActivity must be refused'
        );

        // 4b. SF2: Admin supplying ExclusionsJSON on Alice's existing row is refused with fixed error
        const adminPrivacyProbe = await adminOp.Execute(
            {
                TargetUserID: alice.ID,
                WorkSurfaceTypeID: surfaceType.ID,
                IsEnabled: true,
                ExclusionsJSON: JSON.stringify({ senders: ['boss@company.com'] }),
            },
            { provider: ctx.Provider, user: admin }
        );
        Assert(
            adminPrivacyProbe.Success &&
                adminPrivacyProbe.Output?.Success === false &&
                adminPrivacyProbe.Output?.ErrorCode === ERR_ADMIN_CANNOT_MODIFY_USER_PRIVACY_SCOPE,
            `WS3 SF2: admin supplying ExclusionsJSON on existing row must return ${ERR_ADMIN_CANNOT_MODIFY_USER_PRIVACY_SCOPE}, got: ${JSON.stringify(adminPrivacyProbe.Output)}`
        );

        // 5. B4 + R4 + R1 #2: Alice disconnects via Remote Operation -> purges WorkActivity, stamps UserOptedOutAt
        const discRes = await discOp.Execute(
            { PreferenceID: prefId, DeleteHomeThreadNotes: false },
            { provider: ctx.Provider, user: alice }
        );
        Assert(
            discRes.Success &&
                discRes.Output?.Success === true &&
                discRes.Output.DeletedActivities === 1 &&
                discRes.Output.RemainingActivities === 0,
            `WS3 B4: disconnect failed: ${discRes.Output?.ErrorMessage ?? discRes.ErrorMessage}`
        );

        const reloadedAfterOff = await ctx.Provider.GetEntityObject<MJUserWorkSurfacePreferenceEntity>(
            USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
            alice
        );
        Assert(await reloadedAfterOff.Load(prefId), 'WS3: Alice must load disabled preference');
        Assert(!reloadedAfterOff.IsEnabled && reloadedAfterOff.UserOptedOutAt != null, 'WS3 R1 #2: UserOptedOutAt must be stamped');

        // 6. B3: Sticky opt-out survives delete attempts (Admin cannot Load Alice's row; Owner delete refused!)
        const adminDelObj = await ctx.Provider.GetEntityObject<MJUserWorkSurfacePreferenceEntity>(
            USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
            admin
        );
        Assert(!(await adminDelObj.Load(prefId)), 'WS3 SF2: admin cannot Load Alice preference to delete it');

        const ownerDelOk = await reloadedAfterOff.Delete();
        Assert(!ownerDelOk, 'WS3 B3: deleting preference while UserOptedOutAt is set must be refused');
        Assert(
            (reloadedAfterOff.LatestResult?.CompleteMessage ?? '').includes(ERR_USER_OPTED_OUT_STICKY_DELETE),
            `WS3 B3: expected ${ERR_USER_OPTED_OUT_STICKY_DELETE}, got ${reloadedAfterOff.LatestResult?.CompleteMessage}`
        );

        // 7. R1 #2: Admin re-enable over sticky opt-out refused with ERR_USER_OPTED_OUT_STICKY
        const reEnableRes = await adminOp.Execute(
            { TargetUserID: alice.ID, WorkSurfaceTypeID: surfaceType.ID, IsEnabled: true },
            { provider: ctx.Provider, user: admin }
        );
        Assert(
            reEnableRes.Success &&
                reEnableRes.Output?.Success === false &&
                reEnableRes.Output?.ErrorCode === ERR_USER_OPTED_OUT_STICKY,
            `WS3 R1 #2: expected ${ERR_USER_OPTED_OUT_STICKY}, got ${reEnableRes.Output?.ErrorCode}`
        );

        // 8. R1 #2 positive control: Alice self-re-enables and clears UserOptedOutAt
        const aliceReEnable = await ctx.Provider.GetEntityObject<MJUserWorkSurfacePreferenceEntity>(
            USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
            alice
        );
        Assert(await aliceReEnable.Load(prefId), 'WS3: Alice reload for self-re-enable');
        aliceReEnable.IsEnabled = true;
        Assert(
            await aliceReEnable.Save(),
            `WS3 R1 #2 positive control failed: Alice must be able to re-enable herself (${aliceReEnable.LatestResult?.CompleteMessage})`
        );
        Assert(aliceReEnable.UserOptedOutAt == null, 'WS3 R1 #2: Alice self-re-enable must clear UserOptedOutAt');
    } finally {
        await runCleanups(cleanups, ctx);
    }
}

export const WorkSurfacesSecurityChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.WS1`,
        Name: 'Work Surfaces API owner isolation, zero admin/Developer read, and F8 zero RecordChange',
        Fn: checkApiIsolationAndRecordChanges,
    },
    {
        Id: `${BUNDLE}.WS2`,
        Name: 'Work Surfaces raw-SQL non-exempt DB roles (cdp_UI/Developer/Integration) on SQL Server & PostgreSQL',
        Fn: checkRawSqlDatabasePrivileges,
    },
    {
        Id: `${BUNDLE}.WS3`,
        Name: 'Work Surfaces Remote Operations end-to-end R1 lifecycle, B3 sticky opt-out survival & B4 disconnect purge',
        Fn: checkRemoteOperationsAndR1Lifecycle,
    },
    {
        Id: `${BUNDLE}.WS4`,
        Name: 'Sensitive RLS & owner-only entity database-role grant audit (zero excess cdp_Developer/cdp_Integration/PUBLIC grants, P4)',
        Fn: CheckSensitiveEntityDatabasePrivileges,
    },
];

for (const check of WorkSurfacesSecurityChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
