import * as fs from 'node:fs';
import * as path from 'node:path';
import { Command, Flags } from '@oclif/core';
import chalk from 'chalk';
import { RunView, type DatabaseProviderBase, type UserInfo } from '@memberjunction/core';
import { DeriveIntegrationSchemaName } from '@memberjunction/core-entities';
import {
    BuildSharedMultiInstanceUpgradePlan,
    ParseExplicitCodeMapEntries,
    UpdateAdditionalSchemaInfoForSharedUpgrade,
    type LegacySharedConnectionInput,
    type LegacySharedTableInput,
    type UpgradeDatabasePlatform,
} from '@memberjunction/core-entities-server';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { GetValidatedConfig } from '../../config.js';
import { BuildContextUser, CloseConnectionPool, EnsureProviderInitialized } from '../../utils/open-app-context.js';

interface IntegrationRow {
    ID: string;
    Name: string;
}

interface CompanyIntegrationRow {
    ID: string;
    Name: string | null;
    InstanceCode: string | null;
    StorageMode: string | null;
    IsActive: boolean;
}

interface EntityMapRow {
    CompanyIntegrationID: string;
    EntityID: string;
}

/**
 * CLI command: `mj integrations upgrade-shared`.
 *
 * Generates an idempotent SQL migration (and updates `additionalSchemaInfo.json`) to upgrade a
 * legacy multi-connection Shared integration from single-column natural keys to composite
 * `(natural_pk, __mj_integration_InstanceCode)` isolation in place without requiring a full re-sync.
 */
export default class IntegrationsUpgradeShared extends Command {
    static description =
        'Generate an in-place SQL migration and additionalSchemaInfo update to upgrade legacy Shared integration tables to composite multi-instance keys';

    static examples = [
        '<%= config.bin %> integrations upgrade-shared --integration "Bill.com" --dry-run',
        '<%= config.bin %> integrations upgrade-shared --integration "Bill.com" --output ./migrations/v6/V202612161600__v6.3.x__Upgrade_BillCom_MultiInstance.sql',
        '<%= config.bin %> integrations upgrade-shared --integration "Bill.com" --map "Bill.com - Alpha=alpha" --map "Bill.com - Beta=beta" --additional-schema-info ./config/additionalSchemaInfo.json --write-schema-info --output ./upgrade-billcom.sql',
    ];

    static flags = {
        integration: Flags.string({
            char: 'i',
            description: 'Integration name (e.g. "Bill.com") or Integration UUID',
            required: true,
        }),
        map: Flags.string({
            char: 'm',
            description: 'Explicit connection-to-InstanceCode assignment in "<connectionID-or-Name>=<code>" form (repeatable)',
            multiple: true,
            default: [],
        }),
        output: Flags.string({
            char: 'o',
            description: 'File path to write the generated SQL migration (prints SQL to stdout when omitted)',
        }),
        'additional-schema-info': Flags.string({
            description: 'Path to additionalSchemaInfo.json to update with composite PrimaryKey definitions',
        }),
        'write-schema-info': Flags.boolean({
            description: 'Write the updated additionalSchemaInfo.json file to disk (ignored when --dry-run is set)',
            default: false,
        }),
        'default-unmapped-code': Flags.string({
            description: 'Optional fallback InstanceCode for mirror-table rows that have no CompanyIntegrationRecordMap entry',
        }),
        platform: Flags.string({
            char: 'p',
            description: 'Target SQL dialect override (defaults to the configured database platform)',
            options: ['sqlserver', 'postgresql'],
        }),
        'dry-run': Flags.boolean({
            description: 'Preview the upgrade plan and SQL without writing any files',
            default: false,
        }),
    };

