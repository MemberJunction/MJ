import { describe, expect, it } from 'vitest';
import { SLACK_PROVIDER_NAME, TEAMS_PROVIDER_NAME } from '@memberjunction/core-entities';
import {
    ALL_AGENTS_LABEL,
    BuildAppRows,
    EndpointFor,
    LiveState,
    SetupCounts,
    SlackAppPageURL,
    type AppRowContext,
    type AppRowInput,
} from './app-row-view';

const SAGE_AGENT = 'AAAAAAAA-0000-0000-0000-000000000001';
const APP_1 = 'BBBBBBBB-0000-0000-0000-000000000001';
const APP_2 = 'BBBBBBBB-0000-0000-0000-000000000002';
const APP_3 = 'BBBBBBBB-0000-0000-0000-000000000003';
const APP_MAIN = 'BBBBBBBB-0000-0000-0000-000000000099';

function app(overrides: Partial<AppRowInput> = {}): AppRowInput {
    return {
        ID: APP_1,
        Name: 'Sage',
        RoutingMode: 'Assigned Agents',
        AgentIDs: [SAGE_AGENT],
        ExternalAppID: '11111111-2222-3333-4444-555555555555',
        WebhookPath: 'sage',
        SocketMode: false,
        Status: 'Active',
        AppVersion: '1.0.3',
        SendsFiles: false,
        ...overrides,
    };
}

function context(overrides: Partial<AppRowContext> = {}): AppRowContext {
    return {
        Platform: TEAMS_PROVIDER_NAME,
        EndpointBaseURL: 'https://api.example.org/webhook/teams',
        States: [],
        AgentName: () => 'Sage',
        CanUpdate: true,
        CanDelete: true,
        ...overrides,
    };
}

describe('LiveState', () => {
    it('uses the server state matched by AppID or WebhookPath', () => {
        expect(LiveState(app(), [{ AppID: APP_1, WebhookPath: 'sage', State: 'Running' }])).toEqual({ State: 'Running', Reason: null });
        expect(LiveState(app(), [{ AppID: APP_1, WebhookPath: 'sage', State: 'Failed', Reason: 'The login failed.' }])).toEqual({
            State: 'Failed',
            Reason: 'The login failed.',
        });
    });

    it('matches the All agents app by AppID or null webhook path', () => {
        expect(
            LiveState(app({ ID: APP_MAIN, RoutingMode: 'All Agents', AgentIDs: [], WebhookPath: null }), [
                { AppID: APP_1, WebhookPath: 'sage', State: 'Failed' },
                { AppID: APP_MAIN, WebhookPath: null, State: 'Running' },
            ]).State,
        ).toBe('Running');
    });

    it('shows a disabled record as disabled, whatever the server says', () => {
        expect(LiveState(app({ Status: 'Disabled' }), [{ AppID: APP_1, WebhookPath: 'sage', State: 'Running' }]).State).toBe('Disabled');
    });

    it('shows Active when the server gave no state', () => {
        expect(LiveState(app(), [])).toEqual({ State: 'Active', Reason: null });
    });
});

