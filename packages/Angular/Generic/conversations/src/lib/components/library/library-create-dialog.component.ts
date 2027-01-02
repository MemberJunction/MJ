import {
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  Output,
  inject,
} from '@angular/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { RunView, UserInfo } from '@memberjunction/core';
import {
  ArtifactMetadataEngine,
  ArtifactSynthesisTargetKind,
  BrandKitEngine,
  MJArtifactTypeEntity,
  MJArtifactVersionEntity,
  MJBrandKitEntity,
  MJVideoArchetypeEntity,
  UserInfoEngine,
  VideoStudioEngine,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { GraphQLFileStorageClient } from '@memberjunction/graphql-dataprovider';
import type { MediaTTSSettings } from '@memberjunction/artifacts-core';
import type { StarterMediaBriefOptions } from '@memberjunction/ng-artifacts';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import {
  CreatedLibraryArtifactResult,
  LibraryCreationService,
  LibraryDriveExportFormat,
  LibraryStarterKind,
  RemoteDriveFileExistsError,
  SynthesizeArtifactFromSourcesResult,
} from '../../services/library-creation.service';
import {
  LibraryCollectionNode,
  LibraryDriveSummary,
  LibraryItemSummary,
} from './library.models';

export type LibraryCreateDialogTab = 'blank' | 'media' | 'upload' | 'synthesize' | 'custom';

const SETTING_LAST_SYNTHESIS_TARGET = 'Library/LastSynthesisTargetKind';

interface SynthesisTargetOption {
  Kind: ArtifactSynthesisTargetKind;
  Label: string;
  Icon: string;
}

const SYNTHESIS_TARGET_OPTIONS: ReadonlyArray<SynthesisTargetOption> = [
  { Kind: 'presentation', Label: 'Presentation', Icon: 'fa-solid fa-person-chalkboard' },
  { Kind: 'document', Label: 'Markdown Document', Icon: 'fa-solid fa-file-lines' },
  { Kind: 'spreadsheet', Label: 'Excel Spreadsheet', Icon: 'fa-solid fa-table-cells' },
];

const SYNTHESIS_GOAL_PRESETS: ReadonlyArray<{ Label: string; Goal: string }> = [
  {
    Label: 'Executive Briefing',
    Goal: 'Synthesize key insights, top risks, metrics, and actionable next steps for leadership.',
  },
  {
    Label: 'Combined Memo',
    Goal: 'Merge narratives and supporting quantitative evidence into a cohesive written brief.',
  },
  {
    Label: 'KPI Rollup',
    Goal: 'Consolidate recurring KPIs, figures, and highlights into a structured summary matrix.',
  },
];

interface StarterTileOption {
  Kind: LibraryStarterKind;
  Title: string;
  Subtitle: string;
  Icon: string;
  AccentClass: string;
  DefaultName: string;
}

const STARTER_TILES: ReadonlyArray<StarterTileOption> = [
  {
    Kind: 'document',
    Title: 'MJ Document',
    Subtitle: 'Rich Markdown, Suggesting mode & live MJ Entity Views',
    Icon: 'fa-solid fa-file-lines',
    AccentClass: 'accent-doc',
    DefaultName: 'Untitled Document',
  },
  {
    Kind: 'spreadsheet',
    Title: 'MJ Spreadsheet',
    Subtitle: 'Formulas, =MJ.QUERY() live tables & range charts',
    Icon: 'fa-solid fa-table-cells',
    AccentClass: 'accent-sheet',
    DefaultName: 'Untitled Spreadsheet',
  },
  {
    Kind: 'presentation',
    Title: 'MJ Presentation',
    Subtitle: '16:9 structured slides, speaker notes & live data',
    Icon: 'fa-solid fa-person-chalkboard',
    AccentClass: 'accent-slide',
    DefaultName: 'Untitled Presentation',
  },
  {
    Kind: 'diagram',
    Title: 'MJ Diagram',
    Subtitle: 'Multi-page stencils, connectors, Brand Kits & live data cards',
    Icon: 'fa-solid fa-shapes',
    AccentClass: 'accent-diagram',
    DefaultName: 'Untitled Diagram',
  },
];

const MEDIA_STARTER_TILES: ReadonlyArray<StarterTileOption> = [
  {
    Kind: 'video_production',
    Title: 'Video Production',
    Subtitle: 'Slotted beats, captions & governed cuts',
    Icon: 'fa-solid fa-clapperboard',
    AccentClass: 'accent-media',
    DefaultName: 'Untitled Video Production',
  },
  {
    Kind: 'audio_production',
    Title: 'Audio Production',
    Subtitle: 'Briefings, waveform & WebVTT transcript',
    Icon: 'fa-solid fa-microphone-lines',
    AccentClass: 'accent-diagram',
    DefaultName: 'Untitled Audio Production',
  },
  {
    Kind: 'image_production',
    Title: 'Image Production',
    Subtitle: 'Frontier variants, Brand Kits & region pins',
    Icon: 'fa-solid fa-wand-magic-sparkles',
    AccentClass: 'accent-slide',
    DefaultName: 'Untitled Image Production',
  },
];

function isMediaStarterKind(kind: LibraryStarterKind): boolean {
  return (
    kind === 'video_production' ||
    kind === 'audio_production' ||
    kind === 'image_production'
  );
}

@Component({
  standalone: false,
  selector: 'mj-library-create-dialog',
  template: `
    @if (IsOpen) {
      <mj-dialog
        [Title]="DialogTitle"
        [Visible]="true"
        Width="min(94vw, 680px)"
        (Close)="Cancel()"
      >
        <div class="create-dialog-body" data-testid="library-create-dialog">
          <!-- Mode Tabs -->
          <div class="create-mode-tabs" role="tablist" aria-label="Creation mode">
            <button
              type="button"
              role="tab"
              class="create-mode-tab"
              [class.active]="ActiveTab === 'blank'"
              [attr.aria-selected]="ActiveTab === 'blank'"
              (click)="SwitchTab('blank')"
              data-testid="library-create-tab-blank"
            >
              <i class="fa-solid fa-file-circle-plus"></i>
              <span>Blank</span>
            </button>
            <button
              type="button"
              role="tab"
              class="create-mode-tab"
              [class.active]="ActiveTab === 'media'"
              [attr.aria-selected]="ActiveTab === 'media'"
              (click)="SwitchTab('media')"
              data-testid="library-create-tab-media"
            >
              <i class="fa-solid fa-photo-film"></i>
              <span>Media</span>
            </button>
            <button
              type="button"
              role="tab"
              class="create-mode-tab"
              [class.active]="ActiveTab === 'upload'"
              [attr.aria-selected]="ActiveTab === 'upload'"
              (click)="SwitchTab('upload')"
              data-testid="library-create-tab-upload"
            >
              <i class="fa-solid fa-cloud-arrow-up"></i>
              <span>Upload</span>
            </button>
            <button
              type="button"
              role="tab"
              class="create-mode-tab"
              [class.active]="ActiveTab === 'synthesize'"
              [attr.aria-selected]="ActiveTab === 'synthesize'"
              (click)="SwitchTab('synthesize')"
              data-testid="library-create-tab-synthesize"
            >
              <i class="fa-solid fa-wand-magic-sparkles"></i>
              <span>Synthesize</span>
            </button>
            <button
              type="button"
              role="tab"
              class="create-mode-tab"
              [class.active]="ActiveTab === 'custom'"
              [attr.aria-selected]="ActiveTab === 'custom'"
              (click)="SwitchTab('custom')"
              data-testid="library-create-tab-custom"
            >
              <i class="fa-solid fa-code"></i>
              <span>Custom</span>
            </button>
          </div>

          @if (ActiveTab === 'blank' || ActiveTab === 'media') {
            @if (ActiveTab === 'blank') {
              <div class="starter-grid" data-testid="library-create-blank-grid">
                @for (tile of StarterTiles; track tile.Kind) {
                  <button
                    type="button"
                    class="starter-option"
                    [class.selected]="SelectedKind === tile.Kind"
                    (click)="SelectStarterKind(tile)"
                    [attr.data-testid]="'dialog-starter-' + tile.Kind"
                  >
                    <div class="starter-icon" [class]="tile.AccentClass">
                      <i [class]="tile.Icon"></i>
                    </div>
                    <div class="starter-copy">
                      <div class="starter-title">{{ tile.Title }}</div>
                      <div class="starter-sub">{{ tile.Subtitle }}</div>
                    </div>
                  </button>
                }
              </div>
            } @else {
              <div class="media-picker-block" data-testid="library-create-media-picker">
                <div class="field-label">Choose Media Format</div>
                <div class="media-starter-grid" role="radiogroup" aria-label="Media production format">
                  @for (tile of MediaStarterTiles; track tile.Kind) {
                    <button
                      type="button"
                      role="radio"
                      class="media-starter-option"
                      [class.selected]="SelectedKind === tile.Kind"
                      [attr.aria-checked]="SelectedKind === tile.Kind"
                      (click)="SelectStarterKind(tile)"
                      [attr.data-testid]="'dialog-starter-' + tile.Kind"
                    >
                      <div class="media-starter-top">
                        <div class="starter-icon" [class]="tile.AccentClass">
                          <i [class]="tile.Icon"></i>
                        </div>
                        @if (SelectedKind === tile.Kind) {
                          <i class="fa-solid fa-circle-check media-starter-check" aria-hidden="true"></i>
                        }
                      </div>
                      <div class="starter-title">{{ tile.Title }}</div>
                      <div class="starter-sub">{{ tile.Subtitle }}</div>
                    </button>
                  }
                </div>
              </div>
            }

            <div class="field-group">
              <label class="field-label" for="lib-create-title">Title</label>
              <input
                id="lib-create-title"
                type="text"
                class="field-input"
                [(ngModel)]="Title"
                placeholder="Enter a title..."
                (keydown.enter)="Submit()"
                data-testid="library-create-title-input"
              />
            </div>

            <div class="field-group">
              <label class="field-label" for="lib-create-desc">Description (optional)</label>
              <input
                id="lib-create-desc"
                type="text"
                class="field-input"
                [(ngModel)]="Description"
                placeholder="Short summary for collaborators..."
              />
            </div>

            @if (ActiveTab === 'media' && IsMediaStarterSelected) {
              <div class="media-brief-section" data-testid="library-create-media-brief-section">
                <div class="media-brief-header">
                  <i class="fa-solid fa-clapperboard" aria-hidden="true"></i>
                  <span>Creative Brief &amp; Production Defaults</span>
                </div>

                <div class="field-group">
                  <label class="field-label" for="lib-create-media-prompt">
                    What do you want to make? (Creative Brief / Prompt)
                  </label>
                  <textarea
                    id="lib-create-media-prompt"
                    class="field-textarea field-textarea-prose"
                    rows="3"
                    [(ngModel)]="MediaPrompt"
                    [placeholder]="MediaPromptPlaceholder"
                    data-testid="library-create-media-prompt-input"
                  ></textarea>
                </div>

                <div class="field-row">
                  <div class="field-group flex-1">
                    <label class="field-label" for="lib-create-media-audience">Target Audience</label>
                    <input
                      id="lib-create-media-audience"
                      type="text"
                      class="field-input"
                      [(ngModel)]="MediaAudience"
                      placeholder="e.g., Executive Leadership, Customers..."
                      data-testid="library-create-media-audience-input"
                    />
                  </div>

                  <div class="field-group flex-1">
                    <label class="field-label" for="lib-create-media-brand-kit">Brand Kit</label>
                    <select
                      id="lib-create-media-brand-kit"
                      class="field-select"
                      [(ngModel)]="MediaBrandKitId"
                      data-testid="library-create-media-brand-kit-select"
                    >
                      <option value="">Default / Choose later</option>
                      @for (kit of AvailableBrandKits; track kit.ID) {
                        <option [value]="kit.ID">{{ kit.Name }}</option>
                      }
                    </select>
                  </div>
                </div>

                @if (SelectedKind === 'video_production') {
                  <div class="field-row">
                    <div class="field-group flex-1">
                      <label class="field-label" for="lib-create-video-format">Aspect Ratio</label>
                      <select
                        id="lib-create-video-format"
                        class="field-select"
                        [(ngModel)]="MediaVideoFormat"
                        data-testid="library-create-video-format-select"
                      >
                        <option value="16:9">16:9 Landscape</option>
                        <option value="9:16">9:16 Vertical</option>
                        <option value="1:1">1:1 Square</option>
                      </select>
                    </div>

                    <div class="field-group flex-1">
                      <label class="field-label" for="lib-create-video-duration">Duration (seconds)</label>
                      <input
                        id="lib-create-video-duration"
                        type="number"
                        class="field-input"
                        min="5"
                        max="300"
                        [(ngModel)]="MediaVideoDurationSeconds"
                        data-testid="library-create-video-duration-input"
                      />
                    </div>

                    @if (AvailableVideoArchetypes.length > 0) {
                      <div class="field-group flex-1">
                        <label class="field-label" for="lib-create-video-archetype">Archetype (optional)</label>
                        <select
                          id="lib-create-video-archetype"
                          class="field-select"
                          [(ngModel)]="MediaVideoArchetypeId"
                          data-testid="library-create-video-archetype-select"
                        >
                          <option value="">Auto / Choose in Media Studio</option>
                          @for (arch of AvailableVideoArchetypes; track arch.ID) {
                            <option [value]="arch.ID">{{ arch.Name }}</option>
                          }
                        </select>
                      </div>
                    }
                  </div>
                } @else if (SelectedKind === 'audio_production') {
                  <div class="field-row">
                    <div class="field-group flex-1">
                      <label class="field-label" for="lib-create-audio-style">Format Style</label>
                      <select
                        id="lib-create-audio-style"
                        class="field-select"
                        [(ngModel)]="MediaAudioFormatStyle"
                        data-testid="library-create-audio-style-select"
                      >
                        <option value="briefing">Executive Briefing</option>
                        <option value="executive-summary">Executive Summary</option>
                        <option value="podcast">Podcast</option>
                        <option value="narration">Narration</option>
                        <option value="custom">Custom</option>
                      </select>
                    </div>
                    <div class="field-group flex-1">
                      <label class="field-label" for="lib-create-audio-format">Output Format</label>
                      <select
                        id="lib-create-audio-format"
                        class="field-select"
                        [(ngModel)]="MediaAudioOutputFormat"
                        data-testid="library-create-audio-format-select"
                      >
                        <option value="mp3">MP3</option>
                        <option value="wav">WAV</option>
                      </select>
                    </div>
                  </div>
                } @else if (SelectedKind === 'image_production') {
                  <div class="field-row">
                    <div class="field-group flex-1">
                      <label class="field-label" for="lib-create-image-style">Style Preset</label>
                      <select
                        id="lib-create-image-style"
                        class="field-select"
                        [(ngModel)]="MediaImageStylePreset"
                        data-testid="library-create-image-style-select"
                      >
                        <option value="editorial">Editorial</option>
                        <option value="photorealistic">Photorealistic</option>
                        <option value="illustration">Illustration</option>
                        <option value="isometric">Isometric</option>
                        <option value="product-hero">Product Hero</option>
                        <option value="diagram-visual">Diagram Visual</option>
                        <option value="custom">Custom</option>
                      </select>
                    </div>
                    <div class="field-group flex-1">
                      <label class="field-label" for="lib-create-image-ratio">Aspect Ratio</label>
                      <select
                        id="lib-create-image-ratio"
                        class="field-select"
                        [(ngModel)]="MediaImageAspectRatio"
                        data-testid="library-create-image-ratio-select"
                      >
                        <option value="16:9">16:9</option>
                        <option value="1:1">1:1</option>
                        <option value="4:5">4:5</option>
                        <option value="9:16">9:16</option>
                        <option value="3:2">3:2</option>
                        <option value="21:9">21:9</option>
                      </select>
                    </div>
                    <div class="field-group flex-1">
                      <label class="field-label" for="lib-create-image-format">Format</label>
                      <select
                        id="lib-create-image-format"
                        class="field-select"
                        [(ngModel)]="MediaImageOutputFormat"
                        data-testid="library-create-image-format-select"
                      >
                        <option value="png">PNG</option>
                        <option value="webp">WebP</option>
                        <option value="svg">SVG</option>
                      </select>
                    </div>
                  </div>
                }
                @if (SelectedKind === 'video_production' || SelectedKind === 'audio_production') {
                  <div class="media-tts-create-section" data-testid="library-create-tts-section">
                    <div class="media-tts-create-header">
                      <i class="fa-solid fa-microphone-lines" aria-hidden="true"></i>
                      <span>Voice &amp; TTS Model (Optional)</span>
                    </div>
                    <mj-media-tts-settings
                      [Provider]="ProviderToUse"
                      [Value]="MediaNarrationSettings"
                      [Compact]="true"
                      [HideTitle]="true"
                      (ValueChange)="MediaNarrationSettings = $event"
                    ></mj-media-tts-settings>
                  </div>
                }
              </div>
            }
          }

          @if (ActiveTab === 'upload') {
            <label
              class="drop-zone"
              [class.drag-over]="IsDragOver"
              (dragover)="OnDragOver($event)"
              (dragleave)="IsDragOver = false"
              (drop)="OnDrop($event)"
            >
              <input
                type="file"
                class="sr-only-file"
                (change)="OnFileSelected($event)"
                data-testid="library-upload-file-input"
              />
              <i class="fa-solid fa-file-arrow-up drop-icon"></i>
              @if (SelectedFile) {
                <div class="drop-primary">{{ SelectedFile.name }}</div>
                <div class="drop-secondary">
                  {{ FormatSize(SelectedFile.size) }} · Click or drop another file to replace
                </div>
              } @else {
                <div class="drop-primary">Drop a file here or click to browse</div>
                <div class="drop-secondary">
                  Supports .docx, .xlsx, .csv, .md, .vsdx, .drawio, .lucid, .mmd, .svg, .pdf, images, audio/video, SQL, and JSON
                </div>
              }
            </label>

            @if (SelectedFile && IsSelectedFileConvertible) {
              <div class="convert-choice-card">
                <label class="convert-radio">
                  <input
                    type="radio"
                    name="convertMode"
                    [value]="true"
                    [(ngModel)]="ConvertToEditable"
                  />
                  <div>
                    <div class="convert-radio-title">
                      Convert to collaborative MJ Document / Spreadsheet (Recommended)
                    </div>
                    <div class="convert-radio-desc">
                      Opens in live Yjs Studio with Suggesting mode, formulas, and visual version diffs.
                    </div>
                  </div>
                </label>
                <label class="convert-radio">
                  <input
                    type="radio"
                    name="convertMode"
                    [value]="false"
                    [(ngModel)]="ConvertToEditable"
                  />
                  <div>
                    <div class="convert-radio-title">Store original binary file in Library</div>
                    <div class="convert-radio-desc">
                      Preserves exact original bytes in MJ Storage as a read-only file artifact.
                    </div>
                  </div>
                </label>
              </div>
            }

            <div class="field-group">
              <label class="field-label" for="lib-upload-title">Display Title</label>
              <input
                id="lib-upload-title"
                type="text"
                class="field-input"
                [(ngModel)]="Title"
                placeholder="Defaults to filename..."
              />
            </div>
          }

          @if (ActiveTab === 'synthesize') {
            <div class="synth-panel" data-testid="library-synthesize-panel">
              <div class="field-group">
                <label class="field-label">Target Output Format</label>
                <div class="synth-target-row">
                  @for (opt of SynthesisTargetOptions; track opt.Kind) {
                    <button
                      type="button"
                      class="synth-target-pill"
                      [class.active]="SynthesisTargetKind === opt.Kind"
                      (click)="SelectSynthesisTarget(opt.Kind)"
                      [attr.data-testid]="'synth-target-' + opt.Kind"
                    >
                      <i [class]="opt.Icon"></i>
                      <span>{{ opt.Label }}</span>
                    </button>
                  }
                </div>
              </div>

              <div class="field-group">
                <div class="synth-sources-header">
                  <label class="field-label">
                    Source Artifacts ({{ SelectedSourceIds.size }} selected)
                  </label>
                  <div class="synth-source-actions">
                    <button
                      type="button"
                      class="synth-mini-link"
                      (click)="SelectAllVisibleSources()"
                    >
                      Select all
                    </button>
                    <button
                      type="button"
                      class="synth-mini-link"
                      (click)="ClearSelectedSources()"
                    >
                      Clear
                    </button>
                  </div>
                </div>
                <input
                  type="text"
                  class="field-input"
                  [(ngModel)]="SourceSearchQuery"
                  placeholder="Filter Library items to combine..."
                  data-testid="library-synth-source-search"
                />
                <div class="synth-source-list" data-testid="library-synthesize-sources">
                  @if (FilteredSynthesisSources.length === 0) {
                    <div class="synth-empty">No matching artifacts in Library.</div>
                  } @else {
                    @for (item of FilteredSynthesisSources; track item.Id) {
                      <label class="synth-source-item" [class.checked]="IsSourceSelected(item.Id)">
                        <input
                          type="checkbox"
                          [checked]="IsSourceSelected(item.Id)"
                          (change)="ToggleSourceSelection(item.Id)"
                          [attr.data-testid]="'synth-source-' + item.Id"
                        />
                        <i [class]="item.Icon + ' synth-source-icon'"></i>
                        <span class="synth-source-name">{{ item.Name }}</span>
                        <span class="synth-source-meta">{{ item.TypeName }} · v{{ item.LatestVersionNumber }}</span>
                      </label>
                    }
                  }
                </div>
              </div>

              <div class="field-group">
                <label class="field-label" for="lib-synth-title">Synthesized Artifact Title</label>
                <input
                  id="lib-synth-title"
                  type="text"
                  class="field-input"
                  [(ngModel)]="Title"
                  placeholder="e.g., Q2 Executive Strategy Deck"
                  data-testid="library-synthesize-title-input"
                />
              </div>

              <div class="field-group">
                <div class="synth-sources-header">
                  <label class="field-label" for="lib-synth-goal">Synthesis Goal / Prompt</label>
                  <div class="synth-presets">
                    @for (preset of SynthesisGoalPresets; track preset.Label) {
                      <button
                        type="button"
                        class="synth-preset-chip"
                        (click)="SynthesisGoal = preset.Goal"
                      >
                        {{ preset.Label }}
                      </button>
                    }
                  </div>
                </div>
                <textarea
                  id="lib-synth-goal"
                  class="field-textarea"
                  rows="3"
                  [(ngModel)]="SynthesisGoal"
                  placeholder="Describe how the selected sources should be combined..."
                  data-testid="library-synthesize-goal-input"
                ></textarea>
              </div>

              <label class="synth-checkbox-row">
                <input
                  type="checkbox"
                  [(ngModel)]="LinkChartsAndRanges"
                  data-testid="library-synthesize-link-charts"
                />
                <span>Link live charts &amp; named ranges from selected Spreadsheets</span>
              </label>
            </div>
          }

          @if (ActiveTab === 'custom') {
            <div class="field-row">
              <div class="field-group flex-1">
                <label class="field-label" for="lib-custom-title">Title</label>
                <input
                  id="lib-custom-title"
                  type="text"
                  class="field-input"
                  [(ngModel)]="Title"
                  placeholder="Artifact name"
                />
              </div>
              <div class="field-group flex-1">
                <label class="field-label" for="lib-custom-type">Artifact Type</label>
                <select
                  id="lib-custom-type"
                  class="field-select"
                  [(ngModel)]="SelectedCustomTypeId"
                >
                  @for (t of ArtifactTypes; track t.ID) {
                    <option [value]="t.ID">{{ t.Name }}</option>
                  }
                </select>
              </div>
            </div>
            <div class="field-group">
              <label class="field-label" for="lib-custom-content">Initial Content</label>
              <textarea
                id="lib-custom-content"
                class="field-textarea"
                rows="6"
                [(ngModel)]="CustomContent"
                placeholder="Paste JSON, HTML, SVG, Markdown, or code..."
              ></textarea>
            </div>
          }

          <!-- Shared Optional Collection Target -->
          <div class="field-group">
            <label class="field-label" for="lib-target-collection">Save into Collection (optional)</label>
            <select
              id="lib-target-collection"
              class="field-select"
              [(ngModel)]="TargetCollectionId"
            >
              <option value="">None (Personal Library Root)</option>
              @for (col of EditableCollections; track col.Id) {
                <option [value]="col.Id">{{ col.Label }}</option>
              }
            </select>
          </div>

          @if (IsSubmitting && ActiveTab === 'upload') {
            <div class="import-progress-banner" role="status" aria-live="polite">
              <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
              <span>Importing and preparing "{{ Title.trim() || SelectedFile?.name || 'document' }}"…</span>
            </div>
          }

          @if (ErrorMessage) {
            <mj-alert Variant="error">{{ ErrorMessage }}</mj-alert>
          }
        </div>

        <mj-dialog-actions>
          <button
            type="button"
            mjButton
            variant="primary"
            [disabled]="!CanSubmit || IsSubmitting"
            (click)="Submit()"
            data-testid="library-create-submit-btn"
          >
            @if (IsSubmitting) {
              <i class="fa-solid fa-spinner fa-spin"></i>
              {{
                ActiveTab === 'synthesize' && SynthesisProgressMessage
                  ? SynthesisProgressMessage
                  : ActiveTab === 'upload'
                    ? 'Importing…'
                    : 'Creating…'
              }}
            } @else {
              <i class="fa-solid fa-plus"></i>
              {{ SubmitButtonLabel }}
            }
          </button>
          @if (ActiveTab === 'media' && IsMediaStarterSelected) {
            <button
              type="button"
              mjButton
              variant="secondary"
              [disabled]="!CanSubmit || IsSubmitting"
              (click)="Submit(true)"
              data-testid="library-create-open-video-studio-btn"
            >
              <i class="fa-solid fa-wand-magic-sparkles"></i>
              Create &amp; Produce in Media Studio
            </button>
          }
          <button type="button" mjButton [disabled]="IsSubmitting" (click)="Cancel()">
            Cancel
          </button>
        </mj-dialog-actions>
      </mj-dialog>
    }
  `,
  styles: [
    `
      .create-dialog-body {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-4);
        padding: var(--mj-space-2) 4px var(--mj-space-2) 0;
        max-height: 70vh;
        overflow-y: auto;
      }

      .media-brief-section {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-3);
        padding: var(--mj-space-3);
        border-radius: var(--mj-radius-md);
        border: 1px solid color-mix(in srgb, var(--mj-brand-primary) 26%, var(--mj-border-default));
        background: color-mix(in srgb, var(--mj-brand-primary) 4%, var(--mj-bg-surface-card));
      }

      .media-brief-header {
        display: flex;
        align-items: center;
        gap: var(--mj-space-2);
        font-size: var(--mj-text-sm);
        font-weight: 600;
        color: var(--mj-brand-primary);
      }

      .media-tts-create-section {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-2);
        padding-top: var(--mj-space-2);
        border-top: 1px solid var(--mj-border-subtle);
      }

      .media-tts-create-header {
        display: flex;
        align-items: center;
        gap: var(--mj-space-2);
        font-size: var(--mj-text-xs);
        font-weight: 600;
        color: var(--mj-text-secondary);
      }

      .field-textarea-prose {
        font-family: inherit;
      }

      .import-progress-banner {
        display: flex;
        align-items: center;
        gap: var(--mj-space-2);
        padding: var(--mj-space-3);
        border-radius: var(--mj-radius-md);
        border: 1px solid color-mix(in srgb, var(--mj-brand-primary) 30%, var(--mj-border-default));
        background: color-mix(in srgb, var(--mj-brand-primary) 8%, var(--mj-bg-surface-card));
        color: var(--mj-text-primary);
        font-size: 13px;
        font-weight: 500;
      }

      .create-mode-tabs {
        display: flex;
        gap: var(--mj-space-1);
        padding: 4px;
        background: var(--mj-bg-surface-card);
        border: 1px solid var(--mj-border-default);
        border-radius: var(--mj-radius-md);
      }

      .create-mode-tab {
        flex: 1;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: var(--mj-space-1-5, 6px);
        padding: 8px 10px;
        border: none;
        border-radius: var(--mj-radius-sm);
        background: transparent;
        color: var(--mj-text-secondary);
        font-size: var(--mj-text-sm);
        font-weight: 500;
        white-space: nowrap;
        cursor: pointer;
        transition: background-color 0.15s ease, color 0.15s ease;
      }

      .create-mode-tab.active {
        background: var(--mj-bg-surface);
        color: var(--mj-brand-primary);
        font-weight: 600;
        box-shadow: var(--mj-shadow-sm);
      }

      .starter-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: var(--mj-space-3);
      }

      .media-picker-block {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-2);
      }

      .media-starter-grid {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: var(--mj-space-3);
      }

      .media-starter-option {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: var(--mj-space-2);
        padding: var(--mj-space-3);
        text-align: left;
        background: var(--mj-bg-surface);
        border: 1.5px solid var(--mj-border-default);
        border-radius: var(--mj-radius-md);
        cursor: pointer;
        transition: border-color 0.15s ease, background-color 0.15s ease, box-shadow 0.15s ease;
      }

      .media-starter-option:hover {
        border-color: var(--mj-border-strong);
        background: var(--mj-bg-surface-hover);
      }

      .media-starter-option.selected {
        border-color: var(--mj-brand-primary);
        background: color-mix(in srgb, var(--mj-brand-primary) 8%, var(--mj-bg-surface));
        box-shadow: 0 0 0 1px color-mix(in srgb, var(--mj-brand-primary) 35%, transparent);
      }

      .media-starter-top {
        width: 100%;
        display: flex;
        align-items: center;
        justify-content: space-between;
      }

      .media-starter-check {
        color: var(--mj-brand-primary);
        font-size: 15px;
      }

      .starter-option {
        display: flex;
        align-items: flex-start;
        gap: var(--mj-space-3);
        padding: var(--mj-space-3);
        text-align: left;
        background: var(--mj-bg-surface);
        border: 1.5px solid var(--mj-border-default);
        border-radius: var(--mj-radius-md);
        cursor: pointer;
        transition: border-color 0.15s ease, background-color 0.15s ease;
      }

      .starter-option:hover {
        border-color: var(--mj-border-strong);
        background: var(--mj-bg-surface-hover);
      }

      .starter-option.selected {
        border-color: var(--mj-brand-primary);
        background: color-mix(in srgb, var(--mj-brand-primary) 7%, var(--mj-bg-surface));
      }

      .starter-icon {
        width: 36px;
        height: 36px;
        border-radius: var(--mj-radius-md);
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 16px;
        flex-shrink: 0;
        color: var(--mj-brand-primary);
        background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
      }

      .starter-icon.accent-sheet {
        color: var(--mj-status-success);
        background: color-mix(in srgb, var(--mj-status-success) 14%, var(--mj-bg-surface));
      }

      .starter-icon.accent-slide {
        color: var(--mj-status-warning);
        background: color-mix(in srgb, var(--mj-status-warning) 14%, var(--mj-bg-surface));
      }

      .starter-icon.accent-diagram {
        color: var(--mj-text-violet);
        background: color-mix(in srgb, var(--mj-text-violet) 14%, var(--mj-bg-surface));
      }

      .starter-icon.accent-media {
        color: var(--mj-brand-primary);
        background: color-mix(in srgb, var(--mj-brand-primary) 14%, var(--mj-bg-surface));
      }

      .starter-title {
        font-size: var(--mj-text-sm);
        font-weight: 600;
        color: var(--mj-text-primary);
        margin-bottom: 2px;
      }

      .starter-sub {
        font-size: 12px;
        line-height: 1.35;
        color: var(--mj-text-muted);
      }

      .field-row {
        display: flex;
        gap: var(--mj-space-3);
      }

      .flex-1 {
        flex: 1;
      }

      .field-group {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }

      .field-label {
        font-size: 12px;
        font-weight: 600;
        color: var(--mj-text-secondary);
      }

      .field-input,
      .field-select,
      .field-textarea {
        width: 100%;
        box-sizing: border-box;
        padding: 8px 12px;
        border-radius: var(--mj-radius-sm);
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
        font-family: inherit;
        font-size: var(--mj-text-sm);
      }

      .field-textarea {
        font-family: 'SFMono-Regular', Consolas, Menlo, monospace;
        resize: vertical;
      }

      .drop-zone {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 6px;
        padding: var(--mj-space-6);
        border: 2px dashed var(--mj-border-strong);
        border-radius: var(--mj-radius-lg);
        background: var(--mj-bg-surface-card);
        cursor: pointer;
        text-align: center;
        transition: border-color 0.15s ease, background-color 0.15s ease;
      }

      .drop-zone:hover,
      .drop-zone.drag-over {
        border-color: var(--mj-brand-primary);
        background: color-mix(in srgb, var(--mj-brand-primary) 6%, var(--mj-bg-surface));
      }

      .sr-only-file {
        position: absolute;
        width: 1px;
        height: 1px;
        opacity: 0;
        pointer-events: none;
      }

      .drop-icon {
        font-size: 28px;
        color: var(--mj-brand-primary);
        margin-bottom: 4px;
      }

      .drop-primary {
        font-size: var(--mj-text-sm);
        font-weight: 600;
        color: var(--mj-text-primary);
      }

      .drop-secondary {
        font-size: 12px;
        color: var(--mj-text-muted);
      }

      .convert-choice-card {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-2-5);
        padding: var(--mj-space-3);
        border-radius: var(--mj-radius-md);
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface-card);
      }

      .convert-radio {
        display: flex;
        align-items: flex-start;
        gap: var(--mj-space-2-5);
        cursor: pointer;
      }

      .convert-radio input {
        margin-top: 3px;
      }

      .convert-radio-title {
        font-size: var(--mj-text-sm);
        font-weight: 600;
        color: var(--mj-text-primary);
      }

      .convert-radio-desc {
        font-size: 12px;
        color: var(--mj-text-muted);
      }

      .synth-panel {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-3);
      }

      .synth-target-row {
        display: flex;
        gap: var(--mj-space-2);
        flex-wrap: wrap;
      }

      .synth-target-pill {
        flex: 1;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: var(--mj-space-2);
        padding: 8px 10px;
        border-radius: var(--mj-radius-md);
        border: 1.5px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
        color: var(--mj-text-secondary);
        font-size: var(--mj-text-sm);
        font-weight: 500;
        cursor: pointer;
      }

      .synth-target-pill.active {
        border-color: var(--mj-brand-primary);
        color: var(--mj-brand-primary);
        font-weight: 600;
        background: color-mix(in srgb, var(--mj-brand-primary) 9%, var(--mj-bg-surface));
      }

      .synth-sources-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--mj-space-2);
        flex-wrap: wrap;
      }

      .synth-source-actions,
      .synth-presets {
        display: inline-flex;
        align-items: center;
        gap: var(--mj-space-2);
        flex-wrap: wrap;
      }

      .synth-mini-link {
        border: none;
        background: transparent;
        color: var(--mj-brand-primary);
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        padding: 2px 4px;
      }

      .synth-preset-chip {
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface-card);
        color: var(--mj-text-secondary);
        border-radius: var(--mj-radius-sm);
        font-size: 11px;
        padding: 2px 8px;
        cursor: pointer;
      }

      .synth-preset-chip:hover {
        border-color: var(--mj-brand-primary);
        color: var(--mj-brand-primary);
      }

      .synth-source-list {
        max-height: 170px;
        overflow-y: auto;
        border: 1px solid var(--mj-border-default);
        border-radius: var(--mj-radius-md);
        background: var(--mj-bg-surface);
        display: flex;
        flex-direction: column;
      }

      .synth-source-item {
        display: flex;
        align-items: center;
        gap: var(--mj-space-2-5);
        padding: 7px 10px;
        border-bottom: 1px solid var(--mj-border-subtle, var(--mj-border-default));
        cursor: pointer;
        font-size: var(--mj-text-sm);
      }

      .synth-source-item:last-child {
        border-bottom: none;
      }

      .synth-source-item.checked {
        background: color-mix(in srgb, var(--mj-brand-primary) 6%, var(--mj-bg-surface));
      }

      .synth-source-icon {
        color: var(--mj-brand-primary);
        font-size: 13px;
        flex-shrink: 0;
      }

      .synth-source-name {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: var(--mj-text-primary);
        font-weight: 500;
      }

      .synth-source-meta {
        font-size: 11px;
        color: var(--mj-text-muted);
        flex-shrink: 0;
      }

      .synth-empty {
        padding: 14px;
        text-align: center;
        color: var(--mj-text-muted);
        font-size: var(--mj-text-sm);
      }

      .synth-checkbox-row {
        display: inline-flex;
        align-items: center;
        gap: var(--mj-space-2);
        font-size: var(--mj-text-sm);
        color: var(--mj-text-secondary);
        cursor: pointer;
      }

      @media (max-width: 640px) {
        .starter-grid,
        .media-starter-grid {
          grid-template-columns: 1fr;
        }
        .create-mode-tabs {
          overflow-x: auto;
          flex-wrap: nowrap;
          scrollbar-width: none;
        }
        .create-mode-tabs::-webkit-scrollbar {
          display: none;
        }
        .create-mode-tab {
          flex: 0 0 auto;
          min-height: 36px;
          padding: 8px 12px;
        }
        .field-row {
          flex-direction: column;
        }
        .synth-target-row {
          flex-direction: column;
        }
        .synth-target-pill {
          min-height: 38px;
        }
        .synth-source-meta {
          display: none;
        }
      }
    `,
  ],
})
export class LibraryCreateDialogComponent extends BaseAngularComponent {
  private _isOpen = false;
  private _initialTab: LibraryCreateDialogTab = 'blank';
  private _initialStarterKind: LibraryStarterKind = 'document';

  @Input()
  public set IsOpen(value: boolean) {
    const next = Boolean(value);
    const wasOpen = this._isOpen;
    this._isOpen = next;
    if (next && !wasOpen) {
      this.initializeDialogOnOpen();
    }
  }
  public get IsOpen(): boolean {
    return this._isOpen;
  }

  @Input()
  public set InitialTab(value: LibraryCreateDialogTab) {
    const next: LibraryCreateDialogTab = value ?? 'blank';
    if (next !== this._initialTab) {
      this._initialTab = next;
      if (this._isOpen) {
        this.applyInitialSelection();
      }
    }
  }
  public get InitialTab(): LibraryCreateDialogTab {
    return this._initialTab;
  }

  @Input()
  public set InitialStarterKind(value: LibraryStarterKind) {
    const next: LibraryStarterKind = value ?? 'document';
    if (next !== this._initialStarterKind) {
      this._initialStarterKind = next;
      if (this._isOpen) {
        this.applyInitialSelection();
      }
    }
  }
  public get InitialStarterKind(): LibraryStarterKind {
    return this._initialStarterKind;
  }
  @Input() DefaultCollectionId: string | null = null;
  @Input() Collections: LibraryCollectionNode[] = [];
  @Input() AvailableItems: LibraryItemSummary[] = [];
  @Input() DefaultSelectedArtifactIds: string[] = [];
  @Input() EnvironmentId = '';
  @Input() CurrentUser!: UserInfo;

  @Output() Created = new EventEmitter<CreatedLibraryArtifactResult>();
  @Output() Synthesized = new EventEmitter<SynthesizeArtifactFromSourcesResult>();
  @Output() Cancelled = new EventEmitter<void>();

  public readonly StarterTiles = STARTER_TILES;
  public readonly MediaStarterTiles = MEDIA_STARTER_TILES;
  public readonly SynthesisTargetOptions = SYNTHESIS_TARGET_OPTIONS;
  public readonly SynthesisGoalPresets = SYNTHESIS_GOAL_PRESETS;
  public ActiveTab: LibraryCreateDialogTab = 'blank';
  public SelectedKind: LibraryStarterKind = 'document';
  public Title = 'Untitled Document';
  public Description = '';
  public TargetCollectionId = '';
  public SelectedFile: File | null = null;
  public ConvertToEditable = true;
  public IsDragOver = false;

  public SynthesisTargetKind: ArtifactSynthesisTargetKind = 'presentation';
  public SynthesisGoal = 'Synthesize key insights, top metrics, and next steps from these artifacts.';
  public SelectedSourceIds = new Set<string>();
  public SourceSearchQuery = '';
  public LinkChartsAndRanges = true;

  public ArtifactTypes: MJArtifactTypeEntity[] = [];
  public SelectedCustomTypeId = '';
  public CustomContent = '';

  // Media Production Brief state (Video / Audio / Image starters)
  public MediaPrompt = '';
  public MediaAudience = '';
  public MediaBrandKitId = '';
  public MediaVideoFormat: NonNullable<StarterMediaBriefOptions['VideoFormat']> = '16:9';
  public MediaVideoDurationSeconds = 30;
  public MediaVideoArchetypeId = '';
  public MediaAudioFormatStyle: NonNullable<StarterMediaBriefOptions['AudioFormatStyle']> = 'briefing';
  public MediaAudioOutputFormat: NonNullable<StarterMediaBriefOptions['AudioOutputFormat']> = 'mp3';
  public MediaImageStylePreset: NonNullable<StarterMediaBriefOptions['ImageStylePreset']> = 'editorial';
  public MediaImageAspectRatio: NonNullable<StarterMediaBriefOptions['ImageAspectRatio']> = '16:9';
  public MediaImageOutputFormat: NonNullable<StarterMediaBriefOptions['ImageOutputFormat']> = 'png';
  public MediaNarrationSettings: MediaTTSSettings | null = null;
  public AvailableBrandKits: MJBrandKitEntity[] = [];
  public AvailableVideoArchetypes: MJVideoArchetypeEntity[] = [];

  public IsSubmitting = false;
  public SynthesisProgressMessage = '';
  public ErrorMessage = '';

  private lastBlankKind: LibraryStarterKind = 'document';
  private lastMediaKind: LibraryStarterKind = 'video_production';

  private readonly creationService = inject(LibraryCreationService);
  private readonly notifications = inject(MJNotificationService);
  private readonly cdr = inject(ChangeDetectorRef);

  private findStarterTile(kind: LibraryStarterKind): StarterTileOption | undefined {
    return (
      STARTER_TILES.find((t) => t.Kind === kind) ??
      MEDIA_STARTER_TILES.find((t) => t.Kind === kind)
    );
  }

  private resolveInitialTabAndKind(): { tab: LibraryCreateDialogTab; kind: LibraryStarterKind } {
    if (this.InitialTab === 'media' || (this.InitialTab === 'blank' && isMediaStarterKind(this.InitialStarterKind))) {
      const kind = isMediaStarterKind(this.InitialStarterKind) ? this.InitialStarterKind : 'video_production';
      return { tab: 'media', kind };
    }
    if (this.InitialTab === 'blank') {
      const kind = STARTER_TILES.some((t) => t.Kind === this.InitialStarterKind)
        ? this.InitialStarterKind
        : 'document';
      return { tab: 'blank', kind };
    }
    return { tab: this.InitialTab, kind: this.InitialStarterKind };
  }

  private applyInitialSelection(): void {
    const initial = this.resolveInitialTabAndKind();
    this.ActiveTab = initial.tab;
    this.SelectedKind = initial.kind;
    if (isMediaStarterKind(initial.kind)) {
      this.lastMediaKind = initial.kind;
    } else if (STARTER_TILES.some((t) => t.Kind === initial.kind)) {
      this.lastBlankKind = initial.kind;
    }
    const starter = this.findStarterTile(this.SelectedKind) ?? STARTER_TILES[0];
    this.Title =
      this.ActiveTab === 'upload'
        ? ''
        : this.ActiveTab === 'synthesize'
          ? 'Synthesized Executive Brief'
          : starter.DefaultName;
  }

  private initializeDialogOnOpen(): void {
      this.applyInitialSelection();
      this.Description = '';
      this.MediaPrompt = '';
      this.MediaAudience = '';
      this.MediaBrandKitId = '';
      this.MediaVideoFormat = '16:9';
      this.MediaVideoDurationSeconds = 30;
      this.MediaVideoArchetypeId = '';
      this.MediaAudioFormatStyle = 'briefing';
      this.MediaAudioOutputFormat = 'mp3';
      this.MediaImageStylePreset = 'editorial';
      this.MediaImageAspectRatio = '16:9';
      this.MediaImageOutputFormat = 'png';
      this.MediaNarrationSettings = null;
      this.SelectedFile = null;
      this.ConvertToEditable = true;
      this.CustomContent = '';
      this.ErrorMessage = '';
      this.TargetCollectionId = this.DefaultCollectionId ?? '';
      this.SourceSearchQuery = '';
      this.LinkChartsAndRanges = true;
      this.SelectedSourceIds = new Set(this.DefaultSelectedArtifactIds ?? []);
      this.restoreSynthesisTargetPreference();
      void this.ensureArtifactTypesLoaded();
      void this.ensureMediaOptionsLoaded();
  }

  public get IsMediaStarterSelected(): boolean {
    return (
      this.SelectedKind === 'video_production' ||
      this.SelectedKind === 'audio_production' ||
      this.SelectedKind === 'image_production'
    );
  }

  public get MediaPromptPlaceholder(): string {
    if (this.SelectedKind === 'image_production') {
      return 'Describe the scene, subject, composition, lighting, and visual mood...';
    }
    if (this.SelectedKind === 'audio_production') {
      return 'Describe the briefing topic, tone, and key talking points to narrate...';
    }
    return 'Describe the story, key message, visuals, or metrics you want produced...';
  }

  public get DialogTitle(): string {
    if (this.ActiveTab === 'media') return 'Create Media Production';
    if (this.ActiveTab === 'upload') return 'Upload or Convert File into Library';
    if (this.ActiveTab === 'synthesize') return 'Synthesize New Artifact with AI';
    if (this.ActiveTab === 'custom') return 'Create Custom Library Item';
    return 'Create in Library';
  }

  public get SubmitButtonLabel(): string {
    if (this.ActiveTab === 'upload') {
      return this.SelectedFile && this.IsSelectedFileConvertible && this.ConvertToEditable
        ? 'Convert & Open in Studio'
        : 'Upload to Library';
    }
    if (this.ActiveTab === 'synthesize') {
      return 'Synthesize & Open in Studio';
    }
    return 'Create & Open in Studio';
  }

  public get FilteredSynthesisSources(): LibraryItemSummary[] {
    const q = this.SourceSearchQuery.trim().toLowerCase();
    if (!q) return this.AvailableItems;
    return this.AvailableItems.filter(
      (i) =>
        i.Name.toLowerCase().includes(q) ||
        i.TypeName.toLowerCase().includes(q) ||
        (i.Description ?? '').toLowerCase().includes(q),
    );
  }

  public IsSourceSelected(artifactId: string): boolean {
    return this.SelectedSourceIds.has(artifactId);
  }

  public ToggleSourceSelection(artifactId: string): void {
    if (this.SelectedSourceIds.has(artifactId)) {
      this.SelectedSourceIds.delete(artifactId);
    } else {
      this.SelectedSourceIds.add(artifactId);
    }
  }

  public SelectAllVisibleSources(): void {
    for (const item of this.FilteredSynthesisSources) {
      this.SelectedSourceIds.add(item.Id);
    }
  }

  public ClearSelectedSources(): void {
    this.SelectedSourceIds.clear();
  }

  public SelectSynthesisTarget(kind: ArtifactSynthesisTargetKind): void {
    this.SynthesisTargetKind = kind;
    try {
      UserInfoEngine.Instance.SetSettingDebounced(SETTING_LAST_SYNTHESIS_TARGET, kind);
    } catch {
      // Ignore if UserInfoEngine is uninitialized in isolated unit tests
    }
  }

  public get IsSelectedFileConvertible(): boolean {
    return !!this.SelectedFile && this.creationService.IsConvertibleFileName(this.SelectedFile.name);
  }

  public get EditableCollections(): Array<{ Id: string; Label: string }> {
    const out: Array<{ Id: string; Label: string }> = [];
    const walk = (nodes: LibraryCollectionNode[], prefix: string): void => {
      for (const n of nodes) {
        const label = prefix ? `${prefix} / ${n.Name}` : n.Name;
        if (n.CanEdit) {
          out.push({ Id: n.Id, Label: label });
        }
        if (n.Children.length > 0) {
          walk(n.Children, label);
        }
      }
    };
    walk(this.Collections, '');
    return out;
  }

  public get CanSubmit(): boolean {
    if (this.ActiveTab === 'blank' || this.ActiveTab === 'media') {
      return (this.Title ?? '').trim().length > 0;
    }
    if (this.ActiveTab === 'upload') {
      return this.SelectedFile !== null;
    }
    if (this.ActiveTab === 'synthesize') {
      return this.SelectedSourceIds.size > 0 && (this.SynthesisGoal ?? '').trim().length > 0;
    }
    return (
      (this.Title ?? '').trim().length > 0 &&
      (this.SelectedCustomTypeId ?? '').length > 0 &&
      (this.CustomContent ?? '').trim().length > 0
    );
  }

  public SwitchTab(tab: LibraryCreateDialogTab): void {
    const previousDefault = this.findStarterTile(this.SelectedKind)?.DefaultName;
    this.ActiveTab = tab;
    this.ErrorMessage = '';
    if (tab === 'media') {
      if (!isMediaStarterKind(this.SelectedKind)) {
        this.SelectedKind = this.lastMediaKind;
      }
      const starter = this.findStarterTile(this.SelectedKind) ?? MEDIA_STARTER_TILES[0];
      if (!this.Title.trim() || this.Title === previousDefault) {
        this.Title = starter.DefaultName;
      }
    } else if (tab === 'blank') {
      if (!STARTER_TILES.some((t) => t.Kind === this.SelectedKind)) {
        this.SelectedKind = this.lastBlankKind;
      }
      const starter = this.findStarterTile(this.SelectedKind) ?? STARTER_TILES[0];
      if (!this.Title.trim() || this.Title === previousDefault) {
        this.Title = starter.DefaultName;
      }
    } else if (tab === 'synthesize' && !this.Title.trim()) {
      this.Title = 'Synthesized Executive Brief';
    }
  }

  public SelectStarterKind(tile: StarterTileOption): void {
    const previousDefault = this.findStarterTile(this.SelectedKind)?.DefaultName;
    this.SelectedKind = tile.Kind;
    if (isMediaStarterKind(tile.Kind)) {
      this.lastMediaKind = tile.Kind;
    } else {
      this.lastBlankKind = tile.Kind;
    }
    if (!this.Title.trim() || this.Title === previousDefault) {
      this.Title = tile.DefaultName;
    }
  }

  public OnDragOver(event: DragEvent): void {
    event.preventDefault();
    this.IsDragOver = true;
  }

  public OnDrop(event: DragEvent): void {
    event.preventDefault();
    this.IsDragOver = false;
    const file = event.dataTransfer?.files?.[0] ?? null;
    if (file) {
      this.applySelectedFile(file);
    }
  }

  public OnFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0] ?? null;
    if (file) {
      this.applySelectedFile(file);
    }
  }

  public async Submit(openInVideoStudio = false): Promise<void> {
    if (!this.CanSubmit || this.IsSubmitting) return;
    this.IsSubmitting = true;
    this.SynthesisProgressMessage = '';
    this.ErrorMessage = '';
    this.cdr.detectChanges();

    try {
      const collectionId = this.TargetCollectionId || null;

      if (this.ActiveTab === 'synthesize') {
        const synthResult = await this.creationService.SynthesizeArtifactFromSources({
          TargetKind: this.SynthesisTargetKind,
          Goal: this.SynthesisGoal,
          SourceArtifactIds: Array.from(this.SelectedSourceIds),
          CollectionID: collectionId,
          Title: this.Title.trim() || null,
          LinkChartsAndRanges: this.LinkChartsAndRanges,
          CurrentUser: this.CurrentUser,
          Provider: this.ProviderToUse,
          OnProgress: (progress) => {
            if (progress.Message) {
              this.SynthesisProgressMessage = progress.Message;
              this.cdr.detectChanges();
            }
          },
        });
        this.notifications.CreateSimpleNotification(
          `Synthesized "${synthResult.Title}" (${synthResult.SourceCount} sources)`,
          'success',
          3500,
        );
        this.Synthesized.emit(synthResult);
        return;
      }

      let created: CreatedLibraryArtifactResult;

      if (this.ActiveTab === 'blank' || this.ActiveTab === 'media') {
        created = await this.creationService.CreateBlankArtifact({
          Kind: this.SelectedKind,
          Title: this.Title,
          Description: this.Description,
          MediaBrief: this.IsMediaStarterSelected ? this.buildMediaBriefOptions() : undefined,
          CollectionID: collectionId,
          EnvironmentID: this.EnvironmentId,
          CurrentUser: this.CurrentUser,
          Provider: this.ProviderToUse,
        });
        if (openInVideoStudio && this.IsMediaStarterSelected) {
          created = { ...created, OpenInVideoStudio: true };
        }
      } else if (this.ActiveTab === 'upload' && this.SelectedFile) {
        created = await this.creationService.ImportLocalFileToLibrary({
          File: this.SelectedFile,
          ConvertToEditable: this.IsSelectedFileConvertible && this.ConvertToEditable,
          Title: this.Title,
          Description: this.Description,
          CollectionID: collectionId,
          EnvironmentID: this.EnvironmentId,
          CurrentUser: this.CurrentUser,
          Provider: this.ProviderToUse,
        });
      } else {
        created = await this.creationService.CreateCustomTextArtifact({
          Title: this.Title,
          Description: this.Description,
          Content: this.CustomContent,
          ArtifactTypeID: this.SelectedCustomTypeId,
          CollectionID: collectionId,
          EnvironmentID: this.EnvironmentId,
          CurrentUser: this.CurrentUser,
          Provider: this.ProviderToUse,
        });
      }

      const lossCount = created.Losses?.length ?? 0;
      const warnCount = created.Warnings?.length ?? 0;
      if (lossCount > 0 || warnCount > 0) {
        const sample = (created.Losses?.[0] ?? created.Warnings?.[0])?.Message ?? '';
        const detail = `${lossCount} loss(es), ${warnCount} warning(s)${sample ? `: ${sample}` : ''}`;
        this.notifications.CreateSimpleNotification(
          `Created "${created.Artifact.Name}" with conversion notices (${detail})`,
          lossCount > 0 ? 'warning' : 'info',
          5500,
        );
      } else {
        this.notifications.CreateSimpleNotification(`Created "${created.Artifact.Name}"`, 'success', 3000);
      }
      this.Created.emit(created);
    } catch (err) {
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to create item.';
    } finally {
      this.IsSubmitting = false;
      this.SynthesisProgressMessage = '';
      this.cdr.detectChanges();
    }
  }

  public Cancel(): void {
    this.Cancelled.emit();
  }

  public FormatSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  private applySelectedFile(file: File): void {
    this.SelectedFile = file;
    this.ConvertToEditable = this.creationService.IsConvertibleFileName(file.name) && !file.name.trim().toLowerCase().endsWith('.svg');
    if (!this.Title.trim()) {
      const dot = file.name.lastIndexOf('.');
      this.Title = dot > 0 ? file.name.slice(0, dot) : file.name;
    }
  }

  private buildMediaBriefOptions(): StarterMediaBriefOptions {
    const selectedArch = this.MediaVideoArchetypeId
      ? this.AvailableVideoArchetypes.find((a) => UUIDsEqual(a.ID, this.MediaVideoArchetypeId))
      : undefined;
    const prompt = this.MediaPrompt.trim();
    const audience = this.MediaAudience.trim();
    const brandKitId = this.MediaBrandKitId.trim();

    return {
      ...(prompt ? { Prompt: prompt } : {}),
      ...(audience ? { Audience: audience } : {}),
      ...(brandKitId ? { BrandKitID: brandKitId } : {}),
      ...(selectedArch ? { ArchetypeID: selectedArch.ID, ArchetypeName: selectedArch.Name } : {}),
      VideoFormat: this.MediaVideoFormat,
      VideoDurationSeconds: this.MediaVideoDurationSeconds,
      AudioFormatStyle: this.MediaAudioFormatStyle,
      AudioOutputFormat: this.MediaAudioOutputFormat,
      ImageStylePreset: this.MediaImageStylePreset,
      ImageAspectRatio: this.MediaImageAspectRatio,
      ImageOutputFormat: this.MediaImageOutputFormat,
      ...(this.MediaNarrationSettings ? { NarrationSettings: structuredClone(this.MediaNarrationSettings) } : {}),
    };
  }

  private async ensureMediaOptionsLoaded(): Promise<void> {
    const provider = this.ProviderToUse;
    const user = this.CurrentUser ?? provider?.CurrentUser;
    if (!provider) {
      return;
    }

    try {
      const bkEngine = BrandKitEngine.GetProviderInstance<BrandKitEngine>(
        provider,
        BrandKitEngine,
      ) as BrandKitEngine | undefined;
      if (bkEngine) {
        await bkEngine.Config(false, user, provider);
        this.AvailableBrandKits = (bkEngine.BrandKits ?? []).filter(
          (k) => k.Status === 'Active' || !k.Status,
        );
      }
    } catch {
      // Non-fatal in standalone test doubles without BrandKitEngine metadata
    }

    try {
      const vsEngine = VideoStudioEngine.GetProviderInstance<VideoStudioEngine>(
        provider,
        VideoStudioEngine,
      ) as VideoStudioEngine | undefined;
      if (vsEngine) {
        await vsEngine.Config(false, user, provider);
        this.AvailableVideoArchetypes = (vsEngine.Archetypes ?? []).filter(
          (a) => a.Status === 'Active' || !a.Status,
        );
      }
    } catch {
      // Non-fatal in standalone test doubles without VideoStudioEngine metadata
    }

    this.cdr.detectChanges();
  }

  private async ensureArtifactTypesLoaded(): Promise<void> {
    if (this.ArtifactTypes.length > 0) return;
    try {
      this.ArtifactTypes = await this.creationService.LoadEnabledArtifactTypes(this.CurrentUser, this.ProviderToUse);
      if (this.ArtifactTypes.length > 0 && !this.SelectedCustomTypeId) {
        const md = this.ArtifactTypes.find((t) => t.DriverClass === 'MarkdownArtifactViewerPlugin') ?? this.ArtifactTypes[0];
        this.SelectedCustomTypeId = md.ID;
      }
      this.cdr.detectChanges();
    } catch {
      // Non-fatal in standalone test doubles without metadata provider
    }
  }

  private restoreSynthesisTargetPreference(): void {
    try {
      const saved = UserInfoEngine.Instance.GetSetting(SETTING_LAST_SYNTHESIS_TARGET);
      if (saved === 'presentation' || saved === 'document' || saved === 'spreadsheet') {
        this.SynthesisTargetKind = saved;
      }
    } catch {
      // Ignore if UserInfoEngine is uninitialized in unit test
    }
  }
}

