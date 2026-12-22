import { LogError } from "@memberjunction/core";
import { GraphQLDataProvider } from "./graphQLDataProvider";
import { gql } from "graphql-request";

/** Describes an object/table discovered in the external system */
export interface DiscoveredObjectResult {
    Name: string;
    Label: string;
    SupportsIncrementalSync: boolean;
    SupportsWrite: boolean;
}

/** Full-catalog picker item — every object the source system exposes, merged with MJ-side flags. */
export interface SourceObjectListItem {
    Name: string;
    Label: string;
    Description?: string | null;
    SupportsIncrementalSync: boolean;
    SupportsWrite: boolean;
    /** True when an IntegrationObject row already exists for this object. */
    AlreadyPersisted: boolean;
    /** IntegrationObject.ID — populated only when AlreadyPersisted is true. */
    IntegrationObjectID?: string | null;
    /** Vendor-flagged custom object (e.g. SF __c names). */
    IsCustom: boolean;
}

/**
 * Selection entry for ApplyAllBatch — supply either SourceObjectID (for
 * objects already in the IntegrationObject table) or SourceObjectName (for
 * freshly-picked objects from the full-catalog picker). When only Name is
 * provided and the connector is Salesforce, the server describes and
 * persists the object on the fly before building its schema.
 */
export interface SourceObjectSelectionInput {
    SourceObjectID?: string;
    SourceObjectName?: string;
    Fields?: string[];
}

export interface MapProgressInfo {
    EntityMapID: string;
    EntityName: string;
    Processed: number;
    Created: number;
    Updated: number;
    Deleted: number;
    Skipped: number;
    Errored: number;
    Completed: boolean;
}

export interface OperationProgressResult {
    Success: boolean;
    Message: string;
    OperationType?: string;
    IsRunning?: boolean;
    RunID?: string;
    Status?: string;
    CurrentEntity?: string;
    EntityMapsTotal?: number;
    EntityMapsCompleted?: number;
    RecordsProcessed?: number;
    RecordsCreated?: number;
    RecordsUpdated?: number;
    RecordsDeleted?: number;
    RecordsErrored?: number;
    RecordsSkipped?: number;
    Maps?: MapProgressInfo[];
    RSUStep?: string;
    RSURunning?: boolean;
    RSUStepIndex?: number;
    RSUStepTotal?: number;
    ElapsedMs?: number;
    StartedAt?: string;
}

export interface ActiveOperationInfo {
    Kind: string;
    Scope: string;
    Label: string;
    RunID?: string | null;
    StartedAt?: string | null;
    StepLabel?: string | null;
    StepIndex?: number | null;
    StepTotal?: number | null;
    RecordsCreated?: number | null;
    RecordsUpdated?: number | null;
    RecordsDeleted?: number | null;
    RecordsSkipped?: number | null;
    RecordsErrored?: number | null;
    Cancellable: boolean;
}

export interface ActiveOperationsResult {
    Success: boolean;
    Message: string;
    Operations?: ActiveOperationInfo[];
    MaintenanceLockReason?: string | null;
}

/** Describes a field on an external object */
export interface DiscoveredFieldResult {
    Name: string;
    Label: string;
    DataType: string;
    IsRequired: boolean;
    IsUniqueKey: boolean;
    IsReadOnly: boolean;
}

/** Result wrapper for discovery operations */
export interface DiscoveryResult<T> {
    Success: boolean;
    Message: string;
    Data: T;
}

/** Input for a schema preview object */
export interface SchemaPreviewObjectInput {
    SourceObjectName: string;
    SchemaName: string;
    TableName: string;
    EntityName: string;
}

/** A generated file from the schema preview */
export interface SchemaPreviewFile {
    FilePath: string;
    Content: string;
    Description: string;
}

/** Result of a schema preview operation */
export interface SchemaPreviewResult {
    Success: boolean;
    Message: string;
    Files: SchemaPreviewFile[];
    Warnings: string[];
}

/** A single preview record from the external system */
export interface PreviewRecordResult {
    /** JSON-serialized record fields */
    Data: string;
}

/** Result of a data preview operation */
export interface PreviewDataResult {
    Success: boolean;
    Message: string;
    Records: PreviewRecordResult[];
}

/** A default field mapping from the connector's default configuration */
export interface DefaultFieldMappingResult {
    SourceFieldName: string;
    DestinationFieldName: string;
    IsKeyField?: boolean;
}

/** A default object configuration from the connector */
export interface DefaultObjectConfigResult {
    SourceObjectName: string;
    TargetTableName: string;
    TargetEntityName: string;
    SyncEnabled: boolean;
    FieldMappings: DefaultFieldMappingResult[];
}

/** Result of getting a connector's default configuration */
export interface DefaultConfigResult {
    Success: boolean;
    Message: string;
    DefaultSchemaName?: string;
    DefaultObjects?: DefaultObjectConfigResult[];
}

/** Generic mutation result */
export interface MutationResult {
    Success: boolean;
    Message: string;
}

/** A single entity map created during Apply All */
export interface ApplyAllEntityMapCreated {
    SourceObjectName: string;
    EntityName: string;
    EntityMapID: string;
    FieldMapCount: number;
}

/** Result of the full automatic Apply All flow */
export interface ApplyAllResult {
    Success: boolean;
    Message: string;
    Steps?: Array<{ Name: string; Status: string; DurationMs: number; Message: string }>;
    EntityMapsCreated?: ApplyAllEntityMapCreated[];
    SyncRunID?: string;
    GitCommitSuccess?: boolean;
    APIRestarted?: boolean;
    Warnings?: string[];
}

/** Composite integration status for dashboard */
export interface IntegrationStatusResult {
    Success: boolean;
    Message: string;
    IsActive?: boolean;
    IntegrationName?: string;
    TotalEntityMaps?: number;
    ActiveEntityMaps?: number;
    LastRunStatus?: string;
    LastRunStartedAt?: string;
    LastRunEndedAt?: string;
    ScheduleEnabled?: boolean;
}

/** Connector capability flags */
export interface ConnectorCapabilitiesResult {
    Success: boolean;
    Message: string;
    SupportsGet?: boolean;
    SupportsCreate?: boolean;
    SupportsUpdate?: boolean;
    SupportsDelete?: boolean;
    SupportsSearch?: boolean;
}

/** Result of a connection test */
export interface ConnectionTestGraphQLResult {
    Success: boolean;
    Message: string;
    ServerVersion: string | null;
}

/** Structured result of safe connection deactivation (pause). */
export interface DeactivateConnectionResult extends MutationResult {
    SchedulesPaused?: number;
    InFlightSyncRunID?: string | null;
    CancelRequested?: boolean;
    CancelScope?: string;
}

/** Typed sync and discovery tuning settings per connection. */
export interface IntegrationSyncConfigInput {
    SyncConcurrency?: number;
    MaxConcurrency?: number;
    RateLimitTokensPerSec?: number;
    RateLimitBurst?: number;
    CrossLayerPipeline?: boolean;
    PartitionReconcile?: boolean;
    DiscoveryTimeBudgetMs?: number;
    FetchTimeoutMs?: number;
    DiscoveryBatchSize?: number;
    DiscoveryMaxRecords?: number;
    DeactivateAbsent?: boolean;
}

export interface IntegrationSyncConfigResult extends MutationResult, IntegrationSyncConfigInput {}

