/**
 * Approval fingerprints for queries, user views, dashboards and components.
 *
 * An approval names the definition that was approved, not just the record: when a record is
 * approved, the server stores a fingerprint of its material fields (what decides what it runs or
 * returns). The approval is current only while the record's status is Approved AND that stored
 * fingerprint equals the fingerprint of the definition as it stands now. Edit a material field
 * and the approval goes stale; restore it exactly and the approval is current again.
 *
 * Each fingerprint is `ComputeContentHashAsync` (SHA-256 over canonical JSON) of the material
 * fields only, so a change to a description or a name never makes an approval stale. Child rows
 * (a query's dialect variants and parameters) are sorted by a semantic key first, so the same
 * rows read back in a different order give the same fingerprint.
 */
import { AuthorizationEvaluator, CanonicalCompositeFilterKey, CODE_FALLBACK_LIMITS, CONTEXT_TOKEN_CONTRACT_VERSION, LimitsConfigResolver, LogError, RequiresRuntimeFilterCompilation } from '@memberjunction/core';
import type { FilterNode, IMetadataProvider, IRunViewProvider, RunViewResult, UserInfo } from '@memberjunction/core';
import { ComputeContentHashAsync, EscapeSQLString, NormalizeUUID, OrdinalCompare, UUIDsEqual } from '@memberjunction/global';
import type {
    MJComponentEntity,
    MJDashboardEntity,
    MJQueryEntity,
    MJQueryParameterEntity,
    MJQueryPermissionEntity,
    MJQuerySQLEntity,
    MJUserViewEntity
} from '../generated/entity_subclasses';
import { QueryEngine } from '../engines/QueryEngine';
import { CanonFingerprintRecording } from '../graph/canon-members/CanonFingerprintRecording';

/**
 * Where a record's approval stands.
 * - `Current`: Approved, and the stored fingerprint matches the definition as it stands now.
 * - `NotApproved`: the status is not Approved.
 * - `Stale`: Approved, but the definition changed since (or no fingerprint was stored).
 */
export type ApprovalState = 'Current' | 'NotApproved' | 'Stale';

/**
 * A query's material fields on its own row: what decides what it runs. The fingerprint covers
 * these with the query's dialect and parameter rows.
 */
export const QUERY_DEFINITION_FIELD_NAMES = ['SQL', 'UsesTemplate', 'ExternalDataSourceID', 'SecurityMode'] as const;

/**
 * A query's fields that decide what other queries compose when they reference it. Composition
 * resolves `{{query:"Category/Name"}}` by path when the composing query runs, and only a
 * `Reusable` query can be composed, so renaming or moving an Approved query, or making it
 * reusable, changes what other Approved queries run. These are not in the fingerprint (a rename
 * does not change what the query itself runs), but a change to them by a user who does not hold
 * `Queries: Approve` returns an Approved query to Pending, like a definition change.
 */
export const QUERY_COMPOSITION_FIELD_NAMES = ['Name', 'CategoryID', 'Reusable'] as const;

/** A query's material fields. */
export type QueryDefinitionFields = Pick<MJQueryEntity, 'SQL' | 'UsesTemplate' | 'ExternalDataSourceID'> & {
    /**
     * Execution security context (`'Invoker'` default or `'Definer'` opt-in).
     * Hashed only when `'Definer'` so existing `'Invoker'` query fingerprints remain byte-for-byte
     * identical while any switch between `'Invoker'` and `'Definer'` invalidates prior approval.
     */
    SecurityMode?: MJQueryEntity['SecurityMode'] | null;
};

/** A query's child rows that are part of its definition: dialect variants, parameter contract, and (for Definer mode) role permissions. */
export interface QueryDefinitionRows {
    SQLs: ReadonlyArray<Pick<MJQuerySQLEntity, 'SQLDialectID' | 'SQL'>>;
    Parameters: ReadonlyArray<Pick<MJQueryParameterEntity, 'Name' | 'Type' | 'IsRequired' | 'ValidationFilters' | 'IsServerSet'>>;
    /**
     * Role permissions granted on this query. Hashed ONLY when `query.SecurityMode === 'Definer'`
     * so existing `'Invoker'` query fingerprints stay byte-for-byte unchanged while any role-list
     * tampering on a `'Definer'` query invalidates its approval fingerprint.
     */
    Permissions?: ReadonlyArray<Pick<MJQueryPermissionEntity, 'RoleID'>>;
}

