import { BehaviorSubject, Observable } from 'rxjs';
import { IMetadataProvider, Metadata, RunView, RunViewParams } from '@memberjunction/core';
import { MJAIAgentRunEntity, MJAIAgentRunStepEntity, MJActionExecutionLogEntity, MJAIPromptRunEntity } from '@memberjunction/core-entities';
import { EscapeSQLString } from '@memberjunction/global';
import { ApplyResolvedPayloadAtStart, ApplyResolvedPayloadAtEnd } from '@memberjunction/ai-core-plus';
import { SortAgentRunStepsByExecutionOrder } from './agent-run-step-order';

/**
 * Lightweight summary columns loaded for `MJ: AI Prompt Runs` when rendering an agent run
 * timeline or flow. Deliberately omits `Messages`, `Result`, and large diagnostic JSON blobs
 * so opening a run does not serialize multi-megabyte prompt payloads through GraphQL (#6399).
 * Full prompt-run details are fetched lazily when the user opens a specific prompt run record.
 */
export const AI_PROMPT_RUN_SUMMARY_FIELDS = [
  'ID',
  'PromptID',
  'Prompt',
  'ModelID',
  'Model',
  'VendorID',
  'Vendor',
  'Status',
  'Success',
  'RunAt',
  'CompletedAt',
  'ExecutionTimeMS',
  'TokensUsed',
  'TokensPrompt',
  'TokensCompletion',
  'TokensCacheRead',
  'TokensCacheWrite',
  'Cost',
  'TotalCost',
  'ErrorMessage',
  '__mj_CreatedAt',
] as const;

export type AIPromptRunSummaryField = (typeof AI_PROMPT_RUN_SUMMARY_FIELDS)[number];

/** Plain read-only projection returned by `MJ: AI Prompt Runs` summary queries (`ResultType: 'simple'`). */
export type AIPromptRunSummary = Pick<MJAIPromptRunEntity, AIPromptRunSummaryField>;

export interface AgentRunData {
  steps: MJAIAgentRunStepEntity[];  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  subRuns: MJAIAgentRunEntity[];  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  actionLogs: MJActionExecutionLogEntity[];  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  promptRuns: AIPromptRunSummary[];  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

/**
 * Helper class for managing AI Agent Run data per component instance
 * No longer a singleton Angular service - instantiated per component
 */
export class AIAgentRunDataHelper {
  // Data subjects
  private stepsSubject$ = new BehaviorSubject<MJAIAgentRunStepEntity[]>([]);
  private subRunsSubject$ = new BehaviorSubject<MJAIAgentRunEntity[]>([]);
  private actionLogsSubject$ = new BehaviorSubject<MJActionExecutionLogEntity[]>([]);
  private promptRunsSubject$ = new BehaviorSubject<AIPromptRunSummary[]>([]);
  private loadingSubject$ = new BehaviorSubject<boolean>(true);
  private errorSubject$ = new BehaviorSubject<string | null>(null);
  
  // Public observables
  Steps$ = this.stepsSubject$.asObservable();

  /** @deprecated Use {@link Steps$}. */
  get steps$() {
    return this.Steps$;
  }
  /** @deprecated Use {@link Steps$}. */
  set steps$(value) {
    this.Steps$ = value;
  }
  SubRuns$ = this.subRunsSubject$.asObservable();

  /** @deprecated Use {@link SubRuns$}. */
  get subRuns$() {
    return this.SubRuns$;
  }
  /** @deprecated Use {@link SubRuns$}. */
  set subRuns$(value) {
    this.SubRuns$ = value;
  }
  ActionLogs$ = this.actionLogsSubject$.asObservable();

  /** @deprecated Use {@link ActionLogs$}. */
  get actionLogs$() {
    return this.ActionLogs$;
  }
  /** @deprecated Use {@link ActionLogs$}. */
  set actionLogs$(value) {
    this.ActionLogs$ = value;
  }
  PromptRuns$ = this.promptRunsSubject$.asObservable();

  /** @deprecated Use {@link PromptRuns$}. */
  get promptRuns$() {
    return this.PromptRuns$;
  }
  /** @deprecated Use {@link PromptRuns$}. */
  set promptRuns$(value) {
    this.PromptRuns$ = value;
  }
  Loading$ = this.loadingSubject$.asObservable();

