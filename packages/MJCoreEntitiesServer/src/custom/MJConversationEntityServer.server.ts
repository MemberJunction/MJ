import {
    BaseEntity,
    BaseEntityResult,
    CompositeKey,
    EntityDeleteOptions,
    EntitySaveOptions,
    IEntityDataProvider,
    IMetadataProvider,
    LogError,
    RunInEntityTransaction,
    RunView,
    RunViewParams,
    UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
    WellKnownUserSource
} from '@memberjunction/core';
import { EscapeSQLString, RegisterClass, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    BUILT_IN_CONVERSATION_TYPE_IDS,
    CONVERSATIONS_RESOURCE_TYPE_ID,
    CONVERSATION_TYPE_CODES,
    CanonicalizeConversationAdditionalData,
    ConversationEngine,
    IsConversationHiddenByFieldSecurity,
    IsInheritingFolderAccess,
    IsInheritingFolderAccessInSQL,
    MAX_BRANCH_DEPTH,
    MJConversationEntity,
    MergeRestrictedFieldsIntoAnchorMetadata,
    ParseConversationAnchorMetadata,
    ResourcePermissionEngine,
    UserCanReadLinkedRecord,
    UserMayDeleteConversation
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
    CheckAnonymousOwnershipKeyChange,
    IsSetByTransactionVariableInISAChain,
} from './anonymousOwnershipKeyGuard';
import {
    IsSuggestionAcceptInFlight,
    IsSuggestionDispositionInFlight,
    IsSuggestionUndoInFlight,
} from './ConversationAndCommentDrivers';
import {
    MarkInternalConversationSecurityQuery,
    UserCanReadConversation,
    type ConversationSecurityRow
} from './ConversationReadSecurityHook';

/**
 * Server-side `MJ: Conversations` entity.
 *
 * 1. Keeps `ExternalID` — the scope identity an anonymous visitor's realtime session is owned through — out
 *    of an anonymous visitor's reach once the conversation exists. See {@link CheckAnonymousOwnershipKeyChange}.
 * 2. Keeps who a conversation belongs to in the server's hands, and who it is shared with in its owner's: see
 *    {@link checkOwnerChange} and {@link checkOwnerOnlyChange}. A message with no `UserID` counts as the
 *    owner's, so an owner change would re-attribute every such message. Uses the synchronous `Validate()` so
 *    the rules run on every save, like `MJAIAgentSessionEntityServer`.
 * 3. Saves `AdditionalData` as compact JSON when it holds an object, so the stored text always uses the spelling
 *    the conversation list's SQL filter matches (`INHERIT_FOLDER_ACCESS_SQL_CLAUSE`), and refuses a value the filter
 *    and the parser would still read differently: see {@link checkInheritanceReadingsAgree}.
 * 4. Enforces Row-Level Security (RLS) and Field-Level Security (FLS) on anchored conversations
 *    (`LinkedEntityID` + `LinkedRecordID` / `AnchorType`):
 *    - Verifies the saving user can read the linked record (`UserCanReadLinkedRecord`).
 *    - Verifies the saving user is not denied Read access on the anchored field or `restrictedFields`
 *      (`IsConversationHiddenByFieldSecurity`).
 *    - When `AnchorType === 'Field'` targets an FLS-governed field (`HasFieldPermissions === true`),
 *      automatically stamps that canonical field name into `AnchorMetadataObject.restrictedFields`.
 * 5. Enforces who may delete a conversation for everyone: the owner, an Owner-level grantee, or a user in the
 *    Developer or Integration role ({@link UserMayDeleteConversation}). The entity permission lets any UI user
 *    delete conversations, and a row-level rule like this cannot be expressed there, so this override is the
 *    boundary; the client checks only shape the UI. Refusals return `false` and record a `BaseEntityResult`, as
 *    `MJListEntityServer.Delete` does.
 */
class ConversationDeleteRollbackError extends Error {
    constructor() {
        super('Conversation delete aborted; rolling back child side-question deletes.');
    }
}

/** Converts a `BaseEntity.ProviderToUse` handle to `IMetadataProvider` when available. */
function toMetadataProvider(provider: IEntityDataProvider | null | undefined): IMetadataProvider | undefined {
    return provider ? (provider as Partial<IMetadataProvider> as IMetadataProvider) : undefined;
}

/** Resolves the provider-scoped ConversationEngine instance when available, falling back to the default singleton. */
function conversationEngineFor(provider: IMetadataProvider | undefined): ConversationEngine {
    if (provider) {
        return ConversationEngine.GetProviderInstance<ConversationEngine>(provider, ConversationEngine) as ConversationEngine;
    }
    return ConversationEngine.Instance;
}

@RegisterClass(BaseEntity, 'MJ: Conversations')
export class MJConversationEntityServer extends MJConversationEntity {
    private _parentLinkValidatedInSave = false;

    public override async Load(
        ID: string,
        EntityRelationshipsToLoad?: string[]
    ): Promise<boolean> {
        const key = CompositeKey.FromID(ID);
        return this.InnerLoad(key, EntityRelationshipsToLoad);
    }

