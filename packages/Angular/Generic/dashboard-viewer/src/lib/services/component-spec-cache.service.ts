import { Injectable, OnDestroy } from '@angular/core';
import {
    BaseEntity,
    BaseEntityEvent,
    IMetadataProvider,
    PlatformSQL,
    RunView,
} from '@memberjunction/core';
import { MJComponentEntity } from '@memberjunction/core-entities';
import {
    BaseSingleton,
    EscapeSQLString,
    MJEvent,
    MJEventType,
    MJGlobal,
    UUIDsEqual,
} from '@memberjunction/global';
import type { ComponentSpec } from '@memberjunction/interactive-component-types';
import type { Subscription } from 'rxjs';

/**
 * Projection of `MJ: Components` fields cached in memory per provider.
 * Uses `ResultType: 'simple'` and omits heavy prose/vector columns (`FunctionalRequirements`, etc.).
 */
export interface ComponentSpecRow {
    ID?: string;
    Name: string;
    Namespace?: string | null;
    Version?: string | null;
    VersionSequence?: number;
    Specification: string;
    ApprovalStatus?: MJComponentEntity['ApprovalStatus'] | null;
    ApprovedFingerprint?: string | null;
    DeveloperName?: string | null;
    DeveloperEmail?: string | null;
    AuthorUserId?: string | null;
}

/**
 * Cached entry storing the parsed `ComponentSpec` alongside approval/author metadata.
 */
export interface CachedComponentSpecRecord {
    ID?: string;
    Name: string;
    Namespace: string | null;
    Version: string | null;
    VersionSequence: number;
    Spec: ComponentSpec;
    ApprovalStatus: MJComponentEntity['ApprovalStatus'] | null;
    HasApprovalStatusField: boolean;
    ApprovedFingerprint: string | null;
    DeveloperEmail: string | null;
    AuthorUserId: string | null;
}

/**
 * Lookup key parameters for loading a component specification from `MJ: Components`.
 */
export interface ComponentSpecLookupKey {
    Name: string;
    Namespace?: string | null;
    Version?: string | null;
}

/**
 * Node in a resolved component dependency tree passed to {@link EvaluateTransitiveApproval}.
 */
export interface ComponentApprovalNode {
    ComponentId?: string;
    Name: string;
    Namespace?: string | null;
    Version?: string | null;
    ApprovalStatus: MJComponentEntity['ApprovalStatus'] | null | undefined;
    AuthorUserId?: string | null;
    Dependencies?: readonly ComponentApprovalNode[];
}

/**
 * Evaluation context for P10 {@link EvaluateTransitiveApproval}.
 */
export interface TransitiveApprovalContext {
    /** Current authenticated user ID. */
    CurrentUserId?: string | null;
    /** Permits preview of an unapproved root component solely when `CurrentUserId` matches `AuthorUserId`. */
    AllowAuthorPreview?: boolean;
}

/**
 * Machine-readable denial reason codes emitted by {@link EvaluateTransitiveApproval}.
 */
export type TransitiveApprovalDenialCode =
    | 'ROOT_NOT_APPROVED'
    | 'DEPENDENCY_NOT_APPROVED'
    | 'AUTHOR_MISMATCH'
    | 'CYCLE_DETECTED';

/**
 * Structured denial entry produced by {@link EvaluateTransitiveApproval}.
 */
export interface TransitiveApprovalDenialReason {
    Code: TransitiveApprovalDenialCode;
    ComponentName: string;
    ComponentNamespace?: string | null;
    ApprovalStatus: string | null;
    Path: string[];
    Message: string;
}

/**
 * Outcome of P10 {@link EvaluateTransitiveApproval}.
 */
export interface TransitiveApprovalResult {
    Allowed: boolean;
    Mode: 'Approved' | 'AuthorPreview' | 'Denied';
    IsAuthorPreview: boolean;
    DenialReasons: TransitiveApprovalDenialReason[];
}

interface CacheEntryMeta {
    NormalizedName: string;
    NormalizedNamespace: string;
    Record: CachedComponentSpecRecord;
}

