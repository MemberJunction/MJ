import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  InjectionToken,
  Input,
  OnDestroy,
  OnInit,
  Output,
  inject,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import type { Subscription } from 'rxjs';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import type { MeetingInfo, RealtimeModelVoices, RealtimeVoiceOption } from '@memberjunction/graphql-dataprovider';
import {
  DEFAULT_MEET_AGENT_BEHAVIOR_MODE,
  FormatMeetingRange,
  LiveKitPreviewBackgroundEffects,
  MEET_AGENT_BEHAVIOR_PRESETS,
  MapMeetAgentBehaviorToTurnSettings,
  type ILiveKitPreviewBackgroundEffects,
  type LiveKitBackgroundEffect,
  type LiveKitPreviewEffectResult,
  type MeetAgentBehaviorMode,
  type MeetAgentBehaviorPreset,
  type MeetAgentTurnSettings,
} from '@memberjunction/livekit-room-core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import { CameraCheckComponent, LOCAL_MEDIA_CONTROLLER_FACTORY } from '@memberjunction/ng-realtime-media';
import {
  DEFAULT_GREEN_ROOM_MEDIA_DEFAULTS,
  EnumerateSpeakerDevices,
  GreenRoomMediaPrefs,
  GreenRoomWakeLockManager,
  IsIosAudioUnlockNeeded,
  MediaPreview,
  TestSpeakerTone,
  UnlockIosAudio,
  type GreenRoomBackgroundMode,
  type GreenRoomMediaDefaults,
  type MediaDevice,
  type MediaDeviceSelection,
  type MediaPreviewState,
  type MediaVideoSource,
  type SpeakerTestHandle,
} from '@memberjunction/ai-realtime-client/media';
import { MJMeetAgentPickerComponent } from './meet-agent-picker.component';
import { ResolveJoinDeviceId, ResolveShownDeviceId } from './greenroom-device-selection';
import type { MeetAgentOption } from './meet-agent-catalog';
import { MJMeetModelVoicePickerComponent, ShowMeetModelPicker } from './meet-model-voice-picker.component';

/** Join confirmation payload emitted on {@link MJMeetingLobbyComponent.JoinConfirmed}. */
export interface MJMeetingLobbyJoinEvent {
  /** Whether the user chose to start with their microphone active. */
  startWithAudio: boolean;
  /** Whether the user chose to start with their camera active. */
  startWithVideo: boolean;
}

/**
 * Complete Green Room device, media-effect and AI co-host choices emitted on
 * {@link MJMeetingLobbyComponent.JoinPrefsConfirmed}.
 *
 * The camelCase members are the original (published) payload; the PascalCase AI co-host members were added by the
 * MJ Meet 2.0 Green Room and are always present (`null` when no agent is selected).
 */
export interface MJMeetingLobbyJoinPrefs extends MJMeetingLobbyJoinEvent {
  /** Selected microphone device ID, or `null` for default. */
  microphoneDeviceId: string | null;
  /** Selected camera device ID, or `null` for default. */
  cameraDeviceId: string | null;
  /** Selected speaker (`audiooutput`) device ID, or `null` for default. */
  speakerDeviceId: string | null;
  /** Selected camera background effect (`none`, `blur`, or `image`). */
  backgroundEffect: LiveKitBackgroundEffect;
  /** Whether noise suppression starts enabled. */
  noiseFilterEnabled: boolean;
  /** The AI co-host (target agent) chosen in the Green Room, or `null` for a people-only meeting. */
  AgentID: string | null;
  /** The intent-first behavior chosen for the AI co-host (`on_cue` by default). */
  BehaviorMode: MeetAgentBehaviorMode;
  /** Bridge turn-taking settings implied by {@link BehaviorMode} (see `MapMeetAgentBehaviorToTurnSettings`). */
  TurnSettings: MeetAgentTurnSettings;
  /** The Realtime model chosen under "Model & voice tuning", or `null` for the agent's default model. */
  ModelId: string | null;
  /** The voice chosen under "Model & voice tuning", or `null` for the default voice. */
  Voice: RealtimeVoiceOption | null;
}

/** Preset virtual background option shown in the Green Room effects bar. */
export interface MJVirtualBackgroundPreset {
  /** Stable identifier for the preset. */
  Id: string;
  /** Human-readable preset label. */
  Label: string;
  /** Data URI or image URL applied when selected. */
  ImageUrl: string;
}

/** Recording-policy badge rendered in the Green Room meeting panel. */
export interface MJMeetingLobbyRecordingBadge {
  Label: 'Recording allowed' | 'Automatic recording' | 'Recording off';
  Tone: 'neutral' | 'warning' | 'muted';
}

const DEFAULT_VIRTUAL_BACKGROUND_PRESETS: readonly MJVirtualBackgroundPreset[] = [
  {
    Id: 'slate-studio',
    Label: 'Studio Slate',
    ImageUrl:
      "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='1280' height='720' viewBox='0 0 640 360'><defs><linearGradient id='g1' x1='0' y1='0' x2='1' y2='1'><stop offset='0%25' stop-color='%231e293b'/><stop offset='100%25' stop-color='%23334155'/></linearGradient></defs><rect width='640' height='360' fill='url(%23g1)'/></svg>",
  },
  {
    Id: 'ocean-mist',
    Label: 'Ocean Mist',
    ImageUrl:
      "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='1280' height='720' viewBox='0 0 640 360'><defs><linearGradient id='g2' x1='0' y1='0' x2='1' y2='1'><stop offset='0%25' stop-color='%230f172a'/><stop offset='100%25' stop-color='%231e40af'/></linearGradient></defs><rect width='640' height='360' fill='url(%23g2)'/></svg>",
  },
  {
    Id: 'warm-library',
    Label: 'Warm Neutral',
    ImageUrl:
      "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='1280' height='720' viewBox='0 0 640 360'><defs><linearGradient id='g3' x1='0' y1='0' x2='1' y2='1'><stop offset='0%25' stop-color='%23292524'/><stop offset='100%25' stop-color='%2357534e'/></linearGradient></defs><rect width='640' height='360' fill='url(%23g3)'/></svg>",
  },
];

/**
 * Creates the pipeline that applies live background effects (blur / virtual background) to the Green Room
 * camera preview. Defaults to {@link LiveKitPreviewBackgroundEffects.Create} (`livekit-client` +
 * `@livekit/track-processors`); hosts and tests can provide their own factory.
 */
export const GREEN_ROOM_PREVIEW_EFFECTS_FACTORY = new InjectionToken<() => ILiveKitPreviewBackgroundEffects>(
  'GREEN_ROOM_PREVIEW_EFFECTS_FACTORY',
  { providedIn: 'root', factory: () => () => LiveKitPreviewBackgroundEffects.Create() },
);

/** Hint shown under the effect chips when the browser cannot run background processors. */
export const GREEN_ROOM_EFFECTS_UNSUPPORTED_HINT =
  "Background effects aren't supported in this browser, so your preview shows your camera without them.";

/** Maps a meeting `RecordingPolicy` to the honest Green Room badge copy. */
export function ResolveLobbyRecordingBadge(policy: MeetingInfo['RecordingPolicy'] | null | undefined): MJMeetingLobbyRecordingBadge {
  switch (policy) {
    case 'Automatic':
      return { Label: 'Automatic recording', Tone: 'warning' };
    case 'Allowed':
      return { Label: 'Recording allowed', Tone: 'neutral' };
    default:
      return { Label: 'Recording off', Tone: 'muted' };
  }
}

/**
 * Live Pre-Join Green Room rendered before joining an MJ Meet session (MJ Meet 2.0 balanced two-column layout).
 *
 * **Left column** — a live 16:9 camera preview (`<mj-camera-check>` backed by `MediaPreview`) with overlaid round
 * Mic / Cam toggles, background-effect pills (`Off` / `Soft Blur` / `Studio`) applied live through
 * `ILiveKitPreviewBackgroundEffects`, an inline three-column Mic / Camera / Speaker device row and a subtle speaker test.
 *
 * **Right column** — meeting title, live participant / status chips, linked MJ record chip, the honest recording-policy
 * badge, the intent-first **AI Co-Host** card (agent picker, `On Cue` / `Silent Scribe` / `Co-Host` behavior chips and
 * a collapsible "Model & voice tuning" row hosting `<mj-meet-model-voice-picker>`), and full-width
 * `Join meeting now` / `Invite people or copy guest link` actions.
 *
 * Persists media defaults through `UserInfoEngine` (zero browser web storage); handles the iOS audio-unlock prompt and
 * the Screen Wake Lock.
 */