  /** @deprecated Use {@link Loading$}. */
  get loading$() {
    return this.Loading$;
  }
  /** @deprecated Use {@link Loading$}. */
  set loading$(value) {
    this.Loading$ = value;
  }
  Error$ = this.errorSubject$.asObservable();

  /** @deprecated Use {@link Error$}. */
  get error$() {
    return this.Error$;
  }
  /** @deprecated Use {@link Error$}. */
  set error$(value) {
    this.Error$ = value;
  }
  
  // Cache for sub-agent data with size limit
  private readonly MAX_CACHE_SIZE = 100; // Maximum 100 sub-agent entries
  private readonly CACHE_TTL_MS = 15 * 60 * 1000; // 15 minute TTL
  
  private subAgentDataCache = new Map<string, {
    steps: MJAIAgentRunStepEntity[];
    promptRuns: AIPromptRunSummary[];
    timestamp: number;
  }>();
  
  // Track cache access order for LRU eviction
  private cacheAccessOrder: string[] = [];
  
  private currentAgentRunId: string | null = null;

  /**
   * Optional explicit metadata provider. Set via `setProvider()` by the
   * owning component (which has provider context via BaseAngularComponent).
   * Falls back to `Metadata.Provider` when not set.
   */
  private _provider: IMetadataProvider | null = null;

  public set Provider(value: IMetadataProvider | null) {
      this._provider = value;
  }

  public get Provider(): IMetadataProvider {
      return this._provider ?? Metadata.Provider;
  }

  constructor() {}
  
  /**
   * Load all data for an agent run
   */
  async LoadAgentRunData(agentRunId: string, forceReload = false): Promise<void> {
    if (!agentRunId) {
      this.errorSubject$.next('No agent run ID provided');
      return;
    }
    
    // Skip cache check when force reloading
    if (!forceReload && this.currentAgentRunId === agentRunId && this.stepsSubject$.value.length > 0) {
      return;
    }
    
    this.currentAgentRunId = agentRunId;
    this.loadingSubject$.next(true);
    this.errorSubject$.next(null);
    
    // Clear cache when loading new run
    this.subAgentDataCache.clear();
    
    try {
      await this.loadStepsAndSubRuns(agentRunId);
    } catch (error) {
      this.errorSubject$.next('Failed to load agent run data');
      console.error('Error loading agent run data:', error);
    } finally {
      this.loadingSubject$.next(false);
    }
  }

  /** @deprecated Use {@link LoadAgentRunData}. */
  async loadAgentRunData(agentRunId: string, forceReload = false): Promise<void> {
    return this.LoadAgentRunData(agentRunId, forceReload);
  }
  
