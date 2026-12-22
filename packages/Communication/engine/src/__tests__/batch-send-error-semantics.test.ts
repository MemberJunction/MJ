/**
 * Regression tests for #2819: Communication Engine batch-send error semantics.
 *
 * Verifies:
 *  1. StartLog failure (returning null or throwing) does not block dispatch and is recorded on AuditError.
 *  2. Post-send log.Save() failure (returning false or throwing) never converts an accepted send into a throw.
 *  3. Template/message processing failure for one recipient fails only that row; batch continues and run ends Failed.
 *  4. Unexpected per-recipient errors (e.g., provider throws) fail only that row; batch continues and run ends Failed.
 *  5. EndRun receives status ('Complete' vs 'Failed') and ErrorMessage summary when any row fails.
 *  6. EndRun failure (returning false or throwing) does not discard the results array.
 *  7. Compliance gate still blocks suppressed recipients even when StartLog fails.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockClassFactory, mockLogError } = vi.hoisted(() => ({
    mockClassFactory: {
        CreateInstance: vi.fn(),
        GetAllRegistrations: vi.fn().mockReturnValue([]),
    },
    mockLogError: vi.fn(),
}));

vi.mock('@memberjunction/global', () => ({
    UUIDSet: class UUIDSetMock extends Set<string> {},
    MJGlobal: {
        Instance: {
            ClassFactory: mockClassFactory,
        },
    },
    RegisterClass: () => (target: Function) => target,
    BaseSingleton: class BaseSingletonMock {
        protected constructor() {}
        protected static getInstance<U>(this: new () => U): U {
            return new this();
        }
    },
}));

vi.mock('@memberjunction/core', () => ({
    Metadata: vi.fn().mockImplementation(() => ({ GetEntityObject: vi.fn() })),
    LogError: mockLogError,
    LogStatus: vi.fn(),
    UserInfo: class {},
    BaseEngine: class {
        static getInstance<T>(): T {
            return new (this as never)() as T;
        }
        protected ContextUser = { ID: 'test-user-id', Name: 'Test' };
        protected Loaded = true;
        async Config() {}
        async Load() {}
    },
    BaseEnginePropertyConfig: class {},
    IMetadataProvider: class {},
}));

vi.mock('@memberjunction/core-entities', () => ({
    MJCommunicationRunEntity: class {},
    MJCommunicationLogEntity: class {},
    MJCommunicationBaseMessageTypeEntity: class {},
    MJCommunicationProviderMessageTypeEntity: class {},
    MJCommunicationProviderEntity: class {},
    MJEntityCommunicationFieldEntity: class {},
    MJEntityCommunicationMessageTypeEntity: class {},
    MJTemplateEntityExtended: class {},
}));

vi.mock('@memberjunction/templates', () => ({
    TemplateEngineServer: {
        Instance: {
            Config: vi.fn().mockResolvedValue(undefined),
            RenderTemplate: vi.fn().mockResolvedValue({ Success: true, Output: 'Rendered' }),
        },
    },
}));

interface MockRun {
    ID: string;
    Status: string;
    ErrorMessage: string | null;
    EndedAt: Date | null;
    Save: ReturnType<typeof vi.fn>;
}

interface MockLog {
    ID: string;
    Status: string;
    ProviderMessageID: string | null;
    ErrorMessage: string | null;
    CorrelationData: string | null;
    ComplianceDecision: string | null;
    LatestResult: { Message?: string; CompleteMessage?: string } | null;
    Save: ReturnType<typeof vi.fn>;
}

interface MockMetadataStore {
    Providers: Array<{
        ID: string;
        Name: string;
        SupportsSending: boolean;
        MessageTypes: Array<{
            ID: string;
            Name: string;
            CommunicationProviderID: string;
            CommunicationBaseMessageTypeID: string;
        }>;
    }>;
    ProviderMessageTypes: unknown[];
    BaseMessageTypes: unknown[];
    EntityCommunicationMessageTypes: unknown[];
    EntityCommunicationFields: unknown[];
}

interface MockBaseEngine {
    ContextUser: { ID: string; Name: string };
    Loaded: boolean;
    Metadata: MockMetadataStore;
    Providers: MockMetadataStore['Providers'];
    ProviderMessageTypes: unknown[];
    BaseMessageTypes: unknown[];
    StartRun: ReturnType<typeof vi.fn>;
    EndRun: ReturnType<typeof vi.fn>;
    StartLog: ReturnType<typeof vi.fn>;
}

vi.mock('@memberjunction/communication-types', () => {
    class MockMessage {
        MessageType: Record<string, unknown> | null = null;
        From = '';
        To = '';
        Body = '';
        HTMLBody = '';
        Subject = '';
        ContextData: unknown = null;
        CorrelationData?: Record<string, unknown>;
        BodyTemplate: unknown = null;
        HTMLBodyTemplate: unknown = null;
        SubjectTemplate: unknown = null;
        CheckComplianceGate?: boolean;

        constructor(copyFrom?: Record<string, unknown>) {
            if (copyFrom) {
                Object.assign(this, copyFrom);
            }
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
        private static _inst: MockCommunicationEngineBase | undefined;
        static get Instance(): MockCommunicationEngineBase {
            return (MockCommunicationEngineBase._inst ??= new MockCommunicationEngineBase());
        }
        public ContextUser = { ID: 'test-user-id', Name: 'Test' };
        public Loaded = true;
        public Metadata: MockMetadataStore = {
            Providers: [],
            ProviderMessageTypes: [],
            BaseMessageTypes: [],
            EntityCommunicationMessageTypes: [],
            EntityCommunicationFields: [],
        };

        public get Providers() { return this.Metadata.Providers; }
        public get ProviderMessageTypes() { return this.Metadata.ProviderMessageTypes; }
        public get BaseMessageTypes() { return this.Metadata.BaseMessageTypes; }

        public StartRun = vi.fn();
        public EndRun = vi.fn();
        public StartLog = vi.fn();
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
        MessageRecipient: class {
            To = '';
            ContextData: unknown = null;
        },
        ProviderCredentialsBase: class {},
        CreateDraftResult: class {},
    };
});

import { CommunicationEngine } from '../Engine';
import { ProcessedMessageServer } from '../BaseProvider';
import { Message, MessageRecipient } from '@memberjunction/communication-types';

function createRun(id = 'run-1'): MockRun {
    return {
        ID: id,
        Status: 'Pending',
        ErrorMessage: null,
        EndedAt: null,
        Save: vi.fn().mockResolvedValue(true),
    };
}

function createLog(id: string, saveImpl?: () => Promise<boolean>): MockLog {
    return {
        ID: id,
        Status: 'Pending',
        ProviderMessageID: null,
        ErrorMessage: null,
        CorrelationData: null,
        ComplianceDecision: null,
        LatestResult: null,
        Save: vi.fn().mockImplementation(saveImpl ?? (async () => true)),
    };
}

function getBase(engine: CommunicationEngine): MockBaseEngine {
    return Reflect.get(engine, 'base') as MockBaseEngine;
}

function configureEngine(engine: CommunicationEngine, providerSend: ReturnType<typeof vi.fn>): MockBaseEngine {
    const base = getBase(engine);
    base.Loaded = true;
    base.ContextUser = { ID: 'test-user-id', Name: 'Test' };
    base.Metadata = {
        Providers: [{
            ID: 'prov-1',
            Name: 'TestProvider',
            SupportsSending: true,
            MessageTypes: [{
                ID: 'pmt-1',
                Name: 'Email',
                CommunicationProviderID: 'prov-1',
                CommunicationBaseMessageTypeID: 'chan-email',
            }],
        }],
        ProviderMessageTypes: [],
        BaseMessageTypes: [],
        EntityCommunicationMessageTypes: [],
        EntityCommunicationFields: [],
    };
    base.StartRun = vi.fn().mockResolvedValue(createRun());
    base.EndRun = vi.fn().mockImplementation(
        async (run: MockRun, status: string = 'Complete', errorMessage?: string) => {
            run.Status = status;
            run.EndedAt = new Date();
            if (errorMessage !== undefined) {
                run.ErrorMessage = errorMessage;
            }
            return run.Save();
        }
    );
    base.StartLog = vi.fn().mockImplementation(async (msg: Message) => createLog(`log-${msg.To}`));

    vi.spyOn(engine, 'GetProvider').mockReturnValue({
        constructor: { name: 'MockProvider' },
        SendSingleMessage: providerSend,
    } as never);

    return base;
}

function baseMessage(overrides: Partial<Message> = {}): Message {
    const msg = new Message();
    msg.From = 'sender@example.com';
    msg.Subject = 'Invite';
    msg.Body = 'Hello';
    msg.To = '';
    msg.ContextData = {};
    Object.assign(msg, overrides);
    return msg;
}

function recipientsOf(...addresses: string[]): MessageRecipient[] {
    return addresses.map((to) => {
        const r = new MessageRecipient();
        r.To = to;
        r.ContextData = {};
        return r;
    });
}

describe('CommunicationEngine batch-send error semantics (#2819)', () => {
    let engine: CommunicationEngine;

    beforeEach(() => {
        vi.clearAllMocks();
        engine = new CommunicationEngine();
    });

    it('dispatches even when StartLog returns null and records the audit failure on the result', async () => {
        const providerSend = vi.fn().mockImplementation(async (msg: Message) => ({
            Success: true,
            Error: '',
            ProviderMessageID: `pid-${msg.To}`,
            Message: msg,
        }));
        const base = configureEngine(engine, providerSend);
        const run = createRun('run-startlog-null');
        base.StartRun.mockResolvedValue(run);
        base.StartLog.mockImplementation(async (msg: Message) =>
            msg.To === 'a@example.com' ? null : createLog(`log-${msg.To}`)
        );
        vi.spyOn(ProcessedMessageServer.prototype, 'Process').mockResolvedValue({ Success: true });

        const results = await engine.SendMessages(
            'TestProvider',
            'Email',
            baseMessage(),
            recipientsOf('a@example.com', 'b@example.com'),
        );

        expect(providerSend).toHaveBeenCalledTimes(2);
        expect(results).toHaveLength(2);
        expect(results[0].Success).toBe(true);
        expect(results[0].ProviderMessageID).toBe('pid-a@example.com');
        expect(results[0].CommunicationLogID).toBeUndefined();
        expect(results[0].AuditError).toContain('Failed to start log');
        expect(results[1].Success).toBe(true);
        expect(results[1].CommunicationLogID).toBe('log-b@example.com');
        expect(results[1].AuditError).toBeUndefined();
        expect(base.EndRun).toHaveBeenCalledWith(run, 'Complete', undefined);
    });

    it('dispatches even when StartLog throws and records the audit failure on the result', async () => {
        const providerSend = vi.fn().mockImplementation(async (msg: Message) => ({
            Success: true,
            Error: '',
            Message: msg,
        }));
        const base = configureEngine(engine, providerSend);
        const run = createRun('run-startlog-throw');
        base.StartRun.mockResolvedValue(run);
        base.StartLog.mockRejectedValueOnce(new Error('DB connection timeout'));
        vi.spyOn(ProcessedMessageServer.prototype, 'Process').mockResolvedValue({ Success: true });

        const results = await engine.SendMessages(
            'TestProvider',
            'Email',
            baseMessage(),
            recipientsOf('a@example.com', 'b@example.com'),
        );

        expect(providerSend).toHaveBeenCalledTimes(2);
        expect(results).toHaveLength(2);
        expect(results[0].Success).toBe(true);
        expect(results[0].AuditError).toContain('DB connection timeout');
        expect(results[1].Success).toBe(true);
        expect(results[1].AuditError).toBeUndefined();
        expect(base.EndRun).toHaveBeenCalledWith(run, 'Complete', undefined);
    });

    it('preserves an accepted send when post-send log.Save() returns false or throws', async () => {
        const providerSend = vi.fn().mockImplementation(async (msg: Message) => ({
            Success: true,
            Error: '',
            ProviderMessageID: `pid-${msg.To}`,
            Message: msg,
        }));
        const base = configureEngine(engine, providerSend);
        const run = createRun('run-postlog');
        base.StartRun.mockResolvedValue(run);
        base.StartLog.mockImplementation(async (msg: Message) => {
            if (msg.To === 'false-save@example.com') {
                const log = createLog('log-false', async () => false);
                log.LatestResult = { Message: 'Deadlock on update' };
                return log;
            }
            if (msg.To === 'throw-save@example.com') {
                return createLog('log-throw', async () => {
                    throw new Error('Socket hang up');
                });
            }
            return createLog(`log-${msg.To}`);
        });
        vi.spyOn(ProcessedMessageServer.prototype, 'Process').mockResolvedValue({ Success: true });

        const results = await engine.SendMessages(
            'TestProvider',
            'Email',
            baseMessage(),
            recipientsOf('false-save@example.com', 'throw-save@example.com', 'ok@example.com'),
        );

        expect(providerSend).toHaveBeenCalledTimes(3);
        expect(results).toHaveLength(3);
        expect(results[0].Success).toBe(true);
        expect(results[0].CommunicationLogID).toBe('log-false');
        expect(results[0].ProviderMessageID).toBe('pid-false-save@example.com');
        expect(results[0].AuditError).toContain('Deadlock on update');

        expect(results[1].Success).toBe(true);
        expect(results[1].CommunicationLogID).toBe('log-throw');
        expect(results[1].AuditError).toContain('Socket hang up');

        expect(results[2].Success).toBe(true);
        expect(results[2].AuditError).toBeUndefined();
        expect(base.EndRun).toHaveBeenCalledWith(run, 'Complete', undefined);
    });

    it('fails only the affected row on template-processing failure, continues the batch, and marks the run Failed', async () => {
        const providerSend = vi.fn().mockImplementation(async (msg: Message) => ({
            Success: true,
            Error: '',
            Message: msg,
        }));
        const base = configureEngine(engine, providerSend);
        const run = createRun('run-template-fail');
        base.StartRun.mockResolvedValue(run);
        vi.spyOn(ProcessedMessageServer.prototype, 'Process').mockImplementation(async function (this: ProcessedMessageServer) {
            if (this.To === 'bad-template@example.com') {
                return { Success: false, Message: 'Missing variable FirstName' };
            }
            return { Success: true };
        });

        const results = await engine.SendMessages(
            'TestProvider',
            'Email',
            baseMessage(),
            recipientsOf('bad-template@example.com', 'good@example.com'),
        );

        expect(providerSend).toHaveBeenCalledTimes(1);
        expect(results).toHaveLength(2);
        expect(results[0].Success).toBe(false);
        expect(results[0].Error).toContain('Missing variable FirstName');
        expect(results[1].Success).toBe(true);
        expect(base.EndRun).toHaveBeenCalledTimes(1);
        expect(base.EndRun).toHaveBeenCalledWith(
            run,
            'Failed',
            expect.stringContaining('1 of 2 message(s) failed'),
        );
        expect(run.Status).toBe('Failed');
        expect(run.ErrorMessage).toContain('Missing variable FirstName');
    });

    it('catches unexpected per-recipient throws, continues the batch, and marks the run Failed', async () => {
        const providerSend = vi.fn().mockImplementation(async (msg: Message) => {
            if (msg.To === 'boom@example.com') {
                throw new Error('Provider crashed');
            }
            return { Success: true, Error: '', Message: msg };
        });
        const base = configureEngine(engine, providerSend);
        const run = createRun('run-provider-throw');
        base.StartRun.mockResolvedValue(run);
        vi.spyOn(ProcessedMessageServer.prototype, 'Process').mockResolvedValue({ Success: true });

        const results = await engine.SendMessages(
            'TestProvider',
            'Email',
            baseMessage(),
            recipientsOf('boom@example.com', 'after@example.com'),
        );

        expect(results).toHaveLength(2);
        expect(results[0].Success).toBe(false);
        expect(results[0].Error).toContain('Provider crashed');
        expect(results[1].Success).toBe(true);
        expect(base.EndRun).toHaveBeenCalledWith(
            run,
            'Failed',
            expect.stringContaining('Provider crashed'),
        );
        expect(run.Status).toBe('Failed');
    });

    it('does not discard results when EndRun returns false or throws', async () => {
        const providerSend = vi.fn().mockImplementation(async (msg: Message) => ({
            Success: true,
            Error: '',
            Message: msg,
        }));
        const base = configureEngine(engine, providerSend);
        vi.spyOn(ProcessedMessageServer.prototype, 'Process').mockResolvedValue({ Success: true });

        base.EndRun.mockResolvedValueOnce(false);
        const resultsFalse = await engine.SendMessages(
            'TestProvider',
            'Email',
            baseMessage(),
            recipientsOf('a@example.com', 'b@example.com'),
        );
        expect(resultsFalse).toHaveLength(2);
        expect(resultsFalse.every((r) => r.Success)).toBe(true);
        expect(mockLogError).toHaveBeenCalledWith(expect.stringContaining('Failed to end communication run'));

        mockLogError.mockClear();
        base.EndRun.mockRejectedValueOnce(new Error('DB write failed on EndRun'));
        const resultsThrow = await engine.SendMessages(
            'TestProvider',
            'Email',
            baseMessage(),
            recipientsOf('c@example.com'),
        );
        expect(resultsThrow).toHaveLength(1);
        expect(resultsThrow[0].Success).toBe(true);
        expect(mockLogError).toHaveBeenCalledWith(expect.stringContaining('DB write failed on EndRun'));
    });

    it('still enforces the compliance gate when StartLog fails', async () => {
        const providerSend = vi.fn().mockResolvedValue({ Success: true, Error: '' });
        const base = configureEngine(engine, providerSend);
        const run = createRun('run-compliance-no-log');
        base.StartRun.mockResolvedValue(run);
        base.StartLog.mockResolvedValue(null);
        vi.spyOn(ProcessedMessageServer.prototype, 'Process').mockResolvedValue({ Success: true });
        vi.spyOn(engine, 'CheckComplianceGateBatch').mockResolvedValue({
            Allowed: false,
            Reason: 'Unsubscribed',
            Detail: 'Recipient opted out',
        });

        const results = await engine.SendMessages(
            'TestProvider',
            'Email',
            baseMessage({ CheckComplianceGate: true }),
            recipientsOf('opted-out@example.com'),
        );

        expect(providerSend).not.toHaveBeenCalled();
        expect(results).toHaveLength(1);
        expect(results[0].Success).toBe(false);
        expect(results[0].ComplianceBlocked).toBe(true);
        expect(results[0].Error).toContain('Recipient opted out');
        expect(results[0].AuditError).toContain('Failed to start log');
        expect(base.EndRun).toHaveBeenCalledWith(run, 'Failed', expect.stringContaining('Recipient opted out'));
    });

    it('returns per-row outcomes across a mixed batch containing every failure class', async () => {
        const providerSend = vi.fn().mockImplementation(async (msg: Message) => {
            if (msg.To === 'provider-fail@example.com') {
                return { Success: false, Error: '550 mailbox unavailable', Message: msg };
            }
            return { Success: true, Error: '', ProviderMessageID: `id-${msg.To}`, Message: msg };
        });
        const base = configureEngine(engine, providerSend);
        const run = createRun('run-mixed');
        base.StartRun.mockResolvedValue(run);
        base.StartLog.mockImplementation(async (msg: Message) => {
            if (msg.To === 'start-log-fail@example.com') {
                return null;
            }
            if (msg.To === 'end-log-fail@example.com') {
                const log = createLog('log-end-fail', async () => false);
                log.LatestResult = { CompleteMessage: 'Log update timeout' };
                return log;
            }
            return createLog(`log-${msg.To}`);
        });
        vi.spyOn(ProcessedMessageServer.prototype, 'Process').mockImplementation(async function (this: ProcessedMessageServer) {
            if (this.To === 'template-fail@example.com') {
                return { Success: false, Message: 'Bad Nunjucks tag' };
            }
            return { Success: true };
        });

        const results = await engine.SendMessages(
            'TestProvider',
            'Email',
            baseMessage(),
            recipientsOf(
                'template-fail@example.com',
                'start-log-fail@example.com',
                'provider-fail@example.com',
                'end-log-fail@example.com',
                'clean@example.com',
            ),
        );

        expect(results).toHaveLength(5);
        expect(results[0]).toMatchObject({ Success: false });
        expect(results[0].Error).toContain('Bad Nunjucks tag');

        expect(results[1]).toMatchObject({ Success: true, ProviderMessageID: 'id-start-log-fail@example.com' });
        expect(results[1].AuditError).toContain('Failed to start log');

        expect(results[2]).toMatchObject({ Success: false, Error: '550 mailbox unavailable' });

        expect(results[3]).toMatchObject({ Success: true, CommunicationLogID: 'log-end-fail' });
        expect(results[3].AuditError).toContain('Log update timeout');

        expect(results[4]).toMatchObject({ Success: true, CommunicationLogID: 'log-clean@example.com' });
        expect(results[4].AuditError).toBeUndefined();

        expect(providerSend).toHaveBeenCalledTimes(4);
        expect(base.EndRun).toHaveBeenCalledTimes(1);
        expect(run.Status).toBe('Failed');
        expect(run.ErrorMessage).toContain('2 of 5 message(s) failed');
    });

    it('handles StartLog, post-send log, and template failures without throwing in direct SendSingleMessage calls', async () => {
        const providerSend = vi.fn().mockImplementation(async (msg: Message) => ({
            Success: true,
            Error: '',
            ProviderMessageID: `pid-${msg.To}`,
            Message: msg,
        }));
        const base = configureEngine(engine, providerSend);
        vi.spyOn(ProcessedMessageServer.prototype, 'Process').mockImplementation(async function (this: ProcessedMessageServer) {
            if (this.To === 'tpl@example.com') {
                return { Success: false, Message: 'Template broken' };
            }
            return { Success: true };
        });

        const tplResult = await engine.SendSingleMessage('TestProvider', 'Email', baseMessage({ To: 'tpl@example.com' }));
        expect(tplResult.Success).toBe(false);
        expect(tplResult.Error).toContain('Template broken');

        base.StartLog.mockResolvedValueOnce(null);
        const startFailResult = await engine.SendSingleMessage('TestProvider', 'Email', baseMessage({ To: 'start@example.com' }));
        expect(startFailResult.Success).toBe(true);
        expect(startFailResult.AuditError).toContain('Failed to start log');

        base.StartLog.mockResolvedValueOnce(createLog('log-upd', async () => false));
        const endFailResult = await engine.SendSingleMessage('TestProvider', 'Email', baseMessage({ To: 'end@example.com' }));
        expect(endFailResult.Success).toBe(true);
        expect(endFailResult.CommunicationLogID).toBe('log-upd');
        expect(endFailResult.AuditError).toContain('Failed to complete log');
    });
});
