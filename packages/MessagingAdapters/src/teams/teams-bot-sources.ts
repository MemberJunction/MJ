/**
 * @module @memberjunction/messaging-adapters
 * @description Gives TeamsBotHost the bot records, logins and changes from the MJ engines.
 */

import type { EngineDataChangeEvent, IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    BOT_CREDENTIAL_TYPE,
    IMPORTED_MAIN_BOT_NAME,
    MJCredentialEntity,
    MessagingBotEngine,
    SaveMessagingBotWithCredential,
} from '@memberjunction/core-entities';
import { CredentialEngine } from '@memberjunction/credentials';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { UUIDsEqual } from '@memberjunction/global';
import { filter, map, merge, type Observable } from 'rxjs';
import type { TeamsBotChange, TeamsBotSources } from './TeamsBotHost.js';
import { ReadBotLogin, type BotLogin, type TeamsBotRecord } from './teams-bot-settings.js';

/** Subsystem name in the credential access log. */
const CREDENTIAL_SUBSYSTEM = 'Teams bot';

/** Bot records from `MessagingBotEngine`, logins from `CredentialEngine`, agent names from `AIEngineBase`. */
export class EngineTeamsBotSources implements TeamsBotSources {
    constructor(private readonly contextUser: UserInfo, private readonly provider: IMetadataProvider) {}

    /** Loads the three engines. */
    public async Load(): Promise<void> {
        await MessagingBotEngine.Instance.Config(false, this.contextUser, this.provider);
        await CredentialEngine.Instance.Config(false, this.contextUser, this.provider);
        await AIEngineBase.Instance.Config(false, this.contextUser, this.provider);
    }

    public LoadBots(): TeamsBotRecord[] {
        return MessagingBotEngine.Instance.Bots.filter((bot) => bot.Platform === 'Teams');
    }

    /** Reads the login with `CredentialEngine.GetCredential`. Reloads the credentials once if the cached values cannot be read. */
    public async ReadLogin(bot: TeamsBotRecord): Promise<BotLogin> {
        try {
            return await this.readLoginFromEngine(bot);
        } catch {
            await CredentialEngine.Instance.Config(true, this.contextUser, this.provider);
            return this.readLoginFromEngine(bot);
        }
    }

    public AgentName(agentID: string): string | null {
        return AIEngineBase.Instance.Agents.find((agent) => UUIDsEqual(agent.ID, agentID))?.Name ?? null;
    }

    public get Changes$(): Observable<TeamsBotChange> {
        const bots$ = MessagingBotEngine.Instance.DataChange$.pipe(map((): TeamsBotChange => ({ Kind: 'bots' })));
        const credentials$ = CredentialEngine.Instance.DataChange$.pipe(
            filter((event) => event.config.PropertyName === '_credentials'),
            map(ToCredentialChange),
        );
        return merge(bots$, credentials$);
    }

    public async SaveImportedMainBot(login: BotLogin): Promise<void> {
        const credentialType = CredentialEngine.Instance.GetCredentialTypeByName(BOT_CREDENTIAL_TYPE);
        if (!credentialType) {
            throw new Error(`The credential type "${BOT_CREDENTIAL_TYPE}" was not found`);
        }
        await SaveMessagingBotWithCredential(
            {
                BotID: null, Platform: 'Teams', Name: IMPORTED_MAIN_BOT_NAME, AgentID: null, Path: null,
                AppID: login.AppID, TenantID: login.TenantID, ClientSecret: login.Secret, AppSettings: null,
                CredentialTypeID: credentialType.ID,
            },
            this.provider,
            this.contextUser,
        );
    }

    private async readLoginFromEngine(bot: TeamsBotRecord): Promise<BotLogin> {
        const credential = CredentialEngine.Instance.GetCredentialById(bot.CredentialID);
        if (!credential) {
            throw new Error(`The credential ${bot.CredentialID} was not found`);
        }
        const resolved = await CredentialEngine.Instance.GetCredential(credential.Name, {
            credentialId: bot.CredentialID,
            contextUser: this.contextUser,
            subsystem: CREDENTIAL_SUBSYSTEM,
        });
        return ReadBotLogin(bot.AppID, resolved.values);
    }
}

/** One credential changed, or (after a reload) all of them may have. */
export function ToCredentialChange(event: EngineDataChangeEvent): TeamsBotChange {
    const credential = event.affectedEntity;
    return event.changeType !== 'refresh' && credential instanceof MJCredentialEntity
        ? { Kind: 'credential', CredentialID: credential.ID }
        : { Kind: 'credentials' };
}
