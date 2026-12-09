import { vi } from 'vitest';
import { Subject, type Observable } from 'rxjs';
import { UUIDMap, UUIDsEqual } from '@memberjunction/global';
import type { TeamsBotChange, TeamsBotSources } from '../../teams/TeamsBotHost.js';
import type { BotLogin, TeamsBotRecord } from '../../teams/teams-bot-settings.js';

export const MAIN_BOT_ID = 'B0000000-0000-0000-0000-000000000001';
export const SAGE_BOT_ID = 'B0000000-0000-0000-0000-000000000002';
export const SAGE_AGENT_ID = 'AAAAAAAA-0000-0000-0000-000000000001';
export const MAIN_APP_ID = '11111111-0000-0000-0000-000000000001';
export const SAGE_APP_ID = '11111111-0000-0000-0000-000000000002';
export const TENANT_ID = '22222222-3333-4444-5555-666666666666';

export function MainBotRecord(overrides: Partial<TeamsBotRecord> = {}): TeamsBotRecord {
    return { ID: MAIN_BOT_ID, Name: 'MJ Bot', AgentID: null, AppID: MAIN_APP_ID, CredentialID: 'C0000000-0000-0000-0000-000000000001', Path: null, Status: 'Active', AppSettingsObject: null, ...overrides };
}

export function SageBotRecord(overrides: Partial<TeamsBotRecord> = {}): TeamsBotRecord {
    return { ID: SAGE_BOT_ID, Name: 'Sage', AgentID: SAGE_AGENT_ID, AppID: SAGE_APP_ID, CredentialID: 'C0000000-0000-0000-0000-000000000002', Path: 'sage', Status: 'Active', AppSettingsObject: null, ...overrides };
}

/** In-memory bot records and logins for the Teams runtime tests. */
export class FakeTeamsBotSources implements TeamsBotSources {
    public Records: TeamsBotRecord[] = [];
    public readonly Logins = new UUIDMap<BotLogin | Error>();
    public readonly Changes = new Subject<TeamsBotChange>();
    public readonly SaveImportedMainBot = vi.fn(async (login: BotLogin): Promise<void> => {
        this.Records.push(MainBotRecord({ AppID: login.AppID }));
        this.Logins.Set(MAIN_BOT_ID, login);
    });

    public get Changes$(): Observable<TeamsBotChange> {
        return this.Changes.asObservable();
    }

    public LoadBots(): TeamsBotRecord[] {
        return this.Records;
    }

    public async ReadLogin(bot: TeamsBotRecord): Promise<BotLogin> {
        const login = this.Logins.Get(bot.ID);
        if (!login) {
            throw new Error('The credential was not found');
        }
        if (login instanceof Error) {
            throw login;
        }
        return login;
    }

    public AgentName(agentID: string): string | null {
        return UUIDsEqual(agentID, SAGE_AGENT_ID) ? 'Sage' : null;
    }

    /** Adds the main bot and the Sage bot with their logins. */
    public WithMainAndSage(): this {
        this.Records = [MainBotRecord(), SageBotRecord()];
        this.Logins.Set(MAIN_BOT_ID, { AppID: MAIN_APP_ID, Secret: 'main-secret', TenantID: TENANT_ID });
        this.Logins.Set(SAGE_BOT_ID, { AppID: SAGE_APP_ID, Secret: 'sage-secret', TenantID: 'botframework.com' });
        return this;
    }
}