  private async loadStepsAndSubRuns(agentRunId: string) {
    const rv = RunView.FromMetadataProvider(this.Provider);
    
    // First, get all steps to determine what additional data we need
    // StartedAt is execution time (what the timeline paints). __mj_CreatedAt is persist time
    // and inverts for fast sibling steps whose fire-and-forget INSERTs race. StepNumber is
    // the same-millisecond tie-break. Client-sort after the query as well — T-SQL NULLs
    // sort first, and SQL datetime rounding can still disagree with JS Date.getTime().
    const stepsResult = await rv.RunView<MJAIAgentRunStepEntity>({
      EntityName: 'MJ: AI Agent Run Steps',
      ExtraFilter: `AgentRunID='${agentRunId}'`,
      OrderBy: 'StartedAt, StepNumber'
    });
    
    if (!stepsResult.Success) {
      throw new Error('Failed to load agent run steps');
    }
    
    const steps = SortAgentRunStepsByExecutionOrder(stepsResult.Results as MJAIAgentRunStepEntity[] || []);
    // Fill PayloadAtEnd and PayloadAtStart on steps that point at an earlier step's PayloadAtEnd.
    ApplyResolvedPayloadAtEnd(steps);
    ApplyResolvedPayloadAtStart(steps);
    
    // Build filters for batch loading
    const actionLogIds = steps
      .filter(s => s.StepType === 'Actions' && s.TargetLogID)
      .map(s => s.TargetLogID)
      .filter(id => id != null);
      
    const promptRunIds = steps
      .filter(s => s.StepType === 'Prompt' && s.TargetLogID)
      .map(s => s.TargetLogID)
      .filter(id => id != null);
    
    // Build batch queries array
    const batchQueries: RunViewParams[] = [
      // Sub-runs query
      {
        EntityName: 'MJ: AI Agent Runs',
        ExtraFilter: `ParentRunID='${agentRunId}'`,
        OrderBy: 'StartedAt'
      }
    ];
    
    // Add action logs query if needed
    if (actionLogIds.length > 0) {
      batchQueries.push({
        EntityName: 'MJ: Action Execution Logs',
        ExtraFilter: `ID IN ('${actionLogIds.join("','")}')`,
        OrderBy: 'StartedAt'
      });
    }
    
    // Add prompt runs summary query if needed — omit Messages/Result blobs
    if (promptRunIds.length > 0) {
      batchQueries.push({
        EntityName: 'MJ: AI Prompt Runs',
        ExtraFilter: `ID IN ('${promptRunIds.map(id => EscapeSQLString(id)).join("','")}')`,
        Fields: [...AI_PROMPT_RUN_SUMMARY_FIELDS],
        OrderBy: '__mj_CreatedAt',
        ResultType: 'simple'
      });
    }
    
    // Execute all queries in one batch
    const batchResults = await rv.RunViews(batchQueries);
    
    // Process results
    let resultIndex = 0;
    
    // Sub-runs
    const subRuns = batchResults[resultIndex]?.Success 
      ? (batchResults[resultIndex].Results as MJAIAgentRunEntity[] || [])
      : [];
    resultIndex++;
    
    // Action logs
    const actionLogs = actionLogIds.length > 0 && batchResults[resultIndex]?.Success
      ? (batchResults[resultIndex].Results as MJActionExecutionLogEntity[] || [])
      : [];
    if (actionLogIds.length > 0) resultIndex++;
    
    // Prompt runs (lightweight summary projections)
    const promptRuns = promptRunIds.length > 0 && batchResults[resultIndex]?.Success
      ? (batchResults[resultIndex].Results as AIPromptRunSummary[] || [])
      : [];
    
    // Update all subjects
    this.stepsSubject$.next(steps);
    this.subRunsSubject$.next(subRuns);
    this.actionLogsSubject$.next(actionLogs);
    this.promptRunsSubject$.next(promptRuns);
  }
  
  /**
   * Load sub-agent data (for expanding sub-agent nodes)
   */
  async LoadSubAgentData(subAgentRunId: string): Promise<{ steps: MJAIAgentRunStepEntity[], promptRuns: AIPromptRunSummary[] }> {
    // Check cache first
    const cachedData = this.subAgentDataCache.get(subAgentRunId);
    if (cachedData) {
      // Check if cache is still valid
      const now = Date.now();
      if (now - cachedData.timestamp < this.CACHE_TTL_MS) {
        // Update access order for LRU
        this.updateCacheAccessOrder(subAgentRunId);
        return { steps: cachedData.steps, promptRuns: cachedData.promptRuns };
      } else {
        // Cache expired, remove it
        this.removeCacheEntry(subAgentRunId);
      }
    }
    
    const rv = RunView.FromMetadataProvider(this.Provider);

    // Load steps first to determine what else we need
    const stepsResult = await rv.RunView<MJAIAgentRunStepEntity>({
      EntityName: 'MJ: AI Agent Run Steps',
      ExtraFilter: `AgentRunID = '${subAgentRunId}'`,
      OrderBy: 'StartedAt, StepNumber'
    });
    
    if (!stepsResult.Success || !stepsResult.Results) {
      return { steps: [], promptRuns: [] };
    }
    
    const steps = SortAgentRunStepsByExecutionOrder(stepsResult.Results);
    // Fill PayloadAtEnd and PayloadAtStart on steps that point at an earlier step's PayloadAtEnd.
    ApplyResolvedPayloadAtEnd(steps);
    ApplyResolvedPayloadAtStart(steps);
    
    // Get prompt run IDs
    const promptRunIds = steps
      .filter(s => s.StepType === 'Prompt' && s.TargetLogID)
      .map(s => s.TargetLogID)
      .filter(id => id != null);
    
    let promptRuns: AIPromptRunSummary[] = [];
    
    // Load prompt run summaries if needed — omit Messages/Result blobs
    if (promptRunIds.length > 0) {
      const promptResult = await rv.RunView<AIPromptRunSummary>({
        EntityName: 'MJ: AI Prompt Runs',
        ExtraFilter: `ID IN ('${promptRunIds.map(id => EscapeSQLString(id)).join("','")}')`,
        Fields: [...AI_PROMPT_RUN_SUMMARY_FIELDS],
        OrderBy: '__mj_CreatedAt',
        ResultType: 'simple'
      });
      
      if (promptResult.Success) {
        promptRuns = promptResult.Results || [];
      }
    }
    
    // Cache the data with timestamp
    const data = { steps, promptRuns, timestamp: Date.now() };
    
    // Enforce cache size limit
    if (this.subAgentDataCache.size >= this.MAX_CACHE_SIZE) {
      // Remove least recently used entry
      const lruKey = this.cacheAccessOrder[0];
      if (lruKey && lruKey !== subAgentRunId) {
        this.removeCacheEntry(lruKey);
      }
    }
    
    this.subAgentDataCache.set(subAgentRunId, data);
    this.updateCacheAccessOrder(subAgentRunId);
    
    return data;
  }

