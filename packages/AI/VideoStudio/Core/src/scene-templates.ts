/**
 * Optional pure deterministic fast-path template compiler for 16:9 Video Studio scenes (`CompileScene`).
 *
 * The full Video Studio Loop Agent remains the primary creative path for bespoke frontier motion
 * design. `CompileScene` provides an optional zero-LLM, deterministic fast-path for standard
 * `'Title'`, `'Statement'`, `'KpiChart'`, and `'Slide'` scenes in 16:9 video mode with:
 * - Guaranteed readable typography (`MinFontPx >= 18`, scaled to short-edge readability rules)
 * - WCAG AA default theme aligned with `NEUTRAL_EDITORIAL_BRAND_THEME` and bundled `MJ Sans`
 * - Strict 5% 16:9 safe-area framing and zero remote network URLs
 * - Deterministic `window.MJVideo.OnFrame(t)` animation driven by editable `SlottedBeatModuleSpec`s
 */

import {
  ContainsProhibitedMediaDataUri,
  ContainsProhibitedRawHtmlBlob,
  NEUTRAL_EDITORIAL_BRAND_THEME,
} from '@memberjunction/artifacts-core';
import {
  BuildBeatSlotsRuntimeScript,
  MJ_BEAT_SLOTS_SCRIPT_PATH,
} from './slotted-beat-module.js';
import type {
  BeatSlotDefinition,
  BeatSlotValueMap,
  SlottedBeatModuleSpec,
  SlottedBeatTemplateKind,
  VideoFormat,
} from './video-generation-spec.js';

/** Hard lower bound on rendered font size in pixels for 16:9 video mode scene templates. */
export const SCENE_TEMPLATE_MIN_FONT_PX = 18; // Minimum readable video typography floor (18px)

/** Default 16:9 HD width for compiled video scenes (pixels). */
export const SCENE_TEMPLATE_DEFAULT_WIDTH = 1920; // Standard 16:9 Full HD width

/** Default 16:9 HD height for compiled video scenes (pixels). */
export const SCENE_TEMPLATE_DEFAULT_HEIGHT = 1080; // Standard 16:9 Full HD height

/** Default frame rate for compiled video scenes (fps). */
export const SCENE_TEMPLATE_DEFAULT_FPS = 30; // Standard 30fps video render rate

/** Safe-area margin fraction matching RenderWorker `SAFE_AREA_INSETS['16:9']` (5% per edge). */
const SAFE_AREA_FRACTION_16_9 = 0.05; // 5% safe-area inset on all four edges in 16:9 video mode

/** Minimum short-edge font ratio matching RenderWorker `MIN_TEXT_SIZE_SHORT_EDGE_RATIO` (0.025). */
const SHORT_EDGE_MIN_FONT_RATIO = 0.025; // Ensures compiled scenes satisfy RenderWorker DOM readability checks

/** Supported deterministic fast-path scene template kinds. */
export type SceneTemplateKind = 'Title' | 'Statement' | 'KpiChart' | 'Slide';

/** Visual theme tokens applied to compiled scenes (defaults to WCAG AA neutral editorial palette). */
export interface SceneTemplateTheme {
  BackgroundColor: string;
  SurfaceColor: string;
  PrimaryColor: string;
  AccentColor: string;
  TextColor: string;
  MutedTextColor: string;
  HeadingFont: string;
  BodyFont: string;
  PositiveColor: string;
  NegativeColor: string;
}

/** Default WCAG AA scene theme using the render worker's bundled `MJ Sans` font family. */
export const DEFAULT_SCENE_TEMPLATE_THEME: Readonly<SceneTemplateTheme> = Object.freeze({
  BackgroundColor: NEUTRAL_EDITORIAL_BRAND_THEME.BackgroundColor,
  SurfaceColor: NEUTRAL_EDITORIAL_BRAND_THEME.SurfaceColor,
  PrimaryColor: NEUTRAL_EDITORIAL_BRAND_THEME.PrimaryColor,
  AccentColor: NEUTRAL_EDITORIAL_BRAND_THEME.AccentColor,
  TextColor: NEUTRAL_EDITORIAL_BRAND_THEME.TextColor,
  MutedTextColor: NEUTRAL_EDITORIAL_BRAND_THEME.MutedTextColor,
  HeadingFont: 'MJ Sans, sans-serif',
  BodyFont: 'MJ Sans, sans-serif',
  PositiveColor: '#15803D',
  NegativeColor: '#B91C1C',
});

/** Common timeline fields shared by every deterministic fast-path scene input. */
export interface SceneTemplateBaseInput {
  /** Owning beat key (`VideoBeat.Key` / `MediaBeatSpec.BeatID`). */
  BeatKey: string;
  /** Beat start timestamp in seconds on the master timeline (`>= 0`). */
  StartSeconds: number;
  /** Beat end timestamp in seconds on the master timeline (`> StartSeconds`). */
  EndSeconds: number;
}

/** Opener or chapter cover scene (`Kind: 'Title'`). */
export interface TitleSceneInput extends SceneTemplateBaseInput {
  Kind: 'Title';
  Eyebrow?: string;
  Headline: string;
  Subtitle?: string;
  BrandMarkText?: string;
  FooterText?: string;
}

/** High-impact editorial thesis or quote scene (`Kind: 'Statement'`). */
export interface StatementSceneInput extends SceneTemplateBaseInput {
  Kind: 'Statement';
  Eyebrow?: string;
  Statement: string;
  Attribution?: string;
  SupportingNote?: string;
}

/** Single categorical/time-series point rendered in a `KpiChart` scene. */
export interface KpiChartSeriesPoint {
  Label: string;
  Value: number;
}

/** Metric callout paired with a deterministic animated SVG chart (`Kind: 'KpiChart'`). */
export interface KpiChartSceneInput extends SceneTemplateBaseInput {
  Kind: 'KpiChart';
  Title: string;
  KpiLabel: string;
  KpiValue: string;
  KpiDelta?: string;
  KpiDeltaDirection?: 'positive' | 'negative' | 'neutral';
  /** Optional `VideoDataBinding.Key` attached as `data-mj-bound` on the KPI readout. */
  BindingKey?: string;
  ChartType?: 'bar' | 'line';
  Series?: KpiChartSeriesPoint[];
  SourceNote?: string;
}

