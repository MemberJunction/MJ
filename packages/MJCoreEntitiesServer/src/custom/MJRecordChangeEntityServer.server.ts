import {
    BaseEntity,
    CompositeKey,
    EncryptedFieldNamesIncludingInherited,
    EncryptedFieldsIncludingInherited,
    EntityField,
    EntityFieldInfo,
    EntityInfo,
    EntityPermissionType,
    EntitySaveOptions,
    IsStoredCiphertextValue,
    MaskEncryptedFieldsInChanges,
    MaskEncryptedFieldsInRecordSnapshot,
    Metadata,
    AuthorizationEvaluator,
    WellKnownUserSource,
    type AuthorizationInfo,
    type FieldChange,
    type IEntityDataProvider,
    type IMetadataProvider,
} from '@memberjunction/core';
import { ENCRYPTED_SENTINEL, ENCRYPTION_MARKER, RegisterClass } from '@memberjunction/global';
import { MJRecordChangeEntity } from '@memberjunction/core-entities';
import {
    ClearPreservedOriginalRecordChangeFields,
    EnforceRecordChangeDirectLoadVisibility,
    GetPreservedOriginalRecordChangeFields,
} from './RecordChangesReadSecurityHook';
import { RecordOwnerOnlyRefusal } from './ownerOnlyWrites';

/**
 * Server subclass for `MJ: Record Changes`.
 *
 * Implements §10.6 Comments annotation:
 * An update on a Record Change record is permitted ONLY when:
 * 1. The only dirty field being updated is `Comments`.
 * 2. The user holds the `Record Changes: Annotate` authorization (evaluated with ancestors).
 * 3. The entity's own Update permission allows it, as for any other entity. The authorization
 *    narrows who may annotate; it doesn't replace the role permission.
 *
 * Any other update is strictly forbidden to protect audit trail integrity.
 *
 * A create with a caller (`ActiveUser` set) of a record change whose `Source` is `Internal` and
 * whose `Type` is `Create` is refused for every caller. A null or undefined `Source` or `Type` counts
 * as `Internal` or `Create`, the defaults the database stores for it. Both are compared trimmed and
 * case-folded, as value-list validation compares them, so `'internal '` or `'create'` is refused too.
 * That is wider than the database CHECK (SQL Server ignores trailing spaces only), which is safe: the
 * extra values refused are ones the database would reject. Those rows are the platform's own record of
 * who created a record, which the database provider writes in SQL alongside each insert; other
 * code trusts them, for example to read who created a component. Other Internal types, such as the
 * `Snapshot` rows `SnapshotBuilder` writes for version labels, are left to the role permission.
 */
/** The entity's data provider when it also serves metadata (the server providers do). */
function asMetadataProvider(provider: IEntityDataProvider | null | undefined): Pick<IMetadataProvider, 'Authorizations'> | undefined {
    return provider && 'Authorizations' in provider && Array.isArray(provider.Authorizations)
        ? { Authorizations: provider.Authorizations as AuthorizationInfo[] }
        : undefined;
}

/** Authorizations from the entity's own provider, else from the global metadata. */
function authorizationsOf(provider: IEntityDataProvider | null | undefined): AuthorizationInfo[] {
    const md = asMetadataProvider(provider) ?? new Metadata();
    return md.Authorizations;
}

