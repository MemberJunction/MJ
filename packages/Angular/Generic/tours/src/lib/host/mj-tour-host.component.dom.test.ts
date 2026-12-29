import { Component, TemplateRef, ViewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { GetGlobalObjectStore } from '@memberjunction/global';
import type { TourDefinition, TourSessionEventArgs, TourSessionView } from '@memberjunction/tours-runtime';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TourVoiceBarContext } from '../presenters/tour-voice-dock.component';
import { MJTourHostComponent, type TourPendingOffer } from './mj-tour-host.component';

@Component({
  standalone: true,
  imports: [MJTourHostComponent],
  template: `
    <ng-template #voiceBar let-session let-onDemo="OnDemonstrate">
      <div class="host-test-voice-bar">
        <span>{{ session.TourName }}</span>
        <button type="button" class="host-demo-btn" (click)="onDemo()">Demo</button>
      </div>
    </ng-template>
    <mj-tour-host
      [Definitions]="Definitions"
      [PendingOffer]="PendingOffer"
      [VoiceBarTemplate]="voiceBarTpl"
      [VoiceGuideAvailable]="VoiceGuideAvailable"
      [VoiceGuideActive]="VoiceGuideActive"
      (TourEvent)="OnTourEvent($event)"
      (SessionChanged)="OnSessionChanged($event)"
      (VoiceGuideRequested)="OnVoiceGuideRequested($event)"
      (DemonstrateRequested)="OnDemonstrateRequested($event)"
      (OfferAccepted)="OnOfferAccepted($event)"
      (OfferDismissed)="OnOfferDismissed($event)"
    />
  `,
})
class HostWrapperTestComponent {
  @ViewChild(MJTourHostComponent, { static: true }) public Host!: MJTourHostComponent;
  @ViewChild('voiceBar', { static: true }) public voiceBarTpl!: TemplateRef<TourVoiceBarContext>;

  public Definitions: TourDefinition[] | null = null;
  public PendingOffer: TourPendingOffer | null = null;
  public VoiceGuideAvailable = true;
  public VoiceGuideActive = true;

  public TourEvents: TourSessionEventArgs[] = [];
  public SessionChanges: Array<TourSessionView | null> = [];
  public VoiceGuideRequests: boolean[] = [];
  public DemonstrateRequests: Array<{ ConfirmedMutation?: boolean }> = [];
  public AcceptedOffers: string[] = [];
  public DismissedOffers: string[] = [];

  public OnTourEvent(evt: TourSessionEventArgs): void {
    this.TourEvents.push(evt);
  }

  public OnSessionChanged(view: TourSessionView | null): void {
    this.SessionChanges.push(view);
  }

  public OnVoiceGuideRequested(enabled: boolean): void {
    this.VoiceGuideRequests.push(enabled);
  }

  public OnDemonstrateRequested(evt: { ConfirmedMutation?: boolean }): void {
    this.DemonstrateRequests.push(evt);
  }

  public OnOfferAccepted(tourKey: string): void {
    this.AcceptedOffers.push(tourKey);
  }

  public OnOfferDismissed(tourKey: string): void {
    this.DismissedOffers.push(tourKey);
  }
}

function makeInlineTour(): TourDefinition {
  return {
    TourKey: 'core.host-test',
    Name: 'Host Test Tour',
    Status: 'Active',
    PresenterClass: 'Embedded',
    EstimatedMinutes: 2,
    Steps: [
      {
        StepKey: 'welcome',
        Sequence: 10,
        StepType: 'Spotlight',
        Title: 'First Step',
        Body: 'Welcome to host test.',
        Mode: 'Guide',
      },
      {
        StepKey: 'finish',
        Sequence: 20,
        StepType: 'Spotlight',
        Title: 'Second Step',
        Body: 'Almost done.',
        Mode: 'Guide',
      },
    ],
  };
}

