import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    AssertAuth0Configured,
    AssertMsalConfigured,
    DEFAULT_AUTH0_SCOPES,
    DEFAULT_MJ_API_PORT,
    DEFAULT_MSAL_SCOPES,
    IsAuth0Configured,
    IsMsalConfigured,
    ResolveMobileEnv,
} from '@/config/env';

describe('Mobile environment configuration (env.ts)', () => {
    it('contains zero hardcoded Auth0 domains, MSAL UUIDs, or :4001 URLs in source', () => {
        const envSource = readFileSync(resolve(__dirname, '../config/env.ts'), 'utf8');
        expect(envSource).not.toMatch(/auth0\.com/i);
        expect(envSource).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
        expect(envSource).not.toContain(':4001');
    });

    it('uses neutral local defaults on iOS and Android when env vars are unset', () => {
        const iosEnv = ResolveMobileEnv({}, 'ios');
        expect(iosEnv.graphqlUrl).toBe(`http://localhost:${DEFAULT_MJ_API_PORT}/graphql`);
        expect(iosEnv.graphqlWsUrl).toBe(`ws://localhost:${DEFAULT_MJ_API_PORT}/graphql`);
        expect(iosEnv.auth0Domain).toBe('');
        expect(iosEnv.auth0ClientId).toBe('');
        expect(iosEnv.auth0Scopes).toEqual(DEFAULT_AUTH0_SCOPES);
        expect(iosEnv.msalTenantId).toBe('');
        expect(iosEnv.msalClientId).toBe('');
        expect(iosEnv.msalAuthority).toBe('');
        expect(iosEnv.msalScopes).toEqual(DEFAULT_MSAL_SCOPES);
        expect(iosEnv.devAuthToken).toBe('');

        const androidEnv = ResolveMobileEnv({}, 'android');
        expect(androidEnv.graphqlUrl).toBe(`http://10.0.2.2:${DEFAULT_MJ_API_PORT}/graphql`);
        expect(androidEnv.graphqlWsUrl).toBe(`ws://10.0.2.2:${DEFAULT_MJ_API_PORT}/graphql`);
    });

    it('honors explicit EXPO_PUBLIC_MJ_GRAPHQL_URL and derives wss:// automatically', () => {
        const resolved = ResolveMobileEnv({
            EXPO_PUBLIC_MJ_GRAPHQL_URL: 'https://api.northstar-ops.example/graphql',
        });
        expect(resolved.graphqlUrl).toBe('https://api.northstar-ops.example/graphql');
        expect(resolved.graphqlWsUrl).toBe('wss://api.northstar-ops.example/graphql');
    });

    it('honors explicit EXPO_PUBLIC_MJ_GRAPHQL_WS_URL and host/port overrides', () => {
        const customWs = ResolveMobileEnv({
            EXPO_PUBLIC_MJ_GRAPHQL_URL: 'https://api.northstar-ops.example/graphql',
            EXPO_PUBLIC_MJ_GRAPHQL_WS_URL: 'wss://ws.northstar-ops.example/graphql',
        });
        expect(customWs.graphqlWsUrl).toBe('wss://ws.northstar-ops.example/graphql');

        const hostPort = ResolveMobileEnv({
            EXPO_PUBLIC_MJ_API_HOST: '192.168.1.50',
            EXPO_PUBLIC_MJ_API_PORT: '4050',
        });
        expect(hostPort.graphqlUrl).toBe('http://192.168.1.50:4050/graphql');
        expect(hostPort.graphqlWsUrl).toBe('ws://192.168.1.50:4050/graphql');
    });

    it('normalizes Auth0 domain and parses custom scopes', () => {
        const resolved = ResolveMobileEnv({
            EXPO_PUBLIC_AUTH0_DOMAIN: 'https://acme-member-hub.us.auth0.com/',
            EXPO_PUBLIC_AUTH0_CLIENT_ID: 'client-123',
            EXPO_PUBLIC_AUTH0_SCOPES: 'openid, profile email',
            EXPO_PUBLIC_MSAL_TENANT_ID: 'tenant-abc',
            EXPO_PUBLIC_MSAL_CLIENT_ID: 'msal-client-xyz',
        });
        expect(resolved.auth0Domain).toBe('acme-member-hub.us.auth0.com');
        expect(resolved.auth0ClientId).toBe('client-123');
        expect(resolved.auth0Scopes).toEqual(['openid', 'profile', 'email']);
        expect(resolved.msalAuthority).toBe('https://login.microsoftonline.com/tenant-abc');
        expect(IsAuth0Configured(resolved)).toBe(true);
        expect(IsMsalConfigured(resolved)).toBe(true);
        expect(() => AssertAuth0Configured(resolved)).not.toThrow();
        expect(() => AssertMsalConfigured(resolved)).not.toThrow();
    });

    it('reports unconfigured auth cleanly with actionable EXPO_PUBLIC_* error messages', () => {
        const empty = ResolveMobileEnv({});
        expect(IsAuth0Configured(empty)).toBe(false);
        expect(IsMsalConfigured(empty)).toBe(false);
        expect(() => AssertAuth0Configured(empty)).toThrow(/EXPO_PUBLIC_AUTH0_DOMAIN.*EXPO_PUBLIC_AUTH0_CLIENT_ID/);
        expect(() => AssertMsalConfigured(empty)).toThrow(/EXPO_PUBLIC_MSAL_TENANT_ID.*EXPO_PUBLIC_MSAL_CLIENT_ID/);
    });
});
