import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component, EventEmitter, HostListener, Input, Output } from '@angular/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { LibraryTransferPanelComponent } from './library-transfer-panel.component';
import type {
    OfficeExportScope,
    OfficeTransferCompletedEventArgs,
    OfficeTransferMode,
} from './office-transfer.types';

/**
 * Drop-in L2 modal dialog wrapper around `<mj-library-transfer-panel>`.
 * Embed anywhere in MJ Explorer or an Open App with 3 lines of HTML — zero Router dependencies.
 */
@Component({
    selector: 'mj-artifact-transfer-dialog',
    standalone: true,
    imports: [CommonModule, LibraryTransferPanelComponent],
    changeDetection: ChangeDetectionStrategy.OnPush,
    templateUrl: './artifact-transfer-dialog.component.html',
    styleUrls: ['./artifact-transfer-dialog.component.css'],
})
export class ArtifactTransferDialogComponent extends BaseAngularComponent {
    @Input() public Open = false;
    @Input() public Title = 'Import & Export';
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
    @Output() public Closed = new EventEmitter<void>();

    @HostListener('document:keydown.escape')
    public OnEscape(): void {
        if (this.Open) {
            this.Close();
        }
    }

    public Close(): void {
        this.Closed.emit();
    }

    public OnCompleted(event: OfficeTransferCompletedEventArgs): void {
        this.TransferCompleted.emit(event);
    }
}
