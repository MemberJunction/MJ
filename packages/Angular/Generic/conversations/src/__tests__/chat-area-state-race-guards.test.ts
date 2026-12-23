import '@angular/compiler';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunView, UserInfo } from '@memberjunction/core';
import { MJConversationDetailEntity } from '@memberjunction/core-entities';
import { ConversationChatAreaComponent } from '../lib/components/conversation/conversation-chat-area.component';

const CONV_A = 'aaaa0000-0000-4000-8000-00000000000a';
const CONV_B = 'bbbb0000-0000-4000-8000-00000000000b';
const TEST_USER = { ID: '11111111-1111-4111-8111-111111111111', Name: 'Tester' } as UserInfo;

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeDetail(id: string, conversationId: string, overrides: Record<string, unknown> = {}): MJConversationDetailEntity {
  return {
    ID: id,
    ConversationID: conversationId,
    Role: 'AI',
    Status: 'Complete',
    Message: `Message ${id}`,
    Sequence: 1,
    AgentSessionID: null,
    AgentID: null,
    __mj_CreatedAt: new Date('2026-10-01T10:00:00Z'),
    ...overrides,
  } as unknown as MJConversationDetailEntity;
}

function makeSnapshot(conversationId: string, details: MJConversationDetailEntity[], runMapEntries: Array<[string, { ID: string; Status?: string }]> = []) {
  return {
    ConversationID: conversationId,
    Details: details,
    Cursor: { OldestSequence: 1, NewestSequence: details.length, HasMoreAbove: true },
    PinnedDetails: [],
    PinnedTotalCount: 0,
    AgentRunsByDetailId: new Map(runMapEntries),
    UserAvatars: new Map(),
    RatingsByDetailId: new Map(),
    ArtifactsByDetailId: new Map(),
    IsLoadingLatest: false,
    IsLoadingOlder: false,
    LoadFailed: false,
  };
}

function createChatAreaHarness(conversationId: string = CONV_A) {
  const component = Object.create(ConversationChatAreaComponent.prototype) as ConversationChatAreaComponent;
  const open = component as unknown as Record<string, unknown>;

  Object.assign(open, {
    _conversationId: conversationId,
    currentUser: TEST_USER,
    CurrentUser: TEST_USER,
    disposed: false,
    destroy$: new Subject<void>(),
    conversationLoadToken: 1,
    viewReloadToken: 0,
    lastLoadedConversationId: null,
    artifactMapConversationId: null,
    artifactMapGeneration: 0,
    hadActiveAgents: false,
    messages: [],
    agentRunsByDetailId: new Map(),
    artifactsByDetailId: new Map(),
    systemArtifactsByDetailId: new Map(),
    ratingsByDetailId: new Map(),
    attachmentsByDetailId: new Map(),
    handoffStepsByRunId: new Map(),
    handoffsByDetailId: new Map(),
    realtimeSessionMetaMap: new Map(),
    cdr: { detectChanges: vi.fn(), markForCheck: vi.fn() },
    calculateUniqueArtifactCount: () => 0,
    updateArtifactCountDisplay: () => undefined,
    fetchRealtimeSessionMeta: vi.fn(async () => new Map()),
    loadHandoffStepsForRunIds: vi.fn(async () => undefined),
    rebuildHandoffsMap: vi.fn(),
    attachmentService: {
      loadAttachmentsForMessages: vi.fn(async () => new Map()),
    },
    activeTasks: {
      getByConversationDetailId: vi.fn(() => undefined),
      remove: vi.fn(),
    },
    engine: {
      GetAgentRunForDetail: vi.fn(() => undefined),
    },
  });

  return { component, open };
}

