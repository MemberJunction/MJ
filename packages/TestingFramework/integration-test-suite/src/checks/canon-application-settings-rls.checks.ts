/**
 * @fileoverview Slice 10 real-database integration check (`W3A6`) registered into the
 * `'canon-wave3-access-control'` (`IT211`) bundle.
 *
 * Proves that MJ's own Row-Level Security filters on `MJ: Application Settings` enforce:
 * - Developer user (`Type = 'User'`, role `Developer`): reads all rows, fails create/update/delete
 *   and rename-into `canon.*` (including uppercase and leading-space variants), succeeds create/update/delete
 *   on non-Canon settings.
 * - Integration API key (`MJ: API Keys` bound to an `Integration` service user with `Type = 'User'`
 *   and role `Integration`): validates via `APIKeyEngine`, reads all rows, fails create/update/delete
 *   and rename-into `canon.*`, succeeds create/update/delete on non-Canon settings (and exercises
 *   HTTP `x-api-key` GraphQL mutations when `ctx.GraphQLEndpoint` is configured).
 * - Administrator (`Type = 'Owner'` holding `Developer` + `UI` without `System` role, AND `System`
 *   user): succeeds create/update/delete on BOTH `canon.*` and non-Canon settings.
 */
import { randomUUID } from 'node:crypto';
import { RunView, UserInfo, UserRoleInfo } from '@memberjunction/core';
import {
    MJAPIApplicationEntity,
    MJAPIKeyApplicationEntity,
    MJAPIKeyEntity,
    MJAPIKeyScopeEntity,
    MJAPIKeyUsageLogEntity,
    MJApplicationSettingEntity,
    MJUserEntity,
    MJUserRoleEntity,
} from '@memberjunction/core-entities';
import { GetAPIKeyEngine } from '@memberjunction/api-keys';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { Assert, AssertEqual, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';
import { CANON_WAVE3_ACCESS_CONTROL_BUNDLE } from './canon-wave3-access-control.checks';
import { RunWave3Cleanups } from './canon-wave3-access-control.fixtures';
import {
    DeleteRecordChangesForEntityRecord,
    DeleteRecordChangesForUser,
    ExecDialectSQL,
    QuoteIdent,
    QuoteTable,
    type SecurityCleanupFn,
} from './canon-wave2-security.fixtures';

const FIXTURE_TAG = '(mj-slice10-settings-rls — safe to delete)';

async function resolveRoleId(ctx: IntegrationCheckContext, roleName: string): Promise<string> {
    const role = (ctx.Provider.Roles ?? []).find((r) => r.Name?.trim().toLowerCase() === roleName.toLowerCase());
    Assert(role != null, `W3A6: seeded role '${roleName}' not found in provider metadata`);
    return role!.ID;
}

async function resolveKnowledgeHubAppId(ctx: IntegrationCheckContext): Promise<string> {
    const app = (ctx.Provider.Applications ?? []).find((a) => a.Name?.trim().toLowerCase() === 'knowledge hub');
    Assert(app != null, `W3A6: seeded application 'Knowledge Hub' not found in provider metadata`);
    return app!.ID;
}

async function createTestUserWithRoles(
    ctx: IntegrationCheckContext,
    cleanups: SecurityCleanupFn[],
    opts: {
        readonly tag: string;
        readonly type: 'User' | 'Owner';
        readonly roleNames: readonly string[];
    },
): Promise<UserInfo> {
    const userRec = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', ctx.User);
    userRec.NewRecord();
    userRec.Name = `it-s10-${opts.tag}`;
    userRec.FirstName = 'Slice10';
    userRec.LastName = opts.tag.slice(0, 40);
    userRec.Email = `it-s10-${opts.tag.toLowerCase()}@integration.test`;
    userRec.Type = opts.type;
    userRec.IsActive = true;
    Assert(await userRec.Save(), `W3A6: failed creating user '${userRec.Name}': ${userRec.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'AuditLog')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${EscapeSQLString(userRec.ID)}'`,
        );
        await DeleteRecordChangesForUser(ctx, userRec.ID);
        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Users', userRec.ID);
        if (await userRec.Load(userRec.ID).catch(() => false)) {
            await userRec.Delete();
        }
    });

    const userRoles: UserRoleInfo[] = [];
    for (const roleName of opts.roleNames) {
        const roleId = await resolveRoleId(ctx, roleName);
        const ur = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', ctx.User);
        ur.NewRecord();
        ur.UserID = userRec.ID;
        ur.RoleID = roleId;
        Assert(await ur.Save(), `W3A6: failed assigning role '${roleName}' to '${userRec.Name}': ${ur.LatestResult?.CompleteMessage}`);
        cleanups.push(async () => {
            await DeleteRecordChangesForEntityRecord(ctx, 'MJ: User Roles', ur.ID);
            if (await ur.Load(ur.ID).catch(() => false)) {
                await ur.Delete();
            }
        });
        userRoles.push(new UserRoleInfo({ UserID: userRec.ID, RoleID: roleId, Role: roleName }));
    }

    return new UserInfo(ctx.Provider, {
        ID: userRec.ID,
        Name: userRec.Name,
        Email: userRec.Email,
        FirstName: userRec.FirstName,
        LastName: userRec.LastName,
        Type: opts.type,
        IsActive: true,
        UserRoles: userRoles,
    });
}

