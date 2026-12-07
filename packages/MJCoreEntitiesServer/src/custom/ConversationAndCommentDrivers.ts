import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import {
    BaseEntity,
    CompositeKey,
    EntityFieldInfo,
    EntityFieldTSType,
    EntityInfo,
    EntityPermissionType,
    EntitySubtypeDriverBase,
    IMetadataProvider,
    LogError,
    Metadata,
    RunView,
    UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    COMMENT_TYPE_CODES,
    MJCommentEntity,
    MJFieldSuggestionEntity,
    UserCanReadLinkedRecord,
} from '@memberjunction/core-entities';
import { EscapeSQLString, NormalizeUUID, RegisterClass, RequiresSubclass, UUIDsEqual } from '@memberjunction/global';

/**
 * Operation kinds tracked in request-scoped `AsyncLocalStorage` while a field suggestion
 * accept, undo, disposition, or post-save supersede is executing (P6).
 */
export type SuggestionInFlightOperation = 'accept' | 'disposition' | 'undo' | 'supersede';

interface SuggestionInFlightEntry {
    readonly Operation: SuggestionInFlightOperation;
    readonly SuggestionId: string;
    readonly AuthorizedRootEntity: BaseEntity | null;
}

/**
 * Request-scoped async-local context tracking in-flight field suggestion operations
 * (`accept`, `disposition`, `undo`, `supersede`). Scoped strictly to the active async
 * execution context and bound to the exact authorized entity chain so concurrent requests
 * in the same Node process cannot inherit an in-flight exemption (P6).
 */
const IN_FLIGHT_SUGGESTION_OPERATIONS_STORAGE = new AsyncLocalStorage<
    ReadonlyArray<SuggestionInFlightEntry>
>();

/**
 * Async-local scope binding server-trusted auto-apply authorization to the exact
 * `MJFieldSuggestionEntity` instance whose policy evaluation succeeded (preventing any
 * nested/re-entrant save of another suggestion from inheriting `'Auto Applied'`).
 */
const TRUSTED_SUGGESTION_AUTO_APPLY_STORAGE = new AsyncLocalStorage<MJFieldSuggestionEntity>();

/**
 * Async-local scope allowing trusted server pipelines (e.g. integrations or LLM pipelines)
 * to stamp `Source` authoritatively on newly created field suggestions.
 */
const TRUSTED_SUGGESTION_SOURCE_STORAGE = new AsyncLocalStorage<MJFieldSuggestionEntity['Source']>();

/**
 * Async-local scope binding a server-minted or server-verified `SuggestionGroupID` to the
 * current server call tree so untrusted clients cannot forge arbitrary `SuggestionGroupID` values.
 */
const TRUSTED_SUGGESTION_GROUP_STORAGE = new AsyncLocalStorage<string>();

/**
 * Server-verified confidence provenance bound via {@link RunWithTrustedSuggestionConfidence}.
 * Required for field suggestion auto-apply so unverified agent-supplied confidence parameters
 * cannot bypass owner/policy review controls. Target entity, record, and field bindings are
 * mandatory to prevent unscoped confidence reuse across records or fields.
 */
export interface TrustedSuggestionConfidenceContext {
    /** Server-computed / calibrated confidence score in `[0, 1]`. */
    readonly Confidence: number;
    /** Target entity name bound to this score (prevents cross-entity reuse). */
    readonly EntityName: string;
    /** Target record ID bound to this score (prevents cross-record reuse). */
    readonly RecordID: string;
    /** Target field name bound to this score (prevents cross-field reuse). */
    readonly FieldName: string;
    /** Optional `MJ: AI Prompt Runs.ID` that produced this verified score. */
    readonly AIPromptRunID?: string | null;
}

/**
 * Async-local scope carrying server-verified confidence provenance for auto-apply evaluation.
 */
const TRUSTED_SUGGESTION_CONFIDENCE_STORAGE = new AsyncLocalStorage<TrustedSuggestionConfidenceContext>();

function isEntityInAuthorizedISAChain(authorizedRoot: BaseEntity, targetEntity: BaseEntity): boolean {
    if (authorizedRoot === targetEntity) {
        return true;
    }
    const root = authorizedRoot.RootEntity;
    if (root && root === targetEntity) {
        return true;
    }
    const visited = new Set<BaseEntity>([authorizedRoot]);
    let cursor = authorizedRoot.ISAParent;
    while (cursor && !visited.has(cursor)) {
        if (cursor === targetEntity) {
            return true;
        }
        visited.add(cursor);
        cursor = cursor.ISAParent;
    }
    return false;
}

function runWithSuggestionOperationInFlight<T>(
    operation: SuggestionInFlightOperation,
    suggestionId: string | null | undefined,
    fn: () => Promise<T>,
    authorizedEntity?: BaseEntity | null
): Promise<T> {
    if (!suggestionId) {
        return fn();
    }
    const normalizedId = NormalizeUUID(suggestionId);
    const current = IN_FLIGHT_SUGGESTION_OPERATIONS_STORAGE.getStore() ?? [];
    const nextEntry: SuggestionInFlightEntry = {
        Operation: operation,
        SuggestionId: normalizedId,
        AuthorizedRootEntity: authorizedEntity ?? null,
    };
    return IN_FLIGHT_SUGGESTION_OPERATIONS_STORAGE.run([...current, nextEntry], fn);
}

