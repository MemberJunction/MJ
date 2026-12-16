import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import { FormatMeetingElapsed, FormatMeetingTimestamp, ParseMeetingDate } from '@memberjunction/livekit-room-core';

/** An MJ record this meeting is about (e.g. the Account or Deal it was scheduled from), shown as a chip. */
export interface MeetLinkedRecord {
  /** The MJ entity name (e.g. `Accounts`). */
  EntityName: string;
  /** The record's primary-key value (compact URL-segment form for composite keys). */
  RecordID: string;
  /** The chip label (the record's name). */
  Label: string;
  /** Optional Font Awesome icon class for the chip (defaults to a link icon). */
  Icon?: string | null;
}

/** An MJ action an agent proposed during the call, awaiting a human's approval. */
export interface MeetProposedAction {
  /** Stable id (the host's key for executing it). */
  ID: string;
  /** One-line summary, e.g. `Create Task: Send revised MSA`. */
  Title: string;
  /** Supporting detail, e.g. owner, due date, confidence. */
  Detail?: string | null;
  /** Who proposed it (an agent's name). */
  ProposedBy?: string | null;
}

/** Lifecycle of a proposed action in the AI Memory drawer. */
export type MeetProposedActionStatus = 'Pending' | 'Approving' | 'Approved' | 'Failed';

/** A proposed action plus its in-room state, as the drawer renders it. */
export interface MeetProposedActionView extends MeetProposedAction {
  Status: MeetProposedActionStatus;
  /** Why the last approval failed, when it did. */
  Error?: string | null;
}

/** Kind of a live memory timeline entry. */
export type MeetMemoryNoteKind = 'decision' | 'note' | 'agent';

/** One timestamped entry of the live Decisions & Notes timeline. */
export interface MeetMemoryNote {
  /** Stable id (dedupes repeated pushes). */
  ID: string;
  Kind: MeetMemoryNoteKind;
  Text: string;
  /** When it was captured. */
  At: Date | string;
  /** Who said or captured it (person or agent name). */
  Author?: string | null;
}

/**
 * Formats a timeline entry's timestamp: elapsed call time (`14:10`) when the call start is known and the entry is after
 * it, else the local wall-clock time.
 */
export function FormatMeetMemoryNoteTime(at: Date | string, callStartedAt: Date | string | null | undefined): string {
  const when = ParseMeetingDate(at);
  if (!when) {
    return '';
  }
  const start = ParseMeetingDate(callStartedAt ?? null);
  if (start && when.getTime() >= start.getTime()) {
    return FormatMeetingElapsed(when.getTime() - start.getTime());
  }
  return FormatMeetingTimestamp(when, { Style: 'time' });
}

/**
 * `mj-meet-memory-drawer` — the live **AI Memory** drawer tab of an MJ Meet room: Linked MJ Records chips, Proposed MJ
 * Actions with human-in-the-loop Approve / Dismiss, and the Live Decisions & Notes timeline. Presentational: the room
 * owns the proposals' state and executes approvals; this component only renders and reports clicks.
 */
