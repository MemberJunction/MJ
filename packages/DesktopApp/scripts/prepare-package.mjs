#!/usr/bin/env node
/**
 * Prepares a clean, self-contained `.package-stage/` application directory for
 * `electron-builder` inside the pnpm monorepo:
 *  - Bundles `src/main/electron-main.ts` via esbuild (inlining pure-TS L0 workspace deps
 *    while keeping `electron` and `electron-updater` external)
 *  - Copies `dist/preload/electron-preload.cjs` and `dist/preload/screen-picker-preload.cjs`,
 *    compiled Angular `dist/renderer/`, `assets/`, and fallback/standalone HTML/JS shells
 *    (`offline.{html,js}`, `desktop-preview.{html,js}`, `screen-picker.{html,js}`)
 *  - Stages `@memberjunction/ui-primitives-core` CSS tokens + `electron-updater`'s minimal
 *    runtime dependency closure with dereferenced files (zero pnpm symlink breaks, zero
 *    unused Angular build-time packages inside `app.asar`)
 */

import { execFileSync } from 'node:child_process';
import {
    cpSync,
    existsSync,
    mkdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    BuildSafeDesktopBrandRuntimeConfig,
    LoadDesktopBrandConfig,
} from '../electron-builder.config.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '..');
const stageDir = resolve(pkgRoot, '.package-stage');
const require = createRequire(import.meta.url);

/**
 * Recursively collects and copies a package's runtime `dependencies` (dereferencing pnpm
 * symlinks) into `targetNodeModulesDir` so `app.asar` contains only real runtime modules.
 * Guards against circular runtime dependencies and nests conflicting transitive versions
 * under `<parentDestDir>/node_modules/<dep>` instead of overwriting flat top-level packages.
 */
export function CopyRuntimePackageTree(
    packageName,
    fromDir,
    targetNodeModulesDir,
    visited,
    parentDestDir = null,
    activeStack = new Set()
) {
    const pkgJsonPath = resolvePackageJson(packageName, fromDir);
    if (!pkgJsonPath) {
        return;
    }
    const realPkgDir = realpathSync(dirname(pkgJsonPath));
    const pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
    const version = typeof pkgJson.version === 'string' ? pkgJson.version : '0.0.0';
    const visitKey = `${pkgJson.name}@${version}`;
    if (activeStack.has(visitKey)) {
        return;
    }

    let destDir = join(targetNodeModulesDir, ...packageName.split('/'));
    let alreadyCopiedSameVersion = false;
    if (existsSync(destDir)) {
        const existingPkgPath = join(destDir, 'package.json');
        const existingVersion = existsSync(existingPkgPath)
            ? JSON.parse(readFileSync(existingPkgPath, 'utf8')).version
            : undefined;
        if (existingVersion === version) {
            alreadyCopiedSameVersion = true;
        } else if (parentDestDir) {
            destDir = join(parentDestDir, 'node_modules', ...packageName.split('/'));
            if (existsSync(destDir)) {
                const nestedPkgPath = join(destDir, 'package.json');
                const nestedVersion = existsSync(nestedPkgPath)
                    ? JSON.parse(readFileSync(nestedPkgPath, 'utf8')).version
                    : undefined;
                alreadyCopiedSameVersion = nestedVersion === version;
            }
        }
    }

    const destVisitKey = `${destDir}::${visitKey}`;
    if (visited.has(destVisitKey) && alreadyCopiedSameVersion) {
        return;
    }

    visited.add(destVisitKey);
    if (!alreadyCopiedSameVersion) {
        mkdirSync(dirname(destDir), { recursive: true });
        cpSync(realPkgDir, destDir, {
            recursive: true,
            dereference: true,
            filter: (src) => {
                const base = src.split(/[\\/]/).pop() ?? '';
                if (base === 'node_modules' || base === '.git') {
                    return false;
                }
                return true;
            },
        });
    }

    activeStack.add(visitKey);
    try {
        const runtimeDeps = {
            ...(pkgJson.dependencies ?? {}),
        };
        for (const depName of Object.keys(runtimeDeps)) {
            CopyRuntimePackageTree(depName, realPkgDir, targetNodeModulesDir, visited, destDir, activeStack);
        }
    } finally {
        activeStack.delete(visitKey);
    }
}

