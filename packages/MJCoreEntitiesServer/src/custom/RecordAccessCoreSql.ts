/**
 * Dialect-neutral SQL builders and parameter collectors for Tier-1 Core grant and
 * hierarchy-closure verification/rebuilding in {@link RecordAccessEngine}.
 *
 * All queries parameterize runtime values via {@link NamedQueryParameter} and
 * {@link SQLDialect.Binding.ParameterPlaceholder} so identifiers and literals remain
 * safe across both SQL Server and PostgreSQL.
 */
import { EntityFieldInfo, EntityInfo } from '@memberjunction/core';
import { IsValidUUID } from '@memberjunction/global';
import { NamedQueryParameter } from '@memberjunction/generic-database-provider';
import type { MJRecordAccessGrantEntity, MJRecordHierarchyClosureEntity } from '@memberjunction/core-entities';
import { GetDialect, type DatabasePlatform, type SQLDialect } from '@memberjunction/sql-dialect';
import {
    CompileClosureInheritancePredicateSql,
    CompileConditionRulesSql,
    CompileVisibilityTierSql,
    FormatValidatedSqlAliasPrefix,
    ValidateSqlIdentifierOrThrow,
    type ValidatedEntityAccessPolicy,
    type ValidatedHierarchyClosureConfig,
} from './recordAccessPolicyValidation';

/** Canonical Entity.ID for `MJ: Employees` (`__mj.Employee`). */
export const CORE_ENTITY_ID_EMPLOYEES = 'D5238F34-2837-EF11-86D4-6045BDEE16E6';
/** Canonical Entity.ID for `MJ: Collections` (`__mj.Collection`). */
export const CORE_ENTITY_ID_COLLECTIONS = 'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E';
/** Canonical Entity.ID for `MJ: Collection Permissions` (`__mj.CollectionPermission`). */
export const CORE_ENTITY_ID_COLLECTION_PERMISSIONS = '55E5A944-6ECD-491D-A4E9-99E1453FEBDB';
/** Canonical Entity.ID for `MJ: Artifacts` (`__mj.Artifact`). */
export const CORE_ENTITY_ID_ARTIFACTS = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD';
/** Canonical Entity.ID for `MJ: Artifact Permissions` (`__mj.ArtifactPermission`). */
export const CORE_ENTITY_ID_ARTIFACT_PERMISSIONS = '19846E1A-FD8E-405F-A0FA-42A7AA44758D';
/** Canonical Entity.ID for `MJ: Access Control Rules` (`__mj.AccessControlRule`). */
export const CORE_ENTITY_ID_ACCESS_CONTROL_RULES = 'F6B17CA4-F2D6-47E7-9F97-7B3D1C183826';
/** Canonical Entity.ID for `MJ: Resource Permissions` (`__mj.ResourcePermission`). */
export const CORE_ENTITY_ID_RESOURCE_PERMISSIONS = '201852E1-4587-EF11-8473-6045BDF077EE';
/** Canonical Entity.ID for `MJ: Projects` (`__mj.Project`). */
export const CORE_ENTITY_ID_PROJECTS = 'B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A';
/** Canonical Entity.ID for `MJ: Conversations` (`__mj.Conversation`). */
export const CORE_ENTITY_ID_CONVERSATIONS = '13248F34-2837-EF11-86D4-6045BDEE16E6';
/** Canonical Entity.ID for `MJ: Comments` (`__mj.Comment`, IS-A `MJ: Conversations`). */
export const CORE_ENTITY_ID_COMMENTS = 'B46E1990-487D-45D6-B91E-A77D58ED0229';
/** Canonical Entity.ID for `MJ: Field Suggestions` (`__mj.FieldSuggestion`, IS-A `MJ: Comments`). */
export const CORE_ENTITY_ID_FIELD_SUGGESTIONS = '02E26617-130C-4A5A-B4D2-76F06F01C6A1';
/** Canonical Entity.ID for `MJ: Agent Channels` (`__mj.AgentChannel`, IS-A `MJ: Conversations`). */
export const CORE_ENTITY_ID_AGENT_CHANNELS = '1615C276-3021-4A0B-B2E8-0121273577E8';
/** Canonical Entity.ID for `MJ: Agent Channel Participants` (`__mj.AgentChannelParticipant`). */
export const CORE_ENTITY_ID_AGENT_CHANNEL_PARTICIPANTS = 'D4B4E749-81D8-4341-AE73-19B866CC20E6';
/** Canonical Entity.ID for `MJ: Record Artifacts` (`__mj.RecordArtifact`). */
export const CORE_ENTITY_ID_RECORD_ARTIFACTS = 'E70CB104-6DDB-4590-938B-988D5ECCBA80';
/** Canonical Entity.ID for `MJ: Files` (`__mj.File`). */
export const CORE_ENTITY_ID_FILES = '29248F34-2837-EF11-86D4-6045BDEE16E6';
/** Canonical Entity.ID for `MJ: File Entity Record Links` (`__mj.FileEntityRecordLink`). */
export const CORE_ENTITY_ID_FILE_ENTITY_RECORD_LINKS = '2B248F34-2837-EF11-86D4-6045BDEE16E6';
/** Canonical Entity.ID for `MJ: Transcripts` (`__mj.Transcript`). */
export const CORE_ENTITY_ID_TRANSCRIPTS = '794C3062-A55D-4A00-B4D8-E9CE3E34A8E1';
/** Canonical Entity.ID for `MJ: Notetaker Sessions` (`__mj.NotetakerSession`). */
export const CORE_ENTITY_ID_NOTETAKER_SESSIONS = 'F89B45D0-ADF1-4168-B60F-D62D62B94822';
/** Canonical Entity.ID for `MJ: Notetaker Session Participants` (`__mj.NotetakerSessionParticipant`). */
export const CORE_ENTITY_ID_NOTETAKER_SESSION_PARTICIPANTS = '3F0D6CE5-AC53-4BBA-874A-3161B480CD97';
/** Canonical `MJ: Conversation Types.ID` for `AgentChannel`. */
export const CORE_CONVERSATION_TYPE_ID_AGENT_CHANNEL = '09E7A069-DB29-4329-BB29-4DF8CB998D94';

/** Maximum character length of `RecordAccessGrant.RecordKey` and `RecordHierarchyClosure.*Key`. */
export const RECORD_ACCESS_KEY_MAX_LENGTH = 350;
/** Maximum character length of `RecordAccessGrant.SourceRecordKey`. */
export const RECORD_ACCESS_SOURCE_KEY_MAX_LENGTH = 250;
/** Maximum hierarchy closure depth permitted by `CK_RecordHierarchyClosure_Depth`. */
export const RECORD_HIERARCHY_MAX_CLOSURE_DEPTH = 32;
/** Recursion bound one step beyond {@link RECORD_HIERARCHY_MAX_CLOSURE_DEPTH} to catch overflow before DB constraints fail. */
const CLOSURE_OVERFLOW_STOP_DEPTH = 33;

/** Numeric visibility tier constants matching `MaxVisibilityTier` CHECK (0..3). */
const TIER_PRIVATE = 0;
const TIER_INTERNAL = 1;
const TIER_PUBLIC = 3;

export type CoreGrantSourceId =
    | 'AccessControlRule'
    | 'ResourcePermission'
    | 'ArtifactPermission'
    | 'CollectionPermission'
    | 'CollectionOwner'
    | 'ProjectOwner'
    | 'ConversationOwner'
    | 'AgentChannelParticipant'
    | 'ArtifactOwner'
    | 'TranscriptOwner'
    | 'TranscriptParticipant'
    | 'NotetakerSessionOwner'
    | 'NotetakerSessionParticipant';

export interface CoreGrantSourceSpec {
    readonly SourceId: CoreGrantSourceId;
    readonly DisplayName: string;
    readonly SourceEntityID: string;
    readonly SourceEntityName?: string;
    readonly SourceKind: MJRecordAccessGrantEntity['SourceKind'];
    readonly FixedTargetEntityID: string | null;
    readonly FixedTargetEntityName: string | null;
}

export interface CoreHierarchyClosureSpec {
    readonly SourceName: string;
    readonly EntityID: string;
    readonly EntityName: string;
    readonly TableName: string;
    readonly ParentColumn: string;
    readonly InheritanceScope: MJRecordHierarchyClosureEntity['InheritanceScope'];
    readonly BaseJoinFilterSqlByPlatform?: { readonly sqlserver: string; readonly postgresql: string };
    readonly SelfCycleConditionSqlByPlatform?: { readonly sqlserver: string; readonly postgresql: string };
    readonly EffectiveParentConditionSqlByPlatform?: { readonly sqlserver: string; readonly postgresql: string };
}

/** Extended declarative hierarchy closure spec supporting custom schema, PK column, max depth, and subtree-cut conditions. */
export interface DeclarativeHierarchyClosureSpec extends CoreHierarchyClosureSpec {
    readonly SchemaName?: string;
    readonly PrimaryKeyColumn?: string;
    readonly MaxClosureDepth?: number;
    readonly EffectiveParentConditionSql?: string | null;
}

/** Declarative or Core grant-source spec parameterized by canonical expected-grants `SELECT` SQL. */
export interface DeclarativeGrantSourceSpec {
    readonly DisplayName: string;
    readonly SourceKind: MJRecordAccessGrantEntity['SourceKind'];
    readonly SourceEntityID: string;
    readonly FixedTargetEntityID: string | null;
    readonly FixedTargetEntityName: string | null;
    readonly ExpectedSelectSql: string;
}

export const CORE_GRANT_SOURCE_SPECS: readonly CoreGrantSourceSpec[] = Object.freeze([
    {
        SourceId: 'AccessControlRule',
        DisplayName: 'MJ: Access Control Rules -> RecordAccessGrant',
        SourceEntityID: CORE_ENTITY_ID_ACCESS_CONTROL_RULES,
        SourceEntityName: 'MJ: Access Control Rules',
        SourceKind: 'AccessControlRule',
        FixedTargetEntityID: null,
        FixedTargetEntityName: null,
    },
    {
        SourceId: 'ResourcePermission',
        DisplayName: 'MJ: Resource Permissions -> RecordAccessGrant',
        SourceEntityID: CORE_ENTITY_ID_RESOURCE_PERMISSIONS,
        SourceEntityName: 'MJ: Resource Permissions',
        SourceKind: 'ResourcePermission',
        FixedTargetEntityID: null,
        FixedTargetEntityName: null,
    },
    {
        SourceId: 'ArtifactPermission',
        DisplayName: 'MJ: Artifact Permissions -> RecordAccessGrant',
        SourceEntityID: CORE_ENTITY_ID_ARTIFACT_PERMISSIONS,
        SourceEntityName: 'MJ: Artifact Permissions',
        SourceKind: 'ArtifactPermission',
        FixedTargetEntityID: CORE_ENTITY_ID_ARTIFACTS,
        FixedTargetEntityName: 'MJ: Artifacts',
    },
    {
        SourceId: 'CollectionPermission',
        DisplayName: 'MJ: Collection Permissions -> RecordAccessGrant',
        SourceEntityID: CORE_ENTITY_ID_COLLECTION_PERMISSIONS,
        SourceEntityName: 'MJ: Collection Permissions',
        SourceKind: 'CollectionPermission',
        FixedTargetEntityID: CORE_ENTITY_ID_COLLECTIONS,
        FixedTargetEntityName: 'MJ: Collections',
    },
    {
        SourceId: 'CollectionOwner',
        DisplayName: 'MJ: Collections (OwnerID) -> RecordAccessGrant',
        SourceEntityID: CORE_ENTITY_ID_COLLECTIONS,
        SourceEntityName: 'MJ: Collections',
        SourceKind: 'Owner',
        FixedTargetEntityID: CORE_ENTITY_ID_COLLECTIONS,
        FixedTargetEntityName: 'MJ: Collections',
    },
    {
        SourceId: 'ProjectOwner',
        DisplayName: 'MJ: Projects (OwnerUserID / Public) -> RecordAccessGrant',
        SourceEntityID: CORE_ENTITY_ID_PROJECTS,
        SourceEntityName: 'MJ: Projects',
        SourceKind: 'Owner',
        FixedTargetEntityID: CORE_ENTITY_ID_PROJECTS,
        FixedTargetEntityName: 'MJ: Projects',
    },
    {
        SourceId: 'ConversationOwner',
        DisplayName: 'MJ: Conversations (Owner UserID) -> RecordAccessGrant',
        SourceEntityID: CORE_ENTITY_ID_CONVERSATIONS,
        SourceEntityName: 'MJ: Conversations',
        SourceKind: 'Owner',
        FixedTargetEntityID: CORE_ENTITY_ID_CONVERSATIONS,
        FixedTargetEntityName: 'MJ: Conversations',
    },
    {
        SourceId: 'AgentChannelParticipant',
        DisplayName: 'MJ: Agent Channel Participants -> RecordAccessGrant (Conversations)',
        SourceEntityID: CORE_ENTITY_ID_AGENT_CHANNEL_PARTICIPANTS,
        SourceEntityName: 'MJ: Agent Channel Participants',
        SourceKind: 'Team',
        FixedTargetEntityID: CORE_ENTITY_ID_CONVERSATIONS,
        FixedTargetEntityName: 'MJ: Conversations',
    },
    {
        SourceId: 'ArtifactOwner',
        DisplayName: 'MJ: Artifacts (Non-Delegated Owner UserID) -> RecordAccessGrant',
        SourceEntityID: CORE_ENTITY_ID_ARTIFACTS,
        SourceEntityName: 'MJ: Artifacts',
        SourceKind: 'Owner',
        FixedTargetEntityID: CORE_ENTITY_ID_ARTIFACTS,
        FixedTargetEntityName: 'MJ: Artifacts',
    },
    {
        SourceId: 'TranscriptOwner',
        DisplayName: 'MJ: Transcripts (OwnerUserID) -> RecordAccessGrant',
        SourceEntityID: CORE_ENTITY_ID_TRANSCRIPTS,
        SourceEntityName: 'MJ: Transcripts',
        SourceKind: 'Owner',
        FixedTargetEntityID: CORE_ENTITY_ID_TRANSCRIPTS,
        FixedTargetEntityName: 'MJ: Transcripts',
    },
    {
        SourceId: 'TranscriptParticipant',
        DisplayName: 'MJ: Notetaker Session Participants -> RecordAccessGrant (Transcripts)',
        SourceEntityID: CORE_ENTITY_ID_NOTETAKER_SESSION_PARTICIPANTS,
        SourceEntityName: 'MJ: Notetaker Session Participants',
        SourceKind: 'Team',
        FixedTargetEntityID: CORE_ENTITY_ID_TRANSCRIPTS,
        FixedTargetEntityName: 'MJ: Transcripts',
    },
    {
        SourceId: 'NotetakerSessionOwner',
        DisplayName: 'MJ: Notetaker Sessions (OwnerUserID) -> RecordAccessGrant',
        SourceEntityID: CORE_ENTITY_ID_NOTETAKER_SESSIONS,
        SourceEntityName: 'MJ: Notetaker Sessions',
        SourceKind: 'Owner',
        FixedTargetEntityID: CORE_ENTITY_ID_NOTETAKER_SESSIONS,
        FixedTargetEntityName: 'MJ: Notetaker Sessions',
    },
    {
        SourceId: 'NotetakerSessionParticipant',
        DisplayName: 'MJ: Notetaker Session Participants -> RecordAccessGrant (Notetaker Sessions)',
        SourceEntityID: CORE_ENTITY_ID_NOTETAKER_SESSION_PARTICIPANTS,
        SourceEntityName: 'MJ: Notetaker Session Participants',
        SourceKind: 'Team',
        FixedTargetEntityID: CORE_ENTITY_ID_NOTETAKER_SESSIONS,
        FixedTargetEntityName: 'MJ: Notetaker Sessions',
    },
]);

export const CORE_HIERARCHY_CLOSURE_SPECS: readonly CoreHierarchyClosureSpec[] = Object.freeze([
    {
        SourceName: 'MJ: Employees (SupervisorID) -> RecordHierarchyClosure [Reporting]',
        EntityID: CORE_ENTITY_ID_EMPLOYEES,
        EntityName: 'MJ: Employees',
        TableName: 'Employee',
        ParentColumn: 'SupervisorID',
        InheritanceScope: 'Reporting',
    },
    {
        SourceName: 'MJ: Collections (ParentID) -> RecordHierarchyClosure [Containment]',
        EntityID: CORE_ENTITY_ID_COLLECTIONS,
        EntityName: 'MJ: Collections',
        TableName: 'Collection',
        ParentColumn: 'ParentID',
        InheritanceScope: 'Containment',
    },
    {
        SourceName: 'MJ: Artifacts (DelegateRecordUUID) -> RecordHierarchyClosure [Containment]',
        EntityID: CORE_ENTITY_ID_ARTIFACTS,
        EntityName: 'MJ: Artifacts',
        TableName: 'Artifact',
        ParentColumn: 'DelegateRecordUUID',
        InheritanceScope: 'Containment',
        BaseJoinFilterSqlByPlatform: {
            sqlserver: `c.[DelegateEntityID] = '${CORE_ENTITY_ID_ARTIFACTS}' AND c.[DelegateRecordUUID] IS NOT NULL`,
            postgresql: `c."DelegateEntityID" = '${CORE_ENTITY_ID_ARTIFACTS.toLowerCase()}'::uuid AND c."DelegateRecordUUID" IS NOT NULL`,
        },
        SelfCycleConditionSqlByPlatform: {
            sqlserver: `t.[DelegateEntityID] = '${CORE_ENTITY_ID_ARTIFACTS}'`,
            postgresql: `t."DelegateEntityID" = '${CORE_ENTITY_ID_ARTIFACTS.toLowerCase()}'::uuid`,
        },
    },
]);

