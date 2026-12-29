/**
 * @fileoverview Opaque-origin sandboxed `<iframe>` Angular host component (`mj-component-frame-host`)
 * using `inject(DOCUMENT)` for multi-window Electron/Desktop safety, strict `sandbox="allow-scripts"`,
 * HTTPS + `app://` CSP enforcement, and fail-closed `BridgeHostDispatcher` RPC routing.
 * @module @memberjunction/ng-react/sandbox
 */

import { DOCUMENT } from '@angular/common';
import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  OnDestroy,
  Output,
  ViewChild,
  inject,
} from '@angular/core';
import { CompositeKey, KeyValuePair } from '@memberjunction/core';
import { ComponentSpec, JsonArray, JsonObject, OpenUserViewOptions } from '@memberjunction/interactive-component-types';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { resolveEntityRecordKey } from '@memberjunction/react-runtime';
import { GetInjectedDisplayNames, GetInjectedPrimitiveNames } from '../displays/host-registries';
import {
  BridgeHostDispatcher,
  SandboxHostMetadataProvider,
  SandboxHostOperationExecutor,
  SerializeBridgeEntityMetadataToJsonArray,
} from './bridge-data-provider';
import { ComponentAccessPolicy } from './component-access-policy';
import { BuildSandboxFrameConfig, BuildSandboxSrcDocHtml, GenerateSandboxNonce, SandboxFrameConfig, SandboxFrameConfigOptions } from './sandbox-frame-config';
import {
  CreateDestroyMessage,
  CreateInitMessage,
  IsSandboxErrorMessage,
  IsSandboxEventMessage,
  IsSandboxHeightMessage,
  IsSandboxReadyMessage,
  MessagePortLike,
  MessagePortSandboxTransport,
  SANDBOX_PROTOCOL_NAME,
  SandboxErrorPayload,
  SandboxEventPayload,
  SandboxHeightPayload,
  SandboxMessage,
  SandboxReadyPayload,
  SandboxTransportAdapter,
  SandboxTransportUnsubscribe,
} from './sandbox-protocol';

/**
 * Factory hook allowing hosts or test suites to inject a custom {@link SandboxTransportAdapter}
 * (for example, a Mobile WebView bridge or deterministic in-memory transport).
 */
export type SandboxTransportFactory = (channelId: string) => SandboxTransportAdapter;

/**
 * Default minimum height (px) applied to the sandboxed `<iframe>` before the frame
 * emits its initial `height` measurement.
 */
export const DEFAULT_SANDBOX_MIN_HEIGHT_PX = 160; // Default initial height (px) before frame ResizeObserver reports content height

interface MessageChannelRealmHost {
  MessageChannel?: new () => { port1: MessagePortLike; port2: MessagePortLike };
  MessagePort?: typeof MessagePort;
}

/**
 * Angular component that hosts an untrusted interactive {@link ComponentSpec} inside
 * an opaque-origin `<iframe sandbox="allow-scripts">` with strict CSP and fail-closed
 * `ComponentAccessPolicy` data bridging.
 */
