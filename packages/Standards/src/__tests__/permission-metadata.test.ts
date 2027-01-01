import { expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PermissionMetadataCheck } from '../checks/permission-metadata.js';

it('reviews each permitted operation independently and scopes documented exceptions', async () => {
    const RepoRoot = mkdtempSync(join(tmpdir(), 'permissions-'));
    try {
        const file = '.grants.json';
        const role = '@lookup:MJ: Roles.Name=UI';
        const grant = { EntityID: 'orders', RoleID: role, CanRead: true, CanUpdate: true };
        const id = '10101010-aaaa-bbbb-cccc-123456789abc';
        const records = [
            { ...grant, Type: 'Deny' },
            { ...grant, ReadRLSFilterID: '@lookup:MJ: Row Level Security Filters.Name=Own', UpdateRLSFilterID: id },
            { ...grant, ReadRLSFilterID: id },
            { EntityID: id, RoleID: id, CanDelete: true, CanCreate: false }
        ].map(fields => ({ fields }));
        writeFileSync(join(RepoRoot, file), JSON.stringify(records, null, 2));
        const key = JSON.stringify([file, 3, 'orders', role, 'Update']);
        const review = async (reason: string) => (await PermissionMetadataCheck.Run({
            RepoRoot, Roots: ['.'], Options: { Exceptions: { [key]: reason } }
        })).Violations;
        const results = await review('');
        expect(results).toHaveLength(2);
        expect(results[0].Message).toContain('Update');
        expect(results[0].Line).toBeGreaterThan(1);
        expect(await review('Reviewed by data owner')).toEqual([results[1]]);
    } finally {
        rmSync(RepoRoot, { recursive: true, force: true });
    }
});
