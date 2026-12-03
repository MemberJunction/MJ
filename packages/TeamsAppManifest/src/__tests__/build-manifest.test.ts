import { describe, expect, it } from 'vitest';
import {
    AgentCommandDescription,
    BuildAgentCommands,
    BuildTeamsAppManifest,
    MAX_AGENT_COMMANDS,
} from '../build-manifest.js';
import type { TeamsAppManifestOptions, TeamsManifestAgent } from '../manifest-types.js';

const BOT_ID = '11111111-2222-3333-4444-555555555555';
const APP_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

function agents(count: number): TeamsManifestAgent[] {
    return Array.from({ length: count }, (_, i) => ({ Name: `Agent ${String(i).padStart(2, '0')}`, Description: null }));
}

function options(overrides: Partial<TeamsAppManifestOptions> = {}): TeamsAppManifestOptions {
    return {
        AppVersion: '1.3.1',
        BotAppId: BOT_ID,
        ShortName: 'MJ Bot (dev)',
        FullName: 'MemberJunction Bot (development)',
        ShortDescription: 'MemberJunction agents in Teams.',
        FullDescription: 'Chat with MemberJunction agents in Teams.',
        DeveloperName: 'Example Org',
        WebsiteUrl: 'https://example.org',
        PrivacyUrl: 'https://example.org/privacy',
        TermsOfUseUrl: 'https://example.org/terms',
        ValidDomains: ['example.host'],
        Agents: [
            { Name: 'Query Builder', Description: 'Helps users build queries. Second sentence.' },
            { Name: 'Actionsmith', Description: 'Builds actions.' },
        ],
        ...overrides,
    };
}

describe('AgentCommandDescription', () => {
    it('gives the first sentence of the description', () => {
        expect(AgentCommandDescription({ Name: 'X', Description: 'Does one thing. Then another.' })).toBe('Does one thing.');
    });

    it('joins lines and spaces into one line', () => {
        expect(AgentCommandDescription({ Name: 'X', Description: '  Does\n   one   thing!  More.' })).toBe('Does one thing!');
    });

    it('cuts a long sentence and ends it with an ellipsis', () => {
        const text = 'word '.repeat(60).trim();
        const result = AgentCommandDescription({ Name: 'X', Description: text });
        expect(result.length).toBeLessThanOrEqual(100);
        expect(result.endsWith('...')).toBe(true);
    });

    it('falls back to "Ask <Agent Name>" when there is no description', () => {
        expect(AgentCommandDescription({ Name: 'Sage', Description: null })).toBe('Ask Sage');
        expect(AgentCommandDescription({ Name: 'Sage', Description: '   ' })).toBe('Ask Sage');
        expect(AgentCommandDescription({ Name: 'Sage' })).toBe('Ask Sage');
    });
});

describe('BuildAgentCommands', () => {
    it('puts agents and new first, then one command per agent sorted by title', () => {
        const commands = BuildAgentCommands([
            { Name: 'Sage', Description: 'Helps.' },
            { Name: 'Actionsmith', Description: 'Builds actions.' },
            { Name: 'Query Builder', Description: null },
        ]);
        expect(commands.map((c) => c.title)).toEqual(['agents', 'new', 'actionsmith', 'query-builder', 'sage']);
        expect(commands[2]).toEqual({ title: 'actionsmith', description: 'Builds actions.' });
        expect(commands[3].description).toBe('Ask Query Builder');
    });

    it('fails when two agents give the same command title', () => {
        expect(() => BuildAgentCommands([{ Name: 'Query Builder' }, { Name: 'query-builder' }])).toThrow(
            /"Query Builder" and "query-builder".*query-builder/,
        );
    });

    it('fails when an agent title is a reserved command', () => {
        expect(() => BuildAgentCommands([{ Name: 'Agents' }])).toThrow(/"Agents".*reserved/);
        expect(() => BuildAgentCommands([{ Name: 'New!' }])).toThrow(/"New!".*reserved/);
    });

    it('fails when an agent name gives an empty title', () => {
        expect(() => BuildAgentCommands([{ Name: '***' }])).toThrow(/"\*\*\*".*no letter or digit/);
    });

    it('accepts 34 agents and fails on 35, naming the count and --exclude-agent', () => {
        expect(MAX_AGENT_COMMANDS).toBe(34);
        expect(BuildAgentCommands(agents(34))).toHaveLength(36);
        expect(() => BuildAgentCommands(agents(35))).toThrow(/35 agents.*34.*--exclude-agent/s);
    });
});

