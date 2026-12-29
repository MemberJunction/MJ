/**
 * In-memory provider for MJ Pages unit tests: entity proxies with typed-property access, a small
 * ExtraFilter evaluator (=, IN, IS NULL, >=, <=, AND), and snapshot-based entity transactions.
 */
import { randomUUID } from 'node:crypto';
import { UserInfo, type EntityTransactionScope, type RunViewParams } from '@memberjunction/core';
import type { PagesDataProvider } from '../../pages/pagesData.js';

export type CellValue = string | number | boolean | Date | null | undefined;
export type Row = Record<string, CellValue>;

export const ENTITY_IDS: Record<string, string> = {
    'MJ: Pages': 'E0000000-0000-0000-0000-000000000001',
    'MJ: Page Versions': 'E0000000-0000-0000-0000-000000000002',
    'MJ: Page Domains': 'E0000000-0000-0000-0000-000000000003',
    'MJ: Engagement Events': 'E0000000-0000-0000-0000-000000000004',
    'MJ: Public Endpoints': 'E0000000-0000-0000-0000-000000000005',
    'MJ: Visitors': 'E0000000-0000-0000-0000-000000000006',
    'MJ: Split Test Variants': 'E0000000-0000-0000-0000-000000000007',
    'MJ: Page Widget Types': 'E0000000-0000-0000-0000-000000000008',
};

export interface TestProviderOptions {
    /** Entity names whose Save() returns false. */
    FailSaveOn?: string[];
    /** Finer-grained failure injection: Save() returns false when this returns true for the pending row. */
    FailSaveWhen?: (entityName: string, row: Row) => boolean;
    /** Entity names whose Delete() returns false. */
    FailDeleteOn?: string[];
    /** Entity names whose RunView returns Success:false. */
    FailRunViewOn?: string[];
    /** Simulate a principal whose row-level security hides the matching records. */
    HideRows?: (entityName: string, user?: UserInfo) => boolean;
    SupportsTransactions?: boolean;
    /**
     * Awaited at the start of every Load/Save/Delete/RunView, so race tests can yield to the event
     * loop and interleave two independent publishers at persistence-operation granularity.
     */
    Interleave?: (operation: string) => Promise<void>;
}

export interface PagesTestProvider extends PagesDataProvider {
    Tables: Map<string, Row[]>;
    Rows(entityName: string): Row[];
    Insert(entityName: string, row: Row): Row;
    Options: TestProviderOptions;
    RunViewCalls: RunViewParams[];
    /** Every successful write, in order (`Save:<entity>:<ID>` / `Delete:<entity>:<ID>`). */
    WriteLog: string[];
}

export const TEST_USER = new UserInfo(undefined, { ID: 'U0000000-0000-0000-0000-000000000001', Name: 'Pages Test', Email: 'pages@example.org', Type: 'Owner', IsActive: true });

function parseLiteral(raw: string): CellValue {
    const t = raw.trim();
    if (t.startsWith("'") && t.endsWith("'")) return t.slice(1, -1).replace(/''/g, "'");
    if (t === '1') return 1;
    if (t === '0') return 0;
    const n = Number(t);
    return Number.isFinite(n) ? n : t;
}

function asComparable(value: CellValue): string {
    if (value instanceof Date) return value.toISOString();
    if (typeof value === 'boolean') return value ? '1' : '0';
    return String(value ?? '').toLowerCase();
}

function evalClause(row: Row, clause: string): boolean {
    const c = clause.trim();
    const alternatives = c.split(/\s+OR\s+/i);
    if (alternatives.length > 1) return alternatives.some(part => evalClause(row, part));
    const prefix = /^(\w+)\s+LIKE\s+'([^']*)%'$/i.exec(c);
    if (prefix) return asComparable(row[prefix[1]]).startsWith(prefix[2].toLowerCase());
    let m = /^(\w+)\s+IS\s+NULL$/i.exec(c);
    if (m) return row[m[1]] === null || row[m[1]] === undefined;
    m = /^(\w+)\s+IN\s*\((.*)\)$/i.exec(c);
    if (m) {
        const field = m[1];
        return m[2].split(',').map(parseLiteral).some((v) => asComparable(row[field]) === asComparable(v));
    }
    m = /^(\w+)\s*(>=|<=)\s*(.+)$/.exec(c);
    if (m) {
        const actual = row[m[1]];
        const expected = String(parseLiteral(m[3]));
        const a = actual instanceof Date ? actual.toISOString() : String(actual ?? '');
        return m[2] === '>=' ? a >= expected : a <= expected;
    }
    m = /^(\w+)\s*=\s*(.+)$/.exec(c);
    if (m) return asComparable(row[m[1]]) === asComparable(parseLiteral(m[2]));
    return true;
}

export function EvalFilter(row: Row, filter: string | undefined): boolean {
    if (!filter?.trim()) return true;
    return filter.split(/\s+AND\s+/i).every((clause) => evalClause(row, clause));
}

