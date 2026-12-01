/**
 * @fileoverview Unified visibility resolver (`ResolveVisibility`) for MemberJunction (U3 / D6).
 *
 * Answers `'Allowed' | 'Redacted' | 'Hidden'` plus deciding step across entity permissions, RLS,
 * FLS, registered {@link BaseVisibilityRule} policies (including MJ 6970 delegated artifacts),
 * derived-content origin walks, and audience intersection, emitting one batched
 * {@link VisibilityAuditEvent} per top-level call.
 *
 * @module @memberjunction/core
 */

import {
    EscapeSQLString,
    GetGlobalObjectStore,
    MJGlobal,
    NormalizeUUID,
    RequiresSubclass,
    UUIDSet,
} from '@memberjunction/global';
import { CompositeKey } from './compositeKey';
import { DatabaseProviderBase } from './databaseProviderBase';
import { EntityInfo, EntityPermissionType } from './entityInfo';
import type { IMetadataProvider, RunViewResult } from './interfaces';
import { LogError } from './logging';
import { UserInfo } from './securityInfo';
import { WellKnownUserSource } from './wellKnownUserSource';
import { RunView, type RunViewParams } from '../views/runView';
import { EvaluateContentOriginGate, GetContentFamilyLevel } from './visibilityContentOrigin';

/** Visibility outcome for one evaluated node. Strictly ordered: `Hidden` > `Redacted` > `Allowed`. */
export type VisibilityOutcome = 'Allowed' | 'Redacted' | 'Hidden';

/** Which pipeline step decided a node's final visibility outcome. */
export type VisibilityDecidingStep =
    | 'Allowed'
    | 'EntityPermission'
    | 'RowLevelSecurity'
    | 'FieldLevelSecurity'
    | 'RecordPermission'
    | 'DerivedContent'
    | 'DelegatedDocument'
    | 'AudienceIntersection'
    | 'Error';

/** Reference to one entity record evaluated by {@link ResolveVisibility}. */
export interface VisibilityNodeRef {
    readonly EntityName: string;
    readonly EntityID?: string;
    readonly RecordID: string;
}

/** Final visibility decision for one node. */
export interface VisibilityDecision {
    readonly Key: string;
    readonly Ref: VisibilityNodeRef;
    readonly Outcome: VisibilityOutcome;
    readonly DecidingStep: VisibilityDecidingStep;
    readonly HiddenFields?: readonly string[];
    readonly Reason?: string;
}

/** Per-node summary carried inside a batched {@link VisibilityAuditEvent}. */
export interface VisibilityAuditEntry {
    readonly Key: string;
    readonly EntityName: string;
    readonly RecordID: string;
    readonly Outcome: VisibilityOutcome;
    readonly DecidingStep: VisibilityDecidingStep;
}

/** Batched audit event emitted once per top-level {@link ResolveVisibility} call. */
export interface VisibilityAuditEvent {
    readonly Timestamp: Date;
    readonly Caller: string;
    readonly PrincipalIDs: readonly string[];
    readonly NodeCount: number;
    readonly AllowedCount: number;
    readonly RedactedCount: number;
    readonly HiddenCount: number;
    readonly Decisions: readonly VisibilityAuditEntry[];
}

/** Listener receiving batched {@link VisibilityAuditEvent} records. */
export type VisibilityAuditSink = (
    event: VisibilityAuditEvent,
    provider: IMetadataProvider,
    principals: readonly UserInfo[],
) => void | Promise<void>;

/** Per-node input handed to a {@link BaseVisibilityRule}. */
export interface VisibilityRuleInput {
    readonly Key: string;
    readonly Ref: VisibilityNodeRef;
    readonly Entity: EntityInfo;
    readonly CanonicalRecordID: string;
    readonly CurrentOutcome: VisibilityOutcome;
}

/** Outcome returned by a {@link BaseVisibilityRule} for one node. */
export interface VisibilityRuleOutcome {
    readonly Outcome: VisibilityOutcome;
    readonly DecidingStep?: VisibilityDecidingStep;
    readonly Reason?: string;
    readonly HiddenFields?: readonly string[];
}

/** Context handed to {@link BaseVisibilityRule.Evaluate}. */
export interface VisibilityRuleContext {
    /** Primary caller (first principal in {@link Principals}). */
    readonly Principal: UserInfo;
    /** Full distinct audience of principals that must all satisfy visibility. */
    readonly Principals: readonly UserInfo[];
    /** Metadata and RunView provider for all reads. */
    readonly Provider: IMetadataProvider;
    /** When `true`, `Proposed` concepts may be considered visible by concept provenance rules. */
    readonly IncludeProposed: boolean;
    /** Optional caller tag carried into audit events. */
    readonly Caller: string;
    /** Current recursion depth (`0` for top-level calls). */
    readonly Depth: number;
    /** Creates a {@link RunView} bound to {@link Provider}. */
    CreateRunView(): RunView;
    /** Canonical key matching the keys in the returned decision map. */
    NodeKey(ref: VisibilityNodeRef): string;
    /**
     * Recursively resolves visibility for upstream/origin nodes across the same {@link Principals}
     * without emitting a duplicate top-level audit event. Bounded by {@link MAX_VISIBILITY_DEPTH}.
     */
    ResolveSubNodes(
        refs: readonly VisibilityNodeRef[],
        overrides?: { SkipBaseRowCheck?: boolean; IncludeProposed?: boolean },
    ): Promise<ReadonlyMap<string, VisibilityDecision>>;
}