    public override get EnforceSyncValidateOnTransactionVariable(): boolean {
        return true;
    }

    public override async InnerLoad(
        compositeKey: CompositeKey,
        EntityRelationshipsToLoad?: string[]
    ): Promise<boolean> {
        const loaded = await super.InnerLoad(compositeKey, EntityRelationshipsToLoad);
        if (!loaded) {
            return false;
        }
        const provider = toMetadataProvider(this.ProviderToUse);
        if (provider?.ProviderType !== 'Database') {
            return true;
        }
        const actor = this.ContextCurrentUser;
        if (actor && WellKnownUserSource.Instance.IsSystemUser(actor)) {
            return true;
        }
        if (!actor || !this.ID) {
            this.NewRecord();
            return false;
        }
        const candidate: ConversationSecurityRow = {
            ID: this.ID,
            UserID: this.UserID,
            ParentID: this.ParentID,
            ProjectID: this.ProjectID,
            AdditionalData: this.AdditionalData,
            AnchorType: this.AnchorType,
            LinkedEntityID: this.LinkedEntityID,
            LinkedRecordID: this.LinkedRecordID,
            AnchorKey: this.AnchorKey,
            AnchorMetadata: this.AnchorMetadata,
            AnchorMetadataObject: this.AnchorMetadataObject,
            TypeID: this.TypeID,
            ExternalID: this.ExternalID,
        };
        const isDirectConversation = this.EntityInfo?.Name?.trim().toLowerCase() === 'mj: conversations';
        const allowed = await UserCanReadConversation(provider, actor, candidate, undefined, isDirectConversation);
        if (!allowed) {
            this.NewRecord();
            return false;
        }
        return true;
    }

    public override Validate(): ValidationResult {
        const result = super.Validate();
        for (const violation of [
            CheckAnonymousOwnershipKeyChange(this, 'ExternalID'),
            checkOwnerChange(this),
            checkOwnerOnlyChange(this),
            checkParentSelfReference(this),
            checkParentOwnerOnlyChange(this),
            checkInheritanceReadingsAgree(this),
            checkSideQuestionParentLink(this),
            checkAnchorTransactionVariables(this),
        ]) {
            if (violation) {
                result.Errors.push(violation);
                result.Success = false;
            }
        }
        return result;
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        if (!this._parentLinkValidatedInSave) {
            const parentOwnerMessage = await checkParentTargetOwnership(this);
            if (parentOwnerMessage) {
                result.Errors.push(
                    new ValidationErrorInfo('ParentID', parentOwnerMessage, this.ParentID ?? null, ValidationErrorType.Failure)
                );
                result.Success = false;
            }
        }
        const cycleViolation = await this.checkParentCycle();
        if (cycleViolation) {
            result.Errors.push(cycleViolation);
            result.Success = false;
        }
        return result;
    }

