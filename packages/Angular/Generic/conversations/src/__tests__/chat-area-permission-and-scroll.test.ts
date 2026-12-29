import '@angular/compiler';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Subject } from 'rxjs';
import { PermissionConstrainedError } from '@memberjunction/core';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import type { MJConversationDetailEntity } from '@memberjunction/core-entities';
import { ConversationChatAreaComponent } from '../lib/components/conversation/conversation-chat-area.component';

interface ChatAreaTestAccess {
  messages: MJConversationDetailEntity[];
  conversationManagerAgent: { ID: string; Name?: string; LogoURL?: string; IconClass?: string } | null;
  handoffStepsByRunId: Map<string, Record<string, unknown>>;
  AgentRunsByDetailId: Map<string, Record<string, unknown>>;
  HandoffsByDetailId: Map<string, unknown>;
  destroy$: Subject<void>;
  scrollContainer?: { nativeElement: { scrollTop: number; scrollHeight: number; clientHeight: number } };
  messageListComponent?: { ScrollToMessage?: ReturnType<typeof vi.fn>; ScrollToDateTarget?: ReturnType<typeof vi.fn> };
  windowStore?: { GetSnapshot: ReturnType<typeof vi.fn>; LoadOlder: ReturnType<typeof vi.fn> };
  cdr?: { detectChanges: ReturnType<typeof vi.fn>; markForCheck: ReturnType<typeof vi.fn> };
  agentStateService?: { stopPolling: ReturnType<typeof vi.fn> };
  scrollToBottom: boolean;
  scrollToBottomScheduled: boolean;
  scrollToBottomRafHandle: number | null;
  scrollToBottomSettleHandle: ReturnType<typeof setTimeout> | null;
  scrollToBottomRetryHandle: ReturnType<typeof setTimeout> | null;
  readerAtBottom: boolean;
  bottomFollowSuppressedUntil: number;
  _conversationId: string;
  rebuildHandoffsMap(): void;
  updateAttachmentSupport(): void;
  resolveHandoffAgentMeta(agentId: string): { Name?: string | null; LogoURL?: string | null; IconClass?: string | null } | null;
  scheduleScrollToBottom(reschedule?: boolean): void;
  followTranscript(change: 'load' | 'new' | 'update' | 'stream', message?: MJConversationDetailEntity): void;
  clearTurnTracking(): void;
  stopSendSlotTicker(): void;
}

function createHarness(): {
  component: ConversationChatAreaComponent;
  open: ChatAreaTestAccess;
} {
  const component = Object.create(ConversationChatAreaComponent.prototype) as ConversationChatAreaComponent;
  const open = component as unknown as ChatAreaTestAccess;
  open.messages = [];
  open.conversationManagerAgent = { ID: 'sage-id', Name: 'Sage' };
  open.handoffStepsByRunId = new Map();
  open.AgentRunsByDetailId = new Map();
  open.HandoffsByDetailId = new Map();
  open.destroy$ = new Subject<void>();
  open.scrollToBottom = false;
  open.scrollToBottomScheduled = false;
  open.scrollToBottomRafHandle = null;
  open.scrollToBottomSettleHandle = null;
  open.scrollToBottomRetryHandle = null;
  open.readerAtBottom = true;
  open.bottomFollowSuppressedUntil = 0;
  open._conversationId = 'CONV-1';
  open.cdr = { detectChanges: vi.fn(), markForCheck: vi.fn() };
  open.agentStateService = { stopPolling: vi.fn() };
  open.clearTurnTracking = vi.fn();
  open.stopSendSlotTicker = vi.fn();
  return { component, open };
}