describe('BuildAppRows', () => {
    it('puts the All agents app first, then sorts by name', () => {
        const rows = BuildAppRows(
            [
                app({ ID: APP_2, Name: 'Zed' }),
                app({ ID: APP_MAIN, Name: 'MJ', RoutingMode: 'All Agents', AgentIDs: [], WebhookPath: null }),
                app({ ID: APP_1, Name: 'Ada' }),
            ],
            context(),
        );
        expect(rows.map((row) => row.ID)).toEqual([APP_MAIN, APP_1, APP_2]);
        expect(rows[0].AgentLabel).toBe(ALL_AGENTS_LABEL);
        expect(rows[0].IsAllAgents).toBe(true);
    });

    it('the All agents row shows "All agents" as its agent', () => {
        const [row] = BuildAppRows([app({ ID: APP_MAIN, Name: 'MJ', RoutingMode: 'All Agents', AgentIDs: [], WebhookPath: null })], context());
        expect(row.AgentLabel).toBe('All agents');
    });

    it('a Teams row menu has Edit, Copy endpoint URL, Download Teams app, Turn off, Remove from Teams', () => {
        const [row] = BuildAppRows([app()], context());
        expect(row.MenuItems.map((item) => item.Label)).toEqual([
            'Edit',
            'Copy endpoint URL',
            'Download Teams app',
            'Turn off',
            'Remove from Teams',
        ]);
    });

    it('shows Fix login and all actions for a failed app of a user who can change apps', () => {
        const [row] = BuildAppRows([app()], context({ States: [{ AppID: APP_1, WebhookPath: 'sage', State: 'Failed', Reason: 'Bad secret' }] }));
        expect(row.ShowFixLogin).toBe(true);
        expect(row.Reason).toBe('Bad secret');
        expect(row.MenuActions).toEqual(['Edit', 'CopyEndpoint', 'Download', 'ToggleStatus', 'Delete']);
        expect(row.ToggleLabel).toBe('Turn off');
        expect(row.EndpointURL).toBe('https://api.example.org/webhook/teams/sage');
    });

    it('gives a read-only user only Copy endpoint URL and no Fix login', () => {
        const [row] = BuildAppRows(
            [app()],
            context({ CanUpdate: false, CanDelete: false, States: [{ AppID: APP_1, WebhookPath: 'sage', State: 'Failed' }] }),
        );
        expect(row.MenuActions).toEqual(['CopyEndpoint']);
        expect(row.ShowFixLogin).toBe(false);
    });

    it('offers Turn on for an app that is off, and no Copy when Teams is off', () => {
        const [row] = BuildAppRows([app({ Status: 'Disabled' })], context({ EndpointBaseURL: null }));
        expect(row.ToggleLabel).toBe('Turn on');
        expect(row.EndpointURL).toBeNull();
        expect(row.MenuActions).not.toContain('CopyEndpoint');
    });
});

describe('Slack rows', () => {
    const slack = (overrides: Partial<AppRowContext> = {}) =>
        context({ Platform: SLACK_PROVIDER_NAME, EndpointBaseURL: 'https://api.example.org/webhook/slack', ...overrides });

    it('a Slack row menu has Open in Slack, and no Download Teams app', () => {
        const [row] = BuildAppRows([app({ ExternalAppID: 'A0SAGE' })], slack());
        expect(row.MenuItems.map((item) => item.Label)).toEqual([
            'Edit',
            'Copy request URL',
            'Open in Slack',
            'Turn off',
            'Remove from Slack',
        ]);
    });

    it('puts a Slack assigned-agent app under /apps/', () => {
        const [row] = BuildAppRows([app()], slack());
        expect(row.EndpointURL).toBe('https://api.example.org/webhook/slack/apps/sage');
    });

    it('gives a Socket Mode app no request URL', () => {
        const [row] = BuildAppRows([app({ SocketMode: true })], slack());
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
    it('adds the webhook path to the base URL without trailing slash duplication', () => {
        expect(EndpointFor('https://a.org/webhook/teams///', 'sage')).toBe('https://a.org/webhook/teams/sage');
        expect(EndpointFor('https://a.org/webhook/teams', null)).toBe('https://a.org/webhook/teams');
        expect(EndpointFor(null, 'sage')).toBeNull();
    });
});

describe('SetupCounts', () => {
    it('counts running apps and failed apps', () => {
        const rows = BuildAppRows(
            [
                app({ ID: APP_1, WebhookPath: 'a' }),
                app({ ID: APP_2, WebhookPath: 'b' }),
                app({ ID: APP_3, WebhookPath: 'c', Status: 'Disabled' }),
            ],
            context({
                States: [
                    { AppID: APP_1, WebhookPath: 'a', State: 'Running' },
                    { AppID: APP_2, WebhookPath: 'b', State: 'Failed' },
                ],
            }),
        );
        expect(SetupCounts(rows)).toEqual({ Running: 1, NeedAttention: 1 });
    });
});
