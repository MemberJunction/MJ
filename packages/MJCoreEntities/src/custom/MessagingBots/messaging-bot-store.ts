import { RunInEntityTransaction, type BaseEntity, type IEntityDataProvider, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJCredentialEntity } from '../../generated/entity_subclasses';
import type { MJMessagingBotEntityExtended } from './MJMessagingBotEntityExtended';
import { CredentialNameForBot, MESSAGING_BOTS_ENTITY, MULTI_TENANT_BOT_TENANT, type MessagingBotAppSettings, type MessagingBotPlatform } from './messaging-bot-rules';

const CREDENTIALS_ENTITY = 'MJ: Credentials';

/** Values of one bot save. */
export interface MessagingBotWrite {
    /** Null for a new bot. */
    BotID: string | null;
    Platform: MessagingBotPlatform;
    Name: string;
    /** Null for the main bot. */
    AgentID: string | null;
    /** Null for the main bot. */
    Path: string | null;
    AppID: string;
    /** Empty on an update keeps the stored tenant. */
    TenantID: string | null;
    /** Empty on an update keeps the stored secret. */
    ClientSecret: string | null;
    AppSettings: MessagingBotAppSettings | null;
    /** ID of the `Azure Service Principal` credential type. */
    CredentialTypeID: string;
}

/** A save or delete problem that belongs to one input field. */
export class MessagingBotWriteError extends Error {
    constructor(public readonly Field: string, message: string) {
        super(message);
        this.name = 'MessagingBotWriteError';
    }
}

interface BotCredentialValues {
    tenantId: string;
    clientId: string;
    clientSecret: string;
}

/**
 * Saves a bot and its `Azure Service Principal` credential in one entity transaction, as
 * `contextUser`. A failed save throws, so neither row is kept.
 * @throws MessagingBotWriteError when the bot is not found or a required login value is empty.
 */
export async function SaveMessagingBotWithCredential(
    write: MessagingBotWrite,
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<MJMessagingBotEntityExtended> {
    return RunInEntityTransaction(asTransactionalProvider(provider), async () => {
        const bot = await loadOrNewBot(write.BotID, provider, contextUser);
        const credential = await loadOrNewCredential(bot, provider, contextUser);
        credential.Values = JSON.stringify(credentialValues(write, credential));
        credential.Name = CredentialNameForBot(write.Name);
        credential.CredentialTypeID = write.CredentialTypeID;
        credential.IsActive = true;
        await saveOrThrow(credential, 'credential');
        bot.Platform = write.Platform;
        bot.Name = write.Name;
        bot.AgentID = write.AgentID;
        bot.Path = write.Path;
        bot.AppID = write.AppID.trim();
        bot.CredentialID = credential.ID;
        bot.AppSettingsObject = write.AppSettings;
        await saveOrThrow(bot, 'bot');
        return bot;
    });
}

/**
 * Deletes a bot, then its credential, in one entity transaction, as `contextUser`.
 * @throws MessagingBotWriteError when the bot is not found.
 */
export async function DeleteMessagingBotWithCredential(botID: string, provider: IMetadataProvider, contextUser: UserInfo): Promise<void> {
    await RunInEntityTransaction(asTransactionalProvider(provider), async () => {
        const bot = await loadOrNewBot(botID, provider, contextUser);
        const credential = await provider.GetEntityObject<MJCredentialEntity>(CREDENTIALS_ENTITY, contextUser);
        const hasCredential = await credential.Load(bot.CredentialID);
        await deleteOrThrow(bot, 'bot');
        if (hasCredential) {
            await deleteOrThrow(credential, 'credential');
        }
    });
}

async function loadOrNewBot(botID: string | null, provider: IMetadataProvider, contextUser: UserInfo): Promise<MJMessagingBotEntityExtended> {
    const bot = await provider.GetEntityObject<MJMessagingBotEntityExtended>(MESSAGING_BOTS_ENTITY, contextUser);
    if (!botID) {
        bot.NewRecord();
    } else if (!(await bot.Load(botID))) {
        throw new MessagingBotWriteError('BotID', 'The bot was not found.');
    }
    return bot;
}

async function loadOrNewCredential(bot: MJMessagingBotEntityExtended, provider: IMetadataProvider, contextUser: UserInfo): Promise<MJCredentialEntity> {
    const credential = await provider.GetEntityObject<MJCredentialEntity>(CREDENTIALS_ENTITY, contextUser);
    if (!bot.IsSaved || !(await credential.Load(bot.CredentialID))) {
        credential.NewRecord();
    }
    return credential;
}

function credentialValues(write: MessagingBotWrite, credential: MJCredentialEntity): BotCredentialValues {
    const stored = storedValues(credential);
    const tenantId = normalizeTenant(write.TenantID) || stored?.tenantId;
    const clientSecret = write.ClientSecret || stored?.clientSecret;
    if (!tenantId) {
        throw new MessagingBotWriteError('TenantID', 'Enter the tenant ID.');
    }
    if (!clientSecret) {
        throw new MessagingBotWriteError('ClientSecret', 'Enter the client secret.');
    }
    return { tenantId, clientId: write.AppID.trim(), clientSecret };
}

/** The trimmed tenant, with the multi-tenant value in lower case. */
function normalizeTenant(tenantID: string | null): string {
    const trimmed = tenantID?.trim() ?? '';
    return trimmed.toLowerCase() === MULTI_TENANT_BOT_TENANT ? MULTI_TENANT_BOT_TENANT : trimmed;
}

function storedValues(credential: MJCredentialEntity): Partial<BotCredentialValues> | null {
    if (!credential.IsSaved || !credential.Values) {
        return null;
    }
    try {
        const parsed: Partial<BotCredentialValues> | null = JSON.parse(credential.Values);
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
        return null;
    }
}

async function saveOrThrow(entity: BaseEntity, what: string): Promise<void> {
    if (!(await entity.Save())) {
        throw new Error(`Could not save the ${what}: ${entity.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }
}

async function deleteOrThrow(entity: BaseEntity, what: string): Promise<void> {
    if (!(await entity.Delete())) {
        throw new Error(`Could not delete the ${what}: ${entity.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }
}

function asTransactionalProvider(
    provider: IMetadataProvider,
): Pick<IEntityDataProvider, 'SupportsEntityTransactions' | 'BeginEntityTransaction'> | undefined {
    return 'BeginEntityTransaction' in provider && typeof provider.BeginEntityTransaction === 'function'
        ? (provider as Pick<IEntityDataProvider, 'SupportsEntityTransactions' | 'BeginEntityTransaction'>)
        : undefined;
}
