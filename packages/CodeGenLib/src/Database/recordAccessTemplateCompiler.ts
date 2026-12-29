/**
 * Canonical Dual-Dialect Record Access Predicate & Polymorphic Attachment Template Compiler
 * (Plan §§5.3, 6.1, 7 Slice 3).
 *
 * Single source of truth generating synchronized SQL Server + PostgreSQL `Native / Native`
 * predicates for:
 * 1. Upstream polymorphic anchor entities (`GeneratePolymorphicAttachmentFilter`) with
 *    deterministic `-- @mj-rls-template-hash:` drift detection (`--check-rls-templates`).
 * 2. Downstream domain records (`CompileRecordGrantAccessPredicate`), including direct
 *    `RecordAccessGrant` + `vwUserEffectivePrincipals` seeks, broadcast `Everyone`/`Public`
 *    guards (`{{IsAnonymous}} <> '1'`), same-entity `Containment` (`RecordHierarchyClosure`),
 *    and cross-entity `ParentInherit` FK joins.
 */
import { createHash } from 'node:crypto';
import { EntityInfo, ParsePlatformVariants, RowLevelSecurityFilterInfo, SHARED_ANONYMOUS_USER_ID } from '@memberjunction/core';
import {
    BuildRLSFilterCatalogFromMetadata,
    BuildRLSFilterEntitySchema,
    IsRLSHelperViewSourceEntity,
} from '@memberjunction/generic-database-provider';
import {
    CompileConditionRulesSql,
    FormatValidatedSqlAliasPrefix,
    RECORD_ACCESS_KEY_MAX_LENGTH,
    ScreenRoleRowFilterText,
    ValidateEntityAccessPolicyMetadata,
    ValidateEntityFieldHierarchyConfig,
    ValidateSqlAliasOrThrow,
    ValidateSqlIdentifierOrThrow,
    type EntityAccessPolicyInput,
    type ValidatedEntityAccessPolicy,
} from '@memberjunction/core-entities-server';
import { IndexByUUID, IsValidUUID, UUIDSet, UUIDsEqual, ordinalCompare } from '@memberjunction/global';
import { GetDialect, type DatabasePlatform } from '@memberjunction/sql-dialect';
import {
    FindForbiddenFunctionCalls,
    FindForbiddenRLSObjectReferences,
    RLS_PLATFORM_PROFILES,
    RLS_STAMPED_TOKEN_MAP,
    RewriteFilterForNativeEnforcement,
    SqlDocument,
    type RLSFilterCatalog,
    type RLSFilterEntitySchema,
} from '@memberjunction/sql-parser';
import { MjCoreSchema } from '../Config/config';
import type { CodeGenConnection } from './codeGenDatabaseProvider';

/** Hash marker prefix embedded in template metadata & DDL comments (`-- @mj-rls-template-hash: <sha256>`). */
export const RLS_TEMPLATE_HASH_MARKER_PREFIX = '@mj-rls-template-hash:';

const CORE_ANONYMOUS_USER_ID_UPPER = SHARED_ANONYMOUS_USER_ID.toUpperCase();
const PLACEHOLDER_UUID = '00000000-0000-0000-0000-000000000000';

/** Inner table aliases emitted by {@link buildPolymorphicLinkPropagationBranch}; outer self-anchored tables must never collide. */
const RESERVED_POLYMORPHIC_INNER_ALIASES: ReadonlySet<string> = new Set([
    'te',
    'rag',
    'uep',
    'rag_b',
    'rag_f',
    'uep_f',
    'rag_fb',
    'rhc_p',
    'rhc_ca',
    'rhc_sa',
    'av_c',
    'ca',
    'al_ca',
    'ns_d',
    'rag_c',
    'uep_c',
    'rag_cb',
    'rhc_c',
    'rag_co',
    'ep',
    'ur',
    'epd',
    'urd',
    'ep_l',
    'ur_l',
    'epd_l',
    'urd_l',
    'ep_c',
    'ur_c',
    'epd_c',
    'urd_c',
    'al',
    'al_scoped',
    'te_scoped',
    'eu',
    'lt',
    'ep_op',
    'ur_op',
    'epd_op',
    'urd_op',
    'ep_lop',
    'ur_lop',
    'epd_lop',
    'urd_lop',
]);

/** Optional folder inheritance configuration (`RecordAccessGrant` on a folder container such as `MJ: Projects`). */
export interface PolymorphicFolderInheritSpec {
    readonly FolderEntityID: string;
    readonly FolderIDColumn: string;
    readonly ParentExclusionColumn?: string | null;
    readonly OptInJsonColumn: string;
    readonly OptInTrueSpellings: readonly string[];
    readonly ExcludeTypeColumn?: string | null;
    readonly ExcludeTypeValue?: string | null;
    readonly ExcludeAnchoredColumns?: readonly string[];
}

/** Typed defer-delegate condition allowing `CollectionMembershipSpec` fallback when a delegated host defers to direct/collection ACLs (e.g. `Shared` Notetaker Sessions). */
export interface PolymorphicCollectionDeferDelegateSpec {
    readonly DelegateEntityIDColumn: string;
    readonly DelegateRecordUUIDColumn: string;
    readonly DelegateEntityID: string;
    readonly PostgresDelegateEntityID?: string | null;
    readonly TargetSchema: string;
    readonly TargetTable: string;
    readonly TargetPKColumn: string;
    readonly VisibilityField: string;
    readonly DeferValues: readonly string[];
}

/** Optional collection-membership inheritance configuration (e.g., `MJ: Artifacts` via `CollectionArtifact` + `ArtifactVersion`). */
export interface PolymorphicCollectionMembershipSpec {
    readonly CollectionEntityID: string;
    readonly JunctionSchema: string;
    readonly JunctionTable: string;
    readonly JunctionCollectionIDColumn: string;
    readonly JunctionVersionIDColumn?: string | null;
    readonly VersionSchema?: string | null;
    readonly VersionTable?: string | null;
    readonly VersionTargetIDColumn?: string | null;
    readonly JunctionDirectTargetIDColumn?: string | null;
    readonly IncludeContainmentAncestors?: boolean;
    readonly GuardColumnsAnyNull?: readonly string[];
    readonly DeferDelegate?: PolymorphicCollectionDeferDelegateSpec | null;
}

const INTEGER_DB_TYPES: ReadonlySet<string> = new Set(['tinyint', 'smallint', 'int', 'integer', 'bigint', 'int2', 'int4', 'int8']);

/** Single role-bound `ReadRLSFilterID` branch inside {@link LegacyRowFilterInlineTarget}. */
export interface LegacyRowFilterRoleFilterBranch {
    readonly FilterID?: string | null;
    readonly SqlServerReadFilterSQL: string;
    readonly PostgresReadFilterSQL: string;
}

/** Optional inline `LegacyRowFilter` target branch for Option (b) Slice 4 anchor cutover. */
export interface LegacyRowFilterInlineTarget {
    readonly EntityID: string;
    readonly PostgresEntityID?: string | null;
    readonly SchemaName: string;
    readonly BaseTable: string;
    readonly PrimaryKeyColumn: string;
    readonly SqlServerReadFilterSQL?: string;
    readonly PostgresReadFilterSQL?: string;
    /** When true, gates read access on caller `EntityPermission` (`NOT EXISTS Deny`, `EXISTS Allow` with `ReadRLSFilterID IS NULL` or matching `RoleFilters`). */
    readonly CheckEntityPermissions?: boolean;
    readonly RoleFilters?: readonly LegacyRowFilterRoleFilterBranch[];
}

/** Required secondary readable target check (e.g. `RecordArtifact.ArtifactID -> Artifact`). */
export interface PolymorphicRequiredTargetSpec {
    readonly FKColumn: string;
    readonly TargetSchema: string;
    readonly TargetTable: string;
    readonly TargetPKColumn: string;
    readonly TargetAlias: string;
    readonly TargetSpec: PolymorphicAttachmentFilterSpec;
}

/** One table that links the outer row to the nested target (e.g. `ArtifactVersion.FileID` -> `ArtifactVersion.ArtifactID`). */
export interface PolymorphicSingleJoin {
    readonly SchemaName: string;
    readonly TableName: string;
    readonly Alias: string;
    readonly OuterFKColumn: string;
    readonly TargetFKColumn: string;
    /** Optional exact UUID discriminator filter on the join table (e.g. `FileEntityRecordLink.EntityID = '<ArtifactEntityID>'`). */
    readonly FilterColumn?: string | null;
    readonly FilterUUID?: string | null;
    readonly PostgresFilterUUID?: string | null;
}

/** One table on a {@link PolymorphicLinkPath}. */
export interface PolymorphicLinkHop {
    readonly SchemaName: string;
    readonly TableName: string;
    readonly Alias: string;
    /** Column matched to the outer row on the first hop, and to the previous hop's `NextColumns` after that. */
    readonly MatchColumn: string;
    /** Columns that hold the next hop's key; a match on any of them counts. The last hop has one: the target's key. */
    readonly NextColumns: readonly string[];
    readonly FilterColumn?: string | null;
    readonly FilterUUID?: string | null;
    readonly PostgresFilterUUID?: string | null;
}

/**
 * Limits a link path to users whose roles read an entity through one row filter: the entity still uses
 * `LegacyRowFilter`, no role denies the read, and a role allows it with exactly this filter. The same
 * test `LegacyRowFilterTargets` makes, for a rule that is written as a link path instead.
 */
export interface PolymorphicLinkPathRoleGate {
    readonly EntityID: string;
    readonly PostgresEntityID?: string | null;
    readonly ReadRLSFilterID: string;
}

/** One route from the outer row to the nested target, through one or more tables. */
export interface PolymorphicLinkPath {
    readonly Hops: readonly PolymorphicLinkHop[];
    readonly RoleGate?: PolymorphicLinkPathRoleGate | null;
}

/** Nested attachment target branch inside {@link PolymorphicExtraAccessBranchSpec} (e.g. `File` via `ArtifactVersion -> Artifact` or `Conversation`). */
export interface PolymorphicExtraNestedAttachmentBranch {
    readonly Kind: 'NestedAttachmentTarget';
    readonly OuterMatchColumn: string;
    readonly TargetSchema: string;
    readonly TargetTable: string;
    readonly TargetAlias: string;
    readonly TargetPKColumn: string;
    readonly SoftDeleteColumn?: string | null;
    readonly DirectMatchColumns?: readonly string[];
    readonly ViaSingleJoin?: PolymorphicSingleJoin | null;
    /**
     * Several routes from the outer row to the same target. PostgreSQL writes the target rule once for all
     * of them; SQL Server gets one branch per route (see `splitLinkPathsForPlatform`). Cannot be combined
     * with `DirectMatchColumns`, `ViaSingleJoin` or `ViaTwoHopJoin`.
     */
    readonly LinkPaths?: readonly PolymorphicLinkPath[] | null;
    readonly ViaTwoHopJoin?: {
        readonly LeafSchema: string;
        readonly LeafTable: string;
        readonly LeafAlias: string;
        readonly LeafOuterFKColumn: string;
        readonly LeafParentFKColumn: string;
        readonly ParentSchema: string;
        readonly ParentTable: string;
        readonly ParentAlias: string;
        readonly ParentPKColumn: string;
        readonly ParentTargetFKColumn: string;
    } | null;
    readonly TargetSpec: PolymorphicAttachmentFilterSpec;
}

/** Direct `RecordAccessGrant` target check on a 1-hop related table (e.g. `NotetakerSession.AudioFileID = File.ID`). */
export interface PolymorphicExtraRecordGrantBranch {
    readonly Kind: 'RecordGrantTarget';
    readonly OuterMatchColumn: string;
    readonly TargetSchema: string;
    readonly TargetTable: string;
    readonly TargetAlias: string;
    readonly TargetPKColumn: string;
    readonly TargetFKColumn: string;
    readonly TargetEntityID: string;
    readonly PostgresTargetEntityID?: string | null;
    readonly CoreSchema?: string | null;
}

/** Typed table hop inside {@link PolymorphicExtraOwnerChainBranch}. */
export interface PolymorphicOwnerChainHop {
    readonly SchemaName: string;
    readonly TableName: string;
    readonly Alias: string;
    /** On hop 0, column matching outer `OuterMatchColumn`; on subsequent hops, column on this table joined from previous hop's `NextJoinColumn`. */
    readonly MatchLeftColumn: string;
    /** Column on this hop used to join to the next hop's `MatchLeftColumn`. */
    readonly NextJoinColumn?: string | null;
    readonly FilterEqualsColumn?: string | null;
    readonly FilterEqualsValue?: string | null;
    readonly FilterIsNullColumn?: string | null;
}

/** Multi-hop ownership chain (e.g. `AIAgentSession`, `AIAgentRunMedia -> AIAgentRun`, `AIPromptRunMedia -> AIAgentRunStep -> AIAgentRun`). */
export interface PolymorphicExtraOwnerChainBranch {
    readonly Kind: 'OwnerChain';
    readonly OuterMatchColumn: string;
    readonly Hops: readonly PolymorphicOwnerChainHop[];
    readonly OwnerColumn: string;
}

/** Catalog `EntityPermission` read check on a 1-hop related table (e.g. `BrandKitAsset.FileID = File.ID`, or multi-FK `MLTrainingSnapshot`). */
export interface PolymorphicExtraCatalogReadBranch {
    readonly Kind: 'CatalogReadCheck';
    readonly OuterMatchColumn: string;
    readonly TableSchema: string;
    readonly TableName: string;
    readonly TableAlias: string;
    readonly TableFKColumn?: string | null;
    readonly TableFKColumns?: readonly string[];
    readonly CatalogEntityID: string;
    readonly CoreSchema?: string | null;
}

/** Typed extra readability branches attached to a polymorphic anchor (e.g. `MJ: Files` non-link FK paths). */
export type PolymorphicExtraAccessBranchSpec =
    | PolymorphicExtraNestedAttachmentBranch
    | PolymorphicExtraRecordGrantBranch
    | PolymorphicExtraOwnerChainBranch
    | PolymorphicExtraCatalogReadBranch;

/** Declarative specification driving {@link GeneratePolymorphicAttachmentFilter}. */
export interface PolymorphicAttachmentFilterSpec {
    readonly AnchorEntityID: string;
    readonly PostgresAnchorEntityID?: string | null;
    readonly AnchorEntityName?: string;
    readonly AnchorTableName?: string | null;
    readonly AnchorPrimaryKeyColumn?: string;
    readonly Operation?: 'Read' | 'Update' | 'Delete' | 'Share';
    /**
     * Optional capability override for polymorphic link-propagation targets (Catalog, RecordGrant,
     * and LegacyRowFilter anchored targets). Defaults to {@link Operation} (`'Read'` when omitted).
     * Used e.g. by writable anchored Conversations/Comments (`Operation: 'Update'` on direct
     * Conversation shares, `LinkOperation: 'Read'` on anchored target entities such as `MJ: Users`
     * where readers with `CanRead` may post comments without needing `CanUpdate` on the target record).
     */
    readonly LinkOperation?: 'Read' | 'Update' | 'Delete' | 'Share';
    readonly SkipDirectGrants?: boolean;
    /** Optional create-gate mode requiring `DirectOwnerField = '{{UserID}}'` plus non-delegated `(guard cols NULL)` OR `(all guard cols NOT NULL + valid non-self delegate target)` on inserted row. */
    readonly Mode?: 'Access' | 'CreateOwnOrEditableDelegate';
    /** Optional owner column on anchor allowing `CanShare` via default entity fallback when user owns the delegated artifact (`ArtifactPermissionDelegate`). */
    readonly DefaultDelegateShareOwnerColumn?: string | null;
    readonly DirectOwnerField?: string | null;
    readonly DirectNonAnchoredGuardColumn?: string | null;
    /** Optional composite non-anchored guard (`col1 IS NULL OR col2 IS NULL ...`). Takes precedence over DirectNonAnchoredGuardColumn when non-empty. */
    readonly DirectNonAnchoredGuardColumns?: readonly string[] | null;
    readonly VisibilityField?: string | null;
    readonly InternalVisibilityValues?: readonly string[];
    readonly LinkTableSchema: string;
    readonly LinkTableName: string;
    readonly LinkFKColumn?: string | null;
    readonly IsSelfAnchoredLink?: boolean;
    readonly SelfAnchorConditionColumn?: string | null;
    readonly TargetEntityIDColumn: string;
    readonly TargetRecordIDColumn: string;
    readonly TargetRecordUUIDColumn: string;
    readonly UseContainmentOnAnchor?: boolean;
    /** True for pure polymorphic link/junction tables (`RecordArtifact`, `FileEntityRecordLink`) whose own `RecordAccessModel` remains `'LegacyRowFilter'` even after anchor cutover. */
    readonly IsJunctionLinkAnchor?: boolean;
    readonly CoreSchema?: string;
    readonly FilterID?: string;
    readonly FilterName?: string;
    readonly FilterDescription?: string;
    readonly LegacyRowFilterTargets?: readonly LegacyRowFilterInlineTarget[];
    /** Optional RecordGrant folder inheritance branch (e.g. Conversation.ProjectID -> MJ: Projects grants). */
    readonly FolderInheritSpec?: PolymorphicFolderInheritSpec | null;
    /** Optional collection-membership inheritance branch (e.g. Artifact -> ArtifactVersion -> CollectionArtifact -> Collection grants). */
    readonly CollectionMembershipSpec?: PolymorphicCollectionMembershipSpec | null;
    /** Optional required secondary target entity readability gate (e.g. `RecordArtifact.ArtifactID -> Artifact`). */
    readonly RequiredReadableTargetSpec?: PolymorphicRequiredTargetSpec | null;
    /** Optional additional typed readability paths (e.g. `MJ: Files` FK paths alongside `FileEntityRecordLink`). */
    readonly ExtraAccessBranches?: readonly PolymorphicExtraAccessBranchSpec[];
    /** Optional target EntityIDs excluded from generic link propagation (e.g. self-delegation handled by UseContainmentOnAnchor). */
    readonly ExcludeTargetEntityIDs?: readonly string[];
    /** Optional outer table alias when embedded inside a correlated parent subquery (e.g. `'c'` inside `ConversationDetail`). */
    readonly OuterTableAlias?: string | null;
}

export interface GeneratedPolymorphicAttachmentFilter {
    readonly Spec: PolymorphicAttachmentFilterSpec;
    readonly SqlServerFilterText: string;
    readonly PostgresFilterText: string;
    readonly TemplateHash: string;
    readonly TemplateHashMarker: string;
    readonly PlatformVariantsJSON: string;
}

export interface PolymorphicTemplateVerificationResult {
    readonly Matches: boolean;
    readonly ExpectedHash: string;
    readonly ActualHash: string | null;
    readonly Reasons: readonly string[];
}

export type RecordGrantAccessOperation = 'Read' | 'Create' | 'Update' | 'Delete' | 'Share';

export interface CompileRecordGrantAccessOptions {
    readonly Entity: EntityInfo;
    readonly Policies: readonly EntityAccessPolicyInput[];
    readonly AllEntities: readonly EntityInfo[];
    readonly Operation?: RecordGrantAccessOperation;
    readonly CoreSchema?: string;
    /** Optional table alias prefix when embedded inside an outer subquery (`c` -> `[c].[Col]`). */
    readonly TableAlias?: string | null;
}

export interface CompiledRecordGrantAccessPredicate {
    readonly EntityName: string;
    readonly Operation: RecordGrantAccessOperation;
    readonly SqlServerFilterText: string;
    readonly PostgresFilterText: string;
    readonly HasContainmentClosure: boolean;
    readonly ParentInheritPolicyCount: number;
}

function qIdent(platform: DatabasePlatform, name: string): string {
    return GetDialect(platform).Writer.QuoteIdentifier(name);
}

function qCol(platform: DatabasePlatform, alias: string | null, colName: string, forceQuoteAlias = false): string {
    const col = qIdent(platform, colName);
    if (!alias) {
        return col;
    }
    const validAlias = ValidateSqlAliasOrThrow(alias, 'qCol.alias')!;
    const qual =
        forceQuoteAlias || platform !== 'postgresql'
            ? qIdent(platform, validAlias)
            : FormatValidatedSqlAliasPrefix(validAlias, platform, 'qCol.alias')!;
    return `${qual}.${col}`;
}

/** An alias as written after `AS`. */
function qAlias(platform: DatabasePlatform, alias: string): string {
    const validAlias = ValidateSqlAliasOrThrow(alias, 'qAlias.alias')!;
    return platform === 'postgresql' ? validAlias : `[${validAlias}]`;
}

function qTbl(platform: DatabasePlatform, schemaName: string, tableName: string, alias?: string): string {
    const ref = GetDialect(platform).Writer.QuoteSchema(schemaName, tableName);
    if (!alias) {
        return ref;
    }
    return `${ref} AS ${qAlias(platform, alias)}`;
}

/**
 * Generates an inline, `SQLParser`-`Native`-compatible SQL expression normalizing string/arbitrary
 * record keys to match `CanonicalizeRecordKeyAndUUID` (trimming canonical whitespace, stripping
 * `'ID|<uuid>'`, lowercasing, and SHA-256 hashing `> 350`-byte keys).
 */
function buildCanonicalRecordKeySql(
    platform: DatabasePlatform,
    rawExpr: string,
    skipUuidPrefixCheck = false
): string {
    if (platform === 'postgresql') {
        const textExpr = `(${rawExpr})::text`;
        const trimmed = `btrim(${textExpr}, E' \\t\\r\\n\\f\\v\\u00a0')`;
        const norm = `lower(${trimmed})`;
        const uuidWhen = skipUuidPrefixCheck
            ? ''
            : `WHEN ${trimmed} ~* '^ID\\|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' ` +
              `THEN lower(substring(${trimmed}, 4, 36)) `;
        return (
            `(CASE ` +
            uuidWhen +
            `WHEN octet_length(convert_to(${norm}, 'UTF8')) <= ${RECORD_ACCESS_KEY_MAX_LENGTH} ` +
            `THEN ${norm} ` +
            `ELSE 'sha256:' || encode(sha256(convert_to(${norm}, 'UTF8')), 'hex') ` +
            `END)`
        );
    }

    const textExpr = `CONVERT(NVARCHAR(MAX), ${rawExpr})`;
    const trimmed = `TRIM(N' ' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM ${textExpr})`;
    const norm = `LOWER(${trimmed})`;
    const uuidWhen = skipUuidPrefixCheck
        ? ''
        : `WHEN LEN(${trimmed}) = 39 AND UPPER(LEFT(${trimmed}, 3)) = N'ID|' AND TRY_CONVERT(UNIQUEIDENTIFIER, SUBSTRING(${trimmed}, 4, 36)) IS NOT NULL ` +
          `THEN LOWER(CONVERT(NVARCHAR(36), TRY_CONVERT(UNIQUEIDENTIFIER, SUBSTRING(${trimmed}, 4, 36)))) `;
    return (
        `(CASE ` +
        uuidWhen +
        `WHEN DATALENGTH(${norm}) <= ${RECORD_ACCESS_KEY_MAX_LENGTH} ` +
        `THEN CONVERT(NVARCHAR(${RECORD_ACCESS_KEY_MAX_LENGTH}), ${norm}) ` +
        `WHEN LEN(${norm}) > ${RECORD_ACCESS_KEY_MAX_LENGTH} AND PATINDEX(N'%[' + NCHAR(128) + N'-' + NCHAR(65535) + N']%', ${norm} COLLATE Latin1_General_100_BIN2) = 0 ` +
        `THEN CONVERT(NVARCHAR(${RECORD_ACCESS_KEY_MAX_LENGTH}), N'sha256:' + LOWER(CONVERT(NVARCHAR(64), HASHBYTES('SHA2_256', CONVERT(VARCHAR(MAX), ${norm})), 2))) ` +
        `ELSE CONVERT(NVARCHAR(${RECORD_ACCESS_KEY_MAX_LENGTH}), ${norm}) ` +
        `END)`
    );
}

/** Validates a single read filter SQL fragment fail-closed against injection and non-read-only SQL. */
function validateReadFilterSqlFragment(
    rawSql: string | undefined,
    tableAlias: string,
    schemaName: string,
    baseTable: string,
    label: string,
    platform: DatabasePlatform
): string[] {
    const errors: string[] = [];
    if (typeof rawSql !== 'string' || rawSql.trim().length === 0) {
        return [`${label}: read filter SQL must be non-empty.`];
    }

    errors.push(...ScreenRoleRowFilterText(rawSql).map((e) => `${label}: ${e}`));

    // Reject bare or literal-embedded {{Token}} patterns and unregistered tokens
    let i = 0;
    let substituted = '';
    while (i < rawSql.length) {
        if (rawSql[i] === "'") {
            const quotedToken = /^'\{\{([A-Za-z0-9_]+)\}\}'/.exec(rawSql.slice(i));
            if (quotedToken && rawSql[i + quotedToken[0].length] !== "'") {
                const tok = quotedToken[1];
                if (!(tok in RLS_STAMPED_TOKEN_MAP)) {
                    errors.push(`${label}: token '{{${tok}}}' is not supported in native RLS expressions.`);
                }
                substituted += `'${PLACEHOLDER_UUID}'`;
                i += quotedToken[0].length;
                continue;
            }
            let end = i + 1;
            while (end < rawSql.length) {
                if (rawSql[end] === "'" && rawSql[end + 1] === "'") {
                    end += 2;
                } else if (rawSql[end] === "'") {
                    end++;
                    break;
                } else {
                    end++;
                }
            }
            const lit = rawSql.slice(i, end);
            if (/\{\{[A-Za-z0-9_]+\}\}/.test(lit)) {
                errors.push(`${label}: embedded token inside larger string literal is forbidden.`);
            }
            substituted += lit;
            i = end;
            continue;
        }
        if (rawSql[i] === '{' && rawSql[i + 1] === '{') {
            errors.push(`${label}: unquoted bare {{Token}} is forbidden; wrap tokens as '{{Token}}'.`);
        }
        substituted += rawSql[i];
        i++;
    }

    const parserDialect = RLS_PLATFORM_PROFILES[platform].Dialect;
    const forbiddenFns = FindForbiddenFunctionCalls(substituted, parserDialect);
    if (forbiddenFns.length > 0) {
        errors.push(`${label}: forbidden function(s) detected: ${forbiddenFns.join(', ')}.`);
    }
    const forbiddenObjs = FindForbiddenRLSObjectReferences(substituted, parserDialect);
    if (forbiddenObjs.length > 0) {
        errors.push(`${label}: forbidden RLS object reference(s) detected: ${forbiddenObjs.join(', ')}.`);
    }

    const synthetic = `SELECT 1 FROM ${qTbl(platform, schemaName, baseTable, tableAlias)} WHERE (${substituted})`;
    if (/^lt_\d+(?:_\d+)?$/i.test(tableAlias)) {
        const expectedAlias = tableAlias.toLowerCase();
        for (const match of substituted.matchAll(/\b(lt_\d+(?:_\d+)?)\b/gi)) {
            if (match[1].toLowerCase() !== expectedAlias) {
                errors.push(`${label}: mismatched table alias '${match[1]}' (expected '${tableAlias}').`);
            }
        }
    }
    const doc = SqlDocument.Parse(synthetic, parserDialect);
    if (!doc.IsComplete) {
        errors.push(`${label}: failed SQL parsing cleanly.`);
    } else {
        if (doc.HasStackedStatements().Value) {
            errors.push(`${label}: stacked SQL statements are forbidden.`);
        }
        const ro = doc.IsReadOnly().Value;
        if (!ro.IsReadOnly) {
            errors.push(`${label}: filter SQL must be strictly read-only (${ro.Reason ?? 'write detected'}).`);
        }
    }

    return errors;
}

