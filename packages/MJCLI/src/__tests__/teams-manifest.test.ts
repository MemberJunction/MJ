import { describe, expect, it } from 'vitest';
import {
    ReadTeamsBotSettings,
    ResolveBotAppId,
    SelectManifestAgents,
    type TeamsManifestAgentRow,
} from '../lib/teams-manifest.js';

const BOT_ID = '11111111-2222-3333-4444-555555555555';

function agent(overrides: Partial<TeamsManifestAgentRow> & Pick<TeamsManifestAgentRow, 'ID' | 'Name'>): TeamsManifestAgentRow {
    return { Description: null, InvocationMode: 'Any', ParentID: null, InstantiationMode: 'None', ...overrides };
}

const sage = agent({ ID: 'AAAAAAAA-0000-0000-0000-000000000001', Name: 'Sage' });
const queryBuilder = agent({ ID: 'AAAAAAAA-0000-0000-0000-000000000002', Name: 'Query Builder' });
const subAgent = agent({ ID: 'AAAAAAAA-0000-0000-0000-000000000003', Name: 'Helper', InvocationMode: 'Sub-Agent' });
const child = agent({ ID: 'AAAAAAAA-0000-0000-0000-000000000004', Name: 'Child', ParentID: sage.ID });
const template = agent({ ID: 'AAAAAAAA-0000-0000-0000-000000000005', Name: 'Template', InstantiationMode: 'Required' });

describe('ReadTeamsBotSettings', () => {
    it('reads the Teams extension settings from serverExtensions', () => {
        const config = {
            serverExtensions: [
                { DriverClass: 'SlackMessagingExtension', Settings: { AllowedAgentIDs: ['slack-only'] } },
                { DriverClass: 'TeamsMessagingExtension', Settings: { MicrosoftAppId: BOT_ID, AllowedAgentIDs: [sage.ID] } },
            ],
        };
        expect(ReadTeamsBotSettings(config)).toEqual({ MicrosoftAppId: BOT_ID, AllowedAgentIDs: [sage.ID] });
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

describe('ResolveBotAppId', () => {
    it('uses the flag first, then the Teams settings, then MICROSOFT_APP_ID', () => {
        expect(ResolveBotAppId('flag-id', { MicrosoftAppId: 'settings-id' }, { MICROSOFT_APP_ID: 'env-id' })).toBe('flag-id');
        expect(ResolveBotAppId(undefined, { MicrosoftAppId: 'settings-id' }, { MICROSOFT_APP_ID: 'env-id' })).toBe('settings-id');
        expect(ResolveBotAppId(undefined, {}, { MICROSOFT_APP_ID: 'env-id' })).toBe('env-id');
    });

    it('fails with a hint when no bot app id is found', () => {
        expect(() => ResolveBotAppId(undefined, {}, {})).toThrow(/--bot-id.*MICROSOFT_APP_ID/);
    });
});

describe('SelectManifestAgents', () => {
    const all = [sage, queryBuilder, subAgent, child, template];

    it('keeps only directly discoverable agents', () => {
        expect(SelectManifestAgents(all, undefined, []).map((a) => a.Name)).toEqual(['Sage', 'Query Builder']);
    });

    it('applies the AllowedAgentIDs list, comparing IDs without case', () => {
        expect(SelectManifestAgents(all, [queryBuilder.ID.toLowerCase()], []).map((a) => a.Name)).toEqual(['Query Builder']);
        expect(SelectManifestAgents(all, [], [])).toEqual([]);
    });

    it('leaves out excluded agents by name, without case', () => {
        expect(SelectManifestAgents(all, undefined, ['  sage ']).map((a) => a.Name)).toEqual(['Query Builder']);
    });

    it('fails when an excluded name matches no agent the bot can run', () => {
        expect(() => SelectManifestAgents(all, undefined, ['Helper'])).toThrow(/"Helper"/);
    });
});
