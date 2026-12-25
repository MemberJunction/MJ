import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnInit,
  Output,
  inject,
} from '@angular/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import type { InboxRecordTimelineItem } from '@memberjunction/inbox-core';
import { InboxRemoteDataAdapter } from './inbox-remote-adapter';

/** Event emitted when the user clicks a snapshot item in `<mj-inbox-record-timeline>`. */
export class TimelineThreadOpenRequestedEventArgs {
  constructor(
    public readonly ThreadID: string,
    public readonly SnapshotID: string,
  ) {}
}

/**
 * L3A Embedded Record Timeline widget (`<mj-inbox-record-timeline [EntityName] [RecordID]>`).
 * Mounts on Member / Organization / Deal / Order / Issue forms to display team-visible,
 * redacted Shared Snapshots via `Inbox.ListSnapshotsForRecord` using `this.ProviderToUse`.
 * Strictly Router-free and Explorer-free.
 */
@Component({
  standalone: true,
  selector: 'mj-inbox-record-timeline',
  host: {
    'data-mj-ui-layer': 'L3A',
    'data-mj-ui-name': 'mj-inbox-record-timeline',
  },
  template: `
    <section class="mj-inbox-record-timeline" aria-label="Linked Inbox snapshots" data-testid="inbox-record-timeline">
      @if (IsLoading) {
        <div class="mj-inbox-card-row" data-testid="inbox-timeline-loading">
          <span>Loading linked Inbox snapshots...</span>
        </div>
      } @else if (AccessDeniedReason) {
        <div class="mj-inbox-preflight" data-testid="inbox-timeline-denied">
          {{ AccessDeniedReason }}
        </div>
      } @else if (Snapshots.length === 0) {
        <div class="mj-inbox-card-row" data-testid="inbox-timeline-empty">
          <span>No Shared Snapshots attached to this record yet.</span>
        </div>
      } @else {
        @for (item of Snapshots; track item.ID) {
          <article class="mj-inbox-timeline-item" [attr.data-testid]="'inbox-timeline-item-' + item.ID">
            <div class="mj-inbox-thread-top">
              <strong>{{ item.SinkDisplayName || item.SinkDriverClass || 'Shared Snapshot' }}</strong>
              @if (item.PromotedAt) {
                <span class="mj-inbox-mono-tag">{{ item.PromotedAt }}</span>
              }
            </div>
            <div class="mj-inbox-rail-item-sub">
              @if (item.RedactionCount > 0) {
                <span>{{ item.RedactionCount }} redaction(s) applied</span>
              } @else {
                <span>Redacted Shared Snapshot</span>
              }
            </div>
            <div class="mj-inbox-msg-body" [attr.data-testid]="'inbox-timeline-body-' + item.ID">{{ item.RedactedSnapshotText }}</div>
            @if (item.ThreadID) {
              <div>
                <button
                  type="button"
                  class="mj-inbox-btn-subtle"
                  [attr.data-testid]="'inbox-timeline-open-' + item.ID"
                  (click)="OnOpenThread(item)"
                >
                  Open in Inbox
                </button>
              </div>
            }
          </article>
        }
      }
    </section>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJInboxRecordTimelineComponent extends BaseAngularComponent implements OnInit {
  private readonly cdr = inject(ChangeDetectorRef);

  private entityName = '';
  private recordID = '';
  private isInitialized = false;

  public IsLoading = false;
  public AccessDeniedReason: string | null = null;
  public Snapshots: InboxRecordTimelineItem[] = [];

  @Input()
  public set EntityName(value: string | null | undefined) {
    const next = (value ?? '').trim();
    if (next === this.entityName) return;
    this.entityName = next;
    if (this.isInitialized) {
      void this.LoadSnapshots();
    }
  }
  public get EntityName(): string {
    return this.entityName;
  }

  @Input()
  public set RecordID(value: string | null | undefined) {
    const next = (value ?? '').trim();
    if (next === this.recordID) return;
    this.recordID = next;
    if (this.isInitialized) {
      void this.LoadSnapshots();
    }
  }
  public get RecordID(): string {
    return this.recordID;
  }

  @Output() public readonly ThreadOpenRequested =
    new EventEmitter<TimelineThreadOpenRequestedEventArgs>();

  public async ngOnInit(): Promise<void> {
    this.isInitialized = true;
    await this.LoadSnapshots();
  }

  public async LoadSnapshots(): Promise<void> {
    if (!this.entityName || !this.recordID) {
      this.Snapshots = [];
      this.AccessDeniedReason = null;
      this.cdr.markForCheck();
      return;
    }

    this.IsLoading = true;
    this.AccessDeniedReason = null;
    this.cdr.markForCheck();

    let provider = this.Provider;
    if (!provider) {
      try {
        provider = this.ProviderToUse;
      } catch {
        provider = null;
      }
    }
    if (!provider) {
      this.Snapshots = [];
      this.IsLoading = false;
      this.cdr.markForCheck();
      return;
    }

    try {
      const adapter = new InboxRemoteDataAdapter(provider);
      const res = await adapter.ListSnapshotsForRecord(this.entityName, this.recordID);
      if (!res.Allowed) {
        this.Snapshots = [];
        this.AccessDeniedReason = res.Reason ?? 'Access denied for this record timeline.';
      } else {
        this.Snapshots = res.Items;
      }
    } catch (error) {
      this.Snapshots = [];
      this.AccessDeniedReason = error instanceof Error ? error.message : String(error);
    } finally {
      this.IsLoading = false;
      this.cdr.markForCheck();
    }
  }

  public OnOpenThread(item: InboxRecordTimelineItem): void {
    if (!item.ThreadID) return;
    this.ThreadOpenRequested.emit(
      new TimelineThreadOpenRequestedEventArgs(item.ThreadID, item.ID),
    );
  }
}
