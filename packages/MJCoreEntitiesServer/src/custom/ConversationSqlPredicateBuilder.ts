import {
    IMetadataProvider,
    LogError,
    RunView,
    RunViewParams,
    UserInfo,
    UserRoleInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    BUILT_IN_CONVERSATION_TYPE_IDS,
    CONVERSATIONS_RESOURCE_TYPE_ID,
    FilterAnchoredConversationsForUser,
    INHERIT_FOLDER_ACCESS_TRUE_SPELLINGS,
    MJResourcePermissionEntity,
    ResourcePermissionEngine,
    type MJConversationEntity,
} from '@memberjunction/core-entities';
import { ClientClauseScreen, UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, IsValidUUID, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import type { SQLParserDialect } from '@memberjunction/sql-dialect';
import {
    MarkInternalConversationSecurityQuery,
    type ConversationEntityKind,
} from './ConversationChildReadHelpers';
import {
    ResolveSupportComplianceReadScope,
    UserHasSupportComplianceRole,
    type SupportComplianceReadScope,
} from './ConversationSupportAuditHelper';

/** `MJ: Resource Types.ID` for `MJ: Projects` (conversation folders). */
const PROJECTS_RESOURCE_TYPE_ID = '88D0DF27-AF8F-43AC-9EC4-2AC314F49355';
const UUID_IN_CHUNK_SIZE = 200;
const ANCHORED_PRECOMPUTE_LIMIT = 2000;

export interface ConversationSqlPredicateResult {
    /** Dialect-quoted SQL predicate to attach via `AttachServerSecurityPredicate`. */
    readonly SQL: string;
    /**
     * True when the SQL predicate matches the exact readable set (so DB `count_only` and paged
     * `TotalRowCount` are exact when `PostRunView` removes zero rows). False when the SQL predicate
     * is a safe superset (e.g. > 2,000 anchored threads) and `PostRunView` must remain authoritative
     * for counts.
     */
    readonly IsExact: boolean;
    /** Resolved explicit Support & Compliance scope when applicable, else `null`. */
    readonly SupportScope: SupportComplianceReadScope | null;
}

interface AnchoredRowStub {
    ID?: string;
    LinkedEntityID?: string | null;
    LinkedRecordID?: string | null;
    AnchorType?: MJConversationEntity['AnchorType'] | null;
    AnchorKey?: string | null;
    AnchorMetadata?: string | null;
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

function hasNonWidgetGuestRole(provider: IMetadataProvider, user: UserInfo): boolean {
    const roles = user.UserRoles ?? [];
    const roleNamesById = new Map<string, string>();
    for (const r of provider.Roles ?? []) {
        if (r.ID && r.Name) {
            roleNamesById.set(NormalizeUUID(r.ID), r.Name);
        }
    }
    return roles.some((ur) => {
        const withOptionalRoleName = ur as UserRoleInfo & { RoleName?: string };
        const lookupName = ur.RoleID ? roleNamesById.get(NormalizeUUID(ur.RoleID)) : undefined;
        const resolvedName = (ur.Role || withOptionalRoleName.RoleName || lookupName || '')
            .trim()
            .toLowerCase();
        return resolvedName.length > 0 && resolvedName !== 'widget guest';
    });
}

function quoteColumn(dialect: SQLParserDialect, alias: string, colName: string): string {
    const qCol = dialect.QuoteIdentifier(colName);
    return alias ? `${alias}.${qCol}` : qCol;
}

function quoteEntityView(
    provider: IMetadataProvider,
    dialect: SQLParserDialect,
    entityName: string,
    fallbackView: string
): string {
    const entity =
        (typeof provider.EntityByName === 'function' ? provider.EntityByName(entityName) : undefined) ??
        provider.Entities?.find((e) => e.Name.trim().toLowerCase() === entityName.toLowerCase());
    const schema = entity?.SchemaName?.trim() || '__mj';
    const view = entity?.BaseView?.trim() || fallbackView;
    return `${dialect.QuoteIdentifier(schema)}.${dialect.QuoteIdentifier(view)}`;
}

function buildChunkedUuidInClause(colExpr: string, rawIds: readonly string[]): string | null {
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const raw of rawIds) {
        const trimmed = raw.trim();
        if (!IsValidUUID(trimmed)) continue;
        const norm = NormalizeUUID(trimmed);
        if (seen.has(norm)) continue;
        seen.add(norm);
        unique.push(trimmed);
    }
    if (unique.length === 0) {
        return null;
    }
    if (unique.length <= UUID_IN_CHUNK_SIZE) {
        const list = unique.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        return `${colExpr} IN (${list})`;
    }
    const chunks: string[] = [];
    for (let i = 0; i < unique.length; i += UUID_IN_CHUNK_SIZE) {
        const slice = unique.slice(i, i + UUID_IN_CHUNK_SIZE);
        const list = slice.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        chunks.push(`${colExpr} IN (${list})`);
    }
    return `(${chunks.join(' OR ')})`;
}

async function resolveReadableAnchoredConversationIds(
    provider: IMetadataProvider,
    user: UserInfo
): Promise<{ Ids: string[]; Overflowed: boolean; Failed: boolean }> {
    try {
        const entities = provider.Entities ?? [];
        const readableEntityIds: string[] = [];
        for (const entity of entities) {
            if (entity.ID && entity.GetUserPermisions(user).CanRead) {
                readableEntityIds.push(entity.ID);
            }
        }
        if (entities.length > 0 && readableEntityIds.length === 0) {
            return { Ids: [], Overflowed: false, Failed: false };
        }

        const systemUser =
            (await WellKnownUserSource.Instance.GetSystemUser(provider)) ??
            UserCache.Instance.GetSystemUser() ??
            user;
        const rv = RunView.FromMetadataProvider(provider);
        const queryParams: RunViewParams = {
            EntityName: 'MJ: Conversations',
            ExtraFilter: 'AnchorType IS NOT NULL AND LinkedEntityID IS NOT NULL AND LinkedRecordID IS NOT NULL',
            Fields: ['ID', 'LinkedEntityID', 'LinkedRecordID', 'AnchorType', 'AnchorKey', 'AnchorMetadata'],
            MaxRows: ANCHORED_PRECOMPUTE_LIMIT + 1,
            ResultType: 'simple',
        };
        MarkInternalConversationSecurityQuery(queryParams);
        const res = await rv.RunView<AnchoredRowStub>(queryParams, systemUser);
        if (!res.Success || !Array.isArray(res.Results)) {
            return { Ids: [], Overflowed: false, Failed: true };
        }
        if (res.Results.length === 0) {
            return { Ids: [], Overflowed: false, Failed: false };
        }
        if (res.Results.length > ANCHORED_PRECOMPUTE_LIMIT) {
            return { Ids: [], Overflowed: true, Failed: false };
        }

        const allowed = await FilterAnchoredConversationsForUser(provider, user, res.Results);
        const ids = allowed
            .map((r) => r.ID?.trim() ?? '')
            .filter((id) => IsValidUUID(id));
        return { Ids: ids, Overflowed: false, Failed: false };
    } catch (err) {
        LogError(
            `ConversationSqlPredicateBuilder: anchored conversation pre-resolution failed: ${
                err instanceof Error ? err.message : String(err)
            }`
        );
        return { Ids: [], Overflowed: false, Failed: true };
    }
}

/**
 * Builds the SQL readable-set predicate for `MJ: Conversations` (and its IS-A descendants, direct
 * children, and detail grandchildren) to attach via `AttachServerSecurityPredicate` BEFORE SQL
 * paging and `COUNT(*)`.
 *
 * Covers every grant path in `UserCanReadConversation`:
 * 1. Owner (`UserID = contextUser.ID`)
 * 2. Active `MJ: Resource Permissions` shares on `MJ: Conversations` (non-channel, non-anchored)
 * 3. Enrolled `MJ: Agent Channel Participants` rows (for `AGENT_CHANNEL` conversations)
 * 4. Inherited folder access (`ParentID IS NULL`, `ProjectID IS NOT NULL`, `inheritFolderAccess = true`,
 *    and folder is shared, owned by user, or Public `OwnerUserID IS NULL`)
 * 5. Readable anchored conversations (`AnchorType IS NOT NULL`, pre-evaluated through
 *    `FilterAnchoredConversationsForUser`)
 * 6. Explicitly scoped Support & Compliance reads (never ambient, never on `count_only`)
 */
export async function BuildConversationReadableSqlPredicate(
    provider: IMetadataProvider,
    user: UserInfo,
    targetEntityName: string,
    kind: ConversationEntityKind,
    params: RunViewParams
): Promise<ConversationSqlPredicateResult> {
    const dialect = ClientClauseScreen.DialectFor(provider);
    const isDirectConversationsEntity =
        kind === 'family' && targetEntityName.trim().toLowerCase() === 'mj: conversations';
    const alias = isDirectConversationsEntity ? '' : '_mj_c';
    const c = (colName: string): string => quoteColumn(dialect, alias, colName);

    // 1. Anonymous / Magic-Link / Widget-Guest principal
    if (user.IsMagicLinkAnonymous) {
        const expectedScope = user.MagicLinkScope?.ResourceID || user.AnonymousVisitorID;
        if (!expectedScope) {
            return { SQL: '1 = 0', IsExact: true, SupportScope: null };
        }
        const anonBranches: string[] = [
            `(${c('ParentID')} IS NULL AND ${c('ExternalID')} = '${EscapeSQLString(expectedScope)}')`,
        ];
        if (!user.WidgetGuestContext?.WidgetID && hasNonWidgetGuestRole(provider, user) && IsValidUUID(user.ID)) {
            anonBranches.push(
                `(${c('ParentID')} IS NULL AND ${c('ExternalID')} IS NULL AND ${c('UserID')} = '${EscapeSQLString(user.ID)}')`
            );
        }
        return {
            SQL: wrapForEntityKind(provider, dialect, kind, isDirectConversationsEntity, anonBranches.join(' OR ')),
            IsExact: true,
            SupportScope: null,
        };
    }

    // 2. Authenticated user branches
    const branches: string[] = [];
    let isExact = true;

    const nonAnchoredGuard = `(${c('AnchorType')} IS NULL OR ${c('LinkedEntityID')} IS NULL OR ${c('LinkedRecordID')} IS NULL)`;
    const nonChannelGuard = `(${c('TypeID')} IS NULL OR ${c('TypeID')} <> '${BUILT_IN_CONVERSATION_TYPE_IDS.AGENT_CHANNEL}')`;

    // 2a. Owner (non-anchored conversations only; anchored conversations are always gated through
    //     branch 2e / FilterAnchoredConversationsForUser so linked-record RLS/FLS applies even to the starter)
    if (IsValidUUID(user.ID)) {
        branches.push(`(${nonAnchoredGuard} AND ${c('UserID')} = '${EscapeSQLString(user.ID)}')`);
    }

    // 2b. Direct conversation shares & shared folders from ResourcePermissionEngine
    const now = new Date();
    const sharedConvIds: string[] = [];
    const sharedFolderIds: string[] = [];
    try {
        const engine = ResourcePermissionEngine.GetProviderInstance<ResourcePermissionEngine>(
            provider,
            ResourcePermissionEngine
        ) as ResourcePermissionEngine;
        await engine.Config(false, user);

        for (const p of engine.Permissions ?? []) {
            if (!p.ResourceRecordID || !isPermissionWindowActive(p, now) || !userMatchesGrantTarget(p, user)) {
                continue;
            }
            if (UUIDsEqual(p.ResourceTypeID, CONVERSATIONS_RESOURCE_TYPE_ID)) {
                sharedConvIds.push(p.ResourceRecordID);
            } else if (UUIDsEqual(p.ResourceTypeID, PROJECTS_RESOURCE_TYPE_ID)) {
                sharedFolderIds.push(p.ResourceRecordID);
            }
        }
    } catch (err) {
        LogError(
            `ConversationSqlPredicateBuilder: ResourcePermissionEngine lookup failed: ${
                err instanceof Error ? err.message : String(err)
            }`
        );
        isExact = false;
    }

    const sharedConvIn = buildChunkedUuidInClause(c('ID'), sharedConvIds);
    if (sharedConvIn) {
        branches.push(`(${nonAnchoredGuard} AND ${nonChannelGuard} AND ${sharedConvIn})`);
    }

    // 2c. Agent channel participant (non-correlated IN avoids outer/inner ID column shadowing
    //     when querying vwConversations directly or when count_only rewrites to BaseTable).
    if (IsValidUUID(user.ID)) {
        const acpView = quoteEntityView(provider, dialect, 'MJ: Agent Channel Participants', 'vwAgentChannelParticipants');
        branches.push(
            `(${nonAnchoredGuard} AND ${c('TypeID')} = '${BUILT_IN_CONVERSATION_TYPE_IDS.AGENT_CHANNEL}' AND ${c('ID')} IN (` +
                `SELECT _mj_acp.${dialect.QuoteIdentifier('AgentChannelID')} FROM ${acpView} _mj_acp ` +
                `WHERE _mj_acp.${dialect.QuoteIdentifier('UserID')} = '${EscapeSQLString(user.ID)}'))`
        );
    }

    // 2d. Inherited folder access (top-level non-channel non-anchored conversations only)
    const projView = quoteEntityView(provider, dialect, 'MJ: Projects', 'vwProjects');
    const inheritPatterns = INHERIT_FOLDER_ACCESS_TRUE_SPELLINGS.map(
        (spelling) => `LOWER(${c('AdditionalData')}) LIKE '%${EscapeSQLString(spelling.toLowerCase())}%'`
    ).join(' OR ');
    const folderAccessParts: string[] = [];
    if (IsValidUUID(user.ID)) {
        folderAccessParts.push(
            `${c('ProjectID')} IN (SELECT _mj_p.${dialect.QuoteIdentifier('ID')} FROM ${projView} _mj_p ` +
                `WHERE _mj_p.${dialect.QuoteIdentifier('OwnerUserID')} IS NULL ` +
                `OR _mj_p.${dialect.QuoteIdentifier('OwnerUserID')} = '${EscapeSQLString(user.ID)}')`
        );
    } else {
        folderAccessParts.push(
            `${c('ProjectID')} IN (SELECT _mj_p.${dialect.QuoteIdentifier('ID')} FROM ${projView} _mj_p ` +
                `WHERE _mj_p.${dialect.QuoteIdentifier('OwnerUserID')} IS NULL)`
        );
    }
    const sharedFolderIn = buildChunkedUuidInClause(c('ProjectID'), sharedFolderIds);
    if (sharedFolderIn) {
        folderAccessParts.push(sharedFolderIn);
    }
    branches.push(
        `(${nonAnchoredGuard} AND ${nonChannelGuard} AND ${c('ParentID')} IS NULL AND ${c('ProjectID')} IS NOT NULL ` +
            `AND (${inheritPatterns}) AND (${folderAccessParts.join(' OR ')}))`
    );

    // 2e. Anchored conversations readable via linked entity/record/field security
    const anchored = await resolveReadableAnchoredConversationIds(provider, user);
    if (anchored.Failed) {
        isExact = false;
    } else if (anchored.Overflowed) {
        // Safe superset: include anchored candidates in SQL and let PostRunView filter + clamp
        branches.push(`(${c('AnchorType')} IS NOT NULL AND ${c('LinkedEntityID')} IS NOT NULL AND ${c('LinkedRecordID')} IS NOT NULL)`);
        isExact = false;
    } else {
        const anchoredIn = buildChunkedUuidInClause(c('ID'), anchored.Ids);
        if (anchoredIn) {
            branches.push(`(${c('AnchorType')} IS NOT NULL AND ${anchoredIn})`);
        }
    }

    // 2f. Explicitly scoped Support & Compliance cross-user read (never ambient, never on count_only)
    const supportScope = UserHasSupportComplianceRole(user)
        ? ResolveSupportComplianceReadScope(params, dialect, kind)
        : null;
    if (supportScope) {
        if (supportScope.ScopeType === 'conversation-id' && supportScope.ConversationIDs) {
            const scopedIn = buildChunkedUuidInClause(c('ID'), supportScope.ConversationIDs);
            if (scopedIn) {
                branches.push(`(${nonAnchoredGuard} AND ${scopedIn})`);
            }
        } else if (supportScope.ScopeType === 'owner-user' && supportScope.OwnerUserID) {
            branches.push(`(${nonAnchoredGuard} AND ${c('UserID')} = '${EscapeSQLString(supportScope.OwnerUserID)}')`);
        }
    }

    const combinedConvWhere = branches.length > 0 ? branches.join(' OR ') : '1 = 0';
    return {
        SQL: wrapForEntityKind(provider, dialect, kind, isDirectConversationsEntity, combinedConvWhere),
        IsExact: isExact,
        SupportScope: supportScope,
    };
}

function wrapForEntityKind(
    provider: IMetadataProvider,
    dialect: SQLParserDialect,
    kind: ConversationEntityKind,
    isDirectConversationsEntity: boolean,
    convWhere: string
): string {
    if (convWhere === '1 = 0') {
        return '1 = 0';
    }
    if (isDirectConversationsEntity) {
        return convWhere;
    }
    const convView = quoteEntityView(provider, dialect, 'MJ: Conversations', 'vwConversations');
    const qId = dialect.QuoteIdentifier('ID');
    if (kind === 'family') {
        // IS-A descendants (`MJ: Comments`, `MJ: Field Suggestions`, `MJ: Agent Channels`, etc.)
        return `${qId} IN (SELECT _mj_c.${qId} FROM ${convView} _mj_c WHERE ${convWhere})`;
    }
    if (kind === 'direct-child') {
        const qConvId = dialect.QuoteIdentifier('ConversationID');
        return `${qConvId} IN (SELECT _mj_c.${qId} FROM ${convView} _mj_c WHERE ${convWhere})`;
    }
    if (kind === 'detail-child') {
        const detailView = quoteEntityView(provider, dialect, 'MJ: Conversation Details', 'vwConversationDetails');
        const qDetailId = dialect.QuoteIdentifier('ConversationDetailID');
        const qConvId = dialect.QuoteIdentifier('ConversationID');
        return (
            `${qDetailId} IN (SELECT _mj_cd.${qId} FROM ${detailView} _mj_cd ` +
            `INNER JOIN ${convView} _mj_c ON _mj_c.${qId} = _mj_cd.${qConvId} ` +
            `WHERE ${convWhere})`
        );
    }
    return '1 = 0';
}
