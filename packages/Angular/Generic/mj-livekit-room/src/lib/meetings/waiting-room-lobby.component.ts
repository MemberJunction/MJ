import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnChanges,
  OnDestroy,
  OnInit,
  Output,
  SimpleChanges,
  inject,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import type {
  WaitingRoomAdmissionResult,
  WaitingRoomEntryInfo,
  WaitingRoomLobbyMessageInfo,
} from '@memberjunction/graphql-dataprovider';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';

/** Default waiting-room polling interval in milliseconds (3 seconds). */
export const WAITING_ROOM_POLL_INTERVAL_MS = 3000; // 3-second polling cadence while guest waits for host decision

/** Minimum safe waiting-room polling interval in milliseconds (0.5 seconds). */
const MIN_WAITING_ROOM_POLL_MS = 500; // prevents tight client polling loops

/** Event emitted when a host clicks Deny / Ban on a waiting-room entry. */
export interface WaitingRoomDenyEvent {
  EntryID: string;
  Ban: boolean;
  Note?: string;
}

/**
 * Reusable Pre-JWT Waiting Room component (`Mode === 'guest'`) and Host Waiting Room queue panel (`Mode === 'host'`).
 *
 * Security property: in Guest mode, this component renders BEFORE any LiveKit room or JWT is created.
 * It polls admission status until the server transitions `Status` to `'Admitted'` and returns a scoped
 * LiveKit token in {@link WaitingRoomAdmissionResult}, then emits {@link Admitted}.
 */
