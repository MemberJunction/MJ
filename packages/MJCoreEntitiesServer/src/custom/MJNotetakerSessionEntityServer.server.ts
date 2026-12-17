import {
    BaseEntity,
    BaseEntityResult,
    EntitySaveOptions,
    IMetadataProvider,
    LogError,
    ServerOperationScopeManager,
    UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
    WellKnownUserSource,
} from '@memberjunction/core';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
    MJNotetakerSessionEntity,
    MJTranscriptEntity,
} from '@memberjunction/core-entities';

/**
 * Fields on `MJ: Notetaker Sessions` that are strictly server-managed (ownership, retention
 * policy, visibility scope, mandatory disclosure evidence, shard/audio purge timestamps, and
 * capture timing). Non-`System` callers cannot set them on create or mutate them on update
 * via generated CRUD/GraphQL mutations (B3 / F24).
 */
export const SERVER_MANAGED_NOTETAKER_SESSION_FIELDS: readonly string[] = Object.freeze([
    'OwnerUserID',
    'AudioRetentionPolicy',
    'VisibilityScope',
    'DisclosureMethod',
    'DisclosureNoticeText',
    'DisclosurePostedAt',
    'ShardsPurgedAt',
    'FailedShardRetentionUntil',
    'AudioDeleteAfterAt',
    'AudioFileID',
    'LiveAgentSessionID',
    'StartedAt',
    'EndedAt',
    'DurationMs',
]);

/**
 * Remote Operation keys authorized to transition a `MJ: Notetaker Sessions` record past
 * `'Preparing'` (F23). Direct client CRUD mutations (`IsInDirectClientCrud`) are refused from
 * advancing session status past `'Preparing'` even under privileged/System API keys.
 */
export const NOTETAKER_SERVER_STATUS_OPERATION_KEYS: readonly string[] = Object.freeze([
    'Notetaker.StartSession',
    'Notetaker.FinalizeAndTranscribe',
    'Notetaker.GenerateEnhancedNotes',
    'Notetaker.AudioRetentionSweep',
]);

/**
 * Safe untouched SQL column defaults hydrated by `BaseEntity.NewRecord()` when a client creates
 * a `'Preparing'` session without explicitly modifying those fields.
 */
const SAFE_UNMODIFIED_CREATE_DEFAULTS: Readonly<Record<string, string>> = Object.freeze({
    AudioRetentionPolicy: 'Delete After Transcription',
    VisibilityScope: 'Private',
});

/**
 * Validates that a non-`System` client create or update of `MJ: Notetaker Sessions` does not:
 * 1. Forge or modify any server-managed ownership/retention/visibility/disclosure/lifecycle/purge field.
 * 2. Create a session in an active/recording status (only `'Preparing'` is permitted on client create).
 * 3. Transition `Status` to an active capture/completion state on client update (only `'Cancelled'` is
 *    permitted directly from client updates; `Recording`/`Paused`/`Transcribing`/`Enhancing`/`Completed`/`Failed`
 *    transitions are driven exclusively server-side by `BaseNotetaker` Remote Operations).
 */
