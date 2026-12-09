/**
 * MJAIAgentUserPolicyEntityServer — a user's agent policy is private to that user.
 *
 * The UI role may create and update `MJ: AI Agent User Policies` (metadata grant), so this
 * subclass is the guard: a non-Owner-type user may only save the policy row whose UserID is
 * their own, compared against the PRE-save owner so reassigning UserID cannot bypass it.
 * Owner-type users (administrators, the scheduler's system user) are exempt. First save
 * defaults UserID to the context user when unset.
 */
import { describe, it, expect, vi } from 'vitest';
import { ValidationResult } from '@memberjunction/global';

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return { ...actual, RegisterClass: () => (target: unknown) => target };
});

interface FieldState {
    Dirty?: boolean;
    OldValue?: unknown;
}

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core-entities')>();
    class MockMJAIAgentUserPolicyEntity {
        public UserID: string | null = null;
        public AgentID: string | null = 'C05A8E01-4C11-4E8A-9B01-1A2B3C4D5E00';
        public Status: 'Active' | 'Paused' | 'Revoked' = 'Active';
        public CoordinationMode: 'Observer' | 'Advisor' | 'Assisted' | 'Autonomous' = 'Assisted';
        public DefaultDataAccessMode: 'UserCeiling' | 'ReadOnly' | 'AllowListOnly' = 'ReadOnly';
        public EmailChannelMode: 'Disabled' | 'DraftOnly' | 'SendAsAgent' | 'SendAsUser' = 'DraftOnly';
        public CalendarChannelMode: 'Disabled' | 'DraftOnly' | 'RespondOnly' | 'FullAccess' = 'DraftOnly';
        public AllowInternalMessaging = true;
        public AllowInterAgentCoordination = true;
        public RequireApprovalForExternalComms = true;
        public MaxAutoActionsPerRun: number | null = 10;
        public ActionRules: string | null = null;
        public ActionRulesObject: unknown = null;
        public EntityAccessRules: string | null = null;
        public EntityAccessRulesObject: unknown = null;
        public AllowedEmailDomainList: string | null = null;
        public AllowedEmailDomainListObject: unknown = null;
        public BlockedEmailAddressList: string | null = null;
        public BlockedEmailAddressListObject: unknown = null;
        public HomeConversationID: string | null = null;
        public Settings: string | null = null;
        public SettingsObject: Record<string, unknown> | null = null;
        public RequireApprovalForFinancials = true;
        public RequireApprovalForDestructiveActions = true;
        public AutoApproveAmountThreshold: number | null = null;
        public PhoneChannelMode: 'Disabled' | 'InboundOnly' | 'OutboundWithApproval' | 'OutboundAutonomous' = 'Disabled';
        public MessagingChannelMode: 'Disabled' | 'DraftOnly' | 'SendWithApproval' | 'SendAutonomous' = 'DraftOnly';
        public ID = 'PPPPPPPP-0000-0000-0000-00000000000P';
        public IsSaved = false;
        public ContextCurrentUser: { ID: string; Type: string | null } | null = null;
        public ProviderToUse: unknown = null;
        public SuperSaveCalled = false;
        private fieldState: Record<string, FieldState> = {};
        public SetFieldState(name: string, state: FieldState): void {
            this.fieldState[name] = state;
        }
        public GetFieldByName(name: string): FieldState {
            return this.fieldState[name] ?? { Dirty: false, OldValue: null };
        }
        public Validate(): ValidationResult {
            const r = new ValidationResult();
            r.Success = true;
            return r;
        }
        public async ValidateAsync(): Promise<ValidationResult> {
            return this.Validate();
        }
        public async Save(): Promise<boolean> {
            this.SuperSaveCalled = true;
            return true;
        }
    }
    return { ...actual, MJAIAgentUserPolicyEntity: MockMJAIAgentUserPolicyEntity };
});

