/**
 * Main orchestrator for database analysis
 * Can be used programmatically or via CLI
 */

import * as path from 'path';
import * as fs from 'fs/promises';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
import { DatabaseConnection, Introspector, DataSampler } from '../database/Database.js';
import { AutoDocConnectionConfig } from '../types/driver.js';
import type { BaseAutoDocDriver } from '../drivers/BaseAutoDocDriver.js';
import { PrepareIndexesForRun } from '../utils/index-hints.js';
import { ResolveExportProvider, ResolveSQLGeneratorProvider } from '../utils/provider-resolution.js';
import { TopologicalSorter } from '../database/TopologicalSorter.js';
import { StateManager } from '../state/StateManager.js';
import { IterationTracker } from '../state/IterationTracker.js';
import { PromptEngine } from '../prompts/PromptEngine.js';
import { AnalysisEngine } from './AnalysisEngine.js';
import { SQLGenerator } from '../generators/SQLGenerator.js';
import { MarkdownGenerator } from '../generators/MarkdownGenerator.js';
import { AdditionalSchemaInfoGenerator } from '../generators/AdditionalSchemaInfoGenerator.js';
import { SampleQueryGenerator } from '../generators/SampleQueryGenerator.js';
import { DataQualityReportGenerator } from '../generators/DataQualityReportGenerator.js';
import { DataQualityRunner } from '../quality/DataQualityRunner.js';
import { DBAutoDocConfig } from '../types/config.js';
import { DatabaseDocumentation, AnalysisRun, DataSamplingPhase, TableDefinition } from '../types/state.js';
import type { SampleQuery } from '../types/sample-queries.js';
import { DiscoveryTriggerAnalyzer } from '../discovery/DiscoveryTriggerAnalyzer.js';
import { DiscoveryEngine } from '../discovery/DiscoveryEngine.js';
import { OrganicKeyDetector } from '../discovery/OrganicKeyDetector.js';
import { KeyVerifier } from '../discovery/JoinProbe.js';
import { DetectedOrganicKeysOutput } from '../discovery/OrganicKeyTranslator.js';
import { PluginManager } from '../plugins/PluginManager.js';
import type { AutoDocPluginHook } from '../plugins/types.js';
import { IncrementalDiscoveryScope, IncrementalPhaseReport, SchemaDiffSummary } from '../types/incremental.js';
import { DiffSchemas } from '../incremental/SchemaDiffer.js';
import { MergeIncrementalState } from '../incremental/IncrementalStateMerger.js';
import { IncrementalAnalysisTracker } from '../incremental/IncrementalAnalysisTracker.js';

/** Tables sampled between state saves; an interrupted run resumes from the last multiple. */
const SAMPLING_CHECKPOINT_INTERVAL = 25;

export interface AnalysisOptions {
  config: DBAutoDocConfig;
  resumeFromState?: string; // Path to existing state file to resume from
  /** Path to a prior completed state.json for incremental schema-change analysis. */
  incrementalFromState?: string;
  /** Optional pre-loaded baseline state (via `StateManager.Load`), avoiding reading `incrementalFromState` twice. */
  incrementalBaselineState?: DatabaseDocumentation; // case-violation-ok-legacy-back-compat: added to a camelCase interface; its siblings and the state/config/prompt keys are camelCase
  onProgress?: (message: string, data?: any) => void;
  /** Only re-analyze tables with confidence below this threshold (used with resume) */
  reanalyzeBelowConfidence?: number;
  /** Override max iterations from config for this run */
  maxIterations?: number;
  /** Skip table data sampling pass */
  skipSampling?: boolean;
  /** Skip the data quality phase for this run: no new probes and no data quality report. Measurements already in a resumed state still inform FK pruning. */
  skipDataQuality?: boolean; // case-violation-ok-legacy-back-compat: added to a camelCase interface; its siblings and the state/config/prompt keys are camelCase
  /** Skip new SQL probes while keeping stored data quality measurements active for pruning and re-derivation */
  pruningOnly?: boolean; // case-violation-ok-legacy-back-compat: added to a camelCase interface; its siblings and the state/config/prompt keys are camelCase
}

export interface OrchestratorResult {
  success: boolean;
  state: DatabaseDocumentation;
  run: AnalysisRun;
  outputFolder: string;
  message?: string;
}

export class AnalysisOrchestrator {
  private config: DBAutoDocConfig;
  private resumeFromState?: string;
  private incrementalFromState?: string;
  private incrementalBaselineState?: DatabaseDocumentation;
  private onProgress: (message: string, data?: any) => void;
  private reanalyzeBelowConfidence?: number;
  private maxIterationsOverride?: number;
  private skipSampling?: boolean;
  private skipDataQuality?: boolean;
  private pruningOnly?: boolean;

  constructor(options: AnalysisOptions) {
    this.config = options.config;
    this.resumeFromState = options.resumeFromState;
    this.incrementalFromState = options.incrementalFromState;
    this.incrementalBaselineState = options.incrementalBaselineState;
    this.onProgress = options.onProgress || (() => {});
    this.reanalyzeBelowConfidence = options.reanalyzeBelowConfidence;
    this.maxIterationsOverride = options.maxIterations;
    this.skipSampling = options.skipSampling;
    this.skipDataQuality = options.skipDataQuality;
    this.pruningOnly = options.pruningOnly;
  }

