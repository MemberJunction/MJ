import { Injectable } from '@angular/core';
import { BehaviorSubject, Observable, Subject, of } from 'rxjs';
import { debounceTime, distinctUntilChanged, switchMap, map } from 'rxjs/operators';
import {
  MJConversationEntity,
  MJConversationDetailEntity,
  MJConversationArtifactEntity,
  MJCollectionEntity,
  MJCollectionArtifactEntity,
  MJTaskEntity,
  MJArtifactEntity,
  ConversationEngine
} from '@memberjunction/core-entities';
import { RunView, RunViewParams, UserInfo, Metadata, IMetadataProvider } from '@memberjunction/core';
import { EscapeSQLString } from '@memberjunction/global';
import { BuildConversationTasksFilter } from './conversation-tasks-filter';

/** Most message results one search returns. */
const MESSAGE_SEARCH_MAX_RESULTS = 100;
/** Most conversation IDs one message read filters by; larger lists are split across reads. */
const MESSAGE_SEARCH_CONVERSATION_BATCH = 1000;

/**
 * Types of searchable content
 */
export type SearchResultType = 'conversation' | 'message' | 'artifact' | 'collection' | 'task';

/**
 * Filter options for search
 */
export type SearchFilter = 'all' | 'conversations' | 'messages' | 'artifacts' | 'collections' | 'tasks';

/**
 * Unified search result
 */
export interface SearchResult {
  id: string;
  type: SearchResultType;
  title: string;
  preview: string;
  matchedText?: string;
  conversationId?: string;
  conversationName?: string;
  artifactType?: string;
  collectionId?: string;
  collectionName?: string;
  createdAt: Date;
  relevanceScore: number;
}

/**
 * Search results grouped by type
 */
export interface GroupedSearchResults {
  conversations: SearchResult[];
  messages: SearchResult[];
  artifacts: SearchResult[];
  collections: SearchResult[];
  tasks: SearchResult[];
  total: number;
}

/**
 * Date range filter
 */
export interface DateRange {
  start: Date | null;
  end: Date | null;
}

/**
 * Service for searching across conversations, messages, and artifacts
 * Provides debounced search with result ranking and filtering
 */
/**
 * NOTE ON `LIKE` ESCAPING
 *
 * The predicates below interpolate the user's query into `LIKE '%…%'` via `EscapeSQLString`, which
 * neutralises quotes but NOT LIKE metacharacters — `%`, `_` and `[` in a search term are still
 * treated as wildcards rather than literal text. That is this service's long-standing search
 * behaviour, so it is left as-is deliberately; changing it would change what users' searches match.
 * If literal matching is wanted, escape the metacharacters and append `ESCAPE '\\'` (see
 * `escapeLikeValue()` in `@memberjunction/core`, `generic/runQuerySQLFilterImplementations.ts`).
 */
@Injectable({
  providedIn: 'root'
})
export class SearchService {
  private _searchQuery$ = new Subject<string>();
  private _searchFilter$ = new BehaviorSubject<SearchFilter>('all');
  private _dateRange$ = new BehaviorSubject<DateRange>({ start: null, end: null });
  private _isSearching$ = new BehaviorSubject<boolean>(false);
  private _searchResults$ = new BehaviorSubject<GroupedSearchResults>({
    conversations: [],
    messages: [],
    artifacts: [],
    collections: [],
    tasks: [],
    total: 0
  });

  // Recent searches stored in memory (could be persisted to localStorage)
  private recentSearches: string[] = [];
  private readonly MAX_RECENT_SEARCHES = 10;

  // Public observables
  public readonly searchQuery$ = this._searchQuery$.asObservable();
  public readonly searchFilter$ = this._searchFilter$.asObservable();
  public readonly dateRange$ = this._dateRange$.asObservable();
  public readonly isSearching$ = this._isSearching$.asObservable();
  public readonly searchResults$ = this._searchResults$.asObservable();

  private _provider: IMetadataProvider | null = null;

  constructor() {
    this.initializeSearch();
    this.loadRecentSearches();
  }

