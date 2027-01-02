import { RegisterClass, UUIDsEqual } from "@memberjunction/global";
import {
    BaseEntity,
    BaseEntityResult,
    CompositeKey,
    EntityDeleteOptions,
    EntitySaveOptions,
    type IMetadataProvider,
    LogError,
    type PostCommitTask,
    type PostCommitToken,
    ServerOperationScopeManager,
    SimpleEmbeddingResult,
    UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
} from "@memberjunction/core";
import {
    AI_AGENT_NOTE_CANON_PROMOTION_OPERATION,
    AI_AGENT_NOTE_PROPOSAL_LINK_OPERATION,
    IsInjectableNoteStatus,
    MJAIAgentNoteEntity,
} from "@memberjunction/core-entities";
import { EmbedTextLocalHelper, IsLocalEmbeddingStaleHelper } from "./util";
import { AIEngine } from "@memberjunction/aiengine";
import { IsSetByTransactionVariable } from "./anonymousOwnershipKeyGuard";
import {
    AttachD62ConstraintScanWarning,
    ScanAndNotifyConflictingInstancesForConstraint,
} from "./AgentConstraintConflictService";
import { IsMetadataProvider } from "./MJAIAgentEntityServer.server";
import {
    EnforceAIAgentNoteDirectLoadVisibility,
    IsAIAgentNoteSecurityExemptUser,
} from "./AIAgentNoteReadSecurityHook";

const AI_AGENT_NOTES_ENTITY_NAME = 'MJ: AI Agent Notes';

/** Returns true only when global `AIEngine.Instance` targets the same database provider as `provider` (Astra R9-H5). */
function isAIEngineBoundToProvider(provider: IMetadataProvider | undefined): boolean {
    if (!provider) {
        return true;
    }
    const aiInst = AIEngine.Instance as unknown as {
        readonly ProviderToUse?: IMetadataProvider | null;
        readonly Base?: { readonly ProviderToUse?: IMetadataProvider | null };
    };
    const bound = aiInst.ProviderToUse ?? aiInst.Base?.ProviderToUse ?? null;
    if (!bound) {
        return !provider.InstanceConnectionString?.trim();
    }
    if (bound === provider) {
        return true;
    }
    const boundConn = bound.InstanceConnectionString?.trim();
    const reqConn = provider.InstanceConnectionString?.trim();
    return Boolean(boundConn && reqConn && boundConn === reqConn);
}

/**
 * Governed Canon authority columns on `MJ: AI Agent Notes` (D54).
 * Prior to Wave 5's promotion path, `IsCanonical` transitions are permitted ONLY inside
 * {@link AI_AGENT_NOTE_CANON_PROMOTION_OPERATION}, and `CanonApprovedByUserID` / `CanonApprovedAt`
 * are maintained exclusively by the server.
 */
export const AGENT_NOTE_CANON_GOVERNED_FIELDS = [
    'IsCanonical',
    'CanonApprovedByUserID',
    'CanonApprovedAt',
    'OriginProposalID',
] as const;
export type AgentNoteCanonGovernedField = (typeof AGENT_NOTE_CANON_GOVERNED_FIELDS)[number];

/**
 * Server-stamped approval columns on `MJ: AI Agent Notes`; refused whenever supplied or modified
 * by a caller, even inside a server promotion scope.
 */
export const AGENT_NOTE_CANON_STAMP_FIELDS = ['CanonApprovedByUserID', 'CanonApprovedAt'] as const;
export type AgentNoteCanonStampField = (typeof AGENT_NOTE_CANON_STAMP_FIELDS)[number];

/**
 * Material content and scope fields on `MJ: AI Agent Notes` (Finding 58).
 * Editing any of these fields on an already-approved canonical note invalidates its approval by
 * clearing `CanonApprovedByUserID` and `CanonApprovedAt`, so `AIAgentNoteCanonMemberAdapter`
 * demotes it to `'Proposed'` until re-approved.
 */
export const AGENT_NOTE_CANON_MATERIAL_FIELDS = [
    'Note',
    'Type',
    'AgentID',
    'UserID',
    'CompanyID',
    'PrimaryScopeEntityID',
    'PrimaryScopeRecordID',
    'SecondaryScopes',
] as const;
export type AgentNoteCanonMaterialField = (typeof AGENT_NOTE_CANON_MATERIAL_FIELDS)[number];

interface ServerNoteCanonStampSnapshot {
    readonly CanonApprovedByUserID: string | null;
    readonly CanonApprovedAtMs: number | null;
}

function dateToMillis(value: unknown): number | null {
    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? null : value.getTime();
    }
    if (typeof value === 'string' && value.trim().length > 0) {
        const parsed = Date.parse(value);
        return Number.isNaN(parsed) ? null : parsed;
    }
    return null;
}

interface PostCommitCapableProvider {
    readonly TransactionDepth?: number;
    CapturePostCommitToken?: () => PostCommitToken | undefined;
    RunAfterCommit?: (task: PostCommitTask, description?: string, token?: PostCommitToken) => void;
}

