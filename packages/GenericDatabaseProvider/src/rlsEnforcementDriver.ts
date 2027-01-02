import { createHash } from 'node:crypto';
import {
    AssertEntityEligibleForRLSEnforcement,
    EntityInfo,
    EntityPermissionInfo,
    LogError,
    ParsePlatformVariants,
    ResolvePlatformVariant,
    RowLevelSecurityFilterInfo,
    type DatabasePlatform,
    type RLSEnforcementRolloutConfig,
} from '@memberjunction/core';
import { NormalizeUUID, UUIDsEqual, UUIDSet } from '@memberjunction/global';
import {
    ClassifyRowLevelSecurityFilterForPlatform,
    MostRestrictiveRLSLayer,
    OrderRLSIndexColumnsBySelectivity,
    RewriteFilterForNativeEnforcement,
    RewriteOuterQualifiedColumnsForRelation,
    RLS_FILTER_CLASSIFIER_VERSION,
    type IRowLevelSecurityEnforcementAnalysis,
    type IRowLevelSecurityPlatformClassification,
    type RLSFilterCatalog,
    type RLSFilterColumnValueKind,
    type RLSFilterEnforcementLayer,
    type RLSFilterEntitySchema,
    type RLSFilterKnownView,
    type RLSFilterParentTableSchema,
    type RLSFilterPlatform,
    type RLSFilterRequiredIndex,
} from '@memberjunction/sql-parser';

/**
 * Default database role name whose members bypass database-enforced RLS policies
 * (used by CodeGen, migrations, and MetadataSync).
 */
export const DEFAULT_RLS_BYPASS_ROLE = 'mj_rls_bypass';

/**
 * Verified schema-bound (`WITH SCHEMABINDING` on SQL Server; pure base-table views with
 * `security_invoker = true, security_barrier = true` on PostgreSQL) core helper view
 * column contracts mapped to parser value kinds (`ColumnTypes`) so filters referencing
 * them classify cleanly as `Native`.
 */
export const DEFAULT_SCHEMA_BOUND_HELPER_VIEW_SPECS: Readonly<
    Record<string, Readonly<Record<string, RLSFilterColumnValueKind>>>
> = Object.freeze({
    vwuserheldauthorizations: Object.freeze({
        userid: 'uuid' as const,
        authorizationid: 'uuid' as const,
    }),
    vwusereffectiveprincipals: Object.freeze({
        userid: 'uuid' as const,
        principaltype: 'text' as const,
        principalid: 'uuid' as const,
        maxvisibilitytier: 'numeric' as const,
        viahierarchy: 'boolean' as const,
    }),
    usereffectiveprincipal: Object.freeze({
        userid: 'uuid' as const,
        principaltype: 'text' as const,
        principalid: 'uuid' as const,
        maxvisibilitytier: 'numeric' as const,
        viahierarchy: 'boolean' as const,
        expiresat: 'other' as const,
    }),
});

/**
 * Built-in core helper views and materialized RLS projection tables verified to be schema-bound
 * (`WITH SCHEMABINDING` on SQL Server; pure base-table objects on PostgreSQL) so RLS filters
 * referencing them classify as `Native`.
 */
export const DEFAULT_SCHEMA_BOUND_HELPER_VIEWS: readonly string[] = Object.freeze([
    'vwUserHeldAuthorizations',
    'vwUserEffectivePrincipals',
    'UserEffectivePrincipal',
]);

/**
 * Core infrastructure entities read by schema-bound / `SECURITY INVOKER` RLS helper views
 * (`vwUserHeldAuthorizations`, `vwUserEffectivePrincipals`) and declarative record-access
 * policies. Enabling user-row database RLS enforcement on any of these entities would cause
 * PostgreSQL `security_invoker = true` helper views to filter subordinate/policy rows under
 * caller identity, break SQL Server / PostgreSQL parity under rollout `Mode = 'all'`, or
 * induce infinite policy cycles. None of these entities may receive user-row DB RLS
 * enforcement under `'off'`, `'sensitive'`, `'all'`, or `EntityOverrides`.
 */
export const RLS_HELPER_VIEW_SOURCE_ENTITIES: ReadonlySet<string> = new Set([
    'MJ: Users',
    'MJ: User Roles',
    'MJ: Employees',
    'MJ: Principal Group Members',
    'MJ: Record Hierarchy Closures',
    'MJ: Record Access Grants',
    'MJ: Entity Permissions',
    'MJ: Entities',
    'MJ: Entity Access Policies',
]);

const RLS_HELPER_VIEW_SOURCE_ENTITIES_LOWER: ReadonlySet<string> = new Set(
    Array.from(RLS_HELPER_VIEW_SOURCE_ENTITIES, (name) => name.trim().toLowerCase())
);

/**
 * Returns `true` when `entityName` is a helper-view or record-access infrastructure entity
 * that is unconditionally excluded from user-row database RLS enforcement across every rollout mode.
 */
export function IsRLSHelperViewSourceEntity(entityName: string | null | undefined): boolean {
    if (typeof entityName !== 'string') {
        return false;
    }
    return RLS_HELPER_VIEW_SOURCE_ENTITIES_LOWER.has(entityName.trim().toLowerCase());
}

/**
 * Canonical set of sensitive core MJ entities enabled when `RLSEnforcementRolloutConfig.Mode === 'sensitive'`
 * (Master Plan §5.2).
 */
export const SENSITIVE_RLS_ENTITY_NAMES: ReadonlySet<string> = new Set([
    // Conversations, channels, comments, and field suggestions
    'MJ: Conversations',
    'MJ: Conversation Details',
    'MJ: Conversation Detail Attachments',
    'MJ: Conversation Detail Artifacts',
    'MJ: Conversation Detail Ratings',
    'MJ: Conversation Artifacts',
    'MJ: Conversation Branches',
    'MJ: Comments',
    'MJ: Field Suggestions',
    'MJ: Agent Channels',
    'MJ: Agent Channel Participants',
    // AI execution runs & prompts
    'MJ: AI Prompt Runs',
    'MJ: AI Agent Runs',
    'MJ: AI Agent Run Steps',
    // Transcripts & Notetaker
    'MJ: Transcripts',
    'MJ: Transcription Runs',
    'MJ: Transcript Segments',
    'MJ: Notetaker Templates',
    'MJ: Notetaker Sessions',
    'MJ: Notetaker Session Participants',
    'MJ: Notetaker Recording Shards',
    'MJ: Notetaker Notes',
    // Connected accounts & work surfaces
    'MJ: User Connected Accounts',
    'MJ: User Connected Account Tokens',
    'MJ: User Connected Account Bindings',
    'MJ: User Work Surface Preferences',
    'MJ: Work Activities',
    // Phase 1 promoted user notifications, settings, and routines
    'MJ: User Notifications',
    'MJ: User Notification Preferences',
    'MJ: User Settings',
    'MJ: User Routines',
    'MJ: User Routine Runs',
    'MJ: User Routine Recipients',
    // Phase 1 high-priority operational & auth stores
    'MJ: AI Agent Requests',
    'MJ: Action Execution Logs',
    'MJ: Communication Runs',
    'MJ: Communication Logs',
    'MJ: Communication Subscriptions',
    'MJ: Diagnostic Sessions',
    'MJ: Diagnostic Bundles',
    'MJ: Magic Link Invites',
    'MJ: O Auth Authorization States',
    // Phase 1 Chief of Staff, agent sessions, projects, and identity claims
    'MJ: AI Agent Suggestions',
    'MJ: AI Agent User Policies',
    'MJ: AI Agent User Policy Communication Channels',
    'MJ: AI Agent Sessions',
    'MJ: AI Agent Session Channels',
    'MJ: AI Agent Session Bridge Participants',
    'MJ: Projects',
    'MJ: Identity Claims',
    // Phase 1 operational logs, user activity, and API keys
    'MJ: Audit Logs',
    'MJ: MCP Tool Execution Logs',
    'MJ: Search Execution Logs',
    'MJ: User Record Logs',
    'MJ: User View Runs',
    'MJ: User View Run Details',
    'MJ: API Keys',
    // Slice 4 Core polymorphic & grant-governed containers/attachments
    'MJ: Collections',
    'MJ: Collection Permissions',
    'MJ: Collection Artifacts',
    'MJ: Artifacts',
    'MJ: Artifact Versions',
    'MJ: Artifact Version Attributes',
    'MJ: Artifact Permissions',
    'MJ: Record Artifacts',
    'MJ: File Entity Record Links',
    'MJ: Files',
    // Meetings, participants, waiting room entries, and recording segments (host/co-host/participant RLS)
    'MJ: Meetings',
    'MJ: Meeting Participants',
    'MJ: Meeting Waiting Room Entries',
    'MJ: Meeting Recording Segments',
    // Security hardening (F-20 / F-07 / F-08 / F-09 / F-21 / F-33 / F-40 / F-41 / F-42 / M1):
    // Unified Inbox operational tables, Calendar Availability, COS rules/ledgers/bridges,
    // Conversation skills/compaction, Cross-App Project links, Push devices, OAuth tokens, and Artifact sub-entities.
    'MJ: Inbox Accounts',
    'MJ: Inbox Threads',
    'MJ: Inbox Messages',
    'MJ: Inbox Categories',
    'MJ: Inbox Entity Links',
    'MJ: Inbox Rules',
    'MJ: Calendar Availability Accounts',
    'MJ: Calendar Availability Projections',
    'MJ: AI Agent Channel Policy Rules',
    'MJ: AI Agent Channel Rate Ledgers',
    'MJ: AI Agent Session Bridges',
    'MJ: AI Agent User Policy Projects',
    'MJ: Conversation Skills',
    'MJ: Conversation Compaction Runs',
    'MJ: Project Record Links',
    'MJ: User Push Devices',
    'MJ: O Auth Tokens',
    'MJ: Artifact Renditions',
    'MJ: Artifact Working States',
    'MJ: Artifact Guest Share Links',
    'MJ: Artifact Uses',
]);

/**
 * Checks a list of `BaseEngine` property configs and returns any entity names that belong to
 * `sensitiveEntities` (Master Plan §5.2). Process-global server `BaseEngine` caches MUST NOT
 * load user-scoped sensitive entities because one request's ambient RLS identity would poison
 * or expose rows across users.
 */
export function AuditBaseEngineConfigsForSensitiveEntities(
    configs: ReadonlyArray<{ readonly EntityName?: string | null }>,
    sensitiveEntities: ReadonlySet<string> = SENSITIVE_RLS_ENTITY_NAMES
): string[] {
    const violations: string[] = [];
    for (const cfg of configs) {
        const name = cfg.EntityName?.trim();
        if (name && sensitiveEntities.has(name) && !violations.includes(name)) {
            violations.push(name);
        }
    }
    return violations;
}

/**
 * CRUD operation targeted by an RLS enforcement rule.
 */
export type RLSOperationType = 'Read' | 'Create' | 'Update' | 'Delete';

const ALL_RLS_OPERATIONS: readonly RLSOperationType[] = Object.freeze(['Read', 'Create', 'Update', 'Delete']);
const WRITE_RLS_OPERATIONS: readonly RLSOperationType[] = Object.freeze(['Create', 'Update', 'Delete']);

/**
 * A database view (own `BaseView`, usable `AlternateBaseView`, or another entity's joining view)
 * that depends on an RLS-protected base table and therefore requires `security_invoker = true` on
 * PostgreSQL so view-owner privileges cannot bypass the policy (B3).
 */
export interface RLSDependentViewRef {
    readonly SchemaName: string;
    readonly ViewName: string;
    readonly EntityName?: string;
}

/**
 * Platform-specific capability flags reported by an {@link IRowLevelSecurityEnforcementDriver}.
 */
export interface RLSEnforcementDriverCapabilities {
    readonly SupportsNativeBaseTableRLS: boolean;
    readonly SupportsSelfReferenceInNativePolicy: boolean;
    readonly SupportsSchemaBoundViews: boolean;
    readonly SupportsBypassRole: boolean;
    readonly SupportsSecurityInvokerViews: boolean;
}

/**
 * Minimal dialect-specific expression primitives supplied by a concrete database driver so the
 * entire RLS boolean/permission/exemption/deny/IS-A expression tree is built ONCE in the generic
 * layer ({@link BuildRLSAllowedExpression}) rather than duplicated per provider (B5).
 */
export interface RLSDialectPrimitives {
    readonly Platform: RLSFilterPlatform;
    /** Renders bypass-role membership predicate (e.g. `IS_MEMBER(N'...') = 1` or `pg_has_role(...)`). */
    RenderBypassRoleCheck(bypassRoleName: string): string;
    /** Optional negated bypass-role predicate pushed into subqueries as a startup short-circuit guard. */
    RenderNotBypassRoleCheck?(bypassRoleName: string): string;
    /** Optional hook pushing a lightweight scalar startup guard into top-level subqueries of a filtered-role branch. */
    InjectSubqueryStartupGuard?(filterSQL: string, startupGuardExpr: string): string;
    /** Renders whether the stamped session carries a non-empty `mj.user_id`. */
    RenderUserPresentCheck(): string;
    /** Renders whether the stamped `mj.role_ids` contains ANY of `roleIds` (normalized lowercase). */
    RenderAnyRoleMatch(roleIds: readonly string[]): string;
    /** Renders whether the stamped `mj.role_ids` contains a single `roleId` (normalized lowercase). */
    RenderSingleRoleMatch(roleId: string): string;
    /** Wraps an expression in a fail-closed 3-valued-logic boolean guard. */
    RenderNullSafeAllow(expr: string): string;
    /** Quotes a SQL identifier in this dialect. */
    QuoteIdent(name: string): string;
    /**
     * Optional inline IS-A parent join wrapper (used by PostgreSQL policies whose predicates
     * cannot attach an outer `FROM ... LEFT JOIN` clause like SQL Server inline TVFs).
     */
    RenderInlineParentJoin?(
        parentJoins: ReadonlyArray<{ Alias: string; SchemaName: string; BaseTable: string; JoinColumn: string }>,
        pkExpr: string,
        innerFilterSQL: string
    ): string;
}

