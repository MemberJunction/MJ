import { describe, expect, it } from 'vitest';
import { CheckMessagingBotInput, ReadPngImageSize, type MessagingBotCheckContext, type MessagingBotInputToCheck } from '../custom/MessagingBots/messaging-bot-input';
import type { MessagingBotRow } from '../custom/MessagingBots/messaging-bot-rules';

const APP_ID = '11111111-2222-3333-4444-555555555555';
const OTHER_APP_ID = '99999999-2222-3333-4444-555555555555';
const TENANT_ID = '22222222-3333-4444-5555-666666666666';
const AGENT_ID = 'AAAAAAAA-0000-0000-0000-000000000001';

function pngBase64(width: number, height: number): string {
    const bytes = new Uint8Array(33);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    new DataView(bytes.buffer).setUint32(16, width);
    new DataView(bytes.buffer).setUint32(20, height);
    return btoa(String.fromCharCode(...bytes));
}

function input(overrides: Partial<MessagingBotInputToCheck> = {}): MessagingBotInputToCheck {
    return { BotID: null, AgentID: AGENT_ID, Name: 'Sage', AppID: APP_ID, TenantID: TENANT_ID, ClientSecret: 'secret', AppSettings: null, ...overrides };
}

function context(overrides: Partial<MessagingBotCheckContext> = {}): MessagingBotCheckContext {
    return { Bots: [], Platform: 'Teams', AgentProblem: null, ...overrides };
}

function fields(input: MessagingBotInputToCheck, ctx: MessagingBotCheckContext): string[] {
    return CheckMessagingBotInput(input, ctx).map((error) => error.Field);
}

function messages(input: MessagingBotInputToCheck, ctx: MessagingBotCheckContext): string[] {
    return CheckMessagingBotInput(input, ctx).map((error) => error.Message);
}

describe('CheckMessagingBotInput', () => {
    it('accepts a valid new agent bot', () => {
        expect(CheckMessagingBotInput(input(), context())).toEqual([]);
    });
    it('refuses an App ID that is not a GUID and a bad tenant', () => {
        expect(fields(input({ AppID: 'abc', TenantID: 'contoso.com' }), context())).toEqual(['AppID', 'TenantID']);
        expect(messages(input({ TenantID: 'contoso.com' }), context())).toEqual(['The tenant ID must be a GUID, or botframework.com for a multi-tenant app.']);
    });
    it('accepts botframework.com as the tenant', () => {
        expect(fields(input({ TenantID: 'botframework.com' }), context())).toEqual([]);
    });
    it('needs a secret for a new bot but not for an update', () => {
        expect(fields(input({ ClientSecret: '' }), context())).toEqual(['ClientSecret']);
        const existing: MessagingBotRow = { ID: 'B0000000-0000-0000-0000-000000000001', Platform: 'Teams', Name: 'Other', AgentID: AGENT_ID, AppID: APP_ID, Path: 'sage' };
        expect(fields(input({ BotID: existing.ID, ClientSecret: '' }), context({ Bots: [existing] }))).toEqual([]);
    });
    it('needs a tenant for a new bot but not for an update', () => {
        expect(fields(input({ TenantID: '' }), context())).toEqual(['TenantID']);
        const existing: MessagingBotRow = { ID: 'B0000000-0000-0000-0000-000000000001', Platform: 'Teams', Name: 'Other', AgentID: AGENT_ID, AppID: APP_ID, Path: 'sage' };
        expect(fields(input({ BotID: existing.ID, TenantID: '' }), context({ Bots: [existing] }))).toEqual([]);
    });
    it('refuses an App ID that another bot uses', () => {
        const other: MessagingBotRow = { ID: 'B0000000-0000-0000-0000-000000000009', Platform: 'Teams', Name: 'Other', AgentID: null, AppID: APP_ID.toLowerCase(), Path: null };
        expect(fields(input(), context({ Bots: [other] }))).toEqual(['AppID']);
        expect(messages(input(), context({ Bots: [other] }))).toEqual(['Another Teams app uses this App ID.']);
    });
    it('refuses a second main bot and a second bot for one agent', () => {
        const main: MessagingBotRow = { ID: 'B0000000-0000-0000-0000-000000000009', Platform: 'Teams', Name: 'Other', AgentID: null, AppID: OTHER_APP_ID, Path: null };
        expect(fields(input({ AgentID: null }), context({ Bots: [main] }))).toEqual(['AgentID']);
        expect(messages(input({ AgentID: null }), context({ Bots: [main] }))).toEqual(['The All agents app already exists.']);
        const sage: MessagingBotRow = { ...main, AgentID: AGENT_ID, Path: 'sage' };
        expect(fields(input(), context({ Bots: [sage] }))).toEqual(['AgentID']);
        expect(messages(input(), context({ Bots: [sage] }))).toEqual(['This agent already has a Teams app.']);
    });
    it('refuses moving an existing bot to another agent', () => {
        const sage: MessagingBotRow = { ID: 'B0000000-0000-0000-0000-000000000001', Platform: 'Teams', Name: 'Other', AgentID: AGENT_ID, AppID: APP_ID, Path: 'sage' };
        expect(fields(input({ BotID: sage.ID, AgentID: 'AAAAAAAA-0000-0000-0000-000000000002' }), context({ Bots: [sage] }))).toEqual(['AgentID']);
        expect(messages(input({ BotID: sage.ID, AgentID: 'AAAAAAAA-0000-0000-0000-000000000002' }), context({ Bots: [sage] }))).toEqual([
            'A Teams app cannot change its agent. Remove it, then add the agent again.',
        ]);
    });
    it('refuses a name that another bot of the platform uses, ignoring case and spaces', () => {
        const other: MessagingBotRow = { ID: 'B0000000-0000-0000-0000-000000000009', Platform: 'Teams', Name: 'Sage', AgentID: null, AppID: OTHER_APP_ID, Path: null };
        expect(CheckMessagingBotInput(input({ Name: ' sage ' }), context({ Bots: [other] }))).toEqual([{ Field: 'Name', Message: 'Another Teams app has this name.' }]);
    });
    it('reports the agent problem given by the caller', () => {
        expect(fields(input(), context({ AgentProblem: 'The agent is not active.' }))).toEqual(['AgentID']);
    });
    it('refuses texts longer than the Teams limits', () => {
        const settings = { ShortName: 'x'.repeat(31), FullName: 'x'.repeat(101), ShortDescription: 'x'.repeat(81), FullDescription: 'x'.repeat(4001) };
        expect(fields(input({ AppSettings: settings }), context())).toEqual([
            'AppSettings.ShortName', 'AppSettings.FullName', 'AppSettings.ShortDescription', 'AppSettings.FullDescription',
        ]);
    });
    it('checks Slack text limits: app name 35, short description 140, long description empty or 175-4000', () => {
        const slack = context({ Platform: 'Slack' });
        const slackInput = (AppSettings: MessagingBotInputToCheck['AppSettings']) => input({ AppID: 'A0123ABCDEF', BotToken: 'xoxb-1', SigningSecret: 'secret', AppSettings });
        expect(fields(slackInput({ ShortName: 'x'.repeat(35), ShortDescription: 'x'.repeat(140), FullDescription: '' }), slack)).toEqual([]);
        expect(fields(slackInput({ FullDescription: 'x'.repeat(175) }), slack)).toEqual([]);
        expect(fields(slackInput({ ShortName: 'x'.repeat(36), ShortDescription: 'x'.repeat(141), FullDescription: 'x'.repeat(174) }), slack)).toEqual([
            'AppSettings.ShortName', 'AppSettings.ShortDescription', 'AppSettings.FullDescription',
        ]);
        expect(fields(slackInput({ FullDescription: 'x'.repeat(4001) }), slack)).toEqual(['AppSettings.FullDescription']);
    });
    it('refuses empty or unknown scopes', () => {
        expect(fields(input({ AppSettings: { Scopes: [] } }), context())).toEqual(['AppSettings.Scopes']);
    });
});

