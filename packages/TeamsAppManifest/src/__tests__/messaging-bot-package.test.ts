import { beforeEach, describe, expect, it, vi } from 'vitest';

const engines = vi.hoisted(() => ({
    publisher: null as Record<string, string> | null,
    agents: [] as Array<Record<string, string | null>>,
}));

const agentIcons = vi.hoisted(() => {
    function hoistedPng(size: number): Uint8Array {
        const bytes = new Uint8Array(33);
        bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
        new DataView(bytes.buffer).setUint32(16, size);
        new DataView(bytes.buffer).setUint32(20, size);
        return bytes;
    }
    return { Color: hoistedPng(192), Outline: hoistedPng(32) };
});

vi.mock('../agent-icons.js', () => ({
    LoadAgentIcons: vi.fn(async () => ({ Color: agentIcons.Color, Outline: agentIcons.Outline, Source: 'FontAwesome' })),
}));

vi.mock('@memberjunction/ai-engine-base', () => ({
    AIEngineBase: { Instance: { Config: vi.fn(async () => undefined), get Agents() { return engines.agents; } } },
    AIAgentPermissionHelper: { IsDirectlyDiscoverable: () => true },
}));

vi.mock('@memberjunction/core-entities', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/core-entities')>()),
    MessagingBotEngine: { Instance: { Config: vi.fn(async () => undefined), get TeamsPublisherDetails() { return engines.publisher; } } },
}));

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { LoadAgentIcons } from '../agent-icons.js';
import { ReadPngSize } from '../app-package.js';
import { BuildMessagingBotAppPackage, BuildMessagingBotPackageContent, MAIN_BOT_TEXTS, type MessagingBotPackageInput } from '../messaging-bot-package.js';

const APP_ID = '11111111-2222-3333-4444-555555555555';
const AGENT_ID = 'AAAAAAAA-0000-0000-0000-000000000001';
const PUBLISHER = { PublisherName: 'Example Org', WebsiteURL: 'https://example.org', PrivacyURL: 'https://example.org/privacy', TermsURL: 'https://example.org/terms' };

function png(size: number): Uint8Array {
    const bytes = new Uint8Array(33);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    new DataView(bytes.buffer).setUint32(16, size);
    new DataView(bytes.buffer).setUint32(20, size);
    return bytes;
}

const DEFAULT_ICONS = { Color: png(192), Outline: png(32) };

function input(overrides: Partial<MessagingBotPackageInput> = {}): MessagingBotPackageInput {
    return {
        Bot: { AppID: APP_ID, AgentID: AGENT_ID, AppVersion: '1.0.3', AppSettings: null },
        Agent: { Name: 'Sage', Description: 'Answers questions about your data. It can also build queries.' },
        MainBotAgents: [],
        Publisher: PUBLISHER,
        ValidDomains: ['mj.example.org'],
        Overrides: {},
        DefaultIcons: DEFAULT_ICONS,
        AgentIcons: null,
        ...overrides,
    };
}

describe('BuildMessagingBotPackageContent', () => {
    it('builds an agent bot app from the agent name and description, with only the new command', () => {
        const content = BuildMessagingBotPackageContent(input());
        expect(content.Manifest.name).toEqual({ short: 'Sage', full: 'Sage' });
        expect(content.Manifest.description.short).toBe('Answers questions about your data.');
        expect(content.Manifest.description.full).toBe('Answers questions about your data. It can also build queries.');
        expect(content.Manifest.bots[0].commandLists.flatMap((list) => list.commands.map((c) => c.title))).toEqual(['new']);
        expect(content.Manifest.developer.name).toBe('Example Org');
        expect(content.Manifest.validDomains).toEqual(['mj.example.org']);
        expect(content.FileName).toBe('sage-1.0.4.zip');
    });

    it('uses the AppSettings texts and scopes, and the default color icon', () => {
        const content = BuildMessagingBotPackageContent(input({
            Bot: { AppID: APP_ID, AgentID: AGENT_ID, AppVersion: '1.0.0', AppSettings: { ShortName: 'Sage AI', ShortDescription: 'Ask Sage.', Scopes: ['personal'] } },
        }));
        expect(content.Manifest.name.short).toBe('Sage AI');
        expect(content.Manifest.description.short).toBe('Ask Sage.');
        expect(content.Manifest.bots[0].scopes).toEqual(['personal']);
        expect(content.ColorIcon).toBe(DEFAULT_ICONS.Color);
        expect(ReadPngSize(content.OutlineIcon)).toEqual({ Width: 32, Height: 32 });
    });

    it('builds the main bot app with the default texts and one command for each agent', () => {
        const content = BuildMessagingBotPackageContent(input({
            Bot: { AppID: APP_ID, AgentID: null, AppVersion: '1.0.0', AppSettings: null },
            Agent: null,
            MainBotAgents: [{ Name: 'Sage', Description: null }],
        }));
        expect(content.Manifest.name.short).toBe(MAIN_BOT_TEXTS.ShortName);
        expect(content.Manifest.bots[0].commandLists[0].commands.map((c) => c.title)).toEqual(['agents', 'new', 'sage']);
    });

    it('lets overrides win, including the version', () => {
        const content = BuildMessagingBotPackageContent(input({ Overrides: { AppVersion: '2.0.0', ShortName: 'Sage (dev)', DeveloperName: 'Other Org' } }));
        expect(content.Manifest.version).toBe('2.0.0');
        expect(content.Manifest.name.short).toBe('Sage (dev)');
        expect(content.Manifest.developer.name).toBe('Other Org');
    });

    it('cuts long agent names and descriptions to the Teams limits', () => {
        const content = BuildMessagingBotPackageContent(input({ Agent: { Name: 'A very long agent name that does not fit', Description: null } }));
        expect(content.Manifest.name.short.length).toBeLessThanOrEqual(30);
        expect(content.Manifest.description.short.length).toBeLessThanOrEqual(80);
    });

    it('puts the agent icons in the package', () => {
        const agentIcons = { Color: png(192), Outline: png(32) };
        agentIcons.Color[32] = 7;
        const content = BuildMessagingBotPackageContent(input({ AgentIcons: agentIcons }));
        expect(content.ColorIcon).toBe(agentIcons.Color);
        expect(content.OutlineIcon).toBe(agentIcons.Outline);
    });

    it('lets the CLI icons win over the agent icons', () => {
        const cliColor = png(192);
        const content = BuildMessagingBotPackageContent(input({ AgentIcons: { Color: png(192), Outline: png(32) }, Overrides: { ColorIcon: cliColor } }));
        expect(content.ColorIcon).toBe(cliColor);
    });

    it('stops and names the missing publisher fields', () => {
        expect(() => BuildMessagingBotPackageContent(input({ Publisher: { ...PUBLISHER, PrivacyURL: '', TermsURL: '' } })))
            .toThrow(/PrivacyURL, TermsURL/);
        expect(() => BuildMessagingBotPackageContent(input({ Publisher: null }))).toThrow(/PublisherName, WebsiteURL, PrivacyURL, TermsURL/);
    });
});

