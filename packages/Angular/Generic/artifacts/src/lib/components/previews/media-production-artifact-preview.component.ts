import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  OnDestroy,
  OnInit,
  inject,
} from '@angular/core';
import { ComputeMediaMasterTimeline, type MediaProjectSpec } from '@memberjunction/artifacts-core';
import { MintMediaAccessUrl } from '@memberjunction/ng-media-player';
import { BaseArtifactPreviewComponent } from './base-artifact-preview.component';
import {
  ExtractMediaSidecarFileIds,
  FormatTicksAsTimecode,
  GetActiveImageVariants,
  GetMediaKindIcon,
  GetMediaKindLabel,
  ParseMediaStudioSpec,
} from '../plugins/media-studio/media-studio.types';

const PREVIEW_WAVEFORM_BAR_HEIGHTS: readonly number[] = [
  24, 52, 78, 44, 92, 65, 38, 84, 58, 74, 30, 88, 62, 46, 70, 34,
]; // Visual waveform signature heights (%) for compact Audio Production preview badges

/**
 * Compact Library & conversation card preview for unified `Media` artifacts
 * (`Image Production`, `Video Production`, and `Audio Production`):
 * - Image Production: renders selected variant thumbnail(s) + variant count & aspect-ratio chips.
 * - Video Production: renders poster frame or compact storage media player + status/duration badge.
 * - Audio Production: renders waveform badge + speaker/chapter count & duration badge.
 */
