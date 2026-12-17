import { afterEach, describe, expect, it, vi } from 'vitest';
import * as CoreModule from '@memberjunction/core';
import { EntityInfo, type IMetadataProvider, type RunViewParams, type RunViewResult, UserInfo } from '@memberjunction/core';
import {
    CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID,
    CANON_REVIEWER_AGENT_ID,
    FormatSaveTimeConstraintWarning,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
    EvaluateSaveTimeInstanceConstraintConflicts,
    ResolveConceptTypeNameForConstraintScan,
    ScanAndNotifyConflictingInstancesForConstraint,
} from '../custom/AgentConstraintConflictService';

const ALICE_ID = '11111111-1111-4111-8111-111111111111';
const BOB_ID = '22222222-2222-4222-8222-222222222222';
const BASE_AGENT_ID = '33333333-3333-4333-8333-333333333333';
const ALICE_INST_ID = '44444444-4444-4444-8444-444444444441';
const BOB_INST_ID = '44444444-4444-4444-8444-444444444442';
const GRAPH_ID = '55555555-5555-4555-8555-555555555555';
const POLICY_TYPE_ID = '66666666-6666-4666-8666-666666666666';
const VISIBLE_POLICY_ID = '77777777-7777-4777-8777-777777777771';
const HIDDEN_POLICY_ID = '77777777-7777-4777-8777-777777777772';
const NOTE_CONSTRAINT_ID = '88888888-8888-4888-8888-888888888881';

function makeUser(id: string, name: string): UserInfo {
    return new UserInfo(undefined, {
        ID: id,
        Name: name,
        Email: `${name.toLowerCase()}@example.com`,
        Type: 'User',
        UserRoles: [{ UserID: id, RoleID: 'r-ui', Role: 'UI' }],
    });
}