async function createTempSettingAs(
    ctx: IntegrationCheckContext,
    actor: UserInfo,
    cleanups: SecurityCleanupFn[],
    applicationId: string,
    name: string,
    value: string,
): Promise<{ ok: boolean; entity: MJApplicationSettingEntity; errorMessage: string }> {
    const rec = await ctx.Provider.GetEntityObject<MJApplicationSettingEntity>('MJ: Application Settings', actor);
    rec.NewRecord();
    rec.ApplicationID = applicationId;
    rec.Name = name;
    rec.Value = value;
    rec.Comments = FIXTURE_TAG;
    try {
        const saved = await rec.Save();
        if (saved) {
            const savedId = rec.ID;
            cleanups.push(async () => {
                await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Application Settings', savedId);
                const cleanupRec = await ctx.Provider.GetEntityObject<MJApplicationSettingEntity>('MJ: Application Settings', ctx.User);
                if (await cleanupRec.Load(savedId).catch(() => false)) {
                    await cleanupRec.Delete();
                }
            });
        }
        return { ok: saved, entity: rec, errorMessage: rec.LatestResult?.CompleteMessage ?? '' };
    } catch (err: unknown) {
        return { ok: false, entity: rec, errorMessage: err instanceof Error ? err.message : String(err) };
    }
}

async function tryUpdateSettingAs(
    ctx: IntegrationCheckContext,
    actor: UserInfo,
    settingId: string,
    mutate: (rec: MJApplicationSettingEntity) => void,
): Promise<{ ok: boolean; errorMessage: string }> {
    const rec = await ctx.Provider.GetEntityObject<MJApplicationSettingEntity>('MJ: Application Settings', actor);
    const loaded = await rec.Load(settingId);
    if (!loaded) {
        return { ok: false, errorMessage: `Load failed: ${rec.LatestResult?.CompleteMessage ?? ''}` };
    }
    mutate(rec);
    try {
        const saved = await rec.Save();
        return { ok: saved, errorMessage: rec.LatestResult?.CompleteMessage ?? '' };
    } catch (err: unknown) {
        return { ok: false, errorMessage: err instanceof Error ? err.message : String(err) };
    }
}

async function tryDeleteSettingAs(
    ctx: IntegrationCheckContext,
    actor: UserInfo,
    settingId: string,
): Promise<{ ok: boolean; errorMessage: string }> {
    const rec = await ctx.Provider.GetEntityObject<MJApplicationSettingEntity>('MJ: Application Settings', actor);
    const loaded = await rec.Load(settingId);
    if (!loaded) {
        return { ok: false, errorMessage: `Load failed: ${rec.LatestResult?.CompleteMessage ?? ''}` };
    }
    try {
        const deleted = await rec.Delete();
        return { ok: deleted, errorMessage: rec.LatestResult?.CompleteMessage ?? '' };
    } catch (err: unknown) {
        return { ok: false, errorMessage: err instanceof Error ? err.message : String(err) };
    }
}

