#!/usr/bin/env node
/**
 * Cross-platform wrapper invoking `PrepareDesktopPackageStage()` followed by `electron-builder`.
 * Strips pnpm's optional `--` argument separator and normalizes `--dir` with platform flags
 * (e.g. `pnpm run dist:mac -- --dir` -> `--mac dir`) so local unsigned directory builds and
 * full release builds behave consistently across pnpm versions and OS shells.
 */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrepareDesktopPackageStage } from './prepare-package.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '..');

export function NormalizeElectronBuilderArgs(rawArgs) {
    const cleaned = rawArgs.filter((arg) => arg !== '--');
    const hasDir = cleaned.includes('--dir');
    if (!hasDir) {
        return cleaned;
    }

    // In electron-builder v26, `--mac --dir` still runs mac.target unless `--mac dir` is passed.
    const platformFlags = new Set(['--mac', '-m', '--win', '-w', '--linux', '-l']);
    const result = [];
    let replacedPlatformTarget = false;
    for (let i = 0; i < cleaned.length; i++) {
        const arg = cleaned[i];
        if (arg === '--dir') {
            continue;
        }
        result.push(arg);
        if (platformFlags.has(arg)) {
            const next = cleaned[i + 1];
            if (!next || next.startsWith('-')) {
                result.push('dir');
                replacedPlatformTarget = true;
            }
        }
    }
    if (!replacedPlatformTarget) {
        result.push('--dir');
    }
    return result;
}

function resolveElectronBuilderBin() {
    const binName = process.platform === 'win32' ? 'electron-builder.cmd' : 'electron-builder';
    const candidates = [
        join(pkgRoot, 'node_modules', '.bin', binName),
        join(pkgRoot, '..', '..', 'node_modules', '.bin', binName),
    ];
    for (const candidate of candidates) {
        if (existsSync(candidate)) {
            return candidate;
        }
    }
    throw new Error('Could not locate electron-builder binary. Run `pnpm install` at the workspace root first.');
}

function main() {
    PrepareDesktopPackageStage({ pkgRoot });
    const builderArgs = ['--config', join(pkgRoot, 'electron-builder.config.mjs'), ...NormalizeElectronBuilderArgs(process.argv.slice(2))];
    const bin = resolveElectronBuilderBin();
    const res = spawnSync(bin, builderArgs, {
        cwd: pkgRoot,
        stdio: 'inherit',
        shell: process.platform === 'win32',
    });
    process.exit(res.status ?? 1);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
    main();
}
