import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import { MJUserNotificationEntity, UserInfoEngine } from '@memberjunction/core-entities';
import { ApplicationManager } from '@memberjunction/ng-base-application';
import { MJNotificationService, OSNotificationService } from '@memberjunction/ng-notifications';
import type { OSNotificationPermission } from '@memberjunction/interactive-component-types';
import { NavigationService, SharedService } from '@memberjunction/ng-shared';
import { ExpectNoAxeViolations } from '@memberjunction/ng-test-utils';
import { NotificationPopoverComponent } from './notification-popover.component';

function createNotification(
  id: string,
  title: string,
  message: string,
  unread: boolean,
  resourceConfig: Record<string, string> | null = null,
  createdAt: Date | null = null
): MJUserNotificationEntity {
  const info = new EntityInfo({
    Name: 'MJ: User Notifications',
    Status: 'Active',
    Fields: [
      { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Status: 'Active' },
      { Name: 'Title', Type: 'nvarchar', IsPrimaryKey: false, Status: 'Active' },
      { Name: 'Message', Type: 'nvarchar', IsPrimaryKey: false, Status: 'Active' },
      { Name: 'Unread', Type: 'bit', IsPrimaryKey: false, Status: 'Active', AllowUpdateAPI: true },
      { Name: 'NotificationTypeID', Type: 'uniqueidentifier', IsPrimaryKey: false, Status: 'Active' },
      { Name: 'ResourceTypeID', Type: 'uniqueidentifier', IsPrimaryKey: false, Status: 'Active' },
      { Name: 'ResourceRecordID', Type: 'nvarchar', IsPrimaryKey: false, Status: 'Active' },
      { Name: 'ResourceConfiguration', Type: 'nvarchar', IsPrimaryKey: false, Status: 'Active' },
      { Name: '__mj_CreatedAt', Type: 'datetimeoffset', IsPrimaryKey: false, Status: 'Active' },
    ],
  });
  const entity = new MJUserNotificationEntity(info);
  entity.ID = id;
  entity.Title = title;
  entity.Message = message;
  entity.Unread = unread;
  entity.ResourceTypeID = null;
  entity.ResourceRecordID = null;
  entity.ResourceConfiguration = resourceConfig ? JSON.stringify(resourceConfig) : null;
  if (createdAt) {
    vi.spyOn(entity, '__mj_CreatedAt', 'get').mockReturnValue(createdAt);
  }
  vi.spyOn(entity, 'Save').mockResolvedValue(true);
  return entity;
}

function setupPopover(initialNotifications: MJUserNotificationEntity[]) {
  const notifications$ = new BehaviorSubject<MJUserNotificationEntity[]>(initialNotifications);
  vi.spyOn(MJNotificationService, 'Notifications$', 'get').mockReturnValue(notifications$);
  vi.spyOn(UserInfoEngine.Instance, 'NotificationTypes', 'get').mockReturnValue([]);

  const openNavItemByName = vi.fn();
  TestBed.configureTestingModule({
    imports: [NotificationPopoverComponent],
    providers: [
      { provide: SharedService, useValue: { ResourceTypeByID: vi.fn(), CreateSimpleNotification: vi.fn() } },
      { provide: NavigationService, useValue: { OpenNavItemByName: openNavItemByName } },
      {
        provide: ApplicationManager,
        useValue: {
          GetAppByName: (name: string) => (name === 'Chat' ? { ID: 'chat-app' } : null),
        },
      },
    ],
  });

  const fixture: ComponentFixture<NotificationPopoverComponent> = TestBed.createComponent(NotificationPopoverComponent);
  fixture.componentRef.setInput('IsOpen', true);
  fixture.detectChanges();
  return { fixture, notifications$, openNavItemByName };
}

