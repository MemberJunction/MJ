import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, inject, Input, Output } from '@angular/core';
import { MJButtonDirective, MJEmptyStateComponent } from '@memberjunction/ng-ui-components';

/** Validation issue rendered in `<mj-harbor-import-preview>`. */
export interface HarborPreviewIssue {
    /** Severity level controlling badge styling and error grouping. */
    Severity: 'error' | 'warning';
    /** Stable machine-readable validation code. */
    Code: string;
    /** Human-readable explanation. */
    Message: string;
    /** Optional bundle-relative file path. */
    Path?: string;
}

/** Single bundle file metadata displayed in the preview tree. */
export interface HarborPreviewFile {
    /** Canonical POSIX relative path inside the bundle. */
    Path: string;
    /** Logical Harbor file role. */
    Role: 'manifest' | 'instruction' | 'verifier' | 'reward' | 'solution' | 'environment' | 'other';
    /** Exact file size in bytes. */
    ByteSize: number;
    /** SHA-256 digest (`sha256:<hex>`). */
    Sha256: string;
    /** Optional inert UTF-8 text excerpt. */
    TextPreview?: string;
    /** Whether `TextPreview` was truncated by security limits. */
    IsTruncated?: boolean;
}

/** Parsed reward summary displayed in the preview sidebar. */
export interface HarborPreviewReward {
    /** Reward source format (`reward.json` or `reward.txt`). */
    Format: 'reward.json' | 'reward.txt';
    /** Normalized finite aggregate score. */
    Aggregate: number;
    /** Whether the reward indicates a passing result. */
    Passed: boolean;
    /** Per-criterion or per-check subscores. */
    Subscores: Record<string, number>;
    /** Non-fatal parser warnings. */
    Warnings: string[];
}

/** Target `MJ: Tests` field mapping shown before import confirmation. */
export interface HarborPreviewTestMapping {
    /** Suggested `MJ: Tests.Name` value. */
    Name: string;
    /** Suggested `MJ: Tests.Description` value. */
    Description: string;
    /** Suggested `MJ: Tests.MaxExecutionTimeMS` value. */
    MaxExecutionTimeMS: number | null;
    /** Suggested tags list. */
    Tags: string[];
    /** Target `Configuration.schemaVersion`. */
    SchemaVersion: number;
    /** Target `Configuration.harbor.taskId`. */
    TaskId: string;
    /** Target `Configuration.harbor.taskDigestSha256`. */
    TaskDigestSha256: string;
    /** Optional target `Configuration.harbor.imageDigest`. */
    ImageDigest?: string;
    /** Optional target `Configuration.harbor.timeoutSec`. */
    TimeoutSec?: number;
}

/** Browser-safe view model consumed by `<mj-harbor-import-preview>`. */
export interface HarborImportPreviewData {
    /** Harbor task identifier from `task.toml`. */
    TaskId: string;
    /** Optional display title. */
    Title?: string;
    /** Source format (`directory`, `tar`, `tar.gz`, `files`, `export`). */
    SourceFormat: string;
    /** True when zero `error` validation issues exist. */
    IsValid: boolean;
    /** Deterministic SHA-256 bundle digest (`sha256:<hex>`). */
    TaskDigestSha256: string | null;
    /** Container image reference (pinned with `@sha256:` when `HasPinnedImage` is true). */
    ImageDigest?: string;
    /** Whether `ImageDigest` carries an explicit `@sha256:<64-hex>` pin. */
    HasPinnedImage: boolean;
    /** Declared sandbox network policy (`none`, `restricted`, `allow`). */
    NetworkPolicy?: 'none' | 'restricted' | 'allow';
    /** Declared execution timeout in seconds. */
    TimeoutSec?: number;
    /** Total uncompressed size across all bundle files. */
    TotalBytes: number;
    /** Number of bundle files. */
    FileCount: number;
    /** Validation errors and warnings. */
    Issues: HarborPreviewIssue[];
    /** Bundle file summaries for the file tree and inert preview pane. */
    Files: HarborPreviewFile[];
    /** Optional parsed reward summary from `reward.json` / `reward.txt`. */
    Reward?: HarborPreviewReward | null;
    /** Optional target `MJ: Tests` configuration mapping. */
    TargetMapping?: HarborPreviewTestMapping | null;
}

/**
 * Inert L1/L2 Harbor task bundle preview widget (`@memberjunction/ng-testing`).
 *
 * Displays parsed Harbor bundle metadata, deterministic `taskDigestSha256`,
 * validation warnings/errors, target `MJ: Tests` mapping, file tree preview,
 * and optional safe reward summary. Executes zero untrusted code, imports no
 * `@angular/router` or Explorer packages, and uses no browser storage APIs.
 */
