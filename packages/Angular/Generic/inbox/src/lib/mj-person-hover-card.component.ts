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
import {
  HasActionablePersonIdentity,
  RecordOpenRequestedEventArgs,
  type InboxPersonIdentitySeed,
  type InboxPersonProfileModel,
} from '@memberjunction/inbox-core';
import {
  DEFAULT_PERSON_HOVER_CLOSE_DELAY_MS,
  DEFAULT_PERSON_HOVER_OPEN_DELAY_MS,
  InboxDomListenerBag,
  MJInboxPersonHovercardController,
} from '@memberjunction/inbox-core/dom';

/** Event emitted when the user clicks "Compose Email" inside `<mj-person-hover-card>`. */
export class PersonHoverCardComposeEventArgs {
  constructor(
    public readonly Email: string,
    public readonly DisplayName: string | null = null,
  ) {}
}

/** Event emitted when the user copies a contact detail inside `<mj-person-hover-card>`. */
export class PersonHoverCardCopyEventArgs {
  constructor(
    public readonly Key: string,
    public readonly Value: string,
  ) {}
}

/**
 * Reusable L1A standalone Angular wrapper around {@link MJInboxPersonHovercardController}.
 *
 * Wraps any projected trigger content (`<ng-content>`) with Outlook/Teams-grade hover intent
 * (~280ms open, ~200ms close grace), keyboard focus, click-to-pin, Escape dismiss, 1-click copy,
 * Quick Actions, and MemberJunction linked record navigation — with zero Router or MJ Core coupling.
 */
