import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  OnDestroy,
  Output,
  ViewChild,
} from '@angular/core';
import type {
  InboxMessageReactionModel,
  InboxReactionCapabilities,
} from '@memberjunction/inbox-core';
import { MJInboxEmojiPickerController } from '@memberjunction/inbox-core/dom';

/** Event args emitted when a user selects an emoji inside {@link MJInboxEmojiPickerComponent}. */
export class InboxEmojiSelectedEventArgs {
  constructor(
    public readonly Emoji: string,
    public readonly ReactionType: string,
    public readonly Action: 'add' | 'remove',
  ) {}
}

const DEFAULT_CAPABILITIES: InboxReactionCapabilities = {
  Supported: true,
  AllowedEmojis: null,
  SupportsFullUnicodeReactions: true,
  SupportsRemove: true,
};

/**
 * Pure L1A standalone reusable Angular Emoji Picker Popover / Inline component mounting
 * {@link MJInboxEmojiPickerController} from `@memberjunction/inbox-core/dom`.
 * Zero duplicated DOM markup, zero MJ Core, zero Router, 100% `--mj-*` semantic design tokens.
 */
@Component({
  standalone: true,
  selector: 'mj-inbox-emoji-picker',
  host: {
    'data-mj-ui-layer': 'L1A',
    'data-mj-ui-name': 'mj-inbox-emoji-picker',
  },
  template: `<div #l1Host></div>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJInboxEmojiPickerComponent implements AfterViewInit, OnDestroy {
  @ViewChild('l1Host', { static: true }) private l1Host?: ElementRef<HTMLElement>;
  private controller: MJInboxEmojiPickerController | null = null;
  private capabilities: InboxReactionCapabilities = DEFAULT_CAPABILITIES;
  private currentReactions: ReadonlyArray<InboxMessageReactionModel> = [];
  private recentEmojis: ReadonlyArray<string> = [];
  private inlineMode = true;
  private messageID = 'picker';

  @Input()
  public set Capabilities(value: InboxReactionCapabilities | null | undefined) {
    this.capabilities = value ?? DEFAULT_CAPABILITIES;
    this.controller?.Update({ Capabilities: this.capabilities });
  }
  public get Capabilities(): InboxReactionCapabilities {
    return this.capabilities;
  }

  @Input()
  public set CurrentReactions(value: ReadonlyArray<InboxMessageReactionModel> | null | undefined) {
    this.currentReactions = value ?? [];
    this.controller?.Update({ CurrentReactions: this.currentReactions });
  }
  public get CurrentReactions(): ReadonlyArray<InboxMessageReactionModel> {
    return this.currentReactions;
  }

  @Input()
  public set RecentEmojis(value: ReadonlyArray<string> | null | undefined) {
    this.recentEmojis = value ?? [];
    this.controller?.Update({ RecentEmojis: this.recentEmojis });
  }
  public get RecentEmojis(): ReadonlyArray<string> {
    return this.recentEmojis;
  }

  @Input()
  public set InlineMode(value: boolean) {
    const next = Boolean(value);
    if (next === this.inlineMode) return;
    this.inlineMode = next;
    this.controller?.Update({ InlineMode: this.inlineMode });
  }
  public get InlineMode(): boolean {
    return this.inlineMode;
  }

  @Input()
  public set MessageID(value: string | null | undefined) {
    this.messageID = value?.trim() || 'picker';
    this.controller?.Update({ MessageID: this.messageID });
  }
  public get MessageID(): string {
    return this.messageID;
  }

  @Output() public readonly EmojiSelected = new EventEmitter<InboxEmojiSelectedEventArgs>();
  @Output() public readonly Closed = new EventEmitter<void>();

  public ngAfterViewInit(): void {
    const host = this.l1Host?.nativeElement;
    if (!host) return;
    this.controller = new MJInboxEmojiPickerController({
      InlineMode: this.inlineMode,
      Capabilities: this.capabilities,
      CurrentReactions: this.currentReactions,
      RecentEmojis: this.recentEmojis,
      MessageID: this.messageID,
      OnSelectEmoji: (emoji, reactionType, action) => {
        this.EmojiSelected.emit(new InboxEmojiSelectedEventArgs(emoji, reactionType, action));
      },
      OnClose: () => {
        this.Closed.emit();
      },
    });
    this.controller.Mount(host);
  }

  /** Imperatively open the picker as a viewport-clamped popover anchored to `anchorEl`. */
  public Open(anchorEl: HTMLElement, messageID?: string): void {
    this.controller?.Open({
      AnchorEl: anchorEl,
      MessageID: messageID?.trim() || this.messageID,
      Capabilities: this.capabilities,
      CurrentReactions: this.currentReactions,
      RecentEmojis: this.recentEmojis,
      OnSelectEmoji: (emoji, reactionType, action) => {
        this.EmojiSelected.emit(new InboxEmojiSelectedEventArgs(emoji, reactionType, action));
      },
      OnClose: () => {
        this.Closed.emit();
      },
    });
  }

  /** Close the floating popover and optionally restore focus to its anchor trigger. */
  public Close(restoreFocus = false): void {
    this.controller?.Close(restoreFocus);
  }

  /** Return `true` when the picker is currently open. */
  public IsOpen(): boolean {
    return this.controller?.IsOpen() ?? false;
  }

  public ngOnDestroy(): void {
    this.controller?.Destroy();
    this.controller = null;
  }
}
