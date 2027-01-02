import type { Observable, Subscription } from 'rxjs';
import { BaseSingleton, EscapeSQLString, MJEventType, MJGlobal, UUIDSet, UUIDsEqual, type MJEvent } from '@memberjunction/global';
import {
    BaseEntity,
    LocalCacheManager,
    LogError,
    ProviderBase,
    RLSSessionContext,
    RunView,
    SYSTEM_USER_ID,
    WellKnownUserSource,
    type BaseEntityEvent,
    type DatabaseProviderBase,
    type DatasetItemFilterType,
    type DatasetItemResultType,
    type DatasetResultType,
    type UserInfo,
} from '@memberjunction/core';
import { DashboardEngine } from '@memberjunction/core-entities';
import { GenericDatabaseProvider, UserCache } from '@memberjunction/generic-database-provider';
import { IsScopeLimitedPrincipal } from '../auth/scopeLimitedPrincipal.js';

/** Dataset name served through the process-wide memo when unfiltered. */
export const METADATA_DATASET_NAME = 'MJ_Metadata';

/** Lower-cased entity names in `MJ_Metadata` whose rows must be filtered per user (M11). */
const DASHBOARDS_ENTITY_NAME_LOWER = 'mj: dashboards';
const DASHBOARDS_ITEM_CODE_LOWER = 'dashboards';

/**
 * Lower-cased entity names omitted (emptied to `[]`) from `MJ_Metadata` for scope-limited principals
 * (`IsMagicLinkAnonymous`, widget guests, resource-scoped magic links, scope-limited API keys) (M11).
 */
const SCOPE_LIMITED_OMITTED_ENTITY_NAMES: ReadonlySet<string> = new Set<string>([
    'mj: dashboards',
    'mj: queries',
    'mj: query sqls',
    'mj: query categories',
    'mj: query permissions',
    'mj: query fields',
    'mj: query entities',
    'mj: query parameters',
    'mj: query dependencies',
]);

/** Lower-cased `MJ_Metadata` item codes omitted for scope-limited principals (M11). */
const SCOPE_LIMITED_OMITTED_ITEM_CODES: ReadonlySet<string> = new Set<string>([
    'dashboards',
    'queries',
    'querysqls',
    'querycategories',
    'querypermissions',
    'queryfields',
    'queryentities',
    'queryparameters',
    'querydependencies',
]);

/**
 * Returns `true` when `user` is a scope-limited principal whose `MJ_Metadata` payload must omit
 * `MJ: Dashboards` and `MJ: Queries` / `MJ: Query SQLs` (M11): anonymous magic-link guests,
 * resource-scoped magic-link sessions, public web-widget guests, public anonymous sessions, and
 * row-filtered / acting-context scope-limited API keys.
 */
export function IsMetadataScopeLimitedPrincipal(user: UserInfo | undefined | null): boolean {
    if (!user) {
        return true;
    }
    if (WellKnownUserSource.Instance.IsSystemUser(user)) {
        return false;
    }
    return (
        IsScopeLimitedPrincipal(user) ||
        Boolean(user.WidgetGuestContext) ||
        Boolean(user.APIKeyRowFilters && user.APIKeyRowFilters.length > 0) ||
        Boolean(user.APIKeyActingContext) ||
        user.AuthMethod === 'PublicAnonymous'
    );
}

function isDashboardsItem(item: DatasetItemResultType): boolean {
    return (
        item.EntityName?.trim().toLowerCase() === DASHBOARDS_ENTITY_NAME_LOWER ||
        item.Code?.trim().toLowerCase() === DASHBOARDS_ITEM_CODE_LOWER
    );
}

function isOmittedForScopeLimitedPrincipal(item: DatasetItemResultType): boolean {
    const entityLower = item.EntityName?.trim().toLowerCase() ?? '';
    const codeLower = item.Code?.trim().toLowerCase() ?? '';
    if (SCOPE_LIMITED_OMITTED_ENTITY_NAMES.has(entityLower) || SCOPE_LIMITED_OMITTED_ITEM_CODES.has(codeLower)) {
        return true;
    }
    // Also honor ProviderBase.QueryMetadataItemCodes dynamically if new query metadata items are added
    return ProviderBase.QueryMetadataItemCodes.some((c) => c.trim().toLowerCase() === codeLower);
}

/** The wire formats `GetDatasetByName` can answer in. Each has its own memo slot. */
export type MetadataWireFormat = 'json' | 'columnar';

/** The request shapes the memo serves: no item filters, or Explorer's canonical filter set. */
export type MemoShape = 'unfiltered' | 'canonical';

/**
 * Classifies an `MJ_Metadata` request's screened item filters into a memoizable shape:
 * - `'unfiltered'` when no filters are present;
 * - `'canonical'` when `filters` matches `ProviderBase.QueryMetadataItemCodes` with unique codes
 *   in any order and every `Filter.trim() === '1=0'`;
 * - `null` otherwise, which takes the direct provider path.
 */
export function MetadataRequestShape(filters: DatasetItemFilterType[] | undefined | null): MemoShape | null {
    if (!filters || filters.length === 0) {
        return 'unfiltered';
    }
    const canonicalCodes = ProviderBase.QueryMetadataItemCodes;
    if (filters.length !== canonicalCodes.length) {
        return null;
    }
    const expected = new Set(canonicalCodes);
    const seen = new Set<string>();
    for (const filter of filters) {
        if (!filter || typeof filter.ItemCode !== 'string' || typeof filter.Filter !== 'string') {
            return null;
        }
        if (!expected.has(filter.ItemCode) || seen.has(filter.ItemCode) || filter.Filter.trim() !== '1=0') {
            return null;
        }
        seen.add(filter.ItemCode);
    }
    return 'canonical';
}

/** Internal slot shape — adds `'scope-limited'` isolation slot alongside public `'unfiltered'` / `'canonical'`. */
type InternalSlotShape = MemoShape | 'scope-limited';

/** A slot's identity: the backend the provider reads, the request shape and the wire format. */
type MemoKey = `${string}|${InternalSlotShape}|${MetadataWireFormat}`;

const WIRE_FORMATS: readonly MetadataWireFormat[] = ['json', 'columnar'];

