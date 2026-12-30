/**
 * Regression tests for #5517:
 * - `mj app enable` refreshes MJExplorer's Open App client bootstrap block in
 *   `class-registrations-manifest.ts` (and `public-pages.generated.ts`) from the
 *   freshly updated `mj.config.cjs`, restoring imports that were commented out
 *   while the app was Disabled.
 * - `mj app upgrade` exits 1 without running post-upgrade security/cache steps
 *   when the engine stops on an npm 401 authentication failure.
 *
 * Uses only public exports that exist on the base branch so these assertions
 * genuinely fail before the fix and pass after it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AppOperationResult } from '@memberjunction/open-app-engine';
import { ApplyOpenAppClientBootstrapBlock } from '../commands/codegen/manifest.js';

interface MockContext {
    RepoRoot?: string;
    ClientPackagePath?: string;
}

let mockContext: MockContext = {};
const enableAppMock = vi.fn<() => Promise<AppOperationResult>>();
const upgradeAppMock = vi.fn<() => Promise<AppOperationResult>>();
const reconcileSecurityMock = vi.fn(async () => true);
const clearSharedCacheMock = vi.fn(async () => null);

vi.mock('@memberjunction/open-app-engine', () => ({
    NormalizeAppSource: vi.fn((source: string) => ({ Success: true, Source: source })),
    EnableApp: () => enableAppMock(),
    UpgradeApp: () => upgradeAppMock(),
    UpgradeAppPackages: () => upgradeAppMock(),
}));
vi.mock('../utils/open-app-context.js', () => ({
    BuildOrchestratorContext: vi.fn(async () => mockContext),
    BuildPackageStepContext: vi.fn(() => mockContext),
    CloseConnectionPool: vi.fn(async () => undefined),
}));
vi.mock('../lib/derived-security.js', () => ({
    ReconcileDerivedSecurityAfterAppChange: () => reconcileSecurityMock(),
}));
vi.mock('../lib/shared-cache.js', () => ({
    ClearSharedCacheAfterWrite: () => clearSharedCacheMock(),
}));

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const BASE_MANIFEST = `// AUTO-GENERATED FILE - DO NOT EDIT
export const CLASS_REGISTRATIONS = [];
`;

const DISABLED_PUBLIC_PAGES = `/**
 * Public pages from installed Open Apps.
 * Written by \`mj codegen manifest --open-app-client-bootstrap\`. Do not edit.
 */
