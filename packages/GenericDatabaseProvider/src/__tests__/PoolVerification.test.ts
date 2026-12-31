import { describe, expect, it } from 'vitest';
import { GenericDatabaseProvider } from '../GenericDatabaseProvider.js';

class TestPoolProvider extends GenericDatabaseProvider {
    public ExposeBindVerificationPool(pool: object): void {
        this.BindVerificationPool(pool);
    }
    public get PlatformKey() { return 'sqlserver' as const; }
    public get Dialect() { return {} as never; }
    protected async ExecuteSQL<T>(): Promise<T[]> { return []; }
}

describe('GenericDatabaseProvider pool verification binding', () => {
    it('binds verification evidence to the physical pool identity and rejects reuse across different pools', () => {
        const poolA = { name: 'poolA' };
        const poolB = { name: 'poolB' };
        const source = Reflect.construct(TestPoolProvider, []) as TestPoolProvider;
        const target = Reflect.construct(TestPoolProvider, []) as TestPoolProvider;

        source.ExposeBindVerificationPool(poolA);
        target.ExposeBindVerificationPool(poolB);

        expect(source.UsesVerificationPool(poolA)).toBe(true);
        expect(source.UsesVerificationPool(poolB)).toBe(false);
        expect(target.ReusePoolVerificationFrom(source)).toBe(false);
    });
});