  /**
   * Set the metadata provider this service should use. When unset, falls back to Metadata.Provider.
   */
  public set Provider(value: IMetadataProvider | null) {
      this._provider = value;
  }

  public get Provider(): IMetadataProvider {
      return this._provider ?? Metadata.Provider;
  }

  /**
   * Initialize debounced search
   */
  private initializeSearch(): void {
    this._searchQuery$.pipe(
      debounceTime(300),
      distinctUntilChanged()
    ).subscribe(query => {
      if (query && query.trim().length > 0) {
        this.addToRecentSearches(query);
      }
    });
  }

  /**
   * Search across all content types
   */
  public async search(
    query: string,
    environmentId: string,
    currentUser: UserInfo
  ): Promise<GroupedSearchResults> {
    if (!query || query.trim().length === 0) {
      const emptyResults: GroupedSearchResults = {
        conversations: [],
        messages: [],
        artifacts: [],
        collections: [],
        tasks: [],
        total: 0
      };
      this._searchResults$.next(emptyResults);
      return emptyResults;
    }

    this._isSearching$.next(true);
    this._searchQuery$.next(query);

    try {
      const filter = this._searchFilter$.value;
      const dateRange = this._dateRange$.value;

      // Search based on active filter
      const [conversations, messages, artifacts, collections, tasks] = await Promise.all([
        filter === 'all' || filter === 'conversations'
          ? this.searchConversations(query, environmentId, currentUser, dateRange)
          : Promise.resolve([]),
        filter === 'all' || filter === 'messages'
          ? this.searchMessages(query, environmentId, currentUser, dateRange)
          : Promise.resolve([]),
        filter === 'all' || filter === 'artifacts'
          ? this.searchArtifacts(query, environmentId, currentUser, dateRange)
          : Promise.resolve([]),
        filter === 'all' || filter === 'collections'
          ? this.searchCollections(query, environmentId, currentUser, dateRange)
          : Promise.resolve([]),
        filter === 'all' || filter === 'tasks'
          ? this.searchTasks(query, environmentId, currentUser, dateRange)
          : Promise.resolve([])
      ]);

      const results: GroupedSearchResults = {
        conversations,
        messages,
        artifacts,
        collections,
        tasks,
        total: conversations.length + messages.length + artifacts.length + collections.length + tasks.length
      };

      this._searchResults$.next(results);
      return results;
    } finally {
      this._isSearching$.next(false);
    }
  }

  /**
   * Search conversations by name and description
   */
  private async searchConversations(
    query: string,
    environmentId: string,
    currentUser: UserInfo,
    dateRange: DateRange
  ): Promise<SearchResult[]> {
    const rv = RunView.FromMetadataProvider(this.Provider);
    const lowerQuery = query.toLowerCase();

    let filter = `EnvironmentID='${environmentId}' AND (IsArchived IS NULL OR IsArchived=0)`;
    filter += ` AND (LOWER(Name) LIKE '%${EscapeSQLString(lowerQuery)}%' OR LOWER(Description) LIKE '%${EscapeSQLString(lowerQuery)}%')`;

    if (dateRange.start) {
      filter += ` AND __mj_CreatedAt >= '${dateRange.start.toISOString()}'`;
    }
    if (dateRange.end) {
      filter += ` AND __mj_CreatedAt <= '${dateRange.end.toISOString()}'`;
    }

    const result = await rv.RunView<MJConversationEntity>(
      {
        EntityName: 'MJ: Conversations',
        ExtraFilter: filter,
        OrderBy: '__mj_UpdatedAt DESC',
        MaxRows: 100,
        ResultType: 'entity_object'
      },
      currentUser
    );

    if (!result.Success || !result.Results) {
      console.error('Failed to search conversations:', result.ErrorMessage);
      return [];
    }

    return result.Results.map(conv => this.mapConversationToSearchResult(conv, query));
  }