export function ValidateNotetakerSessionClientMutation(params: {
    isSaved: boolean;
    isSystemUser: boolean;
    status: MJNotetakerSessionEntity['Status'];
    statusDirty: boolean;
    inDirectClientCrud?: boolean;
    hasAuthorizedServerOp?: boolean;
    serverManagedFieldStates: ReadonlyArray<{
        readonly Name: string;
        readonly Value: unknown;
        readonly Dirty: boolean;
    }>;
}): string | null {
    // F23: Direct client CRUD boundaries (e.g. GraphQL Create/Update mutations) can NEVER move a
    // session past 'Preparing' (except to 'Cancelled'), even when invoked under a System API key,
    // unless inside an authorized Notetaker server operation scope.
    if (params.inDirectClientCrud && !params.hasAuthorizedServerOp) {
        if (!params.isSaved && params.status !== 'Preparing') {
            return `Session status transitions past 'Preparing' are only permitted through Notetaker server Remote Operations (received '${params.status}').`;
        }
        if (params.isSaved && params.statusDirty && params.status !== 'Cancelled') {
            return `Session status transition to '${params.status}' is only permitted through Notetaker server Remote Operations.`;
        }
    }

    if (params.isSystemUser) {
        return null;
    }

    for (const field of params.serverManagedFieldStates) {
        if (!params.isSaved) {
            if (field.Dirty) {
                return `Field '${field.Name}' is server-managed and cannot be set directly by client callers.`;
            }
            if (field.Value !== null && field.Value !== undefined && field.Value !== '') {
                const safeDefault = SAFE_UNMODIFIED_CREATE_DEFAULTS[field.Name];
                if (!safeDefault || field.Value !== safeDefault) {
                    return `Field '${field.Name}' is server-managed and cannot be set directly by client callers.`;
                }
            }
        } else if (field.Dirty) {
            return `Field '${field.Name}' is server-managed and cannot be modified directly by client callers.`;
        }
    }

    if (!params.isSaved) {
        if (params.status !== 'Preparing') {
            return `New notetaker sessions created by client callers must start in 'Preparing' status (received '${params.status}').`;
        }
    } else if (params.statusDirty && params.status !== 'Cancelled') {
        return `Status transition to '${params.status}' is server-managed; client callers may only cancel a session.`;
    }

    return null;
}

/**
 * Server-side entity subclass for `MJ: Notetaker Sessions`:
 * 1. Prevents client-side forgery of server-managed fields (`OwnerUserID`, `AudioRetentionPolicy`,
 *    `VisibilityScope`, mandatory disclosure fields, lifecycle timestamps) and active status
 *    transitions regardless of provider type (B3 / F23 / F24).
 *    Because `OwnerUserID` is required and strictly server-managed, new sessions are created
 *    exclusively through the `Notetaker.StartSession` Remote Operation (which derives
 *    `OwnerUserID` from the authenticated request user under System authority), while non-System
 *    CRUD updates remain limited to owner-writable fields (`ScratchpadMarkdown`, `Title`, or
 *    cancelling a session via `Status = 'Cancelled'`).
 * 2. Ensures transitions past `'Preparing'` through client-facing paths occur exclusively through
 *    the server Notetaker Remote Operations.
 * 3. Verifies that any `TranscriptID` linked by a non-`System` caller belongs to a transcript
 *    owned by that same caller (B1 defense-in-depth alongside DB RLS).
 */
@RegisterClass(BaseEntity, 'MJ: Notetaker Sessions')
export class MJNotetakerSessionEntityServer extends MJNotetakerSessionEntity {
    public override get EnforceSyncValidateOnTransactionVariable(): boolean {
        return true;
    }

    public override Validate(): ValidationResult {
        const result = super.Validate();
        const syncRefusal = this.validateSessionSync();
        if (syncRefusal) {
            result.Errors.push(
                new ValidationErrorInfo('Status', syncRefusal, this.Status, ValidationErrorType.Failure)
            );
        }
        result.Success = result.Success && result.Errors.length === 0;
        return result;
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        const provider = this.ProviderToUse as unknown as IMetadataProvider | undefined;
        const asyncRefusal = await this.validateSessionTranscriptOwnership(provider);
        if (asyncRefusal) {
            result.Errors.push(
                new ValidationErrorInfo('TranscriptID', asyncRefusal, this.TranscriptID, ValidationErrorType.Failure)
            );
        }
        result.Success = result.Success && result.Errors.length === 0;
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const provider = this.ProviderToUse as unknown as IMetadataProvider | undefined;
        const refusal = await this.validateSessionSave(provider);
        if (refusal) {
            this.recordDenied(refusal, this.IsSaved ? 'update' : 'create');
            return false;
        }
        return super.Save(options);
    }

