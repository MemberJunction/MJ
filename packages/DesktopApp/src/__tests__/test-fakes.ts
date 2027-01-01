/**
 * @fileoverview Strongly typed Electron host test doubles for headless Vitest suites.
 * Mirrors real Electron host contracts without downloading native Electron binaries.
 */

import type { JsonValue } from '@memberjunction/interactive-component-types';
import type {
    DesktopMediaAccessStatus,
    DesktopMediaPermissionKind,
    DesktopPlatform,
    DisplayBounds,
    ElectronAlwaysOnTopLevel,
    ElectronAppEventName,
    ElectronAppEventPayload,
    ElectronAppHost,
    ElectronApplicationMenuHost,
    ElectronApplicationMenuItem,
    ElectronAppPathName,
    ElectronAutoUpdaterCheckResult,
    ElectronAutoUpdaterEventName,
    ElectronAutoUpdaterEventPayload,
    ElectronAutoUpdaterHost,
    ElectronBrowserWindow,
    ElectronBrowserWindowFactory,
    ElectronBrowserWindowOptions,
    ElectronContextBridgeHost,
    ElectronDesktopCapturerHost,
    ElectronDesktopCapturerOptions,
    ElectronDisplay,
    ElectronDisplayMediaGrant,
    ElectronDisplayMediaRequestDetails,
    ElectronGlobalShortcutHost,
    ElectronIpcInvokeContext,
    ElectronIpcMainHost,
    ElectronIpcRendererHost,
    ElectronNotificationFactory,
    ElectronNotificationInstance,
    ElectronNotificationOptions,
    ElectronProtocolHost,
    ElectronProtocolRequest,
    ElectronProtocolResponse,
    ElectronRelaunchOptions,
    ElectronSafeStorageHost,
    ElectronScreenHost,
    ElectronSessionPermissionRequest,
    ElectronSessionPermissionsHost,
    ElectronShellExternalHost,
    ElectronSystemPreferencesHost,
    ElectronTrayHost,
    ElectronTrayMenuItem,
    ElectronWindowEventName,
    RawDesktopCaptureSource,
} from '../contracts/electron-host.js';

export class FakeElectronAppHost implements ElectronAppHost {
    public readonly Platform: DesktopPlatform;
    public Version: string;
    public Locale = 'en-US';
    public Packaged = true;
    public BadgeCount = 0;
    public RegisteredProtocols: string[] = [];
    public AppUserModelId: string | null = null;
    public LoginItemSettings: {
        OpenAtLogin: boolean;
        OpenAsHidden?: boolean;
        WasOpenedAtLogin?: boolean;
        WasOpenedAsHidden?: boolean;
        Args?: readonly string[];
    } = {
        OpenAtLogin: false,
    };
    public LastGetLoginItemOptions: { readonly Args?: readonly string[] } | undefined;
    public FocusCalls = 0;
    public RelaunchCalls: ElectronRelaunchOptions[] = [];
    public QuitCount = 0;
    public readonly UserDataPath: string;

    private readonly listeners = new Map<ElectronAppEventName, Set<(payload?: ElectronAppEventPayload) => void>>();

    constructor(platform: DesktopPlatform = 'darwin', version: string = '6.3.0-edge.2', userDataPath = '/tmp/mj-desktop-test') {
        this.Platform = platform;
        this.Version = version;
        this.UserDataPath = userDataPath;
    }

    public GetVersion(): string {
        return this.Version;
    }

    public GetPlatform(): DesktopPlatform {
        return this.Platform;
    }

    public GetPath(name: ElectronAppPathName): string {
        return `${this.UserDataPath}/${name}`;
    }

    public IsPackaged(): boolean {
        return this.Packaged;
    }

    public GetLocale(): string {
        return this.Locale;
    }

    public SetAsDefaultProtocolClient(protocol: string): boolean {
        if (!this.RegisteredProtocols.includes(protocol)) {
            this.RegisteredProtocols.push(protocol);
        }
        return true;
    }

    public SetAppUserModelId(appId: string): void {
        this.AppUserModelId = appId;
    }

