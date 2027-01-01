/**
 * @fileoverview Resolves a configured `MJ: Communication Senders` row for server notification
 * delivery, decrypting its bound `CredentialID` via `CredentialEngine`, validating provider-specific
 * required credential fields, and always injecting `disableEnvironmentFallback: true` so
 * misconfigured senders fail closed rather than falling back to ambient environment provider keys.
 *
 * @module @memberjunction/communication-engine
 */

import {
    IMetadataProvider,
    LogError,
    RunView,
    UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID } from '@memberjunction/global';
import {
    MJCommunicationProviderEntity,
    MJCommunicationSenderEntity,
} from '@memberjunction/core-entities';
import { ProviderCredentialsBase } from '@memberjunction/communication-types';
import { CredentialEngine } from '@memberjunction/credentials';

/** Resolved notification sender configuration ready for `CommunicationEngine.SendSingleMessage`. */
export interface ResolvedNotificationSender {
    Success: boolean;
    SenderID: string;
    ProviderName?: string;
    FromEmail?: string;
    FromName?: string | null;
    Credentials?: ProviderCredentialsBase & Record<string, unknown>;
    ErrorMessage?: string;
}

function hasNonEmptyString(values: Record<string, unknown>, ...keys: string[]): boolean {
    for (const key of keys) {
        const val = values[key];
        if (typeof val === 'string' && val.trim().length > 0) {
            return true;
        }
    }
    return false;
}

/**
 * Validates provider-specific required credential fields so an active sender bound to an unrelated
 * or incomplete credential cannot succeed or fall back to ambient environment credentials.
 */
export function ValidateProviderNotificationCredentials(
    providerName: string,
    values: Record<string, unknown>
): string | null {
    const normalized = providerName.trim().toLowerCase();
    if (normalized === 'sendgrid') {
        if (!hasNonEmptyString(values, 'apiKey', 'APIKey', 'api_key')) {
            return `SendGrid credential is missing required 'apiKey' field.`;
        }
        return null;
    }
    if (normalized === 'msgraph' || normalized === 'microsoft graph' || normalized === 'microsoftgraph') {
        if (!hasNonEmptyString(values, 'tenantId', 'tenantID', 'TenantID')) {
            return `MSGraph credential is missing required 'tenantId' field.`;
        }
        if (!hasNonEmptyString(values, 'clientId', 'clientID', 'ClientID')) {
            return `MSGraph credential is missing required 'clientId' field.`;
        }
        if (
            !hasNonEmptyString(
                values,
                'clientSecret',
                'ClientSecret',
                'certificatePrivateKey',
                'privateKey'
            )
        ) {
            return `MSGraph credential is missing required 'clientSecret' (or certificate private key).`;
        }
        return null;
    }
    if (normalized === 'twilio') {
        if (!hasNonEmptyString(values, 'accountSid', 'accountSID', 'AccountSID')) {
            return `Twilio credential is missing required 'accountSid' field.`;
        }
        if (!hasNonEmptyString(values, 'authToken', 'AuthToken', 'apiKeySecret')) {
            return `Twilio credential is missing required 'authToken' field.`;
        }
        return null;
    }

    // Generic provider: require at least one non-empty secret/key/token credential field
    const secretLikeKeys = Object.keys(values).filter(
        (k) =>
            k !== 'disableEnvironmentFallback' &&
            /(key|secret|token|password|credential)/i.test(k) &&
            typeof values[k] === 'string' &&
            (values[k] as string).trim().length > 0
    );
    if (secretLikeKeys.length === 0) {
        return `Credential for provider '${providerName}' contains no recognized non-empty secret, key, or token field.`;
    }
    return null;
}

/**
 * Loads an active `MJ: Communication Senders` record, resolves its `CommunicationProviderID`
 * to a provider name, requires a non-empty `CredentialID` decrypted via `CredentialEngine`,
 * validates provider-specific credential fields, and returns credentials with
 * `disableEnvironmentFallback: true`.
 */
