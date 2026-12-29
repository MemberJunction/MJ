import { AsyncLocalStorage } from 'node:async_hooks';
import { TypedQueryParameter, type GenericDatabaseProvider } from '@memberjunction/generic-database-provider';
import { Assert } from '@memberjunction/testing-integration';

type SqlExecutor = Pick<GenericDatabaseProvider, 'ExecuteSQL'>;

/**
 * Inspect the SQL Server provider's inputs during a synthetic-row evaluation or real Save. The synthetic row already
 * cast Message to nvarchar(max) before the fix. It is the *input declaration* that must stay
 * constant across lengths for plan reuse. Keep only counts, never statement text or values.
 */
export async function ObserveMessageBindings(
    provider: SqlExecutor,
    message: string,
    run: () => Promise<void>,
): Promise<MessageBindings> {
    const scope = new AsyncLocalStorage<boolean>();
    const original = Object.getOwnPropertyDescriptor(provider, 'ExecuteSQL');
    const execute = provider.ExecuteSQL.bind(provider);
    let observed = 0;
    let stable = 0;
    provider.ExecuteSQL = <T>(...args: Parameters<SqlExecutor['ExecuteSQL']>): Promise<T[]> => {
        const [query, parameters] = args;
        if (scope.getStore() && /\bAS\s+newrow\b/i.test(query) && /\bAS\s+\[Message\]/i.test(query)) {
            observed++;
            const name = /CAST\(\s*@(\w+)\s+AS\s+nvarchar\(max\)\s*\)\s+AS\s+\[Message\]/i.exec(query)?.[1];
            if (parameters?.some(p => p instanceof TypedQueryParameter && p.Name === name &&
                p.Value === message && p.SQLType.toUpperCase() === 'NVARCHAR(MAX)')) {
                stable++;
            }
        }
        return execute<T>(...args);
    };
    try {
        await scope.run(true, run);
        return { Observed: observed, Stable: stable };
    } finally {
        scope.disable();
        if (original) {
            Object.defineProperty(provider, 'ExecuteSQL', original);
        } else {
            Reflect.deleteProperty(provider, 'ExecuteSQL');
        }
    }
}

export interface MessageBindings {
    Observed: number;
    Stable: number;
}

export function AssertMessageBindings(bindings: MessageBindings): void {
    Assert(bindings.Observed > 0, 'CRH13: no SQL Server synthetic Message input observed');
    Assert(bindings.Stable === bindings.Observed,
        `CRH13: only ${bindings.Stable}/${bindings.Observed} Message inputs explicitly bound as nvarchar(max)`);
}