/** Validates a `LegacyRowFilterTargets` entry's raw platform predicate(s) fail-closed against injection and non-read-only SQL. */
function validateLegacyRowFilterTargetSql(
    target: LegacyRowFilterInlineTarget,
    index: number,
    platform: DatabasePlatform
): string[] {
    const usesRolePermissions = Boolean(target.CheckEntityPermissions || target.RoleFilters !== undefined);
    if (!usesRolePermissions) {
        const rawSql = platform === 'postgresql' ? target.PostgresReadFilterSQL : target.SqlServerReadFilterSQL;
        const label = `LegacyRowFilterTargets[${index}] (${target.SchemaName}.${target.BaseTable}) [${platform}]`;
        return validateReadFilterSqlFragment(rawSql, `lt_${index}`, target.SchemaName, target.BaseTable, label, platform);
    }

    const errors: string[] = [];
    const roleFilters = target.RoleFilters ?? [];
    for (let rfIdx = 0; rfIdx < roleFilters.length; rfIdx++) {
        const rf = roleFilters[rfIdx];
        if (rf.FilterID !== undefined && rf.FilterID !== null && !IsValidUUID(rf.FilterID)) {
            errors.push(
                `LegacyRowFilterTargets[${index}].RoleFilters[${rfIdx}].FilterID '${String(rf.FilterID)}' is not a valid UUID.`
            );
        }
        const rawSql = platform === 'postgresql' ? rf.PostgresReadFilterSQL : rf.SqlServerReadFilterSQL;
        const label = `LegacyRowFilterTargets[${index}].RoleFilters[${rfIdx}] (${target.SchemaName}.${target.BaseTable}) [${platform}]`;
        errors.push(
            ...validateReadFilterSqlFragment(rawSql, `lt_${index}_${rfIdx}`, target.SchemaName, target.BaseTable, label, platform)
        );
    }
    return errors;
}

/** Validates every identifier, UUID, reserved-alias rule, and raw filter SQL inside {@link PolymorphicAttachmentFilterSpec}. */
function validatePolymorphicAttachmentSpec(spec: PolymorphicAttachmentFilterSpec): void {
    if (!IsValidUUID(spec.AnchorEntityID)) {
        throw new Error(`GeneratePolymorphicAttachmentFilter: invalid AnchorEntityID '${String(spec.AnchorEntityID)}'.`);
    }
    if (spec.PostgresAnchorEntityID && !IsValidUUID(spec.PostgresAnchorEntityID)) {
        throw new Error(
            `GeneratePolymorphicAttachmentFilter: invalid PostgresAnchorEntityID '${String(spec.PostgresAnchorEntityID)}'.`
        );
    }
    ValidateSqlIdentifierOrThrow(spec.CoreSchema?.trim() || '__mj', 'PolymorphicAttachmentFilterSpec.CoreSchema');
    ValidateSqlIdentifierOrThrow(
        spec.AnchorPrimaryKeyColumn?.trim() || 'ID',
        'PolymorphicAttachmentFilterSpec.AnchorPrimaryKeyColumn'
    );
    ValidateSqlIdentifierOrThrow(spec.LinkTableSchema, 'PolymorphicAttachmentFilterSpec.LinkTableSchema');
    const linkTableName = ValidateSqlIdentifierOrThrow(spec.LinkTableName, 'PolymorphicAttachmentFilterSpec.LinkTableName');
    ValidateSqlIdentifierOrThrow(spec.TargetEntityIDColumn, 'PolymorphicAttachmentFilterSpec.TargetEntityIDColumn');
    ValidateSqlIdentifierOrThrow(spec.TargetRecordIDColumn, 'PolymorphicAttachmentFilterSpec.TargetRecordIDColumn');
    ValidateSqlIdentifierOrThrow(spec.TargetRecordUUIDColumn, 'PolymorphicAttachmentFilterSpec.TargetRecordUUIDColumn');

    if (spec.DirectOwnerField && spec.DirectOwnerField.trim().length > 0) {
        ValidateSqlIdentifierOrThrow(spec.DirectOwnerField, 'PolymorphicAttachmentFilterSpec.DirectOwnerField');
    }
    if (
        spec.Operation !== undefined &&
        spec.Operation !== 'Read' &&
        spec.Operation !== 'Update' &&
        spec.Operation !== 'Delete' &&
        spec.Operation !== 'Share'
    ) {
        throw new Error(`GeneratePolymorphicAttachmentFilter: unsupported Operation '${String(spec.Operation)}'.`);
    }
    if (spec.Mode !== undefined && spec.Mode !== 'Access' && spec.Mode !== 'CreateOwnOrEditableDelegate') {
        throw new Error(`GeneratePolymorphicAttachmentFilter: unsupported Mode '${String(spec.Mode)}'.`);
    }
    if (spec.Mode === 'CreateOwnOrEditableDelegate') {
        if (!spec.DirectOwnerField || spec.DirectOwnerField.trim().length === 0) {
            throw new Error('GeneratePolymorphicAttachmentFilter: DirectOwnerField is required for Mode=CreateOwnOrEditableDelegate.');
        }
        const gCols =
            spec.DirectNonAnchoredGuardColumns && spec.DirectNonAnchoredGuardColumns.length > 0
                ? spec.DirectNonAnchoredGuardColumns
                : spec.DirectNonAnchoredGuardColumn
                  ? [spec.DirectNonAnchoredGuardColumn]
                  : [];
        if (gCols.length === 0) {
            throw new Error(
                'GeneratePolymorphicAttachmentFilter: DirectNonAnchoredGuardColumn(s) required for Mode=CreateOwnOrEditableDelegate.'
            );
        }
        if (!spec.OuterTableAlias?.trim() && !spec.IsSelfAnchoredLink && !spec.AnchorTableName?.trim()) {
            throw new Error(
                'GeneratePolymorphicAttachmentFilter: Mode=CreateOwnOrEditableDelegate requires OuterTableAlias, IsSelfAnchoredLink, or AnchorTableName.'
            );
        }
    }
    if (spec.DefaultDelegateShareOwnerColumn && spec.DefaultDelegateShareOwnerColumn.trim().length > 0) {
        ValidateSqlIdentifierOrThrow(
            spec.DefaultDelegateShareOwnerColumn,
            'PolymorphicAttachmentFilterSpec.DefaultDelegateShareOwnerColumn'
        );
        if (!spec.OuterTableAlias?.trim() && !spec.IsSelfAnchoredLink && !spec.AnchorTableName?.trim()) {
            throw new Error(
                'GeneratePolymorphicAttachmentFilter: DefaultDelegateShareOwnerColumn requires OuterTableAlias, IsSelfAnchoredLink, or AnchorTableName.'
            );
        }
    }
    if (spec.DirectNonAnchoredGuardColumn && spec.DirectNonAnchoredGuardColumn.trim().length > 0) {
        ValidateSqlIdentifierOrThrow(
            spec.DirectNonAnchoredGuardColumn,
            'PolymorphicAttachmentFilterSpec.DirectNonAnchoredGuardColumn'
        );
    }
    for (let i = 0; i < (spec.DirectNonAnchoredGuardColumns ?? []).length; i++) {
        ValidateSqlIdentifierOrThrow(
            spec.DirectNonAnchoredGuardColumns![i],
            `PolymorphicAttachmentFilterSpec.DirectNonAnchoredGuardColumns[${i}]`
        );
    }
    if (spec.FolderInheritSpec) {
        const fi = spec.FolderInheritSpec;
        if (!IsValidUUID(fi.FolderEntityID)) {
            throw new Error(`GeneratePolymorphicAttachmentFilter: invalid FolderInheritSpec.FolderEntityID '${String(fi.FolderEntityID)}'.`);
        }
        ValidateSqlIdentifierOrThrow(fi.FolderIDColumn, 'FolderInheritSpec.FolderIDColumn');
        if (fi.ParentExclusionColumn && fi.ParentExclusionColumn.trim().length > 0) {
            ValidateSqlIdentifierOrThrow(fi.ParentExclusionColumn, 'FolderInheritSpec.ParentExclusionColumn');
        }
        ValidateSqlIdentifierOrThrow(fi.OptInJsonColumn, 'FolderInheritSpec.OptInJsonColumn');
        if (!Array.isArray(fi.OptInTrueSpellings) || fi.OptInTrueSpellings.length === 0 || fi.OptInTrueSpellings.some((s) => !s || s.trim().length === 0)) {
            throw new Error('GeneratePolymorphicAttachmentFilter: FolderInheritSpec.OptInTrueSpellings must contain at least one non-empty pattern.');
        }
        if (fi.ExcludeTypeColumn && fi.ExcludeTypeColumn.trim().length > 0) {
            ValidateSqlIdentifierOrThrow(fi.ExcludeTypeColumn, 'FolderInheritSpec.ExcludeTypeColumn');
            if (!fi.ExcludeTypeValue || fi.ExcludeTypeValue.trim().length === 0) {
                throw new Error('GeneratePolymorphicAttachmentFilter: FolderInheritSpec.ExcludeTypeValue is required when ExcludeTypeColumn is set.');
            }
        }
        for (let i = 0; i < (fi.ExcludeAnchoredColumns ?? []).length; i++) {
            ValidateSqlIdentifierOrThrow(fi.ExcludeAnchoredColumns![i], `FolderInheritSpec.ExcludeAnchoredColumns[${i}]`);
        }
    }
    if (spec.CollectionMembershipSpec) {
        const cm = spec.CollectionMembershipSpec;
        if (!IsValidUUID(cm.CollectionEntityID)) {
            throw new Error(
                `GeneratePolymorphicAttachmentFilter: invalid CollectionMembershipSpec.CollectionEntityID '${String(cm.CollectionEntityID)}'.`
            );
        }
        ValidateSqlIdentifierOrThrow(cm.JunctionSchema, 'CollectionMembershipSpec.JunctionSchema');
        ValidateSqlIdentifierOrThrow(cm.JunctionTable, 'CollectionMembershipSpec.JunctionTable');
        ValidateSqlIdentifierOrThrow(cm.JunctionCollectionIDColumn, 'CollectionMembershipSpec.JunctionCollectionIDColumn');
        const hasVersionPath = Boolean(
            cm.JunctionVersionIDColumn?.trim() &&
                cm.VersionSchema?.trim() &&
                cm.VersionTable?.trim() &&
                cm.VersionTargetIDColumn?.trim()
        );
        const hasDirectPath = Boolean(cm.JunctionDirectTargetIDColumn?.trim());
        if (!hasVersionPath && !hasDirectPath) {
            throw new Error(
                'GeneratePolymorphicAttachmentFilter: CollectionMembershipSpec requires either JunctionVersionIDColumn+VersionSchema+VersionTable+VersionTargetIDColumn or JunctionDirectTargetIDColumn.'
            );
        }
        if (cm.JunctionVersionIDColumn?.trim()) {
            ValidateSqlIdentifierOrThrow(cm.JunctionVersionIDColumn, 'CollectionMembershipSpec.JunctionVersionIDColumn');
        }
        if (cm.VersionSchema?.trim()) {
            ValidateSqlIdentifierOrThrow(cm.VersionSchema, 'CollectionMembershipSpec.VersionSchema');
        }
        if (cm.VersionTable?.trim()) {
            ValidateSqlIdentifierOrThrow(cm.VersionTable, 'CollectionMembershipSpec.VersionTable');
        }
        if (cm.VersionTargetIDColumn?.trim()) {
            ValidateSqlIdentifierOrThrow(cm.VersionTargetIDColumn, 'CollectionMembershipSpec.VersionTargetIDColumn');
        }
        if (cm.JunctionDirectTargetIDColumn?.trim()) {
            ValidateSqlIdentifierOrThrow(cm.JunctionDirectTargetIDColumn, 'CollectionMembershipSpec.JunctionDirectTargetIDColumn');
        }
        for (let i = 0; i < (cm.GuardColumnsAnyNull ?? []).length; i++) {
            ValidateSqlIdentifierOrThrow(cm.GuardColumnsAnyNull![i], `CollectionMembershipSpec.GuardColumnsAnyNull[${i}]`);
        }
        if (cm.DeferDelegate) {
            const dd = cm.DeferDelegate;
            if (!IsValidUUID(dd.DelegateEntityID)) {
                throw new Error(
                    `GeneratePolymorphicAttachmentFilter: invalid CollectionMembershipSpec.DeferDelegate.DelegateEntityID '${String(dd.DelegateEntityID)}'.`
                );
            }
            if (dd.PostgresDelegateEntityID && !IsValidUUID(dd.PostgresDelegateEntityID)) {
                throw new Error(
                    `GeneratePolymorphicAttachmentFilter: invalid CollectionMembershipSpec.DeferDelegate.PostgresDelegateEntityID '${String(dd.PostgresDelegateEntityID)}'.`
                );
            }
            ValidateSqlIdentifierOrThrow(dd.DelegateEntityIDColumn, 'DeferDelegate.DelegateEntityIDColumn');
            ValidateSqlIdentifierOrThrow(dd.DelegateRecordUUIDColumn, 'DeferDelegate.DelegateRecordUUIDColumn');
            ValidateSqlIdentifierOrThrow(dd.TargetSchema, 'DeferDelegate.TargetSchema');
            ValidateSqlIdentifierOrThrow(dd.TargetTable, 'DeferDelegate.TargetTable');
            ValidateSqlIdentifierOrThrow(dd.TargetPKColumn, 'DeferDelegate.TargetPKColumn');
            ValidateSqlIdentifierOrThrow(dd.VisibilityField, 'DeferDelegate.VisibilityField');
            if (!Array.isArray(dd.DeferValues) || dd.DeferValues.length === 0 || dd.DeferValues.some((v) => !v || v.trim().length === 0)) {
                throw new Error(
                    'GeneratePolymorphicAttachmentFilter: CollectionMembershipSpec.DeferDelegate.DeferValues must contain at least one non-empty value.'
                );
            }
        }
    }
    if (spec.RequiredReadableTargetSpec) {
        const rq = spec.RequiredReadableTargetSpec;
        ValidateSqlIdentifierOrThrow(rq.FKColumn, 'RequiredReadableTargetSpec.FKColumn');
        ValidateSqlIdentifierOrThrow(rq.TargetSchema, 'RequiredReadableTargetSpec.TargetSchema');
        ValidateSqlIdentifierOrThrow(rq.TargetTable, 'RequiredReadableTargetSpec.TargetTable');
        ValidateSqlIdentifierOrThrow(rq.TargetPKColumn, 'RequiredReadableTargetSpec.TargetPKColumn');
        const rqAlias = ValidateSqlAliasOrThrow(rq.TargetAlias, 'RequiredReadableTargetSpec.TargetAlias')!;
        if (RESERVED_POLYMORPHIC_INNER_ALIASES.has(rqAlias.toLowerCase()) || /^lt_\d+(?:_\d+)?$/i.test(rqAlias)) {
            throw new Error(`GeneratePolymorphicAttachmentFilter: RequiredReadableTargetSpec.TargetAlias '${rqAlias}' collides with an internal predicate alias.`);
        }
        if (rq.TargetSpec.RequiredReadableTargetSpec || (rq.TargetSpec.ExtraAccessBranches && rq.TargetSpec.ExtraAccessBranches.length > 0)) {
            throw new Error('GeneratePolymorphicAttachmentFilter: RequiredReadableTargetSpec.TargetSpec must not nest RequiredReadableTargetSpec or ExtraAccessBranches.');
        }
        validatePolymorphicAttachmentSpec({ ...rq.TargetSpec, OuterTableAlias: rq.TargetAlias });
    }
    for (let bIdx = 0; bIdx < (spec.ExtraAccessBranches ?? []).length; bIdx++) {
        const b = spec.ExtraAccessBranches![bIdx];
        const prefix = `ExtraAccessBranches[${bIdx}]`;
        ValidateSqlIdentifierOrThrow(b.OuterMatchColumn, `${prefix}.OuterMatchColumn`);
        if (b.Kind === 'NestedAttachmentTarget') {
            ValidateSqlIdentifierOrThrow(b.TargetSchema, `${prefix}.TargetSchema`);
            ValidateSqlIdentifierOrThrow(b.TargetTable, `${prefix}.TargetTable`);
            ValidateSqlAliasOrThrow(b.TargetAlias, `${prefix}.TargetAlias`);
            ValidateSqlIdentifierOrThrow(b.TargetPKColumn, `${prefix}.TargetPKColumn`);
            if (b.SoftDeleteColumn?.trim()) {
                ValidateSqlIdentifierOrThrow(b.SoftDeleteColumn, `${prefix}.SoftDeleteColumn`);
            }
            for (const c of b.DirectMatchColumns ?? []) {
                ValidateSqlIdentifierOrThrow(c, `${prefix}.DirectMatchColumns`);
            }
            if (b.ViaSingleJoin) {
                validateSingleJoin(b.ViaSingleJoin, `${prefix}.ViaSingleJoin`);
            }
            const linkPaths = b.LinkPaths ?? [];
            linkPaths.forEach((path, pathIdx) => validateLinkPath(path, `${prefix}.LinkPaths[${pathIdx}]`));
            if (linkPaths.length > 0 && (b.DirectMatchColumns?.length || b.ViaSingleJoin || b.ViaTwoHopJoin)) {
                throw new Error(
                    `GeneratePolymorphicAttachmentFilter: ${prefix}.LinkPaths cannot be combined with DirectMatchColumns, ViaSingleJoin or ViaTwoHopJoin.`
                );
            }
            if (b.ViaTwoHopJoin) {
                const th = b.ViaTwoHopJoin;
                ValidateSqlIdentifierOrThrow(th.LeafSchema, `${prefix}.ViaTwoHopJoin.LeafSchema`);
                ValidateSqlIdentifierOrThrow(th.LeafTable, `${prefix}.ViaTwoHopJoin.LeafTable`);
                ValidateSqlAliasOrThrow(th.LeafAlias, `${prefix}.ViaTwoHopJoin.LeafAlias`);
                ValidateSqlIdentifierOrThrow(th.LeafOuterFKColumn, `${prefix}.ViaTwoHopJoin.LeafOuterFKColumn`);
                ValidateSqlIdentifierOrThrow(th.LeafParentFKColumn, `${prefix}.ViaTwoHopJoin.LeafParentFKColumn`);
                ValidateSqlIdentifierOrThrow(th.ParentSchema, `${prefix}.ViaTwoHopJoin.ParentSchema`);
                ValidateSqlIdentifierOrThrow(th.ParentTable, `${prefix}.ViaTwoHopJoin.ParentTable`);
                ValidateSqlAliasOrThrow(th.ParentAlias, `${prefix}.ViaTwoHopJoin.ParentAlias`);
                ValidateSqlIdentifierOrThrow(th.ParentPKColumn, `${prefix}.ViaTwoHopJoin.ParentPKColumn`);
                ValidateSqlIdentifierOrThrow(th.ParentTargetFKColumn, `${prefix}.ViaTwoHopJoin.ParentTargetFKColumn`);
            }
            if (!b.DirectMatchColumns?.length && !b.ViaSingleJoin && !b.ViaTwoHopJoin && linkPaths.length === 0) {
                throw new Error(`GeneratePolymorphicAttachmentFilter: ${prefix} requires at least one match/join path.`);
            }
            if (b.TargetSpec.RequiredReadableTargetSpec || (b.TargetSpec.ExtraAccessBranches && b.TargetSpec.ExtraAccessBranches.length > 0)) {
                throw new Error(`GeneratePolymorphicAttachmentFilter: ${prefix}.TargetSpec must not nest RequiredReadableTargetSpec or ExtraAccessBranches.`);
            }
            validatePolymorphicAttachmentSpec({ ...b.TargetSpec, OuterTableAlias: b.TargetAlias });
        } else if (b.Kind === 'RecordGrantTarget') {
            ValidateSqlIdentifierOrThrow(b.TargetSchema, `${prefix}.TargetSchema`);
            ValidateSqlIdentifierOrThrow(b.TargetTable, `${prefix}.TargetTable`);
            ValidateSqlAliasOrThrow(b.TargetAlias, `${prefix}.TargetAlias`);
            ValidateSqlIdentifierOrThrow(b.TargetPKColumn, `${prefix}.TargetPKColumn`);
            ValidateSqlIdentifierOrThrow(b.TargetFKColumn, `${prefix}.TargetFKColumn`);
            if (!IsValidUUID(b.TargetEntityID)) {
                throw new Error(`GeneratePolymorphicAttachmentFilter: invalid ${prefix}.TargetEntityID '${String(b.TargetEntityID)}'.`);
            }
            if (b.PostgresTargetEntityID && !IsValidUUID(b.PostgresTargetEntityID)) {
                throw new Error(
                    `GeneratePolymorphicAttachmentFilter: invalid ${prefix}.PostgresTargetEntityID '${String(b.PostgresTargetEntityID)}'.`
                );
            }
            if (b.CoreSchema?.trim()) {
                ValidateSqlIdentifierOrThrow(b.CoreSchema, `${prefix}.CoreSchema`);
            }
        } else if (b.Kind === 'OwnerChain') {
            ValidateSqlIdentifierOrThrow(b.OwnerColumn, `${prefix}.OwnerColumn`);
            if (!Array.isArray(b.Hops) || b.Hops.length === 0) {
                throw new Error(`GeneratePolymorphicAttachmentFilter: ${prefix}.Hops must contain at least one hop.`);
            }
            for (let hIdx = 0; hIdx < b.Hops.length; hIdx++) {
                const h = b.Hops[hIdx];
                ValidateSqlIdentifierOrThrow(h.SchemaName, `${prefix}.Hops[${hIdx}].SchemaName`);
                ValidateSqlIdentifierOrThrow(h.TableName, `${prefix}.Hops[${hIdx}].TableName`);
                ValidateSqlAliasOrThrow(h.Alias, `${prefix}.Hops[${hIdx}].Alias`);
                ValidateSqlIdentifierOrThrow(h.MatchLeftColumn, `${prefix}.Hops[${hIdx}].MatchLeftColumn`);
                if (h.NextJoinColumn?.trim()) {
                    ValidateSqlIdentifierOrThrow(h.NextJoinColumn, `${prefix}.Hops[${hIdx}].NextJoinColumn`);
                }
                if (hIdx < b.Hops.length - 1 && !h.NextJoinColumn?.trim()) {
                    throw new Error(`GeneratePolymorphicAttachmentFilter: ${prefix}.Hops[${hIdx}].NextJoinColumn is required before subsequent hop.`);
                }
                if (h.FilterEqualsColumn?.trim()) {
                    ValidateSqlIdentifierOrThrow(h.FilterEqualsColumn, `${prefix}.Hops[${hIdx}].FilterEqualsColumn`);
                    if (h.FilterEqualsValue === undefined || h.FilterEqualsValue === null) {
                        throw new Error(`GeneratePolymorphicAttachmentFilter: ${prefix}.Hops[${hIdx}].FilterEqualsValue is required when FilterEqualsColumn is set.`);
                    }
                }
                if (h.FilterIsNullColumn?.trim()) {
                    ValidateSqlIdentifierOrThrow(h.FilterIsNullColumn, `${prefix}.Hops[${hIdx}].FilterIsNullColumn`);
                }
            }
        } else if (b.Kind === 'CatalogReadCheck') {
            ValidateSqlIdentifierOrThrow(b.TableSchema, `${prefix}.TableSchema`);
            ValidateSqlIdentifierOrThrow(b.TableName, `${prefix}.TableName`);
            ValidateSqlAliasOrThrow(b.TableAlias, `${prefix}.TableAlias`);
            const fkList = b.TableFKColumns && b.TableFKColumns.length > 0
                ? b.TableFKColumns
                : b.TableFKColumn?.trim()
                  ? [b.TableFKColumn.trim()]
                  : [];
            if (fkList.length === 0) {
                throw new Error(`GeneratePolymorphicAttachmentFilter: ${prefix} requires TableFKColumn or non-empty TableFKColumns.`);
            }
            if (fkList.length > 1 && !spec.OuterTableAlias?.trim() && !spec.AnchorTableName?.trim() && !spec.IsSelfAnchoredLink) {
                throw new Error(
                    `GeneratePolymorphicAttachmentFilter: ${prefix} with multiple TableFKColumns requires OuterTableAlias or AnchorTableName.`
                );
            }
            for (let fkIdx = 0; fkIdx < fkList.length; fkIdx++) {
                ValidateSqlIdentifierOrThrow(fkList[fkIdx], `${prefix}.TableFKColumns[${fkIdx}]`);
            }
            if (!IsValidUUID(b.CatalogEntityID)) {
                throw new Error(`GeneratePolymorphicAttachmentFilter: invalid ${prefix}.CatalogEntityID '${String(b.CatalogEntityID)}'.`);
            }
            if (b.CoreSchema?.trim()) {
                ValidateSqlIdentifierOrThrow(b.CoreSchema, `${prefix}.CoreSchema`);
            }
        }
    }
    for (let i = 0; i < (spec.ExcludeTargetEntityIDs ?? []).length; i++) {
        if (!IsValidUUID(spec.ExcludeTargetEntityIDs![i])) {
            throw new Error(
                `GeneratePolymorphicAttachmentFilter: invalid ExcludeTargetEntityIDs[${i}] '${String(spec.ExcludeTargetEntityIDs![i])}'.`
            );
        }
    }
    if (spec.AnchorTableName && spec.AnchorTableName.trim().length > 0) {
        const validAnchorTbl = ValidateSqlIdentifierOrThrow(spec.AnchorTableName, 'PolymorphicAttachmentFilterSpec.AnchorTableName');
        const lowerTbl = validAnchorTbl.toLowerCase();
        if (RESERVED_POLYMORPHIC_INNER_ALIASES.has(lowerTbl) || /^lt_\d+(?:_\d+)?$/i.test(lowerTbl)) {
            throw new Error(
                `GeneratePolymorphicAttachmentFilter: AnchorTableName '${validAnchorTbl}' collides with an internal predicate alias.`
            );
        }
    }
    if (spec.OuterTableAlias && spec.OuterTableAlias.trim().length > 0) {
        const validOuterAlias = ValidateSqlAliasOrThrow(spec.OuterTableAlias, 'PolymorphicAttachmentFilterSpec.OuterTableAlias')!;
        const lowerAlias = validOuterAlias.toLowerCase();
        if (RESERVED_POLYMORPHIC_INNER_ALIASES.has(lowerAlias) || /^lt_\d+(?:_\d+)?$/i.test(lowerAlias)) {
            throw new Error(
                `GeneratePolymorphicAttachmentFilter: OuterTableAlias '${validOuterAlias}' collides with an internal predicate alias.`
            );
        }
    }
    if (spec.VisibilityField && spec.VisibilityField.trim().length > 0) {
        ValidateSqlIdentifierOrThrow(spec.VisibilityField, 'PolymorphicAttachmentFilterSpec.VisibilityField');
    }
    if (spec.SelfAnchorConditionColumn && spec.SelfAnchorConditionColumn.trim().length > 0) {
        ValidateSqlIdentifierOrThrow(
            spec.SelfAnchorConditionColumn,
            'PolymorphicAttachmentFilterSpec.SelfAnchorConditionColumn'
        );
    }
    if (spec.IsSelfAnchoredLink) {
        const lowerTbl = linkTableName.toLowerCase();
        if (RESERVED_POLYMORPHIC_INNER_ALIASES.has(lowerTbl) || /^lt_\d+(?:_\d+)?$/i.test(lowerTbl)) {
            throw new Error(
                `GeneratePolymorphicAttachmentFilter: self-anchored LinkTableName '${linkTableName}' collides with an internal predicate alias.`
            );
        }
    } else if (spec.LinkFKColumn && spec.LinkFKColumn.trim().length > 0) {
        ValidateSqlIdentifierOrThrow(spec.LinkFKColumn, 'PolymorphicAttachmentFilterSpec.LinkFKColumn');
    }

    const legacyTargets = spec.LegacyRowFilterTargets ?? [];
    for (let idx = 0; idx < legacyTargets.length; idx++) {
        const t = legacyTargets[idx];
        if (!IsValidUUID(t.EntityID)) {
            throw new Error(`GeneratePolymorphicAttachmentFilter: LegacyRowFilterTargets[${idx}].EntityID '${String(t.EntityID)}' is not a valid UUID.`);
        }
        if (t.PostgresEntityID && !IsValidUUID(t.PostgresEntityID)) {
            throw new Error(
                `GeneratePolymorphicAttachmentFilter: LegacyRowFilterTargets[${idx}].PostgresEntityID '${String(t.PostgresEntityID)}' is not a valid UUID.`
            );
        }
        ValidateSqlIdentifierOrThrow(t.SchemaName, `LegacyRowFilterTargets[${idx}].SchemaName`);
        ValidateSqlIdentifierOrThrow(t.BaseTable, `LegacyRowFilterTargets[${idx}].BaseTable`);
        ValidateSqlIdentifierOrThrow(t.PrimaryKeyColumn, `LegacyRowFilterTargets[${idx}].PrimaryKeyColumn`);
        const sqlErrs = [
            ...validateLegacyRowFilterTargetSql(t, idx, 'sqlserver'),
            ...validateLegacyRowFilterTargetSql(t, idx, 'postgresql'),
        ];
        if (sqlErrs.length > 0) {
            throw new Error(`GeneratePolymorphicAttachmentFilter: ${sqlErrs.join('; ')}`);
        }
    }
}

