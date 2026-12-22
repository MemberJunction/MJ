import { TestBed } from '@angular/core/testing';
import type { TourSessionView, TourStepPlacement, TourStepView } from '@memberjunction/tours-runtime';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnchorRegistry } from '../anchors/anchor-registry';
import { OverlayTourPresenterComponent } from './overlay-tour-presenter.component';

function makeStep(
  stepType: string,
  placement: TourStepPlacement = 'bottom',
  overrides: Partial<TourStepView> = {},
): TourStepView {
  return {
    StepKey: `step-${stepType.toLowerCase()}`,
    Sequence: 10,
    StepIndex: 0,
    TotalSteps: 3,
    StepType: stepType,
    Title: `${stepType} Step`,
    Body: 'Overlay presenter body.',
    Placement: placement,
    Mode: 'Guide',
    IsOptional: false,
    Anchor: { Strategy: 'Registered', Key: 'target.el' },
    AnchorResolved: true,
    AnchorResolution: 'Registered',
    Configuration: { ShowProgress: true },
    WaitingForCompletion: stepType === 'Action',
    ...overrides,
  };
}

function makeSession(step: TourStepView): TourSessionView {
  return {
    RunID: 'run-overlay-1',
    TourKey: 'core.overlay',
    TourName: 'Overlay Tour',
    TourVersionID: 'ver-1',
    Status: 'In Progress',
    GuideMode: 'Visual',
    DirectorType: 'Visual',
    PresenterClass: 'Overlay',
    CurrentStep: step,
    CompletedStepKeys: [],
    PathTaken: [step.StepKey],
    CanGoBack: true,
    CanAdvance: true,
    StepIndex: step.StepIndex,
    StepCount: step.TotalSteps,
    IsPaused: false,
    GoalMet: false,
  };
}

function setElementRect(el: HTMLElement, rect: { left: number; top: number; width: number; height: number }): void {
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      x: rect.left,
      y: rect.top,
      toJSON: () => ({}),
    }),
  });
}

