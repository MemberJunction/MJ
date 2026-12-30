import { describe, it, expect, vi, afterEach } from 'vitest';
import { IsClientSafeRefusal, MarkClientSafeRefusal } from '@memberjunction/core';
import { ReadLimits, ReadLimitError } from '../ReadLimits.js';
import { RenderPipeline } from '../renderPipeline.js';
import { GenericDatabaseProvider } from '../GenericDatabaseProvider.js';

class TestableProvider extends GenericDatabaseProvider {
    public static CallRenderReadQuery(...args: Parameters<typeof RenderPipeline.Run>) {
        return GenericDatabaseProvider.renderReadQuery(...args);
    }
    protected override get PlatformKey(): 'sqlserver' | 'postgresql' { return 'sqlserver'; }
    public override async ExecuteSQL<T>(): Promise<Array<T>> { return []; }
    public override async BeginTransaction(): Promise<void> {}
    public override async CommitTransaction(): Promise<void> {}
    public override async RollbackTransaction(): Promise<void> {}
    public override async Save(): Promise<Record<string, unknown>> { return {}; }
    public override async Delete(): Promise<boolean> { return true; }
    public override async GetRecordName(): Promise<string> { return ''; }
}

describe('Read failure construction', () => {
    afterEach(() => vi.restoreAllMocks());

    it('strips diagnostics, SQL, and parameters from failure objects', () => {
        const error = new Error('SELECT private_message FROM internal_table');
        const failed = ReadLimits.QueryFailure({ SQL: error.message }, error);
        expect(failed.Success).toBe(false);
        expect(failed.RenderedSQL).toBeUndefined();
        expect(JSON.stringify(failed)).not.toContain('private_message');
        expect(ReadLimits.ViewFailure(error).ErrorMessage).not.toContain('private_message');
    });

    it('retains safe refusals and typed resource failures across result copies', () => {
        const refusal = MarkClientSafeRefusal(new Error('Read access denied.'));
        expect(ReadLimits.QueryFailure({}, refusal).ErrorMessage).toBe(refusal.message);
        const failure = ReadLimits.ViewFailure(new ReadLimitError());
        expect(IsClientSafeRefusal({ ...failure })).toBe(true);
        expect(failure.ErrorMessage).toBe('Resource limit exceeded.');
    });

    it.each([
        ['missing referenced query', 'Referenced query not found: "Analytics/MissingQuery". Verify the query name and category path.'],
        ['missing required parameter', "Parameter validation failed: Required parameter 'StartDate' is missing"],
        ['number parameter validation', "Parameter validation failed: Parameter 'Limit' must be a number"],
        ['date parameter validation', "Parameter validation failed: Parameter 'Since' must be a valid date"],
        ['array parameter validation', "Parameter validation failed: Parameter 'Tags' must be an array"],
        ['unknown parameter', "Unknown parameter: 'Bogus'"],
    ])('marks client-safe query refusal on %s and preserves message through QueryFailure', (_label, message) => {
        vi.spyOn(RenderPipeline, 'Run').mockImplementation(() => {
            throw new Error(message);
        });
        let caught: unknown;
        try {
            TestableProvider.CallRenderReadQuery('SELECT 1', { Platform: 'sqlserver' });
        } catch (err) {
            caught = err;
        }
        expect(caught).toBeInstanceOf(Error);
        expect(IsClientSafeRefusal(caught)).toBe(true);
        const failure = ReadLimits.QueryFailure({}, caught as Error);
        expect(failure.Success).toBe(false);
        expect(failure.ErrorMessage).toBe(message);
    });

    it('extracts and marks boolean filter validation messages without leaking template stack', () => {
        vi.spyOn(RenderPipeline, 'Run').mockImplementation(() => {
            throw new Error('Template render error: Invalid boolean: nope (expected true, false, 1 or 0)\n    at internal/path.js:42');
        });
        let caught: unknown;
        try {
            TestableProvider.CallRenderReadQuery('SELECT 1', { Platform: 'sqlserver' });
        } catch (err) {
            caught = err;
        }
        expect(IsClientSafeRefusal(caught)).toBe(true);
        expect(ReadLimits.QueryFailure({}, caught as Error).ErrorMessage).toBe('Invalid boolean: nope (expected true, false, 1 or 0)');
    });

    it('keeps raw SQL and internal render errors redacted (not marked client-safe)', () => {
        vi.spyOn(RenderPipeline, 'Run').mockImplementation(() => {
            throw new Error('Invalid object name dbo.InternalSecretTable');
        });
        let caught: unknown;
        try {
            TestableProvider.CallRenderReadQuery('SELECT 1', { Platform: 'sqlserver' });
        } catch (err) {
            caught = err;
        }
        expect(IsClientSafeRefusal(caught)).toBe(false);
        const failure = ReadLimits.QueryFailure({}, caught as Error);
        expect(failure.ErrorMessage).toBe('The query failed. Details are in the server log.');
        expect(failure.ErrorMessage).not.toContain('InternalSecretTable');
    });
});
