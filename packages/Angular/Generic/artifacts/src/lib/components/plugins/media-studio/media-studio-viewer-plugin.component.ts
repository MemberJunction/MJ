import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  Output,
  Type,
  inject,
} from '@angular/core';
import { DataSnapshot } from '@memberjunction/core';
import type { MJArtifactVersionEntity } from '@memberjunction/core-entities';
import { IsMediaArtifactTypeName } from '@memberjunction/artifacts-core';
import { RegisterClass } from '@memberjunction/global';
import { IArtifactPreviewComponent } from '../../../interfaces/artifact-viewer-plugin.interface';
import {
  ArtifactNavigationAnchor,
  ArtifactSelectionAnchor,
  ArtifactViewerTab,
  ArtifactViewerViewMode,
  BaseArtifactViewerPluginComponent,
  NavigationRequest,
} from '../../base-artifact-viewer.component';
import { MediaProductionArtifactPreviewComponent } from '../../previews/media-production-artifact-preview.component';
import {
  BuildBriefMarkdown,
  BuildDataMarkdown,
  BuildStyleMarkdown,
} from '../video-production/video-production-markdown';
import { VideoProductionReviewTabComponent } from '../video-production/video-production-review-tab.component';
import { VideoProductionStoryboardTabComponent } from '../video-production/video-production-storyboard-tab.component';
import {
  GetMediaKindLabel,
  ParseMediaStudioSpec,
  type MediaStudioGenerationRequestEvent,
  type MediaStudioOpenInStudioEvent,
  type MediaStudioPublishResult,
} from './media-studio.types';

/**
 * Unified artifact viewer plugin for the `Media` artifact family (`Media`, `Image Production`,
 * `Video Production`, and `Audio Production`).
 *
 * Wraps the reusable L2 `<mj-media-studio>` workspace so Library, Chat, Slideovers, Docs/Slides
 * embeds, and the Video Studio Explorer app share one interactive implementation with inline edit
 * support (`SupportsInlineEdit = true`).
 */
