/**
 * Main analysis orchestrator
 * Coordinates the entire documentation generation workflow
 */

import { DatabaseDocumentation, AnalysisRun, SchemaDefinition, TableDefinition, ColumnDefinition, ForeignKeyReference, ValueListVerdict } from '../types/state.js';
import { ApplyBestPrimaryKeys } from '../discovery/ApplyPrimaryKeys.js';
import type { RelationshipDiscoveryPhase } from '../types/discovery.js';
import { EnsureArray } from "../utils/ensureArray.js";
import type { BaseAutoDocDriver } from "../drivers/BaseAutoDocDriver.js";
import { CheckPKProposal } from "./PKProposalGate.js";
import { BuildIndexHints, FormatIndexHint, IsUniquelyIndexed } from "../utils/index-hints.js";
import { SeedContextExcerpt } from "../utils/seed-context.js";
import { TableNode, BackpropagationTrigger, TableAnalysisContext, TableGroundTruthContext, EnumCandidateContext } from '../types/analysis.js';
import { EnumCandidateGate } from '../discovery/EnumCandidateGate.js';
import type { DataQualityRunner } from '../quality/DataQualityRunner.js';
import { ResolveDataQualityConfig } from '../quality/DataQualityConfig.js';
import { ColumnQualityLines, OrphanEvidence, TableQualityLines } from '../quality/PromptFacts.js';
import { KeyVerifier, StampFor, JoinProbeResult } from '../discovery/JoinProbe.js';
import {
  TableAnalysisPromptResult,
  ColumnDescriptionPromptResult,
  SchemaSanityCheckPromptResult,
  CrossSchemaSanityCheckPromptResult,
  SemanticComparisonPromptResult,
  DependencyLevelSanityCheckResult,
  SchemaLevelSanityCheckResult,
  CrossSchemaSanityCheckResult
} from '../types/prompts.js';
import { DBAutoDocConfig, TableGroundTruth, ColumnGroundTruth } from '../types/config.js';
import { PromptEngine } from '../prompts/PromptEngine.js';
import { StateManager } from '../state/StateManager.js';
import { IterationTracker } from '../state/IterationTracker.js';
import { BackpropagationEngine } from './BackpropagationEngine.js';
import { ConvergenceDetector } from './ConvergenceDetector.js';
import { GuardrailsManager } from './GuardrailsManager.js';
import { IncrementalAnalysisTracker } from '../incremental/IncrementalAnalysisTracker.js';
import { IsCatalogForeignKeyRef } from '../incremental/SchemaDiffer.js';

export class AnalysisEngine {
  private backpropagationEngine: BackpropagationEngine;
  private convergenceDetector: ConvergenceDetector;
  private guardrailsManager: GuardrailsManager;
  private enumCandidateGate: EnumCandidateGate;
  private readonly plainEnumCandidateGate = new EnumCandidateGate({ FoldSpellingVariants: false });
  private readonly foldingEnumCandidateGate = new EnumCandidateGate({ FoldSpellingVariants: true });
  private startTime: number = 0;
  private currentRun?: AnalysisRun;
  private incrementalTracker: IncrementalAnalysisTracker | null = null;
  private graphNodes: Map<string, TableNode> | null = null;

  private onProgress: (message: string, data?: Record<string, unknown>) => void;

  /**
   * Verifies a proposed key against the data before it is confirmed. Optional: when
   * absent, LLM-proposed FKs are still emitted but stamped `Unprobed` rather than
   * silently presented as though someone had checked them.
   */
  private keyVerifier: KeyVerifier | null = null;

  /**
   * Supply the probe used to verify LLM-proposed foreign keys. Injected rather than
   * constructed here because the engine has no driver of its own; the orchestrator owns
   * the connection and passes ONE verifier so the per-run probe budget is shared with
   * the organic-key path instead of each path getting its own allowance.
   */
  public SetKeyVerifier(verifier: KeyVerifier | null): void {
    this.keyVerifier = verifier;
  }

  /** Attach an incremental subgraph tracker so unchanged tables skip LLM calls. */
  public SetIncrementalTracker(
    tracker: IncrementalAnalysisTracker | null,
    nodes?: Map<string, TableNode>,
  ): void {
    this.incrementalTracker = tracker;
    this.graphNodes = nodes ?? null;
  }

  /**
   * Data quality findings shown to the model while it describes tables and prunes keys. Optional:
   * without it the prompts carry no data quality facts.
   */
  private dataQuality: DataQualityRunner | null = null;

  /** Supply the data quality runner whose findings the description and pruning prompts show. */
  public SetDataQuality(runner: DataQualityRunner | null, state?: DatabaseDocumentation): void {
    this.dataQuality = runner;
    if (runner) {
      const fold = (state ? runner.IsActive(state) : runner.Config.Enabled) && runner.Config.Checks.CaseWhitespaceVariants;
      this.enumCandidateGate = fold ? this.foldingEnumCandidateGate : this.plainEnumCandidateGate;
    }
  }

  constructor(
    private config: DBAutoDocConfig,
    private promptEngine: PromptEngine,
    private stateManager: StateManager,
    private iterationTracker: IterationTracker,
    onProgress?: (message: string, data?: Record<string, unknown>) => void,
    /** Database access for checks the LLM's proposals must pass (composite PK uniqueness). Optional: without it, composite PK proposals are rejected. */
    private driver?: BaseAutoDocDriver
  ) {
    this.onProgress = onProgress || (() => {});
    this.backpropagationEngine = new BackpropagationEngine(
      promptEngine,
      stateManager,
      iterationTracker,
      config.analysis.backpropagation.maxDepth,
      config
    );

    this.convergenceDetector = new ConvergenceDetector(
      config.analysis.convergence,
      stateManager,
      iterationTracker
    );

    this.guardrailsManager = new GuardrailsManager(config.analysis.guardrails);
    // Value lists fold spellings that differ only by case or whitespace when the data quality
    // check for them is on: 'Active', 'ACTIVE' and 'Active ' are one value written three ways.
    const quality = ResolveDataQualityConfig(config.analysis.dataQuality);
    this.enumCandidateGate = quality.Enabled && quality.Checks.CaseWhitespaceVariants ? this.foldingEnumCandidateGate : this.plainEnumCandidateGate;

    // Set up guardrail checking in PromptEngine
    this.promptEngine.setGuardrailCheck(() => {
      if (!this.currentRun) {
        return { canContinue: true };
      }
      const result = this.guardrailsManager.checkGuardrails(this.currentRun);
      this.guardrailsManager.recordEnforcement(this.currentRun, result);
      return result;
    });
  }

  /**
   * Initialize timing for guardrails and set current run
   */
  public StartAnalysis(run: AnalysisRun): void {
    this.startTime = Date.now();
    this.currentRun = run;
    this.guardrailsManager.startPhase('analysis');
  }

  /** @deprecated Use {@link StartAnalysis}. */
  public startAnalysis(run: AnalysisRun): void {
    return this.StartAnalysis(run);
  }

  /**
   * Lock interim ground truth: FKs with confidence ≥ threshold become immutable.
   * Call this AFTER the iterative analysis completes but BEFORE the pruning pass.
   */
  public LockInterimGroundTruth(
    state: DatabaseDocumentation,
    confidenceThreshold: number = 90
  ): { locked: number; unlocked: number } {
    const discoveryPhase = state.phases.keyDetection;
    if (!discoveryPhase) return { locked: 0, unlocked: 0 };

    let locked = 0;
    let unlocked = 0;
    for (const fk of discoveryPhase.discovered.foreignKeys) {
      if (fk.status === 'rejected') continue;
      if (fk.confidence >= confidenceThreshold) {
        fk.status = 'confirmed';
        locked++;
      } else {
        unlocked++;
      }
    }

    console.log(`[AnalysisEngine] Interim ground truth locked: ${locked} FKs at ≥${confidenceThreshold}% confidence, ${unlocked} unlocked for pruning`);
    this.onProgress('Interim ground truth locked', { locked, unlocked, threshold: confidenceThreshold });
    return { locked, unlocked };
  }

  /** @deprecated Use {@link LockInterimGroundTruth}. */
  public lockInterimGroundTruth(
    state: DatabaseDocumentation,
    confidenceThreshold: number = 90
  ): { locked: number; unlocked: number } {
    return this.LockInterimGroundTruth(state, confidenceThreshold);
  }

  /**
   * Lock high-confidence PK candidates as interim ground truth.
   */
  public LockInterimPKGroundTruth(
    state: DatabaseDocumentation,
    confidenceThreshold: number = 90
  ): { locked: number; unlocked: number } {
    const discoveryPhase = state.phases.keyDetection;
    if (!discoveryPhase) return { locked: 0, unlocked: 0 };

    let locked = 0;
    let unlocked = 0;
    for (const pk of discoveryPhase.discovered.primaryKeys) {
      if (pk.status === 'rejected') continue;
      if (pk.confidence >= confidenceThreshold) {
        pk.status = 'confirmed';
        locked++;
      } else {
        unlocked++;
      }
    }

    console.log(`[AnalysisEngine] Interim PK ground truth locked: ${locked} PKs at >=${confidenceThreshold}% confidence, ${unlocked} unlocked for pruning`);
    this.onProgress('Interim PK ground truth locked', { locked, unlocked, threshold: confidenceThreshold });
    return { locked, unlocked };
  }

  /** @deprecated Use {@link LockInterimPKGroundTruth}. */
  public lockInterimPKGroundTruth(
    state: DatabaseDocumentation,
    confidenceThreshold: number = 90
  ): { locked: number; unlocked: number } {
    return this.LockInterimPKGroundTruth(state, confidenceThreshold);
  }