function makeEntity(provider: PagesTestProvider, entityName: string, initial: Row): object {
    const state: Row = { ...initial };
    const target = {
        LatestResult: { CompleteMessage: '' },
        NewRecord(): boolean {
            for (const key of Object.keys(state)) delete state[key];
            state['ID'] = randomUUID().toUpperCase();
            return true;
        },
        async Load(id: string): Promise<boolean> {
            await provider.Options.Interleave?.(`Load:${entityName}`);
            const found = provider.Rows(entityName).find((r) => asComparable(r['ID']) === asComparable(id));
            if (!found) return false;
            Object.assign(state, found);
            return true;
        },
        async Save(): Promise<boolean> {
            await provider.Options.Interleave?.(`Save:${entityName}`);
            if (provider.Options.FailSaveOn?.includes(entityName) || provider.Options.FailSaveWhen?.(entityName, { ...state }) === true) {
                target.LatestResult = { CompleteMessage: `Simulated save failure on ${entityName}` };
                return false;
            }
            if (!state['ID']) state['ID'] = randomUUID().toUpperCase();
            const rows = provider.Rows(entityName);
            const idx = rows.findIndex((r) => asComparable(r['ID']) === asComparable(state['ID']));
            if (idx >= 0) rows[idx] = { ...state };
            else rows.push({ ...state });
            provider.WriteLog.push(`Save:${entityName}:${String(state['ID'])}`);
            return true;
        },
        async Delete(): Promise<boolean> {
            await provider.Options.Interleave?.(`Delete:${entityName}`);
            if (provider.Options.FailDeleteOn?.includes(entityName)) {
                target.LatestResult = { CompleteMessage: `Simulated delete failure on ${entityName}` };
                return false;
            }
            const rows = provider.Rows(entityName);
            const idx = rows.findIndex((r) => asComparable(r['ID']) === asComparable(state['ID']));
            if (idx < 0) return false;
            rows.splice(idx, 1);
            provider.WriteLog.push(`Delete:${entityName}:${String(state['ID'])}`);
            return true;
        },
        GetAll(): Row {
            return { ...state };
        },
    };
    return new Proxy(target, {
        get(t, prop) {
            if (typeof prop !== 'string') return Reflect.get(t, prop);
            if (prop in t) return Reflect.get(t, prop);
            if (prop.endsWith('Object')) {
                const raw = state[prop.slice(0, -'Object'.length)];
                return typeof raw === 'string' && raw.length > 0 ? JSON.parse(raw) : null;
            }
            return state[prop] ?? null;
        },
        set(t, prop, value: CellValue) {
            if (typeof prop === 'string' && !(prop in t)) {
                state[prop] = value;
                return true;
            }
            return Reflect.set(t, prop, value);
        },
    });
}

export function CreatePagesTestProvider(options: TestProviderOptions = {}): PagesTestProvider {
    const tables = new Map<string, Row[]>();
    const snapshot = (): Map<string, Row[]> => new Map(Array.from(tables, ([k, rows]) => [k, rows.map((r) => ({ ...r }))]));
    const provider = {
        Tables: tables,
        Options: options,
        RunViewCalls: [] as RunViewParams[],
        WriteLog: [] as string[],
        SupportsEntityTransactions: options.SupportsTransactions !== false,
        Rows(entityName: string): Row[] {
            if (!tables.has(entityName)) tables.set(entityName, []);
            return tables.get(entityName)!;
        },
        Insert(entityName: string, row: Row): Row {
            const withID = { ID: randomUUID().toUpperCase(), ...row };
            provider.Rows(entityName).push(withID);
            return withID;
        },
        EntityByName(name: string) {
            const id = ENTITY_IDS[name];
            return id ? { ID: id, Name: name } : undefined;
        },
        async GetEntityObject(entityName: string) {
            return makeEntity(provider as PagesTestProvider, entityName, {});
        },
        async BeginEntityTransaction(): Promise<EntityTransactionScope> {
            const before = snapshot();
            let settled = false;
            return {
                async Commit() {
                    settled = true;
                },
                async Rollback() {
                    if (settled) return;
                    settled = true;
                    tables.clear();
                    for (const [k, rows] of before) tables.set(k, rows);
                },
            } as EntityTransactionScope;
        },
        async RunView(params: RunViewParams, user?: UserInfo) {
            provider.RunViewCalls.push(params);
            await options.Interleave?.(`RunView:${params.EntityName ?? ''}`);
            if (options.FailRunViewOn?.includes(params.EntityName ?? '')) {
                return { Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: 'Simulated failure' };
            }
            const filter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : undefined;
            const orderBy = typeof params.OrderBy === 'string' ? params.OrderBy : undefined;
            let rows = options.HideRows?.(params.EntityName ?? '', user) ? [] : provider.Rows(params.EntityName ?? '').filter((r) => EvalFilter(r, filter));
            if (orderBy) {
                const [field, dir] = orderBy.split(/\s+/);
                rows = [...rows].sort((a, b) => (Number(a[field]) - Number(b[field])) * (dir?.toUpperCase() === 'DESC' ? -1 : 1));
            }
            if (params.MaxRows && params.MaxRows > 0) rows = rows.slice(0, params.MaxRows);
            const fields = params.Fields;
            const results = params.ResultType === 'entity_object'
                ? rows.map(row => makeEntity(provider as PagesTestProvider, params.EntityName ?? '', row))
                : rows.map(row => fields?.length ? Object.fromEntries(fields.map(field => [field, row[field]])) : { ...row });
            return { Success: true, Results: results, RowCount: results.length, TotalRowCount: results.length, ExecutionTime: 0, ErrorMessage: '' };
        },
        async RunViews(list: RunViewParams[], user?: UserInfo) {
            return Promise.all(list.map((p) => provider.RunView(p, user)));
        },
    };
    return provider as PagesTestProvider;
}
