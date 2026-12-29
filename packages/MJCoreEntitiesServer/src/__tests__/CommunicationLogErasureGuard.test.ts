import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    BaseEntity,
    ServerOperationScopeManager,
    WellKnownUserSource,
    type IMetadataProvider,
    type RunViewParams,
    type UserInfo,
} from '@memberjunction/core';
import { CommsActivityWorker, RunWithTrustedCommsErasure, RunWithTrustedInboundCommsIngress } from '@memberjunction/communication-engine';
import type { MJCommunicationLogEntity } from '@memberjunction/core-entities';
import { INBOUND_LOG_FORGERY_REFUSED, MJCommunicationLogEntityServer } from '../custom/MJCommunicationLogEntityServer.server';

const ADMIN_USER = { ID: '11111111-1111-4111-8111-111111111111', Name: 'Admin' } as UserInfo;
const SYSTEM_USER = { ID: '22222222-2222-4222-8222-222222222222', Name: 'System' } as UserInfo;
const ENDPOINT_ID = '33333333-3333-4333-8333-333333333333';
const ADDRESS = 'person@example.com';

type LogColumns = Pick<
    MJCommunicationLogEntity,
    'RecipientAddress' | 'SenderAddress' | 'CorrelationData' | 'DeferredPayload' | 'MessageContent' | 'Status' | 'ErrorMessage'
>;

interface InboundLog {
    Entity: MJCommunicationLogEntityServer;
    /** Sets the user the row was loaded as, as a RunView does. */
    LoadAs(user: UserInfo): void;
    Refusals: string[];
}

/**
 * A saved `Direction='Receiving'` row as the real server class, with the base class's persistence
 * replaced: column values, dirty tracking and the loading user are held here, and `super.Save()`
 * is spied.
 */
function buildInboundLog(overrides: Partial<LogColumns> = {}, isSaved = true): InboundLog {
    const original: LogColumns = {
        RecipientAddress: 'support@org.example',
        SenderAddress: ADDRESS,
        CorrelationData: null,
        DeferredPayload: null,
        MessageContent: JSON.stringify({ From: ADDRESS, Body: 'my reply' }),
        Status: 'Complete',
        ErrorMessage: null,
        ...overrides,
    };
    const values: LogColumns = { ...original };
    const refusals: string[] = [];
    let loadedAs: UserInfo = ADMIN_USER;
    const provider = { ProviderType: 'Database', CurrentUser: null } as Partial<IMetadataProvider> as IMetadataProvider;
    const entity = Object.create(MJCommunicationLogEntityServer.prototype) as MJCommunicationLogEntityServer;
    const columns = Object.keys(original) as Array<keyof LogColumns>;
    Object.defineProperties(entity, {
        ID: { get: () => 'log-inbound-1' },
        IsSaved: { get: () => isSaved },
        Direction: { get: () => 'Receiving' },
        CommunicationEndpointID: { get: () => ENDPOINT_ID },
        ComplianceDecision: { get: () => null },
        ProviderToUse: { get: () => provider },
        ContextCurrentUser: { get: () => loadedAs },
        Fields: { get: () => columns.map((Name) => ({ Name, Value: values[Name], Dirty: values[Name] !== original[Name] })) },
        GetFieldByName: { value: (name: string) => (name === 'Direction' ? { Name: 'Direction', OldValue: 'Receiving', Dirty: false } : null) },
        RegisterResultHistoryEntry: { value: (entry: { Message: string }) => refusals.push(entry.Message) },
        LatestResult: { get: () => ({ CompleteMessage: refusals[refusals.length - 1] ?? '' }) },
    });
    for (const column of columns) {
        Object.defineProperty(entity, column, {
            get: () => values[column],
            set: (value: LogColumns[typeof column]) => {
                (values as Record<keyof LogColumns, LogColumns[keyof LogColumns]>)[column] = value;
            },
        });
    }
    return { Entity: entity, LoadAs: (user) => (loadedAs = user), Refusals: refusals };
}

function scrub(log: InboundLog): void {
    log.Entity.SenderAddress = null;
    log.Entity.MessageContent = null;
    log.Entity.RecipientAddress = null;
}