/** Options controlling {@link ResolveVisibility}. */
export interface ResolveVisibilityOptions {
    /** Metadata/data provider used for metadata lookups and RunView queries. */
    readonly Provider: IMetadataProvider;
    /** Caller identifier recorded in the visibility audit event (e.g. `'SearchEngine'`, `'GraphEngine'`). */
    readonly Caller?: string;
    /** When `true`, `Proposed` concepts are treated as visible by concept provenance rules. */
    readonly IncludeProposed?: boolean;
    /** Optional fields to evaluate against FLS across all principals (e.g. `['Name', 'Description', 'Specification']`). */
    readonly CheckFields?: readonly string[];
    /**
     * When `true`, assumes the caller already verified Step 1 (entity `CanRead` + base row RLS) for
     * the top-level nodes and proceeds straight to FLS, per-record rules, derived-content origin
     * checks, audience intersection, and audit logging. Never applies to recursive origin hops.
     */
    readonly SkipBaseRowCheck?: boolean;
    /**
     * When `true`, skips emitting a visibility audit event for this call (used internally for
     * recursive sub-node hops and available for low-level internal callers).
     */
    readonly SkipAuditLog?: boolean;
    /**
     * Optional `RunView` factory (defaults to `RunView.FromMetadataProvider`). Allows callers and
     * unit tests that inject a custom `RunView` wrapper to pass it cleanly into the core resolver.
     */
    readonly RunViewFactory?: (provider: IMetadataProvider) => RunView;
    /** Internal recursion depth counter (callers should omit). */
    readonly Depth?: number;
}

/** Audit log type name seeded in `metadata/audit-log-types/.visibility-audit-types.json`. */
export const VISIBILITY_AUDIT_LOG_TYPE_NAME = 'Visibility Evaluation';

/** Upper bound on recursive derived-content / provenance hops before failing closed. */
export const MAX_VISIBILITY_DEPTH = 6; // Accommodates concept -> chunk -> item -> root item -> ERD -> delegated artifact -> host record

const VISIBILITY_AUDIT_SINKS_STORE_KEY = '___MJ_VISIBILITY_AUDIT_SINKS___';

type GenericRow = Record<string, string | number | boolean | Date | null | undefined>;

interface NormalizedNodeItem {
    readonly Key: string;
    readonly Ref: VisibilityNodeRef;
    readonly Entity: EntityInfo | null;
    readonly CanonicalRecordID: string;
    readonly ParsedKey: CompositeKey | null;
}

/**
 * Pluggable code-only visibility rule for one entity (and optionally its IS-A subtypes),
 * registered via `@RegisterClass(BaseVisibilityRule, '<EntityName>')`.
 *
 * Rules can only narrow visibility (`Allowed` -> `Redacted` -> `Hidden`); they never widen past
 * entity permissions, RLS, or earlier rules.
 */
@RequiresSubclass()
export abstract class BaseVisibilityRule {
    /** When `true`, the rule also applies to IS-A descendant entities of its registered entity name. */
    public get MatchSubtypes(): boolean {
        return false;
    }

    /** Default deciding step reported when this rule narrows or hides a node. */
    public get DecidingStep(): VisibilityDecidingStep {
        return 'RecordPermission';
    }

    /**
     * Evaluate visibility for `nodes` across `ctx.Principals`. Any node omitted from the returned
     * map fails closed as `'Hidden'`.
     */
    public abstract Evaluate(
        nodes: readonly VisibilityRuleInput[],
        ctx: VisibilityRuleContext,
    ): Promise<Map<string, VisibilityRuleOutcome>>;
}

/**
 * Canonical node key for {@link ResolveVisibility} (`"<entityIdOrLowerName>|<normalizedRecordId>"`).
 * Matches the graph engine's key format when `entity.ID` is known so callers share identical keys.
 */
export function FormatVisibilityNodeKey(
    ref: VisibilityNodeRef,
    provider?: IMetadataProvider,
): string {
    const entity = safeEntityLookup(provider, ref.EntityName, ref.EntityID);
    const entityPart = entity?.ID
        ? NormalizeUUID(entity.ID)
        : ref.EntityID
          ? NormalizeUUID(ref.EntityID)
          : ref.EntityName.trim().toLowerCase();
    const recordPart = normalizeRecordIdPart(entity, ref.RecordID);
    return `${entityPart}|${recordPart}`;
}

