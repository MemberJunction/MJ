import { IntersectCapabilityEnvelopes, ParseCapabilityEnvelopeJSON } from '@memberjunction/ai-core-plus';
import {
    BaseEntity,
    BaseEntityResult,
    CompositeKey,
    EntityDeleteOptions,
    EntitySaveOptions,
    IEntityDataProvider,
    IMetadataProvider,
    IsAnonymousPrincipal,
    IsAnonymousUserIdentity,
    IsOwnerOrSystemUser,
    LogError,
    ResolveRLSScopeResourceID,
    RunView,
    RunViewParams,
    UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
    WellKnownUserSource
} from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID, RegisterClass, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    ArtifactPermissionEngine,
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
    PROJECTS_RESOURCE_TYPE_ID,
    ParseConversationAnchorMetadata,
    RecordRestrictedEntitlementDenial,
    ResourcePermissionEngine,
    UserCanReadLinkedRecord,
    UserMayDeleteConversation
} from '@memberjunction/core-entities';
import { IsServerSystemUser, ResolveMetadataProvider } from './ArtifactSecurityHookHelpers';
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
 *    - When `AnchorType === 'Field'` targets a field whose reading can be restricted (`EntityInfo.IsReadRestrictable`),
 *      automatically stamps that canonical field name into `AnchorMetadataObject.restrictedFields`.
 * 5. Enforces who may delete a conversation for everyone: the owner, an Owner-level grantee, or a user in the
 *    Developer or Integration role ({@link UserMayDeleteConversation}). The entity permission lets any UI user
 *    delete conversations, and a row-level rule like this cannot be expressed there, so this override is the
 *    boundary; the client checks only shape the UI. Refusals return `false` and record a `BaseEntityResult`, as
 *    `MJListEntityServer.Delete` does.
 */
/** Converts a `BaseEntity.ProviderToUse` handle to `IMetadataProvider` when available. */
function toMetadataProvider(provider: IEntityDataProvider | null | undefined): IMetadataProvider | undefined {
    return provider ? (provider as Partial<IMetadataProvider> as IMetadataProvider) : undefined;
}

@RegisterClass(BaseEntity, 'MJ: Conversations')
export class MJConversationEntityServer extends MJConversationEntity {
    private _authorizedServerCapabilityEnvelope: string | null | undefined = undefined;

    /**
     * Server-only API for pinning or monotonically narrowing `CapabilityEnvelopeJSON` on a
     * conversation. Client/GraphQL saves cannot set, clear, or widen this column.
     */
    public SetServerCapabilityEnvelope(envelopeJson: string | null): void {
        const field = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('CapabilityEnvelopeJSON') : undefined;
        const prev = (field?.OldValue as string | null | undefined) ?? this.CapabilityEnvelopeJSON ?? null;
        if (prev && !envelopeJson) {
            throw new Error('Cannot clear an already-pinned conversation CapabilityEnvelopeJSON.');
        }
        if (prev && envelopeJson) {
            const parsedPrev = ParseCapabilityEnvelopeJSON(prev);
            const parsedNext = ParseCapabilityEnvelopeJSON(envelopeJson);
            if (!parsedPrev.Ok || !parsedPrev.Envelope || !parsedNext.Ok || !parsedNext.Envelope) {
                throw new Error('Invalid CapabilityEnvelopeJSON supplied to SetServerCapabilityEnvelope.');
            }
            const narrowedJson = JSON.stringify(IntersectCapabilityEnvelopes(parsedPrev.Envelope, parsedNext.Envelope));
            this._authorizedServerCapabilityEnvelope = narrowedJson;
            this.CapabilityEnvelopeJSON = narrowedJson;
            return;
        }
        if (envelopeJson) {
            const parsed = ParseCapabilityEnvelopeJSON(envelopeJson);
            if (!parsed.Ok || !parsed.Envelope) {
                throw new Error(`Invalid CapabilityEnvelopeJSON: ${parsed.Error ?? 'malformed'}`);
            }
        }
        this._authorizedServerCapabilityEnvelope = envelopeJson;
        this.CapabilityEnvelopeJSON = envelopeJson;
    }

