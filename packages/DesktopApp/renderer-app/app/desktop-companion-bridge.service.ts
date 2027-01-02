import { Injectable, OnDestroy } from '@angular/core';
import { BehaviorSubject, Subject } from 'rxjs';
import type { JsonObject } from '@memberjunction/interactive-component-types';
import type {
  DesktopCaptureSourceDescriptor,
  DesktopMediaAccessStatus,
  DesktopMediaPermissionKind,
  DesktopPlatform,
  DesktopSystemPreferencesPane,
} from '../../src/contracts/electron-host';
import type {
  CompanionBrandLogos,
  CompanionRecentItem,
  DesktopCompanionSummaryState,
  RealtimeMiniBarActionType,
  RealtimeMiniBarConnectionStatus,
  RealtimeMiniBarState,
} from '../../src/main/desktop-companion-windows';
import type {
  DesktopPreloadBridgeApi,
  DesktopPreloadCompanionBridge,
  DesktopPreloadMediaBridge,
  DesktopPreloadNotetakerBridge,
} from '../../src/preload/desktop-preload-bridge';

/** Renderer-side view of a persisted or session-anchored Notetaker scratchpad note. */
export interface DesktopScratchpadAnchorView {
  readonly AnchorId: string;
  readonly NoteLine: string;
  readonly RecordingOffsetMs: number;
  readonly AnchoredAtIso: string;
}

/** Renderer-side snapshot of the Desktop Notetaker & Floating Scratchpad HUD state. */
export interface DesktopNotetakerHudViewState {
  readonly Status: 'idle' | 'recording' | 'paused' | 'stopping';
  readonly SessionId: string | null;
  readonly Title: string | null;
  readonly ScratchpadHudVisible: boolean;
  readonly AnchorCount: number;
  readonly Anchors: readonly DesktopScratchpadAnchorView[];
}

/** Renderer-side view of an active display-media picker request pushed from Electron main. */
export interface DesktopDisplayPickerRequest {
  readonly RequestId: string;
  readonly AudioRequested: boolean;
  readonly Sources: readonly DesktopCaptureSourceDescriptor[];
}

/** Combined OS media permission snapshot surfaced to Desktop renderer UI. */
export interface DesktopMediaPermissionsView {
  readonly Platform: DesktopPlatform;
  readonly Microphone: DesktopMediaAccessStatus;
  readonly Camera: DesktopMediaAccessStatus;
  readonly Screen: DesktopMediaAccessStatus;
}

/** Background-resident, Launch-at-Login, and snooze-pause settings surfaced in Tray Popover UI. */
export interface DesktopResidentSettingsView {
  readonly KeepRunningInBackground: boolean;
  readonly LaunchAtLogin: boolean;
  readonly WindowsTrayNoticeShown: boolean;
  readonly PausedUntilIso: string | null;
}

const INITIAL_MINIBAR_STATE: RealtimeMiniBarState = {
  Active: false,
  Status: 'disconnected',
  MicrophoneEnabled: true,
  CameraEnabled: false,
  ScreenShareEnabled: false,
  AudioLevel: 0,
  DesktopControlActive: false,
  DesktopControlAvailable: false,
};

const INITIAL_SUMMARY_STATE: DesktopCompanionSummaryState = {
  ConnectionStatus: 'disconnected',
  AvailableAgents: [],
  RecentThreads: [],
  RecentNotifications: [],
  UnreadNotificationCount: 0,
};

const INITIAL_NOTETAKER_STATE: DesktopNotetakerHudViewState = {
  Status: 'idle',
  SessionId: null,
  Title: null,
  ScratchpadHudVisible: false,
  AnchorCount: 0,
  Anchors: [],
};

/**
 * Strongly-typed Angular bridge over `window.mjDesktopBridge.Media` and
 * `window.mjDesktopBridge.Companion` for the bundled Desktop renderer surfaces.
 */