function isSuggestionOperationInFlight(
    operation: SuggestionInFlightOperation,
    suggestionId: string | null | undefined,
    targetEntity?: BaseEntity | null
): boolean {
    if (!suggestionId) {
        return false;
    }
    const entries = IN_FLIGHT_SUGGESTION_OPERATIONS_STORAGE.getStore();
    if (!entries || entries.length === 0) {
        return false;
    }
    const normalizedId = NormalizeUUID(suggestionId);
    return entries.some((entry) => {
        if (entry.Operation !== operation || entry.SuggestionId !== normalizedId) {
            return false;
        }
        if (targetEntity) {
            return (
                entry.AuthorizedRootEntity !== null &&
                isEntityInAuthorizedISAChain(entry.AuthorizedRootEntity, targetEntity)
            );
        }
        return true;
    });
}

export function IsSuggestionAcceptInFlight(
    suggestionId: string | null | undefined,
    targetEntity?: BaseEntity | null
): boolean {
    return isSuggestionOperationInFlight('accept', suggestionId, targetEntity);
}

export function RunWithSuggestionAcceptInFlight<T>(
    suggestionId: string | null | undefined,
    fn: () => Promise<T>,
    authorizedEntity?: BaseEntity | null
): Promise<T> {
    return runWithSuggestionOperationInFlight('accept', suggestionId, fn, authorizedEntity);
}

export function IsSuggestionDispositionInFlight(
    suggestionId: string | null | undefined,
    targetEntity?: BaseEntity | null
): boolean {
    return isSuggestionOperationInFlight('disposition', suggestionId, targetEntity);
}

export function RunWithSuggestionDispositionInFlight<T>(
    suggestionId: string | null | undefined,
    fn: () => Promise<T>,
    authorizedEntity?: BaseEntity | null
): Promise<T> {
    return runWithSuggestionOperationInFlight('disposition', suggestionId, fn, authorizedEntity);
}

export function IsSuggestionSupersedeInFlight(
    suggestionId: string | null | undefined,
    targetEntity?: BaseEntity | null
): boolean {
    return isSuggestionOperationInFlight('supersede', suggestionId, targetEntity);
}

export function RunWithSuggestionSupersedeInFlight<T>(
    suggestionId: string | null | undefined,
    fn: () => Promise<T>,
    authorizedEntity?: BaseEntity | null
): Promise<T> {
    return runWithSuggestionOperationInFlight('supersede', suggestionId, fn, authorizedEntity);
}

export function IsSuggestionUndoInFlight(
    suggestionId: string | null | undefined,
    targetEntity?: BaseEntity | null
): boolean {
    return isSuggestionOperationInFlight('undo', suggestionId, targetEntity);
}

export function RunWithSuggestionUndoInFlight<T>(
    suggestionId: string | null | undefined,
    fn: () => Promise<T>,
    authorizedEntity?: BaseEntity | null
): Promise<T> {
    return runWithSuggestionOperationInFlight('undo', suggestionId, fn, authorizedEntity);
}

export function IsTrustedSuggestionAutoApplyActive(
    targetSuggestion?: MJFieldSuggestionEntity | null
): boolean {
    const authorized = TRUSTED_SUGGESTION_AUTO_APPLY_STORAGE.getStore();
    if (!authorized) {
        return false;
    }
    if (!targetSuggestion) {
        return true;
    }
    return authorized === targetSuggestion;
}

export function RunWithTrustedSuggestionAutoApply<T>(
    suggestion: MJFieldSuggestionEntity,
    fn: () => Promise<T>
): Promise<T> {
    return TRUSTED_SUGGESTION_AUTO_APPLY_STORAGE.run(suggestion, fn);
}

export function GetTrustedSuggestionSource(): MJFieldSuggestionEntity['Source'] | null {
    return TRUSTED_SUGGESTION_SOURCE_STORAGE.getStore() ?? null;
}

export function RunWithTrustedSuggestionSource<T>(
    source: MJFieldSuggestionEntity['Source'],
    fn: () => Promise<T>
): Promise<T> {
    return TRUSTED_SUGGESTION_SOURCE_STORAGE.run(source, fn);
}

/**
 * Mints a fresh server-generated UUID for a new atomic suggestion group.
 */
export function MintSuggestionGroupID(): string {
    return randomUUID();
}

export function GetTrustedSuggestionGroupID(): string | null {
    return TRUSTED_SUGGESTION_GROUP_STORAGE.getStore() ?? null;
}

export function IsTrustedSuggestionGroupActive(groupId: string | null | undefined): boolean {
    const trusted = TRUSTED_SUGGESTION_GROUP_STORAGE.getStore();
    if (!trusted || !groupId) {
        return false;
    }
    return UUIDsEqual(trusted, groupId);
}

export function RunWithTrustedSuggestionGroup<T>(
    groupId: string,
    fn: () => Promise<T>
): Promise<T> {
    return TRUSTED_SUGGESTION_GROUP_STORAGE.run(groupId.trim(), fn);
}

export function GetTrustedSuggestionConfidence(): TrustedSuggestionConfidenceContext | null {
    return TRUSTED_SUGGESTION_CONFIDENCE_STORAGE.getStore() ?? null;
}

export function RunWithTrustedSuggestionConfidence<T>(
    provenance: TrustedSuggestionConfidenceContext,
    fn: () => Promise<T>
): Promise<T> {
    return TRUSTED_SUGGESTION_CONFIDENCE_STORAGE.run(provenance, fn);
}

/**
 * Serializes a target field's pre-apply value into a deterministic string snapshot stored
 * in `FieldSuggestion.PreviousValue` so `OnUndo` can restore it cleanly.
 */