function strLit(platform: DatabasePlatform, val: string): string {
    const escaped = val.replace(/'/g, "''");
    return platform === 'postgresql' ? `'${escaped}'` : `N'${escaped}'`;
}

function boolTrue(platform: DatabasePlatform): string {
    return platform === 'postgresql' ? 'TRUE' : '1';
}

function boolFalse(platform: DatabasePlatform): string {
    return platform === 'postgresql' ? 'FALSE' : '0';
}

function nowFn(platform: DatabasePlatform): string {
    return platform === 'postgresql' ? 'NOW()' : 'GETUTCDATE()';
}

function capabilityColumn(op: RecordGrantAccessOperation): 'CanRead' | 'CanUpdate' | 'CanDelete' | 'CanShare' {
    switch (op) {
        case 'Read':
            return 'CanRead';
        case 'Create':
        case 'Update':
            return 'CanUpdate';
        case 'Delete':
            return 'CanDelete';
        case 'Share':
            return 'CanShare';
    }
}

function buildGrantPrincipalOrBroadcastCondition(
    platform: DatabasePlatform,
    coreSchema: string,
    ragAlias: string,
    uepAlias: string
): string {
    const rag = (c: string): string => qCol(platform, ragAlias, c);
    const uep = (c: string): string => qCol(platform, uepAlias, c);
    return (
        `(\n` +
        `    ${indentLines(buildBroadcastCondition(platform, coreSchema, ragAlias), 4).trimStart()}\n` +
        `    OR EXISTS (\n` +
        `        SELECT 1\n` +
        `        FROM ${qTbl(platform, coreSchema, 'UserEffectivePrincipal', uepAlias)}\n` +
        `        WHERE ${uep('UserID')} = '{{UserID}}'\n` +
        `          AND ${uep('PrincipalType')} = ${rag('PrincipalType')}\n` +
        `          AND ${uep('PrincipalID')} = ${rag('PrincipalID')}\n` +
        `          AND ${uep('MaxVisibilityTier')} <= ${rag('MaxVisibilityTier')}\n` +
        `          AND (${rag('InheritUpHierarchy')} = ${boolTrue(platform)} OR ${uep('ViaHierarchy')} = ${boolFalse(platform)})\n` +
        `          AND (${uep('ExpiresAt')} IS NULL OR ${uep('ExpiresAt')} > ${nowFn(platform)})\n` +
        `    )\n` +
        `)`
    );
}

function buildBroadcastCondition(
    platform: DatabasePlatform,
    coreSchema: string,
    ragAlias: string
): string {
    const rb = (c: string): string => qCol(platform, ragAlias, c);
    const eu = (c: string): string => qCol(platform, 'eu', c);
    return (
        `(\n` +
        `    ${rb('PrincipalType')} = ${strLit(platform, 'Public')}\n` +
        `    OR (\n` +
        `        ${rb('PrincipalType')} = ${strLit(platform, 'Everyone')}\n` +
        `        AND EXISTS (\n` +
        `            SELECT 1\n` +
        `            FROM ${qTbl(platform, coreSchema, 'User', 'eu')}\n` +
        `            WHERE ${eu('ID')} = '{{UserID}}'\n` +
        `              AND ${eu('ID')} <> '${CORE_ANONYMOUS_USER_ID_UPPER}'\n` +
        `              AND '{{IsAnonymous}}' <> '1'\n` +
        `        )\n` +
        `    )\n` +
        `)`
    );
}

function indentLines(text: string, spaces: number): string {
    const pad = ' '.repeat(spaces);
    return text
        .split('\n')
        .map((line) => (line.length > 0 ? `${pad}${line}` : line))
        .join('\n');
}

/**
 * Collapses redundant multi-line indentation and consecutive whitespace outside SQL string literals
 * to single spaces so compiled RLS predicates stay compact and well under SQL Server query-plan
 * memory limits (preventing Msg 8623 on nested views like `vwArtifactVersions`).
 */
function compactGeneratedSql(sql: string): string {
    const out: string[] = [];
    let i = 0;
    let pendingSpace = false;
    while (i < sql.length) {
        const ch = sql[i];
        if (ch === "'") {
            if (pendingSpace && out.length > 0) {
                out.push(' ');
            }
            pendingSpace = false;
            const start = i;
            i++;
            while (i < sql.length) {
                if (sql[i] === "'" && sql[i + 1] === "'") {
                    i += 2;
                } else if (sql[i] === "'") {
                    i++;
                    break;
                } else {
                    i++;
                }
            }
            out.push(sql.slice(start, i));
            continue;
        }
        if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
            pendingSpace = true;
            i++;
            continue;
        }
        if (pendingSpace && out.length > 0) {
            const prev = out[out.length - 1];
            const prevLast = prev[prev.length - 1];
            if (prevLast !== '(' && ch !== ')' && ch !== ',') {
                out.push(' ');
            }
        }
        pendingSpace = false;
        out.push(ch);
        i++;
    }
    return out.join('');
}

/** Formats `-- @mj-rls-template-hash: <hash>` for SQL DDL scripts and verification logs. */
export function FormatRLSTemplateHashComment(hash: string): string {
    return `-- ${RLS_TEMPLATE_HASH_MARKER_PREFIX} ${hash}`;
}

/** Extracts `@mj-rls-template-hash:` from either SQL comment lines or `PlatformVariants` JSON. */
export function ExtractRLSTemplateHash(source: string | null | undefined): string | null {
    if (!source || source.trim().length === 0) {
        return null;
    }
    const commentMatch = /@mj-rls-template-hash:\s*([a-f0-9]{64})/i.exec(source);
    if (commentMatch) {
        return commentMatch[1].toLowerCase();
    }
    try {
        const parsed = JSON.parse(source) as {
            _meta?: { templateHash?: unknown; templateMarker?: unknown };
        };
        if (typeof parsed?._meta?.templateHash === 'string' && /^[a-f0-9]{64}$/i.test(parsed._meta.templateHash)) {
            return parsed._meta.templateHash.toLowerCase();
        }
        if (typeof parsed?._meta?.templateMarker === 'string') {
            const m = /@mj-rls-template-hash:\s*([a-f0-9]{64})/i.exec(parsed._meta.templateMarker);
            if (m) {
                return m[1].toLowerCase();
            }
        }
    } catch {
        // Non-JSON raw SQL without matching marker
    }
    return null;
}

type EntityIDFilter = Pick<PolymorphicSingleJoin, 'FilterColumn' | 'FilterUUID' | 'PostgresFilterUUID'>;

function validateEntityIDFilter(filter: EntityIDFilter, prefix: string): void {
    if (!filter.FilterColumn && !filter.FilterUUID) {
        return;
    }
    if (!filter.FilterColumn?.trim() || !filter.FilterUUID?.trim()) {
        throw new Error(`GeneratePolymorphicAttachmentFilter: ${prefix} FilterColumn and FilterUUID must both be set.`);
    }
    ValidateSqlIdentifierOrThrow(filter.FilterColumn, `${prefix}.FilterColumn`);
    requireUUID(filter.FilterUUID, `${prefix}.FilterUUID`);
    if (filter.PostgresFilterUUID) {
        requireUUID(filter.PostgresFilterUUID, `${prefix}.PostgresFilterUUID`);
    }
}

function requireUUID(value: string, label: string): void {
    if (!IsValidUUID(value)) {
        throw new Error(`GeneratePolymorphicAttachmentFilter: invalid ${label} '${String(value)}'.`);
    }
}

function validateSingleJoin(join: PolymorphicSingleJoin, prefix: string): void {
    ValidateSqlIdentifierOrThrow(join.SchemaName, `${prefix}.SchemaName`);
    ValidateSqlIdentifierOrThrow(join.TableName, `${prefix}.TableName`);
    ValidateSqlAliasOrThrow(join.Alias, `${prefix}.Alias`);
    ValidateSqlIdentifierOrThrow(join.OuterFKColumn, `${prefix}.OuterFKColumn`);
    ValidateSqlIdentifierOrThrow(join.TargetFKColumn, `${prefix}.TargetFKColumn`);
    validateEntityIDFilter(join, prefix);
}

function validateLinkPath(path: PolymorphicLinkPath, prefix: string): void {
    if (path.Hops.length === 0) {
        throw new Error(`GeneratePolymorphicAttachmentFilter: ${prefix}.Hops must contain at least one hop.`);
    }
    path.Hops.forEach((hop, hopIdx) => {
        const hopPrefix = `${prefix}.Hops[${hopIdx}]`;
        ValidateSqlIdentifierOrThrow(hop.SchemaName, `${hopPrefix}.SchemaName`);
        ValidateSqlIdentifierOrThrow(hop.TableName, `${hopPrefix}.TableName`);
        ValidateSqlAliasOrThrow(hop.Alias, `${hopPrefix}.Alias`);
        ValidateSqlIdentifierOrThrow(hop.MatchColumn, `${hopPrefix}.MatchColumn`);
        const isLast = hopIdx === path.Hops.length - 1;
        if (hop.NextColumns.length === 0 || (isLast && hop.NextColumns.length > 1)) {
            throw new Error(`GeneratePolymorphicAttachmentFilter: ${hopPrefix}.NextColumns must name ${isLast ? 'exactly' : 'at least'} one column.`);
        }
        hop.NextColumns.forEach((c) => ValidateSqlIdentifierOrThrow(c, `${hopPrefix}.NextColumns`));
        validateEntityIDFilter(hop, hopPrefix);
    });
    if (path.RoleGate) {
        requireUUID(path.RoleGate.EntityID, `${prefix}.RoleGate.EntityID`);
        requireUUID(path.RoleGate.ReadRLSFilterID, `${prefix}.RoleGate.ReadRLSFilterID`);
        if (path.RoleGate.PostgresEntityID) {
            requireUUID(path.RoleGate.PostgresEntityID, `${prefix}.RoleGate.PostgresEntityID`);
        }
    }
}

function normalizeEntityIDFilter(filter: EntityIDFilter): EntityIDFilter {
    if (!filter.FilterColumn || !filter.FilterUUID) {
        return {};
    }
    return {
        FilterColumn: filter.FilterColumn,
        FilterUUID: filter.FilterUUID.toUpperCase(),
        ...(filter.PostgresFilterUUID && !UUIDsEqual(filter.PostgresFilterUUID, filter.FilterUUID)
            ? { PostgresFilterUUID: filter.PostgresFilterUUID.toUpperCase() }
            : {}),
    };
}

function normalizeSingleJoin(join: PolymorphicSingleJoin): PolymorphicSingleJoin {
    return {
        SchemaName: join.SchemaName,
        TableName: join.TableName,
        Alias: join.Alias,
        OuterFKColumn: join.OuterFKColumn,
        TargetFKColumn: join.TargetFKColumn,
        ...normalizeEntityIDFilter(join),
    };
}

function normalizeLinkPath(path: PolymorphicLinkPath): PolymorphicLinkPath {
    const gate = path.RoleGate;
    return {
        Hops: path.Hops.map((hop) => ({
            SchemaName: hop.SchemaName,
            TableName: hop.TableName,
            Alias: hop.Alias,
            MatchColumn: hop.MatchColumn,
            NextColumns: [...hop.NextColumns],
            ...normalizeEntityIDFilter(hop),
        })),
        ...(gate
            ? {
                  RoleGate: {
                      EntityID: gate.EntityID.toUpperCase(),
                      ...(gate.PostgresEntityID && !UUIDsEqual(gate.PostgresEntityID, gate.EntityID)
                          ? { PostgresEntityID: gate.PostgresEntityID.toUpperCase() }
                          : {}),
                      ReadRLSFilterID: gate.ReadRLSFilterID.toUpperCase(),
                  },
              }
            : {}),
    };
}

function normalizeExtraAccessBranch(branch: PolymorphicExtraAccessBranchSpec): PolymorphicExtraAccessBranchSpec {
    if (branch.Kind === 'NestedAttachmentTarget') {
        return {
            Kind: 'NestedAttachmentTarget',
            OuterMatchColumn: branch.OuterMatchColumn,
            TargetSchema: branch.TargetSchema,
            TargetTable: branch.TargetTable,
            TargetAlias: branch.TargetAlias,
            TargetPKColumn: branch.TargetPKColumn,
            ...(branch.SoftDeleteColumn ? { SoftDeleteColumn: branch.SoftDeleteColumn } : {}),
            ...(branch.DirectMatchColumns && branch.DirectMatchColumns.length > 0
                ? { DirectMatchColumns: [...branch.DirectMatchColumns] }
                : {}),
            ...(branch.ViaSingleJoin ? { ViaSingleJoin: normalizeSingleJoin(branch.ViaSingleJoin) } : {}),
            ...(branch.LinkPaths && branch.LinkPaths.length > 0 ? { LinkPaths: branch.LinkPaths.map(normalizeLinkPath) } : {}),
            ...(branch.ViaTwoHopJoin ? { ViaTwoHopJoin: { ...branch.ViaTwoHopJoin } } : {}),
            TargetSpec: normalizePolymorphicAttachmentSpec({
                ...branch.TargetSpec,
                OuterTableAlias: branch.TargetAlias,
            }),
        };
    }
    if (branch.Kind === 'RecordGrantTarget') {
        return {
            Kind: 'RecordGrantTarget',
            OuterMatchColumn: branch.OuterMatchColumn,
            TargetSchema: branch.TargetSchema,
            TargetTable: branch.TargetTable,
            TargetAlias: branch.TargetAlias,
            TargetPKColumn: branch.TargetPKColumn,
            TargetFKColumn: branch.TargetFKColumn,
            TargetEntityID: branch.TargetEntityID.toUpperCase(),
            ...(branch.PostgresTargetEntityID && !UUIDsEqual(branch.PostgresTargetEntityID, branch.TargetEntityID)
                ? { PostgresTargetEntityID: branch.PostgresTargetEntityID.toUpperCase() }
                : {}),
            CoreSchema: branch.CoreSchema ?? '__mj',
        };
    }
    if (branch.Kind === 'OwnerChain') {
        return {
            Kind: 'OwnerChain',
            OuterMatchColumn: branch.OuterMatchColumn,
            Hops: branch.Hops.map((h) => ({
                SchemaName: h.SchemaName,
                TableName: h.TableName,
                Alias: h.Alias,
                MatchLeftColumn: h.MatchLeftColumn,
                ...(h.NextJoinColumn ? { NextJoinColumn: h.NextJoinColumn } : {}),
                ...(h.FilterEqualsColumn ? { FilterEqualsColumn: h.FilterEqualsColumn, FilterEqualsValue: h.FilterEqualsValue ?? '' } : {}),
                ...(h.FilterIsNullColumn ? { FilterIsNullColumn: h.FilterIsNullColumn } : {}),
            })),
            OwnerColumn: branch.OwnerColumn,
        };
    }
    return {
        Kind: 'CatalogReadCheck',
        OuterMatchColumn: branch.OuterMatchColumn,
        TableSchema: branch.TableSchema,
        TableName: branch.TableName,
        TableAlias: branch.TableAlias,
        ...(branch.TableFKColumns && branch.TableFKColumns.length > 0
            ? { TableFKColumns: branch.TableFKColumns.map((c) => c.trim()) }
            : { TableFKColumn: (branch.TableFKColumn ?? '').trim() }),
        CatalogEntityID: branch.CatalogEntityID.toUpperCase(),
        CoreSchema: branch.CoreSchema ?? '__mj',
    };
}

function normalizePolymorphicAttachmentSpec(spec: PolymorphicAttachmentFilterSpec): PolymorphicAttachmentFilterSpec {
    const normalized: {
        AnchorEntityID: string;
        PostgresAnchorEntityID?: string | null;
        AnchorTableName?: string | null;
        AnchorPrimaryKeyColumn: string;
        Operation?: 'Read' | 'Update' | 'Delete' | 'Share';
        LinkOperation?: 'Read' | 'Update' | 'Delete' | 'Share';
        SkipDirectGrants?: boolean;
        Mode?: 'Access' | 'CreateOwnOrEditableDelegate';
        DefaultDelegateShareOwnerColumn?: string | null;
        DirectOwnerField: string | null;
        DirectNonAnchoredGuardColumn: string | null;
        DirectNonAnchoredGuardColumns?: readonly string[];
        VisibilityField: string | null;
        InternalVisibilityValues: readonly string[];
        LinkTableSchema: string;
        LinkTableName: string;
        LinkFKColumn: string | null;
        IsSelfAnchoredLink: boolean;
        SelfAnchorConditionColumn: string | null;
        TargetEntityIDColumn: string;
        TargetRecordIDColumn: string;
        TargetRecordUUIDColumn: string;
        UseContainmentOnAnchor: boolean;
        IsJunctionLinkAnchor?: boolean;
        CoreSchema: string;
        LegacyRowFilterTargets: readonly LegacyRowFilterInlineTarget[];
        FolderInheritSpec?: PolymorphicFolderInheritSpec;
        CollectionMembershipSpec?: PolymorphicCollectionMembershipSpec;
        RequiredReadableTargetSpec?: PolymorphicRequiredTargetSpec;
        ExtraAccessBranches?: readonly PolymorphicExtraAccessBranchSpec[];
        ExcludeTargetEntityIDs?: readonly string[];
        OuterTableAlias?: string | null;
    } = {
        AnchorEntityID: spec.AnchorEntityID.toUpperCase(),
        ...(spec.PostgresAnchorEntityID && !UUIDsEqual(spec.PostgresAnchorEntityID, spec.AnchorEntityID)
            ? { PostgresAnchorEntityID: spec.PostgresAnchorEntityID.toUpperCase() }
            : {}),
        ...(spec.AnchorTableName && spec.AnchorTableName.trim().length > 0
            ? { AnchorTableName: spec.AnchorTableName.trim() }
            : {}),
        AnchorPrimaryKeyColumn: spec.AnchorPrimaryKeyColumn ?? 'ID',
        ...(spec.Operation && spec.Operation !== 'Read' ? { Operation: spec.Operation } : {}),
        ...(spec.LinkOperation && spec.LinkOperation !== (spec.Operation ?? 'Read')
            ? { LinkOperation: spec.LinkOperation }
            : {}),
        ...(spec.SkipDirectGrants ? { SkipDirectGrants: true } : {}),
        ...(spec.Mode && spec.Mode !== 'Access' ? { Mode: spec.Mode } : {}),
        ...(spec.DefaultDelegateShareOwnerColumn && spec.DefaultDelegateShareOwnerColumn.trim().length > 0
            ? { DefaultDelegateShareOwnerColumn: spec.DefaultDelegateShareOwnerColumn.trim() }
            : {}),
        DirectOwnerField: spec.DirectOwnerField ?? null,
        DirectNonAnchoredGuardColumn: spec.DirectNonAnchoredGuardColumn ?? null,
        ...(spec.DirectNonAnchoredGuardColumns && spec.DirectNonAnchoredGuardColumns.length > 0
            ? { DirectNonAnchoredGuardColumns: [...spec.DirectNonAnchoredGuardColumns] }
            : {}),
        VisibilityField: spec.VisibilityField ?? null,
        InternalVisibilityValues: spec.InternalVisibilityValues ? [...spec.InternalVisibilityValues] : [],
        LinkTableSchema: spec.LinkTableSchema,
        LinkTableName: spec.LinkTableName,
        LinkFKColumn: spec.IsSelfAnchoredLink ? null : (spec.LinkFKColumn ?? null),
        IsSelfAnchoredLink: Boolean(spec.IsSelfAnchoredLink),
        SelfAnchorConditionColumn: spec.SelfAnchorConditionColumn ?? null,
        TargetEntityIDColumn: spec.TargetEntityIDColumn,
        TargetRecordIDColumn: spec.TargetRecordIDColumn,
        TargetRecordUUIDColumn: spec.TargetRecordUUIDColumn,
        UseContainmentOnAnchor: Boolean(spec.UseContainmentOnAnchor),
        ...(spec.IsJunctionLinkAnchor ? { IsJunctionLinkAnchor: true } : {}),
        CoreSchema: spec.CoreSchema ?? '__mj',
        LegacyRowFilterTargets: (spec.LegacyRowFilterTargets ?? []).map((t) => ({
            EntityID: t.EntityID.toUpperCase(),
            ...(t.PostgresEntityID && !UUIDsEqual(t.PostgresEntityID, t.EntityID)
                ? { PostgresEntityID: t.PostgresEntityID.toUpperCase() }
                : {}),
            SchemaName: t.SchemaName,
            BaseTable: t.BaseTable,
            PrimaryKeyColumn: t.PrimaryKeyColumn,
            ...(t.SqlServerReadFilterSQL !== undefined ? { SqlServerReadFilterSQL: t.SqlServerReadFilterSQL } : {}),
            ...(t.PostgresReadFilterSQL !== undefined ? { PostgresReadFilterSQL: t.PostgresReadFilterSQL } : {}),
            ...(t.CheckEntityPermissions ? { CheckEntityPermissions: true } : {}),
            ...(t.RoleFilters !== undefined
                ? {
                      RoleFilters: t.RoleFilters.map((rf) => ({
                          ...(rf.FilterID ? { FilterID: rf.FilterID.toUpperCase() } : {}),
                          SqlServerReadFilterSQL: rf.SqlServerReadFilterSQL,
                          PostgresReadFilterSQL: rf.PostgresReadFilterSQL,
                      })),
                  }
                : {}),
        })),
        ...(spec.FolderInheritSpec
            ? {
                  FolderInheritSpec: {
                      FolderEntityID: spec.FolderInheritSpec.FolderEntityID.toUpperCase(),
                      FolderIDColumn: spec.FolderInheritSpec.FolderIDColumn,
                      ParentExclusionColumn: spec.FolderInheritSpec.ParentExclusionColumn ?? null,
                      OptInJsonColumn: spec.FolderInheritSpec.OptInJsonColumn,
                      OptInTrueSpellings: [...spec.FolderInheritSpec.OptInTrueSpellings],
                      ExcludeTypeColumn: spec.FolderInheritSpec.ExcludeTypeColumn ?? null,
                      ExcludeTypeValue: spec.FolderInheritSpec.ExcludeTypeValue ?? null,
                      ExcludeAnchoredColumns: spec.FolderInheritSpec.ExcludeAnchoredColumns
                          ? [...spec.FolderInheritSpec.ExcludeAnchoredColumns]
                          : [],
                  },
              }
            : {}),
        ...(spec.CollectionMembershipSpec
            ? {
                  CollectionMembershipSpec: {
                      CollectionEntityID: spec.CollectionMembershipSpec.CollectionEntityID.toUpperCase(),
                      JunctionSchema: spec.CollectionMembershipSpec.JunctionSchema,
                      JunctionTable: spec.CollectionMembershipSpec.JunctionTable,
                      JunctionCollectionIDColumn: spec.CollectionMembershipSpec.JunctionCollectionIDColumn,
                      JunctionVersionIDColumn: spec.CollectionMembershipSpec.JunctionVersionIDColumn ?? null,
                      VersionSchema: spec.CollectionMembershipSpec.VersionSchema ?? null,
                      VersionTable: spec.CollectionMembershipSpec.VersionTable ?? null,
                      VersionTargetIDColumn: spec.CollectionMembershipSpec.VersionTargetIDColumn ?? null,
                      JunctionDirectTargetIDColumn: spec.CollectionMembershipSpec.JunctionDirectTargetIDColumn ?? null,
                      IncludeContainmentAncestors: Boolean(spec.CollectionMembershipSpec.IncludeContainmentAncestors),
                      GuardColumnsAnyNull: spec.CollectionMembershipSpec.GuardColumnsAnyNull
                          ? [...spec.CollectionMembershipSpec.GuardColumnsAnyNull]
                          : [],
                      ...(spec.CollectionMembershipSpec.DeferDelegate
                          ? {
                                DeferDelegate: {
                                    DelegateEntityIDColumn: spec.CollectionMembershipSpec.DeferDelegate.DelegateEntityIDColumn,
                                    DelegateRecordUUIDColumn: spec.CollectionMembershipSpec.DeferDelegate.DelegateRecordUUIDColumn,
                                    DelegateEntityID: spec.CollectionMembershipSpec.DeferDelegate.DelegateEntityID.toUpperCase(),
                                    ...(spec.CollectionMembershipSpec.DeferDelegate.PostgresDelegateEntityID &&
                                    !UUIDsEqual(
                                        spec.CollectionMembershipSpec.DeferDelegate.PostgresDelegateEntityID,
                                        spec.CollectionMembershipSpec.DeferDelegate.DelegateEntityID
                                    )
                                        ? {
                                              PostgresDelegateEntityID:
                                                  spec.CollectionMembershipSpec.DeferDelegate.PostgresDelegateEntityID.toUpperCase(),
                                          }
                                        : {}),
                                    TargetSchema: spec.CollectionMembershipSpec.DeferDelegate.TargetSchema,
                                    TargetTable: spec.CollectionMembershipSpec.DeferDelegate.TargetTable,
                                    TargetPKColumn: spec.CollectionMembershipSpec.DeferDelegate.TargetPKColumn,
                                    VisibilityField: spec.CollectionMembershipSpec.DeferDelegate.VisibilityField,
                                    DeferValues: [...spec.CollectionMembershipSpec.DeferDelegate.DeferValues],
                                },
                            }
                          : {}),
                  },
              }
            : {}),
        ...(spec.RequiredReadableTargetSpec
            ? {
                  RequiredReadableTargetSpec: {
                      FKColumn: spec.RequiredReadableTargetSpec.FKColumn,
                      TargetSchema: spec.RequiredReadableTargetSpec.TargetSchema,
                      TargetTable: spec.RequiredReadableTargetSpec.TargetTable,
                      TargetPKColumn: spec.RequiredReadableTargetSpec.TargetPKColumn,
                      TargetAlias: spec.RequiredReadableTargetSpec.TargetAlias,
                      TargetSpec: normalizePolymorphicAttachmentSpec({
                          ...spec.RequiredReadableTargetSpec.TargetSpec,
                          OuterTableAlias: spec.RequiredReadableTargetSpec.TargetAlias,
                      }),
                  },
              }
            : {}),
        ...(spec.ExtraAccessBranches && spec.ExtraAccessBranches.length > 0
            ? {
                  ExtraAccessBranches: spec.ExtraAccessBranches.map((b) => normalizeExtraAccessBranch(b)),
              }
            : {}),
        ...(spec.ExcludeTargetEntityIDs && spec.ExcludeTargetEntityIDs.length > 0
            ? {
                  ExcludeTargetEntityIDs: spec.ExcludeTargetEntityIDs.map((id) => id.toUpperCase()),
              }
            : {}),
        ...(spec.OuterTableAlias && spec.OuterTableAlias.trim().length > 0
            ? { OuterTableAlias: spec.OuterTableAlias.trim() }
            : {}),
    };
    return normalized;
}

