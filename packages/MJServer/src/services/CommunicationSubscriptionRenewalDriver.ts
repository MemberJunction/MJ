/**
 * @fileoverview Scheduled job driver that creates and renews `MJ: Communication Subscriptions`
 * rows through each MJ Comms provider's `CreateSubscription` / `RenewSubscription` contract
 * (Microsoft Graph, Gmail, Twilio, SendGrid).
 *
 * @module @memberjunction/server/services/CommunicationSubscriptionRenewalDriver
 */

import crypto from 'node:crypto';
import {
    IMetadataProvider,
    LogError,
    Metadata,
    RunView,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
} from '@memberjunction/core';
import {
    MJCommunicationSubscriptionEntity,
    MJCredentialEntity,
    MJScheduledJobEntity,
} from '@memberjunction/core-entities';
import { CommunicationEngine } from '@memberjunction/communication-engine';
import { ScrubUrlCredentials,  BaseCommunicationProvider, ProviderCredentialsBase } from '@memberjunction/communication-types';
import { CredentialEngine } from '@memberjunction/credentials';
import { EscapeSQLString, IndexByUUID, RegisterClass } from '@memberjunction/global';
import {
    NotificationContent,
    ScheduledJobConfiguration,
    ScheduledJobResult,
} from '@memberjunction/scheduling-base-types';
import { BaseScheduledJob, ScheduledJobExecutionContext } from '@memberjunction/scheduling-engine';
import { ComputeClientStateHash } from '../rest/CommsInboundHandler.js';

// Default renewal window: renew subscriptions expiring within the next 24 hours (1440 minutes).
const DEFAULT_RENEWAL_LEAD_MINUTES = 1440;

export interface CommunicationSubscriptionRenewalConfig extends ScheduledJobConfiguration {
    /** Renew active subscriptions whose ExpiresAt falls within this many minutes from now. */
    RenewalLeadMinutes?: number;
    /** Optional default Pub/Sub topic name (projects/<proj>/topics/<topic>) for Gmail subscriptions. */
    GmailPubSubTopicName?: string;
}

/**
 * Scheduled maintenance driver for `MJ: Communication Subscriptions`.
 *
 * - Provisions `'Pending'` subscriptions (where `ProviderSubscriptionID` is null) via
 *   `provider.CreateSubscription(...)`.
 * - Renews `'Active'` / `'Expiring'` subscriptions within `RenewalLeadMinutes` of `ExpiresAt`
 *   via `provider.RenewSubscription(...)` (or re-creates if already expired).
 * - Never touches `'Disabled'` subscriptions, and never embeds secrets/tokens in `WebhookCallbackURL`.
 */
