import {
  ApplicationRef,
  ComponentRef,
  EnvironmentInjector,
  Type,
  createComponent,
} from '@angular/core';
import { MJGlobal } from '@memberjunction/global';
import {
  INBOX_NOTIFICATIONS_ACCOUNT_ID,
  INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID,
  INBOX_NOTIFICATIONS_DRIVER_CLASS,
  type InboxThreadModel,
} from '@memberjunction/inbox-core';
import { BaseNotificationCardComponent } from '@memberjunction/ng-notifications';
import {
  DefaultNotificationCardRegistry,
  type AgentRequestFormModel,
  type AgentRequestFormSubmission,
  type InboxNotificationFeedItem,
  type NotificationCardAction,
  type NotificationNavigationIntent,
  type NotificationResolvedBanner,
} from '@memberjunction/notifications-core';
import {
  MJAgentRequestFormController,
  MJNotificationCardController,
} from '@memberjunction/notifications-core/dom';

/** Callbacks forwarded from the rendered Notification Card inside the standard Inbox reading pane. */
export interface InboxNotificationDetailCallbacks {
  OnCardAction: (action: NotificationCardAction) => void;
  OnAgentRequestSubmit: (submission: AgentRequestFormSubmission) => void;
  OnNavigateIntent: (intent: NotificationNavigationIntent) => void;
  OnMarkReadChange: (notificationId: string, unread: boolean) => void;
  OnMarkDone: (notificationId: string) => void;
  OnActionCompleted: () => void;
  OnClearDeepLink: () => void;
  OnPreferencesRequested?: () => void;
}

/** Render payload for the Notification detail host inside the standard Inbox reading pane. */
export interface InboxNotificationDetailRenderInput {
  Item: InboxNotificationFeedItem | null;
  ResolvedBanner: NotificationResolvedBanner | null;
  AgentRequestForm: AgentRequestFormModel | null;
  IsBusy: boolean;
  DeepLinkUnavailable: boolean;
}

/**
 * Pure L3A mapper projecting an {@link InboxNotificationFeedItem} into the unified
 * {@link InboxThreadModel} shape so Notifications and Email/Teams threads render inside
 * the EXACT SAME middle list using the EXACT SAME row grammar.
 */
export function MapNotificationFeedItemToInboxThread(
  item: InboxNotificationFeedItem,
): InboxThreadModel {
  const rec = item.Notification;
  const senderName =
    rec.SourceAgentName?.trim() ||
    item.SourceAppName?.trim() ||
    rec.SourceApplicationName?.trim() ||
    rec.NotificationTypeName?.trim() ||
    'MemberJunction';
  const sourceApp = item.SourceAppName?.trim() || rec.SourceApplicationName?.trim() || null;
  const isNeedsActionOpen = Boolean(item.NeedsAction && !item.ActionCompletedAt);

  return {
    ID: item.ID,
    ItemKind: 'notification',
    NotificationID: item.ID,
    NeedsAction: isNeedsActionOpen,
    ActionCompletedAt: item.ActionCompletedAt,
    NotificationIconClass: item.IconClass ?? rec.NotificationTypeIcon ?? 'fa-solid fa-bell',
    NotificationSourceAppName: sourceApp,
    NotificationTypeName: rec.NotificationTypeName ?? null,
    NotificationPriority: item.Priority,
    AccountID: INBOX_NOTIFICATIONS_ACCOUNT_ID,
    ChannelTypeID: INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID,
    ChannelDisplayName: 'Notifications',
    ChannelDriverClass: INBOX_NOTIFICATIONS_DRIVER_CLASS,
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Ticket',
    SourceChannelKind: 'Notifications',
    Subject: item.Title,
    Snippet: item.Snippet,
    SenderName: senderName,
    SenderAddress: sourceApp ?? 'notifications@memberjunction',
    Participants: [],
    LastActivityAt: item.SortTimestamp,
    Status: 'Open',
    IsRead: !item.IsUnread,
    UnreadCount: item.IsUnread ? 1 : 0,
    IsStarred: false,
    NeedsReply: false,
    IsExternalAudience: false,
    HasSentMessage: false,
    MessageCount: 1,
    MessagesPerHour: 0,
    MentionsCurrentUser: false,
    Tags: sourceApp ? [sourceApp] : [],
    TriagePriority: item.Priority === 'High' ? 'High' : null,
    EntityLinks: [],
    Messages: [],
    IsHydrated: true,
  };
}

