import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { EntityInfo, RunView, type DatabaseProviderBase, type UserInfo } from '@memberjunction/core';

vi.mock('../config.js', () => ({
    GetValidatedConfig: () => ({
        dbPlatform: 'sqlserver',
        coreSchema: '__mj',
    }),
}));

const mockClosePool = vi.fn(async () => undefined);
const mockEnsureProvider = vi.fn();
const mockBuildUser = vi.fn(async () => ({ ID: 'u-sys', Name: 'System' } as UserInfo));

vi.mock('../utils/open-app-context.js', () => ({
    EnsureProviderInitialized: () => mockEnsureProvider(),
    BuildContextUser: () => mockBuildUser(),
    CloseConnectionPool: () => mockClosePool(),
}));

import IntegrationsUpgradeShared from '../commands/integrations/upgrade-shared.js';

function makeBillComEntities(): EntityInfo[] {
    return [
        new EntityInfo({
            ID: '11111111-1111-1111-1111-111111111111',
            Name: 'Bill.com Customers',
            SchemaName: 'bill_com',
            BaseTable: 'customers',
            BaseView: 'vwCustomers',
            EntityFields: [
                { ID: 'f-1', Name: 'id', Type: 'nvarchar', Sequence: 1, IsPrimaryKey: true, IsVirtual: false },
                { ID: 'f-2', Name: 'name', Type: 'nvarchar', Sequence: 2, IsPrimaryKey: false, IsVirtual: false },
            ],
        }),
    ];
}

