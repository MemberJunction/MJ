import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FuseV1Options, FuseVersion } from '@electron/fuses';
import {
    CreateElectronAutoUpdaterHost,
    IsExecutedAsElectronMainEntry,
    StartDesktopElectronApp,
    type RawElectronAutoUpdater,
    type RawElectronBrowserWindow,
    type RawElectronMainModule,
} from '../main/electron-main.js';
import { DESKTOP_IPC_CHANNELS } from '../preload/desktop-preload-bridge.js';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '..', '..');

const tempDirs: string[] = [];

afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop();
        if (dir) {
            rmSync(dir, { recursive: true, force: true });
        }
    }
});

interface MockElectronHarness {
    readonly ElectronMod: RawElectronMainModule;
    readonly LoadedUrls: string[];
    readonly SentEvents: Array<{ Channel: string; Payload: unknown }>;
    readonly CreatedWindowCount: () => number;
    readonly QuitCallCount: () => number;
    readonly RegisteredIpcChannels: string[];
}

function createMockElectronHarness(
    userDataDir: string,
    version = '6.3.0-edge.5',
    options: { readonly SingleInstanceLockGranted?: boolean } = {}
): MockElectronHarness {
    const loadedUrls: string[] = [];
    const sentEvents: Array<{ Channel: string; Payload: unknown }> = [];
    const registeredIpcChannels: string[] = [];
    let nextWindowId = 1;
    let createdCount = 0;
    let quitCalls = 0;

    class MockRawBrowserWindow implements RawElectronBrowserWindow {
        public readonly id: number;
        public readonly webContents = {
            send: (channel: string, payload?: unknown) => {
                sentEvents.push({ Channel: channel, Payload: payload });
            },
            capturePage: async () => ({
                toPNG: () => Uint8Array.from([137, 80, 78, 71]),
            }),
            setWindowOpenHandler: () => undefined,
            on: () => undefined,
        };
        private destroyed = false;
        private visible = true;
        private bounds = { x: 100, y: 80, width: 1280, height: 820 };

        constructor(opts: { x?: number; y?: number; width?: number; height?: number }) {
            this.id = nextWindowId++;
            createdCount += 1;
            this.bounds = {
                x: opts.x ?? 100,
                y: opts.y ?? 80,
                width: opts.width ?? 1280,
                height: opts.height ?? 820,
            };
        }

        public async loadURL(url: string): Promise<void> {
            loadedUrls.push(url);
        }
        public show(): void {
            this.visible = true;
        }
        public hide(): void {
            this.visible = false;
        }
        public focus(): void {
            return;
        }
        public close(): void {
            this.destroyed = true;
        }
        public destroy(): void {
            this.destroyed = true;
        }
        public isDestroyed(): boolean {
            return this.destroyed;
        }
        public isVisible(): boolean {
            return this.visible;
        }
        public getBounds(): { x: number; y: number; width: number; height: number } {
            return { ...this.bounds };
        }
        public setBounds(bounds: { x: number; y: number; width: number; height: number }): void {
            this.bounds = { ...bounds };
        }
        public setAlwaysOnTop(): void {
            return;
        }
        public on(): void {
            return;
        }
    }

    const display = {
        id: 1,
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        workArea: { x: 0, y: 24, width: 1920, height: 1056 },
        scaleFactor: 2,
    };

    const electronMod: RawElectronMainModule = {
        App: {
            getVersion: () => version,
            getPath: () => userDataDir,
            isPackaged: false,
            getLocale: () => 'en-US',
            setAsDefaultProtocolClient: () => true,
            requestSingleInstanceLock: () => options.SingleInstanceLockGranted ?? true,
            quit: () => {
                quitCalls += 1;
            },
            relaunch: () => undefined,
            whenReady: async () => undefined,
            on: () => undefined,
        },
        BrowserWindow: MockRawBrowserWindow,
        Screen: {
            getAllDisplays: () => [display],
            getPrimaryDisplay: () => display,
            getDisplayMatching: () => display,
        },
        Protocol: {
            registerSchemesAsPrivileged: () => undefined,
            handle: () => undefined,
        },
        SafeStorage: {
            isEncryptionAvailable: () => true,
            encryptString: (text) => Buffer.from(text, 'utf8'),
            decryptString: (bytes) => Buffer.from(bytes).toString('utf8'),
        },
        GlobalShortcut: {
            register: () => true,
            unregister: () => undefined,
            unregisterAll: () => undefined,
            isRegistered: () => false,
        },
        Notification: class MockNotification {
            public static isSupported(): boolean {
                return true;
            }
            public show(): void {
                return;
            }
            public close(): void {
                return;
            }
            public on(): void {
                return;
            }
        },
        IpcMain: {
            handle: (channel) => {
                registeredIpcChannels.push(channel);
            },
            removeHandler: () => undefined,
            on: () => undefined,
        },
        Shell: {
            openExternal: async () => undefined,
        },
    };

    return {
        ElectronMod: electronMod,
        LoadedUrls: loadedUrls,
        SentEvents: sentEvents,
        CreatedWindowCount: () => createdCount,
        QuitCallCount: () => quitCalls,
        RegisteredIpcChannels: registeredIpcChannels,
    };
}

