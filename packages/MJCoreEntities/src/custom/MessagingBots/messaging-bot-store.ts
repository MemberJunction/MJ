import { RunInEntityTransaction, RunView, type BaseEntity, type IEntityDataProvider, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJCredentialEntity, MJMessagingBotEntity } from '../../generated/entity_subclasses';
import type { MJMessagingBotEntityExtended } from './MJMessagingBotEntityExtended';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import {
    AGENT_RELAY_CREDENTIAL_SUBSYSTEM,
    CREDENTIAL_TYPE_BY_PLATFORM,
    CredentialNameForBot,
    MESSAGING_BOTS_ENTITY,
    MULTI_TENANT_BOT_TENANT,
    type MessagingBotAppSettings,
    type MessagingBotPlatform,
} from './messaging-bot-rules';

const CREDENTIALS_ENTITY = 'MJ: Credentials';

/** The `CredentialEngine` methods that the store uses. Callers pass `CredentialEngine.Instance`. */
export interface MessagingBotCredentialStore {
    GetCredentialById(id: string): { ID: string; Name: string } | undefined;
    GetCredential(name: string, options: { credentialId: string; contextUser: UserInfo; subsystem: string }): Promise<{ values: Record<string, string> }>;
    StoreCredential(
        typeName: string,
        name: string,
        values: Record<string, string>,
        options: { provider?: IMetadataProvider },
        contextUser: UserInfo,
    ): Promise<{ ID: string }>;
    UpdateCredential(credentialId: string, values: Record<string, string>, contextUser: UserInfo, options?: { provider?: IMetadataProvider; name?: string }): Promise<void>;
}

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
    /** Credential field values. An empty or null value on an update keeps the stored value. */
    Login: Record<string, string | null>;
    AppSettings: MessagingBotAppSettings | null;
}

/** A save or delete problem that belongs to one input field. */
export class MessagingBotWriteError extends Error {
    constructor(public readonly Field: string, message: string) {
        super(message);
        this.name = 'MessagingBotWriteError';
    }
}

/** The input field and the label of each login field, for error messages. */
const LOGIN_FIELDS: Readonly<Record<string, { Field: string; Label: string }>> = {
    tenantId: { Field: 'TenantID', Label: 'tenant ID' },
    clientId: { Field: 'AppID', Label: 'App ID' },
    clientSecret: { Field: 'ClientSecret', Label: 'client secret' },
    botToken: { Field: 'BotToken', Label: 'Bot User OAuth Token' },
    signingSecret: { Field: 'SigningSecret', Label: 'signing secret' },
    appToken: { Field: 'AppToken', Label: 'app-level token' },
};

/**
 * Saves a bot and its login credential in one entity transaction, as `contextUser`. The credential is
 * written through `credentials` with the transaction's provider. A failed save throws, so neither row is kept.
 * @throws MessagingBotWriteError when the bot is not found, a required login value is empty, or
 * another credential of the type has the bot's credential name.
 */
export async function SaveMessagingBotWithCredential(
    write: MessagingBotWrite,
    provider: IMetadataProvider,
    contextUser: UserInfo,
    credentials: MessagingBotCredentialStore,
): Promise<MJMessagingBotEntityExtended> {
    return RunInEntityTransaction(asTransactionalProvider(provider), async () => {
        const bot = await loadOrNewBot(write.BotID, provider, contextUser);
        const current = bot.IsSaved ? credentials.GetCredentialById(bot.CredentialID) : undefined;
        const name = CredentialNameForBot(write.Platform, write.Name);
        const typeName = CREDENTIAL_TYPE_BY_PLATFORM[write.Platform];
        await checkCredentialNameFree(current, name, typeName, provider, contextUser);
        const stored = current ? await readCredentialValues(current, contextUser, credentials) : {};
        const login = mergedLogin(write.Login, stored);
        if (current) {
            await credentials.UpdateCredential(current.ID, login, contextUser, { provider, name });
        }
        const credentialID = current ? current.ID : (await credentials.StoreCredential(typeName, name, login, { provider }, contextUser)).ID;
        bot.Platform = write.Platform;
        bot.Name = write.Name;
        bot.AgentID = write.AgentID;
        bot.Path = write.Path;
        bot.AppID = write.AppID.trim();
        bot.CredentialID = credentialID;
        bot.AppSettingsObject = write.AppSettings;
        await saveOrThrow(bot, 'bot');
        return bot;
    });
}

/** Reads an app's login values through the store. Empty when the credential was not found. */
export async function ReadMessagingBotLogin(
    bot: Pick<MJMessagingBotEntity, 'CredentialID'>,
    contextUser: UserInfo,
    credentials: MessagingBotCredentialStore,
): Promise<Record<string, string>> {
    const credential = credentials.GetCredentialById(bot.CredentialID);
    return credential ? readCredentialValues(credential, contextUser, credentials) : {};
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

async function readCredentialValues(
    credential: { ID: string; Name: string },
    contextUser: UserInfo,
    credentials: MessagingBotCredentialStore,
): Promise<Record<string, string>> {
    const resolved = await credentials.GetCredential(credential.Name, {
        credentialId: credential.ID,
        contextUser,
        subsystem: AGENT_RELAY_CREDENTIAL_SUBSYSTEM,
    });
    return resolved.values;
}

/**
 * Throws a `Name` error when another credential of the type has the name. Case is ignored.
 * Does nothing when the bot's credential keeps its name.
 */
async function checkCredentialNameFree(
    current: { ID: string; Name: string } | undefined,
    name: string,
    credentialTypeName: string,
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<void> {
    if (current?.Name === name) {
        return;
    }
    const result = await RunView.FromMetadataProvider(provider).RunView<{ ID: string; Name: string }>(
        {
            EntityName: CREDENTIALS_ENTITY,
            ExtraFilter: `CredentialType='${EscapeSQLString(credentialTypeName)}'`,
            Fields: ['ID', 'Name'],
            ResultType: 'simple',
        },
        contextUser,
    );
    if (!result.Success) {
        throw new Error(`Could not read the credentials: ${result.ErrorMessage}`);
    }
    const wanted = name.toLowerCase();
    const taken = result.Results.some((row) => row.Name.toLowerCase() === wanted && !(current && UUIDsEqual(row.ID, current.ID)));
    if (taken) {
        throw new MessagingBotWriteError('Name', `A credential named "${name}" already exists. Rename the app, or delete that credential in Credentials.`);
    }
}

/** The stored values with the given login values over them. Empty given values keep the stored ones. */
function mergedLogin(login: Record<string, string | null>, stored: Record<string, string>): Record<string, string> {
    const merged: Record<string, string> = { ...stored };
    for (const [key, value] of Object.entries(login)) {
        const given = normalizeLoginValue(key, value);
        const result = given || stored[key];
        if (!result) {
            const field = LOGIN_FIELDS[key] ?? { Field: key, Label: key };
            throw new MessagingBotWriteError(field.Field, `Enter the ${field.Label}.`);
        }
        merged[key] = result;
    }
    return merged;
}

/** Trims the tenant and client ID, with the multi-tenant value in lower case. Other values do not change. */
function normalizeLoginValue(key: string, value: string | null): string {
    if (!value) {
        return '';
    }
    if (key === 'tenantId') {
        const trimmed = value.trim();
        return trimmed.toLowerCase() === MULTI_TENANT_BOT_TENANT ? MULTI_TENANT_BOT_TENANT : trimmed;
    }
    return key === 'clientId' ? value.trim() : value;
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