/** Strictness rank: `Allowed` (0) < `Redacted` (1) < `Hidden` (2). */
export function VisibilityOutcomeSeverity(outcome: VisibilityOutcome): number {
    if (outcome === 'Hidden') return 2;
    if (outcome === 'Redacted') return 1;
    return 0;
}

/** Returns the stricter of two {@link VisibilityOutcome} values. */
export function IntersectVisibilityOutcomes(a: VisibilityOutcome, b: VisibilityOutcome): VisibilityOutcome {
    return VisibilityOutcomeSeverity(a) >= VisibilityOutcomeSeverity(b) ? a : b;
}

/** Registers a process-wide {@link VisibilityAuditSink} listener in `GetGlobalObjectStore()`. */
export function RegisterVisibilityAuditSink(sink: VisibilityAuditSink): () => void {
    const sinks = getVisibilityAuditSinksList();
    if (!sinks.includes(sink)) {
        sinks.push(sink);
    }
    return () => {
        const idx = sinks.indexOf(sink);
        if (idx >= 0) {
            sinks.splice(idx, 1);
        }
    };
}

/** Returns all currently registered {@link VisibilityAuditSink} listeners. */
export function GetVisibilityAuditSinks(): readonly VisibilityAuditSink[] {
    return [...getVisibilityAuditSinksList()];
}

/** Clears all registered {@link VisibilityAuditSink} listeners (intended for tests). */
export function ClearVisibilityAuditSinks(): void {
    getVisibilityAuditSinksList().length = 0;
}

/** Looks up the highest-priority registered {@link BaseVisibilityRule} for `entity` (or an IS-A ancestor with `MatchSubtypes = true`). */
export function ResolveVisibilityRuleForEntity(
    entity: EntityInfo,
    provider: IMetadataProvider,
): BaseVisibilityRule | null {
    const visited = new Set<string>();
    let current: EntityInfo | undefined = entity;
    let isSubtypeHop = false;
    while (current && !visited.has(current.ID)) {
        visited.add(current.ID);
        const reg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseVisibilityRule, current.Name);
        if (reg) {
            const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseVisibilityRule>(BaseVisibilityRule, current.Name);
            if (instance && (!isSubtypeHop || instance.MatchSubtypes)) {
                return instance;
            }
        }
        isSubtypeHop = true;
        current = current.ParentID ? safeEntityByID(provider, current.ParentID) : undefined;
    }
    return null;
}

/**
 * Unified visibility resolver for MemberJunction (U3 / D6).
 *
 * Evaluates entity permissions, RLS, FLS, per-record/domain rules (including MJ 6970 delegated
 * document permissions), derived-content provenance (content items, chunks, IS-A subtypes, and
 * graph concepts), and audience intersection across every principal in `principals`, then emits
 * one batched {@link VisibilityAuditEvent}.
 */