@RegisterClass(BaseScheduledJob, 'CommunicationSubscriptionRenewalDriver')
export class CommunicationSubscriptionRenewalDriver extends BaseScheduledJob {
    public async Execute(context: ScheduledJobExecutionContext): Promise<ScheduledJobResult> {
        const provider: IMetadataProvider = Metadata.Provider; // global-provider-ok: scheduled maintenance job is server-global
        const config = this.parseConfig(context.Schedule);
        const leadMinutes = config.RenewalLeadMinutes ?? DEFAULT_RENEWAL_LEAD_MINUTES;
        const now = new Date();
        const renewCutoff = new Date(now.getTime() + leadMinutes * 60_000);

        await CommunicationEngine.Instance.Config(false, context.ContextUser, provider);

        const rv = RunView.FromMetadataProvider(provider);
        const subRes = await rv.RunView<MJCommunicationSubscriptionEntity>(
            {
                EntityName: 'MJ: Communication Subscriptions',
                ExtraFilter: "Status IN ('Pending', 'Active', 'Expiring', 'Expired', 'Error')",
                ResultType: 'entity_object',
            },
            context.ContextUser
        );
        if (!subRes.Success) {
            return {
                Success: false,
                ErrorMessage: `Failed to load MJ: Communication Subscriptions: ${subRes.ErrorMessage ?? 'unknown error'}`,
            };
        }

        const subscriptions = Array.isArray(subRes.Results) ? subRes.Results : [];
        const providersById = IndexByUUID(CommunicationEngine.Instance.Providers, (p) => p.ID);
        let createdCount = 0;
        let renewedCount = 0;
        let skippedCount = 0;
        let errorCount = 0;

        for (const sub of subscriptions) {
            try {
                const providerMeta = providersById.Get(sub.CommunicationProviderID);
                if (!providerMeta) {
                    sub.Status = 'Error';
                    sub.LastError = `CommunicationProvider '${sub.CommunicationProviderID}' not found.`;
                    await sub.Save();
                    errorCount++;
                    continue;
                }

                const commProvider: BaseCommunicationProvider = CommunicationEngine.Instance.GetProvider(
                    providerMeta.Name
                );
                const caps = commProvider.GetSubscriptionCapabilities();
                if (!caps?.SupportsSubscriptionManagement) {
                    skippedCount++;
                    continue;
                }

                // Resolve subscription credential secrets (so multi-tenant/per-credential subscriptions never fall back to env defaults).
                let resolvedCreds: (ProviderCredentialsBase & Record<string, string | undefined>) | undefined;
                if (sub.CredentialID) {
                    const credRes = await rv.RunView<MJCredentialEntity>(
                        {
                            EntityName: 'MJ: Credentials',
                            ExtraFilter: `ID='${EscapeSQLString(sub.CredentialID)}'`,
                            MaxRows: 1,
                            ResultType: 'entity_object',
                        },
                        context.ContextUser
                    );
                    const credRow =
                        credRes.Success && Array.isArray(credRes.Results) && credRes.Results.length > 0
                            ? credRes.Results[0]
                            : null;
                    if (credRow?.Name) {
                        const dec = await CredentialEngine.Instance.getCredential<Record<string, string>>(
                            credRow.Name,
                            { contextUser: context.ContextUser, subsystem: 'CommunicationSubscriptionRenewal' }
                        );
                        resolvedCreds = dec?.values as (ProviderCredentialsBase & Record<string, string | undefined>) | undefined;
                    }
                }

                const isGmail = providerMeta.Name.toLowerCase().includes('gmail');
                const gmailTopic =
                    resolvedCreds?.['topicName'] ||
                    resolvedCreds?.['pubsubTopicName'] ||
                    (sub.WebhookCallbackURL?.startsWith('projects/') ? sub.WebhookCallbackURL : undefined) ||
                    config.GmailPubSubTopicName;
                const providerContextData = isGmail && gmailTopic ? { topicName: gmailTopic } : undefined;
                // Only providers that echo ClientState (e.g. Microsoft Graph) should rotate ClientStateHash on create.
                const usesClientState = caps.RequiresEndpointValidation === true;

                const needsCreate =
                    !sub.ProviderSubscriptionID ||
                    sub.Status === 'Pending' ||
                    sub.Status === 'Expired' ||
                    (sub.ExpiresAt != null && new Date(sub.ExpiresAt).getTime() <= now.getTime());

                if (needsCreate) {
                    if (!isGmail && !sub.WebhookCallbackURL) {
                        sub.Status = 'Error';
                        sub.LastError = 'WebhookCallbackURL is required to create a provider subscription.';
                        await sub.Save();
                        errorCount++;
                        continue;
                    }
                    const freshClientState = usesClientState ? crypto.randomBytes(32).toString('hex') : '';
                    const createResult = await commProvider.CreateSubscription(
                        {
                            NotificationUrl: sub.WebhookCallbackURL ?? '',
                            Identifier: sub.AddressOrMailbox,
                            ChangeTypes: ['created'],
                            ClientState: freshClientState,
                            ContextData: providerContextData,
                        },
                        resolvedCreds
                    );
                    if (createResult.Success && createResult.SubscriptionID) {
                        sub.ProviderSubscriptionID = createResult.SubscriptionID;
                        if (usesClientState && freshClientState) {
                            sub.ClientStateHash = ComputeClientStateHash(freshClientState);
                        }
                        sub.ExpiresAt = createResult.ExpiresAt ?? null;
                        sub.LastRenewedAt = now;
                        if (sub.WebhookCallbackURL) {
                            sub.WebhookCallbackURL = ScrubUrlCredentials(sub.WebhookCallbackURL);
                        }
                        sub.Status = 'Active';
                        sub.LastError = null;
                        await sub.Save();
                        createdCount++;
                    } else {
                        sub.Status = 'Error';
                        sub.LastError = ScrubUrlCredentials(createResult.ErrorMessage ?? 'Provider CreateSubscription failed.');
                        await sub.Save();
                        errorCount++;
                    }
                    continue;
                }

                if (sub.ExpiresAt && new Date(sub.ExpiresAt).getTime() <= renewCutoff.getTime()) {
                    const renewResult = await commProvider.RenewSubscription(
                        {
                            SubscriptionID: sub.ProviderSubscriptionID!,
                            ContextData: providerContextData,
                        },
                        resolvedCreds
                    );
                    if (renewResult.Success) {
                        sub.ExpiresAt = renewResult.ExpiresAt ?? sub.ExpiresAt;
                        sub.LastRenewedAt = now;
                        sub.Status = 'Active';
                        sub.LastError = null;
                        await sub.Save();
                        renewedCount++;
                    } else {
                        sub.Status = 'Expiring';
                        sub.LastError = renewResult.ErrorMessage ?? 'Provider RenewSubscription failed.';
                        await sub.Save();
                        errorCount++;
                    }
                } else {
                    skippedCount++;
                }
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                LogError(`CommunicationSubscriptionRenewalDriver error on subscription '${sub.ID}': ${msg}`);
                // Preserve 'Expiring' when a live unexpired ProviderSubscriptionID still exists so ingress keeps validating notifications.
                const hasLiveSub =
                    Boolean(sub.ProviderSubscriptionID) &&
                    sub.ExpiresAt != null &&
                    new Date(sub.ExpiresAt).getTime() > now.getTime();
                sub.Status = hasLiveSub ? 'Expiring' : 'Error';
                sub.LastError = msg;
                await sub.Save();
                errorCount++;
            }
        }

        return {
            Success: errorCount === 0,
            ErrorMessage: errorCount > 0 ? `${errorCount} communication subscription(s) failed renewal.` : undefined,
            Details: {
                Created: createdCount,
                Renewed: renewedCount,
                Skipped: skippedCount,
                Errors: errorCount,
            },
        };
    }