/**
 * Dialog for publishing a snapshot of a native MJ Artifact directly into an external Connected Drive
 * (`.docx`, `.xlsx`, `.pptx`, `.md`, `.csv`, `.json`, `.sql`) with zero `MJ: Files` rows created.
 */
@Component({
  standalone: false,
  selector: 'mj-library-export-drive-dialog',
  template: `
    @if (IsOpen && Item) {
      <mj-dialog
        [Title]="'Export to Connected Drive: ' + Item.Name + ' (v' + EffectiveVersionNumber + ')'"
        [Visible]="true"
        Width="min(94vw, 540px)"
        (Close)="Cancelled.emit()"
      >
        <div class="export-dialog-body" data-testid="library-export-drive-dialog">
          <div class="field-group">
            <label class="field-label" for="lib-export-drive">Destination Connected Drive</label>
            <select
              id="lib-export-drive"
              class="field-select"
              [(ngModel)]="SelectedAccountId"
              (ngModelChange)="ClearOverwritePrompt()"
            >
              @for (drive of Drives; track drive.AccountId) {
                <option [value]="drive.AccountId">
                  {{ drive.AccountName }} ({{ drive.ProviderName }})
                </option>
              }
            </select>
          </div>

          <div class="field-group">
            <label class="field-label" for="lib-export-folder">Remote Folder Path (optional)</label>
            <input
              id="lib-export-folder"
              type="text"
              class="field-input"
              [(ngModel)]="FolderPrefix"
              (ngModelChange)="ClearOverwritePrompt()"
              placeholder="e.g. Exports/2026"
            />
          </div>

          <div class="field-row">
            <div class="field-group flex-1">
              <label class="field-label" for="lib-export-format">Export Format</label>
              <select
                id="lib-export-format"
                class="field-select"
                [(ngModel)]="SelectedFormat"
                (ngModelChange)="ClearOverwritePrompt()"
              >
                @for (fmt of FormatOptions; track fmt.Format) {
                  <option [value]="fmt.Format">{{ fmt.Label }}</option>
                }
              </select>
            </div>
            <div class="field-group flex-1">
              <label class="field-label" for="lib-export-filename">File Name</label>
              <input
                id="lib-export-filename"
                type="text"
                class="field-input"
                [(ngModel)]="FileName"
                (ngModelChange)="ClearOverwritePrompt()"
              />
            </div>
          </div>

          <div class="stateless-note">
            <i class="fa-solid fa-cloud-arrow-up"></i>
            <span>
              Writes version v{{ EffectiveVersionNumber }} directly to the selected external drive without creating duplicate MJ: Files database records.
            </span>
          </div>

          @if (PendingOverwritePath) {
            <mj-alert Variant="warning" data-testid="library-export-overwrite-alert">
              A file already exists at <strong>{{ PendingOverwritePath }}</strong>. Click
              <strong>Overwrite Existing File</strong> to replace it, or change the file name above.
            </mj-alert>
          }

          @if (ErrorMessage) {
            <mj-alert Variant="error">{{ ErrorMessage }}</mj-alert>
          }
        </div>

        <mj-dialog-actions>
          <button
            type="button"
            mjButton
            variant="primary"
            [disabled]="!SelectedAccountId || IsExporting"
            (click)="ExportNow(!!PendingOverwritePath)"
            data-testid="library-export-confirm-btn"
          >
            @if (IsExporting) {
              <i class="fa-solid fa-spinner fa-spin"></i>
              Publishing…
            } @else if (PendingOverwritePath) {
              <i class="fa-solid fa-triangle-exclamation"></i>
              Overwrite Existing File
            } @else {
              <i class="fa-solid fa-cloud-arrow-up"></i>
              Publish to Drive
            }
          </button>
          <button type="button" mjButton [disabled]="IsExporting" (click)="Cancelled.emit()">
            Cancel
          </button>
        </mj-dialog-actions>
      </mj-dialog>
    }
  `,
  styles: [
    `
      .export-dialog-body {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-4);
        padding: var(--mj-space-2) 0;
        max-height: 70vh;
        overflow-y: auto;
      }

      .field-row {
        display: flex;
        gap: var(--mj-space-3);
      }

      .flex-1 {
        flex: 1;
      }

      .field-group {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }

      .field-label {
        font-size: 12px;
        font-weight: 600;
        color: var(--mj-text-secondary);
      }

      .field-input,
      .field-select {
        width: 100%;
        box-sizing: border-box;
        padding: 8px 12px;
        border-radius: var(--mj-radius-sm);
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
        font-family: inherit;
        font-size: var(--mj-text-sm);
      }

      .stateless-note {
        display: flex;
        align-items: flex-start;
        gap: var(--mj-space-2-5);
        padding: var(--mj-space-3);
        border-radius: var(--mj-radius-md);
        background: color-mix(in srgb, var(--mj-brand-primary) 8%, var(--mj-bg-surface));
        border: 1px solid color-mix(in srgb, var(--mj-brand-primary) 20%, var(--mj-border-default));
        font-size: 12px;
        color: var(--mj-text-secondary);
      }

      .stateless-note i {
        color: var(--mj-brand-primary);
        margin-top: 2px;
      }

      @media (max-width: 640px) {
        .field-row {
          flex-direction: column;
        }
      }
    `,
  ],
})
export class LibraryExportDriveDialogComponent extends BaseAngularComponent {
  private _isOpen = false;

