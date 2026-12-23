/**
 * record-name-templates.checks.ts — the 'record-name-templates' bundle (IT245, server transport
 * with live MJAPI GraphQL leg): verifies RecordNameTemplate end to end against the live database
 * and running MJAPI.
 *
 *   RNT1  RunView RecordName on MJ: Application Roles matches `<Application.Name> · <Role.Name>`
 *   RNT2  RunView on MJ: Entity Action Params exposes inlined EntityAction equal to MJ: Entity Actions RecordName
 *   RNT3  RunView RecordName on MJ: Entity Action Invocations matches nested `<Entity> · <Action> · <InvocationType>`
 *   RNT4  Server provider GetEntityRecordNames resolves a mixed batch of 3 records, 1 missing key, and 1 lowercase UUID
 *   RNT5  Restricted principals withhold RecordName / EntityAction on RunView and return partial names via API
 *   RNT6  GraphQL transport GetEntityRecordNames and restricted principal checks against MJAPI
 */
import { CompositeKey, EntityRecordNameResult, RunView } from '@memberjunction/core';
import type { EntityRecordNameInput, IMetadataProvider, RunViewParams, UserInfo } from '@memberjunction/core';
import { MJAPIKeyEntity, MJAPIKeyScopeEntity, MJAPIKeyUsageLogEntity } from '@memberjunction/core-entities';
import { GetAPIKeyEngine } from '@memberjunction/api-keys';
import { EscapeSQLString, IndexByUUID, UUIDsEqual } from '@memberjunction/global';
import { Assert, AssertEqual, IntegrationCheckRegistry, SkipCheck } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';
import { UserCache } from '@memberjunction/generic-database-provider';
import { BuildSystemKeyProvider, BuildUserKeyProviderWithRetry } from './fls-client.checks';
import type { MintedUserKeyIds } from './fls-client.checks';
import { WaitUntil } from './wait-until';

const BUNDLE = 'record-name-templates';

const SEEDED_NO_ROLES_EMAIL = 'it-rnt-no-roles@integration.test';
const SEEDED_NO_ACTIONS_EMAIL = 'it-rnt-no-actions@integration.test';
const SEED_HINT = 'pnpm mj sync push --dir=metadata-optional/integration-test';
const MISSING_RECORD_UUID = '00000000-0000-0000-0000-000000000000';

/** Max wait for MJAPI's API-key scope cache to honor a newly minted full_access key. */
const SCOPE_READY_TIMEOUT_MS = 120_000;
/** Poll interval while waiting for MJAPI to honor a newly minted API key. */
const SCOPE_READY_POLL_MS = 500;

interface SimpleNamedRow {
    ID: string;
    Name: string;
}

interface ApplicationRoleRow {
    ID: string;
    ApplicationID: string;
    RoleID: string;
    RecordName?: string | null;
}

interface EntityActionRow {
    ID: string;
    EntityID: string;
    ActionID: string;
    RecordName?: string | null;
}

interface EntityActionParamRow {
    ID: string;
    EntityActionID: string;
    EntityAction?: string | null;
    ValueType?: string;
}

interface EntityActionInvocationRow {
    ID: string;
    EntityActionID: string;
    EntityAction?: string | null;
    InvocationTypeID: string;
    RecordName?: string | null;
}

interface LookupBatchFixture {
    Inputs: EntityRecordNameInput[];
    ExpectedThreeNames: [string, string, string];
    ExpectedLowercaseName: string;
    SampleAppRoleID: string;
    SampleAppName: string;
}

const mintedKeyState: MintedUserKeyIds = {
    CreatedKeyIds: [],
    CreatedScopeRuleIds: [],
};

// ─────────────────────────────────────────────────────────────────── helpers

/** Joins non-empty parts using `separator`, matching D-7 empty-part dropping. */
function composeTemplateParts(parts: readonly (string | null | undefined)[], separator: string): string {
    const cleaned = parts
        .map((p) => (p ?? '').trim())
        .filter((p) => p.length > 0);
    return cleaned.join(separator);
}