/** Bytes per MiB for converting `cacheSettings.metadataDatasetMemoMB` into a byte budget. */
const BYTES_PER_MIB = 1024 * 1024;
/** UTF-16 upper bound (2 bytes per JS string code unit) used for O(1) body sizing. */
const UTF16_BYTES_PER_CHAR = 2;

/** BaseEntity events that mean a row the dataset may hold changed. */
const INVALIDATING_EVENT_TYPES: ReadonlySet<BaseEntityEvent['type']> = new Set<BaseEntityEvent['type']>(['save', 'delete', 'remote-invalidate']);

/** Wire shape returned by `DatasetResolverExtended.GetDatasetByName`. */
export interface MetadataDatasetResponse {
    DatasetID: string;
    DatasetName: string;
    Success: boolean;
    Status: string;
    LatestUpdateDate: Date;
    Results: string;
}

/** Applies the caller's field protection (`ProtectEncryptedFields`) to the provider's items. */
export type MetadataDatasetBuild = (items: DatasetItemResultType[]) => Promise<DatasetItemResultType[]>;

/** Serializes protected items in the slot's wire format (`SerializeDatasetItems`). */
export type MetadataDatasetSerialize = (items: DatasetItemResultType[]) => string;

type MemoSegment =
    | { kind: 'static'; serializedInner: string }
    | { kind: 'dashboards'; item: DatasetItemResultType };

interface DashboardSplitSnapshot {
    segments: readonly MemoSegment[];
    systemUserId: string | null;
}

interface MemoEntry {
    signature: string;
    checkedAt: number;
    value: MetadataDatasetResponse;
    /**
     * When `hasUserScopedDashboards` is true, holds pre-serialized static non-Dashboard segments
     * alongside the raw `MJ: Dashboards` item(s) so repeated logins reuse the ~60 MB shared base
     * and filter/serialize ONLY the tiny `Dashboards` item per caller (P1-5).
     */
    dashboardSplit?: DashboardSplitSnapshot;
    /** Lower-cased `EntityName` of every item the copy holds. */
    entityNames: ReadonlySet<string>;
    /** Whether any item's entity is restricted to the System user (`GenericDatabaseProvider.IsSystemOnlyDatasetEntity`). */
    hasSystemOnly: boolean;
    /** Whether the dataset contains non-empty `MJ: Dashboards` rows requiring per-user filtering for non-privileged callers (M11). */
    hasUserScopedDashboards: boolean;
    /** UTF-16 upper-bound byte charge (`value.Results.length * UTF16_BYTES_PER_CHAR`). */
    bytes: number;
}

type LoadOutcome =
    | { kind: 'shared'; value: MetadataDatasetResponse; hasSystemOnly: boolean; hasUserScopedDashboards: boolean }
    | { kind: 'shared-split'; value: MetadataDatasetResponse; dashboardSplit: DashboardSplitSnapshot; hasSystemOnly: boolean; hasUserScopedDashboards: true }
    | { kind: 'per-caller'; dataset: DatasetResultType; hasSystemOnly: boolean; hasUserScopedDashboards: boolean; systemUserId: string | null }
    | { kind: 'no-system-user' };

/** What a running load knows about the status it read: nothing yet, or the signature (null when the read failed). */
interface LoadStatus {
    signatureKnown: boolean;
    signature: string | null;
}

interface InFlightLoad {
    promise: Promise<LoadOutcome>;
    status: LoadStatus;
    /** Started for a caller that asked to bypass caches: it skips the provider's caches and the stored copy. */
    forced: boolean;
}

/**
 * One backend, shape and wire format: its memo, its in-flight provider read, the `Clear()` count it
 * belongs to, and a live status noted while that read's own status was still unknown.
 */
interface MemoSlot {
    memo: MemoEntry | null;
    inFlight: InFlightLoad | null;
    generation: number;
    noted: string | null;
    /** When this slot's last forced (bypass) read finished (epoch ms), for {@link MetadataDatasetMemo.MinBypassIntervalMs}. */
    lastForcedDoneAt: number | undefined;
}

/** What one load needs: the caller's provider, user and functions, and the slot generation it started in. */
interface LoadRequest {
    md: DatabaseProviderBase;
    user: UserInfo;
    build: MetadataDatasetBuild;
    serialize: MetadataDatasetSerialize;
    generationAtStart: number;
    filters: DatasetItemFilterType[] | undefined;
    /** Read past the provider's caches and never answer from the stored copy (a caller's bypass retry). */
    forceRefresh: boolean;
    /** True when the slot serves scope-limited principals with Dashboards and Queries/QuerySQLs stripped (M11). */
    stripScopeLimitedItems: boolean;
}

/** A provider with a configurable server cache verification interval (`GenericDatabaseProvider.ServerCacheVerificationTTL`). */
interface VerificationIntervalAware {
    readonly ServerCacheVerificationTTL: number;
}

function IsVerificationIntervalAware(provider: object): provider is VerificationIntervalAware {
    return 'ServerCacheVerificationTTL' in provider && typeof provider.ServerCacheVerificationTTL === 'number';
}

/**
 * The metadata source a provider reads: its database connection and its MJ core schema. Two core
 * schemas on one database are different sources; equivalent providers on one source share a slot.
 */
export function MetadataBackendIdentity(md: DatabaseProviderBase): string {
    return `${md.InstanceConnectionString}|${md.MJCoreSchemaName}`;
}

/** A provider that reports how deep its open transaction is (`DatabaseProviderBase.TransactionDepth`). */
interface TransactionAware {
    readonly TransactionDepth: number;
}

function IsTransactionAware(provider: object): provider is TransactionAware {
    return 'TransactionDepth' in provider && typeof provider.TransactionDepth === 'number';
}

