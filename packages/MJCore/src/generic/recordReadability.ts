import { CompositeKey, KeyValuePair } from './compositeKey';
import { EntityInfo, EntityPermissionType } from './entityInfo';
import { IMetadataProvider, RunViewResult } from './interfaces';
import { UserInfo } from './securityInfo';
import { GetDataHooks, HasUnscopedPostRunViewHooks, IsPostRunViewProtectedEntity, PostRunViewHook } from './dataHooks';
import { Metadata } from './metadata';
import { RunView, RunViewParams } from '../views/runView';
import type { BaseEntity } from './baseEntity';

/** Largest number of record keys put into one read of the target entity. */
const KEYS_PER_READ = 200;

/**
 * Entities gated directly by server ACL checks or restricted to System-only access;
 * always treated as row-restricted even when declarative RLS metadata is absent.
 */
const HARDCODED_ROW_RESTRICTED_ENTITIES_LOWER: ReadonlySet<string> = new Set<string>([
    'mj: artifacts',
    'mj: artifact versions',
    'mj: artifact version attributes',
    'mj: artifact permissions',
    'mj: artifact working states',
    'mj: artifact guest share links',
    'mj: collections',
    'mj: collection permissions',
    'mj: collection artifacts',
    'mj: user connected account tokens',
]);

/**
 * True when reads of `entityName` pass through server read hooks: a `PostRunView` hook that sees every view
 * read is registered, or an entity-scoped one guards this entity ({@link IsPostRunViewProtectedEntity}).
 */
export function ReadHooksApplyTo(entityName: string): boolean {
    return Boolean(entityName?.trim()) && (HasUnscopedPostRunViewHooks() || IsPostRunViewProtectedEntity(entityName));
}

/** True when `entityName` is row-restricted by hardcoded server ACL checks regardless of declarative RLS metadata. */
export function IsHardcodedRowRestrictedEntity(entityName: string): boolean {
    return HARDCODED_ROW_RESTRICTED_ENTITIES_LOWER.has(entityName.trim().toLowerCase());
}

/**
 * Parses a stored polymorphic `RecordID` (the prefixed `Field|Value` form or a bare value for a
 * single-column key) against the entity's primary keys. Returns the key with the entity's own
 * primary key names, or null when the value does not fit the entity.
 */
export function ParseStoredRecordKey(entity: EntityInfo | null | undefined, recordID: string | null | undefined): CompositeKey | null {
    if (!entity || !recordID || entity.PrimaryKeys.length === 0) {
        return null;
    }
    if (!recordID.includes(CompositeKey.DefaultValueDelimiter)) {
        // a bare value names no field, so it fits only a single-column key
        return entity.PrimaryKeys.length === 1 ? CompositeKey.FromKeyValuePair(entity.PrimaryKeys[0].Name, recordID) : null;
    }
    const parsed = parseStoredPairs(recordID);
    if (!parsed) {
        return null;
    }
    const names = parsed.map((kv) => String(kv.FieldName ?? '').trim().toLowerCase());
    if (names.length !== entity.PrimaryKeys.length || new Set(names).size !== names.length) {
        return null;
    }
    const pairs = entity.PrimaryKeys.map((pk) => {
        const index = names.indexOf(pk.Name.trim().toLowerCase());
        return index < 0 ? null : new KeyValuePair(pk.Name, parsed[index].Value);
    });
    if (pairs.some((p) => p === null)) {
        return null;
    }
    return CompositeKey.FromKeyValuePairs(pairs as KeyValuePair[]);
}

/**
 * Splits a stored `Field|Value||Field|Value` key into pairs. Each segment splits at its first value
 * delimiter, so a value may itself contain one. Returns null when a segment has no value delimiter.
 */
function parseStoredPairs(recordID: string): KeyValuePair[] | null {
    const pairs: KeyValuePair[] = [];
    for (const part of recordID.split(CompositeKey.DefaultFieldDelimiter)) {
        const at = part.indexOf(CompositeKey.DefaultValueDelimiter);
        if (at < 0) {
            return null;
        }
        pairs.push(new KeyValuePair(part.slice(0, at), part.slice(at + CompositeKey.DefaultValueDelimiter.length)));
    }
    return pairs;
}

/** The primary key of `entity` read from a data row keyed by field name. */
function keyOfRow(entity: EntityInfo, row: Record<string, unknown>): CompositeKey {
    const key = new CompositeKey();
    key.LoadFromEntityInfoAndRecord(entity, row);
    return key;
}

/** Normalized text of a key in primary-key order, for comparing keys that came from different sources. */
export function RecordKeyText(entity: EntityInfo, key: CompositeKey): string {
    return entity.PrimaryKeys
        .map((pk) => String(key.GetValueByFieldName(pk.Name) ?? '').trim().toLowerCase())
        .join('|');
}

/**
 * True when `user` reads every row of `entity` and every IS-A ancestor in its parent chain:
 * the user can read each entity, no role row filter applies to the user's reads,
 * and reads are not guarded by server `PostRunView` hooks or hardcoded row-restricted entity gates.
 */