  /** @deprecated Use {@link LoadSubAgentData}. */
  async loadSubAgentData(subAgentRunId: string): Promise<{ steps: MJAIAgentRunStepEntity[], promptRuns: AIPromptRunSummary[] }> {
    return this.LoadSubAgentData(subAgentRunId);
  }
  
  /**
   * Clear all data
   */
  ClearData() {
    this.stepsSubject$.next([]);
    this.subRunsSubject$.next([]);
    this.actionLogsSubject$.next([]);
    this.promptRunsSubject$.next([]);
    this.clearCache();
    this.currentAgentRunId = null;
  }

  /** @deprecated Use {@link ClearData}. */
  clearData() {
    return this.ClearData();
  }
  
  /**
   * Clear just the cache for the current agent run
   */
  ClearCurrentRunCache() {
    // Clear all cache entries related to current run
    if (this.currentAgentRunId) {
      const keysToRemove: string[] = [];
      for (const [key, value] of this.subAgentDataCache.entries()) {
        // You might want to add logic here to identify related entries
        keysToRemove.push(key);
      }
      keysToRemove.forEach(key => this.removeCacheEntry(key));
    }
  }

  /** @deprecated Use {@link ClearCurrentRunCache}. */
  clearCurrentRunCache() {
    return this.ClearCurrentRunCache();
  }
  
  /**
   * Clear entire cache
   */
  private clearCache() {
    this.subAgentDataCache.clear();
    this.cacheAccessOrder = [];
  }
  
  /**
   * Update cache access order for LRU eviction
   */
  private updateCacheAccessOrder(key: string) {
    const index = this.cacheAccessOrder.indexOf(key);
    if (index > -1) {
      this.cacheAccessOrder.splice(index, 1);
    }
    this.cacheAccessOrder.push(key);
  }
  
  /**
   * Remove a cache entry
   */
  private removeCacheEntry(key: string) {
    this.subAgentDataCache.delete(key);
    const index = this.cacheAccessOrder.indexOf(key);
    if (index > -1) {
      this.cacheAccessOrder.splice(index, 1);
    }
  }
  
  /**
   * Get cache statistics for monitoring
   */
  GetCacheStats() {
    return {
      size: this.subAgentDataCache.size,
      maxSize: this.MAX_CACHE_SIZE,
      ttlMs: this.CACHE_TTL_MS,
      accessOrder: [...this.cacheAccessOrder]
    };
  }

  /** @deprecated Use {@link GetCacheStats}. */
  getCacheStats() {
    return this.GetCacheStats();
  }
  
  /**
   * Get current data snapshot
   */
  GetCurrentData(): AgentRunData {
    return {
      steps: this.stepsSubject$.value,
      subRuns: this.subRunsSubject$.value,
      actionLogs: this.actionLogsSubject$.value,
      promptRuns: this.promptRunsSubject$.value
    };
  }

  /** @deprecated Use {@link GetCurrentData}. */
  getCurrentData(): AgentRunData {
    return this.GetCurrentData();
  }
}