    public GetLoginItemSettings(options?: { readonly Args?: readonly string[] }): {
        readonly OpenAtLogin: boolean;
        readonly OpenAsHidden?: boolean;
        readonly WasOpenedAtLogin?: boolean;
        readonly WasOpenedAsHidden?: boolean;
    } {
        this.LastGetLoginItemOptions = options;
        return {
            OpenAtLogin: this.LoginItemSettings.OpenAtLogin,
            ...(this.LoginItemSettings.OpenAsHidden !== undefined
                ? { OpenAsHidden: this.LoginItemSettings.OpenAsHidden }
                : {}),
            ...(this.LoginItemSettings.WasOpenedAtLogin !== undefined
                ? { WasOpenedAtLogin: this.LoginItemSettings.WasOpenedAtLogin }
                : {}),
            ...(this.LoginItemSettings.WasOpenedAsHidden !== undefined
                ? { WasOpenedAsHidden: this.LoginItemSettings.WasOpenedAsHidden }
                : {}),
        };
    }

    public SetLoginItemSettings(settings: {
        readonly OpenAtLogin: boolean;
        readonly OpenAsHidden?: boolean;
        readonly Args?: readonly string[];
    }): void {
        this.LoginItemSettings = { ...settings };
    }

    public Focus(): void {
        this.FocusCalls += 1;
    }

    public RequestSingleInstanceLock(): boolean {
        return true;
    }

    public SetBadgeCount(count: number): boolean {
        this.BadgeCount = count;
        return true;
    }

    public GetBadgeCount(): number {
        return this.BadgeCount;
    }

    public Quit(): void {
        this.QuitCount += 1;
    }

    public Relaunch(options?: ElectronRelaunchOptions): void {
        this.RelaunchCalls.push(options ?? {});
    }

    public async WhenReady(): Promise<void> {
        this.Emit('ready');
    }

    public On(event: ElectronAppEventName, listener: (payload?: ElectronAppEventPayload) => void): () => void {
        const set = this.listeners.get(event) ?? new Set();
        set.add(listener);
        this.listeners.set(event, set);
        return () => set.delete(listener);
    }

    public Emit(event: ElectronAppEventName, payload?: ElectronAppEventPayload): void {
        for (const listener of Array.from(this.listeners.get(event) ?? [])) {
            listener(payload);
        }
    }
}

export class FakeBrowserWindow implements ElectronBrowserWindow {
    public readonly Id: number;
    public readonly Options: ElectronBrowserWindowOptions;
    public LoadedUrls: string[] = [];
    public SentMessages: Array<{ Channel: string; Payload: JsonValue }> = [];
    public Visible: boolean;
    public Focused = false;
    public Destroyed = false;
    public Minimized = false;
    public Maximized = false;
    public FullScreen = false;
    public OverlayBadgeCount = 0;
    public AlwaysOnTop: boolean;
    public AlwaysOnTopLevel?: ElectronAlwaysOnTopLevel;
    public IgnoreMouseEvents = false;
    public ForwardMouseEvents = false;
    private bounds: DisplayBounds;
    private readonly listeners = new Map<ElectronWindowEventName, Set<() => void>>();
    private readonly beforeCloseListeners = new Set<(preventDefault: () => void) => void>();

    constructor(id: number, options: ElectronBrowserWindowOptions) {
        this.Id = id;
        this.Options = options;
        this.Visible = options.Show ?? true;
        this.AlwaysOnTop = options.AlwaysOnTop ?? false;
        this.AlwaysOnTopLevel = options.AlwaysOnTopLevel;
        this.bounds = {
            X: options.X ?? 0,
            Y: options.Y ?? 0,
            Width: options.Width,
            Height: options.Height,
        };
    }

    public async LoadURL(url: string): Promise<void> {
        this.LoadedUrls.push(url);
    }

    public ShowCalls = 0;
    public ShowInactiveCalls = 0;

    public Show(): void {
        this.ShowCalls += 1;
        this.Visible = true;
    }

