import { ChangeDetectorRef, Component, ElementRef, NgZone, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { DataSnapshot } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import type { ECharts, EChartsOption } from 'echarts';
import { BaseArtifactViewerPluginComponent, FILE_EXPORT_KEY, type ArtifactExportOption } from '../base-artifact-viewer.component';

type EChartsModule = typeof import('echarts');
let echartsModulePromise: Promise<EChartsModule> | null = null;

/**
 * Loads ECharts lazily (dynamic-import exception #3: genuine bundle-size deferral — ECharts is ~1 MB
 * and only needed when rendering a Chart artifact, so eager static import would bloat Explorer startup).
 */
function loadEChartsModule(): Promise<EChartsModule> {
  if (!echartsModulePromise) {
    echartsModulePromise = import('echarts').catch((err) => {
      echartsModulePromise = null;
      throw err;
    });
  }
  return echartsModulePromise;
}

interface ThemeTokens {
  textPrimary: string;
  textSecondary: string;
  borderDefault: string;
  borderSubtle: string;
  surfaceElevated: string;
}

/**
 * Extracts an ECharts option object from raw option JSON or a wrapped chart payload
 * (`{ engine: 'echarts', option }`, `{ chart: { option } }`, `{ echartsOption }`, etc.).
 */
export function ExtractEChartsOptionFromContent(raw: string): EChartsOption | null {
  const trimmed = (raw || '').trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return findEChartsOption(parsed, 0);
  } catch {
    return null;
  }
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function isOptionRecord(val: unknown): val is Record<string, unknown> {
  return isPlainRecord(val) && 'series' in val && val['series'] != null;
}

function findEChartsOption(node: unknown, depth: number): EChartsOption | null {
  if (depth > 3 || !isPlainRecord(node)) {
    return null;
  }
  if (node['engine'] === 'echarts' && isOptionRecord(node['option'])) {
    return node['option'] as EChartsOption;
  }
  if (isPlainRecord(node['chart']) && isOptionRecord(node['chart']['option'])) {
    return node['chart']['option'] as EChartsOption;
  }
  if (isOptionRecord(node['echartsOption'])) {
    return node['echartsOption'] as EChartsOption;
  }
  if (isOptionRecord(node['chartOption'])) {
    return node['chartOption'] as EChartsOption;
  }
  if (isOptionRecord(node['option'])) {
    return node['option'] as EChartsOption;
  }
  if (isOptionRecord(node)) {
    return node as EChartsOption;
  }
  for (const val of Object.values(node)) {
    if (isPlainRecord(val)) {
      const found = findEChartsOption(val, depth + 1);
      if (found) {
        return found;
      }
    }
  }
  return null;
}

/** The option keys ECharts opens as a link when the user clicks the element. */
const LINK_KEYS: ReadonlySet<string> = new Set(['link', 'sublink']);

/** The toolbox texts ECharts writes into the page as HTML. */
const TOOLBOX_HTML_KEYS: ReadonlySet<string> = new Set(['title', 'lang', 'optionToContent']);

/** True for a web address. A relative address is one too, on this site. */
function isWebLink(link: unknown): boolean {
  if (typeof link !== 'string') {
    return false;
  }
  try {
    return ['http:', 'https:'].includes(new URL(link, 'https://relative.invalid').protocol);
  } catch {
    return false;
  }
}

/** True for the `link` of an axis pointer: a list of axis groups that move together, not an address. */
function isAxisPointerLink(link: unknown): boolean {
  return Array.isArray(link) && link.every(isPlainRecord);
}

/** The text of an HTML template: `<br>` starts a new line, and all other tags are removed until none is left. */
function htmlToText(html: string): string {
  let text = html.replace(/<br\s*\/?>/gi, '\n');
  let previous: string;
  do {
    previous = text;
    text = text.replace(/<\/?[a-z][^>]*>/gi, '');
  } while (text !== previous);
  return text;
}

/** A tooltip that ECharts draws as text on the chart. Its template is changed to text. */
function toTextTooltip(tooltip: unknown): unknown {
  if (Array.isArray(tooltip)) {
    return tooltip.map(toTextTooltip);
  }
  if (!isPlainRecord(tooltip)) {
    return tooltip;
  }
  const formatter = tooltip['formatter'];
  return {
    ...tooltip,
    renderMode: 'richText',
    ...(typeof formatter === 'string' ? { formatter: htmlToText(formatter) } : {}),
  };
}

/** The toolbox features without the texts ECharts writes as HTML; ECharts shows its own texts instead. */
function withoutToolboxHtml(features: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(features).map(([name, feature]) => [
      name,
      isPlainRecord(feature) ? Object.fromEntries(Object.entries(feature).filter(([key]) => !TOOLBOX_HTML_KEYS.has(key))) : feature,
    ])
  );
}

