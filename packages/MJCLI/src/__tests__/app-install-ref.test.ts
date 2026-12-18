/**
 * Tests for `mj app install` `--ref`, `--dep-ref`, and `--local-workspace` flags.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { InstallOptions } from '@memberjunction/open-app-engine';

const installCalls: InstallOptions[] = [];

vi.mock('@memberjunction/open-app-engine', () => ({
    NormalizeAppSource: vi.fn((source: string) => ({ Success: true, Source: source })),
    InstallApp: vi.fn(async (options: InstallOptions) => {
        installCalls.push(options);
        return { Success: true, AppName: 'more-cheese', Version: '6.3.0-edge.2' };
    }),
    InstallAppPackages: vi.fn(async () => ({ Success: true, AppName: 'more-cheese', Version: '6.3.0-edge.2' })),
}));
// Post-install derived-security rebuild opens a real database connection; covered by
// derived-security.test.ts and app-derived-security-wiring.test.ts.
vi.mock('../lib/derived-security.js', () => ({
    ReconcileDerivedSecurityAfterAppChange: vi.fn(async () => true),
}));
vi.mock('../utils/open-app-context.js', () => ({
    BuildOrchestratorContext: vi.fn(async () => ({ RepoRoot: '/repo' })),
    BuildPackageStepContext: vi.fn(() => ({ RepoRoot: '/repo' })),
    CloseConnectionPool: vi.fn(async () => undefined),
}));

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

describe('mj app install --ref / --dep-ref / --local-workspace', () => {
    beforeEach(() => {
        installCalls.length = 0;
        vi.clearAllMocks();
    });

    it('passes --ref <branch> through as InstallOptions.Ref', async () => {
        const { default: AppInstall } = await import('../commands/app/install.js');
        await AppInstall.run(['https://github.com/MemberJunction/more-cheese', '--ref', 'next', '--non-interactive'], packageRoot);

        expect(installCalls).toHaveLength(1);
        expect(installCalls[0]).toMatchObject({
            Source: 'https://github.com/MemberJunction/more-cheese',
            Ref: 'next',
        });
        expect(installCalls[0].Version).toBeUndefined();
        expect(installCalls[0].LocalWorkspace).toBeUndefined();
    }, 60_000);

    it('supports -r and --branch aliases for --ref', async () => {
        const { default: AppInstall } = await import('../commands/app/install.js');
        await AppInstall.run(['https://github.com/MemberJunction/more-cheese', '-r', 'next', '--non-interactive'], packageRoot);
        await AppInstall.run(['https://github.com/MemberJunction/more-cheese', '--branch', 'feat/demo', '--non-interactive'], packageRoot);

        expect(installCalls).toHaveLength(2);
        expect(installCalls[0].Ref).toBe('next');
        expect(installCalls[1].Ref).toBe('feat/demo');
    }, 60_000);

    it('passes --dep-ref (and --deps-ref alias) and --local-workspace to InstallApp', async () => {
        const { default: AppInstall } = await import('../commands/app/install.js');
        await AppInstall.run(
            ['https://github.com/MemberJunction/more-cheese', '--ref', 'feat/ui', '--dep-ref', 'next', '--local-workspace', '--non-interactive'],
            packageRoot,
        );
        await AppInstall.run(
            ['https://github.com/MemberJunction/more-cheese', '--deps-ref', 'next', '--non-interactive'],
            packageRoot,
        );

        expect(installCalls).toHaveLength(2);
        expect(installCalls[0]).toMatchObject({
            Ref: 'feat/ui',
            DepRef: 'next',
            LocalWorkspace: true,
        });
        expect(installCalls[1]).toMatchObject({
            DepRef: 'next',
        });
        expect(installCalls[1].Ref).toBeUndefined();
    }, 60_000);

    it('rejects --ref combined with --version via exclusive flag validation without calling InstallApp', async () => {
        const { default: AppInstall } = await import('../commands/app/install.js');

        await expect(
            AppInstall.run(
                ['https://github.com/MemberJunction/more-cheese', '--ref', 'next', '--version', '1.0.0', '--non-interactive'],
                packageRoot,
            )
        ).rejects.toThrow(/cannot also be provided when using/i);
        expect(installCalls).toHaveLength(0);
    }, 60_000);
});