  /**
   * Execute the full analysis workflow
   */
  public async Execute(): Promise<OrchestratorResult> {
    let db: DatabaseConnection | undefined;
    try {
      // Create run folder
      if (!this.config.output.outputDir) {
        throw new Error('output.outputDir must be specified in config');
      }
      if (this.resumeFromState && this.incrementalFromState) {
        throw new Error('Cannot specify both resumeFromState and incrementalFromState');
      }
      const runFolder = await this.createRunFolder(this.config.output.outputDir);
      const stateFilePath = path.join(runFolder, 'state.json');

      this.onProgress('Created run folder', { path: runFolder });

      // Initialize state manager
      const stateManager = new StateManager(stateFilePath);
      let state: DatabaseDocumentation;
      let previousIncrementalState: DatabaseDocumentation | undefined;
      let incrementalDiff: SchemaDiffSummary | undefined;
      let incrementalScope: IncrementalDiscoveryScope | undefined;
      let incrementalReport: IncrementalPhaseReport | undefined;

      // Load state (incremental baseline, checkpoint resume, or fresh)
      if (this.incrementalFromState) {
        this.onProgress('Loading baseline state for incremental analysis', { path: this.incrementalFromState });
        previousIncrementalState = this.incrementalBaselineState ?? await this.loadBaselineState(this.incrementalFromState);
        state = stateManager.createInitialState(this.config.database.database, this.config.database.server);
        state.incrementalFromFile = this.incrementalFromState;
      } else if (this.resumeFromState) {
        this.onProgress('Resuming from existing state', { path: this.resumeFromState });
        state = await this.loadAndMergeState(this.resumeFromState, stateManager);
      } else {
        state = await stateManager.load() || stateManager.createInitialState(
          this.config.database.database,
          this.config.database.server
        );
      }

      // Apply seedContext from config to state
      if (this.config.seedContext) {
        state.seedContext = this.config.seedContext;
      }

      // Apply ground truth descriptions to state (these are authoritative)
      this.applyGroundTruth(state, stateManager);

      // If resuming with reanalyzeBelowConfidence, mark low-confidence tables for re-analysis
      if (this.resumeFromState && this.reanalyzeBelowConfidence != null) {
        this.markLowConfidenceForReanalysis(state, this.reanalyzeBelowConfidence);
      }

      // Save initial state immediately so there's always a file on disk
      stateManager.updateSummary(state);
      await stateManager.save(state);

      // Load plugins (built-ins + config entries). An unknown plugin name fails the run here.
      const plugins = new PluginManager();
      await plugins.Load(this.config.plugins);
      const runHook = (hook: AutoDocPluginHook): Promise<void> =>
        this.runPluginHook(plugins, hook, state, stateManager, runFolder, db);
      await runHook('PreRun');

      // Connect to database
      this.onProgress('Connecting to database');
      const driverConfig: AutoDocConnectionConfig = {
        provider: (this.config.database.provider as 'sqlserver' | 'mysql' | 'postgresql' | 'oracle') || 'sqlserver',
        host: this.config.database.server,
        port: this.config.database.port,
        database: this.config.database.database,
        user: this.config.database.user,
        password: this.config.database.password,
        encrypt: this.config.database.encrypt,
        trustServerCertificate: this.config.database.trustServerCertificate,
        connectionTimeout: this.config.database.connectionTimeout,
        requestTimeout: this.config.database.requestTimeout,
        maxConnections: this.config.database.maxConnections,
        minConnections: this.config.database.minConnections,
        idleTimeoutMillis: this.config.database.idleTimeoutMillis
      };

      db = new DatabaseConnection(driverConfig);
      await db.connect();
      const testResult = await db.test();

      if (!testResult.success) {
        throw new Error(`Database connection failed: ${testResult.message}`);
      }
      this.onProgress('Connected to database', { database: this.config.database.database });
      state.database.provider = driverConfig.provider;

      if (previousIncrementalState && this.incrementalFromState) {
        const prepared = await this.prepareIncrementalState(
          previousIncrementalState,
          this.incrementalFromState,
          db.getDriver(),
          stateManager
        );
        state = prepared.State;
        state.database.provider = driverConfig.provider;
        incrementalDiff = prepared.Diff;
        incrementalScope = prepared.Scope;
        incrementalReport = prepared.Report;
      } else {
        // Introspect database (unless resuming with existing schema data)
        if (!this.resumeFromState || state.schemas.length === 0) {
          this.onProgress('Introspecting database schema');
          const driver = db.getDriver();
          const introspector = new Introspector(driver);
          const schemas = await introspector.getSchemas(this.config.schemas, this.config.tables);
          state.schemas = schemas;
          this.onProgress('Schema introspection complete', {
            schemas: schemas.length,
            tables: schemas.reduce((sum, s) => sum + s.tables.length, 0)
          });

          // Load existing descriptions from database metadata (MS_Description, etc.)
          this.onProgress('Loading existing database descriptions');
          await this.loadExistingDescriptions(state, db.getDriver(), stateManager);

          // Save state after introspection + existing descriptions
          stateManager.updateSummary(state);
          await stateManager.save(state);

        }
        await this.loadExistingIndexes(state, db.getDriver(), stateManager);
      }
      await runHook('AfterIntrospection');

      if (incrementalReport && incrementalDiff) {
        incrementalReport.SampledColumnsCount = await this.sampleIncrementalTableData(
          state,
          previousIncrementalState!,
          incrementalDiff,
          db.getDriver(),
          stateManager
        );
      } else {
        await this.sampleTableData(state, db.getDriver(), stateManager);
      }

      // Relationship Discovery Phase (if enabled)
      if (incrementalScope && incrementalDiff && incrementalReport) {
        await this.runIncrementalDiscovery(
          state,
          db.getDriver(),
          stateManager,
          incrementalDiff,
          incrementalScope,
          incrementalReport
        );
      } else {
        // Runs on both fresh and resumed runs; resumes from partial progress if interrupted
        const discoveryComplete = state.phases?.keyDetection?.completedAt != null;

        if (this.config.analysis.relationshipDiscovery?.enabled && !discoveryComplete) {
        this.onProgress('Checking if relationship discovery should run');
        const driver = db.getDriver();

        const triggerAnalysis = DiscoveryTriggerAnalyzer.analyzeSchemas(state.schemas);

        if (triggerAnalysis.ShouldRun) {
          const isResume = state.phases?.keyDetection?.progress != null;
          if (isResume) {
            this.onProgress('Resuming incomplete relationship discovery', {
              pkTablesAlreadyDone: state.phases.keyDetection!.progress!.pkTablesAnalyzed?.length || 0,
              fkTablesAlreadyDone: state.phases.keyDetection!.progress!.fkTablesAnalyzed?.length || 0,
              existingPKs: state.phases.keyDetection!.discovered.primaryKeys.length,
              existingFKs: state.phases.keyDetection!.discovered.foreignKeys.length
            });
          } else {
            this.onProgress('Relationship discovery triggered', {
              reason: triggerAnalysis.reason,
              tablesWithoutPK: triggerAnalysis.Details.tablesWithoutPK,
              actualFKs: triggerAnalysis.Details.totalFKs,
              expectedMinFKs: triggerAnalysis.Details.expectedMinFKs
            });
          }

          const discoveryEngine = new DiscoveryEngine({
            Driver: driver,
            Config: this.config.analysis.relationshipDiscovery,
            AiConfig: this.config.ai,
            schemas: state.schemas,
            SeedContext: state.seedContext ?? this.config.seedContext,
            OnProgress: this.onProgress,
            OnCheckpoint: async (phase) => {
              state.phases.keyDetection = phase;
              discoveryEngine.applyDiscoveriesToState(state, phase);
              stateManager.updateSummary(state);
              await stateManager.save(state);
            }
          });

          // Calculate token budget for discovery
          const totalTokenBudget = this.config.analysis.guardrails?.maxTokensPerRun;
          const discoveryRatio = this.config.analysis.relationshipDiscovery.tokenBudget?.ratioOfTotal || 0.25;
          const discoveryTokenBudget = totalTokenBudget
            ? Math.floor(totalTokenBudget * discoveryRatio)
            : this.config.analysis.relationshipDiscovery.tokenBudget?.maxTokens || 50000;

          // Pass existing phase for resume, or let discover() create a new one
          const discoveryResult = await discoveryEngine.discover(
            discoveryTokenBudget,
            triggerAnalysis,
            isResume ? state.phases.keyDetection : undefined
          );

          // Save to new phases structure
          state.phases.keyDetection = discoveryResult.Phase;

          // Apply discovered relationships to schema
          discoveryEngine.applyDiscoveriesToState(state, discoveryResult.Phase);

          // Merge column statistics into schema columns
          discoveryResult.StatsCache.mergeIntoSchemas(state.schemas);

          this.onProgress('Relationship discovery complete', {
            primaryKeysDiscovered: discoveryResult.Phase.discovered.primaryKeys.length,
            foreignKeysDiscovered: discoveryResult.Phase.discovered.foreignKeys.length,
            tokensUsed: discoveryResult.Phase.tokenBudget.used,
            guardrailsReached: discoveryResult.guardrailsReached,
            totalSchemas: state.schemas.length
          });

          // Save state with discovery results and stats cache
          stateManager.updateSummary(state);
          await stateManager.save(state);
        } else {
          this.onProgress('Relationship discovery skipped', {
            reason: triggerAnalysis.reason
          });
        }
      } else if (discoveryComplete) {
        this.onProgress('Relationship discovery: using completed results from prior run');
      }
      }
      // Data quality, pass 1: exact row counts, one probe per table, orphan probes for the
      // relationships known so far. Before the AfterDiscovery hook so plugins see the measurements.
      const dataQuality = new DataQualityRunner(this.config.analysis.dataQuality, {
        Driver: db.getDriver(),
        OnProgress: (message, data) => this.onProgress(message, data),
        SkipRequested: this.skipDataQuality === true,
        SkipProbes: this.pruningOnly === true,
        Save: async () => {
          stateManager.updateSummary(state);
          await stateManager.save(state);
        }
      });
      try {
        await dataQuality.RunMeasurementPass(state);
      } catch (err) {
        // Non-fatal, like organic-key detection: the documentation does not depend on it.
        this.onProgress(`Data quality measurement failed (continuing): ${(err as Error).message}`);
      }
      stateManager.updateSummary(state);
      await stateManager.save(state);
      await runHook('AfterDiscovery');

      // Topological sort
      this.onProgress('Computing dependency graph');
      const sorter = new TopologicalSorter();
      const { nodes, levels } = sorter.buildAndSort(state.schemas);
      this.onProgress('Dependency graph computed', { levels: levels.length });

      // Initialize analysis components
      const promptsDir = path.join(__dirname, '../../prompts');
      const promptEngine = new PromptEngine(this.config.ai, promptsDir);
      await promptEngine.initialize();

      const iterationTracker = new IterationTracker();
      const analysisEngine = new AnalysisEngine(this.config, promptEngine, stateManager, iterationTracker, this.onProgress, db.getDriver());

      // ONE verifier for the whole run, shared by the LLM-FK path and the organic-key
      // path. Deliberately shared rather than one each: the probe cap is the cost bound,
      // and two verifiers would mean two full allowances against a live customer
      // database. A single instance also means a candidate probed by one path is not
      // re-probed by the other.
      const keyVerifier = new KeyVerifier(
        db ? db.getDriver() : null,
        this.config.analysis.keyVerification ?? {}
      );
      analysisEngine.SetKeyVerifier(keyVerifier);
      analysisEngine.SetDataQuality(dataQuality, state);

      let incrementalTracker: IncrementalAnalysisTracker | undefined;
      if (previousIncrementalState && incrementalDiff) {
        incrementalTracker = new IncrementalAnalysisTracker({
          PreviousState: previousIncrementalState,
          CurrentState: state,
          Diff: incrementalDiff,
          Nodes: nodes,
          ConfidenceThreshold: this.config.analysis.convergence.confidenceThreshold,
          IncrementalConfig: this.config.analysis.incremental,
          ReanalyzeBelowConfidence: this.reanalyzeBelowConfidence,
          NewOrChangedTargetTables: incrementalScope?.NewOrChangedTargetTables,
        });
        analysisEngine.SetIncrementalTracker(incrementalTracker, nodes);
        this.onProgress('Incremental subgraph computed', {
          initialDirtyTables: incrementalTracker.InitialDirtyCount,
          unchangedTables: incrementalDiff.UnchangedTables.length,
        });
      }

      // Create analysis run
      const run = stateManager.createAnalysisRun(
        state,
        this.config.ai.model,
        this.config.ai.provider,
        this.config.ai.temperature || 0.1,
        undefined,
        undefined
      );

      // Mark as resumed if applicable
      if (this.resumeFromState) {
        run.resumedFromFile = this.resumeFromState;
        run.resumedAt = new Date().toISOString();
      }

      // Start analysis
      analysisEngine.startAnalysis(run);

      // Main iteration loop
      const maxIterations = this.maxIterationsOverride ?? this.config.analysis.convergence.maxIterations;
      let converged = false;
      let guardrailExceeded = false;
      if (incrementalTracker && !incrementalTracker.HasWorkInCurrentIteration()) {
        converged = true;
        iterationTracker.completeRun(run, true, 'No schema or relationship changes requiring re-analysis');
        this.onProgress('Incremental analysis: 0 dirty tables — reusing existing descriptions');
      }
      while (!converged && !guardrailExceeded && run.iterationsPerformed < maxIterations) {
        iterationTracker.incrementIteration(state, run);
        this.onProgress('Starting iteration', { iteration: run.iterationsPerformed });

        // Process each level
        for (let levelNum = 0; levelNum < levels.length; levelNum++) {
          this.onProgress('Processing level', { level: levelNum, tables: levels[levelNum].length });

          const levelResult = await analysisEngine.processLevel(state, run, levelNum, levels[levelNum]);

          if (levelResult.guardrailExceeded) {
            guardrailExceeded = true;
            this.onProgress('Guardrail exceeded — stopping iteration loop');
            break;
          }

          // Dependency-level sanity check
          // FUTURE FEATURE: Sanity checks disabled pending LLM 10M+ token context support.
          // if (this.config.analysis.sanityChecks.dependencyLevel && levels[levelNum].length > 0) {
          //   await analysisEngine.performDependencyLevelSanityCheck(state, run, levelNum, levels[levelNum]);
          // }

          // Backpropagation
          if (levelResult.triggers.length > 0 && this.config.analysis.backpropagation.enabled) {
            await analysisEngine.executeBackpropagation(state, run, levelResult.triggers);
          }

          // Save state after each level
          stateManager.updateSummary(state);
          await stateManager.save(state);
        }

        if (guardrailExceeded) break;

        if (incrementalTracker && !incrementalTracker.AdvanceToNextIteration()) {
          converged = true;
          iterationTracker.completeRun(run, true, 'Incremental analysis converged on affected subgraph');
          this.onProgress('Incremental analysis converged');
          break;
        }

        // Check convergence
        converged = analysisEngine.checkConvergence(state, run);
        if (converged) {
          this.onProgress('Analysis converged');
        }
      }
      await runHook('AfterDescriptions');

      // Data quality, pass 2: orphan probes for relationships the model proposed during the
      // description loop, so pruning sees their orphan rates.
      try {
        await dataQuality.RunRelationshipPass(state);
      } catch (err) {
        this.onProgress(`Data quality relationship probes failed (continuing): ${(err as Error).message}`);
      }

      // Sanity checks
      // FUTURE FEATURE: Schema/cross-schema sanity checks disabled.
      // Pending LLM 10M+ token context support.
      // if (this.config.analysis.sanityChecks.schemaLevel) {
      // this.onProgress('Performing schema-level sanity checks');
      // for (const schema of state.schemas) {
      // await analysisEngine.performSchemaLevelSanityCheck(state, run, schema);
      // }
      // }

      // if (this.config.analysis.sanityChecks.crossSchema && state.schemas.length > 1) {
      // this.onProgress('Performing cross-schema sanity check');
      // await analysisEngine.performCrossSchemaSanityCheck(state, run);
      // }

      const scopedPKTables = incrementalScope && incrementalTracker
        ? new Set([...incrementalScope.DirtyPKPruningTables, ...incrementalTracker.AdditionalDirtyPKTables])
        : undefined;
      const scopedFKTables = incrementalScope && incrementalTracker
        ? new Set([...incrementalScope.DirtyFKPruningTables, ...incrementalTracker.AdditionalDirtyFKTables])
        : undefined;

      // PK pruning: lock high-confidence PKs as interim ground truth, then prune the rest
      if (state.phases.keyDetection && this.config.ai.modelOverrides?.['fkPruning']) {
        const { locked: pkLocked, unlocked: pkUnlocked } = analysisEngine.lockInterimPKGroundTruth(state);
        if (pkUnlocked > 0 && (!scopedPKTables || scopedPKTables.size > 0)) {
          const { removed: pkRemoved, kept: pkKept } = await analysisEngine.prunePrimaryKeys(state, run, scopedPKTables);
          this.onProgress('PK pruning results', { locked: pkLocked, removed: pkRemoved, kept: pkKept });
        }
        stateManager.updateSummary(state);
        await stateManager.save(state);
      }

      // FK pruning: lock high-confidence FKs as interim ground truth, then prune the rest
      if (state.phases.keyDetection && this.config.ai.modelOverrides?.['fkPruning']) {
        const { locked, unlocked } = analysisEngine.lockInterimGroundTruth(state);
        if (unlocked > 0 && (!scopedFKTables || scopedFKTables.size > 0)) {
          const { removed, kept } = await analysisEngine.pruneForeignKeys(state, run, scopedFKTables);
          this.onProgress('FK pruning results', { locked, removed, kept });
        }
        stateManager.updateSummary(state);
        await stateManager.save(state);
      }
      if (incrementalTracker) {
        sorter.buildAndSort(state.schemas);
      }
      // Final data quality findings: derived after pruning, so no finding describes a removed key.
      try {
        dataQuality.DeriveAndStore(state);
      } catch (err) {
        this.onProgress(`Data quality findings failed (continuing): ${(err as Error).message}`);
      }
      stateManager.updateSummary(state);
      await stateManager.save(state);
      await runHook('AfterPruning');

      // Complete run
      if (!converged) {
        const reason = guardrailExceeded
          ? 'Guardrail limit exceeded (duration/tokens/cost)'
          : 'Max iterations reached';
        iterationTracker.completeRun(run, false, reason);
      }

      // Sample Query Generation (if enabled)
      if (this.config.analysis.sampleQueryGeneration?.enabled) {
        const skipQueries = incrementalDiff && !incrementalDiff.HasChanges && state.sampleQueries?.status === 'completed';
        if (!skipQueries) {
          this.onProgress('Generating sample queries');
          await this.generateSampleQueries(state, promptEngine, db.getDriver(), stateManager, incrementalDiff);
          stateManager.updateSummary(state);
          await stateManager.save(state);
        }
      }

      // ── Organic Key Detection Phase (OPTIONAL) ─────────────────────────────
      // Runs AFTER descriptions + PK/FK discovery, only when explicitly enabled.
      // Clusters columns across tables/schemas by shared business identity (email,
      // phone, customer id, …) using normalized descriptions → embeddings →
      // clustering → per-concept split. Output is persisted into state.json AND
      // fed to the additionalSchemaInfo generator so CodeGen writes the
      // EntityOrganicKey / EntityOrganicKeyRelatedEntity metadata.
      let organicKeyOutput: DetectedOrganicKeysOutput | undefined;
      const hasStatistics = state.schemas.some(schema => schema.tables.some(table => this.tableHasStatistics(table)));
      if (this.config.analysis.organicKeyDetection?.enabled && !hasStatistics) {
        // The semantic prefilter's cardinality gate only applies to columns that carry statistics;
        // without any, every column would become a candidate and the normalizer fan-out is unbounded.
        const warning = 'Organic-key detection skipped: it needs column statistics and no table has been sampled';
        console.warn(warning);
        this.onProgress(warning);
      } else if (this.config.analysis.organicKeyDetection?.enabled) {
        this.onProgress('Running organic-key detection');
        try {
          const detector = new OrganicKeyDetector(
            this.config.analysis.organicKeyDetection,
            this.config.ai,
            this.config.database.provider,
            keyVerifier,
            { AutoCreateRelatedViewOnForm: this.config.analysis.organicKeyDetection.autoCreateRelatedViewOnForm },
          );
          const okResult = await detector.detect(state, {
            OnProgress: (msg) => this.onProgress(msg),
          });
          state.organicKeyClusters = okResult.clusters;
          state.phases.organicKeyDetection = okResult.Phase;
          organicKeyOutput = okResult.output;
          if (incrementalReport) {
            incrementalReport.OrganicKeysNormalizedTablesCount = okResult.Summary.tablesNormalizedCount;
            incrementalReport.OrganicKeysCachedTablesCount = okResult.Summary.tablesCachedCount;
          }
          this.onProgress('Organic-key detection complete', {
            clustersFound: okResult.Summary.clustersFound,
            clustersEmitted: okResult.Summary.clustersEmitted,
            outputKeys: okResult.Summary.outputKeys,
            clustersDroppedUnverified: okResult.Summary.clustersDroppedUnverified,
            membersDroppedUnverified: okResult.Summary.membersDroppedUnverified,
            conceptsSkippedUnanchored: okResult.Summary.conceptsSkippedUnanchored,
            probesUsed: okResult.Summary.probesUsed,
            probesAllowed: okResult.Summary.probesAllowed,
          });
        } catch (err) {
          // Non-fatal — organic-key detection is optional enrichment. Log and continue.
          this.onProgress(`Organic-key detection failed (continuing): ${(err as Error).message}`);
        }
      }

      if (incrementalReport && incrementalTracker) {
        incrementalReport.TablesAnalyzedCount = incrementalTracker.TablesAnalyzedCount;
        incrementalReport.TablesSkippedUnchangedCount = incrementalTracker.TablesSkippedCount;
        incrementalReport.PropagatedTablesCount = incrementalTracker.PropagatedTablesCount;
        incrementalReport.CompletedAt = new Date().toISOString();
        state.phases.incremental = incrementalReport;
      }

      // Last plugin hook, while the database connection is still open
      await runHook('PostRun');

      // Final state update
      stateManager.updateSummary(state);
      await stateManager.save(state);

      // Export SQL and Markdown
      this.onProgress('Exporting documentation files');
      const exportProvider = ResolveExportProvider(undefined, state.database.provider, this.config.database.provider);
      const sqlGen = new SQLGenerator();
      const sql = sqlGen.Generate(state, {
        provider: ResolveSQLGeneratorProvider(exportProvider)
      });
      const sqlPath = path.join(runFolder, 'extended-props.sql');
      await fs.writeFile(sqlPath, sql, 'utf-8');

      const mdGen = new MarkdownGenerator();
      const markdown = mdGen.generate(state);
      const mdPath = path.join(runFolder, 'summary.md');
      await fs.writeFile(mdPath, markdown, 'utf-8');

      // Generate additionalSchemaInfo.json for CodeGen soft FK/PK + organic key support
      const schemaInfoGen = new AdditionalSchemaInfoGenerator();
      const schemaInfo = schemaInfoGen.Generate(state, {
        OrganicKeys: organicKeyOutput,
        Provider: exportProvider,
        FoldSpellingVariants: dataQuality.IsActive(state) && dataQuality.Config.Checks.CaseWhitespaceVariants,
      });
      const schemaInfoPath = path.join(runFolder, 'additionalSchemaInfo.json');
      await fs.writeFile(schemaInfoPath, schemaInfo, 'utf-8');

      const qualityGen = new DataQualityReportGenerator();
      if (dataQuality.IsActive(state) && qualityGen.HasReport(state)) {
        await fs.writeFile(path.join(runFolder, 'data-quality.md'), qualityGen.GenerateMarkdown(state), 'utf-8');
        await fs.writeFile(path.join(runFolder, 'data-quality.json'), qualityGen.GenerateJson(state), 'utf-8');
      }

      // Close database
      await db.close();

      this.onProgress('Analysis complete', {
        iterations: run.iterationsPerformed,
        tokens: run.totalTokensUsed,
        cost: run.estimatedCost
      });

      return {
        success: true,
        state,
        run,
        outputFolder: runFolder
      };

    } catch (error) {
      if (db) {
        await db.close().catch(() => { /* best-effort cleanup after an already-failed run */ });
      }
      return {
        success: false,
        state: {} as DatabaseDocumentation,
        run: {} as AnalysisRun,
        outputFolder: '',
        message: (error as Error).message
      };
    }
  }

