import { describe, expect, it } from 'vitest';
import { BuildBotRows, EndpointFor, LiveState, MAIN_BOT_AGENT_LABEL, SetupCounts, SlackAppPageURL, type BotRowContext, type BotRowInput } from './bot-row-view';

const SAGE_AGENT = 'AAAAAAAA-0000-0000-0000-000000000001';

function bot(overrides: Partial<BotRowInput> = {}): BotRowInput {
    return { ID: 'B1', Name: 'Sage', AgentID: SAGE_AGENT, AppID: '11111111-2222-3333-4444-555555555555', Path: 'sage', SocketMode: false, Status: 'Active', AppVersion: '1.0.3', SendsFiles: false, ...overrides };
}

function context(overrides: Partial<BotRowContext> = {}): BotRowContext {
    return { Platform: 'Teams', EndpointBaseURL: 'https://api.example.org/webhook/teams', States: [], AgentName: () => 'Sage', CanUpdate: true, CanDelete: true, ...overrides };
}

describe('LiveState', () => {
    it('uses the server state of the bot path', () => {
        expect(LiveState(bot(), [{ Path: 'sage', State: 'Running' }])).toEqual({ State: 'Running', Reason: null });
        expect(LiveState(bot(), [{ Path: 'sage', State: 'Failed', Reason: 'The login failed.' }])).toEqual({ State: 'Failed', Reason: 'The login failed.' });
    });

    it('matches the main bot by a null path', () => {
        expect(LiveState(bot({ AgentID: null, Path: null }), [{ Path: 'sage', State: 'Failed' }, { Path: null, State: 'Running' }]).State).toBe('Running');
    });

    it('shows a disabled record as disabled, whatever the server says', () => {
        expect(LiveState(bot({ Status: 'Disabled' }), [{ Path: 'sage', State: 'Running' }]).State).toBe('Disabled');
    });

    it('shows Active when the server gave no state', () => {
        expect(LiveState(bot(), [])).toEqual({ State: 'Active', Reason: null });
    });
});

describe('BuildBotRows', () => {
    it('puts the main bot first, then sorts by name', () => {
        const rows = BuildBotRows([bot({ ID: 'B2', Name: 'Zed' }), bot({ ID: 'M', Name: 'MJ Bot', AgentID: null, Path: null }), bot({ ID: 'B1', Name: 'Ada' })], context());
        expect(rows.map((row) => row.ID)).toEqual(['M', 'B1', 'B2']);
        expect(rows[0].AgentLabel).toBe(MAIN_BOT_AGENT_LABEL);
        expect(rows[0].IsMain).toBe(true);
    });

    it('the All agents row shows "All agents" as its agent', () => {
        const [row] = BuildBotRows([bot({ ID: 'M', Name: 'MJ', AgentID: null, Path: null })], context());
        expect(row.AgentLabel).toBe('All agents');
    });

    it('a Teams row menu has Edit, Copy endpoint URL, Download Teams app, Turn off, Remove from Teams', () => {
        const [row] = BuildBotRows([bot()], context());
        expect(row.MenuItems.map((item) => item.Label)).toEqual(['Edit', 'Copy endpoint URL', 'Download Teams app', 'Turn off', 'Remove from Teams']);
    });

    it('shows Fix login and all actions for a failed bot of a user who can change bots', () => {
        const [row] = BuildBotRows([bot()], context({ States: [{ Path: 'sage', State: 'Failed', Reason: 'Bad secret' }] }));
        expect(row.ShowFixLogin).toBe(true);
        expect(row.Reason).toBe('Bad secret');
        expect(row.MenuActions).toEqual(['Edit', 'CopyEndpoint', 'Download', 'ToggleStatus', 'Delete']);
        expect(row.ToggleLabel).toBe('Turn off');
        expect(row.EndpointURL).toBe('https://api.example.org/webhook/teams/sage');
    });

    it('gives a read-only user only Copy endpoint URL and no Fix login', () => {
        const [row] = BuildBotRows([bot()], context({ CanUpdate: false, CanDelete: false, States: [{ Path: 'sage', State: 'Failed' }] }));
        expect(row.MenuActions).toEqual(['CopyEndpoint']);
        expect(row.ShowFixLogin).toBe(false);
    });

    it('offers Turn on for an app that is off, and no Copy when Teams is off', () => {
        const [row] = BuildBotRows([bot({ Status: 'Disabled' })], context({ EndpointBaseURL: null }));
        expect(row.ToggleLabel).toBe('Turn on');
        expect(row.EndpointURL).toBeNull();
        expect(row.MenuActions).not.toContain('CopyEndpoint');
    });
});

describe('Slack rows', () => {
    const slack = (overrides: Partial<BotRowContext> = {}) =>
        context({ Platform: 'Slack', EndpointBaseURL: 'https://api.example.org/webhook/slack', ...overrides });

    it('a Slack row menu has Open in Slack and Download icon, and no Download Teams app', () => {
        const [row] = BuildBotRows([bot({ AppID: 'A0SAGE' })], slack());
        expect(row.MenuItems.map((item) => item.Label)).toEqual(['Edit', 'Copy request URL', 'Open in Slack', 'Download icon', 'Turn off', 'Remove from Slack']);
    });

    it('puts a Slack agent app under /apps/', () => {
        const [row] = BuildBotRows([bot()], slack());
        expect(row.EndpointURL).toBe('https://api.example.org/webhook/slack/apps/sage');
    });

    it('gives a Socket Mode app no request URL', () => {
        const [row] = BuildBotRows([bot({ SocketMode: true })], slack());
        expect(row.EndpointURL).toBeNull();
        expect(row.MenuActions).not.toContain('CopyEndpoint');
    });
});

describe('SlackAppPageURL', () => {
    it('is the Slack page of the app', () => {
        expect(SlackAppPageURL('A0SAGE')).toBe('https://api.slack.com/apps/A0SAGE');
    });
});

describe('EndpointFor', () => {
    it('adds the path to the base URL', () => {
        expect(EndpointFor('https://a.org/webhook/teams/', 'sage')).toBe('https://a.org/webhook/teams/sage');
        expect(EndpointFor('https://a.org/webhook/teams', null)).toBe('https://a.org/webhook/teams');
        expect(EndpointFor(null, 'sage')).toBeNull();
    });
});

describe('SetupCounts', () => {
    it('counts running bots and failed bots', () => {
        const rows = BuildBotRows([bot({ ID: 'A', Path: 'a' }), bot({ ID: 'B', Path: 'b' }), bot({ ID: 'C', Path: 'c', Status: 'Disabled' })],
            context({ States: [{ Path: 'a', State: 'Running' }, { Path: 'b', State: 'Failed' }] }));
        expect(SetupCounts(rows)).toEqual({ Running: 1, NeedAttention: 1 });
    });
});
