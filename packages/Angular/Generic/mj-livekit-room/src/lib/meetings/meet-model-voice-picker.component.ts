import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, Output, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { UUIDsEqual } from '@memberjunction/global';
import { MJDropdownComponent } from '@memberjunction/ng-ui-components';
import type { RealtimeModelVoices, RealtimeVoiceOption } from '@memberjunction/graphql-dataprovider';

/**
 * The voices a meeting can offer for a model choice: the chosen model's voices, or — for "Default model" (`null`) — the
 * voices of the agent's own configured Realtime model (`defaultModelId`, from `realtime.modelID`) when it is one of the
 * active models, else the first active Realtime model's, so a user can always pick a voice without first choosing a
 * non-default model.
 */
export function MeetVoicesForModel(
  models: readonly RealtimeModelVoices[],
  modelId: string | null | undefined,
  defaultModelId?: string | null,
): RealtimeVoiceOption[] {
  if (modelId) {
    return models.find((m) => UUIDsEqual(m.ModelID, modelId))?.Voices ?? [];
  }
  if (defaultModelId) {
    // `realtime.modelPreference` may name the model rather than id it.
    const wanted = defaultModelId.trim().toLowerCase();
    const agentDefault = models.find((m) => UUIDsEqual(m.ModelID, defaultModelId) || (m.ModelName ?? '').trim().toLowerCase() === wanted);
    if (agentDefault) {
      return agentDefault.Voices;
    }
  }
  return models[0]?.Voices ?? [];
}

/**
 * Whether a meeting shows the Realtime model picker: there are models to offer, the user may pick one (the
 * `Realtime: Advanced Session Controls` holder, or anyone when there is a real choice of more than one model), and the
 * selected agent does not forbid it (`realtime.allowUserModelOverride: false` — see `IsAgentModelOverrideAllowed`).
 */
export function ShowMeetModelPicker(
  canPickModelVoice: boolean,
  models: readonly RealtimeModelVoices[],
  allowModelOverride: boolean | null | undefined,
): boolean {
  return models.length > 0 && (canPickModelVoice || models.length > 1) && allowModelOverride !== false;
}

/** The avatar that comes with a picked voice (its trimmed `AvatarID`), or `null` when it has none. */
export function MeetVoiceAvatarId(voice: RealtimeVoiceOption | null | undefined): string | null {
  return voice?.AvatarID?.trim() || null;
}

/** Distinguishes the element ids of several pickers on one page (labels and hints are referenced by id). */
let nextPickerId = 0;

/**
 * `mj-meet-model-voice-picker` — the Realtime model + voice choice for an agent joining a meeting, the same UX as the
 * conversations Realtime picker: an optional native model select ("Default model" + active Realtime models) and an
 * `mj-dropdown` voice list with one option per persona (two personas can share a voice id), each showing the persona's
 * preview image and a camera mark when the voice comes with an avatar, plus a polite live "Comes with an avatar" hint.
 *
 * Pure @Input/@Output: the host owns the choice. Picking a model also emits `VoiceChange(null)` so a voice never outlives
 * the model it belongs to.
 */
