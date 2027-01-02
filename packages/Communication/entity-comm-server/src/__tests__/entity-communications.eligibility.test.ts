import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { PrincipalEligibilityDecision, PrincipalRecordRef } from '@memberjunction/communication-types';

const SENDER = { ID: 'sender-user', Name: 'Sender' };
const CUSTOMERS = [
    { ID: 'c1', Email: 'c1@example.test', FullName: 'Active One' },
    { ID: 'c2', Email: 'c2@example.test', FullName: 'Archived Two' },
    { ID: 'c3', Email: 'c3@example.test', FullName: 'Active Three' },
];

const harness = vi.hoisted(() => ({
    decisions: new Map<string, PrincipalEligibilityDecision>(),
    entityErrors: new Map<string, { Kind: 'DriverThrow' | 'InvalidReturn' | 'UnregisteredDriver'; InternalMessage: string }>(),
    eligibilityCalls: [] as Array<{ records: PrincipalRecordRef[]; channelID?: string; messageClass?: string }>,
    sendMessagesCalls: [] as Array<{ recipients: Array<{ To?: string }>; previewOnly?: boolean }>,
    relatedViewCalls: [] as string[],
}));

const ENTITIES = [
    {
        ID: 'customers-entity-id',
        Name: 'Customers',
        Fields: [{ Name: 'ID' }, { Name: 'Email' }, { Name: 'FullName' }],
        FirstPrimaryKey: { Name: 'ID', NeedsQuotes: true },
        PreferredCommunicationField: '',
        EffectiveReadFieldSecurityApplies: false,
        GetEffectiveDeniedReadFields: () => new Set<string>(),
    },
];

vi.mock('@memberjunction/core', () => ({
    LogStatus: vi.fn(),
    LogError: vi.fn(),
    IsClientSafeRefusal: () => false,
    FieldSecurityError: { ErrorName: 'FieldSecurityError' },
    Metadata: vi.fn().mockImplementation(function () {
        return { Entities: ENTITIES, EntityByName: (n: string) => ENTITIES.find((e) => e.Name === n) };
    }),
    RunView: vi.fn().mockImplementation(function () {
        return {
            RunView: async (params: { EntityName: string }) => {
                if (params.EntityName === 'Customers') {
                    return { Success: true, Results: CUSTOMERS };
                }
                harness.relatedViewCalls.push(params.EntityName);
                return { Success: true, Results: [] };
            },
        };
    }),
}));

vi.mock('@memberjunction/global', () => ({
    BaseSingleton: class {
        static getInstance<T>(): T {
            return new (this as unknown as new () => T)();
        }
    },
    EscapeSQLString: (s: string) => s,
    UUIDsEqual: (a: string, b: string) => a.toLowerCase() === b.toLowerCase(),
}));

vi.mock('@memberjunction/templates', () => ({
    TemplateEngineServer: { Instance: { Loaded: true, Config: vi.fn(), FindTemplateByID: vi.fn(), RenderTemplate: vi.fn() } },
}));

vi.mock('@memberjunction/communication-types', () => ({
    Message: class {
        BodyTemplate = null;
        HTMLBodyTemplate = null;
        SubjectTemplate = null;
        MessageClass = 'Operational';
    },
    MessageRecipient: class {},
    CommunicationEngineBase: { Instance: { StartRun: vi.fn(), EndRun: vi.fn() } },
}));

