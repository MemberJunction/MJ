/**
 * Tests for `mj app install` exit code when package installation fails and leaves the app Disabled (#7577).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AppOperationResult } from '@memberjunction/open-app-engine';

let nextInstallResult: AppOperationResult = {
    Success: true,
    Action: 'Install',
    AppName: 'acme-app',
    Version: '1.0.0',
    DurationSeconds: 1,
    Status: 'Disabled',
    PackageInstallFailed: true,
    Summary: 'App installed but left DISABLED — npm install failed.',
};

let nextUpgradeResult: AppOperationResult = {
    Success: true,
    Action: 'Upgrade',
    AppName: 'acme-app',
    Version: '2.0.0',
    DurationSeconds: 1,
    Status: 'Disabled',
    PackageInstallFailed: true,
    Summary: 'App upgraded but left DISABLED — npm install failed.',
};

vi.mock('@memberjunction/open-app-engine', () => ({
    NormalizeAppSource: vi.fn((source: string) => ({ Success: true, Source: source })),
    InstallApp: vi.fn(async () => nextInstallResult),
    InstallAppPackages: vi.fn(async () => nextInstallResult),
    UpgradeApp: vi.fn(async () => nextUpgradeResult),
    UpgradeAppPackages: vi.fn(async () => nextUpgradeResult),
}));
vi.mock('../utils/open-app-context.js', () => ({
    BuildOrchestratorContext: vi.fn(async () => ({ RepoRoot: '/repo' })),
    BuildPackageStepContext: vi.fn(() => ({ RepoRoot: '/repo' })),
    CloseConnectionPool: vi.fn(async () => undefined),
}));
vi.mock('../lib/derived-security.js', () => ({
    ReconcileDerivedSecurityAfterAppChange: vi.fn(async () => undefined),
}));
vi.mock('../lib/shared-cache.js', () => ({
    ClearSharedCacheAfterWrite: vi.fn(async () => null),
}));

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

async function runAndCatch(run: () => Promise<unknown>): Promise<{ message: string; exit: number | undefined }> {
    try {
        await run();
    } catch (error: unknown) {
        const e = error as Error & { oclif?: { exit?: number } };
        return { message: e.message, exit: e.oclif?.exit };
    }
    throw new Error('expected the command to exit non-zero');
}

describe('mj app install — Disabled exit behavior (#7577)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        nextInstallResult = {
            Success: true,
            Action: 'Install',
            AppName: 'acme-app',
            Version: '1.0.0',
            DurationSeconds: 1,
            Status: 'Disabled',
            PackageInstallFailed: true,
            Summary: 'App installed but left DISABLED — npm install failed.',
        };
    });

    it('exits 1 by default when package install fails and leaves the app Disabled', async () => {
        const { default: AppInstall } = await import('../commands/app/install.js');
        const result = await runAndCatch(() =>
            AppInstall.run(['https://github.com/Acme/App', '--non-interactive'], packageRoot)
        );
        expect(result.exit).toBe(1);
        expect(result.message).toBe('EEXIT: 1');
    }, 60_000);

    it('exits 0 when --allow-disabled is explicitly passed', async () => {
        const { default: AppInstall } = await import('../commands/app/install.js');
        await expect(
            AppInstall.run(['https://github.com/Acme/App', '--non-interactive', '--allow-disabled'], packageRoot)
        ).resolves.toBeUndefined();
    }, 60_000);

    it('exits 0 when the app finishes Active', async () => {
        nextInstallResult = {
            Success: true,
            Action: 'Install',
            AppName: 'acme-app',
            Version: '1.0.0',
            DurationSeconds: 1,
            Status: 'Active',
            Summary: 'App installed successfully.',
        };
        const { default: AppInstall } = await import('../commands/app/install.js');
        await expect(
            AppInstall.run(['https://github.com/Acme/App', '--non-interactive'], packageRoot)
        ).resolves.toBeUndefined();
    }, 60_000);
});

describe('mj app upgrade — Disabled exit behavior', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        nextUpgradeResult = {
            Success: true,
            Action: 'Upgrade',
            AppName: 'acme-app',
            Version: '2.0.0',
            DurationSeconds: 1,
            Status: 'Disabled',
            PackageInstallFailed: true,
            Summary: 'App upgraded but left DISABLED — npm install failed.',
        };
    });

    it('exits 1 by default when package install fails during upgrade and leaves the app Disabled', async () => {
        const { default: AppUpgrade } = await import('../commands/app/upgrade.js');
        const result = await runAndCatch(() =>
            AppUpgrade.run(['acme-app', '--non-interactive'], packageRoot)
        );
        expect(result.exit).toBe(1);
        expect(result.message).toBe('EEXIT: 1');
    }, 60_000);

    it('exits 0 when --allow-disabled is explicitly passed to mj app upgrade', async () => {
        const { default: AppUpgrade } = await import('../commands/app/upgrade.js');
        await expect(
            AppUpgrade.run(['acme-app', '--non-interactive', '--allow-disabled'], packageRoot)
        ).resolves.toBeUndefined();
    }, 60_000);

    it('exits 0 when the upgraded app finishes Active', async () => {
        nextUpgradeResult = {
            Success: true,
            Action: 'Upgrade',
            AppName: 'acme-app',
            Version: '2.0.0',
            DurationSeconds: 1,
            Status: 'Active',
            Summary: 'App upgraded successfully.',
        };
        const { default: AppUpgrade } = await import('../commands/app/upgrade.js');
        await expect(
            AppUpgrade.run(['acme-app', '--non-interactive'], packageRoot)
        ).resolves.toBeUndefined();
    }, 60_000);
});
