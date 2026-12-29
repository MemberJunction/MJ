/**
 * Shared mock of the `mssql` module for SQLServerDataProvider behavioral tests.
 *
 * The suites in this package drive the REAL provider classes (SQLServerDataProvider,
 * SQLServerTransactionGroup) and mock only the mssql pool/transaction/request boundary —
 * the exact seam a live database would sit behind. Every SQL statement the provider
 * emits is captured in {@link mssqlState} so tests can assert on the precise SQL text,
 * bound parameters, and the begin/query/commit/rollback ordering.
 *
 * Usage in a test file (the factory + static import resolve to the SAME module instance,
 * so the recorder state is shared):
 *
 * ```ts
 * vi.mock('mssql', async () => (await import('./helpers/mock-mssql')).createMockMssqlModule());
 * ```
 *
 * The driver's data types (`TYPES`, `NVarChar`, `MAX`, …) are the real ones, so a test sees the
 * exact type each save parameter is bound with.
 *
 * ```ts
 * import { mssqlState, MockConnectionPool } from './helpers/mock-mssql';
 * ```
 */

import { vi } from 'vitest';

export interface RecordedInput {
  name: string;
  value: unknown;
  /** The driver type when the input was bound as `input(name, type, value)`. */
  type?: unknown;
}

export interface RecordedQuery {
  sql: string;
  inputs: RecordedInput[];
  /** true when the request was created on a Transaction, false when on the pool */
  viaTransaction: boolean;
}

export type ConnectionEvent =
  | { kind: 'begin' }
  | { kind: 'commit' }
  | { kind: 'rollback' }
  | { kind: 'query'; sql: string };

/** One queued response for the next `request.query()` call (FIFO). */
export interface QueuedResult {
  rows?: Record<string, unknown>[];
  /** For multi-result-set responses; overrides `rows` when provided. */
  recordsets?: Record<string, unknown>[][];
  error?: Error;
}

export interface MockQueryResult {
  recordset: Record<string, unknown>[];
  recordsets: Record<string, unknown>[][];
  rowsAffected: number[];
  output: Record<string, unknown>;
}

class MssqlMockState {
  public Queries: RecordedQuery[] = [];
  public Events: ConnectionEvent[] = [];
  public QueuedResults: QueuedResult[] = [];
  /** Rows returned when nothing is queued. */
  public DefaultRows: Record<string, unknown>[] = [];

  public Reset(): void {
    this.Queries = [];
    this.Events = [];
    this.QueuedResults = [];
    this.DefaultRows = [];
  }

  public QueueResult(result: QueuedResult): void {
    this.QueuedResults.push(result);
  }

  /** Kinds only — convenient for asserting begin/query/commit/rollback ordering. */
  public EventKinds(): string[] {
    return this.Events.map((e) => e.kind);
  }

  public NextResult(): MockQueryResult {
    const queued = this.QueuedResults.shift();
    if (queued?.error) {
      throw queued.error;
    }
    const recordsets = queued?.recordsets ?? [queued?.rows ?? this.DefaultRows];
    return {
      recordset: recordsets[0] ?? [],
      recordsets,
      rowsAffected: recordsets.map((r) => r.length),
      output: {},
    };
  }
}

export const mssqlState = new MssqlMockState();

/* eslint-disable @typescript-eslint/naming-convention -- these classes mimic the mssql API surface (lowercase methods) */

export class MockConnectionPool {
  public connected = true;
  public readonly config?: unknown;

  constructor(config?: unknown) {
    this.config = config;
  }

  public async connect(): Promise<this> {
    this.connected = true;
    return this;
  }

  public async close(): Promise<void> {
    this.connected = false;
  }
}

export class MockTransaction {
  public readonly parent: MockConnectionPool;
  public begun = false;
  public aborted = false;
  /** The request the driver is running on this transaction; it refuses commit and rollback meanwhile. */
  public _activeRequest?: unknown;
  public readonly savepoints = new Set<string>();

  constructor(parent: MockConnectionPool) {
    this.parent = parent;
  }

  public async begin(): Promise<void> {
    if (this.aborted) {
      throw Object.assign(new Error('Transaction has been aborted.'), { code: 'EABORT' });
    }
    await Promise.resolve();
    this.begun = true;
    mssqlState.Events.push({ kind: 'begin' });
  }

