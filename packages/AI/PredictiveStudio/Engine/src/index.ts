/**
 * @module @memberjunction/predictive-studio
 *
 * Server-side engine for MemberJunction Predictive Studio. This is a scaffold —
 * the real components land in later phases. The engine composes onto existing MJ
 * substrates (Record Set Processing, Remote Operations, Agents, Vectors) and the
 * Python sidecar, per `plans/predictive-studio.md`.
 *
 * This package depends on `@memberjunction/predictive-studio-core` for its type
 * contracts and on the MJ core/global packages for entity + class-factory access.
 */

import type { ModelingPlanSpec } from '@memberjunction/predictive-studio-core';

import { PredictiveStudioEvidenceGuard, PredictiveStudioPublishRecordGuard, PredictiveStudioStatusGuard } from './registry';
import { PredictiveStudioScoringBindingGuard } from './governance';
import { FeatureValueEffectiveRangeGuard } from './feature-values/effective-range-guard';
import { AgentDecisionLog, BuildApprovalClaims, BuildApprovalResolver, PlanAnswerAuthorshipGuard, PredictiveStudioAgentNotePolicy } from './agent';

// The self-managing Python-sidecar client `MLSidecar` lives in its own package,
// `@memberjunction/predictive-studio-sidecar` — import it directly from there.
// It is intentionally NOT re-exported here (CLAUDE.md rule 5: no cross-package re-exports).

// FeatureAssembly executor + as-of / leakage-guard correctness primitives (§5/§6).
export * from './feature-assembly';

// Training Snapshot — the matrix (with the header the trainer reads), row manifest and per-value provenance files,
// their hashes and the snapshot content hash, the assembly code-version stamp, the write-once file stores, the
// holdout carver, the snapshot builder, and training and retraining from a snapshot.
export * from './snapshot/index';

// Predictive Studio file storage — PredictiveStudioStorage: the one MJ storage provider (PS_STORAGE_PROVIDER) Training
// Snapshot and trained model files are written to, and the providers stored files' MJ: Files rows name.
export * from './storage/ps-storage-provider';

// Evaluation Protocol version rows — EvaluationProtocolVersioning: version 1 as its own lineage root, every later
// version under it, written the way Prediction Unit versions are.
export * from './protocol';

// Prediction Unit rows — PredictionUnitRowReader: one row per grain record (or grain record x period) with its
// decision date, outcome window and label; censored, label-known and empty-label rows are excluded and counted.
export * from './prediction-unit';

// Feature Pipeline discovery + monitoring — FeaturePipelineEngine (BaseEngine cache
// over the categorized MJ: Record Processes rows) + its projection types (§5.4 / SP6).
export * from './feature-pipelines';

// Training orchestration — TrainingEngine + its injected seams (§3/§4.3/§4.4/§8.2/§11).
export * from './training';

// Model registry — RegistryContext (the request's user and the provider every registry, gate and scoring call runs on)
// and ArtifactRegistry (write-once artifact storage, and a verified ArtifactLoad on every load).
export * from './registry';

// Governance — StoredEvidenceBuilder (a model's evidence from stored rows), SignOffService (a person's recorded sign-off,
// evidence-hashed) and StoredSignOffLookup (the gate's read of the request's approving sign-off).
export * from './governance';

// The registry's PreSave guards, registered once per process by every process that loads the Engine (MJAPI among
// them): the status guard (only the lifecycle gate changes MJ: ML Models.Status, re-derived on every publish) and the
// evidence guard (stored evidence is write-once), and the publish-record guard (MJ: ML Model Publish Records rows are
// created only by SignOffService and the lifecycle gate, and never changed or deleted). Each is idempotent, across
// copies of this module too.
PredictiveStudioStatusGuard.Register();
PredictiveStudioEvidenceGuard.Register();
PredictiveStudioPublishRecordGuard.Register();
// The Feature Value effective-range guard: a Pipeline/Human row's create, or a change of its EffectiveAsOf, EffectiveTo
// or SourceUserID, only through FeatureValueWriteAuthorisations (PR 5 B1, D5-30).
FeatureValueEffectiveRangeGuard.Register();
// The scoring binding guard: a binding's Status changes only through ScoringBindings.Withdraw, its ViewAuthorizationID
// only for a caller holding the stored authorization.
PredictiveStudioScoringBindingGuard.Register();
// The agent's build approval (PR 5, A2): the claim guard (MJ: ML Build Approval Claims rows are written only by
// BuildApprovalClaims.Claim and .Settle, never deleted) and the answering-save hook (an answer to the Model Development
// Agent's plan request that is not the person's own client save is recorded with no responder, D-090 rule 3).
BuildApprovalClaims.Register();
BuildApprovalResolver.Register();
// The agent's decision log (PR 5, A4): MJ: Agent Decision Logs rows are appended only by AgentDecisionLog.Append and
// never changed or deleted afterwards (D5-24).
AgentDecisionLog.Register();
// The agent memory policy (PR 5, A5): Predictive Studio agent notes are created Pending, never Provisional, and made
// Active only by the automated activation rule (source model Published with a publish record, unflagged; user or company).
PredictiveStudioAgentNotePolicy.Register();
// PR 6: only the person may write a plan card's approve answer into a conversation (chat approval, D-090).
PlanAnswerAuthorshipGuard.Register();

