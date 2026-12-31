import { ENCRYPTED_SENTINEL, ENCRYPTION_MARKER } from "@memberjunction/global";
import { EntityInfo } from "./entityInfo";
import { UserInfo } from "./securityInfo";
import { GetAlwaysHiddenSnapshotFields, HasAnyRegisteredServerOnlyFields } from "./dataHooks";

/**
 * The two metadata lookups this projector needs, and nothing else.
 *
 * Narrower than `IMetadataProvider` on purpose: both `ProviderBase` (which passes `this`) and
 * `Metadata` (which the GraphQL resolvers fall back to) satisfy this, while only the first
 * satisfies the full provider interface. Asking for exactly what is used keeps the resolver half
 * from having to invent a provider it does not have.
 */
export interface RecordChangeMetadataSource {
    readonly Entities: EntityInfo[];
    EntityByID(entityID: string): EntityInfo | undefined;
}

/**
 * The audit entity whose rows carry OTHER entities' field values. Matched by name rather than by
 * ID because every other enforcement point in this feature keys off the entity name too, and a
 * name is the thing a reader can check against metadata without a lookup.
 */
export const RecordChangesEntityName = 'MJ: Record Changes';

/** {@link RecordChangesEntityName} folded once, for the case-insensitive comparison. */
const RECORD_CHANGES_ENTITY_NAME_LOWER = RecordChangesEntityName.toLowerCase();

/**
 * The Record Change column naming the entity a row is ABOUT. Everything in this module hangs off
 * it: it is what makes the denied set per-ROW rather than per-result.
 */
export const RecordChangeEntityIDField = 'EntityID';

/**
 * Payload columns holding a JSON object keyed by the target entity's field names — projected
 * key by key against the denied set. `ChangesJSON` is `{ [field]: { field, oldValue, newValue } }`;
 * `FullRecordJSON` is a flat whole-row snapshot. Both are top-level-keyed by field name, which is
 * what lets one projection handle them.
 */
export const RecordChangeJSONPayloadFields = ['ChangesJSON', 'FullRecordJSON'] as const;

/**
 * The human-prose payload column — withheld outright, never redacted. See
 * {@link RecordChangeFieldSecurityProjector}.
 */
export const RecordChangeProsePayloadField = 'ChangesDescription';

/**
 * Every payload column this module touches, for callers that need to act on the set as a whole —
 * notably the write guard, which must refuse a narrowed value coming back in.
 */
export const RecordChangePayloadFields: readonly string[] = [
    ...RecordChangeJSONPayloadFields,
    RecordChangeProsePayloadField,
];

/**
 * Outcome of projecting one JSON payload column: either a value to write back, or a decision to
 * withhold the column entirely because the payload could not be inspected.
 *
 * Deliberately an interface with an optional `Value` rather than a discriminated union — MJCore
 * compiles without `strictNullChecks`, under which TypeScript does not narrow a union on a
 * boolean discriminant, so the union shape would force a cast at every read.
 */
export interface RecordChangePayloadProjection {
    /** When true the caller drops the column; `Value` carries nothing. */
    Withhold: boolean;
    /** The value to write back. Meaningful only when {@link Withhold} is false. */
    Value?: unknown;
}

/**
 * Narrows one Record Change JSON payload to the fields the caller may read.
 *
 * **Withholds rather than guesses.** A payload that is not a string, or is a string that does not
 * parse, or parses to something other than a plain object, is a payload this cannot prove is
 * clean — so the column is dropped instead of passed through. A null/undefined/empty value is
 * kept as-is: there is nothing stored to leak, and `ChangesJSON` is legitimately `''` on rows
 * whose diff produced nothing.
 *
 * @param raw the column's stored value
 * @param deniedLowercase field names the caller may not read, already lowercased
 */
export function ProjectRecordChangePayloadJSON(raw: unknown, deniedLowercase: Set<string>): RecordChangePayloadProjection {
    if (raw === null || raw === undefined) {
        return { Withhold: false, Value: raw };
    }
    if (typeof raw !== 'string') {
        return { Withhold: true };
    }
    if (raw.trim().length === 0) {
        return { Withhold: false, Value: raw };
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return { Withhold: true };
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return { Withhold: true };
    }

    const source = parsed as Record<string, unknown>;
    const kept: Record<string, unknown> = {};
    for (const key of Object.keys(source)) {
        if (deniedLowercase.has(key.trim().toLowerCase())) {
            continue;
        }
        if (isDeniedChangeEntry(source[key], deniedLowercase)) {
            continue;
        }
        kept[key] = source[key];
    }
    return { Withhold: false, Value: JSON.stringify(kept) };
}