@Injectable({
  providedIn: 'root',
})
export class DesktopCompanionBridgeService implements OnDestroy {
  private readonly displayPickerSubject = new BehaviorSubject<DesktopDisplayPickerRequest | null>(null);
  private readonly miniBarStateSubject = new BehaviorSubject<RealtimeMiniBarState>(INITIAL_MINIBAR_STATE);
  private readonly miniBarActionSubject = new Subject<RealtimeMiniBarActionType>();
  private readonly summarySubject = new BehaviorSubject<DesktopCompanionSummaryState>(INITIAL_SUMMARY_STATE);
  private readonly notetakerStateSubject = new BehaviorSubject<DesktopNotetakerHudViewState>(INITIAL_NOTETAKER_STATE);
  private readonly quickSummonSubject = new Subject<{ readonly VoiceSessionActive: boolean }>();
  private readonly unsubscribers: Array<() => void> = [];
  private listenersWired = false;

  public get DisplayPickerRequest$() {
    this.ensureListenersWired();
    return this.displayPickerSubject.asObservable();
  }

  public get MiniBarState$() {
    this.ensureListenersWired();
    return this.miniBarStateSubject.asObservable();
  }

  public get MiniBarAction$() {
    this.ensureListenersWired();
    return this.miniBarActionSubject.asObservable();
  }

  public get CompanionSummary$() {
    this.ensureListenersWired();
    return this.summarySubject.asObservable();
  }

  public get QuickSummon$() {
    this.ensureListenersWired();
    return this.quickSummonSubject.asObservable();
  }

  public get NotetakerState$() {
    this.ensureListenersWired();
    return this.notetakerStateSubject.asObservable();
  }

  public get CurrentMiniBarState(): RealtimeMiniBarState {
    return this.miniBarStateSubject.value;
  }

  public get CurrentSummary(): DesktopCompanionSummaryState {
    return this.summarySubject.value;
  }

  public get Platform(): DesktopPlatform {
    return this.getFullBridge()?.Platform ?? 'linux';
  }

  public get IsAvailable(): boolean {
    return this.getMediaBridge() !== null && this.getCompanionBridge() !== null;
  }

  public async GetPermissionStatus(kind: DesktopMediaPermissionKind): Promise<DesktopMediaAccessStatus> {
    const media = this.getMediaBridge();
    if (!media) {
      return 'granted';
    }
    return media.GetPermissionStatus(kind);
  }

  public async GetAllPermissions(): Promise<DesktopMediaPermissionsView> {
    const media = this.getMediaBridge();
    if (!media) {
      return { Platform: this.Platform, Microphone: 'granted', Camera: 'granted', Screen: 'granted' };
    }
    const raw = await media.GetAllPermissions();
    return parsePermissionsView(raw, this.Platform);
  }

  public async AskForMediaAccess(kind: 'microphone' | 'camera'): Promise<boolean> {
    const media = this.getMediaBridge();
    if (!media) {
      return true;
    }
    return media.AskForMediaAccess(kind);
  }

  public async OpenSystemPreferences(pane: DesktopSystemPreferencesPane): Promise<boolean> {
    const media = this.getMediaBridge();
    if (!media) {
      return false;
    }
    return media.OpenSystemPreferences(pane);
  }

  public async ListDisplaySources(): Promise<readonly DesktopCaptureSourceDescriptor[]> {
    const media = this.getMediaBridge();
    if (!media) {
      return [];
    }
    return media.ListDisplaySources();
  }

  public async SelectDisplaySource(
    requestId: string,
    sourceId: string,
    includeAudio: boolean = false
  ): Promise<boolean> {
    this.displayPickerSubject.next(null);
    const media = this.getMediaBridge();
    if (!media) {
      return false;
    }
    return media.SelectDisplaySource(requestId, sourceId, includeAudio);
  }

  public async CancelDisplaySelection(requestId: string): Promise<boolean> {
    this.displayPickerSubject.next(null);
    const media = this.getMediaBridge();
    if (!media) {
      return false;
    }
    return media.CancelDisplaySelection(requestId);
  }

  public async ToggleQuickSummon(voiceActive: boolean = false): Promise<boolean> {
    const companion = this.getCompanionBridge();
    if (!companion) {
      return false;
    }
    return companion.ToggleQuickSummon(voiceActive);
  }

  public async HideQuickSummon(): Promise<void> {
    const companion = this.getCompanionBridge();
    if (companion) {
      await companion.HideQuickSummon();
    }
  }

  public async SubmitQuickSummon(payload: JsonObject): Promise<void> {
    const companion = this.getCompanionBridge();
    if (companion) {
      await companion.SubmitQuickSummon(payload);
    }
  }

