import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PGConnectionManager } from '../pgConnectionManager.js';
import { PG_DATE_OID } from '../pgTypeParsers.js';

// Mock the pg module
vi.mock('pg', () => {
    const mockClient = {
        query: vi.fn().mockResolvedValue({ rows: [{ '?column?': 1 }] }),
        release: vi.fn(),
    };

    class MockPool {
        static lastConfig: Record<string, unknown> | undefined;
        constructor(config?: Record<string, unknown>) {
            MockPool.lastConfig = config;
        }
        connect = vi.fn().mockResolvedValue(mockClient);
        query = vi.fn().mockResolvedValue({ rows: [] });
        end = vi.fn().mockResolvedValue(undefined);
    }

    return {
        default: {
            Pool: MockPool,
        },
    };
});

import pg from 'pg';

describe('PGConnectionManager', () => {
    let manager: PGConnectionManager;

    beforeEach(() => {
        manager = new PGConnectionManager();
        vi.clearAllMocks();
    });

    describe('initial state', () => {
        it('should not be connected initially', () => {
            expect(manager.IsConnected).toBe(false);
        });

        it('should have null config initially', () => {
            expect(manager.Config).toBeNull();
        });

        it('should throw when accessing Pool before initialization', () => {
            expect(() => manager.Pool).toThrow('not initialized');
        });
    });

    describe('Initialize', () => {
        it('should initialize with valid config', async () => {
            await manager.Initialize({
                Host: 'localhost',
                Port: 5432,
                Database: 'testdb',
                User: 'user',
                Password: 'pass',
            });

            expect(manager.IsConnected).toBe(true);
            expect(manager.Config).not.toBeNull();
        });

        it('passes the statement and idle-in-transaction timeouts to every backend at startup', async () => {
            await manager.Initialize({
                Host: 'localhost',
                Database: 'testdb',
                User: 'user',
                Password: 'pass',
                StatementTimeoutMs: 2000,
                IdleInTransactionSessionTimeoutMs: 5000,
            });

            const lastConfig = (pg.Pool as unknown as { lastConfig?: Record<string, unknown> }).lastConfig;
            expect(lastConfig?.statement_timeout).toBe(2000);
            expect(lastConfig?.idle_in_transaction_session_timeout).toBe(5000);
        });

        it('sets no server-side timeout when none is configured or the value is 0', async () => {
            await manager.Initialize({
                Host: 'localhost',
                Database: 'testdb',
                User: 'user',
                Password: 'pass',
                StatementTimeoutMs: 0,
            });

            const lastConfig = (pg.Pool as unknown as { lastConfig?: Record<string, unknown> }).lastConfig;
            expect(lastConfig).not.toHaveProperty('statement_timeout');
            expect(lastConfig).not.toHaveProperty('idle_in_transaction_session_timeout');
        });

        it('should configure numeric type parsers on the pool', async () => {
            await manager.Initialize({
                Host: 'localhost',
                Database: 'testdb',
                User: 'user',
                Password: 'pass',
            });

            const lastConfig = (pg.Pool as unknown as { lastConfig?: Record<string, unknown> }).lastConfig;
            expect(lastConfig?.types).toBeDefined();
            const types = lastConfig?.types as { getTypeParser: (oid: number, format?: string) => (v: string) => unknown };
            expect(types.getTypeParser(1700, 'text')('0.0091')).toBe(0.0091);
            expect(types.getTypeParser(20, 'text')('16972')).toBe(16972);
        });

        // The `pg` mock in this file has no `types`, so the DATE parser has no pg parser to
        // fall back to. A plain date still parses; anything else is null, not a TypeError.
        it('should configure a DATE parser on the pool that works when pg has no types registry', async () => {
            await manager.Initialize({
                Host: 'localhost',
                Database: 'testdb',
                User: 'user',
                Password: 'pass',
            });

            const lastConfig = (pg.Pool as unknown as { lastConfig?: Record<string, unknown> }).lastConfig;
            const types = lastConfig?.types as { getTypeParser: (oid: number, format?: string) => (v: string) => unknown };
            const parseDate = types.getTypeParser(PG_DATE_OID, 'text');
            const parsed = parseDate('2026-11-20');
            expect(parsed).toBeInstanceOf(Date);
            expect((parsed as Date).toISOString()).toBe('2026-11-20T00:00:00.000Z');
            expect(parseDate('infinity')).toBeNull();
            expect(parseDate('not-a-date')).toBeNull();
        });

        it('should store the config', async () => {
            const config = {
                Host: 'localhost',
                Port: 5433,
                Database: 'mydb',
                User: 'admin',
                Password: 'secret',
            };

            await manager.Initialize(config);
            expect(manager.Config?.Host).toBe('localhost');
            expect(manager.Config?.Database).toBe('mydb');
        });
    });

    describe('Close', () => {
        it('should close the pool', async () => {
            await manager.Initialize({
                Host: 'localhost',
                Database: 'testdb',
                User: 'user',
                Password: 'pass',
            });

            expect(manager.IsConnected).toBe(true);
            await manager.Close();
            expect(manager.IsConnected).toBe(false);
        });

        it('should be safe to call Close when not initialized', async () => {
            await expect(manager.Close()).resolves.not.toThrow();
        });
    });

    describe('AcquireClient', () => {
        it('should acquire a client from the pool', async () => {
            await manager.Initialize({
                Host: 'localhost',
                Database: 'testdb',
                User: 'user',
                Password: 'pass',
            });

            const client = await manager.AcquireClient();
            expect(client).toBeDefined();
            expect(client.query).toBeDefined();
        });
    });

    describe('Query', () => {
        it('should execute a query using the pool', async () => {
            await manager.Initialize({
                Host: 'localhost',
                Database: 'testdb',
                User: 'user',
                Password: 'pass',
            });

            const result = await manager.Query('SELECT 1');
            expect(result.rows).toBeDefined();
        });
    });
});