import { AgentUserPolicyEngine } from '@memberjunction/ai-core-plus';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { MJAIAgentUserPolicyEntityServer } from '../custom/MJAIAgentUserPolicyEntityServer.server';

interface MockHooks {
    IsSaved: boolean;
    ContextCurrentUser: { ID: string; Type: string | null } | null;
    ProviderToUse: unknown;
    SuperSaveCalled: boolean;
    SetFieldState(name: string, state: FieldState): void;
}

const OWNER = 'AAAAAAAA-0000-0000-0000-00000000000A';
const OTHER = 'BBBBBBBB-0000-0000-0000-00000000000B';

function makeEntity(): MJAIAgentUserPolicyEntityServer & MockHooks {
    return new MJAIAgentUserPolicyEntityServer() as MJAIAgentUserPolicyEntityServer & MockHooks;
}

describe('MJAIAgentUserPolicyEntityServer.Validate — ownership', () => {
    it('blocks a non-Owner-type user from saving a policy that belongs to someone else', () => {
        const e = makeEntity();
        e.UserID = OWNER;
        e.ContextCurrentUser = { ID: OTHER, Type: 'User' };
        const r = e.Validate();
        expect(r.Success).toBe(false);
        expect(r.Errors.map((x) => x.Source)).toEqual(['UserID']);
    });

    it('compares against the PRE-save owner, so reassigning UserID to yourself does not bypass the gate', () => {
        const e = makeEntity();
        e.IsSaved = true;
        e.UserID = OTHER;
        e.SetFieldState('UserID', { Dirty: true, OldValue: OWNER });
        e.ContextCurrentUser = { ID: OTHER, Type: 'User' };
        expect(e.Validate().Success).toBe(false);
    });

    it('lets a user save their own policy, comparing UUIDs case-insensitively', () => {
        const e = makeEntity();
        e.UserID = OWNER.toLowerCase();
        e.ContextCurrentUser = { ID: OWNER, Type: 'User' };
        expect(e.Validate().Success).toBe(true);
    });

    it('exempts Owner-type users', () => {
        const e = makeEntity();
        e.UserID = OWNER;
        e.ContextCurrentUser = { ID: OTHER, Type: 'Owner' };
        expect(e.Validate().Success).toBe(true);
    });

    it('skips the gate with no context user (system path)', () => {
        const e = makeEntity();
        e.UserID = OWNER;
        e.ContextCurrentUser = null;
        expect(e.Validate().Success).toBe(true);
    });
});

describe('MJAIAgentUserPolicyEntityServer.Save', () => {
    it('defaults UserID to the context user on first save when unset', async () => {
        const e = makeEntity();
        e.ContextCurrentUser = { ID: OWNER, Type: 'User' };
        await e.Save();
        expect(e.UserID).toBe(OWNER);
        expect(e.SuperSaveCalled).toBe(true);
    });

    it('leaves an explicit UserID alone', async () => {
        const e = makeEntity();
        e.UserID = OTHER;
        e.ContextCurrentUser = { ID: OWNER, Type: 'Owner' };
        await e.Save();
        expect(e.UserID).toBe(OTHER);
    });
});