  public async StartVoiceCall(payload?: { readonly AgentId?: string; readonly AgentName?: string }): Promise<void> {
    const companion = this.getCompanionBridge();
    if (!companion) {
      return;
    }
    const body: JsonObject = {};
    if (payload?.AgentId) {
      body.AgentId = payload.AgentId;
    }
    if (payload?.AgentName) {
      body.AgentName = payload.AgentName;
    }
    await companion.StartVoiceCall(body);
  }

  public async RefreshCompanionState(): Promise<void> {
    this.ensureListenersWired();
    const companion = this.getCompanionBridge();
    if (!companion) {
      return;
    }
    const stateObj = await companion.GetState();
    const rawSummary = Reflect.get(stateObj, 'Summary');
    if (isPlainRecord(rawSummary)) {
      this.summarySubject.next(parseCompanionSummary(rawSummary));
    }
    const rawMiniBar = Reflect.get(stateObj, 'MiniBar');
    if (isPlainRecord(rawMiniBar)) {
      this.miniBarStateSubject.next(parseMiniBarState(rawMiniBar));
    }
  }

  public async UpdateCompanionSummary(patch: JsonObject): Promise<void> {
    const companion = this.getCompanionBridge();
    if (!companion) {
      return;
    }
    const res = await companion.UpdateSummary(patch);
    if (isPlainRecord(res) && Reflect.get(res, 'ConnectionStatus') !== undefined) {
      this.summarySubject.next(parseCompanionSummary(res));
    }
  }

  public async ShowMiniBar(initialPatch?: JsonObject): Promise<void> {
    const companion = this.getCompanionBridge();
    if (!companion) {
      return;
    }
    const res = await companion.ShowMiniBar(initialPatch ?? {});
    if (isPlainRecord(res) && Reflect.get(res, 'Active') !== undefined) {
      this.miniBarStateSubject.next(parseMiniBarState(res));
    }
  }

  public async HideMiniBar(): Promise<void> {
    const companion = this.getCompanionBridge();
    if (companion) {
      await companion.HideMiniBar();
    }
  }

  public async UpdateMiniBarState(patch: JsonObject): Promise<void> {
    const companion = this.getCompanionBridge();
    if (!companion) {
      return;
    }
    const res = await companion.UpdateMiniBarState(patch);
    if (isPlainRecord(res) && Reflect.get(res, 'Active') !== undefined) {
      this.miniBarStateSubject.next(parseMiniBarState(res));
    }
  }

  public async SendMiniBarAction(action: RealtimeMiniBarActionType): Promise<void> {
    const companion = this.getCompanionBridge();
    if (!companion) {
      return;
    }
    const res = await companion.SendMiniBarAction(action);
    if (isPlainRecord(res) && Reflect.get(res, 'Active') !== undefined) {
      this.miniBarStateSubject.next(parseMiniBarState(res));
    }
  }

  public async OpenMainWindow(): Promise<void> {
    const bridge = this.getFullBridge();
    if (!bridge) {
      return;
    }
    await bridge.Shell.EmitWidgetIntent('TrayOpenMainShell', {});
  }

  public async HideTrayPopover(): Promise<void> {
    const bridge = this.getFullBridge();
    if (!bridge) {
      return;
    }
    await bridge.Shell.EmitWidgetIntent('TrayHidePopover', {});
  }

  public async UnpinDesktopWidget(placementId: string): Promise<void> {
    const bridge = this.getFullBridge();
    if (!bridge) {
      return;
    }
    await bridge.Shell.UnpinDesktopWidget(placementId);
  }

  public async RefreshNotetakerState(): Promise<DesktopNotetakerHudViewState> {
    this.ensureListenersWired();
    const notetaker = this.getNotetakerBridge();
    if (!notetaker) {
      return this.notetakerStateSubject.value;
    }
    const raw = await notetaker.GetState();
    const parsed = parseNotetakerHudState(raw);
    this.notetakerStateSubject.next(parsed);
    return parsed;
  }

  public async AddNotetakerScratchpadAnchor(noteLine: string): Promise<DesktopScratchpadAnchorView | null> {
    const notetaker = this.getNotetakerBridge();
    if (!notetaker) {
      return null;
    }
    const raw = await notetaker.AddScratchpadAnchor(noteLine);
    const parsed = parseScratchpadAnchor(raw);
    await this.RefreshNotetakerState();
    return parsed;
  }