    private async checkParentCycle(): Promise<ValidationErrorInfo | null> {
        const parentField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('ParentID') : undefined;
        if (!this.ParentID || !parentField?.Dirty) {
            return null;
        }
        const refuse = (message: string): ValidationErrorInfo =>
            new ValidationErrorInfo('ParentID', message, this.ParentID, ValidationErrorType.Failure);
        if (this.ID && UUIDsEqual(this.ParentID, this.ID)) {
            return refuse('A conversation cannot be its own parent.');
        }
        if (!this.IsSaved) {
            return null;
        }
        const provider = toMetadataProvider(this.ProviderToUse);
        if (provider?.ProviderType !== 'Database') {
            return null;
        }
        const readUser =
            (await WellKnownUserSource.Instance.GetSystemUser(provider)) ??
            UserCache.Instance.GetSystemUser() ??
            this.ContextCurrentUser;
        const rv = new RunView(this.RunViewProviderToUse);
        let cursor: string | null = this.ParentID;
        for (let depth = 0; cursor && depth < MAX_BRANCH_DEPTH; depth++) {
            const queryParams: RunViewParams = {
                EntityName: 'MJ: Conversations',
                ExtraFilter: `ID='${EscapeSQLString(cursor)}'`,
                Fields: ['ParentID'],
                ResultType: 'simple',
            };
            MarkInternalConversationSecurityQuery(queryParams);
            const read = await rv.RunView<{ ParentID: string | null }>(queryParams, readUser);
            if (!read.Success) {
                return refuse(`Could not verify conversation hierarchy: ${read.ErrorMessage}`);
            }
            cursor = read.Results[0]?.ParentID ?? null;
            if (cursor && this.ID && UUIDsEqual(cursor, this.ID)) {
                return refuse('A conversation cannot be reparented under one of its descendants.');
            }
        }
        return cursor ? refuse(`Conversation hierarchy cannot exceed ${MAX_BRANCH_DEPTH} levels deep.`) : null;
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        let refusal: string | null;
        try {
            const decision = await UserMayDeleteConversation(
                toMetadataProvider(this.ProviderToUse)!,
                this.ContextCurrentUser,
                { ID: this.ID, UserID: this.UserID }
            );
            refusal = decision.Allowed ? null : decision.Reason ?? 'You do not have permission to delete this conversation.';
        } catch (error) {
            LogError(`MJConversationEntityServer: delete permission check failed for conversation ${this.ID}: ${error instanceof Error ? error.message : String(error)}`);
            refusal = 'Unable to verify permission to delete this conversation.';
        }
        if (refusal) {
            const result = new BaseEntityResult();
            result.StartedAt = new Date();
            result.Success = false;
            result.Type = 'delete';
            result.Message = refusal;
            result.EndedAt = new Date();
            this.RegisterResultHistoryEntry(result);
            return false;
        }
        try {
            return await RunInEntityTransaction(
                this.ProviderToUse as Parameters<typeof RunInEntityTransaction>[0],
                async () => {
                    const childFailure = await deleteChildSideConversations(this, options);
                    if (childFailure) {
                        const result = new BaseEntityResult();
                        result.StartedAt = new Date();
                        result.Success = false;
                        result.Type = 'delete';
                        result.Message = childFailure;
                        result.EndedAt = new Date();
                        this.RegisterResultHistoryEntry(result);
                        throw new ConversationDeleteRollbackError();
                    }
                    const deleted = await super.Delete(options);
                    if (!deleted) {
                        throw new ConversationDeleteRollbackError();
                    }
                    return true;
                }
            );
        } catch (err: unknown) {
            if (err instanceof ConversationDeleteRollbackError) {
                return false;
            }
            throw err;
        }
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const typeIdField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('TypeID') : undefined;
        const hasChatDefault = !this.TypeID || UUIDsEqual(this.TypeID, BUILT_IN_CONVERSATION_TYPE_IDS.CHAT);
        const shouldDefaultAnchoredToComment =
            !this.IsSaved &&
            Boolean(this.AnchorType) &&
            !typeIdField?.Dirty &&
            Boolean(this.TypeID && UUIDsEqual(this.TypeID, BUILT_IN_CONVERSATION_TYPE_IDS.CHAT));
        const shouldDefaultSideQuestion =
            !this.IsSaved &&
            !this.AnchorType &&
            Boolean(this.ParentBranchID) &&
            !typeIdField?.Dirty &&
            hasChatDefault;
        if (!this.TypeID || shouldDefaultAnchoredToComment || shouldDefaultSideQuestion) {
            const defaultCode = this.AnchorType
                ? CONVERSATION_TYPE_CODES.COMMENT
                : shouldDefaultSideQuestion
                    ? CONVERSATION_TYPE_CODES.SIDE_QUESTION
                    : CONVERSATION_TYPE_CODES.CHAT;
            const fallbackId = this.AnchorType
                ? BUILT_IN_CONVERSATION_TYPE_IDS.COMMENT
                : shouldDefaultSideQuestion
                    ? BUILT_IN_CONVERSATION_TYPE_IDS.SIDE_QUESTION
                    : BUILT_IN_CONVERSATION_TYPE_IDS.CHAT;
            this.TypeID =
                conversationEngineFor(toMetadataProvider(this.ProviderToUse)).ResolveConversationTypeID(defaultCode) ??
                fallbackId;
        }
        const additionalData = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('AdditionalData') : undefined;
        if (additionalData?.Dirty) {
            const canonical = CanonicalizeConversationAdditionalData(additionalData.Value as string | null);
            if (canonical !== additionalData.Value) {
                additionalData.Value = canonical;
            }
        }
        const anchoredRefusal = await this.checkAnchoredConversationAccessAndStampMetadata();
        if (anchoredRefusal) {
            this.recordSaveDenied(anchoredRefusal);
            return false;
        }
        const parentOwnerRefusal = await checkParentTargetOwnership(this);
        if (parentOwnerRefusal) {
            this.recordSaveDenied(parentOwnerRefusal);
            return false;
        }
        const writeRefusal = await checkConversationWriteAuthorization(this);
        if (writeRefusal) {
            this.recordSaveDenied(writeRefusal);
            return false;
        }
        this._parentLinkValidatedInSave = true;
        try {
            return await super.Save(options);
        } finally {
            this._parentLinkValidatedInSave = false;
        }
    }

