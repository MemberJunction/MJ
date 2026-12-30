/**
 * Focused DOM element builders for {@link MJMediaStudioController}.
 * Keeps every builder concise, strictly XSS-safe (`.textContent` only), and zero-framework.
 */

import type { MediaBrandKitPolicyResult } from '../media/brand-kit-policy.js';
import type {
  AudioMediaProjectSpec,
  ImageAspectRatio,
  ImageEditMode,
  ImageMediaProjectSpec,
  ImageOutputFormat,
  ImageStylePreset,
  MediaKind,
  MediaProjectSpec,
  MediaSourceRef,
  MediaVideoFormat,
  VideoMediaProjectSpec,
} from '../media/media-project-spec.js';
import {
  FormatImageRegionAnchorLabel,
  FormatTicksAsTimecode,
  FormatTimelineAnchorLabel,
  GetActiveImageIterations,
  GetMediaKindIcon,
  GetMediaKindLabel,
  IsMediaRecordActive,
  ResolveMediaStudioRenderAction,
  ResolveMediaStudioStatus,
  type MediaBeatStripItem,
  type MediaStudioStatusVariant,
  type MediaImageVariantCard,
  type MediaStudioCommentThread,
  type MediaStudioSuggestionItem,
} from '../media/media-studio-state.js';
import { FormatTTSSelectionSummary, ResolveEffectiveTTSSettings, type MediaTTSModelOption } from '../media/tts-catalog.js';

export const IMAGE_STYLE_PRESETS: readonly ImageStylePreset[] = [
  'photorealistic',
  'editorial',
  'illustration',
  'isometric',
  'product-hero',
  'diagram-visual',
  'custom',
];

export const IMAGE_ASPECT_RATIOS: readonly ImageAspectRatio[] = [
  '16:9',
  '1:1',
  '4:5',
  '9:16',
  '3:2',
  '21:9',
];

export const IMAGE_OUTPUT_FORMATS: readonly ImageOutputFormat[] = ['png', 'webp', 'svg'];

export const IMAGE_EDIT_MODES: readonly { Id: ImageEditMode; Label: string; Icon: string }[] = [
  { Id: 'generate', Label: 'Generate', Icon: 'fa-solid fa-wand-magic-sparkles' },
  { Id: 'variation', Label: 'Variation', Icon: 'fa-solid fa-clone' },
  { Id: 'inpaint', Label: 'Inpaint', Icon: 'fa-solid fa-paintbrush' },
  { Id: 'restyle', Label: 'Restyle', Icon: 'fa-solid fa-palette' },
];

export const VIDEO_BRIEF_FORMATS: readonly MediaVideoFormat[] = ['16:9', '9:16', '1:1'];
export const VIDEO_CAPTION_MODES: readonly VideoMediaProjectSpec['Video']['CaptionsMode'][] = [
  'Burned',
  'Sidecar',
  'None',
];

export const AUDIO_FORMAT_STYLES: readonly NonNullable<
  AudioMediaProjectSpec['Audio']['Brief']['FormatStyle']
>[] = ['briefing', 'executive-summary', 'podcast', 'narration', 'custom'];

