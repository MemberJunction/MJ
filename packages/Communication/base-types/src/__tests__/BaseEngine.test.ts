import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockSave, mockGetEntityObject } = vi.hoisted(() => ({
    mockSave: vi.fn(),
    mockGetEntityObject: vi.fn(),
}));

vi.mock('@memberjunction/core', () => {
    class MockBaseEngine {
        protected ContextUser = { ID: 'user-1' };
        protected get ProviderToUse() {
            return { GetEntityObject: mockGetEntityObject };
        }
        protected async Load() {}
        static _instances = new Map();
        static getInstance() {
            if (!this._instances.has(this)) {
                this._instances.set(this, new this());
            }
            return this._instances.get(this);
        }
    }
    return {
        BaseEngine: MockBaseEngine,
        BaseEnginePropertyConfig: class {},
        IMetadataProvider: class {},
        Metadata: vi.fn().mockImplementation(function () {
            return { GetEntityObject: mockGetEntityObject };
        }),
        UserInfo: class {},
    };
});

vi.mock('@memberjunction/core-entities', () => ({
    MJCommunicationBaseMessageTypeEntity: class {},
    MJCommunicationLogEntity: class {},
    MJCommunicationProviderMessageTypeEntity: class {},
    MJCommunicationRunEntity: class {},
    MJEntityCommunicationFieldEntity: class {},
    MJEntityCommunicationMessageTypeEntity: class {},
}));

vi.mock('@memberjunction/global', () => ({
    RegisterClass: () => () => {},
    UUIDsEqual: (a: string, b: string) => a?.toLowerCase() === b?.toLowerCase(),
}));

vi.mock('../BaseProvider', () => ({
    MJCommunicationProviderEntityExtended: class {
        ID = 'provider-1';
        MessageTypes: unknown[] = [];
    },
    ProcessedMessage: class {},
}));

import { CommunicationEngineBase } from '../BaseEngine';