describe('MJAIAgentUserPolicyEntityServer.Validate — agent context non-widening', () => {
    const AGENT_A = 'C05A8E01-4C11-4E8A-9B01-1A2B3C4D5E00';
    const AGENT_B = 'BBBBBBBB-4C11-4E8A-9B01-1A2B3C4D5E99';

    it('refuses cross-agent policy modifications when ExecutingAgentID is set', () => {
        const e = makeEntity();
        e.UserID = OWNER;
        e.AgentID = AGENT_B;
        e.ExecutingAgentID = AGENT_A;
        e.ContextCurrentUser = { ID: OWNER, Type: 'User' };
        const r = e.Validate();
        expect(r.Success).toBe(false);
        expect(r.Errors.some((err) => err.Source === 'AgentID')).toBe(true);
    });

    it('refuses self-widening when ExecutingAgentID is set on an existing policy', () => {
        const e = makeEntity();
        e.IsSaved = true;
        e.UserID = OWNER;
        e.AgentID = AGENT_A;
        e.ExecutingAgentID = AGENT_A;
        e.ContextCurrentUser = { ID: OWNER, Type: 'User' };
        e.RequireApprovalForExternalComms = false;
        e.SetFieldState('RequireApprovalForExternalComms', { Dirty: true, OldValue: true });
        const r = e.Validate();
        expect(r.Success).toBe(false);
        expect(r.Errors.some((err) => /cannot widen privileges/i.test(err.Message))).toBe(true);
    });

    it('allows self-narrowing when ExecutingAgentID is set on an existing policy', () => {
        const e = makeEntity();
        e.IsSaved = true;
        e.UserID = OWNER;
        e.AgentID = AGENT_A;
        e.ExecutingAgentID = AGENT_A;
        e.ContextCurrentUser = { ID: OWNER, Type: 'User' };
        e.RequireApprovalForExternalComms = true;
        e.SetFieldState('RequireApprovalForExternalComms', { Dirty: true, OldValue: false });
        const r = e.Validate();
        expect(r.Success).toBe(true);
    });

    it('isolates RunWithExecutingAgentContext across concurrent agent runs and allows concurrent human saves without bleed', async () => {
        const engine = AgentUserPolicyEngine.Instance;
        let releaseAgentA!: () => void;
        const agentABarrier = new Promise<void>((resolve) => {
            releaseAgentA = resolve;
        });

        // Start Agent A in flight and suspend at an await point
        const agentARun = engine.RunWithExecutingAgentContext(AGENT_A, async () => {
            expect(engine.GetActiveExecutingAgentID()).toBe(AGENT_A);
            await agentABarrier;
            expect(engine.GetActiveExecutingAgentID()).toBe(AGENT_A);

            // Agent A trying to widen its own policy via RunWithExecutingAgentContext (without ExecutingAgentID set) is refused
            const agentAPolicy = makeEntity();
            agentAPolicy.IsSaved = true;
            agentAPolicy.UserID = OWNER;
            agentAPolicy.AgentID = AGENT_A;
            agentAPolicy.ContextCurrentUser = { ID: OWNER, Type: 'User' };
            agentAPolicy.RequireApprovalForExternalComms = false;
            agentAPolicy.SetFieldState('RequireApprovalForExternalComms', { Dirty: true, OldValue: true });
            return agentAPolicy.Validate();
        });

        // Concurrently run Agent B while Agent A is suspended
        const agentBRun = engine.RunWithExecutingAgentContext(AGENT_B, async () => {
            expect(engine.GetActiveExecutingAgentID()).toBe(AGENT_B);
            const agentBPolicy = makeEntity();
            agentBPolicy.IsSaved = true;
            agentBPolicy.UserID = OWNER;
            agentBPolicy.AgentID = AGENT_B;
            agentBPolicy.ContextCurrentUser = { ID: OWNER, Type: 'User' };
            agentBPolicy.RequireApprovalForExternalComms = true;
            agentBPolicy.SetFieldState('RequireApprovalForExternalComms', { Dirty: true, OldValue: false });
            return agentBPolicy.Validate();
        });

        // Concurrently perform a human Governance save (outside RunWithExecutingAgentContext) while Agent A is still in flight
        expect(engine.GetActiveExecutingAgentID()).toBeNull();
        const humanPolicy = makeEntity();
        humanPolicy.IsSaved = true;
        humanPolicy.UserID = OWNER;
        humanPolicy.AgentID = AGENT_B;
        humanPolicy.ContextCurrentUser = { ID: OWNER, Type: 'User' };
        humanPolicy.RequireApprovalForExternalComms = false;
        humanPolicy.SetFieldState('RequireApprovalForExternalComms', { Dirty: true, OldValue: true });
        const humanValidation = humanPolicy.Validate();
        expect(humanValidation.Success).toBe(true);

        releaseAgentA();
        const [resA, resB] = await Promise.all([agentARun, agentBRun]);
        expect(resA.Success).toBe(false);
        expect(resA.Errors.some((err) => /cannot widen privileges/i.test(err.Message))).toBe(true);
        expect(resB.Success).toBe(true);
    });

    it('permits template agent to initialize policy on newly minted derived child while blocking privilege widening', () => {
        const DERIVED_PEPPER = 'CCCCCCCC-4C11-4E8A-9B01-1A2B3C4D5E01';
        Reflect.set(AIEngineBase.Instance, '_agents', [
            { ID: AGENT_A, Name: 'Chief of Staff', BaseAgentID: null, OwnerUserID: null, Status: 'Active' },
            { ID: DERIVED_PEPPER, Name: 'Pepper', BaseAgentID: AGENT_A, OwnerUserID: OWNER, Status: 'Active' },
        ]);

        // Valid narrowed/default policy created by template AGENT_A for Alice's Pepper
        const okPolicy = makeEntity();
        okPolicy.IsSaved = false;
        okPolicy.UserID = OWNER;
        okPolicy.AgentID = DERIVED_PEPPER;
        okPolicy.ExecutingAgentID = AGENT_A;
        okPolicy.ContextCurrentUser = { ID: OWNER, Type: 'User' };
        okPolicy.CoordinationMode = 'Observer';
        okPolicy.DefaultDataAccessMode = 'ReadOnly';
        okPolicy.EmailChannelMode = 'DraftOnly';
        okPolicy.CalendarChannelMode = 'ProposeWithApproval';
        okPolicy.RequireApprovalForExternalComms = true;
        expect(okPolicy.Validate().Success).toBe(true);

        // Attempting to widen EmailChannelMode to SendAsUser during template -> child creation MUST fail!
        const widenedPolicy = makeEntity();
        widenedPolicy.IsSaved = false;
        widenedPolicy.UserID = OWNER;
        widenedPolicy.AgentID = DERIVED_PEPPER;
        widenedPolicy.ExecutingAgentID = AGENT_A;
        widenedPolicy.ContextCurrentUser = { ID: OWNER, Type: 'User' };
        widenedPolicy.EmailChannelMode = 'SendAsUser';
        const widenedResult = widenedPolicy.Validate();
        expect(widenedResult.Success).toBe(false);
        expect(widenedResult.Errors.some((err) => /cannot widen privileges/i.test(err.Message))).toBe(true);

        Reflect.set(AIEngineBase.Instance, '_agents', []);
    });
});