describe('ConversationChatAreaComponent state & view race guards', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rebuilds peripheral maps on A -> B (aborted before attachments resolve) -> A instead of skipping loadPeripheralData', async () => {
    const { component, open } = createChatAreaHarness(CONV_A);
    const detailA = makeDetail('det-A', CONV_A);
    const detailB = makeDetail('det-B', CONV_B);
    const snapA = makeSnapshot(CONV_A, [detailA], [['det-A', { ID: 'run-A' }]]);
    const snapB = makeSnapshot(CONV_B, [detailB], [['det-B', { ID: 'run-B' }]]);

    const bAttachmentsGate = createDeferred<Map<string, unknown[]>>();
    const loadAttachments = vi.fn(async (ids: string[]) => {
      if (ids.includes('det-B')) {
        return bAttachmentsGate.promise;
      }
      return new Map([['det-A', [{ ID: 'att-A' }]]]);
    });
    open['attachmentService'] = { loadAttachmentsForMessages: loadAttachments };

    const loadPeripheralData = open['loadPeripheralData'] as (
      id: string,
      snapshot: unknown,
      loadToken?: number,
    ) => Promise<void>;

    // 1. Load peripherals for Conversation A
    await loadPeripheralData.call(component, CONV_A, snapA, 1);
    expect(component.AgentRunsByDetailId.get('det-A')?.ID).toBe('run-A');
    expect(open['lastLoadedConversationId']).toBe(CONV_A);

    // 2. Switch to Conversation B and start loading B's peripherals (clears maps, suspends at attachments)
    open['_conversationId'] = CONV_B;
    open['conversationLoadToken'] = 2;
    const loadBPromise = loadPeripheralData.call(component, CONV_B, snapB, 2);
    await Promise.resolve();

    // 3. Before B finishes, switch BACK to Conversation A and run loadPeripheralData for A
    open['_conversationId'] = CONV_A;
    open['conversationLoadToken'] = 3;
    await loadPeripheralData.call(component, CONV_A, snapA, 3);

    // Release aborted B load to verify it also cannot overwrite A
    bAttachmentsGate.resolve(new Map([['det-B', [{ ID: 'att-B' }]]]));
    await loadBPromise;

    // Conversation A's peripherals MUST be populated (not empty or stale from B)
    expect(component.AgentRunsByDetailId.get('det-A')?.ID).toBe('run-A');
    expect(component.AgentRunsByDetailId.has('det-B')).toBe(false);
    expect(component.AttachmentsByDetailId.get('det-A')).toHaveLength(1);
    expect(open['lastLoadedConversationId']).toBe(CONV_A);
  });

  it('discards stale Main older-message paging when user switches Main -> Fork mid-flight', async () => {
    const { component, open } = createChatAreaHarness(CONV_A);
    const mainOld = makeDetail('main-old', CONV_A, { Sequence: 1 });
    const mainCurrent = makeDetail('main-cur', CONV_A, { Sequence: 2 });
    const forkMsg = makeDetail('fork-1', CONV_A, { Sequence: 3, BranchID: 'branch-1' });

    const loadOlderGate = createDeferred<void>();
    const mainSnapshotAfterPage = makeSnapshot(CONV_A, [mainOld, mainCurrent], [['main-old', { ID: 'run-main-old' }]]);
    open['messages'] = [mainCurrent];
    open['windowStore'] = {
      LoadOlder: vi.fn(() => loadOlderGate.promise),
      GetSnapshot: vi.fn(() => mainSnapshotAfterPage),
    };

    // Start paging on Main (viewReloadToken = 0)
    const pagingPromise = component.OnOlderMessagesRequested();
    await Promise.resolve();

    // User switches Main -> Fork (viewReloadToken increments to 1, transcript now shows Fork)
    open['viewReloadToken'] = 1;
    open['messages'] = [forkMsg];

    // Main's LoadOlder finishes late
    loadOlderGate.resolve();
    await pagingPromise;

    // Fork's transcript and maps must NOT be overwritten by Main's stale paging result
    expect(component.messages.map(m => m.ID)).toEqual(['fork-1']);
    expect(component.AgentRunsByDetailId.has('main-old')).toBe(false);
  });

  it('discards stale refreshAfterPaging merge when user switches Main -> Fork while paging peripherals are awaiting', async () => {
    const { component, open } = createChatAreaHarness(CONV_A);
    const mainOld = makeDetail('main-old', CONV_A, { Sequence: 1 });
    const mainCurrent = makeDetail('main-cur', CONV_A, { Sequence: 2 });
    const forkMsg = makeDetail('fork-1', CONV_A, { Sequence: 3, BranchID: 'branch-1' });

    const attGate = createDeferred<Map<string, unknown[]>>();
    open['messages'] = [mainCurrent];
    open['windowStore'] = {
      GetSnapshot: vi.fn(() => makeSnapshot(CONV_A, [mainOld, mainCurrent], [['main-old', { ID: 'run-main-old' }]])),
    };
    open['attachmentService'] = {
      loadAttachmentsForMessages: vi.fn(() => attGate.promise),
    };

    const refreshAfterPaging = open['refreshAfterPaging'] as (id: string) => Promise<void>;
    const mergePromise = refreshAfterPaging.call(component, CONV_A);
    await Promise.resolve();

    // User switches Main -> Fork mid-merge
    open['viewReloadToken'] = 1;
    open['messages'] = [forkMsg];

    attGate.resolve(new Map([['main-old', [{ ID: 'att-main' }]]]));
    await mergePromise;

    expect(component.messages.map(m => m.ID)).toEqual(['fork-1']);
    expect(component.AttachmentsByDetailId.has('main-old')).toBe(false);
  });

  it('discards stale Main reconcile pass when user switches Main -> Fork mid-flight', async () => {
    const { component, open } = createChatAreaHarness(CONV_A);
    const mainInProgress = makeDetail('main-ip', CONV_A, { Status: 'In-Progress', Role: 'AI' });
    const forkMsg = makeDetail('fork-1', CONV_A, { Status: 'Complete', BranchID: 'branch-1' });

    const refreshGate = createDeferred<void>();
    open['messages'] = [mainInProgress];
    open['windowStore'] = {
      RefreshLatest: vi.fn(() => refreshGate.promise),
      GetSnapshot: vi.fn(() => makeSnapshot(CONV_A, [mainInProgress])),
    };
    const refreshRunsSpy = vi.fn(async () => undefined);
    const detectSpy = vi.fn(async () => undefined);
    open['refreshAgentRunsForInProgress'] = refreshRunsSpy;
    open['detectAndReconcileAgentRuns'] = detectSpy;

    // Start transport-reconnect reconcile on Main (viewReloadToken = 0)
    const reconcilePromise = component.ReconcileNow('socket-reconnected');
    await Promise.resolve();

    // User switches Main -> Fork before RefreshLatest resolves
    open['viewReloadToken'] = 1;
    open['messages'] = [forkMsg];

    refreshGate.resolve();
    await reconcilePromise;

    // Fork's transcript must NOT be replaced with Main's window, and reconcile must stop
    expect(component.messages.map(m => m.ID)).toEqual(['fork-1']);
    expect(refreshRunsSpy).not.toHaveBeenCalled();
    expect(detectSpy).not.toHaveBeenCalled();
  });

  it('discards stale activeAgents$ completion refresh when user switches Main -> Fork mid-flight', async () => {
    const { component, open } = createChatAreaHarness(CONV_A);
    const mainMsg = makeDetail('main-1', CONV_A, { Status: 'In-Progress' });
    const forkMsg = makeDetail('fork-1', CONV_A, { Status: 'Complete', BranchID: 'branch-1' });
    const refreshGate = createDeferred<void>();
    const activeAgents$ = new Subject<Array<{ run: { ConversationID: string } }>>();

    // Minimal stubs so ngOnInit reaches and attaches the activeAgents$ subscription
    const origWindow = (globalThis as Record<string, unknown>)['window'];
    (globalThis as Record<string, unknown>)['window'] = {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    try {
      Object.assign(open, {
        RealtimeSession: {
          SessionStarted$: new Subject(),
          SessionEnded$: new Subject(),
          Active$: new Subject(),
          Captions$: new Subject(),
        },
        agentClientService: {
          ToolRequested$: new Subject(),
          ToolExecuted$: new Subject(),
        },
        bridge: { SwitchEvent$: new Subject() },
        streamingService: { completionEvents$: new Subject() },
        livenessDom: { Start: vi.fn(), Stop: vi.fn() },
        agentStateService: { activeAgents$ },
        conversationAgentService: {},
        artifactPermissionService: {},
        analyzeArtifactService: {},
        uiCommandHandler: { actionableCommandRequested: new Subject() },
        prepareChat: vi.fn(async () => undefined),
        loadArtifactPaneWidth: vi.fn(),
        onConversationChanged: vi.fn(async () => undefined),
        messages: [mainMsg],
        windowStore: {
          RefreshLatest: vi.fn(() => refreshGate.promise),
          GetSnapshot: vi.fn(() => makeSnapshot(CONV_A, [mainMsg])),
        },
      });

      await component.ngOnInit();

      // Emit active agent on Main -> sets hadActiveAgents = true
      activeAgents$.next([{ run: { ConversationID: CONV_A } }]);
      await Promise.resolve();

      // Emit empty agents -> triggers RefreshLatest on Main (viewReloadToken = 0)
      activeAgents$.next([]);
      await Promise.resolve();

      // User switches Main -> Fork while RefreshLatest is in flight
      open['viewReloadToken'] = 1;
      open['messages'] = [forkMsg];

      refreshGate.resolve();
      for (let i = 0; i < 6; i++) await Promise.resolve();

      expect(component.messages.map(m => m.ID)).toEqual(['fork-1']);
    } finally {
      (open['destroy$'] as Subject<void>).next();
      (open['destroy$'] as Subject<void>).complete();
      (globalThis as Record<string, unknown>)['window'] = origWindow;
    }
  });

  it('deduplicates messages case-insensitively by UUID in reloadMessagesForActiveConversation', async () => {
    const { component, open } = createChatAreaHarness(CONV_A);
    const lowerId = 'cccc1111-1111-4111-8111-111111111111';
    const upperId = lowerId.toUpperCase();

    const clientMsg = makeDetail(lowerId, CONV_A, { Message: 'client-side', AgentID: 'agent-1' });
    const serverMsg = makeDetail(upperId, CONV_A, { Message: 'server-refreshed', AgentID: 'agent-1' });

    const getAgentRunSpy = vi.fn(() => ({ ID: 'run-1' }));
    open['messages'] = [clientMsg];
    open['engine'] = { GetAgentRunForDetail: getAgentRunSpy };
    open['windowStore'] = {
      RefreshLatest: vi.fn(async () => undefined),
      GetSnapshot: vi.fn(() => makeSnapshot(CONV_A, [serverMsg])),
    };

    const reloadMessages = open['reloadMessagesForActiveConversation'] as (
      conversationId: string,
      completion?: 'refresh' | 'refreshed' | 'retry',
    ) => Promise<void>;

    await reloadMessages.call(component, CONV_A, 'refreshed');

    // Must NOT duplicate the message because of UUID case difference
    expect(component.messages).toHaveLength(1);
    expect(component.messages[0].Message).toBe('server-refreshed');
    // Must NOT misclassify the already-present message as newly discovered
    expect(getAgentRunSpy).not.toHaveBeenCalled();
  });
});