describe('MJCommunicationLogEntityServer erasure of inbound logs', () => {
    let superSave: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation((user) => user?.ID === SYSTEM_USER.ID);
        superSave = vi
            .spyOn(Object.getPrototypeOf(MJCommunicationLogEntityServer.prototype) as BaseEntity, 'Save')
            .mockResolvedValue(true);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('a save inside the erasure scope', () => {
        it('is allowed for the system user when it only nulls personal-data columns', async () => {
            const log = buildInboundLog();
            log.LoadAs(SYSTEM_USER);
            scrub(log);

            expect(await RunWithTrustedCommsErasure(log.Entity, () => log.Entity.Save())).toBe(true);
            expect(superSave).toHaveBeenCalledTimes(1);
        });

        it.each<[string, (log: InboundLog) => void]>([
            ['also changes a column that is not personal data', (log) => (log.Entity.Status = 'Failed')],
            ['sets a personal-data column to a value instead of null', (log) => (log.Entity.SenderAddress = 'forged@example.com')],
        ])('is refused when it %s', async (_what, tamper) => {
            const log = buildInboundLog();
            log.LoadAs(SYSTEM_USER);
            scrub(log);
            tamper(log);

            expect(await RunWithTrustedCommsErasure(log.Entity, () => log.Entity.Save())).toBe(false);
            expect(log.Refusals[0]).toContain(INBOUND_LOG_FORGERY_REFUSED);
            expect(superSave).not.toHaveBeenCalled();
        });

        it('is refused for a user who is not the system user', async () => {
            const log = buildInboundLog();
            log.LoadAs(ADMIN_USER);
            scrub(log);

            expect(await RunWithTrustedCommsErasure(log.Entity, () => log.Entity.Save())).toBe(false);
            expect(log.Refusals[0]).toContain(INBOUND_LOG_FORGERY_REFUSED);
        });

        it('is refused for a row that is not saved yet: erasure never creates an inbound log', async () => {
            const log = buildInboundLog({ SenderAddress: null, MessageContent: null, RecipientAddress: null }, false);
            log.LoadAs(SYSTEM_USER);

            expect(await RunWithTrustedCommsErasure(log.Entity, () => log.Entity.Save())).toBe(false);
        });

        it('is refused when the scope was opened for a different log', async () => {
            const log = buildInboundLog();
            const other = buildInboundLog();
            log.LoadAs(SYSTEM_USER);
            scrub(log);

            expect(await RunWithTrustedCommsErasure(other.Entity, () => log.Entity.Save())).toBe(false);
        });

        it('is refused inside a client CRUD boundary', async () => {
            const log = buildInboundLog();
            log.LoadAs(SYSTEM_USER);
            scrub(log);

            const saved = await RunWithTrustedCommsErasure(log.Entity, () =>
                ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => log.Entity.Save()),
            );
            expect(saved).toBe(false);
        });
    });

    it('still lets the ingress pipeline write any column of an inbound log', async () => {
        const log = buildInboundLog();
        log.LoadAs(SYSTEM_USER);
        log.Entity.Status = 'Failed';

        expect(await RunWithTrustedInboundCommsIngress(log.Entity, () => log.Entity.Save())).toBe(true);
    });

    describe('CommsActivityWorker.EraseEndpointPII over a real inbound log', () => {
        function buildWorker(log: InboundLog): { Worker: CommsActivityWorker; Endpoint: { Status: string; NormalizedValue: string | null } } {
            const endpoint = {
                ID: ENDPOINT_ID,
                BaseMessageTypeID: 'chan-email',
                NormalizedValue: ADDRESS as string | null,
                Status: 'Active',
                Save: async () => true,
            };
            const provider = {
                async RunView(params: RunViewParams, user?: UserInfo) {
                    let results: object[] = [];
                    if (params.EntityName === 'MJ: Communication Endpoints') {
                        results = [endpoint];
                    } else if (params.EntityName === 'MJ: Communication Logs') {
                        // As a RunView does: the row is the user's who read it, and drops out once scrubbed.
                        log.LoadAs(user ?? ADMIN_USER);
                        results = log.Entity.SenderAddress !== null || log.Entity.MessageContent !== null ? [log.Entity] : [];
                    }
                    return { Success: true, Results: results, RowCount: results.length, TotalRowCount: results.length, ErrorMessage: '' };
                },
            };
            return { Worker: new CommsActivityWorker(provider as unknown as IMetadataProvider), Endpoint: endpoint };
        }

        it("scrubs the erased person's reply and marks the endpoint Erased, when called by an admin", async () => {
            vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(SYSTEM_USER);
            const log = buildInboundLog();
            const { Worker, Endpoint } = buildWorker(log);

            const result = await Worker.EraseEndpointPII(ENDPOINT_ID, 'chan-email', ADMIN_USER);

            expect(result).toMatchObject({ Found: true, ScrubbedLogs: 1 });
            expect(log.Refusals).toEqual([]);
            expect(superSave).toHaveBeenCalledTimes(1);
            expect(log.Entity.SenderAddress).toBeNull();
            expect(log.Entity.MessageContent).toBeNull();
            expect(Endpoint.Status).toBe('Erased');
            expect(Endpoint.NormalizedValue).toBeNull();
        });

        it('fails, and leaves the endpoint un-erased, in a process with no system user to scrub as', async () => {
            vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(null);
            const log = buildInboundLog();
            const { Worker, Endpoint } = buildWorker(log);

            await expect(Worker.EraseEndpointPII(ENDPOINT_ID, 'chan-email', ADMIN_USER)).rejects.toThrow(INBOUND_LOG_FORGERY_REFUSED);
            expect(superSave).not.toHaveBeenCalled();
            expect(Endpoint.Status).toBe('Active');
        });
    });
});
