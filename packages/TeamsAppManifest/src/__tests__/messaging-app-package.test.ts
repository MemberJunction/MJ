import { beforeEach, describe, expect, it, vi } from 'vitest';

const engines = vi.hoisted(() => ({
    publisher: null as Record<string, string> | null,
    agents: [] as Array<Record<string, string | null>>,
    appAgents: [] as Array<{ MessagingAppID: string; AgentID: string; IsDefault: boolean }>,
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
    MessagingAppEngine: {
        Instance: {
            Config: vi.fn(async () => undefined),
            get TeamsPublisherDetails() { return engines.publisher; },
            AgentsForApp: (appID: string) => engines.appAgents.filter((r) => r.MessagingAppID === appID),
        },
    },
}));

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { LoadAgentIcons } from '../agent-icons.js';
import { ReadPngSize } from '../app-package.js';
import { BuildMessagingAppPackage, BuildMessagingAppPackageContent, MAIN_APP_TEXTS, type MessagingAppPackageInput } from '../messaging-app-package.js';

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

function input(overrides: Partial<MessagingAppPackageInput> = {}): MessagingAppPackageInput {
    return {
        App: { ExternalAppID: APP_ID, RoutingMode: 'Assigned Agents', Configuration: { AppVersion: '1.0.3' } },
        SingleAgent: { Name: 'Sage', Description: 'Answers questions about your data. It can also build queries.' },
        MenuAgents: [],
        Publisher: PUBLISHER,
        ValidDomains: ['mj.example.org'],
        Overrides: {},
        DefaultIcons: DEFAULT_ICONS,
        AgentIcons: null,
        ...overrides,
    };
}

describe('BuildMessagingAppPackageContent', () => {
    it('builds a single-agent app from the agent name and description, with only the new command', () => {
        const content = BuildMessagingAppPackageContent(input());
        expect(content.Manifest.name).toEqual({ short: 'Sage', full: 'Sage' });
        expect(content.Manifest.description.short).toBe('Answers questions about your data.');
        expect(content.Manifest.description.full).toBe('Answers questions about your data. It can also build queries.');
        expect(content.Manifest.bots[0].commandLists.flatMap((list) => list.commands.map((c) => c.title))).toEqual(['new']);
        expect(content.Manifest.developer.name).toBe('Example Org');
        expect(content.Manifest.validDomains).toEqual(['mj.example.org']);
        expect(content.FileName).toBe('sage-1.0.4.zip');
    });

    it('uses Configuration texts and scopes, and the default color icon', () => {
        const content = BuildMessagingAppPackageContent(input({
            App: {
                ExternalAppID: APP_ID,
                RoutingMode: 'Assigned Agents',
                Configuration: { AppVersion: '1.0.0', ShortName: 'Sage AI', ShortDescription: 'Ask Sage.', Scopes: ['personal'] },
            },
        }));
        expect(content.Manifest.name.short).toBe('Sage AI');
        expect(content.Manifest.description.short).toBe('Ask Sage.');
        expect(content.Manifest.bots[0].scopes).toEqual(['personal']);
        expect(content.ColorIcon).toBe(DEFAULT_ICONS.Color);
        expect(ReadPngSize(content.OutlineIcon)).toEqual({ Width: 32, Height: 32 });
    });

    it('builds an All Agents app with default texts and one command per agent', () => {
        const content = BuildMessagingAppPackageContent(input({
            App: { ExternalAppID: APP_ID, RoutingMode: 'All Agents', Configuration: null },
            SingleAgent: null,
            MenuAgents: [{ Name: 'Sage', Description: null }],
        }));
        expect(content.Manifest.name.short).toBe(MAIN_APP_TEXTS.ShortName);
        expect(content.Manifest.bots[0].commandLists[0].commands.map((c) => c.title)).toEqual(['agents', 'new', 'sage']);
    });

    it('lets overrides win, including the version', () => {
        const content = BuildMessagingAppPackageContent(input({ Overrides: { AppVersion: '2.0.0', ShortName: 'Sage (dev)', DeveloperName: 'Other Org' } }));
        expect(content.Manifest.version).toBe('2.0.0');
        expect(content.Manifest.name.short).toBe('Sage (dev)');
        expect(content.Manifest.developer.name).toBe('Other Org');
    });

    it('cuts long agent names and descriptions to the Teams limits', () => {
        const content = BuildMessagingAppPackageContent(input({ SingleAgent: { Name: 'A very long agent name that does not fit', Description: null } }));
        expect(content.Manifest.name.short.length).toBeLessThanOrEqual(30);
        expect(content.Manifest.description.short.length).toBeLessThanOrEqual(80);
    });

    it('stops and names the missing publisher fields', () => {
        expect(() => BuildMessagingAppPackageContent(input({ Publisher: { ...PUBLISHER, PrivacyURL: '', TermsURL: '' } })))
            .toThrow(/PrivacyURL, TermsURL/);
        expect(() => BuildMessagingAppPackageContent(input({ Publisher: null }))).toThrow(/PublisherName, WebsiteURL, PrivacyURL, TermsURL/);
    });

    it('caps and deduplicates agent commands for an All Agents app with >34 agents or colliding names', () => {
        const manyAgents = [
            { Name: 'Sales Agent', Description: 'First.' },
            { Name: 'Sales-Agent', Description: 'Duplicate command title.' },
            { Name: 'new', Description: 'Reserved command title.' },
            ...Array.from({ length: 40 }, (_, i) => ({ Name: `Agent ${i + 1}`, Description: `Agent ${i + 1}.` })),
        ];
        const content = BuildMessagingAppPackageContent(input({
            App: { ExternalAppID: APP_ID, RoutingMode: 'All Agents', Configuration: null },
            SingleAgent: null,
            MenuAgents: manyAgents,
        }));
        const titles = content.Manifest.bots[0].commandLists.flatMap((l) => l.commands.map((c) => c.title));
        expect(titles.length).toBe(36);
        expect(new Set(titles).size).toBe(36);
        expect(titles.slice(0, 2)).toEqual(['agents', 'new']);
        expect(content.Warnings.length).toBeGreaterThan(0);
        const warningText = content.Warnings.join('\n');
        expect(warningText).toContain('Sales-Agent');
        expect(warningText).toContain('new');
        expect(warningText).toContain('Agent 34');
        expect(warningText).toContain('Agent 40');
    });
});

