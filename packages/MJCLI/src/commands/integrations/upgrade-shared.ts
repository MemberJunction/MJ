import * as fs from 'node:fs';
import * as path from 'node:path';
import { Command, Flags } from '@oclif/core';
import chalk from 'chalk';
import { RunView, type DatabaseProviderBase, type UserInfo } from '@memberjunction/core';
import { DeriveIntegrationSchemaName } from '@memberjunction/core-entities';
import {
    BuildPipeKeyCheckSQL,
    BuildRecordMapCollisionCheckSQL,
    BuildSharedMultiInstanceUpgradePlan,
    ParseExplicitCodeMapEntries,
    UpdateAdditionalSchemaInfoForSharedUpgrade,
    type LegacySharedConnectionInput,
    type LegacySharedTableInput,
    type PrimaryKeyColumnMetadata,
    type UpgradeDatabasePlatform,
} from '@memberjunction/core-entities-server';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { GetRawConfig, GetValidatedConfig } from '../../config.js';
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
    IsActive: boolean | null;
}

interface EntityMapRow {
    CompanyIntegrationID: string;
    EntityID: string;
}

interface CollisionCheckRow {
    EntityID: string;
    EntityRecordID: string;
    ConnectionCount: number;
}

interface PipeKeyCheckRow {
    EntityID: string;
    EntityRecordID: string;
}

// Cap diagnostic samples printed in preflight error messages so CLI output stays readable.
const MAX_DIAGNOSTIC_SAMPLES = 10;

/**
 * CLI command: `mj integrations upgrade-shared`.
 *
 * Generates an idempotent, database-specific SQL upgrade script (and updates
 * `additionalSchemaInfo.json`) to upgrade legacy multi-connection Shared integration tables
 * from single-column natural keys to composite `(natural_pk, __mj_integration_InstanceCode)`
 * isolation in place without requiring a full re-sync.
 */
export default class IntegrationsUpgradeShared extends Command {
    static description =
        'Generate an in-place SQL script and additionalSchemaInfo update to upgrade legacy Shared integration tables to composite multi-instance keys';

