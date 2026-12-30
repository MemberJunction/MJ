/**
 * Pure L1 Vanilla DOM controller for Media Studio configurable TTS Model, Voice, and
 * provider-capability-aware audio settings (with Brand Kit inheritance & multi-speaker mapping).
 *
 * Strictly zero Angular, React, or MemberJunction runtime dependencies so `@memberjunction/artifacts-react`
 * (L1R/L2R) and `@memberjunction/ng-artifacts` (`<mj-media-tts-settings>`, L3A) mount the exact same
 * interactive DOM implementation with zero duplicated markup or logic.
 */

import type { MediaSpeakerSpec, MediaTTSSettings } from '../media/media-project-spec.js';
import {
  ClampTTSSettingsForCapabilities,
  DEFAULT_MEDIA_TTS_SIMILARITY,
  DEFAULT_MEDIA_TTS_SPEED,
  DEFAULT_MEDIA_TTS_STABILITY,
  DEFAULT_MEDIA_TTS_STYLE,
  FindCatalogTTSModel,
  FormatTTSSelectionSummary,
  MEDIA_TTS_INSTRUCTION_PRESETS,
  MEDIA_TTS_SPEED_STEP,
  ResolveEffectiveTTSSettings,
  ResolveSelectedTTSVendor,
  SortCatalogTTSModels,
  type MediaBrandKitTTSDefaults,
  type MediaTTSModelOption,
  type MediaTTSProviderCapabilities,
  type MediaTTSVoiceOption,
  type ResolvedEffectiveTTSSettings,
} from '../media/tts-catalog.js';
import { EnsureMediaTTSSettingsStyles } from './media-tts-settings.styles.js';

/** Payload passed to `OnPreviewVoice` when the user clicks Preview Voice for a model or speaker. */
export interface MediaTTSVoicePreviewRequest {
  ModelID?: string;
  ModelName?: string;
  VendorID?: string;
  VendorName?: string;
  VoiceID: string;
  VoiceName?: string;
  Speed?: number;
  Stability?: number;
  SimilarityBoost?: number;
  Style?: number;
  UseSpeakerBoost?: boolean;
  Instructions?: string;
  PreviewUrl?: string;
  SpeakerID?: string;
}

/** Options accepted by {@link MJMediaTTSSettingsController}. */
export interface MediaTTSSettingsControllerOptions {
  /** Active catalog TTS models hydrated from `MJ: AI Models` (`AIModelType = 'TTS'`). */
  Models: MediaTTSModelOption[];
  /** Current per-production narration/TTS settings. */
  Settings?: MediaTTSSettings;
  /** Optional Brand Kit default TTS voice/model inherited when `InheritFromBrandKit` is enabled. */
  BrandKitDefaults?: MediaBrandKitTTSDefaults | null;
  /** Optional active speakers list for multi-speaker Audio Briefings or Video voiceover mapping. */
  Speakers?: MediaSpeakerSpec[];
  /** Show multi-speaker voice mapping editor (typically `true` for Audio Productions). */
  ShowMultiSpeaker?: boolean;
  /** Compact mode for dialogs such as Library Create Dialog. */
  Compact?: boolean;
  /** Hides the inner heading text when embedded inside a parent card/dialog that already has its own title. */
  HideTitle?: boolean;
  /** Read-only / view-only mode disabling edits while still allowing voice preview. */
  Readonly?: boolean;
  /** True while catalog models/voices are still loading. */
  IsLoading?: boolean;
  /** Identifier currently synthesizing/playing a preview (`'production'` or `speaker.SpeakerID`). */
  PreviewingKey?: string | null;
  /** Optional status or error banner message (e.g. preview playback error). */
  StatusMessage?: string | null;
  /** When true, styles `StatusMessage` as an error alert. */
  StatusIsError?: boolean;
  /** Emitted whenever production TTS settings change. */
  OnSettingsChange?: (settings: MediaTTSSettings) => void;
  /** Emitted whenever multi-speaker voice assignments are edited, added, or removed. */
  OnSpeakersChange?: (speakers: MediaSpeakerSpec[]) => void;
  /** Emitted when the user requests a live voice preview. */
  OnPreviewVoice?: (request: MediaTTSVoicePreviewRequest) => void;
}

const DEFAULT_FALLBACK_CAPABILITIES: MediaTTSProviderCapabilities = {
  SupportsSpeed: true,
  SpeedMin: 0.5,
  SpeedMax: 2.0,
  SupportsStability: false,
  SupportsSimilarityBoost: false,
  SupportsStyle: false,
  SupportsSpeakerBoost: false,
  SupportsInstructions: false,
  SupportsVoicePreview: true,
  SupportsMultiSpeaker: true,
  SupportsTimestamps: false,
};

function createEl<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function createIcon(doc: Document, iconClass: string): HTMLElement {
  const icon = doc.createElement('i');
  icon.className = iconClass;
  icon.setAttribute('aria-hidden', 'true');
  return icon;
}

function formatPercent(value: number | undefined, fallback: number): string {
  const safe = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return `${Math.round(safe * 100)}%`;
}

function formatSpeed(value: number | undefined): string {
  const safe = typeof value === 'number' && Number.isFinite(value) ? value : DEFAULT_MEDIA_TTS_SPEED;
  return `${safe.toFixed(2)}x`;
}