interface ProviderCacheBucket {
    Entries: Map<string, CacheEntryMeta>;
    InFlight: Map<string, Promise<CachedComponentSpecRecord>>;
}

interface ComponentEntityEventShape {
    Name?: string;
    Namespace?: string | null;
    EntityInfo?: { Name?: string };
}

const COMPONENT_SPEC_FIELDS: string[] = [
    'ID',
    'Name',
    'Namespace',
    'Version',
    'VersionSequence',
    'Specification',
    'ApprovalStatus',
    'ApprovedFingerprint',
    'DeveloperName',
    'DeveloperEmail',
];

/**
 * P10 pure transitive approval evaluator:
 * enforces `ApprovalStatus === 'Approved'` across the root component and all resolved child
 * dependencies, permitting `AllowAuthorPreview` solely when `CurrentUserId` matches the root
 * component's `AuthorUserId` AND all transitive child dependencies are `Approved`.
 */
export function EvaluateTransitiveApproval(
    rootNode: ComponentApprovalNode,
    context: TransitiveApprovalContext = {},
): TransitiveApprovalResult {
    const childDenials: TransitiveApprovalDenialReason[] = [];
    const visiting = new Set<string>();
    const visited = new Set<string>();

    const rootKey = approvalNodeKey(rootNode);
    visiting.add(rootKey);
    const rootLabel = formatComponentLabel(rootNode.Name, rootNode.Namespace);

    for (const dep of rootNode.Dependencies ?? []) {
        collectDependencyDenials(dep, [rootLabel], visiting, visited, childDenials);
    }
    visiting.delete(rootKey);

    const rootApproved = rootNode.ApprovalStatus === 'Approved';
    if (rootApproved && childDenials.length === 0) {
        return {
            Allowed: true,
            Mode: 'Approved',
            IsAuthorPreview: false,
            DenialReasons: [],
        };
    }

    if (!rootApproved && childDenials.length === 0 && isMatchingAuthorPreview(rootNode, context)) {
        return {
            Allowed: true,
            Mode: 'AuthorPreview',
            IsAuthorPreview: true,
            DenialReasons: [],
        };
    }

    const denialReasons: TransitiveApprovalDenialReason[] = [];
    if (!rootApproved) {
        const statusLabel = rootNode.ApprovalStatus ?? 'Pending';
        const isAuthorMismatch = context.AllowAuthorPreview === true;
        denialReasons.push({
            Code: isAuthorMismatch ? 'AUTHOR_MISMATCH' : 'ROOT_NOT_APPROVED',
            ComponentName: rootNode.Name,
            ComponentNamespace: rootNode.Namespace ?? null,
            ApprovalStatus: rootNode.ApprovalStatus ?? null,
            Path: [rootLabel],
            Message: isAuthorMismatch
                ? `Component "${rootLabel}" has ApprovalStatus "${statusLabel}" and author preview is permitted only for the component author.`
                : `Component "${rootLabel}" is not approved (ApprovalStatus: "${statusLabel}").`,
        });
    }
    denialReasons.push(...childDenials);

    return {
        Allowed: false,
        Mode: 'Denied',
        IsAuthorPreview: false,
        DenialReasons: denialReasons,
    };
}

function collectDependencyDenials(
    node: ComponentApprovalNode,
    parentPath: string[],
    visiting: Set<string>,
    visited: Set<string>,
    denials: TransitiveApprovalDenialReason[],
): void {
    const label = formatComponentLabel(node.Name, node.Namespace);
    const currentPath = [...parentPath, label];
    const key = approvalNodeKey(node);

    if (visiting.has(key)) {
        denials.push({
            Code: 'CYCLE_DETECTED',
            ComponentName: node.Name,
            ComponentNamespace: node.Namespace ?? null,
            ApprovalStatus: node.ApprovalStatus ?? null,
            Path: currentPath,
            Message: `Cyclic component dependency detected at "${currentPath.join(' -> ')}".`,
        });
        return;
    }

    if (visited.has(key)) {
        return;
    }

    if (node.ApprovalStatus !== 'Approved') {
        const statusLabel = node.ApprovalStatus ?? 'Pending';
        denials.push({
            Code: 'DEPENDENCY_NOT_APPROVED',
            ComponentName: node.Name,
            ComponentNamespace: node.Namespace ?? null,
            ApprovalStatus: node.ApprovalStatus ?? null,
            Path: currentPath,
            Message: `Dependency "${label}" along path "${currentPath.join(' -> ')}" is not approved (ApprovalStatus: "${statusLabel}").`,
        });
    }

    visiting.add(key);
    for (const child of node.Dependencies ?? []) {
        collectDependencyDenials(child, currentPath, visiting, visited, denials);
    }
    visiting.delete(key);
    visited.add(key);
}

