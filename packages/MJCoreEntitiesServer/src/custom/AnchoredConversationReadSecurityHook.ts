import {
    BaseEntity,
    GetDataHooks,
    IMetadataProvider,
    LogError,
    Metadata,
    PostRunViewHook,
    PreRunViewHook,
    RegisterDataHook,
    RegisterPostRunViewProtectedEntity,
    RunView,
    RunViewParams,
    RunViewResult,
    UserInfo,
    WellKnownUserSource
} from '@memberjunction/core';
import { EscapeSQLString, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import {
    AnchoredConversationCandidate,
    CONVERSATIONS_RESOURCE_TYPE_ID,
    FilterAnchoredConversationsForUser,
    IsInheritingFolderAccess,
    ResourcePermissionEngine,
    UserHoldsConversationDeleteRole,
    ViewInfo,
    type MJConversationEntity,
    type MJProjectEntity
} from '@memberjunction/core-entities';

const INTERNAL_SECURITY_QUERY_PARAMS = new WeakSet<object>();

/** `MJ: Resource Types.ID` for `MJ: Projects` (conversation folders). */
const PROJECTS_RESOURCE_TYPE_ID = '88D0DF27-AF8F-43AC-9EC4-2AC314F49355';

interface ConversationRowProjection {
    ID?: string;
    UserID?: string | null;
    ProjectID?: string | null;
    AdditionalData?: string | null;
    LinkedEntityID?: string | null;
    LinkedRecordID?: string | null;
    AnchorType?: MJConversationEntity['AnchorType'];
    AnchorKey?: string | null;
    AnchorMetadata?: string | null;
    AnchorMetadataObject?: MJConversationEntity['AnchorMetadataObject'];
}

/** The `MJ: Conversations` columns the read check needs, besides `ID`. */
const CONVERSATION_SECURITY_FIELDS: readonly (keyof ConversationRowProjection)[] = [
    'UserID',
    'ProjectID',
    'AdditionalData',
    'LinkedEntityID',
    'LinkedRecordID',
    'AnchorType',
    'AnchorKey',
    'AnchorMetadata'
];

/** The column each entity's rows must carry for the read check to place them. */
const READ_CHECK_KEY_FIELD: Readonly<Record<string, string>> = {
    'MJ: Conversations': 'ID',
    'MJ: Conversation Details': 'ConversationID'
};

interface ConversationDetailRowProjection {
    ID?: string;
    ConversationID?: string | null;
}

/** The entities this hook filters, by their metadata names. */
export const ANCHORED_CONVERSATION_POST_RUN_VIEW_PROTECTED_ENTITIES: readonly string[] = [
    'MJ: Conversations',
    'MJ: Conversation Details'
];

/**
 * The entity name `params` names: `EntityName`, else the `ViewEntity`'s entity, else the entity of
 * the stored view named by `ViewID` / `ViewName`. Empty when there is none.
 */
async function resolveRawTargetEntityName(params: RunViewParams, contextUser: UserInfo): Promise<string> {
    if (typeof params.EntityName === 'string' && params.EntityName.trim().length > 0) {
        return params.EntityName.trim();
    }
    let view = params.ViewEntity;
    if (!view && params.ViewID) {
        view = await ViewInfo.GetViewEntity(params.ViewID, contextUser);
    } else if (!view && params.ViewName) {
        view = await ViewInfo.GetViewEntityByName(params.ViewName, contextUser);
    }
    const viewEntityName = view?.Get('Entity');
    return typeof viewEntityName === 'string' ? viewEntityName.trim() : '';
}

/**
 * The metadata name of the entity `params` targets, so a differently cased name, or a run that
 * names only a stored view, is matched like the canonical name. Throws when a named view cannot
 * be resolved.
 */
async function resolveTargetEntityName(
    params: RunViewParams,
    provider: IMetadataProvider,
    contextUser: UserInfo
): Promise<string> {
    const raw = await resolveRawTargetEntityName(params, contextUser);
    if (!raw) {
        return '';
    }
    return provider.EntityByName?.(raw)?.Name ?? raw;
}

function resolveProviderForUser(contextUser: UserInfo): IMetadataProvider | null {
    return (
        contextUser.OwningProvider ??
        Metadata.Provider ?? // global-provider-ok: fallback when UserInfo was constructed without an OwningProvider
        null
    );
}

function readRowField(row: unknown, fieldName: string): unknown {
    if (!row || typeof row !== 'object') {
        return undefined;
    }
    if (row instanceof BaseEntity) {
        return row.Get(fieldName);
    }
    return (row as Record<string, unknown>)[fieldName];
}

function hasOwnOrEntityField(row: unknown, fieldName: string): boolean {
    if (!row || typeof row !== 'object') {
        return false;
    }
    if (row instanceof BaseEntity) {
        return true;
    }
    return Object.prototype.hasOwnProperty.call(row, fieldName);
}

/**
 * Server-side `PostRunView` data hook enforcing Row-Level Security (RLS) and Field-Level Security (FLS)
 * on anchored conversations (`MJ: Conversations` where `AnchorType IS NOT NULL`) and their comment
 * messages (`MJ: Conversation Details`).
 *
 * Guarantees that even a raw `RunView` call over GraphQL, REST, or server code cannot return:
 * - Anchored conversation threads (`MJ: Conversations`) attached to a linked record that `contextUser`
 *   cannot read (entity permissions + RLS), or anchored/stamped with restricted fields (`AnchorKey` /
 *   `AnchorMetadata.restrictedFields`) that `contextUser` is denied Read access to (FLS).
 * - Comment messages (`MJ: Conversation Details`) belonging to any such anchored conversation thread.
 * - Other conversations, and their messages, that `contextUser` may not read: see
 *   {@link readableUnanchoredConversationIds}.
 *
 * A check that cannot finish returns no rows.
 *
 * Never mutates `results.Results` in place (safe with frozen cache entries); returns a replacement
 * `RunViewResult` whenever rows are filtered out.
 */
export const AnchoredConversationPostRunViewHook: PostRunViewHook = async (
    params: RunViewParams,
    results: RunViewResult,
    contextUser: UserInfo | undefined
): Promise<RunViewResult> => {
    if (
        !results?.Success ||
        !Array.isArray(results.Results) ||
        results.Results.length === 0 ||
        !contextUser ||
        INTERNAL_SECURITY_QUERY_PARAMS.has(params)
    ) {
        return results;
    }

    const provider = resolveProviderForUser(contextUser);
    if (!provider || provider.ProviderType !== 'Database') {
        return results;
    }

    if (WellKnownUserSource.Instance.IsSystemUser(contextUser)) {
        return results;
    }

    let entityName: string;
    try {
        entityName = await resolveTargetEntityName(params, provider, contextUser);
    } catch (error) {
        // Rows came back for a view this hook cannot place: return none rather than unfiltered rows.
        LogError(`AnchoredConversationPostRunViewHook could not resolve the target entity: ${error instanceof Error ? error.message : String(error)}`);
        return { ...results, Results: [], RowCount: 0, TotalRowCount: 0 };
    }
    if (entityName !== 'MJ: Conversations' && entityName !== 'MJ: Conversation Details') {
        return results;
    }

    try {
        if (entityName === 'MJ: Conversations') {
            return await filterConversationsRunViewResult(provider, contextUser, results);
        }
        return await filterConversationDetailsRunViewResult(provider, contextUser, results);
    } catch (error) {
        // A check that cannot finish returns no rows rather than unchecked ones.
        LogError(
            `AnchoredConversationPostRunViewHook failed on ${entityName}: ${
                error instanceof Error ? error.message : String(error)
            }`
        );
        return { ...results, Results: [], RowCount: 0, TotalRowCount: 0 };
    }
};

/**
 * Server-side `PreRunView` data hook: when a non-system run of `MJ: Conversations` or
 * `MJ: Conversation Details` asks for a narrow `Fields` list, adds the column the read check needs
 * to place each row (`ID`, or `ConversationID` for details), so {@link AnchoredConversationPostRunViewHook}
 * never has to pass a row it cannot check.
 */
export const ConversationReadFieldsPreRunViewHook: PreRunViewHook = async (
    params: RunViewParams,
    contextUser: UserInfo | undefined
): Promise<RunViewParams> => {
    if (!contextUser || INTERNAL_SECURITY_QUERY_PARAMS.has(params) || !Array.isArray(params.Fields) || params.Fields.length === 0) {
        return params;
    }
    const provider = resolveProviderForUser(contextUser);
    if (!provider || provider.ProviderType !== 'Database' || WellKnownUserSource.Instance.IsSystemUser(contextUser)) {
        return params;
    }
    let entityName: string;
    try {
        entityName = await resolveTargetEntityName(params, provider, contextUser);
    } catch {
        return params; // the PostRunView hook returns no rows for a view it cannot place
    }
    const keyField = READ_CHECK_KEY_FIELD[entityName];
    if (!keyField || params.Fields.some((f) => f.trim().toLowerCase() === keyField.toLowerCase())) {
        return params;
    }
    return { ...params, Fields: [...params.Fields, keyField] };
};

async function filterConversationsRunViewResult(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    results: RunViewResult
): Promise<RunViewResult> {
    const rows = results.Results as unknown[];

    // Rows a narrow `Fields` projection left without the security columns are read again by ID
    const missingMetadataIds: string[] = [];
    for (const row of rows) {
        if (!CONVERSATION_SECURITY_FIELDS.every((field) => hasOwnOrEntityField(row, field))) {
            const id = String(readRowField(row, 'ID') ?? '').trim();
            if (id) {
                missingMetadataIds.push(id);
            }
        }
    }
    const hydratedById = new Map<string, ConversationRowProjection>();
    const needsHydration = new Set(missingMetadataIds.map((id) => NormalizeUUID(id)));
    for (const item of await fetchConversationsSecurityMetadataByIds(provider, contextUser, missingMetadataIds)) {
        if (item.ID) {
            hydratedById.set(NormalizeUUID(item.ID), item);
        }
    }

    const projections: ConversationRowProjection[] = rows.map((row) => {
        const rowId = String(readRowField(row, 'ID') ?? '').trim();
        const hydrated = rowId ? hydratedById.get(NormalizeUUID(rowId)) : undefined;
        if (hydrated) {
            return hydrated;
        }
        if (rowId && needsHydration.has(NormalizeUUID(rowId))) {
            return {}; // no stored row to check against: dropped below
        }
        const projection: ConversationRowProjection = { ID: rowId || undefined };
        for (const field of [...CONVERSATION_SECURITY_FIELDS, 'AnchorMetadataObject'] as const) {
            Object.assign(projection, { [field]: readRowField(row, field) });
        }
        return projection;
    });

    const readableIds = await readableConversationIds(provider, contextUser, projections);
    const filteredRows = rows.filter((_row, index) => {
        const id = projections[index].ID;
        return Boolean(id && readableIds.has(NormalizeUUID(id)));
    });
    return withRows(results, rows.length, filteredRows);
}

async function filterConversationDetailsRunViewResult(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    results: RunViewResult
): Promise<RunViewResult> {
    const rows = results.Results as unknown[];

    const missingConvIdDetailIds: string[] = [];
    for (const row of rows) {
        if (!hasOwnOrEntityField(row, 'ConversationID')) {
            const detailId = String(readRowField(row, 'ID') ?? '').trim();
            if (detailId) {
                missingConvIdDetailIds.push(detailId);
            }
        }
    }

    const convIdByDetailId = new Map<string, string>();
    if (missingConvIdDetailIds.length > 0) {
        const fetchedDetails = await fetchDetailConversationIdsByIds(
            provider,
            contextUser,
            missingConvIdDetailIds
        );
        for (const d of fetchedDetails) {
            if (d.ID && d.ConversationID) {
                convIdByDetailId.set(NormalizeUUID(d.ID), d.ConversationID);
            }
        }
    }

    const conversationIdsByNorm = new Map<string, string>();
    const rowConvNormByIndex = new Map<number, string>();

    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        let convId = String(readRowField(row, 'ConversationID') ?? '').trim();
        if (!convId) {
            const detailId = String(readRowField(row, 'ID') ?? '').trim();
            if (detailId) {
                convId = convIdByDetailId.get(NormalizeUUID(detailId)) ?? '';
            }
        }
        if (convId) {
            const norm = NormalizeUUID(convId);
            conversationIdsByNorm.set(norm, convId);
            rowConvNormByIndex.set(i, norm);
        }
    }

    // A message is readable when its conversation is; a message whose conversation cannot be found is not.
    const parents = await fetchConversationsSecurityMetadataByIds(provider, contextUser, [...conversationIdsByNorm.values()]);
    const readableParentIds = await readableConversationIds(provider, contextUser, parents);
    const filteredRows = rows.filter((_row, index) => {
        const convNorm = rowConvNormByIndex.get(index);
        return Boolean(convNorm && readableParentIds.has(convNorm));
    });
    return withRows(results, rows.length, filteredRows);
}

