import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BehaviorSubject, Subject } from 'rxjs';
import type { EntityInfo, RunViewParams, UserInfo } from '@memberjunction/core';
import { createFakeProvider } from '@memberjunction/ng-test-utils';
import { ConversationEngine } from '@memberjunction/core-entities';
import { SearchService } from '../lib/services/search.service';

// Test search service logic without Angular DI
interface SearchResult {
  conversationId: string;
  conversationName: string;
  matchingMessages: { id: string; text: string; matchIndex: number }[];
  score: number;
}

interface SearchState {
  query: string;
  results: SearchResult[];
  isSearching: boolean;
  totalResults: number;
}

/**
 * Pure logic extraction from SearchService for testing
 */
class TestableSearchLogic {
  private state = new BehaviorSubject<SearchState>({
    query: '',
    results: [],
    isSearching: false,
    totalResults: 0
  });

  get currentState(): SearchState {
    return this.state.value;
  }

  setQuery(query: string): void {
    this.state.next({ ...this.state.value, query });
  }

  setSearching(isSearching: boolean): void {
    this.state.next({ ...this.state.value, isSearching });
  }

  setResults(results: SearchResult[]): void {
    this.state.next({
      ...this.state.value,
      results,
      totalResults: results.length,
      isSearching: false
    });
  }

  clearResults(): void {
    this.state.next({
      ...this.state.value,
      query: '',
      results: [],
      totalResults: 0,
      isSearching: false
    });
  }