function asPostCommitProvider(provider: unknown): PostCommitCapableProvider | null {
    if (!provider || typeof provider !== 'object') {
        return null;
    }
    const candidate = provider as PostCommitCapableProvider;
    return typeof candidate.RunAfterCommit === 'function' ? candidate : null;
}

/**
 * True while the current async call chain is inside {@link AI_AGENT_NOTE_CANON_PROMOTION_OPERATION}
 * scoped to `'MJ: AI Agent Notes'` for `user`. Client CRUD boundaries mask every outer scope.
 */
export function IsInAgentNoteCanonPromotionScope(user: UserInfo | undefined): boolean {
    if (!user) {
        return false;
    }
    return ServerOperationScopeManager.Instance.IsOperationActive(
        [AI_AGENT_NOTE_CANON_PROMOTION_OPERATION],
        AI_AGENT_NOTES_ENTITY_NAME,
        user,
    );
}

/**
 * True while the current async call chain is inside {@link AI_AGENT_NOTE_PROPOSAL_LINK_OPERATION}
 * (or {@link AI_AGENT_NOTE_CANON_PROMOTION_OPERATION}) scoped to `'MJ: AI Agent Notes'` for `user`
 * and matching `noteId` when the frame specifies a `targetRecordId` (Astra R5-H1 / Opus R5-M6).
 */
export function IsInAgentNoteProposalLinkScope(
    user: UserInfo | undefined,
    noteId?: string | null,
): boolean {
    if (!user) {
        return false;
    }
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [AI_AGENT_NOTE_PROPOSAL_LINK_OPERATION, AI_AGENT_NOTE_CANON_PROMOTION_OPERATION],
        AI_AGENT_NOTES_ENTITY_NAME,
    );
    if (!frame) {
        return false;
    }
    if (frame.userId && !UUIDsEqual(frame.userId, user.ID)) {
        return false;
    }
    if (frame.targetRecordId && noteId?.trim() && !UUIDsEqual(frame.targetRecordId, noteId)) {
        return false;
    }
    return true;
}

/**
 * Server-side extension of MJAIAgentNoteEntity that:
 *   1. Enforces D54 server-only governance on `IsCanonical`,
 *      `CanonApprovedByUserID`, and `CanonApprovedAt` and Finding 58 material-field invalidation:
 *      clients may never set or modify the governed Canon fields; `IsCanonical` transitions are
 *      allowed only inside {@link AI_AGENT_NOTE_CANON_PROMOTION_OPERATION}; the server stamps
 *      `CanonApprovedByUserID` / `CanonApprovedAt` on promotion and clears them on demotion,
 *      when `Status` leaves `'Active'`, or when any material field (`Note`, `Type`, `AgentID`,
 *      `UserID`, `CompanyID`, `PrimaryScopeEntityID`, `PrimaryScopeRecordID`, `SecondaryScopes`)
 *      is edited on an approved canonical note.
 *   2. Auto-generates an embedding when the Note field is new or dirty.
 *   3. Keeps `AIEngine._noteVectorService` in sync with the note's persisted Status.
 *      Invariant: the vector service contains an entry for a note iff its current Status
 *      is injectable ('Active' or 'Provisional' — see INJECTABLE_NOTE_STATUSES in
 *      @memberjunction/core-entities) AND it has a non-empty EmbeddingVector.
 */
@RegisterClass(BaseEntity, 'MJ: AI Agent Notes')
export class MJAIAgentNoteEntityServer extends MJAIAgentNoteEntity {
    private _serverStampedCanon: ServerNoteCanonStampSnapshot | null = null;

    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    /**
     * Override EmbedTextLocal to use helper
     */
    protected override async EmbedTextLocal(textToEmbed: string): Promise<SimpleEmbeddingResult> {
        return EmbedTextLocalHelper(this, textToEmbed);
    }

    /** A stored vector from a model other than the default local one is re-embedded on save. */
    protected override async IsEmbeddingStale(embeddingModelID: string | null): Promise<boolean> {
        return IsLocalEmbeddingStaleHelper(this, embeddingModelID);
    }

    public override async Load(
        ID: string,
        EntityRelationshipsToLoad?: string[],
    ): Promise<boolean> {
        const key = CompositeKey.FromID(ID); // first-pk-ok: 'MJ: AI Agent Notes' has the single key ID
        return this.InnerLoad(key, EntityRelationshipsToLoad);
    }

    public override async InnerLoad(
        compositeKey: CompositeKey,
        EntityRelationshipsToLoad?: string[],
    ): Promise<boolean> {
        const loaded = await super.InnerLoad(compositeKey, EntityRelationshipsToLoad);
        if (!loaded) {
            return false;
        }
        const provider = IsMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
        return EnforceAIAgentNoteDirectLoadVisibility(this, this.ContextCurrentUser, provider);
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        if (!result.Success) {
            return result;
        }

        const ownershipError = this.evaluatePersonalNoteOwnershipError();
        if (ownershipError) {
            result.Errors.push(ownershipError);
            result.Success = false;
            return result;
        }

        const canonError = this.evaluateCanonGovernanceError();
        if (canonError) {
            result.Errors.push(canonError);
            result.Success = false;
            return result;
        }

        this.applyServerCanonStamp();
        return result;
    }