/** Runs a fresh simple RunView through `provider`. */
async function querySimple<T>(
    provider: IMetadataProvider,
    params: RunViewParams,
    user?: UserInfo
): Promise<T[]> {
    const res = await RunView.FromMetadataProvider(provider).RunView<T>(params, user);
    Assert(res.Success, `RunView on '${params.EntityName}' failed: ${res.ErrorMessage ?? 'unknown error'}`);
    return res.Results ?? [];
}

/** Loads a lookup map of `ID -> Name` for a named entity. */
async function loadNameMap(provider: IMetadataProvider, entityName: string, user?: UserInfo): Promise<ReturnType<typeof IndexByUUID<SimpleNamedRow>>> {
    const rows = await querySimple<SimpleNamedRow>(
        provider,
        { EntityName: entityName, Fields: ['ID', 'Name'], ResultType: 'simple', BypassCache: true },
        user
    );
    Assert(rows.length > 0, `expected at least one '${entityName}' row in database`);
    return IndexByUUID(rows);
}

/** Looks up a seeded restricted user from UserCache, failing loudly if optional test metadata was not pushed. */
function requireSeededUser(email: string): UserInfo {
    const user = UserCache.Instance.Users.find((u) => u.Email?.toLowerCase() === email.toLowerCase());
    Assert(user != null, `seeded test user '${email}' not found in UserCache — run \`${SEED_HINT}\``);
    return user!;
}

/** Asserts that a RunView predicate referencing a withheld column fails before returning rows. */
async function assertRunViewRejected(provider: IMetadataProvider, params: RunViewParams, user: UserInfo, label: string): Promise<void> {
    let succeeded = false;
    try {
        const res = await RunView.FromMetadataProvider(provider).RunView(params, user);
        succeeded = res.Success;
    } catch {
        succeeded = false;
    }
    Assert(!succeeded, `${label}: expected RunView predicate on withheld column to be rejected`);
}

/** Builds the shared 5-item lookup batch used by both RNT4 (server) and RNT6 (GraphQL). */
async function buildLookupBatchFixture(ctx: IntegrationCheckContext): Promise<LookupBatchFixture> {
    const apps = await loadNameMap(ctx.Provider, 'MJ: Applications', ctx.User);
    const roles = await loadNameMap(ctx.Provider, 'MJ: Roles', ctx.User);
    const entities = await loadNameMap(ctx.Provider, 'MJ: Entities', ctx.User);
    const actions = await loadNameMap(ctx.Provider, 'MJ: Actions', ctx.User);
    const invTypes = await loadNameMap(ctx.Provider, 'MJ: Entity Action Invocation Types', ctx.User);

    const appRoles = await querySimple<ApplicationRoleRow>(
        ctx.Provider,
        { EntityName: 'MJ: Application Roles', Fields: ['ID', 'ApplicationID', 'RoleID', 'RecordName'], MaxRows: 5, ResultType: 'simple', BypassCache: true },
        ctx.User
    );
    const entityActions = await querySimple<EntityActionRow>(
        ctx.Provider,
        { EntityName: 'MJ: Entity Actions', Fields: ['ID', 'EntityID', 'ActionID', 'RecordName'], MaxRows: 2, ResultType: 'simple', BypassCache: true },
        ctx.User
    );
    const invocations = await querySimple<EntityActionInvocationRow>(
        ctx.Provider,
        { EntityName: 'MJ: Entity Action Invocations', Fields: ['ID', 'EntityActionID', 'InvocationTypeID', 'RecordName'], MaxRows: 2, ResultType: 'simple', BypassCache: true },
        ctx.User
    );

    Assert(appRoles.length >= 1, 'expected at least one MJ: Application Roles row');
    Assert(entityActions.length >= 1, 'expected at least one MJ: Entity Actions row');
    Assert(invocations.length >= 1, 'expected at least one MJ: Entity Action Invocations row');

    const ar0 = appRoles[0];
    const arLower = appRoles.length > 1 ? appRoles[1] : appRoles[0];
    const ea0 = entityActions[0];
    const inv0 = invocations[0];

    const appName0 = apps.Get(ar0.ApplicationID)?.Name;
    const expectedAr0 = composeTemplateParts([appName0, roles.Get(ar0.RoleID)?.Name], ' · ');
    const expectedArLower = composeTemplateParts([apps.Get(arLower.ApplicationID)?.Name, roles.Get(arLower.RoleID)?.Name], ' · ');
    const expectedEa0 = composeTemplateParts([entities.Get(ea0.EntityID)?.Name, actions.Get(ea0.ActionID)?.Name], ' · ');

    const eaMap = IndexByUUID(
        await querySimple<EntityActionRow>(
            ctx.Provider,
            { EntityName: 'MJ: Entity Actions', Fields: ['ID', 'EntityID', 'ActionID', 'RecordName'], ResultType: 'simple', BypassCache: true },
            ctx.User
        )
    );
    const invEa = eaMap.Get(inv0.EntityActionID);
    Assert(invEa != null, `referenced MJ: Entity Actions row ${inv0.EntityActionID} must exist`);
    const expectedInvEa = composeTemplateParts([entities.Get(invEa!.EntityID)?.Name, actions.Get(invEa!.ActionID)?.Name], ' · ');
    const expectedInv0 = composeTemplateParts([expectedInvEa, invTypes.Get(inv0.InvocationTypeID)?.Name], ' · ');

    const inputs: EntityRecordNameInput[] = [
        { EntityName: 'MJ: Application Roles', CompositeKey: CompositeKey.FromID(ar0.ID) },
        { EntityName: 'MJ: Entity Actions', CompositeKey: CompositeKey.FromID(ea0.ID) },
        { EntityName: 'MJ: Entity Action Invocations', CompositeKey: CompositeKey.FromID(inv0.ID) },
        { EntityName: 'MJ: Application Roles', CompositeKey: CompositeKey.FromID(MISSING_RECORD_UUID) },
        { EntityName: 'MJ: Application Roles', CompositeKey: CompositeKey.FromID(arLower.ID.toLowerCase()) },
    ];

    Assert(appName0 != null && appName0.trim().length > 0, 'sample MJ: Application Roles row must have an Application Name');
    return {
        Inputs: inputs,
        ExpectedThreeNames: [expectedAr0, expectedEa0, expectedInv0],
        ExpectedLowercaseName: expectedArLower,
        SampleAppRoleID: ar0.ID,
        SampleAppName: appName0!,
    };
}