const EMPTY_STRING_SET: ReadonlySet<string> = new Set<string>();

function needsEncryptedMask(value: unknown, allowCiphertext: boolean): boolean {
    if (value === null || value === undefined || value === '' || value === ENCRYPTED_SENTINEL) {
        return false;
    }
    if (allowCiphertext && typeof value === 'string' && value.startsWith(ENCRYPTION_MARKER)) {
        return false;
    }
    return true;
}

function isSafeStaticChangeDescription(value: unknown): boolean {
    if (value === null || value === undefined) {
        return true;
    }
    if (typeof value !== 'string') {
        return false;
    }
    const trimmed = value.trim();
    return trimmed.length === 0 || trimmed === 'Record Created' || trimmed === 'Record Deleted';
}

function isMatchingChangeEntry(value: unknown, fieldSetLowercase: ReadonlySet<string>): boolean {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return false;
    }
    const field = (value as Record<string, unknown>)['field'];
    return typeof field === 'string' && fieldSetLowercase.has(field.trim().toLowerCase());
}

interface JSONPayloadMaskResult extends RecordChangePayloadProjection {
    Changed: boolean;
    MaskedEncryptedValue: boolean;
}

interface EncryptedFieldPolicy {
    readonly AllLower: ReadonlySet<string>;
    readonly CiphertextAllowedLower: ReadonlySet<string>;
}

const EMPTY_ENCRYPTED_POLICY: EncryptedFieldPolicy = {
    AllLower: EMPTY_STRING_SET,
    CiphertextAllowedLower: EMPTY_STRING_SET,
};

/**
 * Projects a Record Change JSON payload column by dropping FLS-denied fields and masking
 * encrypted fields to {@link ENCRYPTED_SENTINEL}. Stored ciphertext (`$ENC$`) is preserved
 * only for encrypted fields whose live API read allows ciphertext or decryption
 * (`SendEncryptedValue` or `AllowDecryptInAPI`).
 */
function projectJSONPayloadWithEncryption(
    raw: unknown,
    deniedLowercase: ReadonlySet<string>,
    encryptedPolicy: EncryptedFieldPolicy,
    isChangesJSON: boolean
): JSONPayloadMaskResult {
    const encryptedLowercase = encryptedPolicy.AllLower;
    const ciphertextAllowedLowercase = encryptedPolicy.CiphertextAllowedLower;
    if (raw === null || raw === undefined) {
        return { Withhold: false, Value: raw, Changed: false, MaskedEncryptedValue: false };
    }
    if (typeof raw !== 'string') {
        return { Withhold: true, Changed: true, MaskedEncryptedValue: encryptedLowercase.size > 0 };
    }
    if (raw.trim().length === 0) {
        return { Withhold: false, Value: raw, Changed: false, MaskedEncryptedValue: false };
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return { Withhold: true, Changed: true, MaskedEncryptedValue: encryptedLowercase.size > 0 };
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return { Withhold: true, Changed: true, MaskedEncryptedValue: encryptedLowercase.size > 0 };
    }

    const source = parsed as Record<string, unknown>;
    const kept: Record<string, unknown> = {};
    let changed = false;
    let maskedEncryptedValue = false;

    for (const key of Object.keys(source)) {
        const keyLower = key.trim().toLowerCase();
        const val = source[key];

        if (deniedLowercase.size > 0 && (deniedLowercase.has(keyLower) || isMatchingChangeEntry(val, deniedLowercase))) {
            changed = true;
            continue;
        }

        const isEncrypted = encryptedLowercase.size > 0
            && (encryptedLowercase.has(keyLower) || isMatchingChangeEntry(val, encryptedLowercase));
        if (isEncrypted) {
            const allowCiphertext = ciphertextAllowedLowercase.size > 0
                && (ciphertextAllowedLowercase.has(keyLower) || isMatchingChangeEntry(val, ciphertextAllowedLowercase));
            if (isChangesJSON && typeof val === 'object' && val !== null && !Array.isArray(val)) {
                const entry = val as Record<string, unknown>;
                let nextEntry: Record<string, unknown> | null = null;
                if ('oldValue' in entry && needsEncryptedMask(entry['oldValue'], allowCiphertext)) {
                    nextEntry ??= { ...entry };
                    nextEntry['oldValue'] = ENCRYPTED_SENTINEL;
                }
                if ('newValue' in entry && needsEncryptedMask(entry['newValue'], allowCiphertext)) {
                    nextEntry ??= { ...entry };
                    nextEntry['newValue'] = ENCRYPTED_SENTINEL;
                }
                if (nextEntry) {
                    kept[key] = nextEntry;
                    changed = true;
                    maskedEncryptedValue = true;
                } else {
                    kept[key] = val;
                }
            } else if (needsEncryptedMask(val, allowCiphertext)) {
                kept[key] = ENCRYPTED_SENTINEL;
                changed = true;
                maskedEncryptedValue = true;
            } else {
                kept[key] = val;
            }
            continue;
        }

        kept[key] = val;
    }

    if (!changed) {
        return { Withhold: false, Value: raw, Changed: false, MaskedEncryptedValue: false };
    }
    return { Withhold: false, Value: JSON.stringify(kept), Changed: true, MaskedEncryptedValue: maskedEncryptedValue };
}

