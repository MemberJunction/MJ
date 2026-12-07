import {
    BaseEntity,
    BaseEntityResult,
    CompositeKey,
    EntityDeleteOptions,
    EntitySaveOptions,
    EntityTransactionScope,
    IEntityDataProvider,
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
    BUILT_IN_COMMENT_TYPE_IDS,
    BUILT_IN_CONVERSATION_TYPE_IDS,
    COMMENT_TYPE_CODES,
    CONVERSATION_TYPE_CODES,
    ConversationEngine,
    MJCommentEntity,
    MJFieldSuggestionEntity,
    UserCanReadLinkedRecord,
} from '@memberjunction/core-entities';
import { AgentUserPolicyEngine } from '@memberjunction/ai-core-plus';
import { EscapeSQLString, MJGlobal, NormalizeUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
    BeginSuggestionAcceptInFlight,
    BeginSuggestionDispositionInFlight,
    BeginSuggestionUndoInFlight,
    BuildLinkedRecordIdCandidates,
    CollectISAFamilyEntityIds,
    CommentTypeDriver,
    EndSuggestionAcceptInFlight,
    EndSuggestionDispositionInFlight,
    EndSuggestionUndoInFlight,
    FieldSuggestionCommentDriver,
    GetTrustedSuggestionGroupID,
    GetTrustedSuggestionSource,
    IsSuggestionSupersedeInFlight,
    IsTrustedSuggestionAutoApplyActive,
} from './ConversationAndCommentDrivers';
import { EnforceConversationEntityRecordReadAccess } from './ConversationSingleRecordReadHelper';
import { FindTransactionVariableFieldInISAChain } from './anonymousOwnershipKeyGuard';

type EntityTransactionCapableProvider = IEntityDataProvider & {
    SupportsEntityTransactions?: boolean;
    BeginEntityTransaction?: () => Promise<EntityTransactionScope>;
};

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Strict positional-locator ceiling (well below NVARCHAR(500)) to prevent prose smuggling.
const MAX_EVIDENCE_PASSAGE_REF_LENGTH = 128;
// At most 4 compound locator segments (e.g. page:2;line:10-14;char:0-40).
const MAX_EVIDENCE_PASSAGE_REF_SEGMENTS = 4;
const CONTROL_OR_WHITESPACE_REGEX = /[\s\x00-\x1f\x7f]/;
const NUMERIC_RANGE_REGEX = /^(\d+)(?:-(\d+))?$/;
const LINE_SHORTHAND_REGEX = /^L([1-9]\d*)(?:-L?([1-9]\d*))?$/;
const CELL_REF_REGEX = /^cell:([A-Z]{1,3})([1-9]\d*)(?::([A-Z]{1,3})([1-9]\d*))?$/i;
const TIMECODE_PART_REGEX = /^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.(\d{1,3}))?$/;
const ZERO_BASED_NUMERIC_LOCATOR_PREFIXES = new Set<string>([
    'seg',
    'segment',
    'ms',
    'sec',
    's',
    't',
    'time',
    'char',
    'chars',
    'offset',
    'byte',
    'bytes',
    'block',
    'chunk',
    'idx',
]);
const ONE_BASED_NUMERIC_LOCATOR_PREFIXES = new Set<string>([
    'line',
    'lines',
    'para',
    'paragraph',
    'page',
    'turn',
    'msg',
    'row',
]);
const TIMECODE_LOCATOR_PREFIXES = new Set<string>(['t', 'time', 'ts']);
const UUID_LOCATOR_PREFIXES = new Set<string>(['seg', 'segment', 'msg', 'turn', 'block', 'chunk']);

function columnLettersToIndex(letters: string): number {
    let idx = 0;
    const upper = letters.toUpperCase();
    for (let i = 0; i < upper.length; i++) {
        idx = idx * 26 + (upper.charCodeAt(i) - 64);
    }
    return idx;
}

function isValidCellRef(token: string): boolean {
    const match = CELL_REF_REGEX.exec(token);
    if (!match) {
        return false;
    }
    const startCol = columnLettersToIndex(match[1]);
    const startRow = Number(match[2]);
    if (!Number.isSafeInteger(startRow) || startRow < 1) {
        return false;
    }
    if (match[3] === undefined || match[4] === undefined) {
        return true;
    }
    const endCol = columnLettersToIndex(match[3]);
    const endRow = Number(match[4]);
    return Number.isSafeInteger(endRow) && endRow >= startRow && endCol >= startCol;
}

function parseTimecodeToMs(token: string): number | null {
    const match = TIMECODE_PART_REGEX.exec(token);
    if (!match) {
        return null;
    }
    const hasHours = match[3] !== undefined;
    const hours = hasHours ? Number(match[1]) : 0;
    const minutes = hasHours ? Number(match[2]) : Number(match[1]);
    const seconds = hasHours ? Number(match[3]) : Number(match[2]);
    const millis = match[4] ? Number(match[4].padEnd(3, '0')) : 0;
    if (minutes >= 60 || seconds >= 60) {
        return null;
    }
    return ((hours * 60 + minutes) * 60 + seconds) * 1000 + millis;
}

function isValidTimecodeRange(value: string): boolean {
    const dashIndex = value.indexOf('-');
    if (dashIndex === -1) {
        return parseTimecodeToMs(value) !== null;
    }
    if (value.indexOf('-', dashIndex + 1) !== -1) {
        return false;
    }
    const startMs = parseTimecodeToMs(value.slice(0, dashIndex));
    const endMs = parseTimecodeToMs(value.slice(dashIndex + 1));
    return startMs !== null && endMs !== null && endMs >= startMs;
}

