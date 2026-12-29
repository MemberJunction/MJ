// Angular components in this package are partial-compiled — load the JIT compiler first
// (same convention as the other component suites in this node test environment).
import '@angular/compiler';
import { describe, it, expect, vi } from 'vitest';
import { ConversationChatAreaComponent } from '../lib/components/conversation/conversation-chat-area.component';

/**
 * MJ#4885: a host turn can finish before OnMessageSent takes the reply row.
 * The completion is already in the streaming service's replay window. Taking the
 * row applies it, so the chat shows the finished reply without loading the
 * conversation again.
 */

const CONV = 'conv-1';

type Open = Record<string, unknown>;

function hostRow(): {
  ID: string;
  ConversationID: string;
  Role: string;
  Status: string;
  Message: string;
  Load: ReturnType<typeof vi.fn>;
} {
  const row = {
    ID: 'reply-1',
    ConversationID: CONV,
    Role: 'AI',
    Status: 'In-Progress',
    Message: 'Starting…',
    Load: vi.fn(async function (this: { Status: string; Message: string }) {
      this.Status = 'Complete';
      this.Message = 'The final reply';
    }),
  };
  return row;
}

function createComponent(recent: { agentRunId: string } | undefined): ConversationChatAreaComponent {
  const component = Object.create(ConversationChatAreaComponent.prototype) as ConversationChatAreaComponent;
  const open = component as unknown as Open;
  open['_conversationId'] = CONV;
  open['isInitialized'] = false;
  open['messages'] = [];
  open['InProgressMessageIds'] = [];
  open['initialDraftSnapshots'] = new Map();
  open['draftStore'] = { ClearDraft: vi.fn(), Flush: vi.fn() };
  open['windowStore'] = { ApplyLocalDetail: vi.fn() };
  open['cdr'] = { detectChanges: vi.fn() };
  open['AgentRunsByDetailId'] = new Map();
  open['activeTasks'] = { getByConversationDetailId: () => undefined };
  open['readerAtBottom'] = true;
  open['ReadReplyFromTop'] = false;
  open['onConversationChanged'] = vi.fn();
  open['ensureCurrentUserInAvatarMap'] = vi.fn(async () => undefined);
  open['loadAttachmentsForMessage'] = vi.fn(async () => undefined);
  open['snapshotArtifactPanelBaseline'] = vi.fn(() => ({}));
  open['reloadArtifactsForMessage'] = vi.fn(async () => undefined);
  open['reloadMessagesForActiveConversation'] = vi.fn(async () => undefined);
  open['decideAndApplyArtifactPanel'] = vi.fn(async () => undefined);
  open['resetComponentState'] = vi.fn();
  open['followTranscript'] = vi.fn();
  open['streamingService'] = {
    GetRecentCompletion: vi.fn(() => recent),
    ClearRecentCompletion: vi.fn(),
  };
  return component;
}

function streaming(component: ConversationChatAreaComponent): {
  GetRecentCompletion: ReturnType<typeof vi.fn>;
  ClearRecentCompletion: ReturnType<typeof vi.fn>;
} {
  return (component as unknown as Open)['streamingService'] as {
    GetRecentCompletion: ReturnType<typeof vi.fn>;
    ClearRecentCompletion: ReturnType<typeof vi.fn>;
  };
}