/** `results` with only `filteredRows`, or `results` itself when nothing was removed. */
function withRows(results: RunViewResult, originalCount: number, filteredRows: unknown[]): RunViewResult {
    const removedCount = originalCount - filteredRows.length;
    if (removedCount === 0) {
        return results;
    }
    return {
        ...results,
        Results: filteredRows,
        RowCount: filteredRows.length,
        TotalRowCount: Math.max(
            filteredRows.length,
            (results.TotalRowCount ?? results.RowCount ?? originalCount) - removedCount
        )
    };
}

/**
 * Normalized IDs of the conversations in `rows` that `user` may read. Anchored comment threads follow
 * {@link FilterAnchoredConversationsForUser}; other conversations follow {@link readableUnanchoredConversationIds}.
 */
async function readableConversationIds(
    provider: IMetadataProvider,
    user: UserInfo,
    rows: readonly ConversationRowProjection[]
): Promise<Set<string>> {
    const anchored: AnchoredConversationCandidate[] = [];
    const unanchored: ConversationRowProjection[] = [];
    for (const row of rows) {
        if (!row.ID) {
            continue;
        }
        if (row.AnchorType) {
            anchored.push({
                ID: row.ID,
                LinkedEntityID: row.LinkedEntityID ?? null,
                LinkedRecordID: row.LinkedRecordID ?? null,
                AnchorType: row.AnchorType,
                AnchorKey: row.AnchorKey ?? null,
                AnchorMetadata: row.AnchorMetadata ?? null,
                AnchorMetadataObject: row.AnchorMetadataObject ?? null
            });
        } else {
            unanchored.push(row);
        }
    }
    const readable = await readableUnanchoredConversationIds(provider, user, unanchored);
    if (anchored.length > 0) {
        for (const allowed of await FilterAnchoredConversationsForUser(provider, user, anchored)) {
            if (allowed.ID) {
                readable.add(NormalizeUUID(allowed.ID));
            }
        }
    }
    return readable;
}