/** Connector-declared setting definition for dynamic settings UI rendering. */
export interface ConnectorSettingDefResult {
    Key: string;
    Label: string;
    Group: string;
    Type: string;
    Options?: string[] | null;
    DefaultJSON?: string | null;
    Min?: number | null;
    Max?: number | null;
    Tier: string;
    AppliesTo: string;
    Description: string;
    Sensitive: boolean;
}

export interface ConnectorSettingsSchemaResult extends MutationResult {
    Settings: ConnectorSettingDefResult[];
}

/** Observed overflow column candidate eligible for promotion to a real SQL column. */
export interface CustomColumnCandidateResult {
    EntityName: string;
    SourceKey: string;
    ColumnName: string;
    InferredType: string;
    NeedsColumn: boolean;
}

export interface CustomColumnCandidatesResult extends MutationResult {
    Candidates: CustomColumnCandidateResult[];
}

export interface PromoteCustomColumnsResult extends MutationResult {
    Promoted: boolean;
    ColumnsAdded: Array<{ EntityName: string; ColumnName: string }>;
    SchemaUpdatePending: boolean;
}

/** Scheduled job summary returned by IntegrationListSchedules. */
export interface IntegrationScheduleSummaryResult {
    ID: string;
    Name: string;
    Status?: string | null;
    CronExpression?: string | null;
    Timezone?: string | null;
    NextRunAt?: string | null;
    LastRunAt?: string | null;
    RunCount?: number | null;
    SuccessCount?: number | null;
    FailureCount?: number | null;
}

export interface ListSchedulesResult extends MutationResult {
    Schedules: IntegrationScheduleSummaryResult[];
}

/** Alias for {@link ActiveOperationInfo} retained for integration UI callers. */
export type ActiveOperationItem = ActiveOperationInfo;

/** Result of generating an on-demand Integration-as-Actions MJ Action. */
export interface IntegrationGenerateActionItem {
    Success: boolean;
    ActionID?: string | null;
    ActionName?: string | null;
    AlreadyExisted: boolean;
    Verb?: string | null;
    ObjectName?: string | null;
    Message: string;
}

export interface IntegrationGenerateActionResultOutput extends MutationResult {
    Results: IntegrationGenerateActionItem[];
}

/** Result of starting an asynchronous detached schema refresh. */
export interface StartSchemaRefreshResult extends MutationResult {
    RunID: string;
    InProgress: boolean;
    BlockedBy?: string | null;
}

/** Result of running schema evolution (widen-only DDL + discovery diff). */
export interface SchemaEvolutionResult extends MutationResult {
    HasChanges: boolean;
    AddedColumns?: number;
    ModifiedColumns?: number;
    Steps?: Array<{ Name: string; Status: string; DurationMs: number; Message: string }>;
    GitCommitSuccess?: boolean;
    APIRestarted?: boolean;
    Warnings?: string[];
    NewObjects?: string[];
    RemovedObjects?: string[];
    CascadeRemovedObjects?: string[];
}

/** Per-entity stats inside paginated sync history. */
export interface SyncRunEntityDetailItem {
    EntityName: string;
    InsertCount: number;
    UpdateCount: number;
    SkipCount: number;
    ErrorCount: number;
}

export interface SyncRunHistoryItem {
    ID: string;
    Status?: string | null;
    StartedAt?: string | null;
    EndedAt?: string | null;
    TotalRecords?: number | null;
    RunByUserID?: string | null;
    EntityDetails?: SyncRunEntityDetailItem[] | null;
}

export interface SyncHistoryPageResult extends MutationResult {
    Runs: SyncRunHistoryItem[];
    TotalKnown?: number | null;
    HasMore?: boolean | null;
}

/** Durable multi-kind run artifact summary (SyncRun, RSU, Discovery, ConnectorCreation). */
export interface IntegrationRunArtifactSummary {
    RunID: string;
    RunKind: string;
    IntegrationID?: string | null;
    CompanyIntegrationID?: string | null;
    CompanyIntegrationIDs?: string[] | null;
    ObjectName?: string | null;
    TriggerType?: string | null;
    StartedAt: string;
    IsInFlight: boolean;
    EventCount: number;
    Success?: boolean | null;
    ExitReason?: string | null;
    CompletedAt?: string | null;
    DurationMs?: number | null;
    LatestEventType?: string | null;
    LatestMessage?: string | null;
    WarningCount?: number | null;
    Warnings?: string[] | null;
    Counts?: {
        Processed?: number | null;
        Succeeded?: number | null;
        Failed?: number | null;
        Skipped?: number | null;
        TotalKnown?: number | null;
    } | null;
}

export interface IntegrationListRunsResult extends MutationResult {
    Runs: IntegrationRunArtifactSummary[];
    NextOffset?: number | null;
    HasMore?: boolean | null;
}

export interface IntegrationRunEventItem {
    Ts: string;
    Seq: number;
    EventType: string;
    Level?: string | null;
    Stage?: string | null;
    Message?: string | null;
    DataJSON?: string | null;
}

export interface IntegrationTailRunEventsResult extends MutationResult {
    Events: IntegrationRunEventItem[];
    LatestSeq: number;
    IsInFlight: boolean;
}

/**
 * Client for invoking integration discovery operations through GraphQL.
 * Follows the same pattern as GraphQLActionClient and GraphQLAIClient.
 *
 * @example
 * ```typescript
 * const client = new GraphQLIntegrationClient(graphQLProvider);
 *
 * // Discover objects in an external system
 * const objects = await client.DiscoverObjects(companyIntegrationID);
 *
 * // Discover fields on an object
 * const fields = await client.DiscoverFields(companyIntegrationID, 'Members');
 *
 * // Test connection
 * const test = await client.TestConnection(companyIntegrationID);
 * ```
 */
export class GraphQLIntegrationClient {
    private _dataProvider: GraphQLDataProvider;

    constructor(dataProvider: GraphQLDataProvider) {
        this._dataProvider = dataProvider;
    }

    /**
     * Discovers available objects/tables in the external system.
     * @param companyIntegrationID - ID of the CompanyIntegration record
     * @returns Discovery result containing an array of external objects
     */
    public async DiscoverObjects(
        companyIntegrationID: string
    ): Promise<DiscoveryResult<DiscoveredObjectResult[]>> {
        try {
            const query = gql`
                query IntegrationDiscoverObjects($companyIntegrationID: String!) {
                    IntegrationDiscoverObjects(companyIntegrationID: $companyIntegrationID) {
                        Success
                        Message
                        Objects {
                            Name
                            Label
                            SupportsIncrementalSync
                            SupportsWrite
                        }
                    }
                }
            `;

            const result = await this._dataProvider.ExecuteGQL(query, { companyIntegrationID });
            const response = result?.IntegrationDiscoverObjects;
            if (!response) {
                throw new Error("Invalid response from server");
            }

            return {
                Success: response.Success,
                Message: response.Message,
                Data: response.Objects ?? []
            };
        } catch (e) {
            return this.handleError<DiscoveredObjectResult[]>(e, []);
        }
    }