/** Verifies the 5-item GetEntityRecordNames batch contract (3 matches, 1 non-failure miss, 1 lowercase UUID). */
function assertBatchLookupResults(
    results: readonly EntityRecordNameResult[],
    fixture: LookupBatchFixture,
    transportLabel: string
): void {
    AssertEqual(results.length, 5, `${transportLabel}: expected 5 results for 5 inputs`);

    for (let i = 0; i < 3; i++) {
        const res = results[i];
        Assert(res.Success === true, `${transportLabel}: input[${i}] (${fixture.Inputs[i].EntityName}) should succeed, got Status='${res.Status}'`);
        Assert(!EntityRecordNameResult.IsLookupFailure(res), `${transportLabel}: input[${i}] IsLookupFailure must be false`);
        AssertEqual(res.RecordName, fixture.ExpectedThreeNames[i], `${transportLabel}: input[${i}] RecordName mismatch`);
    }

    const missing = results[3];
    Assert(missing.Success === false, `${transportLabel}: missing key must return Success=false`);
    Assert(missing.Status !== 'Success', `${transportLabel}: missing key must have non-success Status`);
    Assert(
        !EntityRecordNameResult.IsLookupFailure(missing),
        `${transportLabel}: missing key must not report IsLookupFailure (got Status='${missing.Status}')`
    );

    const lower = results[4];
    Assert(lower.Success === true, `${transportLabel}: lowercase UUID input must resolve, got Status='${lower.Status}'`);
    Assert(!EntityRecordNameResult.IsLookupFailure(lower), `${transportLabel}: lowercase UUID IsLookupFailure must be false`);
    AssertEqual(lower.RecordName, fixture.ExpectedLowercaseName, `${transportLabel}: lowercase UUID RecordName mismatch`);
}