  /**
   * Search message content
   */
  private async searchMessages(
    query: string,
    environmentId: string,
    currentUser: UserInfo,
    dateRange: DateRange
  ): Promise<SearchResult[]> {
    const conversationIds = await this.getVisibleConversationIds(environmentId, currentUser);
    if (conversationIds.length === 0) {
      return [];
    }

    const rv = RunView.FromMetadataProvider(this.Provider);
    const lowerQuery = query.toLowerCase();

    let messageFilter = ` AND LOWER(Message) LIKE '%${EscapeSQLString(lowerQuery)}%'`;
    messageFilter += ` AND (HiddenToUser IS NULL OR HiddenToUser=0)`;
    if (dateRange.start) {
      messageFilter += ` AND __mj_CreatedAt >= '${dateRange.start.toISOString()}'`;
    }
    if (dateRange.end) {
      messageFilter += ` AND __mj_CreatedAt <= '${dateRange.end.toISOString()}'`;
    }

    // The IDs come from a separate query so this filter names only Conversation Details
    // columns, which every provider can quote. They go out in batches so each filter stays small.
    const batches: RunViewParams[] = [];
    for (let i = 0; i < conversationIds.length; i += MESSAGE_SEARCH_CONVERSATION_BATCH) {
      const batch = conversationIds.slice(i, i + MESSAGE_SEARCH_CONVERSATION_BATCH);
      batches.push({
        EntityName: 'MJ: Conversation Details',
        ExtraFilter: `ConversationID IN (${batch.map(id => `'${id}'`).join(',')})${messageFilter}`,
        OrderBy: '__mj_CreatedAt DESC',
        MaxRows: MESSAGE_SEARCH_MAX_RESULTS,
        ResultType: 'entity_object'
      });
    }

    const results = await rv.RunViews(batches, currentUser);
    const failed = results.find(r => !r.Success || !r.Results);
    if (failed) {
      console.error('Failed to search messages:', failed.ErrorMessage);
      return [];
    }

    const messages = results.flatMap(r => r.Results as MJConversationDetailEntity[]);
    return messages
      .sort((a, b) => new Date(b.__mj_CreatedAt).getTime() - new Date(a.__mj_CreatedAt).getTime())
      .slice(0, MESSAGE_SEARCH_MAX_RESULTS)
      .map(msg => this.mapMessageToSearchResult(msg, query));
  }

  /**
   * IDs of every conversation the conversation list shows the user. Not capped, so older
   * conversations stay searchable.
   */
  private async getVisibleConversationIds(environmentId: string, currentUser: UserInfo): Promise<string[]> {
    const rv = RunView.FromMetadataProvider(this.Provider);
    const result = await rv.RunView<Pick<MJConversationEntity, 'ID' | 'UserID'>>(
      {
        EntityName: 'MJ: Conversations',
        ExtraFilter: await ConversationEngine.Instance.GetVisibleConversationsFilter(environmentId, currentUser),
        Fields: ['ID', 'UserID'],
        IgnoreMaxRows: true,
        ResultType: 'simple'
      },
      currentUser
    );

    if (!result.Success || !result.Results) {
      console.error('Failed to load conversations to search messages in:', result.ErrorMessage);
      return [];
    }
    return result.Results.map(c => c.ID);
  }

