import { describe, expect, it } from 'vitest';
import {
    CredentialNameForBot,
    FindBotByPath,
    FindBotForAgent,
    FindMainBot,
    IsGuid,
    IsValidBotPath,
    IsValidBotTenant,
    MakeBotPath,
    MessagingBotFieldProblems,
    type MessagingBotRow,
} from '../custom/MessagingBots/messaging-bot-rules';

const APP_ID = '11111111-2222-3333-4444-555555555555';
const AGENT_ID = 'AAAAAAAA-0000-0000-0000-000000000001';

function row(overrides: Partial<MessagingBotRow>): MessagingBotRow {
    return { ID: 'B0000000-0000-0000-0000-000000000001', Platform: 'Teams', Name: 'Bot', AgentID: null, AppID: APP_ID, Path: null, ...overrides };
}

describe('MakeBotPath', () => {
    it('makes a lowercase path from the agent name', () => {
        expect(MakeBotPath('Sage', [])).toBe('sage');
        expect(MakeBotPath('Query Builder!', [])).toBe('query-builder');
        expect(MakeBotPath('  --Data__Agent 2--  ', [])).toBe('data-agent-2');
    });
    it('adds -2, -3 when the path is taken', () => {
        expect(MakeBotPath('Sage', ['sage'])).toBe('sage-2');
        expect(MakeBotPath('Sage', ['SAGE', 'sage-2'])).toBe('sage-3');
    });
    it('uses "agent" when the name has no letters or digits', () => {
        expect(MakeBotPath('***', [])).toBe('agent');
    });
});

describe('IsValidBotPath', () => {
    it('accepts lowercase letters, digits and single hyphens', () => {
        expect(IsValidBotPath('sage')).toBe(true);
        expect(IsValidBotPath('query-builder-2')).toBe(true);
    });
    it('refuses other paths', () => {
        for (const bad of ['', 'Sage', '-sage', 'sage-', 'sa--ge', 'sa ge', 'sa/ge']) {
            expect(IsValidBotPath(bad)).toBe(false);
        }
    });
});

describe('IsGuid and IsValidBotTenant', () => {
    it('accepts GUIDs in either case', () => {
        expect(IsGuid(APP_ID)).toBe(true);
        expect(IsGuid(APP_ID.toLowerCase())).toBe(true);
        expect(IsGuid('not-a-guid')).toBe(false);
        expect(IsGuid(null)).toBe(false);
    });
    it('accepts a tenant GUID or botframework.com', () => {
        expect(IsValidBotTenant(APP_ID)).toBe(true);
        expect(IsValidBotTenant('botframework.com')).toBe(true);
        expect(IsValidBotTenant('contoso.com')).toBe(false);
    });
});

describe('MessagingBotFieldProblems', () => {
    it('reports an AppID that is not a GUID and a bad path', () => {
        const problems = MessagingBotFieldProblems({ Platform: 'Teams', AppID: 'abc', Path: 'Bad Path' });
        expect(problems.map((p) => p.Field)).toEqual(['AppID', 'Path']);
    });
    it('reports nothing for a valid main bot or agent bot', () => {
        expect(MessagingBotFieldProblems({ Platform: 'Teams', AppID: APP_ID, Path: null })).toEqual([]);
        expect(MessagingBotFieldProblems({ Platform: 'Teams', AppID: APP_ID, Path: 'sage' })).toEqual([]);
    });
    it('accepts a Slack App ID for a Slack row and refuses a GUID', () => {
        expect(MessagingBotFieldProblems({ Platform: 'Slack', AppID: 'A0123ABCDEF', Path: 'sage' })).toEqual([]);
        expect(MessagingBotFieldProblems({ Platform: 'Slack', AppID: '00000000-0000-0000-0000-000000000000', Path: 'sage' })[0].Field).toBe('AppID');
    });
    it('names a Slack credential "Slack app: <name>"', () => expect(CredentialNameForBot('Slack', 'Sage')).toBe('Slack app: Sage'));
});

describe('bot finders', () => {
    const main = row({});
    const sage = row({ ID: 'B0000000-0000-0000-0000-000000000002', AgentID: AGENT_ID, Path: 'sage', AppID: 'A0000000-0000-0000-0000-000000000002' });
    it('finds the main bot, an agent bot and a bot by path', () => {
        expect(FindMainBot([sage, main], 'Teams')).toBe(main);
        expect(FindBotForAgent([main, sage], AGENT_ID.toLowerCase(), 'Teams')).toBe(sage);
        expect(FindBotByPath([main, sage], 'Teams', 'SAGE')).toBe(sage);
        expect(FindBotByPath([main, sage], 'Teams', 'nope')).toBeUndefined();
    });
});
