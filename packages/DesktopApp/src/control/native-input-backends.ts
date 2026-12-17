/**
 * @fileoverview Platform factory and intra-package barrel for native OS desktop input backends
 * (macOS, Windows, and Linux).
 */

import type {
    DesktopPlatform,
    ElectronScreenHost,
    ElectronSystemPreferencesHost,
} from '../contracts/electron-host.js';
import type { DesktopControlCommandRunner, INativeDesktopInputBackend } from './desktop-control-contracts.js';
import { LinuxDesktopInputBackend } from './linux-input-backend.js';
import { MacOSDesktopInputBackend } from './macos-input-backend.js';
import { WindowsDesktopInputBackend } from './windows-input-backend.js';

export * from './command-runner.js';
export * from './macos-input-backend.js';
export * from './windows-input-backend.js';
export * from './linux-input-backend.js';

/** Factory selecting the appropriate native OS input backend for `platform`. */
export function CreatePlatformDesktopInputBackend(options: {
    readonly Platform: DesktopPlatform;
    readonly SystemPreferencesHost?: ElectronSystemPreferencesHost;
    readonly ScreenHost?: ElectronScreenHost;
    readonly CommandRunner?: DesktopControlCommandRunner;
}): INativeDesktopInputBackend {
    switch (options.Platform) {
        case 'darwin':
            return new MacOSDesktopInputBackend({
                SystemPreferencesHost: options.SystemPreferencesHost,
                ScreenHost: options.ScreenHost,
                CommandRunner: options.CommandRunner,
            });
        case 'win32':
            return new WindowsDesktopInputBackend({
                ScreenHost: options.ScreenHost,
                CommandRunner: options.CommandRunner,
            });
        default:
            return new LinuxDesktopInputBackend({
                ScreenHost: options.ScreenHost,
                CommandRunner: options.CommandRunner,
            });
    }
}