    static examples = [
        '<%= config.bin %> integrations upgrade-shared --integration "Bill.com" --dry-run',
        '<%= config.bin %> integrations upgrade-shared --integration "Bill.com" --output ./upgrade-billcom-prod.sql --additional-schema-info ./config/additionalSchemaInfo.json --write-schema-info',
        '<%= config.bin %> integrations upgrade-shared --integration "Bill.com" --map "Bill.com - Alpha=alpha" --map "Bill.com - Beta=beta" --additional-schema-info ./config/additionalSchemaInfo.json --write-schema-info --output ./upgrade-billcom-prod.sql',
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
            description: 'File path to write the generated SQL script (prints SQL to stdout when omitted)',
        }),
        'additional-schema-info': Flags.string({
            description: 'Path to additionalSchemaInfo.json to update with composite PrimaryKey definitions (defaults to mj.config.cjs additionalSchemaInfo when set)',
        }),
        'write-schema-info': Flags.boolean({
            description: 'Write the updated additionalSchemaInfo.json file to disk (ignored when --dry-run is set)',
            default: false,
        }),
        'default-unmapped-code': Flags.string({
            description: 'Optional fallback InstanceCode for mirror-table rows that have no CompanyIntegrationRecordMap entry (must match an upgraded connection code)',
        }),
        'allow-key-collisions': Flags.boolean({
            description: 'Allow generating SQL even when multiple legacy connections map the same EntityRecordID (colliding connections will need a full sync afterward)',
            default: false,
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

            // Load ALL connections (including Per Instance) so their InstanceCodes are reserved
            // against the integration-wide unique index before assigning slugs to Shared connections.
            const allConnections = await this.loadAllConnections(integration.ID, contextUser);
            const sharedConnections = allConnections.filter(
                c => (c.StorageMode ?? 'Shared').trim() === 'Shared'
            );
            if (sharedConnections.length === 0) {
                this.error(`No Shared-mode CompanyIntegration rows found for integration '${integration.Name}'.`);
            }

            const derivedSchema = DeriveIntegrationSchemaName(integration.Name, null, 'Shared');
            const { tables, skippedExternalTables } = await this.loadMappedTablesInSchema(
                sharedConnections.map(c => c.ID),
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
                Connections: allConnections,
                Tables: tables,
                ExplicitCodeMap: parsedMaps.Map,
                DefaultUnmappedInstanceCode: flags['default-unmapped-code'] ?? null,
            });

            if (!plan.Valid) {
                const extraNote = skippedExternalTables.length > 0
                    ? `\n  (Skipped tables outside derived schema '${derivedSchema}': ${skippedExternalTables.join(', ')})`
                    : '';
                this.error(`Upgrade plan validation failed:\n  - ${plan.Errors.join('\n  - ')}${extraNote}`);
            }

            // Preflight data integrity checks on CompanyIntegrationRecordMap before writing SQL.
            await this.runPreflightRecordMapChecks(
                provider,
                platform,
                coreSchema,
                plan.TablesToUpgrade,
                plan.Connections,
                flags['allow-key-collisions'],
                contextUser
            );

            this.log(chalk.bold(`\nMulti-Instance Shared Upgrade Plan — ${integration.Name} (${platform})`));
            this.log(`Derived shared schema: ${plan.SchemaName}`);
            this.log(chalk.dim('Note: The generated SQL is specific to this database (embeds its EntityID and CompanyIntegrationID values).'));

            this.log(`\nConnections to upgrade (${plan.Connections.length}):`);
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
            if (skippedExternalTables.length > 0) {
                this.log(chalk.dim(`\nOutside derived schema '${derivedSchema}' (skipped): ${skippedExternalTables.join(', ')}`));
            }
            for (const w of plan.Warnings) {
                this.log(chalk.yellow(`\nWarning: ${w}`));
            }

            const configuredSchemaInfo = config.additionalSchemaInfo;
            const rawConfigInfo = GetRawConfig();
            let schemaInfoPath: string | null = null;
            if (flags['additional-schema-info']) {
                schemaInfoPath = path.resolve(flags['additional-schema-info']);
            } else if (typeof configuredSchemaInfo === 'string' && configuredSchemaInfo.trim().length > 0) {
                const baseDir = rawConfigInfo.configFilePath ? path.dirname(rawConfigInfo.configFilePath) : process.cwd();
                schemaInfoPath = path.resolve(baseDir, configuredSchemaInfo.trim());
            }

            let schemaInfoUpdate: { UpdatedJSON: string; ModifiedTables: string[] } | null = null;
            if (schemaInfoPath) {
                const existingJson = fs.existsSync(schemaInfoPath)
                    ? fs.readFileSync(schemaInfoPath, 'utf8')
                    : null;
                schemaInfoUpdate = UpdateAdditionalSchemaInfoForSharedUpgrade(existingJson, plan.TablesToUpgrade);
            } else {
                this.log(
                    chalk.yellow(
                        `\nWarning: No --additional-schema-info path provided (and none configured in mj.config.cjs). ` +
                        `Applying this SQL without updating additionalSchemaInfo.json and running 'mj codegen' leaves entity primary keys ` +
                        `as single-column keys while stamping InstanceCodes, which will cause syncs to fail with LEGACY_SHARED_TABLE_CONFLICT.`
                    )
                );
            }

            if (flags['dry-run'] || !flags.output) {
                this.log(chalk.bold('\n--- Generated SQL Script ---\n'));
                this.log(plan.SQL);
            } else {
                const outPath = path.resolve(flags.output);
                fs.mkdirSync(path.dirname(outPath), { recursive: true });
                fs.writeFileSync(outPath, plan.SQL, 'utf8');
                this.log(chalk.green(`\nWrote SQL script to ${outPath}`));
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
            this.log('  1. Review and apply the SQL script directly to this database (do not ship it to other environments).');
            this.log('  2. Check the Phase 6 RemainingNullRows output at the end of the script to verify no rows stayed NULL.');
            this.log('  3. Commit the updated additionalSchemaInfo.json and run `mj codegen` to register composite primary keys and regenerate views.');
        } finally {
            if (provider) {
                await CloseConnectionPool();
            }
        }
    }

    private async runPreflightRecordMapChecks(
        provider: DatabaseProviderBase,
        platform: UpgradeDatabasePlatform,
        coreSchema: string,
        tables: readonly LegacySharedTableInput[],
        connections: ReturnType<typeof BuildSharedMultiInstanceUpgradePlan>['Connections'],
        allowKeyCollisions: boolean,
        contextUser: UserInfo
    ): Promise<void> {
        if (typeof provider.ExecuteSQL !== 'function' || tables.length === 0 || connections.length === 0) {
            return;
        }
        const entityLabelById = new Map(tables.map(t => [t.EntityID.toLowerCase(), `${t.SchemaName}.${t.TableName}`]));

        // 1. Check for keys containing literal '|' characters that would break composite-key splitting.
        for (const table of tables) {
            const pipeSql = BuildPipeKeyCheckSQL(platform, coreSchema, table, connections);
            const pipeRows = await provider.ExecuteSQL<PipeKeyCheckRow>(
                pipeSql,
                undefined,
                { description: `Preflight pipe-character key check for ${table.SchemaName}.${table.TableName}`, ignoreLogging: true },
                contextUser
            );
            if (Array.isArray(pipeRows) && pipeRows.length > 0) {
                const samples = pipeRows.slice(0, MAX_DIAGNOSTIC_SAMPLES).map(r => `'${r.EntityRecordID}'`).join(', ');
                this.error(
                    `Cannot upgrade ${table.SchemaName}.${table.TableName}: found ${pipeRows.length}+ CompanyIntegrationRecordMap row(s) ` +
                    `whose EntityRecordID contains a literal pipe ('|') character (samples: ${samples}). ` +
                    `Composite primary keys use '|' as a delimiter, so these records would fail to load after upgrade.`
                );
            }
        }

        // 2. Check for colliding EntityRecordIDs mapped by > 1 upgraded Shared connection on the same table.
        if (connections.length > 1) {
            const collisionSql = BuildRecordMapCollisionCheckSQL(
                platform,
                coreSchema,
                tables.map(t => t.EntityID),
                connections.map(c => c.CompanyIntegrationID)
            );
            const collisionRows = await provider.ExecuteSQL<CollisionCheckRow>(
                collisionSql,
                undefined,
                { description: 'Preflight colliding EntityRecordID check for shared upgrade', ignoreLogging: true },
                contextUser
            );
            if (Array.isArray(collisionRows) && collisionRows.length > 0) {
                const samples = collisionRows
                    .slice(0, MAX_DIAGNOSTIC_SAMPLES)
                    .map(r => `${entityLabelById.get(String(r.EntityID).toLowerCase()) ?? r.EntityID}: '${r.EntityRecordID}' (${r.ConnectionCount} connections)`)
                    .join('; ');
                const msg =
                    `Found ${collisionRows.length}+ colliding EntityRecordID(s) mapped by multiple Shared connections (${samples}). ` +
                    `In a single-PK table only one row exists per colliding key, so Phase 2 can stamp it for only one connection ` +
                    `and its data may belong to another account. ALL colliding connections (including the connection whose row gets stamped) ` +
                    `must run a full sync afterward to ensure every account has its own accurate isolated rows.`;
                if (!allowKeyCollisions) {
                    this.error(`${msg} Re-run with --allow-key-collisions to proceed anyway.`);
                }
                this.log(chalk.yellow(`\nWarning: ${msg}`));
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

    private async loadAllConnections(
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
        return res.Results.map(r => ({
            ID: r.ID,
            Name: r.Name || r.ID,
            InstanceCode: r.InstanceCode ?? null,
            StorageMode: r.StorageMode ?? 'Shared',
            IsActive: r.IsActive,
        }));
    }

    private async loadMappedTablesInSchema(
        sharedCompanyIntegrationIDs: string[],
        derivedSchema: string,
        provider: DatabaseProviderBase,
        contextUser: UserInfo
    ): Promise<{ tables: LegacySharedTableInput[]; skippedExternalTables: string[] }> {
        if (sharedCompanyIntegrationIDs.length === 0) {
            return { tables: [], skippedExternalTables: [] };
        }
        const idList = sharedCompanyIntegrationIDs.map(id => `'${EscapeSQLString(id)}'`).join(',');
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

        const mappedCIsByEntity = new Map<string, Set<string>>();
        for (const row of mapsRes.Results) {
            if (!row.EntityID || !row.CompanyIntegrationID) continue;
            const lowerID = row.EntityID.toLowerCase();
            let set = mappedCIsByEntity.get(lowerID);
            if (!set) {
                set = new Set<string>();
                mappedCIsByEntity.set(lowerID, set);
            }
            set.add(row.CompanyIntegrationID);
        }

        const tables: LegacySharedTableInput[] = [];
        const skippedExternalTables: string[] = [];
        for (const [lowerEntityID, ciSet] of mappedCIsByEntity.entries()) {
            const firstRow = mapsRes.Results.find(r => r.EntityID?.toLowerCase() === lowerEntityID);
            const entity = firstRow ? provider.EntityByID(firstRow.EntityID) : undefined;
            if (!entity) continue;
            if (entity.SchemaName.toLowerCase() !== derivedSchema.toLowerCase()) {
                skippedExternalTables.push(`${entity.SchemaName}.${entity.BaseTable}`);
                continue;
            }

            const pkMeta: Record<string, PrimaryKeyColumnMetadata> = {};
            for (const pk of entity.PrimaryKeys) {
                pkMeta[pk.Name] = {
                    SqlType: pk.Type,
                    // EntityFieldInfo.Length is byte length on SQL Server (e.g., 510 for NVARCHAR(255)),
                    // whereas MaxLength is character length (0 for MAX columns where Length === -1).
                    MaxLength: pk.Length === -1 ? -1 : pk.MaxLength,
                };
            }

            tables.push({
                EntityID: entity.ID,
                EntityName: entity.Name,
                SchemaName: entity.SchemaName,
                TableName: entity.BaseTable,
                PrimaryKeyFields: entity.PrimaryKeys.map(pk => pk.Name),
                PrimaryKeyColumnMeta: pkMeta,
                HasInstanceCodeColumn: entity.Fields.some(
                    f => !f.IsVirtual && f.Name.toLowerCase() === '__mj_integration_instancecode'
                ),
                MappedCompanyIntegrationIDs: Array.from(ciSet),
            });
        }

        return {
            tables: tables.sort((a, b) => a.TableName.localeCompare(b.TableName)),
            skippedExternalTables: skippedExternalTables.sort(),
        };
    }
}