/** Mints a full_access API key through `wire` so MJAPI recognizes the key immediately. */
async function mintUserKeyOverWire(ctx: IntegrationCheckContext, wire: IMetadataProvider, userId: string, label: string): Promise<string> {
    const engine = GetAPIKeyEngine();
    const created = await engine.CreateAPIKey({ UserId: userId, Label: label }, ctx.User, wire);
    Assert(created.Success && !!created.RawKey && !!created.APIKeyId, `CreateAPIKey('${label}') failed: ${created.Error ?? 'no key returned'}`);
    mintedKeyState.CreatedKeyIds.push(created.APIKeyId!);

    const scopes = await querySimple<{ ID: string }>(
        ctx.Provider,
        { EntityName: 'MJ: API Scopes', ExtraFilter: `FullPath = 'full_access'`, Fields: ['ID'], ResultType: 'simple' },
        ctx.User
    );
    Assert(scopes.length === 1, "seeded 'full_access' API scope not found");

    const rule = await wire.GetEntityObject<MJAPIKeyScopeEntity>('MJ: API Key Scopes', wire.CurrentUser);
    rule.NewRecord();
    rule.APIKeyID = created.APIKeyId!;
    rule.ScopeID = scopes[0].ID;
    rule.ResourcePattern = '*';
    rule.PatternType = 'Include';
    rule.IsDeny = false;
    rule.Priority = 0;
    Assert(await rule.Save(), `saving API key scope for '${label}' failed: ${rule.LatestResult?.CompleteMessage ?? 'Save() returned false'}`);
    mintedKeyState.CreatedScopeRuleIds.push(rule.ID);

    return created.RawKey!;
}

/** Waits until MJAPI's scope cache honors the freshly minted key for `entityName`. */
async function waitForScopeHonored(provider: IMetadataProvider, entityName: string, label: string): Promise<void> {
    await WaitUntil(
        async () => {
            const res = await RunView.FromMetadataProvider(provider).RunView<{ ID: string }>({
                EntityName: entityName,
                Fields: ['ID'],
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            });
            return res.Success;
        },
        `${label} API key scope honored`,
        { TimeoutMs: SCOPE_READY_TIMEOUT_MS, PollMs: SCOPE_READY_POLL_MS, StableReads: 1, StableForMs: 0 }
    );
}

/** Best-effort removal of minted API keys, scope rules, and usage logs. */
async function cleanupMintedKeys(ctx: IntegrationCheckContext): Promise<void> {
    for (const ruleId of mintedKeyState.CreatedScopeRuleIds.splice(0)) {
        await ctx.Provider.GetEntityObject<MJAPIKeyScopeEntity>('MJ: API Key Scopes', ctx.User)
            .then(async (rule) => {
                if (await rule.Load(ruleId)) {
                    await rule.Delete();
                }
            })
            .catch(() => undefined);
    }
    for (const keyId of mintedKeyState.CreatedKeyIds.splice(0)) {
        const logs = await RunView.FromMetadataProvider(ctx.Provider)
            .RunView<MJAPIKeyUsageLogEntity>(
                { EntityName: 'MJ: API Key Usage Logs', ExtraFilter: `APIKeyID = '${EscapeSQLString(keyId)}'`, ResultType: 'entity_object' },
                ctx.User
            )
            .catch(() => ({ Success: false, Results: [] as MJAPIKeyUsageLogEntity[] }));
        if (logs.Success) {
            for (const log of logs.Results) {
                await log.Delete().catch(() => undefined);
            }
        }
        await ctx.Provider.GetEntityObject<MJAPIKeyEntity>('MJ: API Keys', ctx.User)
            .then(async (key) => {
                if (await key.Load(keyId)) {
                    await key.Delete();
                }
            })
            .catch(() => undefined);
    }
}

IntegrationCheckRegistry.Instance.RegisterLifecycle(BUNDLE, {
    Setup: async () => {
        mintedKeyState.CreatedKeyIds.length = 0;
        mintedKeyState.CreatedScopeRuleIds.length = 0;
    },
    Teardown: async (ctx) => {
        await cleanupMintedKeys(ctx);
    },
});

// ─────────────────────────────────────────────────────────────────── checks

