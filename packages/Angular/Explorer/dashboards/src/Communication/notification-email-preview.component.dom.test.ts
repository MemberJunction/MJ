import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { RunView, type IMetadataProvider, type RunViewParams, type RunViewResult } from '@memberjunction/core';
import {
  InboxPreviewNotificationEmailOperation,
  InboxSendTestNotificationEmailOperation,
} from '@memberjunction/core-entities';
import { NotificationEmailPreviewComponent } from './notification-email-preview.component';

function createMockProvider(): IMetadataProvider {
  return {
    CurrentUser: { ID: 'admin-1', Name: 'Admin', Email: 'admin@example.com' },
  } as unknown as IMetadataProvider;
}

function createRunViewSuccess<T>(results: T[]): RunViewResult<T> {
  return {
    Success: true,
    Results: results,
    RowCount: results.length,
    TotalRowCount: results.length,
    ExecutionTime: 0,
    ErrorMessage: '',
  };
}

async function flushAsync(): Promise<void> {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await Promise.resolve();
}

describe('NotificationEmailPreviewComponent', () => {
  let previewSpy: ReturnType<typeof vi.spyOn>;
  let sendTestSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();

    vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params: RunViewParams) => {
      if (params.EntityName === 'MJ: User Notification Types') {
        return createRunViewSuccess([
          { ID: 'type-1', Name: 'Agent Request', WrapInBrandKit: true, BrandKitID: null },
        ]);
      }
      if (params.EntityName === 'MJ: Brand Kits') {
        return createRunViewSuccess([{ ID: 'bk-1', Name: 'Acme Corporate' }]);
      }
      return createRunViewSuccess([
        { ID: 'acct-1', DisplayLabel: 'Ops Agent', AddressOrHandle: 'ops-agent@acme.com' },
      ]);
    });

    previewSpy = vi
      .spyOn(InboxPreviewNotificationEmailOperation.prototype, 'Execute')
      .mockResolvedValue({
        Success: true,
        Output: {
          Subject: 'Action required: Review quarterly approval',
          HtmlBody: '<html><head></head><body><h1>Preview</h1></body></html>',
          TextBody: 'Preview plain text',
          ResolvedBrandKitName: 'Acme Corporate',
          ResolvedBrandKitID: 'bk-1',
          BrandKitResolutionSource: 'org',
          Warnings: ['SVG logo may not render in Gmail or Outlook'],
          ResolvedAppBaseUrl: 'https://app.acme.com',
          TeamsReachableUserCount: 12,
          TotalActiveUserCount: 15,
        },
      });

    sendTestSpy = vi
      .spyOn(InboxSendTestNotificationEmailOperation.prototype, 'Execute')
      .mockResolvedValue({
        Success: true,
        Output: {
          Success: true,
          InAppNotificationID: 'notif-test-1',
          EmailSent: true,
          MessagingSent: false,
          Errors: [],
        },
      });
  });

  it('loads diagnostics, SVG warnings, Teams reachability, and renders sandboxed iframe preview', async () => {
    const fixture = TestBed.createComponent(NotificationEmailPreviewComponent);
    fixture.componentInstance.Provider = createMockProvider();
    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    expect(previewSpy).toHaveBeenCalledTimes(1);
    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('[data-testid="nep-brandkit-badge"]')?.textContent).toContain('Acme Corporate');
    expect(host.querySelector('[data-testid="nep-teams-reachability"]')?.textContent).toContain('12 / 15');
    expect(host.querySelector('[data-testid="nep-warnings"]')?.textContent).toContain('SVG logo');

    const iframe = host.querySelector('[data-testid="nep-html-iframe"]') as HTMLIFrameElement;
    expect(iframe).not.toBeNull();
    expect(iframe.getAttribute('sandbox')).toBe('');

    // Switch to plain text mode
    const textBtn = host.querySelector('[data-testid="nep-mode-text"]') as HTMLButtonElement;
    textBtn.click();
    fixture.detectChanges();
    expect(host.querySelector('[data-testid="nep-text-body"]')?.textContent).toContain('Preview plain text');
  });

  it('sends a test notification via Inbox.SendTestNotificationEmail and renders status', async () => {
    const fixture = TestBed.createComponent(NotificationEmailPreviewComponent);
    fixture.componentInstance.Provider = createMockProvider();
    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    const sendBtn = host.querySelector('[data-testid="nep-send-test-btn"]') as HTMLButtonElement;
    sendBtn.click();
    await flushAsync();
    fixture.detectChanges();

    expect(sendTestSpy).toHaveBeenCalledTimes(1);
    const result = host.querySelector('[data-testid="nep-send-result"]');
    expect(result?.textContent).toContain('Test notification sent');
    expect(result?.textContent).toContain('notif-test-1');
  });
});
