import { AfterViewChecked, ChangeDetectionStrategy, Component, ElementRef, EventEmitter, Input, Output, ViewChild, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DatePipe } from '@angular/common';
import type { LiveKitParticipantView } from '@memberjunction/livekit-room-core';
import { MJButtonDirective, MJEmptyStateComponent } from '@memberjunction/ng-ui-components';
import type { LiveKitChatAttachment, LiveKitChatComposeRequest, LiveKitChatMessage } from '../models';

/**
 * The room chat panel — renders public (`Everyone`), private direct (`DM`), reply, attachment,
 * reaction, and `ChatPolicy` gated chat UI plus optional ephemeral AI vision file drops.
 */
@Component({
  selector: 'mj-livekit-chat-panel',
  standalone: true,
  imports: [FormsModule, DatePipe, MJEmptyStateComponent, MJButtonDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="lk-chat">
      @if (ShowHeader) {
        <header class="lk-chat__head">
          <span><i class="fa-solid fa-comment"></i> Chat</span>
          <button type="button" class="lk-chat__close" aria-label="Close chat panel" title="Close" (click)="Close.emit()"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
        </header>
      }
      @if (ChatPolicy !== 'Everyone') {
        <div class="lk-chat__policy-banner" data-testid="chat-policy-banner">
          <i class="fa-solid fa-shield-halved" aria-hidden="true"></i>
          <span>
            {{ ChatPolicy === 'Disabled' ? 'Chat is disabled by the host.' : (CanSendChat ? 'Host-only chat mode enabled.' : 'Only the host can send messages right now.') }}
          </span>
        </div>
      }
      <div #scroll class="lk-chat__messages">
        @for (msg of Messages; track msg.ID ?? $index) {
          <div class="lk-chat__msg" [class.lk-chat__msg--me]="msg.IsLocal" [class.lk-chat__msg--dm]="msg.Scope === 'DM'">
            <div class="lk-chat__meta">
              <span class="lk-chat__sender">{{ msg.IsLocal ? 'You' : msg.Sender }}</span>
              @if (msg.Scope === 'DM') {
                <span class="lk-chat__dm-badge" data-testid="chat-dm-badge">
                  DM {{ msg.IsLocal && msg.RecipientDisplayName ? ('→ ' + msg.RecipientDisplayName) : 'Private' }}
                </span>
              }
              <span class="lk-chat__time">{{ msg.Timestamp | date: 'shortTime' }}</span>
            </div>
            @if (msg.ParentMessageID) {
              <div class="lk-chat__reply-ref">Replying to message</div>
            }
            <div class="lk-chat__bubble">{{ msg.Text }}</div>
            @if (msg.Attachments && msg.Attachments.length > 0) {
              <div class="lk-chat__attachments">
                @for (att of msg.Attachments; track att.FileID) {
                  <button type="button" class="lk-chat__attachment-chip" (click)="DownloadAttachment.emit(att)">
                    <i class="fa-solid fa-paperclip" aria-hidden="true"></i>
                    <span>{{ att.FileName }}</span>
                  </button>
                }
              </div>
            }
            <div class="lk-chat__msg-actions">
              @if (msg.Reactions && msg.Reactions.length > 0) {
                <div class="lk-chat__reaction-list">
                  @for (group of GroupReactions(msg); track group.Emoji) {
                    <button type="button" class="lk-chat__reaction-pill" (click)="React.emit({ Message: msg, Emoji: group.Emoji })">
                      {{ group.Emoji }} {{ group.Count }}
                    </button>
                  }
                </div>
              }
              @if (CanSendChat && msg.ID) {
                <div class="lk-chat__quick-actions">
                  <button type="button" class="lk-chat__action-link" title="Reply" (click)="SetReplyTarget(msg)">Reply</button>
                  @for (emoji of AvailableEmojis; track emoji) {
                    <button type="button" class="lk-chat__emoji-btn" [attr.aria-label]="'React ' + emoji" (click)="React.emit({ Message: msg, Emoji: emoji })">
                      {{ emoji }}
                    </button>
                  }
                </div>
              }
            </div>
            @if (msg.NotSent) {
              <div class="lk-chat__not-sent">
                <span class="lk-chat__not-sent-label"><i class="fa-solid fa-circle-exclamation" aria-hidden="true"></i> Not sent</span>
                <button type="button" mjButton Variant="flat" Size="sm" title="Send this message again" (click)="Retry.emit(msg)">
                  <i class="fa-solid fa-rotate-right" aria-hidden="true"></i> Retry
                </button>
              </div>
            }
          </div>
        } @empty {
          <mj-empty-state class="lk-chat__empty" Size="compact" Icon="" Title="No messages yet." />
        }
      </div>
      @if (ReplyingTo) {
        <div class="lk-chat__reply-banner">
          <span>Replying to {{ ReplyingTo.Sender }}</span>
          <button type="button" class="lk-chat__action-link" (click)="ReplyingTo = null">Cancel</button>
        </div>
      }
      @if (DmRecipients.length > 0 && CanSendChat) {
        <div class="lk-chat__scope-row">
          <label class="lk-chat__scope-label">To:</label>
          <select
            class="lk-chat__scope-select"
            data-testid="chat-recipient-select"
            [ngModel]="SelectedRecipientIdentity"
            (ngModelChange)="OnRecipientSelected($event)"
          >
            <option value="">Everyone</option>
            @for (p of DmRecipients; track p.Identity) {
              <option [value]="p.Identity">{{ p.DisplayName }} (DM)</option>
            }
          </select>
          @if (PendingAttachments.length > 0) {
            <span class="lk-chat__pending-files">{{ PendingAttachments.length }} file(s) attached</span>
          }
        </div>
      }
      <form class="lk-chat__composer" (submit)="send($event)">
        @if (CanSendChat && EnableFileUploads) {
          <label class="lk-chat__upload-btn" title="Attach MJ File" aria-label="Attach MJ File">
            <i class="fa-solid fa-paperclip" aria-hidden="true"></i>
            <input type="file" hidden (change)="OnFileInputChange($event, false)" />
          </label>
        }
        @if (CanSendChat && ShowVisionUpload) {
          <label class="lk-chat__upload-btn" title="Send ephemeral vision image to agent" aria-label="Send vision image">
            <i class="fa-solid fa-eye" aria-hidden="true"></i>
            <input type="file" accept="image/*" hidden (change)="OnFileInputChange($event, true)" />
          </label>
        }
        <input
          type="text"
          class="lk-chat__input"
          [(ngModel)]="draft"
          name="draft"
          autocomplete="off"
          [disabled]="!CanSendChat"
          [placeholder]="CanSendChat ? (SelectedScope === 'DM' ? 'Message privately…' : 'Type a message…') : 'Chat disabled'"
        />
        <button type="submit" class="lk-chat__send" aria-label="Send message" [disabled]="!CanSendChat || (!draft.trim() && PendingAttachments.length === 0)" title="Send"><i class="fa-solid fa-paper-plane" aria-hidden="true"></i></button>
      </form>
    </div>
  `,
  styles: [
    `
      :host {
        display: block;
        height: 100%;
      }
      .lk-chat {
        display: flex;
        flex-direction: column;
        height: 100%;
        background: var(--mj-bg-surface, #fff);
        border-left: 1px solid var(--mj-border-default, #e2e8f0);
      }
      .lk-chat__head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 10px 12px;
        font-weight: 600;
        color: var(--mj-text-primary, #334155);
        border-bottom: 1px solid var(--mj-border-subtle, #eef2f7);
      }
      .lk-chat__close {
        border: none;
        background: transparent;
        cursor: pointer;
        color: var(--mj-text-muted, #64748b);
      }
      .lk-chat__messages {
        flex: 1;
        overflow-y: auto;
        padding: 12px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .lk-chat__empty {
        color: var(--mj-text-muted, #64748b);
        font-size: 0.85rem;
        text-align: center;
        margin-top: 16px;
      }
      .lk-chat__msg {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        max-width: 85%;
      }
      .lk-chat__msg--me {
        align-self: flex-end;
        align-items: flex-end;
      }
      .lk-chat__meta {
        display: flex;
        gap: 6px;
        font-size: 0.68rem;
        color: var(--mj-text-muted, #64748b);
        margin-bottom: 2px;
      }
      .lk-chat__bubble {
        padding: 7px 11px;
        border-radius: 12px;
        background: var(--mj-bg-surface-card, #f1f5f9);
        color: var(--mj-text-primary, #334155);
        font-size: 0.88rem;
        word-break: break-word;
      }
      .lk-chat__msg--me .lk-chat__bubble {
        background: var(--mj-brand-primary, #0076b6);
        color: var(--mj-text-inverse, #fff);
      }
      .lk-chat__not-sent {
        display: flex;
        align-items: center;
        gap: 4px;
        margin-top: 2px;
      }
      .lk-chat__not-sent-label {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-size: 0.75rem;
        color: var(--mj-status-error-text, #b91c1c);
      }
      .lk-chat__not-sent-label i {
        color: var(--mj-status-error, #dc2626);
      }
      .lk-chat__composer {
        display: flex;
        gap: 8px;
        padding: 10px;
        border-top: 1px solid var(--mj-border-subtle, #eef2f7);
      }
      .lk-chat__input {
        flex: 1;
        padding: 8px 12px;
        border-radius: 999px;
        border: 1px solid var(--mj-border-default, #e2e8f0);
        background: var(--mj-bg-surface, #fff);
        color: var(--mj-text-primary, #334155);
        outline: none;
      }
      .lk-chat__input:focus {
        border-color: var(--mj-border-focus, #0076b6);
      }
      .lk-chat__send {
        width: 38px;
        border: none;
        border-radius: 50%;
        cursor: pointer;
        color: var(--mj-text-inverse, #fff);
        background: var(--mj-brand-primary, #0076b6);
      }
      .lk-chat__send:disabled {
        opacity: 0.5;
        cursor: default;
      }
      .lk-chat__policy-banner {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 6px 12px;
        font-size: 0.76rem;
        background: var(--mj-bg-surface-card);
        color: var(--mj-text-muted);
        border-bottom: 1px solid var(--mj-border-subtle);
      }
      .lk-chat__dm-badge {
        padding: 0 5px;
        border-radius: 4px;
        font-size: 0.68rem;
        font-weight: 600;
        background: var(--mj-status-warning);
        color: var(--mj-status-on-warning);
      }
      .lk-chat__reply-ref {
        font-size: 0.7rem;
        color: var(--mj-text-muted);
        margin-bottom: 2px;
      }
      .lk-chat__attachments,
      .lk-chat__reaction-list,
      .lk-chat__msg-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
        margin-top: 4px;
      }
      .lk-chat__attachment-chip,
      .lk-chat__reaction-pill {
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
        border-radius: 999px;
        padding: 2px 8px;
        font-size: 0.72rem;
        cursor: pointer;
      }
      .lk-chat__quick-actions {
        display: inline-flex;
        align-items: center;
        gap: 4px;
      }
      .lk-chat__action-link,
      .lk-chat__emoji-btn {
        border: none;
        background: transparent;
        color: var(--mj-text-muted);
        font-size: 0.72rem;
        cursor: pointer;
        padding: 0 2px;
      }
      .lk-chat__reply-banner,
      .lk-chat__scope-row {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 4px 10px;
        font-size: 0.75rem;
        border-top: 1px solid var(--mj-border-subtle);
        background: var(--mj-bg-surface-card);
        color: var(--mj-text-muted);
      }
      .lk-chat__scope-select {
        flex: 1;
        padding: 3px 6px;
        border-radius: 6px;
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
        font-size: 0.75rem;
      }
      .lk-chat__upload-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 32px;
        height: 36px;
        color: var(--mj-text-muted);
        cursor: pointer;
      }
    `,
  ],
})
export class LiveKitChatPanelComponent implements AfterViewChecked {
  private readonly hostEl = inject(ElementRef<HTMLElement>);
  @ViewChild('scroll') private scrollRef?: ElementRef<HTMLElement>;

  /** The chat messages to render. */
  @Input() public Messages: LiveKitChatMessage[] = [];
  /** Room participants used to pick private DM recipients. */
  @Input() public Participants: LiveKitParticipantView[] = [];
  /** Current meeting ChatPolicy (`Everyone | HostOnly | Disabled`). */
  @Input() public ChatPolicy: 'Everyone' | 'HostOnly' | 'Disabled' = 'Everyone';
  /** Whether the local participant is permitted to post messages under the active ChatPolicy. */
  @Input() public CanSendChat = true;
  /** Whether persistent MJ: Files uploads are available in the composer. */
  @Input() public EnableFileUploads = false;
  /** Whether ephemeral `mj.vision.attachment` uploads are visible (when agent vision is active). */
  @Input() public ShowVisionUpload = false;
  /** Pending persistent `MJ: Files` attachments queued for the next message. */
  @Input() public PendingAttachments: LiveKitChatAttachment[] = [];

  /** Emits the composed text when the user sends (public simple callers). */
  @Output() public Send = new EventEmitter<string>();
  /** Emits the full structured compose request (public/DM, reply, attachments). */
  @Output() public SendComposed = new EventEmitter<LiveKitChatComposeRequest>();
  /** Emits when the user clicks an emoji reaction pill or picker on a message. */
  @Output() public React = new EventEmitter<{ Message: LiveKitChatMessage; Emoji: string }>();
  /** Emits when the user picks a file to attach as an `MJ: Files` record. */
  @Output() public FileSelected = new EventEmitter<File>();
  /** Emits when the user picks an ephemeral image for `mj.vision.attachment`. */
  @Output() public VisionFileSelected = new EventEmitter<File>();
  /** Emits when the user clicks an attached file chip. */
  @Output() public DownloadAttachment = new EventEmitter<LiveKitChatAttachment>();
  /** Emits a message marked not sent ({@link LiveKitChatMessage.NotSent}) when the user asks to send it again. */
  @Output() public Retry = new EventEmitter<LiveKitChatMessage>();
  /** Emits when the user closes the panel. */
  @Output() public Close = new EventEmitter<void>();
  /** Render the panel's own header (title + close). Off inside the room's tabbed drawer, which has its own head. */
  @Input() public ShowHeader = true;

  /** Available quick emoji reactions. */
  public readonly AvailableEmojis = ['👍', '❤️', '🎉', '👏', '😂'] as const;
  /** Current target visibility scope (`'Everyone'` | `'DM'`). */
  public SelectedScope: 'Everyone' | 'DM' = 'Everyone';
  /** Target recipient identity when `SelectedScope === 'DM'`. */
  public SelectedRecipientIdentity = '';
  /** Message currently being replied to, if any. */
  public ReplyingTo: LiveKitChatMessage | null = null;
  /** The current composer draft text. */
  public Draft = '';

  /** Remote human/agent participants selectable as private DM targets. */
  public get DmRecipients(): LiveKitParticipantView[] {
    return this.Participants.filter((p) => !p.IsLocal);
  }

  /** @deprecated Use {@link Draft}. */
  public get draft() {
    return this.Draft;
  }
  /** @deprecated Use {@link Draft}. */
  public set draft(value) {
    this.Draft = value;
  }
  private lastCount = 0;

  public ngAfterViewChecked(): void {
    if (this.Messages.length !== this.lastCount) {
      this.lastCount = this.Messages.length;
      const el = this.scrollRef?.nativeElement;
      if (el) {
        el.scrollTop = el.scrollHeight;
      }
    }
  }

  /** Selects `'Everyone'` (`''`) or a remote participant identity (`'DM'`). */
  public OnRecipientSelected(identity: string): void {
    const trimmed = (identity ?? '').trim();
    this.SelectedRecipientIdentity = trimmed;
    this.SelectedScope = trimmed.length > 0 ? 'DM' : 'Everyone';
  }

  /** Sets or replaces the reply target message. */
  public SetReplyTarget(msg: LiveKitChatMessage): void {
    this.ReplyingTo = msg;
    if (msg.Scope === 'DM' && msg.SenderIdentity && !msg.IsLocal) {
      this.OnRecipientSelected(msg.SenderIdentity);
    }
  }

  /** Groups reactions on a message by emoji glyph with counts. */
  public GroupReactions(msg: LiveKitChatMessage): Array<{ Emoji: string; Count: number }> {
    const counts = new Map<string, number>();
    for (const r of msg.Reactions ?? []) {
      counts.set(r.Emoji, (counts.get(r.Emoji) ?? 0) + 1);
    }
    return Array.from(counts.entries()).map(([Emoji, Count]) => ({ Emoji, Count }));
  }

  /** Handles `<input type="file">` selections for either persistent `MJ: Files` drops or ephemeral `mj.vision.attachment`. */
  public OnFileInputChange(event: Event, isVision: boolean): void {
    const input = event.target as HTMLInputElement | null;
    const file = input?.files?.[0];
    if (!file) {
      return;
    }
    if (isVision) {
      this.VisionFileSelected.emit(file);
    } else {
      this.FileSelected.emit(file);
    }
    if (input) {
      input.value = '';
    }
  }

  /** Handles the composer submit — emits structured request and simple `Send`, clearing draft/reply state. */
  public send(event: Event): void {
    event.preventDefault();
    if (!this.CanSendChat) {
      return;
    }
    const text = this.Draft.trim();
    if (!text && this.PendingAttachments.length === 0) {
      return;
    }
    const targetRecipient =
      this.SelectedScope === 'DM'
        ? this.DmRecipients.find((p) => p.Identity === this.SelectedRecipientIdentity)
        : undefined;
    const composed: LiveKitChatComposeRequest = {
      Text: text,
      Scope: this.SelectedScope,
      ...(this.SelectedScope === 'DM' && this.SelectedRecipientIdentity
        ? {
            RecipientIdentity: this.SelectedRecipientIdentity,
            RecipientDisplayName: targetRecipient?.DisplayName ?? this.SelectedRecipientIdentity,
          }
        : {}),
      ...(this.ReplyingTo?.ID ? { ParentMessageID: this.ReplyingTo.ID } : {}),
      ...(this.PendingAttachments.length > 0 ? { Attachments: [...this.PendingAttachments] } : {}),
    };
    this.Send.emit(text);
    this.SendComposed.emit(composed);
    this.Draft = '';
    this.ReplyingTo = null;
  }
}
