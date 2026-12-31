import { describe, it, expect, vi, afterEach } from 'vitest';
import { IsClientSafeRefusal, MarkClientSafeRefusal, type UserInfo } from '@memberjunction/core';
import { GetInternalQueryFailureMessage, ReadLimits, ReadLimitError } from '../ReadLimits.js';
import { RenderPipeline } from '../renderPipeline.js';
import { QueryEngine, type MJQueryEntityExtended } from '@memberjunction/core-entities';
import { QueryCompositionEngine } from '../queryCompositionEngine.js';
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

    it('strips diagnostics, SQL, and parameters from serialized failure objects while keeping internal server detail', () => {
        const error = new Error('Invalid column name Foo; SELECT private_message FROM internal_table');
        const failed = ReadLimits.QueryFailure({ SQL: error.message }, error);
        expect(failed.Success).toBe(false);
        expect(failed.RenderedSQL).toBeUndefined();
        expect(JSON.stringify(failed)).not.toContain('private_message');
        expect(GetInternalQueryFailureMessage(failed)).toBe(error.message);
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

describe('QueryCompositionEngine client-safe refusals', () => {
    afterEach(() => vi.restoreAllMocks());

    const engine = new QueryCompositionEngine();
    const user = { ID: 'user-1', Name: 'Caller', IsActive: true } as UserInfo;

    function makeQuery(overrides: {
        ID: string;
        Name: string;
        SQL: string;
        Reusable?: boolean;
        UserCanRun?: () => { canRun: boolean; deniedEntities: string[] };
    }): MJQueryEntityExtended {
        return {
            ID: overrides.ID,
            Name: overrides.Name,
            SQL: overrides.SQL,
            CategoryPath: '/Analytics/',
            Reusable: overrides.Reusable ?? true,
            Status: 'Approved',
            IsApproved: true,
            UsesTemplate: false,
            Parameters: [],
            UserCanRun: overrides.UserCanRun ?? (() => ({ canRun: true, deniedEntities: [] })),
            GetPlatformSQL: () => overrides.SQL,
        } as unknown as MJQueryEntityExtended;
    }

    it('marks missing dependency, non-reusable, circular dependency, and permission-denied throws client-safe', () => {
        const notReusable = makeQuery({ ID: 'q-nr', Name: 'PrivateSub', SQL: 'SELECT 1 AS X', Reusable: false });
        const cycleA = makeQuery({ ID: 'q-a', Name: 'CycleA', SQL: 'SELECT * FROM {{query:"Analytics/CycleB"}}' });
        const cycleB = makeQuery({ ID: 'q-b', Name: 'CycleB', SQL: 'SELECT * FROM {{query:"Analytics/CycleA"}}' });
        const denied = makeQuery({
            ID: 'q-denied',
            Name: 'DeniedSub',
            SQL: 'SELECT 1 AS X',
            UserCanRun: () => ({ canRun: false, deniedEntities: ['SecretEntity'] }),
        });
        vi.spyOn(QueryEngine, 'Instance', 'get').mockReturnValue({
            Queries: [notReusable, cycleA, cycleB, denied],
        } as unknown as QueryEngine);

        const cases: Array<[string, string, RegExp]> = [
            ['missing dependency', 'SELECT * FROM {{query:"Analytics/DoesNotExist"}}', /Referenced query not found/],
            ['not marked as Reusable', 'SELECT * FROM {{query:"Analytics/PrivateSub"}}', /not marked as Reusable/],
            ['circular dependency', 'SELECT * FROM {{query:"Analytics/CycleA"}}', /Circular query dependency detected/],
            ['permission denied', 'SELECT * FROM {{query:"Analytics/DeniedSub"}}', /Referenced query not found/],
        ];

        const messages = new Map<string, string>();
        for (const [label, sql, pattern] of cases) {
            let caught: unknown;
            try {
                engine.ResolveComposition(sql, 'sqlserver', user);
            } catch (err) {
                caught = err;
            }
            expect(caught).toBeInstanceOf(Error);
            expect(IsClientSafeRefusal(caught)).toBe(true);
            const failure = ReadLimits.QueryFailure({}, caught as Error);
            expect(failure.Success).toBe(false);
            expect(failure.ErrorMessage).toMatch(pattern);
            messages.set(label, failure.ErrorMessage ?? '');
        }

        const missingMsg = messages.get('missing dependency')!.replace('Analytics/DoesNotExist', '<PATH>');
        const deniedMsg = messages.get('permission denied')!.replace('Analytics/DeniedSub', '<PATH>');
        expect(deniedMsg).toBe(missingMsg);
        expect(messages.get('permission denied')).not.toContain('Denied entities');
        expect(messages.get('permission denied')).not.toContain('SecretEntity');
    });
});