/**
 * Normalized IDs of the conversations in `rows` that `user` may read: their own, ones shared with them
 * (directly or through a role), and ones that inherit their folder's access when the folder is Public,
 * the user's own, or shared with them. The same conversations the conversation list and
 * `GetConversationComplete` show the user. Applies to named users outside the Developer and Integration roles
 * ({@link UserHoldsConversationDeleteRole}); not to anonymous visitors.
 */
async function readableUnanchoredConversationIds(
    provider: IMetadataProvider,
    user: UserInfo,
    rows: readonly ConversationRowProjection[]
): Promise<Set<string>> {
    const readable = new Set<string>();
    const pending: ConversationRowProjection[] = [];
    const appliesToUser = !user.IsMagicLinkAnonymous && !UserHoldsConversationDeleteRole(user);
    for (const row of rows) {
        if (!row.ID) {
            continue;
        }
        if (!appliesToUser || (row.UserID && UUIDsEqual(row.UserID, user.ID))) {
            readable.add(NormalizeUUID(row.ID));
        } else {
            pending.push(row);
        }
    }
    if (pending.length === 0) {
        return readable;
    }

    const engine = ResourcePermissionEngine.GetProviderInstance<ResourcePermissionEngine>(provider, ResourcePermissionEngine) as ResourcePermissionEngine;
    await engine.Config(false, user);
    const sharedIds = new Set(engine.GetUserAvailableResources(user, CONVERSATIONS_RESOURCE_TYPE_ID).map((p) => NormalizeUUID(p.ResourceRecordID)));
    const inheriting: ConversationRowProjection[] = [];
    for (const row of pending) {
        if (sharedIds.has(NormalizeUUID(row.ID!))) {
            readable.add(NormalizeUUID(row.ID!));
        } else if (row.ProjectID && IsInheritingFolderAccess(row)) {
            inheriting.push(row);
        }
    }
    if (inheriting.length === 0) {
        return readable;
    }

    const readableFolders = await readableFolderIds(provider, user, engine, inheriting.map((row) => row.ProjectID!));
    for (const row of inheriting) {
        if (readableFolders.has(NormalizeUUID(row.ProjectID!))) {
            readable.add(NormalizeUUID(row.ID!));
        }
    }
    return readable;
}