  /** @deprecated Use {@link Execute}. */
  public async execute(): Promise<OrchestratorResult> {
    return this.Execute();
  }

  /**
   * Runs one plugin hook and persists whatever the plugins recorded. A no-op when no plugins
   * are loaded, so runs without plugins write exactly the state files they did before.
   */
  private async runPluginHook(
    plugins: PluginManager,
    hook: AutoDocPluginHook,
    state: DatabaseDocumentation,
    stateManager: StateManager,
    runFolder: string,
    db: DatabaseConnection | undefined
  ): Promise<void> {
    if (plugins.Plugins.length === 0) {
      return;
    }
    this.onProgress(`Running plugins: ${hook}`);
    await plugins.RunHook(hook, {
      State: state,
      Config: this.config,
      Driver: db?.getDriver(),
      RunFolder: runFolder,
      Log: (message: string) => this.onProgress(message)
    });
    stateManager.updateSummary(state);
    await stateManager.save(state);
  }

  /**
   * Stores each table's existing indexes in the state so the LLM passes can use them as key
   * evidence. Runs on resumed runs too, for tables whose indexes were never read.
   */
  private async loadExistingIndexes(
    state: DatabaseDocumentation,
    driver: BaseAutoDocDriver,
    stateManager: StateManager
  ): Promise<void> {
    const schemas = PrepareIndexesForRun(state.schemas, this.config.analysis.useExistingIndexes);
    if (schemas.length === 0) {
      return;
    }
    this.onProgress('Reading existing indexes');
    const failed = await new Introspector(driver).LoadIndexes(schemas);
    for (const f of failed) {
      this.onProgress(`Warning: could not read indexes for schema ${f.SchemaName}: ${f.Error}`, f);
    }
    // Totals cover every table in the state, so a resumed run also counts tables loaded earlier.
    const allTables = state.schemas.flatMap((s) => s.tables);
    this.onProgress('Existing indexes loaded', {
      tables: allTables.filter((t) => t.indexes !== undefined).length,
      indexes: allTables.reduce((sum, t) => sum + (t.indexes?.length ?? 0), 0),
      newlyLoadedTables: schemas.flatMap((s) => s.tables).filter((t) => t.indexes !== undefined).length
    });
    stateManager.updateSummary(state);
    await stateManager.save(state);
  }

