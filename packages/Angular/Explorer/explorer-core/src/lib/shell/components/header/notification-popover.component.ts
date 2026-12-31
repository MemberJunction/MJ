import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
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
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { IMetadataProvider } from '@memberjunction/core';
import { MJUserNotificationEntity, MJUserNotificationTypeEntity } from '@memberjunction/core-entities';
import { ApplicationManager } from '@memberjunction/ng-base-application';
import { MJNotificationService, OSNotificationPermissionBannerComponent } from '@memberjunction/ng-notifications';
import { NavigationService, SharedService } from '@memberjunction/ng-shared';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { ClassifyNotificationMessage } from '../../../user-notifications/user-notifications.component';
import {
  FormatRelativeNotificationTime,
  GetNotificationTypeDisplay,
  GetSortedNotificationTypes,
  IsNotificationClickable,
  MarkNotificationAsRead,
  NavigateToNotificationTarget,
} from '../../../user-notifications/notification-action.helpers';

export type NotificationPopoverTab = 'unread' | 'all';

export interface NotificationPopoverVM {
  Notification: MJUserNotificationEntity;
  Preview: string;
  RelativeTime: string;
  TypeIcon: string;
  TypeColor: string;
  TypeName: string;
  Clickable: boolean;
}

/** Maximum rows rendered inside the anchored header popover so the dropdown stays scannable; full history lives in the Notifications tab. */
const MAX_POPOVER_ITEMS = 20;

/**
 * Anchored header dropdown popover for quick notification triage — lets users glance at
 * unread alerts, mark items read in-place, jump straight to notification preferences, or
 * open the full Notifications tab without losing their current workspace context.
 */
