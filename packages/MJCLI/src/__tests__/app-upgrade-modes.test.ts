/**
 * `mj app upgrade --packages-only` / `--database-only`: the two halves of an upgrade, so a Docker
 * build can run the package step with no database and a container entrypoint can run the database
 * step without rewriting package files or running a package manager.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const engine = vi.hoisted(() => ({
    UpgradeApp: vi.fn(async () => ({ Success: true, AppName: 'acme-crm', Version: '2.0.0', Status: 'Active' })),
    UpgradeAppPackages: vi.fn(async () => ({ Success: true, AppName: 'acme-crm', Version: '2.0.0' })),
    NormalizeAppSource: vi.fn((source: string) => ({ Success: true, Source: source })),
}));
const contexts = vi.hoisted(() => ({
    BuildOrchestratorContext: vi.fn(async () => ({ Kind: 'full', RepoRoot: '/repo' })),
    BuildPackageStepContext: vi.fn(() => ({ Kind: 'packages', RepoRoot: '/repo' })),
    CloseConnectionPool: vi.fn(async () => undefined),
}));
const postUpgrade = vi.hoisted(() => ({
    ClearSharedCacheAfterWrite: vi.fn(async () => undefined),
    ReconcileDerivedSecurityAfterAppChange: vi.fn(async () => undefined),
}));

vi.mock('@memberjunction/open-app-engine', () => engine);
vi.mock('../utils/open-app-context.js', () => contexts);
vi.mock('../lib/shared-cache.js', () => ({ ClearSharedCacheAfterWrite: postUpgrade.ClearSharedCacheAfterWrite }));
vi.mock('../lib/derived-security.js', () => ({ ReconcileDerivedSecurityAfterAppChange: postUpgrade.ReconcileDerivedSecurityAfterAppChange }));

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SOURCE = 'https://github.com/acme/mj-crm';

async function runUpgrade(target: string, ...flags: string[]): Promise<Error | undefined> {
    const { default: AppUpgrade } = await import('../commands/app/upgrade.js');
    try {
        await AppUpgrade.run([target, '--non-interactive', ...flags], packageRoot);
        return undefined;
    } catch (error: unknown) {
        return error as Error;
    }
}

describe('mj app upgrade split modes', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        engine.NormalizeAppSource.mockImplementation((source: string) => ({ Success: true, Source: source }));
    });

    it('--packages-only with a repository URL runs the package step without building a database context', async () => {
        const error = await runUpgrade(SOURCE, '--version', '2.0.0', '--packages-only');

        expect(error).toBeUndefined();
        expect(contexts.BuildOrchestratorContext).not.toHaveBeenCalled();
        expect(engine.UpgradeApp).not.toHaveBeenCalled();
        expect(engine.UpgradeAppPackages).toHaveBeenCalledWith(
            expect.objectContaining({ AppName: SOURCE, Source: SOURCE, Version: '2.0.0' }),
            { Kind: 'packages', RepoRoot: '/repo' },
        );
        expect(postUpgrade.ReconcileDerivedSecurityAfterAppChange).not.toHaveBeenCalled();
        expect(postUpgrade.ClearSharedCacheAfterWrite).not.toHaveBeenCalled();
    }, 60_000);

    it('--packages-only with app name and --source forwards both to UpgradeAppPackages', async () => {
        const error = await runUpgrade('acme-crm', '--source', SOURCE, '--version', '2.0.0', '--packages-only');

        expect(error).toBeUndefined();
        expect(contexts.BuildOrchestratorContext).not.toHaveBeenCalled();
        expect(engine.UpgradeAppPackages).toHaveBeenCalledWith(
            expect.objectContaining({ AppName: 'acme-crm', Source: SOURCE, Version: '2.0.0' }),
            { Kind: 'packages', RepoRoot: '/repo' },
        );
    }, 60_000);

    it('--packages-only normalizes a local folder source', async () => {
        engine.NormalizeAppSource.mockReturnValueOnce({ Success: true, Source: 'file:openapps/analytics' });

        const error = await runUpgrade('./openapps/analytics', '--packages-only');

        expect(error).toBeUndefined();
        expect(engine.NormalizeAppSource).toHaveBeenCalledWith('./openapps/analytics', '/repo');
        expect(engine.UpgradeAppPackages).toHaveBeenCalledWith(
            expect.objectContaining({ Source: 'file:openapps/analytics' }),
            { Kind: 'packages', RepoRoot: '/repo' },
        );
    }, 60_000);

    it('--database-only passes DatabaseOnly to UpgradeApp and runs post-upgrade security and cache steps', async () => {
        const error = await runUpgrade('acme-crm', '--version', '2.0.0', '--database-only');

        expect(error).toBeUndefined();
        expect(contexts.BuildPackageStepContext).not.toHaveBeenCalled();
        expect(engine.UpgradeAppPackages).not.toHaveBeenCalled();
        expect(engine.UpgradeApp).toHaveBeenCalledWith(
            expect.objectContaining({ AppName: 'acme-crm', Version: '2.0.0', DatabaseOnly: true }),
            { Kind: 'full', RepoRoot: '/repo' },
        );
        expect(postUpgrade.ReconcileDerivedSecurityAfterAppChange).toHaveBeenCalledWith('mj app upgrade', expect.any(Object));
        expect(postUpgrade.ClearSharedCacheAfterWrite).toHaveBeenCalledWith('mj app upgrade');
    }, 60_000);

    it('rejects --packages-only with --database-only before any upgrade work', async () => {
        const error = await runUpgrade('acme-crm', '--packages-only', '--database-only');

        expect(error?.message).toMatch(/cannot also be provided/);
        expect(engine.UpgradeApp).not.toHaveBeenCalled();
        expect(engine.UpgradeAppPackages).not.toHaveBeenCalled();
    }, 60_000);

    it('rejects --source when --packages-only is not set', async () => {
        const error = await runUpgrade('acme-crm', '--source', SOURCE);

        expect(error?.message).toMatch(/must also be provided|packages-only/i);
        expect(engine.UpgradeApp).not.toHaveBeenCalled();
        expect(engine.UpgradeAppPackages).not.toHaveBeenCalled();
    }, 60_000);

    it('preserves default full upgrade behavior when neither flag is set', async () => {
        const error = await runUpgrade('acme-crm', '--version', '2.0.0');

        expect(error).toBeUndefined();
        expect(engine.UpgradeApp).toHaveBeenCalledWith(
            expect.not.objectContaining({ PackagesOnly: true, DatabaseOnly: true }),
            { Kind: 'full', RepoRoot: '/repo' },
        );
        expect(postUpgrade.ReconcileDerivedSecurityAfterAppChange).toHaveBeenCalledWith('mj app upgrade', expect.any(Object));
        expect(postUpgrade.ClearSharedCacheAfterWrite).toHaveBeenCalledWith('mj app upgrade');
    }, 60_000);
});
