/**
 * Unit tests for AICLI config
 */

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';

const mockSearch = vi.fn();

// Mock cosmiconfig
vi.mock('cosmiconfig', () => ({
    cosmiconfig: () => ({
        search: (...args: unknown[]) => mockSearch(...args),
    }),
}));

// Mock dotenv
vi.mock('dotenv', () => ({
    default: { config: vi.fn() },
}));

import type { AICliConfig } from '../config';

describe('AICliConfig', () => {
    it('should accept a full config object', () => {
        const config: AICliConfig = {
            dbPlatform: 'postgresql',
            dbHost: 'localhost',
            dbDatabase: 'testdb',
            dbPort: 5432,
            dbUsername: 'mj_runtime',
            dbPassword: 'password',
            coreSchema: '__mj',
            aiSettings: {
                defaultTimeout: 30000,
                outputFormat: 'json',
                logLevel: 'debug',
                enableChat: true,
                chatHistoryLimit: 50,
            },
        };
        expect(config.dbPlatform).toBe('postgresql');
        expect(config.dbHost).toBe('localhost');
        expect(config.aiSettings?.outputFormat).toBe('json');
    });

    it('should accept a minimal config object', () => {
        const config: AICliConfig = {};
        expect(config.dbHost).toBeUndefined();
        expect(config.aiSettings).toBeUndefined();
    });

    it('should accept partial aiSettings', () => {
        const config: AICliConfig = {
            aiSettings: {
                outputFormat: 'compact',
            },
        };
        expect(config.aiSettings?.outputFormat).toBe('compact');
        expect(config.aiSettings?.defaultTimeout).toBeUndefined();
    });
});

describe('LoadAIConfig', () => {
    const savedEnv: Record<string, string | undefined> = {};
    const envKeys = [
        'DB_PLATFORM',
        'DB_HOST',
        'DB_PORT',
        'DB_DATABASE',
        'DB_USERNAME',
        'DB_USER',
        'DB_PASSWORD',
        'CODEGEN_DB_USERNAME',
        'CODEGEN_DB_PASSWORD',
        'MJ_CORE_SCHEMA',
        'DB_ENCRYPT',
        'DB_TRUST_SERVER_CERTIFICATE',
    ];

    // The first import loads the database provider package, which takes longer than a test's own timeout allows.
    beforeAll(async () => {
        await import('../config');
    }, 120_000);

    beforeEach(() => {
        mockSearch.mockReset();
        for (const key of envKeys) {
            savedEnv[key] = process.env[key];
            delete process.env[key];
        }
    });

    afterEach(() => {
        for (const key of envKeys) {
            if (savedEnv[key] === undefined) {
                delete process.env[key];
            } else {
                process.env[key] = savedEnv[key];
            }
        }
    });

    it('should throw when no config found', async () => {
        mockSearch.mockResolvedValue(null);
        const { LoadAIConfig } = await import('../config');
        await expect(LoadAIConfig()).rejects.toThrow('No mj.config.cjs configuration found');
    });

    it('resolves dbPlatform from DB_PLATFORM=postgresql and defaults dbPort to 5432', async () => {
        process.env.DB_PLATFORM = 'postgresql';
        process.env.DB_HOST = '127.0.0.1';
        process.env.DB_DATABASE = 'mj_pg';
        process.env.DB_USERNAME = 'mj_runtime';
        process.env.DB_PASSWORD = 'runtime-secret';
        mockSearch.mockResolvedValue({ config: {}, filepath: '/tmp/mj.config.cjs' });

        const { LoadAIConfig } = await import('../config');
        const cfg = await LoadAIConfig();

        expect(cfg.dbPlatform).toBe('postgresql');
        expect(cfg.dbPort).toBe(5432);
        expect(cfg.dbUsername).toBe('mj_runtime');
        expect(cfg.dbPassword).toBe('runtime-secret');
    });

    it('prefers DB_USERNAME/DB_PASSWORD over CODEGEN_DB_* and falls back to codeGenLogin when runtime creds are absent', async () => {
        process.env.DB_DATABASE = 'mj_db';
        process.env.DB_USERNAME = 'runtime_user';
        process.env.DB_PASSWORD = 'runtime_pass';
        process.env.CODEGEN_DB_USERNAME = 'codegen_user';
        process.env.CODEGEN_DB_PASSWORD = 'codegen_pass';
        mockSearch.mockResolvedValue({
            config: { codeGenLogin: 'cfg_codegen_user', codeGenPassword: 'cfg_codegen_pass' },
            filepath: '/tmp/mj.config.cjs',
        });

        const { LoadAIConfig } = await import('../config');
        const runtimeCfg = await LoadAIConfig();
        expect(runtimeCfg.dbUsername).toBe('runtime_user');
        expect(runtimeCfg.dbPassword).toBe('runtime_pass');

        delete process.env.DB_USERNAME;
        delete process.env.DB_PASSWORD;
        const fallbackCfg = await LoadAIConfig();
        expect(fallbackCfg.dbUsername).toBe('cfg_codegen_user');
        expect(fallbackCfg.dbPassword).toBe('cfg_codegen_pass');
    });

    it('does not pair DB_PASSWORD with the CodeGen username', async () => {
        process.env.DB_PASSWORD = 'runtime_pw';
        process.env.CODEGEN_DB_USERNAME = 'codegen_user';
        process.env.CODEGEN_DB_PASSWORD = 'codegen_pw';
        mockSearch.mockResolvedValue({ config: {}, filepath: '/tmp/mj.config.cjs' });

        const { LoadAIConfig } = await import('../config');
        const cfg = await LoadAIConfig();

        expect(cfg.dbUsername).toBe('');
        expect(cfg.dbPassword).toBe('runtime_pw');
    });

    it.each([
        { name: 'config strings', config: { dbEncrypt: 'N', dbTrustServerCertificate: 'N' }, env: {} },
        { name: 'environment variables', config: {}, env: { DB_ENCRYPT: 'false', DB_TRUST_SERVER_CERTIFICATE: 'false' } },
    ])('reads the SQL Server TLS settings from $name as booleans', async ({ config, env }) => {
        Object.assign(process.env, env);
        mockSearch.mockResolvedValue({ config, filepath: '/tmp/mj.config.cjs' });

        const { LoadAIConfig } = await import('../config');
        const cfg = await LoadAIConfig();

        expect(cfg.dbEncrypt).toBe(false);
        expect(cfg.dbTrustServerCertificate).toBe(false);
    });
});