  /**
   * Two-pass PK pruning using a potentially stronger model.
   */
  public async PrunePrimaryKeys(
    state: DatabaseDocumentation,
    run: AnalysisRun,
    onlyTables?: ReadonlySet<string>
  ): Promise<{ removed: number; kept: number }> {
    const discoveryPhase = state.phases.keyDetection;
    if (!discoveryPhase) return { removed: 0, kept: 0 };

    const onlyLower = onlyTables ? new Set(Array.from(onlyTables).map(t => t.toLowerCase())) : null;
    const override = this.config.ai.modelOverrides?.['pkPruning'] ?? this.config.ai.modelOverrides?.['fkPruning'];
    const effectiveModel = override?.model ?? this.config.ai.model;

    const allTables = state.schemas.flatMap(s =>
      s.tables.map(t => {
        const pk = discoveryPhase.discovered.primaryKeys.find(
          p => p.schemaName === s.name && p.tableName === t.name && p.status === 'confirmed'
        );
        return { schema: s.name, name: t.name, description: t.description || '', pk: pk ? pk.columnNames.join(', ') : '' };
      })
    );

    const allPKs = discoveryPhase.discovered.primaryKeys.filter(pk => pk.status !== 'rejected');
    const pksByTable = new Map<string, typeof allPKs>();
    for (const pk of allPKs) {
      const key = `${pk.schemaName}.${pk.tableName}`;
      if (!pksByTable.has(key)) pksByTable.set(key, []);
      pksByTable.get(key)!.push(pk);
    }

    this.onProgress('PK pruning pass 1: per-table analysis', { tables: pksByTable.size, model: effectiveModel });

    interface PKProposedRemoval { pk: typeof allPKs[0]; reasoning: string; sourceSchema: string; sourceTable: string; columns: string[]; confidence: number; }
    const allProposals: PKProposedRemoval[] = [];

    for (const [tableKey, tablePKs] of pksByTable.entries()) {
      if (onlyLower && !onlyLower.has(tableKey.toLowerCase())) continue;
      const hasUnlocked = tablePKs.some(pk => pk.status !== 'confirmed');
      if (!hasUnlocked) continue;

      const [schemaName, tableName] = tableKey.split('.');
      const table = this.stateManager.findTable(state, schemaName, tableName);
      const candidates = tablePKs.map(pk => ({ columns: pk.columnNames, confidence: pk.confidence, locked: pk.status === 'confirmed' }));
      const context = { sourceSchema: schemaName, sourceTable: tableName, tableDescription: table?.description || '', allTables, candidates, existingIndexes: this.indexHintLines(table), seedContext: state.seedContext ?? this.config.seedContext, seedExcerpt: SeedContextExcerpt(state.seedContext ?? this.config.seedContext, [tableName]) };

      const result = await this.promptEngine.executePrompt<import('../types/prompts.js').PKPruningProposal[]>(
        'pk-pruning-table', context,
        { responseFormat: 'JSON', temperature: override?.temperature ?? 0.05, maxTokens: override?.maxTokens ?? this.config.ai.maxTokens, modelOverride: override?.model, effortLevelOverride: override?.effortLevel }
      );

      if (!result.success || !result.result) { console.log(`[AnalysisEngine] PK pruning failed for ${tableKey}: ${result.errorMessage}`); continue; }

      try { for (const proposal of EnsureArray(result.result, "PK pruning per-table")) {
        if (proposal.action === 'remove' && proposal.index >= 1 && proposal.index <= tablePKs.length) {
          const pk = tablePKs[proposal.index - 1];
          if (pk.status === 'confirmed') { console.log(`[AnalysisEngine] BLOCKED removal of locked PK: ${tableKey} [${pk.columnNames.join(', ')}]`); continue; }
          allProposals.push({ pk, reasoning: proposal.reasoning, sourceSchema: pk.schemaName, sourceTable: pk.tableName, columns: pk.columnNames, confidence: pk.confidence });
        }
      }
      } catch (pruneErr) { console.log(`[AnalysisEngine] PK pruning error for ${tableKey}: ${(pruneErr as Error).message}`); }
    }

    this.onProgress('PK pruning pass 1 complete', { proposals: allProposals.length });
    if (allProposals.length === 0) return { removed: 0, kept: allPKs.length };

    this.onProgress('PK pruning pass 2: holistic review', { proposals: allProposals.length, model: effectiveModel });
    const holisticContext = { allTables, proposals: allProposals.map(p => ({ sourceSchema: p.sourceSchema, sourceTable: p.sourceTable, columns: p.columns, confidence: p.confidence, reasoning: p.reasoning })), seedContext: state.seedContext ?? this.config.seedContext, seedExcerpt: SeedContextExcerpt(state.seedContext ?? this.config.seedContext, []) };

    const holisticResult = await this.promptEngine.executePrompt<import('../types/prompts.js').PKPruningProposal[]>(
      'pk-pruning-holistic', holisticContext,
      { responseFormat: 'JSON', temperature: override?.temperature ?? 0.05, maxTokens: override?.maxTokens ?? this.config.ai.maxTokens, modelOverride: override?.model, effortLevelOverride: override?.effortLevel }
    );

    let removed = 0;
    if (holisticResult.success && holisticResult.result) {
      for (const decision of EnsureArray(holisticResult.result, "holistic pruning")) {
        if (decision.action === 'remove' && decision.index >= 1 && decision.index <= allProposals.length) {
          const proposal = allProposals[decision.index - 1];
          proposal.pk.status = 'rejected';
          removed++;
          console.log(`[AnalysisEngine] Pruned PK: ${proposal.sourceSchema}.${proposal.sourceTable} [${proposal.columns.join(', ')}] - ${decision.reasoning}`);
        }
      }
    } else {
      console.log(`[AnalysisEngine] Holistic PK pruning failed: ${holisticResult.errorMessage}. Applying pass 1 proposals.`);
      for (const proposal of allProposals) { proposal.pk.status = 'rejected'; removed++; }
    }

    const kept = allPKs.length - removed;
    // Pruning only changed candidate status; re-apply so a rejected candidate's columns are
    // unflagged and each table keeps exactly its best surviving key.
    if (removed > 0) {
      const reapplied = ApplyBestPrimaryKeys(state, discoveryPhase.discovered.primaryKeys, this.primaryKeyFloor());
      this.onProgress('PK flags re-applied after pruning', { tablesFlagged: reapplied.TablesFlagged, columnsCleared: reapplied.ColumnsCleared });
    }
    console.log(`[AnalysisEngine] PK pruning complete: ${removed} removed, ${kept} kept (model: ${effectiveModel})`);
    this.onProgress('PK pruning complete', { removed, kept, model: effectiveModel });
    this.stateManager.updateSummary(state);
    await this.stateManager.save(state);
    return { removed, kept };
  }

  /** @deprecated Use {@link PrunePrimaryKeys}. */
  public async prunePrimaryKeys(
    state: DatabaseDocumentation,
    run: AnalysisRun,
    onlyTables?: ReadonlySet<string>
  ): Promise<{ removed: number; kept: number }> {
    return this.PrunePrimaryKeys(state, run, onlyTables);
  }