export async function ResolveVisibility(
    nodes: readonly VisibilityNodeRef[],
    principals: UserInfo | readonly UserInfo[],
    options: ResolveVisibilityOptions,
): Promise<Map<string, VisibilityDecision>> {
    const depth = options.Depth ?? 0;
    const provider = options.Provider;
    const caller = options.Caller?.trim() || 'ResolveVisibility';
    const principalList = deduplicatePrincipals(principals);
    const items = normalizeAndDeduplicateNodes(nodes, provider);
    const decisions = new Map<string, VisibilityDecision>();

    if (items.length === 0) {
        return decisions;
    }

    if (depth > MAX_VISIBILITY_DEPTH) {
        LogError(`ResolveVisibility: exceeded max recursion depth (${MAX_VISIBILITY_DEPTH}); failing closed for ${items.length} node(s).`);
        for (const item of items) {
            decisions.set(item.Key, makeDecision(item, 'Hidden', 'Error', 'Maximum visibility recursion depth exceeded'));
        }
        return decisions;
    }

    if (principalList.length === 0 || principalList.some((p) => !p || !p.ID || p.IsActive === false)) {
        for (const item of items) {
            decisions.set(item.Key, makeDecision(item, 'Hidden', 'EntityPermission', 'Invalid or inactive principal'));
        }
        await maybeEmitAuditEvent(depth, caller, principalList, decisions, provider, options);
        return decisions;
    }

    const createRunView = (): RunView =>
        options.RunViewFactory ? options.RunViewFactory(provider) : RunView.FromMetadataProvider(provider);

    // Track per-node working state; starts Allowed for known entities, Hidden for unknown/malformed ones.
    const working = new Map<string, VisibilityDecision>();
    const byEntity = new Map<string, { Entity: EntityInfo; Items: NormalizedNodeItem[] }>();

    for (const item of items) {
        if (!item.Entity || !item.CanonicalRecordID) {
            working.set(item.Key, makeDecision(item, 'Hidden', 'EntityPermission', 'Unknown entity or empty record ID'));
            continue;
        }
        working.set(item.Key, makeDecision(item, 'Allowed', 'Allowed'));
        const bucket = byEntity.get(item.Entity.Name) ?? { Entity: item.Entity, Items: [] };
        bucket.Items.push(item);
        byEntity.set(item.Entity.Name, bucket);
    }

    // Step 1: Entity Read Permission + Row-Level Security across all principals (unless pre-checked)
    if (!options.SkipBaseRowCheck) {
        await evaluateEntityAndRowSecurity(byEntity, principalList, createRunView, working);
    } else {
        // Even with SkipBaseRowCheck, still enforce entity CanRead across every principal so an
        // audience reader without entity Read never slips past.
        for (const [, bucket] of byEntity) {
            const firstCanRead = Boolean(bucket.Entity.GetUserPermisions(principalList[0])?.CanRead);
            const allCanRead = firstCanRead && principalList.every((p) => Boolean(bucket.Entity.GetUserPermisions(p)?.CanRead));
            if (!allCanRead) {
                const step: VisibilityDecidingStep = firstCanRead ? 'AudienceIntersection' : 'EntityPermission';
                for (const item of bucket.Items) {
                    narrowDecision(working, item, 'Hidden', step, `User lacks Read permission on ${bucket.Entity.Name}`);
                }
            }
        }
    }

    // Step 2: Field-Level Security (optional explicit CheckFields)
    if (options.CheckFields && options.CheckFields.length > 0) {
        evaluateFieldLevelSecurity(byEntity, principalList, options.CheckFields, working);
    }

    // Step 3 & 4: Derived-content origin walk (built-in for Content Items / Chunks + IS-A subtypes)
    // and registered BaseVisibilityRule classes (Artifacts/MJ 6970, Concepts, AI Agents, AI Skills, Queries).
    const ruleContext: VisibilityRuleContext = {
        Principal: principalList[0],
        Principals: principalList,
        Provider: provider,
        IncludeProposed: options.IncludeProposed === true,
        Caller: caller,
        Depth: depth,
        CreateRunView: createRunView,
        NodeKey: (ref) => FormatVisibilityNodeKey(ref, provider),
        ResolveSubNodes: async (refs, overrides) =>
            ResolveVisibility(refs, principalList, {
                Provider: provider,
                Caller: caller,
                IncludeProposed: overrides?.IncludeProposed ?? options.IncludeProposed,
                SkipBaseRowCheck: overrides?.SkipBaseRowCheck ?? false,
                SkipAuditLog: true,
                RunViewFactory: options.RunViewFactory,
                Depth: depth + 1,
            }),
    };

    for (const [, bucket] of byEntity) {
        const surviving = bucket.Items.filter((item) => working.get(item.Key)?.Outcome !== 'Hidden');
        if (surviving.length === 0) {
            continue;
        }

        // Built-in derived-content origin gate for MJ: Content Items and MJ: Content Item Chunks (and IS-A subtypes)
        const contentLevel = GetContentFamilyLevel(bucket.Entity, provider);
        if (contentLevel) {
            await EvaluateContentOriginGate(bucket.Entity, contentLevel, surviving, ruleContext, (item, outcome, step, reason) => {
                const fullItem = surviving.find((s) => s.Key === item.Key);
                if (fullItem) {
                    narrowDecision(working, fullItem, outcome, step, reason);
                }
            });
        }

        // Registered entity visibility rule (if any)
        const postContentSurviving = surviving.filter((item) => working.get(item.Key)?.Outcome !== 'Hidden');
        if (postContentSurviving.length === 0) {
            continue;
        }
        const rule = ResolveVisibilityRuleForEntity(bucket.Entity, provider);
        if (rule) {
            await applyVisibilityRule(rule, bucket.Entity, postContentSurviving, ruleContext, working);
        }
    }

    for (const item of items) {
        decisions.set(item.Key, working.get(item.Key) ?? makeDecision(item, 'Hidden', 'Error', 'Missing visibility decision'));
    }

    await maybeEmitAuditEvent(depth, caller, principalList, decisions, provider, options);
    return decisions;
}

// ────────────────────────────────────────────────────────────────────────────────────────────
// Step 1: Entity Read Permission + Row-Level Security
// ────────────────────────────────────────────────────────────────────────────────────────────