/** Structured bullet & callout slide scene (`Kind: 'Slide'`). */
export interface SlideSceneInput extends SceneTemplateBaseInput {
  Kind: 'Slide';
  Eyebrow?: string;
  Title: string;
  Bullets: string[];
  CalloutTitle?: string;
  CalloutBody?: string;
  FooterText?: string;
}

/** Discriminated input accepted by {@link CompileScene}. */
export type SceneTemplateInput =
  | TitleSceneInput
  | StatementSceneInput
  | KpiChartSceneInput
  | SlideSceneInput;

/** Options controlling geometry, font floor, and theme in {@link CompileScene}. */
export interface CompileSceneOptions {
  /** Target aspect format (defaults to `'16:9'`; fast-path templates target 16:9 video mode). */
  Format?: VideoFormat;
  /** Frame width in pixels (defaults to `1920`). */
  Width?: number;
  /** Frame height in pixels (defaults to `1080`). */
  Height?: number;
  /** Target frames per second (defaults to `30`). */
  Fps?: number;
  /** Minimum font size floor in pixels (must be `>= 18`). */
  MinFontPx?: number;
  /** Optional theme overrides merged over {@link DEFAULT_SCENE_TEMPLATE_THEME}. */
  Theme?: Partial<SceneTemplateTheme>;
  /** Optional explicit `SlottedBeatModuleSpec.ModuleID`. */
  ModuleID?: string;
}

/** Compiled deterministic scene bundle returned by {@link CompileScene}. */
export interface CompiledSceneOutput {
  Kind: SceneTemplateKind;
  BeatKey: string;
  Format: VideoFormat;
  Width: number;
  Height: number;
  Fps: number;
  StartSeconds: number;
  EndSeconds: number;
  DurationSeconds: number;
  /** Smallest rendered font size in pixels across all text roles (guaranteed `>= 18`). */
  MinFontPx: number;
  /** Entry HTML path for standalone rendering (`index.html`). */
  EntryFile: string;
  /** Per-beat slotted module file path (`beats/<beatKey>.js`). */
  ModuleFile: string;
  /** Complete self-contained text files (`index.html`, `beats/<beatKey>.js`, `mj/beat-slots.js`). */
  Files: Record<string, string>;
  /** Declarative slotted module contract exposing editable copy/KPI/color slots. */
  SlottedModule: SlottedBeatModuleSpec;
}

/** Compiled multi-beat fast-path video bundle returned by {@link CompileSceneSequence}. */
export interface CompiledSceneSequenceOutput {
  Format: VideoFormat;
  Width: number;
  Height: number;
  Fps: number;
  DurationSeconds: number;
  MinFontPx: number;
  EntryFile: string;
  Files: Record<string, string>;
  SlottedModulesById: Record<string, SlottedBeatModuleSpec>;
}

