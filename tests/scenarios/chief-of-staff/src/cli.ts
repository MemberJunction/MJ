import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import sql from 'mssql';
import { Metadata, SetProvider } from '@memberjunction/core';
import { SQLServerDataProvider, SQLServerProviderConfigData } from '@memberjunction/sqlserver-dataprovider';
import { UserCache } from '@memberjunction/generic-database-provider';
import '@memberjunction/server-bootstrap';
import '@memberjunction/server-bootstrap/mj-class-registrations';
import { ParseScenarioCliArgs, ValidateScenarioDatabaseGuard } from './cli-options';
import { RunChiefOfStaffCeoScenario } from './scenario-runner';
import type { ScenarioRunConfig } from './types';

async function main(): Promise<void> {
    const initialArgs = ParseScenarioCliArgs(process.argv.slice(2));
    const envFile = initialArgs.envPath ?? path.resolve(process.cwd(), '.env');
    if (fs.existsSync(envFile)) {
        dotenv.config({ path: envFile, override: Boolean(initialArgs.envPath) });
    }
    // Re-parse after loading --env file so COS_SCENARIO_* defaults from the specified env file apply
    const cli = ParseScenarioCliArgs(process.argv.slice(2));

    if (!cli.ceoEmail) {
        throw new Error(
            'Missing CEO user email. Pass --ceo-email <email> or set COS_SCENARIO_CEO_EMAIL in your environment.'
        );
    }

    const dbHost = process.env['DB_HOST'] ?? 'localhost';
    const dbPort = Number(process.env['DB_PORT'] ?? '1433');
    const dbDatabase = ValidateScenarioDatabaseGuard(process.env['DB_DATABASE'], cli.confirmDb);
    const dbUser = process.env['DB_USERNAME'];
    const dbPassword = process.env['DB_PASSWORD'];

    if (!dbUser || !dbPassword) {
        throw new Error(
            'Missing required DB_USERNAME or DB_PASSWORD environment variables.'
        );
    }

    const pool = new sql.ConnectionPool({
        server: dbHost,
        port: dbPort,
        database: dbDatabase,
        user: dbUser,
        password: dbPassword,
        options: {
            encrypt: process.env['DB_ENCRYPT'] === 'true',
            trustServerCertificate: process.env['DB_TRUST_SERVER_CERTIFICATE'] !== 'false',
        },
        requestTimeout: 120000,
        connectionTimeout: 30000,
    });
    await pool.connect();

    try {
        const provider = new SQLServerDataProvider();
        const providerConfig = new SQLServerProviderConfigData(pool, '__mj');
        await provider.Config(providerConfig);
        SetProvider(provider);
        await UserCache.Instance.Refresh(provider);

        const adminUser =
            UserCache.Instance.GetSystemUser() ??
            UserCache.Instance.Users.find((u) => u.Type === 'Owner') ??
            null;
        if (!adminUser) {
            throw new Error(
                'Could not resolve a System or Owner administrative MemberJunction user from UserCache. Refusing to fall back to an arbitrary non-admin user.'
            );
        }

        // Align Day 21 with today (UTC) so all 21 simulated days fall cleanly inside recent lookback windows
        const now = new Date();
        const msPerDay = 24 * 60 * 60 * 1000;
        const baseDateUtc = new Date(now.getTime() - 20 * msPerDay);
        baseDateUtc.setUTCHours(12, 0, 0, 0);

        const config: ScenarioRunConfig = {
            ceoEmail: cli.ceoEmail,
            baseDateUtc,
            mockCommDir: cli.mockCommDir,
            markdownReportPath: cli.markdownReportPath,
            jsonReportPath: cli.jsonReportPath,
            keepData: cli.keepData,
            maxResearchRunCostUSD: cli.maxResearchRunCostUSD,
            maxDailyResearchCostUSD: cli.maxDailyResearchCostUSD,
        };

        // Ensure global Metadata.Provider matches our live SQLServerDataProvider
        Metadata.Provider = provider;

        const summary = await RunChiefOfStaffCeoScenario(provider, adminUser, config);
        if (summary.failedCount > 0) {
            process.exitCode = 1;
        }
    } finally {
        await pool.close();
    }
}

const isDirectExecution =
    typeof process.argv[1] === 'string' &&
    path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
    main().catch((err) => {
        console.error('[cos-ceo-scenario] Fatal error:', err);
        process.exit(1);
    });
}
