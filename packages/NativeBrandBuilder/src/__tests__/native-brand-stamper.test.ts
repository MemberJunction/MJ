import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { LoadNativeBrandConfigFromFile, ValidateNativeBrandConfig } from '../BrandAppSchema.js';
import {
    BuildSafeDesktopRuntimeConfig,
    GenerateOpenAppsRegistrationsSource,
    StampNativeBrand,
} from '../NativeBrandStamper.js';
import { ParseMjNativeBrandArgs, RunMjNativeBrandCli } from '../cli.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(here, '..', '..');
const exampleConfigPath = path.join(pkgRoot, 'examples', 'acme-member-hub', 'brand-app.config.json');

const tempDirs: string[] = [];

afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop();
        if (dir) {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    }
});

describe('NativeBrandStamper & mj-native-brand CLI', () => {
    it('stamps all targets deterministically with OpenApp L3 manifests and zero-secret runtime fallback', () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-native-brand-stamp-'));
        tempDirs.push(outDir);

        const loaded = LoadNativeBrandConfigFromFile(exampleConfigPath);
        const result = StampNativeBrand({
            ConfigSource: {
                ...loaded.Config,
                openApps: [
                    {
                        packageName: '@acme-assoc/ng-member-directory',
                        moduleName: 'MemberDirectoryModule',
                        displayName: 'Member Directory',
                        routePath: 'member-directory',
                        enabled: true,
                    },
                    {
                        packageName: '@acme-assoc/ng-disabled-lab',
                        enabled: false,
                    },
                ],
            },
            ConfigDir: loaded.ConfigDir,
            Target: 'all',
            OutputDir: outDir,
        });

        expect(fs.existsSync(result.StampedConfigPath)).toBe(true);
        expect(fs.existsSync(result.ThemeCssPath)).toBe(true);
        expect(result.DesktopRuntimeConfigPath && fs.existsSync(result.DesktopRuntimeConfigPath)).toBe(true);
        expect(result.OpenAppsManifestPath && fs.existsSync(result.OpenAppsManifestPath)).toBe(true);
        expect(result.OpenAppsRegistrationsPath && fs.existsSync(result.OpenAppsRegistrationsPath)).toBe(true);

        const themeCss = fs.readFileSync(result.ThemeCssPath, 'utf8');
        expect(themeCss).toContain('[data-theme-overlay="acme-member-hub"]');
        expect(themeCss).toContain('--mj-color-brand-500:');
        expect(themeCss).toContain('--mj-color-accent-500:');
        expect(themeCss).toContain('--mj-radius-md: 10px;');

        // Verify safe runtime config strips Apple Team ID, App Store ID, and local filesystem paths
        const runtimeJsonText = fs.readFileSync(result.DesktopRuntimeConfigPath!, 'utf8');
        expect(runtimeJsonText).not.toContain('ACME123456');
        expect(runtimeJsonText).not.toContain('1234567890');
        expect(runtimeJsonText).not.toContain(outDir);
        const runtimeObj = JSON.parse(runtimeJsonText) as ReturnType<typeof BuildSafeDesktopRuntimeConfig>;
        expect(runtimeObj.slug).toBe('acme-member-hub');
        expect(runtimeObj.displayName).toBe('Acme Member Hub');
        expect(runtimeObj.api.defaultServerUrl).toBe('https://api.acme-assoc.org');
        expect(runtimeObj.identity.urlScheme).toBe('acmemembers');
        expect(runtimeObj.openApps).toHaveLength(2);

        // OpenApps TypeScript registrations only import enabled packages
        const registrationsTs = fs.readFileSync(result.OpenAppsRegistrationsPath!, 'utf8');
        expect(registrationsTs).toContain(
            "import { MemberDirectoryModule as OpenAppModule_0 } from '@acme-assoc/ng-member-directory';"
        );
        expect(registrationsTs).not.toContain('@acme-assoc/ng-disabled-lab');
    });

    it('generates clean empty OpenApps registration module when no openApps are configured', () => {
        const ts = GenerateOpenAppsRegistrationsSource({
            schemaVersion: '1.0',
            brandSlug: 'acme-member-hub',
            openApps: [],
        });
        expect(ts).toContain('export const STAMPED_DESKTOP_OPEN_APPS');
        expect(ts).not.toContain('import ');
    });

    it('executes validate, sync-brand-kit, and stamp via RunMjNativeBrandCli', async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-native-brand-cli-'));
        tempDirs.push(outDir);

        const parsedArgs = ParseMjNativeBrandArgs([
            'stamp',
            exampleConfigPath,
            '--target',
            'mobile',
            '--out',
            outDir,
            '--json',
        ]);
        expect(parsedArgs.Command).toBe('stamp');
        expect(parsedArgs.Target).toBe('mobile');
        expect(parsedArgs.JsonOutput).toBe(true);

        const validateOk = await RunMjNativeBrandCli(['validate', exampleConfigPath, '--json']);
        expect(validateOk.ExitCode).toBe(0);
        const validatedJson = JSON.parse(validateOk.Output) as { valid: boolean; slug: string };
        expect(validatedJson.valid).toBe(true);
        expect(validatedJson.slug).toBe('acme-member-hub');

        const validateFail = await RunMjNativeBrandCli(['validate', path.join(outDir, 'missing.json')]);
        expect(validateFail.ExitCode).toBe(1);
        expect(validateFail.ErrorMessage).toContain('not found');

        const stampOk = await RunMjNativeBrandCli([
            'stamp',
            exampleConfigPath,
            '--target',
            'all',
            '--out',
            outDir,
            '--json',
        ]);
        expect(stampOk.ExitCode).toBe(0);
        const stampJson = JSON.parse(stampOk.Output) as {
            stamped: boolean;
            stampedConfigPath: string;
            generatedFileCount: number;
        };
        expect(stampJson.stamped).toBe(true);
        expect(stampJson.stampedConfigPath).toBe(path.join(outDir, 'brand-stamped.json'));
        expect(stampJson.generatedFileCount).toBeGreaterThanOrEqual(15);

        const syncOk = await RunMjNativeBrandCli(
            ['sync-brand-kit', exampleConfigPath, '--api', 'https://api.acme-assoc.org', '--dry-run', '--json'],
            {
                FetchFn: async () =>
                    new Response(
                        JSON.stringify({
                            Seeds: { primary: '#123456', accent: '#654321' },
                        }),
                        { status: 200, headers: { 'Content-Type': 'application/json' } }
                    ),
            }
        );
        expect(syncOk.ExitCode).toBe(0);
        const syncJson = JSON.parse(syncOk.Output) as { synced: boolean; updatedFields: string[] };
        expect(syncJson.synced).toBe(true);
        expect(syncJson.updatedFields).toContain('themeFallback.primary');
    });

    it('rejects non-identifier openApps[].moduleName, CSS-breaking fontFamily, and path-traversal assets', () => {
        const base = LoadNativeBrandConfigFromFile(exampleConfigPath).Config;
        expect(() =>
            ValidateNativeBrandConfig({
                ...base,
                openApps: [{ packageName: '@acme/pkg', moduleName: "Foo } from '@acme/pkg'; console.log(1); /*" }],
            })
        ).toThrow();
        expect(() =>
            ValidateNativeBrandConfig({
                ...base,
                themeFallback: { ...base.themeFallback, fontFamily: 'Inter; } body { display: none' },
            })
        ).toThrow();
        expect(() =>
            ValidateNativeBrandConfig({
                ...base,
                themeFallback: { ...base.themeFallback, fontFamilyMono: 'JetBrains Mono; color: red' },
            })
        ).toThrow();
        expect(() =>
            ValidateNativeBrandConfig({
                ...base,
                assets: { ...base.assets, iconSourceSvgOrPng: '../../outside.png' },
            })
        ).toThrow();
        expect(() =>
            ValidateNativeBrandConfig({
                ...base,
                assets: { ...base.assets, iconSourceSvgOrPng: '/etc/passwd.png' },
            })
        ).toThrow();
        expect(() =>
            GenerateOpenAppsRegistrationsSource({
                schemaVersion: '1.0',
                brandSlug: 'acme-member-hub',
                openApps: [
                    {
                        packageName: '@acme/pkg',
                        moduleName: "Foo } from '@acme/pkg'; process.exit(1); //",
                        displayName: 'Injected',
                        routePath: 'injected',
                        enabled: true,
                    },
                ],
            })
        ).toThrow(/valid TypeScript identifier/);
    });
});