/**
 * A `ChangesJSON` entry is `{ field, oldValue, newValue }` stored under a key that is that same
 * field name, so the key check already catches it. This second check costs one property read and
 * covers the case where the two disagree — a payload written by something other than
 * `DatabaseProviderBase.DiffObjects`, or hand-edited. Where they disagree, the entry is dropped.
 */
function isDeniedChangeEntry(value: unknown, deniedLowercase: Set<string>): boolean {
    return isMatchingChangeEntry(value, deniedLowercase);
}

/**
 * The row keys this projector acts on, in whatever casing they actually arrived in. Resolved once
 * from the first row and reused, mirroring `ProviderBase.OmitFieldsFromRows`' probe: a RunView
 * result is homogeneous, so scanning `Object.keys` per row would buy nothing.
 */
type RecordChangePayloadKeys = {
    /** Keys present for {@link RecordChangeJSONPayloadFields}. */
    JSON: string[];
    /** Key present for {@link RecordChangeProsePayloadField}, or null when not selected. */
    Prose: string | null;
    /** Key present for {@link RecordChangeEntityIDField}, or null when not selected. */
    EntityID: string | null;
};

/**
 * Field-level security for the payload columns of `MJ: Record Changes`.
 *
 * ## Why this is not `ProviderBase.ApplyFieldSecurityProjection`
 *
 * Every other FLS enforcement point computes the denied set against **the entity being read**. A
 * Record Change row is about a DIFFERENT entity — the one named by its own `EntityID` column —
 * and `MJ: Record Changes` itself has field security switched off in every default deployment.
 * The main projection therefore short-circuits on `EnableFieldLevelSecurity` and returns the row
 * untouched, with a denied field's old and new values sitting in `ChangesJSON` in plain text.
 * That is the leak this closes: a user with entity-level read on the audit trail could read a
 * salary they were denied on `MJ: Employees` straight out of it, in the default configuration.
 *
 * ## What happens to each column
 *
 * | Column | Treatment |
 * |---|---|
 * | `ChangesJSON` | projected — denied field keys dropped |
 * | `FullRecordJSON` | projected — same, it is a whole-row snapshot |
 * | `ChangesDescription` | **withheld entirely** whenever the caller is denied anything on the target entity |
 *
 * `ChangesDescription` is human prose ("Salary changed from 100000 to 120000"). Redacting prose
 * on the fly leaks on the first value that appears in an unexpected form, and regenerating it
 * from the filtered JSON is a larger surface than this is worth. Withholding the whole column is
 * coarse and it is safe, which is the right trade for a field whose only job is to be readable
 * text — and callers already degrade, the record-changes UI falling back to 'Changes made'.
 *
 * ## Rows in one result span different entities
 *
 * `EntityID` varies row to row, and `EntityInfo.GetDeniedReadFields` walks every field on the
 * entity — its documented performance contract is that it must not be called in a row loop. Every
 * lookup here is memoized on the raw `EntityID` string for the projector's lifetime, which is one
 * request. Construct one projector per request, never one per row.
 */
export class RecordChangeFieldSecurityProjector {
    private readonly entityByIDCache = new Map<string, EntityInfo | null>();
    private readonly deniedByEntityID = new Map<string, Set<string>>();
    private readonly encryptedByEntityID = new Map<string, EncryptedFieldPolicy>();
    private carriesDenials: boolean | null = null;
    private encryptedEntitiesExist: boolean | null = null;
    private payloadKeys: RecordChangePayloadKeys | null | undefined = undefined;

    constructor(
        private readonly provider: RecordChangeMetadataSource,
        private readonly user: UserInfo
    ) {}

