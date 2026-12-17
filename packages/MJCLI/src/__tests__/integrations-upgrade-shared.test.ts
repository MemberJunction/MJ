import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { EntityInfo, RunView, type DatabaseProviderBase, type UserInfo } from '@memberjunction/core';

const mockGetConfig = vi.fn(() => ({
    dbPlatform: 'sqlserver',
    coreSchema: '__mj',
    additionalSchemaInfo: undefined as string | undefined,
}));
const mockGetRawConfig = vi.fn(() => ({
    config: undefined as Record<string, unknown> | undefined,
    configFilePath: undefined as string | undefined,
}));

vi.mock('../config.js', () => ({
    GetValidatedConfig: () => mockGetConfig(),
    GetRawConfig: () => mockGetRawConfig(),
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
        mockGetConfig.mockReturnValue({
            dbPlatform: 'sqlserver',
            coreSchema: '__mj',
            additionalSchemaInfo: undefined,
        });
        mockGetRawConfig.mockReturnValue({
            config: undefined,
            configFilePath: undefined,
        });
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
        expect(logs.join('\n')).toContain('Generated SQL Script');
        expect(mockClosePool).toHaveBeenCalledTimes(1);
    });

    it('reserves Per Instance codes, skips external-schema tables & unmapped connections, and warns when additionalSchemaInfo is absent', async () => {
        const entities = [
            ...makeBillComEntities(),
            new EntityInfo({
                ID: '22222222-2222-2222-2222-222222222222',
                Name: 'Sidecar Custom Customers',
                SchemaName: 'bill_com_sidecar',
                BaseTable: 'customers',
                BaseView: 'vwCustomers',
                EntityFields: [
                    { ID: 'f-10', Name: 'id', Type: 'nvarchar', Sequence: 1, IsPrimaryKey: true, IsVirtual: false },
                ],
            }),
        ];
        const provider = {
            Dialect: { PlatformKey: 'sqlserver' },
            EntityByID: (id: string) => entities.find(e => e.ID === id),
            Entities: entities,
            ExecuteSQL: vi.fn(async () => []),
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
                        { ID: 'ci-per', Name: 'Beta', InstanceCode: 'beta', StorageMode: 'Per Instance', IsActive: true },
                        { ID: 'ci-shared', Name: 'Beta', InstanceCode: null, StorageMode: 'Shared', IsActive: true },
                        { ID: 'ci-custom-schema', Name: 'Sidecar Legacy', InstanceCode: null, StorageMode: 'Shared', IsActive: true },
                    ],
                } as unknown as Awaited<ReturnType<RunView['RunView']>>;
            }
            if (params.EntityName === 'MJ: Company Integration Entity Maps') {
                return {
                    Success: true,
                    Results: [
                        { CompanyIntegrationID: 'ci-shared', EntityID: entities[0].ID },
                        { CompanyIntegrationID: 'ci-custom-schema', EntityID: entities[1].ID },
                    ],
                } as unknown as Awaited<ReturnType<RunView['RunView']>>;
            }
            return { Success: true, Results: [] } as unknown as Awaited<ReturnType<RunView['RunView']>>;
        });

        const logs: string[] = [];
        const cmd = new IntegrationsUpgradeShared(
            ['--integration', 'Bill.com', '--dry-run'],
            {
                bin: 'mj',
                runHook: vi.fn(async () => ({ successes: [], failures: [] })),
            } as unknown as ConstructorParameters<typeof IntegrationsUpgradeShared>[1]
        );
        vi.spyOn(cmd, 'log').mockImplementation((msg?: string) => {
            if (msg !== undefined) logs.push(msg);
        });

        await cmd.run();
        const out = logs.join('\n');
        // Reserved Per Instance 'beta' -> Shared 'Beta' gets 'beta_2'
        expect(out).toContain('NULL -> beta_2');
        // External-schema table & unmapped connection are skipped and NOT stamped
        expect(out).toContain('bill_com_sidecar.customers');
        expect(out).not.toContain("WHERE [ID] = 'ci-custom-schema'");
        expect(out).not.toContain("WHERE [ID] = 'ci-per'");
        // Missing additionalSchemaInfo triggers explicit warning about LEGACY_SHARED_TABLE_CONFLICT
        expect(out).toMatch(/additionalSchemaInfo.*LEGACY_SHARED_TABLE_CONFLICT|without updating additionalSchemaInfo/i);
    });

    it('refuses colliding EntityRecordIDs across legacy connections unless --allow-key-collisions is set, and rejects keys containing pipe characters', async () => {
        const entities = makeBillComEntities();
        const executeSQL = vi.fn(async (sql: string) => {
            if (sql.includes('HAVING COUNT(DISTINCT')) {
                return [{ EntityID: entities[0].ID, EntityRecordID: 'shared-123', ConnectionCount: 2 }];
            }
            return [];
        });
        const provider = {
            Dialect: { PlatformKey: 'sqlserver' },
            EntityByID: (id: string) => entities.find(e => e.ID === id),
            Entities: entities,
            ExecuteSQL: executeSQL,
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
                        { ID: 'ci-1', Name: 'Alpha', InstanceCode: null, StorageMode: 'Shared', IsActive: true },
                        { ID: 'ci-2', Name: 'Beta', InstanceCode: null, StorageMode: 'Shared', IsActive: true },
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

        const cmdBlocked = new IntegrationsUpgradeShared(
            ['--integration', 'Bill.com', '--dry-run'],
            { bin: 'mj', runHook: vi.fn(async () => ({ successes: [], failures: [] })) } as unknown as ConstructorParameters<typeof IntegrationsUpgradeShared>[1]
        );
        vi.spyOn(cmdBlocked, 'log').mockImplementation(() => {});
        await expect(cmdBlocked.run()).rejects.toThrow(/colliding|shared-123/i);

        // With --allow-key-collisions, proceeds with warning
        const logs: string[] = [];
        const cmdAllowed = new IntegrationsUpgradeShared(
            ['--integration', 'Bill.com', '--dry-run', '--allow-key-collisions'],
            { bin: 'mj', runHook: vi.fn(async () => ({ successes: [], failures: [] })) } as unknown as ConstructorParameters<typeof IntegrationsUpgradeShared>[1]
        );
        vi.spyOn(cmdAllowed, 'log').mockImplementation((msg?: string) => {
            if (msg !== undefined) logs.push(msg);
        });
        await cmdAllowed.run();
        const allowedOut = logs.join('\n');
        expect(allowedOut).toMatch(/all colliding connections.*full sync|including the connection/i);

        // Keys containing pipe characters are always rejected
        executeSQL.mockImplementation(async (sql: string) => {
            if (sql.includes("REPLACE(")) {
                return [{ EntityID: entities[0].ID, EntityRecordID: 'bad|key' }];
            }
            return [];
        });
        const cmdPipe = new IntegrationsUpgradeShared(
            ['--integration', 'Bill.com', '--dry-run'],
            { bin: 'mj', runHook: vi.fn(async () => ({ successes: [], failures: [] })) } as unknown as ConstructorParameters<typeof IntegrationsUpgradeShared>[1]
        );
        vi.spyOn(cmdPipe, 'log').mockImplementation(() => {});
        await expect(cmdPipe.run()).rejects.toThrow(/pipe|bad\|key/i);
    });

    it('uses character MaxLength for NVARCHAR(255) (Length=510 bytes) so its index is created, skips Length=-1 MAX columns, and resolves additionalSchemaInfo relative to configFilePath', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-upgrade-cfg-'));
        tmpDirs.push(tmpDir);
        const cfgDir = path.join(tmpDir, 'repo');
        const schemaDir = path.join(cfgDir, 'config');
        fs.mkdirSync(schemaDir, { recursive: true });
        const schemaFile = path.join(schemaDir, 'additionalSchemaInfo.json');
        fs.writeFileSync(
            schemaFile,
            JSON.stringify({ bill_com: [{ TableName: 'customers', PrimaryKey: [{ FieldName: 'id' }] }] }, null, 2),
            'utf8'
        );

        mockGetConfig.mockReturnValue({
            dbPlatform: 'sqlserver',
            coreSchema: '__mj',
            additionalSchemaInfo: './config/additionalSchemaInfo.json',
        });
        mockGetRawConfig.mockReturnValue({
            config: { additionalSchemaInfo: './config/additionalSchemaInfo.json' },
            configFilePath: path.join(cfgDir, 'mj.config.cjs'),
        });

        // Length: 510 bytes = NVARCHAR(255) (255 chars <= 450 -> MUST create index!)
        // Length: -1 = NVARCHAR(MAX) -> MUST skip index!
        const entities = [
            new EntityInfo({
                ID: '11111111-1111-1111-1111-111111111111',
                Name: 'Bill.com Customers',
                SchemaName: 'bill_com',
                BaseTable: 'customers',
                BaseView: 'vwCustomers',
                EntityFields: [
                    { ID: 'f-1', Name: 'id', Type: 'nvarchar', Length: 510, Sequence: 1, IsPrimaryKey: true, IsVirtual: false },
                ],
            }),
            new EntityInfo({
                ID: '22222222-2222-2222-2222-222222222222',
                Name: 'Bill.com Notes',
                SchemaName: 'bill_com',
                BaseTable: 'notes',
                BaseView: 'vwNotes',
                EntityFields: [
                    { ID: 'f-2', Name: 'note_id', Type: 'nvarchar', Length: -1, Sequence: 1, IsPrimaryKey: true, IsVirtual: false },
                ],
            }),
        ];
        const provider = {
            Dialect: { PlatformKey: 'sqlserver' },
            EntityByID: (id: string) => entities.find(e => e.ID === id),
            Entities: entities,
            ExecuteSQL: vi.fn(async () => []),
        } as unknown as DatabaseProviderBase;
        mockEnsureProvider.mockResolvedValue(provider);

        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            if (params.EntityName === 'MJ: Integrations') {
                return { Success: true, Results: [{ ID: 'int-billcom', Name: 'Bill.com' }] } as unknown as Awaited<ReturnType<RunView['RunView']>>;
            }
            if (params.EntityName === 'MJ: Company Integrations') {
                return {
                    Success: true,
                    Results: [{ ID: 'ci-1', Name: 'Alpha', InstanceCode: null, StorageMode: 'Shared', IsActive: true }],
                } as unknown as Awaited<ReturnType<RunView['RunView']>>;
            }
            if (params.EntityName === 'MJ: Company Integration Entity Maps') {
                return {
                    Success: true,
                    Results: [
                        { CompanyIntegrationID: 'ci-1', EntityID: entities[0].ID },
                        { CompanyIntegrationID: 'ci-1', EntityID: entities[1].ID },
                    ],
                } as unknown as Awaited<ReturnType<RunView['RunView']>>;
            }
            return { Success: true, Results: [] } as unknown as Awaited<ReturnType<RunView['RunView']>>;
        });

        const logs: string[] = [];
        const cmd = new IntegrationsUpgradeShared(
            ['--integration', 'Bill.com', '--dry-run'],
            { bin: 'mj', runHook: vi.fn(async () => ({ successes: [], failures: [] })) } as unknown as ConstructorParameters<typeof IntegrationsUpgradeShared>[1]
        );
        vi.spyOn(cmd, 'log').mockImplementation((msg?: string) => {
            if (msg !== undefined) logs.push(msg);
        });

        await cmd.run();
        const out = logs.join('\n');
        // NVARCHAR(255) (510 bytes) MUST get its composite index!
        expect(out).toContain('CREATE INDEX [IX_bill_com_customers_PK]');
        // NVARCHAR(MAX) (Length = -1) MUST skip index!
        expect(out).not.toContain('CREATE INDEX [IX_bill_com_notes_PK]');
        // additionalSchemaInfo resolved from mj.config.cjs directory (no missing-path warning!)
        expect(out).toContain(schemaFile);
        expect(out).not.toMatch(/No --additional-schema-info path provided/i);
    });
});
