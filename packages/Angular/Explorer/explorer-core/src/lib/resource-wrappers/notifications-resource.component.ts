import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { ResourceData } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { INBOX_APPLICATION_ID } from '@memberjunction/notifications-core';

/**
 * Compatibility redirect shim for legacy `NotificationsResource` bookmarks and tabs.
 * Auto-adopts the Unified Inbox application for the current session (Decision A1) and
 * navigates directly to Unified Inbox `?view=notifications` (Decision A5).
 * If navigation cannot complete (e.g. Inbox is disabled by org policy), renders a clear
 * fallback message with a retry button rather than hanging indefinitely.
 */
@RegisterClass(BaseResourceComponent, 'NotificationsResource')
@Component({
  standalone: false,
  selector: 'mj-notifications-resource',
  template: `
    <div style="display:flex;flex-direction:column;align-items:center;justify-content:center;gap:var(--mj-space-3);padding:var(--mj-space-6);color:var(--mj-text-secondary);">
      @if (RedirectFailed) {
        <span data-testid="notifications-redirect-fallback">
          Notifications have moved to Unified Inbox, which could not be opened automatically.
        </span>
        <button
          type="button"
          data-testid="notifications-redirect-retry"
          style="padding:var(--mj-space-2) var(--mj-space-4);border-radius:var(--mj-radius-sm);border:1px solid var(--mj-border-default);background:var(--mj-brand-primary);color:var(--mj-brand-on-primary);cursor:pointer;"
          (click)="RetryRedirect()">
          Open Unified Inbox
        </button>
      } @else {
        <span>Redirecting to Unified Inbox Notifications...</span>
      }
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NotificationsResource extends BaseResourceComponent implements OnInit {
  private readonly cdr = inject(ChangeDetectorRef);
  public RedirectFailed = false;

  public override ngOnInit(): void {
    super.ngOnInit();
    void this.redirectToUnifiedInbox();
    this.NotifyLoadComplete();
  }

  public override async GetResourceDisplayName(_data: ResourceData): Promise<string> {
    return 'Notifications';
  }

  public override async GetResourceIconClass(_data: ResourceData): Promise<string> {
    return 'fa-solid fa-bell';
  }

  public RetryRedirect(): void {
    this.RedirectFailed = false;
    this.cdr.markForCheck();
    void this.redirectToUnifiedInbox();
  }

  private async redirectToUnifiedInbox(): Promise<void> {
    const appManager = this.navigationService?.AppManager;
    const inboxAppId =
      appManager?.GetAppByPath?.('inbox')?.ID ??
      appManager?.GetAppByName?.('Inbox')?.ID ??
      INBOX_APPLICATION_ID;

    appManager?.AdoptSessionApplication?.(inboxAppId);

    const params = this.GetQueryParams();
    const notificationId = params['notification']?.trim();
    const queryParams: Record<string, string> = notificationId
      ? { view: 'notifications', notification: notificationId }
      : { view: 'notifications' };

    if (!this.navigationService?.SwitchToApp) {
      this.RedirectFailed = true;
      this.cdr.markForCheck();
      return;
    }

    try {
      const switched = await this.navigationService.SwitchToApp(inboxAppId, 'Inbox', queryParams);
      if (switched === false) {
        this.RedirectFailed = true;
        this.cdr.markForCheck();
      }
    } catch {
      this.RedirectFailed = true;
      this.cdr.markForCheck();
    }
  }
}
