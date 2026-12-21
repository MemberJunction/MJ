import {
    AttachServerSecurityPredicate,
    AttachServerSecuritySessionScope,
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
import { ClientClauseScreen, UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, IsValidUUID, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { ResolveTargetEntityNameAsync } from './ArtifactSecurityHookHelpers';
import {
    AttachSupportComplianceAccessContext,
    ConversationMatchesSupportScope,
    GetResolvedSupportComplianceScope,
    RecordConversationSupportReadAudit,
    RecordConversationSupportReadAuditBatch,
    ResolveSupportComplianceReadScope,
    SetResolvedSupportComplianceScope,
    UserHasSupportComplianceRole,
    type SupportComplianceAccessContext,
    type SupportComplianceAuditEntry,
    type SupportComplianceReadScope,
} from './ConversationSupportAuditHelper';
import {
    CanBypassConversationReadHooks,
    ClassifyConversationEntity,
    ClearConversationOriginalFields,
    CONVERSATION_DIRECT_CHILD_ENTITIES,
    CONVERSATION_DETAIL_CHILD_ENTITIES,
    CONVERSATION_FAMILY_ENTITIES,
    CONVERSATION_READ_PROTECTED_ENTITIES,
    CONVERSATION_SUBSUMED_READ_RLS_FILTER_IDS,
    FilterReadableConversationChildren,
    GetConversationOriginalFields,
    GetPendingSplitAnchoredCount,
    IsConversationNativeRlsBypassed,
    IsConversationProtectedEntity,
    IsConversationSqlScopedExact,
    IsInternalConversationSecurityQuery,
    MarkConversationNativeRlsBypassed,
    MarkConversationSqlScopedExact,
    MarkInternalConversationSecurityQuery,
    ReadGenericRowField,
    SetConversationOriginalFields,
    SetPendingSplitAnchoredCount,
    StripSyntheticGenericFields,
    type ConversationEntityKind,
} from './ConversationChildReadHelpers';
import {
    BuildConversationReadableSqlPredicate,
    CountReadableAnchoredMatchesKeyset,
    UserHasFeedbackReviewerRole,
} from './ConversationSqlPredicateBuilder';

export {
    AttachSupportComplianceAccessContext,
    CONVERSATION_DIRECT_CHILD_ENTITIES,
    CONVERSATION_DETAIL_CHILD_ENTITIES,
    CONVERSATION_FAMILY_ENTITIES,
    CONVERSATION_READ_PROTECTED_ENTITIES,
    IsConversationProtectedEntity,
    MarkInternalConversationSecurityQuery,
    type SupportComplianceAccessContext,
};

/** `MJ: Resource Types.ID` for `MJ: Projects` (conversation folders). */
const PROJECTS_RESOURCE_TYPE_ID = '88D0DF27-AF8F-43AC-9EC4-2AC314F49355';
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

const NATIVE_BYPASS_FAMILY_FLS_FIELDS: readonly string[] = [
    'AnchorType',
    'LinkedEntityID',
    'AnchorKey',
    'AnchorMetadata',
];

function requiredNativeBypassFields(entityName: string, requestedFields: readonly string[]): readonly string[] {
    const entityLower = entityName.trim().toLowerCase();
    if (
        entityLower === 'mj: conversations' ||
        entityLower === 'mj: comments' ||
        entityLower === 'mj: field suggestions'
    ) {
        const requestedLower = new Set(requestedFields.map((f) => f.trim().toLowerCase()));
        const needsParentRedaction = requestedLower.has('parent') || requestedLower.has('rootparentid');
        return needsParentRedaction
            ? [...NATIVE_BYPASS_FAMILY_FLS_FIELDS, 'ID', 'ParentID', 'RootParentID']
            : NATIVE_BYPASS_FAMILY_FLS_FIELDS;
    }
    if (entityLower === 'mj: conversation details') {
        return ['ID', 'ConversationID'];
    }
    return [];
}

function prepareNativeRlsBypassedParams(
    params: RunViewParams,
    entityName: string
): RunViewParams {
    let nextParams: RunViewParams = params;
    let originalFieldsToKeep: string[] | undefined;

    if (params.ResultType !== 'count_only' && Array.isArray(params.Fields) && params.Fields.length > 0) {
        const needed = requiredNativeBypassFields(entityName, params.Fields);
        if (needed.length > 0) {
            const existingLower = new Set(params.Fields.map((f) => f.trim().toLowerCase()));
            const missing = needed.filter((f) => !existingLower.has(f.toLowerCase()));
            if (missing.length > 0) {
                originalFieldsToKeep = [...params.Fields];
                nextParams = {
                    ...params,
                    Fields: [...params.Fields, ...missing],
                };
            }
        }
    }

    const scoped = AttachServerSecurityPredicate(nextParams, '1 = 1', {
        SubsumesRoleFilter: true,
        SubsumedRoleFilterIDs: CONVERSATION_SUBSUMED_READ_RLS_FILTER_IDS,
    });
    if (originalFieldsToKeep) {
        SetConversationOriginalFields(scoped, originalFieldsToKeep);
    }
    MarkConversationSqlScopedExact(scoped);
    MarkConversationNativeRlsBypassed(scoped);
    return scoped;
}

async function applyNativeBypassParentRedaction(
    results: RunViewResult,
    provider: IMetadataProvider,
    contextUser: UserInfo
): Promise<RunViewResult> {
    if (!Array.isArray(results.Results) || results.Results.length === 0) {
        return results;
    }
    const rawRows = results.Results as ConversationReadRow[];
    const pairs: Array<{ row: ConversationReadRow; candidate: ConversationSecurityRow }> = [];
    const candidateById = new Map<string, ConversationSecurityRow>();
    const readableIds = new Set<string>();
    let hasExternalParentRef = false;

    for (const row of rawRows) {
        const parsed = toConversationSecurityRow(row);
        if (!parsed) {
            continue;
        }
        if (parsed.ID && IsValidUUID(parsed.ID)) {
            const norm = NormalizeUUID(parsed.ID);
            readableIds.add(norm);
            candidateById.set(norm, parsed);
        }
        if (
            parsed.ParentID ||
            (parsed.RootParentID && (!parsed.ID || !UUIDsEqual(parsed.RootParentID, parsed.ID)))
        ) {
            hasExternalParentRef = true;
        }
        pairs.push({ row, candidate: parsed });
    }

    if (!hasExternalParentRef) {
        return results;
    }

    const ancestorIdsToVerify = collectReferencedAncestorIds(pairs, readableIds);
    if (ancestorIdsToVerify.length === 0) {
        return results;
    }

    const readableAncestors = await resolveReadableAncestorIds(
        provider,
        contextUser,
        ancestorIdsToVerify,
        candidateById,
        readableIds
    );

    let anyRedacted = false;
    const redactedRows: ConversationReadRow[] = [];
    for (const { row, candidate } of pairs) {
        const { Row: nextRow, Redacted } = redactUnreadableParentFields(row, candidate, readableAncestors);
        if (Redacted) {
            anyRedacted = true;
        }
        redactedRows.push(nextRow);
    }
    if (!anyRedacted) {
        return results;
    }
    return {
        ...results,
        Results: redactedRows,
        RowCount: redactedRows.length,
    };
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
    RatedConversationIDs: Set<string>;
    AuditedSupportKeys: Set<string>;
    SupportScope: SupportComplianceReadScope | null;
    PendingSupportAudits: SupportComplianceAuditEntry[];
}

async function fetchRatedConversationIds(
    provider: IMetadataProvider,
    user: UserInfo,
    conversationIds: readonly string[]
): Promise<Set<string>> {
    const out = new Set<string>();
    const unique = [...new Set(conversationIds.filter((id) => IsValidUUID(id)).map((id) => id.trim()))];
    if (unique.length === 0) {
        return out;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const systemUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? UserCache.Instance.GetSystemUser() ?? user;
    const unratedDetailToConv = new Map<string, string>();
    for (let i = 0; i < unique.length; i += IN_CLAUSE_CHUNK) {
        const chunk = unique.slice(i, i + IN_CLAUSE_CHUNK);
        const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const q: RunViewParams = {
            EntityName: 'MJ: Conversation Details',
            ExtraFilter: `ConversationID IN (${inList})`,
            Fields: ['ID', 'ConversationID', 'UserRating'],
            ResultType: 'simple',
        };
        MarkInternalConversationSecurityQuery(q);
        const res = await rv.RunView<{ ID?: string; ConversationID?: string; UserRating?: number | null }>(q, systemUser);
        if (res.Success && Array.isArray(res.Results)) {
            for (const d of res.Results) {
                if (!d.ConversationID) continue;
                if (d.UserRating != null) {
                    out.add(NormalizeUUID(d.ConversationID));
                } else if (d.ID && !out.has(NormalizeUUID(d.ConversationID))) {
                    unratedDetailToConv.set(NormalizeUUID(d.ID), NormalizeUUID(d.ConversationID));
                }
            }
        }
    }
    const checkDetailIds = [...unratedDetailToConv.keys()];
    for (let i = 0; i < checkDetailIds.length; i += IN_CLAUSE_CHUNK) {
        const chunk = checkDetailIds.slice(i, i + IN_CLAUSE_CHUNK);
        const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const q: RunViewParams = {
            EntityName: 'MJ: Conversation Detail Ratings',
            ExtraFilter: `ConversationDetailID IN (${inList})`,
            Fields: ['ConversationDetailID'],
            ResultType: 'simple',
        };
        MarkInternalConversationSecurityQuery(q);
        const res = await rv.RunView<{ ConversationDetailID?: string }>(q, systemUser);
        if (res.Success && Array.isArray(res.Results)) {
            for (const r of res.Results) {
                if (!r.ConversationDetailID) continue;
                const convNorm = unratedDetailToConv.get(NormalizeUUID(r.ConversationDetailID));
                if (convNorm) {
                    out.add(convNorm);
                }
            }
        }
    }
    return out;
}

export async function FetchRatedDetailIds(
    provider: IMetadataProvider,
    user: UserInfo,
    detailIds: readonly string[]
): Promise<Set<string>> {
    const out = new Set<string>();
    const unique = [...new Set(detailIds.filter((id) => IsValidUUID(id)).map((id) => id.trim()))];
    if (unique.length === 0) {
        return out;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const systemUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? UserCache.Instance.GetSystemUser() ?? user;
    const ratedDetailToConv = new Map<string, string>();
    const unratedDetailToConv = new Map<string, string>();
    for (let i = 0; i < unique.length; i += IN_CLAUSE_CHUNK) {
        const chunk = unique.slice(i, i + IN_CLAUSE_CHUNK);
        const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const q: RunViewParams = {
            EntityName: 'MJ: Conversation Details',
            ExtraFilter: `ID IN (${inList})`, // pk-filter-ok: core MJ: Conversation Details has single UUID PK ID
            Fields: ['ID', 'ConversationID', 'UserRating'],
            ResultType: 'simple',
        };
        MarkInternalConversationSecurityQuery(q);
        const res = await rv.RunView<{ ID?: string; ConversationID?: string | null; UserRating?: number | null }>(q, systemUser);
        if (res.Success && Array.isArray(res.Results)) {
            for (const d of res.Results) {
                if (!d.ID || !d.ConversationID) continue;
                const dNorm = NormalizeUUID(d.ID);
                if (d.UserRating != null) {
                    ratedDetailToConv.set(dNorm, d.ConversationID);
                } else {
                    unratedDetailToConv.set(dNorm, d.ConversationID);
                }
            }
        }
    }
    const unratedIds = [...unratedDetailToConv.keys()];
    for (let i = 0; i < unratedIds.length; i += IN_CLAUSE_CHUNK) {
        const chunk = unratedIds.slice(i, i + IN_CLAUSE_CHUNK);
        const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const q: RunViewParams = {
            EntityName: 'MJ: Conversation Detail Ratings',
            ExtraFilter: `ConversationDetailID IN (${inList})`,
            Fields: ['ConversationDetailID'],
            ResultType: 'simple',
        };
        MarkInternalConversationSecurityQuery(q);
        const res = await rv.RunView<{ ConversationDetailID?: string }>(q, systemUser);
        if (res.Success && Array.isArray(res.Results)) {
            for (const r of res.Results) {
                if (!r.ConversationDetailID) continue;
                const dNorm = NormalizeUUID(r.ConversationDetailID);
                const convId = unratedDetailToConv.get(dNorm);
                if (convId) {
                    ratedDetailToConv.set(dNorm, convId);
                }
            }
        }
    }
    if (ratedDetailToConv.size === 0) {
        return out;
    }
    // Enforce non-anchored, non-channel parent guard (exact parity with DB RLS)
    const parents = await HydrateConversationRows(provider, user, [...ratedDetailToConv.values()]);
    for (const [dNorm, convId] of ratedDetailToConv.entries()) {
        const parent = parents.get(NormalizeUUID(convId));
        if (!parent) continue;
        const isAnchored = Boolean(parent.AnchorType && parent.LinkedEntityID && parent.LinkedRecordID);
        const isChannel = Boolean(parent.TypeID && UUIDsEqual(parent.TypeID, BUILT_IN_CONVERSATION_TYPE_IDS.AGENT_CHANNEL));
        if (!isAnchored && !isChannel) {
            out.add(dNorm);
        }
    }
    return out;
}

async function buildBatchReadContext(
    provider: IMetadataProvider,
    user: UserInfo,
    rows: readonly ConversationSecurityRow[],
    supportScope: SupportComplianceReadScope | null = null,
    includeFeedbackReviewerRated = false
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

    const ratedConversationIDs =
        includeFeedbackReviewerRated && UserHasFeedbackReviewerRole(user)
            ? await fetchRatedConversationIds(
                  provider,
                  user,
                  rows.map((r) => r.ID).filter((id): id is string => Boolean(id))
              )
            : new Set<string>();

    return {
        SharedConversationIDs: sharedConversationIDs,
        SharedFolderIDs: sharedFolderIDs,
        AgentChannelIDs: agentChannelIDs,
        PublicFolderIDs: publicFolderIDs,
        RatedConversationIDs: ratedConversationIDs,
        AuditedSupportKeys: new Set<string>(),
        SupportScope: supportScope,
        PendingSupportAudits: [],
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
    batchContext?: BatchReadContext,
    includeFeedbackReviewerRated = false
): Promise<boolean> {
    if (!row.ID) {
        return false;
    }
    if (user.IsMagicLinkAnonymous) {
        return isAnonymousConversationAccessAllowed(provider, user, row);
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
    if (row.UserID && UUIDsEqual(row.UserID, user.ID)) {
        return true;
    }
    const ctx = batchContext ?? (await buildBatchReadContext(provider, user, [row], null, includeFeedbackReviewerRated));
    if (row.TypeID && UUIDsEqual(row.TypeID, BUILT_IN_CONVERSATION_TYPE_IDS.AGENT_CHANNEL)) {
        if (ctx.AgentChannelIDs.has(NormalizeUUID(row.ID))) {
            return true;
        }
        return authorizeSupportComplianceRead(provider, user, row, batchContext);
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
    // Feedback Reviewer (D4): rated conversations only (populated strictly on MJ: Conversations)
    if (ctx.RatedConversationIDs.has(NormalizeUUID(row.ID))) {
        return true;
    }
    // Support & Compliance role: permitted only when explicitly scoped (never ambient) and audited
    return authorizeSupportComplianceRead(provider, user, row, batchContext);
}

async function authorizeSupportComplianceRead(
    provider: IMetadataProvider,
    user: UserInfo,
    row: ConversationSecurityRow,
    batchContext?: BatchReadContext
): Promise<boolean> {
    if (!row.ID || !UserHasSupportComplianceRole(user)) {
        return false;
    }
    if (batchContext) {
        if (!batchContext.SupportScope || !ConversationMatchesSupportScope(row, batchContext.SupportScope)) {
            return false;
        }
        batchContext.PendingSupportAudits.push({
            ConversationID: row.ID,
            OwnerUserID: row.UserID,
        });
        return true;
    }
    // Direct single-record call (Load / InnerLoad / UserCanReadConversation): scoped to row.ID
    return RecordConversationSupportReadAudit(
        provider,
        user,
        row.ID,
        row.UserID,
        undefined,
        'Direct Support & Compliance single-record read'
    );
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

const CONVERSATION_EXACT_PREDICATE_OPTIONS = {
    SubsumesRoleFilter: true,
    SubsumedRoleFilterIDs: CONVERSATION_SUBSUMED_READ_RLS_FILTER_IDS,
} as const;

/**
 * `PreRunView` hook that:
 * 1. Attaches the SQL readable-set predicate via `AttachServerSecurityPredicate` so SQL paging
 *    and `COUNT(*)` (`count_only` and paged `TotalRowCount`) operate strictly over authorized rows.
 * 2. Preserves real SQL `ResultType: 'count_only'` whenever the predicate is exact (fixing counts
 *    above `UserViewMaxRows` without loading rows), falling back to minimal-field post-counting
 *    only if exact SQL pre-resolution could not complete.
 * 3. Augments narrow `Fields` selections with the security columns needed by `PostRunView` so
 *    `ConversationPostRunViewHook` continues to act as a defense-in-depth second check.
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

    if (
        !UserHasSupportComplianceRole(contextUser) &&
        CanBypassConversationReadHooks(resolvedProvider, entityName, contextUser, kind)
    ) {
        return prepareNativeRlsBypassedParams(params, entityName);
    }

    const predicate = await BuildConversationReadableSqlPredicate(
        resolvedProvider,
        contextUser,
        entityName,
        kind,
        params
    );
    const reqFields = requiredFieldsForKind(kind);

    if (params.ResultType === 'count_only') {
        // When anchored pre-resolution overflowed, keep non-anchored rows 100% exact in SQL
        // (`NonAnchoredSQL` COUNT(*)) and add the exact keyset-paged anchored readable count
        // in `PostRunView` — never switch the whole read back to capped counts.
        if (predicate.AnchoredOverflowed && predicate.AnchoredCandidateSQL) {
            const scoped = AttachServerSecurityPredicate(
                params,
                predicate.NonAnchoredSQL,
                CONVERSATION_EXACT_PREDICATE_OPTIONS
            );
            MarkConversationSqlScopedExact(scoped);
            SetResolvedSupportComplianceScope(scoped, predicate.SupportScope);
            SetPendingSplitAnchoredCount(scoped, {
                TargetEntityName: entityName,
                Kind: kind,
                AnchoredCandidateSql: predicate.AnchoredCandidateSQL,
                NonAnchoredSql: predicate.NonAnchoredSQL,
                OriginalParams: { ...params },
                MainQueryIsNonAnchoredOnly: true,
            });
            return scoped;
        }
        if (predicate.IsExact) {
            const scoped = AttachServerSecurityPredicate(
                params,
                predicate.SQL,
                CONVERSATION_EXACT_PREDICATE_OPTIONS
            );
            MarkConversationSqlScopedExact(scoped);
            SetResolvedSupportComplianceScope(scoped, predicate.SupportScope);
            return scoped;
        }
        const fallback: RunViewParams = {
            ...params,
            ResultType: 'simple',
            Fields: [...reqFields],
            MaxRows: undefined,
            StartRow: undefined,
        };
        let scopedFallback = AttachServerSecurityPredicate(fallback, predicate.SQL);
        if (predicate.SupportScope) {
            if (predicate.SupportScope.ScopeType === 'owner-user' && predicate.SupportScope.OwnerUserID) {
                scopedFallback = AttachServerSecuritySessionScope(scopedFallback, {
                    SupportScopeUserID: NormalizeUUID(predicate.SupportScope.OwnerUserID),
                });
            } else if (
                predicate.SupportScope.ScopeType === 'conversation-id' &&
                predicate.SupportScope.ConversationIDs &&
                predicate.SupportScope.ConversationIDs.length === 1
            ) {
                scopedFallback = AttachServerSecuritySessionScope(scopedFallback, {
                    SupportScopeConversationID: NormalizeUUID(predicate.SupportScope.ConversationIDs[0]),
                });
            }
        }
        markCountOnlyConverted(scopedFallback);
        SetResolvedSupportComplianceScope(scopedFallback, predicate.SupportScope);
        return scopedFallback;
    }

    let nextParams: RunViewParams = params;
    let originalFieldsToKeep: string[] | undefined;
    if (Array.isArray(params.Fields) && params.Fields.length > 0) {
        const existingLower = new Set(params.Fields.map((f) => f.trim().toLowerCase()));
        const missing = reqFields.filter((f) => !existingLower.has(f.toLowerCase()));
        if (missing.length > 0) {
            originalFieldsToKeep = [...params.Fields];
            nextParams = {
                ...params,
                Fields: [...params.Fields, ...missing],
            };
        }
    }

    let scoped = AttachServerSecurityPredicate(
        nextParams,
        predicate.SQL,
        predicate.IsExact ? CONVERSATION_EXACT_PREDICATE_OPTIONS : undefined
    );
    if (predicate.SupportScope) {
        if (predicate.SupportScope.ScopeType === 'owner-user' && predicate.SupportScope.OwnerUserID) {
            scoped = AttachServerSecuritySessionScope(scoped, {
                SupportScopeUserID: NormalizeUUID(predicate.SupportScope.OwnerUserID),
            });
        } else if (
            predicate.SupportScope.ScopeType === 'conversation-id' &&
            predicate.SupportScope.ConversationIDs &&
            predicate.SupportScope.ConversationIDs.length === 1
        ) {
            scoped = AttachServerSecuritySessionScope(scoped, {
                SupportScopeConversationID: NormalizeUUID(predicate.SupportScope.ConversationIDs[0]),
            });
        }
    }
    if (originalFieldsToKeep) {
        SetConversationOriginalFields(scoped, originalFieldsToKeep);
    }
    if (predicate.IsExact) {
        MarkConversationSqlScopedExact(scoped);
    } else if (predicate.AnchoredOverflowed && predicate.AnchoredCandidateSQL) {
        SetPendingSplitAnchoredCount(scoped, {
            TargetEntityName: entityName,
            Kind: kind,
            AnchoredCandidateSql: predicate.AnchoredCandidateSQL,
            NonAnchoredSql: predicate.NonAnchoredSQL,
            OriginalParams: { ...params },
            MainQueryIsNonAnchoredOnly: false,
        });
    }
    SetResolvedSupportComplianceScope(scoped, predicate.SupportScope);
    return scoped;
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

    if (
        IsConversationNativeRlsBypassed(params) &&
        !UserHasSupportComplianceRole(contextUser) &&
        CanBypassConversationReadHooks(resolvedProvider, entityName, contextUser, kind)
    ) {
        if (kind === 'family') {
            return await applyNativeBypassParentRedaction(results, resolvedProvider, contextUser);
        }
        const entityLower = entityName.trim().toLowerCase();
        if (entityLower !== 'mj: conversation details') {
            const origFields = GetConversationOriginalFields(params);
            if (origFields) {
                ClearConversationOriginalFields(params);
                if (Array.isArray(results.Results)) {
                    const stripped = (results.Results as ConversationReadRow[]).map((r) =>
                        StripSyntheticGenericFields(r, origFields)
                    );
                    return { ...results, Results: stripped, RowCount: stripped.length };
                }
            }
        }
        return results;
    }

    const wasCountOnly = isCountOnlyConverted(params);
    const sqlScopedExact = IsConversationSqlScopedExact(params);
    const pendingSplit = GetPendingSplitAnchoredCount(params);
    const preResolvedSupportScope = GetResolvedSupportComplianceScope(params);
    const supportScope =
        preResolvedSupportScope !== undefined
            ? preResolvedSupportScope
            : UserHasSupportComplianceRole(contextUser)
                ? ResolveSupportComplianceReadScope(params, ClientClauseScreen.DialectFor(resolvedProvider), kind)
                : null;

    // Empty Results:
    // 1. Split exact `count_only` on anchored overflow: `results.TotalRowCount` is the exact SQL
    //    non-anchored count; add the exact keyset-paged anchored readable count.
    // 2. Standard exact SQL `count_only` or empty page (not under Support & Compliance scope):
    //    preserve exact DB count.
    // 3. Otherwise (PreRunView bypassed, non-exact fallback, or unaudited empty Support page):
    //    never return a non-zero TotalRowCount.
    if (!Array.isArray(results.Results) || results.Results.length === 0) {
        if (pendingSplit && pendingSplit.MainQueryIsNonAnchoredOnly && !supportScope) {
            try {
                const anchoredRes = await CountReadableAnchoredMatchesKeyset(
                    resolvedProvider,
                    contextUser,
                    pendingSplit.TargetEntityName,
                    pendingSplit.Kind,
                    pendingSplit.OriginalParams,
                    pendingSplit.AnchoredCandidateSql,
                    (ids) => HydrateConversationRows(resolvedProvider, contextUser, ids)
                );
                return {
                    ...results,
                    Results: [],
                    RowCount: 0,
                    TotalRowCount: (results.TotalRowCount ?? 0) + anchoredRes.Count,
                    ...(anchoredRes.IsLowerBound ? { TotalRowCountIsLowerBound: true } : {}),
                };
            } catch (error) {
                LogError(
                    `ConversationPostRunViewHook split anchored count failed on ${entityName}: ${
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
        }
        if (sqlScopedExact && !wasCountOnly && !supportScope) {
            return results;
        }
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
        const entityLower = entityName.trim().toLowerCase();
        const isFeedbackReviewer = UserHasFeedbackReviewerRole(contextUser);

        // Feedback Reviewer (D4): granted read access to all ConversationDetailRating rows
        if (isFeedbackReviewer && entityLower === 'mj: conversation detail ratings') {
            const origFields = GetConversationOriginalFields(params);
            if (!origFields) {
                return results;
            }
            ClearConversationOriginalFields(params);
            const stripped = (results.Results as ConversationReadRow[]).map((r) =>
                StripSyntheticGenericFields(r, origFields)
            );
            return { ...results, Results: stripped, RowCount: stripped.length };
        }

        const extraAllowedChildRowIds =
            isFeedbackReviewer && entityLower === 'mj: conversation details'
                ? await FetchRatedDetailIds(
                      resolvedProvider,
                      contextUser,
                      (results.Results as ConversationReadRow[])
                          .map((r) => ReadGenericRowField(r, 'ID'))
                          .filter((id): id is string => Boolean(id))
                  )
                : undefined;

        let childSupportAuditRecorded = false;
        const originalChildFields = kind !== 'family' ? GetConversationOriginalFields(params) : undefined;
        if (originalChildFields) {
            ClearConversationOriginalFields(params);
        }
        const filtered =
            kind === 'family'
                ? await filterReadableConversations(
                      params,
                      results,
                      resolvedProvider,
                      contextUser,
                      supportScope,
                      sqlScopedExact,
                      entityLower === 'mj: conversations'
                  )
                : await FilterReadableConversationChildren<ConversationReadRow>(
                      results,
                      resolvedProvider,
                      contextUser,
                      entityName,
                      kind,
                      originalChildFields,
                      async (conversationIds) => {
                          const parentRows = await HydrateConversationRows(resolvedProvider, contextUser, conversationIds);
                          const parentList = [...parentRows.values()];
                          const batchContext =
                              parentList.length > 0
                                  ? await buildBatchReadContext(resolvedProvider, contextUser, parentList, supportScope)
                                  : undefined;
                          const readableNormIds = new Set<string>();
                          for (const parent of parentList) {
                              if (parent.ID && (await UserCanReadConversation(resolvedProvider, contextUser, parent, batchContext))) {
                                  readableNormIds.add(NormalizeUUID(parent.ID));
                              }
                          }
                          if (batchContext && batchContext.PendingSupportAudits.length > 0 && batchContext.SupportScope) {
                              const auditOk = await RecordConversationSupportReadAuditBatch(
                                  resolvedProvider,
                                  contextUser,
                                  batchContext.PendingSupportAudits,
                                  batchContext.SupportScope
                              );
                              if (auditOk) {
                                  childSupportAuditRecorded = true;
                              } else {
                                  for (const audited of batchContext.PendingSupportAudits) {
                                      readableNormIds.delete(NormalizeUUID(audited.ConversationID));
                                  }
                              }
                          }
                          return readableNormIds;
                      },
                      sqlScopedExact,
                      extraAllowedChildRowIds
                  );

        // Under Support & Compliance scope on child entities, never preserve a paged TotalRowCount
        // exceeding returned rows unless a Support & Compliance audit row was actually written.
        const finalFiltered =
            kind !== 'family' &&
            supportScope &&
            !childSupportAuditRecorded &&
            (filtered.TotalRowCount ?? 0) > (filtered.Results?.length ?? 0)
                ? { ...filtered, TotalRowCount: filtered.Results?.length ?? 0 }
                : filtered;

        if (wasCountOnly) {
            const count = Array.isArray(finalFiltered.Results) ? finalFiltered.Results.length : 0;
            return {
                ...finalFiltered,
                Results: [],
                RowCount: 0,
                TotalRowCount: count,
            };
        }
        // Extreme single-user anchored cardinality (>MAX_INLINE_ANCHORED_IDS) on a paged data read:
        // compute exact TotalRowCount via split (non-anchored SQL COUNT(*) + keyset-paged anchored count).
        if (pendingSplit && !pendingSplit.MainQueryIsNonAnchoredOnly && !supportScope) {
            const rv = RunView.FromMetadataProvider(resolvedProvider);
            const nonAnchoredCountParams: RunViewParams = {
                EntityName: pendingSplit.OriginalParams.EntityName ?? pendingSplit.TargetEntityName,
                ViewID: pendingSplit.OriginalParams.ViewID,
                ViewName: pendingSplit.OriginalParams.ViewName,
                ViewEntity: pendingSplit.OriginalParams.ViewEntity,
                ExtraFilter: pendingSplit.OriginalParams.ExtraFilter,
                Parameters: pendingSplit.OriginalParams.Parameters,
                UserSearchString: pendingSplit.OriginalParams.UserSearchString,
                ResultType: 'count_only',
            };
            const scopedNonAnchored = AttachServerSecurityPredicate(
                nonAnchoredCountParams,
                pendingSplit.NonAnchoredSql,
                CONVERSATION_EXACT_PREDICATE_OPTIONS
            );
            MarkInternalConversationSecurityQuery(scopedNonAnchored);
            const nonAnchoredRes = await rv.RunView(scopedNonAnchored, contextUser);
            const anchoredRes = await CountReadableAnchoredMatchesKeyset(
                resolvedProvider,
                contextUser,
                pendingSplit.TargetEntityName,
                pendingSplit.Kind,
                pendingSplit.OriginalParams,
                pendingSplit.AnchoredCandidateSql,
                (ids) => HydrateConversationRows(resolvedProvider, contextUser, ids)
            );
            if (nonAnchoredRes.Success) {
                return {
                    ...finalFiltered,
                    TotalRowCount: (nonAnchoredRes.TotalRowCount ?? 0) + anchoredRes.Count,
                    ...(anchoredRes.IsLowerBound ? { TotalRowCountIsLowerBound: true } : {}),
                };
            }
        }
        return finalFiltered;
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
    contextUser: UserInfo,
    supportScope: SupportComplianceReadScope | null,
    sqlScopedExact: boolean,
    isDirectConversationsEntity = false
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

    const batchContext = await buildBatchReadContext(
        provider,
        contextUser,
        candidates,
        supportScope,
        isDirectConversationsEntity
    );
    const originalFields = GetConversationOriginalFields(params);
    if (originalFields) {
        ClearConversationOriginalFields(params);
    }
    const candidateById = new Map<string, ConversationSecurityRow>();
    for (const c of candidates) {
        if (c.ID) {
            candidateById.set(NormalizeUUID(c.ID), c);
        }
    }

    let readablePairs: Array<{ row: ConversationReadRow; candidate: ConversationSecurityRow }> = [];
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

    // Flush all Support & Compliance cross-user reads in ONE batched audit log record; fail closed on error.
    let supportAuditRecorded = false;
    if (batchContext.PendingSupportAudits.length > 0 && batchContext.SupportScope) {
        const auditOk = await RecordConversationSupportReadAuditBatch(
            provider,
            contextUser,
            batchContext.PendingSupportAudits,
            batchContext.SupportScope
        );
        if (auditOk) {
            supportAuditRecorded = true;
        } else {
            const revoked = new Set(batchContext.PendingSupportAudits.map((e) => NormalizeUUID(e.ConversationID)));
            for (const id of revoked) {
                readableIds.delete(id);
            }
            readablePairs = readablePairs.filter((pair) => !pair.candidate.ID || !revoked.has(NormalizeUUID(pair.candidate.ID)));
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
    const preserveExactTotal = sqlScopedExact && removedCount === 0 && (!supportScope || supportAuditRecorded);
    if (removedCount === 0 && !originalFields && !anyRedacted && (!isPaged || preserveExactTotal)) {
        return results;
    }
    const nextTotalRowCount = preserveExactTotal
        ? (results.TotalRowCount ?? keptRows.length)
        : isPaged
            ? keptRows.length
            : Math.max(0, (results.TotalRowCount ?? results.RowCount ?? rawRows.length) - removedCount);
    return {
        ...results,
        Results: keptRows,
        RowCount: keptRows.length,
        TotalRowCount: nextTotalRowCount,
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
    const ancestorBatchContext = await buildBatchReadContext(provider, contextUser, rowsToEvaluate, null);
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
