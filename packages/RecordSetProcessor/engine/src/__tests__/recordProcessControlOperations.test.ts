import { describe, it, expect, vi } from 'vitest';
import {
    BaseEntity,
    EntityInfo,
    type DatabasePlatform,
    type IMetadataProvider,
    type RemoteOpProgress,
    type RemoteOpServerContext,
    type UserInfo,
} from '@memberjunction/core';
import type { MJProcessRunEntity } from '@memberjunction/core-entities';
import { DatabaseProviderStub } from '@memberjunction/unit-testing';
import {
    RecordProcessCancelRunServerOperation,
    RecordProcessPauseRunServerOperation,
    RecordProcessResumeRunServerOperation,
} from '../operations/RecordProcessControlOperations';

interface StoredRunRow {
    ID: string;
    Status: MJProcessRunEntity['Status'];
    CancellationRequested: boolean;
    ProcessedItems: number;
    EndTime: Date | null;
    ResultSummary: string | null;
    StartedByUserID: string | null;
}

/**
 * DatabaseProviderBase test double over a single in-memory ProcessRun row. Save() checks the caller's Update
 * permission and writes the changed fields only. A row lock taken by a SELECT holds back other writers
 * ({@link WriteFromAnotherSession}) until the transaction ends.
 */
class ProcessRunDbProvider extends DatabaseProviderStub {
    public readonly SqlCalls: string[] = [];
    public readonly SavedFields: string[][] = [];
    public CanUpdate = true;
    /** Runs once, right after the operation first reads the row. */
    public AfterFirstLoad?: () => void;
    private rowLocked = false;
    private readonly waitingWrites: Array<() => void> = [];
    private readonly processRunEntity = new EntityInfo({
        ID: 'ENT-PR', Name: 'MJ: Process Runs', SchemaName: '__mj', BaseTable: 'ProcessRun', Fields: [],
    });

    constructor(public readonly Row: StoredRunRow, private readonly platform: DatabasePlatform = 'sqlserver') {
        super();
    }

    /** Another session's write: applied now, or when the lock on the row is released. */
    public WriteFromAnotherSession(changes: Partial<StoredRunRow>): void {
        const apply = (): void => { Object.assign(this.Row, changes); };
        if (this.rowLocked) {
            this.waitingWrites.push(apply);
        } else {
            apply();
        }
    }

    private releaseLock(): void {
        this.rowLocked = false;
        this.waitingWrites.splice(0).forEach((write) => write());
    }

    public override get PlatformKey(): DatabasePlatform { return this.platform; }
    public override get MJCoreSchemaName(): string { return '__mj'; }
    public override async CommitTransaction(): Promise<void> { await super.CommitTransaction(); this.releaseLock(); }
    public override async RollbackTransaction(): Promise<void> { await super.RollbackTransaction(); this.releaseLock(); }
    public override async CreateIndependentInstance(): Promise<this> { return this; }
    public override async ReleaseIndependentInstance(): Promise<void> { return undefined; }
    public override QuoteIdentifier(name: string): string {
        return this.platform === 'postgresql' ? `"${name}"` : `[${name}]`;
    }
    public override QuoteSchemaAndView(schema: string, name: string): string {
        return `${this.QuoteIdentifier(schema)}.${this.QuoteIdentifier(name)}`;
    }
    public override BuildParameterPlaceholder(index: number): string {
        return this.platform === 'postgresql' ? `$${index + 1}` : `@p${index}`;
    }
    public override EntityByName(name: string): EntityInfo | undefined {
        return name === 'MJ: Process Runs' ? this.processRunEntity : undefined;
    }

    public override async GetEntityObject<T extends BaseEntity>(): Promise<T> {
        const loaded: StoredRunRow = { ...this.Row, ID: '' };
        const entity = Object.assign({ ...loaded }, {
            LatestResult: { CompleteMessage: '' },
            Load: async (id: string): Promise<boolean> => {
                if (id !== this.Row.ID) {
                    return false;
                }
                Object.assign(loaded, this.Row);
                Object.assign(entity, this.Row);
                const hook = this.AfterFirstLoad;
                this.AfterFirstLoad = undefined;
                hook?.();
                return true;
            },
            Save: async (): Promise<boolean> => {
                if (!this.CanUpdate) {
                    entity.LatestResult = { CompleteMessage: 'user does not have permission to Update' };
                    return false;
                }
                const changed = (Object.keys(loaded) as Array<keyof StoredRunRow>).filter((k) => entity[k] !== loaded[k]);
                Object.assign(this.Row, Object.fromEntries(changed.map((k) => [k, entity[k]])));
                this.SavedFields.push(changed);
                return true;
            },
        });
        // Only the members the operations use are present
        return entity as unknown as T;
    }

    public override async ExecuteSQL<T>(query: string): Promise<Array<T>> {
        this.SqlCalls.push(query);
        if (!/^SELECT\b/.test(query)) {
            throw new Error(`Unexpected SQL: ${query}`);
        }
        this.rowLocked = this.Depth > 0;
        return [];
    }
}

const runRow = (overrides: Partial<StoredRunRow> = {}): StoredRunRow => ({
    ID: 'run-1', Status: 'Running', CancellationRequested: false, ProcessedItems: 1, EndTime: null, ResultSummary: null,
    StartedByUserID: 'user-1', ...overrides,
});