/** Computes a deterministic SHA-256 hash over normalized spec + both dialect SQL predicates. */
export function ComputePolymorphicAttachmentFilterHash(
    spec: PolymorphicAttachmentFilterSpec,
    sqlServerText: string,
    postgresText: string
): string {
    const canonicalSpec = normalizePolymorphicAttachmentSpec(spec);
    const payload = JSON.stringify({
        canonicalSpec,
        sqlServerText,
        postgresText,
    });
    return createHash('sha256').update(payload, 'utf8').digest('hex');
}

function buildPolymorphicPredicateForPlatform(
    spec: PolymorphicAttachmentFilterSpec,
    platform: DatabasePlatform
): string {
    const coreSchema = spec.CoreSchema?.trim() || '__mj';
    const outerAlias = spec.OuterTableAlias?.trim() || null;
    const pkColName = spec.AnchorPrimaryKeyColumn?.trim() || 'ID';
    const pkExpr = qCol(platform, outerAlias, pkColName);
    const op: 'Read' | 'Update' | 'Delete' | 'Share' = spec.Operation ?? 'Read';
    const capCol = capabilityColumn(op);
    const linkOp: 'Read' | 'Update' | 'Delete' | 'Share' = spec.LinkOperation ?? op;
    const linkCapCol = capabilityColumn(linkOp);
    const rag = (c: string): string => qCol(platform, 'rag', c);
    const uep = (c: string): string => qCol(platform, 'uep', c);
    const ragB = (c: string): string => qCol(platform, 'rag_b', c);
    const rhcP = (c: string): string => qCol(platform, 'rhc_p', c);

    const anchorEntityIdLit = `'${(platform === 'postgresql' && spec.PostgresAnchorEntityID ? spec.PostgresAnchorEntityID : spec.AnchorEntityID).toUpperCase()}'`;

    if (spec.Mode === 'CreateOwnOrEditableDelegate') {
        const ownerCol = qCol(platform, outerAlias, spec.DirectOwnerField!.trim());
        const ownerCheck = `(${ownerCol} = '{{UserID}}' AND ${ownerCol} <> '${CORE_ANONYMOUS_USER_ID_UPPER}' AND '{{IsAnonymous}}' <> '1')`;
        const guardCols =
            spec.DirectNonAnchoredGuardColumns && spec.DirectNonAnchoredGuardColumns.length > 0
                ? spec.DirectNonAnchoredGuardColumns.map((c) => c.trim()).filter(Boolean)
                : [spec.DirectNonAnchoredGuardColumn!.trim()];
        const allNullCond =
            guardCols.length === 1
                ? `${qCol(platform, outerAlias, guardCols[0])} IS NULL`
                : `(${guardCols.map((c) => `${qCol(platform, outerAlias, c)} IS NULL`).join(' AND ')})`;
        const linkBranch = buildPolymorphicLinkPropagationBranch(spec, platform, coreSchema, pkExpr, outerAlias, linkOp, linkCapCol);
        const linkQualAlias = outerAlias ?? (spec.IsSelfAnchoredLink ? spec.LinkTableName.trim() : spec.AnchorTableName?.trim() || null);
        const useQualForce = Boolean(!outerAlias && (spec.IsSelfAnchoredLink || spec.AnchorTableName?.trim()));
        const targetUuidCol = qCol(platform, linkQualAlias, spec.TargetRecordUUIDColumn, useQualForce);
        const targetEntityCol = qCol(platform, linkQualAlias, spec.TargetEntityIDColumn, useQualForce);
        const selfDelegGuard =
            `(${targetEntityCol} <> ${anchorEntityIdLit} ` +
            `OR ${targetUuidCol} IS NULL ` +
            `OR ${targetUuidCol} <> ${qCol(platform, linkQualAlias, pkColName, useQualForce)})`;
        return (
            `(\n` +
            `    ${ownerCheck}\n` +
            `    AND (\n` +
            `        ${allNullCond}\n` +
            `        OR (\n` +
            `            ${indentLines(selfDelegGuard, 12).trimStart()}\n` +
            `            AND ${indentLines(linkBranch, 12).trimStart()}\n` +
            `        )\n` +
            `    )\n` +
            `)`
        );
    }

    const branches: string[] = [];

    if (spec.DirectOwnerField && spec.DirectOwnerField.trim().length > 0) {
        const ownerCol = qCol(platform, outerAlias, spec.DirectOwnerField.trim());
        const ownerCheck = `(${ownerCol} = '{{UserID}}' AND ${ownerCol} <> '${CORE_ANONYMOUS_USER_ID_UPPER}' AND '{{IsAnonymous}}' <> '1')`;
        const guardCols =
            spec.DirectNonAnchoredGuardColumns && spec.DirectNonAnchoredGuardColumns.length > 0
                ? spec.DirectNonAnchoredGuardColumns.map((c) => c.trim()).filter(Boolean)
                : spec.DirectNonAnchoredGuardColumn && spec.DirectNonAnchoredGuardColumn.trim().length > 0
                  ? [spec.DirectNonAnchoredGuardColumn.trim()]
                  : [];
        if (guardCols.length === 1) {
            branches.push(`(${qCol(platform, outerAlias, guardCols[0])} IS NULL AND ${ownerCheck})`);
        } else if (guardCols.length > 1) {
            const orNull = `(${guardCols.map((c) => `${qCol(platform, outerAlias, c)} IS NULL`).join(' OR ')})`;
            branches.push(`(${orNull} AND ${ownerCheck})`);
        } else {
            branches.push(ownerCheck);
        }
    }

    // Junction links (`IsJunctionLinkAnchor`) have no direct grants on themselves — only their linked target (and optional RequiredReadableTargetSpec) determines visibility.
    if (!spec.IsJunctionLinkAnchor && !spec.SkipDirectGrants) {
        if (outerAlias) {
            // Correlated nested target (`a_f`, `c_f`, `ra_a`): outer PK is already bound, so merge
            // principal + broadcast into a single EntityID+RecordUUID index seek per tier.
            branches.push(
                `EXISTS (\n` +
                    `    SELECT 1\n` +
                    `    FROM ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag')}\n` +
                    `    WHERE ${rag('EntityID')} = ${anchorEntityIdLit}\n` +
                    `      AND ${rag('RecordUUID')} = ${pkExpr}\n` +
                    `      AND ${rag(capCol)} = ${boolTrue(platform)}\n` +
                    `      AND (${rag('ExpiresAt')} IS NULL OR ${rag('ExpiresAt')} > ${nowFn(platform)})\n` +
                    `      AND ${indentLines(buildGrantPrincipalOrBroadcastCondition(platform, coreSchema, 'rag', 'uep'), 6).trimStart()}\n` +
                    `)`
            );
            if (spec.UseContainmentOnAnchor) {
                branches.push(
                    `EXISTS (\n` +
                        `    SELECT 1\n` +
                        `    FROM ${qTbl(platform, coreSchema, 'RecordHierarchyClosure', 'rhc_p')}\n` +
                        `    INNER JOIN ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag')}\n` +
                        `        ON ${rag('EntityID')} = ${rhcP('EntityID')}\n` +
                        `       AND ${rag('RecordUUID')} = ${rhcP('AncestorUUID')}\n` +
                        `    WHERE ${rhcP('EntityID')} = ${anchorEntityIdLit}\n` +
                        `      AND ${rhcP('InheritanceScope')} = ${strLit(platform, 'Containment')}\n` +
                        `      AND ${rhcP('DescendantUUID')} = ${pkExpr}\n` +
                        `      AND ${rhcP('Depth')} > 0\n` +
                        `      AND ${rag(capCol)} = ${boolTrue(platform)}\n` +
                        `      AND (${rag('ExpiresAt')} IS NULL OR ${rag('ExpiresAt')} > ${nowFn(platform)})\n` +
                        `      AND ${indentLines(buildGrantPrincipalOrBroadcastCondition(platform, coreSchema, 'rag', 'uep'), 6).trimStart()}\n` +
                        `)`
                );
            }
        } else {
            // Direct anchor RecordAccessGrant principal seek (`IN (SELECT ...)` prevents inner `rag.ID` shadowing outer `ID`)
            branches.push(
                `${pkExpr} IN (\n` +
                    `    SELECT ${rag('RecordUUID')}\n` +
                    `    FROM ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag')}\n` +
                    `    INNER JOIN ${qTbl(platform, coreSchema, 'UserEffectivePrincipal', 'uep')}\n` +
                    `        ON ${uep('PrincipalType')} = ${rag('PrincipalType')}\n` +
                    `       AND ${uep('PrincipalID')} = ${rag('PrincipalID')}\n` +
                    `    WHERE ${rag('EntityID')} = ${anchorEntityIdLit}\n` +
                    `      AND ${rag('RecordUUID')} IS NOT NULL\n` +
                    `      AND ${uep('UserID')} = '{{UserID}}'\n` +
                    `      AND (${uep('ExpiresAt')} IS NULL OR ${uep('ExpiresAt')} > ${nowFn(platform)})\n` +
                    `      AND ${rag(capCol)} = ${boolTrue(platform)}\n` +
                    `      AND ${uep('MaxVisibilityTier')} <= ${rag('MaxVisibilityTier')}\n` +
                    `      AND (${rag('InheritUpHierarchy')} = ${boolTrue(platform)} OR ${uep('ViaHierarchy')} = ${boolFalse(platform)})\n` +
                    `      AND (${rag('ExpiresAt')} IS NULL OR ${rag('ExpiresAt')} > ${nowFn(platform)})\n` +
                    `)`
            );

            if (spec.UseContainmentOnAnchor) {
                branches.push(
                    `${pkExpr} IN (\n` +
                        `    SELECT ${rhcP('DescendantUUID')}\n` +
                        `    FROM ${qTbl(platform, coreSchema, 'RecordHierarchyClosure', 'rhc_p')}\n` +
                        `    INNER JOIN ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag')}\n` +
                        `        ON ${rag('EntityID')} = ${rhcP('EntityID')}\n` +
                        `       AND ${rag('RecordUUID')} = ${rhcP('AncestorUUID')}\n` +
                        `    INNER JOIN ${qTbl(platform, coreSchema, 'UserEffectivePrincipal', 'uep')}\n` +
                        `        ON ${uep('PrincipalType')} = ${rag('PrincipalType')}\n` +
                        `       AND ${uep('PrincipalID')} = ${rag('PrincipalID')}\n` +
                        `    WHERE ${rhcP('EntityID')} = ${anchorEntityIdLit}\n` +
                        `      AND ${rhcP('InheritanceScope')} = ${strLit(platform, 'Containment')}\n` +
                        `      AND ${rhcP('Depth')} > 0\n` +
                        `      AND ${rag(capCol)} = ${boolTrue(platform)}\n` +
                        `      AND ${uep('UserID')} = '{{UserID}}'\n` +
                        `      AND (${uep('ExpiresAt')} IS NULL OR ${uep('ExpiresAt')} > ${nowFn(platform)})\n` +
                        `      AND ${uep('MaxVisibilityTier')} <= ${rag('MaxVisibilityTier')}\n` +
                        `      AND (${rag('InheritUpHierarchy')} = ${boolTrue(platform)} OR ${uep('ViaHierarchy')} = ${boolFalse(platform)})\n` +
                        `      AND (${rag('ExpiresAt')} IS NULL OR ${rag('ExpiresAt')} > ${nowFn(platform)})\n` +
                        `)`
                );
            }

            // Sibling broadcast EXISTS (Everyone / Public) — kept separate from UserEffectivePrincipal for B-tree seek efficiency
            branches.push(
                `${pkExpr} IN (\n` +
                    `    SELECT ${ragB('RecordUUID')}\n` +
                    `    FROM ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag_b')}\n` +
                    `    WHERE ${ragB('EntityID')} = ${anchorEntityIdLit}\n` +
                    `      AND ${ragB('RecordUUID')} IS NOT NULL\n` +
                    `      AND ${ragB(capCol)} = ${boolTrue(platform)}\n` +
                    `      AND (${ragB('ExpiresAt')} IS NULL OR ${ragB('ExpiresAt')} > ${nowFn(platform)})\n` +
                    `      AND ${indentLines(buildBroadcastCondition(platform, coreSchema, 'rag_b'), 6).trimStart()}\n` +
                    `)`
            );
        }
    }

    const linkBranch = buildPolymorphicLinkPropagationBranch(spec, platform, coreSchema, pkExpr, outerAlias, linkOp, linkCapCol);
    branches.push(linkBranch);

    if (spec.FolderInheritSpec) {
        branches.push(buildFolderInheritBranch(spec.FolderInheritSpec, platform, coreSchema, outerAlias));
    }

    if (spec.CollectionMembershipSpec) {
        branches.push(
            buildCollectionMembershipBranch(
                spec.CollectionMembershipSpec,
                spec.AnchorEntityID,
                pkExpr,
                platform,
                coreSchema,
                outerAlias,
                op,
                capCol
            )
        );
    }

    for (const extraBranch of (spec.ExtraAccessBranches ?? []).flatMap((b) => splitLinkPathsForPlatform(b, platform))) {
        branches.push(
            buildExtraAccessBranch(
                extraBranch,
                platform,
                coreSchema,
                outerAlias,
                spec.AnchorTableName?.trim() || (spec.IsSelfAnchoredLink ? spec.LinkTableName.trim() : null)
            )
        );
    }

    const orBody = `(\n${branches.map((b) => indentLines(b, 4)).join('\n    OR ')}\n)`;
    if (!spec.RequiredReadableTargetSpec) {
        return orBody;
    }

    const rq = spec.RequiredReadableTargetSpec;
    const rqOuterQual = outerAlias ?? (spec.IsSelfAnchoredLink ? spec.LinkTableName.trim() : null);
    const rqFkCol = qCol(platform, rqOuterQual, rq.FKColumn.trim(), Boolean(spec.IsSelfAnchoredLink && !outerAlias));
    const rqTargetPk = qCol(platform, rq.TargetAlias, rq.TargetPKColumn.trim());
    const rqInnerPred = buildPolymorphicPredicateForPlatform(
        { ...rq.TargetSpec, OuterTableAlias: rq.TargetAlias },
        platform
    );
    const requiredExists =
        `EXISTS (\n` +
        `    SELECT 1\n` +
        `    FROM ${qTbl(platform, rq.TargetSchema, rq.TargetTable, rq.TargetAlias)}\n` +
        `    WHERE ${rqTargetPk} = ${rqFkCol}\n` +
        `      AND ${indentLines(rqInnerPred, 6).trimStart()}\n` +
        `)`;
    return `(\n${indentLines(orBody, 4)}\n    AND ${indentLines(requiredExists, 4).trimStart()}\n)`;
}

/** The entity ID a link table is narrowed to on this platform, or null when it has no filter. */
function entityIDFilterFor(filter: EntityIDFilter, platform: DatabasePlatform): string | null {
    if (!filter.FilterColumn || !filter.FilterUUID) {
        return null;
    }
    return (platform === 'postgresql' ? filter.PostgresFilterUUID ?? filter.FilterUUID : filter.FilterUUID).toUpperCase();
}

/** `SELECT <outer key> AS OuterID, <target key> AS TargetID` over one link path. */
function buildLinkPathSelect(path: PolymorphicLinkPath, platform: DatabasePlatform, coreSchema: string): string {
    const col = (hop: PolymorphicLinkHop, name: string): string => qCol(platform, hop.Alias, name.trim());
    const table = (hop: PolymorphicLinkHop): string => qTbl(platform, hop.SchemaName, hop.TableName, hop.Alias);
    const [first, ...rest] = path.Hops;
    const last = path.Hops[path.Hops.length - 1];
    const joins = rest.map((hop, index) => {
        const keys = path.Hops[index].NextColumns.map((c) => col(path.Hops[index], c));
        const match = keys.length === 1 ? `= ${keys[0]}` : `IN (${keys.join(', ')})`;
        return `INNER JOIN ${table(hop)}\n    ON ${col(hop, hop.MatchColumn)} ${match}\n`;
    });
    const conditions = [`${col(first, first.MatchColumn)} IS NOT NULL`];
    for (const hop of path.Hops) {
        const filterUuid = entityIDFilterFor(hop, platform);
        if (hop.FilterColumn && filterUuid) {
            conditions.push(`${col(hop, hop.FilterColumn)} = '${filterUuid}'`);
        }
    }
    if (path.RoleGate) {
        conditions.push(...buildRoleGateConditions(path.RoleGate, platform, coreSchema));
    }
    return (
        `SELECT ${col(first, first.MatchColumn)} AS ${qIdent(platform, 'OuterID')}, ${col(last, last.NextColumns[0])} AS ${qIdent(platform, 'TargetID')}\n` +
        `FROM ${table(first)}\n` +
        joins.join('') +
        `WHERE ${conditions.join('\n  AND ')}`
    );
}

/** See {@link PolymorphicLinkPathRoleGate}. Must stay the same test as the `LegacyRowFilter` branch of `buildPolymorphicLinkPropagationBranch`. */
function buildRoleGateConditions(gate: PolymorphicLinkPathRoleGate, platform: DatabasePlatform, coreSchema: string): string[] {
    const entityId = `'${(platform === 'postgresql' && gate.PostgresEntityID ? gate.PostgresEntityID : gate.EntityID).toUpperCase()}'`;
    const te = (c: string): string => qCol(platform, 'te_g', c);
    const rolePermission = (ep: string, ur: string, condition: string): string =>
        `EXISTS (\n` +
        `    SELECT 1\n` +
        `    FROM ${qTbl(platform, coreSchema, 'EntityPermission', ep)}\n` +
        `    INNER JOIN ${qTbl(platform, coreSchema, 'UserRole', ur)}\n` +
        `        ON ${qCol(platform, ur, 'RoleID')} = ${qCol(platform, ep, 'RoleID')}\n` +
        `    WHERE ${qCol(platform, ep, 'EntityID')} = ${entityId}\n` +
        `      AND ${qCol(platform, ur, 'UserID')} = '{{UserID}}'\n` +
        `      AND ${qCol(platform, ep, 'CanRead')} = ${boolTrue(platform)}\n` +
        `      AND ${condition}\n` +
        `)`;
    const type = (ep: string): string => qCol(platform, ep, 'Type');
    const deny = strLit(platform, 'Deny');
    return [
        `EXISTS (\n` +
            `    SELECT 1\n` +
            `    FROM ${qTbl(platform, coreSchema, 'Entity', 'te_g')}\n` +
            `    WHERE ${te('ID')} = ${entityId}\n` +
            `      AND ${te('RecordAccessModel')} = ${strLit(platform, 'LegacyRowFilter')}\n` +
            `)`,
        `NOT ${rolePermission('epd_g', 'urd_g', `${type('epd_g')} = ${deny}`)}`,
        rolePermission(
            'ep_g',
            'ur_g',
            `(${type('ep_g')} IS NULL OR ${type('ep_g')} <> ${deny}) AND ${qCol(platform, 'ep_g', 'ReadRLSFilterID')} = '${gate.ReadRLSFilterID.toUpperCase()}'`
        ),
    ];
}

/**
 * One branch per link path on SQL Server, which plans the combined list badly: listing one user's
 * files out of 20,000 went from 4 seconds to over 40. SQL Server also compiles a long filter into
 * several small functions, so repeating the target rule costs it nothing. PostgreSQL compiles the
 * whole filter into one function and plans the combined list well, so its paths stay together.
 */
function splitLinkPathsForPlatform(
    branch: PolymorphicExtraAccessBranchSpec,
    platform: DatabasePlatform
): PolymorphicExtraAccessBranchSpec[] {
    if (platform === 'postgresql' || branch.Kind !== 'NestedAttachmentTarget' || !branch.LinkPaths?.length) {
        return [branch];
    }
    return branch.LinkPaths.map((path) => ({ ...branch, LinkPaths: [path] }));
}

/**
 * All rows of several link paths as one `(OuterID, TargetID)` list. `FULL JOIN ... ON 1 = 0` never
 * matches, so every link comes back on its own row, exactly as `UNION ALL` would return it. `UNION`
 * itself can't be used: `ScreenRoleRowFilterText` refuses it when the filter is saved. One `EXISTS`
 * per path can, but it makes PostgreSQL test every target row for every outer row.
 */
function buildCombinedLinkSelect(paths: readonly PolymorphicLinkPath[], platform: DatabasePlatform, coreSchema: string): string {
    if (paths.length === 1) {
        return buildLinkPathSelect(paths[0], platform, coreSchema);
    }
    const rowsAlias = (path: PolymorphicLinkPath): string => `${path.Hops[0].Alias}_rows`;
    const firstNonNull = (column: string): string =>
        `COALESCE(${paths.map((path) => qCol(platform, rowsAlias(path), column)).join(', ')}) AS ${qIdent(platform, column)}`;
    const sources = paths.map(
        (path, index) =>
            `(\n${indentLines(buildLinkPathSelect(path, platform, coreSchema), 4)}\n) AS ${qAlias(platform, rowsAlias(path))}` +
            (index === 0 ? '' : ' ON 1 = 0')
    );
    return `SELECT ${firstNonNull('OuterID')}, ${firstNonNull('TargetID')}\nFROM ${sources.join('\nFULL JOIN ')}`;
}