  /**
   * Search artifacts by name and description
   * Includes artifacts from both conversations and collections
   */
  private async searchArtifacts(
    query: string,
    environmentId: string,
    currentUser: UserInfo,
    dateRange: DateRange
  ): Promise<SearchResult[]> {
    const rv = RunView.FromMetadataProvider(this.Provider);
    const lowerQuery = query.toLowerCase();

    // Search artifacts directly by name and description
    let filter = `EnvironmentID='${environmentId}'`;
    filter += ` AND (LOWER(Name) LIKE '%${EscapeSQLString(lowerQuery)}%' OR LOWER(Description) LIKE '%${EscapeSQLString(lowerQuery)}%')`;

    if (dateRange.start) {
      filter += ` AND __mj_CreatedAt >= '${dateRange.start.toISOString()}'`;
    }
    if (dateRange.end) {
      filter += ` AND __mj_CreatedAt <= '${dateRange.end.toISOString()}'`;
    }

    const result = await rv.RunView<MJArtifactEntity>(
      {
        EntityName: 'MJ: Artifacts',
        ExtraFilter: `${filter} AND (Visibility IS NULL OR Visibility='Always')`,
        OrderBy: '__mj_UpdatedAt DESC',
        MaxRows: 100,
        ResultType: 'entity_object'
      },
      currentUser
    );

    if (!result.Success || !result.Results) {
      console.error('Failed to search artifacts:', result.ErrorMessage);
      return [];
    }

    const searchResults: SearchResult[] = [];

    // For each artifact, check if it's in a collection for context
    for (const artifact of result.Results) {
      // Check for collection associations
      const collResult = await rv.RunView<MJCollectionArtifactEntity>(
        {
          EntityName: 'MJ: Collection Artifacts',
          ExtraFilter: `ArtifactVersionID IN (
            SELECT ID FROM [__mj].[vwArtifactVersions] WHERE ArtifactID='${artifact.ID}'
          )`,
          MaxRows: 1,
          ResultType: 'entity_object'
        },
        currentUser
      );

      if (collResult.Success && collResult.Results && collResult.Results.length > 0) {
        const collArtifact = collResult.Results[0];
        searchResults.push(
          this.mapArtifactToSearchResult(
            artifact,
            query,
            collArtifact.CollectionID,
            collArtifact.Collection
          )
        );
      } else {
        // No collection association
        searchResults.push(this.mapArtifactToSearchResult(artifact, query));
      }
    }

    return searchResults;
  }

  /**
   * Search collections by name and description
   * Includes both owned collections and shared collections user has access to
   */
  private async searchCollections(
    query: string,
    environmentId: string,
    currentUser: UserInfo,
    dateRange: DateRange
  ): Promise<SearchResult[]> {
    const rv = RunView.FromMetadataProvider(this.Provider);
    const lowerQuery = query.toLowerCase();

    const ownerFilter = `OwnerID='${currentUser.ID}'`;
    const permissionSubquery = `ID IN (
      SELECT CollectionID
      FROM [__mj].[vwCollectionPermissions]
      WHERE UserID='${currentUser.ID}'
    )`;

    let filter = `EnvironmentID='${environmentId}'`;
    filter += ` AND (OwnerID IS NULL OR ${ownerFilter} OR ${permissionSubquery})`;
    filter += ` AND (LOWER(Name) LIKE '%${EscapeSQLString(lowerQuery)}%' OR LOWER(Description) LIKE '%${EscapeSQLString(lowerQuery)}%')`;

    if (dateRange.start) {
      filter += ` AND __mj_CreatedAt >= '${dateRange.start.toISOString()}'`;
    }
    if (dateRange.end) {
      filter += ` AND __mj_CreatedAt <= '${dateRange.end.toISOString()}'`;
    }

    const result = await rv.RunView<MJCollectionEntity>(
      {
        EntityName: 'MJ: Collections',
        ExtraFilter: filter,
        OrderBy: '__mj_UpdatedAt DESC',
        MaxRows: 100,
        ResultType: 'entity_object'
      },
      currentUser
    );

    if (!result.Success || !result.Results) {
      console.error('Failed to search collections:', result.ErrorMessage);
      return [];
    }

    return result.Results.map(coll => this.mapCollectionToSearchResult(coll, query));
  }