vi.mock('@memberjunction/communication-engine', () => ({
    CommunicationEngine: {
        Instance: {
            Config: vi.fn(),
            Providers: [
                {
                    Name: 'SendGrid',
                    SupportsSending: true,
                    MessageTypes: [{ Name: 'Email', CommunicationBaseMessageTypeID: 'bmt-email' }],
                },
            ],
            SendMessages: vi.fn().mockImplementation(
                async (_p: string, _t: string, _m: unknown, recipients: Array<{ To?: string }>, previewOnly?: boolean) => {
                    harness.sendMessagesCalls.push({ recipients: [...recipients], previewOnly });
                    return recipients.map((r) => ({ Success: true, Message: { ProcessedTo: r.To } }));
                },
            ),
        },
    },
    EvaluatePrincipalEligibilityBatch: vi.fn().mockImplementation(
        async (records: PrincipalRecordRef[], context: { ChannelID?: string; MessageClass?: string }) => {
            harness.eligibilityCalls.push({
                records: [...records],
                channelID: context.ChannelID,
                messageClass: context.MessageClass,
            });
            return {
                Decisions: new Map(harness.decisions),
                EntityErrors: new Map(harness.entityErrors),
            };
        },
    ),
    FormatPrincipalEligibilityErrorDetail: (err: { Kind: string }) =>
        err.Kind === 'UnregisteredDriver'
            ? 'Principal driver is not registered on this server'
            : 'Principal eligibility check could not be completed',
    PrincipalRecordKey: (ref: PrincipalRecordRef) => `${ref.EntityID.toLowerCase()}:${ref.RecordID}`,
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

import { EntityCommunicationsEngine } from '../entity-communications';

describe('EntityCommunicationsEngine default path (UseCompliancePipeline: false) — principal eligibility', () => {
    beforeEach(() => {
        harness.decisions.clear();
        harness.entityErrors.clear();
        harness.eligibilityCalls = [];
        harness.sendMessagesCalls = [];
        harness.relatedViewCalls = [];
        vi.clearAllMocks();
    });

    it('skips ineligible principals in original order on live send without passing them to SendMessages', async () => {
        harness.decisions.set('customers-entity-id:c2', {
            Eligible: false,
            ReasonCode: 'PrincipalArchived',
            Detail: 'Customer record is archived',
        });
        const engine = new EntityCommunicationsEngine();
        const res = await engine.RunEntityCommunication({
            EntityID: 'customers-entity-id',
            RunViewParams: { EntityName: 'Customers' },
            ProviderName: 'SendGrid',
            ProviderMessageTypeName: 'Email',
            Message: { Subject: 'Hi', Body: 'Hello', MessageClass: 'Marketing' } as never,
            PreviewOnly: false,
            ContextUser: SENDER as never,
        });

        expect(res.Success).toBe(true);
        expect(harness.eligibilityCalls).toHaveLength(1);
        expect(harness.eligibilityCalls[0].channelID).toBe('bmt-email');
        expect(harness.eligibilityCalls[0].messageClass).toBe('Marketing');
        expect(harness.sendMessagesCalls).toHaveLength(1);
        expect(harness.sendMessagesCalls[0].recipients.map((r) => r.To)).toEqual(['c1@example.test', 'c3@example.test']);
        expect(res.Results).toHaveLength(3);
        expect(res.Results![0].Skipped).toBeUndefined();
        expect(res.Results![1]).toMatchObject({ Skipped: true, SkipReason: 'Customer record is archived' });
        expect(res.Results![2].Skipped).toBeUndefined();
    });

    it('skips ineligible principals on PreviewOnly as well and never calls SendMessages when all are ineligible', async () => {
        for (const c of CUSTOMERS) {
            harness.decisions.set(`customers-entity-id:${c.ID}`, {
                Eligible: false,
                ReasonCode: 'PrincipalInactive',
                Detail: 'Inactive customer',
            });
        }
        const engine = new EntityCommunicationsEngine();
        const res = await engine.RunEntityCommunication({
            EntityID: 'customers-entity-id',
            RunViewParams: { EntityName: 'Customers' },
            ProviderName: 'SendGrid',
            ProviderMessageTypeName: 'Email',
            Message: { Subject: 'Preview', Body: 'Body' } as never,
            PreviewOnly: true,
            ContextUser: SENDER as never,
        });

        expect(res.Success).toBe(false);
        expect(harness.sendMessagesCalls).toHaveLength(0);
        expect(res.Results).toHaveLength(3);
        expect(res.Results!.every((r) => r.Skipped === true && r.SkipReason === 'Inactive customer')).toBe(true);
    });

    it('returns Success: false with sanitized error and sends nothing when eligibility evaluation errors or driver is unregistered', async () => {
        harness.entityErrors.set('customers-entity-id', {
            Kind: 'DriverThrow',
            InternalMessage: 'secret internal SQL timeout',
        });
        const engine = new EntityCommunicationsEngine();
        const res = await engine.RunEntityCommunication({
            EntityID: 'customers-entity-id',
            RunViewParams: { EntityName: 'Customers' },
            ProviderName: 'SendGrid',
            ProviderMessageTypeName: 'Email',
            Message: { Subject: 'Hi', Body: 'Hello' } as never,
            PreviewOnly: false,
            ContextUser: SENDER as never,
        });

        expect(res.Success).toBe(false);
        expect(res.ErrorMessage).toBe('Principal eligibility check could not be completed');
        expect(res.ErrorMessage).not.toContain('secret internal SQL timeout');
        expect(harness.sendMessagesCalls).toHaveLength(0);
    });
});