function capitalizeWord(raw: string): string {
  if (!raw) return '';
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

function formatQualityTier(tier: string): string {
  if (tier.toLowerCase() === 'hd') return 'HD';
  return capitalizeWord(tier);
}

/**
 * Framework-agnostic L1 Vanilla DOM controller for Media Studio's TTS Model, Voice, and Audio Settings UI.
 * Mounts into any host element via {@link Mount}, updates cleanly via {@link Update}, and cleans up via {@link Destroy}.
 */
export class MJMediaTTSSettingsController {
  private host: HTMLElement | null = null;
  private options: MediaTTSSettingsControllerOptions;
  private voiceSearchQuery = '';
  private draftSpeakerName = '';
  private draftSpeakerRole = '';

  public constructor(options: MediaTTSSettingsControllerOptions) {
    this.options = { ...options };
  }

  public Mount(host: HTMLElement): void {
    this.host = host;
    EnsureMediaTTSSettingsStyles(host.ownerDocument);
    this.render();
  }

  public Update(next: Partial<MediaTTSSettingsControllerOptions>): void {
    this.options = { ...this.options, ...next };
    if (this.host) {
      this.render();
    }
  }

  public Destroy(): void {
    if (this.host) {
      this.host.replaceChildren();
      this.host = null;
    }
  }

  private get doc(): Document {
    return this.host?.ownerDocument ?? document;
  }

  private resolveCurrent(): ResolvedEffectiveTTSSettings {
    const firstSpeaker = (this.options.Speakers ?? []).find((s) => s && !s.DeletedAt) ?? null;
    return ResolveEffectiveTTSSettings(
      this.options.Settings,
      this.options.BrandKitDefaults,
      this.options.Models,
      firstSpeaker,
    );
  }

  private emitSettings(next: MediaTTSSettings): void {
    this.options = { ...this.options, Settings: next };
    this.options.OnSettingsChange?.(next);
    this.render();
  }

  private emitSpeakers(next: MediaSpeakerSpec[]): void {
    this.options = { ...this.options, Speakers: next };
    this.options.OnSpeakersChange?.(next);
    this.render();
  }

  private render(): void {
    if (!this.host) return;
    const doc = this.doc;
    const resolved = this.resolveCurrent();
    const root = createEl(
      doc,
      'div',
      this.options.Compact ? 'mj-tts mj-tts--compact' : 'mj-tts',
    );
    root.setAttribute('data-testid', 'mj-media-tts-settings');
    root.setAttribute('data-mj-ui-layer', 'L1');
    root.setAttribute('data-mj-ui-name', 'MJMediaTTSSettingsController');

    root.appendChild(this.buildHeader(resolved));

    if (this.options.BrandKitDefaults) {
      root.appendChild(this.buildBrandKitInheritBar(resolved));
    }

    if (this.options.StatusMessage) {
      const statusEl = createEl(
        doc,
        'div',
        this.options.StatusIsError ? 'mj-tts__status mj-tts__status--error' : 'mj-tts__status',
        this.options.StatusMessage,
      );
      statusEl.setAttribute('role', 'status');
      statusEl.setAttribute('data-testid', 'mj-tts-status-message');
      root.appendChild(statusEl);
    }

    const controlsLocked = Boolean(this.options.Readonly) || resolved.IsInheritingBrandKit;
    root.appendChild(this.buildModelPickerSection(resolved, controlsLocked));
    root.appendChild(this.buildVoiceAndControlsSection(resolved, controlsLocked));

    if (this.options.ShowMultiSpeaker && !this.options.Compact) {
      root.appendChild(this.buildMultiSpeakerSection(resolved));
    }

    this.host.replaceChildren(root);
  }

  private buildHeader(resolved: ResolvedEffectiveTTSSettings): HTMLElement {
    const doc = this.doc;
    const top = createEl(doc, 'div', 'mj-tts__top');
    const titleRow = createEl(doc, 'div', 'mj-tts__title-row');

    if (!this.options.HideTitle) {
      const title = createEl(doc, 'h4', 'mj-tts__title');
      title.appendChild(createIcon(doc, 'fa-solid fa-sliders'));
      title.appendChild(
        doc.createTextNode(this.options.Compact ? 'Narration Voice & TTS Model' : 'Voice & TTS Model Settings'),
      );
      titleRow.appendChild(title);
    }

    const pill = createEl(doc, 'span', 'mj-tts__summary-pill', FormatTTSSelectionSummary(resolved));
    pill.setAttribute('data-testid', 'mj-tts-summary-pill');
    titleRow.appendChild(pill);

    if (this.options.IsLoading) {
      const loadingPill = createEl(doc, 'span', 'mj-tts__badge', 'Loading catalog...');
      titleRow.appendChild(loadingPill);
    }

    top.appendChild(titleRow);
    return top;
  }

  private buildBrandKitInheritBar(resolved: ResolvedEffectiveTTSSettings): HTMLElement {
    const doc = this.doc;
    const brand = this.options.BrandKitDefaults!;
    const bar = createEl(doc, 'div', 'mj-tts__inherit-bar');
    bar.setAttribute('data-testid', 'mj-tts-brand-inherit-bar');

    const info = createEl(doc, 'div', 'mj-tts__inherit-info');
    const label = createEl(doc, 'span', 'mj-tts__inherit-label');
    label.appendChild(createIcon(doc, 'fa-solid fa-palette'));
    label.appendChild(doc.createTextNode(`Brand Kit Voice (${brand.BrandKitName || 'Active Brand Kit'})`));
    info.appendChild(label);

    const brandVoiceDesc = [
      brand.TTSModelName || brand.Provider || 'Catalog Default',
      brand.VoiceName || brand.VoiceID || 'Default voice',
      brand.VoiceTone ? `"${brand.VoiceTone}"` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    const sub = createEl(
      doc,
      'span',
      'mj-tts__inherit-sub',
      resolved.IsInheritingBrandKit
        ? `Inheriting: ${brandVoiceDesc}`
        : `Overriding Brand Kit for this production (Brand Kit default: ${brandVoiceDesc})`,
    );
    info.appendChild(sub);
    bar.appendChild(info);

    const switchLabel = createEl(doc, 'label', 'mj-tts__switch-label');
    const checkbox = doc.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'mj-tts__switch-input';
    checkbox.checked = resolved.IsInheritingBrandKit;
    checkbox.disabled = Boolean(this.options.Readonly);
    checkbox.setAttribute('role', 'switch');
    checkbox.setAttribute('aria-checked', String(resolved.IsInheritingBrandKit));
    checkbox.setAttribute('data-testid', 'mj-tts-inherit-brand-toggle');
    checkbox.addEventListener('change', () => {
      const nextInherit = checkbox.checked;
      if (nextInherit) {
        this.emitSettings({
          ...resolved.Effective,
          InheritFromBrandKit: true,
        });
      } else {
        this.emitSettings({
          ...resolved.Effective,
          InheritFromBrandKit: false,
        });
      }
    });
    switchLabel.appendChild(checkbox);
    switchLabel.appendChild(doc.createTextNode('Inherit from Brand Kit'));
    bar.appendChild(switchLabel);

    return bar;
  }

  private buildModelPickerSection(
    resolved: ResolvedEffectiveTTSSettings,
    controlsLocked: boolean,
  ): HTMLElement {
    const doc = this.doc;
    const section = createEl(
      doc,
      'div',
      controlsLocked && resolved.IsInheritingBrandKit
        ? 'mj-tts__section mj-tts__section--inherited'
        : 'mj-tts__section',
    );
    const models = SortCatalogTTSModels(this.options.Models.filter((m) => m.IsActive));

    const headerLabel = createEl(doc, 'div', 'mj-tts__label');
    headerLabel.appendChild(doc.createTextNode('TTS Model (MJ AI Models Catalog)'));
    const countText = createEl(doc, 'span', '', `${models.length} active`);
    headerLabel.appendChild(countText);
    section.appendChild(headerLabel);

    if (models.length === 0) {
      const empty = createEl(
        doc,
        'div',
        'mj-tts__status',
        'No active TTS models found in MJ: AI Models. Configure OpenAI TTS, ElevenLabs, or Gemini TTS in AI Models.',
      );
      section.appendChild(empty);
      return section;
    }

    if (this.options.Compact) {
      section.appendChild(this.buildCompactModelSelect(models, resolved, controlsLocked));
    } else {
      const grid = createEl(doc, 'div', 'mj-tts__model-grid');
      grid.setAttribute('role', 'radiogroup');
      grid.setAttribute('aria-label', 'Select TTS Model');
      grid.setAttribute('data-testid', 'mj-tts-model-grid');
      for (const model of models) {
        grid.appendChild(this.buildModelCard(model, resolved, controlsLocked));
      }
      section.appendChild(grid);
    }

    if (resolved.SelectedModel && resolved.SelectedModel.Vendors.length > 1) {
      section.appendChild(this.buildVendorSelector(resolved, controlsLocked));
    }

    return section;
  }

  private buildCompactModelSelect(
    models: ReadonlyArray<MediaTTSModelOption>,
    resolved: ResolvedEffectiveTTSSettings,
    controlsLocked: boolean,
  ): HTMLElement {
    const doc = this.doc;
    const select = createEl(doc, 'select', 'mj-tts__select');
    select.disabled = controlsLocked;
    select.setAttribute('aria-label', 'TTS Model');
    select.setAttribute('data-testid', 'mj-tts-model-select');
    for (const model of models) {
      const opt = doc.createElement('option');
      opt.value = model.ModelID;
      const vendorNames = model.Vendors.map((v) => v.VendorName).join(' / ');
      const configuredTag = model.Vendors.some((v) => v.IsConfigured) ? 'Ready' : 'API Key Needed';
      opt.textContent = `${model.ModelName}${vendorNames ? ` (${vendorNames})` : ''} · ${configuredTag}`;
      opt.selected = resolved.SelectedModel?.ModelID === model.ModelID;
      select.appendChild(opt);
    }
    select.addEventListener('change', () => {
      const chosen = models.find((m) => m.ModelID === select.value);
      if (chosen) {
        this.selectModel(chosen, resolved);
      }
    });
    return select;
  }

  private buildModelCard(
    model: MediaTTSModelOption,
    resolved: ResolvedEffectiveTTSSettings,
    controlsLocked: boolean,
  ): HTMLElement {
    const doc = this.doc;
    const isSelected = resolved.SelectedModel?.ModelID === model.ModelID;
    const isConfigured = model.Vendors.some((v) => v.IsConfigured);
    const primaryVendor = ResolveSelectedTTSVendor(model);

    const card = createEl(
      doc,
      'button',
      isSelected ? 'mj-tts__model-card mj-tts__model-card--selected' : 'mj-tts__model-card',
    );
    card.type = 'button';
    card.disabled = controlsLocked;
    card.setAttribute('role', 'radio');
    card.setAttribute('aria-checked', String(isSelected));
    card.setAttribute('data-testid', `mj-tts-model-card-${model.ModelID}`);

    const hdr = createEl(doc, 'div', 'mj-tts__model-hdr');
    hdr.appendChild(createEl(doc, 'span', 'mj-tts__model-name', model.ModelName));
    const statusBadge = createEl(
      doc,
      'span',
      isConfigured ? 'mj-tts__badge mj-tts__badge--ready' : 'mj-tts__badge mj-tts__badge--unconfigured',
      isConfigured ? 'Configured' : 'Key Needed',
    );
    hdr.appendChild(statusBadge);
    card.appendChild(hdr);

    const badges = createEl(doc, 'div', 'mj-tts__badges');
    if (primaryVendor) {
      badges.appendChild(createEl(doc, 'span', 'mj-tts__badge', primaryVendor.VendorName));
    }
    badges.appendChild(
      createEl(doc, 'span', 'mj-tts__badge mj-tts__badge--tier', formatQualityTier(model.QualityTier)),
    );
    badges.appendChild(
      createEl(doc, 'span', 'mj-tts__badge', `${capitalizeWord(model.LatencyTier)} latency`),
    );
    card.appendChild(badges);

    if (model.Description) {
      card.appendChild(createEl(doc, 'div', 'mj-tts__model-desc', model.Description));
    }

    card.addEventListener('click', () => this.selectModel(model, resolved));
    return card;
  }

  private selectModel(model: MediaTTSModelOption, resolved: ResolvedEffectiveTTSSettings): void {
    const vendor = ResolveSelectedTTSVendor(model);
    const currentVoiceStillValid = model.Voices.find(
      (v) => v.VoiceID.toLowerCase() === (resolved.Effective.VoiceID ?? '').toLowerCase(),
    );
    const nextVoice = currentVoiceStillValid ?? model.Voices[0] ?? null;

    const nextSettings = ClampTTSSettingsForCapabilities(
      {
        ...resolved.Effective,
        InheritFromBrandKit: false,
        TTSModelID: model.ModelID,
        TTSModelName: model.ModelName,
        TTSVendorID: vendor?.VendorID,
        TTSVendorName: vendor?.VendorName,
        VoiceID: nextVoice?.VoiceID ?? resolved.Effective.VoiceID,
        VoiceName: nextVoice?.Name ?? resolved.Effective.VoiceName,
      },
      model.Capabilities,
    );
    this.emitSettings(nextSettings);
  }

  private buildVendorSelector(
    resolved: ResolvedEffectiveTTSSettings,
    controlsLocked: boolean,
  ): HTMLElement {
    const doc = this.doc;
    const model = resolved.SelectedModel!;
    const field = createEl(doc, 'div', 'mj-tts__field');
    field.appendChild(createEl(doc, 'label', 'mj-tts__field-label', 'Inference Vendor'));

    const select = createEl(doc, 'select', 'mj-tts__select');
    select.disabled = controlsLocked;
    select.setAttribute('aria-label', 'TTS Inference Vendor');
    select.setAttribute('data-testid', 'mj-tts-vendor-select');
    for (const vendor of model.Vendors) {
      const opt = doc.createElement('option');
      opt.value = vendor.VendorID;
      opt.textContent = `${vendor.VendorName} (${vendor.IsConfigured ? 'Configured' : 'API Key Needed'})`;
      opt.selected = resolved.SelectedVendor?.VendorID === vendor.VendorID;
      select.appendChild(opt);
    }
    select.addEventListener('change', () => {
      const chosen = model.Vendors.find((v) => v.VendorID === select.value);
      if (!chosen) return;
      this.emitSettings({
        ...resolved.Effective,
        InheritFromBrandKit: false,
        TTSVendorID: chosen.VendorID,
        TTSVendorName: chosen.VendorName,
      });
    });
    field.appendChild(select);
    return field;
  }

  private buildVoiceAndControlsSection(
    resolved: ResolvedEffectiveTTSSettings,
    controlsLocked: boolean,
  ): HTMLElement {
    const doc = this.doc;
    const caps = resolved.SelectedModel?.Capabilities ?? DEFAULT_FALLBACK_CAPABILITIES;
    const panel = createEl(
      doc,
      'div',
      controlsLocked && resolved.IsInheritingBrandKit
        ? 'mj-tts__controls-panel mj-tts__section--inherited'
        : 'mj-tts__controls-panel',
    );

    panel.appendChild(this.buildVoicePickerBlock(resolved, caps, controlsLocked));

    const slidersGrid = createEl(doc, 'div', 'mj-tts__grid-2');
    let sliderCount = 0;

    if (caps.SupportsSpeed) {
      slidersGrid.appendChild(
        this.buildRangeControl({
          Label: 'Speaking Speed',
          TestId: 'mj-tts-speed-slider',
          Min: caps.SpeedMin,
          Max: caps.SpeedMax,
          Step: MEDIA_TTS_SPEED_STEP,
          Value: resolved.Effective.Speed ?? DEFAULT_MEDIA_TTS_SPEED,
          FormatReadout: (val) => formatSpeed(val),
          Disabled: controlsLocked,
          OnChange: (val) =>
            this.emitSettings({ ...resolved.Effective, InheritFromBrandKit: false, Speed: val }),
        }),
      );
      sliderCount++;
    }

    if (!this.options.Compact && caps.SupportsStability) {
      slidersGrid.appendChild(
        this.buildRangeControl({
          Label: 'Stability',
          TestId: 'mj-tts-stability-slider',
          Min: 0,
          Max: 1,
          Step: 0.05,
          Value: resolved.Effective.Stability ?? DEFAULT_MEDIA_TTS_STABILITY,
          FormatReadout: (val) => formatPercent(val, DEFAULT_MEDIA_TTS_STABILITY),
          Disabled: controlsLocked,
          OnChange: (val) =>
            this.emitSettings({ ...resolved.Effective, InheritFromBrandKit: false, Stability: val }),
        }),
      );
      sliderCount++;
    }

    if (!this.options.Compact && caps.SupportsSimilarityBoost) {
      slidersGrid.appendChild(
        this.buildRangeControl({
          Label: 'Similarity Boost',
          TestId: 'mj-tts-similarity-slider',
          Min: 0,
          Max: 1,
          Step: 0.05,
          Value: resolved.Effective.SimilarityBoost ?? DEFAULT_MEDIA_TTS_SIMILARITY,
          FormatReadout: (val) => formatPercent(val, DEFAULT_MEDIA_TTS_SIMILARITY),
          Disabled: controlsLocked,
          OnChange: (val) =>
            this.emitSettings({ ...resolved.Effective, InheritFromBrandKit: false, SimilarityBoost: val }),
        }),
      );
      sliderCount++;
    }

    if (!this.options.Compact && caps.SupportsStyle) {
      slidersGrid.appendChild(
        this.buildRangeControl({
          Label: 'Expressiveness / Style',
          TestId: 'mj-tts-style-slider',
          Min: 0,
          Max: 1,
          Step: 0.05,
          Value: resolved.Effective.Style ?? DEFAULT_MEDIA_TTS_STYLE,
          FormatReadout: (val) => formatPercent(val, DEFAULT_MEDIA_TTS_STYLE),
          Disabled: controlsLocked,
          OnChange: (val) =>
            this.emitSettings({ ...resolved.Effective, InheritFromBrandKit: false, Style: val }),
        }),
      );
      sliderCount++;
    }

    if (sliderCount > 0) {
      panel.appendChild(slidersGrid);
    }

    if (!this.options.Compact && caps.SupportsSpeakerBoost) {
      panel.appendChild(this.buildSpeakerBoostToggle(resolved, controlsLocked));
    }

    if (!this.options.Compact && caps.SupportsInstructions) {
      panel.appendChild(this.buildInstructionsBlock(resolved, controlsLocked));
    }

    if (!this.options.Compact) {
      panel.appendChild(this.buildPrimaryActionRow(resolved, caps, controlsLocked));
    }

    return panel;
  }

  private buildVoicePickerBlock(
    resolved: ResolvedEffectiveTTSSettings,
    caps: MediaTTSProviderCapabilities,
    controlsLocked: boolean,
  ): HTMLElement {
    const doc = this.doc;
    const wrapper = createEl(doc, 'div', 'mj-tts__field');
    wrapper.appendChild(createEl(doc, 'label', 'mj-tts__field-label', 'Narrator Voice'));

    const allVoices = resolved.SelectedModel?.Voices ?? [];
    const currentVoiceId = resolved.Effective.VoiceID ?? '';

    const select = createEl(doc, 'select', 'mj-tts__select');
    select.disabled = controlsLocked;
    select.setAttribute('aria-label', 'Narrator Voice');
    select.setAttribute('data-testid', 'mj-tts-voice-select');

    const populateVoiceSelect = (): void => {
      const filteredVoices = this.filterVoices(allVoices);
      const hasCurrentInFiltered = filteredVoices.some(
        (v) => v.VoiceID.toLowerCase() === currentVoiceId.toLowerCase(),
      );
      const optionsToShow = hasCurrentInFiltered || !resolved.SelectedVoice
        ? filteredVoices
        : [resolved.SelectedVoice, ...filteredVoices];

      select.replaceChildren();
      for (const voice of optionsToShow) {
        const opt = doc.createElement('option');
        opt.value = voice.VoiceID;
        const metaTags = [voice.Gender ? capitalizeWord(voice.Gender) : '', voice.Accent, voice.Style]
          .filter(Boolean)
          .join(' · ');
        opt.textContent = metaTags ? `${voice.Name} — ${metaTags}` : voice.Name;
        opt.selected = voice.VoiceID.toLowerCase() === currentVoiceId.toLowerCase();
        select.appendChild(opt);
      }
      if (optionsToShow.length === 0) {
        const opt = doc.createElement('option');
        opt.value = currentVoiceId;
        opt.textContent = currentVoiceId || 'Default voice';
        opt.selected = true;
        select.appendChild(opt);
      }
    };

    if (!this.options.Compact && allVoices.length > 8) {
      const searchInput = createEl(doc, 'input', 'mj-tts__input');
      searchInput.type = 'search';
      searchInput.value = this.voiceSearchQuery;
      searchInput.placeholder = 'Filter voices by name, gender, accent, or style...';
      searchInput.setAttribute('aria-label', 'Filter voices');
      searchInput.setAttribute('data-testid', 'mj-tts-voice-search');
      searchInput.addEventListener('input', () => {
        this.voiceSearchQuery = searchInput.value;
        // Update dropdown options in-place so typing never destroys input focus or caret position.
        populateVoiceSelect();
      });
      wrapper.appendChild(searchInput);
    }

    const row = createEl(doc, 'div', 'mj-tts__voice-row');
    const selectWrap = createEl(doc, 'div', 'mj-tts__voice-select-wrap');
    populateVoiceSelect();

    select.addEventListener('change', () => {
      const chosen = allVoices.find((v) => v.VoiceID === select.value);
      this.emitSettings({
        ...resolved.Effective,
        InheritFromBrandKit: false,
        VoiceID: select.value,
        VoiceName: chosen?.Name ?? select.value,
      });
    });
    selectWrap.appendChild(select);
    row.appendChild(selectWrap);

    if (this.options.Compact && caps.SupportsVoicePreview && this.options.OnPreviewVoice) {
      row.appendChild(this.buildPreviewVoiceButton(resolved, 'production', false));
    }

    wrapper.appendChild(row);

    if (resolved.SelectedVoice) {
      const meta = createEl(doc, 'div', 'mj-tts__voice-meta');
      if (resolved.SelectedVoice.Tags?.length) {
        for (const tag of resolved.SelectedVoice.Tags.slice(0, 4)) {
          meta.appendChild(createEl(doc, 'span', 'mj-tts__badge', tag));
        }
      }
      if (resolved.SelectedVoice.Description) {
        meta.appendChild(createEl(doc, 'span', '', resolved.SelectedVoice.Description));
      }
      wrapper.appendChild(meta);
    }

    return wrapper;
  }

  private filterVoices(voices: ReadonlyArray<MediaTTSVoiceOption>): MediaTTSVoiceOption[] {
    const q = this.voiceSearchQuery.trim().toLowerCase();
    if (!q) return [...voices];
    return voices.filter((v) => {
      const haystack = [v.Name, v.VoiceID, v.Gender, v.Accent, v.Style, v.Description, ...(v.Tags ?? [])]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }

  private buildRangeControl(params: {
    Label: string;
    TestId: string;
    Min: number;
    Max: number;
    Step: number;
    Value: number;
    FormatReadout: (value: number) => string;
    Disabled: boolean;
    OnChange: (value: number) => void;
  }): HTMLElement {
    const doc = this.doc;
    const field = createEl(doc, 'div', 'mj-tts__field');
    const lbl = createEl(doc, 'label', 'mj-tts__field-label');
    lbl.appendChild(doc.createTextNode(params.Label));
    const readoutEl = createEl(doc, 'span', 'mj-tts__value-readout', params.FormatReadout(params.Value));
    lbl.appendChild(readoutEl);
    field.appendChild(lbl);

    const input = createEl(doc, 'input', 'mj-tts__range');
    input.type = 'range';
    input.min = String(params.Min);
    input.max = String(params.Max);
    input.step = String(params.Step);
    input.value = String(params.Value);
    input.disabled = params.Disabled;
    input.setAttribute('aria-label', params.Label);
    input.setAttribute('data-testid', params.TestId);
    input.addEventListener('input', () => {
      const parsed = Number(input.value);
      if (Number.isFinite(parsed)) {
        readoutEl.textContent = params.FormatReadout(parsed);
      }
    });
    input.addEventListener('change', () => {
      const parsed = Number(input.value);
      if (Number.isFinite(parsed)) {
        params.OnChange(parsed);
      }
    });
    field.appendChild(input);
    return field;
  }

  private buildSpeakerBoostToggle(
    resolved: ResolvedEffectiveTTSSettings,
    controlsLocked: boolean,
  ): HTMLElement {
    const doc = this.doc;
    const label = createEl(doc, 'label', 'mj-tts__switch-label');
    const input = doc.createElement('input');
    input.type = 'checkbox';
    input.className = 'mj-tts__switch-input';
    input.checked = resolved.Effective.UseSpeakerBoost !== false;
    input.disabled = controlsLocked;
    input.setAttribute('data-testid', 'mj-tts-speaker-boost-toggle');
    input.addEventListener('change', () => {
      this.emitSettings({
        ...resolved.Effective,
        InheritFromBrandKit: false,
        UseSpeakerBoost: input.checked,
      });
    });
    label.appendChild(input);
    label.appendChild(doc.createTextNode('Speaker Boost (enhanced voice clarity)'));
    return label;
  }

  private buildInstructionsBlock(
    resolved: ResolvedEffectiveTTSSettings,
    controlsLocked: boolean,
  ): HTMLElement {
    const doc = this.doc;
    const field = createEl(doc, 'div', 'mj-tts__field');
    field.appendChild(createEl(doc, 'label', 'mj-tts__field-label', 'Delivery Style & Tone Instructions'));

    const textarea = createEl(doc, 'textarea', 'mj-tts__textarea');
    textarea.rows = 2;
    textarea.disabled = controlsLocked;
    textarea.value = resolved.Effective.Instructions ?? '';
    textarea.placeholder = 'e.g., Warm, authoritative executive briefing with measured cadence...';
    textarea.setAttribute('data-testid', 'mj-tts-instructions-input');
    textarea.addEventListener('change', () => {
      this.emitSettings({
        ...resolved.Effective,
        InheritFromBrandKit: false,
        Instructions: textarea.value.trim() || undefined,
      });
    });
    field.appendChild(textarea);

    if (!controlsLocked) {
      const chips = createEl(doc, 'div', 'mj-tts__chips');
      for (const preset of MEDIA_TTS_INSTRUCTION_PRESETS) {
        const chip = createEl(doc, 'button', 'mj-tts__chip', preset.Label);
        chip.type = 'button';
        chip.addEventListener('click', () => {
          this.emitSettings({
            ...resolved.Effective,
            InheritFromBrandKit: false,
            Instructions: preset.Instructions,
          });
        });
        chips.appendChild(chip);
      }
      field.appendChild(chips);
    }

    return field;
  }

  private buildPrimaryActionRow(
    resolved: ResolvedEffectiveTTSSettings,
    caps: MediaTTSProviderCapabilities,
    controlsLocked: boolean,
  ): HTMLElement {
    const doc = this.doc;
    const actions = createEl(doc, 'div', 'mj-tts__actions');

    // Primary action ALWAYS leftmost per MJ UI convention
    if (caps.SupportsVoicePreview && this.options.OnPreviewVoice) {
      actions.appendChild(this.buildPreviewVoiceButton(resolved, 'production', true));
    }

    if (!controlsLocked) {
      const resetBtn = createEl(doc, 'button', 'mj-tts__btn');
      resetBtn.type = 'button';
      resetBtn.setAttribute('data-testid', 'mj-tts-reset-btn');
      resetBtn.appendChild(createIcon(doc, 'fa-solid fa-rotate-left'));
      resetBtn.appendChild(doc.createTextNode('Reset Tuning'));
      resetBtn.addEventListener('click', () => {
        this.emitSettings({
          ...resolved.Effective,
          Speed: DEFAULT_MEDIA_TTS_SPEED,
          Stability: caps.SupportsStability ? DEFAULT_MEDIA_TTS_STABILITY : undefined,
          SimilarityBoost: caps.SupportsSimilarityBoost ? DEFAULT_MEDIA_TTS_SIMILARITY : undefined,
          Style: caps.SupportsStyle ? DEFAULT_MEDIA_TTS_STYLE : undefined,
          UseSpeakerBoost: caps.SupportsSpeakerBoost ? true : undefined,
          Instructions: this.options.BrandKitDefaults?.VoiceTone || undefined,
        });
      });
      actions.appendChild(resetBtn);
    }

    return actions;
  }

  private buildPreviewVoiceButton(
    resolved: ResolvedEffectiveTTSSettings,
    previewKey: string,
    isPrimary: boolean,
    speaker?: MediaSpeakerSpec,
  ): HTMLElement {
    const doc = this.doc;
    const isPlaying = this.options.PreviewingKey === previewKey;
    const btn = createEl(
      doc,
      'button',
      isPrimary ? 'mj-tts__btn mj-tts__btn--primary' : 'mj-tts__btn',
    );
    btn.type = 'button';
    btn.setAttribute(
      'data-testid',
      speaker ? `mj-tts-preview-speaker-${speaker.SpeakerID}` : 'mj-tts-preview-voice-btn',
    );
    btn.appendChild(
      createIcon(doc, isPlaying ? 'fa-solid fa-stop' : 'fa-solid fa-volume-high'),
    );
    btn.appendChild(doc.createTextNode(isPlaying ? 'Stop Preview' : 'Preview Voice'));

    btn.addEventListener('click', () => {
      const speakerModel = speaker
        ? FindCatalogTTSModel(this.options.Models, {
            TTSModelID: speaker.TTSModelID,
            TTSModelName: speaker.TTSModelName,
            TTSVendorID: speaker.TTSVendorID,
            TTSVendorName: speaker.TTSVendorName,
            Provider: speaker.Provider,
          }) ?? resolved.SelectedModel
        : resolved.SelectedModel;
      const voiceId = speaker?.VoiceID || resolved.Effective.VoiceID || '';
      const matchedVoice = speakerModel?.Voices.find(
        (v) => v.VoiceID.toLowerCase() === voiceId.toLowerCase(),
      );
      const speakerVendor = ResolveSelectedTTSVendor(
        speakerModel,
        speaker?.TTSVendorID ?? resolved.Effective.TTSVendorID,
        speaker?.TTSVendorName ?? speaker?.Provider ?? resolved.Effective.TTSVendorName,
      );
      this.options.OnPreviewVoice?.({
        ModelID: speakerModel?.ModelID ?? speaker?.TTSModelID ?? resolved.Effective.TTSModelID,
        ModelName: speakerModel?.ModelName ?? speaker?.TTSModelName ?? resolved.Effective.TTSModelName,
        VendorID: speakerVendor?.VendorID ?? speaker?.TTSVendorID ?? resolved.Effective.TTSVendorID,
        VendorName: speakerVendor?.VendorName ?? speaker?.TTSVendorName ?? speaker?.Provider ?? resolved.Effective.TTSVendorName,
        VoiceID: voiceId,
        VoiceName: matchedVoice?.Name ?? speaker?.VoiceName ?? resolved.Effective.VoiceName,
        Speed: speaker?.SpeakingRate ?? resolved.Effective.Speed,
        Stability: speaker?.Stability ?? resolved.Effective.Stability,
        SimilarityBoost: speaker?.SimilarityBoost ?? resolved.Effective.SimilarityBoost,
        Style: speaker?.Style ?? resolved.Effective.Style,
        UseSpeakerBoost: speaker?.UseSpeakerBoost ?? resolved.Effective.UseSpeakerBoost,
        Instructions: speaker?.Instructions ?? resolved.Effective.Instructions,
        PreviewUrl: matchedVoice?.PreviewUrl,
        ...(speaker ? { SpeakerID: speaker.SpeakerID } : {}),
      });
    });

    return btn;
  }

  private buildMultiSpeakerSection(resolved: ResolvedEffectiveTTSSettings): HTMLElement {
    const doc = this.doc;
    const section = createEl(doc, 'div', 'mj-tts__section');
    section.setAttribute('data-testid', 'mj-tts-multi-speaker-section');

    const activeSpeakers = (this.options.Speakers ?? []).filter((s) => s && !s.DeletedAt);
    const hdr = createEl(doc, 'div', 'mj-tts__label');
    hdr.appendChild(doc.createTextNode('Multi-Speaker Voice Assignments'));
    hdr.appendChild(createEl(doc, 'span', '', `${activeSpeakers.length} speaker${activeSpeakers.length === 1 ? '' : 's'}`));
    section.appendChild(hdr);

    const list = createEl(doc, 'div', 'mj-tts__speakers-list');
    for (const speaker of activeSpeakers) {
      list.appendChild(this.buildSpeakerRow(speaker, resolved, activeSpeakers));
    }
    section.appendChild(list);

    if (!this.options.Readonly) {
      section.appendChild(this.buildAddSpeakerForm(resolved, activeSpeakers));
    }

    return section;
  }

  private buildSpeakerRow(
    speaker: MediaSpeakerSpec,
    resolved: ResolvedEffectiveTTSSettings,
    activeSpeakers: MediaSpeakerSpec[],
  ): HTMLElement {
    const doc = this.doc;
    const row = createEl(doc, 'div', 'mj-tts__speaker-row');
    row.setAttribute('data-testid', `mj-tts-speaker-row-${speaker.SpeakerID}`);

    const idBlock = createEl(doc, 'div', 'mj-tts__speaker-id');
    idBlock.appendChild(createEl(doc, 'span', 'mj-tts__speaker-name', speaker.Name));
    if (speaker.Role) {
      idBlock.appendChild(createEl(doc, 'span', 'mj-tts__speaker-role', speaker.Role));
    }
    row.appendChild(idBlock);

    const models = SortCatalogTTSModels(this.options.Models.filter((m) => m.IsActive));
    const effectiveSpeakerModel =
      FindCatalogTTSModel(models, {
        TTSModelID: speaker.TTSModelID,
        TTSModelName: speaker.TTSModelName,
        TTSVendorID: speaker.TTSVendorID,
        TTSVendorName: speaker.TTSVendorName,
        Provider: speaker.Provider,
      }) ?? resolved.SelectedModel;

    // Per-speaker model selector
    const modelSelect = createEl(doc, 'select', 'mj-tts__select');
    modelSelect.disabled = Boolean(this.options.Readonly);
    modelSelect.setAttribute('aria-label', `TTS Model for ${speaker.Name}`);
    modelSelect.setAttribute('data-testid', `mj-tts-speaker-model-${speaker.SpeakerID}`);

    const inheritOpt = doc.createElement('option');
    inheritOpt.value = '';
    inheritOpt.textContent = `Production (${resolved.SelectedModel?.ModelName ?? 'Default'})`;
    inheritOpt.selected = !speaker.TTSModelID;
    modelSelect.appendChild(inheritOpt);

    for (const model of models) {
      const opt = doc.createElement('option');
      opt.value = model.ModelID;
      opt.textContent = model.ModelName;
      opt.selected = speaker.TTSModelID === model.ModelID;
      modelSelect.appendChild(opt);
    }
    modelSelect.addEventListener('change', () => {
      const isOverride = Boolean(modelSelect.value);
      const chosenModel = isOverride
        ? models.find((m) => m.ModelID === modelSelect.value) ?? resolved.SelectedModel
        : resolved.SelectedModel;
      const vendor = ResolveSelectedTTSVendor(chosenModel);
      const currentValid = chosenModel?.Voices.find(
        (v) => v.VoiceID.toLowerCase() === speaker.VoiceID.toLowerCase(),
      );
      const nextVoice = currentValid ?? chosenModel?.Voices[0];
      this.updateSpeakerInList(activeSpeakers, speaker.SpeakerID, {
        TTSModelID: isOverride ? chosenModel?.ModelID : undefined,
        TTSModelName: isOverride ? chosenModel?.ModelName : undefined,
        TTSVendorID: isOverride ? vendor?.VendorID : undefined,
        TTSVendorName: isOverride ? vendor?.VendorName : undefined,
        Provider: vendor?.VendorName || chosenModel?.ModelName || speaker.Provider,
        ...(nextVoice ? { VoiceID: nextVoice.VoiceID, VoiceName: nextVoice.Name } : {}),
      });
    });
    row.appendChild(modelSelect);

    // Per-speaker voice selector
    const voiceSelect = createEl(doc, 'select', 'mj-tts__select');
    voiceSelect.disabled = Boolean(this.options.Readonly);
    voiceSelect.setAttribute('aria-label', `Voice for ${speaker.Name}`);
    voiceSelect.setAttribute('data-testid', `mj-tts-speaker-voice-${speaker.SpeakerID}`);
    const modelVoices = effectiveSpeakerModel?.Voices ?? [];
    const hasCurrentVoice = modelVoices.some(
      (v) => v.VoiceID.toLowerCase() === speaker.VoiceID.toLowerCase(),
    );
    if (!hasCurrentVoice && speaker.VoiceID) {
      const customOpt = doc.createElement('option');
      customOpt.value = speaker.VoiceID;
      customOpt.textContent = speaker.VoiceName ? `${speaker.VoiceName} (${speaker.VoiceID})` : speaker.VoiceID;
      customOpt.selected = true;
      voiceSelect.appendChild(customOpt);
    }
    for (const voice of modelVoices) {
      const opt = doc.createElement('option');
      opt.value = voice.VoiceID;
      opt.textContent = voice.Style ? `${voice.Name} · ${voice.Style}` : voice.Name;
      opt.selected = voice.VoiceID.toLowerCase() === speaker.VoiceID.toLowerCase();
      voiceSelect.appendChild(opt);
    }
    voiceSelect.addEventListener('change', () => {
      const matched = modelVoices.find((v) => v.VoiceID === voiceSelect.value);
      this.updateSpeakerInList(activeSpeakers, speaker.SpeakerID, {
        VoiceID: voiceSelect.value,
        VoiceName: matched?.Name ?? voiceSelect.value,
      });
    });
    row.appendChild(voiceSelect);

    // Per-speaker speed selector
    const speedInput = createEl(doc, 'input', 'mj-tts__input');
    speedInput.type = 'number';
    speedInput.min = '0.5';
    speedInput.max = '2.0';
    speedInput.step = '0.05';
    speedInput.value = String(speaker.SpeakingRate ?? resolved.Effective.Speed ?? DEFAULT_MEDIA_TTS_SPEED);
    speedInput.disabled = Boolean(this.options.Readonly);
    speedInput.setAttribute('aria-label', `Speed for ${speaker.Name}`);
    speedInput.addEventListener('change', () => {
      const val = Number(speedInput.value);
      if (Number.isFinite(val) && val >= 0.5 && val <= 2.0) {
        this.updateSpeakerInList(activeSpeakers, speaker.SpeakerID, { SpeakingRate: val });
      }
    });
    row.appendChild(speedInput);

    // Row actions (Preview leftmost, Remove on right)
    const rowActions = createEl(doc, 'div', 'mj-tts__actions');
    if (this.options.OnPreviewVoice) {
      rowActions.appendChild(this.buildPreviewVoiceButton(resolved, speaker.SpeakerID, false, speaker));
    }
    if (!this.options.Readonly && activeSpeakers.length > 1) {
      const removeBtn = createEl(doc, 'button', 'mj-tts__btn mj-tts__btn--danger');
      removeBtn.type = 'button';
      removeBtn.title = `Remove ${speaker.Name}`;
      removeBtn.setAttribute('aria-label', `Remove ${speaker.Name}`);
      removeBtn.appendChild(createIcon(doc, 'fa-solid fa-trash'));
      removeBtn.addEventListener('click', () => {
        const nextList = activeSpeakers.filter((s) => s.SpeakerID !== speaker.SpeakerID);
        this.emitSpeakers(nextList);
      });
      rowActions.appendChild(removeBtn);
    }
    row.appendChild(rowActions);

    return row;
  }

  private buildAddSpeakerForm(
    resolved: ResolvedEffectiveTTSSettings,
    activeSpeakers: MediaSpeakerSpec[],
  ): HTMLElement {
    const doc = this.doc;
    const form = createEl(doc, 'div', 'mj-tts__add-speaker');

    const nameInput = createEl(doc, 'input', 'mj-tts__input');
    nameInput.type = 'text';
    nameInput.placeholder = 'New speaker name (e.g., Guest Analyst)';
    nameInput.value = this.draftSpeakerName;
    nameInput.setAttribute('data-testid', 'mj-tts-new-speaker-name');
    nameInput.addEventListener('input', () => {
      this.draftSpeakerName = nameInput.value;
    });

    const roleInput = createEl(doc, 'input', 'mj-tts__input');
    roleInput.type = 'text';
    roleInput.placeholder = 'Role (optional)';
    roleInput.value = this.draftSpeakerRole;
    roleInput.setAttribute('data-testid', 'mj-tts-new-speaker-role');
    roleInput.addEventListener('input', () => {
      this.draftSpeakerRole = roleInput.value;
    });

    // Primary add button leftmost in actions group
    const addBtn = createEl(doc, 'button', 'mj-tts__btn mj-tts__btn--primary');
    addBtn.type = 'button';
    addBtn.setAttribute('data-testid', 'mj-tts-add-speaker-btn');
    addBtn.appendChild(createIcon(doc, 'fa-solid fa-plus'));
    addBtn.appendChild(doc.createTextNode('Add Speaker'));
    addBtn.addEventListener('click', () => {
      const cleanName = this.draftSpeakerName.trim();
      if (!cleanName) return;
      const usedVoiceIds = new Set(activeSpeakers.map((s) => s.VoiceID.toLowerCase()));
      const voices = resolved.SelectedModel?.Voices ?? [];
      const freshVoice = voices.find((v) => !usedVoiceIds.has(v.VoiceID.toLowerCase())) ?? voices[0];
      const speakerId = `spk-${Date.now().toString(36)}`;
      const nextSpeaker: MediaSpeakerSpec = {
        SpeakerID: speakerId,
        Name: cleanName,
        ...(this.draftSpeakerRole.trim() ? { Role: this.draftSpeakerRole.trim() } : { Role: 'Speaker' }),
        Provider: resolved.SelectedVendor?.VendorName || resolved.Effective.TTSVendorName || 'OpenAI',
        VoiceID: freshVoice?.VoiceID || resolved.Effective.VoiceID || 'coral',
        VoiceName: freshVoice?.Name || resolved.Effective.VoiceName,
        TTSModelID: resolved.SelectedModel?.ModelID || resolved.Effective.TTSModelID,
        TTSModelName: resolved.SelectedModel?.ModelName || resolved.Effective.TTSModelName,
        TTSVendorID: resolved.SelectedVendor?.VendorID || resolved.Effective.TTSVendorID,
        TTSVendorName: resolved.SelectedVendor?.VendorName || resolved.Effective.TTSVendorName,
        SpeakingRate: resolved.Effective.Speed ?? DEFAULT_MEDIA_TTS_SPEED,
      };
      this.draftSpeakerName = '';
      this.draftSpeakerRole = '';
      this.emitSpeakers([...activeSpeakers, nextSpeaker]);
    });

    form.appendChild(addBtn);
    form.appendChild(nameInput);
    form.appendChild(roleInput);
    return form;
  }

  private updateSpeakerInList(
    activeSpeakers: MediaSpeakerSpec[],
    speakerId: string,
    patch: Partial<MediaSpeakerSpec>,
  ): void {
    const next = activeSpeakers.map((s) =>
      s.SpeakerID === speakerId ? { ...s, ...patch } : s,
    );
    this.emitSpeakers(next);
  }
}