  /**
   * Search tasks by name, description, and notes
   * Only includes tasks in conversations user has access to
   */
  private async searchTasks(
    query: string,
    environmentId: string,
    currentUser: UserInfo,
    dateRange: DateRange
  ): Promise<SearchResult[]> {
    const rv = RunView.FromMetadataProvider(this.Provider);
    const lowerQuery = query.toLowerCase();

    // The same tasks the conversation workspace's tasks view shows.
    let filter = await BuildConversationTasksFilter(this.Provider, currentUser);

    filter += ` AND (LOWER(Name) LIKE '%${EscapeSQLString(lowerQuery)}%' OR LOWER(Description) LIKE '%${EscapeSQLString(lowerQuery)}%')`;

    if (dateRange.start) {
      filter += ` AND __mj_CreatedAt >= '${dateRange.start.toISOString()}'`;
    }
    if (dateRange.end) {
      filter += ` AND __mj_CreatedAt <= '${dateRange.end.toISOString()}'`;
    }

    const result = await rv.RunView<MJTaskEntity>(
      {
        EntityName: 'MJ: Tasks',
        ExtraFilter: filter,
        OrderBy: '__mj_UpdatedAt DESC',
        MaxRows: 100,
        ResultType: 'entity_object'
      },
      currentUser
    );

    if (!result.Success || !result.Results) {
      console.error('Failed to search tasks:', result.ErrorMessage);
      return [];
    }

    return result.Results.map(task => this.mapTaskToSearchResult(task, query));
  }

  /**
   * Map conversation entity to search result
   */
  private mapConversationToSearchResult(conversation: MJConversationEntity, query: string): SearchResult {
    const lowerQuery = query.toLowerCase();
    const name = conversation.Name || 'Untitled Conversation';
    const description = conversation.Description || '';

    // Calculate relevance score
    let score = 0;
    if (name.toLowerCase().includes(lowerQuery)) score += 10;
    if (description.toLowerCase().includes(lowerQuery)) score += 5;

    // Find matched text
    const matchedText = this.extractMatchContext(
      name.toLowerCase().includes(lowerQuery) ? name : description,
      query
    );

    return {
      id: conversation.ID,
      type: 'conversation',
      title: name,
      preview: description || 'No description',
      matchedText,
      conversationId: conversation.ID,
      conversationName: name,
      createdAt: conversation.__mj_CreatedAt,
      relevanceScore: score
    };
  }

  /**
   * Map message entity to search result
   */
  private mapMessageToSearchResult(message: MJConversationDetailEntity, query: string): SearchResult {
    const messageText = message.Message || '';
    const matchedText = this.extractMatchContext(messageText, query);

    return {
      id: message.ID,
      type: 'message',
      title: `Message in ${message.Conversation || 'Unknown Conversation'}`,
      preview: this.truncateText(messageText, 150),
      matchedText,
      conversationId: message.ConversationID,
      conversationName: message.Conversation || undefined,
      createdAt: message.__mj_CreatedAt,
      relevanceScore: 5
    };
  }

  /**
   * Map artifact entity to search result
   */
  private mapArtifactToSearchResult(
    artifact: MJArtifactEntity,
    query: string,
    collectionId?: string,
    collectionName?: string
  ): SearchResult {
    const name = artifact.Name || 'Untitled Artifact';
    const description = artifact.Description || '';
    const lowerQuery = query.toLowerCase();

    let score = 0;
    if (name.toLowerCase().includes(lowerQuery)) score += 10;
    if (description.toLowerCase().includes(lowerQuery)) score += 5;

    const matchedText = this.extractMatchContext(
      name.toLowerCase().includes(lowerQuery) ? name : description,
      query
    );

    return {
      id: artifact.ID,
      type: 'artifact',
      title: name,
      preview: description || 'No description',
      matchedText,
      collectionId,
      collectionName,
      artifactType: artifact.Type || undefined,
      createdAt: artifact.__mj_CreatedAt,
      relevanceScore: score
    };
  }

  /**
   * Map collection entity to search result
   */
  private mapCollectionToSearchResult(collection: MJCollectionEntity, query: string): SearchResult {
    const lowerQuery = query.toLowerCase();
    const name = collection.Name || 'Untitled Collection';
    const description = collection.Description || '';

    let score = 0;
    if (name.toLowerCase().includes(lowerQuery)) score += 10;
    if (description.toLowerCase().includes(lowerQuery)) score += 5;

    const matchedText = this.extractMatchContext(
      name.toLowerCase().includes(lowerQuery) ? name : description,
      query
    );

    return {
      id: collection.ID,
      type: 'collection',
      title: name,
      preview: description || 'No description',
      matchedText,
      collectionId: collection.ID,
      collectionName: name,
      createdAt: collection.__mj_CreatedAt,
      relevanceScore: score
    };
  }