    private resolveActingUser(): UserInfo | undefined {
        return this.ActiveUser ?? this.ContextCurrentUser ?? undefined;
    }

    private validateSessionSync(): string | null {
        const user = this.resolveActingUser();
        const isSystemUser = user ? WellKnownUserSource.Instance.IsSystemUser(user) : false;
        const inDirectClientCrud = ServerOperationScopeManager.Instance.IsInDirectClientCrud();
        const hasAuthorizedServerOp = Boolean(
            ServerOperationScopeManager.Instance.GetActiveOperationFrame(
                NOTETAKER_SERVER_STATUS_OPERATION_KEYS,
                'MJ: Notetaker Sessions'
            )
        );

        const statusField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('Status') : undefined;
        const managedStates = SERVER_MANAGED_NOTETAKER_SESSION_FIELDS.map(name => {
            const field = typeof this.GetFieldByName === 'function' ? this.GetFieldByName(name) : undefined;
            return {
                Name: name,
                Value: field?.Value ?? null,
                Dirty: Boolean(field?.Dirty),
            };
        });

        const clientMutationRefusal = ValidateNotetakerSessionClientMutation({
            isSaved: this.IsSaved,
            isSystemUser,
            status: this.Status,
            statusDirty: Boolean(statusField?.Dirty),
            inDirectClientCrud,
            hasAuthorizedServerOp,
            serverManagedFieldStates: managedStates,
        });
        if (clientMutationRefusal) {
            return clientMutationRefusal;
        }

        if (!isSystemUser && (!user || !user.ID?.trim())) {
            return 'Authenticated user context is required to create or update a notetaker session.';
        }

        return null;
    }

    private async validateSessionTranscriptOwnership(provider: IMetadataProvider | undefined): Promise<string | null> {
        const user = this.resolveActingUser();
        const isSystemUser = user ? WellKnownUserSource.Instance.IsSystemUser(user) : false;
        if (isSystemUser || !user || !user.ID?.trim()) {
            return null;
        }

        const transcriptField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('TranscriptID') : undefined;
        const transcriptChanged = !this.IsSaved ? Boolean(this.TranscriptID) : Boolean(transcriptField?.Dirty);
        if (transcriptChanged && this.TranscriptID) {
            if (!provider) {
                return 'Unable to verify transcript ownership.';
            }
            return await this.verifyCallerOwnsTranscript(provider, user, this.TranscriptID);
        }

        return null;
    }

    private async validateSessionSave(provider: IMetadataProvider | undefined): Promise<string | null> {
        const syncRefusal = this.validateSessionSync();
        if (syncRefusal) {
            return syncRefusal;
        }
        return await this.validateSessionTranscriptOwnership(provider);
    }

    private async verifyCallerOwnsTranscript(
        provider: IMetadataProvider,
        user: UserInfo,
        transcriptId: string
    ): Promise<string | null> {
        try {
            const lookupUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? user;
            const transcript = await provider.GetEntityObject<MJTranscriptEntity>('MJ: Transcripts', lookupUser);
            const loaded = await transcript.Load(transcriptId);
            if (!loaded || !UUIDsEqual(transcript.OwnerUserID, user.ID)) {
                return 'A notetaker session can only be linked to a transcript owned by the session owner.';
            }
            return null;
        } catch (error) {
            LogError(
                `MJNotetakerSessionEntityServer.verifyCallerOwnsTranscript failed closed for transcript ${transcriptId}: ${
                    error instanceof Error ? error.message : String(error)
                }`
            );
            return 'Unable to verify transcript ownership.';
        }
    }

    private recordDenied(message: string, type: 'create' | 'update'): void {
        const result = new BaseEntityResult();
        result.Success = false;
        result.Type = type;
        result.Message = message;
        result.StartedAt = new Date();
        result.EndedAt = new Date();
        this.RegisterResultHistoryEntry(result);
    }
}