describe('OverlayTourPresenterComponent', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('renders modal Spotlight dialog with SVG mask, applies sibling inert, and restores inert on Esc/destroy', async () => {
    const sibling = document.createElement('div');
    sibling.id = 'app-shell';
    const target = document.createElement('button');
    target.textContent = 'Target';
    setElementRect(target, { left: 200, top: 180, width: 120, height: 40 });
    document.body.append(sibling, target);

    const step = makeStep('Spotlight', 'bottom');
    const fixture = TestBed.createComponent(OverlayTourPresenterComponent);
    fixture.componentRef.setInput('Session', makeSession(step));
    fixture.componentRef.setInput('AnchorElement', target);
    fixture.detectChanges();

    await new Promise((resolve) => setTimeout(resolve, 25));
    fixture.detectChanges();

    const dialog = fixture.nativeElement.querySelector('.mjt-dialog') as HTMLElement;
    expect(dialog.classList.contains('mjt-dialog--modal')).toBe(true);
    expect(dialog.classList.contains('mjt-dialog--popover')).toBe(false);
    expect(fixture.nativeElement.querySelector('mj-tour-spotlight-overlay svg')).not.toBeNull();
    expect(sibling.inert).toBe(true);
    expect(Boolean(target.inert)).toBe(false);

    const dismissSpy = vi.fn();
    fixture.componentInstance.DismissRequested.subscribe(dismissSpy);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(dismissSpy).toHaveBeenCalledWith({ StepKey: 'step-spotlight' });

    fixture.destroy();
    expect(Boolean(sibling.inert)).toBe(false);
  });

  it('renders non-modal Action popover with directional arrow classes (mjt-arrow--top/bottom/left/right) across placements', async () => {
    const target = document.createElement('button');
    target.textContent = 'Filter';
    // Centered in jsdom's default 1024x768 viewport so every cardinal placement fits cleanly without flipping
    setElementRect(target, { left: 450, top: 300, width: 120, height: 40 });
    document.body.appendChild(target);

    const placements: Array<{ placement: TourStepPlacement; arrowClass: string }> = [
      { placement: 'bottom', arrowClass: 'mjt-arrow--bottom' },
      { placement: 'top', arrowClass: 'mjt-arrow--top' },
      { placement: 'right', arrowClass: 'mjt-arrow--right' },
      { placement: 'left', arrowClass: 'mjt-arrow--left' },
    ];

    for (const { placement, arrowClass } of placements) {
      const step = makeStep('Action', placement, { StepKey: `action-${placement}` });
      const fixture = TestBed.createComponent(OverlayTourPresenterComponent);
      fixture.componentRef.setInput('Session', makeSession(step));
      fixture.componentRef.setInput('AnchorElement', target);
      fixture.detectChanges();

      await new Promise((resolve) => setTimeout(resolve, 25));
      fixture.detectChanges();

      const dialog = fixture.nativeElement.querySelector('.mjt-dialog') as HTMLElement;
      const arrow = fixture.nativeElement.querySelector('.mjt-arrow') as HTMLElement;
      expect(dialog.classList.contains('mjt-dialog--popover')).toBe(true);
      expect(dialog.classList.contains('mjt-dialog--modal')).toBe(false);
      expect(arrow).not.toBeNull();
      expect(arrow.classList.contains(arrowClass)).toBe(true);
      expect(fixture.nativeElement.querySelector('.mjt-pointer-ring')).not.toBeNull();
      expect(fixture.nativeElement.querySelector('.mjt-pointer-caption')).toBeNull();
      expect(fixture.nativeElement.querySelector('.mjt-spotlight-backdrop')).toBeNull();

      fixture.destroy();
    }
  });

  it('mounts Choice and AskAgent steps via Angular DI without NG0203', async () => {
    const choiceStep = makeStep('Choice', 'center', {
      Anchor: null,
      Configuration: {
        Question: 'Choose a track',
        Options: [
          { Key: 'data', Label: 'Data' },
          { Key: 'sage', Label: 'Sage' },
        ],
      },
    });
    const choiceFixture = TestBed.createComponent(OverlayTourPresenterComponent);
    choiceFixture.componentRef.setInput('Session', makeSession(choiceStep));
    choiceFixture.detectChanges();
    await vi.waitFor(() => {
      choiceFixture.detectChanges();
      expect(choiceFixture.nativeElement.querySelectorAll('.mjt-choice-option').length).toBe(2);
    });
    choiceFixture.destroy();

    const askStep = makeStep('AskAgent', 'center', {
      Anchor: null,
      Configuration: { SeedPrompt: 'Show me recent orders' },
    });
    const askFixture = TestBed.createComponent(OverlayTourPresenterComponent);
    askFixture.componentRef.setInput('Session', makeSession(askStep));
    askFixture.detectChanges();
    await vi.waitFor(() => {
      askFixture.detectChanges();
      expect(askFixture.nativeElement.querySelector('.mjt-agent-input')).not.toBeNull();
    });
    askFixture.destroy();
  });

  it('renders centered Modal, floating Banner, Beacon wrap, and secondary Sage PointerHighlight', async () => {
    const pointerTarget = document.createElement('button');
    pointerTarget.setAttribute('data-mj-tour-anchor', 'core.export');
    setElementRect(pointerTarget, { left: 300, top: 100, width: 100, height: 32 });
    document.body.appendChild(pointerTarget);

    const modalStep = makeStep('Modal', 'center', { Anchor: null });
    const fixture = TestBed.createComponent(OverlayTourPresenterComponent);
    fixture.componentRef.setInput('Session', {
      ...makeSession(modalStep),
      PointerHighlight: { AnchorKey: 'core.export', Caption: 'Export views here' },
    });
    fixture.detectChanges();

    await new Promise((resolve) => setTimeout(resolve, 25));
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.mjt-dialog--centered')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.mjt-pointer-ring')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.mjt-pointer-caption')?.textContent).toContain('Export views here');

    const bannerStep = makeStep('Banner', 'top', { Anchor: null });
    fixture.componentRef.setInput('Session', makeSession(bannerStep));
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 25));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.mjt-banner--floating')).not.toBeNull();

    const beaconStep = makeStep('Beacon', 'top-end');
    fixture.componentRef.setInput('Session', makeSession(beaconStep));
    fixture.componentRef.setInput('AnchorElement', pointerTarget);
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 25));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.mjt-beacon-wrap')).not.toBeNull();

    AnchorRegistry.Instance.UnregisterAnchor('core.export', pointerTarget);
    fixture.destroy();
  });

  it('supports ArrowLeft/ArrowRight keyboard navigation while ignoring editable inputs and keeps mj-realtime-session-overlay active (non-inert)', async () => {
    const sibling = document.createElement('div');
    const realtimeOverlay = document.createElement('mj-realtime-session-overlay');
    const chatOverlay = document.createElement('mj-chat-agents-overlay');
    const chatOverlayBtn = document.createElement('button');
    chatOverlayBtn.textContent = 'Mute';
    chatOverlay.appendChild(chatOverlayBtn);
    const headerTourControl = document.createElement('button');
    headerTourControl.setAttribute('data-mj-tour-control', 'true');
    const target = document.createElement('button');
    const input = document.createElement('input');
    setElementRect(target, { left: 200, top: 180, width: 120, height: 40 });
    document.body.append(sibling, realtimeOverlay, chatOverlay, headerTourControl, target, input);

    const step = makeStep('Spotlight', 'bottom');
    const fixture = TestBed.createComponent(OverlayTourPresenterComponent);
    fixture.componentRef.setInput('Session', makeSession(step));
    fixture.componentRef.setInput('AnchorElement', target);
    fixture.detectChanges();

    await new Promise((resolve) => setTimeout(resolve, 25));
    fixture.detectChanges();

    // Modal inert applies to normal sibling, NOT to realtime/chat overlays or [data-mj-tour-control="true"]
    expect(sibling.inert).toBe(true);
    expect(Boolean(realtimeOverlay.inert)).toBe(false);
    expect(Boolean(chatOverlay.inert)).toBe(false);
    expect(Boolean(headerTourControl.inert)).toBe(false);

    // Tabbing inside an expanded mj-chat-agents-overlay must NOT be hijacked back into the tour modal (WCAG 2.1.2)
    chatOverlayBtn.focus();
    const tabEvent = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    chatOverlayBtn.dispatchEvent(tabEvent);
    expect(tabEvent.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(chatOverlayBtn);
    (fixture.nativeElement.querySelector('[role="dialog"]') as HTMLElement | null)?.focus();

    const nextSpy = vi.fn();
    const backSpy = vi.fn();
    fixture.componentInstance.NextRequested.subscribe(nextSpy);
    fixture.componentInstance.BackRequested.subscribe(backSpy);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(nextSpy).toHaveBeenCalledWith({ StepKey: 'step-spotlight' });
    expect(backSpy).toHaveBeenCalledWith({ StepKey: 'step-spotlight' });

    // Arrow keys inside an editable input must NOT navigate the tour
    nextSpy.mockClear();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(nextSpy).not.toHaveBeenCalled();

    // Dialog semantics live on #floatingDialog wrapping BOTH step content and voice dock, with zero nested dialogs
    const dialogs = fixture.nativeElement.querySelectorAll('[role="dialog"]');
    expect(dialogs.length).toBe(1);
    const outerDialog = dialogs[0] as HTMLElement;
    expect(outerDialog.classList.contains('mjt-dialog')).toBe(true);
    expect(outerDialog.getAttribute('aria-modal')).toBe('true');
    expect(outerDialog.querySelector('mj-tour-voice-dock')).not.toBeNull();
    expect(outerDialog.getAttribute('aria-labelledby')).toBe('mjt-heading-step-spotlight');

    // Arrow keys inside an arrow-navigable widget (role="radio") must NOT hijack navigation
    const radio = document.createElement('button');
    radio.setAttribute('role', 'radio');
    outerDialog.appendChild(radio);
    radio.focus();
    nextSpy.mockClear();
    radio.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(nextSpy).not.toHaveBeenCalled();

    // On a non-modal step, Escape outside the tour dialog must NOT dismiss the tour
    const dismissSpy = vi.fn();
    fixture.componentInstance.DismissRequested.subscribe(dismissSpy);
    const nonModalStep = makeStep('Action', 'bottom');
    fixture.componentRef.setInput('Session', makeSession(nonModalStep));
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 25));
    fixture.detectChanges();

    const externalMenu = document.createElement('button');
    document.body.appendChild(externalMenu);
    externalMenu.focus();
    externalMenu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(dismissSpy).not.toHaveBeenCalled();

    fixture.destroy();
  });
});
