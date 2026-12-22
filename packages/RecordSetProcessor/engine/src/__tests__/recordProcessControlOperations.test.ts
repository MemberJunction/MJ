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
}

/**
 * DatabaseProviderBase test double over a single in-memory ProcessRun row.
 * Simulates BaseEntity.Save() writing every loaded field back to storage (full-row persistence),
 * while ExecuteSQL executes column-scoped conditional UPDATE statements atomically.
 */
class ProcessRunDbProvider extends DatabaseProviderStub {
    public readonly SqlCalls: Array<{ sql: string; params: unknown[] }> = [];
    public FullEntitySaveCalls = 0;
    public BeforeFirstUpdate?: () => void;
    private readonly platform: DatabasePlatform;
    private readonly processRunEntity: EntityInfo;

    constructor(
        public readonly Row: StoredRunRow,
        platform: DatabasePlatform = 'sqlserver',
    ) {
        super();
        this.platform = platform;
        this.processRunEntity = new EntityInfo({
            ID: 'ENT-PR',
            Name: 'MJ: Process Runs',
            SchemaName: '__mj',
            BaseTable: 'ProcessRun',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
                { Name: 'Status', Type: 'nvarchar' },
                { Name: 'CancellationRequested', Type: 'bit' },
                { Name: 'ProcessedItems', Type: 'int' },
                { Name: 'EndTime', Type: 'datetimeoffset' },
                { Name: 'ResultSummary', Type: 'nvarchar' },
            ],
        });
    }

    public override get PlatformKey(): DatabasePlatform {
        return this.platform;
    }

    public override get MJCoreSchemaName(): string {
        return '__mj';
    }

    public override QuoteIdentifier(name: string): string {
        return this.platform === 'postgresql' ? `"${name}"` : `[${name}]`;
    }

    public override QuoteSchemaAndView(schema: string, name: string): string {
        return this.platform === 'postgresql' ? `"${schema}"."${name}"` : `[${schema}].[${name}]`;
    }

    public override BuildParameterPlaceholder(index: number): string {
        return this.platform === 'postgresql' ? `$${index + 1}` : `@p${index}`;
    }

    public override EntityByName(name: string): EntityInfo | undefined {
        return name === 'MJ: Process Runs' ? this.processRunEntity : undefined;
    }

    public override async GetEntityObject<T extends BaseEntity>(entityName: string): Promise<T> {
        if (entityName !== 'MJ: Process Runs') {
            throw new Error(`Unexpected entity '${entityName}'`);
        }
        const provider = this;
        const entity = {
            ID: '',
            Status: 'Pending' as MJProcessRunEntity['Status'],
            CancellationRequested: false,
            ProcessedItems: 0,
            EndTime: null as Date | null,
            ResultSummary: null as string | null,
            LatestResult: { CompleteMessage: '' },
            Load: vi.fn(async (id: string) => {
                if (id !== provider.Row.ID) {
                    return false;
                }
                entity.ID = provider.Row.ID;
                entity.Status = provider.Row.Status;
                entity.CancellationRequested = provider.Row.CancellationRequested;
                entity.ProcessedItems = provider.Row.ProcessedItems;
                entity.EndTime = provider.Row.EndTime;
                entity.ResultSummary = provider.Row.ResultSummary;
                if (provider.BeforeFirstUpdate) {
                    const hook = provider.BeforeFirstUpdate;
                    provider.BeforeFirstUpdate = undefined;
                    hook();
                }
                return true;
            }),
            Save: vi.fn(async () => {
                provider.FullEntitySaveCalls++;
                // BaseEntity.Save() persists every loaded field of the in-memory entity
                provider.Row.Status = entity.Status;
                provider.Row.CancellationRequested = entity.CancellationRequested;
                provider.Row.ProcessedItems = entity.ProcessedItems;
                provider.Row.EndTime = entity.EndTime;
                provider.Row.ResultSummary = entity.ResultSummary;
                return true;
            }),
        };
        return entity as unknown as T;
    }

    public override async ExecuteSQL<T>(query: string, parameters: unknown[] = []): Promise<Array<T>> {
        this.SqlCalls.push({ sql: query, params: parameters });
        const normalized = query.trim();
        if (/^UPDATE\b/i.test(normalized)) {
            const targetId = parameters[0];
            const allowedStatuses = parameters.slice(1) as string[];
            const setsTrue = /SET\s+[\["]?CancellationRequested[\]"]?\s*=\s*(1|TRUE)\b/i.test(normalized);
            const setsFalse = /SET\s+[\["]?CancellationRequested[\]"]?\s*=\s*(0|FALSE)\b/i.test(normalized);
            if (targetId === this.Row.ID && allowedStatuses.includes(this.Row.Status)) {
                if (setsTrue) {
                    this.Row.CancellationRequested = true;
                } else if (setsFalse) {
                    this.Row.CancellationRequested = false;
                }
            }
            return [];
        }
        throw new Error(`Unexpected SQL: ${query}`);
    }
}

function makeContext(provider: IMetadataProvider): RemoteOpServerContext {
    return {
        provider,
        user: { ID: 'user-1' } as UserInfo,
        emitProgress: (_p: RemoteOpProgress) => undefined,
    };
}

describe('RecordProcessControlOperations — concurrent completion safety', () => {
    it.each<DatabasePlatform>(['sqlserver', 'postgresql'])(
        'PauseRun/CancelRun never reverts a concurrently completed Process Run back to Running (%s)',
        async (platform) => {
            const endTime = new Date('2026-12-22T06:00:00Z');
            const row: StoredRunRow = {
                ID: 'run-1',
                Status: 'Running',
                CancellationRequested: false,
                ProcessedItems: 1,
                EndTime: null,
                ResultSummary: null,
            };
            const provider = new ProcessRunDbProvider(row, platform);
            // Reproduce TLA+ trace S6->S7->S8: CompleteRun commits Status='Completed' right after op loads the row
            provider.BeforeFirstUpdate = () => {
                row.Status = 'Completed';
                row.EndTime = endTime;
                row.ProcessedItems = 2;
                row.ResultSummary = '{"Attempted":2}';
            };

            const pauseOut = await new RecordProcessPauseRunServerOperation().ExecuteServer(
                { processRunID: 'run-1' },
                makeContext(provider),
            );

            expect(row.Status).toBe('Completed');
            expect(row.EndTime).toBe(endTime);
            expect(row.ProcessedItems).toBe(2);
            expect(row.ResultSummary).toBe('{"Attempted":2}');
            expect(row.CancellationRequested).toBe(false);
            expect(pauseOut.Output?.status).toBe('Completed');
            expect(provider.FullEntitySaveCalls).toBe(0);
            expect(provider.SqlCalls).toHaveLength(1);
        },
    );

    it('CancelRun also does not revert a concurrently failed run', async () => {
        const endTime = new Date('2026-12-22T06:05:00Z');
        const row: StoredRunRow = {
            ID: 'run-2',
            Status: 'Running',
            CancellationRequested: false,
            ProcessedItems: 1,
            EndTime: null,
            ResultSummary: null,
        };
        const provider = new ProcessRunDbProvider(row, 'sqlserver');
        provider.BeforeFirstUpdate = () => {
            row.Status = 'Failed';
            row.EndTime = endTime;
            row.ProcessedItems = 1;
        };

        const cancelOut = await new RecordProcessCancelRunServerOperation().ExecuteServer(
            { processRunID: 'run-2' },
            makeContext(provider),
        );

        expect(row.Status).toBe('Failed');
        expect(row.EndTime).toBe(endTime);
        expect(row.CancellationRequested).toBe(false);
        expect(cancelOut.Output?.status).toBe('Failed');
        expect(provider.FullEntitySaveCalls).toBe(0);
    });

    it('updates only CancellationRequested via conditional SQL on an active run, and clears it on ResumeRun for a paused run', async () => {
        const row: StoredRunRow = {
            ID: 'run-3',
            Status: 'Running',
            CancellationRequested: false,
            ProcessedItems: 5,
            EndTime: null,
            ResultSummary: null,
        };
        const provider = new ProcessRunDbProvider(row, 'postgresql');

        const pauseOut = await new RecordProcessPauseRunServerOperation().ExecuteServer(
            { processRunID: 'run-3' },
            makeContext(provider),
        );
        expect(pauseOut.Output?.status).toBe('Running');
        expect(row.CancellationRequested).toBe(true);
        expect(row.ProcessedItems).toBe(5);
        expect(provider.FullEntitySaveCalls).toBe(0);
        expect(provider.SqlCalls[0].sql).toContain('"__mj"."ProcessRun"');
        expect(provider.SqlCalls[0].sql).toContain('SET "CancellationRequested" = true');

        // Worker finishes pausing the run
        row.Status = 'Paused';
        const resumeOut = await new RecordProcessResumeRunServerOperation().ExecuteServer(
            { processRunID: 'run-3' },
            makeContext(provider),
        );
        expect(resumeOut.Output?.status).toBe('Paused');
        expect(row.CancellationRequested).toBe(false);
        expect(provider.FullEntitySaveCalls).toBe(0);
        expect(provider.SqlCalls[1].sql).toContain('SET "CancellationRequested" = false');
    });

    it('skips saving when the run is already in a terminal status (both SQL and non-SQL providers)', async () => {
        for (const terminalStatus of ['Completed', 'Failed', 'Cancelled'] as const) {
            const row: StoredRunRow = {
                ID: 'run-term',
                Status: terminalStatus,
                CancellationRequested: false,
                ProcessedItems: 3,
                EndTime: new Date('2026-12-22T06:00:00Z'),
                ResultSummary: null,
            };
            const dbProvider = new ProcessRunDbProvider(row, 'sqlserver');
            const out = await new RecordProcessPauseRunServerOperation().ExecuteServer(
                { processRunID: 'run-term' },
                makeContext(dbProvider),
            );
            expect(out.Output?.status).toBe(terminalStatus);
            expect(dbProvider.SqlCalls).toHaveLength(0);
            expect(dbProvider.FullEntitySaveCalls).toBe(0);

            const saveSpy = vi.fn(async () => true);
            const nonSqlProvider = {
                GetEntityObject: vi.fn(async () => ({
                    ID: 'run-term',
                    Status: terminalStatus,
                    CancellationRequested: false,
                    Load: vi.fn(async () => true),
                    Save: saveSpy,
                })),
            } as unknown as IMetadataProvider;

            const nonSqlOut = await new RecordProcessResumeRunServerOperation().ExecuteServer(
                { processRunID: 'run-term' },
                makeContext(nonSqlProvider),
            );
            expect(nonSqlOut.Output?.status).toBe(terminalStatus);
            expect(saveSpy).not.toHaveBeenCalled();
        }
    });
});
