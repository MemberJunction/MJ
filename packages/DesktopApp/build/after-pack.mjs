/**
 * `electron-builder` `afterPack` hook applying `@electron/fuses` security hardening to the
 * packaged Electron binary across macOS, Windows, and Linux before code signing.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { FuseV1Options, FuseVersion, flipFuses } from '@electron/fuses';

/**
 * Builds the hardened `@electron/fuses` v1 configuration for MemberJunction Desktop:
 *  - Disables `RunAsNode` (blocks `ELECTRON_RUN_AS_NODE=1` arbitrary Node execution)
 *  - Enables `EnableCookieEncryption` (OS keychain-backed Chromium cookie encryption)
 *  - Disables `EnableNodeOptionsEnvironmentVariable` (blocks `NODE_OPTIONS` injection)
 *  - Disables `EnableNodeCliInspectArguments` in production builds (blocks `--inspect*`)
 *  - Enables `OnlyLoadAppFromAsar` (prevents loading unpacked JS from `Resources/app/`)
 */
export function BuildDesktopFusesConfig(env = process.env, options = {}) {
    const allowInspect = env.MJ_DESKTOP_ALLOW_INSPECT_FUSE === '1';
    const platform = options.platform;
    const isSignedMac = Boolean(options.isSignedMac);

    let enableAsarIntegrity;
    if (options.enableAsarIntegrity !== undefined) {
        enableAsarIntegrity = Boolean(options.enableAsarIntegrity);
    } else if (env.MJ_DESKTOP_ENABLE_ASAR_INTEGRITY === '1') {
        enableAsarIntegrity = true;
    } else if (env.MJ_DESKTOP_ENABLE_ASAR_INTEGRITY === '0') {
        enableAsarIntegrity = false;
    } else {
        // Electron embeds ASAR integrity metadata on Windows PE and signed macOS Info.plist only.
        // Linux builds embed no ASAR integrity metadata, so keep this disabled by default on Linux.
        enableAsarIntegrity = platform === 'win32' || (platform === 'darwin' && isSignedMac);
    }

    return {
        version: FuseVersion.V1,
        // Signed macOS builds are immediately signed with Developer ID entitlements by electron-builder's
        // doSignAfterPack step; only reset ad-hoc signatures for unsigned local macOS builds.
        resetAdHocDarwinSignature: platform === 'darwin' && !isSignedMac,
        [FuseV1Options.RunAsNode]: false,
        [FuseV1Options.EnableCookieEncryption]: true,
        [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
        [FuseV1Options.EnableNodeCliInspectArguments]: allowInspect,
        [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: enableAsarIntegrity,
        [FuseV1Options.OnlyLoadAppFromAsar]: true,
    };
}

/**
 * Returns `true` when `appOutDir` is one of `electron-builder`'s temporary single-arch staging
 * directories (`*-x64-temp` / `*-arm64-temp`) created during a macOS `universal` build.
 * Flipping fuses or ad-hoc signing inside those temp dirs mutates `_CodeSignature/CodeResources`
 * with arch-specific Mach-O hashes and causes `@electron/universal` `makeUniversalApp()` to abort.
 */
export function IsIntermediateUniversalPackDir(appOutDir) {
    if (typeof appOutDir !== 'string') {
        return false;
    }
    const normalized = appOutDir.replace(/[\\/]+$/, '');
    return /(?:^|[\\/]).*-(?:x64|arm64)-temp$/i.test(normalized);
}

/**
 * Resolves the packaged Electron binary path inside `electron-builder`'s `appOutDir`
 * across macOS (`.app` bundle), Windows (`.exe`), and Linux (executable).
 */
export function ResolvePackagedElectronBinaryPath(context) {
    const platform = context.electronPlatformName;
    const productFilename = context.packager.appInfo.productFilename;
    if (platform === 'darwin') {
        return join(context.appOutDir, `${productFilename}.app`);
    }
    if (platform === 'win32') {
        return join(context.appOutDir, `${productFilename}.exe`);
    }
    const executableName = context.packager.executableName || productFilename;
    const candidate = join(context.appOutDir, executableName);
    if (existsSync(candidate)) {
        return candidate;
    }
    return join(context.appOutDir, productFilename);
}

/**
 * Applies `@electron/fuses` to the packaged Electron binary, skipping intermediate
 * `*-x64-temp` / `*-arm64-temp` directories produced during macOS universal packaging.
 * Returns `true` when fuses were applied, or `false` when skipped.
 */
export async function ApplyAfterPackFuses(context, env = process.env, flipFusesFn = flipFuses) {
    if (IsIntermediateUniversalPackDir(context.appOutDir)) {
        console.log(
            `[afterPack] Skipping @electron/fuses for intermediate universal temp dir: ${context.appOutDir}`
        );
        return false;
    }

    const binaryPath = ResolvePackagedElectronBinaryPath(context);
    const platform = context.electronPlatformName;
    const isSignedMac =
        platform === 'darwin' &&
        Boolean(
            (env.CSC_LINK && env.CSC_LINK.trim().length > 0) ||
                (env.CSC_NAME && env.CSC_NAME.trim().length > 0)
        );
    const fuseConfig = BuildDesktopFusesConfig(env, {
        platform,
        isSignedMac,
    });

    await flipFusesFn(binaryPath, fuseConfig);
    console.log(
        `[afterPack] Applied @electron/fuses to ${binaryPath} (platform=${platform}, signedMac=${isSignedMac}, inspect=${fuseConfig[FuseV1Options.EnableNodeCliInspectArguments]}, asarIntegrity=${fuseConfig[FuseV1Options.EnableEmbeddedAsarIntegrityValidation]}, asarOnly=${fuseConfig[FuseV1Options.OnlyLoadAppFromAsar]}).`
    );
    return true;
}

/**
 * `electron-builder` `afterPack` entry point.
 */
export default async function afterPack(context) {
    await ApplyAfterPackFuses(context, process.env, flipFuses);
}