    /**
     * Discovers fields on a specific external object.
     * @param companyIntegrationID - ID of the CompanyIntegration record
     * @param objectName - Name of the external object to inspect
     * @returns Discovery result containing an array of field schemas
     */
    public async DiscoverFields(
        companyIntegrationID: string,
        objectName: string
    ): Promise<DiscoveryResult<DiscoveredFieldResult[]>> {
        try {
            const query = gql`
                query IntegrationDiscoverFields($companyIntegrationID: String!, $objectName: String!) {
                    IntegrationDiscoverFields(companyIntegrationID: $companyIntegrationID, objectName: $objectName) {
                        Success
                        Message
                        Fields {
                            Name
                            Label
                            DataType
                            IsRequired
                            IsUniqueKey
                            IsReadOnly
                        }
                    }
                }
            `;

            const result = await this._dataProvider.ExecuteGQL(query, { companyIntegrationID, objectName });
            const response = result?.IntegrationDiscoverFields;
            if (!response) {
                throw new Error("Invalid response from server");
            }

            return {
                Success: response.Success,
                Message: response.Message,
                Data: response.Fields ?? []
            };
        } catch (e) {
            return this.handleError<DiscoveredFieldResult[]>(e, []);
        }
    }

    /**
     * Tests connectivity to the external system for a given company integration.
     * @param companyIntegrationID - ID of the CompanyIntegration record
     * @returns Connection test result
     */
    public async TestConnection(
        companyIntegrationID: string
    ): Promise<ConnectionTestGraphQLResult> {
        try {
            const query = gql`
                query IntegrationTestConnection($companyIntegrationID: String!) {
                    IntegrationTestConnection(companyIntegrationID: $companyIntegrationID) {
                        Success
                        Message
                        ServerVersion
                    }
                }
            `;

            const result = await this._dataProvider.ExecuteGQL(query, { companyIntegrationID });
            const response = result?.IntegrationTestConnection;
            if (!response) {
                throw new Error("Invalid response from server");
            }

            return {
                Success: response.Success,
                Message: response.Message,
                ServerVersion: response.ServerVersion ?? null
            };
        } catch (e) {
            const error = e as Error;
            LogError(`Error testing integration connection: ${error}`);
            return {
                Success: false,
                Message: `Error: ${error.message}`,
                ServerVersion: null
            };
        }
    }

    /**
     * Generates a DDL preview for creating tables from discovered external objects.
     * @param companyIntegrationID - ID of the CompanyIntegration record
     * @param objects - Objects to generate DDL for, with target schema/table names
     * @param platform - Target database platform ('sqlserver' or 'postgresql')
     * @returns Schema preview result containing generated SQL files
     */
    public async SchemaPreview(
        companyIntegrationID: string,
        objects: SchemaPreviewObjectInput[],
        platform: string = 'sqlserver'
    ): Promise<SchemaPreviewResult> {
        try {
            const query = gql`
                query IntegrationSchemaPreview(
                    $companyIntegrationID: String!,
                    $objects: [SchemaPreviewObjectInput!]!,
                    $platform: String!
                ) {
                    IntegrationSchemaPreview(
                        companyIntegrationID: $companyIntegrationID,
                        objects: $objects,
                        platform: $platform
                    ) {
                        Success
                        Message
                        Files {
                            FilePath
                            Content
                            Description
                        }
                        Warnings
                    }
                }
            `;

            const result = await this._dataProvider.ExecuteGQL(query, {
                companyIntegrationID,
                objects,
                platform
            });
            const response = result?.IntegrationSchemaPreview;
            if (!response) {
                throw new Error("Invalid response from server");
            }

            return {
                Success: response.Success,
                Message: response.Message,
                Files: response.Files ?? [],
                Warnings: response.Warnings ?? []
            };
        } catch (e) {
            const error = e as Error;
            LogError(`Error generating schema preview: ${error}`);
            return {
                Success: false,
                Message: `Error: ${error.message}`,
                Files: [],
                Warnings: []
            };
        }
    }

    /**
     * Fetches a small sample of records from an external object for preview.
     * @param companyIntegrationID - ID of the CompanyIntegration record
     * @param objectName - Name of the external object to preview
     * @param limit - Maximum number of records to fetch (default 5, max 10)
     * @returns Preview data result containing parsed record objects
     */
    public async PreviewData(
        companyIntegrationID: string,
        objectName: string,
        limit: number = 5
    ): Promise<PreviewDataResult> {
        try {
            const query = gql`
                query IntegrationPreviewData(
                    $companyIntegrationID: String!,
                    $objectName: String!,
                    $limit: Float!
                ) {
                    IntegrationPreviewData(
                        companyIntegrationID: $companyIntegrationID,
                        objectName: $objectName,
                        limit: $limit
                    ) {
                        Success
                        Message
                        Records {
                            Data
                        }
                    }
                }
            `;

            const result = await this._dataProvider.ExecuteGQL(query, {
                companyIntegrationID,
                objectName,
                limit
            });
            const response = result?.IntegrationPreviewData;
            if (!response) {
                throw new Error("Invalid response from server");
            }

            return {
                Success: response.Success,
                Message: response.Message,
                Records: response.Records ?? []
            };
        } catch (e) {
            const error = e as Error;
            LogError(`Error previewing integration data: ${error}`);
            return {
                Success: false,
                Message: `Error: ${error.message}`,
                Records: []
            };
        }
    }

    /**
     * Gets the connector's default configuration for quick setup.
     * @param companyIntegrationID - ID of the CompanyIntegration record
     * @returns Default configuration with proposed schema, objects, and field mappings
     */
    public async GetDefaultConfig(
        companyIntegrationID: string
    ): Promise<DefaultConfigResult> {
        try {
            const query = gql`
                query IntegrationGetDefaultConfig($companyIntegrationID: String!) {
                    IntegrationGetDefaultConfig(companyIntegrationID: $companyIntegrationID) {
                        Success
                        Message
                        DefaultSchemaName
                        DefaultObjects {
                            SourceObjectName
                            TargetTableName
                            TargetEntityName
                            SyncEnabled
                            FieldMappings {
                                SourceFieldName
                                DestinationFieldName
                                IsKeyField
                            }
                        }
                    }
                }
            `;

            const result = await this._dataProvider.ExecuteGQL(query, { companyIntegrationID });
            const response = result?.IntegrationGetDefaultConfig;
            if (!response) {
                throw new Error("Invalid response from server");
            }

            return {
                Success: response.Success,
                Message: response.Message,
                DefaultSchemaName: response.DefaultSchemaName,
                DefaultObjects: response.DefaultObjects ?? []
            };
        } catch (e) {
            const error = e as Error;
            LogError(`Error getting default config: ${error}`);
            return {
                Success: false,
                Message: `Error: ${error.message}`
            };
        }
    }

    // ── Connection Lifecycle ──────────────────────────────────────────

    public async CreateConnection(input: {
        IntegrationID: string; CompanyID: string; CredentialTypeID: string;
        CredentialName: string; CredentialValues: string;
        ExternalSystemID?: string; Configuration?: string;
    }): Promise<MutationResult & { CompanyIntegrationID?: string; CredentialID?: string }> {
        try {
            const query = gql`mutation IntegrationCreateConnection($input: CreateConnectionInput!) {
                IntegrationCreateConnection(input: $input) { Success Message CompanyIntegrationID CredentialID }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, { input });
            return result?.IntegrationCreateConnection ?? { Success: false, Message: 'No response' };
        } catch (e) { return { Success: false, Message: (e as Error).message }; }
    }

    public async UpdateConnection(
        companyIntegrationID: string, credentialValues?: string, configuration?: string, externalSystemID?: string
    ): Promise<MutationResult> {
        try {
            const query = gql`mutation IntegrationUpdateConnection(
                $companyIntegrationID: String!, $credentialValues: String, $configuration: String, $externalSystemID: String
            ) {
                IntegrationUpdateConnection(companyIntegrationID: $companyIntegrationID, credentialValues: $credentialValues, configuration: $configuration, externalSystemID: $externalSystemID) { Success Message }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, { companyIntegrationID, credentialValues, configuration, externalSystemID });
            return result?.IntegrationUpdateConnection ?? { Success: false, Message: 'No response' };
        } catch (e) { return { Success: false, Message: (e as Error).message }; }
    }