describe('mj integrations upgrade-shared CLI command', () => {
    const tmpDirs: string[] = [];

    afterEach(() => {
        vi.restoreAllMocks();
        mockClosePool.mockClear();
        mockEnsureProvider.mockReset();
        for (const dir of tmpDirs.splice(0)) {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('writes SQL migration and updates additionalSchemaInfo.json when --output and --write-schema-info are passed', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-upgrade-shared-'));
        tmpDirs.push(tmpDir);
        const outSql = path.join(tmpDir, 'upgrade.sql');
        const schemaInfoFile = path.join(tmpDir, 'additionalSchemaInfo.json');
        fs.writeFileSync(
            schemaInfoFile,
            JSON.stringify({ bill_com: [{ TableName: 'customers', PrimaryKey: [{ FieldName: 'id' }] }] }, null, 2),
            'utf8'
        );

        const entities = makeBillComEntities();
        const provider = {
            Dialect: { PlatformKey: 'sqlserver' },
            EntityByID: (id: string) => entities.find(e => e.ID === id),
            Entities: entities,
        } as unknown as DatabaseProviderBase;
        mockEnsureProvider.mockResolvedValue(provider);

        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            if (params.EntityName === 'MJ: Integrations') {
                return { Success: true, Results: [{ ID: 'int-billcom', Name: 'Bill.com' }] } as unknown as Awaited<ReturnType<RunView['RunView']>>;
            }
            if (params.EntityName === 'MJ: Company Integrations') {
                return {
                    Success: true,
                    Results: [
                        { ID: 'ci-1', Name: 'Bill.com Alpha', InstanceCode: null, StorageMode: 'Shared', IsActive: true },
                        { ID: 'ci-2', Name: 'Bill.com Beta', InstanceCode: null, StorageMode: 'Shared', IsActive: true },
                    ],
                } as unknown as Awaited<ReturnType<RunView['RunView']>>;
            }
            if (params.EntityName === 'MJ: Company Integration Entity Maps') {
                return {
                    Success: true,
                    Results: [
                        { CompanyIntegrationID: 'ci-1', EntityID: entities[0].ID },
                        { CompanyIntegrationID: 'ci-2', EntityID: entities[0].ID },
                    ],
                } as unknown as Awaited<ReturnType<RunView['RunView']>>;
            }
            return { Success: true, Results: [] } as unknown as Awaited<ReturnType<RunView['RunView']>>;
        });

        const logs: string[] = [];
        const cmd = new IntegrationsUpgradeShared(
            [
                '--integration', 'Bill.com',
                '--map', 'ci-1=alpha',
                '--map', 'Bill.com Beta=beta',
                '--output', outSql,
                '--additional-schema-info', schemaInfoFile,
                '--write-schema-info',
            ],
            {
                bin: 'mj',
                runHook: vi.fn(async () => ({ successes: [], failures: [] })),
            } as unknown as ConstructorParameters<typeof IntegrationsUpgradeShared>[1]
        );
        vi.spyOn(cmd, 'log').mockImplementation((msg?: string) => {
            if (msg !== undefined) logs.push(msg);
        });

        await cmd.run();

        expect(fs.existsSync(outSql)).toBe(true);
        const sql = fs.readFileSync(outSql, 'utf8');
        expect(sql).toContain("SET t.[__mj_integration_InstanceCode] = 'alpha'");
        expect(sql).toContain("SET t.[__mj_integration_InstanceCode] = 'beta'");
        expect(sql).toContain("IX_bill_com_customers_PK");

        const updatedSchema = JSON.parse(fs.readFileSync(schemaInfoFile, 'utf8'));
        expect(updatedSchema.bill_com[0].PrimaryKey.map((p: { FieldName: string }) => p.FieldName)).toEqual([
            'id',
            '__mj_integration_InstanceCode',
        ]);
        expect(mockClosePool).toHaveBeenCalledTimes(1);
    });

    it('prints SQL and does not write files when --dry-run is passed', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-upgrade-shared-dry-'));
        tmpDirs.push(tmpDir);
        const outSql = path.join(tmpDir, 'upgrade.sql');
        const schemaInfoFile = path.join(tmpDir, 'additionalSchemaInfo.json');
        const originalSchema = JSON.stringify({ bill_com: [{ TableName: 'customers', PrimaryKey: [{ FieldName: 'id' }] }] }, null, 2);
        fs.writeFileSync(schemaInfoFile, originalSchema, 'utf8');

        const entities = makeBillComEntities();
        const provider = {
            Dialect: { PlatformKey: 'sqlserver' },
            EntityByID: (id: string) => entities.find(e => e.ID === id),
            Entities: entities,
        } as unknown as DatabaseProviderBase;
        mockEnsureProvider.mockResolvedValue(provider);

        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            if (params.EntityName === 'MJ: Integrations') {
                return { Success: true, Results: [{ ID: 'int-billcom', Name: 'Bill.com' }] } as unknown as Awaited<ReturnType<RunView['RunView']>>;
            }
            if (params.EntityName === 'MJ: Company Integrations') {
                return {
                    Success: true,
                    Results: [
                        { ID: 'ci-1', Name: 'Bill.com Alpha', InstanceCode: null, StorageMode: 'Shared', IsActive: true },
                    ],
                } as unknown as Awaited<ReturnType<RunView['RunView']>>;
            }
            if (params.EntityName === 'MJ: Company Integration Entity Maps') {
                return {
                    Success: true,
                    Results: [{ CompanyIntegrationID: 'ci-1', EntityID: entities[0].ID }],
                } as unknown as Awaited<ReturnType<RunView['RunView']>>;
            }
            return { Success: true, Results: [] } as unknown as Awaited<ReturnType<RunView['RunView']>>;
        });

        const logs: string[] = [];
        const cmd = new IntegrationsUpgradeShared(
            [
                '--integration', 'Bill.com',
                '--output', outSql,
                '--additional-schema-info', schemaInfoFile,
                '--write-schema-info',
                '--dry-run',
            ],
            {
                bin: 'mj',
                runHook: vi.fn(async () => ({ successes: [], failures: [] })),
            } as unknown as ConstructorParameters<typeof IntegrationsUpgradeShared>[1]
        );
        vi.spyOn(cmd, 'log').mockImplementation((msg?: string) => {
            if (msg !== undefined) logs.push(msg);
        });

        await cmd.run();

        expect(fs.existsSync(outSql)).toBe(false);
        expect(fs.readFileSync(schemaInfoFile, 'utf8')).toBe(originalSchema);
        expect(logs.join('\n')).toContain('Generated SQL Migration');
        expect(mockClosePool).toHaveBeenCalledTimes(1);
    });
});