describe('BuildMessagingBotAppPackage', () => {
    const user = { ID: 'user-1' } as unknown as UserInfo;

    function fakeBot(appVersion: string, agentID: string | null = AGENT_ID) {
        return {
            ID: 'B1', AppID: APP_ID, AgentID: agentID, AppVersion: appVersion, AppSettingsObject: null,
            Load: vi.fn(async () => true),
            Save: vi.fn(async () => true),
            LatestResult: { CompleteMessage: '' },
        };
    }

    beforeEach(() => {
        vi.mocked(LoadAgentIcons).mockClear();
        engines.publisher = PUBLISHER;
        engines.agents = [{ ID: AGENT_ID, Name: 'Sage', Description: 'Answers questions.', Status: 'Active' }];
    });

    it('saves the raised version on the bot', async () => {
        const bot = fakeBot('1.0.3');
        const provider = { GetEntityObject: vi.fn(async () => bot) } as unknown as IMetadataProvider;

        const result = await BuildMessagingBotAppPackage('B1', user, provider, { ValidDomains: [] });

        expect(result.Manifest.version).toBe('1.0.4');
        expect(bot.AppVersion).toBe('1.0.4');
        expect(bot.Save).toHaveBeenCalled();
    });

    it('saves an override version', async () => {
        const bot = fakeBot('1.0.3');
        const provider = { GetEntityObject: vi.fn(async () => bot) } as unknown as IMetadataProvider;

        await BuildMessagingBotAppPackage('B1', user, provider, { ValidDomains: [], Overrides: { AppVersion: '3.1.0' } });

        expect(bot.AppVersion).toBe('3.1.0');
    });

    it('does not save when the package cannot be built', async () => {
        engines.publisher = null;
        const bot = fakeBot('1.0.3');
        const provider = { GetEntityObject: vi.fn(async () => bot) } as unknown as IMetadataProvider;

        await expect(BuildMessagingBotAppPackage('B1', user, provider, { ValidDomains: [] })).rejects.toThrow(/publisher/i);
        expect(bot.Save).not.toHaveBeenCalled();
    });

    it('names the missing publisher fields without loading the agent icons', async () => {
        engines.publisher = null;
        const bot = fakeBot('1.0.3');
        const provider = { GetEntityObject: vi.fn(async () => bot) } as unknown as IMetadataProvider;

        await expect(BuildMessagingBotAppPackage('B1', user, provider, { ValidDomains: [] })).rejects.toThrow(/Missing: PublisherName/);
        expect(LoadAgentIcons).not.toHaveBeenCalled();
    });

    it('puts the icons of the agent in an agent bot package', async () => {
        const bot = fakeBot('1.0.3');
        const provider = { GetEntityObject: vi.fn(async () => bot) } as unknown as IMetadataProvider;

        const result = await BuildMessagingBotAppPackage('B1', user, provider, { ValidDomains: [] });

        expect(LoadAgentIcons).toHaveBeenCalledWith(AGENT_ID, user, provider);
        expect(result.ColorIcon).toBe(agentIcons.Color);
        expect(result.OutlineIcon).toBe(agentIcons.Outline);
    });

    it('does not load agent icons for the main bot', async () => {
        const bot = fakeBot('1.0.3', null);
        const provider = { GetEntityObject: vi.fn(async () => bot) } as unknown as IMetadataProvider;

        const result = await BuildMessagingBotAppPackage('B1', user, provider, { ValidDomains: [] });

        expect(LoadAgentIcons).not.toHaveBeenCalled();
        expect(ReadPngSize(result.ColorIcon)).toEqual({ Width: 192, Height: 192 });
        expect(result.ColorIcon).not.toBe(agentIcons.Color);
    });
});
