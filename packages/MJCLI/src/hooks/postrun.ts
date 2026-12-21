/**
 * Cleanup hook that runs after any command completes.
 *
 * Only `mj app *` commands open an mssql connection pool (through
 * `EnsureProviderInitialized` in utils/open-app-context.ts). The pool keeps
 * sockets alive, which pins the Node event loop open and makes the CLI appear
 * to hang after the command finishes printing its output — so for those
 * commands we close it here.
 *
 * The import of `open-app-context` is DEFERRED (dynamic) and gated on the
 * command id: that module statically pulls in the entire DB-provider stack
 * (@memberjunction/sqlserver-dataprovider, @memberjunction/metadata-sync,
 * @memberjunction/core), which costs ~2.7s warm and far more on a cold CI
 * runner. Loading it eagerly here charged that cost to EVERY command —
 * including light ones like `install:claude` — which is what made the
 * claude-pack subprocess tests exceed their spawn timeout. Non-`app` commands
 * never open a pool, so they have nothing to close and skip the import.
 *
 * Dynamic import is justified per CLAUDE.md rule #8 (#3 — genuine, measured
 * startup-cost deferral of a single heavy module).
 */
import { Hook } from '@oclif/core';

/** Maximum time to wait for stdout/stderr flush before forcing process exit. */
const FLUSH_HARD_EXIT_TIMEOUT_MS = 2_000;

/** Seam for terminating the process at the end of `postrun`, stubbed in tests. */
export const PostrunExit = {
  Exit(code: number): void {
    process.exit(code);
  },
};

/**
 * Flushes stdout and stderr and exits the process with `code`. An unref'd timer
 * ensures termination even if a flush callback never fires or a lingering handle
 * keeps Node's event loop alive.
 */
export async function FlushAndExit(code: number): Promise<void> {
  await new Promise<void>((resolve) => {
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      clearTimeout(hardExit);
      PostrunExit.Exit(code);
      resolve();
    };
    const hardExit = setTimeout(finish, FLUSH_HARD_EXIT_TIMEOUT_MS);
    hardExit.unref();
    try {
      process.stdout.write('', () => {
        try {
          process.stderr.write('', finish);
        } catch {
          finish();
        }
      });
    } catch {
      finish();
    }
  });
}

const hook: Hook<'postrun'> = async function (options) {
  const commandId = options.Command?.id ?? '';
  // Pools are opened by `app:*` and `user:clone` commands.
  const opensPool = commandId.startsWith('app:') || commandId === 'user:clone';
  if (!opensPool) {
    return;
  }
  try {
    const { CloseConnectionPool } = await import('../utils/open-app-context.js');
    await CloseConnectionPool();
  } catch {
    /* best effort — pool may already be closed or never opened */
  }
  await FlushAndExit(typeof process.exitCode === 'number' ? process.exitCode : 0);
};

export default hook;