    async run(): Promise<void> {
        const { flags } = await this.parse(IntegrationsUpgradeShared);
        const parsedMaps = ParseExplicitCodeMapEntries(flags.map);
        if (!parsedMaps.Valid) {
            this.error(parsedMaps.Errors.join('\n'));
        }

        let provider: DatabaseProviderBase | undefined;
        try {
            const config = GetValidatedConfig();
            provider = await EnsureProviderInitialized();
            const contextUser = await BuildContextUser();

            const integration = await this.resolveIntegration(flags.integration, contextUser);
            if (!integration) {
                this.error(`Integration '${flags.integration}' was not found in MJ: Integrations.`);
            }

            const connections = await this.loadSharedConnections(integration.ID, contextUser);
            if (connections.length === 0) {
                this.error(`No Shared-mode CompanyIntegration rows found for integration '${integration.Name}'.`);
            }

            const derivedSchema = DeriveIntegrationSchemaName(integration.Name, null, 'Shared');
            const tables = await this.loadMappedTablesInSchema(
                connections.map(c => c.ID),
                derivedSchema,
                provider,
                contextUser
            );

            const platform: UpgradeDatabasePlatform =
                (flags.platform as UpgradeDatabasePlatform | undefined) ??
                (provider.Dialect?.PlatformKey === 'postgresql' ? 'postgresql' : 'sqlserver');
            const coreSchema = config.coreSchema ?? '__mj';

            const plan = BuildSharedMultiInstanceUpgradePlan({
                IntegrationName: integration.Name,
                Platform: platform,
                CoreSchema: coreSchema,
                Connections: connections,
                Tables: tables,
                ExplicitCodeMap: parsedMaps.Map,
                DefaultUnmappedInstanceCode: flags['default-unmapped-code'] ?? null,
            });

            if (!plan.Valid) {
                this.error(`Upgrade plan validation failed:\n  - ${plan.Errors.join('\n  - ')}`);
            }

            this.log(chalk.bold(`\nMulti-Instance Shared Upgrade Plan — ${integration.Name} (${platform})`));
            this.log(`Derived shared schema: ${plan.SchemaName}`);
            this.log(`\nConnections (${plan.Connections.length}):`);
            for (const c of plan.Connections) {
                const status = c.NeedsUpdate
                    ? chalk.green(`NULL -> ${c.AssignedInstanceCode}`)
                    : chalk.dim(`already '${c.AssignedInstanceCode}'`);
                this.log(`  - ${c.ConnectionName} (${c.CompanyIntegrationID}): ${status}`);
            }

            this.log(`\nTables to upgrade (${plan.TablesToUpgrade.length}):`);
            for (const t of plan.TablesToUpgrade) {
                this.log(`  - ${t.SchemaName}.${t.TableName} (${t.EntityName}) — PK: [${t.PrimaryKeyFields.join(', ')}] -> [${t.PrimaryKeyFields.join(', ')}, __mj_integration_InstanceCode]`);
            }
            if (plan.SkippedAlreadyCompositeTables.length > 0) {
                this.log(chalk.dim(`\nAlready composite (skipped): ${plan.SkippedAlreadyCompositeTables.join(', ')}`));
            }
            for (const w of plan.Warnings) {
                this.log(chalk.yellow(`\nWarning: ${w}`));
            }

            const schemaInfoPath = flags['additional-schema-info']
                ? path.resolve(flags['additional-schema-info'])
                : null;
            let schemaInfoUpdate: { UpdatedJSON: string; ModifiedTables: string[] } | null = null;
            if (schemaInfoPath && plan.TablesToUpgrade.length > 0) {
                const existingJson = fs.existsSync(schemaInfoPath)
                    ? fs.readFileSync(schemaInfoPath, 'utf8')
                    : null;
                schemaInfoUpdate = UpdateAdditionalSchemaInfoForSharedUpgrade(existingJson, plan.TablesToUpgrade);
            }

            if (flags['dry-run'] || !flags.output) {
                this.log(chalk.bold('\n--- Generated SQL Migration ---\n'));
                this.log(plan.SQL);
            } else {
                const outPath = path.resolve(flags.output);
                fs.mkdirSync(path.dirname(outPath), { recursive: true });
                fs.writeFileSync(outPath, plan.SQL, 'utf8');
                this.log(chalk.green(`\nWrote SQL migration to ${outPath}`));
            }

            if (schemaInfoPath && schemaInfoUpdate) {
                if (flags['write-schema-info'] && !flags['dry-run']) {
                    fs.mkdirSync(path.dirname(schemaInfoPath), { recursive: true });
                    fs.writeFileSync(schemaInfoPath, schemaInfoUpdate.UpdatedJSON, 'utf8');
                    this.log(
                        chalk.green(
                            `Updated ${schemaInfoPath} (${schemaInfoUpdate.ModifiedTables.length} table(s) modified)`
                        )
                    );
                } else {
                    this.log(
                        chalk.dim(
                            `\nadditionalSchemaInfo preview (${schemaInfoPath}): ${schemaInfoUpdate.ModifiedTables.length} table(s) would be updated. Pass --write-schema-info (without --dry-run) to write it.`
                        )
                    );
                }
            }

            this.log(chalk.bold('\nNext steps:'));
            this.log('  1. Review and apply the SQL migration to your database (e.g. via `mj migrate`).');
            this.log('  2. Commit the updated additionalSchemaInfo.json and run `mj codegen` to update entity primary keys and views.');
            this.log('  3. Verify no unintended NULL values remain in __mj_integration_InstanceCode on the upgraded tables.');
        } finally {
            if (provider) {
                await CloseConnectionPool();
            }
        }
    }