    public async DeactivateConnection(companyIntegrationID: string): Promise<DeactivateConnectionResult> {
        try {
            const query = gql`mutation IntegrationDeactivateConnection($companyIntegrationID: String!) {
                IntegrationDeactivateConnection(companyIntegrationID: $companyIntegrationID) {
                    Success Message SchedulesPaused InFlightSyncRunID CancelRequested CancelScope
                }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, { companyIntegrationID });
            return result?.IntegrationDeactivateConnection ?? { Success: false, Message: 'No response' };
        } catch (e) { return { Success: false, Message: (e as Error).message }; }
    }

    public async ReactivateConnection(
        companyIntegrationID: string,
        runSchemaRefresh = false,
        awaitSchemaRefresh = false
    ): Promise<MutationResult> {
        try {
            const query = gql`mutation IntegrationReactivateConnection(
                $companyIntegrationID: String!, $runSchemaRefresh: Boolean!, $awaitSchemaRefresh: Boolean!
            ) {
                IntegrationReactivateConnection(
                    companyIntegrationID: $companyIntegrationID,
                    runSchemaRefresh: $runSchemaRefresh,
                    awaitSchemaRefresh: $awaitSchemaRefresh
                ) { Success Message }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, {
                companyIntegrationID,
                runSchemaRefresh,
                awaitSchemaRefresh
            });
            return result?.IntegrationReactivateConnection ?? { Success: false, Message: 'No response' };
        } catch (e) { return { Success: false, Message: (e as Error).message }; }
    }

    public async ProbeCredentials(
        integrationID: string,
        credentialValues: string
    ): Promise<ConnectionTestGraphQLResult> {
        try {
            const query = gql`query IntegrationProbeCredentials($integrationID: String!, $credentialValues: String!) {
                IntegrationProbeCredentials(integrationID: $integrationID, credentialValues: $credentialValues) {
                    Success Message ServerVersion
                }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, { integrationID, credentialValues });
            const response = result?.IntegrationProbeCredentials;
            if (!response) throw new Error('Invalid response from server');
            return {
                Success: response.Success,
                Message: response.Message,
                ServerVersion: response.ServerVersion ?? null
            };
        } catch (e) {
            return { Success: false, Message: (e as Error).message, ServerVersion: null };
        }
    }

    // ── Entity Maps ────────────────────────────────────────────────────

    public async CreateEntityMaps(
        companyIntegrationID: string, entityMaps: Array<{
            ExternalObjectName: string; EntityName?: string; EntityID?: string;
            SyncDirection?: string; Priority?: number;
            FieldMaps?: Array<{ SourceFieldName: string; DestinationFieldName: string; IsKeyField?: boolean; IsRequired?: boolean }>;
        }>
    ): Promise<MutationResult & { Created?: Array<{ EntityMapID: string; ExternalObjectName: string; FieldMapCount: number }> }> {
        try {
            const query = gql`mutation IntegrationCreateEntityMaps($companyIntegrationID: String!, $entityMaps: [EntityMapInput!]!) {
                IntegrationCreateEntityMaps(companyIntegrationID: $companyIntegrationID, entityMaps: $entityMaps) {
                    Success Message Created { EntityMapID ExternalObjectName FieldMapCount }
                }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, { companyIntegrationID, entityMaps });
            return result?.IntegrationCreateEntityMaps ?? { Success: false, Message: 'No response' };
        } catch (e) { return { Success: false, Message: (e as Error).message }; }
    }

    public async ListEntityMaps(companyIntegrationID: string): Promise<MutationResult & { EntityMaps?: Array<{ ID: string; Entity: string; ExternalObjectName: string; SyncDirection: string; Priority: number; Status: string }> }> {
        try {
            const query = gql`query IntegrationListEntityMaps($companyIntegrationID: String!) {
                IntegrationListEntityMaps(companyIntegrationID: $companyIntegrationID) { Success Message EntityMaps { ID Entity ExternalObjectName SyncDirection Priority Status } }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, { companyIntegrationID });
            return result?.IntegrationListEntityMaps ?? { Success: false, Message: 'No response' };
        } catch (e) { return { Success: false, Message: (e as Error).message }; }
    }

    public async UpdateEntityMaps(
        updates: Array<{ EntityMapID: string; SyncDirection?: string; Priority?: number; Status?: string }>
    ): Promise<MutationResult> {
        try {
            const query = gql`mutation IntegrationUpdateEntityMaps($updates: [EntityMapUpdateInput!]!) {
                IntegrationUpdateEntityMaps(updates: $updates) { Success Message }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, { updates });
            return result?.IntegrationUpdateEntityMaps ?? { Success: false, Message: 'No response' };
        } catch (e) { return { Success: false, Message: (e as Error).message }; }
    }

    public async DeleteEntityMaps(entityMapIDs: string[]): Promise<MutationResult> {
        try {
            const query = gql`mutation IntegrationDeleteEntityMaps($entityMapIDs: [String!]!) {
                IntegrationDeleteEntityMaps(entityMapIDs: $entityMapIDs) { Success Message }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, { entityMapIDs });
            return result?.IntegrationDeleteEntityMaps ?? { Success: false, Message: 'No response' };
        } catch (e) { return { Success: false, Message: (e as Error).message }; }
    }

    // ── Schema Pipeline ────────────────────────────────────────────────

    public async ApplySchema(
        companyIntegrationID: string, objects: SchemaPreviewObjectInput[],
        platform = 'sqlserver', skipGitCommit = false, skipRestart = false
    ): Promise<MutationResult & { Steps?: Array<{ Name: string; Status: string; DurationMs: number; Message: string }>; MigrationFilePath?: string; APIRestarted?: boolean; GitCommitSuccess?: boolean }> {
        try {
            const query = gql`mutation IntegrationApplySchema(
                $companyIntegrationID: String!, $objects: [SchemaPreviewObjectInput!]!, $platform: String!, $skipGitCommit: Boolean!, $skipRestart: Boolean!
            ) {
                IntegrationApplySchema(companyIntegrationID: $companyIntegrationID, objects: $objects, platform: $platform, skipGitCommit: $skipGitCommit, skipRestart: $skipRestart) {
                    Success Message Steps { Name Status DurationMs Message } MigrationFilePath APIRestarted GitCommitSuccess
                }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, { companyIntegrationID, objects, platform, skipGitCommit, skipRestart });
            return result?.IntegrationApplySchema ?? { Success: false, Message: 'No response' };
        } catch (e) { return { Success: false, Message: (e as Error).message }; }
    }

