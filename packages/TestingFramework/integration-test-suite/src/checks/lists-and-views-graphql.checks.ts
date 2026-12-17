/**
 * lists-and-views-graphql.checks.ts — the 'lists-and-views-graphql' bundle (LVG1–LVG6, IT238):
 * Client-first GraphQL full-stack integration suite for MemberJunction Lists & User Views.
 *
 * Exercises the REAL MJAPI GraphQL wire (`GraphQLDataProvider` + `BaseEntity` + `RunView` +
 * `GraphQLListsClient` / `ListOperationsResolver` + `UserViewEngine` + per-user API-key RLS):
 *   - LVG1: Multi-entity User Views CRUD (`MJ: AI Models`, `MJ: AI Agents`, `MJ: Users`),
 *           GraphQL `RunView({ ViewID, ExtraFilter })` additive ANDing, and `UserViewEngine` cache coherence.
 *   - LVG2: `MJ: List Categories` & `MJ: Lists` full CRUD across multiple entities over GraphQL.
 *   - LVG3: Arbitrary row management (`MJ: List Details`) over GraphQL: single save, duplicate-add
 *           protection, bulk `AddRecordsToList` idempotency, `SetRecordStatus`, `RemoveRecordsFromList`.
 *   - LVG4: List set operations (Union, Intersection, Difference) via `GraphQLListsClient.ComposeLists`
 *           and `ApplyListDelta` (including server drop-guard refusal + confirmed apply).
 *   - LVG5: View-backed synced list materialization (`MaterializeFromView`) + `RefreshFromSource`
 *           fingerprint gate (`SOURCE_CHANGED`) + `ApproveSource` full Sync reconciliation.
 *   - LVG6: Cross-user sharing & RLS enforcement over GraphQL using a secondary `UI`-role API key:
 *           User View `UI: Own or Shared User Views` RLS isolation, `GraphQLListsClient.Share` /
 *           `ListsSharedWithMe` / `GetSharesForList` / `Unshare`, and `MJListEntityServer` owner-delete guard.
 *
 * Deterministic (no model calls), CLIENT transport, 100% self-cleaning.
 */
import {
    LogError,
    Metadata,
    RunView,
    type CompositeFilterDescriptor,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    MJListCategoryEntity,
    MJListDetailEntity,
    MJListEntity,
    MJResourcePermissionEntity,
    MJUserNotificationEntity,
    MJUserViewEntityExtended,
    ResourcePermissionEngine,
    UserViewEngine,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { GraphQLDataProvider, GraphQLListsClient } from '@memberjunction/graphql-dataprovider';
import {
    Assert,
    AssertEqual,
    IntegrationCheckRegistry,
    type IntegrationCheckContext,
    type NamedCheck,
} from '@memberjunction/testing-integration';
import {
    BuildUserKeyProviderWithRetry,
    DeleteMintedUserKeys,
    MintFullAccessUserKey,
    type MintedUserKeyIds,
} from './fls-client.checks';

const BUNDLE = 'lists-and-views-graphql';
const FIXTURE_TAG = '(mj-integration-test — safe to delete)';
const UI_READER_EMAIL = 'it-artifact-ui-reader@integration.test';

// ─── Shared Helpers ───────────────────────────────────────────────────────────

function requireGraphQLProvider(provider: IMetadataProvider): GraphQLDataProvider {
    if (provider instanceof GraphQLDataProvider) {
        return provider;
    }
    const globalProvider = Metadata.Provider; // global-provider-ok: client-transport bootstrap registers GraphQLDataProvider globally
    if (globalProvider instanceof GraphQLDataProvider) {
        return globalProvider;
    }
    throw new Error(`${BUNDLE}: requires client (GraphQL) transport against a running MJAPI`);
}

function getEntityId(provider: IMetadataProvider, entityName: string): string {
    const entity = provider.EntityByName(entityName);
    Assert(entity != null, `${BUNDLE}: entity '${entityName}' not found in GraphQL metadata`);
    return entity!.ID;
}

function assertUuidSetEquals(actual: readonly string[], expected: readonly string[], label: string): void {
    const got = new UUIDSet(actual);
    const want = new UUIDSet(expected);
    const allMatch = got.Size === want.Size && [...want].every((id) => got.Has(id));
    Assert(
        allMatch,
        `${label}: expected ${want.Size} ID(s) [${[...want].join(', ')}], got ${got.Size} ID(s) [${[...got].join(', ')}]`,
    );
}

async function fetchListMemberRecordIds(provider: IMetadataProvider, listId: string, user?: UserInfo): Promise<string[]> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ RecordID: string }>(
        {
            EntityName: 'MJ: List Details',
            ExtraFilter: `ListID = '${EscapeSQLString(listId)}'`,
            Fields: ['RecordID'],
            ResultType: 'simple',
            BypassCache: true,
        },
        user,
    );
    Assert(res.Success, `${BUNDLE}: failed to read list details for '${listId}': ${res.ErrorMessage}`);
    return res.Results.map((r) => r.RecordID);
}

type DeletableFixtureEntity =
    | MJListCategoryEntity
    | MJListDetailEntity
    | MJListEntity
    | MJResourcePermissionEntity
    | MJUserNotificationEntity
    | MJUserViewEntityExtended;

async function deleteEntityRecordSafe(
    provider: IMetadataProvider,
    entityName: string,
    id: string,
    user: UserInfo,
): Promise<void> {
    try {
        const entity = await provider.GetEntityObject<DeletableFixtureEntity>(entityName, user);
        if (await entity.Load(id)) {
            const deleted = await entity.Delete();
            if (!deleted) {
                LogError(`${BUNDLE} teardown: delete ${entityName} ${id} returned false: ${entity.LatestResult?.CompleteMessage ?? ''}`);
            }
        }
    } catch (err) {
        LogError(`${BUNDLE} teardown: failed to delete ${entityName} ${id}: ${err instanceof Error ? err.message : String(err)}`);
    }
}