/**
 * Keeps one serialized copy of `MJ_Metadata` per backend, request shape and wire format,
 * revalidating against `GetDatasetStatusByName` after {@link RecheckMs}.
 *
 * Slots are keyed by {@link MetadataBackendIdentity} (connection and MJ core schema), so providers on one
 * source share a copy and a server connected to several databases, or to several core schemas on one
 * database, never serves one source's metadata for another. A slot is created on first use; there are
 * at most sources × shapes × formats of them.
 *
 * A caller that saw rows older than a live status (another replica answered its status read) retries
 * with `bypassCache`: that skips the stored copy and any build already running that is not itself a
 * bypass, and reads past the provider's own caches. Concurrent bypassing callers share one such build.
 *
 * Each wire format has its own slot, so a columnar caller is never served the JSON copy or the
 * reverse. Concurrent callers of one slot share the provider read. Two formats that are cold
 * together each read the provider once: sharing one read across formats would mean holding the
 * unserialized items, which is the memory this memo exists to avoid.
 *
 * A copy is dropped when:
 * - a status read anywhere in the process ({@link NoteLiveStatus}) reports a different signature;
 * - a local save, delete or remote invalidation names an entity the dataset holds, and again once
 *   the writer's transaction settles;
 * - another server announces a metadata change ({@link Clear}, from `RouteSharedCacheEvent`).
 *
 * When any item has an encrypted field, each caller runs its own `build` (`ProtectEncryptedFields`)
 * on the shared read and nothing is memoized. Nothing is memoized either when the status read fails
 * or throws, the dataset reports a failure, or any item has `Success === false`. The provider's items
 * are passed through as they are, so their frozen result arrays still qualify for the columnar fast path.
 */
export class MetadataDatasetMemo extends BaseSingleton<MetadataDatasetMemo> {
    /** How long a served copy is trusted before the dataset status (one SQL batch) is read again. */
    public static RecheckMs: number = 5000; // 5000: matches the server cache's verification interval
    /**
     * After a forced (bypass) read finishes, further bypasses of that slot are not forced for this
     * long: each checks the dataset status (one small query) and gets the stored copy while that is
     * unchanged, or a normal rebuild when it changed. A bypass arriving while a forced read runs joins it. Counted from the read's end, not its start, so a client calling `BypassCache`
     * in a loop gets at most one forced read per read time plus this interval instead of keeping the
     * database reading the whole metadata set (about 60 MB) and dropping the copy for everyone.
     * 2000: short next to the 5 s recheck, so a client's single retry after a stale status still gets
     * rows read at most that long before its retry.
     */
    public static MinBypassIntervalMs: number = 2000;
    /** Default MiB budget for retained `MJ_Metadata` bodies when `Configure` is not called or receives `undefined`. */
    /**
     * 256: on a core MJ database of 553 entities the four bodies measured, at the UTF-16 bound,
     * unfiltered JSON 62.60 + unfiltered columnar 29.89 + canonical JSON 60.30 + canonical columnar
     * 28.02 = 180.82 MiB. 256 keeps all four with about 40% room for deployments with more entities.
     */
    public static readonly DefaultBudgetMiB: number = 256;

    private readonly slots = new Map<MemoKey, MemoSlot>();
    private budgetBytes: number = MetadataDatasetMemo.DefaultBudgetMiB * BYTES_PER_MIB;
    private usedBytes: number = 0;
    /**
     * Lower-cased names of every entity a load of the dataset has returned. Empty until a process's
     * first data read returns; until then {@link onBusEvent} treats every write as a possible member
     * write while a build is running, so a save during the first build still detaches it.
     */
    private readonly memberEntityNames = new Set<string>();
    /** Writers whose open transaction is being watched, so many saves in one transaction share one watch. */
    private readonly watchedWriters = new WeakSet<TransactionAware>();
    /** The event bus the subscription is attached to: `MJGlobal.Reset()` replaces it. */
    private wiredBus: Observable<MJEvent> | null = null;
    private busSubscription: Subscription | null = null;

    protected constructor() {
        super();
        this.ensureBusSubscription();
    }

    /** Process-wide singleton instance. */
    public static get Instance(): MetadataDatasetMemo {
        return super.getInstance<MetadataDatasetMemo>();
    }

    /**
     * Serves `MJ_Metadata` for `md`'s backend in `format` and `shape` from that slot's memo within
     * {@link RecheckMs} (or the provider's shorter `ServerCacheVerificationTTL`; `0` rechecks every call),
     * revalidating on status change. `build` runs per caller under the caller's own `user` whenever any
     * item's entity declares encrypted fields; `serialize` produces the body in `format`. `bypassCache`
     * is a client's retry after it saw older rows than a live status: see the class comment.
     */
    public async Serve(
        md: DatabaseProviderBase,
        user: UserInfo,
        format: MetadataWireFormat,
        shape: MemoShape,
        build: MetadataDatasetBuild,
        serialize: MetadataDatasetSerialize,
        filters?: DatasetItemFilterType[],
        bypassCache: boolean = false,
    ): Promise<MetadataDatasetResponse> {
        this.ensureBusSubscription();
        const isSystemCaller = WellKnownUserSource.Instance.IsSystemUser(user);
        const isScopeLimited = IsMetadataScopeLimitedPrincipal(user);
        const isPrivilegedDashboard = this.isPrivilegedDashboardReader(user);
        const slotShape: InternalSlotShape = isScopeLimited ? 'scope-limited' : shape;
        const slot = this.slotFor(MemoKeyOf(MetadataBackendIdentity(md), slotShape, format));
        const effectiveFilters = shape === 'canonical' ? filters : undefined;
        const honourBypass = bypassCache && this.bypassAllowed(slot);
        if (honourBypass) {
            this.bypassStaleWork(slot);
        }
        const memo = slot.memo;
        // A bypass, honoured or not, never takes the copy on trust: one suppressed by the interval may
        // come from a client that saw a newer status than this copy (a change committed just after the
        // last forced read), so it goes through the status check below, which reuses the copy only when
        // the status is unchanged and otherwise reads the rows again.
        if (!bypassCache && memo && this.stillFresh(memo, md)) {
            if (memo.hasSystemOnly && !isSystemCaller) {
                return this.servePerCaller(md, user, effectiveFilters, build, serialize, isScopeLimited);
            }
            if (!memo.hasUserScopedDashboards || isPrivilegedDashboard) {
                return memo.value;
            }
            if (memo.dashboardSplit) {
                return this.materializeFromSplit(memo.value, memo.dashboardSplit, user, md, serialize);
            }
            return this.servePerCaller(md, user, effectiveFilters, build, serialize, isScopeLimited);
        }

        const outcome = await this.getOrStartLoad(slot, {
            md,
            user,
            build,
            serialize,
            generationAtStart: slot.generation,
            filters: effectiveFilters,
            forceRefresh: honourBypass,
            stripScopeLimitedItems: isScopeLimited,
        });
        if (
            outcome.kind === 'no-system-user' ||
            (outcome.hasSystemOnly && !isSystemCaller)
        ) {
            return this.servePerCaller(md, user, effectiveFilters, build, serialize, isScopeLimited);
        }
        if (outcome.kind === 'shared-split') {
            if (isPrivilegedDashboard) {
                return outcome.value;
            }
            return this.materializeFromSplit(outcome.value, outcome.dashboardSplit, user, md, serialize);
        }
        if (outcome.kind === 'shared' && outcome.hasUserScopedDashboards && !isPrivilegedDashboard) {
            return this.servePerCaller(md, user, effectiveFilters, build, serialize, isScopeLimited);
        }
        if (outcome.kind === 'per-caller') {
            const scopedItems = await this.applyCallerItemProjection(
                outcome.dataset.Results,
                user,
                outcome.systemUserId,
                md,
                isScopeLimited
            );
            return this.toResponse(outcome.dataset, serialize(await build(scopedItems)));
        }
        return outcome.value;
    }