    /**
   * Two-pass FK pruning using a potentially stronger model.
   * Pass 1: Per-table — evaluate each table's unlocked FKs, propose removals.
   * Pass 2: Holistic — review all proposed removals at once for final decision.
   * Locked FKs (interim ground truth) are never touched.
   */
  public async PruneForeignKeys(
    state: DatabaseDocumentation,
    run: AnalysisRun,
    onlyTables?: ReadonlySet<string>
  ): Promise<{ removed: number; kept: number }> {
    const discoveryPhase = state.phases.keyDetection;
    if (!discoveryPhase) return { removed: 0, kept: 0 };

    const onlyLower = onlyTables ? new Set(Array.from(onlyTables).map(t => t.toLowerCase())) : null;
    const override = this.config.ai.modelOverrides?.['fkPruning'];
    const effectiveModel = override?.model ?? this.config.ai.model;

    // Build table info for context
    const allTables = state.schemas.flatMap(s =>
      s.tables.map(t => {
        const pk = discoveryPhase.discovered.primaryKeys.find(
          p => p.schemaName === s.name && p.tableName === t.name
        );
        return {
          schema: s.name,
          name: t.name,
          description: t.description || '',
          pk: pk ? pk.columnNames.join(', ') : ''
        };
      })
    );

    // Group non-rejected FKs by source table
    const allFKs = discoveryPhase.discovered.foreignKeys.filter(fk => fk.status !== 'rejected');
    const fksByTable = new Map<string, typeof allFKs>();
    for (const fk of allFKs) {
      const key = `${fk.schemaName}.${fk.sourceTable}`;
      if (!fksByTable.has(key)) fksByTable.set(key, []);
      fksByTable.get(key)!.push(fk);
    }

    // ==================== PASS 1: Per-table pruning proposals ====================
    this.onProgress('FK pruning pass 1: per-table analysis', { tables: fksByTable.size, model: effectiveModel });

    interface ProposedRemoval {
      fk: typeof allFKs[0];
      reasoning: string;
      sourceSchema: string;
      sourceTable: string;
      sourceColumn: string;
      targetSchema: string;
      targetTable: string;
      targetColumn: string;
      confidence: number;
    }
    const allProposals: ProposedRemoval[] = [];
    let tableIdx = 0;

    for (const [tableKey, tableFKs] of fksByTable.entries()) {
      tableIdx++;
      if (onlyLower && !onlyLower.has(tableKey.toLowerCase())) continue;
      // Skip tables where ALL FKs are locked
      const hasUnlocked = tableFKs.some(fk => fk.status !== 'confirmed');
      if (!hasUnlocked) continue;

      if (tableIdx % 10 === 1) {
        this.onProgress(`FK pruning: table ${tableIdx}/${fksByTable.size}`);
      }

      const [schemaName, tableName] = tableKey.split('.');
      const table = this.stateManager.findTable(state, schemaName, tableName);

      const qualityFindings = table && this.dataQuality ? this.dataQuality.PruningTableFindings(state, schemaName, table) : [];
      const candidates = tableFKs.map(fk => {
        const orphans = OrphanEvidence(qualityFindings, fk.sourceColumn, fk.targetSchema, fk.targetTable);
        return {
          sourceColumn: fk.sourceColumn,
          targetSchema: fk.targetSchema,
          targetTable: fk.targetTable,
          targetColumn: fk.targetColumn,
          confidence: fk.confidence,
          locked: fk.status === 'confirmed',
          targetUniquelyIndexed: IsUniquelyIndexed(this.stateManager.findTable(state, fk.targetSchema, fk.targetTable), fk.targetColumn),
          ...(orphans ? { orphanRate: orphans.OrphanRate, checkedRows: orphans.CheckedRows } : {})
        };
      });

      const context = {
        sourceSchema: schemaName,
        sourceTable: tableName,
        tableDescription: table?.description || '',
        allTables,
        candidates,
        existingIndexes: this.indexHintLines(table),
        seedContext: state.seedContext ?? this.config.seedContext,
        seedExcerpt: SeedContextExcerpt(state.seedContext ?? this.config.seedContext, [tableName])
      };

      const result = await this.promptEngine.executePrompt<import('../types/prompts.js').FKPruningProposal[]>(
        'fk-pruning-table',
        context,
        {
          responseFormat: 'JSON',
          temperature: override?.temperature ?? 0.05,
          maxTokens: override?.maxTokens ?? this.config.ai.maxTokens,
          modelOverride: override?.model,
          effortLevelOverride: override?.effortLevel
        }
      );

      if (!result.success || !result.result) {
        console.log(`[AnalysisEngine] FK pruning failed for ${tableKey}: ${result.errorMessage}`);
        continue;
      }

      try { for (const proposal of EnsureArray(result.result, "FK pruning per-table")) {
        if (proposal.action === 'remove' && proposal.index >= 1 && proposal.index <= tableFKs.length) {
          const fk = tableFKs[proposal.index - 1];
          if (fk.status === 'confirmed') {
            console.log(`[AnalysisEngine] BLOCKED removal of locked FK: ${tableKey}.${fk.sourceColumn} -> ${fk.targetTable}.${fk.targetColumn}`);
            continue;
          }
          allProposals.push({
            fk,
            reasoning: proposal.reasoning,
            sourceSchema: fk.schemaName,
            sourceTable: fk.sourceTable,
            sourceColumn: fk.sourceColumn,
            targetSchema: fk.targetSchema,
            targetTable: fk.targetTable,
            targetColumn: fk.targetColumn,
            confidence: fk.confidence
          });
        }
      }
      } catch (pruneErr) { console.log(`[AnalysisEngine] FK pruning error for ${tableKey}: ${(pruneErr as Error).message}`); }

      console.log(`[AnalysisEngine] FK pruning ${tableKey}: ${result.result.length} removals proposed`);
    }

    console.log(`[AnalysisEngine] Pass 1 complete: ${allProposals.length} total removals proposed`);
    this.onProgress('FK pruning pass 1 complete', { proposals: allProposals.length });

    if (allProposals.length === 0) {
      return { removed: 0, kept: allFKs.length };
    }

    // ==================== PASS 2: Holistic review of all proposals ====================
    this.onProgress('FK pruning pass 2: holistic review', { proposals: allProposals.length, model: effectiveModel });

    const holisticContext = {
      allTables,
      proposals: allProposals.map(p => ({
        sourceSchema: p.sourceSchema,
        sourceTable: p.sourceTable,
        sourceColumn: p.sourceColumn,
        targetSchema: p.targetSchema,
        targetTable: p.targetTable,
        targetColumn: p.targetColumn,
        confidence: p.confidence,
        reasoning: p.reasoning
      })),
      seedContext: state.seedContext ?? this.config.seedContext,
      seedExcerpt: SeedContextExcerpt(state.seedContext ?? this.config.seedContext, [])
    };

    const holisticResult = await this.promptEngine.executePrompt<import('../types/prompts.js').FKPruningFinalDecision[]>(
      'fk-pruning-holistic',
      holisticContext,
      {
        responseFormat: 'JSON',
        temperature: override?.temperature ?? 0.05,
        maxTokens: override?.maxTokens ?? this.config.ai.maxTokens,
        modelOverride: override?.model,
        effortLevelOverride: override?.effortLevel
      }
    );

    let removed = 0;
    if (holisticResult.success && holisticResult.result) {
      for (const decision of EnsureArray(holisticResult.result, "holistic pruning")) {
        if (decision.action === 'remove' && decision.index >= 1 && decision.index <= allProposals.length) {
          const proposal = allProposals[decision.index - 1];
          proposal.fk.status = 'rejected';
          removed++;
          console.log(`[AnalysisEngine] Pruned FK: ${proposal.sourceSchema}.${proposal.sourceTable}.${proposal.sourceColumn} -> ${proposal.targetSchema}.${proposal.targetTable}.${proposal.targetColumn} — ${decision.reasoning}`);
        }
      }
    } else {
      console.log(`[AnalysisEngine] Holistic pruning failed: ${holisticResult.errorMessage}. Falling back to pass 1 proposals.`);
      // Fallback: apply all pass 1 proposals directly
      for (const proposal of allProposals) {
        proposal.fk.status = 'rejected';
        removed++;
      }
    }

    if (removed > 0) {
      this.unflagRejectedForeignKeys(state, allFKs);
    }

    const kept = allFKs.length - removed;
    if (removed > 0) {
      this.unflagRejectedForeignKeys(state, discoveryPhase.discovered.foreignKeys);
    }
    console.log(`[AnalysisEngine] FK pruning complete: ${removed} removed, ${kept} kept (model: ${effectiveModel})`);
    this.onProgress('FK pruning complete', { removed, kept, model: effectiveModel });

    // Save state
    this.stateManager.updateSummary(state);
    await this.stateManager.save(state);

    return { removed, kept };
  }

  private unflagRejectedForeignKeys(
    state: DatabaseDocumentation,
    foreignKeys: import('../types/discovery.js').FKCandidate[]
  ): void {
    const bare = (name: string): string => (name.includes('.') ? (name.split('.').pop() ?? name) : name);
    const rejected = foreignKeys.filter(fk => fk.status === 'rejected');
    for (const fk of rejected) {
      const srcTable = this.stateManager.findTable(state, fk.schemaName, fk.sourceTable);
      if (srcTable) {
        srcTable.dependsOn = srcTable.dependsOn.filter(dep => {
          if (dep.constraintName) return true; // never drop a declared catalog constraint
          const depTable = bare(dep.table);
          const depRef = dep.referencedColumn || dep.column;
          return !(
            dep.column === fk.sourceColumn &&
            dep.schema === fk.targetSchema &&
            depTable === fk.targetTable &&
            depRef === fk.targetColumn
          );
        });
        const survivingEdge = srcTable.dependsOn.find(dep => dep.column === fk.sourceColumn);
        const col = srcTable.columns.find(c => c.name === fk.sourceColumn);
        if (col && !col.foreignKeyReferences?.constraintName) {
          this.repointColumnReference(col, fk, survivingEdge);
        }
      }

      const tgtTable = this.stateManager.findTable(state, fk.targetSchema, fk.targetTable);
      if (tgtTable) {
        const remainingEdgesToTarget = (srcTable?.dependsOn ?? []).filter(
          dep => dep.schema === fk.targetSchema && bare(dep.table) === fk.targetTable
        );
        if (remainingEdgesToTarget.length === 0) {
          tgtTable.dependents = tgtTable.dependents.filter(
            dep => !(dep.schema === fk.schemaName && bare(dep.table) === fk.sourceTable)
          );
        } else {
          tgtTable.dependents = tgtTable.dependents.filter(dep => {
            if (dep.schema !== fk.schemaName || bare(dep.table) !== fk.sourceTable) return true;
            // Discovered/proposed dependents store `{ column: sourceColumn, referencedColumn: targetColumn }`;
            // introspected dependents store `{ column: targetColumn, referencedColumn: sourceColumn }`.
            return remainingEdgesToTarget.some(
              edge =>
                (dep.column === edge.column && dep.referencedColumn === (edge.referencedColumn || edge.column)) ||
                (dep.column === (edge.referencedColumn || edge.column) && dep.referencedColumn === edge.column)
            );
          });
        }
      }
    }
  }

  /**
   * Bring a column's own foreign-key reference in line with the table's edges after a key on it was
   * rejected. With no edge left the column is no longer a foreign key. When another key on the column
   * survived and the reference still names the rejected target, it moves to the surviving edge;
   * otherwise the outputs that read the column reference (additionalSchemaInfo.json, the description
   * prompt) would keep reporting the key pruning removed.
   */
  private repointColumnReference(
    col: ColumnDefinition,
    rejected: import('../types/discovery.js').FKCandidate,
    survivingEdge: ForeignKeyReference | undefined
  ): void {
    if (!survivingEdge) {
      col.isForeignKey = false;
      col.foreignKeyReferences = undefined;
      return;
    }
    const ref = col.foreignKeyReferences;
    const bareTable = (name: string): string => (name.includes('.') ? (name.split('.').pop() ?? name) : name);
    const pointsAtRejected =
      !ref ||
      (ref.schema === rejected.targetSchema &&
        bareTable(ref.table) === rejected.targetTable &&
        (ref.referencedColumn || ref.column) === rejected.targetColumn);
    if (!pointsAtRejected) return;
    // Column references name the target column in both fields; dependsOn edges keep the source in `column`.
    const targetColumn = survivingEdge.referencedColumn || survivingEdge.column;
    col.isForeignKey = true;
    col.foreignKeyReferences = {
      schema: survivingEdge.schema,
      table: bareTable(survivingEdge.table),
      column: targetColumn,
      referencedColumn: targetColumn,
      ...(survivingEdge.constraintName ? { constraintName: survivingEdge.constraintName } : {})
    };
  }

  /** @deprecated Use {@link PruneForeignKeys}. */
  public async pruneForeignKeys(
    state: DatabaseDocumentation,
    run: AnalysisRun,
    onlyTables?: ReadonlySet<string>
  ): Promise<{ removed: number; kept: number }> {
    return this.PruneForeignKeys(state, run, onlyTables);
  }

  private unflagRejectedForeignKeys(
    state: DatabaseDocumentation,
    foreignKeys: import('../types/discovery.js').FKCandidate[]
  ): void {
    const bare = (name: string): string => (name.includes('.') ? (name.split('.').pop() ?? name) : name);
    const rejected = foreignKeys.filter(fk => fk.status === 'rejected');
    for (const fk of rejected) {
      const stillActiveOnColumn = foreignKeys.some(
        other =>
          other.status !== 'rejected' &&
          other.schemaName === fk.schemaName &&
          other.sourceTable === fk.sourceTable &&
          other.sourceColumn === fk.sourceColumn
      );
      const srcTable = this.stateManager.findTable(state, fk.schemaName, fk.sourceTable);
      if (srcTable) {
        srcTable.dependsOn = srcTable.dependsOn.filter(
          dep =>
            IsCatalogForeignKeyRef(state, fk.schemaName, fk.sourceTable, dep) ||
            !(
              dep.column === fk.sourceColumn &&
              dep.schema === fk.targetSchema &&
              bare(dep.table) === fk.targetTable &&
              (dep.referencedColumn || dep.column) === fk.targetColumn
            )
        );
        const stillHasCatalogDep = srcTable.dependsOn.some(dep => dep.column === fk.sourceColumn);
        const col = srcTable.columns.find(c => c.name === fk.sourceColumn);
        if (col && !col.isCatalogForeignKey && !stillActiveOnColumn && !stillHasCatalogDep) {
          col.isForeignKey = false;
          col.foreignKeyReferences = undefined;
        }
      }
      const tgtTable = this.stateManager.findTable(state, fk.targetSchema, fk.targetTable);
      if (tgtTable) {
        const remainingEdgesToTarget = (srcTable?.dependsOn ?? []).filter(
          dep => dep.schema === fk.targetSchema && bare(dep.table) === fk.targetTable
        );
        if (remainingEdgesToTarget.length === 0) {
          tgtTable.dependents = tgtTable.dependents.filter(
            dep => !(dep.schema === fk.schemaName && bare(dep.table) === fk.sourceTable)
          );
        } else {
          tgtTable.dependents = tgtTable.dependents.filter(dep => {
            if (dep.schema !== fk.schemaName || bare(dep.table) !== fk.sourceTable) return true;
            // Discovered/proposed dependents store `{ column: sourceColumn, referencedColumn: targetColumn }`;
            // introspected catalog dependents store `{ column: targetColumn, referencedColumn: sourceColumn }`.
            return remainingEdgesToTarget.some(
              edge =>
                (dep.column === edge.column && dep.referencedColumn === (edge.referencedColumn || edge.column)) ||
                (dep.column === (edge.referencedColumn || edge.column) && dep.referencedColumn === edge.column)
            );
          });
        }
      }
    }
  }