/** RNT1: RunView on MJ: Application Roles returns RecordName = "<Application.Name> · <Role.Name>" for every row. */
export async function CheckRnt1ApplicationRolesRunView(ctx: IntegrationCheckContext): Promise<void> {
    const apps = await loadNameMap(ctx.Provider, 'MJ: Applications', ctx.User);
    const roles = await loadNameMap(ctx.Provider, 'MJ: Roles', ctx.User);
    const rows = await querySimple<ApplicationRoleRow>(
        ctx.Provider,
        { EntityName: 'MJ: Application Roles', Fields: ['ID', 'ApplicationID', 'RoleID', 'RecordName'], ResultType: 'simple', BypassCache: true },
        ctx.User
    );
    Assert(rows.length > 0, 'RNT1: expected at least one MJ: Application Roles row');

    for (const row of rows) {
        const appName = apps.Get(row.ApplicationID)?.Name;
        const roleName = roles.Get(row.RoleID)?.Name;
        Assert(appName != null && roleName != null, `RNT1: missing Application/Role for ApplicationRole ${row.ID}`);
        const expected = composeTemplateParts([appName, roleName], ' · ');
        AssertEqual(row.RecordName, expected, `RNT1: MJ: Application Roles (${row.ID}) RecordName mismatch`);
    }
}

/** RNT2: Referrer FK name column EntityAction on MJ: Entity Action Params equals referenced MJ: Entity Actions RecordName. */
export async function CheckRnt2EntityActionParamsInlinedFKName(ctx: IntegrationCheckContext): Promise<void> {
    const entities = await loadNameMap(ctx.Provider, 'MJ: Entities', ctx.User);
    const actions = await loadNameMap(ctx.Provider, 'MJ: Actions', ctx.User);
    const entityActions = IndexByUUID(
        await querySimple<EntityActionRow>(
            ctx.Provider,
            { EntityName: 'MJ: Entity Actions', Fields: ['ID', 'EntityID', 'ActionID', 'RecordName'], ResultType: 'simple', BypassCache: true },
            ctx.User
        )
    );
    const params = await querySimple<EntityActionParamRow>(
        ctx.Provider,
        { EntityName: 'MJ: Entity Action Params', Fields: ['ID', 'EntityActionID', 'EntityAction'], ResultType: 'simple', BypassCache: true },
        ctx.User
    );
    Assert(params.length > 0, 'RNT2: expected at least one MJ: Entity Action Params row');

    for (const param of params) {
        const ea = entityActions.Get(param.EntityActionID);
        Assert(ea != null, `RNT2: referenced MJ: Entity Actions row ${param.EntityActionID} not found`);
        const expectedEaName = composeTemplateParts([entities.Get(ea!.EntityID)?.Name, actions.Get(ea!.ActionID)?.Name], ' · ');
        AssertEqual(ea!.RecordName, expectedEaName, `RNT2: MJ: Entity Actions (${ea!.ID}) RecordName mismatch`);
        AssertEqual(param.EntityAction, ea!.RecordName, `RNT2: MJ: Entity Action Params (${param.ID}) EntityAction mismatch`);
    }
}

