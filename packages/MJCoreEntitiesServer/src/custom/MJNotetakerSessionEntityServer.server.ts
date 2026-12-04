import {
    BaseEntity,
    BaseEntityResult,
    EntitySaveOptions,
    IMetadataProvider,
    LogError,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
    MJNotetakerSessionEntity,
    MJTranscriptEntity,
} from '@memberjunction/core-entities';

/**
 * Fields on `MJ: Notetaker Sessions` that are strictly server-managed (evidence of mandatory
 * disclosure, shard/audio purge timestamps, and capture timing). Non-`System` callers cannot
 * set them on create or mutate them on update via generated CRUD/GraphQL mutations (B3).
 */
export const SERVER_MANAGED_NOTETAKER_SESSION_FIELDS: readonly string[] = Object.freeze([
    'DisclosureMethod',
    'DisclosureNoticeText',
    'DisclosurePostedAt',
    'ShardsPurgedAt',
    'FailedShardRetentionUntil',
    'AudioDeleteAfterAt',
    'AudioFileID',
    'StartedAt',
    'EndedAt',
    'DurationMs',
]);

/**
 * Validates that a non-`System` client create or update of `MJ: Notetaker Sessions` does not:
 * 1. Forge or modify any server-managed disclosure/lifecycle/purge field.
 * 2. Create a session in an active/recording status (only `'Preparing'` is permitted on client create).
 * 3. Transition `Status` to an active capture/completion state on client update (only `'Cancelled'` is
 *    permitted directly from client updates; `Recording`/`Paused`/`Transcribing`/`Enhancing`/`Completed`/`Failed`
 *    transitions are driven exclusively server-side by `BaseNotetaker`).
 */
export function ValidateNotetakerSessionClientMutation(params: {
    isSaved: boolean;
    isSystemUser: boolean;
    status: MJNotetakerSessionEntity['Status'];
    statusDirty: boolean;
    serverManagedFieldStates: ReadonlyArray<{
        readonly Name: string;
        readonly Value: unknown;
        readonly Dirty: boolean;
    }>;
}): string | null {
    if (params.isSystemUser) {
        return null;
    }

    for (const field of params.serverManagedFieldStates) {
        if (!params.isSaved) {
            if (field.Value !== null && field.Value !== undefined && field.Value !== '') {
                return `Field '${field.Name}' is server-managed and cannot be set directly by client callers.`;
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
 * 1. Prevents client-side forgery of mandatory disclosure fields, lifecycle timestamps, and
 *    active recording/completion status transitions (B3).
 * 2. Verifies that any `TranscriptID` linked by a non-`System` caller belongs to a transcript
 *    owned by that same caller (B1 defense-in-depth alongside DB RLS).
 */
@RegisterClass(BaseEntity, 'MJ: Notetaker Sessions')
export class MJNotetakerSessionEntityServer extends MJNotetakerSessionEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const provider = this.ProviderToUse as unknown as IMetadataProvider | undefined;
        if (provider?.ProviderType === 'Database') {
            const refusal = await this.validateSessionSave(provider);
            if (refusal) {
                this.recordDenied(refusal, this.IsSaved ? 'update' : 'create');
                return false;
            }
        }
        return super.Save(options);
    }

    private async validateSessionSave(provider: IMetadataProvider): Promise<string | null> {
        const user = this.ContextCurrentUser;
        const isSystemUser = user ? WellKnownUserSource.Instance.IsSystemUser(user) : false;
        if (isSystemUser) {
            return null;
        }
        if (!user) {
            return 'Authenticated user context is required to create or update a notetaker session.';
        }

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
            serverManagedFieldStates: managedStates,
        });
        if (clientMutationRefusal) {
            return clientMutationRefusal;
        }

        const transcriptField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('TranscriptID') : undefined;
        const transcriptChanged = !this.IsSaved ? Boolean(this.TranscriptID) : Boolean(transcriptField?.Dirty);
        if (transcriptChanged && this.TranscriptID) {
            return await this.verifyCallerOwnsTranscript(provider, user, this.TranscriptID);
        }

        return null;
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
            if (!loaded) {
                return 'Referenced transcript was not found.';
            }
            if (!UUIDsEqual(transcript.OwnerUserID, user.ID)) {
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
