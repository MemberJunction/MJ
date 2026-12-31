import { describe, it, expect, vi, beforeEach } from 'vitest';

// ============================================================================
// Mocks
// ============================================================================

const { mockProviderInstance, mockClassFactory } = vi.hoisted(() => {
    const mockProviderInstance = {
        SendSingleMessage: vi.fn().mockResolvedValue({ Success: true, Error: '' }),
        CreateDraft: vi.fn().mockResolvedValue({ Success: true, DraftID: 'draft-1' }),
    };

    const mockClassFactory = {
        CreateInstance: vi.fn().mockReturnValue(mockProviderInstance),
        GetAllRegistrations: vi.fn().mockReturnValue([]),
    };

    return { mockProviderInstance, mockClassFactory };
});

vi.mock('@memberjunction/global', () => ({
    UUIDSet: class UUIDSetMock extends Set<string> {},
    MJGlobal: {
        Instance: {
            ClassFactory: mockClassFactory,
        },
    },
    RegisterClass: () => (target: Function) => target,
    // CommunicationEngine now composes the base via BaseSingleton instead of extending it.
    BaseSingleton: class BaseSingletonMock<T> {
        protected constructor() {}
        protected static getInstance<U>(this: new () => U): U {
            return new this();
        }
    },
}));

vi.mock('@memberjunction/core', () => {
    const mockRunEntity = {
        Save: vi.fn().mockResolvedValue(true),
        set Status(_v: string) {},
        get Status() { return 'Pending'; },
        set Direction(_v: string) {},
        set StartedAt(_v: Date) {},
        set EndedAt(_v: Date) {},
        set UserID(_v: string) {},
        get ID() { return 'run-1'; },
        LatestResult: null,
    };
    const mockLogEntity = {
        Save: vi.fn().mockResolvedValue(true),
        set CommunicationRunID(_v: string | undefined) {},
        set Status(_v: string) {},
        get Status() { return 'Pending'; },
        set CommunicationProviderID(_v: string) {},
        set CommunicationProviderMessageTypeID(_v: string) {},
        set MessageDate(_v: Date) {},
        set Direction(_v: string) {},
        set MessageContent(_v: string) {},
        set ErrorMessage(_v: string) {},
        get LatestResult() { return null; },
    };

    return {
        Metadata: vi.fn().mockImplementation(() => ({
            GetEntityObject: vi.fn()
                .mockImplementation((entityName: string) => {
                    if (entityName === 'MJ: Communication Runs') return Promise.resolve(mockRunEntity);
                    if (entityName === 'MJ: Communication Logs') return Promise.resolve(mockLogEntity);
                    return Promise.resolve({});
                }),
        })),
        LogError: vi.fn(),
        LogStatus: vi.fn(),
        UserInfo: class {},
        BaseEngine: class {
            static getInstance<T>(): T { return new (this as never)() as T; }
            protected ContextUser = { ID: 'test-user-id', Name: 'Test' };
            protected Loaded = true;
            async Config() {}
            async Load() {}
            protected async AdditionalLoading() {}
            protected HandleSingleViewResult() {}
            protected RunViewProviderToUse = undefined;
        },
        BaseEnginePropertyConfig: class {},
        IMetadataProvider: class {},
    };
});

vi.mock('@memberjunction/core-entities', () => ({
    MJCommunicationRunEntity: class {},
    MJCommunicationLogEntity: class {},
    MJCommunicationBaseMessageTypeEntity: class {},
    MJCommunicationProviderMessageTypeEntity: class {
        ID = 'pmt-1';
        Name = 'Email';
        CommunicationProviderID = 'provider-1';
    },
    MJCommunicationProviderEntity: class { ID = ''; Name = ''; SupportsDrafts = false; },
    MJEntityCommunicationFieldEntity: class {},
    MJEntityCommunicationMessageTypeEntity: class {},
    MJTemplateEntityExtended: class {},
}));