export function SerializeFieldValueForSuggestionSnapshot(value: unknown): string | null {
    if (value === null || value === undefined) {
        return null;
    }
    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? null : value.toISOString();
    }
    if (typeof value === 'object') {
        return JSON.stringify(value);
    }
    return String(value);
}

/**
 * Context passed to {@link CommentTypeDriver.OnAccept} and {@link CommentTypeDriver.OnReject}.
 */
export interface CommentDispositionContext {
    Provider: IMetadataProvider;
    ContextUser: UserInfo | null;
    Comment: MJCommentEntity | null;
    ExtensionEntity: BaseEntity;
}

/**
 * Context passed to {@link CommentTypeDriver.OnRecordChanged} when a target record save
 * modifies one or more fields that may have pending comment-type extensions attached.
 */
export interface CommentRecordChangedContext {
    Provider: IMetadataProvider;
    ContextUser: UserInfo | null;
    TargetEntity: BaseEntity;
    ChangedFieldNames: ReadonlyArray<string>;
    PendingSuggestions: ReadonlyArray<MJFieldSuggestionEntity>;
}

/**
 * Base class for server-side behavior drivers attached to `MJ: Conversation Types.DriverClass`
 * via `MJ: Conversations.SubtypeSelector.Driver` (`BaseClass: "ConversationTypeDriver"`).
 */
@RequiresSubclass()
export abstract class ConversationTypeDriver extends EntitySubtypeDriverBase {}

/**
 * Base class for server-side behavior drivers attached to `MJ: Comment Types.DriverClass`
 * via `MJ: Comments.SubtypeSelector.Driver` (`BaseClass: "CommentTypeDriver"`).
 *
 * Extends {@link EntitySubtypeDriverBase} with typed lifecycle hooks for interactive
 * disposition (`OnAccept`, `OnReject`) and target-record mutations (`OnRecordChanged`).
 */
@RequiresSubclass()
export abstract class CommentTypeDriver extends EntitySubtypeDriverBase {
    public async OnAccept(_context: CommentDispositionContext): Promise<void> {
        // Default no-op for comment types that do not mutate target records on accept
    }

    public async OnReject(_context: CommentDispositionContext): Promise<void> {
        // Default no-op
    }

    public async OnSupersede(_context: CommentDispositionContext): Promise<void> {
        // Default no-op
    }

    public async OnUndo(_context: CommentDispositionContext): Promise<void> {
        // Default no-op
    }

    public async OnRecordChanged(_context: CommentRecordChangedContext): Promise<void> {
        // Default no-op
    }
}

function resolveEntityInfoById(
    provider: IMetadataProvider | null | undefined,
    entityId: string | null | undefined
): EntityInfo | null {
    if (!provider || !entityId) {
        return null;
    }
    if (typeof provider.EntityByID === 'function') {
        const found = provider.EntityByID(entityId);
        if (found) {
            return found;
        }
    }
    return provider.Entities?.find((e) => UUIDsEqual(e.ID, entityId)) ?? null;
}

function buildCompositeKeyForLinkedRecord(
    entityInfo: EntityInfo,
    linkedRecordId: string
): CompositeKey | null {
    const raw = linkedRecordId.trim();
    if (!raw) {
        return null;
    }
    if (raw.includes('|')) {
        const ck = new CompositeKey();
        ck.LoadFromConcatenatedString(raw);
        if (ck.KeyValuePairs.length > 0 && ck.KeyValuePairs.every((kv) => kv.FieldName && kv.Value !== undefined)) {
            return ck;
        }
    }
    if (entityInfo.PrimaryKeys.length === 1) {
        const pkField = entityInfo.FirstPrimaryKey; // first-pk-ok: guarded by PrimaryKeys.length === 1
        const value: string | number =
            pkField.TSType === EntityFieldTSType.Number ? Number(raw) : raw;
        if (pkField.TSType === EntityFieldTSType.Number && !Number.isFinite(value)) {
            return null;
        }
        const ck = new CompositeKey();
        ck.KeyValuePairs = [{ FieldName: pkField.Name, Value: value }];
        return ck;
    }
    return null;
}

function coerceSuggestedValueForField(
    rawSuggestedValue: string | null,
    fieldInfo: EntityFieldInfo
): string | number | boolean | Date | null {
    if (rawSuggestedValue === null || rawSuggestedValue === undefined) {
        return null;
    }
    switch (fieldInfo.TSType) {
        case EntityFieldTSType.Boolean: {
            const normalized = rawSuggestedValue.trim().toLowerCase();
            if (normalized === 'true' || normalized === '1' || normalized === 'yes') {
                return true;
            }
            if (normalized === 'false' || normalized === '0' || normalized === 'no') {
                return false;
            }
            throw new Error(
                `Invalid boolean SuggestedValue '${rawSuggestedValue}' for field '${fieldInfo.Name}'.`
            );
        }
        case EntityFieldTSType.Number: {
            const trimmed = rawSuggestedValue.trim();
            if (trimmed.length === 0) {
                if (fieldInfo.AllowsNull) {
                    return null;
                }
                throw new Error(
                    `Empty numeric SuggestedValue is not allowed for non-nullable field '${fieldInfo.Name}'.`
                );
            }
            const parsed = Number(trimmed);
            if (!Number.isFinite(parsed)) {
                throw new Error(
                    `Invalid numeric SuggestedValue '${rawSuggestedValue}' for field '${fieldInfo.Name}'.`
                );
            }
            return parsed;
        }
        case EntityFieldTSType.Date: {
            const trimmed = rawSuggestedValue.trim();
            if (trimmed.length === 0 && fieldInfo.AllowsNull) {
                return null;
            }
            const parsed = new Date(trimmed);
            if (Number.isNaN(parsed.getTime())) {
                throw new Error(
                    `Invalid date SuggestedValue '${rawSuggestedValue}' for field '${fieldInfo.Name}'.`
                );
            }
            return parsed;
        }
        default:
            return rawSuggestedValue;
    }
}

