import { expect } from 'vitest';
import type { DatabasePlatform } from '@memberjunction/sql-dialect';
import { AnalyzeDeclaredExpression } from '../../declared/declaredExpression.js';
import type {
    DeclaredColumnKind,
    DeclaredColumnReference,
    DeclaredExpressionAnalysis,
    DeclaredExpressionContext,
    DeclaredParsedAnalysis,
    DeclaredRenderResult,
} from '../../declared/declaredTypes.js';

export const PLATFORMS: readonly DatabasePlatform[] = ['sqlserver', 'postgresql'];

const OUTER = ['ID', 'Application', 'Role', 'RoleID', 'FirstName', 'LastName', 'Qty', 'Price', 'IsActive', 'Created'];

const TABLES: Readonly<Record<string, string[]>> = {
    roles: ['ID', 'Name', 'AppID', 'Rank'],
    apps: ['ID', 'Name', 'Code'],
};

const KINDS: Readonly<Record<string, DeclaredColumnKind>> = {
    Application: 'text', Role: 'text', FirstName: 'text', LastName: 'text', Name: 'text', Code: 'text',
    Qty: 'integer', Rank: 'integer', AppID: 'integer', Price: 'number', IsActive: 'other', Created: 'other', ID: 'other', RoleID: 'other',
};

export function context(platform: DatabasePlatform): DeclaredExpressionContext {
    return { Platform: platform, OuterColumns: OUTER, TableColumns: table => TABLES[table.Table.toLowerCase()] ?? null };
}

export const analyze = (sql: string, platform: DatabasePlatform = 'sqlserver'): DeclaredExpressionAnalysis =>
    AnalyzeDeclaredExpression(sql, context(platform));

export function parsed(sql: string, platform: DatabasePlatform = 'sqlserver'): DeclaredParsedAnalysis {
    const result = analyze(sql, platform);
    if (result.Status !== 'known' && result.Status !== 'custom') throw new Error(`${result.Status}: ${result.Reason}`);
    return result;
}

export function rejected(sql: string, platform: DatabasePlatform, status: 'refused' | 'unreadable', reason: RegExp): void {
    const result = analyze(sql, platform);
    expect(result.Status, sql).toBe(status);
    expect(result).toHaveProperty('Reason', expect.stringMatching(reason));
}

export function render(
    sql: string,
    source: DatabasePlatform,
    target: DatabasePlatform = source,
    kind: (column: DeclaredColumnReference) => DeclaredColumnKind | null = column => KINDS[column.Column] ?? null,
): DeclaredRenderResult {
    return parsed(sql, source).Expression.Render({
        Platform: target,
        OuterColumnSQL: column => (target === 'sqlserver' ? `e.[${column}]` : `e."${column}"`),
        ColumnKind: kind,
    });
}

export function sqlOf(sql: string, source: DatabasePlatform, target: DatabasePlatform = source): string {
    const result = render(sql, source, target);
    if (!result.IsValid) throw new Error(result.Reason);
    return result.SQL;
}
