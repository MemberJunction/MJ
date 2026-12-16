import '@angular/compiler';
import { ApplicationRef, Component, type ComponentRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MEET_APPLICATION_ID, MeetActiveSessionService } from '@memberjunction/ng-base-application';
import { BaseResourceComponent, NavigationService } from '@memberjunction/ng-shared';
import { ResourceData } from '@memberjunction/core-entities';
import { renderComponentFixture, query } from '@memberjunction/ng-test-utils';
import { MeetFloatingPipComponent } from './components/meet-floating-pip/meet-floating-pip.component';
import { ComponentCacheManager } from './components/tabs/component-cache-manager';

@Component({ template: '', standalone: true })
class StubResourceComponent extends BaseResourceComponent {
  public override ngOnInit(): void {}
  public override ngOnDestroy(): void {}
  public async GetResourceDisplayName(): Promise<string> {
    return 'Stub Resource';
  }
  public async GetResourceIconClass(): Promise<string> {
    return 'fa-solid fa-video';
  }
}

describe('<mj-meet-floating-pip> & ComponentCacheManager active-call preservation (DOM)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    Reflect.deleteProperty(window, 'documentPictureInPicture');
  });

  it('stays hidden until a call is active and Explorer navigates away from Meet, then renders controls and live elapsed timer', async () => {
    const meetSession = new MeetActiveSessionService();
    const toggleMic = vi.fn(async () => {
      meetSession.UpdateSession({ MicrophoneEnabled: !(meetSession.Current?.MicrophoneEnabled ?? true) });
    });
    const toggleCam = vi.fn(async () => {
      meetSession.UpdateSession({ CameraEnabled: !(meetSession.Current?.CameraEnabled ?? false) });
    });
    const leaveCall = vi.fn(async () => undefined);

    const fixture = renderComponentFixture(MeetFloatingPipComponent, {
      providers: [{ provide: MeetActiveSessionService, useValue: meetSession }],
      inputs: { Hidden: true },
    });
    fixture.detectChanges();
    expect(query(fixture, '[data-testid="mj-meet-floating-pip"]')).toBeNull();

    meetSession.StartSession(
      {
        SessionId: 'mtg-42',
        RoomName: 'mj-mtg-42',
        MeetingId: 'mtg-42',
        Title: 'Product Roadmap',
        SourceDriverClass: 'MeetingsResource',
        MicrophoneEnabled: true,
        CameraEnabled: false,
        ScreenShareEnabled: false,
        ActiveSpeakerName: 'Ada Lovelace',
        ParticipantCount: 5,
        PreviewVideoStream: null,
      },
      {
        ToggleMicrophone: toggleMic,
        ToggleCamera: toggleCam,
        LeaveCall: leaveCall,
      }
    );
    fixture.detectChanges();
    // Still hidden while user is viewing Meet tab
    expect(query(fixture, '[data-testid="mj-meet-floating-pip"]')).toBeNull();

    // User switches Explorer tab -> Hidden becomes false
    fixture.componentRef.setInput('Hidden', false);
    fixture.detectChanges();

    expect(query(fixture, '[data-testid="mj-meet-floating-pip"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="mj-meet-pip-title"]')?.textContent?.trim()).toBe('Product Roadmap');
    expect(query(fixture, '[data-testid="mj-meet-pip-meta"]')?.textContent).toContain('5 participants');

    // Advance clock 65 seconds and verify timer increments
    vi.advanceTimersByTime(65_000);
    fixture.detectChanges();
    expect(query(fixture, '[data-testid="mj-meet-pip-meta"]')?.textContent).toContain('01:05');

    // Return requested event
    const returnSpy = vi.fn();
    fixture.componentInstance.ReturnRequested.subscribe(returnSpy);
    (query(fixture, '[data-testid="mj-meet-pip-return"]') as HTMLButtonElement).click();
    expect(returnSpy).toHaveBeenCalledTimes(1);

    // Mic & camera controls invoke callbacks
    (query(fixture, '[data-testid="mj-meet-pip-mic"]') as HTMLButtonElement).click();
    (query(fixture, '[data-testid="mj-meet-pip-cam"]') as HTMLButtonElement).click();
    await Promise.resolve();
    expect(toggleMic).toHaveBeenCalledTimes(1);
    expect(toggleCam).toHaveBeenCalledTimes(1);

    // Leave disconnects cleanly and hides PiP
    (query(fixture, '[data-testid="mj-meet-pip-leave"]') as HTMLButtonElement).click();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();
    expect(leaveCall).toHaveBeenCalledTimes(1);
    expect(query(fixture, '[data-testid="mj-meet-floating-pip"]')).toBeNull();

    fixture.destroy();
  });

  it('opens and cleanly tears down documentPictureInPicture window when supported', async () => {
    const meetSession = new MeetActiveSessionService();
    const listeners = new Map<string, () => void>();
    const doc = document.implementation.createHTMLDocument('Meet PiP');
    const pipWindow = {
      closed: false,
      document: doc,
      close: vi.fn(function (this: { closed: boolean }) {
        this.closed = true;
      }),
      addEventListener: vi.fn((type: string, cb: () => void) => listeners.set(type, cb)),
      removeEventListener: vi.fn((type: string) => listeners.delete(type)),
    };
    const requestWindow = vi.fn(async () => pipWindow);
    Object.defineProperty(window, 'documentPictureInPicture', {
      configurable: true,
      value: { requestWindow },
    });

    const fixture = renderComponentFixture(MeetFloatingPipComponent, {
      providers: [{ provide: MeetActiveSessionService, useValue: meetSession }],
      inputs: { Hidden: false },
    });

    meetSession.StartSession({
      SessionId: 'mtg-doc-pip',
      RoomName: 'mj-mtg-doc-pip',
      MeetingId: 'mtg-doc-pip',
      Title: 'Design Crit',
      SourceDriverClass: 'MeetingsResource',
      MicrophoneEnabled: true,
      CameraEnabled: true,
      ScreenShareEnabled: false,
      ActiveSpeakerName: null,
      ParticipantCount: 2,
      PreviewVideoStream: null,
    });
    fixture.detectChanges();

    const popoutBtn = query(fixture, '[data-testid="mj-meet-pip-popout"]') as HTMLButtonElement;
    expect(popoutBtn).not.toBeNull();
    popoutBtn.click();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    expect(requestWindow).toHaveBeenCalledTimes(1);
    expect(meetSession.Current?.DocumentPipOpen).toBe(true);
    expect(doc.body.querySelector('[data-testid="mj-meet-doc-pip"]')?.textContent).toContain('Design Crit');

    // Destroy cleans up open Document PiP window
    fixture.destroy();
    expect(pipWindow.close).toHaveBeenCalledTimes(1);
    expect(meetSession.Current?.DocumentPipOpen).toBe(false);
  });

  it('prevents ComponentCacheManager LRU eviction of active Meet application tabs', () => {
    const originalMax = ComponentCacheManager.MaxDetachedComponents;
    ComponentCacheManager.MaxDetachedComponents = 1;
    try {
      const appRefMock: Pick<ApplicationRef, 'attachView' | 'detachView'> = {
        attachView: vi.fn(),
        detachView: vi.fn(),
      };
      const cache = new ComponentCacheManager(
        appRefMock as ApplicationRef,
        undefined,
        (info) => info.applicationId === MEET_APPLICATION_ID
      );

      const navStub = {
        NotifyResourceReattached: vi.fn(),
        NotifyResourceDetached: vi.fn(),
      } as Partial<NavigationService> as NavigationService;
      TestBed.configureTestingModule({
        imports: [StubResourceComponent],
        providers: [{ provide: NavigationService, useValue: navStub }],
      });
      const makeRef = (driver: string) => {
        const stubFixture = TestBed.createComponent(StubResourceComponent);
        const ref: ComponentRef<BaseResourceComponent> = stubFixture.componentRef;
        const destroySpy = vi.spyOn(ref, 'destroy');
        const data = new ResourceData({
          ResourceType: 'Custom',
          ResourceRecordID: `rec-${driver}`,
          Configuration: { applicationId: driver === 'meet' ? MEET_APPLICATION_ID : 'CRM-APP', resourceTypeDriverClass: driver },
        });
        return { ref, destroySpy, data };
      };

      const meetEntry = makeRef('meet');
      const crmA = makeRef('crm-a');
      const crmB = makeRef('crm-b');

      cache.CacheComponent(meetEntry.ref, document.createElement('div'), meetEntry.data, 'tab-meet');
      cache.MarkAsDetached('meet', 'rec-meet', MEET_APPLICATION_ID);

      cache.CacheComponent(crmA.ref, document.createElement('div'), crmA.data, 'tab-crm-a');
      cache.MarkAsDetached('crm-a', 'rec-crm-a', 'CRM-APP');

      cache.CacheComponent(crmB.ref, document.createElement('div'), crmB.data, 'tab-crm-b');
      cache.MarkAsDetached('crm-b', 'rec-crm-b', 'CRM-APP');

      // Active Meet component must remain preserved even though MaxDetachedComponents=1 evicted non-Meet components
      expect(cache.GetCachedComponent('meet', 'rec-meet', MEET_APPLICATION_ID)).not.toBeNull();
      expect(meetEntry.destroySpy).not.toHaveBeenCalled();
      meetEntry.ref.destroy();
    } finally {
      ComponentCacheManager.MaxDetachedComponents = originalMax;
    }
  });
});
