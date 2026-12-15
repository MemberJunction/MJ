/**
 * @fileoverview The one place MJ decides who may use a file storage account, and which tracked files in it a user may
 * read.
 *
 * `MJ: File Storage Account Permissions` rows grant `CanRead` and/or `CanWrite` on a storage account to Everyone, to a
 * Role, or to a single User. Every consumer of that model asks {@link StorageAccessEvaluator}: the storage GraphQL routes
 * (MJServer `FileResolver`, `ArtifactFileResolver`), the File Storage core actions and the agent file handler, the
 * search lane (`StorageSearchProvider`), the search engine's late permission filter, and every route that goes from an
 * `MJ: Files` row to its object (through `FileStorageEngine.ResolveFileObject`).
 *
 * **Evaluated per call.** Nothing is snapshotted: each question reads the permission rows for exactly the accounts it
 * names, so a grant or a revocation is seen by the next call, and the answer for one user never depends on which user
 * happened to ask first. Reads set `IgnoreMaxRows`, so the entity's row cap can never drop an account's rows (which the
 * zero-rows rule would read as "open") or a tracked file's row.
 *
 * **Read with an elevated identity, decided for the caller.** The permission rows are read as the MJ system user
 * (supplied by the host through {@link StorageAccessEvaluator.SetSystemUserSource} — MJServer sets it at startup). Reading them as the caller
 * would turn "this user may not read the permission rows" into "this account has no rows", which the zero-rows rule
 * below treats as open. When no elevated identity can be resolved, or any read fails, the answer is "no access"
 * (fail closed).
 *
 * **The tracked-file rule.** An object that backs an `MJ: Files` row may be read, signed, listed, returned by search,
 * overwritten, moved, copied or deleted only when the caller can read that row ({@link StorageAccessEvaluator.UnreadableTrackedObjectKeys}).
 * Keys are compared through the account driver's `NormalizeObjectKey` and case-insensitively; a key whose meaning
 * depends on the provider (`..`, `\`, `%2F`, ...) is refused outright (`IsSafeStorageObjectKey`).
 *
 * @module @memberjunction/storage
 */