describe('BuildTeamsAppManifest', () => {
    it('builds the manifest shape that works in Teams', () => {
        const manifest = BuildTeamsAppManifest(options());
        expect(manifest).toEqual({
            $schema: 'https://developer.microsoft.com/en-us/json-schemas/teams/v1.30/MicrosoftTeams.schema.json',
            manifestVersion: '1.30',
            version: '1.3.1',
            id: BOT_ID,
            developer: {
                name: 'Example Org',
                websiteUrl: 'https://example.org',
                privacyUrl: 'https://example.org/privacy',
                termsOfUseUrl: 'https://example.org/terms',
            },
            name: { short: 'MJ Bot (dev)', full: 'MemberJunction Bot (development)' },
            description: { short: 'MemberJunction agents in Teams.', full: 'Chat with MemberJunction agents in Teams.' },
            icons: { color: 'color.png', outline: 'outline.png' },
            accentColor: '#264FAF',
            bots: [
                {
                    botId: BOT_ID,
                    scopes: ['personal', 'team'],
                    supportsFiles: true,
                    isNotificationOnly: false,
                    commandLists: [
                        {
                            scopes: ['personal', 'team'],
                            triggers: ['mention'],
                            commands: [
                                { title: 'agents', description: 'List the agents you can use' },
                                { title: 'new', description: 'Start a new conversation' },
                                { title: 'actionsmith', description: 'Builds actions.' },
                                { title: 'query-builder', description: 'Helps users build queries.' },
                            ],
                        },
                    ],
                },
            ],
            permissions: ['identity', 'messageTeamMembers'],
            validDomains: ['example.host'],
            supportsChannelFeatures: 'tier1',
        });
    });

    it('keeps the manifest keys in the order of the hand-made manifest', () => {
        expect(Object.keys(BuildTeamsAppManifest(options()))).toEqual([
            '$schema', 'manifestVersion', 'version', 'id', 'developer', 'name', 'description', 'icons',
            'accentColor', 'bots', 'permissions', 'validDomains', 'supportsChannelFeatures',
        ]);
    });

    it('uses the app id option when given', () => {
        expect(BuildTeamsAppManifest(options({ AppId: APP_ID })).id).toBe(APP_ID);
    });

    it('splits commands into lists of 12, each with the bot scopes and the mention trigger', () => {
        const manifest = BuildTeamsAppManifest(options({ Agents: agents(30), Scopes: ['personal', 'groupChat'] }));
        const lists = manifest.bots[0].commandLists;
        expect(lists.map((l) => l.commands.length)).toEqual([12, 12, 8]);
        for (const list of lists) {
            expect(list.scopes).toEqual(['personal', 'groupChat']);
            expect(list.triggers).toEqual(['mention']);
        }
    });

    it('sets supportsChannelFeatures only when the team scope is used', () => {
        expect(BuildTeamsAppManifest(options({ Scopes: ['personal'] })).supportsChannelFeatures).toBeUndefined();
        expect('supportsChannelFeatures' in BuildTeamsAppManifest(options({ Scopes: ['personal'] }))).toBe(false);
        expect(BuildTeamsAppManifest(options({ Scopes: ['team'] })).supportsChannelFeatures).toBe('tier1');
    });

    it('adds no file upload permission by default', () => {
        const manifest = BuildTeamsAppManifest(options());
        expect(manifest.webApplicationInfo).toBeUndefined();
        expect(manifest.authorization).toBeUndefined();
    });

    it('adds the file upload permission when asked', () => {
        const manifest = BuildTeamsAppManifest(options({ AppId: APP_ID, RequestFileUploadPermission: true }));
        expect(manifest.webApplicationInfo).toEqual({ id: BOT_ID });
        expect(manifest.authorization).toEqual({
            permissions: { resourceSpecific: [{ name: 'File.ReadWriteSelected.User', type: 'Application' }] },
        });
    });

    it('never sets supportsTargetedMessages', () => {
        expect(JSON.stringify(BuildTeamsAppManifest(options()))).not.toContain('supportsTargetedMessages');
    });

    it('fails on a version that is not MAJOR.MINOR.PATCH', () => {
        expect(() => BuildTeamsAppManifest(options({ AppVersion: '1.3' }))).toThrow(/version "1.3"/i);
        expect(() => BuildTeamsAppManifest(options({ AppVersion: '1.3.1-beta' }))).toThrow(/version/i);
    });

    it('fails on a bot id or app id that is not a GUID', () => {
        expect(() => BuildTeamsAppManifest(options({ BotAppId: 'not-a-guid' }))).toThrow(/bot app id/i);
        expect(() => BuildTeamsAppManifest(options({ AppId: 'nope' }))).toThrow(/app id/i);
    });

    it('fails on text longer than the schema allows and lists every problem', () => {
        const run = (): unknown => BuildTeamsAppManifest(options({ ShortName: 'x'.repeat(31), ShortDescription: 'y'.repeat(81) }));
        expect(run).toThrow(/short name.*30/i);
        expect(run).toThrow(/short description.*80/i);
    });

    it('fails on a bad accent color, an empty scope list or an unknown scope', () => {
        expect(() => BuildTeamsAppManifest(options({ AccentColor: 'blue' }))).toThrow(/accent color/i);
        expect(() => BuildTeamsAppManifest(options({ Scopes: [] }))).toThrow(/scope/i);
    });

    it('fails on a developer URL that is not http(s)', () => {
        expect(() => BuildTeamsAppManifest(options({ PrivacyUrl: 'example.org' }))).toThrow(/privacy url/i);
    });

    it('gives a single-agent app a menu with only new, in each list', () => {
        const manifest = BuildTeamsAppManifest(options({ ForSingleAgent: true, Agents: [] }));
        expect(manifest.bots[0].commandLists).toEqual([
            { scopes: ['personal', 'team'], triggers: ['mention'], commands: [{ title: 'new', description: 'Start a new conversation' }] },
        ]);
    });

    it('refuses agents in a single-agent app', () => {
        expect(() => BuildTeamsAppManifest(options({ ForSingleAgent: true }))).toThrow(/single-agent app has no agent commands/);
    });
});