  @Input()
  public set IsOpen(value: boolean) {
    const next = Boolean(value);
    const wasOpen = this._isOpen;
    this._isOpen = next;
    if (next && !wasOpen) {
      this.initializeExportDialogOnOpen();
    }
  }
  public get IsOpen(): boolean {
    return this._isOpen;
  }

  @Input() Item: LibraryItemSummary | null = null;
  @Input() VersionNumber: number | null = null;
  @Input() Drives: LibraryDriveSummary[] = [];
  @Input() CurrentUser!: UserInfo;
  @Input() StorageClientOverride: GraphQLFileStorageClient | null = null;

  @Output() Published = new EventEmitter<{ AccountId: string; ObjectPath: string }>();
  @Output() Cancelled = new EventEmitter<void>();

  public SelectedAccountId = '';
  public FolderPrefix = '';
  public SelectedFormat: LibraryDriveExportFormat = 'docx';
  public FormatOptions: Array<{ Format: LibraryDriveExportFormat; Label: string }> = [];
  public FileName = '';
  public IsExporting = false;
  public ErrorMessage = '';
  public PendingOverwritePath: string | null = null;

  private readonly creationService = inject(LibraryCreationService);
  private readonly notifications = inject(MJNotificationService);
  private readonly cdr = inject(ChangeDetectorRef);

