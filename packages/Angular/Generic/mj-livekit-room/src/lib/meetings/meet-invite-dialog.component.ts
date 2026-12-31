import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnDestroy,
  Output,
  inject,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LogError, RunView } from '@memberjunction/core';
import { UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { GraphQLMeetingClient, type MeetingInfo } from '@memberjunction/graphql-dataprovider';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJButtonDirective, MJDialogActionsComponent, MJDialogComponent } from '@memberjunction/ng-ui-components';
import { BuildMeetLikeContainsPattern } from './meeting-participant-picker.component';

/** Who an invite goes to: a teammate (an `MJ: Users` row) or an external email address. */
export type MeetInviteRecipientKind = 'teammate' | 'external';

/** Live delivery state of one invite. */
export type MeetInviteDeliveryStatus = 'sending' | 'sent' | 'link-only' | 'failed';

/** One invitee staged or sent from `<mj-meet-invite-dialog>`. */
export interface MeetInviteRecipient {
  Kind: MeetInviteRecipientKind;
  /** `MJ: Users.ID` for teammates; `null` for external guests. */
  UserID: string | null;
  /** Email address (always present for external guests; the teammate's email when known). */
  Email: string | null;
  /** Display name (teammate name, or `null` for an external email). */
  Name: string | null;
}

/** One row of the dialog's delivery feed. */
export interface MeetInviteDeliveryRow extends MeetInviteRecipient {
  /** Stable row key (`user:<id>` / `email:<lower-case email>`). */
  Key: string;
  Status: MeetInviteDeliveryStatus;
  /** Failure reason, or a short, honest success note (`Added to meeting`, `Guest invite emailed`, …). */
  Detail: string | null;
  /** For `link-only`: the invite link to share yourself (the email was not delivered). */
  LinkUrl?: string | null;
}

/**
 * How a meeting was actually shared from the dialog: `delivered` (a teammate was added or an invite email was
 * delivered), `guest-link-created` (a guest link was minted to share), or `link-copied` (a join / guest link was copied).
 * A FAILED delivery is never a share.
 */
export type MeetInviteShareKind = 'delivered' | 'guest-link-created' | 'link-copied';

/** Request handed to a host-supplied {@link MeetInviteDispatcher}. */
export interface MeetInviteDispatchRequest {
  MeetingID: string;
  Recipient: MeetInviteRecipient;
  /** The teammate join link, when known. */
  JoinUrl: string | null;
  /** The external-guest magic link, when known. */
  GuestLinkUrl: string | null;
}

/** Result of delivering one invite. */
export interface MeetInviteDispatchResult {
  Success: boolean;
  ErrorMessage?: string;
  /**
   * What actually happened on success, so the dialog never over-claims: `added` (teammate added to the meeting),
   * `emailed` (an invite email was delivered), `link-created` (an invite link exists but was NOT emailed). When absent,
   * a custom dispatcher's success reads as `emailed`.
   */
  Outcome?: 'added' | 'emailed' | 'link-created';
  /** For `link-created`: the link to share another way. */
  LinkUrl?: string | null;
}

/**
 * Host override for delivering one invite (e.g. through MJ Communication). When not supplied the dialog uses the
 * meeting API: teammates are added to the roster (`UpdateMeeting` — the server notifies them in MJ) and external
 * guests get a personal magic-link email (`CreateMeetingGuestInvite` with `Email`).
 */
export type MeetInviteDispatcher = (request: MeetInviteDispatchRequest) => Promise<MeetInviteDispatchResult>;

/** A teammate match from the `MJ: Users` search. */
export interface MeetInviteUserMatch {
  ID: string;
  Name: string;
  Email: string | null;
}

/** Debounce between keystrokes and the teammate search (250ms — feels instant without a query per keystroke). */
export const MEET_INVITE_SEARCH_DEBOUNCE_MS = 250;
/** Minimum characters before the teammate search runs (one letter matches most of the directory). */
export const MEET_INVITE_MIN_SEARCH_LENGTH = 2;
/** Rows in the type-ahead list: a suggestion list, not a directory browser — refine the query to narrow it. */
export const MEET_INVITE_SEARCH_RESULT_ROWS = 8;
/** How long a `Copied` confirmation flashes on a copy button (1.6s). */
const COPIED_FLASH_MS = 1_600;

/**
 * Validates an external invite email (single `@`, non-empty local part, dotted domain, no whitespace).
 * Deliberately conservative: anything it accepts is a plausible mailbox; the server remains authoritative.
 */
export function IsValidMeetInviteEmail(value: string | null | undefined): boolean {
  const email = (value ?? '').trim();
  if (!email || /\s/.test(email)) {
    return false;
  }
  const at = email.indexOf('@');
  if (at <= 0 || at !== email.lastIndexOf('@') || at === email.length - 1) {
    return false;
  }
  const domain = email.slice(at + 1);
  const dot = domain.lastIndexOf('.');
  return dot > 0 && dot < domain.length - 1 && !domain.includes('..');
}