function buildExtraAccessBranch(
    branch: PolymorphicExtraAccessBranchSpec,
    platform: DatabasePlatform,
    defaultCoreSchema: string,
    outerAlias: string | null,
    anchorTableName: string | null
): string {
    const outerMatchExpr = qCol(platform, outerAlias, branch.OuterMatchColumn.trim());

    if (branch.Kind === 'NestedAttachmentTarget') {
        const tgt = (c: string): string => qCol(platform, branch.TargetAlias, c);
        const innerTargetPred = buildPolymorphicPredicateForPlatform(
            { ...branch.TargetSpec, OuterTableAlias: branch.TargetAlias },
            platform
        );

        // Several routes to one target: combine them so the target rule is written once.
        if (branch.LinkPaths?.length) {
            const linkAlias = `${branch.TargetAlias}_link`;
            const link = (c: string): string => qCol(platform, linkAlias, c);
            const links = buildCombinedLinkSelect(branch.LinkPaths, platform, defaultCoreSchema);
            return (
                `${outerMatchExpr} IN (\n` +
                `    SELECT ${link('OuterID')}\n` +
                `    FROM (\n` +
                `        ${indentLines(links, 8).trimStart()}\n` +
                `    ) AS ${qAlias(platform, linkAlias)}\n` +
                `    INNER JOIN ${qTbl(platform, branch.TargetSchema, branch.TargetTable, branch.TargetAlias)}\n` +
                `        ON ${tgt(branch.TargetPKColumn.trim())} = ${link('TargetID')}\n` +
                `    WHERE ${indentLines(innerTargetPred, 4).trimStart()}\n` +
                (branch.SoftDeleteColumn?.trim() ? `      AND ${tgt(branch.SoftDeleteColumn.trim())} IS NULL\n` : '') +
                `)`
            );
        }

        // Clean single-hop join (`IN (SELECT ...)`) avoids outer-PK qualification completely
        if (branch.ViaSingleJoin && !branch.DirectMatchColumns?.length && !branch.ViaTwoHopJoin) {
            const sj = branch.ViaSingleJoin;
            const sjCol = (c: string): string => qCol(platform, sj.Alias, c);
            const sjFilterUuid = entityIDFilterFor(sj, platform);
            return (
                `${outerMatchExpr} IN (\n` +
                `    SELECT ${sjCol(sj.OuterFKColumn.trim())}\n` +
                `    FROM ${qTbl(platform, sj.SchemaName, sj.TableName, sj.Alias)}\n` +
                `    INNER JOIN ${qTbl(platform, branch.TargetSchema, branch.TargetTable, branch.TargetAlias)}\n` +
                `        ON ${tgt(branch.TargetPKColumn.trim())} = ${sjCol(sj.TargetFKColumn.trim())}\n` +
                `    WHERE ${sjCol(sj.OuterFKColumn.trim())} IS NOT NULL\n` +
                (sj.FilterColumn && sjFilterUuid ? `      AND ${sjCol(sj.FilterColumn.trim())} = '${sjFilterUuid}'\n` : '') +
                (branch.SoftDeleteColumn?.trim() ? `      AND ${tgt(branch.SoftDeleteColumn.trim())} IS NULL\n` : '') +
                `      AND ${indentLines(innerTargetPred, 6).trimStart()}\n` +
                `)`
            );
        }

        // Combined direct-FK + two-hop EXISTS checks target predicate once against qualified outer row
        const qualifiedOuterExpr = qCol(
            platform,
            outerAlias ?? anchorTableName,
            branch.OuterMatchColumn.trim(),
            Boolean(!outerAlias && anchorTableName)
        );
        const matchParts: string[] = [];
        for (const dmCol of branch.DirectMatchColumns ?? []) {
            matchParts.push(`${tgt(dmCol.trim())} = ${qualifiedOuterExpr}`);
        }
        if (branch.ViaSingleJoin) {
            const sj = branch.ViaSingleJoin;
            const sjCol = (c: string): string => qCol(platform, sj.Alias, c);
            const sjFilterUuid = entityIDFilterFor(sj, platform);
            matchParts.push(
                `EXISTS (\n` +
                    `    SELECT 1\n` +
                    `    FROM ${qTbl(platform, sj.SchemaName, sj.TableName, sj.Alias)}\n` +
                    `    WHERE ${sjCol(sj.OuterFKColumn.trim())} = ${qualifiedOuterExpr}\n` +
                    (sj.FilterColumn && sjFilterUuid ? `      AND ${sjCol(sj.FilterColumn.trim())} = '${sjFilterUuid}'\n` : '') +
                    `      AND ${sjCol(sj.TargetFKColumn.trim())} = ${tgt(branch.TargetPKColumn.trim())}\n` +
                    `)`
            );
        }
        if (branch.ViaTwoHopJoin) {
            const th = branch.ViaTwoHopJoin;
            const lf = (c: string): string => qCol(platform, th.LeafAlias, c);
            const pr = (c: string): string => qCol(platform, th.ParentAlias, c);
            matchParts.push(
                `EXISTS (\n` +
                    `    SELECT 1\n` +
                    `    FROM ${qTbl(platform, th.LeafSchema, th.LeafTable, th.LeafAlias)}\n` +
                    `    INNER JOIN ${qTbl(platform, th.ParentSchema, th.ParentTable, th.ParentAlias)}\n` +
                    `        ON ${pr(th.ParentPKColumn.trim())} = ${lf(th.LeafParentFKColumn.trim())}\n` +
                    `    WHERE ${lf(th.LeafOuterFKColumn.trim())} = ${qualifiedOuterExpr}\n` +
                    `      AND ${pr(th.ParentTargetFKColumn.trim())} = ${tgt(branch.TargetPKColumn.trim())}\n` +
                    `)`
            );
        }
        const combinedMatch =
            matchParts.length === 1
                ? matchParts[0]
                : `(\n    ${matchParts.map((m) => indentLines(m, 4).trimStart()).join('\n    OR ')}\n)`;
        return (
            `EXISTS (\n` +
            `    SELECT 1\n` +
            `    FROM ${qTbl(platform, branch.TargetSchema, branch.TargetTable, branch.TargetAlias)}\n` +
            `    WHERE ` +
            (branch.SoftDeleteColumn?.trim() ? `${tgt(branch.SoftDeleteColumn.trim())} IS NULL\n      AND ` : '') +
            `${indentLines(combinedMatch, 6).trimStart()}\n` +
            `      AND ${indentLines(innerTargetPred, 6).trimStart()}\n` +
            `)`
        );
    }

    if (branch.Kind === 'RecordGrantTarget') {
        const coreSchema = branch.CoreSchema?.trim() || defaultCoreSchema;
        const tgt = (c: string): string => qCol(platform, branch.TargetAlias, c);
        const rag = (c: string): string => qCol(platform, 'rag', c);
        const entityIdLit = `'${(platform === 'postgresql' && branch.PostgresTargetEntityID ? branch.PostgresTargetEntityID : branch.TargetEntityID).toUpperCase()}'`;
        return (
            `${outerMatchExpr} IN (\n` +
            `    SELECT ${tgt(branch.TargetFKColumn.trim())}\n` +
            `    FROM ${qTbl(platform, branch.TargetSchema, branch.TargetTable, branch.TargetAlias)}\n` +
            `    WHERE ${tgt(branch.TargetFKColumn.trim())} IS NOT NULL\n` +
            `      AND EXISTS (\n` +
            `          SELECT 1\n` +
            `          FROM ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag')}\n` +
            `          WHERE ${rag('EntityID')} = ${entityIdLit}\n` +
            `            AND ${rag('RecordUUID')} = ${tgt(branch.TargetPKColumn.trim())}\n` +
            `            AND ${rag('CanRead')} = ${boolTrue(platform)}\n` +
            `            AND (${rag('ExpiresAt')} IS NULL OR ${rag('ExpiresAt')} > ${nowFn(platform)})\n` +
            `            AND ${indentLines(buildGrantPrincipalOrBroadcastCondition(platform, coreSchema, 'rag', 'uep'), 12).trimStart()}\n` +
            `      )\n` +
            `)`
        );
    }

    if (branch.Kind === 'OwnerChain') {
        const firstHop = branch.Hops[0];
        const lastHop = branch.Hops[branch.Hops.length - 1];
        const firstSel = qCol(platform, firstHop.Alias, firstHop.MatchLeftColumn.trim());
        const fromLines = [`FROM ${qTbl(platform, firstHop.SchemaName, firstHop.TableName, firstHop.Alias)}`];
        const extraFilters: string[] = [`${firstSel} IS NOT NULL`];
        if (firstHop.FilterEqualsColumn?.trim()) {
            extraFilters.push(
                `${qCol(platform, firstHop.Alias, firstHop.FilterEqualsColumn.trim())} = ${strLit(platform, firstHop.FilterEqualsValue ?? '')}`
            );
        }
        if (firstHop.FilterIsNullColumn?.trim()) {
            extraFilters.push(`${qCol(platform, firstHop.Alias, firstHop.FilterIsNullColumn.trim())} IS NULL`);
        }
        for (let i = 1; i < branch.Hops.length; i++) {
            const prev = branch.Hops[i - 1];
            const cur = branch.Hops[i];
            const joinCond = [`${qCol(platform, cur.Alias, cur.MatchLeftColumn.trim())} = ${qCol(platform, prev.Alias, prev.NextJoinColumn!.trim())}`];
            if (cur.FilterEqualsColumn?.trim()) {
                joinCond.push(
                    `${qCol(platform, cur.Alias, cur.FilterEqualsColumn.trim())} = ${strLit(platform, cur.FilterEqualsValue ?? '')}`
                );
            }
            if (cur.FilterIsNullColumn?.trim()) {
                joinCond.push(`${qCol(platform, cur.Alias, cur.FilterIsNullColumn.trim())} IS NULL`);
            }
            fromLines.push(
                `INNER JOIN ${qTbl(platform, cur.SchemaName, cur.TableName, cur.Alias)}\n    ON ${joinCond.join(' AND ')}`
            );
        }
        const ownerCol = qCol(platform, lastHop.Alias, branch.OwnerColumn.trim());
        extraFilters.push(`${ownerCol} = '{{UserID}}'`);
        extraFilters.push(`${ownerCol} <> '${CORE_ANONYMOUS_USER_ID_UPPER}'`);
        extraFilters.push(`'{{IsAnonymous}}' <> '1'`);

        return (
            `${outerMatchExpr} IN (\n` +
            `    SELECT ${firstSel}\n` +
            indentLines(fromLines.join('\n'), 4) +
            `\n    WHERE ${extraFilters.join('\n      AND ')}\n` +
            `)`
        );
    }

    // CatalogReadCheck
    const coreSchema = branch.CoreSchema?.trim() || defaultCoreSchema;
    const catTbl = (c: string): string => qCol(platform, branch.TableAlias, c);
    const epC = (c: string): string => qCol(platform, 'ep_c', c);
    const urC = (c: string): string => qCol(platform, 'ur_c', c);
    const epdC = (c: string): string => qCol(platform, 'epd_c', c);
    const urdC = (c: string): string => qCol(platform, 'urd_c', c);
    const catIdLit = `'${branch.CatalogEntityID.toUpperCase()}'`;
    const fkCols =
        branch.TableFKColumns && branch.TableFKColumns.length > 0
            ? branch.TableFKColumns.map((c) => c.trim())
            : [(branch.TableFKColumn ?? '').trim()];
    const permGateSql =
        `      AND EXISTS (\n` +
        `          SELECT 1\n` +
        `          FROM ${qTbl(platform, coreSchema, 'EntityPermission', 'ep_c')}\n` +
        `          INNER JOIN ${qTbl(platform, coreSchema, 'UserRole', 'ur_c')}\n` +
        `              ON ${urC('RoleID')} = ${epC('RoleID')}\n` +
        `          WHERE ${epC('EntityID')} = ${catIdLit}\n` +
        `            AND ${urC('UserID')} = '{{UserID}}'\n` +
        `            AND ${epC('CanRead')} = ${boolTrue(platform)}\n` +
        `            AND (${epC('Type')} IS NULL OR ${epC('Type')} <> ${strLit(platform, 'Deny')})\n` +
        `      )\n` +
        `      AND NOT EXISTS (\n` +
        `          SELECT 1\n` +
        `          FROM ${qTbl(platform, coreSchema, 'EntityPermission', 'epd_c')}\n` +
        `          INNER JOIN ${qTbl(platform, coreSchema, 'UserRole', 'urd_c')}\n` +
        `              ON ${urdC('RoleID')} = ${epdC('RoleID')}\n` +
        `          WHERE ${epdC('EntityID')} = ${catIdLit}\n` +
        `            AND ${urdC('UserID')} = '{{UserID}}'\n` +
        `            AND ${epdC('CanRead')} = ${boolTrue(platform)}\n` +
        `            AND ${epdC('Type')} = ${strLit(platform, 'Deny')}\n` +
        `      )\n`;
    if (fkCols.length === 1) {
        return (
            `${outerMatchExpr} IN (\n` +
            `    SELECT ${catTbl(fkCols[0])}\n` +
            `    FROM ${qTbl(platform, branch.TableSchema, branch.TableName, branch.TableAlias)}\n` +
            `    WHERE ${catTbl(fkCols[0])} IS NOT NULL\n` +
            permGateSql +
            `)`
        );
    }
    const qualifiedOuterExpr = qCol(
        platform,
        outerAlias ?? anchorTableName,
        branch.OuterMatchColumn.trim(),
        Boolean(!outerAlias && anchorTableName)
    );
    const fkOrMatch = fkCols.map((fkCol) => `${catTbl(fkCol)} = ${qualifiedOuterExpr}`).join('\n      OR ');
    return (
        `EXISTS (\n` +
        `    SELECT 1\n` +
        `    FROM ${qTbl(platform, branch.TableSchema, branch.TableName, branch.TableAlias)}\n` +
        `    WHERE (\n` +
        `        ${indentLines(fkOrMatch, 8).trimStart()}\n` +
        `    )\n` +
        permGateSql +
        `)`
    );
}

function buildFolderInheritBranch(
    fi: PolymorphicFolderInheritSpec,
    platform: DatabasePlatform,
    coreSchema: string,
    outerAlias: string | null
): string {
    const conds: string[] = [];
    if (fi.ExcludeAnchoredColumns && fi.ExcludeAnchoredColumns.length > 0) {
        conds.push(`(${fi.ExcludeAnchoredColumns.map((c) => `${qCol(platform, outerAlias, c)} IS NULL`).join(' OR ')})`);
    }
    if (fi.ExcludeTypeColumn && fi.ExcludeTypeColumn.trim().length > 0 && fi.ExcludeTypeValue) {
        const typeCol = qCol(platform, outerAlias, fi.ExcludeTypeColumn.trim());
        conds.push(`(${typeCol} IS NULL OR ${typeCol} <> ${strLit(platform, fi.ExcludeTypeValue.trim())})`);
    }
    if (fi.ParentExclusionColumn && fi.ParentExclusionColumn.trim().length > 0) {
        conds.push(`${qCol(platform, outerAlias, fi.ParentExclusionColumn.trim())} IS NULL`);
    }
    const folderIdCol = qCol(platform, outerAlias, fi.FolderIDColumn.trim());
    conds.push(`${folderIdCol} IS NOT NULL`);

    const optInCol = qCol(platform, outerAlias, fi.OptInJsonColumn.trim());
    const optInChecks = fi.OptInTrueSpellings.map(
        (sp) => `LOWER(${optInCol}) LIKE ${strLit(platform, `%${sp.toLowerCase()}%`)}`
    );
    conds.push(`(${optInChecks.join(' OR ')})`);

    const folderEntityLit = `'${fi.FolderEntityID.toUpperCase()}'`;
    const ragF = (c: string): string => qCol(platform, 'rag_f', c);
    const folderGrantMatch =
        `EXISTS (\n` +
        `    SELECT 1\n` +
        `    FROM ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag_f')}\n` +
        `    WHERE ${folderIdCol} IS NOT NULL\n` +
        `      AND ${ragF('EntityID')} = ${folderEntityLit}\n` +
        `      AND ${ragF('RecordUUID')} = ${folderIdCol}\n` +
        `      AND ${ragF('CanRead')} = ${boolTrue(platform)}\n` +
        `      AND (${ragF('ExpiresAt')} IS NULL OR ${ragF('ExpiresAt')} > ${nowFn(platform)})\n` +
        `      AND ${indentLines(buildGrantPrincipalOrBroadcastCondition(platform, coreSchema, 'rag_f', 'uep_f'), 6).trimStart()}\n` +
        `)`;
    conds.push(folderGrantMatch);
    return `(\n${conds.map((c) => indentLines(c, 4)).join('\n    AND ')}\n)`;
}

function buildCollectionMembershipBranch(
    cm: PolymorphicCollectionMembershipSpec,
    anchorEntityId: string,
    pkExpr: string,
    platform: DatabasePlatform,
    coreSchema: string,
    outerAlias: string | null,
    op: 'Read' | 'Update' | 'Delete' | 'Share' = 'Read',
    capCol: 'CanRead' | 'CanUpdate' | 'CanDelete' | 'CanShare' = 'CanRead'
): string {
    const collectionEntityLit = `'${cm.CollectionEntityID.toUpperCase()}'`;
    const anchorEntityLit = `'${anchorEntityId.toUpperCase()}'`;
    const ca = (c: string): string => qCol(platform, 'ca', c);
    const avC = (c: string): string => qCol(platform, 'av_c', c);
    const rhcCa = (c: string): string => qCol(platform, 'rhc_ca', c);
    const ragCo = (c: string): string => qCol(platform, 'rag_co', c);
    const ragC = (c: string): string => qCol(platform, 'rag_c', c);
    const rhcC = (c: string): string => qCol(platform, 'rhc_c', c);

    const colIdRef = ca(cm.JunctionCollectionIDColumn.trim());
    const collectionGrantPredicate =
        `(\n` +
        `    EXISTS (\n` +
        `        SELECT 1\n` +
        `        FROM ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag_c')}\n` +
        `        WHERE ${ragC('EntityID')} = ${collectionEntityLit}\n` +
        `          AND ${ragC('RecordUUID')} = ${colIdRef}\n` +
        `          AND ${ragC(capCol)} = ${boolTrue(platform)}\n` +
        `          AND (${ragC('ExpiresAt')} IS NULL OR ${ragC('ExpiresAt')} > ${nowFn(platform)})\n` +
        `          AND ${indentLines(buildGrantPrincipalOrBroadcastCondition(platform, coreSchema, 'rag_c', 'uep_c'), 10).trimStart()}\n` +
        `    )\n` +
        `    OR EXISTS (\n` +
        `        SELECT 1\n` +
        `        FROM ${qTbl(platform, coreSchema, 'RecordHierarchyClosure', 'rhc_c')}\n` +
        `        INNER JOIN ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag_c')}\n` +
        `            ON ${ragC('EntityID')} = ${rhcC('EntityID')}\n` +
        `           AND ${ragC('RecordUUID')} = ${rhcC('AncestorUUID')}\n` +
        `        WHERE ${rhcC('EntityID')} = ${collectionEntityLit}\n` +
        `          AND ${rhcC('InheritanceScope')} = ${strLit(platform, 'Containment')}\n` +
        `          AND ${rhcC('DescendantUUID')} = ${colIdRef}\n` +
        `          AND ${rhcC('Depth')} > 0\n` +
        `          AND ${ragC(capCol)} = ${boolTrue(platform)}\n` +
        `          AND (${ragC('ExpiresAt')} IS NULL OR ${ragC('ExpiresAt')} > ${nowFn(platform)})\n` +
        `          AND ${indentLines(buildGrantPrincipalOrBroadcastCondition(platform, coreSchema, 'rag_c', 'uep_c'), 10).trimStart()}\n` +
        `    )\n` +
        `)`;

    const guardAnyNull = (cm.GuardColumnsAnyNull ?? []).map((c) => c.trim()).filter(Boolean);
    const nullGuardExpr =
        guardAnyNull.length === 1
            ? `${qCol(platform, outerAlias, guardAnyNull[0])} IS NULL`
            : guardAnyNull.length > 1
              ? `(${guardAnyNull.map((c) => `${qCol(platform, outerAlias, c)} IS NULL`).join(' OR ')})`
              : null;

    let deferExpr: string | null = null;
    if (op === 'Read' && cm.DeferDelegate) {
        const dd = cm.DeferDelegate;
        const nsD = (c: string): string => qCol(platform, 'ns_d', c);
        const ddEntityCol = qCol(platform, outerAlias, dd.DelegateEntityIDColumn.trim());
        const ddUuidCol = qCol(platform, outerAlias, dd.DelegateRecordUUIDColumn.trim());
        const ddValExpr =
            dd.DeferValues.length === 1
                ? `${nsD(dd.VisibilityField.trim())} = ${strLit(platform, dd.DeferValues[0].trim())}`
                : `${nsD(dd.VisibilityField.trim())} IN (${dd.DeferValues.map((v) => strLit(platform, v.trim())).join(', ')})`;
        const ddEntityId = (platform === 'postgresql' && dd.PostgresDelegateEntityID
            ? dd.PostgresDelegateEntityID
            : dd.DelegateEntityID
        ).toUpperCase();
        deferExpr =
            `(${ddEntityCol} = '${ddEntityId}'\n` +
            ` AND ${ddUuidCol} IS NOT NULL\n` +
            ` AND EXISTS (\n` +
            `     SELECT 1\n` +
            `     FROM ${qTbl(platform, dd.TargetSchema, dd.TargetTable, 'ns_d')}\n` +
            `     WHERE ${nsD(dd.TargetPKColumn.trim())} = ${ddUuidCol}\n` +
            `       AND ${ddValExpr}\n` +
            ` ))`;
    }

    const directGuardExpr =
        nullGuardExpr && deferExpr
            ? `(\n    ${nullGuardExpr}\n    OR ${indentLines(deferExpr, 4).trimStart()}\n)`
            : nullGuardExpr ?? deferExpr;

    const usesVersion = Boolean(cm.JunctionVersionIDColumn && cm.VersionSchema && cm.VersionTable && cm.VersionTargetIDColumn);
    if (cm.IncludeContainmentAncestors) {
        const versionJoin = usesVersion
            ? `INNER JOIN ${qTbl(platform, cm.VersionSchema!, cm.VersionTable!, 'av_c')}\n` +
              `    ON ${avC(cm.VersionTargetIDColumn!.trim())} = ${rhcCa('AncestorUUID')}\n` +
              `INNER JOIN ${qTbl(platform, cm.JunctionSchema, cm.JunctionTable, 'ca')}\n` +
              `    ON ${ca(cm.JunctionVersionIDColumn!.trim())} = ${avC('ID')}\n`
            : `INNER JOIN ${qTbl(platform, cm.JunctionSchema, cm.JunctionTable, 'ca')}\n` +
              `    ON ${ca(cm.JunctionDirectTargetIDColumn!.trim())} = ${rhcCa('AncestorUUID')}\n`;

        const ancestorNonDelegatedGuard = directGuardExpr
            ? `  AND (\n` +
              `      (${rhcCa('Depth')} = 0 AND ${directGuardExpr})\n` +
              `      OR (\n` +
              `          ${rhcCa('Depth')} > 0\n` +
              `          AND EXISTS (\n` +
              `              SELECT 1\n` +
              `              FROM ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag_co')}\n` +
              `              WHERE ${ragCo('EntityID')} = ${anchorEntityLit}\n` +
              `                AND ${ragCo('RecordUUID')} = ${rhcCa('AncestorUUID')}\n` +
              `                AND ${ragCo('SourceKind')} = ${strLit(platform, 'Owner')}\n` +
              `          )\n` +
              `      )\n` +
              `  )\n`
            : '';

        return (
            `${pkExpr} IN (\n` +
            `    SELECT ${rhcCa('DescendantUUID')}\n` +
            `    FROM ${qTbl(platform, coreSchema, 'RecordHierarchyClosure', 'rhc_ca')}\n` +
            indentLines(versionJoin, 4).trimEnd() +
            `\n` +
            `    WHERE ${rhcCa('EntityID')} = ${anchorEntityLit}\n` +
            `      AND ${rhcCa('InheritanceScope')} = ${strLit(platform, 'Containment')}\n` +
            indentLines(ancestorNonDelegatedGuard, 4) +
            `      AND ${indentLines(collectionGrantPredicate, 6).trimStart()}\n` +
            `)`
        );
    }

    const existsCore = usesVersion
        ? `EXISTS (\n` +
          `    SELECT 1\n` +
          `    FROM ${qTbl(platform, cm.JunctionSchema, cm.JunctionTable, 'ca')}\n` +
          `    INNER JOIN ${qTbl(platform, cm.VersionSchema!, cm.VersionTable!, 'av_c')}\n` +
          `        ON ${avC('ID')} = ${ca(cm.JunctionVersionIDColumn!.trim())}\n` +
          `    WHERE ${avC(cm.VersionTargetIDColumn!.trim())} = ${pkExpr}\n` +
          `      AND ${indentLines(collectionGrantPredicate, 6).trimStart()}\n` +
          `)`
        : `EXISTS (\n` +
          `    SELECT 1\n` +
          `    FROM ${qTbl(platform, cm.JunctionSchema, cm.JunctionTable, 'ca')}\n` +
          `    WHERE ${ca(cm.JunctionDirectTargetIDColumn!.trim())} = ${pkExpr}\n` +
          `      AND ${indentLines(collectionGrantPredicate, 6).trimStart()}\n` +
          `)`;

    return directGuardExpr ? `(\n    ${directGuardExpr}\n    AND ${indentLines(existsCore, 4).trimStart()}\n)` : existsCore;
}

function buildEntityPermissionCapabilityClause(
    platform: DatabasePlatform,
    coreSchema: string,
    targetEntityExpr: string,
    permCol: 'CanUpdate' | 'CanDelete',
    epAlias: string,
    urAlias: string,
    epdAlias: string,
    urdAlias: string
): string {
    const ep = (c: string): string => qCol(platform, epAlias, c);
    const ur = (c: string): string => qCol(platform, urAlias, c);
    const epd = (c: string): string => qCol(platform, epdAlias, c);
    const urd = (c: string): string => qCol(platform, urdAlias, c);
    return (
        `(\n` +
        `    EXISTS (\n` +
        `        SELECT 1\n` +
        `        FROM ${qTbl(platform, coreSchema, 'EntityPermission', epAlias)}\n` +
        `        INNER JOIN ${qTbl(platform, coreSchema, 'UserRole', urAlias)}\n` +
        `            ON ${ur('RoleID')} = ${ep('RoleID')}\n` +
        `        WHERE ${ep('EntityID')} = ${targetEntityExpr}\n` +
        `          AND ${ur('UserID')} = '{{UserID}}'\n` +
        `          AND ${ep(permCol)} = ${boolTrue(platform)}\n` +
        `          AND (${ep('Type')} IS NULL OR ${ep('Type')} <> ${strLit(platform, 'Deny')})\n` +
        `    )\n` +
        `    AND NOT EXISTS (\n` +
        `        SELECT 1\n` +
        `        FROM ${qTbl(platform, coreSchema, 'EntityPermission', epdAlias)}\n` +
        `        INNER JOIN ${qTbl(platform, coreSchema, 'UserRole', urdAlias)}\n` +
        `            ON ${urd('RoleID')} = ${epd('RoleID')}\n` +
        `        WHERE ${epd('EntityID')} = ${targetEntityExpr}\n` +
        `          AND ${urd('UserID')} = '{{UserID}}'\n` +
        `          AND ${epd(permCol)} = ${boolTrue(platform)}\n` +
        `          AND ${epd('Type')} = ${strLit(platform, 'Deny')}\n` +
        `    )\n` +
        `)`
    );
}