describe('MJAIAgentUserPolicyEntityServer.ValidateAsync — HomeConversationID ownership', () => {
    const CONV_OWNED = '11111111-1111-4111-8111-111111111111';
    const CONV_OTHER = '22222222-2222-4222-8222-222222222222';
    const CONV_ARCHIVED = '33333333-3333-4333-8333-333333333333';
    const CONV_MISSING = '44444444-4444-4444-8444-444444444444';

    function makeProvider(rows: Record<string, { UserID: string; IsArchived: boolean }>) {
        return {
            Entities: [],
            GetEntityObject: vi.fn(async () => {
                const state = { ID: '', UserID: '', IsArchived: false };
                return {
                    get ID() { return state.ID; },
                    get UserID() { return state.UserID; },
                    get IsArchived() { return state.IsArchived; },
                    Load: vi.fn(async (id: string) => {
                        const row = rows[id];
                        if (!row) return false;
                        state.ID = id;
                        state.UserID = row.UserID;
                        state.IsArchived = row.IsArchived;
                        return true;
                    }),
                };
            }),
        };
    }

    it('accepts an active conversation owned by the policy user', async () => {
        const e = makeEntity();
        e.UserID = OWNER;
        e.ContextCurrentUser = { ID: OWNER, Type: 'User' };
        e.HomeConversationID = CONV_OWNED;
        e.SetFieldState('HomeConversationID', { Dirty: true, OldValue: null });
        e.ProviderToUse = makeProvider({ [CONV_OWNED]: { UserID: OWNER, IsArchived: false } });

        const r = await e.ValidateAsync();
        expect(r.Success).toBe(true);
    });

    it('rejects pointing HomeConversationID at another user conversation', async () => {
        const e = makeEntity();
        e.UserID = OWNER;
        e.ContextCurrentUser = { ID: OWNER, Type: 'User' };
        e.HomeConversationID = CONV_OTHER;
        e.SetFieldState('HomeConversationID', { Dirty: true, OldValue: null });
        e.ProviderToUse = makeProvider({ [CONV_OTHER]: { UserID: OTHER, IsArchived: false } });

        const r = await e.ValidateAsync();
        expect(r.Success).toBe(false);
        expect(r.Errors.some((err) => err.Source === 'HomeConversationID' && /Primary conversation must belong/i.test(err.Message))).toBe(true);
    });

    it('rejects pointing HomeConversationID at an archived conversation', async () => {
        const e = makeEntity();
        e.UserID = OWNER;
        e.ContextCurrentUser = { ID: OWNER, Type: 'User' };
        e.HomeConversationID = CONV_ARCHIVED;
        e.SetFieldState('HomeConversationID', { Dirty: true, OldValue: null });
        e.ProviderToUse = makeProvider({ [CONV_ARCHIVED]: { UserID: OWNER, IsArchived: true } });

        const r = await e.ValidateAsync();
        expect(r.Success).toBe(false);
        expect(r.Errors.some((err) => err.Source === 'HomeConversationID' && /archived.*primary conversation/i.test(err.Message))).toBe(true);
    });

    it('rejects pointing HomeConversationID at a missing or unreadable conversation', async () => {
        const e = makeEntity();
        e.UserID = OWNER;
        e.ContextCurrentUser = { ID: OWNER, Type: 'User' };
        e.HomeConversationID = CONV_MISSING;
        e.SetFieldState('HomeConversationID', { Dirty: true, OldValue: null });
        e.ProviderToUse = makeProvider({});

        const r = await e.ValidateAsync();
        expect(r.Success).toBe(false);
        expect(r.Errors.some((err) => err.Source === 'HomeConversationID' && /Primary conversation.*was not found/i.test(err.Message))).toBe(true);
    });

    it('permits clearing HomeConversationID to null and skips DB probe when unchanged on an existing row', async () => {
        const provider = makeProvider({});
        const e = makeEntity();
        e.IsSaved = true;
        e.UserID = OWNER;
        e.ContextCurrentUser = { ID: OWNER, Type: 'User' };
        e.HomeConversationID = CONV_OWNED;
        e.SetFieldState('HomeConversationID', { Dirty: false, OldValue: CONV_OWNED });
        e.ProviderToUse = provider;

        expect((await e.ValidateAsync()).Success).toBe(true);
        expect(provider.GetEntityObject).not.toHaveBeenCalled();

        e.HomeConversationID = null;
        e.SetFieldState('HomeConversationID', { Dirty: true, OldValue: CONV_OWNED });
        expect((await e.ValidateAsync()).Success).toBe(true);
    });
});