    override async Save(options?: EntitySaveOptions): Promise<boolean> {
        try {
            // 0. Enforce personal-note ownership and governed Canon field rules even when
            //    ReplayOnly or SkipAsyncValidation would bypass ValidateAsync.
            if (options?.ReplayOnly || options?.SkipAsyncValidation) {
                const ownershipError = this.evaluatePersonalNoteOwnershipError();
                if (ownershipError) {
                    return this.refuseOperation(this.IsSaved ? 'update' : 'create', ownershipError.Message);
                }
                const canonError = this.evaluateCanonGovernanceError();
                if (canonError) {
                    return this.refuseOperation(this.IsSaved ? 'update' : 'create', canonError.Message);
                }
                this.applyServerCanonStamp();
            }

            // 1. Generate/refresh the embedding. GenerateEmbedding skips it unless the Note is new or
            //    dirty, or its stored vector is from another model (IsEmbeddingStale).
            if (this.Note && this.Note.trim().length > 0) {
                await this.GenerateEmbeddingByFieldName("Note", "EmbeddingVector", "EmbeddingModelID", "EmbeddingVectorBinary");
            } else if (!this.Note || this.Note.trim().length === 0) {
                this.EmbeddingVector = null;
                this.EmbeddingVectorBinary = null;
                this.EmbeddingModelID = null;
            }

            // Capture D62 Constraint approval/change trigger before super.Save clears Dirty flags.
            const wasNewRecord = !this.IsSaved;
            const wasCanonicalActiveConstraint =
                this.IsSaved &&
                this.previousIsCanonical() === true &&
                this.previousStatus() === 'Active' &&
                this.GetFieldByName('Type')?.OldValue === 'Constraint';
            const isNowCanonicalActiveConstraint =
                this.IsCanonical === true &&
                this.Status === 'Active' &&
                this.Type === 'Constraint';
            const shouldScanD62Constraint =
                !options?.ReplayOnly &&
                isNowCanonicalActiveConstraint &&
                (!wasCanonicalActiveConstraint ||
                    this.GetFieldByName('Note')?.Dirty === true ||
                    this.GetFieldByName('AgentID')?.Dirty === true ||
                    this.GetFieldByName('Type')?.Dirty === true);

            // Capture post-commit transaction token BEFORE super.Save() so in-memory vector index
            // mutations are deferred ONLY inside a live DB transaction (Epoch != null / TransactionDepth > 0)
            // and discarded on rollback (Astra R6-H2 / Astra R7-M3 / Opus R7-L4).
            const postCommitProvider = asPostCommitProvider(this.ProviderToUse);
            const postCommitToken = postCommitProvider?.CapturePostCommitToken?.();
            const deferVectorSync =
                postCommitProvider !== null &&
                (postCommitToken?.Epoch != null || (postCommitProvider.TransactionDepth ?? 0) > 0);

            // 2. Persist first — only touch the in-memory vector service on a successful save
            //    so a failed DB write doesn't leave the vector store out of sync.
            const saved = await super.Save(options);
            if (!saved) return false;
            this._serverStampedCanon = null;

            // 2b. D62 detection point #2: when a canonical Constraint note is approved or changed,
            //     scan active personal agent instances and notify contradicting owners first (0 stewards).
            if (shouldScanD62Constraint && this.Note?.trim()) {
                const mdProvider = IsMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
                try {
                    await ScanAndNotifyConflictingInstancesForConstraint(
                        {
                            Kind: 'AgentNote',
                            ID: this.ID,
                            Title: null,
                            Text: this.Note.trim(),
                            AgentID: this.AgentID ?? null,
                            UserID: this.UserID ?? null,
                        },
                        this.ContextCurrentUser,
                        mdProvider,
                    );
                } catch (scanErr: unknown) {
                    LogError(
                        `MJAIAgentNoteEntityServer: D62 constraint conflict scan failed after saving note '${this.ID}': ${scanErr instanceof Error ? scanErr.message : String(scanErr)}`,
                    );
                    AttachD62ConstraintScanWarning(this, 'Note', this.Note, wasNewRecord);
                }
            }

            // 3. Sync the in-memory vector service with the just-persisted Status.
            //    - Injectable (Active/Provisional) + has embedding → (re)insert so retrieval can find it.
            //    - Anything else (Revoked/Archived/Pending, or cleared embedding) → drop the vector
            //      entry. The original vector metadata still holds a reference to the stale
            //      entity instance, so leaving it would leak into future retrievals.
            //    - Inside an open DB transaction (e.g. Supersede Notes settlement), defer until
            //      outermost commit via RunAfterCommit so a rolled-back transaction never leaves
            //      uncommitted notes in AIEngine's singleton vector store (Astra R6-H2).
            const savedId = this.ID;
            const savedStatus = this.Status;
            const hasSavedEmbedding = Boolean(this.EmbeddingVectorBinary || this.EmbeddingVector);
            const savedUser = this.ContextCurrentUser;
            const mdProvider = IsMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : undefined;
            // Astra R7-M3 / Opus R8-M5 / Astra R9-H6: Full detached snapshot carrying EntityInfo and
            // all canonical/scope/author fields for non-reloading test stubs only; whenever the
            // provider supports reloading, a failed or missing reload evicts instead of indexing fallback state.
            const savedNoteSnapshot = Object.freeze({
                EntityInfo: this.EntityInfo,
                ID: this.ID,
                AgentID: this.AgentID,
                UserID: this.UserID,
                CompanyID: this.CompanyID,
                PrimaryScopeEntityID: this.PrimaryScopeEntityID,
                PrimaryScopeRecordID: this.PrimaryScopeRecordID,
                SecondaryScopes: this.SecondaryScopes,
                OriginProposalID: this.OriginProposalID,
                IsCanonical: this.IsCanonical,
                CanonApprovedByUserID: this.CanonApprovedByUserID,
                CanonApprovedAt: this.CanonApprovedAt,
                Type: this.Type,
                Note: this.Note,
                Status: this.Status,
                EmbeddingModelID: this.EmbeddingModelID,
                EmbeddingVector: this.EmbeddingVector,
                EmbeddingVectorBinary: this.EmbeddingVectorBinary,
            }) as unknown as MJAIAgentNoteEntity;
            const syncVectorIndex = async (): Promise<void> => {
                // Astra R9-H5: Never mutate global AIEngine.Instance's vector index from a different DB provider.
                if (mdProvider && !isAIEngineBoundToProvider(mdProvider)) {
                    return;
                }
                if (AIEngine.Instance.Loaded === false && typeof AIEngine.Instance.Config === 'function' && savedUser) {
                    await AIEngine.Instance.Config(false, savedUser, mdProvider);
                    if (mdProvider && !isAIEngineBoundToProvider(mdProvider)) {
                        return;
                    }
                    if (typeof AIEngine.Instance.RefreshNoteEmbeddings === 'function') {
                        await AIEngine.Instance.RefreshNoteEmbeddings(savedUser);
                    }
                } else {
                    await AIEngine.Instance.EnsureLoaded();
                    if (mdProvider && !isAIEngineBoundToProvider(mdProvider)) {
                        return;
                    }
                }
                let noteToIndex: MJAIAgentNoteEntity | null = deferVectorSync ? savedNoteSnapshot : this;
                let effectiveStatus = savedStatus;
                let effectiveHasEmbedding = hasSavedEmbedding;
                if (deferVectorSync && mdProvider && typeof mdProvider.GetEntityObject === 'function' && savedId) {
                    try {
                        const committed = await mdProvider.GetEntityObject<MJAIAgentNoteEntity>(AI_AGENT_NOTES_ENTITY_NAME, savedUser);
                        if (committed && (await committed.InnerLoad(CompositeKey.FromID(savedId)))) { // first-pk-ok: MJ: AI Agent Notes single PK ID
                            noteToIndex = committed;
                            effectiveStatus = committed.Status;
                            effectiveHasEmbedding = Boolean(committed.EmbeddingVectorBinary || committed.EmbeddingVector);
                        } else {
                            // Astra R9-H6: Row was deleted concurrently or not visible after commit — evict rather than reintroducing stale data.
                            noteToIndex = null;
                        }
                    } catch {
                        // Astra R9-H6: Reload failed — evict rather than indexing a plain snapshot that could bypass EntityInfo field security.
                        noteToIndex = null;
                    }
                }
                if (noteToIndex && IsInjectableNoteStatus(effectiveStatus) && effectiveHasEmbedding) {
                    try {
                        AIEngine.Instance.AddOrUpdateSingleNoteEmbedding(noteToIndex);
                    } catch (vecErr: unknown) {
                        const msg = vecErr instanceof Error ? vecErr.message : String(vecErr);
                        if (
                            msg.includes('note vector service not initialized') &&
                            typeof AIEngine.Instance.RefreshNoteEmbeddings === 'function'
                        ) {
                            await AIEngine.Instance.RefreshNoteEmbeddings(savedUser);
                            AIEngine.Instance.AddOrUpdateSingleNoteEmbedding(noteToIndex);
                        } else {
                            throw vecErr;
                        }
                    }
                } else {
                    AIEngine.Instance.RemoveSingleNoteEmbedding(savedId);
                }
            };
            if (deferVectorSync && postCommitProvider?.RunAfterCommit) {
                postCommitProvider.RunAfterCommit(
                    syncVectorIndex,
                    `MJAIAgentNoteEntityServer.SyncNoteEmbedding(${savedId})`,
                    postCommitToken,
                );
            } else {
                await syncVectorIndex();
            }
            return true;
        } catch (e) {
            LogError(`Failed to save AI Agent Note: ${e instanceof Error ? e.message : String(e)}`, undefined, e);
            // Let the parent class handle LatestResult error propagation
            return false;
        }
    }