    private async checkAnchoredConversationAccessAndStampMetadata(): Promise<string | null> {
        if (!this.LinkedEntityID || !this.LinkedRecordID) {
            return null;
        }

        const provider = toMetadataProvider(this.ProviderToUse)!;
        const entityInfo =
            (typeof provider?.EntityByID === 'function'
                ? provider.EntityByID(this.LinkedEntityID)
                : undefined) ??
            provider?.Entities?.find((e) => UUIDsEqual(e.ID, this.LinkedEntityID)) ??
            null;

        if (this.AnchorType && entityInfo && entityInfo.AllowRecordComments === false) {
            return `Record commenting is disabled for ${entityInfo.DisplayNameOrName}.`;
        }

        // Security invariant: never persist quotedValue snapshots for restricted (FLS) or encrypted fields,
        // so protected field values cannot escape into plain AnchorMetadata JSON, Record Changes, or indexes.
        if (entityInfo && this.AnchorType === 'Field' && this.AnchorKey) {
            const targetLower = this.AnchorKey.trim().toLowerCase();
            const targetField = entityInfo.Fields.find(
                (f) => f.Name.toLowerCase() === targetLower
            );
            if (targetField && (targetField.HasFieldPermissions || targetField.Encrypt)) {
                const existingMeta = ParseConversationAnchorMetadata(
                    this.AnchorMetadataObject ?? this.AnchorMetadata
                );
                if (existingMeta && existingMeta.quotedValue !== undefined) {
                    const sanitized = { ...existingMeta };
                    delete sanitized.quotedValue;
                    this.AnchorMetadataObject = sanitized;
                }
            }
        }

        // Auto-stamp restrictedFields when anchored directly to an FLS-governed field
        if (entityInfo?.FieldLevelSecurityApplies && this.AnchorType === 'Field' && this.AnchorKey) {
            const targetLower = this.AnchorKey.trim().toLowerCase();
            const flsField = entityInfo.Fields.find(
                (f) => f.HasFieldPermissions && f.Name.toLowerCase() === targetLower
            );
            if (flsField) {
                const existingMeta = ParseConversationAnchorMetadata(
                    this.AnchorMetadataObject ?? this.AnchorMetadata
                );
                const { Metadata, Changed } = MergeRestrictedFieldsIntoAnchorMetadata(existingMeta, [
                    flsField.Name
                ]);
                if (Changed) {
                    this.AnchorMetadataObject = Metadata;
                }
            }
        }

        if (provider?.ProviderType !== 'Database') {
            return null;
        }

        const user = this.ContextCurrentUser;
        if (!user || WellKnownUserSource.Instance.IsSystemUser(user)) {
            return null;
        }

        const recordAccess = await UserCanReadLinkedRecord(
            provider,
            user,
            this.LinkedEntityID,
            this.LinkedRecordID
        );
        if (!recordAccess.Allowed) {
            return recordAccess.Reason ?? 'You do not have access to the linked record.';
        }

        if (
            this.AnchorType &&
            recordAccess.EntityInfo &&
            typeof recordAccess.EntityInfo.CanUserComment === 'function' &&
            !recordAccess.EntityInfo.CanUserComment(user)
        ) {
            return `You do not have permission to post or modify comments on ${recordAccess.EntityInfo.DisplayNameOrName} records.`;
        }

        // fls-guard: block creating or updating a conversation anchored to a restricted field the user cannot read
        if (
            IsConversationHiddenByFieldSecurity(
                recordAccess.EntityInfo,
                user,
                this.AnchorType,
                this.AnchorKey,
                this.AnchorMetadataObject ?? this.AnchorMetadata
            )
        ) {
            return 'You do not have permission to access or comment on this restricted field.';
        }

        return null;
    }

    private recordSaveDenied(message: string): void {
        const result = new BaseEntityResult();
        result.Success = false;
        result.Type = this.IsSaved ? 'update' : 'create';
        result.Message = message;
        result.StartedAt = new Date();
        result.EndedAt = new Date();
        this.RegisterResultHistoryEntry(result);
    }
}

function isSideQuestionTypeId(
    provider: IMetadataProvider | undefined,
    typeId: string | null | undefined
): boolean {
    if (!typeId) {
        return false;
    }
    return conversationEngineFor(provider).IsSideQuestionTypeId(typeId);
}

async function deleteChildSideConversations(
    entity: MJConversationEntity,
    options?: EntityDeleteOptions
): Promise<string | null> {
    const provider = toMetadataProvider(entity.ProviderToUse);
    // Side-question threads never own child side questions.
    if (isSideQuestionTypeId(provider, entity.TypeID)) {
        return null;
    }
    if (!entity.ID || !provider || provider.ProviderType !== 'Database' || !('RunView' in provider) || typeof provider.RunView !== 'function') {
        return null;
    }
    const systemUser =
        (await WellKnownUserSource.Instance.GetSystemUser(provider)) ??
        UserCache.Instance.GetSystemUser();
    const actor = systemUser ?? entity.ContextCurrentUser;
    const rv = RunView.FromMetadataProvider(provider);
    const sideQuestionTypeId =
        conversationEngineFor(provider).ResolveConversationTypeID(CONVERSATION_TYPE_CODES.SIDE_QUESTION) ??
        BUILT_IN_CONVERSATION_TYPE_IDS.SIDE_QUESTION;
    const queryParams: RunViewParams = {
        EntityName: 'MJ: Conversations',
        ExtraFilter: `ParentID='${EscapeSQLString(entity.ID)}' AND TypeID='${EscapeSQLString(sideQuestionTypeId)}'`,
        SkipTotalRowCount: true,
        BypassCache: true,
        ResultType: 'entity_object'
    };
    MarkInternalConversationSecurityQuery(queryParams);
    const result = await rv.RunView<MJConversationEntity>(queryParams, actor);
    if (!result.Success) {
        LogError(`MJConversationEntityServer: failed to check child side conversations before delete (${entity.ID}): ${result.ErrorMessage}`);
        return 'Unable to verify child side-question threads before deleting this conversation.';
    }
    if (!result.Results || result.Results.length === 0) {
        return null;
    }
    for (const child of result.Results) {
        if (!(await child.Delete(options))) {
            return child.LatestResult?.CompleteMessage?.trim() || 'Failed to delete a child side-question conversation.';
        }
    }
    return null;
}