// Mock the templates dependency
vi.mock('@memberjunction/templates', () => ({
    TemplateEngineServer: {
        Instance: {
            Config: vi.fn().mockResolvedValue(undefined),
            RenderTemplate: vi.fn().mockResolvedValue({ Success: true, Output: 'Rendered' }),
        },
    },
}));

vi.mock('@memberjunction/communication-types', () => {
    class MockMessage {
        MessageType: Record<string, unknown> | null = null;
        From = '';
        To = '';
        Body = '';
        HTMLBody = '';
        Subject = '';
        ContextData: unknown = null;
        BodyTemplate: unknown = null;
        HTMLBodyTemplate: unknown = null;
        SubjectTemplate: unknown = null;

        constructor(copyFrom?: Record<string, unknown>) {
            if (copyFrom) Object.assign(this, copyFrom);
        }
    }

    class MockProcessedMessage extends MockMessage {
        ProcessedBody = '';
        ProcessedHTMLBody = '';
        ProcessedSubject = '';

        async Process() {
            return { Success: true };
        }
    }

    class MockCommunicationEngineBase {
        // CommunicationEngine now COMPOSES this via `CommunicationEngineBase.Instance`, so the mock
        // exposes a cached singleton Instance. Loaded/ContextUser are public+settable so tests can
        // drive the composed engine's proxied state through the base.
        private static _inst: MockCommunicationEngineBase | undefined;
        static get Instance(): MockCommunicationEngineBase {
            return (MockCommunicationEngineBase._inst ??= new MockCommunicationEngineBase());
        }
        static getInstance<T>(): T { return MockCommunicationEngineBase.Instance as unknown as T; }
        public ContextUser = { ID: 'test-user-id', Name: 'Test' };
        public Loaded = true;
        async Config() {}
        async Load() {}
        protected async AdditionalLoading() {}
        protected HandleSingleViewResult() {}
        protected RunViewProviderToUse = undefined;

        private _Metadata = {
            Providers: [],
            ProviderMessageTypes: [],
            BaseMessageTypes: [],
            EntityCommunicationMessageTypes: [],
            EntityCommunicationFields: [],
        };

        get Metadata() { return this._Metadata; }
        get Providers() { return this._Metadata.Providers; }
        get ProviderMessageTypes() { return this._Metadata.ProviderMessageTypes; }
        get BaseMessageTypes() { return this._Metadata.BaseMessageTypes; }

        async StartRun() {
            return {
                ID: 'run-1',
                Save: vi.fn().mockResolvedValue(true),
                set Status(_v: string) {},
                set EndedAt(_v: Date) {},
            };
        }
        async EndRun() { return true; }
        async StartLog() {
            return {
                Save: vi.fn().mockResolvedValue(true),
                set Status(_v: string) {},
                set ErrorMessage(_v: string) {},
                get LatestResult() { return null; },
            };
        }
    }

    return {
        BaseCommunicationPrincipal: class {},
        BaseCommunicationSender: class {},
        BaseComplianceRule: class {},
        BaseCommunicationProvider: class {
            SendSingleMessage = vi.fn();
            CreateDraft = vi.fn();
        },
        CommunicationEngineBase: MockCommunicationEngineBase,
        Message: MockMessage,
        ProcessedMessage: MockProcessedMessage,
        MessageResult: class {},
        MessageRecipient: class { To = ''; ContextData: unknown = null; },
        ProviderCredentialsBase: class {},
        CreateDraftResult: class {},
    };
});

// ============================================================================
// Import under test
// ============================================================================
import { CommunicationEngine } from '../Engine';
import { ProcessedMessageServer } from '../BaseProvider';
import { TemplateEngineServer } from '@memberjunction/templates';
import { LogError } from '@memberjunction/core';