// Scoring — MLModelInferenceProcessor (Record Set Processing work type) + write-back (§10), and the daily prediction
// retention job's driver (PredictiveStudioPredictionRetentionJobDriver, registered with BaseScheduledJob on load).
export * from './scoring';

// Scheduling — CreateScheduledModelScoring: bind a trained model to write its
// prediction into a target entity column on a recurring schedule, by assembling a
// single scheduled MJ: Record Processes row (the north-star enabler, PS2-6).
export * from './scheduling';

// Experiment orchestration — deterministic, wave-based ExperimentOrchestrator that
// executes an approved ModelingPlanSpec with a leaderboard, pruning, and a budget gate (§8.3/§8.4/§9.1).
export * from './experiment';

// Action boundaries — thin MJ Actions over the engine service classes (train /
// score / experiment / promote), so agents / UI / workflows can invoke them (§12).
export * from './actions';

// The legacy-pipeline data migration — PipelineMigration: version-1 Prediction Units and Evaluation Protocols for
// pipelines that predate them (or an archive or hold with the reason), run by the Migrate Pipelines Action.
export * from './migration';

// Remote Operations — the six Manual-mode server bodies for the CodeGen-emitted
// `PredictiveStudio.*` operation bases. The typed peers of the Actions (same engine
// delegation path), invocable by stable key from client or server (§12).
export * from './operations';

// Monitoring — PredictiveStudioModelMonitoringJobDriver (the one monitoring job per Published model: outcome join,
// period scores with intervals, drift by procedure M, retrain triggers, challenger, rollback, mirror divergence,
// parity) and its steps and production seams. Importing the module registers the driver with the class factory.
export * from './monitoring';

// Agent builder — the Predictive Studio Agent's DETERMINISTIC builder: the pure
// ModelingPlanSpec→pipeline-config mapper + PredictiveStudioPipelineBuilder (create
// pipeline → train → publish gated on the trust verdict). Code, never LLM.
export * from './agent';
export * from './feature-values/effective-range-guard';

// Agent eval — deterministic suite rules, paired summary statistics, rubric calibration,
// scenario manifest metadata generation, and PredictiveStudioAgentEvalDriver (PR 5 §5.1.8).
export * from './agent-eval';

/**
 * Version marker for the Predictive Studio engine package. Kept in sync with the
 * package version so consumers can assert compatibility at runtime.
 */
export const PredictiveStudioEngineVersion = '5.43.0';

// region: Components added in later phases (scaffold placeholders)
// ---------------------------------------------------------------------------
// FeatureAssembly executor   — turns (record set, frozen FeatureSteps) → matrix,
//                              identical across train / scheduled / on-demand (§6).
//                              [Implemented — see ./feature-assembly]
// TrainingEngine             — orchestrates /train against the Python sidecar,
//                              persists immutable, versioned MJ: ML Models (§3/§4.3).
//                              [Implemented — see ./training]
// MLModelInferenceProcessor  — Record Set Processing work type for batch + single
//                              -record scoring with optional write-back (§10).
// ExperimentOrchestrator     — deterministic plan executor running iterations in
//                              waves through Record Set Processing (§8.3/§9.1).
// MLSidecar                  — self-managing client for the /train + /predict
//                              sidecar contract (§3.2), spawning the bundled Python
//                              microservice. [Implemented in package
//                              @memberjunction/predictive-studio-sidecar — import directly]
// ---------------------------------------------------------------------------
// endregion

/**
 * Internal scaffold guard proving the core dependency is wired and a
 * `ModelingPlanSpec` is consumable here. Replaced by real orchestration in a
 * later phase.
 *
 * @param plan a (possibly partial) modeling plan
 * @returns whether the plan has passed the user approval gate
 */
export function IsModelingPlanApproved(plan: ModelingPlanSpec): boolean {
  return plan.Approved === true;
}
