import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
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
}

function createMockElectronHarness(userDataDir: string, version = '6.3.0-edge.5'): MockElectronHarness {
    const loadedUrls: string[] = [];
    const sentEvents: Array<{ Channel: string; Payload: unknown }> = [];
    let nextWindowId = 1;
    let createdCount = 0;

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
            quit: () => undefined,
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
            handle: () => undefined,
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
        boot2.Dispose();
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
});
