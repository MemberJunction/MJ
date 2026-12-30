/**
 * @fileoverview Server-side entity subclass and read-security hooks for `MJ: Pages`.
 *
 * Enforces defense-in-depth protection for `PasswordHash`, `IsPasswordProtected`, and
 * `PasswordUpdatedAt`:
 * 1. Read redaction: `PasswordHash` is NEVER readable by any non-System caller (including Owners,
 *    Developers, UI, and Integration roles) via `RunView` (`simple` or `entity_object`),
 *    `InnerLoad`, `LoadFromData`, or single-record GraphQL `MJPage(ID)`.
 * 2. Write control: direct client/API/action writes to `PasswordHash`, `IsPasswordProtected`, or
 *    `PasswordUpdatedAt` are rejected on both create and update (including `ReplayOnly` saves).
 *    Only `SystemUser` or code running inside {@link RunWithPagePasswordMutation} (used exclusively
 *    by `Pages: Set Page Password`) may mutate these fields.
 * 3. Preservation on ordinary edits: saving unrelated fields (`Name`, `Slug`, `Status`,
 *    `CurrentPublishedVersionID`, `SplitTestID`, `Configuration`, etc.) on a password-protected
 *    page preserves the persisted `PasswordHash` in the database without ever exposing it on the
 *    caller's entity instance.
 *
 * @module @memberjunction/core-entities-server
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import {
    BaseEntity,
    BaseEntityResult,
    CompositeKey,
    EntityField,
    EntitySaveOptions,
    GetDataHooks,
    IMetadataProvider,
    IEntityDataProvider,
    LogError,
    Metadata,
    PostRunViewHook,
    RegisterDataHook,
    RegisterEntitySingleRecordReadChecker,
    RegisterPostRunViewProtectedEntity,
    RegisterServerOnlyEntityFields,
    RunView,
    RunViewParams,
    RunViewResult,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import { MJPageEntity, type MJUserViewEntity } from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, NormalizeUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';

export const PAGES_ENTITY_NAME = 'MJ: Pages';

const PASSWORD_HASH_FIELD = 'PasswordHash';
const SCRYPT_HASH_PREFIX_PATTERN = /^scrypt\$\d+\$\d+\$\d+\$[A-Za-z0-9+/]+={0,2}\$[A-Za-z0-9+/]+={0,2}$/;

interface PagePasswordScopeState {
    readonly AllowHashRead: boolean;
    readonly AllowedMutationPageID: string | null;
}

const pagePasswordScope = new AsyncLocalStorage<PagePasswordScopeState>();

/**
 * Runs server-side page password verification with read access to `MJ: Pages.PasswordHash`.
 * Strictly scoped to the async continuation and never reachable from client RPC/GraphQL input.
 */
export function RunWithPagePasswordHashRead<T>(work: () => Promise<T>): Promise<T> {
    const current = pagePasswordScope.getStore();
    return pagePasswordScope.run(
        {
            AllowHashRead: true,
            AllowedMutationPageID: current?.AllowedMutationPageID ?? null,
        },
        work,
    );
}

/**
 * Runs a server-side password update/rotation/clear inside `Pages: Set Page Password` for a
 * single page ID, granting both read and write authorization for `PasswordHash`,
 * `IsPasswordProtected`, and `PasswordUpdatedAt` on that exact page.
 */
export function RunWithPagePasswordMutation<T>(pageID: string, work: () => Promise<T>): Promise<T> {
    return pagePasswordScope.run(
        {
            AllowHashRead: true,
            AllowedMutationPageID: NormalizeUUID(pageID),
        },
        work,
    );
}

/** True when the current async execution is inside {@link RunWithPagePasswordHashRead} or {@link RunWithPagePasswordMutation}. */
export function IsTrustedPagePasswordHashRead(): boolean {
    return pagePasswordScope.getStore()?.AllowHashRead === true;
}

