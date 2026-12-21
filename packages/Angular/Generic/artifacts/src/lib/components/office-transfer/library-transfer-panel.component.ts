import { CommonModule } from '@angular/common';
import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    EventEmitter,
    Input,
    Output,
    inject,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { type RemoteOpProgress } from '@memberjunction/core';
import {
    ArtifactExportDocumentOperation,
    ArtifactImportDocumentOperation,
    LibraryExportCollectionOperation,
    LibraryImportFolderOperation,
    type ArtifactExportDocumentOutput,
    type ArtifactImportDocumentOutput,
    type LibraryExportCollectionOutput,
    type LibraryImportFolderOutput,
    type OfficeExportMode,
    type OfficeFileFormat,
} from '@memberjunction/core-entities';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import {
    FormatTransferByteSize,
    GetImportFormatBadge,
    SummarizeQueuedFolders,
    SummarizeQueuedFormats,
    TriggerBrowserBase64Download,
    type LibraryExportFormatSelection,
    type OfficeExportScope,
    type OfficeImportConflictPolicy,
    type OfficeTransferCompletedEventArgs,
    type OfficeTransferMode,
    type QueuedImportFilePreview,
    type QueuedImportFolderSummary,
} from './office-transfer.types';

/**
 * Reusable L2 composite panel supporting:
 * - Single-file, `.zip`, and full recursive local folder import (via `webkitdirectory` & drag-and-drop)
 * - Folder tree & format badge preview, conflict policy, native comments & tracked changes toggle
 * - Single artifact, selected artifacts, collection tree, or full Library export
 * - Lossless OpenXML (`.docx`, `.xlsx`, `.pptx`) & OpenDocument (`.odt`, `.ods`, `.odp`) + Markdown/CSV
 * - Live `RemoteOperationProgress` bar + Fidelity & Transfer Summary
 *
 * Strictly zero `@angular/router` or Explorer dependencies — embeddable in any MJ or Open App view.
 */
@Component({
    selector: 'mj-library-transfer-panel',
    standalone: true,
    imports: [CommonModule, FormsModule, MJButtonDirective],
    changeDetection: ChangeDetectionStrategy.OnPush,
    templateUrl: './library-transfer-panel.component.html',
    styleUrls: ['./library-transfer-panel.component.css'],
})
export class LibraryTransferPanelComponent extends BaseAngularComponent {
    private readonly cdr = inject(ChangeDetectorRef);

    @Input() public Mode: OfficeTransferMode = 'import';
    @Input() public TargetCollectionID: string | null = null;
    @Input() public TargetCollectionName: string | null = null;
    @Input() public ArtifactID: string | null = null;
    @Input() public ArtifactName: string | null = null;
    @Input() public ArtifactTypeName: string | null = null;
    @Input() public SelectedArtifactIDs: string[] = [];
    @Input() public ExportScope: OfficeExportScope = 'library';
    @Input() public ShowModeTabs = true;
    @Input() public AutoDownload = true;

    @Output() public TransferCompleted = new EventEmitter<OfficeTransferCompletedEventArgs>();
    @Output() public CloseRequested = new EventEmitter<void>();

    // Import state
    public IsDragOver = false;
    public QueuedFiles: QueuedImportFilePreview[] = [];
    public FormatChips: Array<{ Label: string; Count: number }> = [];
    public FolderSummaries: QueuedImportFolderSummary[] = [];
    public ConflictPolicy: OfficeImportConflictPolicy = 'NewVersion';
    public ImportCommentsAndSuggestions = true;
    public PreserveSourceArchive = true;

    // Export state
    public FormatConfig: LibraryExportFormatSelection = {
        Doc: 'docx',
        Sheet: 'xlsx',
        Slide: 'pptx',
        SingleFormat: 'docx',
        ExportMode: 'markup',
        IncludeSubcollections: true,
        IncludeManifest: true,
    };

    // Execution & feedback state
    public IsRunning = false;
    public ProgressPercent = 0;
    public ProgressMessage = '';
    public ErrorMessage: string | null = null;
    public SingleImportResult: ArtifactImportDocumentOutput | null = null;
    public SingleExportResult: ArtifactExportDocumentOutput | null = null;
    public LibraryImportResult: LibraryImportFolderOutput | null = null;
    public LibraryExportResult: LibraryExportCollectionOutput | null = null;

    public readonly FormatBytes = FormatTransferByteSize;

