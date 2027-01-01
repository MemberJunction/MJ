import { describe, expect, it, vi, beforeEach } from 'vitest';
import { MJGlobal, RegisterClass } from '@memberjunction/global';
import type { MJAIAgentNoteEntity, MJAIAgentPersonaEntity, MJAIAgentUserPolicyEntity, MJAIPersonaEntity } from '@memberjunction/core-entities';
import type { ChatMessage } from '@memberjunction/ai';
import type { MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import type { EffectiveAgentPersona } from '@memberjunction/ai-engine-base';

const COS_ID = '11111111-0000-4000-8000-000000000001';
const PEPPER_ID = '11111111-0000-4000-8000-000000000002';
const CATO_ID = '11111111-0000-4000-8000-000000000003';
const QB_ROOT_ID = '11111111-0000-4000-8000-000000000004';
const QB_DERIVED_ID = '11111111-0000-4000-8000-000000000005';
const USER_ALICE_ID = '22222222-0000-4000-8000-000000000001';
const USER_BOB_ID = '22222222-0000-4000-8000-000000000002';

interface FakeAgentRow {
    ID: string;
    Name: string;
    BaseAgentID: string | null;
    OwnerUserID: string | null;
    IsPrimaryInstance: boolean;
    Status: string;
    DriverClass: string | null;
    TypeID: string;
    InstantiationMode?: 'None' | 'Optional' | 'Required';
}

interface FakeNoteRow {
    ID: string;
    AgentID: string | null;
    UserID: string | null;
    CompanyID: string | null;
    Status: string;
    Note: string;
    Type: string;
    __mj_UpdatedAt: Date;
}

const mockEngine = {
    Agents: [] as FakeAgentRow[],
    AgentNotes: [] as FakeNoteRow[],
    Config: vi.fn(async () => true),
    GetAgentInheritanceChain: vi.fn((agentId: string): FakeAgentRow[] => {
        const byId = new Map(mockEngine.Agents.map((a) => [a.ID.toLowerCase(), a]));
        const leaf = byId.get(agentId.toLowerCase());
        if (!leaf) return [];
        const rev: FakeAgentRow[] = [leaf];
        let baseId = leaf.BaseAgentID;
        while (baseId) {
            const parent = byId.get(baseId.toLowerCase());
            if (!parent) break;
            rev.push(parent);
            baseId = parent.BaseAgentID;
        }
        return rev.reverse();
    }),
    ResolveEffectiveAgentProperties: vi.fn((agentOrId: string | FakeAgentRow) => {
        const id = typeof agentOrId === 'string' ? agentOrId : agentOrId.ID;
        const chain = mockEngine.GetAgentInheritanceChain(id);
        let driverClass: string | null = null;
        let typeId = '';
        for (const member of chain) {
            if (member.DriverClass?.trim()) driverClass = member.DriverClass.trim();
            if (member.TypeID) typeId = member.TypeID;
        }
        return {
            DriverClass: driverClass,
            TypeID: typeId,
        };
    }),
    GetAgentByID: vi.fn((id: string): FakeAgentRow | undefined =>
        mockEngine.Agents.find((a) => a.ID.toLowerCase() === id.toLowerCase())
    ),
    GetAgentByName: vi.fn((name: string): FakeAgentRow | undefined =>
        mockEngine.Agents.find((a) => a.Name.trim().toLowerCase() === name.trim().toLowerCase())
    ),
    CanUserRunAgentSync: vi.fn((_agent: FakeAgentRow, _user: unknown): boolean => true),
    ResolvePrimaryUserAgentInstance: vi.fn((baseAgentId: string, userId: string): FakeAgentRow | undefined => {
        const derived = mockEngine.Agents.filter((a) => {
            if (
                a.Status !== 'Active' ||
                !a.BaseAgentID ||
                (a.InstantiationMode ?? 'None') !== 'None' ||
                a.OwnerUserID?.toLowerCase() !== userId.toLowerCase()
            ) {
                return false;
            }
            const chain = mockEngine.GetAgentInheritanceChain(a.ID);
            return chain.some((n) => n.ID.toLowerCase() !== a.ID.toLowerCase() && n.ID.toLowerCase() === baseAgentId.toLowerCase());
        });
        if (derived.length === 0) {
            return undefined;
        }
        return derived.find((a) => a.IsPrimaryInstance) ?? derived[0];
    }),
    ResolveNearestTemplateFallback: vi.fn((targetId: string): FakeAgentRow | undefined => {
        const candidates = mockEngine.Agents.filter((a) => {
            if (
                a.Status !== 'Active' ||
                !a.BaseAgentID ||
                a.ID.toLowerCase() === targetId.toLowerCase() ||
                (a.InstantiationMode !== 'Required' && a.InstantiationMode !== 'Optional')
            ) {
                return false;
            }
            const chain = mockEngine.GetAgentInheritanceChain(a.ID);
            return chain.some((n) => n.ID.toLowerCase() !== a.ID.toLowerCase() && n.ID.toLowerCase() === targetId.toLowerCase());
        });
        if (candidates.length === 0) return undefined;
        candidates.sort((a, b) => {
            const depthDiff = mockEngine.GetAgentInheritanceChain(b.ID).length - mockEngine.GetAgentInheritanceChain(a.ID).length;
            if (depthDiff !== 0) return depthDiff;
            const reqDiff = (b.InstantiationMode === 'Required' ? 1 : 0) - (a.InstantiationMode === 'Required' ? 1 : 0);
            if (reqDiff !== 0) return reqDiff;
            return a.Name.localeCompare(b.Name);
        });
        return candidates[0];
    }),
    ResolveAgentPersona: vi.fn((): EffectiveAgentPersona | null => null),
    GetStackedAdditionalInstructions: vi.fn(() => []),
};

vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: {
        get Instance() {
            return mockEngine;
        },
    },
}));

