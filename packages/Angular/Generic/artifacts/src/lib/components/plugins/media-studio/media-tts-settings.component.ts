import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  OnChanges,
  OnDestroy,
  Output,
  SimpleChanges,
  ViewChild,
  inject,
} from '@angular/core';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import {
  BuildTTSCatalogModelsFromRawRecords,
  IsSafeAudioPreviewUrl,
  type MediaBrandKitTTSDefaults,
  type MediaSpeakerSpec,
  type MediaTTSModelOption,
  type MediaTTSSettings,
} from '@memberjunction/artifacts-core';
import {
  MJMediaTTSSettingsController,
  type MediaTTSVoicePreviewRequest,
} from '@memberjunction/artifacts-core/dom';
import {
  MediaStudioGetTTSCatalogOperation,
  MediaStudioPreviewTTSVoiceOperation,
} from '@memberjunction/core-entities';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';

function buildLocalFallbackTTSModels(): MediaTTSModelOption[] {
  const engine = AIEngineBase.Instance;
  return BuildTTSCatalogModelsFromRawRecords(
    (engine.Models ?? []).map((model) => ({
      ID: model.ID,
      Name: model.Name,
      Description: model.Description,
      APIName: model.APIName,
      AIModelType: model.AIModelType,
      IsActive: model.IsActive,
      PowerRank: model.PowerRank,
      ActiveInferenceVendors: (model.ModelVendors ?? [])
        .filter((mv) => mv?.Status === 'Active' && engine.IsInferenceProvider(mv))
        .map((mv) => ({
          VendorID: mv.VendorID,
          VendorName: mv.Vendor,
          DriverClass: mv.DriverClass,
          APIName: mv.APIName,
          Priority: mv.Priority,
          IsConfigured: true,
        })),
    })),
  );
}

function decodeBase64ToObjectUrl(base64: string, mimeType: string): string {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: mimeType || 'audio/mpeg' });
  return URL.createObjectURL(blob);
}

/**
 * Angular L3A component for configuring per-production TTS Model, Vendor, Voice,
 * Brand Kit inheritance, capability-driven audio settings, and multi-speaker mapping.
 *
 * Mounts {@link MJMediaTTSSettingsController} from `@memberjunction/artifacts-core/dom`
 * with zero duplicated HTML or CSS, hydrates active TTS models from `MediaStudio.GetTTSCatalog`
 * (with `AIEngineBase` metadata fallback), and auditions voices via `MediaStudio.PreviewTTSVoice`.
 */