function isValidNumericRange(value: string, minValue: number): boolean {
    const match = NUMERIC_RANGE_REGEX.exec(value);
    if (!match) {
        return false;
    }
    const start = Number(match[1]);
    if (!Number.isSafeInteger(start) || start < minValue) {
        return false;
    }
    if (match[2] === undefined) {
        return true;
    }
    const end = Number(match[2]);
    return Number.isSafeInteger(end) && end >= start;
}

function isValidPositionalToken(token: string): boolean {
    if (!token) {
        return false;
    }
    const lineMatch = LINE_SHORTHAND_REGEX.exec(token);
    if (lineMatch) {
        const start = Number(lineMatch[1]);
        const end = lineMatch[2] !== undefined ? Number(lineMatch[2]) : start;
        return Number.isSafeInteger(start) && Number.isSafeInteger(end) && end >= start;
    }
    if (isValidCellRef(token)) {
        return true;
    }
    const colonIndex = token.indexOf(':');
    if (colonIndex <= 0) {
        return false;
    }
    const prefix = token.slice(0, colonIndex).toLowerCase();
    const body = token.slice(colonIndex + 1);
    if (!body) {
        return false;
    }
    if (ZERO_BASED_NUMERIC_LOCATOR_PREFIXES.has(prefix) && isValidNumericRange(body, 0)) {
        return true;
    }
    if (ONE_BASED_NUMERIC_LOCATOR_PREFIXES.has(prefix) && isValidNumericRange(body, 1)) {
        return true;
    }
    if (TIMECODE_LOCATOR_PREFIXES.has(prefix) && isValidTimecodeRange(body)) {
        return true;
    }
    if (UUID_LOCATOR_PREFIXES.has(prefix) && UUID_REGEX.test(body)) {
        return true;
    }
    return false;
}

/**
 * Validates that `EvidencePassageRef` contains strictly a structured positional locator
 * (segment ID, character/byte offsets, line/cell range, timecode/ms range, or UUID)
 * with no whitespace, control characters, quotes, or free-text prose.
 */
export function IsValidEvidencePassageRef(raw: string): boolean {
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_EVIDENCE_PASSAGE_REF_LENGTH) {
        return false;
    }
    if (CONTROL_OR_WHITESPACE_REGEX.test(raw)) {
        return false;
    }
    if (UUID_REGEX.test(raw) || isValidTimecodeRange(raw)) {
        return true;
    }
    const parts = raw.split(/[;,]/);
    if (parts.length === 0 || parts.length > MAX_EVIDENCE_PASSAGE_REF_SEGMENTS) {
        return false;
    }
    return parts.every(isValidPositionalToken);
}

/**
 * Target, proposal, grouping, and provenance fields that are strictly immutable after create
 * for all non-system callers.
 */
const IMMUTABLE_PROPOSAL_FIELDS = [
    'SuggestedValue',
    'Source',
    'Confidence',
    'LinkedEntityID',
    'LinkedRecordID',
    'AnchorType',
    'AnchorKey',
    'SuggestionGroupID',
    'EvidenceEntityID',
    'EvidenceRecordID',
    'EvidencePassageRef',
    'AIPromptRunID',
] as const;

/**
 * Resolution and undo lifecycle fields that are exclusively written by server-side
 * `OnAccept`, `OnReject`, `OnSupersede`, and `OnUndo` handlers — never directly by clients.
 */
const SERVER_ONLY_LIFECYCLE_FIELDS = [
    'PreviousValue',
    'AppliedAt',
    'AppliedByUserID',
    'UndoneAt',
    'UndoneByUserID',
    'IsResolved',
    'ResolvedByUserID',
    'ResolvedAt',
] as const;

/**
 * Complete set of governed fields on `MJ: Field Suggestions` (including inherited anchor,
 * type, ownership, and lifecycle columns) that must never be populated via deferred
 * `TransactionGroup` `'Use'` variables after validation runs.
 */
const TRANSACTION_VARIABLE_GUARDED_FIELDS: readonly string[] = [
    'ID',
    'Outcome',
    'UserID',
    'TypeID',
    'CommentTypeID',
    'AnchorMetadata',
    ...IMMUTABLE_PROPOSAL_FIELDS,
    ...SERVER_ONLY_LIFECYCLE_FIELDS,
];

interface PromptRunOwnershipRow {
    ID: string;
    UserID: string | null;
    AgentID: string | null;
}

interface ExistingGroupMemberRow {
    ID: string;
    LinkedEntityID: string | null;
    LinkedRecordID: string | null;
    UserID: string | null;
    Outcome: MJFieldSuggestionEntity['Outcome'];
}