    /**
     * Sets the per-process byte budget for retained `MJ_Metadata` bodies (`cacheSettings.metadataDatasetMemoMB`).
     * `0` disables retention while concurrent callers still share one in-flight build; `undefined` restores the default.
     */
    public Configure(budgetMiB: number | undefined): void {
        if (budgetMiB === undefined) {
            this.budgetBytes = MetadataDatasetMemo.DefaultBudgetMiB * BYTES_PER_MIB;
        } else if (Number.isNaN(budgetMiB) || budgetMiB <= 0) {
            this.budgetBytes = 0;
        } else {
            this.budgetBytes = budgetMiB * BYTES_PER_MIB;
        }
        if (this.budgetBytes === 0 || this.usedBytes > this.budgetBytes) {
            for (const slot of this.slots.values()) {
                this.dropMemo(slot);
            }
        }
    }

    /** Clears every slot's memo, detaches its in-flight load, and stops that load from filling the memo. */
    public Clear(): void {
        for (const slot of this.slots.values()) {
            this.dropMemo(slot);
            this.detach(slot);
        }
    }

    /**
     * Applies a live status that some caller just read for `backend` ({@link MetadataBackendIdentity}) and
     * `shape`, in both formats:
     * - a stored copy with another signature is dropped;
     * - a running load whose own status read returned another signature is detached, as by {@link Clear};
     * - a running load whose status read has not returned yet keeps running, and compares its signature
     *   with this one when it does (see {@link loadFromProvider}). Concurrent callers of an unchanged
     *   dataset therefore still share one build.
     */
    public NoteLiveStatus(backend: string, shape: MemoShape, signature: string): void {
        this.ensureBusSubscription();
        const shapesToNotify: readonly InternalSlotShape[] = [shape, 'scope-limited'];
        for (const targetShape of shapesToNotify) {
            for (const format of WIRE_FORMATS) {
                const slot = this.slots.get(MemoKeyOf(backend, targetShape, format));
                if (slot) {
                    this.applyLiveStatus(slot, signature);
                }
            }
        }
    }

    private applyLiveStatus(slot: MemoSlot, signature: string): void {
        if (slot.memo && slot.memo.signature !== signature) {
            this.dropMemo(slot);
        }
        const load = slot.inFlight;
        if (!load) {
            return;
        }
        if (!load.status.signatureKnown) {
            slot.noted = signature;
        } else if (load.status.signature !== signature) {
            this.detach(slot);
        }
    }

    /**
     * Whether a bypass is honoured now: a forced read is running (the caller joins it, at no extra
     * cost), or none finished within {@link MinBypassIntervalMs}.
     */
    private bypassAllowed(slot: MemoSlot): boolean {
        if (slot.inFlight?.forced) {
            return true;
        }
        return slot.lastForcedDoneAt === undefined || Date.now() - slot.lastForcedDoneAt >= MetadataDatasetMemo.MinBypassIntervalMs;
    }

    /**
     * A bypassing caller: drops the stored copy and detaches a running build that is not itself a
     * bypass, so neither answers it. A running bypass build is kept, and the caller joins it.
     */
    private bypassStaleWork(slot: MemoSlot): void {
        if (slot.inFlight?.forced) {
            return;
        }
        this.dropMemo(slot);
        this.detach(slot);
    }

    /**
     * Whether a stored copy may be served without a status read: within {@link RecheckMs}, or within the
     * provider's `ServerCacheVerificationTTL` when that is shorter. A TTL of `0` verifies every call.
     */
    private stillFresh(memo: MemoEntry, md: DatabaseProviderBase): boolean {
        const window = IsVerificationIntervalAware(md)
            ? Math.min(MetadataDatasetMemo.RecheckMs, md.ServerCacheVerificationTTL)
            : MetadataDatasetMemo.RecheckMs;
        return window > 0 && Date.now() - memo.checkedAt <= window;
    }

    /** Moves the slot to a new generation, so its running load can neither fill it nor be joined. */
    private detach(slot: MemoSlot): void {
        slot.generation += 1;
        slot.inFlight = null;
        slot.noted = null;
    }

    private slotFor(key: MemoKey): MemoSlot {
        let slot = this.slots.get(key);
        if (!slot) {
            slot = { memo: null, inFlight: null, generation: 0, noted: null, lastForcedDoneAt: undefined };
            this.slots.set(key, slot);
        }
        return slot;
    }

    private getOrStartLoad(slot: MemoSlot, request: LoadRequest): Promise<LoadOutcome> {
        if (!slot.inFlight) {
            const status: LoadStatus = { signatureKnown: false, signature: null };
            slot.noted = null;
            const promise: Promise<LoadOutcome> = this.loadFromProvider(slot, request, status).finally(() => {
                if (request.forceRefresh) {
                    slot.lastForcedDoneAt = Date.now();
                }
                if (slot.inFlight?.promise === promise) {
                    slot.inFlight = null;
                }
            });
            slot.inFlight = { promise, status, forced: request.forceRefresh };
        }
        return slot.inFlight.promise;
    }