@Component({
  standalone: true,
  selector: 'mj-notification-popover',
  imports: [CommonModule, OSNotificationPermissionBannerComponent],
  templateUrl: './notification-popover.component.html',
  styleUrls: ['./notification-popover.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NotificationPopoverComponent extends BaseAngularComponent implements OnInit, OnChanges, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly hostRef: ElementRef<HTMLElement> = inject(ElementRef);
  private readonly sharedService = inject(SharedService);
  private readonly navigationService = inject(NavigationService);
  private readonly appManager = inject(ApplicationManager);
  private readonly destroy$ = new Subject<void>();

  @Input() IsOpen = false;

  @Output() CloseRequested = new EventEmitter<void>();
  @Output() ViewAllRequested = new EventEmitter<void>();
  @Output() PreferencesRequested = new EventEmitter<void>();

  public ActiveTab: NotificationPopoverTab = 'unread';
  public AllNotifications: MJUserNotificationEntity[] = [];
  public UnreadCount = 0;
  public VisibleItems: NotificationPopoverVM[] = [];
  public FilteredTotalCount = 0;
  public MarkingAllRead = false;

  private static nextInstanceId = 0;

  private initialized = false;
  private destroyed = false;
  private userPickedTab = false;
  private readonly instanceId = NotificationPopoverComponent.nextInstanceId++;
  private notificationTypes: MJUserNotificationTypeEntity[] = [];
  private readonly previewCache = new Map<string, { rawMessage: string; preview: string }>();

  ngOnInit(): void {
    this.initialized = true;
    this.notificationTypes = GetSortedNotificationTypes();
    MJNotificationService.Notifications$
      .pipe(takeUntil(this.destroy$))
      .subscribe(notifications => {
        this.AllNotifications = notifications ?? [];
        this.UnreadCount = this.AllNotifications.filter(n => n.Unread).length;
        if (!this.userPickedTab) {
          this.ActiveTab = this.UnreadCount > 0 ? 'unread' : 'all';
        }
        this.notificationTypes = GetSortedNotificationTypes();
        this.rebuildVisibleItems();
        this.cdr.markForCheck();
      });
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['IsOpen'] && this.IsOpen && this.initialized) {
      // Opening with unread items defaults to Unread; opening when caught up shows All.
      this.userPickedTab = false;
      this.ActiveTab = this.UnreadCount > 0 ? 'unread' : 'all';
      this.notificationTypes = GetSortedNotificationTypes();
      this.rebuildVisibleItems();
      this.cdr.markForCheck();
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.destroy$.next();
    this.destroy$.complete();
  }

  public SelectTab(tab: NotificationPopoverTab): void {
    this.userPickedTab = true;
    if (this.ActiveTab === tab) {
      return;
    }
    this.ActiveTab = tab;
    this.rebuildVisibleItems();
    this.cdr.markForCheck();
  }

  public OnNotificationClick(vm: NotificationPopoverVM): void {
    const notification = vm.Notification;
    if (vm.Clickable) {
      void this.markSingleRead(notification, true);
      NavigateToNotificationTarget(notification, {
        SharedService: this.sharedService,
        NavigationService: this.navigationService,
        AppManager: this.appManager,
        Provider: this.resolveProvider(),
      });
      this.CloseRequested.emit();
      return;
    }

    if (notification.Unread) {
      void this.markSingleRead(notification, true);
    }
    this.ViewAllRequested.emit();
    this.CloseRequested.emit();
  }

  public OnToggleReadClick(vm: NotificationPopoverVM, event: Event): void {
    event.stopPropagation();
    const button = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    const rowIndex = this.VisibleItems.indexOf(vm);
    const hadFocus = button !== null && document.activeElement === button;
    void this.markSingleRead(vm.Notification, vm.Notification.Unread).then(() => {
      if (button && hadFocus) {
        this.restoreFocusAfterRowRemoval(button, rowIndex);
      }
    });
  }

  /**
   * On the Unread filter, marking a row read removes it from the list and destroys the
   * quick-read button that had focus, which would drop focus to `<body>` and take the
   * keyboard user (and the popover's Escape handler) out of the dialog. Hand focus to the
   * row that took its place, else the new last row, else the pressed filter pill.
   */
  private restoreFocusAfterRowRemoval(removedButton: HTMLElement, rowIndex: number): void {
    if (this.destroyed) {
      return;
    }
    this.cdr.detectChanges();
    if (removedButton.isConnected) {
      return;
    }
    const host = this.hostRef.nativeElement;
    const rows = host.querySelectorAll<HTMLElement>('.notif-row-main');
    const target = rows.length > 0
      ? rows[Math.min(Math.max(rowIndex, 0), rows.length - 1)]
      : host.querySelector<HTMLElement>('.pop-tab[aria-pressed="true"]');
    target?.focus();
  }

  public async OnMarkAllReadClick(): Promise<void> {
    if (this.MarkingAllRead || this.UnreadCount === 0) {
      return;
    }
    this.MarkingAllRead = true;
    this.cdr.markForCheck();
    const unread = this.AllNotifications.filter(n => n.Unread);
    const previousUnread = new Map<MJUserNotificationEntity, boolean>(unread.map(n => [n, n.Unread]));
    try {
      const provider = this.ProviderToUse;
      const transGroup = await provider.CreateTransactionGroup();
      await Promise.all(unread.map(n => MarkNotificationAsRead(n, true, transGroup, provider)));
      const ok = await transGroup.Submit();
      if (!ok) {
        for (const [notification, prev] of previousUnread) {
          notification.Unread = prev;
        }
        this.sharedService.CreateSimpleNotification('Unable to mark all notifications as read', 'error', 5000);
      } else {
        await MJNotificationService.RefreshUserNotifications();
      }
    } finally {
      for (const notification of unread) {
        notification.TransactionGroup = null;
      }
      MJNotificationService.UpdateNotificationObservables();
      this.UnreadCount = this.AllNotifications.filter(n => n.Unread).length;
      this.rebuildVisibleItems();
      this.MarkingAllRead = false;
      this.cdr.markForCheck();
    }
  }

  public OnPreferencesClick(): void {
    this.PreferencesRequested.emit();
  }

  public OnViewAllClick(): void {
    this.ViewAllRequested.emit();
  }

  public OnPopoverKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.CloseRequested.emit();
    }
  }

  /**
   * Builds the accessible name for a notification row's primary action button,
   * preserving the visible title prefix (WCAG 2.5.3) and surfacing unread state.
   */
  public RowMainAriaLabel(vm: NotificationPopoverVM): string {
    const title = vm.Notification.Title?.trim() || 'Notification';
    return vm.Notification.Unread ? `${title}, unread` : title;
  }

  /** Builds the accessible name for a row's quick-read toggle button. */
  public RowQuickReadAriaLabel(vm: NotificationPopoverVM): string {
    const title = vm.Notification.Title?.trim() || 'Notification';
    return (vm.Notification.Unread ? 'Mark as read: ' : 'Mark as unread: ') + title;
  }

  /** Element ID for a row's timestamp text, referenced by `aria-describedby` when rendered. */
  public RowTimeId(index: number): string {
    return `mj-notif-pop-${this.instanceId}-time-${index}`;
  }

  /** Element ID for a row's preview snippet, referenced by `aria-describedby` when present. */
  public RowPreviewId(index: number): string {
    return `mj-notif-pop-${this.instanceId}-preview-${index}`;
  }

  /** Element ID for a row's type/open metadata strip, referenced by `aria-describedby`. */
  public RowMetaId(index: number): string {
    return `mj-notif-pop-${this.instanceId}-meta-${index}`;
  }

  /**
   * Space-separated element IDs describing a notification row's primary action
   * so screen readers announce preview, metadata, and timestamp after the concise label.
   */
  public RowDescribedBy(vm: NotificationPopoverVM, index: number): string {
    const ids: string[] = [];
    if (vm.Preview) {
      ids.push(this.RowPreviewId(index));
    }
    ids.push(this.RowMetaId(index));
    if (vm.RelativeTime || vm.Notification.__mj_CreatedAt) {
      ids.push(this.RowTimeId(index));
    }
    return ids.join(' ');
  }

  private async markSingleRead(notification: MJUserNotificationEntity, bRead: boolean): Promise<void> {
    const saved = await MarkNotificationAsRead(notification, bRead, null, this.resolveProvider());
    if (!saved) {
      this.sharedService.CreateSimpleNotification(
        bRead ? 'Unable to mark notification as read' : 'Unable to mark notification as unread',
        'error',
        5000
      );
    }
    this.UnreadCount = this.AllNotifications.filter(n => n.Unread).length;
    this.rebuildVisibleItems();
    this.cdr.markForCheck();
  }

  private resolveProvider(): IMetadataProvider | undefined {
    try {
      return this.ProviderToUse;
    } catch {
      return undefined;
    }
  }

  private rebuildVisibleItems(): void {
    const filtered = this.ActiveTab === 'unread'
      ? this.AllNotifications.filter(n => n.Unread)
      : this.AllNotifications;

    this.FilteredTotalCount = filtered.length;
    const slice = filtered.slice(0, MAX_POPOVER_ITEMS);

    this.VisibleItems = slice.map(notification => {
      const typeDisplay = GetNotificationTypeDisplay(notification.NotificationTypeID, this.notificationTypes);
      return {
        Notification: notification,
        Preview: this.getCleanPreview(notification),
        RelativeTime: FormatRelativeNotificationTime(notification.__mj_CreatedAt),
        TypeIcon: typeDisplay.Icon,
        TypeColor: typeDisplay.Color,
        TypeName: typeDisplay.Name,
        Clickable: IsNotificationClickable(notification, this.sharedService),
      };
    });
  }

  private getCleanPreview(notification: MJUserNotificationEntity): string {
    const raw = notification.Message ?? '';
    const cached = this.previewCache.get(notification.ID);
    if (cached && cached.rawMessage === raw) {
      return cached.preview;
    }
    const preview = ClassifyNotificationMessage(raw).Preview;
    this.previewCache.set(notification.ID, { rawMessage: raw, preview });
    return preview;
  }
}