@Component({
    standalone: true,
    selector: 'mj-harbor-import-preview',
    imports: [MJButtonDirective, MJEmptyStateComponent],
    templateUrl: './harbor-import-preview.component.html',
    styleUrls: ['./harbor-import-preview.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HarborImportPreviewComponent {
    private readonly cdr = inject(ChangeDetectorRef);
    private _preview: HarborImportPreviewData | null = null;
    private _selectedFilePath: string | null = null;
    private _localSelectedPath: string | null = null;

    /** Parsed Harbor bundle preview data to display. */
    @Input()
    set Preview(value: HarborImportPreviewData | null) {
        this._preview = value;
        this.reconcileSelectedFile();
    }
    get Preview(): HarborImportPreviewData | null {
        return this._preview;
    }

    /** Optional externally controlled selected file path in the bundle tree. */
    @Input()
    set SelectedFilePath(value: string | null) {
        this._selectedFilePath = value;
        this.reconcileSelectedFile();
    }
    get SelectedFilePath(): string | null {
        return this._selectedFilePath;
    }

    /** Whether to render the footer Confirm / Cancel action bar. */
    @Input() ShowActions = true;

    /** Disables action buttons while the parent performs import persistence. */
    @Input() IsBusy = false;

    /** Label displayed on the primary left-side confirmation button. */
    @Input() ConfirmLabel = 'Import Bundle';

    /** Emitted when a user selects a file from the bundle tree. */
    @Output() FileSelected = new EventEmitter<string>();

    /** Emitted when the user clicks the primary confirmation button. */
    @Output() ConfirmImport = new EventEmitter<HarborImportPreviewData>();

    /** Emitted when the user clicks Cancel. */
    @Output() CancelImport = new EventEmitter<void>();

    /** Emitted when the user clicks the Copy Digest action. */
    @Output() CopyDigest = new EventEmitter<string>();

    /** Currently active file path (controlled input wins, otherwise local selection). */
    public get ActiveFilePath(): string | null {
        return this._selectedFilePath ?? this._localSelectedPath;
    }

    /** Currently selected file entry, if any. */
    public get ActiveFile(): HarborPreviewFile | null {
        const files = this._preview?.Files ?? [];
        const activePath = this.ActiveFilePath;
        if (!activePath) {
            return files[0] ?? null;
        }
        return files.find(file => file.Path === activePath) ?? files[0] ?? null;
    }

    /** Validation errors extracted from `Preview.Issues`. */
    public get Errors(): HarborPreviewIssue[] {
        return (this._preview?.Issues ?? []).filter(issue => issue.Severity === 'error');
    }

    /** Validation warnings extracted from `Preview.Issues`. */
    public get Warnings(): HarborPreviewIssue[] {
        return (this._preview?.Issues ?? []).filter(issue => issue.Severity === 'warning');
    }

    /** Reward subscore entries as sortable key/value pairs. */
    public get RewardSubscores(): Array<{ Key: string; Value: number }> {
        const subscores = this._preview?.Reward?.Subscores;
        if (!subscores) {
            return [];
        }
        return Object.entries(subscores).map(([key, value]) => ({ Key: key, Value: value }));
    }

    /** True when the Confirm button should be disabled. */
    public get IsConfirmDisabled(): boolean {
        return !this._preview || !this._preview.IsValid || this.IsBusy;
    }

    /** Selects a file in the preview tree and notifies parent listeners. */
    public OnSelectFile(filePath: string): void {
        this._localSelectedPath = filePath;
        this.FileSelected.emit(filePath);
        this.cdr.markForCheck();
    }

    /** Emits the validated bundle preview to confirm import. */
    public OnConfirm(): void {
        if (this._preview && !this.IsConfirmDisabled) {
            this.ConfirmImport.emit(this._preview);
        }
    }

    /** Emits cancellation event. */
    public OnCancel(): void {
        this.CancelImport.emit();
    }

    /** Emits the bundle's `taskDigestSha256` for clipboard copy by the host. */
    public OnCopyDigest(): void {
        const digest = this._preview?.TaskDigestSha256;
        if (digest) {
            this.CopyDigest.emit(digest);
        }
    }

    /** Formats raw byte counts into compact human-readable strings. */
    public FormatBytes(bytes: number): string {
        if (bytes < 1024) {
            return `${bytes} B`;
        }
        if (bytes < 1024 * 1024) {
            return `${(bytes / 1024).toFixed(1)} KB`;
        }
        return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
    }

    /** Maps a Harbor file role to its Font Awesome icon class. */
    public GetFileIcon(role: HarborPreviewFile['Role']): string {
        switch (role) {
            case 'manifest':
                return 'fa-solid fa-gear';
            case 'instruction':
                return 'fa-regular fa-file-lines';
            case 'verifier':
                return 'fa-solid fa-terminal';
            case 'reward':
                return 'fa-solid fa-trophy';
            case 'solution':
                return 'fa-solid fa-code';
            case 'environment':
                return 'fa-solid fa-cubes';
            default:
                return 'fa-regular fa-file';
        }
    }

    /** Returns formatted JSON for the target `MJ: Tests` `Configuration` mapping. */
    public GetTargetConfigJson(): string {
        const mapping = this._preview?.TargetMapping;
        if (!mapping) {
            return '';
        }
        return JSON.stringify(
            {
                schemaVersion: mapping.SchemaVersion,
                harbor: {
                    taskId: mapping.TaskId,
                    taskDigestSha256: mapping.TaskDigestSha256,
                    ...(mapping.ImageDigest ? { imageDigest: mapping.ImageDigest } : {}),
                    ...(mapping.TimeoutSec !== undefined ? { timeoutSec: mapping.TimeoutSec } : {}),
                },
            },
            null,
            2,
        );
    }

    private reconcileSelectedFile(): void {
        const files = this._preview?.Files ?? [];
        if (files.length === 0) {
            this._localSelectedPath = null;
            return;
        }
        const preferred = this._selectedFilePath ?? this._localSelectedPath;
        if (preferred && files.some(file => file.Path === preferred)) {
            this._localSelectedPath = preferred;
            return;
        }
        this._localSelectedPath = files[0].Path;
    }
}