describe('CommunicationEngine', () => {
    let engine: CommunicationEngine;

    beforeEach(() => {
        vi.clearAllMocks();
        engine = new CommunicationEngine();
        // Loaded proxies to the (shared, cached) base mock — reset it here for per-test isolation.
        (engine as unknown as { base: { Loaded: boolean } }).base.Loaded = true;
        (engine as Record<string, unknown>)['ContextUser'] = { ID: 'test-user-id', Name: 'Test' };
    });

    describe('Instance', () => {
        it('should return a singleton instance', () => {
            const instance = CommunicationEngine.Instance;
            expect(instance).toBeDefined();
        });
    });

    describe('GetProvider', () => {
        it('should throw when not loaded', () => {
            (engine as unknown as { base: { Loaded: boolean } }).base.Loaded = false;

            expect(() => engine.GetProvider('TestProvider')).toThrow('Metadata not loaded');
        });

        it('should throw when ClassFactory returns null', () => {
            mockClassFactory.CreateInstance.mockReturnValue(null);

            expect(() => engine.GetProvider('NonExistent')).toThrow('Provider NonExistent not found');
        });

        it('should throw when ClassFactory returns base class instance', () => {
            mockClassFactory.CreateInstance.mockReturnValue({
                constructor: { name: 'BaseCommunicationProvider' },
            });

            expect(() => engine.GetProvider('Base')).toThrow('Provider Base not found');
        });

        it('should return provider instance when valid subclass', () => {
            const subClassInstance = {
                constructor: { name: 'SendGridProvider' },
                SendSingleMessage: vi.fn(),
            };
            mockClassFactory.CreateInstance.mockReturnValue(subClassInstance);

            const provider = engine.GetProvider('SendGrid');
            expect(provider).toBe(subClassInstance);
        });

        it('should cache and reuse the same provider instance across repeated calls', () => {
            // Regression test: GetProvider() used to call ClassFactory.CreateInstance on
            // every invocation, which meant a provider's own internal SDK-client cache
            // (e.g. Twilio/Gmail/MSGraph's MJLruCache) was thrown away and rebuilt from
            // scratch every single send.
            const subClassInstance = {
                constructor: { name: 'SendGridProvider' },
                SendSingleMessage: vi.fn(),
            };
            mockClassFactory.CreateInstance.mockReturnValue(subClassInstance);

            const first = engine.GetProvider('SendGrid');
            const second = engine.GetProvider('SendGrid');
            const third = engine.GetProvider('SendGrid');

            expect(first).toBe(subClassInstance);
            expect(second).toBe(first);
            expect(third).toBe(first);
            expect(mockClassFactory.CreateInstance).toHaveBeenCalledTimes(1);
        });

        it('should cache distinct providers separately by name', () => {
            const sendGridInstance = { constructor: { name: 'SendGridProvider' }, SendSingleMessage: vi.fn() };
            const twilioInstance = { constructor: { name: 'TwilioProvider' }, SendSingleMessage: vi.fn() };

            mockClassFactory.CreateInstance.mockImplementation((_base: unknown, key: string) =>
                key === 'SendGrid' ? sendGridInstance : twilioInstance
            );

            const sendGrid = engine.GetProvider('SendGrid');
            const twilio = engine.GetProvider('Twilio');
            const sendGridAgain = engine.GetProvider('SendGrid');

            expect(sendGrid).toBe(sendGridInstance);
            expect(twilio).toBe(twilioInstance);
            expect(sendGridAgain).toBe(sendGridInstance);
            expect(mockClassFactory.CreateInstance).toHaveBeenCalledTimes(2);
        });

        it('should not cache a failed lookup (base-class fallback)', () => {
            mockClassFactory.CreateInstance.mockReturnValue({
                constructor: { name: 'BaseCommunicationProvider' },
            });

            expect(() => engine.GetProvider('Unregistered')).toThrow('Provider Unregistered not found');
            expect(() => engine.GetProvider('Unregistered')).toThrow('Provider Unregistered not found');
            // A failed lookup must not poison the cache with a stale/invalid instance -
            // each retry should re-attempt ClassFactory.CreateInstance.
            expect(mockClassFactory.CreateInstance).toHaveBeenCalledTimes(2);
        });
    });

    describe('SendMessages', () => {
        it('should send a message to each recipient', async () => {
            // Mock StartRun and EndRun
            const mockRun = {
                ID: 'run-1',
                Save: vi.fn().mockResolvedValue(true),
                set Status(_v: string) {},
                set EndedAt(_v: Date) {},
            };
            vi.spyOn((engine as unknown as { base: object }).base as never, 'StartRun' as never).mockResolvedValue(mockRun as never);
            vi.spyOn((engine as unknown as { base: object }).base as never, 'EndRun' as never).mockResolvedValue(true as never);

            // Mock SendSingleMessage
            const sendSpy = vi.spyOn(engine, 'SendSingleMessage').mockResolvedValue({
                Success: true,
                Error: '',
                Message: {} as never,
            });

            const message = {
                From: 'sender@test.com',
                Body: 'Hello',
                Subject: 'Test',
                To: '',
                ContextData: null,
            };
            const recipients = [
                { To: 'a@test.com', ContextData: { name: 'Alice' } },
                { To: 'b@test.com', ContextData: { name: 'Bob' } },
            ];

            const results = await engine.SendMessages(
                'TestProvider',
                'Email',
                message as never,
                recipients as never,
                false
            );

            expect(results).toHaveLength(2);
            expect(sendSpy).toHaveBeenCalledTimes(2);
        });

        it('forwards the acting user to every per-recipient send', async () => {
            vi.spyOn((engine as unknown as { base: object }).base as never, 'StartRun' as never).mockResolvedValue({ ID: 'run-1' } as never);
            vi.spyOn((engine as unknown as { base: object }).base as never, 'EndRun' as never).mockResolvedValue(true as never);
            const sendSpy = vi.spyOn(engine, 'SendSingleMessage').mockResolvedValue({ Success: true, Error: '', Message: {} as never });
            const actingUser = { ID: 'acting-user' };

            await engine.SendMessages('P', 'T', {} as never, [{ To: 'a@test.com', ContextData: null }] as never, true, undefined, actingUser as never);

            expect(sendSpy.mock.calls[0][6]).toBe(actingUser);
        });

        it('should throw when StartRun fails', async () => {
            vi.spyOn((engine as unknown as { base: object }).base as never, 'StartRun' as never).mockResolvedValue(null as never);

            await expect(
                engine.SendMessages('P', 'T', {} as never, [] as never)
            ).rejects.toThrow('Failed to start communication run');
        });

        it('should log an error and preserve results when EndRun fails', async () => {
            const mockRun = { ID: 'run-1' };
            vi.spyOn((engine as unknown as { base: object }).base as never, 'StartRun' as never).mockResolvedValue(mockRun as never);
            vi.spyOn((engine as unknown as { base: object }).base as never, 'EndRun' as never).mockResolvedValue(false as never);
            vi.spyOn(engine, 'SendSingleMessage').mockResolvedValue({
                Success: true,
                Error: '',
                Message: {} as never,
            });

            const results = await engine.SendMessages('P', 'T', {} as never, [{ To: 'a@test.com', ContextData: null }] as never);

            expect(results).toHaveLength(1);
            expect(results[0].Success).toBe(true);
            expect(LogError).toHaveBeenCalledWith(expect.stringContaining('Failed to end communication run run-1'));
        });
    });

    describe('SendSingleMessage', () => {
        it('should throw when not loaded', async () => {
            (engine as unknown as { base: { Loaded: boolean } }).base.Loaded = false;

            await expect(
                engine.SendSingleMessage('P', 'T', {} as never)
            ).rejects.toThrow('Metadata not loaded');
        });

        it('should throw when provider not found', async () => {
            vi.spyOn(engine, 'GetProvider').mockImplementation(() => {
                throw new Error('Provider P not found.');
            });

            await expect(
                engine.SendSingleMessage('P', 'T', {} as never)
            ).rejects.toThrow('Provider P not found');
        });

        it('should return success for preview only mode', async () => {
            const mockProvider = { SendSingleMessage: vi.fn(), constructor: { name: 'TestProvider' } };
            vi.spyOn(engine, 'GetProvider').mockReturnValue(mockProvider as never);

            // Set up Providers metadata
            ((engine as unknown as { base: Record<string, unknown> }).base)['_Metadata'] = {
                Providers: [{
                    Name: 'P',
                    MessageTypes: [{ Name: 'T', ID: 'pmt-1', CommunicationProviderID: 'prov-1' }],
                }],
                ProviderMessageTypes: [],
                BaseMessageTypes: [],
                EntityCommunicationMessageTypes: [],
                EntityCommunicationFields: [],
            };

            // We need to mock ProcessedMessageServer.Process
            const mockMessage = {
                To: 'test@test.com',
                Body: 'Hello',
                Subject: 'Test',
                MessageType: null,
                BodyTemplate: null,
                HTMLBodyTemplate: null,
                SubjectTemplate: null,
            };

            // Spy on ProcessedMessageServer prototype
            vi.spyOn(ProcessedMessageServer.prototype, 'Process').mockResolvedValue({ Success: true });

            const result = await engine.SendSingleMessage('P', 'T', mockMessage as never, undefined, true);

            expect(result.Success).toBe(true);
            expect(mockProvider.SendSingleMessage).not.toHaveBeenCalled();
        });

        it('should return failure result when message processing fails', async () => {
            const mockProvider = { constructor: { name: 'TestProvider' } };
            vi.spyOn(engine, 'GetProvider').mockReturnValue(mockProvider as never);

            ((engine as unknown as { base: Record<string, unknown> }).base)['_Metadata'] = {
                Providers: [{
                    Name: 'P',
                    MessageTypes: [{ Name: 'T', ID: 'pmt-1', CommunicationProviderID: 'prov-1' }],
                }],
                ProviderMessageTypes: [],
                BaseMessageTypes: [],
                EntityCommunicationMessageTypes: [],
                EntityCommunicationFields: [],
            };

            vi.spyOn(ProcessedMessageServer.prototype, 'Process').mockResolvedValue({
                Success: false,
                Message: 'Template render error',
            });

            const result = await engine.SendSingleMessage('P', 'T', { MessageType: null } as never);

            expect(result.Success).toBe(false);
            expect(result.Error).toContain('Failed to process message: Template render error');
            // Flagged so provider fallback chains (NotificationEngine SMS) stop instead of retrying elsewhere.
            expect(result.ProcessingFailed).toBe(true);
        });

        it('should throw when provider message type not found', async () => {
            const mockProvider = { constructor: { name: 'TestProvider' } };
            vi.spyOn(engine, 'GetProvider').mockReturnValue(mockProvider as never);

            ((engine as unknown as { base: Record<string, unknown> }).base)['_Metadata'] = {
                Providers: [{
                    Name: 'P',
                    MessageTypes: [], // No message types
                }],
                ProviderMessageTypes: [],
                BaseMessageTypes: [],
                EntityCommunicationMessageTypes: [],
                EntityCommunicationFields: [],
            };

            await expect(
                engine.SendSingleMessage('P', 'NonExistentType', { MessageType: null } as never)
            ).rejects.toThrow('Provider message type NonExistentType not found');
        });

        it('should throw when provider entity not found in metadata', async () => {
            const mockProvider = { constructor: { name: 'TestProvider' } };
            vi.spyOn(engine, 'GetProvider').mockReturnValue(mockProvider as never);

            ((engine as unknown as { base: Record<string, unknown> }).base)['_Metadata'] = {
                Providers: [], // Empty
                ProviderMessageTypes: [],
                BaseMessageTypes: [],
                EntityCommunicationMessageTypes: [],
                EntityCommunicationFields: [],
            };

            await expect(
                engine.SendSingleMessage('P', 'T', { MessageType: null } as never)
            ).rejects.toThrow('Provider P not found');
        });

        it('should invoke CheckComplianceGateBatch and block send when MJ_COMMS_COMPLIANCE_GATE=true', async () => {
            const prevEnv = process.env.MJ_COMMS_COMPLIANCE_GATE;
            process.env.MJ_COMMS_COMPLIANCE_GATE = 'true';
            try {
                const mockProvider = {
                    constructor: { name: 'TestProvider' },
                    SendSingleMessage: vi.fn().mockResolvedValue({ Success: true, Error: '' }),
                };
                vi.spyOn(engine, 'GetProvider').mockReturnValue(mockProvider as never);
                const gateSpy = vi.spyOn(engine, 'CheckComplianceGateBatch').mockResolvedValue({
                    Allowed: false,
                    Reason: 'Hard Bounce',
                    Detail: 'Suppressed address',
                });

                const pmt = { ID: 'pmt-1', Name: 'T', CommunicationProviderID: 'prov-1', CommunicationBaseMessageTypeID: 'chan-email' };
                ((engine as unknown as { base: Record<string, unknown> }).base)['_Metadata'] = {
                    Providers: [{ ID: 'prov-1', Name: 'P', SupportsSending: true, MessageTypes: [pmt] }],
                    ProviderMessageTypes: [pmt],
                    BaseMessageTypes: [{ ID: 'chan-email', Name: 'Email' }],
                    EntityCommunicationMessageTypes: [],
                    EntityCommunicationFields: [],
                };

                const blockedLog = {
                    ID: 'log-1',
                    Status: 'Pending',
                    ErrorMessage: null as string | null,
                    ComplianceDecision: null as string | null,
                    Save: vi.fn().mockResolvedValue(true),
                };
                ((engine as unknown as { base: Record<string, unknown> }).base)['StartLog'] = vi.fn().mockResolvedValue(blockedLog);

                const result = await engine.SendSingleMessage(
                    'P',
                    'T',
                    { To: 'bounced@example.com', Subject: 'Hi', Body: 'Test', MessageType: null, ContextData: {} } as never,
                );

                expect(gateSpy).toHaveBeenCalledWith('chan-email', ['bounced@example.com'], 'Transactional', expect.anything());
                expect(mockProvider.SendSingleMessage).not.toHaveBeenCalled();
                expect(result.Success).toBe(false);
                expect(result.Error).toContain('Suppressed address');
                // The log says the gate blocked it, so it is not counted as a provider failure.
                expect(JSON.parse(blockedLog.ComplianceDecision ?? 'null')).toEqual({
                    Decision: 'Blocked',
                    Reason: 'Hard Bounce',
                    Detail: 'Suppressed address',
                });
            } finally {
                if (prevEnv === undefined) {
                    delete process.env.MJ_COMMS_COMPLIANCE_GATE;
                } else {
                    process.env.MJ_COMMS_COMPLIANCE_GATE = prevEnv;
                }
            }
        });
    });

    describe('CreateDraft', () => {
        it('should return failure when not loaded', async () => {
            (engine as unknown as { base: { Loaded: boolean } }).base.Loaded = false;

            const result = await engine.CreateDraft({} as never, 'P');
            expect(result.Success).toBe(false);
            expect(result.ErrorMessage).toContain('Metadata not loaded');
        });

        it('should return failure when provider does not support drafts', async () => {
            const mockProvider = { constructor: { name: 'TestProvider' } };
            vi.spyOn(engine, 'GetProvider').mockReturnValue(mockProvider as never);

            ((engine as unknown as { base: Record<string, unknown> }).base)['_Metadata'] = {
                Providers: [{ Name: 'P', SupportsDrafts: false }],
                ProviderMessageTypes: [],
                BaseMessageTypes: [],
                EntityCommunicationMessageTypes: [],
                EntityCommunicationFields: [],
            };

            const result = await engine.CreateDraft({} as never, 'P');
            expect(result.Success).toBe(false);
            expect(result.ErrorMessage).toContain('does not support creating drafts');
        });

        it('should return failure when message processing fails', async () => {
            const mockProvider = { constructor: { name: 'TestProvider' }, CreateDraft: vi.fn() };
            vi.spyOn(engine, 'GetProvider').mockReturnValue(mockProvider as never);

            ((engine as unknown as { base: Record<string, unknown> }).base)['_Metadata'] = {
                Providers: [{ Name: 'P', SupportsDrafts: true }],
                ProviderMessageTypes: [],
                BaseMessageTypes: [],
                EntityCommunicationMessageTypes: [],
                EntityCommunicationFields: [],
            };

            vi.spyOn(ProcessedMessageServer.prototype, 'Process').mockResolvedValue({
                Success: false,
                Message: 'Process failed',
            });

            const result = await engine.CreateDraft({ ContextData: {} } as never, 'P');
            expect(result.Success).toBe(false);
        });

        it('should call provider.CreateDraft on success', async () => {
            const createDraftFn = vi.fn().mockResolvedValue({ Success: true, DraftID: 'draft-123' });
            const mockProvider = { constructor: { name: 'TestProvider' }, CreateDraft: createDraftFn };
            vi.spyOn(engine, 'GetProvider').mockReturnValue(mockProvider as never);

            ((engine as unknown as { base: Record<string, unknown> }).base)['_Metadata'] = {
                Providers: [{ Name: 'P', SupportsDrafts: true }],
                ProviderMessageTypes: [],
                BaseMessageTypes: [],
                EntityCommunicationMessageTypes: [],
                EntityCommunicationFields: [],
            };

            vi.spyOn(ProcessedMessageServer.prototype, 'Process').mockResolvedValue({ Success: true });

            const result = await engine.CreateDraft({ ContextData: {} } as never, 'P');
            expect(result.Success).toBe(true);
            expect(result.DraftID).toBe('draft-123');
            expect(createDraftFn).toHaveBeenCalled();
        });

        it('should handle thrown errors gracefully', async () => {
            vi.spyOn(engine, 'GetProvider').mockImplementation(() => {
                throw new Error('Unexpected error');
            });

            const result = await engine.CreateDraft({} as never, 'P');
            expect(result.Success).toBe(false);
            expect(result.ErrorMessage).toBe('Unexpected error');
        });
    });
});