describe('MJTourHostComponent', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('renders PendingOffer toast when idle and emits OfferAccepted and OfferDismissed', () => {
    const fixture = TestBed.createComponent(HostWrapperTestComponent);
    fixture.componentInstance.PendingOffer = {
      TourKey: 'core.welcome',
      Title: 'Explore Dashboard Tour',
      Description: 'Learn key shortcuts quickly.',
      EstimatedMinutes: 3,
      StepCount: 4,
      Delivery: 'Offer',
    };
    fixture.detectChanges();

    const toast = fixture.nativeElement.querySelector('.mjt-offer-toast') as HTMLElement;
    expect(toast).not.toBeNull();
    expect(toast.getAttribute('role')).toBe('region');
    expect(toast.textContent).toContain('Explore Dashboard Tour');
    expect(toast.textContent).toContain('~3 min');

    const buttons = toast.querySelectorAll('.mjt-offer-actions button') as NodeListOf<HTMLButtonElement>;
    buttons[0].click();
    expect(fixture.componentInstance.AcceptedOffers).toEqual(['core.welcome']);

    buttons[1].click();
    expect(fixture.componentInstance.DismissedOffers).toEqual(['core.welcome']);

    const closeBtn = toast.querySelector('.mjt-close-btn') as HTMLButtonElement;
    closeBtn.click();
    expect(fixture.componentInstance.DismissedOffers).toEqual(['core.welcome', 'core.welcome']);
    fixture.destroy();
  });

  it('starts an inline tour, emits TourEvent & SessionChanged, and hides PendingOffer while active', async () => {
    const fixture = TestBed.createComponent(HostWrapperTestComponent);
    fixture.componentInstance.Definitions = [makeInlineTour()];
    fixture.componentInstance.PendingOffer = {
      TourKey: 'core.host-test',
      Title: 'Suggested Tour',
      Delivery: 'Offer',
    };
    fixture.detectChanges();

    const started = await fixture.componentInstance.Host.Start('core.host-test');
    expect(started).toBe(true);

    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 25));
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.mjt-offer-toast')).toBeNull();
    expect(fixture.componentInstance.TourEvents.some((e) => e.EventName === 'AfterTourStart')).toBe(true);
    expect(fixture.componentInstance.SessionChanges.some((s) => s?.TourKey === 'core.host-test')).toBe(true);
    expect(fixture.nativeElement.querySelector('.mjt-embedded-card')).not.toBeNull();

    await fixture.componentInstance.Host.Stop('test-done');
    fixture.detectChanges();
    expect(fixture.componentInstance.Host.ActiveSession).toBeNull();
    fixture.destroy();
  });

  it('forwards VoiceGuideRequested and DemonstrateRequested from mounted presenter and voice dock', async () => {
    const fixture = TestBed.createComponent(HostWrapperTestComponent);
    fixture.componentInstance.Definitions = [makeInlineTour()];
    fixture.componentInstance.VoiceGuideAvailable = true;
    fixture.componentInstance.VoiceGuideActive = true;
    fixture.detectChanges();

    await fixture.componentInstance.Host.Start('core.host-test');
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 25));
    fixture.detectChanges();

    const demoBtn = fixture.nativeElement.querySelector('.host-demo-btn') as HTMLButtonElement;
    expect(demoBtn).not.toBeNull();
    demoBtn.click();
    expect(fixture.componentInstance.DemonstrateRequests.length).toBe(1);

    fixture.componentInstance.VoiceGuideActive = false;
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 10));
    fixture.detectChanges();

    const optInBtn = fixture.nativeElement.querySelector('.mjt-sage-launch-btn') as HTMLButtonElement;
    expect(optInBtn).not.toBeNull();
    optInBtn.click();
    expect(fixture.componentInstance.VoiceGuideRequests).toEqual([true]);

    const signalSpy = vi.fn();
    const unsub = fixture.componentInstance.Host.On('AfterTourEnd', signalSpy);
    await fixture.componentInstance.Host.Stop('user');
    expect(signalSpy).toHaveBeenCalled();
    unsub();
    fixture.destroy();
  });

  it('attaches director matching GuideMode, returns structured Highlight result from bridge, and completes current tour before NextTour', async () => {
    const fixture = TestBed.createComponent(HostWrapperTestComponent);
    const secondTour: TourDefinition = {
      TourKey: 'core.second-tour',
      Name: 'Second Tour',
      Status: 'Active',
      PresenterClass: 'Embedded',
      Steps: [{ StepKey: 's1', Sequence: 10, StepType: 'Spotlight', Title: 'Second Tour Step 1' }],
    };
    const firstTour = makeInlineTour();
    fixture.componentInstance.Definitions = [firstTour, secondTour];
    fixture.detectChanges();

    const started = await fixture.componentInstance.Host.Start('core.host-test', { GuideMode: 'Voice' });
    expect(started).toBe(true);
    expect(fixture.componentInstance.Host.ActiveSession?.GuideMode).toBe('Voice');
    expect(fixture.componentInstance.Host.ActiveDirectorToken).toBeTruthy();

    // Switching guide mode updates director & token cleanly
    const prevToken = fixture.componentInstance.Host.ActiveDirectorToken;
    const nextToken = fixture.componentInstance.Host.SetGuideMode('Visual');
    expect(nextToken).toBeTruthy();
    expect(nextToken).not.toBe(prevToken);
    expect(fixture.componentInstance.Host.ActiveSession?.GuideMode).toBe('Visual');

    // Bridge Highlight returns { Success: false } when anchor is not visible (never undefined)
    const store = GetGlobalObjectStore();
    expect(store).not.toBeNull();
    const bridge = store?.['___MJ_TOUR_REALTIME_BRIDGE'] as
      | {
          GetActiveStep: () => {
            StepKey: string;
            StepType?: string;
            CanGoBack?: boolean;
            IsLastStep?: boolean;
            OutgoingSteps?: Array<{ StepKey: string; Title: string }>;
          } | null;
          Highlight: (k: string) => Promise<{ Success: boolean; ErrorMessage?: string }>;
        }
      | undefined;
    expect(bridge).toBeDefined();
    const activeStep = bridge!.GetActiveStep();
    expect(activeStep).toMatchObject({
      StepKey: 'welcome',
      StepType: 'Spotlight',
      CanGoBack: false,
      IsLastStep: false,
      OutgoingSteps: [{ StepKey: 'finish', Title: 'Second Step' }],
    });
    const missingRes = await bridge!.Highlight('nonexistent.anchor');
    expect(missingRes.Success).toBe(false);

    // Chaining into next tour completes the first tour rather than dismissing it
    const firstSession = fixture.componentInstance.Host.ActiveSession!;
    await firstSession.CompleteCurrentStepAndFinish();
    expect(firstSession.Status).toBe('Completed');

    await fixture.componentInstance.Host.Stop('done');
    fixture.destroy();
  });

  it('uses EligibleTourKeys instead of unfiltered Definitions when hiding Start next tour', async () => {
    const fixture = TestBed.createComponent(HostWrapperTestComponent);
    const chainedTour: TourDefinition = {
      TourKey: 'core.chain',
      Name: 'Chain Tour',
      Status: 'Active',
      PresenterClass: 'Embedded',
      Steps: [
        {
          StepKey: 'summary',
          Sequence: 10,
          StepType: 'Modal',
          Title: 'All done',
          Configuration: { Variant: 'summary', NextTourKey: 'lists.create-refresh' },
        },
      ],
    };
    const restrictedTour: TourDefinition = {
      TourKey: 'lists.create-refresh',
      Name: 'Lists Tour',
      Status: 'Active',
      PresenterClass: 'Embedded',
      Steps: [{ StepKey: 's1', Sequence: 10, StepType: 'Modal', Title: 'Lists' }],
    };
    fixture.componentInstance.Definitions = [chainedTour, restrictedTour];
    fixture.detectChanges();

    await fixture.componentInstance.Host.Start('core.chain', {
      EligibleTourKeys: new Set(['core.chain']),
    });
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 25));
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).not.toContain('Start next tour');
    await fixture.componentInstance.Host.Stop('done');

    await fixture.componentInstance.Host.Start('core.chain', {
      EligibleTourKeys: new Set<string>(),
    });
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 25));
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).not.toContain('Start next tour');
    await fixture.componentInstance.Host.Stop('done');
    fixture.destroy();
  });

  it('tears down presenter when paused while keeping ActiveSession alive, and remounts on Resume', async () => {
    const fixture = TestBed.createComponent(HostWrapperTestComponent);
    fixture.componentInstance.Definitions = [makeInlineTour()];
    fixture.detectChanges();

    await fixture.componentInstance.Host.Start('core.host-test');
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 25));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.mjt-embedded-card')).not.toBeNull();

    await fixture.componentInstance.Host.Pause();
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 25));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.mjt-embedded-card')).toBeNull();
    expect(fixture.componentInstance.Host.ActiveSession).not.toBeNull();
    const lastView = fixture.componentInstance.SessionChanges[fixture.componentInstance.SessionChanges.length - 1];
    expect(lastView?.IsPaused).toBe(true);

    await fixture.componentInstance.Host.Resume();
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 25));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.mjt-embedded-card')).not.toBeNull();

    await fixture.componentInstance.Host.Stop('done');
    fixture.destroy();
  });

  it('exposes active step AnchorKey on the TourRealtimeBridge snapshot for anchored steps', async () => {
    const fixture = TestBed.createComponent(HostWrapperTestComponent);
    const anchoredTour: TourDefinition = {
      TourKey: 'core.anchored-bridge',
      Name: 'Anchored Bridge Tour',
      Status: 'Active',
      PresenterClass: 'Embedded',
      Steps: [
        {
          StepKey: 'spotlight-1',
          Sequence: 10,
          StepType: 'Spotlight',
          Title: 'Filter Bar',
          OnMissing: 'Center',
          Anchor: { Strategy: 'Registered', Key: 'core.views.filter' },
        },
      ],
    };
    fixture.componentInstance.Definitions = [anchoredTour];
    fixture.detectChanges();

    await fixture.componentInstance.Host.Start('core.anchored-bridge');
    fixture.detectChanges();

    const store = GetGlobalObjectStore();
    const bridge = store?.['___MJ_TOUR_REALTIME_BRIDGE'] as
      | { GetActiveStep: () => { StepKey: string; AnchorKey?: string } | null }
      | undefined;
    expect(bridge?.GetActiveStep()).toMatchObject({
      StepKey: 'spotlight-1',
      AnchorKey: 'core.views.filter',
    });

    await fixture.componentInstance.Host.Stop('done');
    fixture.destroy();
  });
});