@Component({
  standalone: true,
  selector: 'mj-media-tts-settings',
  template: `<div #controllerHost class="mj-tts-settings-host" data-testid="mj-media-tts-settings-angular"></div>`,
  styles: [
    `
      :host {
        display: block;
        width: 100%;
      }
      .mj-tts-settings-host {
        width: 100%;
      }
    `,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MediaTTSSettingsComponent
  extends BaseAngularComponent
  implements AfterViewInit, OnChanges, OnDestroy
{
  private readonly cdr = inject(ChangeDetectorRef);

  @ViewChild('controllerHost', { static: true })
  private controllerHostRef!: ElementRef<HTMLDivElement>;

  @Input() Value: MediaTTSSettings | null = null;
  @Input() Speakers: MediaSpeakerSpec[] = [];
  @Input() BrandKitDefaults: MediaBrandKitTTSDefaults | null = null;
  @Input() ShowMultiSpeaker = false;
  @Input() Compact = false;
  @Input() HideTitle = false;
  @Input() Readonly = false;
  /** Optional catalog override for unit tests, Storybook, or host-preloaded catalogs. */
  @Input() CatalogModelsOverride: MediaTTSModelOption[] | null = null;

  @Output() ValueChange = new EventEmitter<MediaTTSSettings>();
  @Output() SpeakersChange = new EventEmitter<MediaSpeakerSpec[]>();
  @Output() CatalogLoaded = new EventEmitter<MediaTTSModelOption[]>();

  private controller: MJMediaTTSSettingsController | null = null;
  private catalogModels: MediaTTSModelOption[] = [];
  private isLoading = false;
  private previewingKey: string | null = null;
  private statusMessage: string | null = null;
  private statusIsError = false;
  private loadSeq = 0;
  private previewSeq = 0;
  private activeAudio: HTMLAudioElement | null = null;
  private activeObjectUrl: string | null = null;
  private destroyed = false;

  ngAfterViewInit(): void {
    this.mountController();
    if (this.CatalogModelsOverride) {
      this.catalogModels = [...this.CatalogModelsOverride];
      this.isLoading = false;
      this.syncControllerProps();
      this.CatalogLoaded.emit(this.catalogModels);
    } else {
      void this.loadCatalog();
    }
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['CatalogModelsOverride'] && this.controller) {
      if (this.CatalogModelsOverride) {
        this.catalogModels = [...this.CatalogModelsOverride];
        this.isLoading = false;
        this.syncControllerProps();
        this.CatalogLoaded.emit(this.catalogModels);
      } else {
        void this.loadCatalog();
      }
      return;
    }
    if (changes['Provider'] && !this.CatalogModelsOverride && this.controller) {
      void this.loadCatalog();
      return;
    }
    if (this.controller) {
      this.syncControllerProps();
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.loadSeq += 1;
    this.stopPreviewAudio(false);
    this.controller?.Destroy();
    this.controller = null;
  }

  /** Returns the currently hydrated TTS catalog models. */
  public get CatalogModels(): ReadonlyArray<MediaTTSModelOption> {
    return this.catalogModels;
  }

  /** Reloads the live TTS catalog from `MediaStudio.GetTTSCatalog` / `AIEngineBase`. */
  public RefreshCatalog(): void {
    if (this.CatalogModelsOverride) {
      return;
    }
    void this.loadCatalog();
  }

  private mountController(): void {
    const host = this.controllerHostRef?.nativeElement;
    if (!host) {
      return;
    }
    this.controller = new MJMediaTTSSettingsController({
      Models: this.catalogModels,
      Settings: this.Value ?? undefined,
      Speakers: this.Speakers,
      BrandKitDefaults: this.BrandKitDefaults,
      ShowMultiSpeaker: this.ShowMultiSpeaker,
      Compact: this.Compact,
      HideTitle: this.HideTitle,
      Readonly: this.Readonly,
      IsLoading: this.isLoading,
      PreviewingKey: this.previewingKey,
      StatusMessage: this.statusMessage,
      StatusIsError: this.statusIsError,
      OnSettingsChange: (next) => {
        this.Value = next;
        this.ValueChange.emit(next);
        this.cdr.markForCheck();
      },
      OnSpeakersChange: (nextSpeakers) => {
        this.Speakers = nextSpeakers;
        this.SpeakersChange.emit(nextSpeakers);
        this.cdr.markForCheck();
      },
      OnPreviewVoice: (request) => {
        void this.handlePreviewVoice(request);
      },
    });
    this.controller.Mount(host);
  }

  private syncControllerProps(): void {
    this.controller?.Update({
      Models: this.catalogModels,
      Settings: this.Value ?? undefined,
      Speakers: this.Speakers,
      BrandKitDefaults: this.BrandKitDefaults,
      ShowMultiSpeaker: this.ShowMultiSpeaker,
      Compact: this.Compact,
      HideTitle: this.HideTitle,
      Readonly: this.Readonly,
      IsLoading: this.isLoading,
      PreviewingKey: this.previewingKey,
      StatusMessage: this.statusMessage,
      StatusIsError: this.statusIsError,
    });
  }

  private async loadCatalog(): Promise<void> {
    const seq = ++this.loadSeq;
    this.isLoading = true;
    this.syncControllerProps();

    const provider = this.ProviderToUse;
    const user = provider?.CurrentUser;

    try {
      const op = new MediaStudioGetTTSCatalogOperation();
      const opRes = await op.Execute(
        { IncludeUnconfigured: true, RefreshVoices: true },
        { provider: provider ?? undefined, user: user ?? undefined },
      );
      if (this.destroyed || seq !== this.loadSeq) {
        return;
      }
      if (opRes.Success && opRes.Output?.Success && opRes.Output.Models.length > 0) {
        this.catalogModels = opRes.Output.Models;
        this.isLoading = false;
        this.syncControllerProps();
        this.CatalogLoaded.emit(this.catalogModels);
        this.cdr.markForCheck();
        return;
      }
    } catch {
      // Fall back cleanly to client-side AIEngineBase metadata + L0 curated voice lists.
    }

    try {
      await AIEngineBase.Instance.Config(false, user, provider);
      if (this.destroyed || seq !== this.loadSeq) {
        return;
      }
      this.catalogModels = buildLocalFallbackTTSModels();
    } catch {
      if (this.destroyed || seq !== this.loadSeq) {
        return;
      }
      this.catalogModels = [];
    } finally {
      if (!this.destroyed && seq === this.loadSeq) {
        this.isLoading = false;
        this.syncControllerProps();
        this.CatalogLoaded.emit(this.catalogModels);
        this.cdr.markForCheck();
      }
    }
  }

  private stopPreviewAudio(updateUi: boolean): void {
    this.previewSeq += 1;
    if (this.activeAudio) {
      this.activeAudio.onended = null;
      this.activeAudio.onerror = null;
      this.activeAudio.pause();
      this.activeAudio.src = '';
      this.activeAudio = null;
    }
    if (this.activeObjectUrl) {
      URL.revokeObjectURL(this.activeObjectUrl);
      this.activeObjectUrl = null;
    }
    this.previewingKey = null;
    if (updateUi && !this.destroyed) {
      this.syncControllerProps();
      this.cdr.markForCheck();
    }
  }

  private async handlePreviewVoice(request: MediaTTSVoicePreviewRequest): Promise<void> {
    const targetKey = request.SpeakerID ?? 'production';
    if (this.previewingKey === targetKey) {
      this.stopPreviewAudio(false);
      this.statusMessage = null;
      this.statusIsError = false;
      this.syncControllerProps();
      this.cdr.markForCheck();
      return;
    }

    this.stopPreviewAudio(false);
    const seq = this.previewSeq;
    this.previewingKey = targetKey;
    this.statusMessage = null;
    this.statusIsError = false;

    if (request.PreviewUrl && IsSafeAudioPreviewUrl(request.PreviewUrl)) {
      this.playPreviewUrl(request.PreviewUrl, seq, false);
      return;
    }

    if (!request.ModelID) {
      this.stopPreviewAudio(false);
      this.statusMessage = 'Select an active TTS model to preview this voice.';
      this.statusIsError = true;
      this.syncControllerProps();
      this.cdr.markForCheck();
      return;
    }

    this.statusMessage = `Synthesizing preview with ${request.VoiceName || request.VoiceID}…`;
    this.statusIsError = false;
    this.syncControllerProps();
    this.cdr.markForCheck();

    const provider = this.ProviderToUse;
    const user = provider?.CurrentUser;

    try {
      const op = new MediaStudioPreviewTTSVoiceOperation();
      const opRes = await op.Execute(
        {
          ModelID: request.ModelID,
          ...(request.VendorID ? { VendorID: request.VendorID } : {}),
          VoiceID: request.VoiceID,
          ...(request.Speed !== undefined ? { Speed: request.Speed } : {}),
          ...(request.Stability !== undefined ? { Stability: request.Stability } : {}),
          ...(request.SimilarityBoost !== undefined ? { SimilarityBoost: request.SimilarityBoost } : {}),
          ...(request.Style !== undefined ? { Style: request.Style } : {}),
          ...(request.UseSpeakerBoost !== undefined ? { UseSpeakerBoost: request.UseSpeakerBoost } : {}),
          ...(request.Instructions ? { Instructions: request.Instructions } : {}),
        },
        { provider: provider ?? undefined, user: user ?? undefined },
      );

      if (this.destroyed || seq !== this.previewSeq) {
        return;
      }

      if (!opRes.Success || !opRes.Output?.Success || !opRes.Output.AudioBase64) {
        this.stopPreviewAudio(false);
        this.statusMessage =
          opRes.Output?.ErrorMessage || opRes.ErrorMessage || 'Voice preview is unavailable for this model.';
        this.statusIsError = true;
        this.syncControllerProps();
        this.cdr.markForCheck();
        return;
      }

      this.statusMessage = null;
      this.statusIsError = false;
      const objectUrl = decodeBase64ToObjectUrl(
        opRes.Output.AudioBase64,
        opRes.Output.MimeType ?? 'audio/mpeg',
      );
      this.playPreviewUrl(objectUrl, seq, true);
    } catch (err: unknown) {
      if (!this.destroyed && seq === this.previewSeq) {
        this.stopPreviewAudio(false);
        this.statusMessage = err instanceof Error ? err.message : 'Voice preview request failed.';
        this.statusIsError = true;
        this.syncControllerProps();
        this.cdr.markForCheck();
      }
    }
  }

  private playPreviewUrl(url: string, seq: number, revokeAfter: boolean): void {
    if (this.destroyed || seq !== this.previewSeq) {
      if (revokeAfter) {
        URL.revokeObjectURL(url);
      }
      return;
    }
    const audio = new Audio(url);
    this.activeAudio = audio;
    if (revokeAfter) {
      this.activeObjectUrl = url;
    }
    audio.onended = () => {
      if (!this.destroyed && seq === this.previewSeq) {
        this.stopPreviewAudio(true);
      }
    };
    audio.onerror = () => {
      if (!this.destroyed && seq === this.previewSeq) {
        this.stopPreviewAudio(false);
        this.statusMessage = 'Audio playback failed.';
        this.statusIsError = true;
        this.syncControllerProps();
        this.cdr.markForCheck();
      }
    };
    this.syncControllerProps();
    this.cdr.markForCheck();

    void audio.play().catch((err: unknown) => {
      if (!this.destroyed && seq === this.previewSeq) {
        this.stopPreviewAudio(false);
        this.statusMessage = err instanceof Error ? err.message : 'Unable to play voice preview.';
        this.statusIsError = true;
        this.syncControllerProps();
        this.cdr.markForCheck();
      }
    });
  }
}