  /**
   * Process a single dependency level
   */
  public async ProcessLevel(
    state: DatabaseDocumentation,
    run: AnalysisRun,
    level: number,
    tables: TableNode[]
  ): Promise<{ triggers: BackpropagationTrigger[]; guardrailExceeded: boolean }> {
    const triggers: BackpropagationTrigger[] = [];
    const total = tables.length;

    for (let i = 0; i < tables.length; i++) {
      const tableNode = tables[i];
      if (this.incrementalTracker && !this.incrementalTracker.ShouldAnalyzeTable(tableNode.fullName, run.iterationsPerformed)) {
        continue;
      }

      if (i % 5 === 0 || i === total - 1) {
        this.onProgress(`Level ${level}: analyzing table ${i + 1}/${total} (${tableNode.schema}.${tableNode.table})`);
      }

      const result = await this.analyzeTable(state, run, tableNode, level);

      // Check if guardrail was exceeded during this table's analysis
      if (result.guardrailExceeded) {
        return { triggers, guardrailExceeded: true };
      }

      if (result.triggers) {
        triggers.push(...result.triggers);
      }

      // Save state after every table — each LLM call takes 15-30s so disk IO is negligible
      this.stateManager.updateSummary(state);
      await this.stateManager.save(state);
    }

    run.levelsProcessed = Math.max(run.levelsProcessed, level + 1);

    return { triggers, guardrailExceeded: false };
  }

  /** @deprecated Use {@link ProcessLevel}. */
  public async processLevel(
    state: DatabaseDocumentation,
    run: AnalysisRun,
    level: number,
    tables: TableNode[]
  ): Promise<{ triggers: BackpropagationTrigger[]; guardrailExceeded: boolean }> {
    return this.ProcessLevel(state, run, level, tables);
  }

  /**
   * Analyze a single table
   */
  private async analyzeTable(
    state: DatabaseDocumentation,
    run: AnalysisRun,
    tableNode: TableNode,
    level: number
  ): Promise<{ triggers?: BackpropagationTrigger[]; guardrailExceeded?: boolean }> {
    const table = tableNode.tableDefinition;
    if (!table) {
      return {};
    }

    // Skip user-approved tables — they should not be re-analyzed
    if (table.userApproved) {
      this.iterationTracker.addLogEntry(run, {
        level,
        schema: tableNode.schema,
        table: tableNode.table,
        action: 'analyze',
        result: 'unchanged',
        message: 'Skipped: user-approved description'
      });
      return {};
    }

    try {
      // Build analysis context (includes ground truth if available)
      const context = this.buildTableContext(state, tableNode);

      // Execute analysis prompt
      const result = await this.promptEngine.executePrompt<TableAnalysisPromptResult>(
        'table-analysis',
        context,
        {
          responseFormat: 'JSON',
          temperature: this.config.ai.temperature
        }
      );

      // Check if guardrail was exceeded
      if (result.guardrailExceeded) {
        this.iterationTracker.completeRun(run, false, result.errorMessage || 'Guardrail exceeded');
        return { guardrailExceeded: true };
      }

      if (!result.success || !result.result) {
        this.iterationTracker.addError(
          run,
          `Failed to analyze ${tableNode.schema}.${tableNode.table}: ${result.errorMessage}`
        );

        this.iterationTracker.addLogEntryWithPrompt(
          run,
          {
            level,
            schema: tableNode.schema,
            table: tableNode.table,
            action: 'analyze',
            result: 'error',
            message: result.errorMessage
          },
          result.promptInput,
          result.promptOutput
        );
        this.incrementalTracker?.RecordTableFailure(tableNode.fullName);

        return {};
      }

      // Track tokens
      this.iterationTracker.addTokenUsage(run, result.tokensUsed, result.cost, result.inputTokens, result.outputTokens, this.config.ai.pricing);

      // Use semantic comparison to check if description materially changed
      const previousDescription = table.description;
      const comparisonResult = await this.compareDescriptions(
        run,
        table,
        result.result,
        tableNode.schema,
        tableNode.table
      );
      const descriptionChanged = comparisonResult.tableMateriallyChanged;

      // Update table description
      this.stateManager.updateTableDescription(
        table,
        result.result.tableDescription,
        result.result.reasoning,
        result.result.confidence,
        run.modelUsed,
        previousDescription ? 'refinement' : 'initial'
      );

      // Update column descriptions (skip user-approved columns)
      for (const colDesc of result.result.columnDescriptions || []) {
        const column = table.columns.find(c => c.name === colDesc.columnName);
        if (column && !column.userApproved) {
          this.stateManager.updateColumnDescription(
            column,
            colDesc.description,
            colDesc.reasoning,
            run.modelUsed
          );
        }
      }

      // Persist enum/value-list verdicts from LLM response
      this.persistEnumVerdicts(table, result.result.columnDescriptions, run.modelUsed);

      const dependsOnCountBefore = table.dependsOn.length;

      // Process structured FK insights from LLM and feed back to discovery phase
      if (state.phases.keyDetection && result.result.foreignKeys) {
        await this.processFKInsightsFromLLM(
          state,
          tableNode.schema,
          tableNode.table,
          result.result.foreignKeys
        );
      }

      // Process PK proposal from LLM — verify eligibility deterministically
      if (state.phases.keyDetection && result.result.primaryKey) {
        await this.processPKInsightFromLLM(
          state,
          tableNode.schema,
          tableNode.table,
          result.result.primaryKey
        );
      }

      if (this.incrementalTracker) {
        this.incrementalTracker.RecordTableOutcome({
          TableKey: tableNode.fullName,
          CurrentLevel: level,
          HadPreviousDescription: previousDescription !== undefined && previousDescription.length > 0,
          MateriallyChanged: descriptionChanged,
          Confidence: result.result.confidence,
          NewRelationshipProposed: table.dependsOn.length > dependsOnCountBefore,
          Node: tableNode,
        });
      }

      // Update inferred business domain
      if (result.result.inferredBusinessDomain) {
        // Could store this in table metadata if needed
      }

      // Log result with prompt I/O and semantic comparison details
      this.iterationTracker.addLogEntryWithPrompt(
        run,
        {
          level,
          schema: tableNode.schema,
          table: tableNode.table,
          action: 'analyze',
          result: descriptionChanged ? 'changed' : 'unchanged',
          message: `Confidence: ${result.result.confidence.toFixed(2)}`,
          tokensUsed: result.tokensUsed,
          semanticComparison: comparisonResult
        },
        result.promptInput,
        result.promptOutput
      );

      // Detect potential insights for parent tables
      const triggers = this.backpropagationEngine.detectParentInsights(
        table,
        result.result,
        tableNode.schema,
        tableNode.table
      );

      return { triggers };

    } catch (error) {
      this.iterationTracker.addError(
        run,
        `Exception analyzing ${tableNode.schema}.${tableNode.table}: ${(error as Error).message}`
      );

      this.iterationTracker.addLogEntry(run, {
        level,
        schema: tableNode.schema,
        table: tableNode.table,
        action: 'analyze',
        result: 'error',
        message: (error as Error).message
      });
      this.incrementalTracker?.RecordTableFailure(tableNode.fullName);

      return {};
    }
  }

  /**
   * Build context for table analysis
   */
  private buildTableContext(
    state: DatabaseDocumentation,
    tableNode: TableNode
  ): TableAnalysisContext {
    const table = tableNode.tableDefinition!;

    // Get parent table descriptions (for context)
    const parentDescriptions = table.dependsOn
      .map(dep => {
        const parentTable = this.stateManager.findTable(state, dep.schema, dep.table);
        if (parentTable && parentTable.description) {
          return {
            schema: dep.schema,
            table: dep.table,
            description: parentTable.description
          };
        }
        return null;
      })
      .filter(p => p !== null);

    // Build list of all tables in the database for FK reference validation
    const allTables: Array<{ schema: string; name: string }> = [];
    for (const schema of state.schemas) {
      for (const tbl of schema.tables) {
        allTables.push({ schema: schema.name, name: tbl.name });
      }
    }

    // Build ground truth context if available
    const groundTruthContext = this.buildGroundTruthContext(tableNode.schema, tableNode.table);

    // Build FK candidate stats from discovery phase for LLM context
    const fkCandidateStats = this.buildFKCandidateStats(state, tableNode.schema, tableNode.table);

    // Evaluate columns for enum candidacy via deterministic pre-filter (respecting `--skip-data-quality`)
    if (this.dataQuality) {
      const fold = this.dataQuality.IsActive(state) && this.dataQuality.Config.Checks.CaseWhitespaceVariants;
      this.enumCandidateGate = fold ? this.foldingEnumCandidateGate : this.plainEnumCandidateGate;
    }
    const enumCandidates = this.enumCandidateGate.evaluateTable(table.columns, table.rowCount);
    const enumCandidateMap = new Map(enumCandidates.map(c => [c.columnName, c]));

    // Data quality facts, derived from the current state so keys added or removed since the
    // measurement pass are reflected.
    const qualityFindings = this.dataQuality ? this.dataQuality.TableFindings(state, tableNode.schema, table) : [];
    const columnQuality = ColumnQualityLines(qualityFindings, this.dataQuality?.Config.PromptMaxFindingsPerColumn ?? 0);
    const tableQuality = TableQualityLines(qualityFindings);

    return {
      schema: tableNode.schema,
      table: tableNode.table,
      rowCount: table.rowCount,
      dependencyLevel: tableNode.level,
      columns: table.columns.map(col => ({
        name: col.name,
        dataType: col.dataType,
        isNullable: col.isNullable,
        isPrimaryKey: col.isPrimaryKey,
        isForeignKey: col.isForeignKey,
        foreignKeyReferences: col.foreignKeyReferences,
        checkConstraint: col.checkConstraint,
        defaultValue: col.defaultValue,
        possibleValues: col.possibleValues,
        statistics: col.statistics,
        enumCandidate: enumCandidateMap.get(col.name) ?? undefined,
        quality: columnQuality.get(col.name)
      })),
      dependsOn: table.dependsOn,
      dependents: table.dependents,
      sampleData: [], // Could add sample rows here if needed
      parentDescriptions: parentDescriptions as any,
      userNotes: table.userNotes,
      seedContext: state.seedContext ?? this.config.seedContext,
      allTables,
      groundTruth: groundTruthContext,
      fkCandidateStats,
      enumCandidates: enumCandidates.length > 0 ? enumCandidates : undefined,
      existingIndexes: this.indexHintLines(table),
      dataQuality: tableQuality.length > 0 ? tableQuality : undefined,
      hasDataQuality: columnQuality.size > 0 || tableQuality.length > 0
    };
  }