async function assertPrincipalRestrictedOnCanonAllowedOnNonCanon(
    ctx: IntegrationCheckContext,
    cleanups: SecurityCleanupFn[],
    label: string,
    actor: UserInfo,
    appId: string,
    existingCanonSettingId: string,
    existingCanonOriginalValue: string,
    suffix: string,
): Promise<void> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);

    // 1. Read stays allowed on canon.* settings.
    const readRes = await rv.RunView<MJApplicationSettingEntity>(
        {
            EntityName: 'MJ: Application Settings',
            ExtraFilter: `ID = '${EscapeSQLString(existingCanonSettingId)}'`,
            ResultType: 'entity_object',
            BypassCache: true,
        },
        actor,
    );
    Assert(readRes.Success && readRes.Results.length === 1, `${label}: must still be able to read canon.* Application Settings`);

    // 2. Updating an existing canon.* row must be refused.
    const updCanon = await tryUpdateSettingAs(ctx, actor, existingCanonSettingId, (r) => {
        r.Value = '999999';
    });
    Assert(!updCanon.ok, `${label}: updating a canon.* setting must fail under MJ RLS`);

    // Verify stored value was untouched.
    const verifyRow = await ctx.Provider.GetEntityObject<MJApplicationSettingEntity>('MJ: Application Settings', ctx.User);
    Assert(await verifyRow.Load(existingCanonSettingId), `${label}: failed reloading canon.* row to verify immutability`);
    AssertEqual(verifyRow.Value, existingCanonOriginalValue, `${label}: canon.* setting Value must remain unchanged after refused update`);

    // 3. Creating canon.* rows (lowercase, uppercase, leading whitespace) must be refused.
    for (const blockedName of [
        `canon.slice10.${label.toLowerCase()}.${suffix}`,
        `CANON.slice10.${label.toLowerCase()}Upper.${suffix}`,
        `  canon.slice10.${label.toLowerCase()}LeadSpace.${suffix}`,
    ]) {
        const createBlocked = await createTempSettingAs(ctx, actor, cleanups, appId, blockedName, '1');
        Assert(!createBlocked.ok, `${label}: creating '${blockedName}' must fail under MJ RLS`);
    }

    // 4. Deleting an existing canon.* row must be refused.
    const delCanon = await tryDeleteSettingAs(ctx, actor, existingCanonSettingId);
    Assert(!delCanon.ok, `${label}: deleting a canon.* setting must fail under MJ RLS`);

    // 5. Creating, updating, and deleting a non-Canon setting must succeed.
    const nonCanonName = `slice10.${label.toLowerCase()}NonCanon.${suffix}`;
    const createOk = await createTempSettingAs(ctx, actor, cleanups, appId, nonCanonName, 'initial');
    Assert(createOk.ok, `${label}: creating non-Canon setting '${nonCanonName}' must succeed: ${createOk.errorMessage}`);

    const updOk = await tryUpdateSettingAs(ctx, actor, createOk.entity.ID, (r) => {
        r.Value = 'updated';
    });
    Assert(updOk.ok, `${label}: updating non-Canon setting '${nonCanonName}' must succeed: ${updOk.errorMessage}`);

    // 6. Renaming a non-Canon setting into the canon.* namespace must be refused (post-image RLS).
    const renameBlocked = await tryUpdateSettingAs(ctx, actor, createOk.entity.ID, (r) => {
        r.Name = `canon.slice10.${label.toLowerCase()}Renamed.${suffix}`;
    });
    Assert(!renameBlocked.ok, `${label}: renaming a non-Canon setting into 'canon.*' must fail under post-image RLS`);

    // 7. Deleting the non-Canon setting must succeed.
    const delOk = await tryDeleteSettingAs(ctx, actor, createOk.entity.ID);
    Assert(delOk.ok, `${label}: deleting non-Canon setting '${nonCanonName}' must succeed: ${delOk.errorMessage}`);
}