/** A user view's material fields: what decides which rows it returns. */
export type UserViewDefinitionFields = Pick<MJUserViewEntity, 'EntityID' | 'WhereClause' | 'CustomWhereClause' | 'SmartFilterWhereClause' | 'Properties'> & {
    /**
     * The alternate base view the view reads from (`MJUserViewEntityExtended.AlternateBaseView`).
     * It decides which rows the view returns, so it is part of the definition when set.
     */
    AlternateBaseView?: string | null;
    /**
     * Structured FilterState JSON. Hashed only when `RequiresRuntimeFilterCompilation` is true
     * (because such views store a constant fail-closed `WhereClause = '1 = 0'`), preserving
     * existing view fingerprints byte-for-byte.
     */
    FilterState?: string | null;
};

/** A dashboard's material fields: what it renders and runs. */
export type DashboardDefinitionFields = Pick<MJDashboardEntity, 'Type' | 'UIConfigDetails' | 'Code' | 'DriverClass'>;

/** A component version's material fields. */
export type ComponentDefinitionFields = Pick<MJComponentEntity, 'Specification' | 'Version'>;

/** The approval columns a state is worked out from. */
interface StoredApproval {
    Status: string | null;
    ApprovedFingerprint: string | null;
}

/**
 * Marks an `ApprovedFingerprint` the server recorded after the approval rather than at it (D55): an
 * item approved before fingerprints existed, or seeded by a migration, gets its fingerprint from the
 * definition as it stood the first time the server evaluated it. The marker is part of the stored
 * value, so no column is needed; {@link StoredFingerprintHash} strips it before any comparison.
 */
export const FINGERPRINT_RECORDED_AFTER_APPROVAL_PREFIX = 'recorded-after-approval:';

/**
 * Server operation key under which the server records the fingerprint of an approved item that has
 * none (D55). Only the entity's server class writes it, and only inside this operation.
 */
export const CANON_RECORD_APPROVED_FINGERPRINT_OPERATION = 'Canon.RecordApprovedFingerprint';

/** The stored form of a fingerprint the server recorded after the approval (D55). */
export function MarkFingerprintRecordedAfterApproval(fingerprint: string): string {
    return `${FINGERPRINT_RECORDED_AFTER_APPROVAL_PREFIX}${fingerprint}`;
}

/** True when the stored fingerprint was recorded by the server after the approval (D55). */
export function IsFingerprintRecordedAfterApproval(stored: string | null | undefined): boolean {
    return typeof stored === 'string' && stored.startsWith(FINGERPRINT_RECORDED_AFTER_APPROVAL_PREFIX);
}

/** The fingerprint hash a stored value carries, without the D55 marker; null when none is stored. */
export function StoredFingerprintHash(stored: string | null | undefined): string | null {
    if (typeof stored !== 'string') {
        return null;
    }
    const hash = IsFingerprintRecordedAfterApproval(stored) ? stored.slice(FINGERPRINT_RECORDED_AFTER_APPROVAL_PREFIX.length) : stored;
    return hash.trim().length > 0 ? hash : null;
}

/** True when no fingerprint is on record (D55: not evidence of a change). */
export function IsApprovedFingerprintMissing(stored: string | null | undefined): boolean {
    return StoredFingerprintHash(stored) === null;
}

/**
 * Where an approval stands, given its stored status and fingerprint and the current fingerprint.
 * A fingerprint the server recorded after the approval (D55) compares by its hash. No fingerprint
 * on record stays `Stale` here; the Canon member adapters treat that case as approved (D55).
 */
export function ApprovalStateOf(stored: StoredApproval, currentFingerprint: string): ApprovalState {
    if (stored.Status !== 'Approved') {
        return 'NotApproved';
    }
    return StoredFingerprintHash(stored.ApprovedFingerprint) === currentFingerprint ? 'Current' : 'Stale';
}

/**
 * The fingerprint of a query's definition: its SQL, whether it is a template, its external data
 * source, each dialect variant (by dialect), each parameter's contract (by name), and the context
 * token contract version, so a change to what `Context.*` means makes old approvals stale.
 */
