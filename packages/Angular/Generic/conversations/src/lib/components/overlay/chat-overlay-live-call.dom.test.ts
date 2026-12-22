import { CommonModule } from '@angular/common';
import { Component, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { AgentClientService } from '@memberjunction/ng-agent-client';
import type { SharedSurfaceControlState } from '@memberjunction/realtime-runtime';
import { BehaviorSubject, EMPTY, Subject } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConversationBridgeService, type ConversationSwitchEvent } from '../../services/conversation-bridge.service';
import { RealtimeSessionService } from '../../services/realtime-session.service';
import { RealtimeTabControlService } from '../../services/realtime-tab-control.service';
import type { ConversationChatAreaComponent } from '../conversation/conversation-chat-area.component';
import { ChatAgentsOverlayComponent } from './chat-overlay.component';
import { FLOATING_CALL_HOST } from './floating-call-host';

@Component({
    selector: 'mj-conversation-chat-area',
    standalone: true,
    template: `@if (session.IsActive && !session.IsMinimized) {
        <button type="button" aria-label="Minimize" (click)="host.Collapse()">Minimize</button>
    }`,
    inputs: [
        'Provider', 'environmentId', 'currentUser', 'conversationId', 'conversation', 'isNewConversation',
        'pendingMessage', 'pendingAttachments', 'pendingMessageConversationId', 'composerDraft',
        'linkedEntityId', 'linkedRecordId', 'overlayMode', 'showExportButton', 'showShareButton',
        'showArtifactIndicator', 'appContext', 'emptyStateGreeting',
    ] satisfies (keyof ConversationChatAreaComponent)[],
})
class StubChatAreaComponent {
    readonly host = inject(FLOATING_CALL_HOST);
    readonly session = inject(RealtimeSessionService);
    conversationId: string | null = null;
    overlayMode = false;
}

function render(hidden: boolean) {
    const active = new BehaviorSubject(false);
    const handoff = new Subject<ConversationSwitchEvent>();
    const expandRequested = new Subject<void>();
    const control = {
        State$: new BehaviorSubject<SharedSurfaceControlState>({ Available: false, Enabled: false, Message: '' }),
        Revoke: vi.fn(),
        SetEnabled: vi.fn(),
    };
    const muted = new BehaviorSubject(false);
    const voice = {
        CanMuteMicrophone: true,
        MicrophoneMuted$: muted,
        ToggleMute: vi.fn(() => {
            muted.next(!muted.value);
            return muted.value;
        }),
        Active$: active.asObservable(),
        get IsActive() { return active.value; },
        get ActiveConversationId() { return active.value ? 'call-conversation' : null; },
        ActiveSessionElapsedMs: 65000,
        IsMinimized: false,
        SetMinimized: vi.fn(),
    };
    const bridge = {
        SwitchEvent$: handoff,
        ExpandOverlayRequested$: expandRequested,
        ActiveConversationID$: EMPTY,
        NotifyOverlayActive: vi.fn(),
    };
    TestBed.configureTestingModule({
        imports: [CommonModule, StubChatAreaComponent],
        declarations: [ChatAgentsOverlayComponent],
        errorOnUnknownElements: true,
        errorOnUnknownProperties: true,
        providers: [
            { provide: RealtimeTabControlService, useValue: control },
            { provide: RealtimeSessionService, useValue: voice },
            { provide: ConversationBridgeService, useValue: bridge },
            { provide: AgentClientService, useValue: { ToolExecuted$: EMPTY } },
        ],
    });
    const fixture = TestBed.createComponent(ChatAgentsOverlayComponent);
    fixture.componentRef.setInput('CurrentUser', {});
    fixture.componentRef.setInput('EnvironmentId', 'test');
    fixture.componentRef.setInput('TopBoundaryPx', 62);
    fixture.detectChanges();
    const overlay = fixture.componentInstance;
    overlay.IsHidden = hidden;
    overlay.BubbleOffsetY = 85;
    fixture.changeDetectorRef.markForCheck();
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const pill = () => root.querySelector<HTMLElement>('.chat-overlay-live-call');
    const expand = () => root.querySelector<HTMLButtonElement>('.chat-overlay-live-call-expand');
    const grip = () => root.querySelector<HTMLButtonElement>('.chat-overlay-live-call-grip');
    const launcher = () => root.querySelector<HTMLElement>(hidden ? '.chat-overlay-sliver' : '.chat-overlay-bubble');
    return { fixture, root, overlay, active, handoff, expandRequested, voice, control, pill, expand, grip, launcher };
}