  public async OpenNotificationSettings(): Promise<boolean> {
    const bridge = this.getFullBridge();
    if (bridge?.Notifications && typeof bridge.Notifications.OpenOSSettings === 'function') {
      return bridge.Notifications.OpenOSSettings();
    }
    return this.OpenSystemPreferences('notifications');
  }

  public async GetResidentSettings(): Promise<DesktopResidentSettingsView> {
    const bridge = this.getFullBridge();
    if (!bridge?.Notifications || typeof bridge.Notifications.GetResidentSettings !== 'function') {
      return {
        KeepRunningInBackground: true,
        LaunchAtLogin: false,
        WindowsTrayNoticeShown: false,
        PausedUntilIso: null,
      };
    }
    const raw = await bridge.Notifications.GetResidentSettings();
    return parseResidentSettingsView(raw);
  }

  public async SetResidentSettings(patch: {
    readonly KeepRunningInBackground?: boolean;
    readonly LaunchAtLogin?: boolean;
    readonly PausedUntilIso?: string | null;
  }): Promise<DesktopResidentSettingsView> {
    const bridge = this.getFullBridge();
    if (!bridge?.Notifications || typeof bridge.Notifications.SetResidentSettings !== 'function') {
      return {
        KeepRunningInBackground: patch.KeepRunningInBackground ?? true,
        LaunchAtLogin: patch.LaunchAtLogin ?? false,
        WindowsTrayNoticeShown: false,
        PausedUntilIso: patch.PausedUntilIso ?? null,
      };
    }
    const body: JsonObject = {};
    if (patch.KeepRunningInBackground !== undefined) {
      body['KeepRunningInBackground'] = patch.KeepRunningInBackground;
    }
    if (patch.LaunchAtLogin !== undefined) {
      body['LaunchAtLogin'] = patch.LaunchAtLogin;
    }
    if (patch.PausedUntilIso !== undefined) {
      body['PausedUntilIso'] = patch.PausedUntilIso;
    }
    const raw = await bridge.Notifications.SetResidentSettings(body);
    return parseResidentSettingsView(raw);
  }

  public async MarkNotificationRead(notificationId: string): Promise<boolean> {
    const companion = this.getCompanionBridge();
    if (!companion || typeof companion.MarkNotificationRead !== 'function') {
      return false;
    }
    return companion.MarkNotificationRead(notificationId);
  }

  public async QuitApp(): Promise<void> {
    const companion = this.getCompanionBridge();
    if (companion) {
      await companion.QuitApp();
    }
  }

  public ngOnDestroy(): void {
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.listenersWired = false;
    this.displayPickerSubject.complete();
    this.miniBarStateSubject.complete();
    this.miniBarActionSubject.complete();
    this.summarySubject.complete();
    this.notetakerStateSubject.complete();
    this.quickSummonSubject.complete();
  }

  private ensureListenersWired(): void {
    if (this.listenersWired) {
      return;
    }
    const media = this.getMediaBridge();
    const companion = this.getCompanionBridge();
    const notetaker = this.getNotetakerBridge();
    if (!media && !companion && !notetaker) {
      return;
    }
    this.listenersWired = true;
    if (media) {
      this.unsubscribers.push(
        media.OnDisplayPickerRequested((payload) => {
          const parsed = parseDisplayPickerRequest(payload);
          if (parsed) {
            this.displayPickerSubject.next(parsed);
          }
        })
      );
      if (typeof media.OnDisplayPickerDismissed === 'function') {
        this.unsubscribers.push(
          media.OnDisplayPickerDismissed((payload) => {
            const dismissedId = Reflect.get(payload, 'RequestId');
            const current = this.displayPickerSubject.value;
            if (!current || typeof dismissedId !== 'string' || current.RequestId === dismissedId) {
              this.displayPickerSubject.next(null);
            }
          })
        );
      }
    }
    if (companion) {
      this.unsubscribers.push(
        companion.OnMiniBarStateChanged((payload) => {
          this.miniBarStateSubject.next(parseMiniBarState(payload));
        }),
        companion.OnMiniBarAction((action) => {
          if (isValidMiniBarAction(action)) {
            this.miniBarActionSubject.next(action);
          }
        }),
        companion.OnQuickSummon((payload) => {
          this.quickSummonSubject.next({
            VoiceSessionActive: Reflect.get(payload, 'VoiceSessionActive') === true,
          });
        }),
        companion.OnCompanionStateChanged((payload) => {
          this.summarySubject.next(parseCompanionSummary(payload));
        })
      );
    }
    if (notetaker) {
      this.unsubscribers.push(
        notetaker.OnStateChanged((payload) => {
          this.notetakerStateSubject.next(parseNotetakerHudState(payload));
        })
      );
    }
  }

