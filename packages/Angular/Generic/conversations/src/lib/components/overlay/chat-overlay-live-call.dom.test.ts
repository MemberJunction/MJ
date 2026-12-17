import { CommonModule } from '@angular/common';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { AgentClientService } from '@memberjunction/ng-agent-client';
import { BehaviorSubject, EMPTY, Subject } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConversationBridgeService, type ConversationSwitchEvent } from '../../services/conversation-bridge.service';
import { RealtimeSessionService } from '../../services/realtime-session.service';
import type { ConversationChatAreaComponent } from '../conversation/conversation-chat-area.component';
import { ChatAgentsOverlayComponent } from './chat-overlay.component';

@Component({
    selector: 'mj-conversation-chat-area',
    standalone: true,
    template: '',
    inputs: [
        'Provider', 'environmentId', 'currentUser', 'conversationId', 'conversation', 'isNewConversation',
        'pendingMessage', 'pendingAttachments', 'pendingMessageConversationId', 'composerDraft',
        'linkedEntityId', 'linkedRecordId', 'overlayMode', 'showExportButton', 'showShareButton',
        'showArtifactIndicator', 'appContext', 'emptyStateGreeting',
    ] satisfies (keyof ConversationChatAreaComponent)[],
})
class StubChatAreaComponent {
    conversationId: string | null = null;
    overlayMode = false;
}

function render(hidden: boolean) {
    const active = new BehaviorSubject(false);
    const handoff = new Subject<ConversationSwitchEvent>();
    const voice = {
        Active$: active.asObservable(),
        get IsActive() { return active.value; },
        get ActiveConversationId() { return active.value ? 'call-conversation' : null; },
        ActiveSessionElapsedMs: 65000,
        SetMinimized: vi.fn(),
    };
    const bridge = {
        SwitchEvent$: handoff,
        ExpandOverlayRequested$: EMPTY,
        ActiveConversationID$: EMPTY,
        NotifyOverlayActive: vi.fn(),
    };
    TestBed.configureTestingModule({
        imports: [CommonModule, StubChatAreaComponent],
        declarations: [ChatAgentsOverlayComponent],
        errorOnUnknownElements: true,
        errorOnUnknownProperties: true,
        providers: [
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
    const pill = () => root.querySelector<HTMLButtonElement>('.chat-overlay-live-call');
    const launcher = () => root.querySelector<HTMLElement>(hidden ? '.chat-overlay-sliver' : '.chat-overlay-bubble');
    return { fixture, root, overlay, active, handoff, voice, pill, launcher };
}

describe('Chat overlay live call control', () => {
    afterEach(() => {
        TestBed.resetTestingModule();
        vi.useRealTimers();
    });

    it.each([true, false])('temporarily replaces the launcher and reopens the same call (hidden=%s)', hidden => {
        const { fixture, root, overlay, active, handoff, voice, pill, launcher } = render(hidden);
        const bottom = launcher()?.style.bottom;
        expect(bottom).toBe('109px');
        active.next(true);
        handoff.next({ Source: 'workspace', Target: 'overlay', ConversationID: 'other-conversation' });
        fixture.detectChanges();
        expect(root.querySelector('.chat-overlay-bubble, .chat-overlay-sliver')).toBeNull();
        expect(pill()?.style.top).toBe('78px');
        expect(pill()?.getAttribute('aria-label')).toBe('Open live call');
        expect(pill()?.textContent).toContain('01:05');
        pill()?.click();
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
});
