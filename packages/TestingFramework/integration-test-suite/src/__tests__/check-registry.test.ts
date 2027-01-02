import { describe, it, expect } from 'vitest';
import { InMemoryLocalStorageProvider, UserInfo } from '@memberjunction/core';
import { GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import { PostgreSQLDataProvider } from '@memberjunction/postgresql-dataprovider';
import { IntegrationCheckRegistry, IsCheckSkip, InstrumentedLocalStorageProvider } from '@memberjunction/testing-integration';
import type { NamedCheck, IntegrationCheckContext } from '@memberjunction/testing-integration';
// Side effect: evaluates EVERY checks module so the auto-derived guard at the bottom of this
// file sees the complete registry (the explicit imports below cover only the hand-pinned
// table's bundles — the barrel covers all of them).
import '../index';
import { SKIP_ALLOWLIST } from '../skip-allowlist';
import { ServerCacheChecks } from '../checks/server-cache.checks';
import { CacheImmutabilityChecks } from '../checks/cache-immutability.checks';
import { ClientCacheChecks } from '../checks/client-cache.checks';
import { RunQueryCacheChecks } from '../checks/runquery-cache.checks';
import { RlsIsolationChecks, RlsIsolationClientChecks } from '../checks/rls-isolation.checks';
import { KeyRowFilterChecks } from '../checks/keyrowfilter.checks'; // must be imported AFTER rls-isolation.checks: registry order = RLS* then KF*
import { RoleRowFilterChecks } from '../checks/rolerowfilter.checks'; // after keyrowfilter.checks: registry order = RLS*, KF*, then RF*
import { RecordProcessChecks } from '../checks/record-process.checks';
import { RecordProcessFacadeChecks } from '../checks/record-process-facade.checks';
import { ScheduledJobsChecks } from '../checks/scheduled-jobs.checks';
import { FieldRulesBulkUpdateChecks } from '../checks/field-rules-bulk-update.checks';
import { RemoteOperationsChecks } from '../checks/remote-operations.checks';
import { AiSkillsChecks } from '../checks/ai-skills.checks';
import { ApiKeysChecks } from '../checks/api-keys.checks';
import { DiagnosticsChecks } from '../checks/diagnostics.checks';
import { PredictiveStudioChecks } from '../checks/predictive-studio.checks';
import { PredictiveShadowDriftChecks } from '../checks/predictive-shadow-drift.checks';
import { PsPredictionServingChecks } from '../checks/ps-prediction-serving.checks';
import { RemoteOpWireProgressChecks } from '../checks/remote-op-wire-progress.checks';
import { PromptRunnerChecks } from '../checks/prompt-runner.checks';
import { AiVendorEffortChecks } from '../checks/ai-vendor-effort.checks';
import { NativeToolCallingLiveChecks } from '../checks/native-tool-calling-live.checks';
import { NativeToolLoopChecks } from '../checks/native-tool-loop.checks';
import { NativeToolLoopLiveChecks } from '../checks/native-tool-loop-live.checks';
import { ConcurrentChecks } from '../checks/concurrent.checks';
import { AgentRunnerChecks } from '../checks/agent-runner.checks';
import { RemoteOpAiAuthoringChecks } from '../checks/remote-op-ai-authoring.checks';
import { ConversationCompactionChecks } from '../checks/conversation-compaction.checks';
import { TrailingRuntimeStateChecks } from '../checks/trailing-runtime-state.checks';
import { AgentDecisionsSwitchChecks } from '../checks/agent-decisions-switch.checks';
import { AgentPromptCancellationChecks } from '../checks/agent-prompt-cancellation.checks';
import { ListsChecks } from '../checks/lists.checks';
import { ListsMembersClientChecks } from '../checks/lists-members-client.checks';
import { ListRefreshChecks } from '../checks/list-refresh.checks';
import { ListFromQueryChecks } from '../checks/list-from-query.checks';
import { OpenAppLocalSourceChecks } from '../checks/open-app-local-source.checks';
import { OpenAppTeardownChecks } from '../checks/open-app-teardown.checks';
import { UserRoutinesChecks } from '../checks/user-routines.checks';
import { ChiefOfStaffChecks } from '../checks/chief-of-staff.checks';
import { ChiefOfStaffWorldChecks } from '../checks/chief-of-staff-world.checks';
import { ChiefOfStaffLiveChecks } from '../checks/chief-of-staff-live.checks';
import { WorkQueueRuntimeChecks } from '../checks/work-queue-runtime.checks';
import { AgentLoopLiveChecks } from '../checks/agent-loop-live.checks';
import { ShippedAgentsLiveChecks } from '../checks/shipped-agents-live.checks';
import { AgentCarryForwardChecks } from '../checks/agent-carry-forward.checks';
import { PayloadGuardsChecks } from '../checks/agent-payload-guards.checks';
import { ArtifactToolsChecks } from '../checks/agent-artifact-tools.checks';
import { AgentSkillsLiveChecks } from '../checks/agent-skills-live.checks';
import { AgentPlanModeChecks } from '../checks/agent-plan-mode.checks';
import { AgentCompactionE2EChecks } from '../checks/agent-compaction-e2e.checks';
import { AgentMemoryGuardsChecks } from '../checks/agent-memory-guards.checks';
import { AgentNoteCacheTypeChecks } from '../checks/agent-note-cache-types.checks';
import { CacheArchitectureChecks } from '../checks/cache-architecture.checks';
import { AgentRagSearchChecks, AgentRagGateChecks } from '../checks/agent-rag-search.checks';
import { AgentRunAudienceChecks } from '../checks/agent-run-audience.checks';
import { AgentWireCallbackChecks } from '../checks/agent-wire-callback.checks';
import { ViewSecurityChecks } from '../checks/view-security.checks';
import { AiProvidersChecks } from '../checks/ai-providers.checks';
import { CloudflareClefChecks } from '../checks/cloudflare-clef.checks';
import { SystemOneKevChecks } from '../checks/systemone-kev.checks';
import { PerplexityDeciderChecks } from '../checks/perplexity-decider.checks';
import { SubQMercuryDecisionsChecks } from '../checks/subq-mercury-decisions.checks';
import { AppBehavioralChecks } from '../checks/app-behavioral.checks';
import { ContentVectorizationChecks } from '../checks/content-vectorization.checks';
import { MaterializedReadChecks } from '../checks/materialized-read.checks';
import { MaterializedEntityReadChecks } from '../checks/materialized-entity-read.checks';
import { FormContributionsChecks } from '../checks/form-contributions.checks';
import { ScopedAnonElevationChecks } from '../checks/scoped-anon-elevation.checks';
import { WidgetGuestIsolationChecks } from '../checks/widget-guest-isolation.checks';
import { GuidedToursChecks } from '../checks/guided-tours.checks';
import { AICanaryScoringChecks } from '../checks/ai-canary-scoring.checks';
import { EntityGraphChecks } from '../checks/entity-graph.checks';
import { EntityEmbeddedChecks } from '../checks/entity-embedded.checks';
import { EntityGraphClientChecks } from '../checks/entity-graph-client.checks';
import { JSONTypeLiveSyncChecks, JSONTypeLiveSyncClientChecks } from '../checks/jsontype-live-sync.checks';
import { SelfAvatarClientChecks } from '../checks/self-avatar-client.checks';
import { ViewPropertiesClientChecks } from '../checks/view-properties-client.checks';
import { CalendarEventLinksChecks } from '../checks/calendar-event-links.checks';
import { ConversationAuthorshipClientChecks } from '../checks/conversation-authorship-client.checks';
import { ConversationDeleteClientChecks } from '../checks/conversation-delete-client.checks';
import { RecordCloningChecks } from '../checks/record-cloning.checks';
import { BinaryFieldsChecks } from '../checks/binary-fields.checks';
import { TaskGraphOrchestrationChecks } from '../checks/task-graph-orchestration.checks';
import { EntityActionChecks } from '../checks/entity-actions.checks';
import { FlsEnforcementChecks } from '../checks/fls-enforcement.checks';
import { FlsLifecycleChecks } from '../checks/fls-lifecycle.checks';
import { FlsClientChecks } from '../checks/fls-client.checks';
import { FlsCloseoutChecks } from '../checks/fls-closeout.checks';
import { FlsCloseoutPendingChecks } from '../checks/fls-closeout-pending.checks';
import { FlsCloseoutClientChecks } from '../checks/fls-closeout-client.checks';
import { FlsCrossDbEnforcementChecks } from '../checks/fls-cross-db-enforcement.checks';
import { WorkSurfacesSecurityChecks } from '../checks/work-surfaces-security.checks';
import { NotetakerSecurityChecks } from '../checks/notetaker-security.checks';
import { InboundCommsLogSecurityChecks } from '../checks/inbound-comms-log-security.checks';
import { MetadataSyncPushChecks } from '../checks/metadata-sync-push.checks';
import { TaskGraphExecutionChecks } from '../checks/task-graph-execution.checks';
import { TaskGraphWaitingStepChecks } from '../checks/task-graph-waiting-steps.checks';
import { TaskGraphDurableRetryChecks } from '../checks/task-graph-durable-retry.checks';
import { PerformanceBenchmarkChecks } from '../checks/performance-benchmark.checks';
import { SearchOriginGateChecks } from '../checks/search-origin-gate.checks';
import { SearchProviderTrustChecks } from '../checks/search-provider-trust.checks';
import { SearchScopeBoundChecks } from '../checks/search-scope-bound.checks';
import { QueryExtractionChecks } from '../checks/query-extraction.checks';
import { QueryRefreshChecks } from '../checks/query-refresh.checks';
import { MetadataSyncQueriesChecks } from '../checks/metadata-sync-queries.checks';
import { QueryApiLifecycleChecks } from '../checks/query-api-lifecycle.checks';
import { QuerySecurityChecks } from '../checks/query-security.checks';
import { SqlPipeMatrixChecks, SqlPipeMatrixCrossChecks } from '../checks/sqlpipe-matrix.checks';
import { SqlPipeMatrixClientChecks } from '../checks/sqlpipe-matrix-client.checks';
import { CiphertextCacheChecks } from '../checks/ciphertext-cache.checks';
import { RecordChangeSnapshotChecks } from '../checks/record-change-snapshot.checks';
import { ArchivePagingChecks } from '../checks/archive-paging.checks';
import { ConcurrencyConflictClientChecks } from '../checks/concurrency-conflict-client.checks';
import { QueryMetadataClientChecks } from '../checks/query-metadata-client.checks';
import { MetadataPayloadClientChecks } from '../checks/metadata-payload-client.checks';
import { TransactionGroupConcurrencyClientChecks } from '../checks/transaction-group-concurrency-client.checks';
import { EntityStatusFanoutClientChecks } from '../checks/entity-status-fanout-client.checks';
import { EncryptedReadClientChecks } from '../checks/encrypted-read-client.checks';
import { SqlPipeExtractionFixtureChecks } from '../checks/sqlpipe-extraction-fixtures.checks';
import { AgentExecutionPrimitivesChecks } from '../checks/agent-execution-primitives.checks';
import { AgentExecutionPrimitivesLiveChecks } from '../checks/agent-execution-primitives-live.checks';
import { AgentConsultChecks } from '../checks/agent-consult.checks';
import { AgentRelationshipMappingChecks } from '../checks/agent-relationship-mapping.checks';
import { FlowAgentsAsDagsChecks } from '../checks/flow-agents-as-dags.checks';
import { AgentHandoffChecks } from '../checks/agent-handoff.checks';
import { VideoDataSnapshotChecks } from '../checks/video-data-snapshot.checks';
import { VideoGenerationCostChecks } from '../checks/video-generation-cost.checks';
import { VideoStudioHandoffChecks } from '../checks/video-studio-handoff.checks';
import { CommsCoreChecks } from '../checks/comms-core.checks';
import { CommsComplianceChecks } from '../checks/comms-compliance.checks';
import { CommsSendChecks } from '../checks/comms-send.checks';
import { CommsActivityChecks } from '../checks/comms-activity.checks';
import { CommsWireChecks } from '../checks/comms-wire.checks';
import { VideoStudioProductionChecks } from '../checks/video-studio-production.checks';
import { VideoStudioLiveSmokeChecks } from '../checks/video-studio-live-smoke.checks';
import { SemanticGraphChecks } from '../checks/semantic-graph.checks';
import { GraphRuntimeChecks } from '../checks/graph-runtime.checks';
import { TaskGraphSecurityChecks } from '../checks/task-graph-security.checks';
import { DocsSlidesSheetsLibraryChecks, DocsSlidesSheetsLibraryClientChecks } from '../checks/docs-slides-sheets-library.checks';
import { DocsSemanticGraphChecks } from '../checks/docs-semantic-graph.checks';
import { RunViewFeatureChecks } from '../checks/runview-features.checks';
import { WorkBusCoreChecks } from '../checks/work-bus-core.checks';
import { IntegrationSchemaPipelineChecks } from '../checks/integration-schema-pipeline.checks';
import { UserImpersonationChecks } from '../checks/user-impersonation.checks';
import { AgentExtensionsAndConfigCascadeChecks } from '../checks/agent-extensions-and-config-cascade.checks';
import { GeminiDecisionsChecks } from '../checks/gemini-decisions.checks';
import { CanonWave1bExtractionReplayChecks } from '../checks/canon-wave1b-extraction-replay.checks';
import { CanonWave1bPerSourceGraphsChecks } from '../checks/canon-wave1b-per-source-graphs.checks';
import { CanonWave1bMultimodalChecks } from '../checks/canon-wave1b-multimodal.checks';
import { CanonWave2U2Checks } from '../checks/canon-wave2-u2.checks';
import { CanonWave2AuthorityChecks } from '../checks/canon-wave2-authority.checks';
import { CanonWave2EffectiveDatesChecks } from '../checks/canon-wave2-effective-dates.checks';
import { CanonWave2PathRankingChecks } from '../checks/canon-wave2-path-ranking.checks';
import { CanonWave2GraphLinksChecks } from '../checks/canon-wave2-graph-links.checks';
import { CanonWave3AccessControlChecks } from '../checks/canon-wave3-access-control.checks';
import { CanonWave4ScopeGraphsChecks } from '../checks/canon-wave4-scope-graphs.checks';
import { CanonWave4ProposalLedgerChecks } from '../checks/canon-wave4-proposal-ledger.checks';
import { CanonWave4ContextResolverChecks } from '../checks/canon-wave4-context-resolver.checks';
import { CanonWave4InstancePrecedenceChecks } from '../checks/canon-wave4-instance-precedence.checks';
import { CanonWave5BatchReplaySweepChecks, CanonWave5PromotionChecks } from '../checks/canon-wave5-promotion.checks';
import { CanonWave6TrainingLearningChecks } from '../checks/canon-wave6-training-learning.checks';
import { CanonWave7HealthAndScaleChecks } from '../checks/canon-wave7-health-and-scale.checks';
import { CanonWave8ImportersTriggersSkipChecks } from '../checks/canon-wave8-importers-triggers-skip.checks';
import { ConversationReadHardeningChecks } from '../checks/conversation-read-hardening.checks';
import { NativeRLSProofSliceChecks } from '../checks/native-rls-proof-slice.checks';
import { Phase1bSensitiveRLSChecks } from '../checks/phase1b-sensitive-rls.checks';
import { RLSPerformanceChecks } from '../checks/rls-performance.checks';
import { RLSSecurityPenTestChecks } from '../checks/rls-security-pentest.checks';
import { RLSTransactionPerfGuardChecks } from '../checks/rls-transaction-perf-guards.checks';
import { MessagingAdaptersChecks } from '../checks/messaging-adapters.checks';
import { MessagingAppsChecks } from '../checks/messaging-apps.checks';
import { UserViewsPlatformChecks } from '../checks/user-views-platform.checks';
import { ListsAndViewsGraphQLChecks } from '../checks/lists-and-views-graphql.checks';
import { AIConfigVendorRankingChecks } from '../checks/ai-config-vendor-ranking.checks';
import { DocumentStructureChecks } from '../checks/document-structure.checks';
import { CredentialUsageStampChecks } from '../checks/credential-usage-stamps.checks';
import { EvalTrialsParetoCalibrationChecks } from '../checks/eval-trials-pareto-calibration.checks';
import { EvalArchitectChecks } from '../checks/eval-architect.checks';
import { HarborSubstrateDriverChecks } from '../checks/harbor-substrate-driver.checks';
import { WorkflowArtifactStudioChecks } from '../checks/workflow-artifact-studio.checks';
import { DiagramCollaborationChecks } from '../checks/diagram-collaboration';
import { MediaArtifactSuiteChecks } from '../checks/media-artifact-suite.checks';
import { EditableErdLiveDiagramsChecks } from '../checks/editable-erd-live-diagrams.checks';
import { GraphQLResolverPenItChecks } from '../checks/graphql-resolver-pen-it.checks';
import { GraphQLWireAuthWsPenItChecks } from '../checks/graphql-wire-auth-ws-pen-it.checks';
import { GraphQLFlsSqliXssPenItChecks } from '../checks/graphql-fls-sqli-xss-pen-it.checks';
import { MJCoreWorkflowsDogfoodChecks } from '../checks/mj-core-workflows-dogfood.checks';
import { InboxManagementSkillChecks } from '../checks/inbox-management-skill.checks';
import { InboxSemanticMentionChecks } from '../checks/inbox-semantic-mentions.checks.js';
import { InboxSemanticMentionLiveChecks } from '../checks/inbox-semantic-mentions-live.checks.js';
import { InboxSnoozeMirrorChecks } from '../checks/inbox-snooze-mirror.checks.js';
import { InboxMediaPreviewTilesChecks } from '../checks/inbox-media-preview-tiles.checks.js';
import { InboxNoCachePolicyChecks } from '../checks/inbox-nocache-policy.checks.js';
import { InboxCollabScopeGuardChecks } from '../checks/inbox-collab-scope-guard.checks.js';
import { UnifiedSchedulingBookingChecks } from '../checks/unified-scheduling-booking.checks.js';
import { CosInboxSkillLiveChecks } from '../checks/cos-inbox-skill-live.checks';

const makeCheck = (id: string): NamedCheck => ({ Id: id, Name: id, Fn: async () => { /* pass */ } });

/**
 * An unconnected provider, a user on it and an in-memory instrumented cache.
 */
function lifecycleContext(provider: IntegrationCheckContext['Provider'] = new GraphQLDataProvider(true)): IntegrationCheckContext {
    return {
        User: new UserInfo(provider, { ID: '00000000-0000-4000-8000-000000000161', Name: 'lifecycle test user' }),
        Provider: provider,
        Storage: new InstrumentedLocalStorageProvider(new InMemoryLocalStorageProvider()),
    };
}

describe('IntegrationCheckRegistry', () => {
    it('registers and retrieves a check by Id', () => {
        const reg = IntegrationCheckRegistry.Instance;
        reg.Register(makeCheck('regtest.A'));
        expect(reg.Get('regtest.A')?.Id).toBe('regtest.A');
    });

    it('GetBundle returns only checks whose Id starts with "<prefix>."', () => {
        const reg = IntegrationCheckRegistry.Instance;
        reg.Register(makeCheck('bundleX.one'));
        reg.Register(makeCheck('bundleX.two'));
        reg.Register(makeCheck('bundleY.one'));
        const ids = reg.GetBundle('bundleX').map(c => c.Id).sort();
        expect(ids).toEqual(['bundleX.one', 'bundleX.two']);
    });

    it('returns undefined for an unknown Id (tolerant by design)', () => {
        expect(IntegrationCheckRegistry.Instance.Get('definitely.unknown.xyz')).toBeUndefined();
    });

    it('Instance is a stable singleton', () => {
        expect(IntegrationCheckRegistry.Instance).toBe(IntegrationCheckRegistry.Instance);
    });

    it('registers and retrieves a bundle lifecycle by bundle name', async () => {
        const reg = IntegrationCheckRegistry.Instance;
        const calls: string[] = [];
        reg.RegisterLifecycle('lifecycletest', {
            Setup: async () => { calls.push('setup'); },
            Teardown: async () => { calls.push('teardown'); },
        });
        const lc = reg.GetLifecycle('lifecycletest');
        expect(lc).toBeDefined();
        const ctx = lifecycleContext(); // unused by this lifecycle
        await lc!.Setup(ctx);
        await lc!.Teardown(ctx);
        expect(calls).toEqual(['setup', 'teardown']);
    });

    it('GetLifecycle returns undefined for a bundle with no registered lifecycle', () => {
        expect(IntegrationCheckRegistry.Instance.GetLifecycle('no.such.bundle.lifecycle')).toBeUndefined();
    });
});

describe('migrated bundles (coverage-loss guard)', () => {
    const bundles: Array<[string, readonly NamedCheck[], number]> = [
        ['server-cache', ServerCacheChecks, 35],
        ['cache-immutability', CacheImmutabilityChecks, 15], // F1-F15 freeze-on-write runtime contract (IT81); F13/F14 cover review findings C1/C2, F15 covers M3 (dataset key collision)
        ['client-cache', ClientCacheChecks, 26],
        ['runquery-cache', RunQueryCacheChecks, 25], // Q11 (B46 category collision) + Q12 (B45 hit-vs-miss permission parity) added 2026-07-20; Q13–Q21 (query definition changes) added 2026-10-14; Q22 (#7528/#8342 cross-user RunQuery cache isolation & RLS posture sharing); Q23 (#7528 ambient-user permission parity); Q24–Q25 (#8342 no-grant vs exempt & Record Changes skip)
        // RLS1–RLS14 (rls-isolation.checks.ts) + KF1–KF6 (keyrowfilter.checks.ts, API-key row filters)
        // + RF1–RF3 (rolerowfilter.checks.ts, role filter edits) share one bundle
        ['rls-isolation', [...RlsIsolationChecks, ...KeyRowFilterChecks, ...RoleRowFilterChecks], 22],
        ['rls-isolation-client', RlsIsolationClientChecks, 1],
        ['record-process', RecordProcessChecks, 13],
        ['record-process-facade', RecordProcessFacadeChecks, 2],
        ['scheduled-jobs', ScheduledJobsChecks, 2],
        ['field-rules-bulk-update', FieldRulesBulkUpdateChecks, 3],
        ['remote-operations', RemoteOperationsChecks, 7],
        ['ai-skills', AiSkillsChecks, 22],
        ['api-keys', ApiKeysChecks, 3],
        ['diagnostics', DiagnosticsChecks, 4], // DIAG1-DIAG4 session capture, bundle assembly, encrypted intake (IT163)
        ['predictive-studio', PredictiveStudioChecks, 5],
        ['predictive-shadow-drift', PredictiveShadowDriftChecks, 2], // PSD1-PSD2 the live challenger's Model rows and its divergence on the monitoring period row (IT166, M6.8)
        ['ps-prediction-serving', PsPredictionServingChecks, 8], // Z1-Z8 predictions served as Feature Values with zero schema change, gated by the binding's view authorization (IT187)
        ['remote-op-wire-progress', RemoteOpWireProgressChecks, 1],
        ['prompt-runner', PromptRunnerChecks, 1],
        ['ai-vendor-effort', AiVendorEffortChecks, 2],
        ['native-tool-calling-live', NativeToolCallingLiveChecks, 4],
        ['native-tool-loop', NativeToolLoopChecks, 14],
        ['native-tool-loop-live', NativeToolLoopLiveChecks, 3],
        ['concurrent', ConcurrentChecks, 2],
        ['agent-runner', AgentRunnerChecks, 1],
        ['remote-op-ai-authoring', RemoteOpAiAuthoringChecks, 3],
        ['lists', ListsChecks, 4],
        ['lists-members-client', ListsMembersClientChecks, 1], // LC1 add, move, remove over the API (IT193)
        ['list-refresh', ListRefreshChecks, 7], // LR1-LR7 source fingerprint, routine, approval (IT175)
        ['list-from-query', ListFromQueryChecks, 5], // LQ1-LQ5 conversation SQL saved Pending, list linked, refresh, edit stops it (IT179)
        ['open-app-local-source', OpenAppLocalSourceChecks, 11], // OLS1-OLS11 install, upgrade and remove from a local folder (IT178)
        ['comms-core', CommsCoreChecks, 3], // CV2C1-CV2C3 Communications schema, seeds, endpoint resolution (IT187)
        ['comms-compliance', CommsComplianceChecks, 4], // CV2G1-CV2G4 Communications compliance gate & jurisdiction rollup (IT188)
        ['comms-send', CommsSendChecks, 7], // CV2S1-CV2S7 Communications send pipeline, chunking, templated delivery, suppressed recipient never reaches the provider, run-chunk completion, delivery guarantee on a stuck log, Admin Block uniqueness and append-only audit log on SQL Server (IT189)
        ['comms-activity', CommsActivityChecks, 4], // CV2A1-CV2A4 Communications activity worker, soft bounce policy, GDPR erasure, verified click (IT190)
        ['comms-wire', CommsWireChecks, 6], // CV2W1-CV2W6 one-click unsubscribe POST, signed webhook POST, direct RunEntityCommunication and compliance-pipeline Send to a suppressed recipient, over HTTP and GraphQL (IT191)
        ['open-app-teardown', OpenAppTeardownChecks, 2],
        ['user-routines', UserRoutinesChecks, 18],
        ['chief-of-staff', ChiefOfStaffChecks, 14], // COS1-COS14 ownership guards, run-now, policy cache, email approval-before-transport, extensible skills, rhythms, agent channels, two-user inter-agent round-trip, sub-agent policy ceiling (IT157)
        ['chief-of-staff-world', ChiefOfStaffWorldChecks, 3], // COSW1-COSW3 idempotent persistent Chief of Staff world seed: Jordan & Elena personas, active Coordinator policies, routines, suggestions, notes, Agent Channel (IT183)
        ['chief-of-staff-live', ChiefOfStaffLiveChecks, 4], // COSL1-COSL4 live-model heuristic verification of shipped Chief of Staff via AgentRunner: typed actions, DraftOnly refusal, Agent Channel reply, zero raw SQL/CRUD (IT184)
        ['work-queue-runtime', WorkQueueRuntimeChecks, 24], // WR1-WR24 host, RunOnce, partitions, publish lock order, cancel, operators, sweeper, REST (IT105)
        ['conversation-compaction', ConversationCompactionChecks, 23], // CC1-CC23
        ['trailing-runtime-state', TrailingRuntimeStateChecks, 6], // TRS1-TRS6
        ['agent-decisions-switch', AgentDecisionsSwitchChecks, 9], // DS1-DS9 the decisionsEnabled master switch, scripted chat and decision drivers (IT97)
        ['agent-prompt-cancellation', AgentPromptCancellationChecks, 2], // APC1-APC2 a run cancelled mid-call stops there and is recorded cancelled (IT122)
        ['agent-loop-live', AgentLoopLiveChecks, 7],
        ['shipped-agents-live', ShippedAgentsLiveChecks, 4],
        ['agent-carry-forward', AgentCarryForwardChecks, 6],
        ['agent-payload-guards', PayloadGuardsChecks, 9],
        ['agent-artifact-tools', ArtifactToolsChecks, 15],
        ['agent-skills-live', AgentSkillsLiveChecks, 5],
        ['agent-plan-mode', AgentPlanModeChecks, 6],
        ['agent-compaction-e2e', AgentCompactionE2EChecks, 3],
        ['agent-memory-guards', AgentMemoryGuardsChecks, 5],
        ['agent-note-cache-types', AgentNoteCacheTypeChecks, 5], // NC1-NC3 entity_object cache-event invariant, NC4-NC5 identical-payload skip (IT84)
        ['cache-architecture', CacheArchitectureChecks, 11], // CA1-CA11 engine/cache architecture pins (IT107)
        ['agent-rag-search', AgentRagSearchChecks, 7], // extended-agents suite (live-model, IT53-62)
        ['agent-rag-gate', AgentRagGateChecks, 2], // RG1-RG2 pre-execution RAG permission gate, run directly with no model (IT117)
        ['agent-run-audience', AgentRunAudienceChecks, 9], // AU1-AU6, AU8 a run's audience; AU7, AU9 its tenant binds the search actions (IT119)
        ['agent-wire-callback', AgentWireCallbackChecks, 2], // over-the-wire fire-and-forget callback (IT63)
        ['view-security', ViewSecurityChecks, 4], // two-identity V14/V15/V16 + RV17 (IT64)
        ['ai-providers', AiProvidersChecks, 3], // AI7/AI13/AI15 model-resolution seams (IT65)
        ['cloudflare-clef', CloudflareClefChecks, 6], // CF1-CF6 Clef/Clef-flash metadata, driver registration, runner calls through an HTTP stand-in: envelope failures and failover, a bare response, a JSON credential's account (IT108)
        ['systemone-kev', SystemOneKevChecks, 10], // KV1-KV10 Kev metadata, SystemOneDecision registration, runner calls against loopback System One servers: Default Decision selection, bound credentials, per-row routing, failover and error classification, Kev-4B on OpenRouter, a binding on the serving row of a two-row model (IT109)
        ['perplexity-decider', PerplexityDeciderChecks, 5], // PX1-PX5 Perplexity Decider metadata, PerplexityDecision registration, runner calls through an HTTP stand-in: the quickstart request and response, a bound credential's token, Default Decision selection and failover (IT110)
        ['subq-mercury-decisions', SubQMercuryDecisionsChecks, 8], // SM1-SM8 SubQ Snap and Mercury Decide metadata, SubQDecision and InceptionDecision registration, runner calls through guarded SubQ, Inception and OpenRouter stand-ins: request and answer mapping per route, bound credentials, 422 and 402 failing over, Default Decision's order with the new models last (IT121, provisional)
        ['app-behavioral', AppBehavioralChecks, 3], // S4/S6/S8 Application behaviors (IT66)
        ['content-vectorization', ContentVectorizationChecks, 10], // CV1-CV10 content vectorization pipeline (IT67)
        ['materialized-read', MaterializedReadChecks, 3], // MR1-MR2 served-from-snapshot proof + MR3 delete-path FK cleanup (IT79)
        ['materialized-entity-read', MaterializedEntityReadChecks, 2], // EMR1-EMR2 entity base-view RunView redirect (IT78)
        ['form-contributions', FormContributionsChecks, 17], // FC1-FC17 metadata form contributions: schema, actions, clamp, kill switch, scoping, section claims, component guard (IT104)
        ['scoped-anon-elevation', ScopedAnonElevationChecks, 7], // SA1-SA6 scoped-anonymous elevation permission contract + SA7 magic-link single-use consume (IT68)
        ['widget-guest-isolation', WidgetGuestIsolationChecks, 6], // WG1-WG6 widget guests read and update only their own session's rows (IT156)
        ['guided-tours', GuidedToursChecks, 6], // GT1-GT6 Guided Tours seeded metadata, SHA-256 versioning, immutability, UI-role RecordEvents, auto-snapshot, ClaimGuestRuns (IT244)
        ['ai-canary-scoring', AICanaryScoringChecks, 4], // CS1-CS4 Live AI Canary interceptor, ClaimToken scoring fencing, managed-goal protection, EvaluatedDenominator snapshots, write-free GetCanaryReport, authoritative Kill
        ['entity-graph', EntityGraphChecks, 11], // EG1-EG8 related-record collection graph saves (IT72)
        ['entity-embedded', EntityEmbeddedChecks, 6], // EE1-EE6 owner-held embedded records
        ['entity-graph-client', EntityGraphClientChecks, 9], // EGC1-EGC9 graph saves over the GraphQL wire (IT73)
        ['jsontype-live-sync', JSONTypeLiveSyncChecks, 9], // JL1-JL9 live JSONType accessor round trip, server tier (IT95)
        ['jsontype-live-sync-client', JSONTypeLiveSyncClientChecks, 9], // JL1-JL9 same, GraphQL wire (IT100)
        ['task-graph-orchestration', TaskGraphOrchestrationChecks, 18], // TG1-TG18 submission, validation and trigger bindings (IT71)
        // TX1-TX30, the dispatcher actually running graphs (IT74). TX8-TX11 landed with Round 1
        // (#3745), TX12-TX17 with Round 2, TX18-TX26 with Round 3, TX27 with the two-instance exercise,
        // and TX28-TX30 with the bounded human-request raise (#7921). TX14 arrived in a substituted
        // shape: the plan named an injected `Save()` failure, which is unreachable from the bundle,
        // so it triggers the same run-half `defer` verdict through an unreadable run instead. Every
        // move of this count has been deliberate, which is what the guard is for.
        ['task-graph-execution', TaskGraphExecutionChecks, 30],
        ['task-graph-waiting-steps', TaskGraphWaitingStepChecks, 8], // WS1-WS8 External / Enqueue / Wait / provider-Human steps on the live dispatcher (IT180)
        ['task-graph-durable-retry', TaskGraphDurableRetryChecks, 3], // DR1-DR3 durable step retry across dispatcher instances (IT181)
        ['entity-actions', EntityActionChecks, 8], // EA1-EA8 the entity-action substrate end to end (IT75)
        ['fls-enforcement', FlsEnforcementChecks, 27], // FLS1-FLS27 field-level security against a live DB (IT90); FLS22/FLS23 cover the Record Changes payload projection, FLS24 record names, FLS25-FLS27 related rows, constraint errors and re-enable, FLS21 measures metadata-refresh cost
        ['fls-lifecycle', FlsLifecycleChecks, 10], // LC1-LC10 FLS lifecycle + system-user guards, mutation tier (IT91)
        ['fls-enforcement-client', FlsClientChecks, 6], // FC1-FC6 FLS over the wire via per-user API keys (IT92)
        ['fls-closeout', FlsCloseoutChecks, 20], // CO1-CO20 FLS close-out, server tier: object width, the clause gate, datasets, Record Changes by ViewID and full-width snapshots of restricted saves, config guards (CO14-CO16 mutation-gated), agent data sources, search projection, anchored record comments (IT133)
        ['fls-closeout-client', FlsCloseoutClientChecks, 9], // CW1-CW9 FLS close-out over the wire: client-input rejection (GraphQL, transaction groups, REST), transport projection, wire filter gate (IT134)
        ['fls-closeout-pending', FlsCloseoutPendingChecks, 7], // PC1-PC3 cache segmentation + PQ1-PQ4 RunQuery FLS (IT135)
        ['fls-cross-db-enforcement', FlsCrossDbEnforcementChecks, 3], // FLSX1-FLSX3 cross-DB (PG + SQL Server) FLS enforcement proof (IT226)
        ['work-surfaces-security', WorkSurfacesSecurityChecks, 4], // WS1-WS4 cross-DB (SQL Server + PG) Work Surfaces & sensitive entity grant audit (IT229)
        ['notetaker-security', NotetakerSecurityChecks, 3], // NT1-NT3 cross-DB (SQL Server + PG) Notetaker CRUD guards & Remote Ops proof (IT230)
        ['inbound-comms-log-security', InboundCommsLogSecurityChecks, 2], // ICL1-ICL2 cross-DB (SQL Server + PG) Communication Logs write/delete RLS & Receiving isolation (IT231)
        ['self-avatar-client', SelfAvatarClientChecks, 6], // AV1-AV6 self-service avatar mutation over the wire via per-user API keys (IT106)
        ['view-properties-client', ViewPropertiesClientChecks, 5], // VP1-VP5 User View properties over the wire: values, locked refusal, token default, RLS on top, cache keying (IT136)
        ['calendar-event-links', CalendarEventLinksChecks, 2], // CL1 UI role over GraphQL reads but cannot create; CL2 links, sync with a moved time and an RSVP, resync on a refused token, cancel (IT127)
        ['conversation-authorship-client', ConversationAuthorshipClientChecks, 13], // CA1-CA12 who a conversation message is from, owner + Edit grantee over the wire via per-user API keys; CA7-CA10 are the bypasses: forged OldValues___, transaction variables, role casing, moving a message; CA11-CA12 only the server writes agent replies; CA13 the owner cannot hand the conversation to someone else (IT115)
        ['conversation-delete-client', ConversationDeleteClientChecks, 3], // CD1-CD3 who may delete a conversation for everyone, over the wire via per-user API keys: View and Edit grantees refused, the owner deletes (IT174)
        ['metadata-sync-push', MetadataSyncPushChecks, 13], // MSP1-MSP13 sync push atomicity, in-transaction metadata reload, one row-level security filter, declared folder overrides, and an unchanged second push, mutation tier (IT94)
        ['record-cloning', RecordCloningChecks, 13], // RC1-RC9 plan §13.2 + RC10-RC13 real-database dry runs, client transport (IT96)
        ['binary-fields', BinaryFieldsChecks, 6], // BF1-BF6 binary fields end to end + binary vector columns, client transport (IT101)
        ['performance-benchmark', PerformanceBenchmarkChecks, 23], // PB1-PB23 MJ primitives microbenchmarks + Sage/Query Builder/Research Agent deterministic and live runs + SaveReturnMode datestamps_only & Phase 2/Wave 4/Wave 5.2/Wave 5.4/Wave 6A/Wave 6B/Wave 6C regression guards + longitudinal baseline gate (IT128)
        ['search-origin-gate', SearchOriginGateChecks, 4], // SOG1-SOG4 the search origin-record gate against the live views (IT116)
        ['search-provider-trust', SearchProviderTrustChecks, 2], // SPT1 external-index hits verified, SPT2 unresolvable scope refused (IT118)
        ['search-scope-bound', SearchScopeBoundChecks, 3], // SSB1-SSB3 a scoped search is bounded by its scope's rows (IT123)
        ['agent-consult', AgentConsultChecks, 1], // AC1 deterministic sub-agent consult, escalation, request resume, open-consult reload, and resumeRunId chain (IT153)
        ['agent-relationship-mapping', AgentRelationshipMappingChecks, 2], // RM1-RM2 a Flow parent's relationship row: whole-payload input, replace and append merge-back, starting validation (IT234)
        ['flow-agents-as-dags', FlowAgentsAsDagsChecks, 6], // FD1-FD6 one prompt-data contract in both Flow executors, loop items by field, payload left out of prompt runs, a Loop agent in front of a Flow, Flows kept out of chat (IT271)
        ['agent-handoff', AgentHandoffChecks, 6], // AH1-AH6 top-level peer-to-peer handoff, FollowHandoffs, preset precedence, continuity, refusals, and non-handoff host guard (IT125)
        ['video-data-snapshot', VideoDataSnapshotChecks, 3], // VDS1-VDS3 CaptureDataSnapshot + LoadDataSnapshotValues RLS and permission enforcement per contextUser (IT154)
        ['video-generation-cost', VideoGenerationCostChecks, 2], // VGC1-VGC2 AIVideoRunner.RunGenerateVideo server-calculated Per Second cost and driver-reported cost preservation (IT155)
        ['video-studio-handoff', VideoStudioHandoffChecks, 3], // VSH1-VSH3 top-level transfer to shipped Video Studio agent, preset resolution (Standard/High), and conversation continuity (IT150)
        ['video-studio-production', VideoStudioProductionChecks, 5], // VSP1-VSP5 end-to-end Video Studio production pipeline with fakes (IT151)
        ['video-studio-live-smoke', VideoStudioLiveSmokeChecks, 1], // VSLS1 live Draft 15s Social Short smoke test (IT152)
        ['query-extraction', QueryExtractionChecks, 17], // QE1-QE17 exact fields, entities, parameters, doc comments and dependencies a query save extracts, both platforms (IT138)
        ['query-refresh', QueryRefreshChecks, 16], // QR1-QR16 refresh and re-bind against a fixture schema the checks alter, dry run, order, drift, nullability, field deletes, authorization (IT139)
        ['metadata-sync-queries', MetadataSyncQueriesChecks, 11], // MSQ1-MSQ11 declared query children through PushService, re-push, pull, shipped-tree no-ops and the fingerprint after related dialect rows (IT140)
        ['query-api-lifecycle', QueryApiLifecycleChecks, 12], // QAL1-QAL12 create / edit / refresh through GraphQL, every column of every child row (IT141)
        ['query-security', QuerySecurityChecks, 11], // QS1-QS11 write gate, forbidden functions, injection into shipped queries, EDS screen, FLS on queries, read syntax the strict screen must accept (IT142)
        ['sqlpipe-matrix', SqlPipeMatrixChecks, 2], // SPM1 all pairs over every scenario dimension, SPM5 extraction properties (IT143)
        ['sqlpipe-extraction-fixtures', SqlPipeExtractionFixtureChecks, 40], // EF01-EF40 hand-written expected metadata per fixture query, both platforms (IT144)
        ['sqlpipe-matrix-client', SqlPipeMatrixClientChecks, 2], // SPC1-SPC2 the scenario matrix over GraphQL (IT145)
        ['sqlpipe-matrix-cross', SqlPipeMatrixCrossChecks, 4], // SPM2-SPM4 full cross products, SPM5 extraction properties (IT146)
        ['agent-execution-primitives', AgentExecutionPrimitivesChecks, 6], // AEP1-AEP6 native tool-calling JSON bridge, multi-step loop steps[], durable TaskGraph settlement, Flow graduation round-trip (IT147)
        ['agent-execution-primitives-live', AgentExecutionPrimitivesLiveChecks, 4], // AEPL1-AEPL4 live native-tool-calling providers running Pipeline, multi-step ForEach, and durable Tasks (IT148)
        ['concurrency-conflict-client', ConcurrencyConflictClientChecks, 5], // CC1-CC5 optimistic concurrency across two GraphQL sessions (IT158)
        ['entity-status-fanout-client', EntityStatusFanoutClientChecks, 3], // SF1-SF3 entity save pushes reach every session of the user (IT159)
        ['encrypted-read-client', EncryptedReadClientChecks, 4], // ER1-ER4 encrypted field plaintext over GraphQL, miss and hit (IT160)
        ['ciphertext-cache', CiphertextCacheChecks, 7], // CT0-CT4 ciphertext at rest in the RunViewCache, plaintext to the caller; CT5-CT6 a peer's cache event leaves CredentialEngine plaintext (IT161)
        ['semantic-graph', SemanticGraphChecks, 7], // SG1-SG7 Semantic Graph substrate, Content Pipeline GraphStage overlay, and Executable Canon DAG similarity & telemetry (IT162)
        ['graph-runtime', GraphRuntimeChecks, 9], // GR1-GR9 MJ Canon traversal, per-caller query visibility, edge & concept approval gates on a real Save, Get Graph Context, JoinEntity and QueryEdgeProvider fixtures, FindPath + Find Graph Path, Propose Canon Domains dry run, and live concept gate lifecycle (IT167)
        ['task-graph-security', TaskGraphSecurityChecks, 10], // TGS1-TGS10 envelope on every row and immutable, one compensation per step, A2A store row boundary, dispatcher taint gate & compensation, the real action runner's taint gate, a person's review clears taint, a server-answered request clears nothing, an early settle clears nothing, only the service makes workflows, REST edits ordinary tasks (IT168)
        ['docs-slides-sheets-library', DocsSlidesSheetsLibraryChecks, 14], // DSL1-DSL14 Collaborative Docs, Slides, Sheets, Diagrams, Yjs working states, delegated OLE permissions, NW-2/NW-5 ACL & synthesis, engine security guards, Comment Mention notifications, collaborator resolve auth, Office/ODF round-trip, and Diagram pillar checks (IT170)
        ['docs-slides-sheets-library-client', DocsSlidesSheetsLibraryClientChecks, 17], // DSLC1-DSLC17 Client-transport GraphQL, Remote Ops, Pre-auth Guest Share, Collaboration Resolver, WS meta/lock rejection, API-key scope, ClientClauseScreen, Collection ACL, Realtime IDOR, B4 default-off guest share refusal, R1/R2 count_only + stored queries, InvokeAgentInCommentThread + A19 gate, guest media grants, and Diagram leaf room WS/guest gate (IT171)
        ['docs-semantic-graph', DocsSemanticGraphChecks, 6], // DSG1-DSG6 MJ Docs in the semantic graph: seeded source and graph, artifact indexing, durable record links, artifact-ACL agreement, shared concepts and redaction, evidence retraction (IT185)
        ['runview-features', RunViewFeatureChecks, 12], // RVF1-RVF12 RunView cross-feature edges and RunViewParams.Parameters wire binding (IT32)
        ['work-bus-core', WorkBusCoreChecks, 10], // WBC1-WBC10 Conversation Types, Comments IS-A Conversation, Comment Types, Field Suggestions IS-A Comment, SubtypeSelector AutoEnsureOnSave/Refuse, PostSaveHook superseding, and Workstream wakes (IT164)
        ['record-change-snapshot', RecordChangeSnapshotChecks, 4], // RCS1-RCS4 Record Change snapshots record the stored row: server-set values, another writer's change, apostrophes, ciphertext (IT169)
        ['archive-paging', ArchivePagingChecks, 3], // ARP1-ARP3 one archive run strips (ARP1) or deletes (ARP3) every row past the cutoff page by page; a second run loads nothing (IT182)
        ['query-metadata-client', QueryMetadataClientChecks, 3], // QM1-QM3 a client leaves the saved-query metadata items unread, the server reports none of their rows, a saved query leaves the client current (IT177)
        ['metadata-payload-client', MetadataPayloadClientChecks, 3], // MP1-MP3 entity, field and application rows reach a client without nested child collections (IT176)
        ['transaction-group-concurrency-client', TransactionGroupConcurrencyClientChecks, 4], // TGC1-TGC4 optimistic concurrency for transaction groups across two GraphQL sessions: a stale overlapping update refuses the group, non-overlapping and converging updates commit, SkipOldValuesCheck is honored (IT173)
        ['integration-schema-pipeline', IntegrationSchemaPipelineChecks, 5], // ISP1-ISP5 live SQL native typing, key capping, Soft PK/FK/Organic Key auto-indexing, and ADD COLUMN descriptions (IT165)
        ['gemini-decisions', GeminiDecisionsChecks, 9], // GD1-GD9 Gemini Decision 1 catalog, ClassFactory, guarded Google & OpenRouter runner calls, bound credentials, block_reason & 400/403 failover, Default Decision ordering, and the Default/Calibrated Decision bindings (IT172)
        ['user-impersonation', UserImpersonationChecks, 5], // UI1-UI5 end-to-end grant/enable/mint/read/refused-write/end, all 8 refusals, HTTP/WS expiry, Started/Ended/Denied audit + failed-audit rollback, normal session/API-key regression (IT194)
        ['agent-extensions-and-config-cascade', AgentExtensionsAndConfigCascadeChecks, 5], // AEC1-AEC5 MJ: AI Agent Step Types + StepTypeID FK + custom BaseAgentStepHandler, 3-table IAgentConfiguration cascade & narrow-only clamping, bidirectional Save() sync, admin-only helperPlugins / code-only seam rejection, #6852 UI-role RLS & sandbox (IT195)
        ['canon-wave1b-extraction-replay', CanonWave1bExtractionReplayChecks, 6], // W1B_R1-W1B_R5 + W1B_D69_AUDIT_DB tier metadata resolution, config indirection, STRONG/DRAFT replay parity, >=5 DRAFT variance & D49 judge validation, labeled SG5 replay, and real-DB D69 human spot-audit lifecycle (IT203)
        ['canon-wave1b-per-source-graphs', CanonWave1bPerSourceGraphsChecks, 3], // W1B_G1-W1B_G3 single-extraction multi-graph fan-out, per-graph authority tiers, cross-graph reader isolation, hostile-doc prompt isolation, and off-switch silence (IT204)
        ['canon-wave1b-multimodal', CanonWave1bMultimodalChecks, 5], // W1B_M1-W1B_M5 persisted MJ: Files diagram PNG + video/mp4 -> SegmentStage (MediaPassthrough) -> EmbedStage -> GraphStage, skip-unchanged media hash, prompt-injection defense, and zero-orphan teardown (IT205)
        ['canon-wave2-u2', CanonWave2U2Checks, 2], // W2U1-W2U2 U2 derived edge providers and D22 derived Tagged edges (IT206)
        ['canon-wave2-authority', CanonWave2AuthorityChecks, 3], // W2A1-W2A3 per-concept AuthoritativeFor and AuthorityTierID overrides (IT207)
        ['canon-wave2-effective-dates', CanonWave2EffectiveDatesChecks, 3], // W2E1-W2E3 concept EffectiveFrom/EffectiveTo filtering across GetGraphContext, search, and authority ranking (IT208)
        ['canon-wave2-path-ranking', CanonWave2PathRankingChecks, 5], // W2P1-W2P5 EntityIndex metadata, MJ Schema graph, weighted path ranking, D45 active-only entity guard, and Finding 260 indexed-column drop cascade (IT209)
        ['canon-wave2-graph-links', CanonWave2GraphLinksChecks, 4], // W2L1-W2L4 D70 MJ: Graph Links polymorphic FK, bidirectional lookup, cascade, RLS read isolation, write gate, and zero-side-effect parity (IT210)
        ['canon-wave3-access-control', CanonWave3AccessControlChecks, 6], // W3A1-W3A6 Wave 3 unified visibility, per-graph permissions, concept read security, D31/D43, Record Changes, visibility audit logs, RLS-vs-preload parity matrix, and Slice 10 canon.* Application Settings RLS (IT211)
        ['canon-wave4-scope-graphs', CanonWave4ScopeGraphsChecks, 1], // W4S1 Wave 4 Slice 4.1 MJ: Search Scope Graphs governed Graph lane, empty-scope isolation, legacy fallback & ExplainScope (IT212)
        ['canon-wave4-proposal-ledger', CanonWave4ProposalLedgerChecks, 3], // W4L1-W4L3 Wave 4 Slice 4.2 proposal ledger, Frozen Test #8, non-waking settlement & D43 source retraction (IT213)
        ['canon-wave4-context-resolver', CanonWave4ContextResolverChecks, 4], // W4C1-W4C4 Wave 4 Slice 4.3 CanonContextResolver, Frozen Test #7, D11/D13/D37/D44/D47/D63/D64 & real BaseAgent route (IT214)
        ['canon-wave4-instance-precedence', CanonWave4InstancePrecedenceChecks, 3], // W4I1-W4I3 Wave 4 Slice 4.5 D62 agent instance instructions, persona precedence & owner-first conflict routing (IT215)
        ['conversation-read-hardening', ConversationReadHardeningChecks, 13], // CRH1-CRH13 conversation read authorization, child entities, feedback queries, single-record reads, counts, role grants & support audit, mentions, anchored writes, PG caller SQL, positive controls, pagination & batched audit, anchored overflow & request-scoped cache (IT216)
        ['native-rls-proof-slice', NativeRLSProofSliceChecks, 11], // NRP1-NRP11 Wave 2a+2b native RLS proof slice & live dual-DB driver enforcement parity (IT217)
        ['phase1b-sensitive-rls', Phase1bSensitiveRLSChecks, 7], // PS1-PS7 Wave 3 Phase 1b sensitive RLS enforcement, §9 frozen tests, dual-DB parity & Transcript/Notetaker security (IT218)
        ['rls-performance', RLSPerformanceChecks, 6], // RP1-RP6 Permanent RLS performance regression gate (I/O, plan, latency, predicate size, UEP parity) on SQL Server & PostgreSQL (IT219)
        ['rls-security-pentest', RLSSecurityPenTestChecks, 6], // PT1-PT6 Adversarial live dual-DB RLS & entity security pen-test suite (IT220)
        ['canon-wave5-promotion', CanonWave5PromotionChecks, 2], // W5P1-W5P2 Wave 5 Slices 5.1-5.3 & Frozen Tests #9-#12 (IT221)
        ['canon-wave5-batch-replay-sweep', CanonWave5BatchReplaySweepChecks, 1], // W5P3 Wave 5 Slices 5.4-5.6: batch settlement, replay verification, contradiction sweep (IT224)
        ['canon-wave6-training-learning', CanonWave6TrainingLearningChecks, 3], // W6_1-W6_3 Wave 6 Slices 6.2-6.4: D23 concept profiles, MJ 6213 & D46 learning/hooks, usage Measures proposer
        ['canon-wave7-health-and-scale', CanonWave7HealthAndScaleChecks, 3], // W7_1-W7_3 Wave 7 Slices 7.1-7.4: U6 scorecard, A55/A62/A68/D67, D36/D47, D38 lazy load, D75 demo metadata
        ['canon-wave8-importers-triggers-skip', CanonWave8ImportersTriggersSkipChecks, 3], // W8_1-W8_3 Wave 8 Slices 8.1-8.4: SKOS, Portable Bundles, Ossie 0.1.1, Metric Triggers, Skip Bridge (IT228)
        ['rls-transaction-perf-guards', RLSTransactionPerfGuardChecks, 6], // TPG1-TPG6 Live dual-DB RLS transaction-speed, I/O, plan-cache reuse & cold-compile regression guards (IT233)
        ['messaging-adapters', MessagingAdaptersChecks, 6], // MA1-MA6 UserCache singleton integrity, fail-closed sender resolution, IsDirectlyDiscoverable, AllowedAgentIDs, and live RBAC on @mention & thread affinity (IT236)
        ['messaging-apps', MessagingAppsChecks, 7], // MA1-MA6 MessagingApps Save field checks, Save -> BuildManifest -> Delete with cascade/credential cleanup, UI-role refusal, duplicate ExternalAppID refusal, Integration-role round trip, System-only DM user conversation persistence + cascade; MA-Slack Save -> BuildManifest -> Delete (IT240)
        ['user-views-platform', UserViewsPlatformChecks, 6], // UVP1-UVP6 PR #7533 ViewTypes & ViewTypeRegistryCore, consolidated apps & UserInfoEngine prefs, FLS pill suppression & SQL gate, Create/List/Update User View CoreActions, ViewerQueryPlanner + GridEditSessionCore, and viewing ComponentSpecs (IT237)
        ['lists-and-views-graphql', ListsAndViewsGraphQLChecks, 6], // LVG1-LVG6 Full-stack GraphQL Lists & User Views: multi-entity view CRUD + RunView + UserViewEngine, Lists/Categories CRUD, List Details management, ComposeLists set ops, MaterializeFromView/ApproveSource rehydration, and cross-user sharing + RLS (IT238)
        ['ai-config-vendor-ranking', AIConfigVendorRankingChecks, 5], // VRF1-VRF5 AI Configuration VendorPreferenceOrder ranking, ParentID inheritance, OverridePinnedVendors, CLI not_installed + 429 quota failover to Cloud API, and effort-agnostic Priority-0 shipped CLI link audit (IT239)
        ['document-structure', DocumentStructureChecks, 10], // DS1-DS10 PDF + Word (.docx) extraction ON/OFF, Get Document Outline, Read Document Section, SearchAction + ScopedSearchAction Q3 hints + Audience suppression, per-source & multi-tenant Document Structure graphs, Section Summary coalescing/custom driver/TransientStageError, PDF prefix & MIME/XML gating, CWRS world questions/benchmark, and live-model smoke check (IT241)
        ['credential-usage-stamps', CredentialUsageStampChecks, 5], // CUS1-CUS5 a UI-only caller advances LastUsedAt/LastValidatedAt with no logged refusal, a stamp never reverts a rotated key, the caller still cannot edit credentials, the audit row names the caller (IT243)
        ['eval-trials-pareto-calibration', EvalTrialsParetoCalibrationChecks, 6], // TPC1-TPC6 bounded TrialScheduler, budget/abort guard, ParallelParent cost projection, 2D/3D Pareto frontier, DecisionJudge calibration, and TestRun ConfigurationObject round-trip (IT247)
        ['eval-architect', EvalArchitectChecks, 6], // EA1-EA6 .mjdiag adapter & PII scrubbing, held-out split enforcement, atomic BoundApprovalRequest claim, EvalArchitectOrchestrator, synthesizer quarantine, and entity metadata round-trip (IT248)
        ['harbor-substrate-driver', HarborSubstrateDriverChecks, 6], // HSD1-HSD6 HarborTaskDriver strictly over SubstrateSandboxProvider, fail-closed isolation invariants, separate clean verifier sandbox, zero local fallback, secret stripping, guaranteed Finalize cleanup, and actor-collision rejection (IT249)
        ['workflow-artifact-studio', WorkflowArtifactStudioChecks, 5], // WAS1-WAS5 draft tools, preview isolation, publication guards, unbound flowchart import, and decorative palette / restricted reader checks (IT250)
        ['diagram-collaboration', DiagramCollaborationChecks, 5], // DC1-DC5 MJ Diagrams pillar, multi-format codecs, frozen FLS masking, 6-peer/2-pod relay, and Workflow decorative palette (IT267)
        ['media-artifact-suite', MediaArtifactSuiteChecks, 6],
        ['editable-erd-live-diagrams', EditableErdLiveDiagramsChecks, 2], // ELD1-ELD2 Editable ERD & Live Data-Bound Diagrams (IT261)
        ['graphql-resolver-pen-it', GraphQLResolverPenItChecks, 4], // GR1-GR4 GraphQL Resolver Auth & IDOR Matrix (IT-MJ-0351)
        ['graphql-wire-auth-ws-pen-it', GraphQLWireAuthWsPenItChecks, 4], // WA1-WA4 Live-Wire HTTP/WS JWT & Subscription Isolation Pen-IT (IT-MJ-0352)
        ['graphql-fls-sqli-xss-pen-it', GraphQLFlsSqliXssPenItChecks, 5], // FS1-FS5 FLS Exfiltration, SQLi Escape & Stored-XSS Pen-IT (IT-MJ-0353)
        ['mj-core-workflows-dogfood', MJCoreWorkflowsDogfoodChecks, 6], // WF1-WF6 MJ Core Workflows Dogfood (C1 Inbox Triage + C2 Agent Learning Canon Cycle, Memory Manager coordination, Smart-ON $0 no-op guards, security, LogValue:false redaction & live Inbox Flow contract) (IT251)
        ['inbox-management-skill', InboxManagementSkillChecks, 8], // IMS1-IMS8 Governed Unified Inbox Management Skill & all 12 actions end-to-end, cross-user RLS isolation, and fail-closed OAuth AGENT_NOT_BOUND gate (IT252)
        ['inbox-semantic-mentions', InboxSemanticMentionChecks, 2],
        ['inbox-semantic-mentions-live', InboxSemanticMentionLiveChecks, 1],
        ['inbox-snooze-mirror', InboxSnoozeMirrorChecks, 2],
        ['inbox-media-preview-tiles', InboxMediaPreviewTilesChecks, 2],
        ['inbox-nocache-policy', InboxNoCachePolicyChecks, 3],
        ['inbox-collab-scope-guard', InboxCollabScopeGuardChecks, 2],
        ['unified-scheduling-booking', UnifiedSchedulingBookingChecks, 5],
        ['cos-inbox-skill-live', CosInboxSkillLiveChecks, 3], // COSIB1-COSIB3 Live-model derived Chief of Staff using Inbox Management skill across Email + Teams with zero direct OAuth bound (IT253)
    ];

    for (const [prefix, checks, expectedCount] of bundles) {
        describe(prefix, () => {
            it(`has exactly ${expectedCount} checks`, () => {
                expect(checks).toHaveLength(expectedCount);
            });

            it('has unique, prefix-namespaced Ids and non-empty Names', () => {
                const ids = checks.map(c => c.Id);
                expect(new Set(ids).size).toBe(ids.length); // no dupes → no silently dropped check
                for (const c of checks) {
                    expect(c.Id.startsWith(prefix + '.')).toBe(true);
                    expect(c.Name.trim().length).toBeGreaterThan(0);
                }
            });

            it('registered itself on the singleton in array order (ordering is load-bearing)', () => {
                const registered = IntegrationCheckRegistry.Instance.GetBundle(prefix).map(c => c.Id);
                expect(registered).toEqual(checks.map(c => c.Id));
            });
        });
    }

    it('runs the message permission binding guard on the deterministic CI lane', () => {
        const guard = IntegrationCheckRegistry.Instance.GetBundle('conversation-read-hardening')
            .find(c => c.Id === 'conversation-read-hardening.CRH13');
        expect(guard).toBeDefined();
        expect(guard?.RequiresMutation).toBe(false);
        expect(guard?.RequiresLiveModel).toBeFalsy();
    });

    it('server-cache marks exactly S17/S23/S24/S29/S30/S31b/S34 as RequiresMutation', () => {
        const mutating = ServerCacheChecks.filter(c => c.RequiresMutation).map(c => c.Id);
        expect(mutating.sort()).toEqual(['server-cache.S17', 'server-cache.S23', 'server-cache.S24', 'server-cache.S29', 'server-cache.S30', 'server-cache.S31b', 'server-cache.S34']);
    });

    it('client-cache marks exactly C10 and C14 as RequiresMutation', () => {
        const mutating = ClientCacheChecks.filter(c => c.RequiresMutation).map(c => c.Id);
        expect(mutating).toEqual(['client-cache.C10', 'client-cache.C14']);
    });

    it('runquery-cache marks nothing RequiresMutation (the whole bundle mutates by design)', () => {
        expect(RunQueryCacheChecks.some(c => c.RequiresMutation)).toBe(false);
    });
});

describe('ALL-bundle coverage-loss guard (auto-derived from the registry)', () => {
    // Every bundle the IT metadata selects, pinned to its exact registered check count. The
    // hand-annotated table above documents the majors; THIS map is the complete drift guard —
    // before it existed, only 38 of the 70 bundles had a dropped-check guard, so a silently
    // lost check in the 2026-07 expansion (permission-engine, scope-enforcement, …) could
    // not fail the build. When you add/remove a check DELIBERATELY, update the count here;
    // the failure message prints a paste-ready copy of the actual registry state.
    const EXPECTED_BUNDLE_COUNTS: Record<string, number> = {
        'actions-pipeline': 6,
        'agent-artifact-tools': 15,
        'agent-carry-forward': 6,
        'agent-compaction-e2e': 3,
        'agent-consult': 1,
        'agent-decisions-switch': 9,
        'agent-execution-primitives': 6,
        'agent-execution-primitives-live': 4,
        'agent-extensions-and-config-cascade': 5,
        'agent-external-harness': 7,
        'agent-handoff': 6,
        'agent-instances-and-inheritance': 7,
        'agent-loop-live': 7,
        'agent-loop-standin': 14,
        'agent-memory-guards': 5,
        'agent-note-cache-types': 5,
        'agent-payload-guards': 9,
        'agent-plan-mode': 6,
        'agent-prompt-cancellation': 2,
        'agent-rag-gate': 2,
        'agent-rag-search': 7,
        'agent-relationship-mapping': 2,
        'agent-run-audience': 9,
        'agent-runner': 1,
        'agent-skills-live': 5,
        'agent-wire-callback': 2,
        'aggregates-cache': 3,
        'ai-config-vendor-ranking': 5,
        'ai-cost': 10,
        'ai-embeddings': 5,
        'ai-permissions': 6,
        'ai-providers': 3,
        'ai-skills': 22,
        'ai-vendor-effort': 2,
        'alternate-base-views': 6,
        'api-keys': 3,
        'app-behavioral': 3,
        'app-wiring': 11,
        'archive-paging': 3,
        'auth-validation': 7,
        'binary-fields': 6,
        'cache-architecture': 11,
        'cache-gauntlet': 8,
        'cache-immutability': 15,
        'calendar-event-links': 2,
        'canon-answer-eval-live': 1,
        'canon-wave5-batch-replay-sweep': 1,
        'canon-wave5-contradiction-live': 1,
        'canon-wave6-learning-live': 1,
        'canon-wave5-promotion': 2,
        'canon-wave0': 8,
        'canon-wave1-u1': 5,
        'canon-wave1-push': 4,
        'canon-wave1-lookups': 3,
        'canon-wave1-memory': 3,
        'canon-wave1b-extraction': 26,
        'canon-wave1b-extraction-live': 3,
        'canon-wave1b-extraction-replay': 6,
        'canon-wave1b-multimodal': 5,
        'canon-wave1b-per-source-graphs': 3,
        'canon-wave2-authority': 3,
        'canon-wave2-effective-dates': 3,
        'canon-wave2-graph-links': 4,
        'canon-wave2-path-ranking': 5,
        'canon-wave2-u2': 2,
        'canon-wave3-access-control': 6,
        'canon-wave4-context-resolver': 4,
        'canon-wave4-instance-precedence': 3,
        'canon-wave4-proposal-ledger': 3,
        'canon-wave4-scope-graphs': 1,
        'canon-wave5-replay-live': 1,
        'canon-wave6-training-learning': 3,
        'canon-wave7-health-and-scale': 3,
        'canon-wave8-importers-triggers-skip': 3,
        'chief-of-staff': 14,
        'chief-of-staff-live': 4,
        'chief-of-staff-world': 3,
        'ciphertext-cache': 7,
        'class-resolution': 5,
        'client-cache': 26,
        'cloudflare-clef': 6,
        'codegen-determinism': 6,
        'communication': 5,
        'comms-activity': 4,
        'comms-compliance': 4,
        'comms-core': 3,
        'comms-send': 7,
        'comms-wire': 6,
        'concurrency-conflict-client': 5,
        'concurrent': 2,
        'content-pipeline': 25,
        'content-vectorization': 10,
        'conversation-authorship-client': 13,
        'conversation-delete-client': 3,
        'conversation-compaction': 23,
        'conversation-read-hardening': 13,
        'cos-inbox-skill-live': 3,
        'dataset-cache': 4,
        'declared-columns': 5,
        'diagnostics': 4,
        'diagram-collaboration': 5,
        'docs-slides-sheets-library': 14,
        'docs-slides-sheets-library-client': 17,
        'docs-semantic-graph': 6,
        'encrypted-read-client': 4,
        'entity-actions': 8,
        'entity-embedded': 6,
        'entity-graph': 11,
        'entity-graph-client': 9,
        'entity-server-invariants': 9,
        'entity-status-fanout-client': 3,
        'entity-writes': 13,
        'eval-architect': 6,
        'eval-trials-pareto-calibration': 6,
        'eval-promotion-fork': 5,
        'feature-pipeline-core': 9,
        'feature-value-only': 5,
        'field-rules-bulk-update': 3,
        'flow-agents-as-dags': 6,
        'fls-closeout-client': 9,
        'fls-closeout-pending': 7,
        'fls-cross-db-enforcement': 3,
        'work-surfaces-security': 4,
        'inbound-comms-log-security': 2,
        'fls-closeout': 20,
        'fls-enforcement': 27,
        'fls-enforcement-client': 6,
        'fls-lifecycle': 10,
        'form-contributions': 17,
        'fp-gate-c2-1': 6,
        'fp-gate-c2-2': 3,
        'fp-gate-c2-3': 3,
        'fp-gate-c2-5': 3,
        'fp-live-jobtitle': 1,
        'gemini-decisions': 9,
        'graph-runtime': 9,
        'graphql-fls-sqli-xss-pen-it': 5,
        'graphql-resolver-pen-it': 4,
        'graphql-wire-auth-ws-pen-it': 4,
        'guided-tours': 6,
        'ai-canary-scoring': 4,
        'harbor-substrate-driver': 6,
        'inbox-semantic-mentions': 2,
        'inbox-semantic-mentions-live': 1,
        'inbox-management-skill': 8,
        'inbox-snooze-mirror': 2,
        'inbox-user-calendars': 2,
        'inbox-media-preview-tiles': 2,
        'inbox-nocache-policy': 3,
        'inbox-collab-scope-guard': 2,
        'unified-scheduling-booking': 5,
        'integration-schema-pipeline': 5,
        'isa-soft-delete': 4,
        'jsontype-live-sync': 9,
        'jsontype-live-sync-client': 9,
        'layered-base-views': 8,
        'list-from-query': 5,
        'list-refresh': 7,
        'lists': 4,
        'lists-and-views-graphql': 6,
        'lists-members-client': 1,
        'livekit-room': 1,
        'materialized-entity-read': 2,
        'materialized-read': 3,
        'messaging-adapters': 6,
        'document-structure': 10,
        'credential-usage-stamps': 5,
        'messaging-apps': 7,
        'metadata-consistency': 8,
        'metadata-payload-client': 3,
        'metadata-sync': 9,
        'metadata-sync-push': 13,
        'metadata-sync-queries': 11,
        'mj-core-workflows-dogfood': 6,
        'native-rls-proof-slice': 11,
        'native-tool-calling-live': 4,
        'native-tool-loop': 14,
        'native-tool-loop-live': 3,
        'nested-transactions': 11,
        'notetaker-live-call-agent': 4,
        'notetaker-security': 3,
        'open-app-local-source': 11,
        'open-app-teardown': 2,
        'performance-benchmark': 23,
        'permission-engine': 15,
        'perplexity-decider': 5,
        'phase1b-sensitive-rls': 7,
        'predictive-shadow-drift': 2,
        'predictive-studio': 5,
        'prompt-eval-harness': 7,
        'prompt-runner': 1,
        'ps-gate-c1-c1-1': 1,
        'ps-gate-c1-c1-2': 1,
        'ps-gate-c1-c1-3': 1,
        'ps-gate-c1-c2-4': 2,
        'ps-gate-c1-c3-1': 1,
        'ps-gate-c1-c3-4': 1,
        'ps-gate-c1-s1-1': 1,
        'ps-gate-c1-s1-3': 1,
        'ps-gate-c1-s2-2': 1,
        'ps-gate-c1-s2-3': 1,
        'ps-gate-c1-s2-6': 1,
        'ps-gate-c1-s3-1': 1,
        'ps-gate-c1-s3-3': 1,
        'ps-gate-c1-s4-2': 1,
        'ps-gate-c1-s4-2-2': 1,
        'ps-gate-c1-s6-1': 1,
        'ps-gate-c1-s6-4': 1,
        'ps-gate-c1-s7-4': 1,
        'ps-gate-c1-s7-4-2': 1,
        'ps-gate-c1-s9-1': 1,
        'ps-gate-c1-s9-2': 1,
        'ps-gate-c2-s1-2': 1,
        'ps-gate-c2-s2-5': 1,
        'ps-gate-c2-s4-1': 1,
        'ps-gate-c2-s4-5': 1,
        'ps-gate-c2-s6-2': 1,
        'ps-gate-c2-s6-2-2': 1,
        'ps-gate-c3-s4-1': 1,
        'ps-gate-c3-s9-5': 1,
        'ps-gate-c4-c1-4': 1,
        'ps-gate-c4-s2-4': 1,
        'ps-gate-d1c-s6-4': 1,
        'ps-gate-d1c-s8-1': 1,
        'ps-gate-d1c-s8-2': 1,
        'ps-gate-d1c-s8-4': 1,
        'ps-gate-d1c-s8-5': 1,
        'ps-gate-d1r-s8-2': 1,
        'ps-gate-d1r-s8-5': 1,
        'ps-gate-d2-s8-3': 1,
        'ps-gate-n1c-c1-4': 1,
        'ps-gate-n1c-s6-5': 1,
        'ps-gate-n1r-s6-5': 1,
        'ps-gate-r1-s6-6': 1,
        'ps-gate-r1-s7-1': 1,
        'ps-gate-r1-s7-3': 1,
        'ps-gate-r1-s7-4': 1,
        'ps-gate-r1-s7-6': 1,
        'ps-gate-r2-real-s4-4': 1,
        'ps-gate-r2p-s4-3': 1,
        'ps-gate-r3-s1-4': 1,
        'ps-gate-r3-s4-3': 1,
        'ps-gate-t1p-s-t-2': 1,
        'ps-gate-t1p-s-t-3': 1,
        'ps-gate-t2p-s-t-4': 1,
        'ps-gate-t2p-s-t-5': 1,
        'ps-gate-t2p-s-t-6': 1,
        'ps-gate-t2p-s2-6': 1,
        'ps-gate-t3-s-t-1': 1,
        'ps-gate-t4-s-t-3': 1,
        'ps-gate-t4-s6-5': 1,
        'ps-gate-t4-s8-3': 1,
        'ps-gate-t4-s8-4': 1,
        'ps-gate-t4-s8-5': 1,
        'ps-gate-w1-c1-2': 1,
        'ps-gate-w1-c3-2': 1,
        'ps-gate-w1-s1-4': 1,
        'ps-gate-w1-s3-2': 1,
        'ps-gate-w1-s5-1': 1,
        'ps-gate-w1-s5-3': 1,
        'ps-gate-w1-s5-4': 1,
        'ps-gate-w1-s5-4-2': 1,
        'ps-gate-w1-s5-4-3': 1,
        'ps-gate-w1-s5-5': 1,
        'ps-gate-w1-s6-3': 1,
        'ps-gate-w1-s7-1': 1,
        'ps-gate-w1-s7-3': 1,
        'ps-gate-w1-s7-3-2': 1,
        'ps-gate-w1-s7-5': 1,
        'ps-gate-w1-s7-5-2': 1,
        'ps-gate-w1-s7-5-3': 1,
        'ps-gate-w1-s9-2': 1,
        'ps-gate-w1-s9-3': 1,
        'ps-gate-w1-s9-4': 1,
        'ps-gate-w1-s9-5': 1,
        'ps-gate-w2-c1-1': 1,
        'ps-gate-w2-s5-2': 1,
        'ps-gate-w2-s5-3': 1,
        'ps-gate-w2-s6-5': 1,
        'ps-gate-w2-s6-5-2': 1,
        'ps-gate-w3-c1-1': 1,
        'ps-gate-w3-c1-4': 1,
        'ps-gate-w3-s2-4': 1,
        'ps-gate-w3-s7-2': 1,
        'ps-gate-w4-s2-1': 1,
        'ps-gate-w4-s2-1-2': 1,
        'ps-gate-w5-s2-2': 1,
        'ps-gate-w6-s6-1': 1,
        'ps-gate-w6-s8-4': 1,
        'ps-gate-w7-c1-4': 1,
        'ps-gate-w7-s4-2': 1,
        'ps-gate-w7-s4-2-2': 1,
        'ps-gate-w7-s6-2': 1,
        'ps-gate-w8-s3-4': 1,
        'ps-gate-w8-s9-4': 1,
        'ps-gate-w9-s6-3': 1,
        'ps-gate-w9-s9-5': 1,
        'ps-prediction-serving': 8,
        'ps-truth-datasets': 68,
        'query-api-lifecycle': 12,
        'query-approvals': 11,
        'query-extraction': 17,
        'query-metadata-client': 3,
        'query-refresh': 16,
        'query-security': 11,
        'queue': 7,
        'realtime-deterministic': 21,
        'realtime-session-guard': 2,
        'realtime-session-verification': 6,
        'record-change-snapshot': 4,
        'record-cloning': 13,
        'record-digests': 3,
        'record-process': 13,
        'record-process-facade': 2,
        'remote-op-ai-authoring': 3,
        'remote-op-wire-progress': 1,
        'remote-operations': 7,
        'rls-isolation': 22,
        'rls-isolation-client': 1,
        'rls-performance': 6,
        'rls-security-pentest': 6,
        'rls-transaction-perf-guards': 6,
        'role-elevation': 8,
        'rubrics': 15,
        'runquery-cache': 25,
        'runquery-catalog': 6,
        'runquery-features': 17,
        'runquery-params': 10,
        'runquery-rendering': 14,
        'runquery-rendering-client': 10,
        'runview-features': 12,
        'runview-matrix': 19,
        'scheduled-jobs': 2,
        'scheduling-concurrency': 5,
        'scope-enforcement': 6,
        'scoped-anon-elevation': 7,
        'search': 8,
        'search-origin-gate': 4,
        'search-provider-trust': 2,
        'search-scope-bound': 3,
        'self-avatar-client': 6,
        'semantic-graph': 7,
        'server-cache': 35,
        'shipped-agents-live': 4,
        'sqlpipe-extraction-fixtures': 40,
        'sqlpipe-matrix': 2,
        'sqlpipe-matrix-client': 2,
        'sqlpipe-matrix-cross': 4,
        'startup-mode': 3,
        'storage': 9,
        'subq-mercury-decisions': 8,
        'subscription-isolation': 2,
        'systemone-kev': 10,
        'task-graph-execution': 30,
        'task-graph-orchestration': 18,
        'task-graph-security': 10,
        'task-graph-waiting-steps': 8,
        'task-graph-durable-retry': 3,
        'templates': 8,
        'trailing-runtime-state': 6,
        'transaction-group-concurrency-client': 4,
        'transaction-groups': 6,
        'transaction-groups-batched': 5,
        'user-elevation': 6,
        'user-impersonation': 5,
        'user-routines': 18,
        'user-views-platform': 6,
        'video-data-snapshot': 3,
        'video-generation-cost': 2,
        'video-studio-handoff': 3,
        'video-studio-live-smoke': 1,
        'video-studio-production': 5,
        'view-execution': 12,
        'view-properties-client': 5,
        'view-security': 4,
        'widget-guest-isolation': 6,
        'work-bus-core': 10,
        'work-queue-runtime': 24,
        'media-artifact-suite': 6,
        'editable-erd-live-diagrams': 2,
        'workflow-artifact-studio': 5,
        'workflow-demo-agents': 6,
    };

    // Registrations made by the unit tests earlier in THIS file (regtest/bundleX/bundleY),
    // plus the framework's internal non-suite bundle. Never part of the shipped catalog.
    const TEST_LOCAL_PREFIXES = new Set(['regtest', 'bundleX', 'bundleY', 'lifecycletest', 'self-test']);

    it('every registered bundle is pinned with its exact check count (no silent drops, no unpinned additions)', () => {
        const reg = IntegrationCheckRegistry.Instance;
        const actual: Record<string, number> = {};
        for (const name of reg.GetBundleNames()) {
            if (TEST_LOCAL_PREFIXES.has(name)) {
                continue;
            }
            actual[name] = reg.GetBundle(name).length;
        }
        const pasteReady = Object.keys(actual)
            .sort()
            .map(k => `        '${k}': ${actual[k]},`)
            .join('\n');
        expect(actual, `Registry drifted from EXPECTED_BUNDLE_COUNTS. Current registry state (paste over the map if the change is deliberate):\n${pasteReady}`).toEqual(EXPECTED_BUNDLE_COUNTS);
    });

    it('the pinned catalog covers exactly the bundles the IT metadata selects (sibling-parity owns name matching; this pins the COUNT of bundles)', () => {
        expect(Object.keys(EXPECTED_BUNDLE_COUNTS)).toHaveLength(382);
    });
});

describe('gated-skip snapshot (a check must not start self-skipping silently)', () => {
    // The deterministic lane runs with neither RUN_MUTATION_TESTS nor RUN_AGENT_TESTS, so a check
    // that declares RequiresMutation or RequiresLiveModel is SKIPPED there — it contributes no
    // coverage until a scheduled lane arms its gate. The ALL-bundle guard above pins how MANY
    // checks exist; this guard pins exactly WHICH ones are gated out of the default lane. A change
    // that makes a check newly self-skip (or silently un-gates one) fails here instead of quietly
    // shrinking the deterministic tier with only the CI step-summary as the tell. When the change
    // is deliberate, paste the printed set over the matching snapshot below.
    //
    // Scope: per-check static gates only (RequiresMutation / RequiresLiveModel — the two flags a
    // check author sets). The client-vs-server split (bundles that skip when MJAPI is absent) is a
    // suite-metadata concern owned by the servers-before-clients ordering / sibling-parity guards,
    // not this snapshot.
    const GATE_TEST_LOCAL_PREFIXES = new Set(['regtest', 'bundleX', 'bundleY', 'lifecycletest', 'self-test']);

    const collectGated = (flag: 'RequiresMutation' | 'RequiresLiveModel'): string[] => {
        const reg = IntegrationCheckRegistry.Instance;
        const ids: string[] = [];
        for (const name of reg.GetBundleNames()) {
            if (GATE_TEST_LOCAL_PREFIXES.has(name)) {
                continue;
            }
            for (const c of reg.GetBundle(name)) {
                if (c[flag]) {
                    ids.push(c.Id);
                }
            }
        }
        return ids.sort();
    };
    const pasteReady = (ids: string[]): string => ids.map(id => `        '${id}',`).join('\n');

    // Checks skipped in the deterministic lane unless RUN_MUTATION_TESTS=1 arms the nightly mutation rig.
    const EXPECTED_MUTATION_GATED: string[] = [
        'actions-pipeline.AP2',
        'agent-instances-and-inheritance.AII1',
        'agent-instances-and-inheritance.AII2',
        'agent-instances-and-inheritance.AII3',
        'agent-instances-and-inheritance.AII4',
        'agent-instances-and-inheritance.AII5',
        'agent-instances-and-inheritance.AII6',
        'agent-instances-and-inheritance.AII7',
        'app-behavioral.AB1',
        'app-behavioral.AB2',
        'archive-paging.ARP1',
        'archive-paging.ARP2',
        'archive-paging.ARP3',
        'binary-fields.BF4',
        'binary-fields.BF6',
        'cache-architecture.CA10',
        'cache-architecture.CA11',
        'cache-architecture.CA2',
        'cache-architecture.CA4',
        'cache-architecture.CA5',
        'cache-architecture.CA7',
        'cache-architecture.CA8',
        'cache-architecture.CA9',
        'cache-gauntlet.CG1',
        'cache-gauntlet.CG2',
        'cache-gauntlet.CG3',
        'cache-gauntlet.CG4',
        'cache-gauntlet.CG5',
        'cache-gauntlet.CG6',
        'cache-gauntlet.CG7',
        'cache-gauntlet.CG8',
        'cache-immutability.F12',
        'ciphertext-cache.CT0',
        'ciphertext-cache.CT1',
        'ciphertext-cache.CT2',
        'ciphertext-cache.CT3',
        'ciphertext-cache.CT4',
        'ciphertext-cache.CT5',
        'ciphertext-cache.CT6',
        'client-cache.C10',
        'client-cache.C14',
        'concurrency-conflict-client.CC1',
        'concurrency-conflict-client.CC2',
        'concurrency-conflict-client.CC3',
        'concurrency-conflict-client.CC4',
        'concurrency-conflict-client.CC5',
        'content-pipeline.CP1',
        'content-pipeline.CP10',
        'content-pipeline.CP11',
        'content-pipeline.CP12',
        'content-pipeline.CP13',
        'content-pipeline.CP14',
        'content-pipeline.CP15',
        'content-pipeline.CP16',
        'content-pipeline.CP17',
        'content-pipeline.CP19',
        'content-pipeline.CP2',
        'content-pipeline.CP20',
        'content-pipeline.CP21',
        'content-pipeline.CP22',
        'content-pipeline.CP23',
        'content-pipeline.CP24',
        'content-pipeline.CP25',
        'content-pipeline.CP26',
        'content-pipeline.CP3',
        'content-pipeline.CP4',
        'content-pipeline.CP5',
        'content-pipeline.CP6',
        'content-pipeline.CP7',
        'content-pipeline.CP8',
        'content-pipeline.CP9',
        'content-vectorization.CV1',
        'content-vectorization.CV10',
        'content-vectorization.CV2',
        'content-vectorization.CV3',
        'content-vectorization.CV4',
        'content-vectorization.CV5',
        'content-vectorization.CV6',
        'content-vectorization.CV7',
        'content-vectorization.CV8',
        'content-vectorization.CV9',
        'conversation-authorship-client.CA1',
        'conversation-authorship-client.CA10',
        'conversation-authorship-client.CA11',
        'conversation-authorship-client.CA12',
        'conversation-authorship-client.CA13',
        'conversation-authorship-client.CA2',
        'conversation-authorship-client.CA3',
        'conversation-authorship-client.CA4',
        'conversation-authorship-client.CA5',
        'conversation-authorship-client.CA6',
        'conversation-authorship-client.CA7',
        'conversation-authorship-client.CA8',
        'conversation-authorship-client.CA9',
        'conversation-delete-client.CD1',
        'conversation-delete-client.CD2',
        'conversation-delete-client.CD3',
        'conversation-read-hardening.CRH1',
        'conversation-read-hardening.CRH10',
        'conversation-read-hardening.CRH11',
        'conversation-read-hardening.CRH12',
        'conversation-read-hardening.CRH2',
        'conversation-read-hardening.CRH3',
        'conversation-read-hardening.CRH4',
        'conversation-read-hardening.CRH5',
        'conversation-read-hardening.CRH6',
        'conversation-read-hardening.CRH7',
        'conversation-read-hardening.CRH8',
        'credential-usage-stamps.CUS1',
        'credential-usage-stamps.CUS2',
        'credential-usage-stamps.CUS3',
        'credential-usage-stamps.CUS4',
        'credential-usage-stamps.CUS5',
        'docs-semantic-graph.DSG2',
        'docs-semantic-graph.DSG3',
        'docs-semantic-graph.DSG4',
        'docs-semantic-graph.DSG5',
        'docs-semantic-graph.DSG6',
        'docs-slides-sheets-library-client.DSLC16',
        'docs-slides-sheets-library-client.DSLC17',
        'docs-slides-sheets-library.DSL11',
        'docs-slides-sheets-library.DSL12',
        'docs-slides-sheets-library.DSL3',
        'docs-slides-sheets-library.DSL8',
        'document-structure.DS1',
        'document-structure.DS10',
        'document-structure.DS2',
        'document-structure.DS3',
        'document-structure.DS4',
        'document-structure.DS5',
        'document-structure.DS6',
        'document-structure.DS7',
        'document-structure.DS8',
        'document-structure.DS9',
        'encrypted-read-client.ER1',
        'encrypted-read-client.ER2',
        'encrypted-read-client.ER3',
        'encrypted-read-client.ER4',
        'entity-actions.EA1',
        'entity-actions.EA2',
        'entity-actions.EA3',
        'entity-actions.EA4',
        'entity-actions.EA5',
        'entity-actions.EA6',
        'entity-actions.EA7',
        'entity-actions.EA8',
        'entity-embedded.EE1',
        'entity-embedded.EE2',
        'entity-embedded.EE3',
        'entity-embedded.EE4',
        'entity-embedded.EE5',
        'entity-embedded.EE6',
        'entity-graph-client.EGC3',
        'entity-graph-client.EGC4',
        'entity-graph-client.EGC5',
        'entity-graph-client.EGC6',
        'entity-graph-client.EGC8',
        'entity-graph-client.EGC9',
        'entity-graph.EG1',
        'entity-graph.EG2',
        'entity-graph.EG3',
        'entity-graph.EG4',
        'entity-graph.EG5',
        'entity-graph.EG6',
        'entity-graph.EG7',
        'entity-graph.EG8',
        'entity-server-invariants.ESI1',
        'entity-server-invariants.ESI2',
        'entity-server-invariants.ESI3',
        'entity-server-invariants.ESI4',
        'entity-server-invariants.ESI9',
        'entity-status-fanout-client.SF1',
        'entity-status-fanout-client.SF2',
        'entity-status-fanout-client.SF3',
        'entity-writes.EW1',
        'entity-writes.EW10',
        'entity-writes.EW11',
        'entity-writes.EW12',
        'entity-writes.EW13',
        'entity-writes.EW2',
        'entity-writes.EW3',
        'entity-writes.EW5',
        'entity-writes.EW6',
        'entity-writes.EW7',
        'entity-writes.EW9',
        'eval-promotion-fork.EPF3',
        'feature-pipeline-core.FP1',
        'feature-pipeline-core.FP2',
        'feature-pipeline-core.FP3',
        'feature-pipeline-core.FP4',
        'feature-pipeline-core.FP5',
        'feature-pipeline-core.FP6',
        'feature-pipeline-core.FP7',
        'feature-pipeline-core.FP8',
        'feature-pipeline-core.FP9',
        'feature-value-only.FV1',
        'feature-value-only.FV2',
        'feature-value-only.FV3',
        'feature-value-only.FV4',
        'feature-value-only.FV5',
        'flow-agents-as-dags.FD1',
        'flow-agents-as-dags.FD2',
        'flow-agents-as-dags.FD3',
        'flow-agents-as-dags.FD4',
        'flow-agents-as-dags.FD5',
        'fls-closeout.CO14',
        'fls-closeout.CO15',
        'fls-closeout.CO16',
        'fls-lifecycle.LC1',
        'fls-lifecycle.LC10',
        'fls-lifecycle.LC2',
        'fls-lifecycle.LC3',
        'fls-lifecycle.LC4',
        'fls-lifecycle.LC5',
        'fls-lifecycle.LC6',
        'fls-lifecycle.LC7',
        'fls-lifecycle.LC8',
        'fls-lifecycle.LC9',
        'fp-gate-c2-1.G1',
        'fp-gate-c2-1.G2',
        'fp-gate-c2-1.G3',
        'fp-gate-c2-1.G4',
        'fp-gate-c2-1.G5',
        'fp-gate-c2-1.G6',
        'fp-gate-c2-2.C2.2.d',
        'fp-gate-c2-2.G1',
        'fp-gate-c2-2.G2',
        'fp-gate-c2-3.G1',
        'fp-gate-c2-3.G2',
        'fp-gate-c2-3.G3',
        'fp-gate-c2-5.G1',
        'fp-gate-c2-5.G2',
        'fp-gate-c2-5.G3',
        'graph-runtime.GR5',
        'graph-runtime.GR6',
        'graph-runtime.GR9',
        'jsontype-live-sync-client.JL1',
        'jsontype-live-sync-client.JL2',
        'jsontype-live-sync-client.JL3',
        'jsontype-live-sync-client.JL4',
        'jsontype-live-sync-client.JL5',
        'jsontype-live-sync-client.JL6',
        'jsontype-live-sync-client.JL7',
        'jsontype-live-sync-client.JL8',
        'jsontype-live-sync-client.JL9',
        'jsontype-live-sync.JL1',
        'jsontype-live-sync.JL2',
        'jsontype-live-sync.JL3',
        'jsontype-live-sync.JL4',
        'jsontype-live-sync.JL5',
        'jsontype-live-sync.JL6',
        'jsontype-live-sync.JL7',
        'jsontype-live-sync.JL8',
        'jsontype-live-sync.JL9',
        'livekit-room.LKR1',
        'messaging-adapters.MA5',
        'messaging-adapters.MA6',
        'messaging-apps.MA-Slack',
        'messaging-apps.MA1',
        'messaging-apps.MA2',
        'messaging-apps.MA3',
        'messaging-apps.MA4',
        'messaging-apps.MA5',
        'messaging-apps.MA6',
        'metadata-sync-push.MSP1',
        'metadata-sync-push.MSP10',
        'metadata-sync-push.MSP11',
        'metadata-sync-push.MSP12',
        'metadata-sync-push.MSP13',
        'metadata-sync-push.MSP2',
        'metadata-sync-push.MSP3',
        'metadata-sync-push.MSP4',
        'metadata-sync-push.MSP5',
        'metadata-sync-push.MSP6',
        'metadata-sync-push.MSP7',
        'metadata-sync-push.MSP8',
        'metadata-sync-push.MSP9',
        'native-rls-proof-slice.NRP1',
        'native-rls-proof-slice.NRP10',
        'native-rls-proof-slice.NRP11',
        'native-rls-proof-slice.NRP2',
        'native-rls-proof-slice.NRP3',
        'native-rls-proof-slice.NRP4',
        'native-rls-proof-slice.NRP5',
        'native-rls-proof-slice.NRP6',
        'native-rls-proof-slice.NRP7',
        'native-rls-proof-slice.NRP8',
        'native-rls-proof-slice.NRP9',
        'nested-transactions.NT1',
        'nested-transactions.NT10',
        'nested-transactions.NT2',
        'nested-transactions.NT3',
        'nested-transactions.NT4',
        'nested-transactions.NT5',
        'nested-transactions.NT6',
        'nested-transactions.NT7',
        'nested-transactions.NT8',
        'nested-transactions.NT8b',
        'nested-transactions.NT9',
        'permission-engine.PE11',
        'permission-engine.PE12',
        'permission-engine.PE13',
        'phase1b-sensitive-rls.PS1',
        'phase1b-sensitive-rls.PS2',
        'phase1b-sensitive-rls.PS3',
        'phase1b-sensitive-rls.PS4',
        'phase1b-sensitive-rls.PS5',
        'phase1b-sensitive-rls.PS6',
        'phase1b-sensitive-rls.PS7',
        'ps-gate-c1-c1-1.G4.1',
        'ps-gate-c1-c1-2.G4.2',
        'ps-gate-c1-c1-3.G4.3',
        'ps-gate-c1-c2-4.G7.4',
        'ps-gate-c1-c2-4.G7.4-pins',
        'ps-gate-c1-c3-1.G4.9',
        'ps-gate-c1-c3-4.G4.8',
        'ps-gate-c1-s1-1.G1.1',
        'ps-gate-c1-s1-3.G2.22',
        'ps-gate-c1-s2-2.G1.2',
        'ps-gate-c1-s2-3.G1.6',
        'ps-gate-c1-s2-6.G2.25',
        'ps-gate-c1-s3-1.G1.12',
        'ps-gate-c1-s3-3.G7.6',
        'ps-gate-c1-s4-2-2.G3.5',
        'ps-gate-c1-s4-2.G2.7',
        'ps-gate-c1-s6-1.G2.6',
        'ps-gate-c1-s6-4.G2.36',
        'ps-gate-c1-s7-4-2.G5.6',
        'ps-gate-c1-s7-4.G5.4',
        'ps-gate-c1-s9-1.G3.6',
        'ps-gate-c1-s9-2.G3.7',
        'ps-gate-c2-s1-2.G2.21',
        'ps-gate-c2-s2-5.G2.23',
        'ps-gate-c2-s4-1.G2.19',
        'ps-gate-c2-s4-5.G2.8',
        'ps-gate-c2-s6-2-2.G2.35',
        'ps-gate-c2-s6-2.G2.34',
        'ps-gate-c3-s4-1.G2.18',
        'ps-gate-c3-s9-5.G3.10',
        'ps-gate-c4-c1-4.G4.5',
        'ps-gate-c4-s2-4.G2.9',
        'ps-gate-d1c-s6-4.G2.37',
        'ps-gate-d1c-s8-1.G6.1',
        'ps-gate-d1c-s8-2.G6.7',
        'ps-gate-d1c-s8-4.G6.3',
        'ps-gate-d1c-s8-5.G6.9',
        'ps-gate-d1r-s8-2.G6.2',
        'ps-gate-d1r-s8-5.G6.10',
        'ps-gate-d2-s8-3.G6.8',
        'ps-gate-n1c-c1-4.G4.4',
        'ps-gate-n1c-s6-5.G2.1',
        'ps-gate-n1r-s6-5.G2.2',
        'ps-gate-r1-s6-6.G2.17',
        'ps-gate-r1-s7-1.G3.2',
        'ps-gate-r1-s7-3.G5.1',
        'ps-gate-r1-s7-4.G5.3',
        'ps-gate-r1-s7-6.G6.12',
        'ps-gate-r2-real-s4-4.G2.28',
        'ps-gate-r2p-s4-3.G2.16',
        'ps-gate-r3-s1-4.G1.8',
        'ps-gate-r3-s4-3.G2.15',
        'ps-gate-t1p-s-t-2.G2.12',
        'ps-gate-t1p-s-t-3.G2.20',
        'ps-gate-t2p-s-t-4.G2.26',
        'ps-gate-t2p-s-t-5.G2.13',
        'ps-gate-t2p-s-t-6.G2.14',
        'ps-gate-t2p-s2-6.G2.24',
        'ps-gate-t3-s-t-1.G1.5',
        'ps-gate-t4-s-t-3.G2.11',
        'ps-gate-t4-s6-5.G0.11',
        'ps-gate-t4-s8-3.G6.6',
        'ps-gate-t4-s8-4.G6.4',
        'ps-gate-t4-s8-5.G6.11',
        'ps-gate-w1-c1-2.G3.11',
        'ps-gate-w1-c3-2.G7.7',
        'ps-gate-w1-s1-4.G1.7',
        'ps-gate-w1-s3-2.G1.11',
        'ps-gate-w1-s5-1.G2.29',
        'ps-gate-w1-s5-3.G2.30',
        'ps-gate-w1-s5-4-2.G2.31',
        'ps-gate-w1-s5-4-3.G2.32',
        'ps-gate-w1-s5-4.G0.10',
        'ps-gate-w1-s5-5.G1.10',
        'ps-gate-w1-s6-3.G2.39',
        'ps-gate-w1-s7-1.G3.1',
        'ps-gate-w1-s7-3-2.G5.2',
        'ps-gate-w1-s7-3.G0.7',
        'ps-gate-w1-s7-5-2.G1.9',
        'ps-gate-w1-s7-5-3.G5.5',
        'ps-gate-w1-s7-5.G0.1',
        'ps-gate-w1-s9-2.G3.8',
        'ps-gate-w1-s9-3.G0.6',
        'ps-gate-w1-s9-4.G0.4',
        'ps-gate-w1-s9-5.G0.5',
        'ps-gate-w2-c1-1.G0.2',
        'ps-gate-w2-s5-2.G2.4',
        'ps-gate-w2-s5-3.G0.9',
        'ps-gate-w2-s6-5-2.G3.4',
        'ps-gate-w2-s6-5.G2.3',
        'ps-gate-w3-c1-1.G0.3',
        'ps-gate-w3-c1-4.G4.6',
        'ps-gate-w3-s2-4.G2.10',
        'ps-gate-w3-s7-2.G3.3',
        'ps-gate-w4-s2-1-2.G1.4',
        'ps-gate-w4-s2-1.G0.8',
        'ps-gate-w5-s2-2.G1.3',
        'ps-gate-w6-s6-1.G2.41',
        'ps-gate-w6-s8-4.G6.5',
        'ps-gate-w7-c1-4.G4.7',
        'ps-gate-w7-s4-2-2.G2.5',
        'ps-gate-w7-s4-2.G0.12',
        'ps-gate-w7-s6-2.G2.33',
        'ps-gate-w8-s3-4.G2.27',
        'ps-gate-w8-s9-4.G2.40',
        'ps-gate-w9-s6-3.G2.38',
        'ps-gate-w9-s9-5.G3.9',
        'ps-truth-datasets.C2-s2201',
        'ps-truth-datasets.C4-s2202',
        'ps-truth-datasets.D1c-s2210',
        'ps-truth-datasets.D1r-s2211',
        'ps-truth-datasets.D2-s2214',
        'ps-truth-datasets.N1c-s2212',
        'ps-truth-datasets.N1r-s2213',
        'ps-truth-datasets.R1-s2203',
        'ps-truth-datasets.R2p-s2204',
        'ps-truth-datasets.R3-s2205',
        'ps-truth-datasets.T1p-s2206',
        'ps-truth-datasets.T2p-s2207',
        'ps-truth-datasets.T3-lag-s2208',
        'ps-truth-datasets.T3-s2208',
        'ps-truth-datasets.T4-s2209',
        'ps-truth-datasets.W1-signal-s42',
        'ps-truth-datasets.W1-signal-s43',
        'ps-truth-datasets.W1-signal-s44',
        'ps-truth-datasets.W1-signal-s9042',
        'ps-truth-datasets.W2-noise-s100',
        'ps-truth-datasets.W2-noise-s101',
        'ps-truth-datasets.W2-noise-s102',
        'ps-truth-datasets.W2-noise-s103',
        'ps-truth-datasets.W2-noise-s104',
        'ps-truth-datasets.W2-noise-s105',
        'ps-truth-datasets.W2-noise-s106',
        'ps-truth-datasets.W2-noise-s107',
        'ps-truth-datasets.W2-noise-s108',
        'ps-truth-datasets.W2-noise-s109',
        'ps-truth-datasets.W2-noise-s110',
        'ps-truth-datasets.W2-noise-s111',
        'ps-truth-datasets.W2-noise-s112',
        'ps-truth-datasets.W2-noise-s113',
        'ps-truth-datasets.W2-noise-s114',
        'ps-truth-datasets.W2-noise-s115',
        'ps-truth-datasets.W2-noise-s116',
        'ps-truth-datasets.W2-noise-s117',
        'ps-truth-datasets.W2-noise-s118',
        'ps-truth-datasets.W2-noise-s119',
        'ps-truth-datasets.W2-noise-s9100',
        'ps-truth-datasets.W3-leak-row-s42',
        'ps-truth-datasets.W3-leak-row-s43',
        'ps-truth-datasets.W3-leak-row-s44',
        'ps-truth-datasets.W3-leak-row-s9042',
        'ps-truth-datasets.W4-pit-s42',
        'ps-truth-datasets.W4-pit-s43',
        'ps-truth-datasets.W4-pit-s44',
        'ps-truth-datasets.W4-pit-s9042',
        'ps-truth-datasets.W5-censor-s42',
        'ps-truth-datasets.W5-censor-s43',
        'ps-truth-datasets.W5-censor-s44',
        'ps-truth-datasets.W5-censor-s9042',
        'ps-truth-datasets.W6-drift-s42',
        'ps-truth-datasets.W6-drift-s43',
        'ps-truth-datasets.W6-drift-s44',
        'ps-truth-datasets.W6-drift-s9042',
        'ps-truth-datasets.W7-small-imbalanced-s42',
        'ps-truth-datasets.W7-small-imbalanced-s43',
        'ps-truth-datasets.W7-small-imbalanced-s44',
        'ps-truth-datasets.W7-small-imbalanced-s9042',
        'ps-truth-datasets.W8-highcard-s42',
        'ps-truth-datasets.W8-highcard-s43',
        'ps-truth-datasets.W8-highcard-s44',
        'ps-truth-datasets.W8-highcard-s9042',
        'ps-truth-datasets.W9-multiclass-s42',
        'ps-truth-datasets.W9-multiclass-s43',
        'ps-truth-datasets.W9-multiclass-s44',
        'ps-truth-datasets.W9-multiclass-s9042',
        'query-metadata-client.QM3',
        'realtime-session-guard.RSG1',
        'realtime-session-guard.RSG2',
        'realtime-session-verification.RSV1',
        'realtime-session-verification.RSV2',
        'realtime-session-verification.RSV3',
        'realtime-session-verification.RSV4',
        'realtime-session-verification.RSV5',
        'realtime-session-verification.RSV6',
        'record-change-snapshot.RCS1',
        'record-change-snapshot.RCS2',
        'record-change-snapshot.RCS3',
        'record-change-snapshot.RCS4',
        'record-cloning.RC1',
        'record-cloning.RC2',
        'record-cloning.RC4',
        'record-cloning.RC5',
        'record-cloning.RC6',
        'record-cloning.RC7',
        'record-cloning.RC8',
        'record-cloning.RC9',
        'record-digests.RD1',
        'record-digests.RD3',
        'rls-isolation.RF1',
        'rls-isolation.RF2',
        'rls-isolation.RF3',
        'rls-performance.RP1',
        'rls-performance.RP2',
        'rls-performance.RP3',
        'rls-performance.RP4',
        'rls-performance.RP5',
        'rls-performance.RP6',
        'rls-security-pentest.PT1',
        'rls-security-pentest.PT2',
        'rls-security-pentest.PT3',
        'rls-security-pentest.PT4',
        'rls-security-pentest.PT5',
        'rls-security-pentest.PT6',
        'role-elevation.RE6',
        'rubrics.R13',
        'rubrics.R14',
        'rubrics.R7',
        'rubrics.R8',
        'rubrics.R9',
        'rubrics.W1',
        'scoped-anon-elevation.SA7',
        'self-avatar-client.AV1',
        'self-avatar-client.AV2',
        'self-avatar-client.AV3',
        'self-avatar-client.AV4',
        'self-avatar-client.AV5',
        'self-avatar-client.AV6',
        'semantic-graph.SG4',
        'server-cache.S17',
        'server-cache.S23',
        'server-cache.S24',
        'server-cache.S29',
        'server-cache.S30',
        'server-cache.S31b',
        'server-cache.S34',
        'task-graph-durable-retry.DR1',
        'task-graph-durable-retry.DR2',
        'task-graph-durable-retry.DR3',
        'task-graph-execution.TX1',
        'task-graph-execution.TX10',
        'task-graph-execution.TX11',
        'task-graph-execution.TX12',
        'task-graph-execution.TX13',
        'task-graph-execution.TX14',
        'task-graph-execution.TX15',
        'task-graph-execution.TX16',
        'task-graph-execution.TX17',
        'task-graph-execution.TX18',
        'task-graph-execution.TX19',
        'task-graph-execution.TX2',
        'task-graph-execution.TX20',
        'task-graph-execution.TX21',
        'task-graph-execution.TX22',
        'task-graph-execution.TX23',
        'task-graph-execution.TX24',
        'task-graph-execution.TX25',
        'task-graph-execution.TX26',
        'task-graph-execution.TX27',
        'task-graph-execution.TX28',
        'task-graph-execution.TX29',
        'task-graph-execution.TX3',
        'task-graph-execution.TX30',
        'task-graph-execution.TX4',
        'task-graph-execution.TX5',
        'task-graph-execution.TX6',
        'task-graph-execution.TX7',
        'task-graph-execution.TX8',
        'task-graph-execution.TX9',
        'task-graph-orchestration.TG14',
        'task-graph-orchestration.TG15',
        'task-graph-orchestration.TG16',
        'task-graph-orchestration.TG18',
        'task-graph-security.TGS1',
        'task-graph-security.TGS10',
        'task-graph-security.TGS2',
        'task-graph-security.TGS3',
        'task-graph-security.TGS4',
        'task-graph-security.TGS5',
        'task-graph-security.TGS6',
        'task-graph-security.TGS7',
        'task-graph-security.TGS8',
        'task-graph-security.TGS9',
        'task-graph-waiting-steps.WS1',
        'task-graph-waiting-steps.WS2',
        'task-graph-waiting-steps.WS3',
        'task-graph-waiting-steps.WS4',
        'task-graph-waiting-steps.WS5',
        'task-graph-waiting-steps.WS6',
        'task-graph-waiting-steps.WS7',
        'task-graph-waiting-steps.WS8',
        'transaction-group-concurrency-client.TGC1',
        'transaction-group-concurrency-client.TGC2',
        'transaction-group-concurrency-client.TGC3',
        'transaction-group-concurrency-client.TGC4',
        'transaction-groups-batched.TGB1',
        'transaction-groups-batched.TGB2',
        'transaction-groups-batched.TGB3',
        'transaction-groups-batched.TGB4',
        'transaction-groups-batched.TGB5',
        'transaction-groups.TG2',
        'transaction-groups.TG3',
        'transaction-groups.TG4',
        'transaction-groups.TG5',
        'transaction-groups.TG6',
        'user-elevation.UE4',
        'user-views-platform.UVP2',
        'user-views-platform.UVP4',
        'view-execution.V8',
        'view-security.VS1',
        'view-security.VS2',
        'view-security.VS3',
    ];

    // Checks skipped in the deterministic lane unless RUN_AGENT_TESTS=1 arms the weekly live-model lane.
    const EXPECTED_LIVE_MODEL_GATED: string[] = [
        'agent-artifact-tools.AT1',
        'agent-artifact-tools.AT10',
        'agent-artifact-tools.AT11',
        'agent-artifact-tools.AT12',
        'agent-artifact-tools.AT13',
        'agent-artifact-tools.AT14',
        'agent-artifact-tools.AT15',
        'agent-artifact-tools.AT2',
        'agent-artifact-tools.AT3',
        'agent-artifact-tools.AT4',
        'agent-artifact-tools.AT5',
        'agent-artifact-tools.AT6',
        'agent-artifact-tools.AT7',
        'agent-artifact-tools.AT8',
        'agent-artifact-tools.AT9',
        'agent-carry-forward.CF1',
        'agent-carry-forward.CF2',
        'agent-carry-forward.CF3',
        'agent-carry-forward.CF4',
        'agent-carry-forward.CF5',
        'agent-carry-forward.CF6',
        'agent-compaction-e2e.CE2',
        'agent-compaction-e2e.CE9',
        'agent-execution-primitives-live.AEPL1',
        'agent-execution-primitives-live.AEPL2',
        'agent-execution-primitives-live.AEPL3',
        'agent-execution-primitives-live.AEPL4',
        'agent-loop-live.AL1',
        'agent-loop-live.AL2',
        'agent-loop-live.AL3',
        'agent-loop-live.AL4',
        'agent-loop-live.AL5',
        'agent-loop-live.AL6',
        'agent-loop-live.AL7',
        'agent-memory-guards.MG1',
        'agent-memory-guards.MG2',
        'agent-memory-guards.MG3',
        'agent-memory-guards.MG4',
        'agent-memory-guards.MG5',
        'agent-payload-guards.PG1',
        'agent-payload-guards.PG2',
        'agent-payload-guards.PG3',
        'agent-payload-guards.PG4',
        'agent-payload-guards.PG5',
        'agent-payload-guards.PG6',
        'agent-payload-guards.PG7',
        'agent-payload-guards.PG8',
        'agent-payload-guards.PG9',
        'agent-plan-mode.PM1',
        'agent-plan-mode.PM2',
        'agent-plan-mode.PM3',
        'agent-plan-mode.PM4',
        'agent-plan-mode.PM5',
        'agent-plan-mode.PM6',
        'agent-rag-search.RS4',
        'agent-rag-search.RS5',
        'agent-rag-search.RS6',
        'agent-runner.AR1',
        'agent-skills-live.SL1',
        'agent-skills-live.SL2',
        'agent-skills-live.SL3',
        'agent-skills-live.SL4',
        'agent-skills-live.SL5',
        'agent-wire-callback.WC1',
        'agent-wire-callback.WC2',
        'canon-answer-eval-live.CAEL1',
        'canon-wave1b-extraction-live.DRAFT_REPORTING_LIVE',
        'canon-wave1b-extraction-live.JUDGE_LIVE',
        'canon-wave1b-extraction-live.STRONG_GOLD_SET_LIVE',
        'canon-wave5-contradiction-live.W5CL1',
        'canon-wave5-replay-live.W5RL1',
        'canon-wave6-learning-live.W6L1',
        'chief-of-staff-live.COSL1',
        'chief-of-staff-live.COSL2',
        'chief-of-staff-live.COSL3',
        'chief-of-staff-live.COSL4',
        'content-pipeline.CP26',
        'cos-inbox-skill-live.COSIB1',
        'cos-inbox-skill-live.COSIB2',
        'cos-inbox-skill-live.COSIB3',
        'document-structure.DS8',
        'fp-live-jobtitle.L1',
        'inbox-semantic-mentions-live.SML1',
        'native-tool-calling-live.NTC1',
        'native-tool-calling-live.NTC2',
        'native-tool-calling-live.NTC3',
        'native-tool-calling-live.NTC4',
        'native-tool-loop-live.NTLL1',
        'native-tool-loop-live.NTLL2',
        'native-tool-loop-live.NTLL3',
        'performance-benchmark.PB10',
        'performance-benchmark.PB11',
        'performance-benchmark.PB12',
        'ps-gate-w1-s9-3.G0.6',
        'shipped-agents-live.SA1',
        'shipped-agents-live.SA2',
        'shipped-agents-live.SA3',
        'shipped-agents-live.SA4',
        'video-studio-live-smoke.VSLS1',
    ];

    it('the mutation-gated (RequiresMutation) set is exactly the pinned snapshot', () => {
        const actual = collectGated('RequiresMutation');
        expect(actual, `Mutation-gated set drifted (a check newly self-skips or un-gated). Paste over EXPECTED_MUTATION_GATED if deliberate:\n${pasteReady(actual)}`).toEqual(EXPECTED_MUTATION_GATED);
    });

    it('the live-model-gated (RequiresLiveModel) set is exactly the pinned snapshot', () => {
        const actual = collectGated('RequiresLiveModel');
        expect(actual, `Live-model-gated set drifted (a check newly self-skips or un-gated). Paste over EXPECTED_LIVE_MODEL_GATED if deliberate:\n${pasteReady(actual)}`).toEqual(EXPECTED_LIVE_MODEL_GATED);
    });
});

describe('skip allowlist', () => {
    const ALLOWLIST_TEST_LOCAL_PREFIXES = new Set(['regtest', 'bundleX', 'bundleY', 'lifecycletest', 'self-test']);

    // Mutation-gated checks that call SkipCheck(...) directly inside their body without a
    // SKIP_ALLOWLIST entry. On PRs (RUN_MUTATION_TESTS unset) the driver skips these at the
    // mutation-tier gate and passes; on the nightly lane (RUN_MUTATION_TESTS=1) their body runs,
    // so any secondary SkipCheck(...) they hit will FAIL the nightly unless the precondition is
    // guaranteed in CI or the check is in SKIP_ALLOWLIST.
    //
    // Every check pinned below has been audited as a defensive guard against a corrupted fixture
    // or a transport mismatch that the suite metadata already filters out. If a new
    // RequiresMutation check calls SkipCheck(...), either:
    //   1. Add an entry in skip-allowlist.ts (with a tracking issue if CI should satisfy it), OR
    //   2. Confirm the precondition is guaranteed on nightly CI and paste the updated list below.
    const EXPECTED_UNALLOWLISTED_MUTATION_SKIP_CHECKS: string[] = [
        'app-behavioral.AB1',
        'app-behavioral.AB2',
        'binary-fields.BF4',
        'binary-fields.BF6',
        'conversation-authorship-client.CA12',
        'graph-runtime.GR6',
        'livekit-room.LKR1',
        'permission-engine.PE11',
        'permission-engine.PE12',
        'permission-engine.PE13',
        'query-metadata-client.QM3',
        'realtime-session-guard.RSG1',
        'realtime-session-guard.RSG2',
        'server-cache.S29',
        'server-cache.S31b',
        'task-graph-security.TGS10',
        'task-graph-security.TGS4',
        'task-graph-security.TGS5',
        'task-graph-security.TGS6',
        'task-graph-security.TGS7',
        'task-graph-security.TGS8',
        'task-graph-security.TGS9',
        'user-elevation.UE4',
    ];

    it('every allowlist entry names a registered check, gives a reason, and uses a valid transport when scoped', () => {
        const reg = IntegrationCheckRegistry.Instance;
        const entries = reg.GetAllowedSkips();
        expect(entries.length).toBe(SKIP_ALLOWLIST.length);
        const bundles = new Set(reg.GetBundleNames());
        const stale = entries.filter(e => !reg.Get(e.CheckId) && !bundles.has(e.CheckId)).map(e => e.CheckId);
        expect(stale, `Allowlist entries for checks that are not registered: ${stale.join(', ')}`).toEqual([]);
        expect(entries.filter(e => e.Reason.trim().length < 20).map(e => e.CheckId)).toEqual([]);
        const invalidTransports = entries
            .filter(e => e.Transport !== undefined && e.Transport !== 'server' && e.Transport !== 'client')
            .map(e => e.CheckId);
        expect(invalidTransports).toEqual([]);
    });

    it.each([
        'task-graph-execution.TX28',
        'task-graph-execution.TX29',
        'task-graph-execution.TX30',
        'content-vectorization.CV9',
        'content-vectorization.CV10',
        'transaction-groups-batched.TGB1',
        'transaction-groups-batched.TGB2',
        'transaction-groups-batched.TGB3',
        'transaction-groups-batched.TGB4',
        'transaction-groups-batched.TGB5',
    ])('%s skips as not applicable on PostgreSQL before writing any data', async (id) => {
        const reg = IntegrationCheckRegistry.Instance;
        // Run past the mutation gate with a PostgreSQL provider and no SQL Server fixture pool.
        const ctx = lifecycleContext(new PostgreSQLDataProvider());
        const outcome = await reg.Get(id)!.Fn(ctx).then(() => 'passed', (e: Error) => e);
        expect(IsCheckSkip(outcome), String(outcome)).toBe(true);
        expect(reg.GetAllowedSkip(id, 'server')?.Gate).toBe('not-applicable');
    });

    it('pins every RequiresMutation check whose body calls SkipCheck without a SKIP_ALLOWLIST entry (PR-vs-nightly asymmetry guard)', () => {
        const reg = IntegrationCheckRegistry.Instance;
        const actual: string[] = [];
        for (const name of reg.GetBundleNames()) {
            if (ALLOWLIST_TEST_LOCAL_PREFIXES.has(name)) {
                continue;
            }
            for (const c of reg.GetBundle(name)) {
                const bundleId = name;
                const isAllowlisted = Boolean(reg.GetAllowedSkip(c.Id) || reg.GetAllowedSkip(bundleId));
                if (c.RequiresMutation && !isAllowlisted && /\bSkipCheck\b/.test(c.Fn.toString())) {
                    actual.push(c.Id);
                }
            }
        }
        actual.sort();
        const pasteReady = actual.map(id => `        '${id}',`).join('\n');
        expect(
            actual,
            `RequiresMutation checks calling SkipCheck() without a SKIP_ALLOWLIST entry changed.\n` +
            `On PRs these skip at the mutation gate and stay green, but on nightly (RUN_MUTATION_TESTS=1) ` +
            `any SkipCheck() they hit fails the run. Add a SKIP_ALLOWLIST entry or, if nightly CI satisfies ` +
            `the precondition, paste over EXPECTED_UNALLOWLISTED_MUTATION_SKIP_CHECKS:\n${pasteReady}`,
        ).toEqual(EXPECTED_UNALLOWLISTED_MUTATION_SKIP_CHECKS);
    });
});