  private getFullBridge(): DesktopPreloadBridgeApi | null {
    if (typeof window === 'undefined') {
      return null;
    }
    const candidate = Reflect.get(window, 'mjDesktopBridge');
    if (typeof candidate !== 'object' || candidate === null) {
      return null;
    }
    return candidate as DesktopPreloadBridgeApi;
  }

  private getMediaBridge(): DesktopPreloadMediaBridge | null {
    const bridge = this.getFullBridge();
    const media = bridge ? Reflect.get(bridge, 'Media') : null;
    if (typeof media === 'object' && media !== null && typeof Reflect.get(media, 'GetAllPermissions') === 'function') {
      return media as DesktopPreloadMediaBridge;
    }
    return null;
  }

  private getCompanionBridge(): DesktopPreloadCompanionBridge | null {
    const bridge = this.getFullBridge();
    const companion = bridge ? Reflect.get(bridge, 'Companion') : null;
    if (typeof companion === 'object' && companion !== null && typeof Reflect.get(companion, 'GetState') === 'function') {
      return companion as DesktopPreloadCompanionBridge;
    }
    return null;
  }

  private getNotetakerBridge(): DesktopPreloadNotetakerBridge | null {
    const bridge = this.getFullBridge();
    const notetaker = bridge ? Reflect.get(bridge, 'Notetaker') : null;
    if (typeof notetaker === 'object' && notetaker !== null && typeof Reflect.get(notetaker, 'GetState') === 'function') {
      return notetaker as DesktopPreloadNotetakerBridge;
    }
    return null;
  }
}