function isMatchingAuthorPreview(
    rootNode: ComponentApprovalNode,
    context: TransitiveApprovalContext,
): boolean {
    if (context.AllowAuthorPreview !== true) return false;
    const currentUserId = context.CurrentUserId?.trim();
    const authorUserId = rootNode.AuthorUserId?.trim();
    if (!currentUserId || !authorUserId) return false;
    return UUIDsEqual(currentUserId, authorUserId);
}

function approvalNodeKey(node: ComponentApprovalNode): string {
    const ns = (node.Namespace ?? '').trim().toLowerCase();
    const name = node.Name.trim().toLowerCase();
    const version = (node.Version ?? '').trim().toLowerCase();
    return `${ns}|${name}|${version}`;
}

function formatComponentLabel(name: string, namespace?: string | null): string {
    const cleanNs = namespace?.trim();
    return cleanNs ? `${cleanNs}/${name}` : name;
}

/**
 * Builds a {@link ComponentApprovalNode} from a cached component record and optional resolved child nodes.
 */
export function BuildApprovalNodeFromRecord(
    record: CachedComponentSpecRecord,
    dependencies: readonly ComponentApprovalNode[] = [],
): ComponentApprovalNode {
    return {
        ComponentId: record.ID,
        Name: record.Name,
        Namespace: record.Namespace,
        Version: record.Version,
        ApprovalStatus: record.ApprovalStatus,
        AuthorUserId: record.AuthorUserId,
        Dependencies: dependencies,
    };
}

/**
 * Process-wide singleton store backing {@link ComponentSpecCacheService} and `LoadComponentSpec`.
 * Scopes cached entries per `IMetadataProvider` in a `WeakMap` so multi-provider apps stay isolated
 * and dead providers are garbage-collected automatically, while listening to `MJGlobal` entity
 * save/delete events for `MJ: Components`.
 */
export class ComponentSpecCacheStore extends BaseSingleton<ComponentSpecCacheStore> {
    private readonly buckets = new WeakMap<IMetadataProvider, ProviderCacheBucket>();
    private readonly activeProviders: WeakRef<IMetadataProvider>[] = [];
    private eventSubscription: Subscription | null = null;

    protected constructor() {
        super();
        this.ensureEventSubscription();
    }

    public static get Instance(): ComponentSpecCacheStore {
        return super.getInstance<ComponentSpecCacheStore>();
    }

    /**
     * Ensures a single global listener is attached to `MJGlobal` for `MJ: Components` save/delete events.
     */
    public EnsureEventSubscription(): void {
        this.ensureEventSubscription();
    }

    /**
     * Loads and caches a single component record by lookup key for the given provider,
     * deduplicating concurrent in-flight lookups for the same key.
     */
    public async GetComponentRecord(
        lookup: ComponentSpecLookupKey,
        provider: IMetadataProvider,
    ): Promise<CachedComponentSpecRecord> {
        this.ensureEventSubscription();
        const name = lookup.Name.trim();
        if (!name) {
            throw new Error('No component is selected.');
        }

        const namespace = normalizeOptionalText(lookup.Namespace);
        const version = normalizeOptionalText(lookup.Version);
        const cacheKey = buildCacheKey(name, namespace, version);
        const bucket = this.getOrCreateBucket(provider);

        const cached = bucket.Entries.get(cacheKey);
        if (cached) {
            return cached.Record;
        }

        const existingInFlight = bucket.InFlight.get(cacheKey);
        if (existingInFlight) {
            return existingInFlight;
        }

        const loadPromise = this.fetchSingleComponentRecord(name, namespace, version, provider)
            .then(record => {
                this.storeRecord(bucket, cacheKey, name, namespace, record);
                return record;
            })
            .finally(() => {
                bucket.InFlight.delete(cacheKey);
            });

        bucket.InFlight.set(cacheKey, loadPromise);
        return loadPromise;
    }