describe('ConversationChatAreaComponent permission resilience & scroll lifecycle (MJ-P1-1, MJ-P1-2)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('PermissionConstrainedError resilience (MJ-P1-1)', () => {
    it('rebuildHandoffsMap falls back to empty presets when AgentConfigurations throws PermissionConstrainedError', () => {
      const { open } = createHarness();
      open.handoffStepsByRunId.set('step-1', {
        ID: 'step-1',
        AgentRunID: 'run-1',
        StepName: 'Handoff',
        StepType: 'Handoff',
        Status: 'Completed',
        OutputData: JSON.stringify({ TargetAgentID: 'target-1' }),
      });
      open.AgentRunsByDetailId.set('detail-1', { ID: 'run-1', ConversationDetailID: 'detail-1' });
      open.messages = [{ ID: 'detail-1', Role: 'AI', AgentID: 'sage-id' } as unknown as MJConversationDetailEntity];

      vi.spyOn(AIEngineBase.Instance, 'ReadableAgents', 'get').mockReturnValue([]);
      vi.spyOn(AIEngineBase.Instance, 'AgentConfigurations', 'get').mockImplementation(() => {
        throw new PermissionConstrainedError('AIEngineBase', ['MJ: AI Agent Configurations']);
      });

      expect(() => open.rebuildHandoffsMap()).not.toThrow();
      expect(open.HandoffsByDetailId).toBeInstanceOf(Map);
    });

    it('updateAttachmentSupport catches PermissionConstrainedError on AgentSupportsAttachments and GetAgentAttachmentLimits', () => {
      const { component, open } = createHarness();
      open.messages = [
        { ID: 'msg-1', Role: 'AI', AgentID: 'other-agent' } as unknown as MJConversationDetailEntity,
      ];
      component.EnableAttachments = true;

      vi.spyOn(AIEngineBase.Instance, 'AgentSupportsAttachments').mockImplementation(() => {
        throw new PermissionConstrainedError('AIEngineBase', ['MJ: AI Models']);
      });
      vi.spyOn(AIEngineBase.Instance, 'GetAgentAttachmentLimits').mockImplementation(() => {
        throw new PermissionConstrainedError('AIEngineBase', ['MJ: AI Models']);
      });

      expect(() => open.updateAttachmentSupport()).not.toThrow();
      expect(component.EnableAttachments).toBe(false);
    });

    it('resolveHandoffAgentMeta falls back to message.Agent when ReadableAgents throws PermissionConstrainedError', () => {
      const { open } = createHarness();
      open.messages = [
        { ID: 'm-1', Role: 'AI', AgentID: 'TARGET-AGENT-1', Agent: 'Research Specialist' } as unknown as MJConversationDetailEntity,
      ];
      vi.spyOn(AIEngineBase.Instance, 'ReadableAgents', 'get').mockImplementation(() => {
        throw new PermissionConstrainedError('AIEngineBase', ['MJ: AI Agents']);
      });

      expect(open.resolveHandoffAgentMeta('target-agent-1')).toEqual({ Name: 'Research Specialist' });
    });
  });

  describe('ResizeObserver, jump suppression, and scroll scheduling (MJ-P1-2)', () => {
    it('message-list.component.css sets :host { display: block; } so ResizeObserver fires on <mj-conversation-message-list>', () => {
      const css = readFileSync(
        resolve(__dirname, '../lib/components/message/message-list.component.css'),
        'utf8'
      );
      expect(css).toMatch(/:host\s*\{[^}]*display:\s*block;/);
    });

    it('OnJumpToMessage and OnDateJumpRequested set readerAtBottom=false, suppress bottom-follow for 1500ms, and cancel scheduled scroll', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-15T12:00:00Z'));

      const { component, open } = createHarness();
      open.messageListComponent = {
        ScrollToMessage: vi.fn(() => true),
        ScrollToDateTarget: vi.fn(() => 'reached'),
      };
      open.windowStore = {
        GetSnapshot: vi.fn(() => ({ Details: [{ ID: 'm-1' }], Cursor: { HasMoreAbove: false } })),
        LoadOlder: vi.fn(),
      };
      vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue({
        CreateSimpleNotification: vi.fn(),
      } as unknown as MJNotificationService);

      // Arm a scheduled scroll before jumping
      open.scrollContainer = { nativeElement: { scrollTop: 100, scrollHeight: 1000, clientHeight: 500 } };
      open.scheduleScrollToBottom(true);
      expect(open.scrollToBottomScheduled).toBe(true);

      await component.OnJumpToMessage('m-1');
      expect(open.readerAtBottom).toBe(false);
      expect(open.scrollToBottom).toBe(false);
      expect(open.scrollToBottomScheduled).toBe(false);
      expect(open.bottomFollowSuppressedUntil).toBeGreaterThanOrEqual(Date.now() + 1400);

      // Reset and verify OnDateJumpRequested behaves identically
      open.readerAtBottom = true;
      open.bottomFollowSuppressedUntil = 0;
      open.scheduleScrollToBottom(true);

      await component.OnDateJumpRequested('yesterday');
      expect(open.readerAtBottom).toBe(false);
      expect(open.scrollToBottom).toBe(false);
      expect(open.scrollToBottomScheduled).toBe(false);
      expect(open.bottomFollowSuppressedUntil).toBeGreaterThanOrEqual(Date.now() + 1400);
    });

    it('100ms settle pass does NOT yank reader back to bottom if reader scrolled away after rAF pass', async () => {
      vi.useFakeTimers();
      let rafCallback: (() => void) | null = null;
      vi.stubGlobal('requestAnimationFrame', (cb: () => void) => {
        rafCallback = cb;
        return 42;
      });
      vi.stubGlobal('cancelAnimationFrame', vi.fn());

      const { open } = createHarness();
      const el = { scrollTop: 0, scrollHeight: 1200, clientHeight: 400 };
      open.scrollContainer = { nativeElement: el };

      open.scheduleScrollToBottom(true);
      expect(rafCallback).not.toBeNull();
      rafCallback!();
      expect(el.scrollTop).toBe(1200);
      expect(open.readerAtBottom).toBe(true);

      // User manually scrolls up during the 100ms window
      el.scrollTop = 200;
      open.readerAtBottom = false;

      await vi.advanceTimersByTimeAsync(110);
      expect(el.scrollTop).toBe(200);
    });

    it('reschedules cleanly on new message during 100ms window and cancels pending timers in ngOnDestroy', async () => {
      vi.useFakeTimers();
      const cancelRaf = vi.fn();
      let nextId = 1;
      vi.stubGlobal('requestAnimationFrame', (_cb: () => void) => nextId++);
      vi.stubGlobal('cancelAnimationFrame', cancelRaf);

      const { component, open } = createHarness();
      const el = { scrollTop: 0, scrollHeight: 0, clientHeight: 400 };
      open.scrollContainer = { nativeElement: el };

      // Schedule first scroll
      open.followTranscript('new', { ID: 'm-1', Role: 'User' } as unknown as MJConversationDetailEntity);
      const firstSettle = open.scrollToBottomSettleHandle;

      // New message arrives 40ms later -> old handles cancelled and fresh timer scheduled
      await vi.advanceTimersByTimeAsync(40);
      open.followTranscript('new', { ID: 'm-2', Role: 'AI' } as unknown as MJConversationDetailEntity);
      expect(cancelRaf).toHaveBeenCalledWith(1);
      expect(open.scrollToBottomSettleHandle).not.toBe(firstSettle);

      // Also arm a ScrollToBottomNow retry (scrollHeight === 0) and destroy component
      component.ScrollToBottomNow(0);
      expect(open.scrollToBottomRetryHandle).not.toBeNull();

      vi.stubGlobal('window', { removeEventListener: vi.fn() });
      component.ngOnDestroy();
      expect(cancelRaf).toHaveBeenCalledWith(2);
      expect(open.scrollToBottomRafHandle).toBeNull();
      expect(open.scrollToBottomSettleHandle).toBeNull();
      expect(open.scrollToBottomRetryHandle).toBeNull();

      // Advancing timers after destroy must not touch scrollTop
      el.scrollHeight = 900;
      await vi.advanceTimersByTimeAsync(500);
      expect(el.scrollTop).toBe(0);
    });
  });
});