  /** The table's existing indexes as prompt lines, or undefined when there are none to show. */
  private indexHintLines(table: TableDefinition | undefined): string[] | undefined {
    const lines = BuildIndexHints(table).map(FormatIndexHint);
    return lines.length > 0 ? lines : undefined;
  }

  /**
   * Build FK candidate stats from the discovery phase for this table.
   * Provides the LLM with cross-table relationship evidence (value overlap,
   * cardinality ratio) to make better FK decisions.
   */
  private buildFKCandidateStats(
    state: DatabaseDocumentation,
    schemaName: string,
    tableName: string
  ): Array<{ sourceColumn: string; targetSchema: string; targetTable: string; targetColumn: string; valueOverlap: number; cardinalityRatio: number; confidence: number }> {
    const discoveryPhase = state.phases.keyDetection;
    if (!discoveryPhase) return [];

    return discoveryPhase.discovered.foreignKeys
      .filter(fk =>
        fk.schemaName === schemaName &&
        fk.sourceTable === tableName &&
        fk.status !== 'rejected'
      )
      .map(fk => ({
        sourceColumn: fk.sourceColumn,
        targetSchema: fk.targetSchema,
        targetTable: fk.targetTable,
        targetColumn: fk.targetColumn,
        valueOverlap: fk.evidence.valueOverlap,
        cardinalityRatio: fk.evidence.cardinalityRatio,
        confidence: fk.confidence
      }));
  }

  /**
   * Persist enum/value-list verdicts from LLM response onto ColumnDefinition.
   * Keeps the highest-confidence verdict across multiple iterations.
   */
  protected persistEnumVerdicts(
    table: TableDefinition,
    columnDescriptions: ColumnDescriptionPromptResult[] | undefined,
    modelUsed: string
  ): void {
    if (!columnDescriptions) return;

    for (const colDesc of columnDescriptions) {
      if (!colDesc.valueList) continue;

      const column = table.columns.find(c => c.name === colDesc.columnName);
      if (!column) continue;

      const vl = colDesc.valueList;
      // Sanitize LLM-returned values: trim whitespace, drop empties and null sentinels
      const sanitizedValues = this.sanitizeEnumValues(vl.values);
      // If sanitization drops all values below 2, skip the verdict
      if (sanitizedValues.length < 2 && vl.isEnum) continue;

      // The prompt asks for a verdict only on enum candidates; enforce that here, and keep only
      // values observed in the column, so a verdict on a non-candidate or an invented value is dropped.
      const keptValues = this.enumCandidateGate.FilterVerdictValues(column, table.rowCount, sanitizedValues);
      if (keptValues === null && vl.isEnum) continue;

      const newVerdict: ValueListVerdict = {
        isEnum: vl.isEnum,
        type: vl.type,
        confidence: vl.confidence,
        values: keptValues ?? sanitizedValues,
        reasoning: vl.reasoning,
        source: 'llm',
        cardinalityAtDecision: column.statistics
          ? { distinct: column.statistics.distinctCount, total: column.statistics.totalRows }
          : undefined,
        decidedAt: new Date().toISOString(),
        modelUsed,
      };

      // Keep highest-confidence verdict across iterations
      if (!column.valueListVerdict || newVerdict.confidence > column.valueListVerdict.confidence) {
        column.valueListVerdict = newVerdict;
      }
    }
  }

  /**
   * Sanitize LLM-returned enum values: trim whitespace, drop empties and null sentinels.
   */
  private sanitizeEnumValues(values: string[] | undefined): string[] {
    if (!Array.isArray(values)) return [];
    const sentinels = new Set(['', 'NULL', 'null', 'N/A', 'n/a', '-', '--']);
    const seen = new Set<string>();
    const result: string[] = [];
    for (const raw of values) {
      if (typeof raw !== 'string') continue;
      const trimmed = raw.trim();
      if (sentinels.has(trimmed)) continue;
      if (seen.has(trimmed)) continue;
      seen.add(trimmed);
      result.push(trimmed);
    }
    return result;
  }

  /**
   * Build ground truth context for a table from config
   */
  private buildGroundTruthContext(schemaName: string, tableName: string): TableGroundTruthContext | undefined {
    const gt = this.config.groundTruth;
    if (!gt) return undefined;

    const tableKey = `${schemaName}.${tableName}`;
    const tableGT = gt.tables?.[tableKey];
    const schemaGT = gt.schemas?.[schemaName];

    // If no ground truth for this table or schema, return undefined
    if (!tableGT && !schemaGT) return undefined;

    const context: TableGroundTruthContext = {};

    if (tableGT?.description) context.tableDescription = tableGT.description;
    if (tableGT?.notes) context.tableNotes = tableGT.notes;
    if (tableGT?.businessDomain) context.businessDomain = tableGT.businessDomain;
    if (schemaGT?.businessDomain && !context.businessDomain) context.businessDomain = schemaGT.businessDomain;

    // Build column ground truth maps
    if (tableGT?.columns) {
      context.columnDescriptions = {};
      context.columnNotes = {};
      for (const [colName, colGT] of Object.entries(tableGT.columns)) {
        if (colGT.description) context.columnDescriptions[colName] = colGT.description;
        if (colGT.notes) context.columnNotes[colName] = colGT.notes;
      }
    }

    return context;
  }

  /**
   * Compare descriptions using LLM to determine material changes
   */
  private async compareDescriptions(
    run: AnalysisRun,
    table: TableDefinition,
    newResult: TableAnalysisPromptResult,
    schemaName: string,
    tableName: string
  ): Promise<SemanticComparisonPromptResult> {
    // Get previous iteration
    const previousIteration = table.descriptionIterations.length > 0
      ? table.descriptionIterations[table.descriptionIterations.length - 1]
      : null;

    // If no previous iteration, it's initial generation - don't waste tokens on comparison
    // Return minimal result with no column changes (they'll all be logged as "initial" anyway)
    if (!previousIteration) {
      return {
        tableMateriallyChanged: true,
        tableChangeReasoning: 'Initial generation (skipped semantic comparison)',
        columnChanges: [] // Don't log individual column changes for initial generation
      };
    }

    // Build previous column descriptions map
    const previousColumns = table.columns.map(col => ({
      columnName: col.name,
      description: col.description || ''
    }));

    // Build current column descriptions
    const currentColumns = newResult.columnDescriptions.map(col => ({
      columnName: col.columnName,
      description: col.description
    }));

    // Call semantic comparison prompt
    const result = await this.promptEngine.executePrompt<SemanticComparisonPromptResult>(
      'semantic-comparison',
      {
        schemaName,
        tableName,
        previousIteration: table.descriptionIterations.length,
        currentIteration: table.descriptionIterations.length + 1,
        previousTableDescription: previousIteration.description,
        previousColumns,
        currentTableDescription: newResult.tableDescription,
        currentColumns
      },
      {
        responseFormat: 'JSON'
      }
    );

    if (!result.success || !result.result) {
      // If comparison fails, assume changed to be safe
      return {
        tableMateriallyChanged: true,
        tableChangeReasoning: 'Comparison failed - assuming changed for safety',
        columnChanges: newResult.columnDescriptions.map(col => ({
          columnName: col.columnName,
          materiallyChanged: true,
          changeReasoning: 'Comparison failed'
        }))
      };
    }

    // Track tokens for comparison
    this.iterationTracker.addTokenUsage(run, result.tokensUsed, result.cost, result.inputTokens, result.outputTokens, this.config.ai.pricing);

    return result.result;
  }

  /**
   * Perform dependency-level sanity check
   * Checks consistency across tables at the same dependency level
   */
  public async PerformDependencyLevelSanityCheck(
    state: DatabaseDocumentation,
    run: AnalysisRun,
    level: number,
    tables: TableNode[]
  ): Promise<boolean> {
    try {
      const context = {
        dependencyLevel: level,
        tables: tables.map(t => {
          const tableDef = t.tableDefinition;
          return {
            schema: t.schema,
            table: t.table,
            description: tableDef?.description || 'No description yet',
            columns: tableDef?.columns.map(c => ({
              name: c.name,
              description: c.description || 'No description yet'
            })) || [],
            dependsOn: tableDef?.dependsOn || [],
            dependents: tableDef?.dependents || []
          };
        })
      };

      const result = await this.promptEngine.executePrompt<DependencyLevelSanityCheckResult>(
        'dependency-level-sanity-check',
        context,
        {
          responseFormat: 'JSON'
        }
      );

      if (result.success && result.result) {
        // Track this sanity check
        const sanityCheckRecord = {
          timestamp: new Date().toISOString(),
          checkType: 'dependency_level' as const,
          scope: `level ${level}`,
          hasMaterialIssues: result.result.hasMaterialIssues,
          issuesFound: result.result.tableIssues.length,
          tablesAffected: result.result.tableIssues.map(i => i.tableName),
          result: result.result.hasMaterialIssues ? 'issues_corrected' as const : 'no_issues' as const,
          tokensUsed: result.tokensUsed,
          promptInput: result.promptInput,
          promptOutput: result.promptOutput
        };

        run.sanityChecks.push(sanityCheckRecord);
        run.sanityCheckCount++;

        // Track tokens
        this.iterationTracker.addTokenUsage(run, result.tokensUsed, result.cost, result.inputTokens, result.outputTokens, this.config.ai.pricing);

        // Log issues
        if (result.result.hasMaterialIssues) {
          for (const issue of result.result.tableIssues) {
            this.iterationTracker.addWarning(
              run,
              `[Level ${level}] ${issue.severity.toUpperCase()}: ${issue.tableName} - ${issue.description}`
            );
          }
        }

        return result.result.hasMaterialIssues;
      }

      return false;
    } catch (error) {
      this.iterationTracker.addError(
        run,
        `Dependency-level sanity check failed for level ${level}: ${(error as Error).message}`
      );
      return false;
    }
  }

