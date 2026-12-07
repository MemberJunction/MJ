import { describe, expect, it } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import type { MJAIAgentUserPolicyEntity } from '@memberjunction/core-entities';
import {
    AgentUserPolicyEngine,
    ApplyDefaultAgentUserPolicyValues,
    BuildUpdatedAgentUserPolicySettingsBag,
    FormatAgentUserPolicySettingsForPrompt,
    GroupAgentUserPolicySettings,
    HasAgentUserPolicySettingsSchemaContent,
    IsAgentUserPolicySettingCustomized,
    IsValidAgentUserPolicySettingKey,
    MergeAgentUserPolicySettingsSchemas,
    ParseAgentUserPolicySettingsBag,
    ParseAgentUserPolicySettingsSchema,
    ResolveAgentUserPolicySettingsSchemaFromChain,
    ResolveEffectiveAgentUserPolicySettings,
    ValidateAgentConfigurationJson,
    ValidateAgentUserPolicySettingsSchema,
    ValidateAgentUserPolicySettingsUpdate,
    type AgentUserPolicySettingsSchema,
} from '../index';

const SAMPLE_SCHEMA: AgentUserPolicySettingsSchema = {
    version: 1,
    settings: [
        {
            key: 'briefingTone',
            label: 'Briefing Style',
            description: 'Format for executive recaps',
            type: 'enum',
            defaultValue: 'ExecutiveBullets',
            group: 'Briefings & Communication',
            order: 2,
            options: [
                { value: 'Concise', label: 'Concise' },
                { value: 'ExecutiveBullets', label: 'Executive Bullets' },
                { value: 'Detailed', label: 'Detailed' },
            ],
        },
        {
            key: 'dailyBriefingMaxItems',
            label: 'Max Briefing Highlights',
            type: 'number',
            defaultValue: 5,
            min: 1,
            max: 15,
            step: 1,
            group: 'Briefings & Communication',
            order: 1,
        },
        {
            key: 'quietHoursRespect',
            label: 'Respect Quiet Hours',
            type: 'boolean',
            defaultValue: true,
            group: 'Focus & Escalation',
            order: 1,
        },
        {
            key: 'escalationNote',
            label: 'Escalation Note',
            type: 'string',
            defaultValue: '',
            placeholder: 'e.g., Board members',
            maxLength: 50,
            group: 'Focus & Escalation',
            order: 2,
        },
    ],
    standardDefaults: {
        RequireApprovalForFinancials: true,
        PhoneChannelMode: 'Disabled',
        AutoApproveAmountThreshold: 100,
    },
    hiddenStandardFields: ['PhoneChannelMode', 'AutoApproveAmountThreshold'],
};