interface TypographyScale {
  CaptionPx: number;
  BodyPx: number;
  SubheadPx: number;
  HeadlinePx: number;
  HeroMetricPx: number;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeJsonScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function sanitizeKeySlug(key: string): string {
  const raw = key
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-');
  let start = 0;
  while (start < raw.length && raw.charCodeAt(start) === 45) {
    start++;
  }
  let end = raw.length;
  while (end > start && raw.charCodeAt(end - 1) === 45) {
    end--;
  }
  return raw.slice(start, end) || 'beat';
}

function allocateUniqueSlug(baseSlug: string, seenSlugs: Set<string>): string {
  if (!seenSlugs.has(baseSlug)) {
    seenSlugs.add(baseSlug);
    return baseSlug;
  }
  let suffix = 2;
  while (seenSlugs.has(`${baseSlug}-${suffix}`)) {
    suffix++;
  }
  const uniqueSlug = `${baseSlug}-${suffix}`;
  seenSlugs.add(uniqueSlug);
  return uniqueSlug;
}

function assertSafeText(label: string, value: string | undefined): void {
  if (typeof value !== 'string') {
    return;
  }
  if (ContainsProhibitedMediaDataUri(value)) {
    throw new Error(`CompileScene rejected inline base64 media data URI in ${label}.`);
  }
  if (ContainsProhibitedRawHtmlBlob(value)) {
    throw new Error(`CompileScene rejected raw HTML/SVG markup in ${label}.`);
  }
}

function resolveCompileGeometry(options?: CompileSceneOptions): {
  Format: VideoFormat;
  Width: number;
  Height: number;
  Fps: number;
  MinFontPx: number;
  Theme: SceneTemplateTheme;
} {
  const format = options?.Format ?? '16:9';
  if (format !== '16:9') {
    throw new Error(`CompileScene fast-path supports '16:9' video mode (received '${format}').`);
  }
  const width = Math.trunc(options?.Width ?? SCENE_TEMPLATE_DEFAULT_WIDTH);
  const height = Math.trunc(options?.Height ?? SCENE_TEMPLATE_DEFAULT_HEIGHT);
  const fps = Math.trunc(options?.Fps ?? SCENE_TEMPLATE_DEFAULT_FPS);
  if (!Number.isFinite(width) || width < 320 || !Number.isFinite(height) || height < 180) {
    throw new Error(`CompileScene received invalid 16:9 dimensions ${width}x${height}.`);
  }
  if (!Number.isFinite(fps) || fps <= 0) {
    throw new Error(`CompileScene received invalid Fps (${fps}).`);
  }
  if (options?.MinFontPx !== undefined && (!Number.isFinite(options.MinFontPx) || options.MinFontPx < SCENE_TEMPLATE_MIN_FONT_PX)) {
    throw new Error(
      `CompileScene requires MinFontPx >= ${SCENE_TEMPLATE_MIN_FONT_PX} in 16:9 video mode (received ${options.MinFontPx}).`,
    );
  }
  const shortEdgeFloor = Math.ceil(Math.min(width, height) * SHORT_EDGE_MIN_FONT_RATIO);
  const minFontPx = Math.max(SCENE_TEMPLATE_MIN_FONT_PX, options?.MinFontPx ?? SCENE_TEMPLATE_MIN_FONT_PX, shortEdgeFloor);
  const theme: SceneTemplateTheme = {
    ...DEFAULT_SCENE_TEMPLATE_THEME,
    ...(options?.Theme ?? {}),
  };
  return { Format: format, Width: width, Height: height, Fps: fps, MinFontPx: minFontPx, Theme: theme };
}

function computeTypographyScale(minFontPx: number, height: number): TypographyScale {
  const scaleFactor = height / SCENE_TEMPLATE_DEFAULT_HEIGHT;
  const captionPx = Math.max(minFontPx, Math.round(28 * scaleFactor));
  const bodyPx = Math.max(captionPx + 2, Math.round(34 * scaleFactor));
  const subheadPx = Math.max(bodyPx + 4, Math.round(40 * scaleFactor));
  const headlinePx = Math.max(subheadPx + 12, Math.round(72 * scaleFactor));
  const heroMetricPx = Math.max(headlinePx + 12, Math.round(96 * scaleFactor));
  return {
    CaptionPx: captionPx,
    BodyPx: bodyPx,
    SubheadPx: subheadPx,
    HeadlinePx: headlinePx,
    HeroMetricPx: heroMetricPx,
  };
}

function validateSceneInput(input: SceneTemplateInput): void {
  if (!input.BeatKey || !input.BeatKey.trim()) {
    throw new Error('CompileScene requires a non-empty BeatKey.');
  }
  if (!Number.isFinite(input.StartSeconds) || input.StartSeconds < 0) {
    throw new Error(`CompileScene requires finite StartSeconds >= 0 (received ${input.StartSeconds}).`);
  }
  if (!Number.isFinite(input.EndSeconds) || input.EndSeconds <= input.StartSeconds) {
    throw new Error(
      `CompileScene requires EndSeconds > StartSeconds (received ${input.StartSeconds}..${input.EndSeconds}).`,
    );
  }

  switch (input.Kind) {
    case 'Title':
      if (!input.Headline?.trim()) throw new Error('Title scene requires a non-empty Headline.');
      assertSafeText('Title.Eyebrow', input.Eyebrow);
      assertSafeText('Title.Headline', input.Headline);
      assertSafeText('Title.Subtitle', input.Subtitle);
      assertSafeText('Title.BrandMarkText', input.BrandMarkText);
      assertSafeText('Title.FooterText', input.FooterText);
      break;
    case 'Statement':
      if (!input.Statement?.trim()) throw new Error('Statement scene requires a non-empty Statement.');
      assertSafeText('Statement.Eyebrow', input.Eyebrow);
      assertSafeText('Statement.Statement', input.Statement);
      assertSafeText('Statement.Attribution', input.Attribution);
      assertSafeText('Statement.SupportingNote', input.SupportingNote);
      break;
    case 'KpiChart':
      if (!input.Title?.trim()) throw new Error('KpiChart scene requires a non-empty Title.');
      if (!input.KpiLabel?.trim()) throw new Error('KpiChart scene requires a non-empty KpiLabel.');
      if (!input.KpiValue?.trim()) throw new Error('KpiChart scene requires a non-empty KpiValue.');
      assertSafeText('KpiChart.Title', input.Title);
      assertSafeText('KpiChart.KpiLabel', input.KpiLabel);
      assertSafeText('KpiChart.KpiValue', input.KpiValue);
      assertSafeText('KpiChart.KpiDelta', input.KpiDelta);
      assertSafeText('KpiChart.SourceNote', input.SourceNote);
      for (const pt of input.Series ?? []) {
        assertSafeText('KpiChart.Series.Label', pt.Label);
      }
      break;
    case 'Slide':
      if (!input.Title?.trim()) throw new Error('Slide scene requires a non-empty Title.');
      if (!Array.isArray(input.Bullets) || input.Bullets.length === 0) {
        throw new Error('Slide scene requires at least one bullet item.');
      }
      assertSafeText('Slide.Eyebrow', input.Eyebrow);
      assertSafeText('Slide.Title', input.Title);
      for (const bullet of input.Bullets) {
        assertSafeText('Slide.Bullets', bullet);
      }
      assertSafeText('Slide.CalloutTitle', input.CalloutTitle);
      assertSafeText('Slide.CalloutBody', input.CalloutBody);
      assertSafeText('Slide.FooterText', input.FooterText);
      break;
    default: {
      const unknownKind: never = input;
      throw new Error(`Unsupported CompileScene kind: ${String((unknownKind as { Kind?: string }).Kind)}`);
    }
  }
}

function mapTemplateKind(kind: SceneTemplateKind): SlottedBeatTemplateKind {
  switch (kind) {
    case 'Title':
      return 'title';
    case 'Statement':
      return 'statement';
    case 'KpiChart':
      return 'kpi-chart';
    case 'Slide':
      return 'slide';
  }
}

function buildSlottedModuleSpec(
  input: SceneTemplateInput,
  moduleId: string,
  moduleFile: string,
  theme: SceneTemplateTheme,
): SlottedBeatModuleSpec {
  const templateKind = mapTemplateKind(input.Kind);
  let schema: BeatSlotDefinition[];
  let values: BeatSlotValueMap;

  switch (input.Kind) {
    case 'Title':
      schema = [
        { Key: 'eyebrow', Label: 'Eyebrow', Type: 'text', DefaultValue: '' },
        { Key: 'headline', Label: 'Headline', Type: 'text', Required: true },
        { Key: 'subtitle', Label: 'Subtitle', Type: 'text', DefaultValue: '' },
        { Key: 'brandMarkText', Label: 'Brand Mark', Type: 'text', DefaultValue: '' },
        { Key: 'footerText', Label: 'Footer', Type: 'text', DefaultValue: '' },
        { Key: 'accentColor', Label: 'Accent Color', Type: 'color', DefaultValue: theme.AccentColor },
      ];
      values = {
        eyebrow: input.Eyebrow ?? '',
        headline: input.Headline,
        subtitle: input.Subtitle ?? '',
        brandMarkText: input.BrandMarkText ?? '',
        footerText: input.FooterText ?? '',
        accentColor: theme.AccentColor,
      };
      break;

    case 'Statement':
      schema = [
        { Key: 'eyebrow', Label: 'Eyebrow', Type: 'text', DefaultValue: '' },
        { Key: 'statement', Label: 'Statement', Type: 'text', Required: true },
        { Key: 'attribution', Label: 'Attribution', Type: 'text', DefaultValue: '' },
        { Key: 'supportingNote', Label: 'Supporting Note', Type: 'text', DefaultValue: '' },
        { Key: 'accentColor', Label: 'Accent Color', Type: 'color', DefaultValue: theme.PrimaryColor },
      ];
      values = {
        eyebrow: input.Eyebrow ?? '',
        statement: input.Statement,
        attribution: input.Attribution ?? '',
        supportingNote: input.SupportingNote ?? '',
        accentColor: theme.PrimaryColor,
      };
      break;

    case 'KpiChart':
      schema = [
        { Key: 'title', Label: 'Scene Title', Type: 'text', Required: true },
        { Key: 'kpiLabel', Label: 'KPI Label', Type: 'text', Required: true },
        { Key: 'kpiValue', Label: 'KPI Value', Type: 'text', Required: true },
        { Key: 'kpiDelta', Label: 'KPI Delta', Type: 'text', DefaultValue: '' },
        {
          Key: 'kpiDeltaDirection',
          Label: 'Delta Direction',
          Type: 'enum',
          AllowedValues: ['positive', 'negative', 'neutral'],
          DefaultValue: 'neutral',
        },
        { Key: 'chartType', Label: 'Chart Type', Type: 'enum', AllowedValues: ['bar', 'line'], DefaultValue: 'bar' },
        { Key: 'sourceNote', Label: 'Source Note', Type: 'text', DefaultValue: '' },
        { Key: 'accentColor', Label: 'Accent Color', Type: 'color', DefaultValue: theme.PrimaryColor },
      ];
      values = {
        title: input.Title,
        kpiLabel: input.KpiLabel,
        kpiValue: input.KpiValue,
        kpiDelta: input.KpiDelta ?? '',
        kpiDeltaDirection: input.KpiDeltaDirection ?? 'neutral',
        chartType: input.ChartType ?? 'bar',
        sourceNote: input.SourceNote ?? '',
        accentColor: theme.PrimaryColor,
      };
      break;

    case 'Slide':
      schema = [
        { Key: 'eyebrow', Label: 'Eyebrow', Type: 'text', DefaultValue: '' },
        { Key: 'title', Label: 'Slide Title', Type: 'text', Required: true },
        { Key: 'bullets', Label: 'Bullet Points', Type: 'text', Required: true },
        { Key: 'calloutTitle', Label: 'Callout Title', Type: 'text', DefaultValue: '' },
        { Key: 'calloutBody', Label: 'Callout Body', Type: 'text', DefaultValue: '' },
        { Key: 'footerText', Label: 'Footer', Type: 'text', DefaultValue: '' },
        { Key: 'accentColor', Label: 'Accent Color', Type: 'color', DefaultValue: theme.AccentColor },
      ];
      values = {
        eyebrow: input.Eyebrow ?? '',
        title: input.Title,
        bullets: input.Bullets.join('\n'),
        calloutTitle: input.CalloutTitle ?? '',
        calloutBody: input.CalloutBody ?? '',
        footerText: input.FooterText ?? '',
        accentColor: theme.AccentColor,
      };
      break;
  }

  return {
    ModuleID: moduleId,
    BeatKey: input.BeatKey,
    Name: `${input.Kind} — ${input.BeatKey}`,
    Description: `Deterministic ${input.Kind} fast-path scene module driven by MJVideo.OnFrame(t).`,
    RuntimeHook: 'MJVideo.OnFrame',
    TemplateKind: templateKind,
    SlotSchema: schema,
    SlotValues: values,
    EntryFile: moduleFile,
  };
}

function buildSceneBodyMarkup(input: SceneTemplateInput, beatSlug: string): string {
  switch (input.Kind) {
    case 'Title':
      return [
        `<section class="mj-scene mj-scene-title" data-beat-key="${escapeHtml(input.BeatKey)}" id="scene-${beatSlug}">`,
        '  <div class="mj-accent-bar"></div>',
        `  <div class="mj-eyebrow" data-mj-slot="eyebrow">${escapeHtml(input.Eyebrow ?? '')}</div>`,
        `  <h1 class="mj-headline" data-mj-slot="headline">${escapeHtml(input.Headline)}</h1>`,
        `  <p class="mj-subhead" data-mj-slot="subtitle">${escapeHtml(input.Subtitle ?? '')}</p>`,
        '  <div class="mj-footer-row">',
        `    <span class="mj-brand-mark" data-mj-slot="brandMarkText">${escapeHtml(input.BrandMarkText ?? '')}</span>`,
        `    <span class="mj-caption" data-mj-slot="footerText">${escapeHtml(input.FooterText ?? '')}</span>`,
        '  </div>',
        '</section>',
      ].join('\n');

    case 'Statement':
      return [
        `<section class="mj-scene mj-scene-statement" data-beat-key="${escapeHtml(input.BeatKey)}" id="scene-${beatSlug}">`,
        `  <div class="mj-eyebrow" data-mj-slot="eyebrow">${escapeHtml(input.Eyebrow ?? '')}</div>`,
        `  <blockquote class="mj-statement" data-mj-slot="statement">${escapeHtml(input.Statement)}</blockquote>`,
        `  <div class="mj-attribution" data-mj-slot="attribution">${escapeHtml(input.Attribution ?? '')}</div>`,
        `  <p class="mj-caption" data-mj-slot="supportingNote">${escapeHtml(input.SupportingNote ?? '')}</p>`,
        '</section>',
      ].join('\n');

    case 'KpiChart': {
      const boundAttr = input.BindingKey ? ` data-mj-bound="${escapeHtml(input.BindingKey)}"` : '';
      const deltaDir = input.KpiDeltaDirection ?? 'neutral';
      const deltaClass =
        deltaDir === 'positive'
          ? 'mj-delta-pos'
          : deltaDir === 'negative'
            ? 'mj-delta-neg'
            : 'mj-delta-neutral';
      return [
        `<section class="mj-scene mj-scene-kpi" data-beat-key="${escapeHtml(input.BeatKey)}" id="scene-${beatSlug}">`,
        `  <h2 class="mj-slide-title" data-mj-slot="title">${escapeHtml(input.Title)}</h2>`,
        '  <div class="mj-kpi-grid">',
        '    <div class="mj-kpi-card">',
        `      <div class="mj-caption" data-mj-slot="kpiLabel">${escapeHtml(input.KpiLabel)}</div>`,
        `      <div class="mj-hero-metric" data-mj-slot="kpiValue"${boundAttr}>${escapeHtml(input.KpiValue)}</div>`,
        `      <div class="mj-delta ${deltaClass}" data-mj-slot="kpiDelta" data-mj-delta-direction="${deltaDir}">${escapeHtml(input.KpiDelta ?? '')}</div>`,
        '    </div>',
        `    <div class="mj-chart-host" id="chart-${beatSlug}" aria-label="KPI Chart"></div>`,
        '  </div>',
        `  <div class="mj-caption mj-source-note" data-mj-slot="sourceNote">${escapeHtml(input.SourceNote ?? '')}</div>`,
        '</section>',
      ].join('\n');
    }

    case 'Slide': {
      const bulletItems = input.Bullets.map((b) => `<li class="mj-bullet-item">${escapeHtml(b)}</li>`).join('');
      return [
        `<section class="mj-scene mj-scene-slide" data-beat-key="${escapeHtml(input.BeatKey)}" id="scene-${beatSlug}">`,
        `  <div class="mj-eyebrow" data-mj-slot="eyebrow">${escapeHtml(input.Eyebrow ?? '')}</div>`,
        `  <h2 class="mj-slide-title" data-mj-slot="title">${escapeHtml(input.Title)}</h2>`,
        '  <div class="mj-slide-columns">',
        `    <ul class="mj-bullets" data-mj-slot="bullets">${bulletItems}</ul>`,
        '    <aside class="mj-callout-card">',
        `      <div class="mj-callout-title" data-mj-slot="calloutTitle">${escapeHtml(input.CalloutTitle ?? '')}</div>`,
        `      <p class="mj-body" data-mj-slot="calloutBody">${escapeHtml(input.CalloutBody ?? '')}</p>`,
        '    </aside>',
        '  </div>',
        `  <div class="mj-caption mj-source-note" data-mj-slot="footerText">${escapeHtml(input.FooterText ?? '')}</div>`,
        '</section>',
      ].join('\n');
    }
  }
}

function buildBeatOnFrameModuleJs(
  input: SceneTemplateInput,
  moduleSpec: SlottedBeatModuleSpec,
  beatSlug: string,
  theme: SceneTemplateTheme,
): string {
  const seriesJson = escapeJsonScript(input.Kind === 'KpiChart' ? (input.Series ?? []) : []);
  const slotValuesJson = escapeJsonScript(moduleSpec.SlotValues);

  return [
    '(function(w) {',
    '  "use strict";',
    `  var MODULE_ID = ${JSON.stringify(moduleSpec.ModuleID)};`,
    `  var BEAT_KEY = ${JSON.stringify(input.BeatKey)};`,
    `  var SCENE_KIND = ${JSON.stringify(input.Kind)};`,
    `  var START_SEC = ${input.StartSeconds};`,
    `  var END_SEC = ${input.EndSeconds};`,
    `  var SERIES = ${seriesJson};`,
    `  var DEFAULT_SLOTS = /*__MJ_SLOT_VALUES_START__*/${slotValuesJson}/*__MJ_SLOT_VALUES_END__*/;`,
    `  var PRIMARY_COLOR = ${JSON.stringify(theme.PrimaryColor)};`,
    `  var TEXT_COLOR = ${JSON.stringify(theme.TextColor)};`,
    `  var MUTED_COLOR = ${JSON.stringify(theme.MutedTextColor)};`,
    '  function readSlot(key) {',
    '    if (typeof w.mjSlot === "function") {',
    '      var live = w.mjSlot(MODULE_ID, key, undefined);',
    '      if (live !== undefined) return live;',
    '      var byBeat = w.mjSlot(BEAT_KEY, key, undefined);',
    '      if (byBeat !== undefined) return byBeat;',
    '    }',
    '    return DEFAULT_SLOTS[key];',
    '  }',
    '  function easeOutCubic(p) {',
    '    var c = p < 0 ? 0 : p > 1 ? 1 : p;',
    '    var inv = 1 - c;',
    '    return 1 - inv * inv * inv;',
    '  }',
    '  function renderKpiSvg(host, progress, accent, chartType) {',
    '    if (!host || !Array.isArray(SERIES) || SERIES.length === 0) return;',
    '    var svgW = 860, svgH = 420, padL = 56, padB = 64, padT = 28, padR = 24;',
    '    var chartW = svgW - padL - padR;',
    '    var chartH = svgH - padT - padB;',
    '    var baseY = padT + chartH;',
    '    var maxVal = 1;',
    '    for (var i = 0; i < SERIES.length; i++) {',
    '      if (SERIES[i].Value > maxVal) maxVal = SERIES[i].Value;',
    '    }',
    '    var mode = chartType === "line" ? "line" : "bar";',
    '    var parts = ["<svg xmlns=\\"http://www.w3.org/2000/svg\\" data-chart-type=\\"" + mode + "\\" viewBox=\\"0 0 " + svgW + " " + svgH + "\\" width=\\"100%\\" height=\\"100%\\">"];',
    '    parts.push("<line x1=\\"" + padL + "\\" y1=\\"" + baseY + "\\" x2=\\"" + (svgW - padR) + "\\" y2=\\"" + baseY + "\\" stroke=\\"" + MUTED_COLOR + "\\" stroke-width=\\"2\\"/>");',
    '    if (mode === "line") {',
    '      var stepX = SERIES.length > 1 ? chartW / (SERIES.length - 1) : 0;',
    '      var pts = [];',
    '      var coords = [];',
    '      for (var k = 0; k < SERIES.length; k++) {',
    '        var lpt = SERIES[k];',
    '        var lh = Math.max(4, (Math.max(0, lpt.Value) / maxVal) * chartH * progress);',
    '        var cx = SERIES.length > 1 ? padL + k * stepX : padL + chartW / 2;',
    '        var cy = baseY - lh;',
    '        coords.push({ x: cx, y: cy, label: lpt.Label });',
    '        pts.push(cx.toFixed(1) + "," + cy.toFixed(1));',
    '      }',
    '      if (coords.length >= 2) {',
    '        var areaPts = [coords[0].x.toFixed(1) + "," + baseY].concat(pts, [coords[coords.length - 1].x.toFixed(1) + "," + baseY]).join(" ");',
    '        parts.push("<polygon points=\\"" + areaPts + "\\" fill=\\"" + accent + "\\" fill-opacity=\\"0.14\\"/>");',
    '        parts.push("<polyline fill=\\"none\\" stroke=\\"" + accent + "\\" stroke-width=\\"6\\" stroke-linecap=\\"round\\" stroke-linejoin=\\"round\\" points=\\"" + pts.join(" ") + "\\"/>");',
    '      }',
    '      for (var m = 0; m < coords.length; m++) {',
    '        parts.push("<circle cx=\\"" + coords[m].x.toFixed(1) + "\\" cy=\\"" + coords[m].y.toFixed(1) + "\\" r=\\"9\\" fill=\\"" + accent + "\\"/>");',
    '        parts.push("<text x=\\"" + coords[m].x.toFixed(1) + "\\" y=\\"" + (baseY + 38) + "\\" text-anchor=\\"middle\\" fill=\\"" + TEXT_COLOR + "\\" font-size=\\"28\\" font-family=\\"MJ Sans, sans-serif\\">" + String(coords[m].label).replace(/[<>&]/g, "") + "</text>");',
    '      }',
    '    } else {',
    '      var slotW = chartW / SERIES.length;',
    '      var barW = Math.max(24, slotW * 0.56);',
    '      for (var j = 0; j < SERIES.length; j++) {',
    '        var pt = SERIES[j];',
    '        var h = Math.max(4, (Math.max(0, pt.Value) / maxVal) * chartH * progress);',
    '        var x = padL + j * slotW + (slotW - barW) / 2;',
    '        var y = baseY - h;',
    '        parts.push("<rect x=\\"" + x.toFixed(1) + "\\" y=\\"" + y.toFixed(1) + "\\" width=\\"" + barW.toFixed(1) + "\\" height=\\"" + h.toFixed(1) + "\\" rx=\\"8\\" fill=\\"" + accent + "\\"/>");',
    '        parts.push("<text x=\\"" + (x + barW / 2).toFixed(1) + "\\" y=\\"" + (baseY + 38) + "\\" text-anchor=\\"middle\\" fill=\\"" + TEXT_COLOR + "\\" font-size=\\"28\\" font-family=\\"MJ Sans, sans-serif\\">" + String(pt.Label).replace(/[<>&]/g, "") + "</text>");',
    '      }',
    '    }',
    '    parts.push("</svg>");',
    '    host.innerHTML = parts.join("");',
    '  }',
    '  function applySlots(el) {',
    '    var nodes = el.querySelectorAll("[data-mj-slot]");',
    '    for (var i = 0; i < nodes.length; i++) {',
    '      var node = nodes[i];',
    '      var slotKey = node.getAttribute("data-mj-slot");',
    '      var val = readSlot(slotKey);',
    '      if (val === undefined || val === null) continue;',
    '      if (slotKey === "bullets" && node.tagName === "UL") {',
    '        var lines = String(val).split(/\\r?\\n/).filter(function(s) { return s.trim().length > 0; });',
    '        node.innerHTML = "";',
    '        for (var k = 0; k < lines.length; k++) {',
    '          var li = w.document.createElement("li");',
    '          li.className = "mj-bullet-item";',
    '          li.textContent = lines[k];',
    '          node.appendChild(li);',
    '        }',
    '      } else {',
    '        node.textContent = String(val);',
    '      }',
    '    }',
    '    if (SCENE_KIND === "KpiChart") {',
    '      var deltaEl = el.querySelector("[data-mj-slot=\\"kpiDelta\\"]");',
    '      if (deltaEl) {',
    '        var rawDir = String(readSlot("kpiDeltaDirection") || "neutral").toLowerCase();',
    '        var normDir = rawDir === "positive" || rawDir === "negative" ? rawDir : "neutral";',
    '        var dirClass = normDir === "positive" ? "mj-delta-pos" : normDir === "negative" ? "mj-delta-neg" : "mj-delta-neutral";',
    '        deltaEl.className = "mj-delta " + dirClass;',
    '        deltaEl.setAttribute("data-mj-delta-direction", normDir);',
    '      }',
    '    }',
    '    var accent = readSlot("accentColor") || PRIMARY_COLOR;',
    '    el.style.setProperty("--mj-scene-accent", String(accent));',
    '    return String(accent);',
    '  }',
    '  function onFrame(timeSeconds) {',
    '    if (!w.document) return;',
    `    var el = w.document.getElementById("scene-${beatSlug}");`,
    '    if (!el) return;',
    '    var active = timeSeconds >= START_SEC && timeSeconds <= END_SEC;',
    '    el.style.display = active ? "flex" : "none";',
    '    if (!active) return;',
    '    var accent = applySlots(el);',
    '    var localT = Math.max(0, timeSeconds - START_SEC);',
    '    var dur = Math.max(0.1, END_SEC - START_SEC);',
    '    var enter = easeOutCubic(Math.min(1, localT / Math.min(0.6, dur * 0.45)));',
    '    el.style.opacity = enter.toFixed(4);',
    '    el.style.transform = "translateY(" + ((1 - enter) * 18).toFixed(2) + "px)";',
    '    if (SCENE_KIND === "KpiChart") {',
    `      var chartHost = w.document.getElementById("chart-${beatSlug}");`,
    '      var chartProgress = easeOutCubic(Math.min(1, localT / Math.min(0.9, dur * 0.6)));',
    '      var chartType = String(readSlot("chartType") || "bar").toLowerCase();',
    '      renderKpiSvg(chartHost, chartProgress, accent, chartType);',
    '    }',
    '  }',
    '  if (w.MJVideo && typeof w.MJVideo.OnFrame === "function") {',
    '    w.MJVideo.OnFrame(onFrame);',
    '  }',
    '})(typeof window !== "undefined" ? window : globalThis);',
    '',
  ].join('\n');
}

function buildSharedSceneCss(
  width: number,
  height: number,
  scale: TypographyScale,
  theme: SceneTemplateTheme,
): string {
  const padX = Math.ceil(width * SAFE_AREA_FRACTION_16_9) + 16;
  const padY = Math.ceil(height * SAFE_AREA_FRACTION_16_9) + 12;

  return [
    '* { box-sizing: border-box; margin: 0; padding: 0; }',
    `html, body { width: ${width}px; height: ${height}px; overflow: hidden; background: ${theme.BackgroundColor}; color: ${theme.TextColor}; font-family: ${theme.BodyFont}; }`,
    `#root { position: relative; width: ${width}px; height: ${height}px; background: ${theme.BackgroundColor}; }`,
    `.mj-scene { position: absolute; inset: 0; padding: ${padY}px ${padX}px; display: flex; flex-direction: column; justify-content: center; gap: 24px; --mj-scene-accent: ${theme.PrimaryColor}; }`,
    `.mj-accent-bar { width: 112px; height: 8px; border-radius: 999px; background: var(--mj-scene-accent); }`,
    `.mj-eyebrow { font-size: ${scale.CaptionPx}px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--mj-scene-accent); }`,
    `.mj-headline { font-family: ${theme.HeadingFont}; font-size: ${scale.HeadlinePx}px; font-weight: 800; line-height: 1.12; color: ${theme.TextColor}; max-width: 92%; }`,
    `.mj-subhead { font-size: ${scale.SubheadPx}px; font-weight: 400; line-height: 1.35; color: ${theme.MutedTextColor}; max-width: 86%; }`,
    `.mj-statement { font-family: ${theme.HeadingFont}; font-size: ${Math.max(scale.SubheadPx + 8, Math.round(scale.HeadlinePx * 0.85))}px; font-weight: 700; line-height: 1.24; color: ${theme.TextColor}; border-left: 8px solid var(--mj-scene-accent); padding-left: 36px; }`,
    `.mj-attribution { font-size: ${scale.BodyPx}px; font-weight: 600; color: ${theme.PrimaryColor}; }`,
    `.mj-slide-title { font-family: ${theme.HeadingFont}; font-size: ${Math.max(scale.SubheadPx + 8, Math.round(scale.HeadlinePx * 0.78))}px; font-weight: 800; line-height: 1.15; color: ${theme.TextColor}; }`,
    `.mj-body { font-size: ${scale.BodyPx}px; line-height: 1.4; color: ${theme.TextColor}; }`,
    `.mj-caption { font-size: ${scale.CaptionPx}px; line-height: 1.35; color: ${theme.MutedTextColor}; }`,
    `.mj-footer-row { margin-top: auto; display: flex; justify-content: space-between; align-items: center; padding-top: 20px; border-top: 2px solid ${theme.SurfaceColor}; }`,
    `.mj-brand-mark { font-size: ${scale.CaptionPx}px; font-weight: 700; color: ${theme.PrimaryColor}; }`,
    `.mj-kpi-grid { display: grid; grid-template-columns: 1fr 1.35fr; gap: 36px; align-items: center; flex: 1; }`,
    `.mj-kpi-card { background: ${theme.SurfaceColor}; border-radius: 18px; padding: 40px; border: 2px solid rgba(15, 23, 42, 0.08); display: flex; flex-direction: column; gap: 16px; }`,
    `.mj-hero-metric { font-family: ${theme.HeadingFont}; font-size: ${scale.HeroMetricPx}px; font-weight: 800; line-height: 1.05; color: var(--mj-scene-accent); }`,
    `.mj-delta { font-size: ${scale.BodyPx}px; font-weight: 700; }`,
    `.mj-delta-pos { color: ${theme.PositiveColor}; }`,
    `.mj-delta-neg { color: ${theme.NegativeColor}; }`,
    `.mj-delta-neutral { color: ${theme.MutedTextColor}; }`,
    `.mj-chart-host { background: ${theme.SurfaceColor}; border-radius: 18px; padding: 24px; height: 100%; min-height: 360px; display: flex; align-items: center; justify-content: center; }`,
    `.mj-slide-columns { display: grid; grid-template-columns: 1.45fr 1fr; gap: 36px; align-items: start; flex: 1; }`,
    `.mj-bullets { list-style: disc; padding-left: 40px; display: flex; flex-direction: column; gap: 18px; }`,
    `.mj-bullet-item { font-size: ${scale.BodyPx}px; line-height: 1.35; color: ${theme.TextColor}; }`,
    `.mj-callout-card { background: ${theme.SurfaceColor}; border-left: 6px solid var(--mj-scene-accent); border-radius: 14px; padding: 32px; display: flex; flex-direction: column; gap: 14px; }`,
    `.mj-callout-title { font-size: ${scale.SubheadPx}px; font-weight: 700; color: ${theme.PrimaryColor}; }`,
    `.mj-source-note { margin-top: auto; }`,
  ].join('\n');
}

function buildRootHtmlDocument(params: {
  Width: number;
  Height: number;
  Fps: number;
  DurationSeconds: number;
  Css: string;
  BodySections: string;
  ScriptPaths: ReadonlyArray<string>;
}): string {
  const scriptTags = params.ScriptPaths.map((src) => `  <script src="${src}"></script>`).join('\n');
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '  <meta charset="utf-8">',
    '  <title>MJ Video Scene</title>',
    '  <style>',
    params.Css,
    '  </style>',
    `  <script src="${MJ_BEAT_SLOTS_SCRIPT_PATH}"></script>`,
    '</head>',
    '<body>',
    `  <div id="root" data-composition-id="root" data-width="${params.Width}" data-height="${params.Height}" data-fps="${params.Fps}" data-duration="${params.DurationSeconds}">`,
    params.BodySections,
    '  </div>',
    scriptTags,
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

/**
 * Pure deterministic fast-path template compiler for a single 16:9 video scene
 * (`'Title'`, `'Statement'`, `'KpiChart'`, or `'Slide'`).
 *
 * Guarantees `MinFontPx >= 18`, 5% safe-area insets, zero external network assets,
 * and a declarative `SlottedBeatModuleSpec` wired to `window.MJVideo.OnFrame(t)`.
 */
export function CompileScene(
  input: SceneTemplateInput,
  options?: CompileSceneOptions,
): CompiledSceneOutput {
  validateSceneInput(input);
  const geom = resolveCompileGeometry(options);
  const scale = computeTypographyScale(geom.MinFontPx, geom.Height);
  const beatSlug = sanitizeKeySlug(input.BeatKey);
  const moduleId = options?.ModuleID?.trim() || `scene-${beatSlug}`;
  const moduleFile = `beats/${beatSlug}.js`;
  const durationSeconds = Number((input.EndSeconds - input.StartSeconds).toFixed(4));

  const slottedModule = buildSlottedModuleSpec(input, moduleId, moduleFile, geom.Theme);
  const bodyMarkup = buildSceneBodyMarkup(input, beatSlug);
  const moduleJs = buildBeatOnFrameModuleJs(input, slottedModule, beatSlug, geom.Theme);
  const css = buildSharedSceneCss(geom.Width, geom.Height, scale, geom.Theme);
  const slotsRuntimeJs = BuildBeatSlotsRuntimeScript({ [moduleId]: slottedModule });
  const indexHtml = buildRootHtmlDocument({
    Width: geom.Width,
    Height: geom.Height,
    Fps: geom.Fps,
    DurationSeconds: Math.max(durationSeconds, input.EndSeconds),
    Css: css,
    BodySections: bodyMarkup,
    ScriptPaths: [moduleFile],
  });

  return {
    Kind: input.Kind,
    BeatKey: input.BeatKey,
    Format: geom.Format,
    Width: geom.Width,
    Height: geom.Height,
    Fps: geom.Fps,
    StartSeconds: input.StartSeconds,
    EndSeconds: input.EndSeconds,
    DurationSeconds: durationSeconds,
    MinFontPx: scale.CaptionPx,
    EntryFile: 'index.html',
    ModuleFile: moduleFile,
    Files: {
      'index.html': indexHtml,
      [moduleFile]: moduleJs,
      [MJ_BEAT_SLOTS_SCRIPT_PATH]: slotsRuntimeJs,
    },
    SlottedModule: slottedModule,
  };
}

/**
 * Compiles an ordered sequence of 16:9 fast-path scenes into a unified multi-beat bundle
 * where every beat owns an isolated `beats/<beatKey>.js` `MJVideo.OnFrame(t)` module and
 * editable `SlottedBeatModuleSpec`.
 */
export function CompileSceneSequence(
  scenes: ReadonlyArray<SceneTemplateInput>,
  options?: CompileSceneOptions,
): CompiledSceneSequenceOutput {
  if (!Array.isArray(scenes) || scenes.length === 0) {
    throw new Error('CompileSceneSequence requires at least one scene.');
  }

  const geom = resolveCompileGeometry(options);
  const scale = computeTypographyScale(geom.MinFontPx, geom.Height);
  const files: Record<string, string> = {};
  const modulesById: Record<string, SlottedBeatModuleSpec> = {};
  const bodySections: string[] = [];
  const scriptPaths: string[] = [];
  const seenBeatKeys = new Set<string>();
  const seenSlugs = new Set<string>();
  let totalDurationSeconds = 0;

  for (const scene of scenes) {
    validateSceneInput(scene);
    const normalizedBeatKey = scene.BeatKey.trim();
    if (seenBeatKeys.has(normalizedBeatKey)) {
      throw new Error(`CompileSceneSequence received duplicate BeatKey "${scene.BeatKey}".`);
    }
    seenBeatKeys.add(normalizedBeatKey);

    const beatSlug = allocateUniqueSlug(sanitizeKeySlug(scene.BeatKey), seenSlugs);
    const moduleId = `scene-${beatSlug}`;
    const moduleFile = `beats/${beatSlug}.js`;
    const slottedModule = buildSlottedModuleSpec(scene, moduleId, moduleFile, geom.Theme);
    modulesById[moduleId] = slottedModule;
    files[moduleFile] = buildBeatOnFrameModuleJs(scene, slottedModule, beatSlug, geom.Theme);
    bodySections.push(buildSceneBodyMarkup(scene, beatSlug));
    scriptPaths.push(moduleFile);
    if (scene.EndSeconds > totalDurationSeconds) {
      totalDurationSeconds = scene.EndSeconds;
    }
  }

  files[MJ_BEAT_SLOTS_SCRIPT_PATH] = BuildBeatSlotsRuntimeScript(modulesById);
  files['index.html'] = buildRootHtmlDocument({
    Width: geom.Width,
    Height: geom.Height,
    Fps: geom.Fps,
    DurationSeconds: totalDurationSeconds,
    Css: buildSharedSceneCss(geom.Width, geom.Height, scale, geom.Theme),
    BodySections: bodySections.join('\n'),
    ScriptPaths: scriptPaths,
  });

  return {
    Format: geom.Format,
    Width: geom.Width,
    Height: geom.Height,
    Fps: geom.Fps,
    DurationSeconds: totalDurationSeconds,
    MinFontPx: scale.CaptionPx,
    EntryFile: 'index.html',
    Files: files,
    SlottedModulesById: modulesById,
  };
}
