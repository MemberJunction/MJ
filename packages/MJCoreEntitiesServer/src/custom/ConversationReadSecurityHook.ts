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
    UserRoleInfo,
    WellKnownUserSource
} from '@memberjunction/core';
import {
    BUILT_IN_CONVERSATION_TYPE_IDS,
    CONVERSATIONS_RESOURCE_TYPE_ID,
    FilterAnchoredConversationsForUser,
    IsInheritingFolderAccess,
    MJProjectEntity,
    MJResourcePermissionEntity,
    RegisterServerConversationMentionReadChecker,
    ResourcePermissionEngine,
    type MJConversationEntity
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, IsValidUUID, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { ResolveTargetEntityNameAsync } from './ArtifactSecurityHookHelpers';
import {
    RecordConversationSupportReadAudit,
    UserHasSupportComplianceRole,
} from './ConversationSupportAuditHelper';
import {
    ClassifyConversationEntity,
    CONVERSATION_DIRECT_CHILD_ENTITIES,
    CONVERSATION_DETAIL_CHILD_ENTITIES,
    CONVERSATION_FAMILY_ENTITIES,
    CONVERSATION_READ_PROTECTED_ENTITIES,
    FilterReadableConversationChildren,
    IsConversationProtectedEntity,
    IsInternalConversationSecurityQuery,
    MarkInternalConversationSecurityQuery,
    type ConversationEntityKind,
} from './ConversationChildReadHelpers';

export {
    CONVERSATION_DIRECT_CHILD_ENTITIES,
    CONVERSATION_DETAIL_CHILD_ENTITIES,
    CONVERSATION_FAMILY_ENTITIES,
    CONVERSATION_READ_PROTECTED_ENTITIES,
    IsConversationProtectedEntity,
    MarkInternalConversationSecurityQuery,
};

/** `MJ: Resource Types.ID` for `MJ: Projects` (conversation folders). */
const PROJECTS_RESOURCE_TYPE_ID = '88D0DF27-AF8F-43AC-9EC4-2AC314F49355';
const ORIGINAL_FIELDS_SYMBOL = Symbol.for('__MJ_ORIGINAL_CONVERSATION_FIELDS_BY_PARAMS__');
const COUNT_ONLY_CONVERTED_SYMBOL = Symbol.for('__MJ_COUNT_ONLY_CONVERTED_CONVERSATION_PARAMS__');
const IN_CLAUSE_CHUNK = 100;

/**
 * Security-relevant projection of a `MJ: Conversations` (or IS-A child) row.
 * Notice `ParentID` is evaluated strictly to prevent implicit folder inheritance on
 * structural child conversations and is NEVER traversed upward or downward as a grant.
 */
export interface ConversationSecurityRow {
    ID?: string;
    UserID?: string | null;
    ParentID?: string | null;
    RootParentID?: string | null;
    Parent?: string | null;
    ProjectID?: string | null;
    AdditionalData?: string | null;
    AnchorType?: MJConversationEntity['AnchorType'] | null;
    LinkedEntityID?: string | null;
    LinkedRecordID?: string | null;
    AnchorKey?: string | null;
    AnchorMetadata?: string | null;
    AnchorMetadataObject?: MJConversationEntity['AnchorMetadataObject'] | null;
    TypeID?: string | null;
    ExternalID?: string | null;
}

const REQUIRED_SECURITY_FIELDS: readonly string[] = [
    'ID',
    'UserID',
    'ParentID',
    'RootParentID',
    'ProjectID',
    'AdditionalData',
    'AnchorType',
    'LinkedEntityID',
    'LinkedRecordID',
    'AnchorKey',
    'AnchorMetadata',
    'TypeID',
    'ExternalID',
];

function isCountOnlyConverted(params: RunViewParams): boolean {
    return Boolean((params as unknown as Record<symbol, boolean | undefined>)[COUNT_ONLY_CONVERTED_SYMBOL]);
}

function markCountOnlyConverted(params: RunViewParams): void {
    (params as unknown as Record<symbol, boolean>)[COUNT_ONLY_CONVERTED_SYMBOL] = true;
}

function getOriginalFields(params: RunViewParams): string[] | undefined {
    return (params as unknown as Record<symbol, string[] | undefined>)[ORIGINAL_FIELDS_SYMBOL];
}

function setOriginalFields(params: RunViewParams, fields: string[]): void {
    (params as unknown as Record<symbol, string[]>)[ORIGINAL_FIELDS_SYMBOL] = fields;
}

function resolveProvider(contextUser: UserInfo | undefined, explicitProvider?: IMetadataProvider): IMetadataProvider | null {
    return (
        explicitProvider ??
        contextUser?.OwningProvider ??
        Metadata.Provider ?? // global-provider-ok: fallback when caller omitted provider
        null
    );
}

function resolveTargetEntityNameSync(params: RunViewParams): string {
    if (typeof params.EntityName === 'string' && params.EntityName.trim().length > 0) {
        return params.EntityName.trim();
    }
    const viewEntity = params.ViewEntity;
    if (viewEntity && 'Entity' in viewEntity && typeof viewEntity.Entity === 'string' && viewEntity.Entity.trim().length > 0) {
        return viewEntity.Entity.trim();
    }
    return '';
}

function isPermissionWindowActive(perm: MJResourcePermissionEntity, now: Date): boolean {
    if (perm.Status !== 'Approved') {
        return false;
    }
    if (perm.StartSharingAt && new Date(perm.StartSharingAt) > now) {
        return false;
    }
    if (perm.EndSharingAt && new Date(perm.EndSharingAt) <= now) {
        return false;
    }
    return true;
}

function userMatchesGrantTarget(perm: MJResourcePermissionEntity, user: UserInfo): boolean {
    if (perm.Type === 'User') {
        return Boolean(perm.UserID && UUIDsEqual(perm.UserID, user.ID));
    }
    if (perm.Type === 'Role') {
        return Boolean(
            perm.RoleID &&
            (user.UserRoles ?? []).some((ur) => UUIDsEqual(ur.RoleID, perm.RoleID!))
        );
    }
    return false;
}

interface BatchReadContext {
    SharedConversationIDs: Set<string>;
    SharedFolderIDs: Set<string>;
    AgentChannelIDs: Set<string>;
    PublicFolderIDs: Set<string>;
    AuditedSupportKeys: Set<string>;
}

async function buildBatchReadContext(
    provider: IMetadataProvider,
    user: UserInfo,
    rows: readonly ConversationSecurityRow[]
): Promise<BatchReadContext> {
    const now = new Date();
    const sharedConversationIDs = new Set<string>();
    const sharedFolderIDs = new Set<string>();
    const engine = ResourcePermissionEngine.GetProviderInstance<ResourcePermissionEngine>(
        provider,
        ResourcePermissionEngine
    ) as ResourcePermissionEngine;
    await engine.Config(false, user);

    const convPerms = engine.Permissions.filter(
        (p) =>
            UUIDsEqual(p.ResourceTypeID, CONVERSATIONS_RESOURCE_TYPE_ID) &&
            isPermissionWindowActive(p, now) &&
            userMatchesGrantTarget(p, user)
    );
    for (const perm of convPerms) {
        if (perm.ResourceRecordID) {
            sharedConversationIDs.add(NormalizeUUID(perm.ResourceRecordID));
        }
    }

    const folderPerms = engine.Permissions.filter(
        (p) =>
            UUIDsEqual(p.ResourceTypeID, PROJECTS_RESOURCE_TYPE_ID) &&
            isPermissionWindowActive(p, now) &&
            userMatchesGrantTarget(p, user)
    );
    for (const perm of folderPerms) {
        if (perm.ResourceRecordID) {
            sharedFolderIDs.add(NormalizeUUID(perm.ResourceRecordID));
        }
    }

    const channelCandidateIDs = rows
        .filter((r) => r.TypeID && UUIDsEqual(r.TypeID, BUILT_IN_CONVERSATION_TYPE_IDS.AGENT_CHANNEL) && r.ID)
        .map((r) => r.ID!);
    const agentChannelIDs = await fetchEnrolledChannelIds(provider, user, channelCandidateIDs);

    const candidateFolderIDs = rows
        .filter((r) => !r.ParentID && r.ProjectID && IsInheritingFolderAccess(r))
        .map((r) => r.ProjectID!)
        .filter((pid) => !sharedFolderIDs.has(NormalizeUUID(pid)));
    const publicFolderIDs = await fetchPublicOrOwnedFolderIds(provider, user, candidateFolderIDs);

    return {
        SharedConversationIDs: sharedConversationIDs,
        SharedFolderIDs: sharedFolderIDs,
        AgentChannelIDs: agentChannelIDs,
        PublicFolderIDs: publicFolderIDs,
        AuditedSupportKeys: new Set<string>(),
    };
}

async function fetchEnrolledChannelIds(
    provider: IMetadataProvider,
    user: UserInfo,
    channelIds: readonly string[]
): Promise<Set<string>> {
    const out = new Set<string>();
    const unique = [...new Set(channelIds.filter((id) => IsValidUUID(id)).map((id) => id.trim()))];
    if (unique.length === 0) {
        return out;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const systemUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? UserCache.Instance.GetSystemUser() ?? user;
    const inList = unique.map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const queryParams: RunViewParams = {
        EntityName: 'MJ: Agent Channel Participants',
        ExtraFilter: `AgentChannelID IN (${inList}) AND UserID='${EscapeSQLString(user.ID)}'`,
        Fields: ['AgentChannelID'],
        ResultType: 'simple',
    };
    MarkInternalConversationSecurityQuery(queryParams);
    const res = await rv.RunView<{ AgentChannelID?: string }>(queryParams, systemUser);
    if (res.Success && Array.isArray(res.Results)) {
        for (const r of res.Results) {
            if (r.AgentChannelID) {
                out.add(NormalizeUUID(r.AgentChannelID));
            }
        }
    }
    return out;
}

async function fetchPublicOrOwnedFolderIds(
    provider: IMetadataProvider,
    user: UserInfo,
    folderIds: readonly string[]
): Promise<Set<string>> {
    const out = new Set<string>();
    const unique = [...new Set(folderIds.filter((id) => IsValidUUID(id)).map((id) => id.trim()))];
    if (unique.length === 0) {
        return out;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const systemUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? UserCache.Instance.GetSystemUser() ?? user;
    const inList = unique.map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const queryParams: RunViewParams = {
        EntityName: 'MJ: Projects',
        ExtraFilter: `ID IN (${inList})`,
        Fields: ['ID', 'OwnerUserID'],
        ResultType: 'simple',
    };
    MarkInternalConversationSecurityQuery(queryParams);
    const res = await rv.RunView<Pick<MJProjectEntity, 'ID' | 'OwnerUserID'>>(queryParams, systemUser);
    if (res.Success && Array.isArray(res.Results)) {
        for (const proj of res.Results) {
            if (proj.ID && (!proj.OwnerUserID || UUIDsEqual(proj.OwnerUserID, user.ID))) {
                out.add(NormalizeUUID(proj.ID));
            }
        }
    }
    return out;
}

function isAnonymousConversationAccessAllowed(
    provider: IMetadataProvider,
    user: UserInfo,
    row: ConversationSecurityRow
): boolean {
    const expectedScope = user.MagicLinkScope?.ResourceID || user.AnonymousVisitorID;
    if (!expectedScope) {
        return false;
    }
    if (row.ExternalID) {
        return !row.ParentID && row.ExternalID === expectedScope;
    }
    if (user.WidgetGuestContext?.WidgetID) {
        return false;
    }
    // Unstamped (ExternalID = null) conversations owned by the anonymous user are allowed
    // only when the principal positively resolves at least one non-Widget-Guest role (e.g. UI).
    // Blank or unresolved role entries fail closed.
    const roles = user.UserRoles ?? [];
    const roleNamesById = new Map<string, string>();
    for (const r of provider.Roles ?? []) {
        if (r.ID && r.Name) {
            roleNamesById.set(NormalizeUUID(r.ID), r.Name);
        }
    }
    const hasNonWidgetGuestRole = roles.some((ur) => {
        const withOptionalRoleName = ur as UserRoleInfo & { RoleName?: string };
        const lookupName = ur.RoleID ? roleNamesById.get(NormalizeUUID(ur.RoleID)) : undefined;
        const resolvedName = (ur.Role || withOptionalRoleName.RoleName || lookupName || '')
            .trim()
            .toLowerCase();
        return resolvedName.length > 0 && resolvedName !== 'widget guest';
    });
    return hasNonWidgetGuestRole && !row.ParentID && Boolean(row.UserID && UUIDsEqual(row.UserID, user.ID));
}

/**
 * Evaluates whether `user` may read a single conversation row `row`.
 *
 * CRITICAL AUTHORIZATION INVARIANT:
 * - `row.ParentID` is strictly structural and NEVER grants access to child, parent, or sibling conversations.
 * - Sharing a parent conversation NEVER exposes unshared child side conversations.
 * - Sharing a child side conversation NEVER exposes its parent or sibling conversations.
 */
export async function UserCanReadConversation(
    provider: IMetadataProvider,
    user: UserInfo,
    row: ConversationSecurityRow,
    batchContext?: BatchReadContext
): Promise<boolean> {
    if (!row.ID) {
        return false;
    }
    if (user.IsMagicLinkAnonymous) {
        return isAnonymousConversationAccessAllowed(provider, user, row);
    }
    if (row.UserID && UUIDsEqual(row.UserID, user.ID)) {
        return true;
    }
    if (row.AnchorType && row.LinkedEntityID && row.LinkedRecordID) {
        const allowed = await FilterAnchoredConversationsForUser(provider, user, [
            {
                ID: row.ID,
                LinkedEntityID: row.LinkedEntityID,
                LinkedRecordID: row.LinkedRecordID,
                AnchorType: row.AnchorType,
                AnchorKey: row.AnchorKey ?? null,
                AnchorMetadata: row.AnchorMetadata ?? null,
                AnchorMetadataObject: row.AnchorMetadataObject ?? null,
            },
        ]);
        return allowed.length > 0;
    }
    const ctx = batchContext ?? (await buildBatchReadContext(provider, user, [row]));
    if (row.TypeID && UUIDsEqual(row.TypeID, BUILT_IN_CONVERSATION_TYPE_IDS.AGENT_CHANNEL)) {
        if (ctx.AgentChannelIDs.has(NormalizeUUID(row.ID))) {
            return true;
        }
        if (UserHasSupportComplianceRole(user)) {
            return RecordConversationSupportReadAudit(
                provider,
                user,
                row.ID,
                row.UserID,
                batchContext?.AuditedSupportKeys
            );
        }
        return false;
    }
    if (ctx.SharedConversationIDs.has(NormalizeUUID(row.ID))) {
        return true;
    }
    // Folder inheritance only applies to top-level conversations, never ParentID side threads
    if (!row.ParentID && row.ProjectID && IsInheritingFolderAccess(row)) {
        const normProj = NormalizeUUID(row.ProjectID);
        if (ctx.SharedFolderIDs.has(normProj) || ctx.PublicFolderIDs.has(normProj)) {
            return true;
        }
    }
    // Support & Compliance role: permitted only for read paths with an audited MJ: Audit Logs entry
    if (UserHasSupportComplianceRole(user)) {
        return RecordConversationSupportReadAudit(
            provider,
            user,
            row.ID,
            row.UserID,
            batchContext?.AuditedSupportKeys
        );
    }
    return false;
}

/**
 * Evaluates whether `user` may write child state (such as conversation skills) belonging to `row`.
 * Enforces strict write authorization — read-only `View` grants, Public folders, disabled-comment
 * anchored threads, and `Support & Compliance` read-only access are always denied.
 */
export async function UserCanWriteConversation(
    provider: IMetadataProvider,
    user: UserInfo,
    row: ConversationSecurityRow
): Promise<boolean> {
    if (!row.ID) {
        return false;
    }
    if (WellKnownUserSource.Instance.IsSystemUser(user)) {
        return true;
    }
    if (user.IsMagicLinkAnonymous) {
        return isAnonymousConversationAccessAllowed(provider, user, row);
    }
    if (row.AnchorType && row.LinkedEntityID && row.LinkedRecordID) {
        const entityInfo =
            (typeof provider.EntityByID === 'function' ? provider.EntityByID(row.LinkedEntityID) : undefined) ??
            provider.Entities?.find((e) => UUIDsEqual(e.ID, row.LinkedEntityID)) ??
            null;
        if (!entityInfo || entityInfo.AllowRecordComments === false) {
            return false;
        }
        if (typeof entityInfo.CanUserComment === 'function' && !entityInfo.CanUserComment(user)) {
            return false;
        }
        const allowed = await FilterAnchoredConversationsForUser(provider, user, [
            {
                ID: row.ID,
                LinkedEntityID: row.LinkedEntityID,
                LinkedRecordID: row.LinkedRecordID,
                AnchorType: row.AnchorType,
                AnchorKey: row.AnchorKey ?? null,
                AnchorMetadata: row.AnchorMetadata ?? null,
                AnchorMetadataObject: row.AnchorMetadataObject ?? null,
            },
        ]);
        return allowed.length > 0;
    }
    if (row.UserID && UUIDsEqual(row.UserID, user.ID)) {
        return true;
    }
    if (row.TypeID && UUIDsEqual(row.TypeID, BUILT_IN_CONVERSATION_TYPE_IDS.AGENT_CHANNEL)) {
        const enrolled = await fetchEnrolledChannelIds(provider, user, [row.ID]);
        return enrolled.has(NormalizeUUID(row.ID));
    }
    const now = new Date();
    const engine = ResourcePermissionEngine.GetProviderInstance<ResourcePermissionEngine>(
        provider,
        ResourcePermissionEngine
    ) as ResourcePermissionEngine;
    await engine.Config(false, user);

    const hasConversationWriteGrant = engine.Permissions.some(
        (p) =>
            UUIDsEqual(p.ResourceTypeID, CONVERSATIONS_RESOURCE_TYPE_ID) &&
            Boolean(p.ResourceRecordID && UUIDsEqual(p.ResourceRecordID, row.ID)) &&
            (p.PermissionLevel === 'Edit' || p.PermissionLevel === 'Owner') &&
            isPermissionWindowActive(p, now) &&
            userMatchesGrantTarget(p, user)
    );
    if (hasConversationWriteGrant) {
        return true;
    }

    if (!row.ParentID && row.ProjectID && IsInheritingFolderAccess(row)) {
        const hasFolderWriteGrant = engine.Permissions.some(
            (p) =>
                UUIDsEqual(p.ResourceTypeID, PROJECTS_RESOURCE_TYPE_ID) &&
                Boolean(p.ResourceRecordID && UUIDsEqual(p.ResourceRecordID, row.ProjectID)) &&
                (p.PermissionLevel === 'Edit' || p.PermissionLevel === 'Owner') &&
                isPermissionWindowActive(p, now) &&
                userMatchesGrantTarget(p, user)
        );
        if (hasFolderWriteGrant) {
            return true;
        }
    }

    return false;
}

export type ConversationReadRow = BaseEntity | ConversationSecurityRow;

function toConversationSecurityRow(row: ConversationReadRow | null | undefined): ConversationSecurityRow | null {
    if (!row || typeof row !== 'object') {
        return null;
    }
    if (row instanceof BaseEntity) {
        const typed = row as MJConversationEntity;
        return {
            ID: typed.ID,
            UserID: typed.UserID,
            ParentID: typed.ParentID,
            ProjectID: typed.ProjectID,
            AdditionalData: typed.AdditionalData,
            AnchorType: typed.AnchorType,
            LinkedEntityID: typed.LinkedEntityID,
            LinkedRecordID: typed.LinkedRecordID,
            AnchorKey: typed.AnchorKey,
            AnchorMetadata: typed.AnchorMetadata,
            AnchorMetadataObject: typed.AnchorMetadataObject,
            TypeID: typed.TypeID,
            ExternalID: typed.ExternalID,
        };
    }
    return row;
}

function hasRequiredSecurityFields(row: ConversationReadRow | null | undefined): boolean {
    if (!row || typeof row !== 'object') {
        return false;
    }
    if (row instanceof BaseEntity) {
        return true;
    }
    return REQUIRED_SECURITY_FIELDS.every((field) => Object.prototype.hasOwnProperty.call(row, field));
}

function stripSyntheticFields(row: ConversationReadRow, originalFields: string[] | undefined): ConversationReadRow {
    if (!originalFields || !row || typeof row !== 'object' || row instanceof BaseEntity) {
        return row;
    }
    const allowed = new Set(originalFields.map((f) => f.trim().toLowerCase()));
    const copy: ConversationSecurityRow = {};
    const keys = Object.keys(row) as Array<keyof ConversationSecurityRow>;
    for (const key of keys) {
        if (allowed.has(String(key).toLowerCase())) {
            const val = row[key];
            if (val !== undefined) {
                Object.assign(copy, { [key]: val });
            }
        }
    }
    return copy;
}

export async function HydrateConversationRows(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    ids: readonly string[]
): Promise<Map<string, ConversationSecurityRow>> {
    const out = new Map<string, ConversationSecurityRow>();
    const unique = [...new Set(ids.filter((id) => IsValidUUID(id)).map((id) => id.trim()))];
    if (unique.length === 0) {
        return out;
    }
    const systemUser =
        (await WellKnownUserSource.Instance.GetSystemUser(provider)) ??
        UserCache.Instance.GetSystemUser() ??
        contextUser;
    const rv = RunView.FromMetadataProvider(provider);
    for (let i = 0; i < unique.length; i += IN_CLAUSE_CHUNK) {
        const chunk = unique.slice(i, i + IN_CLAUSE_CHUNK);
        const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const queryParams: RunViewParams = {
            EntityName: 'MJ: Conversations',
            ExtraFilter: `ID IN (${inList})`,
            Fields: [...REQUIRED_SECURITY_FIELDS],
            ResultType: 'simple',
        };
        MarkInternalConversationSecurityQuery(queryParams);
        const res = await rv.RunView<ConversationSecurityRow>(queryParams, systemUser);
        if (res.Success && Array.isArray(res.Results)) {
            for (const item of res.Results) {
                if (item.ID) {
                    out.set(NormalizeUUID(item.ID), item);
                }
            }
        }
    }
    return out;
}

function requiredFieldsForKind(kind: ConversationEntityKind): readonly string[] {
    if (kind === 'family') return REQUIRED_SECURITY_FIELDS;
    if (kind === 'direct-child') return ['ID', 'ConversationID'];
    if (kind === 'detail-child') return ['ID', 'ConversationDetailID'];
    return [];
}

/**
 * `PreRunView` hook that:
 * 1. Augments narrow `Fields` selections with the security columns needed by `PostRunView`.
 * 2. Converts `ResultType: 'count_only'` on conversation-family and child entities into a
 *    minimal security-field query so `PostRunView` computes the exact authorized count rather
 *    than leaking unfiltered database counts.
 */
export const ConversationPreRunViewHook: PreRunViewHook = async (
    params: RunViewParams,
    contextUser?: UserInfo,
    provider?: IMetadataProvider
): Promise<RunViewParams> => {
    if (!contextUser || IsInternalConversationSecurityQuery(params)) {
        return params;
    }
    const resolvedProvider = resolveProvider(contextUser, provider);
    if (!resolvedProvider || resolvedProvider.ProviderType !== 'Database') {
        return params;
    }
    if (WellKnownUserSource.Instance.IsSystemUser(contextUser)) {
        return params;
    }
    const entityName =
        (await ResolveTargetEntityNameAsync(params, resolvedProvider, contextUser)) ??
        resolveTargetEntityNameSync(params);
    const kind = entityName ? ClassifyConversationEntity(resolvedProvider, entityName) : 'none';
    if (kind === 'none') {
        return params;
    }

    const reqFields = requiredFieldsForKind(kind);

    if (params.ResultType === 'count_only') {
        const updated: RunViewParams = {
            ...params,
            ResultType: 'simple',
            Fields: [...reqFields],
            MaxRows: undefined,
            StartRow: undefined,
        };
        markCountOnlyConverted(updated);
        return updated;
    }

    if (Array.isArray(params.Fields) && params.Fields.length > 0) {
        const existingLower = new Set(params.Fields.map((f) => f.trim().toLowerCase()));
        const missing = reqFields.filter((f) => !existingLower.has(f.toLowerCase()));
        if (missing.length > 0) {
            const originalFields = [...params.Fields];
            const updated: RunViewParams = {
                ...params,
                Fields: [...params.Fields, ...missing],
            };
            setOriginalFields(updated, originalFields);
            return updated;
        }
    }
    return params;
};

/**
 * `PostRunView` hook enforcing strict per-conversation read authorization across
 * `MJ: Conversations`, its IS-A children, and all conversation child/grandchild entities.
 */
export const ConversationPostRunViewHook: PostRunViewHook = async (
    params: RunViewParams,
    results: RunViewResult,
    contextUser: UserInfo | undefined,
    provider?: IMetadataProvider
): Promise<RunViewResult> => {
    if (!results?.Success || !contextUser || IsInternalConversationSecurityQuery(params)) {
        return results;
    }
    const resolvedProvider = resolveProvider(contextUser, provider);
    if (!resolvedProvider || resolvedProvider.ProviderType !== 'Database') {
        return results;
    }
    if (WellKnownUserSource.Instance.IsSystemUser(contextUser)) {
        return results;
    }
    const entityName =
        (await ResolveTargetEntityNameAsync(params, resolvedProvider, contextUser)) ??
        resolveTargetEntityNameSync(params);
    const kind = entityName ? ClassifyConversationEntity(resolvedProvider, entityName) : 'none';
    if (kind === 'none') {
        return results;
    }

    const wasCountOnly = isCountOnlyConverted(params);

    // Empty Results with non-zero TotalRowCount (e.g. direct count_only without PreRunView
    // conversion) must never return an unfiltered count.
    if (!Array.isArray(results.Results) || results.Results.length === 0) {
        if ((results.TotalRowCount ?? 0) > 0 || params.ResultType === 'count_only' || wasCountOnly) {
            return {
                ...results,
                Results: [],
                RowCount: 0,
                TotalRowCount: 0,
            };
        }
        return results;
    }

    try {
        const filtered =
            kind === 'family'
                ? await filterReadableConversations(params, results, resolvedProvider, contextUser)
                : await FilterReadableConversationChildren<ConversationReadRow>(
                      results,
                      resolvedProvider,
                      contextUser,
                      entityName,
                      kind,
                      getOriginalFields(params),
                      async (conversationIds) => {
                          const parentRows = await HydrateConversationRows(resolvedProvider, contextUser, conversationIds);
                          const parentList = [...parentRows.values()];
                          const batchContext =
                              parentList.length > 0
                                  ? await buildBatchReadContext(resolvedProvider, contextUser, parentList)
                                  : undefined;
                          const readableNormIds = new Set<string>();
                          for (const parent of parentList) {
                              if (parent.ID && (await UserCanReadConversation(resolvedProvider, contextUser, parent, batchContext))) {
                                  readableNormIds.add(NormalizeUUID(parent.ID));
                              }
                          }
                          return readableNormIds;
                      }
                  );

        if (wasCountOnly) {
            const count = Array.isArray(filtered.Results) ? filtered.Results.length : 0;
            return {
                ...filtered,
                Results: [],
                RowCount: 0,
                TotalRowCount: count,
            };
        }
        return filtered;
    } catch (error) {
        LogError(
            `ConversationPostRunViewHook failed on ${entityName}: ${
                error instanceof Error ? error.message : String(error)
            }`
        );
        return {
            ...results,
            Results: [],
            RowCount: 0,
            TotalRowCount: 0,
        };
    }
};

async function filterReadableConversations(
    params: RunViewParams,
    results: RunViewResult,
    provider: IMetadataProvider,
    contextUser: UserInfo
): Promise<RunViewResult> {
    const rawRows: ConversationReadRow[] = Array.isArray(results.Results) ? (results.Results as ConversationReadRow[]) : [];
    const missingIds: string[] = [];
    for (const row of rawRows) {
        if (!hasRequiredSecurityFields(row)) {
            const parsed = toConversationSecurityRow(row);
            if (parsed?.ID) {
                missingIds.push(parsed.ID);
            }
        }
    }

    const hydrated = missingIds.length > 0 ? await HydrateConversationRows(provider, contextUser, missingIds) : new Map<string, ConversationSecurityRow>();
    const candidates: ConversationSecurityRow[] = [];
    for (const row of rawRows) {
        const parsed = toConversationSecurityRow(row);
        if (!parsed?.ID) {
            continue;
        }
        const meta = hydrated.get(NormalizeUUID(parsed.ID)) ?? parsed;
        candidates.push(meta);
    }

    const batchContext = await buildBatchReadContext(provider, contextUser, candidates);
    const originalFields = getOriginalFields(params);
    const candidateById = new Map<string, ConversationSecurityRow>();
    for (const c of candidates) {
        if (c.ID) {
            candidateById.set(NormalizeUUID(c.ID), c);
        }
    }

    const readablePairs: Array<{ row: ConversationReadRow; candidate: ConversationSecurityRow }> = [];
    const readableIds = new Set<string>();
    for (const row of rawRows) {
        const parsed = toConversationSecurityRow(row);
        if (!parsed?.ID) {
            continue;
        }
        const candidate = hydrated.get(NormalizeUUID(parsed.ID)) ?? parsed;
        if (await UserCanReadConversation(provider, contextUser, candidate, batchContext)) {
            readableIds.add(NormalizeUUID(candidate.ID!));
            readablePairs.push({ row, candidate });
        }
    }

    const ancestorIdsToVerify = collectReferencedAncestorIds(readablePairs, readableIds);
    const readableAncestors = await resolveReadableAncestorIds(
        provider,
        contextUser,
        ancestorIdsToVerify,
        candidateById,
        readableIds
    );

    let anyRedacted = false;
    const keptRows: ConversationReadRow[] = [];
    for (const { row, candidate } of readablePairs) {
        const { Row: redactedRow, Redacted } = redactUnreadableParentFields(row, candidate, readableAncestors);
        if (Redacted) {
            anyRedacted = true;
        }
        keptRows.push(stripSyntheticFields(redactedRow, originalFields));
    }

    const isPaged = (results.TotalRowCount ?? rawRows.length) > rawRows.length;
    const removedCount = rawRows.length - keptRows.length;
    if (removedCount === 0 && !originalFields && !anyRedacted && !isPaged) {
        return results;
    }
    return {
        ...results,
        Results: keptRows,
        RowCount: keptRows.length,
        TotalRowCount: isPaged
            ? keptRows.length
            : Math.max(0, (results.TotalRowCount ?? results.RowCount ?? rawRows.length) - removedCount),
    };
}

function collectReferencedAncestorIds(
    readablePairs: ReadonlyArray<{ row: ConversationReadRow; candidate: ConversationSecurityRow }>,
    alreadyReadableIds: ReadonlySet<string>
): string[] {
    const ids: string[] = [];
    const seen = new Set<string>();
    const pushIfNeeded = (rawId: string | null | undefined, selfId: string | undefined): void => {
        if (!rawId || !IsValidUUID(rawId)) {
            return;
        }
        const norm = NormalizeUUID(rawId);
        if (selfId && NormalizeUUID(selfId) === norm) {
            return;
        }
        if (alreadyReadableIds.has(norm) || seen.has(norm)) {
            return;
        }
        seen.add(norm);
        ids.push(rawId.trim());
    };
    for (const { row, candidate } of readablePairs) {
        const raw = toConversationSecurityRow(row);
        pushIfNeeded(candidate.ParentID, candidate.ID);
        pushIfNeeded(candidate.RootParentID ?? raw?.RootParentID, candidate.ID);
    }
    return ids;
}

async function resolveReadableAncestorIds(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    ancestorIds: readonly string[],
    candidateById: ReadonlyMap<string, ConversationSecurityRow>,
    alreadyReadableIds: ReadonlySet<string>
): Promise<Set<string>> {
    const readable = new Set<string>(alreadyReadableIds);
    if (ancestorIds.length === 0) {
        return readable;
    }
    const missingIds = ancestorIds.filter((id) => !candidateById.has(NormalizeUUID(id)));
    const hydratedAncestors =
        missingIds.length > 0 ? await HydrateConversationRows(provider, contextUser, missingIds) : new Map<string, ConversationSecurityRow>();

    const rowsToEvaluate: ConversationSecurityRow[] = [];
    for (const id of ancestorIds) {
        const norm = NormalizeUUID(id);
        const meta = candidateById.get(norm) ?? hydratedAncestors.get(norm);
        if (meta) {
            rowsToEvaluate.push(meta);
        }
    }
    if (rowsToEvaluate.length === 0) {
        return readable;
    }
    const ancestorBatchContext = await buildBatchReadContext(provider, contextUser, rowsToEvaluate);
    for (const ancestor of rowsToEvaluate) {
        if (ancestor.ID && (await UserCanReadConversation(provider, contextUser, ancestor, ancestorBatchContext))) {
            readable.add(NormalizeUUID(ancestor.ID));
        }
    }
    return readable;
}

function redactUnreadableParentFields(
    row: ConversationReadRow,
    candidate: ConversationSecurityRow,
    readableAncestors: ReadonlySet<string>
): { Row: ConversationReadRow; Redacted: boolean } {
    const raw = toConversationSecurityRow(row);
    const parentId = candidate.ParentID;
    const rootParentId = candidate.RootParentID ?? raw?.RootParentID ?? null;
    const parentUnreadable = Boolean(parentId && (!IsValidUUID(parentId) || !readableAncestors.has(NormalizeUUID(parentId))));
    const rootUnreadable = Boolean(
        rootParentId &&
            (!candidate.ID || !UUIDsEqual(rootParentId, candidate.ID)) &&
            (!IsValidUUID(rootParentId) || !readableAncestors.has(NormalizeUUID(rootParentId)))
    );

    if (!parentUnreadable && !rootUnreadable) {
        return { Row: row, Redacted: false };
    }

    if (row instanceof BaseEntity) {
        let changed = false;
        if (parentUnreadable) {
            const parentField = row.GetFieldByName('Parent');
            if (parentField && parentField.Value !== null) {
                parentField.Value = null;
                changed = true;
            }
        }
        if (rootUnreadable) {
            const rootField = row.GetFieldByName('RootParentID');
            if (rootField && rootField.Value !== null) {
                rootField.Value = null;
                changed = true;
            }
        }
        return { Row: row, Redacted: changed };
    }

    if (row && typeof row === 'object') {
        const copy: ConversationSecurityRow = { ...(row as ConversationSecurityRow) };
        let changed = false;
        if (parentUnreadable && Object.prototype.hasOwnProperty.call(copy, 'Parent') && copy.Parent !== null) {
            copy.Parent = null;
            changed = true;
        }
        if (rootUnreadable && Object.prototype.hasOwnProperty.call(copy, 'RootParentID') && copy.RootParentID !== null) {
            copy.RootParentID = null;
            changed = true;
        }
        return { Row: copy, Redacted: changed };
    }

    return { Row: row, Redacted: false };
}

/**
 * Registers `ConversationPreRunViewHook`, `ConversationPostRunViewHook`, and marks
 * `MJ: Conversations` family entities as `PostRunView`-protected. Idempotent.
 */
export function EnsureConversationReadSecurityHooksRegistered(): void {
    const existingPre = GetDataHooks<PreRunViewHook>('PreRunView');
    if (!existingPre.includes(ConversationPreRunViewHook)) {
        RegisterDataHook('PreRunView', ConversationPreRunViewHook);
    }
    const existingPost = GetDataHooks<PostRunViewHook>('PostRunView');
    if (!existingPost.includes(ConversationPostRunViewHook)) {
        RegisterDataHook('PostRunView', ConversationPostRunViewHook);
    }
    for (const entityName of CONVERSATION_READ_PROTECTED_ENTITIES) {
        RegisterPostRunViewProtectedEntity(entityName);
    }
    RegisterServerConversationMentionReadChecker(async (provider, recipientUser, conversation) => {
        const cached = UserCache.Instance.Users.find((u) => UUIDsEqual(u.ID, recipientUser.ID));
        const effectiveRecipient = cached ?? recipientUser;
        if (effectiveRecipient.IsActive === false) {
            return false;
        }
        return UserCanReadConversation(provider, effectiveRecipient, {
            ID: conversation.ID,
            UserID: conversation.UserID,
            ParentID: conversation.ParentID,
            ProjectID: conversation.ProjectID,
            AdditionalData: conversation.AdditionalData,
            AnchorType: conversation.AnchorType,
            LinkedEntityID: conversation.LinkedEntityID,
            LinkedRecordID: conversation.LinkedRecordID,
            AnchorKey: conversation.AnchorKey,
            AnchorMetadata: conversation.AnchorMetadata,
            AnchorMetadataObject: conversation.AnchorMetadataObject,
            TypeID: conversation.TypeID,
            ExternalID: conversation.ExternalID,
        });
    });
}

EnsureConversationReadSecurityHooksRegistered();