function extractFieldSuggestionFromEntity(entity: BaseEntity): MJFieldSuggestionEntity | null {
    if (entity.EntityInfo?.Name === 'MJ: Field Suggestions') {
        return entity as MJFieldSuggestionEntity;
    }
    if (entity.ISAChild && entity.ISAChild.EntityInfo?.Name === 'MJ: Field Suggestions') {
        return entity.ISAChild as MJFieldSuggestionEntity;
    }
    return null;
}

/**
 * Built-in server driver for `MJ: Comment Types` code `'FIELD_SUGGESTION'`.
 *
 * Responsibilities:
 * 1. Validates that suggestions target a real field (`AnchorType === 'Field'`, valid `AnchorKey`)
 *    on an entity that has opted into `'FIELD_SUGGESTION'` via `Configuration.Comments.AllowedCommentTypes`.
 * 2. Enforces full entity `Update`, RLS, and FLS write permissions on `OnAccept` and `OnReject`.
 * 3. Applies `SuggestedValue` to the target record via a normal `targetRecord.Save()` as the
 *    accepting user on `OnAccept`, producing a standard `Record Changes` audit entry.
 * 4. Allows multiple pending suggestions to coexist on the same field (coalesced by the UI),
 *    while marking pending suggestions `'Superseded'` via `OnRecordChanged` when the target field
 *    is edited directly or via accepting another suggestion.
 */
@RegisterClass(CommentTypeDriver, 'FieldSuggestionCommentDriver')
export class FieldSuggestionCommentDriver extends CommentTypeDriver {
    public override Validate(
        entity: BaseEntity,
        result: ValidationResult,
        _contextUser: UserInfo | null
    ): void {
        const suggestion = extractFieldSuggestionFromEntity(entity);
        const anchorType = suggestion ? suggestion.AnchorType : (entity as MJCommentEntity).AnchorType;
        const anchorKey = (suggestion ? suggestion.AnchorKey : (entity as MJCommentEntity).AnchorKey)?.trim() ?? '';
        const linkedEntityId = suggestion ? suggestion.LinkedEntityID : (entity as MJCommentEntity).LinkedEntityID;

        if (anchorType !== 'Field') {
            result.Success = false;
            result.Errors.push(
                new ValidationErrorInfo(
                    'AnchorType',
                    "Field Suggestions must be anchored to a field (AnchorType = 'Field').",
                    anchorType,
                    ValidationErrorType.Failure
                )
            );
        }

        if (!anchorKey) {
            result.Success = false;
            result.Errors.push(
                new ValidationErrorInfo(
                    'AnchorKey',
                    'Field Suggestions require AnchorKey to specify the target EntityField.Name.',
                    anchorKey,
                    ValidationErrorType.Failure
                )
            );
        }

        const provider = (entity.ProviderToUse as unknown as IMetadataProvider | null) ?? Metadata.Provider;
        const targetEntityInfo = resolveEntityInfoById(provider, linkedEntityId);
        if (targetEntityInfo) {
            const isNew = suggestion ? !suggestion.IsSaved : !entity.IsSaved;
            if (
                isNew &&
                !targetEntityInfo.IsCommentTypeAllowed(
                    COMMENT_TYPE_CODES.FIELD_SUGGESTION,
                    'Field Suggestion'
                )
            ) {
                result.Success = false;
                result.Errors.push(
                    new ValidationErrorInfo(
                        'CommentTypeID',
                        `Field Suggestions are not enabled on entity '${targetEntityInfo.DisplayNameOrName}'. Add 'FIELD_SUGGESTION' to Configuration.Comments.AllowedCommentTypes to opt in.`,
                        COMMENT_TYPE_CODES.FIELD_SUGGESTION,
                        ValidationErrorType.Failure
                    )
                );
            }

            if (anchorKey) {
                const matchedField = targetEntityInfo.Fields.find(
                    (f) => f.Name.toLowerCase() === anchorKey.toLowerCase()
                );
                if (!matchedField) {
                    result.Success = false;
                    result.Errors.push(
                        new ValidationErrorInfo(
                            'AnchorKey',
                            `Field '${anchorKey}' does not exist on entity '${targetEntityInfo.DisplayNameOrName}'.`,
                            anchorKey,
                            ValidationErrorType.Failure
                        )
                    );
                }
            }
        }

        if (suggestion) {
            const conf = suggestion.Confidence;
            if (conf !== null && conf !== undefined && (conf < 0 || conf > 1)) {
                result.Success = false;
                result.Errors.push(
                    new ValidationErrorInfo(
                        'Confidence',
                        'Confidence must be between 0.0000 and 1.0000 when specified.',
                        conf,
                        ValidationErrorType.Failure
                    )
                );
            }
        }
    }