function resolvePackageJson(packageName, fromDir) {
    try {
        const localRequire = createRequire(join(fromDir, 'package.json'));
        return localRequire.resolve(`${packageName}/package.json`);
    } catch {
        // Some packages hide package.json behind strict exports; resolve entry point and walk up.
        try {
            const localRequire = createRequire(join(fromDir, 'package.json'));
            const entry = localRequire.resolve(packageName);
            let cursor = dirname(entry);
            while (cursor !== dirname(cursor)) {
                const candidate = join(cursor, 'package.json');
                if (existsSync(candidate)) {
                    const parsed = JSON.parse(readFileSync(candidate, 'utf8'));
                    if (parsed.name === packageName) {
                        return candidate;
                    }
                }
                cursor = dirname(cursor);
            }
        } catch {
            return null;
        }
        return null;
    }
}

function resolveEsbuildBinary() {
    const binName = process.platform === 'win32' ? 'esbuild.cmd' : 'esbuild';
    const candidates = [
        join(pkgRoot, 'node_modules', '.bin', binName),
        join(pkgRoot, '..', '..', 'node_modules', '.bin', binName),
    ];
    for (const candidate of candidates) {
        if (existsSync(candidate)) {
            return candidate;
        }
    }
    throw new Error('Could not locate esbuild binary. Run `pnpm install` at the workspace root first.');
}

/**
 * Resolves the renderer directory to stage into `.package-stage/dist/renderer`.
 *
 * When `MJ_DESKTOP_BUNDLED_EXPLORER_DIR` is set, validates that the directory exists and
 * contains `index.html` (failing fast if invalid) and returns it so air-gapped or single-binary
 * white-label builds can embed a full compiled MJ Explorer SPA instead of the lean local shell.
 */
export function ResolveRendererSourceDir(root, env = process.env) {
    const rawOverride = typeof env?.MJ_DESKTOP_BUNDLED_EXPLORER_DIR === 'string'
        ? env.MJ_DESKTOP_BUNDLED_EXPLORER_DIR.trim()
        : '';
    if (rawOverride) {
        const resolvedOverride = isAbsolute(rawOverride) ? rawOverride : resolve(root, rawOverride);
        const overrideIndexPath = join(resolvedOverride, 'index.html');
        if (!existsSync(resolvedOverride) || !existsSync(overrideIndexPath)) {
            throw new Error(
                `Invalid MJ_DESKTOP_BUNDLED_EXPLORER_DIR="${rawOverride}": directory must exist and contain index.html (checked ${overrideIndexPath}).`
            );
        }
        return {
            rendererSourceDir: resolvedOverride,
            rendererIndexPath: overrideIndexPath,
            isBundledExplorer: true,
        };
    }
    const defaultDir = join(root, 'dist', 'renderer');
    return {
        rendererSourceDir: defaultDir,
        rendererIndexPath: join(defaultDir, 'index.html'),
        isBundledExplorer: false,
    };
}

const HOMEPAGE_CONTROL_OR_WHITESPACE_REGEX = /[\u0000-\u001f\u007f\s]/;

