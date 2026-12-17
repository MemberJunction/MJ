import { RunInEntityTransaction, RunView, type BaseEntity, type IEntityDataProvider, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { EscapeSQLString, IndexByUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type { MJMessagingAppAgentEntity, MJMessagingAppEntity } from '../../generated/entity_subclasses';
import type { MJMessagingAppEntityExtended } from './MJMessagingAppEntityExtended';
import {
    AGENT_RELAY_CREDENTIAL_SUBSYSTEM,
    CREDENTIAL_TYPE_BY_PROVIDER,
    CredentialNameForApp,
    MESSAGING_APP_AGENTS_ENTITY,
    MESSAGING_APPS_ENTITY,
    MULTI_TENANT_APP_TENANT,
    type MessagingAppConfiguration,
} from './messaging-app-rules';

const CREDENTIALS_ENTITY = 'MJ: Credentials';

/** Subset of CredentialEngine methods used by the MessagingApp store. */
export interface MessagingAppCredentialStore {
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

/** Input payload for saving a MessagingApp, its MessagingAppAgent assignments, and its Credential. */
export interface MessagingAppWrite {
    AppID: string | null;
    CommunicationProviderID: string;
    ProviderName: string;
    Name: string;
    ExternalAppID: string;
    WebhookPath: string | null;
    RoutingMode: 'All Agents' | 'Assigned Agents';
    AgentIDs: string[];
    DefaultAgentID?: string | null;
    IsDefault: boolean;
    Status: 'Active' | 'Disabled';
    /** Credential values; null or empty values on update keep stored values. */
    Login: Record<string, string | null>;
    Configuration: MessagingAppConfiguration | null;
}

/** Validation or persistence error associated with a single field. */
export class MessagingAppWriteError extends Error {
    constructor(public readonly Field: string, message: string) {
        super(message);
        this.name = 'MessagingAppWriteError';
    }
}

const LOGIN_FIELDS: Readonly<Record<string, { Field: string; Label: string }>> = {
    tenantId: { Field: 'TenantID', Label: 'tenant ID' },
    clientId: { Field: 'ExternalAppID', Label: 'External App ID' },
    clientSecret: { Field: 'ClientSecret', Label: 'client secret' },
    botToken: { Field: 'BotToken', Label: 'Bot User OAuth Token' },
    signingSecret: { Field: 'SigningSecret', Label: 'signing secret' },
    appToken: { Field: 'AppToken', Label: 'app-level token' },
};

/**
 * Atomically saves a MessagingApp, its encrypted Credential, and its MessagingAppAgent rows
 * inside a single entity transaction as `contextUser`.
 */
export async function SaveMessagingAppWithCredential(
    write: MessagingAppWrite,
    provider: IMetadataProvider,
    contextUser: UserInfo,
    credentials: MessagingAppCredentialStore,
): Promise<MJMessagingAppEntityExtended> {
    return RunInEntityTransaction(asTransactionalProvider(provider), async () => {
        const app = await loadOrNewApp(write.AppID, provider, contextUser);
        const current = app.IsSaved ? credentials.GetCredentialById(app.CredentialID) : undefined;
        const credName = CredentialNameForApp(write.ProviderName, write.Name);
        const typeName = CREDENTIAL_TYPE_BY_PROVIDER[write.ProviderName];
        if (!typeName) {
            throw new MessagingAppWriteError('CommunicationProviderID', `No credential type is configured for provider "${write.ProviderName}".`);
        }
        await checkCredentialNameFree(current, credName, typeName, provider, contextUser);
        const stored = current ? await readCredentialValues(current, contextUser, credentials) : {};
        const login = mergedLogin(write.Login, stored);
        if (current) {
            await credentials.UpdateCredential(current.ID, login, contextUser, { provider, name: credName });
        }
        const credentialID = current ? current.ID : (await credentials.StoreCredential(typeName, credName, login, { provider }, contextUser)).ID;

        app.CommunicationProviderID = write.CommunicationProviderID;
        app.Name = write.Name;
        app.ExternalAppID = write.ExternalAppID.trim();
        app.CredentialID = credentialID;
        app.WebhookPath = write.WebhookPath;
        app.RoutingMode = write.RoutingMode;
        app.IsDefault = write.IsDefault;
        app.Status = write.Status;
        app.ConfigurationObject = write.Configuration;
        await saveOrThrow(app, 'messaging app');

        await syncAgentAssignments(app.ID, write.RoutingMode === 'Assigned Agents' ? write.AgentIDs : [], write.DefaultAgentID ?? null, provider, contextUser);
        return app;
    });
}

/** Reads an app's decrypted login values through CredentialEngine. */
export async function ReadMessagingAppLogin(
    app: Pick<MJMessagingAppEntity, 'CredentialID'>,
    contextUser: UserInfo,
    credentials: MessagingAppCredentialStore,
): Promise<Record<string, string>> {
    const credential = credentials.GetCredentialById(app.CredentialID);
    return credential ? readCredentialValues(credential, contextUser, credentials) : {};
}

async function syncAgentAssignments(
    appID: string,
    desiredAgentIDs: readonly string[],
    defaultAgentID: string | null,
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<void> {
    const rv = RunView.FromMetadataProvider(provider);
    const existingResult = await rv.RunView<MJMessagingAppAgentEntity>(
        {
            EntityName: MESSAGING_APP_AGENTS_ENTITY,
            ExtraFilter: `MessagingAppID='${EscapeSQLString(appID)}'`,
            ResultType: 'entity_object',
        },
        contextUser,
    );
    if (!existingResult.Success) {
        throw new Error(`Could not load existing agent assignments: ${existingResult.ErrorMessage ?? 'unknown error'}`);
    }
    const existing = existingResult.Results;
    const desiredSet = new UUIDSet();
    const dedupedDesired: string[] = [];
    for (const id of desiredAgentIDs) {
        if (id && !desiredSet.Has(id)) {
            desiredSet.Add(id);
            dedupedDesired.push(id);
        }
    }
    const effectiveDefault =
        defaultAgentID && desiredSet.Has(defaultAgentID)
            ? defaultAgentID
            : dedupedDesired[0] ?? null;

    for (const row of existing) {
        if (!desiredSet.Has(row.AgentID)) {
            await deleteOrThrow(row, 'agent assignment');
        }
    }
    const existingByAgent = IndexByUUID(existing, (row) => row.AgentID);
    // Clear any previous default before setting a new one so UQ_MessagingAppAgent_DefaultPerApp never collides.
    for (const row of existing) {
        if (desiredSet.Has(row.AgentID) && row.IsDefault && (effectiveDefault === null || !UUIDsEqual(row.AgentID, effectiveDefault))) {
            row.IsDefault = false;
            await saveOrThrow(row, 'agent assignment');
        }
    }
    for (const agentID of dedupedDesired) {
        const shouldBeDefault = effectiveDefault !== null && UUIDsEqual(agentID, effectiveDefault);
        const current = existingByAgent.Get(agentID);
        if (current) {
            if (current.IsDefault !== shouldBeDefault) {
                current.IsDefault = shouldBeDefault;
                await saveOrThrow(current, 'agent assignment');
            }
        } else {
            const row = await provider.GetEntityObject<MJMessagingAppAgentEntity>(MESSAGING_APP_AGENTS_ENTITY, contextUser);
            row.NewRecord();
            row.MessagingAppID = appID;
            row.AgentID = agentID;
            row.IsDefault = shouldBeDefault;
            await saveOrThrow(row, 'agent assignment');
        }
    }
}

async function loadOrNewApp(appID: string | null, provider: IMetadataProvider, contextUser: UserInfo): Promise<MJMessagingAppEntityExtended> {
    const app = await provider.GetEntityObject<MJMessagingAppEntityExtended>(MESSAGING_APPS_ENTITY, contextUser);
    if (!appID) {
        app.NewRecord();
    } else if (!(await app.Load(appID))) {
        throw new MessagingAppWriteError('AppID', 'The messaging app was not found.');
    }
    return app;
}

async function readCredentialValues(
    credential: { ID: string; Name: string },
    contextUser: UserInfo,
    credentials: MessagingAppCredentialStore,
): Promise<Record<string, string>> {
    const resolved = await credentials.GetCredential(credential.Name, {
        credentialId: credential.ID,
        contextUser,
        subsystem: AGENT_RELAY_CREDENTIAL_SUBSYSTEM,
    });
    return resolved.values;
}

async function checkCredentialNameFree(
    current: { ID: string; Name: string } | undefined,
    name: string,
    credentialTypeName: string,
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<void> {
    if (current && current.Name.toLowerCase() === name.toLowerCase()) {
        return;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const result = await rv.RunView<{ ID: string }>(
        {
            EntityName: CREDENTIALS_ENTITY,
            ExtraFilter: `Name='${EscapeSQLString(name)}' AND CredentialType='${EscapeSQLString(credentialTypeName)}'`,
            Fields: ['ID'],
            ResultType: 'simple',
            MaxRows: 1,
        },
        contextUser,
    );
    if (result.Success && result.Results.some((row) => !current || !UUIDsEqual(row.ID, current.ID))) {
        throw new MessagingAppWriteError('Name', `Another ${credentialTypeName} credential is already named "${name}".`);
    }
}

function mergedLogin(incoming: Record<string, string | null>, stored: Record<string, string>): Record<string, string> {
    const result: Record<string, string> = {};
    for (const [key, rawValue] of Object.entries(incoming)) {
        const trimmed = typeof rawValue === 'string' ? (key === 'clientSecret' || key === 'signingSecret' ? rawValue : rawValue.trim()) : '';
        const value = trimmed || stored[key] || '';
        if (key === 'appToken' && !value) {
            continue;
        }
        if (!value) {
            const meta = LOGIN_FIELDS[key];
            throw new MessagingAppWriteError(meta?.Field ?? key, `Enter the ${meta?.Label ?? key}.`);
        }
        result[key] = key === 'tenantId' && value.toLowerCase() === MULTI_TENANT_APP_TENANT ? MULTI_TENANT_APP_TENANT : value;
    }
    return result;
}

async function saveOrThrow(entity: BaseEntity, label: string): Promise<void> {
    if (!(await entity.Save())) {
        throw new Error(`Could not save the ${label}: ${entity.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }
}

async function deleteOrThrow(entity: BaseEntity, label: string): Promise<void> {
    if (!(await entity.Delete())) {
        throw new Error(`Could not delete the ${label}: ${entity.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }
}

function asTransactionalProvider(provider: IMetadataProvider): IEntityDataProvider {
    return provider as unknown as IEntityDataProvider;
}