/** Core containers & polymorphic anchors backed directly by `RecordAccessGrant` rows for `--rebuild-grants --commit-model`. */
export const CORE_RECORD_GRANT_CONTAINER_ENTITY_NAMES: readonly string[] = Object.freeze([
    'MJ: Collections',
    'MJ: Projects',
    'MJ: Conversations',
    'MJ: Artifacts',
    'MJ: Transcripts',
    'MJ: Notetaker Sessions',
]);

/** Builds a lowercase entity-name -> canonical uppercase Entity.ID lookup from live provider metadata. */
export function BuildCoreEntityIdLookupByName(entities?: readonly EntityInfo[]): ReadonlyMap<string, string> {
    const map = new Map<string, string>();
    for (const entity of entities ?? []) {
        const name = entity.Name?.trim().toLowerCase();
        const id = entity.ID?.trim();
        if (name && id && IsValidUUID(id)) {
            map.set(name, id.toUpperCase());
        }
    }
    return map;
}

function resolveLookupEntityId(
    entityIdsByName: ReadonlyMap<string, string> | undefined,
    entityName: string | null | undefined,
    fallbackId: string
): string {
    const key = entityName?.trim().toLowerCase();
    if (!key || !entityIdsByName) {
        return fallbackId;
    }
    const found = entityIdsByName.get(key);
    return found && IsValidUUID(found) ? found.toUpperCase() : fallbackId;
}

/**
 * Resolves {@link CORE_GRANT_SOURCE_SPECS} against live database entity metadata by `Entity.Name`,
 * ensuring SQL Server and PostgreSQL databases with historical per-engine entity UUIDs match live metadata.
 */
export function ResolveCoreGrantSourceSpecs(entities?: readonly EntityInfo[]): readonly CoreGrantSourceSpec[] {
    const byName = BuildCoreEntityIdLookupByName(entities);
    if (byName.size === 0) {
        return CORE_GRANT_SOURCE_SPECS;
    }
    return CORE_GRANT_SOURCE_SPECS.map((spec) => ({
        ...spec,
        SourceEntityID: resolveLookupEntityId(byName, spec.SourceEntityName, spec.SourceEntityID),
        FixedTargetEntityID:
            spec.FixedTargetEntityID === null
                ? null
                : resolveLookupEntityId(byName, spec.FixedTargetEntityName, spec.FixedTargetEntityID),
    }));
}

/** Resolves {@link CORE_HIERARCHY_CLOSURE_SPECS} against live database entity metadata by `Entity.Name`. */
export function ResolveCoreHierarchyClosureSpecs(entities?: readonly EntityInfo[]): readonly CoreHierarchyClosureSpec[] {
    const byName = BuildCoreEntityIdLookupByName(entities);
    if (byName.size === 0) {
        return CORE_HIERARCHY_CLOSURE_SPECS;
    }
    return CORE_HIERARCHY_CLOSURE_SPECS.map((spec) => {
        const entityId = resolveLookupEntityId(byName, spec.EntityName, spec.EntityID);
        if (entityId === spec.EntityID || !spec.BaseJoinFilterSqlByPlatform) {
            return { ...spec, EntityID: entityId };
        }
        return {
            ...spec,
            EntityID: entityId,
            BaseJoinFilterSqlByPlatform: {
                sqlserver: `c.[DelegateEntityID] = '${entityId}' AND c.[DelegateRecordUUID] IS NOT NULL`,
                postgresql: `c."DelegateEntityID" = '${entityId.toLowerCase()}'::uuid AND c."DelegateRecordUUID" IS NOT NULL`,
            },
            SelfCycleConditionSqlByPlatform: {
                sqlserver: `t.[DelegateEntityID] = '${entityId}'`,
                postgresql: `t."DelegateEntityID" = '${entityId.toLowerCase()}'::uuid`,
            },
        };
    });
}

/** Core grant source -> required `__mj` base tables referenced by its expected-grant SQL. */
export const CORE_GRANT_SOURCE_REQUIRED_TABLES: Readonly<Record<CoreGrantSourceId, readonly string[]>> = Object.freeze({
    AccessControlRule: Object.freeze(['AccessControlRule']),
    ResourcePermission: Object.freeze(['ResourcePermission', 'ResourceType', 'Conversation', 'Transcript', 'NotetakerSession']),
    ArtifactPermission: Object.freeze(['ArtifactPermission', 'Artifact', 'NotetakerSession']),
    CollectionPermission: Object.freeze(['CollectionPermission']),
    CollectionOwner: Object.freeze(['Collection']),
    ProjectOwner: Object.freeze(['Project']),
    ConversationOwner: Object.freeze(['Conversation']),
    AgentChannelParticipant: Object.freeze(['AgentChannelParticipant', 'Conversation']),
    ArtifactOwner: Object.freeze(['Artifact', 'NotetakerSession']),
    TranscriptOwner: Object.freeze(['Transcript']),
    TranscriptParticipant: Object.freeze(['NotetakerSessionParticipant', 'NotetakerSession', 'Transcript']),
    NotetakerSessionOwner: Object.freeze(['NotetakerSession']),
    NotetakerSessionParticipant: Object.freeze(['NotetakerSessionParticipant', 'NotetakerSession']),
});

/** PostgreSQL count-only `SECURITY DEFINER` function name installed by `mj rls reconcile`. */
export const PG_RECORD_ACCESS_DRIFT_HELPER_NAME = 'fn_mj_rls_check_record_access_drift';

/** SQL Server count-only `WITH EXECUTE AS N'mj_rls_trigger_exec'` procedure name installed by `mj rls reconcile`. */
export const SQLSERVER_RECORD_ACCESS_DRIFT_HELPER_NAME = 'sp_mj_rls_check_record_access_drift';

/** Collects dialect-compatible {@link NamedQueryParameter} entries alongside placeholders (`@p0` / `$1`), or emits safe inline SQL literals when compiling parameterless DB helpers. */
export class SqlParameterCollector {
    public readonly Parameters: NamedQueryParameter[] = [];
    private readonly dialect: SQLDialect;
    private readonly platform: DatabasePlatform;
    private readonly inlineLiterals: boolean;

    constructor(platform: DatabasePlatform, inlineLiterals = false) {
        this.platform = platform;
        this.dialect = GetDialect(platform);
        this.inlineLiterals = inlineLiterals;
    }

    public Bind(value: string | number | boolean | Date): string {
        if (this.inlineLiterals) {
            return this.formatInlineLiteral(value);
        }
        const placeholder = this.dialect.Binding.ParameterPlaceholder(this.Parameters.length);
        const name = placeholder.startsWith('@') ? placeholder.slice(1) : placeholder;
        const coerced = typeof value === 'boolean' ? this.dialect.Binding.BooleanParameterValue(value) : value;
        this.Parameters.push(new NamedQueryParameter(name, coerced));
        return placeholder;
    }

    public BindNullable(value: string | number | boolean | Date | null | undefined): string {
        if (value === null || value === undefined) {
            return 'NULL';
        }
        return this.Bind(value);
    }