    /**
     * Loads and caches multiple component specs in a single batched `RunView` query for any
     * cache misses, returning results keyed by normalized lookup key.
     */
    public async GetComponentRecordsBatch(
        lookups: readonly ComponentSpecLookupKey[],
        provider: IMetadataProvider,
    ): Promise<Map<string, CachedComponentSpecRecord>> {
        this.ensureEventSubscription();
        const bucket = this.getOrCreateBucket(provider);
        const results = new Map<string, CachedComponentSpecRecord>();
        const unpinnedMisses: Array<{ key: string; lookup: ComponentSpecLookupKey }> = [];
        const pinnedMisses: Array<{ key: string; lookup: ComponentSpecLookupKey }> = [];

        for (const rawLookup of lookups) {
            const name = rawLookup.Name?.trim();
            if (!name) continue;
            const namespace = normalizeOptionalText(rawLookup.Namespace);
            const version = normalizeOptionalText(rawLookup.Version);
            const key = buildCacheKey(name, namespace, version);

            if (results.has(key)) continue;
            const cached = bucket.Entries.get(key);
            if (cached) {
                results.set(key, cached.Record);
                continue;
            }
            const normalizedLookup: ComponentSpecLookupKey = { Name: name, Namespace: namespace, Version: version };
            if (version) {
                pinnedMisses.push({ key, lookup: normalizedLookup });
            } else {
                unpinnedMisses.push({ key, lookup: normalizedLookup });
            }
        }

        if (unpinnedMisses.length === 1 && pinnedMisses.length === 0) {
            const single = unpinnedMisses[0];
            results.set(single.key, await this.GetComponentRecord(single.lookup, provider));
            return results;
        }

        if (unpinnedMisses.length > 1) {
            await this.fetchBatchUnpinned(unpinnedMisses, provider, bucket, results);
        }

        for (const item of pinnedMisses) {
            results.set(item.key, await this.GetComponentRecord(item.lookup, provider));
        }

        return results;
    }

    /**
     * Invalidates cached entries matching `name` (and `namespace` when provided) across all active providers.
     */
    public Invalidate(name: string, namespace?: string | null): number {
        const targetName = name.trim().toLowerCase();
        if (!targetName) return 0;
        const hasNamespace = namespace !== undefined && namespace !== null && namespace.trim() !== '';
        const targetNamespace = hasNamespace ? namespace.trim().toLowerCase() : null;

        let removed = 0;
        this.forEachLiveBucket(bucket => {
            for (const [key, entry] of [...bucket.Entries.entries()]) {
                const nameMatches = entry.NormalizedName === targetName;
                const namespaceMatches = targetNamespace === null || entry.NormalizedNamespace === targetNamespace;
                if (nameMatches && namespaceMatches) {
                    bucket.Entries.delete(key);
                    removed++;
                }
            }
        });
        return removed;
    }

    /**
     * Clears cached entries for a specific provider, or for all active providers when omitted.
     */
    public Clear(provider?: IMetadataProvider): void {
        if (provider) {
            const bucket = this.buckets.get(provider);
            bucket?.Entries.clear();
            bucket?.InFlight.clear();
            return;
        }
        this.forEachLiveBucket(bucket => {
            bucket.Entries.clear();
            bucket.InFlight.clear();
        });
    }

    /**
     * Returns the current number of cached spec entries held for the given provider.
     */
    public GetCacheSize(provider: IMetadataProvider): number {
        return this.buckets.get(provider)?.Entries.size ?? 0;
    }