@Component({
  standalone: true,
  selector: 'mj-person-hover-card',
  host: {
    'data-mj-ui-layer': 'L1A',
    'data-mj-ui-name': 'mj-person-hover-card',
    style: 'display:inline-flex;align-items:center;',
  },
  template: `
    <span
      #triggerHost
      class="mj-inbox-person-trigger-inline"
      [attr.aria-label]="EffectiveAriaLabel"
      data-testid="mj-person-hover-card-trigger"
    >
      <ng-content></ng-content>
    </span>
    <div #popoverHost style="display:contents;"></div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJPersonHoverCardComponent implements AfterViewInit, OnDestroy {
  @ViewChild('triggerHost', { static: true }) private triggerHost?: ElementRef<HTMLElement>;
  @ViewChild('popoverHost', { static: true }) private popoverHost?: ElementRef<HTMLElement>;

  private controller: MJInboxPersonHovercardController | null = null;
  private readonly triggerListeners = new InboxDomListenerBag();
  private isInitialized = false;

  private _person: InboxPersonIdentitySeed | null = null;
  private _profile: InboxPersonProfileModel | null = null;
  private _resolveProfile:
    | ((seed: InboxPersonIdentitySeed) => Promise<InboxPersonProfileModel | null>)
    | null = null;
  private _resolveParticipantAvatar:
    | ((accountID: string, userIdentifier: string) => Promise<string | null>)
    | null = null;
  private _hoverDelayMs = DEFAULT_PERSON_HOVER_OPEN_DELAY_MS;
  private _closeDelayMs = DEFAULT_PERSON_HOVER_CLOSE_DELAY_MS;
  private _pinOnClick = true;
  private _triggerAriaLabel: string | null = null;

  @Input()
  public set Person(value: InboxPersonIdentitySeed | null | undefined) {
    this._person = value ?? null;
    if (this.isInitialized) {
      const wasOpen = this.controller?.GetIsOpen() ?? false;
      const wasPinned = this.controller?.GetIsPinned() ?? false;
      this.rebindTrigger();
      if (wasOpen) {
        const triggerEl = this.triggerHost?.nativeElement;
        if (this._person && triggerEl) {
          this.controller?.OpenForSeed(this._person, triggerEl, wasPinned, 'ng-person-trigger');
        } else {
          this.controller?.Close(false);
        }
      }
    }
  }
  public get Person(): InboxPersonIdentitySeed | null {
    return this._person;
  }

  @Input()
  public set Profile(value: InboxPersonProfileModel | null | undefined) {
    this._profile = value ?? null;
    this.controller?.Update({ StaticProfile: this._profile });
  }
  public get Profile(): InboxPersonProfileModel | null {
    return this._profile;
  }

  @Input()
  public set ResolveProfile(
    value:
      | ((seed: InboxPersonIdentitySeed) => Promise<InboxPersonProfileModel | null>)
      | null
      | undefined,
  ) {
    this._resolveProfile = value ?? null;
    this.controller?.Update({ ResolvePersonProfile: this._resolveProfile ?? undefined });
  }
  public get ResolveProfile():
    | ((seed: InboxPersonIdentitySeed) => Promise<InboxPersonProfileModel | null>)
    | null {
    return this._resolveProfile;
  }

  @Input()
  public set ResolveParticipantAvatar(
    value: ((accountID: string, userIdentifier: string) => Promise<string | null>) | null | undefined,
  ) {
    this._resolveParticipantAvatar = value ?? null;
    this.controller?.Update({
      ResolveParticipantAvatar: this._resolveParticipantAvatar ?? undefined,
    });
  }
  public get ResolveParticipantAvatar():
    | ((accountID: string, userIdentifier: string) => Promise<string | null>)
    | null {
    return this._resolveParticipantAvatar;
  }

  @Input()
  public set HoverDelayMs(value: number) {
    this._hoverDelayMs = value;
    this.controller?.Update({ HoverDelayMs: value });
  }
  public get HoverDelayMs(): number {
    return this._hoverDelayMs;
  }

  @Input()
  public set CloseDelayMs(value: number) {
    this._closeDelayMs = value;
    this.controller?.Update({ CloseDelayMs: value });
  }
  public get CloseDelayMs(): number {
    return this._closeDelayMs;
  }

  @Input()
  public set PinOnClick(value: boolean) {
    this._pinOnClick = value;
    if (this.isInitialized) {
      this.rebindTrigger();
    }
  }
  public get PinOnClick(): boolean {
    return this._pinOnClick;
  }

  @Input()
  public set TriggerAriaLabel(value: string | null | undefined) {
    this._triggerAriaLabel = value ?? null;
  }
  public get TriggerAriaLabel(): string | null {
    return this._triggerAriaLabel;
  }

  @Output() public readonly ComposeEmail = new EventEmitter<PersonHoverCardComposeEventArgs>();
  @Output() public readonly RecordOpenRequested = new EventEmitter<RecordOpenRequestedEventArgs>();
  @Output() public readonly FieldCopied = new EventEmitter<PersonHoverCardCopyEventArgs>();

  public get EffectiveAriaLabel(): string | null {
    if (!this._person || !HasActionablePersonIdentity(this._person)) return null;
    if (this._triggerAriaLabel) return this._triggerAriaLabel;
    const name = this._person.DisplayName?.trim() || this._person.Email?.trim() || 'person';
    return `View profile for ${name}`;
  }

  public ngAfterViewInit(): void {
    const popoverEl = this.popoverHost?.nativeElement;
    if (!popoverEl) return;

    this.controller = new MJInboxPersonHovercardController({
      ResolvePersonProfile: this._resolveProfile ?? undefined,
      ResolveParticipantAvatar: this._resolveParticipantAvatar ?? undefined,
      StaticProfile: this._profile,
      HoverDelayMs: this._hoverDelayMs,
      CloseDelayMs: this._closeDelayMs,
      OnComposeEmail: (email, displayName) => {
        this.ComposeEmail.emit(new PersonHoverCardComposeEventArgs(email, displayName ?? null));
      },
      OnRecordOpenRequested: (args) => {
        this.RecordOpenRequested.emit(args);
      },
      OnFieldCopied: (key, value) => {
        this.FieldCopied.emit(new PersonHoverCardCopyEventArgs(key, value));
      },
    });
    this.controller.Mount(popoverEl);
    this.isInitialized = true;
    this.rebindTrigger();
  }

  /** Programmatically open the hover card (optionally pinned). */
  public Open(pinned = false): void {
    const triggerEl = this.triggerHost?.nativeElement;
    if (!this.controller || !triggerEl || !this._person) return;
    this.controller.OpenForSeed(this._person, triggerEl, pinned, 'ng-person-trigger');
  }

  /** Programmatically close the hover card. */
  public Close(restoreFocus = false): void {
    this.controller?.Close(restoreFocus);
  }

  /** Clear cached person profiles held by this card instance. */
  public ClearCache(): void {
    this.controller?.ClearCache();
  }

  public ngOnDestroy(): void {
    this.triggerListeners.Clear();
    this.controller?.Destroy();
    this.controller = null;
  }

  private rebindTrigger(): void {
    this.triggerListeners.Clear();
    this.controller?.ClearRegisteredTriggers();
    const triggerEl = this.triggerHost?.nativeElement;
    if (!this.controller || !triggerEl) return;
    if (!this._person || !HasActionablePersonIdentity(this._person)) {
      triggerEl.removeAttribute('role');
      triggerEl.removeAttribute('tabindex');
      triggerEl.removeAttribute('aria-haspopup');
      triggerEl.removeAttribute('aria-expanded');
      return;
    }
    // Avoid nested interactive roles when projected content already contains a native button or link.
    const nestedInteractive = triggerEl.querySelector<HTMLElement>('button, a[href]');
    const effectiveTarget = nestedInteractive ?? triggerEl;
    if (nestedInteractive) {
      triggerEl.removeAttribute('role');
      triggerEl.removeAttribute('tabindex');
    } else {
      triggerEl.setAttribute('role', 'button');
      triggerEl.tabIndex = 0;
    }
    this.controller.BindTrigger({
      Key: 'ng-person-trigger',
      Seed: this._person,
      AnchorEl: effectiveTarget,
      HoverTargetEl: effectiveTarget,
      Listeners: this.triggerListeners,
      PinOnClick: this._pinOnClick,
    });
  }
}