  public async commit(): Promise<void> {
    if (this.aborted) {
      throw Object.assign(new Error('Transaction has been aborted.'), { code: 'EABORT' });
    }
    if (!this.begun) {
      throw Object.assign(new Error('Transaction has not begun. Call begin() first.'), { code: 'ENOTBEGUN' });
    }
    this.assertNoActiveRequest('commit');
    mssqlState.Events.push({ kind: 'commit' });
    this.begun = false;
  }

  public async rollback(): Promise<void> {
    if (this.aborted) {
      throw Object.assign(new Error('Transaction has been aborted.'), { code: 'EABORT' });
    }
    if (!this.begun) {
      throw Object.assign(new Error('Transaction has not begun. Call begin() first.'), { code: 'ENOTBEGUN' });
    }
    this.assertNoActiveRequest('rollback');
    mssqlState.Events.push({ kind: 'rollback' });
    this.begun = false;
    this.savepoints.clear();
  }

  private assertNoActiveRequest(action: string): void {
    if (this._activeRequest) {
      throw Object.assign(new Error(`Can't ${action} transaction. There is a request in progress.`), { code: 'EREQINPROG' });
    }
  }

  /** Server-side abort (trigger THROW, deadlock, XACT_ABORT). Next statement is ENOTBEGUN; commit/rollback are EABORT. */
  public abortServerSide(): void {
    this.aborted = true;
    this.begun = false;
    this.savepoints.clear();
  }
}

export class MockRequest {
  public readonly parent?: unknown;
  private readonly boundInputs: RecordedInput[] = [];

  constructor(parent?: unknown) {
    this.parent = parent;
  }

  public input(name: string, typeOrValue: unknown, value?: unknown): this {
    this.boundInputs.push(arguments.length >= 3 ? { name, type: typeOrValue, value } : { name, value: typeOrValue });
    return this;
  }

  /** Stops the request; the driver releases the transaction a moment later. */
  public cancel(): boolean {
    const tx = this.parent;
    if (tx instanceof MockTransaction) {
      setTimeout(() => { tx._activeRequest = null; }, 0);
    }
    return true;
  }

  public async query(sqlText: string): Promise<MockQueryResult> {
    const tx = this.parent instanceof MockTransaction ? this.parent : null;
    if (tx) {
      if (tx.aborted || !tx.begun) {
        throw Object.assign(new Error('Transaction has not begun. Call begin() first.'), { code: 'ENOTBEGUN' });
      }
      const save = /^\s*SAVE TRANSACTION (\S+)/i.exec(sqlText);
      if (save) {
        tx.savepoints.add(save[1]);
      }
      const rb = /^\s*ROLLBACK TRANSACTION (\S+)/i.exec(sqlText);
      if (rb && !tx.savepoints.has(rb[1])) {
        throw Object.assign(
          new Error(`Cannot roll back SAVE TRANSACTION ${rb[1]}. No savepoint of that name exists. (Msg 6401)`),
          { code: 'EREQUEST' },
        );
      }
    }
    mssqlState.Events.push({ kind: 'query', sql: sqlText });
    mssqlState.Queries.push({
      sql: sqlText,
      inputs: [...this.boundInputs],
      viaTransaction: this.parent instanceof MockTransaction,
    });
    return mssqlState.NextResult();
  }
}

/* eslint-enable @typescript-eslint/naming-convention */

/**
 * Builds the module shape returned by the `vi.mock('mssql', ...)` factory. Both the
 * default export and named exports point at the mock classes so `import sql from 'mssql'`
 * and `import * as sql from 'mssql'` consumers see the same constructors (keeping
 * `instanceof` checks inside the provider working).
 */
export async function createMockMssqlModule(): Promise<Record<string, unknown>> {
  const actual = await vi.importActual<{ default: Record<string, unknown> }>('mssql');
  const types = actual.default.TYPES as Record<string, unknown>;
  const mod = {
    ...types,
    TYPES: types,
    MAX: actual.default.MAX,
    ConnectionPool: MockConnectionPool,
    Transaction: MockTransaction,
    Request: MockRequest,
  };
  return { ...mod, default: mod };
}