    /**
     * Whether an entity is the audit trail this projector guards. Callers gate on this before
     * constructing a projector, so nothing is paid on the other 99% of reads.
     */
    public static IsRecordChangesEntity(entity: EntityInfo | null | undefined): boolean {
        const name = entity?.Name;
        if (!name) {
            return false;
        }
        // Exact name first (the usual spelling), and a length test before folding any other name.
        if (name === RecordChangesEntityName) {
            return true;
        }
        return name.length >= RECORD_CHANGES_ENTITY_NAME_LOWER.length
            && name.trim().toLowerCase() === RECORD_CHANGES_ENTITY_NAME_LOWER;
    }

    /**
     * Projects a whole result set. Returns the ORIGINAL array when nothing needed changing, so an
     * unrestricted caller's rows are never rebuilt — and, on the cache-hit paths, so the cache's
     * own frozen objects are handed back by reference exactly as they are today.
     */
    public ProjectRows<T>(rows: T[]): T[] {
        if (!rows?.length || (!this.callerCarriesDenials() && !this.hasEncryptedEntities() && !HasAnyRegisteredServerOnlyFields())) {
            return rows;
        }
        let mutated = false;
        const projected = rows.map((row) => {
            const next = this.projectOne(row);
            if (next !== row) {
                mutated = true;
            }
            return next;
        });
        return mutated ? projected : rows;
    }

    /**
     * Single-row form, for the GraphQL read boundary. Returns the original object untouched when
     * there is nothing to project.
     */
    public ProjectRow<T>(row: T): T {
        if (!row || (!this.callerCarriesDenials() && !this.hasEncryptedEntities() && !HasAnyRegisteredServerOnlyFields())) {
            return row;
        }
        return this.projectOne(row);
    }

    /**
     * Whether this caller is denied ANY field on ANY field-security-enabled entity.
     *
     * Public because the WRITE side needs the same question: a caller who could have been served a
     * narrowed payload must not be allowed to write one back. See
     * `ResolverBase.StripRecordChangePayloadFromClientInput`.
     */
    public CallerCarriesAnyDenial(): boolean {
        return this.callerCarriesDenials();
    }

    private callerCarriesDenials(): boolean {
        if (this.carriesDenials === null) {
            this.carriesDenials = this.provider.Entities.some(
                (e) => e.EffectiveReadFieldSecurityApplies && e.GetEffectiveDeniedReadFields(this.user).size > 0
            );
        }
        return this.carriesDenials;
    }

    /** Whether any entity in metadata has at least one field marked for encryption. */
    private hasEncryptedEntities(): boolean {
        if (this.encryptedEntitiesExist === null) {
            this.encryptedEntitiesExist = this.provider.Entities.some(
                (e) => (e.EncryptedFields?.length ?? 0) > 0
            );
        }
        return this.encryptedEntitiesExist;
    }

    private projectOne<T>(row: T): T {
        const source = row as Record<string, unknown>;
        if (!source || typeof source !== 'object') {
            return row;
        }
        const keys = this.resolvePayloadKeys(source);
        if (!keys) {
            return row; // the caller selected none of the payload columns — nothing to protect
        }

        const hasFLSDenials = this.callerCarriesDenials();
        if (!keys.EntityID) {
            return this.withholdAllPayloadColumns(source, keys) as T;
        }
        const rawEntityID = source[keys.EntityID];
        if (typeof rawEntityID !== 'string' || rawEntityID.trim().length === 0) {
            return this.withholdAllPayloadColumns(source, keys) as T;
        }

        const entity = this.resolveEntity(rawEntityID);
        if (!entity) {
            return hasFLSDenials ? (this.withholdAllPayloadColumns(source, keys) as T) : row;
        }

        const flsDenied = hasFLSDenials ? this.deniedFieldsForEntity(rawEntityID, entity) : EMPTY_STRING_SET;
        const serverOnlyHidden = GetAlwaysHiddenSnapshotFields(entity.Name);
        const denied = serverOnlyHidden.size > 0 ? new Set<string>([...flsDenied, ...serverOnlyHidden]) : flsDenied;
        const encryptedPolicy = this.encryptedFieldsForEntity(rawEntityID, entity);
        if (denied.size === 0 && encryptedPolicy.AllLower.size === 0) {
            return row;
        }

        let projected: Record<string, unknown> | null = null;
        let hasChangesJSONColumn = false;
        let maskedEncryptedChange = false;

        if (denied.size > 0) {
            projected = { ...source };
            if (keys.Prose) {
                delete projected[keys.Prose];
            }
        }

        for (const key of keys.JSON) {
            const isChangesJSON = key.trim().toLowerCase() === 'changesjson';
            if (isChangesJSON) {
                hasChangesJSONColumn = true;
            }
            const result = projectJSONPayloadWithEncryption(source[key], denied, encryptedPolicy, isChangesJSON);
            if (isChangesJSON && (result.MaskedEncryptedValue || result.Withhold)) {
                maskedEncryptedChange = true;
            }
            if (result.Withhold) {
                projected ??= { ...source };
                delete projected[key];
            } else if (result.Changed) {
                projected ??= { ...source };
                projected[key] = result.Value;
            }
        }

        if (denied.size === 0 && encryptedPolicy.AllLower.size > 0 && keys.Prose) {
            const shouldWithholdProse = maskedEncryptedChange
                || (!hasChangesJSONColumn && !isSafeStaticChangeDescription(source[keys.Prose]));
            if (shouldWithholdProse) {
                projected ??= { ...source };
                delete projected[keys.Prose];
            }
        }

        return (projected ?? row) as T;
    }