    private async loadFromProvider(slot: MemoSlot, request: LoadRequest, status: LoadStatus): Promise<LoadOutcome> {
        const { md, filters } = request;
        const systemUser = await WellKnownUserSource.Instance.GetSystemUser(md);
        if (!systemUser) {
            this.store(slot, request.generationAtStart, null);
            return { kind: 'no-system-user' };
        }

        // Shared-Cache Poisoning Rule: run the shared status probe and data read under the
        // explicit System user (both contextUser and RLSSessionContext) so an end-user's
        // ambient RLS identity never truncates or skews the process-wide memo.
        const signature = await RLSSessionContext.Instance.RunWithUser(systemUser, () =>
            this.readSignature(md, systemUser, filters),
        );
        this.settleLoadStatus(slot, request, status, signature);
        const current = slot.memo;
        if (!request.forceRefresh && signature && current?.signature === signature && slot.generation === request.generationAtStart) {
            current.checkedAt = Date.now();
            if (current.hasUserScopedDashboards && current.dashboardSplit) {
                return {
                    kind: 'shared-split',
                    value: current.value,
                    dashboardSplit: current.dashboardSplit,
                    hasSystemOnly: current.hasSystemOnly,
                    hasUserScopedDashboards: true,
                };
            }
            return {
                kind: 'shared',
                value: current.value,
                hasSystemOnly: current.hasSystemOnly,
                hasUserScopedDashboards: current.hasUserScopedDashboards,
            };
        }

        const result = await RLSSessionContext.Instance.RunWithUser(systemUser, () =>
            md.GetDatasetByName(METADATA_DATASET_NAME, filters, systemUser, undefined, request.forceRefresh),
        );
        if (!result) {
            throw new Error(`Error retrieving Dataset: ${METADATA_DATASET_NAME}`);
        }
        const entityNames = this.noteMemberEntities(result.Results);
        // Check system-only membership before encrypted fields so a dataset containing both
        // never hands the System user's unrestricted items to a non-system per-caller path.
        const hasSystemOnly = this.hasSystemOnlyEntities(result.Results);

        // For scope-limited principals, strip MJ: Dashboards and MJ: Queries / Query SQLs before
        // sharing/memoizing inside the isolated 'scope-limited' slot (M11).
        const effectiveResult: DatasetResultType = request.stripScopeLimitedItems
            ? { ...result, Results: this.stripScopeLimitedItems(result.Results) }
            : result;

        // When MJ: Dashboards has rows (non-scope-limited slot), each non-privileged caller receives
        // only dashboards they own, built-in code/system dashboards, or dashboards granted via
        // DashboardPermission / DashboardCategoryPermission (M11), while the ~60 MB static base stays cached (P1-5).
        const hasUserScopedDashboards = !request.stripScopeLimitedItems && this.hasDashboardRows(effectiveResult.Results);

        if (this.hasEncryptedFields(effectiveResult.Results, md)) {
            this.store(slot, request.generationAtStart, null);
            return {
                kind: 'per-caller',
                dataset: effectiveResult,
                hasSystemOnly,
                hasUserScopedDashboards,
                systemUserId: systemUser.ID ?? null,
            };
        }
        if (hasUserScopedDashboards) {
            const splitBuilt = await this.buildSharedSplit(
                slot,
                request,
                effectiveResult,
                signature,
                entityNames,
                hasSystemOnly,
                systemUser.ID ?? null,
            );
            if (splitBuilt) {
                return splitBuilt;
            }
            return {
                kind: 'per-caller',
                dataset: effectiveResult,
                hasSystemOnly,
                hasUserScopedDashboards,
                systemUserId: systemUser.ID ?? null,
            };
        }
        return {
            kind: 'shared',
            value: await this.buildShared(
                slot,
                request,
                effectiveResult,
                signature,
                entityNames,
                hasSystemOnly,
                false,
            ),
            hasSystemOnly,
            hasUserScopedDashboards: false,
        };
    }

    /** Executes the unshared per-caller read directly with the caller's own identity. */
    private async servePerCaller(
        md: DatabaseProviderBase,
        user: UserInfo,
        filters: DatasetItemFilterType[] | undefined,
        build: MetadataDatasetBuild,
        serialize: MetadataDatasetSerialize,
        isScopeLimited: boolean = IsMetadataScopeLimitedPrincipal(user),
    ): Promise<MetadataDatasetResponse> {
        const result = await md.GetDatasetByName(METADATA_DATASET_NAME, filters, user);
        if (!result) {
            throw new Error(`Error retrieving Dataset: ${METADATA_DATASET_NAME}`);
        }
        const systemUser = await WellKnownUserSource.Instance.GetSystemUser(md);
        const scopedItems = await this.applyCallerItemProjection(
            result.Results,
            user,
            systemUser?.ID ?? null,
            md,
            isScopeLimited,
        );
        return this.toResponse(result, serialize(await build(scopedItems)));
    }

    /**
     * Records the load's own status signature. A live status noted while it was unknown, and different
     * from it, means this load read an older dataset: its callers are still served its result, but the
     * slot moves on so the result is not stored and the next caller starts a fresh build.
     */
    private settleLoadStatus(slot: MemoSlot, request: LoadRequest, status: LoadStatus, signature: string | null): void {
        status.signatureKnown = true;
        status.signature = signature;
        if (slot.generation !== request.generationAtStart) {
            return;
        }
        if (slot.noted !== null && slot.noted !== signature) {
            this.detach(slot);
        }
        slot.noted = null;
    }

    /** The status signature, or null when the status read fails or throws: then nothing is retained. */
    private async readSignature(md: DatabaseProviderBase, user: UserInfo, filters: DatasetItemFilterType[] | undefined): Promise<string | null> {
        try {
            const status = await md.GetDatasetStatusByName(METADATA_DATASET_NAME, filters, user);
            return status?.Success ? JSON.stringify(status.EntityUpdateDates) : null;
        } catch (err) {
            LogError(`MetadataDatasetMemo: the ${METADATA_DATASET_NAME} status read failed; reading the dataset without retaining it: ${err}`);
            return null;
        }
    }