describe('OnMessageSent applies a completion that landed first (MJ#4885)', () => {
  it('a completion published before the row is taken shows the final reply without reloading the conversation', async () => {
    const message = hostRow();
    const component = createComponent({ agentRunId: 'run-1' });

    await component.OnMessageSent(message as never);

    expect(message.Status).toBe('Complete');
    expect(message.Message).toBe('The final reply');
    expect(component.messages).toEqual([message]);
    expect(message.Load).toHaveBeenCalledTimes(1);
    expect((component as unknown as Open)['onConversationChanged']).not.toHaveBeenCalled();
    expect(streaming(component).ClearRecentCompletion).toHaveBeenCalledWith('reply-1');
    expect((component as unknown as Open)['followTranscript']).toHaveBeenCalledWith('new', message);
  });

  it('a row with no recent completion is followed as an in-progress reply', async () => {
    const message = hostRow();
    const component = createComponent(undefined);

    await component.OnMessageSent(message as never);

    expect(message.Load).not.toHaveBeenCalled();
    expect(message.Status).toBe('In-Progress');
    expect(message.Message).toBe('Starting…');
    expect(component.messages).toEqual([message]);
    expect(component.InProgressMessageIds).toEqual(['reply-1']);
    expect(streaming(component).ClearRecentCompletion).not.toHaveBeenCalled();
    expect((component as unknown as Open)['followTranscript']).toHaveBeenCalledWith('new', message);
  });

  it('replaces the local placeholder ID in InProgressMessageIds when the row adopts the server reply ID', async () => {
    const message = hostRow();
    message.ID = 'local-placeholder-1';
    const component = createComponent(undefined);

    await component.OnMessageSent(message as never);
    expect(component.InProgressMessageIds).toEqual(['local-placeholder-1']);

    message.ID = 'reply-1';
    await component.OnMessageSent(message as never);
    expect(component.InProgressMessageIds).toEqual(['reply-1']);
  });

  it('a completion that also arrives through the live callback is handled once', async () => {
    const message = hostRow();
    const component = createComponent({ agentRunId: 'run-1' });
    const open = component as unknown as {
      handleMessageCompletion(
        row: unknown,
        agentRunId: string,
        conversationId: string
      ): Promise<void>;
    };
    message.Load = vi.fn(async function (this: typeof message) {
      // The completion subscription delivers the same finish while the replay path is in Load.
      await open.handleMessageCompletion(message, 'run-1', CONV);
      this.Status = 'Complete';
      this.Message = 'The final reply';
    });

    await component.OnMessageSent(message as never);
    // And once more, the way the completion subscription calls it after the row is on screen.
    await open.handleMessageCompletion(message, 'run-1', CONV);

    expect(message.Load).toHaveBeenCalledTimes(1);
    expect(message.Status).toBe('Complete');
    expect(message.Message).toBe('The final reply');
    expect(streaming(component).ClearRecentCompletion).toHaveBeenCalledTimes(1);
  });

  it('forgets a completion that stopped because the conversation changed, so the next load applies it', async () => {
    const message = hostRow();
    const component = createComponent(undefined);
    const open = component as unknown as Open & {
      handleMessageCompletion(row: unknown, agentRunId: string, conversationId: string): Promise<void>;
      _conversationId: string;
    };
    let loads = 0;
    message.Load = vi.fn(async function (this: typeof message) {
      loads += 1;
      if (loads === 1) {
        open._conversationId = 'other-conv';
      }
      this.Status = 'Complete';
      this.Message = 'The final reply';
    });

    await open.handleMessageCompletion(message, 'run-1', CONV);

    expect(loads).toBe(1);
    expect((component as unknown as Open)['reloadArtifactsForMessage']).not.toHaveBeenCalled();

    open._conversationId = CONV;
    await open.handleMessageCompletion(message, 'run-1', CONV);

    expect(message.Load).toHaveBeenCalledTimes(2);
    expect((component as unknown as Open)['reloadArtifactsForMessage']).toHaveBeenCalledWith(message.ID, CONV, undefined);
  });

  it('treats a differently cased detail id as the same completion', async () => {
    const message = hostRow();
    const component = createComponent(undefined);
    const open = component as unknown as {
      handleMessageCompletion(row: unknown, agentRunId: string, conversationId: string): Promise<void>;
    };

    await open.handleMessageCompletion(message, 'run-1', CONV);
    message.ID = 'REPLY-1';
    message.Load = vi.fn();
    await open.handleMessageCompletion(message, 'run-1', CONV);

    expect(message.Load).not.toHaveBeenCalled();
  });
});

