import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BaseLLM } from '@memberjunction/ai';
import { MJGlobal } from '@memberjunction/global';
import { describe, expect, it } from 'vitest';
// Ensure all 4 harness drivers are loaded and registered in MJGlobal.ClassFactory
import '../index.js';

interface MetadataRecord {
    fields: Record<string, unknown>;
    primaryKey?: { ID?: string };
    sync?: Record<string, unknown>;
    relatedEntities?: Record<string, MetadataRecord[]>;
}

const UUID_PATTERN = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/;
const CURRENT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(CURRENT_DIR, '../../../../../..');

function readJsonMetadata(relativePath: string): MetadataRecord[] {
    const fullPath = resolve(REPO_ROOT, relativePath);
    return JSON.parse(readFileSync(fullPath, 'utf8')) as MetadataRecord[];
}

function readRawMetadata(relativePath: string): string {
    return readFileSync(resolve(REPO_ROOT, relativePath), 'utf8');
}

describe('CLI Harness Declarative Metadata Integrity', () => {
    const vendors = readJsonMetadata('metadata/ai-vendors/.cli-harness-vendors.json');
    const configs = readJsonMetadata('metadata/ai-configurations/.cli-harness-configurations.json');
    const models = readJsonMetadata('metadata/ai-models/.ai-models.json');

    it('defines all 4 CLI vendors with unique uppercase UUIDs, no CredentialTypeID, and no sync blocks', () => {
        const expectedNames = [
            'Antigravity CLI',
            'Claude Code CLI',
            'Codex CLI',
            'Grok Build CLI',
        ];
        expect(vendors.map((v) => v.fields['Name'])).toEqual(expectedNames);

        const ids = new Set<string>();
        for (const vendor of vendors) {
            const id = vendor.primaryKey?.ID;
            expect(id).toBeDefined();
            expect(id).toMatch(UUID_PATTERN);
            expect(ids.has(id!)).toBe(false);
            ids.add(id!);
            expect(vendor.fields['CredentialTypeID']).toBeUndefined();
            expect(vendor.sync).toBeUndefined();
        }
    });

    it('links all 6 approved target models to CLI vendors with Priority 0 and registered DriverClass names', () => {
        const expectedLinks: Array<{
            ModelName: string;
            VendorLookup: string;
            DriverClass: string;
            APIName: string;
        }> = [
            {
                ModelName: 'Gemini 4 Neon',
                VendorLookup: '@lookup:MJ: AI Vendors.Name=Antigravity CLI',
                DriverClass: 'AntigravityHarnessLLM',
                APIName: 'gemini-4-neon-high',
            },
            {
                ModelName: 'Gemini 4 Carbon',
                VendorLookup: '@lookup:MJ: AI Vendors.Name=Antigravity CLI',
                DriverClass: 'AntigravityHarnessLLM',
                APIName: 'gemini-4-carbon-high',
            },
            {
                ModelName: 'Gemini 4 Hydrogen',
                VendorLookup: '@lookup:MJ: AI Vendors.Name=Antigravity CLI',
                DriverClass: 'AntigravityHarnessLLM',
                APIName: 'gemini-4-hydrogen-high',
            },
            {
                ModelName: 'Claude Opus 5.5',
                VendorLookup: '@lookup:MJ: AI Vendors.Name=Antigravity CLI',
                DriverClass: 'AntigravityHarnessLLM',
                APIName: 'claude-opus-5-5-high',
            },
            {
                ModelName: 'Claude Opus 5.5',
                VendorLookup: '@lookup:MJ: AI Vendors.Name=Claude Code CLI',
                DriverClass: 'ClaudeCodeHarnessLLM',
                APIName: 'claude-opus-5-5',
            },
            {
                ModelName: 'GPT-6.3 Astra',
                VendorLookup: '@lookup:MJ: AI Vendors.Name=Codex CLI',
                DriverClass: 'CodexHarnessLLM',
                APIName: 'gpt-6.3-astra',
            },
            {
                ModelName: 'Grok 4.7',
                VendorLookup: '@lookup:MJ: AI Vendors.Name=Grok Build CLI',
                DriverClass: 'GrokHarnessLLM',
                APIName: 'grok-4.7',
            },
        ];

        const seenIds = new Set<string>();
        for (const expected of expectedLinks) {
            const model = models.find((m) => m.fields['Name'] === expected.ModelName);
            expect(model, `Model '${expected.ModelName}' should exist`).toBeDefined();

            const vendorLinks = model!.relatedEntities?.['MJ: AI Model Vendors'] ?? [];
            const link = vendorLinks.find((v) => v.fields['VendorID'] === expected.VendorLookup);
            expect(
                link,
                `Model '${expected.ModelName}' should have CLI vendor link '${expected.VendorLookup}'`
            ).toBeDefined();

            expect(link!.fields['Priority']).toBe(0);
            expect(link!.fields['Status']).toBe('Active');
            expect(link!.fields['DriverClass']).toBe(expected.DriverClass);
            expect(link!.fields['APIName']).toBe(expected.APIName);
            expect(link!.fields['SupportsEffortLevel']).toBe(true);
            expect(link!.fields['SupportsStreaming']).toBe(true);
            expect(link!.fields['SupportedResponseFormats']).toBe('Any, JSON');
            expect(link!.fields['TypeID']).toBe(
                '@lookup:MJ: AI Vendor Type Definitions.Name=Inference Provider'
            );
            expect(link!.sync).toBeUndefined();

            const id = link!.primaryKey?.ID;
            expect(id).toBeDefined();
            expect(id).toMatch(UUID_PATTERN);
            expect(seenIds.has(id!)).toBe(false);
            seenIds.add(id!);

            // Verify the DriverClass actually resolves via MJGlobal ClassFactory
            const driverInstance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseLLM>(
                BaseLLM,
                expected.DriverClass,
                ''
            );
            expect(driverInstance).toBeDefined();
        }
    });

    it('defines Local Dev (CLI Subscriptions) as Inactive, non-default, with valid vendor preference params', () => {
        const localDev = configs.find((c) => c.fields['Name'] === 'Local Dev (CLI Subscriptions)');
        expect(localDev).toBeDefined();
        expect(localDev!.fields['IsDefault']).toBe(false);
        expect(localDev!.fields['Status']).toBe('Inactive');
        expect(localDev!.sync).toBeUndefined();
        expect(localDev!.primaryKey?.ID).toMatch(UUID_PATTERN);

        const params = localDev!.relatedEntities?.['MJ: AI Configuration Params'] ?? [];
        expect(params).toHaveLength(3);

        const byName = new Map(params.map((p) => [String(p.fields['Name']), p]));
        const orderParam = byName.get('VendorPreferenceOrder');
        const modeParam = byName.get('VendorPreferenceMode');
        const overrideParam = byName.get('OverridePinnedVendors');

        expect(orderParam).toBeDefined();
        expect(orderParam!.fields['Type']).toBe('object');
        expect(orderParam!.sync).toBeUndefined();
        expect(orderParam!.primaryKey?.ID).toMatch(UUID_PATTERN);
        const parsedOrder = JSON.parse(String(orderParam!.fields['Value'])) as string[];
        expect(parsedOrder).toEqual([
            'Antigravity CLI',
            'Claude Code CLI',
            'Codex CLI',
            'Grok Build CLI',
            'Google',
            'Vertex AI',
            'Anthropic',
            'OpenAI',
            'x.ai',
        ]);

        expect(modeParam?.fields['Type']).toBe('string');
        expect(modeParam?.fields['Value']).toBe('Prefer');
        expect(modeParam?.sync).toBeUndefined();
        expect(modeParam?.primaryKey?.ID).toMatch(UUID_PATTERN);

        expect(overrideParam?.fields['Type']).toBe('boolean');
        expect(overrideParam?.fields['Value']).toBe('true');
        expect(overrideParam?.sync).toBeUndefined();
        expect(overrideParam?.primaryKey?.ID).toMatch(UUID_PATTERN);
    });

    it('enforces the permanent model ban: zero Sonnet 5.5 / sonnet references in any CLI metadata or CLI model-vendor links', () => {
        const bannedPattern = /sonnet/i;

        expect(readRawMetadata('metadata/ai-vendors/.cli-harness-vendors.json')).not.toMatch(bannedPattern);
        expect(readRawMetadata('metadata/ai-configurations/.cli-harness-configurations.json')).not.toMatch(bannedPattern);

        const cliDriverClasses = new Set([
            'AntigravityHarnessLLM',
            'ClaudeCodeHarnessLLM',
            'CodexHarnessLLM',
            'GrokHarnessLLM',
        ]);

        for (const model of models) {
            const modelName = String(model.fields['Name'] ?? '');
            const vendorLinks = model.relatedEntities?.['MJ: AI Model Vendors'] ?? [];
            for (const link of vendorLinks) {
                const driverClass = String(link.fields['DriverClass'] ?? '');
                if (cliDriverClasses.has(driverClass)) {
                    expect(modelName).not.toMatch(bannedPattern);
                    expect(JSON.stringify(link)).not.toMatch(bannedPattern);
                }
            }
        }
    });
});
