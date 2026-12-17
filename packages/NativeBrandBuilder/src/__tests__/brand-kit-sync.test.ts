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

    it('syncs over live HTTP from GET /auth/login-screen and optional GraphQL MJBrandKit', async () => {
        const requestsSeen: string[] = [];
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
                        },
                        Logos: {
                            lightMarkURL: 'https://cdn.acme-assoc.org/mark-light.png',
                        },
                    })
                );
                return;
            }
            if (req.method === 'POST' && req.url === '/graphql') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(
                    JSON.stringify({
                        data: {
                            MJBrandKit: {
                                ID: '11111111-1111-1111-1111-111111111111',
                                Name: 'Acme Kit',
                                Configuration: JSON.stringify({
                                    Style: {
                                        Palette: [{ Name: 'Tertiary', Value: '#065F46' }],
                                    },
                                }),
                            },
                        },
                    })
                );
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
    });
});