/**
 * Server-side `MJ: Field Suggestions` entity subclass.
 *
 * Coordinates the 2-level IS-A chain (`FieldSuggestion -> Comment -> Conversation`) with
 * {@link CommentTypeDriver} (`FieldSuggestionCommentDriver`):
 * - Stamps `TypeID = COMMENT`, `CommentTypeID = FIELD_SUGGESTION`, `AnchorType = 'Field'`, and
 *   authoritative server-side `Source` on new records.
 * - Enforces create-time provenance and grouping invariants: polymorphic evidence pair and
 *   read-access checks, opaque `EvidencePassageRef`, `AIPromptRunID` user/agent ownership, and
 *   same-record / same-author `SuggestionGroupID` membership.
 * - Prevents post-create mutation of all target, proposal, grouping, and provenance fields, and
 *   blocks direct client writes to server-managed resolution/apply/undo lifecycle fields.
 * - Routes `Outcome` transitions (`null -> 'Accepted' | 'Auto Applied' | 'Rejected' | 'Superseded'`
 *   and `'Accepted' | 'Auto Applied' -> 'Undone'`) through {@link CommentTypeDriver} inside an
 *   atomic `BeginEntityTransaction()` scope for record-mutating transitions (`Accepted`,
 *   `Auto Applied`, and `Undone`).
 * - Allows multiple pending suggestions to coexist on the same field (coalesced by the UI) while
 *   `FieldSuggestionPostSaveHook` continues superseding pending suggestions when the target field
 *   is modified directly or via accept.
 */
@RegisterClass(BaseEntity, 'MJ: Field Suggestions')
export class MJFieldSuggestionEntityServer extends MJFieldSuggestionEntity {
    private createGovernanceValidatedInSave = false;

    public override async Load(ID: string, EntityRelationshipsToLoad?: string[]): Promise<boolean> {
        return this.InnerLoad(CompositeKey.FromID(ID), EntityRelationshipsToLoad);
    }

    public override async InnerLoad(compositeKey: CompositeKey, EntityRelationshipsToLoad?: string[]): Promise<boolean> {
        if (!(await super.InnerLoad(compositeKey, EntityRelationshipsToLoad))) {
            return false;
        }
        return EnforceConversationEntityRecordReadAccess(this, 'MJ: Field Suggestions');
    }