describe('Chat overlay live call control', () => {
    afterEach(() => {
        TestBed.resetTestingModule();
        vi.useRealTimers();
    });

    it('mutes the active call without opening the panel, revoking control or moving the pill', () => {
        const { fixture, overlay, active, voice, control, pill, expand, root } = render(true);
        active.next(true);
        control.State$.next({ Available: true, Enabled: true, Message: '' });
        fixture.detectChanges();
        const mic = () => pill()?.querySelector<HTMLButtonElement>('.chat-overlay-live-call-mic');
        expect(mic()?.getAttribute('aria-label')).toBe('Mute microphone');
        mic()?.click();
        fixture.detectChanges();
        expect(voice.ToggleMute).toHaveBeenCalledOnce();
        expect(mic()?.getAttribute('aria-label')).toBe('Unmute microphone');
        expect(mic()?.querySelector('.fa-microphone-slash')).not.toBeNull();
        expect(control.Revoke).not.toHaveBeenCalled();
        expect(voice.SetMinimized).not.toHaveBeenCalled();
        expect(overlay.State).toBe('collapsed');
        expect(overlay.CallPosition).toBeNull();

        expand()?.click();
        fixture.detectChanges();
        voice.MicrophoneMuted$.next(false);
        root.querySelector<HTMLButtonElement>('button[aria-label="Minimize"]')?.click();
        fixture.detectChanges();
        expect(mic()?.getAttribute('aria-label')).toBe('Mute microphone');
        voice.MicrophoneMuted$.next(true);
        fixture.detectChanges();
        mic()?.click();
        fixture.detectChanges();
        expect(voice.MicrophoneMuted$.value).toBe(false);
        expect(mic()?.querySelector('.fa-microphone')).not.toBeNull();
        expect(voice.ToggleMute).toHaveBeenCalledTimes(2);
    });

    it('disables mute while the call has no local microphone', () => {
        const { fixture, active, voice, pill } = render(false);
        voice.CanMuteMicrophone = false;
        active.next(true);
        fixture.detectChanges();
        const mic = pill()?.querySelector<HTMLButtonElement>('.chat-overlay-live-call-mic');
        expect(mic?.disabled).toBe(true);
        expect(mic?.getAttribute('aria-label')).toBe('Microphone unavailable');
        mic?.click();
        expect(voice.ToggleMute).not.toHaveBeenCalled();
    });

    it('revokes tab control from the timer without expanding or ending the live call', () => {
        const { fixture, active, voice, control, pill } = render(true);
        active.next(true);
        fixture.detectChanges();
        expect(pill()?.querySelector('.chat-overlay-stop-control')).toBeNull();
        control.State$.next({ Available: true, Enabled: true, Message: 'Agent control is on.' });
        fixture.detectChanges();
        const stop = pill()?.querySelector<HTMLButtonElement>('.chat-overlay-stop-control');
        expect(stop?.textContent).toContain('Stop control');
        stop?.click();
        expect(control.Revoke).toHaveBeenCalledOnce();
        expect(voice.SetMinimized).not.toHaveBeenCalled();
        control.State$.next({ Available: true, Enabled: false, Message: '' });
        fixture.detectChanges();
        expect(pill()).not.toBeNull();
        expect(pill()?.querySelector('.chat-overlay-stop-control')).toBeNull();
    });

    it.each([true, false])('temporarily replaces the launcher and reopens the same call (hidden=%s)', hidden => {
        const { fixture, root, overlay, active, handoff, voice, pill, expand, launcher } = render(hidden);
        const bottom = launcher()?.style.bottom;
        expect(bottom).toBe('109px');
        active.next(true);
        handoff.next({ Source: 'workspace', Target: 'overlay', ConversationID: 'other-conversation' });
        fixture.detectChanges();
        expect(root.querySelector('.chat-overlay-bubble, .chat-overlay-sliver')).toBeNull();
        expect(pill()?.style.getPropertyValue('--call-top')).toBe('138px');
        expect(expand()?.getAttribute('aria-label')).toBe('Expand live call');
        expect(pill()?.textContent).toContain('01:05');
        expand()?.click();
        fixture.detectChanges();
        expect(voice.SetMinimized).toHaveBeenCalledWith(false);
        expect(pill()).toBeNull();
        const chat = fixture.debugElement.query(By.directive(StubChatAreaComponent)).injector.get(StubChatAreaComponent);
        expect(chat.conversationId).toBe('call-conversation');
        expect(chat.overlayMode).toBe(true);
        const minimize = root.querySelector<HTMLButtonElement>('button[aria-label="Minimize"]');
        expect(minimize).not.toBeNull();
        minimize?.click();
        fixture.detectChanges();
        expect(fixture.debugElement.query(By.directive(StubChatAreaComponent))).toBeNull();
        expect(pill()).not.toBeNull();
        active.next(false);
        fixture.detectChanges();
        expect(pill()).toBeNull();
        expect(launcher()?.style.bottom).toBe(bottom);
        expect(overlay.IsHidden).toBe(hidden);
    });

    it('leaves one header and restores the saved chat size after resizing a live call', () => {
        const { fixture, root, overlay, active, expand, voice, pill } = render(false);
        overlay.PanelWidth = 570;
        overlay.PanelHeight = 700;
        active.next(true);
        fixture.detectChanges();
        expand()?.click();
        fixture.detectChanges();
        const panel = () => root.querySelector<HTMLElement>('.chat-overlay-panel');
        expect(root.querySelector('.chat-overlay-header')).toBeNull();
        expect(root.querySelectorAll('[aria-label="Minimize"]')).toHaveLength(1);
        expect(panel()?.style.height).toBe('500px');
        const host = fixture.debugElement.query(By.directive(StubChatAreaComponent)).injector.get(FLOATING_CALL_HOST);
        host.ToggleMaximize();
        expect(host.Maximized).toBe(true);
        host.ToggleMaximize();
        overlay.OnResizeStart(new MouseEvent('mousedown', { clientX: 300, clientY: 300 }), 'top-left');
        document.dispatchEvent(new MouseEvent('mousemove', { clientX: 240, clientY: 240 }));
        document.dispatchEvent(new MouseEvent('mouseup'));
        expect(panel()?.style.height).toBe('560px');
        expect(panel()?.style.width).toBe('480px');
        expect(panel()?.style.getPropertyValue('--call-height-delta')).toBe('60px');
        host.Collapse();
        expect(pill()).not.toBeNull();
        expect(voice.IsActive).toBe(true);
        expand()?.click();
        fixture.detectChanges();
        expect(panel()?.style.height).toBe('560px');
        active.next(false);
        fixture.detectChanges();
        expect(root.querySelector('.chat-overlay-header')).not.toBeNull();
        expect(panel()?.style.height).toBe('700px');
        expect(panel()?.style.width).toBe('570px');
        active.next(true);
        fixture.detectChanges();
        expect(panel()?.style.height).toBe('500px');
    });

    it('moves by the grip, keeps the position through minimize, and forgets it at hangup', () => {
        const { fixture, root, active, voice, pill, expand, grip, overlay } = render(true);
        active.next(true);
        fixture.detectChanges();
        const control = pill()!;
        const handle = grip()!;
        const capture = vi.fn();
        handle.setPointerCapture = capture;
        vi.spyOn(control, 'getBoundingClientRect').mockReturnValue(new DOMRect(500, 138, 240, 46));
        const pointer = (type: string, x: number, y: number, id = 1) => {
            const event = new MouseEvent(type, { clientX: x, clientY: y });
            handle.dispatchEvent(Object.assign(event, { pointerId: id }));
            fixture.detectChanges();
        };
        pointer('pointerdown', 518, 150);
        expect(capture).toHaveBeenCalledWith(1);
        pointer('pointermove', 120, 300, 2);
        expect(overlay.CallPosition).toBeNull();
        pointer('pointermove', 218, 312);
        pointer('pointerup', 218, 312);
        handle.click();
        pointer('pointermove', 500, 500);
        expect(voice.SetMinimized).not.toHaveBeenCalled();
        expect(overlay.CallPosition).toEqual({ Left: 200, Top: 300 });
        expect(overlay.State).toBe('collapsed');
        expand()?.click();
        fixture.detectChanges();
        root.querySelector<HTMLButtonElement>('button[aria-label="Minimize"]')?.click();
        fixture.detectChanges();
        expect(pill()?.style.getPropertyValue('--call-left')).toBe('200px');
        expect(pill()?.style.getPropertyValue('--call-top')).toBe('300px');
        active.next(false);
        fixture.detectChanges();
        expect(overlay.IsHidden).toBe(true);
        expect(overlay.BubbleOffsetY).toBe(85);
        active.next(true);
        fixture.detectChanges();
        expect(pill()?.style.getPropertyValue('--call-top')).toBe('138px');
        expect(pill()?.style.getPropertyValue('--call-left')).toBe('');
    });

    it('moves by keyboard without crossing the header or viewport edges', () => {
        const { fixture, active, pill, grip, overlay } = render(false);
        active.next(true);
        fixture.detectChanges();
        const bounds = vi.spyOn(pill()!, 'getBoundingClientRect');
        const key = (name: string) => grip()?.dispatchEvent(new KeyboardEvent('keydown', { key: name, cancelable: true }));
        bounds.mockReturnValue(new DOMRect(12, 75, 240, 46));
        expect(key('ArrowLeft')).toBe(false);
        expect(overlay.CallPosition).toEqual({ Left: 8, Top: 75 });
        key('ArrowUp');
        expect(overlay.CallPosition).toEqual({ Left: 12, Top: 70 });
        bounds.mockReturnValue(new DOMRect(window.innerWidth - 250, window.innerHeight - 56, 240, 46));
        key('ArrowRight');
        expect(overlay.CallPosition?.Left).toBe(window.innerWidth - 248);
        key('ArrowDown');
        expect(overlay.CallPosition?.Top).toBe(window.innerHeight - 54);
        expect(overlay.State).toBe('collapsed');
    });

    it('honors host suppression and resumes the runtime clock without counting hidden ticks', () => {
        vi.useFakeTimers();
        const { fixture, active, voice, pill } = render(true);
        active.next(true);
        fixture.detectChanges();
        voice.ActiveSessionElapsedMs += 1000;
        vi.advanceTimersByTime(1000);
        fixture.detectChanges();
        expect(pill()?.textContent).toContain('01:06');
        fixture.componentRef.setInput('IsVisible', false);
        fixture.detectChanges();
        expect(pill()).toBeNull();
        voice.ActiveSessionElapsedMs += 59000;
        fixture.componentRef.setInput('IsVisible', true);
        fixture.detectChanges();
        expect(pill()?.textContent).toContain('02:05');
    });

    it('suppresses the collapsed live call pill while SuppressLiveCallPill is true without falling back to the launcher or blocking expand', () => {
        const { fixture, root, active, control, expandRequested, pill, launcher, overlay } = render(false);
        active.next(true);
        fixture.componentRef.setInput('SuppressLiveCallPill', true);
        fixture.detectChanges();

        expect(pill()).toBeNull();
        expect(root.querySelector('.chat-overlay-bubble, .chat-overlay-sliver')).toBeNull();

        // TabControl active overrides suppression so the red "Stop control" safety button remains reachable
        control.State$.next({ Available: true, Enabled: true, Message: '' });
        fixture.detectChanges();
        expect(pill()?.querySelector('.chat-overlay-stop-control')).not.toBeNull();
        control.State$.next({ Available: true, Enabled: false, Message: '' });
        fixture.detectChanges();
        expect(pill()).toBeNull();

        // Expanding the overlay still shows the full call panel while SuppressLiveCallPill is true
        expandRequested.next();
        fixture.detectChanges();
        expect(root.querySelector('.chat-overlay-panel--call')).not.toBeNull();

        // Collapsing back keeps the pill hidden while suppressed, then restores it when unsuppressed
        overlay.Collapse();
        fixture.detectChanges();
        expect(pill()).toBeNull();

        // Expand requests arriving while the overlay itself is hidden (e.g. Chat route) must not latch State='expanded'
        fixture.componentRef.setInput('IsVisible', false);
        fixture.detectChanges();
        expandRequested.next();
        fixture.detectChanges();
        expect(overlay.State).toBe('collapsed');

        fixture.componentRef.setInput('IsVisible', true);
        fixture.componentRef.setInput('SuppressLiveCallPill', false);
        fixture.detectChanges();
        expect(overlay.State).toBe('collapsed');
        expect(pill()).not.toBeNull();
        expect(launcher()).toBeNull();
    });
});