    public get IsSingleFileImport(): boolean {
        return (
            this.QueuedFiles.length === 1 &&
            !this.QueuedFiles[0].FileName.toLowerCase().endsWith('.zip') &&
            !this.QueuedFiles[0].RelativePath.includes('/')
        );
    }

    public get SingleFormatOptions(): Array<{ Value: OfficeFileFormat; Label: string; Sublabel: string }> {
        if (this.ArtifactTypeName === 'Excel Spreadsheet') {
            return [
                { Value: 'xlsx', Label: 'Excel (.xlsx)', Sublabel: 'Lossless OpenXML' },
                { Value: 'ods', Label: 'Calc (.ods)', Sublabel: 'OpenDocument' },
                { Value: 'csv', Label: 'CSV (.csv)', Sublabel: 'Plain table' },
            ];
        }
        if (this.ArtifactTypeName === 'Presentation') {
            return [
                { Value: 'pptx', Label: 'PowerPoint (.pptx)', Sublabel: 'Lossless OpenXML' },
                { Value: 'odp', Label: 'Impress (.odp)', Sublabel: 'OpenDocument' },
            ];
        }
        return [
            { Value: 'docx', Label: 'Word (.docx)', Sublabel: 'Lossless OpenXML' },
            { Value: 'odt', Label: 'Writer (.odt)', Sublabel: 'OpenDocument' },
            { Value: 'md', Label: 'Markdown (.md)', Sublabel: 'Portable text' },
        ];
    }

    public get CanStartImport(): boolean {
        return !this.IsRunning && this.QueuedFiles.length > 0;
    }

    public get CanStartExport(): boolean {
        if (this.IsRunning) return false;
        if (this.ExportScope === 'artifact') return Boolean(this.ArtifactID);
        if (this.ExportScope === 'selection') return this.SelectedArtifactIDs.length > 0;
        if (this.ExportScope === 'collection') return Boolean(this.TargetCollectionID);
        return true;
    }

    public get HasSummary(): boolean {
        return Boolean(
            this.SingleImportResult ||
                this.SingleExportResult ||
                this.LibraryImportResult ||
                this.LibraryExportResult
        );
    }

    public SetMode(mode: OfficeTransferMode): void {
        this.Mode = mode;
        this.ErrorMessage = null;
        this.cdr.markForCheck();
    }

    public SetExportMode(mode: OfficeExportMode): void {
        this.FormatConfig = { ...this.FormatConfig, ExportMode: mode };
        this.cdr.markForCheck();
    }

    public OnFilesPicked(event: Event): void {
        const input = event.target as HTMLInputElement;
        if (!input.files || input.files.length === 0) return;
        const added: QueuedImportFilePreview[] = [];
        for (let i = 0; i < input.files.length; i++) {
            const file = input.files[i];
            const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
            added.push({
                RelativePath: rel,
                FileName: file.name,
                SizeBytes: file.size,
                FormatBadge: GetImportFormatBadge(file.name),
                FileRef: file,
            });
        }
        this.appendQueuedFiles(added);
        input.value = '';
    }

    public OnDragOver(event: DragEvent): void {
        event.preventDefault();
        if (!this.IsDragOver) {
            this.IsDragOver = true;
            this.cdr.markForCheck();
        }
    }

    public OnDragLeave(): void {
        this.IsDragOver = false;
        this.cdr.markForCheck();
    }

    public async OnDrop(event: DragEvent): Promise<void> {
        event.preventDefault();
        this.IsDragOver = false;
        const items = event.dataTransfer?.items;
        const collected: QueuedImportFilePreview[] = [];

        if (items && items.length > 0) {
            for (let i = 0; i < items.length; i++) {
                const entry = (items[i] as DataTransferItem & { webkitGetAsEntry?: () => FileSystemEntry | null })
                    .webkitGetAsEntry?.();
                if (entry) {
                    await this.walkFileSystemEntry(entry, '', collected);
                } else {
                    const file = items[i].getAsFile();
                    if (file) {
                        collected.push({
                            RelativePath: file.name,
                            FileName: file.name,
                            SizeBytes: file.size,
                            FormatBadge: GetImportFormatBadge(file.name),
                            FileRef: file,
                        });
                    }
                }
            }
        } else if (event.dataTransfer?.files) {
            for (let i = 0; i < event.dataTransfer.files.length; i++) {
                const file = event.dataTransfer.files[i];
                collected.push({
                    RelativePath: file.name,
                    FileName: file.name,
                    SizeBytes: file.size,
                    FormatBadge: GetImportFormatBadge(file.name),
                    FileRef: file,
                });
            }
        }
        this.appendQueuedFiles(collected);
    }