import { BuildAgentPersonaAndInstructionsBlock } from '../agent-persona-prompt';
import { AgentContextInjector } from '../agent-context-injector';
import { AgentWakeTriggerService } from '../AgentWakeTriggerService';
import { CreateAgentInstance } from '../agent-instance';
import { BaseAgent } from '../base-agent';

@RegisterClass(BaseAgent, 'TestInheritedDriverAgent')
class TestInheritedDriverAgent extends BaseAgent {}

class TestablePersonaAgent extends BaseAgent {
    public CallInjectAgentPersonaAndInstructions(
        agent: MJAIAgentEntityExtended,
        conversationMessages: ChatMessage[],
        userPolicy?: MJAIAgentUserPolicyEntity | null
    ): void {
        this.InjectAgentPersonaAndInstructions(agent, conversationMessages, undefined, userPolicy);
    }
}

class TestableAgentContextInjector extends AgentContextInjector {
    public FilterNotes(notes: MJAIAgentNoteEntity[], params: { agentId: string; userId: string }): MJAIAgentNoteEntity[] {
        return this.filterNotesByScoping(notes, params);
    }
}

function makeNote(partial: Partial<FakeNoteRow> & { ID: string; Note: string }): MJAIAgentNoteEntity {
    const row: FakeNoteRow = {
        AgentID: null,
        UserID: null,
        CompanyID: null,
        Status: 'Active',
        Type: 'Preference',
        __mj_UpdatedAt: new Date('2026-11-22T00:00:00Z'),
        ...partial,
    };
    return row as MJAIAgentNoteEntity;
}

