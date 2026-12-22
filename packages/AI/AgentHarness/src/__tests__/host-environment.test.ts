import { describe, expect, it } from 'vitest';
import {
    BuildHostEnvironment,
    DOCKER_CLI_ENV_ALLOWLIST,
    IsValidEnvName,
    LOCAL_HARNESS_ENV_ALLOWLIST,
} from '../sandbox/HostEnvironment.js';

describe('HostEnvironment', () => {
    it('strips non-allowlisted secrets when building DOCKER_CLI_ENV_ALLOWLIST', () => {
        const source: NodeJS.ProcessEnv = {
            PATH: '/usr/local/bin:/usr/bin',
            HOME: '/Users/dev',
            DOCKER_HOST: 'unix:///var/run/docker.sock',
            DB_PASSWORD: 'super-secret-db-password',
            AI_VENDOR_API_KEY__ANTHROPIC: 'sk-ant-123',
            MJ_PLANTED_SECRET: 'leaked',
        };

        const env = BuildHostEnvironment(DOCKER_CLI_ENV_ALLOWLIST, source);
        expect(env).toEqual({
            PATH: '/usr/local/bin:/usr/bin',
            HOME: '/Users/dev',
            DOCKER_HOST: 'unix:///var/run/docker.sock',
        });
        expect(env.DB_PASSWORD).toBeUndefined();
        expect(env.AI_VENDOR_API_KEY__ANTHROPIC).toBeUndefined();
        expect(env.MJ_PLANTED_SECRET).toBeUndefined();
    });

    it('keeps local CLI auth variables in LOCAL_HARNESS_ENV_ALLOWLIST and strips secrets', () => {
        const source: NodeJS.ProcessEnv = {
            PATH: '/usr/bin',
            HOME: '/Users/dev',
            XDG_CONFIG_HOME: '/Users/dev/.config',
            SQL_PASSWORD: 'secret',
            OPENAI_API_KEY: 'sk-openai-secret',
        };

        const env = BuildHostEnvironment(LOCAL_HARNESS_ENV_ALLOWLIST, source);
        expect(env).toEqual({
            PATH: '/usr/bin',
            HOME: '/Users/dev',
            XDG_CONFIG_HOME: '/Users/dev/.config',
        });
    });

    it('validates legal environment variable names', () => {
        expect(IsValidEnvName('ANTHROPIC_API_KEY')).toBe(true);
        expect(IsValidEnvName('_PRIVATE_1')).toBe(true);
        expect(IsValidEnvName('BAD=NAME')).toBe(false);
        expect(IsValidEnvName('1LEADING_DIGIT')).toBe(false);
        expect(IsValidEnvName('WITH SPACE')).toBe(false);
        expect(IsValidEnvName('')).toBe(false);
    });
});