export async function ComputeQueryFingerprintAsync(query: QueryDefinitionFields, rows: QueryDefinitionRows): Promise<string> {
    const sqls = rows.SQLs
        .map(s => ({ SQLDialectID: normalizeID(s.SQLDialectID), SQL: text(s.SQL) }))
        .sort((a, b) => OrdinalCompare(a.SQLDialectID, b.SQLDialectID) || OrdinalCompare(a.SQL, b.SQL));
    const parameters = rows.Parameters
        .map(p => ({
            Name: p.Name,
            Type: p.Type,
            IsRequired: !!p.IsRequired,
            ValidationFilters: text(p.ValidationFilters),
            IsServerSet: !!p.IsServerSet
        }))
        .sort((a, b) => OrdinalCompare(a.Name, b.Name));
    const definerPart = query.SecurityMode === 'Definer'
        ? {
            SecurityMode: 'Definer' as const,
            Permissions: (rows.Permissions ?? [])
                .map(p => normalizeID(p.RoleID))
                .filter((id): id is string => id !== null)
                .sort(OrdinalCompare),
        }
        : {};
    return ComputeContentHashAsync({
        Kind: 'MJ: Queries',
        ContextTokenContract: CONTEXT_TOKEN_CONTRACT_VERSION,
        SQL: text(query.SQL),
        UsesTemplate: !!query.UsesTemplate,
        ExternalDataSourceID: normalizeID(query.ExternalDataSourceID),
        // Only when 'Definer', so every existing 'Invoker' query keeps the fingerprint it already had.
        ...definerPart,
        SQLs: sqls,
        Parameters: parameters
    });
}

/** The fingerprint of a user view's definition: its entity, where clauses and properties. */
export async function ComputeUserViewFingerprintAsync(view: UserViewDefinitionFields): Promise<string> {
    return ComputeContentHashAsync({
        Kind: 'MJ: User Views',
        ContextTokenContract: CONTEXT_TOKEN_CONTRACT_VERSION,
        EntityID: normalizeID(view.EntityID),
        WhereClause: text(view.WhereClause),
        CustomWhereClause: !!view.CustomWhereClause,
        SmartFilterWhereClause: text(view.SmartFilterWhereClause),
        Properties: text(view.Properties),
        // Only when set, so a view without one keeps the fingerprint it already had.
        ...alternateBaseViewPart(view.AlternateBaseView),
        ...runtimeFilterStatePart(view.FilterState)
    });
}

/** Alternate base view names are case-insensitive, so the fingerprint uses the lowercased name. */
function alternateBaseViewPart(name: string | null | undefined): { AlternateBaseView?: string } {
    const trimmed = name?.trim();
    return trimmed ? { AlternateBaseView: trimmed.toLowerCase() } : {};
}

/**
 * Runtime-compiled views persist a constant fail-closed `WhereClause = '1 = 0'`, so their
 * canonical `FilterState` is hashed here to trigger `SOURCE_CHANGED` on edits while leaving
 * existing static-WhereClause view fingerprints completely unchanged.
 */
function runtimeFilterStatePart(filterState: string | null | undefined): { FilterState?: string } {
    const trimmed = filterState?.trim();
    if (!trimmed) return {};
    try {
        const parsed = JSON.parse(trimmed) as FilterNode;
        if (RequiresRuntimeFilterCompilation(parsed)) {
            return { FilterState: CanonicalCompositeFilterKey(parsed) };
        }
    } catch {
        // Malformed JSON contributes nothing to the fingerprint; save validation rejects it.
    }
    return {};
}

/** The fingerprint of a dashboard's definition: its type, configuration (parts, mappings, wires) and code. */
export async function ComputeDashboardFingerprintAsync(dashboard: DashboardDefinitionFields): Promise<string> {
    return ComputeContentHashAsync({
        Kind: 'MJ: Dashboards',
        ContextTokenContract: CONTEXT_TOKEN_CONTRACT_VERSION,
        Type: dashboard.Type,
        UIConfigDetails: text(dashboard.UIConfigDetails),
        Code: text(dashboard.Code),
        DriverClass: text(dashboard.DriverClass)
    });
}

/** The fingerprint of a component version's definition: its specification and version. */
export async function ComputeComponentFingerprintAsync(component: ComponentDefinitionFields): Promise<string> {
    return ComputeContentHashAsync({
        Kind: 'MJ: Components',
        Specification: text(component.Specification),
        Version: text(component.Version)
    });
}

