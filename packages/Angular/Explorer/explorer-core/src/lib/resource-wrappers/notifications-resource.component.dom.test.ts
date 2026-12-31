import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ChangeDetectorRef } from '@angular/core';
import { EMPTY } from 'rxjs';
import { TestBed } from '@angular/core/testing';
import { INBOX_APPLICATION_ID } from '@memberjunction/notifications-core';
import { NavigationService } from '@memberjunction/ng-shared';
import { NotificationsResource } from './notifications-resource.component';

describe('NotificationsResource — Unified Inbox redirect shim', () => {
  const adoptSessionApplication = vi.fn().mockReturnValue(true);
  const switchToApp = vi.fn().mockResolvedValue(true);

  beforeEach(() => {
    vi.clearAllMocks();
    switchToApp.mockResolvedValue(true);
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn(), detectChanges: vi.fn() } },
        {
          provide: NavigationService,
          useValue: {
            QueryParamChanged$: EMPTY,
            AppManager: {
              AdoptSessionApplication: adoptSessionApplication,
              GetAppByPath: vi.fn().mockReturnValue(null),
              GetAppByName: vi.fn().mockReturnValue(null),
            },
            SwitchToApp: switchToApp,
          },
        },
      ],
    });
  });

  it('auto-adopts Inbox app and redirects to /app/inbox?view=notifications on init', async () => {
    const resource = TestBed.runInInjectionContext(() => new NotificationsResource());
    vi.spyOn(resource, 'GetQueryParams').mockReturnValue({});
    const completeSpy = vi.spyOn(resource, 'NotifyLoadComplete').mockImplementation(() => {});

    resource.ngOnInit();
    await Promise.resolve();

    expect(adoptSessionApplication).toHaveBeenCalledWith(INBOX_APPLICATION_ID);
    expect(switchToApp).toHaveBeenCalledWith(INBOX_APPLICATION_ID, 'Inbox', { view: 'notifications' });
    expect(completeSpy).toHaveBeenCalledTimes(1);
    expect(resource.RedirectFailed).toBe(false);
  });

  it('preserves ?notification=<id> query param during legacy redirect', async () => {
    const resource = TestBed.runInInjectionContext(() => new NotificationsResource());
    vi.spyOn(resource, 'GetQueryParams').mockReturnValue({
      notification: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    });
    vi.spyOn(resource, 'NotifyLoadComplete').mockImplementation(() => {});

    resource.ngOnInit();
    await Promise.resolve();

    expect(switchToApp).toHaveBeenCalledWith(INBOX_APPLICATION_ID, 'Inbox', {
      view: 'notifications',
      notification: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    });
  });

  it('sets RedirectFailed fallback state when SwitchToApp returns false', async () => {
    switchToApp.mockResolvedValueOnce(false);
    const resource = TestBed.runInInjectionContext(() => new NotificationsResource());
    vi.spyOn(resource, 'GetQueryParams').mockReturnValue({});
    vi.spyOn(resource, 'NotifyLoadComplete').mockImplementation(() => {});

    resource.ngOnInit();
    await Promise.resolve();

    expect(resource.RedirectFailed).toBe(true);
  });
});