/** Normalized IDs of the folders in `folderIds` that are shared with `user`, owned by `user`, or Public (no owner). */
async function readableFolderIds(
    provider: IMetadataProvider,
    user: UserInfo,
    engine: ResourcePermissionEngine,
    folderIds: readonly string[]
): Promise<Set<string>> {
    const readable = new Set(engine.GetUserAvailableResources(user, PROJECTS_RESOURCE_TYPE_ID).map((p) => NormalizeUUID(p.ResourceRecordID)));
    const unresolved = [...new Set(folderIds.map((id) => NormalizeUUID(id)))].filter((id) => !readable.has(id));
    if (unresolved.length === 0) {
        return readable;
    }
    const folders = await readByIdsAsSystemUser<Pick<MJProjectEntity, 'ID' | 'OwnerUserID'>>(
        provider, user, 'MJ: Projects', ['ID', 'OwnerUserID'], unresolved
    );
    for (const folder of folders) {
        if (folder.ID && (!folder.OwnerUserID || UUIDsEqual(folder.OwnerUserID, user.ID))) {
            readable.add(NormalizeUUID(folder.ID));
        }
    }
    return readable;
}

async function fetchConversationsSecurityMetadataByIds(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    conversationIds: readonly string[]
): Promise<ConversationRowProjection[]> {
    return readByIdsAsSystemUser<ConversationRowProjection>(
        provider, contextUser, 'MJ: Conversations', ['ID', ...CONVERSATION_SECURITY_FIELDS], conversationIds
    );
}

