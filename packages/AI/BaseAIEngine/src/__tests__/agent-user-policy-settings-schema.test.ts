import { describe, expect, it } from 'vitest';
import { MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import type { AgentUserPolicySettingsSchema } from '@memberjunction/ai-core-plus';
import { AIEngineBase } from '../BaseAIEngine';

function makeAgent(fields: Record<string, unknown>): MJAIAgentEntityExtended {
    const obj = Object.create(MJAIAgentEntityExtended.prototype) as MJAIAgentEntityExtended;
    for (const [k, v] of Object.entries({
        ID: 'a0000000-0000-4000-8000-000000000001',
        Name: 'Test Agent',
        BaseAgentID: null,
        ParentID: null,
        Configuration: null,
        Status: 'Active',
        ...fields,
    })) {
        Object.defineProperty(obj, k, { value: v, writable: true, enumerable: true, configurable: true });
    }
    return obj;
}

function seedEngine(agents: MJAIAgentEntityExtended[]): AIEngineBase {
    const engine = Object.create(AIEngineBase.prototype) as AIEngineBase & Record<string, unknown>;
    engine['_agents'] = agents;
    engine['_agentInheritanceChainCache'] = new Map();
    engine['GetConfigData'] = <E>(prop: string): E[] => (engine[prop] as E[] | undefined) ?? [];
    return engine;
}

const BASE_SCHEMA: AgentUserPolicySettingsSchema = {
    version: 1,
    settings: [
        {
            key: 'briefingTone',
            label: 'Briefing Style',
            type: 'enum',
            defaultValue: 'ExecutiveBullets',
            group: 'Briefings',
            options: [
                { value: 'Concise', label: 'Concise' },
                { value: 'ExecutiveBullets', label: 'Executive Bullets' },
                { value: 'Detailed', label: 'Detailed' },
            ],
        },
        {
            key: 'quietHoursRespect',
            label: 'Respect Quiet Hours',
            type: 'boolean',
            defaultValue: true,
            group: 'Focus',
        },
    ],
    standardDefaults: {
        PhoneChannelMode: 'Disabled',
        RequireApprovalForFinancials: true,
    },
    hiddenStandardFields: ['PhoneChannelMode'],
};

describe('AIEngineBase.GetEffectiveAgentUserPolicySettingsSchema', () => {
    const ROOT_ID = '11111111-1111-4111-8111-111111111111';
    const ORG_ID = '22222222-2222-4222-8222-222222222222';
    const INSTANCE_ID = '33333333-3333-4333-8333-333333333333';

    it('returns the schema directly declared on a base agent', () => {
        const engine = seedEngine([
            makeAgent({
                ID: ROOT_ID,
                Name: 'Chief of Staff',
                Configuration: JSON.stringify({ UserPolicySettingsSchema: BASE_SCHEMA }),
            }),
        ]);

        const resolved = engine.GetEffectiveAgentUserPolicySettingsSchema(ROOT_ID);
        expect(resolved).not.toBeNull();
        expect(resolved!.settings.map((s) => s.key)).toEqual(['briefingTone', 'quietHoursRespect']);
        expect(resolved!.hiddenStandardFields).toEqual(['PhoneChannelMode']);
    });

    it('inherits base agent schema onto a derived instance via BaseAgentID (case-insensitive UUID)', () => {
        const engine = seedEngine([
            makeAgent({
                ID: ROOT_ID,
                Name: 'Chief of Staff',
                Configuration: JSON.stringify({ UserPolicySettingsSchema: BASE_SCHEMA }),
            }),
            makeAgent({
                ID: INSTANCE_ID,
                Name: 'Juan',
                BaseAgentID: ROOT_ID.toUpperCase(),
                Configuration: null,
            }),
        ]);

        const resolved = engine.GetEffectiveAgentUserPolicySettingsSchema(INSTANCE_ID.toUpperCase());
        expect(resolved).not.toBeNull();
        expect(resolved!.settings.map((s) => s.key)).toEqual(['briefingTone', 'quietHoursRespect']);
        expect(resolved!.standardDefaults?.PhoneChannelMode).toBe('Disabled');
    });

    it('merges org template schema overrides over root base agent schema', () => {
        const orgSchema: AgentUserPolicySettingsSchema = {
            version: 2,
            settings: [
                {
                    key: 'briefingTone',
                    label: 'Executive Style',
                    type: 'enum',
                    defaultValue: 'Concise',
                    group: 'Briefings',
                    options: [
                        { value: 'Concise', label: 'Concise' },
                        { value: 'Detailed', label: 'Detailed' },
                    ],
                },
                {
                    key: 'vipOnly',
                    label: 'VIP Only',
                    type: 'boolean',
                    defaultValue: false,
                    group: 'Focus',
                },
            ],
            standardDefaults: { RequireApprovalForExternalComms: true },
        };

        const engine = seedEngine([
            makeAgent({
                ID: ROOT_ID,
                Configuration: JSON.stringify({ UserPolicySettingsSchema: BASE_SCHEMA }),
            }),
            makeAgent({
                ID: ORG_ID,
                BaseAgentID: ROOT_ID,
                Configuration: JSON.stringify({ UserPolicySettingsSchema: orgSchema }),
            }),
            makeAgent({
                ID: INSTANCE_ID,
                BaseAgentID: ORG_ID,
                Configuration: null,
            }),
        ]);

        const resolved = engine.GetEffectiveAgentUserPolicySettingsSchema(INSTANCE_ID);
        expect(resolved).not.toBeNull();
        expect(resolved!.version).toBe(2);
        expect(resolved!.settings.map((s) => s.key)).toEqual(['briefingTone', 'quietHoursRespect', 'vipOnly']);
        expect(resolved!.settings[0].defaultValue).toBe('Concise');
        expect(resolved!.standardDefaults?.PhoneChannelMode).toBe('Disabled');
        expect(resolved!.standardDefaults?.RequireApprovalForExternalComms).toBe(true);
    });

    it('clears inherited schema when a child explicitly sets UserPolicySettingsSchema to null', () => {
        const engine = seedEngine([
            makeAgent({
                ID: ROOT_ID,
                Configuration: JSON.stringify({ UserPolicySettingsSchema: BASE_SCHEMA }),
            }),
            makeAgent({
                ID: INSTANCE_ID,
                BaseAgentID: ROOT_ID,
                Configuration: JSON.stringify({ UserPolicySettingsSchema: null }),
            }),
        ]);

        expect(engine.GetEffectiveAgentUserPolicySettingsSchema(INSTANCE_ID)).toBeNull();
    });

    it('falls back to ParentID chain cycle-safely when BaseAgentID is not set', () => {
        const engine = seedEngine([
            makeAgent({
                ID: ROOT_ID,
                ParentID: INSTANCE_ID, // intentional cycle to confirm termination
                Configuration: JSON.stringify({ UserPolicySettingsSchema: BASE_SCHEMA }),
            }),
            makeAgent({
                ID: INSTANCE_ID,
                ParentID: ROOT_ID,
                Configuration: null,
            }),
        ]);

        const resolved = engine.GetEffectiveAgentUserPolicySettingsSchema(INSTANCE_ID);
        expect(resolved).not.toBeNull();
        expect(resolved!.settings.map((s) => s.key)).toEqual(['briefingTone', 'quietHoursRespect']);
    });

    it('returns null for unknown or empty agent IDs', () => {
        const engine = seedEngine([]);
        expect(engine.GetEffectiveAgentUserPolicySettingsSchema('')).toBeNull();
        expect(engine.GetEffectiveAgentUserPolicySettingsSchema(null)).toBeNull();
        expect(engine.GetEffectiveAgentUserPolicySettingsSchema(ROOT_ID)).toBeNull();
    });
});