function isPlainRecord(val: object | string | number | boolean | null | undefined): val is JsonObject {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function readStatus(val: object | string | number | boolean | null | undefined): DesktopMediaAccessStatus {
  if (
    val === 'not-determined' ||
    val === 'granted' ||
    val === 'denied' ||
    val === 'restricted' ||
    val === 'unknown'
  ) {
    return val;
  }
  return 'unknown';
}

function parsePermissionsView(raw: JsonObject, fallbackPlatform: DesktopPlatform): DesktopMediaPermissionsView {
  const plat = Reflect.get(raw, 'Platform');
  const platform: DesktopPlatform = plat === 'darwin' || plat === 'win32' || plat === 'linux' ? plat : fallbackPlatform;
  return {
    Platform: platform,
    Microphone: readStatus(Reflect.get(raw, 'Microphone')),
    Camera: readStatus(Reflect.get(raw, 'Camera')),
    Screen: readStatus(Reflect.get(raw, 'Screen')),
  };
}

function parseDisplayPickerRequest(raw: JsonObject): DesktopDisplayPickerRequest | null {
  const requestId = Reflect.get(raw, 'RequestId');
  if (typeof requestId !== 'string' || !requestId.trim()) {
    return null;
  }
  const rawSources = Reflect.get(raw, 'Sources');
  const sources: DesktopCaptureSourceDescriptor[] = [];
  if (Array.isArray(rawSources)) {
    for (const item of rawSources) {
      if (!isPlainRecord(item)) {
        continue;
      }
      const id = Reflect.get(item, 'Id');
      const name = Reflect.get(item, 'Name');
      const kind = Reflect.get(item, 'Kind');
      const thumb = Reflect.get(item, 'ThumbnailDataUrl');
      const displayId = Reflect.get(item, 'DisplayId');
      const appIcon = Reflect.get(item, 'AppIconDataUrl');
      if (typeof id === 'string' && typeof name === 'string' && (kind === 'screen' || kind === 'window')) {
        sources.push({
          Id: id,
          Name: name,
          Kind: kind,
          ThumbnailDataUrl: typeof thumb === 'string' ? thumb : '',
          ...(typeof displayId === 'string' ? { DisplayId: displayId } : {}),
          ...(typeof appIcon === 'string' ? { AppIconDataUrl: appIcon } : {}),
        });
      }
    }
  }
  return {
    RequestId: requestId.trim(),
    AudioRequested: Reflect.get(raw, 'AudioRequested') === true,
    Sources: sources,
  };
}

function parseMiniBarState(raw: JsonObject): RealtimeMiniBarState {
  const statusRaw = Reflect.get(raw, 'Status');
  const status: RealtimeMiniBarConnectionStatus =
    statusRaw === 'connecting' || statusRaw === 'connected' || statusRaw === 'reconnecting' || statusRaw === 'disconnected'
      ? statusRaw
      : 'disconnected';
  const roomName = Reflect.get(raw, 'RoomName');
  const agentName = Reflect.get(raw, 'AgentName');
  const activeSpeaker = Reflect.get(raw, 'ActiveSpeakerName');
  const audioLevel = Reflect.get(raw, 'AudioLevel');
  const startedAt = Reflect.get(raw, 'StartedAtEpochMs');
  return {
    Active: Reflect.get(raw, 'Active') === true,
    Status: status,
    ...(typeof roomName === 'string' ? { RoomName: roomName } : {}),
    ...(typeof agentName === 'string' ? { AgentName: agentName } : {}),
    MicrophoneEnabled: Reflect.get(raw, 'MicrophoneEnabled') !== false,
    CameraEnabled: Reflect.get(raw, 'CameraEnabled') === true,
    ScreenShareEnabled: Reflect.get(raw, 'ScreenShareEnabled') === true,
    ...(typeof activeSpeaker === 'string' ? { ActiveSpeakerName: activeSpeaker } : {}),
    AudioLevel: typeof audioLevel === 'number' && Number.isFinite(audioLevel) ? audioLevel : 0,
    DesktopControlActive: Reflect.get(raw, 'DesktopControlActive') === true,
    DesktopControlAvailable: Reflect.get(raw, 'DesktopControlAvailable') === true,
    ...(typeof startedAt === 'number' && Number.isFinite(startedAt) ? { StartedAtEpochMs: startedAt } : {}),
  };
}

function parseCompanionSummary(raw: JsonObject): DesktopCompanionSummaryState {
  const connRaw = Reflect.get(raw, 'ConnectionStatus');
  const connectionStatus: DesktopCompanionSummaryState['ConnectionStatus'] =
    connRaw === 'disconnected' ||
    connRaw === 'discovering' ||
    connRaw === 'connecting' ||
    connRaw === 'connected' ||
    connRaw === 'offline'
      ? connRaw
      : 'disconnected';
  const themeRaw = Reflect.get(raw, 'Theme');
  const theme: 'light' | 'dark' | undefined = themeRaw === 'light' || themeRaw === 'dark' ? themeRaw : undefined;
  const serverUrl = Reflect.get(raw, 'ServerUrl');
  const brandDisplayName = Reflect.get(raw, 'BrandDisplayName');
  const brandLogos = parseCompanionLogos(Reflect.get(raw, 'BrandLogos'));
  const userName = Reflect.get(raw, 'UserName');
  const selectedAgentId = Reflect.get(raw, 'SelectedAgentId');
  const selectedAgentName = Reflect.get(raw, 'SelectedAgentName');
  const unread = Reflect.get(raw, 'UnreadNotificationCount');
  const inboxAvailable = Reflect.get(raw, 'InboxAvailable');
  return {
    ConnectionStatus: connectionStatus,
    ...(theme ? { Theme: theme } : {}),
    ...(typeof serverUrl === 'string' ? { ServerUrl: serverUrl } : {}),
    ...(typeof brandDisplayName === 'string' ? { BrandDisplayName: brandDisplayName } : {}),
    ...(brandLogos ? { BrandLogos: brandLogos } : {}),
    ...(typeof userName === 'string' ? { UserName: userName } : {}),
    ...(typeof selectedAgentId === 'string' ? { SelectedAgentId: selectedAgentId } : {}),
    ...(typeof selectedAgentName === 'string' ? { SelectedAgentName: selectedAgentName } : {}),
    AvailableAgents: parseAgents(Reflect.get(raw, 'AvailableAgents')),
    RecentThreads: parseRecentItems(Reflect.get(raw, 'RecentThreads')),
    RecentNotifications: parseRecentItems(Reflect.get(raw, 'RecentNotifications')),
    UnreadNotificationCount: typeof unread === 'number' && Number.isFinite(unread) ? unread : 0,
    ...(typeof inboxAvailable === 'boolean' ? { InboxAvailable: inboxAvailable } : {}),
  };
}

function parseCompanionLogos(
  raw: object | string | number | boolean | null | undefined
): CompanionBrandLogos | undefined {
  if (!isPlainRecord(raw)) {
    return undefined;
  }
  const light = Reflect.get(raw, 'lightMarkURL');
  const dark = Reflect.get(raw, 'darkMarkURL');
  const wordmark = Reflect.get(raw, 'wordmarkURL');
  const mono = Reflect.get(raw, 'monochromeURL');
  return {
    ...(typeof light === 'string' ? { lightMarkURL: light } : {}),
    ...(typeof dark === 'string' ? { darkMarkURL: dark } : {}),
    ...(typeof wordmark === 'string' ? { wordmarkURL: wordmark } : {}),
    ...(typeof mono === 'string' ? { monochromeURL: mono } : {}),
  };
}

function parseAgents(raw: object | string | number | boolean | null | undefined): Array<{ Id: string; Name: string }> {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: Array<{ Id: string; Name: string }> = [];
  for (const item of raw) {
    if (!isPlainRecord(item)) {
      continue;
    }
    const id = Reflect.get(item, 'Id');
    const name = Reflect.get(item, 'Name');
    if (typeof id === 'string' && typeof name === 'string') {
      out.push({ Id: id, Name: name });
    }
  }
  return out;
}

function parseRecentItems(raw: object | string | number | boolean | null | undefined): CompanionRecentItem[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: CompanionRecentItem[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item)) {
      continue;
    }
    const id = Reflect.get(item, 'Id');
    const kind = Reflect.get(item, 'Kind');
    const title = Reflect.get(item, 'Title');
    if (
      typeof id !== 'string' ||
      typeof title !== 'string' ||
      (kind !== 'thread' && kind !== 'record' && kind !== 'notification' && kind !== 'approval')
    ) {
      continue;
    }
    const readStr = (key: string): string | undefined => {
      const val = Reflect.get(item, key);
      return typeof val === 'string' && val.length > 0 ? val : undefined;
    };
    const needsAction = Reflect.get(item, 'NeedsAction');
    const priority = Reflect.get(item, 'Priority');
    const isUnread = Reflect.get(item, 'IsUnread');
    out.push({
      Id: id,
      Kind: kind,
      Title: title,
      ...(readStr('Subtitle') ? { Subtitle: readStr('Subtitle') } : {}),
      ...(readStr('EntityName') ? { EntityName: readStr('EntityName') } : {}),
      ...(readStr('RecordKey') ? { RecordKey: readStr('RecordKey') } : {}),
      ...(readStr('ConversationId') ? { ConversationId: readStr('ConversationId') } : {}),
      ...(readStr('MessageId') ? { MessageId: readStr('MessageId') } : {}),
      ...(readStr('DashboardId') ? { DashboardId: readStr('DashboardId') } : {}),
      ...(readStr('ApprovalId') ? { ApprovalId: readStr('ApprovalId') } : {}),
      ...(readStr('AppSlug') ? { AppSlug: readStr('AppSlug') } : {}),
      ...(readStr('InboxThreadKey') ? { InboxThreadKey: readStr('InboxThreadKey') } : {}),
      ...(readStr('DeepLinkUrl') ? { DeepLinkUrl: readStr('DeepLinkUrl') } : {}),
      ...(readStr('NotificationId') ? { NotificationId: readStr('NotificationId') } : {}),
      ...(typeof needsAction === 'boolean' ? { NeedsAction: needsAction } : {}),
      ...(priority === 'Low' || priority === 'Normal' || priority === 'High' ? { Priority: priority } : {}),
      ...(typeof isUnread === 'boolean' ? { IsUnread: isUnread } : {}),
      ...(readStr('CreatedAt') ? { CreatedAt: readStr('CreatedAt') } : {}),
      ...(readStr('InboxPath') ? { InboxPath: readStr('InboxPath') } : {}),
      ...(readStr('TargetWebPath') ? { TargetWebPath: readStr('TargetWebPath') } : {}),
      ...(readStr('IconClass') ? { IconClass: readStr('IconClass') } : {}),
      ...(readStr('AccentColor') ? { AccentColor: readStr('AccentColor') } : {}),
      ...(readStr('CategoryLabel') ? { CategoryLabel: readStr('CategoryLabel') } : {}),
      ...(readStr('SourceLabel') ? { SourceLabel: readStr('SourceLabel') } : {}),
      ...(readStr('ChannelLabel') ? { ChannelLabel: readStr('ChannelLabel') } : {}),
      ...(readStr('ResourceTypeId') ? { ResourceTypeId: readStr('ResourceTypeId') } : {}),
      ...(readStr('ResourceTypeName') ? { ResourceTypeName: readStr('ResourceTypeName') } : {}),
      ...(readStr('ResourceRecordId') ? { ResourceRecordId: readStr('ResourceRecordId') } : {}),
      ...(readStr('ResourceConfiguration') ? { ResourceConfiguration: readStr('ResourceConfiguration') } : {}),
    });
  }
  return out;
}