/**
 * L3A reading-pane plugin renderer mounting either a `@RegisterClass(BaseNotificationCardComponent, ...)`
 * Angular override OR the framework-agnostic L1 `MJNotificationCardController` + `MJAgentRequestFormController`
 * cleanly inside the standard Unified Inbox reading pane (`notificationDetailHostEl`).
 */
export class InboxNotificationDetailRenderer {
  private currentContainer: HTMLElement | null = null;
  private headerSlotEl: HTMLElement | null = null;
  private bodySlotEl: HTMLElement | null = null;
  private cardSlotEl: HTMLElement | null = null;
  private formSlotEl: HTMLElement | null = null;
  private l1CardController: MJNotificationCardController | null = null;
  private l1AgentFormController: MJAgentRequestFormController | null = null;
  private customCardRef: ComponentRef<BaseNotificationCardComponent> | null = null;
  private customCardType: Type<BaseNotificationCardComponent> | null = null;
  private customCardSubs: Array<{ unsubscribe: () => void }> = [];

  constructor(
    private readonly envInjector: EnvironmentInjector | null,
    private readonly appRef: ApplicationRef | null,
  ) {}

  public Render(
    container: HTMLElement,
    input: InboxNotificationDetailRenderInput,
    callbacks: InboxNotificationDetailCallbacks,
  ): void {
    if (this.currentContainer !== container) {
      this.Destroy();
      this.currentContainer = container;
    }

    if (input.DeepLinkUnavailable) {
      this.teardownControllers();
      this.renderUnavailableState(container, callbacks);
      return;
    }

    if (!input.Item) {
      this.teardownControllers();
      container.replaceChildren();
      return;
    }

    this.ensureReadingPaneShell(container);
    this.renderReaderToolbar(this.headerSlotEl!, input, callbacks);

    const record = input.Item.Notification;
    const driverKey = (record.CardDriverClass ?? '').trim();
    const reg = driverKey
      ? MJGlobal.Instance.ClassFactory.GetRegistration(BaseNotificationCardComponent, driverKey)
      : null;

    if (
      reg &&
      reg.SubClass &&
      reg.SubClass !== BaseNotificationCardComponent &&
      this.envInjector
    ) {
      this.teardownL1Controllers();
      this.mountOrUpdateCustomCard(
        this.bodySlotEl!,
        reg.SubClass as Type<BaseNotificationCardComponent>,
        input,
        callbacks,
      );
      return;
    }

    this.teardownCustomCard();
    this.mountOrUpdateL1Controllers(this.bodySlotEl!, input, callbacks);
  }

  public SetAgentFormSaving(saving: boolean): void {
    this.l1AgentFormController?.SetSaving(saving);
  }

  public Destroy(): void {
    this.teardownControllers();
    this.headerSlotEl = null;
    this.bodySlotEl = null;
    if (this.currentContainer) {
      this.currentContainer.replaceChildren();
      this.currentContainer = null;
    }
  }

  private ensureReadingPaneShell(container: HTMLElement): void {
    if (
      this.headerSlotEl &&
      this.bodySlotEl &&
      container.contains(this.headerSlotEl) &&
      container.contains(this.bodySlotEl)
    ) {
      return;
    }
    this.teardownControllers();
    const doc = container.ownerDocument;
    container.replaceChildren();
    this.headerSlotEl = doc.createElement('div');
    this.headerSlotEl.className = 'mj-inbox-reader-header';
    this.headerSlotEl.setAttribute('data-channel-kind', 'notification');
    this.headerSlotEl.setAttribute('data-testid', 'inbox-notification-reader-header');
    this.bodySlotEl = doc.createElement('div');
    this.bodySlotEl.className = 'mj-inbox-notification-detail-body';
    container.append(this.headerSlotEl, this.bodySlotEl);
  }