    public ValidateConfiguration(schedule: MJScheduledJobEntity): ValidationResult {
        const result = new ValidationResult();
        const config = this.parseConfig(schedule);
        if (
            config.RenewalLeadMinutes != null &&
            (typeof config.RenewalLeadMinutes !== 'number' ||
                !Number.isFinite(config.RenewalLeadMinutes) ||
                config.RenewalLeadMinutes <= 0)
        ) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'Configuration.RenewalLeadMinutes',
                    'RenewalLeadMinutes must be a positive number when specified.',
                    config.RenewalLeadMinutes,
                    ValidationErrorType.Failure
                )
            );
        }
        result.Success = result.Errors.length === 0;
        return result;
    }

    public FormatNotification(
        context: ScheduledJobExecutionContext,
        result: ScheduledJobResult
    ): NotificationContent {
        const created = (result.Details?.['Created'] as number) ?? 0;
        const renewed = (result.Details?.['Renewed'] as number) ?? 0;
        const errors = (result.Details?.['Errors'] as number) ?? 0;
        return {
            Subject: result.Success
                ? `Communication subscriptions renewed: ${created} created, ${renewed} renewed`
                : `Communication subscription renewal completed with ${errors} error(s)`,
            Body:
                `Scheduled job "${context.Schedule.Name}" finished: ` +
                `${created} created, ${renewed} renewed, ${errors} errors.`,
            Priority: errors > 0 ? 'High' : 'Low',
            Metadata: { Created: created, Renewed: renewed, Errors: errors },
        };
    }

    private parseConfig(schedule: MJScheduledJobEntity): CommunicationSubscriptionRenewalConfig {
        if (!schedule.Configuration) {
            return {};
        }
        try {
            return JSON.parse(schedule.Configuration) as CommunicationSubscriptionRenewalConfig;
        } catch {
            return {};
        }
    }
}