    public override async OnAccept(context: CommentDispositionContext): Promise<void> {
        const suggestion = context.ExtensionEntity as MJFieldSuggestionEntity;
        const provider = context.Provider;
        const user = context.ContextUser;
        if (!user) {
            throw new Error('Accepting a field suggestion requires an authenticated user context.');
        }

        const linkedEntityId = suggestion.LinkedEntityID;
        const linkedRecordId = suggestion.LinkedRecordID;
        const rawAnchorKey = suggestion.AnchorKey?.trim() ?? '';
        if (!linkedEntityId || !linkedRecordId || !rawAnchorKey) {
            throw new Error('Field suggestion is missing LinkedEntityID, LinkedRecordID, or AnchorKey.');
        }

        const targetEntityInfo = resolveEntityInfoById(provider, linkedEntityId);
        if (!targetEntityInfo) {
            throw new Error(`Target entity '${linkedEntityId}' was not found.`);
        }

        const isSystem = WellKnownUserSource.Instance.IsSystemUser(user);
        if (!targetEntityInfo.AllowUpdateAPI && !isSystem) {
            throw new Error(`Updates are disabled on entity '${targetEntityInfo.DisplayNameOrName}'.`);
        }
        if (!isSystem && !targetEntityInfo.CheckPermissions(user, EntityPermissionType.Update, false)) {
            throw new Error(
                `You do not have Update permission on '${targetEntityInfo.DisplayNameOrName}'.`
            );
        }

        const targetField = targetEntityInfo.Fields.find(
            (f) => f.Name.toLowerCase() === rawAnchorKey.toLowerCase()
        );
        if (!targetField) {
            throw new Error(
                `Target field '${rawAnchorKey}' does not exist on '${targetEntityInfo.DisplayNameOrName}'.`
            );
        }
        if (targetField.ReadOnly || !targetField.AllowUpdateAPI) {
            throw new Error(
                `Field '${targetField.DisplayNameOrName}' on '${targetEntityInfo.DisplayNameOrName}' is read-only and cannot be modified via a suggestion.`
            );
        }
        if (!isSystem && !targetEntityInfo.IsFieldUpdatableByUser(targetField.Name, user)) {
            throw new Error(
                `You do not have permission to update field '${targetField.DisplayNameOrName}'.`
            );
        }

        if (!isSystem && provider.ProviderType === 'Database') {
            const readAccess = await UserCanReadLinkedRecord(provider, user, linkedEntityId, linkedRecordId);
            if (!readAccess.Allowed) {
                throw new Error(readAccess.Reason ?? 'You do not have access to the target record.');
            }
        }

        const compositeKey = buildCompositeKeyForLinkedRecord(targetEntityInfo, linkedRecordId);
        if (!compositeKey) {
            throw new Error(
                `Unable to construct primary key from LinkedRecordID '${linkedRecordId}' for '${targetEntityInfo.Name}'.`
            );
        }

        const targetRecord = await provider.GetEntityObject<BaseEntity>(targetEntityInfo.Name, user);
        const loaded = await targetRecord.InnerLoad(compositeKey);
        if (!loaded) {
            throw new Error(
                `Target record '${linkedRecordId}' on '${targetEntityInfo.DisplayNameOrName}' could not be loaded or is not accessible.`
            );
        }

        const coercedValue = coerceSuggestedValueForField(suggestion.SuggestedValue, targetField);
        const recordField = targetRecord.GetFieldByName(targetField.Name);
        if (!recordField) {
            throw new Error(
                `Field '${targetField.Name}' was not found on loaded instance of '${targetEntityInfo.Name}'.`
            );
        }
        const previousValueSnapshot = SerializeFieldValueForSuggestionSnapshot(recordField.Value);
        recordField.Value = coercedValue;

        await RunWithSuggestionAcceptInFlight(
            suggestion.ID,
            async () => {
                const savedTarget = await targetRecord.Save();
                if (!savedTarget) {
                    const detail =
                        targetRecord.LatestResult?.CompleteMessage ||
                        targetRecord.LatestResult?.Message ||
                        `Failed to save '${targetEntityInfo.DisplayNameOrName}' record while accepting field suggestion.`;
                    throw new Error(detail);
                }
            },
            suggestion
        );

        const appliedAt = new Date();
        suggestion.PreviousValue = previousValueSnapshot;
        suggestion.AppliedAt = appliedAt;
        suggestion.AppliedByUserID = user.ID;
        suggestion.IsResolved = true;
        suggestion.ResolvedByUserID = user.ID;
        suggestion.ResolvedAt = appliedAt;
    }