@Component({
  selector: 'mj-waiting-room-lobby',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, FormsModule, MJButtonDirective],
  template: `
    @if (Mode === 'guest') {
      <section class="mj-wr-guest" aria-label="Meeting Waiting Room" data-testid="waiting-room-guest-lobby">
        <div class="mj-wr-guest__header">
          <span class="mj-wr-badge" [class.mj-wr-badge--denied]="Status === 'Denied'" data-testid="waiting-room-status-badge">
            <i
              class="fa-solid"
              [class.fa-hourglass-half]="Status === 'Waiting'"
              [class.fa-circle-check]="Status === 'Admitted'"
              [class.fa-ban]="Status === 'Denied'"
              aria-hidden="true"></i>
            <span>{{ Status === 'Denied' ? 'Entry Denied' : Status === 'Admitted' ? 'Admitted' : 'In Waiting Room' }}</span>
          </span>
          <h2 class="mj-wr-guest__title">{{ MeetingTitle || 'Waiting for Host' }}</h2>
          @if (Status === 'Waiting') {
            <p class="mj-wr-guest__subtitle">
              The meeting host has been notified. You will join automatically once admitted — no media tracks are active yet.
            </p>
          } @else if (Status === 'Denied') {
            <p class="mj-wr-guest__error" role="alert" data-testid="waiting-room-denied-note">
              {{ DecisionNote || 'The meeting host declined your request to join.' }}
            </p>
          }
        </div>

        <div class="mj-wr-chat" aria-label="Waiting Room Lobby Messages">
          <div class="mj-wr-chat__head">Message Host / Lobby Updates</div>
          <div class="mj-wr-chat__list" data-testid="waiting-room-lobby-messages">
            @if (LobbyMessages.length === 0) {
              <p class="mj-wr-chat__empty">No messages yet. Say hello to the host while you wait.</p>
            }
            @for (msg of LobbyMessages; track msg.MessageID) {
              <div class="mj-wr-chat__item" [class.mj-wr-chat__item--host]="msg.SenderRole === 'Host' || msg.SenderRole === 'CoHost'">
                <span class="mj-wr-chat__sender">{{ msg.SenderName }} ({{ msg.SenderRole }})</span>
                <p class="mj-wr-chat__body">{{ msg.Body }}</p>
              </div>
            }
          </div>
          @if (Status === 'Waiting') {
            <div class="mj-wr-chat__compose">
              <input
                type="text"
                class="mj-input mj-wr-chat__input"
                data-testid="waiting-room-lobby-input"
                placeholder="Send a note to the host..."
                [(ngModel)]="DraftMessage"
                (keyup.enter)="SendLobbyMessage()" />
              <button
                mjButton
                type="button"
                Variant="primary"
                Size="sm"
                data-testid="waiting-room-lobby-send"
                [disabled]="!DraftMessage.trim() || SendingMessage"
                (click)="SendLobbyMessage()">
                Send
              </button>
            </div>
          }
        </div>

        <div class="mj-wr-guest__footer">
          <button
            mjButton
            type="button"
            Variant="outline"
            Size="sm"
            data-testid="waiting-room-leave-btn"
            (click)="LeaveRequested.emit()">
            Leave Waiting Room
          </button>
        </div>
      </section>
    } @else {
      <aside class="mj-wr-host" aria-label="Host Waiting Room Queue" data-testid="waiting-room-host-panel">
        <div class="mj-wr-host__head">
          <h3 class="mj-wr-host__title">
            <i class="fa-solid fa-user-clock" aria-hidden="true"></i>
            Waiting Room ({{ WaitingEntries.length }})
          </h3>
          @if (WaitingEntries.length > 0) {
            <button
              mjButton
              type="button"
              Variant="primary"
              Size="sm"
              data-testid="admit-all-waiting-btn"
              (click)="AdmitAllRequested.emit()">
              Admit All
            </button>
          }
        </div>

        @if (WaitingEntries.length === 0) {
          <p class="mj-wr-host__empty">No guests are currently waiting.</p>
        } @else {
          <ul class="mj-wr-host__list">
            @for (entry of WaitingEntries; track entry.ID) {
              <li class="mj-wr-host__row" [attr.data-entry-id]="entry.ID">
                <div class="mj-wr-host__info">
                  <span class="mj-wr-host__name">{{ entry.GuestDisplayName }}</span>
                  @if (entry.GuestEmail) {
                    <span class="mj-wr-host__email">{{ entry.GuestEmail }}</span>
                  }
                  @if (entry.LobbyMessages.length > 0) {
                    <p class="mj-wr-host__note" [attr.data-testid]="'wr-note-' + entry.ID">
                      "{{ entry.LobbyMessages[entry.LobbyMessages.length - 1].Body }}"
                    </p>
                  }
                </div>
                <div class="mj-wr-host__actions">
                  <button
                    mjButton
                    type="button"
                    Variant="primary"
                    Size="sm"
                    [attr.data-testid]="'admit-entry-' + entry.ID"
                    (click)="AdmitEntryRequested.emit(entry.ID)">
                    Admit
                  </button>
                  <button
                    mjButton
                    type="button"
                    Variant="outline"
                    Size="sm"
                    [attr.data-testid]="'deny-entry-' + entry.ID"
                    (click)="DenyEntryRequested.emit({ EntryID: entry.ID, Ban: false })">
                    Deny
                  </button>
                  <button
                    mjButton
                    type="button"
                    Variant="danger"
                    Size="sm"
                    [attr.data-testid]="'ban-waiting-entry-' + entry.ID"
                    (click)="DenyEntryRequested.emit({ EntryID: entry.ID, Ban: true })">
                    Ban
                  </button>
                </div>
              </li>
            }
          </ul>
        }
      </aside>
    }
  `,
  styles: [
    `
      .mj-wr-guest,
      .mj-wr-host {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-3, 12px);
        padding: var(--mj-space-5, 20px);
        border-radius: var(--mj-radius-lg, 12px);
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
      }
      .mj-wr-guest__header {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-2, 8px);
      }
      .mj-wr-badge {
        display: inline-flex;
        align-items: center;
        gap: var(--mj-space-2, 8px);
        align-self: flex-start;
        padding: var(--mj-space-1, 4px) var(--mj-space-3, 12px);
        border-radius: 999px;
        font-size: 0.75rem;
        font-weight: 600;
        background: var(--mj-status-info-bg);
        color: var(--mj-status-info-text);
        border: 1px solid var(--mj-status-info-border);
      }
      .mj-wr-badge--denied {
        background: var(--mj-status-error-bg);
        color: var(--mj-status-error-text);
        border-color: var(--mj-status-error-border);
      }
      .mj-wr-guest__title {
        margin: 0;
        font-size: 1.25rem;
        font-weight: 600;
        color: var(--mj-text-primary);
      }
      .mj-wr-guest__subtitle {
        margin: 0;
        font-size: 0.875rem;
        color: var(--mj-text-secondary);
      }
      .mj-wr-guest__error {
        margin: 0;
        font-size: 0.875rem;
        color: var(--mj-status-error-text);
      }
      .mj-wr-chat {
        border: 1px solid var(--mj-border-subtle);
        border-radius: var(--mj-radius-md, 8px);
        background: var(--mj-bg-surface-card);
        padding: var(--mj-space-3, 12px);
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-2, 8px);
      }
      .mj-wr-chat__head {
        font-size: 0.75rem;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--mj-text-muted);
      }
      .mj-wr-chat__list {
        max-height: 12rem;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-2, 8px);
      }
      .mj-wr-chat__empty,
      .mj-wr-host__empty {
        margin: 0;
        font-size: 0.8125rem;
        color: var(--mj-text-muted);
      }
      .mj-wr-chat__item {
        padding: var(--mj-space-2, 8px);
        border-radius: var(--mj-radius-sm, 6px);
        background: var(--mj-bg-surface);
        border: 1px solid var(--mj-border-subtle);
      }
      .mj-wr-chat__item--host {
        border-color: var(--mj-brand-primary);
      }
      .mj-wr-chat__sender {
        display: block;
        font-size: 0.75rem;
        font-weight: 600;
        color: var(--mj-text-secondary);
      }
      .mj-wr-chat__body {
        margin: var(--mj-space-1, 4px) 0 0 0;
        font-size: 0.875rem;
        color: var(--mj-text-primary);
      }
      .mj-wr-chat__compose {
        display: flex;
        gap: var(--mj-space-2, 8px);
      }
      .mj-wr-chat__input {
        flex: 1;
      }
      .mj-wr-guest__footer,
      .mj-wr-host__head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--mj-space-2, 8px);
      }
      .mj-wr-host__title {
        margin: 0;
        font-size: 0.9375rem;
        font-weight: 600;
        display: inline-flex;
        align-items: center;
        gap: var(--mj-space-2, 8px);
      }
      .mj-wr-host__list {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-2, 8px);
      }
      .mj-wr-host__row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: var(--mj-space-2, 8px);
        padding: var(--mj-space-2, 8px) var(--mj-space-3, 12px);
        border-radius: var(--mj-radius-sm, 6px);
        background: var(--mj-bg-surface-card);
        border: 1px solid var(--mj-border-subtle);
      }
      .mj-wr-host__info {
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .mj-wr-host__name {
        font-size: 0.875rem;
        font-weight: 600;
        color: var(--mj-text-primary);
      }
      .mj-wr-host__email {
        font-size: 0.75rem;
        color: var(--mj-text-secondary);
      }
      .mj-wr-host__note {
        margin: 2px 0 0 0;
        font-size: 0.8125rem;
        color: var(--mj-text-secondary);
        font-style: italic;
      }
      .mj-wr-host__actions {
        display: flex;
        gap: var(--mj-space-1, 4px);
      }
    `,
  ],
})
export class MJWaitingRoomLobbyComponent implements OnInit, OnChanges, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef, { optional: true });

  @Input() public Mode: 'guest' | 'host' = 'guest';
  @Input() public MeetingTitle = '';
  @Input() public EntryID = '';
  @Input() public SessionNonce = '';
  @Input() public Status: 'Waiting' | 'Admitted' | 'Denied' | 'Left' | string = 'Waiting';
  @Input() public DecisionNote: string | null = null;
  @Input() public LobbyMessages: WaitingRoomLobbyMessageInfo[] = [];
  @Input() public PollIntervalMs = WAITING_ROOM_POLL_INTERVAL_MS;
  @Input() public AutoPoll = true;
  @Input() public PollStatusHandler?: (entryID: string, sessionNonce: string) => Promise<WaitingRoomAdmissionResult>;
  @Input() public SendLobbyMessageHandler?: (body: string) => Promise<WaitingRoomLobbyMessageInfo[] | null>;
  @Input() public WaitingEntries: WaitingRoomEntryInfo[] = [];

  @Output() public Admitted = new EventEmitter<WaitingRoomAdmissionResult>();
  @Output() public Denied = new EventEmitter<string>();
  @Output() public LeaveRequested = new EventEmitter<void>();
  @Output() public AdmitEntryRequested = new EventEmitter<string>();
  @Output() public AdmitAllRequested = new EventEmitter<void>();
  @Output() public DenyEntryRequested = new EventEmitter<WaitingRoomDenyEvent>();
  @Output() public LobbyMessageSubmitted = new EventEmitter<string>();

  public DraftMessage = '';
  public SendingMessage = false;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private pollingInFlight = false;
  private pollGeneration = 0;
  private destroyed = false;

  public ngOnInit(): void {
    this.syncPolling();
  }

  public ngOnChanges(changes: SimpleChanges): void {
    if (changes['EntryID'] || changes['SessionNonce']) {
      this.pollGeneration++;
      this.pollingInFlight = false;
    }
    this.syncPolling();
  }

  public ngOnDestroy(): void {
    this.destroyed = true;
    this.pollGeneration++;
    this.stopPolling();
  }

  /** Executes a single status poll immediately (usable directly in unit tests & timer ticks). */
  public async PollOnce(): Promise<void> {
    if (this.Mode !== 'guest' || this.Status !== 'Waiting' || !this.PollStatusHandler || !this.EntryID || !this.SessionNonce) {
      return;
    }
    if (this.pollingInFlight) {
      return;
    }
    const pollEntryId = this.EntryID;
    const pollNonce = this.SessionNonce;
    const generation = this.pollGeneration;
    this.pollingInFlight = true;
    try {
      const result = await this.PollStatusHandler(pollEntryId, pollNonce);
      if (this.destroyed || generation !== this.pollGeneration || this.EntryID !== pollEntryId || this.SessionNonce !== pollNonce) {
        return;
      }
      if (result.LobbyMessages) {
        this.LobbyMessages = result.LobbyMessages;
      }
      if (result.Status) {
        this.Status = result.Status;
      }
      if (result.DecisionNote !== undefined) {
        this.DecisionNote = result.DecisionNote ?? null;
      }
      if (result.Status === 'Admitted' && result.LiveKitToken && result.RoomName) {
        this.stopPolling();
        this.Admitted.emit(result);
      } else if (result.Status === 'Denied') {
        this.stopPolling();
        this.Denied.emit(result.DecisionNote ?? result.ErrorMessage ?? 'Denied by host.');
      }
      this.cdr?.markForCheck();
    } finally {
      if (generation === this.pollGeneration) {
        this.pollingInFlight = false;
      }
    }
  }

  /** Sends a lobby chat message from the guest to waiting-room hosts. */
  public async SendLobbyMessage(): Promise<void> {
    const body = this.DraftMessage.trim();
    if (!body || this.SendingMessage) {
      return;
    }
    const generation = this.pollGeneration;
    this.SendingMessage = true;
    this.cdr?.markForCheck();
    try {
      if (this.SendLobbyMessageHandler) {
        const updated = await this.SendLobbyMessageHandler(body);
        if (this.destroyed || generation !== this.pollGeneration) {
          return;
        }
        if (updated) {
          this.LobbyMessages = updated;
          this.DraftMessage = '';
        }
      } else {
        this.LobbyMessageSubmitted.emit(body);
        this.DraftMessage = '';
      }
    } finally {
      if (!this.destroyed && generation === this.pollGeneration) {
        this.SendingMessage = false;
        this.cdr?.markForCheck();
      }
    }
  }

  private syncPolling(): void {
    const shouldPoll =
      this.Mode === 'guest' &&
      this.AutoPoll &&
      this.Status === 'Waiting' &&
      Boolean(this.PollStatusHandler && this.EntryID && this.SessionNonce);
    if (!shouldPoll) {
      this.stopPolling();
      return;
    }
    if (this.pollTimer !== null) {
      return;
    }
    const intervalMs = Math.max(MIN_WAITING_ROOM_POLL_MS, this.PollIntervalMs);
    this.pollTimer = setInterval(() => {
      void this.PollOnce();
    }, intervalMs);
  }

  private stopPolling(): void {
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }
}