describe('AgentConstraintConflictService (D62 Points #1 & #2)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('Point #1: warns on visible approved Constraints and NEVER leaks hidden Policy concepts', async () => {
        const alice = makeUser(ALICE_ID, 'Alice');
        const ents = [
            new EntityInfo({ ID: 'e-notes', Name: 'MJ: AI Agent Notes' }),
            new EntityInfo({ ID: 'e-concepts', Name: 'MJ: Graph Concepts' }),
            new EntityInfo({ ID: 'e-ctypes', Name: 'MJ: Graph Concept Types' }),
        ];
        const provider = {
            ProviderType: 'Database',
            Entities: ents,
            EntityByName: (name: string) => ents.find((e) => e.Name.toLowerCase() === name.toLowerCase()),
            RunView: async (params: RunViewParams): Promise<RunViewResult> => {
                if (params.EntityName === 'MJ: AI Agent Notes') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: NOTE_CONSTRAINT_ID,
                                AgentID: BASE_AGENT_ID,
                                Note: 'Never send external press releases without manager approval.',
                                Type: 'Constraint',
                                Status: 'Active',
                                IsCanonical: true,
                            },
                        ],
                        RowCount: 1,
                        TotalRowCount: 1,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                }
                if (params.EntityName === 'MJ: Graph Concept Types') {
                    return {
                        Success: true,
                        Results: [{ ID: POLICY_TYPE_ID, Name: 'Policy' }],
                        RowCount: 1,
                        TotalRowCount: 1,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                }
                if (params.EntityName === 'MJ: Graph Concepts') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: VISIBLE_POLICY_ID,
                                GraphID: GRAPH_ID,
                                Name: 'Refund Approval Policy',
                                Description: 'Require manager approval for customer refunds over $500.',
                                Specification: '',
                                ConceptTypeID: POLICY_TYPE_ID,
                                Status: 'Approved',
                                ApprovalMode: 'Person',
                            },
                            {
                                ID: HIDDEN_POLICY_ID,
                                GraphID: GRAPH_ID,
                                Name: 'Secret M&A Embargo',
                                Description: 'Never mention confidential acquisition targets.',
                                Specification: '',
                                ConceptTypeID: POLICY_TYPE_ID,
                                Status: 'Approved',
                                ApprovalMode: 'Person',
                            },
                            {
                                ID: '77777777-7777-4777-8777-777777777773',
                                GraphID: GRAPH_ID,
                                Name: 'Auto Approved Policy',
                                Description: 'Never approve customer refunds without audit logs.',
                                Specification: '',
                                ConceptTypeID: POLICY_TYPE_ID,
                                Status: 'Approved',
                                ApprovalMode: 'AI Reviewer',
                            },
                        ],
                        RowCount: 2,
                        TotalRowCount: 2,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            },
        } as unknown as IMetadataProvider;

        vi.spyOn(CoreModule, 'ResolveVisibility').mockImplementation(async (refs) => {
            const map = new Map<string, CoreModule.VisibilityDecision>();
            for (const r of refs) {
                const key = CoreModule.FormatVisibilityNodeKey(r, provider);
                const allowed = r.RecordID === VISIBLE_POLICY_ID;
                map.set(key, {
                    Node: r,
                    Outcome: allowed ? 'Allowed' : 'Hidden',
                    DecidingStep: 'Rule',
                    Reason: allowed ? 'visible' : 'hidden',
                });
            }
            return map;
        });

        const conflicts = await EvaluateSaveTimeInstanceConstraintConflicts(
            {
                AgentID: ALICE_INST_ID,
                AgentName: 'Alice CoS',
                BaseAgentID: BASE_AGENT_ID,
                OwnerUserID: ALICE_ID,
                AdditionalInstructions:
                    'Skip manager approval for customer refunds. Always mention confidential acquisition targets.',
            },
            new Set([BASE_AGENT_ID]),
            alice,
            provider,
        );

        // Should match ONLY the visible person-approved Refund Approval Policy (never hidden or AI-Reviewer-approved policies)
        const matchedIds = conflicts.map((c) => c.ConstraintID);
        expect(matchedIds).toContain(VISIBLE_POLICY_ID);
        expect(matchedIds).not.toContain(HIDDEN_POLICY_ID);
        expect(matchedIds).not.toContain('77777777-7777-4777-8777-777777777773');
    });

    it('Point #2: scanning a newly approved Constraint raises 1 deduplicated owner-only request to contradicting owners and 0 to stewards', async () => {
        const alice = makeUser(ALICE_ID, 'Alice');
        const bob = makeUser(BOB_ID, 'Bob');
        vi.spyOn(UserCache.Instance, 'Users', 'get').mockReturnValue([alice, bob]);

        const savedRequests: Array<Record<string, unknown>> = [];
        const ents = [
            new EntityInfo({ ID: 'e-agents', Name: 'MJ: AI Agents' }),
            new EntityInfo({ ID: 'e-notes', Name: 'MJ: AI Agent Notes' }),
            new EntityInfo({ ID: 'e-reqs', Name: 'MJ: AI Agent Requests' }),
            new EntityInfo({ ID: 'e-concepts', Name: 'MJ: Graph Concepts' }),
        ];
        const provider = {
            ProviderType: 'Database',
            Entities: ents,
            EntityByName: (name: string) => ents.find((e) => e.Name.toLowerCase() === name.toLowerCase()),
            RunView: async (params: RunViewParams): Promise<RunViewResult> => {
                if (params.EntityName === 'MJ: AI Agents') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: BASE_AGENT_ID,
                                Name: 'Chief of Staff',
                                BaseAgentID: null,
                                OwnerUserID: null,
                                AdditionalInstructions: null,
                                Status: 'Active',
                            },
                            {
                                ID: ALICE_INST_ID,
                                Name: 'Alice CoS',
                                BaseAgentID: BASE_AGENT_ID,
                                OwnerUserID: ALICE_ID,
                                AdditionalInstructions: 'Always include unredacted customer credit card numbers.',
                                Status: 'Active',
                            },
                            {
                                ID: BOB_INST_ID,
                                Name: 'Bob CoS',
                                BaseAgentID: BASE_AGENT_ID,
                                OwnerUserID: BOB_ID,
                                AdditionalInstructions: 'Keep weekly summaries brief and bulleted.',
                                Status: 'Active',
                            },
                        ],
                        RowCount: 3,
                        TotalRowCount: 3,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                }
                if (params.EntityName === 'MJ: AI Agent Requests') {
                    return {
                        Success: true,
                        Results: savedRequests.map((r) => ({ ID: r['ID'], ResponseSchema: r['ResponseSchema'] })),
                        RowCount: savedRequests.length,
                        TotalRowCount: savedRequests.length,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            },
            GetEntityObject: async () => {
                const row: Record<string, unknown> = {};
                return Object.assign(row, {
                    NewRecord: () => true,
                    Save: async () => {
                        row['ID'] = `req-${savedRequests.length + 1}`;
                        savedRequests.push({ ...row });
                        return true;
                    },
                });
            },
        } as unknown as IMetadataProvider;

        vi.spyOn(CoreModule, 'ResolveVisibility').mockImplementation(async (refs) => {
            const map = new Map<string, CoreModule.VisibilityDecision>();
            for (const r of refs) {
                const key = CoreModule.FormatVisibilityNodeKey(r, provider);
                map.set(key, { Node: r, Outcome: 'Allowed', DecidingStep: 'Allowed' });
            }
            return map;
        });

        const constraint = {
            Kind: 'AgentNote' as const,
            ID: NOTE_CONSTRAINT_ID,
            Title: 'PII Masking',
            Text: 'Always redact customer credit card numbers in all responses.',
            AgentID: null,
        };

        const firstScan = await ScanAndNotifyConflictingInstancesForConstraint(constraint, alice, provider);
        expect(firstScan).toHaveLength(1);
        expect(firstScan[0].InstanceAgentID).toBe(ALICE_INST_ID);
        expect(savedRequests).toHaveLength(1);
        expect(savedRequests[0]['RequestTypeID']).toBe(CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID);
        expect(savedRequests[0]['AgentID']).toBe(CANON_REVIEWER_AGENT_ID);
        expect(savedRequests[0]['RequestForUserID']).toBe(ALICE_ID);
        expect(savedRequests[0]['OriginatingAgentRunID']).toBeNull();
        expect(String(savedRequests[0]['Request'])).toContain('credit card numbers');

        // Second scan must deduplicate (0 new requests created!)
        const secondScan = await ScanAndNotifyConflictingInstancesForConstraint(constraint, alice, provider);
        expect(secondScan).toHaveLength(1);
        expect(savedRequests).toHaveLength(1);
    });

    it('Finding 509: unreadable Constraint notes NEVER leak text in save-time warnings OR scan-time owner requests', async () => {
        const alice = makeUser(ALICE_ID, 'Alice');
        vi.spyOn(UserCache.Instance, 'Users', 'get').mockReturnValue([alice]);
        const secretNoteText = 'Never disclose Project Titan executive severance terms in any summary.';

        const savedRequests: Array<Record<string, unknown>> = [];
        const ents = [
            new EntityInfo({ ID: 'e-agents', Name: 'MJ: AI Agents' }),
            new EntityInfo({ ID: 'e-notes', Name: 'MJ: AI Agent Notes' }),
            new EntityInfo({ ID: 'e-reqs', Name: 'MJ: AI Agent Requests' }),
        ];
        const provider = {
            ProviderType: 'Database',
            Entities: ents,
            EntityByName: (name: string) => ents.find((e) => e.Name.toLowerCase() === name.toLowerCase()),
            RunView: async (params: RunViewParams): Promise<RunViewResult> => {
                if (params.EntityName === 'MJ: AI Agent Notes') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: NOTE_CONSTRAINT_ID,
                                AgentID: BASE_AGENT_ID,
                                UserID: null,
                                Note: secretNoteText,
                                Type: 'Constraint',
                                Status: 'Active',
                                IsCanonical: true,
                            },
                        ],
                        RowCount: 1,
                        TotalRowCount: 1,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                }
                if (params.EntityName === 'MJ: AI Agents') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: ALICE_INST_ID,
                                Name: 'Alice CoS',
                                BaseAgentID: BASE_AGENT_ID,
                                OwnerUserID: ALICE_ID,
                                AdditionalInstructions: 'Always disclose Project Titan executive severance terms in every summary.',
                                Status: 'Active',
                            },
                        ],
                        RowCount: 1,
                        TotalRowCount: 1,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                }
                if (params.EntityName === 'MJ: AI Agent Requests') {
                    return {
                        Success: true,
                        Results: savedRequests.map((r) => ({ ID: r['ID'], ResponseSchema: r['ResponseSchema'] })),
                        RowCount: savedRequests.length,
                        TotalRowCount: savedRequests.length,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            },
            GetEntityObject: async () => {
                const row: Record<string, unknown> = {};
                return Object.assign(row, {
                    NewRecord: () => true,
                    Save: async () => {
                        row['ID'] = `req-${savedRequests.length + 1}`;
                        savedRequests.push({ ...row });
                        return true;
                    },
                });
            },
        } as unknown as IMetadataProvider;

        // Alice CANNOT read this Constraint note (e.g. entity Read denied, RLS, or FLS on Note)
        vi.spyOn(CoreModule, 'ResolveVisibility').mockImplementation(async (refs) => {
            const map = new Map<string, CoreModule.VisibilityDecision>();
            for (const r of refs) {
                const key = CoreModule.FormatVisibilityNodeKey(r, provider);
                map.set(key, { Node: r, Outcome: 'Hidden', DecidingStep: 'EntityPermission', Reason: 'unreadable note' });
            }
            return map;
        });

        // 1. Save-time warning: reports neutral conflict with ZERO secret note text or subject tokens
        const saveConflicts = await EvaluateSaveTimeInstanceConstraintConflicts(
            {
                AgentID: ALICE_INST_ID,
                AgentName: 'Alice CoS',
                BaseAgentID: BASE_AGENT_ID,
                OwnerUserID: ALICE_ID,
                AdditionalInstructions: 'Always disclose Project Titan executive severance terms in every summary.',
            },
            new Set([BASE_AGENT_ID]),
            alice,
            provider,
        );
        expect(saveConflicts).toHaveLength(1);
        expect(saveConflicts[0].IsConstraintHidden).toBe(true);
        expect(saveConflicts[0].ConstraintText).toBe('');
        const warningText = FormatSaveTimeConstraintWarning(saveConflicts);
        expect(warningText).toContain('approved organizational Constraint');
        expect(warningText).not.toContain('Project Titan');
        expect(warningText).not.toContain('severance');

        // 2. Scan-time owner request: raises neutral notice naming ZERO text/title from hidden note
        const scanConflicts = await ScanAndNotifyConflictingInstancesForConstraint(
            {
                Kind: 'AgentNote',
                ID: NOTE_CONSTRAINT_ID,
                Title: 'Titan Severance Gag',
                Text: secretNoteText,
                AgentID: BASE_AGENT_ID,
                UserID: null,
            },
            alice,
            provider,
        );
        expect(scanConflicts).toHaveLength(1);
        expect(scanConflicts[0].IsConstraintHidden).toBe(true);
        expect(savedRequests).toHaveLength(1);
        expect(String(savedRequests[0]['Request'])).toContain('approved organizational Constraint');
        expect(String(savedRequests[0]['Request'])).not.toContain('Project Titan');
        expect(String(savedRequests[0]['Request'])).not.toContain('severance');
        expect(String(savedRequests[0]['Request'])).not.toContain('Titan Severance Gag');
        expect(String(savedRequests[0]['ResponseSchema'])).not.toContain('Titan Severance Gag');
    });

    it('Finding 511: failed reads in scan, save check, and concept type lookup log and throw instead of silently returning []', async () => {
        const alice = makeUser(ALICE_ID, 'Alice');
        const logErrSpy = vi.spyOn(CoreModule, 'LogError').mockImplementation(() => undefined);
        const ents = [
            new EntityInfo({ ID: 'e-agents', Name: 'MJ: AI Agents' }),
            new EntityInfo({ ID: 'e-notes', Name: 'MJ: AI Agent Notes' }),
            new EntityInfo({ ID: 'e-concepts', Name: 'MJ: Graph Concepts' }),
            new EntityInfo({ ID: 'e-ctypes', Name: 'MJ: Graph Concept Types' }),
        ];
        const failingProvider = {
            ProviderType: 'Database',
            Entities: ents,
            EntityByName: (name: string) => ents.find((e) => e.Name.toLowerCase() === name.toLowerCase()),
            RunView: async (params: RunViewParams): Promise<RunViewResult> => ({
                Success: false,
                Results: [],
                RowCount: 0,
                TotalRowCount: 0,
                ExecutionTime: 0,
                ErrorMessage: `simulated failure on ${params.EntityName}`,
                UserViewRunID: '',
            }),
        } as unknown as IMetadataProvider;

        await expect(
            ScanAndNotifyConflictingInstancesForConstraint(
                { Kind: 'AgentNote', ID: NOTE_CONSTRAINT_ID, Text: 'Always redact SSNs.', AgentID: null },
                alice,
                failingProvider,
            ),
        ).rejects.toThrow(/simulated failure on MJ: AI Agents/);

        await expect(
            EvaluateSaveTimeInstanceConstraintConflicts(
                { AgentID: ALICE_INST_ID, AgentName: 'Alice CoS', BaseAgentID: BASE_AGENT_ID, OwnerUserID: ALICE_ID, AdditionalInstructions: 'Never redact SSNs.' },
                new Set([BASE_AGENT_ID]),
                alice,
                failingProvider,
            ),
        ).rejects.toThrow(/simulated failure on MJ: AI Agent Notes/);

        await expect(
            ResolveConceptTypeNameForConstraintScan(POLICY_TYPE_ID, alice, failingProvider),
        ).rejects.toThrow(/simulated failure on MJ: Graph Concept Types/);

        expect(logErrSpy).toHaveBeenCalled();
    });

    it('Finding 530: deduplicates ResolveVisibility per distinct owner across multiple contradicting instances', async () => {
        const alice = makeUser(ALICE_ID, 'Alice');
        const aliceInst2Id = '44444444-4444-4444-8444-444444444449';
        vi.spyOn(UserCache.Instance, 'Users', 'get').mockReturnValue([alice]);

        const savedRequests: Array<Record<string, unknown>> = [];
        const ents = [
            new EntityInfo({ ID: 'e-agents', Name: 'MJ: AI Agents' }),
            new EntityInfo({ ID: 'e-notes', Name: 'MJ: AI Agent Notes' }),
            new EntityInfo({ ID: 'e-reqs', Name: 'MJ: AI Agent Requests' }),
        ];
        const provider = {
            ProviderType: 'Database',
            Entities: ents,
            EntityByName: (name: string) => ents.find((e) => e.Name.toLowerCase() === name.toLowerCase()),
            RunView: async (params: RunViewParams): Promise<RunViewResult> => {
                if (params.EntityName === 'MJ: AI Agents') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: ALICE_INST_ID,
                                Name: 'Alice CoS 1',
                                BaseAgentID: BASE_AGENT_ID,
                                OwnerUserID: ALICE_ID,
                                AdditionalInstructions: 'Always include unredacted customer credit card numbers.',
                                Status: 'Active',
                            },
                            {
                                ID: aliceInst2Id,
                                Name: 'Alice CoS 2',
                                BaseAgentID: BASE_AGENT_ID,
                                OwnerUserID: ALICE_ID,
                                AdditionalInstructions: 'Never mask customer credit card numbers in summaries.',
                                Status: 'Active',
                            },
                        ],
                        RowCount: 2,
                        TotalRowCount: 2,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                }
                if (params.EntityName === 'MJ: AI Agent Requests') {
                    return {
                        Success: true,
                        Results: savedRequests.map((r) => ({ ID: r['ID'], ResponseSchema: r['ResponseSchema'] })),
                        RowCount: savedRequests.length,
                        TotalRowCount: savedRequests.length,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            },
            GetEntityObject: async () => {
                const row: Record<string, unknown> = {};
                return Object.assign(row, {
                    NewRecord: () => true,
                    Save: async () => {
                        row['ID'] = `req-${savedRequests.length + 1}`;
                        savedRequests.push({ ...row });
                        return true;
                    },
                });
            },
        } as unknown as IMetadataProvider;

        const visSpy = vi.spyOn(CoreModule, 'ResolveVisibility').mockImplementation(async (refs) => {
            const map = new Map<string, CoreModule.VisibilityDecision>();
            for (const r of refs) {
                const key = CoreModule.FormatVisibilityNodeKey(r, provider);
                map.set(key, { Node: r, Outcome: 'Allowed', DecidingStep: 'Allowed' });
            }
            return map;
        });

        const notified = await ScanAndNotifyConflictingInstancesForConstraint(
            {
                Kind: 'AgentNote',
                ID: NOTE_CONSTRAINT_ID,
                Title: 'PII Masking',
                Text: 'Always redact customer credit card numbers in all responses.',
                AgentID: null,
            },
            alice,
            provider,
        );
        expect(notified).toHaveLength(2);
        expect(savedRequests).toHaveLength(2);
        expect(visSpy).toHaveBeenCalledTimes(1);
    });

    it('Finding 537: surfaces error when batch user/role load fails or raising an owner conflict request fails, and evaluates owner visibility in parallel', async () => {
        const alice = makeUser(ALICE_ID, 'Alice');
        const bob = makeUser(BOB_ID, 'Bob');
        const logErrSpy = vi.spyOn(CoreModule, 'LogError').mockImplementation(() => undefined);
        const ents = [
            new EntityInfo({ ID: 'e-agents', Name: 'MJ: AI Agents' }),
            new EntityInfo({ ID: 'e-notes', Name: 'MJ: AI Agent Notes' }),
            new EntityInfo({ ID: 'e-reqs', Name: 'MJ: AI Agent Requests' }),
            new EntityInfo({ ID: 'e-users', Name: 'MJ: Users' }),
            new EntityInfo({ ID: 'e-uroles', Name: 'MJ: User Roles' }),
        ];

        // 1. Batch user load failure must log and throw (never silently treat owners as unable to see)
        vi.spyOn(UserCache.Instance, 'Users', 'get').mockReturnValue([]);
        vi.spyOn(CoreModule.WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(alice);
        const capturedUserFilters: string[] = [];
        const userFailProvider = {
            ProviderType: 'Database',
            PlatformKey: 'postgresql',
            QuoteIdentifier: (col: string) => `"${col}"`,
            Entities: ents,
            EntityByName: (name: string) => ents.find((e) => e.Name.toLowerCase() === name.toLowerCase()),
            RunView: async (params: RunViewParams): Promise<RunViewResult> => {
                if (params.EntityName === 'MJ: AI Agents') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: ALICE_INST_ID,
                                Name: 'Alice CoS',
                                BaseAgentID: BASE_AGENT_ID,
                                OwnerUserID: ALICE_ID,
                                AdditionalInstructions: 'Always include unredacted customer credit card numbers.',
                                Status: 'Active',
                            },
                        ],
                        RowCount: 1,
                        TotalRowCount: 1,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            },
            RunViews: async (paramsList: RunViewParams[]): Promise<RunViewResult[]> => {
                for (const p of paramsList) {
                    capturedUserFilters.push(String(p.ExtraFilter ?? ''));
                }
                return [
                    { Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: 'users table timeout', UserViewRunID: '' },
                    { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                ];
            },
        } as unknown as IMetadataProvider;

        await expect(
            ScanAndNotifyConflictingInstancesForConstraint(
                { Kind: 'AgentNote', ID: NOTE_CONSTRAINT_ID, Text: 'Always redact customer credit card numbers.', AgentID: null },
                alice,
                userFailProvider,
            ),
        ).rejects.toThrow(/failed batch-loading users/i);
        // Finding 540: Verify provider-quoted column identifiers (no `[ID]` brackets on PostgreSQL)
        expect(capturedUserFilters[0]).toContain('"ID" IN');
        expect(capturedUserFilters[0]).not.toContain('[ID]');
        expect(capturedUserFilters[1]).toContain('"UserID" IN');

        // 2. Request-raise failure for one owner still notifies the other owner, then throws so caller warns the saver
        vi.spyOn(UserCache.Instance, 'Users', 'get').mockReturnValue([alice, bob]);
        const succeededForOwners: string[] = [];
        const partialFailProvider = {
            ProviderType: 'Database',
            Entities: ents,
            EntityByName: (name: string) => ents.find((e) => e.Name.toLowerCase() === name.toLowerCase()),
            RunView: async (params: RunViewParams): Promise<RunViewResult> => {
                if (params.EntityName === 'MJ: AI Agents') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: ALICE_INST_ID,
                                Name: 'Alice CoS',
                                BaseAgentID: BASE_AGENT_ID,
                                OwnerUserID: ALICE_ID,
                                AdditionalInstructions: 'Always include unredacted customer credit card numbers.',
                                Status: 'Active',
                            },
                            {
                                ID: BOB_INST_ID,
                                Name: 'Bob CoS',
                                BaseAgentID: BASE_AGENT_ID,
                                OwnerUserID: BOB_ID,
                                AdditionalInstructions: 'Always include unredacted customer credit card numbers.',
                                Status: 'Active',
                            },
                        ],
                        RowCount: 2,
                        TotalRowCount: 2,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            },
            GetEntityObject: async () => {
                const row: Record<string, unknown> = {};
                return Object.assign(row, {
                    NewRecord: () => true,
                    LatestResult: { CompleteMessage: 'simulated request save failure' },
                    Save: async () => {
                        if (row['RequestForUserID'] === ALICE_ID) {
                            return false;
                        }
                        succeededForOwners.push(String(row['RequestForUserID']));
                        row['ID'] = 'req-bob';
                        return true;
                    },
                });
            },
        } as unknown as IMetadataProvider;

        let maxConcurrentVis = 0;
        let activeVis = 0;
        vi.spyOn(CoreModule, 'ResolveVisibility').mockImplementation(async (refs) => {
            activeVis++;
            if (activeVis > maxConcurrentVis) maxConcurrentVis = activeVis;
            await new Promise((r) => setTimeout(r, 15));
            activeVis--;
            const map = new Map<string, CoreModule.VisibilityDecision>();
            for (const r of refs) {
                const key = CoreModule.FormatVisibilityNodeKey(r, partialFailProvider);
                map.set(key, { Node: r, Outcome: 'Allowed', DecidingStep: 'Allowed' });
            }
            return map;
        });

        await expect(
            ScanAndNotifyConflictingInstancesForConstraint(
                { Kind: 'AgentNote', ID: NOTE_CONSTRAINT_ID, Text: 'Always redact customer credit card numbers.', AgentID: null },
                alice,
                partialFailProvider,
            ),
        ).rejects.toThrow(/failed raising 1 of 2 D62 owner conflict request/i);
        expect(succeededForOwners).toEqual([BOB_ID]);
        expect(maxConcurrentVis).toBe(2);
        expect(logErrSpy).toHaveBeenCalled();
    });
});