    public ShowInactive(): void {
        this.ShowInactiveCalls += 1;
        this.Visible = true;
    }

    public Hide(): void {
        this.Visible = false;
    }

    public Focus(): void {
        this.Focused = true;
        this.Emit('focus');
    }

    public Close(): void {
        let prevented = false;
        for (const listener of Array.from(this.beforeCloseListeners)) {
            listener(() => {
                prevented = true;
            });
        }
        if (prevented) {
            return;
        }
        this.Destroy();
    }

    public OnBeforeClose(listener: (preventDefault: () => void) => void): () => void {
        this.beforeCloseListeners.add(listener);
        return () => this.beforeCloseListeners.delete(listener);
    }

    public Restore(): void {
        this.Minimized = false;
    }

    public IsMinimized(): boolean {
        return this.Minimized;
    }

    public SetOverlayBadge(count: number): void {
        this.OverlayBadgeCount = count;
    }

    public Destroy(): void {
        if (!this.Destroyed) {
            this.Destroyed = true;
            this.Visible = false;
            this.Emit('closed');
        }
    }

    public IsDestroyed(): boolean {
        return this.Destroyed;
    }

    public IsVisible(): boolean {
        return this.Visible;
    }

    public GetBounds(): DisplayBounds {
        return { ...this.bounds };
    }

    public SetBounds(bounds: DisplayBounds): void {
        this.bounds = { ...bounds };
        this.Emit('move');
        this.Emit('resize');
    }

    public SetAlwaysOnTop(flag: boolean, level?: ElectronAlwaysOnTopLevel): void {
        this.AlwaysOnTop = flag;
        this.AlwaysOnTopLevel = level;
    }

    public SetIgnoreMouseEvents(ignore: boolean, options?: { Forward?: boolean }): void {
        this.IgnoreMouseEvents = ignore;
        this.ForwardMouseEvents = options?.Forward ?? false;
    }

    public Minimize(): void {
        this.Minimized = true;
    }

    public Maximize(): void {
        this.Maximized = true;
    }

    public Unmaximize(): void {
        this.Maximized = false;
    }

    public IsMaximized(): boolean {
        return this.Maximized;
    }

    public IsFullScreen(): boolean {
        return this.FullScreen;
    }

    public Send(channel: string, payload: JsonValue): void {
        this.SentMessages.push({ Channel: channel, Payload: payload });
    }

    public On(event: ElectronWindowEventName, listener: () => void): () => void {
        const set = this.listeners.get(event) ?? new Set();
        set.add(listener);
        this.listeners.set(event, set);
        return () => set.delete(listener);
    }

    public Emit(event: ElectronWindowEventName): void {
        for (const listener of Array.from(this.listeners.get(event) ?? [])) {
            listener();
        }
    }
}

export class FakeBrowserWindowFactory implements ElectronBrowserWindowFactory {
    public readonly CreatedWindows: FakeBrowserWindow[] = [];
    private nextId = 1;

    public CreateWindow(options: ElectronBrowserWindowOptions): FakeBrowserWindow {
        const win = new FakeBrowserWindow(this.nextId++, options);
        this.CreatedWindows.push(win);
        return win;
    }
}

export class FakeScreenHost implements ElectronScreenHost {
    public Displays: ElectronDisplay[];
    public CursorPoint: { X: number; Y: number } = { X: 0, Y: 0 };
    private readonly displayMetricsListeners = new Set<
        (display: ElectronDisplay, changedMetrics: readonly string[]) => void
    >();

    constructor(displays?: ElectronDisplay[]) {
        this.Displays = displays ?? [
            {
                Id: 'display-1',
                Bounds: { X: 0, Y: 0, Width: 1920, Height: 1080 },
                WorkArea: { X: 0, Y: 25, Width: 1920, Height: 1055 },
                ScaleFactor: 2,
            },
            {
                Id: 'display-2',
                Bounds: { X: 1920, Y: 0, Width: 2560, Height: 1440 },
                WorkArea: { X: 1920, Y: 25, Width: 2560, Height: 1415 },
                ScaleFactor: 1,
            },
        ];
    }