/** A query's dialect variants and parameters as the `QueryEngine` holds them: what a run executes. */
export function QueryDefinitionRowsFromEngine(queryID: string): QueryDefinitionRows {
    const engine = QueryEngine.Instance;
    return {
        SQLs: (engine.QuerySQLs ?? []).filter(s => UUIDsEqual(s.QueryID, queryID)),
        Parameters: typeof engine.GetQueryParameters === 'function' ? engine.GetQueryParameters(queryID) : [],
        Permissions: (engine.QueryPermissions ?? []).filter(p => UUIDsEqual(p.QueryID, queryID)),
    };
}

/** Options for {@link GetQueryApprovalStateAsync}. */
export interface QueryApprovalStateOptions {
    /** Provider used to record a missing D55 fingerprint and re-read the stored approval state. */
    Provider?: IMetadataProvider;
    /**
     * When true (used by the server-side `RequireApproved` run gate) and an `Approved` query has
     * no fingerprint on record, invokes and awaits server-side fingerprint recording and re-reads
     * the stored approval before comparing.
     */
    RecordMissingFingerprint?: boolean;
    /** User context passed to the authoritative stored-approval read after recording. */
    ContextUser?: UserInfo;
    /**
     * How long to wait for the recording before deciding without it (Finding 77). Defaults to the resolved
     * `limits.Tuning.QueryApprovalRecordingWaitMs` (Finding 79), whose code default is {@link RECORDING_WAIT_MS}.
     */
    RecordingWaitMs?: number;
}

/**
 * The code default for how long the run gate waits for an awaited D55 recording (Finding 77). The
 * recording runs on its own provider instance (its own connection). When the caller's own open
 * transaction holds the query's row, the recording waits for that lock while the caller waits for the
 * recording. The gate's recording is foreground (Finding 78), so the wait never includes time queued
 * behind background recordings. A host changes the wait through `limits.Tuning.QueryApprovalRecordingWaitMs`
 * in `mj.config.cjs` (Finding 79); the rationale for the default lives with it in `CODE_FALLBACK_LIMITS`.
 */
export const RECORDING_WAIT_MS = CODE_FALLBACK_LIMITS.Tuning.QueryApprovalRecordingWaitMs;

/** The wait the host configured through `LimitsConfigResolver` (Finding 79). */
function resolveRecordingWaitMs(): number {
    return LimitsConfigResolver.Resolve().Limits.Tuning.QueryApprovalRecordingWaitMs;
}

/** Resolves true when `work` settles within `ms`, false otherwise; never rejects, and leaves `work` running. */
async function settlesWithin(work: Promise<boolean>, ms: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), ms);
    });
    try {
        return await Promise.race([work.then(() => true, () => true), timedOut]);
    } finally {
        if (timer) clearTimeout(timer);
    }
}

function isRunViewProvider(provider: unknown): provider is IRunViewProvider {
    return provider != null && typeof provider === 'object' && typeof Reflect.get(provider, 'RunView') === 'function';
}

/**
 * Re-reads a query's stored approval after its missing fingerprint was recorded. Throws, with the
 * reason and logged, when the row cannot be read in full: the approval cannot be verified, which is
 * not the same as its definition having changed.
 */
async function rereadStoredQueryApprovalAsync(
    provider: IRunViewProvider,
    query: Pick<MJQueryEntity, 'ID'> & Partial<Pick<MJQueryEntity, 'Name'>>,
    contextUser: UserInfo | undefined,
): Promise<StoredApproval> {
    const refuse = (detail: string): Error => {
        const message = `The approval of query '${query.Name ?? query.ID}' (ID: ${query.ID}) cannot be verified: its stored approval could not be re-read after recording its fingerprint (${detail}).`;
        LogError(message);
        return new Error(message);
    };
    let read: RunViewResult<{ Status: string | null; ApprovedFingerprint: string | null }>;
    try {
        read = await provider.RunView<{ Status: string | null; ApprovedFingerprint: string | null }>(
            {
                EntityName: 'MJ: Queries',
                ExtraFilter: `ID='${EscapeSQLString(query.ID)}'`,
                Fields: ['Status', 'ApprovedFingerprint'],
                ResultType: 'simple',
                BypassCache: true,
            },
            contextUser,
        );
    } catch (e) {
        throw refuse(e instanceof Error ? e.message : String(e));
    }
    if (!read.Success || !read.Results?.length) {
        throw refuse(read.ErrorMessage || 'record not found');
    }
    const row = read.Results[0];
    if (!Object.prototype.hasOwnProperty.call(row, 'Status') || !Object.prototype.hasOwnProperty.call(row, 'ApprovedFingerprint')) {
        throw refuse('the approval columns were not returned');
    }
    return { Status: row.Status ?? null, ApprovedFingerprint: row.ApprovedFingerprint ?? null };
}