  private renderReaderToolbar(
    headerEl: HTMLElement,
    input: InboxNotificationDetailRenderInput,
    callbacks: InboxNotificationDetailCallbacks,
  ): void {
    const item = input.Item!;
    const rec = item.Notification;
    const doc = headerEl.ownerDocument;
    const topRow = doc.createElement('div');
    topRow.className = 'mj-inbox-reader-header-top';

    const titleGroup = doc.createElement('div');
    titleGroup.className = 'mj-inbox-reader-header-title-group';
    const subject = doc.createElement('h2');
    subject.className = 'mj-inbox-reader-subject';
    subject.textContent = item.Title;
    titleGroup.appendChild(subject);

    if (item.Priority === 'High') {
      const prio = doc.createElement('span');
      prio.className = 'mj-inbox-chip mj-inbox-chip-priority-high';
      prio.textContent = 'High';
      titleGroup.appendChild(prio);
    }

    const actions = doc.createElement('div');
    actions.className = 'mj-inbox-reader-actions';
    const quick = doc.createElement('div');
    quick.className = 'mj-inbox-quick-actions';

    const readBtn = doc.createElement('button');
    readBtn.type = 'button';
    readBtn.className = 'mj-inbox-btn-subtle';
    readBtn.disabled = input.IsBusy;
    readBtn.setAttribute('data-testid', 'inbox-notif-action-read');
    readBtn.textContent = item.IsUnread ? 'Mark Read' : 'Mark Unread';
    readBtn.addEventListener('click', () => callbacks.OnMarkReadChange(item.ID, !item.IsUnread));
    quick.appendChild(readBtn);

    if (item.NeedsAction && !item.ActionCompletedAt) {
      const doneBtn = doc.createElement('button');
      doneBtn.type = 'button';
      doneBtn.className = 'mj-inbox-btn-subtle';
      doneBtn.disabled = input.IsBusy;
      doneBtn.setAttribute('data-testid', 'inbox-notif-action-done');
      doneBtn.textContent = 'Mark Done';
      doneBtn.addEventListener('click', () => callbacks.OnMarkDone(item.ID));
      quick.appendChild(doneBtn);
    }

    if (callbacks.OnPreferencesRequested) {
      const prefsBtn = doc.createElement('button');
      prefsBtn.type = 'button';
      prefsBtn.className = 'mj-inbox-icon-btn';
      prefsBtn.title = 'Notification preferences';
      prefsBtn.setAttribute('aria-label', 'Notification preferences');
      prefsBtn.setAttribute('data-testid', 'inbox-notif-action-prefs');
      const gear = doc.createElement('i');
      gear.className = 'fa-solid fa-sliders';
      gear.setAttribute('aria-hidden', 'true');
      prefsBtn.appendChild(gear);
      prefsBtn.addEventListener('click', () => callbacks.OnPreferencesRequested?.());
      quick.appendChild(prefsBtn);
    }

    actions.appendChild(quick);
    topRow.append(titleGroup, actions);

    const meta = doc.createElement('div');
    meta.className = 'mj-inbox-notification-reader-meta';
    const metaParts = [
      'Notifications',
      rec.NotificationTypeName,
      item.SourceAppName ?? rec.SourceApplicationName,
    ].filter((part): part is string => Boolean(part && part.trim()));
    meta.textContent = metaParts.join(' · ');

    headerEl.replaceChildren(topRow, meta);
  }

  private renderUnavailableState(
    container: HTMLElement,
    callbacks: InboxNotificationDetailCallbacks,
  ): void {
    this.headerSlotEl = null;
    this.bodySlotEl = null;
    const doc = container.ownerDocument;
    const box = doc.createElement('section');
    box.className = 'mj-inbox-onboarding';
    box.setAttribute('data-testid', 'notif-deeplink-unavailable');
    box.setAttribute('role', 'status');

    const iconWrap = doc.createElement('div');
    iconWrap.className = 'mj-inbox-onboarding-icon';
    const icon = doc.createElement('i');
    icon.className = 'fa-solid fa-bell-slash';
    icon.setAttribute('aria-hidden', 'true');
    iconWrap.appendChild(icon);

    const title = doc.createElement('h2');
    title.className = 'mj-inbox-onboarding-title';
    title.textContent = 'Notification unavailable';

    const desc = doc.createElement('p');
    desc.className = 'mj-inbox-onboarding-desc';
    desc.textContent = 'This notification could not be found or belongs to another account.';

    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'mj-inbox-btn-primary';
    btn.setAttribute('data-testid', 'notif-deeplink-back-btn');
    btn.textContent = 'Back to Inbox';
    btn.addEventListener('click', () => callbacks.OnClearDeepLink(), { once: true });

    box.append(iconWrap, title, desc, btn);
    container.replaceChildren(box);
  }