    private async fetchSingleComponentRecord(
        name: string,
        namespace: string | null,
        version: string | null,
        provider: IMetadataProvider,
    ): Promise<CachedComponentSpecRecord> {
        const rv = RunView.FromMetadataProvider(provider);
        const result = await rv.RunView<ComponentSpecRow>({
            EntityName: 'MJ: Components',
            Fields: COMPONENT_SPEC_FIELDS,
            ExtraFilter: BuildComponentFilter(name, namespace, version),
            OrderBy: 'VersionSequence DESC',
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
        }, provider.CurrentUser);

        if (!result.Success) {
            throw new Error(result.ErrorMessage || `Component "${name}" could not be loaded.`);
        }
        const row = result.Results[0];
        if (!row) {
            throw new Error(`Component "${name}" was not found.`);
        }
        return parseComponentRow(row, name);
    }

    private async fetchBatchUnpinned(
        misses: Array<{ key: string; lookup: ComponentSpecLookupKey }>,
        provider: IMetadataProvider,
        bucket: ProviderCacheBucket,
        results: Map<string, CachedComponentSpecRecord>,
    ): Promise<void> {
        const uniqueNames = [...new Set(misses.map(m => m.lookup.Name))];
        const rv = RunView.FromMetadataProvider(provider);
        const result = await rv.RunView<ComponentSpecRow>({
            EntityName: 'MJ: Components',
            Fields: COMPONENT_SPEC_FIELDS,
            ExtraFilter: buildBatchNameFilter(uniqueNames),
            OrderBy: 'VersionSequence DESC',
            SkipTotalRowCount: true,
            ResultType: 'simple',
        }, provider.CurrentUser);

        if (!result.Success) {
            throw new Error(result.ErrorMessage || 'Failed to batch load component specifications.');
        }

        const rows = result.Results ?? [];
        for (const miss of misses) {
            const targetName = miss.lookup.Name.trim().toLowerCase();
            const targetNs = (miss.lookup.Namespace ?? '').trim().toLowerCase();
            const match = rows.find(row => {
                const rowName = (row.Name ?? '').trim().toLowerCase();
                if (rowName !== targetName) return false;
                if (!targetNs) return true;
                return (row.Namespace ?? '').trim().toLowerCase() === targetNs;
            });
            if (!match) {
                throw new Error(`Component "${miss.lookup.Name}" was not found.`);
            }
            const parsed = parseComponentRow(match, miss.lookup.Name);
            this.storeRecord(bucket, miss.key, miss.lookup.Name, miss.lookup.Namespace ?? null, parsed);
            results.set(miss.key, parsed);
        }
    }

    private storeRecord(
        bucket: ProviderCacheBucket,
        cacheKey: string,
        lookupName: string,
        lookupNamespace: string | null,
        record: CachedComponentSpecRecord,
    ): void {
        bucket.Entries.set(cacheKey, {
            NormalizedName: lookupName.trim().toLowerCase(),
            NormalizedNamespace: (lookupNamespace ?? record.Namespace ?? '').trim().toLowerCase(),
            Record: record,
        });
    }

    private getOrCreateBucket(provider: IMetadataProvider): ProviderCacheBucket {
        let bucket = this.buckets.get(provider);
        if (!bucket) {
            bucket = { Entries: new Map(), InFlight: new Map() };
            this.buckets.set(provider, bucket);
            this.activeProviders.push(new WeakRef(provider));
        }
        return bucket;
    }

    private forEachLiveBucket(callback: (bucket: ProviderCacheBucket) => void): void {
        for (let i = this.activeProviders.length - 1; i >= 0; i--) {
            const provider = this.activeProviders[i].deref();
            if (!provider) {
                this.activeProviders.splice(i, 1);
                continue;
            }
            const bucket = this.buckets.get(provider);
            if (bucket) {
                callback(bucket);
            }
        }
    }

    private ensureEventSubscription(): void {
        if (this.eventSubscription) return;
        const listener = MJGlobal.Instance?.GetEventListener?.(false);
        if (!listener) return;
        this.eventSubscription = listener.subscribe((event: MJEvent) => {
            this.handleGlobalEvent(event);
        });
    }

