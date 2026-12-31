import { Base64DecodedByteLength, ClassFactory, ClassRegistration, DeserializeValidationErrors, Float32VectorToBase64, IsValidBase64, IsMemberOverridden, MJEventType, MJGlobal, NormalizeUUID, OptionalKeyedSpecialization, uuidv4, UUIDsEqual, UserCacheKeySegment, WarningManager, ComputeContentHashAsync, EscapeSQLString } from '@memberjunction/global';
import { GetDataHooks, IsPostRunViewProtectedEntity, PostSaveHook, PreDeleteHook, PreSaveHook } from './dataHooks';
import { EntityLifecyclePolicyEngine } from './entityLifecyclePolicy';
import { DocumentNumberingEngine } from './documentNumberingEngine';
import { CrossEntityPolicyEngine } from './crossEntityPolicyEngine';
import { EntityFieldInfo, EntityInfo, EntityFieldTSType, EntityPermissionType, FieldSecurityError, RecordChange, ValidationErrorInfo, ValidationErrorType, ValidationResult, EntityRelationshipInfo } from './entityInfo';
import { IsDatestampsOnlyReturnMode } from './entityConfiguration';
import { EntitySubtypeResolver } from './entitySubtypeResolver';
import { EntitySubtypeDriverBase } from './entitySubtypeDriver';
import type { IEntitySubtypeDriverConfig } from './JSONType-interfaces/IEntitySubtypeSelectorConfig';
import { CanonicalPrimaryKeyValue } from './util';
import { BaseEngineRegistry } from './baseEngineRegistry';
import { IsPermittedImageFieldValue, IsValidCssColor, TryParseJsonText } from './extendedTypeValue';
import { ComputeContentHashOptions, EntityDeleteOptions, EntitySaveOptions, IEntityDataProvider, IMetadataProvider, IRunQueryProvider, IRunViewProvider, ProviderType, SimpleEmbeddingResult } from './interfaces';
import { Metadata } from './metadata';
import { RunView, type RunViewParams } from '../views/runView';
import { ReadRelatedRecords } from './relatedRecordReader';
import { RecordPassesReadHooks } from './recordReadability';
import { RLSSessionContext } from './rlsSessionIdentity';
import { UserInfo } from './securityInfo';
import { WellKnownUserSource } from './wellKnownUserSource';
import { TransactionGroupBase } from './transactionGroup';
import { LogDebug, LogError, LogStatus, LogStatusEx, LogWarning } from './logging';
import { TelemetryManager } from './telemetryManager';
import { CompositeKey, FieldValueCollection, KeyValuePair } from './compositeKey';
import { ApplyCallerSafeWriteFailure, ReadConstraintViolation, type WriteConstraintViolation } from './constraintViolationMessages';
import { RelatedRecordCollection, RelatedRecordCollectionOptions } from './relatedRecordCollection';
import { COMPANION_PAYLOAD_KEY, EntityCompanion, EntityCompanionDeserializeMode, EntityCompanionPayload } from './entityCompanion';
import { EmbeddedRecord, type EmbeddedRecordOptions } from './embeddedRecord';
import { EntitySavePlan, ExecuteEntitySavePlan } from './entitySavePlan';
import { EntityTransactionScope } from './entityTransactionScope';
import { JSONFieldBinding, JSONFieldRuleSet, JSONFieldSeverity, ValidateJSONFieldValue } from './jsonFieldBinding';
import { BaseRemotableOperation } from './baseRemotableOperation';
import { OmitDeniedFieldKeys, OmitFieldsUnreadableByActiveUser } from './entityValueFieldSecurity';
import {
    SAVE_ENTITY_GRAPH_OPERATION_KEY,
    type SaveEntityGraphInput,
    type SaveEntityGraphOutput,
} from './saveEntityGraphOperation';
import { finalize, firstValueFrom, from, Observable, of, shareReplay, Subject, Subscription, switchMap } from 'rxjs';
import { z } from 'zod';

/**
 * Strips the trailing spaces SQL Server and PostgreSQL pad fixed-width string columns with. Only
 * spaces: tabs and other whitespace are data. A loop rather than `/ +$/`, which backtracks
 * quadratically on a long run of spaces that doesn't end the string.
 */
function trimTrailingSpaces(value: string): string {
    let end = value.length;
    while (end > 0 && value.charCodeAt(end - 1) === 32) {
        end--;
    }
    return end === value.length ? value : value.slice(0, end);
}

/**
 * A field's value and dirty-tracking state, as {@link EntityField.GetState} captures them.
 */
export interface EntityFieldState {
    /** The field's value. */
    Value: unknown;
    /** The value the field is compared with to decide whether it's dirty. */
    OldValue: unknown;
    /** Whether the source the record was hydrated from omitted the field. See {@link EntityField.NotLoaded}. */
    NotLoaded: boolean;
    /** Whether the field has had no set since it was created or re-armed. */
    NeverSet: boolean;
    /** Whether the field was explicitly set after being not-loaded. See {@link EntityField.Dirty}. */
    WrittenAfterNotLoaded?: boolean;
}

/**
 * Represents a field in an instance of the BaseEntity class. This class is used to store the value of the field, dirty state, as well as other run-time information about the field. The class encapsulates the underlying field metadata and exposes some of the more commonly
 * used properties from the entity field metadata.
 *
 * Marked `@OptionalKeyedSpecialization()`: hydration probes the ClassFactory with a
 * `'<Entity>.<Field>'` key for EVERY field so that a per-field subclass CAN be registered, but
 * none ever has been in practice — falling back to `EntityField` itself is the designed common
 * case, not a resolution failure, so the factory must not warn about it.
 */
@OptionalKeyedSpecialization()
export class EntityField {
    /**
     * Static object containing the value ranges for various SQL number types. 
     * This is used to validate the value of the field when it is set or validated.
     */
    public static readonly SQLTypeValueRanges = {
        "int": { min: -2147483648, max: 2147483647 },
        "bigint": { min: -9223372036854775808, max: 9223372036854775807 },
        "smallint": { min: -32768, max: 32767 },
        "tinyint": { min: 0, max: 255 },
        "decimal": { min: -7922816251426433759354395033, max: 79228162514264337593543950335 },
        "numeric": { min: -7922816251426433759354395033, max: 79228162514264337593543950335 },
        "float": { min: -1.7976931348623157e+308, max: 1.7976931348623157e+308 },   
        "real": { min: -3.402823466e+38, max: 3.402823466e+38 },
        "money": { min: -922337203685477.5808, max: 922337203685477.5807 },
    }

    private _entityFieldInfo: EntityFieldInfo;
    private _oldValue: any;
    private _value: any;
    private _neverSet: boolean = true;
    private _notLoaded: boolean = false;
    /**
     * True once the field is explicitly set after being not-loaded: a write onto a value the record
     * never loaded. The field is then dirty whatever it was set to — even null, which equals its
     * cleared old value — so the write reaches the save, and Validate treats it as an existing
     * record's value. Cleared when the old value is reset (load, save) or the field is not-loaded again.
     */
    private _writtenAfterNotLoaded: boolean = false;

    /**
     * True when the source this entity was hydrated from OMITTED this field's key — most
     * commonly because field-level security stripped it before the payload reached us, but
     * equally for any partial hydration. The field's in-memory state (its metadata default,
     * else null) is a construction artifact, not data: the save path skips not-loaded fields
     * entirely (the generated procs' `ISNULL(@p, [Col])` merge then preserves the stored
     * value), {@link Dirty} always reports false for them, and {@link Validate} exempts them
     * from the required/null check.
     *
     * Deliberately DISTINCT from `_NeverSet`, which means "no set since construction," exists
     * to permit the one-time write to ReadOnly fields on load, and is re-armed wholesale by
     * `InnerLoad` — reusing it would conflate defaults with omissions. This flag is set only
     * by the hydration paths (via {@link MarkNotLoaded}) when a source omits the key, is
     * cleared by ANY explicit set (an intentional blind write to a read-denied field is a
     * legitimate write-only update and must save). On a new record it marks only the fields the
     * record's user may not read; every other field legitimately holds its metadata default for
     * INSERT.
     */
    public get NotLoaded(): boolean {
        return this._notLoaded;
    }

    /**
     * Framework-internal: hydration paths call this for each field whose key the hydration
     * source omitted. Application code should never need it — an explicit {@link Value} set
     * clears the flag.
     */
    public MarkNotLoaded(): void {
        this._notLoaded = true;
        this._writtenAfterNotLoaded = false;
    }

    /**
     * Framework-internal, for the hydration paths: the source omitted this field, so it is
     * not-loaded AND holds nothing. Unlike {@link MarkNotLoaded}, which only flags the field and keeps
     * its in-memory value, this drops a default or a previous record's value that would otherwise
     * read back through Get() as if it had been loaded.
     */
    public ClearAsNotLoaded(): void {
        this._value = null;
        this._oldValue = null;
        this.MarkNotLoaded();
    }

    private _createSuppressed: boolean = false;

    /**
     * True when field-level security bars this user from supplying the field's value on INSERT,
     * so the save path must omit it and let the column take its database default.
     *
     * Deliberately DISTINCT from {@link NotLoaded}, even though both end in "leave this
     * parameter out of the SP call". `NotLoaded` means "the hydration source omitted this key"
     * and carries consequences this must not: it suppresses the `_Clear` companion, exempts the
     * field from required/null validation, and forces {@link Dirty} to false. A create-suppressed
     * field, by contrast, holds a perfectly real value the user typed — it is simply not one they
     * are permitted to supply. Conflating them would silently disarm validation on fields a user
     * IS allowed to create.
     *
     * Set per-save by the create-path gate and cleared at the start of every save, because the
     * answer depends on the acting user and the same entity object can be saved by different
     * users over its lifetime.
     */
    public get CreateSuppressed(): boolean {
        return this._createSuppressed;
    }

    /** Framework-internal: set by the save path's field-security create gate. */
    public SetCreateSuppressed(suppressed: boolean): void {
        this._createSuppressed = suppressed;
    }

    /**
     * Framework-internal: resets all mutable field state in place to match a freshly constructed
     * `EntityField` instance without allocating a new object or invalidating `BaseEntity` field maps.
     */
    public ResetForInPlaceHydration(): void {
        this._oldValue = null;
        this._value = null;
        this._neverSet = true;
        this._notLoaded = false;
        this._writtenAfterNotLoaded = false;
        this._createSuppressed = false;
    }

    get Name(): string {
        return this._entityFieldInfo.Name;
    }

    get FieldType(): EntityFieldTSType {
        return this._entityFieldInfo.TSType
    }

    get SQLType(): string {
        return this._entityFieldInfo.Type;
    }

    get IsPrimaryKey(): boolean {
        return this._entityFieldInfo.IsPrimaryKey;
    }

    get NeedsQuotes(): boolean {
        return this._entityFieldInfo.NeedsQuotes;
    }

    /**
     * Removes spaces from the field name and returns the result.
     */
    get CodeName(): string {
        return this._entityFieldInfo.CodeName;
    }

    get IsUnique(): boolean {
        return this._entityFieldInfo.IsUnique;
    }

    /**
     * Returns the current value of the field.
     *
     * NOTE: This is a framework-internal accessor. It deliberately does NOT assert the field's
     * active status (deprecated/disabled) — that assertion lives one layer up, at
     * BaseEntity.Get/Set/SetMany, which are the entry points genuine code (and the generated
     * strongly-typed accessors) flow through. Internal machinery (Dirty checks, validation,
     * serialization, hydration, SQL build) reads this directly and must stay assertion-free.
     */
    get Value(): any {
        return this._value;
    }

    get ReadOnly(): boolean {
        return this._entityFieldInfo.ReadOnly;
    }

    get EntityFieldInfo(): EntityFieldInfo {
        return this._entityFieldInfo;
    }

    /**
     * Returns true if the field is a uniqueidentifier in the database.
     */
    get IsUniqueIdentifier(): boolean {
        return this._entityFieldInfo.IsUniqueIdentifier;
    }

    /**
     * Returns true if the field has a default value set
     */
    get HasDefaultValue(): boolean {
        return this._entityFieldInfo.HasDefaultValue;
    }

    /**
     * Sets the value of the field.
     *
     * - A read-only field accepts ONE set after construction or {@link ResetNeverSetFlag} (how a
     *   load populates it); later sets are ignored.
     * - Dirty state is not stored here: {@link Dirty} compares the value with {@link OldValue} when
     *   it is read. A set during record setup (the first set of a never-set field) also becomes
     *   the old value, so it is not dirty.
     * - A set onto a {@link NotLoaded} field clears that flag and is always dirty, whatever the
     *   value, even one equal to the field's construction state. The write therefore reaches the
     *   save and its update-permission check.
     * - No field-level security or active-status check happens here. Those live at
     *   `BaseEntity.Get`/`Set` and at the save; this accessor is framework-internal.
     */
    set Value(value: any) {
        // No active-status assertion here — see the Value getter note. Deprecation/disabled checks
        // are enforced at BaseEntity.Get/Set/SetMany, not at this low-level accessor.
        if (
              !this.ReadOnly ||
              this._neverSet  /* Allow one time set of any field because BaseEntity Object passes in ReadOnly fields when we load,
                                 after that load for a given INSTANCE of an EntityField object we never set a ReadOnly Field*/
            ) {
            // Strip trailing space-padding on fixed-width string columns
            // (`nchar`/`char`/`bpchar`). SQL Server / PG right-pad these
            // up to the declared length on storage and return that padding
            // in result sets, which would otherwise surface through Get()
            // and falsely dirty-flag every record where the application
            // value is the logical (un-padded) form. See
            // `EntityFieldInfo.FixedWidthColumn` for the source of truth.
            if (typeof value === 'string' && this._entityFieldInfo.FixedWidthColumn) {
                value = trimTrailingSpaces(value);
            }
            this._value = value;
            // Any explicit set means the field now holds REAL data — including a blind write to
            // a read-denied field (the write-only case), which must flow to the save. Captured
            // BEFORE clearing so the OldValue branch below can see it: a set onto a not-loaded
            // field is an EDIT (must become dirty and reach the save), never the "initial value
            // set" of record setup — the record's setup moment was the hydration that omitted
            // this field.
            const wasNotLoaded = this._notLoaded;
            this._notLoaded = false;
            if (wasNotLoaded) {
                this._writtenAfterNotLoaded = true;
            }

            // in the below, we set the OldValue, but only if (a) we have never set the value before, or (b) the value or the old value is not null - which means that we are in a record setup scenario
            if (this._neverSet && !wasNotLoaded &&
                (value !== null || this._oldValue !== null)) {
                // initial value set
                this._oldValue = value;
            }

            this._neverSet = false;
        }
    }

    /**
     * Resets the NeverSet flag - this is generally an internal method but is available when working with read only fields (mainly primary key fields) to allow them 
     * to be set/changed once after the object is created. This is useful for scenarios where you want to set a read only field
     * after the object is created, but only once. This is typically used in the BaseEntity class when loading an entity from an array of values or the DB and reusing an existing object.
     */
    public ResetNeverSetFlag() {
        this._neverSet = true;
    }

    /**
     * True when the field has had no explicit write since construction or since {@link ResetNeverSetFlag}.
     */
    public get NeverSet(): boolean {
        return this._neverSet;
    }

    /**
     * Returns true if the field is dirty, false otherwise. A field is considered dirty if the value is different from the old value. If the field is read only, it is never dirty.
     * A {@link NotLoaded} field is never dirty either — its in-memory state is a construction
     * artifact, not data, and nothing that was never loaded can have been changed.
     */
    get Dirty(): boolean {
        if (this.ReadOnly || this._notLoaded)
            return false
        else if (this._writtenAfterNotLoaded)
            return true // a write onto a value the record never loaded must reach the save, even null
        else {
            const oldNull = this._oldValue === null || this.OldValue === undefined || Number.isNaN(this.OldValue); // check for NaN because sometimes we have old values that are NaN and we need to account for that
            const curNull = this.Value === null || this.Value === undefined || Number.isNaN(this.Value);
            if (oldNull && curNull)
                return false; // BOTH are null or undefined, not dirty
            else {
                let oldCompare = this._oldValue;
                let newCompare = this.Value;

                if (this._oldValue instanceof Date) {
                    // sometimes we have old values that are date objects, convert to UTC timestamp for comparison
                    oldCompare = this._oldValue.getTime();
                }
                if (this.Value instanceof Date) {
                    // and sometimes the new values are date objects, convert to UTC timestamp for comparison
                    newCompare = this.Value.getTime();
                }

                const tsType = this._entityFieldInfo.TSType;

                // Special handling for bit/Boolean types - treat truthy values as equivalent,
                // while keeping null/undefined/NaN distinct from false
                if (tsType === EntityFieldTSType.Boolean) {
                    if (oldNull || curNull) {
                        return true;
                    }
                    // Convert both values to boolean for comparison
                    const oldBool = this.convertToBoolean(oldCompare);
                    const newBool = this.convertToBoolean(newCompare);
                    return oldBool !== newBool;
                }

                // Special handling for numeric types - treat numeric strings that convert to same value as equivalent
                if (tsType === EntityFieldTSType.Number) {
                    const oldNum = this.convertToNumber(oldCompare);
                    const newNum = this.convertToNumber(newCompare);
                    
                    // Handle NaN cases - if both are NaN, they're equivalent
                    if (isNaN(oldNum) && isNaN(newNum)) {
                        return false;
                    }
                    // If only one is NaN, they're different
                    if (isNaN(oldNum) || isNaN(newNum)) {
                        return true;
                    }
                    
                    return oldNum !== newNum;
                }

                // for string types where the comparisons are not both strings
                if (tsType === EntityFieldTSType.String) {
                    if (typeof oldCompare === 'object') {
                        // need to convert the object to a string for comparison
                        oldCompare = JSON.stringify(oldCompare);
                    }
                    if (typeof newCompare === 'object') {
                        // need to convert the object to a string for comparison
                        newCompare = JSON.stringify(newCompare);
                    }
                }

                return oldCompare !== newCompare;
            }
        }
    }

    /**
     * Helper method to convert a value to boolean for comparison purposes.
     * Treats truthy values as true regardless of data type.
     */
    private convertToBoolean(value: any): boolean {
        if (value === null || value === undefined) {
            return false;
        }
        if (typeof value === 'boolean') {
            return value;
        }
        if (typeof value === 'number') {
            return value !== 0;
        }
        if (typeof value === 'string') {
            const normalized = value.trim().toLowerCase();
            return normalized === 'true' || normalized === '1';
        }
        // For any other type, use JavaScript's truthiness
        return !!value;
    }

    /**
     * Helper method to check if a SQL type is numeric.
     */
    private isNumericType(sqlType: string): boolean {
        if (!sqlType) return false;
        const normalizedType = sqlType.toLowerCase().trim();
        return ['int', 'smallint', 'bigint', 'tinyint', 'money', 'decimal', 'numeric', 'float', 'real'].includes(normalizedType) ||
               normalizedType.startsWith('decimal(') || 
               normalizedType.startsWith('numeric(');
    }

    /**
     * Helper method to convert a value to number for comparison purposes.
     */
    private convertToNumber(value: any): number {
        if (value === null || value === undefined) {
            return NaN;
        }
        if (typeof value === 'number') {
            return value;
        }
        if (typeof value === 'string') {
            const trimmed = value.trim();
            if (trimmed === '') {
                return NaN;
            }
            return Number(trimmed);
        }
        if (typeof value === 'boolean') {
            return value ? 1 : 0;
        }
        // For any other type, attempt conversion
        return Number(value);
    }

    /**
     * Convenience method to format the value of the field. This method calls the static method on EntityFieldInfo to do the actual formatting.
     * @param decimals
     * @param currency
     * @returns
     */
    public FormatValue(decimals: number = 2, currency: string = 'USD') {
        return this.EntityFieldInfo.FormatValue(this.Value, decimals, currency);
    }

    /**
     * Validates the current value of the field. If the field is read only, or if the field is marked to skip validation, nothing happens.
     * If the field is not read only, and the field is not marked to skip validation, the value is checked against the validation rules defined in the metadata for the field.
     * @returns
     */
    public Validate(): ValidationResult {
        const ef = this._entityFieldInfo;
        const result = new ValidationResult();
        result.Success = true; // assume success
        // NOTE: Validation reads this.Value to apply metadata rules — a framework-internal read, not
        // user use of the field. EntityField.Value no longer asserts active status (that moved to
        // BaseEntity.Get/Set/SetMany), so validating a record containing a deprecated/disabled field
        // no longer false-warns or throws here.
        if (!ef.ReadOnly && !ef.SkipValidation) {
            // only do validation on updatable fields and skip the special case fields defined inside the SkipValidation property (like ID/CreatedAt/UpdatedAt)
            // NotLoaded exemption: a field the hydration source omitted holds null/default by
            // construction and is SKIPPED by the save SQL, so the stored value is untouched —
            // failing the required check here would make every partially hydrated record
            // unsaveable for unrelated edits (the exact NOT-NULL breakage mode the not-loaded
            // design exists to remove). Length/type checks below still apply to whatever the
            // constructor state is; only the required/null check is meaningless for it.
            if (!ef.AllowsNull && !this._notLoaded && (this.Value === null || this.Value === undefined)) {
                // make sure this isn't a field that has a default value and we are inside a new record
                if (ef.DefaultValue === null || ef.DefaultValue === undefined || ef.DefaultValue.trim().length === 0) {
                    // we have no default value, so this is an error
                    result.Success = false;
                    result.Errors.push(new ValidationErrorInfo(ef.Name, `${ef.DisplayNameOrName} cannot be null`, null));
                }
                else {
                    // we do have a default value, but our current value is null. If we are in an EXISTING record, this is an error, check the OldValue to determine this
                    if ((this._oldValue !== null && this._oldValue !== undefined) || this._writtenAfterNotLoaded) {
                        result.Success = false;
                        result.Errors.push(new ValidationErrorInfo(ef.Name, `${ef.DisplayNameOrName} cannot be null`, null));
                    }
                }
            }
            if (ef.IsUniqueIdentifier && typeof this.Value === 'string' && this.Value.trim().length === 0) {
                result.Success = false;
                result.Errors.push(new ValidationErrorInfo(ef.Name, `${ef.DisplayNameOrName} cannot be an empty string; provide a valid UUID or null`, this.Value));
            }
            if (ef.TSType == EntityFieldTSType.String && ef.MaxLength > 0 && this.Value && this.Value.length > ef.MaxLength) {
                result.Success = false;
                result.Errors.push(new ValidationErrorInfo(ef.Name, `${ef.DisplayNameOrName} cannot be longer than ${ef.MaxLength} characters. Current value is ${this.Value.length} characters`, this.Value));
            }
            if (ef.IsBinaryFieldType && this.Value !== null && this.Value !== undefined) {
                this.validateBinaryValue(ef, result);
            }
            if (ef.TSType == EntityFieldTSType.Date && (this.Value !== null && this.Value !== undefined && !(this.Value instanceof Date)) ) {
                // invalid non-null date, but that is okay if we are a new record and we have a default value
                result.Success = false;
                result.Errors.push(new ValidationErrorInfo(ef.Name, `${this.Value} is not a valid date for ${ef.DisplayNameOrName}`, this.Value));
            }
            // add validation to ensure a number value is within range based on the
            // underlying SQL type
            if (ef.TSType === 'number') {
                const typeLookup = EntityField.SQLTypeValueRanges[ef.Type.toLowerCase()];
                if (typeLookup) {
                    if (this.Value < typeLookup.min || this.Value > typeLookup.max) {
                        result.Success = false;
                        result.Errors.push(new ValidationErrorInfo(ef.Name, `${ef.DisplayNameOrName} is ${ef.SQLFullType} in the database and must be a valid number between ${-typeLookup.min} and ${typeLookup.max}. Current value is ${this.Value}`, this.Value));
                    }
                }
            }

            // Value-list validation (MJ issue #3969): a field whose ValueListType is `List` carries an
            // EXHAUSTIVE set of legal values in metadata, and for an `IN (...)` CHECK constraint that
            // list is the only runtime representation CodeGen produces — so without this rung an
            // out-of-list value reached the database as a raw constraint violation attributed to no
            // field, on every path that is not a form. Which modes and value types the rule applies
            // to, how values are compared, and why, all live in
            // EntityFieldInfo.ValueIsPermittedByValueList: the normalized set of legal values is
            // derived from immutable metadata SHARED by every EntityField instance of this field, so
            // it is built once per field rather than rebuilt on every record's validation.
            if (!ef.ValueIsPermittedByValueList(this.Value)) {
                result.Success = false;
                const nullNote: string = ef.AllowsNull ? ' (or null)' : '';
                result.Errors.push(new ValidationErrorInfo(ef.Name, `${ef.DisplayNameOrName} must be one of: ${ef.ValueListValuesForDisplay}${nullNote}. Current value is '${this.Value}'`, this.Value));
            }

            // ExtendedType semantic checks (Image / Color / JSON). Empty values are handled by
            // the AllowsNull rung above — only non-empty strings are inspected here.
            if (ef.TSType === EntityFieldTSType.String && this.Value != null && this.Value !== '') {
                const text = String(this.Value);
                switch (ef.ExtendedType) {
                    case 'JSON': {
                        const parsed = TryParseJsonText(text);
                        if (parsed.ok === false) {
                            result.Success = false;
                            result.Errors.push(new ValidationErrorInfo(ef.Name, `${ef.DisplayNameOrName} must be valid JSON. ${parsed.message}`, this.Value));
                        }
                        break;
                    }
                    case 'Color': {
                        if (!IsValidCssColor(text)) {
                            result.Success = false;
                            result.Errors.push(new ValidationErrorInfo(ef.Name, `${ef.DisplayNameOrName} must be a CSS color (hex, rgb, or hsl)`, this.Value));
                        }
                        break;
                    }
                    case 'Image': {
                        if (!IsPermittedImageFieldValue(text)) {
                            result.Success = false;
                            result.Errors.push(new ValidationErrorInfo(ef.Name, `${ef.DisplayNameOrName} must be an image URL or inline image (data URI / base64)`, this.Value));
                        }
                        break;
                    }
                }
            }
        }

        return result;
    }


    /**
     * Validates a non-null binary field value. A binary field (`varbinary` / `bytea`) holds a base64
     * string in a `BaseEntity`, and the database providers decode it when the record is saved, so a
     * value that is not base64 — a data URI, raw text, a byte array — would fail the save with a
     * database error that names no field. Catching it here reports it against the field instead.
     * A fixed-size column (`varbinary(n)` / `binary(n)`) also has its decoded byte length checked.
     */
    private validateBinaryValue(ef: EntityFieldInfo, result: ValidationResult): void {
        const value: unknown = this.Value;
        if (typeof value !== 'string' || !IsValidBase64(value)) {
            result.Success = false;
            result.Errors.push(new ValidationErrorInfo(ef.Name, `${ef.DisplayNameOrName} is a binary field; its value must be a base64-encoded string`, this.Value));
            return;
        }
        const byteLength = Base64DecodedByteLength(value);
        if (ef.MaxByteLength > 0 && byteLength > ef.MaxByteLength) {
            result.Success = false;
            result.Errors.push(new ValidationErrorInfo(ef.Name, `${ef.DisplayNameOrName} cannot be longer than ${ef.MaxByteLength} bytes. Current value is ${byteLength} bytes`, this.Value));
        }
    }

    constructor(fieldInfo: EntityFieldInfo, Value?: unknown, skipDefaultValue: boolean = false) {
        // NOTE: constructing an EntityField for a deprecated/disabled field is always allowed — the
        // column is physically part of the entity and the instance must exist. Active-status is
        // asserted only when code accesses the field by name via BaseEntity.Get/Set/SetMany, never
        // here and never in the EntityField.Value accessor.
        this._entityFieldInfo = fieldInfo;
        if (Value) {
            this.Value = Value;
        }
        else if (!skipDefaultValue && fieldInfo.DefaultValue) {
            const parsed = typeof fieldInfo.GetParsedDefaultValue === 'function'
                ? fieldInfo.GetParsedDefaultValue()
                : EntityFieldInfo.ParseDefaultValue(fieldInfo);
            if (parsed.isCurrentDateFunction) {
                this.Value = new Date();
            } else if (parsed.hasValue) {
                this.Value = parsed.value instanceof Date ? new Date(parsed.value.getTime()) : parsed.value;
            }
            this._neverSet = true; // set this back to true because we are setting the default value and we want to be able to set this ONCE from BaseEntity when we load
        }
        else {
            this._value = null; // we need to set the value to null instead of being undefined as the value is defined, it is NULL
            this._oldValue = null;
            this._neverSet = true; // set this back to true because we are setting the value to null;
        }
    }

    /**
     * This method will set the internal Old Value which is used to track dirty state, to the current value of the field. This effectively resets the dirty state of the field to false. Use this method sparingly.
     *
     * It also clears the written-after-not-loaded flag: the current value becomes the field's
     * loaded baseline. The hydration paths rely on that (a reload that supplies the field must not
     * leave it dirty), so code outside hydration must not call this to "accept" a write onto a
     * not-loaded field, or the write would be saved without being seen as a change.
     */
    public ResetOldValue() {
        this._oldValue = this.Value;
        this._writtenAfterNotLoaded = false;
    }

    /**
     * Framework-internal, for {@link BaseEntity.Revert}: puts the field back to its last loaded or
     * saved state. A not-loaded field has nothing to revert and stays not-loaded; a field written
     * after being not-loaded goes back to not-loaded, so the revert neither turns an unloaded field
     * into "loaded" data a later update would write, nor leaves the write's dirty flag behind.
     */
    public RevertToOldValue(): void {
        if (this._notLoaded) {
            return;
        }
        if (this._writtenAfterNotLoaded) {
            this.ClearAsNotLoaded();
            return;
        }
        this.Value = this.OldValue;
    }

    /**
     * Restores the dirty-tracking baseline to a previously captured value and optionally
     * preserves the written-after-not-loaded flag when the captured baseline was unloaded.
     */
    public RestoreOldValue(value: unknown, writtenAfterNotLoaded?: boolean): void {
        this._oldValue = value;
        if (writtenAfterNotLoaded !== undefined) {
            this._writtenAfterNotLoaded = writtenAfterNotLoaded;
        }
    }

    /**
     * Framework-internal: the field's value and dirty-tracking state, so a unit of work that rolls
     * back can put them back with {@link RestoreState}.
     */
    public GetState(): EntityFieldState {
        return {
            Value: this._value,
            OldValue: this._oldValue,
            NotLoaded: this._notLoaded,
            NeverSet: this._neverSet,
            WrittenAfterNotLoaded: this._writtenAfterNotLoaded,
        };
    }

    /**
     * Framework-internal: puts back a state {@link GetState} captured. It writes the state as it was,
     * so the read-only and first-set rules of the {@link Value} setter don't apply.
     */
    public RestoreState(state: EntityFieldState): void {
        this._value = state.Value;
        this._oldValue = state.OldValue;
        this._notLoaded = state.NotLoaded;
        this._neverSet = state.NeverSet;
        this._writtenAfterNotLoaded = state.WrittenAfterNotLoaded ?? false;
    }

    /**
     * @deprecated No-op as of the active-status relocation. Active-status (deprecated/disabled)
     * assertions are now enforced at BaseEntity.Get/Set/SetMany — the entry points genuine code uses —
     * rather than on this low-level EntityField.Value accessor. There is therefore nothing to toggle
     * at the field level. The getter always returns `false` and the setter is ignored; both remain
     * only so existing callers that wrapped value reads in a save/disable/restore pattern (e.g. the
     * provider SQL-build paths) continue to compile and behave correctly.
     */
    public get ActiveStatusAssertions(): boolean {
        return false;
    }
    public set ActiveStatusAssertions(_value: boolean) {
        // intentionally a no-op — see deprecation note above
    }

    /**
     * Returns the old value of the field. This is the value that was set when the field was last loaded from the database.
     */
    public get OldValue(): any {
        return this._oldValue;
    }
}

/**
 * Context describing a restore operation in progress on a BaseEntity.
 *
 * When set on an entity instance via {@link BaseEntity.SetRestoreContext}
 * prior to calling Save(), the data provider will write the resulting
 * RecordChange row with `Source='Restore'` and the lineage columns
 * populated, producing an auditable chain back to the historical change
 * that was restored.
 */
export interface RestoreContext {
    /**
     * ID of the historical RecordChange row whose state is being restored.
     * Persisted to RecordChange.RestoredFromID on the new change row.
     */
    SourceChangeID: string;

    /**
     * Optional user-entered explanation for the restore. Persisted to
     * RecordChange.RestoreReason. NULL when the user did not enter one.
     */
    Reason: string | null;
}

/**
 * Context describing an in-progress clone operation on a BaseEntity.
 *
 * When set on an entity instance via {@link BaseEntity.SetCloneContext}
 * prior to calling Save(), the data provider will write the resulting
 * RecordChange row with `Source='Clone'` and the structured JSON
 * `ChangeContext` column populated.
 *
 * @see plans/record-cloning/README.md §10.3
 */
export interface CloneContext {
    /** ID of the RecordCloneLog row coordinating this clone operation. */
    CloneLogID: string;
    /** Entity name of the record being cloned. */
    SourceEntityName: string;
    /** Compact URL segment of the source key (bare value for single-column keys). */
    SourceRecordID: string;
    /** Entity name of the root record of the clone graph. */
    RootEntityName: string;
    /** Source key of the root record. */
    RootSourceRecordID: string;
    /** Target key of the root record after insertion. */
    RootTargetRecordID: string;
    /** Depth within the record graph (0 for root). */
    Depth: number;
    /** Relationship route traversed to reach this record. */
    Route: 'RootSave' | 'Collection' | 'Embedded' | 'IsAChain' | 'Sidecar';
    /** Kinds and field names only. Values are already in FullRecordJSON. */
    FieldChangeSummary: Array<{ Kind: string; Fields: string[] }>;
    /** Optional explanation entered at clone time. */
    Reason?: string | null;
}

/**
 * The `ChangeContext` JSON a clone writes on its Record Change rows (`IRecordChangeContext`,
 * Kind 'Clone'). The one serializer every provider path uses, so the shape can't drift.
 */
export function SerializeCloneChangeContext(context: CloneContext): string {
    return JSON.stringify({ Version: 1, Kind: 'Clone', Clone: context });
}

/**
 * Context captured when an entity is saved or deleted by MJ Peer Sync.
 *
 * When set on an entity instance via {@link BaseEntity.SetSyncContext}, the subsequent
 * `Save()` or `Delete()` call records `Source = 'Sync'`, populates `IntegrationID`
 * (when provided), and writes structured `ChangeContext` JSON provenance (`IRecordChangeContext`,
 * Kind `'Sync'`) on the resulting RecordChange row.
 */
export interface SyncContext {
    /** `MJ_DEPLOYMENT_ID` of the origin deployment where the change originated. */
    OriginDeploymentID: string;
    /** Deterministic pairing ID between the local and peer deployments. */
    PairingID: string;
    /** `MJ: Company Integration Runs` ID that applied this sync change. */
    RunID: string;
    /** `MJ: Record Changes` IDs from the origin deployment that coalesced into this write. */
    OriginChangeIDs: string[];
    /** Email address of the user who authored the latest change on the origin deployment (optional for service accounts). */
    OriginUserEmail?: string;
    /** Optional `MJ: Integrations` ID to record on `RecordChange.IntegrationID`. */
    IntegrationID?: string | null;
}

/**
 * The `ChangeContext` JSON a peer sync operation writes on its Record Change rows
 * (`IRecordChangeContext`, Kind 'Sync'). The one serializer every provider path uses,
 * so the shape can't drift.
 */
export function SerializeSyncChangeContext(context: SyncContext): string {
    return JSON.stringify({
        Version: 1,
        Kind: 'Sync',
        Sync: {
            OriginDeploymentID: context.OriginDeploymentID,
            PairingID: context.PairingID,
            RunID: context.RunID,
            OriginChangeIDs: [...context.OriginChangeIDs],
            ...(context.OriginUserEmail ? { OriginUserEmail: context.OriginUserEmail } : {}),
        },
    });
}

/**
 * Discriminator for the `Source` column of a RecordChange row.
 *
 * - `Internal`: produced by an ordinary BaseEntity Save() / Delete() call
 * - `External`: synthesized by an external-change-detection scanner
 *   (records the platform discovers via direct SQL changes)
 * - `Restore`: produced by a user-initiated restore — paired with
 *   `RestoredFromID` and optional `RestoreReason` lineage columns
 * - `Clone`: produced by a record clone operation — paired with
 *   structured `ChangeContext` JSON provenance
 * - `Sync`: produced by MJ Peer Sync — paired with structured
 *   `ChangeContext` JSON provenance and optional `IntegrationID`
 */
export type RecordChangeSource = 'Internal' | 'External' | 'Restore' | 'Clone' | 'Sync';

/**
 * Dialect-agnostic payload for a RecordChange row.
 *
 * Built by `DatabaseProviderBase.BuildRecordChangePayload` from an
 * entity's old/new data plus an optional restore context. Concrete
 * providers consume the payload to render their dialect-specific SQL —
 * SQL Server emits `EXEC spCreateRecordChange_Internal @...`, PostgreSQL
 * emits a parameterized `INSERT INTO "RecordChange"` statement.
 *
 * Hoisting this shape into the base class means the diff/JSON/description
 * assembly happens in exactly one place across providers, and adding new
 * RecordChange columns in the future requires updating one method instead
 * of every provider's render path.
 */
export interface RecordChangePayload {
    /** EntityInfo.ID of the entity the change belongs to. */
    entityID: string;
    /**
     * Composite-key serialized RecordID. May be empty when the caller
     * intends to resolve it lazily from a SQL expression (e.g., PG's
     * inline CTE save path uses the post-INSERT primary key).
     */
    recordID: string;
    /** Acting user's UserInfo.ID. */
    userID: string;
    /** Change type — `Create`, `Update`, or `Delete`. */
    type: 'Create' | 'Update' | 'Delete';
    /** Source discriminator. See {@link RecordChangeSource}. */
    source: RecordChangeSource;
    /**
     * JSON-serialized field-level diff. Empty string for `Create` and
     * `Delete` (those rows are fully described by `fullRecordJSON`).
     */
    changesJSON: string;
    /**
     * Human-readable summary of the change ("Description set to ...",
     * "Status changed from X to Y", "Record Created", etc.).
     */
    changesDescription: string;
    /**
     * Complete snapshot of the record's post-change state (or pre-delete
     * state for deletes), JSON-encoded with quotes pre-escaped.
     */
    fullRecordJSON: string;
    /**
     * When `source === 'Restore'`, points at the historical RecordChange
     * row whose state was restored. Persisted to
     * `RecordChange.RestoredFromID`. Null otherwise.
     */
    restoredFromID: string | null;
    /**
     * When `source === 'Restore'`, the optional user-entered reason.
     * Persisted to `RecordChange.RestoreReason`. Null when the user did
     * not enter one.
     */
    restoreReason: string | null;
    /**
     * When `source === 'Clone'` or `source === 'Sync'`, serialized JSON bag carrying
     * structured provenance (shape = `IRecordChangeContext`). Null otherwise.
     */
    changeContext: string | null;
    /**
     * When `source === 'Sync'` and `SyncContext.IntegrationID` is supplied,
     * persisted to `RecordChange.IntegrationID`. Null otherwise.
     */
    integrationID?: string | null;
}

export class DataObjectRelatedEntityParam {
    relatedEntityName: string  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    filter?: string  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
    maxRecords?: number  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
}

export class DataObjectParams {
    oldValues: boolean;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    omitNullValues: boolean;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    omitEmptyStrings: boolean;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    excludeFields: string[];  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    includeRelatedEntityData: boolean;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    relatedEntityList: DataObjectRelatedEntityParam[];  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply

    constructor(
        oldValues: boolean = false,
        omitNullValues: boolean = false,
        omitEmptyStrings: boolean = false,
        excludeFields: string[] = [],
        includeRelatedEntityData: boolean = false,
        relatedEntityList: DataObjectRelatedEntityParam[] = []
    ) {
        this.oldValues = oldValues;
        this.omitNullValues = omitNullValues;
        this.omitEmptyStrings = omitEmptyStrings;
        this.excludeFields = excludeFields;
        this.includeRelatedEntityData = includeRelatedEntityData;
        this.relatedEntityList = relatedEntityList;
    }
}

export class BaseEntityAIActionParams {
    name: string  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    actionId: string  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    modelId: string  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    systemPrompt: string  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    userMessage: string  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    result: any  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
}

/**
 * Used for storing the result of a Save or Delete or other transactional operation within a BaseEntity
 */
export class BaseEntityResult {
    /**
     * True if successful, false otherwise
     */
    Success: boolean;
    /**
     * The type of operation that was performed
     */
    Type: 'create' | 'update' | 'delete';
    /**
     * A message for an end user
     */
    Message: string;
    /**
     * Optional, a structured error object with additional information
     */
    Error?: any;

    /**
     * Optional, a list of structured error objects with additional information
     */
    Errors?: any[];
    /**
     * Set by a producer whose `Message` ALREADY renders every entry of `Errors`, so that
     * {@link CompleteMessage} does not say the same thing twice.
     *
     * Two kinds of producer build `Message` out of `Errors`: the client-side providers, which copy
     * the SERVER's `CompleteMessage` (= its errors, joined) into `Message` and then rehydrate the same
     * entries into `Errors` so a form can paint the fields; and the IS-A parent-failure paths, which
     * write "Failed to save parent entity … : <errors joined>". Without this flag every one of them
     * read twice in `CompleteMessage`. A substring dedupe was tried and reverted (it is lossy in ways
     * a reader cannot detect — see `CompleteMessage`); a producer stating the fact is exact.
     *
     * Only honoured when `Message` actually has text: a producer that set the flag and left `Message`
     * empty is contradicting itself, and the errors are still rendered rather than lost.
     */
    MessageIncludesErrors: boolean = false;
    /**
     * A copy of the values of the entity object BEFORE the operation was performed
     */
    OriginalValues: {FieldName: string, Value: any}[] = [];
    /**
     * A copy of the values of the entity object AFTER the operation was performed
     */
    NewValues: {FieldName: string, Value: any}[] = [];

    /**
     * Timestamp when the operation started
     */
    StartedAt: Date;
    /**
     * Timestamp when the operation ended
     */
    EndedAt: Date;

    /**
     * Populated when a server-side UPDATE fails (or records a conflict) due to a field-level
     * concurrency conflict detected under a row lock.
     */
    ConcurrencyConflict?: {
        ConflictingFields: string[];
    };

    /**
     * Set when a save or delete failed because it broke a unique-key or foreign-key constraint; null
     * or absent otherwise. `Message` says the same thing in words for a person; code that reacts to
     * the violation (a concurrent insert of the same key, a delete blocked by references) checks this
     * instead, through `IsUniqueViolation()` / `IsConstraintViolation()`. It carries no constraint
     * name, value or SQL, and it travels with the result to a client: in a transaction group's
     * serialized result and, for a single save or delete, in the GraphQL error's extensions.
     */
    ConstraintViolation?: WriteConstraintViolation | null;

    /**
     * True when the database refused a save or delete on security grounds (a row-level security
     * policy, or a permission its login does not hold); false or absent otherwise. Repeating the
     * write gets the same refusal, so code that retries checks this through `IsAccessDenied()`
     * rather than reading `Message`. Set on the server that ran the statement; not sent to clients.
     *
     * Only the DATABASE's refusal sets it: a save or delete that MJ's own entity permissions refuse
     * leaves it false. So does every item of a failed transaction group, the refused one included,
     * because the group's error does not say which item it belongs to.
     */
    AccessDenied?: boolean;

    /**
     * True when a create ran without a database error but the new row did not come back, for example
     * because a row-level security policy hides it from this login. The row may be stored, so a caller
     * that repeats the create can store it twice. Set on the server that ran the statement; not sent to
     * clients, and not set for an item of a transaction group.
     *
     * A create inside a transaction that is then rolled back is not stored, whatever this says. An IS-A
     * chain is saved in one, so a parent's or child's value is not copied to the entity that was saved.
     */
    CreatedRowNotReturned?: boolean;

    constructor(success?: boolean, message?: string, type? : 'create' | 'update' | 'delete') {
        this.Success = success === undefined ? false : success;
        this.Type = type === undefined ? 'create' : type;
        this.Message = message === undefined ? '' : message;
        this.Error = null;
        this.Errors = [];
        this.StartedAt = new Date();
        this.EndedAt = new Date();
    }

    /**
     * Renders ONE entry of the {@link Errors} array as human-readable text.
     *
     * `Errors` is typed `any[]`, and two shapes land in it from different places:
     *
     *  - **`ValidationErrorInfo`** — carries **`Message`** (capital M), plus `Source`, `Value` and
     *    `Type`. This is what `_InnerSave` puts there when validation refuses a save: it throws the
     *    `ValidationResult`, and the catch block assigns `newResult.Errors = e.Errors`.
     *  - **`Error`** (and anything error-like) — carries lowercase **`message`**.
     *
     * This used to read `err.message` ONLY, so every `ValidationErrorInfo` fell through to
     * `JSON.stringify(err)`. That is not a cosmetic difference: `CompleteMessage` is the string the
     * server hands the client on a failed save — every write-refusal throw in `ResolverBase`
     * (`CreateRecord`/`UpdateRecord`/`DeleteRecord`) puts it in the `GraphQLError`, and
     * `SaveEntityGraphOperation` puts it in `ErrorMessage` — so the whole point of writing a careful,
     * field-named refusal in a subclass's `ValidateAsync()` was defeated at the last step, and the
     * user saw
     * `{"Source":"ParentContractID","Message":"…","Value":null,"Type":"Failure"}` in a toast.
     *
     * Nothing catches this at compile time because `Errors` is `any[]`; nothing catches it at runtime
     * because `JSON.stringify` always succeeds. It is only visible by reading the message a user got.
     *
     * The parameter is `unknown` rather than `any` — per `.claude/rules/typescript-style.md` — because
     * not knowing the shape is the whole reason this helper exists, and `unknown` forces the narrowing
     * that makes each shape's handling explicit. Callers pass `any` (the `Errors` array and the `Error`
     * property are both legacy `any`), which is assignable, so no call site changes.
     *
     * `Message` is preferred over `message` because a `ValidationErrorInfo` has only the former,
     * while an `Error` has only the latter — so the order matters solely for an object carrying both,
     * where the MJ-native field is the better answer.
     *
     * @param err - One entry from the `Errors` array.
     * @returns The entry's human-readable text, falling back to JSON for a shape with neither field.
     */
    public static ErrorText(err: unknown): string {
        if (err === null || err === undefined) {
            return '';
        }
        if (typeof err === 'string') {
            return err;
        }
        if (typeof err === 'object') {
            const shaped = err as { Message?: unknown; message?: unknown };
            const text = shaped.Message ?? shaped.message;
            if (typeof text === 'string' && text.trim().length > 0) {
                return text;
            }
        }
        return JSON.stringify(err);
    }

    /**
     * Returns a complete message that includes the Message property (if present), the Error property (if present), and any Errors array items (if present).
     */
    public get CompleteMessage(): string {
        let msg = undefined;

        // first check the message property
        if (this.Message && this.Message.trim().length > 0) {
            msg = this.Message;
        }   

        // now check the simple Error property. Same shape problem as the Errors array below, so the
        // same helper answers it: a string, an Error (lowercase `message`), or an MJ
        // ValidationErrorInfo (capital `Message`) all render as their text rather than as JSON.
        if (this.Error) {
            msg = (msg ? msg + '\n' : '') + BaseEntityResult.ErrorText(this.Error);
        }

        // now check the Errors array.
        //
        // NOT de-duplicated, deliberately. Some producers set BOTH `Message` and `Errors` and build
        // the former out of the latter — `_InnerSave`/`_InnerDelete` do on an IS-A parent failure —
        // so their text does appear twice here. Suppressing a repeat was tried and reverted: any
        // containment test is lossy in ways a reader cannot detect. Three fields failing with the
        // same sentence collapse to one line; an entry whose text is a substring of another is kept
        // or dropped depending on ARRAY ORDER; and a distinct error vanishes when its text happens to
        // appear inside the summary. Saying something twice is ugly. Silently reporting one problem
        // when there were three is the failure this whole class of bug is about, so the duplication
        // stays UNLESS the producer states, via `MessageIncludesErrors`, that `Message` already
        // renders every entry — an exact fact, not a guess, and the only producer-side fix that
        // removes the repeat at the source.
        const messageHasText = !!this.Message && this.Message.trim().length > 0;
        const errorsAlreadyInMessage = this.MessageIncludesErrors && messageHasText;
        if (this.Errors && this.Errors.length > 0 && !errorsAlreadyInMessage) {
            // append
            msg = (msg ? msg + '\n' : '') + this.Errors.map(err => BaseEntityResult.ErrorText(err)).join('\n');
        }

        return msg;
    }
}
 

/**
 * Event type that is used to raise events and provided structured callbacks for any caller that is interested in registering for events.
 * This type is also used for whenever a BaseEntity instance raises an event with MJGlobal.
 */
export class BaseEntityEvent {
    /**
     * The type of event that is being raised.
     * - `save_started`, `delete_started`, `load_started`: Raised when an operation begins
     * - `save`, `delete`, `load_complete`: Raised when an operation completes successfully
     * - `new_record`: Raised when NewRecord() is called
     * - `transaction_ready`: Used to indicate that a transaction is ready to be submitted for execution. The TransactionGroup class uses this to know that all async preprocessing is done and it can now submit the transaction.
     * - `remote-invalidate`: Raised when a remote server (via Redis pub/sub → GraphQL subscription) notifies this client that cached data for an entity has changed. Used to trigger BaseEngine re-fetch from server.
     * - `graph_save_started`, `graph_save`: Raised on the ROOT entity of a multi-record composite
     *   save (a parent plus the children contributed by its companions) when the unit of work begins
     *   and when it settles. These are *in addition to* the per-record `save_started` / `save`
     *   events, which still fire for every node in the graph — the graph events let a caller observe
     *   the unit of work as a whole, e.g. to refresh a form once rather than once per line.
     *   Payload: `{ Success, NodeCount, Error? }` on `graph_save`; `{ NodeCount }` on
     *   `graph_save_started`.
     */
    type: 'new_record' | 'save' | 'delete' | 'load_complete' | 'transaction_ready' | 'save_started' | 'delete_started' | 'load_started' | 'remote-invalidate' | 'graph_save_started' | 'graph_save' | 'other';  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply

    /**
     * If type === 'save' this property can either be 'create' or 'update' to indicate the type of save operation that was performed.
     */
    saveSubType?: 'create' | 'update';  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /**
     * Any payload that is associated with the event. This can be any type of object and is used to pass additional information about the event.
     */
    payload: unknown;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply

    /**
     * The BaseEntity object that is raising the event.
     * Null for remote-invalidate events where no local BaseEntity instance is available.
     */
    baseEntity: BaseEntity | null;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply

    /**
     * The entity name for the event. Used primarily for remote-invalidate events
     * where baseEntity is null but the entity name is known from the remote notification.
     */
    entityName?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /**
     * The metadata provider associated with the entity that raised this event. Required for
     * `remote-invalidate` events where `baseEntity` is null and listeners (e.g. LocalCacheManager,
     * BaseEngine) need to resolve entity metadata from the correct provider in multi-provider
     * scenarios. For other event types, baseEntity.ProviderToUse is the source of truth and this
     * field can be omitted; listeners should fall back to `baseEntity?.ProviderToUse` and finally
     * to `Metadata.Provider` when no provider is available.
     */
    provider?: IMetadataProvider;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /**
     * On a `save` event, the names of the fields the save wrote: the fields that were dirty when
     * the save completed. Captured before the record is rebased onto what the database returned,
     * because after that nothing on the object is dirty, so a listener cannot work this out from
     * the object itself. Undefined on every other event type.
     */
    ChangedFieldNames?: string[];
}

/**
 * What came of loading the child that an entity's subtype rule named for a loaded record:
 * `'Linked'` (its row loaded and it is linked), `'NotFound'` (its load came back empty), or
 * `'NotTried'` (there was no hint, the child couldn't be created or the user can't read it, or
 * reading its row failed).
 */
type SubtypeLoadHintOutcome = 'Linked' | 'NotFound' | 'NotTried';

/**
 * Set on a child only while its parent loads it because the parent's subtype rule named it. While
 * set, the child's `InnerLoad` treats an empty row as an expected answer rather than an error, and
 * records here whether the provider's read of the row threw, so the parent can tell that failure
 * apart from one after the row loaded.
 */
interface SubtypeHintProbe {
    RowReadFailed: boolean;
}

/** The load-hint decision for one entity's registered `EntitySubtypeResolver`, made once per registration. */
interface SubtypeLoadHintResolverEntry {
    /** The registration this entry was decided for. When another registration wins, the entry is replaced. */
    Registration: ClassRegistration;
    /** The instance asked for load hints; null when the class doesn't override `ResolveLoadHint`, or couldn't be constructed. */
    Resolver: EntitySubtypeResolver | null;
}

/** Cached singleton instance for one `(BaseClass, DriverClass)` registration resolved via `SubtypeSelector.Driver`. */
interface SubtypeDriverCacheEntry {
    Registration: ClassRegistration;
    Driver: EntitySubtypeDriverBase | null;
}

/** Derived rule checking that a type table's extension-entity column names a declared IS-A child of `ParentEntity`. */
interface SubtypeTypeFieldRule {
    TerminalFieldName: string;
    ParentEntity: EntityInfo;
    SelectorPath: string;
    DeclaredChildNamesLower: Set<string>;
}

type SubtypeChainReconcileOutcome =
    | { kind: 'proceed' }
    | { kind: 'handled'; result: boolean };

/**
 * An index over one engine-cached array of entity objects, from each row's key value (normalized
 * the way UUIDs compare) to its position. Built from the live array and trusted only while the
 * array still has the length and last element it was built from; see `findEngineCachedRow`.
 */
interface EngineCachedRowIndex {
    Length: number;
    LastRow: BaseEntity | undefined;
    /** The field the rows are keyed by: the first primary key of their entity. Null when the array held no entity objects. */
    KeyField: string | null;
    /** Key value → position of the first row that has it. */
    Positions: Map<string, number>;
}

/** Entity names compare the way metadata lookups do: trimmed and case-insensitive. */
function sameEntityName(a: string, b: string): boolean {
    return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * What each field held when the provider write in flight started, or when a load last replaced it. A
 * field that differs from it when the write returns was edited by the user during the save.
 */
type InFlightSaveBaseline = Map<EntityField, { value: unknown; notLoaded: boolean }>;

/**
 * One record as it was before a unit of work: whether it was saved and loaded, its result history,
 * and each field with its value and dirty-tracking state. Captured so a unit of work that rolls back
 * can put the record back.
 */
type RecordSnapshot = {
    entity: BaseEntity;
    wasSaved: boolean;
    wasLoaded: boolean;
    finalizeGeneration: number;
    resultHistory: BaseEntityResult[];
    fields: { field: EntityField; state: EntityFieldState }[];
    inFlightSaveBaseline: InFlightSaveBaseline | null;
};

/**
 * What a unit of work that holds a transaction keeps for the records it writes, so that it can settle
 * them when it settles. A unit of work is an IS-A chain's save or delete, or a graph.
 *
 * - `Snapshots`: each record as it was before the unit wrote it, put back if the unit rolls back. A
 *   save finalizes its record as saved and clean when the write returns, before the unit commits.
 * - `DeletedRecords`: the records it deleted, reset with `NewRecord()` once it commits. Resetting a
 *   record as its delete returns would leave it reset, with a new key, if the unit then rolled back.
 *
 * A unit nested in another adds to the outer unit's lists instead of keeping its own: an IS-A chain
 * that is one of a graph's records, or the graph of an IS-A parent's companions inside its child's
 * chain. The outermost unit settles everything, so no record is reset before it commits. A nested
 * unit that rolls back also puts its own records back at once, in case the outer unit goes on.
 */
type UnitOfWork = {
    Snapshots: RecordSnapshot[];
    SnapshotEntities: Set<BaseEntity>;
    DeletedRecords: BaseEntity[];
    DeferredDeleteEvents: Array<{ record: BaseEntity; oldValues: unknown }>;
    AcceptedOwners: BaseEntity[];
    DeferredPostSaveRoots: BaseEntity[];
};

type UnitOfWorkPart = {
    unit: UnitOfWork;
    owns: boolean;
    snapshots: RecordSnapshot[];
    deletedMark: number;
    deleteEventMark: number;
    acceptedMark: number;
    postSaveMark: number;
};

/**
 * Base class used for all entity objects. This class is abstract and is sub-classes for each particular entity using the CodeGen tool. This class provides the basic functionality for loading, saving, and validating entity objects.
 */
export abstract class BaseEntity<T = unknown> {
    /**
     * Metadata describing this entity (name, fields, keys, relationships). Populated during
     * `SetEntityName()` from `Metadata.EntityByName` and used as the source of truth for
     * field definitions and schema details throughout this class.
     */
    private _entityInfo: EntityInfo;

    /**
     * Runtime field instances for this record — one `EntityField` per column in `_EntityInfo.Fields`.
     * Each holds the current value, old value, dirty state, and per-field validation.
     *
     * **Lazy hydration**: Fields are NOT built up-front in the constructor / `init()`. Instead they
     * are constructed on first need by `hydrateFieldsIfNeeded()`. Until then, this array is empty
     * and reads come from `_raw`. This makes constructing entities from cache data near-instant —
     * the per-row Field allocation cost (the dominant overhead for engine warm-loads) only happens
     * if a consumer actually mutates the record or invokes a Field-walking operation (Save, Validate,
     * Dirty, .Fields accessor, etc.).
     *
     * Always read via the `Fields` getter — it auto-hydrates. Direct `_Fields` reads from inside
     * `BaseEntity` are reserved for paths that have already triggered hydration or paths that
     * deliberately want to inspect hydration state (e.g., `Dirty` getter).
     */
    private _fields: EntityField[] = [];

    /**
     * Tracks whether `_Fields` has been populated. `false` while in "raw mode" (data accessible
     * via `_raw` but no EntityField instances built yet); flips to `true` after the first call to
     * `hydrateFieldsIfNeeded()`. One-way transition.
     */
    private _fieldsHydrated: boolean = false;

    /**
     * Raw data populated by `LoadFromData()` BEFORE field hydration. When non-null and
     * `_fieldsHydrated === false`, `Get()` reads from this map instead of walking `_Fields`.
     * Cleared/superseded by the hydration step which copies values into actual EntityField
     * instances. Keeping it after hydration would not be useful — `_Fields` becomes the
     * authoritative source.
     */
    private _raw: Record<string, unknown> | null = null;

    /**
     * Per-instance memo for values `Get()` derives from `_raw` — a parsed `Date`, an rtrimmed
     * fixed-width string. Lazily created; only converted fields ever get an entry.
     *
     * This deliberately does NOT write back into `_raw`. `LoadFromData`'s fast path keeps the
     * caller's row BY REFERENCE, and that row is frequently a LocalCacheManager entry, which the
     * cache deep-freezes on reference-sharing providers. Memoizing into the row therefore made a
     * plain field READ throw — and gating that write on a once-sampled `Object.isFrozen` could
     * not be made correct, because the freeze is asynchronous relative to the consumer (cache
     * writes are not always awaited), so the sample can be stale by the first read.
     *
     * Keeping the memo here makes freeze timing irrelevant AND restores the optimization on
     * frozen rows, which the isFrozen-guard version had to give up.
     */
    private _rawConverted: Map<string, unknown> | null = null;

    /**
     * Whether a database record has been loaded into this instance (via `Load`, `NewRecord`,
     * `LoadFromData`, etc.). Used to gate operations that require loaded state and to distinguish
     * uninitialized instances from genuinely empty new records.
     */
    private _recordLoaded: boolean = false;

    /**
     * The user context to use for server-side operations (permission checks, audit trails).
     * On the server this MUST be set per-request; on the client it may be null since the
     * provider knows the logged-in user implicitly.
     */
    private _contextCurrentUser: UserInfo = null;

    /**
     * The transaction group this entity is enlisted in, if any. When set, `Save()` and `Delete()`
     * defer their provider calls to the group's coordinated `Submit()` so a batch of operations
     * commits atomically.
     */
    private _transactionGroup: TransactionGroupBase = null;

    /**
     * RxJS `Subject` that fires `BaseEntityEvent`s (save, delete, field-change,
     * remote-invalidate). Exposed publicly via `Event$` so engines and UI components can react
     * to entity lifecycle events.
     */
    private _eventSubject: Subject<BaseEntityEvent> | null = null;

    /**
     * Bounded ring of `BaseEntityResult` objects from each Save/Delete attempt. The most
     * recent entry is exposed via `LatestResult` for error inspection after a failure.
     * Capped at `MAX_RESULT_HISTORY` (50) — older entries are dropped on overflow. This
     * matters for entity instances held in long-lived engine arrays where every
     * `Save()`/`Delete()` would otherwise leak one result object indefinitely.
     */
    private _resultHistory: BaseEntityResult[] = [];
    private _resultHistorySequence: number = 0;

    /**
     * Maximum number of `BaseEntityResult` entries retained in `_resultHistory` per entity
     * instance. Set to 50 — enough for diagnostic context while bounding worst-case
     * memory for entities that survive thousands of Save/Delete cycles.
     */
    public static readonly MAX_RESULT_HISTORY = 50;

    /**
     * Append a result to `_resultHistory`, trimming the oldest entries when over
     * `MAX_RESULT_HISTORY`. All Save/Delete code paths route through this — both inside
     * BaseEntity and in callers like `databaseProviderBase` and entity subclasses that
     * record their own results.
     */
    public RegisterResultHistoryEntry(result: BaseEntityResult): void {
        this._resultHistorySequence++;
        this._resultHistory.push(result);
        const overflow = this._resultHistory.length - BaseEntity.MAX_RESULT_HISTORY;
        if (overflow > 0) {
            this._resultHistory.splice(0, overflow);
        }
    }

    /**
     * The `IEntityDataProvider` routing DB operations for this specific entity. Resolved lazily
     * via `ProviderToUse` and may differ from `Metadata.Provider` when a custom provider is
     * configured per-entity (e.g., entities served from an external system).
     */
    private _provider: IEntityDataProvider | null = null;

    /**
     * Whether this entity instance has ever been persisted (via a successful Save). Distinct
     * from `IsSaved` because `NewRecord()` resets dirty state; this flag remains true once set.
     * Used by `Save()` to decide between spCreate vs spUpdate.
     */
    private _everSaved: boolean = false;

    /**
     * Active count of in-flight load operations (`InnerLoad` / `HydrateFromRow`).
     */
    private _activeLoadCount: number = 0;
    private _pendingLoadSettled: Promise<void> | null = null;
    private _resolveLoadSettled: (() => void) | null = null;

    /**
     * Shared `Observable` for an in-flight `Delete()` call. Concurrent Delete attempts return
     * this same observable so the actual provider call only runs once, avoiding double-deletes
     * and duplicate error reporting.
     */
    private _pendingDelete$: Observable<boolean> | null = null;
    private _pendingDeleteSettled: Promise<void> | null = null;
    private _pendingSaveSettled: Promise<void> | null = null;
    private _pendingSaveMutationEpoch: number = 0;
    private _mutationEpoch: number = 0;
    private _applyingSaveResult: boolean = false;
    private _lifecycleEpoch: number = 0;
    private _inFlightSaveBaseline: InFlightSaveBaseline | null = null;

    /**
     * Lazy `Map<fieldName, EntityField>` cache for O(1) `GetFieldByName()` lookups. Populated
     * on first call and cleared on `init()` so re-initialized entities rebuild fresh. Replaces
     * the previous O(N) `_Fields.find()` scan that dominated `SetMany`/setter/serialization paths.
     */
    private _fieldCache: Map<string, EntityField> | null = null;

    /**
     * Lazy `Map<codeName, EntityField>` cache for O(1) `GetFieldByCodeName()` lookups. Built the
     * same way as `_fieldCache` but keyed by the JS-safe `CodeName` rather than the DB field
     * name. Cleared on `init()`.
     */
    private _codeNameCache: Map<string, EntityField> | null = null;

    /**************************************************************************
     * IS-A Type Relationship — Bidirectional Entity Composition
     *
     * IS-A (Table-Per-Type) inheritance links entities in a chain:
     *   Product (root) ← Meeting (branch) ← Webinar (leaf)
     *
     * _parentEntity links upward (child → parent), _childEntity links downward
     * (parent → child). Both directions share the same object instances, so
     * dirty state, PK values, and field values are always in sync.
     *
     * All data routing (Set/Get), dirty tracking, validation, and save/delete
     * orchestration flow through this composition chain.
     *
     * ## Disjoint vs Overlapping Subtypes
     *
     * Two modes of child relationship exist, controlled by the parent entity's
     * `AllowMultipleSubtypes` flag:
     *
     * **Disjoint (AllowMultipleSubtypes = false, default):**
     *   A parent record has at most ONE child type. _childEntity holds a live
     *   BaseEntity reference for composition chaining — save/delete delegates
     *   down to the leaf, and LeafEntity traverses through it.
     *     Product → _childEntity = MeetingEntity → _childEntity = WebinarEntity
     *
     * **Overlapping (AllowMultipleSubtypes = true):**
     *   A parent record can simultaneously exist as MULTIPLE child types.
     *   _childEntity is NOT used (ISAChild returns null). Instead,
     *   _childEntities stores an informational list of which child entity
     *   types have records for this PK. The overlapping parent is the leaf
     *   of its own chain — it does not delegate save/delete downward. Each
     *   child entity independently chains upward to the parent via
     *   _parentEntity, and save/delete flows upward through that chain.
     *     Person → _childEntities = [{entityName:'Members'}, {entityName:'Speakers'}]
     *     MemberEntity._parentEntity = PersonEntity  (independent chain)
     *     SpeakerEntity._parentEntity = PersonEntity  (independent chain)
     *
     * Record Change propagation for overlapping subtypes is handled at the
     * provider level (SQLServerDataProvider.PropagateRecordChangesToSiblings),
     * not in BaseEntity.
     **************************************************************************/

    /**
     * Persistent reference to the parent entity in the IS-A chain.
     * For example, if MeetingEntity IS-A ProductEntity, the MeetingEntity instance
     * holds a reference to a ProductEntity instance here. This is null for entities
     * that are not IS-A child types. Used identically for both disjoint and
     * overlapping subtypes — child entities always chain upward to their parent.
     */
    private _parentEntity: BaseEntity | null = null;

    /**
     * Persistent reference to the single child entity in a **disjoint** IS-A chain.
     * For example, if MeetingEntity has a Webinar child record with the same PK,
     * the MeetingEntity instance holds a reference to a WebinarEntity instance here.
     * Populated after Load/Hydrate when child discovery finds a matching record.
     *
     * **Only used for disjoint subtypes** (AllowMultipleSubtypes = false).
     * For overlapping parents, this field is not populated — use _childEntities
     * instead, which stores the list of child entity type names. The ISAChild
     * getter returns null for overlapping parents to enforce this distinction.
     *
     * Null when: no child record exists, entity is a leaf, entity hasn't been
     * loaded yet, or entity is an overlapping parent.
     */
    private _childEntity: BaseEntity | null = null;

    /**
     * Cached set of field names that belong to parent entities — used for
     * efficient O(1) lookup during Set/Get routing to determine if a field
     * should be forwarded to _parentEntity.
     */
    private _parentEntityFieldNames: Set<string> | null = null;

    /**
     * Tracks whether child entity discovery has been performed for the current
     * loaded record. Reset to false on NewRecord() and init().
     */
    private _childEntityDiscoveryDone: boolean = false;

    /**
     * True when child discovery determined that a persisted IS-A child record exists for this
     * disjoint parent's primary key, but the active user cannot read that child (missing `CanRead`
     * permission or row-level security). Prevents `EnsureISAChild` / `ReconcileISAChild` / `Save`
     * from mistaking this record for a bare parent and attempting a duplicate child insert.
     */
    private _hasUnreadableISAChild: boolean = false;

    /**
     * Set only while this record's parent loads it because the parent's subtype rule named it
     * (see {@link tryLinkHintedChildEntity}); read by {@link InnerLoad}.
     */
    private _subtypeHintProbe: SubtypeHintProbe | null = null;

    /**
     * Set only while {@link AttachToParent} loads this record as the parent it promotes. Child
     * discovery then doesn't ask the subtype rule: the child row being added doesn't exist yet, so
     * a hint would name it and miss.
     */
    private _skipSubtypeLoadHint: boolean = false;

    /**
     * Set while an already-loaded parent links and loads an IS-A child downward
     * ({@link linkAndLoadChildEntity}, {@link loadChildRowQuietly}). Child views join the parent's
     * physical base table rather than the parent's view, so they omit the parent's virtual joined
     * columns (e.g. `Conversation.Type`, `Comment.CommentType`). Skipping `this._parentEntity.Hydrate`
     * during downward child hydration preserves the parent's authoritative virtual columns while
     * `SetMany` still synchronizes shared physical columns.
     */
    private _skipParentChainHydration: boolean = false;

    /**
     * For **overlapping** subtype parents (AllowMultipleSubtypes = true), stores
     * the list of child entity type names that have records for this PK.
     * Populated during InitializeChildEntity() via discoverOverlappingChildren().
     *
     * **Only used for overlapping subtypes.** For disjoint parents, this is null —
     * use _childEntity instead, which holds a live BaseEntity reference for
     * composition chaining. The ISAChildren getter exposes this publicly.
     *
     * This is an **informational list** (entity names only, no live object
     * references) used for UI display (IS-A related panel, breadcrumb tree)
     * and Record Change propagation. It does NOT participate in save/delete
     * orchestration — each child entity chains independently via _parentEntity.
     *
     * Null for disjoint parents, non-parent entities, or entities not yet loaded.
     */
    private _childEntities: { entityName: string }[] | null = null;

    /**
     * True when the attached unsaved `_childEntity` was chosen by subtype resolution, and so follows
     * the record's type. False for a child the caller attached by name.
     */
    private _childAttachedProspectively: boolean = false;

    /** True while this record's save is choosing the chain's subtype, before it hands over to the leaf. */
    private _reconcilingSubtype: boolean = false;

    /**
     * The unit of work this record is saved or deleted in, while it runs as part of a larger one: an
     * IS-A chain's initiator sets it on each parent for the parent's write, and a graph sets it on
     * each of its records. See {@link UnitOfWork}.
     */
    private _unitOfWork: UnitOfWork | null = null;

    /**
     * Companions registered on this entity, keyed by {@link EntityCompanion.Name}.
     *
     * Lazily created so that the overwhelming majority of entities — which declare no companions —
     * pay nothing for the feature, not even an empty Map per instance.
     */
    private _companions: Map<string, EntityCompanion> | null = null;

    /**
     * Returns the parent entity in the IS-A composition chain, or null if this
     * entity is not an IS-A child type.
     *
     * Example: For a MeetingEntity that IS-A ProductEntity, `ISAParent` returns
     * the ProductEntity instance.
     *
     * Named with ISA prefix to avoid collision with generated entity properties
     * (many entities have a `Parent` string column in the database).
     */
    get ISAParent(): BaseEntity | null { return this._parentEntity; }

    /**
     * Returns the child entity in the IS-A composition chain, or null if this
     * entity has no child record, hasn't been loaded yet, or is an overlapping
     * subtype parent (use `ISAChildren` instead for overlapping parents).
     *
     * Example: For a MeetingEntity where a Webinar record exists with the same PK,
     * `ISAChild` returns the WebinarEntity instance.
     */
    get ISAChild(): BaseEntity | null {
        // For overlapping parents, there is no single child to chain to
        if (this.EntityInfo?.AllowMultipleSubtypes && this._childEntities !== null) {
            return null;
        }
        return this._childEntity;
    }

    /**
     * True when child discovery determined that a persisted IS-A child record exists for this
     * disjoint parent's primary key, but the active user cannot read that child.
     */
    get HasUnreadableISAChild(): boolean {
        return this._hasUnreadableISAChild;
    }

    /**
     * For overlapping subtype parents (AllowMultipleSubtypes = true), returns
     * the list of child entity type names that have records for this PK.
     * For disjoint parents or non-parent entities, returns null (use `ISAChild` instead).
     *
     * Example: For a PersonEntity with AllowMultipleSubtypes=true, might return
     * [{entityName: 'Members'}, {entityName: 'Volunteers'}, {entityName: 'Speakers'}].
     */
    get ISAChildren(): { entityName: string }[] | null {
        return this._childEntities;
    }

    /**
     * @deprecated Use `ISAParent` instead. Kept for backward compatibility.
     */
    get ISAParentEntity(): BaseEntity | null { return this._parentEntity; }

    constructor(Entity: EntityInfo, Provider: IEntityDataProvider | null = null) {
        this._entityInfo = Entity;
        EntityInfo.AssertEntityActiveStatus(Entity, 'BaseEntity::constructor');
        this._provider = Provider;
        this.init();
    }

    /**
     * The provider actually stored on this instance, or `null` if none was bound.
     * Unlike {@link ProviderToUse}, this does **not** fall back to the process-wide
     * {@link BaseEntity.Provider}. Use it to detect a dropped constructor argument:
     * `GetEntityObject(graphProvider)` must yield `BoundProvider === graphProvider`.
     */
    public get BoundProvider(): IEntityDataProvider | null {
        return this._provider;
    }

    /**
     * Bind this instance to a provider after construction.
     *
     * **Rule (ORM, not just metadata-sync):** every DB read and write on this
     * instance — Save, Load, Delete, RunView, GetEntityObject of children/embeds,
     * lookups, RecordGeoCode — MUST use this provider. Mixing another provider
     * (especially the process-wide host) into the same record graph is a deadlock:
     * a child FK waits on an uncommitted parent on another connection.
     *
     * {@link ProviderBase.GetEntityObject} always calls this so a subclass that
     * declares `constructor(Entity: EntityInfo)` and drops the second ClassFactory
     * argument cannot silently run on the global host.
     */
    public BindProvider(provider: IEntityDataProvider | null): void {
        this._provider = provider;
        if (this._parentEntity && this._parentEntity.BoundProvider !== provider) {
            this._parentEntity.BindProvider(provider);
        }
        if (this._childEntity && this._childEntity.BoundProvider !== provider) {
            this._childEntity.BindProvider(provider);
        }
        if (this._companions) {
            for (const companion of this._companions.values()) {
                companion.BindProvider(provider);
            }
        }
    }

    /**
     * Initializes the IS-A parent entity composition chain. For child type entities,
     * this creates the parent entity instance (and recursively its parent, etc.) and
     * caches the parent field name set for routing.
     *
     * Must be called AFTER EntityInfo is available but BEFORE any Load/NewRecord/Set/Get.
     * This is called by Metadata.GetEntityObject() after constructing the entity.
     */
    public async InitializeParentEntity(): Promise<void> {
        if (!this.EntityInfo?.IsChildType) return;

        const parentEntityInfo = this.EntityInfo.ParentEntityInfo;
        if (!parentEntityInfo) return;

        // Create the parent entity via this entity's provider so multi-provider scenarios
        // route the parent through the same connection — not the global default.
        const parentProvider = this.ProviderToUse as unknown as IMetadataProvider;
        this._parentEntity = await parentProvider.GetEntityObject(
            parentEntityInfo.Name,
            this._contextCurrentUser
        );
        // A chain loaded through the parent is linked the other way too, so the parent's
        // LeafEntity (and its save hooks) see this child (MJ#4870).
        this.linkParentBackToThisChild();
        // Recursive: the parent's InitializeParentEntity() was called by GetEntityObject()

        // Cache the parent field names for O(1) routing lookups
        this._parentEntityFieldNames = this.EntityInfo.ParentEntityFieldNames;
    }

    /**
     * Points this child's disjoint parent back at this instance (`parent._childEntity = this`).
     *
     * Same gate as {@link InitializeParentEntity}: a parent that allows several subtypes keeps no
     * single child. `NewRecord()` sets `_childEntity` to null, so this has to run AFTER the
     * parent's `NewRecord()` — calling it before is wiped out.
     */
    private linkParentBackToThisChild(): void {
        const parentEntityInfo = this.EntityInfo?.ParentEntityInfo;
        if (!this._parentEntity || !parentEntityInfo || parentEntityInfo.AllowMultipleSubtypes) {
            return;
        }
        this._parentEntity._childEntity = this;
        this._parentEntity._childAttachedProspectively = false;
    }

    /**
     * IS-A PROMOTION (#3825): binds this NEW child record to an EXISTING parent row, so saving it
     * ADDS a subtype to a person/org/product that already exists instead of trying to create a
     * duplicate parent.
     *
     * Before this existed the operation was impossible: `NewRecord()` always starts a fresh parent
     * chain, so "this existing Person is now also an Applicant" INSERTed a second Person and
     * collided with the existing primary key (or, with parent fields unset, failed the parent's
     * NOT NULL validation as if it were brand new). Discovery ran the other way only — a loaded
     * parent finds its existing child — and promotion is the normal case in a multi-app install,
     * where a shared entity like Person accumulates subtypes owned by different applications.
     *
     * What it does, in the existing machinery rather than beside it:
     *  1. LOADS the parent chain by the supplied key (`InnerLoad`, which also hydrates any
     *     grandparents from the same row). A loaded parent saves as an UPDATE, which is the whole
     *     trick — the chain save that already runs parent-first now updates the existing row and
     *     INSERTs only this child.
     *  2. Mirrors the shared primary key into this child's local fields, restoring `_NeverSet`
     *     exactly as `NewRecord()`'s adoption path does, so the ReadOnly mirror stays writable for
     *     the rest of the lifecycle.
     *
     * Everything else is deliberately UNTOUCHED: field routing still sends parent-held values to
     * the (now loaded) parent, permissions and validation run at every level, and
     * `EnforceDisjointSubtype` still refuses a second subtype where the parent forbids overlap.
     * If loading the parent discovers an existing child of ANOTHER subtype, the chain save is
     * unaffected — parent saves run with `IsParentEntitySave`, which bypasses leaf delegation.
     *
     * Call AFTER `NewRecord()` and BEFORE `Save()`:
     * ```typescript
     * const applicant = await md.GetEntityObject<ApplicantEntity>('Applicants', contextUser);
     * applicant.NewRecord();
     * if (!await applicant.AttachToParent(CompositeKey.FromID(personId))) {
     *     // no such parent row — decide whether to create a fresh chain instead
     * }
     * applicant.Set('CompanyID', companyId);   // child-held fields as usual
     * await applicant.Save();                  // Person UPDATEd, Applicant INSERTed, one transaction
     * ```
     *
     * @param parentKey Primary key of the EXISTING parent row to promote.
     * @returns `true` when the parent loaded and this record is now bound to it; `false` when no
     *   parent row exists under that key (this record is left exactly as it was — still a fresh
     *   chain — so the caller can choose to save it as one).
     * @throws When this entity is not an IS-A child type, or has already been saved — promotion
     *   is a decision about what a NEW record IS, not an edit to an existing one.
     */
    public async AttachToParent(parentKey: CompositeKey): Promise<boolean> {
        if (!this.EntityInfo.IsChildType || !this._parentEntity) {
            throw new Error(
                `AttachToParent: '${this.EntityInfo.Name}' is not an IS-A child type — there is no parent to attach to.`);
        }
        if (this.IsSaved) {
            throw new Error(
                `AttachToParent: '${this.EntityInfo.Name}' record is already saved. Promotion binds a NEW record to an existing parent; it cannot re-parent a saved one.`);
        }
        // The PARENT's primary keys drive everything here, not the child's. The shared-PK mirror
        // is a same-name convention, and a child EntityInfo is not obliged to re-declare the key as
        // its own PrimaryKey — iterating the child's list silently does nothing on such a schema,
        // which is exactly the empty-loop bug the first draft of this method had.
        const parentPks = this._parentEntity.EntityInfo.PrimaryKeys;
        // Captured BEFORE the load: InnerLoad wipes the parent chain's state before it reads, so a
        // MISSING parent row would otherwise leave the fresh chain gutted — root PK nulled, record
        // unsaveable — when the contract is "left exactly as it was, so the caller can still save
        // it as a fresh chain".
        const freshPkValues = parentPks.map(pk => ({
            name: pk.Name,
            value: this._parentEntity!.Get(pk.Name) as unknown,
        }));
        const restoreFreshParentChain = (): void => {
            this._parentEntity!.NewRecord();
            this.linkParentBackToThisChild();
            for (const pk of freshPkValues) {
                if (pk.value != null) {
                    this._parentEntity!.Set(pk.name, pk.value);
                    this.mirrorSharedKey(pk.name, pk.value);
                }
            }
            this._compositeKey = null;
        };

        this._parentEntity._skipSubtypeLoadHint = true;
        const probe: SubtypeHintProbe = { RowReadFailed: false };
        this._parentEntity._subtypeHintProbe = probe;
        let loaded: boolean;
        try {
            loaded = await this._parentEntity.InnerLoad(parentKey);
        }
        catch (err) {
            restoreFreshParentChain();
            throw err;
        }
        finally {
            this._parentEntity._subtypeHintProbe = null;
            this._parentEntity._skipSubtypeLoadHint = false;
        }
        if (!loaded) {
            restoreFreshParentChain();
            return false;
        }
        if (!this._parentEntity.EntityInfo.AllowMultipleSubtypes) {
            const discovered = this._parentEntity._childEntity;
            if (discovered && discovered !== this) {
                discovered._parentEntity = null;
            }
            this.linkParentBackToThisChild();
        }
        for (const pk of parentPks) {
            const parentValue = this._parentEntity.Get(pk.Name);
            if (parentValue != null) {
                this.mirrorSharedKey(pk.Name, parentValue);
            }
        }
        this._compositeKey = null;
        return true;
    }

    private mirrorSharedKey(name: string, value: unknown): void {
        const field = this.GetFieldByName(name);
        if (!field) {
            return;
        }
        field.ResetNeverSetFlag();
        this.setLocal(name, value);
        field.ResetNeverSetFlag();
    }

    /**
     * Discovers and initializes the IS-A child entity for a loaded record.
     *
     * After a record is loaded, this method checks whether a more-derived child entity
     * record exists with the same primary key. If found, it creates the child entity
     * instance, shares the current instance chain (so child._parentEntity === this),
     * and recursively discovers further children down the hierarchy.
     *
     * This ensures that Save/Delete operations always delegate to the leaf entity,
     * running the full validation and event chain at every level.
     *
     * For a disjoint parent, the entity's subtype rule is asked first (see
     * {@link resolveSubtypeLoadHint}); when it names a child, that child's load, which
     * happens anyway, checks the answer, and the discovery query runs only on a miss.
     *
     * Must be called AFTER a record is loaded (PK must be available).
     * Skipped for entities that are not parent types or have already been discovered.
     */
    protected async InitializeChildEntity(): Promise<void> {
        if (this._childEntityDiscoveryDone) return;
        this._childEntityDiscoveryDone = true;
        this._hasUnreadableISAChild = false;

        if (!this.EntityInfo?.IsParentType) return;

        if (this.EntityInfo.AllowMultipleSubtypes) {
            // Overlapping: discover all children, store as list, don't auto-chain
            await this.discoverOverlappingChildren();
        } else {
            // Disjoint: discover the single child and auto-chain it
            await this.initializeDisjointChildEntity();
        }
    }

    /**
     * Finds and links the one child of a loaded disjoint parent.
     *
     * Without a hint this is one discovery query plus the child's load. With a hint from the
     * entity's subtype rule, the child's load checks the hint, and the discovery query runs
     * only when that load comes back empty or wasn't tried.
     *
     * For well-formed data the outcome is the one the discovery query alone would give: a hint
     * changes the number of round trips, not which child is linked or whether the load succeeds.
     * Three benign exceptions:
     * - a failure reading the hinted child's row falls back to the discovery query, so a transient
     *   failure now recovers (a lasting one reads the row twice, then fails as before);
     * - when the data breaks the disjoint rule with two child rows, the discovery query's
     *   unordered `UNION ALL` links either one, where a hint links the one the rule names;
     * - a provider without `FindISAChildEntity` links nothing without a hint, and the hinted child
     *   with one.
     */
    private async initializeDisjointChildEntity(): Promise<void> {
        const hintedName = await this.resolveSubtypeLoadHint();
        const hintOutcome: SubtypeLoadHintOutcome = hintedName
            ? await this.tryLinkHintedChildEntity(hintedName)
            : 'NotTried';
        if (hintOutcome === 'Linked') return;

        const childEntityName = await this.discoverChildEntityName();
        if (this._hasUnreadableISAChild) {
            return;
        }
        if (hintedName && hintOutcome === 'NotFound') {
            if (childEntityName && sameEntityName(childEntityName, hintedName)) {
                // The row exists but its load came back empty (for example, a row filter hides it).
                // Loading it again would too, and the discovery-only path unlinks it the same way,
                // after logging the empty load that the hinted attempt kept quiet.
                BaseEntity.logLoadFoundNoRow(hintedName, this.PrimaryKey);
                this._hasUnreadableISAChild = true;
                return;
            }
            this.reportSubtypeLoadHintMiss(hintedName, childEntityName);
        }
        if (!childEntityName) return;

        const linked = await this.createAndLinkChildEntity(childEntityName);
        if (!linked) {
            this._hasUnreadableISAChild = true;
        }
    }

    /**
     * Uses the provider's FindISAChildEntity method (single UNION ALL query) to
     * determine which child entity type, if any, has a record with our PK value.
     * Returns the child entity name or null if no child exists (or if the child
     * exists but cannot be read by the active user, in which case `_hasUnreadableISAChild` is set).
     * Used for disjoint (non-overlapping) parent entities.
     */
    private async discoverChildEntityName(): Promise<string | null> {
        const provider = this.ProviderToUse;
        if (!provider?.FindISAChildEntity) return null;

        const result = await provider.FindISAChildEntity(
            this.EntityInfo,
            this.PrimaryKey.Values(),
            this._contextCurrentUser
        );
        if (result?.ChildAccessDenied) {
            this._hasUnreadableISAChild = true;
            return null;
        }
        return result?.ChildEntityName || null;
    }

    /**
     * Discovers ALL child entity types that have records with our PK value.
     * Used for overlapping subtype parents (AllowMultipleSubtypes = true) where
     * multiple children can coexist. Stores the result in _childEntities but does
     * NOT auto-chain to any single child — the caller must use GetEntityObject
     * to load a specific child type when needed.
     */
    private async discoverOverlappingChildren(): Promise<void> {
        const provider = this.ProviderToUse;
        if (!provider?.FindISAChildEntities) return;

        const results = await provider.FindISAChildEntities(
            this.EntityInfo,
            this.PrimaryKey.Values(),
            this._contextCurrentUser
        );
        if (results.some(r => r.ChildAccessDenied)) {
            this._hasUnreadableISAChild = true;
        }
        this._childEntities = results
            .filter(r => Boolean(r.ChildEntityName))
            .map(r => ({ entityName: r.ChildEntityName }));
    }

    /**
     * Creates the child entity instance, wires up the shared instance chain
     * (child._parentEntity = this, this._childEntity = child), loads the
     * child's data, and recursively discovers further children.
     *
     * @returns true when the child's row loaded and the child is linked; false when the load
     *   came back empty, in which case the link is undone.
     */
    private async createAndLinkChildEntity(childEntityName: string): Promise<boolean> {
        const childEntity = await this.createChildEntityObject(childEntityName);
        return this.linkAndLoadChildEntity(childEntity);
    }

    /**
     * Creates an unlinked child entity instance through this entity's provider, so the child
     * shares the same connection (correct in multi-provider scenarios — never the global default).
     */
    private async createChildEntityObject(childEntityName: string): Promise<BaseEntity> {
        if (!BaseEntity.isEntityObjectFactory(this.ProviderToUse)) {
            throw new Error(`Provider for '${this.EntityInfo.Name}' does not support GetEntityObject.`);
        }
        return this.ProviderToUse.GetEntityObject<BaseEntity>(
            childEntityName,
            this._contextCurrentUser
        );
    }

    /**
     * Links `childEntity` into this entity's chain and loads its row under the shared key.
     *
     * @returns true when the row loaded and the child is linked; false when the load came back
     *   empty, in which case the link is undone.
     */
    private async linkAndLoadChildEntity(childEntity: BaseEntity): Promise<boolean> {
        this.replaceChildParentChain(childEntity);

        this._childEntity = childEntity;
        this._childAttachedProspectively = false;

        const dirtySnapshots = this.captureChainDirtyState();

        childEntity._skipParentChainHydration = true;
        let loaded: boolean;
        try {
            loaded = await childEntity.InnerLoad(this.PrimaryKey);
        } catch (err) {
            this._childEntity = null;
            childEntity._parentEntity = null;
            throw err;
        } finally {
            childEntity._skipParentChainHydration = false;
        }
        if (!loaded) {
            this._childEntity = null;
            childEntity._parentEntity = null;
            return false;
        }

        this.restoreChainDirtyState(dirtySnapshots);

        try {
            await childEntity.InitializeChildEntity();
        } catch (err) {
            this._childEntity = null;
            childEntity._parentEntity = null;
            throw err;
        }
        return true;
    }

    /**
     * Tries to link the child that the subtype rule named, by loading its row directly. That
     * load is the check on the hint.
     *
     * The hint isn't tried when the child object can't be created or the user can't read that
     * entity: the discovery-only path decides those cases, so a hint can neither expose a child
     * nor fail a load that works without it. A failure READING the hinted row is logged and
     * treated the same way: the discovery path runs, and reads the row again only if the discovery
     * query finds it. A failure after the row was read (the child's hydration, its eager
     * companions, its own child discovery) propagates, as it does on the discovery-only path.
     *
     * @returns `'Linked'` when the hinted child loaded and is linked, `'NotFound'` when its load
     *   came back empty, and `'NotTried'` when it wasn't loaded or reading its row failed.
     */
    private async tryLinkHintedChildEntity(hintedName: string): Promise<SubtypeLoadHintOutcome> {
        const childEntity = await this.createReadableHintedChild(hintedName);
        if (!childEntity) {
            return 'NotTried';
        }
        const probe: SubtypeHintProbe = { RowReadFailed: false };
        childEntity._subtypeHintProbe = probe;
        try {
            return (await this.linkAndLoadChildEntity(childEntity)) ? 'Linked' : 'NotFound';
        }
        catch (e) {
            if (!probe.RowReadFailed) {
                throw e;
            }
            // Nothing after the row read ran, so the parent chain and its unsaved edits are untouched.
            this._childEntity = null;
            LogError(`IS-A load hint: reading the '${hintedName}' row for '${this.EntityInfo.Name}' record ${this.PrimaryKey.ToString()} failed (${BaseEntity.errorText(e)}); finding the subtype with the discovery query instead.`);
            return 'NotTried';
        }
        finally {
            childEntity._subtypeHintProbe = null;
        }
    }

    /**
     * Creates the child object the subtype rule named, or returns null when the user can't read
     * that entity. A failure to create it is logged and returns null too, so the discovery-only
     * path decides.
     */
    private async createReadableHintedChild(hintedName: string): Promise<BaseEntity | null> {
        try {
            const childEntity = await this.createChildEntityObject(hintedName);
            return childEntity.CheckPermissions(EntityPermissionType.Read, false) ? childEntity : null;
        }
        catch (e) {
            LogError(`IS-A load hint: creating a '${hintedName}' object for '${this.EntityInfo.Name}' record ${this.PrimaryKey.ToString()} failed (${BaseEntity.errorText(e)}); finding the subtype with the discovery query instead.`);
            return null;
        }
    }

    /**
     * Asks the entity's subtype rule which child a LOADED record has, without running a query.
     *
     * - A registered {@link EntitySubtypeResolver} owns the rule. It gives a hint only when its
     *   class overrides {@link EntitySubtypeResolver.ResolveLoadHint}. A resolver that doesn't
     *   gives none, and the `SubtypeSelector` isn't consulted in its place: at create time the
     *   resolver overrides the selector, so the selector may not describe the same rule.
     * - Otherwise a `SubtypeSelector` that sets `UseForLoadedRecords` is walked through rows that
     *   loaded `BaseEngine` caches already hold. A hop that isn't cached gives no hint, not a query.
     * - An entity with no rule gets no hint. The single-child fallback of
     *   {@link ResolveSubtypeEntityName} is a default for new records, not a rule about existing ones.
     * - While {@link AttachToParent} loads this record, no rule is asked: the child row being added
     *   doesn't exist yet.
     *
     * An answer of "no subtype" also gives no hint: only the discovery query can tell whether an
     * older record still has a child row.
     *
     * @returns A declared IsA child's entity name, or null when there is no usable hint. Never throws.
     */
    private async resolveSubtypeLoadHint(
        batchUnfilteredCache?: ReadonlyMap<string, ReadonlyArray<BaseEntity | Record<string, unknown>>>
    ): Promise<string | null> {
        if (this._skipSubtypeLoadHint) {
            return null;
        }
        const registration = MJGlobal.Instance.ClassFactory.GetRegistration(EntitySubtypeResolver, this.EntityInfo.Name);
        if (registration) {
            const resolver = BaseEntity.loadHintResolverFor(this.EntityInfo.Name, registration);
            return resolver ? this.askResolverForLoadHint(resolver) : null;
        }
        const selector = this.EntityInfo.SubtypeSelectorConfig;
        const selectorPath = selector?.UseForLoadedRecords ? selector.Path?.trim() : null;
        return selectorPath ? this.evaluateSelectorForLoadHint(selectorPath, batchUnfilteredCache) : null;
    }

    /**
     * The resolver to ask for load hints for an entity, decided once per registration and cached:
     * null when the registered class doesn't override {@link EntitySubtypeResolver.ResolveLoadHint},
     * which is read from the class without constructing it, or when constructing it failed.
     */
    private static loadHintResolverFor(entityName: string, registration: ClassRegistration): EntitySubtypeResolver | null {
        const key = entityName.trim().toLowerCase();
        const cached = BaseEntity._subtypeLoadHintResolvers.get(key);
        if (cached?.Registration === registration) {
            return cached.Resolver;
        }
        const resolver = BaseEntity.overridesResolveLoadHint(registration)
            ? BaseEntity.constructLoadHintResolver(entityName)
            : null;
        BaseEntity._subtypeLoadHintResolvers.set(key, { Registration: registration, Resolver: resolver });
        return resolver;
    }

    /** Whether a registered resolver class overrides `ResolveLoadHint`, read from its prototype. */
    private static overridesResolveLoadHint(registration: ClassRegistration): boolean {
        const prototype: Partial<EntitySubtypeResolver> | undefined = registration.SubClass?.prototype;
        const resolveLoadHint = prototype?.ResolveLoadHint;
        return typeof resolveLoadHint === 'function' && resolveLoadHint !== EntitySubtypeResolver.prototype.ResolveLoadHint;
    }

    /**
     * Constructs the registered resolver once, to ask it for load hints. A failure is logged and
     * gives null; since the answer is cached, that is once per entity.
     */
    private static constructLoadHintResolver(entityName: string): EntitySubtypeResolver | null {
        try {
            const resolution = MJGlobal.Instance.ClassFactory.TryCreateInstance<EntitySubtypeResolver>(EntitySubtypeResolver, entityName);
            if (resolution.Resolved && resolution.Instance) {
                return resolution.Instance;
            }
            LogError(`IS-A load hint: the EntitySubtypeResolver registered for '${entityName}' did not resolve (${resolution.Reason ?? 'no reason given'}); loading its records without a hint.`);
        }
        catch (e) {
            LogError(`IS-A load hint: constructing the EntitySubtypeResolver registered for '${entityName}' failed (${BaseEntity.errorText(e)}); loading its records without a hint.`);
        }
        return null;
    }

    /**
     * Asks the resolver for a load hint. A resolver that throws or rejects gives no hint for that
     * record, and is logged once per entity rather than per record.
     */
    private async askResolverForLoadHint(resolver: EntitySubtypeResolver): Promise<string | null> {
        try {
            // A synchronous answer is used as-is, with no extra microtask per record.
            const raw = resolver.ResolveLoadHint(this);
            const candidate = raw instanceof Promise ? await raw : raw;
            return this.declaredChildForLoadHint(candidate, `EntitySubtypeResolver.ResolveLoadHint for '${this.EntityInfo.Name}'`);
        }
        catch (e) {
            BaseEntity.logSubtypeLoadHintOnce(`${this.EntityInfo.Name}|resolver-failed`, () => LogError(
                `IS-A load hint: EntitySubtypeResolver.ResolveLoadHint for '${this.EntityInfo.Name}' failed on record ${this.PrimaryKey.ToString()} (${BaseEntity.errorText(e)}). A record it fails on loads without a hint; this is reported once per entity.`
            ));
            return null;
        }
    }

    /**
     * Walks the `SubtypeSelector` path through engine caches only. A path that isn't valid for
     * this entity's metadata is logged once and gives no hint; the create path throws on it instead.
     */
    private async evaluateSelectorForLoadHint(
        path: string,
        batchUnfilteredCache?: ReadonlyMap<string, ReadonlyArray<BaseEntity | Record<string, unknown>>>
    ): Promise<string | null> {
        try {
            const pathResult = await this.evaluateSubtypeSelectorPath(
                path,
                (entityName, pkValue) => BaseEntity.findSubtypePathTargetInEngineCache(entityName, pkValue, batchUnfilteredCache)
            );
            return this.declaredChildForLoadHint(pathResult, `SubtypeSelector path '${path}' on '${this.EntityInfo.Name}'`);
        }
        catch (e) {
            BaseEntity.logSubtypeLoadHintOnce(`${this.EntityInfo.Name}|path|${path}`, () => LogError(
                `IS-A load hint: ${BaseEntity.errorText(e)} Loading '${this.EntityInfo.Name}' records without a hint.`
            ));
            return null;
        }
    }

    /**
     * Turns a rule's answer into a declared child's canonical entity name. Empty means no subtype,
     * which gives no hint. A name that isn't a declared IsA child is logged once and gives no hint.
     */
    private declaredChildForLoadHint(candidate: string | null | undefined, source: string): string | null {
        const trimmed = candidate?.trim();
        if (!trimmed) {
            return null;
        }
        const match = this.findDeclaredChild(trimmed);
        if (!match) {
            BaseEntity.logSubtypeLoadHintOnce(`${this.EntityInfo.Name}|undeclared|${trimmed}`, () => LogError(
                `IS-A load hint: ${source} named '${trimmed}', which is not a declared IsA child entity of '${this.EntityInfo.Name}'. Loading the record without a hint.`
            ));
            return null;
        }
        return match.Name;
    }

    /**
     * Reports a hint the data didn't bear out: the hinted child's row wasn't there.
     *
     * When the discovery query finds no child either, that is a normal state, not an error: core
     * never creates a subtype row on save, so a typed record can exist without one (saved through
     * a generic form or an import, or older than its type's subtype). It logs one verbose line per
     * entity and hinted child. When the discovery query finds a DIFFERENT child, the rule and the
     * data disagree, and each such load costs an extra round trip until one of them is fixed; that
     * is logged as an error, once per entity, hinted child and child found.
     */
    private reportSubtypeLoadHintMiss(hintedName: string, discoveredName: string | null): void {
        const entityName = this.EntityInfo.Name;
        if (!discoveredName) {
            BaseEntity.logSubtypeLoadHintOnce(`${entityName}|no-row|${hintedName}`, () => LogStatusEx({
                message: `IS-A load hint: a '${entityName}' record whose subtype rule names '${hintedName}' has no subtype row, so its load also ran the discovery query. Normal for a record saved before its subtype row; reported once.`,
                verboseOnly: true,
            }));
            return;
        }
        BaseEntity.logSubtypeLoadHintOnce(`${entityName}|disagree|${hintedName}|${discoveredName}`, () => LogError(
            `IS-A load hint: the subtype rule for '${entityName}' record ${this.PrimaryKey.ToString()} names '${hintedName}', but its subtype row is in '${discoveredName}'. The rule and the data disagree, and each such load costs an extra round trip until one of them is fixed. Reported once for this pair of subtypes.`
        ));
    }

    /** Keys of load-hint messages already logged, so each is reported once rather than per record. */
    private static _loggedSubtypeLoadHintMessages = new Set<string>();

    /** Runs `log` the first time `key` is seen (case-insensitively), and not again until the caches are cleared. */
    private static logSubtypeLoadHintOnce(key: string, log: () => void): void {
        const normalizedKey = key.toLowerCase();
        if (BaseEntity._loggedSubtypeLoadHintMessages.has(normalizedKey)) {
            return;
        }
        BaseEntity._loggedSubtypeLoadHintMessages.add(normalizedKey);
        log();
    }

    private static errorText(e: unknown): string {
        return e instanceof Error ? e.message : String(e);
    }

    /**
     * The create path's SubtypeSelector lookup memo, partitioned by the provider that ran the lookup and
     * then by the user it ran for. A memo shared across providers would hand provider B a row loaded
     * through provider A (another connection) or a `null` miss recorded against A's database. A memo
     * shared across users would hand one user an entity object shaped to another: an object holds only
     * the fields its own user may read, so a record loaded for an administrator carries values a
     * restricted user is denied. Keyed weakly so a request-scoped provider's memo is collected with it.
     */
    private static _subtypeLookupCache = new WeakMap<object, Map<string, Map<string, BaseEntity | null>>>();

    /** Partition key for lookups made by an entity that has no provider at all. */
    private static readonly _noProviderSubtypeKey: object = {};

    /** Normalized entity names that currently have entries stored in `_subtypeLookupCache`. */
    private static _subtypeLookupCachedEntityNames = new Set<string>();

    /** Removes cached subtype path lookup entries for `entityName` on `provider`. */
    private static invalidateSubtypeLookupCacheForEntity(provider: object | null | undefined, entityName: string): void {
        const normalized = entityName.trim().toLowerCase();
        if (!BaseEntity._subtypeLookupCachedEntityNames.has(normalized)) {
            return;
        }
        const prefix = `${normalized}|`;
        const partitions = provider ? [provider, BaseEntity._noProviderSubtypeKey] : [BaseEntity._noProviderSubtypeKey];
        for (const partition of partitions) {
            const byUser = BaseEntity._subtypeLookupCache.get(partition);
            if (!byUser) {
                continue;
            }
            for (const userCache of byUser.values()) {
                for (const key of userCache.keys()) {
                    if (key.startsWith(prefix)) {
                        userCache.delete(key);
                    }
                }
            }
        }
    }

    /**
     * The memo for one provider and user, or null when no user resolves: an entry keyed without a
     * user would be shared by every caller, so such a lookup is not memoized at all.
     */
    private static subtypeLookupCacheFor(provider: object | null | undefined, user: UserInfo | null): Map<string, BaseEntity | null> | null {
        const userKey = UserCacheKeySegment(user?.ID);
        if (userKey === null) {
            return null;
        }
        const partitionKey = provider ?? BaseEntity._noProviderSubtypeKey;
        let byUser = BaseEntity._subtypeLookupCache.get(partitionKey);
        if (!byUser) {
            byUser = new Map<string, Map<string, BaseEntity | null>>();
            BaseEntity._subtypeLookupCache.set(partitionKey, byUser);
        }
        let cache = byUser.get(userKey);
        if (!cache) {
            cache = new Map<string, BaseEntity | null>();
            byUser.set(userKey, cache);
        }
        return cache;
    }

    /** Per entity (lowercased name): the resolver asked for load hints, decided once per registration. */
    private static _subtypeLoadHintResolvers = new Map<string, SubtypeLoadHintResolverEntry>();

    /** Cached driver instances keyed by `${baseClassName.toLowerCase()}|${driverKey.toLowerCase()}`. */
    private static _subtypeDrivers = new Map<string, SubtypeDriverCacheEntry>();

    /** Memoized type-table field rules derived from entities declaring multi-segment `SubtypeSelector.Path`s. */
    private static _subtypeTypeFieldRulesCache: {
        Signature: string;
        ByTypeEntityName: Map<string, SubtypeTypeFieldRule[]>;
    } | null = null;

    /**
     * Active `(EntitySaveOptions -> WeakSet<RootEntity>)` pairs whose IS-A chain is currently inside
     * an initiating `Save()` call, preventing leaf delegation from double-reconciling the same chain
     * while allowing callers to reuse a single `EntitySaveOptions` instance across sequential or
     * concurrent saves of other records.
     */
    private static readonly _reconciledSaveChains = new WeakMap<EntitySaveOptions, WeakSet<BaseEntity>>();

    /** Per-instance async queue serializing `EnsureISAChild` and `ReconcileISAChild` calls. */
    private _isaChildOpQueue: Promise<unknown> = Promise.resolve();

    private static hasReconciledSaveChain(options: EntitySaveOptions, root: BaseEntity): boolean {
        return BaseEntity._reconciledSaveChains.get(options)?.has(root) ?? false;
    }

    private static markReconciledSaveChain(options: EntitySaveOptions, root: BaseEntity): void {
        let roots = BaseEntity._reconciledSaveChains.get(options);
        if (!roots) {
            roots = new WeakSet<BaseEntity>();
            BaseEntity._reconciledSaveChains.set(options, roots);
        }
        roots.add(root);
    }

    private static unmarkReconciledSaveChain(options: EntitySaveOptions, root: BaseEntity): void {
        BaseEntity._reconciledSaveChains.get(options)?.delete(root);
    }

    private runExclusiveISAChildOp<T>(fn: () => Promise<T>): Promise<T> {
        const next = this._isaChildOpQueue.then(fn, fn);
        this._isaChildOpQueue = next.then(
            () => undefined,
            () => undefined
        );
        return next;
    }

    /** Indexes over engine-cached arrays, keyed by the live array itself; see {@link findEngineCachedRow}. */
    private static _engineCachedRowIndexes = new WeakMap<readonly BaseEntity[], EngineCachedRowIndex>();

    /**
     * Clears the static caches IsA subtype resolution keeps: the create path's SubtypeSelector
     * lookup memo, the per-entity decision about which resolver gives load hints, cached subtype
     * drivers, derived type-table validation rules, the indexes over engine-cached rows, and the
     * record of load-hint messages already logged, so each can be reported again.
     */
    public static ClearSubtypeLookupCache(): void {
        BaseEntity._subtypeLookupCache = new WeakMap();
        BaseEntity._subtypeLookupCachedEntityNames.clear();
        BaseEntity._subtypeLoadHintResolvers.clear();
        BaseEntity._subtypeDrivers.clear();
        BaseEntity._subtypeTypeFieldRulesCache = null;
        BaseEntity._engineCachedRowIndexes = new WeakMap();
        BaseEntity._loggedSubtypeLoadHintMessages.clear();
    }

    /**
     * The declared IsA child entity named `name`, matched the way metadata lookups match names
     * (trimmed, case-insensitive), or undefined when this entity declares no such child. The one
     * lookup behind {@link ResolveSubtypeEntityName}, {@link EnsureISAChild} and load hints: the
     * create path throws on a miss, the load path logs it.
     */
    private findDeclaredChild(name: string): EntityInfo | undefined {
        return this.EntityInfo.ChildEntities?.find(c => sameEntityName(c.Name, name));
    }

    /**
     * Prospective counterpart to FindISAChildEntity.
     * Evaluates which IsA child subtype entity this record should have based on:
     * 1. Registered EntitySubtypeResolver (ClassFactory key = entity name)
     * 2. Entity.SubtypeSelector declarative FK traversal path
     * 3. Unconditional single-child IsA fallback (ChildEntities.length === 1)
     * 4. Otherwise null (no subtype)
     *
     * This is the create-time ladder, and steps 1 and 2 may query. When a record is loaded,
     * BaseEntity asks a narrower, query-free version of it for a hint instead: the resolver's
     * `ResolveLoadHint` (not `Resolve`) when its class overrides it, the selector only when it sets
     * `UseForLoadedRecords` and only through rows that loaded `BaseEngine` caches hold, and never
     * step 3.
     *
     * @see plans/sync-composition-axes.md
     */
    public async ResolveSubtypeEntityName(): Promise<string | null> {
        if (!this.EntityInfo.IsParentType || !this.EntityInfo.ChildEntities || this.EntityInfo.ChildEntities.length === 0) {
            return null;
        }

        // 1. Registered resolver override
        const reg = MJGlobal.Instance.ClassFactory.GetRegistration(EntitySubtypeResolver, this.EntityInfo.Name);
        if (reg) {
            const resolution = MJGlobal.Instance.ClassFactory.TryCreateInstance<EntitySubtypeResolver>(
                EntitySubtypeResolver,
                this.EntityInfo.Name
            );
            if (resolution.Resolved && resolution.Instance) {
                const raw = resolution.Instance.Resolve(this);
                const candidate = raw instanceof Promise ? await raw : raw;
                if (candidate != null && candidate.trim() !== '') {
                    const match = this.findDeclaredChild(candidate);
                    if (!match) {
                        throw new Error(
                            `EntitySubtypeResolver for '${this.EntityInfo.Name}' returned '${candidate}', which is not a declared IsA child entity of '${this.EntityInfo.Name}'.`
                        );
                    }
                    return match.Name;
                }
                return null;
            }
        }

        // 2. Entity.SubtypeSelector declarative path
        const selectorConfig = this.EntityInfo.SubtypeSelectorConfig;
        if (selectorConfig && selectorConfig.Path && selectorConfig.Path.trim() !== '') {
            const pathResult = await this.evaluateSubtypeSelectorPath(
                selectorConfig.Path.trim(),
                (entityName, pkValue) => this.getSubtypePathTargetEntity(entityName, pkValue)
            );
            if (pathResult != null && pathResult.trim() !== '') {
                const match = this.findDeclaredChild(pathResult);
                if (!match) {
                    throw new Error(
                        `SubtypeSelector path '${selectorConfig.Path}' on '${this.EntityInfo.Name}' resolved to '${pathResult}', which is not a declared IsA child entity of '${this.EntityInfo.Name}'.`
                    );
                }
                return match.Name;
            }
            return null;
        }

        // 3. Exactly one child, unconditional IsA
        if (!this.EntityInfo.AllowMultipleSubtypes && this.EntityInfo.ChildEntities.length === 1) {
            return this.EntityInfo.ChildEntities[0].Name;
        }

        // 4. Otherwise null
        return null;
    }

    /**
     * Create-safe prospective counterpart to InitializeChildEntity.
     * Unlike createAndLinkChildEntity, does NOT unlink when InnerLoad finds no row —
     * that is the create case. Idempotent. Defaults to ResolveSubtypeEntityName()
     * when no name is passed.
     *
     * A child attached by name is kept and saved while the record's type names no subtype. A child
     * chosen by resolution follows the type, and is detached when the type stops naming it.
     *
     * @param entityName Optional explicit child entity name. If omitted, resolved via ResolveSubtypeEntityName().
     * @returns The linked child BaseEntity, or null if no subtype applies.
     */
    public async EnsureISAChild(entityName?: string): Promise<BaseEntity | null> {
        return this.runExclusiveISAChildOp(() => this.ensureISAChildInternal(entityName, !entityName));
    }

    /** Attaches the child entity that subtype resolution named. See {@link EnsureISAChild}. */
    private attachResolvedISAChild(resolvedName: string): Promise<BaseEntity | null> {
        return this.runExclusiveISAChildOp(() => this.ensureISAChildInternal(resolvedName, true));
    }

    private async ensureISAChildInternal(entityName: string | undefined, prospective: boolean): Promise<BaseEntity | null> {
        if (!entityName) {
            entityName = await this.ResolveSubtypeEntityName();
        }
        if (!entityName) {
            return null;
        }

        const matchedChild = this.findDeclaredChild(entityName);
        if (!matchedChild) {
            throw new Error(`'${entityName}' is not a declared IsA child entity of '${this.EntityInfo.Name}'.`);
        }
        const resolvedName = matchedChild.Name;

        if (!this.EntityInfo.AllowMultipleSubtypes) {
            // Disjoint hierarchy
            if (this._hasUnreadableISAChild) {
                throw new Error(
                    `Entity '${this.EntityInfo.Name}' already has an existing subtype record that the current user cannot read; cannot attach '${resolvedName}'.`
                );
            }
            if (this._childEntity) {
                if (this._childEntity.EntityInfo.Name.trim().toLowerCase() === resolvedName.trim().toLowerCase()) {
                    if (!prospective) {
                        this._childAttachedProspectively = false;
                    }
                    return this._childEntity; // Idempotent
                }
                throw new Error(
                    `Entity '${this.EntityInfo.Name}' already has an attached child entity of type '${this._childEntity.EntityInfo.Name}', cannot attach '${resolvedName}' (AllowMultipleSubtypes is false).`
                );
            }

            if (!BaseEntity.isEntityObjectFactory(this.ProviderToUse)) {
                throw new Error(`Provider for '${this.EntityInfo.Name}' does not support GetEntityObject.`);
            }
            const childEntity = await this.ProviderToUse.GetEntityObject<BaseEntity>(
                resolvedName,
                this._contextCurrentUser
            );

            this.replaceChildParentChain(childEntity);
            this._childEntity = childEntity;
            this._childAttachedProspectively = prospective;

            try {
                const dirtySnapshots = this.captureChainDirtyState();
                await this.loadOrMirrorChildRow(childEntity);
                this.restoreChainDirtyState(dirtySnapshots);

                if (childEntity.EntityInfo.IsParentType) {
                    await childEntity.EnsureISAChild();
                }
            } catch (err) {
                this._childEntity = null;
                this._childAttachedProspectively = false;
                childEntity._parentEntity = null;
                throw err;
            }

            return childEntity;
        } else {
            // Overlapping hierarchy (AllowMultipleSubtypes = true):
            // Defer recording `_childEntities` until after GetEntityObject and loadOrMirrorChildRow succeed.
            if (!BaseEntity.isEntityObjectFactory(this.ProviderToUse)) {
                throw new Error(`Provider for '${this.EntityInfo.Name}' does not support GetEntityObject.`);
            }
            const childEntity = await this.ProviderToUse.GetEntityObject<BaseEntity>(
                resolvedName,
                this._contextCurrentUser
            );
            this.replaceChildParentChain(childEntity);

            try {
                const dirtySnapshots = this.captureChainDirtyState();
                await this.loadOrMirrorChildRow(childEntity);
                this.restoreChainDirtyState(dirtySnapshots);

                if (childEntity.EntityInfo.IsParentType) {
                    await childEntity.EnsureISAChild();
                }
            } catch (err) {
                childEntity._parentEntity = null;
                throw err;
            }

            if (!this._childEntities) {
                this._childEntities = [];
            }
            if (!this._childEntities.some(c => c.entityName.trim().toLowerCase() === resolvedName.trim().toLowerCase())) {
                this._childEntities.push({ entityName: resolvedName });
            }

            return childEntity;
        }
    }

    /**
     * A new parent's child is new too: there is no row to read, so copy the parent's keys.
     * A saved parent still reads (promotion's usual answer is "no row"), and that miss is not
     * an error — the same way a subtype-hint probe treats an empty read (MJ#4859).
     */
    private async loadOrMirrorChildRow(childEntity: BaseEntity): Promise<void> {
        if (this.IsSaved && this.PrimaryKey?.HasValue) {
            const loaded = await this.loadChildRowQuietly(childEntity);
            if (!loaded) {
                this.mirrorSharedKeysToChild(childEntity);
            }
            return;
        }
        this.mirrorSharedKeysToChild(childEntity);
    }

    /** Loads the child by the shared key. An empty result is an answer, not a logged error. */
    private async loadChildRowQuietly(childEntity: BaseEntity): Promise<boolean> {
        const probe: SubtypeHintProbe = { RowReadFailed: false };
        childEntity._subtypeHintProbe = probe;
        childEntity._skipParentChainHydration = true;
        try {
            return await childEntity.InnerLoad(this.PrimaryKey);
        } finally {
            childEntity._subtypeHintProbe = null;
            childEntity._skipParentChainHydration = false;
        }
    }

    private mirrorSharedKeysToChild(childEntity: BaseEntity): void {
        const parentPks = this.EntityInfo.PrimaryKeys;
        if (!parentPks || parentPks.length === 0) return;
        for (const pk of parentPks) {
            const val = this.Get(pk.Name);
            if (val != null) {
                childEntity.mirrorSharedKey(pk.Name, val);
            }
        }
    }

    /**
     * Walks a `SubtypeSelector` path from this record to the column holding the subtype's entity
     * name, and returns that column's value, or null when a hop's foreign key is empty, a target
     * isn't found, or the terminal value is empty.
     *
     * @param path The dotted path, e.g. `ProductTypeID.ProductExtensionEntity`.
     * @param findTarget Finds the record a foreign key points at. Create time passes a finder that
     *   may query; load time passes one that reads engine caches only, so a hop missing from them
     *   ends the walk with null instead of a query.
     * @throws When the path doesn't fit this entity's metadata (a field isn't found, or a hop isn't
     *   a foreign key).
     */
    private async evaluateSubtypeSelectorPath(
        path: string,
        findTarget: (entityName: string, pkValue: unknown) => BaseEntity | null | Promise<BaseEntity | null>
    ): Promise<string | null> {
        const segments = path.split('.').map(s => s.trim()).filter(Boolean);
        if (segments.length === 0) return null;

        let currentEntity: BaseEntity = this;
        let currentEntityInfo: EntityInfo = this.EntityInfo;
        const actingUser = this.resolveActiveUserOrNull();

        for (let i = 0; i < segments.length - 1; i++) {
            const fieldName = segments[i];
            const fieldInfo = currentEntityInfo.Fields.find(
                f => f.Name.trim().toLowerCase() === fieldName.toLowerCase()
            );
            if (!fieldInfo) {
                throw new Error(
                    `Invalid SubtypeSelector path '${path}' on '${this.EntityInfo.Name}': field '${fieldName}' was not found on entity '${currentEntityInfo.Name}'.`
                );
            }

            if (!this.subtypeSelectorMayRead(currentEntity, fieldInfo.Name, actingUser)) {
                return null; // a hop the user may not read gives no subtype, as a denied name field gives no name
            }
            const fkValue = currentEntity.Get(fieldInfo.Name);
            if (fkValue == null || fkValue === '') {
                return null;
            }

            const relatedEntityName = fieldInfo.RelatedEntity;
            if (!relatedEntityName) {
                throw new Error(
                    `Invalid SubtypeSelector path '${path}' on '${this.EntityInfo.Name}': field '${fieldName}' on entity '${currentEntityInfo.Name}' is not a foreign key relationship.`
                );
            }

            const targetEntity = await findTarget(relatedEntityName, fkValue);
            if (!targetEntity) {
                return null;
            }

            currentEntity = targetEntity;
            currentEntityInfo = targetEntity.EntityInfo;
        }

        const terminalSegment = segments[segments.length - 1];
        const terminalField = currentEntityInfo.Fields.find(
            f => f.Name.trim().toLowerCase() === terminalSegment.toLowerCase()
        );
        if (!terminalField) {
            throw new Error(
                `Invalid SubtypeSelector path '${path}' on '${this.EntityInfo.Name}': terminal field '${terminalSegment}' was not found on entity '${currentEntityInfo.Name}'.`
            );
        }

        if (!this.subtypeSelectorMayRead(currentEntity, terminalField.Name, actingUser)) {
            return null;
        }
        const terminalValue = currentEntity.Get(terminalField.Name);
        if (terminalValue == null || typeof terminalValue !== 'string' || terminalValue.trim() === '') {
            return null;
        }

        return terminalValue.trim();
    }

    /**
     * Whether a `SubtypeSelector` hop may read `fieldName` on `record`, which is this record or
     * one the path reached. Both the record's own user and the user resolving the subtype must be
     * allowed: a record reached through an engine cache was loaded as the system user and holds
     * every column, so its own answer says nothing about the acting user.
     */
    private subtypeSelectorMayRead(record: BaseEntity, fieldName: string, actingUser: UserInfo | null): boolean {
        if (!record.IsFieldReadableByActiveUser(fieldName)) {
            return false;
        }
        return record === this || !actingUser || record.EntityInfo.IsFieldReadableByUser(fieldName, actingUser);
    }

    /**
     * Synchronous counterpart of {@link evaluateSubtypeSelectorPath} for hooks that cannot await
     * (`OnFieldChanged`, synchronous `Validate()`, and cache-hot UI driver checks). Walks hops
     * strictly through `findTargetSync` and returns `null` when any hop misses memory.
     */
    private evaluateSubtypeSelectorPathSync(
        path: string,
        findTargetSync: (entityName: string, pkValue: unknown) => BaseEntity | null
    ): string | null {
        const segments = path.split('.').map(s => s.trim()).filter(Boolean);
        if (segments.length === 0) return null;

        let currentEntity: BaseEntity = this;
        let currentEntityInfo: EntityInfo = this.EntityInfo;
        const actingUser = this.resolveActiveUserOrNull();

        for (let i = 0; i < segments.length - 1; i++) {
            const fieldName = segments[i];
            const fieldInfo = currentEntityInfo.Fields.find(
                f => f.Name.trim().toLowerCase() === fieldName.toLowerCase()
            );
            if (!fieldInfo) {
                return null;
            }
            if (!this.subtypeSelectorMayRead(currentEntity, fieldInfo.Name, actingUser)) {
                return null;
            }
            const fkValue = currentEntity.Get(fieldInfo.Name);
            if (fkValue == null || fkValue === '') {
                return null;
            }
            const relatedEntityName = fieldInfo.RelatedEntity;
            if (!relatedEntityName) {
                return null;
            }
            const targetEntity = findTargetSync(relatedEntityName, fkValue);
            if (!targetEntity) {
                return null;
            }
            currentEntity = targetEntity;
            currentEntityInfo = targetEntity.EntityInfo;
        }

        const terminalSegment = segments[segments.length - 1];
        const terminalField = currentEntityInfo.Fields.find(
            f => f.Name.trim().toLowerCase() === terminalSegment.toLowerCase()
        );
        if (!terminalField) {
            return null;
        }
        if (!this.subtypeSelectorMayRead(currentEntity, terminalField.Name, actingUser)) {
            return null;
        }
        const terminalValue = currentEntity.Get(terminalField.Name);
        if (terminalValue == null || typeof terminalValue !== 'string' || terminalValue.trim() === '') {
            return null;
        }
        return terminalValue.trim();
    }

    private findSubtypePathTargetSync(entityName: string, pkValue: unknown): BaseEntity | null {
        const engineHit = BaseEntity.findSubtypePathTargetInEngineCache(entityName, pkValue);
        if (engineHit) {
            return engineHit;
        }
        const cacheKey = `${entityName.trim().toLowerCase()}|${String(pkValue).trim().toLowerCase()}`;
        const provider = this.ProviderToUse as unknown as IMetadataProvider;
        const lookupCache = BaseEntity.subtypeLookupCacheFor(provider, this.resolveActiveUserOrNull());
        if (lookupCache?.has(cacheKey)) {
            return lookupCache.get(cacheKey) ?? null;
        }
        return null;
    }

    /**
     * Reconciles this disjoint parent's attached IS-A child against {@link ResolveSubtypeEntityName}.
     *
     * Unlike {@link EnsureISAChild}, which throws if a different child is already attached,
     * `ReconcileISAChild` cleanly replaces an **unsaved** prospective child when the user changes
     * the record's type before its first save (for example, inside an Angular form with
     * `FoldIntoForm: true`). If a **saved** child is already attached, `ReconcileISAChild` leaves
     * it intact so `Save()` can enforce `OnSubtypeChange` (`'Refuse'` or `'Replace'`).
     */
    public async ReconcileISAChild(): Promise<BaseEntity | null> {
        return this.runExclusiveISAChildOp(() => this.reconcileISAChildInternal());
    }

    private async reconcileISAChildInternal(): Promise<BaseEntity | null> {
        if (!this.EntityInfo.IsParentType || this.EntityInfo.AllowMultipleSubtypes) {
            return null;
        }
        if (this._hasUnreadableISAChild) {
            return null;
        }
        const resolvedName = await this.ResolveSubtypeEntityName();
        if (this._childEntity) {
            if (resolvedName && sameEntityName(this._childEntity.EntityInfo.Name, resolvedName)) {
                if (this._childEntity.EntityInfo.IsParentType) {
                    await this._childEntity.ReconcileISAChild();
                }
                return this._childEntity;
            }
            if (this._childEntity.IsSaved) {
                return this._childEntity;
            }
            if (this.shouldDetachUnsavedChild(resolvedName)) {
                this.detachUnsavedChildSubtree();
            } else {
                return this._childEntity;
            }
        }
        if (!resolvedName) {
            return null;
        }
        const ensured = await this.ensureISAChildInternal(resolvedName, true);
        if (ensured && ensured.EntityInfo.IsParentType) {
            await ensured.ReconcileISAChild();
        }
        return ensured;
    }

    /**
     * True when the attached unsaved child doesn't fit the record's type: resolution names another
     * subtype, it chose this child and no longer names it, or the type is set to one with no subtype.
     */
    private shouldDetachUnsavedChild(resolvedName: string | null): boolean {
        if (resolvedName !== null || this._childAttachedProspectively) {
            return true;
        }
        const selectorPath = this.EntityInfo.SubtypeSelectorConfig?.Path;
        const firstHopVal = selectorPath ? this.getSubtypeSelectorFirstHopValue(selectorPath) : undefined;
        return firstHopVal !== null && firstHopVal !== undefined && firstHopVal !== '';
    }

    private detachUnsavedChildSubtree(): void {
        const child = this._childEntity;
        if (!child || child.IsSaved) {
            return;
        }
        child._parentEntity = null;
        this._childEntity = null;
        this._childAttachedProspectively = false;
    }

    private getSubtypeSelectorFirstHopField(path: string): EntityField | null {
        const firstSegment = path.split('.').map(s => s.trim()).filter(Boolean)[0];
        if (!firstSegment) {
            return null;
        }
        return this.GetFieldByName(firstSegment);
    }

    private getSubtypeSelectorFirstHopValue(path: string): unknown {
        const firstSegment = path.split('.').map(s => s.trim()).filter(Boolean)[0];
        if (!firstSegment) {
            return undefined;
        }
        const field = this.GetFieldByName(firstSegment);
        return field ? field.Value : undefined;
    }

    private isSubtypeSelectorFirstHopDirty(path: string): boolean {
        const field = this.getSubtypeSelectorFirstHopField(path);
        return Boolean(field?.Dirty);
    }

    /**
     * Resolves and caches the behavior driver configured on `EntityInfo.SubtypeSelectorConfig.Driver`
     * for this record's current type row, loading the type row if needed.
     */
    public async ResolveSubtypeDriver<TDriver extends EntitySubtypeDriverBase = EntitySubtypeDriverBase>(): Promise<TDriver | null> {
        const driverConfig = this.EntityInfo?.SubtypeSelectorConfig?.Driver;
        if (!driverConfig?.Path) {
            return null;
        }
        const driverClassKey = await this.evaluateSubtypeSelectorPath(
            driverConfig.Path,
            (entityName, pkValue) => this.getSubtypePathTargetEntity(entityName, pkValue)
        );
        if (!driverClassKey) {
            return null;
        }
        return BaseEntity.resolveSubtypeDriverByKey<TDriver>(driverConfig, driverClassKey);
    }

    /**
     * Synchronous cache-only counterpart of {@link ResolveSubtypeDriver}. Returns `null` when a hop
     * is not yet in memory or no driver class is registered for the type.
     */
    public ResolveSubtypeDriverSync<TDriver extends EntitySubtypeDriverBase = EntitySubtypeDriverBase>(): TDriver | null {
        const driverConfig = this.EntityInfo?.SubtypeSelectorConfig?.Driver;
        if (!driverConfig?.Path) {
            return null;
        }
        const driverClassKey = this.evaluateSubtypeSelectorPathSync(
            driverConfig.Path,
            (entityName, pkValue) => this.findSubtypePathTargetSync(entityName, pkValue)
        );
        if (!driverClassKey) {
            return null;
        }
        return BaseEntity.resolveSubtypeDriverByKey<TDriver>(driverConfig, driverClassKey);
    }

    /**
     * Resolves the `UIDriver` class registration key configured on `EntityInfo.SubtypeSelectorConfig.UIDriver`
     * for this record's current type row, loading the type row if needed.
     */
    public async ResolveSubtypeUIDriverName(): Promise<string | null> {
        const uiDriverConfig = this.EntityInfo?.SubtypeSelectorConfig?.UIDriver;
        if (!uiDriverConfig?.Path) {
            return null;
        }
        return this.evaluateSubtypeSelectorPath(
            uiDriverConfig.Path,
            (entityName, pkValue) => this.getSubtypePathTargetEntity(entityName, pkValue)
        );
    }

    /**
     * Synchronous cache-only counterpart of {@link ResolveSubtypeUIDriverName}.
     */
    public ResolveSubtypeUIDriverNameSync(): string | null {
        const uiDriverConfig = this.EntityInfo?.SubtypeSelectorConfig?.UIDriver;
        if (!uiDriverConfig?.Path) {
            return null;
        }
        return this.evaluateSubtypeSelectorPathSync(
            uiDriverConfig.Path,
            (entityName, pkValue) => this.findSubtypePathTargetSync(entityName, pkValue)
        );
    }

    private static resolveSubtypeDriverByKey<TDriver extends EntitySubtypeDriverBase>(
        driverConfig: IEntitySubtypeDriverConfig,
        driverClassKey: string
    ): TDriver | null {
        const baseName = driverConfig.BaseClass?.trim() || EntitySubtypeDriverBase.name;
        const cacheKey = `${baseName.toLowerCase()}|${driverClassKey.trim().toLowerCase()}`;
        const cf = MJGlobal.Instance.ClassFactory;

        const namedBaseToken: { name: string } = { name: baseName };
        const reg =
            cf.GetRegistration(namedBaseToken, driverClassKey) ??
            (baseName !== EntitySubtypeDriverBase.name
                ? cf.GetRegistration(EntitySubtypeDriverBase, driverClassKey)
                : null);

        if (!reg) {
            return null;
        }

        const cached = BaseEntity._subtypeDrivers.get(cacheKey);
        if (cached && cached.Registration === reg) {
            return cached.Driver as TDriver | null;
        }

        try {
            const Ctor = reg.SubClass as new () => EntitySubtypeDriverBase;
            const instance = new Ctor();
            BaseEntity._subtypeDrivers.set(cacheKey, { Registration: reg, Driver: instance });
            return instance as TDriver;
        } catch (err) {
            LogError(
                `SubtypeSelector.Driver: failed to construct driver '${driverClassKey}' (base '${baseName}'): ${BaseEntity.errorText(err)}`
            );
            BaseEntity._subtypeDrivers.set(cacheKey, { Registration: reg, Driver: null });
            return null;
        }
    }

    private chainHasSubtypeDriver(): boolean {
        for (let node: BaseEntity | null = this.RootEntity; node; node = node._childEntity) {
            if (node.EntityInfo?.SubtypeSelectorConfig?.Driver) {
                return true;
            }
        }
        return false;
    }

    private notifySubtypeDriversFieldChanged(fieldName: string, newValue: unknown, oldValue: unknown): void {
        if (this.IsLoading || newValue === oldValue) {
            return;
        }
        for (let node: BaseEntity | null = this.RootEntity; node; node = node._childEntity) {
            if (!node.EntityInfo?.SubtypeSelectorConfig?.Driver) {
                continue;
            }
            const driver = node.ResolveSubtypeDriverSync();
            if (driver?.OnFieldChanged) {
                driver.OnFieldChanged(node, fieldName, newValue, oldValue);
            }
        }
    }

    private validateSubtypeDriverSync(result: ValidationResult): void {
        if (!this.EntityInfo?.SubtypeSelectorConfig?.Driver) {
            return;
        }
        const driver = this.ResolveSubtypeDriverSync();
        if (!driver?.Validate) {
            return;
        }
        const maybePromise = driver.Validate(this, result, this.resolveActiveUserOrNull());
        if (maybePromise instanceof Promise) {
            maybePromise.catch((err) => {
                LogError(
                    `SubtypeSelector.Driver Validate rejected asynchronously during synchronous Validate() on '${this.EntityInfo.Name}': ${BaseEntity.errorText(err)}`
                );
            });
            const msg = `Subtype driver for '${this.EntityInfo.Name}' requires asynchronous validation; use ValidateAsync() or Save() instead of synchronous Validate().`;
            LogError(msg);
            result.Success = false;
            result.Errors.push(
                new ValidationErrorInfo(
                    this.EntityInfo.FirstPrimaryKey?.Name ?? 'ID', // first-pk-ok: fallback source field name for entity-level validation error
                    msg,
                    null,
                    ValidationErrorType.Failure
                )
            );
        }
    }

    private async validateSubtypeDriverAsync(result: ValidationResult): Promise<void> {
        if (!this.EntityInfo?.SubtypeSelectorConfig?.Driver) {
            return;
        }
        const driver = await this.ResolveSubtypeDriver();
        if (!driver?.Validate) {
            return;
        }
        await driver.Validate(this, result, this.resolveActiveUserOrNull());
    }

    private async runSubtypeDriverBeforeSave(): Promise<void> {
        if (!this.EntityInfo?.SubtypeSelectorConfig?.Driver) {
            return;
        }
        const driver = await this.ResolveSubtypeDriver();
        if (!driver?.BeforeSave) {
            return;
        }
        const outcome = await driver.BeforeSave(this, !this.IsSaved, this.resolveActiveUserOrNull());
        if (outcome === false) {
            throw new Error(`Save rejected by subtype driver for '${this.EntityInfo.Name}'`);
        }
        if (typeof outcome === 'string' && outcome.trim().length > 0) {
            throw new Error(outcome);
        }
    }

    private async runSubtypeDriverAfterSave(wasNew: boolean): Promise<void> {
        if (!this.EntityInfo?.SubtypeSelectorConfig?.Driver) {
            return;
        }
        const driver = await this.ResolveSubtypeDriver();
        if (!driver?.AfterSave) {
            return;
        }
        await driver.AfterSave(this, wasNew, this.resolveActiveUserOrNull());
    }

    /**
     * Validates that when this entity is a type table referenced by one or more parent entities'
     * `SubtypeSelector.Path` declarations, every non-empty extension-entity name stored on this row
     * is a declared IS-A child of the corresponding parent entity.
     */
    private validateSubtypeTypeRowFields(result: ValidationResult): void {
        const provider = (this.ProviderToUse as unknown as IMetadataProvider | null) ?? Metadata.Provider;
        const entities = provider?.Entities;
        if (!entities || entities.length === 0 || !this.EntityInfo?.Name) {
            return;
        }
        const rules = BaseEntity.subtypeTypeFieldRulesForEntity(entities, this.EntityInfo.Name);
        if (!rules || rules.length === 0) {
            return;
        }
        for (const rule of rules) {
            const field = this.GetFieldByName(rule.TerminalFieldName);
            if (!field) {
                continue;
            }
            const rawVal = field.Value;
            if (rawVal === null || rawVal === undefined) {
                continue;
            }
            if (typeof rawVal !== 'string') {
                continue;
            }
            const candidate = rawVal.trim();
            if (candidate.length === 0) {
                continue;
            }
            const isDeclaredChild = rule.DeclaredChildNamesLower.has(candidate.toLowerCase());
            if (!isDeclaredChild) {
                result.Errors.push(
                    new ValidationErrorInfo(
                        field.Name,
                        `'${candidate}' is not a declared IS-A child entity of '${rule.ParentEntity.Name}' (referenced via SubtypeSelector '${rule.SelectorPath}').`,
                        rawVal,
                        ValidationErrorType.Failure
                    )
                );
                result.Success = false;
            }
        }
    }

    private static subtypeTypeFieldRulesForEntity(
        entities: readonly EntityInfo[],
        entityName: string
    ): SubtypeTypeFieldRule[] | undefined {
        let sigParts: string[] | null = null;
        for (let i = 0; i < entities.length; i++) {
            const ent = entities[i];
            if (ent.SubtypeSelector) {
                (sigParts ??= []).push(`${ent.ID}:${ent.SubtypeSelector}:${ent.ChildEntities?.length ?? 0}`);
            }
        }
        if (!sigParts) {
            return undefined;
        }
        const signature = `${entities.length}|${sigParts.join('||')}`;
        if (!BaseEntity._subtypeTypeFieldRulesCache || BaseEntity._subtypeTypeFieldRulesCache.Signature !== signature) {
            const byTypeEntity = new Map<string, SubtypeTypeFieldRule[]>();
            const childNamesByParentId = new Map<string, Set<string>>();
            for (const ent of entities) {
                if (!ent.ParentID || !ent.Name) {
                    continue;
                }
                const parentKey = NormalizeUUID(ent.ParentID);
                let set = childNamesByParentId.get(parentKey);
                if (!set) {
                    set = new Set<string>();
                    childNamesByParentId.set(parentKey, set);
                }
                set.add(ent.Name.trim().toLowerCase());
            }
            for (const parentEntity of entities) {
                const selector = parentEntity.SubtypeSelectorConfig;
                if (!selector?.Path) {
                    continue;
                }
                const segments = selector.Path.split('.').map(s => s.trim()).filter(Boolean);
                if (segments.length < 2) {
                    continue;
                }
                let currentInfo: EntityInfo | undefined = parentEntity;
                for (let sIdx = 0; sIdx < segments.length - 1 && currentInfo; sIdx++) {
                    const hopField = currentInfo.Fields.find(
                        f => f.Name.trim().toLowerCase() === segments[sIdx].toLowerCase()
                    );
                    if (!hopField?.RelatedEntity) {
                        currentInfo = undefined;
                        break;
                    }
                    currentInfo = entities.find(e => sameEntityName(e.Name, hopField.RelatedEntity));
                }
                const terminalSegment = segments[segments.length - 1];
                const terminalField = currentInfo?.Fields.find(
                    f => f.Name.trim().toLowerCase() === terminalSegment.toLowerCase()
                );
                if (currentInfo && terminalField) {
                    const declaredChildNamesLower = new Set<string>(
                        childNamesByParentId.get(NormalizeUUID(parentEntity.ID)) ?? []
                    );
                    for (const child of parentEntity.ChildEntities ?? []) {
                        if (child.Name) {
                            declaredChildNamesLower.add(child.Name.trim().toLowerCase());
                        }
                    }
                    const key = currentInfo.Name.trim().toLowerCase();
                    let list = byTypeEntity.get(key);
                    if (!list) {
                        list = [];
                        byTypeEntity.set(key, list);
                    }
                    list.push({
                        TerminalFieldName: terminalField.Name,
                        ParentEntity: parentEntity,
                        SelectorPath: selector.Path,
                        DeclaredChildNamesLower: declaredChildNamesLower,
                    });
                }
            }
            BaseEntity._subtypeTypeFieldRulesCache = {
                Signature: signature,
                ByTypeEntityName: byTypeEntity,
            };
        }
        return BaseEntity._subtypeTypeFieldRulesCache.ByTypeEntityName.get(entityName.trim().toLowerCase());
    }

    private async getSubtypePathTargetEntity(entityName: string, pkValue: unknown): Promise<BaseEntity | null> {
        const normalizedEntityName = entityName.trim().toLowerCase();
        const cacheKey = `${normalizedEntityName}|${String(pkValue).trim().toLowerCase()}`;
        const provider = this.ProviderToUse as unknown as IMetadataProvider;
        const lookupCache = BaseEntity.subtypeLookupCacheFor(provider, this.resolveActiveUserOrNull());
        if (lookupCache?.has(cacheKey)) {
            return lookupCache.get(cacheKey) ?? null;
        }
        const lookup = await this.findSubtypePathTarget(provider, entityName, pkValue);
        if (lookup.cacheable && lookupCache) {
            lookupCache.set(cacheKey, lookup.entity);
            BaseEntity._subtypeLookupCachedEntityNames.add(normalizedEntityName);
        }
        return lookup.entity;
    }

    /**
     * Finds the record a create-time `SubtypeSelector` hop points at: in a loaded engine cache
     * first, then by loading it through the provider for this record's user. Marks transient
     * load failures as non-cacheable so subsequent lookups retry.
     */
    private async findSubtypePathTarget(
        provider: IMetadataProvider,
        entityName: string,
        pkValue: unknown
    ): Promise<{ entity: BaseEntity | null; cacheable: boolean }> {
        const cached = BaseEntity.findSubtypePathTargetInEngineCache(entityName, pkValue);
        if (cached) {
            return { entity: cached, cacheable: false };
        }
        if (!provider?.GetEntityObject) {
            return { entity: null, cacheable: false };
        }
        try {
            const targetObj = await provider.GetEntityObject<BaseEntity>(entityName, this._contextCurrentUser);
            if (!targetObj) {
                return { entity: null, cacheable: false };
            }
            let key: CompositeKey;
            if (pkValue instanceof CompositeKey) {
                key = pkValue;
            } else {
                key = new CompositeKey();
                const pkName = targetObj.FirstPrimaryKey.Name; // first-pk-ok: FK target — pkValue is one SubtypeSelector FK column's value
                key.KeyValuePairs.push(new KeyValuePair(pkName, pkValue));
            }
            return (await targetObj.InnerLoad(key))
                ? { entity: targetObj, cacheable: true }
                : { entity: null, cacheable: true };
        } catch {
            return { entity: null, cacheable: false };
        }
    }

    /**
     * Finds the record a `SubtypeSelector` hop points at among the entity objects that loaded
     * `BaseEngine` caches (or the active `RunViews` batch) already hold. Never queries, and never
     * reads the create path's memo, whose entries can outlive a change to the row: engine caches
     * are kept current by entity events.
     *
     * `pkValue` is one foreign-key column's value, matched against the first primary key of the
     * cached rows' entity the way UUIDs compare (trimmed, case-insensitive).
     *
     * @returns The cached record, or null when no loaded engine holds it as an entity object.
     */
    private static findSubtypePathTargetInEngineCache(
        entityName: string,
        pkValue: unknown,
        batchUnfilteredCache?: ReadonlyMap<string, ReadonlyArray<BaseEntity | Record<string, unknown>>>
    ): BaseEntity | null {
        const key = NormalizeUUID(String(pkValue));
        for (const match of BaseEngineRegistry.Instance.FindCachedEntity(entityName)) {
            const found = BaseEntity.findEngineCachedRow(match.records, key);
            if (found) {
                return found;
            }
        }
        const batchRecords = batchUnfilteredCache?.get(entityName.trim().toLowerCase());
        if (batchRecords) {
            const found = BaseEntity.findEngineCachedRow(batchRecords as readonly BaseEntity[], key);
            if (found) {
                return found;
            }
        }
        return null;
    }

    /**
     * Finds the row whose key is `key` in an engine's live cached array through an index over the
     * array, not a scan per lookup. Keys are read with `Get()`, which leaves the rows an engine holds
     * in raw mode unhydrated.
     *
     * The array is the engine's own and changes under the index: a refresh replaces it, and a save,
     * delete or remote invalidation pushes a row, splices one out, or swaps one for a copy with the
     * same key. So the index is keyed by the array itself, and rebuilt when the array's length or
     * last element differs from when it was built, which every added or removed row changes. A hit
     * is checked against the row now at that position, and a row that moved makes the index rebuild
     * before the answer is trusted. A key that isn't indexed is a miss, which gives no hint on load
     * and falls back to a query at create time, as for a row no engine caches.
     */
    private static findEngineCachedRow(records: readonly BaseEntity[], key: string): BaseEntity | null {
        let index = BaseEntity.currentEngineCachedRowIndex(records);
        let position = index.Positions.get(key);
        if (position !== undefined && BaseEntity.engineCachedRowKey(records[position], index.KeyField) !== key) {
            index = BaseEntity.buildEngineCachedRowIndex(records);
            position = index.Positions.get(key);
        }
        return position === undefined ? null : records[position];
    }

    /** The index over `records`, rebuilt when the array's length or last element changed since it was built. */
    private static currentEngineCachedRowIndex(records: readonly BaseEntity[]): EngineCachedRowIndex {
        const index = BaseEntity._engineCachedRowIndexes.get(records);
        if (index && index.Length === records.length && index.LastRow === records[records.length - 1]) {
            return index;
        }
        return BaseEntity.buildEngineCachedRowIndex(records);
    }

    /** Indexes `records` by key. Anything that isn't an entity object (a `'simple'` cache holds plain rows) is skipped. */
    private static buildEngineCachedRowIndex(records: readonly BaseEntity[]): EngineCachedRowIndex {
        const firstEntityRow = records.find(r => typeof r?.Get === 'function');
        const keyField = firstEntityRow?.EntityInfo?.FirstPrimaryKey?.Name ?? null; // first-pk-ok: FK target — a SubtypeSelector hop's foreign key holds one key value
        const positions = new Map<string, number>();
        for (let i = 0; i < records.length; i++) {
            const rowKey = BaseEntity.engineCachedRowKey(records[i], keyField);
            if (rowKey !== null && !positions.has(rowKey)) {
                positions.set(rowKey, i);
            }
        }
        const index: EngineCachedRowIndex = {
            Length: records.length,
            LastRow: records[records.length - 1],
            KeyField: keyField,
            Positions: positions,
        };
        BaseEntity._engineCachedRowIndexes.set(records, index);
        return index;
    }

    /** A cached row's key, normalized with `NormalizeUUID`; null for a row that isn't an entity object or has no key value. */
    private static engineCachedRowKey(row: BaseEntity | undefined, keyField: string | null): string | null {
        if (!keyField || typeof row?.Get !== 'function') {
            return null;
        }
        const value: unknown = row.Get(keyField);
        return value == null ? null : NormalizeUUID(String(value));
    }

    private captureChainDirtyState(): Array<{ entity: BaseEntity; dirtyFields: Array<{ name: string; value: unknown }> }> {
        const snapshots: Array<{ entity: BaseEntity; dirtyFields: Array<{ name: string; value: unknown }> }> = [];
        let curr: BaseEntity | null = this;
        while (curr) {
            const dirtyFields = curr.Fields.filter(f => f.Dirty).map(f => ({
                name: f.Name,
                value: f.Value,
            }));
            if (dirtyFields.length > 0) {
                snapshots.push({ entity: curr, dirtyFields });
            }
            curr = curr._parentEntity;
        }
        return snapshots;
    }

    private restoreChainDirtyState(snapshots: Array<{ entity: BaseEntity; dirtyFields: Array<{ name: string; value: unknown }> }>): void {
        for (const snap of snapshots) {
            for (const df of snap.dirtyFields) {
                snap.entity.Set(df.name, df.value);
            }
        }
    }

    /**
     * Replaces the child entity's auto-initialized parent chain with references
     * to our existing chain. This ensures all entities in the IS-A hierarchy
     * share the SAME object instances, keeping dirty state, PK values, and
     * field values in sync.
     *
     * Walks the child's parent chain and our own chain in lockstep, replacing
     * each child-chain parent with the corresponding entity from our chain.
     */
    private replaceChildParentChain(childEntity: BaseEntity): void {
        // The child was just created via GetEntityObject, which called
        // InitializeParentEntity() and built a SEPARATE parent chain.
        // We need to swap in our existing instances.
        //
        // childEntity._parentEntity points to a new instance of OUR entity type.
        // Replace it with `this`, then walk upward replacing each parent.

        let childParent = childEntity._parentEntity;
        let ourInstance: BaseEntity | null = this;

        if (!childParent) {
            childEntity._parentEntity = this;
            return;
        }

        while (childParent && ourInstance) {
            // Replace the child's parent reference with our shared instance
            if (childParent === childEntity._parentEntity) {
                childEntity._parentEntity = ourInstance;
            } else {
                // For deeper levels, walk the chain we just rewired
                let walker: BaseEntity | null = childEntity._parentEntity;
                while (walker && walker._parentEntity !== childParent) {
                    walker = walker._parentEntity;
                }
                if (walker) {
                    walker._parentEntity = ourInstance;
                }
            }
            childParent = childParent._parentEntity;
            ourInstance = ourInstance._parentEntity;
        }
    }

    /**
     * Returns the leaf (most-derived) entity in the IS-A chain, walking
     * downward through child references. Returns `this` if no child exists.
     *
     * For overlapping subtype parents (AllowMultipleSubtypes = true), returns
     * `this` because there is no single child chain to follow — the parent
     * is the leaf from its own perspective.
     */
    get LeafEntity(): BaseEntity {
        let current: BaseEntity = this;
        while (current._childEntity) {
            // Stop at overlapping parents — they don't chain to a single child
            if (current.EntityInfo?.AllowMultipleSubtypes && current._childEntities !== null) {
                break;
            }
            current = current._childEntity;
        }
        return current;
    }

    /**
     * Returns the root (least-derived) entity in the IS-A chain, walking
     * upward through parent references. Returns `this` if no parent exists.
     */
    get RootEntity(): BaseEntity {
        let current: BaseEntity = this;
        while (current._parentEntity) {
            current = current._parentEntity;
        }
        return current;
    }

    /**
     * Resets this entity to a pristine state and populates it from the provided data object.
     *
     * Unlike {@link SetMany}, which incrementally updates existing field values, `Hydrate()`
     * first resets ALL internal state — fields, composite key cache, loaded/saved flags —
     * then populates from the provided data as if loading a fresh record from the database.
     *
     * This is critical for IS-A (table-per-type) inheritance: when a child entity loads
     * its record, parent entities in the chain must be fully reset and re-populated from
     * the child's view data, including the shared primary key. After `init()`, each
     * EntityField's `_NeverSet` flag is `true`, allowing even ReadOnly PK fields to be
     * set exactly once via `SetMany`.
     *
     * After population, entities are automatically marked as saved/loaded when all PK
     * values are present (via {@link UpdateSavedStateFromPrimaryKeys}).
     *
     * The parent chain is handled recursively: if this entity has an IS-A parent, the
     * parent is hydrated first (deepest ancestor first). Each level only receives the
     * fields it owns — a child's view row is the union of every ancestor plus its own
     * columns, and passing that whole row to the parent used to trip
     * `WarningManager` ("fields were not found in entity definitions") for every
     * child-only column. That is how loading `Accounting Company Profiles` as
     * entity objects produced a `MJ: Companies` missing-field dump at MJAPI boot.
     *
     * @param data - A plain object whose properties map to field names on this entity
     *               (and potentially parent entities in the IS-A chain).
     */
    public Hydrate(data: Record<string, unknown>): void {
        this._lifecycleEpoch++;
        this.clearProvenanceContexts();
        this.discardJSONFieldObjects();
        // Field security: denied values never enter this object (see narrowHydrationSource).
        data = this.narrowHydrationSource(data);

        // Recursively hydrate parent entities first (deepest ancestor resets first).
        if (this._parentEntity) {
            this._parentEntity.Hydrate(data);
        }

        // Populate this entity's fields in place without destroying hydrated EntityField instances
        // or invalidating _fieldCache / _codeNameCache. Parent chain was already hydrated above.
        this.resetAndApplyOwnedFieldsInPlace(
            data as Record<string, string | number | boolean | Date | object | null | undefined>,
            false
        );
        this.rebaselineInFlightSave(this._fields);
    }

    /**
     * Resets transient record state and applies `fieldData` to this entity's own fields in a
     * single pass over `this._fields`, reusing existing `EntityField` instances and preserving
     * `_fieldCache` / `_codeNameCache` when already hydrated.
     */
    private resetAndApplyOwnedFieldsInPlace(
        fieldData: Record<string, string | number | boolean | Date | object | null | undefined>,
        syncParentChain: boolean = true,
        preserveResultHistory: boolean = false,
        preSaveFieldSnapshot: InFlightSaveBaseline | null = null,
        preserveDirtyParentFields: boolean = false
    ): void {
        this._finalizeGeneration++;
        this._compositeKey = null;
        if (!preserveResultHistory) {
            this._resultHistory = [];
        }
        this._recordLoaded = false;
        this._everSaved = false;
        this._raw = null;
        this._rawConverted = null;

        this.hydrateFieldsIfNeeded();

        if (!fieldData || typeof fieldData !== 'object' || Array.isArray(fieldData)) {
            for (let i = 0; i < this._fields.length; i++) {
                const field = this._fields[i];
                field.ResetForInPlaceHydration();
                field.ClearAsNotLoaded();
            }
            return;
        }

        type FieldDataVal = string | number | boolean | Date | object | null | undefined;
        let normalizedMap: Map<string, { key: string; val: FieldDataVal }> | null = null;
        let sharedParentMirrors: Record<string, FieldDataVal> | null = null;
        const parentFieldNames = syncParentChain && this._parentEntity ? this._parentEntityFieldNames : null;

        this._applyingSaveResult = true;
        try {
            for (let i = 0; i < this._fields.length; i++) {
                const field = this._fields[i];
                const match = BaseEntity.findOwnedFieldValueInSource(field, fieldData, () => {
                    if (normalizedMap === null) {
                        normalizedMap = BaseEntity.buildNormalizedHydrationMap(fieldData);
                    }
                    return normalizedMap;
                });

                const preField = preSaveFieldSnapshot?.get(field);
                const editedInFlight =
                    preField !== undefined &&
                    !field.ReadOnly &&
                    (field.NotLoaded !== preField.notLoaded || !BaseEntity.valuesEqualForConcurrentSave(field.Value, preField.value));
                const concurrentValue = editedInFlight ? field.Value : undefined;
                const concurrentNotLoaded = editedInFlight ? field.NotLoaded : false;

                field.ResetForInPlaceHydration();
                if (match.found) {
                    this.setFieldValue(field, match.val);
                    field.ResetOldValue();
                    if (parentFieldNames) {
                        if (parentFieldNames.has(match.key)) {
                            (sharedParentMirrors ??= {})[match.key] = match.val;
                        } else if (parentFieldNames.has(field.Name)) {
                            (sharedParentMirrors ??= {})[field.Name] = match.val;
                        }
                    }
                } else {
                    field.ClearAsNotLoaded();
                }

                if (editedInFlight && !concurrentNotLoaded) {
                    this.setFieldValue(field, concurrentValue);
                }
            }
        } finally {
            this._applyingSaveResult = false;
        }

        if (parentFieldNames) {
            for (const parentFieldName of parentFieldNames) {
                if (sharedParentMirrors && BaseEntity.ownValuePresent(sharedParentMirrors, parentFieldName)) {
                    continue;
                }
                if (BaseEntity.ownValuePresent(fieldData, parentFieldName)) {
                    (sharedParentMirrors ??= {})[parentFieldName] = fieldData[parentFieldName];
                }
            }
        }

        if (sharedParentMirrors && this._parentEntity) {
            this._parentEntity.syncHydratedFieldsFromChild(sharedParentMirrors, preserveDirtyParentFields);
        }

        this.updateSavedStateFromPrimaryKeys();
    }

    /**
     * Records that a load, not the user, put the current value in the given fields, so a save in
     * flight does not keep them as edits.
     */
    private rebaselineInFlightSave(fields: EntityField[]): void {
        for (const field of fields) {
            this._inFlightSaveBaseline?.set(field, { value: field.Value, notLoaded: field.NotLoaded });
        }
    }

    private static valuesEqualForConcurrentSave(a: unknown, b: unknown): boolean {
        if (Object.is(a, b)) {
            return true;
        }
        if (a instanceof Date && b instanceof Date) {
            return Object.is(a.getTime(), b.getTime());
        }
        return false;
    }

    /**
     * Authoritatively applies post-save/hydrated field values forwarded from a child entity onto
     * this IS-A ancestor and recursively up its own `_parentEntity` chain.
     *
     * Unlike `SetMany`, resets each matched field's hydration flags (`_neverSet`, `_notLoaded`)
     * before applying the value and invalidates `_compositeKey` when any primary key is updated.
     * This ensures server-minted primary keys and server-populated read-only fields returned by a
     * leaf IS-A mutation (after `IsParentEntitySave` finalized the parent in memory with a
     * client-minted key) propagate cleanly through every ancestor in an N-level chain while
     * leaving ancestor-only columns absent from `fields` untouched.
     */
    private syncHydratedFieldsFromChild(
        fields: Record<string, string | number | boolean | Date | object | null | undefined>,
        preserveDirtyFields: boolean = false
    ): void {
        const narrowed = this.narrowHydrationSource(fields);
        if (!narrowed || typeof narrowed !== 'object' || Array.isArray(narrowed)) {
            return;
        }

        this.hydrateFieldsIfNeeded();

        let appliedAny = false;
        let pkUpdated = false;
        let ancestorMirrors: Record<string, string | number | boolean | Date | object | null | undefined> | null = null;
        const parentFieldNames = this._parentEntity ? this._parentEntityFieldNames : null;

        this._applyingSaveResult = true;
        try {
            for (const key of Object.keys(narrowed)) {
                const val = narrowed[key];
                if (val === undefined) {
                    continue;
                }
                const field = this.GetFieldByName(key) ?? this.GetFieldByCodeName(key);
                if (field) {
                    const preserveEdit = preserveDirtyFields && field.Dirty && !field.ReadOnly;
                    const concurrentValue = preserveEdit ? field.Value : undefined;
                    field.ResetForInPlaceHydration();
                    this.setFieldValue(field, val);
                    field.ResetOldValue();
                    if (preserveEdit) {
                        this.setFieldValue(field, concurrentValue);
                    }
                    appliedAny = true;
                    if (field.IsPrimaryKey) {
                        pkUpdated = true;
                    }
                }
                if (parentFieldNames) {
                    if (parentFieldNames.has(key)) {
                        (ancestorMirrors ??= {})[key] = val;
                    } else if (field && parentFieldNames.has(field.Name)) {
                        (ancestorMirrors ??= {})[field.Name] = val;
                    }
                }
            }
        } finally {
            this._applyingSaveResult = false;
        }

        if (appliedAny) {
            this._finalizeGeneration++;
        }
        if (pkUpdated) {
            this._compositeKey = null;
        }

        if (ancestorMirrors && this._parentEntity) {
            this._parentEntity.syncHydratedFieldsFromChild(ancestorMirrors, preserveDirtyFields);
        }

        this.updateSavedStateFromPrimaryKeys();

        if (pkUpdated) {
            this.cacheRecordName();
        }
        if (appliedAny) {
            const latest = this.LatestResult;
            if (latest) {
                latest.NewValues = this.Fields.map(f => ({ FieldName: f.CodeName, Value: f.Value }));
            }
        }
    }

    private static findOwnedFieldValueInSource(
        field: EntityField,
        fieldData: Record<string, string | number | boolean | Date | object | null | undefined>,
        getNormalizedMap: () => Map<string, { key: string; val: string | number | boolean | Date | object | null | undefined }>
    ): { found: boolean; key: string; val: string | number | boolean | Date | object | null | undefined } {
        if (BaseEntity.ownValuePresent(fieldData, field.Name)) {
            return { found: true, key: field.Name, val: fieldData[field.Name] };
        }
        if (field.CodeName !== field.Name && BaseEntity.ownValuePresent(fieldData, field.CodeName)) {
            return { found: true, key: field.CodeName, val: fieldData[field.CodeName] };
        }
        const normalizedMap = getNormalizedMap();
        const hit =
            normalizedMap.get(field.Name.trim().toLowerCase()) ??
            (field.CodeName !== field.Name
                ? normalizedMap.get(field.CodeName.trim().toLowerCase())
                : undefined);
        if (hit !== undefined) {
            return { found: true, key: hit.key, val: hit.val };
        }
        return { found: false, key: field.Name, val: undefined };
    }

    private static buildNormalizedHydrationMap(
        fieldData: Record<string, string | number | boolean | Date | object | null | undefined>
    ): Map<string, { key: string; val: string | number | boolean | Date | object | null | undefined }> {
        const normalizedMap = new Map<string, { key: string; val: string | number | boolean | Date | object | null | undefined }>();
        const keys = Object.keys(fieldData);
        for (let kIdx = 0; kIdx < keys.length; kIdx++) {
            const k = keys[kIdx];
            const v = fieldData[k];
            if (v !== undefined) {
                normalizedMap.set(k.trim().toLowerCase(), { key: k, val: v });
            }
        }
        return normalizedMap;
    }

    /**
     * Columns on `data` that this entity actually defines (by field name or CodeName).
     * Used by {@link Hydrate} so an IS-A ancestor is not asked to SetMany its child's
     * extra view columns.
     */
    private ownedFieldsFrom(data: Record<string, unknown>): Record<string, unknown> {
        const owned: Record<string, unknown> = {};
        for (const key of Object.keys(data)) {
            if (this.GetFieldByName(key) || this.GetFieldByCodeName(key)) {
                owned[key] = data[key];
            }
        }
        return owned;
    }

    // ─── Entity Companions ──────────────────────────────────────────────────────
    //
    // Companions are named, serialisable side-channels attached to a record — most commonly
    // related-record collections. See entityCompanion.ts for the full rationale and lifecycle.

    /**
     * The companions registered on this entity, in declaration order.
     *
     * Empty for the vast majority of entities. Nothing in the save, load or validation paths does
     * any companion work when this is empty, so the feature costs nothing where it is unused.
     */
    public get Companions(): readonly EntityCompanion[] {
        return this._companions ? Array.from(this._companions.values()) : [];
    }

    /**
     * Whether this entity has any registered companions.
     *
     * Used as the fast guard on the hot paths — a single boolean check keeps single-record saves on
     * exactly the code path they took before companions existed.
     */
    public get HasCompanions(): boolean {
        return this._companions !== null && this._companions.size > 0;
    }

    /**
     * Registers a companion on this entity. Called from a subclass constructor or field
     * initialiser, normally via {@link DeclareRelatedRecords}.
     *
     * @typeParam TCompanion - The companion type.
     * @param companion - The companion to register.
     * @returns The same companion, so it can be assigned to a readonly field in one expression.
     * @throws When a companion with the same name is already registered — a duplicate name would
     *         make the wire payload ambiguous and silently drop one of the two.
     */
    protected RegisterCompanion<TCompanion extends EntityCompanion>(companion: TCompanion): TCompanion {
        if (!this._companions) {
            this._companions = new Map<string, EntityCompanion>();
        }
        if (this._companions.has(companion.Name)) {
            throw new Error(
                `BaseEntity.RegisterCompanion: '${companion.Name}' is already registered on ` +
                `${this.EntityInfo?.Name ?? this.constructor.name}. Companion names must be unique per entity.`,
            );
        }
        this._companions.set(companion.Name, companion);
        return companion;
    }

    /**
     * Looks up a registered companion by name.
     *
     * @typeParam TCompanion - The expected companion type.
     * @param name - The companion's {@link EntityCompanion.Name}.
     * @returns The companion, or `undefined` when none is registered under that name.
     */
    public GetCompanion<TCompanion extends EntityCompanion = EntityCompanion>(name: string): TCompanion | undefined {
        return this._companions?.get(name) as TCompanion | undefined;
    }

    /**
     * Declares a typed child collection on this entity and registers it as a companion.
     *
     * This is the entry point for composite entities. Call it from a field initialiser on a
     * **shared** (client + server) subclass so both tiers see the collection — a declaration that
     * exists only in a server-side class makes the collection invisible to the browser, which is
     * exactly the limitation this feature removes.
     *
     * @typeParam TChild - The child entity type.
     * @param options - The collection declaration.
     * @returns The registered collection.
     *
     * @example
     * ```typescript
     * public readonly Lines = this.DeclareRelatedRecords<OrderLineEntity>({
     *     Name: 'Lines',
     *     ChildEntity: 'MJ_BizApps_Orders: Order Lines',
     *     ForeignKey: 'OrderHeaderID',
     *     OrderBy: 'LineNumber ASC',
     *     Sequence: { Field: 'LineNumber', From: 1 },
     * });
     * ```
     */
    protected DeclareRelatedRecords<TChild extends BaseEntity = BaseEntity>(
        options: RelatedRecordCollectionOptions,
    ): RelatedRecordCollection<TChild> {
        return this.RegisterCompanion(new RelatedRecordCollection<TChild>(this, options));
    }

    /**
     * Dynamically registers a database-sourced child collection companion on this entity instance.
     * Used by generic composite persistence engines (Record Cloning, Metadata Sync) when a relationship
     * has no static collection companion declared on the generated entity class.
     *
     * Refuses duplicate names or re-registering an already existing companion.
     *
     * @typeParam TChild - The child entity type.
     * @param options - The collection declaration options.
     * @returns The registered collection companion.
     */
    public DeclareRelatedRecordsDynamic<TChild extends BaseEntity = BaseEntity>(
        options: RelatedRecordCollectionOptions,
    ): RelatedRecordCollection<TChild> {
        return this.DeclareRelatedRecords<TChild>(options);
    }

    /**
     * Declares a 1:1 embedded peer on this entity, joined by an owner-held foreign key,
     * and registers it as a companion.
     *
     * Call from a field initialiser on a **shared** (client + server) subclass — or let
     * CodeGen emit it from `EntityField.EmbeddedRecord`. The public surface is the
     * generated `{Field}_Object` getter, not this companion.
     *
     * @typeParam TEmbedded - The peer entity type.
     * @param options - The declaration.
     * @returns The registered companion.
     */
    protected DeclareEmbeddedRecord<TEmbedded extends BaseEntity = BaseEntity>(
        options: EmbeddedRecordOptions,
    ): EmbeddedRecord<TEmbedded> {
        return this.RegisterCompanion(new EmbeddedRecord<TEmbedded>(this, options));
    }

    /**
     * Constructs every declared embedded peer without `NewRecord` or `Load`.
     * Called from `GetEntityObject` after {@link InitializeParentEntity}.
     *
     * @param visited - Entity names already being constructed (cycle guard).
     */
    public async InitializeEmbeddedRecords(visited: Set<string> = new Set<string>()): Promise<void> {
        if (!this.HasCompanions) {
            return;
        }
        const embeddeds = this.Companions.filter((c): c is EmbeddedRecord => c instanceof EmbeddedRecord);
        if (embeddeds.length === 0) {
            return;
        }
        // Copy the visited set per sibling. Sharing one mutable set made two
        // embeds targeting the same entity (BillTo + ShipTo Address) throw a
        // false "cycle detected" while the first companion was still in flight.
        await Promise.all(embeddeds.map(e => e.InitializeInstance(new Set(visited))));
    }

    /**
     * Builds a related entity the way `GetEntityObject` does, minus `NewRecord` / `Load`.
     * Used by {@link EmbeddedRecord} so construction can thread a cycle-detection set.
     *
     * @typeParam T - The entity type to construct.
     * @param entityName - Metadata entity name.
     * @param visited - Cycle guard, forwarded into the new instance's own embeddeds.
     */
    public async ConstructUninitializedEntity<T extends BaseEntity>(
        entityName: string,
        visited: Set<string>,
    ): Promise<T> {
        const provider = this.ProviderToUse as unknown as IMetadataProvider;
        if (!provider) {
            throw new Error(`BaseEntity.ConstructUninitializedEntity: no provider; cannot construct '${entityName}'.`);
        }
        const entityInfo = provider.EntityByName(entityName);
        if (!entityInfo) {
            throw new Error(`BaseEntity.ConstructUninitializedEntity: entity '${entityName}' not found in metadata.`);
        }
        let instance = MJGlobal.Instance.ClassFactory.CreateInstance<T>(BaseEntity, entityName, entityInfo, provider);
        if (!instance) {
            instance = MJGlobal.Instance.ClassFactory.CreateInstance<T>(BaseEntity, null, entityInfo, provider);
        }
        if (!instance) {
            throw new Error(
                `BaseEntity.ConstructUninitializedEntity: ClassFactory could not construct '${entityName}'. ` +
                `Ensure the entity class is registered.`,
            );
        }
        // Same rebind as GetEntityObject — 1-arg subclasses drop the ClassFactory provider.
        instance.BindProvider(provider as unknown as IEntityDataProvider);
        await instance.Config(this.ContextCurrentUser);
        await instance.InitializeParentEntity();
        // Recurse so a *new* peer's own embeds are constructed (required nested
        // FKs provision on NewRecord; Ensure on the nested peer does not throw).
        // InitializeInstance skips when RelatedEntity is already on this path,
        // so a self-FK / A→B→A cycle still constructs only one extra level.
        await instance.InitializeEmbeddedRecords(visited);
        return instance;
    }

    /**
     * Serializes every registered companion that has something to send.
     *
     * Companions returning `null` are omitted entirely, so a header-only save on a composite entity
     * ships no companion payload at all and costs nothing extra on the wire.
     *
     * @param mode - `'request'` omits clean saved companions. `'result'` ships
     *               authoritative post-save state so the other tier can mark peers saved.
     * @returns The companion payloads, in declaration order.
     */
    public async SerializeCompanions(mode: EntityCompanionDeserializeMode = 'request'): Promise<EntityCompanionPayload[]> {
        if (!this.HasCompanions) {
            return [];
        }
        const payloads: EntityCompanionPayload[] = [];
        for (const companion of this.Companions) {
            const data = await companion.Serialize(mode);
            if (data !== null && data !== undefined) {
                payloads.push({ Name: companion.Name, Data: data });
            }
        }
        return payloads;
    }

    /**
     * Restores companion state from payloads produced by {@link SerializeCompanions} on the other
     * tier.
     *
     * Payloads naming a companion this entity does not declare are **ignored rather than rejected**.
     * That is deliberate: during a rolling deploy the two tiers can disagree about which companions
     * exist, and a hard failure would turn a harmless version skew into an outage. The mismatch is
     * logged so it is still visible.
     *
     * @param payloads - Companion payloads received from the other tier.
     * @param mode - Whether these payloads are an inbound request (the default) or authoritative
     *               post-save results. See {@link EntityCompanionDeserializeMode}.
     */
    public async DeserializeCompanions(
        payloads: EntityCompanionPayload[],
        mode: EntityCompanionDeserializeMode = 'request',
    ): Promise<void> {
        if (!payloads || payloads.length === 0) {
            return;
        }
        for (const payload of payloads) {
            const companion = this.GetCompanion(payload.Name);
            if (!companion) {
                LogDebug(
                    `BaseEntity.DeserializeCompanions: no companion named '${payload.Name}' on ` +
                    `${this.EntityInfo?.Name}; ignoring (tier version skew is expected during rolling deploys).`,
                );
                continue;
            }
            await companion.Deserialize(payload.Data, mode);
        }
    }

    /**
     * Stages authoritative result deserialization across all companions before mutating state.
     * Returns synchronous commit callbacks for companions supporting staged hydration.
     */
    public async PrepareResultDeserializeCompanions(
        payloads: EntityCompanionPayload[],
        snapshots?: Map<string, unknown>,
    ): Promise<Array<() => void>> {
        if (!payloads || payloads.length === 0) {
            return [];
        }
        const commits: Array<() => void> = [];
        for (const payload of payloads) {
            const companion = this.GetCompanion(payload.Name);
            if (!companion) {
                LogDebug(
                    `BaseEntity.PrepareResultDeserializeCompanions: no companion named '${payload.Name}' on ` +
                    `${this.EntityInfo?.Name}; ignoring.`,
                );
                continue;
            }
            if (companion.PrepareResultDeserialize) {
                const commit = await companion.PrepareResultDeserialize(payload.Data, snapshots?.get(companion.Name));
                commits.push(commit);
            } else {
                await companion.Deserialize(payload.Data, 'result');
            }
        }
        return commits;
    }

    private async executeGraphRemote(plan: EntitySavePlan, _options?: EntitySaveOptions): Promise<boolean> {
        let operation: BaseRemotableOperation<SaveEntityGraphInput, SaveEntityGraphOutput> | null = null;
        let preRpcSnapshot: {
            rootFields: Map<string, unknown>;
            companions: Map<string, unknown>;
        };
        let result: Awaited<ReturnType<BaseRemotableOperation<SaveEntityGraphInput, SaveEntityGraphOutput>['Execute']>>;

        try {
            operation = MJGlobal.Instance.ClassFactory.CreateInstance<
                BaseRemotableOperation<SaveEntityGraphInput, SaveEntityGraphOutput>
            >(BaseRemotableOperation, SAVE_ENTITY_GRAPH_OPERATION_KEY);

            if (!operation) {
                throw new Error(
                    `Composite save requires the '${SAVE_ENTITY_GRAPH_OPERATION_KEY}' remote operation, which is ` +
                    `not registered in this process.`,
                );
            }

            const companionSnapshots = new Map<string, unknown>();
            if (this.HasCompanions) {
                for (const companion of this.Companions) {
                    if (companion.CapturePreRpcSnapshot) {
                        companionSnapshots.set(companion.Name, companion.CapturePreRpcSnapshot());
                    }
                }
            }
            preRpcSnapshot = {
                rootFields: new Map<string, unknown>(this.Fields.map(f => [f.Name, f.Value])),
                companions: companionSnapshots,
            };

            result = await operation.Execute(
                {
                    EntityName: this.EntityInfo.Name,
                    Fields: OmitFieldsUnreadableByActiveUser(this, this.GetAll()),
                    Companions: await this.SerializeCompanions(),
                    IsExistingRecord: this.IsSaved,
                },
                { provider: this.ProviderToUse as unknown as IMetadataProvider, user: this.ActiveUser },
            );

            if (!result.Success || !result.Output?.Success) {
                const detail = result.ErrorMessage ?? result.Output?.ErrorMessage ?? 'unknown error';
                this.registerGraphFailure(detail, 'save', result.Output?.ValidationErrors, result.Output?.ConstraintViolation);
                this.RaiseEvent('graph_save', { Success: false, NodeCount: plan.NodeCount, Error: detail });
                return false;
            }
        } catch (e) {
            const detail = e instanceof Error ? e.message : String(e);
            LogError(`BaseEntity.executeGraphRemote failed for ${this.EntityInfo?.Name}: ${detail}`);
            this.registerGraphFailure(detail);
            this.RaiseEvent('graph_save', { Success: false, NodeCount: plan.NodeCount, Error: detail });
            return false;
        }

        try {
            await this.applyGraphResult(result.Output, preRpcSnapshot);
            this.RaiseEvent('graph_save', { Success: true, NodeCount: plan.NodeCount });
            return true;
        } catch (hydrationErr) {
            const detail = hydrationErr instanceof Error ? hydrationErr.message : String(hydrationErr);
            const message = `Server committed ${this.EntityInfo?.Name}, but local result hydration failed: ${detail}`;
            LogError(`BaseEntity.executeGraphRemote: ${message}`);
            this.registerGraphFailure(message);
            this.RaiseEvent('graph_save', { Success: false, NodeCount: plan.NodeCount, Error: message, ServerCommitted: true });
            return false;
        }
    }

    private async applyGraphResult(
        output: SaveEntityGraphOutput,
        preRpcSnapshot?: {
            rootFields: Map<string, unknown>;
            companions: Map<string, unknown>;
        },
    ): Promise<void> {
        const saveSubType: BaseEntityEvent['saveSubType'] = this.IsSaved ? 'update' : 'create';

        const changedFieldNames = this.dirtyFieldNames();
        const postSaveChangedFields = this.computePostSaveChangedFieldNames(saveSubType, changedFieldNames);

        // Stage companion result hydration before mutating root or any companion.
        const stagedPayloads: EntityCompanionPayload[] = [];
        const fallbackPayloads: EntityCompanionPayload[] = [];
        for (const payload of output.Companions ?? []) {
            const companion = this.GetCompanion(payload.Name);
            if (!companion) {
                continue;
            }
            if (companion.PrepareResultDeserialize) {
                stagedPayloads.push(payload);
            } else {
                fallbackPayloads.push(payload);
            }
        }
        const stagedCommits = await this.PrepareResultDeserializeCompanions(stagedPayloads, preRpcSnapshot?.companions);

        // Identify root fields concurrently edited during the RPC await.
        const concurrentRootEdits: Array<{ name: string; value: unknown }> = [];
        if (preRpcSnapshot) {
            for (const f of this.Fields) {
                const prev = preRpcSnapshot.rootFields.get(f.Name);
                if (!baseEntityFieldValuesEqual(f.Value, prev)) {
                    concurrentRootEdits.push({ name: f.Name, value: f.Value });
                }
            }
        }

        const preApplySnapshot = fallbackPayloads.length > 0 ? BaseEntity.captureChains([this]) : null;
        try {
            // Rebase root fields onto server values, then re-apply any concurrent local edits.
            this.init();
            const fields = this.narrowHydrationSource(output.Fields);
            this.SetMany(fields, false, true, true);
            this.markFieldsOmittedBySourceAsNotLoaded(fields);
            this._recordLoaded = true;
            this._everSaved = true;

            for (const edit of concurrentRootEdits) {
                this.Set(edit.name, edit.value);
            }

            for (const commit of stagedCommits) {
                commit();
            }
            if (fallbackPayloads.length > 0) {
                await this.DeserializeCompanions(fallbackPayloads, 'result');
            }
            this.acceptCompanionChangesAfterRpc(preRpcSnapshot?.companions);
        } catch (err) {
            if (preApplySnapshot) {
                this._finalizeGeneration++;
                BaseEntity.restoreChains(preApplySnapshot);
            }
            throw err;
        }

        const result = new BaseEntityResult();
        result.Success = true;
        result.Type = saveSubType;
        result.StartedAt = new Date();
        result.EndedAt = new Date();
        this.RegisterResultHistoryEntry(result);

        this.RaiseEvent('save', null, saveSubType, changedFieldNames);
        await this.runPostSaveHooks(postSaveChangedFields, saveSubType ?? 'update');
    }

    /**
     * Computes the changed field list for PostSave hooks. On 'update', this equals `dirtyFieldNames()`.
     * On 'create', `EntityField.Value` records the initial non-null write into `_oldValue` so `Dirty`
     * is false; include populated writable fields so PostSave observers see newly created field values.
     */
    private computePostSaveChangedFieldNames(
        saveSubType: BaseEntityEvent['saveSubType'],
        dirtyNames: string[]
    ): string[] {
        if (saveSubType !== 'create' && this.IsSaved) {
            return dirtyNames;
        }
        const combined = new Set<string>(dirtyNames);
        for (const f of this.Fields) {
            if (!f.ReadOnly && !f.EntityFieldInfo.IsVirtual && (!f.NeverSet || (f.Value !== null && f.Value !== undefined))) {
                combined.add(f.Name);
            }
        }
        return Array.from(combined);
    }

    /**
     * The names of the fields that are dirty right now. Cheaper than walking {@link Fields}: an
     * object still in raw mode (loaded and never written to) cannot be dirty, so it answers `[]`
     * without building its field objects.
     */
    public GetDirtyFieldNames(): string[] {
        if (!this._fieldsHydrated && this._raw !== null && !this._parentEntity) {
            return [];
        }
        const names: string[] = [];
        for (const f of this.Fields) {
            if (f.Dirty) {
                names.push(f.Name);
            }
        }
        return names;
    }

    /** The names of the fields that are dirty right now, for the `save` event's {@link BaseEntityEvent.ChangedFieldNames}. */
    private dirtyFieldNames(): string[] {
        return this.GetDirtyFieldNames();
    }

    /**
     * Gives every eager companion a chance to populate itself.
     *
     * Called from {@link InnerLoad} only — deliberately **not** from {@link LoadFromData}. See
     * {@link RelatedRecordLoadMode} for why that distinction is load-bearing.
     */
    /**
     * Populates this record's declared related-record collections and resolves once they are all
     * ready — the one call to `await` when you want a fully-hydrated record.
     *
     * The point is batching. Cache-sourced collections resolve synchronously against
     * `BaseEngineRegistry` and cost nothing; every database-sourced collection is gathered into a
     * **single `RunViews` call** rather than one `RunView` each. So a record with four declared
     * collections costs one round trip, or zero when they all read from engine caches — instead of
     * the four sequential queries a naive `for (…) await c.Load()` would issue.
     *
     * Collections declared `'never'` are skipped: that mode means write-only staging buffer.
     *
     * Every collection gets ALL of its children; the child entity's `UserViewMaxRows` never truncates
     * one.
     *
     * @param names - Collection names to load. Omit to load every declared collection.
     * @throws When a database read fails. No collection is changed then, so none is left partly
     *         loaded or looking empty.
     *
     * @example
     * ```typescript
     * await action.LoadRelatedRecords();              // Params, ResultCodes and Libraries, one trip
     * await agent.LoadRelatedRecords('Prompts');      // just the one
     * ```
     */
    public async LoadRelatedRecords(...names: string[]): Promise<void> {
        const wanted = names.length > 0 ? new Set(names.map(n => n.trim().toLowerCase())) : null;
        const collections = this.Companions.filter(
            (c): c is RelatedRecordCollection =>
                c instanceof RelatedRecordCollection &&
                c.LoadMode !== 'never' &&
                (!wanted || wanted.has(c.Name.trim().toLowerCase())),
        );
        if (collections.length === 0) {
            return;
        }

        // Cache-backed ones first — synchronous, zero queries. Whatever misses falls through to the
        // batched database load below, so a donor engine that is not loaded yet costs correctness
        // nothing. Database-backed collections carry the same guards Load() itself has: a
        // collection that is already loaded, or that holds staged work (new/edited children,
        // pending removals), is left alone — without those guards this call re-queried an
        // already-loaded collection and, worse, WIPED staged children on a new parent, because the
        // parent's pre-generated UUID matches zero rows and SetLoadedItems([]) discards everything.
        const needsDatabase: RelatedRecordCollection[] = [];
        for (const collection of collections) {
            if (await collection.TryLoadFromCache()) {
                continue;
            }
            if (collection.IsLoaded || collection.Dirty) {
                continue;
            }
            needsDatabase.push(collection);
        }
        // An unsaved parent owns no persisted related records — mirror Load()'s own guard rather
        // than issuing queries guaranteed to return nothing (and destroy staged state adopting it).
        if (needsDatabase.length === 0 || !this.IsSaved) {
            return;
        }

        // One reader for every database load of related records: N collections cost one round trip,
        // not N, and each keeps its own filter and ordering.
        // A failed read throws, as Load() does: a collection left silently unloaded makes a populated
        // record look childless to anything that reads it next.
        await ReadRelatedRecords(needsDatabase, this.ProviderToUse as unknown as IRunViewProvider, this.ContextCurrentUser);
    }

    private _embedLoadVisited: Set<string> | undefined;

    /**
     * Seeds the embed-load cycle set for a nested `InnerLoad`. Called by
     * {@link EmbeddedRecord.LoadEager} so inherit walks share one `entityName:PK`
     * path and a self-parented row fails cleanly instead of recursing forever.
     */
    public SetEmbeddedLoadVisited(visited: Set<string> | undefined): void {
        this._embedLoadVisited = visited;
    }

    private seedEmbedLoadVisited(): Set<string> {
        const seeded = new Set<string>();
        const name = this.EntityInfo?.Name;
        const pk = this.FirstPrimaryKey?.Value; // first-pk-ok: must equal EmbeddedRecord.LoadEager's `entity:fk` cycle token, and an FK holds one column
        if (name && pk !== null && pk !== undefined && pk !== '') {
            seeded.add(`${name}:${String(pk)}`);
        }
        return seeded;
    }

    private async loadEagerCompanions(): Promise<void> {
        if (!this.HasCompanions) {
            return;
        }
        const visited = this._embedLoadVisited ?? this.seedEmbedLoadVisited();
        await Promise.all(this.Companions.map(c => c.LoadEager(visited)));
    }

    /**
     * Tells every companion that the unit of work committed, so they can clear pending removals and
     * rebase their dirty state.
     */
    private acceptCompanionChanges(): void {
        if (!this.HasCompanions) {
            return;
        }
        for (const companion of this.Companions) {
            companion.AcceptChanges();
        }
    }

    private acceptCompanionChangesAfterRpc(snapshots?: Map<string, unknown>): void {
        if (!this.HasCompanions) {
            return;
        }
        for (const companion of this.Companions) {
            if (companion.AcceptChangesAfterRpc) {
                companion.AcceptChangesAfterRpc(snapshots?.get(companion.Name));
            } else {
                companion.AcceptChanges();
            }
        }
    }

    /**
     * Opens a transaction scope for a multi-record unit of work rooted at this entity, when this
     * entity is the initiator and is not already inside a `TransactionGroup`.
     */
    private async beginEntityTransactionScope(isInitiator: boolean): Promise<EntityTransactionScope | null> {
        if (!isInitiator || this.TransactionGroup) {
            return null;
        }
        const provider = this.ProviderToUse;
        if (provider?.SupportsEntityTransactions !== true || !provider.BeginEntityTransaction) {
            return null;
        }
        return provider.BeginEntityTransaction();
    }

    /**
     * Builds the ordered unit of work for saving this record and everything its companions
     * contribute.
     *
     * The root node comes first — children need the parent's primary key, and on a create it does
     * not exist until the parent row is inserted.
     *
     * @param includeRoot - Whether to include this record's own save. False when the caller has
     *                      already persisted the root by other means.
     * @param saveOptions - The caller's save options, forwarded to each companion so it can honor
     *                      flags that change what counts as work (`IgnoreDirtyState`, most
     *                      importantly — a companion that skips clean children must not skip them
     *                      when the caller demanded a full write-out).
     * @returns The plan. A `NodeCount` of 1 means there is no graph and the caller should take the
     *          ordinary single-record path.
     */
    protected BuildSavePlan(includeRoot = true, saveOptions?: EntitySaveOptions): EntitySavePlan {
        this.flushChainAndCompanionsJSONFieldObjects();
        const plan = new EntitySavePlan(this);
        if (includeRoot) {
            plan.AddSave(this, this.EntityInfo?.Name ?? 'root', undefined, /* selfOnly */ true);
        }
        for (const companion of this.Companions) {
            companion.ContributeSaveWork(plan, saveOptions);
        }
        return plan;
    }

    /**
     * Builds the ordered unit of work for deleting this record and everything its companions
     * contribute.
     *
     * Companions contribute **first**: children hold foreign keys pointing at the row that is about
     * to disappear, so they must be removed before it.
     *
     * @returns The plan.
     */
    protected BuildDeletePlan(): EntitySavePlan {
        const plan = new EntitySavePlan(this);
        for (const companion of this.Companions) {
            companion.ContributeDeleteWork(plan);
        }
        plan.Add({
            Entity: this,
            Operation: 'Delete',
            Label: this.EntityInfo?.Name ?? 'root',
            SelfOnly: true,
        });
        for (const companion of this.Companions) {
            companion.ContributePostDeleteWork(plan);
        }
        return plan;
    }

    /**
     * Runs a multi-record save as one unit of work, choosing where it executes based on what the
     * provider can do.
     *
     * This is the single decision point for the whole feature:
     *
     * - **Provider supports entity transactions** (server): execute locally inside one transaction.
     * - **It does not** (client): serialize the graph and hand the entire unit of work to the
     *   server via the `MJ.SaveEntityGraph` remote operation, which rebuilds the records — as their
     *   *server-side* registered subclasses — and runs this very same local executor there.
     *
     * There is exactly one cascade implementation. The remote path relocates it; it never
     * reimplements it. That is what keeps client and server behavior from drifting.
     *
     * Validation is not performed here: the root node's own `_InnerSave` runs `Validate()` (which
     * fans out to every companion, over the complete child set including pending removals) before
     * it writes anything, and the root node executes first. So the whole graph is validated before
     * the first row lands, which is the guarantee cross-child invariants need.
     *
     * @param plan - The planned unit of work.
     * @param options - Save options forwarded to every node.
     * @returns True when the whole graph committed.
     */
    private async saveGraph(plan: EntitySavePlan, options?: EntitySaveOptions): Promise<boolean> {
        this.RaiseEvent('graph_save_started', { NodeCount: plan.NodeCount });

        if (this.ProviderToUse?.SupportsEntityTransactions === true) {
            return this.executeGraphLocal(plan, options);
        }
        return this.executeGraphRemote(plan, options);
    }

    /**
     * Runs a multi-record delete as one unit of work.
     *
     * Unlike the save path there is no remote counterpart: a delete graph carries no state that
     * needs rebuilding server-side, so on a client provider the nodes execute in order over
     * ordinary mutations. That is **not atomic** — a failure partway leaves earlier deletions
     * committed. Callers needing an atomic multi-record delete from the browser should expose a
     * dedicated remote operation, which is also what MJ's own cascade-delete tooling does.
     *
     * @param plan - The planned unit of work, children first.
     * @param options - Delete options forwarded to every node.
     * @returns True when the whole graph completed.
     */
    private async deleteGraph(plan: EntitySavePlan, options?: EntityDeleteOptions): Promise<boolean> {
        this.RaiseEvent('graph_save_started', { NodeCount: plan.NodeCount, Operation: 'Delete' });
        return this.executeGraphLocal(plan, undefined, options, 'delete');
    }

    /**
     * Executes a multi-node plan locally, inside a single provider transaction.
     *
     * Used when the provider reports {@link IMetadataProvider.SupportsEntityTransactions} — i.e.
     * server-side. The transaction is provider-arbitrated, so this composes correctly whether it is
     * the outermost unit of work or nested inside an application cascade that already opened one.
     *
     * @param plan - The plan to run.
     * @param saveOptions - Options forwarded to save nodes.
     * @param deleteOptions - Options forwarded to delete nodes.
     * @returns True when every node succeeded and the transaction committed.
     */
    private async executeGraphLocal(
        plan: EntitySavePlan,
        saveOptions?: EntitySaveOptions,
        deleteOptions?: EntityDeleteOptions,
        operationKind: 'save' | 'delete' = 'save',
    ): Promise<boolean> {
        const provider = this.ProviderToUse;
        // Passed explicitly rather than inferred from which options object is set: `Delete()` is
        // routinely called with no arguments, so an inference would mislabel every such failure.
        const operation = operationKind;

        // One cycle-guard set per unit of work: inherited when this graph is nested inside another
        // (so a child sees its ancestors), created fresh when this graph is the outermost one.
        // Child nodes must carry it on their own options, because a child node runs the child's
        // `Save()`, which builds and executes a plan of its own.
        const visited = saveOptions?.GraphVisited ?? deleteOptions?.GraphVisited ?? new Set<string>();
        const childSaveOptions = Object.assign(new EntitySaveOptions(), saveOptions ?? {});
        childSaveOptions.GraphVisited = visited;
        const childDeleteOptions = Object.assign(new EntityDeleteOptions(), deleteOptions ?? {});
        childDeleteOptions.GraphVisited = visited;

        // A graph that holds a scope is a unit of work: what its records write is put back if it
        // rolls back, and what they delete is reset only once it commits (see UnitOfWork). Nested in
        // another unit — the companions of an IS-A parent deleted in its child's chain, say — it
        // joins that one. Without a scope each write stands as it runs, so a failure leaves the
        // records that already wrote as they are, which is what the database holds.
        const enclosing = this._unitOfWork;
        const records = plan.Nodes.map(node => node.Entity);
        const previousUnits = records.map(record => record._unitOfWork);
        let part: UnitOfWorkPart | null = null;

        // Acquired INSIDE the try: a begin failure (pool exhausted, dead connection) is a failed
        // save, and Save()/Delete() report failure by returning false — an escaping throw here
        // would break that contract for exactly one path.
        let scope: EntityTransactionScope | null = null;
        try {
            scope =
                provider?.SupportsEntityTransactions === true && provider.BeginEntityTransaction
                    ? await provider.BeginEntityTransaction()
                    : null;
            if (scope) {
                part = BaseEntity.beginUnitOfWork(enclosing, BaseEntity.captureChains(records));
                for (const record of records) {
                    record._unitOfWork = part.unit;
                }
                if (!saveOptions?.ReplayOnly && !deleteOptions?.ReplayOnly && provider) {
                    await CrossEntityPolicyEngine.Instance.PrimeParentLocksForBatch(
                        plan.Nodes.map((n) => ({
                            Entity: n.Entity,
                            Operation: n.Operation === 'Delete' ? 'Delete' : (n.Entity.IsSaved ? 'Update' : 'Create'),
                        })),
                        provider as object as IMetadataProvider,
                        this.ActiveUser,
                    );
                }
            }
            const result = await ExecuteEntitySavePlan(plan, {
                SaveOptions: childSaveOptions,
                DeleteOptions: childDeleteOptions,
                Visited: visited,
                SaveSelfOnly: (entity, opts) => entity.saveAsGraphNode(opts),
                DeleteSelfOnly: (entity, opts) => entity.deleteAsGraphNode(opts),
                CanBatchLeaf: (entity, op) =>
                    op === 'Save'
                        ? entity.Save === BaseEntity.prototype.Save
                        : entity.Delete === BaseEntity.prototype.Delete,
            });
            if (!result.Success) {
                try {
                    await scope?.Rollback();
                } catch (rollbackError) {
                    LogError(
                        `BaseEntity.executeGraphLocal: rollback failed after graph error for ` +
                        `${this.EntityInfo?.Name}: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`,
                    );
                }
                BaseEntity.settleRollback(part);
                this.registerGraphFailure(result.ErrorMessage, operation);
                this.RaiseEvent('graph_save', { Success: false, NodeCount: plan.NodeCount, Error: result.ErrorMessage });
                return false;
            }

            await scope?.Commit();
            if (part) {
                part.unit.AcceptedOwners.push(this);
                await BaseEntity.settleCommit(part);
            } else {
                this.acceptCompanionChanges();
            }
            this.RaiseEvent('graph_save', { Success: true, NodeCount: plan.NodeCount });
            return true;
        } catch (e) {
            // Rollback failures are logged and swallowed: this is already the failure path, and a
            // secondary throw (a doomed transaction refusing a savepoint rollback, a dropped
            // connection) would both replace the real error and escape the no-throw contract.
            try {
                await scope?.Rollback();
            } catch (rollbackError) {
                LogError(
                    `BaseEntity.executeGraphLocal: rollback failed after graph error for ` +
                    `${this.EntityInfo?.Name}: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`,
                );
            }
            BaseEntity.settleRollback(part);
            const detail = e instanceof Error ? e.message : String(e);
            LogError(`BaseEntity.executeGraphLocal failed for ${this.EntityInfo?.Name}: ${detail}`);
            this.registerGraphFailure(detail, operation);
            this.RaiseEvent('graph_save', { Success: false, NodeCount: plan.NodeCount, Error: detail });
            return false;
        } finally {
            records.forEach((record, index) => {
                record._unitOfWork = previousUnits[index];
            });
        }
    }

    /**
     * Persist this record as one already-planned graph node. Private: the public
     * `Save()` contract must not expose a "skip companions" switch. The executor
     * binds this via {@link ExecuteEntitySavePlan}'s `SaveSelfOnly` callback.
     */
    private saveAsGraphNode(options?: EntitySaveOptions): Promise<boolean> {
        return this._innerSave(options);
    }

    /**
     * Delete-path counterpart of {@link saveAsGraphNode}.
     */
    private deleteAsGraphNode(options?: EntityDeleteOptions): Promise<boolean> {
        return this._innerDelete(options);
    }

    private _finalizeGeneration: number = 0;

    /**
     * Captures each record's IS-A chain, from its leaf up to its root, so a unit of work that rolls
     * back can put the chain back with {@link restoreChains}. A record in more than one chain is
     * captured once.
     */
    private static captureChains(entities: BaseEntity[]): RecordSnapshot[] {
        const captured = new Set<BaseEntity>();
        const snapshots: RecordSnapshot[] = [];
        for (const entity of entities) {
            for (let level: BaseEntity | null = entity.LeafEntity; level && !captured.has(level); level = level._parentEntity) {
                captured.add(level);
                snapshots.push({
                    entity: level,
                    wasSaved: level._everSaved,
                    wasLoaded: level._recordLoaded,
                    finalizeGeneration: level._finalizeGeneration,
                    resultHistory: [...level._resultHistory],
                    fields: level.Fields.map(field => ({ field, state: field.GetState() })),
                    inFlightSaveBaseline: level._inFlightSaveBaseline && new Map(level._inFlightSaveBaseline),
                });
            }
        }
        return snapshots;
    }

    /**
     * Captures this entity's IS-A chain pre-save state so a server subclass that wraps
     * `super.Save()` inside an enclosing transaction can restore `IsSaved`, `Dirty`, and field
     * baselines if a subsequent in-transaction operation rolls back.
     */
    protected CaptureSaveRollbackSnapshot(): RecordSnapshot[] {
        return BaseEntity.captureChains([this]);
    }

    /**
     * Restores the pre-save state captured by {@link CaptureSaveRollbackSnapshot} after a
     * rolled-back enclosing transaction so retries on the same entity perform a fresh write.
     */
    protected RestoreSaveRollbackSnapshot(snapshots: RecordSnapshot[] | null | undefined): void {
        if (snapshots && snapshots.length > 0) {
            BaseEntity.restoreChains(snapshots);
        }
    }

    /**
     * Puts back, after a rollback, what the unit of work changed in memory. See {@link restoreSnapshot}.
     */
    private static restoreChains(snapshots: RecordSnapshot[]): void {
        for (let i = snapshots.length - 1; i >= 0; i--) {
            snapshots[i].entity.restoreSnapshot(snapshots[i]);
        }
    }

    /**
     * Puts this record back as a snapshot captured it, after the unit of work that finalized it
     * rolled back.
     *
     * A save's `finalizeSave()` updates the record's fields from what its write returned, marks it
     * saved and empties its result history. The database undid the write, so the record gets back
     * its saved and loaded flags, its result history, and each field's value and tracking state. A
     * field edited since then keeps the edit, and is compared with its captured baseline again, since
     * that is what the database holds after the rollback. (A delete leaves nothing to put back: a
     * record deleted inside a unit of work isn't reset until the unit commits.)
     *
     * The history matters to the caller: a save records its failure only when nothing else did,
     * judged by the history's length when it started, which an emptied history would make wrong.
     *
     * A record whose `_finalizeGeneration` (and field object identities) still matches the snapshot
     * was never finalized, so nothing about it changed and it is left alone.
     */
    private restoreSnapshot(snapshot: RecordSnapshot): void {
        const finalized =
            this._finalizeGeneration !== snapshot.finalizeGeneration ||
            snapshot.fields.some(({ field }) => this.GetFieldByName(field.Name) !== field);
        if (!finalized) {
            return;
        }
        this._finalizeGeneration = snapshot.finalizeGeneration;
        this._everSaved = snapshot.wasSaved;
        this._recordLoaded = snapshot.wasLoaded;
        this._resultHistory = snapshot.resultHistory;
        this._compositeKey = null; // cached from the finalized key; rebuilt on the next read
        if (this._inFlightSaveBaseline) {
            snapshot.inFlightSaveBaseline?.forEach((held, field) => this._inFlightSaveBaseline?.set(field, held));
        }
        for (const { field: capturedField, state } of snapshot.fields) {
            const field = this.GetFieldByName(capturedField.Name);
            if (!field) {
                continue;
            }
            if (field.Dirty) {
                field.RestoreOldValue(state.OldValue, state.NotLoaded || Boolean(state.WrittenAfterNotLoaded));
            }
            else {
                field.RestoreState(state);
            }
        }
    }

    /**
     * Records a graph-level failure on this entity's result history.
     *
     * Without this the caller gets a bare `false` while `LatestResult` still holds the *root's*
     * successful save — so a child failure reads as "it just didn't work". Mirrors the parent-chain
     * failure handling in `_InnerSave`.
     *
     * @param message - The failure detail.
     * @param operation - The graph operation that failed.
     * @param validationErrors - The serialized field errors the server sent, if any.
     * @param constraintViolation - The server's typed constraint violation, if any (wire data).
     */
    private registerGraphFailure(
        message: string | undefined,
        operation: 'save' | 'delete' = 'save',
        validationErrors?: unknown,
        constraintViolation?: unknown,
    ): void {
        const result = new BaseEntityResult();
        result.Success = false;
        result.Type = operation === 'delete' ? 'delete' : this.IsSaved ? 'update' : 'create';
        result.Message = message ?? 'Entity graph operation failed';
        // Rehydrated into real ValidationErrorInfo instances so `LatestResult.Errors` reads exactly as
        // it does after a local `Validate()` refusal; `[]` when the server sent none.
        result.Errors = DeserializeValidationErrors(validationErrors);
        // `message` is the server's CompleteMessage — the same errors, already joined — so say so.
        result.MessageIncludesErrors = result.Errors.length > 0 && !!message;
        result.ConstraintViolation = ReadConstraintViolation(constraintViolation);
        result.StartedAt = new Date();
        result.EndedAt = new Date();
        result.OriginalValues = this.Fields.map(f => ({ FieldName: f.CodeName, Value: f.OldValue }));
        this.RegisterResultHistoryEntry(result);
    }

    private async commitEntityTransactionScope(scope: EntityTransactionScope | null): Promise<void> {
        if (!scope) {
            return;
        }
        await scope.Commit();
    }

    private async rollbackEntityTransactionScope(scope: EntityTransactionScope | null): Promise<void> {
        if (!scope) {
            return;
        }
        try {
            await scope.Rollback();
        } catch (rollbackError) {
            LogError(`Error rolling back entity transaction scope for ${this.EntityInfo?.Name}: ${rollbackError}`);
        }
    }

    private _pendingPostSave: {
        changedFieldNames: string[];
        saveSubType: 'create' | 'update';
    } | null = null;

    private async rollbackChainSave(scope: EntityTransactionScope | null, part: UnitOfWorkPart | null): Promise<void> {
        let cur: BaseEntity | null = this.RootEntity;
        while (cur) {
            cur._pendingPostSave = null;
            cur = cur._childEntity;
        }
        await this.rollbackEntityTransactionScope(scope);
        BaseEntity.settleRollback(part);
    }

    private static beginUnitOfWork(enclosing: UnitOfWork | null, snapshots: RecordSnapshot[]): UnitOfWorkPart {
        const unit: UnitOfWork = enclosing ?? {
            Snapshots: [],
            SnapshotEntities: new Set<BaseEntity>(),
            DeletedRecords: [],
            DeferredDeleteEvents: [],
            AcceptedOwners: [],
            DeferredPostSaveRoots: [],
        };
        for (const snap of snapshots) {
            if (!unit.SnapshotEntities.has(snap.entity)) {
                unit.SnapshotEntities.add(snap.entity);
                unit.Snapshots.push(snap);
            }
        }
        return {
            unit,
            owns: !enclosing,
            snapshots,
            deletedMark: unit.DeletedRecords.length,
            deleteEventMark: unit.DeferredDeleteEvents.length,
            acceptedMark: unit.AcceptedOwners.length,
            postSaveMark: unit.DeferredPostSaveRoots.length,
        };
    }

    private static async inUnitOfWork<T>(
        record: BaseEntity,
        unit: UnitOfWork | null,
        work: (record: BaseEntity) => Promise<T>,
    ): Promise<T> {
        const previous = record._unitOfWork;
        record._unitOfWork = unit;
        try {
            return await work(record);
        }
        finally {
            record._unitOfWork = previous;
        }
    }

    private static settleRollback(part: UnitOfWorkPart | null): void {
        if (!part) {
            return;
        }
        BaseEntity.restoreChains(part.owns ? part.unit.Snapshots : part.snapshots);
        const postSaveStart = part.owns ? 0 : part.postSaveMark;
        for (let i = postSaveStart; i < part.unit.DeferredPostSaveRoots.length; i++) {
            let cur: BaseEntity | null = part.unit.DeferredPostSaveRoots[i].RootEntity;
            while (cur) {
                cur._pendingPostSave = null;
                cur = cur._childEntity;
            }
        }
        part.unit.DeferredPostSaveRoots.length = postSaveStart;
        part.unit.DeletedRecords.length = part.owns ? 0 : part.deletedMark;
        part.unit.DeferredDeleteEvents.length = part.owns ? 0 : part.deleteEventMark;
        part.unit.AcceptedOwners.length = part.owns ? 0 : part.acceptedMark;
    }

    private static async settleCommit(part: UnitOfWorkPart | null): Promise<void> {
        if (!part?.owns) {
            return;
        }
        for (const entry of part.unit.DeferredDeleteEvents) {
            entry.record.RaiseEvent('delete', { OldValues: entry.oldValues });
        }
        BaseEntity.resetDeletedRecords(part.unit.DeletedRecords);
        for (const owner of part.unit.AcceptedOwners) {
            owner.acceptCompanionChanges();
        }
        for (const root of part.unit.DeferredPostSaveRoots) {
            await root.runChainPostSaveHooks();
        }
    }

    /**
     * Resets the records a unit of work deleted, once the unit has committed, as each record's own
     * `Delete()` does when no unit of work is involved. See {@link UnitOfWork}.
     *
     * Last-deleted first, skipping a record that no longer reads as saved. `NewRecord()` on a record
     * also resets every IS-A level above it, and relinks them. A chain's initiator records its delete
     * after its parents do, so it's reset first, and its parents with it. Resetting a parent again
     * after that would unlink it from its child and give it a key the child doesn't share.
     *
     * The unit has committed, so a reset that throws is logged and the rest still run: the deletes
     * stand whatever happens here.
     */
    private static resetDeletedRecords(records: BaseEntity[]): void {
        for (let index = records.length - 1; index >= 0; index--) {
            const record = records[index];
            if (!record.IsSaved) {
                continue;
            }
            try {
                record.NewRecord();
            } catch (e) {
                LogError(
                    `BaseEntity.resetDeletedRecords: resetting a deleted ${record.EntityInfo?.Name} record failed: ` +
                    `${e instanceof Error ? e.message : String(e)}`,
                );
            }
        }
    }

    /**
     * Returns this provider to be used for a given instance of a BaseEntity derived subclass. If the provider is not set, the BaseEntity.Provider is returned.
     */
    public get ProviderToUse(): IEntityDataProvider {
        return this._provider || BaseEntity.Provider;
    }

    /**
     * Returns the RunViewProvider to be used for a given instance of a BaseEntity derived subclass.
     */
    public get RunViewProviderToUse(): IRunViewProvider {
        return this.ProviderToUse as any as IRunViewProvider;
    }

    /**
     * Returns the RunQueryProvider to be used for a given instance of a BaseEntity derived subclass.
     */
    public get RunQueryProviderToUse(): IRunQueryProvider {
        return this.ProviderToUse as any as IRunQueryProvider;
    }

    /**
     * This method can be used to register a callback for events that will be raised by the instance of the BaseEntity object. The callback will be called with a 
     * BaseEntityEvent object that contains the type of event and any payload that is associated with the event. Subclasses of the BaseEntity can define their 
     * own event types and payloads as needed.
     * @param callback
     * @returns
     */
    public RegisterEventHandler(callback: (event: BaseEntityEvent) => void): Subscription {
        if (!this._eventSubject) {
            this._eventSubject = new Subject<BaseEntityEvent>();
        }
        return this._eventSubject.asObservable().subscribe(callback);
    }

    /**
     * If the entity object has a TransactionGroup associated with it, the TransactionGroup will be notified that we are doing some transaction pre-processing so that the TransactionGroup can
     * properly wait for those pre-processing steps to complete before submitting the transaction. This method should generally NOT be called by anyone other than a provider that is handling
     * the tier-specific processing for the entity object.
     */
    public RegisterTransactionPreprocessing() {
        if (this.TransactionGroup) {
            this.TransactionGroup.RegisterPreprocessing(this);
        }
    }

    /**
     * Raises the transaction_ready event. This is used to indicate that the entity object is ready to be submitted for transaction processing. This is used by the TransactionGroup class to know when all async preprocessing is
     * done and it can submit the transaction. This is an internal method and shouldn't be used by sub-classes or external callers in most cases. It is primarily used by Provider classes who are handling the tier-specific processing
     * for the entity object.
     */
    public RaiseReadyForTransaction() {
        this.RaiseEvent('transaction_ready', null);
    }


    private static _baseEventCode = 'BaseEntityEvent';
    private static readonly _globalEventTypes: ReadonlySet<BaseEntityEvent["type"]> = new Set([
        'save', 'delete', 'load_complete', 'save_started', 'delete_started', 'load_started'
    ]);
    /**
     * When a BaseEntity class raises an event with MJGlobal, the eventCode property is set to this value. This is used to identify events that are raised by BaseEntity objects.
     * Any MJGlobal event that is raised by a BaseEntity class will use a BaseEntityEvent type as the args parameter
     */
    public static get BaseEventCode(): string {
        return BaseEntity._baseEventCode;
    }

    /**
     * Used for raising events within the BaseEntity and can be used by sub-classes to raise events that are specific to the entity.
     */
    protected RaiseEvent(
        type: BaseEntityEvent["type"],
        payload: any,
        saveSubType: BaseEntityEvent["saveSubType"] = undefined,
        changedFieldNames?: string[]
    ) {
        // Resolve the entity's bound provider once so every consumer (local subscribers
        // AND MJGlobal listeners) receives consistent provider context. This matters in
        // multi-provider scenarios — listeners like LocalCacheManager / BaseEngine need to
        // know which provider produced the event to scope cache invalidation, metadata
        // lookups, and engine state correctly. Cast through unknown because BaseEntity
        // exposes ProviderToUse as IEntityDataProvider; the event consumers want the
        // metadata-side view of the same instance.
        const provider = this.ProviderToUse as unknown as IMetadataProvider | undefined;

        if ((type === 'save' || type === 'delete') && this.EntityInfo?.Name) {
            BaseEntity.invalidateSubtypeLookupCacheForEntity(provider, this.EntityInfo.Name);
        }

        // this is the local event handler that is specific to THIS instance of the entity object
        LogDebug(`BaseEntity.RaiseEvent() - ${type === 'save' ? 'save:' + saveSubType : type} event raised for ${this.EntityInfo.Name}, about to call this._eventSubject.next()`);
        this._eventSubject?.next({type: type, payload: payload, saveSubType: saveSubType, baseEntity: this, provider, ChangedFieldNames: changedFieldNames});

        // this next call is to MJGlobal to let everyone who cares knows that we had an event on an entity object
        // we broadcast save/delete/load events and their _started counterparts
        if (BaseEntity._globalEventTypes.has(type)) {
            const event = new BaseEntityEvent();
            event.baseEntity = this;
            event.payload = payload;
            event.type = type;
            event.saveSubType = saveSubType;
            event.provider = provider;
            event.ChangedFieldNames = changedFieldNames;

            LogDebug(`BaseEntity.RaiseEvent() - ${type === 'save' ? 'save:' + saveSubType : type} event raised for ${this.EntityInfo.Name}, about to call MJGlobal.RaiseEvent()`);
            MJGlobal.Instance.RaiseEvent({
                component: this,
                event: MJEventType.ComponentEvent,
                eventCode: BaseEntity.BaseEventCode,
                args: event
            });
        }
    }

    /**
     * This method MUST be called right after the class is instantiated to provide an async/await pair for any asynchronous operations a given entity needs to do when it is first
     * created/configured. When you call Metadata/Provider GetEntityObject() this is done automatically for you. In nearly all cases you should go through GetEntityObject() anyway
     * and not ever directly instantiate a BaseEntity derived class.
     */
    public async Config(contextUser: UserInfo) {
        this.ContextCurrentUser = contextUser;
    }

    /**
     * Returns true if the record has been saved to the database, false otherwise. This is a useful property to check to determine if the record is a "New Record" or an existing one.
     */
    get IsSaved(): boolean {
        return this._everSaved;
    }

    /**
     * Returns true if a Save operation is currently in progress on this record or on another level of its IS-A chain. This is useful for UI components to show loading indicators or disable buttons while saving.
     */
    get IsSaving(): boolean {
        let level: BaseEntity | null = this;
        while (level._parentEntity?._childEntity === level) {
            level = level._parentEntity;
        }
        for (; level; level = level._childEntity) {
            if (level._pendingSave$) {
                return true;
            }
        }
        return false;
    }

    /**
     * Returns true if a Delete operation is currently in progress. This is useful for UI components to show loading indicators or disable buttons while deleting.
     */
    get IsDeleting(): boolean {
        return this._pendingDelete$ !== null;
    }

    /**
     * Returns true if a Load operation is currently in progress. This is useful for UI components to show loading indicators while data is being fetched.
     */
    get IsLoading(): boolean {
        return this._activeLoadCount > 0;
    }

    /**
     * Returns true if any operation (Save, Delete, or Load) is currently in progress. This is a convenience property that combines IsSaving, IsDeleting, and IsLoading.
     * Useful for disabling UI elements when any database operation is happening.
     */
    get IsBusy(): boolean {
        return this.IsSaving || this.IsDeleting || this.IsLoading;
    }

    /**
     * Returns a promise that resolves when the current Save operation settles (on success, failure, or clean no-op)
     * after transaction commit, post-save hooks, and pending-save cleanup have finished.
     * If no Save operation is in progress, resolves immediately.
     */
    public EnsureSaveComplete(): Promise<void> {
        return this._pendingSaveSettled ?? Promise.resolve();
    }

    /**
     * Returns a promise that resolves when the current Delete operation settles (on success or failure)
     * after post-delete reset and pending-delete cleanup have finished.
     * If no Delete operation is in progress, resolves immediately.
     */
    public EnsureDeleteComplete(): Promise<void> {
        return this._pendingDeleteSettled ?? Promise.resolve();
    }

    /**
     * Returns a promise that resolves when all currently active Load operations settle (on success, not-found, or error).
     * If no Load operation is in progress, resolves immediately.
     */
    public EnsureLoadComplete(): Promise<void> {
        return this._pendingLoadSettled ?? Promise.resolve();
    }

    /**
     * Transaction Groups are used to group multiple transactions into a single ATOMic transaction in a database. They are also useful even in situations with ATOMicity is less important but you want
     * to submit a group of changes to the API server in a single network call.
     */
    get TransactionGroup(): TransactionGroupBase {
        return this._transactionGroup;
    }

    /** Set `null` to detach the entity from a group, e.g. once the group has been submitted. */
    set TransactionGroup(group: TransactionGroupBase | null) {
        this._transactionGroup = group;
    }

    /**
     * The result history shows the history of the attempted transactions (Save and Delete) for this particular entity object. This is useful for tracking the results of operations on the entity object.
     */
    public get ResultHistory(): BaseEntityResult[] {
        return this._resultHistory;
    }

    /**
     * Returns the most recent result from the result history. If there are no results in the history, this method will return null.
     */
    public get LatestResult(): BaseEntityResult {
        if (this._resultHistory.length > 0)
            return this._resultHistory[this._resultHistory.length - 1];
        else
            return null;
    }


    /**
     * Access to the underlying metadata for the entity object.
     */
    get EntityInfo(): EntityInfo {
        return this._entityInfo;
    }

    get Fields(): EntityField[] {
        // Caller wants to walk Fields — promote raw data into real EntityField instances now.
        this.hydrateFieldsIfNeeded();
        return this._fields;
    }

    /**
     * Convenience method to access a field by name. This method is case-insensitive and will return null if the field is not found. You can do the same thing with more fine tune controlled by accessing the Fields property directly.
     * @param fieldName
     * @returns
     */
    public GetFieldByName(fieldName: string): EntityField | null {
        if(!fieldName) {
            return null;
        }

        // Lookup needs an EntityField instance to return — hydrate.
        this.hydrateFieldsIfNeeded();

        if (this._entityInfo && typeof this._entityInfo.FieldIndexByName === 'function' && this._fields.length === this._entityInfo.Fields.length && this._fieldCache === null) {
            const idx = this._entityInfo.FieldIndexByName(fieldName);
            return idx >= 0 ? (this._fields[idx] ?? null) : null;
        }

        const lcase = fieldName.trim().toLowerCase(); // do this once as we will use it multiple times

        if (this._fieldCache === null) {
            this._fieldCache = new Map<string, EntityField>();
            for (const f of this._fields) {
                if (!this._fieldCache.has(f.Name.trim().toLowerCase())) {
                    this._fieldCache.set(f.Name.trim().toLowerCase(), f);
                }
            }
        }

        return this._fieldCache.get(lcase) || null;
    }

    /**
     * True when any of the named fields exists on this entity and its current value
     * differs from the last loaded or saved value.
     *
     * This is the boolean form of `GetFieldByName(name)?.Dirty === true`. Prefer it at
     * call sites that only care whether a column has been edited — pricing, validation,
     * and "did the user type this" gates — so they do not repeat the optional-chain and
     * do not treat a missing field as a distinct third state.
     *
     * Semantics:
     * - **Unknown or blank names return `false`.** They are not dirty; they are absent.
     *   Callers that must distinguish "no such field" from "field is clean" should use
     *   {@link GetFieldByName} and inspect the result.
     * - **Names are case-insensitive and trimmed**, matching {@link GetFieldByName}.
     * - **Read-only fields are never dirty**, even if their value was overwritten internally.
     * - **Multiple names are OR'd.** `FieldIsDirty('UnitPrice', 'ProductPriceID')` is true
     *   if either field has been edited. An empty rest list is a single-field check.
     *
     * @param fieldName First field to test. A missing/blank name contributes `false`.
     * @param more Additional field names, each OR'd with the first.
     * @returns `true` if at least one named field exists and is dirty; otherwise `false`.
     *
     * @example
     * ```ts
     * // Single field
     * if (line.FieldIsDirty('UnitPrice')) { ... }
     *
     * // Either money column was edited
     * if (line.FieldIsDirty('UnitPrice', 'ProductPriceID')) { ... }
     * ```
     */
    public FieldIsDirty(fieldName: string, ...more: string[]): boolean {
        if (!this._fieldsHydrated && this._raw !== null && !this._parentEntity) {
            return false;
        }
        const names = more.length === 0 ? [fieldName] : [fieldName, ...more];
        for (const name of names) {
            if (this.GetFieldByName(name)?.Dirty === true) {
                return true;
            }
        }
        return false;
    }

    /**
     * Convenience method to access a field by code name. This method is case-insensitive and will return null if the field is not found.
     * @param codeName
     * @returns
     */
    public GetFieldByCodeName(codeName: string): EntityField | null {
        if(!codeName) {
            return null;
        }

        // Lookup needs an EntityField instance to return — hydrate.
        this.hydrateFieldsIfNeeded();

        if (this._entityInfo && typeof this._entityInfo.FieldIndexByCodeName === 'function' && this._fields.length === this._entityInfo.Fields.length && this._codeNameCache === null) {
            const idx = this._entityInfo.FieldIndexByCodeName(codeName);
            return idx >= 0 ? (this._fields[idx] ?? null) : null;
        }

        const lcase = codeName.trim().toLowerCase();

        if (this._codeNameCache === null) {
            this._codeNameCache = new Map<string, EntityField>();
            // First-write-wins on duplicate code names — matches prior Array.find() behavior
            for (const f of this._fields) {
                const codeKey = f.CodeName.trim().toLowerCase();
                if (!this._codeNameCache.has(codeKey)) {
                    this._codeNameCache.set(codeKey, f);
                }
            }
        }

        return this._codeNameCache.get(lcase) || null;
    }

    /**
     * Returns true if the object is Dirty, meaning something has changed since it was last saved to the database, and false otherwise. For new records, this will always return true.
     *
     * @remarks
     * Dirtiness rolls up **companions** as well as fields. Without that rollup, a clean parent with
     * three brand-new children reports `Dirty === false`, `_InnerSave` takes its not-dirty early
     * return, and the children are silently never persisted — the save reports success and writes
     * nothing. See {@link EntityCompanion.Dirty}.
     */
    private _isCheckingDirty: boolean = false;

    get Dirty(): boolean {
        if (this._isCheckingDirty) return false;
        this._isCheckingDirty = true;
        try {
            if (!this.IsSaved) return true;
            if (this.companionsDirty) return true;
            // Raw mode means LoadFromData populated us but no mutation has happened — nothing can be
            // dirty. Avoid hydrating just to check.
            if (!this._fieldsHydrated) return this._parentEntity?.Dirty ?? false;
            return this._fields.some(f => f.Dirty) ||
                   (this._parentEntity?.Dirty ?? false);
        } finally {
            this._isCheckingDirty = false;
        }
    }

    /**
     * Whether any registered companion holds unsaved work.
     *
     * Guarded on {@link HasCompanions} so entities without companions — nearly all of them — do no
     * extra work on this hot path.
     */
    private get companionsDirty(): boolean {
        if (!this.HasCompanions) return false;
        return this.Companions.some(c => c.Dirty);
    }

    /**
     * Returns an array of all primary key fields for the entity. If the entity has a composite primary key, this method will return an array of all primary key fields.
     * If the entity has a single primary key, this method will return an array with a single field in it.
     */
    get PrimaryKeys(): EntityField[] {
        return this.EntityInfo.PrimaryKeys.map(pk => this.GetFieldByName(pk.Name));
    }

    private _compositeKey: CompositeKey = null;
    /**
     * Returns the primary key for the record. The CompositeKey class is a multi-valued key that can have any number of key/value pairs within it. Always traverse the full
     * set of key/value pairs to get the full primary key for the record.
     */
    get PrimaryKey (): CompositeKey {
        if (this._compositeKey === null) {
            this._compositeKey = new CompositeKey();
            this._compositeKey.LoadFromEntityFields(this.PrimaryKeys);
        }
        return this._compositeKey;
    }

    /**
     * Helper method to return just the first Primary Key
     */
    get FirstPrimaryKey(): EntityField { // first-pk-ok: the accessor itself
        return this.PrimaryKeys[0]; // first-pk-ok: the accessor itself
    }

    /**
     * Returns true if the record has been loaded from the database, false otherwise. This is useful to check to see if the record is in a "New Record" state or not.
     */
    get RecordLoaded(): boolean {
        return this._recordLoaded;
    }

    /**
     * Sets the value of a given field. If the field doesn't exist, nothing happens.
     * The field's type is used to convert the value to the appropriate type.
     *
     * For IS-A child entities, parent fields are routed to `_parentEntity.Set()` (recursive
     * for N-level chains). The value is also mirrored on the child's own virtual EntityField
     * so that code iterating `entity.Fields` still sees it. The authoritative state for parent
     * fields lives on `_parentEntity`.
     *
     * @param FieldName
     * @param Value
     */
    public Set(FieldName: string, Value: any) {
        // IS-A routing: if this field belongs to a parent entity, route to parent
        if (this._parentEntity && this._parentEntityFieldNames?.has(FieldName)) {
            this._parentEntity.Set(FieldName, Value); // recursive for N-level chains (parent asserts its own field)
            // Also mirror the value on our own virtual EntityField for UI compatibility
            this.setLocal(FieldName, Value);
        }
        else {
            // Active-status enforcement choke point for own-field writes. Fast-path gated on the
            // memoized EntityInfo.HasInactiveFields so all-Active entities (the overwhelming majority)
            // pay only a single cached boolean check.
            if (this.EntityInfo?.HasInactiveFields) {
                this.assertFieldActiveStatus(FieldName, 'BaseEntity.Set');
            }
            this.assertFieldReadable(FieldName);
            const hasDriver = !this.IsLoading && this.chainHasSubtypeDriver();
            const fieldObj = hasDriver ? this.GetFieldByName(FieldName) : null;
            const oldValue = fieldObj ? fieldObj.Value : undefined;
            this.setLocal(FieldName, Value);
            if (hasDriver && fieldObj) {
                this.notifySubtypeDriversFieldChanged(fieldObj.Name, fieldObj.Value, oldValue);
            }
        }
    }

    /**
     * Single choke point for field active-status (deprecated/disabled) enforcement. Called by
     * Get()/Set()/SetMany() — the entry points genuine code and the generated strongly-typed
     * accessors flow through. Emits a batched deprecation warning for `Deprecated` fields and throws
     * for `Disabled` fields. Framework-internal value machinery (Dirty, Validate, GetAll, hydration,
     * SQL build) reads EntityField.Value directly and is therefore exempt by construction.
     *
     * Callers should gate this behind `EntityInfo.HasInactiveFields` so the common all-Active entity
     * skips the field lookup entirely.
     */
    private assertFieldActiveStatus(fieldName: string, caller: string): void {
        const fi = this.EntityInfo?.FieldByName(fieldName);
        if (fi) {
            EntityFieldInfo.AssertEntityFieldActiveStatus(fi, caller);
        }
    }

    /**
     * Field-level security choke point for the strongly-typed accessor path. Throws when the
     * acting user may not READ the field.
     *
     * Called by `Get()` and `Set()` — every generated typed accessor
     * (`get Salary() { return this.Get('Salary'); }`) routes through them, so these two sites
     * cover the whole typed surface. Gated on both READ, because a field a user cannot see is
     * one they cannot meaningfully address by name at all; update and create denials are
     * enforced on the write path, where a rejection can name a save rather than a keystroke.
     *
     * **Deliberately NOT called by `SetMany`.** That is the hydration and resolver-apply path —
     * throwing there would break loading a record that merely CONTAINS a restricted column.
     *
     * **Fails open when no user resolves.** `ActiveUser` is legitimately null in plenty of
     * server paths, and a gate that threw there would break unrelated code in ways that look
     * nothing like field security.
     *
     * Framework-internal value machinery (`Dirty`, `Validate`, `GetAll`, hydration, save-SQL
     * build) reads `EntityField.Value` directly and never routes through here. It needs no gate
     * of its own: every hydration point leaves a denied field not-loaded and empty for a
     * restricted user (see {@link narrowHydrationSource}), so there is no denied value for that
     * machinery to read. This assertion is what turns asking for one into an error rather than a
     * silent null.
     */
    private assertFieldReadable(fieldName: string): void {
        const denied = this.deniedReadFieldsForActiveUser();
        if (denied?.has(fieldName?.trim().toLowerCase())) {
            throw new FieldSecurityError(fieldName, this.EntityInfo.Name);
        }
    }

    /**
     * Internal helper that sets a field value directly on THIS entity's own Fields array
     * without IS-A routing. Used by Set() for own-fields and for mirroring parent field values.
     */
    private setLocal(FieldName: string, Value: any) {
        const field = this.GetFieldByName(FieldName);
        if (field != null) {
            this.setFieldValue(field, Value);
        }
    }

    private setFieldValue(field: EntityField, Value: any) {
        const tsType = field.EntityFieldInfo.TSType;
        if (tsType === EntityFieldTSType.Date && (typeof Value === 'string' || typeof Value === 'number')) {
            field.Value = new Date(Value);
        }
        else if (tsType === EntityFieldTSType.Number && typeof Value === 'string' && Value !== null && Value !== undefined) {
            const numericValue = Number(Value);
            if (!isNaN(numericValue)) {
                field.Value = numericValue;
            } else {
                field.Value = Value;
            }
        }
        else if (tsType === EntityFieldTSType.Boolean && Value !== null && Value !== undefined) {
            if (typeof Value === 'string') {
                const trimmed = Value.trim();
                const lower = trimmed.toLowerCase();
                if (trimmed === '1' || lower === 'true') {
                    field.Value = true;
                } else if (trimmed === '0' || lower === 'false') {
                    field.Value = false;
                } else {
                    field.Value = Value;
                }
            } else if (typeof Value === 'number') {
                field.Value = Value !== 0;
            } else {
                field.Value = Value;
            }
        }
        else {
            field.Value = Value;
        }
        if (field.IsPrimaryKey) {
            this._compositeKey = null;
        }
        if (!this._applyingSaveResult) {
            this._mutationEpoch++;
            this.notifyJSONFieldExternalWrite(field.Name);
        }
    }

    /**
     * Returns the value of the field with the given name. If the field is a date, and the value is a string, it will be converted to a date object.
     *
     * For IS-A child entities, parent fields return the authoritative value from `_parentEntity.Get()`
     * (recursive for N-level chains), NOT the mirrored value on the child's own Fields array.
     *
     * @param FieldName
     * @returns
     */
    /**
     * A raw-mode row's value for a field: under its Name, or else its CodeName. Hydration accepts
     * both keys (as SetMany does), so every raw-mode read must too, or a CodeName-keyed row reads
     * back empty. `undefined` means the row omitted the field.
     */
    private rawValueFor(raw: Record<string, unknown>, field: EntityFieldInfo): unknown {
        const byName = raw[field.Name];
        return byName !== undefined || field.CodeName === field.Name ? byName : raw[field.CodeName];
    }

    /** Records a value derived from `_raw` so later reads skip the conversion. See {@link _rawConverted}. */
    private memoizeRawConversion(fieldName: string, value: unknown): void {
        (this._rawConverted ??= new Map<string, unknown>()).set(fieldName, value);
    }

    public Get(FieldName: string): any {
        // IS-A routing: return the authoritative value from the parent entity
        if (this._parentEntity && this._parentEntityFieldNames?.has(FieldName)) {
            return this._parentEntity.Get(FieldName); // recursive for N-level chains (parent asserts its own field)
        }

        // Active-status enforcement choke point for own-field reads. Fast-path gated on the memoized
        // EntityInfo.HasInactiveFields so all-Active entities pay only a single cached boolean check
        // before the hot read paths below.
        if (this.EntityInfo?.HasInactiveFields) {
            this.assertFieldActiveStatus(FieldName, 'BaseEntity.Get');
        }

        // Field security sits BEFORE the raw-mode fast path below, not after: an entity whose
        // fields are not yet hydrated would otherwise return denied values straight out of _raw
        // without the gate ever running.
        this.assertFieldReadable(FieldName);

        // Raw mode fast path: read directly from the cached data without building EntityField
        // instances. This is the dominant cost in engine warm-loads — generated typed getters
        // (e.g. `get Name() { return this.Get('Name'); }`) flow through here, so a consumer that
        // only iterates and reads (`engine.Models.find(m => m.ID === x).Name`) never triggers
        // hydration. Cache data uses exact SQL column names so no case-insensitive scan needed.
        if (!this._fieldsHydrated && this._raw) {
            let value = this._raw[FieldName];
            // Conversions mirror the hydrated path, and memoize into `_rawConverted` rather than
            // back into `_raw` — the row may be shared, frozen cache state. Fields needing no
            // conversion (the vast majority) never touch the memo at all, so the fast path stays
            // a single property read.
            const fi = this._entityInfo?.FieldByName(FieldName);
            if (value === undefined && fi) value = this.rawValueFor(this._raw, fi);
            if (value === undefined) return null;
            const memoKey = fi ? fi.Name : FieldName;
            if (fi?.TSType === EntityFieldTSType.Date && (typeof value === 'string' || typeof value === 'number')) {
                const memo = this._rawConverted?.get(memoKey);
                if (memo !== undefined) return memo;
                const d = new Date(value);
                this.memoizeRawConversion(memoKey, d);
                return d;
            }
            // Mirror the EntityField.Value setter: rtrim padding for fixed-width string columns.
            if (typeof value === 'string' && fi?.FixedWidthColumn) {
                const memo = this._rawConverted?.get(memoKey);
                if (memo !== undefined) return memo;
                value = trimTrailingSpaces(value);
                this.memoizeRawConversion(memoKey, value);
            }
            return value;
        }

        const field = this.GetFieldByName(FieldName);
        if (field != null) {
            // if the field is a date and the value is a string, convert it to a date
            if (field.EntityFieldInfo.TSType === EntityFieldTSType.Date && (typeof field.Value === 'string' || typeof field.Value === 'number') ) {
                field.Value = new Date(field.Value);
            }
            return field.Value;
        }

        // if we get here, didn't find it
        return null;
    }

    /**
     * NOTE: Do not call this method directly. Use the {@link From} method instead
     *
     * Sets any number of values on the entity object from the object passed in. The properties of the object being passed in must either match the field name (in most cases) or the CodeName (which is only different from field name if field name has spaces in it)
     *
     * For IS-A child entities, all fields are first set on self (including parent fields as mirrors),
     * then parent fields are extracted and forwarded to `_parentEntity.SetMany()` for authoritative
     * state, including proper OldValue tracking via the replaceOldValues parameter.
     *
     * @param object
     * @param ignoreNonExistentFields - if set to true, fields that don't exist on the entity object will be ignored, if false, an error will be thrown if a field doesn't exist
     * @param replaceOldValues - if set to true, the old values of the fields will be reset to the values provided in the object parameter, if false, they will be left alone
     * @param ignoreActiveStatusAssertions - if set to true, the active status assertions for the fields will be ignored, if false, an error will be thrown if a field is not active. Defaults to false.
     */
    public SetMany(object: any, ignoreNonExistentFields: boolean = false, replaceOldValues: boolean = false, ignoreActiveStatusAssertions: boolean = false) {
        if (!object)
            throw new Error('calling BaseEntity.SetMany(), object cannot be null or undefined');

        // Whether to enforce active-status (deprecated warning / disabled throw) per field. Skipped
        // when the caller opts out (`ignoreActiveStatusAssertions=true`) — the load/hydration paths
        // pass this because populating from the DB is NOT user use of the field — and fast-path gated
        // on the memoized EntityInfo.HasInactiveFields so all-Active entities do zero extra work.
        const checkStatus = !ignoreActiveStatusAssertions && (this.EntityInfo?.HasInactiveFields ?? false);
        let suppliedPkNames: Set<string> | null = null;

        for (let key in object) {
            const field = this.GetFieldByName(key);
            if (field) {
                // check to see if key matches a field name, if so, set it
                if (checkStatus) {
                    EntityFieldInfo.AssertEntityFieldActiveStatus(field.EntityFieldInfo, 'BaseEntity.SetMany');
                }
                // Use setFieldValue directly so we don't repeat GetFieldByName(key)
                this.setFieldValue(field, object[key]);
                if (replaceOldValues) {
                    field.ResetOldValue();
                    this.rebaselineInFlightSave([field]);
                    if (field.IsPrimaryKey && object[key] !== null && object[key] !== undefined) {
                        (suppliedPkNames ??= new Set<string>()).add(field.Name);
                    }
                }
            }
            else {
                // if we don't find a match for the field name, check to see if we have a match for the code name
                // because some objects passed in will use the code name
                const field = this.GetFieldByCodeName(key);
                if (field) {
                    if (checkStatus) {
                        EntityFieldInfo.AssertEntityFieldActiveStatus(field.EntityFieldInfo, 'BaseEntity.SetMany');
                    }
                    // Use setFieldValue directly so we don't repeat GetFieldByName(field.Name)
                    this.setFieldValue(field, object[key]);
                    if (replaceOldValues) {
                        field.ResetOldValue();
                        this.rebaselineInFlightSave([field]);
                        if (field.IsPrimaryKey && object[key] !== null && object[key] !== undefined) {
                            (suppliedPkNames ??= new Set<string>()).add(field.Name);
                        }
                    }
                }
                else {
                    // IS-A routing: parent fields may not have local mirrors (virtual EntityField records)
                    // yet — they'll be handled by the IS-A routing block below, so skip the error/warning
                    if (this._parentEntityFieldNames?.has(key)) {
                        continue; // parent field — will be forwarded to _parentEntity below
                    }

                    // if we get here, we have a field that doesn't match either the field name or the code name, so throw an error
                    if (!ignoreNonExistentFields)
                        throw new Error(`Field ${key} does not exist on ${this.EntityInfo.Name}`);
                    else {
                        // Record field-not-found warning - will be batched and displayed after debounce period
                        WarningManager.Instance.RecordFieldNotFoundWarning(
                            this.EntityInfo.Name,
                            key,
                            'BaseEntity::SetMany'
                        );
                    }
                }
            }
        }

        // IS-A routing: forward parent fields to _parentEntity for authoritative state
        // This ensures proper OldValue tracking and dirty flags on the parent entity
        if (this._parentEntity && this._parentEntityFieldNames) {
            const parentData: Record<string, unknown> = {};
            for (const key of Object.keys(object)) {
                if (this._parentEntityFieldNames.has(key)) {
                    parentData[key] = object[key];
                }
            }
            if (Object.keys(parentData).length > 0) {
                this._parentEntity.SetMany(parentData, true, replaceOldValues, ignoreActiveStatusAssertions);
            }
        }

        if (replaceOldValues && suppliedPkNames !== null) {
            const pks = this.PrimaryKeys;
            const allPksSupplied = pks.length > 0 && pks.every(pk => pk && suppliedPkNames!.has(pk.Name));
            if (allPksSupplied) {
                this.updateSavedStateFromPrimaryKeys();
            }
        }
    }

    /**
     * Updates `_recordLoaded` and `_everSaved` to match whether all primary key fields currently hold non-null values.
     */
    private updateSavedStateFromPrimaryKeys(): void {
        if (!this.PrimaryKeys || this.PrimaryKeys.length === 0) return;

        const allPKsSet = this.PrimaryKeys.every(
            pk => pk && pk.Value !== null && pk.Value !== undefined
        );
        this._recordLoaded = allPKsSet;
        this._everSaved = allPKsSet;
    }

    /**
     * NOTE: Do not call this method directly. Use the {@link To} method instead
     *
     * Utility method to create an object and return it with properties in the newly created and returned object for each field in the entity object. This is useful for scenarios where you need to be able to persist the data
     * in a format to send to a network call, save to a file or database, etc. This method will return an object with properties that match the field names of the entity object.
     * @param oldValues When set to true, the old values of the fields will be returned instead of the current values.
     * @param onlyDirtyFields When set to true, only the fields that are dirty will be returned.
     * @returns
     */
    public GetAll(oldValues: boolean = false, onlyDirtyFields: boolean = false): any {
        let obj: Record<string, unknown> = {};
        if (!this._fieldsHydrated && this._raw !== null) {
            if (!onlyDirtyFields) {
                for (const ef of this.EntityInfo.Fields) {
                    const name = ef.Name;
                    const rawVal = this.rawValueFor(this._raw, ef);
                    // Key absence in _raw means NotLoaded (D-3 decision): omit from serialized output
                    if (rawVal === undefined) continue;
                    let val: unknown;
                    const memo = this._rawConverted?.get(name);
                    if (memo !== undefined) {
                        val = memo;
                    } else if (ef.TSType === EntityFieldTSType.Date && (typeof rawVal === 'string' || typeof rawVal === 'number')) {
                        val = new Date(rawVal);
                        this.memoizeRawConversion(name, val);
                    } else if (typeof rawVal === 'string' && ef.FixedWidthColumn) {
                        val = trimTrailingSpaces(rawVal);
                        this.memoizeRawConversion(name, val);
                    } else {
                        val = rawVal;
                    }
                    obj[name] = val;
                }
            }
        } else {
            for (let field of this.Fields) {
                // NotLoaded fields are OMITTED (D-3 decision): their in-memory state is a
                // construction artifact, and serializing it would launder a default/null into
                // something downstream code treats as data — the exact masquerade the flag exists
                // to prevent. Key-absence also propagates the flag naturally: hydrating another
                // entity from this output re-marks the same fields not-loaded.
                if (field.NotLoaded) continue;
                if (!onlyDirtyFields || (onlyDirtyFields && field.Dirty)) {
                    // Reads field.Value directly — serialization is framework-internal, so it does not
                    // (and must not) assert active status. No suppression toggle needed: the assertion no
                    // longer lives on EntityField.Value (it moved to BaseEntity.Get/Set/SetMany).
                    obj[field.Name] = oldValues ? field.OldValue : field.Value;
                    if (field.EntityFieldInfo.TSType == EntityFieldTSType.Date && obj[field.Name] && !(obj[field.Name] instanceof Date)) {
                        obj[field.Name] = new Date(obj[field.Name] as string | number); // a timestamp, convert to JS Date Object
                    }
                }
            }
        }

        // IS-A composition: merge parent entity data with own data.
        // Parent's GetAll() recursively collects from its own parent for N-level chains.
        if (this._parentEntity) {
            const parentData = this._parentEntity.GetAll(oldValues, onlyDirtyFields);
            if (oldValues) {
                // For OLD values: child mirrors win. During IS-A chain save, finalizeSave()
                // resets parent OldValues before the child's Save() captures them for Record
                // Changes. The child's mirror fields still hold the intact pre-save OldValues.
                return { ...parentData, ...obj };
            }
            else {
                // For CURRENT values: parent wins. The parent entity is the authoritative
                // source for its owned fields — child mirrors may be stale if Set() was called
                // directly on the parent (e.g. editing a root field on a 3-level chain).
                return { ...obj, ...parentData };
            }
        }

        return obj;
    }

    /**
     * Whether {@link GetAll} would carry a key for every non-binary field of this entity: the
     * object holds a value for each one (none is not loaded, or withheld from its user), here or,
     * for an IS-A child, on an ancestor. Answers the question
     * `LocalCacheManager.RowHasEveryField(this.EntityInfo, this.GetAll())` answers, without
     * building the row, and without building field objects for an object in raw mode.
     */
    public HoldsEveryField(): boolean {
        const infos = this.EntityInfo?.Fields;
        if (!Array.isArray(infos) || infos.length === 0) {
            return true;
        }
        if (!this._fieldsHydrated && this._raw !== null) {
            for (const fi of infos) {
                if (!fi.IsBinaryFieldType && this.rawValueFor(this._raw, fi) === undefined && !this.ancestorHoldsField(fi.Name)) {
                    return false;
                }
            }
            return true;
        }
        for (const field of this.Fields) {
            if (!field.EntityFieldInfo.IsBinaryFieldType && field.NotLoaded && !this.ancestorHoldsField(field.Name)) {
                return false;
            }
        }
        return true;
    }

    /** Whether an IS-A ancestor's {@link GetAll} would carry the key `name` (an exact field name). */
    private ancestorHoldsField(name: string): boolean {
        return this._parentEntity?.holdsFieldNamed(name) ?? false;
    }

    /** Whether this object's {@link GetAll} would carry the key `name`, counting its own ancestors. */
    private holdsFieldNamed(name: string): boolean {
        if (!this._fieldsHydrated && this._raw !== null) {
            const fi = this.EntityInfo?.FieldByName(name);
            if (fi && fi.Name === name && this.rawValueFor(this._raw, fi) !== undefined) {
                return true;
            }
        } else {
            const field = this.GetFieldByName(name);
            if (field && field.Name === name && !field.NotLoaded) {
                return true;
            }
        }
        return this.ancestorHoldsField(name);
    }

    /**
     * Returns a partial object that contains only the fields that have changed since the last time the record was saved. This is useful for scenarios where you want to send only the changes to the server or to a client.
     * It is also helpful for quickly finding the fields that are "dirty".
     * @returns 
     */
    public GetChangesSinceLastSave(): Partial<T> {
        return this.GetAll(false, true);
    }

    /**
     * Computes a deterministic SHA-256 content hash of the entity's field values using
     * the canonicalizer and Web Crypto API from `@memberjunction/global`.
     *
     * By default, hashes all loaded non-system fields (excluding `__mj_*` columns).
     * The result is byte-for-byte identical across client and server tiers.
     *
     * @param options Optional configuration specifying subset of fields and/or whether to exclude system fields.
     */
    public async ComputeContentHash(options?: ComputeContentHashOptions): Promise<string> {
        const excludeSystem = options?.ExcludeSystemFields ?? true;
        const allData = this.GetAll(false, false) as Record<string, unknown>;

        // If specific fields are requested, validate each exists (case-insensitively) and resolve canonical name
        let targetFieldNames: string[];
        if (options?.Fields && options.Fields.length > 0) {
            targetFieldNames = options.Fields.map((req) => {
                const fieldInfo = this.GetFieldByName(req);
                if (!fieldInfo) {
                    throw new Error(`ComputeContentHash: field '${req}' does not exist on entity '${this.EntityInfo.Name}'`);
                }
                return fieldInfo.Name;
            });
        } else {
            targetFieldNames = Object.keys(allData);
        }

        const excludeSet = new Set((options?.ExcludeFields ?? []).map((f) => f.trim().toLowerCase()));

        const data: Record<string, unknown> = {};
        for (const name of targetFieldNames) {
            if (excludeSystem && name.startsWith('__mj_')) continue;
            if (excludeSet.has(name.toLowerCase())) continue;

            const val = allData[name];
            if (val !== undefined) {
                data[name] = val;
            }
        }

        if (Object.keys(data).length === 0) {
            throw new Error(`ComputeContentHash: cannot compute content hash on empty basis for entity '${this.EntityInfo.Name}'`);
        }

        return ComputeContentHashAsync(data);
    }

    /**
     * This utility method calls GetDataObject() internally and formats the result as a JSON string. If you want to get the data as an object instead of a string, call GetDataObject() directly.
     * @param params
     * @param minifyJSON
     * @returns
     */
    public async GetDataObjectJSON(params: DataObjectParams = null, minifyJSON: boolean = true): Promise<string> {
        const obj = await this.GetDataObject(params);
        if (minifyJSON)
            return JSON.stringify(obj);
        else
            return JSON.stringify(obj, null, 2);
    }

    /**
     * This utility method generates a completely new object that has properties that map to the fields and values in the entity at the time it is called. It is a copy, NOT a link, so any changes
     * made to the object after calling this method will NOT be reflected in the object that is returned. This is useful for things like sending data to a client, or for use in a view model.
     * @param params
     * @returns
     */
    public async GetDataObject(params: DataObjectParams = null): Promise<any> {
        if (!params)
            params = new DataObjectParams();
        
        // first, get the object from GetAll
        const obj = this.GetAll(params.oldValues);

        // next, check each value and if it is null or empty string, remove it if those options were set
        for (let key in obj) {
            const v = obj[key];
            if (params.omitNullValues && v === null)
                delete obj[key]; // null value, and caller didn't want null values
            else if (params.omitEmptyStrings && (v !== null && typeof v === 'string' && v.trim().length === 0))
                delete obj[key]; // blank string, and caller didn't want blank strings
            else if (params.excludeFields && params.excludeFields.indexOf(key) >= 0)
                delete obj[key]; // caller asked to not get this field
        }

        if (params.includeRelatedEntityData) {
            // now, get the related entity data
            for (let i = 0; i < this._entityInfo.RelatedEntities.length; i++) {
                const re = this._entityInfo.RelatedEntities[i];
                const pre = params.relatedEntityList ? params.relatedEntityList.find(r => r.relatedEntityName === re.RelatedEntity) : null;
                if (pre) {
                    // pre now has the param that matches the related entity (re) that we are looking at
                    // we are now here because either the caller didn't provide a list of entities to include
                    // (which means to include all of 'em), or they did and this entity is in the list
                    const reData = await this.GetRelatedEntityDataExt(re, pre.filter, pre.maxRecords);
                    if (reData) {
                        obj[re.RelatedEntity] = reData; // got some data (or an empty array) back, add it to the object
                        if (pre.maxRecords > 0) {
                            // add a note to the object to let the caller know that only the first X records are returned so
                            // that a caller can know that there could be more records available if they want them
                            let msg: string;
                            if (pre.maxRecords < reData.TotalRowCount)
                                msg = `Only the first ${pre.maxRecords} records are included in this response. There are ${reData.TotalRowCount} total records available.`;
                            else
                                msg = `All ${reData.TotalRowCount} records are included in this response.`;

                            obj[re.RelatedEntity].Note = msg; // add the message to the object as "Note"
                            obj[re.RelatedEntity].MaxRecordsFilter = pre.maxRecords; // add the max records to the object as "MaxRecords"
                        }
                    }
                }
            }
        }

        // Companion payloads ride along under a reserved key, following the convention already set
        // by OldValues___ and RestoreContext___. This is what lets a composite cross the wire on any
        // path that serializes via GetDataObject — including the TransactionGroup envelope, which
        // carries whole records as EntityObjectJSON — with no change to the transport itself.
        if (this.HasCompanions) {
            const companions = await this.SerializeCompanions();
            if (companions.length > 0) {
                obj[COMPANION_PAYLOAD_KEY] = companions;
            }
        }

        return obj;
    }

    public async GetRelatedEntityData(re: EntityRelationshipInfo, filter: string = null, maxRecords: number = null): Promise<any[]> {
        const ret = await this.GetRelatedEntityDataExt(re, filter, maxRecords);
        return ret?.Data;
    }

    public async GetRelatedEntityDataExt(re: EntityRelationshipInfo, filter: string = null, maxRecords: number = null): Promise<{Data: any[], TotalRowCount: number}> {
        // we need to query the database to get related entity info
        const params = EntityInfo.BuildRelationshipViewParams(this, re, filter, maxRecords)
        const rv = new RunView(this.RunViewProviderToUse);
        const result = await rv.RunView(params, this._contextCurrentUser)
        if (result && result.Success) {
            return {
                Data: result.Results,
                TotalRowCount: result.TotalRowCount
            };
        }
        else
            return null;
    }

    private init() {
        this._compositeKey = null;
        this._resultHistory = [];
        this._recordLoaded = false;
        this._everSaved = false;
        this.clearProvenanceContexts();
        this._fields = [];
        this._fieldsHydrated = false;
        this._raw = null;
        this._rawConverted = null;
        this._fieldCache = null;
        this._codeNameCache = null;
        // Field construction is deferred to hydrateFieldsIfNeeded(). Constructor / init() stays
        // O(1). The work happens on first call to a Field-walking method (Save, Validate, .Fields,
        // .Set, etc.) — for read-only consumers (e.g. engine cache iteration via typed getters)
        // it never runs.
    }

    /**
     * Lazily builds `_Fields` from `EntityInfo.Fields` and populates them from `_raw` if present.
     * Idempotent: subsequent calls are O(1). One-way: once hydrated, the entity stays hydrated for
     * the rest of its lifetime.
     *
     * Called automatically by:
     *   - `Set()` / `SetMany()` (mutation requires Field instances for dirty tracking)
     *   - `Fields` getter (consumer wants the array)
     *   - `GetFieldByName()` / `GetFieldByCodeName()` (lookups)
     *   - `Save()` / `Delete()` / `Validate()` / `ValidateAsync()` (need full Field state)
     *
     * Pure readers via the generated `get FieldName()` → `Get('FieldName')` path stay in raw mode
     * and never trigger hydration.
     */
    private hydrateFieldsIfNeeded(): void {
        if (this._fieldsHydrated) return;
        this._fieldsHydrated = true;

        if (!this.EntityInfo) return;

        // 1. Allocate one EntityField per column. Check once whether any custom EntityField
        //    subclasses are registered in ClassFactory; in standard deployments none are, so we
        //    can instantiate EntityField directly without N string concatenations + factory lookups.
        const hasCustomEntityFieldRegistrations =
            MJGlobal.Instance.ClassFactory.GetAllRegistrations(EntityField).length > 0;
        const entityFields = this.EntityInfo.Fields;
        const skipDefaultValue = this._raw !== null;
        if (hasCustomEntityFieldRegistrations) {
            const prefix = this.EntityInfo.Name + '.';
            for (let i = 0; i < entityFields.length; i++) {
                const rawField = entityFields[i];
                const newField = MJGlobal.Instance.ClassFactory.CreateInstance<EntityField>(
                    EntityField,
                    prefix + rawField.Name,
                    rawField,
                    undefined,
                    skipDefaultValue
                );
                this._fields.push(newField);
            }
        } else {
            for (let i = 0; i < entityFields.length; i++) {
                this._fields.push(new EntityField(entityFields[i], undefined, skipDefaultValue));
            }
        }

        // 2. If we have raw data from LoadFromData, populate Fields and mark omitted fields as
        //    NotLoaded in a single pass.
        if (this._raw) {
            const raw = this._raw;
            for (let i = 0; i < this._fields.length; i++) {
                const field = this._fields[i];
                const value = this.rawValueFor(raw, field.EntityFieldInfo);
                if (value !== undefined) {
                    if (field.EntityFieldInfo.TSType === EntityFieldTSType.Date && (typeof value === 'string' || typeof value === 'number')) {
                        field.Value = new Date(value);
                    } else {
                        field.Value = value;
                    }
                } else {
                    field.MarkNotLoaded();
                }
            }
            // Raw data has been promoted into Fields — release the reference so we don't carry
            // duplicate state. Fields hold their own copies, so a frozen source no longer
            // constrains anything from here on.
            this._raw = null;
            this._rawConverted = null;
        } else {
            const denied = this.deniedReadFieldsForActiveUser();
            if (denied) {
                for (let i = 0; i < this._fields.length; i++) {
                    const field = this._fields[i];
                    if (denied.has(field.Name.trim().toLowerCase())) {
                        field.ClearAsNotLoaded();
                    }
                }
            }
        }
    }

    /**
     * Marks every field whose key the given HYDRATION SOURCE omitted as {@link EntityField.NotLoaded}.
     * Called only by the hydration entry points ({@link LoadFromData} both modes, {@link Hydrate},
     * {@link InnerLoad}) — never by plain {@link SetMany}, which is an incremental mutation API
     * where omitting a field means "leave it alone," not "this field was never loaded."
     * Both the field Name and CodeName are checked, case-insensitively, matching SetMany's key
     * acceptance: SetMany applies `{name: 'b'}` to a field called `Name`, so an exact-case lookup
     * here would mark the value it just applied as not loaded, and GetAll and the save would then
     * drop it.
     */
    private markFieldsOmittedBySourceAsNotLoaded(source: Record<string, unknown>): void {
        if (!source || typeof source !== 'object') return;
        // Exact keys first: a source keyed by the field names, the usual case, never builds the
        // case-insensitive key set. It is built once, on the first field the exact check misses.
        let presentKeys: Set<string> | null = null;
        for (const field of this.Fields) {
            if (BaseEntity.ownValuePresent(source, field.Name) || BaseEntity.ownValuePresent(source, field.CodeName)) {
                continue;
            }
            presentKeys ??= BaseEntity.normalizedPresentKeys(source);
            if (!presentKeys.has(field.Name.trim().toLowerCase()) && !presentKeys.has(field.CodeName.trim().toLowerCase())) {
                // Cleared, not just flagged: otherwise a default from construction, or the previous
                // record's value on a reload, reads back through Get() as if it had been loaded.
                field.ClearAsNotLoaded();
                if (field.IsPrimaryKey) {
                    this._compositeKey = null;
                }
            }
        }
    }

    /** Whether `source` holds `key` as its own property with a value (an inherited `constructor` does not count). */
    private static ownValuePresent(source: Record<string, unknown>, key: string): boolean {
        return source[key] !== undefined && Object.prototype.hasOwnProperty.call(source, key);
    }

    /** The keys of `source` that carry a value, trimmed and lowercased. */
    private static normalizedPresentKeys(source: Record<string, unknown>): Set<string> {
        const keys = new Set<string>();
        for (const key of Object.keys(source)) {
            if (source[key] !== undefined) {
                keys.add(key.trim().toLowerCase());
            }
        }
        return keys;
    }

    /**
     * This method will copy the values from the other entity object into the current one. This is useful for things like cloning a record.
     * This method will ONLY copy values for fields that exist in the current entity object. If the other object has fields that don't exist in the current object, they will be ignored.
     * @param other - the other entity object to copy values from
     * @param includePrimaryKeys - if true, the primary keys will be copied as well, if false, they will be ignored, defaults to false and generally you want to leave it that way
     * @param replaceOldValues - if true, the old values of the fields will be reset to the values provided in the other parameter, if false, they will be left alone, defaults to false and generally you want to leave it that way
     */
    public CopyFrom(other: BaseEntity, includePrimaryKeys: boolean = false, replaceOldValues: boolean = false): boolean {
        try {
            // Field security: a field THIS object's user may not read is skipped, not copied. The
            // source can be full width (another user's object, or a server-internal one), and
            // Set() refuses a denied field, which used to end the copy at the first one.
            const denied = this.deniedReadFieldsForActiveUser();
            // iterate through all of OUR fields and set them to the value of the other object, if they exist in the other object
            for (let field of this.Fields) {
                if (denied?.has(field.Name.trim().toLowerCase())) {
                    continue;
                }
                if (!field.IsPrimaryKey || includePrimaryKeys) {
                    const otherField = other.GetFieldByName(field.Name);
                    // Skip fields the SOURCE never loaded (D-3): copying their construction
                    // state would masquerade a default/null as real data on this entity.
                    if (otherField && !otherField.NotLoaded) {
                        this.Set(field.Name, otherField.Value);
                        if (replaceOldValues) {
                            field.ResetOldValue();
                        }
                    }
                }
            }
            return true;
        }
        catch (e) {
            LogError(`Error in BaseEntity.CopyFrom: ${e}`);
            return false;
        }
    }


    /**
     * The ContextCurrentUser is a property used to manually set the "current" user for scenarios, primarily on the server side, where the user changes per request. For situations where there is no global CurrentUser in the Metadata.Provider,
     * you MUST set this property to the user you want to use for the current operation. If you used Metadata.GetEntityObject() to get the entity object, this property will be set automatically for you as that method has a parameter that can
     * be provided for the ContextCurrentUser.
     *
     * **Field security.** An object holds only what its user may read, so assigning a different
     * user to an object that already holds a record narrows it to the new user: values the new
     * user may not read are dropped (the fields become not loaded) from this object, its IS-A
     * parent, its embedded records and the loaded children of its related-record collections,
     * which are given the same user. A read-only cache collection's children are the engine's own
     * instances and are left as they are. Nothing is widened: a field
     * the previous user could not read stays not loaded for a user who can, because its value was
     * never loaded. Set the user before loading wherever possible, so the record is loaded at the
     * right width in the first place.
     */
    public set ContextCurrentUser(user: UserInfo) {
        if (user === this._contextCurrentUser) {
            return;
        }
        this._contextCurrentUser = user;
        this.narrowHeldValuesForActiveUser(false);
        if (this._parentEntity) {
            this._parentEntity.ContextCurrentUser = user;
        }
        if (this._childEntity) {
            this._childEntity.ContextCurrentUser = user;
        }
        this.notifyCompanionsContextUserChanged(user);
    }
    public get ContextCurrentUser(): UserInfo {
        return this._contextCurrentUser;
    }


    /**
     * This method will create a new state for the object that is equivalent to a new record including default values.
     * @param newValues - optional parameter to set the values of the fields to something other than the default values. The expected parameter is an object that has properties that map to field names in this entity.
     * This is the same as creating a NewRecord and then using SetMany(), but it is a convenience/helper approach.
     * @returns
     */
    public NewRecord(newValues?: FieldValueCollection) : boolean {
        this._lifecycleEpoch++;
        this.init();
        this.discardJSONFieldObjects();
        this._everSaved = false; // Reset save state for new record
        DocumentNumberingEngine.Instance.ClearSystemAssignedMarkers(this);

        // Clear child entity state — new records don't have children yet
        this._childEntity = null;
        this._childAttachedProspectively = false;
        this._childEntities = null;
        this._childEntityDiscoveryDone = false;
        this._hasUnreadableISAChild = false;
        // Primary-key assignment for a new record.
        //
        // Warning, get recurses up the tree adding O(N^2) complexity.
        // If an entity tree exceeds 3 entities deep, we may want to
        // consider a more efficient approach. However, the efficient
        // option currently uses name reference to reach into the parent's
        // field and pull the key value, passing it down the chain.
        // That approach is more fragile and less idiomatic to the
        // rest of the entities codebase. So we settle for some
        // efficiency with SetLocal, but use get which gets the root's value
        // when setting keys.
        if (this._parentEntity) {
            this._parentEntity.NewRecord();
            // The parent's NewRecord() just nulled its back-link. Put this child back.
            this.linkParentBackToThisChild();
            for (const pk of this.EntityInfo.PrimaryKeys) {
                const parentValue = this._parentEntity.Get(pk.Name);
                if (parentValue != null) {
                    this.setLocal(pk.Name, parentValue);
                    // The shared PK is ReadOnly, so SetLocal above consumed its
                    // one-time write (_NeverSet -> false). Restore _NeverSet so the
                    // child's OWN mirror can be re-written if the shared key is set
                    // again this lifecycle — e.g. an explicit PK in newValues below,
                    // or a later Set('ID', ...). Without this, the routed Set would
                    // update the parent while the child's ReadOnly mirror stays
                    // locked at the adopted value, re-diverging the shared key.
                    this.GetFieldByName(pk.Name)?.ResetNeverSetFlag();
                }
            }
        } else if (this.EntityInfo.PrimaryKeys.length === 1) {
            // Root of an IS-A chain, or a standalone (non-IS-A) entity: generate
            // a single GUID/UUID PK here (SQL Server `uniqueidentifier` /
            // PostgreSQL `uuid`).
            const pk = this.EntityInfo.FirstPrimaryKey; // first-pk-ok: guarded by PrimaryKeys.length === 1 above
            if (!pk.AutoIncrement &&
                pk.IsUniqueIdentifier &&
                !this.Get(pk.Name)) {
                // Generate and set UUID for this primary key
                const uuid = uuidv4();
                this.Set(pk.Name, uuid);
                const field = this.GetFieldByName(pk.Name);
                if (field) {
                    // Reset the never set flag so that we can set this value later if needed, this is so that people who do deferred load after new record are still ok
                    field.ResetNeverSetFlag();
                }
            }
        }

        // Field security: a new record holds no default for a field its user may not read. The
        // field is not loaded instead, so GetAll() and every payload built from it leave it out
        // (the server refuses a restricted caller's input that names it), and the save omits it,
        // so the column takes its database default.
        this.narrowHeldValuesForActiveUser(true);

        // Apply caller-supplied values LAST so an explicit PK (or any routed
        // parent field) wins over the generated/adopted value instead of being
        // clobbered by the parent's NewRecord().
        if (newValues) {
            newValues.KeyValuePairs.filter(kv => kv.Value !== null && kv.Value !== undefined).forEach(kv => {
                this.Set(kv.FieldName, kv.Value);
            });
        }

        this.notifyEmbeddedNewRecord();
        this.RaiseEvent('new_record', null);
        return true;
    }

    /**
     * Required embeddeds are provisioned here so `{Field}_Object` is usable immediately
     * after `GetEntityObject` / `NewRecord`. Nullable embeddeds stay unexposed.
     */
    private notifyEmbeddedNewRecord(): void {
        if (!this.HasCompanions) {
            return;
        }
        for (const companion of this.Companions) {
            if (companion instanceof EmbeddedRecord) {
                companion.OnOwnerNewRecord();
            }
        }
    }

    /**
     * Gives every companion this object's new user: embedded records and the loaded children of
     * related-record collections take it. See {@link ContextCurrentUser}.
     */
    private notifyCompanionsContextUserChanged(user: UserInfo): void {
        if (!this.HasCompanions) {
            return;
        }
        for (const companion of this.Companions) {
            companion.OnOwnerContextUserChanged(user);
        }
    }

    /**
     * Drops every value this object holds that its user may not read: the field is left not
     * loaded and empty, or, before the fields are built, the key leaves the raw row (as a copy;
     * the row can be shared). A no-op when field security does not apply or the user is denied
     * nothing, which is the one boolean most entities pay.
     *
     * For the points where the user or the record changes WITHOUT a hydration source to narrow:
     * a user assigned to an object that already holds a record, and a new record's defaults.
     *
     * @param buildFields true to build the fields first when they are not built yet, as a new
     *        record needs: its defaults live in fields that are only created on first use.
     */
    private narrowHeldValuesForActiveUser(buildFields: boolean): void {
        const denied = this.deniedReadFieldsForActiveUser();
        if (!denied) {
            return;
        }
        if (!this._fieldsHydrated && !buildFields) {
            if (this._raw) {
                this._raw = OmitDeniedFieldKeys(this._raw, denied);
                this._rawConverted = null;
            }
            this.discardJSONFieldObjects();
            return;
        }
        let cleared = false;
        for (const field of this.Fields) {
            if (denied.has(field.Name.trim().toLowerCase()) && (!field.NotLoaded || field.Value !== null)) {
                field.ClearAsNotLoaded();
                cleared = true;
            }
        }
        if (cleared) {
            this.discardJSONFieldObjects(); // a parsed JSON object can hold a value just dropped
        }
    }



    // ────────────────────────────────────────────────────────────────────
    // Restore context — populated by callers immediately before Save() to
    // mark the resulting RecordChange row as a Restore (Source='Restore'
    // with RestoredFromID and optional RestoreReason populated).
    //
    // The context lives on the entity instance for exactly one Save() and
    // is consumed by the data provider when it generates the RecordChange
    // SQL. Callers should set the context, await Save(), then either
    // explicitly clear it via ClearRestoreContext() or rely on it being
    // overwritten on the next restore. We deliberately do NOT auto-clear
    // inside Save() because TransactionGroup execution is deferred — the
    // provider may capture the context now but use it later.
    // ────────────────────────────────────────────────────────────────────
    private _restoreContext: RestoreContext | null = null;

    /**
     * Returns the active restore context for the next save, if any.
     *
     * Read by the data provider when generating the RecordChange SQL: when
     * non-null, the resulting RecordChange row is written with
     * `Source='Restore'`, `RestoredFromID = SourceChangeID`, and
     * `RestoreReason = Reason`. Returns null for ordinary saves.
     */
    public get RestoreContext(): RestoreContext | null {
        return this._restoreContext;
    }

    /**
     * Marks the next Save() as a restore from a historical RecordChange row.
     *
     * The provider will write a new RecordChange entry with `Source='Restore'`,
     * `RestoredFromID` pointing at `sourceChangeId`, and `RestoreReason` set to
     * `reason` (or NULL). This produces an auditable lineage chain that the
     * timeline UI can render via the `RestoredFromID` foreign key.
     *
     * The context is consumed exactly once per Save() and persists on the
     * entity until either (a) overwritten by a subsequent SetRestoreContext()
     * call or (b) explicitly cleared via ClearRestoreContext(). It is NOT
     * auto-cleared inside Save() because TransactionGroup execution is
     * deferred — see the comment on `_restoreContext` for details.
     *
     * @param sourceChangeId The ID of the historical RecordChange row whose
     *   state is being restored. Required; throws if empty.
     * @param reason Optional user-entered explanation captured at restore
     *   time. Persisted to RecordChange.RestoreReason for audit purposes.
     *
     * @example
     *   record.SetRestoreContext(versionId, 'Reverting incorrect Q2 entries');
     *   const ok = await record.Save();
     *   record.ClearRestoreContext();
     */
    private clearProvenanceContexts(): void {
        this._restoreContext = null;
        this._cloneContext = null;
        this._syncContext = null;
    }

    private hasActiveProvenanceContext(): boolean {
        return this._restoreContext !== null || this._cloneContext !== null || this._syncContext !== null;
    }

    private propagateProvenanceContexts(visited: Set<BaseEntity> = new Set()): void {
        if (visited.has(this)) {
            return;
        }
        visited.add(this);
        if (this._parentEntity && !visited.has(this._parentEntity)) {
            this._parentEntity._restoreContext = this._restoreContext;
            this._parentEntity._cloneContext = this._cloneContext;
            this._parentEntity._syncContext = this._syncContext;
            this._parentEntity.propagateProvenanceContexts(visited);
        }
        if (this._childEntity && !visited.has(this._childEntity)) {
            this._childEntity._restoreContext = this._restoreContext;
            this._childEntity._cloneContext = this._cloneContext;
            this._childEntity._syncContext = this._syncContext;
            this._childEntity.propagateProvenanceContexts(visited);
        }
    }

    public SetRestoreContext(sourceChangeId: string, reason: string | null = null): void {
        if (!sourceChangeId || typeof sourceChangeId !== 'string') {
            throw new Error('BaseEntity.SetRestoreContext: sourceChangeId is required and must be a non-empty string');
        }
        this._restoreContext = { SourceChangeID: sourceChangeId, Reason: reason ?? null };
        this._cloneContext = null;
        this._syncContext = null;
        this.propagateProvenanceContexts();
    }

    /**
     * Clears any pending restore context. Safe to call when no context is set.
     * Recommended after Save() returns so a subsequent ordinary save isn't
     * accidentally tagged as a restore.
     */
    public ClearRestoreContext(): void {
        this._restoreContext = null;
        this.propagateProvenanceContexts();
    }

    private _cloneContext: CloneContext | null = null;

    /**
     * Returns the active clone context for the next save, if any.
     *
     * Read by the data provider when generating the RecordChange SQL: when
     * non-null, the resulting RecordChange row is written with
     * `Source='Clone'` and `ChangeContext` populated with structured JSON provenance.
     * Returns null for ordinary saves.
     */
    public get CloneContext(): CloneContext | null {
        return this._cloneContext;
    }

    /**
     * Marks the next Save() as part of a record clone operation.
     *
     * The provider will write a new RecordChange entry with `Source='Clone'`
     * and `ChangeContext` populated with structured JSON provenance.
     *
     * The context persists on the entity until either (a) overwritten by a
     * subsequent SetCloneContext() call or (b) explicitly cleared via
     * ClearCloneContext(). It is NOT auto-cleared inside Save() because
     * TransactionGroup execution is deferred.
     *
     * @param context Structured clone context. Throws if missing required fields.
     */
    public SetCloneContext(context: CloneContext): void {
        if (!context || !context.CloneLogID || !context.SourceRecordID || !context.RootEntityName) {
            throw new Error('BaseEntity.SetCloneContext: context is required with CloneLogID, SourceRecordID, and RootEntityName');
        }
        this._cloneContext = context;
        this._restoreContext = null;
        this._syncContext = null;
        this.propagateProvenanceContexts();
    }

    /**
     * Clears any pending clone context. Safe to call when no context is set.
     */
    public ClearCloneContext(): void {
        this._cloneContext = null;
        this.propagateProvenanceContexts();
    }

    private _syncContext: SyncContext | null = null;

    /**
     * Returns the active sync context for the next save or delete, if any.
     *
     * Read by the data provider when generating the RecordChange SQL: when
     * non-null, the resulting RecordChange row is written with
     * `Source='Sync'`, `IntegrationID` (when provided), and `ChangeContext`
     * populated with structured JSON provenance. Returns null for ordinary saves.
     */
    public get SyncContext(): SyncContext | null {
        return this._syncContext;
    }

    /**
     * Marks the next Save() or Delete() as part of an MJ Peer Sync operation.
     *
     * The provider will write a new RecordChange entry with `Source='Sync'`
     * and `ChangeContext` populated with structured JSON provenance.
     *
     * @param context Structured sync context. Throws if missing required fields.
     */
    public SetSyncContext(context: SyncContext): void {
        if (
            !context ||
            !context.OriginDeploymentID ||
            !context.PairingID ||
            !context.RunID ||
            !Array.isArray(context.OriginChangeIDs)
        ) {
            throw new Error(
                'BaseEntity.SetSyncContext: context is required with OriginDeploymentID, PairingID, RunID, and OriginChangeIDs',
            );
        }
        this._syncContext = context;
        this._restoreContext = null;
        this._cloneContext = null;
        this.propagateProvenanceContexts();
    }

    /**
     * Clears any pending sync context. Safe to call when no context is set.
     */
    public ClearSyncContext(): void {
        this._syncContext = null;
        this.propagateProvenanceContexts();
    }


    // Holds the current pending save observable (if any)
    private _pendingSave$: Observable<boolean> | null = null;

    /**
     * Saves the current state of the object to the database. Uses the active provider to handle the actual saving of the record.
     * If the record is new, it will be created, if it already exists, it will be updated.
     *
     * Debounces multiple calls so that if Save() is called again while a save is in progress,
     * the second call will simply receive the same result as the first.
     *
     * ## IS-A entities: one Save() writes the whole chain
     *
     * For a Table-Per-Type child, this saves EVERY level — root first, then down to this entity —
     * inside one transaction, with a single primary key shared across all of them. Set fields
     * belonging to any ancestor directly on this object; {@link Set} routes each one to the entity
     * that owns it. There is no depth limit.
     *
     * ```typescript
     * // Webinar IS-A Meeting IS-A Product
     * const webinar = await md.GetEntityObject<WebinarEntity>('Webinars', contextUser);
     * webinar.NewRecord();
     * webinar.RecordingURL = '...';   // Webinar's own
     * webinar.StartTime    = start;   // Meeting's
     * webinar.Name         = 'Q1';    // Product's — set on the SAME object
     * await webinar.Save();           // writes Product, Meeting, Webinar
     * ```
     *
     * Do NOT create the parent separately and then try to attach a child to it — `NewRecord()`
     * starts a new chain rather than adopting an existing parent row, so that produces a second
     * parent and a primary-key conflict.
     *
     * If a PARENT level fails validation, this returns false and the failure is reported on THIS
     * entity's result as `Failed to save parent entity '<Name>': <detail>`. The commonest cause is a
     * NOT NULL column on an ancestor table that was never set — the child looks complete and the
     * save still fails. (Before v5.50.0 that result was recorded only on the parent object, so the
     * caller saw `false` with a null `LatestResult` and an empty `ResultHistory`.)
     *
     * @see {@link ISAParent} to inspect the parent instance directly
     * @see packages/MJCore/docs/isa-relationships.md — "Creating a Child Record"
     *
     * @param options
     * @returns Promise<boolean>
     */
    private getChainMutationEpoch(): number {
        let total = 0;
        for (let level: BaseEntity | null = this; level; level = level._parentEntity) {
            total += level._mutationEpoch;
        }
        return total;
    }

    private runDebouncedSave(work: () => Promise<boolean>): Promise<boolean> {
        let resolveSettled!: () => void;
        const settledPromise = new Promise<void>(resolve => {
            resolveSettled = resolve;
        });
        this._pendingSaveSettled = settledPromise;
        this._pendingSaveMutationEpoch = this.getChainMutationEpoch();
        const run = (async () => {
            try {
                return await work();
            } finally {
                this._pendingSave$ = null;
                if (this._pendingSaveSettled === settledPromise) {
                    this._pendingSaveSettled = null;
                }
                resolveSettled();
            }
        })();
        this._pendingSave$ = from(run).pipe(shareReplay(1));
        return firstValueFrom(this._pendingSave$);
    }

    public async Save(options?: EntitySaveOptions): Promise<boolean> {
        // JSONType safety net: pick up in-place edits made through un-proxied references across
        // this entity, its IS-A chain, and its companions BEFORE dirty evaluation or plan building.
        this.flushChainAndCompanionsJSONFieldObjects();

        if (options?.IsParentEntitySave) {
            return this._innerSave(options);
        }

        // If a save is already in progress, debounce pure duplicate calls onto its shared result.
        // When mutations occurred after the in-flight save started, wait for it to settle and run
        // a follow-up save so the newer edits are persisted before this caller resolves.
        if (this._pendingSave$) {
            const mutatedDuringSave = this.getChainMutationEpoch() !== this._pendingSaveMutationEpoch;
            if (!mutatedDuringSave) {
                return firstValueFrom(this._pendingSave$);
            }
            const firstResult = await firstValueFrom(this._pendingSave$);
            await this.EnsureSaveComplete();
            this.flushChainAndCompanionsJSONFieldObjects();
            if (this.Dirty || options?.IgnoreDirtyState || options?.ReplayOnly) {
                return this.Save(options);
            }
            return firstResult;
        }

        const chainSave$ = this.findChainSaveToShare();
        if (chainSave$ && !this._childEntity) {
            // A parent's save that reaches this leaf by calling its Save(), companions included.
            return firstValueFrom(chainSave$);
        }

        if (this.HasCompanions) {
            const plan = this.BuildSavePlan(true, options);
            if (plan.NodeCount > 1) {
                if (this.TransactionGroup) {
                    throw new Error(
                        `${this.EntityInfo?.Name}: cannot save related-record collections while enrolled in a ` +
                        `TransactionGroup. The group defers the parent's write until Submit(), so the graph's ` +
                        `child records would persist against a parent row that does not exist yet. Save the ` +
                        `composite record on its own — entity.Save() is already atomic for its collections — ` +
                        `or detach it from the TransactionGroup first.`,
                    );
                }
                // The chain save in flight doesn't write this level's companions, so this graph follows it.
                return this.runDebouncedSave(async () => {
                    if (chainSave$) {
                        await firstValueFrom(chainSave$);
                    }
                    return this.saveGraph(plan, options);
                });
            }
        }

        if (chainSave$) {
            return firstValueFrom(chainSave$);
        }
        return this.runDebouncedSave(() => this._innerSave(options));
    }

    /**
     * Finds a save in flight on another level of this record's IS-A chain that also covers a save of
     * this record.
     *
     * - A parent hands its save to its leaf, so it shares a save already running below it.
     * - A child shares a parent's save only while that save is still choosing the subtype. After that
     *   the parent waits for the child, so a child that waited for the parent would never finish.
     *
     * A parent that allows several subtypes isn't linked to them, so it and each of its subtypes
     * save independently.
     */
    private findChainSaveToShare(): Observable<boolean> | null {
        for (let below = this._childEntity; below; below = below._childEntity) {
            if (below._pendingSave$) {
                return below._pendingSave$;
            }
        }
        let level: BaseEntity = this;
        while (level._parentEntity?._childEntity === level) {
            level = level._parentEntity;
            if (level._reconcilingSubtype) {
                return level._pendingSave$;
            }
        }
        return null;
    }
    
    /**
     * Private, internal method to handle saving the current state of the object to the database. This method is called by the public facing Save() method
     * and is debounced to prevent multiple calls from being executed simultaneously.
     * @param options
     * @returns
     */
    private async _innerSave(options?: EntitySaveOptions) : Promise<boolean> {
        const startResultSeq = this._resultHistorySequence;
        const newResult = new BaseEntityResult();
        newResult.StartedAt = new Date();
        const enclosing = this._unitOfWork;
        let part: UnitOfWorkPart | null = null;
        let scope: EntityTransactionScope | null = null;
        let ownRowFinalized = false;
        let databaseWriteFailed = false;

        try {
            this.flushChainAndCompanionsJSONFieldObjects(); // idempotent; covers graph-node saves that bypass Save()
            const initialDirtyState = this.Dirty; // save this because parent entity save cycle, if any, will clear their dirty flags

            const _options: EntitySaveOptions = options ? options : new EntitySaveOptions();

            if (
                !_options.IsParentEntitySave &&
                !_options.ReplayOnly &&
                !BaseEntity.hasReconciledSaveChain(_options, this.RootEntity)
            ) {
                let reconcileOutcome: SubtypeChainReconcileOutcome;
                this._reconcilingSubtype = true;
                try {
                    reconcileOutcome = await this.reconcileISAChainBeforeSave(_options);
                } finally {
                    this._reconcilingSubtype = false;
                }
                if (reconcileOutcome.kind === 'handled') {
                    return reconcileOutcome.result;
                }
            }

            if (this._childEntity && !_options.IsParentEntitySave) {
                if (this.hasActiveProvenanceContext()) {
                    this.propagateProvenanceContexts();
                }
                const leaf = this.LeafEntity;
                const root = this.RootEntity;
                const delegatedOptions = Object.assign(new EntitySaveOptions(), _options);
                BaseEntity.markReconciledSaveChain(delegatedOptions, root);
                let leafSaved: boolean;
                try {
                    leafSaved = await leaf.Save(delegatedOptions);
                } finally {
                    BaseEntity.unmarkReconciledSaveChain(delegatedOptions, root);
                }
                if (!leafSaved && startResultSeq === this._resultHistorySequence && leaf.LatestResult) {
                    this.copyFailureResultFrom(leaf.LatestResult);
                }
                return leafSaved;
            }

            const hasActiveDriver =
                !this._parentEntity &&
                !_options.IsParentEntitySave &&
                Boolean(this.EntityInfo?.SubtypeSelectorConfig?.Driver) &&
                (await this.ResolveSubtypeDriver()) !== null;
            const isISAInitiator = (Boolean(this._parentEntity) || hasActiveDriver) && !_options.IsParentEntitySave;

            scope = await this.beginEntityTransactionScope(isISAInitiator);
            const scopeOpened = scope !== null;

            if (isISAInitiator && !this.TransactionGroup &&
                (scopeOpened || this.ProviderToUse?.SupportsEntityTransactions !== true)) {
                part = BaseEntity.beginUnitOfWork(enclosing, BaseEntity.captureChains([this]));
            }

            // Save parent chain first (root → branch → immediate parent)
            // Parent calls Save() recursively which handles its own parents, permissions, validation
            if (this._parentEntity) {
                const parentSaveOptions = new EntitySaveOptions();
                parentSaveOptions.IgnoreDirtyState = _options.IgnoreDirtyState;
                parentSaveOptions.SkipEntityAIActions = _options.SkipEntityAIActions;
                parentSaveOptions.SkipEntityActions = _options.SkipEntityActions;
                parentSaveOptions.ReplayOnly = _options.ReplayOnly;
                parentSaveOptions.SkipOldValuesCheck = _options.SkipOldValuesCheck;
                if (_options.ConcurrencyBaseline) {
                    const parentChainFieldNames = new Set<string>();
                    for (let anc: BaseEntity | null = this._parentEntity; anc; anc = anc._parentEntity) {
                        for (const f of anc.EntityInfo.Fields) {
                            parentChainFieldNames.add(f.Name);
                            parentChainFieldNames.add(f.CodeName);
                        }
                    }
                    const filteredParentBaseline: Record<string, unknown> = {};
                    let hasParentBaseline = false;
                    for (const [k, v] of Object.entries(_options.ConcurrencyBaseline)) {
                        if (parentChainFieldNames.has(k)) {
                            filteredParentBaseline[k] = v;
                            hasParentBaseline = true;
                        }
                    }
                    if (hasParentBaseline) {
                        parentSaveOptions.ConcurrencyBaseline = filteredParentBaseline;
                    }
                }
                parentSaveOptions.ConcurrencyCheck = _options.ConcurrencyCheck;
                parentSaveOptions.SkipAsyncValidation = _options.SkipAsyncValidation;
                parentSaveOptions.IsParentEntitySave = true;
                parentSaveOptions.ISAActiveChildEntityName = this.EntityInfo.Name;

                if (this.hasActiveProvenanceContext()) {
                    this.propagateProvenanceContexts();
                } else if (this._parentEntity.hasActiveProvenanceContext()) {
                    this._parentEntity.propagateProvenanceContexts();
                }

                const parentResult = await this._parentEntity.Save(parentSaveOptions); // we know parent entity exists hre
                if (!parentResult) {
                    // Capture parent failure BEFORE rollbackChainSave restores pre-save ResultHistory
                    // on any ancestor that reached finalizeSave() before failing in AfterSave/commit.
                    const parentLatest = this._parentEntity.LatestResult;
                    const parentErrors = parentLatest?.Errors ?? [];

                    const scopeToRollback = scope;
                    scope = null;
                    await this.rollbackChainSave(scopeToRollback, part);

                    if (startResultSeq === this._resultHistorySequence) {
                        // A failed parent commonly reports its detail ONLY in Errors (validation
                        // failures leave Message empty), so fall back to the error text rather than
                        // handing the caller a message that says nothing.
                        const detail =
                            parentLatest?.Message ||
                            parentErrors.map(e => e?.Message ?? String(e)).filter(Boolean).join('; ') ||
                            'no error detail was reported by the parent';
                        newResult.Success = false;
                        newResult.Type = this.IsSaved ? 'update' : 'create';
                        newResult.Message =
                            `Failed to save parent entity '${this._parentEntity.EntityInfo?.Name}': ${detail}`;
                        // Surface the parent's field-level errors so the caller can act on them.
                        newResult.Errors = parentErrors;
                        if (parentLatest?.ConcurrencyConflict) {
                            newResult.ConcurrencyConflict = parentLatest.ConcurrencyConflict;
                        }
                        newResult.AccessDenied = parentLatest?.AccessDenied === true;
                        if (parentLatest?.ConstraintViolation) {
                            newResult.ConstraintViolation = parentLatest.ConstraintViolation;
                        }
                        // When `detail` was built from `parentErrors` (no parent Message), `Message` already renders
                        // them — say so, or CompleteMessage repeats every one.
                        newResult.MessageIncludesErrors = !parentLatest?.Message && parentErrors.length > 0;
                        newResult.OriginalValues = this.Fields.map(f => { return {FieldName: f.CodeName, Value: f.OldValue} });
                        newResult.EndedAt = new Date();
                        this.RegisterResultHistoryEntry(newResult);
                    }

                    return false;
                }

                // Mirror parent primary keys downward so DB-generated or server-overridden PKs
                // are present on this child before disjoint checks and child Save().
                for (const pk of this._parentEntity.EntityInfo.PrimaryKeys) {
                    const parentVal = this._parentEntity.Get(pk.Name);
                    if (parentVal !== null && parentVal !== undefined) {
                        const localPkField = this.GetFieldByName(pk.Name);
                        if (localPkField && localPkField.Value !== parentVal) {
                            this.mirrorSharedKey(pk.Name, parentVal);
                            this._compositeKey = null;
                        }
                    }
                }
            }

            const type: EntityPermissionType = this.IsSaved ? EntityPermissionType.Update : EntityPermissionType.Create;
            const saveSubType = this.IsSaved ? 'update' : 'create';
            this.CheckPermissions(type, true, _options) // this will throw an error and exit out if we don't have permission
            this.CheckFieldLevelUpdatePermissions() // field-level security — throws if a dirty field is not updatable by this user
            this.ApplyFieldLevelCreateSuppression() // field-level security on INSERT — omits fields, never rejects

            // IS-A disjoint subtype enforcement: on CREATE, ensure parent record
            // isn't already claimed by another child type (e.g., can't create Meeting
            // if a Publication already exists with the same Product ID).
            // Skipped when the parent entity has AllowMultipleSubtypes = true,
            // which permits overlapping child types (e.g., Person -> Member + Volunteer).
            if (!this.IsSaved && this.EntityInfo.IsChildType && !_options.ReplayOnly) {
                const parentEntityInfo = this.EntityInfo.ParentEntityInfo;
                if (parentEntityInfo && !parentEntityInfo.AllowMultipleSubtypes) {
                    await this.EnforceDisjointSubtype();
                }
            }

            if (_options.IgnoreDirtyState || initialDirtyState || _options.ReplayOnly) {
                if (!_options.ReplayOnly) {
                    const gateError = EntityLifecyclePolicyEngine.Instance.CheckWritePermissionGate(
                        this,
                        this.IsSaved ? 'Update' : 'Create',
                        this.ActiveUser,
                        this.isDatabaseProvider(),
                    );
                    if (gateError) {
                        throw new Error(gateError);
                    }
                }

                // Raise save_started event only when we're actually going to save
                this.RaiseEvent('save_started', null, saveSubType);

                if (!this.ProviderToUse) {
                    throw new Error('No provider set');
                }
                else  {
                    let valResult = new ValidationResult();
                    if (_options.ReplayOnly) {
                        valResult.Success = true; // bypassing validation since we are in replay only....
                    }
                    else {
                        // First run synchronous validation (suppressing sync subtype-driver validation
                        // on self and already-saved IS-A ancestors so each level's validateSubtypeDriverAsync
                        // runs its driver's Validate exactly once)
                        this.setChainInSaveValidation(true);
                        try {
                            valResult = this.Validate();
                        } finally {
                            this.setChainInSaveValidation(false);
                        }

                        // Determine if we should run async validation, in order of authority:
                        //   1. An explicit SkipAsyncValidation in the options.
                        //   2. An explicit DefaultSkipAsyncValidation override on the subclass.
                        //   3. Neither: run it if — and only if — a subclass wrote a ValidateAsync
                        //      to run. Overriding the method IS the request to run it.
                        //
                        // Case 3 is the fix for a silent no-op. The default is `true`, and the base
                        // ValidateAsync just returns success, so skipping costs a subclass that did
                        // not override it precisely nothing. The flag's only reachable effect was
                        // therefore to disable the async rules of subclasses that WROTE async rules
                        // and never learned a second, separate getter had to be overridden too —
                        // which the ValidateAsync docstring did not mention while promising the
                        // method was "automatically called by Save()".
                        //
                        // That is how OrderEntityServer.ValidateAsync — holding both the "cannot
                        // confirm an order with no lines" guard and an entire per-line validation
                        // loop — was dead on every save in production, and it is the same reasoning
                        // that already exempts companions below.
                        const skipAsyncValidation = _options.SkipAsyncValidation !== undefined
                            ? _options.SkipAsyncValidation
                            : IsMemberOverridden(this, 'DefaultSkipAsyncValidation', BaseEntity)
                                ? this.DefaultSkipAsyncValidation
                                : !IsMemberOverridden(this, 'ValidateAsync', BaseEntity);

                        // If not skipping async validation, run it - even if sync validation failed
                        // This ensures all validation errors (sync and async) are collected
                        if (!skipAsyncValidation) {
                            const asyncResult = await this.ValidateAsync();

                            // Combine the results of both validations
                            // If either validation fails, the overall result fails
                            valResult.Success = valResult.Success && asyncResult.Success;

                            // Add any async validation errors to the result
                            asyncResult.Errors.forEach(error => {
                                valResult.Errors.push(error);
                            });
                        }

                        // Companion async validation runs REGARDLESS of skipAsyncValidation.
                        //
                        // That flag exists so an entity can opt out of its OWN expensive async
                        // rules; applying it to companions silently disables cross-child invariants.
                        // That is not hypothetical — it is exactly how OrderEntityServer's
                        // ValidateAsync, holding both the "cannot confirm an order with no lines"
                        // guard and the entire per-line validation loop, became dead code on every
                        // save in production: the class never overrode DefaultSkipAsyncValidation
                        // (which defaults to true) and no caller ever passed SkipAsyncValidation:false.
                        await this.validateCompanionsAsync(valResult);
                        await this.validateSubtypeDriverAsync(valResult);
                    }
                    if (valResult.Success) {
                        // Run registered PreSave hooks (e.g., tenant validation) and subtype driver BeforeSave
                        await this.runPreSaveHooks();
                        if (!_options.ReplayOnly) {
                            await this.runSubtypeDriverBeforeSave();
                        }

                        // Optimistic-UI hook: every pre-flight check (Validate, ValidateAsync,
                        // PreSave hooks) has passed and the DB write is imminent. Fire the optional
                        // OnValidated callback so a UI can render the now-known-valid change before
                        // the persistence round-trip. A callback bug must never abort the save.
                        // Excluded on ReplayOnly: replay bypasses validation (valResult is forced
                        // Success above without running Validate/ValidateAsync), so the "known-valid"
                        // guarantee the hook relies on does not hold for a replay.
                        if (_options.OnValidated && !_options.ReplayOnly) {
                            try {
                                _options.OnValidated(this);
                            }
                            catch (cbErr: any) {
                                LogError(`EntitySaveOptions.OnValidated callback threw (ignored): ${cbErr?.message ?? String(cbErr)}`);
                            }
                        }

                        // Re-check field update rules and create suppression after all async pre-save steps
                        this.CheckFieldLevelUpdatePermissions();
                        this.ApplyFieldLevelCreateSuppression();

                        const saveTelemetryId = TelemetryManager.Instance.StartEvent(
                            'Custom',
                            'BaseEntity.Save',
                            {
                                operationName: 'BaseEntity.Save',
                                EntityName: this.EntityInfo?.Name,
                                SaveSubType: saveSubType,
                            },
                            this.ActiveUser?.ID
                        );
                        const preSaveSnapshot = !this.TransactionGroup ? this.captureFieldsBeforeProviderSave() : undefined;
                        this._inFlightSaveBaseline = preSaveSnapshot?.fields ?? null;
                        let data: Record<string, unknown> | null;
                        try {
                            data = await this.ProviderToUse.Save(this, this.ActiveUser, _options) as Record<string, unknown> | null;
                            TelemetryManager.Instance.EndEvent(saveTelemetryId, { success: !!data });
                        } catch (saveErr) {
                            TelemetryManager.Instance.EndEvent(saveTelemetryId, {
                                success: false,
                                error: saveErr instanceof Error ? saveErr.message : String(saveErr),
                            });
                            databaseWriteFailed = BaseEntity.getProviderType(this.ProviderToUse) === ProviderType.Database;
                            throw saveErr;
                        } finally {
                            if (this._inFlightSaveBaseline === preSaveSnapshot?.fields) {
                                this._inFlightSaveBaseline = null;
                            }
                        }
                        const wasNewBeforeFinalize = !this.IsSaved;
                        if (!this.TransactionGroup) {
                            // no transaction group, so we have our results here
                            const result = this.finalizeSave(data, saveSubType, _options, preSaveSnapshot);

                            // Settle the scope this entity opened, if any (only the initiator holds
                            // one). The provider can fail by RETURNING falsy data rather than
                            // throwing — a validate-type entity action rejecting the save does
                            // exactly that — and committing on that path would persist the parent
                            // chain around a leaf that reported failure: precisely the torn write
                            // this scope exists to prevent.
                            if (result) {
                                ownRowFinalized = true;
                                if (!_options.ReplayOnly) {
                                    await this.runSubtypeDriverAfterSave(wasNewBeforeFinalize);
                                }
                                const scopeToCommit = scope;
                                scope = null;
                                await this.commitEntityTransactionScope(scopeToCommit);
                                await BaseEntity.settleCommit(part);
                                if (!_options.IsParentEntitySave && !_options.ReplayOnly) {
                                    if (enclosing) {
                                        enclosing.DeferredPostSaveRoots.push(this);
                                    } else {
                                        await this.runChainPostSaveHooks();
                                    }
                                }
                            }
                            else {
                                const scopeToRollback = scope;
                                scope = null;
                                await this.rollbackChainSave(scopeToRollback, part);
                            }

                            return result;
                        }
                        else {
                            // Enlist SubtypeSelector.Driver AfterSave inside the open group transaction
                            // so it runs atomically (and rolls back the group if it throws), matching direct Save().
                            // Finalize the entity before running AfterSave so the hook observes IsSaved === true
                            // and any server-returned values, restoring the pre-save snapshot if the group rolls back.
                            let finalizedInAfterSaveHook = false;
                            const preFinalizeSnapshots = BaseEntity.captureChains([this]);
                            if (!_options.ReplayOnly && this.EntityInfo?.SubtypeSelectorConfig?.Driver) {
                                this.TransactionGroup.RegisterInTransactionAfterSave(this, async (resultRecord) => {
                                    const finalized = this.finalizeSave(
                                        resultRecord as BaseEntity | Record<string, unknown> | null | undefined,
                                        saveSubType,
                                        _options
                                    );
                                    if (!finalized) {
                                        return;
                                    }
                                    finalizedInAfterSaveHook = true;
                                    await this.runSubtypeDriverAfterSave(wasNewBeforeFinalize);
                                });
                            }
                            // we are part of a transaction group, so we return true and subscribe to the transaction groups' events and do the finalization work then
                            const latestQueuedSaveItem = this.TransactionGroup
                                .GetPendingItemsForEntity(this)
                                .filter((t) => t.OperationType !== 'Delete')
                                .at(-1);
                            const saveNotifSub = this.TransactionGroup.TransactionNotifications$.subscribe(({ success, results, error }) => {
                                if (success) {
                                    // Unsubscribe only upon terminal commit so Submit(true) retries still finalize (R10-H5).
                                    saveNotifSub.unsubscribe();
                                }
                                const transItem = success && results
                                    ? (latestQueuedSaveItem
                                          ? results.find(r => r.Transaction === latestQueuedSaveItem)
                                          : results.find(r => r.Transaction.BaseEntity === this))
                                    : undefined;
                                if (transItem) {
                                    const finalized = finalizedInAfterSaveHook || this.finalizeSave(transItem.Result, saveSubType, _options); // we get the resulting data from the transaction result, not data above as that will be blank when in a TG
                                    if (finalized && !_options.ReplayOnly && !_options.IsParentEntitySave) {
                                        void this.runChainPostSaveHooks().catch(hookErr => {
                                            LogError(`PostSave hook failed after TransactionGroup commit on '${this.EntityInfo?.Name}': ${BaseEntity.errorText(hookErr)}`);
                                        });
                                    }
                                }
                                else {
                                    if (finalizedInAfterSaveHook) {
                                        this._pendingPostSave = null;
                                        BaseEntity.restoreChains(preFinalizeSnapshots);
                                        finalizedInAfterSaveHook = false;
                                    }
                                    // The transaction group failed / rolled back, OR (should never happen) reported success
                                    // without a result for this entity. Either way, RECORD the failure on ResultHistory rather
                                    // than throwing. This handler runs ASYNCHRONOUSLY — after Save() has already returned true and
                                    // its enclosing try/catch has unwound — so a throw here has no catch to reach: rxjs routes a
                                    // throwing next-handler to reportUnhandledError, which re-throws it on a fresh tick, producing
                                    // an uncaughtException that exits the whole host process (MJServer only guards
                                    // unhandledRejection). The transaction has already rolled back and Submit() returns false; the
                                    // caller's error handling still runs. Mirrors the Delete() transaction-group-failure path below.
                                    const err = error ?? (success ? new Error('Transaction group did not return a result for the entity object') : undefined);
                                    if (startResultSeq === this._resultHistorySequence) {
                                        // no new result was recorded elsewhere, so add one here (mirrors Save()'s own catch block)
                                        newResult.Success = false;
                                        newResult.Type = saveSubType ?? (this.IsSaved ? 'update' : 'create');
                                        newResult.Message = err?.message ?? (err != null ? String(err) : 'Transaction group failed');
                                        newResult.Errors = err?.Errors || [];
                                        newResult.OriginalValues = this.Fields.map(f => { return {FieldName: f.CodeName, Value: f.OldValue} });
                                        newResult.EndedAt = new Date();
                                        this.RegisterResultHistoryEntry(newResult);
                                    }
                                }
                            });
                            if (latestQueuedSaveItem) {
                                // Unsubscribe immediately if this queued Save is later cancelled/coalesced (R9-M1, R9-M2).
                                latestQueuedSaveItem.AddCancelHook(() => saveNotifSub.unsubscribe());
                            }
                            return true;
                        }
                    }
                    else {
                        throw valResult; // pass this along to the caller
                    }
                }
            }
            else {
                // Nothing to save — but the scope opened above (an IS-A initiator whose whole chain
                // is clean) must still be settled. Returning with it open leaked the provider's
                // ambient transaction: every subsequent write joined a transaction nobody would ever
                // commit, so later "successful" saves were silently non-durable. Committing an
                // empty scope writes nothing; it only releases the transaction.
                const scopeToCommit = scope;
                scope = null;
                await this.commitEntityTransactionScope(scopeToCommit);
                await BaseEntity.settleCommit(part);
                if (!_options.IsParentEntitySave && !_options.ReplayOnly) {
                    if (enclosing) {
                        enclosing.DeferredPostSaveRoots.push(this);
                    } else {
                        await this.runChainPostSaveHooks();
                    }
                }
                return true; // nothing to save since we're not dirty
            }
        }
        catch (e: any) {
            const scopeToRollback = scope;
            scope = null;
            await this.rollbackChainSave(scopeToRollback, part);

            if (ownRowFinalized || startResultSeq === this._resultHistorySequence) {
                // this means that NO new results were added to the history anywhere
                // so we need to add a new result to the history here
                newResult.Success = false;
                newResult.Type = this.IsSaved ? 'update' : 'create';
                if (databaseWriteFailed) {
                    this.applyDatabaseWriteFailure(newResult, e, 'save');
                } else {
                    newResult.Message = e.message || null;
                    newResult.Errors = e.Errors || [];
                }
                newResult.OriginalValues = this.Fields.map(f => { return {FieldName: f.CodeName, Value: f.OldValue} });
                newResult.EndedAt = new Date();
                this.RegisterResultHistoryEntry(newResult);
            }

            return false;
        }
    }

    /**
     * Extension hook invoked during `Save()` when `EntityInfo.SubtypeSelectorConfig.RequireResolvedSubtype`
     * is `true`.
     *
     * Default behavior enforces the conditional requirement: when the selector resolves to a subtype
     * entity, that subtype row must be attached on save (checked immediately after this hook), while
     * records whose selector resolves to `null` (e.g. a plain Chat `MJ: Conversations` row whose type
     * has no `ExtensionEntity`) are allowed to save as bare parent records.
     *
     * Subclasses for strict "every parent row must have a subtype" families may override this method
     * to return `Boolean(resolvedSubtype && resolvedSubtype.trim().length > 0)` (or enforce custom
     * business rules on which subtypes are permitted).
     */
    protected ValidateRequiredSubtype(_resolvedSubtype: string | null): Promise<boolean> | boolean {
        return true;
    }

    /**
     * Walks the IS-A chain from `RootEntity` downward before an initiating `Save()`, applying:
     * 1. `AutoEnsureOnSave` — creates missing child entities in the same transaction.
     * 2. Unsaved subtype switching — swaps an unsaved prospective child when the record's type changed before first save.
     * 3. `OnSubtypeChange` (`'Refuse'` | `'Replace'`) — enforces subtype-change policy when a saved record's
     *    selector resolves to a different child entity (or to no child entity after its selector FK changed).
     *    Moving from a type with no extension entity to one with an extension entity is always allowed.
     * 4. `RequireResolvedSubtype` — refuses saving a disjoint parent unless a subtype resolves and is attached
     *    (customizable via {@link ValidateRequiredSubtype} or a registered `EntitySubtypeResolver`).
     */
    private async reconcileISAChainBeforeSave(options: EntitySaveOptions): Promise<SubtypeChainReconcileOutcome> {
        let level: BaseEntity | null = this.RootEntity;
        while (level) {
            if (!level.EntityInfo?.IsParentType || level.EntityInfo.AllowMultipleSubtypes) {
                level = level._childEntity;
                continue;
            }
            const selector = level.EntityInfo.SubtypeSelectorConfig;
            if (!selector) {
                level = level._childEntity;
                continue;
            }

            let resolvedSubtypeForLevel: string | null = null;

            if (level.IsSaved) {
                // Ensure any existing persisted child row is discovered before deciding subtype-change policy.
                // Re-check even when _childEntityDiscoveryDone is already true if no child was linked and
                // _hasUnreadableISAChild is not yet set: RunView list hydration skips unreadable/RLS-filtered
                // children without setting _hasUnreadableISAChild, and single-record Load() on a database
                // provider runs discovery as the caller (so DB RLS can hide an existing child). Running
                // unfiltered discovery (as System on the server, matching cascadeDeleteISAChildren) catches
                // any persisted child before AutoEnsureOnSave could attempt a duplicate insert.
                if (!level._childEntity && !level._hasUnreadableISAChild) {
                    level._childEntityDiscoveryDone = true;
                    const discoveryUser = await level.resolveUnfilteredDiscoveryUser();
                    const runDiscovery = () => level.discoverLiveISAChildNames({ single: true, contextUser: discoveryUser });
                    const discovered =
                        discoveryUser && discoveryUser !== level._contextCurrentUser
                            ? await RLSSessionContext.Instance.RunWithUser(discoveryUser, runDiscovery)
                            : await runDiscovery();

                    if (discovered.accessDenied) {
                        level._hasUnreadableISAChild = true;
                    } else if (discovered.names.length > 0) {
                        const childName = discovered.names[0];
                        const childInfo = level.EntityInfo.ChildEntities.find(c => sameEntityName(c.Name, childName));
                        const callerUser =
                            level._contextCurrentUser ??
                            (BaseEntity.isMetadataProvider(level.ProviderToUse) ? level.ProviderToUse.CurrentUser : undefined);
                        const canReadChild =
                            !childInfo ||
                            !callerUser ||
                            childInfo.GetUserPermisions(callerUser)?.CanRead === true;
                        if (!canReadChild) {
                            level._hasUnreadableISAChild = true;
                        } else {
                            const linked = await level.createAndLinkChildEntity(childName);
                            if (!linked) {
                                level._hasUnreadableISAChild = true;
                            }
                        }
                    }
                }

                // If a persisted child row exists in the database that the active user cannot read,
                // stop cleanly instead of mistaking this record for a bare parent and attempting a
                // duplicate child insert via AutoEnsureOnSave.
                if (level._hasUnreadableISAChild) {
                    if (level.isSubtypeSelectorFirstHopDirty(selector.Path)) {
                        const msg =
                            `Cannot change subtype of saved '${level.EntityInfo.Name}' record because its existing subtype record ` +
                            `is not readable by the current user.`;
                        level.recordSaveFailure(msg);
                        if (this !== level) {
                            this.recordSaveFailure(msg);
                        }
                        return { kind: 'handled', result: false };
                    }
                    level = level._childEntity;
                    continue;
                }

                const resolvedSubtype = await level.ResolveSubtypeEntityName();
                resolvedSubtypeForLevel = resolvedSubtype;
                const currentChild = level._childEntity;

                if (currentChild && currentChild.IsSaved) {
                    const changedToDifferentExtension =
                        resolvedSubtype !== null && !sameEntityName(currentChild.EntityInfo.Name, resolvedSubtype);
                    const changedToNoExtension =
                        resolvedSubtype === null && level.isSubtypeSelectorFirstHopDirty(selector.Path);

                    if (changedToDifferentExtension || changedToNoExtension) {
                        const policy = selector.OnSubtypeChange ?? 'Refuse';
                        if (policy === 'Refuse') {
                            const targetDesc = resolvedSubtype ? `'${resolvedSubtype}'` : 'no extension entity';
                            const msg =
                                `Cannot change subtype of saved '${level.EntityInfo.Name}' record from ` +
                                `'${currentChild.EntityInfo.Name}' to ${targetDesc} (OnSubtypeChange is 'Refuse').`;
                            level.recordSaveFailure(msg);
                            if (this !== level) {
                                this.recordSaveFailure(msg);
                            }
                            return { kind: 'handled', result: false };
                        }
                        if (selector.RequireResolvedSubtype && resolvedSubtype === null) {
                            const allowedWithoutSubtype = await level.ValidateRequiredSubtype(null);
                            if (!allowedWithoutSubtype) {
                                const msg =
                                    `Cannot replace subtype of saved '${level.EntityInfo.Name}' record with no subtype ` +
                                    `(SubtypeSelector.RequireResolvedSubtype is true).`;
                                level.recordSaveFailure(msg);
                                if (this !== level) {
                                    this.recordSaveFailure(msg);
                                }
                                return { kind: 'handled', result: false };
                            }
                        }
                        const replaced = await this.executeSubtypeReplacementSave(
                            level,
                            currentChild,
                            resolvedSubtype,
                            options
                        );
                        return { kind: 'handled', result: replaced };
                    }
                } else if (currentChild && !currentChild.IsSaved) {
                    if (!resolvedSubtype || !sameEntityName(currentChild.EntityInfo.Name, resolvedSubtype)) {
                        if (level.shouldDetachUnsavedChild(resolvedSubtype)) {
                            level.detachUnsavedChildSubtree();
                        }
                    }
                    if (!level._childEntity && resolvedSubtype && selector.AutoEnsureOnSave) {
                        await level.attachResolvedISAChild(resolvedSubtype);
                    }
                } else if (!currentChild && resolvedSubtype && selector.AutoEnsureOnSave) {
                    await level.attachResolvedISAChild(resolvedSubtype);
                }
            } else {
                const resolvedSubtype = await level.ResolveSubtypeEntityName();
                resolvedSubtypeForLevel = resolvedSubtype;
                if (level._childEntity && !level._childEntity.IsSaved) {
                    if (!resolvedSubtype || !sameEntityName(level._childEntity.EntityInfo.Name, resolvedSubtype)) {
                        if (level.shouldDetachUnsavedChild(resolvedSubtype)) {
                            level.detachUnsavedChildSubtree();
                        }
                    }
                }
                if (!level._childEntity && resolvedSubtype && selector.AutoEnsureOnSave) {
                    await level.attachResolvedISAChild(resolvedSubtype);
                }
            }

            if (selector.RequireResolvedSubtype) {
                const effectiveSubtype = resolvedSubtypeForLevel ?? level._childEntity?.EntityInfo?.Name ?? null;
                const subtypeValid = await level.ValidateRequiredSubtype(effectiveSubtype);
                if (!subtypeValid) {
                    const msg = effectiveSubtype
                        ? `Entity '${level.EntityInfo.Name}' rejected resolved IS-A subtype '${effectiveSubtype}' ` +
                          `(ValidateRequiredSubtype returned false).`
                        : `Entity '${level.EntityInfo.Name}' requires a resolved IS-A subtype ` +
                          `(SubtypeSelector.RequireResolvedSubtype is true), but none resolved from '${selector.Path}'.`;
                    level.recordSaveFailure(msg);
                    if (this !== level) {
                        this.recordSaveFailure(msg);
                    }
                    return { kind: 'handled', result: false };
                }
                if (effectiveSubtype && !level._childEntity) {
                    const msg =
                        `Entity '${level.EntityInfo.Name}' requires subtype '${effectiveSubtype}' to be attached before saving ` +
                        `(call EnsureISAChild('${effectiveSubtype}') or enable AutoEnsureOnSave).`;
                    level.recordSaveFailure(msg);
                    if (this !== level) {
                        this.recordSaveFailure(msg);
                    }
                    return { kind: 'handled', result: false };
                }
            }

            level = level._childEntity;
        }

        return { kind: 'proceed' };
    }

    /**
     * Executes an atomic `OnSubtypeChange: 'Replace'` transition: deletes `oldChild` (and any deeper
     * child subtree, without cascading up to `levelWithReplacement`), attaches `resolvedSubtype` if
     * non-null, and saves the updated chain — all inside one `EntityTransactionScope` and `UnitOfWork`.
     */
    private async executeSubtypeReplacementSave(
        levelWithReplacement: BaseEntity,
        oldChild: BaseEntity,
        resolvedSubtype: string | null,
        options: EntitySaveOptions
    ): Promise<boolean> {
        const root = this.RootEntity;
        const provider = root.ProviderToUse;
        const enclosing = this._unitOfWork;
        let scope: EntityTransactionScope | null = null;
        let part: UnitOfWorkPart | null = null;
        let attachedNewChild: BaseEntity | null = null;
        let oldChildDeleted = false;
        let scopeOpened = false;
        let committed = false;

        const rollbackScopeSafely = async (): Promise<void> => {
            if (!scope) {
                return;
            }
            const scopeToRollback = scope;
            scope = null;
            try {
                await scopeToRollback.Rollback();
            } catch (rbErr) {
                LogError(`Error rolling back subtype replacement scope on '${root.EntityInfo?.Name}': ${BaseEntity.errorText(rbErr)}`);
            }
        };

        const restoreChildAttachmentOnFailure = (): void => {
            if (attachedNewChild) {
                attachedNewChild._parentEntity = null;
                levelWithReplacement._childEntity = null;
                levelWithReplacement._childAttachedProspectively = false;
            } else if (levelWithReplacement._childEntity && levelWithReplacement._childEntity !== oldChild) {
                levelWithReplacement._childEntity._parentEntity = null;
                levelWithReplacement._childEntity = null;
                levelWithReplacement._childAttachedProspectively = false;
            }
            // Reattach oldChild only when its row still exists: never deleted, or the delete rolls back.
            const deleteRollsBack = (scopeOpened && !committed) || enclosing !== null;
            if (!oldChildDeleted || deleteRollsBack) {
                oldChild._parentEntity = levelWithReplacement;
                levelWithReplacement._childEntity = oldChild;
                levelWithReplacement._childAttachedProspectively = false;
            } else {
                oldChild._parentEntity = null;
                levelWithReplacement._childEntity = null;
                levelWithReplacement._childAttachedProspectively = false;
                if (oldChild.IsSaved) {
                    oldChild.NewRecord();
                }
            }
        };

        try {
            if (!root.TransactionGroup && provider?.SupportsEntityTransactions === true && provider.BeginEntityTransaction) {
                scope = await provider.BeginEntityTransaction();
            }
            if (scope) {
                scopeOpened = true;
                part = BaseEntity.beginUnitOfWork(enclosing, BaseEntity.captureChains([root, oldChild]));
            }
            const unit = part?.unit ?? enclosing;

            // From here on this save waits for other records, whose hooks may save a level of this chain.
            this._reconcilingSubtype = false;
            levelWithReplacement._childEntity = null;
            levelWithReplacement._childAttachedProspectively = false;
            oldChild._parentEntity = null;

            const deleteOptions = new EntityDeleteOptions();
            deleteOptions.SkipEntityAIActions = options.SkipEntityAIActions;
            deleteOptions.SkipEntityActions = options.SkipEntityActions;
            deleteOptions.ReplayOnly = options.ReplayOnly;

            const deleted = await BaseEntity.inUnitOfWork(oldChild, unit, c => c.Delete(deleteOptions));
            if (!deleted) {
                restoreChildAttachmentOnFailure();
                await rollbackScopeSafely();
                BaseEntity.settleRollback(part);
                const errMsg =
                    oldChild.LatestResult?.Message ||
                    `Failed to delete replaced subtype '${oldChild.EntityInfo.Name}' on '${levelWithReplacement.EntityInfo.Name}'.`;
                levelWithReplacement.recordSaveFailure(errMsg, oldChild.LatestResult?.Errors);
                if (this !== levelWithReplacement) {
                    this.recordSaveFailure(errMsg, oldChild.LatestResult?.Errors);
                }
                return false;
            }
            oldChildDeleted = true;

            if (resolvedSubtype) {
                attachedNewChild = await levelWithReplacement.attachResolvedISAChild(resolvedSubtype);
                let sub: BaseEntity | null = attachedNewChild;
                while (sub) {
                    const subSelector = sub.EntityInfo?.SubtypeSelectorConfig;
                    if (sub.EntityInfo?.IsParentType && !sub.EntityInfo.AllowMultipleSubtypes && !sub._childEntity && subSelector?.AutoEnsureOnSave) {
                        const grandChildName = await sub.ResolveSubtypeEntityName();
                        if (grandChildName) {
                            await sub.attachResolvedISAChild(grandChildName);
                        }
                    }
                    sub = sub._childEntity;
                }
            }

            const leafToSave = root.LeafEntity;
            const saveOpts = Object.assign(new EntitySaveOptions(), options);
            BaseEntity.markReconciledSaveChain(saveOpts, root);

            let saved: boolean;
            try {
                saved = await BaseEntity.inUnitOfWork(leafToSave, unit, target => target._innerSave(saveOpts));
            } finally {
                BaseEntity.unmarkReconciledSaveChain(saveOpts, root);
            }
            if (!saved) {
                restoreChildAttachmentOnFailure();
                await rollbackScopeSafely();
                BaseEntity.settleRollback(part);
                if (leafToSave.LatestResult) {
                    if (levelWithReplacement !== leafToSave) {
                        levelWithReplacement.copyFailureResultFrom(leafToSave.LatestResult);
                    }
                    if (this !== leafToSave && this !== levelWithReplacement) {
                        this.copyFailureResultFrom(leafToSave.LatestResult);
                    }
                }
                return false;
            }

            const scopeToCommit = scope;
            scope = null;
            await scopeToCommit?.Commit();
            committed = true;
            await BaseEntity.settleCommit(part);
            return true;
        } catch (err) {
            restoreChildAttachmentOnFailure();
            await rollbackScopeSafely();
            BaseEntity.settleRollback(part);
            const msg = BaseEntity.errorText(err);
            const errors = (err as { Errors?: ValidationErrorInfo[] })?.Errors;
            levelWithReplacement.recordSaveFailure(msg, errors);
            if (this !== levelWithReplacement) {
                this.recordSaveFailure(msg, errors);
            }
            return false;
        }
    }

    private recordSaveFailure(message: string, errors?: ValidationErrorInfo[]): void {
        const entry = new BaseEntityResult();
        entry.StartedAt = new Date();
        entry.EndedAt = new Date();
        entry.Success = false;
        entry.Type = this.IsSaved ? 'update' : 'create';
        entry.Message = message;
        entry.Errors = errors ? [...errors] : [];
        entry.OriginalValues = this.Fields.map(f => ({ FieldName: f.CodeName, Value: f.OldValue }));
        this.RegisterResultHistoryEntry(entry);
    }

    private copyFailureResultFrom(source: BaseEntityResult, operationType?: BaseEntityResult['Type']): void {
        const defaultMsg = operationType === 'delete' ? 'Child entity delete failed' : 'Child entity save failed';
        const detail =
            source.Message ||
            (source.Errors ?? []).map(e => e?.Message ?? String(e)).filter(Boolean).join('; ') ||
            defaultMsg;
        const entry = new BaseEntityResult();
        entry.StartedAt = source.StartedAt ?? new Date();
        entry.EndedAt = source.EndedAt ?? new Date();
        entry.Success = false;
        entry.Type = operationType ?? (this.IsSaved ? 'update' : 'create');
        entry.Message = detail;
        entry.Errors = source.Errors ? [...source.Errors] : [];
        entry.MessageIncludesErrors = !source.Message && entry.Errors.length > 0;
        entry.ConstraintViolation = source.ConstraintViolation ?? null;
        entry.AccessDenied = source.AccessDenied === true;
        entry.OriginalValues = this.Fields.map(f => ({ FieldName: f.CodeName, Value: f.OldValue }));
        this.RegisterResultHistoryEntry(entry);
    }

    /**
     * Runs all registered PreSave hooks. If any hook returns false or a string
     * (error message), the save is rejected by throwing an Error.
     */
    private async runPreSaveHooks(): Promise<void> {
        const preSaveHooks = GetDataHooks<PreSaveHook>('PreSave');
        for (const hook of preSaveHooks) {
            const hookResult = await hook(this, this.ActiveUser);
            if (hookResult === false) {
                throw new Error('Save rejected by pre-save hook');
            }
            if (typeof hookResult === 'string') {
                throw new Error(hookResult);
            }
        }
    }

    /**
     * Runs all registered PostSave hooks for this single entity after a committed save.
     * Errors thrown by PostSave hooks are logged and never abort the already-committed save.
     */
    private async runPostSaveHooks(
        changedFieldNames: ReadonlyArray<string>,
        saveSubType: 'create' | 'update'
    ): Promise<void> {
        const postSaveHooks = GetDataHooks<PostSaveHook>('PostSave');
        if (postSaveHooks.length === 0) {
            return;
        }
        for (const hook of postSaveHooks) {
            try {
                await hook(this, this.ActiveUser, changedFieldNames, saveSubType);
            } catch (hookErr) {
                LogError(`PostSave hook failed on '${this.EntityInfo?.Name}': ${BaseEntity.errorText(hookErr)}`);
            }
        }
    }

    /**
     * Runs registered PostSave hooks across every finalized node in this entity's IS-A chain
     * once the outermost save scope has committed. Propagates inherited dirty field names from
     * ancestors to live child nodes so observers on either level see modified fields.
     */
    private async runChainPostSaveHooks(): Promise<void> {
        const postSaveHooks = GetDataHooks<PostSaveHook>('PostSave');
        const chain: BaseEntity[] = [];
        let cur: BaseEntity | null = this.RootEntity;
        while (cur) {
            chain.push(cur);
            cur = cur._childEntity;
        }

        const unionChanged = new Set<string>();
        let chainSaveSubType: 'create' | 'update' | null = null;
        for (const node of chain) {
            if (node._pendingPostSave) {
                for (const name of node._pendingPostSave.changedFieldNames) {
                    unionChanged.add(name);
                }
                if (chainSaveSubType === null) {
                    chainSaveSubType = node._pendingPostSave.saveSubType;
                }
            }
        }

        const pendingByNode = new Map<BaseEntity, { changedFieldNames: string[]; saveSubType: 'create' | 'update' }>();
        for (const node of chain) {
            if (node._pendingPostSave) {
                pendingByNode.set(node, node._pendingPostSave);
                node._pendingPostSave = null;
            }
        }

        if (postSaveHooks.length === 0 || (pendingByNode.size === 0 && unionChanged.size === 0)) {
            return;
        }

        const allChangedArray = Array.from(unionChanged);
        for (const node of chain) {
            const ownPending = pendingByNode.get(node);
            const nodeFieldNames = new Set(node.EntityInfo.Fields.map(f => f.Name));
            const effectiveChanged = allChangedArray.filter(name => nodeFieldNames.has(name));
            if (!ownPending && effectiveChanged.length === 0) {
                continue;
            }
            const subType = ownPending?.saveSubType ?? chainSaveSubType ?? 'update';
            await node.runPostSaveHooks(effectiveChanged, subType);
        }
    }

    /**
     * Runs all registered PreDelete hooks. If any hook returns false or a string
     * (error message), the delete is rejected by throwing an Error.
     */
    private async runPreDeleteHooks(): Promise<void> {
        const preDeleteHooks = GetDataHooks<PreDeleteHook>('PreDelete');
        for (const hook of preDeleteHooks) {
            const hookResult = await hook(this, this.ActiveUser);
            if (hookResult === false) {
                throw new Error('Delete rejected by pre-delete hook');
            }
            if (typeof hookResult === 'string') {
                throw new Error(hookResult);
            }
        }
    }

    /**
     * Returns true when `ProviderToUse` is a server-side database provider (`ProviderType.Database`)
     * rather than a client network transport (`ProviderType.Network`).
     */
    private isDatabaseProvider(): boolean {
        const provider = this.ProviderToUse as (IEntityDataProvider & Partial<Pick<IMetadataProvider, 'ProviderType'>>) | null;
        if (!provider) {
            return false;
        }
        if (provider.ProviderType === ProviderType.Database) {
            return true;
        }
        if (provider.ProviderType === ProviderType.Network) {
            return false;
        }
        return 'ExecuteSQL' in provider && typeof (provider as { ExecuteSQL?: Function }).ExecuteSQL === 'function';
    }

    /**
     * True when this entity is a disjoint required-subtype ("Product-style") parent
     * (`!AllowMultipleSubtypes && SubtypeSelector.RequireResolvedSubtype === true`).
     * In such families, parent and resolved child form a single logical record: deleting the
     * parent cascades downward to its child regardless of `CascadeDeletes`, and deleting the
     * child directly cascades upward to its parent regardless of `CascadeDeletes`.
     */
    private isRequiredSubtypeParent(): boolean {
        return !this.EntityInfo.AllowMultipleSubtypes &&
            this.EntityInfo.SubtypeSelectorConfig?.RequireResolvedSubtype === true;
    }

    /**
     * Determines whether the parent entity should be deleted after this child entity
     * has been deleted directly.
     *
     * Subtype-as-a-role is the default: deleting a child deletes only that child (and
     * its own descendants) and leaves the parent intact. Only required-subtype
     * ("Product-style") disjoint families (`SubtypeSelector.RequireResolvedSubtype === true`
     * with `AllowMultipleSubtypes === false`) cascade a direct child delete upward to the parent.
     */
    private shouldDeleteParentAfterChildDelete(): boolean {
        if (!this._parentEntity) return false;
        return this._parentEntity.isRequiredSubtypeParent();
    }

    private captureFieldsBeforeProviderSave(): {
        changedFieldNames: string[];
        allValues: Record<string, unknown>;
        fields: InFlightSaveBaseline;
        mutationEpoch: number;
    } {
        const fields: InFlightSaveBaseline = new Map();
        for (const f of this.Fields) {
            fields.set(f, { value: f.Value, notLoaded: f.NotLoaded });
        }
        return {
            changedFieldNames: this.dirtyFieldNames(),
            allValues: this.GetAll() as Record<string, unknown>,
            fields,
            mutationEpoch: this._mutationEpoch,
        };
    }

    private finalizeSave(
        data: BaseEntity | Record<string, unknown> | null | undefined,
        saveSubType: BaseEntityEvent["saveSubType"],
        options?: EntitySaveOptions,
        preSaveSnapshot?: {
            changedFieldNames: string[];
            allValues: Record<string, unknown>;
            fields: InFlightSaveBaseline;
            mutationEpoch: number;
        },
    ): boolean {
        if (data) {
            this._lifecycleEpoch++;
            // The 'save' event names the fields this save wrote; hydration below clears dirty flags.
            const changedFieldNames = preSaveSnapshot ? preSaveSnapshot.changedFieldNames : this.dirtyFieldNames();
            const postSaveChangedFields = this.computePostSaveChangedFieldNames(saveSubType, changedFieldNames);
            const effectiveReturnMode = options?.SaveReturnMode ?? this.EntityInfo.SaveReturnMode;
            const isCreateSave = saveSubType === 'create' || !this.IsSaved;
            const hasGetAll = (val: BaseEntity | Record<string, unknown>): val is BaseEntity =>
                val instanceof BaseEntity || typeof (val as { GetAll?: () => Record<string, unknown> }).GetAll === 'function';
            const rawFieldData: Record<string, unknown> = hasGetAll(data) ? data.GetAll() : data;
            // In datestamps-only mode (either `'datestamps_only'` or `'datestamps_only_on_update'` on update),
            // the database only returned PK + __mj_CreatedAt / __mj_UpdatedAt.
            // Merge those returned values onto the pre-save snapshot so caller-set fields remain loaded
            // and concurrent in-flight edits do not become the persisted baseline.
            let fieldData: Record<string, unknown>;
            if (IsDatestampsOnlyReturnMode(effectiveReturnMode, isCreateSave) && typeof rawFieldData === 'object' && !Array.isArray(rawFieldData)) {
                if ((rawFieldData as { __mj_preMerged?: boolean }).__mj_preMerged) {
                    fieldData = rawFieldData;
                } else {
                    const currentValues: Record<string, unknown> = preSaveSnapshot
                        ? { ...preSaveSnapshot.allValues }
                        : (this.GetAll() as Record<string, unknown>);
                    if (isCreateSave) {
                        for (const f of this.EntityInfo.Fields) {
                            if (f.IsVirtual && !f.IsPrimaryKey && !(f.Name in rawFieldData) && (currentValues[f.Name] === null || currentValues[f.Name] === undefined)) {
                                delete currentValues[f.Name];
                            }
                        }
                        for (const field of this.Fields) {
                            if (field.CreateSuppressed && !(field.Name in rawFieldData)) {
                                delete currentValues[field.Name];
                            }
                        }
                    }
                    fieldData = { ...currentValues, ...rawFieldData };
                }
            } else {
                fieldData = rawFieldData;
            }
            // The save returns the whole row, whoever saved it. The provider has already built the
            // Record Changes payload from this entity's pre-save state, so narrowing the response
            // here costs the audit nothing; it only keeps denied values out of this object.
            fieldData = this.narrowHydrationSource(fieldData);
            const concurrentFieldSnapshot =
                preSaveSnapshot && this._mutationEpoch !== preSaveSnapshot.mutationEpoch
                    ? preSaveSnapshot.fields
                    : null;
            // Reset transient record state and update owned EntityField values in place so
            // hydrated EntityField instances and _fieldCache/_codeNameCache are preserved across saves.
            // Deliberately do NOT call discardJSONFieldObjects() here so JSONType references held
            // across Save() remain attached and live.
            this.resetAndApplyOwnedFieldsInPlace(
                fieldData as Record<string, string | number | boolean | Date | object | null | undefined>,
                true,
                true,
                concurrentFieldSnapshot,
                true
            );
            this._everSaved = true; // Mark as saved after successful save
            const result = this.LatestResult;
            if (result)
                result.NewValues = this.Fields.map(f => { return {FieldName: f.CodeName, Value: f.Value} }); // set the latest values here

            // Cache the record name for faster lookups (updates cache with potentially new name)
            this.cacheRecordName();

            this._pendingPostSave = {
                changedFieldNames: postSaveChangedFields,
                saveSubType: saveSubType === 'create' ? 'create' : 'update',
            };

            this.RaiseEvent('save', null, saveSubType, changedFieldNames);

            return true;
        }
        else {
            return false;
        }
    }

    /**
     * Internal helper method for the class and sub-classes - used to easily get the Active User which is either the ContextCurrentUser, if defined, or the Metadata.Provider.CurrentUser if not.
     */
    protected get ActiveUser(): UserInfo {
        // Use the entity's bound provider (per-instance) before falling back to the global
        // default — multi-provider correctness for server requests with per-request users.
        return this.ContextCurrentUser || (this.ProviderToUse as unknown as IMetadataProvider)?.CurrentUser || Metadata.Provider?.CurrentUser; // global-provider-ok: final fallback when no provider is bound
    }

    /**
     * Offers the record's name to the provider for later synchronous lookups. Only a provider that
     * serves a single user keeps it; see {@link IMetadataProvider.GetCachedRecordName}.
     * Called automatically after successful Load(), LoadFromData(), and Save() operations.
     */
    private cacheRecordName(): void {
        // Only cache if we have a valid primary key
        if (!this.PrimaryKey || !this.PrimaryKey.HasValue) {
            return;
        }

        // Get the record name
        const recordName = this.GetRecordName();
        if (!recordName) {
            return;
        }

        // Cache it via this entity's provider so the cache lives on the right connection.
        const md = this.ProviderToUse as unknown as IMetadataProvider;
        if (typeof md?.SetCachedRecordName === 'function') {
            md.SetCachedRecordName(this.EntityInfo.Name, this.PrimaryKey, recordName);
        }
    }

    /**
     * Utility method that returns true if the given permission being checked is enabled for the current user, and false if not.
     * @param type
     * @param throwError
     * @returns
     */
    public CheckPermissions(type: EntityPermissionType, throwError: boolean, options?: EntitySaveOptions): boolean {
        const u: UserInfo = this.ActiveUser;
        if (!u)
            throw new Error('No user set - either the context user for the entity object must be set, or the Metadata.Provider.CurrentUser must be set'); // global-provider-ok: error message text

        // Virtual entities are read-only — block Create, Update, Delete at the ORM level
        // This catches server-side code calling .Save()/.Delete() directly, which bypasses the API layer flags
        if (this.EntityInfo.VirtualEntity &&
            (type === EntityPermissionType.Create ||
             type === EntityPermissionType.Update ||
             type === EntityPermissionType.Delete)) {
            const msg = `Cannot ${type} on virtual entity '${this.EntityInfo.Name}' — virtual entities are read-only`;
            if (throwError) throw new Error(msg);
            return false;
        }

        // first check if the AllowCreateAPI/AllowUpdateAPI/AllowDeleteAPI settings are flipped on for the entity in question
        // Require explicit ProviderType.Database (never duck-typing ExecuteSQL) to match DatabaseProviderBase.Save.
        const isExplicitDatabaseProvider = BaseEntity.getProviderType(this.ProviderToUse) === ProviderType.Database;
        const allowInternalDbCreate =
            type === EntityPermissionType.Create &&
            options?.AllowServerInternalCreate === true &&
            isExplicitDatabaseProvider;
        const allowInternalDbUpdate =
            type === EntityPermissionType.Update &&
            options?.AllowServerInternalUpdate === true &&
            isExplicitDatabaseProvider;
        switch (type) {
            case EntityPermissionType.Create:
                if (!this.EntityInfo.AllowCreateAPI && !allowInternalDbCreate) {
                    if (throwError)
                        throw new Error(`Create API is disabled for ${this.EntityInfo.Name}`);
                    else
                        return false;
                }
                break;
            case EntityPermissionType.Update:
                if (!this.EntityInfo.AllowUpdateAPI && !allowInternalDbUpdate) {
                    if (throwError)
                        throw new Error(`Update API is disabled for ${this.EntityInfo.Name}`);
                    else
                        return false;
                }
                break;
            case EntityPermissionType.Delete:
                if (!this.EntityInfo.AllowDeleteAPI) {
                    if (throwError)
                        throw new Error(`Delete API is disabled for ${this.EntityInfo.Name}`);
                    else
                        return false;
                }
                break;
            case EntityPermissionType.Read:
                if (!this.EntityInfo.IncludeInAPI) {
                    if (throwError)
                        throw new Error(`API is disabled for ${this.EntityInfo.Name}`);
                    else
                        return false;
                }
                break;
        }

        const permissions =
            allowInternalDbCreate || allowInternalDbUpdate
                ? this.EntityInfo.GetUserRolePermissions(u)
                : this.EntityInfo.GetUserPermisions(u);
        let bAllowed: boolean = false;
        switch (type) {
            case EntityPermissionType.Create:
                bAllowed = permissions.CanCreate;
                break;
            case EntityPermissionType.Read:
                bAllowed = permissions.CanRead;
                break;
            case EntityPermissionType.Update:
                bAllowed = permissions.CanUpdate;
                break;
            case EntityPermissionType.Delete:
                bAllowed = permissions.CanDelete;
                break;
        }
        if (!bAllowed && throwError) {
            this.ThrowPermissionError(u, type, null);
        }
        else
            return bAllowed
    }

    /**
     * Field-level security on the write path: rejects a save that modifies a field this user
     * has no update permission on.
     *
     * ENFORCEMENT LAYER — read this before treating it as the security boundary. `BaseEntity`
     * also runs in the browser, where this guard is trivially bypassable. The AUTHORITATIVE
     * check is the server-side execution of this same code: the MJServer mutation resolver
     * re-instantiates the entity and re-runs Save on the server, where the client cannot reach
     * it. The client-side occurrence is UX and defense-in-depth — fail fast with a clear
     * message before a network round-trip — and must never be relied on alone.
     *
     * UPDATE rejects; CREATE does not — see {@link ApplyFieldLevelCreateSuppression}.
     *
     * Note this checks DIRTY fields only. CLIENT-side that is safe on its own: nothing ever
     * nulls a restricted value in memory, so a field the user cannot see was never loaded as
     * null, is not dirty, and an unrelated edit saves cleanly with the restricted column
     * keeping its stored value.
     *
     * SERVER-side, dirty-only is safe only because `ResolverBase.UpdateRecord` guarantees the
     * entity was hydrated FROM THE DATABASE on every FLS entity. Two distinct resolver behaviours
     * carry that premise, and BOTH are load-bearing:
     *
     * 1. `AssertClientInputFieldSecurity` (through `AssertClientInputWritableForUser`) rejects
     *    client input naming a field the caller cannot READ, or no field at all, which `SetMany`
     *    would otherwise make genuinely dirty with fabricated data.
     * 2. `entityInfo.FieldLevelSecurityApplies` forces the truth-load branch, so the entity's
     *    non-dirty baseline is the real stored row rather than the client's `OldValues___`.
     *
     * (2) is not redundant with (1). A value arriving through `LoadFromData` is recorded by the
     * EntityField setter as the field's INITIAL value, so it is not dirty — and this check would
     * never see it, while `GenerateSaveSQL` sends it anyway (it filters on `NotLoaded`, never on
     * `Dirty`). Without the forced truth-load, a caller with Read Allow + Update Deny — the
     * canonical FLS configuration, and one that leaves (1) with nothing to reject — could write an
     * update-denied field just by pinning its value in `OldValues___` and never naming it in the
     * mutation. If you are considering relaxing that branch condition, this check is what breaks.
     *
     * The refusal names the missing permission when the caller can READ the field, and falls back
     * to the ambiguous "does not exist or you do not have access" wording when they cannot. See
     * {@link FieldSecurityWriteDenialMessage} for why that split discloses nothing.
     */
    protected CheckFieldLevelUpdatePermissions(): void {
        if (!this.IsSaved) {
            return; // INSERT — handled by ApplyFieldLevelCreateSuppression, which never rejects
        }
        const denied = this.deniedFieldsForActiveUser(u => this.EntityInfo.GetDeniedUpdateFields(u), this.EntityInfo?.FieldLevelSecurityApplies ?? false);
        if (!denied) {
            return;
        }
        // Resolved once, and only if we are actually going to reject: the wording depends on
        // whether the caller can READ the field they were refused a write on.
        let deniedRead: Set<string> | null | undefined;
        for (const field of this.Fields) {
            const key = field.Name.trim().toLowerCase();
            if (field.Dirty && denied.has(key)) {
                LogDebug(
                    `[FieldSecurity] Rejected save on '${this.EntityInfo.Name}': ` +
                    `field '${field.Name}' is not updatable by this user`
                );
                // A field the caller can READ gets the real reason. Both facts the ambiguous
                // wording protects — that the column exists, and that it is restricted for them —
                // are already theirs, so withholding the reason only tells someone a field whose
                // values they are looking at might not exist.
                //
                // A field they CANNOT read keeps the ambiguous wording. Not hypothetical: SetMany
                // deliberately skips the readability assertion (hydration / resolver-apply path),
                // so server-side code can dirty a read-denied field and land here.
                if (deniedRead === undefined) {
                    deniedRead = this.deniedReadFieldsForActiveUser();
                }
                throw deniedRead?.has(key)
                    ? new FieldSecurityError(field.Name, this.EntityInfo.Name)
                    : FieldSecurityError.WriteDenial(field.Name, this.EntityInfo.Name);
            }
        }
    }

    /**
     * Field-level security on the INSERT path: marks the fields this user may not supply so the
     * save omits them and each column takes its database default.
     *
     * **This never rejects, and that is deliberate.** Rejecting would be inconsistent with the
     * read path (a denied field is simply absent, not an error) and would leak information — an
     * error naming `Salary` confirms the field exists and is restricted, which the ambiguous
     * denial wording exists to prevent. Silently defaulting is also what an unrestricted user
     * gets by leaving the field blank, so a restricted user creating a record ends up with the
     * same record SHAPE rather than a failure.
     *
     * The cost is that a user who supplies a value for a create-denied field gets no feedback
     * that it was dropped, which is why the drop is logged and why the admin UI should not
     * render the field at all.
     *
     * Runs on every save (clearing prior marks first) because the answer depends on the acting
     * user, and one entity object can be saved by different users over its lifetime.
     */
    protected ApplyFieldLevelCreateSuppression(): void {
        for (const field of this.Fields) {
            field.SetCreateSuppressed(false);
        }
        if (this.IsSaved) {
            return; // UPDATE — CheckFieldLevelUpdatePermissions owns that path
        }
        const denied = this.deniedFieldsForActiveUser(u => this.EntityInfo.GetDeniedCreateFields(u), this.EntityInfo?.FieldLevelSecurityApplies ?? false);
        if (!denied) {
            return;
        }

        const suppressed: string[] = [];
        for (const field of this.Fields) {
            if (denied.has(field.Name.trim().toLowerCase())) {
                field.SetCreateSuppressed(true);
                suppressed.push(field.Name);
            }
        }
        if (suppressed.length > 0) {
            LogDebug(
                `[FieldSecurity] Create on '${this.EntityInfo.Name}': ` +
                `omitted field(s) ${suppressed.join(', ')}; each column takes its default`
            );
        }
    }

    /**
     * Whether this object's user may READ the named field: the question `Get()` asks before it
     * throws a `FieldSecurityError`, answered without throwing.
     *
     * For code that reads a field it did not choose, such as a configured path or a display
     * column, and must treat a denied field as having no value rather than fail. Fails open the
     * way `Get()` does: true when field security does not apply to this entity (or any IS-A
     * ancestor) or no user resolves.
     *
     * @param fieldName the field's Name, matched case-insensitively
     */
    public IsFieldReadableByActiveUser(fieldName: string): boolean {
        if (!fieldName) {
            return true;
        }
        return !this.deniedReadFieldsForActiveUser()?.has(fieldName.trim().toLowerCase());
    }

    /**
     * The denied-field set for the acting user, or null when `gate` is false (field security does
     * not apply to this verb), no user resolves, or the user is denied nothing.
     *
     * Returning null rather than an empty Set lets callers skip their loop entirely, and keeps
     * the three cheap short-circuits in one place instead of repeated at each gate.
     */
    private deniedFieldsForActiveUser(select: (user: UserInfo) => Set<string>, gate: boolean): Set<string> | null {
        if (!gate) {
            return null; // one boolean for the overwhelming majority of entities
        }
        const u: UserInfo = this.resolveActiveUserOrNull();
        if (!u) {
            return null; // no user resolves — fail open, see AssertFieldReadable
        }
        const denied = select(u);
        return denied.size > 0 ? denied : null;
    }

    /**
     * The fields this object's user may not READ, lowercased by Name and CodeName, or null when
     * field security does not apply. Every readability question this class asks, at hydration,
     * at the typed accessors and at the save gates, goes through here.
     *
     * Reads the effective set ({@link EntityInfo.GetEffectiveDeniedReadFields}), so a
     * declared column hidden from the user never enters the object, exactly as a denied field.
     */
    private deniedReadFieldsForActiveUser(): Set<string> | null {
        return this.deniedFieldsForActiveUser(
            u => this.EntityInfo.GetEffectiveDeniedReadFields(u),
            this.EntityInfo?.EffectiveReadFieldSecurityApplies ?? false
        );
    }

    /**
     * A hydration source reduced to what this object's user may hold: the same object when the
     * user is denied nothing (or field security does not apply), otherwise a shallow copy without
     * the denied keys, matched case-insensitively under Name and CodeName.
     *
     * Every point that fills this object from a row passes the row through here first, which is
     * what makes the object's width a property of its user rather than of the path that built it.
     * A key absent from a hydration source already means "not loaded" everywhere (`GetAll`, field
     * building, the save), so omitting a denied key is all it takes for the value never to enter
     * the object, and for every accessor and serializer to be correct without a check of its own.
     *
     * The caller's row is never modified, because it can be a frozen row shared through a cache,
     * and an unrestricted user's row is returned by reference, so the raw load path stays zero-copy.
     */
    private narrowHydrationSource<S>(source: S): S {
        if (!source || typeof source !== 'object' || Array.isArray(source) || source instanceof Date) {
            return source;
        }
        return OmitDeniedFieldKeys(source, this.deniedReadFieldsForActiveUser());
    }

    /**
     * {@link ActiveUser}, but null instead of throwing when no provider is configured to resolve
     * one from.
     *
     * `ActiveUser` ends in `Metadata.Provider.CurrentUser`, which throws a TypeError when there
     * is no global provider — during early boot, in tests, or in any context that never
     * configured one. That was harmless while only the save path consulted it, but `Get()` and
     * `Set()` now do on every access to an FLS-enabled entity, so an unresolvable provider would
     * turn an ordinary read into a crash.
     *
     * "No provider to ask" is the same answer as "no user" for this purpose, and field security
     * fails open on both.
     */
    private resolveActiveUserOrNull(): UserInfo | null {
        try {
            return this.ActiveUser ?? null;
        } catch {
            return null;
        }
    }

    protected ThrowPermissionError(u: UserInfo, type: EntityPermissionType, additionalInfoMessage: string) {
        throw new Error(`User: ${u.Name} (ID: ${u.ID}, Email: ${u.Email})
                         Does NOT have permission to ${EntityPermissionType[type]} ${this.EntityInfo.Name } records.
                         If you believe this is an error, please contact your system administrator.${additionalInfoMessage ? '\nAdditional Information: ' + additionalInfoMessage : ''}}`);
    }

    /**
     * This method will revert the internal state of the object back to what it was when it was last saved, or if never saved, from when it was intially loaded from the database. This is useful if you want to offer a user an "undo" type of feature in a UI.
     * @returns
     */
    public Revert(): boolean {
        this.discardJSONFieldObjects(); // unconditional: an un-flushed edit through a stale reference must go too
        if (this.Dirty) {
            this._compositeKey = null;
            this._mutationEpoch++;
            for (let field of this.Fields) {
                field.RevertToOldValue();
            }
            // IS-A composition: revert parent entity chain as well
            if (this._parentEntity) {
                this._parentEntity.Revert();
            }
        }
        return true;
    }

    private beginLoadTracking(): void {
        if (this._activeLoadCount === 0) {
            this._pendingLoadSettled = new Promise<void>(resolve => {
                this._resolveLoadSettled = resolve;
            });
        }
        this._activeLoadCount++;
    }

    private endLoadTracking(): void {
        if (this._activeLoadCount > 0) {
            this._activeLoadCount--;
        }
        if (this._activeLoadCount === 0) {
            const resolve = this._resolveLoadSettled;
            this._resolveLoadSettled = null;
            this._pendingLoadSettled = null;
            resolve?.();
        }
    }

    /**
     * * This method loads a single record from the database. Make sure you first get the correct BaseEntity sub-class for your entity by calling Metadata.GetEntityObject() first. From there, you can
     * call this method to load your records.
     * * NOTE: You should not be calling this method directly from outside of a sub-class in most cases. You will use the auto-generated sub-classes that have overriden versions of this method that blow out the primary keys into individual parameters. This is much easier to program against.
     * @param CompositeKey Wrapper that holds an array of objects that contain the field name and value for the primary key of the record you want to load. For example, if you have a table called "Customers" with a primary key of "ID", you would pass in an array with a single object like this: {FieldName: "ID", Value: 1234}.
     * *If you had a composite primary key, you would pass in an array with multiple objects, one for each field in the primary key. You may ONLY pass in the primary key fields, no other fields are allowed.
     * @param EntityRelationshipsToLoad Optional, you can specify the names of the relationships to load up. This is an expensive operation as it loads up an array of the related entity objects for the main record, so use it sparingly.
     * @returns true if success, false otherwise
     */
    public async InnerLoad(CompositeKey: CompositeKey, EntityRelationshipsToLoad: string[] = null) : Promise<boolean> {
        if (!this.ProviderToUse) {
            throw new Error('No provider set');
        }

        const valResult = CompositeKey.Validate();
        if (!valResult || !valResult.IsValid)
            throw new Error(`Invalid CompositeKey passed to BaseEntity.Load(${this.EntityInfo.Name}): ${valResult.ErrorMessage}`);

        this.CheckPermissions(EntityPermissionType.Read, true); // this will throw an error and exit out if we don't have permission

        const myEpoch = ++this._lifecycleEpoch;
        this.beginLoadTracking();
        this.RaiseEvent('load_started', { CompositeKey });

        try {
            if (!this.IsSaved){
                this.init(); // wipe out current data if we're loading on top of existing record
            }

            const data = await this.readRowForLoad(CompositeKey, EntityRelationshipsToLoad);
            if (this._lifecycleEpoch !== myEpoch) {
                return false;
            }
            this.discardJSONFieldObjects(); // a reload replaces the record's data
            if (!data) {
                // A subtype-hint probe asks whether this row exists, so "no" is an answer, not an error
                if (!this._subtypeHintProbe) {
                    BaseEntity.logLoadFoundNoRow(this.EntityInfo.Name, CompositeKey);
                }
                return false; // no data loaded, return false
            }
            return await this.applyLoadedRowData(data, CompositeKey, EntityRelationshipsToLoad, myEpoch);
        }
        finally {
            this.endLoadTracking();
        }
    }

    /**
     * Hydrates this entity from an already-fetched database row using the exact same permission,
     * FLS-narrowing, IS-A parent/child, and eager-companion contract as {@link InnerLoad}.
     * Used by batched loaders (e.g. `RelatedRecordCollection.Deserialize`) to avoid N individual queries.
     */
    public async HydrateFromRow(
        data: Record<string, unknown>,
        compositeKey: CompositeKey,
        entityRelationshipsToLoad: string[] = null
    ): Promise<boolean> {
        if (!this.ProviderToUse) {
            throw new Error('No provider set');
        }

        const valResult = compositeKey.Validate();
        if (!valResult || !valResult.IsValid) {
            throw new Error(`Invalid CompositeKey passed to BaseEntity.HydrateFromRow(${this.EntityInfo.Name}): ${valResult.ErrorMessage}`);
        }

        this.CheckPermissions(EntityPermissionType.Read, true);

        const myEpoch = ++this._lifecycleEpoch;
        this.beginLoadTracking();
        this.RaiseEvent('load_started', { CompositeKey: compositeKey });

        try {
            if (!this.IsSaved) {
                this.init();
            }
            this.discardJSONFieldObjects();
            return await this.applyLoadedRowData(data, compositeKey, entityRelationshipsToLoad, myEpoch);
        }
        finally {
            this.endLoadTracking();
        }
    }

    /** Shared post-read hydration used by both {@link InnerLoad} and {@link HydrateFromRow}. */
    private async applyLoadedRowData(
        rawData: Record<string, unknown>,
        compositeKey: CompositeKey,
        entityRelationshipsToLoad: string[] = null,
        expectedEpoch?: number
    ): Promise<boolean> {
        if (expectedEpoch !== undefined && this._lifecycleEpoch !== expectedEpoch) {
            return false;
        }
        const beforeLoad = {
            chain: BaseEntity.captureChains([this]),
            childEntity: this._childEntity,
            childEntities: this._childEntities,
            childDiscoveryDone: this._childEntityDiscoveryDone,
        };
        this.clearProvenanceContexts();

        // Field security: denied values never enter this object, even from a provider that
        // did not narrow its SELECT (see narrowHydrationSource).
        const data = this.narrowHydrationSource(rawData);

        // IS-A: hydrate parent chain from loaded data before populating self when loading
        // upward from a child/leaf instance. Skipped when an already-loaded parent links a
        // child downward so the parent's virtual view columns are not cleared.
        if (this._parentEntity && !this._skipParentChainHydration) {
            this._parentEntity.Hydrate(data);
        }

        // Reset _NeverSet on all fields before SetMany so that ReadOnly/virtual fields
        // (e.g. view-computed columns like PrimaryAddressLine1, PrimaryEmail) can be
        // updated on reload.
        for (const f of this.Fields) {
            f.ResetNeverSetFlag();
        }

        this.SetMany(data, false, true, true); // don't ignore non-existent fields, but DO replace old values
        // InnerLoad is a hydration entry point: any field the provider's row omitted (e.g.
        // a client-side load whose server response stripped read-denied fields) is
        // not-loaded, so its constructor state never masquerades as data on the next save.
        this.markFieldsOmittedBySourceAsNotLoaded(data);
        if (entityRelationshipsToLoad) {
            for (const relationship of entityRelationshipsToLoad) {
                if (data[relationship]) {
                    // we have some data, put into an array for ease of access
                    this[relationship] = data[relationship];
                }
            }
        }
        this._recordLoaded = true;
        this._everSaved = true; // Mark as saved since we loaded from database
        this._compositeKey = compositeKey; // set the composite key to the one we just loaded

        // Cache the record name for faster lookups
        this.cacheRecordName();

        try {
            // IS-A: discover child entity records after load completes.
            // This populates _childEntity so Save/Delete can delegate to the leaf.
            // Only runs for parent-type entities; idempotent via _childEntityDiscoveryDone.
            await this.InitializeChildEntity();
            if (expectedEpoch !== undefined && this._lifecycleEpoch !== expectedEpoch) {
                return false;
            }

            // Companions declared Load:'immediate' populate here — and ONLY here.
            await this.loadEagerCompanions();
            if (expectedEpoch !== undefined && this._lifecycleEpoch !== expectedEpoch) {
                return false;
            }
        } catch (err) {
            if (expectedEpoch === undefined || this._lifecycleEpoch === expectedEpoch) {
                this._finalizeGeneration++; // restoreChains skips a record whose generation is unchanged
                BaseEntity.restoreChains(beforeLoad.chain);
                this._childEntity = beforeLoad.childEntity;
                this._childEntities = beforeLoad.childEntities;
                this._childEntityDiscoveryDone = beforeLoad.childDiscoveryDone;
            }
            throw err;
        }

        // Raise load completion event
        this.RaiseEvent('load_complete', { CompositeKey: compositeKey });

        return true;
    }

    /**
     * The provider's read of the row {@link InnerLoad} loads. While this record is a subtype-hint
     * probe, a throw from the read is recorded on the probe before it propagates, so the parent
     * that asked can tell it apart from a failure after the row loaded.
     */
    private async readRowForLoad(key: CompositeKey, relationshipsToLoad: string[]): ReturnType<IEntityDataProvider['Load']> {
        const user = this.ActiveUser;
        try {
            return await this.ProviderToUse.Load(this, key, relationshipsToLoad, user);
        }
        catch (e) {
            if (this._subtypeHintProbe) {
                this._subtypeHintProbe.RowReadFailed = true;
            }
            throw e;
        }
    }

    /** The error {@link InnerLoad} logs when the provider finds no row for the key. */
    private static logLoadFoundNoRow(entityName: string, key: CompositeKey): void {
        LogError(`Error in BaseEntity.Load(${entityName}, Key: ${key.ToString()}`);
    }

    /**
     * Re-fetches the current record from the database using its existing primary key, replacing all in-memory field values
     * with the latest data from the database. This is useful when you know (or suspect) the record has been modified externally
     * (e.g., by a trigger, another user, or a background process) and you want to bring the entity object up to date.
     *
     * @remarks
     * - The entity **must** have been previously loaded or saved (i.e., it must have a valid {@link PrimaryKey}).
     *   Calling `Refresh()` on a new, unsaved entity will throw because the primary key is not yet valid.
     * - After a successful refresh, all field dirty flags are reset — the entity will report `Dirty === false`.
     * - This is equivalent to calling `InnerLoad(this.PrimaryKey)`.
     * - If you only need to discard unsaved in-memory changes (without a database round-trip), use {@link Revert} instead.
     *
     * @returns `true` if the record was successfully reloaded, `false` if the provider returned no data.
     * @throws If the entity has no provider set, the primary key is invalid, or the user lacks Read permission.
     */
    public async Refresh(): Promise<boolean> {
        return this.InnerLoad(this.PrimaryKey);
    }

    /**
     * Loads entity data from a plain object, typically from database query results.
     * 
     * This method is meant to be used only in situations where you are sure that the data you are loading 
     * is current in the database. MAKE SURE YOU ARE PASSING IN ALL FIELDS. The Dirty flags and other internal 
     * state will assume what is loading from the data parameter you pass in is equivalent to what is in the database.
     * 
     * @remarks
     * Generally speaking, you should use Load() instead of this method. The main use cases where this makes sense are:
     * 1. On the server if you are pulling data you know is fresh from the result of another DB operation
     * 2. If on any tier you run a fresh RunView result that gives you data from the database
     * 3. When the RunView Object RunView() method is called with ResultType='entity_object'
     * 
     * **Important for Subclasses**: As of v2.53.0, this method is now async to support subclasses that need to 
     * perform additional asynchronous loading operations (e.g., loading related data, fetching additional metadata).
     * 
     * Subclasses that need to perform additional loading should override BOTH this method AND Load() to ensure 
     * consistent behavior regardless of how the entity is populated. This is because these two methods have 
     * different execution paths:
     * - Load() fetches data from the network/database and then calls provider-specific loading
     * - LoadFromData() is called when data is already available (e.g., from RunView results)
     * 
     * @example
     * ```typescript
     * // Subclass implementation
     * public override async LoadFromData(data: any, replaceOldValues: boolean = false): Promise<boolean> {
     *     const result = await super.LoadFromData(data, replaceOldValues);
     *     if (result) {
     *         // Perform additional async loading here
     *         await this.LoadRelatedData();
     *         await this.LoadMetadata();
     *     }
     *     return result;
     * }
     * 
     * // Don't forget to also override Load() for consistency, unless you INTEND to have different behavior
     * // for Load() vs LoadFromData()
     * public override async Load(ID: string, EntityRelationshipsToLoad: string[] = null): Promise<boolean> {
     *     const result = await super.Load(ID, EntityRelationshipsToLoad);
     *     if (result) {
     *         // Same additional loading as in LoadFromData
     *         await this.LoadRelatedData();
     *         await this.LoadMetadata();
     *     }
     *     return result;
     * }
     * ```
     * 
     * @param data - A simple object that has properties that match the field names of the entity object
     * @param replaceOldValues - If true, the old values of the fields will be set to the values provided 
     *                           in the data parameter; if false, they will be left alone, unless the data
     *                           is a different record's: the old values then belong to the previous record
     *                           and are always replaced
     * @returns Promise<boolean> - Returns true if the load was successful
     */
    public async LoadFromData(data: any, _replaceOldValues: boolean = false): Promise<boolean> {
        this._lifecycleEpoch++;
        this.clearProvenanceContexts();
        this.discardJSONFieldObjects(); // the record's data is being replaced: parsed JSON objects are stale
        // An entity object passed as the row is read through its own GetAll(): what ITS user may
        // read, as a plain row. Kept as the row itself, it would be read through its typed getters,
        // which answer for the source's user and so return values this object's user is denied
        // (narrowing below sees only an object's own keys, and an entity's values are not those).
        if (data instanceof BaseEntity) {
            data = data.GetAll();
        }
        // Field security: a restricted user's object holds a copy of the row without the keys they
        // are denied; anyone else's keeps the caller's row by reference (see narrowHydrationSource).
        data = this.narrowHydrationSource(data);
        // IS-A: hydrate parent chain from data before populating self.
        // Hydrate resets each parent via init() (giving fresh _NeverSet=true on PK fields)
        // then populates from data, ensuring correct PK and saved state on parents.
        if (this._parentEntity) {
            this._parentEntity.Hydrate(data);
        }

        // ── Fast path: raw-mode load ────────────────────────────────────────────
        // First load of a fresh instance, plain object input, non-IS-A entity, no per-field
        // active-status assertions or other side effects needed up front. Store the raw data
        // and defer building EntityField instances until something actually needs them.
        // This is the dominant warm-load case (cache restore in TransformSimpleObjectToEntityObject
        // populating engine arrays of read-only data) and was previously the per-row bottleneck.
        const isPlainObject = data && typeof data === 'object' && !Array.isArray(data) && !(data instanceof Date);
        const isFirstOrUnhydratedLoad =
            this._raw === null &&
            !this._recordLoaded &&
            !this._everSaved &&
            ((!this._fieldsHydrated && this._fields.length === 0) || this._fields.every(f => f.NeverSet));
        const hasCompanionPayload =
            this.HasCompanions &&
            isPlainObject &&
            Array.isArray((data as Record<string, unknown>)[COMPANION_PAYLOAD_KEY]);
        const canTakeFastPath =
            isPlainObject &&
            isFirstOrUnhydratedLoad &&
            !this._parentEntity &&
            !this.EntityInfo?.IsParentType &&
            !hasCompanionPayload;

        if (canTakeFastPath) {
            if (this._fieldsHydrated || this._fields.length > 0) {
                this._fields = [];
                this._fieldsHydrated = false;
                this._fieldCache = null;
                this._codeNameCache = null;
            }
            this._compositeKey = null;
            this._raw = data as Record<string, unknown>;
            // Drop any conversions memoized from a previously-loaded row — they describe the old
            // `_raw`, not this one. No isFrozen probe is needed: `Get()` never writes to `_raw`,
            // so whether the row is frozen (now, or at any point later) does not affect reads.
            this._rawConverted = null;

            // Mirror the "are PKs present?" check that the hydrated path does, but read straight
            // from the raw data so we don't trigger hydration.
            const pks = this.EntityInfo?.PrimaryKeys ?? [];
            let allPksPresent = pks.length > 0;
            for (const pkInfo of pks) {
                const v = this.rawValueFor(this._raw, pkInfo);
                if (v === null || v === undefined) {
                    allPksPresent = false;
                    break;
                }
            }

            if (pks.length === 0) {
                LogError(`BaseEntity.LoadFromData() called on ${this.EntityInfo?.Name} with no primary keys defined. This is an error state and should not happen.`);
                this._recordLoaded = false;
                this._everSaved = false;
            } else {
                this._recordLoaded = allPksPresent;
                this._everSaved = allPksPresent;
                // Note: CacheRecordName() walks Fields, which would hydrate. Defer it — name caching
                // is an optional optimization, not a correctness requirement, and the next path that
                // actually needs Fields will trigger hydration anyway. For non-parent entities the
                // child-entity discovery is a sync no-op so we skip the await as well.
            }
            return true;
        }

        // ── Slow / correct path ────────────────────────────────────────────────
        // Hits when: subsequent LoadFromData call on an already-loaded instance, IS-A entity
        // (parent or child), or non-plain-object input.
        const previousKey = this.IsSaved ? this.PrimaryKeys.map(pk => pk.Value) : null;
        this._compositeKey = null;
        for (const f of this.Fields) {
            // A read-only field accepts one write per load
            if (f.ReadOnly) {
                f.ResetForInPlaceHydration();
            }
        }
        this.SetMany(data, true, _replaceOldValues, true); // ignore non-existent fields, replace old values based on param
        if (isPlainObject) {
            // LoadFromData is a hydration entry point: keys the source omitted are not-loaded.
            this.markFieldsOmittedBySourceAsNotLoaded(data as Record<string, unknown>);
        }
        const isAnotherRecord = previousKey !== null && this.PrimaryKeys.some(
            (pk, i) => !pk.NotLoaded && !BaseEntity.sameKeyValue(pk.Value, previousKey[i])
        );
        if (isAnotherRecord) {
            this.Fields.forEach(f => f.ResetOldValue());
            this.rebaselineInFlightSave(this.Fields);
        }
        // now, check to see if we have the primary key set, if so, we should consider ourselves
        // loaded from the database and set the _recordLoaded flag to true along with the _everSaved flag
        if (this.PrimaryKeys && this.PrimaryKeys.length > 0) {
            this._recordLoaded = true; // all primary keys are set, so we are loaded
            this._everSaved = true; // Mark as saved since we loaded from data
            for (let pkey of this.PrimaryKeys) {
                if (pkey.Value === null || pkey.Value === undefined) {
                    this._recordLoaded = false;
                    this._everSaved = false; // if any primary key is not set, we cannot consider ourselves loaded
                }
            }

            // Cache the record name for faster lookups if successfully loaded
            if (this._recordLoaded) {
                this.cacheRecordName();

                // IS-A: discover child entity records after data load completes.
                await this.InitializeChildEntity();
            }
        }
        else {
            // this is an error state as every entity must have > 0 primary keys defined
            LogError(`BaseEntity.LoadFromData() called on ${this.EntityInfo.Name} with no primary keys defined. This is an error state and should not happen.`);
            this._recordLoaded = false;
            this._everSaved = false; // Mark as NOT saved since we loaded from data without primary keys
        }

        // Absorb any companion payload that travelled with this record. This is the receiving half
        // of the reserved-key convention applied in GetDataObject(). Note this restores state the
        // sender already had — it never issues a query, so it cannot reintroduce the N+1 that
        // eager companion loading is kept out of this method to avoid.
        await this.deserializeCompanionsFromData(data);

        return true;
    }

    /** Whether two primary key values name the same record; UUID casing differs between databases. */
    private static sameKeyValue(a: unknown, b: unknown): boolean {
        return typeof a === 'string' && typeof b === 'string'
            ? UUIDsEqual(a, b)
            : BaseEntity.valuesEqualForConcurrentSave(a, b);
    }

    /**
     * Framework-internal batch IS-A parent hydration entry point used by
     * `TransformSimpleObjectToEntityObject` when the provider supports batched `RunViews`.
     *
     * Collapses $O(2N)$ per-record child-discovery and child-load queries into at most
     * 1 batched discovery query + 1 batched `RunViews` call per hierarchy depth level
     * (and 0 discovery queries when a `SubtypeSelector` / `EntitySubtypeResolver` resolves all rows).
     */
    private static readonly DEFAULT_ISA_BATCH_CHUNK_SIZE = 500;

    /**
     * Maximum number of primary keys included in a single `WHERE PK IN (...)` batch query
     * during IS-A child discovery or hydration.
     */
    protected static get ISABatchChunkSize(): number {
        return BaseEntity.DEFAULT_ISA_BATCH_CHUNK_SIZE;
    }

    public async LoadFromDataBatchAsISAParent(
        peers: ReadonlyArray<{
            entity: BaseEntity;
            data: BaseEntity | Record<string, string | number | boolean | Date | object | null | undefined>;
        }>,
        md: IMetadataProvider,
        contextUser?: UserInfo,
        batchUnfilteredCache?: ReadonlyMap<string, ReadonlyArray<BaseEntity | Record<string, unknown>>>
    ): Promise<void> {
        const loadedParents: BaseEntity[] = [];

        for (let i = 0; i < peers.length; i++) {
            const { entity, data } = peers[i];
            if (IsMemberOverridden(entity, 'LoadFromData', BaseEntity)) {
                await entity.LoadFromData(data);
                continue;
            }
            const allPksSet = await entity.hydrateSingleISAParentPeer(data);
            if (allPksSet) {
                loadedParents.push(entity);
            }
        }

        if (loadedParents.length > 0) {
            await BaseEntity.hydrateISAChildrenForLevel(loadedParents, md, contextUser, batchUnfilteredCache);
        }
    }

    /**
     * Clones `source` into `target` (already instantiated and bound to the destination provider/user)
     * while preserving an existing in-memory `ISAChild` chain without issuing redundant database
     * discovery or load queries. When `source` is a disjoint IS-A parent without an attached
     * `ISAChild`, delegates child resolution to `hydrateISAChildrenForLevel` so `BaseEngine`
     * caches are consulted before falling back to the provider.
     */
    public static async CloneEntityWithISAChain(
        source: BaseEntity,
        target: BaseEntity,
        md: IMetadataProvider,
        contextUser?: UserInfo
    ): Promise<void> {
        if (
            source.EntityInfo?.IsParentType &&
            !source.EntityInfo.AllowMultipleSubtypes &&
            !IsMemberOverridden(target, 'LoadFromData', BaseEntity)
        ) {
            const allPksSet = await target.hydrateSingleISAParentPeer(source);
            if (!allPksSet) {
                return;
            }
            if (source.ISAChild) {
                const deniedChildLogged = new Set<string>();
                let currParent: BaseEntity = target;
                let currSourceChild: BaseEntity | null = source.ISAChild;
                while (currSourceChild) {
                    const linked: BaseEntity[] = [];
                    const ok = await BaseEntity.linkSingleParentFromRawOrEntityRecord(
                        currParent,
                        currSourceChild.EntityInfo.Name,
                        currSourceChild,
                        linked,
                        deniedChildLogged
                    );
                    currParent._childEntityDiscoveryDone = true;
                    if (!ok || linked.length === 0) {
                        break;
                    }
                    currParent = linked[0];
                    currSourceChild = currSourceChild.ISAChild;
                }
                currParent._childEntityDiscoveryDone = true;
            } else {
                await BaseEntity.hydrateISAChildrenForLevel([target], md, contextUser);
            }
            return;
        }
        await target.LoadFromData(source.GetAll());
    }

    private async hydrateSingleISAParentPeer(
        rawData: BaseEntity | Record<string, string | number | boolean | Date | object | null | undefined>
    ): Promise<boolean> {
        this.discardJSONFieldObjects();
        const dataObj =
            rawData instanceof BaseEntity
                ? (rawData.GetAll() as Record<string, string | number | boolean | Date | object | null | undefined>)
                : rawData;
        const narrowed = this.narrowHydrationSource(dataObj);
        if (this._parentEntity && narrowed && typeof narrowed === 'object' && !Array.isArray(narrowed)) {
            this._parentEntity.Hydrate(narrowed as Record<string, string | number | boolean | Date | object | null | undefined>);
        }

        const isPlain = Boolean(narrowed && typeof narrowed === 'object' && !Array.isArray(narrowed) && !(narrowed instanceof Date));
        this.SetMany(narrowed, true, false, true);
        if (isPlain) {
            this.markFieldsOmittedBySourceAsNotLoaded(narrowed as Record<string, string | number | boolean | Date | object | null | undefined>);
        }

        let allPksSet = false;
        if (this.PrimaryKeys && this.PrimaryKeys.length > 0) {
            allPksSet = true;
            for (const pkey of this.PrimaryKeys) {
                if (pkey.Value === null || pkey.Value === undefined) {
                    allPksSet = false;
                    break;
                }
            }
            this._recordLoaded = allPksSet;
            this._everSaved = allPksSet;
            if (allPksSet) {
                this.cacheRecordName();
            }
        } else {
            LogError(`BaseEntity.LoadFromDataBatchAsISAParent() called on ${this.EntityInfo.Name} with no primary keys defined. This is an error state and should not happen.`);
            this._recordLoaded = false;
            this._everSaved = false;
        }

        await this.deserializeCompanionsFromData(narrowed);
        return allPksSet;
    }

    private static async hydrateISAChildrenForLevel(
        levelEntities: ReadonlyArray<BaseEntity>,
        md: IMetadataProvider,
        contextUser?: UserInfo,
        batchUnfilteredCache?: ReadonlyMap<string, ReadonlyArray<BaseEntity | Record<string, unknown>>>
    ): Promise<void> {
        const activeParents = levelEntities.filter(
            e => e._recordLoaded && e.EntityInfo.IsParentType && !e._childEntityDiscoveryDone && e.EntityInfo.ChildEntities.length > 0
        );
        if (activeParents.length === 0) {
            return;
        }

        const groupsByEntityId = new Map<string, BaseEntity[]>();
        for (const p of activeParents) {
            p._childEntityDiscoveryDone = true;
            let group = groupsByEntityId.get(p.EntityInfo.ID);
            if (!group) {
                group = [];
                groupsByEntityId.set(p.EntityInfo.ID, group);
            }
            group.push(p);
        }

        const nextLevelChildren: BaseEntity[] = [];
        for (const [, groupParents] of groupsByEntityId) {
            const sampleParent = groupParents[0];
            if (sampleParent.EntityInfo.AllowMultipleSubtypes) {
                await BaseEntity.hydrateOverlappingChildrenForGroup(groupParents, md, contextUser, batchUnfilteredCache);
            } else {
                await BaseEntity.hydrateDisjointChildrenForGroup(groupParents, md, contextUser, nextLevelChildren, batchUnfilteredCache);
            }
        }

        if (nextLevelChildren.some(c => c.EntityInfo.IsParentType)) {
            await BaseEntity.hydrateISAChildrenForLevel(nextLevelChildren, md, contextUser, batchUnfilteredCache);
        }
    }

    private static async hydrateOverlappingChildrenForGroup(
        groupParents: ReadonlyArray<BaseEntity>,
        md: IMetadataProvider,
        contextUser?: UserInfo,
        batchUnfilteredCache?: ReadonlyMap<string, ReadonlyArray<BaseEntity | Record<string, unknown>>>
    ): Promise<void> {
        const sampleParent = groupParents[0];
        const parentInfo = sampleParent.EntityInfo;
        const entityProvider = sampleParent.ProviderToUse;
        const rvProvider = sampleParent.RunViewProviderToUse;
        const effectiveUser = contextUser ?? sampleParent._contextCurrentUser ?? md.CurrentUser;

        const validChildren = parentInfo.ChildEntities.filter(c => c.FirstPrimaryKey != null); // first-pk-ok: IS-A children share the parent's single key
        if (validChildren.length === 0) {
            for (const p of groupParents) {
                p._childEntities = [];
            }
            return;
        }

        const childLookups = validChildren.map(childInfo => {
            const pkField = childInfo.FirstPrimaryKey; // first-pk-ok: IS-A children share the parent's single key
            const pkIsUuid = Boolean(pkField.IsUniqueIdentifier);
            const cachedRecords = BaseEntity.findUnfilteredInMemoryChildRecords(
                childInfo,
                entityProvider,
                md,
                effectiveUser,
                batchUnfilteredCache
            );
            return {
                childInfo,
                pkField,
                pkIsUuid,
                cachedByPk: cachedRecords ? BaseEntity.buildInMemoryChildLookupMap(cachedRecords, pkField.Name, pkIsUuid) : null,
            };
        });

        if (childLookups.every(c => c.cachedByPk !== null)) {
            for (const p of groupParents) {
                const rawPk = String(p.PrimaryKey.Values());
                const matched: { entityName: string }[] = [];
                for (const c of childLookups) {
                    const pkKey = CanonicalPrimaryKeyValue(rawPk, c.pkIsUuid);
                    if (c.cachedByPk?.has(pkKey)) {
                        matched.push({ entityName: c.childInfo.Name });
                    }
                }
                p._childEntities = matched;
            }
            return;
        }

        if (typeof entityProvider?.FindISAChildEntitiesBatch === 'function') {
            const pks = groupParents.map(p => String(p.PrimaryKey.Values()));
            const batchMap = await entityProvider.FindISAChildEntitiesBatch(parentInfo, pks, effectiveUser);
            const pkField = parentInfo.FirstPrimaryKey; // first-pk-ok: IS-A children share the parent's single key
            for (const p of groupParents) {
                const rawPk = String(p.PrimaryKey.Values());
                const pkKey = pkField ? pkField.FormatCanonicalValue(rawPk) : CanonicalPrimaryKeyValue(rawPk, false);
                const matched = batchMap.get(pkKey) ?? [];
                p._childEntities = matched.map(name => ({ entityName: name }));
            }
            return;
        }

        if (rvProvider && typeof rvProvider.RunViews === 'function') {
            const chunkSize = BaseEntity.ISABatchChunkSize;
            const rawPks = Array.from(new Set(groupParents.map(p => String(p.PrimaryKey.Values()))));
            const uncachedLookups = childLookups.filter(c => c.cachedByPk === null);
            const params: RunViewParams[] = [];
            const meta: Array<(typeof uncachedLookups)[number]> = [];
            for (const c of uncachedLookups) {
                for (let i = 0; i < rawPks.length; i += chunkSize) {
                    const chunk = rawPks.slice(i, i + chunkSize);
                    params.push({
                        EntityName: c.childInfo.Name,
                        ExtraFilter: BaseEntity.buildChildPkInFilter(c.pkField, chunk),
                        Fields: [c.pkField.Name],
                        ResultType: 'simple',
                        BypassCache: true,
                        // Key-bounded (at most one row per PK in the chunk): the entity's
                        // UserViewMaxRows cap protects nothing here and would drop subtypes.
                        IgnoreMaxRows: true,
                    });
                    meta.push(c);
                }
            }
            for (const c of uncachedLookups) {
                c.cachedByPk = new Map<string, BaseEntity | Record<string, unknown>>();
            }
            if (params.length > 0) {
                const rv = new RunView(rvProvider);
                const results = await rv.RunViews<Record<string, unknown>>(params, effectiveUser);
                for (let i = 0; i < results.length; i++) {
                    const res = results[i];
                    const c = meta[i];
                    if (!res?.Success || !Array.isArray(res.Results)) {
                        LogWarning(`BaseEntity: batched IS-A child load of '${c.childInfo.Name}' failed (${res?.ErrorMessage || 'no result'}); matching parent record(s) continue without their subtype`, 'IS-A');
                        continue;
                    }
                    for (const row of res.Results) {
                        const pkVal = row[c.pkField.Name];
                        if (pkVal != null) {
                            c.cachedByPk?.set(CanonicalPrimaryKeyValue(String(pkVal), c.pkIsUuid), row);
                        }
                    }
                }
            }
            for (const p of groupParents) {
                const rawPk = String(p.PrimaryKey.Values());
                const matched: { entityName: string }[] = [];
                for (const c of childLookups) {
                    const pkKey = CanonicalPrimaryKeyValue(rawPk, c.pkIsUuid);
                    if (c.cachedByPk?.has(pkKey)) {
                        matched.push({ entityName: c.childInfo.Name });
                    }
                }
                p._childEntities = matched;
            }
            return;
        }

        await Promise.all(groupParents.map(p => p.discoverOverlappingChildren()));
    }

    private static async hydrateDisjointChildrenForGroup(
        groupParents: ReadonlyArray<BaseEntity>,
        md: IMetadataProvider,
        contextUser: UserInfo | undefined,
        nextLevelChildren: BaseEntity[],
        batchUnfilteredCache?: ReadonlyMap<string, ReadonlyArray<BaseEntity | Record<string, unknown>>>
    ): Promise<void> {
        const sampleParent = groupParents[0];
        const parentInfo = sampleParent.EntityInfo;
        const entityProvider = sampleParent.ProviderToUse;
        const rvProvider = sampleParent.RunViewProviderToUse;
        const effectiveUser = contextUser ?? sampleParent._contextCurrentUser;
        const deniedChildLogged = new Set<string>();

        // 1) Evaluate in-memory SubtypeSelector / EntitySubtypeResolver load hints
        const { hintedByChild, hintedNameByParent, needsDiscovery } =
            await BaseEntity.partitionParentsBySubtypeLoadHint(
                groupParents,
                parentInfo,
                md,
                contextUser,
                batchUnfilteredCache
            );

        // 2) Batch-load hinted child rows (from unfiltered memory caches first, then at most 1 RunViews call);
        //    any missing/failed row falls back to discovery
        // Hinted parents whose child read succeeded and had no row (as opposed to a read that
        // failed or was not tried): only those are hint misses, as in the per-row path.
        const hintNotFound = new Set<BaseEntity>();
        if (hintedByChild.size > 0) {
            const unlinkedFromHints = await BaseEntity.batchLoadAndLinkDisjointChildren(
                hintedByChild,
                md,
                entityProvider,
                rvProvider,
                effectiveUser,
                nextLevelChildren,
                deniedChildLogged,
                batchUnfilteredCache,
                hintNotFound
            );
            needsDiscovery.push(...unlinkedFromHints);
        }

        // 3) Discover and hydrate remaining unresolved parents (consulting unfiltered memory caches first,
        //    then 1 single-pass RunViews call when FindISAChildEntitiesBatch is absent)
        if (needsDiscovery.length > 0) {
            const discoveredByParent = await BaseEntity.discoverAndHydrateDisjointChildren(
                parentInfo,
                needsDiscovery,
                md,
                entityProvider,
                rvProvider,
                effectiveUser,
                nextLevelChildren,
                deniedChildLogged,
                batchUnfilteredCache,
                new Map(Array.from(hintNotFound, p => [p, hintedNameByParent.get(p) ?? ''] as const))
            );
            for (const p of hintNotFound) {
                BaseEntity.reportBatchSubtypeLoadHintMiss(p, hintedNameByParent.get(p), discoveredByParent.get(p) ?? null);
            }
        }
    }

    /**
     * The batch twin of the per-row path's diagnostics in {@link initializeDisjointChildEntity}, for
     * a parent whose hinted child had no row, run once discovery has had its say. When discovery
     * found the hinted child but could not link it, the row exists and its load came back empty, so
     * the empty load is logged, as the discovery-only path logs it. Anything else goes to
     * {@link reportSubtypeLoadHintMiss}: quiet (verbose, once) when no subtype row exists at all,
     * which is a normal state, and an error once per pair when the row is in a different child.
     */
    private static reportBatchSubtypeLoadHintMiss(parent: BaseEntity, hintedName: string | undefined, discoveredName: string | null): void {
        if (!hintedName) {
            return;
        }
        if (discoveredName && sameEntityName(discoveredName, hintedName)) {
            if (!parent._childEntity) {
                BaseEntity.logLoadFoundNoRow(hintedName, parent.PrimaryKey);
            }
            return;
        }
        parent.reportSubtypeLoadHintMiss(hintedName, discoveredName);
    }

    /**
     * Discovers and links the child of each disjoint parent.
     *
     * @param readFoundNoRow - The child each parent's hinted read already found no row in. When
     *   discovery names that same child, its row exists but reads back empty (a row filter), so it
     *   is not read again; the per-row path stops there too.
     * @returns The child each parent was found to have, whether or not it could then be linked.
     *   A parent with no child, or whose child could not be determined, is absent.
     */
    private static async discoverAndHydrateDisjointChildren(
        parentInfo: EntityInfo,
        parents: ReadonlyArray<BaseEntity>,
        md: IMetadataProvider,
        entityProvider: IEntityDataProvider | null,
        rvProvider: IRunViewProvider | null,
        contextUser: UserInfo | undefined,
        outLinkedChildren: BaseEntity[],
        deniedChildLogged: Set<string>,
        batchUnfilteredCache?: ReadonlyMap<string, ReadonlyArray<BaseEntity | Record<string, unknown>>>,
        readFoundNoRow: ReadonlyMap<BaseEntity, string> = new Map()
    ): Promise<Map<BaseEntity, string>> {
        const discoveredByParent = new Map<BaseEntity, string>();
        const validChildren = parentInfo.ChildEntities.filter(c => c.FirstPrimaryKey != null); // first-pk-ok: IS-A children share the parent's single key
        if (validChildren.length === 0) {
            return discoveredByParent;
        }

        const userForPerm = contextUser ?? parents[0]?._contextCurrentUser ?? md.CurrentUser;
        const readableChildren: Array<{
            childInfo: EntityInfo;
            pkField: EntityFieldInfo;
            pkIsUuid: boolean;
            cachedByPk: Map<string, BaseEntity | Record<string, unknown>> | null;
        }> = [];

        for (const child of validChildren) {
            const canRead = userForPerm ? child.GetUserPermisions(userForPerm).CanRead : true;
            if (!canRead) {
                if (!deniedChildLogged.has(child.Name)) {
                    deniedChildLogged.add(child.Name);
                    LogWarning(`BaseEntity: current user cannot read IS-A child '${child.Name}'; matching parent records are returned without their subtype`, 'IS-A');
                }
                continue;
            }
            const pkField = child.FirstPrimaryKey; // first-pk-ok: IS-A children share the parent's single key
            const pkIsUuid = Boolean(pkField.IsUniqueIdentifier);
            const cachedRecords = BaseEntity.findUnfilteredInMemoryChildRecords(
                child,
                entityProvider,
                md,
                userForPerm,
                batchUnfilteredCache
            );
            readableChildren.push({
                childInfo: child,
                pkField,
                pkIsUuid,
                cachedByPk: cachedRecords ? BaseEntity.buildInMemoryChildLookupMap(cachedRecords, pkField.Name, pkIsUuid) : null,
            });
        }

        if (readableChildren.length === 0) {
            return discoveredByParent;
        }

        // In a disjoint IS-A hierarchy (`AllowMultipleSubtypes === false`), each parent record
        // belongs to at most one child subtype across all `ChildEntities`. Resolve any parent whose
        // PK matches an unfiltered in-memory child cache (from BaseEngineRegistry or the active
        // RunViews batch) immediately with 0 queries, and only probe uncached child entities for
        // the remaining unresolved parents.
        const cachedChildren = readableChildren.filter(rc => rc.cachedByPk !== null);
        const uncachedChildren = readableChildren.filter(rc => rc.cachedByPk === null);
        let remainingParents: BaseEntity[] = [];
        if (cachedChildren.length > 0) {
            for (const p of parents) {
                const rawPk = String(p.PrimaryKey.Values());
                let linkedFromMemory = false;
                for (const rc of cachedChildren) {
                    const pkKey = CanonicalPrimaryKeyValue(rawPk, rc.pkIsUuid);
                    const matched = rc.cachedByPk?.get(pkKey);
                    if (matched) {
                        discoveredByParent.set(p, rc.childInfo.Name);
                        await BaseEntity.linkSingleParentFromRawOrEntityRecord(
                            p,
                            rc.childInfo.Name,
                            matched,
                            outLinkedChildren,
                            deniedChildLogged
                        );
                        linkedFromMemory = true;
                        break;
                    }
                }
                if (!linkedFromMemory) {
                    remainingParents.push(p);
                }
            }
        } else {
            remainingParents = Array.from(parents);
        }

        if (remainingParents.length === 0 || uncachedChildren.length === 0) {
            return discoveredByParent;
        }

        // Server-side batch UNION ALL discovery when available
        if (typeof entityProvider?.FindISAChildEntitiesBatch === 'function') {
            const discoveredByChild = await BaseEntity.batchDiscoverDisjointChildren(
                parentInfo,
                remainingParents,
                entityProvider,
                rvProvider,
                contextUser
            );
            BaseEntity.recordDiscoveredChildren(discoveredByChild, discoveredByParent);
            const toRead = BaseEntity.withoutChildrenAlreadyRead(discoveredByChild, readFoundNoRow);
            if (toRead.size > 0) {
                await BaseEntity.batchLoadAndLinkDisjointChildren(
                    toRead,
                    md,
                    entityProvider,
                    rvProvider,
                    contextUser,
                    outLinkedChildren,
                    deniedChildLogged
                );
            }
            return discoveredByParent;
        }

        // Single-pass RunViews discovery + hydration when FindISAChildEntitiesBatch is absent (e.g. GraphQLDataProvider)
        if (rvProvider && typeof rvProvider.RunViews === 'function') {
            await BaseEntity.discoverAndLoadDisjointChildrenViaRunViews(
                readableChildren,
                remainingParents,
                rvProvider,
                contextUser,
                outLinkedChildren,
                deniedChildLogged
            );
            // Here discovery and the load are one read, so a child is known only where it linked.
            for (const p of remainingParents) {
                if (p._childEntity) {
                    discoveredByParent.set(p, p._childEntity.EntityInfo.Name);
                }
            }
            return discoveredByParent;
        }

        // Last-resort per-parent fallback when neither FindISAChildEntitiesBatch nor RunViews exists
        if (typeof entityProvider?.FindISAChildEntity === 'function') {
            const discoveredByChild = new Map<string, BaseEntity[]>();
            for (const p of remainingParents) {
                const found = await entityProvider.FindISAChildEntity(parentInfo, String(p.PrimaryKey.Values()), contextUser);
                if (found?.ChildEntityName) {
                    BaseEntity.appendParentToChildGroup(discoveredByChild, found.ChildEntityName, p);
                }
            }
            BaseEntity.recordDiscoveredChildren(discoveredByChild, discoveredByParent);
            const toRead = BaseEntity.withoutChildrenAlreadyRead(discoveredByChild, readFoundNoRow);
            if (toRead.size > 0) {
                await BaseEntity.batchLoadAndLinkDisjointChildren(
                    toRead,
                    md,
                    entityProvider,
                    rvProvider,
                    contextUser,
                    outLinkedChildren,
                    deniedChildLogged
                );
            }
        }
        return discoveredByParent;
    }

    /** `byChild` without each parent whose read of that same child already found no row. */
    private static withoutChildrenAlreadyRead(
        byChild: ReadonlyMap<string, ReadonlyArray<BaseEntity>>,
        readFoundNoRow: ReadonlyMap<BaseEntity, string>
    ): Map<string, BaseEntity[]> {
        const out = new Map<string, BaseEntity[]>();
        for (const [childName, parents] of byChild) {
            const toRead = parents.filter(p => {
                const alreadyRead = readFoundNoRow.get(p);
                return !alreadyRead || !sameEntityName(alreadyRead, childName);
            });
            if (toRead.length > 0) {
                out.set(childName, toRead);
            }
        }
        return out;
    }

    /** Copies a child-name → parents grouping into a parent → child-name map. */
    private static recordDiscoveredChildren(byChild: ReadonlyMap<string, ReadonlyArray<BaseEntity>>, out: Map<BaseEntity, string>): void {
        for (const [childName, parents] of byChild) {
            for (const p of parents) {
                out.set(p, childName);
            }
        }
    }

    /**
     * Single-pass `RunViews` child discovery and hydration for providers without `FindISAChildEntitiesBatch`
     * (such as `GraphQLDataProvider`). Queries only the readable child entities not already present in an
     * unfiltered memory cache, fetches full child rows (`SELECT *`, no `Fields` narrowing) in 1 `RunViews`
     * call per chunk, and links the highest-priority matching child row per parent immediately.
     */
    private static async discoverAndLoadDisjointChildrenViaRunViews(
        readableChildren: ReadonlyArray<{
            childInfo: EntityInfo;
            pkField: EntityFieldInfo;
            pkIsUuid: boolean;
            cachedByPk: Map<string, BaseEntity | Record<string, unknown>> | null;
        }>,
        parents: ReadonlyArray<BaseEntity>,
        rvProvider: IRunViewProvider,
        contextUser: UserInfo | undefined,
        outLinkedChildren: BaseEntity[],
        deniedChildLogged: Set<string>
    ): Promise<void> {
        const uncachedChildren = readableChildren.filter(rc => rc.cachedByPk === null);
        const chunkSize = BaseEntity.ISABatchChunkSize;
        const rv = new RunView(rvProvider);

        for (let start = 0; start < parents.length; start += chunkSize) {
            const chunkParents = parents.slice(start, start + chunkSize);
            const chunkPks = chunkParents.map(p => String(p.PrimaryKey.Values()));

            const queriedRowsByChildName = new Map<string, Map<string, Record<string, string | number | boolean | Date | object | null | undefined>>>();
            if (uncachedChildren.length > 0) {
                const params: RunViewParams[] = uncachedChildren.map(rc => ({
                    EntityName: rc.childInfo.Name,
                    ExtraFilter: BaseEntity.buildChildPkInFilter(rc.pkField, chunkPks),
                    ResultType: 'simple',
                    // Internal hydration read: keep per-batch IN-list reads out of the shared RunView cache.
                    BypassCache: true,
                    // Key-bounded (at most one row per PK in the chunk): the entity's
                    // UserViewMaxRows cap protects nothing here and would drop subtypes.
                    IgnoreMaxRows: true,
                }));
                const results = await rv.RunViews<Record<string, string | number | boolean | Date | object | null | undefined>>(params, contextUser);
                for (let cIdx = 0; cIdx < uncachedChildren.length; cIdx++) {
                    const rc = uncachedChildren[cIdx];
                    const res = results[cIdx];
                    const rowByPk = new Map<string, Record<string, string | number | boolean | Date | object | null | undefined>>();
                    queriedRowsByChildName.set(rc.childInfo.Name, rowByPk);
                    if (!res?.Success || !Array.isArray(res.Results)) {
                        LogWarning(`BaseEntity: batched IS-A child load of '${rc.childInfo.Name}' failed (${res?.ErrorMessage || 'no result'}); matching parent record(s) continue without their subtype`, 'IS-A');
                        continue;
                    }
                    for (const row of res.Results) {
                        const rawVal = row[rc.pkField.Name];
                        if (rawVal != null) {
                            const norm = CanonicalPrimaryKeyValue(String(rawVal), rc.pkIsUuid);
                            if (!rowByPk.has(norm)) {
                                rowByPk.set(norm, row);
                            }
                        }
                    }
                }
            }

            for (const p of chunkParents) {
                const rawPk = String(p.PrimaryKey.Values());
                for (const rc of readableChildren) {
                    const norm = CanonicalPrimaryKeyValue(rawPk, rc.pkIsUuid);
                    const matched = rc.cachedByPk
                        ? rc.cachedByPk.get(norm)
                        : queriedRowsByChildName.get(rc.childInfo.Name)?.get(norm);
                    if (matched) {
                        await BaseEntity.linkSingleParentFromRawOrEntityRecord(
                            p,
                            rc.childInfo.Name,
                            matched,
                            outLinkedChildren,
                            deniedChildLogged
                        );
                        break;
                    }
                }
            }
        }
    }

    private static findUnfilteredInMemoryChildRecords(
        childInfo: EntityInfo,
        entityProvider: IEntityDataProvider | null,
        md: IMetadataProvider,
        userForPerm: UserInfo | undefined,
        batchUnfilteredCache?: ReadonlyMap<string, ReadonlyArray<BaseEntity | Record<string, unknown>>>
    ): ReadonlyArray<BaseEntity | Record<string, unknown>> | null {
        if (userForPerm && !childInfo.GetUserPermisions(userForPerm).CanRead) {
            return null;
        }
        // Check unfiltered views in the caller's own RunViews batch first (fetched in the same call for the same user)
        const batchMatch = batchUnfilteredCache?.get(childInfo.Name.trim().toLowerCase());
        if (batchMatch) {
            return batchMatch;
        }

        // Server-side BaseEngines load as the system user; do not serve from a shared engine cache when
        // the calling user has Row-Level Security filters on this child entity.
        const providerAsMd = (entityProvider as unknown as IMetadataProvider | null) ?? md;
        const isDatabaseProvider = providerAsMd?.ProviderType === ProviderType.Database;
        if (
            isDatabaseProvider &&
            userForPerm &&
            childInfo.GetEffectiveRowFilterWhereClause(userForPerm, EntityPermissionType.Read, '').length > 0
        ) {
            return null;
        }

        const providerConn = providerAsMd?.InstanceConnectionString;
        for (const match of BaseEngineRegistry.Instance.FindCachedEntity(childInfo.Name, { unfilteredOnly: true })) {
            const engineObj = match.engine as { ProviderToUse?: { InstanceConnectionString?: string } } | null;
            const engineConn = engineObj?.ProviderToUse?.InstanceConnectionString;
            if (providerConn && engineConn && providerConn !== engineConn) {
                continue;
            }
            return match.records as ReadonlyArray<BaseEntity | Record<string, unknown>>;
        }
        return null;
    }

    private static buildInMemoryChildLookupMap(
        records: ReadonlyArray<BaseEntity | Record<string, unknown>>,
        pkFieldName: string,
        pkIsUuid: boolean
    ): Map<string, BaseEntity | Record<string, unknown>> {
        const byPk = new Map<string, BaseEntity | Record<string, unknown>>();
        for (const rec of records) {
            if (!rec || typeof rec !== 'object') continue;
            const rawPk = typeof (rec as BaseEntity).Get === 'function'
                ? (rec as BaseEntity).Get(pkFieldName)
                : (rec as Record<string, unknown>)[pkFieldName];
            if (rawPk != null) {
                const norm = CanonicalPrimaryKeyValue(String(rawPk), pkIsUuid);
                if (!byPk.has(norm)) {
                    byPk.set(norm, rec);
                }
            }
        }
        return byPk;
    }

    private static async linkSingleParentFromRawOrEntityRecord(
        parent: BaseEntity,
        childName: string,
        matchedRecord: BaseEntity | Record<string, unknown>,
        outLinkedChildren: BaseEntity[],
        deniedChildLogged: Set<string>
    ): Promise<boolean> {
        const childEntity = await parent.createChildEntityObject(childName);
        if (!childEntity || !childEntity.CheckPermissions(EntityPermissionType.Read, false)) {
            if (!deniedChildLogged.has(childName)) {
                deniedChildLogged.add(childName);
                LogWarning(`BaseEntity: current user cannot read IS-A child '${childName}'; matching parent records are returned without their subtype`, 'IS-A');
            }
            return false;
        }
        const rawChildRow = (typeof (matchedRecord as BaseEntity).GetAll === 'function'
            ? (matchedRecord as BaseEntity).GetAll()
            : matchedRecord) as Record<string, string | number | boolean | Date | object | null | undefined>;
        const childRow = BaseEntity.inheritedFieldsFromParent(parent, childEntity, rawChildRow);
        await parent.linkHydratedChildFromBatchRow(childEntity, childRow);
        outLinkedChildren.push(childEntity);
        return true;
    }

    /**
     * Replaces the fields `parent` (or its IS-A ancestors) owns in an in-memory child row with
     * `parent`'s own loaded values, before linking the row downward onto `parent`. Keeps the
     * freshly loaded parent row authoritative for its own columns even when an engine cache holds
     * an older snapshot of the child view's joined parent columns, and still hydrates the child's
     * mirror fields: a mirror left NotLoaded would have no old value, so a later `child.Set()` of
     * an inherited field would report it as changing from null in `GetAll(true)` (and so in
     * Record Changes).
     *
     * "Owned by an ancestor" means the mirrored columns (`ParentEntityFieldNames`) and the
     * ancestors' virtual columns, which the child view also carries. The shared key and `__mj_`
     * timestamps are not: the child view's timestamps are its own table's. A replaced field the
     * parent did not load stays out of the row.
     */
    private static inheritedFieldsFromParent(
        parent: BaseEntity,
        childEntity: BaseEntity,
        childRow: Record<string, string | number | boolean | Date | object | null | undefined>
    ): Record<string, string | number | boolean | Date | object | null | undefined> {
        if (!childRow || typeof childRow !== 'object') {
            return childRow;
        }

        const pkNamesLower = new Set<string>();
        for (const pk of [...childEntity.EntityInfo.PrimaryKeys, ...parent.EntityInfo.PrimaryKeys]) {
            pkNamesLower.add(pk.Name.trim().toLowerCase());
            if (pk.CodeName) pkNamesLower.add(pk.CodeName.trim().toLowerCase());
        }

        // Canonical field name → its lowercased name and code name, for every replaced field.
        const replaced = new Map<string, string[]>();
        const addReplaced = (name: string, codeName: string | undefined): void => {
            const lower = name.trim().toLowerCase();
            if (pkNamesLower.has(lower) || lower.startsWith('__mj_')) {
                return;
            }
            replaced.set(name, codeName ? [lower, codeName.trim().toLowerCase()] : [lower]);
        };
        for (const name of childEntity.EntityInfo.ParentEntityFieldNames) {
            addReplaced(name, childEntity.EntityInfo.Fields.find(f => f.Name === name)?.CodeName);
        }
        for (const ancestorInfo of childEntity.EntityInfo.ParentChain) {
            for (const f of ancestorInfo.Fields) {
                if (f.IsVirtual) {
                    addReplaced(f.Name, f.CodeName);
                }
            }
        }
        if (replaced.size === 0) {
            return childRow;
        }

        const replacedLower = new Set<string>();
        for (const keys of replaced.values()) {
            for (const k of keys) replacedLower.add(k);
        }
        const copy: Record<string, string | number | boolean | Date | object | null | undefined> = {};
        for (const key of Object.keys(childRow)) {
            if (!replacedLower.has(key.trim().toLowerCase())) {
                copy[key] = childRow[key];
            }
        }
        // GetAll() holds every field the parent loaded (NotLoaded ones are omitted), keyed by
        // field name, with its current values. The parent was loaded in this same batch, so its
        // current values are its loaded values.
        const parentValues = parent.GetAll() as Record<string, string | number | boolean | Date | object | null | undefined>;
        for (const name of replaced.keys()) {
            if (Object.prototype.hasOwnProperty.call(parentValues, name)) {
                copy[name] = parentValues[name];
            }
        }
        return copy;
    }

    private static async partitionParentsBySubtypeLoadHint(
        groupParents: ReadonlyArray<BaseEntity>,
        parentInfo: EntityInfo,
        md: IMetadataProvider,
        contextUser?: UserInfo,
        batchUnfilteredCache?: ReadonlyMap<string, ReadonlyArray<BaseEntity | Record<string, unknown>>>
    ): Promise<{
        hintedByChild: Map<string, BaseEntity[]>;
        hintedNameByParent: Map<BaseEntity, string>;
        needsDiscovery: BaseEntity[];
    }> {
        const hintedByChild = new Map<string, BaseEntity[]>();
        const hintedNameByParent = new Map<BaseEntity, string>();
        const needsDiscovery: BaseEntity[] = [];

        for (const p of groupParents) {
            const hintedName = await p.resolveSubtypeLoadHint(batchUnfilteredCache);
            if (hintedName) {
                const childInfo =
                    md.EntityByName?.(hintedName) ??
                    parentInfo.ChildEntities.find(c => sameEntityName(c.Name, hintedName));
                const userForPerm = contextUser ?? p._contextCurrentUser ?? md.CurrentUser;
                const canRead = childInfo && userForPerm ? childInfo.GetUserPermisions(userForPerm).CanRead : true;
                if (childInfo && canRead) {
                    BaseEntity.appendParentToChildGroup(hintedByChild, childInfo.Name, p);
                    hintedNameByParent.set(p, childInfo.Name);
                } else {
                    needsDiscovery.push(p);
                }
            } else {
                needsDiscovery.push(p);
            }
        }
        return { hintedByChild, hintedNameByParent, needsDiscovery };
    }

    private static appendParentToChildGroup(
        grouped: Map<string, BaseEntity[]>,
        childName: string,
        parent: BaseEntity
    ): void {
        let bucket = grouped.get(childName);
        if (!bucket) {
            bucket = [];
            grouped.set(childName, bucket);
        }
        bucket.push(parent);
    }

    private static buildChildPkInFilter(pkField: EntityFieldInfo, rawPkValues: ReadonlyArray<string>): string {
        const formatted = rawPkValues.map(val => {
            if (!pkField.NeedsQuotes) {
                // Emit the digits as written: a bigint beyond 2^53 must not be rewritten by Number().
                const text = String(val).trim();
                if (/^-?\d+(\.\d+)?$/.test(text)) {
                    return text;
                }
            }
            return `'${EscapeSQLString(String(val))}'`;
        });
        return `${pkField.Name} IN (${formatted.join(', ')})`;
    }

    private static async batchDiscoverDisjointChildren(
        parentInfo: EntityInfo,
        parents: ReadonlyArray<BaseEntity>,
        entityProvider: IEntityDataProvider | null,
        rvProvider: IRunViewProvider | null,
        contextUser?: UserInfo
    ): Promise<Map<string, BaseEntity[]>> {
        const pkField = parentInfo.FirstPrimaryKey; // first-pk-ok: IS-A children share the parent's single key
        const pkIsUuid = Boolean(pkField?.IsUniqueIdentifier);
        const grouped = new Map<string, BaseEntity[]>();
        const pkValues = parents.map(p => String(p.PrimaryKey.Values()));

        if (typeof entityProvider?.FindISAChildEntitiesBatch === 'function') {
            const batchMap = await entityProvider.FindISAChildEntitiesBatch(parentInfo, pkValues, contextUser);
            for (const p of parents) {
                const pkKey = CanonicalPrimaryKeyValue(String(p.PrimaryKey.Values()), pkIsUuid);
                const firstMatch = batchMap.get(pkKey)?.[0];
                if (firstMatch) {
                    BaseEntity.appendParentToChildGroup(grouped, firstMatch, p);
                }
            }
            return grouped;
        }

        // Last-resort per-parent fallback when FindISAChildEntitiesBatch is absent
        if (typeof entityProvider?.FindISAChildEntity === 'function') {
            for (const p of parents) {
                const found = await entityProvider.FindISAChildEntity(parentInfo, String(p.PrimaryKey.Values()), contextUser);
                if (found?.ChildEntityName) {
                    BaseEntity.appendParentToChildGroup(grouped, found.ChildEntityName, p);
                }
            }
        }
        return grouped;
    }

    private static async batchLoadAndLinkDisjointChildren(
        parentsByChildName: Map<string, BaseEntity[]>,
        md: IMetadataProvider,
        entityProvider: IEntityDataProvider | null,
        rvProvider: IRunViewProvider | null,
        contextUser: UserInfo | undefined,
        outLinkedChildren: BaseEntity[],
        deniedChildLogged: Set<string> = new Set<string>(),
        batchUnfilteredCache?: ReadonlyMap<string, ReadonlyArray<BaseEntity | Record<string, unknown>>>,
        outNotFound: Set<BaseEntity> = new Set<BaseEntity>()
    ): Promise<BaseEntity[]> {
        const unlinkedParents: BaseEntity[] = [];

        // Every parent here already has a known subtype (a load hint, or discovery against the
        // DB), so a miss in a BaseEngine cache means the cache is behind the DB (the engine's event
        // debounce window, another server node, an out-of-band write), not that the row is absent.
        // Those parents are read from the DB with the uncached children below. A miss in the
        // caller's own RunViews batch is final: that read ran in this same call, for this user.
        // Unhinted discovery is different: there a complete cache does prove absence, and
        // discoverAndHydrateDisjointChildren never sends such parents here.
        const remainingByChildName = new Map<string, BaseEntity[]>();
        for (const [childName, parents] of parentsByChildName) {
            const childInfo =
                md.EntityByName?.(childName) ??
                parents[0]?.EntityInfo.ChildEntities.find(c => sameEntityName(c.Name, childName));
            const pkField = childInfo?.FirstPrimaryKey; // first-pk-ok: IS-A children share the parent's single key
            const userForPerm = contextUser ?? parents[0]?._contextCurrentUser ?? md.CurrentUser;
            const cachedRecords = childInfo && pkField
                ? BaseEntity.findUnfilteredInMemoryChildRecords(childInfo, entityProvider, md, userForPerm, batchUnfilteredCache)
                : null;
            if (childInfo && pkField && cachedRecords) {
                const pkIsUuid = Boolean(pkField.IsUniqueIdentifier);
                const byPk = BaseEntity.buildInMemoryChildLookupMap(cachedRecords, pkField.Name, pkIsUuid);
                const fromCallerBatch = batchUnfilteredCache?.has(childInfo.Name.trim().toLowerCase()) === true;
                const cacheMisses: BaseEntity[] = [];
                for (const p of parents) {
                    const pkKey = CanonicalPrimaryKeyValue(String(p.PrimaryKey.Values()), pkIsUuid);
                    const matched = byPk.get(pkKey);
                    if (!matched && fromCallerBatch) {
                        unlinkedParents.push(p);
                        outNotFound.add(p);
                        continue;
                    }
                    if (!matched) {
                        cacheMisses.push(p);
                        continue;
                    }
                    const linked = await BaseEntity.linkSingleParentFromRawOrEntityRecord(
                        p,
                        childInfo.Name,
                        matched,
                        outLinkedChildren,
                        deniedChildLogged
                    );
                    if (!linked) {
                        unlinkedParents.push(p);
                    }
                }
                if (cacheMisses.length > 0) {
                    remainingByChildName.set(childName, cacheMisses);
                }
            } else {
                remainingByChildName.set(childName, parents);
            }
        }

        if (remainingByChildName.size === 0) {
            return unlinkedParents;
        }

        if (!rvProvider || typeof rvProvider.RunViews !== 'function') {
            for (const [childName, parents] of remainingByChildName) {
                for (const p of parents) {
                    const linked = await p.createAndLinkChildEntity(childName);
                    if (!linked) {
                        unlinkedParents.push(p);
                        outNotFound.add(p);
                    }
                }
            }
            return unlinkedParents;
        }

        const slices = BaseEntity.buildDisjointChildQuerySlices(
            remainingByChildName,
            md,
            contextUser,
            unlinkedParents,
            deniedChildLogged
        );

        if (slices.length === 0) {
            return unlinkedParents;
        }

        const rv = new RunView(rvProvider);
        const batchResults = await rv.RunViews<Record<string, string | number | boolean | Date | object | null | undefined>>(
            slices.map(s => s.param),
            contextUser
        );

        for (let sIdx = 0; sIdx < slices.length; sIdx++) {
            await BaseEntity.linkDisjointChildSliceResults(
                slices[sIdx],
                batchResults[sIdx],
                unlinkedParents,
                outLinkedChildren,
                deniedChildLogged,
                outNotFound
            );
        }

        return unlinkedParents;
    }

    private static buildDisjointChildQuerySlices(
        parentsByChildName: Map<string, BaseEntity[]>,
        md: IMetadataProvider,
        contextUser: UserInfo | undefined,
        unlinkedParents: BaseEntity[],
        deniedChildLogged: Set<string>
    ): Array<{
        childName: string;
        pkFieldName: string;
        pkIsUuid: boolean;
        parents: BaseEntity[];
        param: RunViewParams;
    }> {
        const chunkSize = BaseEntity.ISABatchChunkSize;
        const slices: Array<{
            childName: string;
            pkFieldName: string;
            pkIsUuid: boolean;
            parents: BaseEntity[];
            param: RunViewParams;
        }> = [];

        for (const [childName, parents] of parentsByChildName) {
            const childInfo =
                md.EntityByName?.(childName) ??
                parents[0]?.EntityInfo.ChildEntities.find(c => sameEntityName(c.Name, childName));
            const pkField = childInfo?.FirstPrimaryKey; // first-pk-ok: IS-A children share the parent's single key
            if (!childInfo || !pkField) {
                for (const p of parents) unlinkedParents.push(p);
                continue;
            }
            const userForPerm = contextUser ?? parents[0]?._contextCurrentUser ?? md.CurrentUser;
            const canRead = userForPerm ? childInfo.GetUserPermisions(userForPerm).CanRead : true;
            if (!canRead) {
                if (!deniedChildLogged.has(childInfo.Name)) {
                    deniedChildLogged.add(childInfo.Name);
                    LogWarning(`BaseEntity: current user cannot read IS-A child '${childInfo.Name}'; matching parent records are returned without their subtype`, 'IS-A');
                }
                for (const p of parents) unlinkedParents.push(p);
                continue;
            }
            for (let start = 0; start < parents.length; start += chunkSize) {
                const sliceParents = parents.slice(start, start + chunkSize);
                const pks = sliceParents.map(p => String(p.PrimaryKey.Values()));
                slices.push({
                    childName: childInfo.Name,
                    pkFieldName: pkField.Name,
                    pkIsUuid: Boolean(pkField.IsUniqueIdentifier),
                    parents: sliceParents,
                    param: {
                        EntityName: childInfo.Name,
                        ExtraFilter: BaseEntity.buildChildPkInFilter(pkField, pks),
                        ResultType: 'simple',
                        // Internal hydration read: see batchDiscoverDisjointChildren — keep these
                        // per-batch IN-list reads out of the shared RunView cache.
                        BypassCache: true,
                        // Key-bounded (at most one row per PK in the slice): the entity's
                        // UserViewMaxRows cap protects nothing here and would drop subtypes.
                        IgnoreMaxRows: true,
                    },
                });
            }
        }
        return slices;
    }

    private static async linkDisjointChildSliceResults(
        slice: {
            childName: string;
            pkFieldName: string;
            pkIsUuid: boolean;
            parents: BaseEntity[];
            param: RunViewParams;
        },
        res: { Success?: boolean; Results?: Array<Record<string, string | number | boolean | Date | object | null | undefined>>; ErrorMessage?: string } | undefined,
        unlinkedParents: BaseEntity[],
        outLinkedChildren: BaseEntity[],
        deniedChildLogged: Set<string>,
        outNotFound: Set<BaseEntity>
    ): Promise<void> {
        if (!res?.Success || !Array.isArray(res.Results)) {
            // Not silent: the per-row path surfaced a failed child load; here the parents stay
            // unlinked (plain parent records) and the cause goes to the log.
            LogWarning(`BaseEntity: batched IS-A child load of '${slice.childName}' failed (${res?.ErrorMessage || 'no result'}); ${slice.parents.length} parent record(s) continue without their subtype`, 'IS-A');
            for (const p of slice.parents) unlinkedParents.push(p);
            return;
        }

        const rowByPk = new Map<string, Record<string, string | number | boolean | Date | object | null | undefined>>();
        for (const row of res.Results) {
            const pkVal = row[slice.pkFieldName];
            if (pkVal != null) {
                rowByPk.set(CanonicalPrimaryKeyValue(String(pkVal), slice.pkIsUuid), row);
            }
        }

        for (const p of slice.parents) {
            const pkKey = CanonicalPrimaryKeyValue(String(p.PrimaryKey.Values()), slice.pkIsUuid);
            const childRow = rowByPk.get(pkKey);
            if (!childRow) {
                unlinkedParents.push(p);
                outNotFound.add(p);
                continue;
            }
            const childEntity = await p.createChildEntityObject(slice.childName);
            if (!childEntity || !childEntity.CheckPermissions(EntityPermissionType.Read, false)) {
                // The per-row path threw here (InnerLoad → CheckPermissions(Read, true)). The batch
                // path degrades to a plain parent record instead, and says so once per slice.
                if (!deniedChildLogged.has(slice.childName)) {
                    deniedChildLogged.add(slice.childName);
                    LogWarning(`BaseEntity: current user cannot read IS-A child '${slice.childName}'; matching parent records are returned without their subtype`, 'IS-A');
                }
                unlinkedParents.push(p);
                continue;
            }
            await p.linkHydratedChildFromBatchRow(childEntity, childRow);
            outLinkedChildren.push(childEntity);
        }
    }

    private async linkHydratedChildFromBatchRow(
        childEntity: BaseEntity,
        childRow: Record<string, string | number | boolean | Date | object | null | undefined>
    ): Promise<void> {
        this.replaceChildParentChain(childEntity);
        this._childEntity = childEntity;

        childEntity.discardJSONFieldObjects();
        const narrowed = childEntity.narrowHydrationSource(childRow) as Record<
            string,
            string | number | boolean | Date | object | null | undefined
        >;
        childEntity.resetAndApplyOwnedFieldsInPlace(narrowed);
        childEntity._recordLoaded = true;
        childEntity._everSaved = true;
        childEntity._compositeKey = this.PrimaryKey;
        childEntity.cacheRecordName();
        await childEntity.deserializeCompanionsFromData(narrowed);
    }

    /**
     * Extracts and applies a companion payload carried inside a plain data object, if present.
     *
     * @param data - The plain object passed to {@link LoadFromData}.
     */
    private async deserializeCompanionsFromData(data: unknown): Promise<void> {
        if (!this.HasCompanions || !data || typeof data !== 'object') {
            return;
        }
        const payloads = (data as Record<string, unknown>)[COMPANION_PAYLOAD_KEY];
        if (Array.isArray(payloads)) {
            await this.DeserializeCompanions(payloads as EntityCompanionPayload[]);
        }
    }

    /**
     * Per-field live bindings for JSONType fields, created lazily by {@link GetJSONFieldObject}.
     * Undefined until a generated `<Field>Object` accessor is first used, so entities without
     * JSONType fields pay nothing.
     */
    private _jsonFieldBindings: Map<string, JSONFieldBinding> | undefined;

    /**
     * Walks this instance's prototype chain up to (but excluding) `BaseEntity.prototype` and
     * `Object.prototype` to resolve the most-derived property `get` and `set` accessors for
     * `codeName`. Resolving `get` and `set` independently supports multi-level subclasses where an
     * intermediate class defines both and a leaf subclass overrides only `set` (or only `get`).
     */
    private resolveSubclassFieldAccessors(codeName: string): {
        get?: (this: BaseEntity) => unknown;
        set?: (this: BaseEntity, value: string | null) => void;
    } {
        let getter: ((this: BaseEntity) => unknown) | undefined;
        let setter: ((this: BaseEntity, value: string | null) => void) | undefined;
        let proto: object | null = Object.getPrototypeOf(this);
        while (proto && proto !== BaseEntity.prototype && proto !== Object.prototype && (!getter || !setter)) {
            const desc = Object.getOwnPropertyDescriptor(proto, codeName);
            if (desc) {
                if (!getter && typeof desc.get === 'function') {
                    getter = desc.get;
                }
                if (!setter && typeof desc.set === 'function') {
                    setter = desc.set;
                }
            }
            proto = Object.getPrototypeOf(proto);
        }
        return { get: getter, set: setter };
    }

    private getJSONFieldBinding(fieldName: string): JSONFieldBinding {
        this._jsonFieldBindings ??= new Map<string, JSONFieldBinding>();
        let binding = this._jsonFieldBindings.get(fieldName);
        if (!binding) {
            const codeName = this.EntityInfo?.FieldByName(fieldName)?.CodeName ?? fieldName;
            const accessors = this.resolveSubclassFieldAccessors(codeName);
            let inAccessorRead = false;
            let inAccessorWrite = false;
            binding = new JSONFieldBinding(
                fieldName,
                () => {
                    if (!inAccessorRead && accessors.get) {
                        inAccessorRead = true;
                        try {
                            return accessors.get.call(this);
                        } finally {
                            inAccessorRead = false;
                        }
                    }
                    return this.Get(fieldName);
                },
                (raw) => {
                    if (!inAccessorWrite && accessors.set) {
                        inAccessorWrite = true;
                        try {
                            accessors.set.call(this, raw);
                            return;
                        } finally {
                            inAccessorWrite = false;
                        }
                    }
                    this.Set(fieldName, raw);
                },
                () => {
                    if (!this._fieldsHydrated && this._raw !== null) {
                        const fi = this._entityInfo?.FieldByName(fieldName);
                        return fi ? this.rawValueFor(this._raw, fi) === undefined : false;
                    }
                    return this.GetFieldByName(fieldName)?.NotLoaded === true;
                },
            );
            this._jsonFieldBindings.set(fieldName, binding);
        }
        return binding;
    }

    private notifyJSONFieldExternalWrite(fieldName: string): void {
        if (!this._jsonFieldBindings || this._jsonFieldBindings.size === 0) {
            return;
        }
        let binding = this._jsonFieldBindings.get(fieldName);
        if (!binding) {
            const lower = fieldName.trim().toLowerCase();
            for (const [key, candidate] of this._jsonFieldBindings.entries()) {
                if (key.trim().toLowerCase() === lower) {
                    binding = candidate;
                    break;
                }
            }
        }
        if (binding && !binding.IsWritingRaw) {
            binding.OnExternalRawWrite();
        }
    }

    /**
     * Backs the generated typed `<Field>Object` accessor of a JSONType field. Returns a live view of
     * the parsed JSON: assigning to it, or mutating it in place at any depth (`obj.a.b = 1`,
     * `arr.push(x)`, `delete obj.k`), updates the raw field through {@link Set}, so the field becomes
     * dirty and `Save()` persists the edit. Reading after the raw value changed by any other route
     * (`Load`, `LoadFromData`, `Set`, revert) re-parses; references obtained earlier are then
     * detached. Use `ToPlainJSON()` to clone/`structuredClone`/`postMessage` a value from here.
     *
     * @param fieldName - the JSON text field (its `EntityField.Name`)
     * @returns the live object/array, a bare primitive for a primitive JSON root, or `null`
     * @throws Error when the field holds text that is not valid JSON
     */
    protected GetJSONFieldObject<TObject>(fieldName: string): TObject | null {
        return this.getJSONFieldBinding(fieldName).GetValue() as TObject | null;
    }

    /**
     * Backs the generated setter of a `<Field>Object` accessor. `null`/`undefined` clears the field.
     * A plain object/array is adopted, so later edits through the caller's own reference are still
     * picked up before validation and save (see {@link FlushJSONFieldObjects}).
     */
    protected SetJSONFieldObject<TObject>(fieldName: string, value: TObject | null | undefined): void {
        this.getJSONFieldBinding(fieldName).SetValue(value);
    }

    /**
     * Safety net for JSONType accessors: re-serializes every materialized JSON object and writes any
     * difference to its raw field. Catches an object that was assigned into the tree and then
     * mutated through the caller's original (un-proxied) reference. Called automatically before
     * `Validate()` and at the start of `Save()`; cheap because only fields whose object was actually
     * read are visited.
     */
    protected FlushJSONFieldObjects(): void {
        if (!this._jsonFieldBindings) {
            return;
        }
        for (const binding of this._jsonFieldBindings.values()) {
            binding.Flush();
        }
    }

    /**
     * Flushes materialized JSONFieldObjects across this entity, its IS-A chain, and its companions.
     */
    private flushChainAndCompanionsJSONFieldObjects(visited: Set<BaseEntity> = new Set()): void {
        if (visited.has(this)) {
            return;
        }
        visited.add(this);
        this.FlushJSONFieldObjects();
        if (this._parentEntity) {
            this._parentEntity.flushChainAndCompanionsJSONFieldObjects(visited);
        }
        if (this._childEntity) {
            this._childEntity.flushChainAndCompanionsJSONFieldObjects(visited);
        }
        if (this.HasCompanions) {
            for (const companion of this.Companions) {
                if (companion instanceof EmbeddedRecord && companion.Value) {
                    companion.Value.flushChainAndCompanionsJSONFieldObjects(visited);
                } else if (
                    companion instanceof RelatedRecordCollection &&
                    !companion.IsReadOnly &&
                    (companion.LoadMode !== 'lazy' || companion.IsLoaded)
                ) {
                    for (const item of companion.Items) {
                        item.flushChainAndCompanionsJSONFieldObjects(visited);
                    }
                }
            }
        }
    }

    /**
     * Drops every materialized JSON object so the next accessor read re-parses from the raw field and
     * all earlier references detach. Called wherever the record's data is replaced wholesale
     * (`Revert`, `NewRecord`, `Hydrate`, `From`, a load) — NOT on the save round trip, so a reference
     * held across `Save()` stays live.
     */
    private discardJSONFieldObjects(): void {
        if (!this._jsonFieldBindings) {
            return;
        }
        for (const binding of this._jsonFieldBindings.values()) {
            binding.Invalidate();
        }
    }

    /**
     * Validates one JSONType field against its structural schema and `@CHECK` rules, appending any
     * problems to `result`. Called from generated `Validate()` overrides for JSONTypes opted in with
     * `@mjValidate`; the field is checked only when it is dirty or the record is new, so opting a type
     * in never blocks unrelated edits to existing rows.
     *
     * Error `Source`s are dotted/indexed paths (`Configuration.Items[2].EndHour`). `severity` is
     * `'Warning'` for `@mjValidate warn`: such errors are reported but do not fail the save.
     *
     * @param fieldName - the JSON text field
     * @param schema - structural Zod schema for the whole field value (arrays included)
     * @param rules - `@CHECK` rules and the type graph to find their scope, or null
     * @param severity - severity the results are reported at
     * @param result - the result object to add errors to
     */
    protected ValidateJSONField(
        fieldName: string,
        schema: z.ZodTypeAny,
        rules: JSONFieldRuleSet | null,
        severity: JSONFieldSeverity,
        result: ValidationResult,
    ): void {
        // Flush FIRST: a field changed only through an un-proxied reference is not dirty until flushed.
        this.FlushJSONFieldObjects();
        if (this.IsSaved && !this.FieldIsDirty(fieldName)) {
            return;
        }
        ValidateJSONFieldValue(fieldName, this.Get(fieldName), schema, rules, severity, this, result);
    }

    /**
     * This method is used automatically within Save() and is used to determine if the state of the object is valid relative to the validation rules that are defined in metadata. In addition, sub-classes can
     * override or wrap this base class method to add other logic for validation.
     * 
     * @returns ValidationResult The validation result
     */
    private _isValidating: boolean = false;
    private _inSaveValidation: boolean = false;

    private setChainInSaveValidation(flag: boolean): void {
        for (let node: BaseEntity | null = this; node; node = node._parentEntity) {
            node._inSaveValidation = flag;
        }
    }

    /**
     * Opt-in hook for server entity subclasses whose synchronous `Validate()` enforces security
     * invariants on fields that could otherwise be mutated via `TransactionVariable` (`Use`)
     * substitution inside `TransactionGroupBase.SetEntityValuesFromVariables()`.
     *
     * Defaults to `false` so existing transaction-group workflows incur zero behavioral change
     * and never trigger pooled-connection async DB reads inside an open transaction.
     */
    public get EnforceSyncValidateOnTransactionVariable(): boolean {
        return false;
    }

    /**
     * Extension point for an entity whose rules must hold when a `TransactionGroup` is submitted, not
     * only when the write is queued into it. A database provider calls this as it queues a save or
     * delete of this entity. The returned function runs at `Submit()`, inside the group's database
     * transaction and before any of its statements, so a lock it takes there is held until the group
     * commits or rolls back.
     *
     * The write's SQL is fixed when it is queued. Capture the values the check needs before
     * returning, because this object may change before the group is submitted.
     *
     * To refuse the write, the returned function records the reason on `result` and resolves
     * `false`; the whole group is then rolled back. An error it throws fails the group too.
     *
     * An override in a class whose parent also overrides this must run the parent's check as well.
     *
     * @param _result the queued write's result; its `Type` says whether the write creates, updates or deletes
     * @returns the check to run at submit, or `null` (the default) when there is none
     */
    public PrepareQueuedWriteCheck(_result: BaseEntityResult): (() => Promise<boolean>) | null {
        return null;
    }

    public Validate(): ValidationResult  {
        if (this._isValidating) {
            const emptyResult = new ValidationResult();
            emptyResult.Success = true;
            return emptyResult;
        }
        this._isValidating = true;
        try {
            // Safety net for JSONType object accessors: an object mutated through the caller's own
            // (un-proxied) reference must reach the raw field before that field is validated.
            this.flushChainAndCompanionsJSONFieldObjects();
            const result = new ValidationResult();
            result.Success = true; // start off with assumption of success, if any field fails, we'll set this to false

            // IS-A composition: validate parent entity first to collect all chain errors
            if (this._parentEntity) {
                const parentResult = this._parentEntity.Validate();
                if (!parentResult.Success) {
                    result.Success = false;
                    parentResult.Errors.forEach(err => result.Errors.push(err));
                }
            }

            // Validate own fields — for IS-A entities, skip parent field mirrors since
            // those are validated via _parentEntity above
            for (let field of this.Fields) {
                if (this._parentEntityFieldNames?.has(field.Name))
                    continue; // skip parent field mirrors — authoritative validation is on _parentEntity

                const err = field.Validate();
                const suppressPreSaveNullForAutoNumber =
                    !this.IsSaved &&
                    (field.Value === null ||
                        field.Value === undefined ||
                        (typeof field.Value === 'string' && field.Value.trim().length === 0)) &&
                    DocumentNumberingEngine.Instance.WillAutoPopulateOnCreate(this.EntityInfo, field.Name);

                if (suppressPreSaveNullForAutoNumber) {
                    const nullErrorMessage = `${field.EntityFieldInfo.DisplayNameOrName} cannot be null`;
                    const retainedErrors = err.Errors.filter((e) => e.Message !== nullErrorMessage);
                    retainedErrors.forEach((element) => {
                        result.Errors.push(element);
                    });
                    if (retainedErrors.length > 0) {
                        result.Success = false;
                    }
                } else {
                    err.Errors.forEach(element => {
                        result.Errors.push(element);
                    });
                    result.Success = result.Success && err.Success; // if any field fails, we fail, but keep going to get all of the validation messages
                }
            }

            // Declarative & programmatic lifecycle state machine, field-freeze, and auto-number reserved-namespace rules
            EntityLifecyclePolicyEngine.Instance.ValidateLifecycleOnEntity(this, this.resolveActiveUserOrNull() ?? this.ActiveUser, result);
            DocumentNumberingEngine.Instance.ValidateAutoNumberFields(this, result);

            // Type-table validation: ensure any ExtensionEntity column referenced by a parent entity's
            // SubtypeSelector.Path names a declared IS-A child of that parent entity
            this.validateSubtypeTypeRowFields(result);

            // Synchronous cached subtype-driver validation when Validate() is invoked directly
            // (during Save(), _innerSave runs validateSubtypeDriverAsync instead so cold caches load)
            if (!this._inSaveValidation) {
                this.validateSubtypeDriverSync(result);
            }

            // Companions validate LAST but still BEFORE any write, over their complete state including
            // pending removals. That ordering is what lets a cross-child invariant — "debits must equal
            // credits", "a confirmed order must have lines" — be enforced against the whole graph rather
            // than discovered halfway through persisting it.
            this.validateCompanions(result);

            return result;
        } finally {
            this._isValidating = false;
        }
    }

    /**
     * Fans synchronous validation out to every registered companion.
     *
     * @param result - The accumulating result companions contribute to.
     */
    private validateCompanions(result: ValidationResult): void {
        if (!this.HasCompanions) {
            return;
        }
        for (const companion of this.Companions) {
            companion.Validate(result);
        }
    }

    /**
     * Fans asynchronous validation out to every registered companion.
     *
     * @remarks
     * Called from `_InnerSave` **independently of `DefaultSkipAsyncValidation`**. That flag lets an
     * entity opt out of its *own* expensive async rules; extending it to companions silently
     * disabled cross-child invariants, which is precisely how `OrderEntityServer.ValidateAsync` —
     * containing both the "cannot confirm an order with no lines" guard and the entire per-line
     * validation loop — became dead code on every save in production. Companion async validation
     * runs whenever companions are present.
     *
     * @param result - The accumulating result companions contribute to.
     */
    private async validateCompanionsAsync(result: ValidationResult): Promise<void> {
        if (!this.HasCompanions) {
            return;
        }
        for (const companion of this.Companions) {
            await companion.ValidateAsync(result);
        }
    }
    
    /**
     * Default value for whether async validation should be skipped.
     *
     * @remarks
     * Override this to state a policy explicitly; an explicit override always wins over the
     * inference described below. When the options object passed to `Save()` includes
     * `SkipAsyncValidation`, that value takes precedence over both.
     *
     * **If no subclass overrides this getter**, the answer is inferred instead: async validation
     * runs when a subclass has overridden {@link ValidateAsync}, and is skipped when none has.
     * Reading the literal `true` below as "async validation is off unless you find this getter"
     * made every hand-written `ValidateAsync` a silent no-op — see the note on that method.
     *
     * @see {@link Save}
     * @see {@link ValidateAsync}
     *
     * @protected
     */
    public get DefaultSkipAsyncValidation(): boolean {
        return true; // By default, skip async validation unless explicitly enabled
    }
    
    /**
     * Asynchronous validation method that can be overridden by subclasses to add custom async validation logic.
     * This method is automatically called by Save() AFTER the synchronous Validate() passes.
     *
     * IMPORTANT:
     * 1. This should NEVER be called INSTEAD of the synchronous Validate() method
     * 2. This is meant to be overridden by subclasses that need to perform async validations
     * 3. The base implementation just returns success - no actual validation is performed
     * 4. Overriding this method is what turns it on. You do NOT also have to override
     *    {@link DefaultSkipAsyncValidation} — that getter is for stating a policy explicitly, and
     *    an explicit override of it (either value) still wins. To suppress async validation for one
     *    call, pass `SkipAsyncValidation: true` in the save options.
     *
     * Point 4 used to be the opposite, and it was not discoverable: `DefaultSkipAsyncValidation`
     * defaults to `true`, so an override written against this docstring alone never ran. It reads
     * as enforced, reviews as enforced, and was not — the failure mode that let an order confirm
     * with no lines in production.
     * 
     * Subclasses should override this to add complex validations that require database queries 
     * or other async operations that cannot be performed in the synchronous Validate() method.
     * 
     * @returns Promise<ValidationResult> A promise that resolves to the validation result
     */
    public async ValidateAsync(): Promise<ValidationResult> {
        // Default implementation just returns success
        // Subclasses should override this to perform actual async validation
        const result = new ValidationResult();
        result.Success = true;
        return result;
    }

    /**
     * This method deletes a record from the database. You must call Load() first in order to load the context of the record you are deleting.
     *
     * Debounces multiple calls so that if Delete() is called again while a delete is in progress,
     * the second call will simply receive the same result as the first.
     *
     * @returns Promise<boolean>
     */
    private runDebouncedDelete(work: () => Promise<boolean>): Promise<boolean> {
        let resolveSettled!: () => void;
        const settledPromise = new Promise<void>(resolve => {
            resolveSettled = resolve;
        });
        this._pendingDeleteSettled = settledPromise;
        const run = (async () => {
            try {
                return await work();
            } finally {
                this._pendingDelete$ = null;
                if (this._pendingDeleteSettled === settledPromise) {
                    this._pendingDeleteSettled = null;
                }
                resolveSettled();
            }
        })();
        this._pendingDelete$ = from(run).pipe(shareReplay(1));
        return firstValueFrom(this._pendingDelete$);
    }

    public async Delete(options?: EntityDeleteOptions) : Promise<boolean> {
        // IS-A parent chain deletes bypass the debounce to prevent circular wait with
        // Root.Delete() -> Leaf.Delete() -> Root.Delete(IsParentEntityDelete=true), while
        // still routing multi-node companion delete plans through deleteGraph().
        if (options?.IsParentEntityDelete) {
            if (this.HasCompanions) {
                const plan = this.BuildDeletePlan();
                if (plan.NodeCount > 1) {
                    if (this.TransactionGroup) {
                        throw new Error(
                            `${this.EntityInfo?.Name}: cannot delete related-record collections while enrolled in a ` +
                            `TransactionGroup. Delete the composite record on its own or detach it from the TransactionGroup first.`,
                        );
                    }
                    return this.deleteGraph(plan, options);
                }
            }
            return this._innerDelete(options);
        }

        // If a delete is already in progress, return its promise before composite graph routing.
        if (this._pendingDelete$) {
            return firstValueFrom(this._pendingDelete$);
        }

        // Composite routing: companions that own their children contribute child deletions
        // wrapped in the same debounced delete pipeline as single-row deletes.
        if (this.HasCompanions) {
            const plan = this.BuildDeletePlan();
            if (plan.NodeCount > 1) {
                if (this.TransactionGroup) {
                    throw new Error(
                        `${this.EntityInfo?.Name}: cannot delete related-record collections while enrolled in a ` +
                        `TransactionGroup. Delete the composite record on its own or detach it from the TransactionGroup first.`,
                    );
                }
                return this.runDebouncedDelete(() => this.deleteGraph(plan, options));
            }
        }

        return this.runDebouncedDelete(() => this._innerDelete(options));
    }

    /**
     * Private, internal method to handle deleting a record from the database. This method is called by the public facing Delete() method
     * and is debounced to prevent multiple calls from being executed simultaneously.
     * @param options
     * @returns
     */
    private async _innerDelete(options?: EntityDeleteOptions) : Promise<boolean> {
        const startResultSeq = this._resultHistorySequence;
        const newResult = new BaseEntityResult();
        newResult.StartedAt = new Date();
        const enclosing = this._unitOfWork;
        let part: UnitOfWorkPart | null = null;
        let scope: EntityTransactionScope | null = null;
        let ownRowDeleted = false;
        let databaseWriteFailed = false;

        try {
            const _options: EntityDeleteOptions = options ? options : new EntityDeleteOptions();

            if (!this.ProviderToUse) {
                throw new Error('No provider set');
            }
            else{
                const isNetworkTransport = BaseEntity.getProviderType(this.ProviderToUse) === ProviderType.Network;

                // IS-A orchestration: determine if this delete cascades downward to children
                // or upward to a required-subtype parent, BEFORE opening a transaction scope
                // so bare records with no IS-A cascade do not open a needless transaction.
                const hasParentChain = this._parentEntity != null;
                const willCheckChildren =
                    this.EntityInfo.IsParentType &&
                    !_options.IsParentEntityDelete &&
                    !isNetworkTransport &&
                    (this._childEntity?.IsSaved === true || this.EntityInfo.ChildEntities.length > 0);

                // Check own Delete permission & lifecycle gate BEFORE discovering/cascading children
                this.CheckPermissions(EntityPermissionType.Delete, true); // this will throw an error and exit out if we don't have permission

                if (!_options.ReplayOnly) {
                    const gateError = EntityLifecyclePolicyEngine.Instance.CheckWritePermissionGate(
                        this,
                        'Delete',
                        this.ActiveUser,
                        this.isDatabaseProvider(),
                    );
                    if (gateError) {
                        throw new Error(gateError);
                    }
                }

                const childTargets = willCheckChildren
                    ? await this.resolveLiveISAChildTargets()
                    : [];
                if (childTargets.length > 0 && !this.EntityInfo.CascadeDeletes && !this.isRequiredSubtypeParent()) {
                    const childList = childTargets.map(t => t.name).join(', ');
                    throw new Error(
                        `Cannot delete ${this.EntityInfo.Name} record '${this.PrimaryKey.Values()}': ` +
                        `it is referenced as a ${childList} record. ` +
                        `Delete the ${childList} record first, ` +
                        `or enable CascadeDeletes on the ${this.EntityInfo.Name} entity.`
                    );
                }
                const willCascadeToChildren = childTargets.length > 0;
                const willCascadeToParent =
                    hasParentChain &&
                    !_options.IsChildCascadeDelete &&
                    this.shouldDeleteParentAfterChildDelete();
                const isISAInitiator =
                    (willCascadeToChildren || willCascadeToParent) &&
                    !_options.IsParentEntityDelete &&
                    !_options.IsChildCascadeDelete;

                // Open (or join) a transaction scope for the IS-A chain — see the matching
                // comment in _InnerSave and EntityTransactionScope for why this is provider-
                // arbitrated rather than IS-A-specific.
                scope = await this.beginEntityTransactionScope(isISAInitiator);

                // A chain delete that holds a scope is a unit of work. Each level is deleted inside
                // it and isn't reset when its delete returns: the unit resets the chain once it
                // commits, so a failure that rolls it back leaves every level as it was. Without a
                // scope each delete stands as it runs and resets its record at once, as before.
                if (scope) {
                    part = BaseEntity.beginUnitOfWork(enclosing, BaseEntity.captureChains([this]));
                }
                const unit = part?.unit ?? enclosing;

                // IS-A downward cascade: when deleting a parent directly (not via an upward
                // required-subtype delete), cascade to every live child record first inside the
                // same transaction so FK constraints are satisfied and every child runs its own
                // Delete permissions, subclass hooks, events, and Record Changes (#6805).
                if (willCascadeToChildren) {
                    if (this.hasActiveProvenanceContext()) {
                        this.propagateProvenanceContexts();
                    }
                    const childCascade = await this.cascadeDeleteISAChildren(childTargets, _options, unit);
                    if (!childCascade.Success) {
                        const scopeToRollback = scope;
                        scope = null;
                        await this.rollbackEntityTransactionScope(scopeToRollback);
                        BaseEntity.settleRollback(part);

                        newResult.Success = false;
                        newResult.Type = 'delete';
                        newResult.Message = childCascade.Message;
                        newResult.Errors = childCascade.Errors;
                        newResult.MessageIncludesErrors = childCascade.MessageIncludesErrors;
                        newResult.OriginalValues = this.Fields.map(f => { return {FieldName: f.CodeName, Value: f.OldValue} });
                        newResult.EndedAt = new Date();
                        this.RegisterResultHistoryEntry(newResult);
                        return false;
                    }
                }

                if (!_options.ReplayOnly) {
                    await this.runPreDeleteHooks();
                }

                // Raise delete_started event before the actual delete operation begins
                this.RaiseEvent('delete_started', null);

                const oldVals =  await this.GetDataObject({
                    oldValues: false,
                    omitNullValues: false,
                    omitEmptyStrings: false,
                    excludeFields: null,
                    includeRelatedEntityData: false,
                    relatedEntityList: null
                });

                // Delete OWN row (after downward child cascade, before any upward required-subtype parent delete)
                const deleteTelemetryId = TelemetryManager.Instance.StartEvent(
                    'Custom',
                    'BaseEntity.Delete',
                    {
                        operationName: 'BaseEntity.Delete',
                        EntityName: this.EntityInfo?.Name,
                    },
                    this.ActiveUser?.ID
                );
                let deletedOwnRow = false;
                try {
                    deletedOwnRow = await this.ProviderToUse.Delete(this, _options, this.ActiveUser);
                    TelemetryManager.Instance.EndEvent(deleteTelemetryId, { success: deletedOwnRow });
                } catch (delErr) {
                    TelemetryManager.Instance.EndEvent(deleteTelemetryId, {
                        success: false,
                        error: delErr instanceof Error ? delErr.message : String(delErr),
                    });
                    databaseWriteFailed = BaseEntity.getProviderType(this.ProviderToUse) === ProviderType.Database;
                    throw delErr;
                }
                if (deletedOwnRow) {
                    ownRowDeleted = true;
                    // Over Network/GraphQL transport, the server executed the downward cascade
                    // atomically for any attached child chain; reset linked children in memory.
                    if (isNetworkTransport && this._childEntity && !_options.IsParentEntityDelete) {
                        this.resetChildChainInMemory();
                    }

                    // IS-A upward cascade: when a child is deleted directly (not as part of a
                    // parent's downward cascade), only required-subtype ("Product-style") disjoint
                    // parents are deleted alongside the child. Role-model parents stay intact.
                    if (hasParentChain && !_options.IsChildCascadeDelete) {
                        const shouldDeleteParent = this.shouldDeleteParentAfterChildDelete();

                        if (shouldDeleteParent) {
                            const parentDeleteOptions = new EntityDeleteOptions();
                            parentDeleteOptions.SkipEntityAIActions = _options.SkipEntityAIActions;
                            parentDeleteOptions.SkipEntityActions = _options.SkipEntityActions;
                            parentDeleteOptions.ReplayOnly = _options.ReplayOnly;
                            parentDeleteOptions.SkipRecordChanges = _options.SkipRecordChanges;
                            parentDeleteOptions.IsParentEntityDelete = true;

                            if (this.hasActiveProvenanceContext()) {
                                this.propagateProvenanceContexts();
                            } else if (this._parentEntity.hasActiveProvenanceContext()) {
                                this._parentEntity.propagateProvenanceContexts();
                            }

                            // The parent's delete belongs to this chain's unit of work, so it doesn't
                            // reset the parent when it returns: the unit does, once it commits.
                            const parentResult = await BaseEntity.inUnitOfWork(this._parentEntity, unit,
                                parent => parent.Delete(parentDeleteOptions));
                            if (!parentResult) {
                                const scopeToRollback = scope;
                                scope = null;
                                await this.rollbackEntityTransactionScope(scopeToRollback);
                                BaseEntity.settleRollback(part);

                                const parentLatest = this._parentEntity.LatestResult;
                                const parentErrors = parentLatest?.Errors ?? [];
                                const detail =
                                    parentLatest?.Message ||
                                    parentErrors.map(e => e?.Message ?? String(e)).filter(Boolean).join('; ') ||
                                    'no error detail was reported by the parent';
                                newResult.Success = false;
                                newResult.Type = 'delete';
                                newResult.Message =
                                    `Failed to delete parent entity '${this._parentEntity.EntityInfo?.Name}': ${detail}`;
                                newResult.Errors = parentErrors;
                                newResult.MessageIncludesErrors = !parentLatest?.Message && parentErrors.length > 0;
                                newResult.OriginalValues = this.Fields.map(f => { return {FieldName: f.CodeName, Value: f.OldValue} });
                                newResult.EndedAt = new Date();
                                this.RegisterResultHistoryEntry(newResult);

                                return false;
                            }
                        } else {
                            // Role-model child deleted while parent remains live: detach both sides
                            // so resetting this deleted child via NewRecord() does not wipe out the live parent.
                            if (this._parentEntity._childEntity === this) {
                                this._parentEntity._childEntity = null;
                            }
                            this._parentEntity = null;
                        }
                    }

                    const scopeToCommit = scope;
                    scope = null;
                    await this.commitEntityTransactionScope(scopeToCommit);
                    this._lifecycleEpoch++;

                    if (!this.TransactionGroup) {
                        if (unit) {
                            unit.DeferredDeleteEvents.push({ record: this, oldValues: oldVals });
                            unit.DeletedRecords.push(this);
                            await BaseEntity.settleCommit(part);
                        }
                        else {
                            this.RaiseEvent('delete', {OldValues: oldVals});
                            this.NewRecord();
                        }
                    }
                    else {
                        // part of a transaction, wait for the transaction to submit successfully and then
                        // raise the event
                        const enclosingUnit = unit;
                        const latestQueuedDeleteItem = this.TransactionGroup
                            .GetPendingItemsForEntity(this)
                            .filter((t) => t.OperationType === 'Delete')
                            .at(-1);
                        const deleteNotifSub = this.TransactionGroup.TransactionNotifications$.subscribe(({ success, results, error }) => {
                            if (success) {
                                // Unsubscribe only upon terminal commit so Submit(true) retries still finalize (R10-H5).
                                deleteNotifSub.unsubscribe();
                                // Only finalize if this entity's Delete actually executed (not cancelled/pruned — R9-M1).
                                if (results) {
                                    const matchedDelete = latestQueuedDeleteItem
                                        ? results.some((r) => r.Transaction === latestQueuedDeleteItem)
                                        : results.some((r) => r.Transaction.BaseEntity === this && r.Transaction.OperationType === 'Delete');
                                    if (!matchedDelete) {
                                        return;
                                    }
                                }
                                if (enclosingUnit) {
                                    enclosingUnit.DeferredDeleteEvents.push({ record: this, oldValues: oldVals });
                                    enclosingUnit.DeletedRecords.push(this);
                                } else {
                                    this.RaiseEvent('delete', {OldValues: oldVals});
                                    this.NewRecord();
                                }
                            }
                            else {
                                // Transaction group failed / rolled back. RECORD the failure instead of
                                // letting this async handler throw — exactly like the Save() subscriber above.
                                // `error` may be UNDEFINED: the GraphQL-client transaction group signals
                                // failure by RETURNING failed result items (no thrown error), so the old
                                // `error.Errors` was a TypeError, which rxjs re-throws on a fresh tick as an
                                // uncaughtException that exits the host process. Treat `error` as
                                // possibly-absent, and guard on startResultSeq so a provider that already
                                // recorded the failure (real providers do, before the notification fires)
                                // isn't double-recorded.
                                if (startResultSeq === this._resultHistorySequence) {
                                    newResult.Success = false;
                                    newResult.Type = 'delete';
                                    newResult.Message = error?.message ?? (error != null ? String(error) : 'Transaction group failed');
                                    newResult.Errors = error?.Errors || [];
                                    newResult.OriginalValues = this.Fields.map(f => { return {FieldName: f.CodeName, Value: f.OldValue} });
                                    newResult.EndedAt = new Date();
                                    this.RegisterResultHistoryEntry(newResult);
                                }
                            }
                        });
                        if (latestQueuedDeleteItem) {
                            // Unsubscribe immediately if this queued Delete is later cancelled/pruned (R9-M1).
                            latestQueuedDeleteItem.AddCancelHook(() => deleteNotifSub.unsubscribe());
                        }
                    }
                    return true;
                }
                else {
                    const scopeToRollback = scope;
                    scope = null;
                    await this.rollbackEntityTransactionScope(scopeToRollback);
                    BaseEntity.settleRollback(part);
                    return false;
                }
            }
        }
        catch (e) {
            const scopeToRollback = scope;
            scope = null;
            await this.rollbackEntityTransactionScope(scopeToRollback);
            BaseEntity.settleRollback(part);

            // Record the failure when nothing else did. Once this record's own row was deleted, its
            // history holds the provider's entry for that delete, which doesn't report this failure
            // (a failed commit, most often), so the failure is recorded then too.
            if (ownRowDeleted || startResultSeq === this._resultHistorySequence) {
                newResult.Success = false;
                newResult.Type = 'delete'
                if (databaseWriteFailed) {
                    this.applyDatabaseWriteFailure(newResult, e, 'delete');
                } else {
                    newResult.Message = e.message || null;
                    newResult.Errors = e.Errors || [];
                }
                newResult.OriginalValues = this.Fields.map(f => { return {FieldName: f.CodeName, Value: f.OldValue} });
                newResult.EndedAt = new Date();
                this.RegisterResultHistoryEntry(newResult);
            }
            return false;
        }
    }

    /** Handle a database provider that throws before registering its own result. */
    private applyDatabaseWriteFailure(result: BaseEntityResult, error: Error, operation: 'save' | 'delete'): void {
        const provider = this.ProviderToUse;
        ApplyCallerSafeWriteFailure(result, error, {
            EntityInfo: this.EntityInfo, User: this.ActiveUser, Operation: operation,
            Entities: BaseEntity.isMetadataProvider(provider) ? provider.Entities : [this.EntityInfo],
        });
    }

    /** Narrows an entity data provider to one that exposes `GetEntityObject`. */
    private static isEntityObjectFactory(
        provider: IEntityDataProvider | null | undefined
    ): provider is IEntityDataProvider & Pick<IMetadataProvider, 'GetEntityObject'> {
        return provider != null && 'GetEntityObject' in provider && typeof provider.GetEntityObject === 'function';
    }

    /** Narrows an entity data provider to an `IMetadataProvider` when metadata properties are present. */
    private static isMetadataProvider(
        provider: IEntityDataProvider | null | undefined
    ): provider is IEntityDataProvider & IMetadataProvider {
        return provider != null && 'Entities' in provider && Array.isArray(provider.Entities);
    }

    /** Reads `ProviderType` from a provider without double-casting through `unknown`. */
    private static getProviderType(provider: IEntityDataProvider | null | undefined): ProviderType | undefined {
        if (provider != null && 'ProviderType' in provider) {
            if (provider.ProviderType === ProviderType.Database || provider.ProviderType === ProviderType.Network) {
                return provider.ProviderType;
            }
        }
        return undefined;
    }

    /**
     * Checks if this entity has any live child records in IS-A child entity views.
     * @returns Object with HasChildren flag and the name of the first child entity found
     */
    protected async CheckForChildRecords(): Promise<{ HasChildren: boolean; ChildEntityName: string }> {
        const discovered = await this.discoverLiveISAChildNames({ single: true });
        if (discovered.names.length > 0) {
            return { HasChildren: true, ChildEntityName: discovered.names[0] };
        }
        if (discovered.accessDenied) {
            return { HasChildren: true, ChildEntityName: '' };
        }
        return { HasChildren: false, ChildEntityName: '' };
    }

    /**
     * Unified IS-A live child discovery shared by {@link CheckForChildRecords} (single-match)
     * and {@link resolveLiveISAChildTargets} (all-match, supporting overlapping parents).
     */
    private async discoverLiveISAChildNames(options?: {
        single?: boolean;
        contextUser?: UserInfo;
    }): Promise<{ names: string[]; accessDenied: boolean }> {
        const childEntities = this.EntityInfo.ChildEntities;
        if (childEntities.length === 0) {
            return { names: [], accessDenied: false };
        }

        const pkValue = this.PrimaryKey.Values();
        if (!pkValue) {
            return { names: [], accessDenied: false };
        }

        const single = options?.single === true;
        const discoveryUser = options?.contextUser ?? this._contextCurrentUser;
        const entityProvider = this.ProviderToUse;

        // Tier 1: Single UNION ALL SQL query on DatabaseProviderBase (or GraphQL ISAEntityResolver).
        if (single && typeof entityProvider?.FindISAChildEntity === 'function') {
            const found = await entityProvider.FindISAChildEntity(
                this.EntityInfo,
                String(pkValue),
                discoveryUser
            );
            if (found?.ChildAccessDenied) {
                return { names: [], accessDenied: true };
            }
            return { names: found?.ChildEntityName ? [found.ChildEntityName] : [], accessDenied: false };
        }

        if (typeof entityProvider?.FindISAChildEntities === 'function') {
            const matches = await entityProvider.FindISAChildEntities(
                this.EntityInfo,
                String(pkValue),
                discoveryUser
            );
            const accessDenied = matches.some(m => m.ChildAccessDenied === true);
            const names = matches.map(m => m.ChildEntityName).filter(Boolean);
            return { names: single ? names.slice(0, 1) : names, accessDenied };
        }

        if (typeof entityProvider?.FindISAChildEntity === 'function') {
            const found = await entityProvider.FindISAChildEntity(
                this.EntityInfo,
                String(pkValue),
                discoveryUser
            );
            if (found?.ChildAccessDenied) {
                return { names: [], accessDenied: true };
            }
            return { names: found?.ChildEntityName ? [found.ChildEntityName] : [], accessDenied: false };
        }

        // Tier 2: Batched RunViews / sequential RunView fallback (test mocks / providers without FindISAChild*).
        const rvProvider = this.RunViewProviderToUse;
        if (!rvProvider) {
            return { names: [], accessDenied: false };
        }
        const rv = new RunView(rvProvider);
        const validChildren = childEntities.filter(c => c.FirstPrimaryKey != null); // first-pk-ok: IS-A children share the parent's single key
        if (validChildren.length === 0) {
            return { names: [], accessDenied: false };
        }

        const foundNames: string[] = [];
        if (typeof rvProvider.RunViews === 'function') {
            const viewParams: RunViewParams[] = validChildren.map(childEntity => {
                const pkField = childEntity.FirstPrimaryKey; // first-pk-ok: IS-A children share the parent's single key
                return {
                    EntityName: childEntity.Name,
                    ExtraFilter: `${pkField.Name} = '${EscapeSQLString(String(pkValue))}'`,
                    ResultType: 'simple',
                    Fields: [pkField.Name],
                    MaxRows: 1,
                };
            });
            const results = await rv.RunViews(viewParams, discoveryUser);
            for (let i = 0; i < validChildren.length; i++) {
                if (results[i]?.Success && results[i].Results && results[i].Results.length > 0) {
                    foundNames.push(validChildren[i].Name);
                    if (single) {
                        return { names: foundNames, accessDenied: false };
                    }
                }
            }
            return { names: foundNames, accessDenied: false };
        }

        for (const childEntity of validChildren) {
            const pkField = childEntity.FirstPrimaryKey; // first-pk-ok: IS-A children share the parent's single key
            const result = await rv.RunView({
                EntityName: childEntity.Name,
                ExtraFilter: `${pkField.Name} = '${EscapeSQLString(String(pkValue))}'`,
                ResultType: 'simple',
                Fields: [pkField.Name],
                MaxRows: 1,
                SkipTotalRowCount: true,
            }, discoveryUser);
            if (result?.Success && result.Results && result.Results.length > 0) {
                foundNames.push(childEntity.Name);
                if (single) {
                    return { names: foundNames, accessDenied: false };
                }
            }
        }
        return { names: foundNames, accessDenied: false };
    }

    /**
     * Resolves the System user (when available on a non-Network provider) so delete/cascade
     * child discovery finds every live child row even when native RLS or row-level filters hide
     * a child from the deleting user. Each discovered child is then loaded and deleted as the
     * deleting user so unreadable/undeletable children fail and roll back rather than skipping.
     */
    private async resolveUnfilteredDiscoveryUser(): Promise<UserInfo | undefined> {
        if (
            BaseEntity.getProviderType(this.ProviderToUse) !== ProviderType.Network &&
            BaseEntity.isMetadataProvider(this.ProviderToUse)
        ) {
            const systemUser = await WellKnownUserSource.Instance.GetSystemUser(this.ProviderToUse);
            if (systemUser) {
                return systemUser;
            }
        }
        return this._contextCurrentUser;
    }

    /**
     * Resolves all live (saved) IS-A child targets to cascade-delete for this parent record.
     * Unsaved prospective children (`IsSaved === false`) are ignored so they neither block
     * deletes nor mask persisted children in the database.
     */
    private async resolveLiveISAChildTargets(): Promise<Array<{ name: string; instance: BaseEntity | null }>> {
        const targets: Array<{ name: string; instance: BaseEntity | null }> = [];
        const seenNames = new Set<string>();

        const savedChild = this._childEntity?.IsSaved ? this._childEntity : null;
        if (savedChild) {
            const name = savedChild.EntityInfo.Name;
            seenNames.add(name.toLowerCase());
            targets.push({ name, instance: savedChild });
        }

        // For overlapping parents (multiple concurrent subtypes) or when no saved child is
        // linked in memory yet, discover all live children across child base views without
        // caller RLS hiding unreadable children from the cascade.
        if (this.EntityInfo.AllowMultipleSubtypes || !savedChild) {
            const discoveryUser = await this.resolveUnfilteredDiscoveryUser();
            const runDiscovery = () => this.discoverLiveISAChildNames({ contextUser: discoveryUser });
            const discovered = discoveryUser && discoveryUser !== this._contextCurrentUser
                ? await RLSSessionContext.Instance.RunWithUser(discoveryUser, runDiscovery)
                : await runDiscovery();

            for (const name of discovered.names) {
                const key = name.toLowerCase();
                if (!seenNames.has(key)) {
                    seenNames.add(key);
                    targets.push({ name, instance: null });
                }
            }
        }

        return targets;
    }

    /**
     * Cascades a parent delete downward to every live IS-A child record in the same
     * transaction and unit of work. Each child executes its own `Delete()` with full
     * entity permission checks, subclass overrides, lifecycle hooks, events, and Record Changes.
     */
    private async cascadeDeleteISAChildren(
        targets: Array<{ name: string; instance: BaseEntity | null }>,
        parentOptions: EntityDeleteOptions,
        unit: UnitOfWork | null
    ): Promise<{ Success: boolean; Message: string; Errors: ValidationErrorInfo[]; MessageIncludesErrors: boolean }> {
        if (targets.length === 0) {
            return { Success: true, Message: '', Errors: [], MessageIncludesErrors: false };
        }

        const provider = this.ProviderToUse;
        for (const target of targets) {
            let child = target.instance;
            if (!child) {
                if (!BaseEntity.isEntityObjectFactory(provider)) {
                    return {
                        Success: false,
                        Message: `Cannot cascade delete ${target.name} child of ${this.EntityInfo.Name}: provider does not support GetEntityObject.`,
                        Errors: [],
                        MessageIncludesErrors: false,
                    };
                }
                child = await provider.GetEntityObject<BaseEntity>(
                    target.name,
                    this._contextCurrentUser
                );
                if (!child) {
                    return {
                        Success: false,
                        Message: `Cannot cascade delete ${target.name} child of ${this.EntityInfo.Name}: failed to instantiate child entity.`,
                        Errors: [],
                        MessageIncludesErrors: false,
                    };
                }
                let loaded = false;
                let loadErrorMsg: string | null = null;
                try {
                    loaded = await child.InnerLoad(this.PrimaryKey);
                } catch (loadErr) {
                    loaded = false;
                    loadErrorMsg = loadErr instanceof Error ? loadErr.message : String(loadErr);
                }
                if (
                    loaded &&
                    IsPostRunViewProtectedEntity(child.EntityInfo.Name) &&
                    !WellKnownUserSource.Instance.IsSystemUser(this._contextCurrentUser)
                ) {
                    const row = await child.GetDataObject();
                    const rowObj: Record<string, unknown> = row && typeof row === 'object' ? { ...row } : {};
                    const mdProvider = BaseEntity.isMetadataProvider(provider) ? provider : undefined;
                    const passesReadHooks = await RecordPassesReadHooks(
                        child.EntityInfo.Name,
                        rowObj,
                        this._contextCurrentUser,
                        mdProvider
                    );
                    if (!passesReadHooks) {
                        loaded = false;
                    }
                }
                if (!loaded) {
                    const loadDetail =
                        loadErrorMsg ||
                        child.LatestResult?.Message ||
                        child.LatestResult?.Errors?.map(e => e?.Message ?? String(e)).filter(Boolean).join('; ') ||
                        'missing read permission, row-level security restriction, or record could not be loaded';
                    return {
                        Success: false,
                        Message: `Cannot cascade delete ${target.name} child of ${this.EntityInfo.Name}: failed to load child record '${this.PrimaryKey.Values()}' (${loadDetail}).`,
                        Errors: child.LatestResult?.Errors ?? [],
                        MessageIncludesErrors: false,
                    };
                }
            }

            if (this.TransactionGroup && !child.TransactionGroup) {
                child.TransactionGroup = this.TransactionGroup;
            }

            const childDeleteOptions = new EntityDeleteOptions();
            childDeleteOptions.SkipEntityAIActions = parentOptions.SkipEntityAIActions;
            childDeleteOptions.SkipEntityActions = parentOptions.SkipEntityActions;
            childDeleteOptions.ReplayOnly = parentOptions.ReplayOnly;
            childDeleteOptions.SkipRecordChanges = parentOptions.SkipRecordChanges;
            childDeleteOptions.IsChildCascadeDelete = true;

            const deleted = await BaseEntity.inUnitOfWork(child, unit, c => c.Delete(childDeleteOptions));
            if (!deleted) {
                const childLatest = child.LatestResult;
                const childErrors = childLatest?.Errors ?? [];
                const detail =
                    childLatest?.Message ||
                    childErrors.map(e => e?.Message ?? String(e)).filter(Boolean).join('; ') ||
                    'no error detail was reported by the child';
                return {
                    Success: false,
                    Message: `Failed to cascade delete child entity '${child.EntityInfo?.Name ?? target.name}': ${detail}`,
                    Errors: childErrors,
                    MessageIncludesErrors: !childLatest?.Message && childErrors.length > 0,
                };
            }
        }

        return { Success: true, Message: '', Errors: [], MessageIncludesErrors: false };
    }

    /**
     * Resets an attached child chain in memory after a Network/GraphQL parent delete
     * completes the downward cascade atomically on the server.
     */
    private resetChildChainInMemory(): void {
        const children: BaseEntity[] = [];
        let cursor = this._childEntity;
        while (cursor) {
            children.push(cursor);
            cursor = cursor._childEntity;
        }
        for (let i = children.length - 1; i >= 0; i--) {
            children[i].NewRecord();
        }
        this._childEntity = null;
    }

    /**
     * Cascade-deletes an IS-A child record when called directly by subclasses.
     * Delegates to {@link cascadeDeleteISAChildren} so load, permission checks, and
     * downward `IsChildCascadeDelete` orchestration live in one place.
     */
    protected async CascadeDeleteChildRecord(
        childCheck: { HasChildren: boolean; ChildEntityName: string },
        parentOptions: EntityDeleteOptions
    ): Promise<boolean> {
        if (!childCheck.HasChildren || !childCheck.ChildEntityName) {
            return false;
        }
        const result = await this.cascadeDeleteISAChildren(
            [{ name: childCheck.ChildEntityName, instance: null }],
            parentOptions,
            this._unitOfWork
        );
        return result.Success;
    }

    /**
     * Resolves the leaf (most-derived) entity type for a given parent entity record.
     * Walks down the IS-A child hierarchy to find which child type a record belongs to.
     * Returns the child entity name, or the parent's own name if no children exist.
     * Useful for polymorphic operations where you have a parent record and need
     * to know its actual leaf type.
     *
     * @param entityName The parent entity name
     * @param primaryKey The primary key to look up
     * @param contextUser Optional context user for server-side operations
     * @returns The leaf entity name and whether it was resolved to a child type
     */
    public static async ResolveLeafEntity(
        entityName: string,
        primaryKey: CompositeKey,
        contextUser?: UserInfo,
        provider?: IMetadataProvider
    ): Promise<{ LeafEntityName: string; IsLeaf: boolean }> {
        // Resolve metadata via the caller-supplied provider so multi-provider client setups
        // walk the entity hierarchy of the right server. Fall back to the global default.
        const md = provider ?? Metadata.Provider;
        const entityInfo = md?.EntityByName(entityName);
        if (!entityInfo) {
            return { LeafEntityName: entityName, IsLeaf: true };
        }

        return BaseEntity.resolveLeafEntityRecursive(entityInfo, primaryKey, contextUser, md);
    }

    /**
     * Internal recursive helper for leaf entity resolution.
     * Walks down the child hierarchy until no more children are found.
     */
    private static async resolveLeafEntityRecursive(
        entityInfo: EntityInfo,
        primaryKey: CompositeKey,
        contextUser?: UserInfo,
        provider?: IMetadataProvider
    ): Promise<{ LeafEntityName: string; IsLeaf: boolean }> {
        const childEntities = entityInfo.ChildEntities;
        if (childEntities.length === 0) {
            return { LeafEntityName: entityInfo.Name, IsLeaf: true };
        }

        const pkValue = primaryKey.Values();
        const candidateEntityProvider = (provider ?? BaseEntity.Provider) as Partial<IEntityDataProvider> | null;
        if (typeof candidateEntityProvider?.FindISAChildEntity === 'function') {
            const found = await candidateEntityProvider.FindISAChildEntity(entityInfo, String(pkValue), contextUser);
            if (found?.ChildEntityName) {
                const matchedChild = childEntities.find(c => sameEntityName(c.Name, found.ChildEntityName));
                if (matchedChild) {
                    return BaseEntity.resolveLeafEntityRecursive(matchedChild, primaryKey, contextUser, provider);
                }
            }
            return { LeafEntityName: entityInfo.Name, IsLeaf: true };
        }

        const rvProvider = (provider ?? BaseEntity.Provider) as Partial<IRunViewProvider> | null;
        const rv = new RunView(rvProvider as IRunViewProvider | null);
        const validChildren = childEntities.filter(c => c.FirstPrimaryKey != null); // first-pk-ok: IS-A children share the parent's single key

        if (rvProvider && typeof rvProvider.RunViews === 'function' && validChildren.length > 0) {
            const viewParams: RunViewParams[] = validChildren.map(child => {
                const childPK = child.FirstPrimaryKey; // first-pk-ok: IS-A children share the parent's single key
                return {
                    EntityName: child.Name,
                    ExtraFilter: `${childPK.Name} = '${EscapeSQLString(String(pkValue))}'`,
                    ResultType: 'simple',
                    Fields: [childPK.Name],
                    MaxRows: 1,
                };
            });
            const results = await rv.RunViews(viewParams, contextUser);
            for (let i = 0; i < validChildren.length; i++) {
                const result = results[i];
                if (result?.Success && result.Results?.length > 0) {
                    return BaseEntity.resolveLeafEntityRecursive(validChildren[i], primaryKey, contextUser, provider);
                }
            }
            return { LeafEntityName: entityInfo.Name, IsLeaf: true };
        }

        for (const child of validChildren) {
            const childPK = child.FirstPrimaryKey; // first-pk-ok: IS-A children share the parent's single key
            const result = await rv.RunView({
                EntityName: child.Name,
                ExtraFilter: `${childPK.Name} = '${EscapeSQLString(String(pkValue))}'`,
                ResultType: 'simple',
                Fields: [childPK.Name],
                MaxRows: 1,
                SkipTotalRowCount: true
            }, contextUser);

            if (result?.Success && result.Results?.length > 0) {
                // Found a child — recurse to see if there's an even more specific leaf
                return BaseEntity.resolveLeafEntityRecursive(child, primaryKey, contextUser, provider);
            }
        }

        // No child found — this entity IS the leaf
        return { LeafEntityName: entityInfo.Name, IsLeaf: true };
    }

    /**
     * Enforces disjoint subtype constraint during IS-A child entity creation.
     * A parent record can only be ONE child type at a time. Checks all sibling
     * child types (excluding self) for records with the same PK value.
     * Throws if a sibling child record is found.
     *
     * Only called when the parent entity has `AllowMultipleSubtypes = false` (default).
     * When `AllowMultipleSubtypes = true`, this check is skipped entirely, allowing
     * overlapping subtypes (e.g., a Person can be both a Member and a Volunteer).
     *
     * Only runs on Database providers — client-side (Network/GraphQL) skips this
     * because the server-side save will perform the check authoritatively.
     */
    protected async EnforceDisjointSubtype(): Promise<void> {
        // Skip on client-side providers — the server will enforce this during its save
        if (BaseEntity.getProviderType(this.ProviderToUse) !== ProviderType.Database) return;

        const parentEntityInfo = this.EntityInfo.ParentEntityInfo;
        if (!parentEntityInfo) return;

        const siblingChildEntities = parentEntityInfo.ChildEntities.filter(
            e => !UUIDsEqual(e.ID, this.EntityInfo.ID)
        );
        if (siblingChildEntities.length === 0) return;

        const pkValue = this.PrimaryKey.Values();
        if (!pkValue) return;

        // Tier 1: Probe live child base views via FindISAChildEntities (with FindISAChildEntity fallback).
        // One subtype means one *live* subtype; restore-time conflict checks run in PR 2 (#6805).
        const entityProvider = this.ProviderToUse;
        if (typeof entityProvider?.FindISAChildEntities === 'function') {
            const matches = await entityProvider.FindISAChildEntities(
                parentEntityInfo,
                String(pkValue),
                this._contextCurrentUser
            );
            const conflicting = matches.find(
                m => m?.ChildEntityName && !sameEntityName(m.ChildEntityName, this.EntityInfo.Name)
            );
            if (conflicting) {
                throw new Error(
                    `Cannot create ${this.EntityInfo.Name} record: ID '${pkValue}' already exists as ${conflicting.ChildEntityName}. ` +
                    `A ${parentEntityInfo.Name} record can only be one child type at a time.`
                );
            }
            return;
        }
        if (typeof entityProvider?.FindISAChildEntity === 'function') {
            const existingChild = await entityProvider.FindISAChildEntity(
                parentEntityInfo,
                String(pkValue),
                this._contextCurrentUser
            );
            if (existingChild?.ChildEntityName && !sameEntityName(existingChild.ChildEntityName, this.EntityInfo.Name)) {
                throw new Error(
                    `Cannot create ${this.EntityInfo.Name} record: ID '${pkValue}' already exists as ${existingChild.ChildEntityName}. ` +
                    `A ${parentEntityInfo.Name} record can only be one child type at a time.`
                );
            }
            return;
        }

        // Tier 2 fallback: Build all sibling queries and execute them in a single batch on
        // this instance's provider so an uncommitted sibling on the same
        // graph connection is visible (host RunView would miss it).
        const rv = new RunView(this.RunViewProviderToUse);
        // first-pk-ok: IS-A siblings share the parent's single key
        const validSiblings = siblingChildEntities.filter(s => s.FirstPrimaryKey); // first-pk-ok: IS-A siblings share the parent's single key
        if (validSiblings.length === 0) return;

        const viewParams = validSiblings.map(sibling => ({
            EntityName: sibling.Name,
            ExtraFilter: `${sibling.FirstPrimaryKey.Name} = '${EscapeSQLString(String(pkValue))}'`, // first-pk-ok: IS-A shared key
            ResultType: 'simple' as const,
            Fields: [sibling.FirstPrimaryKey.Name], // first-pk-ok: IS-A shared key
            MaxRows: 1,
            SkipTotalRowCount: true
        }));

        const results = await rv.RunViews(viewParams, this._contextCurrentUser);
        if (!Array.isArray(results) || results.length !== validSiblings.length) {
            throw new Error(
                `Cannot verify disjoint subtype uniqueness for ${this.EntityInfo.Name} record '${pkValue}': ` +
                `sibling subtype check returned an incomplete response.`
            );
        }
        for (let i = 0; i < results.length; i++) {
            const result = results[i];
            const sibling = validSiblings[i];
            if (!result?.Success) {
                throw new Error(
                    `Cannot verify disjoint subtype uniqueness for ${this.EntityInfo.Name} record '${pkValue}': ` +
                    `check for sibling subtype ${sibling.Name} did not succeed${result?.ErrorMessage ? ` (${result.ErrorMessage})` : ''}.`
                );
            }
            if (result.Results && result.Results.length > 0) {
                throw new Error(
                    `Cannot create ${this.EntityInfo.Name} record: ID '${pkValue}' already exists as ${sibling.Name}. ` +
                    `A ${parentEntityInfo.Name} record can only be one child type at a time.`
                );
            }
        }
    }

    /**
     * Called before an Action is executed by the AI Engine
     * This is intended to be overriden by subclass as needed, these methods called at the right time by the execution context
     */
    public async BeforeEntityAIAction(params: BaseEntityAIActionParams): Promise<boolean> {
        return true; // default implementation does nothing

    }
    /**
     * Called after an Action is executed by the AI Engine
     */
    public async AfterEntityAIAction(params: BaseEntityAIActionParams): Promise<boolean> {
        return true;// default implementation does nothing
    }

    private static _globalProviderKey: string = 'MJ_BaseEntityProvider';
    /**
     * Static property to get/set the IEntityDataProvider that is used by all BaseEntity objects. This is a global setting that is used by all BaseEntity objects. It can be overriden for a given BaseEntity object instance by passing in a provider to the 
     * constructor of the BaseEntity object. Typically, a provider will pass itself into BaseEntity objects it creates to create a tight coupling between the provider and the BaseEntity objects it creates. This allows multiple concurrent
     * connections to exist in the same process space without interfering with each other.
     */
    public static get Provider(): IEntityDataProvider {
        const g = MJGlobal.Instance.GetGlobalObjectStore();
        if (g)
            return g[BaseEntity._globalProviderKey];
        else
            throw new Error('No global object store, so we cant get the static provider');
    }
    public static set Provider(value: IEntityDataProvider) {
        const g = MJGlobal.Instance.GetGlobalObjectStore();
        if (g)
            g[BaseEntity._globalProviderKey] = value;
        else
            throw new Error('No global object store, so we cant set the static provider');
    }

    /**
     * Returns a list of changes made to this record, over time. Only works if TrackRecordChanges bit set to 1 on the entity you're working with.
     */
    public get RecordChanges(): Promise<RecordChange[]> {
        if (this.IsSaved){
            return BaseEntity.GetRecordChanges(this.EntityInfo.Name, this.PrimaryKey, this.ProviderToUse);
        }
        else{
            throw new Error('Cannot get record changes for a record that has not been saved yet');
        }
    }

    /**
     * Utility method to return the Name of the record (the value of the column that comes back from EntityInfo.NameField) from the current object. This avoids needing a network round trip to get
     * the record name whenever we have the object already loaded in memory.
     * @returns 
     */
    public GetRecordName(): any {
        const f = this.EntityInfo.NameField;
        if (!f) {
            return null;
        }
        // Field security: the name field is an ordinary field and can be denied like any other.
        // `Get()` THROWS for a denied field, and this method runs AUTOMATICALLY after every
        // Load / LoadFromData / Save via CacheRecordName — so an unguarded read here does not
        // hide a name, it makes the record fail to load at all, with a message about the name
        // field that reads like the record itself is broken.
        //
        // Returning null is the same answer callers already handle for "this entity has no name
        // field", and every one of them degrades to the primary key.
        if (!this.IsFieldReadableByActiveUser(f.Name)) {
            return null;
        }
        return this.Get(f.Name);
    }


    /**
     * Static Utility method to get RecordChanges for a given entityName/KeyValuePair combination
     * @param entityName 
     * @returns 
     */
    public static async GetRecordChanges(entityName: string, primaryKey: CompositeKey, provider: IEntityDataProvider | null = null): Promise<RecordChange[]> {
        const providerToUse = provider || BaseEntity.Provider;
        if (!providerToUse) {    
            throw new Error('No provider set or passed in');
        }
        else{
            const results = await providerToUse.GetRecordChanges(entityName, primaryKey);
            if (results) {
                const changes: RecordChange[] = [];
                for (let result of results)
                    changes.push(new RecordChange(result));

                return changes;
            }
            else
                return [];
        }
    }

    /**
     * Strongly-typed wrapper for the {@link SetMany} method.
     * @oaram data - the data to set on the entity object
     * @param schema - the zod schema to validate the data against
     */
    public From<K extends z.AnyZodObject>(data: unknown, schema?: z.infer<K>): boolean {
        this._lifecycleEpoch++;
        this.init();
        this.discardJSONFieldObjects();
        this._everSaved = false;
        let payload: unknown = data;
        if (schema) {
            const parseResult = schema.safeParse(data);
            if (!parseResult.success) {
                LogError(parseResult.error.flatten());
                return false;
            }
            payload = parseResult.data;
        }
        const narrowed = payload && typeof payload === 'object' && !Array.isArray(payload)
            ? this.narrowHydrationSource(payload as Record<string, unknown>)
            : payload;
        this.SetMany(narrowed, false, false, true);
        if (narrowed && typeof narrowed === 'object' && !Array.isArray(narrowed)) {
            this.markFieldsOmittedBySourceAsNotLoaded(narrowed as Record<string, unknown>);
        }
        return true;
    }

    /**
     * Strongly-typed wrapper for the {@link GetAll} method
     * @param schema - the zod schema to validate the data against
     */
    public To<K extends z.AnyZodObject>(schema?: K): z.infer<K> | null {
        if(schema){
            const data = this.GetAll();
            const parseResult = schema.safeParse(data);
            if(parseResult.success){
                parseResult.data as K;
            }
            else{
                LogError(parseResult.error.flatten());
                return null;
            }
        }

        return this.GetAll() as unknown as K;
    }




    /**
     * Generates vector embeddings for multiple text fields by their field names.
     * Processes fields in parallel for better performance.
     * @param fields - Array of field configurations specifying source text field, target vector field, model ID field
     *   and, optionally, the binary companion of the vector field (see {@link GenerateEmbedding})
     * @returns Promise that resolves to true if all embeddings were generated successfully, false if any failed
     */
    protected async GenerateEmbeddingsByFieldName(fields: Array<{fieldName: string, vectorFieldName: string, modelFieldName: string, binaryVectorFieldName?: string}>): Promise<boolean> {
        const promises = [];
        for (const {fieldName, vectorFieldName, modelFieldName, binaryVectorFieldName} of fields) {
            promises.push(this.GenerateEmbeddingByFieldName(fieldName, vectorFieldName, modelFieldName, binaryVectorFieldName));
        }
        const results = await Promise.all(promises);
        return results.every(result => result === true);
    }

    /**
     * Generates a vector embedding for a single text field identified by field name.
     * Retrieves the field objects and delegates to GenerateEmbedding method.
     * @param fieldName - Name of the text field to generate embedding from
     * @param vectorFieldName - Name of the field to store the vector embedding (JSON)
     * @param modelFieldName - Name of the field to store the model ID used for embedding
     * @param binaryVectorFieldName - Optional name of the binary (varbinary/bytea) companion of `vectorFieldName`,
     *   which receives the same vector as little-endian float32 bytes. Omit for entities without one.
     * @returns Promise that resolves to true if embedding was generated successfully, false otherwise
     * @throws Error when a named field does not exist on the entity
     */
    protected async GenerateEmbeddingByFieldName(fieldName: string, vectorFieldName: string, modelFieldName: string, binaryVectorFieldName?: string): Promise<boolean> {
        const field = this.GetFieldByName(fieldName);
        const vectorField = this.GetFieldByName(vectorFieldName);
        const modelField = this.GetFieldByName(modelFieldName);
        if (!field)
            throw new Error(`Field not found: ${fieldName}`);
        if (!vectorField)
            throw new Error(`Vector field not found: ${vectorFieldName}`);
        if (modelFieldName?.trim().length > 0 && !modelField)
            throw new Error(`Model field not found: ${modelFieldName}`);
        let binaryVectorField: EntityField | undefined;
        if (binaryVectorFieldName?.trim().length) {
            binaryVectorField = this.GetFieldByName(binaryVectorFieldName);
            if (!binaryVectorField)
                throw new Error(`Binary vector field not found: ${binaryVectorFieldName}`);
        }

        return await this.GenerateEmbedding(field, vectorField, modelField, binaryVectorField);
    }

    /**
     * Generates vector embeddings for multiple text fields using EntityField objects.
     * Processes fields in parallel for better performance.
     * @param fields - Array of field configurations with EntityField objects for source, vector, model and
     *   (optionally) binary vector fields
     * @returns Promise that resolves to true if all embeddings were generated successfully, false if any failed
     */
    protected async GenerateEmbeddings(fields: Array<{field: EntityField, vectorField: EntityField, modelField: EntityField, binaryVectorField?: EntityField}>): Promise<boolean> {
        const promises = [];
        for (const {field, vectorField, modelField, binaryVectorField} of fields) {
            promises.push(this.GenerateEmbedding(field, vectorField, modelField, binaryVectorField));
        }
        const results = await Promise.all(promises);
        return results.every(result => result === true);
    }

    /**
     * Generates a vector embedding for a single text field using AI engine.
     * Only generates embeddings for new records, when the source field has changed, or when
     * {@link IsEmbeddingStale} reports the stored vector came from another model.
     * Stores the vector embedding, the model ID used to generate it and, when the entity has one, the
     * vector's binary companion.
     *
     * **Two persisted forms.** The JSON field holds the vector as a JSON number array. The optional
     * binary field (`varbinary(MAX)` / `bytea`) holds the same vector as little-endian float32 bytes —
     * set here as a base64 string via `Float32VectorToBase64`, which is how every binary field travels
     * in MJ. Readers prefer the binary form because decoding it is a copy, not a JSON parse (see
     * `ReadStoredVector` in `@memberjunction/ai-vectors-memory`). Both are written and cleared together
     * so they never disagree.
     *
     * @param field - The EntityField containing the text to embed
     * @param vectorField - The EntityField to store the generated vector embedding (as JSON string)
     * @param modelField - The EntityField to store the ID of the AI model used
     * @param binaryVectorField - Optional EntityField to store the same vector as base64-encoded float32 bytes
     * @returns Promise that resolves to true if embedding was generated successfully, false otherwise
     */
    protected async GenerateEmbedding(field: EntityField, vectorField: EntityField, modelField: EntityField, binaryVectorField?: EntityField): Promise<boolean> {
        const clearVector = () => {
            vectorField.Value = null;
            if (binaryVectorField)
                binaryVectorField.Value = null;
            if (modelField)
                modelField.Value = null;
        };
        // After an edit to a saved record, its stored vector describes the old text, so a failed
        // re-embed clears it rather than leaving it searchable.
        const edited = this.IsSaved && field.Dirty;
        try {
            if (this._skipEmbeddings) return true;
            const stale = vectorField.Value != null && await this.IsEmbeddingStale(modelField?.Value ?? null);
            if (!this.IsSaved || field.Dirty || stale) {
                if (field.Value?.trim().length > 0) {
                    // recalc vector
                    const e = await this.EmbedTextLocal(field.Value)
                    // An empty vector is a failed embed (the BaseEmbeddings convention); don't persist it.
                    if (e?.vector?.length) {
                        vectorField.Value = JSON.stringify(e.vector);
                        if (binaryVectorField)
                            binaryVectorField.Value = Float32VectorToBase64(e.vector);
                        if (modelField)
                            modelField.Value = e.modelID;
                    }
                    else if (edited) {
                        clearVector();
                    }
                }
                else {
                    clearVector();
                }
            }
            return true;
        }
        catch (e) {
            console.error("Error generating embedding:", e);
            if (edited)
                clearVector();
            return false;
        }
    }

    /**
     * In the BaseEntity class this method is not implemented. This method shoudl be implemented only in 
     * **server-side** sub-classes only by calling AIEngine or other methods to generate embeddings for a given
     * piece of text provided. Subclasses that override this method to implement embedding support should also
     * override @see SupportsEmbedTextLocal and return true
     * @param textToEmbed 
     */
    protected async EmbedTextLocal(textToEmbed: string): Promise<SimpleEmbeddingResult>{
        throw new Error("EmbedTextLocal not implemented in BaseEntity, sub-classes must implement this functionality to use it");
    }

    /**
     * Whether a stored vector is stale: it came from a model other than the one this entity embeds
     * with now, or from an unrecorded one. Asked only for a field that holds a vector. A stale vector
     * is regenerated on the next save even when its text is unchanged, which is how stored vectors
     * follow a change of embedding model. The base implementation returns false (only new or changed
     * text is embedded); server-side sub-classes that embed with the platform's default local model
     * override it.
     * @param embeddingModelID - The ID of the AI model that produced the stored vector, or null
     */
    protected async IsEmbeddingStale(embeddingModelID: string | null): Promise<boolean> {
        return false;
    }

    /**
     * Specifies if the current object supports the @see EmbedTextLocal method or not - useful to know before calling it for conditional
     * code that has fallbacks as needed. BaseEntity does not implement this method but server-side sub-classes often do, but it is not mandatory for 
     * any sub-class.
     * @returns 
     */
    public SupportsEmbedTextLocal(): boolean {
        return false;
    }

    /**
     * private storage for vectors that might be used for this entity, typically in association with individual fields
     * however it is possible for the string in the map to be any unique key relative to the object so you could have vectors
     * that embed multiple fields if desired.
     */
    private _vectors: Map<string, number[]> | null = null;

    /**
     * When true, GenerateEmbedding() returns immediately without computing vectors.
     * Set this before calling Save() in batch/sync contexts where embedding computation
     * should be deferred (e.g., CLI sync operations where loading the embedding model
     * per-process is expensive and vectors can be computed later by the API server).
     */
    private _skipEmbeddings: boolean = false;
    public get SkipEmbeddings(): boolean { return this._skipEmbeddings; }
    public set SkipEmbeddings(value: boolean) { this._skipEmbeddings = value; }

    /**
     * Utility storage for vector embeddings that represent the active record. Each string in the Map can be any unique key relative to the object so you can
     * use this to track vectors associated with 
     */
    public get Vectors(): Map<string, number[]> {
        if (!this._vectors) {
            this._vectors = new Map<string, number[]>();
        }
        return this._vectors;
    }

    /**
     * Resets the vector embeddings for this entity to an empty state.
     */
    public ResetVectors(): void {
        this._vectors?.clear();
    }

    /**
     * Resolves the recursive foreign key field for this entity. If `parentFieldName` is provided,
     * finds that specific field. Otherwise defaults to 'ParentID' if present, or the first
     * self-referencing foreign key field found on the entity.
     */
    protected getRecursiveForeignKeyField(parentFieldName?: string): EntityFieldInfo | null {
        if (!this.EntityInfo) return null;
        if (this.PrimaryKeys.length !== 1) {
            LogError(`BaseEntity hierarchy methods: Entity '${this.EntityInfo.Name}' has ${this.PrimaryKeys.length} primary key fields. MemberJunction hierarchy traversal requires a single-column primary key.`);
            return null;
        }
        const fields = this.EntityInfo.Fields ?? [];
        if (parentFieldName) {
            const match = fields.find(f => f.Name.toLowerCase() === parentFieldName.toLowerCase() || f.CodeName.toLowerCase() === parentFieldName.toLowerCase());
            return match ?? null;
        }
        // Check for field explicitly configured with IsHierarchy = true first
        const explicitHierarchyField = fields.find(f => f.IsHierarchy && (UUIDsEqual(f.RelatedEntityID, this.EntityInfo?.ID) || f.RelatedEntity === this.EntityInfo?.Name));
        if (explicitHierarchyField) return explicitHierarchyField;

        // Check for 'ParentID' self-referencing foreign key next
        const parentIdField = fields.find(f => f.Name.toLowerCase() === 'parentid' && (UUIDsEqual(f.RelatedEntityID, this.EntityInfo?.ID) || f.RelatedEntity === this.EntityInfo?.Name));
        if (parentIdField) return parentIdField;

        // Fall back to first recursive foreign key field
        return fields.find(f => f.RelatedEntityID && (UUIDsEqual(f.RelatedEntityID, this.EntityInfo?.ID) || f.RelatedEntity === this.EntityInfo?.Name)) ?? null;
    }

    /**
     * Retrieves descendants through visible parent links, in breadth-first order.
     * @param options Maximum relative depth (children are depth one), or traversal options.
     * @throws If a lookup fails or returns an incomplete level.
     */
    public async GetDescendants<T extends BaseEntity = this>(options?: { parentFieldName?: string; maxDepth?: number } | number): Promise<T[]> {
        const maxDepth = typeof options === 'number' ? options : options?.maxDepth;
        const parentFieldName = typeof options === 'object' ? options?.parentFieldName : undefined;
        const fkField = this.getRecursiveForeignKeyField(parentFieldName);
        // Explicit selectors resolve by field name or code name, even for unrelated fields.
        if (!fkField || !(UUIDsEqual(fkField.RelatedEntityID, this.EntityInfo.ID) || fkField.RelatedEntity === this.EntityInfo.Name)) {
            LogError(`BaseEntity.GetDescendants(): No recursive foreign key field found on entity ${this.EntityInfo?.Name}`);
            return [];
        }
        const pk = this.FirstPrimaryKey; // first-pk-ok: getRecursiveForeignKeyField requires a single-column key
        if (pk.Value == null || pk.Value === '' || (maxDepth != null && maxDepth < 1)) return [];

        const rv = new RunView(this.RunViewProviderToUse);
        const user = this._contextCurrentUser;
        const entityName = this.EntityInfo.Name;
        const loadChildren = async (parents: string[]) => {
            // Use the same IN-list budget as batched child hydration, without limiting the level width.
            const chunkSize = BaseEntity.ISABatchChunkSize;
            const queries: RunViewParams[] = [];
            for (let i = 0; i < parents.length; i += chunkSize) {
                queries.push({
                    EntityName: entityName,
                    ExtraFilter: BaseEntity.buildChildPkInFilter(fkField, parents.slice(i, i + chunkSize)),
                    ResultType: 'entity_object',
                    IgnoreMaxRows: true,
                });
            }
            const batches = queries.length === 1
                ? [await rv.RunView<T>(queries[0], user)]
                : await rv.RunViews<T>(queries, user);
            if (batches.length !== queries.length) throw new Error(`Missing descendant results for ${entityName}`);
            return batches.flatMap(batch => {
                if (!batch?.Success) throw new Error(batch?.ErrorMessage || `Descendant lookup failed for ${entityName}`);
                if (!batch.Results || batch.TotalRowCountIsLowerBound || (batch.TotalRowCount ?? batch.RowCount) > batch.Results.length) {
                    throw new Error(`Incomplete descendant results for ${entityName}`);
                }
                return batch.Results;
            });
        };

        // Only expand records the caller could read. Seed the visited set to exclude this record even on a cycle.
        let parents = [String(pk.Value)];
        const visited = new Set([CanonicalPrimaryKeyValue(parents[0], pk.IsUniqueIdentifier)]);
        const descendants: T[] = [];
        for (let depth = 1; parents.length && (maxDepth == null || depth <= maxDepth); depth++) {
            const children = await loadChildren(parents);
            parents = [];
            for (const child of children) {
                const value = child.FirstPrimaryKey.Value; // first-pk-ok: same single-key entity as the starting record
                if (value == null || value === '') throw new Error(`Missing descendant key for ${entityName}`);
                const key = CanonicalPrimaryKeyValue(String(value), pk.IsUniqueIdentifier);
                if (visited.has(key)) continue;
                visited.add(key);
                descendants.push(child);
                parents.push(String(value));
            }
        }
        return descendants;
    }

    /**
     * Retrieves all ancestor records in the hierarchy from the top-level root down to this record using a single RunView query.
     * @param parentFieldName Optional recursive foreign key field name (defaults to 'ParentID' or the first recursive FK found).
     * @returns Array of ancestor entity instances ordered from root down to parent.
     */
    public async GetAncestors<T extends BaseEntity = this>(parentFieldName?: string): Promise<T[]> {
        const fkField = this.getRecursiveForeignKeyField(parentFieldName);
        if (!fkField) {
            LogError(`BaseEntity.GetAncestors(): No recursive foreign key field found on entity ${this.EntityInfo?.Name}`);
            return [];
        }
        const pkName = this.FirstPrimaryKey.Name; // first-pk-ok: getRecursiveForeignKeyField already gates hierarchy traversal to single-column keys
        const currentId = this.Get(pkName);
        const pathFieldName = `${fkField.Name}Path`;
        const depthFieldName = `${fkField.Name}Depth`;
        const path = this.Get(pathFieldName) as string | null | undefined;
        if (!path) return [];

        const rawIds = path.split('/').filter(id => id.length > 0 && id !== currentId);
        if (rawIds.length === 0) return [];

        const rv = new RunView(this.RunViewProviderToUse);
        const idList = rawIds.map(id => `'${id}'`).join(',');
        const result = await rv.RunView<T>({
            EntityName: this.EntityInfo.Name,
            ExtraFilter: `${pkName} IN (${idList})`,
            OrderBy: `${depthFieldName} ASC`,
        }, this._contextCurrentUser);

        return result.Success ? (result.Results ?? []) : [];
    }

    /**
     * Retrieves all direct child records of this record using a single RunView query.
     * @param parentFieldName Optional recursive foreign key field name (defaults to 'ParentID' or the first recursive FK found).
     * @returns Array of direct child entity instances.
     */
    public async GetChildren<T extends BaseEntity = this>(parentFieldName?: string): Promise<T[]> {
        const fkField = this.getRecursiveForeignKeyField(parentFieldName);
        if (!fkField) {
            LogError(`BaseEntity.GetChildren(): No recursive foreign key field found on entity ${this.EntityInfo?.Name}`);
            return [];
        }
        const pkName = this.FirstPrimaryKey.Name; // first-pk-ok: getRecursiveForeignKeyField already gates hierarchy traversal to single-column keys
        const currentId = this.Get(pkName);
        if (!currentId) return [];

        const rv = new RunView(this.RunViewProviderToUse);
        const result = await rv.RunView<T>({
            EntityName: this.EntityInfo.Name,
            ExtraFilter: `${fkField.Name} = '${currentId}'`,
        }, this._contextCurrentUser);

        return result.Success ? (result.Results ?? []) : [];
    }
}

function baseEntityFieldValuesEqual(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
    if (a == null && b == null) return true;
    return false;
}

