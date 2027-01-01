/**
 * Verifies deterministic handle teardown (`CloseConnectionPool`) in `finally` across
 * `mj app install`, `mj app upgrade`, and sibling `mj app *` commands on success,
 * failure, thrown error, and no-op upgrade paths (#7576).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const closeConnectionPoolMock = vi.fn(async () => undefined);
const installAppMock = vi.fn();
const upgradeAppMock = vi.fn();
const removeAppMock = vi.fn();
const enableAppMock = vi.fn();
const disableAppMock = vi.fn();
const listInstalledAppsMock = vi.fn();
const findInstalledAppMock = vi.fn();

vi.mock('@memberjunction/open-app-engine', () => ({
    NormalizeAppSource: vi.fn((source: string) => ({ Success: true, Source: source })),
    InstallApp: (...args: unknown[]) => installAppMock(...args),
    InstallAppPackages: (...args: unknown[]) => installAppMock(...args),
    UpgradeApp: (...args: unknown[]) => upgradeAppMock(...args),
    UpgradeAppPackages: (...args: unknown[]) => upgradeAppMock(...args),
    RemoveApp: (...args: unknown[]) => removeAppMock(...args),
    EnableApp: (...args: unknown[]) => enableAppMock(...args),
    DisableApp: (...args: unknown[]) => disableAppMock(...args),
    ListInstalledApps: (...args: unknown[]) => listInstalledAppsMock(...args),
    FindInstalledApp: (...args: unknown[]) => findInstalledAppMock(...args),
}));
vi.mock('../utils/open-app-context.js', () => ({
    BuildOrchestratorContext: vi.fn(async () => ({ RepoRoot: '/repo' })),
    BuildPackageStepContext: vi.fn(() => ({ RepoRoot: '/repo' })),
    BuildContextUser: vi.fn(async () => ({ ID: 'sys-user', Name: 'System' })),
    BuildGitHubOptions: vi.fn(() => ({})),
    CloseConnectionPool: () => closeConnectionPoolMock(),
}));
vi.mock('../lib/derived-security.js', () => ({
    ReconcileDerivedSecurityAfterAppChange: vi.fn(async () => undefined),
}));
vi.mock('../lib/shared-cache.js', () => ({
    ClearSharedCacheAfterWrite: vi.fn(async () => null),
}));
vi.mock('../config.js', () => ({
    GetValidatedConfig: vi.fn(() => ({})),
}));

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

async function expectReject(run: () => Promise<unknown>): Promise<void> {
    try {
        await run();
    } catch {
        return;
    }
    throw new Error('expected command to throw');
}

describe('mj app * deterministic connection/handle teardown (#7576)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        closeConnectionPoolMock.mockResolvedValue(undefined);
    });

    it('mj app install closes connection pool on success', async () => {
        installAppMock.mockResolvedValue({ Success: true, AppName: 'acme', Version: '1.0.0', Status: 'Active' });
        const { default: AppInstall } = await import('../commands/app/install.js');
        await AppInstall.run(['https://github.com/Acme/App', '--non-interactive'], packageRoot);
        expect(closeConnectionPoolMock).toHaveBeenCalledTimes(1);
    }, 60_000);

    it('mj app install closes connection pool on failure and on thrown error', async () => {
        const { default: AppInstall } = await import('../commands/app/install.js');

        installAppMock.mockResolvedValueOnce({ Success: false, ErrorMessage: 'boom' });
        await expectReject(() => AppInstall.run(['https://github.com/Acme/App', '--non-interactive'], packageRoot));
        expect(closeConnectionPoolMock).toHaveBeenCalledTimes(1);

        installAppMock.mockRejectedValueOnce(new Error('unexpected crash'));
        await expectReject(() => AppInstall.run(['https://github.com/Acme/App', '--non-interactive'], packageRoot));
        expect(closeConnectionPoolMock).toHaveBeenCalledTimes(2);
    }, 60_000);

    it('mj app install closes connection pool when left Disabled (exiting 1)', async () => {
        installAppMock.mockResolvedValue({
            Success: true,
            AppName: 'acme',
            Version: '1.0.0',
            Status: 'Disabled',
            PackageInstallFailed: true,
        });
        const { default: AppInstall } = await import('../commands/app/install.js');
        await expectReject(() => AppInstall.run(['https://github.com/Acme/App', '--non-interactive'], packageRoot));
        expect(closeConnectionPoolMock).toHaveBeenCalledTimes(1);
    }, 60_000);

    it('mj app upgrade closes connection pool on success, no-op upgrade, failure, and thrown error', async () => {
        const { default: AppUpgrade } = await import('../commands/app/upgrade.js');

        upgradeAppMock.mockResolvedValueOnce({ Success: true, AppName: 'acme', Version: '2.0.0', Summary: 'Upgraded' });
        await AppUpgrade.run(['acme', '--non-interactive'], packageRoot);
        expect(closeConnectionPoolMock).toHaveBeenCalledTimes(1);

        // No-op upgrade (already at target version)
        upgradeAppMock.mockResolvedValueOnce({ Success: true, AppName: 'acme', Version: '2.0.0', Summary: 'Already at version 2.0.0' });
        await AppUpgrade.run(['acme', '--non-interactive'], packageRoot);
        expect(closeConnectionPoolMock).toHaveBeenCalledTimes(2);

        upgradeAppMock.mockResolvedValueOnce({ Success: false, ErrorMessage: 'not installed' });
        await expectReject(() => AppUpgrade.run(['acme', '--non-interactive'], packageRoot));
        expect(closeConnectionPoolMock).toHaveBeenCalledTimes(3);

        upgradeAppMock.mockRejectedValueOnce(new Error('network error'));
        await expectReject(() => AppUpgrade.run(['acme', '--non-interactive'], packageRoot));
        expect(closeConnectionPoolMock).toHaveBeenCalledTimes(4);
    }, 60_000);

    it('mj app remove, enable, disable, list, info, check-updates all close connection pool in finally', async () => {
        removeAppMock.mockResolvedValue({ Success: true, AppName: 'acme' });
        enableAppMock.mockResolvedValue({ Success: true, AppName: 'acme' });
        disableAppMock.mockResolvedValue({ Success: true, AppName: 'acme' });
        listInstalledAppsMock.mockResolvedValue([]);
        findInstalledAppMock.mockResolvedValue(null);

        const { default: AppRemove } = await import('../commands/app/remove.js');
        const { default: AppEnable } = await import('../commands/app/enable.js');
        const { default: AppDisable } = await import('../commands/app/disable.js');
        const { default: AppList } = await import('../commands/app/list.js');
        const { default: AppInfo } = await import('../commands/app/info.js');
        const { default: AppCheckUpdates } = await import('../commands/app/check-updates.js');

        await AppRemove.run(['acme', '--yes'], packageRoot);
        await AppEnable.run(['acme'], packageRoot);
        await AppDisable.run(['acme'], packageRoot);
        await AppList.run([], packageRoot);
        await expectReject(() => AppInfo.run(['acme'], packageRoot));
        await AppCheckUpdates.run([], packageRoot);

        expect(closeConnectionPoolMock).toHaveBeenCalledTimes(6);
    }, 60_000);
});