/** True when the current async execution is authorized to mutate password fields on `pageID`. */
export function IsTrustedPagePasswordMutation(pageID: string | null | undefined): boolean {
    const allowed = pagePasswordScope.getStore()?.AllowedMutationPageID;
    return Boolean(allowed && pageID && UUIDsEqual(allowed, pageID));
}

function isStrictSystemUser(user: UserInfo | null | undefined): boolean {
    if (!user) {
        return false;
    }
    const systemUserId = UserCache.Instance.GetSystemUser()?.ID;
    return Boolean(
        (systemUserId && UUIDsEqual(user.ID, systemUserId)) ||
            WellKnownUserSource.Instance.IsSystemUser(user),
    );
}

function isMetadataProvider(
    provider: IEntityDataProvider | IMetadataProvider | null | undefined,
): provider is IMetadataProvider {
    return Boolean(provider && ('Entities' in provider || 'EntityByID' in provider || 'ProviderType' in provider));
}

function wipeEntityPasswordHash(entity: BaseEntity): void {
    const field: EntityField | null | undefined = entity.GetFieldByName(PASSWORD_HASH_FIELD);
    if (!field) {
        return;
    }
    if (field.Value !== null) {
        field.Value = null;
    }
    field.ResetOldValue();
}

function redactRowPasswordHash(row: unknown): unknown {
    if (!row || typeof row !== 'object') {
        return row;
    }
    if (row instanceof BaseEntity) {
        wipeEntityPasswordHash(row);
        return row;
    }
    const record = row as Record<string, unknown>;
    if (!Object.prototype.hasOwnProperty.call(record, PASSWORD_HASH_FIELD) || record[PASSWORD_HASH_FIELD] === null) {
        return row;
    }
    return { ...record, [PASSWORD_HASH_FIELD]: null };
}

function normalizeTimestampMs(value: Date | string | null | undefined): number | null {
    if (value === null || value === undefined) return null;
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.getTime();
}

/**
 * PostRunView hook on `MJ: Pages` that ALWAYS strips `PasswordHash` to `null` for every caller
 * (including Owners and SystemUser) unless executing inside {@link RunWithPagePasswordHashRead}.
 */
export const PagePasswordPostRunViewHook: PostRunViewHook = async (
    params: RunViewParams,
    results: RunViewResult,
    _contextUser: UserInfo | undefined,
    _hookProvider?: IMetadataProvider,
): Promise<RunViewResult> => {
    if (!results?.Success || !Array.isArray(results.Results) || results.Results.length === 0) {
        return results;
    }
    if (resolveRunViewEntityNameForScrub(params).toLowerCase() !== PAGES_ENTITY_NAME.toLowerCase()) {
        return results;
    }
    if (IsTrustedPagePasswordHashRead()) {
        return results;
    }
    let changed = false;
    const mapped = results.Results.map((row) => {
        const redacted = redactRowPasswordHash(row);
        if (redacted !== row) changed = true;
        return redacted;
    });
    return changed ? { ...results, Results: mapped } : results;
};

/**
 * Single-record GraphQL read checker for `MJ: Pages`: redacts `PasswordHash` in place for every
 * caller unless executing inside {@link RunWithPagePasswordHashRead}.
 */
export async function RedactSinglePageRecordPasswordHash(
    _provider: IMetadataProvider,
    _user: UserInfo,
    _entityName: string,
    record: Record<string, unknown>,
): Promise<boolean> {
    if (IsTrustedPagePasswordHashRead()) {
        return true;
    }
    if (Object.prototype.hasOwnProperty.call(record, PASSWORD_HASH_FIELD)) {
        record[PASSWORD_HASH_FIELD] = null;
    }
    return true;
}