@Component({
  selector: 'mj-meet-model-voice-picker',
  standalone: true,
  imports: [FormsModule, MJDropdownComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (ShowModelPicker && Models.length) {
      <div class="mj-mvp__row">
        <label class="mj-mvp__label" [attr.for]="ModelSelectId">
          <i class="fa-solid fa-microchip" aria-hidden="true"></i>
          <span>Model</span>
        </label>
        <select
          class="mj-input mj-mvp__select"
          data-testid="mj-mvp-model"
          title="Model"
          [id]="ModelSelectId"
          [disabled]="Disabled"
          (change)="OnModelSelect($event)"
        >
          <option value="" [selected]="!ModelId">Default model</option>
          @for (m of Models; track m.ModelID) {
            <option [value]="m.ModelID" [selected]="IsSelectedModel(m)">{{ m.ModelName }}</option>
          }
        </select>
      </div>
    }
    @if (Voices.length) {
      <div class="mj-mvp__row mj-mvp__row--voice" data-testid="mj-mvp-voice">
        <span class="mj-mvp__label" [id]="VoiceLabelId">
          <i class="fa-solid fa-wave-square" aria-hidden="true"></i>
          <span>Voice</span>
        </span>
        <!-- No ValueField: an option is its voice object, one per persona, because two personas
             can share a voice id (a voice, and the same voice with a face). -->
        <mj-dropdown
          class="mj-mvp__voice-dropdown"
          [InputId]="VoiceSelectId"
          [AriaLabelledBy]="VoiceLabelId"
          [AriaDescribedBy]="VoiceHintId"
          [Data]="Voices"
          TextField="Name"
          DefaultItem="Default voice"
          [Disabled]="Disabled"
          [ngModel]="Voice"
          (ValueChange)="OnVoicePicked($event)"
        >
          <ng-template #mjDropdownItem let-item>
            @if (VoiceOptionFor(item); as voice) {
              <span class="mj-mvp__voice">
                @if (PreviewImageFor(voice); as image) {
                  <img class="mj-mvp__voice-image" [src]="image" alt="" (error)="OnPreviewImageError(image)" />
                }
                <span class="mj-mvp__voice-name">{{ voice.Name }}</span>
                @if (voice.AvatarID) {
                  <span class="mj-mvp__voice-avatar" title="Comes with an avatar">
                    <i class="fa-solid fa-video" aria-hidden="true"></i>
                    <span class="mj-mvp__sr-only">Comes with an avatar</span>
                  </span>
                }
              </span>
            }
          </ng-template>
        </mj-dropdown>
        <!-- Always present, so screen readers announce the hint when a pick adds it. -->
        <div class="mj-mvp__hint" [id]="VoiceHintId" aria-live="polite">
          @if (VoiceHasAvatar) {
            <span class="mj-mvp__hint-line">
              <i class="fa-solid fa-video" aria-hidden="true"></i>
              <span>Comes with an avatar</span>
            </span>
          }
        </div>
      </div>
    }
  `,
  styles: [
    `
      :host {
        display: flex;
        flex-direction: column;
        gap: 6px;
        min-width: 0;
      }
      .mj-mvp__row {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr);
        column-gap: 8px;
        align-items: center;
        min-width: 0;
      }
      .mj-mvp__label {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: 12px;
        color: var(--mj-text-secondary);
        white-space: nowrap;
      }
      .mj-mvp__label i {
        font-size: 11px;
        color: var(--mj-text-muted);
      }
      /* The model select and the voice dropdown share one compact control shape (height, padding, radius, type). */
      .mj-mvp__select {
        min-width: 0;
        width: 100%;
        min-height: 30px;
        padding: 5px 8px;
        font-size: 12px;
        line-height: 1.5;
        border-radius: var(--mj-radius-sm);
        color: var(--mj-text-primary);
      }
      .mj-mvp__voice-dropdown {
        min-width: 0;
      }
      .mj-mvp__hint {
        grid-column: 2;
      }
      .mj-mvp__hint-line {
        display: flex;
        align-items: center;
        gap: 6px;
        padding-top: 4px;
        font-size: 11px;
        color: var(--mj-text-secondary);
      }
      .mj-mvp__hint-line i {
        font-size: 10px;
        color: var(--mj-brand-primary);
      }
      :host ::ng-deep .mj-mvp__row--voice .mj-dropdown {
        min-height: 30px;
        padding: 5px 8px;
        font-size: 12px;
        line-height: 1.5;
        border-radius: var(--mj-radius-sm);
        color: var(--mj-text-primary);
      }
      /* "Default voice" is a real choice, not a placeholder: render it like the model select's "Default model" so an
         enabled dropdown never reads as disabled. The disabled state keeps the dropdown's own muted styling. */
      :host ::ng-deep .mj-mvp__row--voice .mj-dropdown:not(.mj-dropdown--disabled) .mj-dropdown-placeholder {
        color: var(--mj-text-primary);
      }
      .mj-mvp__voice {
        display: flex;
        align-items: center;
        gap: 8px;
        width: 100%;
        min-width: 0;
      }
      .mj-mvp__voice-image {
        width: 20px;
        height: 20px;
        flex-shrink: 0;
        border-radius: 50%;
        object-fit: cover;
        background: var(--mj-bg-surface-sunken);
      }
      .mj-mvp__voice-name {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .mj-mvp__voice-avatar {
        flex-shrink: 0;
        font-size: 11px;
        color: var(--mj-brand-primary);
      }
      .mj-mvp__sr-only {
        position: absolute;
        width: 1px;
        height: 1px;
        padding: 0;
        margin: -1px;
        overflow: hidden;
        clip: rect(0, 0, 0, 0);
        white-space: nowrap;
        border: 0;
      }
    `,
  ],
})
export class MJMeetModelVoicePickerComponent {
  /** Active Realtime models and their voices. */
  @Input() public Models: RealtimeModelVoices[] = [];
  /** Whether the model select shows (compute it with {@link ShowMeetModelPicker}). */
  @Input() public ShowModelPicker = false;
  /** The chosen model id, or `null` for "Default model". */
  @Input() public ModelId: string | null = null;
  /**
   * The agent's own configured Realtime model (`realtime.modelID` on its `TypeConfiguration`), or `null` when it has
   * none. With "Default model" chosen, the voice list offers this model's voices.
   */
  @Input() public DefaultModelId: string | null = null;
  /** The chosen voice option (one of {@link Voices}, by identity), or `null` for "Default voice". */
  @Input() public Voice: RealtimeVoiceOption | null = null;
  /** Disables both controls (e.g. while the agent is being added). */
  @Input() public Disabled = false;

  /** The model chosen in the model select (`null` = "Default model"). */
  @Output() public ModelIdChange = new EventEmitter<string | null>();
  /** The voice chosen (`null` = "Default voice"); also emitted with `null` whenever the model changes. */
  @Output() public VoiceChange = new EventEmitter<RealtimeVoiceOption | null>();

  private readonly cdr = inject(ChangeDetectorRef);
  private readonly failedPreviewImages = new Set<string>();
  private readonly idBase = `mj-mvp-${nextPickerId++}`;

  public readonly ModelSelectId = `${this.idBase}-model`;
  public readonly VoiceSelectId = `${this.idBase}-voice`;
  public readonly VoiceLabelId = `${this.idBase}-voice-label`;
  public readonly VoiceHintId = `${this.idBase}-voice-hint`;

  /** The voices on offer for the current model choice (see {@link MeetVoicesForModel}). */
  public get Voices(): RealtimeVoiceOption[] {
    return MeetVoicesForModel(this.Models, this.ModelId, this.DefaultModelId);
  }

  /** Whether the picked voice comes with an avatar (drives the hint). */
  public get VoiceHasAvatar(): boolean {
    return MeetVoiceAvatarId(this.Voice) !== null;
  }

  public IsSelectedModel(model: RealtimeModelVoices): boolean {
    return !!this.ModelId && UUIDsEqual(model.ModelID, this.ModelId);
  }

  /** Records a model pick (`''` = "Default model"), and clears the voice so it can't outlive the switch. */
  public OnModelSelect(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    this.ModelIdChange.emit(value ? value : null);
    this.VoiceChange.emit(null);
  }

  /** Records a voice pick from the voice list (`null` = "Default voice"). */
  public OnVoicePicked(item: unknown): void {
    this.VoiceChange.emit(this.VoiceOptionFor(item) ?? null);
  }

  /**
   * The voice an item of the voice list is. The list's items are {@link Voices}' own objects, matched by identity: an
   * option is a persona, and two personas can share a voice id.
   */
  public VoiceOptionFor(item: unknown): RealtimeVoiceOption | undefined {
    return this.Voices.find((voice) => voice === item);
  }

  /** The voice's persona preview image to show, or `null` when it has none or the image failed to load. */
  public PreviewImageFor(voice: RealtimeVoiceOption): string | null {
    const url = voice.PreviewImageURL?.trim();
    return url && !this.failedPreviewImages.has(url) ? url : null;
  }

  /** Hides a preview image that failed to load. */
  public OnPreviewImageError(url: string): void {
    this.failedPreviewImages.add(url);
    this.cdr.markForCheck();
  }
}