/** Creates a DOM element with optional class name and safe `.textContent`. */
export function CreateMsEl<K extends keyof HTMLElementTagNameMap>(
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

/** Creates an aria-hidden Font Awesome icon element. */
export function CreateMsIcon(doc: Document, iconClass: string): HTMLElement {
  const i = doc.createElement('i');
  i.className = iconClass;
  i.setAttribute('aria-hidden', 'true');
  return i;
}

/** Creates a styled Media Studio button with optional icon, variant, and test id. */
export function CreateMsButton(
  doc: Document,
  opts: {
    Label: string;
    Icon?: string;
    Variant?: 'primary' | 'outline' | 'active';
    Small?: boolean;
    Disabled?: boolean;
    TestId?: string;
    OnClick: (ev: MouseEvent) => void;
  },
): HTMLButtonElement {
  const classes = ['ms-btn'];
  if (opts.Variant === 'primary') classes.push('ms-btn--primary');
  if (opts.Variant === 'active') classes.push('ms-btn--active');
  if (opts.Small) classes.push('ms-btn--sm');
  const btn = CreateMsEl(doc, 'button', classes.join(' '));
  btn.type = 'button';
  if (opts.Disabled) btn.disabled = true;
  if (opts.TestId) btn.setAttribute('data-testid', opts.TestId);
  if (opts.Icon) btn.appendChild(CreateMsIcon(doc, opts.Icon));
  btn.appendChild(CreateMsEl(doc, 'span', undefined, opts.Label));
  btn.addEventListener('click', opts.OnClick);
  return btn;
}

/** Builds a labeled `<input>` field wrapped in `.ms-field`. */
export function CreateMsInputField(
  doc: Document,
  opts: {
    Label: string;
    Value: string;
    Type?: 'text' | 'number';
    Placeholder?: string;
    Disabled?: boolean;
    Min?: number;
    Max?: number;
    TestId?: string;
    OnInput: (value: string) => void;
    OnBlur?: () => void;
  },
): HTMLLabelElement {
  const field = CreateMsEl(doc, 'label', 'ms-field');
  field.appendChild(CreateMsEl(doc, 'span', 'ms-field__label', opts.Label));
  const input = CreateMsEl(doc, 'input', 'ms-input');
  input.type = opts.Type ?? 'text';
  input.value = opts.Value;
  if (opts.Placeholder) input.placeholder = opts.Placeholder;
  if (opts.Disabled) input.disabled = true;
  if (opts.Min !== undefined) input.min = String(opts.Min);
  if (opts.Max !== undefined) input.max = String(opts.Max);
  if (opts.TestId) input.setAttribute('data-testid', opts.TestId);
  input.addEventListener('input', () => opts.OnInput(input.value));
  if (opts.OnBlur) input.addEventListener('blur', opts.OnBlur);
  field.appendChild(input);
  return field;
}

/** Builds a labeled `<textarea>` field wrapped in `.ms-field`. */
export function CreateMsTextareaField(
  doc: Document,
  opts: {
    Label: string;
    Value: string;
    Rows?: number;
    Placeholder?: string;
    Disabled?: boolean;
    TestId?: string;
    OnInput: (value: string) => void;
    OnBlur?: () => void;
  },
): HTMLLabelElement {
  const field = CreateMsEl(doc, 'label', 'ms-field');
  field.appendChild(CreateMsEl(doc, 'span', 'ms-field__label', opts.Label));
  const ta = CreateMsEl(doc, 'textarea', 'ms-textarea');
  ta.rows = opts.Rows ?? 2;
  ta.value = opts.Value;
  if (opts.Placeholder) ta.placeholder = opts.Placeholder;
  if (opts.Disabled) ta.disabled = true;
  if (opts.TestId) ta.setAttribute('data-testid', opts.TestId);
  ta.addEventListener('input', () => opts.OnInput(ta.value));
  if (opts.OnBlur) ta.addEventListener('blur', opts.OnBlur);
  field.appendChild(ta);
  return field;
}

/** Builds a labeled `<select>` field wrapped in `.ms-field`. */
export function CreateMsSelectField(
  doc: Document,
  opts: {
    Label: string;
    Value: string;
    Options: readonly { Value: string; Label: string }[];
    Disabled?: boolean;
    TestId?: string;
    OnChange: (value: string) => void;
  },
): HTMLLabelElement {
  const field = CreateMsEl(doc, 'label', 'ms-field');
  field.appendChild(CreateMsEl(doc, 'span', 'ms-field__label', opts.Label));
  const sel = CreateMsEl(doc, 'select', 'ms-select');
  if (opts.Disabled) sel.disabled = true;
  if (opts.TestId) sel.setAttribute('data-testid', opts.TestId);
  for (const opt of opts.Options) {
    const o = doc.createElement('option');
    o.value = opt.Value;
    o.textContent = opt.Label;
    if (opt.Value === opts.Value) o.selected = true;
    sel.appendChild(o);
  }
  sel.addEventListener('change', () => opts.OnChange(sel.value));
  field.appendChild(sel);
  return field;
}

export interface HeaderRenderParams {
  Spec: MediaProjectSpec;
  HasPlayableMedia: boolean;
  IsRendering: boolean;
  StatusLabel?: string | null;
  StatusVariant?: MediaStudioStatusVariant | null;
  Readonly: boolean;
  CanRequestDirectRender: boolean;
  CanJumpToRenderInStudio: boolean;
  ShowOpenInStudioButton: boolean;
  BrandKitBadgeLabel: string;
  BrandKitPolicy: MediaBrandKitPolicyResult | null;
  BrandKitVoiceTone: string | null;
  TTSModels: MediaTTSModelOption[];
  IsSuggestingMode: boolean;
  PendingSuggestionCount: number;
  OnOpenBrandKitPicker: () => void;
  OnRequestRender: () => void;
  OnOpenInStudio: (openCopilot: boolean) => void;
  OnOpenPublishModal: () => void;
  OnOpenSourcePicker: () => void;
  OnToggleSuggesting: () => void;
}

/** Builds the Unified Media Studio Header Bar (Primary Action Button ALWAYS leftmost). */
export function BuildMediaStudioHeader(doc: Document, p: HeaderRenderParams): HTMLElement {
  const header = CreateMsEl(doc, 'header', 'ms-header');
  header.setAttribute('data-testid', 'media-studio-header');

  const identity = CreateMsEl(doc, 'div', 'ms-header__identity');
  const kindPill = CreateMsEl(doc, 'span', 'ms-kind-pill');
  kindPill.setAttribute('data-testid', 'media-studio-kind-badge');
  kindPill.appendChild(CreateMsIcon(doc, GetMediaKindIcon(p.Spec.MediaKind)));
  kindPill.appendChild(CreateMsEl(doc, 'span', undefined, GetMediaKindLabel(p.Spec.MediaKind)));
  identity.appendChild(kindPill);

  const resolved = ResolveMediaStudioStatus(p.Spec, p.HasPlayableMedia, p.IsRendering, p.StatusLabel);
  const statusInfo = {
    Variant: p.StatusVariant ?? resolved.Variant,
    Label: p.StatusLabel?.trim() || resolved.Label,
  };
  const statusEl = CreateMsEl(
    doc,
    'span',
    `ms-status-badge ms-status-badge--${statusInfo.Variant}`,
    statusInfo.Label,
  );
  statusEl.setAttribute('data-testid', 'media-studio-status-badge');
  identity.appendChild(statusEl);

  const bkBtn = CreateMsEl(
    doc,
    'button',
    p.BrandKitPolicy?.Mode === 'selection-required'
      ? 'ms-brand-badge ms-brand-badge--attention'
      : 'ms-brand-badge',
  );
  bkBtn.type = 'button';
  bkBtn.disabled = p.Readonly;
  bkBtn.setAttribute('data-testid', 'media-studio-brand-kit-badge');
  bkBtn.appendChild(CreateMsIcon(doc, 'fa-solid fa-palette'));
  bkBtn.appendChild(CreateMsEl(doc, 'span', undefined, p.BrandKitBadgeLabel));
  bkBtn.addEventListener('click', p.OnOpenBrandKitPicker);
  identity.appendChild(bkBtn);

  if (p.BrandKitVoiceTone) {
    const voicePill = CreateMsEl(doc, 'span', 'ms-voice-pill');
    voicePill.setAttribute('data-testid', 'media-studio-voice-badge');
    voicePill.appendChild(CreateMsIcon(doc, 'fa-solid fa-wave-square'));
    voicePill.appendChild(CreateMsEl(doc, 'span', undefined, p.BrandKitVoiceTone));
    identity.appendChild(voicePill);
  }

  const ttsSettings =
    p.Spec.MediaKind === 'video'
      ? p.Spec.Video.NarrationSettings
      : p.Spec.MediaKind === 'audio'
        ? p.Spec.Audio.NarrationSettings
        : undefined;
  const ttsSummary = ttsSettings ? FormatTTSSelectionSummary(ResolveEffectiveTTSSettings(ttsSettings, null, p.TTSModels)) : null;
  if (ttsSummary) {
    const ttsPill = CreateMsEl(doc, 'span', 'ms-voice-pill');
    ttsPill.setAttribute('data-testid', 'media-studio-tts-model-badge');
    ttsPill.appendChild(CreateMsIcon(doc, 'fa-solid fa-microphone-lines'));
    ttsPill.appendChild(CreateMsEl(doc, 'span', undefined, ttsSummary));
    identity.appendChild(ttsPill);
  }
  header.appendChild(identity);

  const actions = CreateMsEl(doc, 'div', 'ms-header__actions');
  const renderAction = ResolveMediaStudioRenderAction(p.Spec.MediaKind, p.HasPlayableMedia);

  // Primary Action Button ALWAYS Leftmost
  if (!p.Readonly && !p.HasPlayableMedia && p.CanRequestDirectRender) {
    actions.appendChild(
      CreateMsButton(doc, {
        Label: renderAction.Label,
        Icon: renderAction.Icon,
        Variant: 'primary',
        TestId: 'media-studio-header-render-btn',
        OnClick: p.OnRequestRender,
      }),
    );
  } else if (!p.Readonly && !p.HasPlayableMedia && p.CanJumpToRenderInStudio) {
    actions.appendChild(
      CreateMsButton(doc, {
        Label: 'Render in Media Studio',
        Icon: 'fa-solid fa-play',
        Variant: 'primary',
        TestId: 'media-studio-header-render-in-studio-btn',
        OnClick: () => p.OnOpenInStudio(true),
      }),
    );
  }

  if (!p.Readonly) {
    const publishLabel =
      p.Spec.MediaKind === 'image'
        ? 'Publish Image'
        : p.Spec.MediaKind === 'audio'
          ? 'Publish Audio Cut'
          : 'Publish Cut';
    actions.appendChild(
      CreateMsButton(doc, {
        Label: publishLabel,
        Icon: 'fa-solid fa-cloud-arrow-up',
        Variant: p.HasPlayableMedia ? 'primary' : 'outline',
        TestId: 'media-studio-publish-btn',
        OnClick: p.OnOpenPublishModal,
      }),
    );
  }

  if (!p.Readonly && p.HasPlayableMedia && p.CanRequestDirectRender) {
    actions.appendChild(
      CreateMsButton(doc, {
        Label: renderAction.Label,
        Icon: renderAction.Icon,
        Variant: 'outline',
        TestId: 'media-studio-header-render-btn',
        OnClick: p.OnRequestRender,
      }),
    );
  }

  if (!p.Readonly) {
    actions.appendChild(
      CreateMsButton(doc, {
        Label: 'Pull Source',
        Icon: 'fa-solid fa-link',
        Variant: 'outline',
        TestId: 'media-studio-pull-source-btn',
        OnClick: p.OnOpenSourcePicker,
      }),
    );
  }

  const suggestBtn = CreateMsButton(doc, {
    Label: 'Suggesting',
    Icon: 'fa-solid fa-code-compare',
    Variant: p.IsSuggestingMode ? 'primary' : 'outline',
    TestId: 'media-studio-suggest-toggle',
    OnClick: p.OnToggleSuggesting,
  });
  if (p.PendingSuggestionCount > 0) {
    const badge = CreateMsEl(doc, 'span', 'ms-count-badge', String(p.PendingSuggestionCount));
    badge.setAttribute('data-testid', 'media-studio-suggestions-count');
    suggestBtn.appendChild(badge);
  }
  actions.appendChild(suggestBtn);

  if (p.ShowOpenInStudioButton) {
    actions.appendChild(
      CreateMsButton(doc, {
        Label: 'Open in Media Studio',
        Icon: 'fa-solid fa-up-right-from-square',
        Variant: 'outline',
        TestId: 'media-studio-open-in-video-studio-btn',
        OnClick: () => p.OnOpenInStudio(false),
      }),
    );
  }

  header.appendChild(actions);
  return header;
}

/** Builds the Suggesting View pending proposals diff banner. */
export function BuildSuggestionsBanner(
  doc: Document,
  suggestions: readonly MediaStudioSuggestionItem[],
  readonly: boolean,
  onAccept: (s: MediaStudioSuggestionItem) => void,
  onReject: (s: MediaStudioSuggestionItem) => void,
): HTMLElement {
  const sec = CreateMsEl(doc, 'section', 'ms-suggestions-banner');
  sec.setAttribute('data-testid', 'media-studio-suggestions-banner');
  sec.setAttribute('aria-label', 'Pending proposals');

  const hdr = CreateMsEl(doc, 'div', 'ms-suggestions-banner__header');
  hdr.appendChild(CreateMsIcon(doc, 'fa-solid fa-code-compare'));
  const word = suggestions.length === 1 ? 'proposal' : 'proposals';
  hdr.appendChild(
    CreateMsEl(doc, 'strong', undefined, `Suggesting View — ${suggestions.length} pending ${word}`),
  );
  sec.appendChild(hdr);

  const list = CreateMsEl(doc, 'div', 'ms-suggestions-list');
  for (const sug of suggestions) {
    const card = CreateMsEl(doc, 'div', 'ms-suggestion-card');
    card.setAttribute('data-testid', `media-suggestion-${sug.SuggestionID}`);
    const meta = CreateMsEl(doc, 'div', 'ms-suggestion-card__meta');
    meta.appendChild(CreateMsEl(doc, 'span', 'ms-suggestion-card__target', sug.TargetKind));
    meta.appendChild(CreateMsEl(doc, 'span', 'ms-suggestion-card__author', sug.AuthorName));
    if (sug.Rationale) {
      meta.appendChild(CreateMsEl(doc, 'span', 'ms-suggestion-card__rationale', `· ${sug.Rationale}`));
    }
    card.appendChild(meta);

    const diff = CreateMsEl(doc, 'div', 'ms-suggestion-diff');
    if (sug.OriginalValue) {
      diff.appendChild(CreateMsEl(doc, 'div', 'ms-suggestion-diff__del', `− ${sug.OriginalValue}`));
    }
    diff.appendChild(CreateMsEl(doc, 'div', 'ms-suggestion-diff__add', `+ ${sug.ProposedValue}`));
    card.appendChild(diff);

    if (!readonly) {
      const actions = CreateMsEl(doc, 'div', 'ms-suggestion-card__actions');
      actions.appendChild(
        CreateMsButton(doc, {
          Label: 'Accept',
          Variant: 'primary',
          Small: true,
          TestId: `accept-suggestion-${sug.SuggestionID}`,
          OnClick: () => onAccept(sug),
        }),
      );
      actions.appendChild(
        CreateMsButton(doc, {
          Label: 'Dismiss',
          Variant: 'outline',
          Small: true,
          TestId: `reject-suggestion-${sug.SuggestionID}`,
          OnClick: () => onReject(sug),
        }),
      );
      card.appendChild(actions);
    }
    list.appendChild(card);
  }
  sec.appendChild(list);
  return sec;
}

/** Builds the Beat Timeline Strip section. */
export function BuildBeatTimelineSection(
  doc: Document,
  beats: readonly MediaBeatStripItem[],
  selectedBeatId: string | null,
  onSelectBeat: (beatId: string) => void,
): HTMLElement {
  const sec = CreateMsEl(doc, 'section', 'ms-card');
  sec.setAttribute('aria-label', 'Beat timeline strip');
  const hdr = CreateMsEl(doc, 'div', 'ms-card__header');
  const title = CreateMsEl(doc, 'h3', 'ms-card__title');
  title.appendChild(CreateMsIcon(doc, 'fa-solid fa-timeline'));
  title.appendChild(CreateMsEl(doc, 'span', undefined, `Beat Timeline (${beats.length})`));
  hdr.appendChild(title);
  sec.appendChild(hdr);

  const strip = CreateMsEl(doc, 'div', 'ms-beat-strip');
  strip.setAttribute('data-testid', 'media-studio-beat-strip');
  for (const beat of beats) {
    const active = beat.BeatID === selectedBeatId;
    const chip = CreateMsEl(
      doc,
      'button',
      active ? 'ms-beat-chip ms-beat-chip--active' : 'ms-beat-chip',
    );
    chip.type = 'button';
    chip.setAttribute('data-testid', `beat-strip-item-${beat.BeatID}`);
    chip.setAttribute('aria-pressed', String(active));
    const top = CreateMsEl(doc, 'div', 'ms-beat-chip__top');
    top.appendChild(CreateMsEl(doc, 'span', undefined, `#${beat.Index + 1} · ${beat.Timecode}`));
    top.appendChild(CreateMsEl(doc, 'span', undefined, `${beat.DurationSeconds}s`));
    chip.appendChild(top);
    chip.appendChild(CreateMsEl(doc, 'span', 'ms-beat-chip__label', beat.Label));
    if (beat.SlotModuleName) {
      chip.appendChild(CreateMsEl(doc, 'span', 'ms-timecode', beat.SlotModuleName));
    }
    chip.addEventListener('click', () => onSelectBeat(beat.BeatID));
    strip.appendChild(chip);
  }
  sec.appendChild(strip);
  return sec;
}

/** Builds the Image Variant Gallery card. */
export function BuildImageVariantGallery(
  doc: Document,
  cards: readonly MediaImageVariantCard[],
  selectedId: string | null,
  compareId: string | null,
  onSelect: (variantId: string) => void,
  onCompare: (variantId: string) => void,
): HTMLElement {
  const sec = CreateMsEl(doc, 'section', 'ms-card');
  sec.setAttribute('aria-label', 'Variant gallery');
  const hdr = CreateMsEl(doc, 'div', 'ms-card__header');
  const title = CreateMsEl(doc, 'h3', 'ms-card__title');
  title.appendChild(CreateMsIcon(doc, 'fa-solid fa-grid-2'));
  title.appendChild(CreateMsEl(doc, 'span', undefined, `Variant Gallery (${cards.length})`));
  hdr.appendChild(title);
  sec.appendChild(hdr);

  const grid = CreateMsEl(doc, 'div', 'ms-variant-grid');
  grid.setAttribute('data-testid', 'image-variant-gallery');
  for (const item of cards) {
    const isSel = item.Variant.VariantID === selectedId;
    const card = CreateMsEl(
      doc,
      'div',
      isSel ? 'ms-variant-card ms-variant-card--selected' : 'ms-variant-card',
    );
    card.setAttribute('data-testid', `image-variant-card-${item.Variant.VariantID}`);
    card.addEventListener('click', () => onSelect(item.Variant.VariantID));

    if (item.ImageUrl) {
      const img = CreateMsEl(doc, 'img', 'ms-variant-card__thumb');
      img.src = item.ImageUrl;
      img.alt = item.Variant.Label || item.Variant.VariantID;
      card.appendChild(img);
    } else {
      card.appendChild(
        CreateMsEl(
          doc,
          'div',
          'ms-variant-card__thumb',
          `${item.Variant.Width}×${item.Variant.Height} ${item.Variant.Format.toUpperCase()}`,
        ),
      );
    }

    card.appendChild(
      CreateMsEl(doc, 'strong', undefined, item.Variant.Label || item.Variant.VariantID),
    );
    if (cards.length > 1 && !isSel) {
      card.appendChild(
        CreateMsButton(doc, {
          Label: item.Variant.VariantID === compareId ? 'Comparing' : 'Compare',
          Variant: item.Variant.VariantID === compareId ? 'active' : 'outline',
          Small: true,
          TestId: `compare-variant-${item.Variant.VariantID}`,
          OnClick: (ev) => {
            ev.stopPropagation();
            onCompare(item.Variant.VariantID);
          },
        }),
      );
    }
    grid.appendChild(card);
  }
  sec.appendChild(grid);
  return sec;
}

/** Builds the Image Iteration History list. */
export function BuildImageIterationHistory(doc: Document, spec: ImageMediaProjectSpec): HTMLElement {
  const ul = CreateMsEl(doc, 'ul', 'ms-history');
  ul.setAttribute('data-testid', 'image-iteration-history');
  for (const iter of GetActiveImageIterations(spec)) {
    const li = CreateMsEl(doc, 'li', 'ms-history__item');
    li.setAttribute('data-testid', `image-iteration-${iter.IterationID}`);
    li.appendChild(CreateMsEl(doc, 'span', undefined, `${iter.EditMode}: ${iter.Prompt}`));
    li.appendChild(CreateMsEl(doc, 'span', 'ms-timecode', iter.CreatedAt ?? ''));
    ul.appendChild(li);
  }
  return ul;
}

export interface CommentsPanelParams {
  Kind: MediaKind;
  Threads: readonly MediaStudioCommentThread[];
  HighlightedThreadID?: string | null;
  Readonly?: boolean;
  PendingPin: { X: number; Y: number } | null;
  DraftLabel: string;
  DraftBody: string;
  CommentError: string | null;
  OnDraftLabelChange: (v: string) => void;
  OnDraftBodyChange: (v: string) => void;
  OnSubmit: () => void;
  OnResolve: (threadId: string) => void;
  OnFocusAnchor: (thread: MediaStudioCommentThread) => void;
}

/** Builds the Right-Rail Anchored `@Agent` Comments Panel. */
export function BuildCommentsPanel(doc: Document, p: CommentsPanelParams): HTMLElement {
  const sec = CreateMsEl(doc, 'section', 'ms-card ms-comments');
  sec.setAttribute('data-testid', 'media-studio-comments-panel');

  const hdr = CreateMsEl(doc, 'div', 'ms-card__header');
  const title = CreateMsEl(doc, 'h3', 'ms-card__title');
  title.appendChild(CreateMsIcon(doc, 'fa-solid fa-comments'));
  const headingText =
    p.Kind === 'image'
      ? `Region @Agent Comments (${p.Threads.length})`
      : `Timecode @Agent Comments (${p.Threads.length})`;
  title.appendChild(CreateMsEl(doc, 'span', undefined, headingText));
  hdr.appendChild(title);
  sec.appendChild(hdr);

  const composer = CreateMsEl(doc, 'div', 'ms-comment-composer');
  if (p.Kind === 'image' && p.PendingPin) {
    const pinEl = CreateMsEl(
      doc,
      'div',
      'ms-pin-status',
      `Pinned at (${Math.round(p.PendingPin.X * 100)}%, ${Math.round(p.PendingPin.Y * 100)}%)`,
    );
    pinEl.setAttribute('data-testid', 'pending-pin-indicator');
    composer.appendChild(pinEl);
  }

  const labelInput = CreateMsEl(doc, 'input', 'ms-input');
  labelInput.type = 'text';
  labelInput.value = p.DraftLabel;
  labelInput.placeholder =
    p.Kind === 'image' ? 'Pin label (optional)' : 'Quote / cue label (optional)';
  labelInput.setAttribute('data-testid', 'media-comment-label-input');
  labelInput.addEventListener('input', () => p.OnDraftLabelChange(labelInput.value));
  composer.appendChild(labelInput);

  const bodyTa = CreateMsEl(doc, 'textarea', 'ms-textarea');
  bodyTa.rows = 2;
  bodyTa.value = p.DraftBody;
  bodyTa.placeholder = 'Add feedback or mention @Agent to propose a revision...';
  bodyTa.setAttribute('data-testid', 'media-comment-body-input');
  bodyTa.addEventListener('input', () => p.OnDraftBodyChange(bodyTa.value));
  composer.appendChild(bodyTa);

  if (p.CommentError) {
    const err = CreateMsEl(doc, 'div', 'ms-banner ms-banner--error', p.CommentError);
    err.setAttribute('role', 'alert');
    composer.appendChild(err);
  }

  composer.appendChild(
    CreateMsButton(doc, {
      Label: 'Post Comment',
      Icon: 'fa-solid fa-paper-plane',
      Variant: 'primary',
      Small: true,
      TestId: 'media-comment-submit-btn',
      OnClick: p.OnSubmit,
    }),
  );
  sec.appendChild(composer);

  const list = CreateMsEl(doc, 'div', 'ms-comment-list');
  list.setAttribute('data-testid', 'media-comment-list');
  for (const thread of p.Threads) {
    const isHighlighted = Boolean(p.HighlightedThreadID && p.HighlightedThreadID === thread.ThreadID);
    const item = CreateMsEl(
      doc,
      'div',
      isHighlighted ? 'ms-comment-item ms-comment-item--highlighted' : 'ms-comment-item',
    );
    item.setAttribute('data-testid', `media-comment-${thread.ThreadID}`);
    const thHdr = CreateMsEl(doc, 'div', 'ms-comment-item__hdr');
    thHdr.appendChild(CreateMsEl(doc, 'strong', undefined, thread.AuthorName));
    const anchorText =
      thread.Anchor.AnchorType === 'ImageRegion'
        ? FormatImageRegionAnchorLabel(thread.Anchor)
        : FormatTimelineAnchorLabel(thread.Anchor);
    thHdr.appendChild(
      CreateMsButton(doc, {
        Label: anchorText,
        Variant: 'outline',
        Small: true,
        OnClick: () => p.OnFocusAnchor(thread),
      }),
    );
    item.appendChild(thHdr);
    item.appendChild(CreateMsEl(doc, 'p', undefined, thread.Body));
    if (thread.AgentReply) {
      const rep = CreateMsEl(doc, 'div', 'ms-comment-item__reply', thread.AgentReply);
      rep.setAttribute('data-testid', 'media-comment-agent-reply');
      item.appendChild(rep);
    }
    if (thread.AgentError) {
      const err = CreateMsEl(doc, 'div', 'ms-banner ms-banner--error', thread.AgentError);
      err.setAttribute('data-testid', 'media-comment-agent-error');
      item.appendChild(err);
    }
    if (!thread.Resolved) {
      item.appendChild(
        CreateMsButton(doc, {
          Label: 'Resolve',
          Variant: 'outline',
          Small: true,
          TestId: `media-comment-resolve-${thread.ThreadID}`,
          OnClick: () => p.OnResolve(thread.ThreadID),
        }),
      );
    } else {
      const resolvedRow = CreateMsEl(doc, 'div', 'ms-comment-item__hdr');
      resolvedRow.appendChild(CreateMsEl(doc, 'span', 'ms-timecode', 'Resolved'));
      if (!p.Readonly) {
        resolvedRow.appendChild(
          CreateMsButton(doc, {
            Label: 'Reopen',
            Variant: 'outline',
            Small: true,
            TestId: `media-comment-reopen-${thread.ThreadID}`,
            OnClick: () => p.OnResolve(thread.ThreadID),
          }),
        );
      }
      item.appendChild(resolvedRow);
    }
    list.appendChild(item);
  }
  sec.appendChild(list);
  return sec;
}

/** Builds the Right-Rail Linked Sources Panel. */
export function BuildSourcesPanel(
  doc: Document,
  spec: MediaProjectSpec,
  readonly: boolean,
  onRemoveSource?: (sourceId: string) => void,
): HTMLElement {
  const sec = CreateMsEl(doc, 'section', 'ms-card');
  sec.setAttribute('data-testid', 'media-studio-sources-panel');
  const activeSources: MediaSourceRef[] = Object.values(spec.SourcesById).filter((s) =>
    IsMediaRecordActive(s.DeletedAt),
  );

  const hdr = CreateMsEl(doc, 'div', 'ms-card__header');
  const title = CreateMsEl(doc, 'h3', 'ms-card__title');
  title.appendChild(CreateMsIcon(doc, 'fa-solid fa-database'));
  title.appendChild(CreateMsEl(doc, 'span', undefined, `Linked Sources (${activeSources.length})`));
  hdr.appendChild(title);
  sec.appendChild(hdr);

  if (activeSources.length === 0) {
    sec.appendChild(
      CreateMsEl(doc, 'p', 'ms-muted-text', 'No data or artifact sources linked yet.'),
    );
    return sec;
  }

  const list = CreateMsEl(doc, 'div', 'ms-source-list');
  for (const src of activeSources) {
    const item = CreateMsEl(doc, 'div', 'ms-source-item');
    item.setAttribute('data-testid', `media-source-${src.SourceID}`);
    const row = CreateMsEl(doc, 'div', 'ms-comment-item__hdr');
    row.appendChild(CreateMsEl(doc, 'strong', undefined, src.Label || src.SourceID));
    row.appendChild(CreateMsEl(doc, 'span', 'ms-pill', src.Kind));
    item.appendChild(row);
    if (!readonly && onRemoveSource) {
      item.appendChild(
        CreateMsButton(doc, {
          Label: 'Remove',
          Variant: 'outline',
          Small: true,
          OnClick: () => onRemoveSource(src.SourceID),
        }),
      );
    }
    list.appendChild(item);
  }
  sec.appendChild(list);
  return sec;
}

/** Formats audio line start timecode inside the Audio script editor. */
export function FormatAudioLineTimecode(ticks: number): string {
  return FormatTicksAsTimecode(ticks);
}