    public ClearQueue(): void {
        this.QueuedFiles = [];
        this.FormatChips = [];
        this.FolderSummaries = [];
        this.ErrorMessage = null;
        this.clearResults();
        this.cdr.markForCheck();
    }

    public async StartImport(): Promise<void> {
        if (!this.CanStartImport) return;
        this.IsRunning = true;
        this.ErrorMessage = null;
        this.ProgressPercent = 5;
        this.ProgressMessage = 'Encoding files for transfer…';
        this.clearResults();
        this.cdr.markForCheck();

        try {
            if (this.IsSingleFileImport) {
                const file = this.QueuedFiles[0];
                const base64 = await this.readFileAsBase64(file.FileRef);
                this.ProgressPercent = 45;
                this.ProgressMessage = `Importing ${file.FileName}…`;
                this.cdr.markForCheck();

                const res = await new ArtifactImportDocumentOperation().Execute(
                    {
                        FileName: file.FileName,
                        Base64Bytes: base64,
                        MimeType: file.FileRef.type || null,
                        CollectionID: this.TargetCollectionID,
                        ExistingArtifactID: this.ArtifactID,
                        ImportCommentsAndSuggestions: this.ImportCommentsAndSuggestions,
                        PreserveSourceArchive: this.PreserveSourceArchive,
                    },
                    { provider: this.ProviderToUse }
                );
                if (!res.Success || !res.Output) {
                    throw new Error(res.ErrorMessage || 'Failed to import document.');
                }
                this.SingleImportResult = res.Output;
                this.ProgressPercent = 100;
                this.ProgressMessage = res.Output.FidelityReport.SummaryText;
                this.TransferCompleted.emit({ Mode: 'import', SingleImportResult: res.Output });
            } else {
                const zipCandidate =
                    this.QueuedFiles.length === 1 && this.QueuedFiles[0].FileName.toLowerCase().endsWith('.zip')
                        ? this.QueuedFiles[0]
                        : null;
                const payload = zipCandidate
                    ? {
                          TargetCollectionID: this.TargetCollectionID,
                          ZipBase64Bytes: await this.readFileAsBase64(zipCandidate.FileRef),
                          ConflictPolicy: this.ConflictPolicy,
                          ImportCommentsAndSuggestions: this.ImportCommentsAndSuggestions,
                          PreserveSourceArchive: this.PreserveSourceArchive,
                      }
                    : {
                          TargetCollectionID: this.TargetCollectionID,
                          Files: await Promise.all(
                              this.QueuedFiles.map(async (f) => ({
                                  RelativePath: f.RelativePath,
                                  FileName: f.FileName,
                                  Base64Bytes: await this.readFileAsBase64(f.FileRef),
                                  MimeType: f.FileRef.type || null,
                              }))
                          ),
                          ConflictPolicy: this.ConflictPolicy,
                          ImportCommentsAndSuggestions: this.ImportCommentsAndSuggestions,
                          PreserveSourceArchive: this.PreserveSourceArchive,
                      };

                const res = await new LibraryImportFolderOperation().Execute(payload, {
                    provider: this.ProviderToUse,
                    onProgress: (p) => this.handleProgress(p),
                });
                if (!res.Success || !res.Output) {
                    throw new Error(res.ErrorMessage || 'Folder import failed.');
                }
                this.LibraryImportResult = res.Output;
                this.ProgressPercent = 100;
                this.ProgressMessage = res.Output.FidelitySummary;
                this.TransferCompleted.emit({ Mode: 'import', LibraryImportResult: res.Output });
            }
        } catch (err) {
            this.ErrorMessage = err instanceof Error ? err.message : String(err);
        } finally {
            this.IsRunning = false;
            this.cdr.markForCheck();
        }
    }