  /**
   * Load existing state and prepare for resumption (running StateManager legacy upgrades).
   */
  protected async loadAndMergeState(
    resumePath: string,
    _stateManager: StateManager
  ): Promise<DatabaseDocumentation> {
    const existingState = await new StateManager(resumePath).Load();
    if (!existingState) {
      throw new Error(`State file not found: ${resumePath}`);
    }
    existingState.resumedFromFile = resumePath;
    return existingState;
  }

  /** Load a completed state file as the baseline for an incremental schema-evolution run (with legacy upgrades). */
  protected async loadBaselineState(incrementalPath: string): Promise<DatabaseDocumentation> {
    const baseline = await new StateManager(incrementalPath).Load();
    if (!baseline) {
      throw new Error(`Baseline state file not found: ${incrementalPath}`);
    }
    return baseline;
  }

  private async prepareIncrementalState(
    previousState: DatabaseDocumentation,
    baseStateFile: string,
    driver: BaseAutoDocDriver,
    stateManager: StateManager
  ): Promise<{
    State: DatabaseDocumentation;
    Diff: SchemaDiffSummary;
    Scope: IncrementalDiscoveryScope;
    Report: IncrementalPhaseReport;
  }> {
    const startedAt = new Date().toISOString();
    const liveSchemas = await this.introspectLiveSchemasForDiff(driver);
    const diff = DiffSchemas(previousState, liveSchemas, this.config.analysis.incremental);
    this.onProgress('Computed incremental schema diff', {
      addedTables: diff.AddedTables.length,
      removedTables: diff.RemovedTables.length,
      modifiedTables: diff.ModifiedTables.length,
      unchangedTables: diff.UnchangedTables.length,
    });

    const merged = MergeIncrementalState(previousState, liveSchemas, diff, {
      BaseStateFile: baseStateFile,
      PrimaryKeyMinConfidence: this.config.analysis.relationshipDiscovery?.confidence?.primaryKeyMinimum,
      ForeignKeyMinConfidence: this.config.analysis.relationshipDiscovery?.confidence?.foreignKeyMinimum,
    });
    await this.enrichMergedIncrementalState(merged.State, diff, driver, stateManager);
    const report = this.buildInitialIncrementalReport(baseStateFile, startedAt, diff, merged.DiscoveryScope);
    return { State: merged.State, Diff: diff, Scope: merged.DiscoveryScope, Report: report };
  }