async function evaluateEntityAndRowSecurity(
    byEntity: Map<string, { Entity: EntityInfo; Items: NormalizedNodeItem[] }>,
    principals: readonly UserInfo[],
    createRunView: () => RunView,
    working: Map<string, VisibilityDecision>,
): Promise<void> {
    const readableBuckets: Array<{ Entity: EntityInfo; Items: NormalizedNodeItem[] }> = [];
    for (const [, bucket] of byEntity) {
        const firstCanRead = Boolean(bucket.Entity.GetUserPermisions(principals[0])?.CanRead);
        const allCanRead = firstCanRead && principals.every((p) => Boolean(bucket.Entity.GetUserPermisions(p)?.CanRead));
        if (!allCanRead) {
            const step: VisibilityDecidingStep = firstCanRead ? 'AudienceIntersection' : 'EntityPermission';
            for (const item of bucket.Items) {
                narrowDecision(working, item, 'Hidden', step, `Read denied on ${bucket.Entity.Name}`);
            }
            continue;
        }
        readableBuckets.push(bucket);
    }

    if (readableBuckets.length === 0) {
        return;
    }

    const rv = createRunView();
    const perPrincipalReadable = await Promise.all(
        principals.map((principal) => readReadableKeysForPrincipal(rv, readableBuckets, principal)),
    );

    for (const bucket of readableBuckets) {
        for (const item of bucket.Items) {
            const canonicalKey = item.ParsedKey ? canonicalKeyValues(bucket.Entity, item.ParsedKey) : '';
            if (!canonicalKey) {
                narrowDecision(working, item, 'Hidden', 'RowLevelSecurity', `Malformed primary key for ${bucket.Entity.Name}`);
                continue;
            }
            const firstSet = perPrincipalReadable[0].get(bucket.Entity.Name);
            const firstVisible = Boolean(firstSet?.has(canonicalKey));
            if (!firstVisible) {
                narrowDecision(working, item, 'Hidden', 'RowLevelSecurity', `Row not readable in ${bucket.Entity.Name}`);
                continue;
            }
            for (let i = 1; i < perPrincipalReadable.length; i++) {
                if (!perPrincipalReadable[i].get(bucket.Entity.Name)?.has(canonicalKey)) {
                    narrowDecision(working, item, 'Hidden', 'AudienceIntersection', `Row not readable by all audience readers in ${bucket.Entity.Name}`);
                    break;
                }
            }
        }
    }
}

async function readReadableKeysForPrincipal(
    rv: RunView,
    buckets: ReadonlyArray<{ Entity: EntityInfo; Items: NormalizedNodeItem[] }>,
    principal: UserInfo,
): Promise<Map<string, Set<string>>> {
    const out = new Map<string, Set<string>>();
    const checks: Array<{ Entity: EntityInfo; Params: RunViewParams }> = [];

    for (const bucket of buckets) {
        const rlsClause =
            typeof bucket.Entity.GetEffectiveRowFilterWhereClause === 'function'
                ? bucket.Entity.GetEffectiveRowFilterWhereClause(principal, EntityPermissionType.Read, '') || undefined
                : undefined;
        const params = buildReadableKeysParams(bucket.Entity, bucket.Items, rlsClause);
        if (params) {
            checks.push({ Entity: bucket.Entity, Params: params });
        }
    }
    if (checks.length === 0) {
        return out;
    }

    let results: RunViewResult<GenericRow>[];
    try {
        results = await rv.RunViews<GenericRow>(
            checks.map((c) => c.Params),
            principal,
        );
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`ResolveVisibility: batched RunViews failed for principal ${principal.ID}: ${msg}`);
        return out;
    }

    checks.forEach((check, idx) => {
        const res = results[idx];
        if (!res?.Success) {
            LogError(`ResolveVisibility: read check for "${check.Entity.Name}" failed for principal ${principal.ID}: ${res?.ErrorMessage ?? 'unknown error'}`);
            return;
        }
        const pkFields = check.Entity.PrimaryKeys;
        const set = new Set<string>();
        for (const row of res.Results ?? []) {
            if (pkFields.some((pk) => !Object.prototype.hasOwnProperty.call(row, pk.Name) || row[pk.Name] == null)) {
                continue;
            }
            const keyStr = pkFields.map((pk) => NormalizeUUID(String(row[pk.Name]))).join('||');
            set.add(keyStr);
        }
        out.set(check.Entity.Name, set);
    });
    return out;
}

function buildReadableKeysParams(
    entity: EntityInfo,
    items: readonly NormalizedNodeItem[],
    rlsClause: string | undefined,
): RunViewParams | null {
    const pkFields = entity.PrimaryKeys;
    if (!pkFields || pkFields.length === 0) {
        return null;
    }
    const validKeys = items.map((i) => i.ParsedKey).filter((k): k is CompositeKey => k !== null && k.KeyValuePairs.length === pkFields.length);
    if (validKeys.length === 0) {
        return null;
    }

    let pkFilter: string;
    if (pkFields.length === 1) {
        const pkName = pkFields[0].Name;
        const distinctValues = Array.from(
            new Set(
                validKeys
                    .map((k) => k.KeyValuePairs[0]?.Value)
                    .filter((v): v is string | number => v != null && String(v).trim().length > 0)
                    .map((v) => String(v)),
            ),
        );
        if (distinctValues.length === 0) {
            return null;
        }
        pkFilter = `${pkName} IN (${distinctValues.map((v) => `'${EscapeSQLString(v)}'`).join(',')})`;
    } else {
        const tuples = validKeys.map((k) => {
            const parts = pkFields.map((pk) => {
                const pair = k.KeyValuePairs.find((kv) => kv.FieldName.trim().toLowerCase() === pk.Name.trim().toLowerCase());
                return `${pk.Name}='${EscapeSQLString(String(pair?.Value ?? ''))}'`;
            });
            return `(${parts.join(' AND ')})`;
        });
        pkFilter = tuples.length === 1 ? tuples[0] : `(${tuples.join(' OR ')})`;
    }

    const extraFilter = rlsClause ? `(${pkFilter}) AND (${rlsClause})` : pkFilter;
    return {
        EntityName: entity.Name,
        Fields: pkFields.map((pk) => pk.Name),
        ExtraFilter: extraFilter,
        ResultType: 'simple',
        MaxRows: validKeys.length,
        SkipTotalRowCount: true,
    };
}