/** Registers the `MJ: Pages` PasswordHash read-redaction hooks. Idempotent. */
export function EnsurePagePasswordReadHookRegistered(): void {
    RegisterPostRunViewProtectedEntity(PAGES_ENTITY_NAME);
    RegisterServerOnlyEntityFields(PAGES_ENTITY_NAME, [PASSWORD_HASH_FIELD], IsTrustedPagePasswordHashRead);
    const existingPost = GetDataHooks<PostRunViewHook>('PostRunView');
    if (!existingPost.includes(PagePasswordPostRunViewHook)) {
        RegisterDataHook('PostRunView', PagePasswordPostRunViewHook);
    }
    RegisterEntitySingleRecordReadChecker(PAGES_ENTITY_NAME, RedactSinglePageRecordPasswordHash);
}

EnsurePagePasswordReadHookRegistered();

const RECORD_CHANGES_ENTITY = 'MJ: Record Changes';

function resolveRunViewEntityNameForScrub(params: RunViewParams): string {
    if (typeof params.EntityName === 'string' && params.EntityName.trim().length > 0) {
        return params.EntityName.trim();
    }
    const viewEntity = params.ViewEntity as MJUserViewEntity | undefined;
    return typeof viewEntity?.Entity === 'string' ? viewEntity.Entity.trim() : '';
}

function scrubRecordChangeRowIfPages(row: unknown, pagesEntityID: string | null): unknown {
    if (!row || typeof row !== 'object') {
        return row;
    }
    if (row instanceof BaseEntity) {
        const entityIdField = row.GetFieldByName('EntityID');
        const rowEntityId = typeof entityIdField?.Value === 'string' ? entityIdField.Value : null;
        if (pagesEntityID && rowEntityId && !UUIDsEqual(rowEntityId, pagesEntityID)) {
            return row;
        }
        for (const col of ['FullRecordJSON', 'ChangesJSON']) {
            const field = row.GetFieldByName(col);
            if (field && typeof field.Value === 'string' && field.Value.includes(PASSWORD_HASH_FIELD)) {
                const scrubbed = ScrubPagePasswordHashFromJsonString(field.Value);
                if (scrubbed !== field.Value) {
                    field.Value = scrubbed;
                    field.ResetOldValue();
                }
            }
        }
        return row;
    }
    const rec = row as Record<string, unknown>;
    const rowEntityId = typeof rec['EntityID'] === 'string' ? rec['EntityID'] : null;
    if (pagesEntityID && rowEntityId && !UUIDsEqual(rowEntityId, pagesEntityID)) {
        return row;
    }
    let next: Record<string, unknown> | null = null;
    for (const col of ['FullRecordJSON', 'ChangesJSON']) {
        const raw = rec[col];
        if (typeof raw === 'string' && raw.includes(PASSWORD_HASH_FIELD)) {
            const scrubbed = ScrubPagePasswordHashFromJsonString(raw);
            if (scrubbed !== raw) {
                next = next ?? { ...rec };
                next[col] = scrubbed;
            }
        }
    }
    return next ?? row;
}

/**
 * PostRunView hook on `MJ: Record Changes` ensuring `PasswordHash` is scrubbed from any
 * `MJ: Pages` record-change snapshot or diff returned to non-System callers.
 */
export const PagePasswordRecordChangePostRunViewHook: PostRunViewHook = async (
    params: RunViewParams,
    results: RunViewResult,
    contextUser: UserInfo | undefined,
    hookProvider?: IMetadataProvider,
): Promise<RunViewResult> => {
    if (!results?.Success || !Array.isArray(results.Results) || results.Results.length === 0) {
        return results;
    }
    if (resolveRunViewEntityNameForScrub(params).toLowerCase() !== RECORD_CHANGES_ENTITY.toLowerCase()) {
        return results;
    }
    const provider = hookProvider ?? contextUser?.OwningProvider ?? Metadata.Provider ?? null; // global-provider-ok: fallback when provider is not passed to hook
    const pagesEntityID = provider?.EntityByName(PAGES_ENTITY_NAME)?.ID ?? null;
    let changed = false;
    const mapped = results.Results.map((row) => {
        const scrubbed = scrubRecordChangeRowIfPages(row, pagesEntityID);
        if (scrubbed !== row) changed = true;
        return scrubbed;
    });
    return changed ? { ...results, Results: mapped } : results;
};