  private async introspectLiveSchemasForDiff(driver: BaseAutoDocDriver): Promise<DatabaseDocumentation['schemas']> {
    this.onProgress('Introspecting live database schema for incremental diff');
    const introspector = new Introspector(driver);
    const liveSchemas = await introspector.getSchemas(this.config.schemas, this.config.tables);
    const indexSchemas = PrepareIndexesForRun(liveSchemas, this.config.analysis.useExistingIndexes);
    if (indexSchemas.length > 0) {
      await introspector.LoadIndexes(indexSchemas);
    }
    return liveSchemas;
  }

  private async enrichMergedIncrementalState(
    state: DatabaseDocumentation,
    diff: SchemaDiffSummary,
    driver: BaseAutoDocDriver,
    stateManager: StateManager
  ): Promise<void> {
    if (this.config.seedContext) {
      state.seedContext = this.config.seedContext;
    }
    if (diff.AddedTables.length > 0 || diff.ModifiedTables.some(t => t.AddedColumns.length > 0)) {
      const targetTableKeys = new Set([
        ...diff.AddedTables.map(t => t.toLowerCase()),
        ...diff.ModifiedTables.filter(t => t.AddedColumns.length > 0).map(t => t.TableKey.toLowerCase()),
      ]);
      await this.loadExistingDescriptionsForTables(state, driver, stateManager, targetTableKeys);
    }
    this.applyGroundTruth(state, stateManager);
    if (this.reanalyzeBelowConfidence != null) {
      this.markLowConfidenceForReanalysis(state, this.reanalyzeBelowConfidence);
    }
    stateManager.updateSummary(state);
    await stateManager.save(state);
  }

  private buildInitialIncrementalReport(
    baseStateFile: string,
    startedAt: string,
    diff: SchemaDiffSummary,
    scope: IncrementalDiscoveryScope
  ): IncrementalPhaseReport {
    return {
      BaseStateFile: baseStateFile,
      StartedAt: startedAt,
      Diff: diff,
      ReusedTablesCount: diff.UnchangedTables.length,
      SampledColumnsCount: 0,
      PKDetectionTablesRun: 0,
      FKDetectionFullTablesRun: 0,
      FKDetectionTargetedTablesRun: 0,
      StalePKsRemoved: scope.StalePKsRemoved,
      StaleFKsRemoved: scope.StaleFKsRemoved,
      TablesAnalyzedCount: 0,
      TablesSkippedUnchangedCount: 0,
      PropagatedTablesCount: 0,
    };
  }

  private async loadExistingDescriptionsForTables(
    state: DatabaseDocumentation,
    driver: BaseAutoDocDriver,
    stateManager: StateManager,
    lowerTableKeys: Set<string>
  ): Promise<void> {
    for (const schema of state.schemas) {
      for (const table of schema.tables) {
        if (!lowerTableKeys.has(`${schema.name}.${table.name}`.toLowerCase())) continue;
        await this.loadTableCatalogDescriptions(schema.name, table, driver, stateManager);
      }
    }
  }