  public get EffectiveVersionNumber(): number {
    return this.VersionNumber ?? this.Item?.LatestVersionNumber ?? 1;
  }

  private initializeExportDialogOnOpen(): void {
    if (this.IsOpen && this.Item) {
      this.FormatOptions = this.creationService.GetSupportedDriveExportFormats(
        this.Item.DriverClass,
        this.Item.TypeName,
        this.Item.ContentMode,
        this.Item.FileName,
      );
      this.SelectedFormat = this.FormatOptions[0]?.Format ?? 'txt';
      this.SelectedAccountId = this.Drives[0]?.AccountId ?? '';
      this.FileName = this.Item.Name;
      this.ErrorMessage = '';
      this.PendingOverwritePath = null;
    }
  }

  public ClearOverwritePrompt(): void {
    this.PendingOverwritePath = null;
    this.ErrorMessage = '';
  }

  public async ExportNow(confirmOverwrite = false): Promise<void> {
    if (!this.Item || !this.SelectedAccountId || this.IsExporting) return;
    this.IsExporting = true;
    this.ErrorMessage = '';
    this.cdr.detectChanges();

    try {
      const versionEntity = await this.resolveTargetVersionEntity(this.Item);
      const content = versionEntity?.Content ?? '';
      const configuration = versionEntity?.Configuration ?? null;

      const published = await this.creationService.PublishArtifactVersionToConnectedDrive({
        ArtifactName: this.Item.Name,
        VersionContent: content,
        VersionConfiguration: configuration,
        VersionContentMode: versionEntity?.ContentMode ?? this.Item.ContentMode,
        ArtifactVersionID: versionEntity?.ID ?? this.Item.LatestVersionId,
        VersionFileID: versionEntity?.FileID ?? null,
        VersionMimeType: versionEntity?.MimeType ?? this.Item.MimeType,
        VersionFileName: versionEntity?.FileName ?? this.Item.FileName,
        Format: this.SelectedFormat,
        AccountID: this.SelectedAccountId,
        TargetFolderPrefix: this.FolderPrefix,
        TargetFileName: this.FileName,
        AllowOverwrite: confirmOverwrite,
        CurrentUser: this.CurrentUser,
        Provider: this.ProviderToUse,
        StorageClientOverride: this.StorageClientOverride ?? undefined,
      });

      this.PendingOverwritePath = null;
      const lossCount = published.Losses?.length ?? 0;
      const warnCount = published.Warnings?.length ?? 0;
      if (lossCount > 0 || warnCount > 0) {
        const sample = (published.Losses?.[0] ?? published.Warnings?.[0])?.Message ?? '';
        const detail = `${lossCount} loss(es), ${warnCount} warning(s)${sample ? `: ${sample}` : ''}`;
        this.notifications.CreateSimpleNotification(
          `Published "${published.ObjectPath}" with conversion notices (${detail})`,
          lossCount > 0 ? 'warning' : 'info',
          5500,
        );
      } else {
        this.notifications.CreateSimpleNotification(
          `Published "${published.ObjectPath}" to Connected Drive`,
          'success',
          3500,
        );
      }
      this.Published.emit({
        AccountId: this.SelectedAccountId,
        ObjectPath: published.ObjectPath,
      });
    } catch (err) {
      if (err instanceof RemoteDriveFileExistsError) {
        this.PendingOverwritePath = err.ObjectPath;
        this.ErrorMessage = '';
      } else {
        this.ErrorMessage = err instanceof Error ? err.message : 'Export to Connected Drive failed.';
      }
    } finally {
      this.IsExporting = false;
      this.cdr.detectChanges();
    }
  }

  private async resolveTargetVersionEntity(
    item: LibraryItemSummary,
  ): Promise<MJArtifactVersionEntity | undefined> {
    const targetVersion = this.VersionNumber ?? item.LatestVersionNumber;
    if (this.VersionNumber != null && this.VersionNumber !== item.LatestVersionNumber) {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const res = await rv.RunView<MJArtifactVersionEntity>(
        {
          EntityName: 'MJ: Artifact Versions',
          ExtraFilter: `ArtifactID='${EscapeSQLString(item.Id)}' AND VersionNumber=${Number(targetVersion)}`,
          MaxRows: 1,
          ResultType: 'entity_object',
        },
        this.CurrentUser,
      );
      if (res.Success && res.Results && res.Results.length > 0) {
        return res.Results[0];
      }
    }
    if (item.LatestVersionId) {
      return ArtifactMetadataEngine.Instance.GetVersionContent(
        item.LatestVersionId,
        this.CurrentUser,
        this.ProviderToUse,
      );
    }
    return undefined;
  }
}