    /**
     * Builds and memoizes a split `MJ_Metadata` copy: every non-Dashboard item is pre-serialized
     * once into static JSON/columnar segments, while the raw `MJ: Dashboards` item(s) are retained
     * for cheap per-caller filtering and splicing without re-querying or re-serializing the ~60 MB base.
     */
    private async buildSharedSplit(
        slot: MemoSlot,
        request: LoadRequest,
        result: DatasetResultType,
        signature: string | null,
        entityNames: ReadonlySet<string>,
        hasSystemOnly: boolean,
        systemUserId: string | null,
    ): Promise<Extract<LoadOutcome, { kind: 'shared-split' }> | null> {
        const items = await request.build(result.Results);
        const segments: MemoSegment[] = [];
        const fullInnerParts: string[] = [];
        let staticRun: DatasetItemResultType[] = [];

        const flushStaticRun = (): boolean => {
            if (staticRun.length === 0) {
                return true;
            }
            const inner = stripJsonArrayBrackets(request.serialize(staticRun));
            staticRun = [];
            if (inner === null) {
                return false;
            }
            if (inner.length > 0) {
                segments.push({ kind: 'static', serializedInner: inner });
                fullInnerParts.push(inner);
            }
            return true;
        };

        for (const item of items) {
            if (isDashboardsItem(item)) {
                if (!flushStaticRun()) {
                    return null;
                }
                const dashInner = stripJsonArrayBrackets(request.serialize([item]));
                if (dashInner === null) {
                    return null;
                }
                segments.push({ kind: 'dashboards', item });
                if (dashInner.length > 0) {
                    fullInnerParts.push(dashInner);
                }
            } else {
                staticRun.push(item);
            }
        }
        if (!flushStaticRun()) {
            return null;
        }

        const fullResults = `[${fullInnerParts.join(',')}]`;
        const value = this.toResponse(result, fullResults);
        const dashboardSplit: DashboardSplitSnapshot = { segments, systemUserId };
        const shareable = result.Success && items.every((item) => item.Success !== false);
        const entry: MemoEntry | null = signature && shareable
            ? {
                signature,
                checkedAt: Date.now(),
                value,
                dashboardSplit,
                entityNames,
                hasSystemOnly,
                hasUserScopedDashboards: true,
                bytes: fullResults.length * UTF16_BYTES_PER_CHAR,
            }
            : null;
        this.store(slot, request.generationAtStart, entry);
        return {
            kind: 'shared-split',
            value,
            dashboardSplit,
            hasSystemOnly,
            hasUserScopedDashboards: true,
        };
    }

    /**
     * Reuses pre-serialized static segments from a cached `MJ_Metadata` snapshot and filters/serializes
     * ONLY the `MJ: Dashboards` segment for `user`.
     */
    private async materializeFromSplit(
        baseValue: MetadataDatasetResponse,
        split: DashboardSplitSnapshot,
        user: UserInfo,
        md: DatabaseProviderBase,
        serialize: MetadataDatasetSerialize,
    ): Promise<MetadataDatasetResponse> {
        const grants = await this.loadDashboardGrantsForUser(user, md);
        const innerParts: string[] = [];
        for (const segment of split.segments) {
            if (segment.kind === 'static') {
                if (segment.serializedInner.length > 0) {
                    innerParts.push(segment.serializedInner);
                }
                continue;
            }
            const rawRows = Array.isArray(segment.item.Results) ? segment.item.Results : [];
            const filteredRows = rawRows.filter((row: Record<string, unknown>) =>
                this.canUserReadDashboardRow(row, user, split.systemUserId, grants)
            );
            LocalCacheManager.FreezeSharedCachePayload({ results: filteredRows });
            const filteredItem: DatasetItemResultType = { ...segment.item, Results: filteredRows };
            const inner = stripJsonArrayBrackets(serialize([filteredItem]));
            if (inner !== null && inner.length > 0) {
                innerParts.push(inner);
            }
        }
        return { ...baseValue, Results: `[${innerParts.join(',')}]` };
    }

    /** Returns true when `user` is System, an Owner, or holds the System role and sees all dashboards. */
    private isPrivilegedDashboardReader(user: UserInfo | undefined | null): boolean {
        if (!user) {
            return false;
        }
        return (
            WellKnownUserSource.Instance.IsSystemUser(user) ||
            user.Type?.trim().toLowerCase() === 'owner' ||
            Boolean(user.UserRoles?.some((r) => r.Role?.trim().toLowerCase() === 'system'))
        );
    }

    /** Builds the response every caller of the slot shares, and memoizes it when it is complete. */
    private async buildShared(
        slot: MemoSlot,
        request: LoadRequest,
        result: DatasetResultType,
        signature: string | null,
        entityNames: ReadonlySet<string>,
        hasSystemOnly: boolean,
        hasUserScopedDashboards: boolean,
    ): Promise<MetadataDatasetResponse> {
        const items = await request.build(result.Results);
        const value = this.toResponse(result, request.serialize(items));
        const shareable = result.Success && items.every((item) => item.Success !== false);
        const entry: MemoEntry | null = signature && shareable
            ? {
                signature,
                checkedAt: Date.now(),
                value,
                entityNames,
                hasSystemOnly,
                hasUserScopedDashboards,
                bytes: value.Results.length * UTF16_BYTES_PER_CHAR,
            }
            : null;
        this.store(slot, request.generationAtStart, entry);
        return value;
    }

    /** Writes the slot's memo unless the slot moved to a new generation after the load started. */
    private store(slot: MemoSlot, generationAtStart: number, entry: MemoEntry | null): void {
        if (slot.generation !== generationAtStart) {
            return;
        }
        // Release the slot's previous charge before checking fit, so a replacement is not
        // refused because of the body it replaces.
        this.dropMemo(slot);
        if (!entry || this.budgetBytes <= 0 || this.usedBytes + entry.bytes > this.budgetBytes) {
            return;
        }
        slot.memo = entry;
        this.usedBytes += entry.bytes;
    }

