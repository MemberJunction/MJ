import { describe, it, expect, beforeEach } from 'vitest';
import { GetGlobalObjectStore } from '@memberjunction/global';
import { LocalCacheManager, type SaveSQLResult, type DeleteSQLResult } from '@memberjunction/core';
import { GenericDatabaseProvider } from '../GenericDatabaseProvider';

class SavepointControlProvider extends GenericDatabaseProvider {
    private physicalOpen = false;
    public OnCreateSavepoint: (() => Promise<void>) | null = null;

    protected get UUIDFunctionPattern(): RegExp { return /^$/; }
    protected get DBDefaultFunctionPattern(): RegExp { return /^$/; }
    public QuoteIdentifier(name: string): string { return `"${name}"`; }
    public QuoteSchemaAndView(schema: string, obj: string): string { return `"${schema}"."${obj}"`; }
    protected BuildChildDiscoverySQL(): string { return ''; }
    protected BuildHardLinkDependencySQL(): string { return ''; }
    protected BuildSoftLinkDependencySQL(): string { return ''; }
    protected async GenerateSaveSQL(): Promise<SaveSQLResult> { return { fullSQL: '' }; }
    protected GenerateDeleteSQL(): DeleteSQLResult { return { fullSQL: '' }; }
    protected BuildRecordChangeSQL(): { sql: string; parameters?: unknown[] } | null { return null; }
    protected BuildSiblingRecordChangeSQL(): string { return ''; }
    protected BuildPaginationSQL(maxRows: number, startRow: number): string { return `LIMIT ${maxRows} OFFSET ${startRow}`; }

    protected override get HasPhysicalTransaction(): boolean { return this.physicalOpen; }
    protected override async BeginPhysicalTransaction(): Promise<void> { this.physicalOpen = true; }
    protected override async CommitPhysicalTransaction(): Promise<void> { this.physicalOpen = false; }
    protected override async RollbackPhysicalTransaction(): Promise<void> { this.physicalOpen = false; }

    public override async ExecuteSQL(sql: string): Promise<Array<Record<string, unknown>>> {
        if (sql.includes('SAVE') && this.OnCreateSavepoint) {
            await this.OnCreateSavepoint();
        }
        return [];
    }
}

describe('failed nested createSavepoint post-commit task promotion', () => {
    beforeEach(() => {
        delete GetGlobalObjectStore()['___SINGLETON__LocalCacheManager'];
        void LocalCacheManager.Instance;
    });

    it('promotes post-commit tasks registered while a failing nested savepoint is awaiting so a later savepoint rollback does not drop them', async () => {
        const provider = new SavepointControlProvider();
        const ran: string[] = [];

        await provider.BeginTransaction();
        expect(provider.CurrentTransactionDepth).toBe(1);

        let onSavepointEntered: (() => void) | null = null;
        let rejectSavepoint: ((err: Error) => void) | null = null;
        const savepointEntered = new Promise<void>(resolve => { onSavepointEntered = resolve; });
        const savepointGate = new Promise<void>((_resolve, reject) => { rejectSavepoint = reject; });

        provider.OnCreateSavepoint = async () => {
            onSavepointEntered?.();
            await savepointGate;
        };

        const failedNestedBegin = provider.BeginTransaction();
        await savepointEntered;

        // While createSavepoint is awaiting, depth is tentatively 2; register parent-scope post-commit tasks.
        provider.RunAfterCommit(async () => { ran.push('untokened'); }, 'untokened');
        provider.ScheduleAfterCommit('k1', async () => { ran.push('coalesced'); }, 'coalesced');
        const token = provider.CapturePostCommitToken();
        provider.RunAfterCommit(async () => { ran.push('tokened'); }, 'tokened', token);

        rejectSavepoint?.(new Error('transient savepoint error'));
        await expect(failedNestedBegin).rejects.toThrow('transient savepoint error');

        expect(provider.CurrentTransactionDepth).toBe(1);
        expect(provider.PendingPostCommitTaskCount).toBe(3);

        // A later unrelated savepoint opens at depth 2 and rolls back; parent tasks must survive.
        provider.OnCreateSavepoint = null;
        await provider.BeginTransaction();
        expect(provider.CurrentTransactionDepth).toBe(2);
        await provider.RollbackTransaction();

        expect(provider.CurrentTransactionDepth).toBe(1);
        expect(provider.PendingPostCommitTaskCount).toBe(3);

        await provider.CommitTransaction();
        expect(ran).toEqual(['untokened', 'coalesced', 'tokened']);
    });

    it('still discards promoted tasks when the enclosing outer transaction rolls back', async () => {
        const provider = new SavepointControlProvider();
        const ran: string[] = [];

        await provider.BeginTransaction();

        let onSavepointEntered: (() => void) | null = null;
        let rejectSavepoint: ((err: Error) => void) | null = null;
        const savepointEntered = new Promise<void>(resolve => { onSavepointEntered = resolve; });
        const savepointGate = new Promise<void>((_resolve, reject) => { rejectSavepoint = reject; });

        provider.OnCreateSavepoint = async () => {
            onSavepointEntered?.();
            await savepointGate;
        };

        const failedNestedBegin = provider.BeginTransaction();
        await savepointEntered;
        provider.RunAfterCommit(async () => { ran.push('should-drop'); }, 'should-drop');

        rejectSavepoint?.(new Error('transient savepoint error'));
        await expect(failedNestedBegin).rejects.toThrow('transient savepoint error');

        await provider.RollbackTransaction();
        expect(provider.PendingPostCommitTaskCount).toBe(0);
        expect(ran).toEqual([]);
    });
});