describe('Window reads for a single completion', () => {
  function makeChat() {
    const component = createComponent(undefined);
    const reply = hostRow();
    const delegated = { ...hostRow(), ID: 'delegated' };
    const placeholder = { ...hostRow(), ID: 'local' };
    const details = [reply, delegated];
    const snapshot = { ConversationID: CONV, Details: details, LoadFailed: false };
    const refresh = vi.fn(async () => undefined);
    const validate = vi.fn(async (id: string) => Boolean(id));
    const peripherals = vi.fn(async () => {
      Object.assign(component, { lastLoadedConversationId: CONV });
    });
    Object.defineProperty(component, 'ProviderToUse', {
      value: { GetEntityObject: async () => ({ Load: validate, ConversationID: CONV }) },
    });
    Reflect.deleteProperty(component, 'reloadArtifactsForMessage');
    Reflect.deleteProperty(component, 'reloadMessagesForActiveConversation');
    Object.assign(component, {
      messages: [reply, placeholder],
      conversationLoadToken: 2,
      viewReloadToken: 4,
      windowStore: { ApplyLocalDetail: vi.fn(), RefreshLatest: refresh, GetSnapshot: () => snapshot },
      loadPeripheralData: peripherals,
      loadHandoffStepsForRunIds: vi.fn(async () => undefined),
      ReconcileNow: vi.fn(async () => undefined),
    });
    const complete = () => component['handleMessageCompletion'](component.messages[0], 'run-1', CONV);
    return { component, snapshot, validate, refresh, peripherals, complete };
  }

  it('uses the artifact window, merges new delegates and keeps local replies', async () => {
    const { component, refresh, validate, peripherals, complete } = makeChat();
    await complete();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(validate).toHaveBeenCalledWith('reply-1');
    expect(peripherals).toHaveBeenCalledTimes(1);
    expect(component.messages.map(row => row.ID)).toEqual(['reply-1', 'delegated', 'local']);
    expect(component.InProgressMessageIds).toEqual(['delegated', 'local']);
    expect(component['windowStore'].ApplyLocalDetail).toHaveBeenCalledTimes(1);
  });

  it('retries a failed window read before merging messages', async () => {
    const { snapshot, refresh, component, complete, peripherals } = makeChat();
    refresh.mockImplementation(async () => {
      snapshot.LoadFailed = refresh.mock.calls.length === 1;
      return undefined;
    });
    await complete();
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(component.messages.map(row => row.ID)).toContain('delegated');
    expect(peripherals).toHaveBeenCalledTimes(1);
  });

  it('accepts a successfully loaded detail without requesting the same row again', async () => {
    const { validate, snapshot, complete, refresh, peripherals } = makeChat();
    snapshot.Details[0].Load.mockResolvedValueOnce(true);
    await complete();
    expect(validate).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(peripherals).toHaveBeenCalledTimes(1);
  });

  it('keeps the completed reply when the retry also fails and the store has an older copy', async () => {
    const { component, refresh, snapshot, complete, peripherals } = makeChat();
    snapshot.Details[0] = hostRow();
    snapshot.LoadFailed = true;
    await complete();
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(peripherals).not.toHaveBeenCalled();
    expect(component.messages[0].Status).toBe('Complete');
    expect(component.messages.map(row => row.ID)).not.toContain('delegated');
  });

  it('does not publish an old attachment response over a new fork', async () => {
    const { component, complete } = makeChat();
    Reflect.deleteProperty(component, 'loadPeripheralData');
    const attachments = new Map();
    const load = vi.fn(async () => {
      Object.assign(component, { viewReloadToken: 5, AttachmentsByDetailId: attachments });
      return new Map([['from-previous-view', []]]);
    });
    const detail = component.messages[0];
    const store = component['windowStore'];
    Object.assign(store, { GetSnapshot: () => ({
      ConversationID: CONV, LoadFailed: false, Details: [detail],
      AgentRunsByDetailId: new Map(), ArtifactsByDetailId: new Map(), RatingsByDetailId: new Map(),
    }) });
    Object.assign(component, {
      ArtifactsByDetailId: new Map(), SystemArtifactsByDetailId: new Map(), RatingsByDetailId: new Map(),
      handoffStepsByRunId: new Map(), AttachmentsByDetailId: new Map(),
      attachmentService: { loadAttachmentsForMessages: load },
      fetchRealtimeSessionMeta: vi.fn(async () => null),
    });
    await complete();
    expect(load).toHaveBeenCalledTimes(1);
    expect(attachments.size).toBe(0);
    expect(component['windowStore'].ApplyLocalDetail).not.toHaveBeenCalled();
  });

  it('discovers an unloaded continuation and refreshes artifacts for all replies once', async () => {
    const { component, refresh, validate, peripherals } = makeChat();
    await component['refreshUnloadedCompletion']('delegated', CONV);
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(validate).toHaveBeenCalledExactlyOnceWith('delegated');
    expect(peripherals).toHaveBeenCalledTimes(1);
    expect(component['followTranscript']).toHaveBeenCalledWith('new', expect.objectContaining({ ID: 'delegated' }));
  });

  it('can recover an unloaded completion from a preceding AI message after a failed tail read', async () => {
    const { snapshot, refresh, component, validate, peripherals } = makeChat();
    refresh.mockImplementation(async () => {
      snapshot.LoadFailed = refresh.mock.calls.length === 2;
      return undefined;
    });
    await component['refreshUnloadedCompletion']('delegated', CONV);
    expect(refresh).toHaveBeenCalledTimes(3);
    expect(validate.mock.calls).toEqual([['delegated'], ['reply-1']]);
    expect(peripherals).toHaveBeenCalledTimes(1);
  });

  it('still reconciles if the completed row is outside the refreshed window', async () => {
    const { component, refresh, validate } = makeChat();
    await component['refreshUnloadedCompletion']('other', CONV);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(validate).not.toHaveBeenCalled();
    expect(component['ReconcileNow']).toHaveBeenCalledWith('completion-for-unloaded-message');
  });

  it.each(['viewReloadToken', 'conversationLoadToken'])('does not reuse a window after a change to %s', async key => {
    const { component, refresh, complete } = makeChat();
    refresh.mockImplementationOnce(async () => {
      Object.assign(component, { [key]: 5 });
      return undefined;
    });
    await complete();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(component['windowStore'].ApplyLocalDetail).not.toHaveBeenCalled();
    expect(component['decideAndApplyArtifactPanel']).not.toHaveBeenCalled();
    expect(component['handledCompletionIds']?.size).toBe(0);
  });
});