  highlightMatch(text: string, query: string): string {
    if (!query || !text) return text;
    const regex = new RegExp(`(${query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
    return text.replace(regex, '<mark>$1</mark>');
  }
}

describe('SearchService logic', () => {
  let service: TestableSearchLogic;

  beforeEach(() => {
    service = new TestableSearchLogic();
  });

  describe('initial state', () => {
    it('should start with empty query', () => {
      expect(service.currentState.query).toBe('');
    });

    it('should start with empty results', () => {
      expect(service.currentState.results).toHaveLength(0);
    });

    it('should not be searching', () => {
      expect(service.currentState.isSearching).toBe(false);
    });
  });

  describe('setQuery', () => {
    it('should update the query', () => {
      service.setQuery('hello');
      expect(service.currentState.query).toBe('hello');
    });
  });

  describe('setSearching', () => {
    it('should update searching state', () => {
      service.setSearching(true);
      expect(service.currentState.isSearching).toBe(true);
    });
  });

  describe('setResults', () => {
    it('should set results and count', () => {
      const results: SearchResult[] = [
        { conversationId: 'c1', conversationName: 'Conv 1', matchingMessages: [], score: 0.9 },
        { conversationId: 'c2', conversationName: 'Conv 2', matchingMessages: [], score: 0.5 }
      ];
      service.setResults(results);
      expect(service.currentState.results).toHaveLength(2);
      expect(service.currentState.totalResults).toBe(2);
      expect(service.currentState.isSearching).toBe(false);
    });
  });

  describe('clearResults', () => {
    it('should reset to empty state', () => {
      service.setQuery('test');
      service.setResults([{ conversationId: 'c1', conversationName: 'C', matchingMessages: [], score: 1 }]);
      service.clearResults();
      expect(service.currentState.query).toBe('');
      expect(service.currentState.results).toHaveLength(0);
      expect(service.currentState.totalResults).toBe(0);
    });
  });

  describe('highlightMatch', () => {
    it('should wrap matched text in mark tags', () => {
      expect(service.highlightMatch('Hello World', 'World')).toBe('Hello <mark>World</mark>');
    });

    it('should be case insensitive', () => {
      expect(service.highlightMatch('Hello World', 'hello')).toBe('<mark>Hello</mark> World');
    });

    it('should handle regex special chars in query', () => {
      expect(service.highlightMatch('Price: $10.00', '$10')).toBe('Price: <mark>$10</mark>.00');
    });

    it('should return text unchanged for empty query', () => {
      expect(service.highlightMatch('Hello', '')).toBe('Hello');
    });

    it('should return text unchanged for empty text', () => {
      expect(service.highlightMatch('', 'test')).toBe('');
    });
  });
});

/**
 * The real SearchService task search: the conversation and message IDs it filters by are read
 * with RunView, never through a subquery over the conversation or message views.
 */
describe('SearchService task search', () => {
  const USER = { ID: 'user-1', Name: 'User One' } as unknown as UserInfo;
  const ENTITIES = {
    'MJ: Tasks': { Name: 'MJ: Tasks', SchemaName: '__mj', BaseView: 'vwTasks' },
    'MJ: Conversations': { Name: 'MJ: Conversations', SchemaName: '__mj', BaseView: 'vwConversations' },
    'MJ: Conversation Details': { Name: 'MJ: Conversation Details', SchemaName: '__mj', BaseView: 'vwConversationDetails' },
  } as unknown as Record<string, EntityInfo>;

  let service: SearchService;
  let queries: RunViewParams[];
  let rows: Record<string, object[]>;

  beforeEach(() => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
    queries = [];
    rows = {};
    service = new SearchService();
    service.Provider = createFakeProvider<object>({
      runViewResults: (params) => {
        queries.push(params);
        return rows[params.EntityName ?? ''] ?? [];
      },
      entityByName: (name) => ENTITIES[name],
    });
    service.setSearchFilter('tasks');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** The ExtraFilter of each query sent for an entity, narrowed to string (`ExtraFilter` is `string | PlatformSQL`). */
  const filtersFor = (entityName: string): string[] =>
    queries.filter((q) => q.EntityName === entityName).map((q) => (typeof q.ExtraFilter === 'string' ? q.ExtraFilter : ''));

  it('searches tasks without a subquery over conversations or their messages', async () => {
    rows['MJ: Conversations'] = [{ ID: 'c1' }];
    rows['MJ: Conversation Details'] = [{ ID: 'd1' }];

    await service.search('plan', 'env-1', USER);

    const allFilters = queries.map((q) => (typeof q.ExtraFilter === 'string' ? q.ExtraFilter : '')).join(' ');
    expect(allFilters).not.toMatch(/vwConversation/i);
    const taskFilter = filtersFor('MJ: Tasks')[0] ?? '';
    expect(taskFilter.startsWith("ParentID IS NULL AND (UserID = 'user-1' OR ConversationDetailID IN ('d1')) AND ")).toBe(true);
    expect(taskFilter).toContain("LOWER(Name) LIKE '%plan%'");
  });

  it('reads the message IDs again on every task search', async () => {
    rows['MJ: Conversations'] = [{ ID: 'c1' }];
    rows['MJ: Conversation Details'] = [{ ID: 'd1' }];

    await service.search('plan', 'env-1', USER);
    rows['MJ: Conversation Details'] = [{ ID: 'd1' }, { ID: 'd2' }];
    await service.search('plan', 'env-1', USER);

    const taskFilters = filtersFor('MJ: Tasks');
    expect(taskFilters).toHaveLength(2);
    expect(taskFilters[1]).toContain("ConversationDetailID IN ('d1','d2')");
  });
});

/**
 * The real SearchService message search: it reads the IDs of the conversations the list shows the
 * user, then filters messages by that ID list, never through a subquery over the conversation view.
 */
describe('SearchService message search', () => {
  const USER = { ID: 'user-1', Name: 'User One' } as unknown as UserInfo;
  const VISIBLE_CONVERSATIONS = "EnvironmentID='env-1' AND (UserID='user-1' OR ID IN ('shared-0')) AND (IsArchived IS NULL OR IsArchived=0) AND ApplicationScope IN ('Global', 'Both')";

  let service: SearchService;
  let queries: RunViewParams[];
  let conversations: { ID: string; UserID: string }[];
  let messages: { ID: string; ConversationID: string; Message: string; __mj_CreatedAt: Date }[];

  /** Conversations a read with this filter returns: the user's and shared ones when the filter names the user, else all. */
  const conversationsFor = (filter: string): object[] =>
    filter.includes("UserID='user-1'")
      ? conversations.filter((c) => c.UserID === 'user-1' || filter.includes(`'${c.ID}'`))
      : conversations;

  /** Messages in the conversations a message filter names, newest first, up to its MaxRows. */
  const messagesFor = (params: RunViewParams): object[] => {
    const filter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
    return messages
      .filter((m) => filter.includes(`'${m.ConversationID}'`))
      .sort((a, b) => b.__mj_CreatedAt.getTime() - a.__mj_CreatedAt.getTime())
      .slice(0, params.MaxRows ?? messages.length);
  };

  beforeEach(() => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
    vi.spyOn(ConversationEngine.Instance, 'GetVisibleConversationsFilter').mockResolvedValue(VISIBLE_CONVERSATIONS);
    queries = [];
    conversations = [];
    messages = [];
    service = new SearchService();
    service.Provider = createFakeProvider<object>({
      runViewResults: (params) => {
        queries.push(params);
        const filter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
        return params.EntityName === 'MJ: Conversations' ? conversationsFor(filter) : messagesFor(params);
      },
    });
    service.setSearchFilter('messages');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const filterText = (params: RunViewParams | undefined): string =>
    typeof params?.ExtraFilter === 'string' ? params.ExtraFilter : '';
  const messageQueries = (): RunViewParams[] => queries.filter((q) => q.EntityName === 'MJ: Conversation Details');

  /** Adds `count` conversations owned by `userId`, each with one message `minutesAgo` apart. */
  const addConversations = (prefix: string, userId: string, count: number): void => {
    for (let i = 0; i < count; i++) {
      const id = `${prefix}-${i}`;
      conversations.push({ ID: id, UserID: userId });
      messages.push({ ID: `m-${id}`, ConversationID: id, Message: 'hello', __mj_CreatedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 0) + i * 60_000) });
    }
  };

  it('reads the conversations the list shows the user, with no subquery over the conversation view', async () => {
    addConversations('c', 'user-1', 2);

    await service.search('hello', 'env-1', USER);

    expect(ConversationEngine.Instance.GetVisibleConversationsFilter).toHaveBeenCalledWith('env-1', USER);
    expect(queries.map((q) => q.EntityName)).toEqual(['MJ: Conversations', 'MJ: Conversation Details']);
    expect(queries[0]).toMatchObject({ ExtraFilter: VISIBLE_CONVERSATIONS, Fields: ['ID', 'UserID'], IgnoreMaxRows: true });
    const messageFilter = filterText(queries[1]);
    expect(messageFilter.startsWith("ConversationID IN ('c-0','c-1') AND LOWER(Message) LIKE '%hello%'")).toBe(true);
    expect(queries.map(filterText).join(' ')).not.toMatch(/vwConversation|SELECT/i);
  });

  it("searches only the user's own and shared conversations in an environment with many others", async () => {
    addConversations('other', 'user-2', 5000);
    addConversations('mine', 'user-1', 2);
    addConversations('shared', 'user-3', 1);

    const results = await service.search('hello', 'env-1', USER);

    expect(messageQueries()).toHaveLength(1);
    expect(filterText(messageQueries()[0]).startsWith("ConversationID IN ('mine-0','mine-1','shared-0') AND ")).toBe(true);
    expect(results.messages.map((r) => r.conversationId).sort()).toEqual(['mine-0', 'mine-1', 'shared-0']);
  });

  it('splits a long conversation list across reads and keeps the newest 100 messages', async () => {
    addConversations('c', 'user-1', 2500);

    const results = await service.search('hello', 'env-1', USER);

    const reads = messageQueries();
    expect(reads).toHaveLength(3);
    expect(reads.map((q) => (filterText(q).match(/'c-\d+'/g) ?? []).length)).toEqual([1000, 1000, 500]);
    expect(results.messages).toHaveLength(100);
    expect(results.messages[0].conversationId).toBe('c-2499');
    expect(results.messages[99].conversationId).toBe('c-2400');
  });

  it('returns the same results as one read when the list fits in a single read', async () => {
    addConversations('c', 'user-1', 150);

    const results = await service.search('hello', 'env-1', USER);

    expect(messageQueries()).toHaveLength(1);
    expect(messageQueries()[0].MaxRows).toBe(100);
    expect(results.messages).toHaveLength(100);
    expect(results.messages[0].conversationId).toBe('c-149');
  });

  it('reads no messages when the user has no conversation in the environment', async () => {
    addConversations('other', 'user-2', 3);

    await service.search('hello', 'env-1', USER);

    expect(queries.map((q) => q.EntityName)).toEqual(['MJ: Conversations']);
  });
});