    private checkCapabilityEnvelopeChange(): ValidationErrorInfo | null {
        const field = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('CapabilityEnvelopeJSON') : undefined;
        const oldVal = this.IsSaved ? ((field?.OldValue as string | null | undefined) ?? null) : null;
        const newVal = (this.CapabilityEnvelopeJSON as string | null | undefined) ?? null;
        // Guard BOTH creation (!this.IsSaved && newVal) and updates (field.Dirty / oldVal !== newVal)
        // because MJCore's first non-null assignment on a new EntityField can leave Dirty === false.
        const isCreationWithEnvelope = !this.IsSaved && Boolean(newVal && newVal.trim().length > 0);
        if (!isCreationWithEnvelope && (!field?.Dirty || oldVal === newVal)) return null;

        const isSystem = Boolean(this.ContextCurrentUser && WellKnownUserSource.Instance.IsSystemUser(this.ContextCurrentUser));
        const matchesServerAuthorizedValue =
            this._authorizedServerCapabilityEnvelope !== undefined &&
            this._authorizedServerCapabilityEnvelope === newVal;

        if (!matchesServerAuthorizedValue && !isSystem) {
            return new ValidationErrorInfo(
                'CapabilityEnvelopeJSON',
                'Conversation CapabilityEnvelopeJSON is server-managed and cannot be modified by clients.',
                newVal,
                ValidationErrorType.Failure
            );
        }
        if (oldVal && !newVal) {
            return new ValidationErrorInfo(
                'CapabilityEnvelopeJSON',
                'Conversation CapabilityEnvelopeJSON cannot be cleared once pinned.',
                newVal,
                ValidationErrorType.Failure
            );
        }
        if (newVal) {
            const parsed = ParseCapabilityEnvelopeJSON(newVal);
            if (!parsed.Ok || !parsed.Envelope) {
                return new ValidationErrorInfo(
                    'CapabilityEnvelopeJSON',
                    `Invalid CapabilityEnvelopeJSON: ${parsed.Error ?? 'malformed'}`,
                    newVal,
                    ValidationErrorType.Failure
                );
            }
            // Enforce monotonic narrowing even for system-user saves when an existing envelope is present
            if (oldVal) {
                const parsedOld = ParseCapabilityEnvelopeJSON(oldVal);
                if (!parsedOld.Ok || !parsedOld.Envelope) {
                    return new ValidationErrorInfo(
                        'CapabilityEnvelopeJSON',
                        'Existing CapabilityEnvelopeJSON is malformed and cannot be overwritten without narrowing.',
                        newVal,
                        ValidationErrorType.Failure
                    );
                }
                const expectedNarrowed = IntersectCapabilityEnvelopes(parsedOld.Envelope, parsed.Envelope);
                if (expectedNarrowed.MatchedRuleSignatureHash !== parsed.Envelope.MatchedRuleSignatureHash) {
                    return new ValidationErrorInfo(
                        'CapabilityEnvelopeJSON',
                        'Conversation CapabilityEnvelopeJSON cannot be widened once pinned.',
                        newVal,
                        ValidationErrorType.Failure
                    );
                }
            }
        }
        return null;
    }