describe('CommunicationEngineBase', () => {
    let engine: CommunicationEngineBase;

    beforeEach(() => {
        vi.clearAllMocks();
        engine = CommunicationEngineBase.Instance;
    });

    describe('Instance', () => {
        it('should return a singleton instance', () => {
            const instance1 = CommunicationEngineBase.Instance;
            const instance2 = CommunicationEngineBase.Instance;
            expect(instance1).toBeDefined();
            expect(instance2).toBeDefined();
        });
    });

    describe('Metadata getters', () => {
        it('should return empty arrays for BaseMessageTypes initially', () => {
            expect(engine.BaseMessageTypes).toEqual([]);
        });

        it('should return empty arrays for Providers initially', () => {
            expect(engine.Providers).toEqual([]);
        });

        it('should return empty arrays for ProviderMessageTypes initially', () => {
            expect(engine.ProviderMessageTypes).toEqual([]);
        });

        it('should return Metadata object with all sub-properties', () => {
            const md = engine.Metadata;
            expect(md).toBeDefined();
            expect(md.BaseMessageTypes).toEqual([]);
            expect(md.Providers).toEqual([]);
            expect(md.ProviderMessageTypes).toEqual([]);
            expect(md.EntityCommunicationMessageTypes).toEqual([]);
            expect(md.EntityCommunicationFields).toEqual([]);
        });
    });

    describe('AdditionalLoading', () => {
        it('should link ProviderMessageTypes to their Providers', async () => {
            // Set up internal arrays directly (engine uses private properties now)
            const provider1 = { ID: 'p1', MessageTypes: [] } as never;
            const provider2 = { ID: 'p2', MessageTypes: [] } as never;
            (engine as unknown as Record<string, unknown[]>)['_providers'] = [provider1, provider2];
            (engine as unknown as Record<string, unknown[]>)['_providerMessageTypes'] = [
                { CommunicationProviderID: 'p1', Name: 'Email' } as never,
                { CommunicationProviderID: 'p1', Name: 'SMS' } as never,
                { CommunicationProviderID: 'p2', Name: 'Push' } as never,
            ];

            // Call AdditionalLoading (it's protected, so we access it via bracket notation)
            await (engine as unknown as Record<string, Function>)['AdditionalLoading']();

            expect((provider1 as { MessageTypes: unknown[] }).MessageTypes).toHaveLength(2);
            expect((provider2 as { MessageTypes: unknown[] }).MessageTypes).toHaveLength(1);
        });
    });

    describe('StartRun', () => {
        it('should create and save a communication run on success', async () => {
            const mockRun = {
                Status: '',
                Direction: '',
                StartedAt: null as Date | null,
                UserID: '',
                Save: mockSave.mockResolvedValue(true),
            };
            mockGetEntityObject.mockResolvedValue(mockRun);

            const result = await (engine as unknown as Record<string, Function>)['StartRun']();

            expect(mockGetEntityObject).toHaveBeenCalledWith('MJ: Communication Runs', expect.anything());
            expect(result).toBe(mockRun);
            expect(mockRun.Status).toBe('Pending');
            expect(mockRun.Direction).toBe('Sending');
            expect(mockRun.StartedAt).toBeInstanceOf(Date);
        });

        it('should return null when Save fails with LatestResult', async () => {
            const mockRun = {
                Status: '',
                Direction: '',
                StartedAt: null as Date | null,
                UserID: '',
                Save: mockSave.mockResolvedValue(false),
                LatestResult: { CompleteMessage: 'Save error' },
            };
            mockGetEntityObject.mockResolvedValue(mockRun);
            const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

            const result = await (engine as unknown as Record<string, Function>)['StartRun']();

            expect(result).toBeNull();
            expect(consoleSpy).toHaveBeenCalled();
            consoleSpy.mockRestore();
        });

        it('should return null when Save fails without LatestResult', async () => {
            const mockRun = {
                Status: '',
                Direction: '',
                StartedAt: null as Date | null,
                UserID: '',
                Save: mockSave.mockResolvedValue(false),
                LatestResult: null,
            };
            mockGetEntityObject.mockResolvedValue(mockRun);
            const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

            const result = await (engine as unknown as Record<string, Function>)['StartRun']();

            expect(result).toBeNull();
            expect(consoleSpy).toHaveBeenCalledWith('Failed to save communication run: No error details available');
            consoleSpy.mockRestore();
        });
    });

    describe('EndRun', () => {
        it('should set status and end date and save', async () => {
            const mockRun = {
                Status: 'Pending',
                EndedAt: null as Date | null,
                ErrorMessage: null as string | null,
                Save: mockSave.mockResolvedValue(true),
            };

            const result = await (engine as unknown as Record<string, Function>)['EndRun'](mockRun);

            expect(result).toBe(true);
            expect(mockRun.Status).toBe('Complete');
            expect(mockRun.EndedAt).toBeInstanceOf(Date);
            expect(mockRun.ErrorMessage).toBeNull();
        });

        it('should mark run as Failed and record ErrorMessage when provided', async () => {
            const mockRun = {
                Status: 'Pending',
                EndedAt: null as Date | null,
                ErrorMessage: null as string | null,
                Save: mockSave.mockResolvedValue(true),
            };

            const result = await (engine as unknown as Record<string, Function>)['EndRun'](
                mockRun,
                'Failed',
                '2 of 3 message(s) failed: Template error'
            );

            expect(result).toBe(true);
            expect(mockRun.Status).toBe('Failed');
            expect(mockRun.EndedAt).toBeInstanceOf(Date);
            expect(mockRun.ErrorMessage).toBe('2 of 3 message(s) failed: Template error');
        });
    });

    describe('StartLog', () => {
        it.each([
            [true, true],
            [false, false],
            [undefined, false],
        ])('records a DryRun of %s on the log as IsDryRun %s', async (dryRun, expected) => {
            const mockLog = { IsDryRun: null as boolean | null, MessageContent: '', Save: mockSave.mockResolvedValue(true) };
            mockGetEntityObject.mockResolvedValue(mockLog);

            await (engine as unknown as Record<string, Function>)['StartLog']({
                MessageType: { CommunicationProviderID: 'prov-1', ID: 'pmt-1' },
                To: 'user@example.com',
                From: 'sender@example.com',
                ProcessedSubject: 'Subject',
                ProcessedHTMLBody: '',
                ProcessedBody: 'Hello',
                DryRun: dryRun,
            });

            expect(mockLog.IsDryRun).toBe(expected);
        });

        it('should create and save a communication log', async () => {
            const mockLog = {
                CommunicationRunID: '',
                Status: '',
                CommunicationProviderID: '',
                CommunicationProviderMessageTypeID: '',
                MessageDate: null as Date | null,
                Direction: '',
                MessageContent: '',
                Save: mockSave.mockResolvedValue(true),
            };
            mockGetEntityObject.mockResolvedValue(mockLog);

            const processedMessage = {
                MessageType: { CommunicationProviderID: 'prov-1', ID: 'pmt-1' },
                To: 'user@test.com',
                From: 'sender@example.com',
                ProcessedSubject: 'Subject',
                ProcessedHTMLBody: '<p>Hello</p>',
                ProcessedBody: 'Hello',
            };

            const mockRun = { ID: 'run-1' };
            const result = await (engine as unknown as Record<string, Function>)['StartLog'](processedMessage, mockRun);

            expect(result).toBe(mockLog);
            expect(mockLog.CommunicationRunID).toBe('run-1');
            expect(mockLog.Status).toBe('Pending');
            expect(mockLog.Direction).toBe('Sending');
            expect(mockLog.CommunicationProviderID).toBe('prov-1');
            expect(mockLog.CommunicationProviderMessageTypeID).toBe('pmt-1');
            expect(JSON.parse(mockLog.MessageContent)).toEqual({
                To: 'user@test.com',
                From: 'sender@example.com',
                Subject: 'Subject',
                HTMLBody: '<p>Hello</p>',
                TextBody: 'Hello',
            });
        });

        it('records the recipient address on the log, so erasure can find a classic send by address', async () => {
            const mockLog = {
                RecipientAddress: null as string | null,
                MessageContent: '',
                Save: mockSave.mockResolvedValue(true),
            };
            mockGetEntityObject.mockResolvedValue(mockLog);

            await (engine as unknown as Record<string, Function>)['StartLog']({
                MessageType: { CommunicationProviderID: 'prov-1', ID: 'pmt-1' },
                To: '  User@Test.com ',
                From: 'sender@example.com',
                ProcessedSubject: 'Subject',
                ProcessedBody: 'Hello',
            });

            expect(mockLog.RecipientAddress).toBe('User@Test.com');
        });

        it('leaves the recipient address empty when the message has no To', async () => {
            const mockLog = {
                RecipientAddress: null as string | null,
                MessageContent: '',
                Save: mockSave.mockResolvedValue(true),
            };
            mockGetEntityObject.mockResolvedValue(mockLog);

            await (engine as unknown as Record<string, Function>)['StartLog']({
                MessageType: { CommunicationProviderID: 'prov-1', ID: 'pmt-1' },
                To: '   ',
                From: 'sender@example.com',
            });

            expect(mockLog.RecipientAddress).toBeNull();
        });

        it('should handle log without a run', async () => {
            const mockLog = {
                CommunicationRunID: undefined as string | undefined,
                Status: '',
                CommunicationProviderID: '',
                CommunicationProviderMessageTypeID: '',
                MessageDate: null as Date | null,
                Direction: '',
                MessageContent: '',
                Save: mockSave.mockResolvedValue(true),
            };
            mockGetEntityObject.mockResolvedValue(mockLog);

            const processedMessage = {
                MessageType: { CommunicationProviderID: 'prov-1', ID: 'pmt-1' },
                To: 'user@test.com',
                From: 'sender@example.com',
                ProcessedSubject: 'Subject',
                ProcessedHTMLBody: '',
                ProcessedBody: 'Hello',
            };

            const result = await (engine as unknown as Record<string, Function>)['StartLog'](processedMessage);

            expect(result).toBe(mockLog);
            expect(mockLog.CommunicationRunID).toBeUndefined();
        });

        it('keeps the body of a message that contains secrets out of the log', async () => {
            const mockLog = {
                CommunicationRunID: undefined as string | undefined,
                Status: '',
                CommunicationProviderID: '',
                CommunicationProviderMessageTypeID: '',
                MessageDate: null as Date | null,
                Direction: '',
                MessageContent: '',
                Save: mockSave.mockResolvedValue(true),
            };
            mockGetEntityObject.mockResolvedValue(mockLog);

            const processedMessage = {
                MessageType: { CommunicationProviderID: 'prov-1', ID: 'pmt-1' },
                To: 'user@test.com',
                From: 'sender@example.com',
                ProcessedSubject: 'Your link',
                ProcessedHTMLBody: '<a href="https://x.test/redeem?token=marker-123">Open</a>',
                ProcessedBody: 'https://x.test/redeem?token=marker-123',
                ContainsSecrets: true,
            };

            await (engine as unknown as Record<string, Function>)['StartLog'](processedMessage);

            expect(mockLog.MessageContent).not.toContain('marker-123');
            expect(JSON.parse(mockLog.MessageContent)).toMatchObject({ To: 'user@test.com', Subject: 'Your link' });
        });

        it('should return null when log Save fails', async () => {
            const mockLog = {
                CommunicationRunID: '',
                Status: '',
                CommunicationProviderID: '',
                CommunicationProviderMessageTypeID: '',
                MessageDate: null as Date | null,
                Direction: '',
                MessageContent: '',
                Save: mockSave.mockResolvedValue(false),
                LatestResult: { CompleteMessage: 'Save failed' },
            };
            mockGetEntityObject.mockResolvedValue(mockLog);
            const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

            const processedMessage = {
                MessageType: { CommunicationProviderID: 'prov-1', ID: 'pmt-1' },
                To: 'user@test.com',
                From: 'sender@example.com',
                ProcessedSubject: 'Subject',
                ProcessedHTMLBody: '',
                ProcessedBody: '',
            };

            const result = await (engine as unknown as Record<string, Function>)['StartLog'](processedMessage);

            expect(result).toBeNull();
            consoleSpy.mockRestore();
        });
    });
});