    public override async OnUndo(context: CommentDispositionContext): Promise<void> {
        const suggestion = context.ExtensionEntity as MJFieldSuggestionEntity;
        const provider = context.Provider;
        const user = context.ContextUser;
        if (!user) {
            throw new Error('Undoing a field suggestion requires an authenticated user context.');
        }

        const linkedEntityId = suggestion.LinkedEntityID;
        const linkedRecordId = suggestion.LinkedRecordID;
        const rawAnchorKey = suggestion.AnchorKey?.trim() ?? '';
        if (!linkedEntityId || !linkedRecordId || !rawAnchorKey) {
            throw new Error('Field suggestion is missing LinkedEntityID, LinkedRecordID, or AnchorKey.');
        }

        const targetEntityInfo = resolveEntityInfoById(provider, linkedEntityId);
        if (!targetEntityInfo) {
            throw new Error(`Target entity '${linkedEntityId}' was not found.`);
        }

        const isSystem = WellKnownUserSource.Instance.IsSystemUser(user);
        if (!targetEntityInfo.AllowUpdateAPI && !isSystem) {
            throw new Error(`Updates are disabled on entity '${targetEntityInfo.DisplayNameOrName}'.`);
        }
        if (!isSystem && !targetEntityInfo.CheckPermissions(user, EntityPermissionType.Update, false)) {
            throw new Error(
                `You do not have Update permission on '${targetEntityInfo.DisplayNameOrName}'.`
            );
        }

        const targetField = targetEntityInfo.Fields.find(
            (f) => f.Name.toLowerCase() === rawAnchorKey.toLowerCase()
        );
        if (!targetField) {
            throw new Error(
                `Target field '${rawAnchorKey}' does not exist on '${targetEntityInfo.DisplayNameOrName}'.`
            );
        }
        if (targetField.ReadOnly || !targetField.AllowUpdateAPI) {
            throw new Error(
                `Field '${targetField.DisplayNameOrName}' on '${targetEntityInfo.DisplayNameOrName}' is read-only and cannot be restored via undo.`
            );
        }
        if (!isSystem && !targetEntityInfo.IsFieldUpdatableByUser(targetField.Name, user)) {
            throw new Error(
                `You do not have permission to update field '${targetField.DisplayNameOrName}'.`
            );
        }

        if (!isSystem && provider.ProviderType === 'Database') {
            const readAccess = await UserCanReadLinkedRecord(provider, user, linkedEntityId, linkedRecordId);
            if (!readAccess.Allowed) {
                throw new Error(readAccess.Reason ?? 'You do not have access to the target record.');
            }
        }

        if (suggestion.PreviousValue === null && !targetField.AllowsNull) {
            throw new Error(
                `Cannot undo field suggestion: PreviousValue is null for non-nullable field '${targetField.DisplayNameOrName}'.`
            );
        }

        const compositeKey = buildCompositeKeyForLinkedRecord(targetEntityInfo, linkedRecordId);
        if (!compositeKey) {
            throw new Error(
                `Unable to construct primary key from LinkedRecordID '${linkedRecordId}' for '${targetEntityInfo.Name}'.`
            );
        }

        const targetRecord = await provider.GetEntityObject<BaseEntity>(targetEntityInfo.Name, user);
        const loaded = await targetRecord.InnerLoad(compositeKey);
        if (!loaded) {
            throw new Error(
                `Target record '${linkedRecordId}' on '${targetEntityInfo.DisplayNameOrName}' could not be loaded or is not accessible.`
            );
        }

        const coercedPrevious = coerceSuggestedValueForField(suggestion.PreviousValue, targetField);
        const recordField = targetRecord.GetFieldByName(targetField.Name);
        if (!recordField) {
            throw new Error(
                `Field '${targetField.Name}' was not found on loaded instance of '${targetEntityInfo.Name}'.`
            );
        }

        // Staleness guard: verify the target field still holds the exact value this suggestion
        // applied before restoring PreviousValue so later edits or out-of-order accepted
        // suggestions are never silently overwritten.
        // Concurrency note: this check reads targetRecord and saves inside BeginEntityTransaction()
        // under default READ COMMITTED isolation without a row lock or conditional WHERE predicate,
        // so a concurrent write landing in the narrow read-then-save window between InnerLoad() and
        // Save() is not serialized by the database.
        const currentSerialized = SerializeFieldValueForSuggestionSnapshot(recordField.Value);
        const expectedApplied = coerceSuggestedValueForField(suggestion.SuggestedValue, targetField);
        const expectedAppliedSerialized = SerializeFieldValueForSuggestionSnapshot(expectedApplied);
        if (currentSerialized !== expectedAppliedSerialized) {
            throw new Error(
                `Cannot undo field suggestion: field '${targetField.DisplayNameOrName}' has changed since this suggestion was applied.`
            );
        }

        recordField.Value = coercedPrevious;

        await RunWithSuggestionUndoInFlight(
            suggestion.ID,
            async () => {
                const savedTarget = await targetRecord.Save();
                if (!savedTarget) {
                    const detail =
                        targetRecord.LatestResult?.CompleteMessage ||
                        targetRecord.LatestResult?.Message ||
                        `Failed to save '${targetEntityInfo.DisplayNameOrName}' record while undoing field suggestion.`;
                    throw new Error(detail);
                }
            },
            suggestion
        );

        suggestion.UndoneAt = new Date();
        suggestion.UndoneByUserID = user.ID;
    }

    public override async OnReject(context: CommentDispositionContext): Promise<void> {
        const suggestion = context.ExtensionEntity as MJFieldSuggestionEntity;
        const provider = context.Provider;
        const user = context.ContextUser;
        if (!user) {
            throw new Error('Rejecting a field suggestion requires an authenticated user context.');
        }

        const linkedEntityId = suggestion.LinkedEntityID;
        const linkedRecordId = suggestion.LinkedRecordID;
        const rawAnchorKey = suggestion.AnchorKey?.trim() ?? '';
        const targetEntityInfo = resolveEntityInfoById(provider, linkedEntityId);

        const isSystem = WellKnownUserSource.Instance.IsSystemUser(user);
        if (targetEntityInfo && !isSystem) {
            if (!targetEntityInfo.AllowUpdateAPI) {
                throw new Error(`Updates are disabled on entity '${targetEntityInfo.DisplayNameOrName}'.`);
            }
            if (!targetEntityInfo.CheckPermissions(user, EntityPermissionType.Update, false)) {
                throw new Error(
                    `You do not have Update permission on '${targetEntityInfo.DisplayNameOrName}' to reject field suggestions.`
                );
            }
            if (rawAnchorKey) {
                const targetField = targetEntityInfo.Fields.find(
                    (f) => f.Name.toLowerCase() === rawAnchorKey.toLowerCase()
                );
                if (targetField && (targetField.ReadOnly || !targetField.AllowUpdateAPI)) {
                    throw new Error(
                        `Field '${targetField.DisplayNameOrName}' is read-only.`
                    );
                }
                if (!targetEntityInfo.IsFieldUpdatableByUser(rawAnchorKey, user)) {
                    throw new Error(
                        `You do not have permission to update field '${rawAnchorKey}' and cannot reject suggestions on it.`
                    );
                }
            }
            if (provider.ProviderType === 'Database' && linkedEntityId && linkedRecordId) {
                const readAccess = await UserCanReadLinkedRecord(
                    provider,
                    user,
                    linkedEntityId,
                    linkedRecordId
                );
                if (!readAccess.Allowed) {
                    throw new Error(readAccess.Reason ?? 'You do not have access to the target record.');
                }
            }
        }

        suggestion.IsResolved = true;
        suggestion.ResolvedByUserID = user.ID;
        suggestion.ResolvedAt = new Date();
    }