export async function ResolveNotificationCommunicationSender(
    senderId: string,
    provider: IMetadataProvider,
    contextUser: UserInfo
): Promise<ResolvedNotificationSender> {
    const trimmedId = senderId?.trim() ?? '';
    if (!trimmedId || !IsValidUUID(trimmedId)) {
        return {
            Success: false,
            SenderID: trimmedId,
            ErrorMessage: `Invalid Communication Sender ID '${trimmedId}'.`,
        };
    }

    const rv = RunView.FromMetadataProvider(provider);
    const senderRes = await rv.RunView<MJCommunicationSenderEntity>(
        {
            EntityName: 'MJ: Communication Senders',
            ExtraFilter: `ID='${EscapeSQLString(trimmedId)}'`,
            MaxRows: 1,
            ResultType: 'entity_object',
        },
        contextUser
    );
    if (!senderRes.Success) {
        return {
            Success: false,
            SenderID: trimmedId,
            ErrorMessage: `Failed to load Communication Sender '${trimmedId}': ${senderRes.ErrorMessage ?? 'unknown'}`,
        };
    }
    const sender = senderRes.Results?.[0];
    if (!sender) {
        return {
            Success: false,
            SenderID: trimmedId,
            ErrorMessage: `Communication Sender '${trimmedId}' not found.`,
        };
    }
    if (sender.Status !== 'Active') {
        return {
            Success: false,
            SenderID: trimmedId,
            ErrorMessage: `Communication Sender '${sender.Name}' (${trimmedId}) is not Active (status='${sender.Status}').`,
        };
    }
    const fromEmail = sender.FromEmail?.trim() ?? '';
    if (!fromEmail) {
        return {
            Success: false,
            SenderID: trimmedId,
            ErrorMessage: `Communication Sender '${sender.Name}' (${trimmedId}) has no FromEmail configured.`,
        };
    }
    const commProviderId = sender.CommunicationProviderID?.trim() ?? '';
    if (!commProviderId || !IsValidUUID(commProviderId)) {
        return {
            Success: false,
            SenderID: trimmedId,
            ErrorMessage: `Communication Sender '${sender.Name}' (${trimmedId}) has no valid CommunicationProviderID configured.`,
        };
    }

    const providerRes = await rv.RunView<MJCommunicationProviderEntity>(
        {
            EntityName: 'MJ: Communication Providers',
            ExtraFilter: `ID='${EscapeSQLString(commProviderId)}'`,
            MaxRows: 1,
            ResultType: 'entity_object',
        },
        contextUser
    );
    const commProvider = providerRes.Success ? providerRes.Results?.[0] : undefined;
    if (!commProvider || !commProvider.Name) {
        return {
            Success: false,
            SenderID: trimmedId,
            ErrorMessage: `Communication Provider '${commProviderId}' for sender '${sender.Name}' was not found.`,
        };
    }

    const credentialId = sender.CredentialID?.trim() ?? '';
    if (!credentialId || !IsValidUUID(credentialId)) {
        return {
            Success: false,
            SenderID: trimmedId,
            ErrorMessage: `Communication Sender '${sender.Name}' (${trimmedId}) has no valid CredentialID configured; refusing ambient environment fallback.`,
        };
    }

    let decryptedValues: Record<string, unknown>;
    try {
        await CredentialEngine.Instance.Config(false, contextUser, provider);
        const decrypted = await CredentialEngine.Instance.GetCredential(credentialId, {
            contextUser,
            subsystem: 'NotificationEngine.ResolveNotificationCommunicationSender',
        });
        if (!decrypted || !decrypted.values || Object.keys(decrypted.values).length === 0) {
            return {
                Success: false,
                SenderID: trimmedId,
                ErrorMessage: `Credential '${credentialId}' for Communication Sender '${sender.Name}' returned empty credential values.`,
            };
        }
        decryptedValues = decrypted.values as Record<string, unknown>;
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`[NotificationSenderHelper] Failed to decrypt CredentialID '${credentialId}' for sender '${sender.Name}': ${msg}`);
        return {
            Success: false,
            SenderID: trimmedId,
            ErrorMessage: `Failed to resolve CredentialID '${credentialId}' for Communication Sender '${sender.Name}': ${msg}`,
        };
    }

    const validationError = ValidateProviderNotificationCredentials(commProvider.Name, decryptedValues);
    if (validationError) {
        return {
            Success: false,
            SenderID: trimmedId,
            ErrorMessage: `Communication Sender '${sender.Name}' (${trimmedId}) failed credential validation: ${validationError}`,
        };
    }

    const credentials: ProviderCredentialsBase & Record<string, unknown> = {
        ...decryptedValues,
        disableEnvironmentFallback: true,
    };

    return {
        Success: true,
        SenderID: sender.ID,
        ProviderName: commProvider.Name,
        FromEmail: fromEmail,
        FromName: sender.FromName ?? null,
        Credentials: credentials,
    };
}