    /**
     * Batch apply schema for multiple connectors in one RSU pipeline run.
     * Sequential migrations, one CodeGen, one compile, one git PR, one restart.
     */
    public async ApplySchemaBatch(
        items: Array<{ CompanyIntegrationID: string; Objects: SchemaPreviewObjectInput[] }>,
        platform = 'sqlserver', skipGitCommit = false, skipRestart = false
    ): Promise<{
        Success: boolean;
        Message: string;
        Items?: Array<{ CompanyIntegrationID: string; Success: boolean; Message: string; Warnings?: string[] }>;
        Steps?: Array<{ Name: string; Status: string; DurationMs: number; Message: string }>;
        GitCommitSuccess?: boolean;
        APIRestarted?: boolean;
    }> {
        try {
            const query = gql`mutation IntegrationApplySchemaBatch(
                $items: [ApplySchemaBatchItemInput!]!, $platform: String!, $skipGitCommit: Boolean!, $skipRestart: Boolean!
            ) {
                IntegrationApplySchemaBatch(items: $items, platform: $platform, skipGitCommit: $skipGitCommit, skipRestart: $skipRestart) {
                    Success Message
                    Items { CompanyIntegrationID Success Message Warnings }
                    Steps { Name Status DurationMs Message }
                    GitCommitSuccess APIRestarted
                }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, { items, platform, skipGitCommit, skipRestart });
            return result?.IntegrationApplySchemaBatch ?? { Success: false, Message: 'No response' };
        } catch (e) { return { Success: false, Message: (e as Error).message }; }
    }

    /**
     * Lists every source object the external system exposes (e.g. all ~1,800
     * Salesforce sobjects), flagged with which ones already have
     * IntegrationObject rows. Cheap — one global describe call, no per-object
     * describes. Use this to populate a "pick any object" picker; per-object
     * describe happens lazily in ApplyAllBatch when the user actually selects.
     */
    public async ListSourceObjects(
        companyIntegrationID: string
    ): Promise<DiscoveryResult<SourceObjectListItem[]>> {
        try {
            const query = gql`
                query IntegrationListSourceObjects($companyIntegrationID: String!) {
                    IntegrationListSourceObjects(companyIntegrationID: $companyIntegrationID) {
                        Success
                        Message
                        Objects {
                            Name
                            Label
                            Description
                            SupportsIncrementalSync
                            SupportsWrite
                            AlreadyPersisted
                            IntegrationObjectID
                            IsCustom
                        }
                    }
                }
            `;
            const result = await this._dataProvider.ExecuteGQL(query, { companyIntegrationID });
            const response = result?.IntegrationListSourceObjects;
            if (!response) throw new Error('Invalid response from server');
            return {
                Success: response.Success,
                Message: response.Message,
                Data: response.Objects ?? [],
            };
        } catch (e) {
            return this.handleError<SourceObjectListItem[]>(e, []);
        }
    }

    /**
     * Batch Apply All: schema + entity maps + field maps + sync across one or more connectors.
     * Calls the IntegrationApplyAllBatch resolver.
     *
     * Each connector's SourceObjects entries can be ID-based (existing
     * IntegrationObject rows — HubSpot, YM, etc.) or Name-based (Salesforce's
     * full-catalog picker). For Salesforce Name-based selections the server
     * runs a filtered describe on just those objects, seeds IntegrationObject/
     * IntegrationObjectField rows from the describe output, then builds DDL.
     */
    public async ApplyAllBatch(
        connectors: Array<{ CompanyIntegrationID: string; SourceObjects: SourceObjectSelectionInput[] }>,
        startSync = true,
        fullSync = false,
        syncScope = 'created',
        platform = 'sqlserver',
        skipGitCommit = false,
        skipRestart = false
    ): Promise<ApplyAllResult> {
        try {
            const query = gql`mutation($input: ApplyAllBatchInput!, $platform: String!, $skipGitCommit: Boolean!, $skipRestart: Boolean!) {
                IntegrationApplyAllBatch(input: $input, platform: $platform, skipGitCommit: $skipGitCommit, skipRestart: $skipRestart) {
                    Success Message SuccessCount FailureCount
                    ConnectorResults { CompanyIntegrationID IntegrationName Success Message EntityMapsCreated { SourceObjectName EntityName EntityMapID FieldMapCount } SyncRunID Warnings }
                    PipelineSteps { Name Status DurationMs Message }
                    GitCommitSuccess APIRestarted
                }
            }`;
            const input = {
                Connectors: connectors.map(c => ({
                    CompanyIntegrationID: c.CompanyIntegrationID,
                    SourceObjects: c.SourceObjects.map(so => ({
                        SourceObjectID: so.SourceObjectID ?? null,
                        SourceObjectName: so.SourceObjectName ?? null,
                        Fields: so.Fields ?? null,
                    })),
                })),
                StartSync: startSync,
                FullSync: fullSync,
                SyncScope: syncScope
            };
            const batchResult = (await this._dataProvider.ExecuteGQL(query, { input, platform, skipGitCommit, skipRestart }))?.IntegrationApplyAllBatch;
            if (!batchResult) return { Success: false, Message: 'No response' };
            return {
                Success: batchResult.Success,
                Message: batchResult.Message,
                Steps: batchResult.PipelineSteps,
                GitCommitSuccess: batchResult.GitCommitSuccess,
                APIRestarted: batchResult.APIRestarted,
                EntityMapsCreated: batchResult.ConnectorResults?.[0]?.EntityMapsCreated,
                SyncRunID: batchResult.ConnectorResults?.[0]?.SyncRunID,
                Warnings: batchResult.ConnectorResults?.flatMap((r: { Warnings?: string[] }) => r.Warnings ?? [])
            };
        } catch (e) { return { Success: false, Message: (e as Error).message }; }
    }

    /**
     * Full automatic "Apply All" flow: auto-names schema/tables, runs RSU pipeline,
     * creates entity maps + field maps, and starts sync.
     * @param companyIntegrationID - ID of the CompanyIntegration
     * @param sourceObjectNames - List of source object names to apply
     * @param platform - Target database platform
     * @param skipGitCommit - Skip git commit step
     * @param skipRestart - Skip API restart step
     */
    public async ApplyAll(
        companyIntegrationID: string,
        sourceObjectNames: string[],
        platform = 'sqlserver',
        skipGitCommit = false,
        skipRestart = false
    ): Promise<ApplyAllResult> {
        try {
            const query = gql`mutation IntegrationApplyAll(
                $input: ApplyAllInput!, $platform: String!, $skipGitCommit: Boolean!, $skipRestart: Boolean!
            ) {
                IntegrationApplyAll(input: $input, platform: $platform, skipGitCommit: $skipGitCommit, skipRestart: $skipRestart) {
                    Success Message
                    Steps { Name Status DurationMs Message }
                    EntityMapsCreated { SourceObjectName EntityName EntityMapID FieldMapCount }
                    SyncRunID GitCommitSuccess APIRestarted Warnings
                }
            }`;
            const input = { CompanyIntegrationID: companyIntegrationID, SourceObjectNames: sourceObjectNames };
            const result = await this._dataProvider.ExecuteGQL(query, { input, platform, skipGitCommit, skipRestart });
            return result?.IntegrationApplyAll ?? { Success: false, Message: 'No response' };
        } catch (e) { return { Success: false, Message: (e as Error).message }; }
    }

    // ── Sync Execution ─────────────────────────────────────────────────

    public async StartSync(
        companyIntegrationID: string,
        webhookURL?: string,
        fullSync?: boolean,
        syncDirection?: 'Pull' | 'Push' | 'Bidirectional',
        entityMapIDs?: string[]
    ): Promise<MutationResult & { RunID?: string }> {
        try {
            const query = gql`mutation IntegrationStartSync(
                $companyIntegrationID: String!,
                $webhookURL: String,
                $fullSync: Boolean,
                $syncDirection: String,
                $entityMapIDs: [String!]
            ) {
                IntegrationStartSync(
                    companyIntegrationID: $companyIntegrationID,
                    webhookURL: $webhookURL,
                    fullSync: $fullSync,
                    syncDirection: $syncDirection,
                    entityMapIDs: $entityMapIDs
                ) { Success Message RunID }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, {
                companyIntegrationID,
                webhookURL,
                fullSync,
                syncDirection,
                entityMapIDs
            });
            return result?.IntegrationStartSync ?? { Success: false, Message: 'No response' };
        } catch (e) { return { Success: false, Message: (e as Error).message }; }
    }