    public override Validate(): ValidationResult {
        const result = super.Validate();
        const driver = this.resolveCommentTypeDriverSync();
        if (driver?.Validate) {
            const maybePromise = driver.Validate(this, result, this.ContextCurrentUser ?? null);
            if (maybePromise instanceof Promise) {
                maybePromise.catch((err) => {
                    LogError(
                        `MJFieldSuggestionEntityServer: async driver Validate rejected during synchronous Validate(): ${
                            err instanceof Error ? err.message : String(err)
                        }`
                    );
                });
                const msg =
                    'Field suggestion comment-type driver returned an asynchronous Promise during synchronous Validate(); call ValidateAsync() or Save() instead.';
                LogError(msg);
                result.Success = false;
                result.Errors.push(
                    new ValidationErrorInfo('ID', msg, this.ID, ValidationErrorType.Failure)
                );
            }
        }
        const provider =
            (this.ProviderToUse as unknown as IMetadataProvider | null) ?? Metadata.Provider;
        const contextUser = this.resolveActorUser(provider);
        this.validateSyncGovernanceInvariants(result, contextUser);
        return result;
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        const driver = await this.resolveCommentTypeDriver();
        if (driver?.Validate) {
            await driver.Validate(this, result, this.ContextCurrentUser ?? null);
        }
        const provider =
            (this.ProviderToUse as unknown as IMetadataProvider | null) ?? Metadata.Provider;
        const contextUser = this.resolveActorUser(provider);
        this.validateSyncGovernanceInvariants(result, contextUser);
        if (!this.IsSaved && result.Success && !this.createGovernanceValidatedInSave) {
            const asyncError = await this.validateCreateGovernanceAsync(provider, contextUser);
            if (asyncError) {
                result.Success = false;
                result.Errors.push(
                    new ValidationErrorInfo(asyncError.fieldName, asyncError.message, null, ValidationErrorType.Failure)
                );
            }
        }
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const wasNew = !this.IsSaved;
        const provider =
            (this.ProviderToUse as unknown as IMetadataProvider | null) ?? Metadata.Provider;
        const contextUser = this.resolveActorUser(provider);
        if (!options?.ReplayOnly && provider?.ProviderType === 'Database' && !contextUser) {
            this.recordSaveDenied('An authenticated user context is required to save a field suggestion.');
            return false;
        }
        const isSystem = WellKnownUserSource.Instance.IsSystemUser(contextUser);

        if (!this.TypeID || (!wasNew ? false : UUIDsEqual(this.TypeID, BUILT_IN_CONVERSATION_TYPE_IDS.CHAT))) {
            this.TypeID =
                ConversationEngine.Instance.ResolveConversationTypeID(CONVERSATION_TYPE_CODES.COMMENT) ??
                BUILT_IN_CONVERSATION_TYPE_IDS.COMMENT;
        }
        const fieldSuggestionTypeId =
            ConversationEngine.Instance.ResolveCommentTypeID(COMMENT_TYPE_CODES.FIELD_SUGGESTION) ??
            BUILT_IN_COMMENT_TYPE_IDS.FIELD_SUGGESTION;
        if (!this.CommentTypeID || UUIDsEqual(this.CommentTypeID, BUILT_IN_COMMENT_TYPE_IDS.COMMENT)) {
            this.CommentTypeID = fieldSuggestionTypeId;
        }
        if (!this.AnchorType) {
            this.AnchorType = 'Field';
        }
        this.normalizeAnchorKeyToCanonicalFieldName();

        // Stamp authoritative Source and trusted SuggestionGroupID on create from server execution context.
        if (wasNew && !options?.ReplayOnly) {
            this.stampAuthoritativeSource(isSystem);
            const trustedGroupId = GetTrustedSuggestionGroupID();
            if (trustedGroupId && !this.SuggestionGroupID) {
                this.SuggestionGroupID = trustedGroupId;
            }
        }

        const driver = await this.resolveCommentTypeDriver();

        const outcomeField =
            typeof this.GetFieldByName === 'function' ? this.GetFieldByName('Outcome') : undefined;
        const prevOutcome = (wasNew ? null : outcomeField?.OldValue ?? null) as MJFieldSuggestionEntity['Outcome'];
        const nextOutcome = this.Outcome;

        if (!options?.ReplayOnly) {
            // 0. Block deferred TransactionGroup 'Use' variables on governed fields across the IS-A chain
            //    (TransactionGroup.Submit assigns 'Use' variables after Validate()/Save() have passed).
            if (!isSystem) {
                const variableField = this.findGuardedTransactionVariableField();
                if (variableField) {
                    this.recordSaveDenied(
                        `Field '${variableField}' on a field suggestion cannot be assigned via a TransactionVariable.`
                    );
                    return false;
                }
            }

            // 1. Block direct client writes to server-managed lifecycle/resolution fields.
            if (!isSystem && !IsSuggestionSupersedeInFlight(this.ID)) {
                const forgedLifecycleField = this.findForgedLifecycleField(wasNew);
                if (forgedLifecycleField) {
                    this.recordSaveDenied(
                        `Field '${forgedLifecycleField}' is managed exclusively by server-side suggestion disposition handlers and cannot be set directly.`
                    );
                    return false;
                }
            }

            // 2. Enforce strict immutability of target, proposal, grouping, and provenance fields after create.
            if (!wasNew && !isSystem) {
                const mutatedProposalField = IMMUTABLE_PROPOSAL_FIELDS.find(
                    (fieldName) =>
                        typeof this.GetFieldByName === 'function' &&
                        this.GetFieldByName(fieldName)?.Dirty === true
                );
                if (mutatedProposalField) {
                    this.recordSaveDenied(
                        `Field '${mutatedProposalField}' on a field suggestion is immutable after creation.`
                    );
                    return false;
                }
            }

            // 3. Enforce strict Outcome state machine.
            const transitionError = this.validateOutcomeTransition(wasNew, prevOutcome, nextOutcome, isSystem);
            if (transitionError) {
                this.recordSaveDenied(transitionError);
                return false;
            }

            // 4. Enforce create-time provenance, evidence, and grouping invariants before any side effects.
            if (wasNew) {
                const syncErrors = new ValidationResult();
                syncErrors.Success = true;
                this.validateSyncGovernanceInvariants(syncErrors, contextUser);
                if (!syncErrors.Success && syncErrors.Errors.length > 0) {
                    this.recordSaveDenied(syncErrors.Errors[0].Message);
                    return false;
                }
                const asyncError = await this.validateCreateGovernanceAsync(provider, contextUser);
                if (asyncError) {
                    this.recordSaveDenied(asyncError.message);
                    return false;
                }
                this.createGovernanceValidatedInSave = true;
            }
        }

        try {
            // 5. Record-mutating Outcome transitions run atomically inside BeginEntityTransaction().
            const isApplyingTransition =
                !options?.ReplayOnly &&
                prevOutcome !== nextOutcome &&
                (nextOutcome === 'Accepted' || nextOutcome === 'Auto Applied');

            if (isApplyingTransition) {
                return await this.saveWithTransactionalDriverHook(
                    provider,
                    contextUser,
                    options,
                    'accept',
                    async (commentParent) => {
                        await driver.OnAccept({
                            Provider: provider,
                            ContextUser: contextUser,
                            Comment: commentParent,
                            ExtensionEntity: this,
                        });
                    }
                );
            }

            const isUndoTransition =
                !options?.ReplayOnly &&
                prevOutcome !== nextOutcome &&
                nextOutcome === 'Undone';

            if (isUndoTransition) {
                return await this.saveWithTransactionalDriverHook(
                    provider,
                    contextUser,
                    options,
                    'undo',
                    async (commentParent) => {
                        await driver.OnUndo({
                            Provider: provider,
                            ContextUser: contextUser,
                            Comment: commentParent,
                            ExtensionEntity: this,
                        });
                    }
                );
            }

            // 6. Non-record-mutating dispositions (Rejected, Superseded).
            let dispositionInFlight = false;
            if (prevOutcome !== nextOutcome && nextOutcome !== null && !options?.ReplayOnly) {
                const commentParent = this.extractCommentParent();
                BeginSuggestionDispositionInFlight(this.ID);
                dispositionInFlight = true;
                try {
                    if (nextOutcome === 'Rejected') {
                        await driver.OnReject({
                            Provider: provider,
                            ContextUser: contextUser,
                            Comment: commentParent,
                            ExtensionEntity: this,
                        });
                    } else if (nextOutcome === 'Superseded') {
                        await driver.OnSupersede({
                            Provider: provider,
                            ContextUser: contextUser,
                            Comment: commentParent,
                            ExtensionEntity: this,
                        });
                    }
                } catch (err) {
                    EndSuggestionDispositionInFlight(this.ID);
                    const message = err instanceof Error ? err.message : String(err);
                    this.recordSaveDenied(message);
                    return false;
                }
            }

            try {
                return await super.Save(options);
            } finally {
                if (dispositionInFlight) {
                    EndSuggestionDispositionInFlight(this.ID);
                }
            }
        } finally {
            this.createGovernanceValidatedInSave = false;
        }
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const provider =
            (this.ProviderToUse as unknown as IMetadataProvider | null) ?? Metadata.Provider;
        const contextUser = this.resolveActorUser(provider);
        if (provider?.ProviderType === 'Database' && !contextUser) {
            this.recordDeleteDenied('An authenticated user context is required to delete a field suggestion.');
            return false;
        }
        const isSystemOrOwner =
            WellKnownUserSource.Instance.IsSystemUser(contextUser) || contextUser?.Type === 'Owner';
        const isAuthor = Boolean(contextUser && this.UserID && UUIDsEqual(contextUser.ID, this.UserID));
        if (!isSystemOrOwner && !isAuthor) {
            this.recordDeleteDenied('Only the author or a system administrator may delete a field suggestion.');
            return false;
        }
        return super.Delete(options);
    }