    override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (!this.enforceDeleteOwnership()) {
            return false;
        }
        const postCommitProvider = asPostCommitProvider(this.ProviderToUse);
        const postCommitToken = postCommitProvider?.CapturePostCommitToken?.();
        const deferVectorSync =
            postCommitProvider !== null &&
            (postCommitToken?.Epoch != null || (postCommitProvider.TransactionDepth ?? 0) > 0);
        const id = this.ID;
        const mdProvider = IsMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : undefined;
        const deleted = await super.Delete(options);
        if (deleted && id) {
            const removeFromVectorIndex = (): void => {
                if (mdProvider && !isAIEngineBoundToProvider(mdProvider)) {
                    return;
                }
                AIEngine.Instance.RemoveSingleNoteEmbedding(id);
            };
            if (deferVectorSync && postCommitProvider?.RunAfterCommit) {
                postCommitProvider.RunAfterCommit(
                    async () => {
                        removeFromVectorIndex();
                    },
                    `MJAIAgentNoteEntityServer.RemoveNoteEmbedding(${id})`,
                    postCommitToken,
                );
            } else {
                removeFromVectorIndex();
            }
        }
        return deleted;
    }

    private evaluatePersonalNoteOwnershipError(): ValidationErrorInfo | null {
        const user = this.ContextCurrentUser;
        const isDatabaseProvider = IsMetadataProvider(this.ProviderToUse) && this.ProviderToUse.ProviderType === 'Database';
        if (!user) {
            if (isDatabaseProvider) {
                return new ValidationErrorInfo(
                    'UserID',
                    'An authenticated user context is required to save an AI Agent Note.',
                    this.UserID,
                    ValidationErrorType.Failure,
                );
            }
            return null;
        }
        if (IsAIAgentNoteSecurityExemptUser(user)) {
            return null;
        }
        if (IsSetByTransactionVariable(this, ['UserID', 'ID'])) {
            return new ValidationErrorInfo(
                'UserID',
                'UserID and ID on MJ: AI Agent Notes cannot be assigned via transaction variables.',
                this.UserID,
                ValidationErrorType.Failure,
            );
        }
        const rawOldOwner = this.GetFieldByName('UserID')?.OldValue;
        const preSaveOwnerId = typeof rawOldOwner === 'string' && rawOldOwner.trim().length > 0
            ? rawOldOwner.trim()
            : null;
        if (preSaveOwnerId && !UUIDsEqual(preSaveOwnerId, user.ID)) {
            return new ValidationErrorInfo(
                'UserID',
                'AI Agent Notes belonging to another user cannot be modified.',
                this.UserID,
                ValidationErrorType.Failure,
            );
        }
        const targetOwnerId = typeof this.UserID === 'string' && this.UserID.trim().length > 0
            ? this.UserID.trim()
            : null;
        if (targetOwnerId && !UUIDsEqual(targetOwnerId, user.ID)) {
            return new ValidationErrorInfo(
                'UserID',
                'Cannot assign an AI Agent Note to another user.',
                this.UserID,
                ValidationErrorType.Failure,
            );
        }
        return null;
    }

    private enforceDeleteOwnership(): boolean {
        const user = this.ContextCurrentUser;
        const isDatabaseProvider = IsMetadataProvider(this.ProviderToUse) && this.ProviderToUse.ProviderType === 'Database';
        if (!user) {
            if (isDatabaseProvider) {
                return this.refuseOperation('delete', 'An authenticated user context is required to delete an AI Agent Note.');
            }
            return true;
        }
        // Astra R14-H7: Refuse direct deletion of unsettled proposal-owned Pending or Provisional notes
        // outside an authorized server proposal settlement/withdrawal scope (even for Owners/Admins).
        const originField = this.GetFieldByName('OriginProposalID');
        const oldOrigin =
            !originField?.NotLoaded && typeof originField?.OldValue === 'string' && originField.OldValue.trim().length > 0
                ? originField.OldValue.trim()
                : null;
        const effectiveOrigin = oldOrigin ?? (this.OriginProposalID?.trim() || null);
        const prevStatus = this.previousStatus() ?? this.Status;
        const isUnsettledProposalNote =
            Boolean(effectiveOrigin) && (prevStatus === 'Pending' || prevStatus === 'Provisional');
        if (
            (isUnsettledProposalNote || (originField?.NotLoaded && (prevStatus === 'Pending' || prevStatus === 'Provisional'))) &&
            !IsInAgentNoteProposalLinkScope(user, this.ID)
        ) {
            return this.refuseOperation(
                'delete',
                'Proposal-owned Pending or Provisional MJ: AI Agent Notes cannot be deleted directly; settle or withdraw the owning learning-cycle proposal instead.',
            );
        }
        if (IsAIAgentNoteSecurityExemptUser(user)) {
            return true;
        }
        const rawOldOwner = this.GetFieldByName('UserID')?.OldValue;
        const preSaveOwnerId =
            (typeof rawOldOwner === 'string' && rawOldOwner.trim().length > 0 ? rawOldOwner.trim() : null) ??
            (typeof this.UserID === 'string' && this.UserID.trim().length > 0 ? this.UserID.trim() : null);
        if (preSaveOwnerId && !UUIDsEqual(preSaveOwnerId, user.ID)) {
            return this.refuseOperation('delete', 'AI Agent Notes belonging to another user cannot be deleted.');
        }
        return true;
    }

    private evaluateCanonGovernanceError(): ValidationErrorInfo | null {
        if (IsSetByTransactionVariable(this, [...AGENT_NOTE_CANON_GOVERNED_FIELDS])) {
            return new ValidationErrorInfo(
                'IsCanonical',
                'IsCanonical, CanonApprovedByUserID, CanonApprovedAt, and OriginProposalID are server-governed Canon fields and cannot be bound via transaction variables.',
                this.IsCanonical,
                ValidationErrorType.Failure,
            );
        }

        const originProposalErr = this.evaluateOriginProposalIdError();
        if (originProposalErr) {
            return originProposalErr;
        }

        const proposalDraftErr = this.evaluateProposalOwnedDraftMutationError();
        if (proposalDraftErr) {
            return proposalDraftErr;
        }

        const stampError = this.evaluateClientCanonStampError();
        if (stampError) {
            return stampError;
        }

        const isCanonicalChanged = this.isCanonicalMutationRequested();
        if (isCanonicalChanged) {
            if (!IsInAgentNoteCanonPromotionScope(this.ContextCurrentUser)) {
                return new ValidationErrorInfo(
                    'IsCanonical',
                    'Setting or modifying "IsCanonical" on MJ: AI Agent Notes is a server-only Canon governance operation until Wave 5 promotion is enabled, and cannot be set or modified by a client.',
                    this.IsCanonical,
                    ValidationErrorType.Failure,
                );
            }
            if (this.IsCanonical === true && this.Status === 'Active' && !this.ContextCurrentUser?.ID) {
                return new ValidationErrorInfo(
                    'IsCanonical',
                    'Promoting an Active AI Agent Note to Canon requires an authenticated ContextCurrentUser so CanonApprovedByUserID can be stamped.',
                    this.IsCanonical,
                    ValidationErrorType.Failure,
                );
            }
        }

        return null;
    }

    private evaluateOriginProposalIdError(): ValidationErrorInfo | null {
        const nextOrigin = this.OriginProposalID?.trim() || null;
        const field = this.GetFieldByName('OriginProposalID');
        if (!this.IsSaved) {
            if (nextOrigin !== null || (field?.Dirty && nextOrigin !== null)) {
                if (!IsInAgentNoteProposalLinkScope(this.ContextCurrentUser, this.ID)) {
                    return new ValidationErrorInfo(
                        'OriginProposalID',
                        '"OriginProposalID" on MJ: AI Agent Notes is a server-managed proposal ownership link and cannot be set directly by a client.',
                        this.OriginProposalID,
                        ValidationErrorType.Failure,
                    );
                }
            }
            return null;
        }

        if (field?.NotLoaded) {
            if (nextOrigin !== null || field.Dirty) {
                return new ValidationErrorInfo(
                    'OriginProposalID',
                    '"OriginProposalID" on MJ: AI Agent Notes cannot be modified when its stored value was not loaded.',
                    this.OriginProposalID,
                    ValidationErrorType.Failure,
                );
            }
            return null;
        }

        const oldOrigin =
            typeof field?.OldValue === 'string' && field.OldValue.trim().length > 0
                ? field.OldValue.trim()
                : null;
        const changed =
            (oldOrigin === null) !== (nextOrigin === null) ||
            (oldOrigin !== null && nextOrigin !== null && !UUIDsEqual(oldOrigin, nextOrigin));
        if (!changed) {
            return null;
        }
        if (oldOrigin !== null) {
            return new ValidationErrorInfo(
                'OriginProposalID',
                '"OriginProposalID" on MJ: AI Agent Notes is immutable once linked to a proposal and cannot be overwritten or cleared.',
                this.OriginProposalID,
                ValidationErrorType.Failure,
            );
        }
        if (!IsInAgentNoteProposalLinkScope(this.ContextCurrentUser, this.ID)) {
            return new ValidationErrorInfo(
                'OriginProposalID',
                '"OriginProposalID" on MJ: AI Agent Notes is a server-managed proposal ownership link and may only be stamped inside an authorized server proposal scope.',
                this.OriginProposalID,
                ValidationErrorType.Failure,
            );
        }
        return null;
    }

    /**
     * Guards proposal-owned `Pending` draft notes against unauthorized direct activation,
     * status mutation, or content tampering outside an authorized server settlement /
     * withdrawal scope (Astra R6-H1 / Opus R6-M5 / Astra R7-M2 / Opus R7-L12).
     */
    private evaluateProposalOwnedDraftMutationError(): ValidationErrorInfo | null {
        if (!this.IsSaved) {
            return null;
        }
        const originField = this.GetFieldByName('OriginProposalID');
        const statusField = this.GetFieldByName('Status');
        const oldOrigin =
            !originField?.NotLoaded && typeof originField?.OldValue === 'string' && originField.OldValue.trim().length > 0
                ? originField.OldValue.trim()
                : null;
        const effectiveOrigin = oldOrigin ?? (this.OriginProposalID?.trim() || null);
        const prevStatus = this.previousStatus();
        const statusChanged =
            statusField?.Dirty === true ||
            IsSetByTransactionVariable(this, ['Status']) ||
            (prevStatus !== null && prevStatus !== this.Status);
        const hasMaterialChanges = this.hasMaterialCanonFieldChanges();

        // Astra R7-M2: Fail closed if OriginProposalID was not loaded while Status OR any material
        // note field is changing (partial projections cannot bypass proposal-owned draft protection).
        if (originField?.NotLoaded && (statusChanged || hasMaterialChanges)) {
            if (!IsInAgentNoteProposalLinkScope(this.ContextCurrentUser, this.ID)) {
                return new ValidationErrorInfo(
                    statusChanged ? 'Status' : 'Note',
                    'Cannot modify Status or material content on MJ: AI Agent Notes when OriginProposalID was not loaded outside an authorized server proposal scope.',
                    statusChanged ? this.Status : this.Note,
                    ValidationErrorType.Failure,
                );
            }
            return null;
        }

        if (!effectiveOrigin) {
            return null;
        }

        // Astra R7-M2 / R14-H7 / Opus R15-M11: Protect EVERY unsettled proposal-owned note (Pending
        // OR Provisional) against direct activation/transition/material edits AND prevent direct
        // resurrection of Archived/Revoked proposal-owned notes back to Active/Provisional outside
        // an authorized server proposal settlement/withdrawal scope.
        const unknownPriorStatus = statusField?.NotLoaded === true || prevStatus === null;
        const wasUnsettledProposalNote = prevStatus === 'Pending' || prevStatus === 'Provisional';
        const enteringUnsettledProposalNote =
            (this.Status === 'Pending' || this.Status === 'Provisional') && prevStatus !== this.Status;
        const resurrectingRetiredProposalNote =
            (prevStatus === 'Archived' || prevStatus === 'Revoked') &&
            (this.Status === 'Active' || this.Status === 'Provisional');
        const mutatingUnsettledStatusOrContent =
            wasUnsettledProposalNote && (statusChanged || hasMaterialChanges);
        const unknownStatusMutation = unknownPriorStatus && (statusChanged || hasMaterialChanges);

        if (
            mutatingUnsettledStatusOrContent ||
            enteringUnsettledProposalNote ||
            resurrectingRetiredProposalNote ||
            unknownStatusMutation
        ) {
            if (!IsInAgentNoteProposalLinkScope(this.ContextCurrentUser, this.ID)) {
                return new ValidationErrorInfo(
                    'Status',
                    resurrectingRetiredProposalNote
                        ? 'Archived or Revoked proposal-owned MJ: AI Agent Notes cannot be reactivated directly; settle a new learning-cycle proposal instead.'
                        : 'Proposal-owned Pending or Provisional MJ: AI Agent Notes cannot be activated, transitioned, or edited directly; settle or withdraw the owning learning-cycle proposal instead.',
                    this.Status,
                    ValidationErrorType.Failure,
                );
            }
        }
        return null;
    }

    private evaluateClientCanonStampError(): ValidationErrorInfo | null {
        if (this.matchesLastServerCanonStamp()) {
            return null;
        }

        if (!this.IsSaved) {
            if (this.CanonApprovedByUserID != null || this.GetFieldByName('CanonApprovedByUserID')?.Dirty) {
                return this.clientStampError('CanonApprovedByUserID', this.CanonApprovedByUserID);
            }
            if (this.CanonApprovedAt != null || this.GetFieldByName('CanonApprovedAt')?.Dirty) {
                return this.clientStampError('CanonApprovedAt', this.CanonApprovedAt);
            }
            return null;
        }

        for (const fieldName of AGENT_NOTE_CANON_STAMP_FIELDS) {
            const field = this.GetFieldByName(fieldName);
            if (field?.Dirty) {
                const value = fieldName === 'CanonApprovedByUserID'
                    ? this.CanonApprovedByUserID
                    : this.CanonApprovedAt;
                return this.clientStampError(fieldName, value);
            }
        }
        return null;
    }

    private isCanonicalMutationRequested(): boolean {
        const nextCanonical = this.IsCanonical === true;
        if (!this.IsSaved) {
            return nextCanonical;
        }
        const field = this.GetFieldByName('IsCanonical');
        if (field?.NotLoaded) {
            // Fail closed when stored IsCanonical was not loaded and caller is touching or asserting true.
            return nextCanonical || field.Dirty === true;
        }
        const prevCanonical = this.previousIsCanonical();
        if (prevCanonical === null) {
            return nextCanonical || field?.Dirty === true;
        }
        return prevCanonical !== nextCanonical || field?.Dirty === true;
    }

    private previousIsCanonical(): boolean | null {
        const field = this.GetFieldByName('IsCanonical');
        if (field?.NotLoaded) {
            return null;
        }
        const oldValue: unknown = field?.OldValue;
        if (typeof oldValue === 'boolean') {
            return oldValue;
        }
        if (oldValue === 1 || oldValue === 0) {
            return oldValue === 1;
        }
        return null;
    }

    private previousStatus(): MJAIAgentNoteEntity['Status'] | null {
        const field = this.GetFieldByName('Status');
        if (field?.NotLoaded) {
            return null;
        }
        const oldValue: unknown = field?.OldValue;
        return oldValue === 'Pending' ||
            oldValue === 'Active' ||
            oldValue === 'Archived' ||
            oldValue === 'Revoked' ||
            oldValue === 'Provisional'
            ? oldValue
            : null;
    }

    private matchesLastServerCanonStamp(): boolean {
        if (!this._serverStampedCanon) {
            return false;
        }
        return (
            (this.CanonApprovedByUserID ?? null) === (this._serverStampedCanon.CanonApprovedByUserID ?? null) &&
            dateToMillis(this.CanonApprovedAt) === this._serverStampedCanon.CanonApprovedAtMs
        );
    }

    private clientStampError(field: AgentNoteCanonStampField, value: unknown): ValidationErrorInfo {
        return new ValidationErrorInfo(
            field,
            `"${field}" is a server-maintained Canon approval stamp (D54) and cannot be set or modified by a client.`,
            value,
            ValidationErrorType.Failure,
        );
    }

    /** True when an existing note dirties or variable-binds any material content or scope field (Finding 58). */
    private hasMaterialCanonFieldChanges(): boolean {
        if (!this.IsSaved) {
            return false;
        }
        if (AGENT_NOTE_CANON_MATERIAL_FIELDS.some((fieldName) => this.GetFieldByName(fieldName)?.Dirty === true)) {
            return true;
        }
        return IsSetByTransactionVariable(this, [...AGENT_NOTE_CANON_MATERIAL_FIELDS]);
    }

    /**
     * Applies server-owned Canon approval stamp lifecycle rules after validation passes:
     * - Promoting to canonical (`IsCanonical === true`) while `Status === 'Active'` inside
     *   {@link AI_AGENT_NOTE_CANON_PROMOTION_OPERATION} (and without an unapproved material rewrite
     *   on an already-approved note): stamps `CanonApprovedByUserID` and `CanonApprovedAt` from
     *   `ContextCurrentUser` and current UTC time.
     * - Demoting (`IsCanonical === false`), transitioning `Status` out of `'Active'`, or editing
     *   any material content/scope field (`Note`, `Type`, `AgentID`, `UserID`, `CompanyID`,
     *   `PrimaryScopeEntityID`, `PrimaryScopeRecordID`, `SecondaryScopes`) on an existing canonical
     *   note (Finding 58): clears `CanonApprovedByUserID` and `CanonApprovedAt` to `null`.
     */
    private applyServerCanonStamp(): void {
        const nextCanonical = this.IsCanonical === true;
        const prevCanonical = this.IsSaved ? this.previousIsCanonical() : false;
        const prevStatus = this.IsSaved ? this.previousStatus() : null;
        const nextStatus = this.Status;
        const inScope = IsInAgentNoteCanonPromotionScope(this.ContextCurrentUser);
        const materialEdited = this.IsSaved && prevCanonical === true && this.hasMaterialCanonFieldChanges();

        if (materialEdited) {
            this.CanonApprovedByUserID = null;
            this.CanonApprovedAt = null;
            this._serverStampedCanon = {
                CanonApprovedByUserID: null,
                CanonApprovedAtMs: null,
            };
            return;
        }

        if (nextCanonical && nextStatus === 'Active') {
            const enteringCanonical = !this.IsSaved || prevCanonical !== true || prevStatus !== 'Active';
            if (enteringCanonical && inScope && this.ContextCurrentUser?.ID) {
                const now = new Date();
                const approverUserId = this.resolveCanonPromotionApproverUserId();
                this.CanonApprovedByUserID = approverUserId;
                this.CanonApprovedAt = now;
                this._serverStampedCanon = {
                    CanonApprovedByUserID: approverUserId,
                    CanonApprovedAtMs: now.getTime(),
                };
            }
            return;
        }

        const demoting = this.IsSaved && prevCanonical === true && !nextCanonical;
        const leavingActive = this.IsSaved && prevCanonical === true && nextStatus !== 'Active';
        const newNonActiveCanonical = !this.IsSaved && nextCanonical && nextStatus !== 'Active';

        if (demoting || leavingActive || newNonActiveCanonical) {
            this.CanonApprovedByUserID = null;
            this.CanonApprovedAt = null;
            this._serverStampedCanon = {
                CanonApprovedByUserID: null,
                CanonApprovedAtMs: null,
            };
        }
    }

    private resolveCanonPromotionApproverUserId(): string {
        const user = this.ContextCurrentUser;
        const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
            [AI_AGENT_NOTE_CANON_PROMOTION_OPERATION],
            AI_AGENT_NOTES_ENTITY_NAME,
        );
        const frameMatchesContext =
            frame != null &&
            (!frame.userId || (user != null && UUIDsEqual(frame.userId, user.ID))) &&
            (!frame.targetRecordId || !this.ID?.trim() || UUIDsEqual(frame.targetRecordId, this.ID));
        if (frameMatchesContext && frame.onBehalfOfUserId?.trim()) {
            return frame.onBehalfOfUserId.trim();
        }
        return user!.ID;
    }

    private refuseOperation(type: BaseEntityResult['Type'], message: string): false {
        const result = new BaseEntityResult();
        result.Success = false;
        result.Type = type;
        result.Message = message;
        result.StartedAt = new Date();
        result.EndedAt = new Date();
        this.RegisterResultHistoryEntry(result);
        return false;
    }
}