describe('ProcessedMessageServer', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('should process body without templates', async () => {
        const message = {
            Body: 'Plain body',
            HTMLBody: '<b>HTML body</b>',
            Subject: 'Test Subject',
            BodyTemplate: null,
            HTMLBodyTemplate: null,
            SubjectTemplate: null,
        };

        const processed = new ProcessedMessageServer(message as never);
        const result = await processed.Process();

        expect(result.Success).toBe(true);
        expect(processed.ProcessedBody).toBe('Plain body');
        expect(processed.ProcessedHTMLBody).toBe('<b>HTML body</b>');
        expect(processed.ProcessedSubject).toBe('Test Subject');
    });

    it('renders every template as the user it is processed for', async () => {
        const content = { ID: 'c1', TemplateText: 'Hi' };
        const template = { GetHighestPriorityContent: () => content };
        const message = { Body: null, HTMLBody: 'x', Subject: null, BodyTemplate: template, HTMLBodyTemplate: null, SubjectTemplate: template };
        const actingUser = { ID: 'acting-user' };

        const result = await new ProcessedMessageServer(message as never).Process(false, actingUser as never);

        expect(result.Success).toBe(true);
        const render = vi.mocked(TemplateEngineServer.Instance.RenderTemplate);
        expect(render).toHaveBeenCalled();
        for (const call of render.mock.calls) {
            expect(call[5]).toEqual({ ContextUser: actingUser });
        }
    });

    it('should set empty HTML body when no HTMLBody and no template', async () => {
        const message = {
            Body: 'Text',
            HTMLBody: null,
            Subject: null,
            BodyTemplate: null,
            HTMLBodyTemplate: null,
            SubjectTemplate: null,
        };

        const processed = new ProcessedMessageServer(message as never);
        const result = await processed.Process();

        expect(result.Success).toBe(true);
        expect(processed.ProcessedHTMLBody).toBe('');
        expect(processed.ProcessedSubject).toBe('');
    });
});