import {
    CompositeKey,
    EntityPermissionType,
    GetSystemUserLookup,
    IMetadataProvider,
    LogError,
    Metadata,
    ParseStoredRecordKey,
    ReadableRecordKeyTexts,
    RecordKeyText,
    RunView,
    RunViewResult,
    UserInfo,
    UserReadsEveryRecord
} from '@memberjunction/core';
import { BaseSingleton, EscapeSQLString, IsValidUUID, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import type {
    MJFileEntity,
    MJFileEntityRecordLinkEntity,
    MJFileStorageAccountEntity,
    MJFileStorageAccountPermissionEntity
} from '@memberjunction/core-entities';
import { DEFAULT_OBJECT_KEY_NORMALIZER, IsSafeStorageObjectKey, StorageObjectKeyNormalizer, StorageObjectKeyOf } from './generic/ObjectKeys';

/**
 * Supplies the MJ system user for a metadata provider's connection, or `null` when there is none. The host sets it once
 * at startup ({@link StorageAccessEvaluator.SetSystemUserSource}); MJStorage cannot reach the data provider's user cache
 * itself.
 */
export type StorageSystemUserSource = (provider: IMetadataProvider) => UserInfo | null | undefined | Promise<UserInfo | null | undefined>;

/** What a caller wants to do with a storage account: list/download/search (`Read`) or upload/delete/move/copy into it (`Write`). */
export type StorageAccountAccess = 'Read' | 'Write';

/** The fields of an `MJ: File Storage Account Permissions` row the access decision reads. */
export type StorageAccountPermissionRow = Pick<
    MJFileStorageAccountPermissionEntity,
    'FileStorageAccountID' | 'Type' | 'UserID' | 'RoleID' | 'CanRead' | 'CanWrite'
>;

/** The columns of an `MJ: File Entity Record Links` row the record-link check reads. */
type RecordLinkRow = Pick<MJFileEntityRecordLinkEntity, 'ID' | 'FileID' | 'EntityID' | 'RecordID'>;

/** The permission state of a set of accounts, as read by {@link StorageAccessEvaluator.LoadAccountPermissionState}. */
export interface StorageAccountPermissionState {
    /** Normalized ({@link NormalizeUUID}) IDs of the requested accounts that exist. */
    ExistingAccountIDs: Set<string>;
    /** Every permission row for the requested accounts. */
    Rows: StorageAccountPermissionRow[];
}

/**
 * The refusal for a storage account the caller may not use. Deliberately the same for an account that does not exist, so a
 * refusal never reveals whether an account ID is real.
 */
export const STORAGE_ACCOUNT_ACCESS_DENIED_MESSAGE = 'You do not have access to this storage account or it does not exist.';

/** The refusal for an object backed by an `MJ: Files` row the caller may not read — the wording `GetFileContents` uses. */
export const TRACKED_FILE_ACCESS_DENIED_MESSAGE = 'You do not have access to this file or it does not exist.';

/** Thrown by {@link StorageAccessEvaluator.AssertAccountAccess} when the caller may not use a storage account. */
export class StorageAccountAccessDeniedError extends Error {
    public constructor(message: string = STORAGE_ACCOUNT_ACCESS_DENIED_MESSAGE) {
        super(message);
        this.name = 'StorageAccountAccessDeniedError';
    }
}

/**
 * Thrown by {@link StorageAccessEvaluator.AssertTrackedObjectsReadable} when an object backs an `MJ: Files` row the caller
 * may not read (or its key is one the checks refuse — see {@link IsSafeStorageObjectKey}). Carries
 * {@link TRACKED_FILE_ACCESS_DENIED_MESSAGE}, the wording `GetFileContents` uses for a row it cannot load.
 */
export class TrackedFileAccessDeniedError extends Error {
    public constructor(message: string = TRACKED_FILE_ACCESS_DENIED_MESSAGE) {
        super(message);
        this.name = 'TrackedFileAccessDeniedError';
    }
}

/**
 * How many values one `IN (...)` list carries. The tracked-file lookups are batched into lists of this size so a long
 * listing or search page never becomes one oversized statement.
 */
const IN_LIST_BATCH_SIZE = 500;

/** The account ID column read back from `MJ: File Storage Accounts`. */
type AccountIDRow = Pick<MJFileStorageAccountEntity, 'ID'>;

/** The `MJ: Files` columns needed to work out which object key a row backs. */
type TrackedFileRow = Pick<MJFileEntity, 'ID' | 'Name' | 'ProviderKey'>;

/**
 * Decides storage-account access (`Read` / `Write`) and tracked-file read access for a user, per call. See the module
 * documentation for the evaluation model.
 *
 * ```typescript
 * const evaluator = StorageAccessEvaluator.Instance;
 * await evaluator.AssertAccountAccess(accountId, contextUser, 'Write', provider);   // throws when refused
 * const readable = await evaluator.AccessibleAccountIDs(ids, contextUser, 'Read', provider);
 * if (readable.has(NormalizeUUID(id))) { ... }
 * ```
 */
export class StorageAccessEvaluator extends BaseSingleton<StorageAccessEvaluator> {
    /**
     * **The current product rule: a storage account with NO `MJ: File Storage Account Permissions` rows is open to every
     * authenticated user, for both Read and Write.** The admin UI documents it ("If no roles are selected, all authorized
     * users have access"), and every account created before account permissions existed relies on it. Entity-level
     * permissions on `MJ: Files` still apply on top.
     *
     * This is the ONLY place the rule lives. Flipping it to "no rows means closed" is a product decision that needs a data
     * migration writing an explicit `Everyone` row (CanRead, and CanWrite where wanted) for every existing account without
     * rows — otherwise every such account goes dark at deploy time.
     */
    private static readonly ACCOUNT_WITHOUT_PERMISSION_ROWS_IS_OPEN = true;

    /** The host-supplied system user source; `null` until the host sets it, which denies all storage access. */
    private static _systemUserSource: StorageSystemUserSource | null = null;

    /** Returns the global singleton instance. */
    public static get Instance(): StorageAccessEvaluator {
        return super.getInstance<StorageAccessEvaluator>();
    }

    /**
     * Sets where the MJ system user comes from. MJServer calls this at startup with its user cache. Without it, the lookup
     * a server data provider registers at setup (`SetSystemUserLookup` in `@memberjunction/core`) is used; a process with
     * neither gets no storage access (fail closed). Pass `null` to clear it.
     */
    public static SetSystemUserSource(source: StorageSystemUserSource | null): void {
        StorageAccessEvaluator._systemUserSource = source;
    }

    /**
     * The MJ system user for `provider`'s connection, from the source set with {@link SetSystemUserSource}, else the
     * provider-registered lookup; `null` when neither is set, the source has no user, or it throws (logged).
     */
    public static async GetSystemUser(provider: IMetadataProvider): Promise<UserInfo | null> {
        const source = StorageAccessEvaluator._systemUserSource ?? GetSystemUserLookup();
        if (!source) {
            LogError('StorageAccessEvaluator: no system user source is set (StorageAccessEvaluator.SetSystemUserSource, or a server data provider setup)');
            return null;
        }
        try {
            return (await source(provider)) ?? null;
        } catch (error) {
            LogError(`StorageAccessEvaluator: the system user source failed: ${error instanceof Error ? error.message : String(error)}`);
            return null;
        }
    }

    // ─────────────────────────────────────────────────────────────────────
    // Account access
    // ─────────────────────────────────────────────────────────────────────

    /**
     * The subset of `accountIDs` that `user` may use for `access`, as normalized ({@link NormalizeUUID}) IDs — compare with
     * `NormalizeUUID(id)`. An ID that is not a UUID, names no account, or names an account the user may not use is left
     * out; so is everything when the user cannot be evaluated or the permission read fails (fail closed).
     *
     * @param accountIDs - `MJ: File Storage Accounts` IDs to ask about (duplicates and casing are ignored)
     * @param user - The user the decision is for
     * @param access - `Read` checks `CanRead`; `Write` checks `CanWrite`
     * @param provider - The metadata provider to read through; defaults to `Metadata.Provider`
     */
    public async AccessibleAccountIDs(
        accountIDs: string[],
        user: UserInfo,
        access: StorageAccountAccess,
        provider?: IMetadataProvider
    ): Promise<Set<string>> {
        const allowed = new Set<string>();
        const requested = this.distinctValidAccountIDs(accountIDs);
        if (requested.length === 0 || !this.canEvaluate(user)) {
            return allowed;
        }
        const state = await this.loadStateSafely(requested, provider);
        if (!state) {
            return allowed; // fail closed — the failure is already logged
        }
        const rowsByAccount = this.groupRowsByAccount(state.Rows);
        for (const id of requested) {
            if (state.ExistingAccountIDs.has(id) && this.GrantsAccess(rowsByAccount.get(id) ?? [], user, access)) {
                allowed.add(id);
            }
        }
        return allowed;
    }

    /** Whether `user` may use storage account `accountID` for `access`. See {@link AccessibleAccountIDs}. */
    public async UserCanAccessAccount(
        accountID: string,
        user: UserInfo,
        access: StorageAccountAccess,
        provider?: IMetadataProvider
    ): Promise<boolean> {
        const allowed = await this.AccessibleAccountIDs([accountID], user, access, provider);
        return allowed.has(NormalizeUUID(accountID));
    }

    /**
     * Throws {@link StorageAccountAccessDeniedError} unless `user` may use storage account `accountID` for `access`. The
     * error carries {@link STORAGE_ACCOUNT_ACCESS_DENIED_MESSAGE} whether the account is restricted or does not exist.
     */
    public async AssertAccountAccess(
        accountID: string,
        user: UserInfo,
        access: StorageAccountAccess,
        provider?: IMetadataProvider
    ): Promise<void> {
        if (!(await this.UserCanAccessAccount(accountID, user, access, provider))) {
            throw new StorageAccountAccessDeniedError();
        }
    }

    /**
     * The decision for ONE account, given all of its permission rows: open when it has none (the current product rule —
     * see {@link ACCOUNT_WITHOUT_PERMISSION_ROWS_IS_OPEN}), otherwise granted when any row both allows `access`
     * (`CanRead` / `CanWrite`) and applies to `user` (an `Everyone` row, a `Role` row for one of `user.UserRoles`, or a
     * `User` row naming `user.ID`). A user that cannot be evaluated (no ID, or no `UserRoles` array) is refused.
     */
    public GrantsAccess(rows: StorageAccountPermissionRow[], user: UserInfo, access: StorageAccountAccess): boolean {
        if (!this.canEvaluate(user)) {
            return false;
        }
        if (rows.length === 0) {
            return StorageAccessEvaluator.ACCOUNT_WITHOUT_PERMISSION_ROWS_IS_OPEN;
        }
        const roleIDs = new Set(user.UserRoles.map(r => NormalizeUUID(r.RoleID)));
        return rows.some(row => this.rowGrants(row, user, roleIDs, access));
    }

    /**
     * Reads, with the elevated reader, which of `accountIDs` exist and every permission row they have. Returns `null` when
     * the question could not be asked (no elevated reader, or a failed read) — callers fail closed.
     * Protected so a host with its own permission store can supply the state; `accountIDs` arrive validated and normalized.
     */
    protected async LoadAccountPermissionState(
        accountIDs: string[],
        provider?: IMetadataProvider
    ): Promise<StorageAccountPermissionState | null> {
        const md = provider ?? Metadata.Provider;
        const reader = await this.ResolveElevatedReader(md);
        if (!reader) {
            LogError('StorageAccessEvaluator: no elevated reader (MJ system user) could be resolved — storage access denied');
            return null;
        }
        const inList = accountIDs.map(id => `'${EscapeSQLString(id)}'`).join(', ');
        const [accounts, permissions] = await RunView.FromMetadataProvider(md).RunViews<AccountIDRow | StorageAccountPermissionRow>([
            // IgnoreMaxRows on both: a truncated read would drop rows, and an account whose rows were all dropped would look
            // like an account with none — which the zero-rows rule treats as open.
            { EntityName: 'MJ: File Storage Accounts', ExtraFilter: `ID IN (${inList})`, Fields: ['ID'], ResultType: 'simple', IgnoreMaxRows: true },
            {
                EntityName: 'MJ: File Storage Account Permissions',
                ExtraFilter: `FileStorageAccountID IN (${inList})`,
                Fields: ['FileStorageAccountID', 'Type', 'UserID', 'RoleID', 'CanRead', 'CanWrite'],
                ResultType: 'simple',
                IgnoreMaxRows: true
            }
        ], reader);
        if (!accounts?.Success || !permissions?.Success) {
            LogError(`StorageAccessEvaluator: permission read failed: ${accounts?.ErrorMessage ?? permissions?.ErrorMessage ?? 'no result'}`);
            return null;
        }
        const rows = permissions.Results.filter((r): r is StorageAccountPermissionRow => this.isPermissionRow(r));
        return { ExistingAccountIDs: this.accountIDsOf(accounts), Rows: rows };
    }

    /**
     * The identity the permission rows and the `MJ: Files` mapping are read with: the MJ system user for `provider`'s
     * connection, or `null` when this process has none. Protected so a host can supply a different elevated reader.
     */
    protected async ResolveElevatedReader(provider: IMetadataProvider): Promise<UserInfo | null> {
        return StorageAccessEvaluator.GetSystemUser(provider);
    }

    // ─────────────────────────────────────────────────────────────────────
    // Tracked files
    // ─────────────────────────────────────────────────────────────────────

    /**
     * Which of `objectKeys` back an `MJ: Files` row that `user` may not read. An object is tracked when an `MJ: Files` row
     * on the account's storage provider resolves to it the way the server resolves every row to an object — `ProviderKey`,
     * or `Name` when `ProviderKey` is empty. The mapping is read with the elevated reader (so a row the user cannot see
     * still counts as tracked); whether the user may read each row is then asked as the user, through `RunView` (entity
     * permission and row-level security both apply, as they do for `Load`). A row linked to records through
     * `MJ: File Entity Record Links` is readable only when the user can also read at least one linked record. Reads are
     * batched and never truncated.
     *
     * **Matching.** The key a caller sends and the key a row stores are both put through `keyNormalizer` — pass the
     * account's driver, whose `NormalizeObjectKey` knows how that driver spells one object several ways (S3's key prefix;
     * leading, trailing and repeated `/` everywhere) — and compared case-insensitively. The lookup finds rows whose stored
     * key is the canonical key with or without a leading or trailing `/`, or the caller's own spelling; a row stored in any
     * other non-canonical spelling (a driver prefix written into `ProviderKey`, doubled slashes) is not found, and MJ's
     * own writers store neither.
     *
     * **Refused keys.** A key {@link IsSafeStorageObjectKey} rejects (a `.`/`..` segment, a backslash, a
     * meaning-changing percent encoding, a control character) is always returned: its meaning depends on the provider,
     * so it is never compared.
     *
     * Untracked keys are never returned — they are governed by the account gate alone. `MJ: Files` rows are keyed by
     * PROVIDER, not account, so a tracked row in another account on the same provider with the same key also counts: the
     * error is always toward refusing. Fails closed — when the mapping cannot be read every key is returned, and when the
     * user-side read fails every tracked key is.
     *
     * @param fileStorageProviderID - The `MJ: File Storage Providers` ID of the account the objects live in
     * @param objectKeys - Object keys as the caller or the driver spells them (path and/or provider object ID)
     * @param keyNormalizer - The account's canonicalizer (its driver); defaults to `NormalizeStorageObjectKey`
     */
    public async UnreadableTrackedObjectKeys(
        fileStorageProviderID: string,
        objectKeys: string[],
        user: UserInfo,
        provider?: IMetadataProvider,
        keyNormalizer: StorageObjectKeyNormalizer = DEFAULT_OBJECT_KEY_NORMALIZER
    ): Promise<Set<string>> {
        const keys = Array.from(new Set((objectKeys ?? []).filter(k => typeof k === 'string' && k.length > 0)));
        const refused = keys.filter(k => !IsSafeStorageObjectKey(k));
        try {
            const canonical = this.canonicalKeys(keys.filter(k => IsSafeStorageObjectKey(k)), keyNormalizer);
            if (canonical.size === 0) {
                return new Set(refused);
            }
            const md = provider ?? Metadata.Provider;
            const tracked = await this.FindTrackedFiles(fileStorageProviderID, this.lookupValues(canonical), md);
            if (!tracked) {
                return new Set(keys);
            }
            const unreadable = await this.keysBehindUnreadableRows(canonical, tracked, keyNormalizer, user, md);
            return new Set([...refused, ...unreadable]);
        } catch (error) {
            LogError(`StorageAccessEvaluator: tracked-file check failed: ${error instanceof Error ? error.message : String(error)}`);
            return new Set(keys);
        }
    }

    /**
     * Throws {@link TrackedFileAccessDeniedError} when any of `objectKeys` backs an `MJ: Files` row `user` may not read
     * (or is a key the checks refuse). See {@link UnreadableTrackedObjectKeys} for the rule.
     */
    public async AssertTrackedObjectsReadable(
        fileStorageProviderID: string,
        objectKeys: string[],
        user: UserInfo,
        provider?: IMetadataProvider,
        keyNormalizer: StorageObjectKeyNormalizer = DEFAULT_OBJECT_KEY_NORMALIZER
    ): Promise<void> {
        const unreadable = await this.UnreadableTrackedObjectKeys(fileStorageProviderID, objectKeys, user, provider, keyNormalizer);
        if (unreadable.size > 0) {
            throw new TrackedFileAccessDeniedError();
        }
    }

    /**
     * Reads, with the elevated reader, the `MJ: Files` rows on `fileStorageProviderID` whose stored object key
     * ({@link StorageObjectKeyOf}: `ProviderKey`, else `Name`), lower-cased, is one of `lookupValues` (already lower-cased). Batched, never truncated.
     * Returns `null` when the read could not be made. Protected so a host can change the mapping.
     */
    protected async FindTrackedFiles(
        fileStorageProviderID: string,
        lookupValues: string[],
        provider: IMetadataProvider
    ): Promise<TrackedFileRow[] | null> {
        if (!IsValidUUID(fileStorageProviderID)) {
            return null;
        }
        const reader = await this.ResolveElevatedReader(provider);
        if (!reader) {
            LogError('StorageAccessEvaluator: no elevated reader (MJ system user) could be resolved — tracked-file check denied');
            return null;
        }
        const providerFilter = `ProviderID = '${EscapeSQLString(fileStorageProviderID)}'`;
        const views = this.batches(lookupValues).map(batch => {
            const inList = batch.map(v => `'${EscapeSQLString(v)}'`).join(', ');
            return {
                EntityName: 'MJ: Files',
                ExtraFilter: `${providerFilter} AND (LOWER(ProviderKey) IN (${inList}) OR ((ProviderKey IS NULL OR ProviderKey = '') AND LOWER(Name) IN (${inList})))`,
                Fields: ['ID', 'Name', 'ProviderKey'],
                ResultType: 'simple' as const,
                IgnoreMaxRows: true
            };
        });
        const results = await RunView.FromMetadataProvider(provider).RunViews<TrackedFileRow>(views, reader);
        const failed = results.find(r => !r?.Success);
        if (failed || results.length !== views.length) {
            LogError(`StorageAccessEvaluator: tracked-file lookup failed: ${failed?.ErrorMessage ?? 'no result'}`);
            return null;
        }
        return results.flatMap(r => r.Results);
    }

    // ─────────────────────────────────────────────────────────────────────
    // Helpers
    // ─────────────────────────────────────────────────────────────────────

    /** Whether a single permission row allows `access` and applies to `user`. */
    private rowGrants(row: StorageAccountPermissionRow, user: UserInfo, roleIDs: Set<string>, access: StorageAccountAccess): boolean {
        const allows = access === 'Write' ? row.CanWrite : row.CanRead;
        if (!allows) {
            return false;
        }
        switch (row.Type) {
            case 'Everyone':
                return true;
            case 'User':
                return row.UserID != null && UUIDsEqual(row.UserID, user.ID);
            case 'Role':
                return row.RoleID != null && roleIDs.has(NormalizeUUID(row.RoleID));
            default:
                return false;
        }
    }

    /** A user can be evaluated only with an ID and a hydrated `UserRoles` array; anything less is refused. */
    private canEvaluate(user: UserInfo | null | undefined): user is UserInfo {
        const ok = user != null && typeof user.ID === 'string' && user.ID.length > 0 && Array.isArray(user.UserRoles);
        if (!ok) {
            LogError('StorageAccessEvaluator: the user cannot be evaluated (missing ID or UserRoles) — storage access denied');
        }
        return ok;
    }

    /** Distinct, normalized, UUID-shaped IDs — anything else can name no account and is simply not asked about. */
    private distinctValidAccountIDs(accountIDs: string[]): string[] {
        return Array.from(new Set((accountIDs ?? []).filter(id => IsValidUUID(id)).map(id => NormalizeUUID(id))));
    }

    /** {@link LoadAccountPermissionState}, with a throw turned into `null` (fail closed). */
    private async loadStateSafely(accountIDs: string[], provider?: IMetadataProvider): Promise<StorageAccountPermissionState | null> {
        try {
            return await this.LoadAccountPermissionState(accountIDs, provider);
        } catch (error) {
            LogError(`StorageAccessEvaluator: permission read threw: ${error instanceof Error ? error.message : String(error)}`);
            return null;
        }
    }

    /** Permission rows keyed by normalized account ID. */
    private groupRowsByAccount(rows: StorageAccountPermissionRow[]): Map<string, StorageAccountPermissionRow[]> {
        const byAccount = new Map<string, StorageAccountPermissionRow[]>();
        for (const row of rows) {
            const id = NormalizeUUID(row.FileStorageAccountID);
            const list = byAccount.get(id);
            if (list) {
                list.push(row);
            } else {
                byAccount.set(id, [row]);
            }
        }
        return byAccount;
    }

    /** The normalized account IDs in an accounts result. */
    private accountIDsOf(result: RunViewResult<AccountIDRow | StorageAccountPermissionRow>): Set<string> {
        const ids = new Set<string>();
        for (const row of result.Results) {
            if ('ID' in row && row.ID) {
                ids.add(NormalizeUUID(row.ID));
            }
        }
        return ids;
    }

    /** Narrows a row from the batched read to a permission row. */
    private isPermissionRow(row: AccountIDRow | StorageAccountPermissionRow): row is StorageAccountPermissionRow {
        return 'FileStorageAccountID' in row;
    }

    /** Each safe key paired with its lower-cased canonical form; keys that canonicalize to the root (`''`) name no object. */
    private canonicalKeys(keys: string[], keyNormalizer: StorageObjectKeyNormalizer): Map<string, string> {
        const canonical = new Map<string, string>();
        for (const key of keys) {
            const normalized = keyNormalizer.NormalizeObjectKey(key).toLowerCase();
            if (normalized.length > 0) {
                canonical.set(key, normalized);
            }
        }
        return canonical;
    }

    /**
     * The lower-cased stored spellings the lookup matches for each key: the canonical key bare, with a leading `/`, with a
     * trailing `/`, with both — and the caller's own spelling, so a row stored exactly as the caller spells it is found.
     */
    private lookupValues(canonical: Map<string, string>): string[] {
        const values = new Set<string>();
        for (const [raw, key] of canonical) {
            [key, `/${key}`, `${key}/`, `/${key}/`, raw.trim().toLowerCase()].forEach(v => values.add(v));
        }
        return Array.from(values);
    }

    /** `items` in consecutive batches of {@link IN_LIST_BATCH_SIZE}. */
    private batches<T>(items: T[]): T[][] {
        const out: T[][] = [];
        for (let i = 0; i < items.length; i += IN_LIST_BATCH_SIZE) {
            out.push(items.slice(i, i + IN_LIST_BATCH_SIZE));
        }
        return out;
    }

    /** The keys (as the caller spelled them) whose tracked rows include one the user may not read. */
    private async keysBehindUnreadableRows(
        canonical: Map<string, string>,
        tracked: TrackedFileRow[],
        keyNormalizer: StorageObjectKeyNormalizer,
        user: UserInfo,
        provider: IMetadataProvider
    ): Promise<Set<string>> {
        const unreadable = new Set<string>();
        const wanted = new Set(canonical.values());
        const rowsByKey = new Map<string, TrackedFileRow[]>();
        for (const row of tracked) {
            const key = this.trackedKeyOf(row, keyNormalizer);
            if (wanted.has(key)) {
                rowsByKey.set(key, [...(rowsByKey.get(key) ?? []), row]);
            }
        }
        if (rowsByKey.size === 0) {
            return unreadable;
        }
        const rowIDs = new Set(Array.from(rowsByKey.values()).flat().map(f => f.ID));
        const readable = await this.readableFileIDs(Array.from(rowIDs), user, provider);
        for (const [raw, key] of canonical) {
            if ((rowsByKey.get(key) ?? []).some(f => !readable || !readable.has(NormalizeUUID(f.ID)))) {
                unreadable.add(raw);
            }
        }
        return unreadable;
    }

    /** The canonical, lower-cased object key the server resolves an `MJ: Files` row to ({@link StorageObjectKeyOf}). */
    private trackedKeyOf(file: TrackedFileRow, keyNormalizer: StorageObjectKeyNormalizer): string {
        return keyNormalizer.NormalizeObjectKey(StorageObjectKeyOf(file)).toLowerCase();
    }

    /**
     * Which of `fileIDs` `user` may read (batched, never truncated); `null` when a read fails.
     * The `MJ: Files` row must be readable as the user. When `MJ: Files` is not already row-filtered
     * for `user`, a file linked through `MJ: File Entity Record Links` also needs at least one
     * linked record the user can read.
     */
    private async readableFileIDs(fileIDs: string[], user: UserInfo, provider: IMetadataProvider): Promise<Set<string> | null> {
        const rowReadable = await this.fileRowsReadableByUser(fileIDs, user, provider);
        if (!rowReadable || rowReadable.size === 0) {
            return rowReadable;
        }
        if (this.filesEntityIsRowFilteredForUser(user, provider)) {
            return rowReadable;
        }
        return this.dropFilesWithUnreadableLinks(rowReadable, user, provider);
    }

    /**
     * True when `MJ: Files` already enforces row-level read filtering for `user` via a read RLS
     * filter, so {@link fileRowsReadableByUser} already evaluated
     * per-row access across direct grants, attachments, and record links.
     */
    private filesEntityIsRowFilteredForUser(user: UserInfo, provider: IMetadataProvider): boolean {
        const filesEntity = provider?.EntityByName('MJ: Files');
        if (!filesEntity) {
            return false;
        }
        return filesEntity.GetUserRowLevelSecurityWhereClause(user, EntityPermissionType.Read, '').length > 0;
    }

    /** Which of `fileIDs` have an `MJ: Files` row `user` may read, asked as the user; `null` when a read fails. */
    private async fileRowsReadableByUser(fileIDs: string[], user: UserInfo, provider: IMetadataProvider): Promise<Set<string> | null> {
        const views = this.batches(fileIDs).map(batch => ({
            EntityName: 'MJ: Files',
            ExtraFilter: `ID IN (${batch.map(id => `'${EscapeSQLString(id)}'`).join(', ')})`,
            Fields: ['ID'],
            ResultType: 'simple' as const,
            IgnoreMaxRows: true
        }));
        const results = await RunView.FromMetadataProvider(provider).RunViews<Pick<MJFileEntity, 'ID'>>(views, user);
        const failed = results.find(r => !r?.Success);
        if (failed || results.length !== views.length) {
            LogError(`StorageAccessEvaluator: reading MJ: Files as the user failed: ${failed?.ErrorMessage ?? 'no result'}`);
            return null;
        }
        return new Set(results.flatMap(r => r.Results).map(r => NormalizeUUID(r.ID)));
    }

    /**
     * Removes from `fileIDs` (normalized) each file that has record links but no linked record `user` can read. A file
     * with no links is kept. Links are read with the elevated reader; each linked record is read as the user. Returns
     * `null` when a read fails.
     */
    private async dropFilesWithUnreadableLinks(fileIDs: Set<string>, user: UserInfo, provider: IMetadataProvider): Promise<Set<string> | null> {
        const links = await this.loadRecordLinks(Array.from(fileIDs), provider);
        if (!links) {
            return null;
        }
        const readableLinkIDs = await this.readableLinkIDs(links, user, provider);
        if (!readableLinkIDs) {
            return null;
        }
        const kept = new Set(fileIDs);
        const linkedFiles = new Set(links.map(l => NormalizeUUID(l.FileID)));
        const filesWithReadableLink = new Set(links.filter(l => readableLinkIDs.has(l.ID)).map(l => NormalizeUUID(l.FileID)));
        for (const fileID of linkedFiles) {
            if (!filesWithReadableLink.has(fileID)) {
                kept.delete(fileID);
            }
        }
        return kept;
    }

    /** The record links of `fileIDs`, read with the elevated reader; `null` when the read fails. */
    private async loadRecordLinks(fileIDs: string[], provider: IMetadataProvider): Promise<RecordLinkRow[] | null> {
        const reader = await this.ResolveElevatedReader(provider);
        if (!reader) {
            LogError('StorageAccessEvaluator: no elevated reader (MJ system user) could be resolved — record-link check denied');
            return null;
        }
        const views = this.batches(fileIDs).map(batch => ({
            EntityName: 'MJ: File Entity Record Links',
            ExtraFilter: `FileID IN (${batch.map(id => `'${EscapeSQLString(id)}'`).join(', ')})`,
            Fields: ['ID', 'FileID', 'EntityID', 'RecordID'],
            ResultType: 'simple' as const,
            IgnoreMaxRows: true
        }));
        const results = await RunView.FromMetadataProvider(provider).RunViews<RecordLinkRow>(views, reader);
        const failed = results.find(r => !r?.Success);
        if (failed || results.length !== views.length) {
            LogError(`StorageAccessEvaluator: reading file record links failed: ${failed?.ErrorMessage ?? 'no result'}`);
            return null;
        }
        return results.flatMap(r => r.Results);
    }

    /** The IDs of `links` whose linked record `user` can read; `null` when a read fails. */
    private async readableLinkIDs(links: RecordLinkRow[], user: UserInfo, provider: IMetadataProvider): Promise<Set<string> | null> {
        const byEntity = new Map<string, RecordLinkRow[]>();
        for (const link of links) {
            const key = NormalizeUUID(link.EntityID);
            byEntity.set(key, [...(byEntity.get(key) ?? []), link]);
        }
        const readable = new Set<string>();
        for (const group of byEntity.values()) {
            const ids = await this.readableLinkIDsForEntity(group, user, provider);
            if (!ids) {
                return null;
            }
            ids.forEach(id => readable.add(id));
        }
        return readable;
    }

    /** For links that all point at one entity: the link IDs whose record `user` can read; `null` when a read fails. */
    private async readableLinkIDsForEntity(links: RecordLinkRow[], user: UserInfo, provider: IMetadataProvider): Promise<string[] | null> {
        const entity = provider.EntityByID(links[0].EntityID);
        if (!entity) {
            return [];
        }
        if (UserReadsEveryRecord(entity, user)) {
            return links.map(l => l.ID);
        }
        const keyed = links
            .map(l => ({ Link: l, Key: ParseStoredRecordKey(entity, l.RecordID) }))
            .filter((x): x is { Link: RecordLinkRow; Key: CompositeKey } => x.Key !== null);
        const readable = await ReadableRecordKeyTexts(provider, user, entity, keyed.map(x => x.Key));
        if (!readable) {
            return null;
        }
        return keyed.filter(x => readable.has(RecordKeyText(entity, x.Key))).map(x => x.Link.ID);
    }
}
