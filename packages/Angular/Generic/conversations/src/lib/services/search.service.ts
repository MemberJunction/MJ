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
  MJArtifactVersionEntity,
  ConversationEngine,
  UserInfoEngine
} from '@memberjunction/core-entities';
import { RunView, UserInfo, Metadata, IMetadataProvider } from '@memberjunction/core';
import { EscapeSQLString } from '@memberjunction/global';
import { ArtifactPermissionService } from './artifact-permission.service';
import { BuildConversationTasksFilter } from './conversation-tasks-filter';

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
  id: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  type: SearchResultType;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  title: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  preview: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  matchedText?: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  conversationId?: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  conversationName?: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  artifactType?: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  collectionId?: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  collectionName?: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  createdAt: Date;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  relevanceScore: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  /** A message hit's branch; null is the trunk. */
  branchId?: string | null;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  /** A message hit's position in its conversation. */
  sequence?: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

/** Project only the fields consumed by the search panel and result navigation. */
const SEARCH_RESULT_FIELDS = ['ID', 'Name', 'Description', '__mj_CreatedAt'] as const;
type SearchResultField = typeof SEARCH_RESULT_FIELDS[number];
type ConversationSearchRow = Pick<MJConversationEntity, SearchResultField>;
type ArtifactSearchRow = Pick<MJArtifactEntity, SearchResultField | 'Type'>;
type CollectionSearchRow = Pick<MJCollectionEntity, SearchResultField>;
type TaskSearchRow = Pick<MJTaskEntity, SearchResultField>;

/** The message columns a message hit reads. */
type MessageSearchRow = Pick<
  MJConversationDetailEntity,
  'ID' | 'ConversationID' | 'Conversation' | 'Message' | 'BranchID' | 'Sequence' | '__mj_CreatedAt'
>;

/** Columns of {@link MessageSearchRow}, as the message query's `Fields`. */
const MESSAGE_SEARCH_FIELDS: ReadonlyArray<keyof MessageSearchRow> = [
  'ID', 'ConversationID', 'Conversation', 'Message', 'BranchID', 'Sequence', '__mj_CreatedAt'
];

/** The version columns the artifact search reads to find each artifact's collection. */
type ArtifactVersionIdRow = Pick<MJArtifactVersionEntity, 'ID' | 'ArtifactID'>;

/** The collection-link columns the artifact search reads. */
type ArtifactCollectionRow = Pick<MJCollectionArtifactEntity, 'ArtifactVersionID' | 'CollectionID' | 'Collection'>;

/**
 * Search results grouped by type
 */
export interface GroupedSearchResults {
  conversations: SearchResult[];  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  messages: SearchResult[];  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  artifacts: SearchResult[];  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  collections: SearchResult[];  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  tasks: SearchResult[];  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  total: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

/**
 * Date range filter
 */
export interface DateRange {
  start: Date | null;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  end: Date | null;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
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
  public readonly SearchQuery$ = this._searchQuery$.asObservable();

  /** @deprecated Use {@link SearchQuery$}. */
  public get searchQuery$() {
    return this.SearchQuery$;
  }
  public readonly SearchFilter$ = this._searchFilter$.asObservable();

  /** @deprecated Use {@link SearchFilter$}. */
  public get searchFilter$() {
    return this.SearchFilter$;
  }
  public readonly DateRange$ = this._dateRange$.asObservable();

  /** @deprecated Use {@link DateRange$}. */
  public get dateRange$() {
    return this.DateRange$;
  }
  public readonly IsSearching$ = this._isSearching$.asObservable();

  /** @deprecated Use {@link IsSearching$}. */
  public get isSearching$() {
    return this.IsSearching$;
  }
  public readonly SearchResults$ = this._searchResults$.asObservable();

  /** @deprecated Use {@link SearchResults$}. */
  public get searchResults$() {
    return this.SearchResults$;
  }

  private _provider: IMetadataProvider | null = null;

  /**
   * Bumped by every {@link Search} call and by {@link ClearResults}. A search publishes its
   * results and clears the busy flag only while its generation is still the newest, so a slow
   * older search cannot replace newer results or end the busy state of a newer one.
   */
  private _searchGeneration = 0;