/** RNT3: Nested template MJ: Entity Action Invocations RecordName equals `<Entity.Name> · <Action.Name> · <InvocationType.Name>`. */
export async function CheckRnt3EntityActionInvocationsNestedName(ctx: IntegrationCheckContext): Promise<void> {
    const invEntity = ctx.Provider.EntityByName('MJ: Entity Action Invocations');
    Assert(invEntity != null, 'RNT3: MJ: Entity Action Invocations metadata missing');
    AssertEqual(invEntity!.NameField?.Name, 'RecordName', 'RNT3: MJ: Entity Action Invocations NameField must be pinned to RecordName');

    const entities = await loadNameMap(ctx.Provider, 'MJ: Entities', ctx.User);
    const actions = await loadNameMap(ctx.Provider, 'MJ: Actions', ctx.User);
    const invTypes = await loadNameMap(ctx.Provider, 'MJ: Entity Action Invocation Types', ctx.User);
    const entityActions = IndexByUUID(
        await querySimple<EntityActionRow>(
            ctx.Provider,
            { EntityName: 'MJ: Entity Actions', Fields: ['ID', 'EntityID', 'ActionID', 'RecordName'], ResultType: 'simple', BypassCache: true },
            ctx.User
        )
    );
    const invocations = await querySimple<EntityActionInvocationRow>(
        ctx.Provider,
        {
            EntityName: 'MJ: Entity Action Invocations',
            Fields: ['ID', 'EntityActionID', 'EntityAction', 'InvocationTypeID', 'RecordName'],
            ResultType: 'simple',
            BypassCache: true,
        },
        ctx.User
    );
    Assert(invocations.length > 0, 'RNT3: expected at least one MJ: Entity Action Invocations row');

    for (const inv of invocations) {
        const ea = entityActions.Get(inv.EntityActionID);
        const invTypeName = invTypes.Get(inv.InvocationTypeID)?.Name;
        Assert(ea != null && invTypeName != null, `RNT3: missing EntityAction/InvocationType for invocation ${inv.ID}`);
        const expectedEaName = composeTemplateParts([entities.Get(ea!.EntityID)?.Name, actions.Get(ea!.ActionID)?.Name], ' · ');
        const expectedInvName = composeTemplateParts([expectedEaName, invTypeName], ' · ');
        AssertEqual(inv.EntityAction, expectedEaName, `RNT3: MJ: Entity Action Invocations (${inv.ID}) EntityAction mismatch`);
        AssertEqual(inv.RecordName, expectedInvName, `RNT3: MJ: Entity Action Invocations (${inv.ID}) nested RecordName mismatch`);
    }
}

/** RNT4: Server provider GetEntityRecordNames answers 3 hits, 1 non-failure missing key, and 1 lowercase UUID in one batch. */
export async function CheckRnt4ServerGetEntityRecordNamesBatch(ctx: IntegrationCheckContext): Promise<void> {
    const fixture = await buildLookupBatchFixture(ctx);
    const results = await ctx.Provider.GetEntityRecordNames(fixture.Inputs, ctx.User);
    assertBatchLookupResults(results, fixture, 'RNT4 (server)');
}

/**
 * RNT5: Restricted principals under D-11 / D-12:
 * - Principal unable to read MJ: Roles: RunView withholds RecordName on MJ: Application Roles, while
 *   GetEntityRecordNames returns only the application part.
 * - Principal unable to read MJ: Actions: RunView withholds EntityAction on MJ: Entity Action Params.
 */