export const PUBLIC_PAGES = [
    // 'caliber' from 'mj-bizapps-caliber' disabled by \`mj app disable\`
] as const;
`;

function writeMjConfig(repoRoot: string, enabled: boolean, includePublicPage = true): string {
    const configPath = join(repoRoot, 'mj.config.cjs');
    const publicPagesBlock = includePublicPage
        ? `publicPages: [{ AppName: 'mj-bizapps-caliber', Slug: 'caliber', PackageName: '@mj-biz-apps/caliber-ng', ExportName: 'CaliberPublicPage', Enabled: ${enabled} }],`
        : 'publicPages: [],';
    writeFileSync(
        configPath,
        `module.exports = {
  dynamicPackages: {
    server: [{ PackageName: '@mj-biz-apps/caliber-server', StartupExport: 'LoadCaliber', AppName: 'mj-bizapps-caliber', Enabled: ${enabled} }],
    client: [{ PackageName: '@mj-biz-apps/caliber-ng', AppName: 'mj-bizapps-caliber', Enabled: ${enabled} }],
  },
  ${publicPagesBlock}
};
`,
        'utf-8',
    );
    return configPath;
}

function writeExplorerGeneratedFiles(repoRoot: string, clientWorkspaceRel: string, includePublicPages = true): {
    manifestPath: string;
    publicPagesPath: string;
} {
    const generatedDir = join(repoRoot, clientWorkspaceRel, 'src', 'app', 'generated');
    mkdirSync(generatedDir, { recursive: true });
    const manifestPath = join(generatedDir, 'class-registrations-manifest.ts');
    const publicPagesPath = join(generatedDir, 'public-pages.generated.ts');

    const disabledManifest = ApplyOpenAppClientBootstrapBlock(BASE_MANIFEST, [
        { PackageName: '@mj-biz-apps/caliber-ng', Enabled: false },
    ]);
    writeFileSync(manifestPath, disabledManifest, 'utf-8');
    if (includePublicPages) {
        writeFileSync(publicPagesPath, DISABLED_PUBLIC_PAGES, 'utf-8');
    }
    return { manifestPath, publicPagesPath };
}

async function runAndCatch(run: () => Promise<unknown>): Promise<{ message: string; exit: number | undefined }> {
    try {
        await run();
    } catch (error: unknown) {
        const err = error as Error & { oclif?: { exit?: number } };
        return { message: err.message, exit: err.oclif?.exit };
    }
    throw new Error('expected command to exit non-zero');
}

describe('mj app enable / upgrade recovery for npm 401 (#5517)', () => {
    let repo: string;
    let originalCwd: string;

    beforeEach(() => {
        vi.clearAllMocks();
        originalCwd = process.cwd();
        repo = mkdtempSync(join(tmpdir(), 'mj-app-5517-'));
        mockContext = { RepoRoot: repo };
        process.chdir(repo);
    });

    afterEach(() => {
        process.chdir(originalCwd);
        rmSync(repo, { recursive: true, force: true });
    });

    it('mj app enable restores commented-out Open App client imports and public pages in packages/MJExplorer', async () => {
        writeMjConfig(repo, false);
        const { manifestPath, publicPagesPath } = writeExplorerGeneratedFiles(repo, 'packages/MJExplorer');

        enableAppMock.mockImplementationOnce(async () => {
            // Simulate ToggleServerDynamicPackages enabling the entries on disk
            writeMjConfig(repo, true);
            return {
                Success: true,
                Action: 'Install',
                AppName: 'mj-bizapps-caliber',
                Version: '6.8.0',
                DurationSeconds: 1,
                Summary: 'App enabled. Restart MJAPI and rebuild MJExplorer.',
            };
        });

        const { default: AppEnable } = await import('../commands/app/enable.js');
        await AppEnable.run(['mj-bizapps-caliber'], packageRoot);

        const manifestContent = readFileSync(manifestPath, 'utf-8');
        expect(manifestContent).toContain("import * as __openAppClient0 from '@mj-biz-apps/caliber-ng';");
        expect(manifestContent).not.toContain("disabled by `mj app disable`");
        expect(manifestContent).toContain('export const OPEN_APP_CLIENT_MODULES: unknown[] = [__openAppClient0];');

        const publicPagesContent = readFileSync(publicPagesPath, 'utf-8');
        expect(publicPagesContent).toContain("Slug: 'caliber', AppName: 'mj-bizapps-caliber'");
        expect(publicPagesContent).not.toContain("disabled by `mj app disable`");
    }, 60_000);

    it('mj app enable restores client imports in the apps/MJExplorer distribution layout', async () => {
        writeMjConfig(repo, false, false);
        const { manifestPath, publicPagesPath } = writeExplorerGeneratedFiles(repo, 'apps/MJExplorer', false);

        enableAppMock.mockImplementationOnce(async () => {
            writeMjConfig(repo, true, false);
            return {
                Success: true,
                Action: 'Install',
                AppName: 'mj-bizapps-caliber',
                Version: '6.8.0',
                DurationSeconds: 1,
                Summary: 'App enabled.',
            };
        });

        const { default: AppEnable } = await import('../commands/app/enable.js');
        await AppEnable.run(['mj-bizapps-caliber'], packageRoot);

        const manifestContent = readFileSync(manifestPath, 'utf-8');
        expect(manifestContent).toContain("import * as __openAppClient0 from '@mj-biz-apps/caliber-ng';");
        expect(manifestContent).not.toContain("disabled by `mj app disable`");
        expect(existsSync(publicPagesPath)).toBe(false);
    }, 60_000);

    it('mj app enable honors context.ClientPackagePath for custom Explorer layouts', async () => {
        mockContext = { RepoRoot: repo, ClientPackagePath: 'custom/explorer' };
        writeMjConfig(repo, false, false);
        const { manifestPath } = writeExplorerGeneratedFiles(repo, 'custom/explorer', false);

        enableAppMock.mockImplementationOnce(async () => {
            writeMjConfig(repo, true, false);
            return {
                Success: true,
                Action: 'Install',
                AppName: 'mj-bizapps-caliber',
                Version: '6.8.0',
                DurationSeconds: 1,
                Summary: 'App enabled.',
            };
        });

        const { default: AppEnable } = await import('../commands/app/enable.js');
        await AppEnable.run(['mj-bizapps-caliber'], packageRoot);

        const manifestContent = readFileSync(manifestPath, 'utf-8');
        expect(manifestContent).toContain("import * as __openAppClient0 from '@mj-biz-apps/caliber-ng';");
    }, 60_000);

    it('mj app enable leaves the manifest untouched when EnableApp fails', async () => {
        writeMjConfig(repo, false);
        const { manifestPath } = writeExplorerGeneratedFiles(repo, 'packages/MJExplorer');
        const originalManifest = readFileSync(manifestPath, 'utf-8');

        enableAppMock.mockResolvedValueOnce({
            Success: false,
            Action: 'Install',
            AppName: 'mj-bizapps-caliber',
            Version: '',
            DurationSeconds: 0,
            ErrorMessage: "App 'mj-bizapps-caliber' is not installed",
        });

        const { default: AppEnable } = await import('../commands/app/enable.js');
        const exitResult = await runAndCatch(() => AppEnable.run(['mj-bizapps-caliber'], packageRoot));

        expect(exitResult.exit).toBe(1);
        expect(readFileSync(manifestPath, 'utf-8')).toBe(originalManifest);
    }, 60_000);

    it('mj app enable succeeds cleanly on API-only hosts without a generated Explorer manifest', async () => {
        writeMjConfig(repo, true, false);
        enableAppMock.mockResolvedValueOnce({
            Success: true,
            Action: 'Install',
            AppName: 'mj-bizapps-caliber',
            Version: '6.8.0',
            DurationSeconds: 1,
            Summary: 'App enabled.',
        });

        const { default: AppEnable } = await import('../commands/app/enable.js');
        await expect(AppEnable.run(['mj-bizapps-caliber'], packageRoot)).resolves.toBeUndefined();
    }, 60_000);

    it('mj app upgrade exits 1 without reconciling security or clearing cache when npm returns 401', async () => {
        upgradeAppMock.mockResolvedValueOnce({
            Success: false,
            Action: 'Upgrade',
            AppName: 'mj-bizapps-caliber',
            Version: '6.8.0',
            DurationSeconds: 1,
            ErrorPhase: 'Packages',
            ErrorMessage:
                "npm authentication failed for @mj-biz-apps/caliber-server@^6.8.0 (scope @mj-biz-apps). Run 'npm login' and retry. Nothing has been changed.",
        });

        const { default: AppUpgrade } = await import('../commands/app/upgrade.js');
        const exitResult = await runAndCatch(() =>
            AppUpgrade.run(['mj-bizapps-caliber', '--version', '6.8.0', '--non-interactive'], packageRoot),
        );

        expect(exitResult.exit).toBe(1);
        expect(exitResult.message).toBe('EEXIT: 1');
        expect(reconcileSecurityMock).not.toHaveBeenCalled();
        expect(clearSharedCacheMock).not.toHaveBeenCalled();
    }, 60_000);
});