  constructor(private artifactPermissions: ArtifactPermissionService) {
    this.initializeSearch();
    this.loadRecentSearches();
  }

  /**
   * Set the metadata provider this service should use. When unset, falls back to Metadata.Provider.
   * Setting it also propagates to the artifact-permission service this depends on.
   */
  public set Provider(value: IMetadataProvider | null) {
      this._provider = value;
      if (value !== null) {
          this.artifactPermissions.Provider = value;
      }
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
  public async Search(
    query: string,
    environmentId: string,
    currentUser: UserInfo
  ): Promise<GroupedSearchResults> {
    const generation = ++this._searchGeneration;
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
      this._isSearching$.next(false);
      return emptyResults;
    }

    this._isSearching$.next(true);
    this._searchQuery$.next(query);

    try {
      const filter = this._searchFilter$.value;
      const dateRange = this._dateRange$.value;

      // Both reads need the same permission filter. Keep the promise local to this search so a
      // later search always checks the current user's grants again. Task ownership is separate.
      let visibility: Promise<string> | undefined;
      const conversationScope = () =>
        visibility ??= ConversationEngine.Instance.GetVisibleConversationsFilter(environmentId, currentUser);

      // The panel counts the returned hits below, so each capped search skips the database total.
      const [conversations, messages, artifacts, collections, tasks] = await Promise.all([
        filter === 'all' || filter === 'conversations'
          ? this.searchConversations(query, conversationScope(), currentUser, dateRange)
          : Promise.resolve([]),
        filter === 'all' || filter === 'messages'
          ? this.searchMessages(query, conversationScope(), currentUser, dateRange)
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

      // An older search still returns its results to its own caller, but only the newest
      // one publishes them to the panel.
      if (this.isCurrentSearch(generation)) {
        this._searchResults$.next(results);
      }
      return results;
    } finally {
      if (this.isCurrentSearch(generation)) {
        this._isSearching$.next(false);
      }
    }
  }

  /** True when no newer search or clear has started since the given generation. */
  private isCurrentSearch(generation: number): boolean {
    return generation === this._searchGeneration;
  }

  /** @deprecated Use {@link Search}. */
  public async search(
    query: string,
    environmentId: string,
    currentUser: UserInfo
  ): Promise<GroupedSearchResults> {
    return this.Search(query, environmentId, currentUser);
  }

  /**
   * Search conversations by name and description, limited to the conversations the
   * conversation list shows the user
   */
  private async searchConversations(
    query: string,
    visibility: Promise<string>,
    currentUser: UserInfo,
    dateRange: DateRange
  ): Promise<SearchResult[]> {
    const rv = RunView.FromMetadataProvider(this.Provider);
    const lowerQuery = query.toLowerCase();

    let filter = await visibility;
    filter += ` AND (LOWER(Name) LIKE '%${EscapeSQLString(lowerQuery)}%' OR LOWER(Description) LIKE '%${EscapeSQLString(lowerQuery)}%')`;

    if (dateRange.start) {
      filter += ` AND __mj_CreatedAt >= '${dateRange.start.toISOString()}'`;
    }
    if (dateRange.end) {
      filter += ` AND __mj_CreatedAt <= '${dateRange.end.toISOString()}'`;
    }

    const result = await rv.RunView<ConversationSearchRow>(
      {
        EntityName: 'MJ: Conversations',
        ExtraFilter: filter,
        OrderBy: '__mj_UpdatedAt DESC',
        MaxRows: 100,
        SkipTotalRowCount: true,
        Fields: [...SEARCH_RESULT_FIELDS],
        ResultType: 'simple'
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
   * Search message content inside the conversations the conversation list shows the user,
   * on every branch of each conversation
   */
  private async searchMessages(
    query: string,
    visibility: Promise<string>,
    currentUser: UserInfo,
    dateRange: DateRange
  ): Promise<SearchResult[]> {
    const conversationIds = await this.getVisibleConversationIds(visibility, currentUser);
    if (conversationIds.length === 0) {
      return [];
    }

    const rv = RunView.FromMetadataProvider(this.Provider);
    const lowerQuery = query.toLowerCase();

    // The IDs come from a separate query so this filter names only Conversation Details
    // columns, which every provider can quote.
    let filter = `ConversationID IN (${conversationIds.map(id => `'${id}'`).join(',')})`;
    filter += ` AND LOWER(Message) LIKE '%${EscapeSQLString(lowerQuery)}%'`;
    filter += ` AND (HiddenToUser IS NULL OR HiddenToUser=0)`;

    if (dateRange.start) {
      filter += ` AND __mj_CreatedAt >= '${dateRange.start.toISOString()}'`;
    }
    if (dateRange.end) {
      filter += ` AND __mj_CreatedAt <= '${dateRange.end.toISOString()}'`;
    }

    // conversation-scope: search spans every path on purpose; opening a hit switches to its branch
    const result = await rv.RunView<MessageSearchRow>(
      {
        EntityName: 'MJ: Conversation Details',
        ExtraFilter: filter,
        OrderBy: '__mj_CreatedAt DESC',
        MaxRows: 100,
        SkipTotalRowCount: true,
        Fields: [...MESSAGE_SEARCH_FIELDS],
        ResultType: 'simple'
      },
      currentUser
    );

    if (!result.Success || !result.Results) {
      console.error('Failed to search messages:', result.ErrorMessage);
      return [];
    }

    return result.Results.map(msg => this.mapMessageToSearchResult(msg, query));
  }

  /**
   * IDs of every conversation the conversation list shows the user. Not capped, so older
   * conversations stay searchable.
   */
  private async getVisibleConversationIds(visibility: Promise<string>, currentUser: UserInfo): Promise<string[]> {
    const rv = RunView.FromMetadataProvider(this.Provider);
    const result = await rv.RunView<Pick<MJConversationEntity, 'ID'>>(
      {
        EntityName: 'MJ: Conversations',
        ExtraFilter: await visibility,
        Fields: ['ID'],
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
   * Search artifacts by name and description, limited to the artifacts the user can read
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

    const readableFilter = await this.artifactPermissions.GetReadableArtifactsFilter(currentUser.ID, currentUser);
    let filter = `EnvironmentID='${environmentId}' AND ${readableFilter}`;
    filter += ` AND (LOWER(Name) LIKE '%${EscapeSQLString(lowerQuery)}%' OR LOWER(Description) LIKE '%${EscapeSQLString(lowerQuery)}%')`;

    if (dateRange.start) {
      filter += ` AND __mj_CreatedAt >= '${dateRange.start.toISOString()}'`;
    }
    if (dateRange.end) {
      filter += ` AND __mj_CreatedAt <= '${dateRange.end.toISOString()}'`;
    }

    const result = await rv.RunView<ArtifactSearchRow>(
      {
        EntityName: 'MJ: Artifacts',
        ExtraFilter: `${filter} AND (Visibility IS NULL OR Visibility='Always')`,
        OrderBy: '__mj_UpdatedAt DESC',
        MaxRows: 100,
        SkipTotalRowCount: true,
        Fields: [...SEARCH_RESULT_FIELDS, 'Type'],
        ResultType: 'simple'
      },
      currentUser
    );

    if (!result.Success || !result.Results) {
      console.error('Failed to search artifacts:', result.ErrorMessage);
      return [];
    }

    const collections = await this.loadArtifactCollections(
      result.Results.map(a => a.ID),
      currentUser
    );
    return result.Results.map(artifact => {
      const collection = collections.get(artifact.ID.toLowerCase());
      return collection
        ? this.mapArtifactToSearchResult(artifact, query, collection.CollectionID, collection.Collection ?? undefined)
        : this.mapArtifactToSearchResult(artifact, query);
    });
  }

  /**
   * The first collection each artifact sits in, keyed by lower-cased artifact ID.
   *
   * Two batched reads, each filtering only its own entity's columns (no subquery on another
   * entity's view, so it runs on every provider): the artifacts' versions, then the
   * collection rows for those versions. A failed read leaves the artifacts without a
   * collection, as before.
   */
  private async loadArtifactCollections(
    artifactIds: string[],
    currentUser: UserInfo
  ): Promise<Map<string, ArtifactCollectionRow>> {
    const byArtifact = new Map<string, ArtifactCollectionRow>();
    if (artifactIds.length === 0) {
      return byArtifact;
    }
    const rv = RunView.FromMetadataProvider(this.Provider);

    const versions = await rv.RunView<ArtifactVersionIdRow>(
      {
        EntityName: 'MJ: Artifact Versions',
        ExtraFilter: `ArtifactID IN (${artifactIds.map(id => `'${EscapeSQLString(id)}'`).join(',')})`,
        Fields: ['ID', 'ArtifactID'],
        ResultType: 'simple'
      },
      currentUser
    );
    if (!versions.Success) {
      console.error('Failed to load artifact versions for search results:', versions.ErrorMessage);
      return byArtifact;
    }
    const versionRows = versions.Results ?? [];
    if (versionRows.length === 0) {
      return byArtifact;
    }

    const links = await rv.RunView<ArtifactCollectionRow>(
      {
        EntityName: 'MJ: Collection Artifacts',
        ExtraFilter: `ArtifactVersionID IN (${versionRows.map(v => `'${EscapeSQLString(v.ID)}'`).join(',')})`,
        Fields: ['ArtifactVersionID', 'CollectionID', 'Collection'],
        ResultType: 'simple'
      },
      currentUser
    );
    if (!links.Success) {
      console.error('Failed to load collections for search results:', links.ErrorMessage);
      return byArtifact;
    }

    const artifactByVersion = new Map<string, string>();
    for (const version of versionRows) {
      artifactByVersion.set(version.ID.toLowerCase(), version.ArtifactID.toLowerCase());
    }
    for (const link of links.Results ?? []) {
      const artifactKey = artifactByVersion.get(link.ArtifactVersionID.toLowerCase());
      // First collection wins, as with the single-row lookup this replaces.
      if (artifactKey && !byArtifact.has(artifactKey)) {
        byArtifact.set(artifactKey, link);
      }
    }
    return byArtifact;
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
    const permRes = await rv.RunView<{ CollectionID?: string | null }>(
      {
        EntityName: 'MJ: Collection Permissions',
        ExtraFilter: `UserID='${currentUser.ID}'`,
        Fields: ['CollectionID'],
        ResultType: 'simple'
      },
      currentUser
    );
    const sharedIds = Array.from(
      new Set(
        (permRes.Success && permRes.Results ? permRes.Results : [])
          .map((row) => (row.CollectionID ?? '').trim())
          .filter((id) => id.length > 0)
      )
    );
    const permissionClause = sharedIds.length > 0
      ? ` OR ID IN (${sharedIds.map((id) => `'${id.replace(/'/g, "''")}'`).join(', ')})`
      : '';

    let filter = `EnvironmentID='${environmentId}'`;
    filter += ` AND (OwnerID IS NULL OR ${ownerFilter}${permissionClause})`;
    filter += ` AND (LOWER(Name) LIKE '%${EscapeSQLString(lowerQuery)}%' OR LOWER(Description) LIKE '%${EscapeSQLString(lowerQuery)}%')`;

    if (dateRange.start) {
      filter += ` AND __mj_CreatedAt >= '${dateRange.start.toISOString()}'`;
    }
    if (dateRange.end) {
      filter += ` AND __mj_CreatedAt <= '${dateRange.end.toISOString()}'`;
    }

    const result = await rv.RunView<CollectionSearchRow>(
      {
        EntityName: 'MJ: Collections',
        ExtraFilter: filter,
        OrderBy: '__mj_UpdatedAt DESC',
        MaxRows: 100,
        SkipTotalRowCount: true,
        Fields: [...SEARCH_RESULT_FIELDS],
        ResultType: 'simple'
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

    // The same tasks the conversation workspace's tasks view shows (bypassing the 30s polling cache for explicit user searches).
    let filter = await BuildConversationTasksFilter(this.Provider, currentUser, { bypassCache: true });

    filter += ` AND (LOWER(Name) LIKE '%${EscapeSQLString(lowerQuery)}%' OR LOWER(Description) LIKE '%${EscapeSQLString(lowerQuery)}%')`;

    if (dateRange.start) {
      filter += ` AND __mj_CreatedAt >= '${dateRange.start.toISOString()}'`;
    }
    if (dateRange.end) {
      filter += ` AND __mj_CreatedAt <= '${dateRange.end.toISOString()}'`;
    }

    const result = await rv.RunView<TaskSearchRow>(
      {
        EntityName: 'MJ: Tasks',
        ExtraFilter: filter,
        OrderBy: '__mj_UpdatedAt DESC',
        MaxRows: 100,
        SkipTotalRowCount: true,
        Fields: [...SEARCH_RESULT_FIELDS],
        ResultType: 'simple'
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
   * Map a conversation row to a search result
   */
  private mapConversationToSearchResult(conversation: ConversationSearchRow, query: string): SearchResult {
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
   * Map a message row to a search result, with the branch and sequence that locate it
   */
  private mapMessageToSearchResult(message: MessageSearchRow, query: string): SearchResult {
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
      relevanceScore: 5,
      branchId: message.BranchID ?? null,
      sequence: message.Sequence
    };
  }

  /**
   * Map an artifact row to a search result
   */
  private mapArtifactToSearchResult(
    artifact: ArtifactSearchRow,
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
   * Map a collection row to a search result
   */
  private mapCollectionToSearchResult(collection: CollectionSearchRow, query: string): SearchResult {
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
   * Map a task row to a search result
   */
  private mapTaskToSearchResult(task: TaskSearchRow, query: string): SearchResult {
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
  public SetSearchFilter(filter: SearchFilter): void {
    this._searchFilter$.next(filter);
  }

  /** @deprecated Use {@link SetSearchFilter}. */
  public setSearchFilter(filter: SearchFilter): void {
    return this.SetSearchFilter(filter);
  }

  /**
   * Set date range filter
   */
  public SetDateRange(range: DateRange): void {
    this._dateRange$.next(range);
  }

  /** @deprecated Use {@link SetDateRange}. */
  public setDateRange(range: DateRange): void {
    return this.SetDateRange(range);
  }

  /**
   * Clear all filters
   */
  public ClearFilters(): void {
    this._searchFilter$.next('all');
    this._dateRange$.next({ start: null, end: null });
  }

  /** @deprecated Use {@link ClearFilters}. */
  public clearFilters(): void {
    return this.ClearFilters();
  }

  /**
   * Clear search results
   */
  public ClearResults(): void {
    // A search still in flight must not repopulate the cleared panel.
    this._searchGeneration++;
    this._isSearching$.next(false);
    this._searchResults$.next({
      conversations: [],
      messages: [],
      artifacts: [],
      collections: [],
      tasks: [],
      total: 0
    });
  }

  /** @deprecated Use {@link ClearResults}. */
  public clearResults(): void {
    return this.ClearResults();
  }

  /**
   * Get recent searches
   */
  public GetRecentSearches(): string[] {
    return [...this.recentSearches];
  }

  /** @deprecated Use {@link GetRecentSearches}. */
  public getRecentSearches(): string[] {
    return this.GetRecentSearches();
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
  public ClearRecentSearches(): void {
    this.recentSearches = [];
    this.saveRecentSearches();
  }

  /** @deprecated Use {@link ClearRecentSearches}. */
  public clearRecentSearches(): void {
    return this.ClearRecentSearches();
  }

  /**
   * Load recent searches from server-backed UserInfoEngine
   */
  private loadRecentSearches(): void {
    try {
      const stored = UserInfoEngine.Instance.GetSetting('mj-recent-searches');
      if (stored) {
        this.recentSearches = JSON.parse(stored);
      }
    } catch (error) {
      console.error('Failed to load recent searches:', error);
      this.recentSearches = [];
    }
  }

  /**
   * Save recent searches via UserInfoEngine
   */
  private saveRecentSearches(): void {
    try {
      UserInfoEngine.Instance.SetSettingDebounced('mj-recent-searches', JSON.stringify(this.recentSearches));
    } catch (error) {
      console.error('Failed to save recent searches:', error);
    }
  }
}
