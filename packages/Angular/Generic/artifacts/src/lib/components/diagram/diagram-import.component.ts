import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import type { DiagramDocument } from '@memberjunction/diagram-core';
import {
    DetectUnsupportedBinaryFormat,
    ImportDiagram,
    type DiagramFormatDiagnostic,
    type DiagramFormatId,
    type DiagramImportResult,
} from '@memberjunction/diagram-core/formats';
import { CreateDiagramArchiveAdapter } from '@memberjunction/artifacts-core';

/** Import application mode: replace full diagram or append imported pages. */
export type DiagramImportMode = 'replace' | 'append-page';

/** Confirmed import payload emitted to the host viewer after fidelity inspection (§3.2). */
export interface DiagramImportConfirmEvent {
    Document: DiagramDocument;
    Format: DiagramFormatId;
    Mode: DiagramImportMode;
    Warnings: readonly DiagramFormatDiagnostic[];
    Losses: readonly DiagramFormatDiagnostic[];
    LossyAccepted: boolean;
}

/**
 * L3A Diagram Import dialog/panel (`<mj-diagram-import>`) supporting `.vsdx`, `.lucid`, `.drawio`,
 * Mermaid (all 5 dialects), SVG, and native JSON through `@memberjunction/diagram-core/formats` (§3.1–3.2).
 *
 * Explicitly rejects unsupported PNG/PDF imports, previews warnings and losses before applying,
 * and requires explicit acceptance of lossy conversions before committing.
 */