describe('MJAIAgentUserPolicyEntityServer — Settings schema validation & base-agent defaults', () => {
    const BASE_AGENT_ID = 'C05A8E01-4C11-4E8A-9B01-1A2B3C4D5E00';
    const DERIVED_AGENT_ID = 'D05A8E01-4C11-4E8A-9B01-1A2B3C4D5E99';
    const BASE_SCHEMA = {
        version: 1,
        settings: [
            {
                key: 'briefingTone',
                label: 'Briefing Style',
                type: 'enum',
                defaultValue: 'ExecutiveBullets',
                options: [
                    { value: 'Concise', label: 'Concise' },
                    { value: 'ExecutiveBullets', label: 'Executive Bullets' },
                ],
            },
            {
                key: 'dailyBriefingMaxItems',
                label: 'Max Highlights',
                type: 'number',
                defaultValue: 5,
                min: 1,
                max: 15,
            },
            {
                key: 'quietHoursRespect',
                label: 'Respect Quiet Hours',
                type: 'boolean',
                defaultValue: true,
            },
        ],
        standardDefaults: {
            RequireApprovalForFinancials: true,
            AutoApproveAmountThreshold: 250,
            PhoneChannelMode: 'Disabled',
        },
        hiddenStandardFields: ['PhoneChannelMode'],
    };

    function seedBaseAndDerivedAgents(): void {
        Reflect.set(AIEngineBase.Instance, '_agents', [
            {
                ID: BASE_AGENT_ID,
                Name: 'Chief of Staff',
                BaseAgentID: null,
                ParentID: null,
                Configuration: JSON.stringify({ UserPolicySettingsSchema: BASE_SCHEMA }),
                Status: 'Active',
            },
            {
                ID: DERIVED_AGENT_ID,
                Name: 'Juan',
                BaseAgentID: BASE_AGENT_ID,
                ParentID: null,
                Configuration: null,
                Status: 'Active',
            },
        ]);
        Reflect.set(AIEngineBase.Instance, '_agentInheritanceChainCache', new Map());
    }

    function clearSeededAgents(): void {
        Reflect.set(AIEngineBase.Instance, '_agents', []);
        Reflect.set(AIEngineBase.Instance, '_agentInheritanceChainCache', new Map());
    }

    it('rejects malformed or non-object Settings JSON', () => {
        const malformed = makeEntity();
        malformed.UserID = OWNER;
        malformed.ContextCurrentUser = { ID: OWNER, Type: 'User' };
        malformed.Settings = '{not-json';
        const r1 = malformed.Validate();
        expect(r1.Success).toBe(false);
        expect(r1.Errors.some((err) => err.Source === 'Settings')).toBe(true);

        const arrayBag = makeEntity();
        arrayBag.UserID = OWNER;
        arrayBag.ContextCurrentUser = { ID: OWNER, Type: 'User' };
        arrayBag.Settings = '["not-an-object"]';
        const r2 = arrayBag.Validate();
        expect(r2.Success).toBe(false);
        expect(r2.Errors.some((err) => err.Source === 'Settings')).toBe(true);
    });

    it('validates Settings.UserPolicySettings against inherited base-agent schema', () => {
        seedBaseAndDerivedAgents();
        try {
            const bad = makeEntity();
            bad.UserID = OWNER;
            bad.AgentID = DERIVED_AGENT_ID;
            bad.ContextCurrentUser = { ID: OWNER, Type: 'User' };
            bad.Settings = JSON.stringify({
                UserPolicySettings: {
                    briefingTone: 'NotAValidTone',
                    dailyBriefingMaxItems: 99,
                    rogueSetting: true,
                },
            });
            const badRes = bad.Validate();
            expect(badRes.Success).toBe(false);
            expect(badRes.Errors).toHaveLength(3);
            expect(badRes.Errors.every((err) => err.Source === 'Settings')).toBe(true);
            const combinedMessages = badRes.Errors.map((err) => err.Message).join(' | ');
            expect(combinedMessages).toContain('briefingTone');
            expect(combinedMessages).toContain('dailyBriefingMaxItems');
            expect(combinedMessages).toContain('rogueSetting');

            const good = makeEntity();
            good.UserID = OWNER;
            good.AgentID = DERIVED_AGENT_ID;
            good.ContextCurrentUser = { ID: OWNER, Type: 'User' };
            good.Settings = JSON.stringify({
                otherMeta: 'kept',
                UserPolicySettings: {
                    briefingTone: 'Concise',
                    dailyBriefingMaxItems: 8,
                    quietHoursRespect: false,
                },
            });
            expect(good.Validate().Success).toBe(true);
        } finally {
            clearSeededAgents();
        }
    });

    it('applies base-agent standardDefaults and seeds Settings.UserPolicySettings defaults on first Save', async () => {
        seedBaseAndDerivedAgents();
        try {
            const e = makeEntity();
            e.IsSaved = false;
            e.AgentID = DERIVED_AGENT_ID;
            e.ContextCurrentUser = { ID: OWNER, Type: 'User' };
            e.AutoApproveAmountThreshold = null;
            e.Settings = null;

            await e.Save();
            expect(e.SuperSaveCalled).toBe(true);
            expect(e.AutoApproveAmountThreshold).toBe(250);
            expect(e.Settings).not.toBeNull();
            const parsed = JSON.parse(e.Settings!) as { UserPolicySettings?: Record<string, unknown> };
            expect(parsed.UserPolicySettings).toEqual({
                briefingTone: 'ExecutiveBullets',
                dailyBriefingMaxItems: 5,
                quietHoursRespect: true,
            });
        } finally {
            clearSeededAgents();
        }
    });

    it('enforces Settings JSON hygiene even when no UserPolicySettingsSchema is declared', () => {
        clearSeededAgents();
        const badKey = makeEntity();
        badKey.UserID = OWNER;
        badKey.ContextCurrentUser = { ID: OWNER, Type: 'User' };
        badKey.Settings = JSON.stringify({ UserPolicySettings: { 'bad key\n###': 'val' } });
        const r1 = badKey.Validate();
        expect(r1.Success).toBe(false);
        expect(r1.Errors.some((err) => err.Source === 'Settings')).toBe(true);

        const nestedObj = makeEntity();
        nestedObj.UserID = OWNER;
        nestedObj.ContextCurrentUser = { ID: OWNER, Type: 'User' };
        nestedObj.Settings = JSON.stringify({ UserPolicySettings: { validKey: { nested: true } } });
        expect(nestedObj.Validate().Success).toBe(false);

        const protoKey = makeEntity();
        protoKey.UserID = OWNER;
        protoKey.ContextCurrentUser = { ID: OWNER, Type: 'User' };
        protoKey.Settings = '{"__proto__":{"evil":true}}';
        expect(protoKey.Validate().Success).toBe(false);
    });

    it('falls back to loading the agent chain from ProviderToUse in ValidateAsync and Save when AIEngineBase cache is cold', async () => {
        clearSeededAgents();
        const requiredSchema = {
            version: 1,
            settings: [
                { key: 'ownerTag', label: 'Owner Tag', type: 'string', required: true },
                {
                    key: 'briefingTone',
                    label: 'Briefing Style',
                    type: 'enum',
                    defaultValue: 'Concise',
                    options: [
                        { value: 'Concise', label: 'Concise' },
                        { value: 'Detailed', label: 'Detailed' },
                    ],
                },
            ],
            standardDefaults: { AutoApproveAmountThreshold: 325 },
        };
        const agentRows: Record<string, { ID: string; BaseAgentID: string | null; ParentID: string | null; Configuration: string | null }> = {
            [BASE_AGENT_ID]: {
                ID: BASE_AGENT_ID,
                BaseAgentID: null,
                ParentID: null,
                Configuration: JSON.stringify({ UserPolicySettingsSchema: requiredSchema }),
            },
            [DERIVED_AGENT_ID]: {
                ID: DERIVED_AGENT_ID,
                BaseAgentID: BASE_AGENT_ID,
                ParentID: null,
                Configuration: null,
            },
        };
        const coldProvider = {
            Entities: [],
            GetEntityObject: vi.fn(async () => {
                const state = { ID: '', BaseAgentID: null as string | null, ParentID: null as string | null, Configuration: null as string | null };
                return {
                    get ID() { return state.ID; },
                    get BaseAgentID() { return state.BaseAgentID; },
                    get ParentID() { return state.ParentID; },
                    get Configuration() { return state.Configuration; },
                    Load: vi.fn(async (id: string) => {
                        const row = agentRows[id];
                        if (!row) return false;
                        state.ID = row.ID;
                        state.BaseAgentID = row.BaseAgentID;
                        state.ParentID = row.ParentID;
                        state.Configuration = row.Configuration;
                        return true;
                    }),
                };
            }),
        };

        // ValidateAsync catches omitted required setting via DB fallback even though AIEngineBase is empty
        const invalidPolicy = makeEntity();
        invalidPolicy.IsSaved = false;
        invalidPolicy.UserID = OWNER;
        invalidPolicy.AgentID = DERIVED_AGENT_ID;
        invalidPolicy.ContextCurrentUser = { ID: OWNER, Type: 'User' };
        invalidPolicy.ProviderToUse = coldProvider;
        invalidPolicy.Settings = JSON.stringify({ UserPolicySettings: { briefingTone: 'Detailed' } });
        const valRes = await invalidPolicy.ValidateAsync();
        expect(valRes.Success).toBe(false);
        expect(valRes.Errors.some((err) => /ownerTag.*required/i.test(err.Message))).toBe(true);

        // Save on new policy applies DB-loaded standardDefaults + schema defaults even when AIEngineBase is cold
        const newPolicy = makeEntity();
        newPolicy.IsSaved = false;
        newPolicy.AgentID = DERIVED_AGENT_ID;
        newPolicy.ContextCurrentUser = { ID: OWNER, Type: 'User' };
        newPolicy.ProviderToUse = coldProvider;
        newPolicy.AutoApproveAmountThreshold = null;
        newPolicy.Settings = null;
        await newPolicy.Save();
        expect(newPolicy.AutoApproveAmountThreshold).toBe(325);
        expect(JSON.parse(newPolicy.Settings!).UserPolicySettings.briefingTone).toBe('Concise');
    });

    it('skips Settings schema validation on existing saved rows when Settings is not dirty (schema evolution safety)', () => {
        seedBaseAndDerivedAgents();
        try {
            const existing = makeEntity();
            existing.IsSaved = true;
            existing.UserID = OWNER;
            existing.AgentID = DERIVED_AGENT_ID;
            existing.ContextCurrentUser = { ID: OWNER, Type: 'User' };
            existing.Settings = JSON.stringify({ UserPolicySettings: { deprecatedOldKey: 'legacy-value' } });
            existing.SetFieldState('Settings', { Dirty: false, OldValue: existing.Settings });
            // Unrelated save succeeds when Settings is unchanged
            expect(existing.Validate().Success).toBe(true);

            // Once Settings IS dirty, schema validation runs and rejects the unknown key
            existing.SetFieldState('Settings', { Dirty: true, OldValue: existing.Settings });
            const dirtyRes = existing.Validate();
            expect(dirtyRes.Success).toBe(false);
            expect(dirtyRes.Errors.some((err) => err.Message.includes('deprecatedOldKey'))).toBe(true);
        } finally {
            clearSeededAgents();
        }
    });

    it('blocks executing agent self-modification from stripping or widening Settings.limits', () => {
        const preSettings = JSON.stringify({
            orgLock: 'enabled',
            limits: { AgentAbsoluteIterations: 10, Budgets: { PerRun: { MaxCostUsd: 2 } } },
        });
        const e = makeEntity();
        e.IsSaved = true;
        e.UserID = OWNER;
        e.AgentID = BASE_AGENT_ID;
        e.ExecutingAgentID = BASE_AGENT_ID;
        e.ContextCurrentUser = { ID: OWNER, Type: 'User' };
        e.Settings = JSON.stringify({ orgLock: 'enabled' }); // stripped limits!
        e.SetFieldState('Settings', { Dirty: true, OldValue: preSettings });

        const res = e.Validate();
        expect(res.Success).toBe(false);
        expect(res.Errors.some((err) => /cannot widen privileges.*Cannot remove limit cap/i.test(err.Message))).toBe(true);
    });
});
