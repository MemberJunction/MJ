import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { BaseLLM } from '@memberjunction/ai';
import { MJGlobal } from '@memberjunction/global';
import '../index.js';

interface MetadataRecord {
    fields: Record<string, unknown>;
    primaryKey?: { ID?: string };
    sync?: Record<string, unknown>;
    relatedEntities?: Record<string, MetadataRecord[]>;
}

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(CURRENT_DIR, '../../../../../..');
const UUID_PATTERN = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/;
const HARDCODED_EFFORT_SUFFIX_PATTERN = /-(none|low|medium|high|xhigh)$/i;

function readJsonMetadata(relativePath: string): MetadataRecord[] {
    const raw = fs.readFileSync(path.join(REPO_ROOT, relativePath), 'utf8');
    return JSON.parse(raw) as MetadataRecord[];
}

function expectOptionalSyncShape(record: MetadataRecord | undefined): void {
    if (record?.sync !== undefined) {
        expect(typeof record.sync['lastModified']).toBe('string');
        expect(typeof record.sync['checksum']).toBe('string');
    }
}

describe('CLI Harnesses declarative metadata integrity', () => {
    const vendors = readJsonMetadata('metadata/ai-vendors/.cli-harness-vendors.json');
    const configs = readJsonMetadata('metadata/ai-configurations/.cli-harness-configurations.json');
    const models = readJsonMetadata('metadata/ai-models/.ai-models.json');

    it('registers all 4 CLI AI vendors with unique uppercase UUIDs and valid sync blocks', () => {
        const expectedNames = ['Antigravity CLI', 'Claude Code CLI', 'Codex CLI', 'Grok Build CLI'];
        const actualNames = vendors.map((v) => String(v.fields['Name']));
        expect(actualNames).toEqual(expectedNames);

        const seenIds = new Set<string>();
        for (const vendor of vendors) {
            const id = vendor.primaryKey?.ID;
            expect(id).toBeDefined();
            expect(id).toMatch(UUID_PATTERN);
            expect(seenIds.has(id!)).toBe(false);
            seenIds.add(id!);
            expectOptionalSyncShape(vendor);
            expect(vendor.fields['CredentialTypeID']).toBeUndefined();
        }
    });

    it('links all expected active CLI model-vendor rows with Priority 0, effort-agnostic APIName, valid DriverClass, and valid sync blocks', () => {
        const expectedLinks: Array<{
            ModelName: string;
            VendorLookup: string;
            DriverClass: string;
            APIName: string;
        }> = [
            { ModelName: 'Gemini Helium', VendorLookup: '@lookup:MJ: AI Vendors.Name=Antigravity CLI', DriverClass: 'AntigravityHarnessLLM', APIName: 'gemini-helium' },
            { ModelName: 'Gemini 4 Neon', VendorLookup: '@lookup:MJ: AI Vendors.Name=Antigravity CLI', DriverClass: 'AntigravityHarnessLLM', APIName: 'gemini-4-neon' },
            { ModelName: 'Gemini 4 Carbon', VendorLookup: '@lookup:MJ: AI Vendors.Name=Antigravity CLI', DriverClass: 'AntigravityHarnessLLM', APIName: 'gemini-4-carbon' },
            { ModelName: 'Gemini 4 Hydrogen', VendorLookup: '@lookup:MJ: AI Vendors.Name=Antigravity CLI', DriverClass: 'AntigravityHarnessLLM', APIName: 'gemini-4-hydrogen' },
            { ModelName: 'Claude Opus 5.5', VendorLookup: '@lookup:MJ: AI Vendors.Name=Antigravity CLI', DriverClass: 'AntigravityHarnessLLM', APIName: 'claude-opus-5-5' },
            { ModelName: 'Claude Sonnet 5.5', VendorLookup: '@lookup:MJ: AI Vendors.Name=Antigravity CLI', DriverClass: 'AntigravityHarnessLLM', APIName: 'claude-sonnet-5-5' },
            { ModelName: 'Claude Opus 5.6', VendorLookup: '@lookup:MJ: AI Vendors.Name=Claude Code CLI', DriverClass: 'ClaudeCodeHarnessLLM', APIName: 'claude-opus-5-6' },
            { ModelName: 'Claude Sonnet 5.6', VendorLookup: '@lookup:MJ: AI Vendors.Name=Claude Code CLI', DriverClass: 'ClaudeCodeHarnessLLM', APIName: 'claude-sonnet-5-6' },
            { ModelName: 'Claude Opus 5.5', VendorLookup: '@lookup:MJ: AI Vendors.Name=Claude Code CLI', DriverClass: 'ClaudeCodeHarnessLLM', APIName: 'claude-opus-5-5' },
            { ModelName: 'Claude Sonnet 5.5', VendorLookup: '@lookup:MJ: AI Vendors.Name=Claude Code CLI', DriverClass: 'ClaudeCodeHarnessLLM', APIName: 'claude-sonnet-5-5' },
            { ModelName: 'Claude Haiku 5.5', VendorLookup: '@lookup:MJ: AI Vendors.Name=Claude Code CLI', DriverClass: 'ClaudeCodeHarnessLLM', APIName: 'claude-haiku-5-5' },
            { ModelName: 'Claude Opus 5', VendorLookup: '@lookup:MJ: AI Vendors.Name=Claude Code CLI', DriverClass: 'ClaudeCodeHarnessLLM', APIName: 'claude-opus-5' },
            { ModelName: 'Claude Sonnet 5', VendorLookup: '@lookup:MJ: AI Vendors.Name=Claude Code CLI', DriverClass: 'ClaudeCodeHarnessLLM', APIName: 'claude-sonnet-5' },
            { ModelName: 'Claude Opus 4.8', VendorLookup: '@lookup:MJ: AI Vendors.Name=Claude Code CLI', DriverClass: 'ClaudeCodeHarnessLLM', APIName: 'claude-opus-4-8' },
            { ModelName: 'Claude Opus 4.7', VendorLookup: '@lookup:MJ: AI Vendors.Name=Claude Code CLI', DriverClass: 'ClaudeCodeHarnessLLM', APIName: 'claude-opus-4-7' },
            { ModelName: 'Claude Opus 4.6', VendorLookup: '@lookup:MJ: AI Vendors.Name=Claude Code CLI', DriverClass: 'ClaudeCodeHarnessLLM', APIName: 'claude-opus-4-6' },
            { ModelName: 'Claude Sonnet 4.6', VendorLookup: '@lookup:MJ: AI Vendors.Name=Claude Code CLI', DriverClass: 'ClaudeCodeHarnessLLM', APIName: 'claude-sonnet-4-6' },
            { ModelName: 'Claude Haiku 4.5', VendorLookup: '@lookup:MJ: AI Vendors.Name=Claude Code CLI', DriverClass: 'ClaudeCodeHarnessLLM', APIName: 'claude-haiku-4-5-20251001' },
            { ModelName: 'GPT-6.3 Astra', VendorLookup: '@lookup:MJ: AI Vendors.Name=Codex CLI', DriverClass: 'CodexHarnessLLM', APIName: 'gpt-6.3-astra' },
            { ModelName: 'GPT-6.2 Astra', VendorLookup: '@lookup:MJ: AI Vendors.Name=Codex CLI', DriverClass: 'CodexHarnessLLM', APIName: 'gpt-6.2-astra' },
            { ModelName: 'GPT-6.2 Sol', VendorLookup: '@lookup:MJ: AI Vendors.Name=Codex CLI', DriverClass: 'CodexHarnessLLM', APIName: 'gpt-6.2-sol' },
            { ModelName: 'GPT-6.1 Sol', VendorLookup: '@lookup:MJ: AI Vendors.Name=Codex CLI', DriverClass: 'CodexHarnessLLM', APIName: 'gpt-6.1-sol' },
            { ModelName: 'GPT-6.1 Terra', VendorLookup: '@lookup:MJ: AI Vendors.Name=Codex CLI', DriverClass: 'CodexHarnessLLM', APIName: 'gpt-6.1-terra' },
            { ModelName: 'GPT-6 Astra', VendorLookup: '@lookup:MJ: AI Vendors.Name=Codex CLI', DriverClass: 'CodexHarnessLLM', APIName: 'gpt-6-astra' },
            { ModelName: 'GPT-6 Sol', VendorLookup: '@lookup:MJ: AI Vendors.Name=Codex CLI', DriverClass: 'CodexHarnessLLM', APIName: 'gpt-6-sol' },
            { ModelName: 'GPT-6 Luna', VendorLookup: '@lookup:MJ: AI Vendors.Name=Codex CLI', DriverClass: 'CodexHarnessLLM', APIName: 'gpt-6-luna' },
            { ModelName: 'GPT 5.6', VendorLookup: '@lookup:MJ: AI Vendors.Name=Codex CLI', DriverClass: 'CodexHarnessLLM', APIName: 'gpt-5.6' },
            { ModelName: 'GPT 5.6-terra', VendorLookup: '@lookup:MJ: AI Vendors.Name=Codex CLI', DriverClass: 'CodexHarnessLLM', APIName: 'gpt-5.6-terra' },
            { ModelName: 'GPT 5.6-luna', VendorLookup: '@lookup:MJ: AI Vendors.Name=Codex CLI', DriverClass: 'CodexHarnessLLM', APIName: 'gpt-5.6-luna' },
            { ModelName: 'GPT 5.5', VendorLookup: '@lookup:MJ: AI Vendors.Name=Codex CLI', DriverClass: 'CodexHarnessLLM', APIName: 'gpt-5.5' },
            { ModelName: 'GPT 5.5 Pro', VendorLookup: '@lookup:MJ: AI Vendors.Name=Codex CLI', DriverClass: 'CodexHarnessLLM', APIName: 'gpt-5.5-pro' },
            { ModelName: 'GPT 5.4', VendorLookup: '@lookup:MJ: AI Vendors.Name=Codex CLI', DriverClass: 'CodexHarnessLLM', APIName: 'gpt-5.4' },
            { ModelName: 'GPT 5.4-mini', VendorLookup: '@lookup:MJ: AI Vendors.Name=Codex CLI', DriverClass: 'CodexHarnessLLM', APIName: 'gpt-5.4-mini' },
            { ModelName: 'GPT 5.4-nano', VendorLookup: '@lookup:MJ: AI Vendors.Name=Codex CLI', DriverClass: 'CodexHarnessLLM', APIName: 'gpt-5.4-nano' },
            { ModelName: 'GPT 5.2-codex', VendorLookup: '@lookup:MJ: AI Vendors.Name=Codex CLI', DriverClass: 'CodexHarnessLLM', APIName: 'gpt-5.2-codex' },
            { ModelName: 'GPT 5.2', VendorLookup: '@lookup:MJ: AI Vendors.Name=Codex CLI', DriverClass: 'CodexHarnessLLM', APIName: 'gpt-5.2' },
            { ModelName: 'GPT 5.1-codex-max', VendorLookup: '@lookup:MJ: AI Vendors.Name=Codex CLI', DriverClass: 'CodexHarnessLLM', APIName: 'gpt-5.1-codex-max' },
            { ModelName: 'GPT 5.1-codex-mini', VendorLookup: '@lookup:MJ: AI Vendors.Name=Codex CLI', DriverClass: 'CodexHarnessLLM', APIName: 'gpt-5.1-codex-mini' },
            { ModelName: 'GPT 5', VendorLookup: '@lookup:MJ: AI Vendors.Name=Codex CLI', DriverClass: 'CodexHarnessLLM', APIName: 'gpt-5' },
            { ModelName: 'GPT 5-mini', VendorLookup: '@lookup:MJ: AI Vendors.Name=Codex CLI', DriverClass: 'CodexHarnessLLM', APIName: 'gpt-5-mini' },
            { ModelName: 'GPT 5-nano', VendorLookup: '@lookup:MJ: AI Vendors.Name=Codex CLI', DriverClass: 'CodexHarnessLLM', APIName: 'gpt-5-nano' },
            { ModelName: 'Grok 4.7', VendorLookup: '@lookup:MJ: AI Vendors.Name=Grok Build CLI', DriverClass: 'GrokHarnessLLM', APIName: 'grok-4.7' },
            { ModelName: 'Grok 4.6', VendorLookup: '@lookup:MJ: AI Vendors.Name=Grok Build CLI', DriverClass: 'GrokHarnessLLM', APIName: 'grok-4.6' },
            { ModelName: 'Grok 4.5', VendorLookup: '@lookup:MJ: AI Vendors.Name=Grok Build CLI', DriverClass: 'GrokHarnessLLM', APIName: 'grok-4.5' },
            { ModelName: 'Grok 4.3', VendorLookup: '@lookup:MJ: AI Vendors.Name=Grok Build CLI', DriverClass: 'GrokHarnessLLM', APIName: 'grok-4.3' },
            { ModelName: 'Grok 4.20', VendorLookup: '@lookup:MJ: AI Vendors.Name=Grok Build CLI', DriverClass: 'GrokHarnessLLM', APIName: 'grok-4.20-0309-reasoning' },
            { ModelName: 'Grok Build 0.1', VendorLookup: '@lookup:MJ: AI Vendors.Name=Grok Build CLI', DriverClass: 'GrokHarnessLLM', APIName: 'grok-build-0.1' }
        ];

        const seenIds = new Set<string>();
        const verifiedDrivers = new Set<string>();

        for (const expected of expectedLinks) {
            const modelRecord = models.find(
                (m) => m.fields['Name'] === expected.ModelName && m.fields['IsActive'] === true
            );
            expect(modelRecord, `Active model ${expected.ModelName} not found`).toBeDefined();

            const vendorLinks = modelRecord!.relatedEntities?.['MJ: AI Model Vendors'] ?? [];
            const link = vendorLinks.find((v) => v.fields['VendorID'] === expected.VendorLookup);
            expect(link, `Missing ${expected.VendorLookup} link on ${expected.ModelName}`).toBeDefined();

            expect(link!.fields['Priority']).toBe(0);
            expect(link!.fields['Status']).toBe('Active');
            expect(link!.fields['DriverClass']).toBe(expected.DriverClass);
            expect(link!.fields['APIName']).toBe(expected.APIName);
            expect(String(link!.fields['APIName'])).not.toMatch(HARDCODED_EFFORT_SUFFIX_PATTERN);
            expect(link!.fields['SupportsStreaming']).toBe(true);
            expect(link!.fields['SupportedResponseFormats']).toBe('Any, JSON');
            expect(link!.fields['TypeID']).toBe(
                '@lookup:MJ: AI Vendor Type Definitions.Name=Inference Provider'
            );
            expectOptionalSyncShape(link);

            const id = link!.primaryKey?.ID;
            expect(id).toBeDefined();
            expect(id).toMatch(UUID_PATTERN);
            expect(seenIds.has(id!)).toBe(false);
            seenIds.add(id!);

            if (!verifiedDrivers.has(expected.DriverClass)) {
                const driverInstance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseLLM>(
                    BaseLLM,
                    expected.DriverClass,
                    ''
                );
                expect(driverInstance).toBeDefined();
                verifiedDrivers.add(expected.DriverClass);
            }
        }
    });

    it('defines Local Dev (CLI Subscriptions) as Inactive, non-default, with native JSON array for VendorPreferenceOrder', () => {
        const localDev = configs.find((c) => c.fields['Name'] === 'Local Dev (CLI Subscriptions)');
        expect(localDev).toBeDefined();
        expect(localDev!.fields['IsDefault']).toBe(false);
        expect(localDev!.fields['Status']).toBe('Inactive');
        expectOptionalSyncShape(localDev);
        expect(localDev!.primaryKey?.ID).toMatch(UUID_PATTERN);

        const params = localDev!.relatedEntities?.['MJ: AI Configuration Params'] ?? [];
        expect(params).toHaveLength(3);

        const byName = new Map(params.map((p) => [String(p.fields['Name']), p]));
        const orderParam = byName.get('VendorPreferenceOrder');
        const modeParam = byName.get('VendorPreferenceMode');
        const overrideParam = byName.get('OverridePinnedVendors');

        expect(orderParam).toBeDefined();
        expect(orderParam!.fields['Type']).toBe('object');
        expectOptionalSyncShape(orderParam);
        expect(orderParam!.primaryKey?.ID).toMatch(UUID_PATTERN);
        // Native JSON array (never an escaped JSON string) — mj sync stringifies JSON objects/arrays automatically
        expect(Array.isArray(orderParam!.fields['Value'])).toBe(true);
        const parsedOrder = orderParam!.fields['Value'] as string[];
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
        expectOptionalSyncShape(modeParam);
        expect(modeParam?.primaryKey?.ID).toMatch(UUID_PATTERN);

        expect(overrideParam?.fields['Type']).toBe('boolean');
        expect(overrideParam?.fields['Value']).toBe('true');
        expectOptionalSyncShape(overrideParam);
        expect(overrideParam?.primaryKey?.ID).toMatch(UUID_PATTERN);
    });

    it('ensures no CLI model-vendor link hardcodes an effort suffix into APIName', () => {
        const cliDriverClasses = new Set([
            'AntigravityHarnessLLM',
            'ClaudeCodeHarnessLLM',
            'CodexHarnessLLM',
            'GrokHarnessLLM',
        ]);
        let cliLinkCount = 0;

        for (const model of models) {
            const vendorLinks = model.relatedEntities?.['MJ: AI Model Vendors'] ?? [];
            for (const link of vendorLinks) {
                const driverClass = String(link.fields['DriverClass'] ?? '');
                if (cliDriverClasses.has(driverClass)) {
                    cliLinkCount++;
                    const apiName = String(link.fields['APIName'] ?? '');
                    expect(apiName, `CLI link on ${String(model.fields['Name'])} must use effort-agnostic APIName`).not.toMatch(
                        HARDCODED_EFFORT_SUFFIX_PATTERN
                    );
                }
            }
        }

        expect(cliLinkCount).toBeGreaterThanOrEqual(47);
    });
});