async function fetchDetailConversationIdsByIds(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    detailIds: readonly string[]
): Promise<ConversationDetailRowProjection[]> {
    return readByIdsAsSystemUser<ConversationDetailRowProjection>(
        provider, contextUser, 'MJ: Conversation Details', ['ID', 'ConversationID'], detailIds
    );
}

/** Largest number of IDs put into one internal read. */
const IDS_PER_READ = 200;

/**
 * Reads `fields` of the `entityName` rows with these IDs as the system user (falling back to `contextUser`),
 * in chunks of {@link IDS_PER_READ}, with no row cap. Throws when a read fails.
 */
async function readByIdsAsSystemUser<T>(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    entityName: 'MJ: Conversations' | 'MJ: Conversation Details' | 'MJ: Projects',
    fields: string[],
    ids: readonly string[]
): Promise<T[]> {
    const unique = [...new Set(ids.map((id) => id.trim()).filter((id) => id.length > 0))];
    if (unique.length === 0) {
        return [];
    }
    const systemUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? contextUser;
    const rv = RunView.FromMetadataProvider(provider);
    const rows: T[] = [];
    for (let i = 0; i < unique.length; i += IDS_PER_READ) {
        const chunk = unique.slice(i, i + IDS_PER_READ);
        const params: RunViewParams = {
            EntityName: entityName,
            ExtraFilter: `ID IN (${chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`, // pk-filter-ok: MJ core entities keyed on ID only
            Fields: fields,
            ResultType: 'simple',
            IgnoreMaxRows: true
        };
        INTERNAL_SECURITY_QUERY_PARAMS.add(params);
        const res = await rv.RunView<T>(params, systemUser);
        if (!res?.Success || !Array.isArray(res.Results)) {
            throw new Error(`could not read ${entityName}: ${res?.ErrorMessage ?? 'no result'}`);
        }
        rows.push(...res.Results);
    }
    return rows;
}

/**
 * Ensures {@link AnchoredConversationPostRunViewHook} and {@link ConversationReadFieldsPreRunViewHook} are
 * registered in the global data hooks store. Safe to call multiple times (idempotent).
 */
export function EnsureAnchoredConversationReadHookRegistered(): void {
    const existing = GetDataHooks<PostRunViewHook>('PostRunView');
    if (!existing.includes(AnchoredConversationPostRunViewHook)) {
        RegisterDataHook('PostRunView', AnchoredConversationPostRunViewHook);
    }
    if (!GetDataHooks<PreRunViewHook>('PreRunView').includes(ConversationReadFieldsPreRunViewHook)) {
        RegisterDataHook('PreRunView', ConversationReadFieldsPreRunViewHook);
    }
    for (const entityName of ANCHORED_CONVERSATION_POST_RUN_VIEW_PROTECTED_ENTITIES) {
        RegisterPostRunViewProtectedEntity(entityName);
    }
}

// Auto-register when @memberjunction/core-entities-server is loaded
EnsureAnchoredConversationReadHookRegistered();
