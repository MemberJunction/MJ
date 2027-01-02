import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    BaseCommunicationPrincipal,
    CommunicationEngineBase,
    type PrincipalAttributes,
    type PrincipalEligibilityContext,
    type PrincipalEligibilityDecision,
    type PrincipalRecordRef,
    type ResolvedEndpoint,
} from '@memberjunction/communication-types';
import { RegisterClass } from '@memberjunction/global';

const { SENDER, CUSTOMERS_ENTITY_ID, CUSTOMERS, ENTITIES, harness } = vi.hoisted(() => {
    const customersEntityId = '11111111-aaaa-4aaa-8aaa-111111111111';
    const sender = { ID: 'sender-user', Name: 'Sender' };
    const customers = [
        { ID: '22222222-aaaa-4aaa-8aaa-111111111111', Email: 'c1@example.test', FullName: 'Active One' },
        { ID: '22222222-bbbb-4bbb-8bbb-222222222222', Email: 'c2@example.test', FullName: 'Archived Two' },
        { ID: '22222222-cccc-4ccc-8ccc-333333333333', Email: 'c3@example.test', FullName: 'Active Three' },
    ];
    const entities = [
        {
            ID: customersEntityId,
            Name: 'Customers',
            Fields: [{ Name: 'ID' }, { Name: 'Email' }, { Name: 'FullName' }],
            PrimaryKeys: [{ Name: 'ID', Type: 'uniqueidentifier', IsUniqueIdentifier: true, NeedsQuotes: true }],
            FirstPrimaryKey: { Name: 'ID', Type: 'uniqueidentifier', IsUniqueIdentifier: true, NeedsQuotes: true },
            PreferredCommunicationField: '',
            EffectiveReadFieldSecurityApplies: false,
            GetEffectiveDeniedReadFields: () => new Set<string>(),
        },
    ];
    return {
        SENDER: sender,
        CUSTOMERS_ENTITY_ID: customersEntityId,
        CUSTOMERS: customers,
        ENTITIES: entities,
        harness: {
            throwOnCheck: undefined as Error | undefined,
            capturedContexts: [] as PrincipalEligibilityContext[],
            sendMessagesCalls: [] as Array<{ recipients: Array<{ To?: string }>; previewOnly?: boolean }>,
        },
    };
});

const REAL_DRIVER_KEY = 'RealEntityCommsEligibilityDriver';

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        LogStatus: vi.fn(),
        LogError: vi.fn(),
        Metadata: Object.assign(
            vi.fn().mockImplementation(function () {
                return {
                    Entities: ENTITIES,
                    EntityByName: (n: string) => ENTITIES.find((e) => e.Name === n),
                    EntityByID: (id: string) => ENTITIES.find((e) => e.ID.toLowerCase() === id?.toLowerCase()),
                };
            }),
            {
                Provider: {
                    Entities: ENTITIES,
                    EntityByName: (n: string) => ENTITIES.find((e) => e.Name === n),
                    EntityByID: (id: string) => ENTITIES.find((e) => e.ID.toLowerCase() === id?.toLowerCase()),
                },
            },
        ),
        RunView: vi.fn().mockImplementation(function () {
            return {
                RunView: async (params: { EntityName: string }) => {
                    if (params.EntityName === 'Customers') {
                        return { Success: true, Results: CUSTOMERS };
                    }
                    return { Success: true, Results: [] };
                },
            };
        }),
    };
});

vi.mock('@memberjunction/templates', () => ({
    TemplateEngineServer: { Instance: { Loaded: true, Config: vi.fn(), FindTemplateByID: vi.fn(), RenderTemplate: vi.fn() } },
}));

vi.mock('@memberjunction/entity-communications-base', () => {
    class MockBase {
        protected ContextUser = SENDER;
        protected TryThrowIfNotLoaded() {
            /* loaded */
        }
        static getInstance() {
            return new MockBase();
        }
        GetEntityCommunicationMessageTypes() {
            return [{ BaseMessageTypeID: 'bmt-email', CommunicationFields: [{ FieldName: 'Email', Priority: 1 }] }];
        }
        EntitySupportsCommunication() {
            return true;
        }
    }
    return { EntityCommunicationsEngineBase: MockBase };
});