export async function CheckRnt5RestrictedPrincipalsWithholdingAndPartialNames(ctx: IntegrationCheckContext): Promise<void> {
    const noRolesUser = requireSeededUser(SEEDED_NO_ROLES_EMAIL);
    const noActionsUser = requireSeededUser(SEEDED_NO_ACTIONS_EMAIL);

    const rolesEntity = ctx.Provider.EntityByName('MJ: Roles');
    const actionsEntity = ctx.Provider.EntityByName('MJ: Actions');
    Assert(rolesEntity != null && actionsEntity != null, 'RNT5: MJ: Roles and MJ: Actions metadata must exist');
    Assert(!rolesEntity!.GetUserPermisions(noRolesUser).CanRead, 'RNT5: noRolesUser must lack Read on MJ: Roles');
    Assert(!actionsEntity!.GetUserPermisions(noActionsUser).CanRead, 'RNT5: noActionsUser must lack Read on MJ: Actions');

    const appRoleRows = await querySimple<ApplicationRoleRow>(
        ctx.Provider,
        { EntityName: 'MJ: Application Roles', Fields: ['ID', 'ApplicationID', 'RoleID', 'RecordName'], ResultType: 'simple', BypassCache: true },
        noRolesUser
    );
    Assert(appRoleRows.length > 0, 'RNT5: noRolesUser must still read MJ: Application Roles rows');
    for (const row of appRoleRows) {
        Assert(!('RecordName' in row), `RNT5: RecordName must be withheld from noRolesUser on MJ: Application Roles (${row.ID})`);
        Assert('ID' in row && 'ApplicationID' in row && 'RoleID' in row, 'RNT5: allowed columns must remain present on MJ: Application Roles');
    }

    await assertRunViewRejected(
        ctx.Provider,
        { EntityName: 'MJ: Application Roles', ExtraFilter: "RecordName LIKE '%'", ResultType: 'simple', BypassCache: true },
        noRolesUser,
        'RNT5 (MJ: Application Roles ExtraFilter on RecordName)'
    );

    const apps = await loadNameMap(ctx.Provider, 'MJ: Applications', ctx.User);
    const targetAppRole = appRoleRows[0];
    const expectedAppOnly = apps.Get(targetAppRole.ApplicationID)?.Name?.trim();
    Assert(!!expectedAppOnly, 'RNT5: target MJ: Application Roles row must resolve an Application Name');

    const [partialResult] = await ctx.Provider.GetEntityRecordNames(
        [{ EntityName: 'MJ: Application Roles', CompositeKey: CompositeKey.FromID(targetAppRole.ID) }],
        noRolesUser
    );
    Assert(partialResult.Success === true, `RNT5: GetEntityRecordNames for noRolesUser should return partial name, got Status='${partialResult.Status}'`);
    AssertEqual(partialResult.RecordName, expectedAppOnly, 'RNT5: GetEntityRecordNames must return ONLY the application part when MJ: Roles is unreadable');

    const paramRows = await querySimple<EntityActionParamRow>(
        ctx.Provider,
        { EntityName: 'MJ: Entity Action Params', Fields: ['ID', 'EntityActionID', 'EntityAction', 'ValueType'], ResultType: 'simple', BypassCache: true },
        noActionsUser
    );
    Assert(paramRows.length > 0, 'RNT5: noActionsUser must still read MJ: Entity Action Params rows');
    for (const row of paramRows) {
        Assert(!('EntityAction' in row), `RNT5: EntityAction must be withheld from noActionsUser on MJ: Entity Action Params (${row.ID})`);
        Assert('ID' in row && 'EntityActionID' in row && 'ValueType' in row, 'RNT5: allowed columns must remain present on MJ: Entity Action Params');
    }

    await assertRunViewRejected(
        ctx.Provider,
        { EntityName: 'MJ: Entity Action Params', ExtraFilter: "EntityAction LIKE '%'", ResultType: 'simple', BypassCache: true },
        noActionsUser,
        'RNT5 (MJ: Entity Action Params ExtraFilter on EntityAction)'
    );
}