    private handleGlobalEvent(event: MJEvent): void {
        if (event.event !== MJEventType.ComponentEvent || event.eventCode !== BaseEntity.BaseEventCode) {
            return;
        }
        const entityEvent = event.args as BaseEntityEvent | undefined;
        if (!entityEvent) return;
        if (entityEvent.type !== 'save' && entityEvent.type !== 'delete' && entityEvent.type !== 'remote-invalidate') {
            return;
        }
        const baseEntity = entityEvent.baseEntity as ComponentEntityEventShape | undefined;
        const entityName = baseEntity?.EntityInfo?.Name?.trim().toLowerCase();
        if (entityName !== 'mj: components') {
            return;
        }
        const componentName = typeof baseEntity?.Name === 'string' ? baseEntity.Name.trim() : '';
        if (!componentName) {
            this.Clear();
            return;
        }
        const namespace = typeof baseEntity?.Namespace === 'string' ? baseEntity.Namespace : undefined;
        this.Invalidate(componentName, namespace);
    }
}

/**
 * Angular service wrapper over {@link ComponentSpecCacheStore} providing keyed in-memory caching,
 * save-event and explicit invalidation, batched `RunView` lookups, and P10 transitive approval evaluation.
 */
@Injectable({ providedIn: 'root' })
export class ComponentSpecCacheService implements OnDestroy {
    private readonly store = ComponentSpecCacheStore.Instance;

    constructor() {
        this.store.EnsureEventSubscription();
    }

    public ngOnDestroy(): void {
        // Store lifecycle is process-scoped via BaseSingleton; no-op per-injector teardown.
    }

    /**
     * Loads and caches a component record from `MJ: Components` using `ResultType: 'simple'`.
     */
    public GetComponentRecord(
        lookup: ComponentSpecLookupKey,
        provider: IMetadataProvider,
    ): Promise<CachedComponentSpecRecord> {
        return this.store.GetComponentRecord(lookup, provider);
    }

    /**
     * Loads and caches the parsed `ComponentSpec` from `MJ: Components`.
     */
    public async GetComponentSpec(
        lookup: ComponentSpecLookupKey,
        provider: IMetadataProvider,
    ): Promise<ComponentSpec> {
        const record = await this.store.GetComponentRecord(lookup, provider);
        return record.Spec;
    }

    /**
     * Batch-loads multiple component specs using a minimal number of `RunView` round-trips.
     */
    public GetComponentRecordsBatch(
        lookups: readonly ComponentSpecLookupKey[],
        provider: IMetadataProvider,
    ): Promise<Map<string, CachedComponentSpecRecord>> {
        return this.store.GetComponentRecordsBatch(lookups, provider);
    }

    /**
     * Resolves the transitive dependency approval tree for a loaded component record (batching
     * missing child dependency lookups) and evaluates P10 {@link EvaluateTransitiveApproval}.
     */
    public async ResolveAndEvaluateApproval(
        rootRecord: CachedComponentSpecRecord,
        provider: IMetadataProvider,
        context: TransitiveApprovalContext = {},
    ): Promise<TransitiveApprovalResult> {
        const rootNode = await this.buildApprovalTree(rootRecord, provider, new Set<string>());
        return EvaluateTransitiveApproval(rootNode, context);
    }

    /**
     * Explicitly invalidates cached specs matching `name` (and `namespace` when provided).
     */
    public Invalidate(name: string, namespace?: string | null): number {
        return this.store.Invalidate(name, namespace);
    }

    /**
     * Clears cached specs for `provider`, or for all providers when omitted.
     */
    public Clear(provider?: IMetadataProvider): void {
        this.store.Clear(provider);
    }

    /**
     * Returns the cached entry count for `provider`.
     */
    public GetCacheSize(provider: IMetadataProvider): number {
        return this.store.GetCacheSize(provider);
    }

