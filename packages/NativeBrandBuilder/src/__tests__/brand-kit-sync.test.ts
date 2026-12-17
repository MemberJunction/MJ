import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { LoadNativeBrandConfigFromFile } from '../BrandAppSchema.js';
import {
    ApplyBrandKitPayloadToConfig,
    NormalizeApiBaseUrl,
    SyncBrandKitFromApi,
} from '../BrandKitSync.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(here, '..', '..');
const exampleConfigPath = path.join(pkgRoot, 'examples', 'acme-member-hub', 'brand-app.config.json');

const tempDirs: string[] = [];
const openServers: http.Server[] = [];

afterEach(async () => {
    while (openServers.length > 0) {
        const srv = openServers.pop();
        if (srv) {
            await new Promise<void>((resolveClose) => srv.close(() => resolveClose()));
        }
    }
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop();
        if (dir) {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    }
});

describe('BrandKitSync (GET /auth/login-screen + optional MJ: Brand Kits GraphQL)', () => {
    it('normalizes MJAPI base URLs stripping trailing slashes and /graphql', () => {
        expect(NormalizeApiBaseUrl('https://api.acme-assoc.org/graphql/')).toBe('https://api.acme-assoc.org');
        expect(NormalizeApiBaseUrl('https://api.acme-assoc.org/')).toBe('https://api.acme-assoc.org');
        expect(() => NormalizeApiBaseUrl('ftp://api.acme-assoc.org')).toThrow(/http:\/\/ or https:\/\//);
    });

    it('merges login-screen seeds and logos purely while preserving unrelated brand fields', () => {
        const loaded = LoadNativeBrandConfigFromFile(exampleConfigPath);
        const merged = ApplyBrandKitPayloadToConfig(loaded.Config, {
            DisplayName: 'Acme Member Hub',
            Seeds: {
                primary: '#1E3A8A',
                accent: '#F59E0B',
                radius: 12,
                fontFamily: 'Inter, system-ui, sans-serif',
            },
            Logos: {
                lightMarkURL: 'https://cdn.acme-assoc.org/logo-light.svg',
                darkMarkURL: 'https://cdn.acme-assoc.org/logo-dark.svg',
            },
        });

        expect(merged.Config.themeFallback.primary).toBe('#1E3A8A');
        expect(merged.Config.themeFallback.accent).toBe('#F59E0B');
        expect(merged.Config.themeFallback.radius).toBe(12);
        expect(merged.Config.themeFallback.fontFamily).toBe('Inter, system-ui, sans-serif');
        expect(merged.Config.assets.logos?.lightMarkURL).toBe('https://cdn.acme-assoc.org/logo-light.svg');
        expect(merged.Config.assets.logos?.darkMarkURL).toBe('https://cdn.acme-assoc.org/logo-dark.svg');
        expect(merged.Config.identity.ios.bundleIdentifier).toBe('org.acmeassoc.members');
        expect(merged.UpdatedFields).toContain('themeFallback.primary');
        expect(merged.UpdatedFields).toContain('assets.logos.lightMarkURL');
    });

    it('syncs over live HTTP from GET /auth/login-screen and MJServer GetEntityRecord (MJ: Brand Kits + Versions)', async () => {
        const requestsSeen: string[] = [];
        const gqlEntitiesRequested: string[] = [];
        const server = http.createServer((req, res) => {
            requestsSeen.push(`${req.method} ${req.url}`);
            if (req.method === 'GET' && req.url?.startsWith('/auth/login-screen')) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(
                    JSON.stringify({
                        DisplayName: 'Acme Member Hub',
                        ThemeName: 'Acme Primary',
                        Seeds: {
                            primary: '#0B3D5C',
                            accent: '#D97706',
                            radius: 14,
                            fontFamily: 'Inter; } body { display: none',
                        },
                        Logos: {
                            lightMarkURL: 'https://cdn.acme-assoc.org/mark-light.png',
                        },
                    })
                );
                return;
            }
            if (req.method === 'POST' && req.url === '/graphql') {
                const chunks: Buffer[] = [];
                req.on('data', (chunk: Buffer) => chunks.push(chunk));
                req.on('end', () => {
                    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
                        query: string;
                        variables?: { EntityName?: string };
                    };
                    const entityName = body.variables?.EntityName ?? '';
                    gqlEntitiesRequested.push(entityName);
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    if (entityName === 'MJ: Brand Kits') {
                        res.end(
                            JSON.stringify({
                                data: {
                                    GetEntityRecord: {
                                        EntityID: 'brand-kits-entity-id',
                                        EntityName: 'MJ: Brand Kits',
                                        Data: JSON.stringify({
                                            ID: '11111111-1111-1111-1111-111111111111',
                                            Name: 'Acme Kit',
                                            CurrentPublishedVersionID: '22222222-2222-2222-2222-222222222222',
                                            Style: JSON.stringify({
                                                Palette: [{ Name: 'Tertiary', Value: '#065F46' }],
                                            }),
                                            Configuration: JSON.stringify({
                                                WebTokens: { BorderRadiusPx: 12 },
                                            }),
                                        }),
                                    },
                                },
                            })
                        );
                        return;
                    }
                    if (entityName === 'MJ: Brand Kit Versions') {
                        res.end(
                            JSON.stringify({
                                data: {
                                    GetEntityRecord: {
                                        EntityID: 'brand-kit-versions-entity-id',
                                        EntityName: 'MJ: Brand Kit Versions',
                                        Data: JSON.stringify({
                                            ID: '22222222-2222-2222-2222-222222222222',
                                            VersionNumber: 3,
                                            Configuration: JSON.stringify({
                                                Style: {
                                                    Palette: [{ Name: 'Tertiary', Value: '#065F46' }],
                                                },
                                                WebTokens: { BorderRadiusPx: 12 },
                                            }),
                                            AssetSnapshot: JSON.stringify([
                                                {
                                                    AssetID: 'a1',
                                                    FileID: 'f1',
                                                    Name: 'Acme Mark',
                                                    AssetType: 'Logomark',
                                                    IsPrimary: true,
                                                    PublicURL: 'https://cdn.acme-assoc.org/kit-mark.svg',
                                                },
                                            ]),
                                        }),
                                    },
                                },
                            })
                        );
                        return;
                    }
                    res.end(JSON.stringify({ data: { GetEntityRecord: null } }));
                });
                return;
            }
            res.writeHead(404);
            res.end();
        });
        openServers.push(server);

        await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', () => resolveListen()));
        const addr = server.address();
        if (!addr || typeof addr === 'string') {
            throw new Error('Failed to bind local mock HTTP server');
        }
        const baseUrl = `http://127.0.0.1:${addr.port}/graphql`;

        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-brand-sync-'));
        tempDirs.push(tempDir);
        const configCopy = path.join(tempDir, 'brand-app.config.json');
        const original = JSON.parse(fs.readFileSync(exampleConfigPath, 'utf8')) as Record<string, unknown>;
        original.brandKitId = '11111111-1111-1111-1111-111111111111';
        fs.writeFileSync(configCopy, `${JSON.stringify(original, null, 2)}\n`, 'utf8');

        const dryRes = await SyncBrandKitFromApi({
            ConfigPath: configCopy,
            ApiUrl: baseUrl,
            AuthToken: 'test-token',
            DryRun: true,
        });
        expect(dryRes.WrittenPath).toBeNull();
        expect(dryRes.UpdatedConfig.themeFallback.primary).toBe('#0B3D5C');
        expect(dryRes.UpdatedConfig.themeFallback.tertiary).toBe('#065f46');
        // Malicious CSS-breaking fontFamily from /auth/login-screen is dropped
        expect(dryRes.UpdatedConfig.themeFallback.fontFamily).toBeUndefined();

        const outPath = path.join(tempDir, 'synced.config.json');
        const writeRes = await SyncBrandKitFromApi({
            ConfigPath: configCopy,
            ApiUrl: baseUrl,
            AuthToken: 'test-token',
            OutputPath: outPath,
        });
        expect(writeRes.WrittenPath).toBe(outPath);
        const persisted = LoadNativeBrandConfigFromFile(outPath);
        expect(persisted.Config.themeFallback.primary).toBe('#0B3D5C');
        expect(persisted.Config.themeFallback.radius).toBe(14);
        expect(persisted.Config.assets.logos?.lightMarkURL).toBe('https://cdn.acme-assoc.org/mark-light.png');
        expect(requestsSeen).toContain('GET /auth/login-screen?appSlug=acme-member-hub');
        expect(requestsSeen).toContain('POST /graphql');
        expect(gqlEntitiesRequested).toContain('MJ: Brand Kits');
        expect(gqlEntitiesRequested).toContain('MJ: Brand Kit Versions');
    });

    it('queries MJServer GetEntityRecord for MJ: Brand Kits instead of non-existent MJBrandKit root field', async () => {
        let postedQuery = '';
        await expect(
            SyncBrandKitFromApi({
                ConfigPath: exampleConfigPath,
                ApiUrl: 'https://api.acme-assoc.org',
                BrandKitId: '11111111-1111-1111-1111-111111111111',
                AuthToken: 'jwt-token',
                DryRun: true,
                FetchFn: async (url, init) => {
                    if (url.includes('/auth/login-screen')) {
                        return new Response(JSON.stringify({}), { status: 200 });
                    }
                    const body = JSON.parse(String(init?.body)) as { query: string };
                    postedQuery = body.query;
                    if (postedQuery.includes('MJBrandKit(')) {
                        return new Response(
                            JSON.stringify({ errors: [{ message: 'Cannot query field "MJBrandKit" on type "Query".' }] }),
                            { status: 400 }
                        );
                    }
                    return new Response(
                        JSON.stringify({
                            data: {
                                GetEntityRecord: {
                                    Record: {
                                        ID: '11111111-1111-1111-1111-111111111111',
                                        Style: JSON.stringify({ Palette: [{ Name: 'Primary', Value: '#123456' }] }),
                                    },
                                },
                            },
                        }),
                        { status: 200 }
                    );
                },
            })
        ).resolves.toMatchObject({ UpdatedFields: expect.arrayContaining(['themeFallback.primary']) });
        expect(postedQuery).toContain('GetEntityRecord');
    });

    it('surfaces explicit GraphQL errors and blocks cleartext non-loopback http:// bearer token transmission', async () => {
        await expect(
            SyncBrandKitFromApi({
                ConfigPath: exampleConfigPath,
                ApiUrl: 'http://api.acme-assoc.org',
                BrandKitId: '11111111-1111-1111-1111-111111111111',
                AuthToken: 'secret-jwt',
                DryRun: true,
                FetchFn: async () => new Response(JSON.stringify({}), { status: 200 }),
            })
        ).rejects.toThrow(/cleartext/i);

        await expect(
            SyncBrandKitFromApi({
                ConfigPath: exampleConfigPath,
                ApiUrl: 'https://api.acme-assoc.org',
                BrandKitId: '11111111-1111-1111-1111-111111111111',
                AuthToken: 'expired-jwt',
                DryRun: true,
                FetchFn: async (url) => {
                    if (url.includes('/auth/login-screen')) {
                        return new Response(JSON.stringify({}), { status: 200 });
                    }
                    return new Response(
                        JSON.stringify({ errors: [{ message: 'Unauthorized: invalid JWT token' }] }),
                        { status: 401 }
                    );
                },
            })
        ).rejects.toThrow(/Unauthorized: invalid JWT token/);
    });
});