    /**
     * Resolves the acting user without ever falling back to `provider.CurrentUser` on a
     * server-side `Database` provider (where `CurrentUser` may be a privileged bootstrap account).
     */
    private resolveActorUser(provider: IMetadataProvider | null | undefined): UserInfo | null {
        if (this.ContextCurrentUser) {
            return this.ContextCurrentUser;
        }
        if (provider?.ProviderType === 'Database') {
            return null;
        }
        return provider?.CurrentUser ?? null;
    }

    private extractCommentParent(): MJCommentEntity | null {
        return this.ISAParent && this.ISAParent.EntityInfo?.Name === 'MJ: Comments'
            ? (this.ISAParent as MJCommentEntity)
            : null;
    }

    private async saveWithTransactionalDriverHook(
        provider: IMetadataProvider,
        _contextUser: UserInfo | null,
        options: EntitySaveOptions | undefined,
        kind: 'accept' | 'undo',
        runHook: (commentParent: MJCommentEntity | null) => Promise<void>
    ): Promise<boolean> {
        const commentParent = this.extractCommentParent();
        const txProvider = this.ProviderToUse as EntityTransactionCapableProvider | null;
        const txScope =
            txProvider?.SupportsEntityTransactions === true &&
            typeof txProvider.BeginEntityTransaction === 'function'
                ? await txProvider.BeginEntityTransaction()
                : null;

        if (kind === 'accept') {
            BeginSuggestionAcceptInFlight(this.ID);
        } else {
            BeginSuggestionUndoInFlight(this.ID);
        }

        try {
            await runHook(commentParent);
            const saved = await super.Save(options);
            if (!saved) {
                await txScope?.Rollback();
                return false;
            }
            await txScope?.Commit();
            return true;
        } catch (err) {
            await txScope?.Rollback().catch((rollbackErr: unknown) => {
                LogError(
                    `MJFieldSuggestionEntityServer: failed to roll back ${kind} transaction for suggestion '${this.ID}': ${
                        rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)
                    }`
                );
            });
            const message = err instanceof Error ? err.message : String(err);
            this.recordSaveDenied(message);
            return false;
        } finally {
            if (kind === 'accept') {
                EndSuggestionAcceptInFlight(this.ID);
            } else {
                EndSuggestionUndoInFlight(this.ID);
            }
        }
    }

    private stampAuthoritativeSource(isSystem: boolean): void {
        const trustedSource = GetTrustedSuggestionSource();
        if (trustedSource) {
            this.Source = trustedSource;
            return;
        }
        const activeAgentId = AgentUserPolicyEngine.Instance.GetActiveExecutingAgentID();
        if (activeAgentId) {
            this.Source = 'Agent';
            return;
        }
        if (isSystem) {
            if (!this.Source) {
                this.Source = 'System';
            }
            return;
        }
        this.Source = 'Person';
    }

    private findForgedLifecycleField(wasNew: boolean): string | null {
        if (wasNew) {
            if (this.PreviousValue !== null && this.PreviousValue !== undefined) return 'PreviousValue';
            if (this.AppliedAt != null) return 'AppliedAt';
            if (this.AppliedByUserID != null) return 'AppliedByUserID';
            if (this.UndoneAt != null) return 'UndoneAt';
            if (this.UndoneByUserID != null) return 'UndoneByUserID';
            if (this.IsResolved === true) return 'IsResolved';
            if (this.ResolvedByUserID != null) return 'ResolvedByUserID';
            if (this.ResolvedAt != null) return 'ResolvedAt';
            return null;
        }
        if (typeof this.GetFieldByName !== 'function') {
            return null;
        }
        for (const fieldName of SERVER_ONLY_LIFECYCLE_FIELDS) {
            if (this.GetFieldByName(fieldName)?.Dirty === true) {
                return fieldName;
            }
        }
        return null;
    }

