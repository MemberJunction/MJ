import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { CheckContext, CheckResult, StandardCheck, Violation } from '../types.js';

const operations = ['Read', 'Create', 'Update', 'Delete'] as const;

function permissionFiles(path: string): string[] {
    if (!existsSync(path)) return [];
    if (statSync(path).isFile()) return path.endsWith('.json') && !path.endsWith('.mj-sync.json') ? [path] : [];
    return readdirSync(path, { withFileTypes: true })
        .filter(entry => entry.isDirectory() || entry.isFile())
        .flatMap(entry => permissionFiles(join(path, entry.name))).sort();
}

function protectedByFilter(value: string | undefined): boolean {
    if (typeof value !== 'string') return false;
    const filter = value.trim();
    return /^@lookup:MJ: Row Level Security Filters\.Name=\S/i.test(filter) ||
        (/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(filter) && /[1-9a-f]/i.test(filter));
}

interface PermissionRecord {
    fields?: Partial<Record<'EntityID' | 'RoleID' | 'Type', string> &
        Record<`Can${typeof operations[number]}`, boolean> &
        Record<`${typeof operations[number]}RLSFilterID`, string>>;
}

function reviewFile(path: string, context: CheckContext): Violation[] {
    const File = relative(context.RepoRoot, path).split('\\').join('/');
    const violations: Violation[] = [];
    try {
        const text = readFileSync(path, 'utf8');
        const records: PermissionRecord[] = JSON.parse(text);
        if (!Array.isArray(records)) throw new Error('Expected a permission array');
        const locations = [...text.matchAll(/"fields"\s*:/g)];
        records.forEach((record, index) => {
            const fields = record?.fields;
            if (!fields || fields.Type?.trim().toLowerCase() === 'deny') return;
            const role = fields.RoleID?.trim() || '(missing role)';
            const entity = fields.EntityID?.trim() || '(missing entity)';
            // Named infrastructure roles are privileged by design. Review unresolved role IDs conservatively.
            if (/^@lookup:MJ: Roles\.Name=(Developer|Integration|System)$/i.test(role)) return;
            for (const operation of operations) {
                if (fields[`Can${operation}`] !== true || protectedByFilter(fields[`${operation}RLSFilterID`])) continue;
                const key = JSON.stringify([File, index + 1, entity, role, operation]);
                // Exceptions are keyed to one file, record, grant and principal, with a required review reason.
                const exceptions = context.Options.Exceptions;
                if (exceptions && typeof exceptions === 'object' && Object.hasOwn(exceptions, key)) {
                    const reason = Reflect.get(exceptions, key);
                    if (typeof reason === 'string' && reason.trim()) continue;
                }
                const offset = locations[index]?.index ?? 0;
                const Line = text.slice(0, offset).split('\n').length;
                violations.push({ File, Line, Message: `Unfiltered ${operation} grant in record ${index + 1}. Add a row filter or document a reviewed exception for ${key}.` });
            }
        });
    } catch {
        violations.push({ File, Line: 0, Message: 'Cannot read permission records. Check the JSON array and field types.' });
    }
    return violations;
}

export const PermissionMetadataCheck: StandardCheck = {
    Id: 'permission-metadata',
    Title: 'Entity permission metadata',
    Since: '6.3.0',
    DefaultSeverity: 'warn',
    DocsUrl: 'guides/UNIFIED_PERMISSIONS_GUIDE.md',
    Description: 'Reviews broad entity grants and their declared restrictions.',
    DefaultRoots: ['metadata/entity-permissions'],
    Run(context: CheckContext): CheckResult {
        const files = context.Roots.flatMap(root => permissionFiles(join(context.RepoRoot, root)));
        return { Violations: [...new Set(files)].sort().flatMap(file => reviewFile(file, context)) };
    }
};