@RegisterClass(BaseCommunicationPrincipal, REAL_DRIVER_KEY)
class RealEntityCommsEligibilityDriver extends BaseCommunicationPrincipal {
    public override async CheckEligibility(
        records: PrincipalRecordRef[],
        context: PrincipalEligibilityContext,
    ): Promise<Map<string, PrincipalEligibilityDecision>> {
        harness.capturedContexts.push(context);
        if (harness.throwOnCheck) {
            throw harness.throwOnCheck;
        }
        const out = new Map<string, PrincipalEligibilityDecision>();
        for (const r of records) {
            if (r.RecordID.toLowerCase() === CUSTOMERS[1].ID.toLowerCase()) {
                // Return UPPERCASE UUID key (SQL Server shape) to exercise real normalization too
                out.set(`${r.EntityID.toUpperCase()}:${r.RecordID.toUpperCase()}`, {
                    Eligible: false,
                    ReasonCode: 'PrincipalArchived',
                    Detail: 'Archived by real driver',
                });
            }
        }
        return out;
    }
    public async ResolveEndpoints(): Promise<Map<string, ResolvedEndpoint[]>> {
        return new Map();
    }
    public async ResolveJurisdiction(): Promise<Map<string, string | null>> {
        return new Map();
    }
    public async ResolveAttributes(): Promise<Map<string, PrincipalAttributes>> {
        return new Map();
    }
}
void RealEntityCommsEligibilityDriver;

import { CommunicationEngine } from '@memberjunction/communication-engine';
import { Metadata } from '@memberjunction/core';
import { EntityCommunicationsEngine } from '../entity-communications';

describe('EntityCommunicationsEngine default path — real EvaluatePrincipalEligibilityBatch integration', () => {
    beforeEach(() => {
        harness.throwOnCheck = undefined;
        harness.capturedContexts = [];
        harness.sendMessagesCalls = [];
        vi.spyOn(CommunicationEngineBase.Instance, 'Loaded', 'get').mockReturnValue(true);
        vi.spyOn(CommunicationEngineBase.Instance, 'ProviderToUse', 'get').mockReturnValue(Metadata.Provider as never);
        vi.spyOn(CommunicationEngineBase.Instance, 'Principals', 'get').mockReturnValue([
            {
                ID: 'p-real-customers',
                EntityID: CUSTOMERS_ENTITY_ID,
                DriverClass: REAL_DRIVER_KEY,
                Status: 'Active',
                Configuration: null,
            },
        ] as never);
        vi.spyOn(CommunicationEngine.Instance, 'Providers', 'get').mockReturnValue([
            {
                Name: 'SendGrid',
                SupportsSending: true,
                MessageTypes: [{ Name: 'Email', CommunicationBaseMessageTypeID: 'bmt-email' }],
            },
        ] as never);
        vi.spyOn(CommunicationEngine.Instance, 'SendMessages').mockImplementation(
            async (_p: string, _t: string, _m: unknown, recipients: Array<{ To?: string }>, previewOnly?: boolean) => {
                harness.sendMessagesCalls.push({ recipients: [...recipients], previewOnly });
                return recipients.map((r) => ({ Success: true, Message: { ProcessedTo: r.To } })) as never;
            },
        );
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('runs the real EvaluatePrincipalEligibilityBatch and skips ineligible principals returned with uppercase UUID keys', async () => {
        const engine = new EntityCommunicationsEngine();
        const res = await engine.RunEntityCommunication({
            EntityID: CUSTOMERS_ENTITY_ID,
            RunViewParams: { EntityName: 'Customers' },
            ProviderName: 'SendGrid',
            ProviderMessageTypeName: 'Email',
            Message: { Subject: 'Hi', Body: 'Hello', MessageClass: 'Marketing' } as never,
            PreviewOnly: false,
            ContextUser: SENDER as never,
        });

        expect(res.Success).toBe(true);
        expect(harness.capturedContexts).toHaveLength(1);
        expect(harness.capturedContexts[0]).toEqual({ ChannelID: 'bmt-email', MessageClass: 'Marketing' });
        expect(harness.sendMessagesCalls).toHaveLength(1);
        expect(harness.sendMessagesCalls[0].recipients.map((r) => r.To)).toEqual(['c1@example.test', 'c3@example.test']);
        expect(res.Results).toHaveLength(3);
        expect(res.Results![1]).toMatchObject({ Skipped: true, SkipReason: 'Archived by real driver' });
    });

    it('runs the real EvaluatePrincipalEligibilityBatch and fails closed with sanitized ErrorMessage when the real driver throws', async () => {
        harness.throwOnCheck = new Error('real-driver-secret-connection-string');
        const engine = new EntityCommunicationsEngine();
        const res = await engine.RunEntityCommunication({
            EntityID: CUSTOMERS_ENTITY_ID,
            RunViewParams: { EntityName: 'Customers' },
            ProviderName: 'SendGrid',
            ProviderMessageTypeName: 'Email',
            Message: { Subject: 'Hi', Body: 'Hello' } as never,
            PreviewOnly: false,
            ContextUser: SENDER as never,
        });

        expect(res.Success).toBe(false);
        expect(res.ErrorMessage).toBe('Principal eligibility check could not be completed');
        expect(res.ErrorMessage).not.toContain('real-driver-secret-connection-string');
        expect(harness.sendMessagesCalls).toHaveLength(0);
    });
});