RegisterDataHook('PostRunView', PagePasswordRecordChangePostRunViewHook);

/**
 * Scrubs `PasswordHash` from `MJ: Record Changes` JSON payloads belonging to `MJ: Pages`.
 * Guarantees password hashes can never be read back via Record Changes audit queries.
 */
export function ScrubPagePasswordHashFromJsonString(raw: string | null | undefined): string | null | undefined {
    if (typeof raw !== 'string' || !raw.includes(PASSWORD_HASH_FIELD)) {
        return raw;
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') {
            return raw;
        }
        const scrubObject = (obj: Record<string, unknown>): boolean => {
            let changed = false;
            if (Object.prototype.hasOwnProperty.call(obj, PASSWORD_HASH_FIELD) && obj[PASSWORD_HASH_FIELD] !== null) {
                obj[PASSWORD_HASH_FIELD] = null;
                changed = true;
            }
            return changed;
        };
        if (Array.isArray(parsed)) {
            let changed = false;
            for (const entry of parsed) {
                if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
                    const rec = entry as Record<string, unknown>;
                    if (rec['field'] === PASSWORD_HASH_FIELD || rec['fieldName'] === PASSWORD_HASH_FIELD) {
                        rec['oldValue'] = null;
                        rec['newValue'] = null;
                        changed = true;
                    }
                }
            }
            return changed ? JSON.stringify(parsed) : raw;
        }
        const rec = parsed as Record<string, unknown>;
        const changed = scrubObject(rec);
        return changed ? JSON.stringify(rec) : raw;
    } catch {
        return raw;
    }
}

interface PersistedPagePasswordRow {
    ID: string;
    IsPasswordProtected: boolean;
    PasswordHash: string | null;
    PasswordUpdatedAt: Date | string | null;
}

/**
 * Server-side `MJ: Pages` entity enforcing password-hash read redaction and write protection.
 */
@RegisterClass(BaseEntity, PAGES_ENTITY_NAME)
export class MJPageEntityServer extends MJPageEntity {
    public override async Load(
        ID: string,
        EntityRelationshipsToLoad?: string[],
    ): Promise<boolean> {
        const loaded = await super.Load(ID, EntityRelationshipsToLoad);
        if (loaded && !this.mayExposePasswordHashToCaller()) {
            wipeEntityPasswordHash(this);
        }
        return loaded;
    }

    public override async InnerLoad(
        CompositeKey: CompositeKey,
        EntityRelationshipsToLoad?: string[],
    ): Promise<boolean> {
        const loaded = await super.InnerLoad(CompositeKey, EntityRelationshipsToLoad);
        if (loaded && !this.mayExposePasswordHashToCaller()) {
            wipeEntityPasswordHash(this);
        }
        return loaded;
    }

    public override async HydrateFromRow(
        data: Record<string, unknown>,
        compositeKey: CompositeKey,
        entityRelationshipsToLoad?: string[],
    ): Promise<boolean> {
        const loaded = await super.HydrateFromRow(data, compositeKey, entityRelationshipsToLoad);
        if (loaded && !this.mayExposePasswordHashToCaller()) {
            wipeEntityPasswordHash(this);
        }
        return loaded;
    }