function readValidHomepageUrl(value) {
    if (typeof value !== 'string') {
        return null;
    }
    const trimmed = value.trim();
    if (!trimmed || HOMEPAGE_CONTROL_OR_WHITESPACE_REGEX.test(trimmed)) {
        return null;
    }
    try {
        const parsed = new URL(trimmed);
        if (
            (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
            !parsed.hostname ||
            parsed.username !== '' ||
            parsed.password !== ''
        ) {
            return null;
        }
        return trimmed;
    } catch {
        return null;
    }
}

function homepageUrlFromAssociatedDomain(rawDomain) {
    if (typeof rawDomain !== 'string') {
        return null;
    }
    const trimmed = rawDomain
        .trim()
        .replace(/^(?:applinks|webcredentials):/i, '')
        .trim();
    if (!trimmed || HOMEPAGE_CONTROL_OR_WHITESPACE_REGEX.test(trimmed) || trimmed.includes('/')) {
        return null;
    }
    try {
        const parsed = new URL(`https://${trimmed.toLowerCase()}`);
        if (!parsed.hostname || parsed.username !== '' || parsed.password !== '' || parsed.port !== '') {
            return null;
        }
        return `https://${parsed.hostname}`;
    } catch {
        return null;
    }
}

function nonLoopbackHttpsOrigin(rawUrl) {
    const valid = readValidHomepageUrl(rawUrl);
    if (!valid) {
        return null;
    }
    const parsed = new URL(valid);
    if (
        parsed.protocol !== 'https:' ||
        parsed.hostname === 'localhost' ||
        parsed.hostname === '127.0.0.1' ||
        parsed.hostname === '[::1]'
    ) {
        return null;
    }
    return parsed.origin.toLowerCase();
}

/**
 * Resolves the `homepage` written into `.package-stage/package.json` for `electron-builder`.
 *
 * `electron-builder` resolves `metadata.homepage || devMetadata.homepage` (in `AppInfo.computePackageUrl`),
 * where `devMetadata` is `packages/DesktopApp/package.json` (`https://memberjunction.org`).
 * Deleting `homepage` from the staged `package.json` therefore causes branded `.deb` / Windows signing
 * metadata to inherit `https://memberjunction.org`.
 *
 * For branded builds, resolves in order:
 *   1. `MJ_DESKTOP_HOMEPAGE` env override
 *   2. `links.homepageUrl`
 *   3. `links.supportUrl`
 *   4. `links.docsUrl`
 *   5. `https://<first associatedDomain>`
 *   6. Non-loopback `https://` origin of `api.explorerUrl`
 * If none resolve, throws at packaging time rather than silently falling back to MemberJunction.
 */
export function ResolveDesktopPackageHomepage({ loadedBrand, safeBrandRuntime, env = {}, sourcePkg = {} }) {
    const rawEnvHomepage = typeof env?.MJ_DESKTOP_HOMEPAGE === 'string' ? env.MJ_DESKTOP_HOMEPAGE.trim() : '';
    if (rawEnvHomepage.length > 0) {
        const validEnvHomepage = readValidHomepageUrl(rawEnvHomepage);
        if (!validEnvHomepage) {
            throw new Error(
                `Invalid MJ_DESKTOP_HOMEPAGE="${rawEnvHomepage}": must be a valid http:// or https:// URL without credentials or whitespace.`
            );
        }
        return validEnvHomepage;
    }

    if (!loadedBrand) {
        return sourcePkg?.homepage || 'https://memberjunction.org';
    }

    const safeLinks = safeBrandRuntime?.links ?? {};
    const rawLinks = loadedBrand?.payload?.links ?? {};
    const linkCandidates = [
        safeLinks.homepageUrl,
        rawLinks.homepageUrl,
        safeLinks.supportUrl,
        rawLinks.supportUrl,
        safeLinks.docsUrl,
        rawLinks.docsUrl,
    ];
    for (const candidate of linkCandidates) {
        const valid = readValidHomepageUrl(candidate);
        if (valid) {
            return valid;
        }
    }

    const associatedDomains = [
        ...(Array.isArray(safeBrandRuntime?.identity?.associatedDomains)
            ? safeBrandRuntime.identity.associatedDomains
            : []),
        ...(Array.isArray(loadedBrand?.payload?.identity?.associatedDomains)
            ? loadedBrand.payload.identity.associatedDomains
            : []),
    ];
    for (const domain of associatedDomains) {
        const domainUrl = homepageUrlFromAssociatedDomain(domain);
        if (domainUrl) {
            return domainUrl;
        }
    }

    const explorerOrigin = nonLoopbackHttpsOrigin(safeBrandRuntime?.api?.explorerUrl);
    if (explorerOrigin) {
        return explorerOrigin;
    }

    const slug = safeBrandRuntime?.slug || 'branded-desktop';
    throw new Error(
        `Cannot stage branded desktop package "${slug}" without a resolvable homepage URL. ` +
            `Set links.homepageUrl, links.supportUrl, links.docsUrl, identity.associatedDomains, ` +
            `api.explorerUrl, or MJ_DESKTOP_HOMEPAGE so electron-builder does not fall back to ` +
            `packages/DesktopApp/package.json's MemberJunction homepage.`
    );
}

export function PrepareDesktopPackageStage(options = {}) {
    const root = options.pkgRoot ?? pkgRoot;
    const outDir = options.stageDir ?? stageDir;
    const env = options.env ?? process.env;

    const preloadPath = join(root, 'dist', 'preload', 'electron-preload.cjs');
    const screenPickerPreloadPath = join(root, 'dist', 'preload', 'screen-picker-preload.cjs');
    const { rendererSourceDir, rendererIndexPath, isBundledExplorer } = ResolveRendererSourceDir(root, env);
    if (!existsSync(preloadPath) || !existsSync(screenPickerPreloadPath) || !existsSync(rendererIndexPath)) {
        throw new Error(
            `Missing built DesktopApp artifacts (${preloadPath}, ${screenPickerPreloadPath}, or ${rendererIndexPath}). Run \`pnpm run build\` first.`
        );
    }

    const sourcePkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    const loadedBrand = LoadDesktopBrandConfig(env, options.brandConfigPath);
    const safeBrandRuntime = BuildSafeDesktopBrandRuntimeConfig(loadedBrand, {}, env);
    const resolvedHomepage = ResolveDesktopPackageHomepage({
        loadedBrand,
        safeBrandRuntime,
        env,
        sourcePkg,
    });

    rmSync(outDir, { recursive: true, force: true });
    mkdirSync(join(outDir, 'dist', 'main'), { recursive: true });
    mkdirSync(join(outDir, 'dist', 'preload'), { recursive: true });
    mkdirSync(join(outDir, 'dist', 'renderer'), { recursive: true });
    mkdirSync(join(outDir, 'src', 'renderer'), { recursive: true });

    // 1. Bundle Electron main entrypoint into self-contained ESM (inlining L0 workspace deps).
    // Inject a `createRequire` shim banner so bundled CJS transitive deps (e.g. `debug`) can
    // call `require('tty')` / `require('os')` cleanly inside ESM while preserving `import.meta.url`.
    const esbuildBin = resolveEsbuildBinary();
    execFileSync(
        esbuildBin,
        [
            join(root, 'src', 'main', 'electron-main.ts'),
            '--bundle',
            '--platform=node',
            '--format=esm',
            '--target=node22',
            '--external:electron',
            '--external:electron-updater',
            "--banner:js=import { createRequire as __mjCreateRequire } from 'node:module'; const require = __mjCreateRequire(import.meta.url);",
            `--outfile=${join(outDir, 'dist', 'main', 'electron-main.js')}`,
        ],
        {
            cwd: root,
            stdio: 'inherit',
            shell: process.platform === 'win32',
        }
    );

    // 2. Copy preload CJS bundles, compiled Angular renderer (or optional bundled Explorer SPA), tray assets, and fallback shells
    cpSync(preloadPath, join(outDir, 'dist', 'preload', 'electron-preload.cjs'));
    cpSync(screenPickerPreloadPath, join(outDir, 'dist', 'preload', 'screen-picker-preload.cjs'));
    cpSync(rendererSourceDir, join(outDir, 'dist', 'renderer'), {
        recursive: true,
        dereference: true,
    });
    if (isBundledExplorer) {
        console.log(
            `Bundled Explorer mode active (MJ_DESKTOP_BUNDLED_EXPLORER_DIR): staged ${rendererSourceDir} into ${join(outDir, 'dist', 'renderer')}.`
        );
    }
    if (existsSync(join(root, 'assets'))) {
        cpSync(join(root, 'assets'), join(outDir, 'assets'), {
            recursive: true,
            dereference: true,
        });
    }

    // 2b. Overlay stamped brand runtime fallback (`brand-config.json`), OpenApps manifest, and tray icons
    mkdirSync(join(outDir, 'assets'), { recursive: true });
    writeFileSync(
        join(outDir, 'assets', 'brand-config.json'),
        `${JSON.stringify(safeBrandRuntime, null, 2)}\n`,
        'utf8'
    );
    writeFileSync(
        join(outDir, 'assets', 'open-apps-manifest.json'),
        `${JSON.stringify(
            {
                schemaVersion: '1.0',
                brandSlug: safeBrandRuntime.slug,
                openApps: safeBrandRuntime.openApps,
            },
            null,
            2
        )}\n`,
        'utf8'
    );
    if (loadedBrand?.payload?.assets?.desktop) {
        const desktopAssets = loadedBrand.payload.assets.desktop;
        const resolveAsset = (candidate) =>
            typeof candidate === 'string' && candidate.trim().length > 0
                ? isAbsolute(candidate)
                    ? candidate
                    : resolve(loadedBrand.baseDir, candidate)
                : null;
        mkdirSync(join(outDir, 'assets', 'tray'), { recursive: true });
        for (const [key, destName] of [
            ['trayIconPath', 'tray-icon.png'],
            ['trayTemplatePath', 'trayTemplate.png'],
            ['trayTemplate2xPath', 'trayTemplate@2x.png'],
        ]) {
            const srcPath = resolveAsset(desktopAssets[key]);
            if (srcPath && existsSync(srcPath)) {
                cpSync(srcPath, join(outDir, 'assets', 'tray', destName));
            }
        }
    }
    for (const fileName of [
        'offline.html',
        'offline.js',
        'desktop-preview.html',
        'desktop-preview.js',
        'screen-picker.html',
        'screen-picker.js',
    ]) {
        const srcFile = join(root, 'src', 'renderer', fileName);
        if (existsSync(srcFile)) {
            cpSync(srcFile, join(outDir, 'src', 'renderer', fileName));
        }
    }

    // 3. Stage @memberjunction/ui-primitives-core tokens.css & primitives.css
    const tokensCssPath = require.resolve('@memberjunction/ui-primitives-core/tokens.css');
    const uiStylesSrcDir = dirname(tokensCssPath);
    const uiPkgStageDir = join(outDir, 'node_modules', '@memberjunction', 'ui-primitives-core');
    mkdirSync(join(uiPkgStageDir, 'styles'), { recursive: true });
    for (const cssFile of ['tokens.css', 'primitives.css']) {
        cpSync(join(uiStylesSrcDir, cssFile), join(uiPkgStageDir, 'styles', cssFile));
    }
    writeFileSync(
        join(uiPkgStageDir, 'package.json'),
        `${JSON.stringify(
            {
                name: '@memberjunction/ui-primitives-core',
                version: sourcePkg.version,
                exports: {
                    './tokens.css': './styles/tokens.css',
                    './primitives.css': './styles/primitives.css',
                },
            },
            null,
            2
        )}\n`,
        'utf8'
    );

    // 4. Stage electron-updater + its minimal runtime dependency tree
    const visited = new Set();
    CopyRuntimePackageTree('electron-updater', root, join(outDir, 'node_modules'), visited);

    // 5. Write minimal runtime package.json for electron-builder
    const brandDesktop = loadedBrand?.payload?.identity?.desktop ?? {};
    const runtimePkg = {
        name:
            env.MJ_DESKTOP_PACKAGE_NAME?.trim() ||
            (loadedBrand ? safeBrandRuntime.slug : 'memberjunction-desktop'),
        version: env.MJ_DESKTOP_VERSION?.trim() || sourcePkg.version,
        description:
            env.MJ_DESKTOP_DESCRIPTION?.trim() ||
            (loadedBrand ? `${safeBrandRuntime.productName} Desktop Application` : sourcePkg.description),
        homepage: resolvedHomepage,
        author:
            env.MJ_DESKTOP_AUTHOR?.trim() ||
            brandDesktop.maintainer?.trim() ||
            (loadedBrand ? safeBrandRuntime.displayName : 'MemberJunction'),
        license: sourcePkg.license || 'BUSL-1.1',
        type: 'module',
        main: 'dist/main/electron-main.js',
        dependencies: {
            'electron-updater': sourcePkg.dependencies['electron-updater'],
        },
    };
    writeFileSync(join(outDir, 'package.json'), `${JSON.stringify(runtimePkg, null, 2)}\n`, 'utf8');

    console.log(
        `Staged @memberjunction/desktop-app (${runtimePkg.version}) in ${outDir} with ${visited.size} runtime updater module(s).`
    );
    return { stageDir: outDir, runtimePackageJson: runtimePkg };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
    PrepareDesktopPackageStage();
}