function buildPolymorphicLinkPropagationBranch(
    spec: PolymorphicAttachmentFilterSpec,
    platform: DatabasePlatform,
    coreSchema: string,
    pkExpr: string,
    outerAlias: string | null,
    op: 'Read' | 'Update' | 'Delete' | 'Share' = 'Read',
    capCol: 'CanRead' | 'CanUpdate' | 'CanDelete' | 'CanShare' = 'CanRead'
): string {
    const isSelfAnchored = Boolean(spec.IsSelfAnchoredLink);
    const linkAlias = outerAlias ? outerAlias : isSelfAnchored ? spec.LinkTableName.trim() : 'al';
    const te = (c: string): string => qCol(platform, 'te', c);
    // Qualify self-anchored target columns with LinkTableName (or OuterTableAlias when embedded inside
    // a parent subquery) so columns named RecordUUID / RecordKey / EntityID can never shadow inner columns.
    const lnk = (c: string): string => qCol(platform, linkAlias, c, isSelfAnchored && !outerAlias);
    const rag = (c: string): string => qCol(platform, 'rag', c);
    const rhcP = (c: string): string => qCol(platform, 'rhc_p', c);
    const ep = (c: string): string => qCol(platform, 'ep', c);
    const ur = (c: string): string => qCol(platform, 'ur', c);
    const epd = (c: string): string => qCol(platform, 'epd', c);
    const urd = (c: string): string => qCol(platform, 'urd', c);

    const targetEntityCol = lnk(spec.TargetEntityIDColumn);
    const targetUuidCol = lnk(spec.TargetRecordUUIDColumn);
    const targetRecordIdCol = lnk(spec.TargetRecordIDColumn);
    // For self-anchored tables (`IsSelfAnchoredLink`), use `te.ID` inside `targetsUnion` so columns
    // named `EntityID` on an anchor table cannot collide with inner `rag.EntityID` / `ep.EntityID`.
    const resolvedTargetEntityExpr = isSelfAnchored ? te('ID') : targetEntityCol;
    const normalizedTargetKeyExpr = buildCanonicalRecordKeySql(platform, targetRecordIdCol, true);

    const uuidOrKeyMatch = (grantAlias: string): string => {
        const ga = (c: string): string => qCol(platform, grantAlias, c);
        return (
            `(\n` +
            `    (${targetUuidCol} IS NOT NULL AND ${ga('RecordUUID')} = ${targetUuidCol})\n` +
            `    OR (${targetUuidCol} IS NULL AND ${ga('RecordKey')} = ${normalizedTargetKeyExpr})\n` +
            `)`
        );
    };

    const selfAnchorGuardParts: string[] = [];
    if (isSelfAnchored && spec.SelfAnchorConditionColumn?.trim()) {
        selfAnchorGuardParts.push(`${qCol(platform, outerAlias, spec.SelfAnchorConditionColumn.trim())} IS NOT NULL`);
    }
    if (isSelfAnchored) {
        selfAnchorGuardParts.push(`${targetEntityCol} IS NOT NULL`);
    }
    const innerStartupGuardPrefix =
        selfAnchorGuardParts.length > 0 ? `${selfAnchorGuardParts.join(' AND ')} AND ` : '';

    const recordGrantBranch =
        `(\n` +
        `    ${te('RecordAccessModel')} = ${strLit(platform, 'RecordGrant')}\n` +
        `    AND (\n` +
        `        EXISTS (\n` +
        `            SELECT 1\n` +
        `            FROM ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag')}\n` +
        `            WHERE ${innerStartupGuardPrefix}${rag('EntityID')} = ${resolvedTargetEntityExpr}\n` +
        `              AND ${indentLines(uuidOrKeyMatch('rag'), 14).trimStart()}\n` +
        `              AND ${rag('PropagatesToLinked')} = ${boolTrue(platform)}\n` +
        `              AND ${rag(capCol)} = ${boolTrue(platform)}\n` +
        `              AND (${rag('ExpiresAt')} IS NULL OR ${rag('ExpiresAt')} > ${nowFn(platform)})\n` +
        `              AND ${indentLines(buildGrantPrincipalOrBroadcastCondition(platform, coreSchema, 'rag', 'uep'), 14).trimStart()}\n` +
        `        )\n` +
        `        OR (\n` +
        `            ${te('HasContainmentClosure')} = ${boolTrue(platform)}\n` +
        `            AND ${targetUuidCol} IS NOT NULL\n` +
        `            AND EXISTS (\n` +
        `                SELECT 1\n` +
        `                FROM ${qTbl(platform, coreSchema, 'RecordHierarchyClosure', 'rhc_p')}\n` +
        `                INNER JOIN ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag')}\n` +
        `                    ON ${rag('EntityID')} = ${rhcP('EntityID')}\n` +
        `                   AND ${rag('RecordUUID')} = ${rhcP('AncestorUUID')}\n` +
        `                WHERE ${innerStartupGuardPrefix}${rhcP('EntityID')} = ${resolvedTargetEntityExpr}\n` +
        `                  AND ${rhcP('InheritanceScope')} = ${strLit(platform, 'Containment')}\n` +
        `                  AND ${rhcP('DescendantUUID')} = ${targetUuidCol}\n` +
        `                  AND ${rhcP('Depth')} > 0\n` +
        `                  AND ${rag('PropagatesToLinked')} = ${boolTrue(platform)}\n` +
        `                  AND ${rag(capCol)} = ${boolTrue(platform)}\n` +
        `                  AND (${rag('ExpiresAt')} IS NULL OR ${rag('ExpiresAt')} > ${nowFn(platform)})\n` +
        `                  AND ${indentLines(buildGrantPrincipalOrBroadcastCondition(platform, coreSchema, 'rag', 'uep'), 18).trimStart()}\n` +
        `            )\n` +
        `        )\n` +
        `    )\n` +
        `)`;

    const buildDefaultFallbackMutationGate = (epAlias: string, urAlias: string, epdAlias: string, urdAlias: string): string => {
        if (op === 'Read') {
            return '';
        }
        const reqPermCol: 'CanUpdate' | 'CanDelete' = op === 'Delete' ? 'CanDelete' : 'CanUpdate';
        const permGate = buildEntityPermissionCapabilityClause(
            platform,
            coreSchema,
            resolvedTargetEntityExpr,
            reqPermCol,
            epAlias,
            urAlias,
            epdAlias,
            urdAlias
        );
        if (op === 'Share' && spec.DefaultDelegateShareOwnerColumn?.trim()) {
            const shareOwnerCol = qCol(
                platform,
                outerAlias ?? (isSelfAnchored ? spec.LinkTableName.trim() : spec.AnchorTableName?.trim() || null),
                spec.DefaultDelegateShareOwnerColumn.trim(),
                Boolean((isSelfAnchored || spec.AnchorTableName) && !outerAlias)
            );
            const shareOwnerCheck = `(${shareOwnerCol} = '{{UserID}}' AND ${shareOwnerCol} <> '${CORE_ANONYMOUS_USER_ID_UPPER}' AND '{{IsAnonymous}}' <> '1')`;
            return `    AND (\n        ${shareOwnerCheck}\n        OR ${indentLines(permGate, 8).trimStart()}\n    )\n`;
        }
        return `    AND ${indentLines(permGate, 4).trimStart()}\n`;
    };

    const multiLinkSiblingGuard = !isSelfAnchored && spec.LinkFKColumn
        ? `    AND NOT EXISTS (\n` +
          `        SELECT 1\n` +
          `        FROM ${qTbl(platform, spec.LinkTableSchema, spec.LinkTableName, 'al_scoped')}\n` +
          `        INNER JOIN ${qTbl(platform, coreSchema, 'Entity', 'te_scoped')}\n` +
          `            ON ${qCol(platform, 'te_scoped', 'ID')} = ${qCol(platform, 'al_scoped', spec.TargetEntityIDColumn)}\n` +
          `        WHERE ${qCol(platform, 'al_scoped', spec.LinkFKColumn)} = ${qCol(platform, 'al', spec.LinkFKColumn)}\n` +
          `          AND ${qCol(platform, 'te_scoped', 'RecordAccessModel')} <> ${strLit(platform, 'Catalog')}\n` +
          `    )\n`
        : '';

    const catalogBranch =
        `(\n` +
        `    ${te('RecordAccessModel')} = ${strLit(platform, 'Catalog')}\n` +
        multiLinkSiblingGuard +
        `    AND EXISTS (\n` +
        `        SELECT 1\n` +
        `        FROM ${qTbl(platform, coreSchema, 'EntityPermission', 'ep')}\n` +
        `        INNER JOIN ${qTbl(platform, coreSchema, 'UserRole', 'ur')}\n` +
        `            ON ${ur('RoleID')} = ${ep('RoleID')}\n` +
        `        WHERE ${innerStartupGuardPrefix}${ep('EntityID')} = ${resolvedTargetEntityExpr}\n` +
        `          AND ${ur('UserID')} = '{{UserID}}'\n` +
        `          AND ${ep('CanRead')} = ${boolTrue(platform)}\n` +
        `          AND (${ep('Type')} IS NULL OR ${ep('Type')} <> ${strLit(platform, 'Deny')})\n` +
        `    )\n` +
        `    AND NOT EXISTS (\n` +
        `        SELECT 1\n` +
        `        FROM ${qTbl(platform, coreSchema, 'EntityPermission', 'epd')}\n` +
        `        INNER JOIN ${qTbl(platform, coreSchema, 'UserRole', 'urd')}\n` +
        `            ON ${urd('RoleID')} = ${epd('RoleID')}\n` +
        `        WHERE ${innerStartupGuardPrefix}${epd('EntityID')} = ${resolvedTargetEntityExpr}\n` +
        `          AND ${urd('UserID')} = '{{UserID}}'\n` +
        `          AND ${epd('CanRead')} = ${boolTrue(platform)}\n` +
        `          AND ${epd('Type')} = ${strLit(platform, 'Deny')}\n` +
        `    )\n` +
        buildDefaultFallbackMutationGate('ep_op', 'ur_op', 'epd_op', 'urd_op') +
        `)`;

    const targetBranches: string[] = [recordGrantBranch, catalogBranch];

    const permUnfilteredEntityIds: string[] = [];
    const permFilteredClauses: string[] = [];

    for (let idx = 0; idx < (spec.LegacyRowFilterTargets ?? []).length; idx++) {
        const legacyTarget = spec.LegacyRowFilterTargets![idx];
        const targetEntityId = (
            platform === 'postgresql' && legacyTarget.PostgresEntityID
                ? legacyTarget.PostgresEntityID
                : legacyTarget.EntityID
        ).toUpperCase();
        const usesPermGate = Boolean(legacyTarget.CheckEntityPermissions || legacyTarget.RoleFilters !== undefined);
        if (!usesPermGate) {
            const alias = `lt_${idx}`;
            const filterSql = platform === 'postgresql'
                ? legacyTarget.PostgresReadFilterSQL
                : legacyTarget.SqlServerReadFilterSQL;
            targetBranches.push(
                `(\n` +
                    `    ${te('RecordAccessModel')} = ${strLit(platform, 'LegacyRowFilter')}\n` +
                    `    AND ${te('ID')} = '${targetEntityId}'\n` +
                    `    AND ${targetUuidCol} IS NOT NULL\n` +
                    `    AND EXISTS (\n` +
                    `        SELECT 1\n` +
                    `        FROM ${qTbl(platform, legacyTarget.SchemaName, legacyTarget.BaseTable, alias)}\n` +
                    `        WHERE ${qCol(platform, alias, legacyTarget.PrimaryKeyColumn)} = ${targetUuidCol}\n` +
                    `          AND (${filterSql})\n` +
                    `    )\n` +
                    buildDefaultFallbackMutationGate('ep_op', 'ur_op', 'epd_op', 'urd_op') +
                    `)`
            );
            continue;
        }

        const roleFilters = legacyTarget.RoleFilters ?? [];
        if (roleFilters.length === 0) {
            permUnfilteredEntityIds.push(targetEntityId);
            continue;
        }

        const epL = (c: string): string => qCol(platform, 'ep_l', c);
        const filterClauses = roleFilters.map((rf, rfIdx) => {
            const alias = `lt_${idx}_${rfIdx}`;
            const filterSql = platform === 'postgresql' ? rf.PostgresReadFilterSQL : rf.SqlServerReadFilterSQL;
            const filterCond = rf.FilterID
                ? `${epL('ReadRLSFilterID')} = '${rf.FilterID.toUpperCase()}'`
                : `${epL('ReadRLSFilterID')} IS NOT NULL`;
            return (
                `(\n` +
                `    ${filterCond}\n` +
                `    AND EXISTS (\n` +
                `        SELECT 1\n` +
                `        FROM ${qTbl(platform, legacyTarget.SchemaName, legacyTarget.BaseTable, alias)}\n` +
                `        WHERE ${qCol(platform, alias, legacyTarget.PrimaryKeyColumn)} = ${targetUuidCol}\n` +
                `          AND (${filterSql})\n` +
                `    )\n` +
                `)`
            );
        });
        permFilteredClauses.push(
            `(\n` +
                `    ${te('ID')} = '${targetEntityId}'\n` +
                `    AND (\n` +
                `        ${epL('ReadRLSFilterID')} IS NULL\n` +
                filterClauses.map((fc) => `        OR ${indentLines(fc, 8).trimStart()}`).join('\n') +
                `\n    )\n` +
                `)`
        );
    }

    if (permUnfilteredEntityIds.length > 0 || permFilteredClauses.length > 0) {
        const epL = (c: string): string => qCol(platform, 'ep_l', c);
        const urL = (c: string): string => qCol(platform, 'ur_l', c);
        const epdL = (c: string): string => qCol(platform, 'epd_l', c);
        const urdL = (c: string): string => qCol(platform, 'urd_l', c);

        const matchClauses: string[] = [];
        if (permUnfilteredEntityIds.length > 0) {
            const idList = permUnfilteredEntityIds.map((id) => `'${id}'`).join(', ');
            const entityMatch = permUnfilteredEntityIds.length === 1
                ? `${te('ID')} = ${idList}`
                : `${te('ID')} IN (${idList})`;
            matchClauses.push(`(${entityMatch} AND ${epL('ReadRLSFilterID')} IS NULL)`);
        }
        matchClauses.push(...permFilteredClauses);

        targetBranches.push(
            `(\n` +
                `    ${te('RecordAccessModel')} = ${strLit(platform, 'LegacyRowFilter')}\n` +
                `    AND ${targetUuidCol} IS NOT NULL\n` +
                `    AND NOT EXISTS (\n` +
                `        SELECT 1\n` +
                `        FROM ${qTbl(platform, coreSchema, 'EntityPermission', 'epd_l')}\n` +
                `        INNER JOIN ${qTbl(platform, coreSchema, 'UserRole', 'urd_l')}\n` +
                `            ON ${urdL('RoleID')} = ${epdL('RoleID')}\n` +
                `        WHERE ${innerStartupGuardPrefix}${epdL('EntityID')} = ${resolvedTargetEntityExpr}\n` +
                `          AND ${urdL('UserID')} = '{{UserID}}'\n` +
                `          AND ${epdL('CanRead')} = ${boolTrue(platform)}\n` +
                `          AND ${epdL('Type')} = ${strLit(platform, 'Deny')}\n` +
                `    )\n` +
                `    AND EXISTS (\n` +
                `        SELECT 1\n` +
                `        FROM ${qTbl(platform, coreSchema, 'EntityPermission', 'ep_l')}\n` +
                `        INNER JOIN ${qTbl(platform, coreSchema, 'UserRole', 'ur_l')}\n` +
                `            ON ${urL('RoleID')} = ${epL('RoleID')}\n` +
                `        WHERE ${innerStartupGuardPrefix}${epL('EntityID')} = ${resolvedTargetEntityExpr}\n` +
                `          AND ${urL('UserID')} = '{{UserID}}'\n` +
                `          AND ${epL('CanRead')} = ${boolTrue(platform)}\n` +
                `          AND (${epL('Type')} IS NULL OR ${epL('Type')} <> ${strLit(platform, 'Deny')})\n` +
                `          AND (\n` +
                `              ${matchClauses.map((mc) => indentLines(mc, 14).trimStart()).join('\n              OR ')}\n` +
                `          )\n` +
                `    )\n` +
                buildDefaultFallbackMutationGate('ep_lop', 'ur_lop', 'epd_lop', 'urd_lop') +
                `)`
        );
    }

    const targetsUnion = `(\n${targetBranches.map((b) => indentLines(b, 4)).join('\n    OR ')}\n)`;

    const excludeTargetIds = [...new Set((spec.ExcludeTargetEntityIDs ?? []).map((id) => id.trim().toUpperCase()).filter(Boolean))];
    const excludeTargetCond =
        excludeTargetIds.length === 1
            ? `${targetEntityCol} <> '${excludeTargetIds[0]}'`
            : excludeTargetIds.length > 1
              ? `${targetEntityCol} NOT IN (${excludeTargetIds.map((id) => `'${id}'`).join(', ')})`
              : null;

    let coreLinkExists: string;
    if (isSelfAnchored) {
        const selfAnchorCond = spec.SelfAnchorConditionColumn?.trim()
            ? `${qCol(platform, outerAlias, spec.SelfAnchorConditionColumn.trim())} IS NOT NULL\n    AND `
            : '';
        coreLinkExists =
            `(\n` +
            `    ${selfAnchorCond}${targetEntityCol} IS NOT NULL\n` +
            (excludeTargetCond ? `    AND ${excludeTargetCond}\n` : '') +
            `    AND EXISTS (\n` +
            `        SELECT 1\n` +
            `        FROM ${qTbl(platform, coreSchema, 'Entity', 'te')}\n` +
            `        WHERE ${innerStartupGuardPrefix}${te('ID')} = ${targetEntityCol}\n` +
            `          AND ${indentLines(targetsUnion, 10).trimStart()}\n` +
            `    )\n` +
            `)`;
    } else {
        if (!spec.LinkFKColumn || spec.LinkFKColumn.trim().length === 0) {
            throw new Error(
                `GeneratePolymorphicAttachmentFilter: LinkFKColumn is required when IsSelfAnchoredLink is false ('${spec.LinkTableName}').`
            );
        }
        const linkFkCol = qCol(platform, 'al', spec.LinkFKColumn.trim());
        coreLinkExists =
            `${pkExpr} IN (\n` +
            `    SELECT ${linkFkCol}\n` +
            `    FROM ${qTbl(platform, spec.LinkTableSchema, spec.LinkTableName, 'al')}\n` +
            `    INNER JOIN ${qTbl(platform, coreSchema, 'Entity', 'te')}\n` +
            `        ON ${te('ID')} = ${targetEntityCol}\n` +
            `    WHERE ${linkFkCol} IS NOT NULL\n` +
            `      AND ${targetEntityCol} IS NOT NULL\n` +
            (excludeTargetCond ? `      AND ${excludeTargetCond}\n` : '') +
            `      AND ${indentLines(targetsUnion, 6).trimStart()}\n` +
            `)`;
    }

    if (spec.VisibilityField && spec.VisibilityField.trim().length > 0 && spec.InternalVisibilityValues && spec.InternalVisibilityValues.length > 0) {
        const visCol = qCol(platform, outerAlias, spec.VisibilityField.trim());
        const visPred =
            spec.InternalVisibilityValues.length === 1
                ? `${visCol} = ${strLit(platform, spec.InternalVisibilityValues[0])}`
                : `${visCol} IN (${spec.InternalVisibilityValues.map((v) => strLit(platform, v)).join(', ')})`;
        return `(\n    ${visPred}\n    AND ${indentLines(coreLinkExists, 4).trimStart()}\n)`;
    }

    return coreLinkExists;
}

export interface BuildLegacyRowFilterTargetsOptions {
    /** All entities used to construct the RLS parser catalog and locate active `LegacyRowFilter` targets. */
    readonly Entities: readonly EntityInfo[];
    /** Lookup map of `MJ: Row Level Security Filters` records keyed by raw or normalized UUID. */
    readonly FiltersById: ReadonlyMap<
        string,
        Pick<RowLevelSecurityFilterInfo, 'ID' | 'Name' | 'FilterText' | 'PlatformVariants'>
    >;
    /** Normalized or raw Entity IDs excluded from the returned `LegacyRowFilterTargets` list. */
    readonly ExcludeEntityIds?: ReadonlySet<string>;
    /** Optional raw filter SQL overrides keyed by normalized Filter ID (useful prior to metadata sync). */
    readonly FilterOverrides?: ReadonlyMap<string, { readonly SqlServer: string; readonly Postgres: string }>;
    /** Core schema name used for helper view resolution (defaults to `'__mj'`). */
    readonly CoreSchema?: string;
    /** Optional SQL Server Entity.ID lookup keyed by lowercase `Entity.Name` (overrides `Entity.ID` when generating cross-dialect specs from PG). */
    readonly SqlServerEntityIdsByName?: ReadonlyMap<string, string>;
    /** Optional PostgreSQL Entity.ID lookup keyed by lowercase `Entity.Name` (records distinct `PostgresEntityID` when PG differs from SQL Server). */
    readonly PostgresEntityIdsByName?: ReadonlyMap<string, string>;
    /** Optional `MJ: Row Level Security Filters.ID` set to omit from generated `RoleFilters` (e.g., self-referencing guest filters). */
    readonly ExcludeFilterIds?: ReadonlySet<string>;
}

function buildOuterColumnQualificationMap(
    entity: EntityInfo,
    alias: string,
    platform: DatabasePlatform
): Record<string, string> {
    const map: Record<string, string> = {};
    for (const field of entity.Fields ?? []) {
        if (!field.IsVirtual || field.IsComputed) {
            map[field.Name.toLowerCase()] = qCol(platform, alias, field.Name);
        }
    }
    return map;
}

/**
 * Qualifies outer base-table columns inside a `LegacyRowFilter` target predicate while preserving
 * runtime `{{UserID}}` / `{{IsAnonymous}}` / support-scope tokens so the expression can be embedded
 * inside an inner `EXISTS (SELECT 1 FROM <target_table> <alias> ...)` subquery cleanly.
 */
export function QualifyLegacyTargetFilterSql(
    rawFilterSql: string,
    platform: DatabasePlatform,
    entitySchema: RLSFilterEntitySchema,
    catalog: RLSFilterCatalog,
    outerColMap: Readonly<Record<string, string>>
): string {
    return RewriteFilterForNativeEnforcement(rawFilterSql, platform, entitySchema, catalog, {
        OuterColumnReplacements: outerColMap,
        PreserveTokens: true,
    }).SQL;
}

/**
 * Deterministically builds sorted `LegacyRowFilterTargets` entries across all active non-virtual,
 * non-infrastructure `'LegacyRowFilter'` entities not listed in `ExcludeEntityIds`, qualifying
 * each target role filter against its inner `lt_<idx>_<rfIdx>` alias while preserving stamped tokens.
 */
export function BuildLegacyRowFilterTargetsFromEntities(
    options: BuildLegacyRowFilterTargetsOptions
): LegacyRowFilterInlineTarget[] {
    const coreSchema = options.CoreSchema?.trim() || '__mj';
    const entitiesById = new Map<string, EntityInfo>();
    for (const entity of options.Entities) {
        if (entity.ID) {
            entitiesById.set(entity.ID.trim().toLowerCase(), entity);
        }
    }
    const filtersByNormalizedId = new Map<
        string,
        Pick<RowLevelSecurityFilterInfo, 'ID' | 'Name' | 'FilterText' | 'PlatformVariants'>
    >();
    for (const [key, filter] of options.FiltersById.entries()) {
        const fid = (filter.ID || key).trim().toLowerCase();
        if (fid) {
            filtersByNormalizedId.set(fid, filter);
        }
    }
    const excludedFilterIds = new Set<string>();
    for (const id of options.ExcludeFilterIds ?? []) {
        const norm = id.trim().toLowerCase();
        if (norm) {
            excludedFilterIds.add(norm);
        }
    }
    const excludedIds = new Set<string>();
    for (const id of options.ExcludeEntityIds ?? []) {
        const norm = id.trim().toLowerCase();
        if (norm) {
            excludedIds.add(norm);
        }
    }

    const lookupMapId = (map: ReadonlyMap<string, string> | undefined, entity: EntityInfo): string | null => {
        if (!map) return null;
        const nameKey = entity.Name.trim().toLowerCase();
        const found = map.get(entity.Name) ?? map.get(nameKey);
        return found && IsValidUUID(found) ? found.trim().toUpperCase() : null;
    };

    const catalog = BuildRLSFilterCatalogFromMetadata(options.Entities, coreSchema);
    const eligibleEntities = [...options.Entities]
        .filter((e) => {
            if (!e.ID || e.Status === 'Disabled' || e.VirtualEntity || IsRLSHelperViewSourceEntity(e.Name)) {
                return false;
            }
            if (e.RecordAccessModel !== 'LegacyRowFilter') {
                return false;
            }
            const ssId = lookupMapId(options.SqlServerEntityIdsByName, e);
            const pgId = lookupMapId(options.PostgresEntityIdsByName, e);
            if (excludedIds.has(e.ID.trim().toLowerCase())) {
                return false;
            }
            if (ssId && excludedIds.has(ssId.toLowerCase())) {
                return false;
            }
            if (pgId && excludedIds.has(pgId.toLowerCase())) {
                return false;
            }
            return true;
        })
        .sort((a, b) => ordinalCompare(a.Name, b.Name) || ordinalCompare(a.ID, b.ID));

    const targets: LegacyRowFilterInlineTarget[] = [];
    for (let ltIdx = 0; ltIdx < eligibleEntities.length; ltIdx++) {
        const targetIdx = targets.length;
        const entity = eligibleEntities[ltIdx];
        const entitySchema = BuildRLSFilterEntitySchema(entity, entitiesById);
        const filterIds = Array.from(
            new Set(
                (entity.Permissions ?? [])
                    .filter(
                        (p) =>
                            !p.IsDeny &&
                            (p.Type ?? 'Allow').trim().toLowerCase() !== 'deny' &&
                            Boolean(p.CanRead) &&
                            Boolean(p.ReadRLSFilterID)
                    )
                    .map((p) => p.ReadRLSFilterID!.trim().toLowerCase())
            )
        ).sort((a, b) => ordinalCompare(a, b));

        const roleFilters: LegacyRowFilterRoleFilterBranch[] = [];
        for (let rfIdx = 0; rfIdx < filterIds.length; rfIdx++) {
            const fid = filterIds[rfIdx];
            if (excludedFilterIds.has(fid)) {
                continue;
            }
            const filter = filtersByNormalizedId.get(fid);
            if (!filter) {
                continue;
            }
            const override = options.FilterOverrides?.get(fid);
            const rawSqlServer = (override?.SqlServer ?? filter.FilterText ?? '').trim();
            const parsedPg = ParsePlatformVariants(filter.PlatformVariants)?.FilterText?.postgresql?.trim();
            const rawPostgres = (override?.Postgres ?? (parsedPg && parsedPg.length > 0 ? parsedPg : rawSqlServer)).trim();
            if (!rawSqlServer || !rawPostgres) {
                continue;
            }

            const alias = `lt_${targetIdx}_${roleFilters.length}`;
            const ssOuterCols = buildOuterColumnQualificationMap(entity, alias, 'sqlserver');
            const pgOuterCols = buildOuterColumnQualificationMap(entity, alias, 'postgresql');
            roleFilters.push({
                FilterID: (filter.ID || fid).toUpperCase(),
                SqlServerReadFilterSQL: QualifyLegacyTargetFilterSql(
                    rawSqlServer,
                    'sqlserver',
                    entitySchema,
                    catalog,
                    ssOuterCols
                ),
                PostgresReadFilterSQL: QualifyLegacyTargetFilterSql(
                    rawPostgres,
                    'postgresql',
                    entitySchema,
                    catalog,
                    pgOuterCols
                ),
            });
        }

        const ssEntityId = lookupMapId(options.SqlServerEntityIdsByName, entity) ?? entity.ID.trim().toUpperCase();
        const pgEntityId = lookupMapId(options.PostgresEntityIdsByName, entity) ?? entity.ID.trim().toUpperCase();

        targets.push({
            EntityID: ssEntityId,
            ...(pgEntityId !== ssEntityId ? { PostgresEntityID: pgEntityId } : {}),
            SchemaName: entity.SchemaName,
            BaseTable: entity.BaseTable,
            PrimaryKeyColumn: entity.FirstPrimaryKey?.Name ?? 'ID', // first-pk-ok: LegacyRowFilter target joins on single UUID PK matched to RecordUUID
            CheckEntityPermissions: true,
            RoleFilters: roleFilters,
        });
    }

    return targets;
}

/**
 * Generates synchronized, comment-free SQL Server & PostgreSQL `Native / Native` predicates
 * for a polymorphic attachment anchor entity (`Conversation`, `Comment`, `Activity`, `File`,
 * `RecordArtifact`, `Transcript`, `NotetakerSession`, `FieldSuggestion`), paired with a
 * deterministic `-- @mj-rls-template-hash:` marker for drift checking.
 */
export function GeneratePolymorphicAttachmentFilter(
    spec: PolymorphicAttachmentFilterSpec
): GeneratedPolymorphicAttachmentFilter {
    validatePolymorphicAttachmentSpec(spec);
    const canonicalSpec = normalizePolymorphicAttachmentSpec(spec);
    const sqlServerText = compactGeneratedSql(buildPolymorphicPredicateForPlatform(spec, 'sqlserver'));
    const postgresText = compactGeneratedSql(buildPolymorphicPredicateForPlatform(spec, 'postgresql'));
    const templateHash = ComputePolymorphicAttachmentFilterHash(spec, sqlServerText, postgresText);
    const templateHashMarker = FormatRLSTemplateHashComment(templateHash);
    const platformVariantsJSON = JSON.stringify({
        FilterText: { postgresql: postgresText },
        _meta: {
            translatedBy: 'generator',
            sourceDialect: 'sqlserver',
            verified: true,
            templateHash,
            templateMarker: templateHashMarker,
            templateSpec: canonicalSpec,
        },
    });

    return {
        Spec: spec,
        SqlServerFilterText: sqlServerText,
        PostgresFilterText: postgresText,
        TemplateHash: templateHash,
        TemplateHashMarker: templateHashMarker,
        PlatformVariantsJSON: platformVariantsJSON,
    };
}

export interface RLSTemplateFilterRecord {
    readonly ID?: string | null;
    readonly Name?: string | null;
    readonly FilterText?: string | null;
    readonly PlatformVariants?: string | null;
}

export interface RLSTemplateDriftDetail {
    readonly FilterID: string | null;
    readonly FilterName: string;
    readonly ExpectedHash: string | null;
    readonly ActualHash: string | null;
    readonly Reasons: readonly string[];
}

export interface RLSTemplateCheckReport {
    readonly Healthy: boolean;
    readonly CheckedCount: number;
    readonly PassedCount: number;
    readonly Drifted: readonly RLSTemplateDriftDetail[];
}

function extractEmbeddedTemplateSpec(platformVariants: string | null | undefined): PolymorphicAttachmentFilterSpec | null {
    if (!platformVariants) {
        return null;
    }
    try {
        const parsed = JSON.parse(platformVariants) as {
            _meta?: { templateSpec?: unknown };
        };
        const spec = parseAttachmentSpecObject(parsed?._meta?.templateSpec);
        if (!spec) {
            return null;
        }
        validatePolymorphicAttachmentSpec(spec);
        return spec;
    } catch {
        return null;
    }
}