    public override async OnSupersede(context: CommentDispositionContext): Promise<void> {
        const suggestion = context.ExtensionEntity as MJFieldSuggestionEntity;
        const provider = context.Provider;
        const user = context.ContextUser;
        if (!user) {
            throw new Error('Superseding a field suggestion requires an authenticated user context.');
        }

        const isSystem = WellKnownUserSource.Instance.IsSystemUser(user);
        const inFlightHook = IsSuggestionSupersedeInFlight(suggestion.ID, suggestion);
        if (!isSystem && !inFlightHook) {
            const isAuthor = Boolean(suggestion.UserID && UUIDsEqual(user.ID, suggestion.UserID));
            const linkedEntityId = suggestion.LinkedEntityID;
            const linkedRecordId = suggestion.LinkedRecordID;
            const rawAnchorKey = suggestion.AnchorKey?.trim() ?? '';
            const targetEntityInfo = resolveEntityInfoById(provider, linkedEntityId);

            if (isAuthor) {
                if (provider.ProviderType === 'Database' && linkedEntityId && linkedRecordId) {
                    const readAccess = await UserCanReadLinkedRecord(
                        provider,
                        user,
                        linkedEntityId,
                        linkedRecordId
                    );
                    if (!readAccess.Allowed) {
                        throw new Error(readAccess.Reason ?? 'You do not have access to the target record.');
                    }
                }
            } else if (targetEntityInfo) {
                if (!targetEntityInfo.AllowUpdateAPI) {
                    throw new Error(`Updates are disabled on entity '${targetEntityInfo.DisplayNameOrName}'.`);
                }
                if (!targetEntityInfo.CheckPermissions(user, EntityPermissionType.Update, false)) {
                    throw new Error(
                        `You do not have Update permission on '${targetEntityInfo.DisplayNameOrName}' to supersede field suggestions.`
                    );
                }
                if (rawAnchorKey) {
                    const targetField = targetEntityInfo.Fields.find(
                        (f) => f.Name.toLowerCase() === rawAnchorKey.toLowerCase()
                    );
                    if (targetField && (targetField.ReadOnly || !targetField.AllowUpdateAPI)) {
                        throw new Error(`Field '${targetField.DisplayNameOrName}' is read-only.`);
                    }
                    if (!targetEntityInfo.IsFieldUpdatableByUser(rawAnchorKey, user)) {
                        throw new Error(
                            `You do not have permission to update field '${rawAnchorKey}' and cannot supersede suggestions on it.`
                        );
                    }
                }
                if (provider.ProviderType === 'Database' && linkedEntityId && linkedRecordId) {
                    const readAccess = await UserCanReadLinkedRecord(
                        provider,
                        user,
                        linkedEntityId,
                        linkedRecordId
                    );
                    if (!readAccess.Allowed) {
                        throw new Error(readAccess.Reason ?? 'You do not have access to the target record.');
                    }
                }
            } else {
                throw new Error('Target entity was not found while checking permission to supersede suggestion.');
            }
        }

        suggestion.IsResolved = true;
        if (!suggestion.ResolvedByUserID) {
            suggestion.ResolvedByUserID = user.ID;
        }
        if (!suggestion.ResolvedAt) {
            suggestion.ResolvedAt = new Date();
        }
    }

    public override async OnRecordChanged(context: CommentRecordChangedContext): Promise<void> {
        const { Provider, ContextUser, PendingSuggestions } = context;
        if (PendingSuggestions.length === 0) {
            return;
        }
        // System read/write justified: runs only inside the post-save superseding path after an
        // authorized target-record edit. Pending suggestions on the modified field may be authored
        // by other users/agents and must be marked Superseded regardless of suggestion authorship;
        // zero row data is returned to the caller.
        const actingUser =
            (await WellKnownUserSource.Instance.GetSystemUser(Provider)) ?? ContextUser ?? undefined;
        const resolvedByUserId = ContextUser?.ID ?? actingUser?.ID ?? null;
        const now = new Date();

        for (const pending of PendingSuggestions) {
            const normId = pending.ID ? NormalizeUUID(pending.ID) : '';
            if (
                !normId ||
                IsSuggestionAcceptInFlight(normId) ||
                IsSuggestionSupersedeInFlight(normId) ||
                pending.Outcome !== null
            ) {
                continue;
            }
            await RunWithSuggestionSupersedeInFlight(normId, async () => {
                try {
                    const entityToUpdate = await Provider.GetEntityObject<MJFieldSuggestionEntity>(
                        'MJ: Field Suggestions',
                        actingUser
                    );
                    const loaded = await entityToUpdate.Load(pending.ID);
                    if (!loaded || entityToUpdate.Outcome !== null) {
                        return;
                    }
                    entityToUpdate.Outcome = 'Superseded';
                    entityToUpdate.IsResolved = true;
                    entityToUpdate.ResolvedByUserID = resolvedByUserId;
                    entityToUpdate.ResolvedAt = now;
                    const saved = await RunWithSuggestionSupersedeInFlight(
                        normId,
                        () => entityToUpdate.Save(),
                        entityToUpdate
                    );
                    if (!saved) {
                        LogError(
                            `FieldSuggestionCommentDriver.OnRecordChanged failed to supersede suggestion ${pending.ID}: ${
                                entityToUpdate.LatestResult?.CompleteMessage ?? 'unknown error'
                            }`
                        );
                    }
                } catch (err) {
                    LogError(
                        `FieldSuggestionCommentDriver.OnRecordChanged error superseding ${pending.ID}: ${
                            err instanceof Error ? err.message : String(err)
                        }`
                    );
                }
            });
        }
    }