describe('Agent Instances & Prototype Inheritance Runtime', () => {
    beforeEach(() => {
        mockEngine.Agents = [
            {
                ID: COS_ID,
                Name: 'Chief of Staff',
                BaseAgentID: null,
                OwnerUserID: null,
                IsPrimaryInstance: false,
                Status: 'Active',
                DriverClass: null,
                TypeID: 'type-loop',
            },
            {
                ID: PEPPER_ID,
                Name: 'Pepper',
                BaseAgentID: COS_ID,
                OwnerUserID: USER_ALICE_ID,
                IsPrimaryInstance: true,
                Status: 'Active',
                DriverClass: null,
                TypeID: 'type-loop',
            },
            {
                ID: CATO_ID,
                Name: 'Cato',
                BaseAgentID: COS_ID,
                OwnerUserID: USER_ALICE_ID,
                IsPrimaryInstance: false,
                Status: 'Active',
                DriverClass: null,
                TypeID: 'type-loop',
            },
            {
                ID: QB_ROOT_ID,
                Name: 'Query Builder',
                BaseAgentID: null,
                OwnerUserID: null,
                IsPrimaryInstance: false,
                Status: 'Active',
                DriverClass: 'TestInheritedDriverAgent',
                TypeID: 'type-loop',
            },
            {
                ID: QB_DERIVED_ID,
                Name: 'Revenue SQL Helper',
                BaseAgentID: QB_ROOT_ID,
                OwnerUserID: USER_ALICE_ID,
                IsPrimaryInstance: true,
                Status: 'Active',
                DriverClass: null,
                TypeID: 'type-loop',
            },
        ];
        mockEngine.AgentNotes = [];
        vi.clearAllMocks();
    });

    describe('BuildAgentPersonaAndInstructionsBlock', () => {
        it('returns null when neither persona style nor instructions are configured', () => {
            const block = BuildAgentPersonaAndInstructionsBlock({
                AgentName: 'Research Agent',
                Persona: null,
                StackedInstructions: [],
            });
            expect(block).toBeNull();
        });

        it('unifies Persona tone/speakingStyle, stacked instructions, and Audience-Aware Tone Guardrail', () => {
            const fakePersona = {
                Name: 'Sage',
                Description: 'Sharp and quick-witted executive assistant',
            } as MJAIPersonaEntity;
            const effectivePersona: EffectiveAgentPersona = {
                Persona: fakePersona,
                Tone: 'Direct, playful, a touch sarcastic and genuinely funny',
                SpeakingStyle: 'Short punchy replies with crisp bullet points',
                AgentPersona: null,
                Voice: null,
                EffectiveVoiceID: null,
                EffectiveModelID: null,
                EffectiveVendorID: null,
                StyleOverride: null,
            };

            const block = BuildAgentPersonaAndInstructionsBlock({
                AgentName: 'Pepper',
                OwnerUserName: 'Alice',
                Persona: effectivePersona,
                StackedInstructions: [
                    {
                        AgentID: COS_ID,
                        AgentName: 'Chief of Staff',
                        Instructions: 'Always summarize calendar conflicts first.',
                        IsRootOrTemplate: true,
                    },
                    {
                        AgentID: PEPPER_ID,
                        AgentName: 'Pepper',
                        Instructions: 'Start Monday briefs with a dry one-liner about Q4.',
                        IsRootOrTemplate: false,
                    },
                ],
            });

            expect(block).not.toBeNull();
            expect(block).toContain('### Persona & Communication Style');
            expect(block).toContain('You are **Pepper** (voice persona: **Sage**)');
            expect(block).toContain('Direct, playful, a touch sarcastic and genuinely funny');
            expect(block).toContain('Short punchy replies with crisp bullet points');
            expect(block).toContain('### Custom & Inherited Instructions');
            expect(block).toContain('Template / Organization (Chief of Staff)');
            expect(block).toContain('Personal Standing Instructions (Pepper)');
            expect(block).toContain('### Audience-Aware Tone Guardrail');
            expect(block).toContain('owner (Alice)');
            expect(block).toContain('external emails, calendar invites, or peer Agent Channel messages');
        });

        it('omits Audience-Aware Tone Guardrail when only template/org instructions exist and no personal tone', () => {
            const block = BuildAgentPersonaAndInstructionsBlock({
                AgentName: 'Chief of Staff',
                Persona: null,
                StackedInstructions: [
                    {
                        AgentID: COS_ID,
                        AgentName: 'Chief of Staff',
                        Instructions: 'Follow company reporting conventions.',
                        IsRootOrTemplate: true,
                    },
                ],
            });
            expect(block).not.toBeNull();
            expect(block).toContain('### Custom & Inherited Instructions');
            expect(block).not.toContain('### Audience-Aware Tone Guardrail');
        });
    });

    describe('BaseAgent.InjectAgentPersonaAndInstructions', () => {
        it('does not inject model-level Audio voice fallback (e.g. Shimmer) when agent has no assigned AIAgentPersona rows', () => {
            mockEngine.ResolveAgentPersona.mockReturnValueOnce({
                Persona: {
                    Name: 'Shimmer',
                    Description: 'Bright, uplifting, and cheerful voice',
                    Tone: 'Bright and cheerful',
                    SpeakingStyle: 'Upbeat',
                } as MJAIPersonaEntity,
                AgentPersona: undefined,
                Tone: 'Bright and cheerful',
                SpeakingStyle: 'Upbeat',
            });

            const agent = new TestablePersonaAgent();
            const messages: ChatMessage[] = [{ role: 'user', content: 'Hello' }];
            agent.CallInjectAgentPersonaAndInstructions(
                { ID: COS_ID, Name: 'Sage' } as MJAIAgentEntityExtended,
                messages
            );

            expect(messages).toHaveLength(1);
            expect(JSON.stringify(messages)).not.toContain('Shimmer');
            expect(JSON.stringify(messages)).not.toContain('Persona & Communication Style');
        });

        it('injects Persona & Communication Style when agent has an assigned AIAgentPersona row', () => {
            mockEngine.ResolveAgentPersona.mockReturnValueOnce({
                Persona: {
                    Name: 'Sage',
                    Description: 'Thoughtful advisor',
                } as MJAIPersonaEntity,
                AgentPersona: { ID: 'ap-1', AgentID: COS_ID, PersonaID: 'p-1' } as MJAIAgentPersonaEntity,
                Tone: 'Calm and analytical',
                SpeakingStyle: 'Concise',
            });

            const agent = new TestablePersonaAgent();
            const messages: ChatMessage[] = [{ role: 'user', content: 'Hello' }];
            agent.CallInjectAgentPersonaAndInstructions(
                { ID: COS_ID, Name: 'Sage' } as MJAIAgentEntityExtended,
                messages
            );

            expect(messages).toHaveLength(2);
            expect(messages[0].role).toBe('system');
            expect(String(messages[0].content)).toContain('### Persona & Communication Style');
            expect(String(messages[0].content)).toContain('Calm and analytical');
        });

        it('injects Persona & Communication Style when userPolicy specifies PreferredPersonaID', () => {
            mockEngine.ResolveAgentPersona.mockReturnValueOnce({
                Persona: {
                    Name: 'Onyx',
                    Description: 'Direct voice',
                } as MJAIPersonaEntity,
                AgentPersona: undefined,
                Tone: 'Direct',
                SpeakingStyle: 'Brief',
            });

            const agent = new TestablePersonaAgent();
            const messages: ChatMessage[] = [{ role: 'user', content: 'Hello' }];
            agent.CallInjectAgentPersonaAndInstructions(
                { ID: COS_ID, Name: 'Sage' } as MJAIAgentEntityExtended,
                messages,
                { PreferredPersonaID: 'p-onyx' } as MJAIAgentUserPolicyEntity
            );

            expect(messages).toHaveLength(2);
            expect(String(messages[0].content)).toContain('### Persona & Communication Style');
            expect(String(messages[0].content)).toContain('Onyx');
        });
    });

    describe('AgentContextInjector sibling isolation and org-note inheritance', () => {
        it('inherits org-wide notes from BaseAgentID ancestors while isolating sibling instance notes', () => {
            const injector = new TestableAgentContextInjector();
            const notes: MJAIAgentNoteEntity[] = [
                makeNote({ ID: 'n-org-cos', AgentID: COS_ID, UserID: null, Note: 'Org policy: no Friday deploys' }),
                makeNote({ ID: 'n-user-cos', AgentID: COS_ID, UserID: USER_ALICE_ID, Note: 'Legacy CoS user note' }),
                makeNote({ ID: 'n-pepper', AgentID: PEPPER_ID, UserID: USER_ALICE_ID, Note: 'Pepper private memory' }),
                makeNote({ ID: 'n-cato', AgentID: CATO_ID, UserID: USER_ALICE_ID, Note: 'Cato private memory' }),
                makeNote({ ID: 'n-global', AgentID: null, UserID: USER_ALICE_ID, Note: 'Cross-agent Alice pref' }),
            ];

            const pepperNotes = injector.FilterNotes(notes, { agentId: PEPPER_ID, userId: USER_ALICE_ID }).map((n) => n.ID);
            expect(pepperNotes).toContain('n-org-cos'); // inherited org note from BaseAgentID ancestor
            expect(pepperNotes).toContain('n-pepper'); // Pepper's own private note
            expect(pepperNotes).toContain('n-global'); // cross-agent user note (AgentID == null)
            expect(pepperNotes).not.toContain('n-cato'); // sibling Cato's memory is strictly isolated!
            expect(pepperNotes).not.toContain('n-user-cos'); // parent per-user note does NOT bleed into Pepper!

            const catoNotes = injector.FilterNotes(notes, { agentId: CATO_ID, userId: USER_ALICE_ID }).map((n) => n.ID);
            expect(catoNotes).toContain('n-org-cos');
            expect(catoNotes).toContain('n-cato');
            expect(catoNotes).not.toContain('n-pepper');
        });
    });

    describe('AgentWakeTriggerService.ResolvePrimaryUserAgentInstance', () => {
        it('resolves the user primary derived instance (Pepper) over secondary sibling (Cato)', async () => {
            const resolved = await AgentWakeTriggerService.Instance.ResolvePrimaryUserAgentInstance(
                COS_ID,
                USER_ALICE_ID
            );
            expect(resolved.ID).toBe(PEPPER_ID);
            expect(resolved.Name).toBe('Pepper');
        });

        it('falls back to the base agent when a user has no derived instances', async () => {
            const resolved = await AgentWakeTriggerService.Instance.ResolvePrimaryUserAgentInstance(
                COS_ID,
                USER_BOB_ID
            );
            expect(resolved.ID).toBe(COS_ID);
            expect(resolved.Name).toBe('Chief of Staff');
        });

        it('Scenario 5a: resolves L1 and L2 targets to Alice L3 primary while keeping explicit L3 secondary pinned', async () => {
            const L1_ID = '33333333-0000-4000-8000-000000000001';
            const L2_ID = '33333333-0000-4000-8000-000000000002';
            const L3_PRIMARY = '33333333-0000-4000-8000-000000000003';
            const L3_SECONDARY = '33333333-0000-4000-8000-000000000004';
            mockEngine.Agents.push(
                { ID: L1_ID, Name: 'Core CoS', BaseAgentID: null, OwnerUserID: null, IsPrimaryInstance: false, Status: 'Active', DriverClass: null, TypeID: 't', InstantiationMode: 'Optional' },
                { ID: L2_ID, Name: 'Org CoS Template', BaseAgentID: L1_ID, OwnerUserID: USER_BOB_ID, IsPrimaryInstance: true, Status: 'Active', DriverClass: null, TypeID: 't', InstantiationMode: 'Required' },
                { ID: L3_PRIMARY, Name: 'Alice Primary', BaseAgentID: L2_ID, OwnerUserID: USER_ALICE_ID, IsPrimaryInstance: true, Status: 'Active', DriverClass: null, TypeID: 't', InstantiationMode: 'None' },
                { ID: L3_SECONDARY, Name: 'Alice Secondary', BaseAgentID: L2_ID, OwnerUserID: USER_ALICE_ID, IsPrimaryInstance: false, Status: 'Active', DriverClass: null, TypeID: 't', InstantiationMode: 'None' }
            );

            expect((await AgentWakeTriggerService.Instance.ResolvePrimaryUserAgentInstance(L1_ID, USER_ALICE_ID)).ID).toBe(L3_PRIMARY);
            expect((await AgentWakeTriggerService.Instance.ResolvePrimaryUserAgentInstance(L2_ID, USER_ALICE_ID)).ID).toBe(L3_PRIMARY);
            // Explicit concrete leaf stays pinned
            expect((await AgentWakeTriggerService.Instance.ResolvePrimaryUserAgentInstance(L3_SECONDARY, USER_ALICE_ID)).ID).toBe(L3_SECONDARY);
        });

        it('Scenario 5b: when Carol has no L3 under L1, routes to Optional L2 directly and fails closed on Required L2', async () => {
            const CAROL_ID = '22222222-0000-4000-8000-000000000099';
            const carolUser = { ID: CAROL_ID, UserRoles: [] } as unknown as import('@memberjunction/core').UserInfo;
            const L1_OPT_ID = '44444444-0000-4000-8000-000000000001';
            const L2_OPT_ID = '44444444-0000-4000-8000-000000000002';
            const L1_REQ_ID = '55555555-0000-4000-8000-000000000001';
            const L2_REQ_ID = '55555555-0000-4000-8000-000000000002';

            mockEngine.Agents.push(
                { ID: L1_OPT_ID, Name: 'Core Research', BaseAgentID: null, OwnerUserID: null, IsPrimaryInstance: false, Status: 'Active', DriverClass: null, TypeID: 't', InstantiationMode: 'Optional' },
                { ID: L2_OPT_ID, Name: 'Org Optional Research', BaseAgentID: L1_OPT_ID, OwnerUserID: USER_BOB_ID, IsPrimaryInstance: false, Status: 'Active', DriverClass: null, TypeID: 't', InstantiationMode: 'Optional' },
                { ID: L1_REQ_ID, Name: 'Core Exec CoS', BaseAgentID: null, OwnerUserID: null, IsPrimaryInstance: false, Status: 'Active', DriverClass: null, TypeID: 't', InstantiationMode: 'Optional' },
                { ID: L2_REQ_ID, Name: 'Org Required CoS', BaseAgentID: L1_REQ_ID, OwnerUserID: USER_BOB_ID, IsPrimaryInstance: false, Status: 'Active', DriverClass: null, TypeID: 't', InstantiationMode: 'Required' }
            );

            // Optional L2: routes directly to L2 (never raw L1)
            const optRes = await AgentWakeTriggerService.Instance.ResolvePrimaryUserAgentInstance(L1_OPT_ID, CAROL_ID, carolUser);
            expect(optRes.ID).toBe(L2_OPT_ID);
            expect(optRes.OnboardingRequired).toBeUndefined();

            // Required L2 (addressed via L1): flags OnboardingRequired with clear diagnostic
            const reqRes = await AgentWakeTriggerService.Instance.ResolvePrimaryUserAgentInstance(L1_REQ_ID, CAROL_ID, carolUser);
            expect(reqRes.ID).toBe(L2_REQ_ID);
            expect(reqRes.OnboardingRequired).toBe(true);
            expect(reqRes.OnboardingRequiredMessage).toBe("User has not onboarded required template 'Org Required CoS'");

            // Direct Required L2 target (no deeper template below it) ALSO flags OnboardingRequired!
            const directL2Req = await AgentWakeTriggerService.Instance.ResolvePrimaryUserAgentInstance(L2_REQ_ID, CAROL_ID, carolUser);
            expect(directL2Req.ID).toBe(L2_REQ_ID);
            expect(directL2Req.OnboardingRequired).toBe(true);
            expect(directL2Req.OnboardingRequiredMessage).toBe("User has not onboarded required template 'Org Required CoS'");

            // Direct Required L2 target when Carol lacks CanRun -> fails closed with PermissionDenied + OnboardingRequired
            mockEngine.CanUserRunAgentSync.mockReturnValueOnce(false);
            const directL2Denied = await AgentWakeTriggerService.Instance.ResolvePrimaryUserAgentInstance(L2_REQ_ID, CAROL_ID, carolUser);
            expect(directL2Denied.PermissionDenied).toBe(true);
            expect(directL2Denied.OnboardingRequired).toBe(true);

            // Name-based target resolves identically to UUID in hot cache
            const byNameRes = await AgentWakeTriggerService.Instance.ResolvePrimaryUserAgentInstance('Core Exec CoS', CAROL_ID, carolUser);
            expect(byNameRes.ID).toBe(L2_REQ_ID);
            expect(byNameRes.OnboardingRequired).toBe(true);

            // Fail-closed when target UserInfo cannot be resolved (UserCache miss + no contextUser match)
            const missingUserRes = await AgentWakeTriggerService.Instance.ResolvePrimaryUserAgentInstance(L1_REQ_ID, CAROL_ID);
            expect(missingUserRes.ID).toBe(L1_REQ_ID);
            expect(missingUserRes.OnboardingRequired).toBeUndefined();

            // Direct Optional L2 target MUST fail closed when targetUser cannot be resolved
            const optUnresolvedUser = await AgentWakeTriggerService.Instance.ResolvePrimaryUserAgentInstance(L2_OPT_ID, CAROL_ID);
            expect(optUnresolvedUser.PermissionDenied).toBe(true);
            expect(optUnresolvedUser.OnboardingRequired).toBe(true);
            expect(optUnresolvedUser.OnboardingRequiredMessage).toBe(
                "User does not have permission to run template 'Org Optional Research'"
            );
        });

        it('Scenario 5 (cold DB fallback): excludes templates, enforces RBAC, traverses 4-level hops, and gates direct Required L2', async () => {
            const L1_DB = '66666666-0000-4000-8000-000000000001';
            const L2_DB = '66666666-0000-4000-8000-000000000002';
            const L3_DEPT_DB = '66666666-0000-4000-8000-000000000003';
            const L3_PRIVATE_DB = '66666666-0000-4000-8000-000000000005';
            const L4_ALICE_DB = '66666666-0000-4000-8000-000000000004';
            const CAROL_ID = '22222222-0000-4000-8000-000000000088';
            const SALES_ROLE_ID = '77777777-0000-4000-8000-000000000001';
            const carolUser = { ID: CAROL_ID, UserRoles: [{ RoleID: SALES_ROLE_ID }] } as unknown as import('@memberjunction/core').UserInfo;

            // None of these are in mockEngine.Agents -> forces cold DB fallback path!
            const fakeProvider = {
                RunView: vi.fn(async (params: { EntityName?: string; ExtraFilter?: string; Fields?: string[] }) => {
                    const entity = params.EntityName ?? '';
                    const filter = params.ExtraFilter ?? '';
                    if (entity === 'MJ: AI Agent Permissions') {
                        const rows: Array<Record<string, string | boolean | null>> = [
                            // Every signed-in user may run the root; with no rows it would be owner-only and close the whole chain.
                            { AgentID: L1_DB, Type: 'Everyone', UserID: null, RoleID: null, CanView: true, CanRun: true, CanEdit: false, CanDelete: false, CanInstantiate: true },
                            // Carol (via SALES_ROLE_ID) can run L2_DB and L3_DEPT_DB, NOT L3_PRIVATE_DB (owned by Bob, 0 Carol ACLs)
                            { AgentID: L2_DB, Type: 'Role', UserID: null, RoleID: SALES_ROLE_ID, CanView: true, CanRun: true, CanEdit: false, CanDelete: false },
                            { AgentID: L3_DEPT_DB, Type: 'Role', UserID: null, RoleID: SALES_ROLE_ID, CanView: true, CanRun: true, CanEdit: false, CanDelete: false },
                            { AgentID: L3_PRIVATE_DB, Type: 'User', UserID: USER_BOB_ID, RoleID: null, CanView: true, CanRun: true, CanEdit: true, CanDelete: false },
                        ];
                        // Return only the requested columns, as the database does, so a read that
                        // leaves out `Type` cannot see the Everyone grant.
                        const fields = params.Fields;
                        return {
                            Success: true,
                            Results: fields ? rows.map((r) => Object.fromEntries(fields.map((f) => [f, r[f]]))) : rows,
                        };
                    }
                    if (entity === 'MJ: Users') {
                        return { Success: true, Results: filter.includes(CAROL_ID) ? [{ ID: CAROL_ID }] : [] };
                    }
                    if (entity === 'MJ: User Roles') {
                        return { Success: true, Results: filter.includes(CAROL_ID) ? [{ RoleID: SALES_ROLE_ID }] : [] };
                    }
                    // Name lookup for cold DB name-based target
                    if (filter.includes("'sales cos'")) {
                        return {
                            Success: true,
                            Results: [
                                { ID: L3_DEPT_DB, Name: 'Sales CoS', BaseAgentID: L2_DB, RootBaseAgentID: L1_DB, OwnerUserID: USER_BOB_ID, InstantiationMode: 'Required' },
                            ],
                        };
                    }
                    // Name collision test: Bob's personal L3 named 'Core CoS' appears BEFORE L1 root 'Core CoS'
                    if (filter.includes("'core cos'")) {
                        return {
                            Success: true,
                            Results: [
                                { ID: '66666666-0000-4000-8000-000000000099', Name: 'Core CoS', BaseAgentID: L2_DB, RootBaseAgentID: L1_DB, OwnerUserID: USER_BOB_ID, InstantiationMode: 'None' },
                                { ID: L1_DB, Name: 'Core CoS', BaseAgentID: null, RootBaseAgentID: null, OwnerUserID: null, InstantiationMode: 'Optional' },
                            ],
                        };
                    }
                    // Direct 1-hop / RootBaseAgentID query misses when targeting intermediate L2_DB for L4_ALICE_DB
                    if (filter.includes(`RootBaseAgentID='${L2_DB}'`) || filter.includes(`RootBaseAgentID='${L1_DB}'`) || filter.includes(`RootBaseAgentID='${L3_DEPT_DB}'`)) {
                        return { Success: true, Results: [] };
                    }
                    if (filter.includes(`OwnerUserID='${USER_ALICE_ID}'`)) {
                        return {
                            Success: true,
                            Results: [
                                {
                                    ID: L4_ALICE_DB,
                                    Name: 'Alice Deep L4',
                                    BaseAgentID: L3_DEPT_DB,
                                    RootBaseAgentID: L1_DB,
                                    OwnerUserID: USER_ALICE_ID,
                                    IsPrimaryInstance: true,
                                    InstantiationMode: 'None',
                                },
                            ],
                        };
                    }
                    if (filter.includes(`OwnerUserID='${CAROL_ID}'`)) {
                        return { Success: true, Results: [] };
                    }
                    // Ancestor hydration or template/target lookup query
                    return {
                        Success: true,
                        Results: [
                            { ID: L1_DB, Name: 'Core CoS', BaseAgentID: null, RootBaseAgentID: null, OwnerUserID: null, InstantiationMode: 'Optional' },
                            { ID: L2_DB, Name: 'Org CoS', BaseAgentID: L1_DB, RootBaseAgentID: L1_DB, OwnerUserID: USER_BOB_ID, InstantiationMode: 'Required' },
                            { ID: L3_DEPT_DB, Name: 'Sales CoS', BaseAgentID: L2_DB, RootBaseAgentID: L1_DB, OwnerUserID: USER_BOB_ID, InstantiationMode: 'Required' },
                            { ID: L3_PRIVATE_DB, Name: 'Exec Secret CoS', BaseAgentID: L2_DB, RootBaseAgentID: L1_DB, OwnerUserID: USER_BOB_ID, InstantiationMode: 'Required' },
                        ],
                    };
                }),
            };

            // Intermediate L2 target resolves Alice's 4-level L4 personal instance via DB chain walk
            const aliceResolved = await AgentWakeTriggerService.Instance.ResolvePrimaryUserAgentInstance(
                L2_DB,
                USER_ALICE_ID,
                undefined,
                fakeProvider as unknown as import('@memberjunction/core').IMetadataProvider
            );
            expect(aliceResolved.ID).toBe(L4_ALICE_DB);

            // Carol gets L3_DEPT_DB (permitted via SALES_ROLE_ID), NEVER L3_PRIVATE_DB (even though alphabetically 'Exec Secret CoS' < 'Sales CoS'!)
            const carolResolved = await AgentWakeTriggerService.Instance.ResolvePrimaryUserAgentInstance(
                L1_DB,
                CAROL_ID,
                carolUser,
                fakeProvider as unknown as import('@memberjunction/core').IMetadataProvider
            );
            expect(carolResolved.ID).toBe(L3_DEPT_DB);
            expect(carolResolved.OnboardingRequired).toBe(true);
            expect(carolResolved.OnboardingRequiredMessage).toBe("User has not onboarded required template 'Sales CoS'");

            // Direct Required L3_DEPT_DB target (addressed by Name!) gates with OnboardingRequired
            const carolDirectByName = await AgentWakeTriggerService.Instance.ResolvePrimaryUserAgentInstance(
                'Sales CoS',
                CAROL_ID,
                carolUser,
                fakeProvider as unknown as import('@memberjunction/core').IMetadataProvider
            );
            expect(carolDirectByName.ID).toBe(L3_DEPT_DB);
            expect(carolDirectByName.OnboardingRequired).toBe(true);

            // Direct Required L3_PRIVATE_DB target fails closed with PermissionDenied for Carol
            const carolPrivateDirect = await AgentWakeTriggerService.Instance.ResolvePrimaryUserAgentInstance(
                L3_PRIVATE_DB,
                CAROL_ID,
                carolUser,
                fakeProvider as unknown as import('@memberjunction/core').IMetadataProvider
            );
            expect(carolPrivateDirect.PermissionDenied).toBe(true);
            expect(carolPrivateDirect.OnboardingRequired).toBe(true);

            // Unknown user (not in UserCache AND not in MJ: Users) fails closed: never surfaces L3_DEPT_DB or L3_PRIVATE_DB
            const UNKNOWN_USER_ID = '22222222-0000-4000-8000-000000000077';
            const unknownResolved = await AgentWakeTriggerService.Instance.ResolvePrimaryUserAgentInstance(
                L1_DB,
                UNKNOWN_USER_ID,
                undefined,
                fakeProvider as unknown as import('@memberjunction/core').IMetadataProvider
            );
            expect(unknownResolved.ID).toBe(L1_DB);
            expect(unknownResolved.OnboardingRequired).toBeUndefined();

            // Cold DB name collision: Bob's personal L3 named 'Core CoS' NEVER shadows L1 root catalog 'Core CoS' for Carol
            const carolRootByName = await AgentWakeTriggerService.Instance.ResolvePrimaryUserAgentInstance(
                'Core CoS',
                CAROL_ID,
                carolUser,
                fakeProvider as unknown as import('@memberjunction/core').IMetadataProvider
            );
            expect(carolRootByName.ID).toBe(L3_DEPT_DB);
            expect(carolRootByName.OnboardingRequired).toBe(true);
        });
    });

    describe('CreateAgentInstance inherited DriverClass resolution', () => {
        it('instantiates the ancestor BaseAgent subclass when a derived agent leaves DriverClass null', async () => {
            expect(MJGlobal.Instance.ClassFactory).toBeDefined();
            const derivedRow = mockEngine.Agents.find((a) => a.ID === QB_DERIVED_ID)! as MJAIAgentEntityExtended;
            const instance = await CreateAgentInstance(derivedRow);
            expect(instance).toBeInstanceOf(TestInheritedDriverAgent);
        });
    });
});