@Component({
  standalone: false,
  selector: 'mj-media-production-artifact-preview',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="mp-preview" data-testid="media-production-preview" [attr.data-media-kind]="MediaKind || 'unknown'">
      @if (Spec && MediaKind === 'image') {
        <div class="mp-preview__image-stage" data-testid="media-preview-image">
          @if (PrimaryImageUrl) {
            <img
              class="mp-preview__thumb-img"
              [src]="PrimaryImageUrl"
              [alt]="Spec.Title || 'Image Production variant'"
              loading="lazy"
            />
          } @else {
            <div class="mp-preview__placeholder">
              <i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i>
              <span>{{ ImageAspectRatio }} · {{ ImageStylePreset }}</span>
            </div>
          }
          <div class="mp-preview__overlay-badges">
            <span class="mp-preview__chip mp-preview__chip--kind" data-testid="media-preview-kind-chip">
              <i [class]="KindIcon" aria-hidden="true"></i>
              Image
            </span>
            <span class="mp-preview__chip" data-testid="media-preview-variant-count">
              {{ VariantCount }} {{ VariantCount === 1 ? 'variant' : 'variants' }}
            </span>
          </div>
        </div>
      } @else if (Spec && MediaKind === 'video') {
        <div class="mp-preview__video-stage" data-testid="media-preview-video">
          @if (PrimaryVideoFileID) {
            <div class="mp-preview__player" (click)="$event.stopPropagation()">
              <mj-storage-media-player
                [FileID]="PrimaryVideoFileID"
                [PosterFileID]="PosterFileID"
                [Provider]="ProviderToUse"
                [ShowTranscript]="false"
                [ShowTranscriptToggle]="false"
                [ShowWaveform]="false"
                [ShowSpeedControl]="false"
                [ShowSkipControls]="false"
                [ShowVolume]="false"
              ></mj-storage-media-player>
            </div>
          } @else if (PosterImageUrl) {
            <img
              class="mp-preview__thumb-img"
              [src]="PosterImageUrl"
              [alt]="Spec.Title || 'Video Production poster'"
              loading="lazy"
            />
          } @else {
            <div class="mp-preview__placeholder">
              <i class="fa-solid fa-clapperboard" aria-hidden="true"></i>
              <span>{{ VideoStatusText || 'Video Production' }}</span>
            </div>
          }
          <div class="mp-preview__overlay-badges">
            <span class="mp-preview__chip mp-preview__chip--kind" data-testid="media-preview-kind-chip">
              <i [class]="KindIcon" aria-hidden="true"></i>
              Video
            </span>
            @if (DurationLabel) {
              <span class="mp-preview__chip">{{ DurationLabel }}</span>
            }
          </div>
        </div>
      } @else if (Spec && MediaKind === 'audio') {
        <div class="mp-preview__audio-stage" data-testid="media-preview-audio">
          <div class="mp-preview__waveform" aria-hidden="true">
            @for (barPct of WaveformBars; track $index) {
              <span class="mp-preview__wave-bar" [style.height.%]="barPct"></span>
            }
          </div>
          <div class="mp-preview__audio-meta">
            <span class="mp-preview__chip mp-preview__chip--kind" data-testid="media-preview-kind-chip">
              <i [class]="KindIcon" aria-hidden="true"></i>
              Audio
            </span>
            <span class="mp-preview__audio-stat">
              {{ AudioChapterCount }} {{ AudioChapterCount === 1 ? 'chapter' : 'chapters' }}
            </span>
            @if (DurationLabel) {
              <span class="mp-preview__audio-stat">{{ DurationLabel }}</span>
            }
          </div>
        </div>
      } @else {
        <div class="mp-preview__placeholder" data-testid="media-preview-empty">
          <i class="fa-solid fa-photo-film" aria-hidden="true"></i>
          <span>{{ FallbackLabel }}</span>
        </div>
      }
    </div>
  `,
  styles: [
    `
      :host {
        display: block;
        width: 100%;
      }
      .mp-preview {
        position: relative;
        width: 100%;
        border-radius: var(--mj-radius-sm);
        overflow: hidden;
        background: var(--mj-bg-surface-sunken);
        border: 1px solid var(--mj-border-subtle);
      }
      .mp-preview__image-stage,
      .mp-preview__video-stage {
        position: relative;
        width: 100%;
        min-height: 112px;
        max-height: 148px;
        display: flex;
        align-items: center;
        justify-content: center;
        overflow: hidden;
      }
      .mp-preview__thumb-img {
        width: 100%;
        height: 132px;
        object-fit: cover;
        display: block;
      }
      .mp-preview__player {
        width: 100%;
        max-height: 140px;
        overflow: hidden;
      }
      .mp-preview__overlay-badges {
        position: absolute;
        left: var(--mj-space-2);
        right: var(--mj-space-2);
        bottom: var(--mj-space-2);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--mj-space-1-5);
        pointer-events: none;
      }
      .mp-preview__chip {
        display: inline-flex;
        align-items: center;
        gap: var(--mj-space-1);
        padding: var(--mj-space-0-5) var(--mj-space-2);
        border-radius: var(--mj-radius-full);
        font-size: var(--mj-text-xs);
        font-weight: var(--mj-font-medium);
        background: var(--mj-bg-surface-elevated);
        color: var(--mj-text-primary);
        border: 1px solid var(--mj-border-default);
        font-variant-numeric: tabular-nums;
      }
      .mp-preview__chip--kind {
        background: color-mix(in srgb, var(--mj-brand-primary) 14%, var(--mj-bg-surface));
        color: var(--mj-brand-primary);
        border-color: color-mix(in srgb, var(--mj-brand-primary) 30%, var(--mj-border-default));
      }
      .mp-preview__audio-stage {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-2-5);
        padding: var(--mj-space-3);
        min-height: 104px;
        justify-content: center;
        background: var(--mj-bg-surface-card);
      }
      .mp-preview__waveform {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 4px;
        height: 44px;
        padding: var(--mj-space-1) 0;
      }
      .mp-preview__wave-bar {
        width: 4px;
        flex: 0 0 4px;
        border-radius: var(--mj-radius-xs);
        background: color-mix(in srgb, var(--mj-brand-primary) 70%, var(--mj-border-strong));
      }
      .mp-preview__audio-meta {
        display: flex;
        align-items: center;
        gap: var(--mj-space-2);
        flex-wrap: wrap;
      }
      .mp-preview__audio-stat {
        font-size: var(--mj-text-xs);
        color: var(--mj-text-secondary);
        font-variant-numeric: tabular-nums;
      }
      .mp-preview__placeholder {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: var(--mj-space-1-5);
        height: 112px;
        width: 100%;
        padding: var(--mj-space-3);
        color: var(--mj-text-secondary);
        font-size: var(--mj-text-xs);
      }
      .mp-preview__placeholder i {
        font-size: var(--mj-text-xl);
        color: var(--mj-text-muted);
      }
    `,
  ],
})
export class MediaProductionArtifactPreviewComponent
  extends BaseArtifactPreviewComponent
  implements OnInit, OnDestroy
{
  private readonly cdr = inject(ChangeDetectorRef);
  private destroyed = false;

  public Spec: MediaProjectSpec | null = null;
  public MediaKind: MediaProjectSpec['MediaKind'] | null = null;
  public PrimaryImageUrl: string | null = null;
  public PosterImageUrl: string | null = null;
  public PrimaryVideoFileID: string | null = null;
  public PosterFileID: string | null = null;
  public VariantCount = 0;
  public ImageAspectRatio = '16:9';
  public ImageStylePreset = 'editorial';
  public VideoStatusText = '';
  public AudioChapterCount = 0;
  public DurationLabel = '';
  public readonly WaveformBars = PREVIEW_WAVEFORM_BAR_HEIGHTS;

  public get KindIcon(): string {
    return this.MediaKind ? GetMediaKindIcon(this.MediaKind) : 'fa-solid fa-photo-film';
  }

  public get FallbackLabel(): string {
    return this.MediaKind ? GetMediaKindLabel(this.MediaKind) : 'Media Production';
  }

  async ngOnInit(): Promise<void> {
    this.parseSpec();
    this.isLoading = false;
    await this.hydratePreviewAssets();
    this.cdr.markForCheck();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
  }

  private parseSpec(): void {
    const parsed = ParseMediaStudioSpec(this.artifactVersion?.Content, {
      ArtifactID: this.artifactVersion?.ArtifactID ?? undefined,
      Title: this.artifactVersion?.Name ?? undefined,
    });
    if (!parsed) {
      this.Spec = null;
      this.MediaKind = null;
      return;
    }

    const spec = parsed.Spec;
    this.Spec = spec;
    this.MediaKind = spec.MediaKind;

    if (spec.MediaKind === 'image') {
      const variants = GetActiveImageVariants(spec);
      this.VariantCount = variants.length;
      this.ImageAspectRatio = spec.Image.CreativeBrief.AspectRatio;
      this.ImageStylePreset = spec.Image.CreativeBrief.StylePreset;
      return;
    }

    const timeline = ComputeMediaMasterTimeline(spec);
    if (timeline.TotalDurationTicks > 0) {
      this.DurationLabel = FormatTicksAsTimecode(timeline.TotalDurationTicks, timeline.TicksPerSecond);
    }

    if (spec.MediaKind === 'audio') {
      this.AudioChapterCount = timeline.Beats.length;
      return;
    }

    const sidecars = ExtractMediaSidecarFileIds(spec);
    this.PosterFileID = sidecars.PosterFileID;

    const videos = (
      spec.Video.OutputManifest as { Videos?: Record<string, { FileID?: string }> } | undefined
    )?.Videos;
    if (videos) {
      const firstFile = Object.values(videos).find((v) => v?.FileID && !v.FileID.startsWith('inline:'));
      this.PrimaryVideoFileID = firstFile?.FileID ?? null;
    }

    const rawStatus = (spec.Video.Status || '').trim();
    if (!this.PrimaryVideoFileID) {
      const lower = rawStatus.toLowerCase();
      this.VideoStatusText =
        lower === 'rendering' || lower === 'blocked' || lower === 'failed' ? rawStatus : 'Draft';
    } else {
      this.VideoStatusText = rawStatus.toLowerCase() === 'delivered' ? rawStatus : 'Rendered';
    }
  }

  private async hydratePreviewAssets(): Promise<void> {
    if (!this.Spec || !this.ProviderToUse) {
      return;
    }

    if (this.Spec.MediaKind === 'image') {
      const variants = GetActiveImageVariants(this.Spec);
      const selected = variants.find((v) => v.IsSelected) ?? variants[0];
      if (selected?.FileID) {
        const res = await MintMediaAccessUrl(this.ProviderToUse, selected.FileID);
        if (!this.destroyed && res?.Success && res.Url) {
          this.PrimaryImageUrl = res.Url;
        }
      }
      return;
    }

    if (this.Spec.MediaKind === 'video' && !this.PrimaryVideoFileID && this.PosterFileID) {
      const res = await MintMediaAccessUrl(this.ProviderToUse, this.PosterFileID);
      if (!this.destroyed && res?.Success && res.Url) {
        this.PosterImageUrl = res.Url;
      }
    }
  }
}