    public override async LoadFromData(
        data: Record<string, unknown>,
        _replaceOldValues?: boolean,
    ): Promise<boolean> {
        const ok = await super.LoadFromData(data, _replaceOldValues);
        if (ok && !this.mayExposePasswordHashToCaller()) {
            wipeEntityPasswordHash(this);
        }
        return ok;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const insideMutationScope = IsTrustedPagePasswordMutation(this.ID);
        const systemMutatingPassword = isStrictSystemUser(this.ContextCurrentUser) && this.hasPasswordFieldMutationAttempt();
        if (insideMutationScope || systemMutatingPassword) {
            const invariantError = this.validatePasswordInvariant();
            if (invariantError) {
                return this.failSave(invariantError);
            }
            try {
                return await super.Save(options);
            } finally {
                if (!this.mayExposePasswordHashToCaller()) {
                    wipeEntityPasswordHash(this);
                }
            }
        }

        // Non-trusted / direct client save: enforce strict write protection on password fields.
        // Read raw field values via GetFieldByName(...).Value rather than the typed getter so
        // enabling declarative FLS on MJ: Pages never throws FieldSecurityError during ordinary saves.
        const rawPasswordHash = this.readRawPasswordHashValue();
        const rawIsPasswordProtected = this.readRawFieldValue('IsPasswordProtected');
        const rawPasswordUpdatedAt = this.readRawFieldValue('PasswordUpdatedAt');
        if (!this.IsSaved) {
            if (
                rawPasswordHash !== null &&
                rawPasswordHash !== undefined &&
                String(rawPasswordHash).length > 0
            ) {
                return this.failSave(
                    "Direct writes to 'PasswordHash' on MJ: Pages are not permitted. Use the 'Pages: Set Page Password' action.",
                );
            }
            if (rawIsPasswordProtected === true || rawPasswordUpdatedAt !== null) {
                return this.failSave(
                    "Direct writes to MJ: Pages password protection fields are not permitted. Use the 'Pages: Set Page Password' action.",
                );
            }
            return super.Save(options);
        }

        // Existing record update by a non-trusted caller:
        const hashField = this.GetFieldByName(PASSWORD_HASH_FIELD);
        if (
            (rawPasswordHash !== null && rawPasswordHash !== undefined && String(rawPasswordHash).length > 0) ||
            hashField?.Dirty === true
        ) {
            return this.failSave(
                "Direct writes to 'PasswordHash' on MJ: Pages are not permitted. Use the 'Pages: Set Page Password' action.",
            );
        }

        const persisted = await this.loadPersistedPasswordState();
        if (!persisted) {
            // If we cannot verify persisted password fields, refuse any dirty password-control fields fail-closed.
            if (
                this.GetFieldByName('IsPasswordProtected')?.Dirty === true ||
                this.GetFieldByName('PasswordUpdatedAt')?.Dirty === true
            ) {
                return this.failSave(
                    "Direct writes to MJ: Pages password protection fields are not permitted. Use the 'Pages: Set Page Password' action.",
                );
            }
            return super.Save(options);
        }

        const isProtectedField = this.GetFieldByName('IsPasswordProtected');
        const updatedAtField = this.GetFieldByName('PasswordUpdatedAt');
        if (
            !isProtectedField?.NotLoaded &&
            Boolean(rawIsPasswordProtected) !== Boolean(persisted.IsPasswordProtected)
        ) {
            return this.failSave(
                "Direct writes to 'IsPasswordProtected' on MJ: Pages are not permitted. Use the 'Pages: Set Page Password' action.",
            );
        }
        if (
            !updatedAtField?.NotLoaded &&
            normalizeTimestampMs(rawPasswordUpdatedAt as Date | string | null | undefined) !==
                normalizeTimestampMs(persisted.PasswordUpdatedAt)
        ) {
            return this.failSave(
                "Direct writes to 'PasswordUpdatedAt' on MJ: Pages are not permitted. Use the 'Pages: Set Page Password' action.",
            );
        }

        // Preserve existing PasswordHash in DB during unrelated updates (e.g. Name/Slug/Status/Publish),
        // then immediately wipe it back off the in-memory entity before returning to the caller.
        if (persisted.PasswordHash && hashField) {
            hashField.Value = persisted.PasswordHash;
            hashField.ResetOldValue();
        }
        try {
            return await super.Save(options);
        } finally {
            wipeEntityPasswordHash(this);
        }
    }