export function UserReadsEveryRecord(entity: EntityInfo, user: UserInfo): boolean {
    const chain = [entity, ...(entity.ParentChain ?? [])];
    for (const e of chain) {
        if (
            !e.GetUserPermisions(user).CanRead
            || e.GetUserRowLevelSecurityWhereClause(user, EntityPermissionType.Read, '').length > 0
            || ReadHooksApplyTo(e.Name)
            || IsHardcodedRowRestrictedEntity(e.Name)
        ) {
            return false;
        }
    }
    return true;
}

/**
 * Returns the {@link RecordKeyText} of each key in `keys` that `user` can read, by an ordinary read
 * of `entity` as `user`, so entity permissions, row filters and read hooks all apply. Returns null
 * when a read fails. An entity the user cannot read at all gives an empty set without a query.
 *
 * @param onParams called with each read's params before it runs, so a caller can mark them as its own
 */
export async function ReadableRecordKeyTexts(
    provider: IMetadataProvider,
    user: UserInfo,
    entity: EntityInfo,
    keys: CompositeKey[],
    onParams?: (params: RunViewParams) => void
): Promise<Set<string> | null> {
    const readable = new Set<string>();
    if (!entity.GetUserPermisions(user).CanRead || keys.length === 0) {
        return readable;
    }
    const rv = RunView.FromMetadataProvider(provider);
    for (let i = 0; i < keys.length; i += KEYS_PER_READ) {
        const params: RunViewParams = {
            EntityName: entity.Name,
            ExtraFilter: keys.slice(i, i + KEYS_PER_READ).map((k) => `(${k.ToWhereClause()})`).join(' OR '),
            Fields: entity.PrimaryKeys.map((pk) => pk.Name),
            ResultType: 'simple',
            IgnoreMaxRows: true
        };
        onParams?.(params);
        const res = await rv.RunView<Record<string, unknown>>(params, user);
        if (!res?.Success) {
            return null;
        }
        for (const row of res.Results) {
            readable.add(RecordKeyText(entity, keyOfRow(entity, row)));
        }
    }
    return readable;
}

/**
 * The rows of `rows` that pass the server read hooks of `entityName`, the same hooks a view read
 * of that entity runs, in the form the hooks return them. Every row passes for an entity that is
 * not guarded by read hooks. A hook that fails counts as removing every row.
 *
 * @param rows records as the database returned them, keyed by field name
 */
export async function RowsPassingReadHooks<T extends object>(
    entityName: string,
    rows: T[],
    user: UserInfo | undefined,
    provider?: IMetadataProvider
): Promise<T[]> {
    if (rows.length === 0 || !ReadHooksApplyTo(entityName)) {
        return rows;
    }
    const params: RunViewParams = { EntityName: entityName, ResultType: 'simple' };
    let result: RunViewResult = {
        Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: ''
    };
    try {
        for (const hook of GetDataHooks<PostRunViewHook>('PostRunView')) {
            result = await hook(params, result, user);
        }
    } catch {
        return [];
    }
    return result?.Success && Array.isArray(result.Results) ? (result.Results as T[]) : [];
}

/**
 * True when one record read by key passes the server read hooks of its entity, the same hooks a
 * view read of that entity runs. An entity that is not guarded by read hooks always passes. A hook
 * that fails counts as removing the record.
 *
 * @param row the record as the database returned it, keyed by field name
 */
export async function RecordPassesReadHooks(
    entityName: string,
    row: Record<string, unknown>,
    user: UserInfo | undefined,
    provider?: IMetadataProvider
): Promise<boolean> {
    const surviving = await RowsPassingReadHooks(entityName, [row], user, provider);
    if (surviving.length !== 1) {
        return false;
    }
    const candidate = surviving[0];
    if (!candidate || typeof candidate !== 'object') {
        return false;
    }
    if (candidate === row) {
        return true;
    }
    // global-provider-ok: fallback for callers that hold no provider; only reads the entity's primary keys
    const entity = (provider ?? Metadata.Provider)?.EntityByName(entityName);
    if (entity && Array.isArray(entity.PrimaryKeys) && entity.PrimaryKeys.length > 0) {
        return RecordKeyText(entity, keyOfRow(entity, candidate))
            === RecordKeyText(entity, keyOfRow(entity, row));
    }
    if ('ID' in row && row.ID !== null && row.ID !== undefined) {
        return 'ID' in candidate
            && candidate.ID !== null
            && candidate.ID !== undefined
            && String(candidate.ID).trim().toLowerCase() === String(row.ID).trim().toLowerCase();
    }
    return false;
}

/**
 * Loads `record` by `key` and returns true only when the record exists and passes the read hooks
 * of its entity for `user`. When it returns false, the caller answers as for a record that does
 * not exist and does not use `record`.
 */
export async function LoadRecordPassingReadHooks(
    record: BaseEntity,
    key: CompositeKey,
    user: UserInfo | undefined,
    relatedEntities?: string[]
): Promise<boolean> {
    if (!(await record.InnerLoad(key, relatedEntities))) {
        return false;
    }
    if (!ReadHooksApplyTo(record.EntityInfo.Name)) {
        return true;
    }
    const row = await record.GetDataObject() as Record<string, unknown>;
    return RecordPassesReadHooks(record.EntityInfo.Name, row, user);
}