@Component({
  standalone: false,
  selector: 'mj-media-studio-viewer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-media-studio
      [Provider]="Provider"
      [ArtifactVersion]="artifactVersion"
      [ArtifactTypeName]="ArtifactTypeName"
      [Readonly]="readonly"
      [BrandKitName]="BrandKitName"
      [ViewMode]="SyncViewMode || 'edit'"
      [NavigationAnchor]="NavigationAnchor"
      [ShowOpenInStudioButton]="ShowOpenInStudioButton"
      [CanRunGeneration]="CanRunGeneration !== null ? CanRunGeneration : GenerationRequested.observed"
      (ContentCommitted)="ContentCommitted.emit($event)"
      (SelectionChanged)="OnStudioSelectionChanged($event)"
      (OpenInVideoStudio)="OnOpenInVideoStudio($event)"
      (Published)="Published.emit($event)"
      (GenerationRequested)="GenerationRequested.emit($event)"
      (OpenEntityRecord)="OpenEntityRecord?.emit($event)"
    ></mj-media-studio>
  `,
  styles: [
    `
      :host {
        display: block;
        width: 100%;
        height: 100%;
      }
    `,
  ],
})
@RegisterClass(BaseArtifactViewerPluginComponent, 'MediaStudioViewerPlugin')
export class MediaStudioViewerComponent extends BaseArtifactViewerPluginComponent {
  private readonly cdr = inject(ChangeDetectorRef);

  public static readonly PreviewComponentType: Type<IArtifactPreviewComponent> =
    MediaProductionArtifactPreviewComponent;

  public static CanHandlePreview(artifactTypeName: string, _contentType?: string): boolean {
    return IsMediaArtifactTypeName(artifactTypeName);
  }

  @Input() ArtifactTypeName: string | null = null;
  @Input() BrandKitName: string | null = null;
  @Input() ShowOpenInStudioButton = true;
  @Input() CanRunGeneration: boolean | null = null;

  @Output() Published = new EventEmitter<MediaStudioPublishResult>();
  @Output() GenerationRequested = new EventEmitter<MediaStudioGenerationRequestEvent>();

  public override navigationRequest = new EventEmitter<NavigationRequest>();

  protected override onArtifactVersionChanged(
    _previous: MJArtifactVersionEntity | undefined,
    _current: MJArtifactVersionEntity,
    _isFirstChange: boolean,
  ): void {
    this.cdr.markForCheck();
  }

  protected override onViewerViewModeChanged(_mode: ArtifactViewerViewMode): void {
    this.cdr.markForCheck();
  }

  protected override onNavigationAnchorChanged(_anchor: ArtifactNavigationAnchor): void {
    this.cdr.markForCheck();
  }

  public override get SupportsInlineEdit(): boolean {
    return true;
  }

  public override get hasDisplayContent(): boolean {
    return true;
  }

  public OnStudioSelectionChanged(anchor: ArtifactSelectionAnchor): void {
    this.SelectionChanged.emit(anchor);
  }

  public OnOpenInVideoStudio(event: MediaStudioOpenInStudioEvent): void {
    const queryParams: Record<string, string> = { production: event.ArtifactID };
    if (event.OpenCopilot) {
      queryParams['produce'] = '1';
    }
    this.navigationRequest.emit({
      appName: 'Video Studio',
      navItemName: 'Productions',
      queryParams,
    });
  }

  public override GetAdditionalTabs(): ArtifactViewerTab[] {
    const parsed = ParseMediaStudioSpec(this.artifactVersion?.Content, {
      ArtifactID: this.artifactVersion?.ArtifactID ?? undefined,
      Title: this.artifactVersion?.Name ?? undefined,
    });
    if (!parsed) {
      return [];
    }

    if (parsed.LegacyVideoSpec) {
      const legacySpec = parsed.LegacyVideoSpec;
      return [
        {
          label: 'Brief',
          icon: 'fa-solid fa-file-lines',
          contentType: 'markdown',
          content: () => BuildBriefMarkdown(legacySpec),
        },
        {
          label: 'Storyboard',
          icon: 'fa-solid fa-film',
          contentType: 'component',
          component: VideoProductionStoryboardTabComponent,
          componentInputs: () => ({
            Spec: legacySpec,
            Provider: this.ProviderToUse,
          }),
        },
        {
          label: 'Style',
          icon: 'fa-solid fa-palette',
          contentType: 'markdown',
          content: () => BuildStyleMarkdown(legacySpec),
        },
        {
          label: 'Data',
          icon: 'fa-solid fa-database',
          contentType: 'markdown',
          content: () => BuildDataMarkdown(legacySpec),
        },
        {
          label: 'Review',
          icon: 'fa-solid fa-clipboard-check',
          contentType: 'component',
          component: VideoProductionReviewTabComponent,
          componentInputs: () => ({
            Spec: legacySpec,
            Provider: this.ProviderToUse,
          }),
        },
      ];
    }

    const spec = parsed.Spec;
    if (spec.MediaKind === 'image') {
      return [
        {
          label: 'Creative Brief',
          icon: 'fa-solid fa-file-lines',
          contentType: 'markdown',
          content: () =>
            [
              `## Creative Brief`,
              '',
              `- **Objective:** ${spec.Image.CreativeBrief.Objective}`,
              `- **Audience:** ${spec.Image.CreativeBrief.Audience}`,
              `- **Subject:** ${spec.Image.CreativeBrief.Subject}`,
              `- **Style Preset:** ${spec.Image.CreativeBrief.StylePreset}`,
              `- **Aspect Ratio:** ${spec.Image.CreativeBrief.AspectRatio}`,
              `- **Output Format:** ${spec.Image.CreativeBrief.OutputFormat.toUpperCase()}`,
            ].join('\n'),
        },
      ];
    }

    if (spec.MediaKind === 'audio') {
      return [
        {
          label: 'Audio Brief',
          icon: 'fa-solid fa-microphone-lines',
          contentType: 'markdown',
          content: () =>
            [
              `## Audio Briefing`,
              '',
              `- **Objective:** ${spec.Audio.Brief.Objective}`,
              `- **Audience:** ${spec.Audio.Brief.Audience}`,
              `- **Style:** ${spec.Audio.Brief.FormatStyle ?? 'briefing'}`,
              `- **Target Loudness:** ${spec.Audio.TargetLoudnessLufs} LUFS`,
              `- **Max Duration:** ${spec.Audio.MaxDurationSeconds}s`,
            ].join('\n'),
        },
      ];
    }

    return [];
  }

  public override GetCurrentStateSnapshot(): DataSnapshot | null {
    const parsed = ParseMediaStudioSpec(this.artifactVersion?.Content, {
      ArtifactID: this.artifactVersion?.ArtifactID ?? undefined,
      Title: this.artifactVersion?.Name ?? undefined,
    });
    if (!parsed) {
      return null;
    }
    const spec = parsed.Spec;
    const snap = new DataSnapshot();
    snap.title = this.getDisplayTitle() || spec.Title || GetMediaKindLabel(spec.MediaKind);
    snap.interpretation = `Viewing ${GetMediaKindLabel(spec.MediaKind)} "${snap.title}".`;
    snap.custom = {
      mediaKind: spec.MediaKind,
      projectId: spec.ProjectID,
      brandKitId: spec.BrandKitID ?? null,
    };
    return snap;
  }
}