/**
 * Refuses `AdditionalData` that the conversation list's SQL filter and the parser would read differently, from
 * anyone, the owner and the server included. The `LIKE` filter also matches the key nested in another object,
 * or in another letter case, where the parser sees no opt-in: search, which filters with the SQL alone, would
 * then show the conversation to its folder's audience while the list and the owner's menu say it is not shared.
 * Checks the compact form the save stores.
 */
function checkInheritanceReadingsAgree(entity: MJConversationEntity): ValidationErrorInfo | null {
    const additionalData = entity.GetFieldByName('AdditionalData');
    if (!additionalData?.Dirty) {
        return null;
    }
    const stored = CanonicalizeConversationAdditionalData(additionalData.Value as string | null);
    if (IsInheritingFolderAccess({ AdditionalData: stored }) === IsInheritingFolderAccessInSQL(stored)) {
        return null;
    }
    return new ValidationErrorInfo(
        'AdditionalData',
        'Set folder inheritance only as a top-level "inheritFolderAccess": true, so every reader agrees on whether this conversation is shared.',
        null,
        ValidationErrorType.Failure,
    );
}

/**
 * Refuses a change to an existing conversation's owner (`UserID`) by every user, the owner included. Only the
 * server itself (no context user, or the system user) changes it.
 *
 * A message with no `UserID` counts as the conversation owner's: the owner's own messages, and the messages the
 * server writes on their behalf, carry none. Changing the owner would hand every such message to the new owner,
 * who could then rewrite or delete it as theirs. A transaction variable that sets `UserID` or `ID` counts as a
 * change: it is applied at submit, after this check has run.
 */
function checkOwnerChange(entity: MJConversationEntity): ValidationErrorInfo | null {
    const user = entity.ContextCurrentUser;
    if (!entity.IsSaved || !user || WellKnownUserSource.Instance.IsSystemUser(user)) {
        return null;
    }
    if (
        !entity.GetFieldByName('UserID')?.Dirty &&
        !IsSetByTransactionVariableInISAChain(entity, ['UserID', 'ID'])
    ) {
        return null;
    }
    return new ValidationErrorInfo(
        'UserID',
        "A conversation's owner cannot be changed.",
        null,
        ValidationErrorType.Failure,
    );
}

/**
 * Refuses a change to an existing conversation's folder (`ProjectID`) or folder inheritance
 * (`AdditionalData.inheritFolderAccess`) by anyone but its owner. (A change of owner is refused for everyone
 * but the server: {@link checkOwnerChange}.)
 *
 * Those two decide who else can see the conversation: turning inheritance on shows it to everyone its folder
 * is shared with, and moving an inheriting conversation into a Shared or Public folder shows it to that folder's
 * audience. An Edit grant lets someone work in a conversation, not publish it. The server itself (no context user, or the system user) is exempt, as is a conversation with
 * no owner on record. A transaction variable that sets one of these fields, or `ID`, counts as a change:
 * it is applied at submit, after this check has run.
 */
function checkOwnerOnlyChange(entity: MJConversationEntity): ValidationErrorInfo | null {
    const user = entity.ContextCurrentUser;
    if (!entity.IsSaved || !user || WellKnownUserSource.Instance.IsSystemUser(user)) {
        return null;
    }
    const owner = entity.GetFieldByName('UserID')?.OldValue as string | null | undefined;
    if (!owner || UUIDsEqual(owner, user.ID)) {
        return null;
    }
    const additionalData = entity.GetFieldByName('AdditionalData');
    const before = additionalData?.OldValue as string | null;
    const after = additionalData?.Value as string | null;
    // Both readings: the parser's, and the SQL filter's. A rewrite one of them reads differently (an odd
    // spelling the LIKE misses) would otherwise re-share the conversation past a parser-only check.
    const inheritanceChanged =
        !!additionalData?.Dirty &&
        (IsInheritingFolderAccess({ AdditionalData: before }) !== IsInheritingFolderAccess({ AdditionalData: after }) ||
            IsInheritingFolderAccessInSQL(before) !== IsInheritingFolderAccessInSQL(after));
    const changed = (entity.GetFieldByName('ProjectID')?.Dirty ? 'ProjectID' : undefined)
        ?? (inheritanceChanged ? 'AdditionalData' : undefined)
        ?? (IsSetByTransactionVariableInISAChain(entity, ['ProjectID', 'AdditionalData']) ? 'ProjectID' : undefined);
    if (!changed) {
        return null;
    }
    return new ValidationErrorInfo(
        changed,
        "Only the conversation's owner can move it to another folder or change whether it inherits its folder's access.",
        null,
        ValidationErrorType.Failure,
    );
}