  private async loadTableCatalogDescriptions(
    schemaName: string,
    table: TableDefinition,
    driver: BaseAutoDocDriver,
    stateManager: StateManager
  ): Promise<void> {
    try {
      const descriptions = await driver.getExistingDescriptions(schemaName, table.name);
      for (const desc of descriptions) {
        if (!desc.description || desc.description.trim().length === 0) continue;
        if (desc.target === 'table' && !table.description) {
          stateManager.updateTableDescription(table, desc.description, 'Loaded from existing database metadata', 0.5, 'existing_db', 'existing_db_description');
        } else if (desc.target === 'column' && desc.targetName) {
          const col = table.columns.find(c => c.name === desc.targetName);
          if (col && !col.description) {
            stateManager.updateColumnDescription(col, desc.description, 'Loaded from existing database metadata', 'existing_db');
          }
        }
      }
    } catch (error) {
      console.warn(`Warning: Could not load existing descriptions for ${schemaName}.${table.name}: ${(error as Error).message}`);
    }
  }

  private async sampleIncrementalTableData(
    state: DatabaseDocumentation,
    previousState: DatabaseDocumentation,
    diff: SchemaDiffSummary,
    driver: BaseAutoDocDriver,
    stateManager: StateManager
  ): Promise<number> {
    const totalTables = state.schemas.reduce((sum, s) => sum + s.tables.length, 0);
    const skipRequested = this.skipSampling === true || this.config.analysis.skipSampling === true;
    const skipInherited = this.skipSampling === undefined && previousState.phases?.dataSampling?.status === 'skipped';
    if (skipRequested || skipInherited) {
      state.phases.dataSampling = {
        status: 'skipped',
        startedAt: new Date().toISOString(),
        sampledTables: previousState.phases?.dataSampling?.sampledTables ?? 0,
        totalTables,
      };
      this.onProgress('Table data sampling skipped');
      return 0;
    }

    const pending = this.collectIncrementalSamplingTargets(state, diff);
    if (pending.length === 0) {
      state.phases.dataSampling = {
        status: 'completed',
        startedAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
        sampledTables: totalTables,
        totalTables,
      };
      this.onProgress('Incremental sampling: 0 modified/added columns need statistics');
      return 0;
    }

    return this.executeIncrementalSamplingBatches(state, pending, totalTables, driver, stateManager);
  }

  /**
   * Collect only added tables, newly populated tables, and added/resampled columns on modified tables.
   * Unchanged tables are skipped even if they carry unsamplable columns (`binary`/`xml`) with `statistics === undefined`.
   */
  private collectIncrementalSamplingTargets(
    state: DatabaseDocumentation,
    diff: SchemaDiffSummary
  ): Array<{ schema: DatabaseDocumentation['schemas'][number]; table: TableDefinition; columnsToSample: TableDefinition['columns'] }> {
    const addedLower = new Set(diff.AddedTables.map(t => t.toLowerCase()));
    const modByLower = new Map(diff.ModifiedTables.map(m => [m.TableKey.toLowerCase(), m]));
    const pending: Array<{ schema: DatabaseDocumentation['schemas'][number]; table: TableDefinition; columnsToSample: TableDefinition['columns'] }> = [];

    for (const schema of state.schemas) {
      for (const table of schema.tables) {
        const lowerKey = `${schema.name}.${table.name}`.toLowerCase();
        if (addedLower.has(lowerKey)) {
          const cols = table.columns.filter(c => c.statistics === undefined);
          if (cols.length > 0) pending.push({ schema, table, columnsToSample: cols });
          continue;
        }
        const mod = modByLower.get(lowerKey);
        if (!mod) continue;
        if (mod.PopulatedFromEmpty) {
          const cols = table.columns.filter(c => c.statistics === undefined);
          if (cols.length > 0) pending.push({ schema, table, columnsToSample: cols });
          continue;
        }
        const deltaCols = new Set([
          ...mod.AddedColumns.map(c => c.toLowerCase()),
          ...mod.ModifiedColumns.filter(m => m.RequiresResampling).map(m => m.ColumnName.toLowerCase()),
        ]);
        const cols = table.columns.filter(c => deltaCols.has(c.name.toLowerCase()) && c.statistics === undefined);
        if (cols.length > 0) pending.push({ schema, table, columnsToSample: cols });
      }
    }
    return pending;
  }

  private async executeIncrementalSamplingBatches(
    state: DatabaseDocumentation,
    pending: Array<{ schema: DatabaseDocumentation['schemas'][number]; table: TableDefinition; columnsToSample: TableDefinition['columns'] }>,
    totalTables: number,
    driver: BaseAutoDocDriver,
    stateManager: StateManager
  ): Promise<number> {
    this.onProgress('Sampling delta columns for incremental run', { tablesWithNewOrChangedColumns: pending.length });
    const sampler = new DataSampler(driver, this.config.analysis);
    let sampledColumns = 0;
    let samplingErrors = 0;

    for (let i = 0; i < pending.length; i++) {
      const { schema, table, columnsToSample } = pending[i];
      try {
        await sampler.analyzeTable(schema.name, table.name, columnsToSample);
        sampledColumns += columnsToSample.filter(c => c.statistics !== undefined).length;
      } catch (error) {
        samplingErrors++;
        this.onProgress(`Warning: Failed to sample delta columns for ${schema.name}.${table.name}: ${(error as Error).message}`);
      }
      if ((i + 1) % SAMPLING_CHECKPOINT_INTERVAL === 0) {
        stateManager.updateSummary(state);
        await stateManager.save(state);
      }
    }

    state.phases.dataSampling = {
      status: samplingErrors === 0 ? 'completed' : 'partial',
      startedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      sampledTables: totalTables - samplingErrors,
      totalTables,
    };
    stateManager.updateSummary(state);
    await stateManager.save(state);
    return sampledColumns;
  }

  private async runIncrementalDiscovery(
    state: DatabaseDocumentation,
    driver: BaseAutoDocDriver,
    stateManager: StateManager,
    diff: SchemaDiffSummary,
    scope: IncrementalDiscoveryScope,
    report: IncrementalPhaseReport
  ): Promise<void> {
    if (!this.config.analysis.relationshipDiscovery?.enabled) return;

    const hasDiscoveryDelta =
      scope.PKTablesToAnalyze.size > 0 ||
      scope.FullFKScanTables.size > 0 ||
      scope.FullFKSourceColumnsByTable.size > 0 ||
      scope.NewOrChangedTargetTables.size > 0;
    if (!hasDiscoveryDelta) {
      this.onProgress('Incremental relationship discovery: no key-affecting schema changes');
      return;
    }

    const triggerAnalysis = DiscoveryTriggerAnalyzer.analyzeSchemas(state.schemas);
    const shouldRun = diff.HasChanges || triggerAnalysis.ShouldRun;
    if (!shouldRun) return;

    const discoveryEngine = new DiscoveryEngine({
      Driver: driver,
      Config: this.config.analysis.relationshipDiscovery,
      AiConfig: this.config.ai,
      schemas: state.schemas,
      SeedContext: state.seedContext ?? this.config.seedContext,
      OnProgress: this.onProgress,
      OnCheckpoint: async (phase) => {
        state.phases.keyDetection = phase;
        discoveryEngine.applyDiscoveriesToState(state, phase);
        stateManager.updateSummary(state);
        await stateManager.save(state);
      }
    });

    const totalBudget = this.config.analysis.guardrails?.maxTokensPerRun;
    const ratio = this.config.analysis.relationshipDiscovery.tokenBudget?.ratioOfTotal || 0.25;
    const budget = totalBudget
      ? Math.floor(totalBudget * ratio)
      : this.config.analysis.relationshipDiscovery.tokenBudget?.maxTokens || 50000;

    const res = await discoveryEngine.DiscoverIncremental(budget, triggerAnalysis, scope);
    state.phases.keyDetection = res.Phase;
    discoveryEngine.applyDiscoveriesToState(state, res.Phase);
    res.StatsCache.mergeIntoSchemas(state.schemas);

    report.PKDetectionTablesRun = res.PKTablesRun;
    report.FKDetectionFullTablesRun = res.FKFullTablesRun;
    report.FKDetectionTargetedTablesRun = res.FKTargetedTablesRun;

    stateManager.updateSummary(state);
    await stateManager.save(state);
  }

