/**
 * `mj app install` and `mj app upgrade` rebuild derived security (field-permission rows, native RLS
 * policies) after a successful run, before the shared-cache clear — and not after a failed one.
 * Why they must: see `lib/derived-security.ts` and `derived-security.test.ts`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const engine = vi.hoisted(() => ({ success: true }));
const mockReconcileAfterAppChange = vi.fn(async () => true);
const mockClearSharedCache = vi.fn(async () => null);

vi.mock('@memberjunction/open-app-engine', () => ({
  NormalizeAppSource: vi.fn((source: string) => ({ Success: true, Source: source })),
  InstallApp: vi.fn(async () =>
    engine.success
      ? { Success: true, AppName: 'acme', Version: '1.0.0', MutatedEntityNames: ['MJ: Entity Permissions'] }
      : { Success: false, ErrorMessage: 'Cannot read Acme/Private.' },
  ),
  InstallAppPackages: vi.fn(async () =>
    engine.success
      ? { Success: true, AppName: 'acme', Version: '1.0.0' }
      : { Success: false, ErrorMessage: 'Cannot read Acme/Private.' },
  ),
  UpgradeApp: vi.fn(async () =>
    engine.success
      ? { Success: true, AppName: 'acme', Version: '1.1.0', MutatedEntityNames: ['MJ: Entity Permissions'] }
      : { Success: false, ErrorMessage: 'Cannot read Acme/Private.' },
  ),
  UpgradeAppPackages: vi.fn(async () =>
    engine.success
      ? { Success: true, AppName: 'acme', Version: '1.1.0' }
      : { Success: false, ErrorMessage: 'Cannot read Acme/Private.' },
  ),
}));
vi.mock('../utils/open-app-context.js', () => ({
  BuildOrchestratorContext: vi.fn(async () => ({ RepoRoot: '/repo' })),
  BuildPackageStepContext: vi.fn(() => ({ RepoRoot: '/repo' })),
  CloseConnectionPool: vi.fn(async () => undefined),
}));
vi.mock('../lib/derived-security.js', () => ({
  ReconcileDerivedSecurityAfterAppChange: (...args: unknown[]) => mockReconcileAfterAppChange(...args),
}));
vi.mock('../lib/shared-cache.js', () => ({
  ClearSharedCacheAfterWrite: (...args: unknown[]) => mockClearSharedCache(...args),
}));

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

async function runQuietly(run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch {
    // A failed engine run exits 1 by throwing ExitError; that path is asserted by app-command-exit.test.ts.
  }
}

const commands = [
  { name: 'mj app install', load: async () => (await import('../commands/app/install.js')).default, argv: ['https://github.com/Acme/App', '--non-interactive'] },
  { name: 'mj app upgrade', load: async () => (await import('../commands/app/upgrade.js')).default, argv: ['acme', '--version', '1.1.0'] },
];

beforeEach(() => {
  vi.clearAllMocks();
  engine.success = true;
});

describe.each(commands)('$name rebuilds derived security', ({ name, load, argv }) => {
  it('after a successful run, before the shared-cache clear, which also covers its writes', async () => {
    const Command = await load();

    await runQuietly(() => Command.run(argv, packageRoot));

    expect(mockReconcileAfterAppChange).toHaveBeenCalledTimes(1);
    expect(mockReconcileAfterAppChange.mock.calls[0][0]).toBe(name);
    expect(mockReconcileAfterAppChange.mock.invocationCallOrder[0]).toBeLessThan(mockClearSharedCache.mock.invocationCallOrder[0]);
    const clearedEntities = mockClearSharedCache.mock.calls[0][2] as string[];
    expect(clearedEntities).toEqual(
      expect.arrayContaining(['MJ: Entity Permissions', 'MJ: Entity Field Permissions', 'MJ: Row Level Security Filters']),
    );
  }, 60_000);

  it('not after a failed run', async () => {
    engine.success = false;
    const Command = await load();

    await runQuietly(() => Command.run(argv, packageRoot));

    expect(mockReconcileAfterAppChange).not.toHaveBeenCalled();
  }, 60_000);
});