describe('NotificationPopoverComponent (DOM)', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  it('strips HTML/Markdown cleanly in previews and defaults to the Unread tab when unread notifications exist', () => {
    const htmlNotif = createNotification(
      'n-1',
      'Morning Digest',
      '<!DOCTYPE html><html><body><h2>Summary</h2> <p>4 deals moved forward.</p></body></html>',
      true,
      { type: 'conversation', conversationId: 'conv-1' }
    );
    const readNotif = createNotification('n-2', 'Older Note', 'Already read message.', false);

    const { fixture } = setupPopover([htmlNotif, readNotif]);

    const rows = fixture.nativeElement.querySelectorAll('.notif-row');
    expect(rows.length).toBe(1);
    const preview = rows[0].querySelector('.notif-row-preview')?.textContent ?? '';
    expect(preview).toContain('Summary 4 deals moved forward.');
    expect(preview).not.toContain('<!DOCTYPE');
    expect(preview).not.toContain('<h2>');

    // Switching to "All" reveals read items too
    const allTab = fixture.nativeElement.querySelectorAll('.pop-tab')[1] as HTMLButtonElement;
    allTab.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('.notif-row').length).toBe(2);
  });

  it('marks read, navigates, and emits CloseRequested when clicking a clickable notification primary button', () => {
    const convNotif = createNotification(
      'n-1',
      'Sage finished',
      '**Forecast ready** for Q4.',
      true,
      { type: 'conversation', conversationId: 'conv-42' }
    );
    const { fixture, openNavItemByName } = setupPopover([convNotif]);
    const closeSpy = vi.fn();
    fixture.componentInstance.CloseRequested.subscribe(closeSpy);

    const mainBtn = fixture.nativeElement.querySelector('.notif-row-main') as HTMLButtonElement;
    mainBtn.click();
    fixture.detectChanges();

    expect(convNotif.Unread).toBe(false);
    expect(openNavItemByName).toHaveBeenCalledWith(
      'Conversations',
      { conversationId: 'conv-42' },
      'chat-app',
      { queryParams: { conversationId: 'conv-42' } }
    );
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it('marks read, emits ViewAllRequested, and closes when clicking a non-clickable notification primary button', () => {
    const plainNotif = createNotification('n-1', 'System Notice', 'Scheduled maintenance tonight.', true);
    const { fixture, openNavItemByName } = setupPopover([plainNotif]);
    const closeSpy = vi.fn();
    const viewAllSpy = vi.fn();
    fixture.componentInstance.CloseRequested.subscribe(closeSpy);
    fixture.componentInstance.ViewAllRequested.subscribe(viewAllSpy);

    const mainBtn = fixture.nativeElement.querySelector('.notif-row-main') as HTMLButtonElement;
    mainBtn.click();
    fixture.detectChanges();

    expect(plainNotif.Unread).toBe(false);
    expect(openNavItemByName).not.toHaveBeenCalled();
    expect(viewAllSpy).toHaveBeenCalledTimes(1);
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it('toggles read/unread in-place without closing the popover when clicking the quick-read button', () => {
    const notif = createNotification('n-1', 'Alert', 'Check status', true);
    const { fixture } = setupPopover([notif]);
    const closeSpy = vi.fn();
    fixture.componentInstance.CloseRequested.subscribe(closeSpy);

    // Switch to All so the row stays rendered when marked read and we can verify label/state update
    const allBtn = fixture.nativeElement.querySelectorAll('.pop-tab')[1] as HTMLButtonElement;
    allBtn.click();
    fixture.detectChanges();

    const row = fixture.nativeElement.querySelector('.notif-row') as HTMLElement;
    expect(row.classList.contains('unread')).toBe(true);

    const quickBtn = fixture.nativeElement.querySelector('.notif-row-quick-read') as HTMLButtonElement;
    expect(quickBtn.getAttribute('aria-label')).toBe('Mark as read: Alert');
    quickBtn.click();
    fixture.detectChanges();

    expect(notif.Unread).toBe(false);
    expect(row.classList.contains('unread')).toBe(false);
    expect(quickBtn.getAttribute('aria-label')).toBe('Mark as unread: Alert');
    expect(closeSpy).not.toHaveBeenCalled();
  });

  it('emits PreferencesRequested and ViewAllRequested from header gear and footer link', () => {
    const { fixture } = setupPopover([]);
    const prefSpy = vi.fn();
    const viewAllSpy = vi.fn();
    fixture.componentInstance.PreferencesRequested.subscribe(prefSpy);
    fixture.componentInstance.ViewAllRequested.subscribe(viewAllSpy);

    (fixture.nativeElement.querySelector('.pop-icon-btn') as HTMLButtonElement).click();
    (fixture.nativeElement.querySelector('.pop-footer-link') as HTMLButtonElement).click();

    expect(prefSpy).toHaveBeenCalledTimes(1);
    expect(viewAllSpy).toHaveBeenCalledTimes(1);
  });

  it('uses role="group" + aria-pressed toggle buttons (never tablist/tab) for the Unread / All filter pills', () => {
    const unreadNotif = createNotification('n-1', 'Unread Alert', 'Fresh item.', true);
    const readNotif = createNotification('n-2', 'Read Note', 'Older item.', false);
    const { fixture } = setupPopover([unreadNotif, readNotif]);

    const popover = fixture.nativeElement.querySelector('.notif-popover') as HTMLElement;
    expect(popover.querySelectorAll('[role="tablist"], [role="tab"], [role="tabpanel"], [aria-selected]').length).toBe(0);

    const group = popover.querySelector('.pop-tabs') as HTMLElement;
    expect(group.getAttribute('role')).toBe('group');
    expect(group.getAttribute('aria-label')).toBe('Filter notifications');

    const [unreadBtn, allBtn] = Array.from(group.querySelectorAll('button.pop-tab')) as HTMLButtonElement[];
    expect(unreadBtn.type).toBe('button');
    expect(allBtn.type).toBe('button');
    expect(unreadBtn.getAttribute('aria-pressed')).toBe('true');
    expect(allBtn.getAttribute('aria-pressed')).toBe('false');
    expect(unreadBtn.classList.contains('active')).toBe(true);
    expect(allBtn.classList.contains('active')).toBe(false);
    expect(popover.querySelector('.pop-footer-meta')?.textContent?.trim()).toBe('Showing 1 of 1');

    allBtn.click();
    fixture.detectChanges();

    expect(unreadBtn.getAttribute('aria-pressed')).toBe('false');
    expect(allBtn.getAttribute('aria-pressed')).toBe('true');
    expect(unreadBtn.classList.contains('active')).toBe(false);
    expect(allBtn.classList.contains('active')).toBe(true);
    expect(popover.querySelector('.pop-footer-meta')?.textContent?.trim()).toBe('Showing 2 of 2');
  });

  it('defaults to the All filter toggle pressed when there are no unread notifications', () => {
    const readNotif = createNotification('n-1', 'Read Note', 'Already handled.', false);
    const { fixture } = setupPopover([readNotif]);

    const [unreadBtn, allBtn] = Array.from(
      fixture.nativeElement.querySelectorAll('.pop-tabs button.pop-tab')
    ) as HTMLButtonElement[];
    expect(unreadBtn.getAttribute('aria-pressed')).toBe('false');
    expect(allBtn.getAttribute('aria-pressed')).toBe('true');
    expect(allBtn.classList.contains('active')).toBe(true);
    expect(fixture.nativeElement.querySelectorAll('.notif-row').length).toBe(1);
  });

  it('renders zero nested interactive controls and keeps .notif-row as a non-interactive container', () => {
    const convNotif = createNotification(
      'n-1',
      'Sage finished',
      'Forecast ready.',
      true,
      { type: 'conversation', conversationId: 'conv-42' },
      new Date()
    );
    const readNotif = createNotification('n-2', 'Older Note', 'Already read.', false, null, new Date());
    const { fixture, openNavItemByName } = setupPopover([convNotif, readNotif]);

    const allBtn = fixture.nativeElement.querySelectorAll('.pop-tab')[1] as HTMLButtonElement;
    allBtn.click();
    fixture.detectChanges();

    const popover = fixture.nativeElement.querySelector('.notif-popover') as HTMLElement;
    const interactiveControls = Array.from(
      popover.querySelectorAll('button, a[href], input, select, textarea, [tabindex], [role="button"], [role="link"], [role="tab"]')
    ) as HTMLElement[];

    for (const control of interactiveControls) {
      const ancestorInteractive = control.parentElement?.closest(
        'button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"]), [role="button"], [role="link"], [role="tab"]'
      );
      expect(ancestorInteractive).toBeNull();
    }

    const closeSpy = vi.fn();
    fixture.componentInstance.CloseRequested.subscribe(closeSpy);
    const rows = Array.from(popover.querySelectorAll('.notif-row')) as HTMLElement[];
    expect(rows).toHaveLength(2);

    for (const row of rows) {
      expect(row.getAttribute('role')).toBeNull();
      expect(row.getAttribute('tabindex')).toBeNull();
      const childButtons = Array.from(row.children).filter(el => el.tagName === 'BUTTON') as HTMLButtonElement[];
      expect(childButtons).toHaveLength(2);
      expect(childButtons[0].classList.contains('notif-row-main')).toBe(true);
      expect(childButtons[1].classList.contains('notif-row-quick-read')).toBe(true);
      expect(childButtons[0].contains(childButtons[1])).toBe(false);
    }

    // Clicking the non-interactive row container directly must not trigger navigation or close
    rows[0].click();
    fixture.detectChanges();
    expect(openNavItemByName).not.toHaveBeenCalled();
    expect(closeSpy).not.toHaveBeenCalled();
  });

  it('exposes independent focusability, accessible names, and valid aria-describedby refs for both row actions', () => {
    const unreadClickable = createNotification(
      'n-1',
      'Morning Digest',
      'Four deals moved forward.',
      true,
      { type: 'conversation', conversationId: 'conv-1' },
      new Date()
    );
    const readPlain = createNotification('n-2', 'Older Note', '', false, null, new Date());
    const { fixture } = setupPopover([unreadClickable, readPlain]);

    // Switch to All so both unread + clickable and read + plain rows are present
    const allBtn = fixture.nativeElement.querySelectorAll('.pop-tab')[1] as HTMLButtonElement;
    allBtn.click();
    fixture.detectChanges();

    const rows = Array.from(fixture.nativeElement.querySelectorAll('.notif-row')) as HTMLElement[];
    expect(rows).toHaveLength(2);

    const [unreadMain, unreadQuick] = Array.from(rows[0].querySelectorAll('button')) as HTMLButtonElement[];
    expect(unreadMain.type).toBe('button');
    expect(unreadQuick.type).toBe('button');
    expect(unreadMain.tabIndex).toBeGreaterThanOrEqual(0);
    expect(unreadQuick.tabIndex).toBeGreaterThanOrEqual(0);
    expect(unreadMain.getAttribute('aria-label')).toBe('Morning Digest, unread');
    expect(unreadQuick.getAttribute('aria-label')).toBe('Mark as read: Morning Digest');

    // Every ID in aria-describedby must exist inside the row
    const describedIds = (unreadMain.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
    expect(describedIds.length).toBeGreaterThanOrEqual(2);
    for (const id of describedIds) {
      expect(rows[0].querySelector(`#${id}`)).not.toBeNull();
    }

    // Both sibling buttons accept focus independently
    unreadMain.focus();
    expect(document.activeElement).toBe(unreadMain);
    unreadQuick.focus();
    expect(document.activeElement).toBe(unreadQuick);

    const [readMain, readQuick] = Array.from(rows[1].querySelectorAll('button')) as HTMLButtonElement[];
    expect(readMain.getAttribute('aria-label')).toBe('Older Note');
    expect(readQuick.getAttribute('aria-label')).toBe('Mark as unread: Older Note');
    const readDescribedIds = (readMain.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
    expect(readDescribedIds.every(id => rows[1].querySelector(`#${id}`) !== null)).toBe(true);
  });

  it('has no axe-core accessibility violations across populated (Unread / All) and empty views', async () => {
    const unreadNotif = createNotification(
      'n-1',
      'Morning Digest',
      '<p>4 deals moved forward.</p>',
      true,
      { type: 'conversation', conversationId: 'conv-1' },
      new Date()
    );
    const readNotif = createNotification('n-2', 'Older Note', 'Already read.', false, null, new Date());

    const { fixture } = setupPopover([unreadNotif, readNotif]);
    await ExpectNoAxeViolations(fixture);

    const allBtn = fixture.nativeElement.querySelectorAll('.pop-tab')[1] as HTMLButtonElement;
    allBtn.click();
    fixture.detectChanges();
    await ExpectNoAxeViolations(fixture);

    // Empty state check
    TestBed.resetTestingModule();
    const emptySetup = setupPopover([]);
    await ExpectNoAxeViolations(emptySetup.fixture);
  });

  describe('focus after quick-read removes a row from the Unread filter', () => {
    /** Lets the mocked Save resolve and the component re-render before asserting on focus. */
    async function settle(fixture: ComponentFixture<NotificationPopoverComponent>): Promise<void> {
      await fixture.whenStable();
      fixture.detectChanges();
    }

    function quickReadButtons(fixture: ComponentFixture<NotificationPopoverComponent>): HTMLButtonElement[] {
      return Array.from(fixture.nativeElement.querySelectorAll('.notif-row-quick-read')) as HTMLButtonElement[];
    }

    function mainButtons(fixture: ComponentFixture<NotificationPopoverComponent>): HTMLButtonElement[] {
      return Array.from(fixture.nativeElement.querySelectorAll('.notif-row-main')) as HTMLButtonElement[];
    }

    it('moves focus to the row that takes the removed row\'s place', async () => {
      const first = createNotification('n-1', 'First', 'One', true);
      const second = createNotification('n-2', 'Second', 'Two', true);
      const { fixture } = setupPopover([first, second]);

      const quick = quickReadButtons(fixture)[0];
      quick.focus();
      quick.click();
      await settle(fixture);

      const remaining = mainButtons(fixture);
      expect(remaining).toHaveLength(1);
      expect(remaining[0].getAttribute('aria-label')).toBe('Second, unread');
      expect(document.activeElement).toBe(remaining[0]);
    });

    it('moves focus to the new last row when the last row is removed', async () => {
      const first = createNotification('n-1', 'First', 'One', true);
      const second = createNotification('n-2', 'Second', 'Two', true);
      const { fixture } = setupPopover([first, second]);

      const quick = quickReadButtons(fixture)[1];
      quick.focus();
      quick.click();
      await settle(fixture);

      const remaining = mainButtons(fixture);
      expect(remaining).toHaveLength(1);
      expect(remaining[0].getAttribute('aria-label')).toBe('First, unread');
      expect(document.activeElement).toBe(remaining[0]);
    });

    it('moves focus to the pressed filter pill when the list empties', async () => {
      const only = createNotification('n-1', 'Only', 'One', true);
      const { fixture } = setupPopover([only]);

      const quick = quickReadButtons(fixture)[0];
      quick.focus();
      quick.click();
      await settle(fixture);

      expect(mainButtons(fixture)).toHaveLength(0);
      const pressedPill = fixture.nativeElement.querySelector('.pop-tab[aria-pressed="true"]') as HTMLButtonElement;
      expect(pressedPill).not.toBeNull();
      expect(document.activeElement).toBe(pressedPill);
    });

    it('leaves focus on the quick-read button when the row stays (All filter)', async () => {
      const notif = createNotification('n-1', 'Alert', 'Check status', true);
      const other = createNotification('n-2', 'Other', 'Still here', true);
      const { fixture } = setupPopover([notif, other]);
      (fixture.nativeElement.querySelectorAll('.pop-tab')[1] as HTMLButtonElement).click();
      fixture.detectChanges();

      const quick = quickReadButtons(fixture)[0];
      quick.focus();
      quick.click();
      await settle(fixture);

      expect(quick.isConnected).toBe(true);
      expect(document.activeElement).toBe(quick);
    });

    it('does not pull focus into the list when the quick-read button was not focused', async () => {
      const first = createNotification('n-1', 'First', 'One', true);
      const second = createNotification('n-2', 'Second', 'Two', true);
      const { fixture } = setupPopover([first, second]);
      const footerLink = fixture.nativeElement.querySelector('.pop-footer-link') as HTMLButtonElement;
      footerLink.focus();

      quickReadButtons(fixture)[0].click();
      await settle(fixture);

      expect(mainButtons(fixture)).toHaveLength(1);
      expect(document.activeElement).toBe(footerLink);
    });
  });

  it('renders the OS notification permission banner inside the Bell popover when permission is default and passes axe', async () => {
    const notifications$ = new BehaviorSubject<MJUserNotificationEntity[]>([]);
    vi.spyOn(MJNotificationService, 'Notifications$', 'get').mockReturnValue(notifications$);
    vi.spyOn(UserInfoEngine.Instance, 'NotificationTypes', 'get').mockReturnValue([]);

    const permission$ = new BehaviorSubject<OSNotificationPermission>('default');
    const dismissed$ = new BehaviorSubject<boolean>(false);
    const enabled$ = new BehaviorSubject<boolean>(true);
    const requestPermission = vi.fn(async () => {
      permission$.next('granted');
      return 'granted' as OSNotificationPermission;
    });

    TestBed.configureTestingModule({
      imports: [NotificationPopoverComponent],
      providers: [
        { provide: SharedService, useValue: { ResourceTypeByID: vi.fn(), CreateSimpleNotification: vi.fn() } },
        { provide: NavigationService, useValue: { OpenNavItemByName: vi.fn() } },
        { provide: ApplicationManager, useValue: { GetAppByName: () => null } },
        {
          provide: OSNotificationService,
          useValue: {
            HostKind: 'browser',
            PermissionState$: permission$,
            BannerDismissed$: dismissed$,
            EnabledPreference$: enabled$,
            RefreshPermissionState: vi.fn(async () => permission$.value),
            RequestPermission: requestPermission,
            DismissBanner: vi.fn(() => dismissed$.next(true)),
            SetEnabledPreference: vi.fn((val: boolean) => enabled$.next(val)),
            Dispatch: vi.fn().mockResolvedValue({ Delivered: true }),
          },
        },
      ],
    });

    const fixture = TestBed.createComponent(NotificationPopoverComponent);
    fixture.componentRef.setInput('IsOpen', true);
    fixture.detectChanges();

    expect(requestPermission).not.toHaveBeenCalled();
    const banner = fixture.nativeElement.querySelector('.os-notif-banner') as HTMLElement | null;
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain('Enable desktop notifications');
    await ExpectNoAxeViolations(fixture);

    // Clicking Enable triggers RequestPermission and hides the banner once granted
    const enableBtn = banner!.querySelector('.os-notif-btn--primary') as HTMLButtonElement;
    enableBtn.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(fixture.nativeElement.querySelector('.os-notif-banner')).toBeNull();
  });
});