describe('AgentUserPolicySettingsSchema', () => {
    describe('IsValidAgentUserPolicySettingKey', () => {
        it('accepts valid identifiers and rejects invalid or prototype keys', () => {
            expect(IsValidAgentUserPolicySettingKey('briefingTone')).toBe(true);
            expect(IsValidAgentUserPolicySettingKey('a_b-c.1')).toBe(true);
            expect(IsValidAgentUserPolicySettingKey('a'.repeat(64))).toBe(true);

            expect(IsValidAgentUserPolicySettingKey('')).toBe(false);
            expect(IsValidAgentUserPolicySettingKey('1startsWithDigit')).toBe(false);
            expect(IsValidAgentUserPolicySettingKey('has space')).toBe(false);
            expect(IsValidAgentUserPolicySettingKey('a'.repeat(65))).toBe(false);
            expect(IsValidAgentUserPolicySettingKey('__proto__')).toBe(false);
            expect(IsValidAgentUserPolicySettingKey('constructor')).toBe(false);
            expect(IsValidAgentUserPolicySettingKey('prototype')).toBe(false);
        });
    });

    describe('ParseAgentUserPolicySettingsSchema', () => {
        it('parses valid schema from AIAgent.Configuration JSON string', () => {
            const raw = JSON.stringify({
                execution: { supportsPlanMode: true },
                UserPolicySettingsSchema: SAMPLE_SCHEMA,
            });
            const parsed = ParseAgentUserPolicySettingsSchema(raw);
            expect(parsed.version).toBe(1);
            expect(parsed.settings).toHaveLength(4);
            expect(parsed.standardDefaults?.AutoApproveAmountThreshold).toBe(100);
            expect(parsed.hiddenStandardFields).toEqual(['PhoneChannelMode', 'AutoApproveAmountThreshold']);
        });

        it('fails safely to empty schema on null, malformed JSON, or non-object payloads', () => {
            expect(ParseAgentUserPolicySettingsSchema(null)).toEqual({ settings: [] });
            expect(ParseAgentUserPolicySettingsSchema(undefined)).toEqual({ settings: [] });
            expect(ParseAgentUserPolicySettingsSchema('{not valid json')).toEqual({ settings: [] });
            expect(ParseAgentUserPolicySettingsSchema('["array"]')).toEqual({ settings: [] });
            expect(ParseAgentUserPolicySettingsSchema(JSON.stringify({ UserPolicySettingsSchema: null }))).toEqual({
                settings: [],
            });
        });

        it('skips invalid/duplicate setting definitions while preserving valid ones', () => {
            const parsed = ParseAgentUserPolicySettingsSchema(
                JSON.stringify({
                    UserPolicySettingsSchema: {
                        settings: [
                            { key: '123bad', label: 'Bad', type: 'boolean' },
                            { key: 'missingOptions', label: 'Bad Enum', type: 'enum', options: [] },
                            { key: 'validFlag', label: 'Valid Flag', type: 'boolean', defaultValue: true },
                            { key: 'validFlag', label: 'Duplicate Ignored', type: 'boolean', defaultValue: false },
                        ],
                    },
                })
            );
            expect(parsed.settings).toHaveLength(1);
            expect(parsed.settings[0].key).toBe('validFlag');
            expect(parsed.settings[0].defaultValue).toBe(true);
        });
    });

    describe('ResolveAgentUserPolicySettingsSchemaFromChain & Merge', () => {
        it('inherits base agent schema on derived instance with no own Configuration', () => {
            const root = { Configuration: JSON.stringify({ UserPolicySettingsSchema: SAMPLE_SCHEMA }) };
            const leaf = { Configuration: null };
            const resolved = ResolveAgentUserPolicySettingsSchemaFromChain([root, leaf]);
            expect(resolved).not.toBeNull();
            expect(resolved!.settings.map((s) => s.key)).toEqual([
                'briefingTone',
                'dailyBriefingMaxItems',
                'quietHoursRespect',
                'escalationNote',
            ]);
            expect(resolved!.hiddenStandardFields).toEqual(['PhoneChannelMode', 'AutoApproveAmountThreshold']);
        });

        it('merges org template overrides over root schema without mutating inputs', () => {
            const orgOverride: AgentUserPolicySettingsSchema = {
                version: 2,
                settings: [
                    {
                        key: 'briefingTone',
                        label: 'Briefing Style (Org)',
                        type: 'enum',
                        defaultValue: 'Concise',
                        group: 'Briefings & Communication',
                        options: [
                            { value: 'Concise', label: 'Concise' },
                            { value: 'Detailed', label: 'Detailed' },
                        ],
                    },
                    {
                        key: 'complianceBanner',
                        label: 'Append Compliance Footer',
                        type: 'boolean',
                        defaultValue: true,
                        group: 'Compliance',
                    },
                ],
                standardDefaults: { RequireApprovalForExternalComms: true },
                hiddenStandardFields: [],
            };
            const merged = MergeAgentUserPolicySettingsSchemas(SAMPLE_SCHEMA, orgOverride);
            expect(merged.version).toBe(2);
            expect(merged.settings).toHaveLength(5);
            expect(merged.settings[0].label).toBe('Briefing Style (Org)');
            expect(merged.settings[0].defaultValue).toBe('Concise');
            expect(merged.settings[4].key).toBe('complianceBanner');
            expect(merged.standardDefaults?.PhoneChannelMode).toBe('Disabled');
            expect(merged.standardDefaults?.RequireApprovalForExternalComms).toBe(true);
            expect(merged.hiddenStandardFields).toEqual([]);
            // Inputs untouched
            expect(SAMPLE_SCHEMA.settings).toHaveLength(4);
            expect(SAMPLE_SCHEMA.settings[0].defaultValue).toBe('ExecutiveBullets');
        });

        it('allows explicit null to clear inherited schema', () => {
            const root = { Configuration: JSON.stringify({ UserPolicySettingsSchema: SAMPLE_SCHEMA }) };
            const cleared = { Configuration: JSON.stringify({ UserPolicySettingsSchema: null }) };
            expect(ResolveAgentUserPolicySettingsSchemaFromChain([root, cleared])).toBeNull();
            expect(HasAgentUserPolicySettingsSchemaContent({ settings: [] })).toBe(false);
        });
    });

    describe('ResolveEffectiveAgentUserPolicySettings', () => {
        it('merges schema defaults with persisted overrides and falls back safely on invalid values', () => {
            const effective = ResolveEffectiveAgentUserPolicySettings(SAMPLE_SCHEMA, {
                UserPolicySettings: {
                    briefingTone: 'Detailed',
                    dailyBriefingMaxItems: 999, // exceeds max 15 -> falls back to default 5
                    quietHoursRespect: false,
                    unknownKey: 'should-be-stripped',
                },
            });
            expect(effective).toEqual({
                briefingTone: 'Detailed',
                dailyBriefingMaxItems: 5,
                quietHoursRespect: false,
                escalationNote: '',
            });
        });

        it('preserves extra keys when Strict is false and strips prototype keys', () => {
            const rawJson = '{"UserPolicySettings":{"briefingTone":"Concise","extraKey":"ok","__proto__":"evil"}}';
            const effective = ResolveEffectiveAgentUserPolicySettings(SAMPLE_SCHEMA, rawJson, { Strict: false });
            expect(effective.briefingTone).toBe('Concise');
            expect(effective.extraKey).toBe('ok');
            expect(Object.prototype.hasOwnProperty.call(effective, '__proto__')).toBe(false);
        });
    });

    describe('ValidateAgentUserPolicySettingsUpdate', () => {
        it('accepts valid values and coerces numeric strings', () => {
            const result = ValidateAgentUserPolicySettingsUpdate(SAMPLE_SCHEMA, {
                briefingTone: 'Concise',
                dailyBriefingMaxItems: '10',
                quietHoursRespect: false,
                escalationNote: 'Board inquiries',
            });
            expect(result.Valid).toBe(true);
            expect(result.Errors).toHaveLength(0);
            expect(result.NormalizedValues).toEqual({
                briefingTone: 'Concise',
                dailyBriefingMaxItems: 10,
                quietHoursRespect: false,
                escalationNote: 'Board inquiries',
            });
        });

        it('rejects unknown keys, wrong types, out-of-range numbers, invalid enums, and over-length strings', () => {
            const result = ValidateAgentUserPolicySettingsUpdate(SAMPLE_SCHEMA, {
                briefingTone: 'InvalidChoice',
                dailyBriefingMaxItems: 25,
                quietHoursRespect: 'yes',
                escalationNote: 'x'.repeat(51),
                rogueKey: true,
            });
            expect(result.Valid).toBe(false);
            expect(result.Errors.map((e) => e.Key)).toEqual([
                'briefingTone',
                'dailyBriefingMaxItems',
                'quietHoursRespect',
                'escalationNote',
                'rogueKey',
            ]);
        });

        it('enforces required settings', () => {
            const reqSchema: AgentUserPolicySettingsSchema = {
                settings: [
                    { key: 'ownerTag', label: 'Owner Tag', type: 'string', required: true },
                ],
            };
            expect(ValidateAgentUserPolicySettingsUpdate(reqSchema, { ownerTag: '' }).Valid).toBe(false);
            expect(ValidateAgentUserPolicySettingsUpdate(reqSchema, { ownerTag: null }).Valid).toBe(false);
            expect(ValidateAgentUserPolicySettingsUpdate(reqSchema, { ownerTag: 'VIP' }).Valid).toBe(true);
        });
    });

    describe('Schema Validation & Helpers', () => {
        it('validates schema inside ValidateAgentConfigurationJson', () => {
            const ok = ValidateAgentConfigurationJson(
                JSON.stringify({ UserPolicySettingsSchema: SAMPLE_SCHEMA })
            );
            expect(ok).toEqual([]);

            const bad = ValidateAgentConfigurationJson(
                JSON.stringify({
                    UserPolicySettingsSchema: {
                        settings: [{ key: '1bad', label: '', type: 'enum', options: [] }],
                        hiddenStandardFields: ['NotARealField'],
                    },
                })
            );
            expect(bad.length).toBeGreaterThanOrEqual(4);
            expect(ValidateAgentUserPolicySettingsSchema('not-an-object')).toHaveLength(1);
        });

        it('groups settings deterministically by group and order, detects customization, builds bag, and formats prompt', () => {
            const groups = GroupAgentUserPolicySettings(SAMPLE_SCHEMA);
            expect(groups.map((g) => g.GroupName)).toEqual(['Briefings & Communication', 'Focus & Escalation']);
            expect(groups[0].Settings.map((s) => s.key)).toEqual(['dailyBriefingMaxItems', 'briefingTone']);

            expect(IsAgentUserPolicySettingCustomized(SAMPLE_SCHEMA.settings[0], 'ExecutiveBullets')).toBe(false);
            expect(IsAgentUserPolicySettingCustomized(SAMPLE_SCHEMA.settings[0], 'Concise')).toBe(true);

            const bag = BuildUpdatedAgentUserPolicySettingsBag(
                JSON.stringify({ otherBag: 'preserved' }),
                { briefingTone: 'Detailed' }
            );
            expect(bag).toEqual({
                otherBag: 'preserved',
                UserPolicySettings: { briefingTone: 'Detailed' },
            });
            expect(ParseAgentUserPolicySettingsBag(JSON.stringify(bag)).UserPolicySettings).toEqual({
                briefingTone: 'Detailed',
            });

            const lines = FormatAgentUserPolicySettingsForPrompt(SAMPLE_SCHEMA, bag);
            expect(lines.some((l) => l.includes('Briefing Style') && l.includes('`Detailed`'))).toBe(true);
            expect(lines.some((l) => l.includes('Respect Quiet Hours') && l.includes('`Enabled`'))).toBe(true);
        });
    });

    describe('AgentUserPolicyEngine integration with UserPolicySettingsSchema', () => {
        function makePolicyStub(overrides: Record<string, unknown> = {}): MJAIAgentUserPolicyEntity {
            const base: Record<string, unknown> = {
                ID: 'p0000000-0000-4000-8000-000000000001',
                AgentID: 'a0000000-0000-4000-8000-000000000001',
                UserID: 'u0000000-0000-4000-8000-000000000001',
                Status: 'Active',
                OnboardingStatus: 'Completed',
                AgentDisplayName: 'Juan',
                CoordinationMode: 'Coordinator',
                DefaultDataAccessMode: 'UserCeiling',
                EmailChannelMode: 'DraftOnly',
                CalendarChannelMode: 'ProposeWithApproval',
                PhoneChannelMode: 'Disabled',
                MessagingChannelMode: 'DraftOnly',
                AllowInternalMessaging: true,
                AllowInterAgentCoordination: true,
                RequireApprovalForExternalComms: true,
                RequireApprovalForFinancials: true,
                RequireApprovalForDestructiveActions: true,
                AutoApproveAmountThreshold: null,
                MaxAutoActionsPerRun: 5,
                ActionRules: null,
                EntityAccessRules: null,
                AllowedEmailDomainList: null,
                BlockedEmailAddressList: null,
                StandingInstructions: null,
                Settings: null,
                ...overrides,
            };
            return base as unknown as MJAIAgentUserPolicyEntity;
        }

        const aliceUser = {
            ID: 'u0000000-0000-4000-8000-000000000001',
            Name: 'Alice Executive',
            Email: 'alice@example.com',
        } as unknown as UserInfo;

        it('applies base-agent standardDefaults and seeds Settings.UserPolicySettings defaults', () => {
            const blank = makePolicyStub({
                RequireApprovalForFinancials: null,
                PhoneChannelMode: null,
                AutoApproveAmountThreshold: null,
                Settings: null,
            });
            ApplyDefaultAgentUserPolicyValues(blank, { agentSchema: SAMPLE_SCHEMA });

            expect(blank.RequireApprovalForFinancials).toBe(true);
            expect(blank.PhoneChannelMode).toBe('Disabled');
            expect(blank.AutoApproveAmountThreshold).toBe(100);
            expect(blank.Settings).not.toBeNull();
            expect(ParseAgentUserPolicySettingsBag(blank.Settings).UserPolicySettings).toEqual({
                briefingTone: 'ExecutiveBullets',
                dailyBriefingMaxItems: 5,
                quietHoursRespect: true,
                escalationNote: '',
            });
        });

        it('preserves existing Settings values when overwriteExisting is false and overwrites when true', () => {
            const existing = makePolicyStub({
                AutoApproveAmountThreshold: 500,
                Settings: JSON.stringify({
                    otherBag: 'keep-me',
                    UserPolicySettings: { briefingTone: 'Concise' },
                }),
            });
            ApplyDefaultAgentUserPolicyValues(existing, {
                overwriteExisting: false,
                agentSchema: SAMPLE_SCHEMA,
            });

            expect(existing.AutoApproveAmountThreshold).toBe(500);
            const bag = JSON.parse(existing.Settings!) as {
                otherBag?: string;
                UserPolicySettings?: Record<string, unknown>;
            };
            expect(bag.otherBag).toBe('keep-me');
            expect(bag.UserPolicySettings?.briefingTone).toBe('Concise');
            expect(bag.UserPolicySettings?.dailyBriefingMaxItems).toBe(5);

            ApplyDefaultAgentUserPolicyValues(existing, {
                overwriteExisting: true,
                agentSchema: SAMPLE_SCHEMA,
            });
            expect(existing.AutoApproveAmountThreshold).toBe(100);
            expect(ParseAgentUserPolicySettingsBag(existing.Settings).UserPolicySettings?.briefingTone).toBe(
                'ExecutiveBullets'
            );
        });

        it('merges Settings.UserPolicySettings root -> leaf in IntersectPolicies', () => {
            const parentPolicy = makePolicyStub({
                Settings: JSON.stringify({
                    UserPolicySettings: {
                        briefingTone: 'Concise',
                        quietHoursRespect: true,
                    },
                }),
            });
            const childPolicy = makePolicyStub({
                Settings: JSON.stringify({
                    UserPolicySettings: {
                        briefingTone: 'Detailed',
                        escalationNote: 'Board only',
                    },
                }),
            });

            const effective = AgentUserPolicyEngine.Instance.IntersectPolicies([parentPolicy, childPolicy]);
            expect(effective).not.toBeNull();
            expect(ParseAgentUserPolicySettingsBag(effective!.Settings).UserPolicySettings).toEqual({
                briefingTone: 'Detailed',
                quietHoursRespect: true,
                escalationNote: 'Board only',
            });
        });

        it('includes Agent-Specific User Settings in BuildPromptPolicyContextBlock when schema is supplied', () => {
            const policy = makePolicyStub({
                Settings: JSON.stringify({
                    UserPolicySettings: {
                        briefingTone: 'Concise',
                        quietHoursRespect: false,
                    },
                }),
            });
            const block = AgentUserPolicyEngine.Instance.BuildPromptPolicyContextBlock(policy, aliceUser, {
                agentSchema: SAMPLE_SCHEMA,
            });
            expect(block).toContain('**Agent-Specific User Settings**:');
            expect(block).toContain('**Briefing Style** (`briefingTone`): `Concise`');
            expect(block).toContain('**Respect Quiet Hours** (`quietHoursRespect`): `Disabled`');
            expect(block).toContain('**Max Briefing Highlights** (`dailyBriefingMaxItems`): `5`');

            const nullPolicyBlock = AgentUserPolicyEngine.Instance.BuildPromptPolicyContextBlock(null, aliceUser, {
                agentSchema: SAMPLE_SCHEMA,
            });
            expect(nullPolicyBlock).toContain('**Agent-Specific User Settings (Defaults)**:');
            expect(nullPolicyBlock).toContain('**Briefing Style** (`briefingTone`): `ExecutiveBullets` (Executive Bullets)');
        });
    });
});