function parseAttachmentSpecObject(raw: unknown): PolymorphicAttachmentFilterSpec | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return null;
    }
    const obj = raw as Record<string, unknown>;
    if (
        typeof obj.AnchorEntityID !== 'string' ||
        typeof obj.LinkTableSchema !== 'string' ||
        typeof obj.LinkTableName !== 'string' ||
        typeof obj.TargetEntityIDColumn !== 'string' ||
        typeof obj.TargetRecordIDColumn !== 'string' ||
        typeof obj.TargetRecordUUIDColumn !== 'string'
    ) {
        return null;
    }
    return {
        AnchorEntityID: obj.AnchorEntityID,
        ...(typeof obj.PostgresAnchorEntityID === 'string' ? { PostgresAnchorEntityID: obj.PostgresAnchorEntityID } : {}),
        AnchorTableName: typeof obj.AnchorTableName === 'string' ? obj.AnchorTableName : null,
        AnchorPrimaryKeyColumn: typeof obj.AnchorPrimaryKeyColumn === 'string' ? obj.AnchorPrimaryKeyColumn : undefined,
        ...(obj.Operation === 'Update' || obj.Operation === 'Delete' || obj.Operation === 'Share'
            ? { Operation: obj.Operation }
            : {}),
        ...(obj.LinkOperation === 'Read' ||
        obj.LinkOperation === 'Update' ||
        obj.LinkOperation === 'Delete' ||
        obj.LinkOperation === 'Share'
            ? { LinkOperation: obj.LinkOperation }
            : {}),
        ...(obj.SkipDirectGrants ? { SkipDirectGrants: true } : {}),
        ...(obj.Mode === 'CreateOwnOrEditableDelegate' ? { Mode: obj.Mode } : {}),
        ...(typeof obj.DefaultDelegateShareOwnerColumn === 'string'
            ? { DefaultDelegateShareOwnerColumn: obj.DefaultDelegateShareOwnerColumn }
            : {}),
        DirectOwnerField: typeof obj.DirectOwnerField === 'string' ? obj.DirectOwnerField : null,
        DirectNonAnchoredGuardColumn:
            typeof obj.DirectNonAnchoredGuardColumn === 'string' ? obj.DirectNonAnchoredGuardColumn : null,
        DirectNonAnchoredGuardColumns: Array.isArray(obj.DirectNonAnchoredGuardColumns)
            ? obj.DirectNonAnchoredGuardColumns.filter((v): v is string => typeof v === 'string')
            : undefined,
        VisibilityField: typeof obj.VisibilityField === 'string' ? obj.VisibilityField : null,
        InternalVisibilityValues: Array.isArray(obj.InternalVisibilityValues)
            ? obj.InternalVisibilityValues.filter((v): v is string => typeof v === 'string')
            : undefined,
        LinkTableSchema: obj.LinkTableSchema,
        LinkTableName: obj.LinkTableName,
        LinkFKColumn: typeof obj.LinkFKColumn === 'string' ? obj.LinkFKColumn : null,
        IsSelfAnchoredLink: Boolean(obj.IsSelfAnchoredLink),
        SelfAnchorConditionColumn: typeof obj.SelfAnchorConditionColumn === 'string' ? obj.SelfAnchorConditionColumn : null,
        TargetEntityIDColumn: obj.TargetEntityIDColumn,
        TargetRecordIDColumn: obj.TargetRecordIDColumn,
        TargetRecordUUIDColumn: obj.TargetRecordUUIDColumn,
        UseContainmentOnAnchor: Boolean(obj.UseContainmentOnAnchor),
        IsJunctionLinkAnchor: obj.IsJunctionLinkAnchor ? true : undefined,
        CoreSchema: typeof obj.CoreSchema === 'string' ? obj.CoreSchema : undefined,
        LegacyRowFilterTargets: parseLegacyRowFilterTargets(obj.LegacyRowFilterTargets),
        FolderInheritSpec: parseFolderInheritSpec(obj.FolderInheritSpec),
        CollectionMembershipSpec: parseCollectionMembershipSpec(obj.CollectionMembershipSpec),
        RequiredReadableTargetSpec: parseRequiredTargetSpec(obj.RequiredReadableTargetSpec),
        ExtraAccessBranches: parseExtraAccessBranches(obj.ExtraAccessBranches),
        ExcludeTargetEntityIDs: Array.isArray(obj.ExcludeTargetEntityIDs)
            ? obj.ExcludeTargetEntityIDs.filter((v): v is string => typeof v === 'string')
            : undefined,
        OuterTableAlias: typeof obj.OuterTableAlias === 'string' ? obj.OuterTableAlias : null,
    };
}

function parseLegacyRowFilterTargets(raw: unknown): LegacyRowFilterInlineTarget[] | undefined {
    if (!Array.isArray(raw)) {
        return undefined;
    }
    return raw
        .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
        .filter(
            (item) =>
                typeof item.EntityID === 'string' &&
                typeof item.SchemaName === 'string' &&
                typeof item.BaseTable === 'string' &&
                typeof item.PrimaryKeyColumn === 'string'
        )
        .map((item) => ({
            EntityID: item.EntityID as string,
            ...(typeof item.PostgresEntityID === 'string' ? { PostgresEntityID: item.PostgresEntityID } : {}),
            SchemaName: item.SchemaName as string,
            BaseTable: item.BaseTable as string,
            PrimaryKeyColumn: item.PrimaryKeyColumn as string,
            ...(typeof item.SqlServerReadFilterSQL === 'string' ? { SqlServerReadFilterSQL: item.SqlServerReadFilterSQL } : {}),
            ...(typeof item.PostgresReadFilterSQL === 'string' ? { PostgresReadFilterSQL: item.PostgresReadFilterSQL } : {}),
            ...(item.CheckEntityPermissions ? { CheckEntityPermissions: true } : {}),
            ...(Array.isArray(item.RoleFilters)
                ? {
                      RoleFilters: item.RoleFilters
                          .filter((rf): rf is Record<string, unknown> => Boolean(rf) && typeof rf === 'object' && !Array.isArray(rf))
                          .filter(
                              (rf) =>
                                  typeof rf.SqlServerReadFilterSQL === 'string' &&
                                  typeof rf.PostgresReadFilterSQL === 'string'
                          )
                          .map((rf) => ({
                              ...(typeof rf.FilterID === 'string' ? { FilterID: rf.FilterID } : {}),
                              SqlServerReadFilterSQL: rf.SqlServerReadFilterSQL as string,
                              PostgresReadFilterSQL: rf.PostgresReadFilterSQL as string,
                          })),
                  }
                : {}),
        }));
}

function parseRequiredTargetSpec(raw: unknown): PolymorphicRequiredTargetSpec | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return null;
    }
    const obj = raw as Record<string, unknown>;
    if (
        typeof obj.FKColumn !== 'string' ||
        typeof obj.TargetSchema !== 'string' ||
        typeof obj.TargetTable !== 'string' ||
        typeof obj.TargetPKColumn !== 'string' ||
        typeof obj.TargetAlias !== 'string'
    ) {
        return null;
    }
    const inner = parseAttachmentSpecObject(obj.TargetSpec);
    if (!inner) {
        return null;
    }
    return {
        FKColumn: obj.FKColumn,
        TargetSchema: obj.TargetSchema,
        TargetTable: obj.TargetTable,
        TargetPKColumn: obj.TargetPKColumn,
        TargetAlias: obj.TargetAlias,
        TargetSpec: inner,
    };
}

function parseSingleJoin(raw: unknown): PolymorphicSingleJoin | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return null;
    }
    const obj = raw as Record<string, unknown>;
    if (
        typeof obj.SchemaName !== 'string' ||
        typeof obj.TableName !== 'string' ||
        typeof obj.Alias !== 'string' ||
        typeof obj.OuterFKColumn !== 'string' ||
        typeof obj.TargetFKColumn !== 'string'
    ) {
        return null;
    }
    return {
        SchemaName: obj.SchemaName,
        TableName: obj.TableName,
        Alias: obj.Alias,
        OuterFKColumn: obj.OuterFKColumn,
        TargetFKColumn: obj.TargetFKColumn,
        ...parseEntityIDFilter(obj),
    };
}

function parseEntityIDFilter(obj: Record<string, unknown>): EntityIDFilter {
    if (typeof obj.FilterColumn !== 'string' || typeof obj.FilterUUID !== 'string') {
        return {};
    }
    return {
        FilterColumn: obj.FilterColumn,
        FilterUUID: obj.FilterUUID,
        ...(typeof obj.PostgresFilterUUID === 'string' ? { PostgresFilterUUID: obj.PostgresFilterUUID } : {}),
    };
}

function parseLinkHop(raw: unknown): PolymorphicLinkHop | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return null;
    }
    const obj = raw as Record<string, unknown>;
    if (
        typeof obj.SchemaName !== 'string' ||
        typeof obj.TableName !== 'string' ||
        typeof obj.Alias !== 'string' ||
        typeof obj.MatchColumn !== 'string' ||
        !Array.isArray(obj.NextColumns) ||
        !obj.NextColumns.every((c): c is string => typeof c === 'string')
    ) {
        return null;
    }
    return {
        SchemaName: obj.SchemaName,
        TableName: obj.TableName,
        Alias: obj.Alias,
        MatchColumn: obj.MatchColumn,
        NextColumns: obj.NextColumns,
        ...parseEntityIDFilter(obj),
    };
}

function parseLinkPath(raw: unknown): PolymorphicLinkPath | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return null;
    }
    const obj = raw as Record<string, unknown>;
    const hops = Array.isArray(obj.Hops) ? obj.Hops.map(parseLinkHop) : [];
    if (hops.length === 0 || !hops.every((hop): hop is PolymorphicLinkHop => hop !== null)) {
        return null;
    }
    if (!obj.RoleGate) {
        return { Hops: hops };
    }
    // An unreadable gate drops the whole path: a path without its gate would let more users through.
    const gate = obj.RoleGate as Record<string, unknown>;
    if (typeof gate.EntityID !== 'string' || typeof gate.ReadRLSFilterID !== 'string') {
        return null;
    }
    return {
        Hops: hops,
        RoleGate: {
            EntityID: gate.EntityID,
            ReadRLSFilterID: gate.ReadRLSFilterID,
            ...(typeof gate.PostgresEntityID === 'string' ? { PostgresEntityID: gate.PostgresEntityID } : {}),
        },
    };
}

function parseExtraAccessBranches(raw: unknown): PolymorphicExtraAccessBranchSpec[] | undefined {
    if (!Array.isArray(raw)) {
        return undefined;
    }
    const out: PolymorphicExtraAccessBranchSpec[] = [];
    for (const item of raw) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const obj = item as Record<string, unknown>;
        if (typeof obj.OuterMatchColumn !== 'string') continue;
        if (obj.Kind === 'NestedAttachmentTarget') {
            const inner = parseAttachmentSpecObject(obj.TargetSpec);
            if (
                !inner ||
                typeof obj.TargetSchema !== 'string' ||
                typeof obj.TargetTable !== 'string' ||
                typeof obj.TargetAlias !== 'string' ||
                typeof obj.TargetPKColumn !== 'string'
            ) {
                continue;
            }
            const thj = obj.ViaTwoHopJoin && typeof obj.ViaTwoHopJoin === 'object' && !Array.isArray(obj.ViaTwoHopJoin)
                ? (obj.ViaTwoHopJoin as Record<string, unknown>)
                : null;
            out.push({
                Kind: 'NestedAttachmentTarget',
                OuterMatchColumn: obj.OuterMatchColumn,
                TargetSchema: obj.TargetSchema,
                TargetTable: obj.TargetTable,
                TargetAlias: obj.TargetAlias,
                TargetPKColumn: obj.TargetPKColumn,
                SoftDeleteColumn: typeof obj.SoftDeleteColumn === 'string' ? obj.SoftDeleteColumn : null,
                DirectMatchColumns: Array.isArray(obj.DirectMatchColumns)
                    ? obj.DirectMatchColumns.filter((v): v is string => typeof v === 'string')
                    : undefined,
                ViaSingleJoin: parseSingleJoin(obj.ViaSingleJoin),
                LinkPaths: Array.isArray(obj.LinkPaths)
                    ? obj.LinkPaths.map(parseLinkPath).filter((path): path is PolymorphicLinkPath => path !== null)
                    : undefined,
                ViaTwoHopJoin:
                    thj &&
                    typeof thj.LeafSchema === 'string' &&
                    typeof thj.LeafTable === 'string' &&
                    typeof thj.LeafAlias === 'string' &&
                    typeof thj.LeafOuterFKColumn === 'string' &&
                    typeof thj.LeafParentFKColumn === 'string' &&
                    typeof thj.ParentSchema === 'string' &&
                    typeof thj.ParentTable === 'string' &&
                    typeof thj.ParentAlias === 'string' &&
                    typeof thj.ParentPKColumn === 'string' &&
                    typeof thj.ParentTargetFKColumn === 'string'
                        ? {
                              LeafSchema: thj.LeafSchema,
                              LeafTable: thj.LeafTable,
                              LeafAlias: thj.LeafAlias,
                              LeafOuterFKColumn: thj.LeafOuterFKColumn,
                              LeafParentFKColumn: thj.LeafParentFKColumn,
                              ParentSchema: thj.ParentSchema,
                              ParentTable: thj.ParentTable,
                              ParentAlias: thj.ParentAlias,
                              ParentPKColumn: thj.ParentPKColumn,
                              ParentTargetFKColumn: thj.ParentTargetFKColumn,
                          }
                        : null,
                TargetSpec: inner,
            });
        } else if (obj.Kind === 'RecordGrantTarget') {
            if (
                typeof obj.TargetSchema !== 'string' ||
                typeof obj.TargetTable !== 'string' ||
                typeof obj.TargetAlias !== 'string' ||
                typeof obj.TargetPKColumn !== 'string' ||
                typeof obj.TargetFKColumn !== 'string' ||
                typeof obj.TargetEntityID !== 'string'
            ) {
                continue;
            }
            out.push({
                Kind: 'RecordGrantTarget',
                OuterMatchColumn: obj.OuterMatchColumn,
                TargetSchema: obj.TargetSchema,
                TargetTable: obj.TargetTable,
                TargetAlias: obj.TargetAlias,
                TargetPKColumn: obj.TargetPKColumn,
                TargetFKColumn: obj.TargetFKColumn,
                TargetEntityID: obj.TargetEntityID,
                ...(typeof obj.PostgresTargetEntityID === 'string'
                    ? { PostgresTargetEntityID: obj.PostgresTargetEntityID }
                    : {}),
                CoreSchema: typeof obj.CoreSchema === 'string' ? obj.CoreSchema : null,
            });
        } else if (obj.Kind === 'OwnerChain' && Array.isArray(obj.Hops) && typeof obj.OwnerColumn === 'string') {
            const hops = obj.Hops
                .filter((h): h is Record<string, unknown> => Boolean(h) && typeof h === 'object' && !Array.isArray(h))
                .filter(
                    (h) =>
                        typeof h.SchemaName === 'string' &&
                        typeof h.TableName === 'string' &&
                        typeof h.Alias === 'string' &&
                        typeof h.MatchLeftColumn === 'string'
                )
                .map((h) => ({
                    SchemaName: h.SchemaName as string,
                    TableName: h.TableName as string,
                    Alias: h.Alias as string,
                    MatchLeftColumn: h.MatchLeftColumn as string,
                    ...(typeof h.NextJoinColumn === 'string' ? { NextJoinColumn: h.NextJoinColumn } : {}),
                    FilterEqualsColumn: typeof h.FilterEqualsColumn === 'string' ? h.FilterEqualsColumn : null,
                    FilterEqualsValue: typeof h.FilterEqualsValue === 'string' ? h.FilterEqualsValue : null,
                    FilterIsNullColumn: typeof h.FilterIsNullColumn === 'string' ? h.FilterIsNullColumn : null,
                }));
            if (hops.length > 0) {
                out.push({
                    Kind: 'OwnerChain',
                    OuterMatchColumn: obj.OuterMatchColumn,
                    Hops: hops,
                    OwnerColumn: obj.OwnerColumn,
                });
            }
        } else if (obj.Kind === 'CatalogReadCheck') {
            const parsedFkCols = Array.isArray(obj.TableFKColumns)
                ? obj.TableFKColumns.filter((v): v is string => typeof v === 'string')
                : undefined;
            if (
                typeof obj.TableSchema !== 'string' ||
                typeof obj.TableName !== 'string' ||
                typeof obj.TableAlias !== 'string' ||
                (typeof obj.TableFKColumn !== 'string' && (!parsedFkCols || parsedFkCols.length === 0)) ||
                typeof obj.CatalogEntityID !== 'string'
            ) {
                continue;
            }
            out.push({
                Kind: 'CatalogReadCheck',
                OuterMatchColumn: obj.OuterMatchColumn,
                TableSchema: obj.TableSchema,
                TableName: obj.TableName,
                TableAlias: obj.TableAlias,
                ...(parsedFkCols && parsedFkCols.length > 0
                    ? { TableFKColumns: parsedFkCols }
                    : { TableFKColumn: obj.TableFKColumn as string }),
                CatalogEntityID: obj.CatalogEntityID,
                CoreSchema: typeof obj.CoreSchema === 'string' ? obj.CoreSchema : null,
            });
        }
    }
    return out.length > 0 ? out : undefined;
}

function parseCollectionMembershipSpec(raw: unknown): PolymorphicCollectionMembershipSpec | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return null;
    }
    const cm = raw as Record<string, unknown>;
    if (
        typeof cm.CollectionEntityID !== 'string' ||
        typeof cm.JunctionSchema !== 'string' ||
        typeof cm.JunctionTable !== 'string' ||
        typeof cm.JunctionCollectionIDColumn !== 'string'
    ) {
        return null;
    }
    const rawDefer = cm.DeferDelegate && typeof cm.DeferDelegate === 'object' && !Array.isArray(cm.DeferDelegate)
        ? (cm.DeferDelegate as Record<string, unknown>)
        : null;
    const deferDelegate =
        rawDefer &&
        typeof rawDefer.DelegateEntityIDColumn === 'string' &&
        typeof rawDefer.DelegateRecordUUIDColumn === 'string' &&
        typeof rawDefer.DelegateEntityID === 'string' &&
        typeof rawDefer.TargetSchema === 'string' &&
        typeof rawDefer.TargetTable === 'string' &&
        typeof rawDefer.TargetPKColumn === 'string' &&
        typeof rawDefer.VisibilityField === 'string' &&
        Array.isArray(rawDefer.DeferValues)
            ? {
                  DelegateEntityIDColumn: rawDefer.DelegateEntityIDColumn,
                  DelegateRecordUUIDColumn: rawDefer.DelegateRecordUUIDColumn,
                  DelegateEntityID: rawDefer.DelegateEntityID,
                  ...(typeof rawDefer.PostgresDelegateEntityID === 'string'
                      ? { PostgresDelegateEntityID: rawDefer.PostgresDelegateEntityID }
                      : {}),
                  TargetSchema: rawDefer.TargetSchema,
                  TargetTable: rawDefer.TargetTable,
                  TargetPKColumn: rawDefer.TargetPKColumn,
                  VisibilityField: rawDefer.VisibilityField,
                  DeferValues: rawDefer.DeferValues.filter((v): v is string => typeof v === 'string'),
              }
            : null;
    return {
        CollectionEntityID: cm.CollectionEntityID,
        JunctionSchema: cm.JunctionSchema,
        JunctionTable: cm.JunctionTable,
        JunctionCollectionIDColumn: cm.JunctionCollectionIDColumn,
        JunctionVersionIDColumn: typeof cm.JunctionVersionIDColumn === 'string' ? cm.JunctionVersionIDColumn : null,
        VersionSchema: typeof cm.VersionSchema === 'string' ? cm.VersionSchema : null,
        VersionTable: typeof cm.VersionTable === 'string' ? cm.VersionTable : null,
        VersionTargetIDColumn: typeof cm.VersionTargetIDColumn === 'string' ? cm.VersionTargetIDColumn : null,
        JunctionDirectTargetIDColumn:
            typeof cm.JunctionDirectTargetIDColumn === 'string' ? cm.JunctionDirectTargetIDColumn : null,
        IncludeContainmentAncestors: Boolean(cm.IncludeContainmentAncestors),
        GuardColumnsAnyNull: Array.isArray(cm.GuardColumnsAnyNull)
            ? cm.GuardColumnsAnyNull.filter((v): v is string => typeof v === 'string')
            : undefined,
        ...(deferDelegate ? { DeferDelegate: deferDelegate } : {}),
    };
}

function parseFolderInheritSpec(raw: unknown): PolymorphicFolderInheritSpec | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return null;
    }
    const fi = raw as Record<string, unknown>;
    if (
        typeof fi.FolderEntityID !== 'string' ||
        typeof fi.FolderIDColumn !== 'string' ||
        typeof fi.OptInJsonColumn !== 'string' ||
        !Array.isArray(fi.OptInTrueSpellings)
    ) {
        return null;
    }
    return {
        FolderEntityID: fi.FolderEntityID,
        FolderIDColumn: fi.FolderIDColumn,
        ParentExclusionColumn: typeof fi.ParentExclusionColumn === 'string' ? fi.ParentExclusionColumn : null,
        OptInJsonColumn: fi.OptInJsonColumn,
        OptInTrueSpellings: fi.OptInTrueSpellings.filter((v): v is string => typeof v === 'string'),
        ExcludeTypeColumn: typeof fi.ExcludeTypeColumn === 'string' ? fi.ExcludeTypeColumn : null,
        ExcludeTypeValue: typeof fi.ExcludeTypeValue === 'string' ? fi.ExcludeTypeValue : null,
        ExcludeAnchoredColumns: Array.isArray(fi.ExcludeAnchoredColumns)
            ? fi.ExcludeAnchoredColumns.filter((v): v is string => typeof v === 'string')
            : undefined,
    };
}

/**
 * Verifies every `MJ: Row Level Security Filters` record generated from a canonical polymorphic
 * template (`-- @mj-rls-template-hash:` or registered `canonicalSpecs`) across SQL Server, PostgreSQL,
 * and SHA-256 hash integrity (`mj rls reconcile --check-rls-templates`).
 */
export function CheckPolymorphicAttachmentTemplates(
    filters: readonly RLSTemplateFilterRecord[],
    canonicalSpecsByKey?: ReadonlyMap<string, PolymorphicAttachmentFilterSpec>
): RLSTemplateCheckReport {
    const drifted: RLSTemplateDriftDetail[] = [];
    let checkedCount = 0;
    let passedCount = 0;

    for (const f of filters) {
        const idNorm = f.ID ? f.ID.trim().toLowerCase() : null;
        const nameNorm = f.Name ? f.Name.trim().toLowerCase() : '';
        const registeredSpec =
            (idNorm ? canonicalSpecsByKey?.get(idNorm) : undefined) ??
            (nameNorm ? canonicalSpecsByKey?.get(nameNorm) : undefined) ??
            null;
        const hashFromVariant = ExtractRLSTemplateHash(f.PlatformVariants);
        const hashFromFilter = ExtractRLSTemplateHash(f.FilterText);
        const hasTemplateMarker = Boolean(hashFromVariant || hashFromFilter);

        if (!registeredSpec && !hasTemplateMarker) {
            continue;
        }

        checkedCount++;
        const spec = registeredSpec ?? extractEmbeddedTemplateSpec(f.PlatformVariants);
        if (!spec) {
            drifted.push({
                FilterID: f.ID ?? null,
                FilterName: f.Name ?? f.ID ?? 'Unknown RLS Filter',
                ExpectedHash: null,
                ActualHash: hashFromVariant ?? hashFromFilter,
                Reasons: ['Filter carries @mj-rls-template-hash marker without a valid _meta.templateSpec or registered canonical spec.'],
            });
            continue;
        }

        const verify = VerifyPolymorphicAttachmentTemplate(spec, f);
        if (verify.Matches) {
            passedCount++;
        } else {
            drifted.push({
                FilterID: f.ID ?? null,
                FilterName: f.Name ?? f.ID ?? 'Unknown RLS Filter',
                ExpectedHash: verify.ExpectedHash,
                ActualHash: verify.ActualHash,
                Reasons: verify.Reasons,
            });
        }
    }

    return {
        Healthy: drifted.length === 0,
        CheckedCount: checkedCount,
        PassedCount: passedCount,
        Drifted: drifted,
    };
}

async function loadLiveTemplateFilterRecords(options: {
    readonly Platform: DatabasePlatform;
    readonly Conn?: CodeGenConnection | null;
    readonly Provider?: { readonly RowLevelSecurityFilters?: readonly RLSTemplateFilterRecord[] } | null;
    readonly Filters?: readonly RLSTemplateFilterRecord[];
    readonly CoreSchema?: string;
}): Promise<RLSTemplateFilterRecord[]> {
    if (options.Filters) {
        return [...options.Filters];
    }
    if (options.Conn && typeof options.Conn.query === 'function') {
        const coreSchema = ValidateSqlIdentifierOrThrow(
            options.CoreSchema?.trim() || MjCoreSchema() || '__mj',
            'loadLiveTemplateFilterRecords.CoreSchema'
        );
        const dialect = GetDialect(options.Platform);
        const q = (c: string): string => dialect.Writer.QuoteIdentifier(c);
        const tbl = dialect.Writer.QuoteSchema(coreSchema, 'RowLevelSecurityFilter');
        const res = await options.Conn.query(
            `SELECT ${q('ID')}, ${q('Name')}, ${q('FilterText')}, ${q('PlatformVariants')} FROM ${tbl} ORDER BY ${q('Name')}`
        );
        const rows = (res.recordset ?? []) as Array<Record<string, unknown>>;
        return rows.map((r) => ({
            ID: typeof r.ID === 'string' ? r.ID : null,
            Name: typeof r.Name === 'string' ? r.Name : null,
            FilterText: typeof r.FilterText === 'string' ? r.FilterText : null,
            PlatformVariants: typeof r.PlatformVariants === 'string' ? r.PlatformVariants : null,
        }));
    }
    if (options.Provider?.RowLevelSecurityFilters) {
        return [...options.Provider.RowLevelSecurityFilters];
    }
    return [];
}

/** Entity metadata projection inspected by {@link VerifyLiveAnchorCutover}. */
export interface AnchorCutoverEntityRecord {
    readonly ID: string;
    readonly Name: string;
    readonly SchemaName: string;
    readonly BaseTable: string;
    readonly RecordAccessModel?: EntityInfo['RecordAccessModel'] | null;
    readonly Status?: EntityInfo['Status'] | null;
    readonly VirtualEntity?: boolean | null;
}

export interface AnchorCutoverUncoveredEntity {
    readonly EntityID: string;
    readonly EntityName: string;
    readonly SchemaName: string;
    readonly BaseTable: string;
}

export interface AnchorCutoverUncoveredTemplate {
    readonly FilterID: string | null;
    readonly FilterName: string;
    readonly AnchorEntityID: string;
    readonly MissingLegacyEntityNames: readonly string[];
}

export interface VerifyAnchorCutoverOptions {
    readonly Platform: DatabasePlatform;
    readonly Conn?: CodeGenConnection | null;
    readonly Provider?: {
        readonly Entities?: readonly AnchorCutoverEntityRecord[];
        readonly RowLevelSecurityFilters?: readonly RLSTemplateFilterRecord[];
    } | null;
    readonly Entities?: readonly AnchorCutoverEntityRecord[];
    readonly Filters?: readonly RLSTemplateFilterRecord[];
    readonly CoreSchema?: string;
    readonly CanonicalSpecsByKey?: ReadonlyMap<string, PolymorphicAttachmentFilterSpec>;
}

export interface AnchorCutoverVerificationResult {
    readonly CanCutover: boolean;
    readonly LegacyRowFilterEntities: readonly AnchorCutoverUncoveredEntity[];
    readonly UncoveredTemplates: readonly AnchorCutoverUncoveredTemplate[];
    readonly TemplateCheck: RLSTemplateCheckReport;
    readonly Errors: readonly string[];
}