    private validateOutcomeTransition(
        wasNew: boolean,
        prevOutcome: MJFieldSuggestionEntity['Outcome'],
        nextOutcome: MJFieldSuggestionEntity['Outcome'],
        isSystem: boolean
    ): string | null {
        const activeAgentId = AgentUserPolicyEngine.Instance.GetActiveExecutingAgentID();

        if (wasNew) {
            if (nextOutcome === null || nextOutcome === undefined) {
                return null;
            }
            if (nextOutcome === 'Auto Applied') {
                if (IsTrustedSuggestionAutoApplyActive(this) || isSystem) {
                    return null;
                }
                return "Field suggestion Outcome 'Auto Applied' requires server-trusted auto-apply policy evaluation.";
            }
            if (isSystem) {
                return null;
            }
            return `New field suggestions must start pending (Outcome = null), not '${nextOutcome}'.`;
        }

        if (prevOutcome === nextOutcome) {
            return null;
        }

        if (prevOutcome === null) {
            if (nextOutcome === 'Accepted') {
                // Security invariant: an executing agent may NEVER accept a pending field
                // suggestion directly as 'Accepted' (even under SystemUser), which would bypass
                // auto-apply policy and fabricate human approval in the audit trail.
                if (activeAgentId) {
                    return "Executing agents cannot accept field suggestions directly; 'Accepted' requires explicit human action (autonomous writes must satisfy auto-apply policy as 'Auto Applied').";
                }
                return null;
            }
            if (nextOutcome === 'Rejected' || nextOutcome === 'Superseded') {
                return null;
            }
            if (nextOutcome === 'Auto Applied') {
                if (IsTrustedSuggestionAutoApplyActive(this) || isSystem) {
                    return null;
                }
                return "Field suggestion Outcome 'Auto Applied' requires server-trusted auto-apply policy evaluation.";
            }
            return `Field suggestion Outcome cannot transition from pending to '${nextOutcome ?? 'null'}'.`;
        }

        if ((prevOutcome === 'Accepted' || prevOutcome === 'Auto Applied') && nextOutcome === 'Undone') {
            return null;
        }

        return `Field suggestion Outcome is already '${prevOutcome}' and cannot be changed to '${nextOutcome ?? 'null'}'.`;
    }

    /**
     * Checks `this` and any IS-A ancestors/descendants (`ISAParent`, `RootEntity`, `ISAChild`)
     * for deferred `TransactionGroup` `'Use'` variables targeting governed field-suggestion fields.
     */
    private findGuardedTransactionVariableField(): string | null {
        return FindTransactionVariableFieldInISAChain(this, TRANSACTION_VARIABLE_GUARDED_FIELDS);
    }

    private validateSyncGovernanceInvariants(result: ValidationResult, contextUser: UserInfo | null): void {
        const isSystem = WellKnownUserSource.Instance.IsSystemUser(contextUser);
        if (!isSystem) {
            const variableField = this.findGuardedTransactionVariableField();
            if (variableField) {
                result.Success = false;
                result.Errors.push(
                    new ValidationErrorInfo(
                        variableField,
                        `Field '${variableField}' on a field suggestion cannot be assigned via a TransactionVariable.`,
                        null,
                        ValidationErrorType.Failure
                    )
                );
            }
        }

        const groupId = this.SuggestionGroupID;
        if (groupId !== null && groupId !== undefined && groupId.length > 0) {
            const trimmedGroupId = groupId.trim();
            if (trimmedGroupId.length === 0 || !UUID_REGEX.test(trimmedGroupId)) {
                result.Success = false;
                result.Errors.push(
                    new ValidationErrorInfo(
                        'SuggestionGroupID',
                        'SuggestionGroupID must be a valid UUID when specified.',
                        groupId,
                        ValidationErrorType.Failure
                    )
                );
            } else if (!this.IsSaved && !isSystem) {
                const trustedGroupId = GetTrustedSuggestionGroupID();
                if (!trustedGroupId) {
                    result.Success = false;
                    result.Errors.push(
                        new ValidationErrorInfo(
                            'SuggestionGroupID',
                            "Field 'SuggestionGroupID' is server-stamped and cannot be set directly by untrusted clients.",
                            groupId,
                            ValidationErrorType.Failure
                        )
                    );
                } else if (!UUIDsEqual(trustedGroupId, trimmedGroupId)) {
                    result.Success = false;
                    result.Errors.push(
                        new ValidationErrorInfo(
                            'SuggestionGroupID',
                            "Field 'SuggestionGroupID' does not match the active server-stamped suggestion group.",
                            groupId,
                            ValidationErrorType.Failure
                        )
                    );
                }
            }
        }

        const isFieldDirty = (fieldName: string): boolean =>
            typeof this.GetFieldByName === 'function' && this.GetFieldByName(fieldName)?.Dirty === true;
        const shouldValidateEvidence =
            !this.IsSaved ||
            isFieldDirty('EvidenceEntityID') ||
            isFieldDirty('EvidenceRecordID') ||
            isFieldDirty('EvidencePassageRef');

        if (shouldValidateEvidence) {
            const hasEvidenceEntity = Boolean(this.EvidenceEntityID && this.EvidenceEntityID.trim().length > 0);
            const hasEvidenceRecord = Boolean(this.EvidenceRecordID && this.EvidenceRecordID.trim().length > 0);
            if (hasEvidenceEntity !== hasEvidenceRecord) {
                result.Success = false;
                result.Errors.push(
                    new ValidationErrorInfo(
                        hasEvidenceEntity ? 'EvidenceRecordID' : 'EvidenceEntityID',
                        'EvidenceEntityID and EvidenceRecordID must either both be specified or both be null.',
                        hasEvidenceEntity ? this.EvidenceRecordID : this.EvidenceEntityID,
                        ValidationErrorType.Failure
                    )
                );
            }

            const passageRef = this.EvidencePassageRef;
            if (passageRef !== null && passageRef !== undefined && passageRef.length > 0) {
                if (!IsValidEvidencePassageRef(passageRef)) {
                    result.Success = false;
                    result.Errors.push(
                        new ValidationErrorInfo(
                            'EvidencePassageRef',
                            `EvidencePassageRef must be a structured positional locator only (e.g. seg:4, char:0-120, ms:12000-18500, 00:00:57-00:01:15, L12-L18, or UUID; at most ${MAX_EVIDENCE_PASSAGE_REF_LENGTH} characters) and must not contain free text or quoted prose.`,
                            passageRef,
                            ValidationErrorType.Failure
                        )
                    );
                } else if (!hasEvidenceEntity || !hasEvidenceRecord) {
                    result.Success = false;
                    result.Errors.push(
                        new ValidationErrorInfo(
                            'EvidencePassageRef',
                            'EvidencePassageRef requires both EvidenceEntityID and EvidenceRecordID to be specified.',
                            passageRef,
                            ValidationErrorType.Failure
                        )
                    );
                }
            }
        }

        const promptRunId = this.AIPromptRunID;
        if (
            promptRunId !== null &&
            promptRunId !== undefined &&
            promptRunId.length > 0 &&
            (promptRunId.trim().length === 0 || !UUID_REGEX.test(promptRunId.trim()))
        ) {
            result.Success = false;
            result.Errors.push(
                new ValidationErrorInfo(
                    'AIPromptRunID',
                    'AIPromptRunID must be a valid UUID when specified.',
                    promptRunId,
                    ValidationErrorType.Failure
                )
            );
        }
    }

