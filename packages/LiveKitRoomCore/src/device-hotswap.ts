/**
 * @fileoverview BT/USB media device hot-swap recovery monitor. Subscribes to `navigator.mediaDevices`
 * `devicechange` events, detects when an active microphone, camera, or speaker disconnects or reconnects,
 * automatically switches to a healthy fallback (or restores the preferred device on reconnect), and emits
 * user-facing {@link LiveKitDeviceHotSwapEvent} toast notifications.
 *
 * @module @memberjunction/livekit-room-core
 */

import type { LiveKitDevice, LiveKitDeviceHotSwapEvent } from './types';

/** Structural abstraction over `navigator.mediaDevices` for browser + headless unit testability. */
export interface MediaDevicesHotSwapSource {
  /** Enumerates available devices. */
  enumerateDevices?: () => Promise<MediaDeviceInfo[]>;
  /** Registers a `devicechange` listener. */
  addEventListener?: (type: 'devicechange', listener: () => void) => void;
  /** Removes a `devicechange` listener. */
  removeEventListener?: (type: 'devicechange', listener: () => void) => void;
  /** Legacy property handler on older MediaDevices implementations. */
  ondevicechange?: ((this: MediaDevices, ev: Event) => void) | null;
}

/** Configuration callbacks for {@link LiveKitDeviceHotSwapMonitor}. */
export interface LiveKitDeviceHotSwapMonitorOptions {
  /** Override `navigator.mediaDevices` (defaults to global `navigator.mediaDevices` when present). */
  MediaDevices?: MediaDevicesHotSwapSource | null;
  /** Returns the currently active `deviceId` for a media device kind. */
  GetActiveDeviceId: (kind: LiveKitDevice['Kind']) => string | null;
  /** Enumerates available devices for a media device kind. */
  ListDevices: (kind: LiveKitDevice['Kind']) => Promise<LiveKitDevice[]>;
  /** Switches the room's active device for a media device kind. */
  SwitchDevice: (kind: LiveKitDevice['Kind'], deviceId: string) => Promise<void>;
  /** Invoked whenever a hot-swap recovery transition occurs. */
  OnHotSwap: (event: LiveKitDeviceHotSwapEvent) => void;
  /** Optional error sink when recovery encounters an unexpected failure. */
  OnError?: (message: string, cause: Error | string | object) => void;
  /** Debounce window in ms for bursty OS `devicechange` events (default: 150ms). */
  DebounceMs?: number;
}

const DEFAULT_HOTSWAP_DEBOUNCE_MS = 150; // Coalesce rapid USB/Bluetooth driver enumerate bursts into one recovery pass
const MONITORED_KINDS: ReadonlyArray<LiveKitDevice['Kind']> = ['audioinput', 'videoinput', 'audiooutput'];

const KIND_DISPLAY_LABELS: Readonly<Record<LiveKitDevice['Kind'], string>> = {
  audioinput: 'Microphone',
  videoinput: 'Camera',
  audiooutput: 'Speaker',
};

interface TrackedKindState {
  ActiveDeviceId: string | null;
  ActiveLabel: string;
  DisconnectedPreferredId: string | null;
  DisconnectedPreferredLabel: string;
}

/**
 * Watches `navigator.mediaDevices` `devicechange` events and recovers seamlessly when Bluetooth headsets,
 * USB microphones, or external webcams are unplugged or reconnected mid-meeting.
 */
export class LiveKitDeviceHotSwapMonitor {
  private readonly options: LiveKitDeviceHotSwapMonitorOptions;
  private readonly mediaDevices: MediaDevicesHotSwapSource | null;
  private readonly debounceMs: number;
  private readonly tracked = new Map<LiveKitDevice['Kind'], TrackedKindState>();
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private runGeneration = 0;
  private usedPropertyHandler = false;
  private reconcileInFlight: Promise<void> | null = null;
  private reconcilePending = false;

  private readonly onDeviceChangeListener = (): void => {
    this.scheduleRecovery();
  };

  constructor(options: LiveKitDeviceHotSwapMonitorOptions) {
    this.options = options;
    this.mediaDevices = options.MediaDevices !== undefined ? options.MediaDevices : resolveGlobalMediaDevices();
    this.debounceMs = options.DebounceMs ?? DEFAULT_HOTSWAP_DEBOUNCE_MS;
  }

