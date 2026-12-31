import { describe, it, expect, vi } from 'vitest';
import {
    AgentExecutionContext,
    GetDataHooks,
    GetServerSecurityPredicates,
    type PostRunViewHook,
    type PreRunViewHook,
    type UserInfo,
} from '@memberjunction/core';
import {
    BuildDuplicateIdentityError,
    IsAgentAddressIdentitySyncScopeActive,
    NormalizeBridgeIdentityValue,
    RunWithAgentAddressIdentitySyncScope,
    ValidateIdentityValueFormat,
} from '../custom/MJAIBridgeAgentIdentityEntityServer.server.js';
import { MJAIAgentEntityServer } from '../custom/MJAIAgentEntityServer.server.js';
import {
    RegisterCommunicationLogAgentReadGuard,
} from '../custom/MJCommunicationLogEntityServer.server.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const AGENT_ID = '22222222-2222-4222-8222-222222222222';
const HUMAN_USER = { ID: USER_ID, Name: 'Alex', Type: 'User' } as unknown as UserInfo;

describe('Slice 1B Entity Server Guards: Bridge Identity Single Source of Truth & CommunicationLog Side Door', () => {
    it('normalizes Email/PhoneNumber canonically and fails closed on uniqueness lookup error (-1)', () => {
        expect(NormalizeBridgeIdentityValue('Email', '  Pepper@ICF-Example.ORG  ')).toBe('pepper@icf-example.org');
        expect(NormalizeBridgeIdentityValue('PhoneNumber', ' (555) 123-4567 ')).toBe('+15551234567');
        expect(NormalizeBridgeIdentityValue('PhoneNumber', '+1 555-987-6543')).toBe('+15559876543');

        const errOnDbFailure = BuildDuplicateIdentityError('prov-1', 'pepper@icf-example.org', -1);
        expect(errOnDbFailure).not.toBeNull();
        expect(errOnDbFailure?.Message).toContain('fail-closed');

        const errOnDup = BuildDuplicateIdentityError('prov-1', 'pepper@icf-example.org', 1);
        expect(errOnDup).not.toBeNull();
        expect(errOnDup?.Message).toContain('already assigned');

        expect(BuildDuplicateIdentityError('prov-1', 'pepper@icf-example.org', 0)).toBeNull();
    });

    it('tracks trusted RunWithAgentAddressIdentitySyncScope via AsyncLocalStorage', async () => {
        expect(IsAgentAddressIdentitySyncScopeActive()).toBe(false);
        const inside = await RunWithAgentAddressIdentitySyncScope(async () => IsAgentAddressIdentitySyncScopeActive());
        expect(inside).toBe(true);
        expect(IsAgentAddressIdentitySyncScopeActive()).toBe(false);
    });

    it('blocks active AI agents from reading Direction=Receiving rows in MJ: Communication Logs via PreRunView and PostRunView', async () => {
        RegisterCommunicationLogAgentReadGuard();
        const preHooks = GetDataHooks<PreRunViewHook>('PreRunView');
        const postHooks = GetDataHooks<PostRunViewHook>('PostRunView');

        await AgentExecutionContext.Instance.Run(
            { AgentID: AGENT_ID, AgentName: 'Pepper', ContextUser: HUMAN_USER },
            async () => {
                let params: import('@memberjunction/core').RunViewParams = {
                    EntityName: 'MJ: Communication Logs',
                    ExtraFilter: '',
                };
                for (const hook of preHooks) {
                    params = await hook(params, HUMAN_USER, undefined as unknown as import('@memberjunction/core').IMetadataProvider);
                }
                expect(GetServerSecurityPredicates(params).join(' AND ')).toContain("Direction <> 'Receiving'");

                let results = {
                    Success: true,
                    Results: [
                        { ID: 'log-in', Direction: 'Receiving', MessageContent: 'Untrusted raw email body' },
                        { ID: 'log-out', Direction: 'Sending', MessageContent: 'Outbound summary' },
                    ],
                    RowCount: 2,
                    TotalRowCount: 2,
                } as unknown as import('@memberjunction/core').RunViewResult;
                for (const hook of postHooks) {
                    results = await hook(params, results, HUMAN_USER, undefined as unknown as import('@memberjunction/core').IMetadataProvider);
                }
                const remaining = (results.Results as Array<{ ID: string }>).map((r) => r.ID);
                expect(remaining).toEqual(['log-out']);
            }
        );
    });

    it('H4: ValidateIdentityValueFormat enforces canonical E.164 phone and whitespace-free email invariants', () => {
        expect(ValidateIdentityValueFormat('Email', 'pepper@icf-example.org')).toBeNull();
        expect(ValidateIdentityValueFormat('Email', 'bad email@icf-example.org')).not.toBeNull();
        expect(ValidateIdentityValueFormat('PhoneNumber', '+15551234567')).toBeNull();
        expect(ValidateIdentityValueFormat('PhoneNumber', '(555) 123-4567')).toBeNull();
        expect(ValidateIdentityValueFormat('PhoneNumber', 'abc-123')).not.toBeNull();
        expect(ValidateIdentityValueFormat('PhoneNumber', '+123')).not.toBeNull();
        expect(ValidateIdentityValueFormat('PhoneNumber', '555/123-4567')).not.toBeNull();
    });

    it('H1 & H3: changing EmailAddress deactivates old Email identity without touching PhoneNumber, and disabling deactivates all', async () => {
        const savedRows: Array<{ id: string; type: string; value: string; active: boolean }> = [];
        const makeRow = (id: string, type: 'Email' | 'PhoneNumber', value: string, active: boolean, providerId: string) => {
            const row = {
                ID: id,
                AgentID: AGENT_ID,
                ProviderID: providerId,
                IdentityType: type,
                IdentityValue: value,
                DisplayName: 'Pepper',
                IsActive: active,
                NewRecord: vi.fn(),
                Save: vi.fn(async () => {
                    savedRows.push({ id: row.ID, type: row.IdentityType, value: row.IdentityValue, active: row.IsActive });
                    return true;
                }),
                LatestResult: null,
            };
            return row;
        };

        const oldEmailRow = makeRow('id-email-old', 'Email', 'pepper-old@icf-example.org', true, 'prov-teams');
        const existingPhoneRow = makeRow('id-phone-1', 'PhoneNumber', '+15551234567', true, 'prov-twilio');
        const createdRows: Array<ReturnType<typeof makeRow>> = [];

        const mockMd = {
            Entities: [],
            EntityByName: () => undefined,
            RunView: vi.fn(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: AI Bridge Agent Identities') {
                    return { Success: true, Results: [oldEmailRow, existingPhoneRow, ...createdRows] };
                }
                if (params.EntityName === 'MJ: AI Bridge Providers') {
                    return { Success: true, Results: [{ ID: 'prov-teams', Name: 'Microsoft Teams', BridgeType: 'Meeting' }] };
                }
                return { Success: true, Results: [] };
            }),
            GetEntityObject: vi.fn(async () => {
                const fresh = makeRow('id-email-new', 'Email', '', true, '');
                createdRows.push(fresh);
                return fresh;
            }),
        };

        const agent = Object.create(MJAIAgentEntityServer.prototype) as unknown as {
            syncAgentContactIdentities: (
                md: unknown,
                flags: { emailChanged: boolean; phoneChanged: boolean; statusChanged: boolean }
            ) => Promise<void>;
        };
        Object.defineProperties(agent, {
            ID: { value: AGENT_ID, configurable: true },
            Name: { value: 'Pepper', configurable: true },
            Status: { value: 'Active', writable: true, configurable: true },
            EmailAddress: { value: 'pepper-new@icf-example.org', writable: true, configurable: true },
            PhoneNumber: { value: null, writable: true, configurable: true },
            ContextCurrentUser: { value: HUMAN_USER, configurable: true },
        });

        // H1 + H3: Change EmailAddress ONLY (even while agent.PhoneNumber is null in memory!)
        await agent.syncAgentContactIdentities(mockMd, { emailChanged: true, phoneChanged: false, statusChanged: false });
        // Old email deactivated permanently; phone row untouched; new email created reusing prov-teams!
        expect(oldEmailRow.IsActive).toBe(false);
        expect(existingPhoneRow.IsActive).toBe(true);
        expect(existingPhoneRow.Save).not.toHaveBeenCalled();
        expect(createdRows).toHaveLength(1);
        expect(createdRows[0].IdentityValue).toBe('pepper-new@icf-example.org');
        expect(createdRows[0].ProviderID).toBe('prov-teams');
        expect(createdRows[0].IsActive).toBe(true);

        // H1: Now disable the agent -> ALL active contact identities (new email AND phone) are deactivated!
        (agent as unknown as { Status: string }).Status = 'Disabled';
        await agent.syncAgentContactIdentities(mockMd, { emailChanged: false, phoneChanged: false, statusChanged: true });
        expect(createdRows[0].IsActive).toBe(false);
        expect(existingPhoneRow.IsActive).toBe(false);
    });

    it('H2: fails closed (throws to roll back transaction) when bridge provider lookup fails or returns empty', async () => {
        const agent = Object.create(MJAIAgentEntityServer.prototype) as unknown as {
            syncAgentContactIdentities: (
                md: unknown,
                flags: { emailChanged: boolean; phoneChanged: boolean; statusChanged: boolean }
            ) => Promise<void>;
        };
        Object.defineProperties(agent, {
            ID: { value: AGENT_ID, configurable: true },
            Name: { value: 'Pepper', configurable: true },
            Status: { value: 'Active', configurable: true },
            EmailAddress: { value: 'pepper@icf-example.org', configurable: true },
            PhoneNumber: { value: null, configurable: true },
            ContextCurrentUser: { value: HUMAN_USER, configurable: true },
        });

        const failingMd = {
            Entities: [],
            EntityByName: () => undefined,
            RunView: vi.fn(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: AI Bridge Agent Identities') {
                    return { Success: true, Results: [] };
                }
                return { Success: false, ErrorMessage: 'simulated DB error', Results: [] };
            }),
        };
        await expect(
            agent.syncAgentContactIdentities(failingMd, { emailChanged: true, phoneChanged: false, statusChanged: false })
        ).rejects.toThrow(/Failed resolving active/);

        const emptyProvMd = {
            Entities: [],
            EntityByName: () => undefined,
            RunView: vi.fn(async () => ({ Success: true, Results: [] })),
        };
        await expect(
            agent.syncAgentContactIdentities(emptyProvMd, { emailChanged: true, phoneChanged: false, statusChanged: false })
        ).rejects.toThrow(/No active 'Meeting' AI Bridge Provider/);
    });
});