    private async resolveIntegration(nameOrId: string, contextUser: UserInfo): Promise<IntegrationRow | null> {
        const rv = new RunView();
        const escaped = EscapeSQLString(nameOrId.trim());
        const res = await rv.RunView<IntegrationRow>({
            EntityName: 'MJ: Integrations',
            ExtraFilter: `Name='${escaped}'`,
            Fields: ['ID', 'Name'],
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
        }, contextUser);
        if (res.Success && res.Results.length > 0) {
            return res.Results[0];
        }

        const allRes = await rv.RunView<IntegrationRow>({
            EntityName: 'MJ: Integrations',
            Fields: ['ID', 'Name'],
            ResultType: 'simple',
            IgnoreMaxRows: true,
        }, contextUser);
        if (!allRes.Success) return null;
        return allRes.Results.find(
            r => UUIDsEqual(r.ID, nameOrId.trim()) || r.Name.toLowerCase() === nameOrId.trim().toLowerCase()
        ) ?? null;
    }

    private async loadSharedConnections(
        integrationID: string,
        contextUser: UserInfo
    ): Promise<LegacySharedConnectionInput[]> {
        const rv = new RunView();
        const res = await rv.RunView<CompanyIntegrationRow>({
            EntityName: 'MJ: Company Integrations',
            ExtraFilter: `IntegrationID='${EscapeSQLString(integrationID)}'`,
            OrderBy: 'Name ASC',
            Fields: ['ID', 'Name', 'InstanceCode', 'StorageMode', 'IsActive'],
            ResultType: 'simple',
            BypassCache: true,
            IgnoreMaxRows: true,
        }, contextUser);
        if (!res.Success) {
            throw new Error(`Failed to query MJ: Company Integrations: ${res.ErrorMessage || 'unknown error'}`);
        }
        return res.Results
            .filter(r => (r.StorageMode ?? 'Shared').trim() === 'Shared')
            .map(r => ({
                ID: r.ID,
                Name: r.Name || r.ID,
                InstanceCode: r.InstanceCode ?? null,
                StorageMode: r.StorageMode ?? 'Shared',
                IsActive: r.IsActive,
            }));
    }

    private async loadMappedTablesInSchema(
        companyIntegrationIDs: string[],
        derivedSchema: string,
        provider: DatabaseProviderBase,
        contextUser: UserInfo
    ): Promise<LegacySharedTableInput[]> {
        if (companyIntegrationIDs.length === 0) return [];
        const idList = companyIntegrationIDs.map(id => `'${EscapeSQLString(id)}'`).join(',');
        const rv = new RunView();
        const mapsRes = await rv.RunView<EntityMapRow>({
            EntityName: 'MJ: Company Integration Entity Maps',
            ExtraFilter: `CompanyIntegrationID IN (${idList}) AND Status='Active'`,
            Fields: ['CompanyIntegrationID', 'EntityID'],
            ResultType: 'simple',
            BypassCache: true,
            IgnoreMaxRows: true,
        }, contextUser);
        if (!mapsRes.Success) {
            throw new Error(`Failed to query MJ: Company Integration Entity Maps: ${mapsRes.ErrorMessage || 'unknown error'}`);
        }

        const seenEntityIDs = new Set<string>();
        const tables: LegacySharedTableInput[] = [];
        for (const row of mapsRes.Results) {
            if (!row.EntityID) continue;
            const lowerID = row.EntityID.toLowerCase();
            if (seenEntityIDs.has(lowerID)) continue;
            seenEntityIDs.add(lowerID);

            const entity = provider.EntityByID(row.EntityID);
            if (!entity) continue;
            if (entity.SchemaName.toLowerCase() !== derivedSchema.toLowerCase()) continue;

            tables.push({
                EntityID: entity.ID,
                EntityName: entity.Name,
                SchemaName: entity.SchemaName,
                TableName: entity.BaseTable,
                PrimaryKeyFields: entity.PrimaryKeys.map(pk => pk.Name),
                HasInstanceCodeColumn: entity.Fields.some(
                    f => !f.IsVirtual && f.Name.toLowerCase() === '__mj_integration_instancecode'
                ),
            });
        }
        return tables.sort((a, b) => a.TableName.localeCompare(b.TableName));
    }
}