    public async EnqueueSync(
        companyIntegrationID: string,
        fullSync = false,
        entityMapIDs?: string[],
        syncDirection?: 'Pull' | 'Push' | 'Bidirectional'
    ): Promise<MutationResult & { RunID?: string }> {
        try {
            const query = gql`mutation IntegrationEnqueueSync(
                $companyIntegrationID: String!,
                $fullSync: Boolean!,
                $entityMapIDs: [String!],
                $syncDirection: String
            ) {
                IntegrationEnqueueSync(
                    companyIntegrationID: $companyIntegrationID,
                    fullSync: $fullSync,
                    entityMapIDs: $entityMapIDs,
                    syncDirection: $syncDirection
                ) { Success Message RunID }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, {
                companyIntegrationID,
                fullSync,
                entityMapIDs,
                syncDirection
            });
            return result?.IntegrationEnqueueSync ?? { Success: false, Message: 'No response' };
        } catch (e) { return { Success: false, Message: (e as Error).message }; }
    }

    public async CancelSync(companyIntegrationID: string): Promise<MutationResult> {
        try {
            const query = gql`mutation IntegrationCancelSync($companyIntegrationID: String!) {
                IntegrationCancelSync(companyIntegrationID: $companyIntegrationID) { Success Message }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, { companyIntegrationID });
            return result?.IntegrationCancelSync ?? { Success: false, Message: 'No response' };
        } catch (e) { return { Success: false, Message: (e as Error).message }; }
    }

    // ── Scheduling ─────────────────────────────────────────────────────

    public async ListSchedules(companyIntegrationID: string): Promise<ListSchedulesResult> {
        try {
            const query = gql`query IntegrationListSchedules($companyIntegrationID: String!) {
                IntegrationListSchedules(companyIntegrationID: $companyIntegrationID) {
                    Success Message
                    Schedules { ID Name Status CronExpression Timezone NextRunAt LastRunAt RunCount SuccessCount FailureCount }
                }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, { companyIntegrationID });
            const res = result?.IntegrationListSchedules;
            if (!res) return { Success: false, Message: 'No response', Schedules: [] };
            return { Success: res.Success, Message: res.Message, Schedules: res.Schedules ?? [] };
        } catch (e) { return { Success: false, Message: (e as Error).message, Schedules: [] }; }
    }

    public async CreateSchedule(input: {
        CompanyIntegrationID: string; Name: string; CronExpression: string; Timezone?: string; Description?: string;
        SyncDirection?: 'Pull' | 'Push' | 'Bidirectional'; FullSync?: boolean;
        JobKind?: 'sync' | 'discovery'; DeactivateAbsent?: boolean;
    }): Promise<MutationResult & { ScheduledJobID?: string }> {
        try {
            const query = gql`mutation IntegrationCreateSchedule($input: CreateScheduleInput!) {
                IntegrationCreateSchedule(input: $input) { Success Message ScheduledJobID }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, { input });
            return result?.IntegrationCreateSchedule ?? { Success: false, Message: 'No response' };
        } catch (e) { return { Success: false, Message: (e as Error).message }; }
    }

    public async UpdateSchedule(scheduledJobID: string, cronExpression?: string, timezone?: string, name?: string): Promise<MutationResult> {
        try {
            const query = gql`mutation IntegrationUpdateSchedule($scheduledJobID: String!, $cronExpression: String, $timezone: String, $name: String) {
                IntegrationUpdateSchedule(scheduledJobID: $scheduledJobID, cronExpression: $cronExpression, timezone: $timezone, name: $name) { Success Message }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, { scheduledJobID, cronExpression, timezone, name });
            return result?.IntegrationUpdateSchedule ?? { Success: false, Message: 'No response' };
        } catch (e) { return { Success: false, Message: (e as Error).message }; }
    }

    public async ToggleSchedule(scheduledJobID: string, enabled: boolean): Promise<MutationResult> {
        try {
            const query = gql`mutation IntegrationToggleSchedule($scheduledJobID: String!, $enabled: Boolean!) {
                IntegrationToggleSchedule(scheduledJobID: $scheduledJobID, enabled: $enabled) { Success Message }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, { scheduledJobID, enabled });
            return result?.IntegrationToggleSchedule ?? { Success: false, Message: 'No response' };
        } catch (e) { return { Success: false, Message: (e as Error).message }; }
    }

    public async DeleteSchedule(scheduledJobID: string, companyIntegrationID?: string): Promise<MutationResult> {
        try {
            const query = gql`mutation IntegrationDeleteSchedule($scheduledJobID: String!, $companyIntegrationID: String) {
                IntegrationDeleteSchedule(scheduledJobID: $scheduledJobID, companyIntegrationID: $companyIntegrationID) { Success Message }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, { scheduledJobID, companyIntegrationID });
            return result?.IntegrationDeleteSchedule ?? { Success: false, Message: 'No response' };
        } catch (e) { return { Success: false, Message: (e as Error).message }; }
    }

    // ── Status & History ───────────────────────────────────────────────

    public async GetStatus(companyIntegrationID: string): Promise<IntegrationStatusResult> {
        try {
            const query = gql`query IntegrationGetStatus($companyIntegrationID: String!) {
                IntegrationGetStatus(companyIntegrationID: $companyIntegrationID) {
                    Success Message IsActive IntegrationName TotalEntityMaps ActiveEntityMaps
                    LastRunStatus LastRunStartedAt LastRunEndedAt ScheduleEnabled
                }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, { companyIntegrationID });
            return result?.IntegrationGetStatus ?? { Success: false, Message: 'No response' };
        } catch (e) { return { Success: false, Message: (e as Error).message }; }
    }