/**
 * Where a query's approval stands. The child rows default to the `QueryEngine`'s, the ones a run
 * executes. With `RecordMissingFingerprint`, throws when the stored approval cannot be re-read after
 * recording (the run gate refuses with that reason).
 */
export async function GetQueryApprovalStateAsync(
    query: QueryDefinitionFields & Pick<MJQueryEntity, 'ID' | 'Status' | 'ApprovedFingerprint'>,
    rows?: QueryDefinitionRows,
    options?: QueryApprovalStateOptions,
): Promise<ApprovalState> {
    let stored: StoredApproval = { Status: query.Status, ApprovedFingerprint: query.ApprovedFingerprint };
    if (options?.RecordMissingFingerprint && query.Status === 'Approved' && IsApprovedFingerprintMissing(query.ApprovedFingerprint) && query.ID) {
        // Foreground (Finding 78): the gate waits for this recording, so it never queues behind background ones.
        const recording = CanonFingerprintRecording.Instance.RecordMissingFingerprintAsync('MJ: Queries', query.ID, options.Provider, { Foreground: true });
        const waitMs = options.RecordingWaitMs ?? resolveRecordingWaitMs();
        const finished = await settlesWithin(recording, waitMs);
        if (isRunViewProvider(options.Provider)) {
            // The row as the caller sees it (its own provider, inside its own transaction if one is open).
            stored = await rereadStoredQueryApprovalAsync(options.Provider, query, options.ContextUser);
        }
        if (!finished && IsApprovedFingerprintMissing(stored.ApprovedFingerprint)) {
            // Finding 77: never wait without limit (the caller may hold a lock the recording needs); decide
            // from the row as the caller sees it. With no fingerprint on record there, the approval cannot be
            // verified, so the gate refuses saying only that the recording did not finish in time.
            const message = `The approval of query ${query.ID} cannot be verified: recording its missing fingerprint did not finish within ${waitMs} ms.`;
            LogError(message);
            throw new Error(message);
        }
    }
    const fingerprint = await ComputeQueryFingerprintAsync(query, rows ?? QueryDefinitionRowsFromEngine(query.ID));
    return ApprovalStateOf(stored, fingerprint);
}

/** Where a user view's approval stands. */
export async function GetUserViewApprovalStateAsync(view: UserViewDefinitionFields & Pick<MJUserViewEntity, 'ApprovalStatus' | 'ApprovedFingerprint'>): Promise<ApprovalState> {
    return ApprovalStateOf({ Status: view.ApprovalStatus, ApprovedFingerprint: view.ApprovedFingerprint }, await ComputeUserViewFingerprintAsync(view));
}

/** Where a dashboard's approval stands. */
export async function GetDashboardApprovalStateAsync(dashboard: DashboardDefinitionFields & Pick<MJDashboardEntity, 'ApprovalStatus' | 'ApprovedFingerprint'>): Promise<ApprovalState> {
    return ApprovalStateOf({ Status: dashboard.ApprovalStatus, ApprovedFingerprint: dashboard.ApprovedFingerprint }, await ComputeDashboardFingerprintAsync(dashboard));
}

/** Where a component version's approval stands. */
export async function GetComponentApprovalStateAsync(component: ComponentDefinitionFields & Pick<MJComponentEntity, 'ApprovalStatus' | 'ApprovedFingerprint'>): Promise<ApprovalState> {
    return ApprovalStateOf({ Status: component.ApprovalStatus, ApprovedFingerprint: component.ApprovedFingerprint }, await ComputeComponentFingerprintAsync(component));
}

/**
 * The authorization that lets a user approve a query. Any user with Create on `MJ: Queries` can
 * save one, as a draft (`Pending`); approving it, which makes it MJ canon, needs this.
 */
