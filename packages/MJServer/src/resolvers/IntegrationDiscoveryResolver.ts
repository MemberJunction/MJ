import { Resolver, Query, Mutation, Arg, Ctx, ObjectType, Field, InputType, Int, Float } from "type-graphql";
import { BaseEntity, CompositeKey, DatabaseProviderBase, EntityInfo, LocalCacheManager, Metadata, RunView, UserInfo, LogError, LogStatus, IMetadataProvider, TransactionGroupBase } from "@memberjunction/core";
import { GetReadOnlyProvider, GetReadWriteProvider } from "../util.js";
import { NoLog } from "../logging/NoLog.js";
import { EscapeSQLString, UUIDsEqual } from "@memberjunction/global";
import { DrainResponseBody, SafeFetch } from "@memberjunction/network-utils";
import { CronExpressionHelper } from "@memberjunction/scheduling-engine";
import {
    MJCompanyIntegrationEntity,
    MJIntegrationEntity,
    MJIntegrationObjectEntity,
    MJCredentialEntity,
    MJCompanyIntegrationEntityMapEntity,
    MJCompanyIntegrationFieldMapEntity,
    MJCompanyIntegrationRunEntity,
    MJCompanyIntegrationSyncWatermarkEntity,
    MJCompanyIntegrationRecordMapEntity,
    MJScheduledJobEntity,
    MJScheduledJobTypeEntity,
    MJScheduledJobRunEntity,
    MJCompanyIntegrationRunDetailEntity,
    MJEmployeeCompanyIntegrationEntity
} from "@memberjunction/core-entities";
import {
    BaseIntegrationConnector,
    ConnectorFactory,
    ExternalObjectSchema,
    ExternalFieldSchema,
    ConnectionTestResult,
    IntegrationEngine,
    IntegrationSyncOptions,
    SourceSchemaInfo,
    IntegrationSchemaSync,
    decideSchemaLimitViolations,
    IntegrationConnectorCreationPipeline,
    IntegrationActionGenerator,
    DescribePersistCounts,
    BuildCatalogWriter, WithCatalogScope,
    ObjectsWithWatermarkFieldChange
} from "@memberjunction/integration-engine";
import type {
    IntegrationActionVerb,
    GenerateIntegrationActionResult
} from "@memberjunction/integration-engine";
import { IntegrationEngineBase } from "@memberjunction/integration-engine-base";
import { buildIntegrationLLMPKCallback } from "@memberjunction/core-entities-server";
import {
    SchemaBuilder,
    TypeMapper,
    SchemaBuilderInput,
    TargetTableConfig,
    TargetColumnConfig,
    ExistingTableInfo,
    SchemaEvolution
} from "@memberjunction/integration-schema-builder";
import { RuntimeSchemaManager, type RSUPipelineStep, type RSUPipelineInput, type RSUPendingWork } from "@memberjunction/schema-engine";
import type { SchemaBuilderOutput } from "@memberjunction/integration-schema-builder";
import { IntegrationProgressEmitter, IntegrationProgressReader } from "@memberjunction/integration-progress-artifacts";
import { AuthorizeRunArtifact } from "../integration/RunArtifactAuthorization.js";
import type { RunArtifactAuthorizationResult } from "../integration/RunArtifactAuthorization.js";
import type { IntegrationRunSnapshot, IntegrationRunKind } from "@memberjunction/integration-progress-artifacts";
import { ResolverBase } from "../generic/ResolverBase.js";
import { IntegrationCustomColumnPromoter } from "../integration/CustomColumnPromoter.js";
import { CatalogIdentityKey, ClearRekeyedObjectData, ComputeCascadeRemovalSet, ComputeRemovedDependencyWarnings, DecideFieldMapReconcile, DecideRekeyed, DisableUnselectedEntityMaps, IdentityKeyFields, ReenableFieldMapsForEntityMap, ResetPullWatermarks, SetEntityMapEnabled, type FieldMapRekeySync } from "../integration/EntityMapLifecycle.js";
import { ApplyMultiInstancePrimaryKeys, BuildSchemaInfoPrefixForConnection, CheckLegacySharedTableOverwriteConflict, CheckNullInstanceCodeCompositePKConflict, ClassifyLegacySiblingMaps, DeriveConnectionSchemaName, IsTypeFamilyConflict, ShouldSkipReconciledFieldMap } from "../integration/MultiInstanceResolverHelpers.js";
import { CollectInactiveRowWarnings } from "../integration/InactiveRowWarnings.js";
import { DecidePauseWrite, DecideSchedulesToPause, DecideSchedulesToResume, DescribeCancelOutcome, DescribeCancelScope, DescribePauseOutcome, DescribeUnresumedSchedules, ReadPausedSchedules, WritePausedSchedules } from "../integration/ConnectionPause.js";
import type { CancelScope, ScheduleJobState } from "../integration/ConnectionPause.js";
import { ReadResourcePressure, EvaluatePressure } from "@memberjunction/integration-engine";
import { FieldsForBuild, LoadScopedFieldsForBuild, type ScopedBuildFields } from "../integration/ScopedFieldsForBuild.js";
import { LookupObjectNamesByID } from "../integration/ObjectNamesByID.js";
import { AssertTargetConfigs, NewTargetConfigDrops, type TargetConfigDrops } from "../integration/TargetConfigGuard.js";
import { BuildCreateConnectionMessage, BuildDetachedRefreshMessage, BuildReactivateMessage, BuildUpdateConnectionMessage } from "../integration/SchemaRefreshLaunch.js";
// Type-only: the registered runtime class for 'MJ: Company Integrations'. Lets the create path name the
// server subclass it actually gets back from GetEntityObject with a real type rather than a cast.
import type { MJCompanyIntegrationEntityServer } from "@memberjunction/core-entities-server";
import { AppContext } from "../types.js";
import { RequireSystemUser } from "../directives/RequireSystemUser.js";
import { UserCache } from "@memberjunction/generic-database-provider";
import { RefuseImpersonationSessions, RefuseScopeLimitedPrincipals } from "../auth/scopeLimitedAccess.js";
import { AssertNotImpersonationSession } from "../auth/impersonationGuard.js";

// ─── SQL filter guard ───────────────────────────────────────────────────────

const UUID_SHAPE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

const connectionLifecycleLocks = new Map<string, Promise<void>>();

/**
 * Serializes pause and resume mutations for the same CompanyIntegration ID so concurrent
 * calls cannot interleave their CompanyIntegration and ScheduledJob reads and writes.
 */
async function withConnectionLifecycleLock<T>(
    companyIntegrationID: string,
    fn: () => Promise<T>
): Promise<T> {
    const key = companyIntegrationID.trim().toLowerCase();
    const prev = connectionLifecycleLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
        release = resolve;
    });
    const tail = prev.then(() => next, () => next);
    connectionLifecycleLocks.set(key, tail);

    await prev.catch(() => undefined);
    try {
        return await fn();
    } finally {
        release();
        if (connectionLifecycleLocks.get(key) === tail) {
            connectionLifecycleLocks.delete(key);
        }
    }
}

/**
 * Validates that a caller-supplied record id is a UUID before it is interpolated into a SQL
 * filter, and returns it unchanged. Every id this resolver family accepts is a UNIQUEIDENTIFIER,
 * so anything else is refused outright rather than escaped — a validated UUID cannot carry SQL.
 */
function sqlUuid(value: string, argName: string): string {
    if (typeof value !== 'string' || !UUID_SHAPE.test(value)) {
        throw new Error(`${argName} must be a UUID`);
    }
    return value;
}

// ─── RSU Pipeline Output Types ──────────────────────────────────────────────

@ObjectType()
class RSUStepOutput {
    @Field() Name: string;
    @Field() Status: string;
    @Field() DurationMs: number;
    @Field() Message: string;
    /** U11 — 1-based position within the pipeline's expected step sequence (determinate stepper). */
    @Field(() => Int, { nullable: true }) StepIndex?: number;
    /** U11 — expected total steps for the run. */
    @Field(() => Int, { nullable: true }) StepTotal?: number;
}

@ObjectType()
class ApplySchemaOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    @Field(() => [RSUStepOutput], { nullable: true }) Steps?: RSUStepOutput[];
    @Field({ nullable: true }) MigrationFilePath?: string;
    @Field({ nullable: true }) EntitiesProcessed?: number;
    @Field({ nullable: true }) GitCommitSuccess?: boolean;
    @Field({ nullable: true }) APIRestarted?: boolean;
    @Field(() => [String], { nullable: true }) Warnings?: string[];
}

@InputType()
class ApplySchemaBatchItemInput {
    @Field() CompanyIntegrationID: string;
    @Field(() => [SchemaPreviewObjectInput]) Objects: SchemaPreviewObjectInput[];
}

// ─── Apply All Input/Output Types ───────────────────────────────────────────

@InputType()
class SourceObjectInput {
    @Field({ nullable: true, description: 'Existing IntegrationObject.ID. Either SourceObjectID or SourceObjectName must be provided; if both, ID wins.' }) SourceObjectID?: string;
    @Field({ nullable: true, description: 'External object name (e.g. "Account"). Use when the object has no IntegrationObject row yet — the server will create one via describe+persist.' }) SourceObjectName?: string;
    @Field(() => [String], { nullable: true, description: 'Optional field selection. Empty/null = all fields (including any new ones). Only specified fields get field maps.' }) Fields?: string[];
}

@InputType()
class ApplyAllInput {
    @Field() CompanyIntegrationID: string;
    @Field(() => [SourceObjectInput]) SourceObjects: SourceObjectInput[];
    @Field({ nullable: true }) CronExpression?: string;
    @Field({ nullable: true }) ScheduleTimezone?: string;
    @Field(() => Boolean, { nullable: true, defaultValue: true, description: 'If false, skips the sync step after schema + entity maps are created' }) StartSync?: boolean;
    @Field(() => Boolean, { nullable: true, description: 'If true, ignores watermarks and does a full re-fetch. When OMITTED: defaults to TRUE on the connector\'s FIRST apply (no prior entity maps — a full sync by default for the first sync), FALSE thereafter.' }) FullSync?: boolean;
    @Field({ nullable: true, defaultValue: 'created', description: 'Sync scope: "created" = only newly created entity maps, "all" = all maps for the connector' }) SyncScope?: string;
    @Field({ nullable: true, defaultValue: 'Pull', description: 'SyncDirection applied to all created entity maps: Pull | Push | Bidirectional. Defaults to Pull.' }) DefaultSyncDirection?: string;
    @Field({ nullable: true, defaultValue: 'disable', description: 'Remove-as-disable: what to do with existing entity maps whose object is NOT in this selection. "disable" (default) = Status=Disabled + SyncEnabled=false (+ field maps disabled; data kept, re-selection re-enables). "ignore" = leave them untouched (additive apply — use for subset/partial applies).' }) UnselectedAction?: string;
}

@ObjectType()
class ApplyAllEntityMapCreated {
    @Field() SourceObjectName: string;
    @Field() EntityName: string;
    @Field() EntityMapID: string;
    @Field() FieldMapCount: number;
}

@ObjectType()
class ApplyAllOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    @Field(() => [RSUStepOutput], { nullable: true }) Steps?: RSUStepOutput[];
    @Field(() => [ApplyAllEntityMapCreated], { nullable: true }) EntityMapsCreated?: ApplyAllEntityMapCreated[];
    @Field({ nullable: true }) SyncRunID?: string;
    @Field({ nullable: true }) ScheduledJobID?: string;
    @Field({ nullable: true }) GitCommitSuccess?: boolean;
    @Field({ nullable: true }) APIRestarted?: boolean;
    @Field(() => [String], { nullable: true }) Warnings?: string[];
}

@ObjectType()
class ApplySchemaBatchItemOutput {
    @Field() CompanyIntegrationID: string;
    @Field() Success: boolean;
    @Field() Message: string;
    @Field(() => [String], { nullable: true }) Warnings?: string[];
}

@ObjectType()
class ApplySchemaBatchOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    @Field(() => [ApplySchemaBatchItemOutput]) Items: ApplySchemaBatchItemOutput[];
    @Field(() => [RSUStepOutput], { nullable: true }) Steps?: RSUStepOutput[];
    @Field({ nullable: true }) GitCommitSuccess?: boolean;
    @Field({ nullable: true }) APIRestarted?: boolean;
}

// ─── Apply All Batch Input/Output Types ──────────────────────────────────────

@InputType()
class ApplyAllBatchConnectorInput {
    @Field() CompanyIntegrationID: string;
    @Field(() => [SourceObjectInput]) SourceObjects: SourceObjectInput[];
    /** Optional per-connector schedule. Applied on success. */
    @Field({ nullable: true }) CronExpression?: string;
    @Field({ nullable: true }) ScheduleTimezone?: string;
    @Field({ nullable: true, defaultValue: 'Pull', description: 'SyncDirection applied to all created entity maps for this connector: Pull | Push | Bidirectional. Defaults to Pull.' }) DefaultSyncDirection?: string;
}

@InputType()
class ApplyAllBatchInput {
    @Field(() => [ApplyAllBatchConnectorInput]) Connectors: ApplyAllBatchConnectorInput[];
    @Field(() => Boolean, { nullable: true, defaultValue: true, description: 'If false, skips sync after schema + entity maps' }) StartSync?: boolean;
    // NO defaultValue. It must stay UNDEFINED when the caller says nothing, so the resolver can
    // tell "not specified" from "explicitly incremental" and apply the first-apply rule
    // (everything.txt: "always full generally as the default" for a connector's first RSU).
    // A defaultValue of false made that determination dead code on this path for its whole life.
    @Field(() => Boolean, { nullable: true, description: 'Ignore watermarks and do a full re-fetch. Omit to let the server choose: FULL on a connection first apply, incremental after.' }) FullSync?: boolean;
    @Field({ nullable: true, defaultValue: 'created', description: 'Sync scope: "created" = only newly created entity maps, "all" = all maps for the connector' }) SyncScope?: string;
    @Field({ nullable: true, description: 'Override sync direction for the initial sync: Pull | Push | Bidirectional. Defaults to entity map SyncDirection.' }) SyncDirection?: string;
    @Field({ nullable: true, description: 'Override sync direction stored in the created schedule: Pull | Push | Bidirectional.' }) ScheduleSyncDirection?: string;
    @Field({ nullable: true, defaultValue: 'disable', description: 'Remove-as-disable (same as ApplyAllInput.UnselectedAction): "disable" (default) disables entity maps whose object is absent from each connector\'s selection; "ignore" leaves them untouched.' }) UnselectedAction?: string;
}

@ObjectType()
class ApplyAllBatchConnectorResult {
    @Field() CompanyIntegrationID: string;
    @Field() IntegrationName: string;
    @Field() Success: boolean;
    @Field() Message: string;
    @Field(() => [ApplyAllEntityMapCreated], { nullable: true }) EntityMapsCreated?: ApplyAllEntityMapCreated[];
    @Field({ nullable: true }) SyncRunID?: string;
    @Field({ nullable: true }) ScheduledJobID?: string;
    @Field(() => [String], { nullable: true }) Warnings?: string[];
}

@ObjectType()
class ApplyAllBatchOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    @Field(() => [ApplyAllBatchConnectorResult]) ConnectorResults: ApplyAllBatchConnectorResult[];
    @Field(() => [RSUStepOutput], { nullable: true }) PipelineSteps?: RSUStepOutput[];
    @Field({ nullable: true }) GitCommitSuccess?: boolean;
    @Field({ nullable: true }) APIRestarted?: boolean;
    @Field() SuccessCount: number;
    @Field() FailureCount: number;
}

// ─── Delete Connection Output ────────────────────────────────────────────────

@ObjectType()
class DeleteConnectionOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    @Field({ nullable: true }) EntityMapsDeleted?: number;
    @Field({ nullable: true }) FieldMapsDeleted?: number;
    @Field({ nullable: true }) SchedulesDeleted?: number;
    @Field({ nullable: true }) CredentialDeleted?: boolean;
}

// ─── Schema Evolution Output ─────────────────────────────────────────────────

@ObjectType()
class SchemaEvolutionOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    @Field() HasChanges: boolean;
    @Field({ nullable: true }) AddedColumns?: number;
    @Field({ nullable: true }) ModifiedColumns?: number;
    @Field(() => [RSUStepOutput], { nullable: true }) Steps?: RSUStepOutput[];
    @Field({ nullable: true }) GitCommitSuccess?: boolean;
    @Field({ nullable: true }) APIRestarted?: boolean;
    @Field(() => [String], { nullable: true }) Warnings?: string[];
    /** Refresh diff: objects newly present in this resolution (tables created; EM/EFMs created DISABLED unless autoEnableNewObjects). */
    @Field(() => [String], { nullable: true }) NewObjects?: string[];
    /** Refresh diff: objects absent from this resolution — their EM/EFMs were disabled (data kept). */
    @Field(() => [String], { nullable: true }) RemovedObjects?: string[];
    /** DAG cascade (cascadeRemoveDependents=true): still-active dependents of removed objects that were force-disabled with them (transitive closure; data kept, re-add re-enables). */
    @Field(() => [String], { nullable: true }) CascadeRemovedObjects?: string[];
    /** Continuing objects whose column set / constraints changed this run. */
    @Field(() => [String], { nullable: true }) ChangedObjects?: string[];
    /** U10 — objects whose Pull watermark was reset so the next sync backfills the schema change. */
    @Field(() => [String], { nullable: true }) WatermarksReset?: string[];
    /**
     * Objects whose stored rows were CLEARED because the connector changed what identifies a row.
     * Reported separately from WatermarksReset: a reset means "fetch it all again", this means
     * "what was here could not be reconciled with the source and has been rebuilt from it".
     */
    @Field(() => [String], { nullable: true }) RekeyedObjects?: string[];
    /**
     * Custom columns the source has been sending that are still sitting in the overflow JSON,
     * offered here so a schema refresh is where you see them.
     *
     * everything.txt: promoting one "requires that the user accepts" it, so this is REPORT-ONLY.
     * Pass the column names back in `acceptCustomColumns` to actually materialise them — in the
     * same migration and the same restart as the refresh's own DDL.
     */
    @Field(() => [CustomColumnCandidate], { nullable: true }) CustomColumnCandidates?: CustomColumnCandidate[];
    /** The accepted columns that were folded into this run's migration. */
    @Field(() => [PromotedColumn], { nullable: true }) PromotedColumns?: PromotedColumn[];
}

// ─── Connector Capabilities Output Type ─────────────────────────────────────

/**
 * One tunable setting, described by the connector.
 *
 * Exists so a surface can render the settings for a connection it knows nothing about, and so the
 * DEFAULT it shows is the engine's real one. The alternative — a hardcoded list per surface — is
 * how a sample size of 500 came to be shown and stamped against an engine whose default is 50.
 */
@ObjectType()
class ConnectorSettingOutput {
    @Field() Key: string;
    @Field() Label: string;
    @Field() Group: string;
    @Field() Type: string;
    @Field(() => [String], { nullable: true }) Options?: string[];
    /** JSON-encoded: the value is polymorphic per setting, and Type says how to read it. */
    @Field({ nullable: true }) DefaultJSON?: string;
    @Field(() => Float, { nullable: true }) Min?: number;
    @Field(() => Float, { nullable: true }) Max?: number;
    /** 'basic' | 'advanced' | 'expert' — how a surface decides what to show. */
    @Field() Tier: string;
    /** 'connection' | 'object' */
    @Field() AppliesTo: string;
    @Field() Description: string;
    @Field() Sensitive: boolean;
}

@ObjectType()
class ConnectorSettingsSchemaOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    @Field(() => [ConnectorSettingOutput]) Settings: ConnectorSettingOutput[];
}

@ObjectType()
class ConnectorCapabilitiesOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    @Field({ nullable: true }) SupportsGet?: boolean;
    @Field({ nullable: true }) SupportsCreate?: boolean;
    @Field({ nullable: true }) SupportsUpdate?: boolean;
    @Field({ nullable: true }) SupportsDelete?: boolean;
    @Field({ nullable: true }) SupportsSearch?: boolean;
}

// --- Connector Discovery Output Types ---

@ObjectType()
class ConnectorInfoOutput {
    @Field() IntegrationID: string;
    @Field() Name: string;
    @Field({ nullable: true }) Description?: string;
    @Field({ nullable: true }) ClassName?: string;
    @Field() IsActive: boolean;
}

@ObjectType()
class DiscoverConnectorsOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    @Field(() => [ConnectorInfoOutput], { nullable: true }) Connectors?: ConnectorInfoOutput[];
}

// --- Field Map List Output Types ---

@ObjectType()
class FieldMapSummaryOutput {
    @Field() ID: string;
    @Field() EntityMapID: string;
    @Field({ nullable: true }) SourceFieldName?: string;
    @Field({ nullable: true }) DestinationFieldName?: string;
    @Field({ nullable: true }) Status?: string;
}

@ObjectType()
class ListFieldMapsOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    @Field(() => [FieldMapSummaryOutput], { nullable: true }) FieldMaps?: FieldMapSummaryOutput[];
}

// --- Output Types ---

@ObjectType()
class ExternalObjectOutput {
    @Field({ nullable: true })
    ID?: string;

    @Field()
    Name: string;

    @Field()
    Label: string;

    @Field()
    SupportsIncrementalSync: boolean;

    @Field()
    SupportsWrite: boolean;
}

@ObjectType()
class DiscoverObjectsOutput {
    @Field()
    Success: boolean;

    @Field()
    Message: string;

    @Field(() => [ExternalObjectOutput], { nullable: true })
    Objects?: ExternalObjectOutput[];
}

@ObjectType()
class ExternalFieldOutput {
    @Field()
    Name: string;

    @Field()
    Label: string;

    @Field()
    DataType: string;

    @Field()
    IsRequired: boolean;

    @Field()
    IsUniqueKey: boolean;

    @Field()
    IsReadOnly: boolean;
}

@ObjectType()
class DiscoverFieldsOutput {
    @Field()
    Success: boolean;

    @Field()
    Message: string;

    @Field(() => [ExternalFieldOutput], { nullable: true })
    Fields?: ExternalFieldOutput[];
}

@ObjectType()
class ConnectionTestOutput {
    @Field()
    Success: boolean;

    @Field()
    Message: string;

    @Field(() => String, { nullable: true })
    ServerVersion?: string;
}

// ─── Refresh Connector Schema (Phase 0 v5.39.x) ─────────────────────────────
// Invokes IntegrationConnectorCreationPipeline.Run() which drives
// TestConnection → IntrospectSchema (parallel describe) →
// PersistDiscoveredSchema (overlay precedence: declared wins for semantic,
// discovered wins for technical) → SoftPKClassifier (4-tier cascade) and emits
// structured progress events the operator can grep in the MJAPI log file:
//   "event":"discovery.object.added"  with source: Declared | Discovered | Custom
//   "event":"discovery.field.added"   ditto
//   "event":"pk.classifier.invoked"   per object missing an explicit PK
//   "event":"pk.classifier.result"    the classifier's verdict + strategy + reason
//   "event":"entity.generated"        IO has a PK → eligible for MJ entity generation
//   "event":"entity.skipped-no-pk"    IO has NO PK → not eligible, deferred
//
// Per-run JSONL artifacts also land at:
//   <cwd>/logs/integration-runs/<runID>/{manifest,progress,result}.json

@ObjectType()
class RefreshConnectorSchemaPKVerdictOutput {
    @Field() ObjectName: string;
    @Field() Confident: boolean;
    @Field({ nullable: true }) Nominee?: string;
    @Field() Confidence: number;
    @Field() Strategy: string;
    @Field() Reason: string;
}

@ObjectType()
class RefreshConnectorSchemaOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    @Field() RunID: string;
    @Field({ nullable: true }) ObjectsCreated?: number;
    @Field({ nullable: true }) ObjectsUpdated?: number;
    @Field({ nullable: true }) FieldsCreated?: number;
    @Field({ nullable: true }) FieldsUpdated?: number;
    @Field(() => [RefreshConnectorSchemaPKVerdictOutput], { nullable: true }) PKVerdicts?: RefreshConnectorSchemaPKVerdictOutput[];
    @Field(() => [String], { nullable: true }) UnresolvedObjects?: string[];
    @Field({ nullable: true }) FailureMessage?: string;
}

/**
 * The reply to a DETACHED discovery start. Deliberately a different shape from
 * RefreshConnectorSchemaOutput: that one reports real counts because it waited, and handing back
 * placeholder zeros from a run that has not begun is exactly the confusion this type avoids.
 */
@ObjectType()
class StartSchemaRefreshOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    /** Tail this with IntegrationTailRunEvents. 'not-started' when Success is false. */
    @Field() RunID: string;
    @Field() InProgress: boolean;
    /** Set when the refusal was a lock: names what is holding it, so the UI can say why. */
    @Field({ nullable: true }) BlockedBy?: string;
}

// ─── Generate Integration Action (on-demand Integration-as-Actions) ─────────
// Generates + persists a strongly-typed Action (DriverClass='IntegrationActionExecutor')
// for one integration/object/verb (or all applicable verbs when verb is omitted) via
// the engine's IntegrationActionGenerator. Idempotent on the deterministic Action Name
// "<Integration> - <Verb> <DisplayName>": a matching Action is reused (AlreadyExisted=true)
// and its params/result codes reconciled rather than duplicated.

@ObjectType()
class IntegrationGenerateActionResult {
    @Field() Success: boolean;
    @Field({ nullable: true }) ActionID?: string;
    @Field({ nullable: true }) ActionName?: string;
    @Field() AlreadyExisted: boolean;
    @Field({ nullable: true }) Verb?: string;
    @Field({ nullable: true }) ObjectName?: string;
    @Field() Message: string;
}

@ObjectType()
class IntegrationGenerateActionOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    @Field(() => [IntegrationGenerateActionResult], { nullable: true }) Results?: IntegrationGenerateActionResult[];
}

// --- Preview Data Types ---

@ObjectType()
class PreviewRecordOutput {
    @Field(() => String)
    Data: string; // JSON-serialized record fields
}

@ObjectType()
class PreviewDataOutput {
    @Field()
    Success: boolean;

    @Field()
    Message: string;

    @Field(() => [PreviewRecordOutput], { nullable: true })
    Records?: PreviewRecordOutput[];
}

// --- Schema Preview Types ---

@InputType()
class SchemaPreviewObjectInput {
    @Field({ nullable: true, description: 'Source object name. Required if SourceObjectID is not provided.' })
    SourceObjectName: string;

    @Field({ nullable: true, description: 'Source object ID (IntegrationObject.ID). Takes priority over SourceObjectName when provided.' })
    SourceObjectID?: string;

    @Field()
    SchemaName: string;

    @Field()
    TableName: string;

    @Field()
    EntityName: string;

    @Field(() => [String], { nullable: true, description: 'Optional field selection. If provided, only these source fields are included. Default = all fields.' })
    Fields?: string[];
}

@ObjectType()
class SchemaPreviewFileOutput {
    @Field()
    FilePath: string;

    @Field()
    Content: string;

    @Field()
    Description: string;
}

@ObjectType()
class SchemaPreviewOutput {
    @Field()
    Success: boolean;

    @Field()
    Message: string;

    @Field(() => [SchemaPreviewFileOutput], { nullable: true })
    Files?: SchemaPreviewFileOutput[];

    @Field(() => [String], { nullable: true })
    Warnings?: string[];
}

// --- Default Configuration Types ---

@ObjectType()
class DefaultFieldMappingOutput {
    @Field()
    SourceFieldName: string;

    @Field()
    DestinationFieldName: string;

    @Field({ nullable: true })
    IsKeyField?: boolean;
}

@ObjectType()
class DefaultObjectConfigOutput {
    @Field()
    SourceObjectName: string;

    @Field()
    TargetTableName: string;

    @Field()
    TargetEntityName: string;

    @Field()
    SyncEnabled: boolean;

    @Field(() => [DefaultFieldMappingOutput])
    FieldMappings: DefaultFieldMappingOutput[];
}

@ObjectType()
class DefaultConfigOutput {
    @Field()
    Success: boolean;

    @Field()
    Message: string;

    @Field({ nullable: true })
    DefaultSchemaName?: string;

    @Field(() => [DefaultObjectConfigOutput], { nullable: true })
    DefaultObjects?: DefaultObjectConfigOutput[];
}

// ─── Integration Management Input/Output Types ─────────────────────────────

@InputType()
class CreateConnectionInput {
    @Field() IntegrationID: string;
    @Field() CompanyID: string;
    @Field() CredentialTypeID: string;
    @Field() CredentialName: string;
    /**
     * The credential payload being connected, as a JSON string.
     *
     * `@NoLog` is load-bearing here, not decorative. This field does NOT map to an
     * entity column — the resolver assigns it onto `MJ: Credentials`.`Values`
     * (which IS `Encrypt=true`) in procedural code further down. The metadata-driven
     * half of the redactor keys off entity columns, so it cannot see this field, and
     * without the mark the variables log emits the credential in plaintext.
     */
    @Field() @NoLog CredentialValues: string;
    @Field({ nullable: true }) ExternalSystemID?: string;
    @Field({ nullable: true }) Configuration?: string;
    @Field({ nullable: true, description: "Optional SQL-safe instance slug (e.g., sidecar, bluecypress) identifying this connection instance." }) InstanceCode?: string;
    @Field({ nullable: true, description: "Storage layout mode: 'Shared' (default) or 'Per Instance'." }) StorageMode?: string;
}

@ObjectType()
class CreateConnectionPipelineSummary {
    @Field() RunID: string;
    /**
     * True when the pipeline was launched detached (`awaitSchemaRefresh: false`) and is STILL RUNNING —
     * every count below is a placeholder zero, not a result. Tail `RunID` via IntegrationTailRunEvents
     * (or the IntegrationProgress subscription, kind='ConnectorCreation') for the real outcome.
     */
    @Field() InProgress: boolean;
    /**
     * Whether the refresh pipeline itself succeeded. A pipeline that fails at ConnectionTest still
     * RETURNS (it does not throw), with every count at zero — so counts alone cannot distinguish
     * "found nothing to change" from "never got past the credential check". Always false while
     * `InProgress` is true: a detached run's outcome is not known yet.
     */
    @Field() Succeeded: boolean;
    /** The pipeline's own failure reason when `Succeeded` is false and the run has finished. */
    @Field({ nullable: true }) FailureMessage?: string;
    @Field() ObjectsCreated: number;
    @Field() ObjectsUpdated: number;
    @Field() FieldsCreated: number;
    @Field() FieldsUpdated: number;
    @Field(() => [String]) UnresolvedObjects: string[];
    @Field(() => [RefreshConnectorSchemaPKVerdictOutput], { nullable: true }) PKVerdicts?: RefreshConnectorSchemaPKVerdictOutput[];
}

@ObjectType()
class CreateConnectionOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    @Field({ nullable: true }) CompanyIntegrationID?: string;
    @Field({ nullable: true }) CredentialID?: string;
    @Field({ nullable: true }) ConnectionTestSuccess?: boolean;
    @Field({ nullable: true }) ConnectionTestMessage?: string;
    /**
     * Schema-refresh pipeline result. Populated when the resolver auto-runs
     * IntegrationConnectorCreationPipeline after a successful TestConnection.
     * Use to drive the wizard's next step (show user how many IOs were live-
     * discovered, what's still PK-less, etc).
     */
    @Field(() => CreateConnectionPipelineSummary, { nullable: true }) SchemaRefresh?: CreateConnectionPipelineSummary;
}

@ObjectType()
class MutationResultOutput {
    @Field() Success: boolean;
    @Field() Message: string;
}

/**
 * Deactivate returns more than a boolean because pausing a connection is not one act.
 *
 * A caller has to be able to tell "paused, and the sync you were watching is stopping" from
 * "paused, and the sync you were watching will run to completion in a process I cannot reach".
 * Both are successful pauses. Only one of them means the work has stopped, and a UI that says
 * "stopping" for the second is lying to the operator about the state of their data.
 */
@ObjectType()
class DeactivateConnectionOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    /** How many scheduled jobs this pause actually moved from Active to Paused. */
    @Field(() => Int) SchedulesPaused: number;
    /** The live sync run at the moment of pause, when there was one. */
    @Field({ nullable: true }) InFlightSyncRunID?: string;
    /** True when a live run existed AND a cancel was signalled for it. */
    @Field() CancelRequested: boolean;
    /** 'durable' | 'this-process' | 'unknown' | 'none' — see ConnectionPause.DescribeCancelScope. */
    @Field() CancelScope: string;
}

// ─── Typed sync-config (rate-limit / concurrency / time-budget as STRUCTURED fields, not a raw
//     Configuration JSON blob). These map to the CompanyIntegration.Configuration keys the engine
//     reads at runtime, so they are customizable per-connection via the API instead of hidden code
//     constants. Set merges (preserves other Configuration keys); Get reads them back typed. ──────
@InputType()
class IntegrationSyncConfigInput {
    @Field(() => Int, { nullable: true, description: 'Entity maps processed concurrently within a dependency layer (clamped 1-16). Default 1 (sequential).' }) SyncConcurrency?: number;
    @Field(() => Int, { nullable: true, description: 'Upper bound the per-layer AIMD controller ramps toward. Default = connector MaxConcurrencyHint.' }) MaxConcurrency?: number;
    @Field(() => Float, { nullable: true, description: 'Override the source rate limit (requests/sec). Default = connector RateLimitPolicy / derived.' }) RateLimitTokensPerSec?: number;
    @Field(() => Int, { nullable: true, description: 'Override the rate-limiter burst capacity (tokens).' }) RateLimitBurst?: number;
    @Field(() => Boolean, { nullable: true, description: '§4 cross-layer pipelining: a child map starts when ITS parents finish, not the whole layer.' }) CrossLayerPipeline?: boolean;
    @Field(() => Boolean, { nullable: true, description: 'Merkle/partition hash-diff reconcile for watermark-less change detection (buffers the set in RAM).' }) PartitionReconcile?: boolean;
    @Field(() => Int, { nullable: true, description: 'Time budget (ms) for stage-2 streaming field discovery before it stops and uses what it gathered.' }) DiscoveryTimeBudgetMs?: number;
    @Field(() => Int, { nullable: true, description: 'Per-page FetchChanges timeout (ms). Raise it for a connector that fans out one request per parent record, whose page time scales with BatchSize. Wins over the connector\'s own FetchChangesTimeoutMs; unset = the connector\'s value, else the framework default (30000).' }) FetchTimeoutMs?: number;
    @Field(() => Int, { nullable: true, description: 'Batch size for stage-2 streaming field discovery (records per FetchChanges page). Default 500.' }) DiscoveryBatchSize?: number;
    @Field(() => Int, { nullable: true, description: 'Max records sampled in stage-2 streaming field discovery (a column corpus + PK guess; NOT a full scan). Default 500.' }) DiscoveryMaxRecords?: number;
    @Field(() => Boolean, { nullable: true, description: '§7 Comprehensive refresh deactivates Declared objects/fields ABSENT from an AUTHORITATIVE discovery (reversible). Default false.' }) DeactivateAbsent?: boolean;
    // NOTE: §B table/column caps (MJ_INTEGRATION_MAX_TABLES / _MAX_COLUMNS_PER_TABLE) are DELIBERATELY NOT here —
    // they are operator/env guardrails, not per-connection user settings (a user-raisable cap is toothless).
}

@ObjectType()
class IntegrationSyncConfigOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    @Field(() => Int, { nullable: true }) SyncConcurrency?: number;
    @Field(() => Int, { nullable: true }) MaxConcurrency?: number;
    @Field(() => Float, { nullable: true }) RateLimitTokensPerSec?: number;
    @Field(() => Int, { nullable: true }) RateLimitBurst?: number;
    @Field(() => Boolean, { nullable: true }) CrossLayerPipeline?: boolean;
    @Field(() => Boolean, { nullable: true }) PartitionReconcile?: boolean;
    @Field(() => Int, { nullable: true }) DiscoveryTimeBudgetMs?: number;
    @Field(() => Int, { nullable: true }) FetchTimeoutMs?: number;
    @Field(() => Int, { nullable: true }) DiscoveryBatchSize?: number;
    @Field(() => Int, { nullable: true }) DiscoveryMaxRecords?: number;
    @Field(() => Boolean, { nullable: true }) DeactivateAbsent?: boolean;
}

@ObjectType()
class CustomColumnCandidate {
    @Field() EntityName: string;
    /** The source field key as captured in the overflow column. */
    @Field() SourceKey: string;
    /** The sanitized, collision-resolved column name that would be created. */
    @Field() ColumnName: string;
    /** Inferred schema-field type family ('string' | 'number' | 'boolean' | 'datetime'). */
    @Field() InferredType: string;
    /** true = the real column does not exist yet (ADD COLUMN); false = recovery (column exists, mapping missing). */
    @Field() NeedsColumn: boolean;
}

@ObjectType()
class CustomColumnCandidatesOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    @Field(() => [CustomColumnCandidate]) Candidates: CustomColumnCandidate[];
}

@ObjectType()
class PromotedColumn {
    @Field() EntityName: string;
    @Field() ColumnName: string;
}

@ObjectType()
class PromoteCustomColumnsOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    @Field() Promoted: boolean;
    @Field(() => [PromotedColumn]) ColumnsAdded: PromotedColumn[];
    /** true when an RSU schema change ran (a server restart may be pending to expose the new columns). */
    @Field() SchemaUpdatePending: boolean;
}

@InputType()
class FieldMapInput {
    @Field() SourceFieldName: string;
    @Field() DestinationFieldName: string;
    @Field({ nullable: true, defaultValue: false }) IsKeyField?: boolean;
    @Field({ nullable: true, defaultValue: false }) IsRequired?: boolean;
}

@InputType()
class EntityMapInput {
    @Field() ExternalObjectName: string;
    @Field({ nullable: true }) EntityName?: string;
    @Field({ nullable: true }) EntityID?: string;
    @Field({ nullable: true, defaultValue: 'Pull' }) SyncDirection?: string;
    @Field({ nullable: true, defaultValue: 0 }) Priority?: number;
    /** Per-map engine config JSON (e.g. {"partitionReconcile":true,"partitionCount":256}). GQL-set so it's the source of truth. */
    @Field({ nullable: true }) Configuration?: string;
    @Field(() => [FieldMapInput], { nullable: true }) FieldMaps?: FieldMapInput[];
}

@ObjectType()
class EntityMapCreatedOutput {
    @Field() EntityMapID: string;
    @Field() ExternalObjectName: string;
    @Field() FieldMapCount: number;
}

@ObjectType()
class CreateEntityMapsOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    @Field(() => [EntityMapCreatedOutput], { nullable: true }) Created?: EntityMapCreatedOutput[];
}

@ObjectType()
class StartSyncOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    @Field({ nullable: true }) RunID?: string;
}

@ObjectType()
class WriteRecordOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    @Field({ nullable: true }) ExternalID?: string;
    @Field({ nullable: true }) StatusCode?: number;
}

@InputType()
class CreateScheduleInput {
    @Field() CompanyIntegrationID: string;
    @Field() Name: string;
    @Field() CronExpression: string;
    @Field({ nullable: true }) Timezone?: string;
    @Field({ nullable: true }) Description?: string;
    @Field({ nullable: true }) SyncDirection?: string;
    @Field({ nullable: true }) FullSync?: boolean;
    /** §13 — 'sync' (default; moves data via RunSync) or 'discovery' (schema-only RefreshConnectorSchema on cron, evolving the IO/IOF catalog — no RSU, no data sync). */
    @Field({ nullable: true, defaultValue: 'sync' }) JobKind?: string;
    /** Discovery-job only: deactivate objects/fields absent from an authoritative refresh (reversible). Default true. */
    @Field({ nullable: true }) DeactivateAbsent?: boolean;
}

@ObjectType()
class CreateScheduleOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    @Field({ nullable: true }) ScheduledJobID?: string;
}

@ObjectType()
class ScheduleSummaryOutput {
    @Field() ID: string;
    @Field() Name: string;
    @Field({ nullable: true }) Status?: string;
    @Field({ nullable: true }) CronExpression?: string;
    @Field({ nullable: true }) Timezone?: string;
    @Field({ nullable: true }) NextRunAt?: string;
    @Field({ nullable: true }) LastRunAt?: string;
    @Field({ nullable: true }) RunCount?: number;
    @Field({ nullable: true }) SuccessCount?: number;
    @Field({ nullable: true }) FailureCount?: number;
}

@ObjectType()
class ListSchedulesOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    @Field(() => [ScheduleSummaryOutput], { nullable: true }) Schedules?: ScheduleSummaryOutput[];
}

@InputType()
class EntityMapUpdateInput {
    @Field() EntityMapID: string;
    @Field({ nullable: true }) SyncDirection?: string;
    @Field({ nullable: true }) Priority?: number;
    @Field({ nullable: true }) Status?: string;
    /** Per-map engine config JSON (e.g. {"partitionReconcile":true}). GQL is the source of truth. */
    @Field({ nullable: true }) Configuration?: string;
}

@ObjectType()
class EntityMapSummaryOutput {
    @Field() ID: string;
    @Field({ nullable: true }) EntityID?: string;
    @Field({ nullable: true }) Entity?: string;
    @Field({ nullable: true }) ExternalObjectName?: string;
    @Field({ nullable: true }) SyncDirection?: string;
    @Field({ nullable: true }) Priority?: number;
    @Field({ nullable: true }) Status?: string;
    /** Per-map engine config JSON (partitionReconcile, etc.) so callers can read the source of truth. */
    @Field({ nullable: true }) Configuration?: string;
}

@ObjectType()
class ListEntityMapsOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    @Field(() => [EntityMapSummaryOutput], { nullable: true }) EntityMaps?: EntityMapSummaryOutput[];
}

@ObjectType()
class IntegrationStatusOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    @Field({ nullable: true }) IsActive?: boolean;
    @Field({ nullable: true }) IntegrationName?: string;
    @Field({ nullable: true }) CompanyIntegrationID?: string;
    @Field({ nullable: true }) TotalEntityMaps?: number;
    @Field({ nullable: true }) ActiveEntityMaps?: number;
    @Field({ nullable: true }) LastRunStatus?: string;
    @Field({ nullable: true }) LastRunStartedAt?: string;
    @Field({ nullable: true }) LastRunEndedAt?: string;
    @Field({ nullable: true }) ScheduleEnabled?: boolean;
    // RSU pipeline state
    @Field({ nullable: true }) RSUEnabled?: boolean;
    @Field({ nullable: true }) RSURunning?: boolean;
    @Field({ nullable: true }) RSUOutOfSync?: boolean;
    @Field({ nullable: true }) RSULastRunAt?: string;
    @Field({ nullable: true }) RSULastRunResult?: string;
}

@ObjectType()
class SyncRunEntityDetail {
    @Field() EntityName: string;
    @Field() InsertCount: number;
    @Field() UpdateCount: number;
    @Field() SkipCount: number;
    @Field() ErrorCount: number;
}

@ObjectType()
class SyncRunSummaryOutput {
    @Field() ID: string;
    @Field({ nullable: true }) Status?: string;
    @Field({ nullable: true }) StartedAt?: string;
    @Field({ nullable: true }) EndedAt?: string;
    @Field({ nullable: true }) TotalRecords?: number;
    @Field({ nullable: true }) RunByUserID?: string;
    @Field(() => [SyncRunEntityDetail], { nullable: true }) EntityDetails?: SyncRunEntityDetail[];
}

@ObjectType()
class SyncHistoryOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    @Field(() => [SyncRunSummaryOutput], { nullable: true }) Runs?: SyncRunSummaryOutput[];
    /** Total runs for this connection, so a pager can size itself without fetching every row. */
    @Field({ nullable: true }) TotalKnown?: number;
    /** True when rows exist beyond this page. */
    @Field({ nullable: true }) HasMore?: boolean;
}

@ObjectType()
class MapProgressOutput {
    @Field() EntityMapID: string;
    @Field() EntityName: string;
    @Field(() => Int) Processed: number;
    @Field(() => Int) Created: number;
    @Field(() => Int) Updated: number;
    @Field(() => Int) Deleted: number;
    @Field(() => Int) Skipped: number;
    @Field(() => Int) Errored: number;
    @Field() Completed: boolean;
}

@ObjectType()
class OperationProgressOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    @Field({ nullable: true }) OperationType?: string; // 'sync' | 'rsu' | 'none'
    @Field({ nullable: true }) IsRunning?: boolean;
    @Field({ nullable: true }) RunID?: string;
    @Field({ nullable: true }) Status?: string;
    @Field({ nullable: true }) CurrentEntity?: string;
    @Field({ nullable: true }) EntityMapsTotal?: number;
    @Field({ nullable: true }) EntityMapsCompleted?: number;
    @Field({ nullable: true }) RecordsProcessed?: number;
    @Field({ nullable: true }) RecordsCreated?: number;
    @Field({ nullable: true }) RecordsUpdated?: number;
    @Field({ nullable: true }) RecordsDeleted?: number;
    @Field({ nullable: true }) RecordsErrored?: number;
    /** Records the sync chose not to write because the content hash matched. */
    @Field({ nullable: true }) RecordsSkipped?: number;
    @Field(() => [MapProgressOutput], { nullable: true }) Maps?: MapProgressOutput[];
    @Field({ nullable: true }) RSUStep?: string;
    @Field({ nullable: true }) RSURunning?: boolean;
    /** U11 — 1-based index of the current RSU step (determinate stepper). */
    @Field(() => Int, { nullable: true }) RSUStepIndex?: number;
    /** U11 — expected total RSU steps for the in-flight run. */
    @Field(() => Int, { nullable: true }) RSUStepTotal?: number;
    @Field({ nullable: true }) ElapsedMs?: number;
    @Field({ nullable: true }) StartedAt?: string;
}

@ObjectType()
class ActiveOperationOutput {
    /** 'sync' | 'rsu' | 'discovery' | 'maintenance' */
    @Field() Kind: string;
    /**
     * 'connection' when this operation provably belongs to the requested connection;
     * 'workspace' when it is process-wide and cannot be attributed to one. The UI must not claim a
     * workspace-scoped RSU belongs to the connector being viewed - that mislabelling is why an
     * unrelated schema update read as "your connector is building".
     */
    @Field() Scope: string;
    @Field() Label: string;
    @Field({ nullable: true }) RunID?: string;
    @Field({ nullable: true }) StartedAt?: Date;
    @Field({ nullable: true }) StepLabel?: string;
    @Field(() => Int, { nullable: true }) StepIndex?: number;
    @Field(() => Int, { nullable: true }) StepTotal?: number;
    @Field(() => Int, { nullable: true }) RecordsCreated?: number;
    @Field(() => Int, { nullable: true }) RecordsUpdated?: number;
    @Field(() => Int, { nullable: true }) RecordsDeleted?: number;
    @Field(() => Int, { nullable: true }) RecordsSkipped?: number;
    @Field(() => Int, { nullable: true }) RecordsErrored?: number;
    /** Only a sync can be cancelled, and only from the process running it. */
    @Field() Cancellable: boolean;
}

@ObjectType()
class ActiveOperationsOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    @Field(() => [ActiveOperationOutput], { nullable: true }) Operations?: ActiveOperationOutput[];
    /** What holds this connection's maintenance lock, if anything. */
    @Field({ nullable: true }) MaintenanceLockReason?: string;
}

@ObjectType()
class ResourcePressureFindingOutput {
    @Field() Code: string;
    @Field() Message: string;
}

@ObjectType()
class ResourcePressureOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    @Field(() => Float, { nullable: true }) HeapUsedFraction?: number;
    @Field(() => Float, { nullable: true }) HeapUsedMB?: number;
    @Field(() => Float, { nullable: true }) HeapLimitMB?: number;
    @Field(() => Float, { nullable: true }) ResidentMB?: number;
    /**
     * Resident set as a fraction of HOST memory, plus the host totals it is derived from.
     *
     * ResidentMB alone is a number with no denominator: a client cannot tell whether 3,478 MB is
     * comfortable or one step from a SIGKILL without knowing the box. It was the latter on the
     * sandbox on 2026-09-14 — 3,478 MB of 3,830 MB, killed by the kernel, while HeapUsedFraction
     * (the only judgeable number this type exposed) sat unremarkable because `--max-old-space-size`
     * bounds V8's old space and not the response buffers that actually filled the machine.
     */
    @Field(() => Float, { nullable: true }) ResidentFraction?: number;
    @Field(() => Float, { nullable: true }) HostMemTotalMB?: number;
    @Field(() => Float, { nullable: true }) HostMemAvailableMB?: number;
    @Field(() => Float, { nullable: true }) ArtifactDiskFreeMB?: number;
    @Field(() => Float, { nullable: true }) WorkDirFreeMB?: number;
    @Field(() => Int, { nullable: true }) ActiveSyncCount?: number;
    /** Empty when nothing is under pressure. Ordered most severe first. */
    @Field(() => [ResourcePressureFindingOutput], { nullable: true }) Findings?: ResourcePressureFindingOutput[];
}

// ── STRUCTURED RUN ARTIFACTS (durable JSONL progress streams) ─────────
// These expose the IntegrationProgressReader over GraphQL so a tenant can ask,
// at any time, "what exactly happened (or is happening) on this run?" — backed
// by the append-only <cwd>/logs/integration-runs/<runID>/progress.jsonl files
// that survive an MJAPI restart and grow as the run progresses. Poll
// IntegrationTailRunEvents(runID, sinceSeq) to follow a live run incrementally.

@ObjectType()
class IntegrationRunCountsOutput {
    @Field({ nullable: true }) Processed?: number;
    @Field({ nullable: true }) Succeeded?: number;
    @Field({ nullable: true }) Failed?: number;
    @Field({ nullable: true }) Skipped?: number;
    @Field({ nullable: true }) TotalKnown?: number;
}

@ObjectType()
class IntegrationRunSummaryArtifactOutput {
    @Field() RunID: string;
    @Field() RunKind: string;
    @Field({ nullable: true }) IntegrationID?: string;
    @Field({ nullable: true }) CompanyIntegrationID?: string;
    /**
     * Every connection the run touched. Populated for runs that can span more than one (an RSU
     * batch); `CompanyIntegrationID` above is set only when this holds exactly one. A client should
     * read this rather than the singular field when it needs to know what a run covers.
     */
    @Field(() => [String], { nullable: true }) CompanyIntegrationIDs?: string[];
    @Field({ nullable: true }) ObjectName?: string;
    @Field({ nullable: true }) TriggerType?: string;
    @Field() StartedAt: string;
    @Field() IsInFlight: boolean;
    @Field() EventCount: number;
    @Field({ nullable: true }) Success?: boolean;
    @Field({ nullable: true }) ExitReason?: string;
    @Field({ nullable: true }) CompletedAt?: string;
    @Field({ nullable: true }) DurationMs?: number;
    @Field({ nullable: true }) LatestEventType?: string;
    @Field({ nullable: true }) LatestMessage?: string;
    @Field(() => IntegrationRunCountsOutput, { nullable: true }) Counts?: IntegrationRunCountsOutput;
    /** Count of non-fatal warnings surfaced during the run (e.g. a second-layer object that found zero parents). Warnings never fail the run, but they make silent-empty conditions visible. */
    @Field({ nullable: true }) WarningCount?: number;
    /** Human-readable warnings ("[CODE] stage: message") so a tenant can see exactly what was flagged without paging the full event stream. */
    @Field(() => [String], { nullable: true }) Warnings?: string[];
}

@ObjectType()
class IntegrationRunEventOutput {
    @Field() Ts: string;
    @Field() Seq: number;
    @Field() EventType: string;
    @Field({ nullable: true }) Level?: string;
    @Field({ nullable: true }) Stage?: string;
    @Field({ nullable: true }) Message?: string;
    @Field(() => IntegrationRunCountsOutput, { nullable: true }) Counts?: IntegrationRunCountsOutput;
    /** Subsystem-specific payload, JSON-encoded (clients JSON.parse). */
    @Field({ nullable: true }) DataJSON?: string;
    /** Resumable-state payload on checkpoint events, JSON-encoded. */
    @Field({ nullable: true }) ResumableStateJSON?: string;
}

@ObjectType()
class IntegrationListRunsOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    @Field(() => [IntegrationRunSummaryArtifactOutput], { nullable: true }) Runs?: IntegrationRunSummaryArtifactOutput[];
    /** Feed back as `offset` for the next page. Absent when there is no next page. */
    @Field({ nullable: true }) NextOffset?: number;
    /** True when the store holds more runs past this page. */
    @Field({ nullable: true }) HasMore?: boolean;
}

@ObjectType()
class IntegrationRunDetailOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    @Field(() => IntegrationRunSummaryArtifactOutput, { nullable: true }) Run?: IntegrationRunSummaryArtifactOutput;
    @Field(() => [String], { nullable: true }) Errors?: string[];
}

@ObjectType()
class IntegrationRunEventsOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    @Field(() => [IntegrationRunEventOutput], { nullable: true }) Events?: IntegrationRunEventOutput[];
    /** Highest sequence returned — pass back as sinceSeq to poll for more. */
    @Field() LatestSeq: number;
    /** True while the run is still active — keep polling until false. */
    @Field() IsInFlight: boolean;
}

// Sync progress is now tracked inside IntegrationEngine itself via IntegrationEngine.GetSyncProgressAsync()

@ObjectType()
class ConnectionSummaryOutput {
    @Field() ID: string;
    @Field() IntegrationName: string;
    @Field() IntegrationID: string;
    @Field() CompanyID: string;
    @Field({ nullable: true }) Company?: string;
    @Field() IsActive: boolean;
    @Field() ScheduleEnabled: boolean;
    @Field({ nullable: true }) CronExpression?: string;
    @Field({ nullable: true }) InstanceCode?: string;
    @Field({ nullable: true }) StorageMode?: string;
    @Field() CreatedAt: string;
}

@ObjectType()
class ListConnectionsOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    @Field(() => [ConnectionSummaryOutput], { nullable: true }) Connections?: ConnectionSummaryOutput[];
}

// --- Resolver ---

// ── Validation helpers for entity map union types ──────────────────────
const VALID_SYNC_DIRECTIONS = ['Bidirectional', 'Pull', 'Push'] as const;
type SyncDirection = typeof VALID_SYNC_DIRECTIONS[number];

function isValidSyncDirection(value: string): value is SyncDirection {
    return (VALID_SYNC_DIRECTIONS as readonly string[]).includes(value);
}

const VALID_ENTITY_MAP_STATUSES = ['Active', 'Inactive'] as const;
type EntityMapStatus = typeof VALID_ENTITY_MAP_STATUSES[number];

function isValidEntityMapStatus(value: string): value is EntityMapStatus {
    return (VALID_ENTITY_MAP_STATUSES as readonly string[]).includes(value);
}

// IntegrationActionVerb is the engine-defined union ('Get'|'Create'|'Update'|'Delete'|'Search'|'List').
const VALID_INTEGRATION_ACTION_VERBS = ['Get', 'Create', 'Update', 'Delete', 'Search', 'List'] as const;

function isValidIntegrationActionVerb(value: string): value is IntegrationActionVerb {
    return (VALID_INTEGRATION_ACTION_VERBS as readonly string[]).includes(value);
}

// ─── List Source Objects (Full-Catalog Picker) ──────────────────────────────
// Returns every object the source system exposes (e.g. all ~1,800 Salesforce
// sobjects), merged with any existing IntegrationObject metadata so the UI
// can show which objects are already registered versus newly discoverable.
// Intentionally cheap: one global describe call, no per-object describes.

@ObjectType()
class ListSourceObjectsItem {
    @Field() Name: string;
    @Field() Label: string;
    @Field({ nullable: true }) Description?: string;
    @Field() SupportsIncrementalSync: boolean;
    @Field() SupportsWrite: boolean;
    /** True when an IntegrationObject row already exists for this object. */
    @Field() AlreadyPersisted: boolean;
    /** IntegrationObject.ID — populated only when AlreadyPersisted is true. */
    @Field({ nullable: true }) IntegrationObjectID?: string;
    /** True when the source system flags this as user/custom (e.g. SF __c names). */
    @Field() IsCustom: boolean;
    /**
     * DAG exposure: the source object names this object DEPENDS ON (its parents in
     * the sync DAG — hard FK edges via RelatedIntegrationObjectID plus soft-FK declarations
     * via Configuration.parentObjectName(s)/ReferencedType). Lets a selection UI auto-check
     * dependencies when this object is picked and warn when a depended-on object is removed.
     * Empty for root objects; only populated for objects with a persisted IntegrationObject row.
     */
    @Field(() => [String], { nullable: true }) DependsOn?: string[];
}

@ObjectType()
class ListSourceObjectsOutput {
    @Field() Success: boolean;
    @Field() Message: string;
    @Field(() => [ListSourceObjectsItem], { nullable: true }) Objects?: ListSourceObjectsItem[];
}

/**
 * GraphQL resolver for integration discovery operations.
 * Provides endpoints to test connections, discover objects, and discover fields
 * on external systems via their registered connectors.
 */
@RefuseScopeLimitedPrincipals()
@Resolver()
export class IntegrationDiscoveryResolver extends ResolverBase {

    /**
     * Lists all registered integration connectors (active by default).
     * Useful for populating connector selection UIs.
     */
    @Query(() => DiscoverConnectorsOutput)
    async IntegrationDiscoverConnectors(
        @Arg("companyID", { nullable: true }) companyID: string,
        @Ctx() ctx: AppContext
    ): Promise<DiscoverConnectorsOutput> {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const rv = new RunView();
            const result = await rv.RunView<MJIntegrationEntity>({
                EntityName: 'MJ: Integrations',
                ExtraFilter: '',
                OrderBy: 'Name',
                ResultType: 'entity_object'
            }, user);

            if (!result.Success) return { Success: false, Message: result.ErrorMessage || 'Query failed' };

            return {
                Success: true,
                Message: `${result.Results.length} connectors available`,
                Connectors: result.Results
                    .map(r => ({
                        IntegrationID: r.ID,
                        Name: r.Name,
                        Description: r.Description,
                        ClassName: r.ClassName,
                        IsActive: true
                    }))
            };
        } catch (e) {
            LogError(`IntegrationDiscoverConnectors error: ${e}`);
            return { Success: false, Message: this.formatError(e) };
        }
    }

    /**
     * Discovers available objects/tables in the external system.
     */
    @Query(() => DiscoverObjectsOutput)
    async IntegrationDiscoverObjects(
        @Arg("companyIntegrationID") companyIntegrationID: string,
        @Ctx() ctx: AppContext
    ): Promise<DiscoverObjectsOutput> {
        return WithCatalogScope(companyIntegrationID, async () => {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const provider = GetReadOnlyProvider(ctx.providers, { allowFallbackToReadWrite: true }) as unknown as IMetadataProvider;
            const { connector, companyIntegration } = await this.resolveConnector(companyIntegrationID, user, provider);

            // Cast through unknown to bridge duplicate package type declarations
            // (integration-engine resolves its own node_modules copies of core/core-entities)
            const discoverObjects = connector.DiscoverObjects.bind(connector) as
                (ci: unknown, u: unknown) => Promise<ExternalObjectSchema[]>;
            const objects = await discoverObjects(companyIntegration, user);

            return {
                Success: true,
                Message: `Discovered ${objects.length} objects`,
                Objects: objects.map(o => ({
                    ID: o.ID,
                    Name: o.Name,
                    Label: o.Label,
                    SupportsIncrementalSync: o.SupportsIncrementalSync,
                    SupportsWrite: o.SupportsWrite
                }))
            };
        } catch (e) {
            return this.handleDiscoveryError(e);
        }
        });
    }

    /**
     * Full-catalog picker endpoint: returns every object the source system
     * exposes (e.g. all ~1,800 Salesforce sobjects) merged with flags showing
     * which ones already have IntegrationObject rows in MJ. Cheap by design —
     * one global discovery call per source, no per-object describes. Per-object
     * describe runs later, at selection time, inside IntegrationApplyAllBatch.
     */
    @Query(() => ListSourceObjectsOutput)
    async IntegrationListSourceObjects(
        @Arg("companyIntegrationID") companyIntegrationID: string,
        @Ctx() ctx: AppContext
    ): Promise<ListSourceObjectsOutput> {
        return WithCatalogScope(companyIntegrationID, async () => {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const provider = GetReadOnlyProvider(ctx.providers, { allowFallbackToReadWrite: true }) as unknown as IMetadataProvider;
            const { connector, companyIntegration } = await this.resolveConnector(companyIntegrationID, user, provider);

            // Use the engine cache for already-persisted IntegrationObject
            // rows — single in-memory read instead of a per-call DB roundtrip.
            await IntegrationEngine.Instance.Config(false, user);
            const existingObjects = IntegrationEngineBase.Instance
                .GetIntegrationObjectsByIntegrationID(companyIntegration.IntegrationID);

            const discoverObjects = connector.DiscoverObjects.bind(connector) as
                (ci: unknown, u: unknown) => Promise<ExternalObjectSchema[]>;
            const liveObjects = await discoverObjects(companyIntegration, user);

            const existingByName = new Map<string, { ID: string; IsCustom: boolean }>();
            for (const row of existingObjects) {
                existingByName.set(row.Name, { ID: row.ID, IsCustom: !!row.IsCustom });
            }

            // Live is SoT. When the probe succeeds, show only live objects
            // (the persisted IntegrationObject ID is overlaid by name when
            // there's a match). When the probe returns nothing (transient
            // SI failure, rate limit, expired session), fall back to the
            // engine cache so the user isn't stuck with an empty picker.
            const sourceObjects = liveObjects.length > 0
                ? liveObjects
                : existingObjects.map(row => ({
                    Name: row.Name,
                    Label: row.Name,
                    Description: undefined,
                    SupportsIncrementalSync: true,
                    SupportsWrite: true,
                  }) as ExternalObjectSchema);

            // DAG exposure: per-object parent names from the same FK graph the sync
            // engine layers by, so a consumer can auto-check dependencies at selection time.
            const depsByName = this.computeObjectDependencyNames(companyIntegration.IntegrationID);

            const merged: ListSourceObjectsItem[] = sourceObjects.map(o => {
                const existing = existingByName.get(o.Name);
                const dependsOn = depsByName.get(o.Name.toLowerCase());
                return {
                    Name: o.Name,
                    Label: o.Label,
                    Description: o.Description,
                    SupportsIncrementalSync: o.SupportsIncrementalSync,
                    SupportsWrite: o.SupportsWrite,
                    AlreadyPersisted: existing != null,
                    IntegrationObjectID: existing?.ID,
                    IsCustom: this.isCustomObjectName(o.Name, existing?.IsCustom),
                    DependsOn: dependsOn && dependsOn.length > 0 ? dependsOn : undefined,
                };
            });
            merged.sort((a, b) => a.Name.localeCompare(b.Name));

            return {
                Success: true,
                Message: `Listed ${merged.length} source objects (${liveObjects.length} from live probe, ${existingByName.size} already persisted)`,
                Objects: merged,
            };
        } catch (e) {
            LogError(`IntegrationListSourceObjects error: ${e}`);
            return { Success: false, Message: this.formatError(e) };
        }
        });
    }

    private async loadIntegrationObjectsByIntegrationID(
        integrationID: string,
        user: UserInfo
    ): Promise<Array<{ ID: string; Name: string; IsCustom: boolean }>> {
        const rv = new RunView();
        const result = await rv.RunView<MJIntegrationObjectEntity>({
            EntityName: 'MJ: Integration Objects',
            ExtraFilter: `IntegrationID='${sqlUuid(integrationID, 'integrationID')}'`,
            ResultType: 'entity_object',
        }, user);
        if (!result.Success) {
            LogError(`loadIntegrationObjectsByIntegrationID failed: ${result.ErrorMessage}`);
            return [];
        }
        return result.Results.map(r => ({
            ID: r.ID,
            Name: r.Name,
            IsCustom: r.IsCustom === true,
        }));
    }

    /**
     * Heuristic for flagging custom objects in the UI. Existing rows carry an
     * IsCustom column; newly-discovered ones don't, so fall back to the SF
     * `__c` suffix convention (harmless on systems where it doesn't apply).
     */
    private isCustomObjectName(name: string, existingIsCustom: boolean | undefined): boolean {
        if (existingIsCustom != null) return existingIsCustom;
        return name.endsWith('__c');
    }

    /**
     * DAG exposure: object name (lowercased) → sorted parent object names, derived from
     * the SAME dependency edges the sync engine layers by — hard FK pointers
     * (IntegrationObjectField.RelatedIntegrationObjectID) plus soft-FK declarations in the IO's
     * Configuration (parentObjectName / parentObjectNames map / ReferencedType). Reads the
     * engine cache only (no DB round-trip); objects with no persisted IO row have no entry.
     *
     * Hard FK parents come from `GetRelatedIntegrationObjectIDs`, which answers a per-connection
     * object from the scope's edge set. Its full field rows are cold here (only the sync loop warms
     * them), so reading them would find no parents at all.
     */
    private computeObjectDependencyNames(integrationID: string): Map<string, string[]> {
        const engine = IntegrationEngineBase.Instance;
        const ios = engine.GetIntegrationObjectsByIntegrationID(integrationID);
        const nameById = new Map(ios.map(io => [io.ID.toUpperCase(), io.Name] as const));
        const byLowerName = new Map(ios.map(io => [io.Name.toLowerCase(), io] as const));
        const deps = new Map<string, string[]>();
        for (const io of ios) {
            const parents = new Set<string>();
            for (const relatedID of engine.GetRelatedIntegrationObjectIDs(io.ID)) {
                const parentID = relatedID.toUpperCase();
                if (UUIDsEqual(parentID, io.ID)) continue;
                const parentName = nameById.get(parentID);
                if (parentName) parents.add(parentName);
            }
            const cfgRaw = (io as unknown as { Configuration?: string | null }).Configuration;
            if (cfgRaw) {
                try {
                    const cfg = JSON.parse(cfgRaw) as {
                        parentObjectName?: string; ReferencedType?: string; parentObjectNames?: Record<string, string>;
                    };
                    const candidates: string[] = [];
                    if (cfg.parentObjectName) candidates.push(cfg.parentObjectName);
                    if (cfg.ReferencedType) candidates.push(cfg.ReferencedType);
                    if (cfg.parentObjectNames && typeof cfg.parentObjectNames === 'object' && !Array.isArray(cfg.parentObjectNames)) {
                        candidates.push(...Object.values(cfg.parentObjectNames).filter((v): v is string => typeof v === 'string'));
                    }
                    for (const c of candidates) {
                        const match = byLowerName.get(c.toLowerCase());
                        if (match && !UUIDsEqual(match.ID, io.ID)) parents.add(match.Name);
                    }
                } catch { /* non-JSON Configuration → no soft-FK parents */ }
            }
            deps.set(io.Name.toLowerCase(), [...parents].sort());
        }
        return deps;
    }

    /**
     * Discovers fields on a specific external object.
     */
    @Query(() => DiscoverFieldsOutput)
    async IntegrationDiscoverFields(
        @Arg("companyIntegrationID") companyIntegrationID: string,
        @Arg("objectName") objectName: string,
        @Ctx() ctx: AppContext
    ): Promise<DiscoverFieldsOutput> {
        return WithCatalogScope(companyIntegrationID, async () => {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const provider = GetReadOnlyProvider(ctx.providers, { allowFallbackToReadWrite: true }) as unknown as IMetadataProvider;
            const { connector, companyIntegration } = await this.resolveConnector(companyIntegrationID, user, provider);

            // Cast through unknown to bridge duplicate package type declarations
            const discoverFields = connector.DiscoverFields.bind(connector) as
                (ci: unknown, obj: string, u: unknown) => Promise<ExternalFieldSchema[]>;
            const fields = await discoverFields(companyIntegration, objectName, user);

            return {
                Success: true,
                Message: `Discovered ${fields.length} fields on "${objectName}"`,
                Fields: fields.map(f => ({
                    Name: f.Name,
                    Label: f.Label,
                    DataType: f.DataType,
                    IsRequired: f.IsRequired,
                    IsUniqueKey: f.IsUniqueKey,
                    IsReadOnly: f.IsReadOnly
                }))
            };
        } catch (e) {
            return this.handleDiscoveryError(e);
        }
        });
    }

    /**
     * Tests credentials that have NOT been saved anywhere.
     *
     * ── Why this exists ───────────────────────────────────────────────────────
     *
     * `IntegrationTestConnection` takes a `companyIntegrationID`, so it can only test a
     * connection that already exists. That forces every setup wizard into create-then-test:
     * the workspace writes a Credential and a CompanyIntegration, THEN finds out the
     * password was wrong, and something has to go back and delete them. Two cases escape
     * that cleanup — a credential test that outlives the caller's gateway (most likely
     * precisely when a host or tenant id is wrong, because that is what makes a vendor call
     * hang rather than refuse), and a test that passes before a later step fails. Both leave
     * a connection that answers every listing and syncs nothing.
     *
     * This inverts the order. Nothing is written, so there is nothing to clean up.
     *
     * ── How it can work without persisting ────────────────────────────────────
     *
     * The connector is resolved from the INTEGRATION row, not from a connection —
     * `ConnectorFactory.Resolve` already only needs the former. The credentials then ride in
     * on a transient CompanyIntegration that is constructed with `NewRecord()` and
     * DELIBERATELY NEVER SAVED, carrying the values in `Configuration`.
     *
     * That works because every connector resolves its auth material the same way: prefer the
     * linked Credential when `CredentialID` is set, otherwise fall back to the
     * `Configuration` JSON. It is a de-facto framework convention rather than a documented
     * one — verified across all seven connectors this was written for (NetSuite, Totara,
     * Nimble AMS, OpenWater, PheedLoop, PropFuel, Elevate), each of which reads
     * `CredentialID` first and `Configuration` second. A connector that reads ONLY
     * `CredentialID` would report missing credentials here rather than misbehave, which is
     * the safe direction to fail: the caller learns the probe cannot help and falls back to
     * create-then-test, exactly as before.
     *
     * ── Rules this endpoint holds itself to ───────────────────────────────────
     *
     *  - NOTHING IS PERSISTED. No Credential, no CompanyIntegration, no Company. The
     *    transient entity is a local and never leaves this method.
     *  - THE VALUES ARE NEVER LOGGED. Not on success, not on failure, not inside an error
     *    message. Only the integration id and the outcome are ever written down.
     *  - IT CANNOT HANG. A hard deadline applies regardless of what the connector does,
     *    because a probe that inherits the gateway-timeout problem solves nothing. A
     *    timeout is reported as a timeout, which is itself the diagnosis for an unreachable
     *    host.
     *  - IT IS RATE LIMITED per (user, integration). The endpoint turns caller-supplied
     *    input into an outbound vendor request, so an unbounded one is a request amplifier.
     */
    @RefuseImpersonationSessions()
    @Query(() => ConnectionTestOutput)
    async IntegrationProbeCredentials(
        @Arg("integrationID") integrationID: string,
        @Arg("credentialValues") credentialValues: string,
        @Ctx() ctx: AppContext
    ): Promise<ConnectionTestOutput> {
        AssertNotImpersonationSession(ctx.userPayload, 'IntegrationProbeCredentials');
        try {
            const user = this.getAuthenticatedUser(ctx);

            const limited = IntegrationDiscoveryResolver.probeRateLimited(user.ID, integrationID, Date.now());
            if (limited) {
                return { Success: false, Message: limited };
            }

            // Must be a JSON OBJECT. A connector's parser is entitled to assume that much, and
            // handing it a bare string or an array is a way to reach a parse path nobody tests.
            let parsed: unknown;
            try {
                parsed = JSON.parse(credentialValues);
            } catch {
                return { Success: false, Message: 'The credentials could not be read as JSON.' };
            }
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                return { Success: false, Message: 'The credentials must be a JSON object of field names to values.' };
            }

            const provider = GetReadOnlyProvider(ctx.providers, { allowFallbackToReadWrite: true }) as unknown as IMetadataProvider;

            const integration = await provider.GetEntityObject<MJIntegrationEntity>('MJ: Integrations', user);
            if (!(await integration.Load(integrationID))) {
                return { Success: false, Message: `Integration with ID "${integrationID}" not found` };
            }
            const connector = ConnectorFactory.Resolve(integration);

            // The transient carrier. NewRecord() and never Save() — see the header.
            const probeCI = await provider.GetEntityObject<MJCompanyIntegrationEntity>('MJ: Company Integrations', user);
            probeCI.NewRecord();
            probeCI.Set('IntegrationID', integrationID);
            probeCI.Set('Configuration', credentialValues);

            const testConnection = connector.TestConnection.bind(connector) as
                (ci: unknown, u: unknown) => Promise<ConnectionTestResult>;

            const result = await IntegrationDiscoveryResolver.withProbeDeadline(
                testConnection(probeCI, user),
                integration.Name
            );

            return {
                Success: result.Success,
                Message: result.Message,
                ServerVersion: result.ServerVersion
            };
        } catch (e) {
            // formatError only ever sees the thrown message. The credential values are not in
            // scope of anything logged here, and must never be added to it.
            LogError(`IntegrationProbeCredentials error for integration ${integrationID}: ${this.formatError(e)}`);
            return {
                Success: false,
                Message: `Error: ${this.formatError(e)}`
            };
        }
    }

    /**
     * The probe's hard deadline.
     *
     * `TestConnectionMs` exists on the connector config but is advisory — an implementation
     * that does not consult it can block for as long as the vendor's socket does, which is
     * the whole failure this endpoint exists to avoid. So the bound is applied here, where it
     * cannot be opted out of.
     *
     * 20 seconds: comfortably longer than any healthy handshake, comfortably shorter than the
     * ~240s gateway ceiling that create-then-test keeps running into.
     */
    private static readonly PROBE_DEADLINE_MS = 20_000;

    private static withProbeDeadline(
        work: Promise<ConnectionTestResult>,
        vendorName: string
    ): Promise<ConnectionTestResult> {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const deadline = new Promise<ConnectionTestResult>(resolve => {
            timer = setTimeout(
                () =>
                    resolve({
                        Success: false,
                        // A timeout IS the diagnosis for an unreachable host or a wrong
                        // tenant path, so it says that rather than "unknown error".
                        Message:
                            `${vendorName} did not respond within ` +
                            `${Math.round(IntegrationDiscoveryResolver.PROBE_DEADLINE_MS / 1000)} seconds. ` +
                            `Check the host and any account or organization identifier in the values above.`
                    }),
                IntegrationDiscoveryResolver.PROBE_DEADLINE_MS
            );
            timer.unref?.();
        });
        return Promise.race([work, deadline]).finally(() => {
            if (timer) {
                clearTimeout(timer);
            }
        });
    }

    /**
     * Per (user, integration) rate limit.
     *
     * This endpoint converts caller-supplied input into an outbound request to a third party,
     * which makes an unbounded version a request amplifier pointed at somebody else's API —
     * and the fastest way to get a tenant's key rate-limited by its own vendor. In-process
     * and per-instance on purpose: it is a courtesy bound on a human typing into a form, not
     * a security boundary, and giving it a durable store would buy nothing a form's own pace
     * does not already provide.
     */
    private static readonly PROBE_WINDOW_MS = 60_000;
    private static readonly PROBE_MAX_PER_WINDOW = 10;
    private static readonly probeHits = new Map<string, number[]>();

    private static probeRateLimited(userID: string, integrationID: string, now: number): string | null {
        const key = `${userID}:${integrationID}`.toLowerCase();
        const window = now - IntegrationDiscoveryResolver.PROBE_WINDOW_MS;
        const hits = (IntegrationDiscoveryResolver.probeHits.get(key) ?? []).filter(t => t > window);
        if (hits.length >= IntegrationDiscoveryResolver.PROBE_MAX_PER_WINDOW) {
            return 'Too many credential checks in the last minute — wait a moment and try again.';
        }
        hits.push(now);
        IntegrationDiscoveryResolver.probeHits.set(key, hits);
        // Bound the map so a long-lived process cannot accumulate a key per (user, integration)
        // pair forever. Anything with no hits inside the window is already spent.
        if (IntegrationDiscoveryResolver.probeHits.size > 500) {
            for (const [k, v] of IntegrationDiscoveryResolver.probeHits) {
                if (!v.some(t => t > window)) {
                    IntegrationDiscoveryResolver.probeHits.delete(k);
                }
            }
        }
        return null;
    }

    /**
     * Tests connectivity to the external system.
     */
    @RefuseImpersonationSessions()
    @Query(() => ConnectionTestOutput)
    async IntegrationTestConnection(
        @Arg("companyIntegrationID") companyIntegrationID: string,
        @Ctx() ctx: AppContext
    ): Promise<ConnectionTestOutput> {
        AssertNotImpersonationSession(ctx.userPayload, 'IntegrationTestConnection');
        try {
            const user = this.getAuthenticatedUser(ctx);
            const provider = GetReadOnlyProvider(ctx.providers, { allowFallbackToReadWrite: true }) as unknown as IMetadataProvider;
            const { connector, companyIntegration } = await this.resolveConnector(companyIntegrationID, user, provider);

            // Cast through unknown to bridge duplicate package type declarations
            const testConnection = connector.TestConnection.bind(connector) as
                (ci: unknown, u: unknown) => Promise<ConnectionTestResult>;
            const result = await testConnection(companyIntegration, user);

            return {
                Success: result.Success,
                Message: result.Message,
                ServerVersion: result.ServerVersion
            };
        } catch (e) {
            LogError(`IntegrationTestConnection error: ${this.formatError(e)}`);
            return {
                Success: false,
                Message: `Error: ${this.formatError(e)}`
            };
        }
    }

    /**
     * Refreshes the connector's IntegrationObject + IntegrationObjectField
     * catalog by running the Phase 0 v5.39.x IntegrationConnectorCreationPipeline.
     * The pipeline:
     *   1. TestConnection      — validates credentials before any heavy work.
     *   2. IntrospectSchema    — parallel describe across all objects.
     *   3. PersistDiscoveredSchema — overlay-aware upsert (declared wins for
     *      semantic, discovered wins for technical attributes), populates
     *      MetadataSource and per-attribute AttributeWinners.
     *   4. PKClassify          — SoftPKClassifier 4-tier cascade for any IO
     *      that still lacks an explicit PK marker.
     *
     * Structured progress events ride the IntegrationProgressEmitter and land
     * both on stdout (visible in the MJAPI log file) and in a per-run
     * `<cwd>/logs/integration-runs/<runID>/progress.jsonl` artifact.
     */
    /**
     * Start discovery and return immediately with a tailable RunID.
     *
     * plan.md is emphatic that this must exist: "going to a page should NEVER, NEVER trigger such
     * things automatically, it must in a very clean way tell the user to click a button to start
     * discovery of tables". A button needs a call that returns at once; the synchronous mutation
     * runs the whole pipeline inline and times out at the gateway on a large catalog, which is why
     * both surfaces ended up auto-triggering on page entry and adopting whatever run they found.
     *
     * A DISTINCT mutation rather than a flag on the synchronous one: that reply promises real
     * counts because it waited, and a detached launch can only offer placeholder zeros.
     *
     * The lock is PROBED here so a second click is refused with a reason the UI can show. The
     * pipeline still acquires it for real - this probe is not the guard, it is the clean answer in
     * the common case. Losing the race just means the launch fails on the run stream instead.
     */
    @Mutation(() => StartSchemaRefreshOutput)
    @RequireSystemUser()
    async IntegrationStartSchemaRefresh(
        @Arg("companyIntegrationID") companyIntegrationID: string,
        @Arg("universalPKConvention", { nullable: true, description: "Optional vendor-wide PK convention hint (e.g. 'id' for HubSpot)" }) universalPKConvention: string | undefined,
        @Ctx() ctx: AppContext
    ): Promise<StartSchemaRefreshOutput> {
        const user = this.GetUserFromPayload(ctx.userPayload);
        // The pipeline WRITES the catalog, so it needs the read-write provider - the same one the
        // synchronous refresh mutation uses. A read-only provider here would fail at the first save.
        const md = GetReadWriteProvider(ctx.providers) as unknown as IMetadataProvider;

        const paused = await this.describeIfPaused(companyIntegrationID, user, md);
        if (paused) {
            return { Success: false, InProgress: false, RunID: 'not-started', BlockedBy: 'connection paused', Message: `Discovery not started: ${paused}` };
        }

        const held = IntegrationEngine.GetMaintenanceLock(companyIntegrationID);
        if (held) {
            return {
                Success: false,
                InProgress: false,
                RunID: 'not-started',
                BlockedBy: held.Reason,
                Message: `Discovery not started: ${held.Reason} is already running for this connection. It will be available when that finishes.`,
            };
        }

        const summary = this.startSchemaRefreshPipelineDetached(companyIntegrationID, user, md, universalPKConvention);
        return {
            Success: true,
            InProgress: true,
            RunID: summary.RunID,
            Message: 'Discovery started.',
        };
    }

    @Mutation(() => RefreshConnectorSchemaOutput)
    @RequireSystemUser()
    async IntegrationRefreshConnectorSchema(
        @Arg("companyIntegrationID") companyIntegrationID: string,
        @Arg("universalPKConvention", { nullable: true, description: "Optional vendor-wide PK convention hint (e.g. 'id' for HubSpot)" }) universalPKConvention: string | undefined,
        @Arg("deactivateAbsent", { nullable: true, description: "Comprehensive refresh (default true): objects/fields ABSENT from this discovery are deactivated (Status='Disabled', never deleted, reversible on a later rediscovery). Pass false for a scoped/partial discovery so it never disables what it didn't probe." }) deactivateAbsent: boolean | undefined,
        @Ctx() ctx: AppContext
    ): Promise<RefreshConnectorSchemaOutput> {
        return WithCatalogScope(companyIntegrationID, async () => {
        // Checked BEFORE the lock is taken, so a refusal owes no release.
        {
            const user = this.getAuthenticatedUser(ctx);
            const md = GetReadWriteProvider(ctx.providers, { allowFallbackToReadOnly: true }) as unknown as IMetadataProvider;
            const paused = await this.describeIfPaused(companyIntegrationID, user, md);
            if (paused) return { Success: false, RunID: 'not-started', Message: `Refresh not started: ${paused}` };
        }
        // sync lock: a metadata refresh rewrites the IO/IOF rows a sync reads.
        if (!IntegrationEngine.AcquireMaintenanceLock(companyIntegrationID, 'metadata refresh')) {
            return {
                Success: false, RunID: 'not-started',
                Message: 'Refresh not started: a sync or another maintenance operation is currently running for this connection. Retry after it completes.',
            };
        }
        try {
            const user = this.getAuthenticatedUser(ctx);
            const provider = GetReadWriteProvider(ctx.providers) as unknown as IMetadataProvider;
            const { connector, companyIntegration } = await this.resolveConnector(companyIntegrationID, user, provider);

            const pipeline = new IntegrationConnectorCreationPipeline();
            // Cast through unknown — duplicate package type declarations
            // between integration-engine's resolved core-entities and this
            // resolver's resolved core-entities (same shape, different
            // identities at type level).
            const runOpts = {
                Connector: connector,
                CompanyIntegration: companyIntegration,
                ContextUser: user,
                Provider: provider,
                UniversalPKConvention: universalPKConvention || undefined,
                ConsoleMirror: true,
                TriggerType: 'Manual' as const,
                // §7 — explicit RefreshConnectorSchema is a comprehensive re-discovery: default to
                // deactivating objects/fields the source no longer exposes (reversible). Precedence:
                // explicit arg > persisted Configuration.deactivateAbsent (set via IntegrationSetSyncConfig) >
                // comprehensive default (true). Caller can opt out per-call or per-connection.
                DeactivateAbsent: deactivateAbsent ?? this.readConfigBool(companyIntegration.Configuration, 'deactivateAbsent') ?? true,
            };
            const result = await pipeline.Run(runOpts as unknown as Parameters<typeof pipeline.Run>[0]);

            // Refresh the metadata cache so subsequent reads see the new IO/IOF
            // rows the pipeline just wrote.  Without this the engine returns the
            // pre-pipeline snapshot until the next process bootstrap.
            const md = provider ?? new Metadata();
            await md.Refresh();
            await IntegrationEngine.Instance.Config(true, user, provider);

            return {
                Success: result.Success,
                Message: result.Success
                    // Objects AND fields. A PRESUPPOSED connector creates no objects on any run, so
                    // the object counts alone report a refresh that reshaped hundreds of fields as
                    // "0 created, 0 updated" — see DescribePersistCounts.
                    ? `Refresh complete: ${DescribePersistCounts(result.PersistResult)}, ${result.UnresolvedObjects.length} IOs still PK-less (deferred to additionalSchemaInfo authoring)`
                    : `Refresh failed: ${result.FailureMessage ?? 'unknown error'}`,
                RunID: result.RunID,
                ObjectsCreated: result.PersistResult?.ObjectsCreated,
                ObjectsUpdated: result.PersistResult?.ObjectsUpdated,
                FieldsCreated: result.PersistResult?.FieldsCreated,
                FieldsUpdated: result.PersistResult?.FieldsUpdated,
                PKVerdicts: result.PKVerdicts.map(v => ({
                    ObjectName: v.ObjectName,
                    Confident: v.Confident,
                    Nominee: v.Nominee,
                    Confidence: v.Confidence,
                    Strategy: v.Strategy,
                    Reason: v.Reason,
                })),
                UnresolvedObjects: result.UnresolvedObjects,
                FailureMessage: result.FailureMessage,
            };
        } catch (e) {
            LogError(`IntegrationRefreshConnectorSchema error: ${this.formatError(e)}`);
            return {
                Success: false,
                Message: `Error: ${this.formatError(e)}`,
                RunID: 'error',
            };
        } finally {
            IntegrationEngine.ReleaseMaintenanceLock(companyIntegrationID);
        }
        });
    }

    /**
     * Generates + persists strongly-typed Action metadata on demand for an
     * integration object. When `verb` is supplied, a single Action is generated
     * for that (integration, object, verb); when omitted, all applicable verbs
     * for the object are generated (Get/Search/List always, Create/Update/Delete
     * only when the object supports writes).
     *
     * Idempotent: each generated Action is keyed on the deterministic Name
     * "<Integration> - <Verb> <DisplayName>". An existing Action with that Name is
     * reused (AlreadyExisted=true) and its params/result codes reconciled rather
     * than duplicated. Generated Actions use DriverClass='IntegrationActionExecutor'
     * and carry routing info ({IntegrationName, ObjectName, Verb}) in Action.Config_;
     * the IntegrationActionExecutor (CoreActions) is the single runtime dispatcher.
     */
    @Mutation(() => IntegrationGenerateActionOutput)
    @RequireSystemUser()
    async IntegrationGenerateAction(
        @Arg("integrationName") integrationName: string,
        @Arg("objectName") objectName: string,
        @Arg("verb", { nullable: true, description: "Optional CRUD verb (Get|Create|Update|Delete|Search|List). Omit to generate all applicable verbs for the object." }) verb: string | undefined,
        @Ctx() ctx: AppContext
    ): Promise<IntegrationGenerateActionOutput> {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const provider = GetReadWriteProvider(ctx.providers) as unknown as IMetadataProvider;

            const generator = new IntegrationActionGenerator();
            const results = await this.runActionGenerator(generator, integrationName, objectName, verb, user, provider);

            return this.mapGenerateActionResults(results);
        } catch (e) {
            LogError(`IntegrationGenerateAction error: ${this.formatError(e)}`);
            return { Success: false, Message: `Error: ${this.formatError(e)}` };
        }
    }

    /**
     * Drives the engine's IntegrationActionGenerator: one verb when `verb` is a
     * valid value, all applicable verbs when it is omitted. Casts user/provider
     * through `unknown` at the boundary — integration-engine resolves its own copy
     * of core/core-entities, so the types are structurally identical but nominally
     * distinct (same bridge pattern used by IntegrationRefreshConnectorSchema).
     */
    private async runActionGenerator(
        generator: IntegrationActionGenerator,
        integrationName: string,
        objectName: string,
        verb: string | undefined,
        user: UserInfo,
        provider: IMetadataProvider
    ): Promise<GenerateIntegrationActionResult[]> {
        const u = user as unknown as Parameters<IntegrationActionGenerator['GenerateAction']>[3];
        const p = provider as unknown as Parameters<IntegrationActionGenerator['GenerateAction']>[4];

        if (verb != null && verb.length > 0) {
            if (!isValidIntegrationActionVerb(verb)) {
                throw new Error(`Invalid verb "${verb}". Must be one of: ${VALID_INTEGRATION_ACTION_VERBS.join(', ')}`);
            }
            const single = await generator.GenerateAction(integrationName, objectName, verb, u, p);
            return [single];
        }
        return generator.GenerateActionsForObject(integrationName, objectName, u, p);
    }

    /** Maps engine GenerateIntegrationActionResult[] into the GraphQL output shape. */
    private mapGenerateActionResults(results: GenerateIntegrationActionResult[]): IntegrationGenerateActionOutput {
        const mapped: IntegrationGenerateActionResult[] = results.map(r => ({
            Success: r.Success,
            ActionID: r.ActionID,
            ActionName: r.ActionName,
            AlreadyExisted: r.AlreadyExisted,
            Verb: r.Verb,
            ObjectName: r.ObjectName,
            Message: r.Message,
        }));

        const successCount = mapped.filter(r => r.Success).length;
        const overallSuccess = mapped.length > 0 && mapped.every(r => r.Success);

        return {
            Success: overallSuccess,
            Message: `Generated ${successCount}/${mapped.length} action(s)`,
            Results: mapped,
        };
    }

    /**
     * Returns the connector's default configuration for quick setup.
     * Not all connectors provide defaults — returns Success: false if unavailable.
     */
    @Query(() => DefaultConfigOutput)
    async IntegrationGetDefaultConfig(
        @Arg("companyIntegrationID") companyIntegrationID: string,
        @Ctx() ctx: AppContext
    ): Promise<DefaultConfigOutput> {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const provider = GetReadOnlyProvider(ctx.providers, { allowFallbackToReadWrite: true }) as unknown as IMetadataProvider;
            const { connector } = await this.resolveConnector(companyIntegrationID, user, provider);

            const config = connector.GetDefaultConfiguration();
            if (!config) {
                return {
                    Success: false,
                    Message: 'This connector does not provide a default configuration'
                };
            }

            return {
                Success: true,
                Message: `Default configuration with ${config.DefaultObjects.length} objects`,
                DefaultSchemaName: config.DefaultSchemaName,
                DefaultObjects: config.DefaultObjects.map(o => ({
                    SourceObjectName: o.SourceObjectName,
                    TargetTableName: o.TargetTableName,
                    TargetEntityName: o.TargetEntityName,
                    SyncEnabled: o.SyncEnabled,
                    FieldMappings: o.FieldMappings.map(f => ({
                        SourceFieldName: f.SourceFieldName,
                        DestinationFieldName: f.DestinationFieldName,
                        IsKeyField: f.IsKeyField
                    }))
                }))
            };
        } catch (e) {
            LogError(`IntegrationGetDefaultConfig error: ${this.formatError(e)}`);
            return {
                Success: false,
                Message: `Error: ${this.formatError(e)}`
            };
        }
    }

    /**
     * Generates a DDL preview for creating tables from discovered external objects.
     * Introspects the source schema and runs SchemaBuilder to produce migration SQL.
     */
    @Query(() => SchemaPreviewOutput)
    async IntegrationSchemaPreview(
        @Arg("companyIntegrationID") companyIntegrationID: string,
        @Arg("objects", () => [SchemaPreviewObjectInput]) objects: SchemaPreviewObjectInput[],
        @Arg("platform", { defaultValue: "sqlserver" }) platform: string,
        @Ctx() ctx: AppContext
    ): Promise<SchemaPreviewOutput> {
        return WithCatalogScope(companyIntegrationID, async () => {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const provider = GetReadOnlyProvider(ctx.providers, { allowFallbackToReadWrite: true }) as unknown as IMetadataProvider;
            const { connector, companyIntegration } = await this.resolveConnector(companyIntegrationID, user, provider);

            // Introspect schema from the external system
            const introspect = connector.IntrospectSchema.bind(connector) as
                (ci: unknown, u: unknown) => Promise<SourceSchemaInfo>;
            const sourceSchema = await introspect(companyIntegration, user);

            await this.resolveObjectInputs(objects, sourceSchema, user);

            const requestedNames = new Set(objects.map(o => o.SourceObjectName));
            const filteredSchema: SourceSchemaInfo = {
                Objects: sourceSchema.Objects.filter(o => requestedNames.has(o.ExternalName))
            };

            const validatedPlatform = this.validatePlatform(platform);
            const targetConfigs = this.buildTargetConfigs(objects, filteredSchema, validatedPlatform, connector);

            // Run SchemaBuilder
            const input: SchemaBuilderInput = {
                SourceSchema: filteredSchema,
                TargetConfigs: targetConfigs,
                Platform: validatedPlatform,
                MJVersion: process.env.MJ_VERSION ?? '5.11.0',
                SourceType: companyIntegration.Integration,
                AdditionalSchemaInfoPath: RuntimeSchemaManager.Instance.AdditionalSchemaInfoPath,
                MigrationsDir: process.env.RSU_MIGRATIONS_PATH ?? 'migrations/rsu',
                MetadataDir: process.env.RSU_METADATA_DIR ?? 'metadata',
                ExistingTables: this.buildExistingTables(targetConfigs, provider),
                EntitySettingsForTargets: {}
            };

            const builder = new SchemaBuilder();
            const output = builder.BuildSchema(input);

            if (output.Errors.length > 0) {
                return {
                    Success: false,
                    Message: `Schema generation failed: ${output.Errors.join('; ')}`,
                    Warnings: output.Warnings
                };
            }

            const allFiles = [
                ...output.MigrationFiles,
                ...(output.AdditionalSchemaInfoUpdate ? [output.AdditionalSchemaInfoUpdate] : []),
                ...output.MetadataFiles
            ];

            return {
                Success: true,
                Message: `Generated ${allFiles.length} files`,
                Files: allFiles.map(f => ({
                    FilePath: f.FilePath,
                    Content: f.Content,
                    Description: f.Description
                })),
                Warnings: output.Warnings.length > 0 ? output.Warnings : undefined
            };
        } catch (e) {
            LogError(`IntegrationSchemaPreview error: ${this.formatError(e)}`);
            return {
                Success: false,
                Message: `Error: ${this.formatError(e)}`
            };
        }
        });
    }

    /**
     * Fetches a small sample of records from an external object for preview purposes.
     * Uses the connector's FetchChanges with a small batch size and no watermark.
     */
    @RefuseImpersonationSessions()
    @Query(() => PreviewDataOutput)
    async IntegrationPreviewData(
        @Arg("companyIntegrationID") companyIntegrationID: string,
        @Arg("objectName") objectName: string,
        @Arg("limit", { defaultValue: 5 }) limit: number,
        @Ctx() ctx: AppContext
    ): Promise<PreviewDataOutput> {
        AssertNotImpersonationSession(ctx.userPayload, 'IntegrationPreviewData');
        try {
            const user = this.getAuthenticatedUser(ctx);
            const provider = GetReadOnlyProvider(ctx.providers, { allowFallbackToReadWrite: true }) as unknown as IMetadataProvider;
            const { connector, companyIntegration } = await this.resolveConnector(companyIntegrationID, user, provider);

            const fetchChanges = connector.FetchChanges.bind(connector) as
                (ctx: unknown) => Promise<{ Records: Array<{ ExternalID: string; ObjectType: string; Fields: Record<string, unknown> }>; HasMore: boolean }>;

            const result = await fetchChanges({
                CompanyIntegration: companyIntegration,
                ObjectName: objectName,
                WatermarkValue: null,
                BatchSize: Math.min(limit, 10),
                ContextUser: user
            });

            const truncated = result.Records.slice(0, limit);
            return {
                Success: true,
                Message: `Fetched ${truncated.length} preview records${result.Records.length > limit ? ` (truncated from ${result.Records.length})` : ''}`,
                Records: truncated.map(r => ({
                    Data: JSON.stringify(r.Fields)
                }))
            };
        } catch (e) {
            LogError(`IntegrationPreviewData error: ${this.formatError(e)}`);
            return {
                Success: false,
                Message: `Error: ${this.formatError(e)}`
            };
        }
    }

    // --- Private Helpers ---

    private buildTargetConfigs(
        objects: SchemaPreviewObjectInput[],
        sourceSchema: SourceSchemaInfo,
        platform: 'sqlserver' | 'postgresql',
        connector?: BaseIntegrationConnector,
        drops: TargetConfigDrops = NewTargetConfigDrops(),
    ): TargetTableConfig[] {
        const mapper = new TypeMapper();

        // Build a lookup from the connector's static metadata for descriptions.
        // DB entities may not have Description populated yet on first run,
        // but the connector's GetIntegrationObjects() always has them.
        const connectorDescriptions = this.buildDescriptionLookup(connector);

        // Track all drop reasons so we can emit one summary line at the end
        // instead of forcing the caller to scan O(N) LogError lines to figure
        // out how many selections actually made it. The picker → ApplyAll →
        // RSU pipeline already had three layers of silent O(N) drops; this
        // makes them at least summarised.
        // The caller's lists when it passes them, so the NO_TARGET_TABLES error can name each reason.
        const droppedNotInSchema = drops.NotInSchema;
        const droppedNoFields = drops.NoFields;
        const droppedNoPrimaryKey = drops.NoPrimaryKey;

        const results: TargetTableConfig[] = [];
        for (const obj of objects) {
            const sourceObj = sourceSchema.Objects.find(o => o.ExternalName.toLowerCase() === obj.SourceObjectName.toLowerCase());
            const objDescriptions = connectorDescriptions.get(obj.SourceObjectName.toLowerCase());

            // If the object wasn't discovered in IntrospectSchema (e.g. API error), skip it
            // rather than generating a broken table with no columns and a fallback PK.
            if (!sourceObj) {
                droppedNotInSchema.push(obj.SourceObjectName);
                LogError(`[buildTargetConfigs] Skipping "${obj.SourceObjectName}" — not found in source schema (IntrospectSchema may have failed for this object)`);
                continue;
            }

            // Filter fields if caller specified a subset
            const selectedFieldSet = obj.Fields?.length
                ? new Set(obj.Fields.map(f => f.toLowerCase()))
                : null;
            const sourceFields = sourceObj.Fields.filter(f =>
                !selectedFieldSet || selectedFieldSet.has(f.Name.toLowerCase()) || f.IsPrimaryKey
            );

            const columns: TargetColumnConfig[] = sourceFields.map(f => {
                const targetSqlType = mapper.MapSourceType(f.SourceType, platform, f);
                return {
                    SourceFieldName: f.Name,
                    TargetColumnName: f.Name.replace(/[^A-Za-z0-9_]/g, '_'),
                    TargetSqlType: targetSqlType,
                    // Synced shadow tables must NOT enforce NOT NULL on ANY
                    // column — including the PK. The external system (SF, HubSpot,
                    // GrowthZone, etc.) is the source of truth for business data,
                    // not for MJ's schema constraints — and its describe output
                    // often declares fields required when real records actually
                    // have nulls (deprecated, calculated, or edge-case fields).
                    // Integration PKs are SOFT (tracked via SchemaBuilder.SoftPrimaryKeys
                    // for upsert/dedup; identity falls back to a content-hash when the
                    // PK is null/partial — §4). Emitting the PK column NOT NULL breaks
                    // that fallback: a source row with a null PK (e.g. nested/derived
                    // records like event sponsors, contact phones) aborts the insert
                    // before content-hash can save it. So the soft-PK column is nullable
                    // too; uniqueness/identity is enforced logically, not by the DDL.
                    IsNullable: true,
                    MaxLength: f.MaxLength,
                    Precision: f.Precision,
                    Scale: f.Scale,
                    DefaultValue: this.formatSqlDefault(f.DefaultValue, targetSqlType),
                    Description: f.Description ?? objDescriptions?.fields.get(f.Name.toLowerCase()),
                };
            });

            const primaryKeyFields = sourceObj.Fields
                .filter(f => f.IsPrimaryKey)
                .map(f => f.Name.replace(/[^A-Za-z0-9_]/g, '_'));

            const organicKeyFields = sourceObj.Fields
                .filter(f => f.IsUniqueKey && !f.IsPrimaryKey)
                .map(f => [f.Name.replace(/[^A-Za-z0-9_]/g, '_')]);

            // If no columns were discovered, skip rather than generating a broken table
            // (DDL with UNIQUE ([ID]) on a non-existent column will always fail).
            if (columns.length === 0 && primaryKeyFields.length === 0) {
                droppedNoFields.push(obj.SourceObjectName);
                LogError(`[buildTargetConfigs] Skipping "${obj.SourceObjectName}" — 0 fields discovered (live API likely failed and no DB-cached fields available)`);
                continue;
            }

            // Provable-only: no PK we could prove from the streamed data (single OR composite) means
            // the object is NOT added — and we say so clearly. We never fabricate a key (e.g. "all
            // columns as the PK"); a wrong identity is worse than an honest omission. The fix for a
            // missing PK is to STREAM MORE DATA at discovery time so the stats can prove one, not to
            // invent a key here.
            if (primaryKeyFields.length === 0 && columns.length > 0) {
                droppedNoPrimaryKey.push(obj.SourceObjectName);
                const fieldNames = sourceObj.Fields.map(f => `${f.Name}(pk=${f.IsPrimaryKey})`).join(', ');
                LogError(`[buildTargetConfigs] Skipping "${obj.SourceObjectName}" — ${columns.length} columns but NO provable primary key. Fields: [${fieldNames}]`);
                continue;
            }

            results.push({
                SourceObjectName: obj.SourceObjectName,
                SchemaName: obj.SchemaName,
                TableName: obj.TableName,
                EntityName: obj.EntityName,
                Description: sourceObj.Description ?? objDescriptions?.objectDescription,
                Columns: columns,
                PrimaryKeyFields: primaryKeyFields,
                SoftForeignKeys: [],
                ...(organicKeyFields.length > 0 ? { OrganicKeyFields: organicKeyFields } : {}),
            });
        }

        // Single-line summary of every drop that happened during this call.
        // Without this, callers see N individual LogError lines and have to
        // count them by hand to know how much got lost. With it, the gap
        // between "selections requested" and "tables generated" is a one-line
        // grep target (`buildTargetConfigs summary`) that names which objects
        // were lost and why.
        const totalRequested = objects.length;
        const totalAccepted = results.length;
        const totalDropped = totalRequested - totalAccepted;
        if (totalDropped > 0) {
            const fmt = (arr: string[]): string =>
                arr.length === 0
                    ? '0'
                    : `${arr.length} (${arr.slice(0, 5).join(', ')}${arr.length > 5 ? `, +${arr.length - 5} more` : ''})`;
            console.warn(
                `[buildTargetConfigs summary] requested=${totalRequested}, accepted=${totalAccepted}, dropped=${totalDropped} ` +
                `(notInSchema=${fmt(droppedNotInSchema)}, noFields=${fmt(droppedNoFields)}, noPK=${fmt(droppedNoPrimaryKey)})`
            );
        } else {
            console.log(`[buildTargetConfigs summary] requested=${totalRequested}, accepted=${totalAccepted} (all selections produced target configs)`);
        }
        return results;
    }

    /** Builds a lookup of object name → { objectDescription, fields: fieldName → description } from the connector's static metadata. */
    /** Build ExistingTableInfo[] from MJ Metadata for tables that already exist in the target schemas. */
    private buildExistingTables(targetConfigs: TargetTableConfig[], provider: IMetadataProvider): ExistingTableInfo[] {
        const result: ExistingTableInfo[] = [];
        for (const config of targetConfigs) {
            const entity = provider.Entities.find(e =>
                e.SchemaName.toLowerCase() === config.SchemaName.toLowerCase() &&
                e.BaseTable.toLowerCase() === config.TableName.toLowerCase()
            );
            if (entity) {
                result.push({
                    SchemaName: config.SchemaName,
                    TableName: config.TableName,
                    Columns: entity.Fields.map(f => ({
                        Name: f.Name,
                        SqlType: f.SQLFullType || 'NVARCHAR(MAX)',
                        IsNullable: f.AllowsNull,
                        MaxLength: f.MaxLength,
                        Precision: f.Precision,
                        Scale: f.Scale,
                    }))
                });
            }
        }
        return result;
    }

    /**
     * Format a raw default-value from source schema (SF describe, etc.) into a
     * SQL-literal string appropriate for the target column's SQL type.
     *
     * The DDLGenerator splats DefaultValue raw into `... DEFAULT ${value}`, so
     * the caller MUST pre-quote/pre-coerce. Previously this layer passed SF's
     * `String(defaultValue)` through unchanged, which produced invalid T-SQL
     * like `DEFAULT false` on BIT columns and `DEFAULT Diagonal` on strings.
     *
     * Rules:
     *  - null/undefined/empty → undefined (no DEFAULT clause emitted)
     *  - Known SQL expressions (GETDATE(), CURRENT_TIMESTAMP, NEWID(), NULL) → pass through
     *  - Numeric-looking strings → pass through
     *  - Booleans on BIT/BOOLEAN columns → '1' / '0'
     *  - Everything else → quoted string literal with single-quote escaping
     */
    private formatSqlDefault(raw: string | null | undefined, targetSqlType: string): string | undefined {
        if (raw == null) return undefined;
        const trimmed = String(raw).trim();
        if (trimmed === '') return undefined;

        const upperType = targetSqlType.toUpperCase();
        const isBit = upperType.includes('BIT') || upperType.includes('BOOLEAN');

        // Preserve SQL keywords / well-known function calls
        const sqlFunctionRegex = /^(NULL|CURRENT_TIMESTAMP|CURRENT_DATE|CURRENT_TIME|GETDATE\(\)|GETUTCDATE\(\)|SYSUTCDATETIME\(\)|SYSDATETIME\(\)|NEWID\(\)|NEWSEQUENTIALID\(\))$/i;
        if (sqlFunctionRegex.test(trimmed)) return trimmed.toUpperCase();

        // Booleans
        if (/^(true|false)$/i.test(trimmed)) {
            const isTrue = trimmed.toLowerCase() === 'true';
            if (isBit) return isTrue ? '1' : '0';
            // Non-bit column holding a boolean word — quote it as a string
            return isTrue ? "'true'" : "'false'";
        }

        // Numeric literal (int, decimal, scientific notation)
        if (/^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(trimmed)) return trimmed;

        // String literal — escape single quotes by doubling them
        return `'${trimmed.replace(/'/g, "''")}'`;
    }

    private buildDescriptionLookup(connector?: BaseIntegrationConnector): Map<string, { objectDescription?: string; fields: Map<string, string> }> {
        const result = new Map<string, { objectDescription?: string; fields: Map<string, string> }>();
        if (!connector) return result;

        const staticObjects = connector.GetIntegrationObjects();
        for (const obj of staticObjects) {
            const fieldMap = new Map<string, string>();
            for (const f of obj.Fields) {
                if (f.Description) fieldMap.set(f.Name.toLowerCase(), f.Description);
            }
            result.set(obj.Name.toLowerCase(), { objectDescription: obj.Description, fields: fieldMap });
        }
        return result;
    }

    /**
     * Decides whether an apply call should use the filtered-introspection flow.
     * Salesforce has ~1,800 sobjects and the global describe is prohibitively
     * expensive; other connectors have dozens and the legacy "describe all then
     * pick" behavior is fine. The flow also engages when the client opts in by
     * sending a SourceObjectName (which the SF full-catalog picker does).
     */
    private shouldUseFilteredIntrospection(
        connector: BaseIntegrationConnector,
        sourceObjects: SourceObjectInput[]
    ): boolean {
        const isSalesforce = connector.IntegrationName === 'Salesforce';
        const clientSentNames = sourceObjects.some(so => !!so.SourceObjectName);
        return isSalesforce && clientSentNames;
    }

    /**
     * Builds a selection plan from SourceObjectInput[] for the filtered flow.
     * Each entry resolves to { Name, Fields }, with Name coming from either:
     *   - SourceObjectName directly (newly-picked from full-catalog picker), or
     *   - A one-shot DB lookup of SourceObjectID → IntegrationObject.Name
     * Never fails on missing rows — such entries are silently dropped (the
     * caller raises on empty selection).
     */
    private async resolveSelectionPlan(
        sourceObjects: SourceObjectInput[],
        user: UserInfo
    ): Promise<Array<{ Name: string; Fields?: string[] }>> {
        const idsToLookup = sourceObjects
            .filter(so => !so.SourceObjectName && so.SourceObjectID)
            .map(so => so.SourceObjectID!);

        // Per-connection ids first (the picker's ids inside a catalog scope), then the shared catalog.
        const idToName = await LookupObjectNamesByID(idsToLookup.map(id => sqlUuid(id, 'ID')), user);

        const plan: Array<{ Name: string; Fields?: string[] }> = [];
        for (const so of sourceObjects) {
            const name = so.SourceObjectName
                ?? (so.SourceObjectID ? idToName.get(so.SourceObjectID.toUpperCase()) : undefined);
            if (name) plan.push({ Name: name, Fields: so.Fields });
        }
        return plan;
    }

    /**
     * Aligns caller-supplied names to the source schema's ExternalName casing.
     * Keeps the original when no match is found so downstream steps can still
     * raise a targeted error rather than silently drop the object.
     */
    private normalizeNamesAgainstSchema(names: string[], sourceSchema: SourceSchemaInfo): string[] {
        const map = new Map(sourceSchema.Objects.map(o => [o.ExternalName.toLowerCase(), o.ExternalName]));
        return names.map(n => map.get(n.toLowerCase()) ?? n);
    }

    /**
     * Resolves source object IDs to exact names from the DB, and normalizes names
     * to match the source schema's ExternalName casing. Call once at each entry point.
     */
    private async resolveSourceObjectNames(
        ids: string[] | undefined,
        names: string[] | undefined,
        sourceSchema: SourceSchemaInfo,
        integrationID: string,
        user: UserInfo
    ): Promise<string[]> {
        // PRESERVED for backward compat with older call sites; new code should
        // use resolveSourceObjectsToNames which handles per-item ID/Name fallback
        // without silently dropping items that have a name but no ID (or an ID
        // that doesn't match an IntegrationObject row yet — the picker can send
        // newly-discovered objects with no persisted row).
        void integrationID;
        if (ids && ids.length > 0) {
            // Through the connection's catalog first, and in INPUT order: the batch flow zips these
            // names back onto its id cursor, which a database-ordered result did not match.
            const idToName = await LookupObjectNamesByID(ids.map(id => sqlUuid(id, 'ID')), user);
            return ids
                .map(id => idToName.get(String(id).toUpperCase()))
                .filter((n): n is string => !!n);
        }
        if (names && names.length > 0) {
            const nameMap = new Map(sourceSchema.Objects.map(o => [o.ExternalName.toLowerCase(), o.ExternalName]));
            return names.map(n => nameMap.get(n.toLowerCase()) ?? n);
        }
        return [];
    }

    /**
     * Per-item ID/name resolver for picker selections.
     *
     * Each `SourceObjectInput` from the picker may carry SourceObjectID
     * (for objects with an existing IntegrationObject row), SourceObjectName
     * (for newly-discovered objects with no persisted row yet), or both.
     *
     * The legacy `resolveSourceObjectNames` only honored the IDs path:
     * `ids.map(...)` produced a SQL `WHERE ID IN (...)` and returned only
     * the matched rows — name-only selections and ID-misses were silently
     * dropped, with no surfaced log line. On real syncs this collapsed
     * 1156 picker selections to 420 IntegrationObjects to 181 generated
     * tables. Two silent O(N) data losses, invisible to users.
     *
     * This resolver:
     *   - looks up names for selections that have an ID
     *   - falls back to the SourceObjectName for selections without an ID
     *     (or whose ID didn't match) — normalizing case against the source
     *     schema when available
     *   - LogErrors loudly when a selection truly can't be resolved (no ID
     *     match AND no name) so the drop is visible in the run output
     *   - returns names in the same order as the input, with the count of
     *     dropped items so the caller can decide whether to abort or warn
     */
    private async resolveSourceObjectsToNames(
        sourceObjects: SourceObjectInput[],
        sourceSchema: SourceSchemaInfo,
        user: UserInfo
    ): Promise<{ names: string[]; droppedCount: number; sourceObjects: SourceObjectInput[] }> {
        // Look up names for any selections with an ID
        const idsToLookup = sourceObjects
            .map(so => so.SourceObjectID)
            .filter((id): id is string => typeof id === 'string' && id.length > 0);
        // Per-connection ids first (the picker's ids inside a catalog scope), then the shared catalog.
        const idToName = await LookupObjectNamesByID(idsToLookup.map(id => sqlUuid(id, 'ID')), user);

        const schemaNameMap = new Map(sourceSchema.Objects.map(o => [o.ExternalName.toLowerCase(), o.ExternalName]));
        const resolvedNames: string[] = [];
        const resolvedSourceObjects: SourceObjectInput[] = [];
        const dropped: SourceObjectInput[] = [];
        for (const so of sourceObjects) {
            let name: string | undefined;
            if (so.SourceObjectID && idToName.has(so.SourceObjectID.toUpperCase())) {
                name = idToName.get(so.SourceObjectID.toUpperCase());
            } else if (so.SourceObjectName) {
                // Normalize case against the schema when the connector reports it
                name = schemaNameMap.get(so.SourceObjectName.toLowerCase()) ?? so.SourceObjectName;
            }
            if (name) {
                resolvedNames.push(name);
                resolvedSourceObjects.push(so);
            } else {
                dropped.push(so);
            }
        }
        if (dropped.length > 0) {
            const sample = dropped.slice(0, 5).map(d => `{id=${d.SourceObjectID ?? '∅'}, name=${d.SourceObjectName ?? '∅'}}`).join(', ');
            LogError(
                `[resolveSourceObjectsToNames] Dropped ${dropped.length} of ${sourceObjects.length} selection(s) ` +
                `— neither SourceObjectID matched an IntegrationObject row nor was a SourceObjectName provided. ` +
                `Sample: ${sample}${dropped.length > 5 ? ` (+${dropped.length - 5} more)` : ''}.`
            );
        }
        return { names: resolvedNames, droppedCount: dropped.length, sourceObjects: resolvedSourceObjects };
    }

    /**
     * Resolves SourceObjectID/SourceObjectName on SchemaPreviewObjectInput array.
     * Mutates the objects in place — sets SourceObjectName from ID if provided.
     */
    private async resolveObjectInputs(
        objects: SchemaPreviewObjectInput[],
        sourceSchema: SourceSchemaInfo,
        user: UserInfo
    ): Promise<void> {
        const idsToResolve = objects.filter(o => o.SourceObjectID && !o.SourceObjectName).map(o => o.SourceObjectID!);
        if (idsToResolve.length > 0) {
            const idToName = await LookupObjectNamesByID(idsToResolve.map(id => sqlUuid(id, 'ID')), user);
            for (const obj of objects) {
                if (obj.SourceObjectID) {
                    const resolved = idToName.get(obj.SourceObjectID.toUpperCase());
                    if (resolved) obj.SourceObjectName = resolved;
                }
            }
        }

        // Normalize remaining names to match source schema casing
        const nameMap = new Map(sourceSchema.Objects.map(o => [o.ExternalName.toLowerCase(), o.ExternalName]));
        for (const obj of objects) {
            if (obj.SourceObjectName) {
                const exact = nameMap.get(obj.SourceObjectName.toLowerCase());
                if (exact) obj.SourceObjectName = exact;
            }
        }
    }

    private getAuthenticatedUser(ctx: AppContext): UserInfo {
        const user = ctx.userPayload.userRecord;
        if (!user) {
            throw new Error("User is not authenticated");
        }
        return user;
    }

    /** Get system user for server-side operations that need elevated permissions (cascade deletes, etc.) */
    private getSystemUser(): UserInfo {
        const sysUser = UserCache.Instance.GetSystemUser();
        if (!sysUser) throw new Error('System user not available');
        return sysUser;
    }

    /**
     * Per-company read-authorization check for run artifacts.
     *
     * Reuses MJ's established row-level-security pattern: a `RunView` on
     * `MJ: Company Integrations` executed under the *calling user's* context.
     * The data provider applies the same read-permission / RLS filtering it
     * applies to every other user-context read, so the record only comes back
     * when the caller is genuinely authorized to see that CompanyIntegration.
     * No row returned ⇒ either the ID doesn't exist or the caller has no rights
     * to it — in both cases we treat the caller as unauthorized.
     *
     * Results are memoized per call via the supplied `cache` map so a list of
     * many runs sharing a CompanyIntegrationID incurs at most one lookup each.
     */
    private async userCanReadCompanyIntegration(
        companyIntegrationID: string,
        user: UserInfo,
        cache: Map<string, boolean>
    ): Promise<boolean> {
        const cached = cache.get(companyIntegrationID);
        if (cached !== undefined) {
            return cached;
        }

        const rv = new RunView();
        const result = await rv.RunView<MJCompanyIntegrationEntity>({
            EntityName: 'MJ: Company Integrations',
            ExtraFilter: `ID='${sqlUuid(companyIntegrationID, 'companyIntegrationID')}'`,
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
            Fields: ['ID']
        }, user);

        const authorized = result.Success && result.Results.length > 0;
        cache.set(companyIntegrationID, authorized);
        return authorized;
    }

    /**
     * Authorizes the caller for a single run artifact against EVERY connection the run touched.
     *
     * The rule itself — AND over the run's whole connection set, and why anything weaker leaks —
     * lives in {@link AuthorizeRunArtifact}. This method supplies the per-connection check, which is
     * the part that needs the caller's context and the data provider's row-level security.
     */
    private async authorizeRunArtifact(
        snap: IntegrationRunSnapshot,
        user: UserInfo,
        cache: Map<string, boolean>
    ): Promise<RunArtifactAuthorizationResult> {
        return AuthorizeRunArtifact(snap.manifest, ciID => this.userCanReadCompanyIntegration(ciID, user, cache));
    }

    /** Boolean form of {@link authorizeRunArtifact}, for the list path which needs no message. */
    private async userCanReadRunArtifact(
        snap: IntegrationRunSnapshot,
        user: UserInfo,
        cache: Map<string, boolean>
    ): Promise<boolean> {
        return (await this.authorizeRunArtifact(snap, user, cache)).Authorized;
    }

    /** Standard authorization-failure message for run-artifact endpoints. */
    private notAuthorizedForCompanyIntegrationMessage(companyIntegrationID: string): string {
        return `Not authorized to access runs for CompanyIntegration '${companyIntegrationID}'`;
    }

    /** The denial message for a run, naming the connection that blocked it when there is one. */
    private notAuthorizedForRunMessage(runID: string, deniedCompanyIntegrationID?: string): string {
        return deniedCompanyIntegrationID
            ? this.notAuthorizedForCompanyIntegrationMessage(deniedCompanyIntegrationID)
            : `Not authorized to access run '${runID}'`;
    }

    /**
     * Loads the CompanyIntegration + its parent Integration, then resolves the
     * appropriate connector via ConnectorFactory.
     *
     * NOTE: Entity objects loaded here come from the MJServer's copy of core-entities.
     * The integration-engine package may resolve its own copy of core-entities, causing
     * TypeScript nominal type mismatches. At runtime the objects are structurally identical,
     * so we cast through `unknown` at the boundary calls.
     */
    private async resolveConnector(
        companyIntegrationID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider
    ): Promise<{ connector: BaseIntegrationConnector; companyIntegration: MJCompanyIntegrationEntity }> {
        const md = provider;

        // Load the CompanyIntegration record
        const companyIntegration = await md.GetEntityObject<MJCompanyIntegrationEntity>(
            'MJ: Company Integrations',
            contextUser
        );
        const loaded = await companyIntegration.Load(companyIntegrationID);
        if (!loaded) {
            throw new Error(`CompanyIntegration with ID "${companyIntegrationID}" not found`);
        }

        // Load the parent Integration record
        const integration = await md.GetEntityObject<MJIntegrationEntity>(
            'MJ: Integrations',
            contextUser
        );
        const integrationLoaded = await integration.Load(companyIntegration.IntegrationID);
        if (!integrationLoaded) {
            throw new Error(`Integration with ID "${companyIntegration.IntegrationID}" not found`);
        }

        // ConnectorFactory.Resolve expects MJIntegrationEntity, which is the same type loaded above.
        // Both this file and ConnectorFactory import from @memberjunction/core-entities.
        const connector = ConnectorFactory.Resolve(integration);

        return { connector, companyIntegration };
    }

    private handleDiscoveryError(e: unknown): DiscoverObjectsOutput & DiscoverFieldsOutput {
        LogError(`Integration discovery error: ${this.formatError(e)}`);
        return {
            Success: false,
            Message: `Error: ${this.formatError(e)}`
        };
    }

    private formatError(e: unknown): string {
        return e instanceof Error ? e.message : String(e);
    }

    private static readonly VALID_PLATFORMS = new Set<string>(['sqlserver', 'postgresql']);

    /** Validates and narrows a platform string to the supported union type. */
    private validatePlatform(platform: string): 'sqlserver' | 'postgresql' {
        if (!IntegrationDiscoveryResolver.VALID_PLATFORMS.has(platform)) {
            throw new Error(`Unsupported platform "${platform}". Must be one of: ${[...IntegrationDiscoveryResolver.VALID_PLATFORMS].join(', ')}`);
        }
        return platform as 'sqlserver' | 'postgresql';
    }

    // ── CONNECTION TEST HELPERS ────────────────────────────────────────────

    /**
     * Tests connectivity for a given CompanyIntegration, reusing the same pattern as IntegrationTestConnection.
     */
    private async testConnectionForCI(
        companyIntegrationID: string,
        user: UserInfo,
        provider: IMetadataProvider
    ): Promise<ConnectionTestResult> {
        const { connector, companyIntegration } = await this.resolveConnector(companyIntegrationID, user, provider);
        const testFn = connector.TestConnection.bind(connector) as
            (ci: unknown, u: unknown) => Promise<ConnectionTestResult>;
        return testFn(companyIntegration, user);
    }

    /**
     * Runs IntegrationConnectorCreationPipeline + refreshes the metadata cache.
     * Shared by IntegrationCreateConnection's auto-refresh path and the
     * standalone IntegrationRefreshConnectorSchema mutation.
     */
    /**
     * Reconstructs a `SourceSchemaInfo` from already-persisted IntegrationObject
     * and IntegrationObjectField rows held by `IntegrationEngineBase`'s
     * in-memory cache.
     *
     * Why this exists: after the Phase 0 v5.39.x `MJCompanyIntegrationEntityServer`
     * hook fires the pipeline on `IsActive false→true`, the IO/IOF rows are
     * already fresh.  The legacy `IntegrationApplyAllBatch` / `ApplyAll` /
     * `ApplySchema` resolvers then called `connector.IntrospectSchema()` AGAIN
     * to feed `SchemaBuilder`, which produced a second full vendor-API
     * roundtrip (HubSpot 130 objects × 60+ DiscoverFields probes, ~100s
     * wasted on the user's HubSpot run).  Using the persisted rows skips
     * that round-trip entirely.
     *
     * Caveats:
     *   - The persisted `Type` is the MJ canonical type (string / int / datetime / …),
     *     NOT the original vendor source type.  `TypeMapper` in SchemaBuilder
     *     accepts canonical types so DDL generation still works; if a connector
     *     has unusual nuances around its source-type strings, fall back to live
     *     introspect (the caller can pass `forceLive: true`).
     *   - PrimaryKeyFields are recomputed from the IOF rows where
     *     `IsPrimaryKey=true`.
     *   - Foreign-key relationships are reconstructed from
     *     `RelatedIntegrationObjectID` lookups against the same cache.
     *   - Under a per-connection catalog the FIELD rows come from `scopedFields`
     *     (`LoadScopedFieldsForBuild`), never from the engine: a connection's field rows
     *     are warmed on demand by the sync loop only, so the engine answers `[]` for them
     *     during an apply and every object would build with no columns.
     */
    private buildSourceSchemaFromPersistedRows(
        integrationID: string,
        requestedNames?: string[],
        warningsOut?: string[],
        scopedFields?: ScopedBuildFields | null,
    ): SourceSchemaInfo {
        const engine = IntegrationEngineBase.Instance;
        // ACTIVE-only materialization: an object/field a given tenant doesn't expose is marked
        // Status='Inactive' by discovery (the phantom-skip), and MUST NOT be materialized — creating
        // empty tables/columns for absent objects wastes storage AND, more importantly, blows up the
        // per-entity CodeGen + advancedGen (AI form-layout) time on every ApplyAll. The sync path
        // already filters active (GetActiveIntegrationObjects); this build site now matches it.
        const ios = engine.GetActiveIntegrationObjects(integrationID);
        const filter = requestedNames && requestedNames.length > 0
            ? new Set(requestedNames.map(n => n.toLowerCase()))
            : null;

        // Cache (id → name) for FK relationship reconstruction.  Same-integration
        // only — cross-integration relationships are not modeled in the slot table.
        const ioByID = new Map<string, string>();
        for (const io of ios) ioByID.set(io.ID, io.Name);

        const result: SourceSchemaInfo = { Objects: [] };
        for (const io of ios) {
            if (filter && !filter.has(io.Name.toLowerCase())) continue;
            // Active fields only — an inactive (source-absent / deactivated) field is not materialized.
            const allFields = FieldsForBuild(io.ID, scopedFields, engine);
            const iofs = allFields.filter(iof => iof.Status === 'Active');

            const fields = iofs.map(iof => {
                const targetIOName = iof.RelatedIntegrationObjectID
                    ? ioByID.get(iof.RelatedIntegrationObjectID) ?? null
                    : null;
                return {
                    Name: iof.Name,
                    Label: iof.DisplayName ?? iof.Name,
                    Description: iof.Description ?? undefined,
                    SourceType: iof.Type ?? 'string',
                    IsRequired: iof.IsRequired ?? false,
                    AllowsNull: iof.AllowsNull ?? undefined,
                    MaxLength: iof.Length ?? null,
                    Precision: iof.Precision ?? null,
                    Scale: iof.Scale ?? null,
                    DefaultValue: iof.DefaultValue ?? null,
                    IsPrimaryKey: iof.IsPrimaryKey ?? false,
                    IsUniqueKey: iof.IsUniqueKey ?? false,
                    IsReadOnly: iof.IsReadOnly ?? false,
                    IsForeignKey: !!iof.RelatedIntegrationObjectID,
                    ForeignKeyTarget: targetIOName,
                };
            });

            result.Objects.push({
                ExternalName: io.Name,
                ExternalLabel: io.DisplayName ?? io.Name,
                Description: io.Description ?? undefined,
                Fields: fields,
                PrimaryKeyFields: IdentityKeyFields(iofs),
                Relationships: fields
                    .filter(f => f.IsForeignKey && f.ForeignKeyTarget)
                    .map(f => ({
                        FieldName: f.Name,
                        TargetObject: f.ForeignKeyTarget!,
                        TargetField: 'ID',
                    })),
                IncrementalWatermarkField: io.IncrementalWatermarkField ?? undefined,
            });
        }

        // Declared-but-inactive rows this rebuild left out. The caller decides what to do with the
        // strings (the apply path puts them on its Warnings); nothing is computed when no collector
        // was passed.
        if (warningsOut) warningsOut.push(...this.collectInactiveRowWarnings(integrationID, requestedNames, scopedFields));
        return result;
    }

    /**
     * Brings the integration catalog caches to committed state, then re-configures the engine from it.
     *
     * Both halves are needed and the ORDER is the point. `mj sync push` writes IO/IOF rows through
     * stored procedures, which fire no `BaseEntity` change events, so nothing invalidates the RunView
     * cache and `Config(true)` re-queries straight back into the stale entries. The per-connection
     * catalog entities are guarded individually because a workspace without that migration has not
     * registered them, and a missing entity must not fail an apply.
     *
     * One method so the single apply and the batch apply cannot drift apart on it again.
     */
    private async refreshIntegrationCatalogCaches(user: UserInfo, provider?: IMetadataProvider): Promise<void> {
        await LocalCacheManager.Instance.InvalidateEntityCaches('MJ: Integration Objects');
        await LocalCacheManager.Instance.InvalidateEntityCaches('MJ: Integration Object Fields');
        for (const perConnection of ['MJ: Company Integration Objects', 'MJ: Company Integration Object Fields']) {
            try { await LocalCacheManager.Instance.InvalidateEntityCaches(perConnection); } catch { /* not registered here */ }
        }
        await IntegrationEngine.Instance.Config(true, user, provider);
    }

    /**
     * The declared-but-inactive-row warnings for an apply, computed from the catalog rather than from
     * whichever schema object the apply happens to be holding.
     *
     * Separate from {@link buildSourceSchemaFromPersistedRows} because the two are independent
     * questions, and conflating them cost the batch path its warnings entirely: the batch builds its
     * source schema once and hands it down as `prefetchedSourceSchema`, which skips the rebuild — and
     * with it skipped the only place these warnings were ever collected. The warnings come from the
     * IO/IOF rows' `Status`, which is knowable whenever the integration and the requested names are,
     * so it never needed to ride along with a rebuild.
     *
     * `requestedNames` empty/undefined means "everything active", which deliberately does NOT report
     * deactivated objects (a large catalog carries hundreds and announcing them on every apply is
     * noise) — see ComputeInactiveRowWarnings.
     *
     * `scopedFields` is the connection's field rows when the apply runs under a per-connection catalog
     * (`LoadScopedFieldsForBuild`). The FIELD half of the warnings reads through it for the same reason
     * the rebuild does: the engine answers `[]` for a connection's fields during an apply, so reading
     * them from the engine would silently drop every field warning. Without it the engine is read, as
     * for the shared catalog.
     */
    private collectInactiveRowWarnings(integrationID: string, requestedNames?: string[], scopedFields?: ScopedBuildFields | null): string[] {
        const engine = IntegrationEngineBase.Instance;
        if (!scopedFields) return CollectInactiveRowWarnings(engine, integrationID, requestedNames);
        return CollectInactiveRowWarnings({
            GetActiveIntegrationObjects: id => engine.GetActiveIntegrationObjects(id),
            GetIntegrationObjectsByIntegrationID: id => engine.GetIntegrationObjectsByIntegrationID(id),
            GetIntegrationObjectFields: objectID => FieldsForBuild(objectID, scopedFields, engine),
        }, integrationID, requestedNames);
    }

    private async runSchemaRefreshPipeline(
        companyIntegrationID: string,
        user: UserInfo,
        provider: IMetadataProvider,
        universalPKConvention?: string,
        runID?: string,
    ): Promise<CreateConnectionPipelineSummary> {
        // Sync lock (#3656).  This pipeline rewrites the very IO/IOF rows, field
        // maps and DDL a sync reads, so it must not overlap a sync or another
        // maintenance operation for the same connection.  The two other
        // pipeline call sites — IntegrationRefreshConnectorSchema and
        // IntegrationSchemaEvolution — already take this lock inline; this is
        // the third and fourth (create/update/reactivate) finally taking it too.
        if (!IntegrationEngine.AcquireMaintenanceLock(companyIntegrationID, 'schema refresh')) {
            throw new Error(
                'Schema refresh not started: a sync or another maintenance operation is currently running for this connection. Retry after it completes.'
            );
        }
        try {
            return await this.runSchemaRefreshPipelineLocked(companyIntegrationID, user, provider, universalPKConvention, runID);
        } finally {
            IntegrationEngine.ReleaseMaintenanceLock(companyIntegrationID);
        }
    }

    /** The body of {@link runSchemaRefreshPipeline}, run with the maintenance lock held. */
    private async runSchemaRefreshPipelineLocked(
        companyIntegrationID: string,
        user: UserInfo,
        provider: IMetadataProvider,
        universalPKConvention?: string,
        runID?: string,
    ): Promise<CreateConnectionPipelineSummary> {
        const { connector, companyIntegration } = await this.resolveConnector(companyIntegrationID, user, provider);
        const pipeline = new IntegrationConnectorCreationPipeline();
        // SoftPKClassifier's LLM tier (universal → naming → statistical → LLM →
        // synthetic) only runs when this callback is supplied.  It used to be
        // wired by the CompanyIntegration save hook; with that hook gone
        // (#3738) it is wired here, so the create/update/reactivate paths keep
        // the same PK-inference quality they had before.
        const llmInference = await buildIntegrationLLMPKCallback(user);
        const runOpts = {
            Connector: connector,
            CompanyIntegration: companyIntegration,
            ContextUser: user,
            Provider: provider,
            UniversalPKConvention: universalPKConvention || undefined,
            ConsoleMirror: true,
            TriggerType: 'Manual' as const,
            LLMInference: llmInference ?? undefined,
            // Caller-supplied runID: lets the detached path hand a tailable ID back to the client
            // BEFORE the pipeline has done any work. Omitted ⇒ the pipeline generates its own.
            RunID: runID,
        };
        const result = await pipeline.Run(runOpts as unknown as Parameters<typeof pipeline.Run>[0]);

        // Refresh in-memory caches so downstream queries (object picker,
        // ApplyAll, etc.) see the just-written IO/IOF rows.
        await (provider ?? new Metadata()).Refresh();
        await IntegrationEngine.Instance.Config(true, user, provider);

        return {
            RunID: result.RunID,
            InProgress: false,
            Succeeded: result.Success,
            FailureMessage: result.FailureMessage,
            ObjectsCreated: result.PersistResult?.ObjectsCreated ?? 0,
            ObjectsUpdated: result.PersistResult?.ObjectsUpdated ?? 0,
            FieldsCreated: result.PersistResult?.FieldsCreated ?? 0,
            FieldsUpdated: result.PersistResult?.FieldsUpdated ?? 0,
            UnresolvedObjects: result.UnresolvedObjects,
            PKVerdicts: result.PKVerdicts.map(v => ({
                ObjectName: v.ObjectName,
                Confident: v.Confident,
                Nominee: v.Nominee,
                Confidence: v.Confidence,
                Strategy: v.Strategy,
                Reason: v.Reason,
            })),
        };
    }

    /**
     * Launches the schema-refresh pipeline WITHOUT awaiting it and returns a summary carrying the
     * tailable `RunID` and `InProgress: true`.
     *
     * Why: the pipeline is a live vendor introspect — minutes on a large catalog (HubSpot: 130
     * objects). Awaiting it inline holds the create/update mutation open for that entire time, so the
     * connection wizard's Finish button sits on an indeterminate spinner with no way to tell progress
     * from a hang. The pipeline already writes a complete, durable, per-run event stream keyed by its
     * runID; the only thing missing was handing that ID to the caller BEFORE the work starts. Hence
     * the caller-supplied runID.
     *
     * Trade-off the caller opts into: the mutation no longer reports what the refresh found (counts
     * are placeholder zeros) and a refresh failure no longer surfaces in the mutation's Message — both
     * live on the run stream instead. That is why `awaitSchemaRefresh` defaults to true.
     *
     * ON CREATE this is the only refresh that runs. #3738 removed the activation hook that used to
     * fire the same pipeline inside `Save()`, awaited — which had made the create mutation pay a full
     * introspect before ever reaching this method, and had run it BEFORE the connection test, so a
     * rejected connection was rolled back with its discovered schema already written.
     *
     * Belt and braces: if the launch below IS coalesced onto some other run for this connection (a
     * concurrent refresh, a repeat click), the pipeline publishes a terminal alias run under `runID`
     * naming the run that served it — so the ID handed back here is tailable in every case.
     */
    private startSchemaRefreshPipelineDetached(
        companyIntegrationID: string,
        user: UserInfo,
        provider: IMetadataProvider,
        universalPKConvention?: string,
    ): CreateConnectionPipelineSummary {
        const runID = IntegrationProgressEmitter.newRunID('connector');
        // Deliberately not awaited. Once the pipeline is running it records every outcome on this
        // run's artifact stream under `runID` itself — but it can also throw BEFORE it ever
        // constructs its emitter (connector-driver resolution, a missing Integration row), and in
        // the blocking path that throw surfaced in the mutation's Message. Detached, the caller has
        // already been handed `runID` and has nothing but the stream to watch, so a pre-emitter
        // throw must be published onto that stream — otherwise the run never appears at all and a
        // tailer waits forever on a run ID that will never produce an event.
        void this.runSchemaRefreshPipeline(companyIntegrationID, user, provider, universalPKConvention, runID)
            .catch(err => this.publishDetachedLaunchFailure(runID, companyIntegrationID, err));
        return {
            RunID: runID,
            InProgress: true,
            // Not known yet — the run has only just been launched.
            Succeeded: false,
            ObjectsCreated: 0,
            ObjectsUpdated: 0,
            FieldsCreated: 0,
            FieldsUpdated: 0,
            UnresolvedObjects: [],
            PKVerdicts: [],
        };
    }

    /**
     * Terminates a detached run that failed BEFORE the pipeline could open its own artifact stream.
     *
     * The pipeline constructs its emitter inside `Run()`, so anything that throws on the way there —
     * connector-driver resolution (`No connector registered for driver class "X"`), a missing
     * Integration row, a CompanyIntegration that vanished — produces no run directory at all. In the
     * blocking path that throw surfaced in the mutation's Message. Detached, the caller has already
     * been handed the run ID and has only the stream to watch, so the failure has to be published
     * there or the run is invisible forever.
     *
     * Only ever called on the rejection path: if the pipeline got far enough to build its own emitter
     * it terminates its own run, and a pipeline that completed never reaches here.
     */
    private publishDetachedLaunchFailure(runID: string, companyIntegrationID: string, err: unknown): void {
        const message = this.formatError(err);
        LogError(`Detached schema refresh (run ${runID}) failed: ${message}`);
        try {
            const emitter = new IntegrationProgressEmitter({
                runID,
                runKind: 'ConnectorCreation',
                companyIntegrationID,
                triggerType: 'Manual',
                startedAt: new Date().toISOString(),
            });
            emitter.runStart('Detached schema refresh launch');
            emitter.stageError('Launch', message, { code: 'schema-refresh-launch-failed' });
            void emitter.fail(`Schema refresh could not start: ${message}`, 'schema-refresh-launch-failed')
                .catch(e => LogError(`Detached schema refresh (run ${runID}): failure artifact write failed — ${e}`));
        } catch (e) {
            // Progress reporting must never mask the original failure, which is already logged above.
            LogError(`Detached schema refresh (run ${runID}): could not open failure artifact — ${e}`);
        }
    }

    /**
     * Rolls back a freshly created connection by deleting both the CompanyIntegration and Credential records.
     */
    private async rollbackCreatedConnection(
        ci: MJCompanyIntegrationEntity,
        credential: MJCredentialEntity
    ): Promise<void> {
        try { await ci.Delete(); } catch (e) { LogError(`Rollback: failed to delete CompanyIntegration: ${this.formatError(e)}`); }
        try { await credential.Delete(); } catch (e) { LogError(`Rollback: failed to delete Credential: ${this.formatError(e)}`); }
    }

    /**
     * Cascades the deletion of a CompanyIntegration's linked Credential as part of the
     * supplied TransactionGroup, so the encrypted-credential row is removed atomically
     * with the rest of the connection cascade (rolls back together on tg failure).
     *
     * Safety:
     *  - No-op when {@link credentialID} is null/empty.
     *  - Skips the delete when ANOTHER CompanyIntegration still references the same
     *    CredentialID (shared credential) — only the sole referencer may delete it.
     *
     * @returns true if the credential was attached to the tg for deletion; false otherwise.
     */
    private async cascadeDeleteCredential(
        credentialID: string | null | undefined,
        companyIntegrationID: string,
        tg: TransactionGroupBase,
        rv: RunView,
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<boolean> {
        if (!credentialID) return false; // no linked credential — nothing to do

        // Shared-credential safety: do not delete if any OTHER CompanyIntegration uses it.
        const sharedResult = await rv.RunView<MJCompanyIntegrationEntity>({
            EntityName: 'MJ: Company Integrations',
            ExtraFilter: `CredentialID='${sqlUuid(credentialID, 'credentialID')}' AND ID<>'${sqlUuid(companyIntegrationID, 'companyIntegrationID')}'`,
            ResultType: 'simple',
            Fields: ['ID']
        }, user);
        if (sharedResult.Success && sharedResult.Results.length > 0) {
            LogStatus(`IntegrationDeleteConnection: credential ${credentialID} is shared by ${sharedResult.Results.length} other connection(s); leaving it in place`);
            return false;
        }

        const credential = await provider.GetEntityObject<MJCredentialEntity>('MJ: Credentials', user);
        const loaded = await credential.InnerLoad(CompositeKey.FromID(credentialID));
        if (!loaded) return false; // already gone — treat as nothing to cascade

        credential.TransactionGroup = tg;
        await credential.Delete();
        return true;
    }

    /**
     * Snapshots the current credential Values for a given credential ID so they can be restored on rollback.
     */
    private async snapshotCredentialValues(
        credentialID: string | undefined,
        user: UserInfo,
        provider: IMetadataProvider
    ): Promise<string | undefined> {
        if (!credentialID) return undefined;
        const credential = await provider.GetEntityObject<MJCredentialEntity>('MJ: Credentials', user);
        const loaded = await credential.InnerLoad(CompositeKey.FromID(credentialID));
        return loaded ? credential.Values : undefined;
    }

    /**
     * Reverts an update to a CompanyIntegration by restoring old configuration, externalSystemID,
     * and credential values.
     */
    private async revertUpdateConnection(
        ci: MJCompanyIntegrationEntity,
        oldConfiguration: string | undefined,
        oldExternalSystemID: string | undefined,
        oldCredentialValues: string | undefined,
        user: UserInfo,
        provider: IMetadataProvider
    ): Promise<void> {
        try {
            // Revert CI fields
            let dirty = false;
            if (oldConfiguration !== undefined) { ci.Configuration = oldConfiguration; dirty = true; }
            if (oldExternalSystemID !== undefined) { ci.ExternalSystemID = oldExternalSystemID; dirty = true; }
            if (dirty) await ci.Save();

            // Revert credential values
            if (oldCredentialValues !== undefined && ci.CredentialID) {
                const credential = await provider.GetEntityObject<MJCredentialEntity>('MJ: Credentials', user);
                const loaded = await credential.InnerLoad(CompositeKey.FromID(ci.CredentialID));
                if (loaded) {
                    credential.Values = oldCredentialValues;
                    await credential.Save();
                }
            }
        } catch (e) {
            LogError(`Revert update connection failed: ${this.formatError(e)}`);
        }
    }

    // ── CONNECTION LIFECYCLE ─────────────────────────────────────────────

    /**
     * Lists all CompanyIntegrations (optionally filtered by active status).
     * Returns key fields for dashboard display without requiring a raw RunView call.
     */
    @Query(() => ListConnectionsOutput)
    async IntegrationListConnections(
        @Arg("activeOnly", { defaultValue: true }) activeOnly: boolean,
        @Arg("companyID", { nullable: true }) companyID: string,
        @Ctx() ctx: AppContext
    ): Promise<ListConnectionsOutput> {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const rv = new RunView();
            // Boolean literal goes through the active provider's dialect:
            //   SQL Server emits `= 1`, PostgreSQL emits `= TRUE`.
            // Filter stays server-side; no client-side `.filter()` post-pass.
            const provider = GetReadOnlyProvider(ctx.providers, { allowFallbackToReadWrite: true }) as unknown as DatabaseProviderBase;
            const filters: string[] = [];
            if (companyID) filters.push(`CompanyID='${sqlUuid(companyID, 'companyID')}'`);
            if (activeOnly) filters.push(`IsActive = ${provider.Dialect.BooleanLiteral(true)}`);
            const filter = filters.join(' AND ');
            const result = await rv.RunView<MJCompanyIntegrationEntity>({
                EntityName: 'MJ: Company Integrations',
                ExtraFilter: filter,
                OrderBy: 'Integration ASC',
                ResultType: 'simple',
                Fields: [
                    'ID', 'Integration', 'IntegrationID', 'CompanyID', 'Company',
                    'IsActive', 'ScheduleEnabled', 'CronExpression',
                    'ExternalSystemID', 'InstanceCode', 'StorageMode', '__mj_CreatedAt'
                ]
            }, user);

            if (!result.Success) return { Success: false, Message: result.ErrorMessage || 'Query failed' };

            const filteredResults = result.Results;

            return {
                Success: true,
                Message: `${filteredResults.length} connections`,
                Connections: filteredResults.map(ci => ({
                    ID: ci.ID,
                    IntegrationName: ci.Integration,
                    IntegrationID: ci.IntegrationID,
                    CompanyID: ci.CompanyID,
                    Company: ci.Company,
                    IsActive: ci.IsActive,
                    ScheduleEnabled: ci.ScheduleEnabled ?? false,
                    CronExpression: ci.CronExpression ?? undefined,
                    InstanceCode: ci.InstanceCode ?? undefined,
                    StorageMode: ci.StorageMode ?? 'Shared',
                    CreatedAt: ci.__mj_CreatedAt?.toISOString() ?? '',
                }))
            };
        } catch (e) {
            LogError(`IntegrationListConnections error: ${e}`);
            return { Success: false, Message: this.formatError(e) };
        }
    }

    /**
     * Creates a CompanyIntegration with a linked Credential entity for encrypted credential storage.
     */
    @Mutation(() => CreateConnectionOutput)
    @RequireSystemUser()
    async IntegrationCreateConnection(
        @Arg("input") input: CreateConnectionInput,
        @Arg("testConnection", () => Boolean, { defaultValue: false }) testConnection: boolean,
        @Arg("runSchemaRefresh", () => Boolean, { defaultValue: true, description: "When true (default) and TestConnection succeeds, automatically runs IntegrationConnectorCreationPipeline (live introspect → persist Declared/Discovered/Custom → SoftPKClassifier). The intermittent server-side work the wizard's Forward step represents." }) runSchemaRefresh: boolean,
        @Arg("universalPKConvention", { nullable: true, description: "Optional vendor-wide PK hint (e.g. 'id' for HubSpot). Improves SoftPKClassifier convergence." }) universalPKConvention: string | undefined,
        @Arg("awaitSchemaRefresh", () => Boolean, { defaultValue: true, description: "When false, the schema refresh is launched detached and this mutation returns immediately with SchemaRefresh.RunID + InProgress=true — tail that run instead of blocking on a minutes-long live introspect. The introspect happens exactly once either way, and always AFTER the connection test, so a failed test rolls back a connection that left no discovered schema behind. Default true preserves the blocking behaviour (counts returned inline)." }) awaitSchemaRefresh: boolean,
        @Ctx() ctx: AppContext
    ): Promise<CreateConnectionOutput> {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const md = GetReadWriteProvider(ctx.providers, { allowFallbackToReadOnly: true }) as unknown as IMetadataProvider;

            // 1. Create Credential record with encrypted values
            const credential = await md.GetEntityObject<MJCredentialEntity>('MJ: Credentials', user);
            credential.NewRecord();
            credential.CredentialTypeID = input.CredentialTypeID;
            credential.Name = input.CredentialName;
            credential.Values = input.CredentialValues;
            credential.IsActive = true;

            const credSaved = await credential.Save();
            if (!credSaved) {
                const err = credential.LatestResult?.Message || 'Unknown error';
                return { Success: false, Message: `Failed to create Credential: ${err}` };
            }
            const credentialID = credential.ID;

            // 2. Create CompanyIntegration linked to the Credential
            const ci = await md.GetEntityObject<MJCompanyIntegrationEntityServer>('MJ: Company Integrations', user);
            ci.NewRecord();
            ci.IntegrationID = input.IntegrationID;
            ci.CompanyID = input.CompanyID;
            ci.CredentialID = credentialID;
            // Created INACTIVE on purpose (#3738).  A connection is not marked
            // active until its credential has had a chance to prove itself in
            // step 3 below — so nothing downstream ever observes an active row
            // backed by a password that is about to be rejected and rolled back.
            ci.IsActive = false;
            ci.Name = input.CredentialName; // Name is required on CompanyIntegration
            if (input.ExternalSystemID) ci.ExternalSystemID = input.ExternalSystemID;
            if (input.Configuration) ci.Configuration = input.Configuration;
            if (input.InstanceCode !== undefined) ci.InstanceCode = input.InstanceCode;
            if (input.StorageMode !== undefined) ci.StorageMode = input.StorageMode as 'Shared' | 'Per Instance';

            // Whether the refresh runs detached (this resolver owns it and returns a tailable RunID)
            // or inline below. No save-side refresh exists to coordinate with any more — #3738 removed
            // the activation hook, so every refresh on this path is one this method asked for.
            const ownSchemaRefresh = runSchemaRefresh && !awaitSchemaRefresh;

            const saved = await ci.Save();
            if (!saved) {
                const validationErrors = ci.LatestResult?.Message || 'Unknown validation error';
                return { Success: false, Message: `Failed to save CompanyIntegration: ${validationErrors}` };
            }

            // 3. Optionally test the connection; rollback on failure
            let testPassed: boolean = !testConnection; // if no test asked, treat as "passed" so the refresh below still runs
            let testMessage = '';
            if (testConnection) {
                const testResult = await this.testConnectionForCI(ci.ID, user, md);
                if (!testResult.Success) {
                    await this.rollbackCreatedConnection(ci, credential);
                    return {
                        Success: false,
                        Message: `Connection test failed: ${testResult.Message}. Connection was not saved.`,
                        ConnectionTestSuccess: false,
                        ConnectionTestMessage: testResult.Message
                    };
                }
                testPassed = true;
                testMessage = testResult.Message;
            }

            // 3b. Credential has proven itself (or the caller declined a test,
            // which is the pre-existing default) — activate.  Ordering matters:
            // this save is what makes the connection usable, and it must not
            // happen while the credential is still unverified.
            ci.IsActive = true;
            if (!await ci.Save()) {
                await this.rollbackCreatedConnection(ci, credential);
                return {
                    Success: false,
                    Message: `Failed to activate CompanyIntegration: ${ci.LatestResult?.Message || 'Unknown error'}`,
                };
            }

            // 4. Auto-run schema refresh pipeline (intermittent server-side period).
            // Fires whenever runSchemaRefresh=true, regardless of whether the
            // caller also asked for a test.  The wizard may have tested separately
            // and just be hitting Create to save.
            let schemaRefreshSummary: CreateConnectionPipelineSummary | undefined;
            if (ownSchemaRefresh) {
                schemaRefreshSummary = this.startSchemaRefreshPipelineDetached(ci.ID, user, md, universalPKConvention);
            } else if (runSchemaRefresh) {
                try {
                    const refreshResult = await this.runSchemaRefreshPipeline(
                        ci.ID, user, md, universalPKConvention
                    );
                    schemaRefreshSummary = refreshResult;
                } catch (refreshErr) {
                    // Refresh failure does NOT roll back the connection —
                    // user can re-run via IntegrationRefreshConnectorSchema.
                    LogError(`IntegrationCreateConnection: pipeline error — ${refreshErr}`);
                }
            }

            if (testConnection || schemaRefreshSummary) {
                return {
                    Success: true,
                    Message: BuildCreateConnectionMessage(testConnection, schemaRefreshSummary),
                    CompanyIntegrationID: ci.ID,
                    CredentialID: credentialID,
                    ConnectionTestSuccess: testPassed,
                    ConnectionTestMessage: testMessage,
                    SchemaRefresh: schemaRefreshSummary,
                };
            }

            return {
                Success: true,
                Message: 'Connection created',
                CompanyIntegrationID: ci.ID,
                CredentialID: credentialID
            };
        } catch (e) {
            LogError(`IntegrationCreateConnection error: ${e}`);
            return { Success: false, Message: this.formatError(e) };
        }
    }

    /**
     * Updates credential values and/or configuration on an existing CompanyIntegration.
     */
    @Mutation(() => MutationResultOutput)
    async IntegrationUpdateConnection(
        @Arg("companyIntegrationID") companyIntegrationID: string,
        @Arg("credentialValues", { nullable: true }) credentialValues: string,
        @Arg("configuration", { nullable: true }) configuration: string,
        @Arg("externalSystemID", { nullable: true }) externalSystemID: string,
        @Arg("instanceCode", { nullable: true }) instanceCode: string | undefined,
        @Arg("storageMode", { nullable: true }) storageMode: string | undefined,
        @Arg("testConnection", () => Boolean, { defaultValue: false }) testConnection: boolean,
        @Arg("runSchemaRefresh", () => Boolean, { defaultValue: true, description: "When true (default) and TestConnection succeeds, automatically runs IntegrationConnectorCreationPipeline. Same intermittent server-side step as the create flow." }) runSchemaRefresh: boolean,
        @Arg("universalPKConvention", { nullable: true, description: "Optional vendor-wide PK hint (e.g. 'id' for HubSpot)" }) universalPKConvention: string | undefined,
        @Arg("awaitSchemaRefresh", () => Boolean, { defaultValue: true, description: "When false, the schema refresh is launched detached and this mutation returns immediately with the run ID to tail instead of blocking on a minutes-long live introspect. Default true preserves the blocking behaviour." }) awaitSchemaRefresh: boolean,
        @Ctx() ctx: AppContext
    ): Promise<MutationResultOutput> {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const md = GetReadWriteProvider(ctx.providers, { allowFallbackToReadOnly: true }) as unknown as IMetadataProvider;
            const ci = await md.GetEntityObject<MJCompanyIntegrationEntity>('MJ: Company Integrations', user);
            const loaded = await ci.InnerLoad(CompositeKey.FromID(companyIntegrationID));
            if (!loaded) return { Success: false, Message: 'CompanyIntegration not found' };

            // Snapshot old values for rollback if testConnection is requested
            const oldCredentialValues = credentialValues ? await this.snapshotCredentialValues(ci.CredentialID, user, md) : undefined;
            const oldConfiguration = ci.Configuration;
            const oldExternalSystemID = ci.ExternalSystemID;

            // Update linked Credential values if provided
            if (credentialValues) {
                const credentialID = ci.CredentialID;
                if (!credentialID) {
                    return { Success: false, Message: 'No linked Credential — use IntegrationCreateConnection first' };
                }
                const credential = await md.GetEntityObject<MJCredentialEntity>('MJ: Credentials', user);
                const credLoaded = await credential.InnerLoad(CompositeKey.FromID(credentialID));
                if (!credLoaded) return { Success: false, Message: 'Linked Credential not found' };
                credential.Values = credentialValues;
                if (!await credential.Save()) return { Success: false, Message: 'Failed to update Credential' };
            }

            let dirty = false;
            if (configuration !== undefined && configuration !== null) { ci.Configuration = configuration; dirty = true; }
            if (externalSystemID !== undefined && externalSystemID !== null) { ci.ExternalSystemID = externalSystemID; dirty = true; }
            if (instanceCode !== undefined) { ci.InstanceCode = instanceCode; dirty = true; }
            if (storageMode !== undefined && storageMode !== null) { ci.StorageMode = storageMode as 'Shared' | 'Per Instance'; dirty = true; }

            if (dirty && !await ci.Save()) return { Success: false, Message: ci.LatestResult?.CompleteMessage || ci.LatestResult?.Message || 'Failed to save CompanyIntegration' };

            // Optionally test the connection; revert on failure
            if (testConnection) {
                const testResult = await this.testConnectionForCI(companyIntegrationID, user, md);
                if (!testResult.Success) {
                    await this.revertUpdateConnection(ci, oldConfiguration, oldExternalSystemID, oldCredentialValues, user, md);
                    return { Success: false, Message: `Connection test failed: ${testResult.Message}. Changes have been reverted.` };
                }
            }

            // Auto-run schema refresh pipeline (intermittent server-side period).
            // Fires whenever runSchemaRefresh=true, regardless of whether the
            // caller also asked for a test — the wizard may have tested separately
            // already and is just hitting Update to save edits.
            if (runSchemaRefresh && !awaitSchemaRefresh) {
                const detached = this.startSchemaRefreshPipelineDetached(companyIntegrationID, user, md, universalPKConvention);
                return { Success: true, Message: BuildDetachedRefreshMessage(detached.RunID) };
            }
            if (runSchemaRefresh) {
                try {
                    const refreshResult = await this.runSchemaRefreshPipeline(
                        companyIntegrationID, user, md, universalPKConvention
                    );
                    return { Success: true, Message: BuildUpdateConnectionMessage(refreshResult) };
                } catch (refreshErr) {
                    LogError(`IntegrationUpdateConnection: pipeline error — ${refreshErr}`);
                    return { Success: true, Message: `Updated (schema refresh failed: ${this.formatError(refreshErr)})` };
                }
            }

            return { Success: true, Message: 'Updated' };
        } catch (e) {
            LogError(`IntegrationUpdateConnection error: ${e}`);
            return { Success: false, Message: this.formatError(e) };
        }
    }

    /**
     * Sets the per-connection sync tuning (rate limit, concurrency, time budget, pipeline flags) as
     * STRUCTURED typed fields, merged into CompanyIntegration.Configuration (other keys preserved).
     * These are the exact keys the IntegrationEngine reads at runtime, so they become customizable
     * via the API instead of hidden code constants. Returns the merged config typed.
     */
    @Mutation(() => IntegrationSyncConfigOutput)
    async IntegrationSetSyncConfig(
        @Arg("companyIntegrationID") companyIntegrationID: string,
        @Arg("config", () => IntegrationSyncConfigInput) config: IntegrationSyncConfigInput,
        @Ctx() ctx: AppContext
    ): Promise<IntegrationSyncConfigOutput> {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const md = GetReadWriteProvider(ctx.providers, { allowFallbackToReadOnly: true }) as unknown as IMetadataProvider;
            const ci = await md.GetEntityObject<MJCompanyIntegrationEntity>('MJ: Company Integrations', user);
            if (!await ci.InnerLoad(CompositeKey.FromID(companyIntegrationID))) {
                return { Success: false, Message: 'CompanyIntegration not found' };
            }
            let cfg: Record<string, unknown> = {};
            try { if (ci.Configuration) cfg = JSON.parse(ci.Configuration) as Record<string, unknown>; } catch { cfg = {}; }
            const set = (key: string, val: unknown) => { if (val !== undefined && val !== null) cfg[key] = val; };
            set('syncConcurrency', config.SyncConcurrency);
            set('maxConcurrency', config.MaxConcurrency);
            set('rateLimitTokensPerSec', config.RateLimitTokensPerSec);
            set('rateLimitBurst', config.RateLimitBurst);
            set('crossLayerPipeline', config.CrossLayerPipeline);
            set('partitionReconcile', config.PartitionReconcile);
            set('discoveryTimeBudgetMs', config.DiscoveryTimeBudgetMs);
            set('fetchTimeoutMs', config.FetchTimeoutMs);
            set('discoveryBatchSize', config.DiscoveryBatchSize);
            set('discoveryMaxRecords', config.DiscoveryMaxRecords);
            set('deactivateAbsent', config.DeactivateAbsent);
            ci.Configuration = JSON.stringify(cfg);
            if (!await ci.Save()) return { Success: false, Message: `Failed to save: ${ci.LatestResult?.CompleteMessage ?? 'unknown'}` };
            return { Success: true, Message: 'Sync config updated', ...this.readSyncConfig(cfg) };
        } catch (e) {
            LogError(`IntegrationSetSyncConfig error: ${e}`);
            return { Success: false, Message: this.formatError(e) };
        }
    }

    /** Reads the per-connection sync tuning back as STRUCTURED typed fields. */
    @Query(() => IntegrationSyncConfigOutput)
    async IntegrationGetSyncConfig(
        @Arg("companyIntegrationID") companyIntegrationID: string,
        @Ctx() ctx: AppContext
    ): Promise<IntegrationSyncConfigOutput> {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const md = GetReadWriteProvider(ctx.providers, { allowFallbackToReadOnly: true }) as unknown as IMetadataProvider;
            const ci = await md.GetEntityObject<MJCompanyIntegrationEntity>('MJ: Company Integrations', user);
            if (!await ci.InnerLoad(CompositeKey.FromID(companyIntegrationID))) {
                return { Success: false, Message: 'CompanyIntegration not found' };
            }
            let cfg: Record<string, unknown> = {};
            try { if (ci.Configuration) cfg = JSON.parse(ci.Configuration) as Record<string, unknown>; } catch { cfg = {}; }
            return { Success: true, Message: 'OK', ...this.readSyncConfig(cfg) };
        } catch (e) {
            LogError(`IntegrationGetSyncConfig error: ${e}`);
            return { Success: false, Message: this.formatError(e) };
        }
    }

    /** Reads a single boolean key from a CompanyIntegration.Configuration JSON string (undefined if absent/malformed). */
    private readConfigBool(configuration: string | null | undefined, key: string): boolean | undefined {
        try {
            if (!configuration) return undefined;
            const v = (JSON.parse(configuration) as Record<string, unknown>)[key];
            return typeof v === 'boolean' ? v : undefined;
        } catch { return undefined; }
    }

    /** Extracts the typed sync-config fields from a parsed Configuration object (type-guarded). */
    private readSyncConfig(cfg: Record<string, unknown>): Partial<IntegrationSyncConfigOutput> {
        const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
        const bool = (v: unknown) => (typeof v === 'boolean' ? v : undefined);
        return {
            SyncConcurrency: num(cfg.syncConcurrency),
            MaxConcurrency: num(cfg.maxConcurrency),
            RateLimitTokensPerSec: num(cfg.rateLimitTokensPerSec),
            RateLimitBurst: num(cfg.rateLimitBurst),
            CrossLayerPipeline: bool(cfg.crossLayerPipeline),
            PartitionReconcile: bool(cfg.partitionReconcile),
            DiscoveryTimeBudgetMs: num(cfg.discoveryTimeBudgetMs),
            FetchTimeoutMs: num(cfg.fetchTimeoutMs),
            DiscoveryBatchSize: num(cfg.discoveryBatchSize),
            DiscoveryMaxRecords: num(cfg.discoveryMaxRecords),
            DeactivateAbsent: bool(cfg.deactivateAbsent),
        };
    }

    /** The MJ entity names this connection has entity maps for (for whole-connection scope). */
    private async getMappedEntityNames(companyIntegrationID: string, user: UserInfo): Promise<string[]> {
        const rv = new RunView();
        const res = await rv.RunView<{ Entity: string }>({
            EntityName: 'MJ: Company Integration Entity Maps',
            ExtraFilter: `CompanyIntegrationID='${sqlUuid(companyIntegrationID, 'companyIntegrationID')}'`,
            Fields: ['Entity'],
            ResultType: 'simple',
        }, user);
        if (!res.Success) return [];
        return Array.from(new Set((res.Results ?? []).map(r => r.Entity).filter((e): e is string => !!e)));
    }

    /**
     * Lists the custom-column CANDIDATES captured in the overflow column awaiting promotion — the "new
     * columns found" for a connection. READ-ONLY (no schema change, no RSU). Scope to one entity via
     * entityName, or omit to list across all the connection's mapped entities. Computed live (overflow keys
     * minus already-mapped/already-a-column), so it is inherently deduped against anything a concurrent
     * discovery already promoted.
     */
    @Query(() => CustomColumnCandidatesOutput)
    async IntegrationListCustomColumnCandidates(
        @Arg("companyIntegrationID") companyIntegrationID: string,
        @Arg("entityName", { nullable: true }) entityName: string | undefined,
        @Ctx() ctx: AppContext
    ): Promise<CustomColumnCandidatesOutput> {
        return WithCatalogScope(companyIntegrationID, async () => {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const provider = GetReadWriteProvider(ctx.providers, { allowFallbackToReadOnly: true }) as unknown as IMetadataProvider;
            const promoter = new IntegrationCustomColumnPromoter(user, provider);
            const entityNames = entityName ? [entityName] : await this.getMappedEntityNames(companyIntegrationID, user);
            const candidates: CustomColumnCandidate[] = [];
            for (const en of entityNames) {
                candidates.push(...await promoter.ListCandidates(companyIntegrationID, en));
            }
            return { Success: true, Message: `${candidates.length} candidate column(s) found`, Candidates: candidates };
        } catch (e) {
            LogError(`IntegrationListCustomColumnCandidates error: ${e}`);
            return { Success: false, Message: this.formatError(e), Candidates: [] };
        }
        });
    }

    /**
     * On-demand promotion of captured custom columns: runs RSU (ADD COLUMN + register EntityField + field map),
     * which may require a server restart to expose them over GraphQL. This is the USER-ACCEPTED trigger — by
     * default a sync only CAPTURES to the overflow column (auto-promote is opt-in per connection via
     * Configuration.autoPromoteCustomColumns). Scope via entityNames, or omit to promote across all mapped
     * entities. Idempotent: already-promoted/mapped keys are skipped (safe to re-run / run alongside discovery).
     */
    @Mutation(() => PromoteCustomColumnsOutput)
    @RequireSystemUser()
    async IntegrationPromoteCustomColumns(
        @Arg("companyIntegrationID") companyIntegrationID: string,
        @Arg("entityNames", () => [String], { nullable: true }) entityNames: string[] | undefined,
        @Ctx() ctx: AppContext
    ): Promise<PromoteCustomColumnsOutput> {
        return WithCatalogScope(companyIntegrationID, async () => {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const provider = GetReadWriteProvider(ctx.providers) as unknown as IMetadataProvider;
            const targets = (entityNames && entityNames.length > 0) ? entityNames : await this.getMappedEntityNames(companyIntegrationID, user);
            if (targets.length === 0) {
                return { Success: true, Message: 'No mapped entities to promote', Promoted: false, ColumnsAdded: [], SchemaUpdatePending: false };
            }
            const promoter = new IntegrationCustomColumnPromoter(user, provider);
            const result = await promoter.PromoteForSync(companyIntegrationID, targets);
            return {
                Success: true,
                Message: result.Promoted ? `Promoted ${result.ColumnsAdded.length} column(s)` : 'No columns required promotion',
                Promoted: result.Promoted,
                ColumnsAdded: result.ColumnsAdded.map(c => ({ EntityName: c.EntityName, ColumnName: c.ColumnName })),
                SchemaUpdatePending: result.SchemaUpdatePending,
            };
        } catch (e) {
            LogError(`IntegrationPromoteCustomColumns error: ${e}`);
            return { Success: false, Message: this.formatError(e), Promoted: false, ColumnsAdded: [], SchemaUpdatePending: false };
        }
        });
    }

    /**
     * Pauses a connection: IsActive=false, both scheduled jobs paused, and a stop requested for
     * any sync already in flight.
     *
     * It used to be the first of those three only. The engine checks IsActive before a sync, so
     * manual syncs did stop — but the CRON jobs kept firing (a sync schedule woke, was refused,
     * and wrote a failed run, every tick, for as long as the connection stayed paused), the
     * DISCOVERY schedule kept firing and was not refused at all (a paused connection went on
     * rescanning the vendor on a timer, spending rate budget and rewriting the catalog the pause
     * was meant to freeze), and an in-flight sync ran to completion.
     *
     * ORDER IS DELIBERATE. IsActive is written FIRST, because it is the flag every other actor
     * reads: once it is false, nothing new can start, so a failure in any later step degrades the
     * pause rather than voiding it. The schedules come next. The cancel is last and is
     * best-effort by nature — a running sync belongs to whichever process owns it.
     *
     * WHAT PAUSE DOES NOT TOUCH: entity maps. Their Status is the user's own selection of which
     * tables sync, and a pause that silently deselected tables would be undone wrong on resume.
     *
     * The reply distinguishes a stop that will happen from one that will not — see
     * {@link DeactivateConnectionOutput}.
     */
    @Mutation(() => DeactivateConnectionOutput)
    async IntegrationDeactivateConnection(
        @Arg("companyIntegrationID") companyIntegrationID: string,
        @Ctx() ctx: AppContext
    ): Promise<DeactivateConnectionOutput> {
        return withConnectionLifecycleLock(companyIntegrationID, async () => {
        const empty = { SchedulesPaused: 0, CancelRequested: false, CancelScope: 'none' as CancelScope };
        try {
            const user = this.getAuthenticatedUser(ctx);
            const md = GetReadWriteProvider(ctx.providers, { allowFallbackToReadOnly: true }) as unknown as IMetadataProvider;
            const ci = await md.GetEntityObject<MJCompanyIntegrationEntity>('MJ: Company Integrations', user);
            const loaded = await ci.InnerLoad(CompositeKey.FromID(companyIntegrationID));
            if (!loaded) return { Success: false, Message: 'CompanyIntegration not found', ...empty };

            // 1. The flag first — see ORDER IS DELIBERATE above.
            ci.IsActive = false;
            if (!await ci.Save()) return { Success: false, Message: 'Failed to deactivate', ...empty };

            const notes: string[] = [];

            // 2. Schedules. A pause of an already-paused connection moves nothing and must not
            //    overwrite the record the FIRST pause left — DecidePauseWrite is that guard.
            //    The record is saved BEFORE any job moves: a job paused without a saved record is
            //    one resume can never put back, so a record that will not save pauses nothing.
            let schedulesPaused = 0;
            try {
                const jobs = await this.findScheduledJobsForConnection(companyIntegrationID, user);
                const toPause = DecideSchedulesToPause(jobs);
                const stored = ReadPausedSchedules(ci.Configuration);
                const write = DecidePauseWrite(stored, toPause);
                if (write) {
                    ci.Configuration = WritePausedSchedules(ci.Configuration, write);
                    if (!await ci.Save()) {
                        throw new Error(`recording the schedules to pause failed: ${ci.LatestResult?.Message ?? 'unknown error'}`);
                    }
                }
                for (const rec of toPause) {
                    if (await this.setScheduledJobStatus(rec.ID, 'Paused', user, md)) schedulesPaused++;
                }
                // Mirror onto the connection row the way the post-restart scheduler does, so a
                // reader that only knows about ScheduleEnabled still sees a paused connection.
                // The record is already saved, so a failure here costs only the mirror.
                if (schedulesPaused > 0) {
                    ci.ScheduleEnabled = false;
                    if (!await ci.Save()) {
                        LogError(`IntegrationDeactivateConnection: clearing ScheduleEnabled failed — ${ci.LatestResult?.Message ?? 'unknown error'}`);
                    }
                }
                notes.push(DescribePauseOutcome(toPause, stored.length > 0 && toPause.length === 0));
            } catch (schedErr) {
                // A schedule we could not pause is worth saying out loud: the connection IS
                // paused, but a cron may still wake it and write refused runs.
                LogError(`IntegrationDeactivateConnection: pausing schedules failed — ${schedErr}`);
                notes.push('Could not pause the schedules — a scheduled run may still fire and be refused.');
            }

            // 3. Cancel whatever is running, and report how far the request actually reached.
            let inFlightRunID: string | undefined;
            let scope: CancelScope = 'none';
            try {
                const live = await IntegrationEngine.GetSyncProgressAsync(companyIntegrationID, user, md);
                if (live) {
                    inFlightRunID = live.RunID ?? undefined;
                    const durable = await IntegrationEngine.CancelSyncAsync(companyIntegrationID, user, md);
                    scope = DescribeCancelScope({
                        liveRunPresent: true,
                        durableRequestRecorded: durable,
                        runningInThisProcess: IntegrationEngine.IsSyncRunningInThisProcess(companyIntegrationID),
                    });
                    const sentence = DescribeCancelOutcome(scope);
                    if (sentence) notes.push(sentence);
                }
            } catch (cancelErr) {
                LogError(`IntegrationDeactivateConnection: cancel request failed — ${cancelErr}`);
                notes.push('A sync may still be running; no new sync will start.');
            }

            return {
                Success: true,
                Message: ['Deactivated.', ...notes.filter(Boolean)].join(' '),
                SchedulesPaused: schedulesPaused,
                InFlightSyncRunID: inFlightRunID,
                CancelRequested: scope === 'durable' || scope === 'this-process',
                CancelScope: scope,
            };
        } catch (e) {
            LogError(`IntegrationDeactivateConnection error: ${e}`);
            return { Success: false, Message: this.formatError(e), ...empty };
        }
        });
    }

    /**
     * Reactivates a previously deactivated CompanyIntegration by setting IsActive=true.
     *
     * Before #3738 this mutation inherited a full schema refresh from the
     * CompanyIntegration save hook, with no way to decline it.  The refresh is
     * now this resolver's own, explicit step — visible in the API, suppressible
     * with `runSchemaRefresh: false`, and (since it gained `awaitSchemaRefresh`)
     * no longer something the caller has to sit through.
     *
     * WHY REACTIVATION NO LONGER SCANS THE SOURCE BY DEFAULT.  Resuming a
     * connection and rescanning its schema are separate decisions that this
     * mutation used to fuse. A one-click resume would spend minutes of a
     * vendor's rate budget on an introspect nobody asked for, and the catalog is
     * usually exactly as current as it was when the connection was paused.
     * `IntegrationRefreshConnectorSchema` is the operation for "rescan now", and
     * a caller that genuinely wants both passes `runSchemaRefresh: true`.
     *
     * WHY THAT REFRESH, WHEN REQUESTED, DEFAULTS TO DETACHED AND ITS SIBLINGS DO
     * NOT.  Create and Update default to `awaitSchemaRefresh: true` because the
     * caller is in a wizard, waiting on a form, and the counts ARE the answer
     * they asked for. Reactivate is a one-click toggle on a connection row, and
     * — unlike its siblings — its entire durable effect is already committed by
     * the time any refresh begins: the `Save()` above returned. Blocking the
     * response for the minutes a live introspect takes cannot make that
     * reactivation any more true; it can only misreport it.
     *
     * And it did. The transport, not this resolver, is what breaks: a held
     * request dies at the load balancer's fixed ceiling, which the app cannot
     * configure and which differs by front end, and the client then shows a
     * resumed connection as a failure. Note the shape of that bug — the two failure paths BELOW are both
     * handled correctly, returning `Success: true` with the refresh problem
     * appended, precisely because reactivation already happened. The gateway is
     * the one caller of this mutation that never reaches them.
     *
     * So the default here optimises for the operation actually being requested
     * (resume this connection) rather than for the operation that happens to be
     * expensive (rescan the source). The refresh still runs — detached, on a
     * durable, tailable run stream — and `awaitSchemaRefresh: true` restores the
     * blocking behaviour for a caller that genuinely wants the counts inline.
     */
    @Mutation(() => MutationResultOutput)
    async IntegrationReactivateConnection(
        @Arg("companyIntegrationID") companyIntegrationID: string,
        @Arg("runSchemaRefresh", () => Boolean, { defaultValue: false, description: "When false (default), reactivation ONLY reactivates — no live scan of the source. Resuming a connection and rescanning its schema are separate decisions, and a resume should not spend minutes of a vendor's rate budget nobody asked for; run IntegrationRefreshConnectorSchema when the catalog actually needs refreshing. Pass true to re-run IntegrationConnectorCreationPipeline as part of the reactivation." }) runSchemaRefresh: boolean,
        @Arg("awaitSchemaRefresh", () => Boolean, { defaultValue: false, description: "When false (default), the schema refresh is launched detached and this mutation returns as soon as the connection is active, naming the run to tail. Reactivation is already committed at that point, so blocking on a minutes-long live introspect can only delay — or, at the load balancer's fixed request ceiling, misreport — an operation that has already succeeded. Pass true to block until the refresh finishes and get its counts in the message." }) awaitSchemaRefresh: boolean,
        @Ctx() ctx: AppContext
    ): Promise<MutationResultOutput> {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const md = GetReadWriteProvider(ctx.providers, { allowFallbackToReadOnly: true }) as unknown as IMetadataProvider;
            const stateOutcome = await withConnectionLifecycleLock(companyIntegrationID, async (): Promise<{
                earlyReturn?: MutationResultOutput;
                scheduleNote: string;
            }> => {
                const ci = await md.GetEntityObject<MJCompanyIntegrationEntity>('MJ: Company Integrations', user);
                const loaded = await ci.InnerLoad(CompositeKey.FromID(companyIntegrationID));
                if (!loaded) return { earlyReturn: { Success: false, Message: 'CompanyIntegration not found' }, scheduleNote: '' };
                ci.IsActive = true;
                if (!await ci.Save()) return { earlyReturn: { Success: false, Message: `Failed to reactivate: ${ci.LatestResult?.Message ?? 'Unknown error'}` }, scheduleNote: '' };

                // Put back EXACTLY what the pause took. Not "set every schedule Active": a connection
                // can be paused while one of its schedules was already off because the operator turned
                // it off, and inferring would silently restart work nobody asked for. The record
                // written at pause is the only thing that can tell those apart.
                let schedulesResumed = 0;
                let scheduleNote = '';
                try {
                    const stored = ReadPausedSchedules(ci.Configuration);
                    if (stored.length > 0) {
                        const jobs = await this.findScheduledJobsForConnection(companyIntegrationID, user);
                        const unresumedIDs = new Set<string>();
                        for (const id of DecideSchedulesToResume(stored, jobs)) {
                            if (await this.setScheduledJobStatus(id, 'Active', user, md)) schedulesResumed++;
                            else unresumedIDs.add(id);
                        }
                        // The record keeps only the jobs that would not save, so the next resume tries
                        // them again. A job that was deleted or moved while paused is dropped from it.
                        const unresumed = stored.filter(r => unresumedIDs.has(r.ID));
                        if (unresumed.length > 0) scheduleNote = ` ${DescribeUnresumedSchedules(unresumed)}`;
                        ci.Configuration = WritePausedSchedules(ci.Configuration, unresumed);
                        if (schedulesResumed > 0) ci.ScheduleEnabled = true;
                        if (!await ci.Save()) {
                            LogError(`IntegrationReactivateConnection: clearing the paused-schedule record failed — ${ci.LatestResult?.Message ?? 'unknown error'}`);
                            scheduleNote += ' The record of paused schedules could not be cleared, so the next pause will not record the schedules it stops.';
                        }
                    }
                } catch (resumeErr) {
                    LogError(`IntegrationReactivateConnection: restoring schedules failed — ${resumeErr}`);
                }
                return { scheduleNote };
            });

            if (stateOutcome.earlyReturn) {
                return stateOutcome.earlyReturn;
            }
            const { scheduleNote } = stateOutcome;

            if (runSchemaRefresh && !awaitSchemaRefresh) {
                const detached = this.startSchemaRefreshPipelineDetached(companyIntegrationID, user, md);
                return { Success: true, Message: BuildReactivateMessage(detached) + scheduleNote };
            }

            if (runSchemaRefresh) {
                try {
                    const refreshResult = await this.runSchemaRefreshPipeline(companyIntegrationID, user, md);
                    return { Success: true, Message: BuildReactivateMessage(refreshResult) + scheduleNote };
                } catch (refreshErr) {
                    // Refresh failure does NOT undo the reactivation — the
                    // connection is active, only discovery failed, and the
                    // operator can re-run IntegrationRefreshConnectorSchema.
                    LogError(`IntegrationReactivateConnection: pipeline error — ${refreshErr}`);
                    return { Success: true, Message: `Reactivated (schema refresh failed: ${this.formatError(refreshErr)})${scheduleNote}` };
                }
            }

            return { Success: true, Message: BuildReactivateMessage(undefined) + scheduleNote };
        } catch (e) {
            LogError(`IntegrationReactivateConnection error: ${e}`);
            return { Success: false, Message: this.formatError(e) };
        }
    }

    // ── ENTITY MAPS ─────────────────────────────────────────────────────

    /**
     * Batch creates entity maps by entity name (resolved by lookup).
     * Call AFTER the schema pipeline has created the target entities.
     */
    @Mutation(() => CreateEntityMapsOutput)
    async IntegrationCreateEntityMaps(
        @Arg("companyIntegrationID") companyIntegrationID: string,
        @Arg("entityMaps", () => [EntityMapInput]) entityMaps: EntityMapInput[],
        @Ctx() ctx: AppContext
    ): Promise<CreateEntityMapsOutput> {
        return WithCatalogScope(companyIntegrationID, async () => {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const md = GetReadWriteProvider(ctx.providers, { allowFallbackToReadOnly: true }) as unknown as IMetadataProvider;

            // Batch resolve entity names → IDs using cached Metadata
            const namesToResolve = entityMaps.filter(m => m.EntityName && !m.EntityID).map(m => m.EntityName as string);
            const nameToID = new Map<string, string>();

            if (namesToResolve.length > 0) {
                const uniqueNames = [...new Set(namesToResolve)];
                for (const name of uniqueNames) {
                    const entity = md.EntityByName(name);
                    if (entity) {
                        nameToID.set(name, entity.ID);
                    }
                }
                const unresolved = uniqueNames.filter(n => !nameToID.has(n));
                if (unresolved.length > 0) {
                    return {
                        Success: false,
                        Message: `Entities not found: ${unresolved.join(', ')}. Run the schema pipeline first.`
                    };
                }
            }

            const created: EntityMapCreatedOutput[] = [];
            for (const mapDef of entityMaps) {
                const entityID = mapDef.EntityID || nameToID.get(mapDef.EntityName || '');
                if (!entityID) {
                    return { Success: false, Message: `No EntityID or EntityName for "${mapDef.ExternalObjectName}"`, Created: created };
                }

                const syncDir = mapDef.SyncDirection || 'Pull';
                if (!isValidSyncDirection(syncDir)) {
                    return { Success: false, Message: `Invalid SyncDirection "${syncDir}" for "${mapDef.ExternalObjectName}". Must be one of: ${VALID_SYNC_DIRECTIONS.join(', ')}`, Created: created };
                }

                // Create-or-reuse by (connection, external object) — same idempotency rule as ApplyAll's
                // createSingleEntityMap. A blind NewRecord() here duplicates maps on every re-apply.
                const escapedObjectName = mapDef.ExternalObjectName.replace(/'/g, "''");
                const existingMapResult = await new RunView().RunView<MJCompanyIntegrationEntityMapEntity>({
                    EntityName: 'MJ: Company Integration Entity Maps',
                    ExtraFilter: `CompanyIntegrationID='${sqlUuid(companyIntegrationID, 'companyIntegrationID')}' AND ExternalObjectName='${escapedObjectName}'`,
                    OrderBy: '__mj_CreatedAt ASC',
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'entity_object',
                    BypassCache: true, // idempotency must read COMMITTED state, not a possibly-stale filtered cache
                }, user);

                let em: MJCompanyIntegrationEntityMapEntity;
                if (existingMapResult.Success && existingMapResult.Results.length > 0) {
                    em = existingMapResult.Results[0];
                } else {
                    em = await md.GetEntityObject<MJCompanyIntegrationEntityMapEntity>('MJ: Company Integration Entity Maps', user);
                    em.NewRecord();
                    em.CompanyIntegrationID = companyIntegrationID;
                    em.ExternalObjectName = mapDef.ExternalObjectName;
                }
                em.EntityID = entityID;
                em.SyncDirection = syncDir;
                em.Priority = mapDef.Priority || 0;
                em.Status = 'Active';
                if (mapDef.Configuration != null) em.Configuration = mapDef.Configuration;

                if (!await em.Save()) {
                    return { Success: false, Message: `Failed to create map for ${mapDef.ExternalObjectName}`, Created: created };
                }
                const entityMapID = em.ID;

                // Create field maps if provided (skip ones already mapped for this entity map)
                if (mapDef.FieldMaps) {
                    const existingFieldMaps = await new RunView().RunView<{ SourceFieldName: string }>({
                        EntityName: 'MJ: Company Integration Field Maps',
                        ExtraFilter: `EntityMapID='${sqlUuid(entityMapID, 'entityMapID')}'`,
                        Fields: ['SourceFieldName'],
                        ResultType: 'simple',
                        BypassCache: true, // read committed field-map state for the idempotency skip
                    }, user);
                    const alreadyMapped = new Set(
                        (existingFieldMaps.Results ?? []).map(r => (r.SourceFieldName ?? '').toLowerCase())
                    );
                    for (const fmDef of mapDef.FieldMaps) {
                        if (alreadyMapped.has((fmDef.SourceFieldName ?? '').toLowerCase())) continue;
                        const fm = await md.GetEntityObject<MJCompanyIntegrationFieldMapEntity>('MJ: Company Integration Field Maps', user);
                        fm.NewRecord();
                        fm.EntityMapID = entityMapID;
                        fm.SourceFieldName = fmDef.SourceFieldName;
                        fm.DestinationFieldName = fmDef.DestinationFieldName;
                        fm.IsKeyField = fmDef.IsKeyField || false;
                        fm.IsRequired = fmDef.IsRequired || false;
                        fm.Status = 'Active';
                        await fm.Save();
                    }
                }

                created.push({
                    EntityMapID: entityMapID,
                    ExternalObjectName: mapDef.ExternalObjectName,
                    FieldMapCount: mapDef.FieldMaps?.length || 0
                });
            }

            return { Success: true, Message: `Created ${created.length} entity maps`, Created: created };
        } catch (e) {
            LogError(`IntegrationCreateEntityMaps error: ${e}`);
            return { Success: false, Message: this.formatError(e) };
        }
        });
    }

    // ── SCHEMA EXECUTION ────────────────────────────────────────────────

    /**
     * Generates schema artifacts from connector introspection and runs the full
     * RSU pipeline: write migration file → execute SQL → run CodeGen →
     * compile TypeScript → restart MJAPI → git commit (if enabled).
     *
     * Replaces the old two-step IntegrationSchemaPreview + IntegrationWriteSchemaFiles
     * pattern. Use IntegrationSchemaPreview to preview generated SQL without applying.
     */
    @Mutation(() => ApplySchemaOutput)
    @RequireSystemUser()
    async IntegrationApplySchema(
        @Arg("companyIntegrationID") companyIntegrationID: string,
        @Arg("objects", () => [SchemaPreviewObjectInput]) objects: SchemaPreviewObjectInput[],
        @Arg("platform", { defaultValue: "sqlserver" }) platform: string,
        @Arg("skipGitCommit", { defaultValue: false }) skipGitCommit: boolean,
        @Arg("skipRestart", { defaultValue: false }) skipRestart: boolean,
        @Ctx() ctx: AppContext
    ): Promise<ApplySchemaOutput> {
        return WithCatalogScope(companyIntegrationID, async () => {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const provider = GetReadWriteProvider(ctx.providers, { allowFallbackToReadOnly: true }) as unknown as IMetadataProvider;
            const { connector, companyIntegration } = await this.resolveConnector(companyIntegrationID, user, provider);

            // Reconstruct source schema from the IO/IOF rows already persisted by
            // the Phase 0 v5.39.x Save hook.  Fall back to live IntrospectSchema only
            // for direct-API callers bypassing the wizard (empty IO cache).
            const requestedNames = new Set(objects.map(o => o.SourceObjectName));
            // Declared rows this apply will leave out (deactivated objects/fields) — surfaced on the
            // mutation's Warnings so a column that never appears has a stated reason.
            const inactiveWarnings: string[] = [];
            let sourceSchema: SourceSchemaInfo = this.buildSourceSchemaFromPersistedRows(
                companyIntegration.IntegrationID,
                Array.from(requestedNames),
                inactiveWarnings,
                await LoadScopedFieldsForBuild(companyIntegration.IntegrationID, user),
            );
            if (sourceSchema.Objects.length === 0) {
                LogError(`[IntegrationApplySchema] Persisted IO cache empty for ${companyIntegration.Integration}; falling back to live introspect.`);
                const introspect = connector.IntrospectSchema.bind(connector) as
                    (ci: unknown, u: unknown) => Promise<SourceSchemaInfo>;
                sourceSchema = await introspect(companyIntegration, user);
                // The persisted rows are not what gets materialized on this path, so anything they
                // said about deactivated rows describes a schema this apply is not using.
                inactiveWarnings.length = 0;
            } else {
                console.log(
                    `[IntegrationApplySchema] Reusing ${sourceSchema.Objects.length} persisted IOs for ${companyIntegration.Integration} ` +
                    `— skipped duplicate IntrospectSchema (Save-hook already discovered).`
                );
            }

            await this.resolveObjectInputs(objects, sourceSchema, user);

            // Filtered on the names AFTER resolveObjectInputs has corrected their casing, as
            // buildSchemaForConnector does. The raw input set is case-sensitive, so a caller passing
            // `Clicks` for a stored `clicks` selected nothing, and NO_TARGET_TABLES then told them to
            // re-run discovery, which cannot fix a casing mismatch.
            const resolvedNames = new Set(objects.map(o => o.SourceObjectName));
            const filteredSchema: SourceSchemaInfo = {
                Objects: sourceSchema.Objects.filter(o => resolvedNames.has(o.ExternalName))
            };

            const validatedPlatform = this.validatePlatform(platform);
            const drops = NewTargetConfigDrops();
            const targetConfigs = this.buildTargetConfigs(objects, filteredSchema, validatedPlatform, connector, drops);
            AssertTargetConfigs(objects, targetConfigs, companyIntegration.Integration, drops);

            const input: SchemaBuilderInput = {
                SourceSchema: filteredSchema,
                TargetConfigs: targetConfigs,
                Platform: validatedPlatform,
                MJVersion: process.env.MJ_VERSION ?? '5.11.0',
                SourceType: companyIntegration.Integration,
                AdditionalSchemaInfoPath: RuntimeSchemaManager.Instance.AdditionalSchemaInfoPath,
                MigrationsDir: process.env.RSU_MIGRATIONS_PATH ?? 'migrations/rsu',
                MetadataDir: process.env.RSU_METADATA_DIR ?? 'metadata',
                ExistingTables: this.buildExistingTables(targetConfigs, provider),
                EntitySettingsForTargets: {}
            };

            const builder = new SchemaBuilder();
            const { SchemaOutput, PipelineResult } = await builder.RunSchemaPipeline(input, {
                SkipGitCommit: skipGitCommit,
                SkipRestart: skipRestart,
            });
            if (inactiveWarnings.length > 0) SchemaOutput.Warnings.unshift(...inactiveWarnings);

            return {
                Success: PipelineResult.Success,
                Message: PipelineResult.Success
                    ? `Schema applied — ${PipelineResult.EntitiesProcessed ?? 0} entities processed`
                    : `Pipeline failed at '${PipelineResult.ErrorStep}': ${PipelineResult.ErrorMessage}`,
                Steps: PipelineResult.Steps.map((s: RSUPipelineStep) => ({
                    Name: s.Name,
                    Status: s.Status,
                    DurationMs: s.DurationMs,
                    Message: s.Message,
                })),
                MigrationFilePath: PipelineResult.MigrationFilePath,
                EntitiesProcessed: PipelineResult.EntitiesProcessed,
                GitCommitSuccess: PipelineResult.GitCommitSuccess,
                APIRestarted: PipelineResult.APIRestarted,
                Warnings: SchemaOutput.Warnings.length > 0 ? SchemaOutput.Warnings : undefined,
            };
        } catch (e) {
            LogError(`IntegrationApplySchema error: ${e}`);
            return { Success: false, Message: this.formatError(e) };
        }
        });
    }

    /**
     * Batch apply schema for multiple connectors in one RSU pipeline run.
     * Each item specifies a companyIntegrationID + source objects to create tables for.
     * All migrations run sequentially, then ONE CodeGen, ONE compile, ONE git PR, ONE restart.
     */
    @Mutation(() => ApplySchemaBatchOutput)
    @RequireSystemUser()
    async IntegrationApplySchemaBatch(
        @Arg("items", () => [ApplySchemaBatchItemInput]) items: ApplySchemaBatchItemInput[],
        @Arg("platform", { defaultValue: "sqlserver" }) platform: string,
        @Arg("skipGitCommit", { defaultValue: false }) skipGitCommit: boolean,
        @Arg("skipRestart", { defaultValue: false }) skipRestart: boolean,
        @Ctx() ctx: AppContext
    ): Promise<ApplySchemaBatchOutput> {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const provider = GetReadWriteProvider(ctx.providers, { allowFallbackToReadOnly: true }) as unknown as IMetadataProvider;
            const validatedPlatform = this.validatePlatform(platform);
            const pipelineInputs: RSUPipelineInput[] = [];
            const itemResults: ApplySchemaBatchItemOutput[] = [];

            // Phase 1: Build schema artifacts for each connector's objects
            for (const item of items) {
                try {
                    const { schemaOutput, rsuInput } = await WithCatalogScope(item.CompanyIntegrationID, () => this.buildSchemaForConnector(
                        item.CompanyIntegrationID, item.Objects, validatedPlatform, user, skipGitCommit, skipRestart, provider
                    ));
                    pipelineInputs.push(rsuInput);
                    itemResults.push({
                        CompanyIntegrationID: item.CompanyIntegrationID,
                        Success: true,
                        Message: `Schema generated for ${item.Objects.length} object(s)`,
                        Warnings: schemaOutput.Warnings.length > 0 ? schemaOutput.Warnings : undefined,
                    });
                } catch (e) {
                    itemResults.push({
                        CompanyIntegrationID: item.CompanyIntegrationID,
                        Success: false,
                        Message: this.formatError(e),
                    });
                }
            }

            // Phase 2: Run all successful migrations through one pipeline batch
            if (pipelineInputs.length === 0) {
                return { Success: false, Message: 'No valid schema inputs to process', Items: itemResults };
            }

            // Retrying variant, matching `IntegrationApplySchema` (which retries via
            // SchemaBuilder.RunSchemaPipeline). This is the same install path over the same
            // SchemaBuilder-generated DDL, and its expensive middle steps — ExecuteMigration,
            // RunCodeGen, CompileTypeScript, RestartMJAPI — fail transiently. The wrapper replays
            // only those four, and only while NOTHING in the batch has been applied, so a partially
            // succeeded batch is still reported as-is rather than double-applied.
            const rsm = RuntimeSchemaManager.Instance;
            const batchResult = await rsm.RunPipelineBatchWithRetry(pipelineInputs);

            return {
                Success: batchResult.SuccessCount > 0,
                Message: `Batch complete: ${batchResult.SuccessCount} succeeded, ${batchResult.FailureCount} failed`,
                Items: itemResults,
                Steps: batchResult.Results[0]?.Steps.map((s: RSUPipelineStep) => ({
                    Name: s.Name, Status: s.Status, DurationMs: s.DurationMs, Message: s.Message, StepIndex: s.StepIndex, StepTotal: s.StepTotal,
                })),
                GitCommitSuccess: batchResult.Results[0]?.GitCommitSuccess,
                APIRestarted: batchResult.Results[0]?.APIRestarted,
            };
        } catch (e) {
            LogError(`IntegrationApplySchemaBatch error: ${e}`);
            return { Success: false, Message: this.formatError(e), Items: [] };
        }
    }

    // ── APPLY ALL (Full Automatic Flow) ──────────────────────────────────

    /**
     * Full automatic "Apply All" flow for MJ integrations.
     * 1. Auto-generates schema/table names from the integration name + source object names
     * 2. Builds DDL + additionalSchemaInfo
     * 3. Runs RSU pipeline (migration → CodeGen → compile → git → restart)
     * 4. Creates CompanyIntegrationEntityMap records for each object
     * 5. Creates CompanyIntegrationFieldMap records for each field (1:1 mapping)
     * 6. Starts sync for the integration
     */
    @Mutation(() => ApplyAllOutput)
    @RequireSystemUser()
    async IntegrationApplyAll(
        @Arg("input") input: ApplyAllInput,
        @Arg("platform", { defaultValue: "sqlserver" }) platform: string,
        @Arg("skipGitCommit", { defaultValue: false }) skipGitCommit: boolean,
        @Arg("skipRestart", { defaultValue: false }) skipRestart: boolean,
        @Ctx() ctx: AppContext
    ): Promise<ApplyAllOutput> {
        return WithCatalogScope(input.CompanyIntegrationID, async () => {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const provider = GetReadWriteProvider(ctx.providers, { allowFallbackToReadOnly: true }) as unknown as IMetadataProvider;
            const validatedPlatform = this.validatePlatform(platform);

            // Step 1: Resolve connector and derive schema name
            const { connector, companyIntegration } = await this.resolveConnector(input.CompanyIntegrationID, user, provider);
            const schemaName = this.deriveSchemaName(companyIntegration);

            // Step 1b: Ensure IntegrationEngine cache holds the CURRENT IO/IOF rows, because the
            // reconstruction below is entirely made of them.
            //
            // This used to be `Config(false)` — "configure if not already configured" — so an apply
            // in a process that had configured the engine at boot rebuilt its source schema from a
            // snapshot of arbitrary age, and an apply that followed an `mj sync push` (whose stored
            // procedures fire no BaseEntity change events, so no cache is invalidated) rebuilt it
            // from rows that no longer existed. The BATCH mutation has always invalidated and forced;
            // the single one is not entitled to a cheaper answer to the same question.
            await this.refreshIntegrationCatalogCaches(user, provider);

            // Step 2: Reconstruct SourceSchemaInfo from the persisted IO/IOF rows
            // (already freshened by the Phase 0 v5.39.x MJCompanyIntegrationEntityServer
            // Save hook on IsActive false→true).  Avoids the duplicate vendor-API
            // introspect that used to fire here.
            let sourceSchema: SourceSchemaInfo = this.buildSourceSchemaFromPersistedRows(
                companyIntegration.IntegrationID,
                undefined,
                undefined,
                await LoadScopedFieldsForBuild(companyIntegration.IntegrationID, user),
            );
            if (sourceSchema.Objects.length === 0) {
                // Fallback: the engine cache is empty (Save hook didn't run, or this
                // is a direct-API caller bypassing the wizard).  Do a one-time live
                // introspect + persist + action-generation so the apply still proceeds.
                LogError(`[IntegrationApplyAll] Persisted IO cache empty for ${companyIntegration.Integration}; falling back to live introspect.`);
                // FILTERED, by the same decision the batch mutation uses. This fallback described the
                // vendor's ENTIRE surface and then threw all but the selected objects away — about 70
                // seconds of describes on a large Salesforce account, for a selection of two or three.
                // The gate is deliberately the batch's own `shouldUseFilteredIntrospection` rather than
                // a new rule: a connector with dozens of objects is fine describing them all, and
                // narrowing the describe for one that ISN'T on the filtered flow would change which
                // objects a legacy apply persists.
                const filteredNames = this.shouldUseFilteredIntrospection(connector, input.SourceObjects)
                    ? (await this.resolveSelectionPlan(input.SourceObjects, user)).map(p => p.Name)
                    : [];
                sourceSchema = await (connector.IntrospectSchema.bind(connector) as
                    (ci: unknown, u: unknown, opts?: { ObjectNames?: string[] }) => Promise<SourceSchemaInfo>)(
                        companyIntegration, user,
                        filteredNames.length > 0 ? { ObjectNames: filteredNames } : undefined,
                    );
                try {
                    const persistResult = await IntegrationSchemaSync.PersistDiscoveredSchema({
                        IntegrationID: companyIntegration.IntegrationID,
                        SourceSchema: sourceSchema,
                        ContextUser: user,
                    });
                    if (persistResult.ObjectsCreated > 0 || persistResult.FieldsCreated > 0) {
                        console.log(
                            `[IntegrationApplyAll] Fallback persist: ` +
                            `${persistResult.ObjectsCreated} new objects, ${persistResult.FieldsCreated} new fields, ` +
                            `${persistResult.ObjectsUpdated} updated objects, ${persistResult.FieldsUpdated} updated fields`
                        );
                    }
                    if (persistResult.ObjectsCreated > 0) {
                        try {
                            const engineObjects = IntegrationEngine.Instance
                                .GetIntegrationObjectsByIntegrationID(companyIntegration.IntegrationID);
                            const customObjects = sourceSchema.Objects
                                .filter(o => !engineObjects
                                    .some(ex => ex.Name.toLowerCase() === o.ExternalName.toLowerCase() && !ex.IsCustom))
                                .map(o => ({
                                    Name: o.ExternalName,
                                    DisplayName: o.ExternalLabel || o.ExternalName,
                                    Description: o.Description,
                                    SupportsWrite: false,
                                    Fields: o.Fields.map(f => ({
                                        Name: f.Name,
                                        DisplayName: f.Label || f.Name,
                                        Description: f.Description || '',
                                        Type: f.SourceType || 'string',
                                        IsRequired: f.IsRequired,
                                        IsReadOnly: false,
                                        IsPrimaryKey: f.IsPrimaryKey,
                                    })),
                                }));
                            await IntegrationSchemaSync.GenerateActionsForCustomObjects({
                                IntegrationName: companyIntegration.Integration,
                                CustomObjects: customObjects,
                                SupportsSearch: connector.SupportsSearch,
                                SupportsListing: connector.SupportsListing,
                                ContextUser: user,
                            });
                        } catch (actionErr) {
                            const msg = actionErr instanceof Error ? actionErr.message : String(actionErr);
                            console.warn(`[IntegrationApplyAll] Action generation warning (non-fatal): ${msg}`);
                        }
                    }
                } catch (persistErr) {
                    const msg = persistErr instanceof Error ? persistErr.message : String(persistErr);
                    console.warn(`[IntegrationApplyAll] Schema persistence warning (non-fatal): ${msg}`);
                }
            } else {
                console.log(
                    `[IntegrationApplyAll] Reusing ${sourceSchema.Objects.length} persisted IOs for ${companyIntegration.Integration} ` +
                    `— skipped duplicate IntrospectSchema (Save-hook already discovered).`
                );
            }

            const resolved = await this.resolveSourceObjectsToNames(input.SourceObjects, sourceSchema, user);
            const resolvedNames = resolved.names;
            // An apply that resolved nothing builds nothing: refuse it here, before the migration,
            // CodeGen and the restart, which otherwise all run for a Success with 0 tables.
            if (input.SourceObjects.length > 0 && resolvedNames.length === 0) {
                return {
                    Success: false,
                    Message: `Apply refused: none of the ${input.SourceObjects.length} selected object(s) resolved to this ` +
                        `connection's catalog (${resolved.droppedCount} dropped) — nothing was built. Re-open the table ` +
                        `picker and select the tables again.`,
                };
            }

            // Build SchemaPreviewObjectInput with Fields from the matching
            // SourceObjectInput (resolved.sourceObjects is order-aligned with names).
            // Previously this stripped to IDs only, which silently dropped any
            // selection without an IntegrationObject row yet (newly discovered).
            const objects = resolvedNames.map((name, i) => {
                const obj = new SchemaPreviewObjectInput();
                obj.SourceObjectName = name;
                obj.SchemaName = schemaName;
                obj.TableName = name.replace(/[^A-Za-z0-9_]/g, '_');
                obj.EntityName = name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ');
                obj.Fields = resolved.sourceObjects[i].Fields ?? undefined;
                return obj;
            });

            // Step 3: Build schema and RSU pipeline input
            const { schemaOutput, rsuInput } = await this.buildSchemaForConnector(
                input.CompanyIntegrationID, objects, validatedPlatform, user, skipGitCommit, skipRestart, provider
            );

            // Step 4: Inject integration post-restart payload into RSU input.
            // Build per-object field map for the pending payload (null = all fields).
            // resolved.sourceObjects is order-aligned with resolvedNames after the
            // resolveSourceObjectsToNames refactor — pair them directly instead
            // of looking up by ID (which broke for name-only selections).
            const sourceObjectFields: Record<string, string[] | null> = {};
            for (let i = 0; i < resolvedNames.length; i++) {
                sourceObjectFields[resolvedNames[i]] = resolved.sourceObjects[i].Fields ?? null;
            }

            // the sync after a connector's FIRST apply defaults to FULL ("always full
            // generally as the default"); later applies default incremental. "First" = no entity
            // map existed for this connection before this apply. Explicit input always wins.
            const priorMapsResult = await new RunView().RunView<{ ID: string }>({
                EntityName: 'MJ: Company Integration Entity Maps',
                ExtraFilter: `CompanyIntegrationID='${sqlUuid(input.CompanyIntegrationID, 'CompanyIntegrationID')}'`,
                Fields: ['ID'],
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
                BypassCache: true,
            }, user);
            const hadPriorMaps = priorMapsResult.Success && priorMapsResult.Results.length > 0;
            const effectiveFullSync = input.FullSync ?? !hadPriorMaps;

            const pendingPayload: RSUPendingWork = {
                CompanyIntegrationID: input.CompanyIntegrationID,
                SourceObjectNames: resolvedNames,
                SourceObjectFields: sourceObjectFields,
                SchemaName: schemaName,
                CronExpression: input.CronExpression,
                ScheduleTimezone: input.ScheduleTimezone,
                StartSync: input.StartSync,
                FullSync: effectiveFullSync,
                SyncScope: input.SyncScope === 'all' ? 'all' : 'created',
                UnselectedAction: (input.UnselectedAction ?? 'disable') as 'disable' | 'ignore',
                CreatedAt: new Date().toISOString(),
            };
            rsuInput.PendingWork = [pendingPayload];
            rsuInput.ContextUser = user;

            // Step 5: Run pipeline (restart kills process at the end).
            // Retrying variant — an install should not die because the migration hit a dropped
            // connection or a transient lock; it only replays while nothing has been applied.
            const rsm = RuntimeSchemaManager.Instance;
            const batchResult = await rsm.RunPipelineBatchWithRetry([rsuInput]);

            const migrationSucceeded = batchResult.SuccessCount > 0;
            const pipelineSteps = batchResult.Results[0]?.Steps.map((s: RSUPipelineStep) => ({
                Name: s.Name, Status: s.Status, DurationMs: s.DurationMs, Message: s.Message, StepIndex: s.StepIndex, StepTotal: s.StepTotal,
            }));

            // Pending work is registered only for migrations that succeeded, so a
            // failed pipeline has nothing to clean up.
            if (!migrationSucceeded) {
                return {
                    Success: false,
                    Message: `Pipeline failed: ${batchResult.Results[0]?.ErrorMessage ?? 'unknown error'}`,
                    Steps: pipelineSteps,
                    Warnings: schemaOutput.Warnings.length > 0 ? schemaOutput.Warnings : undefined,
                };
            }

            // If we get here, pipeline succeeded but restart may or may not have happened yet.
            // If restart happened, this code never executes (process died).
            // If skipRestart=true, we can do entity maps now.
            if (skipRestart) {
                await provider.Refresh();
                const entityMapsCreated = await this.createEntityAndFieldMaps(
                    input.CompanyIntegrationID, objects, connector, companyIntegration, schemaName, user, provider,
                    input.DefaultSyncDirection ?? 'Pull'
                );
                // Remove-as-disable: objects absent from THIS selection get their entity
                // map + field maps disabled (data kept; re-selection re-enables). 'ignore' opts out
                // for additive/subset applies (e.g. test-harness per-scope runs).
                if ((input.UnselectedAction ?? 'disable') !== 'ignore') {
                    const disabledObjects = await DisableUnselectedEntityMaps(
                        input.CompanyIntegrationID, resolvedNames, user, provider
                    );
                    if (disabledObjects.length > 0) {
                        console.log(`[IntegrationApplyAll] Disabled ${disabledObjects.length} unselected entity map(s): ${disabledObjects.join(', ')}`);
                    }
                }
                const createdMapIDs = entityMapsCreated.map(em => em.EntityMapID).filter(Boolean);
                const scopedMapIDs = input.SyncScope === 'all' ? undefined : createdMapIDs;
                // Skip sync when SyncScope='created' but 0 new maps were
                // created — otherwise empty EntityMapIDs falls through engine's
                // `length > 0` gate and runs a full integration sync against
                // every existing entity map (the 459-record-on-0-map-apply bug).
                const shouldStartSync = input.StartSync !== false &&
                    (input.SyncScope === 'all' || createdMapIDs.length > 0);
                const syncRunID = shouldStartSync
                    ? await this.startSyncAfterApply(input.CompanyIntegrationID, user, scopedMapIDs, effectiveFullSync)
                    : null;

                // Create schedule if requested
                let scheduledJobID: string | undefined;
                if (input.CronExpression) {
                    try {
                        scheduledJobID = await this.createScheduleForConnector(
                            input.CompanyIntegrationID,
                            companyIntegration.Integration,
                            input.CronExpression,
                            input.ScheduleTimezone,
                            user,
                            provider
                        ) ?? undefined;
                    } catch (schedErr) {
                        console.warn(`[Integration] Schedule creation failed: ${schedErr}`);
                    }
                }

                // The work just happened inline (no restart), so close out its durable rows.
                for (const pendingWorkID of batchResult.Results[0]?.PendingWorkIDs ?? []) {
                    await rsm.CompletePendingWork(pendingWorkID, user);
                }

                return {
                    Success: true,
                    Message: `Applied ${objects.length} object(s) — ${entityMapsCreated.length} entity maps created${syncRunID ? ', sync started' : ''}${scheduledJobID ? ', schedule created' : ''}`,
                    Steps: pipelineSteps,
                    EntityMapsCreated: entityMapsCreated,
                    SyncRunID: syncRunID ?? undefined,
                    ScheduledJobID: scheduledJobID,
                    GitCommitSuccess: batchResult.Results[0]?.GitCommitSuccess,
                    // READ, not assumed — the same field the batch mutation returns. The pipeline sets
                    // it only when the restart step actually succeeded, and `skipRestart` is a request,
                    // not a record of what happened.
                    APIRestarted: batchResult.Results[0]?.APIRestarted ?? false,
                    Warnings: schemaOutput.Warnings.length > 0 ? schemaOutput.Warnings : undefined,
                };
            }

            // If restart is enabled, this return may or may not execute
            // (depends on whether PM2 kills process before GraphQL response is sent)
            return {
                Success: true,
                Message: `Applied ${objects.length} object(s) — entity maps will be created after restart`,
                Steps: pipelineSteps,
                GitCommitSuccess: batchResult.Results[0]?.GitCommitSuccess,
                // Reaching this line means pm2 has NOT killed us yet — which is also exactly what a
                // FAILED restart looks like. Hardcoding `true` here reported a restart that never
                // happened, and the comment above conceded the guess; RunPipelineBatch sets
                // APIRestarted only when restartMJAPI() returned ok, so read it.
                APIRestarted: batchResult.Results[0]?.APIRestarted ?? false,
                Warnings: schemaOutput.Warnings.length > 0 ? schemaOutput.Warnings : undefined,
            };
        } catch (e) {
            LogError(`IntegrationApplyAll error: ${e}`);
            return { Success: false, Message: this.formatError(e) };
        }
        });
    }

    /** Derives a SQL-safe schema name for a connection based on its integration name, InstanceCode, and StorageMode. */
    private deriveSchemaName(
        integrationOrConnection: string | Pick<MJCompanyIntegrationEntity, 'Integration' | 'InstanceCode' | 'StorageMode'>
    ): string {
        if (typeof integrationOrConnection === 'string') {
            return DeriveConnectionSchemaName(integrationOrConnection);
        }
        return DeriveConnectionSchemaName(
            integrationOrConnection.Integration,
            integrationOrConnection.InstanceCode,
            integrationOrConnection.StorageMode
        );
    }

    /** Builds a lowercase `schema|table` lookup of existing MJ entities. */
    private buildExistingEntitiesByKey(provider: IMetadataProvider): Map<string, EntityInfo> {
        return new Map(
            provider.Entities.map(e => [`${e.SchemaName.toLowerCase()}|${e.BaseTable.toLowerCase()}`, e] as const)
        );
    }

    /**
     * Checks whether any other active CompanyIntegration already maps an existing legacy single-PK
     * entity that this Shared-mode connection is about to target. Throws on conflict.
     */
    private async assertNoLegacySharedTableConflict(
        companyIntegration: MJCompanyIntegrationEntity,
        targetConfigs: TargetTableConfig[],
        existingByKey: ReadonlyMap<string, EntityInfo>,
        user: UserInfo
    ): Promise<void> {
        if ((companyIntegration.StorageMode ?? 'Shared').trim() !== 'Shared') return;

        const derivedSchemaName = this.deriveSchemaName(companyIntegration);
        const nullCodeConflict = CheckNullInstanceCodeCompositePKConflict(
            companyIntegration.ID,
            companyIntegration.StorageMode,
            companyIntegration.InstanceCode,
            targetConfigs,
            existingByKey,
            derivedSchemaName
        );
        if (nullCodeConflict) {
            throw new Error(nullCodeConflict);
        }

        const candidateEntityIDs: string[] = [];
        for (const cfg of targetConfigs) {
            const entity = existingByKey.get(`${cfg.SchemaName.toLowerCase()}|${cfg.TableName.toLowerCase()}`);
            if (!entity) continue;
            const hasInstancePK = entity.PrimaryKeys.some(
                pk => pk.Name.toLowerCase() === '__mj_integration_instancecode'
            );
            if (!hasInstancePK) {
                candidateEntityIDs.push(entity.ID);
            }
        }
        if (candidateEntityIDs.length === 0) return;

        const idList = Array.from(new Set(candidateEntityIDs)).map(id => `'${sqlUuid(id, 'entityID')}'`).join(',');
        const rv = new RunView();
        const otherMaps = await rv.RunView<{ CompanyIntegrationID: string; EntityID: string; SyncEnabled?: boolean | null }>({
            EntityName: 'MJ: Company Integration Entity Maps',
            ExtraFilter: `CompanyIntegrationID <> '${sqlUuid(companyIntegration.ID, 'companyIntegrationID')}' AND EntityID IN (${idList}) AND Status='Active'`,
            Fields: ['CompanyIntegrationID', 'EntityID', 'SyncEnabled'],
            ResultType: 'simple',
            BypassCache: true,
            IgnoreMaxRows: true,
        }, user);
        if (!otherMaps.Success) {
            throw new Error(
                `LEGACY_SHARED_TABLE_CONFLICT: Failed to verify sibling entity maps for connection '${companyIntegration.ID}': ` +
                `${otherMaps.ErrorMessage || 'unknown error'}.`
            );
        }
        const siblingMaps = otherMaps.Results;
        if (siblingMaps.length === 0) return;

        // Fetch sibling IsActive and InstanceCode so NULL IsActive rows are treated as active
        // (matching IntegrationEngine) across SQL Server and PostgreSQL.
        const siblingCIIds = Array.from(new Set(siblingMaps.map(r => String(r.CompanyIntegrationID)).filter(Boolean)));
        const siblingIdList = siblingCIIds.map(id => `'${sqlUuid(id, 'companyIntegrationID')}'`).join(',');
        const siblingsRes = await rv.RunView<{ ID: string; InstanceCode: string | null; IsActive?: boolean | null }>({
            EntityName: 'MJ: Company Integrations',
            ExtraFilter: `ID IN (${siblingIdList})`,
            Fields: ['ID', 'InstanceCode', 'IsActive'],
            ResultType: 'simple',
            BypassCache: true,
            IgnoreMaxRows: true,
        }, user);

        const classified = ClassifyLegacySiblingMaps(
            siblingMaps,
            siblingsRes.Success ? siblingsRes.Results : [],
            siblingsRes.Success
        );

        const conflictMsg = CheckLegacySharedTableOverwriteConflict(
            companyIntegration.ID,
            companyIntegration.StorageMode,
            targetConfigs,
            existingByKey,
            classified.OtherActiveEntityIDs,
            derivedSchemaName,
            companyIntegration.InstanceCode,
            classified.OtherActiveCodedEntityIDs,
            classified.OtherMappedEntityIDs
        );
        if (conflictMsg) {
            throw new Error(conflictMsg);
        }
    }

    /** Builds SchemaPreviewObjectInput[] from source object name strings, using auto-derived schema/table names. */
    private buildObjectInputsFromNames(sourceObjectNames: string[], schemaName: string): SchemaPreviewObjectInput[] {
        return sourceObjectNames.map(name => {
            const obj = new SchemaPreviewObjectInput();
            obj.SourceObjectName = name;
            obj.SchemaName = schemaName;
            obj.TableName = name.replace(/[^A-Za-z0-9_]/g, '_');
            obj.EntityName = name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ');
            return obj;
        });
    }

    /**
     * After pipeline success, creates CompanyIntegrationEntityMap + CompanyIntegrationFieldMap
     * records for each source object by matching schema + table name to newly created entities.
     */
    private async createEntityAndFieldMaps(
        companyIntegrationID: string,
        objects: SchemaPreviewObjectInput[],
        connector: BaseIntegrationConnector,
        companyIntegration: MJCompanyIntegrationEntity,
        schemaName: string,
        user: UserInfo,
        provider: IMetadataProvider,
        defaultSyncDirection: string = 'Pull'
    ): Promise<ApplyAllEntityMapCreated[]> {
        const results: ApplyAllEntityMapCreated[] = [];

        // PERF (large-catalog ApplyAll, e.g. Salesforce 1695 objects): precompute O(1) lookups ONCE before
        // the per-object loop. The per-object path previously did an O(N) `provider.Entities.find` + a
        // BypassCache RunView for the existing entity map PER object → O(N²) scans + N DB round-trips, so a
        // 1695-object connector burned its whole budget in ApplyAll and FullSync never started. One entity
        // index + one batched entity-map query make both O(1) per object.
        const entityByKey = new Map(
            provider.Entities.map(e => [`${e.SchemaName.toLowerCase()}|${e.BaseTable.toLowerCase()}`, e] as const)
        );
        const existingMapByExternalName = new Map<string, MJCompanyIntegrationEntityMapEntity>();
        const allMaps = await new RunView().RunView<MJCompanyIntegrationEntityMapEntity>({
            EntityName: 'MJ: Company Integration Entity Maps',
            ExtraFilter: `CompanyIntegrationID='${sqlUuid(companyIntegrationID, 'companyIntegrationID')}'`,
            ResultType: 'entity_object',
            BypassCache: true, // idempotency must read COMMITTED state, not a possibly-stale filtered cache
        }, user);
        if (allMaps.Success) {
            for (const m of allMaps.Results) existingMapByExternalName.set((m.ExternalObjectName ?? '').toLowerCase(), m);
        }

        for (const obj of objects) {
            const entityMapResult = await this.createSingleEntityMap(
                companyIntegrationID, obj, connector, companyIntegration, schemaName, user, provider, defaultSyncDirection,
                entityByKey, existingMapByExternalName
            );
            if (entityMapResult) {
                results.push(entityMapResult);
            }
        }
        return results;
    }

    /** Creates a single entity map + field maps for one source object. */
    private async createSingleEntityMap(
        companyIntegrationID: string,
        obj: SchemaPreviewObjectInput,
        connector: BaseIntegrationConnector,
        companyIntegration: MJCompanyIntegrationEntity,
        schemaName: string,
        user: UserInfo,
        md: IMetadataProvider,
        defaultSyncDirection: string = 'Pull',
        entityByKey?: Map<string, EntityInfo>,
        existingMapByExternalName?: Map<string, MJCompanyIntegrationEntityMapEntity>
    ): Promise<ApplyAllEntityMapCreated | null> {
        // Find the entity by schema + table name. PERF: O(1) precomputed index when provided
        // (large-catalog ApplyAll); falls back to the O(N) scan when called without it.
        const entityInfo = entityByKey?.get(`${schemaName.toLowerCase()}|${obj.TableName.toLowerCase()}`)
          ?? md.Entities.find(
            e => e.SchemaName.toLowerCase() === schemaName.toLowerCase()
              && e.BaseTable.toLowerCase() === obj.TableName.toLowerCase()
        );
        if (!entityInfo) {
            LogError(`IntegrationApplyAll: entity not found for ${schemaName}.${obj.TableName}`);
            return null;
        }

        // Create-or-reuse the entity map. Idempotency is REQUIRED here: ApplyAll is re-run on
        // every wizard re-apply (and by the test harness on every pull). Blindly NewRecord()-ing
        // multiplies the maps in lockstep (N applies → N duplicate maps per object), which
        // silently corrupts the record-map 1:1 completeness gate and makes the forward sync
        // process each object N times. Reuse the existing (connection, external object) map instead.
        // PERF: use the precomputed existing-map index when provided (one batched query for the whole
        // ApplyAll instead of one BypassCache RunView per object); falls back to a per-object query.
        let existing: MJCompanyIntegrationEntityMapEntity | undefined;
        if (existingMapByExternalName) {
            existing = existingMapByExternalName.get(obj.SourceObjectName.toLowerCase());
        } else {
            const escapedObjectName = obj.SourceObjectName.replace(/'/g, "''");
            const existingMapResult = await new RunView().RunView<MJCompanyIntegrationEntityMapEntity>({
                EntityName: 'MJ: Company Integration Entity Maps',
                ExtraFilter: `CompanyIntegrationID='${sqlUuid(companyIntegrationID, 'companyIntegrationID')}' AND ExternalObjectName='${escapedObjectName}'`,
                OrderBy: '__mj_CreatedAt ASC',
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'entity_object',
                BypassCache: true, // idempotency must read COMMITTED state, not a possibly-stale filtered cache
            }, user);
            if (existingMapResult.Success && existingMapResult.Results.length > 0) existing = existingMapResult.Results[0];
        }

        let em: MJCompanyIntegrationEntityMapEntity;
        const wasDisabled = existing ? existing.Status !== 'Active' || existing.SyncEnabled === false : false;
        if (existing) {
            em = existing; // reuse — keeps the map stable across re-applies
        } else {
            em = await md.GetEntityObject<MJCompanyIntegrationEntityMapEntity>('MJ: Company Integration Entity Maps', user);
            em.NewRecord();
            em.CompanyIntegrationID = companyIntegrationID;
            em.ExternalObjectName = obj.SourceObjectName;
        }
        em.EntityID = entityInfo.ID;
        em.SyncDirection = isValidSyncDirection(defaultSyncDirection) ? defaultSyncDirection : 'Pull';
        em.Priority = obj.SourceObjectName.startsWith('assoc_') ? 10 : 0;
        em.Status = 'Active';
        em.SyncEnabled = true;

        if (!await em.Save()) {
            LogError(`IntegrationApplyAll: failed to save entity map for ${obj.SourceObjectName}`);
            return null;
        }

        // Re-add re-enables: a previously-removed (disabled) object that is re-selected
        // comes back WITH its field maps — the create-field-maps idempotency below skips existing
        // rows, so without this they would stay Disabled forever.
        if (wasDisabled) {
            await ReenableFieldMapsForEntityMap(em.ID, user, md);
        }

        // Discover fields from the source and create 1:1 field maps
        const fieldMapCount = await this.createFieldMapsForEntityMap(
            em.ID, obj.SourceObjectName, connector, companyIntegration, user, md, entityInfo
        );

        return {
            SourceObjectName: obj.SourceObjectName,
            EntityName: entityInfo.Name,
            EntityMapID: em.ID,
            FieldMapCount: fieldMapCount,
        };
    }

    /** Discovers fields from the source object and creates 1:1 field maps. */
    private async createFieldMapsForEntityMap(
        entityMapID: string,
        sourceObjectName: string,
        connector: BaseIntegrationConnector,
        companyIntegration: MJCompanyIntegrationEntity,
        user: UserInfo,
        md: IMetadataProvider,
        targetEntityInfo?: EntityInfo
    ): Promise<number> {
        let fieldCount = 0;
        try {
            const discoverFields = connector.DiscoverFields.bind(connector) as
                (ci: unknown, obj: string, u: unknown) => Promise<ExternalFieldSchema[]>;
            const fields = await discoverFields(companyIntegration, sourceObjectName, user);

            const physicalColByName = new Map(
                (targetEntityInfo?.Fields ?? [])
                    .filter(f => !f.IsVirtual)
                    .map(f => [f.Name.toLowerCase(), f] as const)
            );

            // Idempotency (mirrors the entity-map reuse above): don't re-create field maps that
            // already exist for this entity map, or re-applies multiply them in lockstep.
            const existingFieldMaps = await new RunView().RunView<{ SourceFieldName: string }>({
                EntityName: 'MJ: Company Integration Field Maps',
                ExtraFilter: `EntityMapID='${sqlUuid(entityMapID, 'entityMapID')}'`,
                Fields: ['SourceFieldName'],
                ResultType: 'simple',
                BypassCache: true, // read committed field-map state for the idempotency skip
            }, user);
            const alreadyMapped = new Set(
                (existingFieldMaps.Results ?? []).map(r => (r.SourceFieldName ?? '').toLowerCase())
            );

            for (const field of fields) {
                if (alreadyMapped.has(field.Name.toLowerCase())) {
                    fieldCount++; // already present — count it so the reported total stays stable
                    continue;
                }
                const destName = field.Name.replace(/[^A-Za-z0-9_]/g, '_');
                const existingCol = physicalColByName.get(destName.toLowerCase());
                if (physicalColByName.size > 0 && !existingCol) {
                    LogStatus(
                        `[IntegrationApplyAll] Skipping field map '${field.Name}' (${field.DataType}) on ${sourceObjectName}: ` +
                        `destination column '${destName}' was omitted from the physical table (e.g. row-size cap); ` +
                        `values will route to __mj_integration_CustomOverflow.`
                    );
                    continue;
                }
                if (existingCol && IsTypeFamilyConflict(field.DataType, existingCol.SQLFullType || existingCol.Type)) {
                    LogStatus(
                        `[IntegrationApplyAll] Skipping field map '${field.Name}' (${field.DataType}) on ${sourceObjectName}: ` +
                        `type family conflicts with existing column '${existingCol.Name}' (${existingCol.SQLFullType || existingCol.Type}); ` +
                        `values will route to __mj_integration_CustomOverflow.`
                    );
                    continue;
                }
                const fm = await md.GetEntityObject<MJCompanyIntegrationFieldMapEntity>('MJ: Company Integration Field Maps', user);
                fm.NewRecord();
                fm.EntityMapID = entityMapID;
                fm.SourceFieldName = field.Name;
                fm.DestinationFieldName = destName;
                fm.IsKeyField = field.IsPrimaryKey ?? false; // key on the record's PRIMARY key (identity), consistent with processRSUPendingWork + U1 (PK ≠ unique)
                fm.IsRequired = field.IsRequired;
                fm.Direction = 'SourceToDest';
                fm.Status = 'Active';
                fm.Priority = 0;

                if (await fm.Save()) {
                    fieldCount++;
                }
            }
        } catch (e) {
            LogError(`IntegrationApplyAll: failed to discover/create field maps for ${sourceObjectName}: ${this.formatError(e)}`);
        }
        return fieldCount;
    }

    /** Starts sync after a successful apply-all pipeline, returning the run ID if available. */
    private async startSyncAfterApply(companyIntegrationID: string, user: UserInfo, entityMapIDs?: string[], fullSync?: boolean): Promise<string | null> {
        try {
            await IntegrationEngine.Instance.Config(false, user);
            const options: IntegrationSyncOptions = {};
            if (entityMapIDs?.length) options.EntityMapIDs = entityMapIDs;
            if (fullSync) options.FullSync = true;
            const finalOptions = Object.keys(options).length > 0 ? options : undefined;
            const syncPromise = IntegrationEngine.Instance.RunSync(companyIntegrationID, user, 'Manual', undefined, undefined, finalOptions);

            // Fire and forget — don't block the response
            syncPromise.catch(err => {
                LogError(`IntegrationApplyAll: background sync failed for ${companyIntegrationID}: ${err}`);
            });

            // Small delay to let the run record get created
            await new Promise(resolve => setTimeout(resolve, 200));

            const rv = new RunView();
            const runResult = await rv.RunView<{ ID: string }>({
                EntityName: 'MJ: Company Integration Runs',
                ExtraFilter: `CompanyIntegrationID='${sqlUuid(companyIntegrationID, 'companyIntegrationID')}' AND Status='In Progress'`,
                OrderBy: '__mj_CreatedAt DESC',
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
                Fields: ['ID']
            }, user);

            return (runResult.Success && runResult.Results.length > 0) ? runResult.Results[0].ID : null;
        } catch (e) {
            LogError(`IntegrationApplyAll: sync start failed: ${this.formatError(e)}`);
            return null;
        }
    }

    /**
     * Build schema artifacts for a single connector's objects.
     * Shared by IntegrationApplySchema (single) and IntegrationApplySchemaBatch (batch).
     */
    /**
     * §B — enforce OPTIONAL table/column caps at the create-tables (RSU) gate. These are OPERATOR
     * (deployment) guardrails read from ENV — `MJ_INTEGRATION_MAX_TABLES` / `MJ_INTEGRATION_MAX_COLUMNS_PER_TABLE`
     * (absent or ≤0 = unbounded, the common case). They are DELIBERATELY env-only, NOT per-connection
     * `Configuration`/GraphQL: a guardrail a user can raise via the same API they apply with is toothless.
     * THROWS a clear error when the selection exceeds a cap so NOTHING partial is created — the caller surfaces
     * it and the user narrows the selection (the cap itself is an operator concern). NEVER truncates. Discovery
     * still surfaces every object/field; only materialization is capped. Per-table column count = the selected
     * field subset, or the object's full discovered field count when all fields are selected.
     */
    private async enforceSchemaLimits(
        objects: SchemaPreviewObjectInput[],
        filteredSchema: SourceSchemaInfo,
        companyIntegration: MJCompanyIntegrationEntity,
        user: UserInfo,
        md: IMetadataProvider,
    ): Promise<string[]> {
        const warnings: string[] = [];
        const fullCountByName = new Map(filteredSchema.Objects.map(o => [o.ExternalName.toLowerCase(), o.Fields.length]));
        // Use the MAX of the input object's Fields and the filtered-schema count — the batch path can pass
        // objects with empty Fields (the real columns come from filteredSchema, which is what buildSchema
        // materializes). `?? ` would wrongly read an empty [] as 0 (0 is not nullish); Math.max is robust to
        // either source being empty and reflects the count that will actually become columns.
        const colCount = (o: SchemaPreviewObjectInput): number =>
            Math.max(fullCountByName.get(o.SourceObjectName.toLowerCase()) ?? 0, o.Fields?.length ?? 0);

        // ── Per-table COLUMN limit: DISABLE-the-offender, NOT reject-the-apply. The limit is clamped at
        // startup to ≤ IntegrationEngine.MAX_COLUMNS_CEILING (SQL Server's 1024 minus framework column
        // headroom). An object exceeding it is set Status='Disabled' (reversible — it re-enables on a later
        // discovery if it has shrunk back under the limit) and dropped from THIS apply, so the materializable
        // objects still sync instead of the whole apply failing CREATE TABLE. One CLI warning per disabled object.
        const limit = IntegrationEngine.Instance.MaxColumnsPerTable;
        const overLimit = objects.filter(o => colCount(o) > limit);
        if (overLimit.length > 0) {
            // THE SHARPEST CROSS-CONNECTION COLLISION, and the clearest thing the per-connection
            // catalog fixes. Disabling an over-wide object used to write the SHARED row, so one
            // customer's column selection silently disabled that object for every other customer
            // on the same connector — with no error and nothing in either workspace to explain it.
            // Through the writer, a per-connection connection disables only its own row.
            const writer = BuildCatalogWriter(md, companyIntegration, user);
            const ioIDByName = new Map(
                (await writer.ObjectsInScope())
                    .filter(io => io.Status === 'Active')
                    .map(io => [io.Name.toLowerCase(), io.ID] as [string, string])
            );
            for (const o of overLimit) {
                warnings.push(`Disabled "${o.SourceObjectName}" (${colCount(o)} columns > limit ${limit}) — too wide to materialize as one table; reduce its columns or it stays disabled.`);
                const ioID = ioIDByName.get(o.SourceObjectName.toLowerCase());
                if (ioID) {
                    const io = await writer.LoadObject(ioID);
                    if (io) {
                        io.Status = 'Disabled';
                        if (!await io.Save()) {
                            LogError(`enforceSchemaLimits: failed to disable over-wide IO '${o.SourceObjectName}': ${io.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                        }
                    }
                }
            }
            // Drop the disabled objects from BOTH the shared objects array (used downstream by
            // buildTargetConfigs + createEntityAndFieldMaps) and filteredSchema, in place.
            const disabled = new Set(overLimit.map(o => o.SourceObjectName.toLowerCase()));
            for (let i = objects.length - 1; i >= 0; i--) {
                if (disabled.has(objects[i].SourceObjectName.toLowerCase())) objects.splice(i, 1);
            }
            filteredSchema.Objects = filteredSchema.Objects.filter(o => !disabled.has(o.ExternalName.toLowerCase()));
        }

        // MaxTables remains an operator/env REJECT guardrail (unchanged), evaluated on the surviving objects.
        // Columns are handled above via disable, so the pure decision is asked about tables only here.
        const maxTables = ((): number | null => {
            const v = parseInt(process.env.MJ_INTEGRATION_MAX_TABLES ?? '', 10);
            return Number.isFinite(v) && v > 0 ? v : null;
        })();
        const violations = decideSchemaLimitViolations({
            TableCount: objects.length,
            ColumnCountByTable: [],
            MaxTables: maxTables,
            MaxColumnsPerTable: null,
        });
        if (violations.length > 0) throw new Error(violations.join(' '));
        return warnings;
    }

    private async buildSchemaForConnector(
        companyIntegrationID: string,
        objects: SchemaPreviewObjectInput[],
        platform: 'sqlserver' | 'postgresql',
        user: UserInfo,
        skipGitCommit: boolean,
        skipRestart: boolean,
        provider: IMetadataProvider,
        prefetchedSourceSchema?: SourceSchemaInfo
    ): Promise<{ schemaOutput: SchemaBuilderOutput; rsuInput: RSUPipelineInput }> {
        const { connector, companyIntegration } = await this.resolveConnector(companyIntegrationID, user, provider);

        // Source-schema resolution order:
        //   1. Use prefetched schema if the caller passed one (legacy ApplyAllBatch path).
        //   2. Reconstruct from persisted IO/IOF rows — the Phase 0 v5.39.x Save hook
        //      already discovered + persisted everything when the wizard flipped
        //      `IsActive false→true`.  No need to re-hit the vendor API.
        //   3. Only when both above are empty do we fall back to live IntrospectSchema
        //      (direct-API callers bypassing the wizard).
        //
        // Pre-Phase-0 the legacy path ran introspect TWICE per apply — once in the
        // resolver and once here — which doubled probe time on connectors like Sage
        // Intacct AND silently dropped selections when the second pass returned
        // fewer objects than the first (rate limits, transient errors).
        let sourceSchema: SourceSchemaInfo;
        // Declared rows this apply will silently leave out (deactivated objects/fields). Collected
        // during the rebuild and surfaced on the apply's Warnings, alongside the schema-limit ones.
        const inactiveWarnings: string[] = [];
        // Loaded once for both branches: under a per-connection catalog the engine answers [] for
        // this connection's fields during an apply, so a field-level warning read through it is lost.
        const scopedFields = await LoadScopedFieldsForBuild(companyIntegration.IntegrationID, user);
        if (prefetchedSourceSchema) {
            sourceSchema = prefetchedSourceSchema;
            // A prefetched schema skips the rebuild, and the rebuild used to be the only place these
            // warnings were collected — so the BATCH apply (the one caller that prefetches) lost them
            // twice over: once at its own rebuild, which passed no collector, and again here. They do
            // not depend on the rebuild: they are the catalog's own Status rows, which are exactly as
            // readable on this branch as on the other one.
            inactiveWarnings.push(...this.collectInactiveRowWarnings(
                companyIntegration.IntegrationID, objects.map(o => o.SourceObjectName), scopedFields,
            ));
        } else {
            const requestedNamesForReuse = objects.map(o => o.SourceObjectName);
            sourceSchema = this.buildSourceSchemaFromPersistedRows(
                companyIntegration.IntegrationID,
                requestedNamesForReuse,
                inactiveWarnings,
                scopedFields,
            );
            if (sourceSchema.Objects.length === 0) {
                LogError(`[buildSchemaForConnector] Persisted IO cache empty for ${companyIntegration.Integration}; falling back to live introspect.`);
                const introspect = connector.IntrospectSchema.bind(connector) as
                    (ci: unknown, u: unknown) => Promise<SourceSchemaInfo>;
                sourceSchema = await introspect(companyIntegration, user);
                // The persisted rows are not what gets materialized on this path, so anything they
                // said about deactivated rows describes a schema this apply is not using.
                inactiveWarnings.length = 0;
            } else {
                console.log(
                    `[buildSchemaForConnector] Reusing ${sourceSchema.Objects.length} persisted IOs for ${companyIntegration.Integration} ` +
                    `— skipped duplicate IntrospectSchema (Save-hook already discovered).`
                );
            }
        }

        // Normalize names to match source schema casing
        const nameMap = new Map(sourceSchema.Objects.map(o => [o.ExternalName.toLowerCase(), o.ExternalName]));
        for (const obj of objects) {
            const exact = nameMap.get(obj.SourceObjectName.toLowerCase());
            if (exact) obj.SourceObjectName = exact;
        }

        const requestedNames = new Set(objects.map(o => o.SourceObjectName));
        const filteredSchema: SourceSchemaInfo = {
            Objects: sourceSchema.Objects.filter(o => requestedNames.has(o.ExternalName))
        };

        // §B — reject an over-limit table/column SELECTION before ANY table is materialized. This is the
        // single shared gate for ApplyAll / ApplyAllBatch / ApplySchemaBatch (all route through here).
        // Caps are operator/env guardrails (MJ_INTEGRATION_MAX_TABLES / _MAX_COLUMNS_PER_TABLE).
        const limitWarnings = await this.enforceSchemaLimits(objects, filteredSchema, companyIntegration, user, provider);

        const drops = NewTargetConfigDrops();
        const existingByKey = this.buildExistingEntitiesByKey(provider);
        let targetConfigs = this.buildTargetConfigs(objects, filteredSchema, platform, connector, drops);
        AssertTargetConfigs(objects, targetConfigs, companyIntegration.Integration, drops);
        await this.assertNoLegacySharedTableConflict(companyIntegration, targetConfigs, existingByKey, user);
        targetConfigs = ApplyMultiInstancePrimaryKeys(
            targetConfigs,
            companyIntegration.StorageMode,
            existingByKey,
            companyIntegration.InstanceCode
        );
        const derivedSchemaName = this.deriveSchemaName(companyIntegration);
        const schemaInfoPrefixes = BuildSchemaInfoPrefixForConnection(
            companyIntegration.Integration,
            companyIntegration.InstanceCode,
            companyIntegration.StorageMode,
            derivedSchemaName
        );

        const input: SchemaBuilderInput = {
            SourceSchema: filteredSchema,
            TargetConfigs: targetConfigs,
            Platform: platform,
            MJVersion: process.env.MJ_VERSION ?? '5.11.0',
            SourceType: companyIntegration.Integration,
            AdditionalSchemaInfoPath: RuntimeSchemaManager.Instance.AdditionalSchemaInfoPath,
            MigrationsDir: process.env.RSU_MIGRATIONS_PATH ?? 'migrations/rsu',
            MetadataDir: process.env.RSU_METADATA_DIR ?? 'metadata',
            ExistingTables: this.buildExistingTables(targetConfigs, provider),
            EntitySettingsForTargets: {},
            SchemaInfoPrefixes: schemaInfoPrefixes,
        };

        const builder = new SchemaBuilder();
        const schemaOutput = builder.BuildSchema(input);
        // Surface the auto-disabled over-wide objects (if any) in the apply's Warnings → CLI output,
        // together with the declared-but-deactivated rows this apply left out.
        if (limitWarnings.length > 0) schemaOutput.Warnings.unshift(...limitWarnings);
        if (inactiveWarnings.length > 0) schemaOutput.Warnings.unshift(...inactiveWarnings);

        if (schemaOutput.Errors.length > 0) {
            throw new Error(`Schema generation failed: ${schemaOutput.Errors.join('; ')}`);
        }

        const rsuInput = builder.BuildRSUInput(schemaOutput, input, { SkipGitCommit: skipGitCommit, SkipRestart: skipRestart });
        return { schemaOutput, rsuInput };
    }

    // ── SYNC ────────────────────────────────────────────────────────────

    /**
     * Starts an async integration sync. Returns immediately with the run ID.
     * Sends a webhook to the registered callback when complete.
     */
    @Mutation(() => StartSyncOutput)
    @RequireSystemUser()
    async IntegrationStartSync(
        @Arg("companyIntegrationID") companyIntegrationID: string,
        @Arg("webhookURL", { nullable: true }) webhookURL: string,
        @Arg("fullSync", () => Boolean, { defaultValue: false, description: 'If true, ignores watermarks and re-fetches all records from the source' }) fullSync: boolean,
        @Arg("entityMapIDs", () => [String], { nullable: true, description: 'Optional: sync only these entity maps. If omitted, syncs all maps for the connector.' }) entityMapIDs: string[],
        @Arg("syncDirection", () => String, { nullable: true, description: 'Override sync direction: Pull | Push | Bidirectional. If omitted, each entity map\'s own SyncDirection is used.' }) syncDirection: 'Pull' | 'Push' | 'Bidirectional' | undefined,
        @Ctx() ctx: AppContext
    ): Promise<StartSyncOutput> {
        return WithCatalogScope(companyIntegrationID, async () => {
        try {
            const user = this.getAuthenticatedUser(ctx);
            await IntegrationEngine.Instance.Config(false, user);

            // Reject upfront if the connector is deactivated. The engine also gates this
            // authoritatively (no run record is created), but returning Success:false here gives the
            // client immediate, unambiguous feedback instead of an optimistic fire-and-forget that
            // silently no-ops. IsActive is boolean|null — only an explicit false rejects (null/unset
            // connections predating the flag are unaffected).
            const ciProvider = GetReadOnlyProvider(ctx.providers, { allowFallbackToReadWrite: true }) as unknown as IMetadataProvider;
            const ciCheck = await ciProvider.GetEntityObject<MJCompanyIntegrationEntity>('MJ: Company Integrations', user);
            if (await ciCheck.InnerLoad(CompositeKey.FromID(companyIntegrationID)) && ciCheck.IsActive === false) {
                return { Success: false, Message: 'Connector is deactivated (IsActive=false); sync not started' };
            }

            // sync lock: refuse while a metadata refresh / schema evolution / RSU pipeline
            // holds the maintenance lock for this connection (the engine also refuses — this gives
            // the client an immediate, unambiguous answer).
            const maintenance = IntegrationEngine.GetMaintenanceLock(companyIntegrationID);
            if (maintenance) {
                return { Success: false, Message: `Sync not started: ${maintenance.Reason} is in progress for this connection (since ${maintenance.AcquiredAt.toISOString()}). Retry after it completes.` };
            }

            const syncOptions: { FullSync?: boolean; EntityMapIDs?: string[]; SyncDirection?: 'Pull' | 'Push' | 'Bidirectional' } = {};
            if (fullSync) syncOptions.FullSync = true;
            if (entityMapIDs?.length) syncOptions.EntityMapIDs = entityMapIDs;
            if (syncDirection) syncOptions.SyncDirection = syncDirection;

            // Capture the fire instant BEFORE launching the sync. The run-record lookup below
            // finds the run by recency (StartedAt >= firedAt) rather than by transient status, so
            // a fast run (0-record / empty connector / quick failure) that finishes before we poll
            // is still reported with its real RunID instead of an untrackable null. RunSync stamps
            // StartedAt with an app-side `new Date()`, so this clock is consistent with the row.
            const firedAt = new Date();

            // Fire and forget — progress is tracked inside IntegrationEngine
            const syncPromise = IntegrationEngine.Instance.RunSync(
                companyIntegrationID,
                user,
                'Manual',
                undefined,
                undefined,
                Object.keys(syncOptions).length > 0 ? syncOptions : undefined
            );

            syncPromise
                .then(async (result) => {
                    if (webhookURL) {
                        await this.sendWebhook(webhookURL, {
                            event: result.Success ? 'sync_complete' : 'sync_failed',
                            companyIntegrationID,
                            success: result.Success,
                            recordsProcessed: result.RecordsProcessed,
                            recordsCreated: result.RecordsCreated,
                            recordsUpdated: result.RecordsUpdated,
                            recordsErrored: result.RecordsErrored,
                            errorCount: result.Errors.length
                        });
                    }
                })
                .catch(async (err) => {
                    console.error(`[Integration] Background sync failed for ${companyIntegrationID}:`, err);
                    if (webhookURL) {
                        await this.sendWebhook(webhookURL, {
                            event: 'sync_failed',
                            companyIntegrationID,
                            success: false,
                            error: err instanceof Error ? err.message : String(err)
                        });
                    }
                });

            // Resolve the run record by RECENCY, not by transient 'In Progress' status. The prior
            // implementation slept a fixed 200ms then filtered Status='In Progress' — when the run
            // finished in under 200ms (an empty connector, a 0-record sync, or a fast synchronous
            // failure) there was no 'In Progress' row to find, so it returned Success:true with a
            // null RunID: an optimistic, untrackable result that read as "started" when nothing
            // could be followed. Poll briefly for ANY run for this connector stamped at/after the
            // fire instant; that catches both the still-running and the already-finished cases.
            //
            // The row itself isn't created until executeSyncInternal reaches CreateRunRecord,
            // which runs AFTER LoadRunConfiguration (loads every entity map + field map + builds
            // the connector instance) — for a large connector (HubSpot, 168 entity maps) that
            // synchronous setup alone can take several seconds, so a short fixed poll window can
            // elapse before the row exists at all, not because the sync failed. Live-verified: a
            // HubSpot StartSync call reported "no run created" while the run (confirmed present in
            // the DB moments later) was genuinely syncing. Keep the fast path fast (first 2s still
            // polled every 200ms) but extend the tail so large connectors get a fair window before
            // we honestly report failure.
            const firedAtFilter = firedAt.toISOString();
            let run: { ID: string; Status: string } | null = null;
            const pollIntervalsMs = [...Array(10).fill(200), ...Array(20).fill(1000)];
            for (let attempt = 0; attempt < pollIntervalsMs.length && !run; attempt++) {
                await new Promise(resolve => setTimeout(resolve, pollIntervalsMs[attempt]));
                const rv = new RunView();
                const runResult = await rv.RunView<MJCompanyIntegrationRunEntity>({
                    EntityName: 'MJ: Company Integration Runs',
                    ExtraFilter: `CompanyIntegrationID='${sqlUuid(companyIntegrationID, 'companyIntegrationID')}' AND StartedAt >= '${firedAtFilter}'`,
                    OrderBy: 'StartedAt DESC',
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                    Fields: ['ID', 'Status', 'StartedAt']
                }, user);
                if (runResult.Success && runResult.Results.length > 0) {
                    run = runResult.Results[0];
                }
            }

            // No run record after the poll window ⇒ the sync genuinely did not start (it no-op'd
            // before creating a run). Report that honestly rather than claiming Success with a null
            // RunID — a caller/scheduler can act on a false, but a true+null silently strands it.
            if (!run) {
                return {
                    Success: false,
                    Message: 'Sync did not start — no run record was created (the connector may be gated or misconfigured)'
                };
            }

            return {
                Success: true,
                Message: 'Sync started',
                RunID: run.ID
            };
        } catch (e) {
            LogError(`IntegrationStartSync error: ${e}`);
            return { Success: false, Message: this.formatError(e) };
        }
        });
    }

    /**
     * Enqueue a sync for worker execution (PR 1 item 8) instead of running it in this
     * process. Creates the run row with `Status='Queued'` and returns its ID immediately —
     * so the caller gets a real, trackable RunID with no fire-and-forget polling window,
     * and the sync survives this process going away before it starts.
     *
     * Requires a process running the integration sync worker (`integrationSyncWorker.enabled`);
     * without one, rows accumulate in the queue unexecuted.
     */
    @Mutation(() => StartSyncOutput)
    @RequireSystemUser()
    async IntegrationEnqueueSync(
        @Arg("companyIntegrationID") companyIntegrationID: string,
        @Arg("fullSync", () => Boolean, { defaultValue: false, description: 'If true, ignores watermarks and re-fetches all records from the source' }) fullSync: boolean,
        @Arg("entityMapIDs", () => [String], { nullable: true, description: 'Optional: sync only these entity maps. If omitted, syncs all maps for the connector.' }) entityMapIDs: string[],
        @Arg("syncDirection", () => String, { nullable: true, description: 'Override sync direction: Pull | Push | Bidirectional. If omitted, each entity map\'s own SyncDirection is used.' }) syncDirection: 'Pull' | 'Push' | 'Bidirectional' | undefined,
        @Ctx() ctx: AppContext
    ): Promise<StartSyncOutput> {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const provider = GetReadWriteProvider(ctx.providers) as unknown as IMetadataProvider;
            await IntegrationEngine.Instance.Config(false, user, provider);

            // Same upfront gates as IntegrationStartSync — refusing here beats queueing work
            // that the engine will only refuse later, in another process, out of the caller's sight.
            const ciCheck = await provider.GetEntityObject<MJCompanyIntegrationEntity>('MJ: Company Integrations', user);
            if (await ciCheck.InnerLoad(CompositeKey.FromID(companyIntegrationID)) && ciCheck.IsActive === false) {
                return { Success: false, Message: 'Connector is deactivated (IsActive=false); sync not enqueued' };
            }
            const maintenance = IntegrationEngine.GetMaintenanceLock(companyIntegrationID);
            if (maintenance) {
                return { Success: false, Message: `Sync not enqueued: ${maintenance.Reason} is in progress for this connection (since ${maintenance.AcquiredAt.toISOString()}). Retry after it completes.` };
            }

            const syncOptions: IntegrationSyncOptions = {};
            if (fullSync) syncOptions.FullSync = true;
            if (entityMapIDs?.length) syncOptions.EntityMapIDs = entityMapIDs;
            if (syncDirection) syncOptions.SyncDirection = syncDirection;

            const runID = await IntegrationEngine.Instance.EnqueueSync(
                companyIntegrationID,
                user,
                'Manual',
                Object.keys(syncOptions).length > 0 ? syncOptions : undefined,
                provider
            );

            return { Success: true, Message: 'Sync enqueued', RunID: runID };
        } catch (e) {
            LogError(`IntegrationEnqueueSync error: ${e}`);
            return { Success: false, Message: this.formatError(e) };
        }
    }

    /**
     * Cancels a running sync by marking its status as Cancelled.
     */
    @Mutation(() => MutationResultOutput)
    async IntegrationCancelSync(
        @Arg("companyIntegrationID") companyIntegrationID: string,
        @Ctx() ctx: AppContext
    ): Promise<MutationResultOutput> {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const provider = GetReadWriteProvider(ctx.providers) as unknown as IMetadataProvider;

            // DB-backed cancel (durable runs): stamps CancelRequestedAt on the live run row, so
            // the request reaches the owning process wherever it is — this server, another API
            // node, or a worker — via its heartbeat/boundary checks. No in-memory signal.
            const cancelled = await IntegrationEngine.CancelSyncAsync(companyIntegrationID, user, provider);
            if (!cancelled) {
                return { Success: false, Message: 'No active sync found for this connector' };
            }

            return { Success: true, Message: 'Sync cancellation signalled — will stop after current batch completes' };
        } catch (e) {
            LogError(`IntegrationCancelSync error: ${e}`);
            return { Success: false, Message: this.formatError(e) };
        }
    }

    /**
     * Writes a single record to an external system via the integration connector.
     * Supports create, update, and delete operations.
     */
    @Mutation(() => WriteRecordOutput)
    @RequireSystemUser()
    async IntegrationWriteRecord(
        @Arg("companyIntegrationID") companyIntegrationID: string,
        @Arg("objectName") objectName: string,
        @Arg("operation", () => String, { description: 'create, update, or delete' }) operation: string,
        @Arg("externalID", { nullable: true, description: 'Required for update/delete' }) externalID: string,
        @Arg("attributes", () => String, { nullable: true, description: 'JSON object of field values for create/update' }) attributesJson: string,
        @Ctx() ctx: AppContext
    ): Promise<WriteRecordOutput> {
        try {
            const user = this.getAuthenticatedUser(ctx);
            await IntegrationEngine.Instance.Config(false, user);

            const rv = new RunView();
            const ciResult = await rv.RunView<MJCompanyIntegrationEntity>({
                EntityName: 'MJ: Company Integrations',
                ExtraFilter: `ID='${sqlUuid(companyIntegrationID, 'companyIntegrationID')}'`,
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'entity_object',
            }, user);

            if (!ciResult.Success || ciResult.Results.length === 0) {
                return { Success: false, Message: `Company Integration not found: ${companyIntegrationID}` };
            }

            const companyIntegration = ciResult.Results[0];

            // Load the Integration entity to get the ClassName for connector resolution.
            // Entity is registered as 'MJ: Integrations' (the "MJ: " prefix is required — the sibling
            // CompanyIntegration lookup above uses 'MJ: Company Integrations'); the bare 'Integrations'
            // name is not in metadata, which dead-lettered the entire IntegrationWriteRecord (push) path.
            const integResult = await rv.RunView<MJIntegrationEntity>({
                EntityName: 'MJ: Integrations',
                ExtraFilter: `ID='${companyIntegration.IntegrationID}'`,
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'entity_object',
            }, user);
            if (!integResult.Success || integResult.Results.length === 0) {
                return { Success: false, Message: `Integration not found: ${companyIntegration.IntegrationID}` };
            }
            const connector = ConnectorFactory.Resolve(integResult.Results[0]);

            const attributes = attributesJson ? JSON.parse(attributesJson) as Record<string, unknown> : {};
            const crudBase = { CompanyIntegration: companyIntegration, ObjectName: objectName, ContextUser: user };

            let result: { Success: boolean; ExternalID?: string; ErrorMessage?: string; StatusCode: number };

            switch (operation.toLowerCase()) {
                case 'create':
                    if (!connector.SupportsCreate) return { Success: false, Message: 'Connector does not support create' };
                    result = await connector.CreateRecord({ ...crudBase, Attributes: attributes });
                    break;
                case 'update':
                    if (!connector.SupportsUpdate) return { Success: false, Message: 'Connector does not support update' };
                    if (!externalID) return { Success: false, Message: 'externalID is required for update' };
                    result = await connector.UpdateRecord({ ...crudBase, ExternalID: externalID, Attributes: attributes });
                    break;
                case 'delete':
                    if (!connector.SupportsDelete) return { Success: false, Message: 'Connector does not support delete' };
                    if (!externalID) return { Success: false, Message: 'externalID is required for delete' };
                    result = await connector.DeleteRecord({ ...crudBase, ExternalID: externalID });
                    break;
                default:
                    return { Success: false, Message: `Invalid operation: ${operation}. Must be create, update, or delete` };
            }

            return {
                Success: result.Success,
                Message: result.Success ? `${operation} succeeded` : (result.ErrorMessage ?? `${operation} failed`),
                ExternalID: result.ExternalID,
                StatusCode: result.StatusCode,
            };
        } catch (e) {
            LogError(`IntegrationWriteRecord error: ${e}`);
            return { Success: false, Message: this.formatError(e) };
        }
    }

    // ── SCHEDULE ────────────────────────────────────────────────────────

    @Mutation(() => CreateScheduleOutput)
    async IntegrationCreateSchedule(
        @Arg("input") input: CreateScheduleInput,
        @Ctx() ctx: AppContext
    ): Promise<CreateScheduleOutput> {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const md = GetReadWriteProvider(ctx.providers, { allowFallbackToReadOnly: true }) as unknown as IMetadataProvider;
            const rv = new RunView();

            // §13 — select the driver by job-kind: 'discovery' = schema-only refresh on a cron;
            // 'sync' (default) = the data-moving RunSync job.
            const jobKind = (input.JobKind ?? 'sync').toLowerCase();
            const driverClass = jobKind === 'discovery'
                ? 'IntegrationDiscoveryScheduledJobDriver'
                : 'IntegrationSyncScheduledJobDriver';

            const jobTypeResult = await rv.RunView<MJScheduledJobTypeEntity>({
                EntityName: 'MJ: Scheduled Job Types',
                ExtraFilter: `DriverClass='${driverClass}'`,
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
                Fields: ['ID']
            }, user);
            if (!jobTypeResult.Success || jobTypeResult.Results.length === 0) {
                return { Success: false, Message: `Scheduled job type not found for driver '${driverClass}' (kind='${jobKind}')` };
            }
            const jobTypeID = jobTypeResult.Results[0].ID;

            // U7 — SERVER-SIDE uniqueness per (CompanyIntegration, job kind/driver): a client
            // name-regex is not a guarantee, and duplicate jobs mean duplicate sync/rediscovery
            // runs. When an active/paused job of this kind already targets this connection,
            // UPDATE it in place instead of creating a twin.
            const job = await md.GetEntityObject<MJScheduledJobEntity>('MJ: Scheduled Jobs', user);
            const existingJob = await this.findExistingScheduledJob(jobTypeID, input.CompanyIntegrationID, user);
            let updatedInPlace = false;
            if (existingJob) {
                const loaded = await job.InnerLoad(CompositeKey.FromID(existingJob.ID));
                if (loaded) updatedInPlace = true;
            }
            if (!updatedInPlace) job.NewRecord();
            job.JobTypeID = jobTypeID;
            job.Name = input.Name;
            if (input.Description) job.Description = input.Description;
            job.CronExpression = input.CronExpression;
            job.Timezone = input.Timezone || 'UTC';
            job.Status = 'Active';
            job.OwnerUserID = user.ID;
            const jobConfig: Record<string, unknown> = { CompanyIntegrationID: input.CompanyIntegrationID };
            if (jobKind === 'discovery') {
                // Discovery job: schema-only. SyncDirection/FullSync are meaningless here; carry the
                // deactivate toggle instead (driver defaults it to true when omitted).
                if (input.DeactivateAbsent !== undefined && input.DeactivateAbsent !== null) jobConfig.DeactivateAbsent = input.DeactivateAbsent;
            } else {
                if (input.SyncDirection) jobConfig.SyncDirection = input.SyncDirection;
                if (input.FullSync) jobConfig.FullSync = input.FullSync;
            }
            job.Configuration = JSON.stringify(jobConfig);
            job.NextRunAt = CronExpressionHelper.GetNextRunTime(input.CronExpression, input.Timezone || 'UTC');

            if (!await job.Save()) return { Success: false, Message: 'Failed to create schedule' };

            // Link to CompanyIntegration
            const ci = await md.GetEntityObject<MJCompanyIntegrationEntity>('MJ: Company Integrations', user);
            const ciLoaded = await ci.InnerLoad(CompositeKey.FromID(input.CompanyIntegrationID));
            if (ciLoaded) {
                ci.ScheduleEnabled = true;
                ci.ScheduleType = 'Cron';
                ci.CronExpression = input.CronExpression;
                await ci.Save();
            }

            return {
                Success: true,
                Message: updatedInPlace
                    ? 'Schedule updated — an active schedule of this kind already existed for this connection (server-side uniqueness)'
                    : 'Schedule created',
                ScheduledJobID: job.ID,
            };
        } catch (e) {
            LogError(`IntegrationCreateSchedule error: ${e}`);
            return { Success: false, Message: this.formatError(e) };
        }
    }

    /**
     * Every scheduled job that targets this connection, with its kind, for pause/resume.
     *
     * Deliberately ONE view over both driver classes rather than two calls: pause has to move
     * the pair together, and a partial failure that pauses the sync job but leaves the discovery
     * job running is the exact defect this whole change exists to remove.
     *
     * Uses the same structured `"CompanyIntegrationID":"<uuid>"` predicate as
     * {@link findExistingScheduledJob} — a bare-UUID substring would false-match the same id
     * appearing under a different config key and pause an unrelated connection's job.
     */
    private async findScheduledJobsForConnection(
        companyIntegrationID: string,
        user: UserInfo
    ): Promise<ScheduleJobState[]> {
        const rv = new RunView();
        const types = await rv.RunView<MJScheduledJobTypeEntity>({
            EntityName: 'MJ: Scheduled Job Types',
            ExtraFilter: `DriverClass IN ('IntegrationSyncScheduledJobDriver','IntegrationDiscoveryScheduledJobDriver')`,
            Fields: ['ID', 'DriverClass'],
            ResultType: 'simple',
        }, user);
        if (!types.Success || types.Results.length === 0) return [];

        const kindByTypeID = new Map<string, 'sync' | 'discovery'>();
        for (const t of types.Results) {
            kindByTypeID.set(t.ID, t.DriverClass === 'IntegrationDiscoveryScheduledJobDriver' ? 'discovery' : 'sync');
        }

        const validCompanyIntegrationID = sqlUuid(companyIntegrationID, 'companyIntegrationID');
        const lower = validCompanyIntegrationID.toLowerCase();
        const upper = validCompanyIntegrationID.toUpperCase();
        const typeList = [...kindByTypeID.keys()].map(id => `'${EscapeSQLString(id)}'`).join(',');
        const jobs = await rv.RunView<{ ID: string; Status: string | null; JobTypeID: string }>({
            EntityName: 'MJ: Scheduled Jobs',
            ExtraFilter:
                `JobTypeID IN (${typeList}) AND ` +
                `(Configuration LIKE '%"CompanyIntegrationID":"${lower}"%' OR Configuration LIKE '%"CompanyIntegrationID":"${upper}"%')`,
            Fields: ['ID', 'Status', 'JobTypeID'],
            ResultType: 'simple',
            BypassCache: true, // pause must see committed status, not a stale filtered cache
        }, user);
        if (!jobs.Success) return [];
        return jobs.Results.map(j => ({
            ID: j.ID,
            Status: j.Status,
            Kind: kindByTypeID.get(j.JobTypeID) ?? 'sync',
        }));
    }

    /**
     * A refusal reason when this connection is paused, or null when it is not.
     *
     * everything.txt C6 makes deactivation mean "stop touching the source". Syncs already honoured
     * that — the engine checks IsActive before RunSync — but DISCOVERY never did. A paused
     * connection could still be re-scanned by hand or by a cron that outlived the pause, which
     * spends the customer's rate budget and rewrites the very catalog the pause was meant to
     * freeze. Pausing the schedules stops the timer; this stops everything else.
     *
     * Fails OPEN: a connection we cannot read is not declared paused. The gate exists to honour an
     * explicit pause, not to become a new way for discovery to be unavailable.
     */
    private async describeIfPaused(
        companyIntegrationID: string,
        user: UserInfo,
        md: IMetadataProvider
    ): Promise<string | null> {
        try {
            const ci = await md.GetEntityObject<MJCompanyIntegrationEntity>('MJ: Company Integrations', user);
            if (!await ci.InnerLoad(CompositeKey.FromID(companyIntegrationID))) return null;
            if (ci.IsActive) return null;
            return 'This connection is paused. Resume it first — a paused connection is not scanned, so that its saved schema stays as it was.';
        } catch (e) {
            LogError(`describeIfPaused(${companyIntegrationID}) failed, treating as active: ${e}`);
            return null;
        }
    }

    /** Moves one scheduled job to a status. Returns false on any failure; the caller reports honestly. */
    private async setScheduledJobStatus(
        scheduledJobID: string,
        status: 'Active' | 'Paused',
        user: UserInfo,
        md: IMetadataProvider
    ): Promise<boolean> {
        try {
            const job = await md.GetEntityObject<MJScheduledJobEntity>('MJ: Scheduled Jobs', user);
            if (!await job.InnerLoad(CompositeKey.FromID(scheduledJobID))) return false;
            job.Status = status;
            return await job.Save();
        } catch (e) {
            LogError(`setScheduledJobStatus(${scheduledJobID}, ${status}) failed: ${e}`);
            return false;
        }
    }

    /**
     * U7 — server-side schedule uniqueness: finds an existing (non-deleted) scheduled job of the
     * given job type that targets the given CompanyIntegration (its Configuration JSON carries
     * CompanyIntegrationID). Matched case-insensitively across UUID casings (SQL Server upper /
     * PostgreSQL lower). Returns the newest match or null.
     */
    private async findExistingScheduledJob(
        jobTypeID: string,
        companyIntegrationID: string,
        user: UserInfo
    ): Promise<{ ID: string } | null> {
        const validJobTypeID = sqlUuid(jobTypeID, 'jobTypeID');
        const validCompanyIntegrationID = sqlUuid(companyIntegrationID, 'companyIntegrationID');
        const lower = validCompanyIntegrationID.toLowerCase();
        const upper = validCompanyIntegrationID.toUpperCase();
        const result = await new RunView().RunView<{ ID: string }>({
            EntityName: 'MJ: Scheduled Jobs',
            ExtraFilter:
                `JobTypeID='${validJobTypeID}' AND Status IN ('Active','Paused') AND ` +
                // Structured "CompanyIntegrationID":"<uuid>" predicate (same form as IntegrationListSchedules),
                // NOT a bare-UUID substring — so this CI's id can't false-match the same UUID appearing in
                // another config key (e.g. RelatedCompanyIntegrationID) and repurpose an unrelated job.
                `(Configuration LIKE '%"CompanyIntegrationID":"${lower}"%' OR Configuration LIKE '%"CompanyIntegrationID":"${upper}"%')`,
            OrderBy: '__mj_CreatedAt DESC',
            Fields: ['ID'],
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
            BypassCache: true, // uniqueness must see committed jobs, not a stale filtered cache
        }, user);
        return result.Success && result.Results.length > 0 ? result.Results[0] : null;
    }

    @Mutation(() => MutationResultOutput)
    async IntegrationUpdateSchedule(
        @Arg("scheduledJobID") scheduledJobID: string,
        @Arg("cronExpression", { nullable: true }) cronExpression: string,
        @Arg("timezone", { nullable: true }) timezone: string,
        @Arg("name", { nullable: true }) name: string,
        @Ctx() ctx: AppContext
    ): Promise<MutationResultOutput> {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const md = GetReadWriteProvider(ctx.providers, { allowFallbackToReadOnly: true }) as unknown as IMetadataProvider;
            const job = await md.GetEntityObject<MJScheduledJobEntity>('MJ: Scheduled Jobs', user);
            const loaded = await job.InnerLoad(CompositeKey.FromID(scheduledJobID));
            if (!loaded) return { Success: false, Message: 'ScheduledJob not found' };

            if (cronExpression) job.CronExpression = cronExpression;
            if (timezone) job.Timezone = timezone;
            if (name) job.Name = name;
            if (cronExpression || timezone) {
                job.NextRunAt = CronExpressionHelper.GetNextRunTime(job.CronExpression, job.Timezone || 'UTC');
            }

            if (!await job.Save()) return { Success: false, Message: 'Failed to update' };
            return { Success: true, Message: 'Updated' };
        } catch (e) {
            LogError(`IntegrationUpdateSchedule error: ${e}`);
            return { Success: false, Message: this.formatError(e) };
        }
    }

    @Mutation(() => MutationResultOutput)
    async IntegrationToggleSchedule(
        @Arg("scheduledJobID") scheduledJobID: string,
        @Arg("enabled", () => Boolean) enabled: boolean,
        @Ctx() ctx: AppContext
    ): Promise<MutationResultOutput> {
        try {
            this.getAuthenticatedUser(ctx); // verify caller is authenticated
            const sysUser = this.getSystemUser();
            const md = GetReadWriteProvider(ctx.providers, { allowFallbackToReadOnly: true }) as unknown as IMetadataProvider;
            const job = await md.GetEntityObject<MJScheduledJobEntity>('MJ: Scheduled Jobs', sysUser);
            const loaded = await job.InnerLoad(CompositeKey.FromID(scheduledJobID));
            if (!loaded) return { Success: false, Message: 'ScheduledJob not found' };
            job.Status = enabled ? 'Active' : 'Paused';
            if (!await job.Save()) {
                const err = job.LatestResult?.Message || 'Unknown error';
                return { Success: false, Message: `Failed to toggle: ${err}` };
            }
            return { Success: true, Message: enabled ? 'Activated' : 'Paused' };
        } catch (e) {
            LogError(`IntegrationToggleSchedule error: ${e}`);
            return { Success: false, Message: this.formatError(e) };
        }
    }

    @Mutation(() => MutationResultOutput)
    async IntegrationDeleteSchedule(
        @Arg("scheduledJobID") scheduledJobID: string,
        @Arg("companyIntegrationID", { nullable: true }) companyIntegrationID: string,
        @Ctx() ctx: AppContext
    ): Promise<MutationResultOutput> {
        try {
            this.getAuthenticatedUser(ctx); // verify caller is authenticated
            const sysUser = this.getSystemUser(); // use system user for delete operations
            const md = GetReadWriteProvider(ctx.providers, { allowFallbackToReadOnly: true }) as unknown as IMetadataProvider;

            // Unlink from CI if provided
            if (companyIntegrationID) {
                const ci = await md.GetEntityObject<MJCompanyIntegrationEntity>('MJ: Company Integrations', sysUser);
                const ciLoaded = await ci.InnerLoad(CompositeKey.FromID(companyIntegrationID));
                if (ciLoaded) {
                    ci.ScheduleEnabled = false;
                    ci.CronExpression = null;
                    await ci.Save();
                }
            }

            const rv = new RunView();

            // Clear ScheduledJobID on any CompanyIntegration that references this job
            const ciResult = await rv.RunView<MJCompanyIntegrationEntity>({
                EntityName: 'MJ: Company Integrations',
                ExtraFilter: `ScheduledJobID='${sqlUuid(scheduledJobID, 'scheduledJobID')}'`,
                ResultType: 'entity_object',
            }, sysUser);
            if (ciResult.Success) {
                for (const refCI of ciResult.Results) {
                    refCI.ScheduledJobID = null;
                    refCI.ScheduleEnabled = false;
                    refCI.CronExpression = null;
                    await refCI.Save();
                }
            }

            // Null out ScheduledJobRunID on CompanyIntegrationRuns that reference this job's runs
            const jobRunsResult = await rv.RunView<MJScheduledJobRunEntity>({
                EntityName: 'MJ: Scheduled Job Runs',
                ExtraFilter: `ScheduledJobID='${sqlUuid(scheduledJobID, 'scheduledJobID')}'`,
                ResultType: 'entity_object',
            }, sysUser);
            if (jobRunsResult.Success) {
                for (const jr of jobRunsResult.Results) {
                    // Find CompanyIntegrationRuns referencing this job run and null the FK
                    const ciRunsResult = await rv.RunView<MJCompanyIntegrationRunEntity>({
                        EntityName: 'MJ: Company Integration Runs',
                        ExtraFilter: `ScheduledJobRunID='${jr.ID}'`,
                        ResultType: 'entity_object',
                    }, sysUser);
                    if (ciRunsResult.Success) {
                        for (const ciRun of ciRunsResult.Results) {
                            ciRun.ScheduledJobRunID = null;
                            await ciRun.Save();
                        }
                    }
                }
            }

            // Now delete job runs + job in a transaction
            const tg = await md.CreateTransactionGroup();
            if (jobRunsResult.Success) {
                for (const run of jobRunsResult.Results) {
                    run.TransactionGroup = tg;
                    await run.Delete();
                }
            }

            const job = await md.GetEntityObject<MJScheduledJobEntity>('MJ: Scheduled Jobs', sysUser);
            const loaded = await job.InnerLoad(CompositeKey.FromID(scheduledJobID));
            if (!loaded) return { Success: false, Message: 'ScheduledJob not found' };
            job.TransactionGroup = tg;
            await job.Delete();
            const deleted = await tg.Submit();
            if (!deleted) {
                const err = job.LatestResult?.Message || 'Unknown error';
                return { Success: false, Message: `Failed to delete: ${err}` };
            }
            return { Success: true, Message: `Deleted (${jobRunsResult.Results?.length ?? 0} runs removed)` };
        } catch (e) {
            LogError(`IntegrationDeleteSchedule error: ${e}`);
            return { Success: false, Message: this.formatError(e) };
        }
    }

    @Query(() => ListSchedulesOutput)
    async IntegrationListSchedules(
        @Arg("companyIntegrationID") companyIntegrationID: string,
        @Ctx() ctx: AppContext
    ): Promise<ListSchedulesOutput> {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const rv = new RunView();
            const result = await rv.RunView<{ ID: string; Name: string; Status: string; CronExpression: string; Timezone: string; NextRunAt: string; LastRunAt: string; RunCount: number; SuccessCount: number; FailureCount: number }>({
                EntityName: 'MJ: Scheduled Jobs',
                ExtraFilter: `Configuration LIKE '%"CompanyIntegrationID":"${sqlUuid(companyIntegrationID, 'companyIntegrationID')}"%'`,
                OrderBy: '__mj_CreatedAt DESC',
                ResultType: 'simple',
                Fields: ['ID', 'Name', 'Status', 'CronExpression', 'Timezone', 'NextRunAt', 'LastRunAt', 'RunCount', 'SuccessCount', 'FailureCount']
            }, user);

            if (!result.Success) return { Success: false, Message: result.ErrorMessage || 'Query failed' };
            return {
                Success: true,
                Message: `${result.Results.length} schedule(s)`,
                Schedules: result.Results.map(r => ({
                    ID: r.ID,
                    Name: r.Name,
                    Status: r.Status,
                    CronExpression: r.CronExpression,
                    Timezone: r.Timezone,
                    NextRunAt: r.NextRunAt ?? undefined,
                    LastRunAt: r.LastRunAt ?? undefined,
                    RunCount: r.RunCount,
                    SuccessCount: r.SuccessCount,
                    FailureCount: r.FailureCount,
                }))
            };
        } catch (e) {
            LogError(`IntegrationListSchedules error: ${e}`);
            return { Success: false, Message: this.formatError(e) };
        }
    }

    // ── ENTITY MAP MANAGEMENT ──────────────────────────────────────────

    @Query(() => ListEntityMapsOutput)
    async IntegrationListEntityMaps(
        @Arg("companyIntegrationID") companyIntegrationID: string,
        @Ctx() ctx: AppContext
    ): Promise<ListEntityMapsOutput> {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const rv = new RunView();
            const result = await rv.RunView<EntityMapSummaryOutput>({
                EntityName: 'MJ: Company Integration Entity Maps',
                ExtraFilter: `CompanyIntegrationID='${sqlUuid(companyIntegrationID, 'companyIntegrationID')}'`,
                OrderBy: 'Priority ASC',
                ResultType: 'simple',
                Fields: ['ID', 'EntityID', 'Entity', 'ExternalObjectName', 'SyncDirection', 'Priority', 'Status', 'Configuration'],
                BypassCache: true, // operational list must reflect COMMITTED state (wizard/lifecycle act on it)
            }, user);

            if (!result.Success) return { Success: false, Message: result.ErrorMessage || 'Query failed' };
            return {
                Success: true,
                Message: `${result.Results.length} entity maps`,
                EntityMaps: result.Results
            };
        } catch (e) {
            LogError(`IntegrationListEntityMaps error: ${e}`);
            return { Success: false, Message: this.formatError(e) };
        }
    }

    @Query(() => ListFieldMapsOutput)
    async IntegrationListFieldMaps(
        @Arg("entityMapID") entityMapID: string,
        @Ctx() ctx: AppContext
    ): Promise<ListFieldMapsOutput> {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const rv = new RunView();
            const result = await rv.RunView<FieldMapSummaryOutput>({
                EntityName: 'MJ: Company Integration Field Maps',
                ExtraFilter: `EntityMapID='${sqlUuid(entityMapID, 'entityMapID')}'`,
                OrderBy: 'SourceFieldName',
                ResultType: 'simple',
                BypassCache: true, // operational list must reflect COMMITTED state
                Fields: ['ID', 'EntityMapID', 'SourceFieldName', 'DestinationFieldName', 'Status']
            }, user);

            if (!result.Success) return { Success: false, Message: result.ErrorMessage || 'Query failed' };
            return {
                Success: true,
                Message: `${result.Results.length} field maps`,
                FieldMaps: result.Results
            };
        } catch (e) {
            LogError(`IntegrationListFieldMaps error: ${e}`);
            return { Success: false, Message: this.formatError(e) };
        }
    }

    @Mutation(() => MutationResultOutput)
    async IntegrationUpdateEntityMaps(
        @Arg("updates", () => [EntityMapUpdateInput]) updates: EntityMapUpdateInput[],
        @Ctx() ctx: AppContext
    ): Promise<MutationResultOutput> {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const md = GetReadWriteProvider(ctx.providers, { allowFallbackToReadOnly: true }) as unknown as IMetadataProvider;
            const errors: string[] = [];

            for (const update of updates) {
                const em = await md.GetEntityObject<MJCompanyIntegrationEntityMapEntity>('MJ: Company Integration Entity Maps', user);
                const loaded = await em.InnerLoad(CompositeKey.FromID(update.EntityMapID));
                if (!loaded) { errors.push(`${update.EntityMapID}: not found`); continue; }

                if (update.SyncDirection != null) {
                    if (!isValidSyncDirection(update.SyncDirection)) {
                        errors.push(`${update.EntityMapID}: invalid SyncDirection "${update.SyncDirection}"`);
                        continue;
                    }
                    em.SyncDirection = update.SyncDirection;
                }
                if (update.Priority != null) em.Priority = update.Priority;
                if (update.Configuration != null) em.Configuration = update.Configuration;
                if (update.Status != null) {
                    if (!isValidEntityMapStatus(update.Status)) {
                        errors.push(`${update.EntityMapID}: invalid Status "${update.Status}"`);
                        continue;
                    }
                    em.Status = update.Status;
                }

                if (!await em.Save()) errors.push(`${update.EntityMapID}: failed to save — ${em.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }

            if (errors.length > 0) return { Success: false, Message: `Errors: ${errors.join('; ')}` };
            return { Success: true, Message: `Updated ${updates.length} entity maps` };
        } catch (e) {
            LogError(`IntegrationUpdateEntityMaps error: ${e}`);
            return { Success: false, Message: this.formatError(e) };
        }
    }

    @Mutation(() => MutationResultOutput)
    async IntegrationDeleteEntityMaps(
        @Arg("entityMapIDs", () => [String]) entityMapIDs: string[],
        @Ctx() ctx: AppContext
    ): Promise<MutationResultOutput> {
        try {
            this.getAuthenticatedUser(ctx);
            const sysUser = this.getSystemUser();
            const md = GetReadWriteProvider(ctx.providers, { allowFallbackToReadOnly: true }) as unknown as IMetadataProvider;
            const rv = new RunView();
            const tg = await md.CreateTransactionGroup();
            const errors: string[] = [];

            for (const entityMapID of entityMapIDs) {
                const em = await md.GetEntityObject<MJCompanyIntegrationEntityMapEntity>('MJ: Company Integration Entity Maps', sysUser);
                const loaded = await em.InnerLoad(CompositeKey.FromID(entityMapID));
                if (!loaded) { errors.push(`${entityMapID}: not found`); continue; }

                // Delete field maps
                const fmResult = await rv.RunView<MJCompanyIntegrationFieldMapEntity>({
                    EntityName: 'MJ: Company Integration Field Maps',
                    ExtraFilter: `EntityMapID='${sqlUuid(entityMapID, 'entityMapID')}'`,
                    ResultType: 'entity_object'
                }, sysUser);
                if (fmResult.Success) {
                    for (const fm of fmResult.Results) { fm.TransactionGroup = tg; await fm.Delete(); }
                }

                // Delete watermarks
                const wmResult = await rv.RunView<MJCompanyIntegrationSyncWatermarkEntity>({
                    EntityName: 'MJ: Company Integration Sync Watermarks',
                    ExtraFilter: `EntityMapID='${sqlUuid(entityMapID, 'entityMapID')}'`,
                    ResultType: 'entity_object'
                }, sysUser);
                if (wmResult.Success) {
                    for (const wm of wmResult.Results) { wm.TransactionGroup = tg; await wm.Delete(); }
                }

                // Delete record maps for THIS entity only (filter by CI + EntityID)
                const rmResult = await rv.RunView<MJCompanyIntegrationRecordMapEntity>({
                    EntityName: 'MJ: Company Integration Record Maps',
                    ExtraFilter: `CompanyIntegrationID='${em.CompanyIntegrationID}' AND EntityID='${em.EntityID}'`,
                    ResultType: 'entity_object'
                }, sysUser);
                if (rmResult.Success) {
                    for (const rm of rmResult.Results) { rm.TransactionGroup = tg; await rm.Delete(); }
                }

                em.TransactionGroup = tg;
                await em.Delete();
            }

            const submitted = await tg.Submit();
            if (!submitted) return { Success: false, Message: 'Transaction failed — all deletes rolled back' };
            if (errors.length > 0) return { Success: false, Message: `Partial: ${errors.join('; ')}` };
            return { Success: true, Message: `Deleted ${entityMapIDs.length} entity maps (with field maps, watermarks, record maps)` };
        } catch (e) {
            LogError(`IntegrationDeleteEntityMaps error: ${e}`);
            return { Success: false, Message: this.formatError(e) };
        }
    }

    // ── OPERATION PROGRESS (polling) ──────────────────────────────────

    @Query(() => OperationProgressOutput)
    async IntegrationGetRSUProgress(
        @Ctx() ctx: AppContext
    ): Promise<OperationProgressOutput> {
        try {
            this.getAuthenticatedUser(ctx);
            const rsm = RuntimeSchemaManager.Instance;
            const rsuStatus = rsm.GetStatus();
            if (rsuStatus.Running) {
                return {
                    Success: true,
                    Message: 'RSU pipeline in progress',
                    OperationType: 'rsu',
                    IsRunning: true,
                    RSURunning: true,
                    // U11 — determinate "step N of M: <name>" instead of an indeterminate spinner
                    RSUStep: rsuStatus.CurrentStepName ?? rsuStatus.LastRunResult ?? 'running',
                    RSUStepIndex: rsuStatus.CurrentStepIndex ?? undefined,
                    RSUStepTotal: rsuStatus.StepTotal ?? undefined,
                    StartedAt: rsuStatus.LastRunAt?.toISOString(),
                    ElapsedMs: rsuStatus.LastRunAt ? Date.now() - rsuStatus.LastRunAt.getTime() : undefined,
                };
            }
            return { Success: true, Message: 'No RSU pipeline running', OperationType: 'none', IsRunning: false };
        } catch (e) {
            return { Success: false, Message: this.formatError(e) };
        }
    }

    @Query(() => OperationProgressOutput)
    async IntegrationGetSyncProgress(
        @Arg("companyIntegrationID") companyIntegrationID: string,
        @Ctx() ctx: AppContext
    ): Promise<OperationProgressOutput> {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const provider = GetReadOnlyProvider(ctx.providers, { allowFallbackToReadWrite: true }) as unknown as IMetadataProvider;
            // DB-backed progress (durable runs): reads ProgressJSON from the live run row, so
            // progress is visible from ANY process — not just the one executing the sync.
            const syncProgress = await IntegrationEngine.GetSyncProgressAsync(companyIntegrationID, user, provider);
            if (syncProgress) {
                const statusLabel = syncProgress.Status === 'Queued' ? 'Sync queued' : 'Sync in progress';
                return {
                    Success: true,
                    Message: `${statusLabel} (${syncProgress.TriggerType})`,
                    OperationType: 'sync',
                    IsRunning: true,
                    RunID: syncProgress.RunID,
                    Status: syncProgress.Status,
                    CurrentEntity: syncProgress.CurrentEntity,
                    EntityMapsTotal: syncProgress.EntityMapsTotal,
                    EntityMapsCompleted: syncProgress.EntityMapsCompleted,
                    RecordsProcessed: syncProgress.RecordsProcessed,
                    RecordsCreated: syncProgress.RecordsCreated,
                    RecordsUpdated: syncProgress.RecordsUpdated,
                    RecordsDeleted: syncProgress.RecordsDeleted,
                    RecordsErrored: syncProgress.RecordsErrored,
                    RecordsSkipped: syncProgress.RecordsSkipped,
                    Maps: syncProgress.Maps,
                    StartedAt: syncProgress.StartedAt.toISOString(),
                    ElapsedMs: Date.now() - syncProgress.StartedAt.getTime(),
                };
            }
            return { Success: true, Message: 'No sync running for this connector', OperationType: 'none', IsRunning: false };
        } catch (e) {
            return { Success: false, Message: this.formatError(e) };
        }
    }

    // ── STATUS & HISTORY (not polling — for page loads) ─────────────────

    @Query(() => IntegrationStatusOutput)
    async IntegrationGetStatus(
        @Arg("companyIntegrationID") companyIntegrationID: string,
        @Ctx() ctx: AppContext
    ): Promise<IntegrationStatusOutput> {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const md = GetReadOnlyProvider(ctx.providers, { allowFallbackToReadWrite: true }) as unknown as IMetadataProvider;
            const ci = await md.GetEntityObject<MJCompanyIntegrationEntity>('MJ: Company Integrations', user);
            const loaded = await ci.InnerLoad(CompositeKey.FromID(companyIntegrationID));
            if (!loaded) return { Success: false, Message: 'Not found' };

            const rv = new RunView();
            const [mapsResult, runsResult] = await rv.RunViews([
                {
                    EntityName: 'MJ: Company Integration Entity Maps',
                    ExtraFilter: `CompanyIntegrationID='${sqlUuid(companyIntegrationID, 'companyIntegrationID')}'`,
                    ResultType: 'simple',
                    Fields: ['ID', 'Status'],
                    // Status must reflect the live state immediately after a deselect/reselect
                    // (UpdateEntityMaps). Bypass the server RunView cache so ActiveEntityMaps never
                    // reports a stale count right after a map's Status is toggled.
                    BypassCache: true
                },
                {
                    EntityName: 'MJ: Company Integration Runs',
                    ExtraFilter: `CompanyIntegrationID='${sqlUuid(companyIntegrationID, 'companyIntegrationID')}'`,
                    OrderBy: 'StartedAt DESC',
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                    Fields: ['ID', 'Status', 'StartedAt', 'EndedAt', 'TotalRecords'],
                    BypassCache: true
                }
            ], user);

            const maps = mapsResult.Success ? mapsResult.Results as Array<{ ID: string; Status: string }> : [];
            const lastRun = runsResult.Success && runsResult.Results.length > 0
                ? runsResult.Results[0] as { ID: string; Status: string; StartedAt: string; EndedAt: string; TotalRecords: number }
                : null;

            // RSU pipeline state
            const rsuStatus = RuntimeSchemaManager.Instance.GetStatus();

            return {
                Success: true,
                Message: 'OK',
                IsActive: ci.IsActive ?? false,
                IntegrationName: ci.Integration,
                CompanyIntegrationID: companyIntegrationID,
                TotalEntityMaps: maps.length,
                ActiveEntityMaps: maps.filter(m => m.Status === 'Active').length,
                LastRunStatus: lastRun?.Status,
                LastRunStartedAt: lastRun?.StartedAt,
                LastRunEndedAt: lastRun?.EndedAt,
                ScheduleEnabled: ci.ScheduleEnabled,
                RSUEnabled: rsuStatus.Enabled,
                RSURunning: rsuStatus.Running,
                RSUOutOfSync: rsuStatus.OutOfSync,
                RSULastRunAt: rsuStatus.LastRunAt?.toISOString(),
                RSULastRunResult: rsuStatus.LastRunResult,
            };
        } catch (e) {
            LogError(`IntegrationGetStatus error: ${e}`);
            return { Success: false, Message: this.formatError(e) };
        }
    }

    /**
     * Paged run history, newest first.
     *
     * plan.md: "history must show a paginated list with all runs (25 per page) in the history, it
     * should not shwo just aprt of it". Both surfaces used to fake paging by re-fetching with a
     * DOUBLED limit and slicing client-side, which cannot reach past the cap and re-transfers
     * everything already shown.
     *
     * `offset` maps to RunView's StartRow. TotalKnown comes from a separate count so a pager can
     * size itself without fetching every row.
     */
    /**
     * Everything running for a connection, in one call.
     *
     * plan.md: "In the UI for the integration ... there shouldbe an area that shows thigns that are
     * running actively, this can be syncs, rsu, discovery, etc." and "Let us say i clear browser
     * cache and then i go to that integration page, i should see the same steps i mentioned
     * hapepning there to". Every field here is derived SERVER-side, so a cleared browser sees the
     * same thing — nothing depends on client state.
     *
     * Previously a surface had to fan out to four queries and stitch them, and each got the
     * attribution wrong in its own way. The two rules that fan-out kept breaking are encoded here:
     *
     *  - RSU status from GetStatus is PROCESS-WIDE. It is only attributed to this connection when
     *    an RSU run artifact actually names it; otherwise it is reported Scope='workspace'.
     *  - A ConnectorCreation run is discovery, never a sync. Narrating it as a sync is what made a
     *    first-time setup claim it was syncing records it had not fetched.
     */
    @Query(() => ActiveOperationsOutput)
    async IntegrationGetActiveOperations(
        @Arg("companyIntegrationID") companyIntegrationID: string,
        @Ctx() ctx: AppContext
    ): Promise<ActiveOperationsOutput> {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const authCache = new Map<string, boolean>();
            if (!(await this.userCanReadCompanyIntegration(companyIntegrationID, user, authCache))) {
                return { Success: false, Message: this.notAuthorizedForCompanyIntegrationMessage(companyIntegrationID) };
            }

            const ops: ActiveOperationOutput[] = [];

            // ── the sync, from the DURABLE snapshot so any process can answer ──
            const provider = GetReadOnlyProvider(ctx.providers, { allowFallbackToReadWrite: true }) as unknown as IMetadataProvider;
            const syncProgress = await IntegrationEngine.GetSyncProgressAsync(companyIntegrationID, user, provider);
            if (syncProgress) {
                const syncLabel = syncProgress.Status === 'Queued' ? 'Sync queued' : `Syncing ${syncProgress.CurrentEntity || 'data'}`;
                ops.push({
                    Kind: 'sync',
                    Scope: 'connection',
                    Label: syncLabel,
                    RunID: syncProgress.RunID,
                    StartedAt: syncProgress.StartedAt,
                    StepLabel: syncProgress.CurrentEntity || undefined,
                    StepIndex: syncProgress.EntityMapsCompleted,
                    StepTotal: syncProgress.EntityMapsTotal,
                    RecordsCreated: syncProgress.RecordsCreated,
                    RecordsUpdated: syncProgress.RecordsUpdated,
                    RecordsDeleted: syncProgress.RecordsDeleted,
                    RecordsSkipped: syncProgress.RecordsSkipped,
                    RecordsErrored: syncProgress.RecordsErrored,
                    Cancellable: true,
                });
            }

            // ── in-flight run artifacts for THIS connection ──
            const reader = new IntegrationProgressReader();
            const inFlight = await reader.ListRuns({ companyIntegrationID, inFlightOnly: true }, 25);
            let rsuNamesThisConnection = false;
            for (const snap of inFlight) {
                const kind = snap.manifest.runKind;
                // 'SyncRun' is already reported above from the durable snapshot. Everything else
                // that is not RSU is a discovery-shaped run - ConnectorCreation especially, which
                // must NEVER be narrated as a sync: it fetches nothing.
                if (kind === 'SyncRun') continue;
                if (kind === 'RSU') rsuNamesThisConnection = true;
                ops.push({
                    Kind: kind === 'RSU' ? 'rsu' : 'discovery',
                    Scope: 'connection',
                    Label: kind === 'RSU' ? 'Updating your workspace schema' : 'Discovering tables and columns',
                    RunID: snap.manifest.runID,
                    StartedAt: new Date(snap.manifest.startedAt),
                    StepLabel: snap.latestEvent?.message ?? undefined,
                    Cancellable: false,
                });
            }

            // ── RSU reported by the process, when no artifact tied it to this connection ──
            const rsu = RuntimeSchemaManager.Instance.GetStatus();
            if (rsu?.Running && !rsuNamesThisConnection) {
                ops.push({
                    Kind: 'rsu',
                    Scope: 'workspace',
                    Label: 'Your workspace is updating',
                    StepLabel: rsu.CurrentStepName ?? undefined,
                    StepIndex: rsu.CurrentStepIndex ?? undefined,
                    StepTotal: rsu.StepTotal ?? undefined,
                    Cancellable: false,
                });
            }

            const lock = IntegrationEngine.GetMaintenanceLock(companyIntegrationID);
            return {
                Success: true,
                Message: `${ops.length} active operation(s)`,
                Operations: ops,
                MaintenanceLockReason: lock?.Reason,
            };
        } catch (e) {
            LogError(`IntegrationGetActiveOperations error: ${e}`);
            return { Success: false, Message: this.formatError(e) };
        }
    }

    /**
     * What the tenant can see about its own resource headroom.
     *
     * plan.md line 158: "what happens if we run out of storage when we sync, how do we alert the
     * user, OOM (MJC should handle)". The tenant MEASURES - it is the process that fills the heap
     * and the disk - and the control plane decides. Before this there was no measurement at all,
     * so a sync that died of OOM or a full disk did so with no warning ahead of it and no
     * explanation after.
     *
     * Deliberately not authorized per connection: this is a property of the workspace, not of any
     * one connector, and the control plane polls it to decide admission.
     */
    @Query(() => ResourcePressureOutput)
    @RequireSystemUser()
    async IntegrationGetResourcePressure(
        @Ctx() _ctx: AppContext
    ): Promise<ResourcePressureOutput> {
        try {
            let runDirCount: number | null = null;
            try {
                runDirCount = (await new IntegrationProgressReader().ListRuns({}, 100000)).length;
            } catch { /* the artifact dir may not exist yet on a fresh workspace */ }

            const reading = await ReadResourcePressure({ runDirCount });
            const findings = EvaluatePressure(reading);
            const mb = (b: number | null) => (b === null ? undefined : Math.round(b / (1024 * 1024)));
            return {
                Success: true,
                Message: findings.length === 0 ? 'No resource pressure' : findings[0].Message,
                HeapUsedFraction: reading.HeapUsedFraction,
                HeapUsedMB: mb(reading.HeapUsedBytes),
                HeapLimitMB: mb(reading.HeapLimitBytes),
                ResidentMB: mb(reading.ResidentBytes),
                ResidentFraction: reading.ResidentFraction ?? undefined,
                HostMemTotalMB: mb(reading.HostMemTotalBytes),
                HostMemAvailableMB: mb(reading.HostMemAvailableBytes),
                ArtifactDiskFreeMB: mb(reading.ArtifactDiskFreeBytes),
                WorkDirFreeMB: mb(reading.WorkDirFreeBytes),
                ActiveSyncCount: reading.ActiveSyncCount,
                Findings: findings.map(f => ({ Code: f.Code, Message: f.Message })),
            };
        } catch (e) {
            LogError(`IntegrationGetResourcePressure error: ${e}`);
            return { Success: false, Message: this.formatError(e) };
        }
    }

    @Query(() => SyncHistoryOutput)
    async IntegrationGetSyncHistory(
        @Arg("companyIntegrationID") companyIntegrationID: string,
        @Arg("limit", { defaultValue: 25 }) limit: number,
        @Arg("offset", { nullable: true, defaultValue: 0, description: 'Rows to skip. With limit, this is the page.' }) offset: number,
        @Ctx() ctx: AppContext
    ): Promise<SyncHistoryOutput> {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const filter = `CompanyIntegrationID='${sqlUuid(companyIntegrationID, 'companyIntegrationID')}'`;
            const rv = new RunView();
            const result = await rv.RunView<SyncRunSummaryOutput>({
                EntityName: 'MJ: Company Integration Runs',
                ExtraFilter: filter,
                OrderBy: 'StartedAt DESC',
                MaxRows: limit,
                StartRow: Math.max(0, offset ?? 0),
                ResultType: 'simple',
                Fields: ['ID', 'Status', 'StartedAt', 'EndedAt', 'TotalRecords', 'RunByUserID']
            }, user);

            if (!result.Success) return { Success: false, Message: result.ErrorMessage || 'Query failed' };

            // A separate count, not result.TotalRowCount: the row query is capped by MaxRows, so its
            // count reflects the PAGE. A pager needs the whole set.
            let totalKnown: number | undefined;
            const countRes = await new RunView().RunView({
                EntityName: 'MJ: Company Integration Runs',
                ExtraFilter: filter,
                ResultType: 'count_only',
            }, user);
            if (countRes?.Success) totalKnown = countRes.TotalRowCount;

            // Per-entity created / updated / skipped / errored, recovered from each run's artifact.
            // The run ROW carries only TotalRecords, so EntityDetails existed on this type and was
            // never populated — the empty breakdown thing.txt reports. Artifacts are pruned by the
            // retention cap and are node-local, so an old run yields nothing; that is left ABSENT
            // rather than zeroed, so the UI can say "not recorded" instead of claiming zero.
            const reader = new IntegrationProgressReader();
            await Promise.all(result.Results.map(async (run) => {
                try {
                    const outcomes = await reader.EntityOutcomes(run.ID);
                    if (outcomes.length > 0) run.EntityDetails = outcomes;
                } catch { /* a missing or pruned artifact is not an error */ }
            }));

            const start = Math.max(0, offset ?? 0);
            return {
                Success: true,
                Message: `${result.Results.length} runs`,
                Runs: result.Results,
                TotalKnown: totalKnown,
                HasMore: totalKnown === undefined
                    ? result.Results.length === limit
                    : start + result.Results.length < totalKnown,
            };
        } catch (e) {
            LogError(`IntegrationGetSyncHistory error: ${e}`);
            return { Success: false, Message: this.formatError(e) };
        }
    }

    // ── STRUCTURED RUN ARTIFACTS (durable, growing JSONL streams) ────────

    /**
     * Lists integration runs (sync, connector-creation, RSU, discovery, …) from the
     * durable progress-artifact store, newest-first. Use this to render run history
     * with live status for a multi-tenant control surface. Optionally scope to a
     * single connector and/or run kind, or to only in-flight runs.
     */
    @Query(() => IntegrationListRunsOutput)
    async IntegrationListRuns(
        @Ctx() ctx: AppContext,
        @Arg("companyIntegrationID", { nullable: true }) companyIntegrationID?: string,
        @Arg("runKind", { nullable: true }) runKind?: string,
        @Arg("inFlightOnly", { nullable: true }) inFlightOnly?: boolean,
        @Arg("limit", { defaultValue: 50 }) limit?: number,
        @Arg("offset", { nullable: true, defaultValue: 0, description: 'Runs to skip in the underlying store. Use NextOffset from the previous page.' }) offset?: number,
    ): Promise<IntegrationListRunsOutput> {
        try {
            const user = this.getAuthenticatedUser(ctx);

            // When a specific connector is requested, authorize it up front so an
            // unauthorized caller gets a clear denial rather than an empty list.
            const authCache = new Map<string, boolean>();
            if (companyIntegrationID) {
                const authorized = await this.userCanReadCompanyIntegration(companyIntegrationID, user, authCache);
                if (!authorized) {
                    return { Success: false, Message: this.notAuthorizedForCompanyIntegrationMessage(companyIntegrationID) };
                }
            }

            const reader = new IntegrationProgressReader();
            const want = limit ?? 50;
            const filter = {
                companyIntegrationID,
                runKind: runKind as IntegrationRunKind | undefined,
                inFlightOnly: inFlightOnly ?? false,
            };

            // AUTHORIZE-THEN-PAGE. Authorization happens after the store returns, so a page can
            // come back short because the caller could not read some of it — not because the store
            // ran out. Returning that short page as if it were the end is what made "load older
            // runs" stop early. So refill from the next offset until the page is full or the store
            // is genuinely exhausted.
            //
            // The refill is BOUNDED: an unauthorized caller would otherwise walk the entire store
            // one page at a time on a single request.
            const MAX_REFILLS = 5;
            let cursor = Math.max(0, offset ?? 0);
            let exhausted = false;
            const authorizedSnaps: IntegrationRunSnapshot[] = [];
            for (let round = 0; round <= MAX_REFILLS && authorizedSnaps.length < want; round++) {
                const batch = await reader.ListRuns(filter, want, cursor);
                if (batch.length === 0) { exhausted = true; break; }
                cursor += batch.length;
                if (batch.length < want) exhausted = true;
                const ok = await this.filterAuthorizedRuns(batch, user, authCache);
                authorizedSnaps.push(...ok);
                if (exhausted) break;
            }
            const page = authorizedSnaps.slice(0, want);
            const hasMore = !exhausted || authorizedSnaps.length > want;
            return {
                Success: true,
                Message: `${page.length} run(s)`,
                Runs: page.map(s => this.toRunSummaryArtifact(s)),
                NextOffset: hasMore ? cursor : undefined,
                HasMore: hasMore,
            };
        } catch (e) {
            LogError(`IntegrationListRuns error: ${e}`);
            return { Success: false, Message: this.formatError(e) };
        }
    }

    /** Returns only the run snapshots the caller is authorized to read. */
    private async filterAuthorizedRuns(
        snaps: IntegrationRunSnapshot[],
        user: UserInfo,
        authCache: Map<string, boolean>
    ): Promise<IntegrationRunSnapshot[]> {
        const authorized: IntegrationRunSnapshot[] = [];
        for (const snap of snaps) {
            if (await this.userCanReadRunArtifact(snap, user, authCache)) {
                authorized.push(snap);
            }
        }
        return authorized;
    }

    /**
     * Returns the summary of a single run (manifest + terminal result + latest counts).
     * Pair with IntegrationTailRunEvents to read the full event stream.
     */
    @Query(() => IntegrationRunDetailOutput)
    async IntegrationGetRun(
        @Arg("runID") runID: string,
        @Ctx() ctx: AppContext,
    ): Promise<IntegrationRunDetailOutput> {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const reader = new IntegrationProgressReader();
            const snap = await reader.GetRun(runID);
            if (!snap) return { Success: false, Message: `Run '${runID}' not found` };

            const auth = await this.authorizeRunArtifact(snap, user, new Map<string, boolean>());
            if (!auth.Authorized) {
                return {
                    Success: false,
                    Message: this.notAuthorizedForRunMessage(runID, auth.DeniedCompanyIntegrationID),
                };
            }

            return {
                Success: true,
                Message: 'OK',
                Run: this.toRunSummaryArtifact(snap),
                Errors: snap.result?.errors?.map(er => er.stage ? `[${er.stage}] ${er.message}` : er.message),
            };
        } catch (e) {
            LogError(`IntegrationGetRun error: ${e}`);
            return { Success: false, Message: this.formatError(e) };
        }
    }

    /**
     * Tails a run's structured event stream from a given sequence number. The stream
     * grows over the life of the run, so a client polls with the last LatestSeq it
     * saw to fetch only the new events. IsInFlight=false signals the run is terminal
     * and polling can stop.
     */
    @Query(() => IntegrationRunEventsOutput)
    async IntegrationTailRunEvents(
        @Arg("runID") runID: string,
        @Ctx() ctx: AppContext,
        @Arg("sinceSeq", { defaultValue: 0 }) sinceSeq?: number,
    ): Promise<IntegrationRunEventsOutput> {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const reader = new IntegrationProgressReader();
            const snap = await reader.GetRun(runID);
            if (!snap) return { Success: false, Message: `Run '${runID}' not found`, LatestSeq: sinceSeq ?? 0, IsInFlight: false };

            const auth = await this.authorizeRunArtifact(snap, user, new Map<string, boolean>());
            if (!auth.Authorized) {
                return {
                    Success: false,
                    Message: this.notAuthorizedForRunMessage(runID, auth.DeniedCompanyIntegrationID),
                    LatestSeq: sinceSeq ?? 0,
                    IsInFlight: false,
                };
            }

            const events = await reader.Tail(runID, sinceSeq ?? 0);
            const latestSeq = events.length > 0 ? events[events.length - 1].seq : (sinceSeq ?? 0);
            return {
                Success: true,
                Message: `${events.length} event(s)`,
                Events: events.map(ev => ({
                    Ts: ev.ts,
                    Seq: ev.seq,
                    EventType: ev.eventType,
                    Level: ev.level,
                    Stage: ev.stage,
                    Message: ev.message,
                    Counts: this.toCountsOutput(ev.counts),
                    DataJSON: ev.data ? JSON.stringify(ev.data) : undefined,
                    ResumableStateJSON: ev.resumableState ? JSON.stringify(ev.resumableState) : undefined,
                })),
                LatestSeq: latestSeq,
                IsInFlight: snap.isInFlight,
            };
        } catch (e) {
            LogError(`IntegrationTailRunEvents error: ${e}`);
            return { Success: false, Message: this.formatError(e), LatestSeq: sinceSeq ?? 0, IsInFlight: false };
        }
    }

    /** Maps a reader snapshot to the GraphQL summary shape. */
    private toRunSummaryArtifact(s: IntegrationRunSnapshot): IntegrationRunSummaryArtifactOutput {
        return {
            RunID: s.manifest.runID,
            RunKind: s.manifest.runKind,
            IntegrationID: s.manifest.integrationID,
            CompanyIntegrationID: s.manifest.companyIntegrationID,
            CompanyIntegrationIDs: s.manifest.companyIntegrationIDs,
            ObjectName: s.manifest.objectName,
            TriggerType: s.manifest.triggerType,
            StartedAt: s.manifest.startedAt,
            IsInFlight: s.isInFlight,
            EventCount: s.eventCount,
            Success: s.result?.success,
            ExitReason: s.result?.exitReason,
            CompletedAt: s.result?.completedAt,
            DurationMs: s.result?.durationMs,
            LatestEventType: s.latestEvent?.eventType,
            LatestMessage: s.latestEvent?.message,
            Counts: this.toCountsOutput(s.counts),
            WarningCount: s.warningCount,
            Warnings: s.warnings?.map(w => `[${w.code}] ${w.stage}: ${w.message}`),
        };
    }

    /** Maps the reader's lowercase counts shape to the PascalCase GraphQL output. */
    private toCountsOutput(c?: { processed?: number; succeeded?: number; failed?: number; skipped?: number; totalKnown?: number }): IntegrationRunCountsOutput | undefined {
        if (!c) return undefined;
        return {
            Processed: c.processed,
            Succeeded: c.succeeded,
            Failed: c.failed,
            Skipped: c.skipped,
            TotalKnown: c.totalKnown,
        };
    }

    // ── CONNECTOR CAPABILITIES ──────────────────────────────────────────

    /**
     * Returns the settings the connector bound to a CompanyIntegration declares in its
     * `SettingsSchema` — key, label, group, type, default, bounds and tier — so a client can
     * render the connection's settings form without knowing the connector. A connector that
     * declares none returns an empty list.
     */
    @Query(() => ConnectorSettingsSchemaOutput)
    async IntegrationGetConnectorSettingsSchema(
        @Arg("companyIntegrationID") companyIntegrationID: string,
        @Ctx() ctx: AppContext
    ): Promise<ConnectorSettingsSchemaOutput> {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const provider = GetReadOnlyProvider(ctx.providers, { allowFallbackToReadWrite: true }) as unknown as IMetadataProvider;
            const { connector } = await this.resolveConnector(companyIntegrationID, user, provider);
            const schema = connector.SettingsSchema ?? [];
            return {
                Success: true,
                Message: `${schema.length} setting(s)`,
                Settings: schema.map(s => ({
                    Key: s.Key,
                    Label: s.Label,
                    Group: s.Group,
                    Type: s.Type,
                    Options: s.Options,
                    // Serialized because the value is genuinely polymorphic per setting and a
                    // typed union here would be a schema change every time one is added. The
                    // renderer already knows the Type, so it knows how to read this.
                    DefaultJSON: s.Default === undefined ? undefined : JSON.stringify(s.Default),
                    Min: s.Min,
                    Max: s.Max,
                    Tier: s.Tier,
                    AppliesTo: s.AppliesTo,
                    Description: s.Description,
                    Sensitive: s.Sensitive,
                })),
            };
        } catch (e) {
            LogError(`IntegrationGetConnectorSettingsSchema error: ${e}`);
            return { Success: false, Message: this.formatError(e), Settings: [] };
        }
    }

    /**
     * Returns the CRUD capability flags for the connector bound to a CompanyIntegration.
     * Use this to determine which operations (Create/Update/Delete/Search) are supported
     * before attempting point-action calls.
     */
    @Query(() => ConnectorCapabilitiesOutput)
    async IntegrationGetConnectorCapabilities(
        @Arg("companyIntegrationID") companyIntegrationID: string,
        @Ctx() ctx: AppContext
    ): Promise<ConnectorCapabilitiesOutput> {
        return WithCatalogScope(companyIntegrationID, async () => {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const provider = GetReadOnlyProvider(ctx.providers, { allowFallbackToReadWrite: true }) as unknown as IMetadataProvider;
            const { connector } = await this.resolveConnector(companyIntegrationID, user, provider);

            return {
                Success: true,
                Message: 'OK',
                SupportsGet: connector.SupportsGet,
                SupportsCreate: connector.SupportsCreate,
                SupportsUpdate: connector.SupportsUpdate,
                SupportsDelete: connector.SupportsDelete,
                SupportsSearch: connector.SupportsSearch,
            };
        } catch (e) {
            LogError(`IntegrationGetConnectorCapabilities error: ${e}`);
            return { Success: false, Message: this.formatError(e) };
        }
        });
    }

    // ── APPLY ALL BATCH ─────────────────────────────────────────────────

    /**
     * Batch "Apply All" for multiple connectors in a single RSU pipeline run.
     * For each connector: introspect → build schema → collect RSU input.
     * Then run ONE pipeline batch for all connectors.
     * Post-pipeline: create entity/field maps and start sync for each success.
     */
    @Mutation(() => ApplyAllBatchOutput)
    @RequireSystemUser()
    async IntegrationApplyAllBatch(
        @Arg("input") input: ApplyAllBatchInput,
        @Arg("platform", { defaultValue: "sqlserver" }) platform: string,
        @Arg("skipGitCommit", { defaultValue: false }) skipGitCommit: boolean,
        @Arg("skipRestart", { defaultValue: false }) skipRestart: boolean,
        @Ctx() ctx: AppContext
    ): Promise<ApplyAllBatchOutput> {
        try {
            const user = this.getAuthenticatedUser(ctx);
            const provider = GetReadWriteProvider(ctx.providers, { allowFallbackToReadOnly: true }) as unknown as IMetadataProvider;
            const validatedPlatform = this.validatePlatform(platform);

            await this.refreshIntegrationCatalogCaches(user, provider);

            // Phase 1: Build schema for each connector in parallel
            const buildResults = await Promise.allSettled(
                // One catalog scope per connection — the innermost wins, so each build resolves its own.
                input.Connectors.map((connInput) => WithCatalogScope(connInput.CompanyIntegrationID, async () => {
                    const { connector, companyIntegration } = await this.resolveConnector(connInput.CompanyIntegrationID, user, provider);
                    const schemaName = this.deriveSchemaName(companyIntegration);
                    console.log(
                        `[IntegrationApplyAllBatch] connector=${companyIntegration.Integration} ` +
                        `received ${connInput.SourceObjects.length} selections: ` +
                        connInput.SourceObjects.map(so =>
                            `{id=${so.SourceObjectID ?? '∅'}, name=${so.SourceObjectName ?? '∅'}}`
                        ).slice(0, 30).join(', ') +
                        (connInput.SourceObjects.length > 30 ? `, ... (+${connInput.SourceObjects.length - 30} more)` : '')
                    );

                    // Branch: Salesforce's full-catalog picker sends SourceObjectName
                    // for freshly-discovered objects and uses the filtered describe
                    // path to avoid a ~70s global describe on every apply. Other
                    // connectors (HubSpot, YourMembership, etc.) retain the legacy
                    // ID-only flow that describes and persists the entire schema.
                    const useFilteredFlow = this.shouldUseFilteredIntrospection(connector, connInput.SourceObjects);

                    let sourceSchema: SourceSchemaInfo;
                    let resolvedNames: string[];
                    const fieldsByName = new Map<string, string[] | null | undefined>();

                    if (useFilteredFlow) {
                        // Salesforce path — describe only selected objects, persist only those
                        const selectionPlan = await this.resolveSelectionPlan(connInput.SourceObjects, user);
                        const selectionNames = selectionPlan.map(p => p.Name);
                        if (selectionNames.length === 0) {
                            throw new Error('No source objects selected — every SourceObject must have either SourceObjectID or SourceObjectName set');
                        }

                        sourceSchema = await (connector.IntrospectSchema.bind(connector) as
                            (ci: unknown, u: unknown, opts: { ObjectNames?: string[] }) => Promise<SourceSchemaInfo>)(
                                companyIntegration, user, { ObjectNames: selectionNames }
                            );

                        try {
                            const persistResult = await IntegrationSchemaSync.PersistDiscoveredSchema({
                                IntegrationID: companyIntegration.IntegrationID,
                                SourceSchema: sourceSchema,
                                ContextUser: user,
                            });
                            console.log(
                                `[IntegrationApplyAllBatch] Persisted describe for ${companyIntegration.Integration} (${selectionNames.length} selected): ` +
                                `${persistResult.ObjectsCreated} new, ${persistResult.FieldsCreated} new fields, ` +
                                `${persistResult.ObjectsUpdated} updated, ${persistResult.FieldsUpdated} updated fields`
                            );
                        } catch (persistErr) {
                            LogError(`IntegrationApplyAllBatch: PersistDiscoveredSchema failed for ${companyIntegration.Integration}: ${persistErr}`);
                        }

                        resolvedNames = this.normalizeNamesAgainstSchema(selectionNames, sourceSchema);
                        for (const p of selectionPlan) {
                            fieldsByName.set(p.Name.toLowerCase(), p.Fields);
                        }
                    } else {
                        // Legacy path (HubSpot, YourMembership, Sage Intacct, etc.).
                        //
                        // Phase 0 v5.39.x change: the `MJCompanyIntegrationEntityServer.Save()`
                        // hook already ran the full discovery + persist pipeline when
                        // the wizard's Finish flipped `IsActive false→true`.  The IO/IOF
                        // rows in `IntegrationEngineBase`'s cache are already fresh.
                        // Calling `connector.IntrospectSchema()` again here just to feed
                        // `SchemaBuilder` doubles the vendor-API roundtrip — on HubSpot
                        // (130 objects, 60+ DiscoverFields probes) that's an extra ~100s
                        // wasted per Apply.  Reconstruct `SourceSchemaInfo` from the
                        // persisted rows instead.
                        //
                        // Persist is also skipped here — the Save hook already did it.
                        sourceSchema = this.buildSourceSchemaFromPersistedRows(
                            companyIntegration.IntegrationID,
                            undefined,
                            undefined,
                            await LoadScopedFieldsForBuild(companyIntegration.IntegrationID, user),
                        );
                        if (sourceSchema.Objects.length === 0) {
                            // Defensive fallback: if the engine cache is empty (hook
                            // didn't run, or this is a direct-API caller that bypasses
                            // the wizard), do a one-time live introspect + persist so
                            // the apply still proceeds.  Rare.
                            LogError(`[IntegrationApplyAllBatch] Persisted IO cache empty for ${companyIntegration.Integration}; falling back to live introspect.`);
                            sourceSchema = await (connector.IntrospectSchema.bind(connector) as
                                (ci: unknown, u: unknown) => Promise<SourceSchemaInfo>)(companyIntegration, user);
                            try {
                                await IntegrationSchemaSync.PersistDiscoveredSchema({
                                    IntegrationID: companyIntegration.IntegrationID,
                                    SourceSchema: sourceSchema,
                                    ContextUser: user,
                                });
                            } catch (persistErr) {
                                LogError(`IntegrationApplyAllBatch: PersistDiscoveredSchema fallback failed for ${companyIntegration.Integration}: ${persistErr}`);
                            }
                        } else {
                            console.log(
                                `[IntegrationApplyAllBatch] Reusing ${sourceSchema.Objects.length} persisted IOs for ${companyIntegration.Integration} ` +
                                `— skipped duplicate IntrospectSchema (Save-hook already discovered).`
                            );
                        }

                        // Resolve names from BOTH ID lookups and direct names.
                        // Direct names skip the IntegrationObject DB roundtrip
                        // since the selection plan already has the API code.
                        const idsOnly = connInput.SourceObjects.map(so => so.SourceObjectID).filter((x): x is string => !!x);
                        const directNames = connInput.SourceObjects.map(so => so.SourceObjectName).filter((x): x is string => !!x);
                        const namesFromIds = idsOnly.length > 0
                            ? await this.resolveSourceObjectNames(idsOnly, undefined, sourceSchema, companyIntegration.IntegrationID, user)
                            : [];
                        const normalizedDirect = this.normalizeNamesAgainstSchema(directNames, sourceSchema);

                        // Preserve original picker order while deduping
                        const seen = new Set<string>();
                        resolvedNames = [];
                        const orderedSources: SourceObjectInput[] = [];
                        let idCursor = 0;
                        let nameCursor = 0;
                        for (const so of connInput.SourceObjects) {
                            const resolved = so.SourceObjectName
                                ? normalizedDirect[nameCursor++]
                                : (so.SourceObjectID ? namesFromIds[idCursor++] : undefined);
                            if (!resolved) continue;
                            const key = resolved.toLowerCase();
                            if (seen.has(key)) continue;
                            seen.add(key);
                            resolvedNames.push(resolved);
                            orderedSources.push(so);
                        }
                        for (let i = 0; i < resolvedNames.length; i++) {
                            fieldsByName.set(resolvedNames[i].toLowerCase(), orderedSources[i].Fields);
                        }
                        // Mirror the filtered flow: nothing resolved means nothing to build.
                        if (connInput.SourceObjects.length > 0 && resolvedNames.length === 0) {
                            throw new Error(
                                `No source objects resolved — none of the ${connInput.SourceObjects.length} selection(s) ` +
                                `matched this connection's catalog or the shared catalog; nothing was built`
                            );
                        }
                    }

                    const objects = resolvedNames.map(name => {
                        const obj = new SchemaPreviewObjectInput();
                        obj.SourceObjectName = name;
                        obj.SchemaName = schemaName;
                        obj.TableName = name.replace(/[^A-Za-z0-9_]/g, '_');
                        obj.EntityName = name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ');
                        obj.Fields = fieldsByName.get(name.toLowerCase()) ?? undefined;
                        return obj;
                    });

                    const { schemaOutput, rsuInput } = await this.buildSchemaForConnector(
                        connInput.CompanyIntegrationID, objects, validatedPlatform, user, skipGitCommit, skipRestart, provider, sourceSchema
                    );

                    // Build per-object field map for the pending payload
                    const sourceObjectFields: Record<string, string[] | null> = {};
                    for (const name of resolvedNames) {
                        sourceObjectFields[name] = fieldsByName.get(name.toLowerCase()) ?? null;
                    }

                    // Inject post-restart pending work payload
                    // everything.txt: "for the very first RSU of a connector, the sync afterwards
                    // should be chosen to be full/incremental, but always full generally as the
                    // default." The single-connector path has always done this; the batch path did
                    // not, and its input default of false made the null-coalesce below dead. So a
                    // re-apply that the caller left unspecified ran INCREMENTAL against objects
                    // whose watermark had just been reset by the schema change.
                    const priorMapsResult = await new RunView().RunView<{ ID: string }>({
                        EntityName: 'MJ: Company Integration Entity Maps',
                        ExtraFilter: `CompanyIntegrationID='${sqlUuid(connInput.CompanyIntegrationID, 'CompanyIntegrationID')}'`,
                        Fields: ['ID'],
                        MaxRows: 1,
                        ResultType: 'simple',
                        BypassCache: true,
                        SkipTotalRowCount: true,
                    }, user);
                    const hadPriorMaps = priorMapsResult.Success && priorMapsResult.Results.length > 0;
                    // One value for both ways the sync starts: the restart path queues it below, and
                    // the skipRestart branch starts the sync itself from the build it is handed.
                    const fullSync = input.FullSync ?? !hadPriorMaps;

                    const pendingPayload: RSUPendingWork = {
                        CompanyIntegrationID: connInput.CompanyIntegrationID,
                        SourceObjectNames: resolvedNames,
                        SourceObjectFields: sourceObjectFields,
                        SchemaName: schemaName,
                        CronExpression: connInput.CronExpression,
                        ScheduleTimezone: connInput.ScheduleTimezone,
                        StartSync: input.StartSync,
                        FullSync: fullSync,
                        SyncScope: input.SyncScope === 'all' ? 'all' : 'created',
                        // Unrecognized directions fall back to undefined = "use the entity map's own SyncDirection"
                        SyncDirection: input.SyncDirection && isValidSyncDirection(input.SyncDirection) ? input.SyncDirection : undefined,
                        ScheduleSyncDirection: input.ScheduleSyncDirection && isValidSyncDirection(input.ScheduleSyncDirection) ? input.ScheduleSyncDirection : undefined,
                        UnselectedAction: (input.UnselectedAction ?? 'disable') as 'disable' | 'ignore',
                        CreatedAt: new Date().toISOString(),
                    };
                    rsuInput.PendingWork = [pendingPayload];
                    rsuInput.ContextUser = user;

                    return {
                        connInput,
                        connector,
                        companyIntegration,
                        schemaName,
                        objects,
                        schemaOutput,
                        rsuInput,
                        // carried so the skipRestart branch can apply remove-as-disable
                        resolvedNames,
                        // carried so the skipRestart branch starts the sync the restart path queues
                        fullSync,
                    };
                }))
            );

            // Separate successes and failures
            const successfulBuilds: Array<{
                connInput: ApplyAllBatchConnectorInput;
                connector: BaseIntegrationConnector;
                companyIntegration: MJCompanyIntegrationEntity;
                resolvedNames: string[];
                fullSync: boolean;
                schemaName: string;
                objects: SchemaPreviewObjectInput[];
                schemaOutput: SchemaBuilderOutput;
                rsuInput: RSUPipelineInput;
            }> = [];
            const connectorResults: ApplyAllBatchConnectorResult[] = [];

            for (let i = 0; i < buildResults.length; i++) {
                const result = buildResults[i];
                const connInput = input.Connectors[i];
                if (result.status === 'fulfilled') {
                    successfulBuilds.push(result.value);
                } else {
                    LogError(`IntegrationApplyAllBatch: build failed for ${connInput.CompanyIntegrationID}: ${result.reason}`);
                    connectorResults.push({
                        CompanyIntegrationID: connInput.CompanyIntegrationID,
                        IntegrationName: 'Unknown',
                        Success: false,
                        Message: result.reason instanceof Error ? result.reason.message : String(result.reason),
                    });
                }
            }

            if (successfulBuilds.length === 0) {
                return {
                    Success: false,
                    Message: 'All connectors failed during schema build phase',
                    ConnectorResults: connectorResults,
                    SuccessCount: 0,
                    FailureCount: connectorResults.length,
                };
            }

            // Phase 2: Run all successful RSU inputs through one pipeline batch.
            // Retrying variant — a multi-connector install is the longest-running thing a user
            // does here, and it should not be lost to one transient step. Replays only while
            // nothing has been applied, so a partially-committed batch is never re-executed.
            const pipelineInputs = successfulBuilds.map(b => b.rsuInput);
            const rsm = RuntimeSchemaManager.Instance;
            const batchResult = await rsm.RunPipelineBatchWithRetry(pipelineInputs);

            // Phase 3: Post-pipeline — create entity maps, field maps, schedules for each success
            for (let i = 0; i < successfulBuilds.length; i++) {
                const build = successfulBuilds[i];
                // Entity maps, the unselected-map pass and the first sync all read this connection's catalog.
                await WithCatalogScope(build.connInput.CompanyIntegrationID, async () => {
                const pipelineResult = batchResult.Results[i];
                const integrationName = build.companyIntegration.Integration;

                if (!pipelineResult || !pipelineResult.Success) {
                    connectorResults.push({
                        CompanyIntegrationID: build.connInput.CompanyIntegrationID,
                        IntegrationName: integrationName,
                        Success: false,
                        Message: pipelineResult?.ErrorMessage ?? 'Pipeline failed',
                        Warnings: build.schemaOutput.Warnings.length > 0 ? build.schemaOutput.Warnings : undefined,
                    });
                    // No pending-work cleanup needed — rows are registered only for
                    // migrations that succeeded.
                    return; // stands in for `continue` — this body is the per-connection scope's arrow
                }

                const connResult: ApplyAllBatchConnectorResult = {
                    CompanyIntegrationID: build.connInput.CompanyIntegrationID,
                    IntegrationName: integrationName,
                    Success: true,
                    Message: `Applied ${build.objects.length} object(s)`,
                    Warnings: build.schemaOutput.Warnings.length > 0 ? build.schemaOutput.Warnings : undefined,
                };

                if (skipRestart) {
                    // Entity maps, field maps, sync
                    await provider.Refresh();
                    const entityMapsCreated = await this.createEntityAndFieldMaps(
                        build.connInput.CompanyIntegrationID, build.objects, build.connector,
                        build.companyIntegration, build.schemaName, user, provider,
                        build.connInput.DefaultSyncDirection ?? 'Pull'
                    );
                    connResult.EntityMapsCreated = entityMapsCreated;

                    // Remove-as-disable, same rule the single-connector path applies. Without this
                    // the batch path silently ignored UnselectedAction: a user who deselected a
                    // table and applied with skipRestart kept syncing it. Not reachable while the
                    // surfaces used different mutations; it becomes reachable the moment one of
                    // them moves onto the batch path, which is exactly what the shared adapter does.
                    if ((input.UnselectedAction ?? 'disable') !== 'ignore') {
                        const disabledObjects = await DisableUnselectedEntityMaps(
                            build.connInput.CompanyIntegrationID, build.resolvedNames, user, provider
                        );
                        if (disabledObjects.length > 0) {
                            console.log(`[IntegrationApplyAllBatch] Disabled ${disabledObjects.length} unselected entity map(s): ${disabledObjects.join(', ')}`);
                        }
                    }

                    const createdMapIDs = entityMapsCreated.map(em => em.EntityMapID).filter(Boolean);
                    const scopedMapIDs = input.SyncScope === 'all' ? undefined : createdMapIDs;

                    // Skip sync entirely when SyncScope='created' (default) but
                    // no new maps were created. Otherwise the engine sees an
                    // empty EntityMapIDs array, falls through its `length > 0`
                    // gate, and runs a FULL integration sync — silently re-
                    // pulling every existing map. That's why a 0-new-map apply
                    // could trigger a 459-record sync against the 71 existing.
                    const shouldStartSync = input.StartSync !== false &&
                        (input.SyncScope === 'all' || createdMapIDs.length > 0);
                    const syncRunID = shouldStartSync
                        ? await this.startSyncAfterApply(build.connInput.CompanyIntegrationID, user, scopedMapIDs, build.fullSync)
                        : null;
                    if (syncRunID) connResult.SyncRunID = syncRunID;

                    // Create schedule if CronExpression provided
                    if (build.connInput.CronExpression) {
                        const scheduleResult = await this.createScheduleForConnector(
                            build.connInput.CompanyIntegrationID, integrationName,
                            build.connInput.CronExpression, build.connInput.ScheduleTimezone, user, provider
                        );
                        if (scheduleResult) connResult.ScheduledJobID = scheduleResult;
                    }

                    // The work just happened inline (no restart), so close out its durable rows.
                    for (const pendingWorkID of pipelineResult.PendingWorkIDs ?? []) {
                        await rsm.CompletePendingWork(pendingWorkID, user);
                    }

                    connResult.Message =`Applied ${build.objects.length} object(s) — ${entityMapsCreated.length} entity maps created${syncRunID ? ', sync started' : ''}`;
                }

                connectorResults.push(connResult);
                });
            }

            const pipelineSteps = batchResult.Results[0]?.Steps.map((s: RSUPipelineStep) => ({
                Name: s.Name, Status: s.Status, DurationMs: s.DurationMs, Message: s.Message, StepIndex: s.StepIndex, StepTotal: s.StepTotal,
            }));

            const successCount = connectorResults.filter(r => r.Success).length;
            const failureCount = connectorResults.filter(r => !r.Success).length;

            return {
                Success: successCount > 0,
                Message: `Batch complete: ${successCount} succeeded, ${failureCount} failed`,
                ConnectorResults: connectorResults,
                PipelineSteps: pipelineSteps,
                GitCommitSuccess: batchResult.Results[0]?.GitCommitSuccess,
                APIRestarted: batchResult.Results[0]?.APIRestarted,
                SuccessCount: successCount,
                FailureCount: failureCount,
            };
        } catch (e) {
            LogError(`IntegrationApplyAllBatch error: ${e}`);
            return {
                Success: false, Message: this.formatError(e),
                ConnectorResults: [], SuccessCount: 0, FailureCount: 0,
            };
        }
    }

    /** Helper: creates a schedule for a connector, returns ScheduledJobID or null. */
    private async createScheduleForConnector(
        companyIntegrationID: string,
        integrationName: string,
        cronExpression: string,
        timezone: string | undefined,
        user: UserInfo,
        provider: IMetadataProvider
    ): Promise<string | null> {
        try {
            const md = provider;
            const rv = new RunView();

            // Find IntegrationSync job type
            const jobTypeResult = await rv.RunView<MJScheduledJobTypeEntity>({
                EntityName: 'MJ: Scheduled Job Types',
                ExtraFilter: `DriverClass='IntegrationSyncScheduledJobDriver'`,
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
                Fields: ['ID']
            }, user);
            if (!jobTypeResult.Success || jobTypeResult.Results.length === 0) {
                LogError('IntegrationApplyAllBatch: IntegrationSync scheduled job type not found');
                return null;
            }
            const jobTypeID = jobTypeResult.Results[0].ID;

            // U7 — same server-side uniqueness as IntegrationCreateSchedule: update the existing
            // sync job for this connection in place rather than creating a duplicate.
            const job = await md.GetEntityObject<MJScheduledJobEntity>('MJ: Scheduled Jobs', user);
            const existingJob = await this.findExistingScheduledJob(jobTypeID, companyIntegrationID, user);
            const loadedExisting = existingJob ? await job.InnerLoad(CompositeKey.FromID(existingJob.ID)) : false;
            if (!loadedExisting) job.NewRecord();
            job.JobTypeID = jobTypeID;
            job.Name = `${integrationName} Sync`;
            job.CronExpression = cronExpression;
            job.Timezone = timezone || 'UTC';
            job.Status = 'Active';
            job.OwnerUserID = user.ID;
            job.Configuration = JSON.stringify({ CompanyIntegrationID: companyIntegrationID });

            if (!await job.Save()) return null;

            // Link to CompanyIntegration
            const ci = await md.GetEntityObject<MJCompanyIntegrationEntity>('MJ: Company Integrations', user);
            const ciLoaded = await ci.InnerLoad(CompositeKey.FromID(companyIntegrationID));
            if (ciLoaded) {
                ci.ScheduleEnabled = true;
                ci.ScheduleType = 'Cron';
                ci.CronExpression = cronExpression;
                await ci.Save();
            }

            return job.ID;
        } catch (e) {
            LogError(`IntegrationApplyAllBatch: schedule creation failed: ${this.formatError(e)}`);
            return null;
        }
    }

    // ── DELETE CONNECTION ────────────────────────────────────────────────

    /**
     * Hard-deletes a CompanyIntegration and all associated entity maps, field maps,
     * and scheduled jobs. Does NOT drop database tables (flagged for future).
     */
    @Mutation(() => DeleteConnectionOutput)
    async IntegrationDeleteConnection(
        @Arg("companyIntegrationID") companyIntegrationID: string,
        @Arg("deleteData", { defaultValue: false }) deleteData: boolean,
        @Ctx() ctx: AppContext
    ): Promise<DeleteConnectionOutput> {
        try {
            this.getAuthenticatedUser(ctx); // verify caller is authenticated
            const sysUser = this.getSystemUser(); // use system user for cascade delete
            const md = GetReadWriteProvider(ctx.providers, { allowFallbackToReadOnly: true }) as unknown as IMetadataProvider;
            const rv = new RunView();

            // Step 1: Load CompanyIntegration
            const ci = await md.GetEntityObject<MJCompanyIntegrationEntity>('MJ: Company Integrations', sysUser);
            const ciLoaded = await ci.InnerLoad(CompositeKey.FromID(companyIntegrationID));
            if (!ciLoaded) return { Success: false, Message: 'CompanyIntegration not found' };

            // Cascade delete in FK-safe order using TransactionGroup
            const tg = await md.CreateTransactionGroup();
            let fieldMapsDeleted = 0;
            let entityMapsDeleted = 0;
            let schedulesDeleted = 0;

            // Step 2: Null out ScheduledJobRunID on CompanyIntegrationRuns (break FK before deleting job runs)
            const ciRunsResult = await rv.RunView<MJCompanyIntegrationRunEntity>({
                EntityName: 'MJ: Company Integration Runs',
                ExtraFilter: `CompanyIntegrationID='${sqlUuid(companyIntegrationID, 'companyIntegrationID')}'`,
                ResultType: 'entity_object'
            }, sysUser);
            if (ciRunsResult.Success) {
                for (const ciRun of ciRunsResult.Results) {
                    if (ciRun.ScheduledJobRunID) {
                        ciRun.ScheduledJobRunID = null;
                        await ciRun.Save();
                    }
                }
            }

            // Step 3: Delete scheduled job runs + jobs (reference CI via Configuration JSON)
            const jobsResult = await rv.RunView<MJScheduledJobEntity>({
                EntityName: 'MJ: Scheduled Jobs',
                ExtraFilter: `Configuration LIKE '%${sqlUuid(companyIntegrationID, 'companyIntegrationID')}%'`,
                ResultType: 'entity_object'
            }, sysUser);
            if (jobsResult.Success) {
                for (const job of jobsResult.Results) {
                    try {
                        const config = JSON.parse(job.Configuration || '{}') as Record<string, unknown>;
                        if (config.CompanyIntegrationID === companyIntegrationID) {
                            const jobRunsResult = await rv.RunView<MJScheduledJobRunEntity>({
                                EntityName: 'MJ: Scheduled Job Runs',
                                ExtraFilter: `ScheduledJobID='${job.ID}'`,
                                ResultType: 'entity_object'
                            }, sysUser);
                            if (jobRunsResult.Success) {
                                for (const jr of jobRunsResult.Results) {
                                    jr.TransactionGroup = tg;
                                    await jr.Delete();
                                }
                            }
                            job.TransactionGroup = tg;
                            await job.Delete();
                            schedulesDeleted++;
                        }
                    } catch { /* skip invalid config */ }
                }
            }

            // Step 4: Delete run details then runs (reuse ciRunsResult from Step 2)
            if (ciRunsResult.Success) {
                for (const run of ciRunsResult.Results) {
                    // Delete run details first
                    const detailsResult = await rv.RunView<MJCompanyIntegrationRunDetailEntity>({
                        EntityName: 'MJ: Company Integration Run Details',
                        ExtraFilter: `CompanyIntegrationRunID='${run.ID}'`,
                        ResultType: 'entity_object'
                    }, sysUser);
                    if (detailsResult.Success) {
                        for (const detail of detailsResult.Results) {
                            detail.TransactionGroup = tg;
                            await detail.Delete();
                        }
                    }
                    run.TransactionGroup = tg;
                    await run.Delete();
                }
            }

            // Step 4: Delete entity map children (field maps, watermarks, record maps)
            const entityMapsResult = await rv.RunView<MJCompanyIntegrationEntityMapEntity>({
                EntityName: 'MJ: Company Integration Entity Maps',
                ExtraFilter: `CompanyIntegrationID='${sqlUuid(companyIntegrationID, 'companyIntegrationID')}'`,
                ResultType: 'entity_object'
            }, sysUser);
            const entityMaps = entityMapsResult.Success ? entityMapsResult.Results : [];

            for (const em of entityMaps) {
                const fmResult = await rv.RunView<MJCompanyIntegrationFieldMapEntity>({
                    EntityName: 'MJ: Company Integration Field Maps',
                    ExtraFilter: `EntityMapID='${em.ID}'`,
                    ResultType: 'entity_object'
                }, sysUser);
                if (fmResult.Success) {
                    for (const fm of fmResult.Results) {
                        fm.TransactionGroup = tg;
                        if (await fm.Delete()) fieldMapsDeleted++;
                    }
                }

                const wmResult = await rv.RunView<MJCompanyIntegrationSyncWatermarkEntity>({
                    EntityName: 'MJ: Company Integration Sync Watermarks',
                    ExtraFilter: `EntityMapID='${em.ID}'`,
                    ResultType: 'entity_object'
                }, sysUser);
                if (wmResult.Success) {
                    for (const wm of wmResult.Results) {
                        wm.TransactionGroup = tg;
                        await wm.Delete();
                    }
                }

                const rmResult = await rv.RunView<MJCompanyIntegrationRecordMapEntity>({
                    EntityName: 'MJ: Company Integration Record Maps',
                    ExtraFilter: `CompanyIntegrationID='${sqlUuid(companyIntegrationID, 'companyIntegrationID')}'`,
                    ResultType: 'entity_object'
                }, sysUser);
                if (rmResult.Success) {
                    for (const rm of rmResult.Results) {
                        rm.TransactionGroup = tg;
                        await rm.Delete();
                    }
                }
            }

            // Step 5: Delete entity maps
            for (const em of entityMaps) {
                em.TransactionGroup = tg;
                if (await em.Delete()) entityMapsDeleted++;
            }

            // Step 6: Delete employee-company integration links
            const empResult = await rv.RunView<MJEmployeeCompanyIntegrationEntity>({
                EntityName: 'MJ: Employee Company Integrations',
                ExtraFilter: `CompanyIntegrationID='${sqlUuid(companyIntegrationID, 'companyIntegrationID')}'`,
                ResultType: 'entity_object'
            }, sysUser);
            if (empResult.Success) {
                for (const emp of empResult.Results) {
                    emp.TransactionGroup = tg;
                    await emp.Delete();
                }
            }

            // Step 6b: the per-connection catalog. Its rows carry a plain FK to this connection and
            // nothing cascades, so without this the CompanyIntegration delete below violates the
            // constraint and the WHOLE transaction rolls back — "Transaction failed — all deletes
            // rolled back" for any connection that ever ran a discovery on the per-connection
            // catalog (sandbox 2026-09-11, MJ-CAT-18). Fields first: they reference the objects,
            // including each other's objects through RelatedCompanyIntegrationObjectID, and every
            // row that can point at this connection's objects is this connection's own. Guarded on
            // registration, so a workspace without the catalog migration deletes exactly as before.
            if (md.Entities.some(e => e.Name === 'MJ: Company Integration Objects')) {
                // Both reads ignore the entities' row cap: a field left behind still references its
                // object, so the object delete fails and the whole transaction rolls back.
                const cioResult = await rv.RunView<BaseEntity>({
                    EntityName: 'MJ: Company Integration Objects',
                    ExtraFilter: `CompanyIntegrationID='${companyIntegrationID}'`,
                    ResultType: 'entity_object',
                    IgnoreMaxRows: true,
                }, sysUser);
                const perConnectionObjects = cioResult.Success ? cioResult.Results : [];
                if (perConnectionObjects.length > 0) {
                    const objectIDs = perConnectionObjects.map(o => `'${String(o.Get('ID')).replace(/'/g, "''")}'`).join(',');
                    const ciofResult = await rv.RunView<BaseEntity>({
                        EntityName: 'MJ: Company Integration Object Fields',
                        ExtraFilter: `CompanyIntegrationObjectID IN (${objectIDs})`,
                        ResultType: 'entity_object',
                        IgnoreMaxRows: true,
                    }, sysUser);
                    for (const field of (ciofResult.Success ? ciofResult.Results : [])) {
                        field.TransactionGroup = tg;
                        await field.Delete();
                    }
                    for (const object of perConnectionObjects) {
                        object.TransactionGroup = tg;
                        await object.Delete();
                    }
                }
            }

            // Step 7: Delete the CompanyIntegration itself FIRST, so its CredentialID FK reference
            // is gone before we delete the Credential. (Deleting the Credential first violates the
            // CompanyIntegration.CredentialID foreign key — the constraint is checked per-statement
            // inside the transaction — and rolls back the entire cascade.) Capture CredentialID
            // before Delete() since we still need it for Step 8.
            const linkedCredentialID = ci.CredentialID;
            ci.TransactionGroup = tg;
            await ci.Delete();

            // Step 8: Delete the linked Credential (encrypted-credential row) in the SAME
            // transaction group so it commits/rolls back atomically with the cascade — now safe
            // because the referencing CompanyIntegration delete is queued ahead of it. Skips
            // silently when there is no CredentialID, and refuses to delete a credential still
            // referenced by ANOTHER CompanyIntegration (shared credential).
            const credentialDeleted = await this.cascadeDeleteCredential(
                linkedCredentialID, companyIntegrationID, tg, rv, md, sysUser
            );

            // Submit the transaction
            const submitted = await tg.Submit();
            if (!submitted) {
                return { Success: false, Message: 'Transaction failed — all deletes rolled back' };
            }

            // deleteData=true asks us to also DROP the physical mirror tables. We deliberately do NOT:
            // RuntimeSchemaManager rejects DROP TABLE on the __mj schema by design (a destructive-op
            // safety guard), and there is no DROP generator. Dropping integration tables is real data
            // loss and must be an explicit, separately-designed operation — not a silent side effect of
            // removing a connection. So we delete the connection + all METADATA (maps/fields/schedules/
            // credential) and RETAIN the data tables, and we say so honestly rather than claim otherwise.
            const dataNote = deleteData
                ? ' The physical data tables were RETAINED (dropping integration tables is not performed automatically — it is a separate, explicit operation).'
                : '';

            return {
                Success: true,
                Message: `Deleted connection and all associated metadata records.${dataNote}`,
                EntityMapsDeleted: entityMapsDeleted,
                FieldMapsDeleted: fieldMapsDeleted,
                SchedulesDeleted: schedulesDeleted,
                CredentialDeleted: credentialDeleted,
            };
        } catch (e) {
            LogError(`IntegrationDeleteConnection error: ${e}`);
            return { Success: false, Message: this.formatError(e) };
        }
    }

    // ── SCHEMA EVOLUTION ────────────────────────────────────────────────

    /**
     * Detects schema changes (new/modified columns) in the external system and
     * applies ALTER TABLE migrations via the RSU pipeline.
     * Compares the current connector introspection against existing MJ entities.
     */
    @Mutation(() => SchemaEvolutionOutput)
    @RequireSystemUser()
    async IntegrationSchemaEvolution(
        @Arg("companyIntegrationID") companyIntegrationID: string,
        @Arg("platform", { defaultValue: "sqlserver" }) platform: string,
        @Arg("skipGitCommit", { defaultValue: false }) skipGitCommit: boolean,
        @Arg("skipRestart", { defaultValue: false }) skipRestart: boolean,
        // CONTRACT: new arrivals are DISCOVERED, not adopted. everything.txt is explicit — "we
        // create entity maps for all objects that are determined as things that should be now
        // added but arent, we enable nothing (because the user needs to, after the refresh, then
        // go turn them on)".
        //
        // This defaulted TRUE for a while on the claim that a disabled new object "is absent from
        // IntrospectSchema — so it never reached key inference and never reached a migration".
        // That claim is wrong, and the code says so plainly:
        //   - `CreateDisabled` governs ONLY the entity/field map Status and SyncEnabled
        //     (index.ts:1833-1834, :1880). It never touches IntegrationObject.Status.
        //   - New IntegrationObject rows are written Status='Active' unconditionally
        //     (IntegrationSchemaSync.ts:852), so they are returned by GetActiveIntegrationObjects.
        //   - Phase 4 builds over `evolveNames = continuingMaps + newObjects`, and newObjects is
        //     included regardless of this flag — so the table IS created either way.
        // The only thing this flag decides is whether the new object starts SYNCING unasked.
        @Arg("autoEnableNewObjects", { defaultValue: false, description: 'newly-appeared objects get their entity maps created DISABLED — their tables are still created, they simply do not start syncing until the user enables them. Pass true to auto-enable instead.' }) autoEnableNewObjects: boolean,
        @Arg("autoEnableNewColumns", { defaultValue: false, description: 'newly-appeared COLUMNS on an enabled object get their field maps created DISABLED, matching autoEnableNewObjects. Pass true to auto-enable instead. NOTE: this governs the REFRESH only — a column discovered mid-SYNC is never auto-created; it is captured as a candidate and needs acceptance (Configuration.autoPromoteCustomColumns, default false).' }) autoEnableNewColumns: boolean,
        @Arg("deactivateAbsent", { nullable: true, description: 'Deactivate IO/IOF absent from this re-discovery (default true — comprehensive refresh; gated on the connector\'s authoritative-discovery getter).' }) deactivateAbsent: boolean | undefined,
        @Arg("cascadeRemoveDependents", { defaultValue: false, description: 'When a removed object has still-active dependents (DAG parent edges), also disable the transitive dependent closure ("force remove those too"). Default false: dependents stay active and each broken edge is surfaced as a warning.' }) cascadeRemoveDependents: boolean,
        // everything.txt: a custom column the source started sending is CAPTURED automatically but
        // materialising it "requires that the user accepts" it. So candidates are always REPORTED
        // (CustomColumnCandidates on the output) and this list is how they come back accepted.
        // Empty default = report and promote nothing, which is the contract.
        //
        // Accepted columns ride THIS run's migration rather than starting their own. Promoting in a
        // second batch would restart the workspace twice for one user action, and back-to-back RSU
        // restarts are their own incident class here.
        @Arg("acceptCustomColumns", () => [String], { defaultValue: [], description: 'Column names from a previous run\'s CustomColumnCandidates to materialise as part of THIS refresh — one migration, one restart. Default empty: candidates are reported and nothing is promoted.' }) acceptCustomColumns: string[],
        @Ctx() ctx: AppContext
    ): Promise<SchemaEvolutionOutput> {
        return WithCatalogScope(companyIntegrationID, async () => {
        // Checked BEFORE the lock is taken, so a refusal owes no release.
        {
            const user = this.getAuthenticatedUser(ctx);
            const md = GetReadWriteProvider(ctx.providers, { allowFallbackToReadOnly: true }) as unknown as IMetadataProvider;
            const paused = await this.describeIfPaused(companyIntegrationID, user, md);
            if (paused) return { Success: false, HasChanges: false, Message: `Schema evolution not started: ${paused}` };
        }
        // sync lock: schema evolution rewrites the metadata, field maps and DDL a sync
        // reads — data syncs (manual + scheduled) must not run while this is in flight.
        if (!IntegrationEngine.AcquireMaintenanceLock(companyIntegrationID, 'schema evolution')) {
            return {
                Success: false, HasChanges: false,
                Message: 'Schema evolution not started: a sync or another maintenance operation is currently running for this connection. Retry after it completes.',
            };
        }
        let lockedSchemaName: string | null = null;
        try {
            const user = this.getAuthenticatedUser(ctx);
            const validatedPlatform = this.validatePlatform(platform);
            const provider = GetReadWriteProvider(ctx.providers, { allowFallbackToReadOnly: true });
            const md = provider as unknown as IMetadataProvider;
            const { connector, companyIntegration } = await this.resolveConnector(companyIntegrationID, user, md);
            const schemaName = this.deriveSchemaName(companyIntegration);
            if (!IntegrationEngine.AcquireSchemaMaintenanceLock(schemaName, `schema evolution (${companyIntegrationID})`)) {
                return {
                    Success: false, HasChanges: false,
                    Message: `Schema evolution not started: another maintenance operation is currently running on schema '${schemaName}'. Retry after it completes.`,
                };
            }
            lockedSchemaName = schemaName;
            const rv = new RunView();

            // ── Phase 1 — FULL RE-RESOLUTION (: "the exact same algorithm as before") ──
            // Re-run the creation pipeline: introspect (static + runtime discovery), persist with
            // the external-wins-when-present overlay, deactivate absent (gated on authoritative
            // discovery), PK-classify the residual. The diff below is computed against the
            // RESULT of this resolution, exactly as the first-time flow computed its state.
            const pipeline = new IntegrationConnectorCreationPipeline();
            const refresh = await pipeline.Run({
                Connector: connector,
                CompanyIntegration: companyIntegration,
                ContextUser: user,
                Provider: md,
                TriggerType: 'Manual',
                ConsoleMirror: true,
                DeactivateAbsent: deactivateAbsent ?? this.readConfigBool(companyIntegration.Configuration, 'deactivateAbsent') ?? true,
            } as unknown as Parameters<typeof pipeline.Run>[0]);
            if (!refresh.Success) {
                return { Success: false, HasChanges: false, Message: `Schema evolution aborted — metadata re-resolution failed: ${refresh.FailureMessage ?? 'unknown error'}` };
            }
            await md.Refresh();
            await IntegrationEngine.Instance.Config(true, user, md);

            // ── Phase 2 — DIFF: resolved-Active objects vs prior entity maps ──
            const activeIOs = IntegrationEngineBase.Instance.GetActiveIntegrationObjects(companyIntegration.IntegrationID);
            const activeNamesLower = new Set(activeIOs.map(o => o.Name.toLowerCase()));
            const priorMapsResult = await rv.RunView<MJCompanyIntegrationEntityMapEntity>({
                EntityName: 'MJ: Company Integration Entity Maps',
                ExtraFilter: `CompanyIntegrationID='${sqlUuid(companyIntegrationID, 'companyIntegrationID')}'`,
                ResultType: 'entity_object',
                BypassCache: true, // the diff must read committed state
            }, user);
            const priorMaps = priorMapsResult.Success ? priorMapsResult.Results : [];
            const priorByLowerName = new Map(priorMaps.map(m => [(m.ExternalObjectName ?? '').toLowerCase(), m] as const));

            const newObjects = activeIOs.filter(io => !priorByLowerName.has(io.Name.toLowerCase())).map(io => io.Name);
            const removedObjects = priorMaps
                .filter(m => m.ExternalObjectName && !activeNamesLower.has(m.ExternalObjectName.toLowerCase()))
                .map(m => m.ExternalObjectName as string);
            const continuingMaps = priorMaps.filter(m => m.ExternalObjectName && activeNamesLower.has(m.ExternalObjectName.toLowerCase()));

            // ── Phase 3 — REMOVED objects: disable EM + EFMs (data + tables KEPT) ──
            // Uses the same remove-as-disable helper as ApplyAll: everything not in the resolved
            // set is disabled; a later re-appearance re-enables (reactivate-on-rediscover).
            // DAG handling (rsuplan "adding and removing tables"): dependents of a removed object
            // are NOT auto-removed by default — each broken parent edge is surfaced as a warning so
            // a consumer can prompt the user. With cascadeRemoveDependents=true (the "force remove
            // those too" affordance), the TRANSITIVE closure of still-active dependents is disabled
            // alongside the removed objects (still remove-as-disable, reversible). Edges come from
            // the same dependency map the sync engine layers by.
            const depMap = removedObjects.length > 0
                ? this.computeObjectDependencyNames(companyIntegration.IntegrationID)
                : new Map<string, string[]>();
            const cascadeRemoved: string[] = cascadeRemoveDependents && removedObjects.length > 0
                ? ComputeCascadeRemovalSet(activeIOs.map(io => io.Name), removedObjects, depMap)
                : [];
            const cascadeLower = new Set(cascadeRemoved.map(n => n.toLowerCase()));
            const keepNames = activeIOs.map(io => io.Name).filter(n => !cascadeLower.has(n.toLowerCase()));
            const dagRemovalWarnings: string[] = removedObjects.length > 0 && !cascadeRemoveDependents
                ? ComputeRemovedDependencyWarnings(keepNames, removedObjects, depMap)
                : [];
            for (const w of dagRemovalWarnings) LogStatus(`[SchemaEvolution][DAG] ${w}`);
            if (cascadeRemoved.length > 0) LogStatus(`[SchemaEvolution][DAG] cascade-removing ${cascadeRemoved.length} dependent object(s): ${cascadeRemoved.join(', ')}`);
            if (removedObjects.length > 0 || cascadeRemoved.length > 0) {
                await DisableUnselectedEntityMaps(companyIntegrationID, keepNames, user, md);
            }

            // ── Phase 4 — schema build over continuing + new objects (minus cascade-removed) ──
            const evolveNames = [
                ...continuingMaps.map(m => m.ExternalObjectName as string).filter(n => !cascadeLower.has(n.toLowerCase())),
                ...newObjects,
            ];
            if (evolveNames.length === 0) {
                const removedTotal = removedObjects.length + cascadeRemoved.length;
                return {
                    Success: true, HasChanges: removedTotal > 0,
                    Message: removedTotal > 0
                        ? `No objects to evolve — ${removedTotal} removed object(s) disabled${cascadeRemoved.length > 0 ? ` (${cascadeRemoved.length} via cascade)` : ''}`
                        : 'No entity maps and no resolved objects — nothing to evolve',
                    RemovedObjects: removedObjects.length > 0 ? removedObjects : undefined,
                    CascadeRemovedObjects: cascadeRemoved.length > 0 ? cascadeRemoved : undefined,
                    Warnings: dagRemovalWarnings.length > 0 ? dagRemovalWarnings : undefined,
                };
            }
            const objects = this.buildObjectInputsFromNames(evolveNames, schemaName);

            // Build ExistingTables from Metadata.Entities matching the schema (continuing objects
            // have a table; new objects don't — SchemaBuilder CREATEs those, ALTERs the rest)
            const existingTables: ExistingTableInfo[] = [];
            for (const obj of objects) {
                const entityInfo = md.Entities.find(
                    e => e.SchemaName.toLowerCase() === schemaName.toLowerCase()
                      && e.BaseTable.toLowerCase() === obj.TableName.toLowerCase()
                );
                if (entityInfo) {
                    existingTables.push({
                        SchemaName: entityInfo.SchemaName,
                        TableName: entityInfo.BaseTable,
                        PrimaryKeyFields: entityInfo.PrimaryKeys.map(pk => pk.Name),
                        Columns: entityInfo.Fields.map(f => ({
                            Name: f.Name,
                            SqlType: f.SQLFullType || f.Type,
                            IsNullable: f.AllowsNull,
                            MaxLength: f.MaxLength > 0 ? f.MaxLength : null,
                            Precision: f.Precision > 0 ? f.Precision : null,
                            Scale: f.Scale > 0 ? f.Scale : null,
                        })),
                    });
                }
            }

            // Source of truth for the evolution = the PERSISTED post-resolution rows (the refresh in
            // Phase 1 just wrote them via the overlay) — no duplicate vendor introspect. Phase 6 reads
            // the same field rows, so they are loaded once.
            const scopedFields = await LoadScopedFieldsForBuild(companyIntegration.IntegrationID, user);
            const sourceSchema = this.buildSourceSchemaFromPersistedRows(
                companyIntegration.IntegrationID,
                undefined,
                undefined,
                scopedFields,
            );

            // Normalize names to match source schema casing
            const nameMap = new Map(sourceSchema.Objects.map(o => [o.ExternalName.toLowerCase(), o.ExternalName]));
            const normalizedNames = evolveNames.map(n => nameMap.get(n.toLowerCase()) ?? n);
            // Also normalize the objects array SourceObjectName
            for (const obj of objects) {
                const exact = nameMap.get(obj.SourceObjectName.toLowerCase());
                if (exact) obj.SourceObjectName = exact;
            }

            const requestedNames = new Set(normalizedNames);
            const filteredSchema: SourceSchemaInfo = {
                Objects: sourceSchema.Objects.filter(o => requestedNames.has(o.ExternalName))
            };

            // Build target configs and SchemaBuilder input with ExistingTables
            const drops = NewTargetConfigDrops();
            const existingByKey = this.buildExistingEntitiesByKey(md);
            let targetConfigs = this.buildTargetConfigs(objects, filteredSchema, validatedPlatform, connector, drops);
            // By here Phase 1 has persisted the re-resolved catalog and Phase 3 has disabled the removed
            // objects' maps, so "Nothing was applied" would be untrue. Failing is still right: Phase 6
            // would otherwise reconcile field maps against an empty resolution.
            AssertTargetConfigs(objects, targetConfigs, companyIntegration.Integration, drops,
                `The refreshed catalog had already been saved and the removed objects' entity maps disabled; ` +
                `no table was built and no migration ran.`);
            await this.assertNoLegacySharedTableConflict(companyIntegration, targetConfigs, existingByKey, user);
            targetConfigs = ApplyMultiInstancePrimaryKeys(
                targetConfigs,
                companyIntegration.StorageMode,
                existingByKey,
                companyIntegration.InstanceCode
            );
            const schemaInfoPrefixes = BuildSchemaInfoPrefixForConnection(
                companyIntegration.Integration,
                companyIntegration.InstanceCode,
                companyIntegration.StorageMode,
                schemaName
            );

            const schemaInput: SchemaBuilderInput = {
                SourceSchema: filteredSchema,
                TargetConfigs: targetConfigs,
                Platform: validatedPlatform,
                MJVersion: process.env.MJ_VERSION ?? '5.11.0',
                SourceType: companyIntegration.Integration,
                AdditionalSchemaInfoPath: RuntimeSchemaManager.Instance.AdditionalSchemaInfoPath,
                MigrationsDir: process.env.RSU_MIGRATIONS_PATH ?? 'migrations/rsu',
                MetadataDir: process.env.RSU_METADATA_DIR ?? 'metadata',
                ExistingTables: existingTables,
                EntitySettingsForTargets: {},
                SchemaInfoPrefixes: schemaInfoPrefixes,
            };

            // ── Phase 5 — build schema (SchemaBuilder CREATEs new tables, ALTERs changed ones) ──
            const builder = new SchemaBuilder();
            const schemaOutput = builder.BuildSchema(schemaInput);

            // Declared rows this evolution leaves out (deactivated objects/fields). This path calls
            // SchemaBuilder directly rather than through buildSchemaForConnector, so it never carried
            // them — an operator whose selected table came back without a column had nothing to read.
            // Unshifted onto schemaOutput.Warnings, which is what every return below surfaces.
            const inactiveWarnings = this.collectInactiveRowWarnings(companyIntegration.IntegrationID, normalizedNames, scopedFields);
            if (inactiveWarnings.length > 0) schemaOutput.Warnings.unshift(...inactiveWarnings);

            if (schemaOutput.Errors.length > 0) {
                return {
                    Success: false,
                    Message: `Schema evolution failed: ${schemaOutput.Errors.join('; ')}`,
                    HasChanges: false,
                    Warnings: schemaOutput.Warnings.length > 0 ? schemaOutput.Warnings : undefined,
                };
            }

            // Per-object DDL diff for CHANGED detection (drives U10 watermark resets + reporting)
            let addedColumns = 0;
            let modifiedColumns = 0;
            const changedObjects: string[] = [];
            const deferredColsByObjectLower = new Map<string, Set<string>>();
            const evolution = new SchemaEvolution();
            for (const existing of existingTables) {
                const config = targetConfigs.find(
                    c => c.SchemaName.toLowerCase() === existing.SchemaName.toLowerCase()
                      && c.TableName.toLowerCase() === existing.TableName.toLowerCase()
                );
                if (!config) continue;
                const sourceObj = filteredSchema.Objects.find(o => o.ExternalName.toLowerCase() === config.SourceObjectName.toLowerCase());
                if (!sourceObj) continue;
                const diff = evolution.DiffSchema(sourceObj, config, existing, validatedPlatform);
                addedColumns += diff.AddedColumns.length;
                modifiedColumns += diff.ModifiedColumns.length;
                if (diff.DeferredColumns && diff.DeferredColumns.length > 0) {
                    deferredColsByObjectLower.set(
                        config.SourceObjectName.toLowerCase(),
                        new Set(diff.DeferredColumns.map(c => c.toLowerCase()))
                    );
                }
                if (diff.AddedColumns.length > 0 || diff.ModifiedColumns.length > 0) {
                    changedObjects.push(config.SourceObjectName);
                }
            }

            // ── Phase 5b — MJ-RUN-37: a WATERMARK-FIELD swap is a change the DDL diff cannot see ──
            //
            // A connector upgrade can move an object's incremental cursor to a different source
            // column (`modified_at` → `last_updated`). Phase 1's persist already DETECTS that — the
            // overlay rewrites `IntegrationObject.IncrementalWatermarkField` and records it in the
            // merge log's `ChangedAttributes`. Nothing consumed it, and no other source of
            // `changedObjects` can: a cursor swap adds no column (so `diff.AddedColumns` and
            // `ModifiedColumns` are both empty) and touches no field map (so Phase 6 stays quiet).
            //
            // The object was therefore treated as unchanged, its Pull watermark survived, and the
            // next incremental sync applied the OLD column's stored value as a lower bound on the
            // NEW one. Where the new column sorts later, every row below that value is filtered out
            // AT THE SOURCE — permanently, and with no artifact: the source reports a total
            // consistent with the filter it was given, so fetched equals expected and the run
            // closes clean. Absence, not duplication, is what this produces.
            //
            // Scoped to CONTINUING maps deliberately. A new object has no watermark to invalidate
            // and a removed one has no sync left to protect; widening this to every persisted object
            // would inflate `ChangedObjects` (and `hasChanges`) with names Phase 7 cannot act on.
            const watermarkFieldChanged = ObjectsWithWatermarkFieldChange(
                refresh.PersistResult?.ObjectMergeLog ?? [],
                continuingMaps.map(m => m.ExternalObjectName ?? ''),
            );
            for (const name of watermarkFieldChanged) {
                if (!changedObjects.some(n => n.toLowerCase() === name.toLowerCase())) changedObjects.push(name);
            }
            if (watermarkFieldChanged.length > 0) {
                LogStatus(`[SchemaEvolution] IncrementalWatermarkField changed on ${watermarkFieldChanged.length} object(s) — resetting their Pull watermarks: ${watermarkFieldChanged.join(', ')}`);
            }

            // Compute re-keyed continuing maps once so both field-map key-flag sync (Phase 6)
            // and stored-row clearing (Phase 6b) operate on the exact same DecideRekeyed set.
            const iosByLowerName = new Map(activeIOs.map(io => [io.Name.toLowerCase(), io] as const));
            const rekeyTargets: Array<{
                ExternalObjectName: string; EntityMapID: string; EntityID: string;
                SchemaName: string; BaseTable: string;
            }> = [];
            const rekeySyncByMapID = new Map<string, FieldMapRekeySync>();
            for (const em of continuingMaps) {
                const io = iosByLowerName.get((em.ExternalObjectName ?? '').toLowerCase());
                if (!io || !em.EntityID) continue;
                const entity = md.EntityByID(em.EntityID);
                if (!entity) continue;
                const builtKey = IdentityKeyFields(entity.Fields.map(ef => ({
                    Name: ef.Name, IsPrimaryKey: ef.IsPrimaryKey, Sequence: ef.Sequence,
                })));
                const catalogKey = CatalogIdentityKey(
                    FieldsForBuild(io.ID, scopedFields, IntegrationEngineBase.Instance)
                );
                if (!DecideRekeyed(builtKey, catalogKey)) continue;
                rekeyTargets.push({
                    ExternalObjectName: em.ExternalObjectName as string,
                    EntityMapID: em.ID,
                    EntityID: em.EntityID,
                    SchemaName: entity.SchemaName,
                    BaseTable: entity.BaseTable,
                });
                rekeySyncByMapID.set(em.ID, {
                    PreviousKeyFields: builtKey,
                    NewKeyFields: catalogKey ?? [],
                });
                if (em.ExternalObjectName && !changedObjects.includes(em.ExternalObjectName)) {
                    changedObjects.push(em.ExternalObjectName);
                }
            }

            // ── Phase 6 — reconcile CONTINUING maps' field maps to the resolution ──
            // Added source fields get field maps (Active on enabled maps, Disabled on disabled
            // maps); field maps whose source field vanished from the resolution are disabled.
            // Field maps carry no entity FK, so this is restart-safe done here, pre-RSU.
            for (const em of continuingMaps) {
                const io = iosByLowerName.get((em.ExternalObjectName ?? '').toLowerCase());
                if (!io) continue;
                const deferredCols = deferredColsByObjectLower.get((em.ExternalObjectName ?? '').toLowerCase());
                const fmChanges = await this.reconcileFieldMapsForEntityMap(
                    em,
                    io.ID,
                    user,
                    md,
                    autoEnableNewColumns,
                    scopedFields,
                    deferredCols,
                    rekeySyncByMapID.get(em.ID),
                );
                if ((fmChanges.Added > 0 || fmChanges.Disabled > 0) && em.ExternalObjectName && !changedObjects.includes(em.ExternalObjectName)) {
                    changedObjects.push(em.ExternalObjectName);
                }
            }

            // ── Phase 6b — RE-KEYED objects: clear stored rows whose identity changed ──
            const rekeyedObjects = await ClearRekeyedObjectData(
                rekeyTargets, companyIntegrationID, user, provider, undefined, companyIntegration.InstanceCode
            );

            // ── Phase 7 — U10: reset the Pull watermark of every CHANGED object so the next sync
            // full-fetches + backfills the schema change (content-hash bounds the rewrite cost).
            const changedLower = new Set(changedObjects.map(n => n.toLowerCase()));
            const changedMapIDs = continuingMaps
                .filter(m => m.ExternalObjectName && changedLower.has(m.ExternalObjectName.toLowerCase()))
                .map(m => m.ID);
            const resetMapIDs = await ResetPullWatermarks(changedMapIDs, user, md);
            const watermarksReset = continuingMaps
                .filter(m => resetMapIDs.some(id => UUIDsEqual(id, m.ID)))
                .map(m => m.ExternalObjectName as string);

            const hasDDLChanges = schemaOutput.MigrationFiles.length > 0;
            const hasChanges = hasDDLChanges || newObjects.length > 0 || removedObjects.length > 0 || changedObjects.length > 0;
            if (!hasChanges) {
                return {
                    Success: true,
                    Message: 'No schema changes detected',
                    HasChanges: false,
                    Warnings: schemaOutput.Warnings.length > 0 ? schemaOutput.Warnings : undefined,
                };
            }

            // ── Phase 8 — run RSU when DDL changed (migrate → codegen → commit → compile → restart) ──
            let pipelineSteps: RSUStepOutput[] | undefined;
            let gitCommitSuccess: boolean | undefined;
            let apiRestarted: boolean | undefined;
            // ── Overflow columns: always report, promote only what came back accepted. ──
            //
            // A refresh is where an operator asks "what has changed on the source?", and columns
            // the connector has been quietly capturing into the overflow JSON are part of that
            // answer. Reporting is free and read-only. Promoting is not, so it needs the explicit
            // acceptance everything.txt asks for.
            let customColumnCandidates: CustomColumnCandidate[] = [];
            let promotionInputs: RSUPipelineInput[] = [];
            let promotedColumns: PromotedColumn[] = [];
            try {
                const promoter = new IntegrationCustomColumnPromoter(user, md);
                const mapped = await this.getMappedEntityNames(companyIntegrationID, user);
                for (const en of mapped) {
                    customColumnCandidates.push(...await promoter.ListCandidates(companyIntegrationID, en));
                }
                const accepted = new Set((acceptCustomColumns ?? []).map(c => c.toLowerCase()));
                if (accepted.size > 0) {
                    // Only entities that actually own an accepted column — planning an entity with
                    // nothing accepted would promote its OTHER candidates too, which is precisely
                    // the un-asked-for materialisation the acceptance gate exists to prevent.
                    const entitiesWithAccepted = Array.from(new Set(
                        customColumnCandidates.filter(c => accepted.has(c.ColumnName.toLowerCase())).map(c => c.EntityName)
                    ));
                    if (entitiesWithAccepted.length > 0) {
                        const plan = await promoter.PlanPromotion(companyIntegrationID, entitiesWithAccepted);
                        if (plan) {
                            promotionInputs = plan.BatchInputs;
                            promotedColumns = plan.Plans.flatMap(p => p.work.map(w => ({ EntityName: p.entityName, ColumnName: w.columnName })));
                        }
                    }
                }
            } catch (candErr) {
                // Neither reporting nor promoting overflow columns is what a refresh is FOR. A
                // failure here must not fail the refresh — it costs the offer, not the evolution.
                LogError(`IntegrationSchemaEvolution: custom-column candidates unavailable — ${candErr}`);
                customColumnCandidates = [];
                promotionInputs = [];
                promotedColumns = [];
            }

            if (hasDDLChanges) {
                const rsuInput = builder.BuildRSUInput(schemaOutput, schemaInput, {
                    SkipGitCommit: skipGitCommit,
                    SkipRestart: skipRestart,
                    // Schema evolution runs a FULL re-resolution of this connector's schema, so its
                    // soft-constraint payload is the complete current truth — authorize the writer to
                    // prune additionalSchemaInfo entries for tables that vanished from the resolution
                    // (rsuplan: "adds new ones, removes old ones that no longer exist"). Subset
                    // ApplyAll builds deliberately do NOT set this.
                    AdditionalSchemaInfoAuthoritative: true,
                });

                // NEW objects need entities (post-codegen/restart) before their entity maps can be
                // created — hand them to the post-restart consumer via the SAME pending-work channel
                // ApplyAll uses. default: created DISABLED (user enables after the refresh);
                // autoEnableNewObjects opts in. Removal was already handled in Phase 3 → 'ignore'.
                if (newObjects.length > 0 && !skipRestart) {
                    rsuInput.PendingWork = [
                        ...(rsuInput.PendingWork ?? []),
                        {
                            CompanyIntegrationID: companyIntegrationID,
                            SourceObjectNames: newObjects,
                            SourceObjectFields: Object.fromEntries(newObjects.map(n => [n, null])),
                            SchemaName: schemaName,
                            StartSync: false,
                            SyncScope: 'created',
                            UnselectedAction: 'ignore',
                            CreateDisabled: !autoEnableNewObjects,
                            CreatedAt: new Date().toISOString(),
                        },
                    ];
                    rsuInput.ContextUser = user;
                }

                // Retrying variant, for the same reason every other install path uses it: a refresh
                // is unattended and long, and a transient ExecuteMigration / RunCodeGen /
                // CompileTypeScript / RestartMJAPI failure would otherwise abandon it with the
                // metadata already re-resolved and the DDL not applied — the half-state an operator
                // then has to diagnose. Replay happens only while nothing was applied.
                const rsm = RuntimeSchemaManager.Instance;
                // ONE batch: the refresh's own DDL plus any accepted overflow columns. RSU
                // registers PendingWork from EVERY input, so the promoter's post-restart
                // completion survives being appended here rather than run as its own batch.
                const batchResult = await rsm.RunPipelineBatchWithRetry([rsuInput, ...promotionInputs]);
                const pipelineResult = batchResult.Results[0];
                pipelineSteps = pipelineResult?.Steps.map((s: RSUPipelineStep) => ({
                    Name: s.Name, Status: s.Status, DurationMs: s.DurationMs, Message: s.Message, StepIndex: s.StepIndex, StepTotal: s.StepTotal,
                }));
                gitCommitSuccess = pipelineResult?.GitCommitSuccess;
                apiRestarted = pipelineResult?.APIRestarted;
                if (!pipelineResult?.Success) {
                    return {
                        Success: false,
                        Message: `Pipeline failed: ${pipelineResult?.ErrorMessage ?? 'unknown error'}`,
                        HasChanges: true,
                        AddedColumns: addedColumns,
                        ModifiedColumns: modifiedColumns,
                        Steps: pipelineSteps,
                        NewObjects: newObjects.length > 0 ? newObjects : undefined,
                        RemovedObjects: removedObjects.length > 0 ? removedObjects : undefined,
                        ChangedObjects: changedObjects.length > 0 ? changedObjects : undefined,
                        Warnings: schemaOutput.Warnings.length > 0 ? schemaOutput.Warnings : undefined,
                    };
                }

                // skipRestart=true: entities exist after provider.Refresh() — create the new
                // objects' entity maps inline, then apply the disabled-by-default rule.
                if (newObjects.length > 0 && skipRestart) {
                    await md.Refresh();
                    const newObjectInputs = objects.filter(o => newObjects.some(n => n.toLowerCase() === o.SourceObjectName.toLowerCase()));
                    const created = await this.createEntityAndFieldMaps(
                        companyIntegrationID, newObjectInputs, connector, companyIntegration, schemaName, user, md, 'Pull'
                    );
                    if (!autoEnableNewObjects) {
                        for (const c of created) {
                            if (c.EntityMapID) await SetEntityMapEnabled(c.EntityMapID, false, user, md);
                        }
                    }
                }
            } else if (promotionInputs.length > 0) {
                // The source's own shape is unchanged, but the operator accepted overflow columns.
                // They still need a migration; there is simply no evolution DDL to share it with.
                // Retrying variant, as above: it replays only while nothing was applied.
                const rsm = RuntimeSchemaManager.Instance;
                const batchResult = await rsm.RunPipelineBatchWithRetry(promotionInputs);
                const first = batchResult.Results[0];
                pipelineSteps = first?.Steps.map((s: RSUPipelineStep) => ({
                    Name: s.Name, Status: s.Status, DurationMs: s.DurationMs, Message: s.Message, StepIndex: s.StepIndex, StepTotal: s.StepTotal,
                }));
                gitCommitSuccess = first?.GitCommitSuccess;
                apiRestarted = first?.APIRestarted;
                if (!first?.Success) {
                    return {
                        Success: false,
                        Message: `Column promotion failed: ${first?.ErrorMessage ?? 'unknown error'}`,
                        HasChanges: false,
                        Steps: pipelineSteps,
                        CustomColumnCandidates: customColumnCandidates.length > 0 ? customColumnCandidates : undefined,
                    };
                }
            }

            // Report only what is STILL outstanding: a column accepted this run is being created
            // right now, so leaving it in the offer would invite the operator to accept it twice.
            const acceptedNames = new Set(promotedColumns.map(c => c.ColumnName.toLowerCase()));
            const outstandingCandidates = customColumnCandidates.filter(c => !acceptedNames.has(c.ColumnName.toLowerCase()));

            const summary = [
                newObjects.length > 0 ? `${newObjects.length} new object(s) (${autoEnableNewObjects ? 'enabled' : 'created disabled'})` : null,
                removedObjects.length > 0 ? `${removedObjects.length} removed object(s) disabled` : null,
                changedObjects.length > 0 ? `${changedObjects.length} changed object(s), ${addedColumns} column(s) added (${autoEnableNewColumns ? 'enabled' : 'created disabled'}), ${modifiedColumns} modified` : null,
                watermarksReset.length > 0 ? `${watermarksReset.length} watermark(s) reset for backfill` : null,
                promotedColumns.length > 0 ? `${promotedColumns.length} accepted custom column(s) materialised` : null,
                outstandingCandidates.length > 0 ? `${outstandingCandidates.length} custom column(s) awaiting your acceptance` : null,
            ].filter(Boolean).join('; ');

            return {
                Success: true,
                Message: `Schema evolution applied — ${summary || 'no per-object deltas'}`,
                HasChanges: true,
                CustomColumnCandidates: outstandingCandidates.length > 0 ? outstandingCandidates : undefined,
                PromotedColumns: promotedColumns.length > 0 ? promotedColumns : undefined,
                AddedColumns: addedColumns,
                ModifiedColumns: modifiedColumns,
                Steps: pipelineSteps,
                GitCommitSuccess: gitCommitSuccess,
                APIRestarted: apiRestarted,
                NewObjects: newObjects.length > 0 ? newObjects : undefined,
                RemovedObjects: removedObjects.length > 0 ? removedObjects : undefined,
                CascadeRemovedObjects: cascadeRemoved.length > 0 ? cascadeRemoved : undefined,
                ChangedObjects: changedObjects.length > 0 ? changedObjects : undefined,
                WatermarksReset: watermarksReset.length > 0 ? watermarksReset : undefined,
                RekeyedObjects: rekeyedObjects.length > 0 ? rekeyedObjects : undefined,
                Warnings: (dagRemovalWarnings.length + schemaOutput.Warnings.length) > 0
                    ? [...dagRemovalWarnings, ...schemaOutput.Warnings]
                    : undefined,
            };
        } catch (e) {
            LogError(`IntegrationSchemaEvolution error: ${e}`);
            return { Success: false, Message: this.formatError(e), HasChanges: false };
        } finally {
            if (lockedSchemaName) {
                IntegrationEngine.ReleaseSchemaMaintenanceLock(lockedSchemaName);
            }
            IntegrationEngine.ReleaseMaintenanceLock(companyIntegrationID);
        }
        });
    }

    /**
     * Refresh diff (continuing objects): reconciles one entity map's field maps to the
     * post-resolution IOF set.
     *
     * A source field with NO field map gets one created **Active** — a refresh is an explicit request
     * to bring the source's current shape in, so new objects and new columns are both adopted rather
     * than queued for approval. `autoEnableNewColumns: false` gates it for a connection that wants to
     * review first, and the map's own state always bounds it: a column is never Active on a map that
     * isn't.
     *
     * REFRESH ONLY. A column first seen mid-SYNC is never auto-created — it is captured as a
     * candidate and needs acceptance (`CustomColumnPromoter`, default off). A refresh is a
     * deliberate act; a sync is not, and must not reshape the schema on its own.
     *
     * A field map whose source field is no longer Active in the resolution is DISABLED, never
     * deleted — a later re-appearance re-enables it through the same reconciliation (the
     * field-is-back branch above), so retiring and restoring a column are both non-destructive.
     *
     * Under a per-connection catalog the field rows come from `scopedFields`, never from the
     * engine: the engine answers `[]` for a cold per-connection object, and an empty field list here
     * disables every Active field map on the object.
     */
    private async reconcileFieldMapsForEntityMap(
        em: MJCompanyIntegrationEntityMapEntity,
        integrationObjectID: string,
        user: UserInfo,
        md: IMetadataProvider,
        // see decideFieldMapReconcile — an omitted argument must not silently adopt
        autoEnableNewColumns = false,
        scopedFields?: ScopedBuildFields | null,
        deferredColumns?: ReadonlySet<string>,
        rekeySync?: FieldMapRekeySync,
    ): Promise<{ Added: number; Disabled: number }> {
        const result = { Added: 0, Disabled: 0 };
        const activeFields = FieldsForBuild(integrationObjectID, scopedFields, IntegrationEngineBase.Instance)
            .filter(f => f.Status === 'Active');
        const mapEnabled = em.Status === 'Active' && em.SyncEnabled === true;

        const fms = await new RunView().RunView<MJCompanyIntegrationFieldMapEntity>({
            EntityName: 'MJ: Company Integration Field Maps',
            ExtraFilter: `EntityMapID='${em.ID}'`,
            ResultType: 'entity_object',
            BypassCache: true,
        }, user);
        const existingRows = fms.Success ? fms.Results : [];
        const existingByLower = new Map(
            existingRows.map(fm => [(fm.SourceFieldName ?? '').toLowerCase(), fm] as const)
        );

        // The CHOICES live in a pure function (decideFieldMapReconcile — unit-tested); this method
        // applies the EFFECTS. Inline, the decision was untestable: this resolver imports
        // schema-builder and schema-engine, so it cannot be loaded in a unit test at all.
        const plan = DecideFieldMapReconcile(
            activeFields.map(f => f.Name),
            existingRows.map(fm => ({
                SourceFieldName: fm.SourceFieldName,
                DestinationFieldName: fm.DestinationFieldName,
                Status: fm.Status,
                IsKeyField: fm.IsKeyField,
            })),
            mapEnabled,
            autoEnableNewColumns,
            rekeySync,
        );
        const fieldByLower = new Map(activeFields.map(f => [f.Name.toLowerCase(), f] as const));

        for (const name of plan.Enable) {
            const existing = existingByLower.get(name.toLowerCase());
            if (!existing) continue;
            existing.Status = 'Active';
            if (await existing.Save()) result.Added++; // counted as a change for reporting
            else LogError(`[IntegrationSchemaEvolution] Failed to re-enable field map '${name}' on ${em.ExternalObjectName}: ${existing.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }

        for (const upd of plan.UpdateKeyFlags) {
            const existing = existingByLower.get(upd.SourceFieldName.toLowerCase());
            if (!existing) continue;
            existing.IsKeyField = upd.IsKeyField;
            if (await existing.Save()) result.Added++;
            else LogError(`[IntegrationSchemaEvolution] Failed to update IsKeyField on '${upd.SourceFieldName}' for ${em.ExternalObjectName}: ${existing.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }

        const targetEntity = em.EntityID ? md.EntityByID(em.EntityID) : undefined;
        const physicalColByName = new Map(
            (targetEntity?.Fields ?? [])
                .filter(f => !f.IsVirtual)
                .map(f => [f.Name.toLowerCase(), f] as const)
        );

        for (const toCreate of plan.Create) {
            const field = fieldByLower.get(toCreate.SourceFieldName.toLowerCase());
            if (!field) continue;
            const destName = field.Name.replace(/[^A-Za-z0-9_]/g, '_');
            const existingCol = physicalColByName.get(destName.toLowerCase());
            const skipDecision = ShouldSkipReconciledFieldMap(
                field.Type,
                destName,
                existingCol ? (existingCol.SQLFullType || existingCol.Type) : undefined,
                deferredColumns
            );
            if (skipDecision.Skip) {
                if (skipDecision.Reason === 'deferred') {
                    LogStatus(
                        `[IntegrationSchemaEvolution] Skipping field map '${field.Name}' (${field.Type}) on ${em.ExternalObjectName}: ` +
                        `destination column '${destName}' was omitted from the physical table by the row-size/column budget; ` +
                        `values will route to __mj_integration_CustomOverflow.`
                    );
                } else {
                    LogStatus(
                        `[IntegrationSchemaEvolution] Skipping field map '${field.Name}' (${field.Type}) on ${em.ExternalObjectName}: ` +
                        `type family conflicts with existing column '${existingCol?.Name ?? destName}' (${existingCol?.SQLFullType || existingCol?.Type || ''}); ` +
                        `values will route to __mj_integration_CustomOverflow.`
                    );
                }
                continue;
            }
            const fm = await md.GetEntityObject<MJCompanyIntegrationFieldMapEntity>('MJ: Company Integration Field Maps', user);
            fm.NewRecord();
            fm.EntityMapID = em.ID;
            fm.SourceFieldName = field.Name;
            fm.DestinationFieldName = destName;
            fm.IsKeyField = field.IsPrimaryKey ?? false; // key on the PRIMARY key (identity), consistent with the initial-apply path + U1 (PK ≠ unique)
            fm.IsRequired = field.IsRequired === true;
            fm.Direction = 'SourceToDest';
            fm.Status = toCreate.Status;
            fm.Priority = 0;
            if (await fm.Save()) result.Added++;
            else LogError(`[IntegrationSchemaEvolution] Failed to create field map '${field.Name}' on ${em.ExternalObjectName}: ${fm.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }

        // Vanished source fields → disable their field maps (data/columns kept)
        for (const name of plan.Disable) {
            const fm = existingByLower.get(name.toLowerCase());
            if (!fm) continue;
            fm.Status = 'Inactive';
            if (await fm.Save()) result.Disabled++;
            else LogError(`[IntegrationSchemaEvolution] Failed to disable field map '${fm.SourceFieldName}' on ${em.ExternalObjectName}: ${fm.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }

        return result;
    }

    // ── WEBHOOK HELPER ──────────────────────────────────────────────────

    private async sendWebhook(url: string, payload: Record<string, unknown>): Promise<void> {
        try {
            // SECURITY: the webhook URL is caller-supplied, so go through the SSRF guard —
            // SafeFetch validates the URL (and every redirect hop) resolves to a public address.
            const response = await SafeFetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            if (!response.ok) {
                await DrainResponseBody(response);
                console.error(`[Integration] Webhook POST to ${url} returned ${response.status}`);
            }
        } catch (e) {
            console.error(`[Integration] Webhook POST to ${url} failed:`, e);
        }
    }
}