    public async GetSyncHistory(
        companyIntegrationID: string,
        limit = 25,
        offset = 0
    ): Promise<SyncHistoryPageResult> {
        try {
            const query = gql`query IntegrationGetSyncHistory($companyIntegrationID: String!, $limit: Float!, $offset: Float) {
                IntegrationGetSyncHistory(companyIntegrationID: $companyIntegrationID, limit: $limit, offset: $offset) {
                    Success Message TotalKnown HasMore
                    Runs {
                        ID Status StartedAt EndedAt TotalRecords RunByUserID
                        EntityDetails { EntityName InsertCount UpdateCount SkipCount ErrorCount }
                    }
                }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, { companyIntegrationID, limit, offset });
            const res = result?.IntegrationGetSyncHistory;
            if (!res) return { Success: false, Message: 'No response', Runs: [] };
            return {
                Success: res.Success,
                Message: res.Message,
                Runs: res.Runs ?? [],
                TotalKnown: res.TotalKnown ?? null,
                HasMore: res.HasMore ?? false
            };
        } catch (e) { return { Success: false, Message: (e as Error).message, Runs: [] }; }
    }

    public async GetActiveOperations(companyIntegrationID: string): Promise<ActiveOperationsResult> {
        try {
            const query = gql`query IntegrationGetActiveOperations($companyIntegrationID: String!) {
                IntegrationGetActiveOperations(companyIntegrationID: $companyIntegrationID) {
                    Success Message MaintenanceLockReason
                    Operations {
                        Kind Scope Label RunID StartedAt StepLabel StepIndex StepTotal
                        RecordsCreated RecordsUpdated RecordsDeleted RecordsSkipped RecordsErrored Cancellable
                    }
                }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, { companyIntegrationID });
            const res = result?.IntegrationGetActiveOperations;
            if (!res) return { Success: false, Message: 'No response', Operations: [] };
            return {
                Success: res.Success,
                Message: res.Message,
                Operations: res.Operations ?? [],
                MaintenanceLockReason: res.MaintenanceLockReason ?? null
            };
        } catch (e) { return { Success: false, Message: (e as Error).message, Operations: [] }; }
    }

    public async ListRuns(options?: {
        companyIntegrationID?: string;
        runKind?: string;
        inFlightOnly?: boolean;
        limit?: number;
        offset?: number;
    }): Promise<IntegrationListRunsResult> {
        try {
            const query = gql`query IntegrationListRuns(
                $companyIntegrationID: String, $runKind: String, $inFlightOnly: Boolean, $limit: Float, $offset: Float
            ) {
                IntegrationListRuns(
                    companyIntegrationID: $companyIntegrationID,
                    runKind: $runKind,
                    inFlightOnly: $inFlightOnly,
                    limit: $limit,
                    offset: $offset
                ) {
                    Success Message NextOffset HasMore
                    Runs {
                        RunID RunKind IntegrationID CompanyIntegrationID CompanyIntegrationIDs
                        ObjectName TriggerType StartedAt IsInFlight EventCount Success ExitReason
                        CompletedAt DurationMs LatestEventType LatestMessage WarningCount Warnings
                        Counts { Processed Succeeded Failed Skipped TotalKnown }
                    }
                }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, {
                companyIntegrationID: options?.companyIntegrationID,
                runKind: options?.runKind,
                inFlightOnly: options?.inFlightOnly,
                limit: options?.limit ?? 50,
                offset: options?.offset ?? 0
            });
            const res = result?.IntegrationListRuns;
            if (!res) return { Success: false, Message: 'No response', Runs: [] };
            return {
                Success: res.Success,
                Message: res.Message,
                Runs: res.Runs ?? [],
                NextOffset: res.NextOffset ?? null,
                HasMore: res.HasMore ?? false
            };
        } catch (e) { return { Success: false, Message: (e as Error).message, Runs: [] }; }
    }

    public async TailRunEvents(runID: string, sinceSeq = 0): Promise<IntegrationTailRunEventsResult> {
        try {
            const query = gql`query IntegrationTailRunEvents($runID: String!, $sinceSeq: Float!) {
                IntegrationTailRunEvents(runID: $runID, sinceSeq: $sinceSeq) {
                    Success Message LatestSeq IsInFlight
                    Events { Ts Seq EventType Level Stage Message DataJSON }
                }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, { runID, sinceSeq });
            const res = result?.IntegrationTailRunEvents;
            if (!res) return { Success: false, Message: 'No response', Events: [], LatestSeq: sinceSeq, IsInFlight: false };
            return {
                Success: res.Success,
                Message: res.Message,
                Events: res.Events ?? [],
                LatestSeq: res.LatestSeq ?? sinceSeq,
                IsInFlight: res.IsInFlight ?? false
            };
        } catch (e) { return { Success: false, Message: (e as Error).message, Events: [], LatestSeq: sinceSeq, IsInFlight: false }; }
    }

    // ── Sync Config, Settings Schema, Overflow Promotion, Schema Evolution & Actions ──

    public async GetSyncConfig(companyIntegrationID: string): Promise<IntegrationSyncConfigResult> {
        try {
            const query = gql`query IntegrationGetSyncConfig($companyIntegrationID: String!) {
                IntegrationGetSyncConfig(companyIntegrationID: $companyIntegrationID) {
                    Success Message SyncConcurrency MaxConcurrency RateLimitTokensPerSec RateLimitBurst
                    CrossLayerPipeline PartitionReconcile DiscoveryTimeBudgetMs FetchTimeoutMs
                    DiscoveryBatchSize DiscoveryMaxRecords DeactivateAbsent
                }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, { companyIntegrationID });
            return result?.IntegrationGetSyncConfig ?? { Success: false, Message: 'No response' };
        } catch (e) { return { Success: false, Message: (e as Error).message }; }
    }

    public async SetSyncConfig(
        companyIntegrationID: string,
        config: IntegrationSyncConfigInput
    ): Promise<IntegrationSyncConfigResult> {
        try {
            const query = gql`mutation IntegrationSetSyncConfig($companyIntegrationID: String!, $config: IntegrationSyncConfigInput!) {
                IntegrationSetSyncConfig(companyIntegrationID: $companyIntegrationID, config: $config) {
                    Success Message SyncConcurrency MaxConcurrency RateLimitTokensPerSec RateLimitBurst
                    CrossLayerPipeline PartitionReconcile DiscoveryTimeBudgetMs FetchTimeoutMs
                    DiscoveryBatchSize DiscoveryMaxRecords DeactivateAbsent
                }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, { companyIntegrationID, config });
            return result?.IntegrationSetSyncConfig ?? { Success: false, Message: 'No response' };
        } catch (e) { return { Success: false, Message: (e as Error).message }; }
    }

    public async GetConnectorSettingsSchema(companyIntegrationID: string): Promise<ConnectorSettingsSchemaResult> {
        try {
            const query = gql`query IntegrationGetConnectorSettingsSchema($companyIntegrationID: String!) {
                IntegrationGetConnectorSettingsSchema(companyIntegrationID: $companyIntegrationID) {
                    Success Message
                    Settings { Key Label Group Type Options DefaultJSON Min Max Tier AppliesTo Description Sensitive }
                }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, { companyIntegrationID });
            const res = result?.IntegrationGetConnectorSettingsSchema;
            if (!res) return { Success: false, Message: 'No response', Settings: [] };
            return { Success: res.Success, Message: res.Message, Settings: res.Settings ?? [] };
        } catch (e) { return { Success: false, Message: (e as Error).message, Settings: [] }; }
    }

    public async ListCustomColumnCandidates(
        companyIntegrationID: string,
        entityName?: string
    ): Promise<CustomColumnCandidatesResult> {
        try {
            const query = gql`query IntegrationListCustomColumnCandidates($companyIntegrationID: String!, $entityName: String) {
                IntegrationListCustomColumnCandidates(companyIntegrationID: $companyIntegrationID, entityName: $entityName) {
                    Success Message
                    Candidates { EntityName SourceKey ColumnName InferredType NeedsColumn }
                }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, { companyIntegrationID, entityName });
            const res = result?.IntegrationListCustomColumnCandidates;
            if (!res) return { Success: false, Message: 'No response', Candidates: [] };
            return { Success: res.Success, Message: res.Message, Candidates: res.Candidates ?? [] };
        } catch (e) { return { Success: false, Message: (e as Error).message, Candidates: [] }; }
    }