// ────────────────────────────────────────────────────────────────────────────────────────────
// Step 2: Field-Level Security
// ────────────────────────────────────────────────────────────────────────────────────────────

function evaluateFieldLevelSecurity(
    byEntity: Map<string, { Entity: EntityInfo; Items: NormalizedNodeItem[] }>,
    principals: readonly UserInfo[],
    checkFields: readonly string[],
    working: Map<string, VisibilityDecision>,
): void {
    for (const [, bucket] of byEntity) {
        if (typeof bucket.Entity.IsFieldReadableByUser !== 'function') {
            continue;
        }
        const hiddenForFirst: string[] = [];
        const hiddenForAudience: string[] = [];
        for (const fieldName of checkFields) {
            const firstCanRead = bucket.Entity.IsFieldReadableByUser(fieldName, principals[0]);
            if (!firstCanRead) {
                hiddenForFirst.push(fieldName);
            } else if (principals.slice(1).some((p) => !bucket.Entity.IsFieldReadableByUser(fieldName, p))) {
                hiddenForAudience.push(fieldName);
            }
        }
        const allHidden = [...hiddenForFirst, ...hiddenForAudience];
        if (allHidden.length === 0) {
            continue;
        }
        const nameFieldLower = bucket.Entity.NameField?.Name?.trim().toLowerCase();
        const hidesNameField = nameFieldLower != null && allHidden.some((f) => f.trim().toLowerCase() === nameFieldLower);
        const step: VisibilityDecidingStep = hiddenForFirst.length > 0 ? 'FieldLevelSecurity' : 'AudienceIntersection';

        for (const item of bucket.Items) {
            const existing = working.get(item.Key);
            if (!existing || existing.Outcome === 'Hidden') {
                continue;
            }
            if (hidesNameField) {
                working.set(item.Key, {
                    ...existing,
                    Outcome: IntersectVisibilityOutcomes(existing.Outcome, 'Redacted'),
                    DecidingStep: existing.Outcome === 'Allowed' ? step : existing.DecidingStep,
                    HiddenFields: allHidden,
                    Reason: existing.Reason ?? `Field-level security hides ${allHidden.join(', ')}`,
                });
            } else {
                working.set(item.Key, { ...existing, HiddenFields: allHidden });
            }
        }
    }
}

// ────────────────────────────────────────────────────────────────────────────────────────────
// Step 3: Registered BaseVisibilityRule Application
// ────────────────────────────────────────────────────────────────────────────────────────────

async function applyVisibilityRule(
    rule: BaseVisibilityRule,
    entity: EntityInfo,
    items: readonly NormalizedNodeItem[],
    ctx: VisibilityRuleContext,
    working: Map<string, VisibilityDecision>,
): Promise<void> {
    const inputs: VisibilityRuleInput[] = items.map((item) => ({
        Key: item.Key,
        Ref: item.Ref,
        Entity: entity,
        CanonicalRecordID: item.CanonicalRecordID,
        CurrentOutcome: working.get(item.Key)?.Outcome ?? 'Allowed',
    }));

    let outcomes: Map<string, VisibilityRuleOutcome>;
    try {
        outcomes = await rule.Evaluate(inputs, ctx);
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`ResolveVisibility: visibility rule for "${entity.Name}" threw; failing closed: ${msg}`);
        for (const item of items) {
            narrowDecision(working, item, 'Hidden', 'Error', msg);
        }
        return;
    }

    for (const item of items) {
        const res = outcomes.get(item.Key);
        if (!res) {
            narrowDecision(working, item, 'Hidden', rule.DecidingStep, `Rule for ${entity.Name} omitted decision`);
            continue;
        }
        if (res.Outcome === 'Allowed') {
            continue;
        }
        narrowDecision(
            working,
            item,
            res.Outcome,
            res.DecidingStep ?? rule.DecidingStep,
            res.Reason,
            res.HiddenFields,
        );
    }
}

// ────────────────────────────────────────────────────────────────────────────────────────────
// Step 6: Batched Visibility Audit Event
// ────────────────────────────────────────────────────────────────────────────────────────────