  /**
   * Sample table data (row counts, distinct counts, sample values) into the state.
   *
   * A fresh run samples every table. A resume samples only the tables whose columns carry no
   * statistics, so an interrupted pass continues from its last checkpoint — unless the state records
   * that its run skipped sampling, in which case the resume honours that choice.
   */
  private async sampleTableData(state: DatabaseDocumentation, driver: BaseAutoDocDriver, stateManager: StateManager): Promise<void> {
    const totalTables = state.schemas.reduce((sum, s) => sum + s.tables.length, 0);
    const previous = state.phases.dataSampling;
    const skipRequested = this.skipSampling === true || this.config.analysis.skipSampling === true;
    const skipInherited = this.resumeFromState != null && previous?.status === 'skipped';

    if (skipRequested || skipInherited) {
      this.onProgress(skipInherited && !skipRequested
        ? 'Table data sampling skipped (the resumed run skipped it; pass no --resume, or run analyze without --skip-sampling on a fresh run, to sample)'
        : 'Table data sampling skipped');
      state.phases.dataSampling = {
        status: 'skipped',
        startedAt: previous?.startedAt ?? new Date().toISOString(),
        sampledTables: previous?.sampledTables ?? 0,
        totalTables,
      };
      return;
    }

    const pending = state.schemas
      .flatMap(schema => schema.tables.map(table => ({ schema, table })))
      .filter(({ table }) => !this.resumeFromState || !this.tableHasStatistics(table));

    if (pending.length === 0) {
      this.onProgress('Table data already sampled', { tables: totalTables });
      state.phases.dataSampling = {
        status: 'completed',
        startedAt: previous?.startedAt ?? new Date().toISOString(),
        completedAt: new Date().toISOString(),
        sampledTables: totalTables,
        totalTables,
      };
      return;
    }
    if (this.resumeFromState && pending.length < totalTables) {
      this.onProgress(`Resuming table data sampling: ${pending.length} of ${totalTables} tables have no statistics yet`, {
        pending: pending.length, total: totalTables
      });
    }

    const phase: DataSamplingPhase = {
      status: 'partial',
      startedAt: previous?.startedAt ?? new Date().toISOString(),
      sampledTables: totalTables - pending.length,
      totalTables,
    };
    state.phases.dataSampling = phase;

    this.onProgress('Analyzing table data');
    const sampler = new DataSampler(driver, this.config.analysis);
    let samplingErrors = 0;
    let tableIndex = 0;
    for (const { schema, table } of pending) {
      tableIndex++;
      this.onProgress(`Sampling table data [${tableIndex}/${pending.length}]: ${schema.name}.${table.name}`);
      try {
        await sampler.analyzeTable(schema.name, table.name, table.columns);
        phase.sampledTables++;
      } catch (error) {
        samplingErrors++;
        const errorMsg = `Warning: Failed to analyze data for ${schema.name}.${table.name}: ${(error as Error).message}`;
        console.error(errorMsg);
        this.onProgress(errorMsg, { schema: schema.name, table: table.name, error: (error as Error).message });
        // Continue with next table - partial data better than no data
      }

      // Checkpoint so an interrupted run resumes from here instead of from the start
      if (tableIndex % SAMPLING_CHECKPOINT_INTERVAL === 0) {
        stateManager.updateSummary(state);
        await stateManager.save(state);
      }
    }
    this.onProgress('Data analysis complete', {
      tablesAnalyzed: pending.length - samplingErrors,
      errors: samplingErrors
    });

    // A table whose sampling failed carries no statistics, so a later --resume picks it up again;
    // the phase stays 'partial' so the state file says so instead of claiming a full pass.
    phase.status = samplingErrors === 0 ? 'completed' : 'partial';
    phase.completedAt = new Date().toISOString();
    stateManager.updateSummary(state);
    await stateManager.save(state);
  }

  /** A table counts as sampled once any of its columns carries statistics. */
  private tableHasStatistics(table: TableDefinition): boolean {
    return table.columns.some(column => column.statistics !== undefined);
  }

  /**
   * Create run-numbered folder for this analysis run
   */
  private async createRunFolder(outputDir: string): Promise<string> {
    await fs.mkdir(outputDir, { recursive: true });

    // Determine next run number
    const entries = await fs.readdir(outputDir, { withFileTypes: true });
    const runNumbers = entries
      .filter(e => e.isDirectory())
      .map(e => {
        const match = e.name.match(/^run-(\d+)$/);
        return match ? parseInt(match[1], 10) : 0;
      })
      .filter(n => n > 0);

    const nextRunNumber = runNumbers.length > 0 ? Math.max(...runNumbers) + 1 : 1;
    const runFolder = path.join(outputDir, `run-${nextRunNumber}`);

    await fs.mkdir(runFolder, { recursive: true });

    return runFolder;
  }

  /**
   * Load existing descriptions from database metadata (e.g., MS_Description in SQL Server)
   * and use them as initial descriptions for tables and columns.
   */
  private async loadExistingDescriptions(
    state: DatabaseDocumentation,
    driver: import('../drivers/BaseAutoDocDriver.js').BaseAutoDocDriver,
    stateManager: StateManager
  ): Promise<void> {
    let loaded = 0;

    for (const schema of state.schemas) {
      for (const table of schema.tables) {
        try {
          const descriptions = await driver.getExistingDescriptions(schema.name, table.name);

          for (const desc of descriptions) {
            if (!desc.description || desc.description.trim().length === 0) continue;

            if (desc.target === 'table') {
              // Only apply if no description exists yet
              if (!table.description) {
                stateManager.updateTableDescription(
                  table,
                  desc.description,
                  'Loaded from existing database metadata',
                  0.5, // Medium confidence since we don't know the quality
                  'existing_db',
                  'existing_db_description'
                );
                loaded++;
              }
            } else if (desc.target === 'column' && desc.targetName) {
              const column = table.columns.find(c => c.name === desc.targetName);
              if (column && !column.description) {
                stateManager.updateColumnDescription(
                  column,
                  desc.description,
                  'Loaded from existing database metadata',
                  'existing_db'
                );
                loaded++;
              }
            }
          }
        } catch (error) {
          // Non-fatal — continue with other tables
          console.warn(`Warning: Could not load existing descriptions for ${schema.name}.${table.name}: ${(error as Error).message}`);
        }
      }
    }

    if (loaded > 0) {
      this.onProgress('Loaded existing descriptions', { descriptionsLoaded: loaded });
    }
  }