/**
 * Copies a chart option without the parts that can run script in the page: HTML tooltips, HTML toolbox
 * texts, and links that are not web addresses. Covers every level of the option, except `dataset`, which
 * holds only data.
 */
function withoutActiveContent(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map(withoutActiveContent);
  }
  if (!isPlainRecord(node)) {
    return node;
  }
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (LINK_KEYS.has(key)) {
      if (isWebLink(value) || isAxisPointerLink(value)) safe[key] = value;
    } else if (key === 'dataset') {
      safe[key] = value;
    } else if (key === 'tooltip') {
      safe[key] = toTextTooltip(value);
    } else if (key === 'feature' && isPlainRecord(value)) {
      safe[key] = withoutToolboxHtml(value);
    } else {
      safe[key] = withoutActiveContent(value);
    }
  }
  return safe;
}

/**
 * Merges live MemberJunction theme tokens and interactive tooltip defaults onto an ECharts option
 * without mutating the caller's object or overwriting explicit series colors. The result holds no content
 * that runs script (see withoutActiveContent), so a chart from stored JSON is safe to draw.
 */
export function ApplyThemeToEChartsOption(rawOption: EChartsOption, tokens: ThemeTokens): EChartsOption {
  const cloned = withoutActiveContent(JSON.parse(JSON.stringify(rawOption))) as Record<string, unknown>;

  const seriesList = Array.isArray(cloned['series'])
    ? (cloned['series'] as Record<string, unknown>[])
    : isPlainRecord(cloned['series'])
      ? [cloned['series'] as Record<string, unknown>]
      : [];

  const isAxisChart = seriesList.some((s) => {
    const t = String(s['type'] ?? '').toLowerCase();
    return t === 'bar' || t === 'line' || t === 'candlestick' || t === 'boxplot';
  });

  const existingTooltip = isPlainRecord(cloned['tooltip']) ? cloned['tooltip'] : {};
  const existingTooltipText = isPlainRecord(existingTooltip['textStyle']) ? existingTooltip['textStyle'] : {};
  cloned['tooltip'] = {
    trigger: isAxisChart ? 'axis' : 'item',
    confine: true,
    ...(isAxisChart ? { axisPointer: { type: 'shadow' } } : {}),
    ...existingTooltip,
    renderMode: 'richText',
    backgroundColor: existingTooltip['backgroundColor'] ?? tokens.surfaceElevated,
    borderColor: existingTooltip['borderColor'] ?? tokens.borderDefault,
    textStyle: {
      ...existingTooltipText,
      color: existingTooltipText['color'] ?? tokens.textPrimary,
    },
  };

  cloned['backgroundColor'] = 'transparent';

  const existingTextStyle = isPlainRecord(cloned['textStyle']) ? cloned['textStyle'] : {};
  cloned['textStyle'] = {
    ...existingTextStyle,
    color: tokens.textPrimary,
  };

  if (isPlainRecord(cloned['title'])) {
    const tStyle = isPlainRecord(cloned['title']['textStyle']) ? cloned['title']['textStyle'] : {};
    const subStyle = isPlainRecord(cloned['title']['subtextStyle']) ? cloned['title']['subtextStyle'] : {};
    cloned['title'] = {
      ...cloned['title'],
      textStyle: { ...tStyle, color: tokens.textPrimary },
      ...(cloned['title']['subtext'] ? { subtextStyle: { ...subStyle, color: tokens.textSecondary } } : {}),
    };
  }

  if (isPlainRecord(cloned['legend'])) {
    const lStyle = isPlainRecord(cloned['legend']['textStyle']) ? cloned['legend']['textStyle'] : {};
    cloned['legend'] = {
      ...cloned['legend'],
      textStyle: { ...lStyle, color: tokens.textSecondary },
    };
  }

  const themeAxis = (axisVal: unknown): unknown => {
    if (Array.isArray(axisVal)) {
      return axisVal.map((item) => themeAxis(item));
    }
    if (!isPlainRecord(axisVal)) {
      return axisVal;
    }
    const axisLabel = isPlainRecord(axisVal['axisLabel']) ? axisVal['axisLabel'] : {};
    const nameTextStyle = isPlainRecord(axisVal['nameTextStyle']) ? axisVal['nameTextStyle'] : {};
    const axisLine = isPlainRecord(axisVal['axisLine']) ? axisVal['axisLine'] : {};
    const axisLineStyle = isPlainRecord(axisLine['lineStyle']) ? axisLine['lineStyle'] : {};
    const axisTick = isPlainRecord(axisVal['axisTick']) ? axisVal['axisTick'] : {};
    const axisTickLineStyle = isPlainRecord(axisTick['lineStyle']) ? axisTick['lineStyle'] : {};
    const splitLine = isPlainRecord(axisVal['splitLine']) ? axisVal['splitLine'] : {};
    const splitLineStyle = isPlainRecord(splitLine['lineStyle']) ? splitLine['lineStyle'] : {};

    return {
      ...axisVal,
      axisLabel: { ...axisLabel, color: tokens.textSecondary },
      ...(axisVal['name'] ? { nameTextStyle: { ...nameTextStyle, color: tokens.textSecondary } } : {}),
      axisLine: { ...axisLine, lineStyle: { ...axisLineStyle, color: tokens.borderDefault } },
      axisTick: { ...axisTick, lineStyle: { ...axisTickLineStyle, color: tokens.borderDefault } },
      splitLine: { ...splitLine, lineStyle: { ...splitLineStyle, color: tokens.borderSubtle } },
    };
  };

  if ('xAxis' in cloned) {
    cloned['xAxis'] = themeAxis(cloned['xAxis']);
  }
  if ('yAxis' in cloned) {
    cloned['yAxis'] = themeAxis(cloned['yAxis']);
  }

  for (const s of seriesList) {
    if (isPlainRecord(s['label'])) {
      s['label'] = { ...s['label'], color: tokens.textPrimary };
    }
    if (String(s['type'] ?? '').toLowerCase() === 'pie' && isPlainRecord(s['itemStyle'])) {
      s['itemStyle'] = { ...s['itemStyle'], borderColor: tokens.surfaceElevated };
    }
  }

  return cloned as EChartsOption;
}