    public async PromoteCustomColumns(
        companyIntegrationID: string,
        entityNames?: string[]
    ): Promise<PromoteCustomColumnsResult> {
        try {
            const query = gql`mutation IntegrationPromoteCustomColumns($companyIntegrationID: String!, $entityNames: [String!]) {
                IntegrationPromoteCustomColumns(companyIntegrationID: $companyIntegrationID, entityNames: $entityNames) {
                    Success Message Promoted SchemaUpdatePending
                    ColumnsAdded { EntityName ColumnName }
                }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, { companyIntegrationID, entityNames });
            const res = result?.IntegrationPromoteCustomColumns;
            if (!res) return { Success: false, Message: 'No response', Promoted: false, ColumnsAdded: [], SchemaUpdatePending: false };
            return {
                Success: res.Success,
                Message: res.Message,
                Promoted: res.Promoted ?? false,
                ColumnsAdded: res.ColumnsAdded ?? [],
                SchemaUpdatePending: res.SchemaUpdatePending ?? false
            };
        } catch (e) { return { Success: false, Message: (e as Error).message, Promoted: false, ColumnsAdded: [], SchemaUpdatePending: false }; }
    }

    public async GenerateAction(
        integrationName: string,
        objectName: string,
        verb?: 'Get' | 'Create' | 'Update' | 'Delete' | 'Search' | 'List'
    ): Promise<IntegrationGenerateActionResultOutput> {
        try {
            const query = gql`mutation IntegrationGenerateAction($integrationName: String!, $objectName: String!, $verb: String) {
                IntegrationGenerateAction(integrationName: $integrationName, objectName: $objectName, verb: $verb) {
                    Success Message
                    Results { Success ActionID ActionName AlreadyExisted Verb ObjectName Message }
                }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, { integrationName, objectName, verb });
            const res = result?.IntegrationGenerateAction;
            if (!res) return { Success: false, Message: 'No response', Results: [] };
            return { Success: res.Success, Message: res.Message, Results: res.Results ?? [] };
        } catch (e) { return { Success: false, Message: (e as Error).message, Results: [] }; }
    }

    public async StartSchemaRefresh(
        companyIntegrationID: string,
        universalPKConvention?: string
    ): Promise<StartSchemaRefreshResult> {
        try {
            const query = gql`mutation IntegrationStartSchemaRefresh($companyIntegrationID: String!, $universalPKConvention: String) {
                IntegrationStartSchemaRefresh(companyIntegrationID: $companyIntegrationID, universalPKConvention: $universalPKConvention) {
                    Success Message RunID InProgress BlockedBy
                }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, { companyIntegrationID, universalPKConvention });
            return result?.IntegrationStartSchemaRefresh ?? { Success: false, Message: 'No response', RunID: 'not-started', InProgress: false };
        } catch (e) { return { Success: false, Message: (e as Error).message, RunID: 'not-started', InProgress: false }; }
    }

    public async SchemaEvolution(
        companyIntegrationID: string,
        options?: {
            platform?: string;
            skipGitCommit?: boolean;
            skipRestart?: boolean;
            autoEnableNewObjects?: boolean;
            autoEnableNewColumns?: boolean;
            deactivateAbsent?: boolean;
            cascadeRemoveDependents?: boolean;
            acceptCustomColumns?: string[];
        }
    ): Promise<SchemaEvolutionResult> {
        try {
            const query = gql`mutation IntegrationSchemaEvolution(
                $companyIntegrationID: String!,
                $platform: String!,
                $skipGitCommit: Boolean!,
                $skipRestart: Boolean!,
                $autoEnableNewObjects: Boolean!,
                $autoEnableNewColumns: Boolean!,
                $deactivateAbsent: Boolean,
                $cascadeRemoveDependents: Boolean!,
                $acceptCustomColumns: [String!]!
            ) {
                IntegrationSchemaEvolution(
                    companyIntegrationID: $companyIntegrationID,
                    platform: $platform,
                    skipGitCommit: $skipGitCommit,
                    skipRestart: $skipRestart,
                    autoEnableNewObjects: $autoEnableNewObjects,
                    autoEnableNewColumns: $autoEnableNewColumns,
                    deactivateAbsent: $deactivateAbsent,
                    cascadeRemoveDependents: $cascadeRemoveDependents,
                    acceptCustomColumns: $acceptCustomColumns
                ) {
                    Success Message HasChanges AddedColumns ModifiedColumns GitCommitSuccess APIRestarted
                    Warnings NewObjects RemovedObjects CascadeRemovedObjects
                    Steps { Name Status DurationMs Message }
                }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, {
                companyIntegrationID,
                platform: options?.platform ?? 'sqlserver',
                skipGitCommit: options?.skipGitCommit ?? false,
                skipRestart: options?.skipRestart ?? false,
                autoEnableNewObjects: options?.autoEnableNewObjects ?? false,
                autoEnableNewColumns: options?.autoEnableNewColumns ?? false,
                deactivateAbsent: options?.deactivateAbsent,
                cascadeRemoveDependents: options?.cascadeRemoveDependents ?? false,
                acceptCustomColumns: options?.acceptCustomColumns ?? []
            });
            return result?.IntegrationSchemaEvolution ?? { Success: false, Message: 'No response', HasChanges: false };
        } catch (e) { return { Success: false, Message: (e as Error).message, HasChanges: false }; }
    }

    public async GetSyncProgress(companyIntegrationID: string): Promise<OperationProgressResult> {
        try {
            const query = gql`query IntegrationGetSyncProgress($companyIntegrationID: String!) {
                IntegrationGetSyncProgress(companyIntegrationID: $companyIntegrationID) {
                    Success Message OperationType IsRunning RunID Status CurrentEntity
                    EntityMapsTotal EntityMapsCompleted
                    RecordsProcessed RecordsCreated RecordsUpdated RecordsDeleted RecordsErrored RecordsSkipped
                    Maps { EntityMapID EntityName Processed Created Updated Deleted Skipped Errored Completed }
                    RSUStep RSURunning RSUStepIndex RSUStepTotal ElapsedMs StartedAt
                }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, { companyIntegrationID });
            return result?.IntegrationGetSyncProgress ?? { Success: false, Message: 'No response' };
        } catch (e) { return { Success: false, Message: (e as Error).message }; }
    }

    // ── Connector Capabilities ─────────────────────────────────────────

    public async GetConnectorCapabilities(companyIntegrationID: string): Promise<ConnectorCapabilitiesResult> {
        try {
            const query = gql`query IntegrationGetConnectorCapabilities($companyIntegrationID: String!) {
                IntegrationGetConnectorCapabilities(companyIntegrationID: $companyIntegrationID) {
                    Success Message SupportsGet SupportsCreate SupportsUpdate SupportsDelete SupportsSearch
                }
            }`;
            const result = await this._dataProvider.ExecuteGQL(query, { companyIntegrationID });
            return result?.IntegrationGetConnectorCapabilities ?? { Success: false, Message: 'No response' };
        } catch (e) { return { Success: false, Message: (e as Error).message }; }
    }

    private handleError<T>(e: unknown, defaultData: T): DiscoveryResult<T> {
        const error = e as Error;
        LogError(`Error in integration discovery: ${error}`);
        return {
            Success: false,
            Message: `Error: ${error.message}`,
            Data: defaultData
        };
    }
}
