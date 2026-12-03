import { describe, expect, it } from 'vitest';
import { ReadTeamsBotSettings } from '../lib/teams-manifest.js';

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