  /** @deprecated Use {@link PerformDependencyLevelSanityCheck}. */
  public async performDependencyLevelSanityCheck(
    state: DatabaseDocumentation,
    run: AnalysisRun,
    level: number,
    tables: TableNode[]
  ): Promise<boolean> {
    return this.PerformDependencyLevelSanityCheck(state, run, level, tables);
  }

  /**
   * Perform schema-level sanity check
   * Holistic review after entire schema is analyzed
   */
  public async PerformSchemaLevelSanityCheck(
    state: DatabaseDocumentation,
    run: AnalysisRun,
    schema: SchemaDefinition
  ): Promise<boolean> {
    try {
      const context = {
        schemaName: schema.name,
        tables: schema.tables.map(t => ({
          name: t.name,
          description: t.description || 'No description yet',
          rowCount: t.rowCount,
          dependencyLevel: t.dependencyLevel,
          columns: t.columns.map(c => ({
            name: c.name,
            dataType: c.dataType,
            description: c.description || 'No description yet'
          })),
          dependsOn: t.dependsOn,
          dependents: t.dependents
        }))
      };

      const result = await this.promptEngine.executePrompt<SchemaLevelSanityCheckResult>(
        'schema-level-sanity-check',
        context,
        {
          responseFormat: 'JSON'
        }
      );

      if (result.success && result.result) {
        // Update schema description if provided
        if (result.result.schemaLevelIssues.some(i => i.suggestedSchemaDescription)) {
          const suggested = result.result.schemaLevelIssues.find(i => i.suggestedSchemaDescription);
          if (suggested?.suggestedSchemaDescription) {
            this.stateManager.updateSchemaDescription(
              schema,
              suggested.suggestedSchemaDescription,
              'Generated from schema-level sanity check',
              run.modelUsed
            );
          }
        }

        // Track this sanity check
        const sanityCheckRecord = {
          timestamp: new Date().toISOString(),
          checkType: 'schema_level' as const,
          scope: `${schema.name} schema`,
          hasMaterialIssues: result.result.hasMaterialIssues,
          issuesFound: result.result.schemaLevelIssues.length + result.result.tableIssues.length,
          tablesAffected: [
            ...result.result.tableIssues.map(i => i.tableName),
            ...result.result.schemaLevelIssues.flatMap(i => i.affectedTables)
          ],
          result: result.result.hasMaterialIssues ? 'issues_corrected' as const : 'no_issues' as const,
          tokensUsed: result.tokensUsed,
          promptInput: result.promptInput,
          promptOutput: result.promptOutput
        };

        run.sanityChecks.push(sanityCheckRecord);
        run.sanityCheckCount++;

        // Track tokens
        this.iterationTracker.addTokenUsage(run, result.tokensUsed, result.cost, result.inputTokens, result.outputTokens, this.config.ai.pricing);

        // Log issues
        if (result.result.hasMaterialIssues) {
          for (const issue of result.result.schemaLevelIssues) {
            this.iterationTracker.addWarning(
              run,
              `[Schema ${schema.name}] ${issue.severity.toUpperCase()}: ${issue.issueType} - ${issue.description}`
            );
          }
          for (const issue of result.result.tableIssues) {
            this.iterationTracker.addWarning(
              run,
              `[Schema ${schema.name}] ${issue.severity.toUpperCase()}: ${issue.tableName} - ${issue.description}`
            );
          }
        }

        return result.result.hasMaterialIssues;
      }

      return false;
    } catch (error) {
      this.iterationTracker.addError(
        run,
        `Schema-level sanity check failed for ${schema.name}: ${(error as Error).message}`
      );
      return false;
    }
  }

  /** @deprecated Use {@link PerformSchemaLevelSanityCheck}. */
  public async performSchemaLevelSanityCheck(
    state: DatabaseDocumentation,
    run: AnalysisRun,
    schema: SchemaDefinition
  ): Promise<boolean> {
    return this.PerformSchemaLevelSanityCheck(state, run, schema);
  }

  /**
   * Perform cross-schema sanity check
   * Validates consistency across all schemas
   */
  public async PerformCrossSchemaSanityCheck(
    state: DatabaseDocumentation,
    run: AnalysisRun
  ): Promise<boolean> {
    if (state.schemas.length <= 1) {
      return false; // No need for cross-schema check
    }

    try {
      const context = {
        schemas: state.schemas.map(s => ({
          schemaName: s.name,
          description: s.description || 'No description yet',
          tableCount: s.tables.length,
          tables: s.tables.map(t => ({
            name: t.name,
            description: t.description || 'No description yet',
            rowCount: t.rowCount
          }))
        }))
      };

      const result = await this.promptEngine.executePrompt<CrossSchemaSanityCheckResult>(
        'cross-schema-sanity-check',
        context,
        {
          responseFormat: 'JSON'
        }
      );

      if (result.success && result.result) {
        // Track this sanity check
        const sanityCheckRecord = {
          timestamp: new Date().toISOString(),
          checkType: 'cross_schema' as const,
          scope: 'all schemas',
          hasMaterialIssues: result.result.hasMaterialIssues,
          issuesFound: result.result.crossSchemaIssues.length + result.result.schemaIssues.length,
          tablesAffected: result.result.crossSchemaIssues.flatMap(i =>
            i.affectedTables.map(t => `${t.schema}.${t.table}`)
          ),
          result: result.result.hasMaterialIssues ? 'issues_corrected' as const : 'no_issues' as const,
          tokensUsed: result.tokensUsed,
          promptInput: result.promptInput,
          promptOutput: result.promptOutput
        };

        run.sanityChecks.push(sanityCheckRecord);
        run.sanityCheckCount++;

        // Track tokens
        this.iterationTracker.addTokenUsage(run, result.tokensUsed, result.cost, result.inputTokens, result.outputTokens, this.config.ai.pricing);

        // Log issues
        if (result.result.hasMaterialIssues) {
          for (const issue of result.result.crossSchemaIssues) {
            this.iterationTracker.addWarning(
              run,
              `[Cross-Schema] ${issue.severity.toUpperCase()}: ${issue.issueType} - ${issue.description}`
            );
          }
          for (const issue of result.result.schemaIssues) {
            this.iterationTracker.addWarning(
              run,
              `[Schema ${issue.schemaName}] ${issue.issueType} - ${issue.description}`
            );
          }
        }

        return result.result.hasMaterialIssues;
      }

      return false;
    } catch (error) {
      this.iterationTracker.addError(
        run,
        `Cross-schema sanity check failed: ${(error as Error).message}`
      );
      return false;
    }
  }

  /** @deprecated Use {@link PerformCrossSchemaSanityCheck}. */
  public async performCrossSchemaSanityCheck(
    state: DatabaseDocumentation,
    run: AnalysisRun
  ): Promise<boolean> {
    return this.PerformCrossSchemaSanityCheck(state, run);
  }

  /**
   * Check convergence
   */
  public CheckConvergence(state: DatabaseDocumentation, run: AnalysisRun): boolean {
    const result = this.convergenceDetector.hasConverged(state, run);

    if (result.converged) {
      this.iterationTracker.completeRun(run, true, result.reason);
      return true;
    }

    return false;
  }

  /** @deprecated Use {@link CheckConvergence}. */
  public checkConvergence(state: DatabaseDocumentation, run: AnalysisRun): boolean {
    return this.CheckConvergence(state, run);
  }

  /**
   * Execute backpropagation
   */
  public async ExecuteBackpropagation(
    state: DatabaseDocumentation,
    run: AnalysisRun,
    triggers: BackpropagationTrigger[]
  ): Promise<void> {
    if (!this.config.analysis.backpropagation.enabled) {
      return;
    }

    if (triggers.length === 0) {
      return;
    }

    const backpropResult = await this.backpropagationEngine.execute(state, run, triggers);
    if (this.incrementalTracker && this.graphNodes && backpropResult.updatedTableKeys.length > 0) {
      this.incrementalTracker.RecordBackpropagationRevisions(backpropResult.updatedTableKeys, this.graphNodes);
    }
  }

  /** @deprecated Use {@link ExecuteBackpropagation}. */
  public async executeBackpropagation(
    state: DatabaseDocumentation,
    run: AnalysisRun,
    triggers: BackpropagationTrigger[]
  ): Promise<void> {
    return this.ExecuteBackpropagation(state, run, triggers);
  }


  /**
   * Extract FK insights from column descriptions and create feedback to discovery phase
   *
   * **DEPRECATED**: This method previously used brittle regex heuristics to parse natural language
   * descriptions. Per architectural decision, we should use LLM for language understanding, not regex.
   *
   * **TODO**: Replace with structured LLM output approach:
   * 1. Update table-analysis prompt to include a "foreignKeys" array in JSON response:
   *    {
   *      "tableDescription": "...",
   *      "columnDescriptions": [...],
   *      "foreignKeys": [
   *        { "column": "prd_id", "referencesTable": "inv.prd", "referencesColumn": "prd_id" }
   *      ]
   *    }
   * 2. Process the structured foreignKeys array directly instead of parsing descriptions
   * 3. Use deterministic code only for statistics calculation, LLM for reasoning
   *
   * For now, this method is disabled to prevent brittle regex-based FK detection.
   */
  private extractAndFeedbackFKInsights(
    state: DatabaseDocumentation,
    schemaName: string,
    tableName: string,
    columnDescriptions: import('../types/prompts.js').ColumnDescriptionPromptResult[]
  ): void {
    // Method disabled - awaiting structured LLM output implementation
    console.log(`[AnalysisEngine] extractAndFeedbackFKInsights disabled - awaiting structured FK output from LLM`);
    return;
  }

