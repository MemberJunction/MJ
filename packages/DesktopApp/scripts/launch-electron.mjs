#!/usr/bin/env node
/**
 * Cross-platform launcher for `@memberjunction/desktop-app`.
 *
 * Ensures `dist/main/electron-main.js` and `dist/preload/electron-preload.cjs` are built,
 * locates a local Electron binary or falls back to `npx --yes electron@35`, and forwards
 * `--url`, `--preview`, and `--capture-screenshot` arguments across macOS, Linux, and Windows.
 */

import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const DEFAULT_PKG_ROOT = resolve(__dirname, '..');

/**
 * Extracts and normalizes supported DesktopApp CLI arguments (`--url`, `--preview`,
 * `--capture-screenshot`) while discarding pnpm's `--` argument separator.
 */
export function ForwardDesktopLaunchArgs(argv) {
    const forwarded = [];
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--') {
            continue;
        }
        if (arg === '--preview') {
            forwarded.push(arg);
            continue;
        }
        if (arg.startsWith('--url=') || arg.startsWith('--capture-screenshot=')) {
            forwarded.push(arg);
            continue;
        }
        if ((arg === '--url' || arg === '--capture-screenshot') && i + 1 < argv.length) {
            forwarded.push(`${arg}=${argv[++i]}`);
        }
    }
    return forwarded;
}

/**
 * Resolves the Electron command and arguments across macOS, Linux, and Windows,
 * preferring an explicit `ELECTRON_BIN`, a workspace/local `node_modules/.bin/electron`,
 * or `npx --yes electron@35`.
 */
export function ResolveElectronCommand(options = {}) {
    const pkgRoot = options.pkgRoot ?? DEFAULT_PKG_ROOT;
    const platform = options.platform ?? process.platform;
    const env = options.env ?? process.env;
    const fileExists = options.existsSync ?? existsSync;
    const entryScript = join(pkgRoot, 'dist', 'main', 'electron-main.js');
    const forwardedArgs = ForwardDesktopLaunchArgs(options.argv ?? []);

    if (env.ELECTRON_BIN && env.ELECTRON_BIN.trim().length > 0) {
        return {
            command: env.ELECTRON_BIN.trim(),
            args: [entryScript, ...forwardedArgs],
            shell: false,
        };
    }

    const binName = platform === 'win32' ? 'electron.cmd' : 'electron';
    const candidateBins = [
        join(pkgRoot, 'node_modules', '.bin', binName),
        join(pkgRoot, '..', '..', 'node_modules', '.bin', binName),
    ];

    for (const candidate of candidateBins) {
        if (fileExists(candidate)) {
            return {
                command: candidate,
                args: [entryScript, ...forwardedArgs],
                shell: platform === 'win32',
            };
        }
    }

    const npxCommand = platform === 'win32' ? 'npx.cmd' : 'npx';
    return {
        command: npxCommand,
        args: ['--yes', 'electron@35', entryScript, ...forwardedArgs],
        shell: platform === 'win32',
    };
}

/**
 * Builds `@memberjunction/desktop-app` when compiled `dist/` entrypoints are missing.
 */
export function EnsureDesktopDistBuilt(pkgRoot = DEFAULT_PKG_ROOT) {
    const mainDist = join(pkgRoot, 'dist', 'main', 'electron-main.js');
    const preloadDist = join(pkgRoot, 'dist', 'preload', 'electron-preload.cjs');
    if (existsSync(mainDist) && existsSync(preloadDist)) {
        return;
    }
    const pnpmCmd = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
    const buildResult = spawnSync(pnpmCmd, ['run', 'build'], {
        cwd: pkgRoot,
        stdio: 'inherit',
        shell: process.platform === 'win32',
    });
    if (buildResult.status !== 0) {
        throw new Error(`Failed to build @memberjunction/desktop-app (exit ${buildResult.status ?? 1}).`);
    }
}

function main() {
    const argv = process.argv.slice(2);
    EnsureDesktopDistBuilt(DEFAULT_PKG_ROOT);
    const spec = ResolveElectronCommand({
        pkgRoot: DEFAULT_PKG_ROOT,
        argv,
    });
    const child = spawnSync(spec.command, spec.args, {
        cwd: DEFAULT_PKG_ROOT,
        stdio: 'inherit',
        shell: spec.shell,
    });
    process.exit(child.status ?? 0);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(__filename)) {
    main();
}
