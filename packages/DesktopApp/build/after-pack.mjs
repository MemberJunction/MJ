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
    const enableAsarIntegrity =
        options.enableAsarIntegrity ??
        (env.MJ_DESKTOP_ENABLE_ASAR_INTEGRITY === '1' ||
            (options.platform !== 'darwin' && env.MJ_DESKTOP_ENABLE_ASAR_INTEGRITY !== '0'));

    return {
        version: FuseVersion.V1,
        resetAdHocDarwinSignature: options.platform === 'darwin',
        [FuseV1Options.RunAsNode]: false,
        [FuseV1Options.EnableCookieEncryption]: true,
        [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
        [FuseV1Options.EnableNodeCliInspectArguments]: allowInspect,
        [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: Boolean(enableAsarIntegrity),
        [FuseV1Options.OnlyLoadAppFromAsar]: true,
    };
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
 * `electron-builder` `afterPack` entry point.
 */
export default async function afterPack(context) {
    const binaryPath = ResolvePackagedElectronBinaryPath(context);
    const platform = context.electronPlatformName;
    const isSignedMac =
        platform === 'darwin' &&
        Boolean(
            (process.env.CSC_LINK && process.env.CSC_LINK.trim().length > 0) ||
                (process.env.CSC_NAME && process.env.CSC_NAME.trim().length > 0)
        );
    const fuseConfig = BuildDesktopFusesConfig(process.env, {
        platform,
        // On macOS, EmbeddedAsarIntegrityValidation relies on signed Info.plist ElectronAsarIntegrity.
        // Enable automatically on signed macOS builds (or when explicitly requested via env) so
        // unsigned local macOS `--dir` verification builds boot cleanly on Apple Silicon.
        enableAsarIntegrity: platform === 'darwin' ? isSignedMac : true,
    });

    await flipFuses(binaryPath, fuseConfig);
    console.log(
        `[afterPack] Applied @electron/fuses to ${binaryPath} (platform=${platform}, inspect=${fuseConfig[FuseV1Options.EnableNodeCliInspectArguments]}, asarOnly=${fuseConfig[FuseV1Options.OnlyLoadAppFromAsar]}).`
    );
}