    public GetAllDisplays(): readonly ElectronDisplay[] {
        return this.Displays;
    }

    public GetPrimaryDisplay(): ElectronDisplay {
        return this.Displays[0];
    }

    public GetDisplayMatching(bounds: DisplayBounds): ElectronDisplay {
        const match = this.Displays.find(
            (d) =>
                bounds.X >= d.Bounds.X &&
                bounds.X < d.Bounds.X + d.Bounds.Width &&
                bounds.Y >= d.Bounds.Y &&
                bounds.Y < d.Bounds.Y + d.Bounds.Height
        );
        return match ?? this.GetPrimaryDisplay();
    }

    public GetCursorScreenPoint(): { readonly X: number; readonly Y: number } {
        return { X: this.CursorPoint.X, Y: this.CursorPoint.Y };
    }

    public OnDisplayMetricsChanged(
        listener: (display: ElectronDisplay, changedMetrics: readonly string[]) => void
    ): () => void {
        this.displayMetricsListeners.add(listener);
        return () => this.displayMetricsListeners.delete(listener);
    }

    public EmitDisplayMetricsChanged(display: ElectronDisplay, changedMetrics: readonly string[] = ['bounds']): void {
        for (const listener of Array.from(this.displayMetricsListeners)) {
            listener(display, changedMetrics);
        }
    }
}

export class FakeProtocolHost implements ElectronProtocolHost {
    public readonly Handlers = new Map<string, (request: ElectronProtocolRequest) => Promise<ElectronProtocolResponse>>();

    public Handle(scheme: string, handler: (request: ElectronProtocolRequest) => Promise<ElectronProtocolResponse>): void {
        this.Handlers.set(scheme, handler);
    }

    public IsSchemeRegistered(scheme: string): boolean {
        return this.Handlers.has(scheme);
    }

    public async Dispatch(request: ElectronProtocolRequest): Promise<ElectronProtocolResponse> {
        const scheme = new URL(request.Url).protocol.replace(/:$/, '');
        const handler = this.Handlers.get(scheme);
        if (!handler) {
            throw new Error(`No handler registered for scheme ${scheme}`);
        }
        return handler(request);
    }
}

export class FakeSafeStorageHost implements ElectronSafeStorageHost {
    public Available: boolean;
    private readonly prefix = 'ENC_SAFE_V1:';

    constructor(available: boolean = true) {
        this.Available = available;
    }

    public IsEncryptionAvailable(): boolean {
        return this.Available;
    }

    public EncryptString(plainText: string): Uint8Array {
        if (!this.Available) {
            throw new Error('Keychain locked');
        }
        const reversed = plainText.split('').reverse().join('');
        return new TextEncoder().encode(`${this.prefix}${reversed}`);
    }

    public DecryptString(encrypted: Uint8Array): string {
        if (!this.Available) {
            throw new Error('Keychain locked');
        }
        const decoded = new TextDecoder().decode(encrypted);
        if (!decoded.startsWith(this.prefix)) {
            throw new Error('Invalid encrypted payload');
        }
        return decoded.slice(this.prefix.length).split('').reverse().join('');
    }
}

export class FakeGlobalShortcutHost implements ElectronGlobalShortcutHost {
    public readonly Callbacks = new Map<string, () => void>();
    public ShouldFailRegistration = false;

    public Register(accelerator: string, callback: () => void): boolean {
        if (this.ShouldFailRegistration) {
            return false;
        }
        this.Callbacks.set(accelerator, callback);
        return true;
    }

    public Unregister(accelerator: string): void {
        this.Callbacks.delete(accelerator);
    }

    public UnregisterAll(): void {
        this.Callbacks.clear();
    }

    public IsRegistered(accelerator: string): boolean {
        return this.Callbacks.has(accelerator);
    }

    public Trigger(accelerator: string): void {
        this.Callbacks.get(accelerator)?.();
    }
}