    /**
     * Pure P10 transitive approval evaluation helper.
     */
    public EvaluateTransitiveApproval(
        rootNode: ComponentApprovalNode,
        context: TransitiveApprovalContext = {},
    ): TransitiveApprovalResult {
        return EvaluateTransitiveApproval(rootNode, context);
    }

    private async buildApprovalTree(
        record: CachedComponentSpecRecord,
        provider: IMetadataProvider,
        visiting: Set<string>,
    ): Promise<ComponentApprovalNode> {
        const nodeKey = buildCacheKey(record.Name, record.Namespace, record.Version);
        if (visiting.has(nodeKey)) {
            return BuildApprovalNodeFromRecord(record, []);
        }
        visiting.add(nodeKey);

        const deps = record.Spec.dependencies ?? [];
        const childLookups: ComponentSpecLookupKey[] = deps
            .filter(d => Boolean(d.name?.trim()))
            .map(d => ({
                Name: d.name,
                Namespace: d.namespace ?? null,
                Version: d.version ?? null,
            }));

        const loadedMap = childLookups.length > 0
            ? await this.store.GetComponentRecordsBatch(childLookups, provider)
            : new Map<string, CachedComponentSpecRecord>();

        const childNodes: ComponentApprovalNode[] = [];
        for (const dep of deps) {
            if (!dep.name?.trim()) continue;
            const key = buildCacheKey(dep.name, dep.namespace ?? null, dep.version ?? null);
            const childRecord = loadedMap.get(key);
            if (childRecord) {
                childNodes.push(await this.buildApprovalTree(childRecord, provider, visiting));
            }
        }

        visiting.delete(nodeKey);
        return BuildApprovalNodeFromRecord(record, childNodes);
    }
}

/**
 * Builds the `PlatformSQL` filter for `MJ: Components` by name, and optional namespace and version.
 */
export function BuildComponentFilter(name: string, namespace: string | null, version: string | null): PlatformSQL {
    const others = [
        namespace ? ` AND Namespace = '${EscapeSQLString(namespace)}'` : '',
        version ? ` AND Version = '${EscapeSQLString(version)}'` : '',
    ].join('');
    const literal = EscapeSQLString(name);
    return { default: `Name = '${literal}'${others}`, sqlserver: `Name = N'${literal}'${others}` };
}

function buildBatchNameFilter(names: readonly string[]): PlatformSQL {
    const defaultLiterals = names.map(n => `'${EscapeSQLString(n)}'`).join(', ');
    const sqlServerLiterals = names.map(n => `N'${EscapeSQLString(n)}'`).join(', ');
    return {
        default: `Name IN (${defaultLiterals})`,
        sqlserver: `Name IN (${sqlServerLiterals})`,
    };
}

function parseComponentRow(row: ComponentSpecRow, fallbackName: string): CachedComponentSpecRecord {
    let parsedSpec: ComponentSpec;
    try {
        parsedSpec = JSON.parse(row.Specification) as ComponentSpec;
    } catch {
        throw new Error(`Component "${fallbackName}" has an invalid specification.`);
    }

    return {
        ID: row.ID,
        Name: row.Name || fallbackName,
        Namespace: row.Namespace ?? parsedSpec.namespace ?? null,
        Version: row.Version ?? parsedSpec.version ?? null,
        VersionSequence: typeof row.VersionSequence === 'number' ? row.VersionSequence : 0,
        Spec: parsedSpec,
        ApprovalStatus: row.ApprovalStatus ?? null,
        HasApprovalStatusField: Object.prototype.hasOwnProperty.call(row, 'ApprovalStatus'),
        ApprovedFingerprint: row.ApprovedFingerprint ?? null,
        DeveloperEmail: row.DeveloperEmail ?? null,
        AuthorUserId: row.AuthorUserId ?? null,
    };
}

function buildCacheKey(name: string, namespace: string | null | undefined, version: string | null | undefined): string {
    return `${name.trim().toLowerCase()}|${(namespace ?? '').trim().toLowerCase()}|${(version ?? '').trim().toLowerCase()}`;
}

function normalizeOptionalText(value: string | null | undefined): string | null {
    const trimmed = value?.trim();
    return trimmed ? trimmed : null;
}
