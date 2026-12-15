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
import type { IMetadataProvider } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import type { MeetingInfo } from '@memberjunction/graphql-dataprovider';
import {
  LiveKitPreviewBackgroundEffects,
  type ILiveKitPreviewBackgroundEffects,
  type LiveKitBackgroundEffect,
  type LiveKitPreviewEffectResult,
} from '@memberjunction/livekit-room-core';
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

/** Join confirmation payload emitted on {@link MJMeetingLobbyComponent.JoinConfirmed}. */
export interface MJMeetingLobbyJoinEvent {
  /** Whether the user chose to start with their microphone active. */
  startWithAudio: boolean;
  /** Whether the user chose to start with their camera active. */
  startWithVideo: boolean;
}

/** Complete Green Room device and media effect choices emitted on {@link MJMeetingLobbyComponent.JoinPrefsConfirmed}. */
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

/**
 * Live Pre-Join Green Room component rendered before joining an MJ Meet session:
 * - Embeds `<mj-camera-check>` backed by `MediaPreview` with real video preview, live mic meter, and mic/camera selection.
 * - Enumerates speaker (`audiooutput`) devices and plays a WebAudio verification tone via `setSinkId`.
 * - Exposes camera background effects (`None`, `Blur`, `Virtual BG`) and noise cancellation toggles.
 * - Handles iOS Safari audio-context unlock prompts and Screen Wake Lock acquisition/release.
 * - Persists all per-user media defaults strictly through `UserInfoEngine.Instance` (zero browser web storage).
 */