    private formatInlineLiteral(value: string | number | boolean | Date): string {
        if (typeof value === 'boolean') {
            return this.platform === 'postgresql' ? (value ? 'TRUE' : 'FALSE') : value ? '1' : '0';
        }
        if (typeof value === 'number') {
            if (!Number.isFinite(value)) {
                throw new Error(`SqlParameterCollector: non-finite number cannot be inlined as SQL literal.`);
            }
            return String(value);
        }
        if (value instanceof Date) {
            if (Number.isNaN(value.getTime())) {
                throw new Error(`SqlParameterCollector: invalid Date cannot be inlined as SQL literal.`);
            }
            const iso = value.toISOString();
            return this.platform === 'postgresql' ? `'${iso}'::timestamptz` : `CAST('${iso}' AS DATETIMEOFFSET(7))`;
        }
        const escaped = String(value).replace(/'/g, "''");
        if (this.platform === 'postgresql') {
            return `'${escaped}'`;
        }
        return IsValidUUID(value) ? `'${escaped}'` : `N'${escaped}'`;
    }
}

export interface GrantDriftSqlStatement {
    readonly Sql: string;
    readonly Parameters: NamedQueryParameter[];
}

export interface DriftCheckQueryOptions {
    /** Emits safe inline SQL literals with zero bound parameters (used when compiling DB drift-check helpers). */
    readonly InlineLiterals?: boolean;
}

export interface DriftCheckQueryParts extends GrantDriftSqlStatement {
    /** Leading `WITH ...` CTE clause (without trailing `SELECT`). */
    readonly CteSql: string;
    /** Metric columns in canonical helper order: ExpectedCount, ActualCount, MissingCount, OrphanedCount, StaleCount, ExpectedChecksum, ActualChecksum, ViolationCount. */
    readonly MetricsSelectExprsSql: string;
    /** `FROM ...` clause paired with `CteSql`. */
    readonly FromSql: string;
}

/**
 * Builds a single non-throwing catalog pre-flight query checking whether the count-only
 * drift helper exists/is executable AND whether the current login can read `RecordAccessGrant`
 * and `RecordHierarchyClosure` directly.
 */
export function BuildDriftHelperPreflightQuery(
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string
): string {
    const safeSchema = ValidateSqlIdentifierOrThrow(coreSchema, 'CoreSchema');
    if (isPg(platform)) {
        const schemaEsc = safeSchema.replace(/"/g, '""').replace(/'/g, "''");
        const fnReg = `"${schemaEsc}"."${PG_RECORD_ACCESS_DRIFT_HELPER_NAME}"()`;
        const ragReg = `"${schemaEsc}"."RecordAccessGrant"`;
        const rhcReg = `"${schemaEsc}"."RecordHierarchyClosure"`;
        return (
            `SELECT ` +
            `(p.fn_oid IS NOT NULL) AS "HasHelper", ` +
            `CASE WHEN p.fn_oid IS NOT NULL THEN pg_catalog.has_function_privilege(current_user, p.fn_oid, 'EXECUTE') ELSE FALSE END AS "CanExecuteHelper", ` +
            `CASE WHEN g.tbl_oid IS NOT NULL THEN pg_catalog.has_table_privilege(current_user, g.tbl_oid, 'SELECT') ELSE FALSE END AS "CanReadGrants", ` +
            `CASE WHEN c.tbl_oid IS NOT NULL THEN pg_catalog.has_table_privilege(current_user, c.tbl_oid, 'SELECT') ELSE FALSE END AS "CanReadClosures" ` +
            `FROM (SELECT pg_catalog.to_regprocedure('${fnReg}') AS fn_oid) AS p ` +
            `CROSS JOIN (SELECT pg_catalog.to_regclass('${ragReg}') AS tbl_oid) AS g ` +
            `CROSS JOIN (SELECT pg_catalog.to_regclass('${rhcReg}') AS tbl_oid) AS c`
        );
    }
    const schemaEsc = safeSchema.replace(/\]/g, ']]').replace(/'/g, "''");
    const procName = `[${schemaEsc}].[${SQLSERVER_RECORD_ACCESS_DRIFT_HELPER_NAME}]`;
    const ragName = `[${schemaEsc}].[RecordAccessGrant]`;
    const rhcName = `[${schemaEsc}].[RecordHierarchyClosure]`;
    return (
        `SELECT ` +
        `CASE WHEN OBJECT_ID(N'${procName}', N'P') IS NOT NULL THEN 1 ELSE 0 END AS [HasHelper], ` +
        `CASE WHEN OBJECT_ID(N'${procName}', N'P') IS NOT NULL AND HAS_PERMS_BY_NAME(N'${procName}', N'OBJECT', N'EXECUTE') = 1 THEN 1 ELSE 0 END AS [CanExecuteHelper], ` +
        `CASE WHEN OBJECT_ID(N'${ragName}', N'U') IS NOT NULL AND HAS_PERMS_BY_NAME(N'${ragName}', N'OBJECT', N'SELECT') = 1 THEN 1 ELSE 0 END AS [CanReadGrants], ` +
        `CASE WHEN OBJECT_ID(N'${rhcName}', N'U') IS NOT NULL AND HAS_PERMS_BY_NAME(N'${rhcName}', N'OBJECT', N'SELECT') = 1 THEN 1 ELSE 0 END AS [CanReadClosures]`
    );
}

/** Builds the read-only SQL invocation for the count-only drift-check DB helper. */
export function BuildDriftHelperCallQuery(
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string
): string {
    const dialect = GetDialect(platform);
    const safeSchema = ValidateSqlIdentifierOrThrow(coreSchema, 'CoreSchema');
    if (isPg(platform)) {
        const fnQ = qSchema(dialect, safeSchema, PG_RECORD_ACCESS_DRIFT_HELPER_NAME);
        return `SELECT * FROM ${fnQ}()`;
    }
    const procQ = qSchema(dialect, safeSchema, SQLSERVER_RECORD_ACCESS_DRIFT_HELPER_NAME);
    return `EXEC ${procQ}`;
}

function isPg(platform: 'sqlserver' | 'postgresql'): boolean {
    return platform === 'postgresql';
}

function qSchema(dialect: SQLDialect, coreSchema: string, objectName: string): string {
    return dialect.Writer.QuoteSchema(coreSchema, objectName);
}

function qi(dialect: SQLDialect, name: string): string {
    return dialect.Writer.QuoteIdentifier(name);
}

function lowerUuidExpr(platform: 'sqlserver' | 'postgresql', expr: string): string {
    return isPg(platform) ? `(${expr})::text` : `LOWER(CONVERT(NVARCHAR(36), ${expr}))`;
}

function boolLiteral(platform: 'sqlserver' | 'postgresql', val: boolean): string {
    return isPg(platform) ? (val ? 'TRUE' : 'FALSE') : val ? '1' : '0';
}

function pgUuidExpr(platform: 'sqlserver' | 'postgresql', expr: string): string {
    return isPg(platform) ? `${expr}::uuid` : expr;
}

function pgVarcharExpr(platform: 'sqlserver' | 'postgresql', expr: string, maxLen: number): string {
    return isPg(platform) ? `${expr}::varchar(${maxLen})` : expr;
}

function utcNowExpr(platform: 'sqlserver' | 'postgresql'): string {
    return isPg(platform) ? 'NOW()' : 'GETUTCDATE()';
}

/**
 * Generates SQL converting a string key (`<uuid>` or `'ID|<uuid>'` or arbitrary composite/long key)
 * into matching `(RecordUUID, RecordKey)` expressions aligned with `CanonicalizeRecordKeyAndUUID`.
 */
function buildRecordUuidAndKeyExpr(
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string,
    rawExpr: string
): { uuidExpr: string; keyExpr: string } {
    if (isPg(platform)) {
        const trimmed = `btrim(${rawExpr}, E' \\t\\r\\n\\f\\v\\u00a0')`;
        const uuidExpr =
            `CASE WHEN ${trimmed} ~* '^ID\\|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' ` +
            `THEN substring(${trimmed} FROM 4 FOR 36)::uuid ` +
            `WHEN ${trimmed} ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' ` +
            `THEN ${trimmed}::uuid ELSE NULL::uuid END`;
        const norm = `lower(${trimmed})`;
        const keyExpr =
            `CASE WHEN (${uuidExpr}) IS NOT NULL THEN (${uuidExpr})::text ` +
            `WHEN octet_length(convert_to(${norm}, 'UTF8')) <= ${RECORD_ACCESS_KEY_MAX_LENGTH} THEN ${norm} ` +
            `ELSE 'sha256:' || encode(sha256(convert_to(${norm}, 'UTF8')), 'hex') END`;
        return { uuidExpr, keyExpr };
    }

    const dialect = GetDialect(platform);
    const fnHash = qSchema(dialect, coreSchema, 'fn_mj_rls_utf8_sha256');
    const fnByteLen = qSchema(dialect, coreSchema, 'fn_mj_rls_utf8_byte_length');
    const trimmed = `TRIM(N' ' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM ${rawExpr})`;
    const uuidExpr =
        `CASE WHEN LEN(${trimmed}) = 39 AND UPPER(LEFT(${trimmed}, 3)) = N'ID|' ` +
        `THEN TRY_CONVERT(UNIQUEIDENTIFIER, SUBSTRING(${trimmed}, 4, 36)) ` +
        `WHEN LEN(${trimmed}) = 36 THEN TRY_CONVERT(UNIQUEIDENTIFIER, ${trimmed}) ` +
        `ELSE NULL END`;
    const norm = `LOWER(${trimmed})`;
    const keyExpr =
        `CASE WHEN (${uuidExpr}) IS NOT NULL THEN LOWER(CONVERT(NVARCHAR(36), ${uuidExpr})) ` +
        `WHEN ${fnByteLen}(${norm}) <= ${RECORD_ACCESS_KEY_MAX_LENGTH} THEN ${norm} ` +
        `ELSE N'sha256:' + ${fnHash}(${norm}) END`;
    return { uuidExpr, keyExpr };
}

/** Builds the canonical expected-grants `SELECT` projection for one Tier-1 Core source. */
export function BuildExpectedCoreGrantSelectSql(
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string,
    spec: CoreGrantSourceSpec,
    targetEntityIdPlaceholder: string | null,
    entityIdsByName?: ReadonlyMap<string, string>
): string {
    const dialect = GetDialect(platform);
    const q = (col: string): string => qi(dialect, col);
    const tbl = (name: string): string => qSchema(dialect, coreSchema, name);
    const bTrue = boolLiteral(platform, true);
    const bFalse = boolLiteral(platform, false);
    const nullDate = isPg(platform) ? 'NULL::timestamptz' : 'CAST(NULL AS DATETIMEOFFSET(7))';
    const nullUuid = isPg(platform) ? 'NULL::uuid' : 'CAST(NULL AS UNIQUEIDENTIFIER)';
    const idFor = (name: string, fallback: string): string => resolveLookupEntityId(entityIdsByName, name, fallback);

    switch (spec.SourceId) {
        case 'AccessControlRule': {
            const { uuidExpr, keyExpr } = buildRecordUuidAndKeyExpr(platform, coreSchema, `acr.${q('RecordID')}`);
            const trimmedRec = isPg(platform)
                ? `char_length(btrim(acr.${q('RecordID')}, E' \\t\\r\\n\\f\\v\\u00a0')) > 0`
                : `DATALENGTH(TRIM(N' ' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM acr.${q('RecordID')})) > 0`;
            const tierExpr =
                `CASE WHEN acr.${q('GranteeType')} IN ('Everyone', 'Public') THEN ${TIER_PUBLIC} ` +
                `WHEN acr.${q('GranteeType')} = 'Role' THEN ${TIER_INTERNAL} ` +
                `ELSE ${TIER_PRIVATE} END`;
            const principalIdExpr = `CASE WHEN acr.${q('GranteeType')} IN ('Everyone', 'Public') THEN ${nullUuid} ELSE acr.${q('GranteeID')} END`;
            const targetFilter = targetEntityIdPlaceholder ? ` AND acr.${q('EntityID')} = ${pgUuidExpr(platform, targetEntityIdPlaceholder)}` : '';
            const castBitOrBool = (col: string): string =>
                isPg(platform) ? `acr.${q(col)}` : `CAST(acr.${q(col)} AS BIT)`;
            const tierTyped = isPg(platform) ? `CAST(${tierExpr} AS SMALLINT)` : `CAST(${tierExpr} AS TINYINT)`;
            const pTypeTyped = isPg(platform) ? `CAST(acr.${q('GranteeType')} AS VARCHAR(50))` : `CAST(acr.${q('GranteeType')} AS NVARCHAR(50))`;
            const sKindLit = isPg(platform) ? `'AccessControlRule'::varchar(30)` : `CAST(N'AccessControlRule' AS NVARCHAR(30))`;
            const acrEntityId = idFor('MJ: Access Control Rules', spec.SourceEntityID);
            const srcEntLit = isPg(platform) ? `'${acrEntityId}'::uuid` : `CAST('${acrEntityId}' AS UNIQUEIDENTIFIER)`;
            return (
                `SELECT acr.${q('EntityID')} AS ${q('EntityID')}, ` +
                `${uuidExpr} AS ${q('RecordUUID')}, ` +
                `${keyExpr} AS ${q('RecordKey')}, ` +
                `${pTypeTyped} AS ${q('PrincipalType')}, ` +
                `${principalIdExpr} AS ${q('PrincipalID')}, ` +
                `${castBitOrBool('CanRead')} AS ${q('CanRead')}, ` +
                `${castBitOrBool('CanUpdate')} AS ${q('CanUpdate')}, ` +
                `${castBitOrBool('CanDelete')} AS ${q('CanDelete')}, ` +
                `${castBitOrBool('CanShare')} AS ${q('CanShare')}, ` +
                `${tierTyped} AS ${q('MaxVisibilityTier')}, ` +
                `${bFalse} AS ${q('InheritUpHierarchy')}, ` +
                `${bTrue} AS ${q('PropagatesToLinked')}, ` +
                `${sKindLit} AS ${q('SourceKind')}, ` +
                `${srcEntLit} AS ${q('SourceEntityID')}, ` +
                `${lowerUuidExpr(platform, `acr.${q('ID')}`)} AS ${q('SourceRecordKey')}, ` +
                `acr.${q('ExpiresAt')} AS ${q('ExpiresAt')} ` +
                `FROM ${tbl('AccessControlRule')} AS acr ` +
                `WHERE (acr.${q('CanRead')} = ${bTrue} OR acr.${q('CanUpdate')} = ${bTrue} OR acr.${q('CanDelete')} = ${bTrue} OR acr.${q('CanShare')} = ${bTrue}) ` +
                `AND acr.${q('RecordID')} IS NOT NULL AND ${trimmedRec} ` +
                `AND (acr.${q('GranteeType')} IN ('Everyone', 'Public') OR acr.${q('GranteeID')} IS NOT NULL)` +
                targetFilter
            );
        }
        case 'ResourcePermission': {
            const { uuidExpr, keyExpr } = buildRecordUuidAndKeyExpr(platform, coreSchema, `rp.${q('ResourceRecordID')}`);
            const trimmedRec = isPg(platform)
                ? `char_length(btrim(rp.${q('ResourceRecordID')}, E' \\t\\r\\n\\f\\v\\u00a0')) > 0`
                : `DATALENGTH(TRIM(N' ' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM rp.${q('ResourceRecordID')})) > 0`;
            const targetFilter = targetEntityIdPlaceholder ? ` AND rt.${q('EntityID')} = ${pgUuidExpr(platform, targetEntityIdPlaceholder)}` : '';
            const convId = idFor('MJ: Conversations', CORE_ENTITY_ID_CONVERSATIONS);
            const trId = idFor('MJ: Transcripts', CORE_ENTITY_ID_TRANSCRIPTS);
            const nsId = idFor('MJ: Notetaker Sessions', CORE_ENTITY_ID_NOTETAKER_SESSIONS);
            const rpId = idFor('MJ: Resource Permissions', spec.SourceEntityID);
            const ownerOnlyMutateEntitiesSql = isPg(platform)
                ? `'${trId.toLowerCase()}'::uuid, '${nsId.toLowerCase()}'::uuid`
                : `'${trId}', '${nsId}'`;
            const canUpdateExpr = isPg(platform)
                ? `(rp.${q('PermissionLevel')} IN ('Edit', 'Owner') AND rt.${q('EntityID')} NOT IN (${ownerOnlyMutateEntitiesSql}))`
                : `CAST(CASE WHEN rp.${q('PermissionLevel')} IN (N'Edit', N'Owner') AND rt.${q('EntityID')} NOT IN (${ownerOnlyMutateEntitiesSql}) THEN 1 ELSE 0 END AS BIT)`;
            const canDelShareExpr = isPg(platform)
                ? `(rp.${q('PermissionLevel')} = 'Owner' AND rt.${q('EntityID')} NOT IN (${ownerOnlyMutateEntitiesSql}))`
                : `CAST(CASE WHEN rp.${q('PermissionLevel')} = N'Owner' AND rt.${q('EntityID')} NOT IN (${ownerOnlyMutateEntitiesSql}) THEN 1 ELSE 0 END AS BIT)`;
            const tierRaw = `CASE WHEN rp.${q('Type')} = 'User' THEN ${TIER_PRIVATE} ELSE ${TIER_INTERNAL} END`;
            const tierTyped = isPg(platform) ? `CAST(${tierRaw} AS SMALLINT)` : `CAST(${tierRaw} AS TINYINT)`;
            const pTypeTyped = isPg(platform) ? `CAST(rp.${q('Type')} AS VARCHAR(50))` : `CAST(rp.${q('Type')} AS NVARCHAR(50))`;
            const pIdExpr = `CASE WHEN rp.${q('Type')} = 'User' THEN rp.${q('UserID')} ELSE rp.${q('RoleID')} END`;
            const sKindLit = isPg(platform) ? `'ResourcePermission'::varchar(30)` : `CAST(N'ResourcePermission' AS NVARCHAR(30))`;
            const srcEntLit = isPg(platform) ? `'${rpId}'::uuid` : `CAST('${rpId}' AS UNIQUEIDENTIFIER)`;
            return (
                `SELECT rt.${q('EntityID')} AS ${q('EntityID')}, ` +
                `${uuidExpr} AS ${q('RecordUUID')}, ` +
                `${keyExpr} AS ${q('RecordKey')}, ` +
                `${pTypeTyped} AS ${q('PrincipalType')}, ` +
                `${pIdExpr} AS ${q('PrincipalID')}, ` +
                `${bTrue} AS ${q('CanRead')}, ` +
                `${canUpdateExpr} AS ${q('CanUpdate')}, ` +
                `${canDelShareExpr} AS ${q('CanDelete')}, ` +
                `${canDelShareExpr} AS ${q('CanShare')}, ` +
                `${tierTyped} AS ${q('MaxVisibilityTier')}, ` +
                `${bFalse} AS ${q('InheritUpHierarchy')}, ` +
                `${bTrue} AS ${q('PropagatesToLinked')}, ` +
                `${sKindLit} AS ${q('SourceKind')}, ` +
                `${srcEntLit} AS ${q('SourceEntityID')}, ` +
                `${lowerUuidExpr(platform, `rp.${q('ID')}`)} AS ${q('SourceRecordKey')}, ` +
                `rp.${q('EndSharingAt')} AS ${q('ExpiresAt')} ` +
                `FROM ${tbl('ResourcePermission')} AS rp ` +
                `INNER JOIN ${tbl('ResourceType')} AS rt ON rt.${q('ID')} = rp.${q('ResourceTypeID')} ` +
                `WHERE rp.${q('Status')} = 'Approved' ` +
                `AND rt.${q('EntityID')} IS NOT NULL ` +
                `AND rp.${q('PermissionLevel')} IN ('View', 'Edit', 'Owner') ` +
                `AND rp.${q('ResourceRecordID')} IS NOT NULL AND ${trimmedRec} ` +
                `AND ((rp.${q('Type')} = 'User' AND rp.${q('UserID')} IS NOT NULL) OR (rp.${q('Type')} = 'Role' AND rp.${q('RoleID')} IS NOT NULL)) ` +
                `AND (rp.${q('StartSharingAt')} IS NULL OR rp.${q('StartSharingAt')} <= ${utcNowExpr(platform)}) ` +
                `AND (rt.${q('EntityID')} <> ${isPg(platform) ? `'${convId}'::uuid` : `'${convId}'`} ` +
                `OR EXISTS (SELECT 1 FROM ${tbl('Conversation')} AS c WHERE c.${q('ID')} = (${uuidExpr}) AND c.${q('__mj_DeletedAt')} IS NULL ` +
                `AND (c.${q('TypeID')} IS NULL OR c.${q('TypeID')} <> ${isPg(platform) ? `'${CORE_CONVERSATION_TYPE_ID_AGENT_CHANNEL}'::uuid` : `'${CORE_CONVERSATION_TYPE_ID_AGENT_CHANNEL}'`}) ` +
                `AND (c.${q('AnchorType')} IS NULL OR c.${q('LinkedEntityID')} IS NULL OR c.${q('LinkedRecordID')} IS NULL))) ` +
                `AND (rt.${q('EntityID')} <> ${isPg(platform) ? `'${trId}'::uuid` : `'${trId}'`} ` +
                `OR EXISTS (SELECT 1 FROM ${tbl('Transcript')} AS t WHERE t.${q('ID')} = (${uuidExpr}) AND t.${q('VisibilityScope')} = 'Shared')) ` +
                `AND (rt.${q('EntityID')} <> ${isPg(platform) ? `'${nsId}'::uuid` : `'${nsId}'`} ` +
                `OR EXISTS (SELECT 1 FROM ${tbl('NotetakerSession')} AS ns WHERE ns.${q('ID')} = (${uuidExpr}) AND ns.${q('VisibilityScope')} = 'Shared'))` +
                targetFilter
            );
        }
        case 'ArtifactPermission': {
            const artId = idFor('MJ: Artifacts', spec.FixedTargetEntityID ?? CORE_ENTITY_ID_ARTIFACTS);
            const artPermId = idFor('MJ: Artifact Permissions', spec.SourceEntityID);
            const nsId = idFor('MJ: Notetaker Sessions', CORE_ENTITY_ID_NOTETAKER_SESSIONS);
            const targetEntLit = isPg(platform) ? `'${artId}'::uuid` : `CAST('${artId}' AS UNIQUEIDENTIFIER)`;
            const srcEntLit = isPg(platform) ? `'${artPermId}'::uuid` : `CAST('${artPermId}' AS UNIQUEIDENTIFIER)`;
            const nsEntLit = isPg(platform) ? `'${nsId}'::uuid` : `CAST('${nsId}' AS UNIQUEIDENTIFIER)`;
            const pTypeLit = isPg(platform) ? `'User'::varchar(50)` : `CAST(N'User' AS NVARCHAR(50))`;
            const sKindLit = isPg(platform) ? `'ArtifactPermission'::varchar(30)` : `CAST(N'ArtifactPermission' AS NVARCHAR(30))`;
            const tierLit = isPg(platform) ? `CAST(${TIER_PRIVATE} AS SMALLINT)` : `CAST(${TIER_PRIVATE} AS TINYINT)`;
            const visShared = isPg(platform) ? `'Shared'` : `N'Shared'`;
            const isDelegatedCond = `a.${q('DelegateEntityID')} IS NOT NULL AND a.${q('DelegateRecordID')} IS NOT NULL`;
            const permColExpr = (col: string): string =>
                isPg(platform)
                    ? `CASE WHEN ${isDelegatedCond} THEN FALSE ELSE ap.${q(col)} END`
                    : `CAST(CASE WHEN ${isDelegatedCond} THEN 0 ELSE ap.${q(col)} END AS BIT)`;
            return (
                `SELECT ${targetEntLit} AS ${q('EntityID')}, ` +
                `ap.${q('ArtifactID')} AS ${q('RecordUUID')}, ` +
                `${lowerUuidExpr(platform, `ap.${q('ArtifactID')}`)} AS ${q('RecordKey')}, ` +
                `${pTypeLit} AS ${q('PrincipalType')}, ` +
                `ap.${q('UserID')} AS ${q('PrincipalID')}, ` +
                `${bTrue} AS ${q('CanRead')}, ` +
                `${permColExpr('CanEdit')} AS ${q('CanUpdate')}, ` +
                `${permColExpr('CanDelete')} AS ${q('CanDelete')}, ` +
                `${permColExpr('CanShare')} AS ${q('CanShare')}, ` +
                `${tierLit} AS ${q('MaxVisibilityTier')}, ` +
                `${bFalse} AS ${q('InheritUpHierarchy')}, ` +
                `${bTrue} AS ${q('PropagatesToLinked')}, ` +
                `${sKindLit} AS ${q('SourceKind')}, ` +
                `${srcEntLit} AS ${q('SourceEntityID')}, ` +
                `${lowerUuidExpr(platform, `ap.${q('ID')}`)} AS ${q('SourceRecordKey')}, ` +
                `${nullDate} AS ${q('ExpiresAt')} ` +
                `FROM ${tbl('ArtifactPermission')} AS ap ` +
                `INNER JOIN ${tbl('Artifact')} AS a ON a.${q('ID')} = ap.${q('ArtifactID')} ` +
                `WHERE (ap.${q('CanRead')} = ${bTrue} OR ap.${q('CanEdit')} = ${bTrue} OR ap.${q('CanDelete')} = ${bTrue} OR ap.${q('CanShare')} = ${bTrue}) ` +
                `AND ((a.${q('DelegateEntityID')} IS NULL OR a.${q('DelegateRecordID')} IS NULL) OR (a.${q('DelegateEntityID')} = ${nsEntLit} AND EXISTS (SELECT 1 FROM ${tbl('NotetakerSession')} AS ns WHERE ns.${q('ID')} = a.${q('DelegateRecordUUID')} AND ns.${q('VisibilityScope')} = ${visShared})))`
            );
        }
        case 'CollectionPermission': {
            const collId = idFor('MJ: Collections', spec.FixedTargetEntityID ?? CORE_ENTITY_ID_COLLECTIONS);
            const collPermId = idFor('MJ: Collection Permissions', spec.SourceEntityID);
            const targetEntLit = isPg(platform) ? `'${collId}'::uuid` : `CAST('${collId}' AS UNIQUEIDENTIFIER)`;
            const srcEntLit = isPg(platform) ? `'${collPermId}'::uuid` : `CAST('${collPermId}' AS UNIQUEIDENTIFIER)`;
            const pTypeLit = isPg(platform) ? `'User'::varchar(50)` : `CAST(N'User' AS NVARCHAR(50))`;
            const sKindLit = isPg(platform) ? `'CollectionPermission'::varchar(30)` : `CAST(N'CollectionPermission' AS NVARCHAR(30))`;
            const tierLit = isPg(platform) ? `CAST(${TIER_PRIVATE} AS SMALLINT)` : `CAST(${TIER_PRIVATE} AS TINYINT)`;
            return (
                `SELECT ${targetEntLit} AS ${q('EntityID')}, ` +
                `cp.${q('CollectionID')} AS ${q('RecordUUID')}, ` +
                `${lowerUuidExpr(platform, `cp.${q('CollectionID')}`)} AS ${q('RecordKey')}, ` +
                `${pTypeLit} AS ${q('PrincipalType')}, ` +
                `cp.${q('UserID')} AS ${q('PrincipalID')}, ` +
                `${bTrue} AS ${q('CanRead')}, ` +
                `cp.${q('CanEdit')} AS ${q('CanUpdate')}, ` +
                `cp.${q('CanDelete')} AS ${q('CanDelete')}, ` +
                `cp.${q('CanShare')} AS ${q('CanShare')}, ` +
                `${tierLit} AS ${q('MaxVisibilityTier')}, ` +
                `${bFalse} AS ${q('InheritUpHierarchy')}, ` +
                `${bTrue} AS ${q('PropagatesToLinked')}, ` +
                `${sKindLit} AS ${q('SourceKind')}, ` +
                `${srcEntLit} AS ${q('SourceEntityID')}, ` +
                `${lowerUuidExpr(platform, `cp.${q('ID')}`)} AS ${q('SourceRecordKey')}, ` +
                `${nullDate} AS ${q('ExpiresAt')} ` +
                `FROM ${tbl('CollectionPermission')} AS cp ` +
                `WHERE (cp.${q('CanRead')} = ${bTrue} OR cp.${q('CanEdit')} = ${bTrue} OR cp.${q('CanDelete')} = ${bTrue} OR cp.${q('CanShare')} = ${bTrue})`
            );
        }
        case 'CollectionOwner': {
            const targetEntLit = isPg(platform) ? `'${CORE_ENTITY_ID_COLLECTIONS}'::uuid` : `CAST('${CORE_ENTITY_ID_COLLECTIONS}' AS UNIQUEIDENTIFIER)`;
            const pTypeLit = isPg(platform) ? `'User'::varchar(50)` : `CAST(N'User' AS NVARCHAR(50))`;
            const sKindLit = isPg(platform) ? `'Owner'::varchar(30)` : `CAST(N'Owner' AS NVARCHAR(30))`;
            const tierLit = isPg(platform) ? `CAST(${TIER_PRIVATE} AS SMALLINT)` : `CAST(${TIER_PRIVATE} AS TINYINT)`;
            return (
                `SELECT ${targetEntLit} AS ${q('EntityID')}, ` +
                `c.${q('ID')} AS ${q('RecordUUID')}, ` +
                `${lowerUuidExpr(platform, `c.${q('ID')}`)} AS ${q('RecordKey')}, ` +
                `${pTypeLit} AS ${q('PrincipalType')}, ` +
                `c.${q('OwnerID')} AS ${q('PrincipalID')}, ` +
                `${bTrue} AS ${q('CanRead')}, ` +
                `${bTrue} AS ${q('CanUpdate')}, ` +
                `${bTrue} AS ${q('CanDelete')}, ` +
                `${bTrue} AS ${q('CanShare')}, ` +
                `${tierLit} AS ${q('MaxVisibilityTier')}, ` +
                `${bFalse} AS ${q('InheritUpHierarchy')}, ` +
                `${bTrue} AS ${q('PropagatesToLinked')}, ` +
                `${sKindLit} AS ${q('SourceKind')}, ` +
                `${targetEntLit} AS ${q('SourceEntityID')}, ` +
                `${lowerUuidExpr(platform, `c.${q('ID')}`)} AS ${q('SourceRecordKey')}, ` +
                `${nullDate} AS ${q('ExpiresAt')} ` +
                `FROM ${tbl('Collection')} AS c ` +
                `WHERE c.${q('OwnerID')} IS NOT NULL`
            );
        }
        case 'ProjectOwner': {
            const targetEntLit = isPg(platform) ? `'${CORE_ENTITY_ID_PROJECTS}'::uuid` : `CAST('${CORE_ENTITY_ID_PROJECTS}' AS UNIQUEIDENTIFIER)`;
            const pTypeRaw = isPg(platform)
                ? `CASE WHEN p.${q('OwnerUserID')} IS NULL THEN 'Everyone' ELSE 'User' END`
                : `CASE WHEN p.[OwnerUserID] IS NULL THEN N'Everyone' ELSE N'User' END`;
            const pTypeTyped = isPg(platform) ? `(${pTypeRaw})::varchar(50)` : `CAST(${pTypeRaw} AS NVARCHAR(50))`;
            const canWriteExpr = isPg(platform)
                ? `(p.${q('OwnerUserID')} IS NOT NULL)`
                : `CAST(CASE WHEN p.${q('OwnerUserID')} IS NOT NULL THEN 1 ELSE 0 END AS BIT)`;
            const tierRaw = `CASE WHEN p.${q('OwnerUserID')} IS NULL THEN ${TIER_PUBLIC} ELSE ${TIER_PRIVATE} END`;
            const tierTyped = isPg(platform) ? `CAST(${tierRaw} AS SMALLINT)` : `CAST(${tierRaw} AS TINYINT)`;
            const sKindLit = isPg(platform) ? `'Owner'::varchar(30)` : `CAST(N'Owner' AS NVARCHAR(30))`;
            return (
                `SELECT ${targetEntLit} AS ${q('EntityID')}, ` +
                `p.${q('ID')} AS ${q('RecordUUID')}, ` +
                `${lowerUuidExpr(platform, `p.${q('ID')}`)} AS ${q('RecordKey')}, ` +
                `${pTypeTyped} AS ${q('PrincipalType')}, ` +
                `p.${q('OwnerUserID')} AS ${q('PrincipalID')}, ` +
                `${bTrue} AS ${q('CanRead')}, ` +
                `${canWriteExpr} AS ${q('CanUpdate')}, ` +
                `${canWriteExpr} AS ${q('CanDelete')}, ` +
                `${canWriteExpr} AS ${q('CanShare')}, ` +
                `${tierTyped} AS ${q('MaxVisibilityTier')}, ` +
                `${bFalse} AS ${q('InheritUpHierarchy')}, ` +
                `${bTrue} AS ${q('PropagatesToLinked')}, ` +
                `${sKindLit} AS ${q('SourceKind')}, ` +
                `${targetEntLit} AS ${q('SourceEntityID')}, ` +
                `${lowerUuidExpr(platform, `p.${q('ID')}`)} AS ${q('SourceRecordKey')}, ` +
                `${nullDate} AS ${q('ExpiresAt')} ` +
                `FROM ${tbl('Project')} AS p`
            );
        }
        case 'ConversationOwner': {
            const targetEntLit = isPg(platform) ? `'${CORE_ENTITY_ID_CONVERSATIONS}'::uuid` : `CAST('${CORE_ENTITY_ID_CONVERSATIONS}' AS UNIQUEIDENTIFIER)`;
            const pTypeLit = isPg(platform) ? `'User'::varchar(50)` : `CAST(N'User' AS NVARCHAR(50))`;
            const sKindLit = isPg(platform) ? `'Owner'::varchar(30)` : `CAST(N'Owner' AS NVARCHAR(30))`;
            const tierLit = isPg(platform) ? `CAST(${TIER_PRIVATE} AS SMALLINT)` : `CAST(${TIER_PRIVATE} AS TINYINT)`;
            return (
                `SELECT ${targetEntLit} AS ${q('EntityID')}, ` +
                `c.${q('ID')} AS ${q('RecordUUID')}, ` +
                `${lowerUuidExpr(platform, `c.${q('ID')}`)} AS ${q('RecordKey')}, ` +
                `${pTypeLit} AS ${q('PrincipalType')}, ` +
                `c.${q('UserID')} AS ${q('PrincipalID')}, ` +
                `${bTrue} AS ${q('CanRead')}, ` +
                `${bTrue} AS ${q('CanUpdate')}, ` +
                `${bTrue} AS ${q('CanDelete')}, ` +
                `${bTrue} AS ${q('CanShare')}, ` +
                `${tierLit} AS ${q('MaxVisibilityTier')}, ` +
                `${bFalse} AS ${q('InheritUpHierarchy')}, ` +
                `${bTrue} AS ${q('PropagatesToLinked')}, ` +
                `${sKindLit} AS ${q('SourceKind')}, ` +
                `${targetEntLit} AS ${q('SourceEntityID')}, ` +
                `${lowerUuidExpr(platform, `c.${q('ID')}`)} AS ${q('SourceRecordKey')}, ` +
                `${nullDate} AS ${q('ExpiresAt')} ` +
                `FROM ${tbl('Conversation')} AS c ` +
                `WHERE c.${q('__mj_DeletedAt')} IS NULL ` +
                `AND (c.${q('AnchorType')} IS NULL OR c.${q('LinkedEntityID')} IS NULL OR c.${q('LinkedRecordID')} IS NULL) ` +
                `AND c.${q('UserID')} IS NOT NULL`
            );
        }
        case 'AgentChannelParticipant': {
            const convId = idFor('MJ: Conversations', spec.FixedTargetEntityID ?? CORE_ENTITY_ID_CONVERSATIONS);
            const acpId = idFor('MJ: Agent Channel Participants', spec.SourceEntityID);
            const targetEntLit = isPg(platform) ? `'${convId}'::uuid` : `CAST('${convId}' AS UNIQUEIDENTIFIER)`;
            const srcEntLit = isPg(platform) ? `'${acpId}'::uuid` : `CAST('${acpId}' AS UNIQUEIDENTIFIER)`;
            const chanTypeLit = isPg(platform) ? `'${CORE_CONVERSATION_TYPE_ID_AGENT_CHANNEL}'::uuid` : `CAST('${CORE_CONVERSATION_TYPE_ID_AGENT_CHANNEL}' AS UNIQUEIDENTIFIER)`;
            const pTypeLit = isPg(platform) ? `'User'::varchar(50)` : `CAST(N'User' AS NVARCHAR(50))`;
            const sKindLit = isPg(platform) ? `'Team'::varchar(30)` : `CAST(N'Team' AS NVARCHAR(30))`;
            const tierLit = isPg(platform) ? `CAST(${TIER_INTERNAL} AS SMALLINT)` : `CAST(${TIER_INTERNAL} AS TINYINT)`;
            return (
                `SELECT ${targetEntLit} AS ${q('EntityID')}, ` +
                `acp.${q('AgentChannelID')} AS ${q('RecordUUID')}, ` +
                `${lowerUuidExpr(platform, `acp.${q('AgentChannelID')}`)} AS ${q('RecordKey')}, ` +
                `${pTypeLit} AS ${q('PrincipalType')}, ` +
                `acp.${q('UserID')} AS ${q('PrincipalID')}, ` +
                `${bTrue} AS ${q('CanRead')}, ` +
                `${bTrue} AS ${q('CanUpdate')}, ` +
                `${bFalse} AS ${q('CanDelete')}, ` +
                `${bFalse} AS ${q('CanShare')}, ` +
                `${tierLit} AS ${q('MaxVisibilityTier')}, ` +
                `${bFalse} AS ${q('InheritUpHierarchy')}, ` +
                `${bTrue} AS ${q('PropagatesToLinked')}, ` +
                `${sKindLit} AS ${q('SourceKind')}, ` +
                `${srcEntLit} AS ${q('SourceEntityID')}, ` +
                `${lowerUuidExpr(platform, `acp.${q('ID')}`)} AS ${q('SourceRecordKey')}, ` +
                `${nullDate} AS ${q('ExpiresAt')} ` +
                `FROM ${tbl('AgentChannelParticipant')} AS acp ` +
                `INNER JOIN ${tbl('Conversation')} AS c ON c.${q('ID')} = acp.${q('AgentChannelID')} ` +
                `WHERE c.${q('__mj_DeletedAt')} IS NULL ` +
                `AND c.${q('TypeID')} = ${chanTypeLit} ` +
                `AND (c.${q('AnchorType')} IS NULL OR c.${q('LinkedEntityID')} IS NULL OR c.${q('LinkedRecordID')} IS NULL) ` +
                `AND acp.${q('UserID')} IS NOT NULL`
            );
        }
        case 'ArtifactOwner': {
            const artId = idFor('MJ: Artifacts', spec.FixedTargetEntityID ?? CORE_ENTITY_ID_ARTIFACTS);
            const nsId = idFor('MJ: Notetaker Sessions', CORE_ENTITY_ID_NOTETAKER_SESSIONS);
            const targetEntLit = isPg(platform) ? `'${artId}'::uuid` : `CAST('${artId}' AS UNIQUEIDENTIFIER)`;
            const nsEntLit = isPg(platform) ? `'${nsId}'::uuid` : `CAST('${nsId}' AS UNIQUEIDENTIFIER)`;
            const pTypeLit = isPg(platform) ? `'User'::varchar(50)` : `CAST(N'User' AS NVARCHAR(50))`;
            const sKindLit = isPg(platform) ? `'Owner'::varchar(30)` : `CAST(N'Owner' AS NVARCHAR(30))`;
            const tierLit = isPg(platform) ? `CAST(${TIER_PRIVATE} AS SMALLINT)` : `CAST(${TIER_PRIVATE} AS TINYINT)`;
            const visShared = isPg(platform) ? `'Shared'` : `N'Shared'`;
            const nonDelegatedMutateExpr = isPg(platform)
                ? `(a.${q('DelegateEntityID')} IS NULL OR a.${q('DelegateRecordID')} IS NULL)`
                : `CAST(CASE WHEN a.${q('DelegateEntityID')} IS NULL OR a.${q('DelegateRecordID')} IS NULL THEN 1 ELSE 0 END AS BIT)`;
            return (
                `SELECT ${targetEntLit} AS ${q('EntityID')}, ` +
                `a.${q('ID')} AS ${q('RecordUUID')}, ` +
                `${lowerUuidExpr(platform, `a.${q('ID')}`)} AS ${q('RecordKey')}, ` +
                `${pTypeLit} AS ${q('PrincipalType')}, ` +
                `a.${q('UserID')} AS ${q('PrincipalID')}, ` +
                `${bTrue} AS ${q('CanRead')}, ` +
                `${nonDelegatedMutateExpr} AS ${q('CanUpdate')}, ` +
                `${nonDelegatedMutateExpr} AS ${q('CanDelete')}, ` +
                `${nonDelegatedMutateExpr} AS ${q('CanShare')}, ` +
                `${tierLit} AS ${q('MaxVisibilityTier')}, ` +
                `${bFalse} AS ${q('InheritUpHierarchy')}, ` +
                `${bTrue} AS ${q('PropagatesToLinked')}, ` +
                `${sKindLit} AS ${q('SourceKind')}, ` +
                `${targetEntLit} AS ${q('SourceEntityID')}, ` +
                `${lowerUuidExpr(platform, `a.${q('ID')}`)} AS ${q('SourceRecordKey')}, ` +
                `${nullDate} AS ${q('ExpiresAt')} ` +
                `FROM ${tbl('Artifact')} AS a ` +
                `WHERE ((a.${q('DelegateEntityID')} IS NULL OR a.${q('DelegateRecordID')} IS NULL) OR (a.${q('DelegateEntityID')} = ${nsEntLit} AND EXISTS (SELECT 1 FROM ${tbl('NotetakerSession')} AS ns WHERE ns.${q('ID')} = a.${q('DelegateRecordUUID')} AND ns.${q('VisibilityScope')} = ${visShared}))) ` +
                `AND a.${q('UserID')} IS NOT NULL`
            );
        }
        case 'TranscriptOwner': {
            const trId = idFor('MJ: Transcripts', spec.FixedTargetEntityID ?? CORE_ENTITY_ID_TRANSCRIPTS);
            const targetEntLit = isPg(platform) ? `'${trId}'::uuid` : `CAST('${trId}' AS UNIQUEIDENTIFIER)`;
            const pTypeLit = isPg(platform) ? `'User'::varchar(50)` : `CAST(N'User' AS NVARCHAR(50))`;
            const sKindLit = isPg(platform) ? `'Owner'::varchar(30)` : `CAST(N'Owner' AS NVARCHAR(30))`;
            const tierLit = isPg(platform) ? `CAST(${TIER_PRIVATE} AS SMALLINT)` : `CAST(${TIER_PRIVATE} AS TINYINT)`;
            return (
                `SELECT ${targetEntLit} AS ${q('EntityID')}, ` +
                `t.${q('ID')} AS ${q('RecordUUID')}, ` +
                `${lowerUuidExpr(platform, `t.${q('ID')}`)} AS ${q('RecordKey')}, ` +
                `${pTypeLit} AS ${q('PrincipalType')}, ` +
                `t.${q('OwnerUserID')} AS ${q('PrincipalID')}, ` +
                `${bTrue} AS ${q('CanRead')}, ` +
                `${bTrue} AS ${q('CanUpdate')}, ` +
                `${bTrue} AS ${q('CanDelete')}, ` +
                `${bTrue} AS ${q('CanShare')}, ` +
                `${tierLit} AS ${q('MaxVisibilityTier')}, ` +
                `${bFalse} AS ${q('InheritUpHierarchy')}, ` +
                `${bTrue} AS ${q('PropagatesToLinked')}, ` +
                `${sKindLit} AS ${q('SourceKind')}, ` +
                `${targetEntLit} AS ${q('SourceEntityID')}, ` +
                `${lowerUuidExpr(platform, `t.${q('ID')}`)} AS ${q('SourceRecordKey')}, ` +
                `${nullDate} AS ${q('ExpiresAt')} ` +
                `FROM ${tbl('Transcript')} AS t ` +
                `WHERE t.${q('OwnerUserID')} IS NOT NULL`
            );
        }
        case 'TranscriptParticipant': {
            const trId = idFor('MJ: Transcripts', spec.FixedTargetEntityID ?? CORE_ENTITY_ID_TRANSCRIPTS);
            const nspId = idFor('MJ: Notetaker Session Participants', spec.SourceEntityID);
            const targetEntLit = isPg(platform) ? `'${trId}'::uuid` : `CAST('${trId}' AS UNIQUEIDENTIFIER)`;
            const srcEntLit = isPg(platform) ? `'${nspId}'::uuid` : `CAST('${nspId}' AS UNIQUEIDENTIFIER)`;
            const pTypeLit = isPg(platform) ? `'User'::varchar(50)` : `CAST(N'User' AS NVARCHAR(50))`;
            const sKindLit = isPg(platform) ? `'Team'::varchar(30)` : `CAST(N'Team' AS NVARCHAR(30))`;
            const tierLit = isPg(platform) ? `CAST(${TIER_INTERNAL} AS SMALLINT)` : `CAST(${TIER_INTERNAL} AS TINYINT)`;
            return (
                `SELECT ${targetEntLit} AS ${q('EntityID')}, ` +
                `ns.${q('TranscriptID')} AS ${q('RecordUUID')}, ` +
                `${lowerUuidExpr(platform, `ns.${q('TranscriptID')}`)} AS ${q('RecordKey')}, ` +
                `${pTypeLit} AS ${q('PrincipalType')}, ` +
                `nsp.${q('UserID')} AS ${q('PrincipalID')}, ` +
                `${bTrue} AS ${q('CanRead')}, ` +
                `${bFalse} AS ${q('CanUpdate')}, ` +
                `${bFalse} AS ${q('CanDelete')}, ` +
                `${bFalse} AS ${q('CanShare')}, ` +
                `${tierLit} AS ${q('MaxVisibilityTier')}, ` +
                `${bFalse} AS ${q('InheritUpHierarchy')}, ` +
                `${bTrue} AS ${q('PropagatesToLinked')}, ` +
                `${sKindLit} AS ${q('SourceKind')}, ` +
                `${srcEntLit} AS ${q('SourceEntityID')}, ` +
                `${lowerUuidExpr(platform, `nsp.${q('ID')}`)} AS ${q('SourceRecordKey')}, ` +
                `${nullDate} AS ${q('ExpiresAt')} ` +
                `FROM ${tbl('NotetakerSessionParticipant')} AS nsp ` +
                `INNER JOIN ${tbl('NotetakerSession')} AS ns ON ns.${q('ID')} = nsp.${q('NotetakerSessionID')} ` +
                `INNER JOIN ${tbl('Transcript')} AS t ON t.${q('ID')} = ns.${q('TranscriptID')} ` +
                `WHERE ns.${q('TranscriptID')} IS NOT NULL ` +
                `AND ns.${q('OwnerUserID')} = t.${q('OwnerUserID')} ` +
                `AND t.${q('VisibilityScope')} IN ('Participants', 'Shared') ` +
                `AND nsp.${q('CanRead')} = ${bTrue} ` +
                `AND nsp.${q('UserID')} IS NOT NULL`
            );
        }
        case 'NotetakerSessionOwner': {
            const nsId = idFor('MJ: Notetaker Sessions', spec.FixedTargetEntityID ?? CORE_ENTITY_ID_NOTETAKER_SESSIONS);
            const targetEntLit = isPg(platform) ? `'${nsId}'::uuid` : `CAST('${nsId}' AS UNIQUEIDENTIFIER)`;
            const pTypeLit = isPg(platform) ? `'User'::varchar(50)` : `CAST(N'User' AS NVARCHAR(50))`;
            const sKindLit = isPg(platform) ? `'Owner'::varchar(30)` : `CAST(N'Owner' AS NVARCHAR(30))`;
            const tierLit = isPg(platform) ? `CAST(${TIER_PRIVATE} AS SMALLINT)` : `CAST(${TIER_PRIVATE} AS TINYINT)`;
            return (
                `SELECT ${targetEntLit} AS ${q('EntityID')}, ` +
                `ns.${q('ID')} AS ${q('RecordUUID')}, ` +
                `${lowerUuidExpr(platform, `ns.${q('ID')}`)} AS ${q('RecordKey')}, ` +
                `${pTypeLit} AS ${q('PrincipalType')}, ` +
                `ns.${q('OwnerUserID')} AS ${q('PrincipalID')}, ` +
                `${bTrue} AS ${q('CanRead')}, ` +
                `${bTrue} AS ${q('CanUpdate')}, ` +
                `${bTrue} AS ${q('CanDelete')}, ` +
                `${bTrue} AS ${q('CanShare')}, ` +
                `${tierLit} AS ${q('MaxVisibilityTier')}, ` +
                `${bFalse} AS ${q('InheritUpHierarchy')}, ` +
                `${bTrue} AS ${q('PropagatesToLinked')}, ` +
                `${sKindLit} AS ${q('SourceKind')}, ` +
                `${targetEntLit} AS ${q('SourceEntityID')}, ` +
                `${lowerUuidExpr(platform, `ns.${q('ID')}`)} AS ${q('SourceRecordKey')}, ` +
                `${nullDate} AS ${q('ExpiresAt')} ` +
                `FROM ${tbl('NotetakerSession')} AS ns ` +
                `WHERE ns.${q('OwnerUserID')} IS NOT NULL`
            );
        }
        case 'NotetakerSessionParticipant': {
            const nsId = idFor('MJ: Notetaker Sessions', spec.FixedTargetEntityID ?? CORE_ENTITY_ID_NOTETAKER_SESSIONS);
            const nspId = idFor('MJ: Notetaker Session Participants', spec.SourceEntityID);
            const targetEntLit = isPg(platform) ? `'${nsId}'::uuid` : `CAST('${nsId}' AS UNIQUEIDENTIFIER)`;
            const srcEntLit = isPg(platform) ? `'${nspId}'::uuid` : `CAST('${nspId}' AS UNIQUEIDENTIFIER)`;
            const pTypeLit = isPg(platform) ? `'User'::varchar(50)` : `CAST(N'User' AS NVARCHAR(50))`;
            const sKindLit = isPg(platform) ? `'Team'::varchar(30)` : `CAST(N'Team' AS NVARCHAR(30))`;
            const tierLit = isPg(platform) ? `CAST(${TIER_INTERNAL} AS SMALLINT)` : `CAST(${TIER_INTERNAL} AS TINYINT)`;
            return (
                `SELECT ${targetEntLit} AS ${q('EntityID')}, ` +
                `nsp.${q('NotetakerSessionID')} AS ${q('RecordUUID')}, ` +
                `${lowerUuidExpr(platform, `nsp.${q('NotetakerSessionID')}`)} AS ${q('RecordKey')}, ` +
                `${pTypeLit} AS ${q('PrincipalType')}, ` +
                `nsp.${q('UserID')} AS ${q('PrincipalID')}, ` +
                `${bTrue} AS ${q('CanRead')}, ` +
                `${bFalse} AS ${q('CanUpdate')}, ` +
                `${bFalse} AS ${q('CanDelete')}, ` +
                `${bFalse} AS ${q('CanShare')}, ` +
                `${tierLit} AS ${q('MaxVisibilityTier')}, ` +
                `${bFalse} AS ${q('InheritUpHierarchy')}, ` +
                `${bTrue} AS ${q('PropagatesToLinked')}, ` +
                `${sKindLit} AS ${q('SourceKind')}, ` +
                `${srcEntLit} AS ${q('SourceEntityID')}, ` +
                `${lowerUuidExpr(platform, `nsp.${q('ID')}`)} AS ${q('SourceRecordKey')}, ` +
                `${nullDate} AS ${q('ExpiresAt')} ` +
                `FROM ${tbl('NotetakerSessionParticipant')} AS nsp ` +
                `INNER JOIN ${tbl('NotetakerSession')} AS ns ON ns.${q('ID')} = nsp.${q('NotetakerSessionID')} ` +
                `WHERE ns.${q('VisibilityScope')} IN ('Participants', 'Shared') ` +
                `AND nsp.${q('CanRead')} = ${bTrue} ` +
                `AND nsp.${q('UserID')} IS NOT NULL`
            );
        }
    }
}

function buildGrantProvenanceJoinPredicates(
    dialect: SQLDialect,
    platform: 'sqlserver' | 'postgresql',
    aAlias: string,
    eAlias: string
): string {
    const q = (col: string): string => qi(dialect, col);
    const recordKeyEq = isPg(platform)
        ? `${aAlias}.${q('RecordKey')} = ${eAlias}.${q('RecordKey')}`
        : `(${aAlias}.${q('RecordKey')} = ${eAlias}.${q('RecordKey')} AND CAST(${aAlias}.${q('RecordKey')} AS VARBINARY(700)) = CAST(${eAlias}.${q('RecordKey')} AS VARBINARY(700)))`;
    return (
        `${aAlias}.${q('EntityID')} = ${eAlias}.${q('EntityID')} ` +
        `AND ${recordKeyEq} ` +
        `AND ${aAlias}.${q('PrincipalType')} = ${eAlias}.${q('PrincipalType')} ` +
        `AND (${aAlias}.${q('PrincipalID')} = ${eAlias}.${q('PrincipalID')} OR (${aAlias}.${q('PrincipalID')} IS NULL AND ${eAlias}.${q('PrincipalID')} IS NULL)) ` +
        `AND ${aAlias}.${q('SourceKind')} = ${eAlias}.${q('SourceKind')} ` +
        `AND ${aAlias}.${q('SourceEntityID')} = ${eAlias}.${q('SourceEntityID')} ` +
        `AND ${aAlias}.${q('SourceRecordKey')} = ${eAlias}.${q('SourceRecordKey')}`
    );
}

function buildGrantValueDiffPredicate(dialect: SQLDialect, aAlias: string, eAlias: string): string {
    const q = (col: string): string => qi(dialect, col);
    return (
        `((${aAlias}.${q('RecordUUID')} <> ${eAlias}.${q('RecordUUID')} OR (${aAlias}.${q('RecordUUID')} IS NULL AND ${eAlias}.${q('RecordUUID')} IS NOT NULL) OR (${aAlias}.${q('RecordUUID')} IS NOT NULL AND ${eAlias}.${q('RecordUUID')} IS NULL)) ` +
        `OR ${aAlias}.${q('CanRead')} <> ${eAlias}.${q('CanRead')} ` +
        `OR ${aAlias}.${q('CanUpdate')} <> ${eAlias}.${q('CanUpdate')} ` +
        `OR ${aAlias}.${q('CanDelete')} <> ${eAlias}.${q('CanDelete')} ` +
        `OR ${aAlias}.${q('CanShare')} <> ${eAlias}.${q('CanShare')} ` +
        `OR ${aAlias}.${q('MaxVisibilityTier')} <> ${eAlias}.${q('MaxVisibilityTier')} ` +
        `OR ${aAlias}.${q('InheritUpHierarchy')} <> ${eAlias}.${q('InheritUpHierarchy')} ` +
        `OR ${aAlias}.${q('PropagatesToLinked')} <> ${eAlias}.${q('PropagatesToLinked')} ` +
        `OR (${aAlias}.${q('ExpiresAt')} <> ${eAlias}.${q('ExpiresAt')} OR (${aAlias}.${q('ExpiresAt')} IS NULL AND ${eAlias}.${q('ExpiresAt')} IS NOT NULL) OR (${aAlias}.${q('ExpiresAt')} IS NOT NULL AND ${eAlias}.${q('ExpiresAt')} IS NULL)))`
    );
}

function buildGrantChecksumAggregateExpr(
    dialect: SQLDialect,
    platform: 'sqlserver' | 'postgresql',
    rowAlias: string,
    includeConditionSql: string
): string {
    const q = (col: string): string => qi(dialect, col);
    const col = (name: string): string => `${rowAlias}.${q(name)}`;
    if (isPg(platform)) {
        const concatExpr =
            `concat_ws('|', ` +
            `lower(${col('EntityID')}::text), ` +
            `COALESCE(${col('RecordUUID')}::text, ''), ` +
            `${col('RecordKey')}, ` +
            `${col('PrincipalType')}, ` +
            `COALESCE(${col('PrincipalID')}::text, ''), ` +
            `${col('CanRead')}::text, ` +
            `${col('CanUpdate')}::text, ` +
            `${col('CanDelete')}::text, ` +
            `${col('CanShare')}::text, ` +
            `${col('MaxVisibilityTier')}::text, ` +
            `${col('InheritUpHierarchy')}::text, ` +
            `${col('PropagatesToLinked')}::text, ` +
            `${col('SourceKind')}, ` +
            `${col('SourceEntityID')}::text, ` +
            `${col('SourceRecordKey')}, ` +
            `COALESCE(to_char(${col('ExpiresAt')} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'), ''))`;
        return `COALESCE(BIT_XOR(CASE WHEN ${includeConditionSql} THEN ('x' || substr(md5(${concatExpr}), 1, 16))::bit(64)::bigint END), 0)::text`;
    }
    return (
        `CAST(ISNULL(CHECKSUM_AGG(CASE WHEN ${includeConditionSql} THEN CHECKSUM(` +
        `${col('EntityID')}, ${col('RecordUUID')}, CAST(${col('RecordKey')} AS VARBINARY(700)), ${col('PrincipalType')}, ${col('PrincipalID')}, ` +
        `${col('CanRead')}, ${col('CanUpdate')}, ${col('CanDelete')}, ${col('CanShare')}, ${col('MaxVisibilityTier')}, ` +
        `${col('InheritUpHierarchy')}, ${col('PropagatesToLinked')}, ${col('SourceKind')}, ${col('SourceEntityID')}, ${col('SourceRecordKey')}, ${col('ExpiresAt')}` +
        `) END), 0) AS NVARCHAR(32))`
    );
}

function canonicalTrimSql(platform: 'sqlserver' | 'postgresql', expr: string): string {
    return isPg(platform)
        ? `btrim(${expr}, E' \\t\\r\\n\\f\\v\\u00a0')`
        : `TRIM(N' ' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM ${expr})`;
}

/** Formats a `RecordUUID` and canonical `RecordKey` expression for an arbitrary physical source column. */
export function BuildFieldRecordUuidAndKeyExpr(
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string,
    field: EntityFieldInfo,
    rawExpr: string
): { uuidExpr: string; keyExpr: string } {
    const typeLower = (field.Type ?? '').trim().toLowerCase();
    if (typeLower === 'uniqueidentifier' || typeLower === 'uuid') {
        const uuidExpr = rawExpr;
        const keyExpr = lowerUuidExpr(platform, rawExpr);
        return { uuidExpr, keyExpr };
    }
    const textExpr = isPg(platform) ? `(${rawExpr})::text` : `CONVERT(NVARCHAR(MAX), ${rawExpr})`;
    return buildRecordUuidAndKeyExpr(platform, coreSchema, textExpr);
}

/**
 * Emits a crash-safe SQL expression coercing `PrincipalIDField` into a UUID across both dialects:
 * guards non-UUID PostgreSQL text columns with a regex check before `::uuid` (preventing SQLSTATE `22P02`)
 * and mirrors SQL Server `TRY_CONVERT(UNIQUEIDENTIFIER, ...)`.
 */
export function CompileSafePrincipalUuidExprSql(
    platform: 'sqlserver' | 'postgresql',
    field: EntityFieldInfo,
    colExpr: string
): string {
    const typeLower = (field.Type ?? '').trim().toLowerCase();
    const isNativeUuid = typeLower === 'uniqueidentifier' || typeLower === 'uuid';
    if (isPg(platform)) {
        if (isNativeUuid) {
            return `(${colExpr})::uuid`;
        }
        const trimmedPg = `btrim((${colExpr})::text, E' \\t\\r\\n\\f\\v\\u00a0')`;
        return (
            `(CASE WHEN ${trimmedPg} ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' ` +
            `THEN ${trimmedPg}::uuid ELSE NULL::uuid END)`
        );
    }
    if (isNativeUuid) {
        return `TRY_CONVERT(UNIQUEIDENTIFIER, ${colExpr})`;
    }
    const trimmedSs = canonicalTrimSql(platform, `CONVERT(NVARCHAR(MAX), ${colExpr})`);
    return `TRY_CONVERT(UNIQUEIDENTIFIER, ${trimmedSs})`;
}

/** Builds a bounded (`<= 250` UTF-8 bytes) canonical `SourceRecordKey` SQL expression from an entity's primary key(s). */
export function BuildSourceRecordKeyExprSql(
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string,
    sourceEntity: EntityInfo,
    rowAlias: string
): string {
    const safeAlias = FormatValidatedSqlAliasPrefix(rowAlias, platform, 'BuildSourceRecordKeyExprSql.rowAlias');
    if (!safeAlias) {
        throw new Error('BuildSourceRecordKeyExprSql requires a non-empty rowAlias.');
    }
    const dialect = GetDialect(platform);
    const q = (c: string): string => qi(dialect, ValidateSqlIdentifierOrThrow(c, 'PrimaryKeyColumn'));
    const pkFields = (sourceEntity.PrimaryKeys ?? []).filter((f) => !f.IsVirtual);
    if (pkFields.length === 0) {
        throw new Error(`Entity '${sourceEntity.Name}' has no physical primary key columns for SourceRecordKey projection.`);
    }
    if (pkFields.length === 1) {
        const [pk] = pkFields;
        const pkType = (pk.Type ?? '').trim().toLowerCase();
        const colRef = `${safeAlias}.${q(pk.Name)}`;
        if (pkType === 'uniqueidentifier' || pkType === 'uuid') {
            return lowerUuidExpr(platform, colRef);
        }
        const trimmed = isPg(platform)
            ? `lower(${canonicalTrimSql(platform, `(${colRef})::text`)})`
            : `LOWER(${canonicalTrimSql(platform, `CONVERT(NVARCHAR(MAX), ${colRef})`)})`;
        if (isPg(platform)) {
            return (
                `CASE WHEN octet_length(convert_to(${trimmed}, 'UTF8')) <= ${RECORD_ACCESS_SOURCE_KEY_MAX_LENGTH} THEN ${trimmed} ` +
                `ELSE 'sha256:' || encode(sha256(convert_to(${trimmed}, 'UTF8')), 'hex') END`
            );
        }
        const fnHash = qSchema(dialect, coreSchema, 'fn_mj_rls_utf8_sha256');
        const fnByteLen = qSchema(dialect, coreSchema, 'fn_mj_rls_utf8_byte_length');
        return (
            `CASE WHEN ${fnByteLen}(${trimmed}) <= ${RECORD_ACCESS_SOURCE_KEY_MAX_LENGTH} THEN ${trimmed} ` +
            `ELSE N'sha256:' + ${fnHash}(${trimmed}) END`
        );
    }

    // Deterministic, collision-free composite key canonicalization (`percent-escaped key=val||key2=val2`) sorted by PK column name.
    const escapeCompositeDelimiter = (valExpr: string): string =>
        isPg(platform)
            ? `replace(replace(replace(${valExpr}, '%', '%25'), '|', '%7C'), '=', '%3D')`
            : `REPLACE(REPLACE(REPLACE(${valExpr}, N'%', N'%25'), N'|', N'%7C'), N'=', N'%3D')`;

    const sortedPks = [...pkFields].sort((a, b) => a.Name.localeCompare(b.Name));
    const parts = sortedPks.map((pk) => {
        const colRef = `${safeAlias}.${q(pk.Name)}`;
        const keyPrefix = pk.Name.toLowerCase()
            .replace(/%/g, '%25')
            .replace(/\|/g, '%7C')
            .replace(/=/g, '%3D')
            .replace(/'/g, "''");
        const valExpr = isPg(platform)
            ? escapeCompositeDelimiter(`COALESCE(lower((${colRef})::text), '')`)
            : escapeCompositeDelimiter(`ISNULL(LOWER(CONVERT(NVARCHAR(MAX), ${colRef})), N'')`);
        return isPg(platform) ? `'${keyPrefix}=' || ${valExpr}` : `N'${keyPrefix}=' + ${valExpr}`;
    });
    const combined = isPg(platform) ? `concat_ws('||', ${parts.join(', ')})` : parts.join(` + N'||' + `);
    if (isPg(platform)) {
        return (
            `CASE WHEN octet_length(convert_to(${combined}, 'UTF8')) <= ${RECORD_ACCESS_SOURCE_KEY_MAX_LENGTH} THEN ${combined} ` +
            `ELSE 'sha256:' || encode(sha256(convert_to(${combined}, 'UTF8')), 'hex') END`
        );
    }
    const fnHash = qSchema(dialect, coreSchema, 'fn_mj_rls_utf8_sha256');
    const fnByteLen = qSchema(dialect, coreSchema, 'fn_mj_rls_utf8_byte_length');
    return (
        `CASE WHEN ${fnByteLen}(${combined}) <= ${RECORD_ACCESS_SOURCE_KEY_MAX_LENGTH} THEN ${combined} ` +
        `ELSE N'sha256:' + ${fnHash}(${combined}) END`
    );
}

/**
 * Compiles one or more active Tier-1 `EntityAccessPolicy` rows sharing `(SourceEntityID, SourceKind)`
 * into a unified deduplicated `SELECT` matching database triggers bit-for-bit.
 */
export function BuildDeclarativePoliciesExpectedGrantSelectSql(
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string,
    policies: readonly ValidatedEntityAccessPolicy[]
): string {
    if (policies.length === 0) {
        throw new Error('BuildDeclarativePoliciesExpectedGrantSelectSql requires at least one validated policy.');
    }
    const dialect = GetDialect(platform);
    const q = (col: string): string => qi(dialect, col);
    const nullDate = isPg(platform) ? 'NULL::timestamptz' : 'CAST(NULL AS DATETIMEOFFSET(7))';
    const nullUuid = isPg(platform) ? 'NULL::uuid' : 'CAST(NULL AS UNIQUEIDENTIFIER)';
    const first = policies[0];
    if (!IsValidUUID(first.SourceEntity.ID)) {
        throw new Error(`Invalid SourceEntity.ID '${String(first.SourceEntity.ID)}' for entity '${first.SourceEntity.Name}'.`);
    }
    const srcTableSql = qSchema(
        dialect,
        ValidateSqlIdentifierOrThrow(first.SourceEntity.SchemaName, 'SourceEntity.SchemaName'),
        ValidateSqlIdentifierOrThrow(first.SourceEntity.BaseTable, 'SourceEntity.BaseTable')
    );
    const sourceKeyExpr = BuildSourceRecordKeyExprSql(platform, coreSchema, first.SourceEntity, 'src');

    const branches = policies.map((vp) => {
        const p = vp.Policy;
        if (!IsValidUUID(vp.TargetEntity.ID)) {
            throw new Error(`Invalid TargetEntity.ID '${String(vp.TargetEntity.ID)}' for entity '${vp.TargetEntity.Name}'.`);
        }
        if (!IsValidUUID(vp.SourceEntity.ID)) {
            throw new Error(`Invalid SourceEntity.ID '${String(vp.SourceEntity.ID)}' for entity '${vp.SourceEntity.Name}'.`);
        }
        const targetEntLit = isPg(platform)
            ? `'${vp.TargetEntity.ID}'::uuid`
            : `CAST('${vp.TargetEntity.ID}' AS UNIQUEIDENTIFIER)`;
        const srcEntLit = isPg(platform)
            ? `'${vp.SourceEntity.ID}'::uuid`
            : `CAST('${vp.SourceEntity.ID}' AS UNIQUEIDENTIFIER)`;
        const { uuidExpr, keyExpr } = BuildFieldRecordUuidAndKeyExpr(
            platform,
            coreSchema,
            vp.TargetRecordFieldInfo,
            `src.${q(vp.TargetRecordFieldInfo.Name)}`
        );

        const principalTypeRaw = p.PrincipalSourceType!;
        const pTypeLit = isPg(platform)
            ? `'${principalTypeRaw.replace(/'/g, "''")}'::varchar(50)`
            : `CAST(N'${principalTypeRaw.replace(/'/g, "''")}' AS NVARCHAR(50))`;
        const isPublicBroadcast = principalTypeRaw === 'Public';
        const pIdExpr = isPublicBroadcast
            ? nullUuid
            : vp.PrincipalIDFieldInfo
              ? CompileSafePrincipalUuidExprSql(platform, vp.PrincipalIDFieldInfo, `src.${q(vp.PrincipalIDFieldInfo.Name)}`)
              : nullUuid;

        const tierExpr = CompileVisibilityTierSql(
            vp.VisibilityFieldInfo,
            vp.VisibilityTierMap,
            p.DefaultMaxVisibilityTier,
            platform,
            'src'
        );
        const sKindRaw = vp.SourceKind.replace(/'/g, "''");
        const sKindLit = isPg(platform) ? `'${sKindRaw}'::varchar(30)` : `CAST(N'${sKindRaw}' AS NVARCHAR(30))`;

        const whereClauses: string[] = [
            `src.${q(vp.TargetRecordFieldInfo.Name)} IS NOT NULL`,
            isPg(platform) ? `char_length(${keyExpr}) > 0` : `DATALENGTH(${keyExpr}) > 0`,
        ];
        if (!isPublicBroadcast && vp.PrincipalIDFieldInfo) {
            whereClauses.push(`${pIdExpr} IS NOT NULL`);
        }
        const condSql = CompileConditionRulesSql(vp.ConditionRules, vp.SourceEntity, platform, 'src');
        if (condSql) {
            whereClauses.push(`(${condSql})`);
        }

        const typedRecordKeyExpr = isPg(platform)
            ? `${keyExpr}::varchar(${RECORD_ACCESS_KEY_MAX_LENGTH})`
            : `CAST(${keyExpr} AS NVARCHAR(${RECORD_ACCESS_KEY_MAX_LENGTH}))`;
        const typedSourceKeyExpr = isPg(platform)
            ? `${sourceKeyExpr}::varchar(${RECORD_ACCESS_SOURCE_KEY_MAX_LENGTH})`
            : `CAST(${sourceKeyExpr} AS NVARCHAR(${RECORD_ACCESS_SOURCE_KEY_MAX_LENGTH}))`;

        return (
            `SELECT ${targetEntLit} AS ${q('EntityID')}, ` +
            `${uuidExpr} AS ${q('RecordUUID')}, ` +
            `${typedRecordKeyExpr} AS ${q('RecordKey')}, ` +
            `${pTypeLit} AS ${q('PrincipalType')}, ` +
            `${pIdExpr} AS ${q('PrincipalID')}, ` +
            `${boolLiteral(platform, Boolean(p.CanRead))} AS ${q('CanRead')}, ` +
            `${boolLiteral(platform, Boolean(p.CanUpdate))} AS ${q('CanUpdate')}, ` +
            `${boolLiteral(platform, Boolean(p.CanDelete))} AS ${q('CanDelete')}, ` +
            `${boolLiteral(platform, Boolean(p.CanShare))} AS ${q('CanShare')}, ` +
            `${tierExpr} AS ${q('MaxVisibilityTier')}, ` +
            `${boolLiteral(platform, Boolean(p.InheritUpHierarchy))} AS ${q('InheritUpHierarchy')}, ` +
            `${boolLiteral(platform, Boolean(p.PropagatesToLinked))} AS ${q('PropagatesToLinked')}, ` +
            `${sKindLit} AS ${q('SourceKind')}, ` +
            `${srcEntLit} AS ${q('SourceEntityID')}, ` +
            `${typedSourceKeyExpr} AS ${q('SourceRecordKey')}, ` +
            `${nullDate} AS ${q('ExpiresAt')} ` +
            `FROM ${srcTableSql} AS src ` +
            `WHERE ${whereClauses.join(' AND ')}`
        );
    });

    if (branches.length === 1) {
        return branches[0];
    }

    const aggBit = (colName: string): string =>
        isPg(platform) ? `BOOL_OR(u.${q(colName)})` : `CAST(MAX(CAST(u.${q(colName)} AS TINYINT)) AS BIT)`;
    const aggTier = isPg(platform)
        ? `CAST(MAX(u.${q('MaxVisibilityTier')}) AS SMALLINT)`
        : `CAST(MAX(u.${q('MaxVisibilityTier')}) AS TINYINT)`;

    return (
        `SELECT ` +
        `u.${q('EntityID')} AS ${q('EntityID')}, ` +
        `u.${q('RecordUUID')} AS ${q('RecordUUID')}, ` +
        `u.${q('RecordKey')} AS ${q('RecordKey')}, ` +
        `u.${q('PrincipalType')} AS ${q('PrincipalType')}, ` +
        `u.${q('PrincipalID')} AS ${q('PrincipalID')}, ` +
        `${aggBit('CanRead')} AS ${q('CanRead')}, ` +
        `${aggBit('CanUpdate')} AS ${q('CanUpdate')}, ` +
        `${aggBit('CanDelete')} AS ${q('CanDelete')}, ` +
        `${aggBit('CanShare')} AS ${q('CanShare')}, ` +
        `${aggTier} AS ${q('MaxVisibilityTier')}, ` +
        `${aggBit('InheritUpHierarchy')} AS ${q('InheritUpHierarchy')}, ` +
        `${aggBit('PropagatesToLinked')} AS ${q('PropagatesToLinked')}, ` +
        `u.${q('SourceKind')} AS ${q('SourceKind')}, ` +
        `u.${q('SourceEntityID')} AS ${q('SourceEntityID')}, ` +
        `u.${q('SourceRecordKey')} AS ${q('SourceRecordKey')}, ` +
        `MAX(u.${q('ExpiresAt')}) AS ${q('ExpiresAt')} ` +
        `FROM (${branches.join(' UNION ALL ')}) AS u ` +
        `GROUP BY u.${q('EntityID')}, u.${q('RecordUUID')}, u.${q('RecordKey')}, u.${q('PrincipalType')}, u.${q('PrincipalID')}, ` +
        `u.${q('SourceKind')}, u.${q('SourceEntityID')}, u.${q('SourceRecordKey')}`
    );
}

/** Converts a validated {@link ValidatedHierarchyClosureConfig} to {@link DeclarativeHierarchyClosureSpec}. */
export function BuildDeclarativeHierarchySpec(
    config: ValidatedHierarchyClosureConfig,
    platform: 'sqlserver' | 'postgresql'
): DeclarativeHierarchyClosureSpec {
    if (!IsValidUUID(config.Entity.ID)) {
        throw new Error(`Invalid Entity.ID '${String(config.Entity.ID)}' for hierarchy entity '${config.Entity.Name}'.`);
    }
    return {
        SourceName: `${config.Entity.Name} (${config.ParentField.Name}) -> RecordHierarchyClosure [${config.Scope}]`,
        EntityID: config.Entity.ID,
        EntityName: config.Entity.Name,
        SchemaName: ValidateSqlIdentifierOrThrow(config.Entity.SchemaName, 'Entity.SchemaName'),
        TableName: ValidateSqlIdentifierOrThrow(config.Entity.BaseTable, 'Entity.BaseTable'),
        PrimaryKeyColumn: ValidateSqlIdentifierOrThrow(config.PrimaryKeyField.Name, 'PrimaryKeyField.Name'),
        ParentColumn: ValidateSqlIdentifierOrThrow(config.ParentField.Name, 'ParentField.Name'),
        InheritanceScope: config.Scope,
        MaxClosureDepth: config.MaxClosureDepth,
        EffectiveParentConditionSql: CompileClosureInheritancePredicateSql(config, platform, 'c'),
    };
}

/** Builds a read-only drift comparison query (expected vs actual + counts + checksum) for a Core grant source. */
export function BuildCoreGrantDriftCheckQuery(
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string,
    spec: CoreGrantSourceSpec,
    targetEntityIdFilter: string | null,
    entityIdsByName?: ReadonlyMap<string, string>,
    options?: DriftCheckQueryOptions
): GrantDriftSqlStatement {
    const parts = BuildCoreGrantDriftCheckQueryParts(
        platform,
        coreSchema,
        spec,
        targetEntityIdFilter,
        entityIdsByName,
        options
    );
    return { Sql: parts.Sql, Parameters: parts.Parameters };
}

/** Builds structured CTE + metric projection parts for a Core grant drift check (used by both direct queries and DB drift helpers). */
export function BuildCoreGrantDriftCheckQueryParts(
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string,
    spec: CoreGrantSourceSpec,
    targetEntityIdFilter: string | null,
    entityIdsByName?: ReadonlyMap<string, string>,
    options?: DriftCheckQueryOptions
): DriftCheckQueryParts {
    const collector = new SqlParameterCollector(platform, Boolean(options?.InlineLiterals));
    const effectiveTargetFilter = spec.FixedTargetEntityID ? null : targetEntityIdFilter;
    const targetParamRaw = effectiveTargetFilter ? collector.Bind(effectiveTargetFilter) : null;
    const expectedSql = BuildExpectedCoreGrantSelectSql(platform, coreSchema, spec, targetParamRaw, entityIdsByName);
    const actualTargetFilter = spec.FixedTargetEntityID ?? effectiveTargetFilter;
    const actualTargetParamRaw = spec.FixedTargetEntityID
        ? collector.Bind(spec.FixedTargetEntityID)
        : targetParamRaw;
    return buildGrantDriftQueryWithCollector(
        platform,
        coreSchema,
        spec.SourceEntityID,
        spec.SourceKind,
        expectedSql,
        actualTargetFilter,
        actualTargetParamRaw,
        collector
    );
}

/** Builds a read-only drift comparison query from an arbitrary validated {@link DeclarativeGrantSourceSpec}. */
export function BuildDeclarativeGrantDriftCheckQuery(
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string,
    spec: DeclarativeGrantSourceSpec,
    targetEntityIdFilter: string | null,
    options?: DriftCheckQueryOptions
): GrantDriftSqlStatement {
    const parts = BuildDeclarativeGrantDriftCheckQueryParts(platform, coreSchema, spec, targetEntityIdFilter, options);
    return { Sql: parts.Sql, Parameters: parts.Parameters };
}

/** Builds structured CTE + metric projection parts for a declarative grant drift check. */
export function BuildDeclarativeGrantDriftCheckQueryParts(
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string,
    spec: DeclarativeGrantSourceSpec,
    targetEntityIdFilter: string | null,
    options?: DriftCheckQueryOptions
): DriftCheckQueryParts {
    const collector = new SqlParameterCollector(platform, Boolean(options?.InlineLiterals));
    const effectiveTargetFilter = targetEntityIdFilter ?? spec.FixedTargetEntityID;
    const targetParamRaw = effectiveTargetFilter ? collector.Bind(effectiveTargetFilter) : null;
    const wrappedExpected = targetParamRaw
        ? `SELECT * FROM (${spec.ExpectedSelectSql}) AS decl WHERE decl.${qi(GetDialect(platform), 'EntityID')} = ${pgUuidExpr(platform, targetParamRaw)}`
        : spec.ExpectedSelectSql;
    return buildGrantDriftQueryWithCollector(
        platform,
        coreSchema,
        spec.SourceEntityID,
        spec.SourceKind,
        wrappedExpected,
        effectiveTargetFilter,
        targetParamRaw,
        collector
    );
}

function buildGrantDriftQueryWithCollector(
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string,
    sourceEntityID: string,
    sourceKind: MJRecordAccessGrantEntity['SourceKind'],
    expectedSql: string,
    effectiveTargetFilter: string | null,
    targetParamRaw: string | null,
    collector: SqlParameterCollector
): DriftCheckQueryParts {
    const dialect = GetDialect(platform);
    const q = (col: string): string => qi(dialect, col);
    const targetParam = targetParamRaw ? pgUuidExpr(platform, targetParamRaw) : null;
    const ragTbl = qSchema(dialect, coreSchema, 'RecordAccessGrant');
    const srcEntityParam = pgUuidExpr(platform, collector.Bind(sourceEntityID));
    const srcKindParam = pgVarcharExpr(platform, collector.Bind(sourceKind), 30);
    const actualTargetFilter = effectiveTargetFilter && targetParam ? ` AND ${q('EntityID')} = ${targetParam}` : '';
    const actualSql =
        `SELECT ${q('EntityID')}, ${q('RecordUUID')}, ${q('RecordKey')}, ${q('PrincipalType')}, ${q('PrincipalID')}, ` +
        `${q('CanRead')}, ${q('CanUpdate')}, ${q('CanDelete')}, ${q('CanShare')}, ${q('MaxVisibilityTier')}, ` +
        `${q('InheritUpHierarchy')}, ${q('PropagatesToLinked')}, ${q('SourceKind')}, ${q('SourceEntityID')}, ${q('SourceRecordKey')}, ${q('ExpiresAt')} ` +
        `FROM ${ragTbl} WHERE ${q('SourceEntityID')} = ${srcEntityParam} AND ${q('SourceKind')} = ${srcKindParam}${actualTargetFilter}`;
    const joinCond = buildGrantProvenanceJoinPredicates(dialect, platform, 'a', 'e');
    const diffPred = buildGrantValueDiffPredicate(dialect, 'a', 'e');

    const eNonNull = `e.${q('EntityID')} IS NOT NULL`;
    const aNonNull = `a.${q('EntityID')} IS NOT NULL`;
    const countCast = (expr: string): string => (isPg(platform) ? `(${expr})::bigint` : `CAST(${expr} AS BIGINT)`);
    const zeroBigInt = isPg(platform) ? '0::bigint' : 'CAST(0 AS BIGINT)';

    const cteSql = `WITH expected AS (${expectedSql}), actual AS (${actualSql})`;
    const selectCols =
        `COALESCE(SUM(CASE WHEN ${eNonNull} THEN 1 ELSE 0 END), 0) AS ${q('ExpectedCount')}, ` +
        `COALESCE(SUM(CASE WHEN ${aNonNull} THEN 1 ELSE 0 END), 0) AS ${q('ActualCount')}, ` +
        `COALESCE(SUM(CASE WHEN ${eNonNull} AND a.${q('EntityID')} IS NULL THEN 1 ELSE 0 END), 0) AS ${q('MissingCount')}, ` +
        `COALESCE(SUM(CASE WHEN ${aNonNull} AND e.${q('EntityID')} IS NULL THEN 1 ELSE 0 END), 0) AS ${q('OrphanedCount')}, ` +
        `COALESCE(SUM(CASE WHEN ${aNonNull} AND ${eNonNull} AND ${diffPred} THEN 1 ELSE 0 END), 0) AS ${q('StaleCount')}, ` +
        `${buildGrantChecksumAggregateExpr(dialect, platform, 'e', eNonNull)} AS ${q('ExpectedChecksum')}, ` +
        `${buildGrantChecksumAggregateExpr(dialect, platform, 'a', aNonNull)} AS ${q('ActualChecksum')}`;
    const metricsSelectExprsSql =
        `${countCast(`COALESCE(SUM(CASE WHEN ${eNonNull} THEN 1 ELSE 0 END), 0)`)}, ` +
        `${countCast(`COALESCE(SUM(CASE WHEN ${aNonNull} THEN 1 ELSE 0 END), 0)`)}, ` +
        `${countCast(`COALESCE(SUM(CASE WHEN ${eNonNull} AND a.${q('EntityID')} IS NULL THEN 1 ELSE 0 END), 0)`)}, ` +
        `${countCast(`COALESCE(SUM(CASE WHEN ${aNonNull} AND e.${q('EntityID')} IS NULL THEN 1 ELSE 0 END), 0)`)}, ` +
        `${countCast(`COALESCE(SUM(CASE WHEN ${aNonNull} AND ${eNonNull} AND ${diffPred} THEN 1 ELSE 0 END), 0)`)}, ` +
        `${buildGrantChecksumAggregateExpr(dialect, platform, 'e', eNonNull)}, ` +
        `${buildGrantChecksumAggregateExpr(dialect, platform, 'a', aNonNull)}, ` +
        `${zeroBigInt}`;
    const fromSql = `FROM expected AS e FULL OUTER JOIN actual AS a ON ${joinCond}`;

    // Single FULL OUTER JOIN scan avoids expanding complex inline RLS TVFs (e.g. Artifact / ArtifactPermission)
    // multiple times per drift query, staying well below SQL Server's Error 8623 query-plan budget.
    const sql = `${cteSql} SELECT ${selectCols} ${fromSql}`;
    return {
        Sql: sql,
        Parameters: collector.Parameters,
        CteSql: cteSql,
        MetricsSelectExprsSql: metricsSelectExprsSql,
        FromSql: fromSql,
    };
}

/** Builds the three transactional reconciliation statements (`DELETE` orphans, `UPDATE` stale, `INSERT` missing) for a Core grant source. */
export function BuildCoreGrantReconcileStatements(
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string,
    spec: CoreGrantSourceSpec,
    targetEntityIdFilter: string | null,
    entityIdsByName?: ReadonlyMap<string, string>
): { DeleteOrphans: GrantDriftSqlStatement; UpdateStale: GrantDriftSqlStatement; InsertMissing: GrantDriftSqlStatement } {
    const effectiveTargetFilter = spec.FixedTargetEntityID ? null : targetEntityIdFilter;
    return buildGrantReconcileStatementsGeneric(
        platform,
        coreSchema,
        spec.SourceEntityID,
        spec.SourceKind,
        effectiveTargetFilter,
        (targetParamRaw) => BuildExpectedCoreGrantSelectSql(platform, coreSchema, spec, targetParamRaw, entityIdsByName),
        spec.FixedTargetEntityID
    );
}

/** Builds transactional reconciliation statements (`DELETE` orphans, `UPDATE` stale, `INSERT` missing) for a declarative grant source. */
export function BuildDeclarativeGrantReconcileStatements(
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string,
    spec: DeclarativeGrantSourceSpec,
    targetEntityIdFilter: string | null
): { DeleteOrphans: GrantDriftSqlStatement; UpdateStale: GrantDriftSqlStatement; InsertMissing: GrantDriftSqlStatement } {
    const dialect = GetDialect(platform);
    const effectiveTargetFilter = targetEntityIdFilter ?? spec.FixedTargetEntityID;
    return buildGrantReconcileStatementsGeneric(
        platform,
        coreSchema,
        spec.SourceEntityID,
        spec.SourceKind,
        effectiveTargetFilter,
        (targetParamRaw) =>
            targetParamRaw
                ? `SELECT * FROM (${spec.ExpectedSelectSql}) AS decl WHERE decl.${qi(dialect, 'EntityID')} = ${pgUuidExpr(platform, targetParamRaw)}`
                : spec.ExpectedSelectSql
    );
}

function buildGrantReconcileStatementsGeneric(
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string,
    sourceEntityID: string,
    sourceKind: MJRecordAccessGrantEntity['SourceKind'],
    effectiveTargetFilter: string | null,
    expectedSqlBuilder: (targetParamRaw: string | null) => string,
    fixedActualTargetEntityId: string | null = null
): { DeleteOrphans: GrantDriftSqlStatement; UpdateStale: GrantDriftSqlStatement; InsertMissing: GrantDriftSqlStatement } {
    const dialect = GetDialect(platform);
    const q = (col: string): string => qi(dialect, col);
    const ragTbl = qSchema(dialect, coreSchema, 'RecordAccessGrant');
    const joinCond = buildGrantProvenanceJoinPredicates(dialect, platform, 'a', 'e');
    const diffPred = buildGrantValueDiffPredicate(dialect, 'a', 'e');

    const makeDeleteOrphans = (): GrantDriftSqlStatement => {
        const collector = new SqlParameterCollector(platform);
        const targetParamRaw = effectiveTargetFilter ? collector.Bind(effectiveTargetFilter) : null;
        const expectedSql = expectedSqlBuilder(targetParamRaw);
        const actualTargetParam = fixedActualTargetEntityId
            ? pgUuidExpr(platform, collector.Bind(fixedActualTargetEntityId))
            : targetParamRaw
              ? pgUuidExpr(platform, targetParamRaw)
              : null;
        const srcEntityParam = pgUuidExpr(platform, collector.Bind(sourceEntityID));
        const srcKindParam = pgVarcharExpr(platform, collector.Bind(sourceKind), 30);
        const actualFilter = actualTargetParam ? ` AND a.${q('EntityID')} = ${actualTargetParam}` : '';
        const sql = isPg(platform)
            ? `WITH expected AS (${expectedSql}) ` +
              `DELETE FROM ${ragTbl} AS a ` +
              `WHERE a.${q('SourceEntityID')} = ${srcEntityParam} AND a.${q('SourceKind')} = ${srcKindParam}${actualFilter} ` +
              `AND NOT EXISTS (SELECT 1 FROM expected AS e WHERE ${joinCond}) RETURNING a.${q('ID')}`
            : `WITH expected AS (${expectedSql}) ` +
              `DELETE a OUTPUT deleted.${q('ID')} FROM ${ragTbl} AS a ` +
              `WHERE a.${q('SourceEntityID')} = ${srcEntityParam} AND a.${q('SourceKind')} = ${srcKindParam}${actualFilter} ` +
              `AND NOT EXISTS (SELECT 1 FROM expected AS e WHERE ${joinCond})`;
        return { Sql: sql, Parameters: collector.Parameters };
    };

    const makeUpdateStale = (): GrantDriftSqlStatement => {
        const collector = new SqlParameterCollector(platform);
        const targetParamRaw = effectiveTargetFilter ? collector.Bind(effectiveTargetFilter) : null;
        const expectedSql = expectedSqlBuilder(targetParamRaw);
        const actualTargetParam = fixedActualTargetEntityId
            ? pgUuidExpr(platform, collector.Bind(fixedActualTargetEntityId))
            : targetParamRaw
              ? pgUuidExpr(platform, targetParamRaw)
              : null;
        const srcEntityParam = pgUuidExpr(platform, collector.Bind(sourceEntityID));
        const srcKindParam = pgVarcharExpr(platform, collector.Bind(sourceKind), 30);
        const actualFilter = actualTargetParam ? ` AND a.${q('EntityID')} = ${actualTargetParam}` : '';
        const setBody =
            `${q('RecordUUID')} = e.${q('RecordUUID')}, ` +
            `${q('CanRead')} = e.${q('CanRead')}, ` +
            `${q('CanUpdate')} = e.${q('CanUpdate')}, ` +
            `${q('CanDelete')} = e.${q('CanDelete')}, ` +
            `${q('CanShare')} = e.${q('CanShare')}, ` +
            `${q('MaxVisibilityTier')} = e.${q('MaxVisibilityTier')}, ` +
            `${q('InheritUpHierarchy')} = e.${q('InheritUpHierarchy')}, ` +
            `${q('PropagatesToLinked')} = e.${q('PropagatesToLinked')}, ` +
            `${q('ExpiresAt')} = e.${q('ExpiresAt')}`;
        const sql = isPg(platform)
            ? `WITH expected AS (${expectedSql}) ` +
              `UPDATE ${ragTbl} AS a SET ${setBody} ` +
              `FROM expected AS e ` +
              `WHERE a.${q('SourceEntityID')} = ${srcEntityParam} AND a.${q('SourceKind')} = ${srcKindParam}${actualFilter} ` +
              `AND ${joinCond} AND ${diffPred} RETURNING a.${q('ID')}`
            : `WITH expected AS (${expectedSql}) ` +
              `UPDATE a SET ${setBody} OUTPUT inserted.${q('ID')} ` +
              `FROM ${ragTbl} AS a INNER JOIN expected AS e ON ${joinCond} ` +
              `WHERE a.${q('SourceEntityID')} = ${srcEntityParam} AND a.${q('SourceKind')} = ${srcKindParam}${actualFilter} ` +
              `AND ${diffPred}`;
        return { Sql: sql, Parameters: collector.Parameters };
    };

    const makeInsertMissing = (): GrantDriftSqlStatement => {
        const collector = new SqlParameterCollector(platform);
        const targetParamRaw = effectiveTargetFilter ? collector.Bind(effectiveTargetFilter) : null;
        const expectedSql = expectedSqlBuilder(targetParamRaw);
        const actualTargetParam = fixedActualTargetEntityId
            ? pgUuidExpr(platform, collector.Bind(fixedActualTargetEntityId))
            : targetParamRaw
              ? pgUuidExpr(platform, targetParamRaw)
              : null;
        const srcEntityParam = pgUuidExpr(platform, collector.Bind(sourceEntityID));
        const srcKindParam = pgVarcharExpr(platform, collector.Bind(sourceKind), 30);
        const actualFilter = actualTargetParam ? ` AND a.${q('EntityID')} = ${actualTargetParam}` : '';
        const cols =
            `${q('EntityID')}, ${q('RecordUUID')}, ${q('RecordKey')}, ${q('PrincipalType')}, ${q('PrincipalID')}, ` +
            `${q('CanRead')}, ${q('CanUpdate')}, ${q('CanDelete')}, ${q('CanShare')}, ${q('MaxVisibilityTier')}, ` +
            `${q('InheritUpHierarchy')}, ${q('PropagatesToLinked')}, ${q('SourceKind')}, ${q('SourceEntityID')}, ${q('SourceRecordKey')}, ${q('ExpiresAt')}`;
        const selectCols =
            `e.${q('EntityID')}, e.${q('RecordUUID')}, e.${q('RecordKey')}, e.${q('PrincipalType')}, e.${q('PrincipalID')}, ` +
            `e.${q('CanRead')}, e.${q('CanUpdate')}, e.${q('CanDelete')}, e.${q('CanShare')}, e.${q('MaxVisibilityTier')}, ` +
            `e.${q('InheritUpHierarchy')}, e.${q('PropagatesToLinked')}, e.${q('SourceKind')}, e.${q('SourceEntityID')}, e.${q('SourceRecordKey')}, e.${q('ExpiresAt')}`;
        const notExistsClause =
            `WHERE NOT EXISTS (SELECT 1 FROM ${ragTbl} AS a WHERE a.${q('SourceEntityID')} = ${srcEntityParam} AND a.${q('SourceKind')} = ${srcKindParam}${actualFilter} AND ${joinCond})`;
        const sql = isPg(platform)
            ? `WITH expected AS (${expectedSql}) INSERT INTO ${ragTbl} (${cols}) SELECT ${selectCols} FROM expected AS e ${notExistsClause} RETURNING ${q('ID')}`
            : `WITH expected AS (${expectedSql}) INSERT INTO ${ragTbl} (${cols}) OUTPUT inserted.${q('ID')} SELECT ${selectCols} FROM expected AS e ${notExistsClause}`;
        return { Sql: sql, Parameters: collector.Parameters };
    };

    return {
        DeleteOrphans: makeDeleteOrphans(),
        UpdateStale: makeUpdateStale(),
        InsertMissing: makeInsertMissing(),
    };
}

/** Builds the recursive CTE deriving expected closure edges or unfiltered physical cycles/depth violations. */
function buildExpectedClosureWalkCte(
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string,
    spec: DeclarativeHierarchyClosureSpec,
    options?: {
        readonly cteName?: string;
        readonly includeInheritanceCondition?: boolean;
        readonly omitWithKeyword?: boolean;
    }
): string {
    const dialect = GetDialect(platform);
    const q = (col: string): string => qi(dialect, col);
    const schemaName = ValidateSqlIdentifierOrThrow(spec.SchemaName?.trim() || coreSchema, 'HierarchySpec.SchemaName');
    const tableName = ValidateSqlIdentifierOrThrow(spec.TableName, 'HierarchySpec.TableName');
    const pkCol = ValidateSqlIdentifierOrThrow(spec.PrimaryKeyColumn?.trim() || 'ID', 'HierarchySpec.PrimaryKeyColumn');
    const parentCol = ValidateSqlIdentifierOrThrow(spec.ParentColumn, 'HierarchySpec.ParentColumn');
    const cteName = options?.cteName ?? 'closure_walk';
    const includeCondition = options?.includeInheritanceCondition ?? true;
    const maxDepth = spec.MaxClosureDepth ?? RECORD_HIERARCHY_MAX_CLOSURE_DEPTH;
    const overflowDepth = maxDepth + 1;
    const tbl = qSchema(dialect, schemaName, tableName);
    const recWord = options?.omitWithKeyword ? '' : isPg(platform) ? 'WITH RECURSIVE ' : 'WITH ';
    const keyExpr = (col: string): string => lowerUuidExpr(platform, col);
    const baseFilter = spec.BaseJoinFilterSqlByPlatform?.[platform];
    const effectiveCond = spec.EffectiveParentConditionSql ?? spec.EffectiveParentConditionSqlByPlatform?.[platform];
    const joinConds: string[] = [];
    if (baseFilter) {
        joinConds.push(`(${baseFilter})`);
    }
    if (includeCondition && effectiveCond) {
        joinConds.push(`(${effectiveCond})`);
    }
    const condJoinSuffix = joinConds.length > 0 ? ` AND ${joinConds.join(' AND ')}` : '';
    const selfCycleFilter = spec.SelfCycleConditionSqlByPlatform?.[platform];
    const selfCycleExpr = selfCycleFilter
        ? `CASE WHEN t.${q(parentCol)} = t.${q(pkCol)} AND (${selfCycleFilter}) THEN 1 ELSE 0 END`
        : `CASE WHEN t.${q(parentCol)} = t.${q(pkCol)} THEN 1 ELSE 0 END`;
    return (
        `${recWord}${cteName} AS (` +
        `SELECT t.${q(pkCol)} AS ${q('AncestorUUID')}, t.${q(pkCol)} AS ${q('DescendantUUID')}, ` +
        `${keyExpr(`t.${q(pkCol)}`)} AS ${q('AncestorKey')}, ${keyExpr(`t.${q(pkCol)}`)} AS ${q('DescendantKey')}, ` +
        `0 AS ${q('Depth')}, ` +
        `${selfCycleExpr} AS ${q('IsCycle')} ` +
        `FROM ${tbl} AS t ` +
        `UNION ALL ` +
        `SELECT w.${q('AncestorUUID')}, c.${q(pkCol)} AS ${q('DescendantUUID')}, ` +
        `w.${q('AncestorKey')}, ${keyExpr(`c.${q(pkCol)}`)} AS ${q('DescendantKey')}, ` +
        `w.${q('Depth')} + 1 AS ${q('Depth')}, ` +
        `CASE WHEN c.${q(pkCol)} = w.${q('AncestorUUID')} THEN 1 ELSE 0 END AS ${q('IsCycle')} ` +
        `FROM ${cteName} AS w ` +
        `INNER JOIN ${tbl} AS c ON c.${q(parentCol)} = w.${q('DescendantUUID')}${condJoinSuffix} ` +
        `WHERE w.${q('Depth')} < ${overflowDepth} AND w.${q('IsCycle')} = 0` +
        `)`
    );
}

function buildHierarchyChecksumAggregateExpr(
    dialect: SQLDialect,
    platform: 'sqlserver' | 'postgresql',
    rowAlias: string,
    includeConditionSql: string
): string {
    const q = (col: string): string => qi(dialect, col);
    const col = (name: string): string => `${rowAlias}.${q(name)}`;
    if (isPg(platform)) {
        const concatExpr = `concat_ws('|', ${col('AncestorKey')}, ${col('DescendantKey')}, ${col('Depth')}::text)`;
        return `COALESCE(BIT_XOR(CASE WHEN ${includeConditionSql} THEN ('x' || substr(md5(${concatExpr}), 1, 16))::bit(64)::bigint END), 0)::text`;
    }
    return `CAST(ISNULL(CHECKSUM_AGG(CASE WHEN ${includeConditionSql} THEN CHECKSUM(${col('AncestorKey')}, ${col('DescendantKey')}, ${col('Depth')}) END), 0) AS NVARCHAR(32))`;
}

/** Builds a read-only drift comparison query for a Core or declarative hierarchy closure. */
export function BuildCoreHierarchyDriftCheckQuery(
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string,
    spec: DeclarativeHierarchyClosureSpec,
    options?: DriftCheckQueryOptions
): GrantDriftSqlStatement {
    const parts = BuildCoreHierarchyDriftCheckQueryParts(platform, coreSchema, spec, options);
    return { Sql: parts.Sql, Parameters: parts.Parameters };
}

/** Builds structured CTE + metric projection parts for a Core or declarative hierarchy drift check. */
export function BuildCoreHierarchyDriftCheckQueryParts(
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string,
    spec: DeclarativeHierarchyClosureSpec,
    options?: DriftCheckQueryOptions
): DriftCheckQueryParts {
    if (!IsValidUUID(spec.EntityID)) {
        throw new Error(`Invalid EntityID '${String(spec.EntityID)}' in BuildCoreHierarchyDriftCheckQuery.`);
    }
    const dialect = GetDialect(platform);
    const q = (col: string): string => qi(dialect, col);
    const rhcTbl = qSchema(dialect, coreSchema, 'RecordHierarchyClosure');
    const collector = new SqlParameterCollector(platform, Boolean(options?.InlineLiterals));
    const entityParam = pgUuidExpr(platform, collector.Bind(spec.EntityID));
    const scopeParam = pgVarcharExpr(platform, collector.Bind(spec.InheritanceScope), 30);
    const hasCondition = Boolean(spec.EffectiveParentConditionSql || spec.EffectiveParentConditionSqlByPlatform?.[platform]);
    const cteClause = hasCondition
        ? `${buildExpectedClosureWalkCte(platform, coreSchema, spec, {
              cteName: 'phys_closure_walk',
              includeInheritanceCondition: false,
          })}, ${buildExpectedClosureWalkCte(platform, coreSchema, spec, {
              cteName: 'closure_walk',
              includeInheritanceCondition: true,
              omitWithKeyword: true,
          })}`
        : buildExpectedClosureWalkCte(platform, coreSchema, spec);
    const maxDepth = spec.MaxClosureDepth ?? RECORD_HIERARCHY_MAX_CLOSURE_DEPTH;
    const actualSql =
        `SELECT ${q('AncestorUUID')}, ${q('DescendantUUID')}, ${q('AncestorKey')}, ${q('DescendantKey')}, ${q('Depth')} ` +
        `FROM ${rhcTbl} WHERE ${q('EntityID')} = ${entityParam} AND ${q('InheritanceScope')} = ${scopeParam}`;
    const edgeEq = `a.${q('AncestorKey')} = e.${q('AncestorKey')} AND a.${q('DescendantKey')} = e.${q('DescendantKey')}`;
    const diffPred = `a.${q('Depth')} <> e.${q('Depth')}`;

    const aNonNull = `a.${q('AncestorKey')} IS NOT NULL`;
    const eJoinValid = hasCondition
        ? `e.${q('AncestorKey')} IS NOT NULL`
        : `e.${q('IsCycle')} = 0 AND e.${q('Depth')} <= ${maxDepth}`;
    const joinClause = hasCondition ? edgeEq : `${eJoinValid} AND ${edgeEq}`;
    const expectedFromPrefix = hasCondition
        ? `expected AS (SELECT ${q('AncestorUUID')}, ${q('DescendantUUID')}, ${q('AncestorKey')}, ${q('DescendantKey')}, ${q('Depth')} FROM closure_walk WHERE ${q('IsCycle')} = 0 AND ${q('Depth')} <= ${maxDepth}), `
        : '';
    const expectedSource = hasCondition ? 'expected' : 'closure_walk';
    const violationSelect = hasCondition
        ? `(SELECT COUNT(*) FROM phys_closure_walk WHERE ${q('IsCycle')} = 1 OR ${q('Depth')} > ${maxDepth})`
        : `COALESCE(SUM(CASE WHEN e.${q('IsCycle')} = 1 OR e.${q('Depth')} > ${maxDepth} THEN 1 ELSE 0 END), 0)`;

    const expectedChecksum = buildHierarchyChecksumAggregateExpr(dialect, platform, 'e', eJoinValid);
    const actualChecksum = buildHierarchyChecksumAggregateExpr(dialect, platform, 'a', aNonNull);
    const countCast = (expr: string): string => (isPg(platform) ? `(${expr})::bigint` : `CAST(${expr} AS BIGINT)`);

    const cteSql = `${cteClause}, ${expectedFromPrefix}actual AS (${actualSql})`;
    const selectCols =
        `${violationSelect} AS ${q('ViolationCount')}, ` +
        `COALESCE(SUM(CASE WHEN ${eJoinValid} THEN 1 ELSE 0 END), 0) AS ${q('ExpectedCount')}, ` +
        `COALESCE(SUM(CASE WHEN ${aNonNull} THEN 1 ELSE 0 END), 0) AS ${q('ActualCount')}, ` +
        `COALESCE(SUM(CASE WHEN ${eJoinValid} AND a.${q('AncestorKey')} IS NULL THEN 1 ELSE 0 END), 0) AS ${q('MissingCount')}, ` +
        `COALESCE(SUM(CASE WHEN ${aNonNull} AND e.${q('AncestorKey')} IS NULL THEN 1 ELSE 0 END), 0) AS ${q('OrphanedCount')}, ` +
        `COALESCE(SUM(CASE WHEN ${aNonNull} AND e.${q('AncestorKey')} IS NOT NULL AND ${diffPred} THEN 1 ELSE 0 END), 0) AS ${q('StaleCount')}, ` +
        `${expectedChecksum} AS ${q('ExpectedChecksum')}, ` +
        `${actualChecksum} AS ${q('ActualChecksum')}`;
    const metricsSelectExprsSql =
        `${countCast(`COALESCE(SUM(CASE WHEN ${eJoinValid} THEN 1 ELSE 0 END), 0)`)}, ` +
        `${countCast(`COALESCE(SUM(CASE WHEN ${aNonNull} THEN 1 ELSE 0 END), 0)`)}, ` +
        `${countCast(`COALESCE(SUM(CASE WHEN ${eJoinValid} AND a.${q('AncestorKey')} IS NULL THEN 1 ELSE 0 END), 0)`)}, ` +
        `${countCast(`COALESCE(SUM(CASE WHEN ${aNonNull} AND e.${q('AncestorKey')} IS NULL THEN 1 ELSE 0 END), 0)`)}, ` +
        `${countCast(`COALESCE(SUM(CASE WHEN ${aNonNull} AND e.${q('AncestorKey')} IS NOT NULL AND ${diffPred} THEN 1 ELSE 0 END), 0)`)}, ` +
        `${expectedChecksum}, ` +
        `${actualChecksum}, ` +
        `${countCast(violationSelect)}`;
    const fromSql = `FROM ${expectedSource} AS e FULL OUTER JOIN actual AS a ON ${joinClause}`;

    // Single FULL OUTER JOIN scan (and inline ViolationCount when unfiltered) keeps recursive CTEs
    // under SQL Server Error 8623 resource limits even on tables with deep RLS predicates like Artifact.
    const sql = `${cteSql} SELECT ${selectCols} ${fromSql}`;
    return {
        Sql: sql,
        Parameters: collector.Parameters,
        CteSql: cteSql,
        MetricsSelectExprsSql: metricsSelectExprsSql,
        FromSql: fromSql,
    };
}

/** Builds transactional statements validating and repairing Core or declarative hierarchy closure rows under an advisory lock. */
export function BuildCoreHierarchyReconcileStatements(
    platform: 'sqlserver' | 'postgresql',
    coreSchema: string,
    spec: DeclarativeHierarchyClosureSpec
): {
    AcquireSourceTableLock: GrantDriftSqlStatement;
    AcquireLock: GrantDriftSqlStatement;
    CheckViolations: GrantDriftSqlStatement;
    DeleteOrphansAndStale: GrantDriftSqlStatement;
    InsertMissing: GrantDriftSqlStatement;
} {
    if (!IsValidUUID(spec.EntityID)) {
        throw new Error(`Invalid EntityID '${String(spec.EntityID)}' in BuildCoreHierarchyReconcileStatements.`);
    }
    const dialect = GetDialect(platform);
    const q = (col: string): string => qi(dialect, col);
    const schemaName = ValidateSqlIdentifierOrThrow(spec.SchemaName?.trim() || coreSchema, 'HierarchySpec.SchemaName');
    const tableName = ValidateSqlIdentifierOrThrow(spec.TableName, 'HierarchySpec.TableName');
    const sourceTbl = qSchema(dialect, schemaName, tableName);
    const rhcTbl = qSchema(dialect, coreSchema, 'RecordHierarchyClosure');
    const physicalWalkCte = buildExpectedClosureWalkCte(platform, coreSchema, spec, {
        includeInheritanceCondition: false,
    });
    const walkCte = buildExpectedClosureWalkCte(platform, coreSchema, spec, {
        includeInheritanceCondition: true,
    });
    const maxDepth = spec.MaxClosureDepth ?? RECORD_HIERARCHY_MAX_CLOSURE_DEPTH;

    // Lock SourceTable before acquiring MJ_RHC advisory/applock to match trigger lock acquisition order (SourceTable -> MJ_RHC)
    // and prevent AB/BA deadlocks or TOCTOU mutations between CheckViolations and closure writes.
    // Keep PostgreSQL keywords lowercase so AutoQuotePostgreSQLIdentifiers preserves them bare without quoting LOCK/SHARE/MODE.
    const acquireSourceTableLock = (): GrantDriftSqlStatement => {
        const sql = isPg(platform)
            ? `lock table ${sourceTbl} in share mode`
            : `SELECT TOP 0 NULL FROM ${sourceTbl} WITH (TABLOCK, HOLDLOCK)`;
        return { Sql: sql, Parameters: [] };
    };

    const checkViolations = (): GrantDriftSqlStatement => {
        const sql =
            `${physicalWalkCte} SELECT COUNT(*) AS ${q('ViolationCount')} FROM closure_walk ` +
            `WHERE ${q('IsCycle')} = 1 OR ${q('Depth')} > ${maxDepth}`;
        return { Sql: sql, Parameters: [] };
    };

    const acquireLock = (): GrantDriftSqlStatement => {
        const collector = new SqlParameterCollector(platform);
        const resourceKey = `MJ_RHC:${spec.EntityID}:${spec.InheritanceScope}`;
        if (isPg(platform)) {
            const k1 = collector.Bind('MJ_RHC');
            const k2 = collector.Bind(`${spec.EntityID.toLowerCase()}:${spec.InheritanceScope}`);
            return {
                Sql: `SELECT pg_advisory_xact_lock(hashtext(${k1}::text), hashtext(${k2}::text))`,
                Parameters: collector.Parameters,
            };
        }
        const lockKey = collector.Bind(resourceKey);
        return {
            Sql: `EXEC sp_getapplock @Resource = ${lockKey}, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 30000`,
            Parameters: collector.Parameters,
        };
    };

    const deleteOrphansAndStale = (): GrantDriftSqlStatement => {
        const collector = new SqlParameterCollector(platform);
        const entityParam = pgUuidExpr(platform, collector.Bind(spec.EntityID));
        const scopeParam = pgVarcharExpr(platform, collector.Bind(spec.InheritanceScope), 30);
        const validMatch =
            `e.${q('AncestorKey')} = a.${q('AncestorKey')} AND e.${q('DescendantKey')} = a.${q('DescendantKey')} AND e.${q('Depth')} = a.${q('Depth')}`;
        const sql = isPg(platform)
            ? `${walkCte} DELETE FROM ${rhcTbl} AS a ` +
              `WHERE a.${q('EntityID')} = ${entityParam} AND a.${q('InheritanceScope')} = ${scopeParam} ` +
              `AND NOT EXISTS (SELECT 1 FROM closure_walk AS e WHERE e.${q('IsCycle')} = 0 AND e.${q('Depth')} <= ${maxDepth} AND ${validMatch}) ` +
              `RETURNING a.${q('ID')}`
            : `DECLARE @__mj_rhc_del TABLE (${q('ID')} UNIQUEIDENTIFIER); ` +
              `${walkCte} DELETE a OUTPUT deleted.${q('ID')} INTO @__mj_rhc_del FROM ${rhcTbl} AS a ` +
              `WHERE a.${q('EntityID')} = ${entityParam} AND a.${q('InheritanceScope')} = ${scopeParam} ` +
              `AND NOT EXISTS (SELECT 1 FROM closure_walk AS e WHERE e.${q('IsCycle')} = 0 AND e.${q('Depth')} <= ${maxDepth} AND ${validMatch}); ` +
              `SELECT ${q('ID')} FROM @__mj_rhc_del`;
        return { Sql: sql, Parameters: collector.Parameters };
    };

    const insertMissing = (): GrantDriftSqlStatement => {
        const collector = new SqlParameterCollector(platform);
        const entityParam = pgUuidExpr(platform, collector.Bind(spec.EntityID));
        const scopeParam = pgVarcharExpr(platform, collector.Bind(spec.InheritanceScope), 30);
        const cols =
            `${q('EntityID')}, ${q('AncestorUUID')}, ${q('DescendantUUID')}, ${q('AncestorKey')}, ${q('DescendantKey')}, ${q('Depth')}, ${q('InheritanceScope')}`;
        const notExists =
            `NOT EXISTS (SELECT 1 FROM ${rhcTbl} AS a WHERE a.${q('EntityID')} = ${entityParam} AND a.${q('InheritanceScope')} = ${scopeParam} AND a.${q('AncestorKey')} = e.${q('AncestorKey')} AND a.${q('DescendantKey')} = e.${q('DescendantKey')})`;
        const selectVals =
            `${entityParam}, e.${q('AncestorUUID')}, e.${q('DescendantUUID')}, e.${q('AncestorKey')}, e.${q('DescendantKey')}, e.${q('Depth')}, ${scopeParam}`;
        const sql = isPg(platform)
            ? `${walkCte} INSERT INTO ${rhcTbl} (${cols}) SELECT ${selectVals} FROM closure_walk AS e WHERE e.${q('IsCycle')} = 0 AND e.${q('Depth')} <= ${maxDepth} AND ${notExists} RETURNING ${q('ID')}`
            : `DECLARE @__mj_rhc_ins TABLE (${q('ID')} UNIQUEIDENTIFIER); ` +
              `${walkCte} INSERT INTO ${rhcTbl} (${cols}) OUTPUT inserted.${q('ID')} INTO @__mj_rhc_ins SELECT ${selectVals} FROM closure_walk AS e WHERE e.${q('IsCycle')} = 0 AND e.${q('Depth')} <= ${maxDepth} AND ${notExists}; ` +
              `SELECT ${q('ID')} FROM @__mj_rhc_ins`;
        return { Sql: sql, Parameters: collector.Parameters };
    };

    return {
        AcquireSourceTableLock: acquireSourceTableLock(),
        AcquireLock: acquireLock(),
        CheckViolations: checkViolations(),
        DeleteOrphansAndStale: deleteOrphansAndStale(),
        InsertMissing: insertMissing(),
    };
}
