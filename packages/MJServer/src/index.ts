import dotenv from 'dotenv';

dotenv.config({ quiet: true });

import { expressMiddleware } from '@as-integrations/express5';
import { mergeSchemas } from '@graphql-tools/schema';
import { Metadata, DatabasePlatform, SetProvider, StartupManager as StartupManagerImport, BaseEntity, BaseEntityEvent, RunView, DatabaseProviderBase, ProviderBase, ResolveStartupMode, UserInfo, GetDiagnosticContext, IsDiagnosticCaptureSuppressed, LimitsConfigResolver } from '@memberjunction/core';
import { QueryEngine } from '@memberjunction/core-entities';
import { UserCache, resolveDbPlatformFromEnv, GenericDatabaseProvider, SummarizeSqlParameters } from '@memberjunction/generic-database-provider';
import { MJGlobal, MJEventType, IndexByUUID, UUIDsEqual, ShutdownRegistry } from '@memberjunction/global';
import { setupSQLServerClient, SQLServerDataProvider, SQLServerProviderConfigData } from '@memberjunction/sqlserver-dataprovider';
import { extendConnectionPoolWithQuery, RegisterPoolQueryExecutor } from './util.js';
import { ResolveOriginSessionId } from './requestSessionContext.js';
import { ImportResolverModules } from './resolverModuleImport.js';
import { registerIntegrationCustomColumnPromoter, IntegrationCustomColumnPromoter } from './integration/CustomColumnPromoter.js';
import { DisableUnselectedEntityMaps, ReenableFieldMapsForEntityMap, SelectFieldsToMap } from './integration/EntityMapLifecycle.js';
import { RSUPostRestartProgressSession } from './integration/RSUPostRestartProgress.js';
import type { RSUPostRestartProgress } from './integration/RSUPostRestartProgress.js';
import { ResolvePostRestartFields, type IntrospectedSchema } from './integration/PostRestartIntrospect.js';
import { default as BodyParser } from 'body-parser';
import compression from 'compression'; // Add compression middleware
import cors from 'cors';
import express, { Application } from 'express';
import { default as fg } from 'fast-glob';
import { useServer } from 'graphql-ws/lib/use/ws';
import { createServer, type Server as HttpServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { Session as InspectorSession } from 'node:inspector';
import { join, sep } from 'node:path';
import 'reflect-metadata';
import { ReplaySubject } from 'rxjs';
import { BuildSchemaOptions, buildSchemaSync, getMetadataStorage, GraphQLTimestamp, PubSubEngine } from 'type-graphql';
import { PubSub } from 'graphql-subscriptions';
import sql from 'mssql';
import { CreateGraphQLWebSocketServer } from './graphqlWebSocketServer.js';
import { RealtimeProxyServer } from './realtimeProxy/RealtimeProxyServer.js';
import { ArtifactCollaborationServer, RedisTicketReplayStore, RedisYjsRoomRelay } from './collaboration/index.js';
import buildApolloServer from './apolloServer/index.js';
import { CreateGraphQLDosBatchMiddleware } from './apolloServer/graphqlDosTelemetryPlugin.js';
import { CreateGraphQLRoute, CreateTerminalJsonErrorHandler } from './httpErrorResponses.js';
import { configInfo, configFilePath, dbDatabase, dbHost, dbPort, dbUsername, graphqlPort, graphqlRootPath, mj_core_schema, websiteRunFromPackage, RESTApiOptions, userEmailMap, type UserHandlingInfo } from './config.js';
import {
  EvaluateExternalEmailVerification,
  EvaluateRequiredExternalEmailVerification,
  IsInviteOnlyMode,
  IsVerifiedEmailRequired,
  type ExternalEmailVerificationInput,
  type ExternalEmailVerificationResult,
} from './auth/inviteOnlyPolicy.js';
import { DescribeUserEmailMap } from './auth/loginEmailResolution.js';
import { TranslateBracketsToPG } from './postgresqlCompat.js';
import { BuildPostgreSQLConnectionConfig, DescribeReadOnlyLoginOverreach, PostgreSQLReadOnlyPool, ResolvePostgreSQLEndpoint, ResolvePostgreSQLReadOnlyCredentials, ToPGPoolConfig, WarnIfPostgreSQLConnectionBudgetExceeded, ResolvePostgreSQLReadOnlyEndpoints } from './postgresqlPoolSettings.js';
import { default as jwt } from 'jsonwebtoken';
import { contextFunction, CreateReadOnlyProvider, VerifyReadOnlyPools, CreateUnifiedAuthMiddleware, getUserPayload } from './context.js';
import { RuntimeSchemaManager } from '@memberjunction/schema-engine';
import { SetPromptUsagePolicy } from '@memberjunction/ai-agents';
import { SetMessageSendPolicy } from '@memberjunction/core-actions';
import { SetTemplatePromptUsagePolicy } from '@memberjunction/templates';
import { CredentialEngine } from '@memberjunction/credentials';
import { EncryptionEngine, ReportEncryptionKeyUnavailable, ENCRYPTION_KEY_UNAVAILABLE } from '@memberjunction/encryption';
import { PrepareSubscriptionOperation, RefuseWebSocketExecute } from './SubscriptionOperation.js';
import { CreateServerActionExecutionPolicy } from './services/ActionExecutionPolicy.js';
import { ResolveSchemaPoolCredentials, ServerPoolVerification } from './services/PoolVerification.js';
import { UsageReservations } from './services/UsageReservations.js';
import { UserPayload } from './types.js';
import {
  CreateCompressionAndEtagMiddleware,
  EnableGraphQLCompressionHits,
  PrecompressedResponseCache,
  SharedPrecompressedResponseCache,
  NegotiateContentEncoding,
  ComputeWeakETag,
  DoesIfNoneMatchMatch,
} from './http/compressionAndEtagMiddleware.js';
import {
  RunWithServerTiming,
  RecordServerTiming,
  MeasureServerTiming,
  FormatCurrentServerTimingHeader,
} from './observability/serverTiming.js';
import {
  DEFAULT_BROADCAST_EXCLUDED_ENTITIES,
  RegisterBroadcastExcludedEntities,
  GetRegisteredBroadcastExcludedEntities,
  ClearRegisteredBroadcastExcludedEntities,
} from './broadcast/broadcastExclusionRegistry.js';
import {
  ConfigureColumnarMemo,
  GraphQLReplyIdentity,
  SerializeRowsColumnar,
  COLUMNAR_OMITTED_SENTINEL,
} from './generic/columnarWireFormat.js';
import { MetadataDatasetMemo } from './resolvers/metadataDatasetMemo.js';
import { requireSystemUserDirective, publicDirective } from './directives/index.js';
import { ApplyDirectivesToOwnedSchema } from './directives/builtIn.js';
import { ApplyImpersonationRefusalGuards, ApplyScopeLimitedPrincipalGuards } from './auth/scopeLimitedAccess.js';
import { ApplyRootVariablesLoggingMiddleware, variablesLoggingMiddleware } from './logging/variablesLoggingMiddleware.js';
import { auditResolversForUndecoratedArgs } from './logging/bootAudit.js';
import { StartupLogger } from './logging/StartupLogger.js';
import { MJServerStartupState } from './startupState.js';
import {
  BeginServerWakeStartupGuard,
  CompleteServerWakeStartupGuard,
  GetServerWakeStartupGuardStatus,
  ResetServerWakeStartupGuard,
} from './wakeStartupLifecycle.js';
import { AssertEntityMetadataLoaded, ENTITY_METADATA_CHECK_PHASE } from './metadataReadiness.js';
import { CreateStartupGate, ListenOnPort, RejectUpgradeWhileStarting } from './startupGate.js';
import { AuthProviderFactory } from '@memberjunction/auth-providers';
import createMSSQLConfig, { CreateReadOnlyMSSQLConfig } from './orm.js';
import { setupRESTEndpoints } from './rest/setupRESTEndpoints.js';
import { CreateRealtimeRecordingRouter, REALTIME_RECORDING_MOUNT_PATH } from './rest/RealtimeRecordingHandler.js';
import { LoadOwnedRealtimeSession } from './realtimeSessions/ownedRealtimeSession.js';
import { AuthorizeAnonymousRoomSessions, AuthorizeLoadedSession } from './realtimeSessions/sessionAccess.js';
import { RecordingAssemblyScheduler } from './realtimeSessions/RecordingAssemblyScheduler.js';
import {
  RealtimeSessionEventService,
  ParseReplicatedRealtimeSessionEvent,
  type RealtimeSessionEventTopicPayload,
} from './realtimeSessions/index.js';
import { resolve } from 'node:path';
import { DataSourceInfo, raiseEvent } from './types.js';

import { ExternalChangeDetectorEngine } from '@memberjunction/external-change-detection';
import {
  InboxOutboxDispatcher,
  InboxService,
  INBOX_HMAC_SECRET_ENV,
  LogInboxDeploymentPreflightReport,
  RunInboxDeploymentPreflight,
} from '@memberjunction/inbox-server';
import { ScheduledJobsService } from './services/ScheduledJobsService.js';
import { IntegrationSyncWorkerService } from './services/IntegrationSyncWorkerService.js';
import { InMemoryLocalStorageProvider, LocalCacheManager, StartupManager, TelemetryManager, TelemetryLevel, LogStatus, LogError, SetVerboseLogging } from '@memberjunction/core';
import { getSystemUser, validateAuthProvidersRegistered } from './auth/index.js';
import { GetAPIKeyEngine } from '@memberjunction/api-keys';
import { ActionEngineServer } from '@memberjunction/actions';
import { LoadEntityActionEngineAtStartup } from './entityActionEngineStartup.js';
import { CreateAdhocSQLAuthorizer } from './resolvers/AdhocQueryResolver.js';
import { CacheManagerConfigFromSettings, CreateSharedCacheFromEnvironment, PublishEntityInvalidationToPeers, StartEngineSweeper, StartMetadataSweep, StartUserCacheChecks, WarmupLeaseMsFromSettings, WireEntityInvalidationFanOut, WirePushStatusFanOut, WireSharedCacheEvents, WrapSharedCacheWithL1 } from './sharedCache.js';
import { PubSubManager } from './generic/PubSubManager.js';
import { RegisterUserNotificationPushBridge } from './generic/UserNotificationPushBridge.js';
import { ConfigureListDeltaSecret } from './listDeltaSecret.js';
import { StartOrphanedConversationDetailReconciler } from './generic/OrphanedConversationDetailReconciler.js';
import {
  HANDOFF_OFFER_FANOUT_CHANNEL,
  HANDOFF_OFFER_TOPIC,
  SetHandoffOfferPublishHook,
  ParseReplicatedHandoffOfferUpdate,
} from './resolvers/HumanHandoffResolver.js';
import { RoomAuthorizationService, RoomHandoffEngine } from '@memberjunction/livekit-room-server';
// Type-only: the provider is built in ./sharedCache.ts. Still needed here because the handoff-offer
// fan-out below stays in this file — see the note at its call site.
import type { RedisLocalStorageProvider } from '@memberjunction/redis-provider';
import { IntegrationProgressEmitter, SweepInterruptedRuns } from '@memberjunction/integration-progress-artifacts';
import { PublishIntegrationProgress } from './resolvers/IntegrationProgressResolver.js';
import { RegisterRSUProgressBridge } from './integration/RSUProgressBridge.js';
import { ClientToolRequestManager, AgentRunWatchdog, InstallDefaultResumeContinuationDispatcher, SqlRealtimeRecordingLedger } from '@memberjunction/ai-agents';
import { AITransportManager } from '@memberjunction/ai';
import { BindBridgeEngineHostInstance, SessionJanitor, SetHostInstancePort, StartBridgeOrphanReconciliation } from './agentSessions/index.js';
import { ApplyHandoffOfferExpirySettings } from './agentSessions/HandoffOfferExpiry.js';
import { StartTaskGraphDispatcher } from './services/StartTaskGraphDispatcher.js';
import {
  IsIndependentInstanceProvider,
  IsSQLServerConnectionPool,
  IsTaskGraphDispatcherSupported,
} from './services/TaskGraphProviderFactory.js';
import { SetDelegatedOAuthRefreshLeaseProvider } from '@memberjunction/core-actions';
import { SetConnectedAccountOAuthReplayStore, ValidateConnectedAccountClusterConfiguration } from './oauth/UserConnectedAccountOAuthStore.js';
import { RegisterAudienceActionHostBindings } from './services/HostGrantedWorkflowSubmitter.js';
import { InitializeConversationDetailWritePermissionProviders } from './services/ConversationDetailWritePermissionWiring.js';
import { RegisterSemanticGraphExpansionService } from './services/RegisterSemanticGraphExpansion.js';
import { MJServerWorkQueueProviderSource, StartWorkQueueHost } from './services/WorkQueueHostService.js';
import { StartWorkflowEnrollmentLifecycle } from './services/WorkflowEnrollmentLifecycle.js';
import { ConfigureCommsWorkQueue } from './services/CommsWorkQueueHandlers.js';
import {
  ConfigureEngagementWorkQueue,
  ENGAGEMENT_BEACON_MOUNT_PATH,
} from './visitors/index.js';
import { GetAttachmentService } from '@memberjunction/aiengine';
import { MJStorageBlobStore } from './services/MJStorageBlobStore.js';
import { CACHE_INVALIDATION_TOPIC, MayBroadcastRecordData, ConfigureRecordDataBroadcast } from './generic/CacheInvalidationResolver.js';
import { ConnectorFactory, IntegrationEngine, IntegrationSyncOptions } from '@memberjunction/integration-engine';
import { CronExpressionHelper, SchedulingEngine } from '@memberjunction/scheduling-engine';
import { EventLoopStallMonitor } from './eventLoopStallMonitor.js';
import { ProbeRecordAccessGrantDriftAtStartup } from './rlsGrantDriftProbe.js';
import {
  MJCompanyIntegrationEntity,
  MJIntegrationEntity,
  MJCompanyIntegrationEntityMapEntity,
  MJCompanyIntegrationFieldMapEntity,
  MJScheduledJobEntity,
  SetTypedQueryDriftMode,
} from '@memberjunction/core-entities';
import {
  ServerExtensionLoader,
  ServerExtensionConfig,
  SERVER_EXTENSION_CORE_SERVICE_KEYS,
  type IServerExtensionHostRuntimeService,
  mergeServerExtensionConfigs,
  prepareServerExtensionConfigs,
  describeServerExtensionMount,
  InstallMediaUpgradeDispatcher,
  IsGraphQLWsPath,
  GetCorsOwningServerExtensionRoots,
} from '@memberjunction/server-extensions-core';
import { CreateIsolatedProvider } from './isolatedProvider.js';
import { ResolveConfiguredPrincipal, ResolveServerPrincipal, ValidateProvisioningPrincipals } from './auth/principals.js';
import { IsLocalDevAuthEnabled } from './auth/initializeProviders.js';
import type { ProvisioningPrincipalSetting } from './auth/principals.js';
import { CreateExtensionOwnedPreflightFallback, CreateGlobalCorsMiddleware } from './globalCors.js';
import { CoreReservedServerExtensionRoots } from './serverExtensionReservedRoots.js';
import { ApiRoute, ApiRootPath, ConfiguredPublicUrl } from './apiRoot.js';
import { CreateDisabledExternalOpsHandler, IsAllowedPrimaryGraphQLSubpath, MountHealthcheckRoute, MountPublicCoreRoutes, MountEngagementBeaconPublicRoute, MountExtensionHealthRoute, MountAuthCatalogRoute, MountClientVersionPolicyRoute, MountAuthenticatedCoreRoutes, MountExternalOpsRESTRoute } from './coreRoutes.js';
import { InstallRemoteOperationServerGovernance } from './operations/RemoteOperationServerGovernance.js';
import { CreateExternalOpsAuthMiddleware, CreateExternalOpsGraphQLMiddleware, EXTERNAL_OPS_GRAPHQL_MOUNT_PATH } from './externalOps/index.js';
import { MetadataCacheRefreshIntervalSeconds } from './providerConfigUnits.js';
import { CreateMetadataRefreshSignalHandler, METADATA_REFRESH_SIGNAL } from './metadataRefreshSignal.js';
import { CacheInvalidationBroadcastManager, RedisStreamBroadcastProvider } from './broadcast/index.js';
import { AttachRedisClusterPubSub } from './generic/RedisClusterPubSubEngine.js';
import { ResolveServerRole, ShouldRunBackgroundWorkers } from './serverRoleConfigUnits.js';

const cacheRefreshInterval = configInfo.databaseSettings.metadataCacheRefreshInterval;

export { MetadataCacheRefreshIntervalSeconds } from './providerConfigUnits.js';
export * from './serverRoleConfigUnits.js';
export * from './broadcast/index.js';
export { ApplyRootVariablesLoggingMiddleware } from './logging/variablesLoggingMiddleware.js';
export {
  CreateGraphQLDosTelemetryPlugin,
  GraphQLDosTelemetryTracker,
  IsGraphQLDosTelemetryEnabled,
  MeasureDocumentDepth,
  CountDocumentAliases,
  EstimateDocumentComplexity,
  MeasureRequestBatchSize,
  MeasurePayloadByteSize,
  DEFAULT_DOS_SOFT_DEPTH_LIMIT,
  DEFAULT_DOS_SOFT_ALIAS_LIMIT,
  DEFAULT_DOS_SOFT_COMPLEXITY_LIMIT,
  DEFAULT_DOS_SOFT_BATCH_SIZE_LIMIT,
  DEFAULT_DOS_SOFT_PAYLOAD_BYTES_LIMIT,
  DEFAULT_DOS_LATENCY_WINDOW_SIZE,
  DEFAULT_DOS_FIELD_WEIGHT,
  type GraphQLDosMetrics,
  type GraphQLDosTelemetryOptions,
  type GraphQLDosTelemetrySummary,
} from './apolloServer/graphqlDosTelemetryPlugin.js';

/**
 * Returns the configured database platform from the `DB_PLATFORM` environment
 * variable, falling back to `'sqlserver'` when the env var is unset. An
 * unrecognized non-empty value (typo, legacy alias) throws — silent fallback
 * is the bug we don't want, because it routes the wrong provider against a
 * real database.
 *
 * Implementation note: the actual env-parsing lives in
 * `@memberjunction/global` (single source of truth across MJCLI, MJServer,
 * CodeGenLib). This wrapper keeps the public `getDbType()` symbol that
 * MJServer consumers (and the broader stack) already import.
 */
export function GetDbType(): DatabasePlatform {
    return resolveDbPlatformFromEnv() ?? 'sqlserver';
}

/** @deprecated Use {@link GetDbType}. */
export function getDbType(): DatabasePlatform {
  return GetDbType();
}

export { MaxLength } from 'class-validator';
export * from 'type-graphql';
// Named re-export so Open App generated resolvers get a live ESM binding for
// Int/Float/ID. `export *` from type-graphql can leave these undefined for
// later importers, which makes schema build fail on ViewResult.RowCount.
export { Int, Float, ID } from 'type-graphql';
export { NewUserBase } from './auth/newUsers.js';
export { CreateIsolatedProvider } from './isolatedProvider.js';
export { configInfo, DEFAULT_SERVER_CONFIG } from './config.js';
export { ApiRoute, ApiRootPath, ConfiguredPublicUrl, JoinApiRoute, NormalizeApiRootPath, type ApiRouteOptions } from './apiRoot.js';
export { InstallRemoteOperationServerGovernance } from './operations/RemoteOperationServerGovernance.js';
export * from './externalOps/index.js';
export { ServerExtensionLoader, BaseServerExtension, DefaultServerExtensionServiceRegistry } from '@memberjunction/server-extensions-core';
export type {
    ServerExtensionConfig,
    ServerExtensionPhase,
    ServerExtensionServiceRegistry,
    ServerExtensionInitContext,
    ExtensionInitResult,
    ExtensionHealthResult,
    LoadExtensionsOptions,
} from '@memberjunction/server-extensions-core';
export * from './directives/index.js';
export { NoLog, hasNoLogParameter, getNoLogFields } from './logging/NoLog.js';
export * from './entitySubclasses/MJEntityPermissionEntityServer.server.js';
export * from './types.js';
export * from './requestOrigin.js';
export {
    getSystemUser,
    getSigningKeys,
    extractUserInfoFromPayload,
    verifyUserRecord,
} from './auth/index.js';
export * from './auth/APIKeyScopeAuth.js';
export * from './auth/actingContextResolver.js';
export { ScreenTokenEmailClaims, IssuerRequiresVerifiedEmail, type TokenEmailScreenResult } from './auth/tokenEmailScreen.js';
export {
    EvaluateExternalEmailVerification,
    EvaluateRequiredExternalEmailVerification,
    IsInviteOnlyMode,
    IsVerifiedEmailRequired,
    type ExternalEmailVerificationInput,
    type ExternalEmailVerificationResult,
};
export {
    EvaluateServerExternalEmailVerification,
    type ServerExternalEmailVerificationInput,
} from './auth/serverEmailVerification.js';
export * from './auth/impersonationGuard.js';
export * from './auth/impersonationTargetPolicy.js';
export * from './userImpersonationConfigUnits.js';
// The context-user ladder (#4209). Public because `auth/exampleNewUserSubClass.ts` — the template
// integrators are told to copy into their OWN package — resolves through it, and `package.json`
// publishes only "."; without this the example compiles here and cannot be reused anywhere else.
// `ReportedMisconfigurationCount` / `MAX_REPORTED_MISCONFIGURATIONS` are deliberately NOT here:
// they exist so the LRU's bound is assertable, the tests import them from the module directly, and
// a published export is a maintenance commitment no caller asked for.
export { ResolveConfiguredPrincipal, resolvePrincipalFrom, ResolveServerPrincipal } from './auth/principals.js';
export type { ResolvablePrincipal, PrincipalResolution, PrincipalResolutionReason } from './auth/principals.js';
export { CloneUserForSessionContext } from './auth/sessionUserClone.js';

let _currentExtensionLoader: ServerExtensionLoader | null = null;

/**
 * Returns the active ServerExtensionLoader instance for the running server.
 * Returns null if the server has not been started yet.
 */
export function GetServerExtensionLoader(): ServerExtensionLoader | null {
    return _currentExtensionLoader;
}

export * from './generic/PushStatusResolver.js';
export * from './generic/PubSubManager.js';
export * from './generic/CacheInvalidationResolver.js';
export * from './generic/ResolverBase.js';
export * from './generic/EntityReadPermissionError.js';
export * from './generic/refusalExtensions.js';
export * from './generic/RunViewResolver.js';
export * from './resolvers/RunTemplateResolver.js';
export * from './resolvers/RunAIPromptResolver.js';
export * from './resolvers/RunDecisionResolver.js';
export * from './resolvers/RunAIAgentResolver.js';
export { AgentRunStatusPublisher } from './resolvers/AgentRunStatusPublisher.js';
export * from './resolvers/VectorizeEntityResolver.js';
export * from './resolvers/SearchKnowledgeResolver.js';
export * from './resolvers/SearchKnowledgeStreamResolver.js';
export * from './resolvers/AvailableSearchProvidersResolver.js';
export * from './resolvers/FetchEntityVectorsResolver.js';
export * from './resolvers/RunClusterAnalysisResolver.js';
export * from './resolvers/CanonStewardResolver.js';
export * from './resolvers/GenerateSeedTaxonomyResolver.js';
export * from './resolvers/PipelineProgressResolver.js';
export * from './resolvers/IntegrationProgressResolver.js';
export * from './resolvers/IdentityClaimRedemptionResolver.js';
export * from './resolvers/UserAvatarResolver.js';
export * from './resolvers/NotificationClientConfigResolver.js';
export * from './resolvers/avatarInputValidation.js';
export * from './resolvers/ClientToolRequestResolver.js';
export * from './resolvers/AutotagPipelineResolver.js';
export * from './resolvers/TagGovernanceResolver.js';
export * from './generic/KeyValuePairInput.js';
export * from './generic/KeyInputOutputTypes.js';
export * from './generic/DeleteOptionsInput.js';
export * from './generic/RestoreContextInput.js';


export * from './resolvers/GeoResolver.js';
export * from './resolvers/ColorResolver.js';
export * from './resolvers/ComponentRegistryResolver.js';
export * from './resolvers/DatasetResolver.js';
export * from './resolvers/EntityRecordNameResolver.js';
export * from './resolvers/MergeRecordsResolver.js';
export * from './resolvers/QueryResolver.js';
export * from './services/TaskGraphProviderFactory.js';
export * from './services/TaskGraphAgentRunner.js';
export * from './services/StartTaskGraphDispatcher.js';
export * from './services/HostGrantedWorkflowSubmitter.js';
export * from './services/ConversationDetailWritePermissionWiring.js';
export * from './services/TaskGraphPromptRunner.js';
export * from './services/TaskGraphContinuationDeliverer.js';
export * from './services/isolation/index.js';
export * from './resolvers/TaskGraphFrameResolver.js';
export * from './resolvers/TestQuerySQLResolver.js';
export * from './resolvers/SqlLoggingConfigResolver.js';
export * from './resolvers/SyncRolesUsersResolver.js';
export * from './resolvers/SyncDataResolver.js';
export * from './resolvers/GetDataResolver.js';
export * from './resolvers/GetDataContextDataResolver.js';
export * from './resolvers/TransactionGroupResolver.js';
export * from './resolvers/QuerySystemUserResolver.js';
export * from './resolvers/TelemetryResolver.js';
export * from './resolvers/APIKeyResolver.js';
export * from './resolvers/MCPResolver.js';
export * from './resolvers/ActionResolver.js';
export * from './resolvers/CacheStatsResolver.js';
export * from './resolvers/MetadataOverrideResolver.js';
export * from './resolvers/EntityCommunicationsResolver.js';
export * from './operations/CommsAdminOperations.js';
export * from './operations/MessagingAppOperations.js';
export {
    TESTING_CREATE_CANARY_DRAFT_KEY,
    TESTING_CONTROL_CANARY_KEY,
    TESTING_CANARY_WRITE_SCOPE,
    TestingCreateCanaryDraftOperation,
    TestingControlCanaryOperation,
    LoadCanaryOperations,
    type CanaryControlAction,
    type CreateCanaryDraftInput,
    type CreateCanaryDraftOutput,
    type ControlCanaryInput,
    type ControlCanaryOutput,
} from './operations/CanaryOperations.js';
export {
    TESTING_GET_CANARY_REPORT_KEY,
    TESTING_CANARY_READ_SCOPE,
    TestingGetCanaryReportOperation,
    LoadGetCanaryReportOperation,
    type GetCanaryReportInput,
    type CanaryReportOutput,
    type CanaryReportVariantSummary,
    type CanaryReportGoalComparison,
    type CanaryWorkQueueLag,
    type CanaryLosingRunItem,
} from './operations/GetCanaryReportOperation.js';
export {
    TestingGetBenchmarkLeaderboardOperation,
    LoadGetBenchmarkLeaderboardOperation,
} from './operations/GetBenchmarkLeaderboardOperation.js';
export {
    EntityBulkUpdateFieldServerOperation,
    LoadEntityBulkUpdateFieldOperation,
} from './operations/EntityBulkUpdateFieldOperation.js';
export {
    EntityBulkExecuteFieldRulesServerOperation,
    LoadEntityBulkExecuteFieldRulesOperation,
} from './operations/EntityBulkExecuteFieldRulesOperation.js';
export {
    BulkEditSuggestRulesServerOperation,
    LoadBulkEditSuggestRulesOperation,
    SetBulkEditSuggestRulesRunnerForTest,
} from './operations/BulkEditSuggestRulesOperation.js';
export {
    AI_EXPERIMENT_ENQUEUE_SCORE_OP,
    AI_EXPERIMENT_CLAIM_SCORE_OP,
    AI_EXPERIMENT_RECORD_SCORE_OP,
    AI_EXPERIMENT_RECONCILE_SCORE_OP,
    AI_EXPERIMENT_SCORE_TOPIC,
    AI_EXPERIMENT_SCORE_RECONCILE_INTERVAL_MS,
    AIExperimentScoringService,
    AIExperimentScoringWorkHandler,
    AIExperimentScoreReconciler,
    StartAIExperimentScoreReconciler,
    StopAIExperimentScoreReconciler,
    ComputeScorerHash,
    ComputeFrozenScoreCohortHash,
    EvaluateDeterministicGoal,
    LoadAIExperimentScoring,
    type AIExperimentScoreMessagePayload,
    type AIExperimentSnapshotRefreshMessagePayload,
    type AIExperimentQueueMessagePayload,
    type AIExperimentPublishStatus,
    type AIExperimentScorePublisher,
    type PublishObservationScoresResult,
    type EnqueueScoreResult,
    type ClaimScoreResult,
    type AIExperimentEvaluationOutput,
    type RecordScoreResult,
    type ReconcileScoreResult,
    type ReconcileSweepResult,
    type AIExperimentScoreEvaluator,
    type RefreshCanarySnapshotsResult,
} from './services/AIExperimentScoringService.js';
export {
    NodeAsyncAIExperimentContextTracker,
    InstallNodeAsyncAIExperimentContextTracker,
} from './experiments/NodeAsyncAIExperimentContextTracker.js';
export {
    ServerAIExperimentInterceptor,
    InstallAIExperimentRuntime,
    ComputeExperimentHashBucket,
    ComputeExperimentConfigHash,
    KILL_SWITCH_ERROR_CODE,
} from './experiments/AIExperimentInterceptor.js';
export * from './resolvers/FeedbackResolver.js';
export * from './resolvers/EntityResolver.js';
export * from './resolvers/ISAEntityResolver.js';
export * from './resolvers/ArtifactFileResolver.js';
export * from './resolvers/AttachmentUploadResolver.js';
export * from './resolvers/DocumentCollaborationResolver.js';
export * from './resolvers/CommentAgentResolver.js';
export * from './resolvers/PublicGuestShareResolver.js';
export { SynthesizeArtifactFromSourcesServerOperation, LoadSynthesizeArtifactFromSourcesOperation } from './operations/SynthesizeArtifactFromSourcesServerOperation.js';
export { ArtifactComplianceAuditServerOperation, LoadArtifactComplianceAuditOperation, WriteArtifactComplianceAudit } from './operations/ArtifactComplianceAuditHelper.js';
export { ArtifactEvaluateAiFormulaServerOperation, LoadArtifactEvaluateAiFormulaOperation } from './operations/ArtifactEvaluateAiFormulaServerOperation.js';
export {
    ArtifactImportDocumentServerOperation,
    ArtifactExportDocumentServerOperation,
    LibraryExportCollectionServerOperation,
    LibraryImportFolderServerOperation,
    LoadOfficeTransferOperations,
} from './operations/OfficeTransferServerOperations.js';
export { OfficeArchiveRoundTripEngine } from './operations/OfficeArchiveRoundTripEngine.js';
export { LibraryTransferEngine } from './operations/LibraryTransferEngine.js';
export {
    CreateGuestShareLinkServerOperation,
    RevokeGuestShareLinkServerOperation,
    LoadArtifactGuestShareOperations,
    ResolveGuestArtifactSnapshotForSession,
    FindUnfrozenLiveContentReason,
    SanitizeGuestShareConfiguration,
    IsGuestShareSupportedArtifactType,
    SAFE_GUEST_SHARE_DRIVER_CLASSES,
    type PublicArtifactGuestShareResolution,
    type PublicGuestShareErrorCode,
} from './operations/ArtifactGuestShareServerOperations.js';
export * from './collaboration/index.js';
export * from './resolvers/FileCategoryResolver.js';
export * from './resolvers/FileResolver.js';
export * from './rest/MediaAccessKeys.js';
export * from './rest/MediaStreamHandler.js';
export * from './rest/UploadTokenManager.js';
export * from './oauth/UserConnectedAccountOAuthHelpers.js';
export * from './oauth/UserConnectedAccountOAuthStore.js';
export * from './oauth/UserConnectedAccountOAuthService.js';
export * from './oauth/UserConnectedAccountOAuthRoutes.js';
export * from './routeRateLimitConfigUnits.js';
export * from './rest/RealtimeRecordingHandler.js';
export * from './resolvers/InfoResolver.js';
export * from './resolvers/PotentialDuplicateRecordResolver.js';
export * from './resolvers/DuplicateEntryCheckResolver.js';
export * from './resolvers/RunTestResolver.js';
export * from './resolvers/SearchEntitiesResolver.js';
export * from './resolvers/UserFavoriteResolver.js';
export * from './resolvers/UserImpersonationResolver.js';
export * from './resolvers/UserResolver.js';
export * from './resolvers/UserViewResolver.js';
export * from './resolvers/SmartFilterPreviewResolver.js';
export * from './resolvers/VersionHistoryResolver.js';
export * from './resolvers/CurrentUserContextResolver.js';
export * from './resolvers/RSUResolver.js';
export * from './resolvers/AgentSessionResolver.js';
export * from './resolvers/RealtimeClientSessionResolver.js';
export * from './resolvers/RealtimeSessionEventsResolver.js';
export * from './resolvers/RealtimeSessionVerificationResolver.js';
export * from './realtimeSessions/index.js';
export * from './resolvers/MeetingResolver.js';
export * from './resolvers/GuestMeetingResolver.js';
export * from './resolvers/HomeConversationResolver.js';
export * from './resolvers/RemoteBrowserActionResolver.js';
export * from './agentSessions/index.js';
export { GetReadOnlyDataSource, GetReadWriteDataSource, GetReadWriteProvider, GetReadOnlyProvider } from './util.js';

export * from './generated/generated.js';
export * from './multiTenancy/index.js';
export * from './middleware/index.js';

import { RegisterDataHook, RLSSessionContext } from '@memberjunction/core';
import { MetadataOverrideApplierService, SetRestrictedFieldClassifierDecisionMode } from '@memberjunction/core-entities-server';
import { SetTagMatchDecisionMode } from '@memberjunction/tag-engine';
import { RegisterArtifactPostRunViewProtectedEntities } from './generic/RegisterArtifactProtectedEntities.js';
import {
  CreateImpersonationHttpGuardMiddleware,
  EnsureImpersonationDataHooksRegistered,
  RegisterImpersonationWebSocket,
  RunGraphQLOperationWithImpersonationSession,
  RunWithImpersonationSession,
} from './auth/impersonationGuard.js';
import { RegisterServerArtifactFileBytesLoader } from './resolvers/ArtifactFileResolver.js';
export { RegisterArtifactPostRunViewProtectedEntities };

RegisterArtifactPostRunViewProtectedEntities();
EnsureImpersonationDataHooksRegistered();
RegisterServerArtifactFileBytesLoader();
import { LoadSynthesizeArtifactFromSourcesOperation } from './operations/SynthesizeArtifactFromSourcesServerOperation.js';
import { LoadArtifactComplianceAuditOperation } from './operations/ArtifactComplianceAuditHelper.js';
import { LoadArtifactEvaluateAiFormulaOperation } from './operations/ArtifactEvaluateAiFormulaServerOperation.js';
export * from './operations/PublishArtifactToPageServerOperation.js';
export * from './artifactHosting/ArtifactSnapshotRefreshJob.js';
import { LoadPageArtifactHostingOperations } from './operations/PublishArtifactToPageServerOperation.js';
import { LoadArtifactGuestShareOperations } from './operations/ArtifactGuestShareServerOperations.js';
import { LoadOfficeTransferOperations } from './operations/OfficeTransferServerOperations.js';
import { LoadCommsAdminOperations } from './operations/CommsAdminOperations.js';
import { LoadToursServer } from '@memberjunction/tours-server';
import { LoadMessagingAppOperations } from './operations/MessagingAppOperations.js';
import { LoadCanaryOperations } from './operations/CanaryOperations.js';
import { LoadGetCanaryReportOperation } from './operations/GetCanaryReportOperation.js';
import { LoadGetBenchmarkLeaderboardOperation } from './operations/GetBenchmarkLeaderboardOperation.js';
import { LoadEntityBulkUpdateFieldOperation } from './operations/EntityBulkUpdateFieldOperation.js';
import { LoadEntityBulkExecuteFieldRulesOperation } from './operations/EntityBulkExecuteFieldRulesOperation.js';
import { LoadBulkEditSuggestRulesOperation } from './operations/BulkEditSuggestRulesOperation.js';
import { LoadAIExperimentScoring, StartAIExperimentScoreReconciler } from './services/AIExperimentScoringService.js';
import { InstallAIExperimentRuntime } from './experiments/AIExperimentInterceptor.js';
import { MessagingAppServerContext } from './operations/messaging-app-server-context.js';
import {
  FindSlackExtension,
  FindTeamsExtension,
  RefreshExtensionApps,
  SLACK_EXTENSION_DRIVER_CLASS,
  TEAMS_EXTENSION_DRIVER_CLASS,
} from './operations/messaging-app-operation-helpers.js';
LoadSynthesizeArtifactFromSourcesOperation();
LoadArtifactComplianceAuditOperation();
LoadArtifactEvaluateAiFormulaOperation();
LoadArtifactGuestShareOperations();
LoadPageArtifactHostingOperations();
LoadOfficeTransferOperations();
LoadCommsAdminOperations();
LoadToursServer();
LoadMessagingAppOperations();
LoadCanaryOperations();
LoadGetCanaryReportOperation();
LoadGetBenchmarkLeaderboardOperation();
LoadEntityBulkUpdateFieldOperation();
LoadEntityBulkExecuteFieldRulesOperation();
LoadBulkEditSuggestRulesOperation();
LoadAIExperimentScoring();
InstallAIExperimentRuntime();
MessagingAppServerContext.Instance.Configure({
  GetTeamsExtension: () => FindTeamsExtension(configInfo.serverExtensions ?? [], { MJ_EXPLORER_BASE_URL: process.env.MJ_EXPLORER_BASE_URL }),
  EndpointURL: (subpath) => ApiRoute(subpath, { absolute: true }),
  GetTeamsHealth: async () => {
    const teams = GetServerExtensionLoader()?.Extensions.find((extension) => extension.DriverClass === TEAMS_EXTENSION_DRIVER_CLASS);
    return teams ? teams.Instance.HealthCheck() : null;
  },
  RefreshTeamsApps: async () => {
    const teams = GetServerExtensionLoader()?.Extensions.find((extension) => extension.DriverClass === TEAMS_EXTENSION_DRIVER_CLASS);
    await RefreshExtensionApps(teams?.Instance);
  },
  GetSlackExtension: () => FindSlackExtension(configInfo.serverExtensions ?? []),
  GetSlackHealth: async () => {
    const slack = GetServerExtensionLoader()?.Extensions.find((extension) => extension.DriverClass === SLACK_EXTENSION_DRIVER_CLASS);
    return slack ? slack.Instance.HealthCheck() : null;
  },
  RefreshSlackApps: async () => {
    const slack = GetServerExtensionLoader()?.Extensions.find((extension) => extension.DriverClass === SLACK_EXTENSION_DRIVER_CLASS);
    await RefreshExtensionApps(slack?.Instance);
  },
});
import type { RequestHandler, ErrorRequestHandler } from 'express';
import type { ApolloServerPlugin } from '@apollo/server';
import { subscribe, type GraphQLSchema } from 'graphql';
import { BaseServerMiddleware, ServerMiddlewareContext } from './middleware/BaseServerMiddleware.js';
import { HumanTaskProviderDefaults, SuppressTaskGraphSubmission } from '@memberjunction/ai-core-plus';
import { NotificationEngine, WarnIfAppBaseUrlMissingInProduction } from '@memberjunction/notifications';

export type MJServerOptions = {
  /**
   * Runs at the end of the bootstrap, before any request reaches the app. The port is already bound
   * by then (Serve binds it first), but until this returns every request is answered by the startup
   * gate (503, or the health endpoints), never by the app.
   */
  onBeforeServe?: () => void | Promise<void>;
  restApiOptions?: Partial<RESTApiOptions>; // Options for REST API configuration
  /**
   * Server-extension configs discovered from installed Open App server packages
   * (`dynamicPackages.server[]`). Merged with host `mj.config.cjs` `serverExtensions[]`
   * at load time — host `DriverClass` wins. Omit (or pass `[]`) for host-only loading,
   * which is the historical `serve()` behavior.
   */
  serverExtensions?: ServerExtensionConfig[];
};

const localPath = (p: string) => {
  // Convert import.meta.url to a local directory path
  const dirname = fileURLToPath(new URL('.', import.meta.url));
  // Resolve the provided path relative to the derived directory path
  const resolvedPath = resolve(dirname, p);
  return resolvedPath;
};

/**
 * Creates the Express application MJServer serves on. `X-Powered-By` is disabled: it only
 * advertises the framework to scanners. {@link Serve} disables it again on a host-supplied app.
 */
export const CreateApp = (): Application => {
  const app = express();
  app.disable('x-powered-by');
  return app;
};

/** @deprecated Use {@link CreateApp}. */
export const createApp = CreateApp;

/**
 * Resolves the MJServer package version for the startup summary header.
 *
 * Reads `@memberjunction/server`'s own `package.json` relative to this module.
 * Returns `undefined` (and the header omits the version) if it can't be read,
 * so version display is best-effort and never blocks startup.
 */
function resolveServerVersion(): string | undefined {
  try {
    // package.json sits at the package root, two levels up from dist/ (or src/).
    const pkgPath = fileURLToPath(new URL('../package.json', import.meta.url));
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as { version?: string };
    return pkg.version;
  } catch (err) {
    LogError('Failed to resolve server version from package.json', undefined, err);
    return undefined;
  }
}

/**
 * Labels for the background work executing in THIS process — the suspects named when the event
 * loop stalls (MJ #5510). Agent runs come from the run watchdog, which tracks every run it guards;
 * scheduled jobs from the scheduling engine's in-flight set, named where the engine has the job.
 */
function describeBackgroundWorkInFlight(): string[] {
  const agentRuns = AgentRunWatchdog.Instance.TrackedRunIDs.map((id) => `agent run ${id}`);
  const engine = SchedulingEngine.Instance;
  const jobsByID = IndexByUUID(engine.ScheduledJobs);
  const jobs = engine.InflightJobIDs.map((id) => {
    const job = jobsByID.Get(id);
    return job ? `scheduled job "${job.Name}" (${id})` : `scheduled job ${id}`;
  });
  return [...agentRuns, ...jobs];
}

/**
 * Replicate handoff-offer updates across server instances over Redis.
 *
 * Outbound: every locally-published offer change is forwarded on a shared Redis channel.
 * Inbound: a message from another instance is republished onto THIS instance's local GraphQL
 * topic (where the subscription filter scopes to the target user) and delivered to RoomHandoffEngine
 * so the call-hosting instance can transition its local flow (e.g. wait for the user to join the room).
 */
async function wireHandoffOfferFanOut(redisProvider: RedisLocalStorageProvider, startupLog: StartupLogger): Promise<void> {
  try {
    await redisProvider.SubscribeToChannel(HANDOFF_OFFER_FANOUT_CHANNEL, (raw: string) => {
      try {
        const payload = ParseReplicatedHandoffOfferUpdate(raw, MJGlobal.Instance.ProcessUUID);
        if (!payload) {
          return;
        }
        PubSubManager.Instance.Publish(HANDOFF_OFFER_TOPIC, {
          UserID: payload.UserID,
          Kind: payload.Kind,
          Offer: payload.Offer,
        });
        RoomHandoffEngine.Instance.OnRemoteOfferChange(payload);
      } catch (err) {
        // A malformed message on a shared channel must not take down the subscriber.
        LogError('Error processing handoff-offer fan-out message', undefined, err);
      }
    });

    SetHandoffOfferPublishHook((payload) => {
      redisProvider.PublishMessage(HANDOFF_OFFER_FANOUT_CHANNEL, JSON.stringify(payload));
    });

    console.log('[MJAPI] Handoff-offer updates: cross-instance fan-out enabled via Redis');
    startupLog.LogIf('verbose', 'Handoff-offer updates: cross-instance fan-out enabled via Redis');
  } catch (err) {
    console.warn(`Handoff-offer fan-out unavailable: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Redis channel carrying replicated realtime session events between server instances. */
const REALTIME_SESSION_EVENTS_FANOUT_CHANNEL = 'realtime-session-events';

/**
 * Replicate realtime session events across server instances over Redis.
 *
 * Behind a load balancer the browser's WebSocket (the `RealtimeSessionEvents` subscription) lives on one
 * replica while the request that raises the event — typically the public verify-link redemption — can be
 * handled by another. The session-events topic is an in-process PubSub, so without this an
 * `identity.verified` published on replica B never reaches the subscriber on replica A.
 *
 * Inbound messages are republished onto THIS instance's local topic only (never back through the
 * replication hook, so there is no loop) and are still judged by the subscription filter against the
 * connection's identity — a replica has no say in who sees what. The durable
 * `RealtimeSessionVerificationStatus` query remains the backstop if Redis is down.
 */
async function wireRealtimeSessionEventFanOut(redisProvider: RedisLocalStorageProvider): Promise<void> {
  try {
    await redisProvider.SubscribeToChannel(REALTIME_SESSION_EVENTS_FANOUT_CHANNEL, (raw: string) => {
      try {
        const payload = ParseReplicatedRealtimeSessionEvent(raw, MJGlobal.Instance.ProcessUUID);
        if (payload) {
          RealtimeSessionEventService.Instance.PublishReplicated(payload);
        }
      } catch (err) {
        LogError(`Realtime session event fan-out: dropping a malformed replicated event: ${(err as Error).message}`);
      }
    });
    RealtimeSessionEventService.Instance.SetReplicationHook((payload: RealtimeSessionEventTopicPayload) => {
      redisProvider.PublishMessage(REALTIME_SESSION_EVENTS_FANOUT_CHANNEL, JSON.stringify(payload));
    });
    console.log('[MJAPI] Realtime session events: cross-instance fan-out enabled via Redis');
  } catch (err) {
    // Single-instance delivery still works and the status query covers the rest: degraded, not broken.
    console.warn(`Realtime session event fan-out unavailable: ${(err as Error).message}`);
  }
}

// Bind MJStorage as the conversation-attachment blob store. The attachment service itself no longer
// imports `@memberjunction/storage` — that dependency made it unusable from any browser or React
// Native client, which is why the same attachment rules had been reimplemented three times.
//
// This runs at module load, not inside `serve()`, so that merely importing MJServer is enough: any
// entry point that reaches the attachment service — a resolver under test, a script, a worker that
// never calls `serve()` — finds storage already bound rather than degrading to "storage is not
// available on this host". The store is stateless and configures `FileStorageEngine` on use, so
// there is no ordering hazard in binding this early.
GetAttachmentService().BlobStore = new MJStorageBlobStore();

/**
 * Starts MJServer. The port is bound first, behind a startup gate: until the bootstrap finishes,
 * `/healthcheck` answers 503 with the current phase, `/healthcheck/live` answers 200, and every
 * other request gets 503 with `Retry-After`. A port already in use therefore fails at the start of
 * boot, not the end. A bootstrap that throws marks the server `failed` (the health endpoint keeps
 * saying so if the process stays up), logs the phase it failed in, and rethrows.
 */
export const Serve = async (resolverPaths: Array<string>, app: Application = CreateApp(), options?: MJServerOptions): Promise<void> => {
  const startup = MJServerStartupState.Instance;
  startup.Begin();
  BeginServerWakeStartupGuard('MJServer.Serve');
  const httpServer = createServer(CreateStartupGate(app, startup));
  // Until the upgrade router is installed, every WebSocket upgrade is refused with a 503.
  httpServer.on('upgrade', (_request, socket) => {
    RejectUpgradeWhileStarting(startup, socket);
  });
  try {
    await ListenOnPort(httpServer, graphqlPort);
    await serveBehindStartupGate(httpServer, startup, resolverPaths, app, options);
  } catch (err) {
    // A throw after the gate opened leaves the server serving, as it did before the gate existed.
    if (!startup.IsReady) {
      const error = err instanceof Error ? err : new Error(String(err));
      startup.MarkFailed(error);
      console.error(`❌ MJServer startup failed during "${startup.Phase}": ${error.message}`);
    }
    throw err;
  }
};

/** The bootstrap {@link Serve} runs once its port is bound; requests stay behind the startup gate until it returns. */
const serveBehindStartupGate = async (
  httpServer: HttpServer,
  startup: MJServerStartupState,
  resolverPaths: Array<string>,
  app: Application,
  options?: MJServerOptions
): Promise<void> => {
  const t0 = performance.now();
  // Name this MJAPI instance by its port before anything stamps a session row with its identity, so the janitor's
  // startup recovery closes only the sessions an earlier boot of this instance left, never those of another MJAPI on
  // the same host (#5309).
  SetHostInstancePort(graphqlPort);
  // The realtime bridge engine stamps its bridge rows with the same identity and reconciles orphans by it (#5310).
  BindBridgeEngineHostInstance();
  // An anonymous visitor may join only the LiveKit agent-session room it owns by scope; the room gate cannot import
  // this package's session-access decision, so it is handed in here, before any resolver runs (MJ#6044).
  RoomAuthorizationService.Instance.SetAnonymousSessionOwnerCheck(AuthorizeAnonymousRoomSessions);
  // The semantic-graph search lane and the graphExpand pipeline stage expand only through a registered
  // service; register the engine-backed one before any search configures its providers (GraphEngine
  // itself loads lazily on first use).
  RegisterSemanticGraphExpansionService();
  // Configure HMAC signing secret for Lists delta previews & set-operation commits (explicit env var
  // in production, ephemeral per-process secret in single-instance dev/CI).
  ConfigureListDeltaSecret();
  // Level-gated startup logger. Resolves verbosity from telemetry.level (single
  // operator knob). At `standard` (default), per-phase timings are collapsed into
  // the one-line summary; at `verbose`+ each phase prints inline as before.
  const startupLog = new StartupLogger();
  // Wire the GLOBAL verbose-logging gate to the resolved server level, so cross-package
  // LogStatusEx({ verboseOnly: true }) lines (cache, scheduling, integration, MCP, …) honor the
  // configured level instead of defaulting to hidden. Without this, "verbose-only" is "always hidden".
  SetVerboseLogging(startupLog.IsAtLeast('verbose'));
  // Transient boot spinner (standard level + TTY only); cleared by PrintSummary.
  startupLog.StartBoot();
  const lap = (label: string, since: number) => startupLog.EndPhase(label, since);

  const localResolverPaths = ['resolvers/**/*Resolver.{js,ts}', 'generic/*Resolver.{js,ts}', 'generated/generated.{js,ts}'].map(localPath);

  const combinedResolverPaths = [...resolverPaths, ...localResolverPaths];

  const isWindows = sep === '\\';
  const globs = combinedResolverPaths.flatMap((path) => (isWindows ? path.replace(/\\/g, '/') : path));
  const paths = fg.globSync(globs);
  if (paths.length === 0) {
    console.warn(`No resolvers found in ${combinedResolverPaths.join(', ')}`);
    console.log({ combinedResolverPaths, paths, cwd: process.cwd() });
  }

const setupComplete$ = new ReplaySubject(1);
  const dbType = GetDbType();
  const dataSources: DataSourceInfo[] = [];
  SetTypedQueryDriftMode(configInfo.databaseSettings.typedQueryDrift ?? 'warn');

  // Shared cache first: the database provider loads metadata and startup engines through
  // it, so the first server to start fills it and later servers read it instead of each querying
  // the database and broadcasting what they loaded. Subscribed before engines load so they hear
  // other servers while they start.
  const sharedCache = CreateSharedCacheFromEnvironment(configInfo.cacheSettings);
  if (sharedCache) {
    await WireSharedCacheEvents(sharedCache, () => (Metadata.Provider instanceof ProviderBase ? Metadata.Provider : undefined)); // global-provider-ok: bootstrap
    // The cross-instance fan-outs ride this connection. Push-status moved into sharedCache.ts
    // with the rest of the Redis wiring; the handoff and realtime-session ones stay here deliberately —
    // they reach into RoomHandoffEngine and RealtimeSessionEventService, and the cache module should not
    // acquire a dependency on either.
    await WirePushStatusFanOut(sharedCache);
    await WireEntityInvalidationFanOut(sharedCache);
    await wireHandoffOfferFanOut(sharedCache, startupLog);
    await wireRealtimeSessionEventFanOut(sharedCache);
    ArtifactCollaborationServer.Instance.SetRoomRelay(new RedisYjsRoomRelay(sharedCache));
    ArtifactCollaborationServer.Instance.SetTicketReplayStore(new RedisTicketReplayStore(sharedCache));
    SetDelegatedOAuthRefreshLeaseProvider(sharedCache);
    const oauthReplayRedisTimeoutMs = 3000;
    SetConnectedAccountOAuthReplayStore({
      TryConsumeNonce: async (nonce: string, ttlMs: number): Promise<boolean> => {
        const client = sharedCache.Client;
        const safeTtlMs = Math.max(1000, Math.floor(ttlMs));
        if (client && typeof client.set === 'function') {
          let timerId: ReturnType<typeof setTimeout> | undefined;
          try {
            const setResult = await Promise.race<unknown>([
              client.set(`mj:oauth:nonce:${nonce}`, '1', 'PX', safeTtlMs, 'NX'),
              new Promise<never>((_resolve, reject) => {
                timerId = setTimeout(() => reject(new Error('Redis replay check timed out')), oauthReplayRedisTimeoutMs);
              }),
            ]);
            return setResult === 'OK';
          } finally {
            if (timerId !== undefined) {
              clearTimeout(timerId);
            }
          }
        }
        return await sharedCache.TryAcquireLease(`mj:oauth:nonce:${nonce}`, safeTtlMs);
      },
    });
    const safeRedisUrl = (process.env.REDIS_URL ?? '').replace(/:\/\/[^@]+@/, '://***@');
    startupLog.LogIf('verbose', `Redis cache provider connected: ${safeRedisUrl}`);
    ValidateConnectedAccountClusterConfiguration(true);
  } else {
    ValidateConnectedAccountClusterConfiguration(false);
  }
  ActionEngineServer.Instance.SetExecutionPolicy(CreateServerActionExecutionPolicy());
  const usage = new UsageReservations(sharedCache?.Client, {
    DailyRecipients: configInfo.usage.DailyRecipients,
    DailyCostUsd: configInfo.usage.DailyCostUsd,
    EstimatedCostUsd: configInfo.usage.EstimatedCostUsd,
    AllowedDomains: configInfo.usage.AllowedDomains,
    AllowedRecipients: configInfo.usage.AllowedRecipients,
    RequireRedis: configInfo.usage.RequireRedis || !!process.env.REDIS_URL,
  });
  SetPromptUsagePolicy(usage);
  SetMessageSendPolicy(usage);
  SetTemplatePromptUsagePolicy(usage);
  CredentialEngine.Instance.SetEncryptionDiagnosticResolver({
    ReportUnavailable(encryptedValue) {
      const { keyId, keyVersion } = EncryptionEngine.Instance.ParseEncryptedValue(encryptedValue);
      const config = EncryptionEngine.Instance.GetKeyConfiguration(keyId);
      if (!config) return;
      ReportEncryptionKeyUnavailable({
        Code: ENCRYPTION_KEY_UNAVAILABLE, KeyID: config.key.ID, KeyName: config.key.Name,
        SourceName: config.source.DriverClass, LookupName: config.key.KeyLookupValue,
        KeyVersion: keyVersion ?? null, Operation: 'Read',
      });
    },
  });
  const effectiveStorageProvider = sharedCache
    ? WrapSharedCacheWithL1(sharedCache, configInfo.cacheSettings)
    : new InMemoryLocalStorageProvider();
  const cacheManagerConfig = CacheManagerConfigFromSettings(configInfo.cacheSettings);
  await LocalCacheManager.Instance.Initialize(effectiveStorageProvider, cacheManagerConfig);
  const warmupLeaseMs = WarmupLeaseMsFromSettings(configInfo.cacheSettings);

/**
 * Applies `mj.config.cjs` `rlsEnforcement` rollout settings onto the global server provider,
 * enables session stamping when enforcement is active, and runs startup validation warnings (B2/S5).
 */
function configureRLSEnforcementOnServerProvider(provider: GenericDatabaseProvider): void {
  const rlsCfg = configInfo.rlsEnforcement;
  provider.ConfigureRLSEnforcementRollout({
    Mode: rlsCfg?.mode ?? 'sensitive',
    EntityOverrides: rlsCfg?.entityOverrides,
    AllowBootstrapEntities: rlsCfg?.allowBootstrapEntities ?? false,
  });
  provider.ValidateRLSEnforcementRolloutAtStartup();
}

/**
 * Logs any Approved queries without a role list that read PostRunView-protected entities so
 * operators see affected queries at startup before a caller hits a runtime refusal.
 * Must run AFTER `SetProvider(provider)`, `UserCache.Instance.Refresh`, and `StartupManager.Startup`
 * so `QueryEngine` and `UserCache` are initialized on both SQL Server and PostgreSQL.
 */
function auditUnscopedProtectedQueriesAtStartup(provider: GenericDatabaseProvider): void {
  const runProtectedQueryAudit = (): void => {
    provider.LogUnscopedProtectedEntityQueriesAtStartup();
  };
  if (QueryEngine.Instance?.Queries?.length) {
    runProtectedQueryAudit();
  } else {
    const sysUser = UserCache.Instance.GetSystemUser();
    if (sysUser) {
      void QueryEngine.Instance.Config(false, sysUser, provider)
        .then(runProtectedQueryAudit)
        .catch(() => {
          // Non-fatal startup advisory; runtime screening remains authoritative.
        });
    }
  }
}

/**
 * Arms per-statement RLS session stamping + unstamped-caller telemetry on the server's
 * global provider when `MJ_RLS_STAMPING_CENSUS=1` is set (CI census gate).
 */
function armRLSStampingCensusOnServerProvider(provider: GenericDatabaseProvider): void {
  const raw = process.env.MJ_RLS_STAMPING_CENSUS?.trim().toLowerCase();
  if (raw !== '1' && raw !== 'true') {
    return;
  }
  provider.EnableRLSSessionStamping = true;
  const prev = provider.OnUnstampedRLSStatement;
  provider.OnUnstampedRLSStatement = (callerLabel: string) => {
    // VerifyRLSEnforcementRuntimeHealth intentionally issues an unstamped probe to prove DB RLS fails closed.
    if (callerLabel.startsWith('RLS startup unstamped probe (')) {
      return;
    }
    console.error(`[RLS_STAMPING_CENSUS_UNSTAMPED] ${callerLabel}`);
    prev?.(callerLabel);
  };
}

  RegisterPoolQueryExecutor((p, q, params) => SQLServerDataProvider.ExecuteSQLWithPool(p, q, params) as Promise<Record<string, unknown>[]>);

  const schemaCredentials = ResolveSchemaPoolCredentials(RuntimeSchemaManager.Instance.IsEnabled);

  if (dbType === 'postgresql') {
    // ─── PostgreSQL Path ───────────────────────────────────────────
    startupLog.BeginPhase('Connecting to database');
    startupLog.LogIf('verbose', 'Database type: PostgreSQL');
    const pg = await import('pg');
    const { PostgreSQLDataProvider, PostgreSQLProviderConfigData, MJPostgresTypes, DescribePgSsl } = await import('@memberjunction/postgresql-dataprovider');

    const pgEndpoint = ResolvePostgreSQLEndpoint();
    const { Host: pgHost, Port: pgPort, User: pgUser, Database: pgDatabase } = pgEndpoint;
    // Every API pool carries the statement and idle-in-transaction timeouts from connection #1.
    const pgConnectionConfig = BuildPostgreSQLConnectionConfig(pgEndpoint, configInfo.databaseSettings, 'api');
    // One API pool, shared by the provider and the MSSQL-compat wrapper below. It carries the
    // provider's type parsers, since the provider runs its queries on it.
    const pgPool = new pg.default.Pool({ ...ToPGPoolConfig(pgConnectionConfig), types: MJPostgresTypes });
    // An idle connection the server drops is emitted on the pool; without a listener Node exits.
    pgPool.on('error', (err) => console.error('[PostgreSQL pool] Idle connection error (connection evicted):', err.message));

    // Verify connection
    const testClient = await pgPool.connect();
    await testClient.query('SELECT 1');
    testClient.release();
    startupLog.LogIf('verbose', `PostgreSQL pool connected to ${pgHost}:${pgPort}/${pgDatabase} (${DescribePgSsl(pgConnectionConfig.SSL)})`);

    // Two distinct read-only pools on the read-only login when configured:
    // 1. Application read-only pool ('read-only'): sized up to apiMax / connectionPool.readOnlyMax
    //    so concurrent RunView* traffic is never squeezed through a 10-connection bottleneck.
    // 2. Bounded ad-hoc read-only pool ('adhoc-read-only'): capped at ADHOC_READ_ONLY_MAX_CONNECTIONS
    //    for untrusted caller-supplied SQL (ExecuteAdhocQuery, TestQuerySQL, GetDataContextData).
    const pgReadOnlyCredentials = ResolvePostgreSQLReadOnlyCredentials(configInfo);
    if (pgReadOnlyCredentials) {
      // Both pools use the read-only login; a configured read replica takes the ad-hoc pool (and,
      // when asked, the application read-only pool).
      const readOnlyEndpoints = ResolvePostgreSQLReadOnlyEndpoints({ ...pgEndpoint, ...pgReadOnlyCredentials }, configInfo.databaseSettings);
      // A pool a provider runs on must carry the provider's type parsers, so BIGINT and NUMERIC
      // come back as numbers here as they do on the provider's own pool.
      const readOnlyPgPool = new pg.default.Pool({
        ...ToPGPoolConfig(BuildPostgreSQLConnectionConfig(readOnlyEndpoints.Application, configInfo.databaseSettings, 'read-only')),
        types: MJPostgresTypes,
      });
      readOnlyPgPool.on('error', (err) => console.error('[PostgreSQL read-only pool] Idle connection error (connection evicted):', err.message));
      PostgreSQLReadOnlyPool.Instance.Pool = readOnlyPgPool;

      const adhocReadOnlyPgPool = new pg.default.Pool({
        ...ToPGPoolConfig(BuildPostgreSQLConnectionConfig(readOnlyEndpoints.Adhoc, configInfo.databaseSettings, 'adhoc-read-only')),
        types: MJPostgresTypes,
      });
      adhocReadOnlyPgPool.on('error', (err) => console.error('[PostgreSQL adhoc read-only pool] Idle connection error (connection evicted):', err.message));
      await Promise.all([readOnlyPgPool, adhocReadOnlyPgPool].map(async pool => {
        const client = await pool.connect();
        try {
          for (const warning of await DescribeReadOnlyLoginOverreach(client, mj_core_schema)) {
            LogStatus(`WARNING: ${warning}`);
          }
        } finally {
          client.release();
        }
      }));
      PostgreSQLReadOnlyPool.Instance.AdhocPool = adhocReadOnlyPgPool;

      startupLog.LogIf('verbose', `Read-only PostgreSQL pools initialized (application → ${readOnlyEndpoints.Application.Host}:${readOnlyEndpoints.Application.Port}, ad-hoc → ${readOnlyEndpoints.Adhoc.Host}:${readOnlyEndpoints.Adhoc.Port}).`);
    }
    await WarnIfPostgreSQLConnectionBudgetExceeded(
      pgPool, configInfo.databaseSettings, pgReadOnlyCredentials != null,
      !!schemaCredentials, LogStatus,
    );

    // Create a DataSourceInfo with a MSSQL-compatible wrapper around pg.Pool
    // This allows existing code (types, util, context) to work without changes
    const mssqlCompatPool = createMSSQLCompatPool(pgPool);
    dataSources.push(new DataSourceInfo({
      dataSource: mssqlCompatPool,
      type: 'Read-Write',
      host: pgHost,
      port: pgPort,
      database: pgDatabase,
      userName: pgUser,
    }));

    // Set up the PostgreSQL provider
    const pgConfigData = new PostgreSQLProviderConfigData(
      pgConnectionConfig,
      mj_core_schema,
      cacheRefreshInterval / 1000, // convert ms to seconds
    );
    pgConfigData.LocalStorageProvider = effectiveStorageProvider;
    pgConfigData.ConcurrencyCheck = configInfo.databaseSettings?.concurrencyCheck ?? 'off';
    pgConfigData.DeltaUpdates = configInfo.databaseSettings?.deltaUpdates ?? true;
    pgConfigData.LoadQueryMetadata = configInfo.databaseSettings?.loadQueryMetadata ?? false;
    pgConfigData.RLSEnforcementRolloutConfig = {
      Mode: configInfo.rlsEnforcement?.mode ?? 'sensitive',
      EntityOverrides: configInfo.rlsEnforcement?.entityOverrides,
      AllowBootstrapEntities: configInfo.rlsEnforcement?.allowBootstrapEntities ?? false,
    };
    const provider = new PostgreSQLDataProvider();
    // Share the API pool rather than letting Config() open a second pool of the same size.
    if (!(await provider.ConfigWithSharedPool(pgConfigData, pgPool))) {
      throw new Error('PostgreSQL provider configuration failed; see the error logged above.');
    }
    SetProvider(provider);

    // Warm the user cache — dialect-neutral, same call the SQL Server path makes
    await UserCache.Instance.Refresh(provider);

    // Run startup actions — same 'full' entry-point default as the SQL Server path
    const startupUser = ResolveServerPrincipal('PostgreSQL startup') ?? undefined;
    const pgStartupMode = ResolveStartupMode({ configValue: configInfo.startup?.mode, defaultMode: 'full' });
    await StartupManagerImport.Instance.Startup(false, startupUser, provider, { mode: pgStartupMode.mode, cacheManagerConfig, warmupLeaseMs });
    configureRLSEnforcementOnServerProvider(provider);
    armRLSStampingCensusOnServerProvider(provider);
    auditUnscopedProtectedQueriesAtStartup(provider);
    await ServerPoolVerification.Verify({ Provider: provider, Pool: pgPool, Purpose: 'ReadWrite' }, configInfo.rlsEnforcement);
    await VerifyReadOnlyPools(dataSources);
    await LoadEntityActionEngineAtStartup(UserCache.Instance.GetSystemUser(), provider);
    void ProbeRecordAccessGrantDriftAtStartup(provider, startupUser);

    // Both provider sources have now had their turn — config/env at module load, metadata via
    // AuthProviderEngine's startup hook — so "no providers at all" is finally a meaningful check.
    validateAuthProvidersRegistered();
    validateProvisioningPrincipals();

    // Monkey-patch SQLServerDataProvider.ExecuteSQLWithPool to support PostgreSQL
    // Generated resolvers call this static method with bracket-quoted SQL.
    // When the pool is our PG-compat wrapper, translate and execute via pg.Pool.
    const origExecuteSQLWithPool = SQLServerDataProvider.ExecuteSQLWithPool;
    SQLServerDataProvider.ExecuteSQLWithPool = async function(
      pool: sql.ConnectionPool, query: string, parameters?: unknown[], contextUser?: import('@memberjunction/core').UserInfo
    ): Promise<unknown[]> {
      const poolAny = pool as unknown as Record<string, unknown>;
      if (poolAny._pgPool) {
        // Translate SQL Server bracket syntax to PostgreSQL double-quote syntax
        const pgQuery = TranslateBracketsToPG(query);
        const globalProvider = Metadata.Provider; // global-provider-ok: static ExecuteSQLWithPool PG bridge delegates to active PG provider when RLS stamping is enabled
        if (globalProvider instanceof PostgreSQLDataProvider && globalProvider.EnableRLSSessionStamping) {
          return await globalProvider.ExecuteSQL(
            pgQuery,
            parameters,
            { description: 'ExecuteSQLWithPool(PG)' },
            contextUser
          );
        }
        const thePgPool = poolAny._pgPool as import('pg').Pool;
        const startTime = performance.now();
        try {
          const result = await thePgPool.query(pgQuery);
          if (!IsDiagnosticCaptureSuppressed() && GenericDatabaseProvider.HasSqlObservers()) {
            GenericDatabaseProvider.NotifySqlObservers({
              ts: Date.now(),
              sql: pgQuery,
              parameterSummaries: SummarizeSqlParameters(parameters),
              durationMs: performance.now() - startTime,
              rowCount: result.rows?.length ?? 0,
              isMutation: false,
              description: 'ExecuteSQLWithPool(PG)',
              diagnosticContext: GetDiagnosticContext(),
            });
          }
          return result.rows;
        } catch (err) {
          if (!IsDiagnosticCaptureSuppressed() && GenericDatabaseProvider.HasSqlObservers()) {
            GenericDatabaseProvider.NotifySqlObservers({
              ts: Date.now(),
              sql: pgQuery,
              parameterSummaries: SummarizeSqlParameters(parameters),
              durationMs: performance.now() - startTime,
              rowCount: 0,
              isMutation: false,
              errorMessage: err instanceof Error ? err.message : String(err),
              description: 'ExecuteSQLWithPool(PG)',
              diagnosticContext: GetDiagnosticContext(),
            });
          }
          throw err;
        }
      }
      return origExecuteSQLWithPool.call(this, pool, query, parameters, contextUser);
    };

    // Set up CodeGen-credentialed provider + in-process CodeGen runner for RSU (PostgreSQL).
    // Without this, RuntimeSchemaManager has no injected runner and falls back to spawning a
    // child-process CodeGen. On Postgres that child path is slow, its output is buffered (so
    // progress is unobservable), and a non-responding advancedGen AI pass hangs it indefinitely
    // — which leaves association/junction CRUD functions un-regenerated and blocks the sync.
    // Running in-process keeps CodeGen inside the MJAPI event loop where it is observable and
    // bounded by advanced_generation's per-call timeout + circuit breaker. Mirrors the SQL
    // Server path below (the runner is required for BOTH platforms).
    if (schemaCredentials) {
      try {
        // CodeGen and DDL work runs long statements across every entity, so this pool gets the
        // long CodeGen timeout rather than the API one, as the SQL Server CodeGen pool does.
        const codegenPgConnectionConfig = BuildPostgreSQLConnectionConfig(
          { ...pgEndpoint, ...schemaCredentials },
          configInfo.databaseSettings,
          'codegen',
        );
        const codegenPgPool = new pg.default.Pool({ ...ToPGPoolConfig(codegenPgConnectionConfig), types: MJPostgresTypes });
        codegenPgPool.on('error', (err) => console.error('[PostgreSQL CodeGen pool] Idle connection error (connection evicted):', err.message));
        const codegenTestClient = await codegenPgPool.connect();
        await codegenTestClient.query('SELECT 1');
        codegenTestClient.release();

        // Adopt the already-loaded global Metadata.Provider catalog (ignoreExistingMetadata = false)
        // so boot does not pay a second full metadata load. The refresh interval stays non-zero on
        // PostgreSQL on purpose: PostgreSQLDataProvider.AllowRefresh is `CheckRefreshIntervalSeconds > 0`,
        // so an interval of 0 would make every later codegenPgProvider.Refresh() — the one RSU CodeGen
        // issues after DDL — return without reloading, leaving this provider frozen at the boot catalog.
        // (SQL Server's AllowRefresh is independent of the interval, so its codegen provider can use 0.)
        const codegenPgConfigData = new PostgreSQLProviderConfigData(
          codegenPgConnectionConfig,
          mj_core_schema,
          cacheRefreshInterval / 1000, // ms → seconds
          undefined,
          undefined,
          false,
        );
        const codegenPgProvider = new PostgreSQLDataProvider();
        // Shares codegenPgPool (the CodeGen connection below uses it too) rather than opening a second
        // CodeGen-sized pool. Still separate from the global API provider's pool.
        if (!(await codegenPgProvider.ConfigWithSharedPool(codegenPgConfigData, codegenPgPool))) {
          throw new Error('PostgreSQL CodeGen provider configuration failed; see the error logged above.');
        }
        RuntimeSchemaManager.Instance.SetDDLProvider(codegenPgProvider);
        startupLog.LogIf('verbose', 'RSU DDL provider initialized with CodeGen credentials (PostgreSQL).');

        // Set up in-process CodeGen runner for RSU
        try {
          const { RunCodeGenBase, PostgreSQLCodeGenConnection } = await import('@memberjunction/codegen-lib');

          const codegenConnection = new PostgreSQLCodeGenConnection(codegenPgPool);
          const codegenCurrentUser = ResolveServerPrincipal('RSU CodeGen (PostgreSQL)');
          if (!codegenCurrentUser) {
            throw new Error('no active system user or Owner to run in-process CodeGen as');
          }

          const codegenDataSource = {
            provider: codegenPgProvider,
            connection: codegenConnection,
            currentUser: codegenCurrentUser,
            connectionInfo: `${pgHost}:${pgPort}/${pgDatabase} (CodeGen)`,
          };

          const runObject = MJGlobal.Instance.ClassFactory.CreateInstance(RunCodeGenBase) as InstanceType<typeof RunCodeGenBase>;

          const rsuWorkDir = process.env.RSU_WORK_DIR || process.cwd();
          RuntimeSchemaManager.Instance.SetCodeGenRunner({
            RunInProcess: (skipDB) => runObject.RunInProcess(codegenDataSource, skipDB, rsuWorkDir),
          });
          startupLog.LogIf('verbose', 'RSU in-process CodeGen runner initialized (PostgreSQL).');

          // Inject CodeGen output paths for targeted git staging
          const { initializeConfig, ResolveAdditionalSchemaInfoPath } = await import('@memberjunction/codegen-lib');
          const cgConfig = initializeConfig(rsuWorkDir);
          const outputPaths = (cgConfig.output ?? []).map((o: { directory: string }) => o.directory);
          RuntimeSchemaManager.Instance.SetCodeGenOutputPaths(outputPaths);
          startupLog.LogIf('verbose', `RSU CodeGen output paths: ${outputPaths.length} directories configured.`);

          // Point RSU's soft PK/FK writer at the SAME file CodeGen reads (mj.config.cjs
          // `additionalSchemaInfo`), or RSU writes soft PKs to its own default path while
          // CodeGen reads a different one and skips integration tables with "No primary key found".
          // Inject the ABSOLUTE path CodeGen resolves (env override, else relative to the mj.config
          // file's directory) so RSU, the resolvers and CodeGen agree whatever their cwd (#5858).
          const resolvedSchemaInfoPath = ResolveAdditionalSchemaInfoPath();
          if (resolvedSchemaInfoPath) {
            RuntimeSchemaManager.Instance.SetAdditionalSchemaInfoPath(resolvedSchemaInfoPath);
            startupLog.LogIf('verbose', `RSU additionalSchemaInfo path: ${resolvedSchemaInfoPath}`);
          } else if (RuntimeSchemaManager.Instance.IsEnabled) {
            // U5 — boot-time assert: RSU is enabled but CodeGen has NO additionalSchemaInfo path
            // configured, so RSU's soft-PK/FK writes land in a file CodeGen never reads. Every
            // resolved soft PK would be silently lost ("No primary key found" per table). LOUD,
            // named, and actionable — grep for RSU_ADDITIONAL_SCHEMA_INFO_DIVERGENCE.
            console.error(
              `[RSU_ADDITIONAL_SCHEMA_INFO_DIVERGENCE] Runtime Schema Update is ENABLED but mj.config.cjs has no ` +
              `'additionalSchemaInfo' setting (and RSU_ADDITIONAL_SCHEMA_INFO_PATH is unset) — RSU writes soft PK/FK definitions to '${RuntimeSchemaManager.Instance.AdditionalSchemaInfoPath}' ` +
              `while CodeGen reads none, so resolved soft primary keys will be silently LOST at codegen time. ` +
              `Set 'additionalSchemaInfo' in mj.config.cjs to the same file so the write path and read path agree.`
            );
          }
        } catch (codegenErr) {
          console.warn(`RSU in-process CodeGen runner setup failed (will fall back to child process): ${(codegenErr as Error).message}`);
        }
      } catch (err) {
        console.warn(`RSU DDL provider setup failed (PostgreSQL; RSU will fall back to default provider): ${(err as Error).message}`);
      }
    }

    startupLog.BeginPhase(ENTITY_METADATA_CHECK_PHASE);
    const pgEntityCount = AssertEntityMetadataLoaded(Metadata.Provider, `PostgreSQL ${pgHost}:${pgPort}/${pgDatabase}`); // global-provider-ok: bootstrap
    startupLog.LogIf('verbose', `Data Source has been initialized. ${pgEntityCount} entities loaded.`);
    startupLog.SetDatabaseInfo('PostgreSQL', `${pgHost}:${pgPort}/${pgDatabase}`, pgEntityCount);
  } else {
    // ─── SQL Server Path (existing behavior) ───────────────────────
    startupLog.LogIf('verbose', 'Database type: SQL Server');
    let tPhase = startupLog.BeginPhase('Connecting to database');
    const pool = new sql.ConnectionPool(createMSSQLConfig());

    // Handle connection-level errors from dead/stale connections in the pool.
    // Without this handler, when Azure drops idle TCP connections, the pool silently
    // hands out dead connections that throw "Final state" errors on next use.
    pool.on('error', (err) => {
      console.error('[ConnectionPool] Pool-level connection error (stale connection evicted):', err.message);
    });

    await pool.connect();
    lap('DB Pool Connect', tPhase);
    tPhase = startupLog.BeginPhase('Loading metadata + providers');

    dataSources.push(new DataSourceInfo({dataSource: pool, type: 'Read-Write', host: dbHost, port: dbPort, database: dbDatabase, userName: dbUsername}));

    // Establish a second read-only connection to the database if dbReadOnlyUsername and dbReadOnlyPassword exist
    if (configInfo.dbReadOnlyUsername && configInfo.dbReadOnlyPassword) {
      const readOnlyConfig = CreateReadOnlyMSSQLConfig(
        configInfo.dbReadOnlyUsername,
        configInfo.dbReadOnlyPassword,
        configInfo.databaseSettings.connectionPool?.readOnlyValidation,
      );
      const readOnlyPool = new sql.ConnectionPool(readOnlyConfig);

      readOnlyPool.on('error', (err) => {
        console.error('[ConnectionPool] Read-only pool connection error (stale connection evicted):', err.message);
      });

      await readOnlyPool.connect();

      dataSources.push(new DataSourceInfo({dataSource: readOnlyPool, type: 'Read-Only', host: dbHost, port: dbPort, database: dbDatabase, userName: configInfo.dbReadOnlyUsername}));
      startupLog.LogIf('verbose', 'Read-only Connection Pool has been initialized.');
    }

    // cacheRefreshInterval is configured in ms; checkRefreshIntervalSeconds declares seconds — see providerConfigUnits.ts
    const config = new SQLServerProviderConfigData(pool, mj_core_schema, MetadataCacheRefreshIntervalSeconds(cacheRefreshInterval));
    config.LocalStorageProvider = effectiveStorageProvider;
    config.ConcurrencyCheck = configInfo.databaseSettings?.concurrencyCheck ?? 'off';
    config.DeltaUpdates = configInfo.databaseSettings?.deltaUpdates ?? true;
    config.LoadQueryMetadata = configInfo.databaseSettings?.loadQueryMetadata ?? false;
    config.RLSEnforcementRolloutConfig = {
      Mode: configInfo.rlsEnforcement?.mode ?? 'sensitive',
      EntityOverrides: configInfo.rlsEnforcement?.entityOverrides,
      AllowBootstrapEntities: configInfo.rlsEnforcement?.allowBootstrapEntities ?? false,
    };
    // MJAPI is a long-running server, so entry-point default is 'full' engine pre-warm;
    // MJ_STARTUP_MODE / mj.config.cjs startup.mode can override per the shared precedence chain
    const startupMode = ResolveStartupMode({ configValue: configInfo.startup?.mode, defaultMode: 'full' });
    await setupSQLServerClient(config, { mode: startupMode.mode, cacheManagerConfig, warmupLeaseMs });
    const installedSqlServerProvider = Metadata.Provider; // global-provider-ok: bootstrap arms optional CI RLS stamping census on the single installed global provider
    if (installedSqlServerProvider instanceof GenericDatabaseProvider) {
      configureRLSEnforcementOnServerProvider(installedSqlServerProvider);
      armRLSStampingCensusOnServerProvider(installedSqlServerProvider);
      auditUnscopedProtectedQueriesAtStartup(installedSqlServerProvider);
      await ServerPoolVerification.Verify({ Provider: installedSqlServerProvider, Pool: pool, Purpose: 'ReadWrite' }, configInfo.rlsEnforcement);
      await VerifyReadOnlyPools(dataSources);
      await LoadEntityActionEngineAtStartup(UserCache.Instance.GetSystemUser(), installedSqlServerProvider);
      void ProbeRecordAccessGrantDriftAtStartup(installedSqlServerProvider, ResolveServerPrincipal('SQL Server grant drift probe'));
    }

    // See the note on the PostgreSQL path above: this is the first point at which both the
    // config/env providers and the metadata catalog have been registered.
    validateAuthProvidersRegistered();
    validateProvisioningPrincipals();
    lap('Metadata + Provider Setup', tPhase);
    startupLog.BeginPhase(ENTITY_METADATA_CHECK_PHASE);
    const entityCount = AssertEntityMetadataLoaded(Metadata.Provider, `SQL Server ${dbHost}:${dbPort}/${dbDatabase}`); // global-provider-ok: bootstrap
    startupLog.BeginPhase('Initializing data provider');
    startupLog.LogIf('verbose', `Data Source has been initialized. ${entityCount} entities loaded.`);
    startupLog.SetDatabaseInfo('SQL Server', `${dbHost}:${dbPort}/${dbDatabase}`, entityCount);

    // Set up CodeGen-credentialed provider for RSU DDL operations (CREATE TABLE, CREATE SCHEMA, etc.)
    if (schemaCredentials) {
      try {
        const codegenPool = new sql.ConnectionPool({
          ...createMSSQLConfig(),
          user: schemaCredentials.User,
          password: schemaCredentials.Password,
          // CodeGen's metadata management ("manage entity fields", schema refresh) runs
          // long-running queries across ALL entities. The default API requestTimeout (30s)
          // is far too short at scale — e.g. a large integration Create-Tables pushing the
          // schema to 400+ entities times out mid-refresh and leaves entity-field metadata
          // only partially applied. This pool is used ONLY for CodeGen/DDL (never to serve
          // API requests), so a generous timeout is safe. Mirrors MJCLI's baseline connection.
          requestTimeout: 600000,
        });
        codegenPool.on('error', (err) => {
          console.error('[ConnectionPool] CodeGen pool connection error:', err.message);
        });
        await codegenPool.connect();

        // Adopt the already-loaded global Metadata.Provider catalog (ignoreExistingMetadata = false)
        // and disable a duplicate background refresh timer (0): avoids a second full metadata load
        // on boot while explicit codegenProvider.Refresh() after DDL still reloads from the DB
        // (SQLServerDataProvider.AllowRefresh does not depend on the interval; PostgreSQL's does — see above).
        const codegenConfig = new SQLServerProviderConfigData(
          codegenPool,
          mj_core_schema,
          0,
          undefined,
          undefined,
          false,
        );
        const codegenProvider = new SQLServerDataProvider();
        await codegenProvider.Config(codegenConfig);
        RuntimeSchemaManager.Instance.SetDDLProvider(codegenProvider);
        startupLog.LogIf('verbose', 'RSU DDL provider initialized with CodeGen credentials.');

        // Set up in-process CodeGen runner for RSU
        try {
          const { RunCodeGenBase, SQLServerCodeGenConnection } = await import('@memberjunction/codegen-lib');

          const codegenConnection = new SQLServerCodeGenConnection(codegenPool);
          const codegenCurrentUser = ResolveServerPrincipal('RSU CodeGen (SQL Server)');
          if (!codegenCurrentUser) {
            throw new Error('no active system user or Owner to run in-process CodeGen as');
          }

          const codegenDataSource = {
            provider: codegenProvider,
            connection: codegenConnection,
            currentUser: codegenCurrentUser,
            connectionInfo: `${configInfo.dbHost}:${configInfo.dbPort}/${configInfo.dbDatabase} (CodeGen)`,
          };

          const runObject = MJGlobal.Instance.ClassFactory.CreateInstance(RunCodeGenBase) as InstanceType<typeof RunCodeGenBase>;

          const rsuWorkDir = process.env.RSU_WORK_DIR || process.cwd();
          RuntimeSchemaManager.Instance.SetCodeGenRunner({
            RunInProcess: (skipDB) => runObject.RunInProcess(codegenDataSource, skipDB, rsuWorkDir),
          });
          startupLog.LogIf('verbose', 'RSU in-process CodeGen runner initialized.');

          // Inject CodeGen output paths for targeted git staging
          const { initializeConfig, ResolveAdditionalSchemaInfoPath } = await import('@memberjunction/codegen-lib');
          const codegenConfig = initializeConfig(rsuWorkDir);
          const outputPaths = (codegenConfig.output ?? []).map((o: { directory: string }) => o.directory);
          RuntimeSchemaManager.Instance.SetCodeGenOutputPaths(outputPaths);
          startupLog.LogIf('verbose', `RSU CodeGen output paths: ${outputPaths.length} directories configured.`);

          // Point RSU's soft PK/FK writer at the SAME file CodeGen reads (mj.config.cjs
          // `additionalSchemaInfo`). Without this, RSU writes soft PKs to its own default
          // path while CodeGen reads a different one and skips every integration table
          // with "No primary key found".
          // Inject the ABSOLUTE path CodeGen resolves (env override, else relative to the mj.config
          // file's directory) so RSU, the resolvers and CodeGen agree whatever their cwd (#5858).
          const resolvedSchemaInfoPath = ResolveAdditionalSchemaInfoPath();
          if (resolvedSchemaInfoPath) {
            RuntimeSchemaManager.Instance.SetAdditionalSchemaInfoPath(resolvedSchemaInfoPath);
            startupLog.LogIf('verbose', `RSU additionalSchemaInfo path: ${resolvedSchemaInfoPath}`);
          } else if (RuntimeSchemaManager.Instance.IsEnabled) {
            // U5 — boot-time assert: write path ≠ read path (see the PostgreSQL branch for detail).
            console.error(
              `[RSU_ADDITIONAL_SCHEMA_INFO_DIVERGENCE] Runtime Schema Update is ENABLED but mj.config.cjs has no ` +
              `'additionalSchemaInfo' setting (and RSU_ADDITIONAL_SCHEMA_INFO_PATH is unset) — RSU writes soft PK/FK definitions to '${RuntimeSchemaManager.Instance.AdditionalSchemaInfoPath}' ` +
              `while CodeGen reads none, so resolved soft primary keys will be silently LOST at codegen time. ` +
              `Set 'additionalSchemaInfo' in mj.config.cjs to the same file so the write path and read path agree.`
            );
          }
        } catch (codegenErr) {
          console.warn(`RSU in-process CodeGen runner setup failed (will fall back to child process): ${(codegenErr as Error).message}`);
        }
      } catch (err) {
        console.warn(`RSU DDL provider setup failed (RSU will fall back to default provider): ${(err as Error).message}`);
      }
    }
  }

  ArtifactCollaborationServer.Instance.SetDataSources(dataSources);

  // Register the post-sync custom-column promotion hook (gaps.md §2). Safe to call regardless of
  // RSU config: the hook self-gates on captured overflow data and uses RSU only at fire time.
  try {
    registerIntegrationCustomColumnPromoter();
  } catch (err) {
    console.warn(`Custom-column promoter registration failed (post-sync promotion disabled): ${(err as Error).message}`);
  }

  let tServe = startupLog.BeginPhase('Initializing services');

  // Store queryDialects config in GlobalObjectStore so MJQueryEntityServer can
  // read it without a circular dependency on MJServer
  if (configInfo.queryDialects) {
    MJGlobal.Instance.GetGlobalObjectStore()['queryDialects'] = configInfo.queryDialects;
  }

  // Register optional Tier 2 (`MjConfig`) execution limits with LimitsConfigResolver
  LimitsConfigResolver.Instance.RegisterMjConfigLimits(configInfo.limits ?? null);

  // Initialize server telemetry based on config
  const tm = TelemetryManager.Instance;
  if (configInfo.telemetry?.enabled) {
    tm.SetEnabled(true);
    if (configInfo.telemetry?.level) {
      tm.UpdateSettings({ level: configInfo.telemetry.level as TelemetryLevel });
    }
    startupLog.LogIf('verbose', `Server telemetry enabled with level: ${configInfo.telemetry.level || 'standard'}`);
  } else {
    tm.SetEnabled(false);
    startupLog.LogIf('verbose', 'Server telemetry disabled');
  }

  // The database provider already initialized LocalCacheManager from inside its own Config(), with
  // no settings — this call is what makes `cacheSettings` take effect (Initialize merges a config
  // handed to it later). Unconditional on purpose: the guard that used to sit here
  // skipped exactly the case that needed it.
  await LocalCacheManager.Instance.Initialize(Metadata.Provider.LocalStorageProvider, cacheManagerConfig); // global-provider-ok: bootstrap
  // The derived per-entry ceiling, so the boot log says what the largest cacheable entry actually is.
  startupLog.LogIf('verbose', `LocalCacheManager: largest cacheable entry ${Math.floor(LocalCacheManager.Instance.MaxEntrySizeBytes / 1024 / 1024)} MB (maxEntryPercentOfCache: ${configInfo.cacheSettings?.maxEntryPercentOfCache ?? 'auto'})`);
  const engineSweepMs = StartEngineSweeper(configInfo.cacheSettings);
  startupLog.LogIf('verbose', engineSweepMs > 0 ? `Engine/database sweep every ${engineSweepMs / 1000}s` : 'Engine/database sweep disabled');
  const userCacheCheckMs = StartUserCacheChecks(configInfo.cacheSettings);
  startupLog.LogIf('verbose', userCacheCheckMs > 0 ? `User cache staleness check every ${userCacheCheckMs / 1000}s` : 'User cache staleness check disabled');
  // Costs nothing unless a metadata entity declares TrustServerCacheCompletely = false.
  const metadataSweepMs = StartMetadataSweep(configInfo.cacheSettings, () => (Metadata.Provider instanceof ProviderBase ? Metadata.Provider : undefined)); // global-provider-ok: bootstrap (this process's one provider)
  startupLog.LogIf('verbose', metadataSweepMs > 0 ? `Metadata/database sweep every ${metadataSweepMs / 1000}s (only for entities declaring drift)` : 'Metadata/database sweep disabled');

  // Initialize APIKeyEngine singleton — reads apiKeyGeneration from mj.config.cjs automatically
  // This must happen before any request handler calls GetAPIKeyEngine()
  GetAPIKeyEngine();

  // Actions that run caller-supplied SQL (Run Ad-hoc Query) run only on the read-only login, with
  // ExecuteAdhocQuery's table check and timeout limit.
  ActionEngineServer.Instance.SetReadOnlyProviderFactory(() => CreateReadOnlyProvider(dataSources));
  ActionEngineServer.Instance.SetAdhocSQLAuthorizer(CreateAdhocSQLAuthorizer(configInfo.databaseSettings.requestTimeout));
  RegisterAudienceActionHostBindings();
  InitializeConversationDetailWritePermissionProviders();

  setupComplete$.next(true);
  raiseEvent('setupComplete', dataSources, null,  this);

  /******TEST HARNESS FOR CHANGE DETECTION */
  /******TEST HARNESS FOR CHANGE DETECTION */
  // const cd = ExternalChangeDetectorEngine.Instance;
  // await cd.Config(false, UserCache.Users[0]);

  // // don't wait for this, just run it and show in console whenever done.
  // cd.DetectChangesForAllEligibleEntities().then(result => {
  //   console.log(result)
  //   cd.ReplayChanges(result.Changes).then(replayResult => {
  //     console.log(replayResult)
  //   });
  // });
  /******TEST HARNESS FOR CHANGE DETECTION */
  /******TEST HARNESS FOR CHANGE DETECTION */

  lap('Telemetry + Cache + APIKey Init', tServe);
  tServe = startupLog.BeginPhase('Discovering resolvers');

  const dynamicModules = await ImportResolverModules(paths, isWindows, 'Error loading dynamic module');
  const resolvers = dynamicModules.flatMap((module) =>
    Object.values(module).filter((value) => typeof value === 'function')
  ) as BuildSchemaOptions['resolvers'];

  // ─── Discover all server middleware via ClassFactory ─────────────────────
  const allRegistrations = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseServerMiddleware);

  // Deduplicate by key (same key -> highest priority wins).
  // This is the replacement mechanism: if BCSaaS registers with the same
  // key as MJ's built-in tenant filter, ClassFactory's priority system
  // ensures only the higher-priority one is used.
  const uniqueKeys = new Set(
      allRegistrations.map(r => r.Key?.trim().toLowerCase()).filter((k): k is string => k != null)
  );

  const winnerRegistrations: typeof allRegistrations = [];
  for (const key of uniqueKeys) {
      const winner = MJGlobal.Instance.ClassFactory.GetRegistration(BaseServerMiddleware, key);
      if (winner) winnerRegistrations.push(winner);
  }

  // Instantiate and filter by Enabled
  const middlewares: BaseServerMiddleware[] = [];
  for (const reg of winnerRegistrations) {
      const MwClass = reg.SubClass as new () => BaseServerMiddleware;
      const mw = new MwClass();
      if (mw.Enabled) {
          middlewares.push(mw);
      }
  }

  // Initialize all middleware
  const middlewareContext: ServerMiddlewareContext = { ApiRoute: (subpath, options) => ApiRoute(subpath, options) };
  for (const mw of middlewares) {
      await mw.Initialize(middlewareContext);
      startupLog.LogIf('verbose', `  [Middleware] ${mw.Label}`);
  }

  // Collect middleware contributions for each pipeline stage
  const mwPreAuth: RequestHandler[] = [];
  const mwPostAuth: RequestHandler[] = [];
  const mwPostRoute: (RequestHandler | ErrorRequestHandler)[] = [];
  const mwApolloPlugins: ApolloServerPlugin[] = [];
  const mwSchemaTransformers: ((schema: GraphQLSchema) => GraphQLSchema)[] = [];
  const mwResolverPaths: string[] = [];

  for (const mw of middlewares) {
      mwPreAuth.push(...mw.GetPreAuthMiddleware());
      mwPostAuth.push(...mw.GetPostAuthMiddleware());
      mwPostRoute.push(...mw.GetPostRouteMiddleware());
      mwApolloPlugins.push(...mw.GetApolloPlugins());
      mwSchemaTransformers.push(...mw.GetSchemaTransformers());
      mwResolverPaths.push(...mw.GetResolverPaths());

      // Express app configuration escape hatch
      if (mw.ConfigureExpressApp) {
          await mw.ConfigureExpressApp(app, middlewareContext);
      }

      // Extract hook methods and register in the global hook store
      // (ProviderBase/BaseEntity will read these via GetDataHooks())
      RegisterDataHook('PreRunView', mw.PreRunView.bind(mw));
      RegisterDataHook('PostRunView', mw.PostRunView.bind(mw));
      RegisterDataHook('PreSave', mw.PreSave.bind(mw));
      RegisterDataHook('PreDelete', mw.PreDelete.bind(mw));
  }
  RegisterArtifactPostRunViewProtectedEntities();
  EnsureImpersonationDataHooksRegistered();
  RegisterServerArtifactFileBytesLoader();
  // The restricted-field check runs in MJCoreEntitiesServer, which reads no config of its own.
  SetRestrictedFieldClassifierDecisionMode(configInfo.decisions?.restrictedFieldClassifier);
  SetTagMatchDecisionMode(configInfo.decisions?.tagMatch);
  // Who answers Human steps that name no provider, and agents' questions (`humanTasks.defaultProvider`).
  // App packages are loaded before serve(), so a configured provider is already registered here.
  HumanTaskProviderDefaults.Instance.Configure(configInfo.humanTasks?.defaultProvider);

  // ─── Resolve middleware-contributed resolver paths and merge into resolvers ───
  let allResolvers = resolvers;
  if (mwResolverPaths.length > 0) {
      const mwGlobs = mwResolverPaths.flatMap((p) => (isWindows ? p.replace(/\\/g, '/') : p));
      const mwResolverFiles = fg.globSync(mwGlobs);
      if (mwResolverFiles.length > 0) {
          const mwModules = await ImportResolverModules(mwResolverFiles, isWindows, 'Error loading middleware resolver');
          const mwResolvers = mwModules.flatMap((module) =>
              Object.values(module).filter((value) => typeof value === 'function')
          );
          allResolvers = [...resolvers, ...mwResolvers] as BuildSchemaOptions['resolvers'];
          startupLog.LogIf('verbose', `  [Middleware Resolvers] Loaded ${mwResolverFiles.length} resolver file(s) from middleware`);
      }
  }

  // Create an explicit PubSub instance so we can reference it outside of resolvers
  // graphql-subscriptions v3 renamed asyncIterator→asyncIterableIterator, but
  // type-graphql still calls asyncIterator. Shim for compatibility.
  const pubSub = new PubSub() as unknown as Record<string, unknown>;
  if (!pubSub.asyncIterator && typeof pubSub.asyncIterableIterator === 'function') {
    pubSub.asyncIterator = pubSub.asyncIterableIterator;
  }
  let activePubSub = pubSub as unknown as PubSubEngine;
  if (sharedCache) {
    const clusterBridge = await AttachRedisClusterPubSub(activePubSub, sharedCache);
    activePubSub = clusterBridge.Engine;
  }
  PubSubManager.Instance.SetPubSubEngine(activePubSub);

  // Server-wide real-time push for newly created `MJ: User Notifications` records: publishes
  // `type: 'notification', action: 'create'` onto `PUSH_STATUS_UPDATES` with `sessionId: '*'`
  // and `ownerUserId: notification.UserID`, reaching every open tab of the recipient user
  // across cluster replicas while StatusUpdatesFilter strictly isolates by authenticated user.
  RegisterUserNotificationPushBridge();

  // Wire the ClientToolRequestManager so BaseAgent can publish client tool requests
  // via the same PubSub infrastructure used for pipeline progress and cache invalidation.
  ClientToolRequestManager.Instance.SetPublishFunction(
    (topic: string, payload: Record<string, unknown>) => PubSubManager.Instance.Publish(topic, payload)
  );

  // §11: fan every integration progress event onto the live GraphQL subscription topic. The emitter
  // (in @memberjunction/integration-progress-artifacts) stays server-agnostic; we inject the publish
  // here so integration runs/refreshes/syncs are subscribable in addition to the durable JSONL
  // artifact + the pollable IntegrationTailRunEvents query.
  IntegrationProgressEmitter.SetPublishHook((manifest, event) =>
    PublishIntegrationProgress({
      RunID: manifest.runID,
      Kind: manifest.runKind,
      CompanyIntegrationID: manifest.companyIntegrationID,
      OwnerUserID: manifest.ownerUserID,
      CompanyIntegrationIDs: manifest.companyIntegrationIDs,
      EventType: event.eventType,
      Seq: event.seq,
      Message: event.message,
      Stage: event.stage,
      Level: event.level,
      Data: event.data,
    })
  );

  // Give Runtime Schema Update runs the same durable, tailable event stream as syncs and connector
  // builds. `IntegrationRunKind` has always had an 'RSU' kind and RUN_KIND_TO_TOPIC has always
  // mapped it to an 'RSU' channel, but nothing published to it — the only live signal was polling
  // RuntimeSchemaUpdateStatus, which reports the current step and keeps no history, and which goes
  // silent entirely across the API restart the pipeline performs on itself. Registered AFTER the
  // publish hook above so the first RSU event also reaches live subscribers.
  RegisterRSUProgressBridge();

  ConfigureColumnarMemo(configInfo.cacheSettings?.columnarMemoMB);
  MetadataDatasetMemo.Instance.Configure(configInfo.cacheSettings?.metadataDatasetMemoMB);

  // Hand the resolver its allowlist before anything can publish. It cannot read configInfo itself:
  // config.ts loads and validates at module scope, so importing it there would pull full config
  // validation into every import chain that touches the resolver, unit tests included.
  ConfigureRecordDataBroadcast(configInfo.cacheSettings?.recordDataBroadcastEntities);
  const broadcastConfig = { ...configInfo.cacheSettings?.broadcast };
  if (sharedCache && (!broadcastConfig.provider || broadcastConfig.provider === 'RedisStream')) {
    broadcastConfig.provider = 'RedisStream';
  }
  const broadcastProvider = CacheInvalidationBroadcastManager.Instance.Configure(broadcastConfig);
  if (sharedCache && broadcastProvider instanceof RedisStreamBroadcastProvider) {
    await broadcastProvider.BindTransport(sharedCache);
    broadcastProvider.SetLocalPubSubDeliverer((sequencedPayload) => {
      if (PubSubManager.Instance.PubSubEngine) {
        void PubSubManager.Instance.PubSubEngine.publish(CACHE_INVALIDATION_TOPIC, sequencedPayload);
      }
    });
  }

  // Global listener: broadcast CACHE_INVALIDATION to all browser clients whenever
  // ANY BaseEntity save/delete occurs on this server — regardless of whether it
  // originated from a GraphQL mutation or internal server-side code (agents, actions,
  // task orchestrator, etc.).  This closes the gap where server-internal saves were
  // invisible to browser BaseEngine caches.
  MJGlobal.Instance.GetEventListener(false).subscribe((event) => {
    if (event.event === MJEventType.ComponentEvent && event.eventCode === BaseEntity.BaseEventCode) {
      const beEvent = event.args as BaseEntityEvent;
      if (beEvent.type === 'save' || beEvent.type === 'delete') {
        const entityName = beEvent.baseEntity.EntityInfo.Name;
        if (!CacheInvalidationBroadcastManager.Instance.Provider.ShouldBroadcastEntity(entityName)) {
          return;
        }
        const invalidationPayload = {
          entityName,
          primaryKeyValues: JSON.stringify(beEvent.baseEntity.PrimaryKey.KeyValuePairs),
          action: beEvent.type,
          sourceServerId: MJGlobal.Instance.ProcessUUID,
          timestamp: new Date(),
          originSessionId: ResolveOriginSessionId(beEvent.baseEntity),
          // Opt-in only: this event reaches every connected client unfiltered, and this listener
          // fires for server-internal saves too (agents, actions, orchestrator), which are exactly
          // the ones no browser session asked for.
          recordData:
            beEvent.type === 'save' && MayBroadcastRecordData(entityName, beEvent.baseEntity.EntityInfo)
              // fls-guard: MayBroadcastRecordData refuses entities with restricted fields and Record Changes
              ? JSON.stringify(beEvent.baseEntity.GetAll())
              : undefined,
        };
        PubSubManager.Instance.Publish(CACHE_INVALIDATION_TOPIC, invalidationPayload);
        if (typeof CacheInvalidationBroadcastManager.Instance.Provider?.PublishClusterInvalidation !== 'function') {
          PublishEntityInvalidationToPeers(invalidationPayload);
        }
      }
    }
  });

  lap('Resolver + Middleware Discovery', tServe);
  tServe = startupLog.BeginPhase('Building GraphQL schema');

  // ── Scale-runtime instrumentation (fix #1 profiling) ─────────────────────────
  // Split the previously-monolithic "Schema Build" phase into its three real
  // sub-steps so we can see which one dominates at high entity counts, and capture
  // the type-graphql metadata cardinality (the O(entities×fields) signal). Guarded
  // by MJ_SCHEMA_PROFILE, and emits ONE explicit console line (independent of the
  // startup logger's level, and NOT via EndPhase, so the "schema" summary token and
  // its total math stay clean). No-op in normal deployments.
  const schemaProfile = process.env.MJ_SCHEMA_PROFILE === '1';
  let objectTypeCount = -1, fieldCount = -1;
  if (schemaProfile) {
    try {
      const meta = getMetadataStorage();
      // Read BEFORE buildSchemaSync — buildSchemaSync's internal build() resets these arrays.
      objectTypeCount = meta.objectTypes.length;
      fieldCount = meta.fields.length;
    } catch {
      /* metadata cardinality is best-effort; leave sentinels */
    }
  }

  // Surgical CPU profile of ONLY buildSchemaSync (behind MJ_SCHEMA_CPUPROF=1), so we can see
  // whether the ~66s at scale is uniform per-field work (cache is the only fix) or a patchable
  // hotspot in type-graphql's generator. Deterministic flush (writes before serve continues) —
  // no dependency on --cpu-prof surviving a process kill.
  const cpuProf = process.env.MJ_SCHEMA_CPUPROF === '1';
  let profSession: InspectorSession | undefined;
  if (cpuProf) {
    profSession = new InspectorSession();
    profSession.connect();
    await new Promise<void>((res, rej) => profSession!.post('Profiler.enable', (e) => (e ? rej(e) : res())));
    await new Promise<void>((res, rej) => profSession!.post('Profiler.start', (e) => (e ? rej(e) : res())));
  }

  // Attach the scope-limited-principal guard to every root field marked
  // @RefuseScopeLimitedPrincipals(). Every resolver module is imported by now (MJServer's own,
  // the dynamic paths, and middleware-contributed ones), and buildSchemaSync reads middleware
  // metadata, so this must run here.
  ApplyScopeLimitedPrincipalGuards();
  ApplyImpersonationRefusalGuards();

  const tBuild = performance.now();
  const builtSchema = buildSchemaSync({
    resolvers: allResolvers,
    validate: false,
    scalarsMap: [{ type: Date, scalar: GraphQLTimestamp }],
    emitSchemaFile: process.env.MJ_EMIT_SCHEMA_GQL === '1' && websiteRunFromPackage !== 1,
    pubSub,
  });
  const buildMs = performance.now() - tBuild;

  if (cpuProf && profSession) {
    const profile = await new Promise<unknown>((res, rej) =>
      profSession!.post('Profiler.stop', (e, r) => (e ? rej(e) : res((r as { profile: unknown }).profile)))
    );
    const outPath = join(mkdtempSync(join(tmpdir(), 'mjapi-schema-')), `mjapi_schema_build_${process.pid}.cpuprofile`);
    writeFileSync(outPath, JSON.stringify(profile));
    profSession.disconnect();
    // eslint-disable-next-line no-console
    console.log(`[SCHEMA-CPUPROF] wrote ${outPath} (buildSchemaSync=${buildMs.toFixed(0)}ms)`);
  }

  const tMerge = performance.now();
  let schema = mergeSchemas({
    schemas: [builtSchema],
    typeDefs: [requireSystemUserDirective.typeDefs, publicDirective.typeDefs],
  });
  const mergeMs = performance.now() - tMerge;

  // Verbose-mode-only diagnostic: name custom-resolver args that aren't metadata-bound
  // and aren't @NoLog-marked. No-op in default config (logVariables=false).
  auditResolversForUndecoratedArgs();

  const tTransform = performance.now();
  schema = ApplyRootVariablesLoggingMiddleware(schema);
  schema = ApplyDirectivesToOwnedSchema(schema);

  // Apply middleware-contributed schema transformers (after built-in directive transformers)
  for (const transformer of mwSchemaTransformers) {
    schema = transformer(schema);
  }
  const transformMs = performance.now() - tTransform;

  if (schemaProfile) {
    const typeMapSize = Object.keys(schema.getTypeMap()).length;
    // eslint-disable-next-line no-console
    console.log(
      `[SCHEMA-PROFILE] resolvers=${allResolvers.length} objectTypes=${objectTypeCount} fields=${fieldCount} ` +
      `typeMap=${typeMapSize} | buildSchemaSync=${buildMs.toFixed(0)}ms mergeSchemas=${mergeMs.toFixed(0)}ms ` +
      `transformers=${transformMs.toFixed(0)}ms`
    );
  }

  lap('Schema Build', tServe);
  tServe = startupLog.BeginPhase('Starting HTTP server');

  // The HTTP server was created and bound at the top of Serve (behind the startup gate); the startup
  // gate's upgrade listener is replaced by the router below, which checks readiness itself.
  httpServer.removeAllListeners('upgrade');

  // `noServer` so we own the HTTP `upgrade` routing ourselves (below) and can dispatch by path between
  // the graphql-ws server and the realtime proxy. (In `{ server, path }` mode, ws destroys any socket whose
  // path doesn't match, which would kill the proxy's `/realtime-proxy` upgrades — hence the explicit router.)
  const webSocketServer = CreateGraphQLWebSocketServer();

  // Single upgrade router: the realtime proxy claims its own path first (an authenticated byte-tunnel that
  // lets self-hosted realtime providers — e.g. HuggingFace speech-to-speech — run the shipped client-direct
  // audio topology without the internal endpoint ever being exposed to the browser); everything on the
  // graphql path goes to graphql-ws; anything else is rejected. Until the server is ready, every upgrade is refused (503).
  // Path acceptance (including the bare-root/`/graphql` alias) is centralized in `IsGraphQLWsPath` — see
  // its doc comment for why the alias exists — so this listener and `InstallMediaUpgradeDispatcher`'s
  // telephony-active replacement listener can never disagree on what counts as "the GraphQL path."
  httpServer.on('upgrade', (request, socket, head) => {
    if (RejectUpgradeWhileStarting(startup, socket)) {
      return;
    }
    if (RealtimeProxyServer.Instance.TryHandleUpgrade(request, socket, head as Buffer)) {
      return;
    }
    if (ArtifactCollaborationServer.Instance.TryHandleUpgrade(request, socket, head as Buffer)) {
      return;
    }
    let pathname = graphqlRootPath;
    try {
      pathname = new URL(request.url ?? graphqlRootPath, 'http://internal').pathname;
    } catch {
      /* unparseable — fall through to the graphql-path check, which will reject it */
    }
    if (IsGraphQLWsPath(pathname, graphqlRootPath)) {
      webSocketServer.handleUpgrade(request, socket, head, (ws) => webSocketServer.emit('connection', ws, request));
    } else {
      socket.destroy();
    }
  });

  // graphql-ws's ws integration takes its keepalive as a THIRD POSITIONAL argument to useServer,
  // defaulting to 12_000 when omitted. That default was doing real work here while being invisible
  // at the call site: the server pings every 12s and terminates the socket after an unanswered
  // pong, which is why MJAPI notices a half-open link in ~12-24s while the browser — whose
  // graphql-ws client does nothing on an unanswered pong — noticed nothing at all (MJ #4222).
  // Stated explicitly so the behaviour is visible and tunable, and so the next reader does not
  // conclude from the call site that no server-side heartbeat exists. Value unchanged.
  const WS_SERVER_KEEPALIVE_MS = 12_000;

  // Track per-connection expiry timers and impersonation WS teardown hooks so we can clean them up on close or revocation
  const expiryTimers = new WeakMap<object, ReturnType<typeof setTimeout>>();
  const impersonationWsDisposers = new WeakMap<object, () => void>();

  const serverCleanup = useServer<Record<string, unknown>, { userPayload: UserPayload }>(
    {
      schema,
      // RAII: validate the token once at connection time and cache the result.
      // This prevents re-validating (and re-logging) on every subscription message.
      onConnect: async (ctx) => {
        try {
          // Only coerce a value that's actually present — `String(undefined)` yields the
          // literal string "undefined" (truthy, 9 chars), which slips past getUserPayload's
          // `!token` guard and fails later as 'Invalid token payload' (a full stack-trace log)
          // instead of the quiet, routine 'Missing token' path. A WS client that connects
          // before its auth handshake (extremely common) must land on the quiet path.
          const token = ctx.connectionParams?.Authorization ? String(ctx.connectionParams.Authorization) : '';
          // Carry API keys from connectionParams so API-key / MCP / Node / impersonated Explorer clients can authenticate the socket
          // (validated the same way as the HTTP x-mj-api-key / x-api-key / x-mj-user-api-key headers).
          const systemApiKey = ctx.connectionParams?.['x-mj-api-key'] ? String(ctx.connectionParams['x-mj-api-key']) : undefined;
          const wsUserApiKeyPrimary = ctx.connectionParams?.['x-mj-user-api-key'] ? String(ctx.connectionParams['x-mj-user-api-key']).trim() : '';
          const wsUserApiKeyAlt = ctx.connectionParams?.['x-api-key'] ? String(ctx.connectionParams['x-api-key']).trim() : '';
          if (wsUserApiKeyPrimary && wsUserApiKeyAlt && wsUserApiKeyPrimary !== wsUserApiKeyAlt) {
            throw new Error('Conflicting WebSocket user API key connectionParams');
          }
          const userApiKey = (wsUserApiKeyPrimary || wsUserApiKeyAlt) || undefined;
          const userPayload = await getUserPayload(token, undefined, dataSources, undefined, systemApiKey, userApiKey);

          // Store validated payload on the connection for use in context()
          ctx.extra.userPayload = userPayload;

          // Register active impersonation WebSocket so MJEndUserImpersonation closes it immediately.
          if (userPayload.impersonationSession) {
            const disposeWs = RegisterImpersonationWebSocket(userPayload.impersonationSession.apiKeyId, () => {
              try {
                ctx.extra.socket.close(4403, 'Impersonation session ended');
              } catch {
                // Socket may already be closed; benign
              }
            });
            impersonationWsDisposers.set(ctx, disposeWs);
          }

          // Schedule proactive socket close at token OR expiring API key expiry so the client
          // reconnects (or exits expired impersonation) instead of keeping stale subscriptions open.
          const decoded = token ? jwt.decode(token.replace('Bearer ', '')) : null;
          const jwtExpiresAtMs =
            decoded && typeof decoded !== 'string' && typeof decoded.exp === 'number'
              ? decoded.exp * 1000
              : undefined;
          const credentialExpiresAtMs =
            jwtExpiresAtMs !== undefined && userPayload.apiKeyExpiresAtMs !== undefined
              ? Math.min(jwtExpiresAtMs, userPayload.apiKeyExpiresAtMs)
              : (jwtExpiresAtMs ?? userPayload.apiKeyExpiresAtMs);
          if (credentialExpiresAtMs !== undefined) {
            const msUntilExpiry = credentialExpiresAtMs - Date.now();
            if (msUntilExpiry <= 0) {
              const disposeEarly = impersonationWsDisposers.get(ctx);
              if (disposeEarly) {
                disposeEarly();
                impersonationWsDisposers.delete(ctx);
              }
              return false;
            }
            const timer = setTimeout(() => {
              console.log(`WebSocket credential expiring — closing connection for ${userPayload.email}`);
              // 4403 = Forbidden — retriable in graphql-ws, signals "get a new token"
              // (4401 is reserved as fatal/"Unauthorized" in the graphql-ws protocol)
              try {
                ctx.extra.socket.close(4403, 'Token expired');
              } catch {
                // Socket may already be closed; benign
              }
            }, msUntilExpiry);
            // Prevent the timer from keeping the process alive during shutdown
            timer.unref();
            expiryTimers.set(ctx, timer);
          }

          return true;
        } catch (error: unknown) {
          // Return false instead of throwing — graphql-ws sends 4403 Forbidden
          // (retriable) rather than letting the throw produce 1011 (fatal).
          const msg = error instanceof Error ? error.message : 'Authentication failed';
          console.warn(`WebSocket connection rejected: ${msg}`);
          return false;
        }
      },
      onSubscribe: async (ctx, msg) => {
        return RLSSessionContext.Instance.RunWithUser(ctx.extra.userPayload?.userRecord ?? null, () =>
          RunWithImpersonationSession(ctx.extra.userPayload?.impersonationSession, () =>
            PrepareSubscriptionOperation({
              Schema: schema,
              UserPayload: ctx.extra.userPayload,
              Query: msg.payload.query,
              OperationName: msg.payload.operationName,
              Variables: msg.payload.variables,
              Limits: configInfo.graphqlQueryLimits,
            })
          )
        );
      },
      execute: () => RefuseWebSocketExecute(),
      subscribe: (args) => RunGraphQLOperationWithImpersonationSession(args, subscribe),
      // context() now just reads the already-validated payload — no I/O, no logging
      context: async (ctx) => {
        // No RequestOrigin here: the upgrade request's Origin is not carried onto subscription contexts.
        return { userPayload: ctx.extra.userPayload as UserPayload };
      },
      onClose: (ctx) => {
        // Clear the expiry timer if the connection closes before the token expires
        const timer = expiryTimers.get(ctx);
        if (timer) {
          clearTimeout(timer);
          expiryTimers.delete(ctx);
        }
        const disposeWs = impersonationWsDisposers.get(ctx);
        if (disposeWs) {
          disposeWs();
          impersonationWsDisposers.delete(ctx);
        }
      },
      onError: (_ctx, _message, errors) => {
        // Token expiry errors can't happen anymore (handled in onConnect + timer),
        // so all errors here are genuine and worth logging.
        console.error('WebSocket error:', errors);
      },
    },
    webSocketServer,
    WS_SERVER_KEEPALIVE_MS
  );

  const apolloServer = buildApolloServer(
    { schema },
    { httpServer, serverCleanup },
    mwApolloPlugins.length > 0 ? mwApolloPlugins : undefined
  );
  await apolloServer.start();
  
  // Never advertise the framework (`X-Powered-By: Express`) — the host may have passed its own app.
  app.disable('x-powered-by');

  // Establish request-scoped Server-Timing AsyncLocalStorage context and attach Server-Timing header on response write.
  app.use((_req, res, next) => {
    RunWithServerTiming(() => {
      const originalWriteHead = res.writeHead.bind(res);
      res.writeHead = ((...args: Parameters<typeof res.writeHead>) => {
        if (!res.headersSent) {
          const timingHeader = FormatCurrentServerTimingHeader();
          if (timingHeader) {
            res.setHeader('Server-Timing', timingHeader);
          }
        }
        return originalWriteHead(...args);
      }) as typeof res.writeHead;
      next();
    });
  });

  // Negotiated Brotli (`br`) / gzip compression + content-hash ETag/304 + bounded pre-compressed buffer cache.
  app.use(CreateCompressionAndEtagMiddleware(
    SharedPrecompressedResponseCache, configInfo.responseCompression, ms => RecordServerTiming('compress', ms),
  ));

  // Health check — before every middleware contribution and the auth middleware, so cloud platform
  // probes never generate auth noise. Every core route mounts under MJAPI_BASE_PATH (see apiRoot.ts).
  //
  // The body carries the latest event-loop sample (MJ #5510) so a probe or poller can tell a server
  // that just stalled from one that is fine. It cannot answer DURING a stall — nothing on a blocked
  // loop can — so a timed-out probe is itself the stall signal.
  const eventLoopMonitor = configInfo.eventLoopMonitor.enabled
    ? new EventLoopStallMonitor({
        SampleIntervalMs: configInfo.eventLoopMonitor.sampleIntervalMs,
        WarnThresholdMs: configInfo.eventLoopMonitor.warnThresholdMs,
        GetInFlightWork: describeBackgroundWorkInFlight,
      })
    : null;
  MountHealthcheckRoute(app, eventLoopMonitor);

  // Apply middleware-contributed pre-auth handlers (after compression, before routes)
  for (const mw of mwPreAuth) {
    app.use(mw);
  }

  // ─── Public core routes (unauthenticated, registered BEFORE auth) ─────
  // OAuth callback, eSignature, media, realtime SDP broker, magic-link, widget, realtime verify, engagement beacon — see
  // coreRoutes.ts. New custom routes belong in Server Extensions, never in serve().
  // oauthPublicUrl is the configured public URL, derived as it always was; it is also the magic-link JWT
  // issuer, so it stays untrimmed. Outward links use ApiRoute(…, { absolute: true }) instead.
  const oauthPublicUrl = ConfiguredPublicUrl();
  startupLog.LogIf('verbose', `[OAuth] publicUrl: ${oauthPublicUrl}`);
  const coreAuthenticatedRouters = MountPublicCoreRoutes(app, oauthPublicUrl, startupLog);
  MountEngagementBeaconPublicRoute(app, startupLog, { ResolveContextUser: () => getSystemUser() });

  // ─── Server extensions loader & shared service registry ───────────────────
  const extensionLoader = new ServerExtensionLoader();
  _currentExtensionLoader = extensionLoader;

  const hostRuntimeService: IServerExtensionHostRuntimeService = {
    CreateIsolatedProvider,
    GetSystemUser: () => getSystemUser(),
    ResolvePrincipal: (configuredEmailOrId, subsystemLabel) => ResolveConfiguredPrincipal(configuredEmailOrId, subsystemLabel),
  };
  extensionLoader.Services.RegisterService(SERVER_EXTENSION_CORE_SERVICE_KEYS.HostRuntime, hostRuntimeService);
  if (coreAuthenticatedRouters.MagicLinkService) {
    extensionLoader.Services.RegisterService(
      SERVER_EXTENSION_CORE_SERVICE_KEYS.MagicLink,
      coreAuthenticatedRouters.MagicLinkService,
    );
  }

  // Open App packages publish their extensions; host mj.config.cjs overlays by DriverClass
  // Backwards-compatibility shim: synthesize ServerExtensionConfig entries from legacy configInfo.telephony
  const telephonyExtensionConfigs: ServerExtensionConfig[] = [];
  if (configInfo.telephony?.enabled) {
    // Settings every carrier shares (inbound run-as user, call cap, outbound policy). Each carrier's own block is
    // spread AFTER them, so a carrier can override one explicitly.
    const sharedTelephonySettings: Record<string, unknown> = {
      inboundRunAsUserEmail: configInfo.telephony.inboundRunAsUserEmail,
      maxCallSeconds: configInfo.telephony.maxCallSeconds,
      maxConcurrentCalls: configInfo.telephony.maxConcurrentCalls,
      transferTargets: configInfo.telephony.transferTargets,
      outbound: configInfo.telephony.outbound,
    };
    if (configInfo.telephony.twilio) {
      telephonyExtensionConfigs.push({
        Enabled: true,
        DriverClass: 'TwilioTelephonyExtension',
        RootPath: '/telephony/twilio',
        Phase: 'pre-auth',
        Settings: { ...sharedTelephonySettings, ...configInfo.telephony.twilio },
      });
    }
    if (configInfo.telephony.vonage) {
      telephonyExtensionConfigs.push({
        Enabled: true,
        DriverClass: 'VonageTelephonyExtension',
        RootPath: '/telephony/vonage',
        Phase: 'pre-auth',
        Settings: { ...sharedTelephonySettings, ...configInfo.telephony.vonage },
      });
    }
    if (configInfo.telephony.ringcentral) {
      telephonyExtensionConfigs.push({
        Enabled: true,
        DriverClass: 'RingCentralTelephonyExtension',
        RootPath: '/telephony/ringcentral',
        Phase: 'pre-auth',
        Settings: { ...sharedTelephonySettings, ...configInfo.telephony.ringcentral },
      });
    }
    if (configInfo.telephony.livekitSip) {
      telephonyExtensionConfigs.push({
        Enabled: true,
        DriverClass: 'LiveKitSipExtension',
        RootPath: '/telephony/livekit-sip',
        Phase: 'pre-auth',
        Settings: { ...sharedTelephonySettings, ...configInfo.telephony.livekitSip },
      });
    }
    if (configInfo.telephony.teams?.enabled) {
      telephonyExtensionConfigs.push({
        Enabled: true,
        DriverClass: 'TeamsMeetingsExtension',
        RootPath: '/meetings/teams',
        Phase: 'pre-auth',
        Settings: configInfo.telephony.teams as unknown as Record<string, unknown>,
      });
    }
  }

  const rawHostExtensions = (configInfo.serverExtensions ?? []) as ServerExtensionConfig[];
  const mergedHostExtensions = mergeServerExtensionConfigs(telephonyExtensionConfigs, rawHostExtensions);

  // Open App packages publish their extensions; host mj.config.cjs overlays by DriverClass
  // (and remains the only source for host-only extensions such as Slack/Teams).
  // Every RootPath is relative to MJAPI_BASE_PATH: apiRootPath composes the real mount path, and
  // extraReservedRoots (also relative) must list every core mount in coreRoutes.ts, otherwise an
  // Open App can claim it.
  const extensionConfigs = prepareServerExtensionConfigs(
    mergeServerExtensionConfigs(
      options?.serverExtensions ?? [],
      mergedHostExtensions,
    ),
    {
      onInvalid: (message) => LogError(message),
      onOverlap: (message) => LogStatus(message),
      extraReservedRoots: CoreReservedServerExtensionRoots(),
      apiRootPath: ApiRootPath(),
    },
  );
  for (const cfg of extensionConfigs) {
    LogStatus(`Server extension ${describeServerExtensionMount(cfg)}`);
  }

  // ─── Global CORS (before auth so 401 responses include CORS headers) ─────
  // Without this, the browser blocks 401 responses from the auth middleware
  // because they lack Access-Control-Allow-Origin headers, preventing the
  // client from reading the error code and triggering token refresh.
  // Extensions that declare `OwnsCORS: true` (ServerExtensionConfig) are exempt: the global
  // middleware skips their RootPaths so it neither reflects an origin onto their responses nor
  // answers their preflights — the extension's own OPTIONS handling and origin policy run instead.
  const corsOwnedExtensionRoots = GetCorsOwningServerExtensionRoots(extensionConfigs);
  if (corsOwnedExtensionRoots.length > 0) {
    LogStatus(`Global CORS skips extension-owned roots: ${corsOwnedExtensionRoots.join(', ')}`);
  }
  app.use(CreateGlobalCorsMiddleware(
    configInfo.cors,
    corsOwnedExtensionRoots,
    [ApiRoute('/oauth/connected-accounts'), ApiRoute(ENGAGEMENT_BEACON_MOUNT_PATH)],
    IsLocalDevAuthEnabled,
  ));

  // ─── Pre-auth server extensions (before auth — extensions handle their own auth) ─────
  // Slack uses HMAC signature verification, Teams uses Bot Framework JWT validation.
  // These must be registered before the unified auth middleware so webhook
  // requests aren't rejected for lacking an MJ bearer token.
  if (extensionConfigs.length > 0) {
    await extensionLoader.LoadExtensions(app, extensionConfigs, {
      phase: 'pre-auth',
      httpServer,
      publicUrl: oauthPublicUrl,
      apiRootPath: ApiRootPath(),
    });
  }

  MountExtensionHealthRoute(app, extensionLoader);
  MountAuthCatalogRoute(app, startupLog);
  MountClientVersionPolicyRoute(app, startupLog);

  // ─── Remote Operations central governance + optional isolated external surfaces ─────
  const deploymentHostPort = `${String(configInfo.dbHost ?? '').trim().toLowerCase()}:${String(configInfo.dbPort ?? '').trim()}`;
  const deploymentDbName = String(configInfo.dbDatabase ?? '').trim();
  InstallRemoteOperationServerGovernance({
    RedisProvider: sharedCache,
    ProviderIdentityResolver: (provider) => {
      const cfg = (provider as unknown as { ConfigData?: { DatabaseName?: string; Database?: string } }).ConfigData;
      const providerDb =
        (typeof cfg?.DatabaseName === 'string' && cfg.DatabaseName.trim()) ||
        (typeof cfg?.Database === 'string' && cfg.Database.trim()) ||
        '';
      if (providerDb && deploymentHostPort !== ':') {
        return `${deploymentHostPort}/${providerDb}`;
      }
      if (!providerDb && deploymentHostPort !== ':' && deploymentDbName) {
        return `${deploymentHostPort}/${deploymentDbName}`;
      }
      return undefined;
    },
  });
  MountExternalOpsRESTRoute(app, dataSources, startupLog);
  const extGraphqlPath = configInfo.externalOpsSurface?.graphqlPath || EXTERNAL_OPS_GRAPHQL_MOUNT_PATH;
  const extGraphqlMountPath = ApiRoute(extGraphqlPath);
  if (configInfo.externalOpsSurface?.enabled) {
    const extConfig = configInfo.externalOpsSurface;
    const extAuthMiddleware = CreateExternalOpsAuthMiddleware(dataSources);
    const extGraphqlContext = contextFunction({
      setupComplete$,
      dataSource: extendConnectionPoolWithQuery(dataSources[0].dataSource),
      dataSources,
    });
    const extGraphql = await CreateExternalOpsGraphQLMiddleware({
      ContextFactory: async ({ req }) => extGraphqlContext({ req }),
      Config: {
        GraphQLPath: extGraphqlPath,
        DefaultMaxInputBytes: extConfig.defaultMaxInputBytes,
        AllowedOrigins: extConfig.allowedOrigins,
        EnforceOriginCheck: extConfig.enforceOriginCheck,
        PublicUrl: configInfo.publicUrl,
      },
      Introspection: configInfo.enableIntrospection,
    });
    app.use(extGraphqlMountPath, extAuthMiddleware, ...extGraphql.Middlewares);
    startupLog.LogIf('verbose', `[ExternalOps] Pruned external GraphQL operations surface registered at ${extGraphqlMountPath}`);
  } else {
    // White Hat OPS-GQL-ISOLATION-01: explicitly return 404 before auth & primary GraphQL so
    // `/graphql/ops` and any subpath under it can never fall through into the full internal Apollo schema.
    app.use(extGraphqlMountPath, CreateDisabledExternalOpsHandler('GraphQL'));
    if (extGraphqlPath !== EXTERNAL_OPS_GRAPHQL_MOUNT_PATH) {
      app.use(ApiRoute(EXTERNAL_OPS_GRAPHQL_MOUNT_PATH), CreateDisabledExternalOpsHandler('GraphQL'));
    }
  }

  // ─── Unified auth middleware (replaces both REST authMiddleware and contextFunction auth) ─────
  // Always shown, whatever the log level: a configured map makes logins run as other people's records
  const userEmailMapWarning = DescribeUserEmailMap(userEmailMap);
  if (userEmailMapWarning) {
    console.warn(userEmailMapWarning);
  }
  app.use(CreateUnifiedAuthMiddleware(dataSources, { graphqlRootPath }));
  app.use(CreateImpersonationHttpGuardMiddleware(graphqlRootPath));

  // ─── Post-auth middleware from BaseServerMiddleware plugins ─────
  // Middleware here has access to the authenticated user via req.userPayload.
  // Contributions come from @RegisterClass(BaseServerMiddleware, key) classes
  // (e.g., MJTenantFilterMiddleware for multi-tenancy, BCSaaSMiddleware for org context).
  for (const mw of mwPostAuth) {
    app.use(mw);
  }

  // ─── Authenticated core routes: OAuth status/initiate/exchange, magic-link create, widget resolve-identity ─────
  MountAuthenticatedCoreRoutes(app, coreAuthenticatedRouters, startupLog);

  // ─── Realtime recording shards + terminal signal (authenticated, owner-gated) ─────
  // The browser uploads a client-direct call's recording as Opus shards and a keepalive terminal request;
  // assembly runs off the request path on the scheduler. Needs a SQL provider: the ledger calls procs.
  if (configInfo.realtime?.enabled) {
    if (mountRealtimeRecordingRoutes(app)) {
      startupLog.LogIf('verbose', `[Realtime] Recording routes registered at ${ApiRoute(REALTIME_RECORDING_MOUNT_PATH)}/:agentSessionId/shard/:index and /end`);
    }
  }

  // ─── Post-auth server extensions ──────────────────────────────────────────
  // Extensions declaring Phase: 'post-auth' mount after the unified auth middleware
  // and are protected by JWT authentication by default.
  if (extensionConfigs.length > 0) {
    await extensionLoader.LoadExtensions(app, extensionConfigs, {
      phase: 'post-auth',
      httpServer,
      publicUrl: oauthPublicUrl,
      apiRootPath: ApiRootPath(),
    });
  }

  // Every extension has now had its chance at the request: a preflight under an extension-owned
  // root that none of them answered is refused here, instead of falling through to the GraphQL
  // mount's cors(), which would approve it for every origin.
  if (corsOwnedExtensionRoots.length > 0) {
    app.use(CreateExtensionOwnedPreflightFallback(corsOwnedExtensionRoots));
  }

  // ─── Cross-extension lifecycle hook: OnAllExtensionsMounted ───────────────
  // Called after all extensions across both pre-auth and post-auth phases are mounted.
  // Extensions can wire themselves to services registered by other extensions or core.
  await extensionLoader.NotifyAllExtensionsMounted({
    httpServer,
    publicUrl: oauthPublicUrl,
    apiRootPath: ApiRootPath(),
  });

  // Install the single path-routing WebSocket-upgrade dispatcher AFTER all extensions across both
  // pre-auth and post-auth phases have mounted and registered their media WSS routes. ws 8.x has each
  // {server}-bound WebSocketServer 400 paths it doesn't own, so the GraphQL socket and the telephony
  // media sockets cannot coexist as separate {server} servers — this strips the auto-listeners and
  // routes upgrades by path. No-op when no media routes registered (telephony off).
  InstallMediaUpgradeDispatcher(httpServer, webSocketServer, graphqlRootPath, (req, socket, head) => {
    return (
      RejectUpgradeWhileStarting(startup, socket) ||
      RealtimeProxyServer.Instance.TryHandleUpgrade(req, socket, head) ||
      ArtifactCollaborationServer.Instance.TryHandleUpgrade(req, socket, head)
    );
  });

  // ─── REST API endpoints (auth already handled by unified middleware) ─────
  const restApiConfig = {
    enabled: configInfo.restApiOptions?.enabled ?? false,
    includeEntities: configInfo.restApiOptions?.includeEntities,
    excludeEntities: configInfo.restApiOptions?.excludeEntities,
  };

  if (options?.restApiOptions) {
    Object.assign(restApiConfig, options.restApiOptions);
  }

  if (process.env.MJ_REST_API_ENABLED !== undefined) {
    restApiConfig.enabled = process.env.MJ_REST_API_ENABLED === 'true';
    if (restApiConfig.enabled) {
      // Genuine config override — actionable, surfaced at all levels.
      LogStatus('REST API is enabled via environment variable');
    }
  }
  startupLog.SetRestEnabled(restApiConfig.enabled);

  if (process.env.MJ_REST_API_INCLUDE_ENTITIES) {
    restApiConfig.includeEntities = process.env.MJ_REST_API_INCLUDE_ENTITIES.split(',').map(e => e.trim());
  }

  if (process.env.MJ_REST_API_EXCLUDE_ENTITIES) {
    restApiConfig.excludeEntities = process.env.MJ_REST_API_EXCLUDE_ENTITIES.split(',').map(e => e.trim());
  }

  // No per-route authMiddleware needed — unified auth middleware already ran
  setupRESTEndpoints(app, restApiConfig);

  // ─── GraphQL middleware (contextFunction reads req.userPayload, no re-auth) ─────
  // CreateGraphQLRoute marks this chain's own errors (e.g. a body that is not JSON) so the terminal handler
  // below answers them in Apollo's error shape, with no stack (MJ#4172).
  app.use(
    graphqlRootPath,
    CreateGraphQLRoute(
      cors<cors.CorsRequest>({
        exposedHeaders: ['X-MJ-Cache-Seq', 'X-MJ-Server-ID', 'X-MJ-Trace-ID', 'X-MJ-Diagnostic-Trigger', 'Server-Timing', 'ETag'],
      }),
      // White Hat OPS-GQL-ISOLATION-01: refuse unexpected subpaths (e.g. `/graphql/ops` or `/graphql/<subpath>`)
      // on the primary GraphQL mount so Express prefix-matching can never route subpaths into Apollo,
      // while preserving exact `/graphql` when graphqlRootPath defaults to `/`.
      (req, _res, next) => {
        if (!IsAllowedPrimaryGraphQLSubpath(req.path, graphqlRootPath)) {
          next('router');
          return;
        }
        next();
      },
      BodyParser.json({ limit: '50mb' }),
      // Express 5 leaves req.body as undefined for non-JSON or empty bodies;
      // Apollo Server's expressMiddleware requires req.body to be defined.
      // Also piggyback the latest monotonic cache invalidation sequence and server process ID
      // onto every GraphQL HTTP response so clients can detect and recover missed invalidations.
      (req, res, next) => {
        if (req.body === undefined) req.body = {};
        const broadcastProvider = CacheInvalidationBroadcastManager.Instance.Provider;
        res.setHeader('X-MJ-Cache-Seq', String(broadcastProvider.CurrentSequence));
        res.setHeader('X-MJ-Server-ID', broadcastProvider.ServerProcessID);
        const originalWriteHead = res.writeHead.bind(res);
        res.writeHead = ((...args: Parameters<typeof res.writeHead>) => {
          if (!res.headersSent) {
            res.setHeader('X-MJ-Cache-Seq', String(broadcastProvider.CurrentSequence));
            res.setHeader('X-MJ-Server-ID', broadcastProvider.ServerProcessID);
          }
          return originalWriteHead(...args);
        }) as typeof res.writeHead;
        EnableGraphQLCompressionHits(res, GraphQLReplyIdentity);
        next();
      },
      CreateGraphQLDosBatchMiddleware(),
      expressMiddleware(apolloServer, {
        context: contextFunction({
                                   setupComplete$,
                                   dataSource: extendConnectionPoolWithQuery(dataSources[0].dataSource), // default read-write data source
                                   dataSources // all data source
                                 }),
      })
    )
  );

  // ─── Post-route middleware (error handlers, catch-alls) ─────
  for (const mw of mwPostRoute) {
    app.use(mw);
  }

  // Last, so extensions' post-route error handlers above see every error first, the GraphQL route's included.
  // Without it, an error no route handled reaches Express's default handler, which renders the stack as HTML
  // unless NODE_ENV is 'production'.
  app.use(CreateTerminalJsonErrorHandler());

  const serverRole = ResolveServerRole(configInfo.serverRole ?? process.env.MJ_SERVER_ROLE);
  const runBackgroundWorkers = ShouldRunBackgroundWorkers(serverRole);
  if (!runBackgroundWorkers) {
    LogStatus(`[ServerRole] Running in '${serverRole}' mode — background worker services are disabled on this replica.`);
  }

  // Every role runs agents, so every role's watchdog takes the configured intervals (before any run starts).
  AgentRunWatchdog.Instance.Configure(configInfo.agentRunWatchdog);
  // Wire default fresh-worker continuation dispatcher for checkpoint-resumed paused runs (CR-14).
  InstallDefaultResumeContinuationDispatcher();
  // Configure a scoped long-running fetch wrapper for AI provider SDK calls ONLY (reading
  // Liveness.HttpHeadersTimeoutMs / HttpBodyTimeoutMs from LimitsConfigResolver) without
  // mutating Node's process-global undici dispatcher (preserving ProxyAgent/mTLS and standard
  // timeouts for OAuth, webhooks, and non-AI outbound traffic).
  try {
    if (!AITransportManager.Instance.IsConfigured()) {
      await AITransportManager.Instance.PrimeNodeBuiltinUndici();
      const livenessLimits = LimitsConfigResolver.Resolve().Limits.Liveness;
      const longRunningFetchInstall = AITransportManager.Instance.Configure({
        headersTimeoutMs: livenessLimits.HttpHeadersTimeoutMs,
        bodyTimeoutMs: livenessLimits.HttpBodyTimeoutMs,
      });
      if (longRunningFetchInstall.Installed) {
        LogStatus(
          `[AI Transport] Configured AI-scoped long-running fetch dispatcher (headersTimeout=${longRunningFetchInstall.Options.headersTimeout}ms, bodyTimeout=${longRunningFetchInstall.Options.bodyTimeout}ms)`
        );
      } else if (longRunningFetchInstall.SkippedReason) {
        LogStatus(`[AI Transport] Skipped custom AI fetch dispatcher: ${longRunningFetchInstall.SkippedReason}`);
      }
    } else {
      LogStatus('[AI Transport] Preserving pre-configured host AI fetch dispatcher');
    }
  } catch (err) {
    LogError(`[AI Transport] Failed to configure AI-scoped long-running fetch dispatcher (continuing with default fetch): ${err instanceof Error ? err.message : String(err)}`);
  }
  // The handoff offer registry starts its own expiry sweep when it loads, on every role; apply the host's setting.
  ApplyHandoffOfferExpirySettings(configInfo.agentSessions.handoffOfferExpiry);

  // Close out run artifacts a dead process left open, BEFORE anything below can start a new run.
  //
  // A killed process (OOM killer, SIGKILL, host reboot) never writes its run's terminal result, so
  // the run reads as in-flight forever: the wizard spins, the active-operations panel shows a step
  // that will never advance, and no failure is reported anywhere. Sound only before the first new
  // run: artifacts are process-local, so anything still in flight as THIS process starts belongs
  // to a process that no longer exists. That is why it runs here, ahead of the scheduler, the
  // integration sync worker (its Start() polls immediately), the HTTP listener (a request can
  // start a discovery) and pending RSU work, and why it is awaited. It needs none of them.
  //
  // One exception: an RSU run killed inside its own RestartMJAPI step is not dead — THIS process is
  // its continuation, and processRSUPendingWork below re-attaches to it. Those are left in flight
  // (and named in `Skipped`); whichever of them nothing re-attaches to is closed out afterwards by
  // RSUPostRestartProgressSession.SweepUnattached. On a replica that runs no background workers
  // nothing would ever resume them, so there they are swept like any other.
  const bootSweep = await SweepInterruptedRuns(
    undefined,
    msg => console.warn(msg),
    runBackgroundWorkers ? RSUPostRestartProgressSession.WasKilledAtRestart : undefined
  );

  // Notification delivery providers from mj.config.cjs (env vars and defaults apply when unset)
  NotificationEngine.EmailProviderName = configInfo.notifications?.emailProvider;
  NotificationEngine.EmailSenderID = configInfo.notifications?.emailSenderId;
  NotificationEngine.SMSProviderName = configInfo.notifications?.smsProvider;
  NotificationEngine.SMSProviderNames = configInfo.notifications?.smsProviders;
  NotificationEngine.SMSMessageTypeName = configInfo.notifications?.smsMessageType;
  NotificationEngine.PushProviderName = configInfo.notifications?.pushProvider;
  NotificationEngine.WebPushProviderName = configInfo.notifications?.webPushProvider;
  NotificationEngine.WebPushCredentials = configInfo.notifications?.webPush;
  NotificationEngine.AppBaseUrl = configInfo.notifications?.appBaseUrl;
  NotificationEngine.AllowFallbackEmailWithoutTemplate = configInfo.notifications?.allowFallbackEmailWithoutTemplate;
  NotificationEngine.MinPrivacyMode = configInfo.notifications?.minPrivacyMode;
  WarnIfAppBaseUrlMissingInProduction();

  // Wire multi-channel notification delivery for Metadata Override alerts and run the universal
  // pre-listen override reconciliation behind CreateStartupGate (HTTP 503) & BeginServerWakeStartupGuard,
  // BEFORE ScheduledJobsService starts and startup.MarkReady() opens traffic.
  MetadataOverrideApplierService.DefaultNotificationSender = async (alertPayload, alertContextUser) => {
    try {
      await NotificationEngine.Instance.Config(false, alertContextUser);
      const sendRes = await NotificationEngine.Instance.SendNotification(
        {
          userId: alertPayload.UserID,
          typeNameOrId: alertPayload.TypeName,
          title: alertPayload.Title,
          message: alertPayload.Message,
          resourceConfiguration: alertPayload.ResourceConfiguration,
        },
        alertContextUser,
      );
      return sendRes.success;
    } catch (notifErr) {
      console.warn(
        `[MetadataOverrides] NotificationEngine alert delivery failed: ${
          notifErr instanceof Error ? notifErr.message : String(notifErr)
        }`,
      );
      return false;
    }
  };

  try {
    const startupProvider = Metadata.Provider; // global-provider-ok: server pre-listen boot reconciliation — runs once before per-request contexts exist
    const startupSystemUser = UserCache.Instance.GetSystemUser();
    if (startupProvider instanceof DatabaseProviderBase && startupSystemUser) {
      const overrideSummary = await MetadataOverrideApplierService.Instance.ApplyPendingOverrides(
        startupProvider,
        startupSystemUser,
        { Trigger: 'server-startup' },
      );
      if (!overrideSummary.Success) {
        console.error(`❌ ${overrideSummary.LogSummary}: ${overrideSummary.Errors.join('; ')}`);
      }
    }
  } catch (overrideErr) {
    console.error('❌ Failed to reconcile Metadata Overrides on startup:', overrideErr);
  }

  // Initialize and start scheduled jobs service if enabled
  let scheduledJobsService: ScheduledJobsService | null = null;
  if (runBackgroundWorkers && configInfo.scheduledJobs?.enabled) {
    try {
      scheduledJobsService = new ScheduledJobsService(configInfo.scheduledJobs);
      await scheduledJobsService.Initialize();
      await scheduledJobsService.Start();
    } catch (error) {
      console.error('❌ Failed to start scheduled jobs service:', error);
      // Don't throw - allow server to start even if scheduled jobs fail
    }
  }

  // Initialize and start the integration sync worker if enabled (PR 1 item 8).
  // Off by default — deployments that don't opt in keep running syncs inline.
  let integrationSyncWorker: IntegrationSyncWorkerService | null = null;
  if (runBackgroundWorkers && configInfo.integrationSyncWorker?.enabled) {
    try {
      integrationSyncWorker = new IntegrationSyncWorkerService(configInfo.integrationSyncWorker);
      await integrationSyncWorker.Initialize();
      integrationSyncWorker.Start();
    } catch (error) {
      console.error('❌ Failed to start integration sync worker:', error);
      // Don't throw — an unavailable worker must not prevent the API from serving
    }
  }

  // Data hooks are now registered via BaseServerMiddleware classes above
  // (e.g., MJTenantFilterMiddleware registers PreRunView and PreSave hooks).
  // No config-bag hook registration needed.

  if (options?.onBeforeServe) {
    await Promise.resolve(options.onBeforeServe());
  }

  lap('Apollo + Express Setup', tServe);

  // The port was bound at the top of Serve; from here on requests reach the app.
  startup.MarkReady();
  CompleteServerWakeStartupGuard();
  // The summary headline reports TRUE wall-clock since process start (see
  // StartupLogger.buildStartupLine), so we don't push a synthetic "total" phase row
  // (that double-counted the headline). Keep a verbose-only line for the serve()-scoped span.
  startupLog.LogIf('verbose', `serve() startup: ${((performance.now() - t0) / 1000).toFixed(1)}s`);
  startupLog.SetReadyUrl(`http://localhost:${graphqlPort}/`);
  // Populate summary fields that are known only now, then print the one summary block.
  for (const provider of AuthProviderFactory.Instance.getAllProviders()) {
    startupLog.AddAuthProvider(provider.name);
  }
  startupLog.SetVersion(resolveServerVersion());
  startupLog.SetConfigPath(configFilePath);
  if (scheduledJobsService) {
    startupLog.SetScheduledJobCount(scheduledJobsService.GetStatus().activeJobs);
  }
  startupLog.PrintSummary();

  // Watch for event-loop stalls (MJ #5510). Started after boot so the synchronous work of startup
  // itself is not reported as a stall; stopped by the gracefulShutdown drain below.
  if (eventLoopMonitor) {
    eventLoopMonitor.Start();
    ShutdownRegistry.Instance.Register({
      ShutdownName: 'EventLoopStallMonitor',
      Shutdown: () => eventLoopMonitor.Stop(),
    });
  }

  const resumeUser = UserCache.Instance.GetSystemUser();

  if (runBackgroundWorkers) {
    // Process pending RSU work from pre-restart (entity maps, field maps, sync)
    processRSUPendingWork().catch(err => console.warn(`RSU pending work processing failed: ${err}`))
      .finally(() =>
        RSUPostRestartProgressSession.SweepUnattached(bootSweep.Skipped, undefined, msg => console.warn(msg)).catch(err =>
          console.warn(`RSU leftover run sweep failed: ${err}`)
        )
      );

    // Resume any integration syncs that were orphaned by the previous process restart
    if (resumeUser) {
      IntegrationEngine.Instance.ResumeOrphanedSyncs(resumeUser)
        .catch(err => console.warn(`[IntegrationEngine] Orphaned sync resume failed: ${err}`));
    }

    // Force-fail any agent runs left 'Running' by a process that died (restart/crash/OOM) or whose
    // terminal-state write never landed. Staleness-based, so it never touches runs another healthy
    // instance is still heart-beating. The watchdog also self-registers for graceful-shutdown
    // cancellation (via ShutdownRegistry) once it begins tracking this process's first live run.
    if (resumeUser && Metadata.Provider instanceof DatabaseProviderBase) { // global-provider-ok: server startup recovery — one-shot orphaned-run sweep at boot
      const sweepUser = resumeUser;
      const sweepProvider = Metadata.Provider; // global-provider-ok: server startup recovery — one-shot orphaned-run sweep at boot
      AgentRunWatchdog.SweepOrphanedRuns(sweepProvider, sweepUser, configInfo.agentRunWatchdog)
        .catch(err => console.warn(`[AgentRunWatchdog] Startup sweep failed: ${err}`));

      // The watchdog repairs the RUN; nothing repaired the conversation detail, which is the row the
      // chat actually renders from (MJ #4222). A process that dies mid-run leaves a terminal run
      // beside a message that still claims to be generating, and it spins forever for anyone who
      // opens it. Runs at boot (closes restart orphans) and, unless `conversationDetailReconciler.enabled`
      // is false, on a timer (closes mid-life orphans), mirroring the watchdog's own two-phase shape.
      StartOrphanedConversationDetailReconciler(sweepProvider, sweepUser, configInfo.conversationDetailReconciler);

      // Start the Unified Inbox Server Undo Outbox & approval dispatcher when INBOX_HMAC_SECRET is configured (F-1).
      const hasInboxHmacSecret = Boolean(process.env[INBOX_HMAC_SECRET_ENV]?.trim());
      if (hasInboxHmacSecret) {
        const inboxService = new InboxService();
        InboxOutboxDispatcher.Instance.Start(sweepProvider, sweepUser, () => inboxService);
        ShutdownRegistry.Instance.Register({
          ShutdownName: 'InboxOutboxDispatcher',
          Shutdown: () => InboxOutboxDispatcher.Instance.Stop(),
        });
      } else {
        console.warn(
          `[UnifiedInbox] ${INBOX_HMAC_SECRET_ENV} is not set — Unified Inbox fails closed and InboxOutboxDispatcher was NOT started. Configure a >=32-char ${INBOX_HMAC_SECRET_ENV} identically across all MJAPI replicas.`,
        );
      }

      // Run non-blocking, zero-secret-leaking Unified Inbox deployment preflight diagnostics at boot.
      RunInboxDeploymentPreflight(sweepProvider, sweepUser, {
        PublicUrl: oauthPublicUrl,
        ApiBasePath: configInfo.apiBasePath,
        ComputedRedirectUri: ApiRoute('/oauth/connected-accounts/microsoft365/callback', { absolute: true }),
        AllowedExplorerOrigins: coreAuthenticatedRouters.OAuthAllowedOrigins,
        OAuthRoutesMounted: Boolean(coreAuthenticatedRouters.OAuth),
        OutboxDispatcherStarted: hasInboxHmacSecret,
        RlsEnforcementMode: configInfo.rlsEnforcement?.mode ?? 'off',
      })
        .then((report) => LogInboxDeploymentPreflightReport(report))
        .catch((err) => console.warn(`[UnifiedInbox Preflight] Startup check failed: ${err instanceof Error ? err.message : String(err)}`));
    }

    // Launch the AI Agent Session janitor: run own-host orphan recovery once at boot, then a periodic tick
    // that closes stale and over-deadline sessions and rebuilds lost realtime recordings from their
    // crash-recovery shards (storage reads and writes). Self-registers with ShutdownRegistry, so its timer
    // is cleared by the gracefulShutdown drain below (no explicit Stop() wiring needed here).
    if (resumeUser && Metadata.Provider instanceof DatabaseProviderBase) { // global-provider-ok: server startup recovery — boot-time session janitor uses the server's own provider
      // `agentSessions.janitor.enabled: false` keeps the boot recovery and shutdown drain but schedules no tick.
      SessionJanitor.Instance.StartWithSettings(configInfo.agentSessions.janitor, Metadata.Provider, resumeUser) // global-provider-ok: server-owned background reconciler runs under the server's provider + system user
        .catch(err => console.warn(`[SessionJanitor] Startup failed: ${err}`));
      // The bridge engine's orphan reconcile likewise starts only now that this process holds its port, so it can't
      // take the live bridges of another MJAPI still serving that port for its own orphans (#5310).
      StartBridgeOrphanReconciliation(Metadata.Provider, resumeUser, configInfo.agentSessions.bridgeReconciler); // global-provider-ok: server-owned background reconciler runs under the server's provider + system user
    }
  }

  // Launch the durable task-graph dispatcher: claim Pending tasks, execute them with a fresh
  // provider each, and reconcile claims orphaned by a crash. Without this nothing ever picks up a
  // submitted graph — submission would be durable and inert, which is strictly worse than the old
  // client-driven path it replaced. Gated on SQL Server because the provider factory mints
  // SQLServerDataProvider; the PG branch lands with PG parity. Self-registers with ShutdownRegistry.
  //
  // `MJ_DISABLE_TASK_GRAPH_DISPATCHER=1` suppresses it, for the one case where a second dispatcher
  // is actively harmful: the integration suite's task-graph bundle drives its OWN dispatcher against
  // a stub runner and asserts exactly-once execution. A dispatcher claims from the whole table, not
  // from "its own" graphs, so a server sharing that database races the suite for every claim and
  // executes the suite's tasks with the real agent runner. The bundle then reports tasks that never
  // ran and graphs that settled to the wrong status — symptoms that read as engine defects and cost
  // a release cycle to trace back to here. The suite still needs MJAPI up for its client-transport
  // members, so "stop the server" is not the remedy; this is.
  const taskGraphPool = dataSources[0]?.dataSource;
  const workQueueProvider = Metadata.Provider; // global-provider-ok: server startup — background hosts run on the server's own provider
  const taskGraphDispatcherSupported = IsTaskGraphDispatcherSupported(taskGraphPool, workQueueProvider);
  const taskGraphDispatcherDisabled = process.env.MJ_DISABLE_TASK_GRAPH_DISPATCHER === '1';
  if (taskGraphDispatcherDisabled) {
    // AND REFUSE SUBMISSIONS, not just execution (R3-11). The durable submitter registers through
    // the generated manifest unconditionally, so without this the host went on ACCEPTING graphs it
    // had no intention of running: the agent submitted, promised the user a follow-up, and parked
    // its run `Paused` — with the graph `Pending` and the run parked forever, no per-submission
    // diagnostics anywhere, and the stale graph executing hours later if anyone unset the flag.
    // The entity-action seam already had this treatment (its submitter registers inside
    // StartTaskGraphDispatcher); this gives the agent seam the same.
    SuppressTaskGraphSubmission('MJ_DISABLE_TASK_GRAPH_DISPATCHER=1 is set on this host');
    LogStatus('[TaskGraphDispatcher] Disabled by MJ_DISABLE_TASK_GRAPH_DISPATCHER=1 — this process will neither accept nor execute task graphs.');
  } else if (runBackgroundWorkers && resumeUser && taskGraphDispatcherSupported) {
    const dispatcherSource = IsSQLServerConnectionPool(taskGraphPool)
      ? taskGraphPool
      : IsIndependentInstanceProvider(workQueueProvider)
        ? workQueueProvider
        : null;
    if (dispatcherSource) {
      StartTaskGraphDispatcher(dispatcherSource, resumeUser, undefined, configInfo.taskGraphDispatcher)
        .catch(err => console.warn(`[TaskGraphDispatcher] Startup failed: ${err}`));
    }
  }

  // Start the durable work-queue host where enabled. It plans which subscriptions this instance runs,
  // re-plans on a timer, and self-registers with ShutdownRegistry, so gracefulShutdown's awaited
  // ShutdownAll() drains it (up to 2 × shutdownDrainMs) before the HTTP server closes.
  // Not awaited: a slow engine load must not delay readiness, and a failure never stops the API.
  // Configure Communications tracking URL, HMAC secret, and WorkQueue enqueue hook on all nodes (including API-only nodes)
  ConfigureCommsWorkQueue(ApiRoute('/comms', { absolute: true }), undefined, Boolean(configInfo.workQueue?.enabled));
  ConfigureEngagementWorkQueue(Boolean(configInfo.workQueue?.enabled));

  // Workflow enrollment on EVERY node — API-only replicas, SQL Server, and PostgreSQL hosts included:
  // the WorkQueue publisher bridge (so EnrollAudience can publish here), the `workflow.enroll` handler,
  // and the EngagementEvent goal-exit listener (events are saved on whichever node took the request).
  // Background-worker nodes also run the periodic progress reconciler. Everything registers with ShutdownRegistry.
  if (resumeUser && workQueueProvider instanceof DatabaseProviderBase) {
    const enrollmentPool = dataSources[0]?.dataSource;
    StartWorkflowEnrollmentLifecycle(
      new MJServerWorkQueueProviderSource(IsSQLServerConnectionPool(enrollmentPool) ? enrollmentPool : null, workQueueProvider),
      resumeUser,
      {
        RunReconciler: runBackgroundWorkers && !taskGraphDispatcherDisabled,
        DispatcherSupported: taskGraphDispatcherSupported,
      },
    );
  }

  if (runBackgroundWorkers && configInfo.workQueue?.enabled && workQueueProvider instanceof DatabaseProviderBase) {
    const workQueuePool = dataSources[0]?.dataSource;
    const providerSource = new MJServerWorkQueueProviderSource(IsSQLServerConnectionPool(workQueuePool) ? workQueuePool : null, workQueueProvider);
    StartWorkQueueHost(configInfo.workQueue, workQueueProvider, providerSource)
      .catch(error => console.error('❌ Failed to start the work queue host:', error));
    if (resumeUser) {
      StartAIExperimentScoreReconciler(providerSource, resumeUser);
    }
  }


  // Set up graceful shutdown handlers
  const gracefulShutdown = async (signal: string) => {
    console.log(`\n${signal} received, shutting down gracefully...`);

    // Stop server extensions
    if (extensionLoader.ExtensionCount > 0) {
      try {
        await extensionLoader.ShutdownAll();
        _currentExtensionLoader = null;
        console.log('✅ Server extensions shut down');
      } catch (error) {
        console.error('❌ Error shutting down server extensions:', error);
      }
    }

    // Stop scheduled jobs service
    if (scheduledJobsService?.IsRunning) {
      try {
        await scheduledJobsService.Stop();
        console.log('✅ Scheduled jobs service stopped');
      } catch (error) {
        console.error('❌ Error stopping scheduled jobs service:', error);
      }
    }

    // Stop the integration sync worker's polling. In-flight runs finish on their own —
    // their leases are heartbeat-renewed, and killing them here would only strand rows.
    if (integrationSyncWorker?.IsRunning) {
      try {
        integrationSyncWorker.Stop();
        console.log(`✅ Integration sync worker stopped (${integrationSyncWorker.InFlightCount} run(s) still in flight)`);
      } catch (error) {
        console.error('❌ Error stopping integration sync worker:', error);
      }
    }

    // Drain anything self-registered with ShutdownRegistry — QueueManager,
    // future engines/services with timers/intervals/listeners. Each is
    // responsible for being idempotent and not throwing.
    try {
      const count = ShutdownRegistry.Instance.Count;
      if (count > 0) {
        await ShutdownRegistry.Instance.ShutdownAll();
        console.log(`✅ ShutdownRegistry drained ${count} registered service(s)`);
      }
    } catch (error) {
      console.error('❌ Error draining ShutdownRegistry:', error);
    }

    // Close server
    httpServer.close(() => {
      console.log('✅ HTTP server closed');
      process.exit(0);
    });

    // Force close after 10 seconds
    setTimeout(() => {
      console.error('⚠️  Forced shutdown after timeout');
      process.exit(1);
    }, 10000);
  };

  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  // Operator control: `kill -HUP <pid>` hard-reloads metadata from the DB — see metadataRefreshSignal.ts
  process.on(METADATA_REFRESH_SIGNAL, CreateMetadataRefreshSignalHandler(() => Metadata.Provider.Refresh())); // global-provider-ok: operator-triggered refresh of the global cache that per-request providers adopt from

  // Handle unhandled promise rejections to prevent server crashes
  process.on('unhandledRejection', (reason, promise) => {
    console.error('❌ Unhandled Promise Rejection:', reason);
    console.error('   Promise:', promise);
    // Log the error but DO NOT crash the server
    // This is critical for server stability when downstream dependencies fail
  });
};

/** @deprecated Use {@link Serve}. */
export const serve = Serve;

/**
 * Age at which an unprocessed `MJ: RSU Pending Works` row is reported as stranded.
 * A row older than this survived at least one full restart cycle without being completed.
 */
const RSU_PENDING_WORK_STALE_MINUTES = 30;

/**
 * Process pending RSU work left from a pre-restart Apply All.
 * Reads the durable `MJ: RSU Pending Works` queue, creates entity maps + field maps,
 * starts sync, and marks each row Completed only AFTER its work actually succeeded —
 * so a crash mid-processing leaves the row Pending and re-processable on the next boot.
 */
/**
 * Complete a custom-column promotion whose DDL landed before the restart.
 *
 * Promotion registers this rather than finishing inline, because the restart is what loads the
 * regenerated entity classes — so the IntegrationObjectField rows, the field maps and the
 * overflow→column spread all belong on this side of it, where the columns are real typed
 * properties rather than dynamic .Get/.Set.
 *
 * The work itself lives on the promoter, so promotion logic stays in one class.
 */
async function ProcessPromoteColumnsPendingWork(
  // Typed structurally rather than by name: schema-engine is only reachable here through a dynamic
  // import (it is a workspace package, not published), so a static type import is not available.
  // Deriving the payload from CompletePromotion's own signature keeps the two in step regardless.
  item: { PromotedColumns?: Parameters<IntegrationCustomColumnPromoter['CompletePromotion']>[0] },
  pendingWorkID: string,
  rsm: {
    CompletePendingWork(id: string, user: unknown): Promise<unknown>;
    FailPendingWork(id: string, message: string, user: unknown): Promise<unknown>;
  },
  systemUser: ConstructorParameters<typeof IntegrationCustomColumnPromoter>[0],
): Promise<void> {
  const promoted = item.PromotedColumns ?? [];
  if (promoted.length === 0) {
    // Nothing to do, but the row must not linger and be retried forever.
    await rsm.CompletePendingWork(pendingWorkID, systemUser);
    console.warn('[RSU] promote-columns pending work carried no PromotedColumns — nothing to complete.');
    return;
  }
  try {
    const promoter = new IntegrationCustomColumnPromoter(systemUser);
    const columns = await promoter.CompletePromotion(promoted);
    // Completed only after the work actually succeeded: a crash before this leaves the row
    // visible and re-processable, which is the whole point of the durable queue.
    await rsm.CompletePendingWork(pendingWorkID, systemUser);
    console.log(`[RSU] promote-columns: completed ${columns.length} column(s) across ${promoted.length} entity(ies).`);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await rsm.FailPendingWork(pendingWorkID, `promote-columns completion failed: ${msg}`, systemUser);
    console.error(`[RSU] promote-columns completion failed: ${msg}`);
  }
}

/**
 * Logs an error at startup for each provisioning setting that resolves to a non-Owner user, so the
 * misconfiguration surfaces at boot rather than at the first new user's login.
 */
function validateProvisioningPrincipals(): void {
  const settings: ProvisioningPrincipalSetting[] = [
    { Setting: 'userHandling.contextUserForNewUserCreation', Candidate: configInfo.userHandling?.contextUserForNewUserCreation },
  ];
  // Unset, the magic-link setting falls back to the one above, already checked.
  const magicLinkCandidate = configInfo.magicLink?.contextUserForProvisioning;
  if (magicLinkCandidate) {
    settings.push({ Setting: 'magicLink.contextUserForProvisioning', Candidate: magicLinkCandidate });
  }
  ValidateProvisioningPrincipals(settings);
}

async function processRSUPendingWork(): Promise<void> {
  const rsm = RuntimeSchemaManager.Instance;
  if (!rsm.IsEnabled) return;

  // Get system user for server-side operations — needed to read the queue itself
  const systemUser = ResolveServerPrincipal('RSU pending work');
  if (!systemUser) {
    console.warn(`[RSU] No active system user or Owner — cannot process pending work`);
    return;
  }

  // Rows older than this were left behind by an earlier process and are surfaced as stale.
  const pendingItems = await rsm.ReadPendingWork(systemUser, RSU_PENDING_WORK_STALE_MINUTES);
  if (pendingItems.length === 0) return;

  console.log(`[RSU] Processing ${pendingItems.length} pending work item(s) from pre-restart...`);

  // Wait a moment for metadata to be fully loaded
  await new Promise(resolve => setTimeout(resolve, 3000));

  // The RSU run these items belong to is still open: the pre-restart process was killed inside its
  // own RestartMJAPI step, so it never wrote a terminal result. This session re-attaches to that run
  // and reports the two steps that only ever happen here — CreateEntityMaps and StartSync — into the
  // SAME event stream, so a client that has been tailing since before the restart keeps its cursor
  // and finally learns whether the connector went live. Purely observational: every failure below is
  // swallowed, and the work proceeds whether or not a run was found to report into.
  const progressSession = new RSUPostRestartProgressSession();

  for (const pending of pendingItems) {
    const pendingWorkID = pending.ID;
    const item = pending.Work;
    let progress: RSUPostRestartProgress | null = null;
    // Declared outside the try so the catch can narrow a retry to what is still outstanding: what
    // actually got mapped this attempt. Each retry is then strictly smaller, and one poison object
    // cannot keep re-running its healthy siblings.
    const mappedObjectNames = new Set<string>();
    try {
      const md = new Metadata(); // global-provider-ok: server startup recovery — runs once before any per-request context exists

      await Metadata.Provider.Refresh(); // global-provider-ok: server startup recovery — one-shot global cache refresh

      // Custom-column promotion registers its follow-up here rather than finishing inline, because
      // the restart is what loads the regenerated entity classes. Everything downstream of the
      // ADD COLUMN — the IntegrationObjectField rows, the field maps, the overflow spread — runs
      // now, with typed access to the columns that did not exist in the previous process.
      //
      // Absent WorkType means apply-objects: every row written before that field existed is one,
      // and the branch below must keep treating it that way.
      if (item.WorkType === 'promote-columns') {
        await ProcessPromoteColumnsPendingWork(item, pendingWorkID, rsm, systemUser);
        continue;
      }

      // Attached only for apply-objects work: promote-columns is a follow-up to a DIFFERENT run
      // shape that has no CreateEntityMaps/StartSync steps to report.
      progress = await progressSession.For(item.CompanyIntegrationID);

      // Resolve connector
      const rv = new RunView();
      const ciResult = await rv.RunView<MJCompanyIntegrationEntity>({
        EntityName: 'MJ: Company Integrations',
        ExtraFilter: `ID='${item.CompanyIntegrationID}'`,
        ResultType: 'entity_object',
      }, systemUser);
      const companyIntegration = ciResult.Results[0];
      if (!companyIntegration) {
        const missingCI = `CompanyIntegration ${item.CompanyIntegrationID} not found`;
        progress?.FailEntityMaps(missingCI, item.SourceObjectNames ?? []);
        await rsm.FailPendingWork(pendingWorkID, missingCI, systemUser);
        console.warn(`[RSU] ${missingCI}`);
        continue;
      }

      const integrationName = companyIntegration.Integration;
      const integrationResult = await rv.RunView<MJIntegrationEntity>({
        EntityName: 'MJ: Integrations',
        ExtraFilter: `Name='${integrationName}'`,
        ResultType: 'entity_object',
      }, systemUser);
      const integrationEntity = integrationResult.Results[0];
      if (!integrationEntity) {
        const missingIntegration = `Integration entity for ${integrationName} not found`;
        progress?.FailEntityMaps(missingIntegration, item.SourceObjectNames ?? []);
        await rsm.FailPendingWork(pendingWorkID, missingIntegration, systemUser);
        console.warn(`[RSU] ${missingIntegration}`);
        continue;
      }
      const connector = ConnectorFactory.Resolve(integrationEntity);
      if (!connector) {
        const missingConnector = `Connector for ${integrationName} not found`;
        progress?.FailEntityMaps(missingConnector, item.SourceObjectNames ?? []);
        await rsm.FailPendingWork(pendingWorkID, missingConnector, systemUser);
        console.warn(`[RSU] ${missingConnector}`);
        continue;
      }

      // Create entity maps + field maps for each source object
      const createdEntityMapIDs: string[] = [];
      const rvPending = new RunView();
      const sourceObjectFields: Record<string, string[] | null> = item.SourceObjectFields ?? {};

      // Resolve every object's fields ONCE, then reuse per object.
      //
      // From the connection's PERSISTED catalog first: its active field rows are what the RSU built
      // the tables from, so the field maps match the columns that exist. The connector is
      // introspected only for objects with no persisted fields, in the connection's catalog scope
      // with those objects warm. Introspecting every object instead is a live re-discovery on a
      // connector whose IntrospectSchema calls the vendor (NetForum: every object, at every restart).
      // This runs at process start, outside any request, so the resolver enters the scope itself.
      const introspect = connector.IntrospectSchema.bind(connector) as
        (ci: unknown, u: unknown) => Promise<IntrospectedSchema>;
      const postRestartFields = await ResolvePostRestartFields(
        item.CompanyIntegrationID,
        companyIntegration.IntegrationID,
        item.SourceObjectNames,
        () => introspect(companyIntegration, systemUser),
        systemUser,
      );
      console.log(
        `[RSU] Field maps for ${item.CompanyIntegrationID}: ${postRestartFields.PersistedCount} object(s) from the ` +
        `persisted catalog, ${postRestartFields.Introspected.length} by introspection`
      );

      const objectsToMap = item.SourceObjectNames.length;
      progress?.BeginEntityMaps(objectsToMap);
      // Objects whose map ended with no field maps at all. A sync skips such a map (it cannot write
      // a single column), so they are reported as failed here rather than as created.
      const withoutFieldMaps: string[] = [];

      for (const objName of item.SourceObjectNames) {
        const tableName = objName.replace(/[^A-Za-z0-9_]/g, '_').toLowerCase();
        const entity = md.Entities.find(
          e => e.SchemaName.toLowerCase() === item.SchemaName.toLowerCase() &&
               e.BaseTable.toLowerCase() === tableName
        );
        if (!entity) {
          console.warn(`[RSU] Entity not found for ${item.SchemaName}.${tableName}`);
          continue;
        }

        // Check if entity map already exists for this connector + entity
        const existingMapResult = await rvPending.RunView<MJCompanyIntegrationEntityMapEntity>({
          EntityName: 'MJ: Company Integration Entity Maps',
          ExtraFilter: `CompanyIntegrationID='${item.CompanyIntegrationID}' AND EntityID='${entity.ID}'`,
          ResultType: 'entity_object',
        }, systemUser);

        let entityMapID: string;
        let isNewMap = false;

        if (existingMapResult.Success && existingMapResult.Results.length > 0) {
          const existingMap = existingMapResult.Results[0];
          entityMapID = existingMap.ID;
          // Re-add re-enables: a previously-removed (disabled) object that is
          // re-selected comes back Active WITH its field maps re-enabled. Skipped in
          // CreateDisabled (schema-evolution) mode — a refresh must never resurrect a
          // map the user turned off.
          if (!item.CreateDisabled && (existingMap.Status !== 'Active' || existingMap.SyncEnabled === false)) {
            existingMap.Status = 'Active';
            existingMap.SyncEnabled = true;
            if (await existingMap.Save()) {
              await ReenableFieldMapsForEntityMap(entityMapID, systemUser, Metadata.Provider); // global-provider-ok: server startup recovery — runs once before any per-request context exists
              console.log(`[RSU] Re-enabled previously-disabled entity map for ${objName} → ${entity.Name} (${entityMapID})`);
            } else {
              console.warn(`[RSU] Failed to re-enable entity map for ${objName}: ${existingMap.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
          }
          console.log(`[RSU] Entity map already exists for ${objName} → ${entity.Name} (${entityMapID})`);
        } else {
          const entityMap = await md.GetEntityObject<MJCompanyIntegrationEntityMapEntity>(
            'MJ: Company Integration Entity Maps', systemUser
          );
          entityMap.NewRecord();
          entityMap.CompanyIntegrationID = item.CompanyIntegrationID;
          entityMap.EntityID = entity.ID;
          entityMap.ExternalObjectName = objName;
          entityMap.SyncDirection = 'Pull';
          // Refresh diff: schema-evolution-born maps arrive DISABLED (the user
          // enables them after the refresh); the first-apply/selection path stays Active.
          entityMap.Status = item.CreateDisabled ? 'Inactive' : 'Active';
          entityMap.SyncEnabled = !item.CreateDisabled;
          const mapSaved = await entityMap.Save();
          if (!mapSaved) {
            console.warn(`[RSU] Failed to save entity map for ${objName}`);
            continue;
          }
          entityMapID = entityMap.ID;
          isNewMap = true;
        }

        if (isNewMap) createdEntityMapIDs.push(entityMapID);

        // Create field maps — filter by SourceObjectFields (null = all)
        let noFieldMaps = false;
        try {
          const selectedFields = sourceObjectFields[objName]; // null = all, string[] = specific
          // Always maps the PRIMARY KEY, selected or not — see SelectFieldsToMap for why identity
          // cannot be left to the selection.
          const fieldsToMap = SelectFieldsToMap(postRestartFields.FieldsByObject.get(objName.toLowerCase()) ?? [], selectedFields);

          // Load existing field maps to avoid duplicates
          const existingFieldMaps = await rvPending.RunView<MJCompanyIntegrationFieldMapEntity>({
            EntityName: 'MJ: Company Integration Field Maps',
            ExtraFilter: `EntityMapID='${entityMapID}'`,
            ResultType: 'simple',
            Fields: ['SourceFieldName'],
          }, systemUser);
          const existingFieldNames = new Set(
            (existingFieldMaps.Success ? existingFieldMaps.Results : []).map((fm: { SourceFieldName: string }) => fm.SourceFieldName.toLowerCase())
          );

          let fieldCount = 0;
          for (const field of fieldsToMap) {
            if (existingFieldNames.has(field.Name.toLowerCase())) continue;
            const fieldMap = await md.GetEntityObject<MJCompanyIntegrationFieldMapEntity>(
              'MJ: Company Integration Field Maps', systemUser
            );
            fieldMap.NewRecord();
            fieldMap.EntityMapID = entityMapID;
            fieldMap.SourceFieldName = field.Name;
            fieldMap.DestinationFieldName = field.Name.replace(/[^A-Za-z0-9_]/g, '_');
            fieldMap.IsKeyField = field.IsPrimaryKey ?? false;
            fieldMap.IsRequired = field.IsRequired ?? false;
            fieldMap.Direction = 'SourceToDest';
            fieldMap.Status = item.CreateDisabled ? 'Inactive' : 'Active';
            if (await fieldMap.Save()) fieldCount++;
            else console.warn(`[RSU] Failed to save field map ${field.Name} for ${objName}: ${fieldMap.LatestResult?.CompleteMessage ?? 'unknown error'}`);
          }
          console.log(`[RSU] Created entity map for ${objName} → ${entity.Name} with ${fieldCount} field maps${isNewMap ? '' : ' (existing map, new fields only)'}`);
          // A map with no field maps cannot write a single column: the sync skips it. Say so by
          // name, instead of reporting it as a created map.
          if (fieldCount === 0 && existingFieldNames.size === 0) {
            noFieldMaps = true;
            const why = fieldsToMap.length === 0
              ? 'neither the persisted catalog nor introspection returned a field for it'
              : `all ${fieldsToMap.length} of its field map save(s) failed`;
            console.error(`[RSU] NO FIELD MAPS for ${objName} → ${entity.Name}: ${why}, so a sync cannot write this table.`);
          }
        } catch (fieldErr) {
          console.warn(`[RSU] Field map creation failed for ${objName}: ${fieldErr}`);
        }

        // Not counted as mapped: the stage reports it as failed, and a retry of this item retries it.
        if (noFieldMaps) {
          withoutFieldMaps.push(objName);
          continue;
        }
        mappedObjectNames.add(objName);
        progress?.ObjectMapped(objName, mappedObjectNames.size, objectsToMap);
      }

      // The applied rollup for this half of the run, in OBJECTS. `mappedObjectNames` is the same set
      // the retry path narrows against, so what is reported succeeded here is exactly what a retry
      // would NOT redo.
      //
      // A map left with no field maps fails the stage, naming the objects: those tables exist and
      // nothing can sync into them, and this stream is what the client is watching. The healthy
      // maps still sync below.
      if (withoutFieldMaps.length > 0) {
        progress?.FailEntityMaps(
          `${withoutFieldMaps.length} of ${objectsToMap} object(s) ended with no field maps, so a sync cannot ` +
          `write their tables. Re-run discovery for this connection, then apply these objects again.`,
          withoutFieldMaps
        );
      } else {
        progress?.CompleteEntityMaps(objectsToMap, mappedObjectNames.size, objectsToMap - mappedObjectNames.size);
      }

      // Remove-as-disable: entity maps whose object is NOT in this apply's selection
      // are disabled (data kept; re-selection re-enables). 'ignore' opts out for subset applies.
      if ((item.UnselectedAction ?? 'disable') !== 'ignore') {
        try {
          const disabledObjects = await DisableUnselectedEntityMaps(
            item.CompanyIntegrationID, item.SourceObjectNames, systemUser, Metadata.Provider // global-provider-ok: server startup recovery — runs once before any per-request context exists
          );
          if (disabledObjects.length > 0) {
            console.log(`[RSU] Disabled ${disabledObjects.length} unselected entity map(s): ${disabledObjects.join(', ')}`);
          }
        } catch (disableErr) {
          console.warn(`[RSU] Unselected-map disable failed: ${disableErr}`);
        }
      }

      // Start sync if requested. This is the step the setup journey is actually waiting on — the
      // connector is not live until it begins — so it is a stage of its own rather than a footnote
      // on entity-map creation.
      if (item.StartSync !== false) {
        progress?.BeginStartSync();
        try {
          await IntegrationEngine.Instance.Config(false, systemUser);
          const syncOptions: IntegrationSyncOptions = {};
          if (item.SyncScope !== 'all' && createdEntityMapIDs.length > 0) syncOptions.EntityMapIDs = createdEntityMapIDs;
          if (item.FullSync) syncOptions.FullSync = true;
          if (item.SyncDirection) syncOptions.SyncDirection = item.SyncDirection;
          const opts = Object.keys(syncOptions).length > 0 ? syncOptions : undefined;
          IntegrationEngine.Instance.RunSync(item.CompanyIntegrationID, systemUser, 'Manual', undefined, undefined, opts);
          console.log(`[RSU] Sync started for ${item.CompanyIntegrationID} (EntityMaps: ${createdEntityMapIDs.length}, FullSync: ${!!item.FullSync}, SyncDirection: ${item.SyncDirection ?? 'entity-map default'})`);
          // Looked up rather than returned: RunSync resolves only when the whole sync finishes, and
          // this stage closes when the sync STARTS. A null id closes the stage anyway — the sync did
          // start; only the hand-off to its own stream is missing.
          progress?.CompleteStartSync(await FindStartedSyncRunID(item.CompanyIntegrationID, systemUser));
        } catch (syncErr) {
          console.warn(`[RSU] Sync start failed: ${syncErr}`);
          progress?.FailStartSync(`Sync start failed: ${syncErr instanceof Error ? syncErr.message : String(syncErr)}`);
        }
      } else {
        console.log(`[RSU] Sync skipped for ${item.CompanyIntegrationID} (StartSync=false)`);
        progress?.BeginStartSync();
        progress?.SkipStartSync('the caller asked for no initial sync (StartSync=false)');
      }

      // Create or update schedule if CronExpression provided
      if (item.CronExpression) {
        try {
          const rvSched = new RunView();

          // Find existing schedule by loading all integration sync jobs and matching Configuration JSON exactly
          const allJobsResult = await rvSched.RunView<MJScheduledJobEntity>({
            EntityName: 'MJ: Scheduled Jobs',
            ExtraFilter: `Status IN ('Active', 'Paused')`,
            ResultType: 'entity_object',
          }, systemUser);

          let existingJob: MJScheduledJobEntity | null = null;
          if (allJobsResult.Success) {
            for (const j of allJobsResult.Results) {
              try {
                const config = JSON.parse(j.Configuration || '{}') as Record<string, unknown>;
                if (config.CompanyIntegrationID === item.CompanyIntegrationID) {
                  existingJob = j;
                  break;
                }
              } catch { /* skip invalid JSON */ }
            }
          }

          let job: MJScheduledJobEntity;
          let isUpdate = false;

          if (existingJob) {
            job = existingJob;
            isUpdate = true;
          } else {
            const jobTypeResult = await rvSched.RunView<{ ID: string }>({
              EntityName: 'MJ: Scheduled Job Types',
              ExtraFilter: `DriverClass='IntegrationSyncScheduledJobDriver'`,
              MaxRows: 1,
              SkipTotalRowCount: true,
              ResultType: 'simple',
              Fields: ['ID']
            }, systemUser);

            if (!jobTypeResult.Success || jobTypeResult.Results.length === 0) {
              console.warn(`[RSU] IntegrationSyncScheduledJobDriver job type not found`);
              throw new Error('Job type not found');
            }

            job = await md.GetEntityObject<MJScheduledJobEntity>('MJ: Scheduled Jobs', systemUser);
            job.NewRecord();
            job.JobTypeID = jobTypeResult.Results[0].ID;
            job.OwnerUserID = systemUser.ID;
            const schedConfig: Record<string, unknown> = { CompanyIntegrationID: item.CompanyIntegrationID };
            if (item.ScheduleSyncDirection) schedConfig.SyncDirection = item.ScheduleSyncDirection;
            job.Configuration = JSON.stringify(schedConfig);
          }

          job.Name = `${integrationName} Scheduled Sync`;
          job.CronExpression = item.CronExpression;
          job.Timezone = item.ScheduleTimezone || 'UTC';
          job.Status = 'Active';
          job.NextRunAt = CronExpressionHelper.GetNextRunTime(item.CronExpression, item.ScheduleTimezone || 'UTC');
          if (await job.Save()) {
            console.log(`[RSU] ${isUpdate ? 'Updated' : 'Created'} schedule "${job.Name}" (${item.CronExpression}, NextRunAt=${job.NextRunAt.toISOString()}) for ${item.CompanyIntegrationID}`);
            companyIntegration.ScheduleEnabled = true;
            companyIntegration.ScheduleType = 'Cron';
            companyIntegration.CronExpression = item.CronExpression;
            await companyIntegration.Save();
          } else {
            console.warn(`[RSU] Failed to save schedule for ${item.CompanyIntegrationID}`);
          }
        } catch (schedErr) {
          console.warn(`[RSU] Schedule creation failed: ${schedErr}`);
        }
      }

      // Only NOW is the work durably done — close the row out.
      await rsm.CompletePendingWork(pendingWorkID, systemUser);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const attempt = (item.Attempts ?? 0) + 1;
      console.error(`[RSU] Failed to process pending work for ${item.CompanyIntegrationID} (attempt ${attempt}): ${message}`);
      // RSU is a long chain — migrations, CodeGen, commit, compile, restart — and a failure partway
      // through is often transient (a restart landing mid-consumption, one bad provider call).
      // Failing terminally on the first error means the objects this item would have mapped are
      // silently never mapped, and the only recovery is someone noticing and re-applying by hand.
      const remaining = (item.SourceObjectNames ?? []).filter(n => !mappedObjectNames.has(n));
      // Same list the retry narrows to, reported into the run stream: when this half fails, those
      // objects have tables and no way to sync into them, and this is the client's only signal.
      //
      // Reported under CreateEntityMaps because that is where the overwhelming majority of this
      // block's work — and so its failures — lives. A throw from further down (schedule creation,
      // say) lands here too, with an empty `remaining`; the stage attribution is then approximate
      // but the message is the real error and the run is correctly marked failed, which is what the
      // operator needs. The alternative — inventing a stage that is not in the pipeline's step list
      // — would break the determinate stepper for the sake of a nicer label.
      progress?.FailEntityMaps(message, remaining);
      const requeued = await rsm.RetryPendingWork(pendingWorkID, item, remaining, systemUser);
      if (!requeued) {
        // Budget spent, or nothing left to retry. This message is the operator's only signal, so
        // it names what was left undone rather than just the error.
        const undone = remaining.length > 0 ? ` Objects never mapped: ${remaining.slice(0, 20).join(', ')}${remaining.length > 20 ? ` (+${remaining.length - 20} more)` : ''}.` : '';
        await rsm.FailPendingWork(pendingWorkID, `${message}${undone} Re-apply this connector to finish it.`, systemUser);
      }
    }
  }

  // Terminates every RSU run this pass re-attached to. Until this lands, those runs have been
  // flagged in-flight since before the restart — which is exactly the state this whole mechanism
  // exists to end.
  await progressSession.FinishAll();

  console.log(`[RSU] Pending work processing complete`);
}

/**
 * The ID of the sync run a just-launched sync created, or null if it is not readable yet.
 *
 * `RunSync` resolves only when the entire sync FINISHES, so it cannot be awaited for this — the
 * StartSync stage closes when the sync begins, not when it ends. The run row is written early in
 * the sync's own startup, so a short settle plus a newest-first lookup finds it. Null is a normal
 * outcome under load and is reported as such; it never fails anything.
 */
async function FindStartedSyncRunID(companyIntegrationID: string, systemUser: UserInfo): Promise<string | null> {
  try {
    await new Promise(resolve => setTimeout(resolve, 200));
    const rv = new RunView();
    const runResult = await rv.RunView<{ ID: string }>({
      EntityName: 'MJ: Company Integration Runs',
      ExtraFilter: `CompanyIntegrationID='${companyIntegrationID.replace(/'/g, "''")}' AND Status='In Progress'`,
      OrderBy: '__mj_CreatedAt DESC',
      MaxRows: 1,
      SkipTotalRowCount: true,
      ResultType: 'simple',
      Fields: ['ID'],
    }, systemUser);
    return runResult.Success && runResult.Results.length > 0 ? runResult.Results[0].ID : null;
  } catch (e) {
    console.warn(`[RSU] Could not resolve the started sync run id for ${companyIntegrationID}: ${e}`);
    return null;
  }
}

/**
 * Creates a MSSQL ConnectionPool-compatible wrapper around a pg.Pool.
 * This allows existing code that references DataSourceInfo.dataSource (typed as sql.ConnectionPool)
 * to work with PostgreSQL pools. Only the .query() and .connected properties are used.
 */
function createMSSQLCompatPool(pgPool: import('pg').Pool): sql.ConnectionPool {
  const wrapper = {
    connected: true,
    query: async (sqlQuery: string): Promise<{ recordset: Record<string, unknown>[] }> => {
      const result = await pgPool.query(sqlQuery);
      return { recordset: result.rows };
    },
    request: (): { query: (sql: string) => Promise<{ recordset: Record<string, unknown>[] }> } => ({
      query: async (sqlQuery: string) => {
        const result = await pgPool.query(sqlQuery);
        return { recordset: result.rows };
      },
    }),
    // pg.Pool reference for consumers that need it
    _pgPool: pgPool,
  };
  return wrapper as unknown as sql.ConnectionPool;
}

// Defined below serve() on purpose: serverExtensionReservedRoots.test.ts treats every app.use() that appears
// textually before the unified auth middleware as a pre-auth mount, and these routes are mounted post-auth.
/**
 * Mounts the realtime recording shard/terminal routes (post-auth) and starts the assembly scheduler they
 * hand work to. Skipped, with a warning, when the server's provider is not a SQL provider (the ledger calls
 * stored procedures). Without a system user the routes still store shards, and the janitor assembles them.
 * Returns whether the routes were mounted.
 */
function mountRealtimeRecordingRoutes(app: Application): boolean {
  const provider = Metadata.Provider; // global-provider-ok: REST endpoint — no per-request provider injection in REST middleware yet; the ledger's procs run as the server's SQL login either way
  if (!(provider instanceof DatabaseProviderBase)) {
    console.warn('[Realtime] Recording routes not mounted: the server provider is not a DatabaseProviderBase');
    return false;
  }
  const graceMs = (): number => configInfo.realtime.recordingAssemblyGraceSeconds * 1000;
  const systemUser = UserCache.Instance.GetSystemUser();
  const runWorkers = ShouldRunBackgroundWorkers(ResolveServerRole(configInfo.serverRole ?? process.env.MJ_SERVER_ROLE));
  if (systemUser && runWorkers) {
    RecordingAssemblyScheduler.Instance.Start({ Provider: provider, SystemUser: systemUser, GraceMs: graceMs });
  } else if (!systemUser) {
    LogError('[Realtime] Recording assembly scheduler not started: no system user; the session janitor assembles recordings instead');
  }
  app.use(ApiRoute(REALTIME_RECORDING_MOUNT_PATH), cors<cors.CorsRequest>(), CreateRealtimeRecordingRouter({
    ResolveCaller: req => {
      const user: UserInfo | undefined = req.userPayload?.userRecord;
      return user ? { ContextUser: user, Provider: provider } : null;
    },
    LoadOwnedSession: LoadOwnedRealtimeSession,
    AuthorizeSession: AuthorizeLoadedSession,
    CreateLedger: (ledgerProvider, contextUser) => new SqlRealtimeRecordingLedger(ledgerProvider, contextUser),
    Scheduler: RecordingAssemblyScheduler.Instance,
    GraceMs: graceMs,
    SystemUser: () => UserCache.Instance.GetSystemUser() ?? null,
  }));
  return true;
}

// Public-edge building blocks for Open Apps that run their own pre-auth edge and mint
// scope-limited guest sessions (e.g. a ballot edge: verify a credential, then mint a short-lived
// session scoped to one resource). They are the same pieces WidgetSessionService uses; a generic
// public-widget session mint remains the long-term replacement.
export {
  BuildSessionClaims,
  MagicLinkKeyManager,
  MagicLinkService,
  MINTABLE_KINDS,
  HashToken,
  GenerateRawToken,
  BuildEmbedFrameAncestorsCsp,
  DoesEmbedOriginMatchAllowedDomains,
  NormalizeEmbedAllowedDomain,
  ValidateAllowedEmbedDomains,
  ValidateRedirectPathTemplate,
  ResolveRedirectPathTemplate,
} from './auth/magicLink/index.js';
export type {
  MagicLinkJWTClaims,
  CreateMagicLinkInviteParams,
  CreateMagicLinkInviteBaseParams,
  CreateEmailMagicLinkInviteParams,
  CreateAnonymousMagicLinkInviteParams,
  MintAnonymousResourceInviteParams,
  CreateMagicLinkInviteResult,
  ManageMagicLinkInviteResult,
  MintableMagicLinkInviteKind,
  RedeemMagicLinkResult,
  RedeemAuditContext,
  RedeemErrorCode,
} from './auth/magicLink/index.js';
export * from './publicEdge/index.js';
export * from './pages/index.js';
export * from './booking/index.js';
export { VerifyHostAssertion } from './realtimeWidget/host-identity.js';
export type { HostAssertedIdentity, HostAssertionResult } from './realtimeWidget/host-identity.js';
export { IsScopeLimitedPrincipal } from './auth/scopeLimitedPrincipal.js';
export const GetServerStartupSummary = () => StartupLogger.GetLastStartupSnapshot();
export type { StartupSummarySnapshot } from './logging/StartupLogger.js';
export { CreateCommsWebhookHandler } from './rest/CommsWebhookHandler.js';
export type { CommsActivityWorkPayload, CommsWebhookHandlerOptions } from './rest/CommsWebhookHandler.js';
export {
    COMMS_WEBHOOKS_MOUNT_PATH,
    CommsWebhookRouter,
    CreateCommsWebhookRouter,
    MountCommsWebhookRouter,
} from './comms/CommsWebhookRouter.js';
export type {
    CommsWebhookDispatchResponse,
    CommsWebhookProviderAdapter,
    CommsWebhookRequestContext,
    CommsWebhookRouterOptions,
    DynamicWebhookProviderResolution,
} from './comms/CommsWebhookRouter.js';
export {
    COMMS_INBOUND_TOPIC,
    ComputeClientStateHash,
    CreateCommsInboundHandler,
    VerifyInboundNotificationAuthentication,
} from './rest/CommsInboundHandler.js';
export type {
    CommsInboundHandlerOptions,
    InboundCredentialSecrets,
    ResolvedInboundIngressContext,
} from './rest/CommsInboundHandler.js';
export { CommunicationSubscriptionRenewalDriver } from './services/CommunicationSubscriptionRenewalDriver.js';
export type { CommunicationSubscriptionRenewalConfig } from './services/CommunicationSubscriptionRenewalDriver.js';
export {
    WorkflowEnrollmentWorkHandler,
    WorkflowEnrollmentGoalExitListener,
    ParseWorkflowEnrollChunkPayload,
    EnrollmentChunkOutcome,
} from './services/WorkflowEnrollmentWorkHandler.js';
export type { ReleasableProviderFactory } from './services/WorkflowEnrollmentWorkHandler.js';
export {
    StartWorkflowEnrollmentLifecycle,
    StopWorkflowEnrollmentLifecycle,
    WorkflowEnrollmentReconciler,
    WORKFLOW_ENROLLMENT_RECONCILE_INTERVAL_MS,
} from './services/WorkflowEnrollmentLifecycle.js';
export type { WorkflowEnrollmentLifecycle, WorkflowEnrollmentLifecycleOptions } from './services/WorkflowEnrollmentLifecycle.js';
export {
    AGENT_WAKE_IMMEDIATE_HANDLER_KEY,
    AgentWakeImmediateWorkHandler,
    CommsActivityWorkHandler,
    CommsDispatchWorkHandler,
    CommsInboundWorkHandler,
    CommsRenderWorkHandler,
    COMMS_INBOUND_HANDLER_KEY,
} from './services/CommsWorkQueueHandlers.js';
export type { AgentWakeImmediateWorkPayload } from './services/CommsWorkQueueHandlers.js';
export { CommsTrackingEventBuffer } from './rest/CommsTrackingEventBuffer.js';
export type { CommsTrackingEventBufferOptions } from './rest/CommsTrackingEventBuffer.js';

export * from './generic/RedisClusterPubSubEngine.js';
export {
  USER_NOTIFICATIONS_ENTITY_NAME,
  DEFAULT_TOAST_PREVIEW_MAX_LENGTH,
  BuildNotificationToastPreview,
  BuildUserNotificationPushPayload,
  BuildUserNotificationSyncPayload,
  PublishUserNotificationCreated,
  PublishUserNotificationSynced,
  PublishDesktopOSOnlyNotification,
  CreateWebSocketDesktopOSDispatcher,
  RegisterUserNotificationPushBridge,
  type UserNotificationPushSource,
  type UserNotificationPushPayload,
  type BuiltUserNotificationPush,
  type UserNotificationPushBridgeHandle,
} from './generic/UserNotificationPushBridge.js';
export { WrapSharedCacheWithL1 } from './sharedCache.js';
export {
  BeginServerWakeStartupGuard,
  CompleteServerWakeStartupGuard,
  GetServerWakeStartupGuardStatus,
  ResetServerWakeStartupGuard,
};
export {
  DEFAULT_BROADCAST_EXCLUDED_ENTITIES,
  RegisterBroadcastExcludedEntities,
  GetRegisteredBroadcastExcludedEntities,
  ClearRegisteredBroadcastExcludedEntities,
};
export {
  RunWithServerTiming,
  RecordServerTiming,
  MeasureServerTiming,
  FormatCurrentServerTimingHeader,
};
export {
  CreateCompressionAndEtagMiddleware,
  PrecompressedResponseCache,
  SharedPrecompressedResponseCache,
  NegotiateContentEncoding,
  ComputeWeakETag,
  DoesIfNoneMatchMatch,
};
export {
  SerializeRowsColumnar,
  COLUMNAR_OMITTED_SENTINEL,
};
export * from './visitors/index.js';
export * from './clientVersionPolicy/index.js';
export * from './operations/GraphRelatedContextService.js';
export * from './operations/GraphRelatedContextServerOperations.js';
export {
  MEETING_RECORDING_STORAGE_PROVIDER_ENV,
  ResolveMeetingRecordingStorage,
  BuildEgressSink,
  GetMeetingRecordingStorageStatus,
  StartMeetingRoomRecording,
  PauseMeetingRoomRecording,
  ResumeMeetingRoomRecording,
  StartAudioOnlyRoomRecording,
  StartTrackEgressRecording,
  StopAndRegisterEgressRecording,
  RecordingKeySegment,
  type MeetingRecordingStorage,
  type StartMeetingRecordingOptions,
  type StartAudioOnlyRecordingStorageParams,
  type StartTrackRecordingStorageParams,
  type StopAndRegisterEgressRecordingParams,
  type MeetingRecordingSegmentStartResult,
} from './resolvers/meetingRecordingStorage.js';
export {
  ResolveRecordingContentType,
  RegisterEgressRecordingFile,
  RegisterMeetingRecordingFile,
  CorrelateRecordingStart,
  ResolveMeetingConversation,
  CopyEgressOutputToCanonical,
  ResolveStorageAccountForProvider,
  type EgressRecordingResult,
  type MeetingRecordingEgressResult,
  type MeetingRecordingRegistrationConfig,
  type EgressRecordingRegistrationOptions,
  type EgressRecordingRegistrationResult,
  type MeetingRecordingRegistrationResult,
} from './resolvers/meetingRecordingRegistration.js';
export * from './services/DiagramLiveDataService.js';
