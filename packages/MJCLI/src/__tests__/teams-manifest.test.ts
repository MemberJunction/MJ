import { describe, expect, it } from 'vitest';
import {
    FindRecordBot,
    MissingFlagsForFlagsOnlyMode,
    NO_MAIN_BOT_MESSAGE,
    OverridesFromFlags,
    ReadTeamsBotSettings,
} from '../lib/teams-manifest.js';

const BOT_ID = '11111111-2222-3333-4444-555555555555';

const AGENT_ID = 'AAAAAAAA-0000-0000-0000-000000000001';

describe('ReadTeamsBotSettings', () => {
    it('reads the Teams extension settings from serverExtensions', () => {
        const config = {
            serverExtensions: [
                { DriverClass: 'SlackMessagingExtension', Settings: { AllowedAgentIDs: ['slack-only'] } },
                { DriverClass: 'TeamsMessagingExtension', Settings: { MicrosoftAppId: BOT_ID, AllowedAgentIDs: [AGENT_ID] } },
            ],
        };
        expect(ReadTeamsBotSettings(config)).toEqual({ MicrosoftAppId: BOT_ID, AllowedAgentIDs: [AGENT_ID] });
    });

    it('gives empty settings when there is no config, no Teams entry or no Settings', () => {
        expect(ReadTeamsBotSettings(undefined)).toEqual({});
        expect(ReadTeamsBotSettings({ serverExtensions: [{ DriverClass: 'Other' }] })).toEqual({});
        expect(ReadTeamsBotSettings({ serverExtensions: [{ DriverClass: 'TeamsMessagingExtension' }] })).toEqual({});
    });

    it('ignores an empty app id and keeps an empty allow-list', () => {
        const config = { serverExtensions: [{ DriverClass: 'TeamsMessagingExtension', Settings: { MicrosoftAppId: '', AllowedAgentIDs: [] } }] };
        expect(ReadTeamsBotSettings(config)).toEqual({ AllowedAgentIDs: [] });
    });

    it('fails when AllowedAgentIDs is not a list of strings', () => {
        const config = { serverExtensions: [{ DriverClass: 'TeamsMessagingExtension', Settings: { AllowedAgentIDs: 'x' } }] };
        expect(() => ReadTeamsBotSettings(config)).toThrow(/AllowedAgentIDs/);
    });
});

const MAIN_ID = 'B0000000-0000-0000-0000-000000000001';
const SAGE_BOT_ID = 'B0000000-0000-0000-0000-000000000002';
const SAGE_ID = 'AAAAAAAA-0000-0000-0000-000000000001';
const bots = [
    { ID: MAIN_ID, Platform: 'Teams', AgentID: null },
    { ID: SAGE_BOT_ID, Platform: 'Teams', AgentID: SAGE_ID },
];
const agents = [{ ID: SAGE_ID, Name: 'Sage' }, { ID: 'AAAAAAAA-0000-0000-0000-000000000002', Name: 'Query Builder' }];

describe('FindRecordBot', () => {
    it('finds the main bot without --agent', () => {
        expect(FindRecordBot(bots, undefined, agents)).toBe(MAIN_ID);
    });
    it('finds the agent bot with --agent, without case', () => {
        expect(FindRecordBot(bots, ' sage ', agents)).toBe(SAGE_BOT_ID);
    });
    it('stops with the no main bot message', () => {
        expect(() => FindRecordBot([bots[1]], undefined, agents)).toThrow(NO_MAIN_BOT_MESSAGE);
    });
    it('stops when the agent is unknown or has no bot', () => {
        expect(() => FindRecordBot(bots, 'Nobody', agents)).toThrow('No agent is named "Nobody".');
        expect(() => FindRecordBot(bots, 'Query Builder', agents)).toThrow(/has no Teams bot/);
    });
});

describe('OverridesFromFlags', () => {
    it('keeps only the flags that were given', () => {
        expect(OverridesFromFlags({ 'app-version': '2.0.0', 'developer-name': 'Example Org' }, {})).toEqual({
            AppVersion: '2.0.0',
            DeveloperName: 'Example Org',
        });
    });
    it('maps every flag and the icons', () => {
        const color = new Uint8Array([1]);
        const overrides = OverridesFromFlags({
            'app-version': '1.2.3', 'app-id': 'id', 'short-name': 's', 'full-name': 'f', 'short-description': 'sd',
            'full-description': 'fd', 'developer-name': 'd', 'website-url': 'w', 'privacy-url': 'p', 'terms-url': 't',
            'accent-color': '#000000', scope: ['personal'], 'file-upload-permission': true,
        }, { Color: color });
        expect(overrides).toEqual({
            AppVersion: '1.2.3', AppID: 'id', ShortName: 's', FullName: 'f', ShortDescription: 'sd', FullDescription: 'fd',
            DeveloperName: 'd', WebsiteUrl: 'w', PrivacyUrl: 'p', TermsOfUseUrl: 't', AccentColor: '#000000',
            Scopes: ['personal'], RequestFileUploadPermission: true, ColorIcon: color,
        });
    });
});

describe('MissingFlagsForFlagsOnlyMode', () => {
    it('names the flags that flags-only mode needs', () => {
        expect(MissingFlagsForFlagsOnlyMode({ 'app-version': '1.0.0', 'website-url': 'https://example.org' })).toEqual([
            '--developer-name', '--privacy-url', '--terms-url',
        ]);
    });
});