function parseResidentSettingsView(raw: JsonObject): DesktopResidentSettingsView {
  const pausedRaw = Reflect.get(raw, 'PausedUntilIso');
  return {
    KeepRunningInBackground: Reflect.get(raw, 'KeepRunningInBackground') !== false,
    LaunchAtLogin: Reflect.get(raw, 'LaunchAtLogin') === true,
    WindowsTrayNoticeShown: Reflect.get(raw, 'WindowsTrayNoticeShown') === true,
    PausedUntilIso: typeof pausedRaw === 'string' && pausedRaw.trim().length > 0 ? pausedRaw.trim() : null,
  };
}

function isValidMiniBarAction(action: string): action is RealtimeMiniBarActionType {
  return (
    action === 'toggle-mic' ||
    action === 'toggle-camera' ||
    action === 'toggle-screen-share' ||
    action === 'toggle-desktop-control' ||
    action === 'expand-main' ||
    action === 'hang-up'
  );
}

function parseScratchpadAnchor(
  raw: object | string | number | boolean | null | undefined
): DesktopScratchpadAnchorView | null {
  if (!isPlainRecord(raw)) {
    return null;
  }
  const anchorId = Reflect.get(raw, 'AnchorId');
  const noteLine = Reflect.get(raw, 'NoteLine');
  const offsetMs = Reflect.get(raw, 'RecordingOffsetMs');
  const anchoredAtIso = Reflect.get(raw, 'AnchoredAtIso');
  if (typeof anchorId !== 'string' || typeof noteLine !== 'string' || typeof anchoredAtIso !== 'string') {
    return null;
  }
  return {
    AnchorId: anchorId,
    NoteLine: noteLine,
    RecordingOffsetMs: typeof offsetMs === 'number' && Number.isFinite(offsetMs) ? offsetMs : 0,
    AnchoredAtIso: anchoredAtIso,
  };
}