export class FakeTrayHost implements ElectronTrayHost {
    public ToolTip = '';
    public Title = '';
    public UnreadBadgeCount = 0;
    public MenuItems: readonly ElectronTrayMenuItem[] = [];
    public Bounds: DisplayBounds = { X: 1620, Y: 0, Width: 28, Height: 24 };
    public Destroyed = false;
    private readonly clickListeners = new Set<(bounds?: DisplayBounds) => void>();

    public SetToolTip(text: string): void {
        this.ToolTip = text;
    }

    public SetTitle(title: string): void {
        this.Title = title;
    }

    public SetUnreadBadge(count: number): void {
        this.UnreadBadgeCount = count;
    }

    public SetContextMenu(items: readonly ElectronTrayMenuItem[]): void {
        this.MenuItems = items;
    }

    public GetBounds(): DisplayBounds {
        return this.Bounds;
    }

    public OnClick(listener: (bounds?: DisplayBounds) => void): () => void {
        this.clickListeners.add(listener);
        return () => this.clickListeners.delete(listener);
    }

    public TriggerClick(): void {
        for (const listener of Array.from(this.clickListeners)) {
            listener(this.Bounds);
        }
    }

    public Destroy(): void {
        this.Destroyed = true;
        this.clickListeners.clear();
    }
}

export class FakeNotificationInstance implements ElectronNotificationInstance {
    public readonly Options: ElectronNotificationOptions;
    public Shown = false;
    public Closed = false;
    private readonly clickListeners = new Set<() => void>();
    private readonly actionListeners = new Set<(idx: number) => void>();

    constructor(options: ElectronNotificationOptions) {
        this.Options = options;
    }

    public Show(): void {
        this.Shown = true;
    }

    public Close(): void {
        this.Closed = true;
    }

    public OnClick(listener: () => void): () => void {
        this.clickListeners.add(listener);
        return () => this.clickListeners.delete(listener);
    }

    public OnAction(listener: (actionIndex: number) => void): () => void {
        this.actionListeners.add(listener);
        return () => this.actionListeners.delete(listener);
    }

    public TriggerClick(): void {
        for (const l of Array.from(this.clickListeners)) {
            l();
        }
    }

    public TriggerAction(index: number): void {
        for (const l of Array.from(this.actionListeners)) {
            l(index);
        }
    }
}

export class FakeNotificationFactory implements ElectronNotificationFactory {
    public Supported = true;
    public DoNotDisturb = false;
    public readonly Created: FakeNotificationInstance[] = [];

    public IsSupported(): boolean {
        return this.Supported;
    }

    public IsDoNotDisturbActive(): boolean {
        return this.DoNotDisturb;
    }

    public Create(options: ElectronNotificationOptions): FakeNotificationInstance {
        const instance = new FakeNotificationInstance(options);
        this.Created.push(instance);
        return instance;
    }
}

export class FakeAutoUpdaterHost implements ElectronAutoUpdaterHost {
    public NextCheckResult: ElectronAutoUpdaterCheckResult | null = { UpdateAvailable: false };
    public CheckError: Error | null = null;
    public DownloadError: Error | null = null;
    public CheckCalls = 0;
    public DownloadCalls = 0;
    public QuitAndInstallCalls: Array<{ IsSilent?: boolean; IsForceRunAfter?: boolean }> = [];
    private readonly listeners = new Map<ElectronAutoUpdaterEventName, Set<(payload?: ElectronAutoUpdaterEventPayload) => void>>();

    public async CheckForUpdates(): Promise<ElectronAutoUpdaterCheckResult | null> {
        this.CheckCalls += 1;
        this.Emit('checking-for-update');
        if (this.CheckError) {
            throw this.CheckError;
        }
        return this.NextCheckResult;
    }

    public async DownloadUpdate(): Promise<void> {
        this.DownloadCalls += 1;
        if (this.DownloadError) {
            throw this.DownloadError;
        }
        this.Emit('download-progress', { Progress: { Percent: 50 } });
        this.Emit('download-progress', { Progress: { Percent: 100 } });
    }

    public QuitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void {
        this.QuitAndInstallCalls.push({ IsSilent: isSilent, IsForceRunAfter: isForceRunAfter });
    }