const SCRUB_PAYLOAD_FIELDS: ReadonlySet<string> = new Set([
    'ChangesJSON',
    'FullRecordJSON',
    'ChangesDescription',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parsePlainJSONObject(raw: unknown): Record<string, unknown> | null {
    if (typeof raw !== 'string' || raw.trim().length === 0) {
        return null;
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        return isPlainObject(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

function jsonValuesEqual(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) {
        return true;
    }
    if (Array.isArray(a) && Array.isArray(b)) {
        if (a.length !== b.length) {
            return false;
        }
        for (let i = 0; i < a.length; i++) {
            if (!jsonValuesEqual(a[i], b[i])) {
                return false;
            }
        }
        return true;
    }
    if (isPlainObject(a) && isPlainObject(b)) {
        const aKeys = Object.keys(a);
        const bKeys = Object.keys(b);
        if (aKeys.length !== bKeys.length) {
            return false;
        }
        for (const k of aKeys) {
            if (!Object.prototype.hasOwnProperty.call(b, k) || !jsonValuesEqual(a[k], b[k])) {
                return false;
            }
        }
        return true;
    }
    return false;
}

const SAFE_STATIC_CHANGE_DESCRIPTIONS = new Set<string>([
    'Record Created',
    'Record Deleted',
    'Snapshot captured for version label',
]);

function isScrubbablePlaintext(
    value: unknown,
    preserveCiphertext: boolean,
    allowedMarkers?: ReadonlyArray<string>,
): boolean {
    if (value === null || value === undefined || value === '' || value === ENCRYPTED_SENTINEL) {
        return false;
    }
    if (preserveCiphertext && IsStoredCiphertextValue(value, allowedMarkers)) {
        return false;
    }
    return true;
}

function encryptedFieldNamesForEntity(entity: EntityInfo): ReadonlySet<string> {
    return EncryptedFieldNamesIncludingInherited(entity);
}

function resolveTargetEntity(
    provider: IEntityDataProvider | null | undefined,
    entityId: string | null | undefined
): EntityInfo | undefined {
    if (!entityId || entityId.trim().length === 0) {
        return undefined;
    }
    const metadataProvider = provider && 'EntityByID' in provider && typeof Reflect.get(provider, 'EntityByID') === 'function'
        ? (provider as unknown as IMetadataProvider)
        : undefined;
    const md = metadataProvider ?? new Metadata();
    return md.EntityByID(entityId);
}

function hasSameKeys(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    if (aKeys.length !== bKeys.length) {
        return false;
    }
    for (const k of aKeys) {
        if (!Object.prototype.hasOwnProperty.call(b, k)) {
            return false;
        }
    }
    return true;
}

function isStrictChangesJSONScrub(
    oldRaw: unknown,
    newRaw: unknown,
    encryptedLower: ReadonlySet<string>
): boolean {
    const oldObj = parsePlainJSONObject(oldRaw);
    const newObj = parsePlainJSONObject(newRaw);
    if (!oldObj || !newObj || !hasSameKeys(oldObj, newObj)) {
        return false;
    }

    let scrubbedCount = 0;
    for (const key of Object.keys(oldObj)) {
        const oldVal = oldObj[key];
        const newVal = newObj[key];
        const matchesKey = encryptedLower.has(key.trim().toLowerCase());
        const matchesInnerField =
            isPlainObject(oldVal)
            && typeof oldVal['field'] === 'string'
            && encryptedLower.has(oldVal['field'].trim().toLowerCase());

        if (!matchesKey && !matchesInnerField) {
            if (!jsonValuesEqual(oldVal, newVal)) {
                return false;
            }
            continue;
        }

        if (isPlainObject(oldVal)) {
            if (!isPlainObject(newVal) || !hasSameKeys(oldVal, newVal)) {
                return false;
            }
            for (const prop of Object.keys(oldVal)) {
                if (prop === 'oldValue' || prop === 'newValue') {
                    if (jsonValuesEqual(oldVal[prop], newVal[prop])) {
                        continue;
                    }
                    if (isScrubbablePlaintext(oldVal[prop], false) && newVal[prop] === ENCRYPTED_SENTINEL) {
                        scrubbedCount++;
                        continue;
                    }
                    return false;
                }
                if (!jsonValuesEqual(oldVal[prop], newVal[prop])) {
                    return false;
                }
            }
        } else if (jsonValuesEqual(oldVal, newVal)) {
            continue;
        } else if (isScrubbablePlaintext(oldVal, false) && newVal === ENCRYPTED_SENTINEL) {
            scrubbedCount++;
        } else {
            return false;
        }
    }

    return scrubbedCount > 0;
}

const SCRUB_DESCRIPTION_VALUE_MAX_LENGTH = 200;

function trimScrubDescriptionValue(value: unknown): string {
    const str = String(value);
    return str.length > SCRUB_DESCRIPTION_VALUE_MAX_LENGTH
        ? `${str.substring(0, SCRUB_DESCRIPTION_VALUE_MAX_LENGTH)}...`
        : str;
}

function buildExpectedScrubChangesDescription(changesRaw: unknown): string | null {
    const parsed = parsePlainJSONObject(changesRaw);
    if (!parsed) {
        return null;
    }
    const lines: string[] = [];
    for (const key of Object.keys(parsed)) {
        const entry = parsed[key];
        if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
            continue;
        }
        const change = entry as { field?: unknown; oldValue?: unknown; newValue?: unknown };
        const label = typeof change.field === 'string' ? change.field : key;
        const oldVal = change.oldValue;
        const newVal = change.newValue;
        if (oldVal && newVal) {
            lines.push(`${label} changed from ${trimScrubDescriptionValue(oldVal)} to ${trimScrubDescriptionValue(newVal)}`);
        } else if (newVal) {
            lines.push(`${label} set to ${trimScrubDescriptionValue(newVal)}`);
        } else if (oldVal) {
            lines.push(`${label} cleared from ${trimScrubDescriptionValue(oldVal)}`);
        }
    }
    return lines.join('\n') || ENCRYPTED_SENTINEL;
}

function isStrictFullRecordJSONScrub(
    oldRaw: unknown,
    newRaw: unknown,
    encryptedLower: ReadonlySet<string>,
    allowedMarkers?: ReadonlyArray<string>,
): boolean {
    const oldObj = parsePlainJSONObject(oldRaw);
    const newObj = parsePlainJSONObject(newRaw);
    if (!oldObj || !newObj || !hasSameKeys(oldObj, newObj)) {
        return false;
    }

    let scrubbedCount = 0;
    for (const key of Object.keys(oldObj)) {
        const oldVal = oldObj[key];
        const newVal = newObj[key];
        if (!encryptedLower.has(key.trim().toLowerCase())) {
            if (!jsonValuesEqual(oldVal, newVal)) {
                return false;
            }
            continue;
        }
        if (jsonValuesEqual(oldVal, newVal)) {
            continue;
        }
        if (isScrubbablePlaintext(oldVal, true, allowedMarkers) && newVal === ENCRYPTED_SENTINEL) {
            scrubbedCount++;
            continue;
        }
        return false;
    }

    return scrubbedCount > 0;
}

@RegisterClass(BaseEntity, 'MJ: Record Changes')
export class MJRecordChangeEntityServer extends MJRecordChangeEntity {
    public override async Load(
        ID: string,
        EntityRelationshipsToLoad?: string[],
    ): Promise<boolean> {
        const key = CompositeKey.FromID(ID); // first-pk-ok: 'MJ: Record Changes' has the single key ID
        return this.InnerLoad(key, EntityRelationshipsToLoad);
    }

    /**
     * Enforces universal target-entity `CanRead`, target-record RLS/hook visibility, blind-review
     * exclusion, graph redaction, and target-entity field-level security on direct `Load`/`InnerLoad`.
     */
    public override async InnerLoad(
        compositeKey: CompositeKey,
        EntityRelationshipsToLoad?: string[],
    ): Promise<boolean> {
        ClearPreservedOriginalRecordChangeFields(this);
        const loaded = await super.InnerLoad(compositeKey, EntityRelationshipsToLoad);
        if (!loaded) {
            return false;
        }
        const provider =
            this.ProviderToUse &&
            'ProviderType' in this.ProviderToUse &&
            typeof Reflect.get(this.ProviderToUse, 'EntityByName') === 'function'
                ? (this.ProviderToUse as unknown as IMetadataProvider)
                : null;
        return EnforceRecordChangeDirectLoadVisibility(this, this.ContextCurrentUser, provider);
    }

    /**
     * Preserves original unredacted payload columns on database saves when this instance was
     * redacted/projected during `InnerLoad` (e.g., an annotator updating `Comments` under
     * `DeltaUpdates = false` or `IgnoreDirtyState = true`), and immediately re-applies the
     * caller's redacted projection afterward so unredacted values never escape in memory or responses.
     */
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (!this.IsSaved) {
            const createCheckError = this.sanitizeAndValidateCreatePayloads();
            if (createCheckError) {
                return RecordOwnerOnlyRefusal(this, 'create', createCheckError);
            }
        }

        const preserved = this.IsSaved ? GetPreservedOriginalRecordChangeFields(this) : undefined;
        if (!preserved || preserved.size === 0) {
            return super.Save(options);
        }

        const redactedSnapshots = new Map<string, unknown>();
        for (const [fieldName, originalDbValue] of preserved) {
            const field = this.GetFieldByName(fieldName);
            if (!field || field.Dirty) {
                // Leave caller-dirtied fields untouched so CheckPermissions rejects non-Comments edits.
                continue;
            }
            redactedSnapshots.set(fieldName, field.Value);
            field.Value = originalDbValue;
            field.ResetOldValue();
        }

        try {
            return await super.Save(options);
        } finally {
            for (const [fieldName, redactedValue] of redactedSnapshots) {
                const field = this.GetFieldByName(fieldName);
                if (field) {
                    field.Value = redactedValue;
                    field.ResetOldValue();
                }
            }
        }
    }

    public override CheckPermissions(type: EntityPermissionType, throwError: boolean): boolean {
        if (type === EntityPermissionType.Create && this.isCallerCreatingInternalRow()) {
            const msg = `Record Changes with Source 'Internal' and Type 'Create' are written by the platform and cannot be created through the API.`;
            if (throwError) throw new Error(msg);
            return false;
        }
        if (type === EntityPermissionType.Update) {
            const u = this.ActiveUser;
            if (!u) {
                throw new Error(
                    'No user set - either the context user for the entity object must be set, or the CurrentUser of the provider must be set'
                );
            }

            if (!this.EntityInfo.AllowUpdateAPI) {
                const msg = `Update API is disabled for ${this.EntityInfo.Name}`;
                if (throwError) throw new Error(msg);
                return false;
            }

            // Only Comments annotation (with authorization) or a strict system-user encrypted-field scrub is permitted
            const dirtyFields = this.Fields.filter((f) => f.Dirty);
            const isCommentsOnly = dirtyFields.length === 1 && dirtyFields[0].Name === 'Comments';
            if (isCommentsOnly) {
                // Must hold "Record Changes: Annotate" authorization (evaluated with ancestors)
                const authorizations = authorizationsOf(this.ProviderToUse);
                const auth = authorizations.find((a) => a.Name === 'Record Changes: Annotate');
                const evaluator = new AuthorizationEvaluator();
                const allowed = auth ? evaluator.UserCanExecuteWithAncestors(auth, u, authorizations) : false;

                if (!allowed) {
                    if (throwError) {
                        this.ThrowPermissionError(u, type, null);
                    }
                    return false;
                }
            } else if (!WellKnownUserSource.Instance.IsSystemUser(u) || !this.isValidEncryptedFieldScrub(dirtyFields)) {
                const msg = `Record Changes cannot be modified, except for Comments annotation.`;
                if (throwError) throw new Error(msg);
                return false;
            }
        }

        return super.CheckPermissions(type, throwError);
    }

    /**
     * True when the dirty fields strictly scrub pre-existing plaintext values of encrypted fields
     * on the row's target entity to {@link ENCRYPTED_SENTINEL} across payload columns only.
     */
    private isValidEncryptedFieldScrub(dirtyFields: ReadonlyArray<EntityField>): boolean {
        if (dirtyFields.length === 0 || dirtyFields.some((f) => !SCRUB_PAYLOAD_FIELDS.has(f.Name))) {
            return false;
        }
        const changesField = dirtyFields.find((f) => f.Name === 'ChangesJSON');
        const fullField = dirtyFields.find((f) => f.Name === 'FullRecordJSON');
        const descField = dirtyFields.find((f) => f.Name === 'ChangesDescription');
        if (!changesField && !fullField && !descField) {
            return false;
        }
        const targetEntity = resolveTargetEntity(this.ProviderToUse, this.EntityID);
        if (!targetEntity) {
            return false;
        }
        const encryptedLower = encryptedFieldNamesForEntity(targetEntity);
        if (encryptedLower.size === 0) {
            return false;
        }
        if (changesField && !isStrictChangesJSONScrub(changesField.OldValue, changesField.Value, encryptedLower)) {
            return false;
        }
        if (fullField && !isStrictFullRecordJSONScrub(fullField.OldValue, fullField.Value, encryptedLower)) {
            return false;
        }
        if (descField) {
            if (typeof descField.Value !== 'string') {
                return false;
            }
            const changesRaw = changesField ? changesField.Value : this.ChangesJSON;
            const parsedChanges = parsePlainJSONObject(changesRaw);
            const hasChanges = parsedChanges != null && Object.keys(parsedChanges).length > 0;
            if (hasChanges) {
                const expectedDescription = buildExpectedScrubChangesDescription(changesRaw);
                if (expectedDescription === null || descField.Value !== expectedDescription) {
                    return false;
                }
            } else {
                const isSnapshot = typeof this.Type === 'string' && this.Type.trim().toLowerCase() === 'snapshot';
                const allowedEmptyDesc = isSnapshot ? 'Snapshot captured for version label' : '';
                if (descField.Value !== allowedEmptyDesc && descField.Value !== ENCRYPTED_SENTINEL) {
                    return false;
                }
            }
        }
        return true;
    }

    /**
     * Fail-closed create sanitizer: rejects unknown `EntityID` or malformed payload JSON on entities
     * with own or IS-A inherited encrypted fields, masks plaintext in `FullRecordJSON` / `ChangesJSON`,
     * and strips non-static `ChangesDescription` prose.
     */
    private sanitizeAndValidateCreatePayloads(): string | null {
        const targetEntity = resolveTargetEntity(this.ProviderToUse, this.EntityID);
        if (!targetEntity) {
            return `Cannot save Record Change: target EntityID '${this.EntityID ?? ''}' could not be resolved in metadata.`;
        }
        const encryptedFields = EncryptedFieldsIncludingInherited(targetEntity);
        if (encryptedFields.length === 0) {
            return null;
        }

        if (typeof this.FullRecordJSON === 'string' && this.FullRecordJSON.trim().length > 0) {
            const parsedFull = parsePlainJSONObject(this.FullRecordJSON);
            if (!parsedFull) {
                return `Cannot save Record Change for '${targetEntity.Name}': FullRecordJSON must be a valid JSON object.`;
            }
            const maskedFull = MaskEncryptedFieldsInRecordSnapshot(parsedFull, targetEntity);
            this.FullRecordJSON = JSON.stringify(maskedFull);
        }

        let changesModified = false;
        let parsedChangesObj: Record<string, unknown> | null = null;
        if (typeof this.ChangesJSON === 'string' && this.ChangesJSON.trim().length > 0) {
            parsedChangesObj = parsePlainJSONObject(this.ChangesJSON);
            if (!parsedChangesObj) {
                return `Cannot save Record Change for '${targetEntity.Name}': ChangesJSON must be a valid JSON object.`;
            }
            const maskedChanges = MaskEncryptedFieldsInChanges(
                parsedChangesObj as Record<string, FieldChange>,
                targetEntity,
            );
            const serialized = JSON.stringify(maskedChanges);
            if (serialized !== this.ChangesJSON) {
                this.ChangesJSON = serialized;
                changesModified = true;
            }
        }

        const currentDesc = typeof this.ChangesDescription === 'string' ? this.ChangesDescription.trim() : '';
        if (changesModified || (currentDesc.length > 0 && !SAFE_STATIC_CHANGE_DESCRIPTIONS.has(currentDesc))) {
            const hasChanges = parsedChangesObj != null && Object.keys(parsedChangesObj).length > 0;
            if (hasChanges) {
                this.ChangesDescription = buildExpectedScrubChangesDescription(this.ChangesJSON) ?? ENCRYPTED_SENTINEL;
            } else {
                const isSnapshot = typeof this.Type === 'string' && this.Type.trim().toLowerCase() === 'snapshot';
                this.ChangesDescription = isSnapshot ? 'Snapshot captured for version label' : '';
            }
        }

        return null;
    }

    /**
     * True for a new row with `Source` 'Internal' and `Type` 'Create', in any padding or casing, that a
     * caller is creating. A missing value counts as the database default.
     */
    private isCallerCreatingInternalRow(): boolean {
        if (this.IsSaved || !this.ActiveUser) return false;
        // These defaults mirror the ISNULL defaults in spCreateRecordChange.
        const source = this.Source ?? 'Internal';
        const type = this.Type ?? 'Create';
        return EntityFieldInfo.NormalizeValueListValue(source) === 'internal'
            && EntityFieldInfo.NormalizeValueListValue(type) === 'create';
    }
}
