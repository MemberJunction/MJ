import { describe, expect, it } from 'vitest';
import {
    FindRecordApp,
    MissingFlagsForFlagsOnlyMode,
    NO_MAIN_APP_MESSAGE,
    OverridesFromFlags,
    ReadTeamsAppSettings,
} from '../lib/teams-manifest.js';

const APP_CLIENT_ID = '11111111-2222-3333-4444-555555555555';
const AGENT_ID = 'AAAAAAAA-0000-0000-0000-000000000001';

describe('ReadTeamsAppSettings', () => {
    it('reads the Teams extension settings from serverExtensions', () => {
        const config = {
            serverExtensions: [
                { DriverClass: 'SlackMessagingExtension', Settings: { AllowedAgentIDs: ['slack-only'] } },
                { DriverClass: 'TeamsMessagingExtension', Settings: { MicrosoftAppId: APP_CLIENT_ID, AllowedAgentIDs: [AGENT_ID] } },
            ],
        };
        expect(ReadTeamsAppSettings(config)).toEqual({ MicrosoftAppId: APP_CLIENT_ID, AllowedAgentIDs: [AGENT_ID] });
    });

    it('gives empty settings when there is no config, no Teams entry or no Settings', () => {
        expect(ReadTeamsAppSettings(undefined)).toEqual({});
        expect(ReadTeamsAppSettings({ serverExtensions: [{ DriverClass: 'Other' }] })).toEqual({});
        expect(ReadTeamsAppSettings({ serverExtensions: [{ DriverClass: 'TeamsMessagingExtension' }] })).toEqual({});
    });

    it('ignores an empty app id and keeps an empty allow-list', () => {
        const config = { serverExtensions: [{ DriverClass: 'TeamsMessagingExtension', Settings: { MicrosoftAppId: '', AllowedAgentIDs: [] } }] };
        expect(ReadTeamsAppSettings(config)).toEqual({ AllowedAgentIDs: [] });
    });

    it('fails when AllowedAgentIDs is not a list of strings', () => {
        const config = { serverExtensions: [{ DriverClass: 'TeamsMessagingExtension', Settings: { AllowedAgentIDs: 'x' } }] };
        expect(() => ReadTeamsAppSettings(config)).toThrow(/AllowedAgentIDs/);
    });
});

const MAIN_ID = 'B0000000-0000-0000-0000-000000000001';
const SAGE_APP_ID = 'B0000000-0000-0000-0000-000000000002';
const SAGE_ID = 'AAAAAAAA-0000-0000-0000-000000000001';
const apps = [
    { ID: MAIN_ID, CommunicationProvider: 'Microsoft Teams', RoutingMode: 'All Agents' as const, IsDefault: true },
    { ID: SAGE_APP_ID, CommunicationProvider: 'Microsoft Teams', RoutingMode: 'Assigned Agents' as const, IsDefault: false },
];
const appAgents = [{ MessagingAppID: SAGE_APP_ID, AgentID: SAGE_ID }];
const agents = [{ ID: SAGE_ID, Name: 'Sage' }, { ID: 'AAAAAAAA-0000-0000-0000-000000000002', Name: 'Query Builder' }];

describe('FindRecordApp', () => {
    it('finds the All Agents app without --agent', () => {
        expect(FindRecordApp(apps, appAgents, undefined, agents)).toBe(MAIN_ID);
    });
    it('finds the Assigned Agents app with --agent, without case', () => {
        expect(FindRecordApp(apps, appAgents, ' sage ', agents)).toBe(SAGE_APP_ID);
    });
    it('stops with the no main app message', () => {
        expect(() => FindRecordApp([apps[1]], appAgents, undefined, agents)).toThrow(NO_MAIN_APP_MESSAGE);
    });
    it('stops when the agent is unknown or has no app', () => {
        expect(() => FindRecordApp(apps, appAgents, 'Nobody', agents)).toThrow('No agent is named "Nobody".');
        expect(() => FindRecordApp(apps, appAgents, 'Query Builder', agents)).toThrow(/has no Teams app/);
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