    private dropMemo(slot: MemoSlot): void {
        if (slot.memo) {
            this.usedBytes -= slot.memo.bytes;
            slot.memo = null;
        }
    }

    /** The lower-cased entity names of `items`, also remembered so a write to one of them clears the memo. */
    private noteMemberEntities(items: readonly DatasetItemResultType[]): ReadonlySet<string> {
        const names = new Set<string>();
        for (const item of items) {
            const name = item.EntityName?.trim().toLowerCase();
            if (name) {
                names.add(name);
                this.memberEntityNames.add(name);
            }
        }
        return names;
    }

    /**
     * Subscribes once per event bus, keyed on the bus object rather than a flag, the way
     * `ProviderBase.ensureStaticInvalidationSubscription` does, so `MJGlobal.Reset()` does not leave the
     * memo listening to a dead bus.
     */
    private ensureBusSubscription(): void {
        const bus = MJGlobal.Instance.GetEventListener(false);
        if (this.wiredBus === bus) {
            return;
        }
        this.busSubscription?.unsubscribe();
        this.wiredBus = bus;
        this.busSubscription = bus.subscribe((event) => this.onBusEvent(event));
    }

    private onBusEvent(event: MJEvent): void {
        if (event.event !== MJEventType.ComponentEvent || event.eventCode !== BaseEntity.BaseEventCode) {
            return;
        }
        const entityEvent: BaseEntityEvent | null | undefined = event.args;
        if (!entityEvent || !INVALIDATING_EVENT_TYPES.has(entityEvent.type)) {
            return;
        }
        const entityName = (entityEvent.baseEntity?.EntityInfo?.Name ?? entityEvent.entityName)?.trim().toLowerCase();
        if (!entityName || !this.mayHoldEntity(entityName)) {
            return;
        }
        this.Clear();
        const writer = entityEvent.baseEntity?.ProviderToUse;
        if (writer && IsTransactionAware(writer) && writer.TransactionDepth > 0) {
            this.clearWhenTransactionSettles(writer);
        }
    }

    /**
     * Whether a write to `entityName` can change what a stored copy or a running build holds. Before
     * the first data read returns, membership is unknown: any write counts while a build is running
     * (nothing is stored yet, so with no build running there is nothing to invalidate).
     */
    private mayHoldEntity(entityName: string): boolean {
        if (this.memberEntityNames.size > 0) {
            return this.memberEntityNames.has(entityName);
        }
        for (const slot of this.slots.values()) {
            if (slot.inFlight) {
                return true;
            }
        }
        return false;
    }

    /**
     * The event fires inside the writer's still-open transaction, so a build in that window can read
     * rows the commit has not settled. Clears again once the transaction closes, or after
     * `UserCache.MaxTransactionWaits` checks, the bound `UserCache` uses for a transaction that leaked.
     */
    private clearWhenTransactionSettles(writer: TransactionAware): void {
        if (this.watchedWriters.has(writer)) {
            return;
        }
        this.watchedWriters.add(writer);
        this.scheduleTransactionCheck(writer, 0);
    }

    private scheduleTransactionCheck(writer: TransactionAware, waits: number): void {
        const timer = setTimeout(() => {
            const waited = waits + 1;
            if (writer.TransactionDepth > 0 && waited < UserCache.MaxTransactionWaits) {
                this.scheduleTransactionCheck(writer, waited);
                return;
            }
            this.watchedWriters.delete(writer);
            this.Clear();
        }, UserCache.TransactionWaitMs);
        timer.unref();
    }

    private hasSystemOnlyEntities(items: readonly DatasetItemResultType[]): boolean {
        return items.some((item) => GenericDatabaseProvider.IsSystemOnlyDatasetEntity(item.EntityName));
    }

    private hasDashboardRows(items: readonly DatasetItemResultType[]): boolean {
        return items.some((item) => isDashboardsItem(item) && Array.isArray(item.Results) && item.Results.length > 0);
    }

    /** Replaces `MJ: Dashboards` and `MJ: Queries` / `MJ: Query SQLs` items with empty row arrays for scope-limited principals. */
    private stripScopeLimitedItems(items: readonly DatasetItemResultType[]): DatasetItemResultType[] {
        return items.map((item) => (isOmittedForScopeLimitedPrincipal(item) ? { ...item, Results: [] } : item));
    }

    /**
     * Applies per-caller item projection for `MJ_Metadata` (M11):
     * - Scope-limited principals receive empty `Results` for `MJ: Dashboards` and all 9 `MJ: Queries` / `MJ: Query *` items.
     * - System user, Owners, and System-role callers receive all `MJ: Dashboards` rows unmodified.
     * - Ordinary authenticated users receive ONLY dashboards they own, built-in Code/System dashboards,
     *   or dashboards granted via `MJ: Dashboard Permissions` / `MJ: Dashboard Category Permissions` / owned categories.
     */
    private async applyCallerItemProjection(
        items: readonly DatasetItemResultType[],
        user: UserInfo,
        systemUserId: string | null,
        md: DatabaseProviderBase,
        isScopeLimited: boolean,
    ): Promise<DatasetItemResultType[]> {
        if (isScopeLimited) {
            return this.stripScopeLimitedItems(items);
        }
        if (this.isPrivilegedDashboardReader(user) || !this.hasDashboardRows(items)) {
            return [...items];
        }
        const grants = await this.loadDashboardGrantsForUser(user, md);
        return items.map((item) => {
            if (!isDashboardsItem(item) || !Array.isArray(item.Results) || item.Results.length === 0) {
                return item;
            }
            const filtered = item.Results.filter((row: Record<string, unknown>) =>
                this.canUserReadDashboardRow(row, user, systemUserId, grants)
            );
            LocalCacheManager.FreezeSharedCachePayload({ results: filtered });
            return { ...item, Results: filtered };
        });
    }