    private async validateCreateGovernanceAsync(
        provider: IMetadataProvider | null | undefined,
        contextUser: UserInfo | null
    ): Promise<{ fieldName: string; message: string } | null> {
        if (!provider) {
            return null;
        }
        const isSystem = WellKnownUserSource.Instance.IsSystemUser(contextUser);

        // 1. Polymorphic evidence reference validation (entity exists + caller can read record)
        if (this.EvidenceEntityID && this.EvidenceRecordID) {
            const evidenceEntityInfo =
                (typeof provider.EntityByID === 'function'
                    ? provider.EntityByID(this.EvidenceEntityID)
                    : undefined) ??
                provider.Entities?.find((e) => UUIDsEqual(e.ID, this.EvidenceEntityID)) ??
                null;
            if (!evidenceEntityInfo) {
                return {
                    fieldName: 'EvidenceEntityID',
                    message: `EvidenceEntityID '${this.EvidenceEntityID}' does not reference a valid entity.`,
                };
            }
            if (!isSystem && provider.ProviderType === 'Database' && contextUser) {
                const access = await UserCanReadLinkedRecord(
                    provider,
                    contextUser,
                    this.EvidenceEntityID,
                    this.EvidenceRecordID
                );
                if (!access.Allowed) {
                    return {
                        fieldName: 'EvidenceRecordID',
                        message:
                            access.Reason ??
                            'You do not have read access to the referenced evidence record.',
                    };
                }
            }
        }

        // 2. AIPromptRunID ownership validation
        const trimmedPromptRunId = this.AIPromptRunID?.trim() ?? '';
        if (trimmedPromptRunId.length > 0 && !isSystem && provider.ProviderType === 'Database') {
            if (!contextUser) {
                return {
                    fieldName: 'AIPromptRunID',
                    message: 'An authenticated user is required to link an AIPromptRunID.',
                };
            }
            const rv = RunView.FromMetadataProvider(provider);
            const runRes = await rv.RunView<PromptRunOwnershipRow>(
                {
                    EntityName: 'MJ: AI Prompt Runs',
                    ExtraFilter: `ID='${EscapeSQLString(trimmedPromptRunId)}'`,
                    Fields: ['ID', 'UserID', 'AgentID'],
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                contextUser
            );
            if (!runRes.Success || !Array.isArray(runRes.Results) || runRes.Results.length === 0) {
                return {
                    fieldName: 'AIPromptRunID',
                    message: `Referenced AIPromptRunID '${this.AIPromptRunID}' was not found or is not accessible to the current user.`,
                };
            }
            const promptRun = runRes.Results[0];
            const activeAgentId = AgentUserPolicyEngine.Instance.GetActiveExecutingAgentID();
            if (promptRun.UserID && !UUIDsEqual(promptRun.UserID, contextUser.ID)) {
                return {
                    fieldName: 'AIPromptRunID',
                    message: 'Referenced AIPromptRunID belongs to a different user.',
                };
            }
            if (activeAgentId && promptRun.AgentID && !UUIDsEqual(promptRun.AgentID, activeAgentId)) {
                return {
                    fieldName: 'AIPromptRunID',
                    message: 'Referenced AIPromptRunID belongs to a different agent run.',
                };
            }
            if (!promptRun.UserID && !(activeAgentId && promptRun.AgentID && UUIDsEqual(promptRun.AgentID, activeAgentId))) {
                return {
                    fieldName: 'AIPromptRunID',
                    message: 'Referenced AIPromptRunID is not owned by the current user or executing agent run.',
                };
            }
        }

        // 3. SuggestionGroupID global integrity invariant (same-record, same-author, open group).
        // System read justified: unreachable by untrusted client saves (blocked earlier in
        // validateSyncGovernanceInvariants). Required so a trusted server group scope cannot
        // collide across RLS/FLS boundaries with an existing group owned by another user or
        // targeting a hidden record/field. Reads only structural metadata columns and returns
        // zero row data; cross-user collisions return a uniform non-oracle refusal.
        const trimmedGroupId = this.SuggestionGroupID?.trim() ?? '';
        if (trimmedGroupId.length > 0 && provider.ProviderType === 'Database') {
            const systemUser =
                (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? contextUser ?? undefined;
            if (!systemUser) {
                return {
                    fieldName: 'SuggestionGroupID',
                    message: 'Unable to verify SuggestionGroupID membership without a valid query user.',
                };
            }
            const rv = RunView.FromMetadataProvider(provider);
            const existingRes = await rv.RunView<ExistingGroupMemberRow>(
                {
                    EntityName: 'MJ: Field Suggestions',
                    ExtraFilter: `SuggestionGroupID='${EscapeSQLString(trimmedGroupId)}'`,
                    Fields: ['ID', 'LinkedEntityID', 'LinkedRecordID', 'UserID', 'Outcome'],
                    ResultType: 'simple',
                },
                systemUser
            );
            if (!existingRes.Success) {
                return {
                    fieldName: 'SuggestionGroupID',
                    message: `Failed to verify SuggestionGroupID membership: ${existingRes.ErrorMessage ?? 'unknown error'}.`,
                };
            }
            const members = Array.isArray(existingRes.Results) ? existingRes.Results : [];
            if (members.length > 0) {
                const targetEntityInfo =
                    (this.LinkedEntityID && typeof provider.EntityByID === 'function'
                        ? provider.EntityByID(this.LinkedEntityID)
                        : undefined) ??
                    provider.Entities?.find((e) => UUIDsEqual(e.ID, this.LinkedEntityID)) ??
                    null;
                const allowedEntityIds = new Set(
                    CollectISAFamilyEntityIds(targetEntityInfo, this.LinkedEntityID).map((id) => NormalizeUUID(id))
                );
                const allowedRecordIds = new Set(
                    BuildLinkedRecordIdCandidates(targetEntityInfo, this.LinkedRecordID ?? '').map((r) => r.toLowerCase())
                );

                for (const member of members) {
                    if (this.ID && UUIDsEqual(member.ID, this.ID)) {
                        continue;
                    }
                    // Check cross-user / null-author ownership BEFORE record/outcome checks and return
                    // a uniform non-oracle refusal so hidden group state or target-record identity never leaks.
                    if (!isSystem && contextUser && (!member.UserID || !UUIDsEqual(member.UserID, contextUser.ID))) {
                        return {
                            fieldName: 'SuggestionGroupID',
                            message: 'SuggestionGroupID is not available for this record and user.',
                        };
                    }
                    const memberEntityNorm = member.LinkedEntityID ? NormalizeUUID(member.LinkedEntityID) : '';
                    const memberRecordNorm = (member.LinkedRecordID ?? '').trim().toLowerCase();
                    if (!allowedEntityIds.has(memberEntityNorm) || !allowedRecordIds.has(memberRecordNorm)) {
                        return {
                            fieldName: 'SuggestionGroupID',
                            message:
                                'All field suggestions sharing a SuggestionGroupID must target the same entity record.',
                        };
                    }
                    if (!isSystem && contextUser && member.Outcome !== null) {
                        return {
                            fieldName: 'SuggestionGroupID',
                            message: 'Cannot add suggestions to a SuggestionGroupID that has already been disposed.',
                        };
                    }
                }
            }
        }

        return null;
    }

    private normalizeAnchorKeyToCanonicalFieldName(): void {
        const rawKey = this.AnchorKey?.trim();
        if (!rawKey || !this.LinkedEntityID) {
            return;
        }
        const provider =
            (this.ProviderToUse as unknown as IMetadataProvider | null) ?? Metadata.Provider;
        const targetEntityInfo =
            (typeof provider?.EntityByID === 'function'
                ? provider.EntityByID(this.LinkedEntityID)
                : undefined) ??
            provider?.Entities?.find((e) => UUIDsEqual(e.ID, this.LinkedEntityID)) ??
            null;
        if (!targetEntityInfo) {
            return;
        }
        const matched = targetEntityInfo.Fields.find(
            (f) => f.Name.toLowerCase() === rawKey.toLowerCase()
        );
        if (matched && matched.Name !== this.AnchorKey) {
            this.AnchorKey = matched.Name;
        }
    }

    private resolveCommentTypeDriverSync(): CommentTypeDriver {
        const commentType = this.CommentTypeID
            ? ConversationEngine.Instance.CommentTypeByID(this.CommentTypeID)
            : undefined;
        const driverClassName = commentType?.DriverClass?.trim() || 'FieldSuggestionCommentDriver';
        const instance = MJGlobal.Instance.ClassFactory.CreateInstance<CommentTypeDriver>(
            CommentTypeDriver,
            driverClassName
        );
        return instance ?? new FieldSuggestionCommentDriver();
    }

    private async resolveCommentTypeDriver(): Promise<CommentTypeDriver> {
        if (this.ISAParent && typeof this.ISAParent.ResolveSubtypeDriver === 'function') {
            const parentDriver = await this.ISAParent.ResolveSubtypeDriver();
            if (parentDriver instanceof CommentTypeDriver) {
                return parentDriver;
            }
        }
        return this.resolveCommentTypeDriverSync();
    }

    private recordSaveDenied(message: string): void {
        const entry = new BaseEntityResult();
        entry.Success = false;
        entry.Type = this.IsSaved ? 'update' : 'create';
        entry.Message = message;
        entry.StartedAt = new Date();
        entry.EndedAt = new Date();
        this.RegisterResultHistoryEntry(entry);
    }

    private recordDeleteDenied(message: string): void {
        const entry = new BaseEntityResult();
        entry.Success = false;
        entry.Type = 'delete';
        entry.Message = message;
        entry.StartedAt = new Date();
        entry.EndedAt = new Date();
        this.RegisterResultHistoryEntry(entry);
    }
}