describe('BuildMessagingAppPackage', () => {
    const user = { ID: 'user-1' } as unknown as UserInfo;

    function fakeApp(appVersion: string, routingMode: 'All Agents' | 'Assigned Agents' = 'Assigned Agents') {
        return {
            ID: 'A1',
            ExternalAppID: APP_ID,
            RoutingMode: routingMode,
            ConfigurationObject: { AppVersion: appVersion } as Record<string, unknown>,
            Load: vi.fn(async () => true),
            Save: vi.fn(async () => true),
            LatestResult: { CompleteMessage: '' },
        };
    }

    beforeEach(() => {
        vi.mocked(LoadAgentIcons).mockClear();
        engines.publisher = PUBLISHER;
        engines.agents = [{ ID: AGENT_ID, Name: 'Sage', Description: 'Answers questions.', Status: 'Active' }];
        engines.appAgents = [{ MessagingAppID: 'A1', AgentID: AGENT_ID, IsDefault: true }];
    });

    it('saves the incremented version into ConfigurationObject.AppVersion', async () => {
        const app = fakeApp('1.0.3');
        const provider = { GetEntityObject: vi.fn(async () => app) } as unknown as IMetadataProvider;

        const result = await BuildMessagingAppPackage('A1', user, provider, { ValidDomains: [] });

        expect(result.Manifest.version).toBe('1.0.4');
        expect(app.ConfigurationObject.AppVersion).toBe('1.0.4');
        expect(app.Save).toHaveBeenCalled();
    });

    it('does not load agent icons for an All Agents app', async () => {
        const app = fakeApp('1.0.3', 'All Agents');
        const provider = { GetEntityObject: vi.fn(async () => app) } as unknown as IMetadataProvider;

        const result = await BuildMessagingAppPackage('A1', user, provider, { ValidDomains: [] });

        expect(LoadAgentIcons).not.toHaveBeenCalled();
        expect(ReadPngSize(result.ColorIcon)).toEqual({ Width: 192, Height: 192 });
        expect(result.ColorIcon).not.toBe(agentIcons.Color);
    });
});