    /**
     * Marks any older pending (`Outcome IS NULL`) `MJ: Field Suggestions` rows on the same
     * `(linkedEntityId, linkedRecordId, anchorKey)` (and any IS-A family entity IDs sharing that
     * record PK) as `'Superseded'` when a newer pending suggestion is created.
     */
    public async SupersedeOlderPendingSuggestions(
        provider: IMetadataProvider,
        newSuggestion: MJFieldSuggestionEntity,
        contextUser: UserInfo | null
    ): Promise<void> {
        const linkedEntityId = newSuggestion.LinkedEntityID;
        const linkedRecordId = newSuggestion.LinkedRecordID?.trim();
        const anchorKey = newSuggestion.AnchorKey?.trim();
        if (!linkedEntityId || !linkedRecordId || !anchorKey || !newSuggestion.ID) {
            return;
        }

        // System read justified: superseding older pending suggestions on the same target field
        // spans all authors on that field; zero row data is returned to the caller.
        const systemUser =
            (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? contextUser ?? undefined;
        if (!systemUser) {
            return;
        }

        const targetEntityInfo = resolveEntityInfoById(provider, linkedEntityId);
        const entityIds = CollectISAFamilyEntityIds(targetEntityInfo, linkedEntityId);
        const recordIdVariants = BuildLinkedRecordIdCandidates(targetEntityInfo, linkedRecordId);

        const entityInList = entityIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const recordInList = recordIdVariants
            .map((rid) => `'${EscapeSQLString(rid.toLowerCase())}'`)
            .join(',');

        const rv = RunView.FromMetadataProvider(provider);
        const pendingRes = await rv.RunView<MJFieldSuggestionEntity>(
            {
                EntityName: 'MJ: Field Suggestions',
                ExtraFilter:
                    `LinkedEntityID IN (${entityInList})` +
                    ` AND LOWER(LinkedRecordID) IN (${recordInList})` +
                    ` AND AnchorType='Field'` +
                    ` AND LOWER(AnchorKey)='${EscapeSQLString(anchorKey.toLowerCase())}'` +
                    ` AND Outcome IS NULL` +
                    ` AND ID<>'${EscapeSQLString(newSuggestion.ID)}'`,
                ResultType: 'entity_object',
            },
            systemUser
        );
        if (!pendingRes.Success || !Array.isArray(pendingRes.Results) || pendingRes.Results.length === 0) {
            return;
        }

        await this.OnRecordChanged({
            Provider: provider,
            ContextUser: contextUser,
            TargetEntity: newSuggestion,
            ChangedFieldNames: [anchorKey],
            PendingSuggestions: pendingRes.Results,
        });
    }
}

/**
 * Collects all `EntityInfo.ID` values across an IS-A hierarchy (`RootEntity` down through all
 * descendants) so a suggestion anchored to `Task` or `GitHubIssueTask` is matched regardless
 * of which level in the hierarchy is saved or queried.
 */
export function CollectISAFamilyEntityIds(
    entityInfo: EntityInfo | null | undefined,
    fallbackEntityId?: string | null
): string[] {
    const seen = new Set<string>();
    const ordered: string[] = [];
    const addId = (id: string | null | undefined): void => {
        if (!id) return;
        const norm = NormalizeUUID(id);
        if (!seen.has(norm)) {
            seen.add(norm);
            ordered.push(id);
        }
    };

    if (!entityInfo) {
        addId(fallbackEntityId);
        return ordered;
    }

    let root: EntityInfo = entityInfo;
    while (root.ParentEntityInfo) {
        root = root.ParentEntityInfo;
    }

    const walk = (node: EntityInfo): void => {
        addId(node.ID);
        for (const child of node.ChildEntities ?? []) {
            walk(child);
        }
    };
    walk(root);
    addId(fallbackEntityId);
    return ordered;
}

/**
 * Produces both scalar (`'uuid'`) and `CompositeKey.ToConcatenatedString()` (`'ID|uuid'`)
 * forms for single-PK entities so `LinkedRecordID` lookups match whichever form was stored.
 */
export function BuildLinkedRecordIdCandidates(
    entityInfo: EntityInfo | null | undefined,
    rawRecordId: string
): string[] {
    const trimmed = rawRecordId.trim();
    if (!trimmed) {
        return [];
    }
    const candidates = new Set<string>([trimmed]);
    if (entityInfo && entityInfo.PrimaryKeys.length === 1) {
        const pkName = entityInfo.FirstPrimaryKey.Name; // first-pk-ok: guarded by PrimaryKeys.length === 1
        const prefix = `${pkName}|`;
        if (trimmed.startsWith(prefix)) {
            const bare = trimmed.slice(prefix.length);
            if (bare) {
                candidates.add(bare);
            }
        } else if (!trimmed.includes('|')) {
            candidates.add(`${prefix}${trimmed}`);
        }
    }
    return Array.from(candidates);
}
