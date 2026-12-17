import {
    BaseEntity,
    EntityDeleteOptions,
    LogError,
    Metadata,
    RunView,
    ValidationErrorInfo,
    ValidationErrorType,
    type IMetadataProvider,
    type ValidationResult,
} from '@memberjunction/core';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { MJCredentialEntity, MJMessagingAppEntity } from '../../generated/entity_subclasses';
import { MessagingAppEngine } from '../../engines/MessagingAppEngine';
import { MESSAGING_APPS_ENTITY, MessagingAppFieldProblems } from './messaging-app-rules';

const CREDENTIALS_ENTITY = 'MJ: Credentials';

/**
 * Extended `MJ: Messaging Apps` entity with provider-capability checks, format checks on
 * `ExternalAppID` and `WebhookPath`, and unreferenced credential cleanup on delete.
 */
@RegisterClass(BaseEntity, MESSAGING_APPS_ENTITY)
export class MJMessagingAppEntityExtended extends MJMessagingAppEntity {
    public override Validate(): ValidationResult {
        const result = super.Validate();
        const engine = this.engineForProvider();
        const providerName = this.resolveProviderName(engine);
        if (this.CommunicationProviderID && engine.Loaded && !engine.IsMessagingProvider(this.CommunicationProviderID)) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'CommunicationProviderID',
                    'CommunicationProviderID must reference a Communication Provider that supports the Messaging base message type.',
                    null,
                    ValidationErrorType.Failure,
                ),
            );
        }
        for (const problem of MessagingAppFieldProblems({
            CommunicationProvider: providerName,
            ExternalAppID: this.ExternalAppID,
            WebhookPath: this.WebhookPath,
        })) {
            result.Errors.push(new ValidationErrorInfo(problem.Field, problem.Message, null, ValidationErrorType.Failure));
        }
        result.Success = result.Errors.every((error) => error.Type !== ValidationErrorType.Failure);
        return result;
    }

    /**
     * Deletes this app (cascading MessagingAppAgent and ScopedNotificationTarget rows via spDeleteMessagingApp)
     * and removes its Credential when no other MessagingApp references it.
     */
    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const credentialID = this.CredentialID;
        const deleted = await super.Delete(options);
        if (!deleted || !credentialID) {
            return deleted;
        }
        await this.cleanupUnreferencedCredential(credentialID);
        return true;
    }

    private engineForProvider(): MessagingAppEngine {
        const provider = this.ProviderToUse as unknown as IMetadataProvider | undefined;
        if (!provider || provider === Metadata.Provider) { // global-provider-ok: compares with default provider to choose engine instance
            return MessagingAppEngine.Instance;
        }
        return MessagingAppEngine.GetProviderInstance(provider, MessagingAppEngine) as MessagingAppEngine;
    }

    private resolveProviderName(engine: MessagingAppEngine): string | null {
        if (this.CommunicationProvider) {
            return this.CommunicationProvider;
        }
        if (this.CommunicationProviderID && engine.Loaded) {
            return engine.ProviderByID(this.CommunicationProviderID)?.Name ?? null;
        }
        return null;
    }

    private async cleanupUnreferencedCredential(credentialID: string): Promise<void> {
        const provider = this.ProviderToUse as unknown as IMetadataProvider | undefined;
        const contextUser = this.ContextCurrentUser;
        if (!provider) {
            return;
        }
        const rv = RunView.FromMetadataProvider(provider);
        const others = await rv.RunView<{ ID: string }>(
            {
                EntityName: MESSAGING_APPS_ENTITY,
                ExtraFilter: `CredentialID='${EscapeSQLString(credentialID)}'`,
                Fields: ['ID'],
                ResultType: 'simple',
                MaxRows: 1,
            },
            contextUser,
        );
        if (!others.Success || others.Results.some((row) => !UUIDsEqual(row.ID, this.ID))) {
            return;
        }
        const credential = await provider.GetEntityObject<MJCredentialEntity>(CREDENTIALS_ENTITY, contextUser);
        if (await credential.Load(credentialID)) {
            const deleted = await credential.Delete();
            if (!deleted) {
                LogError(
                    `MessagingApp "${this.Name}" (${this.ID}): failed to delete unreferenced credential ${credentialID}: ${credential.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                );
            }
        }
    }
}