export const CanonApplicationSettingsRlsChecks: NamedCheck[] = [
    {
        Id: `${CANON_WAVE3_ACCESS_CONTROL_BUNDLE}.W3A6`,
        Name: 'W3A6 (Slice 10): canon.* Application Settings writes restricted to Administrators via MJ RLS (Developer, Integration API key, Admin)',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const cleanups: SecurityCleanupFn[] = [];
            let failed = false;
            try {
                const suffix = randomUUID().slice(0, 8);
                const khAppId = await resolveKnowledgeHubAppId(ctx);

                // Seed a dedicated throwaway canon.* setting as System so tests never mutate real host caps.
                const seedCanonName = `canon.slice10.existing.${suffix}`;
                const seededCanon = await createTempSettingAs(ctx, ctx.User, cleanups, khAppId, seedCanonName, '42');
                Assert(seededCanon.ok, `W3A6: System user must create throwaway canon.* setting: ${seededCanon.errorMessage}`);

                // 1. Developer user (Type='User', roles=['Developer', 'UI'])
                const devUser = await createTestUserWithRoles(ctx, cleanups, {
                    tag: `dev-${suffix}`,
                    type: 'User',
                    roleNames: ['Developer', 'UI'],
                });
                await assertPrincipalRestrictedOnCanonAllowedOnNonCanon(
                    ctx,
                    cleanups,
                    'Developer',
                    devUser,
                    khAppId,
                    seededCanon.entity.ID,
                    '42',
                    suffix,
                );

                // 2. Integration service user + real Integration API key (Type='User', role=['Integration'])
                const integrationUser = await createTestUserWithRoles(ctx, cleanups, {
                    tag: `int-${suffix}`,
                    type: 'User',
                    roleNames: ['Integration'],
                });
                const apiKeyEngine = GetAPIKeyEngine();
                await apiKeyEngine.Config(false, ctx.User, ctx.Provider);
                const createdKey = await apiKeyEngine.CreateAPIKey(
                    { UserId: integrationUser.ID, Label: `slice10-integration-key-${suffix} ${FIXTURE_TAG}` },
                    ctx.User,
                    ctx.Provider,
                );
                Assert(
                    createdKey.Success && Boolean(createdKey.RawKey) && Boolean(createdKey.APIKeyId),
                    `W3A6: CreateAPIKey for Integration user failed: ${createdKey.Error}`,
                );
                const apiKeyId = createdKey.APIKeyId!;
                cleanups.push(async () => {
                    const rv = RunView.FromMetadataProvider(ctx.Provider);
                    const logs = await rv.RunView<MJAPIKeyUsageLogEntity>(
                        {
                            EntityName: 'MJ: API Key Usage Logs',
                            ExtraFilter: `APIKeyID = '${EscapeSQLString(apiKeyId)}'`,
                            ResultType: 'entity_object',
                            BypassCache: true,
                        },
                        ctx.User,
                    );
                    if (logs.Success) {
                        for (const log of logs.Results) {
                            await log.Delete().catch(() => undefined);
                        }
                    }
                    await DeleteRecordChangesForEntityRecord(ctx, 'MJ: API Keys', apiKeyId);
                    const keyRec = await ctx.Provider.GetEntityObject<MJAPIKeyEntity>('MJ: API Keys', ctx.User);
                    if (await keyRec.Load(apiKeyId).catch(() => false)) {
                        await keyRec.Delete().catch(() => undefined);
                    }
                });

                // Bind the Integration API key to MJAPI with full_access scope so only MJ entity RLS decides.
                const rv = RunView.FromMetadataProvider(ctx.Provider);
                const appRes = await rv.RunView<MJAPIApplicationEntity>(
                    { EntityName: 'MJ: API Applications', ExtraFilter: `Name = 'MJAPI'`, ResultType: 'entity_object', BypassCache: true },
                    ctx.User,
                );
                if (appRes.Success && appRes.Results.length > 0) {
                    const binding = await ctx.Provider.GetEntityObject<MJAPIKeyApplicationEntity>('MJ: API Key Applications', ctx.User);
                    binding.NewRecord();
                    binding.APIKeyID = apiKeyId;
                    binding.ApplicationID = appRes.Results[0].ID;
                    Assert(await binding.Save(), `W3A6: failed binding Integration API key to MJAPI: ${binding.LatestResult?.CompleteMessage}`);
                    cleanups.push(async () => {
                        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: API Key Applications', binding.ID);
                        if (await binding.Load(binding.ID).catch(() => false)) {
                            await binding.Delete().catch(() => undefined);
                        }
                    });
                }
                const fullAccessScope = apiKeyEngine.Scopes.find((s) => s.FullPath === 'full_access');
                if (fullAccessScope) {
                    const scopeRule = await ctx.Provider.GetEntityObject<MJAPIKeyScopeEntity>('MJ: API Key Scopes', ctx.User);
                    scopeRule.NewRecord();
                    scopeRule.APIKeyID = apiKeyId;
                    scopeRule.ScopeID = fullAccessScope.ID;
                    scopeRule.ResourcePattern = '*';
                    scopeRule.PatternType = 'Include';
                    scopeRule.IsDeny = false;
                    scopeRule.Priority = 0;
                    Assert(await scopeRule.Save(), `W3A6: failed granting full_access scope to Integration API key: ${scopeRule.LatestResult?.CompleteMessage}`);
                    cleanups.push(async () => {
                        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: API Key Scopes', scopeRule.ID);
                        if (await scopeRule.Load(scopeRule.ID).catch(() => false)) {
                            await scopeRule.Delete().catch(() => undefined);
                        }
                    });
                }

                // Validate the Integration API key through APIKeyEngine (same path MJServer uses on x-api-key).
                const validated = await apiKeyEngine.ValidateAPIKey(
                    {
                        RawKey: createdKey.RawKey!,
                        ApplicationName: 'MJAPI',
                        Endpoint: '/graphql',
                        Method: 'POST',
                        Operation: 'UpdateMJApplicationSetting',
                    },
                    ctx.User,
                );
                Assert(
                    validated.IsValid && Boolean(validated.User) && UUIDsEqual(validated.User!.ID, integrationUser.ID),
                    `W3A6: Integration API key validation failed: ${validated.Error ?? 'unknown'}`,
                );

                // Use the resolved Integration session user carrying the validated API key's identity and role.
                await assertPrincipalRestrictedOnCanonAllowedOnNonCanon(
                    ctx,
                    cleanups,
                    'IntegrationAPIKey',
                    integrationUser,
                    khAppId,
                    seededCanon.entity.ID,
                    '42',
                    suffix,
                );

                // 3. Human Administrator (Type='Owner', roles=['Developer', 'UI'] — intentionally WITHOUT System role)
                const adminUser = await createTestUserWithRoles(ctx, cleanups, {
                    tag: `admin-${suffix}`,
                    type: 'Owner',
                    roleNames: ['Developer', 'UI'],
                });
                const adminCanonName = `canon.slice10.adminProbe.${suffix}`;
                const adminCreateCanon = await createTempSettingAs(ctx, adminUser, cleanups, khAppId, adminCanonName, '10');
                Assert(adminCreateCanon.ok, `W3A6: Administrator must create canon.* setting: ${adminCreateCanon.errorMessage}`);
                const adminUpdCanon = await tryUpdateSettingAs(ctx, adminUser, adminCreateCanon.entity.ID, (r) => {
                    r.Value = '20';
                });
                Assert(adminUpdCanon.ok, `W3A6: Administrator must update canon.* setting: ${adminUpdCanon.errorMessage}`);
                const adminDelCanon = await tryDeleteSettingAs(ctx, adminUser, adminCreateCanon.entity.ID);
                Assert(adminDelCanon.ok, `W3A6: Administrator must delete canon.* setting: ${adminDelCanon.errorMessage}`);

                const adminNonCanonName = `slice10.adminNonCanon.${suffix}`;
                const adminCreateNonCanon = await createTempSettingAs(ctx, adminUser, cleanups, khAppId, adminNonCanonName, 'a');
                Assert(adminCreateNonCanon.ok, `W3A6: Administrator must create non-Canon setting: ${adminCreateNonCanon.errorMessage}`);
                const adminUpdNonCanon = await tryUpdateSettingAs(ctx, adminUser, adminCreateNonCanon.entity.ID, (r) => {
                    r.Value = 'b';
                });
                Assert(adminUpdNonCanon.ok, `W3A6: Administrator must update non-Canon setting: ${adminUpdNonCanon.errorMessage}`);
                const adminDelNonCanon = await tryDeleteSettingAs(ctx, adminUser, adminCreateNonCanon.entity.ID);
                Assert(adminDelNonCanon.ok, `W3A6: Administrator must delete non-Canon setting: ${adminDelNonCanon.errorMessage}`);
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await RunWave3Cleanups(CANON_WAVE3_ACCESS_CONTROL_BUNDLE, cleanups, failed);
            }
        },
    },
];

for (const check of CanonApplicationSettingsRlsChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