  /**
   * Process PK proposal from LLM. The LLM can propose a PK, but it must pass deterministic
   * eligibility: every column exists and has no nulls, and the key is unique — a single column
   * by its own statistics, a composite key as a combination (checked in the database).
   * If any check fails, the entire proposal is rejected.
   */
  private async processPKInsightFromLLM(
    state: DatabaseDocumentation,
    schemaName: string,
    tableName: string,
    pkProposal: import('../types/prompts.js').PrimaryKeyPromptResult
  ): Promise<void> {
    const discoveryPhase = state.phases.keyDetection;
    if (!discoveryPhase || !pkProposal || !pkProposal.columns || pkProposal.columns.length === 0) return;

    const columns = pkProposal.columns;
    const confidence = Math.round(pkProposal.confidence * 100);

    // Check if we already have a confirmed PK for this table
    const existingConfirmedPK = discoveryPhase.discovered.primaryKeys.find(pk =>
      pk.schemaName === schemaName &&
      pk.tableName === tableName &&
      pk.status === 'confirmed'
    );

    if (existingConfirmedPK) {
      // Already have a confirmed PK — check if LLM agrees
      const sameColumns = existingConfirmedPK.columnNames.length === columns.length &&
        existingConfirmedPK.columnNames.every(c => columns.some(pc => pc.toLowerCase() === c.toLowerCase()));

      if (sameColumns) {
        // LLM agrees with existing PK — boost confidence
        existingConfirmedPK.confidence = Math.min(existingConfirmedPK.confidence + 10, 100);
        existingConfirmedPK.validatedByLLM = true;
        console.log(`[AnalysisEngine] LLM confirmed existing PK: ${schemaName}.${tableName} (${columns.join(', ')}), confidence: ${existingConfirmedPK.confidence}`);
      } else {
        // LLM disagrees — log but don't override a confirmed PK
        console.log(`[AnalysisEngine] LLM proposed different PK for ${schemaName}.${tableName}: [${columns.join(', ')}] vs confirmed [${existingConfirmedPK.columnNames.join(', ')}] — keeping confirmed`);
      }
      return;
    }

    // Check if an existing candidate matches
    const existingCandidate = discoveryPhase.discovered.primaryKeys.find(pk =>
      pk.schemaName === schemaName &&
      pk.tableName === tableName &&
      pk.columnNames.length === columns.length &&
      pk.columnNames.every(c => columns.some(pc => pc.toLowerCase() === c.toLowerCase()))
    );

    if (existingCandidate) {
      // LLM confirms a stats candidate — promote and boost
      existingCandidate.validatedByLLM = true;
      existingCandidate.status = 'confirmed';
      existingCandidate.confidence = Math.min(existingCandidate.confidence + 20, 100);
      console.log(`[AnalysisEngine] LLM confirmed PK candidate: ${schemaName}.${tableName} (${columns.join(', ')}), confidence: ${existingCandidate.confidence}`);
      this.applyTablePrimaryKey(state, discoveryPhase, schemaName, tableName);
      return;
    }

    // New PK proposal — verify it deterministically
    const table = this.stateManager.findTable(state, schemaName, tableName);
    if (!table) return;
    const sampleSize = this.config.analysis.relationshipDiscovery?.sampling?.maxRowsPerTable ?? 1000;
    const driver = this.driver;
    const verdict = await CheckPKProposal(table, columns,
      driver ? (cols) => driver.checkColumnCombinationUniqueness(schemaName, tableName, cols, sampleSize) : undefined);
    if (!verdict.Eligible) {
      console.log(`[AnalysisEngine] LLM PK rejected: ${schemaName}.${tableName} ${verdict.Reason}`);
      return;
    }
    const pkColumns = verdict.Columns ?? columns;

    // All columns pass — create new PK candidate
    const newPK: import('../types/discovery.js').PKCandidate = {
      schemaName,
      tableName,
      columnNames: pkColumns,
      confidence,
      evidence: {
        uniqueness: 1.0,
        nullCount: 0,
        totalRows: table.rowCount || 0,
        dataPattern: pkColumns.length > 1 ? 'composite' : 'unknown',
        namingScore: 0.5,
        dataTypeScore: 0.8,
        warnings: ['Created from LLM proposal — passed deterministic eligibility']
      },
      discoveredInIteration: 1,
      validatedByLLM: true,
      status: 'confirmed'
    };

    discoveryPhase.discovered.primaryKeys.push(newPK);
    this.applyTablePrimaryKey(state, discoveryPhase, schemaName, tableName);
    this.incrementalTracker?.RecordLLMPKChange(`${schemaName}.${tableName}`);

    console.log(`[AnalysisEngine] Created PK from LLM: ${schemaName}.${tableName} (${pkColumns.join(', ')}) confidence: ${confidence}`);
  }

  /**
   * Process structured FK insights from LLM and create feedback to discovery phase
   *
   * Uses the foreignKeys array from table-analysis prompt response instead of brittle regex parsing.
   * Per architectural decision: use LLM for language understanding, deterministic code for processing.
   */
  /**
   * Probe an LLM-proposed foreign key.
   *
   * Returns `Unprobed` rather than throwing for every reason a probe can fail to run —
   * no verifier injected, no such table or column in the analysed state, or the driver
   * reporting that it could not evaluate the join. `Refuted` is reserved for a probe
   * that RAN and measured containment below the floor, because only that is evidence
   * the key is wrong.
   */
  private async verifyProposedFK(
    childSchema: string,
    childTable: string,
    childColumn: string,
    parentSchema: string,
    parentTable: string,
    parentColumn: string
  ): Promise<JoinProbeResult> {
    const now = new Date().toISOString();
    if (!this.keyVerifier) {
      return {
        Status: 'Unprobed',
        Containment: null,
        Reason: 'no key verifier configured for this run',
        ProbedAt: now
      };
    }
    if (!parentColumn || !parentTable || !parentSchema) {
      return {
        Status: 'Unprobed',
        Containment: null,
        Reason: 'LLM did not name a complete target column',
        ProbedAt: now
      };
    }
    return this.keyVerifier.Verify({
      Child: { Schema: childSchema, Table: childTable, Column: childColumn },
      Parent: { Schema: parentSchema, Table: parentTable, Column: parentColumn }
    });
  }

  private async processFKInsightsFromLLM(
    state: DatabaseDocumentation,
    schemaName: string,
    tableName: string,
    foreignKeys: import('../types/prompts.js').ForeignKeyPromptResult[]
  ): Promise<void> {
    const discoveryPhase = state.phases.keyDetection;
    if (!discoveryPhase || !foreignKeys || foreignKeys.length === 0) return;

    console.log(`[AnalysisEngine] Processing ${foreignKeys.length} structured FK insights from LLM for ${schemaName}.${tableName}`);

    for (const fk of foreignKeys) {
      const { columnName, referencesColumn, confidence } = fk;
      // LLM often returns referencesTable as "SCHEMA.TABLE" format — strip the schema prefix
      let referencesSchema = fk.referencesSchema;
      let referencesTable = fk.referencesTable;
      if (referencesTable.includes('.')) {
        const parts = referencesTable.split('.');
        // If the schema part matches referencesSchema, just take the table name
        // Otherwise use the schema from the qualified name
        referencesSchema = parts[0];
        referencesTable = parts[parts.length - 1];
      }

      // Create feedback for this FK
      const feedback: import('../types/discovery.js').AnalysisToDiscoveryFeedback = {
        type: 'new_relationship',
        evidence: `LLM-identified FK: ${columnName} -> ${referencesSchema}.${referencesTable}.${referencesColumn} (confidence: ${confidence})`,
        tableName,
        columnName,
        affectedCandidates: [],
        recommendation: 'add_new',
        newRelationship: {
          targetTable: `${referencesSchema}.${referencesTable}`,
          targetColumn: referencesColumn
        }
      };

      // Check if this column is already a detected single-column PK (1:1 / is-a).
      // Composite PK members (junction/history tables) routinely double as FKs.
      const existingPK = discoveryPhase.discovered.primaryKeys.find(pk =>
        pk.status !== 'rejected' &&
        pk.schemaName === schemaName &&
        pk.tableName === tableName &&
        pk.columnNames.length === 1 &&
        pk.columnNames[0] === columnName
      );

      if (existingPK && existingPK.status === 'confirmed') {
        // A confirmed PK should not also be an FK without strong statistical evidence.
        // PK-as-FK (is-a / 1:1 relationships) is extremely rare in production databases.
        // LLM hallucination of PK→FK relationships is common, especially for "ID" columns.
        // Skip this FK suggestion entirely — the PK designation takes priority.
        console.log(`[AnalysisEngine] Rejecting LLM FK suggestion for confirmed PK: ${schemaName}.${tableName}.${columnName} -> ${referencesSchema}.${referencesTable}.${referencesColumn}`);
        continue;
      }

      // ── Verify the proposed join before anything is confirmed ────────────────
      //
      // This is the gate that was missing. The statistical path (FKDetector) probes
      // and rejects below 75% containment at its GATE 6; this path never probed at
      // all — it wrote a literal `valueOverlap: 0` placeholder, set
      // `status: 'confirmed'`, and stamped `column.isForeignKey = true`. The
      // additionalSchemaInfo generator then emits from BOTH
      // `discovered.foreignKeys` (gated on confidence + status, never on overlap)
      // and `column.foreignKeyReferences` (gated on nothing at all), so an
      // LLM-proposed key reached the output through two independent unchecked doors.
      //
      // The shape this catches: a connector schema whose parent key is namespaced
      // `<product>:<id>` while children store the bare id. "A foreign key points at
      // the parent's primary key" is correct almost everywhere and unfalsifiable
      // from schema shape, so the LLM proposes it for every child table and every
      // one of them matches zero rows.
      const probe = await this.verifyProposedFK(
        schemaName, tableName, columnName,
        referencesSchema, referencesTable, referencesColumn
      );

      if (probe.Status === 'Refuted') {
        // Measured, not assumed: the probe ran and the join matches (near) nothing.
        // Dropping it here is the only place it can be dropped — once the column is
        // stamped, the introspected-FK path emits it with no gate to fail. It runs
        // before the PK block below, so a refuted proposal is not evidence against a
        // PK candidate either.
        console.log(`[AnalysisEngine] Rejecting LLM FK — probe refuted: ${schemaName}.${tableName}.${columnName} -> ${referencesSchema}.${referencesTable}.${referencesColumn} (${probe.Reason})`);
        this.onProgress(
          `Rejected LLM-proposed FK ${schemaName}.${tableName}.${columnName} → ${referencesTable}.${referencesColumn}: ${probe.Reason}`,
          { refutedKey: `${schemaName}.${tableName}.${columnName}` }
        );
        continue;
      }

      // Verified or Unprobed both proceed. Unprobed proceeds deliberately: refusing
      // whenever the probe cannot run turns a permissions or timeout problem into
      // total key loss with no signal. It proceeds STAMPED, so a consumer can tell a
      // checked key from an unchecked one.
      const verificationStamp = StampFor('LLM', probe);

      if (existingPK && existingPK.status !== 'confirmed') {
        // PK exists but isn't confirmed — LLM suggesting it's an FK is evidence
        // that the PK detection was wrong. Reject the PK.
        existingPK.status = 'rejected';
        feedback.affectedCandidates.push(`PK:${schemaName}.${tableName}.${columnName}`);
        for (const pkColName of existingPK.columnNames) {
          const coveredElsewhere = discoveryPhase.discovered.primaryKeys.some(
            other =>
              other !== existingPK &&
              other.status !== 'rejected' &&
              other.schemaName === schemaName &&
              other.tableName === tableName &&
              other.columnNames.includes(pkColName)
          );
          if (!coveredElsewhere) {
            const pkCol = this.findColumnInState(state, schemaName, tableName, pkColName);
            if (pkCol && !pkCol.isCatalogPrimaryKey) pkCol.isPrimaryKey = false;
          }
        }
        console.log(`[AnalysisEngine] FK from LLM: ${schemaName}.${tableName}.${columnName} -> ${referencesSchema}.${referencesTable}, rejecting unconfirmed PK`);
      }

      // Check if we already have this exact FK candidate - boost confidence
      const existingFK = discoveryPhase.discovered.foreignKeys.find(fk =>
        fk.schemaName === schemaName &&
        fk.sourceTable === tableName &&
        fk.sourceColumn === columnName &&
        fk.targetSchema === referencesSchema &&
        fk.targetTable === referencesTable &&
        fk.targetColumn === referencesColumn
      );

      if (existingFK && existingFK.status === 'candidate') {
        existingFK.validatedByLLM = true;
        existingFK.status = 'confirmed';
        existingFK.confidence = Math.min(existingFK.confidence + 20, 100);
        existingFK.verification = verificationStamp;
        feedback.type = 'confidence_change';
        feedback.newConfidence = existingFK.confidence;
        feedback.affectedCandidates.push(`FK:${schemaName}.${tableName}.${columnName}`);

        const column = this.findColumnInState(state, schemaName, tableName, columnName);
        if (column) {
          column.isForeignKey = true;
          column.foreignKeyReferences = {
            schema: referencesSchema,
            table: referencesTable,
            column: referencesColumn,
            referencedColumn: referencesColumn
          };
        }

        // Update table-level dependsOn and dependents arrays for ERD generation
        this.updateTableDependencies(state, schemaName, tableName, referencesSchema, referencesTable, columnName, referencesColumn);

        console.log(`[AnalysisEngine] Confirmed FK: ${schemaName}.${tableName}.${columnName} -> ${referencesSchema}.${referencesTable}.${referencesColumn}, confidence: ${existingFK.confidence}`);
      } else {
        // Create new FK from LLM insight
        const newFK: import('../types/discovery.js').FKCandidate = {
          schemaName,
          sourceTable: tableName,
          sourceColumn: columnName,
          targetSchema: referencesSchema,
          targetTable: referencesTable,
          targetColumn: referencesColumn,
          confidence: Math.round(confidence * 100),
          evidence: {
            namingMatch: 0.9,
            // Real measurements where the probe ran. These were hardcoded 0 / 0 / 0,
            // which is indistinguishable from a probe that ran and found nothing —
            // the exact conflation that let a schema of zero-match keys be emitted
            // with the same apparent confidence as a correct one.
            valueOverlap: probe.Containment ? probe.Containment.Containment : 0,
            cardinalityRatio: 0,
            dataTypeMatch: true,
            nullPercentage: 0,
            sampleSize: probe.Containment ? probe.Containment.SampledValues : 0,
            orphanCount: probe.Containment
              ? probe.Containment.SampledValues - probe.Containment.MatchedValues
              : 0,
            warnings: probe.Status === 'Unprobed'
              ? ['Created from structured LLM output', `Join NOT verified: ${probe.Reason}`]
              : ['Created from structured LLM output', `Join verified: ${probe.Reason}`]
          },
          discoveredInIteration: 1,
          validatedByLLM: true,
          status: 'confirmed',
          verification: verificationStamp
        };

        discoveryPhase.discovered.foreignKeys.push(newFK);
        this.incrementalTracker?.RecordLLMFKChange(`${schemaName}.${tableName}`);
        feedback.newConfidence = newFK.confidence;
        feedback.affectedCandidates.push(`FK:${schemaName}.${tableName}.${columnName}`);

        const column = this.findColumnInState(state, schemaName, tableName, columnName);
        if (column) {
          column.isForeignKey = true;
          column.foreignKeyReferences = {
            schema: referencesSchema,
            table: referencesTable,
            column: referencesColumn,
            referencedColumn: referencesColumn
          };
        }

        // Update table-level dependsOn and dependents arrays for ERD generation
        this.updateTableDependencies(state, schemaName, tableName, referencesSchema, referencesTable, columnName, referencesColumn);

        console.log(`[AnalysisEngine] Created FK from LLM: ${schemaName}.${tableName}.${columnName} -> ${referencesSchema}.${referencesTable}.${referencesColumn}`);
      }

      discoveryPhase.feedbackFromAnalysis.push(feedback);
    }
  }