/** Human summary of who can use the guest link and how they get in. */
export function DescribeMeetGuestAccess(
  accessPolicy: MeetingInfo['AccessPolicy'] | null | undefined,
  waitingRoomEnabled: boolean | null | undefined,
): string {
  const lobby = waitingRoomEnabled ? 'Guests wait in the waiting room until a host admits them.' : 'Guests join directly — no waiting room.';
  switch (accessPolicy) {
    case 'Open':
      return `Anyone with the join code can join. ${lobby}`;
    case 'Passcode':
      return `Guests need the join code and the meeting passcode. ${lobby}`;
    case 'MagicLink':
      return `Only people holding a magic link can join as guests. ${lobby}`;
    case 'InvitedOnly':
      return `Only invited people can join; magic-link guests are admitted as invitees. ${lobby}`;
    default:
      return `Signed-in teammates join with the meeting link; external guests need a magic link. ${lobby}`;
  }
}

function recipientKey(recipient: MeetInviteRecipient): string {
  return recipient.UserID ? `user:${recipient.UserID.toLowerCase()}` : `email:${(recipient.Email ?? '').toLowerCase()}`;
}

/** Normalizes a teammate search query for matching results to the text they were searched for. */
export function NormalizeMeetInviteQuery(query: string | null | undefined): string {
  return (query ?? '').trim().toLowerCase();
}

/**
 * The honest delivery row for one dispatch result: a teammate is `Added to meeting`; an external guest is `Guest
 * invite emailed` only when the email was actually delivered, else `link-only` with the link to share.
 */
export function DescribeMeetInviteOutcome(
  recipient: MeetInviteRecipient,
  result: MeetInviteDispatchResult,
): Pick<MeetInviteDeliveryRow, 'Status' | 'Detail' | 'LinkUrl'> {
  if (!result.Success) {
    return { Status: 'failed', Detail: result.ErrorMessage || 'Delivery failed', LinkUrl: null };
  }
  const outcome = result.Outcome ?? (recipient.Kind === 'teammate' ? 'added' : 'emailed');
  if (outcome === 'added') {
    return { Status: 'sent', Detail: 'Added to meeting', LinkUrl: null };
  }
  if (outcome === 'emailed') {
    return { Status: 'sent', Detail: 'Guest invite emailed', LinkUrl: null };
  }
  return { Status: 'link-only', Detail: 'Guest invite link created; email not sent', LinkUrl: result.LinkUrl ?? null };
}

/**
 * `mj-meet-invite-dialog` — the real **Invite people** modal for MJ Meet.
 *
 * Rendering: by default a self-contained `<mj-dialog>` modal driven by `[Visible]` / `(Closed)`. Set
 * `[RenderAsModal]="false"` to render just the dialog body inside a host-owned container (e.g. a side panel).
 *
 * - Search teammates in `MJ: Users` (debounced, escaped `LIKE`, narrow `simple` rows, active users only) or type an
 *   external email (validated). Staged invitees are sent with **Send invites**, with live per-invitee feedback
 *   (`sending` → `sent` / `failed`).
 * - Shows and copies the **External Guest Magic Link** (distinct from the teammate join link) with a plain summary of
 *   the access policy and waiting room; can mint a guest link via `CreateMeetingGuestInvite` when none was supplied.
 * - Delivery uses the meeting API by default, or a host `InviteDispatcher` (e.g. MJ Communication).
 */