function parseNotetakerHudState(raw: JsonObject): DesktopNotetakerHudViewState {
  const statusRaw = Reflect.get(raw, 'Status');
  const status: DesktopNotetakerHudViewState['Status'] =
    statusRaw === 'recording' || statusRaw === 'paused' || statusRaw === 'stopping' ? statusRaw : 'idle';
  const sessionId = Reflect.get(raw, 'SessionId');
  const title = Reflect.get(raw, 'Title');
  const anchorCount = Reflect.get(raw, 'AnchorCount');
  const rawAnchors = Reflect.get(raw, 'Anchors');
  const anchors: DesktopScratchpadAnchorView[] = [];
  if (Array.isArray(rawAnchors)) {
    for (const item of rawAnchors) {
      const parsed = parseScratchpadAnchor(item);
      if (parsed) {
        anchors.push(parsed);
      }
    }
  }
  return {
    Status: status,
    SessionId: typeof sessionId === 'string' ? sessionId : null,
    Title: typeof title === 'string' ? title : null,
    ScratchpadHudVisible: Reflect.get(raw, 'ScratchpadHudVisible') === true,
    AnchorCount: typeof anchorCount === 'number' && Number.isFinite(anchorCount) ? anchorCount : anchors.length,
    Anchors: anchors,
  };
}