async function loadLiveAnchorCutoverEntities(options: VerifyAnchorCutoverOptions): Promise<AnchorCutoverEntityRecord[]> {
    if (options.Entities) {
        return [...options.Entities];
    }
    if (options.Conn && typeof options.Conn.query === 'function') {
        const coreSchema = ValidateSqlIdentifierOrThrow(
            options.CoreSchema?.trim() || MjCoreSchema() || '__mj',
            'loadLiveAnchorCutoverEntities.CoreSchema'
        );
        const dialect = GetDialect(options.Platform);
        const q = (c: string): string => dialect.Writer.QuoteIdentifier(c);
        const tbl = dialect.Writer.QuoteSchema(coreSchema, 'Entity');
        const res = await options.Conn.query(
            `SELECT ${q('ID')}, ${q('Name')}, ${q('SchemaName')}, ${q('BaseTable')}, ${q('RecordAccessModel')}, ${q('Status')}, ${q('VirtualEntity')} FROM ${tbl} ORDER BY ${q('Name')}`
        );
        const rows = (res.recordset ?? []) as Array<Record<string, unknown>>;
        return rows
            .filter((r) => typeof r.ID === 'string' && typeof r.Name === 'string')
            .map((r) => ({
                ID: r.ID as string,
                Name: r.Name as string,
                SchemaName: typeof r.SchemaName === 'string' ? r.SchemaName : '__mj',
                BaseTable: typeof r.BaseTable === 'string' ? r.BaseTable : '',
                RecordAccessModel:
                    typeof r.RecordAccessModel === 'string'
                        ? (r.RecordAccessModel as EntityInfo['RecordAccessModel'])
                        : null,
                Status: typeof r.Status === 'string' ? (r.Status as EntityInfo['Status']) : 'Active',
                VirtualEntity: Boolean(r.VirtualEntity),
            }));
    }
    if (options.Provider?.Entities) {
        return [...options.Provider.Entities];
    }
    return [];
}

/**
 * Verifies Slice 4 polymorphic anchor cutover readiness (`mj rls reconcile --verify-anchor-cutover`):
 * blocks anchor cutover whenever any active non-virtual entity holds
 * `RecordAccessModel = 'LegacyRowFilter'` unless Option (b) inline `LegacyRowFilterTargets` on every
 * template-backed anchor filter covers ALL active `'LegacyRowFilter'` entities (and no template has
 * drifted from its canonical hash).
 */
export async function VerifyLiveAnchorCutover(
    options: VerifyAnchorCutoverOptions
): Promise<AnchorCutoverVerificationResult> {
    const [entities, filterRecords] = await Promise.all([
        loadLiveAnchorCutoverEntities(options),
        loadLiveTemplateFilterRecords(options),
    ]);
    const templateCheck = CheckPolymorphicAttachmentTemplates(filterRecords, options.CanonicalSpecsByKey);
    const errors: string[] = [];

    for (const drift of templateCheck.Drifted) {
        errors.push(`RLS template drift in '${drift.FilterName}': ${drift.Reasons.join('; ')}`);
    }

    const legacyEntities: AnchorCutoverUncoveredEntity[] = entities
        .filter(
            (e) =>
                (e.Status ?? 'Active') !== 'Disabled' &&
                !e.VirtualEntity &&
                !IsRLSHelperViewSourceEntity(e.Name) &&
                (e.RecordAccessModel ?? '').trim() === 'LegacyRowFilter'
        )
        .map((e) => ({
            EntityID: e.ID,
            EntityName: e.Name,
            SchemaName: e.SchemaName,
            BaseTable: e.BaseTable,
        }));

    const uncoveredTemplates: AnchorCutoverUncoveredTemplate[] = [];
    if (legacyEntities.length > 0) {
        const activeSpecs: Array<{
            FilterID: string | null;
            FilterName: string;
            Spec: PolymorphicAttachmentFilterSpec;
        }> = [];
        const seenFilterKeys = new Set<string>();

        for (const f of filterRecords) {
            const idNorm = f.ID ? f.ID.trim().toLowerCase() : null;
            const nameNorm = f.Name ? f.Name.trim().toLowerCase() : '';
            const reg =
                (idNorm ? options.CanonicalSpecsByKey?.get(idNorm) : undefined) ??
                (nameNorm ? options.CanonicalSpecsByKey?.get(nameNorm) : undefined) ??
                null;
            const embedded = extractEmbeddedTemplateSpec(f.PlatformVariants);
            const spec = reg ?? embedded;
            if (!spec) {
                continue;
            }
            activeSpecs.push({
                FilterID: f.ID ?? null,
                FilterName: f.Name ?? f.ID ?? 'Unknown RLS Filter',
                Spec: spec,
            });
            if (idNorm) seenFilterKeys.add(idNorm);
            if (nameNorm) seenFilterKeys.add(nameNorm);
        }

        if (activeSpecs.length === 0 && options.CanonicalSpecsByKey) {
            for (const [key, spec] of options.CanonicalSpecsByKey.entries()) {
                if (seenFilterKeys.has(key.toLowerCase())) {
                    continue;
                }
                activeSpecs.push({
                    FilterID: spec.FilterID ?? null,
                    FilterName: spec.FilterName ?? key,
                    Spec: spec,
                });
            }
        }

        if (activeSpecs.length === 0) {
            errors.push(
                `Cannot cut over polymorphic anchors: ${legacyEntities.length} active entity(ies) still have ` +
                    `RecordAccessModel = 'LegacyRowFilter' (${legacyEntities.map((e) => e.EntityName).join(', ')}), ` +
                    `and no polymorphic attachment templates were found to cover them.`
            );
        } else {
            const legacyByEntityId = IndexByUUID(legacyEntities, (e) => e.EntityID);
            for (const item of activeSpecs) {
                if (!item.Spec.IsJunctionLinkAnchor) {
                    const selfLegacy =
                        legacyByEntityId.Get(item.Spec.AnchorEntityID) ??
                        (item.Spec.PostgresAnchorEntityID
                            ? legacyByEntityId.Get(item.Spec.PostgresAnchorEntityID)
                            : undefined);
                    if (selfLegacy) {
                        errors.push(
                            `Anchor entity '${selfLegacy.EntityName}' for template filter '${item.FilterName}' still has RecordAccessModel = 'LegacyRowFilter'.`
                        );
                    }
                }
                const excludedIds = new UUIDSet();
                excludedIds.Add(item.Spec.AnchorEntityID);
                if (item.Spec.PostgresAnchorEntityID) {
                    excludedIds.Add(item.Spec.PostgresAnchorEntityID);
                }
                for (const id of item.Spec.ExcludeTargetEntityIDs ?? []) {
                    if (id.trim().length > 0) {
                        excludedIds.Add(id);
                    }
                }
                for (const target of item.Spec.LegacyRowFilterTargets ?? []) {
                    excludedIds.Add(target.EntityID);
                    if (target.PostgresEntityID) {
                        excludedIds.Add(target.PostgresEntityID);
                    }
                }
                const missingLegacy = legacyEntities.filter((e) => !excludedIds.Has(e.EntityID));
                if (missingLegacy.length > 0) {
                    const missingNames = missingLegacy.map((m) => m.EntityName);
                    uncoveredTemplates.push({
                        FilterID: item.FilterID,
                        FilterName: item.FilterName,
                        AnchorEntityID: item.Spec.AnchorEntityID,
                        MissingLegacyEntityNames: missingNames,
                    });
                    errors.push(
                        `Template filter '${item.FilterName}' blocks anchor cutover while uncovered LegacyRowFilter ` +
                            `entity(ies) exist: ${missingNames.join(', ')}. Migrate/flip them to 'RecordGrant' or cover every target in LegacyRowFilterTargets.`
                    );
                }
            }
        }
    }

    return {
        CanCutover: errors.length === 0,
        LegacyRowFilterEntities: legacyEntities,
        UncoveredTemplates: uncoveredTemplates,
        TemplateCheck: templateCheck,
        Errors: errors,
    };
}

/**
 * Loads `RowLevelSecurityFilter` records from a live `CodeGenConnection` (or falls back to
 * `Provider.RowLevelSecurityFilters`) and runs {@link CheckPolymorphicAttachmentTemplates}.
 */
export async function CheckLivePolymorphicAttachmentTemplates(options: {
    readonly Platform: DatabasePlatform;
    readonly Conn?: CodeGenConnection | null;
    readonly Provider?: { readonly RowLevelSecurityFilters?: readonly RLSTemplateFilterRecord[] } | null;
    readonly CoreSchema?: string;
    readonly CanonicalSpecsByKey?: ReadonlyMap<string, PolymorphicAttachmentFilterSpec>;
}): Promise<RLSTemplateCheckReport> {
    const filterRecords = await loadLiveTemplateFilterRecords(options);
    return CheckPolymorphicAttachmentTemplates(filterRecords, options.CanonicalSpecsByKey);
}

/**
 * Verifies that an existing `MJ: Row Level Security Filters` record matches its canonical
 * {@link GeneratePolymorphicAttachmentFilter} output bit-for-bit across SQL Server, PostgreSQL,
 * and embedded template hash.
 */
export function VerifyPolymorphicAttachmentTemplate(
    spec: PolymorphicAttachmentFilterSpec,
    existing: { readonly FilterText?: string | null; readonly PlatformVariants?: string | null }
): PolymorphicTemplateVerificationResult {
    const expected = GeneratePolymorphicAttachmentFilter(spec);
    const reasons: string[] = [];
    const actualHash = ExtractRLSTemplateHash(existing.PlatformVariants);

    if ((existing.FilterText ?? '').trim() !== expected.SqlServerFilterText.trim()) {
        reasons.push('SQL Server FilterText differs from canonical GeneratePolymorphicAttachmentFilter output.');
    }

    let actualPgText: string | null = null;
    if (existing.PlatformVariants) {
        try {
            const parsed = JSON.parse(existing.PlatformVariants) as {
                FilterText?: { postgresql?: unknown };
            };
            if (typeof parsed?.FilterText?.postgresql === 'string') {
                actualPgText = parsed.FilterText.postgresql;
            }
        } catch {
            reasons.push('PlatformVariants JSON is malformed.');
        }
    }

    if ((actualPgText ?? '').trim() !== expected.PostgresFilterText.trim()) {
        reasons.push('PostgreSQL PlatformVariants.FilterText.postgresql differs from canonical GeneratePolymorphicAttachmentFilter output.');
    }

    if (actualHash !== expected.TemplateHash) {
        reasons.push(
            `Template hash mismatch: expected '${expected.TemplateHash}', found '${actualHash ?? 'missing'}'.`
        );
    }

    return {
        Matches: reasons.length === 0,
        ExpectedHash: expected.TemplateHash,
        ActualHash: actualHash,
        Reasons: reasons,
    };
}

/**
 * Compiles query-time `RecordAccessGrant` predicates for downstream domain records (`Deal`,
 * `Task`, `Collection`, `DealPaymentSchedule`), handling direct grants, broadcast `Everyone`/
 * `Public` grants (`{{IsAnonymous}} <> '1'`), same-entity `Containment` (`RecordHierarchyClosure`),
 * and cross-entity `ParentInherit` FK joins.
 */
export function CompileRecordGrantAccessPredicate(
    options: CompileRecordGrantAccessOptions
): CompiledRecordGrantAccessPredicate {
    const operation: RecordGrantAccessOperation = options.Operation ?? 'Read';
    const coreSchema = ValidateSqlIdentifierOrThrow(
        options.CoreSchema?.trim() || MjCoreSchema() || '__mj',
        'CompileRecordGrantAccessPredicate.CoreSchema'
    );
    const validatedTableAlias = ValidateSqlAliasOrThrow(
        options.TableAlias,
        'CompileRecordGrantAccessPredicate.TableAlias'
    );
    if (!IsValidUUID(options.Entity.ID)) {
        throw new Error(
            `CompileRecordGrantAccessPredicate('${options.Entity.Name}'): invalid Entity.ID '${String(options.Entity.ID)}'.`
        );
    }
    const validatedPolicies: ValidatedEntityAccessPolicy[] = [];

    for (const raw of options.Policies) {
        if (raw.IsActive === false || !UUIDsEqual(raw.EntityID, options.Entity.ID)) {
            continue;
        }
        const check = ValidateEntityAccessPolicyMetadata(raw, options.AllEntities);
        if (!check.Valid || !check.Resolved) {
            throw new Error(
                `CompileRecordGrantAccessPredicate('${options.Entity.Name}'): invalid EntityAccessPolicy '${raw.Name ?? raw.ID ?? ''}': ${check.Errors.map((e) => e.Message).join('; ')}`
            );
        }
        validatedPolicies.push(check.Resolved);
    }

    const hasSameEntityContainment =
        Boolean(options.Entity.HasContainmentClosure) ||
        validatedPolicies.some((vp) => vp.IsSameEntityContainment) ||
        (options.Entity.Fields ?? []).some((f) => {
            if (f.ConfigurationObject?.Hierarchy?.MaintainClosure !== true) {
                return false;
            }
            const hCheck = ValidateEntityFieldHierarchyConfig(options.Entity, f);
            return hCheck.Valid && hCheck.Resolved?.Scope === 'Containment';
        });

    const parentInheritPolicies = validatedPolicies.filter(
        (vp) => vp.Policy.PolicyKind === 'ParentInherit' && !vp.IsSameEntityContainment
    );

    const compileForPlatform = (platform: DatabasePlatform): string => {
        const capCol = capabilityColumn(operation);
        const alias = validatedTableAlias;
        const pkFields = (options.Entity.PrimaryKeys ?? []).filter((f) => !f.IsVirtual);
        if (pkFields.length !== 1) {
            throw new Error(
                `CompileRecordGrantAccessPredicate('${options.Entity.Name}'): requires single physical primary key column (found ${pkFields.length}).`
            );
        }
        const [pkField] = pkFields;
        const pkTypeLower = (pkField.Type ?? '').trim().toLowerCase();
        const pkIsUuid = pkTypeLower === 'uniqueidentifier' || pkTypeLower === 'uuid';
        const pkIsInt = INTEGER_DB_TYPES.has(pkTypeLower);
        const pkExpr = qCol(platform, alias, pkField.Name);
        const keyExpr = pkIsInt
            ? platform === 'postgresql'
                ? `lower((${pkExpr})::text)`
                : `LOWER(CONVERT(NVARCHAR(${RECORD_ACCESS_KEY_MAX_LENGTH}), ${pkExpr}))`
            : buildCanonicalRecordKeySql(platform, pkExpr);
        const entityIdLit = `'${options.Entity.ID.toUpperCase()}'`;

        const rag = (c: string): string => qCol(platform, 'rag', c);
        const uep = (c: string): string => qCol(platform, 'uep', c);
        const ragB = (c: string): string => qCol(platform, 'rag_b', c);
        const rhcP = (c: string): string => qCol(platform, 'rhc_p', c);
        const grantMatchCol = pkIsUuid ? 'RecordUUID' : 'RecordKey';
        const targetOuterExpr = pkIsUuid ? pkExpr : keyExpr;

        const branches: string[] = [];

        // 1. Direct RecordAccessGrant principal seek (`IN (SELECT ...)` keeps outer PK / FK unambiguous)
        branches.push(
            `${targetOuterExpr} IN (\n` +
                `    SELECT ${rag(grantMatchCol)}\n` +
                `    FROM ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag')}\n` +
                `    INNER JOIN ${qTbl(platform, coreSchema, 'UserEffectivePrincipal', 'uep')}\n` +
                `        ON ${uep('PrincipalType')} = ${rag('PrincipalType')}\n` +
                `       AND ${uep('PrincipalID')} = ${rag('PrincipalID')}\n` +
                `    WHERE ${rag('EntityID')} = ${entityIdLit}\n` +
                `      AND ${rag(grantMatchCol)} IS NOT NULL\n` +
                `      AND ${uep('UserID')} = '{{UserID}}'\n` +
                `      AND (${uep('ExpiresAt')} IS NULL OR ${uep('ExpiresAt')} > ${nowFn(platform)})\n` +
                `      AND ${rag(capCol)} = ${boolTrue(platform)}\n` +
                `      AND ${uep('MaxVisibilityTier')} <= ${rag('MaxVisibilityTier')}\n` +
                `      AND (${rag('InheritUpHierarchy')} = ${boolTrue(platform)} OR ${uep('ViaHierarchy')} = ${boolFalse(platform)})\n` +
                `      AND (${rag('ExpiresAt')} IS NULL OR ${rag('ExpiresAt')} > ${nowFn(platform)})\n` +
                `)`
        );

        // 2. Sibling broadcast lookup (`Public` / `Everyone`)
        branches.push(
            `${targetOuterExpr} IN (\n` +
                `    SELECT ${ragB(grantMatchCol)}\n` +
                `    FROM ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag_b')}\n` +
                `    WHERE ${ragB('EntityID')} = ${entityIdLit}\n` +
                `      AND ${ragB(grantMatchCol)} IS NOT NULL\n` +
                `      AND ${ragB(capCol)} = ${boolTrue(platform)}\n` +
                `      AND (${ragB('ExpiresAt')} IS NULL OR ${ragB('ExpiresAt')} > ${nowFn(platform)})\n` +
                `      AND ${indentLines(buildBroadcastCondition(platform, coreSchema, 'rag_b'), 6).trimStart()}\n` +
                `)`
        );

        // 3. Same-entity Containment inheritance via RecordHierarchyClosure (honors subtree-cut ClosureInheritanceCondition!)
        if (hasSameEntityContainment && pkIsUuid) {
            branches.push(
                `${pkExpr} IN (\n` +
                    `    SELECT ${rhcP('DescendantUUID')}\n` +
                    `    FROM ${qTbl(platform, coreSchema, 'RecordHierarchyClosure', 'rhc_p')}\n` +
                    `    INNER JOIN ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag')}\n` +
                    `        ON ${rag('EntityID')} = ${rhcP('EntityID')}\n` +
                    `       AND ${rag('RecordUUID')} = ${rhcP('AncestorUUID')}\n` +
                    `    INNER JOIN ${qTbl(platform, coreSchema, 'UserEffectivePrincipal', 'uep')}\n` +
                    `        ON ${uep('PrincipalType')} = ${rag('PrincipalType')}\n` +
                    `       AND ${uep('PrincipalID')} = ${rag('PrincipalID')}\n` +
                    `    WHERE ${rhcP('EntityID')} = ${entityIdLit}\n` +
                    `      AND ${rhcP('InheritanceScope')} = ${strLit(platform, 'Containment')}\n` +
                    `      AND ${rhcP('Depth')} > 0\n` +
                    `      AND ${rag(capCol)} = ${boolTrue(platform)}\n` +
                    `      AND ${uep('UserID')} = '{{UserID}}'\n` +
                    `      AND (${uep('ExpiresAt')} IS NULL OR ${uep('ExpiresAt')} > ${nowFn(platform)})\n` +
                    `      AND ${uep('MaxVisibilityTier')} <= ${rag('MaxVisibilityTier')}\n` +
                    `      AND (${rag('InheritUpHierarchy')} = ${boolTrue(platform)} OR ${uep('ViaHierarchy')} = ${boolFalse(platform)})\n` +
                    `      AND (${rag('ExpiresAt')} IS NULL OR ${rag('ExpiresAt')} > ${nowFn(platform)})\n` +
                    `)`
            );
            branches.push(
                `${pkExpr} IN (\n` +
                    `    SELECT ${rhcP('DescendantUUID')}\n` +
                    `    FROM ${qTbl(platform, coreSchema, 'RecordHierarchyClosure', 'rhc_p')}\n` +
                    `    INNER JOIN ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag_b')}\n` +
                    `        ON ${ragB('EntityID')} = ${rhcP('EntityID')}\n` +
                    `       AND ${ragB('RecordUUID')} = ${rhcP('AncestorUUID')}\n` +
                    `    WHERE ${rhcP('EntityID')} = ${entityIdLit}\n` +
                    `      AND ${rhcP('InheritanceScope')} = ${strLit(platform, 'Containment')}\n` +
                    `      AND ${rhcP('Depth')} > 0\n` +
                    `      AND ${ragB(capCol)} = ${boolTrue(platform)}\n` +
                    `      AND (${ragB('ExpiresAt')} IS NULL OR ${ragB('ExpiresAt')} > ${nowFn(platform)})\n` +
                    `      AND ${indentLines(buildBroadcastCondition(platform, coreSchema, 'rag_b'), 6).trimStart()}\n` +
                    `)`
            );
        }

        // 4. Cross-entity ParentInherit FK policies (e.g., DealPaymentSchedule.DealID -> Deal)
        for (const vp of parentInheritPolicies) {
            const p = vp.Policy;
            const opAllowed =
                operation === 'Read'
                    ? Boolean(p.CanRead)
                    : operation === 'Update' || operation === 'Create'
                      ? Boolean(p.CanUpdate)
                      : operation === 'Share'
                        ? Boolean(p.CanShare)
                        : Boolean(p.CanDelete);
            if (!opAllowed || !vp.ParentEntityFieldInfo || !vp.ParentTargetEntity) {
                continue;
            }

            const parentFkExpr = qCol(platform, alias, vp.ParentEntityFieldInfo.Name);
            const parentEntityLit = `'${vp.ParentTargetEntity.ID.toUpperCase()}'`;
            const childCondSql = CompileConditionRulesSql(vp.ConditionRules, options.Entity, platform, alias);
            const wrapWithChildGuards = (innerPredicate: string): string => {
                const guards = [`${parentFkExpr} IS NOT NULL`];
                if (childCondSql) {
                    guards.push(`(${childCondSql})`);
                }
                guards.push(innerPredicate);
                return `(\n${guards.map((g) => indentLines(g, 4)).join('\n    AND ')}\n)`;
            };

            branches.push(
                wrapWithChildGuards(
                    `${parentFkExpr} IN (\n` +
                        `    SELECT ${rag('RecordUUID')}\n` +
                        `    FROM ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag')}\n` +
                        `    INNER JOIN ${qTbl(platform, coreSchema, 'UserEffectivePrincipal', 'uep')}\n` +
                        `        ON ${uep('PrincipalType')} = ${rag('PrincipalType')}\n` +
                        `       AND ${uep('PrincipalID')} = ${rag('PrincipalID')}\n` +
                        `    WHERE ${rag('EntityID')} = ${parentEntityLit}\n` +
                        `      AND ${rag('RecordUUID')} IS NOT NULL\n` +
                        `      AND ${uep('UserID')} = '{{UserID}}'\n` +
                        `      AND (${uep('ExpiresAt')} IS NULL OR ${uep('ExpiresAt')} > ${nowFn(platform)})\n` +
                        `      AND ${rag(capCol)} = ${boolTrue(platform)}\n` +
                        `      AND ${uep('MaxVisibilityTier')} <= ${rag('MaxVisibilityTier')}\n` +
                        `      AND (${rag('InheritUpHierarchy')} = ${boolTrue(platform)} OR ${uep('ViaHierarchy')} = ${boolFalse(platform)})\n` +
                        `      AND (${rag('ExpiresAt')} IS NULL OR ${rag('ExpiresAt')} > ${nowFn(platform)})\n` +
                        `)`
                )
            );

            branches.push(
                wrapWithChildGuards(
                    `${parentFkExpr} IN (\n` +
                        `    SELECT ${ragB('RecordUUID')}\n` +
                        `    FROM ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag_b')}\n` +
                        `    WHERE ${ragB('EntityID')} = ${parentEntityLit}\n` +
                        `      AND ${ragB('RecordUUID')} IS NOT NULL\n` +
                        `      AND ${ragB(capCol)} = ${boolTrue(platform)}\n` +
                        `      AND (${ragB('ExpiresAt')} IS NULL OR ${ragB('ExpiresAt')} > ${nowFn(platform)})\n` +
                        `      AND ${indentLines(buildBroadcastCondition(platform, coreSchema, 'rag_b'), 6).trimStart()}\n` +
                        `)`
                )
            );

            if (vp.ParentTargetEntity.HasContainmentClosure) {
                branches.push(
                    wrapWithChildGuards(
                        `${parentFkExpr} IN (\n` +
                            `    SELECT ${rhcP('DescendantUUID')}\n` +
                            `    FROM ${qTbl(platform, coreSchema, 'RecordHierarchyClosure', 'rhc_p')}\n` +
                            `    INNER JOIN ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag')}\n` +
                            `        ON ${rag('EntityID')} = ${rhcP('EntityID')}\n` +
                            `       AND ${rag('RecordUUID')} = ${rhcP('AncestorUUID')}\n` +
                            `    INNER JOIN ${qTbl(platform, coreSchema, 'UserEffectivePrincipal', 'uep')}\n` +
                            `        ON ${uep('PrincipalType')} = ${rag('PrincipalType')}\n` +
                            `       AND ${uep('PrincipalID')} = ${rag('PrincipalID')}\n` +
                            `    WHERE ${rhcP('EntityID')} = ${parentEntityLit}\n` +
                            `      AND ${rhcP('InheritanceScope')} = ${strLit(platform, 'Containment')}\n` +
                            `      AND ${rhcP('Depth')} > 0\n` +
                            `      AND ${rag(capCol)} = ${boolTrue(platform)}\n` +
                            `      AND ${uep('UserID')} = '{{UserID}}'\n` +
                            `      AND (${uep('ExpiresAt')} IS NULL OR ${uep('ExpiresAt')} > ${nowFn(platform)})\n` +
                            `      AND ${uep('MaxVisibilityTier')} <= ${rag('MaxVisibilityTier')}\n` +
                            `      AND (${rag('InheritUpHierarchy')} = ${boolTrue(platform)} OR ${uep('ViaHierarchy')} = ${boolFalse(platform)})\n` +
                            `      AND (${rag('ExpiresAt')} IS NULL OR ${rag('ExpiresAt')} > ${nowFn(platform)})\n` +
                            `)`
                    )
                );
                branches.push(
                    wrapWithChildGuards(
                        `${parentFkExpr} IN (\n` +
                            `    SELECT ${rhcP('DescendantUUID')}\n` +
                            `    FROM ${qTbl(platform, coreSchema, 'RecordHierarchyClosure', 'rhc_p')}\n` +
                            `    INNER JOIN ${qTbl(platform, coreSchema, 'RecordAccessGrant', 'rag_b')}\n` +
                            `        ON ${ragB('EntityID')} = ${rhcP('EntityID')}\n` +
                            `       AND ${ragB('RecordUUID')} = ${rhcP('AncestorUUID')}\n` +
                            `    WHERE ${rhcP('EntityID')} = ${parentEntityLit}\n` +
                            `      AND ${rhcP('InheritanceScope')} = ${strLit(platform, 'Containment')}\n` +
                            `      AND ${rhcP('Depth')} > 0\n` +
                            `      AND ${ragB(capCol)} = ${boolTrue(platform)}\n` +
                            `      AND (${ragB('ExpiresAt')} IS NULL OR ${ragB('ExpiresAt')} > ${nowFn(platform)})\n` +
                            `      AND ${indentLines(buildBroadcastCondition(platform, coreSchema, 'rag_b'), 6).trimStart()}\n` +
                            `)`
                    )
                );
            }
        }

        return compactGeneratedSql(`(\n${branches.map((b) => indentLines(b, 4)).join('\n    OR ')}\n)`);
    };

    return {
        EntityName: options.Entity.Name,
        Operation: operation,
        SqlServerFilterText: compileForPlatform('sqlserver'),
        PostgresFilterText: compileForPlatform('postgresql'),
        HasContainmentClosure: hasSameEntityContainment,
        ParentInheritPolicyCount: parentInheritPolicies.length,
    };
}