@Component({
  selector: 'mj-meet-invite-dialog',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, FormsModule, MJButtonDirective, MJDialogComponent, MJDialogActionsComponent],
  template: `
    @if (RenderAsModal) {
      <mj-dialog [Visible]="Visible" [Title]="DialogTitle" Size="md" [Width]="560" (Close)="Close()">
        <ng-container [ngTemplateOutlet]="body"></ng-container>
        <mj-dialog-actions>
          <ng-container [ngTemplateOutlet]="actions"></ng-container>
        </mj-dialog-actions>
      </mj-dialog>
    } @else {
      <div class="mj-mid mj-mid--inline" data-testid="meet-invite-inline">
        <h3 class="mj-mid__inline-title">{{ DialogTitle }}</h3>
        <ng-container [ngTemplateOutlet]="body"></ng-container>
        <div class="mj-mid__inline-actions">
          <ng-container [ngTemplateOutlet]="actions"></ng-container>
        </div>
      </div>
    }

    <ng-template #body>
      <div class="mj-mid" data-testid="meet-invite-dialog">
        <section class="mj-mid__section">
          <label class="mj-mid__label" for="mj-mid-search">Invite teammates or an external email</label>
          <div class="mj-mid__search">
            <i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>
            <input
              id="mj-mid-search"
              type="text"
              class="mj-mid__input"
              autocomplete="off"
              placeholder="Type a name or email address…"
              data-testid="invite-search-input"
              [ngModel]="Query"
              (ngModelChange)="OnQueryChange($event)"
              (keydown.enter)="OnQueryEnter($event)"
            />
          </div>
          @if (QueryError) {
            <div class="mj-mid__error" role="alert" data-testid="invite-email-error">{{ QueryError }}</div>
          }
          @if (Searching) {
            <div class="mj-mid__hint" data-testid="invite-searching">Searching teammates…</div>
          }
          @if (SearchError) {
            <div class="mj-mid__error" role="alert" data-testid="invite-search-error">{{ SearchError }}</div>
          }
          @if (UserMatches.length > 0 || QueryIsEmail) {
            <ul class="mj-mid__results" role="listbox" aria-label="Invite suggestions" data-testid="invite-results">
              @for (u of UserMatches; track u.ID) {
                <li>
                  <button type="button" class="mj-mid__result" role="option" [attr.data-testid]="'invite-user-' + u.ID" (click)="StageUser(u)">
                    <span class="mj-mid__avatar" aria-hidden="true">{{ Initials(u.Name) }}</span>
                    <span class="mj-mid__result-text">
                      <strong>{{ u.Name }}</strong>
                      @if (u.Email) {
                        <small>{{ u.Email }}</small>
                      }
                    </span>
                    <span class="mj-mid__result-kind">Teammate</span>
                  </button>
                </li>
              }
              @if (QueryIsEmail) {
                <li>
                  <button type="button" class="mj-mid__result" role="option" data-testid="invite-external-option" (click)="StageExternalEmail()">
                    <span class="mj-mid__avatar mj-mid__avatar--guest" aria-hidden="true"><i class="fa-solid fa-envelope"></i></span>
                    <span class="mj-mid__result-text">
                      <strong>Invite {{ Query.trim() }}</strong>
                      <small>External guest — gets a personal magic link by email</small>
                    </span>
                    <span class="mj-mid__result-kind">Guest</span>
                  </button>
                </li>
              }
            </ul>
          }

          @if (Staged.length > 0) {
            <div class="mj-mid__staged" data-testid="invite-staged">
              @for (r of Staged; track StagedKey(r)) {
                <span class="mj-mid__chip" [attr.data-testid]="'invite-staged-' + StagedKey(r)">
                  <i [class]="r.Kind === 'teammate' ? 'fa-solid fa-user' : 'fa-solid fa-envelope'" aria-hidden="true"></i>
                  <span>{{ r.Name || r.Email }}</span>
                  <button mjButton type="button" Variant="icon" Size="sm" [AriaLabel]="'Remove ' + (r.Name || r.Email)" (click)="Unstage(r)">
                    <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                  </button>
                </span>
              }
            </div>
          }

          @if (Deliveries.length > 0) {
            <ul class="mj-mid__deliveries" aria-live="polite" data-testid="invite-deliveries">
              @for (d of Deliveries; track d.Key) {
                <li class="mj-mid__delivery" [attr.data-status]="d.Status" [attr.data-testid]="'invite-delivery-' + d.Key">
                  <span class="mj-mid__delivery-name">{{ d.Name || d.Email }}</span>
                  <span class="mj-mid__delivery-status mj-mid__delivery-status--{{ d.Status }}">
                    @switch (d.Status) {
                      @case ('sending') { <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> Sending… }
                      @case ('sent') { <i class="fa-solid fa-check" aria-hidden="true"></i> {{ d.Detail || 'Sent' }} }
                      @case ('link-only') {
                        <i class="fa-solid fa-link" aria-hidden="true"></i> {{ d.Detail }}
                        @if (d.LinkUrl) {
                          <button mjButton type="button" Variant="flat" Size="sm" [attr.data-testid]="'invite-delivery-copy-' + d.Key" (click)="CopyDeliveryLink(d)">
                            {{ CopiedDeliveryKey === d.Key ? 'Copied' : 'Copy link' }}
                          </button>
                        }
                      }
                      @default { <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> {{ d.Detail || 'Failed' }} }
                    }
                  </span>
                </li>
              }
            </ul>
          }
        </section>

        <section class="mj-mid__section mj-mid__section--links">
          <div class="mj-mid__label">External guest magic link</div>
          @if (EffectiveGuestLinkUrl) {
            <div class="mj-mid__link-row">
              <input class="mj-mid__input mj-mid__link-input" readonly [value]="EffectiveGuestLinkUrl" aria-label="External guest magic link" data-testid="invite-guest-link" />
              <button mjButton type="button" Variant="outline" Size="sm" data-testid="invite-copy-guest-link" (click)="CopyGuestLink()">
                <i class="fa-regular fa-copy" aria-hidden="true"></i> {{ GuestLinkCopied ? 'Copied' : 'Copy' }}
              </button>
            </div>
          } @else if (AllowGenerateGuestLink && MeetingID) {
            <button mjButton type="button" Variant="outline" Size="sm" data-testid="invite-generate-guest-link" [disabled]="GeneratingGuestLink" (click)="GenerateGuestLink()">
              <i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i> {{ GeneratingGuestLink ? 'Creating link…' : 'Create guest link' }}
            </button>
          } @else {
            <div class="mj-mid__hint">No guest link is available for this meeting.</div>
          }
          @if (GuestLinkError) {
            <div class="mj-mid__error" role="alert" data-testid="invite-guest-link-error">{{ GuestLinkError }}</div>
          }
          <p class="mj-mid__access" data-testid="invite-access-summary">
            <i class="fa-solid fa-shield-halved" aria-hidden="true"></i>
            <span>{{ AccessSummary }}</span>
          </p>

          @if (JoinUrl) {
            <div class="mj-mid__label">Teammate join link</div>
            <div class="mj-mid__link-row">
              <input class="mj-mid__input mj-mid__link-input" readonly [value]="JoinUrl" aria-label="Teammate join link" data-testid="invite-join-link" />
              <button mjButton type="button" Variant="flat" Size="sm" data-testid="invite-copy-join-link" (click)="CopyJoinLink()">
                <i class="fa-regular fa-copy" aria-hidden="true"></i> {{ JoinLinkCopied ? 'Copied' : 'Copy' }}
              </button>
            </div>
          }
        </section>
      </div>
    </ng-template>

    <!-- Affirmative LEFT, Done RIGHT (MJ dialog convention). -->
    <ng-template #actions>
      <button mjButton type="button" Variant="primary" data-testid="invite-send-btn" [disabled]="Staged.length === 0 || Sending" (click)="SendInvites()">
        <i class="fa-solid fa-paper-plane" aria-hidden="true"></i>
        {{ Sending ? 'Sending…' : Staged.length > 1 ? 'Send ' + Staged.length + ' invites' : 'Send invite' }}
      </button>
      <button mjButton type="button" Variant="outline" data-testid="invite-done-btn" (click)="Close()">Done</button>
    </ng-template>
  `,
  styles: [
    `
      .mj-mid {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-4);
        color: var(--mj-text-primary);
      }
      .mj-mid--inline {
        padding: var(--mj-space-4);
        border-radius: var(--mj-radius-lg);
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
      }
      .mj-mid__inline-title {
        margin: 0;
        font-size: var(--mj-text-lg);
        font-weight: var(--mj-font-semibold);
      }
      .mj-mid__inline-actions {
        display: flex;
        gap: var(--mj-space-2);
      }
      .mj-mid__section {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-2);
      }
      .mj-mid__section--links {
        padding-top: var(--mj-space-3);
        border-top: 1px solid var(--mj-border-subtle);
      }
      .mj-mid__label {
        font-size: var(--mj-text-sm);
        font-weight: var(--mj-font-medium);
        color: var(--mj-text-primary);
      }
      .mj-mid__search {
        position: relative;
        display: flex;
        align-items: center;
      }
      .mj-mid__search > i {
        position: absolute;
        left: var(--mj-space-3);
        color: var(--mj-text-muted);
        font-size: var(--mj-text-xs);
      }
      .mj-mid__input {
        width: 100%;
        box-sizing: border-box;
        padding: var(--mj-space-2) var(--mj-space-3);
        border: 1px solid var(--mj-border-default);
        border-radius: var(--mj-radius-md);
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
        font-size: var(--mj-text-sm);
      }
      .mj-mid__search .mj-mid__input {
        padding-left: var(--mj-space-8);
      }
      .mj-mid__input:focus {
        outline: 2px solid var(--mj-border-focus);
        outline-offset: 1px;
      }
      .mj-mid__hint {
        font-size: var(--mj-text-xs);
        color: var(--mj-text-muted);
      }
      .mj-mid__error {
        font-size: var(--mj-text-xs);
        color: var(--mj-status-error-text);
      }
      .mj-mid__results,
      .mj-mid__deliveries {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-1);
      }
      .mj-mid__results {
        border: 1px solid var(--mj-border-default);
        border-radius: var(--mj-radius-md);
        background: var(--mj-bg-surface-elevated);
        padding: var(--mj-space-1);
      }
      .mj-mid__result {
        width: 100%;
        display: flex;
        align-items: center;
        gap: var(--mj-space-2);
        padding: var(--mj-space-2);
        border: 0;
        border-radius: var(--mj-radius-sm);
        background: transparent;
        color: var(--mj-text-primary);
        text-align: left;
        cursor: pointer;
      }
      .mj-mid__result:hover,
      .mj-mid__result:focus-visible {
        background: var(--mj-bg-surface-hover);
        outline: none;
      }
      .mj-mid__avatar {
        flex-shrink: 0;
        width: 28px;
        height: 28px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border-radius: var(--mj-radius-full);
        font-size: var(--mj-text-xs);
        font-weight: var(--mj-font-semibold);
        background: color-mix(in srgb, var(--mj-brand-primary) 14%, var(--mj-bg-surface));
        color: var(--mj-brand-primary);
      }
      .mj-mid__avatar--guest {
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-secondary);
      }
      .mj-mid__result-text {
        flex: 1 1 auto;
        min-width: 0;
        display: flex;
        flex-direction: column;
      }
      .mj-mid__result-text small {
        color: var(--mj-text-muted);
        font-size: var(--mj-text-xs);
      }
      .mj-mid__result-kind {
        font-size: var(--mj-text-xs);
        color: var(--mj-text-muted);
      }
      .mj-mid__staged {
        display: flex;
        flex-wrap: wrap;
        gap: var(--mj-space-1);
      }
      .mj-mid__chip {
        display: inline-flex;
        align-items: center;
        gap: var(--mj-space-1);
        padding: 0 0 0 var(--mj-space-2);
        border-radius: var(--mj-radius-full);
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface-card);
        font-size: var(--mj-text-xs);
      }
      .mj-mid__delivery {
        display: flex;
        justify-content: space-between;
        gap: var(--mj-space-2);
        padding: var(--mj-space-1) var(--mj-space-2);
        border-radius: var(--mj-radius-sm);
        background: var(--mj-bg-surface-card);
        font-size: var(--mj-text-sm);
      }
      .mj-mid__delivery-status {
        display: inline-flex;
        align-items: center;
        gap: var(--mj-space-1);
        font-size: var(--mj-text-xs);
        color: var(--mj-text-secondary);
      }
      .mj-mid__delivery-status--sent {
        color: var(--mj-status-success-text);
      }
      .mj-mid__delivery-status--link-only {
        color: var(--mj-status-warning-text);
      }
      .mj-mid__delivery-status--failed {
        color: var(--mj-status-error-text);
      }
      .mj-mid__link-row {
        display: flex;
        gap: var(--mj-space-2);
      }
      .mj-mid__link-input {
        flex: 1 1 auto;
        font-size: var(--mj-text-xs);
      }
      .mj-mid__access {
        display: flex;
        gap: var(--mj-space-2);
        margin: 0;
        padding: var(--mj-space-2) var(--mj-space-3);
        border-radius: var(--mj-radius-md);
        background: var(--mj-status-info-bg);
        color: var(--mj-status-info-text);
        font-size: var(--mj-text-xs);
      }
    `,
  ],
})
export class MJMeetInviteDialogComponent extends BaseAngularComponent implements OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private searchSeq = 0;
  private guestCopiedTimer: ReturnType<typeof setTimeout> | null = null;
  private joinCopiedTimer: ReturnType<typeof setTimeout> | null = null;
  private _visible = false;

  /** Whether the modal is open (ignored when {@link RenderAsModal} is `false`). */
  @Input() set Visible(value: boolean) {
    const opening = value && !this._visible;
    this._visible = value;
    if (opening) {
      this.resetTransientState();
    }
  }
  get Visible(): boolean {
    return this._visible;
  }
  /** Render as a self-contained `<mj-dialog>` modal (default) or as inline content inside a host container. */
  @Input() RenderAsModal = true;
  /** The meeting being shared. */
  @Input() MeetingID: string | null = null;
  /** Meeting title shown in the dialog title. */
  @Input() MeetingTitle: string | null = null;
  /** The standard (teammate) join link. */
  @Input() JoinUrl: string | null = null;
  /** The external-guest magic link (distinct from {@link JoinUrl}); minted on demand when absent. */
  @Input() GuestLinkUrl: string | null = null;
  /** The meeting's access policy (drives the access summary). */
  @Input() AccessPolicy: MeetingInfo['AccessPolicy'] | null = null;
  /** Whether guests wait in the waiting room. */
  @Input() WaitingRoomEnabled = false;
  /** Whether the dialog may mint a guest link via `CreateMeetingGuestInvite` when {@link GuestLinkUrl} is absent. */
  @Input() AllowGenerateGuestLink = true;
  /** Users already on the roster — hidden from the teammate search. */
  @Input() ExcludeUserIDs: readonly string[] = [];
  /** Host override for delivering one invite (e.g. MJ Communication); defaults to the meeting API. */
  @Input() InviteDispatcher: MeetInviteDispatcher | null = null;
  /** Injection seam for the meeting client (tests / custom transports). */
  @Input() MeetingClientOverride: GraphQLMeetingClient | null = null;

  /** Fires when the dialog closes (Done, ✕, Escape or backdrop). */
  @Output() Closed = new EventEmitter<void>();
  /** Fires per invitee once its delivery settles (`sent` or `failed`). */
  @Output() InviteDelivered = new EventEmitter<MeetInviteDeliveryRow>();
  /**
   * Fires only when the meeting was really shared (see {@link MeetInviteShareKind}) — never for a failed delivery. A
   * host that ends abandoned meetings keeps a meeting once this fires.
   */
  @Output() InviteShared = new EventEmitter<MeetInviteShareKind>();
  /** Fires after the guest magic link is copied. */
  @Output() CopiedGuestLink = new EventEmitter<string>();
  /** Fires after the teammate join link is copied. */
  @Output() CopiedJoinLink = new EventEmitter<string>();
  /** Fires when the dialog mints a guest magic link. */
  @Output() GuestLinkGenerated = new EventEmitter<string>();

  public Query = '';
  public QueryError: string | null = null;
  public Searching = false;
  public SearchError: string | null = null;
  public UserMatches: MeetInviteUserMatch[] = [];
  public Staged: MeetInviteRecipient[] = [];
  public Deliveries: MeetInviteDeliveryRow[] = [];
  /** The `link-only` row whose link was just copied. */
  public CopiedDeliveryKey: string | null = null;
  /** The normalized query {@link UserMatches} belong to (`null` = none current). */
  private matchesQuery: string | null = null;
  public Sending = false;
  public GeneratedGuestLinkUrl: string | null = null;
  public GeneratingGuestLink = false;
  public GuestLinkError: string | null = null;
  public GuestLinkCopied = false;
  public JoinLinkCopied = false;

  public get DialogTitle(): string {
    return this.MeetingTitle?.trim() ? `Invite people to ${this.MeetingTitle.trim()}` : 'Invite people';
  }

  /** The guest link to show: the supplied one, else one minted in this dialog. */
  public get EffectiveGuestLinkUrl(): string | null {
    return this.GuestLinkUrl?.trim() || this.GeneratedGuestLinkUrl;
  }

  public get AccessSummary(): string {
    return DescribeMeetGuestAccess(this.AccessPolicy, this.WaitingRoomEnabled);
  }

  /** Whether the query is a complete, valid email address (offers the external-guest option). */
  public get QueryIsEmail(): boolean {
    return IsValidMeetInviteEmail(this.Query);
  }

  public ngOnDestroy(): void {
    this.clearTimers();
  }

  public Initials(name: string): string {
    const parts = name.trim().split(/\s+/).filter(Boolean);
    return parts.slice(0, 2).map((p) => p[0].toUpperCase()).join('') || '?';
  }

  public StagedKey(recipient: MeetInviteRecipient): string {
    return recipientKey(recipient);
  }

  /** Debounces the teammate search as the user types. */
  public OnQueryChange(value: string): void {
    this.Query = value ?? '';
    this.QueryError = null;
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
    // Every edit invalidates the previous query's matches and any search still in flight, so Enter can never stage a
    // teammate that belongs to text the user already changed.
    this.searchSeq++;
    this.UserMatches = [];
    this.matchesQuery = null;
    const q = this.Query.trim();
    if (q.length < MEET_INVITE_MIN_SEARCH_LENGTH) {
      this.searchSeq++;
      this.UserMatches = [];
      this.Searching = false;
      this.cdr.markForCheck();
      return;
    }
    this.searchTimer = setTimeout(() => {
      this.searchTimer = null;
      void this.SearchUsers(q);
    }, MEET_INVITE_SEARCH_DEBOUNCE_MS);
    this.cdr.markForCheck();
  }

  /** Enter stages a typed email, or the single teammate match; an email-like but invalid entry shows an error. */
  public OnQueryEnter(event: Event): void {
    event.preventDefault();
    const q = this.Query.trim();
    if (!q) {
      return;
    }
    if (IsValidMeetInviteEmail(q)) {
      this.StageExternalEmail();
    } else if (q.includes('@')) {
      this.QueryError = `"${q}" is not a valid email address.`;
    } else if (this.UserMatches.length === 1 && this.matchesQuery === NormalizeMeetInviteQuery(q)) {
      this.StageUser(this.UserMatches[0]);
    }
    this.cdr.markForCheck();
  }

  /** Searches active `MJ: Users` by name or email (escaped `LIKE`, narrow `simple` rows). */
  public async SearchUsers(query: string): Promise<MeetInviteUserMatch[]> {
    const seq = ++this.searchSeq;
    this.Searching = true;
    this.SearchError = null;
    this.cdr.markForCheck();
    try {
      const pattern = BuildMeetLikeContainsPattern(query.trim());
      const result = await RunView.FromMetadataProvider(this.ProviderToUse).RunView<MeetInviteUserMatch>(
        {
          EntityName: 'MJ: Users',
          ExtraFilter: `IsActive = 1 AND (Name LIKE '${pattern}' ESCAPE '\\' OR Email LIKE '${pattern}' ESCAPE '\\')`,
          Fields: ['ID', 'Name', 'Email'],
          OrderBy: 'Name ASC',
          MaxRows: MEET_INVITE_SEARCH_RESULT_ROWS,
          ResultType: 'simple',
        },
        this.ProviderToUse?.CurrentUser,
      );
      if (seq !== this.searchSeq) {
        return this.UserMatches;
      }
      if (!result.Success) {
        this.SearchError = 'Could not search teammates right now.';
        LogError(`MJMeetInviteDialogComponent: user search failed: ${result.ErrorMessage ?? 'unknown error'}`);
        this.UserMatches = [];
        this.matchesQuery = null;
      } else {
        this.UserMatches = this.filterMatches(result.Results ?? []);
        this.matchesQuery = NormalizeMeetInviteQuery(query);
      }
    } catch (err) {
      if (seq === this.searchSeq) {
        this.SearchError = 'Could not search teammates right now.';
        this.UserMatches = [];
      }
      LogError(`MJMeetInviteDialogComponent: user search threw: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (seq === this.searchSeq) {
        this.Searching = false;
        this.cdr.markForCheck();
      }
    }
    return this.UserMatches;
  }

  /** Stages a teammate for invitation. */
  public StageUser(user: MeetInviteUserMatch): void {
    this.stage({ Kind: 'teammate', UserID: user.ID, Email: user.Email ?? null, Name: user.Name });
  }

  /** Stages the typed external email (validated). */
  public StageExternalEmail(): void {
    const email = this.Query.trim();
    if (!IsValidMeetInviteEmail(email)) {
      this.QueryError = `"${email}" is not a valid email address.`;
      this.cdr.markForCheck();
      return;
    }
    this.stage({ Kind: 'external', UserID: null, Email: email, Name: null });
  }

  public Unstage(recipient: MeetInviteRecipient): void {
    const key = recipientKey(recipient);
    this.Staged = this.Staged.filter((r) => recipientKey(r) !== key);
    this.cdr.markForCheck();
  }

  /** Sends every staged invite in parallel, updating each row as it settles. */
  public async SendInvites(): Promise<void> {
    const meetingId = this.MeetingID?.trim();
    if (!meetingId || this.Staged.length === 0 || this.Sending) {
      return;
    }
    const batch = this.Staged;
    this.Staged = [];
    this.Sending = true;
    for (const recipient of batch) {
      this.upsertDelivery({ ...recipient, Key: recipientKey(recipient), Status: 'sending', Detail: null });
    }
    this.cdr.markForCheck();
    await Promise.all(batch.map((recipient) => this.deliverOne(meetingId, recipient)));
    this.Sending = false;
    this.cdr.markForCheck();
  }

  /** Mints an external-guest magic link (no email) via `CreateMeetingGuestInvite`. */
  public async GenerateGuestLink(): Promise<string | null> {
    const meetingId = this.MeetingID?.trim();
    if (!meetingId || this.GeneratingGuestLink) {
      return null;
    }
    this.GeneratingGuestLink = true;
    this.GuestLinkError = null;
    this.cdr.markForCheck();
    try {
      const result = await this.resolveMeetingClient().CreateMeetingGuestInvite({ MeetingID: meetingId });
      if (!result.Success || !result.RedemptionUrl) {
        this.GuestLinkError = result.ErrorMessage || 'Could not create a guest link.';
        return null;
      }
      this.GeneratedGuestLinkUrl = result.RedemptionUrl;
      this.GuestLinkGenerated.emit(result.RedemptionUrl);
      this.InviteShared.emit('guest-link-created');
      return result.RedemptionUrl;
    } catch (err) {
      this.GuestLinkError = err instanceof Error ? err.message : String(err);
      return null;
    } finally {
      this.GeneratingGuestLink = false;
      this.cdr.markForCheck();
    }
  }

  public async CopyGuestLink(): Promise<boolean> {
    const url = this.EffectiveGuestLinkUrl;
    if (!url || !(await this.writeClipboard(url))) {
      return false;
    }
    this.GuestLinkCopied = true;
    this.CopiedGuestLink.emit(url);
    this.InviteShared.emit('link-copied');
    this.guestCopiedTimer = this.flash(this.guestCopiedTimer, () => (this.GuestLinkCopied = false));
    return true;
  }

  public async CopyJoinLink(): Promise<boolean> {
    const url = this.JoinUrl?.trim();
    if (!url || !(await this.writeClipboard(url))) {
      return false;
    }
    this.JoinLinkCopied = true;
    this.CopiedJoinLink.emit(url);
    this.InviteShared.emit('link-copied');
    this.joinCopiedTimer = this.flash(this.joinCopiedTimer, () => (this.JoinLinkCopied = false));
    return true;
  }

  /** Closes the dialog. */
  public Close(): void {
    this._visible = false;
    this.clearTimers();
    this.Closed.emit();
    this.cdr.markForCheck();
  }

  private stage(recipient: MeetInviteRecipient): void {
    const key = recipientKey(recipient);
    if (!this.Staged.some((r) => recipientKey(r) === key)) {
      this.Staged = [...this.Staged, recipient];
    }
    this.Query = '';
    this.QueryError = null;
    this.UserMatches = [];
    this.searchSeq++;
    this.Searching = false;
    this.cdr.markForCheck();
  }

  private filterMatches(rows: readonly MeetInviteUserMatch[]): MeetInviteUserMatch[] {
    const excluded = new UUIDSet(this.ExcludeUserIDs);
    const currentUserId = this.ProviderToUse?.CurrentUser?.ID ?? null;
    return rows.filter((r) => !excluded.Has(r.ID) && !(currentUserId && UUIDsEqual(r.ID, currentUserId)));
  }

  private async deliverOne(meetingId: string, recipient: MeetInviteRecipient): Promise<void> {
    const key = recipientKey(recipient);
    let result: MeetInviteDispatchResult;
    try {
      result = this.InviteDispatcher
        ? await this.InviteDispatcher({ MeetingID: meetingId, Recipient: recipient, JoinUrl: this.JoinUrl, GuestLinkUrl: this.EffectiveGuestLinkUrl })
        : await this.defaultDispatch(meetingId, recipient);
    } catch (err) {
      result = { Success: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
    }
    const row: MeetInviteDeliveryRow = { ...recipient, Key: key, ...DescribeMeetInviteOutcome(recipient, result) };
    this.upsertDelivery(row);
    this.InviteDelivered.emit(row);
    if (row.Status === 'sent') {
      this.InviteShared.emit('delivered');
    }
    this.cdr.markForCheck();
  }

  /** Teammates join the roster (the server notifies them); external guests get a personal magic-link email. */
  private async defaultDispatch(meetingId: string, recipient: MeetInviteRecipient): Promise<MeetInviteDispatchResult> {
    const client = this.resolveMeetingClient();
    if (recipient.Kind === 'teammate' && recipient.UserID) {
      const res = await client.UpdateMeeting({ MeetingID: meetingId, Participants: [{ UserID: recipient.UserID, Role: 'Attendee' }] });
      return { Success: res.Success, ErrorMessage: res.ErrorMessage, Outcome: 'added' };
    }
    const res = await client.CreateMeetingGuestInvite({ MeetingID: meetingId, Email: recipient.Email ?? undefined });
    return {
      Success: res.Success,
      ErrorMessage: res.ErrorMessage,
      Outcome: res.EmailSent ? 'emailed' : 'link-created',
      LinkUrl: res.RedemptionUrl ?? null,
    };
  }

  private upsertDelivery(row: MeetInviteDeliveryRow): void {
    const index = this.Deliveries.findIndex((d) => d.Key === row.Key);
    this.Deliveries = index >= 0 ? this.Deliveries.map((d, i) => (i === index ? row : d)) : [...this.Deliveries, row];
  }

  private async writeClipboard(text: string): Promise<boolean> {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      return false;
    }
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }

  private flash(existing: ReturnType<typeof setTimeout> | null, reset: () => void): ReturnType<typeof setTimeout> {
    if (existing) {
      clearTimeout(existing);
    }
    this.cdr.markForCheck();
    return setTimeout(() => {
      reset();
      this.cdr.markForCheck();
    }, COPIED_FLASH_MS);
  }

  /** Copies a `link-only` row's invite link (the email was not delivered, so the host shares it). */
  public async CopyDeliveryLink(row: MeetInviteDeliveryRow): Promise<void> {
    if (row.LinkUrl && (await this.writeClipboard(row.LinkUrl))) {
      this.CopiedDeliveryKey = row.Key;
      this.InviteShared.emit('link-copied');
      this.cdr.markForCheck();
    }
  }

  private resetTransientState(): void {
    this.Query = '';
    this.QueryError = null;
    this.UserMatches = [];
    this.matchesQuery = null;
    this.Staged = [];
    this.Deliveries = [];
    this.SearchError = null;
    this.GuestLinkError = null;
  }

  private clearTimers(): void {
    for (const timer of [this.searchTimer, this.guestCopiedTimer, this.joinCopiedTimer]) {
      if (timer) {
        clearTimeout(timer);
      }
    }
    this.searchTimer = null;
    this.guestCopiedTimer = null;
    this.joinCopiedTimer = null;
    this.searchSeq++;
  }

  private resolveMeetingClient(): GraphQLMeetingClient {
    return this.MeetingClientOverride ?? new GraphQLMeetingClient(this.ProviderToUse ?? undefined);
  }
}