@Component({
    selector: 'mj-diagram-import',
    standalone: true,
    imports: [MJButtonDirective],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <div class="mj-dimp" data-testid="diagram-import-panel">
            <div class="mj-dimp__header">
                <strong><i class="fa-solid fa-file-import"></i> Import Diagram</strong>
                <span class="mj-dimp__formats">.vsdx · .lucid · .drawio · Mermaid · SVG · JSON</span>
            </div>

            <div class="mj-dimp__controls">
                <label class="mj-dimp__field">
                    <span>Import Mode</span>
                    <select
                        class="mj-dimp__select"
                        data-testid="import-mode-select"
                        [value]="ImportMode"
                        (change)="OnModeChange($event)"
                    >
                        <option value="replace">Replace current diagram</option>
                        <option value="append-page">Append as new page(s)</option>
                    </select>
                </label>

                <label class="mj-dimp__field">
                    <span>Upload File</span>
                    <input
                        type="file"
                        class="mj-dimp__file"
                        data-testid="import-file-input"
                        accept=".vsdx,.lucid,.drawio,.xml,.mmd,.mermaid,.svg,.json"
                        (change)="OnFileSelected($event)"
                    />
                </label>

                <label class="mj-dimp__field">
                    <span>Or Paste Source (Mermaid / SVG / JSON / mxGraph)</span>
                    <textarea
                        class="mj-dimp__textarea"
                        rows="5"
                        data-testid="import-text-input"
                        [value]="RawText"
                        (input)="OnRawTextInput($event)"
                    ></textarea>
                </label>

                <div>
                    <button
                        type="button"
                        mjButton
                        variant="outline"
                        size="sm"
                        data-testid="import-preview-btn"
                        [disabled]="!RawText.trim()"
                        (click)="PreviewTextInput()"
                    >
                        Validate &amp; Preview
                    </button>
                </div>
            </div>

            @if (ErrorMessage || ExternalError) {
                <div class="mj-dimp__error" role="alert" data-testid="import-error-banner">
                    <i class="fa-solid fa-circle-exclamation"></i>
                    <span>{{ ErrorMessage || ExternalError }}</span>
                </div>
            }

            @if (PreviewResult; as preview) {
                <div class="mj-dimp__summary" data-testid="import-fidelity-summary">
                    <div class="mj-dimp__meta">
                        <span>Format: <strong>{{ preview.Format }}</strong></span>
                        <span>Pages: <strong>{{ preview.Document.Pages?.length ?? 1 }}</strong></span>
                        <span>Nodes: <strong>{{ preview.Document.Nodes.length }}</strong></span>
                        <span>Edges: <strong>{{ preview.Document.Edges.length }}</strong></span>
                    </div>

                    @if (preview.Warnings.length > 0) {
                        <div class="mj-dimp__diag mj-dimp__diag--warn" data-testid="import-warnings-list">
                            <strong>Warnings ({{ preview.Warnings.length }})</strong>
                            <ul>
                                @for (w of preview.Warnings; track $index) {
                                    <li>[{{ w.Code }}] {{ w.Message }}</li>
                                }
                            </ul>
                        </div>
                    }

                    @if (preview.Losses.length > 0) {
                        <div class="mj-dimp__diag mj-dimp__diag--loss" data-testid="import-losses-list">
                            <strong>Fidelity Losses ({{ preview.Losses.length }})</strong>
                            <ul>
                                @for (l of preview.Losses; track $index) {
                                    <li>[{{ l.Code }}] {{ l.Message }}</li>
                                }
                            </ul>
                            <label class="mj-dimp__ack">
                                <input
                                    type="checkbox"
                                    data-testid="import-accept-losses-checkbox"
                                    [checked]="LossyAccepted"
                                    (change)="OnToggleLossyAccepted($event)"
                                />
                                <span>I acknowledge these fidelity losses and want to proceed.</span>
                            </label>
                        </div>
                    }
                </div>
            }

            <!-- MJ Convention: Confirm on LEFT, Cancel on RIGHT -->
            <div class="mj-dimp__footer">
                <button
                    type="button"
                    mjButton
                    variant="primary"
                    size="sm"
                    data-testid="import-apply-btn"
                    [disabled]="!CanApplyImport"
                    (click)="OnApplyImport()"
                >
                    {{ ImportMode === 'replace' ? 'Replace Diagram' : 'Append Pages' }}
                </button>
                <button
                    type="button"
                    mjButton
                    variant="outline"
                    size="sm"
                    data-testid="import-cancel-btn"
                    (click)="Cancelled.emit()"
                >
                    Cancel
                </button>
            </div>
        </div>
    `,
    styles: [`
        .mj-dimp {
            display: flex;
            flex-direction: column;
            gap: 12px;
            padding: 12px;
            border-radius: 8px;
            background: var(--mj-bg-surface);
            border: 1px solid var(--mj-border-default);
            color: var(--mj-text-primary);
            font-size: 13px;
        }
        .mj-dimp__header {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
        }
        .mj-dimp__formats {
            font-size: 11px;
            color: var(--mj-text-muted);
        }
        .mj-dimp__controls {
            display: flex;
            flex-direction: column;
            gap: 8px;
        }
        .mj-dimp__field {
            display: flex;
            flex-direction: column;
            gap: 4px;
            font-size: 12px;
            color: var(--mj-text-secondary);
        }
        .mj-dimp__select,
        .mj-dimp__textarea {
            padding: 6px 8px;
            border-radius: 6px;
            border: 1px solid var(--mj-border-default);
            background: var(--mj-bg-surface);
            color: var(--mj-text-primary);
            font-size: 12px;
        }
        .mj-dimp__error {
            display: flex;
            align-items: center;
            gap: 6px;
            padding: 8px;
            border-radius: 6px;
            background: var(--mj-status-error-bg);
            color: var(--mj-status-error-text);
            border: 1px solid var(--mj-status-error-border);
            font-size: 12px;
        }
        .mj-dimp__summary {
            display: flex;
            flex-direction: column;
            gap: 8px;
            padding: 8px;
            border-radius: 6px;
            background: var(--mj-bg-surface-card);
            border: 1px solid var(--mj-border-subtle);
        }
        .mj-dimp__meta {
            display: flex;
            flex-wrap: wrap;
            gap: 12px;
            font-size: 12px;
        }
        .mj-dimp__diag {
            padding: 8px;
            border-radius: 6px;
            font-size: 12px;
        }
        .mj-dimp__diag ul {
            margin: 4px 0 0 0;
            padding-left: 16px;
        }
        .mj-dimp__diag--warn {
            background: var(--mj-status-warning-bg);
            color: var(--mj-status-warning-text);
        }
        .mj-dimp__diag--loss {
            background: var(--mj-status-error-bg);
            color: var(--mj-status-error-text);
        }
        .mj-dimp__ack {
            display: flex;
            align-items: center;
            gap: 6px;
            margin-top: 8px;
            font-weight: 600;
        }
        .mj-dimp__footer {
            display: flex;
            align-items: center;
            gap: 8px;
        }
    `],
})
export class DiagramImportComponent {
    private _readOnly = false;

    public ImportMode: DiagramImportMode = 'replace';
    public RawText = '';
    public ErrorMessage: string | null = null;
    public PreviewResult: DiagramImportResult | null = null;
    public LossyAccepted = false;

    @Input()
    public set ReadOnly(value: boolean) {
        this._readOnly = Boolean(value);
    }
    public get ReadOnly(): boolean {
        return this._readOnly;
    }

    @Input() public ExternalError: string | null = null;

    @Output() public readonly ImportConfirmed = new EventEmitter<DiagramImportConfirmEvent>();
    @Output() public readonly Cancelled = new EventEmitter<void>();

    public get CanApplyImport(): boolean {
        if (this._readOnly || !this.PreviewResult) return false;
        if (this.PreviewResult.Losses.length > 0 && !this.LossyAccepted) return false;
        return true;
    }

    public OnModeChange(event: Event): void {
        this.ImportMode = (event.target as HTMLSelectElement).value as DiagramImportMode;
    }

    public OnRawTextInput(event: Event): void {
        this.RawText = (event.target as HTMLTextAreaElement).value;
    }

    public OnToggleLossyAccepted(event: Event): void {
        this.LossyAccepted = (event.target as HTMLInputElement).checked;
    }

    public async OnFileSelected(event: Event): Promise<void> {
        const input = event.target as HTMLInputElement;
        const file = input.files?.[0];
        if (!file) return;
        const bytes = new Uint8Array(await file.arrayBuffer());
        this.PreviewPayload(bytes, file.name);
    }

    public PreviewTextInput(fileName?: string): void {
        this.PreviewPayload(this.RawText, fileName);
    }

    /** Validates and parses a raw string or binary upload without mutating the active diagram (§3.2). */
    public PreviewPayload(input: string | Uint8Array, fileName?: string): void {
        this.ErrorMessage = null;
        this.PreviewResult = null;
        this.LossyAccepted = false;

        const lowerName = (fileName ?? '').trim().toLowerCase();
        if (lowerName.endsWith('.png') || lowerName.endsWith('.pdf')) {
            this.ErrorMessage = `Unsupported import format (${lowerName.endsWith('.png') ? 'PNG' : 'PDF'}): raster and PDF files cannot be imported into MJ Diagrams.`;
            return;
        }
        if (input instanceof Uint8Array) {
            const unsupported = DetectUnsupportedBinaryFormat(input);
            if (unsupported) {
                this.ErrorMessage = `Unsupported import format (${unsupported.toUpperCase()}): raster and PDF files cannot be imported into MJ Diagrams.`;
                return;
            }
        }

        try {
            const archive = CreateDiagramArchiveAdapter();
            this.PreviewResult = ImportDiagram(input, {
                FileName: fileName,
                Archive: archive,
            });
        } catch (err) {
            this.ErrorMessage = err instanceof Error ? err.message : 'Failed to parse diagram input.';
        }
    }

    public OnApplyImport(): void {
        if (!this.CanApplyImport || !this.PreviewResult) return;
        this.ImportConfirmed.emit({
            Document: this.PreviewResult.Document,
            Format: this.PreviewResult.Format,
            Mode: this.ImportMode,
            Warnings: this.PreviewResult.Warnings,
            Losses: this.PreviewResult.Losses,
            LossyAccepted: this.LossyAccepted,
        });
    }
}