/** Input handed to {@link BuildRLSAllowedExpressionOptions.TransformFilteredRoleBranch}. */
export interface RLSFilteredRoleBranchTransformInput {
    readonly Entity: EntityInfo;
    readonly Rules: RLSEntityEnforcementRules;
    readonly OperationRule: RLSOperationEnforcementRule;
    readonly BranchIndex: number;
    readonly FilterID: string;
    readonly FilterName: string;
    readonly RoleIDs: readonly string[];
    readonly RoleLabels: readonly string[];
    readonly RoleMatchExpr: string;
    readonly StartupGuardExpr: string;
    readonly FilterSQL: string;
    readonly OuterColumnMap?: Readonly<Record<string, string>>;
    readonly PreserveViews?: boolean;
}

/**
 * Options for the single generic {@link BuildRLSAllowedExpression} compiler.
 */
export interface BuildRLSAllowedExpressionOptions {
    readonly Entity: EntityInfo;
    readonly Rules: RLSEntityEnforcementRules;
    readonly OperationRule: RLSOperationEnforcementRule;
    readonly BypassRoleName: string | null;
    readonly OuterColumnMap?: Readonly<Record<string, string>>;
    readonly PreserveViews?: boolean;
    /** When true, applies inline IS-A parent joins via `primitives.RenderInlineParentJoin` if present. */
    readonly InlineParentJoins?: boolean;
    /**
     * Optional platform hook to transform each grouped filtered-role branch (e.g. decomposing
     * SQL Server multi-subquery branches into non-inlineable compile barriers). Returning a string
     * replaces the default branch body (`<RoleMatchExpr>\n    AND (<FilterSQL>)`); returning
     * `null`/`undefined` keeps default rendering + `InjectSubqueryStartupGuard`.
     */
    readonly TransformFilteredRoleBranch?: (input: RLSFilteredRoleBranchTransformInput) => string | null | undefined;
}

/**
 * Prefix for the deterministic compiled rule-set hash marker embedded in generated RLS SQL
 * objects (`-- @mj-rls-rule-hash: <sha256>` on SQL Server; `COMMENT ON POLICY` / view comment
 * on PostgreSQL) for warm-twice CodeGen idempotency and startup drift detection (W5).
 */
export const RLS_RULE_HASH_MARKER_PREFIX = '@mj-rls-rule-hash:';

/**
 * Prefix for the live PostgreSQL policy-expression MD5 digest embedded in `COMMENT ON POLICY`
 * at apply time so catalog introspection can detect out-of-band `ALTER POLICY` tampering even
 * when the policy comment (and `@mj-rls-rule-hash:`) stays intact.
 */
export const RLS_EXPR_MD5_MARKER_PREFIX = '@mj-rls-expr-md5:';

/**
 * Format version salt mixed into {@link ComputeRLSEntityRuleHash}. Bump whenever generated RLS
 * DDL changes security semantics without changing the underlying metadata rules (for example,
 * tightening PostgreSQL `fn_rls_*_check` ACLs or SQL Server integrity digests) so warm
 * `ReconcileRLSEnforcement` runs re-apply updated DDL onto already-reconciled databases.
 */
export const RLS_RULE_HASH_FORMAT_VERSION = 'v9-ss-inline-compact-rolematch';

/**
 * Sanitizes arbitrary display text (such as a Role name, RowLevelSecurityFilter name, Entity name,
 * or bypass role name) so it can be safely placed inside a SQL block comment (`/* ... *\/`), a
 * `-- ...` line comment, or a PostgreSQL dollar-quoted function body (`$tag$ ... $tag$` / `$$ ... $$`)
 * without any possibility of comment breakout, line-break injection, or dollar-quote termination.
 */