  private mountOrUpdateL1Controllers(
    container: HTMLElement,
    input: InboxNotificationDetailRenderInput,
    callbacks: InboxNotificationDetailCallbacks,
  ): void {
    const record = input.Item!.Notification;
    const doc = container.ownerDocument;

    if (!this.cardSlotEl || !container.contains(this.cardSlotEl)) {
      this.teardownL1Controllers();
      container.replaceChildren();
      this.cardSlotEl = doc.createElement('div');
      this.cardSlotEl.className = 'mj-inbox-notif-card-slot';
      this.cardSlotEl.setAttribute('data-testid', 'notif-l1-card-host');
      this.formSlotEl = doc.createElement('div');
      this.formSlotEl.className = 'mj-inbox-notif-agent-form-slot';
      this.formSlotEl.setAttribute('data-testid', 'notif-l1-agent-form-host');
      container.append(this.cardSlotEl, this.formSlotEl);
    }

    const fullModel = DefaultNotificationCardRegistry.BuildCardModel(record, {
      ResolvedBanner: input.ResolvedBanner,
      AgentRequestForm: input.AgentRequestForm,
    });
    const cardOnlyModel = { ...fullModel, AgentRequestForm: null };

    if (!this.l1CardController) {
      this.l1CardController = new MJNotificationCardController(this.cardSlotEl, cardOnlyModel, {
        OnAction: (action) => callbacks.OnCardAction(action),
      });
    } else {
      this.l1CardController.Update(cardOnlyModel, { IsSaving: input.IsBusy });
    }

    if (this.formSlotEl && input.AgentRequestForm) {
      this.formSlotEl.hidden = false;
      if (!this.l1AgentFormController) {
        this.l1AgentFormController = new MJAgentRequestFormController(
          this.formSlotEl,
          input.AgentRequestForm,
          {
            OnSubmit: (submission) => callbacks.OnAgentRequestSubmit(submission),
            OnOpenConversation: (conversationId) =>
              callbacks.OnNavigateIntent({ Kind: 'conversation', ConversationID: conversationId }),
          },
        );
      } else {
        this.l1AgentFormController.Update(input.AgentRequestForm, { IsSaving: input.IsBusy });
      }
    } else if (this.formSlotEl) {
      this.formSlotEl.hidden = true;
      this.l1AgentFormController?.Destroy();
      this.l1AgentFormController = null;
    }
  }

  private mountOrUpdateCustomCard(
    container: HTMLElement,
    componentType: Type<BaseNotificationCardComponent>,
    input: InboxNotificationDetailRenderInput,
    callbacks: InboxNotificationDetailCallbacks,
  ): void {
    const record = input.Item!.Notification;
    if (this.customCardRef && this.customCardType === componentType && container.contains(this.customCardRef.location.nativeElement)) {
      this.customCardRef.instance.Notification = record;
      this.customCardRef.instance.ResolvedBanner = input.ResolvedBanner;
      this.customCardRef.instance.Busy = input.IsBusy;
      this.customCardRef.changeDetectorRef.detectChanges();
      return;
    }

    this.teardownCustomCard();
    const doc = container.ownerDocument;
    const mountEl = doc.createElement('div');
    mountEl.setAttribute('data-testid', 'notif-custom-card-host');
    container.replaceChildren(mountEl);

    const ref = createComponent(componentType, {
      environmentInjector: this.envInjector!,
      hostElement: mountEl,
    });
    this.appRef?.attachView(ref.hostView);
    ref.instance.Notification = record;
    ref.instance.ResolvedBanner = input.ResolvedBanner;
    ref.instance.Busy = input.IsBusy;
    this.customCardRef = ref;
    this.customCardType = componentType;
    this.customCardSubs = [
      ref.instance.Navigate.subscribe((intent) => callbacks.OnNavigateIntent(intent)),
      ref.instance.MarkReadChange.subscribe((e) => callbacks.OnMarkReadChange(e.NotificationID, e.Unread)),
      ref.instance.MarkDone.subscribe((e) => callbacks.OnMarkDone(e.NotificationID)),
      ref.instance.ActionCompleted.subscribe(() => callbacks.OnActionCompleted()),
    ];
    ref.changeDetectorRef.detectChanges();
  }

  private teardownControllers(): void {
    this.teardownL1Controllers();
    this.teardownCustomCard();
  }

  private teardownL1Controllers(): void {
    this.l1CardController?.Destroy();
    this.l1CardController = null;
    this.l1AgentFormController?.Destroy();
    this.l1AgentFormController = null;
    this.cardSlotEl = null;
    this.formSlotEl = null;
  }

  private teardownCustomCard(): void {
    for (const sub of this.customCardSubs) {
      sub.unsubscribe();
    }
    this.customCardSubs = [];
    if (this.customCardRef) {
      this.appRef?.detachView(this.customCardRef.hostView);
      this.customCardRef.destroy();
      this.customCardRef = null;
    }
    this.customCardType = null;
  }
}