/**
 * Interactive Apache ECharts viewer plugin for `Chart` artifacts.
 * Lazy-loads ECharts on demand, adapts to live MJ light/dark CSS tokens, enables hover tooltips,
 * and resizes smoothly via an outside-NgZone ResizeObserver.
 */
@Component({
  standalone: false,
  selector: 'mj-echarts-artifact-viewer',
  template: `
    <div class="echarts-artifact-viewer" [class.is-embedded]="!ShowToolbar" [ngClass]="cssClass">
      @if (ShowToolbar) {
        <div class="echarts-toolbar">
          <button class="btn-icon" [class.active]="ViewMode === 'chart'"
                  title="Interactive Chart" (click)="SetViewMode('chart')">
            <i class="fa-solid fa-chart-column"></i> Chart
          </button>
          <button class="btn-icon" [class.active]="ViewMode === 'source'"
                  title="ECharts Option JSON" (click)="SetViewMode('source')">
            <i class="fa-solid fa-code"></i> JSON
          </button>
          <button class="btn-icon" title="Copy Chart Spec" (click)="OnCopy()">
            <i class="fa-solid fa-copy"></i> Copy
          </button>
        </div>
      }
      <div class="echarts-content-container">
        @if (ErrorMessage) {
          <div class="echarts-error">
            <i class="fa-solid fa-triangle-exclamation"></i>
            <span>{{ ErrorMessage }}</span>
          </div>
        } @else if (!ShowToolbar || ViewMode === 'chart') {
          <div #chartHost class="echarts-host"></div>
        } @else {
          <mj-code-editor
            [(ngModel)]="RawJsonContent"
            [language]="'json'"
            [readonly]="readonly"
            style="width: 100%; height: 100%;">
          </mj-code-editor>
        }
      </div>
    </div>
  `,
  styles: [`
    :host {
      display: block;
      width: 100%;
      height: 100%;
    }

    .echarts-artifact-viewer {
      display: flex;
      flex-direction: column;
      width: 100%;
      height: 100%;
      background: var(--mj-bg-surface);
    }

    .echarts-toolbar {
      display: flex;
      justify-content: flex-end;
      align-items: center;
      gap: 8px;
      padding: 8px;
      background: var(--mj-bg-surface-card);
      border-bottom: 1px solid var(--mj-border-default);
      flex-shrink: 0;
    }

    .btn-icon {
      padding: 6px 12px;
      background: var(--mj-bg-surface);
      color: var(--mj-text-primary);
      border: 1px solid var(--mj-border-default);
      border-radius: 4px;
      cursor: pointer;
      font-size: 12px;
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .btn-icon:hover {
      background: var(--mj-bg-surface-hover);
      border-color: var(--mj-border-strong);
    }

    .btn-icon.active {
      background: var(--mj-brand-primary);
      color: var(--mj-text-inverse);
      border-color: var(--mj-brand-primary);
    }

    .echarts-content-container {
      flex: 1;
      min-height: 0;
      width: 100%;
      position: relative;
      overflow: hidden;
    }

    .echarts-host {
      width: 100%;
      height: 100%;
      min-height: 200px;
      box-sizing: border-box;
      padding: 8px 12px;
    }

    .echarts-artifact-viewer.is-embedded .echarts-host {
      min-height: 0;
      padding: 4px 8px;
    }

    .echarts-error {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      height: 100%;
      padding: 16px;
      color: var(--mj-text-secondary);
      font-size: 13px;
    }
  `]
})
@RegisterClass(BaseArtifactViewerPluginComponent, 'EChartsArtifactViewerPlugin')
export class EChartsArtifactViewerComponent extends BaseArtifactViewerPluginComponent implements OnInit, OnDestroy {
  public RawJsonContent = '';
  public ViewMode: 'chart' | 'source' = 'chart';
  public ErrorMessage: string | null = null;
  public ParsedOption: EChartsOption | null = null;