export function SanitizeSQLBlockComment(text: string): string {
    let out = text.replace(/[\r\n\t\x00-\x1F\x7F]+/g, ' ');
    let prev = '';
    while (out !== prev) {
        prev = out;
        out = out
            .replace(/\/\*/g, '/ *')
            .replace(/\*\//g, '* /')
            .replace(/--/g, '- -')
            .replace(/\$([A-Za-z0-9_]*)\$/g, (_, tag: string) => (tag ? `$ ${tag} $` : '$ $'));
    }
    return out.trim();
}

/**
 * Sanitizes arbitrary display text (such as an Entity name, schema/table name, or role summary)
 * for safe inclusion in a single-line SQL `-- ...` comment (including inside PostgreSQL
 * dollar-quoted function bodies).
 */
export function SanitizeSQLLineComment(text: string): string {
    return SanitizeSQLBlockComment(text);
}

/**
 * Extracts a compiled RLS rule-set hash embedded via {@link RLS_RULE_HASH_MARKER_PREFIX} from
 * SQL Server `sys.sql_modules.definition`, PostgreSQL `pg_description.description`, or generated
 * SQL files.
 */
export function ExtractRLSRuleHashFromSQL(sql: string | null | undefined): string | null {
    if (!sql) {
        return null;
    }
    const match = /@mj-rls-rule-hash:\s*([a-f0-9]{16,64})/i.exec(sql);
    return match ? match[1].toLowerCase() : null;
}

/**
 * Extracts a PostgreSQL policy-expression MD5 digest embedded via {@link RLS_EXPR_MD5_MARKER_PREFIX}
 * from `pg_description.description`.
 */
export function ExtractRLSExprMd5FromSQL(sql: string | null | undefined): string | null {
    if (!sql) {
        return null;
    }
    const match = /@mj-rls-expr-md5:\s*([a-f0-9]{32})/i.exec(sql);
    return match ? match[1].toLowerCase() : null;
}

/**
 * Computes a deterministic SHA-256 hash of an entity's compiled RLS enforcement rules, bypass role,
 * and active platform. Used by CodeGen reconciliation (W5) to skip no-op DDL re-application on
 * warm runs and by MJAPI startup to detect live DB policy drift when permissions or filters change.
 */
export function ComputeRLSEntityRuleHash(
    rules: RLSEntityEnforcementRules,
    bypassRoleName: string = DEFAULT_RLS_BYPASS_ROLE
): string {
    const canonical = {
        v: RLS_RULE_HASH_FORMAT_VERSION,
        platform: rules.Platform,
        entity: rules.EntityName,
        schema: rules.SchemaName,
        table: rules.BaseTable,
        view: rules.BaseView,
        bypassRole: bypassRoleName,
        layer: rules.EffectiveLayer,
        nativeOps: rules.NativeOperations,
        viewOps: rules.ViewOperations,
        appOps: rules.AppLayerOnlyOperations,
        parentJoins: rules.RequiredParentJoins,
        dependentViews: rules.DependentViews.map(v => `${v.SchemaName.toLowerCase()}.${v.ViewName.toLowerCase()}`).sort(),
        ops: ALL_RLS_OPERATIONS.map(op => {
            const r = rules.Operations[op];
            return {
                op,
                layer: r.EffectiveLayer,
                selfRef: r.RequiresSelfReferenceHelper,
                denied: r.DeniedRoleIDs,
                exempt: r.ExemptRoleIDs,
                filtered: r.FilteredRoles.map(f => ({
                    roleId: f.RoleID,
                    roleName: f.RoleName,
                    filterId: f.FilterID,
                    filterName: f.FilterName,
                    raw: f.RawFilterText,
                    nativeSql: f.RewrittenFilterSQL,
                    viewSql: f.ViewWrapperFilterSQL,
                })),
            };
        }),
    };
    return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

/**
 * Indents every non-empty line of a multi-line SQL expression by `spaces` spaces.
 */
export function IndentSQLBlock(sql: string, spaces: number): string {
    const pad = ' '.repeat(spaces);
    return sql
        .split('\n')
        .map(line => (line.length > 0 ? `${pad}${line}` : line))
        .join('\n');
}

/**
 * Formats a concise human-readable summary of all roles and filters governing `opRule` for
 * embedding in PostgreSQL `COMMENT ON POLICY` metadata and SQL header comments.
 */
export function FormatRLSOperationRoleSummary(opRule: RLSOperationEnforcementRule): string {
    const parts: string[] = [];
    if (opRule.DeniedRoleIDs.length > 0) {
        const names = (opRule.DeniedRoles ?? opRule.DeniedRoleIDs.map(id => ({ RoleID: id, RoleName: id })))
            .map(r => SanitizeSQLBlockComment(r.RoleName));
        parts.push(`Denied=[${names.join(', ')}]`);
    }
    if (opRule.ExemptRoleIDs.length > 0) {
        const names = (opRule.ExemptRoles ?? opRule.ExemptRoleIDs.map(id => ({ RoleID: id, RoleName: id })))
            .map(r => SanitizeSQLBlockComment(r.RoleName));
        parts.push(`Exempt=[${names.join(', ')}]`);
    }
    if (opRule.FilteredRoles.length > 0) {
        const items = opRule.FilteredRoles.map(
            f => `${SanitizeSQLBlockComment(f.RoleName)}: ${SanitizeSQLBlockComment(f.FilterName)}`
        );
        parts.push(`Filtered=[${items.join('; ')}]`);
    }
    return parts.length > 0 ? parts.join(' | ') : 'NoGrants';
}

/**
 * Builds the canonical RLS allow/deny/exemption/filter boolean expression ONCE in the generic
 * layer using only dialect primitives from `primitives` (B1 + B5), cleanly formatted with
 * multi-line indentation and inline SQL comments naming every referenced role and filter:
 *
 * ```
 * bypassBranch
 * OR (
 *     userPresent
 *     AND [NOT hasAnyRole(DeniedRoleIDs)]
 *     AND (
 *         /* Exempt Role(s): ... *\/
 *         hasAnyRole(ExemptRoleIDs)
 *         OR (
 *             /* Role: ... | Filter: ... *\/
 *             hasRole(r1)
 *             AND (filter1)
 *         )
 *     )
 * )
 * ```
 *
 * Mirrors `EntityInfo.GetUserPermisions` and `EntityInfo.UserExemptFromRowLevelSecurity` exactly:
 * - Deny rows are subtracted across all operations (a Deny role blocks even an Exempt Allow role).
 * - If no Allow grant exists for the operation, only the bypass role (or `FALSE`) is allowed.
 */
/**
 * Builds the `OuterColumnMap` mapping every outer entity column (base table, view-only, and IS-A
 * parent chain) to an explicit view-wrapper alias (`<outerAlias>.<Col>`), ensuring table-qualified
 * predicates (such as self-anchored `[Comment].[RecordUUID]`) bind unambiguously inside `vwX`
 * without shadowing inner `FROM RecordAccessGrant` / `RecordHierarchyClosure` columns.
 */
export function BuildRLSViewWrapperOuterColumnMap(
    entitySchema: RLSFilterEntitySchema,
    outerAlias: string,
    quoteIdent: (name: string) => string
): Record<string, string> {
    const outerColMap: Record<string, string> = {};
    const aliasPrefix = quoteIdent(outerAlias);
    const registerCol = (col: string): void => {
        const lower = col.toLowerCase();
        if (!(lower in outerColMap)) {
            outerColMap[lower] = `${aliasPrefix}.${quoteIdent(col)}`;
        }
    };
    for (const col of entitySchema.BaseTableColumns) {
        registerCol(col);
    }
    for (const col of entitySchema.ViewOnlyColumns) {
        registerCol(col);
    }
    for (const parent of entitySchema.ParentChain ?? []) {
        for (const col of parent.BaseTableColumns) {
            registerCol(col);
        }
    }
    return outerColMap;
}

export interface RLSGroupedFilteredRoleBranch {
    readonly FilterID: string;
    readonly FilterName: string;
    readonly FilterSQL: string;
    readonly RoleIDs: string[];
    readonly RoleLabels: string[];
}

/**
 * Rewrites and groups filtered role branches sharing identical filter SQL for a single RLS
 * operation. Shared by {@link BuildRLSAllowedExpression} and dialect-specific PL/pgSQL helpers.
 */
export function BuildRLSFilteredRoleBranches(
    primitives: RLSDialectPrimitives,
    options: BuildRLSAllowedExpressionOptions
): RLSGroupedFilteredRoleBranch[] {
    const { Entity, Rules, OperationRule } = options;
    const outerColMap = options.OuterColumnMap ?? {};
    const preserveViews = options.PreserveViews ?? false;
    const pkCol = Entity.FirstPrimaryKey?.Name ?? 'ID'; // first-pk-ok: IS-A parent-child join uses MJ single-column shared primary key
    const pkExpr = outerColMap[pkCol.toLowerCase()] ?? `${primitives.QuoteIdent(Rules.BaseTable)}.${primitives.QuoteIdent(pkCol)}`;

    const groupedClauses = new Map<string, RLSGroupedFilteredRoleBranch>();

    for (const clause of OperationRule.FilteredRoles) {
        let filterSQL: string;
        if (
            options.InlineParentJoins &&
            primitives.RenderInlineParentJoin &&
            Rules.RequiredParentJoins.length > 0 &&
            Rules.EntitySchema.ParentChain &&
            !preserveViews
        ) {
            const joinColMap: Record<string, string> = { ...outerColMap };
            const parentJoinSpecs: Array<{ Alias: string; SchemaName: string; BaseTable: string; JoinColumn: string }> = [];
            Rules.EntitySchema.ParentChain.forEach((parent, idx) => {
                const parentKey = `${parent.SchemaName}.${parent.BaseTable}`;
                if (!Rules.RequiredParentJoins.includes(parentKey)) {
                    return;
                }
                const alias = `_isa_${idx}`;
                parentJoinSpecs.push({
                    Alias: alias,
                    SchemaName: parent.SchemaName,
                    BaseTable: parent.BaseTable,
                    JoinColumn: parent.JoinColumn,
                });
                for (const col of parent.BaseTableColumns) {
                    if (!(col.toLowerCase() in joinColMap)) {
                        joinColMap[col.toLowerCase()] = `${alias}.${primitives.QuoteIdent(col)}`;
                    }
                }
            });
            const rewrittenInner = RewriteRLSFilterWithOuterColumnMap(
                clause.RawFilterText,
                primitives.Platform,
                Rules.EntitySchema,
                Rules.Catalog,
                joinColMap,
                false
            );
            filterSQL = primitives.RenderInlineParentJoin(parentJoinSpecs, pkExpr, rewrittenInner);
        } else if (Object.keys(outerColMap).length > 0) {
            filterSQL = RewriteRLSFilterWithOuterColumnMap(
                clause.RawFilterText,
                primitives.Platform,
                Rules.EntitySchema,
                Rules.Catalog,
                outerColMap,
                preserveViews
            );
        } else {
            filterSQL = preserveViews ? clause.ViewWrapperFilterSQL : clause.RewrittenFilterSQL;
        }

        const roleIdLower = clause.RoleID.toLowerCase();
        const roleLabel = SanitizeSQLBlockComment(clause.RoleName || clause.RoleID);
        const filterLabel = SanitizeSQLBlockComment(clause.FilterName || clause.FilterID);
        const groupKey = `${clause.FilterID.toLowerCase()}::${filterSQL}`;
        let group = groupedClauses.get(groupKey);
        if (!group) {
            group = {
                FilterID: clause.FilterID,
                FilterName: filterLabel,
                FilterSQL: filterSQL,
                RoleIDs: [],
                RoleLabels: [],
            };
            groupedClauses.set(groupKey, group);
        }
        if (!group.RoleIDs.includes(roleIdLower)) {
            group.RoleIDs.push(roleIdLower);
            group.RoleLabels.push(roleLabel);
        }
    }

    return [...groupedClauses.values()];
}

export function BuildRLSAllowedExpression(
    primitives: RLSDialectPrimitives,
    options: BuildRLSAllowedExpressionOptions
): string {
    const { OperationRule, BypassRoleName } = options;
    const bypassBranch = BypassRoleName
        ? `${primitives.RenderBypassRoleCheck(BypassRoleName)} /* Bypass role: ${SanitizeSQLBlockComment(BypassRoleName)} */`
        : null;

    if (!OperationRule.HasAnyGrant) {
        return bypassBranch ?? 'FALSE';
    }

    const roleBranches: string[] = [];
    if (OperationRule.ExemptRoleIDs.length > 0) {
        const exemptNames = (
            OperationRule.ExemptRoles && OperationRule.ExemptRoles.length > 0
                ? OperationRule.ExemptRoles
                : OperationRule.ExemptRoleIDs.map(id => ({ RoleID: id, RoleName: id }))
        ).map(r => SanitizeSQLBlockComment(r.RoleName));
        const exemptComment = exemptNames.length === 1
            ? `/* Role: ${exemptNames[0]} (exempt — no filter) */`
            : `/* Roles: ${exemptNames.join(', ')} (exempt — no filter) */`;
        roleBranches.push(
            `(\n    ${exemptComment}\n    ${primitives.RenderAnyRoleMatch(OperationRule.ExemptRoleIDs)}\n)`
        );
    }

    const groupedBranches = BuildRLSFilteredRoleBranches(primitives, options);

    const subqueryStartupGuards: string[] = [];
    if (BypassRoleName && primitives.RenderNotBypassRoleCheck) {
        subqueryStartupGuards.push(primitives.RenderNotBypassRoleCheck(BypassRoleName));
    }
    if (OperationRule.ExemptRoleIDs.length > 0) {
        subqueryStartupGuards.push(`NOT (${primitives.RenderAnyRoleMatch(OperationRule.ExemptRoleIDs)})`);
    }
    const startupGuardExpr = subqueryStartupGuards.join(' AND ');

    for (let branchIdx = 0; branchIdx < groupedBranches.length; branchIdx++) {
        const group = groupedBranches[branchIdx];
        const commentLine =
            group.RoleLabels.length === 1
                ? `    /* Role: ${group.RoleLabels[0]} | Filter: ${group.FilterName} */`
                : `    /* Roles: ${group.RoleLabels.join(', ')} | Filter: ${group.FilterName} */`;
        const roleMatchExpr =
            group.RoleIDs.length === 1
                ? primitives.RenderSingleRoleMatch(group.RoleIDs[0])
                : primitives.RenderAnyRoleMatch(group.RoleIDs);
        // Include roleMatchExpr inside subquery/barrier startup guards so SQL Server
        // short-circuits cold MSTVF or helper subtrees with zero reads for non-member roles.
        const branchStartupGuardExpr =
            startupGuardExpr.length > 0
                ? `${startupGuardExpr} AND (${roleMatchExpr})`
                : roleMatchExpr;
        const transformedBranch = options.TransformFilteredRoleBranch?.({
            Entity: options.Entity,
            Rules: options.Rules,
            OperationRule,
            BranchIndex: branchIdx,
            FilterID: group.FilterID,
            FilterName: group.FilterName,
            RoleIDs: group.RoleIDs,
            RoleLabels: group.RoleLabels,
            RoleMatchExpr: roleMatchExpr,
            StartupGuardExpr: branchStartupGuardExpr,
            FilterSQL: group.FilterSQL,
            OuterColumnMap: options.OuterColumnMap,
            PreserveViews: options.PreserveViews,
        });
        if (transformedBranch != null) {
            roleBranches.push(
                [
                    `(`,
                    commentLine,
                    IndentSQLBlock(transformedBranch.trim(), 4),
                    `)`,
                ].join('\n')
            );
        } else {
            const effectiveFilterSQL =
                branchStartupGuardExpr.length > 0 && primitives.InjectSubqueryStartupGuard
                    ? primitives.InjectSubqueryStartupGuard(group.FilterSQL, branchStartupGuardExpr)
                    : group.FilterSQL;
            roleBranches.push(
                [
                    `(`,
                    commentLine,
                    `    ${roleMatchExpr}`,
                    `    AND (${effectiveFilterSQL})`,
                    `)`,
                ].join('\n')
            );
        }
    }

    if (roleBranches.length === 0) {
        return bypassBranch ?? 'FALSE';
    }

    const userLines: string[] = [primitives.RenderUserPresentCheck()];
    if (OperationRule.DeniedRoleIDs.length > 0) {
        const deniedNames = (
            OperationRule.DeniedRoles && OperationRule.DeniedRoles.length > 0
                ? OperationRule.DeniedRoles
                : OperationRule.DeniedRoleIDs.map(id => ({ RoleID: id, RoleName: id }))
        ).map(r => SanitizeSQLBlockComment(r.RoleName));
        userLines.push(
            [
                `AND NOT (`,
                `    /* Denied Role(s): ${deniedNames.join(', ')} */`,
                `    ${primitives.RenderAnyRoleMatch(OperationRule.DeniedRoleIDs)}`,
                `)`,
            ].join('\n')
        );
    }

    const joinedRoleBranches = roleBranches
        .map((branch, idx) => (idx === 0 ? IndentSQLBlock(branch, 4) : `    OR ${IndentSQLBlock(branch, 4).trimStart()}`))
        .join('\n');
    userLines.push(`AND (\n${joinedRoleBranches}\n)`);

    const userBranch = userLines.join('\n');
    if (!bypassBranch) {
        return userBranch;
    }
    return `${bypassBranch}\nOR (\n${IndentSQLBlock(userBranch, 4)}\n)`;
}

/**
 * Role identifier paired with its human-readable display name for inline SQL comments.
 */
export interface RLSRoleRef {
    readonly RoleID: string;
    readonly RoleName: string;
}

/**
 * One role's filtered access clause for a single CRUD operation on an entity.
 */
export interface RLSRoleFilterClause {
    readonly RoleID: string;
    readonly RoleName: string;
    readonly FilterID: string;
    readonly FilterName: string;
    readonly RawFilterText: string;
    /** Filter SQL with eligible `vw*` references and `{{Token}}` placeholders rewritten for DB evaluation. */
    readonly RewrittenFilterSQL: string;
    /** Filter SQL preserving views (for `View` wrapper enforcement). */
    readonly ViewWrapperFilterSQL: string;
    readonly Classification: IRowLevelSecurityPlatformClassification;
}

/**
 * Compiled permission rules for one CRUD operation (`Read`, `Create`, `Update`, `Delete`) on an entity.
 */
export interface RLSOperationEnforcementRule {
    readonly Operation: RLSOperationType;
    /** Roles that DENY this operation (`EntityPermission.IsDeny === true` with `Can<Op> === true`). */
    readonly DeniedRoleIDs: readonly string[];
    /** Human-readable role references matching `DeniedRoleIDs` (used for inline SQL comments). */
    readonly DeniedRoles?: readonly RLSRoleRef[];
    /** Roles that grant this operation (`Allow` row) with NO RLS filter (exempt — see/write all rows). */
    readonly ExemptRoleIDs: readonly string[];
    /** Human-readable role references matching `ExemptRoleIDs` (used for inline SQL comments). */
    readonly ExemptRoles?: readonly RLSRoleRef[];
    /** Roles that grant this operation (`Allow` row) gated by an RLS filter (OR-composed across roles). */
    readonly FilteredRoles: readonly RLSRoleFilterClause[];
    /** True when at least one Allow role grants this operation with an RLS filter. */
    readonly HasAnyFilter: boolean;
    /** True when at least one Allow role grants this operation (exempt or filtered). */
    readonly HasAnyGrant: boolean;
    /** Effective layer for this operation (most restrictive across its filtered roles). */
    readonly EffectiveLayer: RLSFilterEnforcementLayer;
    readonly RequiresSelfReferenceHelper: boolean;
}

/**
 * Complete compiled RLS enforcement specification for one entity on one database platform.
 */
export interface RLSEntityEnforcementRules {
    readonly Platform: RLSFilterPlatform;
    readonly EntityName: string;
    readonly SchemaName: string;
    readonly BaseTable: string;
    readonly BaseView: string;
    readonly EntitySchema: RLSFilterEntitySchema;
    /** Full workspace entity catalog so platform drivers preserve cross-entity `vw*` -> `BaseTable` rewrites. */
    readonly Catalog: RLSFilterCatalog;
    readonly Operations: Readonly<Record<RLSOperationType, RLSOperationEnforcementRule>>;
    /** Operations whose predicates classify as `'Native'` and can be enforced directly on the base table. */
    readonly NativeOperations: readonly RLSOperationType[];
    /** Operations whose predicates classify as `'View'`. */
    readonly ViewOperations: readonly RLSOperationType[];
    /** Operations that cannot be enforced by the database (e.g. `'Application'` ops, or `'View'` write ops). */
    readonly AppLayerOnlyOperations: readonly RLSOperationType[];
    /** All views depending on `BaseTable` (own `BaseView`, usable `AlternateBaseViews`, and joining views). */
    readonly DependentViews: readonly RLSDependentViewRef[];
    /** True when at least one operation has at least one RLS filter attached. */
    readonly HasAnyRLSFilter: boolean;
    /** Most restrictive layer across all filtered operations on this entity. */
    readonly EffectiveLayer: RLSFilterEnforcementLayer;
    /** Deduplicated base-table columns referenced across all operations (used by SQL Server TVF signatures). */
    readonly BaseTableColumnsUsed: readonly string[];
    /** Deduplicated `schema.table` parent tables needed for IS-A joins. */
    readonly RequiredParentJoins: readonly string[];
    /** Deduplicated index recommendations extracted from all operations' filters. */
    readonly RequiredIndexes: readonly RLSFilterRequiredIndex[];
    /** True when PostgreSQL needs a `SECURITY DEFINER` helper function for self-referencing subqueries. */
    readonly RequiresSelfReferenceHelper: boolean;
}

/**
 * Optional DDL generation settings passed to {@link IRowLevelSecurityEnforcementDriver}.
 */
export interface RLSEnforcementDDLOptions {
    /** Database role name granted RLS bypass (defaults to {@link DEFAULT_RLS_BYPASS_ROLE}). */
    readonly BypassRoleName?: string;
    /**
     * Optional unfiltered base-view SELECT body (without `CREATE VIEW ... AS`) used when generating
     * `vwX_Unfiltered` + filtered `vwX` wrapper DDL for `View`-layer entities.
     */
    readonly BaseViewSelectSQL?: string;
    /** Optional SQL type lookup by base-table column name (lowercased) for TVF/helper parameter types. */
    readonly ColumnSQLTypes?: Readonly<Record<string, string>>;
    /** Existing index column signatures (`schema.table:col1,col2` lowercased) to skip emitting duplicates. */
    readonly ExistingIndexSignatures?: ReadonlySet<string>;
    /**
     * Optional subset of operations to include in native base-table policies (B2 per-operation retention).
     * Defaults to all 4 operations (`Read`, `Create`, `Update`, `Delete`) when omitted.
     */
    readonly NativeOperations?: readonly RLSOperationType[];
    /**
     * When true on `GenerateViewWrapper`, preserves native base-table write policies that were
     * emitted alongside the Read view wrapper (instead of dropping the policy / disabling RLS).
     */
    readonly KeepNativeWritePolicies?: boolean;
    /** Additional dependent views discovered from DB catalogs (`pg_depend`) beyond metadata. */
    readonly ExtraDependentViews?: readonly RLSDependentViewRef[];
    /** Deterministic compiled rule-set hash embedded in generated policies/TVFs for idempotency & drift checks (W5). */
    readonly RuleHash?: string;
    /** Full entity metadata list used by drivers to resolve cross-table or parent column SQL types. */
    readonly AllEntities?: readonly EntityInfo[];
}

/**
 * Database-platform driver contract for Row-Level Security enforcement (Master Plan §4.3, B5).
 *
 * Strictly minimal dialect-only boundary:
 * - Classification lives in `@memberjunction/sql-parser` and `@memberjunction/generic-database-provider`.
 * - Identity stamping lives on `GenericDatabaseProvider.BuildRLSSessionStampSQL`.
 * - Rollout, bootstrap guard, permission/deny compilation, and allowed-expression tree building live
 *   in this generic module.
 * - Each database provider implements ONLY its DDL emitters and capability flags.
 */
export interface IRowLevelSecurityEnforcementDriver {
    readonly Platform: DatabasePlatform;
    readonly Capabilities: RLSEnforcementDriverCapabilities;

    /** Emits platform DDL for native base-table RLS enforcement (functions/policies + security_invoker views). */
    GenerateNativeEnforcement(
        entity: EntityInfo,
        rules: RLSEntityEnforcementRules,
        options?: RLSEnforcementDDLOptions
    ): string;

    /** Emits platform DDL for filtered view wrapper enforcement (`vwX_Unfiltered` + filtered `vwX`). */
    GenerateViewWrapper(
        entity: EntityInfo,
        rules: RLSEntityEnforcementRules,
        options?: RLSEnforcementDDLOptions
    ): string;

    /**
     * Emits idempotent platform DDL that removes all database-level RLS policies, predicate/helper
     * functions, and (when `BaseViewSelectSQL` is provided) restores any `*_Unfiltered` view wrapper
     * back to the plain entity `BaseView` so `mode: 'off'` or an `'off'` entity override cleanly
     * drops live enforcement (W1).
     */
    GenerateDropEnforcement?(
        entity: EntityInfo,
        rules?: Pick<RLSEntityEnforcementRules, 'SchemaName' | 'BaseTable' | 'BaseView'>,
        options?: Pick<RLSEnforcementDDLOptions, 'BaseViewSelectSQL'>
    ): string;

    /** Emits idempotent DDL creating missing indexes needed by the entity's RLS predicates. */
    GenerateRequiredIndexes(
        entity: EntityInfo,
        rules: RLSEntityEnforcementRules,
        existingIndexSignatures?: ReadonlySet<string>
    ): string;
}

/**
 * Output of the generic {@link GenerateEntityRLSEnforcementPlan} orchestrator.
 */
export interface RLSEntityDDLPlan {
    readonly EntityName: string;
    readonly Platform: RLSFilterPlatform;
    readonly Enabled: boolean;
    readonly RolloutReason: string;
    readonly EffectiveLayer: RLSFilterEnforcementLayer;
    readonly NativeOperations: readonly RLSOperationType[];
    readonly AppLayerOnlyOperations: readonly RLSOperationType[];
    readonly EnforcementDDL: string;
    readonly IndexDDL: string;
    /** Deterministic SHA-256 hash of the entity's compiled rules + bypass role for idempotency and drift checks (W5). */
    readonly RuleHash: string;
    readonly Rules: RLSEntityEnforcementRules;
    readonly Warning?: string;
}

/**
 * Result of evaluating whether database-level RLS enforcement is enabled for an entity.
 */
export interface RLSEntityRolloutDecision {
    readonly Enabled: boolean;
    readonly Reason: string;
    /** Populated when an entity is enabled for DB RLS (e.g. `EntityOverrides = 'on'`) but classifies as `'Application'` (S5). */
    readonly Warning?: string;
}

/**
 * Maps an MJ `EntityField.Type` string to a normalized {@link RLSFilterColumnValueKind}.
 */
export function MapFieldTypeToRLSColumnValueKind(rawType: string | null | undefined): RLSFilterColumnValueKind {
    const t = (rawType ?? '').trim().toLowerCase();
    if (t === 'uniqueidentifier' || t === 'uuid') {
        return 'uuid';
    }
    if (
        t === 'nvarchar' || t === 'varchar' || t === 'nchar' || t === 'char' ||
        t === 'ntext' || t === 'text' || t === 'citext' || t === 'character varying' || t === 'character'
    ) {
        return 'text';
    }
    if (
        t === 'int' || t === 'integer' || t === 'bigint' || t === 'smallint' || t === 'tinyint' ||
        t === 'decimal' || t === 'numeric' || t === 'float' || t === 'real' || t === 'money' ||
        t === 'smallmoney' || t === 'double precision' || t === 'int2' || t === 'int4' || t === 'int8'
    ) {
        return 'numeric';
    }
    if (t === 'bit' || t === 'boolean' || t === 'bool') {
        return 'boolean';
    }
    if (
        t === 'datetime' || t === 'datetime2' || t === 'datetimeoffset' || t === 'smalldatetime' ||
        t === 'date' || t === 'time' || t === 'timestamp' || t === 'timestamptz' ||
        t === 'timestamp with time zone' || t === 'timestamp without time zone'
    ) {
        return 'datetime';
    }
    return 'other';
}

/**
 * Builds a pure {@link RLSFilterEntitySchema} from MJ's in-memory {@link EntityInfo} metadata,
 * including normalized column types and any IS-A parent chain when `entitiesById` is supplied.
 */
export function BuildRLSFilterEntitySchema(
    entity: EntityInfo,
    entitiesById?: ReadonlyMap<string, EntityInfo>
): RLSFilterEntitySchema {
    const baseCols: string[] = [];
    const viewOnlyCols: string[] = [];
    const colTypes: Record<string, RLSFilterColumnValueKind> = {};

    for (const field of entity.Fields ?? []) {
        if (field.Type) {
            colTypes[field.Name.toLowerCase()] = MapFieldTypeToRLSColumnValueKind(field.Type);
        }
        // Persisted/stored computed columns (IsVirtual=1, IsComputed=1) physically exist on the base table
        // and are valid inside SCHEMABINDING TVFs and native RLS policies.
        if (field.IsVirtual && !field.IsComputed) {
            viewOnlyCols.push(field.Name);
        } else {
            baseCols.push(field.Name);
        }
    }

    const parentChain: RLSFilterParentTableSchema[] = [];
    if (entity.ParentID) {
        const visited = new Set<string>(entity.ID ? [NormalizeUUID(entity.ID)] : []);
        let currentEntity: EntityInfo | undefined = entity;
        while (currentEntity?.ParentID) {
            const normId = NormalizeUUID(currentEntity.ParentID);
            if (visited.has(normId)) {
                break;
            }
            visited.add(normId);
            const parent: EntityInfo | undefined =
                entitiesById?.get(normId) ?? currentEntity.ParentEntityInfo ?? undefined;
            if (!parent) {
                break;
            }
            const pkCol = parent.FirstPrimaryKey?.Name ?? 'ID'; // first-pk-ok: IS-A parent-child hierarchy uses MJ single-column shared primary key
            const parentColTypes: Record<string, RLSFilterColumnValueKind> = {};
            const isPhysicalParentField = (f: { IsVirtual?: boolean | null; IsComputed?: boolean | null }): boolean =>
                !f.IsVirtual || Boolean(f.IsComputed);
            for (const f of parent.Fields ?? []) {
                if (isPhysicalParentField(f) && f.Type) {
                    parentColTypes[f.Name.toLowerCase()] = MapFieldTypeToRLSColumnValueKind(f.Type);
                }
            }
            parentChain.push({
                EntityName: parent.Name,
                SchemaName: parent.SchemaName,
                BaseTable: parent.BaseTable,
                JoinColumn: pkCol,
                BaseTableColumns: (parent.Fields ?? []).filter(isPhysicalParentField).map(f => f.Name),
                ...(Object.keys(parentColTypes).length > 0 ? { ColumnTypes: parentColTypes } : {}),
            });
            currentEntity = parent;
        }
    }

    return {
        EntityName: entity.Name,
        SchemaName: entity.SchemaName,
        BaseTable: entity.BaseTable,
        BaseView: entity.BaseView,
        BaseTableColumns: baseCols,
        ViewOnlyColumns: viewOnlyCols,
        ...(Object.keys(colTypes).length > 0 ? { ColumnTypes: colTypes } : {}),
        ...(parentChain.length > 0 ? { ParentChain: parentChain } : {}),
        ...(entity.VirtualEntity ? { IsVirtualEntity: true } : {}),
    };
}

/**
 * Builds an {@link RLSFilterCatalog} from all entities in metadata for deterministic object
 * resolution during RLS filter classification and rewriting, including verified schema-bound
 * core helper views (such as `vwUserHeldAuthorizations`).
 */
export function BuildRLSFilterCatalogFromMetadata(
    entities: readonly EntityInfo[],
    defaultSchema = '__mj',
    extraSchemaBoundViews?: readonly RLSFilterKnownView[]
): RLSFilterCatalog {
    const entitiesById = new Map<string, EntityInfo>();
    for (const e of entities) {
        if (e.ID) {
            entitiesById.set(NormalizeUUID(e.ID), e);
        }
    }
    const schemaBoundViews: RLSFilterKnownView[] = DEFAULT_SCHEMA_BOUND_HELPER_VIEWS.map(viewName => {
        const columnTypes = DEFAULT_SCHEMA_BOUND_HELPER_VIEW_SPECS[viewName.toLowerCase()];
        return {
            SchemaName: defaultSchema,
            ViewName: viewName,
            ...(columnTypes ? { ColumnTypes: columnTypes } : {}),
        };
    });
    if (extraSchemaBoundViews) {
        for (const extra of extraSchemaBoundViews) {
            const exists = schemaBoundViews.some(
                v => v.SchemaName.toLowerCase() === extra.SchemaName.toLowerCase() &&
                     v.ViewName.toLowerCase() === extra.ViewName.toLowerCase()
            );
            if (!exists) {
                schemaBoundViews.push(extra);
            }
        }
    }
    return {
        DefaultSchema: defaultSchema,
        Entities: entities.map(e => BuildRLSFilterEntitySchema(e, entitiesById)),
        SchemaBoundViews: schemaBoundViews,
    };
}

/**
 * Discovers every metadata view that depends on `entity.BaseTable` (B3):
 * 1. `entity`'s own `BaseView` and every usable `AlternateBaseViews` entry.
 * 2. Every other entity's `BaseView` and usable `AlternateBaseViews` that joins `entity.BaseTable`
 *    via a foreign-key field (`RelatedEntityID`/`RelatedEntity`) or IS-A inheritance (`ParentID`).
 */
export function FindDependentViewsForEntity(
    entity: EntityInfo,
    allEntities: readonly EntityInfo[],
    extraDependentViews?: readonly RLSDependentViewRef[]
): RLSDependentViewRef[] {
    const seen = new Set<string>();
    const views: RLSDependentViewRef[] = [];
    const addView = (schemaName: string | null | undefined, viewName: string | null | undefined, entityName?: string): void => {
        const s = (schemaName ?? '').trim();
        const v = (viewName ?? '').trim();
        if (!s || !v) return;
        const key = `${s.toLowerCase()}.${v.toLowerCase()}`;
        if (seen.has(key)) return;
        seen.add(key);
        views.push({ SchemaName: s, ViewName: v, ...(entityName ? { EntityName: entityName } : {}) });
    };

    const addEntityViews = (e: EntityInfo): void => {
        addView(e.SchemaName, e.BaseView, e.Name);
        for (const abv of e.AlternateBaseViews ?? []) {
            if (abv.IsUsable && abv.ViewName) {
                addView(abv.EffectiveSchemaName || e.SchemaName, abv.ViewName, e.Name);
            }
        }
    };

    addEntityViews(entity);

    const targetNameLower = entity.Name.toLowerCase();
    const targetIds = entity.ID ? new UUIDSet([entity.ID]) : new UUIDSet();
    for (const other of allEntities) {
        if (other.ID && targetIds.Has(other.ID)) {
            continue;
        }
        const isChildOfTarget = Boolean(other.ParentID && targetIds.Has(other.ParentID));
        const hasFKToTarget = (other.Fields ?? []).some(f =>
            (f.RelatedEntityID && targetIds.Has(f.RelatedEntityID)) ||
            (f.RelatedEntity && f.RelatedEntity.toLowerCase() === targetNameLower)
        );
        if (isChildOfTarget || hasFKToTarget) {
            addEntityViews(other);
        }
    }

    for (const extra of extraDependentViews ?? []) {
        addView(extra.SchemaName, extra.ViewName, extra.EntityName);
    }

    views.sort((a, b) => `${a.SchemaName}.${a.ViewName}`.localeCompare(`${b.SchemaName}.${b.ViewName}`));
    return views;
}

/**
 * Builds the normalized set of protected base table names (`table` and `schema.table`, lowercased)
 * for all entities enabled for database RLS enforcement under `rolloutConfig` (and optionally all
 * entities carrying RLS filters when `includeAllFiltered` is true), consumed by caller-SQL screens
 * (`SafetyGate`, `ClientClauseScreen`) so caller SQL cannot bypass `vwX` by querying an enforced
 * entity's base table directly (B2).
 */
export function BuildProtectedRLSBaseTableSet(
    entities: readonly EntityInfo[],
    rolloutConfig?: RLSEnforcementRolloutConfig | null,
    includeAllFiltered = false
): ReadonlySet<string> {
    const protectedTables = new Set<string>();
    // With no overrides and no request for filtered entities, an inactive rollout
    // cannot add a table. Never reuse a set across providers or metadata changes.
    if (!includeAllFiltered && (!rolloutConfig || rolloutConfig.Mode === 'off') &&
        (!rolloutConfig?.EntityOverrides || Object.keys(rolloutConfig.EntityOverrides).length === 0)) {
        return protectedTables;
    }
    for (const entity of entities) {
        let isEnforced = false;
        if (rolloutConfig) {
            const override = rolloutConfig.EntityOverrides?.[entity.Name];
            if (override === 'on') {
                isEnforced = true;
            } else if (override !== 'off') {
                isEnforced =
                    rolloutConfig.Mode === 'all' ||
                    (rolloutConfig.Mode === 'sensitive' && SENSITIVE_RLS_ENTITY_NAMES.has(entity.Name));
            }
        }

        // Only candidates need the helper-view check. Virtual entities have no
        // physical base table, and the helper infrastructure is always excluded.
        if ((!isEnforced && !includeAllFiltered) || entity.VirtualEntity || IsRLSHelperViewSourceEntity(entity.Name)) {
            continue;
        }
        // Permissions affect membership only in the opt-in, all-filtered scan.
        if (!isEnforced && !(entity.Permissions ?? []).some(
            p => !isDenyPermission(p) && Boolean(p.ReadRLSFilterID || p.CreateRLSFilterID || p.UpdateRLSFilterID || p.DeleteRLSFilterID)
        )) {
            continue;
        }
        const table = (entity.BaseTable ?? '').trim().toLowerCase();
        const schema = (entity.SchemaName ?? '').trim().toLowerCase();
        if (table) {
            protectedTables.add(table);
            if (schema) {
                protectedTables.add(`${schema}.${table}`);
            }
        }
    }
    return protectedTables;
}

/**
 * Resolves the effective SQL text of a {@link RowLevelSecurityFilterInfo} for a specific platform,
 * honouring `PlatformVariants.FilterText[platform]` with fallback to base `FilterText`.
 */
export function GetEffectiveRLSFilterTextForPlatform(
    filter: Pick<RowLevelSecurityFilterInfo, 'FilterText' | 'PlatformVariants'>,
    platform: RLSFilterPlatform
): string {
    const variants = ParsePlatformVariants(filter.PlatformVariants);
    return ResolvePlatformVariant(variants, 'FilterText', platform) ?? filter.FilterText ?? '';
}

/**
 * Classifies one filter against an optional entity using `@memberjunction/sql-parser`
 * without requiring concrete provider packages to depend on `@memberjunction/sql-parser` directly.
 */
export function ClassifyRLSFilterForDriver(
    filter: Pick<RowLevelSecurityFilterInfo, 'FilterText' | 'PlatformVariants'>,
    platform: RLSFilterPlatform,
    entity: EntityInfo | null,
    catalog: RLSFilterCatalog
): IRowLevelSecurityPlatformClassification {
    const rawSQL = GetEffectiveRLSFilterTextForPlatform(filter, platform);
    const entitySchema = entity
        ? catalog.Entities.find(ce => ce.EntityName.toLowerCase() === entity.Name.toLowerCase()) ??
          BuildRLSFilterEntitySchema(entity)
        : null;
    return ClassifyRowLevelSecurityFilterForPlatform(rawSQL, platform, entitySchema, catalog);
}

/**
 * Rewrites a filter's outer base-table column references into function parameter names while
 * preserving all subquery/token/view rewrites from `@memberjunction/sql-parser`.
 */
export function RewriteRLSFilterWithOuterColumnMap(
    rawFilterText: string,
    platform: RLSFilterPlatform,
    entitySchema: RLSFilterEntitySchema,
    catalog: RLSFilterCatalog,
    outerColumnReplacements: Readonly<Record<string, string>>,
    preserveViews = false
): string {
    return RewriteFilterForNativeEnforcement(rawFilterText, platform, entitySchema, catalog, {
        PreserveViews: preserveViews,
        OuterColumnReplacements: outerColumnReplacements,
    }).SQL;
}

/**
 * Rewrites table-qualified outer entity or IS-A parent column references inside an RLS
 * clause (e.g. `[Conversation].[LinkedRecordUUID]`) to target the executing SQL statement's
 * outer `FROM` relation (`BaseView`, `AlternateBaseView`, `BaseTable`, or synthetic `newrow`)
 * while preserving outer qualification against inner-subquery shadowing.
 */
export function RewriteRLSClauseForTargetRelation(
    rlsClause: string,
    entityInfo: EntityInfo,
    targetRelationName: string,
    platform: RLSFilterPlatform,
    options?: {
        readonly TargetSchemaName?: string;
        readonly QuoteIdent?: (name: string) => string;
        readonly EntityByID?: (id: string) => EntityInfo | undefined;
    }
): string {
    if (!rlsClause || !entityInfo || !targetRelationName || !rlsClause.includes('.')) {
        return rlsClause;
    }
    const parentMap = collectISAParentMap(entityInfo, options?.EntityByID);
    const entitySchema = BuildRLSFilterEntitySchema(entityInfo, parentMap);
    return RewriteOuterQualifiedColumnsForRelation(rlsClause, platform, entitySchema, {
        TargetRelationName: targetRelationName,
        TargetSchemaName: options?.TargetSchemaName,
        QuoteIdent: options?.QuoteIdent,
    });
}

function collectISAParentMap(
    entityInfo: EntityInfo,
    entityByID?: (id: string) => EntityInfo | undefined
): Map<string, EntityInfo> | undefined {
    if (!entityInfo.ParentID) {
        return undefined;
    }
    const map = new Map<string, EntityInfo>();
    let current: EntityInfo | undefined = entityInfo;
    while (current?.ParentID) {
        const normId = NormalizeUUID(current.ParentID);
        if (map.has(normId)) {
            break;
        }
        const parent: EntityInfo | undefined =
            entityByID?.(current.ParentID) ?? current.ParentEntityInfo ?? undefined;
        if (!parent) {
            break;
        }
        map.set(normId, parent);
        current = parent;
    }
    return map.size > 0 ? map : undefined;
}

/**
 * Classifies one {@link RowLevelSecurityFilterInfo} record across BOTH SQL Server and PostgreSQL,
 * aggregating across all bound entities (taking the most restrictive layer `Application > View > Native`).
 *
 * Used by both CodeGenLib (on every run) and `MJRowLevelSecurityFilterEntityServer` (on save).
 */
export function ClassifyRLSFilterRecord(
    filter: Pick<RowLevelSecurityFilterInfo, 'FilterText' | 'PlatformVariants'>,
    boundEntities: readonly EntityInfo[],
    catalog: RLSFilterCatalog,
    analyzedAt?: string
): IRowLevelSecurityEnforcementAnalysis {
    const timestamp = analyzedAt ?? new Date().toISOString();
    const entitiesById = new Map<string, EntityInfo>();
    for (const e of boundEntities) {
        if (e.ID) {
            entitiesById.set(NormalizeUUID(e.ID), e);
        }
    }

    const targets: Array<RLSFilterEntitySchema | null> = boundEntities.length > 0
        ? boundEntities.map(e => {
            const fromCatalog = catalog.Entities.find(ce => ce.EntityName.toLowerCase() === e.Name.toLowerCase());
            return fromCatalog ?? BuildRLSFilterEntitySchema(e, entitiesById);
        })
        : [null];

    const classifyPlatform = (platform: RLSFilterPlatform): IRowLevelSecurityPlatformClassification => {
        const sqlText = GetEffectiveRLSFilterTextForPlatform(filter, platform);
        const perTarget = targets.map(schema =>
            ClassifyRowLevelSecurityFilterForPlatform(sqlText, platform, schema, catalog)
        );
        return mergePlatformClassifications(platform, perTarget);
    };

    return {
        ClassifierVersion: RLS_FILTER_CLASSIFIER_VERSION,
        AnalyzedAt: timestamp,
        Platforms: {
            sqlserver: classifyPlatform('sqlserver'),
            postgresql: classifyPlatform('postgresql'),
        },
        ...(boundEntities.length > 0 ? { BoundEntities: boundEntities.map(e => e.Name).sort((a, b) => a.localeCompare(b)) } : {}),
    };
}

/**
 * Generic rollout switch evaluator (`off` / `sensitive` / `all` + per-entity overrides)
 * enforcing the bootstrap-entity lockout guard (`MJ: Users`, `MJ: User Roles`) and surfacing a
 * warning when an enabled entity (including `EntityOverrides[name] = 'on'`) classifies as
 * `'Application'` (S5).
 */
export function EvaluateRLSEntityRollout(
    entity: Pick<EntityInfo, 'Name'>,
    config: RLSEnforcementRolloutConfig,
    sensitiveEntities: ReadonlySet<string> = SENSITIVE_RLS_ENTITY_NAMES,
    effectiveLayer?: RLSFilterEnforcementLayer
): RLSEntityRolloutDecision {
    const override = config.EntityOverrides?.[entity.Name];
    if (IsRLSHelperViewSourceEntity(entity.Name)) {
        const excludedReason =
            `Excluded: entity '${entity.Name}' is a core RLS helper-view or record-access infrastructure table ` +
            `that cannot receive user-row DB RLS enforcement in mode '${config.Mode}' or via EntityOverrides.`;
        return {
            Enabled: false,
            Reason: excludedReason,
            ...(override === 'on' ? { Warning: excludedReason } : {}),
        };
    }

    let enabled = false;
    let reason = `Rollout mode is '${config.Mode}'.`;

    if (override === 'off') {
        enabled = false;
        reason = `Explicitly disabled via EntityOverrides['${entity.Name}'] = 'off'.`;
    } else if (override === 'on') {
        enabled = true;
        reason = `Explicitly enabled via EntityOverrides['${entity.Name}'] = 'on'.`;
    } else if (config.Mode === 'all') {
        enabled = true;
        reason = `Enabled by rollout mode 'all'.`;
    } else if (config.Mode === 'sensitive') {
        enabled = sensitiveEntities.has(entity.Name);
        reason = enabled
            ? `Enabled by rollout mode 'sensitive' (entity is in the sensitive entity set).`
            : `Not enabled: rollout mode is 'sensitive' and entity is outside the sensitive entity set.`;
    } else {
        enabled = false;
        reason = `Disabled: rollout mode is 'off'.`;
    }

    if (enabled) {
        // Carry-over Item 5: never enable database RLS on cold-boot bootstrap entities unless explicitly opted in.
        AssertEntityEligibleForRLSEnforcement(entity.Name, config);
    }

    let warning: string | undefined;
    if (enabled && effectiveLayer === 'Application') {
        warning =
            `Entity '${entity.Name}' is enabled for database RLS enforcement (${reason}), ` +
            `but its effective enforcement layer is 'Application' — database enforcement cannot cover its 'Application'-layer filter(s).`;
    }

    return {
        Enabled: enabled,
        Reason: reason,
        ...(warning ? { Warning: warning } : {}),
    };
}

interface CatalogCompileCache {
    readonly EntitySchemaByLowerName: Map<string, RLSFilterEntitySchema>;
    readonly ClassificationByKey: Map<string, IRowLevelSecurityPlatformClassification>;
    readonly RewriteByKey: Map<string, ReturnType<typeof RewriteFilterForNativeEnforcement>>;
    readonly PgCycleGraphByEntities: WeakMap<
        readonly EntityInfo[],
        WeakMap<
            ReadonlyMap<string, RowLevelSecurityFilterInfo>,
            {
                readonly Lookup: ReadonlyMap<string, string>;
                readonly ReadGraph: ReadonlyMap<string, ReadonlySet<string>>;
            }
        >
    >;
}

const CATALOG_COMPILE_CACHE = new WeakMap<RLSFilterCatalog, CatalogCompileCache>();

function getCatalogCompileCache(catalog: RLSFilterCatalog): CatalogCompileCache {
    let cache = CATALOG_COMPILE_CACHE.get(catalog);
    if (!cache) {
        const entitySchemaByLowerName = new Map<string, RLSFilterEntitySchema>();
        for (const ce of catalog.Entities) {
            entitySchemaByLowerName.set(ce.EntityName.toLowerCase(), ce);
        }
        cache = {
            EntitySchemaByLowerName: entitySchemaByLowerName,
            ClassificationByKey: new Map(),
            RewriteByKey: new Map(),
            PgCycleGraphByEntities: new WeakMap(),
        };
        CATALOG_COMPILE_CACHE.set(catalog, cache);
    }
    return cache;
}

function getOrBuildEntitySchema(
    entity: EntityInfo,
    catalog: RLSFilterCatalog,
    cache: CatalogCompileCache
): RLSFilterEntitySchema {
    return cache.EntitySchemaByLowerName.get(entity.Name.toLowerCase()) ?? BuildRLSFilterEntitySchema(entity);
}

function classifyFilterCached(
    rawSQL: string,
    platform: RLSFilterPlatform,
    entitySchema: RLSFilterEntitySchema,
    catalog: RLSFilterCatalog,
    cache: CatalogCompileCache
): IRowLevelSecurityPlatformClassification {
    const key = `${platform}\u0000${entitySchema.EntityName.toLowerCase()}\u0000${rawSQL}`;
    let cached = cache.ClassificationByKey.get(key);
    if (!cached) {
        cached = ClassifyRowLevelSecurityFilterForPlatform(rawSQL, platform, entitySchema, catalog);
        cache.ClassificationByKey.set(key, cached);
    }
    return cached;
}

function rewriteFilterCached(
    rawSQL: string,
    platform: RLSFilterPlatform,
    entitySchema: RLSFilterEntitySchema,
    catalog: RLSFilterCatalog,
    preserveViews: boolean,
    cache: CatalogCompileCache
): ReturnType<typeof RewriteFilterForNativeEnforcement> {
    const key = `${platform}\u0000${preserveViews ? '1' : '0'}\u0000${entitySchema.EntityName.toLowerCase()}\u0000${rawSQL}`;
    let cached = cache.RewriteByKey.get(key);
    if (!cached) {
        cached = RewriteFilterForNativeEnforcement(rawSQL, platform, entitySchema, catalog, {
            PreserveViews: preserveViews,
        });
        cache.RewriteByKey.set(key, cached);
    }
    return cached;
}

/**
 * Computes `EffectiveLayer` for an entity without running SQL rewrites or PostgreSQL cross-entity
 * cycle detection (neither affects `EffectiveLayer`), deduplicating identical filters across roles
 * and operations via the catalog-scoped cache.
 */
function computeEntityEffectiveRLSLayer(
    entity: EntityInfo,
    permissions: readonly EntityPermissionInfo[],
    filtersById: ReadonlyMap<string, RowLevelSecurityFilterInfo>,
    entitySchema: RLSFilterEntitySchema,
    catalog: RLSFilterCatalog,
    platform: RLSFilterPlatform,
    cache: CatalogCompileCache
): RLSFilterEnforcementLayer {
    const entityPerms = permissions.filter(p => UUIDsEqual(p.EntityID, entity.ID));
    let effectiveLayer: RLSFilterEnforcementLayer = 'Native';

    for (const operation of ALL_RLS_OPERATIONS) {
        let opLayer: RLSFilterEnforcementLayer = 'Native';
        let opHasValidFilter = false;
        const seenFilterIds = new Set<string>();

        for (const perm of entityPerms) {
            if (!isOperationFlagSet(perm, operation) || isDenyPermission(perm)) {
                continue;
            }
            const filterId = getOperationFilterID(perm, operation);
            if (!filterId) {
                continue;
            }
            const normFilterId = NormalizeUUID(filterId);
            if (seenFilterIds.has(normFilterId)) {
                continue;
            }
            seenFilterIds.add(normFilterId);

            const filter = findFilterById(filtersById, filterId);
            if (!filter) {
                opLayer = 'Application';
                continue;
            }
            opHasValidFilter = true;
            const rawSQL = GetEffectiveRLSFilterTextForPlatform(filter, platform);
            const classification = classifyFilterCached(rawSQL, platform, entitySchema, catalog, cache);
            opLayer = MostRestrictiveRLSLayer(opLayer, classification.Layer);
            if (opLayer === 'Application') {
                break;
            }
        }

        if (opHasValidFilter) {
            effectiveLayer = MostRestrictiveRLSLayer(effectiveLayer, opLayer);
            if (effectiveLayer === 'Application') {
                return 'Application';
            }
        }
    }

    return effectiveLayer;
}

/**
 * Startup validation helper (S5): checks all configured RLS rollout entities at server startup and
 * logs a warning whenever an enabled entity (especially `EntityOverrides['...'] = 'on'`) has an
 * `'Application'`-layer filter that cannot be enforced by the database.
 */
export function ValidateRLSRolloutAtStartup(
    entities: readonly EntityInfo[],
    filters: readonly RowLevelSecurityFilterInfo[],
    rolloutConfig: RLSEnforcementRolloutConfig,
    platform: RLSFilterPlatform,
    warnFn: (message: string) => void = (msg) => LogError(`[RLS Enforcement Startup Warning] ${msg}`)
): string[] {
    const hasAnyOverrideOn = Object.values(rolloutConfig.EntityOverrides ?? {}).some(v => v === 'on');
    if (rolloutConfig.Mode === 'off' && !hasAnyOverrideOn) {
        return [];
    }

    let catalog: RLSFilterCatalog | null = null;
    let cache: CatalogCompileCache | null = null;
    let filtersById: Map<string, RowLevelSecurityFilterInfo> | null = null;

    const warnings: string[] = [];
    for (const entity of entities) {
        // Pre-check rollout eligibility (and bootstrap-entity guard) before classifying filters:
        // disabled entities cannot produce an Application-layer warning, so skipping them avoids
        // parsing hundreds of non-enforced entities on every startup and metadata refresh.
        const preDecision = EvaluateRLSEntityRollout(entity, rolloutConfig, SENSITIVE_RLS_ENTITY_NAMES);
        if (!preDecision.Enabled) {
            if (preDecision.Warning) {
                warnings.push(preDecision.Warning);
                warnFn(preDecision.Warning);
            }
            continue;
        }

        if (!catalog) {
            catalog = BuildRLSFilterCatalogFromMetadata(entities);
            cache = getCatalogCompileCache(catalog);
            filtersById = new Map<string, RowLevelSecurityFilterInfo>();
            for (const f of filters) {
                filtersById.set(NormalizeUUID(f.ID), f);
            }
        }

        const entitySchema = getOrBuildEntitySchema(entity, catalog, cache!);
        const effectiveLayer = computeEntityEffectiveRLSLayer(
            entity,
            entity.Permissions ?? [],
            filtersById!,
            entitySchema,
            catalog,
            platform,
            cache!
        );
        const decision = EvaluateRLSEntityRollout(entity, rolloutConfig, SENSITIVE_RLS_ENTITY_NAMES, effectiveLayer);
        if (decision.Warning) {
            warnings.push(decision.Warning);
            warnFn(decision.Warning);
        }
    }
    return warnings;
}

/**
 * Compiles all `EntityPermission` rows and attached `RowLevelSecurityFilter` definitions for an
 * entity into a normalized, platform-specific {@link RLSEntityEnforcementRules} bundle ready for
 * a database driver's DDL emitter.
 */
export function CompileRLSEntityEnforcementRules(
    entity: EntityInfo,
    permissions: readonly EntityPermissionInfo[],
    filtersById: ReadonlyMap<string, RowLevelSecurityFilterInfo>,
    catalog: RLSFilterCatalog,
    platform: RLSFilterPlatform,
    allEntities?: readonly EntityInfo[],
    extraDependentViews?: readonly RLSDependentViewRef[]
): RLSEntityEnforcementRules {
    const cache = getCatalogCompileCache(catalog);
    const entitySchema = getOrBuildEntitySchema(entity, catalog, cache);

    const entityPerms = permissions.filter(p => UUIDsEqual(p.EntityID, entity.ID));
    const operations: Record<RLSOperationType, RLSOperationEnforcementRule> = {
        Read: compileOperationRule('Read', entityPerms, filtersById, entitySchema, catalog, platform, cache),
        Create: compileOperationRule('Create', entityPerms, filtersById, entitySchema, catalog, platform, cache),
        Update: compileOperationRule('Update', entityPerms, filtersById, entitySchema, catalog, platform, cache),
        Delete: compileOperationRule('Delete', entityPerms, filtersById, entitySchema, catalog, platform, cache),
    };

    // Detect N-hop mutual policy cycles (e.g. Conversation <-> ConversationDetail <-> ConversationDetailRating)
    // on PostgreSQL so cyclic policies use SECURITY DEFINER helpers and never trigger plan-time
    // `infinite recursion detected in policy for relation ...`, while non-cyclic cross-table
    // references remain inline policies (preserving fail-closed cross-table intersection).
    if (platform === 'postgresql' && allEntities && allEntities.length > 0) {
        applyCrossEntityCycleHelpers(entity, operations, filtersById, catalog, allEntities, cache);
    }

    const opList = ALL_RLS_OPERATIONS.map(op => operations[op]);
    const hasAnyRLSFilter = opList.some(op => op.HasAnyFilter);
    let effectiveLayer: RLSFilterEnforcementLayer = 'Native';
    const nativeOps: RLSOperationType[] = [];
    const viewOps: RLSOperationType[] = [];
    const appLayerOnlyOps: RLSOperationType[] = [];
    const baseColsUsed = new Set<string>();
    const parentJoins = new Set<string>();
    const indexMap = new Map<
        string,
        {
            SchemaName: string;
            TableName: string;
            Columns: Set<string>;
            HighPriorityColumns: Set<string>;
            Reason: string;
        }
    >();
    let requiresSelfRefHelper = false;

    for (const op of opList) {
        if (op.HasAnyFilter) {
            effectiveLayer = MostRestrictiveRLSLayer(effectiveLayer, op.EffectiveLayer);
        }
        if (op.EffectiveLayer === 'Native') {
            nativeOps.push(op.Operation);
        } else if (op.EffectiveLayer === 'View') {
            viewOps.push(op.Operation);
            // View wrappers enforce SELECT reads only; write ops classified as View remain app-layer enforced.
            if (WRITE_RLS_OPERATIONS.includes(op.Operation)) {
                appLayerOnlyOps.push(op.Operation);
            }
        } else {
            appLayerOnlyOps.push(op.Operation);
        }
        if (op.RequiresSelfReferenceHelper) {
            requiresSelfRefHelper = true;
        }
        for (const clause of op.FilteredRoles) {
            for (const c of clause.Classification.BaseTableColumnsUsed) {
                baseColsUsed.add(c);
            }
            for (const p of clause.Classification.RequiredParentJoins) {
                parentJoins.add(p);
            }
            for (const idx of clause.Classification.RequiredIndexes) {
                const indexableCols = idx.Columns.filter(col =>
                    isIndexableRLSKeyColumn(idx.SchemaName, idx.TableName, col, allEntities ?? [entity])
                );
                if (indexableCols.length === 0) {
                    continue;
                }
                const key = `${idx.SchemaName.toLowerCase()}.${idx.TableName.toLowerCase()}`;
                let entry = indexMap.get(key);
                if (!entry) {
                    entry = {
                        SchemaName: idx.SchemaName,
                        TableName: idx.TableName,
                        Columns: new Set<string>(),
                        HighPriorityColumns: new Set<string>(),
                        Reason: idx.Reason,
                    };
                    indexMap.set(key, entry);
                }
                // Preserve any column that SQLParser explicitly elevated to leading position via
                // HighPriorityColumns ahead of default selectivity order (e.g. correlated join keys).
                if (indexableCols.length > 1) {
                    const defaultLead = OrderRLSIndexColumnsBySelectivity(indexableCols)[0]?.toLowerCase();
                    if (defaultLead && indexableCols[0].toLowerCase() !== defaultLead) {
                        entry.HighPriorityColumns.add(indexableCols[0].toLowerCase());
                    }
                }
                for (const col of indexableCols) {
                    entry.Columns.add(col);
                }
            }
        }
    }

    if (parentJoins.size > 0) {
        const pk = entity.FirstPrimaryKey?.Name ?? 'ID'; // first-pk-ok: IS-A parent-child join uses MJ single-column shared primary key
        baseColsUsed.add(pk);
    }

    const requiredIndexes: RLSFilterRequiredIndex[] = [...indexMap.values()]
        .map(entry => ({
            SchemaName: entry.SchemaName,
            TableName: entry.TableName,
            Columns: OrderRLSIndexColumnsBySelectivity(
                [...entry.Columns],
                entry.HighPriorityColumns.size > 0 ? entry.HighPriorityColumns : undefined
            ),
            Reason: entry.Reason,
        }))
        .sort((a, b) => `${a.SchemaName}.${a.TableName}`.localeCompare(`${b.SchemaName}.${b.TableName}`));

    const dependentViews = FindDependentViewsForEntity(entity, allEntities ?? [entity], extraDependentViews);

    return {
        Platform: platform,
        EntityName: entity.Name,
        SchemaName: entity.SchemaName,
        BaseTable: entity.BaseTable,
        BaseView: entity.BaseView,
        EntitySchema: entitySchema,
        Catalog: catalog,
        Operations: operations,
        NativeOperations: nativeOps,
        ViewOperations: viewOps,
        AppLayerOnlyOperations: appLayerOnlyOps,
        DependentViews: dependentViews,
        HasAnyRLSFilter: hasAnyRLSFilter,
        EffectiveLayer: effectiveLayer,
        BaseTableColumnsUsed: [...baseColsUsed].sort((a, b) => a.localeCompare(b)),
        RequiredParentJoins: [...parentJoins].sort((a, b) => a.localeCompare(b)),
        RequiredIndexes: requiredIndexes,
        RequiresSelfReferenceHelper: requiresSelfRefHelper,
    };
}

/**
 * Generic end-to-end DDL generation orchestrator (B2 per-operation native retention, B3 dependent
 * views, S5 Application warning):
 * 1. Compiles the entity's RLS rules per operation.
 * 2. Checks the rollout switch (`off` / `sensitive` / `all` + overrides + bootstrap guard).
 * 3. Emits native base-table enforcement for every `'Native'` operation AND a filtered view wrapper
 *    whenever `Read` classifies as `'View'` (preserving native write policies alongside a Read view
 *    wrapper instead of downgrading the entire entity!).
 */
export function GenerateEntityRLSEnforcementPlan(
    driver: IRowLevelSecurityEnforcementDriver,
    entity: EntityInfo,
    permissions: readonly EntityPermissionInfo[],
    filtersById: ReadonlyMap<string, RowLevelSecurityFilterInfo>,
    catalog: RLSFilterCatalog,
    rolloutConfig: RLSEnforcementRolloutConfig,
    options?: RLSEnforcementDDLOptions,
    allEntities?: readonly EntityInfo[]
): RLSEntityDDLPlan {
    const platform: RLSFilterPlatform = driver.Platform === 'postgresql' ? 'postgresql' : 'sqlserver';
    const rules = CompileRLSEntityEnforcementRules(
        entity,
        permissions,
        filtersById,
        catalog,
        platform,
        allEntities,
        options?.ExtraDependentViews
    );
    const rollout = EvaluateRLSEntityRollout(entity, rolloutConfig, SENSITIVE_RLS_ENTITY_NAMES, rules.EffectiveLayer);
    const ruleHash = ComputeRLSEntityRuleHash(rules, options?.BypassRoleName ?? DEFAULT_RLS_BYPASS_ROLE);

    if (!rollout.Enabled || IsRLSHelperViewSourceEntity(entity.Name)) {
        return {
            EntityName: entity.Name,
            Platform: platform,
            Enabled: false,
            RolloutReason: rollout.Reason,
            EffectiveLayer: rules.EffectiveLayer,
            NativeOperations: rules.NativeOperations,
            AppLayerOnlyOperations: rules.AppLayerOnlyOperations,
            EnforcementDDL: '',
            IndexDDL: '',
            RuleHash: ruleHash,
            Rules: rules,
            ...(rollout.Warning ? { Warning: rollout.Warning } : {}),
        };
    }

    const isSensitiveStrictDenyOnly =
        SENSITIVE_RLS_ENTITY_NAMES.has(entity.Name) &&
        (rules.Operations.Read.HasAnyGrant ||
            rules.Operations.Create.HasAnyGrant ||
            rules.Operations.Update.HasAnyGrant ||
            rules.Operations.Delete.HasAnyGrant);
    if (!rules.HasAnyRLSFilter && !isSensitiveStrictDenyOnly) {
        return {
            EntityName: entity.Name,
            Platform: platform,
            Enabled: false,
            RolloutReason: `Entity '${entity.Name}' has no attached Row-Level Security filters; skipping DB RLS DDL.`,
            EffectiveLayer: 'Native',
            NativeOperations: rules.NativeOperations,
            AppLayerOnlyOperations: [],
            EnforcementDDL: '',
            IndexDDL: '',
            RuleHash: ruleHash,
            Rules: rules,
        };
    }

    const warnings: string[] = [];
    if (rollout.Warning) {
        warnings.push(rollout.Warning);
    }

    // Per-operation retention (B2):
    // - Emit native base-table policies for every operation whose EffectiveLayer === 'Native'
    //   (provided at least one native operation has a filter OR all 4 ops are Native).
    // - Emit View wrapper for Read whenever Read's EffectiveLayer === 'View' (preserving any
    //   native write policies that were emitted on the base table!).
    const hasNativeOpsToEnforce =
        rules.NativeOperations.length > 0 &&
        (rules.EffectiveLayer === 'Native' ||
            rules.NativeOperations.some(op => rules.Operations[op].HasAnyFilter || WRITE_RLS_OPERATIONS.includes(op)));
    const needsReadViewWrapper = rules.Operations.Read.EffectiveLayer === 'View';

    const ddlParts: string[] = [];

    if (rules.EffectiveLayer === 'Application' && !hasNativeOpsToEnforce && !needsReadViewWrapper) {
        return {
            EntityName: entity.Name,
            Platform: platform,
            Enabled: true,
            RolloutReason: rollout.Reason,
            EffectiveLayer: 'Application',
            NativeOperations: [],
            AppLayerOnlyOperations: rules.AppLayerOnlyOperations,
            EnforcementDDL: '',
            IndexDDL: '',
            RuleHash: ruleHash,
            Rules: rules,
            Warning:
                warnings.join(' ') ||
                `Entity '${entity.Name}' is enabled for database RLS enforcement on ${platform}, ` +
                `but its filter(s) classified as 'Application' and cannot be enforced by the database.`,
        };
    }

    const resolvedOptions: RLSEnforcementDDLOptions = {
        ...options,
        ...(options?.AllEntities ?? allEntities ? { AllEntities: options?.AllEntities ?? allEntities } : {}),
    };

    if (hasNativeOpsToEnforce) {
        const nativeDDL = driver.GenerateNativeEnforcement(entity, rules, {
            ...resolvedOptions,
            NativeOperations: rules.NativeOperations,
            RuleHash: ruleHash,
        });
        if (nativeDDL.trim().length > 0) {
            ddlParts.push(nativeDDL);
        }
    }

    if (needsReadViewWrapper) {
        const viewDDL = driver.GenerateViewWrapper(entity, rules, {
            ...resolvedOptions,
            KeepNativeWritePolicies: hasNativeOpsToEnforce,
            RuleHash: ruleHash,
        });
        if (viewDDL.trim().length > 0) {
            ddlParts.push(viewDDL);
        }
    }

    if (rules.AppLayerOnlyOperations.length > 0 && !rollout.Warning) {
        warnings.push(
            `Entity '${entity.Name}' on ${platform}: operation(s) [${rules.AppLayerOnlyOperations.join(', ')}] ` +
            `cannot be enforced natively on the base table and remain application-layer enforced.`
        );
    }

    const indexDDL = driver.GenerateRequiredIndexes(entity, rules, options?.ExistingIndexSignatures);
    const separator = platform === 'sqlserver' ? '\nGO\n' : '\n\n';

    return {
        EntityName: entity.Name,
        Platform: platform,
        Enabled: true,
        RolloutReason: rollout.Reason,
        EffectiveLayer: rules.EffectiveLayer,
        NativeOperations: hasNativeOpsToEnforce ? rules.NativeOperations : [],
        AppLayerOnlyOperations: rules.AppLayerOnlyOperations,
        EnforcementDDL: ddlParts.join(separator),
        IndexDDL: indexDDL,
        RuleHash: ruleHash,
        Rules: rules,
        ...(warnings.length > 0 ? { Warning: warnings.join(' ') } : {}),
    };
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Mirrors `EntityPermissionInfo.IsDeny` safely even on plain object mocks. */
const NON_INDEXABLE_LOB_TYPES = new Set<string>([
    'text',
    'ntext',
    'image',
    'xml',
    'json',
    'jsonb',
    'geography',
    'geometry',
    'bytea',
]);

const BOUNDED_STRING_OR_BINARY_TYPES = new Set<string>([
    'nvarchar',
    'nchar',
    'varchar',
    'char',
    'varbinary',
    'binary',
    'character varying',
]);

/** Max UTF-16 character length safe inside a SQL Server B-tree index key (1700-byte limit; 450 * 2 = 900 bytes). */
const MAX_INDEXABLE_STRING_LENGTH = 450;

/**
 * Returns `false` for unbounded LOB / `(MAX)` / oversized string columns (such as `NVARCHAR(MAX)`
 * `AdditionalData` JSON columns) that cannot serve as B-tree index keys on SQL Server (Error 1919)
 * or risk exceeding PostgreSQL's 2704-byte btree tuple limit.
 */
function isIndexableRLSKeyColumn(
    schemaName: string,
    tableName: string,
    columnName: string,
    entities: readonly EntityInfo[]
): boolean {
    const sLower = schemaName.trim().toLowerCase();
    const tLower = tableName.trim().toLowerCase();
    const cLower = columnName.trim().toLowerCase();
    const targetEntity = entities.find(
        e => (e.SchemaName ?? '').trim().toLowerCase() === sLower &&
             (e.BaseTable ?? '').trim().toLowerCase() === tLower
    );
    const field = targetEntity?.Fields?.find(f => (f.Name ?? '').trim().toLowerCase() === cLower);
    if (!field) {
        return true;
    }
    const rawType = (field.Type ?? '').trim().toLowerCase();
    if (NON_INDEXABLE_LOB_TYPES.has(rawType)) {
        return false;
    }
    const fullType = (field.SQLFullType ?? '').trim().toLowerCase();
    if (fullType.includes('(max)')) {
        return false;
    }
    if (BOUNDED_STRING_OR_BINARY_TYPES.has(rawType)) {
        if (typeof field.Length === 'number' && (field.Length < 0 || field.Length > MAX_INDEXABLE_STRING_LENGTH)) {
            return false;
        }
    }
    return true;
}

function isDenyPermission(perm: EntityPermissionInfo): boolean {
    if (typeof perm.IsDeny === 'boolean') {
        return perm.IsDeny;
    }
    return (perm.Type || 'Allow').trim().toLowerCase() === 'deny';
}

/**
 * Builds the directed table-reference graph of PostgreSQL `Read` RLS policies across `allEntities`
 * and marks any operation on `entity` whose referenced tables can transitively reach
 * `entity.BaseTable` (cycle length >= 1) with `RequiresSelfReferenceHelper = true`.
 *
 * Non-cyclic cross-table references (e.g. `A -> B` where `B` cannot reach `A`) are intentionally
 * left with `RequiresSelfReferenceHelper = false` so PostgreSQL keeps them as inline policies.
 */
function getOrBuildPgReadCycleGraph(
    filtersById: ReadonlyMap<string, RowLevelSecurityFilterInfo>,
    catalog: RLSFilterCatalog,
    allEntities: readonly EntityInfo[],
    cache: CatalogCompileCache
): {
    readonly Lookup: ReadonlyMap<string, string>;
    readonly ReadGraph: ReadonlyMap<string, ReadonlySet<string>>;
} {
    let byFilters = cache.PgCycleGraphByEntities.get(allEntities);
    if (!byFilters) {
        byFilters = new WeakMap();
        cache.PgCycleGraphByEntities.set(allEntities, byFilters);
    }
    const existing = byFilters.get(filtersById);
    if (existing) {
        return existing;
    }

    const defaultSchema = catalog.DefaultSchema ?? '__mj';
    const lookup = buildObjectToTableKeyMap(allEntities, defaultSchema);
    const readGraph = new Map<string, Set<string>>();

    for (const other of allEntities) {
        const otherKey = canonicalTableKey(other.SchemaName, other.BaseTable, defaultSchema);
        if (!otherKey) {
            continue;
        }
        const readFilterIds = new Set<string>();
        for (const perm of other.Permissions ?? []) {
            if (!isDenyPermission(perm) && perm.CanRead && perm.ReadRLSFilterID) {
                readFilterIds.add(NormalizeUUID(perm.ReadRLSFilterID));
            }
        }
        if (readFilterIds.size === 0) {
            continue;
        }
        const otherSchema = getOrBuildEntitySchema(other, catalog, cache);
        let edges = readGraph.get(otherKey);
        if (!edges) {
            edges = new Set<string>();
            readGraph.set(otherKey, edges);
        }
        for (const filterId of readFilterIds) {
            const filter = findFilterById(filtersById, filterId);
            if (!filter) {
                continue;
            }
            const rawSQL = GetEffectiveRLSFilterTextForPlatform(filter, 'postgresql');
            const classification = classifyFilterCached(rawSQL, 'postgresql', otherSchema, catalog, cache);
            collectReferencedTableKeys(classification, lookup, defaultSchema, edges);
        }
    }

    const built = { Lookup: lookup, ReadGraph: readGraph };
    byFilters.set(filtersById, built);
    return built;
}

function applyCrossEntityCycleHelpers(
    entity: EntityInfo,
    operations: Record<RLSOperationType, RLSOperationEnforcementRule>,
    filtersById: ReadonlyMap<string, RowLevelSecurityFilterInfo>,
    catalog: RLSFilterCatalog,
    allEntities: readonly EntityInfo[],
    cache: CatalogCompileCache
): void {
    const defaultSchema = catalog.DefaultSchema ?? '__mj';
    const targetTableKey = canonicalTableKey(entity.SchemaName, entity.BaseTable, defaultSchema);
    if (!targetTableKey) {
        return;
    }

    // Only build/consult the cross-entity graph if at least one operation on `entity` references
    // another table and isn't already marked for a self-reference helper.
    const hasCandidateRule = ALL_RLS_OPERATIONS.some((op) => {
        const rule = operations[op];
        return !rule.RequiresSelfReferenceHelper && rule.FilteredRoles.length > 0;
    });
    if (!hasCandidateRule) {
        return;
    }

    // Build lookup + outgoing Read-policy edges once per (catalog, allEntities, filtersById) batch
    // instead of re-classifying every entity's filters O(N^2) times across all 600+ entities.
    // `canReachTargetTable` stops immediately upon encountering `targetTableKey` without ever
    // traversing outgoing edges from `targetTableKey`, so sharing `readGraph` is exact.
    const { Lookup: lookup, ReadGraph: readGraph } = getOrBuildPgReadCycleGraph(
        filtersById,
        catalog,
        allEntities,
        cache
    );

    const opDirectTargets = new Map<RLSOperationType, Set<string>>();
    let anyCandidateOp = false;
    for (const op of ALL_RLS_OPERATIONS) {
        const rule = operations[op];
        if (rule.RequiresSelfReferenceHelper || rule.FilteredRoles.length === 0) {
            continue;
        }
        const targets = new Set<string>();
        for (const clause of rule.FilteredRoles) {
            collectReferencedTableKeys(clause.Classification, lookup, defaultSchema, targets);
        }
        if (targets.size > 0) {
            opDirectTargets.set(op, targets);
            anyCandidateOp = true;
        }
    }
    if (!anyCandidateOp) {
        return;
    }

    // For each candidate operation on `entity`, BFS from its direct targets over `readGraph`.
    // If `targetTableKey` is reachable, `entity` participates in a mutual policy cycle.
    for (const [op, directTargets] of opDirectTargets.entries()) {
        if (canReachTargetTable(directTargets, targetTableKey, readGraph)) {
            operations[op] = {
                ...operations[op],
                RequiresSelfReferenceHelper: true,
            };
        }
    }
}

function canonicalTableKey(
    schemaName: string | null | undefined,
    tableName: string | null | undefined,
    defaultSchema: string
): string | null {
    const t = (tableName ?? '').trim().toLowerCase();
    if (!t) {
        return null;
    }
    const s = (schemaName ?? '').trim().toLowerCase() || defaultSchema.trim().toLowerCase();
    return `${s}.${t}`;
}

function buildObjectToTableKeyMap(
    entities: readonly EntityInfo[],
    defaultSchema: string
): ReadonlyMap<string, string> {
    const map = new Map<string, string>();
    const defSchema = defaultSchema.trim().toLowerCase();
    for (const e of entities) {
        const key = canonicalTableKey(e.SchemaName, e.BaseTable, defSchema);
        if (!key) {
            continue;
        }
        const s = (e.SchemaName ?? '').trim().toLowerCase() || defSchema;
        const bt = (e.BaseTable ?? '').trim().toLowerCase();
        map.set(`${s}.${bt}`, key);
        if (!map.has(bt)) {
            map.set(bt, key);
        }
        const bv = (e.BaseView ?? '').trim().toLowerCase();
        if (bv) {
            map.set(`${s}.${bv}`, key);
            if (!map.has(bv)) {
                map.set(bv, key);
            }
        }
        for (const abv of e.AlternateBaseViews ?? []) {
            if (abv.IsUsable && abv.ViewName) {
                const as = (abv.EffectiveSchemaName ?? e.SchemaName ?? '').trim().toLowerCase() || defSchema;
                const av = abv.ViewName.trim().toLowerCase();
                map.set(`${as}.${av}`, key);
                if (!map.has(av)) {
                    map.set(av, key);
                }
            }
        }
    }
    return map;
}

function collectReferencedTableKeys(
    classification: IRowLevelSecurityPlatformClassification,
    lookup: ReadonlyMap<string, string>,
    defaultSchema: string,
    out: Set<string>
): void {
    const defSchema = defaultSchema.trim().toLowerCase();
    for (const obj of classification.ReferencedObjects) {
        const nameLower = obj.Name.trim().toLowerCase();
        const schemaLower = (obj.Schema ?? '').trim().toLowerCase() || defSchema;
        const resolved = lookup.get(`${schemaLower}.${nameLower}`) ?? lookup.get(nameLower);
        if (resolved) {
            out.add(resolved);
        }
    }
    for (const parentJoin of classification.RequiredParentJoins) {
        const norm = parentJoin.trim().toLowerCase();
        const resolved = lookup.get(norm) ?? norm;
        if (resolved) {
            out.add(resolved);
        }
    }
}

function canReachTargetTable(
    startNodes: ReadonlySet<string>,
    targetKey: string,
    graph: ReadonlyMap<string, ReadonlySet<string>>
): boolean {
    const visited = new Set<string>();
    const queue: string[] = [];
    for (const s of startNodes) {
        if (s === targetKey) {
            return true;
        }
        if (!visited.has(s)) {
            visited.add(s);
            queue.push(s);
        }
    }
    while (queue.length > 0) {
        const current = queue.shift()!;
        const nextNodes = graph.get(current);
        if (!nextNodes) {
            continue;
        }
        for (const nxt of nextNodes) {
            if (nxt === targetKey) {
                return true;
            }
            if (!visited.has(nxt)) {
                visited.add(nxt);
                queue.push(nxt);
            }
        }
    }
    return false;
}

function compileOperationRule(
    operation: RLSOperationType,
    entityPerms: readonly EntityPermissionInfo[],
    filtersById: ReadonlyMap<string, RowLevelSecurityFilterInfo>,
    entitySchema: RLSFilterEntitySchema,
    catalog: RLSFilterCatalog,
    platform: RLSFilterPlatform,
    cache: CatalogCompileCache
): RLSOperationEnforcementRule {
    const deniedRoleMap = new Map<string, string>();
    const exemptRoleMap = new Map<string, string>();
    const filteredRoles: RLSRoleFilterClause[] = [];
    let effectiveLayer: RLSFilterEnforcementLayer = 'Native';
    let requiresSelfRefHelper = false;

    for (const perm of entityPerms) {
        const flagSet = isOperationFlagSet(perm, operation);
        if (!flagSet) {
            continue;
        }
        const roleId = NormalizeUUID(perm.RoleID);
        const roleName = perm.Role && perm.Role.trim().length > 0 ? perm.Role.trim() : roleId;

        // B1: Mirror EntityInfo.GetUserPermisions & UserExemptFromRowLevelSecurity:
        // On a Deny row, a set Can* flag means DENY, never a grant or exemption.
        if (isDenyPermission(perm)) {
            if (!deniedRoleMap.has(roleId)) {
                deniedRoleMap.set(roleId, roleName);
            }
            continue;
        }

        const filterId = getOperationFilterID(perm, operation);
        if (!filterId) {
            if (!exemptRoleMap.has(roleId)) {
                exemptRoleMap.set(roleId, roleName);
            }
            continue;
        }

        const filter = findFilterById(filtersById, filterId);
        if (!filter) {
            // Fail closed: permission references a missing filter ID -> classify as Application so we never over-expose.
            effectiveLayer = 'Application';
            continue;
        }

        const rawSQL = GetEffectiveRLSFilterTextForPlatform(filter, platform);
        const classification = classifyFilterCached(rawSQL, platform, entitySchema, catalog, cache);
        effectiveLayer = MostRestrictiveRLSLayer(effectiveLayer, classification.Layer);
        if (classification.RequiresSelfReferenceHelper) {
            requiresSelfRefHelper = true;
        }

        const nativeRewritten = rewriteFilterCached(rawSQL, platform, entitySchema, catalog, false, cache);
        const viewRewritten = rewriteFilterCached(rawSQL, platform, entitySchema, catalog, true, cache);

        filteredRoles.push({
            RoleID: roleId,
            RoleName: roleName,
            FilterID: NormalizeUUID(filter.ID),
            FilterName: filter.Name ?? filter.ID,
            RawFilterText: rawSQL,
            RewrittenFilterSQL: nativeRewritten.SQL,
            ViewWrapperFilterSQL: viewRewritten.SQL,
            Classification: classification,
        });
    }

    const deniedRoleIDs = [...deniedRoleMap.keys()].sort((a, b) => a.localeCompare(b));
    const deniedRoles: RLSRoleRef[] = deniedRoleIDs.map(id => ({ RoleID: id, RoleName: deniedRoleMap.get(id) ?? id }));
    const exemptRoleIDs = [...exemptRoleMap.keys()].sort((a, b) => a.localeCompare(b));
    const exemptRoles: RLSRoleRef[] = exemptRoleIDs.map(id => ({ RoleID: id, RoleName: exemptRoleMap.get(id) ?? id }));
    filteredRoles.sort((a, b) => a.RoleID.localeCompare(b.RoleID));

    return {
        Operation: operation,
        DeniedRoleIDs: deniedRoleIDs,
        DeniedRoles: deniedRoles,
        ExemptRoleIDs: exemptRoleIDs,
        ExemptRoles: exemptRoles,
        FilteredRoles: filteredRoles,
        HasAnyFilter: filteredRoles.length > 0,
        HasAnyGrant: exemptRoleIDs.length > 0 || filteredRoles.length > 0,
        EffectiveLayer: effectiveLayer,
        RequiresSelfReferenceHelper: requiresSelfRefHelper,
    };
}

function isOperationFlagSet(perm: EntityPermissionInfo, op: RLSOperationType): boolean {
    switch (op) {
        case 'Read':
            return Boolean(perm.CanRead);
        case 'Create':
            return Boolean(perm.CanCreate);
        case 'Update':
            return Boolean(perm.CanUpdate);
        case 'Delete':
            return Boolean(perm.CanDelete);
    }
}

function getOperationFilterID(perm: EntityPermissionInfo, op: RLSOperationType): string | null {
    switch (op) {
        case 'Read':
            return perm.ReadRLSFilterID || null;
        case 'Create':
            return perm.CreateRLSFilterID || null;
        case 'Update':
            return perm.UpdateRLSFilterID || null;
        case 'Delete':
            return perm.DeleteRLSFilterID || null;
    }
}

function findFilterById(
    filtersById: ReadonlyMap<string, RowLevelSecurityFilterInfo>,
    filterId: string
): RowLevelSecurityFilterInfo | undefined {
    const normalized = NormalizeUUID(filterId);
    const direct = filtersById.get(normalized) ?? filtersById.get(filterId);
    if (direct) {
        return direct;
    }
    for (const f of filtersById.values()) {
        if (UUIDsEqual(f.ID, filterId)) {
            return f;
        }
    }
    return undefined;
}

function mergePlatformClassifications(
    platform: RLSFilterPlatform,
    results: readonly IRowLevelSecurityPlatformClassification[]
): IRowLevelSecurityPlatformClassification {
    if (results.length === 1) {
        return results[0];
    }

    let layer: RLSFilterEnforcementLayer = 'Native';
    const reasons: string[] = [];
    const tokens = new Set<string>();
    const baseCols = new Set<string>();
    const parentJoins = new Set<string>();
    const objectMap = new Map<string, IRowLevelSecurityPlatformClassification['ReferencedObjects'][number]>();
    const colMap = new Map<string, IRowLevelSecurityPlatformClassification['ReferencedColumns'][number]>();
    const rewriteMap = new Map<string, IRowLevelSecurityPlatformClassification['RewritableViews'][number]>();
    const indexMap = new Map<string, { SchemaName: string; TableName: string; Columns: Set<string>; Reason: string }>();
    let requiresSelfRefHelper = false;
    let isUnverified = false;

    for (const r of results) {
        layer = MostRestrictiveRLSLayer(layer, r.Layer);
        if (r.RequiresSelfReferenceHelper) {
            requiresSelfRefHelper = true;
        }
        if (r.IsUnverified) {
            isUnverified = true;
        }
        for (const reason of r.Reasons) {
            if (!reasons.includes(reason)) {
                reasons.push(reason);
            }
        }
        for (const t of r.Tokens) tokens.add(t);
        for (const c of r.BaseTableColumnsUsed) baseCols.add(c);
        for (const p of r.RequiredParentJoins) parentJoins.add(p);
        for (const o of r.ReferencedObjects) {
            objectMap.set(`${o.Kind}:${(o.Schema ?? '').toLowerCase()}.${o.Name.toLowerCase()}`, o);
        }
        for (const col of r.ReferencedColumns) {
            colMap.set(`${col.TargetScope}:${(col.TableOrAlias ?? '').toLowerCase()}.${col.Column.toLowerCase()}`, col);
        }
        for (const rw of r.RewritableViews) {
            rewriteMap.set(`${(rw.FromSchema ?? '').toLowerCase()}.${rw.FromName.toLowerCase()}`, rw);
        }
        for (const idx of r.RequiredIndexes) {
            const key = `${idx.SchemaName.toLowerCase()}.${idx.TableName.toLowerCase()}`;
            let entry = indexMap.get(key);
            if (!entry) {
                entry = { SchemaName: idx.SchemaName, TableName: idx.TableName, Columns: new Set<string>(), Reason: idx.Reason };
                indexMap.set(key, entry);
            }
            for (const c of idx.Columns) entry.Columns.add(c);
        }
    }

    return {
        Platform: platform,
        Layer: layer,
        Reasons: reasons,
        ReferencedObjects: [...objectMap.values()],
        ReferencedColumns: [...colMap.values()],
        Tokens: [...tokens],
        BaseTableColumnsUsed: [...baseCols].sort((a, b) => a.localeCompare(b)),
        RequiredParentJoins: [...parentJoins].sort((a, b) => a.localeCompare(b)),
        RewritableViews: [...rewriteMap.values()],
        RequiredIndexes: [...indexMap.values()]
            .map(e => ({
                SchemaName: e.SchemaName,
                TableName: e.TableName,
                Columns: OrderRLSIndexColumnsBySelectivity([...e.Columns]),
                Reason: e.Reason,
            }))
            .sort((a, b) => `${a.SchemaName}.${a.TableName}`.localeCompare(`${b.SchemaName}.${b.TableName}`)),
        RequiresSelfReferenceHelper: requiresSelfRefHelper,
        ...(isUnverified ? { IsUnverified: true } : {}),
    };
}