@Component({
  selector: 'mj-meeting-lobby',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, FormsModule, CameraCheckComponent, MJButtonDirective],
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
          <!-- Left: Live Green Room Preview & Hardware Controls -->
          <div class="mj-mtg-lobby__preview-col">
            <div class="mj-mtg-lobby__preview" [attr.data-effect-status]="PreviewEffectStatus">
              <mj-camera-check
                [Heading]="''"
                [ShowDisplayName]="false"
                [ShowDeviceSelection]="true"
                [ShowControls]="false"
                [ConfirmLabel]="'Ready'"
                [MicrophoneOn]="StartWithAudio"
                [CameraOn]="StartWithVideo"
                [CameraSource]="EffectivePreviewCameraSource"
                [Devices]="PreviewState?.Devices ?? []"
                [MicrophoneLevel]="ReadMicrophoneLevel"
                [SelectedMicrophoneID]="PreviewState?.Choices?.MicrophoneDeviceID ?? SelectedMicrophoneDeviceId"
                [SelectedCameraID]="PreviewState?.Choices?.CameraDeviceID ?? SelectedCameraDeviceId"
                (DeviceSelected)="OnCameraCheckDeviceSelected($event)"
                (Confirmed)="OnJoin()"
              ></mj-camera-check>

              <div class="mj-mtg-lobby__controls">
                <button
                  type="button"
                  mjButton
                  [Variant]="StartWithAudio ? 'secondary' : 'danger'"
                  Size="sm"
                  data-testid="greenroom-mic-toggle"
                  [attr.aria-pressed]="StartWithAudio"
                  [title]="StartWithAudio ? 'Mute Microphone' : 'Unmute Microphone'"
                  (click)="ToggleAudio()"
                >
                  <i [class]="StartWithAudio ? 'fa-solid fa-microphone' : 'fa-solid fa-microphone-slash'" aria-hidden="true"></i>
                  <span>{{ StartWithAudio ? 'Mic On' : 'Mic Off' }}</span>
                </button>
                <button
                  type="button"
                  mjButton
                  [Variant]="StartWithVideo ? 'secondary' : 'danger'"
                  Size="sm"
                  data-testid="greenroom-cam-toggle"
                  [attr.aria-pressed]="StartWithVideo"
                  [title]="StartWithVideo ? 'Turn Off Camera' : 'Turn On Camera'"
                  (click)="ToggleVideo()"
                >
                  <i [class]="StartWithVideo ? 'fa-solid fa-video' : 'fa-solid fa-video-slash'" aria-hidden="true"></i>
                  <span>{{ StartWithVideo ? 'Cam On' : 'Cam Off' }}</span>
                </button>
              </div>
            </div>

            <!-- Speaker Output & WebAudio Test Tone -->
            <div class="mj-mtg-lobby__panel">
              <div class="mj-mtg-lobby__speaker-row">
                <label class="mj-mtg-lobby__field-label" for="mj-greenroom-speaker">
                  <i class="fa-solid fa-volume-high" aria-hidden="true"></i>
                  <span>Speaker output</span>
                </label>
                <div class="mj-mtg-lobby__speaker-inputs">
                  <select
                    id="mj-greenroom-speaker"
                    class="mj-mtg-lobby__select"
                    data-testid="greenroom-speaker-select"
                    [ngModel]="SelectedSpeakerDeviceId ?? ''"
                    (ngModelChange)="OnSpeakerSelected($event || null)"
                  >
                    <option value="">System Default Speaker</option>
                    @for (speaker of SpeakerDevices; track speaker.DeviceID) {
                      <option [value]="speaker.DeviceID">{{ speaker.Label || 'Speaker' }}</option>
                    }
                  </select>
                  <button
                    type="button"
                    mjButton
                    Variant="outline"
                    Size="sm"
                    data-testid="greenroom-test-speaker"
                    [disabled]="IsTestingSpeaker"
                    (click)="TestSpeaker()"
                  >
                    <i class="fa-solid fa-bell" aria-hidden="true"></i>
                    <span>{{ IsTestingSpeaker ? 'Playing...' : 'Test Speaker' }}</span>
                  </button>
                </div>
                @if (SpeakerTestStatus) {
                  <div class="mj-mtg-lobby__status-note" data-testid="greenroom-speaker-status">{{ SpeakerTestStatus }}</div>
                }
              </div>

              <!-- Background Effects & Noise Cancellation -->
              <div class="mj-mtg-lobby__effects-row">
                <div class="mj-mtg-lobby__field-label">
                  <i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i>
                  <span>Video &amp; Audio Effects</span>
                </div>
                <div class="mj-mtg-lobby__effect-chips">
                  <button
                    type="button"
                    mjButton
                    [Variant]="BackgroundMode === 'none' ? 'primary' : 'outline'"
                    Size="sm"
                    data-testid="greenroom-bg-none"
                    (click)="OnBackgroundModeChange('none')"
                  >
                    Off
                  </button>
                  <button
                    type="button"
                    mjButton
                    [Variant]="BackgroundMode === 'blur' ? 'primary' : 'outline'"
                    Size="sm"
                    data-testid="greenroom-bg-blur"
                    (click)="OnBackgroundModeChange('blur')"
                  >
                    Blur
                  </button>
                  <button
                    type="button"
                    mjButton
                    [Variant]="BackgroundMode === 'image' ? 'primary' : 'outline'"
                    Size="sm"
                    data-testid="greenroom-bg-virtual"
                    (click)="OnBackgroundModeChange('image')"
                  >
                    Virtual BG
                  </button>
                  <button
                    type="button"
                    mjButton
                    [Variant]="NoiseFilterEnabled ? 'primary' : 'outline'"
                    Size="sm"
                    data-testid="greenroom-noise-toggle"
                    [attr.aria-pressed]="NoiseFilterEnabled"
                    (click)="OnToggleNoiseFilter()"
                  >
                    <i class="fa-solid fa-wave-square" aria-hidden="true"></i>
                    <span>Noise Filter: {{ NoiseFilterEnabled ? 'On' : 'Off' }}</span>
                  </button>
                </div>

                @if (BackgroundMode === 'image' && VirtualBackgroundPresets.length > 0) {
                  <div class="mj-mtg-lobby__presets" data-testid="greenroom-bg-presets">
                    @for (preset of VirtualBackgroundPresets; track preset.Id) {
                      <button
                        type="button"
                        mjButton
                        [Variant]="BackgroundImageUrl === preset.ImageUrl ? 'primary' : 'outline'"
                        Size="sm"
                        (click)="OnBackgroundPresetSelected(preset.ImageUrl)"
                      >
                        {{ preset.Label }}
                      </button>
                    }
                  </div>
                }
                @if (EffectsHint) {
                  <div class="mj-mtg-lobby__status-note" data-testid="greenroom-effects-hint" role="status">
                    <i class="fa-solid fa-circle-info" aria-hidden="true"></i>
                    <span>{{ EffectsHint }}</span>
                  </div>
                }
              </div>

              <!-- iOS Audio Unlock Banner -->
              @if (NeedsIosAudioUnlock && !IosAudioUnlocked) {
                <div class="mj-mtg-lobby__ios-unlock" data-testid="greenroom-ios-unlock-banner" role="alert">
                  <div class="mj-mtg-lobby__ios-copy">
                    <i class="fa-solid fa-mobile-screen" aria-hidden="true"></i>
                    <span>Tap to unlock iOS speaker playback before joining.</span>
                  </div>
                  <button
                    type="button"
                    mjButton
                    Variant="primary"
                    Size="sm"
                    data-testid="greenroom-ios-unlock-btn"
                    (click)="OnUnlockIosAudio()"
                  >
                    Unlock Audio
                  </button>
                </div>
              }
            </div>
          </div>

          <!-- Right: Meeting Info & Roster -->
          <div class="mj-mtg-lobby__info-col">
            <div class="mj-mtg-lobby__status-pill">
              {{ Meeting.Status }}
            </div>
            <h1 class="mj-mtg-lobby__title">{{ Meeting.Title }}</h1>

            @if (Meeting.Description) {
              <p class="mj-mtg-lobby__desc">{{ Meeting.Description }}</p>
            }

            <div class="mj-mtg-lobby__meta-list">
              <div class="mj-mtg-lobby__meta-item">
                <i class="fa-solid fa-user-tie" aria-hidden="true"></i>
                <span>Host: <strong>{{ Meeting.HostUserName || 'Host' }}</strong></span>
              </div>
              @if (Meeting.ScheduledStartAt) {
                <div class="mj-mtg-lobby__meta-item">
                  <i class="fa-solid fa-clock" aria-hidden="true"></i>
                  <span>{{ FormatTime(Meeting.ScheduledStartAt) }}</span>
                </div>
              }
              @if (Meeting.AllowPhoneDialIn && Meeting.DialInPhoneNumber) {
                <div class="mj-mtg-lobby__dialin-box">
                  <div class="mj-mtg-lobby__dialin-title">
                    <i class="fa-solid fa-phone" aria-hidden="true"></i>
                    <span>Phone Dial-In</span>
                  </div>
                  <div class="mj-mtg-lobby__dialin-details">
                    <span>Number: <strong>{{ Meeting.DialInPhoneNumber }}</strong></span>
                    @if (Meeting.DialInCode) {
                      <span>PIN Code: <strong>{{ Meeting.DialInCode }}</strong></span>
                    }
                  </div>
                </div>
              }
            </div>

            @if (Meeting.Participants && Meeting.Participants.length > 0) {
              <div class="mj-mtg-lobby__roster">
                <div class="mj-mtg-lobby__roster-label">Invited ({{ Meeting.Participants.length }})</div>
                <div class="mj-mtg-lobby__roster-chips">
                  @for (p of Meeting.Participants; track p.ID) {
                    <span class="mj-mtg-lobby__roster-chip">
                      {{ p.UserName || p.AgentName || p.ExternalName || p.UserEmail || p.ExternalEmail || 'Guest' }}
                    </span>
                  }
                </div>
              </div>
            }

            <!-- Join sits in the info column, right under the meeting details, so it stays above the fold. -->
            <div class="mj-mtg-lobby__join-actions">
              <button
                type="button"
                mjButton
                Variant="primary"
                [FullWidth]="true"
                class="mj-mtg-lobby__join-btn"
                data-testid="greenroom-join-btn"
                (click)="OnJoin()"
              >
                <i class="fa-solid fa-right-to-bracket" aria-hidden="true"></i>
                <span>Join Now</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  `,
  styles: [
    `
      .mj-mtg-lobby {
        display: flex;
        justify-content: center;
        padding: var(--mj-space-4);
        background: var(--mj-bg-page);
      }
      .mj-mtg-lobby__card {
        width: 100%;
        max-width: 1040px;
        background: var(--mj-bg-surface);
        border: 1px solid var(--mj-border-default);
        border-radius: var(--mj-radius-lg);
        padding: var(--mj-space-4);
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
      .mj-mtg-lobby__content {
        display: grid;
        grid-template-columns: minmax(320px, 1.25fr) minmax(260px, 1fr);
        gap: var(--mj-space-5);
      }
      @media (max-width: 820px) {
        .mj-mtg-lobby__content {
          grid-template-columns: 1fr;
        }
      }
      .mj-mtg-lobby__preview-col {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-3);
      }
      .mj-mtg-lobby__preview {
        background: var(--mj-bg-surface-sunken);
        border: 1px solid var(--mj-border-default);
        border-radius: var(--mj-radius-md);
        padding: var(--mj-space-3);
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-3);
      }
      /* Hide inner mj-camera-check footer button when rendered inside Green Room so Join Now remains single primary CTA */
      .mj-mtg-lobby__preview ::ng-deep .check__actions {
        display: none;
      }
      .mj-mtg-lobby__controls {
        display: flex;
        justify-content: center;
        gap: var(--mj-space-2);
      }
      .mj-mtg-lobby__panel {
        background: var(--mj-bg-surface-card);
        border: 1px solid var(--mj-border-subtle);
        border-radius: var(--mj-radius-md);
        padding: var(--mj-space-3);
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-3);
      }
      .mj-mtg-lobby__speaker-row,
      .mj-mtg-lobby__effects-row {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-2);
      }
      .mj-mtg-lobby__field-label {
        display: flex;
        align-items: center;
        gap: var(--mj-space-2);
        font-size: var(--mj-text-xs);
        font-weight: var(--mj-font-semibold);
        color: var(--mj-text-secondary);
      }
      .mj-mtg-lobby__speaker-inputs {
        display: flex;
        gap: var(--mj-space-2);
        align-items: center;
      }
      .mj-mtg-lobby__select {
        flex: 1 1 auto;
        min-width: 0;
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
        border: 1px solid var(--mj-border-default);
        border-radius: var(--mj-radius-sm);
        padding: var(--mj-space-1) var(--mj-space-2);
        font-size: var(--mj-text-sm);
      }
      .mj-mtg-lobby__status-note {
        font-size: var(--mj-text-xs);
        color: var(--mj-text-muted);
      }
      .mj-mtg-lobby__effect-chips,
      .mj-mtg-lobby__presets {
        display: flex;
        flex-wrap: wrap;
        gap: var(--mj-space-2);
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
      .mj-mtg-lobby__join-actions {
        display: flex;
        margin-top: var(--mj-space-2);
        padding-top: var(--mj-space-3);
        border-top: 1px solid var(--mj-border-subtle);
      }
      .mj-mtg-lobby__info-col {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-3);
      }
      .mj-mtg-lobby__status-pill {
        align-self: flex-start;
        font-size: var(--mj-text-xs);
        font-weight: var(--mj-font-semibold);
        text-transform: uppercase;
        letter-spacing: 0.04em;
        padding: var(--mj-space-1) var(--mj-space-2);
        border-radius: var(--mj-radius-full);
        background: var(--mj-status-info-bg);
        color: var(--mj-status-info-text);
      }
      .mj-mtg-lobby__title {
        margin: 0;
        font-size: var(--mj-text-xl);
        font-weight: var(--mj-font-semibold);
        color: var(--mj-text-primary);
      }
      .mj-mtg-lobby__desc {
        margin: 0;
        color: var(--mj-text-secondary);
        font-size: var(--mj-text-sm);
      }
      .mj-mtg-lobby__meta-list {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-2);
      }
      .mj-mtg-lobby__meta-item {
        display: flex;
        align-items: center;
        gap: var(--mj-space-2);
        color: var(--mj-text-secondary);
        font-size: var(--mj-text-sm);
      }
      .mj-mtg-lobby__dialin-box {
        background: var(--mj-bg-surface-card);
        border: 1px solid var(--mj-border-subtle);
        border-radius: var(--mj-radius-sm);
        padding: var(--mj-space-3);
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-1);
      }
      .mj-mtg-lobby__dialin-title {
        font-size: var(--mj-text-xs);
        font-weight: var(--mj-font-semibold);
        color: var(--mj-text-primary);
        display: flex;
        align-items: center;
        gap: var(--mj-space-2);
      }
      .mj-mtg-lobby__dialin-details {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-1);
        font-size: var(--mj-text-xs);
        color: var(--mj-text-secondary);
      }
      .mj-mtg-lobby__roster {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-2);
      }
      .mj-mtg-lobby__roster-label {
        font-size: var(--mj-text-xs);
        font-weight: var(--mj-font-semibold);
        color: var(--mj-text-muted);
      }
      .mj-mtg-lobby__roster-chips {
        display: flex;
        flex-wrap: wrap;
        gap: var(--mj-space-1);
      }
      .mj-mtg-lobby__roster-chip {
        font-size: var(--mj-text-xs);
        background: var(--mj-bg-surface-card);
        border: 1px solid var(--mj-border-subtle);
        color: var(--mj-text-primary);
        border-radius: var(--mj-radius-full);
        padding: var(--mj-space-1) var(--mj-space-2);
      }
    `,
  ],
})
export class MJMeetingLobbyComponent implements OnInit, OnDestroy {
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
  /** Optional metadata provider used to scope `UserInfoEngine`. */
  @Input() public Provider?: IMetadataProvider;
  /**
   * Whether the card shows its own "Back to Meetings" button. Hosts that already render a back control above the lobby
   * (e.g. Explorer's Meet resource with "Back to Meet Home") set this to `false` so only one back button appears.
   */
  @Input() public ShowBackButton = true;
  /** Preset virtual background backdrops selectable in the Green Room. */
  @Input() public VirtualBackgroundPresets: readonly MJVirtualBackgroundPreset[] = DEFAULT_VIRTUAL_BACKGROUND_PRESETS;

  /** Fires on join with core audio/video booleans. */
  @Output() public JoinConfirmed = new EventEmitter<MJMeetingLobbyJoinEvent>();
  /** Fires on join with the complete Green Room device and effect configuration. */
  @Output() public JoinPrefsConfirmed = new EventEmitter<MJMeetingLobbyJoinPrefs>();
  /** Fires when the user navigates back out of the lobby. */
  @Output() public Cancelled = new EventEmitter<void>();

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
  /** Selected camera background effect mode (`none`, `blur`, or `image`). */
  public BackgroundMode: GreenRoomBackgroundMode = DEFAULT_GREEN_ROOM_MEDIA_DEFAULTS.BackgroundEffect;
  /** Selected virtual background image URL when {@link BackgroundMode} is `'image'`. */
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

  /**
   * Camera source bound to `<mj-camera-check>`: the background-processed stream while an effect is live,
   * otherwise the raw preview camera.
   */
  public get EffectivePreviewCameraSource(): MediaVideoSource | null {
    return this.processedCameraSource ?? this.PreviewState?.CameraSource ?? null;
  }

  /** Current combined Green Room join preferences snapshot. */
  public get CurrentJoinPrefs(): MJMeetingLobbyJoinPrefs {
    return {
      startWithAudio: this.StartWithAudio,
      startWithVideo: this.StartWithVideo,
      microphoneDeviceId: this.PreviewState?.Choices.MicrophoneDeviceID ?? this.SelectedMicrophoneDeviceId,
      cameraDeviceId: this.PreviewState?.Choices.CameraDeviceID ?? this.SelectedCameraDeviceId,
      speakerDeviceId: this.SelectedSpeakerDeviceId,
      backgroundEffect: this.resolveBackgroundEffect(),
      noiseFilterEnabled: this.NoiseFilterEnabled,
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

  /** Handles microphone or camera device selection from `<mj-camera-check>`. */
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

  /** Switches camera background mode (`none` | `blur` | `image`) and persists via `UserInfoEngine.Instance`. */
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

  /** Selects a virtual background preset image and persists via `UserInfoEngine.Instance`. */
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

  /** Persists latest choices, releases Green Room hardware handles, and emits join events. */
  public OnJoin(): void {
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
    this.teardownResources();
    this.JoinConfirmed.emit({
      startWithAudio: prefs.startWithAudio,
      startWithVideo: prefs.startWithVideo,
    });
    this.JoinPrefsConfirmed.emit(prefs);
  }

  /** Releases preview hardware and wake lock before returning to meetings list. */
  public OnBack(): void {
    this.teardownResources();
    this.Cancelled.emit();
  }

  /** Formats an ISO timestamp cleanly for the meeting card header. */
  public FormatTime(iso: string): string {
    try {
      return new Date(iso).toLocaleString();
    } catch {
      return iso;
    }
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