  /**
   * Map task entity to search result
   */
  private mapTaskToSearchResult(task: MJTaskEntity, query: string): SearchResult {
    const lowerQuery = query.toLowerCase();
    const name = task.Name || 'Untitled Task';
    const description = task.Description || '';

    let score = 0;
    if (name.toLowerCase().includes(lowerQuery)) score += 10;
    if (description.toLowerCase().includes(lowerQuery)) score += 5;

    const matchedText = this.extractMatchContext(
      name.toLowerCase().includes(lowerQuery) ? name : description,
      query
    );

    return {
      id: task.ID,
      type: 'task',
      title: name,
      preview: description || 'No description',
      matchedText,
      createdAt: task.__mj_CreatedAt,
      relevanceScore: score
    };
  }

  /**
   * Extract context around matched text
   */
  private extractMatchContext(text: string, query: string, contextLength: number = 100): string {
    const lowerText = text.toLowerCase();
    const lowerQuery = query.toLowerCase();
    const index = lowerText.indexOf(lowerQuery);

    if (index === -1) return this.truncateText(text, contextLength);

    const start = Math.max(0, index - contextLength / 2);
    const end = Math.min(text.length, index + query.length + contextLength / 2);

    let context = text.substring(start, end);
    if (start > 0) context = '...' + context;
    if (end < text.length) context = context + '...';

    return context;
  }

  /**
   * Truncate text to specified length
   */
  private truncateText(text: string, maxLength: number): string {
    if (text.length <= maxLength) return text;
    return text.substring(0, maxLength) + '...';
  }

  /**
   * Set search filter
   */
  public setSearchFilter(filter: SearchFilter): void {
    this._searchFilter$.next(filter);
  }

  /**
   * Set date range filter
   */
  public setDateRange(range: DateRange): void {
    this._dateRange$.next(range);
  }

  /**
   * Clear all filters
   */
  public clearFilters(): void {
    this._searchFilter$.next('all');
    this._dateRange$.next({ start: null, end: null });
  }

  /**
   * Clear search results
   */
  public clearResults(): void {
    this._searchResults$.next({
      conversations: [],
      messages: [],
      artifacts: [],
      collections: [],
      tasks: [],
      total: 0
    });
  }

  /**
   * Get recent searches
   */
  public getRecentSearches(): string[] {
    return [...this.recentSearches];
  }

  /**
   * Add to recent searches
   */
  private addToRecentSearches(query: string): void {
    const trimmed = query.trim();
    if (!trimmed) return;

    // Remove if already exists
    this.recentSearches = this.recentSearches.filter(q => q !== trimmed);

    // Add to front
    this.recentSearches.unshift(trimmed);

    // Keep only MAX_RECENT_SEARCHES
    if (this.recentSearches.length > this.MAX_RECENT_SEARCHES) {
      this.recentSearches = this.recentSearches.slice(0, this.MAX_RECENT_SEARCHES);
    }

    this.saveRecentSearches();
  }

  /**
   * Clear recent searches
   */
  public clearRecentSearches(): void {
    this.recentSearches = [];
    this.saveRecentSearches();
  }

  /**
   * Load recent searches from localStorage
   */
  private loadRecentSearches(): void {
    try {
      const stored = localStorage.getItem('mj-recent-searches');
      if (stored) {
        this.recentSearches = JSON.parse(stored);
      }
    } catch (error) {
      console.error('Failed to load recent searches:', error);
      this.recentSearches = [];
    }
  }

  /**
   * Save recent searches to localStorage
   */
  private saveRecentSearches(): void {
    try {
      localStorage.setItem('mj-recent-searches', JSON.stringify(this.recentSearches));
    } catch (error) {
      console.error('Failed to save recent searches:', error);
    }
  }
}