    private mayExposePasswordHashToCaller(): boolean {
        return IsTrustedPagePasswordHashRead();
    }

    private readRawFieldValue(fieldName: string): unknown {
        return this.GetFieldByName(fieldName)?.Value ?? null;
    }

    private readRawPasswordHashValue(): unknown {
        return this.readRawFieldValue(PASSWORD_HASH_FIELD);
    }

    private hasPasswordFieldMutationAttempt(): boolean {
        const hashField = this.GetFieldByName(PASSWORD_HASH_FIELD);
        const rawHash = hashField?.Value ?? null;
        const hasNonEmptyHash =
            rawHash !== null && rawHash !== undefined && String(rawHash).length > 0;
        return Boolean(
            hasNonEmptyHash ||
                hashField?.Dirty === true ||
                this.GetFieldByName('IsPasswordProtected')?.Dirty === true ||
                this.GetFieldByName('PasswordUpdatedAt')?.Dirty === true,
        );
    }

    private validatePasswordInvariant(): string | null {
        const rawHash = this.readRawPasswordHashValue();
        const rawIsPasswordProtected = this.readRawFieldValue('IsPasswordProtected');
        const rawPasswordUpdatedAt = this.readRawFieldValue('PasswordUpdatedAt');
        if (rawIsPasswordProtected) {
            if (typeof rawHash !== 'string' || !SCRYPT_HASH_PREFIX_PATTERN.test(rawHash)) {
                return 'PasswordHash must be a valid salted scrypt hash when IsPasswordProtected is enabled.';
            }
            if (!rawPasswordUpdatedAt) {
                return 'PasswordUpdatedAt must be set when IsPasswordProtected is enabled.';
            }
        } else if (rawHash !== null && rawHash !== undefined && String(rawHash).length > 0) {
            return 'PasswordHash must be null when IsPasswordProtected is disabled.';
        }
        return null;
    }

    private async loadPersistedPasswordState(): Promise<PersistedPagePasswordRow | null> {
        if (!this.ID) {
            return null;
        }
        const provider = this.resolveProvider();
        if (!provider) {
            return null;
        }
        try {
            const systemUser =
                UserCache.Instance.GetSystemUser() ??
                (await WellKnownUserSource.Instance.GetSystemUser(provider)) ??
                this.ContextCurrentUser;
            if (!systemUser) {
                return null;
            }
            return await RunWithPagePasswordHashRead(async () => {
                const rv = RunView.FromMetadataProvider(provider);
                const result = await rv.RunView<PersistedPagePasswordRow>(
                    {
                        EntityName: PAGES_ENTITY_NAME,
                        ExtraFilter: `ID='${EscapeSQLString(this.ID)}'`, // pk-filter-ok: MJ: Pages has single PK ID
                        Fields: ['ID', 'IsPasswordProtected', 'PasswordHash', 'PasswordUpdatedAt'],
                        BypassCache: true,
                        ResultType: 'simple',
                        MaxRows: 1,
                    },
                    systemUser,
                );
                if (!result.Success || result.Results.length === 0) {
                    return null;
                }
                return result.Results[0];
            });
        } catch (err) {
            LogError(`[MJPageEntityServer] Failed to read persisted password state for page ${this.ID}: ${err instanceof Error ? err.message : String(err)}`);
            return null;
        }
    }

    private resolveProvider(): IMetadataProvider | null {
        if (isMetadataProvider(this.ProviderToUse)) {
            return this.ProviderToUse;
        }
        return this.ContextCurrentUser?.OwningProvider ?? Metadata.Provider ?? null; // global-provider-ok: fallback when provider is not attached to entity
    }

    private failSave(message: string): boolean {
        const result = new BaseEntityResult();
        result.Success = false;
        result.Type = this.IsSaved ? 'update' : 'create';
        result.Message = message;
        result.StartedAt = new Date();
        result.EndedAt = new Date();
        this.ResultHistory.push(result);
        return false;
    }
}