  private chartHostEl: HTMLElement | null = null;
  private chartInstance: ECharts | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private themeObserver: MutationObserver | null = null;
  private mountGeneration = 0;

  @ViewChild('chartHost')
  private set chartHost(ref: ElementRef<HTMLElement> | undefined) {
    const nextEl = ref?.nativeElement ?? null;
    if (nextEl === this.chartHostEl) {
      return;
    }
    this.disposeChart();
    this.chartHostEl = nextEl;
    if (nextEl && this.ParsedOption) {
      void this.mountChart(nextEl, this.ParsedOption);
    }
  }

  public override get hasDisplayContent(): boolean {
    return true;
  }

  constructor(
    private ngZone: NgZone,
    private cdr: ChangeDetectorRef
  ) {
    super();
  }

  ngOnInit(): void {
    const raw = this.getContent();
    this.RawJsonContent = raw;
    this.ParsedOption = ExtractEChartsOptionFromContent(raw);
    if (!this.ParsedOption) {
      this.ErrorMessage = 'Invalid ECharts chart specification.';
    } else {
      this.ErrorMessage = null;
    }
  }

  ngOnDestroy(): void {
    this.mountGeneration++;
    this.disposeChart();
  }

  public SetViewMode(mode: 'chart' | 'source'): void {
    this.ViewMode = mode;
  }

  public OnCopy(): void {
    if (this.RawJsonContent) {
      navigator.clipboard?.writeText(this.RawJsonContent).catch((err) => {
        console.error('Failed to copy chart spec:', err);
      });
    }
  }

  public override GetExportOptions(): ArtifactExportOption[] {
    if (!this.RawJsonContent) {
      return [];
    }
    return [
      { Key: 'png', Label: 'Chart Image (.png)', Icon: 'fa-solid fa-file-image', Description: 'High-resolution PNG image' },
      this.FileExportOption('Chart Spec (.json)', 'fa-solid fa-file-code', 'ECharts JSON option'),
    ];
  }