/** The caller is `user-1`, who started the fixture run unless a test says otherwise. */
function makeContext(provider: IMetadataProvider, userId = 'user-1'): RemoteOpServerContext {
    return {
        provider,
        user: { ID: userId } as UserInfo,
        emitProgress: (_p: RemoteOpProgress) => undefined,
    };
}

const OPERATIONS = [
    ['PauseRun', RecordProcessPauseRunServerOperation, false],
    ['CancelRun', RecordProcessCancelRunServerOperation, false],
    ['ResumeRun', RecordProcessResumeRunServerOperation, true],
] as const;

describe('RecordProcessControlOperations', () => {
    it.each(OPERATIONS)('%s refuses a caller who did not start the run and holds no run authorization', async (_name, Operation, flag) => {
        const provider = new ProcessRunDbProvider(runRow({ CancellationRequested: flag, StartedByUserID: 'someone-else' }));
        const out = await new Operation().ExecuteServer({ processRunID: 'run-1' }, makeContext(provider, 'user-1'));
        expect(out.Success).toBe(false);
        expect(out.ResultCode).toBe('FORBIDDEN');
        expect(provider.SavedFields).toEqual([]);
        expect(provider.Row.CancellationRequested).toBe(flag);
    });

    it.each(OPERATIONS)('%s fails and leaves the run untouched when the caller may not update Process Runs', async (_name, Operation, flag) => {
        const provider = new ProcessRunDbProvider(runRow({ CancellationRequested: flag }));
        provider.CanUpdate = false;
        const out = await new Operation().ExecuteServer({ processRunID: 'run-1' }, makeContext(provider));
        expect(out.Success).toBe(false);
        expect(out.ErrorMessage).toContain('permission to Update');
        expect(provider.Row.CancellationRequested).toBe(flag);
    });

    it.each<[DatabasePlatform, string]>([
        ['sqlserver', 'SELECT [ID] FROM [__mj].[ProcessRun] WITH (UPDLOCK, ROWLOCK) WHERE [ID] = @p0'],
        ['postgresql', 'SELECT "ID" FROM "__mj"."ProcessRun" WHERE "ID" = $1 FOR UPDATE'],
    ])('saves only CancellationRequested through the entity, under a row lock (%s)', async (platform, lockSql) => {
        const provider = new ProcessRunDbProvider(runRow({ ProcessedItems: 5 }), platform);
        const paused = await new RecordProcessPauseRunServerOperation().ExecuteServer({ processRunID: 'run-1' }, makeContext(provider));
        expect(paused.Output?.status).toBe('Running');
        expect(provider.Row.CancellationRequested).toBe(true);

        provider.WriteFromAnotherSession({ Status: 'Paused' });
        const resumed = await new RecordProcessResumeRunServerOperation().ExecuteServer({ processRunID: 'run-1' }, makeContext(provider));
        expect(resumed.Output?.status).toBe('Paused');
        expect(provider.Row.CancellationRequested).toBe(false);

        expect(provider.SqlCalls).toEqual([lockSql, lockSql]);
        expect(provider.SavedFields).toEqual([['CancellationRequested'], ['CancellationRequested']]);
    });

    it('makes a completion that arrives after the status check wait until the request is saved', async () => {
        const provider = new ProcessRunDbProvider(runRow());
        const completedDuringRequest: boolean[] = [];
        const write = provider.WriteFromAnotherSession.bind(provider);
        const completeDuringRequest = (): void => {
            write({ Status: 'Completed', EndTime: new Date('2026-12-22T06:00:00Z'), ResultSummary: '{"Attempted":2}' });
            completedDuringRequest.push(provider.Row.Status === 'Completed');
        };
        // The first read is the authorization check (who started the run); the completion lands right
        // after the operation's own status read.
        provider.AfterFirstLoad = () => { provider.AfterFirstLoad = completeDuringRequest; };
        const out = await new RecordProcessPauseRunServerOperation().ExecuteServer({ processRunID: 'run-1' }, makeContext(provider));
        expect(completedDuringRequest).toEqual([false]);
        expect(out.Output?.status).toBe('Running');
        expect(provider.Row).toMatchObject({ Status: 'Completed', ResultSummary: '{"Attempted":2}' });
    });

    it('does not save a finished run', async () => {
        for (const status of ['Completed', 'Failed', 'Cancelled'] as const) {
            for (const [, Operation, flag] of OPERATIONS) {
                const provider = new ProcessRunDbProvider(runRow({ Status: status, CancellationRequested: flag }));
                const out = await new Operation().ExecuteServer({ processRunID: 'run-1' }, makeContext(provider));
                expect(out.Output?.status).toBe(status);
                expect(provider.SavedFields).toEqual([]);
                expect(provider.Row.CancellationRequested).toBe(flag);
            }
        }
    });

    it('saves through the entity on a provider without transactions', async () => {
        const run = {
            ID: 'run-1', Status: 'Running', CancellationRequested: false, StartedByUserID: 'user-1',
            Load: vi.fn(async () => true), Save: vi.fn(async () => true),
        };
        const provider = { GetEntityObject: vi.fn(async () => run) } as unknown as IMetadataProvider;
        const out = await new RecordProcessCancelRunServerOperation().ExecuteServer({ processRunID: 'run-1' }, makeContext(provider));
        expect(out.Output?.status).toBe('Running');
        expect(run.CancellationRequested).toBe(true);
        expect(run.Save).toHaveBeenCalledTimes(1);
    });
});
