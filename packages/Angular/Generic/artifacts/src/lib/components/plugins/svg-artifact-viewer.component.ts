import { Component, ElementRef, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { DataSnapshot } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { MarkdownService } from '@memberjunction/ng-markdown';
import { MountInteractiveDiagram, type DiagramViewerInstance } from '@memberjunction/ai-diagrams/viewer';
import { BaseArtifactViewerPluginComponent, FILE_EXPORT_KEY, type ArtifactExportOption } from '../base-artifact-viewer.component';

/**
 * Viewer component for SVG artifacts.
 *
 * Every preview goes through `MountInteractiveDiagram`: the SVG is sanitized with DOMPurify's SVG
 * profile (via `MarkdownService.SanitizeHtml`) and shown in a shadow root, so its own `<style>` stays
 * inside the preview. When it carries the MJ Diagram SVG Data Contract (`data-mj-diagram="1"`), it gets
 * the interactive viewer with click-to-inspect node details and upstream/downstream path tracing.
 */
@Component({
  standalone: false,
  selector: 'mj-svg-artifact-viewer',
  template: `
    <div class="svg-artifact-viewer" [class.is-embedded]="!ShowToolbar" [ngClass]="cssClass">
      @if (ShowToolbar) {
        <div class="svg-toolbar">
          <button class="btn-icon" [class.active]="ViewMode === 'preview'"
                  title="Preview" (click)="ViewMode = 'preview'">
            <i class="fa-solid fa-eye"></i> Preview
          </button>
          <button class="btn-icon" [class.active]="ViewMode === 'source'"
                  title="Source" (click)="ViewMode = 'source'">
            <i class="fa-solid fa-code"></i> Source
          </button>
          <button class="btn-icon" title="Copy SVG" (click)="OnCopy()">
            <i class="fa-solid fa-copy"></i> Copy
          </button>
        </div>
      }
      <div class="svg-content-container">
        @if (!ShowToolbar || ViewMode === 'preview') {
          <div #previewHost class="svg-preview"></div>
        } @else {
          <mj-code-editor
            [(ngModel)]="SvgContent"
            [language]="'xml'"
            [readonly]="readonly"
            style="width: 100%; height: 100%;">
          </mj-code-editor>
        }
      </div>
    </div>
  `,
  styles: [`
    .svg-artifact-viewer {
      display: flex;
      flex-direction: column;
      height: 100%;
    }

    .svg-toolbar {
      display: flex;
      justify-content: flex-end;
      align-items: center;
      gap: 8px;
      padding: 8px;
      background: var(--mj-bg-surface-card);
      border-bottom: 1px solid var(--mj-border-default);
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

    .svg-content-container {
      flex: 1;
      overflow: auto;
    }

    .svg-preview {
      padding: 12px;
      min-height: 100%;
      box-sizing: border-box;
      background: var(--mj-bg-surface);
    }

    .svg-artifact-viewer.is-embedded .svg-content-container {
      overflow: hidden;
    }

    .svg-artifact-viewer.is-embedded .svg-preview {
      height: 100%;
      padding: 8px;
      display: flex;
      align-items: center;
      justify-content: center;
    }
  `]
})
@RegisterClass(BaseArtifactViewerPluginComponent, 'SvgArtifactViewerPlugin')
export class SvgArtifactViewerComponent extends BaseArtifactViewerPluginComponent implements OnInit, OnDestroy {
  public SvgContent = '';

  /** Mounts the SVG when the preview host appears and tears the viewer down when it goes (source view, destroy). */
  @ViewChild('previewHost')
  private set previewHost(ref: ElementRef<HTMLElement> | undefined) {
    this.destroyInteractiveViewer();
    if (ref) {
      this.viewerInstance = MountInteractiveDiagram(ref.nativeElement, this.SvgContent, (raw) => this.markdownService.SanitizeHtml(raw));
      if (!this.ShowToolbar) {
        const frame = ref.nativeElement.firstElementChild as HTMLElement | null;
        if (frame) {
          frame.style.width = '100%';
          frame.style.height = '100%';
          const isInteractiveDiagram = Boolean(frame.shadowRoot?.querySelector('.mjd-shell'));
          const fitStyle = frame.ownerDocument.createElement('style');
          if (isInteractiveDiagram) {
            frame.style.display = 'block';
            fitStyle.textContent =
              '.mjd-shell{width:100%;height:100%;box-sizing:border-box;display:flex;flex-direction:column;border:none;border-radius:6px;}' +
              '.mjd-stage{flex:1;align-items:center;justify-content:center;overflow:auto;}';
          } else {
            frame.style.display = 'flex';
            frame.style.alignItems = 'center';
            frame.style.justifyContent = 'center';
            fitStyle.textContent = ':host>svg{width:100%;height:100%;max-width:100%;max-height:100%;display:block;border-radius:8px;}';
          }
          frame.shadowRoot?.appendChild(fitStyle);
        }
      }
    }
  }

  private viewerInstance: DiagramViewerInstance | null = null;

  /** @deprecated Use {@link SvgContent}. */
  public get svgContent() {
    return this.SvgContent;
  }
  /** @deprecated Use {@link SvgContent}. */
  public set svgContent(value) {
    this.SvgContent = value;
  }
  public ViewMode: 'preview' | 'source' = 'preview';

  /** @deprecated Use {@link ViewMode}. */
  public get viewMode(): 'preview' | 'source' {
    return this.ViewMode;
  }
  /** @deprecated Use {@link ViewMode}. */
  public set viewMode(value: 'preview' | 'source') {
    this.ViewMode = value;
  }

  /**
   * SVG artifacts always have content to display
   */
  public override get hasDisplayContent(): boolean {
    return true;
  }

  constructor(private markdownService: MarkdownService) {
    super();
  }

  ngOnInit(): void {
    this.SvgContent = this.unwrapSvgContent(this.getContent());
  }

  /**
   * Extracts raw `<svg>...</svg>` markup when an SVG artifact's stored content is a JSON envelope
   * (e.g., `{"chartSvg": "<svg..."}` or `{"actionsChart": {"svg": "<svg..."}}`).
   */
  private unwrapSvgContent(raw: string): string {
    const trimmed = (raw || '').trim();
    if (!trimmed || trimmed.startsWith('<svg') || trimmed.startsWith('<?xml')) {
      return trimmed;
    }
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
      return raw;
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      const found = this.findSvgString(parsed, 0);
      return found ?? raw;
    } catch {
      return raw;
    }
  }

  private findSvgString(node: unknown, depth: number): string | null {
    if (depth > 4 || node == null) {
      return null;
    }
    if (typeof node === 'string') {
      const s = node.trim();
      return s.includes('<svg') && s.includes('</svg>') ? s : null;
    }
    if (typeof node !== 'object') {
      return null;
    }
    const values = Array.isArray(node) ? node : Object.values(node as Record<string, unknown>);
    for (const value of values) {
      if (typeof value === 'string') {
        const s = value.trim();
        if (s.includes('<svg') && s.includes('</svg>')) {
          return s;
        }
      }
    }
    for (const value of values) {
      const nested = this.findSvgString(value, depth + 1);
      if (nested) {
        return nested;
      }
    }
    return null;
  }

  ngOnDestroy(): void {
    this.destroyInteractiveViewer();
  }

  private destroyInteractiveViewer(): void {
    if (this.viewerInstance) {
      this.viewerInstance.Destroy();
      this.viewerInstance = null;
    }
  }

  /** The SVG source, once loaded. */
  public override GetExportOptions(): ArtifactExportOption[] {
    return this.SvgContent ? [this.FileExportOption('SVG (.svg)', 'fa-solid fa-file-image', 'The image source')] : [];
  }

  public override async RunExport(key: string): Promise<void> {
    if (key !== FILE_EXPORT_KEY) {
      return super.RunExport(key);
    }
    this.DownloadTextFile(this.SvgContent, this.ExportFileName('svg'), 'image/svg+xml');
  }

  public override GetCurrentStateSnapshot(): DataSnapshot | null {
    const content = this.getRawContent();
    if (!content) return null;
    const snap = new DataSnapshot();
    snap.title = this.getDisplayTitle() ?? undefined;
    snap.custom = { content };
    return snap;
  }

  OnCopy(): void {
    if (this.SvgContent) {
      navigator.clipboard.writeText(this.SvgContent).then(() => {
        console.log('✅ Copied SVG to clipboard');
      }).catch(err => {
        console.error('Failed to copy to clipboard:', err);
      });
    }
  }

  /** @deprecated Use {@link OnCopy}. */
  onCopy(): void {
    return this.OnCopy();
  }
}