  public override async RunExport(key: string): Promise<void> {
    if (key === 'png' && this.chartInstance) {
      const dataUrl = this.chartInstance.getDataURL({ type: 'png', pixelRatio: 2 });
      const link = document.createElement('a');
      link.href = dataUrl;
      link.download = this.ExportFileName('png');
      link.click();
      return;
    }
    if (key !== FILE_EXPORT_KEY) {
      return super.RunExport(key);
    }
    this.DownloadTextFile(this.RawJsonContent, this.ExportFileName('json'), 'application/json');
  }

  public override GetCurrentStateSnapshot(): DataSnapshot | null {
    const content = this.getRawContent();
    if (!content) return null;
    const snap = new DataSnapshot();
    snap.title = this.getDisplayTitle() ?? undefined;
    snap.custom = { content };
    return snap;
  }

  private async mountChart(host: HTMLElement, _option: EChartsOption): Promise<void> {
    const gen = ++this.mountGeneration;
    try {
      await this.ngZone.runOutsideAngular(async () => {
        const echarts = await loadEChartsModule();
        if (gen !== this.mountGeneration || !host.isConnected) {
          return;
        }

        const renderer = this.supportsCanvas2d(host) ? 'canvas' : 'svg';
        const rect = host.getBoundingClientRect();
        const chart = echarts.init(host, null, {
          renderer,
          ...(rect.width <= 0 || rect.height <= 0 ? { width: 600, height: 320 } : {}),
        });
        this.chartInstance = chart;

        const applyThemedOption = () => {
          if (!this.chartInstance || !this.ParsedOption) return;
          const themed = ApplyThemeToEChartsOption(this.ParsedOption, this.readThemeTokens(host));
          this.chartInstance.setOption(themed, true);
        };

        applyThemedOption();

        if (typeof ResizeObserver !== 'undefined') {
          this.resizeObserver = new ResizeObserver(() => {
            this.chartInstance?.resize();
          });
          this.resizeObserver.observe(host);
        }

        if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
          this.themeObserver = new MutationObserver(() => {
            try {
              applyThemedOption();
            } catch (err) {
              this.handleMountError(gen, err);
            }
          });
          this.themeObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ['data-theme', 'class'],
          });
        }
      });
    } catch (err) {
      this.handleMountError(gen, err);
    }
  }

  private handleMountError(gen: number, err: unknown): void {
    if (gen !== this.mountGeneration) {
      return;
    }
    this.disposeChart();
    const detail = err instanceof Error ? err.message : String(err);
    this.ngZone.run(() => {
      this.ErrorMessage = `Failed to render chart: ${detail}`;
      this.cdr.markForCheck();
    });
  }

  private supportsCanvas2d(host: HTMLElement): boolean {
    try {
      const canvas = host.ownerDocument.createElement('canvas');
      return typeof canvas.getContext === 'function' && canvas.getContext('2d') !== null;
    } catch {
      return false;
    }
  }

  private readThemeTokens(host: HTMLElement): ThemeTokens {
    const style = typeof getComputedStyle === 'function' ? getComputedStyle(host) : null;
    const readVar = (name: string, fallback: string): string => {
      const val = style?.getPropertyValue(name)?.trim();
      return val || fallback;
    };
    const isDark =
      typeof document !== 'undefined' &&
      (document.documentElement.getAttribute('data-theme') === 'dark' ||
        document.documentElement.classList.contains('dark') ||
        document.documentElement.classList.contains('mj-theme-dark'));

    return {
      textPrimary: readVar('--mj-text-primary', isDark ? '#e5e7eb' : '#1f2937'),
      textSecondary: readVar('--mj-text-secondary', isDark ? '#9ca3af' : '#4b5563'),
      borderDefault: readVar('--mj-border-default', isDark ? '#334155' : '#d1d5db'),
      borderSubtle: readVar('--mj-border-subtle', isDark ? 'rgba(148, 163, 184, 0.18)' : '#e5e7eb'),
      surfaceElevated: readVar('--mj-bg-surface-elevated', isDark ? '#1e293b' : '#ffffff'),
    };
  }

  private disposeChart(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.themeObserver?.disconnect();
    this.themeObserver = null;
    if (this.chartInstance) {
      this.chartInstance.dispose();
      this.chartInstance = null;
    }
  }
}