describe('Slice 1E: Desktop Packaging, Fuses, Signing & Auto-Updater', () => {
    it('pins electron, electron-updater, electron-builder, and @electron/fuses and resolves local workspace electron', async () => {
        const pkgJson = JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf8')) as {
            dependencies: Record<string, string>;
            devDependencies: Record<string, string>;
            scripts: Record<string, string>;
        };

        expect(pkgJson.dependencies['electron-updater']).toMatch(/^\d+\.\d+\.\d+/);
        expect(pkgJson.devDependencies['electron']).toMatch(/^35\.\d+\.\d+/);
        expect(pkgJson.devDependencies['electron-builder']).toMatch(/^\d+\.\d+\.\d+/);
        expect(pkgJson.devDependencies['@electron/fuses']).toMatch(/^\d+\.\d+\.\d+/);
        expect(pkgJson.scripts['dist:mac']).toContain('run-electron-builder.mjs --mac');
        expect(pkgJson.scripts['dist:win']).toContain('run-electron-builder.mjs --win');
        expect(pkgJson.scripts['dist:linux']).toContain('run-electron-builder.mjs --linux');

        const launcherUrl = pathToFileURL(join(pkgRoot, 'scripts', 'launch-electron.mjs')).href;
        const launcher = (await import(launcherUrl)) as {
            ResolveElectronCommand: (opts?: { pkgRoot?: string; env?: Record<string, string | undefined> }) => {
                command: string;
                args: string[];
            };
        };
        const resolved = launcher.ResolveElectronCommand({ pkgRoot, env: {} });
        expect(resolved.command).toContain(join('node_modules', '.bin', 'electron'));
        expect(resolved.command).not.toBe('npx');
    });

    it('builds brand-neutral & Slice 3A-parameterizable electron-builder config across macOS, Windows, and Linux', async () => {
        const configUrl = pathToFileURL(join(pkgRoot, 'electron-builder.config.mjs')).href;
        const mod = (await import(configUrl)) as {
            BuildElectronBuilderConfig: (
                options?: Record<string, string>,
                env?: Record<string, string | undefined>
            ) => {
                appId: string;
                productName: string;
                asar: boolean;
                protocols: Array<{ schemes: string[] }>;
                publish: Array<{ provider: string; url?: string; owner?: string; repo?: string; channel?: string }>;
                mac: {
                    hardenedRuntime: boolean;
                    gatekeeperAssess: boolean;
                    mergeASARs: boolean;
                    entitlements: string;
                    target: Array<{ target: string; arch: string[] }>;
                };
                win: {
                    target: Array<{ target: string; arch: string[] }>;
                    azureSignOptions?: {
                        endpoint: string;
                        codeSigningAccountName: string;
                        certificateProfileName: string;
                        publisherName: string;
                    };
                };
                nsis: { differentialPackage: boolean };
                linux: {
                    desktop: { entry: { Name: string; MimeType: string } };
                    target: Array<{ target: string; arch: string[] }>;
                };
            };
        };

        const defaults = mod.BuildElectronBuilderConfig({}, {});
        expect(defaults.appId).toBe('org.memberjunction.desktop');
        expect(defaults.productName).toBe('MemberJunction Desktop');
        expect(defaults.asar).toBe(true);
        expect(defaults.protocols[0]?.schemes).toEqual(['mj']);
        expect(defaults.publish[0]).toMatchObject({ provider: 'github', owner: 'MemberJunction', repo: 'MJ' });
        expect(defaults.mac.hardenedRuntime).toBe(true);
        expect(defaults.mac.gatekeeperAssess).toBe(false);
        expect(defaults.mac.mergeASARs).toBe(false);
        expect(defaults.mac.entitlements).toContain('entitlements.mac.plist');
        expect(defaults.mac.target.map((t) => t.target)).toEqual(['dmg', 'zip']);
        expect(defaults.win.target[0]?.target).toBe('nsis');
        expect(defaults.win.azureSignOptions).toBeUndefined();
        expect(defaults.nsis.differentialPackage).toBe(true);
        expect(defaults.linux.desktop.entry.Name).toBe('MJ: Desktop');
        expect(defaults.linux.desktop.entry.MimeType).toBe('x-scheme-handler/mj;');
        expect(defaults.linux.target.map((t) => t.target)).toEqual(['AppImage', 'deb']);

        // Slice 3A brand stamping & Azure Trusted Signing env gating
        const branded = mod.BuildElectronBuilderConfig(
            {
                appId: 'com.acme.memberhub.desktop',
                productName: 'Acme Member Hub',
                protocolScheme: 'acmehub',
                desktopFeedUrl: 'https://updates.acme-member-hub.example/desktop',
                updateChannel: 'beta',
                macArch: 'arm64,x64',
            },
            {
                AZURE_TRUSTED_SIGNING_ENDPOINT: 'https://eus.codesigning.azure.net/',
                AZURE_TRUSTED_SIGNING_ACCOUNT: 'acme-signing-acct',
                AZURE_TRUSTED_SIGNING_CERT_PROFILE: 'acme-desktop-profile',
                AZURE_TRUSTED_SIGNING_PUBLISHER: 'CN=Acme Member Hub Inc.',
            }
        );
        expect(branded.appId).toBe('com.acme.memberhub.desktop');
        expect(branded.productName).toBe('Acme Member Hub');
        expect(branded.protocols[0]?.schemes).toEqual(['acmehub']);
        expect(branded.publish[0]).toMatchObject({
            provider: 'generic',
            url: 'https://updates.acme-member-hub.example/desktop',
            channel: 'beta',
        });
        expect(branded.mac.target[0]?.arch).toEqual(['arm64', 'x64']);
        expect(branded.win.azureSignOptions).toMatchObject({
            endpoint: 'https://eus.codesigning.azure.net/',
            codeSigningAccountName: 'acme-signing-acct',
            certificateProfileName: 'acme-desktop-profile',
            publisherName: 'CN=Acme Member Hub Inc.',
        });
    });

    it('configures hardened @electron/fuses defaults and gates macOS notarization on Apple env vars', async () => {
        const afterPackUrl = pathToFileURL(join(pkgRoot, 'build', 'after-pack.mjs')).href;
        const afterPackMod = (await import(afterPackUrl)) as {
            BuildDesktopFusesConfig: (
                env?: Record<string, string | undefined>,
                opts?: { platform?: string; enableAsarIntegrity?: boolean }
            ) => Record<string | number, unknown>;
            ResolvePackagedElectronBinaryPath: (ctx: {
                electronPlatformName: string;
                appOutDir: string;
                packager: { executableName?: string; appInfo: { productFilename: string } };
            }) => string;
        };

        const prodFuses = afterPackMod.BuildDesktopFusesConfig({}, { platform: 'darwin', enableAsarIntegrity: true });
        expect(prodFuses.version).toBe(FuseVersion.V1);
        expect(prodFuses[FuseV1Options.RunAsNode]).toBe(false);
        expect(prodFuses[FuseV1Options.EnableCookieEncryption]).toBe(true);
        expect(prodFuses[FuseV1Options.EnableNodeOptionsEnvironmentVariable]).toBe(false);
        expect(prodFuses[FuseV1Options.EnableNodeCliInspectArguments]).toBe(false);
        expect(prodFuses[FuseV1Options.OnlyLoadAppFromAsar]).toBe(true);
        expect(prodFuses[FuseV1Options.EnableEmbeddedAsarIntegrityValidation]).toBe(true);

        expect(
            afterPackMod.ResolvePackagedElectronBinaryPath({
                electronPlatformName: 'darwin',
                appOutDir: '/tmp/out',
                packager: { appInfo: { productFilename: 'MemberJunction Desktop' } },
            })
        ).toBe(join('/tmp/out', 'MemberJunction Desktop.app'));
        expect(
            afterPackMod.ResolvePackagedElectronBinaryPath({
                electronPlatformName: 'win32',
                appOutDir: '/tmp/out',
                packager: { appInfo: { productFilename: 'MemberJunction Desktop' } },
            })
        ).toBe(join('/tmp/out', 'MemberJunction Desktop.exe'));

        const notarizeUrl = pathToFileURL(join(pkgRoot, 'build', 'notarize.mjs')).href;
        const notarizeMod = (await import(notarizeUrl)) as {
            NotarizeMacApp: (
                ctx: {
                    electronPlatformName: string;
                    appOutDir: string;
                    packager: { appInfo: { productFilename: string } };
                },
                env?: Record<string, string | undefined>,
                notarizeFn?: (opts: object) => Promise<void>
            ) => Promise<boolean>;
        };

        const fakeNotarize = vi.fn(async () => undefined);
        const macCtx = {
            electronPlatformName: 'darwin',
            appOutDir: '/tmp/release/mac-universal',
            packager: { appInfo: { productFilename: 'MemberJunction Desktop' } },
        };

        // Unsigned local build: skips cleanly when Apple env vars are absent
        expect(await notarizeMod.NotarizeMacApp(macCtx, {}, fakeNotarize)).toBe(false);
        expect(fakeNotarize).not.toHaveBeenCalled();

        // Signed CI build: invokes @electron/notarize when all 3 Apple secrets are provided
        expect(
            await notarizeMod.NotarizeMacApp(
                macCtx,
                {
                    APPLE_ID: 'release-bot@northstar-demo.example',
                    APPLE_APP_SPECIFIC_PASSWORD: 'xxxx-yyyy-zzzz-wwww',
                    APPLE_TEAM_ID: 'TEAM123456',
                },
                fakeNotarize
            )
        ).toBe(true);
        expect(fakeNotarize).toHaveBeenCalledWith({
            appPath: join('/tmp/release/mac-universal', 'MemberJunction Desktop.app'),
            appleId: 'release-bot@northstar-demo.example',
            appleIdPassword: 'xxxx-yyyy-zzzz-wwww',
            teamId: 'TEAM123456',
        });
    });

    it('ships valid macOS entitlements and generated .icns, .ico, and Linux PNG icons', () => {
        const entitlementsPath = join(pkgRoot, 'build', 'entitlements.mac.plist');
        const icnsPath = join(pkgRoot, 'build', 'icon.icns');
        const icoPath = join(pkgRoot, 'build', 'icon.ico');
        const pngPath = join(pkgRoot, 'build', 'icon.png');

        expect(existsSync(entitlementsPath)).toBe(true);
        const plist = readFileSync(entitlementsPath, 'utf8');
        expect(plist).toContain('com.apple.security.network.client');
        expect(plist).toContain('com.apple.security.device.audio-input');
        expect(plist).toContain('com.apple.security.device.camera');
        expect(plist).toContain('com.apple.security.cs.allow-jit');

        expect(existsSync(icnsPath)).toBe(true);
        expect(readFileSync(icnsPath).subarray(0, 4).toString('ascii')).toBe('icns');

        expect(existsSync(icoPath)).toBe(true);
        const icoBytes = readFileSync(icoPath);
        expect(icoBytes.readUInt16LE(0)).toBe(0);
        expect(icoBytes.readUInt16LE(2)).toBe(1);
        expect(icoBytes.readUInt16LE(4)).toBeGreaterThanOrEqual(5);

        expect(existsSync(pngPath)).toBe(true);
        expect(readFileSync(pngPath).subarray(0, 4)).toEqual(Buffer.from([137, 80, 78, 71]));
        for (const size of [16, 32, 48, 64, 128, 256, 512]) {
            expect(existsSync(join(pkgRoot, 'build', 'icons', `${size}x${size}.png`))).toBe(true);
        }
    });

    it('detects packaged app.asar main entries in IsExecutedAsElectronMainEntry without requiring script argv', () => {
        const asarEntry = '/Applications/MemberJunction Desktop.app/Contents/Resources/app.asar/dist/main/electron-main.js';
        const asarUrl = pathToFileURL(asarEntry).href;
        const electronVersions = { electron: '35.7.5', node: '22.14.0' };

        expect(
            IsExecutedAsElectronMainEntry(
                ['/Applications/MemberJunction Desktop.app/Contents/MacOS/MemberJunction Desktop'],
                asarUrl,
                electronVersions,
                false
            )
        ).toBe(true);

        // Packaged app opened via OS deep link passes `mj://...` as argv[1]
        expect(
            IsExecutedAsElectronMainEntry(
                ['/Applications/MemberJunction Desktop.app/Contents/MacOS/MemberJunction Desktop', 'mj://chat/conv-1'],
                asarUrl,
                electronVersions,
                false
            )
        ).toBe(true);

        // Packaged app launched with --capture-screenshot flag
        expect(
            IsExecutedAsElectronMainEntry(
                [
                    '/Applications/MemberJunction Desktop.app/Contents/MacOS/MemberJunction Desktop',
                    '--capture-screenshot=/tmp/1e.png',
                ],
                asarUrl,
                electronVersions,
                false
            )
        ).toBe(true);
    });

    it('respects electron-updater isUpdateAvailable, configures generic feed URL, and round-trips workspace snapshot across quitAndInstall relaunch', async () => {
        let configuredFeed: unknown = null;
        const listeners = new Map<string, Array<(payload?: object) => void>>();
        const quitAndInstallCalls: Array<{ isSilent?: boolean; isForceRunAfter?: boolean }> = [];
        let checkResponse: { isUpdateAvailable?: boolean; updateInfo?: { version?: string; releaseNotesUrl?: string } } = {
            isUpdateAvailable: false,
            updateInfo: { version: '6.3.0-edge.5' },
        };

        const rawUpdater: RawElectronAutoUpdater = {
            autoDownload: true,
            autoInstallOnAppQuit: false,
            setFeedURL: (opts) => {
                configuredFeed = opts;
            },
            checkForUpdates: async () => checkResponse,
            downloadUpdate: async () => {
                for (const fn of listeners.get('update-downloaded') ?? []) {
                    fn({ version: checkResponse.updateInfo?.version });
                }
            },
            quitAndInstall: (isSilent, isForceRunAfter) => {
                quitAndInstallCalls.push({ isSilent, isForceRunAfter });
            },
            on: (event, listener) => {
                const list = listeners.get(event) ?? [];
                list.push(listener);
                listeners.set(event, list);
            },
            removeListener: (event, listener) => {
                const list = listeners.get(event) ?? [];
                listeners.set(
                    event,
                    list.filter((fn) => fn !== listener)
                );
            },
        };

        const host = CreateElectronAutoUpdaterHost(rawUpdater, {
            FeedUrl: 'https://updates.northstar-ops.example/desktop',
            Channel: 'edge',
        });
        expect(rawUpdater.autoDownload).toBe(false);
        expect(rawUpdater.autoInstallOnAppQuit).toBe(true);
        expect(configuredFeed).toEqual({
            provider: 'generic',
            url: 'https://updates.northstar-ops.example/desktop',
            channel: 'edge',
        });

        // When electron-updater reports isUpdateAvailable: false, CheckForUpdates must NOT report an update
        const noUpdate = await host.CheckForUpdates();
        expect(noUpdate?.UpdateAvailable).toBe(false);

        // Full StartDesktopElectronApp -> UpdateCheck -> downloaded -> UpdateApply -> relaunch restore
        const userDataDir = mkdtempSync(join(tmpdir(), 'mj-desktop-update-restore-'));
        tempDirs.push(userDataDir);
        const harness1 = createMockElectronHarness(userDataDir, '6.3.0-edge.5');

        checkResponse = {
            isUpdateAvailable: true,
            updateInfo: { version: '6.4.0', releaseNotesUrl: 'https://releases.northstar-ops.example/6.4.0' },
        };

        const boot1 = await StartDesktopElectronApp({
            Argv: ['electron', 'dist/main/electron-main.js'],
            ElectronModule: harness1.ElectronMod,
            AutoUpdaterModule: rawUpdater,
            UserDataDir: userDataDir,
        });

        await boot1.AppShell.NavigateMain({ Route: 'dashboards', DashboardId: 'dash-ops-primary' });
        await boot1.AppShell.TearOffDashboard('dash-ops-tearoff');

        const checked = (await boot1.IpcRouter.InvokeChannel(DESKTOP_IPC_CHANNELS.UpdateCheck)) as {
            status?: string;
            targetVersion?: string;
        };
        expect(checked.status).toBe('ready-to-apply');
        expect(checked.targetVersion).toBe('6.4.0');

        // Verify main-to-renderer event broadcast emitted ready-to-apply for the Angular banner
        const emittedReady = harness1.SentEvents.some(
            (evt) =>
                evt.Channel === DESKTOP_IPC_CHANNELS.UpdateStateChanged &&
                typeof evt.Payload === 'object' &&
                evt.Payload !== null &&
                Reflect.get(evt.Payload, 'status') === 'ready-to-apply'
        );
        expect(emittedReady).toBe(true);

        // Apply update -> persists workspace snapshot to disk and triggers quitAndInstall(false, true)
        await boot1.IpcRouter.InvokeChannel(DESKTOP_IPC_CHANNELS.UpdateApply);
        expect(quitAndInstallCalls).toEqual([{ isSilent: false, isForceRunAfter: true }]);
        boot1.Dispose();

        // Relaunched instance boots into v6.4.0 and restores the saved workspace & torn-off dashboard
        const harness2 = createMockElectronHarness(userDataDir, '6.4.0');
        const boot2 = await StartDesktopElectronApp({
            Argv: ['electron', 'dist/main/electron-main.js'],
            ElectronModule: harness2.ElectronMod,
            UserDataDir: userDataDir,
        });

        expect(boot2.AppShell.CurrentNavigation.Route).toBe('dashboards');
        expect(boot2.AppShell.CurrentNavigation.DashboardId).toBe('dash-ops-primary');
        expect(boot2.AppShell.OpenDashboardWindows.has('dash-ops-tearoff')).toBe(true);
        // Main window must load with deterministic initial hash so Angular restores route even before IPC listener attaches
        expect(harness2.LoadedUrls[0]).toBe('app://mj-shell/index.html#/dashboards/dash-ops-primary');
        boot2.Dispose();
    });

    it('skips intermediate mac-universal temp dirs, disables unsupported Linux ASAR integrity fuse, and gates Darwin ad-hoc reset', async () => {
        const afterPackUrl = pathToFileURL(join(pkgRoot, 'build', 'after-pack.mjs')).href;
        const afterPackMod = (await import(afterPackUrl)) as {
            BuildDesktopFusesConfig: (
                env?: Record<string, string | undefined>,
                opts?: { platform?: string; isSignedMac?: boolean; enableAsarIntegrity?: boolean }
            ) => Record<string | number, unknown>;
            ApplyAfterPackFuses: (
                ctx: {
                    electronPlatformName: string;
                    appOutDir: string;
                    packager: { appInfo: { productFilename: string } };
                },
                env?: Record<string, string | undefined>,
                flipFn?: (binaryPath: string, config: object) => Promise<void>
            ) => Promise<boolean>;
        };

        const linuxFuses = afterPackMod.BuildDesktopFusesConfig({}, { platform: 'linux' });
        expect(linuxFuses[FuseV1Options.EnableEmbeddedAsarIntegrityValidation]).toBe(false);
        expect(linuxFuses.resetAdHocDarwinSignature).toBe(false);

        const linuxOverrideFuses = afterPackMod.BuildDesktopFusesConfig(
            { MJ_DESKTOP_ENABLE_ASAR_INTEGRITY: '1' },
            { platform: 'linux' }
        );
        expect(linuxOverrideFuses[FuseV1Options.EnableEmbeddedAsarIntegrityValidation]).toBe(true);

        const winFuses = afterPackMod.BuildDesktopFusesConfig({}, { platform: 'win32' });
        expect(winFuses[FuseV1Options.EnableEmbeddedAsarIntegrityValidation]).toBe(true);
        expect(winFuses.resetAdHocDarwinSignature).toBe(false);

        const unsignedMacFuses = afterPackMod.BuildDesktopFusesConfig({}, { platform: 'darwin', isSignedMac: false });
        expect(unsignedMacFuses[FuseV1Options.EnableEmbeddedAsarIntegrityValidation]).toBe(false);
        expect(unsignedMacFuses.resetAdHocDarwinSignature).toBe(true);

        const signedMacFuses = afterPackMod.BuildDesktopFusesConfig({}, { platform: 'darwin', isSignedMac: true });
        expect(signedMacFuses[FuseV1Options.EnableEmbeddedAsarIntegrityValidation]).toBe(true);
        expect(signedMacFuses.resetAdHocDarwinSignature).toBe(false);

        const flipSpy = vi.fn(async () => undefined);
        const skippedX64 = await afterPackMod.ApplyAfterPackFuses(
            {
                electronPlatformName: 'darwin',
                appOutDir: '/tmp/release/mac-universal-x64-temp',
                packager: { appInfo: { productFilename: 'MemberJunction Desktop' } },
            },
            {},
            flipSpy
        );
        const skippedArm64 = await afterPackMod.ApplyAfterPackFuses(
            {
                electronPlatformName: 'darwin',
                appOutDir: '/tmp/release/mac-universal-arm64-temp',
                packager: { appInfo: { productFilename: 'MemberJunction Desktop' } },
            },
            {},
            flipSpy
        );
        expect(skippedX64).toBe(false);
        expect(skippedArm64).toBe(false);
        expect(flipSpy).not.toHaveBeenCalled();

        const appliedFinal = await afterPackMod.ApplyAfterPackFuses(
            {
                electronPlatformName: 'darwin',
                appOutDir: '/tmp/release/mac-universal',
                packager: { appInfo: { productFilename: 'MemberJunction Desktop' } },
            },
            {},
            flipSpy
        );
        expect(appliedFinal).toBe(true);
        expect(flipSpy).toHaveBeenCalledTimes(1);
    });

    it('configures desktop-v tagNamePrefix and update channel for GitHub Releases, rawUpdater, and release workflow', async () => {
        const configUrl = pathToFileURL(join(pkgRoot, 'electron-builder.config.mjs')).href;
        const mod = (await import(configUrl)) as {
            BuildElectronBuilderConfig: (
                options?: Record<string, string>,
                env?: Record<string, string | undefined>
            ) => {
                publish: Array<{
                    provider: string;
                    owner?: string;
                    repo?: string;
                    tagNamePrefix?: string;
                    channel?: string;
                    releaseType?: string;
                }>;
            };
        };

        const latestCfg = mod.BuildElectronBuilderConfig({}, {});
        expect(latestCfg.publish[0]).toMatchObject({
            provider: 'github',
            owner: 'MemberJunction',
            repo: 'MJ',
            tagNamePrefix: 'desktop-v',
            channel: 'latest',
            releaseType: 'release',
        });

        const edgeCfg = mod.BuildElectronBuilderConfig({ updateChannel: 'edge' }, {});
        expect(edgeCfg.publish[0]).toMatchObject({
            provider: 'github',
            owner: 'MemberJunction',
            repo: 'MJ',
            tagNamePrefix: 'desktop-v',
            channel: 'edge',
            releaseType: 'prerelease',
        });

        // Simulate electron-updater's real `set channel` setter side-effect (flipping allowDowngrade = true)
        let storedChannel: string | null | undefined;
        let storedAllowDowngrade = false;
        const rawUpdater: RawElectronAutoUpdater = {
            autoDownload: true,
            autoInstallOnAppQuit: false,
            get channel() {
                return storedChannel;
            },
            set channel(val: string | null | undefined) {
                storedChannel = val;
                storedAllowDowngrade = true;
            },
            get allowDowngrade() {
                return storedAllowDowngrade;
            },
            set allowDowngrade(val: boolean) {
                storedAllowDowngrade = val;
            },
            checkForUpdates: async () => ({ isUpdateAvailable: false }),
            downloadUpdate: async () => undefined,
            quitAndInstall: () => undefined,
            on: () => undefined,
        };
        CreateElectronAutoUpdaterHost(rawUpdater, { Channel: 'edge' });
        expect(rawUpdater.channel).toBe('edge');
        expect(rawUpdater.allowDowngrade).toBe(false);

        const workflowContent = readFileSync(
            resolve(pkgRoot, '..', '..', '.github', 'workflows', 'desktop-release.yml'),
            'utf8'
        );
        expect(workflowContent).toContain('DESKTOP_VERSION="${REF_NAME#desktop-v}"');
        expect(workflowContent).toContain('MJ_DESKTOP_VERSION: ${{ steps.flags.outputs.version }}');
    });

    it('enforces single-instance lock and routes cold-start mj:// deep links from argv on Windows/Linux', async () => {
        const userDataDir = mkdtempSync(join(tmpdir(), 'mj-desktop-deeplink-'));
        tempDirs.push(userDataDir);

        // Secondary instance must quit immediately without creating windows or registering IPC handlers
        const secondaryHarness = createMockElectronHarness(userDataDir, '6.3.0-edge.5', {
            SingleInstanceLockGranted: false,
        });
        const secondaryBoot = await StartDesktopElectronApp({
            Argv: ['memberjunction-desktop', 'mj://dashboard/dash-exec-1'],
            ElectronModule: secondaryHarness.ElectronMod,
            UserDataDir: userDataDir,
        });
        expect(secondaryBoot.SecondaryInstanceExited).toBe(true);
        expect(secondaryHarness.QuitCallCount()).toBe(1);
        expect(secondaryHarness.CreatedWindowCount()).toBe(0);
        expect(secondaryHarness.RegisteredIpcChannels).toHaveLength(0);
        secondaryBoot.Dispose();

        // Primary instance acquires lock and routes cold-start mj:// deep link from argv
        const primaryHarness = createMockElectronHarness(userDataDir, '6.3.0-edge.5', {
            SingleInstanceLockGranted: true,
        });
        const primaryBoot = await StartDesktopElectronApp({
            Argv: ['memberjunction-desktop', 'mj://dashboard/dash-exec-1'],
            ElectronModule: primaryHarness.ElectronMod,
            UserDataDir: userDataDir,
        });
        expect(primaryBoot.SecondaryInstanceExited).toBeUndefined();
        expect(primaryHarness.QuitCallCount()).toBe(0);
        expect(primaryBoot.AppShell.CurrentNavigation.Route).toBe('dashboards');
        expect(primaryBoot.AppShell.CurrentNavigation.DashboardId).toBe('dash-exec-1');
        primaryBoot.Dispose();
    });

    it('handles circular runtime dependencies, nests conflicting transitive versions, and sets package homepage', async () => {
        const pkgJson = JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf8')) as { homepage?: string };
        expect(pkgJson.homepage).toBe('https://memberjunction.org');

        const prepareUrl = pathToFileURL(join(pkgRoot, 'scripts', 'prepare-package.mjs')).href;
        const prepareMod = (await import(prepareUrl)) as {
            CopyRuntimePackageTree: (
                packageName: string,
                fromDir: string,
                targetNodeModulesDir: string,
                visited: Set<string>
            ) => void;
        };

        const fixtureRoot = mkdtempSync(join(tmpdir(), 'mj-desktop-pkg-tree-'));
        tempDirs.push(fixtureRoot);

        // Build fixture: root -> pkg-a@1.0.0 -> (pkg-b@1.0.0, shared@1.0.0); pkg-b -> (pkg-a@1.0.0 [cycle], shared@2.0.0 [conflict])
        writeFileSync(join(fixtureRoot, 'package.json'), JSON.stringify({ name: 'fixture-root', version: '1.0.0' }));
        const modDir = join(fixtureRoot, 'node_modules');
        const pkgADir = join(modDir, 'pkg-a');
        const pkgBDir = join(modDir, 'pkg-b');
        const sharedV1Dir = join(modDir, 'shared');
        const sharedV2Dir = join(pkgBDir, 'node_modules', 'shared');
        for (const d of [pkgADir, pkgBDir, sharedV1Dir, sharedV2Dir]) {
            mkdirSync(d, { recursive: true });
        }
        writeFileSync(
            join(pkgADir, 'package.json'),
            JSON.stringify({ name: 'pkg-a', version: '1.0.0', dependencies: { shared: '1.0.0', 'pkg-b': '1.0.0' } })
        );
        writeFileSync(
            join(pkgBDir, 'package.json'),
            JSON.stringify({ name: 'pkg-b', version: '1.0.0', dependencies: { 'pkg-a': '1.0.0', shared: '2.0.0' } })
        );
        writeFileSync(join(sharedV1Dir, 'package.json'), JSON.stringify({ name: 'shared', version: '1.0.0' }));
        writeFileSync(join(sharedV2Dir, 'package.json'), JSON.stringify({ name: 'shared', version: '2.0.0' }));

        const stagedNodeModules = join(fixtureRoot, 'staged', 'node_modules');
        const visited = new Set<string>();
        prepareMod.CopyRuntimePackageTree('pkg-a', fixtureRoot, stagedNodeModules, visited);

        const topShared = JSON.parse(readFileSync(join(stagedNodeModules, 'shared', 'package.json'), 'utf8')) as {
            version: string;
        };
        const nestedShared = JSON.parse(
            readFileSync(join(stagedNodeModules, 'pkg-b', 'node_modules', 'shared', 'package.json'), 'utf8')
        ) as { version: string };
        expect(topShared.version).toBe('1.0.0');
        expect(nestedShared.version).toBe('2.0.0');
    });

    it('renders the Update ready — Restart banner in DesktopShellAppComponent using semantic design tokens only', () => {
        const shellComponentPath = join(pkgRoot, 'renderer-app', 'app', 'desktop-shell-app.component.ts');
        const content = readFileSync(shellComponentPath, 'utf8');
        expect(content).toContain('data-testid="desktop-update-banner"');
        expect(content).toContain('Update ready — Restart');
        expect(content).toContain('OnApplyUpdate()');
        expect(content).toContain('var(--mj-status-info-bg)');
        expect(content).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    });

    it('supports optional MJ_DESKTOP_BUNDLED_EXPLORER_DIR in prepare-package.mjs and fails fast on invalid paths', async () => {
        const prepareUrl = pathToFileURL(join(pkgRoot, 'scripts', 'prepare-package.mjs')).href;
        const prepareMod = (await import(prepareUrl)) as {
            ResolveRendererSourceDir: (
                root: string,
                env?: Record<string, string | undefined>
            ) => {
                rendererSourceDir: string;
                rendererIndexPath: string;
                isBundledExplorer: boolean;
            };
        };

        // Default lean local shell when env var is unset
        const defaultResolved = prepareMod.ResolveRendererSourceDir(pkgRoot, {});
        expect(defaultResolved.isBundledExplorer).toBe(false);
        expect(defaultResolved.rendererSourceDir).toBe(join(pkgRoot, 'dist', 'renderer'));

        // Valid bundled Explorer directory containing index.html
        const validExplorerDir = mkdtempSync(join(tmpdir(), 'mj-desktop-bundled-explorer-'));
        tempDirs.push(validExplorerDir);
        writeFileSync(join(validExplorerDir, 'index.html'), '<!doctype html><title>Bundled Explorer</title>', 'utf8');

        const bundledResolved = prepareMod.ResolveRendererSourceDir(pkgRoot, {
            MJ_DESKTOP_BUNDLED_EXPLORER_DIR: validExplorerDir,
        });
        expect(bundledResolved.isBundledExplorer).toBe(true);
        expect(bundledResolved.rendererSourceDir).toBe(validExplorerDir);
        expect(bundledResolved.rendererIndexPath).toBe(join(validExplorerDir, 'index.html'));

        // Missing directory fails fast with clear error
        expect(() =>
            prepareMod.ResolveRendererSourceDir(pkgRoot, {
                MJ_DESKTOP_BUNDLED_EXPLORER_DIR: join(validExplorerDir, 'does-not-exist'),
            })
        ).toThrow(/Invalid MJ_DESKTOP_BUNDLED_EXPLORER_DIR/);

        // Existing directory missing index.html fails fast with clear error
        const emptyExplorerDir = mkdtempSync(join(tmpdir(), 'mj-desktop-bundled-empty-'));
        tempDirs.push(emptyExplorerDir);
        expect(() =>
            prepareMod.ResolveRendererSourceDir(pkgRoot, {
                MJ_DESKTOP_BUNDLED_EXPLORER_DIR: emptyExplorerDir,
            })
        ).toThrow(/index\.html/);
    });

    it('preserves sanitized explorerUrl and allowedExplorerOrigins (including fail-closed []) in BuildSafeDesktopBrandRuntimeConfig', async () => {
        const configUrl = pathToFileURL(join(pkgRoot, 'electron-builder.config.mjs')).href;
        const mod = (await import(configUrl)) as {
            BuildSafeDesktopBrandRuntimeConfig: (loadedBrand?: { payload: Record<string, unknown> } | null) => {
                api: {
                    defaultServerUrl: string;
                    allowServerSwitching: boolean;
                    authDiscoveryMode: string;
                    explorerUrl?: string;
                    allowedExplorerOrigins?: string[];
                };
            };
        };

        const valid = mod.BuildSafeDesktopBrandRuntimeConfig({
            payload: {
                slug: 'acme-hub',
                displayName: 'Acme Hub',
                api: {
                    defaultServerUrl: 'https://api.acme.org/graphql',
                    allowServerSwitching: false,
                    authDiscoveryMode: 'catalog',
                    explorerUrl: 'https://App.Acme.org/portal/',
                    allowedExplorerOrigins: [
                        'https://app.acme.org/',
                        'https://APP.acme.org',
                        'http://localhost:4201/',
                        'http://insecure.acme.org',
                        'https://*.acme.org',
                        'https://user:pass@app.acme.org',
                        'https://app.acme.org/with-path',
                    ],
                },
            },
        });
        expect(valid.api.explorerUrl).toBe('https://app.acme.org/portal');
        expect(valid.api.allowedExplorerOrigins).toEqual(['https://app.acme.org', 'http://localhost:4201']);

        // Fail-closed: explicit array with zero valid entries preserves [] and drops explorerUrl
        const allInvalidAllowlist = mod.BuildSafeDesktopBrandRuntimeConfig({
            payload: {
                api: {
                    explorerUrl: 'https://app.acme.org',
                    allowedExplorerOrigins: ['https://*.acme.org', 'http://insecure.acme.org', 'javascript:alert(1)'],
                },
            },
        });
        expect(allInvalidAllowlist.api.allowedExplorerOrigins).toEqual([]);
        expect(allInvalidAllowlist.api.explorerUrl).toBeUndefined();

        // Omitted allowedExplorerOrigins stays undefined while preserving valid explorerUrl
        const omittedAllowlist = mod.BuildSafeDesktopBrandRuntimeConfig({
            payload: {
                api: {
                    explorerUrl: 'http://127.0.0.1:4201/',
                },
            },
        });
        expect(omittedAllowlist.api.explorerUrl).toBe('http://127.0.0.1:4201');
        expect(omittedAllowlist.api.allowedExplorerOrigins).toBeUndefined();

        // explorerUrl outside allowedExplorerOrigins is dropped fail-closed
        const outsideAllowlist = mod.BuildSafeDesktopBrandRuntimeConfig({
            payload: {
                api: {
                    explorerUrl: 'https://other.acme.org',
                    allowedExplorerOrigins: ['https://app.acme.org'],
                },
            },
        });
        expect(outsideAllowlist.api.explorerUrl).toBeUndefined();
        expect(outsideAllowlist.api.allowedExplorerOrigins).toEqual(['https://app.acme.org']);
    });

    it('stages screen-picker-preload.cjs, screen-picker.{html,js}, and branded explorerUrl/allowedExplorerOrigins in PrepareDesktopPackageStage', async () => {
        const prepareUrl = pathToFileURL(join(pkgRoot, 'scripts', 'prepare-package.mjs')).href;
        const prepareMod = (await import(prepareUrl)) as {
            PrepareDesktopPackageStage: (options?: {
                pkgRoot?: string;
                stageDir?: string;
                brandConfigPath?: string;
                env?: Record<string, string | undefined>;
            }) => { stageDir: string };
        };

        const tempRoot = mkdtempSync(join(tmpdir(), 'mj-desktop-stage-h1-'));
        tempDirs.push(tempRoot);
        const stageDir = join(tempRoot, '.package-stage');
        const brandPath = join(tempRoot, 'brand-stamped.json');
        writeFileSync(
            brandPath,
            JSON.stringify({
                schemaVersion: '1.0',
                slug: 'acme-hub',
                displayName: 'Acme Hub',
                api: {
                    defaultServerUrl: 'https://api.acme.org/graphql',
                    allowServerSwitching: false,
                    authDiscoveryMode: 'catalog',
                    explorerUrl: 'https://app.acme.org/',
                    allowedExplorerOrigins: ['https://app.acme.org', 'https://*.acme.org'],
                },
            }),
            'utf8'
        );

        prepareMod.PrepareDesktopPackageStage({
            pkgRoot,
            stageDir,
            brandConfigPath: brandPath,
            env: {},
        });

        expect(existsSync(join(stageDir, 'dist', 'preload', 'electron-preload.cjs'))).toBe(true);
        expect(existsSync(join(stageDir, 'dist', 'preload', 'screen-picker-preload.cjs'))).toBe(true);
        expect(existsSync(join(stageDir, 'src', 'renderer', 'offline.html'))).toBe(true);
        expect(existsSync(join(stageDir, 'src', 'renderer', 'offline.js'))).toBe(true);
        expect(existsSync(join(stageDir, 'src', 'renderer', 'screen-picker.html'))).toBe(true);
        expect(existsSync(join(stageDir, 'src', 'renderer', 'screen-picker.js'))).toBe(true);

        const stagedBrand = JSON.parse(readFileSync(join(stageDir, 'assets', 'brand-config.json'), 'utf8')) as {
            api: { explorerUrl?: string; allowedExplorerOrigins?: string[] };
        };
        expect(stagedBrand.api.explorerUrl).toBe('https://app.acme.org');
        expect(stagedBrand.api.allowedExplorerOrigins).toEqual(['https://app.acme.org']);
    });

    it('validates ?retryUrl= and uses Shell.ConnectWorkspace/SwitchWorkspace cleanly in offline.js', () => {
        const offlineScript = readFileSync(join(pkgRoot, 'src', 'renderer', 'offline.js'), 'utf8');

        function runOfflineScript(options: {
            readonly Search: string;
            readonly ConnectWorkspace?: (url: string) => Promise<boolean>;
            readonly SwitchWorkspace?: () => Promise<boolean>;
        }): {
            readonly ClickRetry: () => void;
            readonly ClickShell: () => void;
            readonly GetHref: () => string;
            readonly GetReloadCount: () => number;
        } {
            const listeners = new Map<string, () => void>();
            const makeButton = (id: string) => ({
                addEventListener: (event: string, fn: () => void) => {
                    if (event === 'click') {
                        listeners.set(id, fn);
                    }
                },
            });
            const elements: Record<string, object> = {
                'offline-diagnostics': { textContent: '' },
                'offline-retry-btn': makeButton('offline-retry-btn'),
                'offline-shell-btn': makeButton('offline-shell-btn'),
                'offline-theme-btn': makeButton('offline-theme-btn'),
            };
            let href = `app://mj-shell/offline.html${options.Search}`;
            let reloadCount = 0;
            const shellBridge: Record<string, unknown> = {};
            if (options.ConnectWorkspace) {
                shellBridge['ConnectWorkspace'] = options.ConnectWorkspace;
            }
            if (options.SwitchWorkspace) {
                shellBridge['SwitchWorkspace'] = options.SwitchWorkspace;
            }
            const fakeWindow = {
                location: {
                    search: options.Search,
                    get href() {
                        return href;
                    },
                    set href(value: string) {
                        href = value;
                    },
                    reload: () => {
                        reloadCount += 1;
                    },
                },
                mjDesktopBridge: {
                    Platform: 'darwin',
                    BridgeVersion: '1.0.0',
                    Shell: shellBridge,
                },
                matchMedia: () => ({ matches: false }),
                addEventListener: () => undefined,
            };
            const fakeDocument = {
                getElementById: (id: string) => elements[id] ?? null,
                documentElement: {
                    getAttribute: () => 'light',
                    setAttribute: () => undefined,
                },
            };
            vm.runInNewContext(offlineScript, {
                window: fakeWindow,
                document: fakeDocument,
                navigator: { onLine: true },
                URL,
                URLSearchParams,
                Promise,
            });
            return {
                ClickRetry: () => listeners.get('offline-retry-btn')?.(),
                ClickShell: () => listeners.get('offline-shell-btn')?.(),
                GetHref: () => href,
                GetReloadCount: () => reloadCount,
            };
        }

        // Valid HTTPS retryUrl with ConnectWorkspace available
        const connectSpy = vi.fn(async () => true);
        const switchSpy = vi.fn(async () => true);
        const withConnect = runOfflineScript({
            Search: `?retryUrl=${encodeURIComponent('https://app.acme.org/dashboards?tab=1')}`,
            ConnectWorkspace: connectSpy,
            SwitchWorkspace: switchSpy,
        });
        withConnect.ClickRetry();
        expect(connectSpy).toHaveBeenCalledWith('https://app.acme.org/dashboards?tab=1');
        withConnect.ClickShell();
        expect(switchSpy).toHaveBeenCalledTimes(1);
        expect(withConnect.GetHref()).toContain('app://mj-shell/offline.html');

        // Valid loopback HTTP retryUrl on older bridge without ConnectWorkspace falls back to location.href
        const fallbackLoopback = runOfflineScript({
            Search: `?retryUrl=${encodeURIComponent('http://localhost:4201/home')}`,
            SwitchWorkspace: vi.fn(async () => true),
        });
        fallbackLoopback.ClickRetry();
        expect(fallbackLoopback.GetHref()).toBe('http://localhost:4201/home');

        // Dangerous / insecure / credentialed retryUrl values are rejected -> Retry calls SwitchWorkspace()
        const badRetryUrls = [
            'http://insecure.acme.org/home',
            'https://user:pass@app.acme.org',
            'https://@app.acme.org',
            'javascript:alert(1)',
            'file:///etc/passwd',
            'https://app.acme.org/\r\nX-Injected: 1',
        ];
        for (const bad of badRetryUrls) {
            const badSwitchSpy = vi.fn(async () => true);
            const badConnectSpy = vi.fn(async () => true);
            const harness = runOfflineScript({
                Search: `?retryUrl=${encodeURIComponent(bad)}`,
                ConnectWorkspace: badConnectSpy,
                SwitchWorkspace: badSwitchSpy,
            });
            harness.ClickRetry();
            expect(badConnectSpy, `expected rejection for ${bad}`).not.toHaveBeenCalled();
            expect(badSwitchSpy, `expected SwitchWorkspace fallback for ${bad}`).toHaveBeenCalledTimes(1);
        }

        // Without retryUrl and without SwitchWorkspace, Retry reloads the page
        const noBridge = runOfflineScript({ Search: '' });
        noBridge.ClickRetry();
        expect(noBridge.GetReloadCount()).toBe(1);
    });
});
