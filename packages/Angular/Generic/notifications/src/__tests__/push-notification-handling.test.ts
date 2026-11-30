// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MJNotificationService } from '../lib/notifications.service';

type OpenService = Record<string, unknown>;

function createService(): MJNotificationService {
  const service = Object.create(MJNotificationService.prototype) as MJNotificationService;
  const open = service as unknown as OpenService;
  open['liveRichToasts'] = new Map();
  open['pendingRichToasts'] = new Map();
  service.CompletionImageUrlResolver = null;
  return service;
}

const richToasts = () => Array.from(document.querySelectorAll('#mj-toast-container .mj-toast--rich'));
const frame = () => vi.advanceTimersToNextFrame();

describe('MJNotificationService.HandlePushStatusMessage', () => {
  let refreshSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'requestAnimationFrame', 'cancelAnimationFrame'],
    });
    document.body.innerHTML = '';
    document.head.innerHTML = '';
    refreshSpy = vi.spyOn(MJNotificationService, 'RefreshUserNotifications').mockResolvedValue(undefined);
  });

  afterEach(() => {
    refreshSpy.mockRestore();
    vi.useRealTimers();
  });

  it('renders an immediate clickable rich toast and refreshes notifications for a UserRoutine push', () => {
    const service = createService();
    const onClick = vi.fn();
    service.OnPushNotificationClick = onClick;

    service.HandlePushStatusMessage(
      JSON.stringify({
        type: 'notification',
        action: 'create',
        notificationId: '11111111-1111-4111-8111-111111111111',
        title: 'Morning Executive Brief finished',
        message: '3 key highlights ready for review',
        conversationId: '22222222-2222-4222-8222-222222222222',
        routineId: '33333333-3333-4333-8333-333333333333',
        resourceConfiguration: {
          type: 'UserRoutine',
          routineId: '33333333-3333-4333-8333-333333333333',
          conversationId: '22222222-2222-4222-8222-222222222222',
        },
      })
    );

    expect(refreshSpy).toHaveBeenCalledTimes(1);
    // Background routines show immediately without the 1500ms interactive-chat deferral
    expect(richToasts()).toHaveLength(1);
    frame();
    expect(richToasts()[0].textContent).toContain('Morning Executive Brief finished');
    expect(richToasts()[0].textContent).toContain('3 key highlights ready for review');
    expect(richToasts()[0].querySelector('i.fa-solid.fa-clock')).not.toBeNull();

    (richToasts()[0] as HTMLElement).click();
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onClick.mock.calls[0][0]).toMatchObject({
      notificationId: '11111111-1111-4111-8111-111111111111',
      routineId: '33333333-3333-4333-8333-333333333333',
    });
  });

  it('deduplicates repeated pushes carrying the same notificationId (case-insensitive UUID)', () => {
    const service = createService();
    const payload = {
      type: 'notification',
      action: 'create',
      notificationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      title: 'Share Notification',
      message: 'Claire shared Q3 Plan with you',
    };

    service.HandlePushStatusMessage(JSON.stringify(payload));
    service.HandlePushStatusMessage(
      JSON.stringify({ ...payload, notificationId: payload.notificationId.toUpperCase() })
    );

    frame();
    expect(richToasts()).toHaveLength(1);
    expect(richToasts()[0].textContent).toContain('Share Notification');
  });

  it('defers interactive conversation completions so client-side message-input can supersede them', () => {
    const service = createService();
    service.HandlePushStatusMessage(
      JSON.stringify({
        type: 'notification',
        action: 'create',
        notificationId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        title: 'Sage completed your request',
        message: 'Created a new artifact',
        conversationId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        resourceConfiguration: {
          type: 'conversation',
          conversationId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        },
      })
    );

    expect(refreshSpy).toHaveBeenCalledTimes(1);
    expect(richToasts()).toHaveLength(0);
    vi.advanceTimersByTime(1500);
    frame();
    expect(richToasts()).toHaveLength(1);
    expect(richToasts()[0].textContent).toContain('Sage completed your request');
  });

  it('still refreshes notifications when ShouldSuppressToast returns true', () => {
    const service = createService();
    service.ShouldSuppressToast = () => true;

    service.HandlePushStatusMessage(
      JSON.stringify({
        type: 'notification',
        action: 'create',
        notificationId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        title: 'Suppressed alert',
        message: 'Active conversation',
        conversationId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      })
    );

    expect(refreshSpy).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2000);
    expect(richToasts()).toHaveLength(0);
  });

  it('ignores malformed non-JSON messages without throwing', () => {
    const service = createService();
    expect(() => service.HandlePushStatusMessage('not-json{')).not.toThrow();
    expect(refreshSpy).not.toHaveBeenCalled();
  });
});