@Component({
  selector: 'mj-meeting-lobby',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, FormsModule, CameraCheckComponent, MJButtonDirective, MJMeetAgentPickerComponent, MJMeetModelVoicePickerComponent],
  template: `
    <div class="mj-mtg-lobby" data-testid="mj-meeting-lobby">
      <div class="mj-mtg-lobby__card">
        @if (ShowBackButton || WakeLockActive) {
          <div class="mj-mtg-lobby__top-bar">
            @if (ShowBackButton) {
              <button type="button" mjButton Variant="flat" Size="sm" class="mj-mtg-lobby__back" data-testid="greenroom-back-btn" (click)="OnBack()">
                <i class="fa-solid fa-arrow-left" aria-hidden="true"></i>
                <span>Back to Meetings</span>
              </button>
            }
            @if (WakeLockActive) {
              <span class="mj-mtg-lobby__wakelock-pill" data-testid="greenroom-wakelock-active" title="Screen will stay awake during preview">
                <i class="fa-solid fa-sun" aria-hidden="true"></i>
                <span>Screen awake</span>
              </span>
            }
          </div>
        }

        <div class="mj-mtg-lobby__content">
          <!-- Left: live 16:9 preview, effects and devices -->
          <div class="mj-mtg-lobby__preview-col">
            <div class="mj-mtg-lobby__preview" data-testid="greenroom-preview" [attr.data-effect-status]="PreviewEffectStatus">
              <mj-camera-check
                [Heading]="''"
                [ShowDisplayName]="false"
                [ShowDeviceSelection]="false"
                [ShowControls]="false"
                [ConfirmLabel]="'Ready'"
                [MicrophoneOn]="StartWithAudio"
                [CameraOn]="StartWithVideo"
                [CameraSource]="EffectivePreviewCameraSource"
                [Devices]="PreviewState?.Devices ?? []"
                [MicrophoneLevel]="ReadMicrophoneLevel"
                [SelectedMicrophoneID]="CurrentMicrophoneId"
                [SelectedCameraID]="CurrentCameraId"
                (DeviceSelected)="OnCameraCheckDeviceSelected($event)"
                (Confirmed)="OnJoin()"
              ></mj-camera-check>

              @if (BackgroundMode !== 'none' && PreviewEffectStatus === 'applied') {
                <span class="mj-mtg-lobby__effect-badge" data-testid="greenroom-effect-badge">
                  <i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i>
                  <span>{{ BackgroundMode === 'blur' ? 'Soft Blur active' : 'Studio backdrop active' }}</span>
                </span>
              }

              <div class="mj-mtg-lobby__controls">
                <button
                  type="button"
                  mjButton
                  Shape="circle"
                  [Variant]="StartWithAudio ? 'secondary' : 'danger'"
                  data-testid="greenroom-mic-toggle"
                  [attr.aria-pressed]="StartWithAudio"
                  [AriaLabel]="StartWithAudio ? 'Mute microphone' : 'Unmute microphone'"
                  [title]="StartWithAudio ? 'Mute microphone' : 'Unmute microphone'"
                  (click)="ToggleAudio()"
                >
                  <i [class]="StartWithAudio ? 'fa-solid fa-microphone' : 'fa-solid fa-microphone-slash'" aria-hidden="true"></i>
                </button>
                <button
                  type="button"
                  mjButton
                  Shape="circle"
                  [Variant]="StartWithVideo ? 'secondary' : 'danger'"
                  data-testid="greenroom-cam-toggle"
                  [attr.aria-pressed]="StartWithVideo"
                  [AriaLabel]="StartWithVideo ? 'Turn off camera' : 'Turn on camera'"
                  [title]="StartWithVideo ? 'Turn off camera' : 'Turn on camera'"
                  (click)="ToggleVideo()"
                >
                  <i [class]="StartWithVideo ? 'fa-solid fa-video' : 'fa-solid fa-video-slash'" aria-hidden="true"></i>
                </button>
              </div>
            </div>

            <!-- Background effects -->
            <div class="mj-mtg-lobby__effect-strip">
              <span class="mj-mtg-lobby__strip-label">Background</span>
              <div class="mj-mtg-lobby__pill-group" role="radiogroup" aria-label="Background effect">
                <button
                  type="button"
                  mjButton
                  Size="sm"
                  role="radio"
                  [attr.aria-checked]="BackgroundMode === 'none'"
                  [Variant]="BackgroundMode === 'none' ? 'primary' : 'secondary'"
                  data-testid="greenroom-bg-none"
                  (click)="OnBackgroundModeChange('none')"
                >Off</button>
                <button
                  type="button"
                  mjButton
                  Size="sm"
                  role="radio"
                  [attr.aria-checked]="BackgroundMode === 'blur'"
                  [Variant]="BackgroundMode === 'blur' ? 'primary' : 'secondary'"
                  data-testid="greenroom-bg-blur"
                  (click)="OnBackgroundModeChange('blur')"
                >Soft Blur</button>
                <button
                  type="button"
                  mjButton
                  Size="sm"
                  role="radio"
                  [attr.aria-checked]="BackgroundMode === 'image'"
                  [Variant]="BackgroundMode === 'image' ? 'primary' : 'secondary'"
                  data-testid="greenroom-bg-studio"
                  (click)="OnBackgroundModeChange('image')"
                >Studio</button>
              </div>
              <button
                type="button"
                mjButton
                Size="sm"
                [Variant]="NoiseFilterEnabled ? 'secondary' : 'flat'"
                class="mj-mtg-lobby__noise"
                data-testid="greenroom-noise-toggle"
                [attr.aria-pressed]="NoiseFilterEnabled"
                (click)="OnToggleNoiseFilter()"
              >
                <i class="fa-solid fa-wave-square" aria-hidden="true"></i>
                <span>Noise filter {{ NoiseFilterEnabled ? 'on' : 'off' }}</span>
              </button>
            </div>

            @if (BackgroundMode === 'image' && VirtualBackgroundPresets.length > 1) {
              <div class="mj-mtg-lobby__presets" data-testid="greenroom-bg-presets" role="radiogroup" aria-label="Studio backdrop">
                @for (preset of VirtualBackgroundPresets; track preset.Id) {
                  <button
                    type="button"
                    mjButton
                    Size="sm"
                    role="radio"
                    [attr.aria-checked]="BackgroundImageUrl === preset.ImageUrl"
                    [Variant]="BackgroundImageUrl === preset.ImageUrl ? 'primary' : 'flat'"
                    (click)="OnBackgroundPresetSelected(preset.ImageUrl)"
                  >{{ preset.Label }}</button>
                }
              </div>
            }
            @if (EffectsHint) {
              <div class="mj-mtg-lobby__status-note" data-testid="greenroom-effects-hint" role="status">
                <i class="fa-solid fa-circle-info" aria-hidden="true"></i>
                <span>{{ EffectsHint }}</span>
              </div>
            }

            <!-- Inline 3-column device selectors -->
            <div class="mj-mtg-lobby__device-row" data-testid="greenroom-device-row">
              <label class="mj-mtg-lobby__device">
                <span class="mj-mtg-lobby__device-label"><i class="fa-solid fa-microphone" aria-hidden="true"></i> Microphone</span>
                <select
                  class="mj-mtg-lobby__select"
                  data-testid="greenroom-mic-select"
                  [ngModel]="ShownMicrophoneId ?? ''"
                  (ngModelChange)="OnDeviceSelected('microphone', $event)"
                >
                  @if (Microphones.length === 0) {
                    <option value="">System default</option>
                  }
                  @for (d of Microphones; track d.DeviceID) {
                    <option [value]="d.DeviceID">{{ d.Label || 'Microphone' }}</option>
                  }
                </select>
              </label>
              <label class="mj-mtg-lobby__device">
                <span class="mj-mtg-lobby__device-label"><i class="fa-solid fa-video" aria-hidden="true"></i> Camera</span>
                <select
                  class="mj-mtg-lobby__select"
                  data-testid="greenroom-cam-select"
                  [ngModel]="ShownCameraId ?? ''"
                  (ngModelChange)="OnDeviceSelected('camera', $event)"
                >
                  @if (Cameras.length === 0) {
                    <option value="">System default</option>
                  }
                  @for (d of Cameras; track d.DeviceID) {
                    <option [value]="d.DeviceID">{{ d.Label || 'Camera' }}</option>
                  }
                </select>
              </label>
              <label class="mj-mtg-lobby__device">
                <span class="mj-mtg-lobby__device-label"><i class="fa-solid fa-volume-high" aria-hidden="true"></i> Speaker</span>
                <select
                  class="mj-mtg-lobby__select"
                  data-testid="greenroom-speaker-select"
                  [ngModel]="SelectedSpeakerDeviceId ?? ''"
                  (ngModelChange)="OnSpeakerSelected($event || null)"
                >
                  <option value="">System default</option>
                  @for (speaker of SpeakerDevices; track speaker.DeviceID) {
                    <option [value]="speaker.DeviceID">{{ speaker.Label || 'Speaker' }}</option>
                  }
                </select>
              </label>
            </div>
            <div class="mj-mtg-lobby__speaker-test">
              <button
                type="button"
                mjButton
                Variant="flat"
                Size="sm"
                data-testid="greenroom-test-speaker"
                [disabled]="IsTestingSpeaker"
                (click)="TestSpeaker()"
              >
                <i class="fa-solid fa-bell" aria-hidden="true"></i>
                <span>{{ IsTestingSpeaker ? 'Playing…' : 'Test speaker' }}</span>
              </button>
              @if (SpeakerTestStatus) {
                <span class="mj-mtg-lobby__status-note" data-testid="greenroom-speaker-status">{{ SpeakerTestStatus }}</span>
              }
            </div>

            @if (NeedsIosAudioUnlock && !IosAudioUnlocked) {
              <div class="mj-mtg-lobby__ios-unlock" data-testid="greenroom-ios-unlock-banner" role="alert">
                <div class="mj-mtg-lobby__ios-copy">
                  <i class="fa-solid fa-mobile-screen" aria-hidden="true"></i>
                  <span>Tap to unlock iOS speaker playback before joining.</span>
                </div>
                <button type="button" mjButton Variant="primary" Size="sm" data-testid="greenroom-ios-unlock-btn" (click)="OnUnlockIosAudio()">
                  Unlock Audio
                </button>
              </div>
            }
          </div>

          <!-- Right: meeting context, AI co-host, actions -->
          <div class="mj-mtg-lobby__info-col">
            <div class="mj-mtg-lobby__title-block">
              <h1 class="mj-mtg-lobby__title" data-testid="greenroom-title">{{ Meeting.Title }}</h1>
              <div class="mj-mtg-lobby__chips" data-testid="greenroom-chips">
                <span class="mj-mtg-lobby__chip" [class.mj-mtg-lobby__chip--success]="ParticipantChip.Live" data-testid="greenroom-participant-chip">
                  @if (ParticipantChip.Live) {
                    <span class="mj-mtg-lobby__live-dot" aria-hidden="true"></span>
                  } @else {
                    <i class="fa-solid fa-user-group" aria-hidden="true"></i>
                  }
                  <span>{{ ParticipantChip.Label }}</span>
                </span>
                <span class="mj-mtg-lobby__chip" data-testid="greenroom-status-chip">
                  <i class="fa-solid fa-circle-info" aria-hidden="true"></i>
                  <span>{{ StatusLabel }}</span>
                </span>
                @if (LinkedRecordLabel) {
                  <span class="mj-mtg-lobby__chip mj-mtg-lobby__chip--brand" data-testid="greenroom-linked-record-chip">
                    <i class="fa-solid fa-link" aria-hidden="true"></i>
                    <span>{{ LinkedRecordLabel }}</span>
                  </span>
                }
                <span
                  class="mj-mtg-lobby__chip"
                  [class.mj-mtg-lobby__chip--warning]="RecordingBadge.Tone === 'warning'"
                  [class.mj-mtg-lobby__chip--muted]="RecordingBadge.Tone === 'muted'"
                  data-testid="greenroom-recording-badge"
                >
                  <i class="fa-solid fa-circle-dot mj-mtg-lobby__rec-dot" aria-hidden="true"></i>
                  <span>{{ RecordingBadge.Label }}</span>
                </span>
              </div>
            </div>

            <div class="mj-mtg-lobby__meta-list">
              <div class="mj-mtg-lobby__meta-item">
                <i class="fa-solid fa-user-tie" aria-hidden="true"></i>
                <span>Host: <strong>{{ Meeting.HostUserName || 'Host' }}</strong></span>
              </div>
              @if (ScheduleLabel) {
                <div class="mj-mtg-lobby__meta-item" data-testid="greenroom-schedule-label">
                  <i class="fa-solid fa-clock" aria-hidden="true"></i>
                  <span>{{ ScheduleLabel }}</span>
                </div>
              }
              @if (Meeting.Description) {
                <p class="mj-mtg-lobby__desc">{{ Meeting.Description }}</p>
              }
              @if (Meeting.AllowPhoneDialIn && Meeting.DialInPhoneNumber) {
                <div class="mj-mtg-lobby__dialin-box">
                  <i class="fa-solid fa-phone" aria-hidden="true"></i>
                  <span>Dial-in <strong>{{ Meeting.DialInPhoneNumber }}</strong></span>
                  @if (Meeting.DialInCode) {
                    <span>PIN <strong>{{ Meeting.DialInCode }}</strong></span>
                  }
                </div>
              }
            </div>

            @if (ShowAgentSetup) {
              <section class="mj-mtg-lobby__ai-card" data-testid="greenroom-ai-card" aria-label="AI co-host setup">
                <div class="mj-mtg-lobby__ai-head">
                  <strong class="mj-mtg-lobby__ai-title">
                    <i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i>
                    <span>AI Co-Host{{ SelectedAgent ? ': ' + SelectedAgent.Name : '' }}</span>
                  </strong>
                  @if (SelectedAgentID) {
                    <span class="mj-mtg-lobby__chip mj-mtg-lobby__chip--violet">Included</span>
                  }
                </div>
                @if (AgentOptions.length > 0) {
                  <mj-meet-agent-picker
                    [Agents]="AgentOptions"
                    [SelectedAgentID]="SelectedAgentID"
                    [AllowNone]="true"
                    NoneLabel="No AI co-host (people only)"
                    Placeholder="Choose an AI co-host…"
                    (SelectedAgentIDChange)="OnAgentSelected($event)"
                  ></mj-meet-agent-picker>
                }
                @if (SelectedAgentID) {
                  <div class="mj-mtg-lobby__behavior-grid" role="radiogroup" aria-label="AI co-host behavior" data-testid="greenroom-behavior-group">
                    @for (preset of BehaviorPresets; track preset.Mode) {
                      <button
                        type="button"
                        mjButton
                        role="radio"
                        [attr.aria-checked]="preset.Mode === BehaviorMode"
                        [Variant]="preset.Mode === BehaviorMode ? 'primary' : 'secondary'"
                        [attr.data-testid]="'greenroom-behavior-' + preset.Mode"
                        (click)="OnBehaviorModeChange(preset.Mode)"
                      >
                        <i [class]="preset.Icon" aria-hidden="true"></i>
                        <span class="mj-mtg-lobby__behavior-label">{{ preset.Label }}</span>
                        <small class="mj-mtg-lobby__behavior-hint">{{ preset.Hint }}</small>
                      </button>
                    }
                  </div>
                  @if (RealtimeModels.length > 0) {
                    <div class="mj-mtg-lobby__tuning">
                      <button
                        type="button"
                        mjButton
                        Variant="flat"
                        Size="sm"
                        data-testid="greenroom-tuning-toggle"
                        [attr.aria-expanded]="TuningExpanded"
                        aria-controls="mj-greenroom-tuning"
                        (click)="ToggleTuning()"
                      >
                        <i class="fa-solid fa-sliders" aria-hidden="true"></i>
                        <span>Model &amp; voice tuning ({{ TuningSummary }})</span>
                        <i class="fa-solid" [class.fa-chevron-down]="!TuningExpanded" [class.fa-chevron-up]="TuningExpanded" aria-hidden="true"></i>
                      </button>
                      @if (TuningExpanded) {
                        <div id="mj-greenroom-tuning" class="mj-mtg-lobby__tuning-box" data-testid="greenroom-tuning-box">
                          <mj-meet-model-voice-picker
                            [Models]="RealtimeModels"
                            [ShowModelPicker]="EffectiveShowModelPicker"
                            [ModelId]="ModelId"
                            [DefaultModelId]="SelectedAgent?.DefaultModelId ?? null"
                            [Voice]="Voice"
                            (ModelIdChange)="OnModelPicked($event)"
                            (VoiceChange)="OnVoicePicked($event)"
                          ></mj-meet-model-voice-picker>
                        </div>
                      }
                    </div>
                  }
                }
              </section>
            }

            <div class="mj-mtg-lobby__join-actions">
              <button
                type="button"
                mjButton
                Variant="primary"
                Size="lg"
                [FullWidth]="true"
                data-testid="greenroom-join-btn"
                [disabled]="Joining"
                [attr.aria-busy]="Joining"
                (click)="OnJoin()"
              >
                @if (Joining) {
                  <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
                  <span>Joining…</span>
                } @else {
                  <i class="fa-solid fa-right-to-bracket" aria-hidden="true"></i>
                  <span>Join meeting now</span>
                }
              </button>
              @if (ShowInviteButton) {
                <button
                  type="button"
                  mjButton
                  Variant="secondary"
                  [FullWidth]="true"
                  data-testid="greenroom-invite-btn"
                  (click)="OnInvitePeople()"
                >
                  <i class="fa-solid fa-user-plus" aria-hidden="true"></i>
                  <span>Invite people or copy guest link</span>
                </button>
              }
            </div>
          </div>
        </div>
      </div>
    </div>
  `,
  styles: [
    `
      .mj-mtg-lobby {
        /* Meet-scoped secondary buttons. The app-wide secondary fill is --mj-bg-surface-sunken (near-black in the dark theme)
           with a --mj-bg-surface-active hover (mid-gray) — a pitch-black button that flashes light gray. On Meet's card
           surfaces the secondary fill follows the card instead, with a gentle hover step, in both themes. Set through the
           mjButton directive's public --mj-button-secondary-* properties (never .mj-btn rules). */
        --mj-button-secondary-bg: var(--mj-bg-surface-card);
        --mj-button-secondary-bg-hover: color-mix(in srgb, var(--mj-bg-surface-hover) 60%, var(--mj-bg-surface-card));
        --mj-button-secondary-bg-active: var(--mj-bg-surface-hover);
        --mj-button-secondary-border: var(--mj-border-default);
        --mj-button-secondary-border-hover: var(--mj-border-strong);
        display: flex;
        justify-content: center;
        padding: var(--mj-space-4);
        background: var(--mj-bg-page);
      }
      .mj-mtg-lobby__card {
        width: 100%;
        max-width: 1120px;
        background: var(--mj-bg-surface);
        border: 1px solid var(--mj-border-default);
        border-radius: var(--mj-radius-lg);
        padding: var(--mj-space-5);
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-3);
      }
      .mj-mtg-lobby__top-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--mj-space-3);
      }
      .mj-mtg-lobby__wakelock-pill {
        display: inline-flex;
        align-items: center;
        gap: var(--mj-space-1);
        font-size: var(--mj-text-xs);
        color: var(--mj-status-success-text);
        background: var(--mj-status-success-bg);
        border: 1px solid var(--mj-status-success-border);
        border-radius: var(--mj-radius-full);
        padding: var(--mj-space-1) var(--mj-space-3);
      }
      /* Balanced two columns: the preview and the meeting panel share the width evenly. */
      .mj-mtg-lobby__content {
        display: grid;
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
        gap: var(--mj-space-6);
        align-items: start;
      }
      @media (max-width: 860px) {
        .mj-mtg-lobby__content {
          grid-template-columns: minmax(0, 1fr);
        }
      }
      .mj-mtg-lobby__preview-col,
      .mj-mtg-lobby__info-col {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-3);
        min-width: 0;
      }
      .mj-mtg-lobby__preview {
        position: relative;
        aspect-ratio: 16 / 9;
        background: var(--mj-bg-surface-sunken);
        border: 1px solid var(--mj-border-default);
        border-radius: var(--mj-radius-lg);
        overflow: hidden;
      }
      /* The Green Room owns the camera check's chrome: only its live video stage shows. */
      .mj-mtg-lobby__preview ::ng-deep .check,
      .mj-mtg-lobby__preview ::ng-deep .check__preview {
        width: 100%;
        height: 100%;
      }
      .mj-mtg-lobby__preview ::ng-deep .check__controls,
      .mj-mtg-lobby__preview ::ng-deep .check__actions {
        display: none;
      }
      .mj-mtg-lobby__preview ::ng-deep .check__video {
        width: 100%;
        height: 100%;
        object-fit: cover;
      }
      .mj-mtg-lobby__effect-badge {
        position: absolute;
        top: var(--mj-space-3);
        left: var(--mj-space-3);
        display: inline-flex;
        align-items: center;
        gap: var(--mj-space-1);
        padding: var(--mj-space-1) var(--mj-space-2);
        border-radius: var(--mj-radius-full);
        background: color-mix(in srgb, black 55%, transparent);
        color: color-mix(in srgb, white 92%, transparent);
        font-size: var(--mj-text-xs);
      }
      .mj-mtg-lobby__controls {
        position: absolute;
        left: 50%;
        bottom: var(--mj-space-3);
        transform: translateX(-50%);
        display: flex;
        gap: var(--mj-space-3);
      }
      .mj-mtg-lobby__effect-strip {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--mj-space-2);
      }
      .mj-mtg-lobby__strip-label {
        font-size: var(--mj-text-xs);
        font-weight: var(--mj-font-semibold);
        color: var(--mj-text-muted);
      }
      .mj-mtg-lobby__pill-group,
      .mj-mtg-lobby__presets {
        display: inline-flex;
        flex-wrap: wrap;
        gap: var(--mj-space-1);
      }
      .mj-mtg-lobby__noise {
        margin-left: auto;
      }
      .mj-mtg-lobby__device-row {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: var(--mj-space-2);
      }
      @media (max-width: 560px) {
        .mj-mtg-lobby__device-row {
          grid-template-columns: minmax(0, 1fr);
        }
      }
      .mj-mtg-lobby__device {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-1);
        min-width: 0;
      }
      .mj-mtg-lobby__device-label {
        display: inline-flex;
        align-items: center;
        gap: var(--mj-space-1);
        font-size: var(--mj-text-xs);
        color: var(--mj-text-muted);
      }
      .mj-mtg-lobby__select {
        width: 100%;
        min-width: 0;
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
        border: 1px solid var(--mj-border-default);
        border-radius: var(--mj-radius-sm);
        padding: var(--mj-space-1) var(--mj-space-2);
        font-size: var(--mj-text-sm);
        text-overflow: ellipsis;
      }
      .mj-mtg-lobby__speaker-test {
        display: flex;
        align-items: center;
        gap: var(--mj-space-2);
      }
      .mj-mtg-lobby__status-note {
        display: inline-flex;
        align-items: center;
        gap: var(--mj-space-1);
        font-size: var(--mj-text-xs);
        color: var(--mj-text-muted);
      }
      .mj-mtg-lobby__ios-unlock {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--mj-space-2);
        background: var(--mj-status-warning-bg);
        border: 1px solid var(--mj-status-warning-border);
        color: var(--mj-status-warning-text);
        border-radius: var(--mj-radius-sm);
        padding: var(--mj-space-2) var(--mj-space-3);
        font-size: var(--mj-text-xs);
      }
      .mj-mtg-lobby__ios-copy {
        display: flex;
        align-items: center;
        gap: var(--mj-space-2);
      }
      .mj-mtg-lobby__title-block {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-2);
      }
      .mj-mtg-lobby__title {
        margin: 0;
        font-size: var(--mj-text-xl);
        font-weight: var(--mj-font-semibold);
        color: var(--mj-text-primary);
      }
      .mj-mtg-lobby__chips {
        display: flex;
        flex-wrap: wrap;
        gap: var(--mj-space-1);
      }
      .mj-mtg-lobby__chip {
        display: inline-flex;
        align-items: center;
        gap: var(--mj-space-1);
        font-size: var(--mj-text-xs);
        padding: var(--mj-space-1) var(--mj-space-2);
        border-radius: var(--mj-radius-full);
        background: var(--mj-bg-surface-card);
        border: 1px solid var(--mj-border-subtle);
        color: var(--mj-text-secondary);
      }
      .mj-mtg-lobby__chip--success {
        background: var(--mj-status-success-bg);
        border-color: var(--mj-status-success-border);
        color: var(--mj-status-success-text);
      }
      .mj-mtg-lobby__chip--brand {
        background: color-mix(in srgb, var(--mj-brand-primary) 10%, var(--mj-bg-surface));
        border-color: color-mix(in srgb, var(--mj-brand-primary) 30%, var(--mj-bg-surface));
        color: var(--mj-brand-primary);
      }
      .mj-mtg-lobby__chip--violet {
        background: color-mix(in srgb, var(--mj-text-violet) 12%, var(--mj-bg-surface));
        border-color: color-mix(in srgb, var(--mj-text-violet) 30%, var(--mj-bg-surface));
        color: var(--mj-text-violet);
      }
      .mj-mtg-lobby__chip--warning {
        background: var(--mj-status-warning-bg);
        border-color: var(--mj-status-warning-border);
        color: var(--mj-status-warning-text);
      }
      .mj-mtg-lobby__chip--muted {
        color: var(--mj-text-muted);
      }
      .mj-mtg-lobby__rec-dot {
        color: var(--mj-status-error);
      }
      .mj-mtg-lobby__chip--muted .mj-mtg-lobby__rec-dot {
        color: var(--mj-text-disabled);
      }
      .mj-mtg-lobby__live-dot {
        width: 8px;
        height: 8px;
        border-radius: var(--mj-radius-full);
        background: var(--mj-status-success);
      }
      .mj-mtg-lobby__meta-list {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-2);
      }
      .mj-mtg-lobby__meta-item,
      .mj-mtg-lobby__dialin-box {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--mj-space-2);
        color: var(--mj-text-secondary);
        font-size: var(--mj-text-sm);
      }
      .mj-mtg-lobby__desc {
        margin: 0;
        color: var(--mj-text-secondary);
        font-size: var(--mj-text-sm);
      }
      .mj-mtg-lobby__ai-card {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-3);
        padding: var(--mj-space-4);
        border-radius: var(--mj-radius-lg);
        border: 1px solid color-mix(in srgb, var(--mj-text-violet) 25%, var(--mj-border-default));
        background: color-mix(in srgb, var(--mj-text-violet) 5%, var(--mj-bg-surface));
      }
      .mj-mtg-lobby__ai-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--mj-space-2);
      }
      .mj-mtg-lobby__ai-title {
        display: inline-flex;
        align-items: center;
        gap: var(--mj-space-2);
        font-size: var(--mj-text-sm);
        color: var(--mj-text-primary);
      }
      .mj-mtg-lobby__ai-title i {
        color: var(--mj-text-violet);
      }
      .mj-mtg-lobby__behavior-grid {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: var(--mj-space-2);
      }
      /* Behavior chips are stacked icon/label/hint cards: wrapper-scoped so mjButton defaults stay intact elsewhere. */
      .mj-mtg-lobby__behavior-grid > button {
        flex-direction: column;
        height: auto;
        padding: var(--mj-space-2);
        gap: var(--mj-space-1);
        white-space: normal;
        text-align: center;
      }
      .mj-mtg-lobby__behavior-label {
        font-weight: var(--mj-font-semibold);
      }
      .mj-mtg-lobby__behavior-hint {
        font-size: var(--mj-text-xs);
        opacity: 0.85;
      }
      .mj-mtg-lobby__tuning {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-2);
      }
      .mj-mtg-lobby__tuning-box {
        padding: var(--mj-space-3);
        border-radius: var(--mj-radius-md);
        background: var(--mj-bg-surface);
        border: 1px solid var(--mj-border-subtle);
      }
      .mj-mtg-lobby__join-actions {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-2);
        padding-top: var(--mj-space-2);
      }
    `,
  ],
})
export class MJMeetingLobbyComponent extends BaseAngularComponent implements OnInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef, { optional: true });
  private readonly mediaControllerFactory = inject(LOCAL_MEDIA_CONTROLLER_FACTORY, { optional: true });
  private readonly previewEffectsFactory = inject(GREEN_ROOM_PREVIEW_EFFECTS_FACTORY, { optional: true });

  private preview: MediaPreview | null = null;
  private previewSub: Subscription | null = null;
  private wakeLockManager: GreenRoomWakeLockManager | null = null;
  private activeSpeakerTest: SpeakerTestHandle | null = null;
  private previewEffects: ILiveKitPreviewBackgroundEffects | null = null;
  private processedCameraSource: MediaVideoSource | null = null;
  private lastEffectRawTrack: MediaStreamTrack | null = null;
  private lastEffectKey: string | null = null;
  private effectTicket = 0;
  private destroyed = false;
  private readonly prefsStore = new GreenRoomMediaPrefs(() => this.resolveUserSettingsEngine());

  /** Meeting metadata rendered beside the Green Room hardware check. */
  @Input() public Meeting!: MeetingInfo;
  /**
   * Whether the card shows its own "Back to Meetings" button. Hosts that already render a back control above the lobby
   * (e.g. Explorer's Meet resource with "Back to Meet Home") set this to `false` so only one back button appears.
   */
  @Input() public ShowBackButton = true;
  /** Preset virtual backdrops; the first one is the `Studio` pill's default backdrop. */
  @Input() public VirtualBackgroundPresets: readonly MJVirtualBackgroundPreset[] = DEFAULT_VIRTUAL_BACKGROUND_PRESETS;
  /** Entity display name of the MJ record this meeting is linked to (e.g. `Deals`); resolved from metadata when omitted. */
  @Input() public SourceEntityName: string | null = null;
  /** Human label of the linked MJ record (e.g. `Acme Q4 Renewal`). */
  @Input() public SourceRecordLabel: string | null = null;
  /** Live participant count from the host (e.g. the room's presence); overrides the count derived from `Meeting.Participants`. */
  @Input() public LiveParticipantCount: number | null = null;
  /** AI agents the user may bring as co-host. The AI co-host card is hidden when empty and no agent is preselected. */
  @Input() public AgentOptions: readonly MeetAgentOption[] = [];
  /** The preselected AI co-host (target agent) ID, or `null` for a people-only meeting. */
  @Input() public SelectedAgentID: string | null = null;
  /** The preselected AI co-host behavior. */
  @Input() public BehaviorMode: MeetAgentBehaviorMode = DEFAULT_MEET_AGENT_BEHAVIOR_MODE;
  /** Active Realtime models and their voices for the "Model & voice tuning" row (hidden when empty). */
  @Input() public RealtimeModels: RealtimeModelVoices[] = [];
  /** Whether the user holds the right to pick a Realtime model (see `ShowMeetModelPicker`). */
  @Input() public CanPickModelVoice = false;
  /** The preselected Realtime model, or `null` for the agent's default model. */
  @Input() public ModelId: string | null = null;
  /** The preselected voice, or `null` for the default voice. */
  @Input() public Voice: RealtimeVoiceOption | null = null;
  /** Whether the `Invite people or copy guest link` button shows. */
  @Input() public ShowInviteButton = true;
  /**
   * Whether the host's join is in flight. The Join button is disabled meanwhile; the camera / microphone preview stays
   * live, so a failed join returns to a WORKING Green Room (the preview is released only when the lobby is destroyed —
   * on a successful transition to the live room — or on Back / {@link ReleasePreview}).
   */
  @Input() public Joining = false;

  /** Fires on join with core audio/video booleans. */
  @Output() public JoinConfirmed = new EventEmitter<MJMeetingLobbyJoinEvent>();
  /** Fires on join with the complete Green Room device, effect and AI co-host configuration. */
  @Output() public JoinPrefsConfirmed = new EventEmitter<MJMeetingLobbyJoinPrefs>();
  /** Fires when the user navigates back out of the lobby. */
  @Output() public Cancelled = new EventEmitter<void>();
  /** Fires when the user asks to invite people / copy the guest link; the host opens `<mj-meet-invite-dialog>`. */
  @Output() public InvitePeopleRequested = new EventEmitter<MeetingInfo>();
  /** Fires when the AI co-host selection changes (`null` = people only). */
  @Output() public SelectedAgentIDChange = new EventEmitter<string | null>();
  /** Fires when the AI co-host behavior chip changes. */
  @Output() public BehaviorModeChange = new EventEmitter<MeetAgentBehaviorMode>();
  /** Fires when the Realtime model changes under "Model & voice tuning". */
  @Output() public ModelIdChange = new EventEmitter<string | null>();
  /** Fires when the voice changes under "Model & voice tuning". */
  @Output() public VoiceChange = new EventEmitter<RealtimeVoiceOption | null>();

  /** Whether microphone starts unmuted on join. */
  public StartWithAudio: boolean = DEFAULT_GREEN_ROOM_MEDIA_DEFAULTS.MicrophoneOn;
  /** Whether camera starts enabled on join. */
  public StartWithVideo: boolean = DEFAULT_GREEN_ROOM_MEDIA_DEFAULTS.CameraOn;
  /** Selected microphone `deviceId`, or `null` for system default. */
  public SelectedMicrophoneDeviceId: string | null = null;
  /** Selected camera `deviceId`, or `null` for system default. */
  public SelectedCameraDeviceId: string | null = null;
  /** Selected speaker (`audiooutput`) `deviceId`, or `null` for system default. */
  public SelectedSpeakerDeviceId: string | null = null;
  /** Enumerated browser speaker output devices. */
  public SpeakerDevices: readonly MediaDevice[] = [];
  /** Selected camera background effect mode (`none` = Off, `blur` = Soft Blur, `image` = Studio). */
  public BackgroundMode: GreenRoomBackgroundMode = DEFAULT_GREEN_ROOM_MEDIA_DEFAULTS.BackgroundEffect;
  /** Selected studio backdrop image URL when {@link BackgroundMode} is `'image'`. */
  public BackgroundImageUrl: string | null = null;
  /** Whether microphone noise suppression starts enabled on join. */
  public NoiseFilterEnabled: boolean = DEFAULT_GREEN_ROOM_MEDIA_DEFAULTS.NoiseFilterEnabled;
  /** True while the WebAudio speaker test chime is currently playing. */
  public IsTestingSpeaker = false;
  /** Human-readable speaker verification feedback after running {@link TestSpeaker}. */
  public SpeakerTestStatus: string | null = null;
  /** True on iOS/iPadOS browsers where user-gesture audio unlock should be offered. */
  public NeedsIosAudioUnlock = false;
  /** True after the user taps the iOS audio-unlock prompt. */
  public IosAudioUnlocked = false;
  /** True while the Screen Wake Lock is actively held by the Green Room. */
  public WakeLockActive = false;
  /** Live `MediaPreview` snapshot powering `<mj-camera-check>`. */
  public PreviewState: MediaPreviewState | null = null;
  /** Real-time microphone RMS reader passed to `<mj-camera-check>`. */
  public ReadMicrophoneLevel: (() => number) | null = null;
  /** Non-blocking hint shown when the selected background effect cannot run in this browser. */
  public EffectsHint: string | null = null;
  /** Status of the live preview background effect (`none`, `applied`, `unsupported`, or `pending`). */
  public PreviewEffectStatus: 'none' | 'pending' | 'applied' | 'unsupported' = 'none';
  /** Whether the "Model & voice tuning" row is expanded. */
  public TuningExpanded = false;
  /** Behavior presets rendered as the AI co-host chips. */
  public readonly BehaviorPresets: ReadonlyArray<MeetAgentBehaviorPreset> = MEET_AGENT_BEHAVIOR_PRESETS;

  /**
   * Camera source bound to `<mj-camera-check>`: the background-processed stream while an effect is live,
   * otherwise the raw preview camera.
   */
  public get EffectivePreviewCameraSource(): MediaVideoSource | null {
    return this.processedCameraSource ?? this.PreviewState?.CameraSource ?? null;
  }

  /** Microphones offered by the preview. */
  public get Microphones(): readonly MediaDevice[] {
    return (this.PreviewState?.Devices ?? []).filter((d) => d.Kind === 'microphone');
  }

  /** Cameras offered by the preview. */
  public get Cameras(): readonly MediaDevice[] {
    return (this.PreviewState?.Devices ?? []).filter((d) => d.Kind === 'camera');
  }

  /** The microphone in use (preview choice first, then the saved default). */
  public get CurrentMicrophoneId(): string | null {
    return this.PreviewState?.Choices?.MicrophoneDeviceID ?? this.SelectedMicrophoneDeviceId;
  }

  /** The camera in use (preview choice first, then the saved default). */
  public get CurrentCameraId(): string | null {
    return this.PreviewState?.Choices?.CameraDeviceID ?? this.SelectedCameraDeviceId;
  }

  /**
   * The microphone the Green Room's Microphone dropdown shows: the live microphone track's device first (so a failed
   * switch, which leaves the requested id in the choices while the track stays on the previous device, still names the
   * device really capturing), then the current choice, then the saved choice, else the first enumerated microphone
   * (the system default) — so the dropdown never renders blank.
   */
  public get ShownMicrophoneId(): string | null {
    return ResolveShownDeviceId(this.Microphones, [
      this.liveDeviceId('microphone'),
      this.PreviewState?.Choices?.MicrophoneDeviceID,
      this.SelectedMicrophoneDeviceId,
    ]);
  }

  /** The camera the Camera dropdown shows: the live camera track's device, else the current choice, else the first. */
  public get ShownCameraId(): string | null {
    return ResolveShownDeviceId(this.Cameras, [
      this.liveDeviceId('camera'),
      this.PreviewState?.Choices?.CameraDeviceID,
      this.SelectedCameraDeviceId,
    ]);
  }

  /** The selected AI co-host option, when it is one of {@link AgentOptions}. */
  public get SelectedAgent(): MeetAgentOption | null {
    const id = this.SelectedAgentID;
    return id ? (this.AgentOptions.find((a) => UUIDsEqual(a.ID, id)) ?? null) : null;
  }

  /** Whether the AI co-host card renders. */
  public get ShowAgentSetup(): boolean {
    return this.AgentOptions.length > 0 || Boolean(this.SelectedAgentID);
  }

  /** Whether the model select shows inside the tuning row. */
  public get EffectiveShowModelPicker(): boolean {
    return ShowMeetModelPicker(this.CanPickModelVoice, this.RealtimeModels, this.SelectedAgent?.AllowModelOverride);
  }

  /** `Gemini Live · Aoede`-style summary of the current model & voice choice for the collapsed tuning row. */
  public get TuningSummary(): string {
    const id = this.ModelId;
    const model = id ? this.RealtimeModels.find((m) => UUIDsEqual(m.ModelID, id)) : undefined;
    return `${model?.ModelName ?? 'Default model'} · ${this.Voice?.Name ?? 'Default voice'}`;
  }

  /** Honest recording-policy badge for the meeting. */
  public get RecordingBadge(): MJMeetingLobbyRecordingBadge {
    return ResolveLobbyRecordingBadge(this.Meeting?.RecordingPolicy);
  }

  /** Human status chip text. */
  public get StatusLabel(): string {
    switch (this.Meeting?.Status) {
      case 'Live':
        return 'Live now';
      case 'Ended':
        return 'Ended';
      case 'Cancelled':
        return 'Cancelled';
      default:
        return 'Scheduled';
    }
  }

  /** Participant chip: live presence when known, else the invited roster size. */
  public get ParticipantChip(): { Label: string; Live: boolean } {
    const roster = this.Meeting?.Participants ?? [];
    const present = this.LiveParticipantCount ?? roster.filter((p) => p.JoinedAt && !p.LeftAt && !p.BannedAt).length;
    if (present > 0) {
      return { Label: `${present} ${present === 1 ? 'participant' : 'participants'} in the room`, Live: true };
    }
    const invited = roster.filter((p) => !p.BannedAt).length;
    return { Label: invited > 0 ? `${invited} invited` : 'No one has joined yet', Live: false };
  }

  /** `Deals: Acme Q4 Renewal`-style label of the linked MJ record, or `null` when the meeting is not linked. */
  public get LinkedRecordLabel(): string | null {
    const entityName = this.SourceEntityName?.trim() || this.resolveSourceEntityName();
    const recordLabel = this.SourceRecordLabel?.trim() || null;
    if (entityName && recordLabel) {
      return `${entityName}: ${recordLabel}`;
    }
    if (recordLabel) {
      return recordLabel;
    }
    return entityName && this.Meeting?.SourceRecordID ? `Linked ${entityName} record` : null;
  }

  /** Scheduled window in the viewer's local zone (never silent UTC). */
  public get ScheduleLabel(): string {
    return FormatMeetingRange(this.Meeting?.ScheduledStartAt ?? null, this.Meeting?.ScheduledEndAt ?? null);
  }

  /** Current combined Green Room join preferences snapshot. */
  public get CurrentJoinPrefs(): MJMeetingLobbyJoinPrefs {
    return {
      startWithAudio: this.StartWithAudio,
      startWithVideo: this.StartWithVideo,
      // Never an unplugged device, and after a failed switch the device the live track kept (see ResolveJoinDeviceId).
      microphoneDeviceId: ResolveJoinDeviceId(this.Microphones, this.CurrentMicrophoneId, this.liveDeviceId('microphone')),
      cameraDeviceId: ResolveJoinDeviceId(this.Cameras, this.CurrentCameraId, this.liveDeviceId('camera')),
      speakerDeviceId: this.SelectedSpeakerDeviceId,
      backgroundEffect: this.resolveBackgroundEffect(),
      noiseFilterEnabled: this.NoiseFilterEnabled,
      AgentID: this.SelectedAgentID,
      BehaviorMode: this.BehaviorMode,
      TurnSettings: MapMeetAgentBehaviorToTurnSettings(this.BehaviorMode),
      ModelId: this.SelectedAgentID ? this.ModelId : null,
      Voice: this.SelectedAgentID ? this.Voice : null,
    };
  }

  public ngOnInit(): void {
    const saved = this.prefsStore.Load();
    this.applySavedDefaults(saved);
    this.NeedsIosAudioUnlock = IsIosAudioUnlockNeeded();
    this.startPreview();
    void this.RefreshSpeakerDevices();
    this.wakeLockManager = new GreenRoomWakeLockManager();
    void this.acquireWakeLock();
    this.cdr?.markForCheck();
  }

  public ngOnDestroy(): void {
    this.destroyed = true;
    this.teardownResources();
  }

  /** Toggles initial microphone state and persists via `UserInfoEngine.Instance`. */
  public ToggleAudio(): void {
    this.StartWithAudio = !this.StartWithAudio;
    void this.preview?.SetMicrophoneOn(this.StartWithAudio);
    this.prefsStore.Save({ MicrophoneOn: this.StartWithAudio });
    this.cdr?.markForCheck();
  }

  /** Toggles initial camera state and persists via `UserInfoEngine.Instance`. */
  public ToggleVideo(): void {
    this.StartWithVideo = !this.StartWithVideo;
    void this.preview?.SetCameraOn(this.StartWithVideo);
    this.prefsStore.Save({ CameraOn: this.StartWithVideo });
    this.cdr?.markForCheck();
  }

  /** Handles a microphone or camera pick from the inline device row. */
  public OnDeviceSelected(kind: 'microphone' | 'camera', deviceId: string | null): void {
    const id = deviceId?.trim();
    if (!id) {
      return;
    }
    this.OnCameraCheckDeviceSelected({ Kind: kind, DeviceID: id });
  }

  /** Handles microphone or camera device selection (inline device row or `<mj-camera-check>`). */
  public OnCameraCheckDeviceSelected(selection: MediaDeviceSelection): void {
    if (selection.Kind === 'microphone') {
      this.SelectedMicrophoneDeviceId = selection.DeviceID;
      this.prefsStore.Save({ MicrophoneDeviceID: selection.DeviceID });
    } else if (selection.Kind === 'camera') {
      this.SelectedCameraDeviceId = selection.DeviceID;
      this.prefsStore.Save({ CameraDeviceID: selection.DeviceID });
    }
    void this.preview?.SelectDevice(selection);
    this.cdr?.markForCheck();
  }

  /** Updates the chosen speaker output device and persists via `UserInfoEngine.Instance`. */
  public OnSpeakerSelected(deviceId: string | null): void {
    this.SelectedSpeakerDeviceId = deviceId && deviceId.trim().length > 0 ? deviceId.trim() : null;
    this.prefsStore.Save({ SpeakerDeviceID: this.SelectedSpeakerDeviceId });
    this.cdr?.markForCheck();
  }

  /** Switches the background pill (`none` = Off, `blur` = Soft Blur, `image` = Studio) and persists it. */
  public OnBackgroundModeChange(mode: GreenRoomBackgroundMode): void {
    this.BackgroundMode = mode;
    if (mode === 'image' && !this.BackgroundImageUrl && this.VirtualBackgroundPresets.length > 0) {
      this.BackgroundImageUrl = this.VirtualBackgroundPresets[0].ImageUrl;
    }
    this.prefsStore.Save({
      BackgroundEffect: this.BackgroundMode,
      BackgroundImageUrl: this.BackgroundImageUrl,
    });
    this.syncPreviewEffect();
    this.cdr?.markForCheck();
  }

  /** Selects a studio backdrop and persists via `UserInfoEngine.Instance`. */
  public OnBackgroundPresetSelected(imageUrl: string): void {
    this.BackgroundMode = 'image';
    this.BackgroundImageUrl = imageUrl;
    this.prefsStore.Save({
      BackgroundEffect: 'image',
      BackgroundImageUrl: imageUrl,
    });
    this.syncPreviewEffect();
    this.cdr?.markForCheck();
  }

  /** Toggles noise cancellation default and persists via `UserInfoEngine.Instance`. */
  public OnToggleNoiseFilter(): void {
    this.NoiseFilterEnabled = !this.NoiseFilterEnabled;
    this.prefsStore.Save({ NoiseFilterEnabled: this.NoiseFilterEnabled });
    this.cdr?.markForCheck();
  }

  /** Picks the AI co-host (`null` = people only); a model the new agent forbids overriding is dropped. */
  public OnAgentSelected(agentId: string | null): void {
    this.SelectedAgentID = agentId;
    this.SelectedAgentIDChange.emit(agentId);
    if (!agentId || this.SelectedAgent?.AllowModelOverride === false) {
      this.clearModelChoice();
    }
    this.cdr?.markForCheck();
  }

  /** Picks the AI co-host behavior chip. */
  public OnBehaviorModeChange(mode: MeetAgentBehaviorMode): void {
    if (mode === this.BehaviorMode) {
      return;
    }
    this.BehaviorMode = mode;
    this.BehaviorModeChange.emit(mode);
    this.cdr?.markForCheck();
  }

  /** Expands / collapses the "Model & voice tuning" row. */
  public ToggleTuning(): void {
    this.TuningExpanded = !this.TuningExpanded;
    this.cdr?.markForCheck();
  }

  /** Records a model pick from `<mj-meet-model-voice-picker>`. */
  public OnModelPicked(modelId: string | null): void {
    this.ModelId = modelId;
    this.ModelIdChange.emit(modelId);
    this.cdr?.markForCheck();
  }

  /** Records a voice pick from `<mj-meet-model-voice-picker>`. */
  public OnVoicePicked(voice: RealtimeVoiceOption | null): void {
    this.Voice = voice;
    this.VoiceChange.emit(voice);
    this.cdr?.markForCheck();
  }

  /** Asks the host to open the invite dialog (preview hardware keeps running). */
  public OnInvitePeople(): void {
    this.InvitePeopleRequested.emit(this.Meeting);
  }

  /** Queries available browser speaker output devices for the speaker selector. */
  public async RefreshSpeakerDevices(): Promise<readonly MediaDevice[]> {
    this.SpeakerDevices = await EnumerateSpeakerDevices();
    this.cdr?.markForCheck();
    return this.SpeakerDevices;
  }

  /** Plays a short WebAudio test tone routed to {@link SelectedSpeakerDeviceId} via `setSinkId`. */
  public async TestSpeaker(): Promise<SpeakerTestHandle> {
    this.activeSpeakerTest?.Stop();
    this.IsTestingSpeaker = true;
    this.SpeakerTestStatus = null;
    this.cdr?.markForCheck();

    const handle = await TestSpeakerTone({ SpeakerDeviceId: this.SelectedSpeakerDeviceId });
    this.activeSpeakerTest = handle;
    void handle.Finished.finally(() => {
      if (this.activeSpeakerTest === handle) {
        this.activeSpeakerTest = null;
      }
      this.IsTestingSpeaker = false;
      this.SpeakerTestStatus = handle.Played
        ? handle.SinkApplied
          ? 'Test tone played on selected speaker.'
          : 'Test tone played on default audio output.'
        : 'Speaker test is unavailable in this environment.';
      this.cdr?.markForCheck();
    });
    return handle;
  }

  /** Unlocks iOS Safari WebAudio inside a user gesture tap handler. */
  public async OnUnlockIosAudio(): Promise<boolean> {
    const unlocked = await UnlockIosAudio();
    this.IosAudioUnlocked = unlocked;
    if (unlocked) {
      this.NeedsIosAudioUnlock = false;
    }
    this.cdr?.markForCheck();
    return unlocked;
  }

  /**
   * Persists latest choices and emits the join events. The preview is NOT released here: the join can still fail
   * (or be cancelled), and the Green Room must stay usable. The host destroys the lobby when the call goes live, which
   * releases the hardware ({@link ngOnDestroy}).
   */
  public OnJoin(): void {
    if (this.Joining) {
      return;
    }
    const prefs = this.CurrentJoinPrefs;
    this.prefsStore.Save({
      MicrophoneOn: prefs.startWithAudio,
      CameraOn: prefs.startWithVideo,
      MicrophoneDeviceID: prefs.microphoneDeviceId,
      CameraDeviceID: prefs.cameraDeviceId,
      SpeakerDeviceID: prefs.speakerDeviceId,
      BackgroundEffect: this.BackgroundMode,
      BackgroundImageUrl: this.BackgroundImageUrl,
      NoiseFilterEnabled: prefs.noiseFilterEnabled,
    });
    this.JoinConfirmed.emit({
      startWithAudio: prefs.startWithAudio,
      startWithVideo: prefs.startWithVideo,
    });
    this.JoinPrefsConfirmed.emit(prefs);
  }

  /** Releases the preview hardware and wake lock now (for a host that keeps the lobby mounted after a join). */
  public ReleasePreview(): void {
    this.teardownResources();
  }

  /** Releases preview hardware and wake lock before returning to meetings list. */
  public OnBack(): void {
    this.teardownResources();
    this.Cancelled.emit();
  }

  /** Formats an ISO timestamp in the viewer's local zone. @deprecated Use {@link ScheduleLabel}. */
  public FormatTime(iso: string): string {
    return FormatMeetingRange(iso, null) || iso;
  }

  private clearModelChoice(): void {
    if (this.ModelId !== null) {
      this.ModelId = null;
      this.ModelIdChange.emit(null);
    }
    if (this.Voice !== null) {
      this.Voice = null;
      this.VoiceChange.emit(null);
    }
  }

  private resolveSourceEntityName(): string | null {
    const entityId = this.Meeting?.SourceEntityID;
    if (!entityId) {
      return null;
    }
    const entities = this.ProviderToUse?.Entities ?? [];
    const match = entities.find((e) => UUIDsEqual(e.ID, entityId));
    return match ? match.DisplayNameOrName : null;
  }

  private resolveUserSettingsEngine(): UserInfoEngine {
    const engine = this.Provider
      ? (UserInfoEngine.GetProviderInstance<UserInfoEngine>(this.Provider, UserInfoEngine) as UserInfoEngine)
      : UserInfoEngine.Instance;
    return engine.Loaded ? engine : UserInfoEngine.Instance;
  }

  private applySavedDefaults(saved: GreenRoomMediaDefaults): void {
    this.StartWithAudio = saved.MicrophoneOn;
    this.StartWithVideo = saved.CameraOn;
    this.SelectedMicrophoneDeviceId = saved.MicrophoneDeviceID;
    this.SelectedCameraDeviceId = saved.CameraDeviceID;
    this.SelectedSpeakerDeviceId = saved.SpeakerDeviceID;
    this.BackgroundMode = saved.BackgroundEffect;
    this.BackgroundImageUrl = saved.BackgroundImageUrl;
    this.NoiseFilterEnabled = saved.NoiseFilterEnabled;
  }

  private resolveBackgroundEffect(): LiveKitBackgroundEffect {
    if (this.BackgroundMode === 'blur') {
      return { Kind: 'blur' };
    }
    if (this.BackgroundMode === 'image') {
      const imageUrl = this.BackgroundImageUrl ?? this.VirtualBackgroundPresets[0]?.ImageUrl ?? '';
      return imageUrl ? { Kind: 'image', ImageUrl: imageUrl } : { Kind: 'none' };
    }
    return { Kind: 'none' };
  }

  private startPreview(): void {
    if (!this.mediaControllerFactory) {
      return;
    }
    const controller = this.mediaControllerFactory();
    const preview = new MediaPreview(controller, {
      MicrophoneOn: this.StartWithAudio,
      CameraOn: this.StartWithVideo,
      MicrophoneDeviceID: this.SelectedMicrophoneDeviceId,
      CameraDeviceID: this.SelectedCameraDeviceId,
    });
    this.preview = preview;
    this.ReadMicrophoneLevel = preview.ReadMicrophoneLevel;
    this.previewSub = preview.State$.subscribe((state) => {
      this.PreviewState = state;
      this.StartWithAudio = state.Choices.MicrophoneOn;
      this.StartWithVideo = state.Choices.CameraOn;
      this.syncPreviewEffect();
      this.cdr?.markForCheck();
    });
    void preview.Start();
  }

  private async acquireWakeLock(): Promise<void> {
    if (!this.wakeLockManager) {
      return;
    }
    this.WakeLockActive = await this.wakeLockManager.Acquire();
    this.cdr?.markForCheck();
  }

  /**
   * The device the live preview track of one kind is capturing from, or `null` while that track is not on. Only an
   * `on` track's id counts: an off track's last id would otherwise outrank a device the user picked while it was off.
   */
  private liveDeviceId(kind: 'microphone' | 'camera'): string | null {
    const state = this.PreviewState;
    const track = kind === 'camera' ? state?.Camera : state?.Microphone;
    if (track?.Status === 'on' && track.DeviceID) {
      return track.DeviceID;
    }
    return kind === 'camera' ? (this.currentPreviewVideoTrack()?.getSettings?.().deviceId ?? null) : null;
  }

  /** Raw camera `MediaStreamTrack` of the current preview, or `null` when the camera is off. */
  private currentPreviewVideoTrack(): MediaStreamTrack | null {
    const source = this.PreviewState?.CameraSource;
    if (!source || source.Kind !== 'stream') {
      return null;
    }
    // Defensive: injected/fake controllers may report a started camera before a stream exists.
    return source.Stream?.getVideoTracks()[0] ?? null;
  }

  /**
   * Applies the selected background effect to the live preview camera whenever the camera track or the
   * effect changes. Rendering falls back to the raw camera while processing starts, and when unsupported.
   */
  private syncPreviewEffect(): void {
    if (this.destroyed) {
      return;
    }
    const rawTrack = this.currentPreviewVideoTrack();
    const effect = this.resolveBackgroundEffect();
    const key = JSON.stringify(effect);
    if (rawTrack === this.lastEffectRawTrack && key === this.lastEffectKey) {
      return;
    }
    if (rawTrack !== this.lastEffectRawTrack || effect.Kind === 'none') {
      // The processed stream belongs to the previous camera track (or no effect is wanted): show raw now.
      this.processedCameraSource = null;
    }
    this.lastEffectRawTrack = rawTrack;
    this.lastEffectKey = key;
    const effects = this.ensurePreviewEffects();
    if (!effects) {
      this.PreviewEffectStatus = 'none';
      return;
    }
    if (rawTrack && effect.Kind !== 'none') {
      this.PreviewEffectStatus = 'pending';
    }
    const ticket = ++this.effectTicket;
    void effects.Apply(rawTrack, effect).then((result) => this.onPreviewEffectResult(ticket, result, effect));
  }

  private ensurePreviewEffects(): ILiveKitPreviewBackgroundEffects | null {
    if (!this.previewEffects && this.previewEffectsFactory) {
      try {
        this.previewEffects = this.previewEffectsFactory();
      } catch {
        this.previewEffects = null;
      }
    }
    return this.previewEffects;
  }

  private onPreviewEffectResult(ticket: number, result: LiveKitPreviewEffectResult, effect: LiveKitBackgroundEffect): void {
    if (this.destroyed || ticket !== this.effectTicket || result.Status === 'superseded') {
      return;
    }
    if (result.Status === 'applied' && result.Stream) {
      const current = this.processedCameraSource;
      if (!current || current.Kind !== 'stream' || current.Stream !== result.Stream) {
        this.processedCameraSource = { Kind: 'stream', Stream: result.Stream };
      }
    } else {
      this.processedCameraSource = null;
    }
    this.PreviewEffectStatus = result.Status === 'applied' ? 'applied' : result.Status === 'unsupported' ? 'unsupported' : 'none';
    this.EffectsHint = result.Status === 'unsupported' && effect.Kind !== 'none' ? GREEN_ROOM_EFFECTS_UNSUPPORTED_HINT : null;
    this.cdr?.markForCheck();
  }

  private releasePreviewEffects(): void {
    this.effectTicket++;
    this.processedCameraSource = null;
    this.lastEffectRawTrack = null;
    this.lastEffectKey = null;
    this.PreviewEffectStatus = 'none';
    const effects = this.previewEffects;
    this.previewEffects = null;
    if (effects) {
      void effects.Dispose();
    }
  }

  private teardownResources(): void {
    this.releasePreviewEffects();
    this.activeSpeakerTest?.Stop();
    this.activeSpeakerTest = null;
    this.previewSub?.unsubscribe();
    this.previewSub = null;
    this.preview?.Dispose();
    this.preview = null;
    this.ReadMicrophoneLevel = null;
    if (this.wakeLockManager) {
      void this.wakeLockManager.Dispose();
      this.wakeLockManager = null;
    }
    this.WakeLockActive = false;
  }
}
