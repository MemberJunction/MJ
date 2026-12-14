import { LocalCacheManager, LogError, LogStatus, SetProvider, StartupManager, StartupOptions } from "@memberjunction/core";
import { SQLServerDataProvider } from "./SQLServerDataProvider";
import { SQLServerProviderConfigData } from "./types";
import sql from 'mssql';
import { UserCache, GetServerPrincipal } from "@memberjunction/generic-database-provider";


/**
 * Sets up the SQL Server provider and runs MJ startup.
 *
 * @param config - Provider configuration (connection pool, schema, refresh interval)
 * @param startupOptions - Optional startup mode/filter forwarded to StartupManager.Startup().
 *   Omitted ⇒ 'full' mode (pre-change behavior: all registered engines pre-warm). Entry points
 *   should resolve the mode via ResolveStartupMode() so the MJ_STARTUP_MODE/config precedence
 *   chain behaves identically everywhere.
 */
export async function SetupSQLServerClient(config: SQLServerProviderConfigData, startupOptions?: StartupOptions): Promise<SQLServerDataProvider> {
    try {
        // Set the provider for all entities to be SQL Server in this project, can use a different provider in other situations....
        const pool: sql.ConnectionPool = config.ConnectionPool;
        if (pool.connected) {
            const provider = new SQLServerDataProvider();
            if (config.LocalStorageProvider) {
                provider.SetLocalStorageProvider(config.LocalStorageProvider);
            }
            if (startupOptions?.cacheManagerConfig) {
                await LocalCacheManager.Instance.Initialize(provider.LocalStorageProvider, startupOptions.cacheManagerConfig);
            }
            await provider.Config(config);
            if (config.RLSEnforcementRolloutConfig) {
                provider.ConfigureRLSEnforcementRollout(config.RLSEnforcementRolloutConfig);
            }

            // BaseEntity + Metadata share the same provider instance
            SetProvider(provider);

            // now setup the user cache
            // CheckRefreshIntervalSeconds is in SECONDS; UserCache.Refresh expects MILLISECONDS -> convert.
            await UserCache.Instance.Refresh(provider, config.CheckRefreshIntervalSeconds * 1000);

            if (config.CheckRefreshIntervalSeconds && config.CheckRefreshIntervalSeconds > 0) {
                // Start a timer to check for refreshes
                setInterval(async () => {
                    try {
                        await provider.RefreshIfNeeded();
                    }
                    catch (e) {
                        LogError("Error in CheckForRefreshes", e)
                    }
                }, config.CheckRefreshIntervalSeconds * 1000)
            }

            // Active system user, else lowest-ID active Owner (User.Type is NCHAR-padded, so the
            // shared ladder compares it trimmed).
            const startupUser = GetServerPrincipal() ?? undefined;
            await StartupManager.Instance.Startup(false, startupUser, provider, startupOptions);
    
            return provider;
        }
        else {
            //pool is not connected, so wait for it
            LogStatus("Connection pool is not connected, we're going to wait for it...")
            await pool.connect();
            if (pool.connected)
                return SetupSQLServerClient(config, startupOptions) // one time recursive call since we're now connected
            else
                throw new Error("Failed to connect to database"); // don't do recursive call here as it would go on forever
        }
    }
    catch (e) {
        const errorMessage = e instanceof Error ? e.message : String(e);
        const errorStack = e instanceof Error ? e.stack : '';
        LogError(`Error in setupSQLServerClient: ${errorMessage}\n${errorStack}`);
        throw e; // Re-throw so caller knows about the failure
    }
}

/** @deprecated Use {@link SetupSQLServerClient}. */
export async function setupSQLServerClient(config: SQLServerProviderConfigData, startupOptions?: StartupOptions): Promise<SQLServerDataProvider> {
    return SetupSQLServerClient(config, startupOptions);
}
