import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import {
    CORE_MJ_WORLD_MODULES,
    GetWorldModule,
    ListWorldModules,
    ListWorldModulesWithUuidFindings,
    RegisterWorldModule,
    RunWorldModule,
    WORLD_MODULES,
} from '../world-modules';

const WORLD_DIR = resolve(__dirname, '../../../../IntegrationTests/world');

describe('Core MJ world-modules registry', () => {
    const savedNoTeardown = process.env.MJ_IT_NO_TEARDOWN;
    const savedCert = process.env.MJ_ESTATE_CERTIFICATION;

    beforeEach(() => {
        delete process.env.MJ_IT_NO_TEARDOWN;
        delete process.env.MJ_ESTATE_CERTIFICATION;
    });

    afterEach(() => {
        if (savedNoTeardown === undefined) {
            delete process.env.MJ_IT_NO_TEARDOWN;
        } else {
            process.env.MJ_IT_NO_TEARDOWN = savedNoTeardown;
        }
        if (savedCert === undefined) {
            delete process.env.MJ_ESTATE_CERTIFICATION;
        } else {
            process.env.MJ_ESTATE_CERTIFICATION = savedCert;
        }
    });

    it('accounts for all 26 packages/IntegrationTests/world/*.mjs files with zero orphans or duplicates', () => {
        const diskFiles = readdirSync(WORLD_DIR)
            .filter(f => f.endsWith('.mjs'))
            .sort();
        const registeredFiles = CORE_MJ_WORLD_MODULES.map(m => m.FileName).sort();
        const ids = WORLD_MODULES.map(m => m.Id);

        expect(diskFiles).toHaveLength(26);
        expect(new Set(ids).size).toBe(26);
        expect(registeredFiles).toEqual(diskFiles);
    });

    it('supports lookup, listing, and conflict rejection on duplicate IDs with different filenames', () => {
        expect(ListWorldModules().length).toBeGreaterThanOrEqual(26);
        const webStudio = GetWorldModule('core-mj/web-studio-seed');
        expect(webStudio?.HasCliEntrypoint).toBe(true);
        expect(webStudio?.SeedFunctionName).toBe('SeedWebStudioWorld');
        expect(GetWorldModule('core-mj/does-not-exist')).toBeUndefined();

        expect(() =>
            RegisterWorldModule({
                Id: 'core-mj/brand-core',
                FileName: 'different-file.mjs',
                RelativePath: 'packages/IntegrationTests/world/different-file.mjs',
                Domain: 'other',
                Description: 'conflict',
                ExportedSymbols: [],
                HasCliEntrypoint: false,
                RequiresDeterministicUuids: true,
                UuidAuditStatus: 'compliant',
            })
        ).toThrow(/already registered/);
    });

    it('requires deterministic RFC-4122 UUIDs on all 26 modules and flags dynamic or non-RFC-4122 fixtures', () => {
        expect(CORE_MJ_WORLD_MODULES.every(m => m.RequiresDeterministicUuids === true)).toBe(true);

        const findings = ListWorldModulesWithUuidFindings();
        const findingMap = new Map(findings.map(m => [m.Id, m.UuidAuditStatus]));
        expect(findingMap.get('core-mj/pages')).toBe('dynamic-ids');
        expect(findingMap.get('core-mj/split-tests')).toBe('non-rfc4122-ids');
        expect(findingMap.get('core-mj/data-explorer-user-views')).toBe('non-rfc4122-ids');
        expect(findingMap.get('core-mj/meeting-collaboration')).toBe('non-rfc4122-ids');
        expect(findingMap.get('core-mj/public-edge')).toBe('non-rfc4122-ids');
        expect(findings).toHaveLength(5);
        for (const flagged of findings) {
            expect(flagged.UuidAuditNote && flagged.UuidAuditNote.trim().length > 0).toBe(true);
        }

        const compliantCount = CORE_MJ_WORLD_MODULES.filter(m => m.UuidAuditStatus === 'compliant').length;
        expect(compliantCount).toBe(21);
    });

    it('runs a world module with noTeardown semantics and captures record output metadata', async () => {
        process.env.MJ_ESTATE_CERTIFICATION = '1';
        const executor = vi.fn(async (_desc, ctx) => {
            expect(ctx.NoTeardown).toBe(true);
            expect(ctx.ManifestLayer).toBe('core-mj');
            return {
                RecordCount: 2,
                Records: [
                    { Entity: 'Common: Organizations', Key: 'world.mj.brandCore.northstar', Id: 'id-1', AppSlug: 'core-mj' },
                ],
            };
        });

        const seeded = await RunWorldModule('core-mj/brand-core', { Executor: executor });
        expect(seeded.Status).toBe('Seeded');
        expect(seeded.TeardownSkipped).toBe(true);
        expect(seeded.TeardownSkippedReason).toBe('MJ_ESTATE_CERTIFICATION=1');
        expect(seeded.RecordCount).toBe(2);
        expect(seeded.Records).toHaveLength(1);

        const planned = await RunWorldModule('core-mj/pages', { DryRun: true, NoTeardown: false });
        expect(planned.Status).toBe('Planned');
        expect(planned.TeardownSkipped).toBe(false);

        const missing = await RunWorldModule('core-mj/missing-module');
        expect(missing.Status).toBe('Failed');
        expect(missing.ErrorMessage).toContain('Unknown world module');
    });
});