    public On(event: ElectronAutoUpdaterEventName, listener: (payload?: ElectronAutoUpdaterEventPayload) => void): () => void {
        const set = this.listeners.get(event) ?? new Set();
        set.add(listener);
        this.listeners.set(event, set);
        return () => set.delete(listener);
    }

    public Emit(event: ElectronAutoUpdaterEventName, payload?: ElectronAutoUpdaterEventPayload): void {
        for (const listener of Array.from(this.listeners.get(event) ?? [])) {
            listener(payload);
        }
    }
}

export class FakeIpcRendererHost implements ElectronIpcRendererHost {
    public readonly Invocations: Array<{ Channel: string; Payload?: JsonValue }> = [];
    public readonly Sent: Array<{ Channel: string; Payload?: JsonValue }> = [];
    private readonly handlers = new Map<string, (payload?: JsonValue) => Promise<JsonValue | void> | JsonValue | void>();
    private readonly listeners = new Map<string, Set<(payload: JsonValue | undefined) => void>>();

    public SetHandler(channel: string, handler: (payload?: JsonValue) => Promise<JsonValue | void> | JsonValue | void): void {
        this.handlers.set(channel, handler);
    }

    public async Invoke(channel: string, payload?: JsonValue): Promise<JsonValue | void> {
        this.Invocations.push({ Channel: channel, Payload: payload });
        const handler = this.handlers.get(channel);
        return handler ? handler(payload) : undefined;
    }

    public Send(channel: string, payload?: JsonValue): void {
        this.Sent.push({ Channel: channel, Payload: payload });
    }

    public On(channel: string, listener: (payload: JsonValue | undefined) => void): () => void {
        const set = this.listeners.get(channel) ?? new Set();
        set.add(listener);
        this.listeners.set(channel, set);
        return () => set.delete(listener);
    }

    public Emit(channel: string, payload?: JsonValue): void {
        for (const listener of Array.from(this.listeners.get(channel) ?? [])) {
            listener(payload);
        }
    }
}

export class FakeContextBridgeHost implements ElectronContextBridgeHost {
    public readonly Exposed = new Map<string, object>();

    public ExposeInMainWorld<T extends object>(apiKey: string, api: Readonly<T>): void {
        this.Exposed.set(apiKey, api);
    }
}

export class FakeShellExternalHost implements ElectronShellExternalHost {
    public readonly OpenedUrls: string[] = [];

    public async OpenExternal(url: string): Promise<boolean> {
        this.OpenedUrls.push(url);
        return true;
    }
}

export class FakeApplicationMenuHost implements ElectronApplicationMenuHost {
    public InstalledTemplate: readonly ElectronApplicationMenuItem[] = [];

    public SetApplicationMenu(template: readonly ElectronApplicationMenuItem[]): void {
        this.InstalledTemplate = template;
    }

    public GetApplicationMenuLabels(): readonly string[] {
        return this.InstalledTemplate
            .map((item) => item.Label)
            .filter((label): label is string => typeof label === 'string' && label.length > 0);
    }
}

export class FakeIpcMainHost implements ElectronIpcMainHost {
    public readonly Invocations: Array<{ Channel: string; Payload?: JsonValue; Context?: ElectronIpcInvokeContext }> = [];
    public readonly RemovedHandlers: string[] = [];
    private readonly handlers = new Map<
        string,
        (
            payload: JsonValue | undefined,
            context?: ElectronIpcInvokeContext
        ) => Promise<JsonValue | void> | JsonValue | void
    >();
    private readonly listeners = new Map<string, Set<(payload: JsonValue | undefined) => void>>();

    public Handle(
        channel: string,
        listener: (
            payload: JsonValue | undefined,
            context?: ElectronIpcInvokeContext
        ) => Promise<JsonValue | void> | JsonValue | void
    ): void {
        this.handlers.set(channel, listener);
    }

    public RemoveHandler(channel: string): void {
        this.handlers.delete(channel);
        this.RemovedHandlers.push(channel);
    }