  /** The primary-key confidence floor on the candidates' 0–100 scale. */
  private primaryKeyFloor(): number {
    return (this.config.analysis.relationshipDiscovery?.confidence?.primaryKeyMinimum ?? 0.7) * 100;
  }

  /**
   * Re-applies one table's primary key after a candidate changed, so the table keeps exactly its
   * best surviving candidate and the columns of the others are unflagged.
   */
  private applyTablePrimaryKey(
    state: DatabaseDocumentation,
    discoveryPhase: RelationshipDiscoveryPhase,
    schemaName: string,
    tableName: string
  ): void {
    const tableCandidates = discoveryPhase.discovered.primaryKeys.filter(pk => pk.schemaName === schemaName && pk.tableName === tableName);
    ApplyBestPrimaryKeys(state, tableCandidates, this.primaryKeyFloor());
  }

  /**
   * Find a column in the state schemas
   */
  private findColumnInState(
    state: DatabaseDocumentation,
    schemaName: string,
    tableName: string,
    columnName: string
  ): ColumnDefinition | null {
    const schema = state.schemas.find(s => s.name === schemaName);
    if (!schema) return null;

    const table = schema.tables.find(t => t.name === tableName);
    if (!table) return null;

    return table.columns.find(c => c.name === columnName) || null;
  }

  /**
   * Update table-level dependsOn and dependents arrays when creating FK relationships
   * This is required for ERD diagram generation
   */
  private updateTableDependencies(
    state: DatabaseDocumentation,
    sourceSchemaName: string,
    sourceTableName: string,
    targetSchemaName: string,
    targetTableName: string,
    sourceColumnName: string,
    targetColumnName: string
  ): void {
    // Normalize: strip schema prefix from table names if present (LLM sometimes returns "SCHEMA.TABLE")
    if (targetTableName.includes('.')) {
      const parts = targetTableName.split('.');
      targetSchemaName = parts[0];
      targetTableName = parts[parts.length - 1];
    }

    // Find source table and add to its dependsOn array
    const sourceSchema = state.schemas.find(s => s.name === sourceSchemaName);
    if (sourceSchema) {
      const sourceTable = sourceSchema.tables.find(t => t.name === sourceTableName);
      if (sourceTable) {
        // Check if this dependency already exists (normalize existing entries for comparison)
        const existingDep = sourceTable.dependsOn.find(
          dep => {
            const depTable = dep.table.includes('.') ? dep.table.split('.').pop()! : dep.table;
            return dep.schema === targetSchemaName &&
                   depTable === targetTableName &&
                   dep.column === sourceColumnName;
          }
        );

        if (!existingDep) {
          sourceTable.dependsOn.push({
            schema: targetSchemaName,
            table: targetTableName,
            column: sourceColumnName,
            referencedColumn: targetColumnName
          });
          console.log(`[AnalysisEngine] Updated dependsOn for ${sourceSchemaName}.${sourceTableName} -> ${targetSchemaName}.${targetTableName}`);
        }
      }
    }

    // Find target table and add to its dependents array
    const targetSchema = state.schemas.find(s => s.name === targetSchemaName);
    if (targetSchema) {
      const targetTable = targetSchema.tables.find(t => t.name === targetTableName);
      if (targetTable) {
        // Check if this dependent already exists
        const existingDep = targetTable.dependents.find(
          dep => dep.schema === sourceSchemaName &&
                 dep.table === sourceTableName &&
                 dep.column === sourceColumnName
        );

        if (!existingDep) {
          targetTable.dependents.push({
            schema: sourceSchemaName,
            table: sourceTableName,
            column: sourceColumnName,
            referencedColumn: targetColumnName
          });
          console.log(`[AnalysisEngine] Updated dependents for ${targetSchemaName}.${targetTableName} <- ${sourceSchemaName}.${sourceTableName}`);
        }
      }
    }
  }

  /**
   * Resolve target table from LLM hint (e.g., "product", "warehouse", "supplier")
   * Returns the best matching table and its likely PK column
   */
  private resolveTargetTable(
    state: DatabaseDocumentation,
    tableHint: string,
    currentSchema: string
  ): { schema: string; table: string; column: string } | null {
    const hint = tableHint.toLowerCase().trim();

    // Search all schemas for matching table names
    for (const schema of state.schemas) {
      for (const table of schema.tables) {
        const tableLower = table.name.toLowerCase();

        // Direct match
        if (tableLower === hint || tableLower === hint + 's' || tableLower + 's' === hint) {
          // Find PK column (prefer columns ending in _id or named id)
          const pkColumn = table.columns.find(c => c.isPrimaryKey);
          if (pkColumn) {
            return {
              schema: schema.name,
              table: table.name,
              column: pkColumn.name
            };
          }

          // Fallback: look for column ending in _id or just 'id'
          const idColumn = table.columns.find(c =>
            c.name.toLowerCase() === 'id' ||
            c.name.toLowerCase() ===  `${tableLower}_id` ||
            c.name.toLowerCase().endsWith('_id')
          );

          if (idColumn) {
            return {
              schema: schema.name,
              table: table.name,
              column: idColumn.name
            };
          }

          // Fallback: first column
          if (table.columns.length > 0) {
            return {
              schema: schema.name,
              table: table.name,
              column: table.columns[0].name
            };
          }
        }

        // Partial match (e.g., "product" matches "prd", "products")
        if (tableLower.includes(hint) || hint.includes(tableLower)) {
          const pkColumn = table.columns.find(c => c.isPrimaryKey);
          if (pkColumn) {
            return {
              schema: schema.name,
              table: table.name,
              column: pkColumn.name
            };
          }
        }
      }
    }

    return null;
  }
}