/** RNT6: GraphQL transport exercises GetEntityRecordNames (same 5-item batch) and restricted principal checks against MJAPI. */
export async function CheckRnt6GraphQLTransportLookupsAndRestrictedPrincipal(ctx: IntegrationCheckContext): Promise<void> {
    let wireSystem: IMetadataProvider;
    try {
        wireSystem = await BuildSystemKeyProvider();
    } catch (e) {
        SkipCheck(`RNT6: needs MJAPI running and MJ_API_KEY set: ${e instanceof Error ? e.message : String(e)}`);
    }

    const fixture = await buildLookupBatchFixture(ctx);
    const systemResults = await wireSystem!.GetEntityRecordNames(fixture.Inputs, undefined, true);
    assertBatchLookupResults(systemResults, fixture, 'RNT6 (GraphQL system)');

    const noRolesUser = requireSeededUser(SEEDED_NO_ROLES_EMAIL);
    const noActionsUser = requireSeededUser(SEEDED_NO_ACTIONS_EMAIL);

    const noRolesKey = await mintUserKeyOverWire(ctx, wireSystem!, noRolesUser.ID, 'IT245 RNT no-roles reader (mj-integration-test)');
    const noActionsKey = await mintUserKeyOverWire(ctx, wireSystem!, noActionsUser.ID, 'IT245 RNT no-actions reader (mj-integration-test)');

    const wireNoRoles = await BuildUserKeyProviderWithRetry(noRolesKey);
    const wireNoActions = await BuildUserKeyProviderWithRetry(noActionsKey);
    await waitForScopeHonored(wireNoRoles, 'MJ: Application Roles', 'RNT6 noRolesUser');
    await waitForScopeHonored(wireNoActions, 'MJ: Entity Action Params', 'RNT6 noActionsUser');

    // Restricted GetEntityRecordNames over GraphQL returns only the application part.
    const [wirePartial] = await wireNoRoles.GetEntityRecordNames(
        [{ EntityName: 'MJ: Application Roles', CompositeKey: CompositeKey.FromID(fixture.SampleAppRoleID) }],
        undefined,
        true
    );
    Assert(wirePartial.Success === true, `RNT6: GraphQL GetEntityRecordNames for noRolesUser failed: Status='${wirePartial.Status}'`);
    Assert(!EntityRecordNameResult.IsLookupFailure(wirePartial), 'RNT6: GraphQL restricted GetEntityRecordNames IsLookupFailure must be false');
    AssertEqual(wirePartial.RecordName, fixture.SampleAppName, 'RNT6: GraphQL GetEntityRecordNames must return ONLY the application part');

    // Restricted RunView over GraphQL withholds RecordName on MJ: Application Roles.
    const wireAppRoles = await querySimple<ApplicationRoleRow>(
        wireNoRoles,
        { EntityName: 'MJ: Application Roles', Fields: ['ID', 'ApplicationID', 'RoleID', 'RecordName'], ResultType: 'simple', BypassCache: true }
    );
    Assert(wireAppRoles.length > 0, 'RNT6: wireNoRoles must read MJ: Application Roles rows');
    Assert(
        wireAppRoles.some((row) => UUIDsEqual(row.ID, fixture.SampleAppRoleID)),
        `RNT6: wireNoRoles RunView must include sample MJ: Application Roles row ${fixture.SampleAppRoleID}`
    );
    for (const row of wireAppRoles) {
        Assert(!('RecordName' in row), `RNT6: GraphQL RunView must withhold RecordName from noRolesUser (${row.ID})`);
    }

    // Restricted RunView over GraphQL withholds EntityAction on MJ: Entity Action Params.
    const wireParams = await querySimple<EntityActionParamRow>(
        wireNoActions,
        { EntityName: 'MJ: Entity Action Params', Fields: ['ID', 'EntityActionID', 'EntityAction', 'ValueType'], ResultType: 'simple', BypassCache: true }
    );
    Assert(wireParams.length > 0, 'RNT6: wireNoActions must read MJ: Entity Action Params rows');
    for (const row of wireParams) {
        Assert(!('EntityAction' in row), `RNT6: GraphQL RunView must withhold EntityAction from noActionsUser (${row.ID})`);
    }
}

export const RecordNameTemplatesChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.RNT1`,
        Name: 'RNT1: RunView RecordName on MJ: Application Roles matches "<Application.Name> · <Role.Name>"',
        Fn: CheckRnt1ApplicationRolesRunView,
    },
    {
        Id: `${BUNDLE}.RNT2`,
        Name: 'RNT2: RunView on MJ: Entity Action Params exposes inlined EntityAction equal to MJ: Entity Actions RecordName',
        Fn: CheckRnt2EntityActionParamsInlinedFKName,
    },
    {
        Id: `${BUNDLE}.RNT3`,
        Name: 'RNT3: RunView RecordName on MJ: Entity Action Invocations matches nested composition',
        Fn: CheckRnt3EntityActionInvocationsNestedName,
    },
    {
        Id: `${BUNDLE}.RNT4`,
        Name: 'RNT4: Server GetEntityRecordNames resolves 3 records, missing key, and lowercase UUID',
        Fn: CheckRnt4ServerGetEntityRecordNamesBatch,
    },
    {
        Id: `${BUNDLE}.RNT5`,
        Name: 'RNT5: Restricted principals withhold template columns on RunView and return partial names via API',
        Fn: CheckRnt5RestrictedPrincipalsWithholdingAndPartialNames,
    },
    {
        Id: `${BUNDLE}.RNT6`,
        Name: 'RNT6: GraphQL transport GetEntityRecordNames and restricted principal over the wire',
        Fn: CheckRnt6GraphQLTransportLookupsAndRestrictedPrincipal,
    },
];

for (const check of RecordNameTemplatesChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