@Component({
  standalone: false,
  selector: 'mj-component-frame-host',
  template: `
    <div class="mj-sandbox-host" [class.has-error]="HasError">
      <div #frameContainer class="mj-sandbox-frame-container"></div>
      @if (!IsReady && !HasError) {
        <div class="mj-sandbox-loading" role="status" aria-live="polite">
          <i class="fa-solid fa-shield-halved mj-sandbox-loading-icon" aria-hidden="true"></i>
          <span>Initializing sandboxed component...</span>
        </div>
      }
      @if (HasError) {
        <div class="mj-sandbox-error" role="alert">
          <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
          <span>{{ ErrorMessage || 'Sandboxed component failed to load.' }}</span>
        </div>
      }
    </div>
  `,
  styles: [
    `
      :host {
        display: block;
        width: 100%;
        height: 100%;
      }
      .mj-sandbox-host {
        position: relative;
        width: 100%;
        height: 100%;
        min-height: 160px;
        background: var(--mj-bg-surface);
        border: 1px solid var(--mj-border-default);
        border-radius: var(--mj-radius-md, 8px);
        overflow: hidden;
      }
      .mj-sandbox-frame-container {
        width: 100%;
        height: 100%;
      }
      .mj-sandbox-frame-container iframe {
        display: block;
        width: 100%;
        border: 0;
        background: transparent;
      }
      .mj-sandbox-loading {
        position: absolute;
        inset: 0;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: var(--mj-space-2, 8px);
        color: var(--mj-text-secondary);
        background: var(--mj-bg-surface);
        font-size: 13px;
      }
      .mj-sandbox-loading-icon {
        color: var(--mj-brand-primary);
      }
      .mj-sandbox-error {
        display: flex;
        align-items: center;
        gap: var(--mj-space-2, 8px);
        padding: var(--mj-space-3, 12px);
        color: var(--mj-status-error);
        background: var(--mj-status-error-bg);
        font-size: 13px;
      }
    `,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ComponentFrameHost extends BaseAngularComponent implements AfterViewInit, OnDestroy {
  private static nextChannelSequence = 0;

  private readonly doc = inject(DOCUMENT);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly notificationService = inject(MJNotificationService, { optional: true });

  private _component: ComponentSpec | null = null;
  private _componentProps: JsonObject = {};
  private _savedUserSettings: JsonObject = {};
  private _styles?: JsonObject;
  private _frameConfigOptions?: SandboxFrameConfigOptions;
  private _operationExecutor?: SandboxHostOperationExecutor;
  private _transportFactory?: SandboxTransportFactory;
  private _hostMetadataProvider?: SandboxHostMetadataProvider;

  private viewInitialized = false;
  private destroyed = false;
  private activeChannelId: string | null = null;
  private activeIframe: HTMLIFrameElement | null = null;
  private activeLoadListener: (() => void) | null = null;
  private activeTransport: SandboxTransportAdapter | null = null;
  private activeDispatcher: BridgeHostDispatcher | null = null;
  private activeSubscription: SandboxTransportUnsubscribe | null = null;
  private activePolicy: ComponentAccessPolicy | null = null;

  @ViewChild('frameContainer', { read: ElementRef, static: true })
  public FrameContainer!: ElementRef<HTMLDivElement>;

  /** Whether the sandboxed frame has completed bootstrap and sent `'ready'`. */
  public IsReady = false;

  /** Whether an unrecoverable frame or policy error has occurred. */
  public HasError = false;

  /** Human-readable error message when {@link HasError} is true. */
  public ErrorMessage = '';

  /** Current height (px) applied to the sandboxed `<iframe>`. */
  public FrameHeightPx: number = DEFAULT_SANDBOX_MIN_HEIGHT_PX;

  /** Active {@link SandboxFrameConfig} generated for the current frame instance. */
  public ActiveFrameConfig: SandboxFrameConfig | null = null;

  /**
   * Component specification to mount inside the opaque-origin iframe.
   */
  @Input()
  set Component(value: ComponentSpec | null) {
    const changed = this._component !== value;
    this._component = value;
    if (this.viewInitialized && changed && !this.destroyed) {
      this.remountFrame();
    }
  }
  get Component(): ComponentSpec | null {
    return this._component;
  }

  /**
   * JSON-serializable props delivered in the `'init'` payload.
   */
  @Input()
  set ComponentProps(value: JsonObject | undefined) {
    this._componentProps = value ?? {};
    if (this.viewInitialized && this.IsReady && !this.destroyed) {
      this.sendInitMessage();
    }
  }
  get ComponentProps(): JsonObject {
    return this._componentProps;
  }

  /**
   * Per-user settings hydrated from `UserInfoEngine` by the parent host.
   */
  @Input()
  set SavedUserSettings(value: JsonObject | undefined) {
    this._savedUserSettings = value ?? {};
  }
  get SavedUserSettings(): JsonObject {
    return this._savedUserSettings;
  }

  /**
   * Optional theme/style object bridged into the sandboxed frame.
   */
  @Input()
  set Styles(value: JsonObject | undefined) {
    this._styles = value;
  }
  get Styles(): JsonObject | undefined {
    return this._styles;
  }

  /**
   * Optional CSP asset origins and nonces for HTTPS or packaged `app://` hosts.
   */
  @Input()
  set FrameConfig(value: SandboxFrameConfigOptions | undefined) {
    this._frameConfigOptions = value;
    if (this.viewInitialized && this._component && !this.destroyed) {
      this.remountFrame();
    }
  }
  get FrameConfig(): SandboxFrameConfigOptions | undefined {
    return this._frameConfigOptions;
  }

  /**
   * Optional host executor override for allowlisted `utilities.ops.Execute` operations.
   */
  @Input()
  set OperationExecutor(value: SandboxHostOperationExecutor | undefined) {
    this._operationExecutor = value;
  }
  get OperationExecutor(): SandboxHostOperationExecutor | undefined {
    return this._operationExecutor;
  }

  /**
   * Optional custom transport factory (e.g., WebView bridge or test transport).
   */
  @Input()
  set TransportFactory(value: SandboxTransportFactory | undefined) {
    this._transportFactory = value;
  }
  get TransportFactory(): SandboxTransportFactory | undefined {
    return this._transportFactory;
  }

  /**
   * Optional custom metadata provider seam (for example, narrow test providers).
   * Falls back to {@link ProviderToUse}.
   */
  @Input()
  set HostMetadataProvider(value: SandboxHostMetadataProvider | undefined) {
    this._hostMetadataProvider = value;
  }
  get HostMetadataProvider(): SandboxHostMetadataProvider | undefined {
    return this._hostMetadataProvider;
  }

  /**
   * Automatically applies incoming `'height'` measurements to the iframe height style.
   */
  @Input()
  public AutoResize = true;

  @Output() public Ready = new EventEmitter<SandboxReadyPayload>();
  @Output() public ComponentEvent = new EventEmitter<SandboxEventPayload>();
  @Output() public HeightChanged = new EventEmitter<SandboxHeightPayload>();
  @Output() public FrameError = new EventEmitter<SandboxErrorPayload>();
  @Output() public OpenEntityRecord = new EventEmitter<{ entityName: string; key: CompositeKey }>();
  @Output() public OpenUserView = new EventEmitter<OpenUserViewOptions>();
  @Output() public UserSettingsChanged = new EventEmitter<JsonObject>();

  ngAfterViewInit(): void {
    this.viewInitialized = true;
    if (this._component && !this.destroyed) {
      this.mountFrame();
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.teardownFrame('host-destroy');
  }

  /**
   * Returns the active sandbox channel ID when mounted, or `null` otherwise.
   */
  public GetActiveChannelId(): string | null {
    return this.activeChannelId;
  }

  /**
   * Returns the mounted `<iframe>` element if present.
   */
  public GetFrameElement(): HTMLIFrameElement | null {
    return this.activeIframe;
  }

  /**
   * Returns the active {@link ComponentAccessPolicy} enforcing fail-closed permissions.
   */
  public GetAccessPolicy(): ComponentAccessPolicy | null {
    return this.activePolicy;
  }

  /**
   * Returns the canonical primitive names declared in the sandbox init contract.
   */
  public GetInjectedPrimitives(): readonly string[] {
    return GetInjectedPrimitiveNames();
  }

  /**
   * Returns the canonical display names declared in the sandbox init contract.
   */
  public GetInjectedDisplays(): readonly string[] {
    return GetInjectedDisplayNames();
  }

  /**
   * Unmounts any active sandbox frame and mounts a fresh one for the current {@link Component}.
   */
  public Remount(): void {
    if (!this.destroyed && this.viewInitialized) {
      this.remountFrame();
    }
  }

  private remountFrame(): void {
    this.teardownFrame('remount');
    if (this._component) {
      this.mountFrame();
    }
  }

  private mountFrame(): void {
    if (!this._component || !this.FrameContainer?.nativeElement) {
      return;
    }

    this.IsReady = false;
    this.HasError = false;
    this.ErrorMessage = '';
    this.FrameHeightPx = DEFAULT_SANDBOX_MIN_HEIGHT_PX;

    const channelId = this.generateChannelId();
    this.activeChannelId = channelId;

    const useMessagePort = !this._transportFactory;
    let frameConfig: SandboxFrameConfig;
    let srcDoc: string;
    try {
      const built = this.buildFrameSetup(channelId, useMessagePort);
      frameConfig = built.frameConfig;
      srcDoc = built.srcDoc;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.recordError({ Code: 'FRAME_CONFIG_ERROR', Message: msg, Source: 'host', Recoverable: false });
      return;
    }

    this.ActiveFrameConfig = frameConfig;
    const policy = new ComponentAccessPolicy(this._component.dataRequirements ?? null);
    this.activePolicy = policy;

    const iframe = this.doc.createElement('iframe');
    iframe.setAttribute('sandbox', frameConfig.SandboxAttribute);
    iframe.setAttribute('referrerpolicy', 'no-referrer');
    iframe.setAttribute('title', this._component.title ?? this._component.name ?? 'Sandboxed Component');
    iframe.style.height = `${this.FrameHeightPx}px`;
    iframe.srcdoc = srcDoc;

    let portToTransfer: MessagePortLike | null = null;
    let transport: SandboxTransportAdapter;
    if (this._transportFactory) {
      transport = this._transportFactory(channelId);
    } else {
      const channel = this.createMessageChannel();
      portToTransfer = channel.port2;
      transport = new MessagePortSandboxTransport(channel.port1, channelId);
    }

    this.activeTransport = transport;
    this.activeDispatcher = new BridgeHostDispatcher(transport, policy, {
      Provider: this._hostMetadataProvider ?? this.ProviderToUse,
      OperationExecutor: this._operationExecutor,
      OnPolicyDenied: (method, error) => {
        this.FrameError.emit({
          Code: error.Code,
          Message: `${method}: ${error.message}`,
          Source: 'policy',
          Recoverable: true,
        });
      },
      OnOpenEntityRecord: async (entityName, primaryKey) => {
        await this.forwardOpenEntityRecord(entityName, primaryKey);
      },
      OnOpenUserView: (options) => {
        this.OpenUserView.emit(options);
      },
      OnCreateSimpleNotification: (message, style, hideAfter) => {
        this.notificationService?.CreateSimpleNotification(message, style, hideAfter);
      },
      OnSaveUserSettings: (settings) => {
        this._savedUserSettings = settings;
        this.UserSettingsChanged.emit(settings);
      },
    });

    this.activeSubscription = transport.Subscribe((message) => {
      this.handleTransportMessage(message);
    });

    const onFrameLoad = (): void => {
      if (this.destroyed || this.activeIframe !== iframe) {
        return;
      }
      if (portToTransfer && iframe.contentWindow) {
        // Target origin '*' is required when posting to a sandbox="allow-scripts" opaque ("null") origin;
        // subsequent RPC traffic stays strictly scoped to the transferred MessagePort.
        const messagePortCtor = this.resolveMessagePortConstructor();
        const transferList: Transferable[] = messagePortCtor && portToTransfer instanceof messagePortCtor ? [portToTransfer] : [];
        iframe.contentWindow.postMessage(
          {
            Protocol: SANDBOX_PROTOCOL_NAME,
            ChannelId: channelId,
            Type: 'port-transfer',
          },
          '*',
          transferList,
        );
        portToTransfer = null;
      }
      this.sendInitMessage();
    };

    this.activeLoadListener = onFrameLoad;
    iframe.addEventListener('load', onFrameLoad);
    this.activeIframe = iframe;
    this.FrameContainer.nativeElement.appendChild(iframe);

    if (this._transportFactory) {
      this.sendInitMessage();
    }

    this.cdr.markForCheck();
  }

  private sendInitMessage(): void {
    if (!this._component || !this.activeTransport || !this.activeChannelId || this.activeTransport.IsClosed) {
      return;
    }
    const entityMeta = this.activeDispatcher?.SerializePermittedEntityMetadata() ?? [];
    const allowedOps = this.activePolicy?.GetAllowedOperationKeys() ?? [];
    const serializedEntities: JsonArray = SerializeBridgeEntityMetadataToJsonArray(entityMeta);

    const language =
      this._component.language === 'tsx'
        ? 'tsx'
        : this._component.language === 'ts'
          ? 'ts'
          : 'jsx';

    const initMsg = CreateInitMessage(this.activeChannelId, {
      ComponentName: this._component.name,
      ComponentNamespace: this._component.namespace,
      ComponentVersion: this._component.version,
      Code: this._component.code ?? '',
      Language: language,
      ComponentProps: this._componentProps,
      SavedUserSettings: this._savedUserSettings,
      Styles: this._styles,
      EntityMetadata: serializedEntities,
      AllowedOperations: allowedOps,
      InjectedPrimitives: [...GetInjectedPrimitiveNames()],
      InjectedDisplays: [...GetInjectedDisplayNames()],
      HostOrigin: this.doc.defaultView?.location?.origin,
    });
    this.activeTransport.Send(initMsg);
  }

  private handleTransportMessage(message: SandboxMessage): void {
    if (this.destroyed) {
      return;
    }
    if (IsSandboxReadyMessage(message)) {
      this.IsReady = true;
      this.HasError = false;
      if (message.Payload.InitialHeightPx !== undefined && this.AutoResize) {
        this.applyFrameHeight(message.Payload.InitialHeightPx);
      }
      this.Ready.emit(message.Payload);
      this.cdr.markForCheck();
      return;
    }

    if (IsSandboxHeightMessage(message)) {
      if (this.AutoResize) {
        this.applyFrameHeight(message.Payload.HeightPx);
      }
      this.HeightChanged.emit(message.Payload);
      this.cdr.markForCheck();
      return;
    }

    if (IsSandboxEventMessage(message)) {
      this.ComponentEvent.emit(message.Payload);
      return;
    }

    if (IsSandboxErrorMessage(message)) {
      this.recordError(message.Payload);
    }
  }

  private applyFrameHeight(heightPx: number): void {
    const normalized = Math.max(0, Math.round(heightPx));
    this.FrameHeightPx = normalized;
    if (this.activeIframe) {
      this.activeIframe.style.height = `${normalized}px`;
    }
  }

  private recordError(payload: SandboxErrorPayload): void {
    if (!payload.Recoverable) {
      this.HasError = true;
      this.ErrorMessage = payload.Message;
    }
    this.FrameError.emit(payload);
    this.cdr.markForCheck();
  }

  private async forwardOpenEntityRecord(entityName: string, primaryKeyObj: JsonObject): Promise<void> {
    const kvps = Object.entries(primaryKeyObj).map(([fieldName, val]) => new KeyValuePair(fieldName, val));
    const rawKey = new CompositeKey(kvps);
    const resolved = await resolveEntityRecordKey(entityName, rawKey, this.ProviderToUse);
    if (resolved) {
      this.OpenEntityRecord.emit({ entityName, key: resolved });
    }
  }

  private teardownFrame(reason: string): void {
    if (this.activeTransport && this.activeChannelId && !this.activeTransport.IsClosed) {
      try {
        this.activeTransport.Send(CreateDestroyMessage(this.activeChannelId, { Reason: reason }));
      } catch {
        // Best-effort destroy notification prior to transport closure
      }
    }

    this.activeSubscription?.();
    this.activeSubscription = null;

    this.activeDispatcher?.Dispose();
    this.activeDispatcher = null;

    this.activeTransport?.Close();
    this.activeTransport = null;

    if (this.activeIframe) {
      if (this.activeLoadListener) {
        this.activeIframe.removeEventListener('load', this.activeLoadListener);
      }
      this.activeIframe.remove();
      this.activeIframe = null;
    }

    this.activeLoadListener = null;
    this.activeChannelId = null;
    this.activePolicy = null;
    this.ActiveFrameConfig = null;
    this.IsReady = false;
  }

  private generateChannelId(): string {
    ComponentFrameHost.nextChannelSequence += 1;
    return `mj-sandbox-${ComponentFrameHost.nextChannelSequence}-${Date.now()}`;
  }

  private buildFrameSetup(channelId: string, useMessagePort: boolean): { frameConfig: SandboxFrameConfig; srcDoc: string } {
    const bootstrapNonce = useMessagePort ? GenerateSandboxNonce(this.doc.defaultView?.crypto) : undefined;
    const frameConfigOptions: SandboxFrameConfigOptions = {
      ...this._frameConfigOptions,
      ...(bootstrapNonce ? { BootstrapScriptNonce: bootstrapNonce } : {}),
    };
    const frameConfig = BuildSandboxFrameConfig(frameConfigOptions);
    const srcDoc = BuildSandboxSrcDocHtml({
      ChannelId: channelId,
      Config: frameConfig,
      ScriptNonce: this._frameConfigOptions?.ScriptNonce,
      BootstrapScriptNonce: bootstrapNonce,
      IncludeBootstrapScript: useMessagePort,
      Title: this._component?.title ?? this._component?.name,
    });
    return { frameConfig, srcDoc };
  }

  private getRealmHost(): MessageChannelRealmHost | null {
    return this.doc.defaultView as (Window & MessageChannelRealmHost) | null;
  }

  private resolveMessagePortConstructor(): typeof MessagePort | undefined {
    const viewHost = this.getRealmHost();
    const portCtor = viewHost?.MessagePort ?? (globalThis as MessageChannelRealmHost).MessagePort;
    return typeof portCtor === 'function' ? portCtor : undefined;
  }

  private createMessageChannel(): { port1: MessagePortLike; port2: MessagePortLike } {
    const viewHost = this.getRealmHost();
    const ChannelCtor = viewHost?.MessageChannel ?? (globalThis as MessageChannelRealmHost).MessageChannel;
    if (typeof ChannelCtor !== 'function') {
      throw new Error('MessageChannel is unavailable in this host environment.');
    }
    return new ChannelCtor();
  }
}