    public async StartExport(): Promise<void> {
        if (!this.CanStartExport) return;
        this.IsRunning = true;
        this.ErrorMessage = null;
        this.ProgressPercent = 10;
        this.ProgressMessage = 'Preparing export package…';
        this.clearResults();
        this.cdr.markForCheck();

        try {
            if (this.ExportScope === 'artifact' && this.ArtifactID) {
                const res = await new ArtifactExportDocumentOperation().Execute(
                    {
                        ArtifactID: this.ArtifactID,
                        TargetFormat: this.FormatConfig.SingleFormat,
                        ExportMode: this.FormatConfig.ExportMode,
                        IncludeComments: this.FormatConfig.ExportMode === 'markup',
                        IncludeSuggestions: this.FormatConfig.ExportMode === 'markup',
                    },
                    { provider: this.ProviderToUse }
                );
                if (!res.Success || !res.Output) {
                    throw new Error(res.ErrorMessage || 'Failed to export artifact.');
                }
                this.SingleExportResult = res.Output;
                this.ProgressPercent = 100;
                this.ProgressMessage = res.Output.FidelityReport.SummaryText;
                if (this.AutoDownload) {
                    TriggerBrowserBase64Download(res.Output.Base64Bytes, res.Output.FileName, res.Output.MimeType);
                }
                this.TransferCompleted.emit({ Mode: 'export', SingleExportResult: res.Output });
            } else {
                const res = await new LibraryExportCollectionOperation().Execute(
                    {
                        CollectionID: this.ExportScope === 'collection' ? this.TargetCollectionID : null,
                        IncludeSubcollections: this.FormatConfig.IncludeSubcollections,
                        ArtifactIDs: this.ExportScope === 'selection' ? this.SelectedArtifactIDs : null,
                        TargetFormats: {
                            Doc: this.FormatConfig.Doc,
                            Sheet: this.FormatConfig.Sheet,
                            Slide: this.FormatConfig.Slide,
                        },
                        ExportMode: this.FormatConfig.ExportMode,
                        IncludeManifest: this.FormatConfig.IncludeManifest,
                    },
                    {
                        provider: this.ProviderToUse,
                        onProgress: (p) => this.handleProgress(p),
                    }
                );
                if (!res.Success || !res.Output) {
                    throw new Error(res.ErrorMessage || 'Library export failed.');
                }
                this.LibraryExportResult = res.Output;
                this.ProgressPercent = 100;
                this.ProgressMessage = `Exported ${res.Output.ExportedCount} artifact(s) into ${res.Output.FileName}.`;
                if (this.AutoDownload) {
                    TriggerBrowserBase64Download(
                        res.Output.ZipBase64Bytes,
                        res.Output.FileName,
                        res.Output.MimeType
                    );
                }
                this.TransferCompleted.emit({ Mode: 'export', LibraryExportResult: res.Output });
            }
        } catch (err) {
            this.ErrorMessage = err instanceof Error ? err.message : String(err);
        } finally {
            this.IsRunning = false;
            this.cdr.markForCheck();
        }
    }

    private handleProgress(progress: RemoteOpProgress): void {
        const total = progress.Total && progress.Total > 0 ? progress.Total : 1;
        const processed = progress.Processed ?? 0;
        this.ProgressPercent = Math.min(99, Math.max(5, Math.round((processed / total) * 100)));
        this.ProgressMessage = progress.Message || `Processing ${processed}/${total}…`;
        this.cdr.markForCheck();
    }

    private appendQueuedFiles(added: QueuedImportFilePreview[]): void {
        if (added.length === 0) return;
        const next = [...this.QueuedFiles, ...added];
        this.QueuedFiles = next;
        this.FormatChips = SummarizeQueuedFormats(next);
        this.FolderSummaries = SummarizeQueuedFolders(next);
        this.ErrorMessage = null;
        this.clearResults();
        this.cdr.markForCheck();
    }

    private clearResults(): void {
        this.SingleImportResult = null;
        this.SingleExportResult = null;
        this.LibraryImportResult = null;
        this.LibraryExportResult = null;
    }

    private async walkFileSystemEntry(
        entry: FileSystemEntry,
        prefix: string,
        out: QueuedImportFilePreview[]
    ): Promise<void> {
        if (entry.isFile) {
            const file = await new Promise<File>((resolve, reject) => {
                (entry as FileSystemFileEntry).file(resolve, reject);
            });
            const rel = prefix ? `${prefix}/${file.name}` : file.name;
            out.push({
                RelativePath: rel,
                FileName: file.name,
                SizeBytes: file.size,
                FormatBadge: GetImportFormatBadge(file.name),
                FileRef: file,
            });
            return;
        }
        if (entry.isDirectory) {
            const reader = (entry as FileSystemDirectoryEntry).createReader();
            const children = await new Promise<FileSystemEntry[]>((resolve, reject) => {
                reader.readEntries(resolve, reject);
            });
            const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
            for (const child of children) {
                await this.walkFileSystemEntry(child, nextPrefix, out);
            }
        }
    }

    private async readFileAsBase64(file: File): Promise<string> {
        const buffer = await file.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        let binary = '';
        const chunkSize = 0x8000;
        for (let i = 0; i < bytes.byteLength; i += chunkSize) {
            binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
        }
        return btoa(binary);
    }
}