    private canUserReadDashboardRow(
        row: Record<string, unknown>,
        user: UserInfo,
        systemUserId: string | null,
        grants: { GrantedDashboardIds: UUIDSet; GrantedCategoryIds: UUIDSet },
    ): boolean {
        const dashId = typeof row['ID'] === 'string' ? row['ID'] : '';
        const ownerId = typeof row['UserID'] === 'string' ? row['UserID'] : '';
        const categoryId = typeof row['CategoryID'] === 'string' ? row['CategoryID'] : '';
        const dashType = typeof row['Type'] === 'string' ? row['Type'].trim().toLowerCase() : '';
        if (ownerId && UUIDsEqual(ownerId, user.ID)) {
            return true;
        }
        // Built-in compiled Code dashboards and system-owned (or ownerless) dashboards
        if (
            dashType === 'code' ||
            !ownerId ||
            (systemUserId && UUIDsEqual(ownerId, systemUserId)) ||
            UUIDsEqual(ownerId, SYSTEM_USER_ID)
        ) {
            return true;
        }
        if (dashId && grants.GrantedDashboardIds.Has(dashId)) {
            return true;
        }
        if (categoryId && grants.GrantedCategoryIds.Has(categoryId)) {
            return true;
        }
        return false;
    }

    /**
     * Collects dashboard IDs and category IDs readable by `user` via `DashboardEngine` (when loaded)
     * or via targeted `RunView` queries when the engine is cold. Fails closed on error.
     */
    private async loadDashboardGrantsForUser(
        user: UserInfo,
        md: DatabaseProviderBase,
    ): Promise<{ GrantedDashboardIds: UUIDSet; GrantedCategoryIds: UUIDSet }> {
        const grantedDashboardIds = new UUIDSet();
        const grantedCategoryIds = new UUIDSet();
        if (!user?.ID) {
            return { GrantedDashboardIds: grantedDashboardIds, GrantedCategoryIds: grantedCategoryIds };
        }

        // Fast path: DashboardEngine already loaded in memory
        try {
            const engine = DashboardEngine.Instance;
            if (engine.Loaded) {
                for (const perm of engine.DashboardPermissions) {
                    if (perm.CanRead && UUIDsEqual(perm.UserID, user.ID) && perm.DashboardID) {
                        grantedDashboardIds.Add(perm.DashboardID);
                    }
                }
                for (const catPerm of engine.DashboardCategoryPermissions) {
                    if (catPerm.CanRead && UUIDsEqual(catPerm.UserID, user.ID) && catPerm.DashboardCategoryID) {
                        grantedCategoryIds.Add(catPerm.DashboardCategoryID);
                    }
                }
                for (const cat of engine.DashboardCategories) {
                    if (cat.UserID && UUIDsEqual(cat.UserID, user.ID) && cat.ID) {
                        grantedCategoryIds.Add(cat.ID);
                    }
                }
                return { GrantedDashboardIds: grantedDashboardIds, GrantedCategoryIds: grantedCategoryIds };
            }
        } catch {
            // Fall through to DB lookup when engine is cold or permission-constrained
        }

        // Cold-cache fallback: query permission rows via provider when RunView is available
        if (typeof (md as unknown as { RunView?: unknown }).RunView !== 'function') {
            return { GrantedDashboardIds: grantedDashboardIds, GrantedCategoryIds: grantedCategoryIds };
        }
        try {
            const rv = RunView.FromMetadataProvider(md);
            const escapedUserId = EscapeSQLString(user.ID);
            // Fetch CanRead in JS to remain dialect-neutral across SQL Server (bit 1) and PostgreSQL (boolean true)
            const [directRes, catPermRes, ownedCatRes] = await Promise.all([
                rv.RunView<{ DashboardID: string; CanRead: boolean | number }>({
                    EntityName: 'MJ: Dashboard Permissions',
                    ExtraFilter: `UserID='${escapedUserId}'`,
                    Fields: ['DashboardID', 'CanRead'],
                    ResultType: 'simple',
                }, user),
                rv.RunView<{ DashboardCategoryID: string; CanRead: boolean | number }>({
                    EntityName: 'MJ: Dashboard Category Permissions',
                    ExtraFilter: `UserID='${escapedUserId}'`,
                    Fields: ['DashboardCategoryID', 'CanRead'],
                    ResultType: 'simple',
                }, user),
                rv.RunView<{ ID: string }>({
                    EntityName: 'MJ: Dashboard Categories',
                    ExtraFilter: `UserID='${escapedUserId}'`,
                    Fields: ['ID'],
                    ResultType: 'simple',
                }, user),
            ]);
            if (directRes?.Success && Array.isArray(directRes.Results)) {
                for (const r of directRes.Results) {
                    if (r.DashboardID && (r.CanRead === true || r.CanRead === 1)) {
                        grantedDashboardIds.Add(r.DashboardID);
                    }
                }
            }
            if (catPermRes?.Success && Array.isArray(catPermRes.Results)) {
                for (const r of catPermRes.Results) {
                    if (r.DashboardCategoryID && (r.CanRead === true || r.CanRead === 1)) {
                        grantedCategoryIds.Add(r.DashboardCategoryID);
                    }
                }
            }
            if (ownedCatRes?.Success && Array.isArray(ownedCatRes.Results)) {
                for (const r of ownedCatRes.Results) {
                    if (r.ID) grantedCategoryIds.Add(r.ID);
                }
            }
        } catch (err) {
            LogError(`MetadataDatasetMemo: failed to load dashboard permissions for user ${user.ID}; failing closed: ${err}`);
        }
        return { GrantedDashboardIds: grantedDashboardIds, GrantedCategoryIds: grantedCategoryIds };
    }

    private hasEncryptedFields(items: readonly DatasetItemResultType[], md: DatabaseProviderBase): boolean {
        return items.some((item) => (md.EntityByName(item.EntityName)?.EncryptedFields?.length ?? 0) > 0);
    }

    private toResponse(result: DatasetResultType, serializedItems: string): MetadataDatasetResponse {
        return {
            DatasetID: result.DatasetID,
            DatasetName: result.DatasetName,
            Success: result.Success,
            Status: result.Status,
            LatestUpdateDate: result.LatestUpdateDate,
            Results: serializedItems,
        };
    }
}

function stripJsonArrayBrackets(serialized: string): string | null {
    const trimmed = serialized.trim();
    if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
        return null;
    }
    return trimmed.slice(1, -1);
}

function MemoKeyOf(backend: string, shape: InternalSlotShape, format: MetadataWireFormat): MemoKey {
    return `${backend}|${shape}|${format}`;
}