describe('ReadPngImageSize', () => {
    it('reads the size from the PNG header', () => {
        const bytes = Uint8Array.from(atob(pngBase64(192, 96)), (c) => c.charCodeAt(0));
        expect(ReadPngImageSize(bytes)).toEqual({ Width: 192, Height: 96 });
    });
    it('returns null for other data', () => {
        expect(ReadPngImageSize(new Uint8Array([1, 2, 3]))).toBeNull();
    });
});

describe('CheckMessagingBotInput for Slack', () => {
    const SLACK_APP_ID = 'A0TESTAPP01';

    function slackInput(overrides: Partial<MessagingBotInputToCheck> = {}): MessagingBotInputToCheck {
        return { BotID: null, AgentID: AGENT_ID, Name: 'Sage', AppID: SLACK_APP_ID, BotToken: 'xoxb-1', SigningSecret: 'secret', AppToken: null, AppSettings: null, ...overrides };
    }
    const slack = context({ Platform: 'Slack' });

    it('accepts a new Slack app without the Teams login fields', () => {
        expect(CheckMessagingBotInput(slackInput(), slack)).toEqual([]);
    });
    it('needs the bot token and signing secret for a new app', () => {
        expect(fields(slackInput({ BotToken: '', SigningSecret: '' }), slack)).toEqual(['BotToken', 'SigningSecret']);
    });
    it('refuses a bot token that does not start with xoxb-', () => {
        expect(fields(slackInput({ BotToken: 'xapp-1' }), slack)).toEqual(['BotToken']);
    });
    it('needs an xapp- app-level token with Socket Mode', () => {
        const socket = { SocketMode: true };
        expect(fields(slackInput({ AppSettings: socket }), slack)).toEqual(['AppToken']);
        expect(fields(slackInput({ AppSettings: socket, AppToken: 'xoxb-2' }), slack)).toEqual(['AppToken']);
        expect(fields(slackInput({ AppSettings: socket, AppToken: 'xapp-2' }), slack)).toEqual([]);
    });
});