  /** Begins listening for `devicechange` events and snapshots initial active devices. */
  public async Start(): Promise<void> {
    if (this.running) {
      return;
    }
    this.running = true;
    const gen = ++this.runGeneration;
    await this.SnapshotActiveDevices();
    if (!this.running || this.runGeneration !== gen) {
      if (!this.running) {
        this.tracked.clear();
      }
      return;
    }
    this.attachListener();
  }

  /** Stops listening for `devicechange` events and clears pending timers. */
  public Stop(): void {
    this.running = false;
    this.runGeneration++;
    this.reconcilePending = false;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.detachListener();
    this.tracked.clear();
  }

  /** Disposes the monitor and releases all listeners. */
  public Dispose(): void {
    this.Stop();
  }

  /** Records the currently active devices as baseline before hot-swap comparisons. */
  public async SnapshotActiveDevices(): Promise<void> {
    const wasRunning = this.running;
    const gen = this.runGeneration;
    for (const kind of MONITORED_KINDS) {
      if (wasRunning && (!this.running || this.runGeneration !== gen)) {
        if (!this.running) {
          this.tracked.clear();
        }
        return;
      }
      const activeId = this.options.GetActiveDeviceId(kind);
      if (!activeId) {
        continue;
      }
      const devices = await this.options.ListDevices(kind);
      if (wasRunning && (!this.running || this.runGeneration !== gen)) {
        if (!this.running) {
          this.tracked.clear();
        }
        return;
      }
      const match = devices.find((d) => d.DeviceId === activeId);
      this.tracked.set(kind, {
        ActiveDeviceId: activeId,
        ActiveLabel: match?.Label || KIND_DISPLAY_LABELS[kind],
        DisconnectedPreferredId: null,
        DisconnectedPreferredLabel: '',
      });
    }
  }

  /**
   * Executes one hot-swap evaluation pass immediately across all tracked device kinds,
   * serializing overlapping calls so device enumeration and switches do not race.
   */
  public async HandleDeviceChange(): Promise<void> {
    if (this.reconcileInFlight) {
      this.reconcilePending = true;
      return this.reconcileInFlight;
    }
    const run = this.runDeviceChangeLoop();
    this.reconcileInFlight = run;
    try {
      await run;
    } finally {
      if (this.reconcileInFlight === run) {
        this.reconcileInFlight = null;
      }
    }
  }

  private async runDeviceChangeLoop(): Promise<void> {
    do {
      this.reconcilePending = false;
      const wasRunning = this.running;
      const gen = this.runGeneration;
      for (const kind of MONITORED_KINDS) {
        if (wasRunning && (!this.running || this.runGeneration !== gen)) {
          return;
        }
        try {
          await this.reconcileKind(kind, wasRunning, gen);
        } catch (err) {
          if (wasRunning && (!this.running || this.runGeneration !== gen)) {
            return;
          }
          const cause = err instanceof Error || (typeof err === 'object' && err !== null) ? err : String(err);
          this.options.OnError?.(`Device hot-swap recovery failed for ${kind}.`, cause);
        }
      }
    } while (this.reconcilePending && this.running);
  }

  private isCancelledRun(wasRunning: boolean, gen: number): boolean {
    return wasRunning && (!this.running || this.runGeneration !== gen);
  }

