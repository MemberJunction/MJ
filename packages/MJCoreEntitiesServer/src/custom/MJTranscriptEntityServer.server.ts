import {
    BaseEntity,
    BaseEntityResult,
    EntitySaveOptions,
    IEntityDataProvider,
    IMetadataProvider,
    WellKnownUserSource,
} from '@memberjunction/core';
import { MJTranscriptEntity } from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';

/**
 * Fields on `MJ: Transcripts` that are strictly server-set by `BaseTranscriptSource` drivers
 * and cannot be set or altered by non-`System` callers.
 */
export const SERVER_MANAGED_TRANSCRIPT_FIELDS: readonly string[] = Object.freeze([
    'MeetingProviderID',
    'ExternalTranscriptKey',
]);

export interface ServerManagedFieldState {
    readonly Name: string;
    readonly Value: string | number | boolean | Date | null | undefined;
    readonly Dirty: boolean;
}

/**
 * Pure validation helper enforcing that non-`System` callers cannot set or mutate
 * `MeetingProviderID` or `ExternalTranscriptKey` on `MJ: Transcripts`.
 */
export function ValidateTranscriptServerManagedFields(params: {
    isSaved: boolean;
    isSystemUser: boolean;
    serverManagedFieldStates: ReadonlyArray<ServerManagedFieldState>;
}): string | null {
    if (params.isSystemUser) {
        return null;
    }

    for (const field of params.serverManagedFieldStates) {
        if (!params.isSaved) {
            if (field.Value !== null && field.Value !== undefined && field.Value !== '') {
                return `Field '${field.Name}' on MJ: Transcripts is server-managed and cannot be set directly by client callers.`;
            }
        } else if (field.Dirty) {
            return `Field '${field.Name}' on MJ: Transcripts is server-managed and cannot be modified directly by client callers.`;
        }
    }

    return null;
}

function isSystemContextUser(user: MJTranscriptEntity['ContextCurrentUser']): boolean {
    if (!user) {
        return false;
    }
    const systemUserId = UserCache.Instance.GetSystemUser()?.ID;
    return Boolean(
        (systemUserId && UUIDsEqual(user.ID, systemUserId)) ||
            WellKnownUserSource.Instance.IsSystemUser(user)
    );
}

function isMetadataProvider(
    provider: IEntityDataProvider | IMetadataProvider | null | undefined
): provider is IMetadataProvider {
    return Boolean(provider && 'ProviderType' in provider);
}

/**
 * Server-side entity subclass for `MJ: Transcripts`:
 * Prevents non-`System` callers from setting or mutating server-managed platform deduplication
 * columns (`MeetingProviderID`, `ExternalTranscriptKey`) via CRUD or GraphQL mutations.
 */
@RegisterClass(BaseEntity, 'MJ: Transcripts')
export class MJTranscriptEntityServer extends MJTranscriptEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : undefined;
        if (provider?.ProviderType === 'Database') {
            const refusal = this.validateTranscriptSave();
            if (refusal) {
                this.recordDenied(refusal, this.IsSaved ? 'update' : 'create');
                return false;
            }
        }
        return super.Save(options);
    }

    private validateTranscriptSave(): string | null {
        const user = this.ContextCurrentUser;
        const isSystemUser = isSystemContextUser(user);
        if (isSystemUser) {
            return null;
        }
        if (!user) {
            return 'Authenticated user context is required to create or update a transcript.';
        }

        const managedStates: ServerManagedFieldState[] = SERVER_MANAGED_TRANSCRIPT_FIELDS.map(name => {
            const field = typeof this.GetFieldByName === 'function' ? this.GetFieldByName(name) : undefined;
            return {
                Name: name,
                Value: field?.Value as ServerManagedFieldState['Value'],
                Dirty: Boolean(field?.Dirty),
            };
        });

        return ValidateTranscriptServerManagedFields({
            isSaved: this.IsSaved,
            isSystemUser,
            serverManagedFieldStates: managedStates,
        });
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