export const APPROVE_QUERIES_AUTHORIZATION = 'Queries: Approve';

/** Why the server refused a save that would approve a query. */
export const QUERY_APPROVAL_REFUSAL =
    `Approving a query needs the '${APPROVE_QUERIES_AUTHORIZATION}' authorization. Save it as Pending, and someone who holds it can approve it.`;

/**
 * Why the server refused a save that sets a query's `CacheValidationSQL`. That SQL runs as written
 * when a client checks its cache, outside the checks the query's own SQL goes through, so only a
 * user who could approve the query may write it.
 */
export const QUERY_VALIDATION_SQL_REFUSAL =
    `Setting a query's cache validation SQL needs the '${APPROVE_QUERIES_AUTHORIZATION}' authorization. Save it without one, and someone who holds it can add it.`;

/**
 * Why the server refused a save that sets a query's `SecurityMode` to `'Definer'`.
 * Definer mode allows an Approved, role-gated query to bypass PostRunView-protected entity and
 * unrecognized-relation gates and execute under definer database context, so only a user who may
 * approve queries may opt a query into it.
 */
export const QUERY_DEFINER_SECURITY_MODE_REFUSAL =
    `Setting a query's SecurityMode to 'Definer' needs the '${APPROVE_QUERIES_AUTHORIZATION}' authorization. Save it as 'Invoker', and someone who holds it can switch it to 'Definer'.`;

/**
 * Why the server refused a save or delete of child rows (`MJ: Query SQLs`, `MJ: Query Parameters`,
 * or `MJ: Query Permissions`) on a query whose `SecurityMode` is `'Definer'`.
 */
export const QUERY_DEFINER_CHILD_WRITE_REFUSAL =
    `Modifying SQL variants, parameters, or role permissions on a query with SecurityMode = 'Definer' needs the '${APPROVE_QUERIES_AUTHORIZATION}' authorization.`;

/** Why the server refused a save that changes who owns an existing query. */
export const QUERY_OWNER_REFUSAL =
    `Changing who owns a query needs the '${APPROVE_QUERIES_AUTHORIZATION}' authorization.`;

/**
 * Why the server refused to delete a query that other records use: another query composes it,
 * another user's list is sourced from it, an item in another user's data context points at it, or
 * a materialized result is built from it. Deleting it would remove the composing queries'
 * dependency rows and the materialized-result links, and unlink those lists and data context items:
 * records the deleting user could not write themselves.
 */
export const QUERY_DELETE_IN_USE_REFUSAL =
    `This query is used by other queries, other users' lists or data contexts, or materialized results, so deleting it needs the '${APPROVE_QUERIES_AUTHORIZATION}' authorization.`;

/** Why the server refused to replace a query's role permissions. */
export const QUERY_PERMISSIONS_REFUSAL =
    `Changing which roles may run a query needs Create and Delete permission on MJ: Query Permissions.`;

/**
 * Whether this user may approve queries: they hold {@link APPROVE_QUERIES_AUTHORIZATION}, directly
 * or through an ancestor authorization, or they are an `Owner`-type user (the platform's top
 * authority, never locked out of this).
 *
 * False without a user or when the authorization is not defined, so a deployment that has not
 * synced the authorization yet fails closed. The server enforces this on save; clients use it to
 * decide whether to offer approving at all.
 */
export function UserCanApproveQueries(
    user: UserInfo | null | undefined,
    provider: Pick<IMetadataProvider, 'Authorizations'> | null | undefined,
): boolean {
    if (!user) return false;
    if (user.Type?.trim().toLowerCase() === 'owner') return true;
    const authorizations = provider?.Authorizations ?? [];
    const grant = authorizations.find((a) =>
        a.Name?.trim().toLowerCase() === APPROVE_QUERIES_AUTHORIZATION.toLowerCase());
    if (!grant) return false;
    return new AuthorizationEvaluator().UserCanExecuteWithAncestors(grant, user, authorizations);
}

/** Empty text means the same as no text. */
function text(value: string | null | undefined): string | null {
    return value ? value : null;
}

/** IDs compare case-insensitively (SQL Server and PostgreSQL differ in case). */
function normalizeID(id: string | null | undefined): string | null {
    return id ? NormalizeUUID(id) : null;
}
