import { describe, expect, it } from 'vitest';
import { NamedQueryParameter, TypedQueryParameter, type GenericDatabaseProvider } from '@memberjunction/generic-database-provider';
import { AssertMessageBindings, ObserveMessageBindings } from '../checks/conversation-message-bindings.helpers';

const projection = 'SELECT 1 AS pass FROM (SELECT CAST(@p9 AS NVARCHAR(MAX)) AS [Message]) AS newrow';
const message = '好';
const typed = new TypedQueryParameter('p9', 'nvarchar(max)', message);
const inferred = new NamedQueryParameter('p9', message);

class TestExecutor implements Pick<GenericDatabaseProvider, 'ExecuteSQL'> {
    public Calls = 0;

    public async ExecuteSQL<T>(..._args: Parameters<GenericDatabaseProvider['ExecuteSQL']>): Promise<T[]> {
        this.Calls++;
        return [];
    }
}

describe('IT216 Message create permission input declaration', () => {
    it('forwards queries and restores inherited execution after all matching checks pass', async () => {
        const provider = new TestExecutor();
        const bindings = await ObserveMessageBindings(provider, message, async () => {
            await provider.ExecuteSQL('SELECT @p9 AS [Message]', [inferred]);
            await provider.ExecuteSQL(projection, [typed]);
            await provider.ExecuteSQL(projection, [typed]);
        });
        AssertMessageBindings(bindings);
        expect(provider.Calls).toBe(3);
        expect(provider.ExecuteSQL).toBe(TestExecutor.prototype.ExecuteSQL);
    });

    it('rejects an inferred input despite a MAX cast, a typed sibling, and another valid check', async () => {
        const provider = new TestExecutor();
        await expect(ObserveMessageBindings(provider, message, async () => {
            await provider.ExecuteSQL(projection, [typed]);
            await provider.ExecuteSQL(projection, [new TypedQueryParameter('p8', 'nvarchar(max)', message), inferred]);
        }).then(AssertMessageBindings)).rejects.toThrow('only 1/2 Message inputs explicitly bound as nvarchar(max)');
        expect(provider.ExecuteSQL).toBe(TestExecutor.prototype.ExecuteSQL);
    });

    it('fails closed when only concurrent work executes the permission check', async () => {
        const provider = new TestExecutor();
        const check = ObserveMessageBindings(provider, message, async () => { await Promise.resolve(); });
        await provider.ExecuteSQL(projection, [typed]);
        await expect(check.then(AssertMessageBindings)).rejects.toThrow('no SQL Server synthetic Message input observed');
    });

    it('restores a preexisting instance observer and preserves a save exception', async () => {
        const provider = new TestExecutor();
        const existing = provider.ExecuteSQL.bind(provider);
        provider.ExecuteSQL = existing;
        await expect(ObserveMessageBindings(provider, message, async () => {
            throw new Error('save failed');
        })).rejects.toThrow('save failed');
        expect(provider.ExecuteSQL).toBe(existing);
    });
});