async function deleteListWithDetailsSafe(provider: IMetadataProvider, listId: string, user: UserInfo): Promise<void> {
    try {
        const rv = RunView.FromMetadataProvider(provider);
        const details = await rv.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: List Details',
                ExtraFilter: `ListID = '${EscapeSQLString(listId)}'`,
                Fields: ['ID'],
                ResultType: 'simple',
                BypassCache: true,
            },
            user,
        );
        for (const row of details.Results ?? []) {
            await deleteEntityRecordSafe(provider, 'MJ: List Details', row.ID, user);
        }
    } catch (err) {
        LogError(`${BUNDLE} teardown: failed to enumerate details for list ${listId}: ${err instanceof Error ? err.message : String(err)}`);
    }
    await deleteEntityRecordSafe(provider, 'MJ: Lists', listId, user);
}

interface SavedViewSpec {
    Name: string;
    EntityName: string;
    FilterState: CompositeFilterDescriptor;
    SortField: string;
    Columns: string[];
    DefaultMode: 'grid' | 'cards';
    IsShared?: boolean;
}

async function createSavedUserView(
    provider: IMetadataProvider,
    user: UserInfo,
    spec: SavedViewSpec,
): Promise<MJUserViewEntityExtended> {
    const view = await provider.GetEntityObject<MJUserViewEntityExtended>('MJ: User Views', user);
    view.NewRecord();
    view.Name = `${spec.Name} ${FIXTURE_TAG}`;
    view.Description = `IT238 view on ${spec.EntityName}`;
    view.EntityID = getEntityId(provider, spec.EntityName);
    view.UserID = provider.CurrentUser?.ID ?? user.ID;
    view.IsShared = spec.IsShared ?? false;
    view.SmartFilterEnabled = false;
    view.CustomWhereClause = false;
    view.FilterState = JSON.stringify(spec.FilterState);
    view.SortState = JSON.stringify([{ field: spec.SortField, direction: 'asc' }]);
    view.GridState = JSON.stringify({
        columnSettings: spec.Columns.map((Name, idx) => ({ Name, orderIndex: idx, hidden: false })),
    });
    view.DisplayState = JSON.stringify({ defaultMode: spec.DefaultMode });
    Assert(await view.Save(), `${BUNDLE}: saving view '${spec.Name}' failed: ${view.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    return view;
}

// ─── LVG1: Multi-Entity User Views CRUD, RunView & UserViewEngine Coherence ───

async function verifyViewRunWithAdditiveExtraFilter(
    provider: IMetadataProvider,
    viewId: string,
    entityName: string,
    fields: string[],
    buildNarrowFilter: (firstRow: Record<string, unknown>) => string,
    label: string,
): Promise<void> {
    const rv = RunView.FromMetadataProvider(provider);
    const baseRes = await rv.RunView<Record<string, unknown>>({
        ViewID: viewId,
        EntityName: entityName,
        Fields: fields,
        ResultType: 'simple',
        BypassCache: true,
    });
    Assert(baseRes.Success, `${label}: RunView(ViewID) failed: ${baseRes.ErrorMessage}`);
    Assert(baseRes.Results.length > 0, `${label}: expected >= 1 row from saved view on ${entityName}`);

    const firstRow = baseRes.Results[0];
    const firstId = String(firstRow['ID'] ?? '');
    const narrowFilter = buildNarrowFilter(firstRow);
    const narrowedRes = await rv.RunView<Record<string, unknown>>({
        ViewID: viewId,
        EntityName: entityName,
        ExtraFilter: narrowFilter,
        Fields: fields,
        ResultType: 'simple',
        BypassCache: true,
    });
    Assert(narrowedRes.Success, `${label}: RunView(ViewID + ExtraFilter) failed: ${narrowedRes.ErrorMessage}`);
    AssertEqual(narrowedRes.Results.length, 1, `${label}: additive ExtraFilter must narrow to 1 matching row`);
    Assert(UUIDsEqual(String(narrowedRes.Results[0]['ID'] ?? ''), firstId), `${label}: narrowed row ID mismatch`);
}

async function checkLvg1MultiEntityViewsAndCache(ctx: IntegrationCheckContext): Promise<void> {
    const provider = requireGraphQLProvider(ctx.Provider);
    const tag = Date.now();
    const createdViewIds: string[] = [];

    try {
        const modelsView = await createSavedUserView(provider, ctx.User, {
            Name: `LVG1 Models ${tag}`,
            EntityName: 'MJ: AI Models',
            FilterState: { logic: 'and', filters: [{ field: 'IsActive', operator: 'eq', value: true }] },
            SortField: 'Name',
            Columns: ['ID', 'Name', 'AIModelType', 'IsActive'],
            DefaultMode: 'grid',
        });
        createdViewIds.push(modelsView.ID);

        const agentsView = await createSavedUserView(provider, ctx.User, {
            Name: `LVG1 Agents ${tag}`,
            EntityName: 'MJ: AI Agents',
            FilterState: { logic: 'and', filters: [{ field: 'Status', operator: 'eq', value: 'Active' }] },
            SortField: 'Name',
            Columns: ['ID', 'Name', 'Status'],
            DefaultMode: 'cards',
        });
        createdViewIds.push(agentsView.ID);

        const usersView = await createSavedUserView(provider, ctx.User, {
            Name: `LVG1 Users ${tag}`,
            EntityName: 'MJ: Users',
            FilterState: { logic: 'and', filters: [{ field: 'IsActive', operator: 'eq', value: true }] },
            SortField: 'Name',
            Columns: ['ID', 'Name', 'Email', 'IsActive'],
            DefaultMode: 'grid',
        });
        createdViewIds.push(usersView.ID);

        // Update the AI Models view over GraphQL and confirm persistence via Load
        modelsView.Description = `LVG1 updated description ${tag}`;
        modelsView.DisplayState = JSON.stringify({ defaultMode: 'cards' });
        Assert(await modelsView.Save(), `LVG1: updating AI Models view failed: ${modelsView.LatestResult?.CompleteMessage ?? ''}`);

        const reloadedModelsView = await provider.GetEntityObject<MJUserViewEntityExtended>('MJ: User Views', ctx.User);
        Assert(await reloadedModelsView.Load(modelsView.ID), 'LVG1: reloaded AI Models view did not load');
        AssertEqual(reloadedModelsView.Description, `LVG1 updated description ${tag}`, 'LVG1: updated Description persisted');
        Assert((reloadedModelsView.DisplayState ?? '').includes('cards'), 'LVG1: updated DisplayState persisted');

        // Execute all 3 views via GraphQL RunView({ ViewID, ExtraFilter }) proving additive ANDing
        await verifyViewRunWithAdditiveExtraFilter(
            provider, modelsView.ID, 'MJ: AI Models', ['ID', 'Name', 'IsActive'],
            (r) => `ID = '${EscapeSQLString(String(r['ID']))}'`, 'LVG1 AI Models',
        );
        await verifyViewRunWithAdditiveExtraFilter(
            provider, agentsView.ID, 'MJ: AI Agents', ['ID', 'Name', 'Status'],
            (r) => `ID = '${EscapeSQLString(String(r['ID']))}'`, 'LVG1 AI Agents',
        );
        await verifyViewRunWithAdditiveExtraFilter(
            provider, usersView.ID, 'MJ: Users', ['ID', 'Name', 'Email'],
            (r) => `ID = '${EscapeSQLString(String(r['ID']))}'`, 'LVG1 Users',
        );

        // Verify UserViewEngine cache coherence over GraphQL provider
        await UserViewEngine.Instance.Config(true, ctx.User, provider);
        for (const id of createdViewIds) {
            Assert(UserViewEngine.Instance.GetViewById(id) !== undefined, `LVG1: UserViewEngine missing created view ${id}`);
        }
        Assert(
            UserViewEngine.Instance.GetViewsForEntity(getEntityId(provider, 'MJ: AI Models')).some((v) => UUIDsEqual(v.ID, modelsView.ID)),
            'LVG1: UserViewEngine.GetViewsForEntity missing AI Models view',
        );

        // Delete resets the entity, so check the engine against the original saved ID.
        const usersViewId = usersView.ID;
        Assert(await usersView.Delete(), `LVG1: deleting Users view failed: ${usersView.LatestResult?.CompleteMessage ?? ''}`);
        createdViewIds.pop();
        await UserViewEngine.Instance.Config(true, ctx.User, provider);
        Assert(UserViewEngine.Instance.GetViewById(usersViewId) === undefined, 'LVG1: deleted Users view still present in UserViewEngine');
    } finally {
        for (const id of createdViewIds) {
            await deleteEntityRecordSafe(provider, 'MJ: User Views', id, ctx.User);
        }
    }
}

// ─── LVG2: Lists & Categories Full CRUD over GraphQL ──────────────────────────

async function checkLvg2ListsAndCategoriesCrud(ctx: IntegrationCheckContext): Promise<void> {
    const provider = requireGraphQLProvider(ctx.Provider);
    const rv = RunView.FromMetadataProvider(provider);
    const ownerId = provider.CurrentUser?.ID ?? ctx.User.ID;
    const tag = Date.now();
    let categoryId: string | null = null;
    const createdListIds: string[] = [];

    try {
        const category = await provider.GetEntityObject<MJListCategoryEntity>('MJ: List Categories', ctx.User);
        category.NewRecord();
        category.Name = `LVG2 Cat ${tag}`;
        category.Description = `Category fixture ${FIXTURE_TAG}`;
        category.UserID = ownerId;
        Assert(await category.Save(), `LVG2: creating List Category failed: ${category.LatestResult?.CompleteMessage ?? ''}`);
        categoryId = category.ID;

        const modelsList = await provider.GetEntityObject<MJListEntity>('MJ: Lists', ctx.User);
        modelsList.NewRecord();
        modelsList.Name = `LVG2 Models List ${tag}`;
        modelsList.Description = `Models list ${FIXTURE_TAG}`;
        modelsList.EntityID = getEntityId(provider, 'MJ: AI Models');
        modelsList.UserID = ownerId;
        modelsList.CategoryID = categoryId;
        Assert(await modelsList.Save(), `LVG2: creating Models list failed: ${modelsList.LatestResult?.CompleteMessage ?? ''}`);
        createdListIds.push(modelsList.ID);

        const agentsList = await provider.GetEntityObject<MJListEntity>('MJ: Lists', ctx.User);
        agentsList.NewRecord();
        agentsList.Name = `LVG2 Agents List ${tag}`;
        agentsList.Description = `Agents list ${FIXTURE_TAG}`;
        agentsList.EntityID = getEntityId(provider, 'MJ: AI Agents');
        agentsList.UserID = ownerId;
        agentsList.CategoryID = categoryId;
        Assert(await agentsList.Save(), `LVG2: creating Agents list failed: ${agentsList.LatestResult?.CompleteMessage ?? ''}`);
        createdListIds.push(agentsList.ID);

        // Update fields over GraphQL (Name, Description, RefreshMode, CategoryID)
        modelsList.Name = `LVG2 Models Renamed ${tag}`;
        modelsList.Description = 'Updated over GraphQL';
        modelsList.RefreshMode = 'Sync';
        Assert(await modelsList.Save(), `LVG2: updating Models list failed: ${modelsList.LatestResult?.CompleteMessage ?? ''}`);

        const verifyLists = await rv.RunView<{ ID: string; Name: string; CategoryID: string | null; RefreshMode: string }>({
            EntityName: 'MJ: Lists',
            ExtraFilter: `CategoryID = '${EscapeSQLString(categoryId)}'`,
            Fields: ['ID', 'Name', 'CategoryID', 'RefreshMode'],
            ResultType: 'simple',
            BypassCache: true,
        });
        Assert(verifyLists.Success, `LVG2: verifying lists failed: ${verifyLists.ErrorMessage}`);
        AssertEqual(verifyLists.Results.length, 2, 'LVG2: expected 2 lists linked to created category');
        const updatedRow = verifyLists.Results.find((r) => UUIDsEqual(r.ID, modelsList.ID));
        Assert(updatedRow !== undefined, 'LVG2: updated Models list not returned by RunView');
        AssertEqual(updatedRow!.Name, `LVG2 Models Renamed ${tag}`, 'LVG2: updated Name');
        AssertEqual(updatedRow!.RefreshMode, 'Sync', 'LVG2: updated RefreshMode');

        // Delete lists first, then category, and verify 0 rows remain
        Assert(await modelsList.Delete(), `LVG2: deleting Models list failed: ${modelsList.LatestResult?.CompleteMessage ?? ''}`);
        Assert(await agentsList.Delete(), `LVG2: deleting Agents list failed: ${agentsList.LatestResult?.CompleteMessage ?? ''}`);
        createdListIds.length = 0;

        Assert(await category.Delete(), `LVG2: deleting List Category failed: ${category.LatestResult?.CompleteMessage ?? ''}`);
        const deletedCatId = categoryId;
        categoryId = null;

        const postDelete = await rv.RunView<{ ID: string }>({
            EntityName: 'MJ: List Categories',
            ExtraFilter: `ID = '${EscapeSQLString(deletedCatId)}'`,
            Fields: ['ID'],
            ResultType: 'simple',
            BypassCache: true,
        });
        Assert(postDelete.Success && postDelete.Results.length === 0, 'LVG2: deleted List Category still exists');
    } finally {
        for (const id of createdListIds) {
            await deleteListWithDetailsSafe(provider, id, ctx.User);
        }
        if (categoryId) {
            await deleteEntityRecordSafe(provider, 'MJ: List Categories', categoryId, ctx.User);
        }
    }
}

// ─── LVG3: Arbitrary Row Management (MJ: List Details) over GraphQL ───────────

async function fetchSampleRecordIds(provider: IMetadataProvider, entityName: string, count: number): Promise<string[]> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ ID: string }>({
        EntityName: entityName,
        Fields: ['ID'],
        OrderBy: 'ID ASC',
        MaxRows: count,
        ResultType: 'simple',
        BypassCache: true,
    });
    Assert(res.Success, `${BUNDLE}: failed to fetch sample ${entityName} IDs: ${res.ErrorMessage}`);
    Assert(res.Results.length >= count, `${BUNDLE}: expected >= ${count} rows in ${entityName}, got ${res.Results.length}`);
    return res.Results.map((r) => r.ID);
}

async function checkLvg3ArbitraryListDetailsManagement(ctx: IntegrationCheckContext): Promise<void> {
    const provider = requireGraphQLProvider(ctx.Provider);
    const client = new GraphQLListsClient(provider);
    const rv = RunView.FromMetadataProvider(provider);
    const [r1, r2, r3, r4] = await fetchSampleRecordIds(provider, 'MJ: AI Models', 4);
    let listId: string | null = null;

    try {
        const list = await provider.GetEntityObject<MJListEntity>('MJ: Lists', ctx.User);
        list.NewRecord();
        list.Name = `LVG3 Row Mgmt ${Date.now()}`;
        list.Description = FIXTURE_TAG;
        list.EntityID = getEntityId(provider, 'MJ: AI Models');
        list.UserID = provider.CurrentUser?.ID ?? ctx.User.ID;
        Assert(await list.Save(), `LVG3: list save failed: ${list.LatestResult?.CompleteMessage ?? ''}`);
        listId = list.ID;

        // 1. Single-row add via BaseEntity.Save()
        const d1 = await provider.GetEntityObject<MJListDetailEntity>('MJ: List Details', ctx.User);
        d1.NewRecord();
        d1.ListID = listId;
        d1.RecordID = r1;
        d1.Status = 'Active';
        Assert(await d1.Save(), `LVG3: single ListDetail save failed: ${d1.LatestResult?.CompleteMessage ?? ''}`);
        assertUuidSetEquals(await fetchListMemberRecordIds(provider, listId), [r1], 'LVG3 after single add');

        // 2. Duplicate-add protection on BaseEntity.Save() must refuse inserting r1 again
        const dup = await provider.GetEntityObject<MJListDetailEntity>('MJ: List Details', ctx.User);
        dup.NewRecord();
        dup.ListID = listId;
        dup.RecordID = r1;
        dup.Status = 'Active';
        Assert(!(await dup.Save()), 'LVG3: duplicate BaseEntity.Save() of existing RecordID must be rejected');

        // 3. Bulk add via GraphQLListsClient.AddRecordsToList — skips existing r1 & deduplicates repeated r2
        const bulkAdd = await client.AddRecordsToList(listId, [r1, r2, r3, r4, r2], { Status: 'Active', SequenceFromOrder: true });
        Assert(bulkAdd.Success, `LVG3: AddRecordsToList failed: ${bulkAdd.Message}`);
        AssertEqual(bulkAdd.Counts?.Added, 3, 'LVG3: bulk add should insert only the 3 new records');
        assertUuidSetEquals(await fetchListMemberRecordIds(provider, listId), [r1, r2, r3, r4], 'LVG3 after bulk add');

        // 4. Bulk status update via GraphQLListsClient.SetRecordStatus
        const statusRes = await client.SetRecordStatus(listId, [r2], 'Complete');
        Assert(statusRes.Success, `LVG3: SetRecordStatus failed: ${statusRes.Message}`);
        AssertEqual(statusRes.Counts?.Updated, 1, 'LVG3: SetRecordStatus Updated count');
        const statusCheck = await rv.RunView<{ RecordID: string; Status: string }>({
            EntityName: 'MJ: List Details',
            ExtraFilter: `ListID = '${EscapeSQLString(listId)}' AND RecordID = '${EscapeSQLString(r2)}'`,
            Fields: ['RecordID', 'Status'],
            ResultType: 'simple',
            BypassCache: true,
        });
        Assert(statusCheck.Success && statusCheck.Results.length === 1, 'LVG3: updated detail row not found');
        AssertEqual(statusCheck.Results[0].Status, 'Complete', 'LVG3: persisted member Status');

        // 5. Remove subset via GraphQLListsClient.RemoveRecordsFromList
        const removeRes = await client.RemoveRecordsFromList(listId, [r2, r4]);
        Assert(removeRes.Success, `LVG3: RemoveRecordsFromList failed: ${removeRes.Message}`);
        AssertEqual(removeRes.Counts?.Removed, 2, 'LVG3: RemoveRecordsFromList Removed count');
        assertUuidSetEquals(await fetchListMemberRecordIds(provider, listId), [r1, r3], 'LVG3 after subset remove');
    } finally {
        if (listId) {
            await deleteListWithDetailsSafe(provider, listId, ctx.User);
        }
    }
}

// ─── LVG4: List Set Operations (Union, Intersection, Difference) over GraphQL ─

async function checkLvg4ListSetOperations(ctx: IntegrationCheckContext): Promise<void> {
    const provider = requireGraphQLProvider(ctx.Provider);
    const client = new GraphQLListsClient(provider);
    const [r1, r2, r3, r4] = await fetchSampleRecordIds(provider, 'MJ: AI Agents', 4);
    const tag = Date.now();
    const createdListIds: string[] = [];

    try {
        const resA = await client.CreateListFromRecords({
            EntityName: 'MJ: AI Agents',
            RecordIds: [r1, r2, r3],
            ListName: `LVG4 Set A ${tag}`,
            Description: FIXTURE_TAG,
        });
        Assert(resA.Success && Boolean(resA.CreatedListId), `LVG4: creating Set A failed: ${resA.Message}`);
        const listAId = resA.CreatedListId!;
        createdListIds.push(listAId);

        const resB = await client.CreateListFromRecords({
            EntityName: 'MJ: AI Agents',
            RecordIds: [r2, r3, r4],
            ListName: `LVG4 Set B ${tag}`,
            Description: FIXTURE_TAG,
        });
        Assert(resB.Success && Boolean(resB.CreatedListId), `LVG4: creating Set B failed: ${resB.Message}`);
        const listBId = resB.CreatedListId!;
        createdListIds.push(listBId);

        const resTarget = await client.CreateListFromRecords({
            EntityName: 'MJ: AI Agents',
            RecordIds: [],
            ListName: `LVG4 Set Target ${tag}`,
            Description: FIXTURE_TAG,
        });
        Assert(resTarget.Success && Boolean(resTarget.CreatedListId), `LVG4: creating Target list failed: ${resTarget.Message}`);
        const targetId = resTarget.CreatedListId!;
        createdListIds.push(targetId);

        const inputs = [
            { kind: 'list' as const, listId: listAId },
            { kind: 'list' as const, listId: listBId },
        ];
        const target = { kind: 'list' as const, listId: targetId };

        // 1. Union: A ∪ B = {r1, r2, r3, r4}
        const unionDelta = await client.ComposeLists({ Op: 'union', Inputs: inputs, Target: target });
        Assert(unionDelta.DeltaToken.length > 0, 'LVG4: Union ComposeLists must return a signed DeltaToken');
        assertUuidSetEquals(unionDelta.ToAdd, [r1, r2, r3, r4], 'LVG4 Union delta.ToAdd');
        const unionApply = await client.ApplyListDelta({ Delta: unionDelta, ConfirmDrops: false });
        Assert(unionApply.Success, `LVG4: Union ApplyListDelta failed: ${unionApply.Message}`);
        assertUuidSetEquals(await fetchListMemberRecordIds(provider, targetId), [r1, r2, r3, r4], 'LVG4 target after Union');

        // 2. Intersection: A ∩ B = {r2, r3} (removes r1, r4 — verifies server drop-guard first!)
        const interDelta = await client.ComposeLists({ Op: 'intersection', Inputs: inputs, Target: target });
        assertUuidSetEquals(interDelta.Unchanged, [r2, r3], 'LVG4 Intersection delta.Unchanged');
        assertUuidSetEquals(interDelta.ToRemove, [r1, r4], 'LVG4 Intersection delta.ToRemove');
        Assert(interDelta.Warnings.some((w) => w.Code === 'WILL_REMOVE_RECORDS'), 'LVG4 Intersection must include WILL_REMOVE_RECORDS warning');

        const refused = await client.ApplyListDelta({ Delta: interDelta, ConfirmDrops: false });
        Assert(!refused.Success && refused.ResultCode === 'DROP_NOT_CONFIRMED', `LVG4: drop-guard must refuse ConfirmDrops=false (got ${refused.ResultCode})`);

        const interApply = await client.ApplyListDelta({ Delta: interDelta, ConfirmDrops: true });
        Assert(interApply.Success, `LVG4: Intersection ApplyListDelta failed: ${interApply.Message}`);
        assertUuidSetEquals(await fetchListMemberRecordIds(provider, targetId), [r2, r3], 'LVG4 target after Intersection');

        // 3. Difference: A − B = {r1}
        const diffDelta = await client.ComposeLists({ Op: 'difference', Inputs: inputs, Target: target });
        assertUuidSetEquals(diffDelta.ToAdd, [r1], 'LVG4 Difference delta.ToAdd');
        assertUuidSetEquals(diffDelta.ToRemove, [r2, r3], 'LVG4 Difference delta.ToRemove');
        const diffApply = await client.ApplyListDelta({ Delta: diffDelta, ConfirmDrops: true });
        Assert(diffApply.Success, `LVG4: Difference ApplyListDelta failed: ${diffApply.Message}`);
        assertUuidSetEquals(await fetchListMemberRecordIds(provider, targetId), [r1], 'LVG4 target after Difference');
    } finally {
        for (const id of createdListIds) {
            await deleteListWithDetailsSafe(provider, id, ctx.User);
        }
    }
}

// ─── LVG5: Rehydrate / Sync List from Saved User View over GraphQL ────────────

async function findTwoDisjointActiveModelTypes(provider: IMetadataProvider): Promise<[string, string]> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ AIModelType: string | null }>({
        EntityName: 'MJ: AI Models',
        ExtraFilter: 'IsActive = 1 AND AIModelType IS NOT NULL',
        Fields: ['AIModelType'],
        ResultType: 'simple',
        BypassCache: true,
    });
    Assert(res.Success, `LVG5: querying active AI model types failed: ${res.ErrorMessage}`);
    const counts = new Map<string, number>();
    for (const row of res.Results) {
        if (!row.AIModelType) continue;
        counts.set(row.AIModelType, (counts.get(row.AIModelType) ?? 0) + 1);
    }
    // Prefer two smaller non-empty types so materialization/sync stays fast and deterministic
    const sorted = [...counts.entries()].filter(([, c]) => c >= 1).sort((a, b) => a[1] - b[1]);
    Assert(sorted.length >= 2, `LVG5: need at least 2 distinct active AIModelType groups, found ${sorted.length}`);
    return [sorted[0][0], sorted[1][0]];
}

async function runViewIds(provider: IMetadataProvider, viewId: string, entityName: string): Promise<string[]> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ ID: string }>({
        ViewID: viewId,
        EntityName: entityName,
        Fields: ['ID'],
        ResultType: 'simple',
        BypassCache: true,
        IgnoreMaxRows: true,
    });
    Assert(res.Success, `LVG5: running view ${viewId} failed: ${res.ErrorMessage}`);
    return res.Results.map((r) => r.ID);
}

async function checkLvg5RehydrateAndSyncListFromView(ctx: IntegrationCheckContext): Promise<void> {
    const provider = requireGraphQLProvider(ctx.Provider);
    const client = new GraphQLListsClient(provider);
    const [typeA, typeB] = await findTwoDisjointActiveModelTypes(provider);
    const tag = Date.now();
    let viewId: string | null = null;
    let listId: string | null = null;

    try {
        // 1. Create saved User View matching active models of typeA
        const view = await createSavedUserView(provider, ctx.User, {
            Name: `LVG5 Sync Source ${tag}`,
            EntityName: 'MJ: AI Models',
            FilterState: {
                logic: 'and',
                filters: [
                    { field: 'IsActive', operator: 'eq', value: true },
                    { field: 'AIModelType', operator: 'eq', value: typeA },
                ],
            },
            SortField: 'Name',
            Columns: ['ID', 'Name', 'AIModelType'],
            DefaultMode: 'grid',
        });
        viewId = view.ID;
        const expectedA = await runViewIds(provider, viewId, 'MJ: AI Models');
        Assert(expectedA.length > 0, `LVG5: expected >= 1 active model for type '${typeA}'`);

        // 2. Materialize view-backed Sync list over GraphQL
        const mat = await client.MaterializeFromView(viewId, {
            ListName: `LVG5 Synced List ${tag}`,
            Description: FIXTURE_TAG,
            RememberLineage: true,
            UseSnapshot: false,
            RefreshMode: 'Sync',
        });
        Assert(mat.Success && Boolean(mat.CreatedListId), `LVG5: MaterializeFromView failed: ${mat.Message}`);
        listId = mat.CreatedListId!;
        assertUuidSetEquals(await fetchListMemberRecordIds(provider, listId), expectedA, 'LVG5 after MaterializeFromView');

        // Verify lineage metadata and stamp initial SourceFingerprint via RefreshFromSource
        const initialRefresh = await client.RefreshFromSource({ ListId: listId, Mode: 'Sync', ConfirmDrops: true });
        Assert(initialRefresh.Success, `LVG5: initial RefreshFromSource failed: ${initialRefresh.Message}`);
        const loadedList = await provider.GetEntityObject<MJListEntity>('MJ: Lists', ctx.User);
        Assert(await loadedList.Load(listId), 'LVG5: materialized list did not load');
        Assert(UUIDsEqual(loadedList.SourceViewID, viewId), 'LVG5: SourceViewID must reference the source view');
        Assert(Boolean(loadedList.SourceFingerprint), 'LVG5: SourceFingerprint must be stamped after initial refresh');

        // 3. Update the saved User View's filter to disjoint typeB
        const viewToEdit = await provider.GetEntityObject<MJUserViewEntityExtended>('MJ: User Views', ctx.User);
        Assert(await viewToEdit.Load(viewId), 'LVG5: failed to reload source view for edit');
        viewToEdit.FilterState = JSON.stringify({
            logic: 'and',
            filters: [
                { field: 'IsActive', operator: 'eq', value: true },
                { field: 'AIModelType', operator: 'eq', value: typeB },
            ],
        });
        Assert(await viewToEdit.Save(), `LVG5: saving updated source view failed: ${viewToEdit.LatestResult?.CompleteMessage ?? ''}`);
        const expectedB = await runViewIds(provider, viewId, 'MJ: AI Models');
        Assert(expectedB.length > 0, `LVG5: expected >= 1 active model for type '${typeB}'`);

        // 4. RefreshFromSource detects the changed view definition (SOURCE_CHANGED) without altering members
        const blocked = await client.RefreshFromSource({ ListId: listId, Mode: 'Sync', ConfirmDrops: true });
        Assert(!blocked.Success && blocked.ResultCode === 'SOURCE_CHANGED', `LVG5: expected SOURCE_CHANGED after view filter edit, got ${blocked.ResultCode}`);
        assertUuidSetEquals(await fetchListMemberRecordIds(provider, listId), expectedA, 'LVG5 members unchanged while SOURCE_CHANGED');

        // 5. Owner approves source change and rehydrates in Sync mode (adds typeB, removes stale typeA)
        const approved = await client.ApproveSource({ ListId: listId, ConfirmDrops: true });
        Assert(approved.Success, `LVG5: ApproveSource failed: ${approved.ResultCode} ${approved.Message}`);
        AssertEqual(approved.Counts?.Added, expectedB.length, 'LVG5: ApproveSource Added count must equal typeB size');
        AssertEqual(approved.Counts?.Removed, expectedA.length, 'LVG5: ApproveSource Removed count must equal stale typeA size');
        assertUuidSetEquals(await fetchListMemberRecordIds(provider, listId), expectedB, 'LVG5 after ApproveSource Sync reconciliation');
    } finally {
        if (listId) {
            await deleteListWithDetailsSafe(provider, listId, ctx.User);
        }
        if (viewId) {
            await deleteEntityRecordSafe(provider, 'MJ: User Views', viewId, ctx.User);
        }
    }
}

// ─── LVG6: Cross-User Sharing & RLS Enforcement on Lists & Views ──────────────

async function findUserByEmail(provider: IMetadataProvider, email: string): Promise<string | undefined> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ ID: string }>({
        EntityName: 'MJ: Users',
        ExtraFilter: `Email = '${EscapeSQLString(email)}'`,
        Fields: ['ID'],
        ResultType: 'simple',
        BypassCache: true,
    });
    return res.Success && res.Results.length === 1 ? res.Results[0].ID : undefined;
}

async function cleanupShareNotificationsSafe(
    provider: IMetadataProvider,
    recipientUserId: string,
    resourceIds: readonly string[],
    user: UserInfo,
): Promise<void> {
    if (resourceIds.length === 0) return;
    try {
        const rv = RunView.FromMetadataProvider(provider);
        const inClause = resourceIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const res = await rv.RunView<{ ID: string }>({
            EntityName: 'MJ: User Notifications',
            ExtraFilter: `UserID = '${EscapeSQLString(recipientUserId)}' AND ResourceRecordID IN (${inClause})`,
            Fields: ['ID'],
            ResultType: 'simple',
            BypassCache: true,
        });
        for (const row of res.Results ?? []) {
            await deleteEntityRecordSafe(provider, 'MJ: User Notifications', row.ID, user);
        }
    } catch (err) {
        LogError(`${BUNDLE} teardown: notification cleanup error: ${err instanceof Error ? err.message : String(err)}`);
    }
}

async function checkLvg6CrossUserSharingAndRls(ctx: IntegrationCheckContext): Promise<void> {
    const provider = requireGraphQLProvider(ctx.Provider);
    const systemListsClient = new GraphQLListsClient(provider);
    const recipientUserId = await findUserByEmail(provider, UI_READER_EMAIL);
    Assert(recipientUserId !== undefined, `LVG6: seeded UI-role user '${UI_READER_EMAIL}' must exist in MJ: Users`);

    const keyTracker: MintedUserKeyIds = { CreatedKeyIds: [], CreatedScopeRuleIds: [] };
    const createdViewIds: string[] = [];
    const createdListIds: string[] = [];
    const createdPermissionIds: string[] = [];
    const tag = Date.now();

    try {
        const [r1, r2] = await fetchSampleRecordIds(provider, 'MJ: AI Models', 2);

        // 1. Create a private view (IsShared=false) and a shared view (IsShared=true + ResourcePermission)
        const privateView = await createSavedUserView(provider, ctx.User, {
            Name: `LVG6 Private View ${tag}`,
            EntityName: 'MJ: AI Models',
            FilterState: { logic: 'and', filters: [{ field: 'IsActive', operator: 'eq', value: true }] },
            SortField: 'Name',
            Columns: ['ID', 'Name'],
            DefaultMode: 'grid',
            IsShared: false,
        });
        createdViewIds.push(privateView.ID);

        const sharedView = await createSavedUserView(provider, ctx.User, {
            Name: `LVG6 Shared View ${tag}`,
            EntityName: 'MJ: AI Models',
            FilterState: { logic: 'and', filters: [{ field: 'IsActive', operator: 'eq', value: true }] },
            SortField: 'Name',
            Columns: ['ID', 'Name'],
            DefaultMode: 'grid',
            IsShared: true,
        });
        createdViewIds.push(sharedView.ID);

        const permEngine = ResourcePermissionEngine.GetProviderInstance<ResourcePermissionEngine>(
            provider,
            ResourcePermissionEngine,
        ) as ResourcePermissionEngine;
        await permEngine.Config(false, ctx.User, provider);
        const userViewsRtId = permEngine.ResourceTypeIdByName('User Views');
        Assert(Boolean(userViewsRtId), 'LVG6: Resource Type "User Views" must be registered');

        const viewPerm = await provider.GetEntityObject<MJResourcePermissionEntity>('MJ: Resource Permissions', ctx.User);
        viewPerm.NewRecord();
        viewPerm.ResourceTypeID = userViewsRtId!;
        viewPerm.ResourceRecordID = sharedView.ID;
        viewPerm.Type = 'User';
        viewPerm.UserID = recipientUserId!;
        viewPerm.PermissionLevel = 'View';
        viewPerm.Status = 'Approved';
        viewPerm.SharedByUserID = provider.CurrentUser?.ID ?? ctx.User.ID;
        Assert(await viewPerm.Save(), `LVG6: saving User View share permission failed: ${viewPerm.LatestResult?.CompleteMessage ?? ''}`);
        createdPermissionIds.push(viewPerm.ID);

        // 2. Create an unshared private list and a shared list via GraphQLListsClient
        const privListRes = await systemListsClient.CreateListFromRecords({
            EntityName: 'MJ: AI Models',
            RecordIds: [r1],
            ListName: `LVG6 Private List ${tag}`,
            Description: FIXTURE_TAG,
        });
        Assert(privListRes.Success && Boolean(privListRes.CreatedListId), `LVG6: creating private list failed: ${privListRes.Message}`);
        const privateListId = privListRes.CreatedListId!;
        createdListIds.push(privateListId);

        const sharedListRes = await systemListsClient.CreateListFromRecords({
            EntityName: 'MJ: AI Models',
            RecordIds: [r1, r2],
            ListName: `LVG6 Shared List ${tag}`,
            Description: FIXTURE_TAG,
        });
        Assert(sharedListRes.Success && Boolean(sharedListRes.CreatedListId), `LVG6: creating shared list failed: ${sharedListRes.Message}`);
        const sharedListId = sharedListRes.CreatedListId!;
        createdListIds.push(sharedListId);

        const shareRes = await systemListsClient.Share({
            ListID: sharedListId,
            Target: { kind: 'user', userId: recipientUserId! },
            PermissionLevel: 'View',
        });
        Assert(shareRes.Success && Boolean(shareRes.PermissionID), `LVG6: GraphQLListsClient.Share failed: ${shareRes.Message}`);
        const listSharePermId = shareRes.PermissionID!;
        createdPermissionIds.push(listSharePermId);

        // Verify GetSharesForList sees the new user share
        const shares = await systemListsClient.GetSharesForList(sharedListId);
        Assert(
            shares.some((s) => UUIDsEqual(s.PermissionID, listSharePermId) && s.PermissionLevel === 'View'),
            'LVG6: GetSharesForList must include the granted View share',
        );

        // 3. Mint a secondary GraphQL connection authenticated as the UI-only recipient
        const rawKey = await MintFullAccessUserKey(ctx, keyTracker, recipientUserId!, `IT238 LVG6 UI recipient ${FIXTURE_TAG}`);
        const recipientProvider = (await BuildUserKeyProviderWithRetry(rawKey)) as GraphQLDataProvider;
        const recipientRv = RunView.FromMetadataProvider(recipientProvider);
        const recipientListsClient = new GraphQLListsClient(recipientProvider);

        // 4. Verify User Views RLS: recipient sees sharedView, CANNOT see privateView
        const viewProbe = await recipientRv.RunView<{ ID: string; Name: string }>({
            EntityName: 'MJ: User Views',
            ExtraFilter: `ID IN ('${EscapeSQLString(privateView.ID)}', '${EscapeSQLString(sharedView.ID)}')`,
            Fields: ['ID', 'Name'],
            ResultType: 'simple',
            BypassCache: true,
        });
        Assert(viewProbe.Success, `LVG6: recipient RunView on MJ: User Views failed: ${viewProbe.ErrorMessage}`);
        Assert(
            viewProbe.Results.some((v) => UUIDsEqual(v.ID, sharedView.ID)),
            'LVG6: recipient MUST see the shared User View over GraphQL',
        );
        Assert(
            !viewProbe.Results.some((v) => UUIDsEqual(v.ID, privateView.ID)),
            'LVG6: private unshared User View MUST stay invisible to UI-role recipient under RLS',
        );

        const recipientViewData = await recipientRv.RunView<{ ID: string }>({
            ViewID: sharedView.ID,
            EntityName: 'MJ: AI Models',
            Fields: ['ID'],
            MaxRows: 5,
            ResultType: 'simple',
            BypassCache: true,
        });
        Assert(recipientViewData.Success && recipientViewData.Results.length > 0, `LVG6: recipient failed to run shared view: ${recipientViewData.ErrorMessage}`);

        // 5. Verify ListsSharedWithMe sees ONLY the shared list (not the private list) and resolves its real name
        const sharedWithMe = await recipientListsClient.ListsSharedWithMe();
        const foundShared = sharedWithMe.find((s) => UUIDsEqual(s.ListID, sharedListId));
        Assert(foundShared !== undefined, 'LVG6: ListsSharedWithMe must include the shared list');
        AssertEqual(foundShared!.ListName, `LVG6 Shared List ${tag}`, 'LVG6: ListsSharedWithMe must resolve the real list name');
        AssertEqual(foundShared!.PermissionLevel, 'View', 'LVG6: ListsSharedWithMe PermissionLevel');
        Assert(
            !sharedWithMe.some((s) => UUIDsEqual(s.ListID, privateListId)),
            'LVG6: unshared private list MUST NOT appear in recipient ListsSharedWithMe',
        );

        // 6. Verify MJListEntityServer owner-only delete guard blocks UI recipient from deleting someone else's list
        const nonOwnerList = await recipientProvider.GetEntityObject<MJListEntity>('MJ: Lists');
        if (await nonOwnerList.Load(privateListId)) {
            Assert(!(await nonOwnerList.Delete()), 'LVG6: UI-role recipient MUST be refused when attempting to delete another user\'s list');
        }

        // 7. Revoke list share via GraphQLListsClient.Unshare and verify recipient no longer sees it in ListsSharedWithMe
        const unshareRes = await systemListsClient.Unshare(listSharePermId);
        Assert(unshareRes.Success, `LVG6: GraphQLListsClient.Unshare failed: ${unshareRes.Message}`);
        const sharedAfterRevoke = await recipientListsClient.ListsSharedWithMe();
        Assert(
            !sharedAfterRevoke.some((s) => UUIDsEqual(s.ListID, sharedListId)),
            'LVG6: revoked list must disappear from recipient ListsSharedWithMe',
        );
    } finally {
        await cleanupShareNotificationsSafe(provider, recipientUserId!, [...createdViewIds, ...createdListIds], ctx.User);
        for (const permId of createdPermissionIds) {
            await deleteEntityRecordSafe(provider, 'MJ: Resource Permissions', permId, ctx.User);
        }
        for (const listId of createdListIds) {
            await deleteListWithDetailsSafe(provider, listId, ctx.User);
        }
        for (const viewId of createdViewIds) {
            await deleteEntityRecordSafe(provider, 'MJ: User Views', viewId, ctx.User);
        }
        await DeleteMintedUserKeys(ctx, keyTracker).catch((err) =>
            LogError(`${BUNDLE} teardown: could not delete minted API keys: ${err instanceof Error ? err.message : String(err)}`),
        );
    }
}

export const ListsAndViewsGraphQLChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.LVG1`,
        Name: 'LVG1: multi-entity User Views CRUD, GraphQL RunView additive ExtraFilter, and UserViewEngine cache coherence',
        Fn: checkLvg1MultiEntityViewsAndCache,
    },
    {
        Id: `${BUNDLE}.LVG2`,
        Name: 'LVG2: MJ: List Categories and multi-entity MJ: Lists full CRUD over GraphQL',
        Fn: checkLvg2ListsAndCategoriesCrud,
    },
    {
        Id: `${BUNDLE}.LVG3`,
        Name: 'LVG3: arbitrary MJ: List Details management over GraphQL (single, duplicate guard, bulk add, status, remove)',
        Fn: checkLvg3ArbitraryListDetailsManagement,
    },
    {
        Id: `${BUNDLE}.LVG4`,
        Name: 'LVG4: List set operations (Union, Intersection, Difference) and drop-guard over GraphQL ComposeLists/ApplyListDelta',
        Fn: checkLvg4ListSetOperations,
    },
    {
        Id: `${BUNDLE}.LVG5`,
        Name: 'LVG5: rehydrate and sync view-backed List over GraphQL (MaterializeFromView, SOURCE_CHANGED gate, ApproveSource)',
        Fn: checkLvg5RehydrateAndSyncListFromView,
    },
    {
        Id: `${BUNDLE}.LVG6`,
        Name: 'LVG6: cross-user sharing and RLS enforcement on Lists and User Views over GraphQL via UI-role API key',
        Fn: checkLvg6CrossUserSharingAndRls,
    },
];

for (const check of ListsAndViewsGraphQLChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