  /**
   * Apply ground truth descriptions from config to state.
   * Ground truth entries are stored as description iterations with isGroundTruth=true
   * and the table/column is marked as userApproved so the analysis engine skips it.
   */
  private applyGroundTruth(state: DatabaseDocumentation, stateManager: StateManager): void {
    const gt = this.config.groundTruth;
    if (!gt) return;

    let applied = 0;

    // Apply schema-level ground truth
    if (gt.schemas) {
      for (const [schemaName, schemaGT] of Object.entries(gt.schemas)) {
        const schema = state.schemas.find(s => s.name === schemaName);
        if (schema && schemaGT.description) {
          schema.description = schemaGT.description;
          schema.descriptionIterations.push({
            description: schemaGT.description,
            reasoning: 'User-provided ground truth',
            generatedAt: new Date().toISOString(),
            modelUsed: 'ground_truth',
            confidence: 1.0,
            triggeredBy: 'ground_truth',
            isGroundTruth: true
          });
          applied++;
        }
      }
    }

    // Apply table-level and column-level ground truth
    if (gt.tables) {
      for (const [tableKey, tableGT] of Object.entries(gt.tables)) {
        const [schemaName, tableName] = tableKey.split('.');
        const table = stateManager.findTable(state, schemaName, tableName);
        if (!table) continue;

        if (tableGT.description) {
          table.description = tableGT.description;
          table.userDescription = tableGT.description;
          table.userApproved = true;
          table.descriptionIterations.push({
            description: tableGT.description,
            reasoning: tableGT.notes || 'User-provided ground truth',
            generatedAt: new Date().toISOString(),
            modelUsed: 'ground_truth',
            confidence: 1.0,
            triggeredBy: 'ground_truth',
            isGroundTruth: true
          });
          applied++;
        }

        // Apply column-level ground truth
        if (tableGT.columns) {
          for (const [colName, colGT] of Object.entries(tableGT.columns)) {
            const column = table.columns.find(c => c.name === colName);
            if (column && colGT.description) {
              column.description = colGT.description;
              column.userDescription = colGT.description;
              column.userApproved = true;
              column.descriptionIterations.push({
                description: colGT.description,
                reasoning: colGT.notes || 'User-provided ground truth',
                generatedAt: new Date().toISOString(),
                modelUsed: 'ground_truth',
                confidence: 1.0,
                triggeredBy: 'ground_truth',
                isGroundTruth: true
              });
              applied++;
            }
          }
        }
      }
    }

    if (applied > 0) {
      this.onProgress('Ground truth applied', { descriptionsApplied: applied });
    }
  }

  /**
   * Mark low-confidence tables for re-analysis by clearing their userApproved flag.
   * Used when resuming with --reanalyze-below-confidence.
   */
  private markLowConfidenceForReanalysis(state: DatabaseDocumentation, threshold: number): void {
    let marked = 0;
    for (const schema of state.schemas) {
      for (const table of schema.tables) {
        // Don't touch ground truth tables
        const hasGroundTruth = table.descriptionIterations.some(i => i.isGroundTruth);
        if (hasGroundTruth) continue;

        if (table.descriptionIterations.length > 0) {
          const latest = table.descriptionIterations[table.descriptionIterations.length - 1];
          const confidence = latest.confidence ?? 0;
          if (confidence < threshold) {
            table.userApproved = false;
            marked++;
          }
        }
      }
    }

    if (marked > 0) {
      this.onProgress('Marked tables for re-analysis', { tablesMarked: marked, belowConfidence: threshold });
    }
  }

  /**
   * Generate sample queries for AI agents (like Skip)
   */
  private async generateSampleQueries(
    state: DatabaseDocumentation,
    promptEngine: PromptEngine,
    driver: BaseAutoDocDriver,
    stateManager: StateManager,
    incrementalDiff?: SchemaDiffSummary
  ): Promise<void> {
    const config = this.config.analysis.sampleQueryGeneration;
    if (!config) return;

    const targetSchemas = incrementalDiff
      ? this.filterSchemasForIncrementalQueries(state.schemas, incrementalDiff)
      : state.schemas;
    if (targetSchemas.length === 0) return;

    const retainedQueries = incrementalDiff ? [...(state.sampleQueries?.queries ?? [])] : [];
    const model = this.config.ai.model;
    const effortLevel = this.config.ai.effortLevel || 75;
    const maxTokens = this.config.ai.maxTokens || 16000;

    const generator = new SampleQueryGenerator(config, promptEngine, driver, model, stateManager, effortLevel, maxTokens, this.config.ai.pricing);

    try {
      const result = await generator.generateQueries(targetSchemas);
      const savedByGenerator = await stateManager.load();
      if (savedByGenerator?.phases?.queryGeneration) {
        state.phases.queryGeneration = savedByGenerator.phases.queryGeneration;
      }

      if (result.Success) {
        const mergedQueries = AnalysisOrchestrator.MergeSampleQueries(retainedQueries, result.Queries);
        state.sampleQueries = {
          generatedAt: savedByGenerator?.sampleQueries?.generatedAt ?? new Date().toISOString(),
          status: savedByGenerator?.sampleQueries?.status ?? 'completed',
          queries: mergedQueries,
          summary: {
            ...result.Summary,
            totalQueriesGenerated: mergedQueries.length,
          },
          modelUsed: model,
        };
        this.onProgress('Sample queries generated', {
          total: mergedQueries.length,
          validated: result.Summary.queriesValidated,
          tokens: result.Summary.tokensUsed,
          cost: result.Summary.estimatedCost
        });
      } else {
        if (savedByGenerator?.sampleQueries && retainedQueries.length === 0) {
          state.sampleQueries = savedByGenerator.sampleQueries;
        }
        // Phase already marked as failed in state by generator
        this.onProgress('Sample query generation failed', {
          error: result.ErrorMessage
        });
      }
    } catch (error) {
      // Unexpected error - generator should have caught this but handle anyway
      const errorState = await stateManager.load();
      if (errorState && !errorState.phases.queryGeneration) {
        errorState.phases.queryGeneration = {
          startedAt: new Date().toISOString(),
          completedAt: new Date().toISOString(),
          status: 'failed',
          queriesGenerated: 0,
          tokensUsed: 0,
          inputTokens: 0,
          outputTokens: 0,
          estimatedCost: 0,
          errorMessage: (error as Error).message
        };
        await stateManager.save(errorState);
      }

      this.onProgress('Sample query generation error', {
        error: (error as Error).message
      });
    }
  }

  /**
   * Combine retained sample queries (for unchanged tables) with newly generated queries
   * (for changed tables). Model-authored IDs can collide across runs, so colliding new
   * queries are re-ID'd rather than dropped.
   */
  public static MergeSampleQueries(retained: SampleQuery[], generated: SampleQuery[]): SampleQuery[] {
    const merged: SampleQuery[] = [...retained];
    const usedIds = new Set(retained.map(q => q.id));
    for (const q of generated) {
      if (!usedIds.has(q.id)) {
        usedIds.add(q.id);
        merged.push(q);
        continue;
      }
      let suffix = 2;
      let candidateId = `${q.id}-${suffix}`;
      while (usedIds.has(candidateId)) {
        suffix++;
        candidateId = `${q.id}-${suffix}`;
      }
      usedIds.add(candidateId);
      merged.push({ ...q, id: candidateId });
    }
    return merged;
  }

  private filterSchemasForIncrementalQueries(
    schemas: DatabaseDocumentation['schemas'],
    diff: SchemaDiffSummary
  ): DatabaseDocumentation['schemas'] {
    const dirtySet = new Set([
      ...diff.AddedTables.map(t => t.toLowerCase()),
      ...diff.ModifiedTables.map(t => t.TableKey.toLowerCase()),
    ]);
    return schemas
      .map(s => ({
        ...s,
        tables: s.tables.filter(t => dirtySet.has(`${s.name}.${t.name}`.toLowerCase())),
      }))
      .filter(s => s.tables.length > 0);
  }
}