    private withholdAllPayloadColumns(source: Record<string, unknown>, keys: RecordChangePayloadKeys): Record<string, unknown> {
        const projected: Record<string, unknown> = { ...source };
        if (keys.Prose) {
            delete projected[keys.Prose];
        }
        for (const key of keys.JSON) {
            delete projected[key];
        }
        return projected;
    }

    private resolveEntity(rawEntityID: string): EntityInfo | null {
        const cached = this.entityByIDCache.get(rawEntityID);
        if (cached !== undefined) {
            return cached;
        }
        const entity = this.provider.EntityByID(rawEntityID) ?? null;
        this.entityByIDCache.set(rawEntityID, entity);
        return entity;
    }

    private deniedFieldsForEntity(rawEntityID: string, entity: EntityInfo): Set<string> {
        const cached = this.deniedByEntityID.get(rawEntityID);
        if (cached !== undefined) {
            return cached;
        }
        const denied = entity.EffectiveReadFieldSecurityApplies ? entity.GetEffectiveDeniedReadFields(this.user) : new Set<string>();
        this.deniedByEntityID.set(rawEntityID, denied);
        return denied;
    }

    private encryptedFieldsForEntity(rawEntityID: string, entity: EntityInfo): EncryptedFieldPolicy {
        const cached = this.encryptedByEntityID.get(rawEntityID);
        if (cached !== undefined) {
            return cached;
        }
        const allLower = new Set<string>();
        const ciphertextAllowedLower = new Set<string>();
        for (const e of [entity, ...(entity.ParentChain ?? [])]) {
            const fields = e.EncryptedFields ?? e.Fields?.filter((f) => f.Encrypt) ?? [];
            for (const f of fields) {
                if (!f.Encrypt) {
                    continue;
                }
                const allowCiphertext = Boolean(f.SendEncryptedValue || f.AllowDecryptInAPI);
                const nameLower = f.Name.trim().toLowerCase();
                allLower.add(nameLower);
                if (allowCiphertext) {
                    ciphertextAllowedLower.add(nameLower);
                }
                if (f.CodeName) {
                    const codeLower = f.CodeName.trim().toLowerCase();
                    allLower.add(codeLower);
                    if (allowCiphertext) {
                        ciphertextAllowedLower.add(codeLower);
                    }
                }
            }
        }
        const policy: EncryptedFieldPolicy = allLower.size === 0
            ? EMPTY_ENCRYPTED_POLICY
            : { AllLower: allLower, CiphertextAllowedLower: ciphertextAllowedLower };
        this.encryptedByEntityID.set(rawEntityID, policy);
        return policy;
    }

    /**
     * Resolves the row's actual key casing once. Returns null — cached as null — when the rows
     * carry no payload column at all, which makes every later row a single map read.
     */
    private resolvePayloadKeys(source: Record<string, unknown>): RecordChangePayloadKeys | null {
        if (this.payloadKeys !== undefined) {
            return this.payloadKeys;
        }
        const byLowerName = new Map<string, string>();
        for (const key of Object.keys(source)) {
            byLowerName.set(key.trim().toLowerCase(), key);
        }
        const jsonKeys = RecordChangeJSONPayloadFields
            .map((name) => byLowerName.get(name.toLowerCase()))
            .filter((key): key is string => key !== undefined);
        const proseKey = byLowerName.get(RecordChangeProsePayloadField.toLowerCase()) ?? null;

        this.payloadKeys = (jsonKeys.length === 0 && proseKey === null)
            ? null
            : {
                JSON: jsonKeys,
                Prose: proseKey,
                EntityID: byLowerName.get(RecordChangeEntityIDField.toLowerCase()) ?? null,
            };
        return this.payloadKeys;
    }
}