/** Rejects setting `ParentID` to the conversation's own `ID`. */
function checkParentSelfReference(entity: MJConversationEntity): ValidationErrorInfo | null {
    const parentId = entity.ParentID;
    const id = entity.ID;
    if (parentId && id && UUIDsEqual(parentId, id)) {
        return new ValidationErrorInfo(
            'ParentID',
            'A conversation cannot be its own parent.',
            parentId,
            ValidationErrorType.Failure,
        );
    }
    return null;
}

const ANCHOR_BINDING_FIELDS = [
    'AnchorType',
    'AnchorKey',
    'LinkedEntityID',
    'LinkedRecordID',
    'AnchorMetadata',
] as const;

const ANCHOR_RESOLUTION_FIELDS = [
    'IsResolved',
    'ResolvedByUserID',
    'ResolvedAt',
] as const;

/**
 * Blocks deferred `TransactionGroup` `'Use'` variables from setting anchor binding or
 * resolution fields on anchored conversations / comments / field suggestions after
 * validation has passed.
 */
function checkAnchorTransactionVariables(entity: MJConversationEntity): ValidationErrorInfo | null {
    const user = entity.ContextCurrentUser;
    if (user && WellKnownUserSource.Instance.IsSystemUser(user)) {
        return null;
    }
    if (IsSetByTransactionVariableInISAChain(entity, ANCHOR_BINDING_FIELDS)) {
        return new ValidationErrorInfo(
            'AnchorMetadata',
            'Anchored conversation binding fields cannot be assigned via a TransactionVariable.',
            null,
            ValidationErrorType.Failure,
        );
    }
    const isAnchored = Boolean(entity.AnchorType || entity.LinkedEntityID || entity.LinkedRecordID);
    if (isAnchored && IsSetByTransactionVariableInISAChain(entity, [...ANCHOR_RESOLUTION_FIELDS, 'ID'])) {
        return new ValidationErrorInfo(
            'IsResolved',
            'Anchored conversation resolution fields and ID cannot be assigned via a TransactionVariable.',
            null,
            ValidationErrorType.Failure,
        );
    }
    return null;
}

/** Rejects reparenting an existing conversation by anyone other than its owner (`UserID`). */
function checkParentOwnerOnlyChange(entity: MJConversationEntity): ValidationErrorInfo | null {
    const user = entity.ContextCurrentUser;
    if (!entity.IsSaved || !user || WellKnownUserSource.Instance.IsSystemUser(user)) {
        return null;
    }
    const parentField = typeof entity.GetFieldByName === 'function' ? entity.GetFieldByName('ParentID') : undefined;
    if (
        !parentField?.Dirty &&
        !IsSetByTransactionVariableInISAChain(entity, ['ParentID', 'ID'])
    ) {
        return null;
    }
    const owner = entity.GetFieldByName('UserID')?.OldValue as string | null | undefined;
    if (owner && UUIDsEqual(owner, user.ID)) {
        return null;
    }
    return new ValidationErrorInfo(
        'ParentID',
        "Only the conversation's owner can change its parent conversation.",
        entity.ParentID ?? null,
        ValidationErrorType.Failure,
    );
}

/**
 * Enforces `ParentBranchID` requires `ParentID` (mirroring `CK_Conversation_ParentLink`),
 * keeps `ParentID`/`ParentBranchID` immutable after save for `SIDE_QUESTION` threads, and
 * forbids converting saved conversations into or out of `SIDE_QUESTION` so resolver caches
 * and read-only guardrails stay authoritative.
 */
function checkSideQuestionParentLink(entity: MJConversationEntity): ValidationErrorInfo | null {
    if (entity.ParentBranchID && !entity.ParentID) {
        return new ValidationErrorInfo(
            'ParentBranchID',
            'ParentBranchID cannot be set without ParentID.',
            null,
            ValidationErrorType.Failure,
        );
    }
    if (!entity.IsSaved) {
        return null;
    }
    const user = entity.ContextCurrentUser;
    if (user && WellKnownUserSource.Instance.IsSystemUser(user)) {
        return null;
    }
    const provider = toMetadataProvider(entity.ProviderToUse);
    const typeField = typeof entity.GetFieldByName === 'function' ? entity.GetFieldByName('TypeID') : undefined;
    const wasSideQuestion = isSideQuestionTypeId(provider, (typeField?.OldValue as string | null | undefined) ?? entity.TypeID);
    const isNowSideQuestion = isSideQuestionTypeId(provider, entity.TypeID);
    if (wasSideQuestion !== isNowSideQuestion || (wasSideQuestion && IsSetByTransactionVariableInISAChain(entity, ['TypeID']))) {
        return new ValidationErrorInfo(
            'TypeID',
            'A saved conversation cannot be converted into or out of a side-question thread.',
            entity.TypeID ?? null,
            ValidationErrorType.Failure,
        );
    }
    if (!wasSideQuestion) {
        return null;
    }
    const dirtyParent = entity.GetFieldByName('ParentID')?.Dirty;
    const dirtyBranch = entity.GetFieldByName('ParentBranchID')?.Dirty;
    if (!dirtyParent && !dirtyBranch && !IsSetByTransactionVariableInISAChain(entity, ['ParentID', 'ParentBranchID'])) {
        return null;
    }
    return new ValidationErrorInfo(
        dirtyBranch && !dirtyParent ? 'ParentBranchID' : 'ParentID',
        'ParentID and ParentBranchID cannot be modified after a side-question conversation is created.',
        null,
        ValidationErrorType.Failure,
    );
}