async function maybeEmitAuditEvent(
    depth: number,
    caller: string,
    principals: readonly UserInfo[],
    decisions: ReadonlyMap<string, VisibilityDecision>,
    provider: IMetadataProvider,
    options: ResolveVisibilityOptions,
): Promise<void> {
    if (depth !== 0 || options.SkipAuditLog === true || decisions.size === 0) {
        return;
    }
    let allowedCount = 0;
    let redactedCount = 0;
    let hiddenCount = 0;
    const entries: VisibilityAuditEntry[] = [];
    for (const d of decisions.values()) {
        if (d.Outcome === 'Allowed') allowedCount++;
        else if (d.Outcome === 'Redacted') redactedCount++;
        else hiddenCount++;
        entries.push({
            Key: d.Key,
            EntityName: d.Ref.EntityName,
            RecordID: d.Ref.RecordID,
            Outcome: d.Outcome,
            DecidingStep: d.DecidingStep,
        });
    }

    const event: VisibilityAuditEvent = {
        Timestamp: new Date(),
        Caller: caller,
        PrincipalIDs: principals.map((p) => p.ID),
        NodeCount: entries.length,
        AllowedCount: allowedCount,
        RedactedCount: redactedCount,
        HiddenCount: hiddenCount,
        Decisions: entries,
    };

    // 1. Notify all in-process audit sinks (never throws out to caller)
    for (const sink of getVisibilityAuditSinksList()) {
        try {
            await sink(event, provider, principals);
        } catch (err: unknown) {
            LogError(`ResolveVisibility: visibility audit sink threw: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    // 2. Best-effort batched DB AuditLog write when on a DatabaseProviderBase with the seeded type
    if (provider instanceof DatabaseProviderBase) {
        const hasType = provider.AuditLogTypes?.some(
            (a) => a?.Name?.trim().toLowerCase() === VISIBILITY_AUDIT_LOG_TYPE_NAME.toLowerCase(),
        );
        if (hasType) {
            await persistVisibilityAuditLog(provider, event, principals);
        }
    }
}

async function persistVisibilityAuditLog(
    provider: DatabaseProviderBase,
    event: VisibilityAuditEvent,
    principals: readonly UserInfo[],
): Promise<void> {
    try {
        const firstEntityName = event.Decisions[0]?.EntityName;
        if (!firstEntityName || firstEntityName.trim().toLowerCase() === 'mj: audit logs') {
            return;
        }
        const entity = safeEntityLookup(provider, firstEntityName);
        if (!entity) {
            return;
        }
        const systemUser = await resolveSystemUser(provider);
        const writerUser = systemUser ?? principals[0];
        if (!writerUser) {
            return;
        }
        const summary = `Visibility evaluated ${event.NodeCount} node(s) for ${event.PrincipalIDs.length} principal(s) via ${event.Caller}: ${event.AllowedCount} allowed, ${event.RedactedCount} redacted, ${event.HiddenCount} hidden.`;
        await provider.CreateAuditLogRecord(
            writerUser,
            null,
            VISIBILITY_AUDIT_LOG_TYPE_NAME,
            'Success',
            JSON.stringify({
                caller: event.Caller,
                principalIds: event.PrincipalIDs,
                nodeCount: event.NodeCount,
                allowedCount: event.AllowedCount,
                redactedCount: event.RedactedCount,
                hiddenCount: event.HiddenCount,
                decisions: event.Decisions.slice(0, 200), // Bound audit payload size for large batches
            }),
            entity.ID,
            event.Decisions.length === 1 ? event.Decisions[0].RecordID : null,
            summary,
            null,
        );
    } catch (err: unknown) {
        LogError(`ResolveVisibility: failed writing visibility audit log: ${err instanceof Error ? err.message : String(err)}`);
    }
}

async function resolveSystemUser(provider: IMetadataProvider): Promise<UserInfo | null> {
    try {
        const source = MJGlobal.Instance.ClassFactory.CreateInstance<WellKnownUserSource>(WellKnownUserSource);
        return (await source?.GetSystemUser(provider)) ?? null;
    } catch {
        return null;
    }
}

// ────────────────────────────────────────────────────────────────────────────────────────────
// Helpers
// ────────────────────────────────────────────────────────────────────────────────────────────

function getVisibilityAuditSinksList(): VisibilityAuditSink[] {
    const store = GetGlobalObjectStore();
    if (!Array.isArray(store[VISIBILITY_AUDIT_SINKS_STORE_KEY])) {
        store[VISIBILITY_AUDIT_SINKS_STORE_KEY] = [];
    }
    return store[VISIBILITY_AUDIT_SINKS_STORE_KEY] as VisibilityAuditSink[];
}

function deduplicatePrincipals(principals: UserInfo | readonly UserInfo[]): UserInfo[] {
    const input = Array.isArray(principals) ? principals : [principals];
    const out: UserInfo[] = [];
    const seen = new UUIDSet();
    for (const p of input) {
        if (!p) {
            continue;
        }
        if (p.ID) {
            if (seen.Has(p.ID)) {
                continue;
            }
            seen.Add(p.ID);
        }
        out.push(p);
    }
    return out;
}

function normalizeAndDeduplicateNodes(
    nodes: readonly VisibilityNodeRef[],
    provider: IMetadataProvider,
): NormalizedNodeItem[] {
    const seen = new Set<string>();
    const out: NormalizedNodeItem[] = [];
    for (const ref of nodes) {
        if (!ref || !ref.EntityName || !ref.RecordID) {
            continue;
        }
        const entity = safeEntityLookup(provider, ref.EntityName, ref.EntityID);
        const key = FormatVisibilityNodeKey(ref, provider);
        if (seen.has(key)) {
            continue;
        }
        seen.add(key);
        const parsedKey = entity ? parseNodeCompositeKey(entity, ref.RecordID) : null;
        const canonicalId = entity && parsedKey ? canonicalKeyValues(entity, parsedKey) : NormalizeUUID(ref.RecordID.trim());
        out.push({
            Key: key,
            Ref: entity ? { EntityName: entity.Name, EntityID: entity.ID, RecordID: ref.RecordID } : ref,
            Entity: entity ?? null,
            CanonicalRecordID: canonicalId,
            ParsedKey: parsedKey,
        });
    }
    return out;
}

function parseNodeCompositeKey(entity: EntityInfo, recordId: string): CompositeKey | null {
    const trimmed = recordId.trim();
    if (!trimmed) {
        return null;
    }
    try {
        const key = CompositeKey.FromURLSegment(entity, trimmed);
        if (
            key.KeyValuePairs.length === entity.PrimaryKeys.length &&
            entity.PrimaryKeys.every((pk) => {
                const pair = key.KeyValuePairs.find(
                    (kv) => kv.FieldName.trim().toLowerCase() === pk.Name.trim().toLowerCase(),
                );
                return pair != null && pair.Value != null && String(pair.Value).trim().length > 0;
            })
        ) {
            return key;
        }
    } catch {
        // Fall through to bare single-column PK fallback
    }
    if (entity.PrimaryKeys.length === 1 && !trimmed.includes('|')) {
        return CompositeKey.FromKeyValuePair(entity.FirstPrimaryKey.Name, trimmed); // first-pk-ok: guarded by entity.PrimaryKeys.length === 1
    }
    return null;
}

function normalizeRecordIdPart(entity: EntityInfo | undefined, recordId: string): string {
    const trimmed = recordId?.trim() ?? '';
    if (!entity || !trimmed) {
        return NormalizeUUID(trimmed);
    }
    const parsed = parseNodeCompositeKey(entity, trimmed);
    if (!parsed) {
        return NormalizeUUID(trimmed);
    }
    return canonicalKeyValues(entity, parsed);
}

function canonicalKeyValues(entity: EntityInfo, key: CompositeKey): string {
    return entity.PrimaryKeys.map((pk) => {
        const match = key.KeyValuePairs.find((kv) => kv.FieldName.trim().toLowerCase() === pk.Name.trim().toLowerCase());
        return NormalizeUUID(String(match?.Value ?? ''));
    }).join('||');
}

function safeEntityLookup(
    provider: IMetadataProvider | undefined,
    entityName: string,
    entityId?: string,
): EntityInfo | undefined {
    if (!provider) {
        return undefined;
    }
    if (entityId) {
        const byId = safeEntityByID(provider, entityId);
        if (byId) return byId;
    }
    try {
        return provider.EntityByName(entityName) ?? undefined;
    } catch {
        return undefined;
    }
}

function safeEntityByID(provider: IMetadataProvider, entityId: string): EntityInfo | undefined {
    try {
        return provider.EntityByID(entityId) ?? undefined;
    } catch {
        return undefined;
    }
}

function makeDecision(
    item: NormalizedNodeItem,
    outcome: VisibilityOutcome,
    step: VisibilityDecidingStep,
    reason?: string,
    hiddenFields?: readonly string[],
): VisibilityDecision {
    return {
        Key: item.Key,
        Ref: item.Ref,
        Outcome: outcome,
        DecidingStep: step,
        ...(reason ? { Reason: reason } : {}),
        ...(hiddenFields && hiddenFields.length > 0 ? { HiddenFields: hiddenFields } : {}),
    };
}

function narrowDecision(
    working: Map<string, VisibilityDecision>,
    item: NormalizedNodeItem,
    outcome: VisibilityOutcome,
    step: VisibilityDecidingStep,
    reason?: string,
    hiddenFields?: readonly string[],
): void {
    const existing = working.get(item.Key);
    if (!existing) {
        working.set(item.Key, makeDecision(item, outcome, step, reason, hiddenFields));
        return;
    }
    if (VisibilityOutcomeSeverity(outcome) > VisibilityOutcomeSeverity(existing.Outcome)) {
        const mergedFields = mergeHiddenFields(existing.HiddenFields, hiddenFields);
        working.set(item.Key, makeDecision(item, outcome, step, reason, mergedFields));
    } else if (hiddenFields && hiddenFields.length > 0) {
        working.set(item.Key, { ...existing, HiddenFields: mergeHiddenFields(existing.HiddenFields, hiddenFields) });
    }
}

function mergeHiddenFields(
    a: readonly string[] | undefined,
    b: readonly string[] | undefined,
): readonly string[] | undefined {
    if (!a?.length && !b?.length) return undefined;
    return Array.from(new Set([...(a ?? []), ...(b ?? [])]));
}
