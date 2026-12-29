import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  Output,
  inject,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MJAlertComponent, MJButtonDirective, MJDialogActionsComponent, MJDialogComponent } from '@memberjunction/ng-ui-components';
import {
  type MediaStudioPublishMetadata,
  type MediaStudioPublishTargetKind,
} from './media-studio.types';

/** Payload emitted when the user confirms 1-click Publish in {@link MediaPublishModalComponent}. */
export interface MediaPublishConfirmEvent {
  Title: string;
  Description: string;
  TargetKind: MediaStudioPublishTargetKind;
}

/**
 * 1-click Governed Publish modal for Image, Video, and Audio Cut artifacts.
 * Surfaces audience, sources, restricted-data disclosure (Decision D5), as-of date,
 * and estimated cost before creating/versioning a linked `ContentMode = 'File'` child artifact.
 */
@Component({
  standalone: true,
  selector: 'mj-media-publish-modal',
  imports: [CommonModule, FormsModule, MJDialogComponent, MJDialogActionsComponent, MJButtonDirective, MJAlertComponent],
  templateUrl: './media-publish-modal.component.html',
  styleUrls: ['./media-publish-modal.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MediaPublishModalComponent {
  private readonly cdr = inject(ChangeDetectorRef);

  private _visible = false;
  private _metadata: MediaStudioPublishMetadata | null = null;

  public DraftTitle = '';
  public DraftDescription = '';

  @Input() IsPublishing = false;
  @Input() IsLoadingGovernance = false;
  @Input() GovernanceVerified = true;
  @Input() AllowAudioCutToggle = false;
  @Input() ErrorMessage: string | null = null;

  @Input()
  public get Visible(): boolean {
    return this._visible;
  }
  public set Visible(value: boolean) {
    const next = Boolean(value);
    if (next && !this._visible && this._metadata) {
      this.DraftTitle = this._metadata.DefaultTitle;
      this.lastDefaultTitle = this._metadata.DefaultTitle;
      this.DraftDescription = '';
    }
    this._visible = next;
    this.cdr.markForCheck();
  }

  private lastDefaultTitle = '';

  @Input()
  public get Metadata(): MediaStudioPublishMetadata | null {
    return this._metadata;
  }
  public set Metadata(value: MediaStudioPublishMetadata | null) {
    this._metadata = value;
    if (value) {
      const trimmedDraft = this.DraftTitle.trim();
      const userEdited = trimmedDraft.length > 0 && trimmedDraft !== this.lastDefaultTitle.trim();
      if (!userEdited) {
        this.DraftTitle = value.DefaultTitle;
      }
      this.lastDefaultTitle = value.DefaultTitle;
    }
    this.cdr.markForCheck();
  }

  @Output() TargetKindChanged = new EventEmitter<MediaStudioPublishTargetKind>();
  @Output() RetryGovernance = new EventEmitter<void>();
  @Output() Confirmed = new EventEmitter<MediaPublishConfirmEvent>();
  @Output() Cancelled = new EventEmitter<void>();

  public get DialogTitle(): string {
    const kind = this._metadata?.TargetKind ?? 'Image';
    if (kind === 'Audio') {
      return 'Publish Audio Cut';
    }
    if (kind === 'Video') {
      return 'Publish Video';
    }
    return 'Publish Image';
  }

  public get PrimaryActionLabel(): string {
    const kind = this._metadata?.TargetKind ?? 'Image';
    if (kind === 'Audio') {
      return 'Publish Audio Cut';
    }
    if (kind === 'Video') {
      return 'Publish Video';
    }
    return 'Publish Image';
  }

  public get FormattedEstimatedCost(): string {
    const cost = this._metadata?.EstimatedCost;
    if (cost == null || !Number.isFinite(cost)) {
      return '—';
    }
    return `$${cost.toFixed(2)} USD`;
  }

  public get CanConfirm(): boolean {
    return Boolean(
      !this.IsPublishing &&
        !this.IsLoadingGovernance &&
        this.GovernanceVerified &&
        this._metadata &&
        this._metadata.SourceFileID &&
        this.DraftTitle.trim().length > 0,
    );
  }

  public OnSelectTargetKind(kind: MediaStudioPublishTargetKind): void {
    this.TargetKindChanged.emit(kind);
  }

  public OnRetryGovernance(): void {
    if (!this.IsLoadingGovernance && !this.IsPublishing) {
      this.RetryGovernance.emit();
    }
  }

  public OnConfirm(): void {
    if (!this.CanConfirm || !this._metadata) {
      return;
    }
    this.Confirmed.emit({
      Title: this.DraftTitle.trim(),
      Description: this.DraftDescription.trim(),
      TargetKind: this._metadata.TargetKind,
    });
  }

  public OnCancel(): void {
    if (!this.IsPublishing) {
      this.Cancelled.emit();
    }
  }
}