/**
 * Enforces that whenever `ParentID` (or `ParentBranchID`) is set on create or changed on update
 * by a non-system user, the target parent conversation exists and passes ownership or
 * `SIDE_QUESTION` read-access verification, plus branch ownership when `ParentBranchID` is set.
 */
async function checkParentTargetOwnership(entity: MJConversationEntityServer): Promise<string | null> {
    const provider = toMetadataProvider(entity.ProviderToUse);
    const user = entity.ContextCurrentUser;
    if (provider?.ProviderType !== 'Database' || !user || WellKnownUserSource.Instance.IsSystemUser(user)) {
        return null;
    }
    const parentField = typeof entity.GetFieldByName === 'function' ? entity.GetFieldByName('ParentID') : undefined;
    const branchField = typeof entity.GetFieldByName === 'function' ? entity.GetFieldByName('ParentBranchID') : undefined;
    const parentChanged =
        !entity.IsSaved ||
        Boolean(parentField?.Dirty) ||
        IsSetByTransactionVariableInISAChain(entity, ['ParentID', 'ID']);
    const branchChanged =
        !entity.IsSaved ||
        Boolean(branchField?.Dirty) ||
        IsSetByTransactionVariableInISAChain(entity, ['ParentBranchID', 'ID']);
    if (!entity.ParentID || (!parentChanged && !branchChanged)) {
        return null;
    }
    if (entity.ID && UUIDsEqual(entity.ParentID, entity.ID)) {
        return 'A conversation cannot be its own parent.';
    }

    const readUser =
        (await WellKnownUserSource.Instance.GetSystemUser(provider)) ??
        UserCache.Instance.GetSystemUser() ??
        user;
    const rv = new RunView(entity.RunViewProviderToUse);
    const parentLoad = await loadParentConversationForLinkCheck(rv, entity.ParentID, readUser);
    if (parentLoad.Error) {
        return parentLoad.Error;
    }
    const accessError = await verifyParentOwnershipOrSideQuestionAccess(provider, user, entity, parentLoad.Row!);
    if (accessError) {
        return accessError;
    }
    if (entity.ParentBranchID && branchChanged) {
        return verifyParentBranchMatchesParent(rv, entity.ParentID, entity.ParentBranchID, readUser);
    }
    return null;
}

async function loadParentConversationForLinkCheck(
    rv: RunView,
    parentId: string,
    readUser: UserInfo
): Promise<{ Row?: ConversationSecurityRow; Error?: string }> {
    const queryParams: RunViewParams = {
        EntityName: 'MJ: Conversations',
        ExtraFilter: `ID='${EscapeSQLString(parentId)}'`,
        Fields: [
            'ID', 'UserID', 'ParentID', 'ProjectID', 'AdditionalData',
            'AnchorType', 'LinkedEntityID', 'LinkedRecordID', 'AnchorKey', 'AnchorMetadata',
            'TypeID', 'ExternalID',
        ],
        ResultType: 'simple',
    };
    MarkInternalConversationSecurityQuery(queryParams);
    const read = await rv.RunView<ConversationSecurityRow>(queryParams, readUser);
    if (!read.Success) {
        return { Error: `Could not verify parent conversation ownership: ${read.ErrorMessage}` };
    }
    const row = read.Results[0];
    return row ? { Row: row } : { Error: 'The target parent conversation does not exist.' };
}

async function verifyParentOwnershipOrSideQuestionAccess(
    provider: IMetadataProvider,
    user: UserInfo,
    entity: MJConversationEntityServer,
    parentRow: ConversationSecurityRow
): Promise<string | null> {
    const isParentOwner = Boolean(parentRow.UserID && UUIDsEqual(parentRow.UserID, user.ID));
    if (isSideQuestionTypeId(provider, entity.TypeID)) {
        if (parentRow.ParentID) {
            return 'Side-question threads cannot be nested inside another child conversation.';
        }
        if (!isParentOwner && !(await UserCanReadConversation(provider, user, parentRow))) {
            return 'You do not have permission to read the parent conversation.';
        }
        return null;
    }
    return isParentOwner ? null : 'You can only nest a conversation under a parent conversation that you own.';
}

async function verifyParentBranchMatchesParent(
    rv: RunView,
    parentId: string,
    parentBranchId: string,
    readUser: UserInfo
): Promise<string | null> {
    const branchRead = await rv.RunView<{ ID: string; ConversationID: string }>(
        {
            EntityName: 'MJ: Conversation Branches',
            ExtraFilter: `ID='${EscapeSQLString(parentBranchId)}'`,
            Fields: ['ID', 'ConversationID'],
            MaxRows: 1,
            ResultType: 'simple',
        },
        readUser
    );
    const branchRow = branchRead.Success ? branchRead.Results[0] : undefined;
    if (!branchRow || !UUIDsEqual(branchRow.ConversationID, parentId)) {
        return 'ParentBranchID does not belong to the specified parent conversation.';
    }
    return null;
}

