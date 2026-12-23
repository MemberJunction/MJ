/**
 * The SQL Server provider settings the MCP server starts with.
 */
import type sql from 'mssql';
import { z } from 'zod';
import { SQLServerProviderConfigData } from '@memberjunction/sqlserver-dataprovider';

/**
 * The parts of `mj.config.cjs`'s `rlsEnforcement` block that decide which entities the database
 * protects itself. The same block, names and defaults MJAPI reads, so both processes agree.
 */
export const RLSEnforcementSettingSchema = z.object({
    mode: z.enum(['off', 'sensitive', 'all']).default('sensitive'),
    entityOverrides: z.record(z.string(), z.enum(['on', 'off'])).optional(),
    allowBootstrapEntities: z.boolean().default(false),
}).default({ mode: 'sensitive', allowBootstrapEntities: false });

/** The parsed `rlsEnforcement` setting. */
export type RLSEnforcementSetting = z.infer<typeof RLSEnforcementSettingSchema>;

/**
 * Builds the provider settings, with native row-level security turned on as configured. Without it
 * the provider never tells the database who is asking, and the database then returns no rows from
 * a protected table (`MJ: Files`, `MJ: Conversations`) to anyone, with no error.
 */
export function BuildProviderConfig(
    pool: sql.ConnectionPool, coreSchema: string, rlsEnforcement: RLSEnforcementSetting
): SQLServerProviderConfigData {
    const providerConfig = new SQLServerProviderConfigData(pool, coreSchema);
    providerConfig.RLSEnforcementRolloutConfig = {
        Mode: rlsEnforcement.mode,
        EntityOverrides: rlsEnforcement.entityOverrides,
        AllowBootstrapEntities: rlsEnforcement.allowBootstrapEntities,
    };
    return providerConfig;
}