    public On(channel: string, listener: (payload: JsonValue | undefined) => void): () => void {
        const set = this.listeners.get(channel) ?? new Set();
        set.add(listener);
        this.listeners.set(channel, set);
        return () => set.delete(listener);
    }

    public HasHandler(channel: string): boolean {
        return this.handlers.has(channel);
    }

    public ListRegisteredHandlers(): string[] {
        return Array.from(this.handlers.keys());
    }

    public async Invoke(
        channel: string,
        payload?: JsonValue,
        context?: ElectronIpcInvokeContext
    ): Promise<JsonValue | void> {
        this.Invocations.push({ Channel: channel, Payload: payload, Context: context });
        const handler = this.handlers.get(channel);
        if (!handler) {
            throw new Error(`No IPC handler registered for channel "${channel}".`);
        }
        return handler(payload, context);
    }

    public Emit(channel: string, payload?: JsonValue): void {
        for (const listener of Array.from(this.listeners.get(channel) ?? [])) {
            listener(payload);
        }
    }
}

export class FakeDesktopCapturerHost implements ElectronDesktopCapturerHost {
    public Sources: RawDesktopCaptureSource[] = [];
    public GetSourcesCalls: ElectronDesktopCapturerOptions[] = [];
    public ShouldThrow = false;

    public async GetSources(options: ElectronDesktopCapturerOptions): Promise<readonly RawDesktopCaptureSource[]> {
        this.GetSourcesCalls.push(options);
        if (this.ShouldThrow) {
            throw new Error('Simulated desktopCapturer failure');
        }
        return this.Sources;
    }
}

export class FakeSystemPreferencesHost implements ElectronSystemPreferencesHost {
    public StatusByKind: Record<DesktopMediaPermissionKind, DesktopMediaAccessStatus> = {
        microphone: 'not-determined',
        camera: 'not-determined',
        screen: 'not-determined',
    };
    public AskResultByKind: Record<'microphone' | 'camera', boolean> = {
        microphone: true,
        camera: true,
    };
    public AskCalls: Array<'microphone' | 'camera'> = [];
    public AccessibilityTrusted = false;
    public AccessibilityPromptCalls: boolean[] = [];

    public GetMediaAccessStatus(kind: DesktopMediaPermissionKind): DesktopMediaAccessStatus {
        return this.StatusByKind[kind];
    }

    public async AskForMediaAccess(kind: 'microphone' | 'camera'): Promise<boolean> {
        this.AskCalls.push(kind);
        const granted = this.AskResultByKind[kind];
        this.StatusByKind[kind] = granted ? 'granted' : 'denied';
        return granted;
    }

    public IsTrustedAccessibilityClient(prompt: boolean): boolean {
        this.AccessibilityPromptCalls.push(prompt);
        return this.AccessibilityTrusted;
    }
}

export class FakeSessionPermissionsHost implements ElectronSessionPermissionsHost {
    public PermissionRequestHandler: ((request: ElectronSessionPermissionRequest) => Promise<boolean> | boolean) | null =
        null;
    public PermissionCheckHandler: ((request: ElectronSessionPermissionRequest) => boolean) | null = null;
    public DisplayMediaRequestHandler:
        | ((request: ElectronDisplayMediaRequestDetails, respond: (grant: ElectronDisplayMediaGrant) => void) => Promise<void> | void)
        | null = null;

    public SetPermissionRequestHandler(
        handler: ((request: ElectronSessionPermissionRequest) => Promise<boolean> | boolean) | null
    ): void {
        this.PermissionRequestHandler = handler;
    }

    public SetPermissionCheckHandler(
        handler: ((request: ElectronSessionPermissionRequest) => boolean) | null
    ): void {
        this.PermissionCheckHandler = handler;
    }

    public SetDisplayMediaRequestHandler(
        handler:
            | ((
                  request: ElectronDisplayMediaRequestDetails,
                  respond: (grant: ElectronDisplayMediaGrant) => void
              ) => Promise<void> | void)
            | null
    ): void {
        this.DisplayMediaRequestHandler = handler;
    }
}