@Component({
  selector: 'mj-meet-memory-drawer',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MJButtonDirective],
  template: `
    <div class="mj-mem" data-testid="mj-memory-drawer">
      <section class="mj-mem__block" data-testid="mj-memory-linked">
        <h4 class="mj-mem__head">Linked MJ Records</h4>
        @if (LinkedRecords.length) {
          <div class="mj-mem__chips">
            @for (r of LinkedRecords; track r.EntityName + ':' + r.RecordID) {
              <button type="button" class="mj-mem__chip" [title]="r.EntityName + ': ' + r.Label"
                [attr.data-testid]="'mj-memory-linked-' + r.RecordID" (click)="LinkedRecordClicked.emit(r)">
                <i [class]="r.Icon || 'fa-solid fa-link'" aria-hidden="true"></i>
                <span>{{ r.Label }}</span>
              </button>
            }
          </div>
        } @else {
          <p class="mj-mem__empty" data-testid="mj-memory-linked-empty">This meeting is not linked to an MJ record.</p>
        }
      </section>

      <section class="mj-mem__block" data-testid="mj-memory-proposals">
        <h4 class="mj-mem__head">Proposed MJ Actions (Approve to Execute)</h4>
        @for (p of ProposedActions; track p.ID) {
          <div class="mj-mem__proposal" [class.mj-mem__proposal--done]="p.Status === 'Approved'" [attr.data-testid]="'mj-memory-proposal-' + p.ID">
            <strong class="mj-mem__proposal-title">{{ p.Title }}</strong>
            @if (p.Detail || p.ProposedBy) {
              <small class="mj-mem__proposal-detail">{{ p.Detail }}@if (p.Detail && p.ProposedBy) { · }@if (p.ProposedBy) {Proposed by {{ p.ProposedBy }}}</small>
            }
            @if (p.Status === 'Approved') {
              <span class="mj-mem__approved" data-testid="mj-memory-proposal-approved">
                <i class="fa-solid fa-circle-check" aria-hidden="true"></i> Approved &amp; saved to MJ
              </span>
            } @else {
              @if (p.Status === 'Failed' && p.Error) {
                <p class="mj-mem__error" role="alert">{{ p.Error }}</p>
              }
              @if (!CanExecuteActions) {
                <p class="mj-mem__unavailable" data-testid="mj-memory-proposal-unavailable">
                  <i class="fa-solid fa-circle-info" aria-hidden="true"></i> {{ UnavailableMessage }}
                </p>
              }
              <div class="mj-mem__proposal-actions">
                <button type="button" mjButton Variant="primary" Size="sm" [disabled]="p.Status === 'Approving' || !CanExecuteActions"
                  [attr.title]="CanExecuteActions ? null : UnavailableMessage"
                  data-testid="mj-memory-proposal-approve" (click)="Approve.emit(p)">
                  <i class="fa-solid" [class.fa-check]="p.Status !== 'Approving'" [class.fa-spinner]="p.Status === 'Approving'" [class.fa-spin]="p.Status === 'Approving'" aria-hidden="true"></i>
                  <span>{{ p.Status === 'Approving' ? 'Approving…' : 'Approve' }}</span>
                </button>
                <button type="button" mjButton Variant="flat" Size="sm" [disabled]="p.Status === 'Approving'"
                  data-testid="mj-memory-proposal-dismiss" (click)="Dismiss.emit(p)">
                  Dismiss
                </button>
              </div>
            }
          </div>
        } @empty {
          <p class="mj-mem__empty" data-testid="mj-memory-proposals-empty">
            No proposed actions yet. When an agent proposes an MJ action, approve it here before it runs.
          </p>
        }
      </section>

      <section class="mj-mem__block" data-testid="mj-memory-notes">
        <h4 class="mj-mem__head">Live Decisions &amp; Notes</h4>
        @for (n of Notes; track n.ID) {
          <div class="mj-mem__note" [class.mj-mem__note--agent]="n.Kind === 'agent'" [attr.data-testid]="'mj-memory-note-' + n.ID">
            <span class="mj-mem__ts">{{ NoteTime(n) }}</span>
            @if (n.Kind === 'decision') {
              <strong>Decision:</strong>
            } @else if (n.Author) {
              <strong>{{ n.Author }}:</strong>
            }
            {{ n.Text }}
          </div>
        } @empty {
          <p class="mj-mem__empty" data-testid="mj-memory-notes-empty">Decisions and notes will appear here as the meeting goes on.</p>
        }
      </section>
    </div>
  `,
  styles: [
    `
      .mj-mem {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-3, 12px);
        padding: var(--mj-space-3, 12px);
      }
      .mj-mem__block {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-2, 8px);
      }
      .mj-mem__head {
        margin: 0;
        font-size: 0.6875rem;
        font-weight: var(--mj-font-semibold, 600);
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--mj-text-muted);
      }
      .mj-mem__chips {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }
      .mj-mem__chip {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 3px 10px;
        border: 1px solid color-mix(in srgb, var(--mj-brand-primary) 35%, transparent);
        border-radius: 999px;
        cursor: pointer;
        font-size: 0.75rem;
        color: var(--mj-brand-primary);
        background: color-mix(in srgb, var(--mj-brand-primary) 10%, transparent);
      }
      .mj-mem__chip:hover,
      .mj-mem__chip:focus-visible {
        background: color-mix(in srgb, var(--mj-brand-primary) 18%, transparent);
      }
      .mj-mem__proposal {
        display: flex;
        flex-direction: column;
        gap: 4px;
        padding: 10px;
        border: 1px solid var(--mj-border-default);
        border-radius: var(--mj-radius-md, 8px);
        background: var(--mj-bg-surface-card);
      }
      .mj-mem__proposal--done {
        border-color: var(--mj-status-success-border);
      }
      .mj-mem__proposal-title {
        font-size: 0.8125rem;
        color: var(--mj-text-primary);
      }
      .mj-mem__proposal-detail {
        font-size: 0.75rem;
        color: var(--mj-text-secondary);
      }
      .mj-mem__proposal-actions {
        display: flex;
        gap: 6px;
        margin-top: 4px;
      }
      .mj-mem__approved {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: 0.75rem;
        font-weight: var(--mj-font-semibold, 600);
        color: var(--mj-status-success-text);
      }
      .mj-mem__error {
        margin: 0;
        font-size: 0.75rem;
        color: var(--mj-status-error-text);
      }
      .mj-mem__note {
        padding: 6px 8px;
        border-left: 2px solid var(--mj-border-default);
        font-size: 0.8125rem;
        color: var(--mj-text-primary);
      }
      .mj-mem__note--agent {
        border-left-color: var(--mj-text-violet);
      }
      .mj-mem__ts {
        margin-right: 6px;
        font-variant-numeric: tabular-nums;
        font-size: 0.6875rem;
        color: var(--mj-text-muted);
      }
      .mj-mem__empty {
        margin: 0;
        font-size: 0.75rem;
        color: var(--mj-text-muted);
      }
      .mj-mem__unavailable {
        margin: 0;
        font-size: 0.75rem;
        color: var(--mj-text-secondary);
      }
    `,
  ],
})
export class MJMeetMemoryDrawerComponent {
  /** The MJ records this meeting is about. */
  @Input() public LinkedRecords: readonly MeetLinkedRecord[] = [];
  /** Proposed actions with their in-room status (dismissed ones are already removed by the room). */
  @Input() public ProposedActions: readonly MeetProposedActionView[] = [];
  /** The live timeline, oldest first. */
  @Input() public Notes: readonly MeetMemoryNote[] = [];
  /** When the call started (timeline entries show elapsed call time when known). */
  @Input() public CallStartedAt: Date | string | null = null;
  /**
   * Whether approving can actually execute an action here (the host wired an executor). When `false`, Approve is
   * disabled and {@link UnavailableMessage} explains why — nothing is ever reported as saved to MJ.
   */
  @Input() public CanExecuteActions = true;
  /** The explanation shown when {@link CanExecuteActions} is `false`. */
  @Input() public UnavailableMessage = 'Action execution unavailable in this context.';

  /** The user approved a proposal. */
  @Output() public Approve = new EventEmitter<MeetProposedActionView>();
  /** The user dismissed a proposal. */
  @Output() public Dismiss = new EventEmitter<MeetProposedActionView>();
  /** The user clicked a linked-record chip (the host opens the record; no routing here). */
  @Output() public LinkedRecordClicked = new EventEmitter<MeetLinkedRecord>();

  /** A timeline entry's timestamp label. */
  public NoteTime(note: MeetMemoryNote): string {
    return FormatMeetMemoryNoteTime(note.At, this.CallStartedAt);
  }
}