    public override async Load(
        ID: string,
        EntityRelationshipsToLoad?: string[]
    ): Promise<boolean> {
        const key = CompositeKey.FromID(ID); // first-pk-ok: MJ: Conversations has single-column ID primary key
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
            checkAnchorTransactionVariables(this),
            checkVisitorKeyChange(this),
            checkLastConversationSync(this),
            this.checkCapabilityEnvelopeChange(),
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
        const parentOwnerMessage = await checkParentTargetOwnership(this);
        if (parentOwnerMessage) {
            result.Errors.push(
                new ValidationErrorInfo('ParentID', parentOwnerMessage, this.ParentID ?? null, ValidationErrorType.Failure)
            );
            result.Success = false;
        }
        const lastConvMessage = await checkLastConversationTargetOwnership(this);
        if (lastConvMessage) {
            result.Errors.push(
                new ValidationErrorInfo('LastConversationID', lastConvMessage, this.LastConversationID ?? null, ValidationErrorType.Failure)
            );
            result.Success = false;
        }
        const projectAccessMessage = await checkProjectTargetAccess(this);
        if (projectAccessMessage) {
            result.Errors.push(
                new ValidationErrorInfo('ProjectID', projectAccessMessage, this.ProjectID ?? null, ValidationErrorType.Failure)
            );
            result.Success = false;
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
        return super.Delete(options);
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        try {
            return await MJConversationEntityServer.prototype.saveWithCapabilityEnvelopeLifecycle.call(this, options);
        } finally {
            this._authorizedServerCapabilityEnvelope = undefined;
        }
    }

    private async saveWithCapabilityEnvelopeLifecycle(options?: EntitySaveOptions): Promise<boolean> {
        const isNewConversation = !this.IsSaved;
        const convActor = this.ContextCurrentUser;
        const convProvider = ResolveMetadataProvider(this.ProviderToUse, convActor);
        if (convProvider?.ProviderType === 'Database' && !IsServerSystemUser(convActor)) {
            const rawRecFileId = typeof this.RecordingFileID === 'string' ? this.RecordingFileID.trim() : '';
            const recField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('RecordingFileID') : null;
            const oldVal = recField?.OldValue;
            const oldStr = typeof oldVal === 'string' && oldVal.trim().length > 0 ? oldVal.trim() : null;
            const curStr = rawRecFileId.length > 0 ? rawRecFileId : null;
            const recViaTxVar = IsSetByTransactionVariableInISAChain(this, ['RecordingFileID']);
            const recMutated =
                recViaTxVar ||
                (isNewConversation
                    ? curStr !== null
                    : !recField || recField.OldValue === undefined
                        ? curStr !== null
                        : oldStr !== curStr && !(oldStr && curStr && UUIDsEqual(oldStr, curStr)));
            if (recMutated) {
                // F-02: RecordingFileID feeds UI: Accessible Files RLS and is strictly server-managed
                // (stamped only by server recording registration under System context).
                return RecordRestrictedEntitlementDenial(
                    this,
                    'MJConversationEntityServer',
                    convActor,
                    'RecordingFileID on MJ: Conversations is server-managed and cannot be set or modified directly by non-system callers.',
                    isNewConversation ? 'create' : 'update',
                );
            }
        }
        const typeIdField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('TypeID') : undefined;
        const shouldDefaultAnchoredToComment =
            !this.IsSaved &&
            Boolean(this.AnchorType) &&
            !typeIdField?.Dirty &&
            Boolean(this.TypeID && UUIDsEqual(this.TypeID, BUILT_IN_CONVERSATION_TYPE_IDS.CHAT));
        if (!this.TypeID || shouldDefaultAnchoredToComment) {
            const defaultCode = this.AnchorType
                ? CONVERSATION_TYPE_CODES.COMMENT
                : CONVERSATION_TYPE_CODES.CHAT;
            this.TypeID =
                ConversationEngine.Instance.ResolveConversationTypeID(defaultCode) ??
                (this.AnchorType
                    ? BUILT_IN_CONVERSATION_TYPE_IDS.COMMENT
                    : BUILT_IN_CONVERSATION_TYPE_IDS.CHAT);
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
        const visitorKeyViolation = checkVisitorKeyChange(this);
        if (visitorKeyViolation) {
            this.recordSaveDenied(visitorKeyViolation.Message);
            return false;
        }
        const parentOwnerRefusal = await checkParentTargetOwnership(this);
        if (parentOwnerRefusal) {
            this.recordSaveDenied(parentOwnerRefusal);
            return false;
        }
        const lastConvRefusal = await checkLastConversationTargetOwnership(this);
        if (lastConvRefusal) {
            this.recordSaveDenied(lastConvRefusal);
            return false;
        }
        const projectAccessRefusal = await checkProjectTargetAccess(this);
        if (projectAccessRefusal) {
            this.recordSaveDenied(projectAccessRefusal);
            return false;
        }
        const writeAuth = await checkConversationWriteAuthorization(this);
        if (writeAuth.refusal) {
            this.recordSaveDenied(writeAuth.refusal);
            return false;
        }
        if (writeAuth.collaboratorAnchoredResolve) {
            const originalUser = this.ContextCurrentUser;
            const provider = toMetadataProvider(this.ProviderToUse);
            const systemUser =
                (provider ? await WellKnownUserSource.Instance.GetSystemUser(provider) : null) ??
                UserCache.Instance.GetSystemUser();
            if (originalUser && systemUser) {
                // Stamp the authoritative resolving user so collaborators cannot spoof ResolvedByUserID.
                this.ResolvedByUserID = this.IsResolved ? originalUser.ID : null;
                this.ResolvedAt = this.IsResolved ? (this.ResolvedAt ?? new Date()) : null;
                this.ContextCurrentUser = systemUser;
                try {
                    return await super.Save(options);
                } finally {
                    this.ContextCurrentUser = originalUser;
                }
            }
        }
        return super.Save(options);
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

        // Security invariant: never persist quotedValue snapshots for restricted or encrypted fields,
        // so protected field values cannot escape into plain AnchorMetadata JSON, Record Changes, or indexes.
        if (entityInfo && this.AnchorType === 'Field' && this.AnchorKey) {
            const targetLower = this.AnchorKey.trim().toLowerCase();
            const targetField = entityInfo.Fields.find(
                (f) => f.Name.toLowerCase() === targetLower
            );
            if (targetField && (entityInfo.IsReadRestrictable(targetField) || targetField.Encrypt)) {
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

        // Auto-stamp restrictedFields when anchored directly to a restricted field
        if (entityInfo?.EffectiveReadFieldSecurityApplies && this.AnchorType === 'Field' && this.AnchorKey) {
            const targetLower = this.AnchorKey.trim().toLowerCase();
            const restrictedField = entityInfo.Fields.find(
                (f) => entityInfo.IsReadRestrictable(f) && f.Name.toLowerCase() === targetLower
            );
            if (restrictedField) {
                const existingMeta = ParseConversationAnchorMetadata(
                    this.AnchorMetadataObject ?? this.AnchorMetadata
                );
                const { Metadata, Changed } = MergeRestrictedFieldsIntoAnchorMetadata(existingMeta, [
                    restrictedField.Name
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

const ANCHOR_RESOLUTION_ALLOWED_DIRTY_FIELDS = new Set<string>([
    'isresolved',
    'resolvedbyuserid',
    'resolvedat',
    'anchormetadata',
]);

type JsonPrimitive = string | number | boolean | null;
type JsonValue = JsonPrimitive | JsonObject | JsonValue[];
interface JsonObject {
    [key: string]: JsonValue | undefined;
}

function parsePlainJsonObject(raw: object | string | null | undefined): JsonObject | null {
    if (raw == null) {
        return null;
    }
    if (typeof raw === 'object') {
        return Array.isArray(raw) ? null : (raw as JsonObject);
    }
    if (typeof raw !== 'string') {
        return null;
    }
    const trimmed = raw.trim();
    if (!trimmed) {
        return null;
    }
    try {
        const parsed = JSON.parse(trimmed) as JsonValue;
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

function stableJsonStringify(value: JsonValue | undefined): string {
    if (value === undefined) {
        return 'undefined';
    }
    if (value === null || typeof value !== 'object') {
        return JSON.stringify(value);
    }
    if (Array.isArray(value)) {
        return `[${value.map((item) => stableJsonStringify(item)).join(',')}]`;
    }
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJsonStringify(value[k])}`).join(',')}}`;
}

function isAnchorMetadataStatusOnlyChange(
    oldRaw: object | string | null | undefined,
    newRaw: object | string | null | undefined
): boolean {
    const oldMeta = parsePlainJsonObject(oldRaw);
    const newMeta = parsePlainJsonObject(newRaw);
    const oldIsEmpty = oldRaw == null || (typeof oldRaw === 'string' && oldRaw.trim() === '');
    const newIsEmpty = newRaw == null || (typeof newRaw === 'string' && newRaw.trim() === '');
    if ((!oldMeta && !oldIsEmpty) || (!newMeta && !newIsEmpty)) {
        return false;
    }
    const stripStatus = (obj: JsonObject | null): JsonObject => {
        if (!obj) {
            return {};
        }
        const copy: JsonObject = { ...obj };
        delete copy.status;
        return copy;
    };
    return stableJsonStringify(stripStatus(oldMeta)) === stableJsonStringify(stripStatus(newMeta));
}

function readOldOrCurrentStringField(
    entity: MJConversationEntityServer,
    fieldName: 'AnchorType' | 'LinkedEntityID' | 'LinkedRecordID'
): string | null {
    const field = typeof entity.GetFieldByName === 'function' ? entity.GetFieldByName(fieldName) : undefined;
    const raw = (field?.OldValue ?? entity[fieldName]) as string | null | undefined;
    if (typeof raw !== 'string') {
        return null;
    }
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function isOnlyAnchorResolutionUpdate(entity: MJConversationEntityServer): boolean {
    const anchorType = readOldOrCurrentStringField(entity, 'AnchorType');
    const linkedEntityId = readOldOrCurrentStringField(entity, 'LinkedEntityID');
    const linkedRecordId = readOldOrCurrentStringField(entity, 'LinkedRecordID');
    if (!anchorType || !linkedEntityId || !linkedRecordId) {
        return false;
    }
    if (IsSetByTransactionVariableInISAChain(entity, [...ANCHOR_BINDING_FIELDS, 'ID'])) {
        return false;
    }
    if (!Array.isArray(entity.Fields)) {
        return false;
    }
    const dirtyFields = entity.Fields.filter((f) => Boolean(f?.Dirty));
    if (dirtyFields.length === 0) {
        return false;
    }
    for (const field of dirtyFields) {
        const lower = (field.Name ?? '').trim().toLowerCase();
        if (!ANCHOR_RESOLUTION_ALLOWED_DIRTY_FIELDS.has(lower)) {
            return false;
        }
        if (lower === 'anchormetadata') {
            const oldVal = field.OldValue as object | string | null | undefined;
            const newVal = (entity.AnchorMetadataObject ?? entity.AnchorMetadata) as
                | object
                | string
                | null
                | undefined;
            if (!isAnchorMetadataStatusOnlyChange(oldVal, newVal)) {
                return false;
            }
        }
    }
    return true;
}

async function userCanResolveAnchoredComment(
    entity: MJConversationEntityServer,
    provider: IMetadataProvider,
    user: NonNullable<MJConversationEntityServer['ContextCurrentUser']>
): Promise<boolean> {
    if (!isOnlyAnchorResolutionUpdate(entity)) {
        return false;
    }
    const linkedEntityId = readOldOrCurrentStringField(entity, 'LinkedEntityID');
    const linkedRecordId = readOldOrCurrentStringField(entity, 'LinkedRecordID');
    if (!linkedEntityId || !linkedRecordId) {
        return false;
    }
    const entityInfo =
        (typeof provider.EntityByID === 'function' ? provider.EntityByID(linkedEntityId) : undefined) ??
        provider.Entities?.find((e) => UUIDsEqual(e.ID, linkedEntityId)) ??
        null;
    if (!entityInfo) {
        return false;
    }
    const entityNameLower = entityInfo.Name.trim().toLowerCase();
    if (entityNameLower === 'mj: artifacts' || entityNameLower === 'mj: conversation artifacts') {
        const artifactPerm = await ArtifactPermissionEngine.Instance.ResolvePermissions(
            provider,
            linkedRecordId,
            user
        );
        return Boolean(artifactPerm?.CanEdit);
    }
    const recordAccess = await UserCanReadLinkedRecord(provider, user, linkedEntityId, linkedRecordId);
    if (!recordAccess.Allowed || !recordAccess.EntityInfo) {
        return false;
    }
    const perms = recordAccess.EntityInfo.GetUserPermisions(user);
    return Boolean(perms?.CanUpdate);
}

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
 * Enforces that whenever `ParentID` is set on create or changed on update by a non-system user,
 * the target parent conversation exists AND belongs to `ContextCurrentUser` (`parent.UserID`).
 */
async function checkParentTargetOwnership(entity: MJConversationEntityServer): Promise<string | null> {
    const provider = toMetadataProvider(entity.ProviderToUse);
    if (provider?.ProviderType !== 'Database') {
        return null;
    }
    const user = entity.ContextCurrentUser;
    if (!user || WellKnownUserSource.Instance.IsSystemUser(user)) {
        return null;
    }
    const parentField = typeof entity.GetFieldByName === 'function' ? entity.GetFieldByName('ParentID') : undefined;
    const parentChanged =
        !entity.IsSaved ||
        Boolean(parentField?.Dirty) ||
        IsSetByTransactionVariableInISAChain(entity, ['ParentID', 'ID']);
    if (!entity.ParentID || !parentChanged) {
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
    const queryParams: RunViewParams = {
        EntityName: 'MJ: Conversations',
        ExtraFilter: `ID='${EscapeSQLString(entity.ParentID)}'`,
        Fields: ['ID', 'UserID'],
        ResultType: 'simple',
    };
    MarkInternalConversationSecurityQuery(queryParams);
    const read = await rv.RunView<{ ID: string; UserID: string | null }>(queryParams, readUser);
    if (!read.Success) {
        return `Could not verify parent conversation ownership: ${read.ErrorMessage}`;
    }
    const parentRow = read.Results[0];
    if (!parentRow) {
        return 'The target parent conversation does not exist.';
    }
    if (!parentRow.UserID || !UUIDsEqual(parentRow.UserID, user.ID)) {
        return 'You can only nest a conversation under a parent conversation that you own.';
    }
    return null;
}

/** Returns true when `user` is the System principal or a non-anonymous Owner-type user. */
function isConversationSystemOrOwner(user: UserInfo | null | undefined): boolean {
    if (!user) {
        return false;
    }
    return IsServerSystemUser(user) || IsOwnerOrSystemUser(user);
}

/** Resolves the verified anonymous session scope (`ExternalID`) and returning-visitor key (`VisitorKey`) off `user`. */
function resolveAnonymousScopeForConversation(user: UserInfo): { ScopeId: string | null; VisitorKey: string | null } {
    const scopeId =
        ResolveRLSScopeResourceID(user) ??
        (typeof user.AnonymousVisitorID === 'string' && user.AnonymousVisitorID.trim().length > 0
            ? user.AnonymousVisitorID.trim()
            : null);
    const visitorKey =
        typeof user.ReturningVisitorContext?.VisitorKey === 'string' &&
        user.ReturningVisitorContext.VisitorKey.trim().length > 0
            ? user.ReturningVisitorContext.VisitorKey.trim()
            : null;
    return { ScopeId: scopeId, VisitorKey: visitorKey };
}

/**
 * Enforces `P0-6`: `VisitorKey` on `MJ: Conversations` is server-managed and cannot be authored
 * or mutated by non-System / non-Owner callers (the only non-System create exception is the exact
 * server-verified JWT claim carried on `ContextCurrentUser.ReturningVisitorContext.VisitorKey`).
 */
function checkVisitorKeyChange(entity: MJConversationEntityServer): ValidationErrorInfo | null {
    const user = entity.ContextCurrentUser;
    if (isConversationSystemOrOwner(user)) {
        return null;
    }
    const viaTxVar = IsSetByTransactionVariableInISAChain(entity, ['VisitorKey']);
    const field = typeof entity.GetFieldByName === 'function' ? entity.GetFieldByName('VisitorKey') : undefined;
    const curStr = typeof entity.VisitorKey === 'string' && entity.VisitorKey.trim().length > 0
        ? entity.VisitorKey.trim()
        : null;
    const oldStr = typeof field?.OldValue === 'string' && field.OldValue.trim().length > 0
        ? field.OldValue.trim()
        : null;

    const mutated = viaTxVar || (
        !entity.IsSaved
            ? curStr !== null
            : field
                ? field.OldValue === undefined
                    ? Boolean(field.Dirty) || curStr !== null
                    : oldStr !== curStr
                : curStr !== null
    );
    if (!mutated) {
        return null;
    }

    // Permit the server-minted returning-visitor create path (SessionManager) when the new
    // VisitorKey exactly matches the signed JWT claim stamped onto ReturningVisitorContext.
    const verifiedVisitorKey = user?.ReturningVisitorContext?.VisitorKey?.trim() ?? null;
    if (!entity.IsSaved && !viaTxVar && curStr !== null && verifiedVisitorKey !== null && curStr === verifiedVisitorKey) {
        return null;
    }

    return new ValidationErrorInfo(
        'VisitorKey',
        'VisitorKey on MJ: Conversations is server-managed and cannot be set or modified directly by non-system callers.',
        entity.VisitorKey ?? null,
        ValidationErrorType.Failure,
    );
}

/** Synchronous `LastConversationID` self-reference and transaction-variable guard (`P0-6`). */
function checkLastConversationSync(entity: MJConversationEntityServer): ValidationErrorInfo | null {
    const lastConvId = typeof entity.LastConversationID === 'string' ? entity.LastConversationID.trim() : '';
    if (lastConvId && entity.ID && UUIDsEqual(lastConvId, entity.ID)) {
        return new ValidationErrorInfo(
            'LastConversationID',
            'A conversation cannot reference itself as LastConversationID.',
            lastConvId,
            ValidationErrorType.Failure,
        );
    }
    if (!isConversationSystemOrOwner(entity.ContextCurrentUser) && IsSetByTransactionVariableInISAChain(entity, ['LastConversationID'])) {
        return new ValidationErrorInfo(
            'LastConversationID',
            'LastConversationID cannot be assigned via a TransactionVariable.',
            null,
            ValidationErrorType.Failure,
        );
    }
    return null;
}

/**
 * Enforces `P0-6`: whenever `LastConversationID` is set on create or mutated on update by a
 * non-System / non-Owner caller, verifies the target prior conversation belongs to the caller:
 * - Named users: `priorConvo.UserID` must equal `ContextCurrentUser.ID` (fails closed on `null`).
 * - Anonymous / magic-link callers: `priorConvo.UserID` must be anonymous (`IsAnonymousUserIdentity` /
 *   caller ID) AND `priorConvo.ExternalID` or `priorConvo.VisitorKey` must match the caller's
 *   verified anonymous session scope.
 */
async function checkLastConversationTargetOwnership(entity: MJConversationEntityServer): Promise<string | null> {
    const provider = toMetadataProvider(entity.ProviderToUse);
    if (provider?.ProviderType !== 'Database') {
        return null;
    }
    const user = entity.ContextCurrentUser;
    if (isConversationSystemOrOwner(user)) {
        return null;
    }
    if (IsSetByTransactionVariableInISAChain(entity, ['LastConversationID'])) {
        return 'LastConversationID cannot be assigned via a TransactionVariable.';
    }
    const field = typeof entity.GetFieldByName === 'function' ? entity.GetFieldByName('LastConversationID') : undefined;
    const targetId = typeof entity.LastConversationID === 'string' ? entity.LastConversationID.trim() : '';
    if (!targetId) {
        return null;
    }
    const oldStr = typeof field?.OldValue === 'string' ? field.OldValue.trim() : '';
    const unchangedOnSaved =
        entity.IsSaved &&
        Boolean(field) &&
        !field!.Dirty &&
        oldStr.length > 0 &&
        IsValidUUID(oldStr) &&
        IsValidUUID(targetId) &&
        UUIDsEqual(oldStr, targetId);
    if (unchangedOnSaved) {
        return null;
    }
    if (!user?.ID) {
        return 'Authenticated user context is required to set LastConversationID.';
    }
    if (!IsValidUUID(targetId)) {
        return 'LastConversationID must be a valid UUID.';
    }
    if (entity.ID && UUIDsEqual(targetId, entity.ID)) {
        return 'A conversation cannot reference itself as LastConversationID.';
    }

    const readUser =
        (await WellKnownUserSource.Instance.GetSystemUser(provider)) ??
        UserCache.Instance.GetSystemUser() ??
        user;
    const rv = entity.RunViewProviderToUse
        ? new RunView(entity.RunViewProviderToUse)
        : RunView.FromMetadataProvider(provider);
    const queryParams: RunViewParams = {
        EntityName: 'MJ: Conversations',
        ExtraFilter: `ID='${EscapeSQLString(targetId)}'`,
        Fields: ['ID', 'UserID', 'ExternalID', 'VisitorKey'],
        MaxRows: 1,
        SkipTotalRowCount: true,
        ResultType: 'simple',
    };
    MarkInternalConversationSecurityQuery(queryParams);
    const read = await rv.RunView<{
        ID: string;
        UserID: string | null;
        ExternalID?: string | null;
        VisitorKey?: string | null;
    }>(queryParams, readUser);
    if (!read.Success) {
        return `Could not verify prior conversation ownership: ${read.ErrorMessage}`;
    }
    const prior = read.Results?.[0];
    if (!prior || !prior.ID || !UUIDsEqual(prior.ID, targetId)) {
        return 'The target prior conversation does not exist.';
    }

    if (IsAnonymousPrincipal(user)) {
        const priorUserId = typeof prior.UserID === 'string' && prior.UserID.trim().length > 0 ? prior.UserID.trim() : null;
        if (!priorUserId || (!IsAnonymousUserIdentity(priorUserId) && !UUIDsEqual(priorUserId, user.ID))) {
            return 'Anonymous callers can only chain LastConversationID to a prior anonymous conversation belonging to their session.';
        }
        if (IsAnonymousUserIdentity(user) && !IsAnonymousUserIdentity(priorUserId)) {
            return 'Anonymous callers can only chain LastConversationID to a prior anonymous conversation belonging to their session.';
        }
        const { ScopeId, VisitorKey } = resolveAnonymousScopeForConversation(user);
        if (!ScopeId && !VisitorKey) {
            return 'An anonymous session requires a verified session scope to chain LastConversationID.';
        }
        const priorExternal = typeof prior.ExternalID === 'string' && prior.ExternalID.trim().length > 0
            ? prior.ExternalID.trim()
            : null;
        const priorVisitorKey = typeof prior.VisitorKey === 'string' && prior.VisitorKey.trim().length > 0
            ? prior.VisitorKey.trim()
            : null;
        const matchesExternal = Boolean(ScopeId && priorExternal && priorExternal === ScopeId);
        const matchesVisitorKey = Boolean(VisitorKey && priorVisitorKey && priorVisitorKey === VisitorKey);
        if (!matchesExternal && !matchesVisitorKey) {
            return 'Anonymous callers can only chain LastConversationID to a prior conversation matching their anonymous session scope.';
        }
        return null;
    }

    if (!prior.UserID || !UUIDsEqual(prior.UserID, user.ID)) {
        return 'You can only chain LastConversationID to a prior conversation that you own.';
    }
    return null;
}

/**
 * Enforces `L10`: whenever `ProjectID` is set on create or changed on update by a non-system,
 * non-owner user, verifies the caller owns the target `MJ: Projects` row (`OwnerUserID === user.ID`)
 * or holds an active approved `Edit` / `Owner` grant in `MJ: Resource Permissions`.
 */
async function checkProjectTargetAccess(entity: MJConversationEntityServer): Promise<string | null> {
    const provider = toMetadataProvider(entity.ProviderToUse);
    if (provider?.ProviderType !== 'Database') {
        return null;
    }
    const user = entity.ContextCurrentUser;
    if (!user || WellKnownUserSource.Instance.IsSystemUser(user) || user.Type?.trim().toLowerCase() === 'owner') {
        return null;
    }
    if (IsSetByTransactionVariableInISAChain(entity, ['ProjectID'])) {
        return 'ProjectID cannot be assigned via a TransactionVariable.';
    }
    const projectField = typeof entity.GetFieldByName === 'function' ? entity.GetFieldByName('ProjectID') : undefined;
    const targetProjectId = typeof entity.ProjectID === 'string' ? entity.ProjectID.trim() : '';
    const projectChanged = !entity.IsSaved || Boolean(projectField?.Dirty);
    if (!targetProjectId || !projectChanged) {
        return null;
    }
    if (!IsValidUUID(targetProjectId)) {
        return 'A valid ProjectID is required.';
    }

    const readUser =
        (await WellKnownUserSource.Instance.GetSystemUser(provider)) ??
        UserCache.Instance.GetSystemUser() ??
        user;
    const rv = entity.RunViewProviderToUse
        ? new RunView(entity.RunViewProviderToUse)
        : RunView.FromMetadataProvider(provider);
    const read = await rv.RunView<{ ID: string; OwnerUserID?: string | null }>(
        {
            EntityName: 'MJ: Projects',
            ExtraFilter: `ID='${EscapeSQLString(targetProjectId)}'`,
            Fields: ['ID', 'OwnerUserID'],
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
        },
        readUser
    );
    if (!read.Success) {
        return `Could not verify target project access: ${read.ErrorMessage}`;
    }
    const projectRow = read.Results?.[0];
    if (!projectRow) {
        return 'The target project does not exist.';
    }
    if (projectRow.OwnerUserID && UUIDsEqual(projectRow.OwnerUserID, user.ID)) {
        return null;
    }

    const engine = ResourcePermissionEngine.GetProviderInstance<ResourcePermissionEngine>(
        provider,
        ResourcePermissionEngine
    ) as ResourcePermissionEngine;
    await engine.Config(false, user, provider);
    const now = new Date();
    const userRoleIds = new UUIDSet((user.UserRoles ?? []).map((ur) => ur.RoleID));
    const hasEditOrOwnerGrant = engine.Permissions.some(
        (p) =>
            UUIDsEqual(p.ResourceTypeID, PROJECTS_RESOURCE_TYPE_ID) &&
            Boolean(p.ResourceRecordID && UUIDsEqual(p.ResourceRecordID, targetProjectId)) &&
            p.Status === 'Approved' &&
            (p.PermissionLevel === 'Edit' || p.PermissionLevel === 'Owner') &&
            (!p.StartSharingAt || new Date(p.StartSharingAt) <= now) &&
            (!p.EndSharingAt || new Date(p.EndSharingAt) > now) &&
            ((p.Type === 'User' && Boolean(p.UserID && UUIDsEqual(p.UserID, user.ID))) ||
                (p.Type === 'Role' && Boolean(p.RoleID && userRoleIds.Has(p.RoleID))))
    );
    if (!hasEditOrOwnerGrant) {
        return 'You can only assign a conversation to a project that you own or have Edit permission on.';
    }
    return null;
}

interface ConversationWriteAuthResult {
    refusal: string | null;
    collaboratorAnchoredResolve?: boolean;
}

/**
 * Enforces View vs Edit/Owner write authorization on updates to saved conversations:
 * View-only share recipients and Shared/Public folder viewers cannot mutate conversation
 * metadata (`Name`, `Description`, `Status`, `IsArchived`, `DefaultAgentID`, `DataContextID`).
 */
async function checkConversationWriteAuthorization(
    entity: MJConversationEntityServer
): Promise<ConversationWriteAuthResult> {
    if (!entity.IsSaved) {
        return { refusal: null };
    }
    const provider = toMetadataProvider(entity.ProviderToUse);
    if (provider?.ProviderType !== 'Database') {
        return { refusal: null };
    }
    const user = entity.ContextCurrentUser;
    if (!user || WellKnownUserSource.Instance.IsSystemUser(user)) {
        return { refusal: null };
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
                return {
                    refusal: `Previously stamped restrictedFields in AnchorMetadata cannot be removed (${removed.join(', ')}).`,
                };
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
            return { refusal: null };
        }
    }

    const ownerUserId =
        (typeof entity.GetFieldByName === 'function'
            ? (entity.GetFieldByName('UserID')?.OldValue as string | null | undefined)
            : undefined) ?? entity.UserID;
    if (ownerUserId && UUIDsEqual(ownerUserId, user.ID)) {
        return { refusal: null };
    }
    // Anchored comment threads may be resolved or reopened by editors of the linked artifact or record,
    // strictly limited to resolution fields (and AnchorMetadata.status) with all bindings & restrictedFields unchanged.
    if (await userCanResolveAnchoredComment(entity, provider, user)) {
        return { refusal: null, collaboratorAnchoredResolve: true };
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
        return {
            refusal:
                'You do not have permission to edit this conversation. Only the owner or recipients with Edit or Owner access may save changes.',
        };
    }
    return { refusal: null };
}