  private async reconcileKind(kind: LiveKitDevice['Kind'], wasRunning: boolean, gen: number): Promise<void> {
    const devices = await this.options.ListDevices(kind);
    if (this.isCancelledRun(wasRunning, gen)) {
      return;
    }
    const currentActiveId = this.options.GetActiveDeviceId(kind);
    const existing = this.tracked.get(kind);

    if (existing?.DisconnectedPreferredId) {
      const reconnected = devices.find((d) => d.DeviceId === existing.DisconnectedPreferredId);
      if (reconnected) {
        await this.options.SwitchDevice(kind, reconnected.DeviceId);
        if (this.isCancelledRun(wasRunning, gen)) {
          return;
        }
        const label = reconnected.Label || existing.DisconnectedPreferredLabel || KIND_DISPLAY_LABELS[kind];
        this.tracked.set(kind, {
          ActiveDeviceId: reconnected.DeviceId,
          ActiveLabel: label,
          DisconnectedPreferredId: null,
          DisconnectedPreferredLabel: '',
        });
        this.options.OnHotSwap({
          Kind: kind,
          Action: 'reconnected',
          PreviousDeviceId: currentActiveId,
          ActiveDeviceId: reconnected.DeviceId,
          DeviceLabel: label,
          Message: `${label} reconnected — switched back automatically.`,
        });
        return;
      }
    }

    const activeToCheck = currentActiveId ?? existing?.ActiveDeviceId ?? null;
    if (!activeToCheck) {
      return;
    }

    const stillPresent = devices.some((d) => d.DeviceId === activeToCheck);
    if (stillPresent) {
      const currentMatch = devices.find((d) => d.DeviceId === activeToCheck);
      this.tracked.set(kind, {
        ActiveDeviceId: activeToCheck,
        ActiveLabel: currentMatch?.Label || existing?.ActiveLabel || KIND_DISPLAY_LABELS[kind],
        DisconnectedPreferredId: existing?.DisconnectedPreferredId ?? null,
        DisconnectedPreferredLabel: existing?.DisconnectedPreferredLabel ?? '',
      });
      return;
    }

    const disconnectedLabel = existing?.ActiveLabel || KIND_DISPLAY_LABELS[kind];
    const fallback = selectFallbackDevice(devices, activeToCheck);
    if (!fallback) {
      this.tracked.set(kind, {
        ActiveDeviceId: null,
        ActiveLabel: disconnectedLabel,
        DisconnectedPreferredId: activeToCheck,
        DisconnectedPreferredLabel: disconnectedLabel,
      });
      this.options.OnHotSwap({
        Kind: kind,
        Action: 'missing',
        PreviousDeviceId: activeToCheck,
        ActiveDeviceId: null,
        DeviceLabel: disconnectedLabel,
        Message: `${disconnectedLabel} disconnected and no fallback ${KIND_DISPLAY_LABELS[kind].toLowerCase()} is available.`,
      });
      return;
    }

    await this.options.SwitchDevice(kind, fallback.DeviceId);
    if (this.isCancelledRun(wasRunning, gen)) {
      return;
    }
    const fallbackLabel = fallback.Label || `Default ${KIND_DISPLAY_LABELS[kind].toLowerCase()}`;
    this.tracked.set(kind, {
      ActiveDeviceId: fallback.DeviceId,
      ActiveLabel: fallbackLabel,
      DisconnectedPreferredId: activeToCheck,
      DisconnectedPreferredLabel: disconnectedLabel,
    });
    this.options.OnHotSwap({
      Kind: kind,
      Action: 'switched-fallback',
      PreviousDeviceId: activeToCheck,
      ActiveDeviceId: fallback.DeviceId,
      DeviceLabel: fallbackLabel,
      Message: `${disconnectedLabel} disconnected — switched to ${fallbackLabel}.`,
    });
  }

  private scheduleRecovery(): void {
    if (!this.running) {
      return;
    }
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      if (!this.running) {
        return;
      }
      void this.HandleDeviceChange();
    }, this.debounceMs);
  }

  private attachListener(): void {
    if (!this.mediaDevices) {
      return;
    }
    if (typeof this.mediaDevices.addEventListener === 'function') {
      this.mediaDevices.addEventListener('devicechange', this.onDeviceChangeListener);
      this.usedPropertyHandler = false;
    } else if ('ondevicechange' in this.mediaDevices) {
      this.mediaDevices.ondevicechange = this.onDeviceChangeListener;
      this.usedPropertyHandler = true;
    }
  }

  private detachListener(): void {
    if (!this.mediaDevices) {
      return;
    }
    if (!this.usedPropertyHandler && typeof this.mediaDevices.removeEventListener === 'function') {
      this.mediaDevices.removeEventListener('devicechange', this.onDeviceChangeListener);
    } else if (this.usedPropertyHandler && this.mediaDevices.ondevicechange === this.onDeviceChangeListener) {
      this.mediaDevices.ondevicechange = null;
    }
  }
}

function selectFallbackDevice(devices: ReadonlyArray<LiveKitDevice>, excludedId: string): LiveKitDevice | undefined {
  const candidates = devices.filter((d) => d.DeviceId !== excludedId);
  return candidates.find((d) => d.DeviceId === 'default') ?? candidates[0];
}

function resolveGlobalMediaDevices(): MediaDevicesHotSwapSource | null {
  if (typeof navigator !== 'undefined' && typeof navigator.mediaDevices === 'object' && navigator.mediaDevices !== null) {
    return navigator.mediaDevices;
  }
  return null;
}
