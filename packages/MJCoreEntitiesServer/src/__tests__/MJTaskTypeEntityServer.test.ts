/**
 * Unit tests for `MJTaskTypeEntityServer`: the task graph's workflow type row is renamed or deleted, and another row
 * renamed to its name, only by the system user. The generated base is mocked to a settable stub whose `Save()` runs `Validate()` except for a
 * `ReplayOnly` save, as `BaseEntity.Save()` does.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return { ...actual, RegisterClass: () => (target: unknown) => target };
});

type Field = { Dirty: boolean; OldValue: unknown; Value: unknown };

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core-entities')>();
    class StubTaskTypeEntity {
        public IsSaved = true;
        public ContextCurrentUser: unknown = { ID: 'user-1' };
        public TransactionGroup: unknown = null;
        public Fields = new Map<string, Field>();
        public Results: { Message: string }[] = [];
        public Written = false;
        public Deleted = false;
        public get Name() { return this.Fields.get('Name')?.Value; }
        public GetFieldByName(name: string): Field | null {
            return this.Fields.get(name) ?? null;
        }
        public Validate(): { Success: boolean; Errors: unknown[] } {
            return { Success: true, Errors: [] };
        }
        public RegisterResultHistoryEntry(result: { Message: string }): void {
            this.Results.push(result);
        }
        public async Save(options?: { ReplayOnly?: boolean }): Promise<boolean> {
            if (!options?.ReplayOnly && !this.Validate().Success) return false;
            this.Written = true;
            return true;
        }
        public async Delete(): Promise<boolean> {
            this.Deleted = true;
            return true;
        }
    }
    return { ...actual, MJTaskTypeEntity: StubTaskTypeEntity };
});

import { WellKnownUserSource } from '@memberjunction/core';
import { MJTaskTypeEntityServer } from '../custom/MJTaskTypeEntityServer.server';

type Stub = { IsSaved: boolean; Fields: Map<string, Field>; Written: boolean; Deleted: boolean; TransactionGroup: unknown };

function taskType(storedName: string, newName?: string, saved = true): MJTaskTypeEntityServer & Stub {
    const row = new MJTaskTypeEntityServer() as MJTaskTypeEntityServer & Stub;
    row.IsSaved = saved;
    const changed = newName !== undefined;
    row.Fields.set('Name', { Dirty: changed, OldValue: saved ? storedName : null, Value: changed ? newName : storedName });
    return row;
}

let systemCaller = false;

beforeEach(() => {
    systemCaller = false;
    vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(() => systemCaller);
});

describe('MJTaskTypeEntityServer', () => {
    it('refuses renaming the workflow type', async () => {
        const row = taskType('AI Workflow', 'Something else');
        expect(await row.Save()).toBe(false);
        expect(row.Written).toBe(false);
    });

    it('refuses a rename that differs only in case or spacing', async () => {
        expect(await taskType('AI Workflow', 'ai workflow ').Save()).toBe(false);
        expect(await taskType(' ai WORKFLOW', 'AI Workflow').Save()).toBe(false);
    });

    it('refuses a ReplayOnly rename', async () => {
        const row = taskType('AI Workflow', 'Something else');
        expect(await row.Save({ ReplayOnly: true })).toBe(false);
        expect(row.Written).toBe(false);
    });

    it('refuses a rename set from a transaction variable', async () => {
        const row = taskType('AI Workflow');
        row.TransactionGroup = { Variables: [{ EntityObject: row, Type: 'Use', FieldName: 'Name', Name: 'n' }] };
        expect(row.Validate().Success).toBe(false);
    });

    it('refuses renaming another saved type to the workflow type name, in any case or spacing', async () => {
        for (const name of ['AI Workflow', 'ai workflow', '  AI WORKFLOW ']) {
            const row = taskType('Personal', name);
            expect(await row.Save()).toBe(false);
            expect(row.Written).toBe(false);
        }
    });

    it('refuses renaming another saved type to the workflow type name through a transaction variable', async () => {
        const row = taskType('Personal');
        row.TransactionGroup = { Variables: [{ EntityObject: row, Type: 'Use', FieldName: 'Name', Name: 'n' }] };
        // As the transaction group sets the value at submit, then re-runs the sync check.
        row.Fields.set('Name', { Dirty: true, OldValue: 'Personal', Value: 'AI Workflow' });
        expect(row.Validate().Success).toBe(false);
    });

    it('lets the system user rename another type to the workflow type name', async () => {
        systemCaller = true;
        expect(await taskType('Personal', 'AI Workflow').Save()).toBe(true);
    });

    it('refuses deleting the workflow type', async () => {
        const row = taskType('AI Workflow');
        expect(await row.Delete()).toBe(false);
        expect(row.Deleted).toBe(false);
    });

    it('lets the system user rename or delete it', async () => {
        systemCaller = true;
        expect(await taskType('AI Workflow', 'Renamed').Save()).toBe(true);
        expect(await taskType('AI Workflow').Delete()).toBe(true);
    });

    it('lets anyone create it, and save it without renaming it', async () => {
        expect(await taskType('', 'AI Workflow', false).Save()).toBe(true);
        const row = taskType('AI Workflow');
        row.Fields.set('Description', { Dirty: true, OldValue: null, Value: 'notes' });
        expect(await row.Save()).toBe(true);
    });

    it('leaves other task types alone', async () => {
        expect(await taskType('Personal', 'Personal to-do').Save()).toBe(true);
        expect(await taskType('Personal').Delete()).toBe(true);
    });
});