/**
 * Enforces View vs Edit/Owner write authorization on updates to saved conversations:
 * View-only share recipients and Shared/Public folder viewers cannot mutate conversation
 * metadata (`Name`, `Description`, `Status`, `IsArchived`, `DefaultAgentID`, `DataContextID`).
 */
async function checkConversationWriteAuthorization(entity: MJConversationEntityServer): Promise<string | null> {
    if (!entity.IsSaved) {
        return null;
    }
    const provider = toMetadataProvider(entity.ProviderToUse);
    if (provider?.ProviderType !== 'Database') {
        return null;
    }
    const user = entity.ContextCurrentUser;
    if (!user || WellKnownUserSource.Instance.IsSystemUser(user)) {
        return null;
    }

    // Security invariant: previously stamped restrictedFields in AnchorMetadata are strictly
    // monotonic for all non-system callers (including the thread author).
    const anchorMetadataField =
        typeof entity.GetFieldByName === 'function' ? entity.GetFieldByName('AnchorMetadata') : undefined;
    if (anchorMetadataField?.Dirty) {
        const oldMeta = ParseConversationAnchorMetadata(
            anchorMetadataField.OldValue as string | null | undefined
        );
        const newMeta = ParseConversationAnchorMetadata(
            entity.AnchorMetadataObject ?? entity.AnchorMetadata
        );
        const oldRestricted = oldMeta?.restrictedFields ?? [];
        if (oldRestricted.length > 0) {
            const newRestrictedLower = new Set(
                (newMeta?.restrictedFields ?? [])
                    .map((f) => f.trim().toLowerCase())
                    .filter((f) => f.length > 0)
            );
            const removed = oldRestricted.filter(
                (f) => !newRestrictedLower.has(f.trim().toLowerCase())
            );
            if (removed.length > 0) {
                return `Previously stamped restrictedFields in AnchorMetadata cannot be removed (${removed.join(', ')}).`;
            }
        }
    }

    // Legitimate Field Suggestion Accept / Reject / Supersede dispositions update IsResolved /
    // ResolvedByUserID / ResolvedAt on the parent anchored conversation after target-record write
    // authorization has succeeded, without altering anchor bindings or AnchorMetadata.
    // Verified against request-scoped AsyncLocalStorage bound to this exact entity chain.
    if (
        IsSuggestionAcceptInFlight(entity.ID, entity) ||
        IsSuggestionDispositionInFlight(entity.ID, entity) ||
        IsSuggestionUndoInFlight(entity.ID, entity)
    ) {
        const anchorMutated =
            IsSetByTransactionVariableInISAChain(entity, [...ANCHOR_BINDING_FIELDS, 'ID']) ||
            ANCHOR_BINDING_FIELDS.some(
                (fieldName) =>
                    typeof entity.GetFieldByName === 'function' &&
                    entity.GetFieldByName(fieldName)?.Dirty === true
            );
        if (!anchorMutated) {
            return null;
        }
    }

    const ownerUserId =
        (typeof entity.GetFieldByName === 'function'
            ? (entity.GetFieldByName('UserID')?.OldValue as string | null | undefined)
            : undefined) ?? entity.UserID;
    if (ownerUserId && UUIDsEqual(ownerUserId, user.ID)) {
        return null;
    }
    const engine = ResourcePermissionEngine.GetProviderInstance<ResourcePermissionEngine>(
        provider,
        ResourcePermissionEngine
    ) as ResourcePermissionEngine;
    await engine.Config(false, user);
    const now = new Date();
    const userRoleIds = new UUIDSet((user.UserRoles ?? []).map((ur) => ur.RoleID));
    const hasEditOrOwnerGrant = engine.Permissions.some(
        (p) =>
            UUIDsEqual(p.ResourceTypeID, CONVERSATIONS_RESOURCE_TYPE_ID) &&
            Boolean(p.ResourceRecordID && UUIDsEqual(p.ResourceRecordID, entity.ID)) &&
            p.Status === 'Approved' &&
            (p.PermissionLevel === 'Edit' || p.PermissionLevel === 'Owner') &&
            (!p.StartSharingAt || new Date(p.StartSharingAt) <= now) &&
            (!p.EndSharingAt || new Date(p.EndSharingAt) > now) &&
            ((p.Type === 'User' && Boolean(p.UserID && UUIDsEqual(p.UserID, user.ID))) ||
                (p.Type === 'Role' && Boolean(p.RoleID && userRoleIds.Has(p.RoleID))))
    );
    if (!hasEditOrOwnerGrant) {
        return 'You do not have permission to edit this conversation. Only the owner or recipients with Edit or Owner access may save changes.';
    }
    return null;
}
