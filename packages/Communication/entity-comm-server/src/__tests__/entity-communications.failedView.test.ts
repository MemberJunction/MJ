import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * A recipient view that fails answers the caller with a fixed message; the provider's own
 * message goes to the server log.
 */

const PROVIDER_DETAIL = 'provider detail 7f3a';
const SENDER = { ID: 'sender-user', Name: 'Sender' };
const state = { mode: 'returned' as 'returned' | 'thrown' };
const logError = vi.fn();

const CUSTOMERS = {
    ID: 'customers-id',
    Name: 'Customers',
    Fields: [{ Name: 'ID' }, { Name: 'Email' }],
    FirstPrimaryKey: { Name: 'ID', NeedsQuotes: true },
    GetDeniedReadFields: () => new Set<string>(),
};

vi.mock('@memberjunction/core', () => ({
    FieldSecurityError: { ErrorName: 'FieldSecurityError' },
    IsClientSafeRefusal: () => false,
    LogError: (...args: unknown[]) => logError(...args),
    LogStatus: vi.fn(),
    Metadata: vi.fn().mockImplementation(function () {
        return { Entities: [CUSTOMERS], EntityByName: () => CUSTOMERS };
    }),
    RunView: vi.fn().mockImplementation(function () {
        return {
            RunView: async () => {
                if (state.mode === 'thrown') throw new Error(PROVIDER_DETAIL);
                return { Success: false, Results: [], ErrorMessage: PROVIDER_DETAIL };
            },
        };
    }),
}));

vi.mock('@memberjunction/global', () => ({
    BaseSingleton: class {
        static getInstance<T>(): T { return new (this as unknown as new () => T)(); }
    },
    EscapeSQLString: (s: string) => s,
    UUIDsEqual: (a: string, b: string) => a === b,
}));
vi.mock('@memberjunction/templates', () => ({ TemplateEngineServer: { Instance: {} } }));
vi.mock('@memberjunction/communication-types', () => ({ CommunicationEngineBase: { Instance: {} } }));
vi.mock('@memberjunction/communication-engine', () => ({
    CommunicationEngine: {
        Instance: {
            Config: vi.fn(),
            Providers: [{ Name: 'SendGrid', SupportsSending: true, MessageTypes: [{ Name: 'Email', CommunicationBaseMessageTypeID: 'bmt-email' }] }],
        },
    },
    EvaluatePrincipalEligibilityBatch: vi.fn().mockResolvedValue({ Decisions: new Map(), EntityErrors: new Map() }),
    FormatPrincipalEligibilityErrorDetail: () => 'Principal eligibility check could not be completed',
    PrincipalRecordKey: (ref: { EntityID: string; RecordID: string }) => `${ref.EntityID.toLowerCase()}:${ref.RecordID}`,
}));
vi.mock('@memberjunction/entity-communications-base', () => {
    class MockBase {
        protected ContextUser = SENDER;
        protected TryThrowIfNotLoaded() { /* loaded */ }
        static getInstance() { return new MockBase(); }
        GetEntityCommunicationMessageTypes() {
            return [{ BaseMessageTypeID: 'bmt-email', CommunicationFields: [{ FieldName: 'Email', Priority: 1 }] }];
        }
        EntitySupportsCommunication() { return true; }
    }
    return { EntityCommunicationsEngineBase: MockBase };
});

import { EntityCommunicationsEngine } from '../entity-communications';
import type { EntityCommunicationParams } from '@memberjunction/entity-communications-base';

const params = {
    EntityID: 'customers-id',
    RunViewParams: { ViewID: 'view-1', ExtraFilter: "Email LIKE '%a%'" },
    ProviderName: 'SendGrid',
    ProviderMessageTypeName: 'Email',
    Message: { BodyTemplate: { Params: [] }, HTMLBodyTemplate: null, SubjectTemplate: null },
    PreviewOnly: true,
    IncludeProcessedMessages: true,
    ContextUser: SENDER,
} as unknown as EntityCommunicationParams;

describe.each(['returned', 'thrown'] as const)('EntityCommunicationsEngine — failed recipient view (%s by the provider)', (mode) => {
    beforeEach(() => {
        state.mode = mode;
        logError.mockClear();
    });

    it('returns a fixed message and logs the provider message', async () => {
        const result = await new EntityCommunicationsEngine().RunEntityCommunication(params);

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toBe('Failed to run view view-1. Details are in the server log.');
        expect(logError.mock.calls.some((call) => String(call[0]).includes(PROVIDER_DETAIL))).toBe(true);
    });
});
