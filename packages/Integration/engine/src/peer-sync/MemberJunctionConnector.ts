import { createRequire } from 'node:module';
import {
    CompositeKey,
    DatabaseProviderBase,
    IMetadataProvider,
    IRunViewProvider,
    Metadata,
    RunView,
    UserInfo,
} from '@memberjunction/core';
import type {
    MJCompanyIntegrationEntity,
    MJCompanyIntegrationRecordMapEntity,
    MJCompanyIntegrationSyncWatermarkEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, NormalizeUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { RecordMapBatch, type ExistingRecordMap } from '../RecordMapBatch.js';
import { QuoteTextLiteral } from '../prefetchFilter.js';
import { HasPullEligibleFieldMaps } from '../FieldMapEligibility.js';
import {
    BaseIntegrationConnector,
    type ConnectionTestResult,
    type ConnectorPipelineContext,
    type ExternalFieldSchema,
    type ExternalObjectSchema,
    type FetchBatchResult,
    type FetchContext,
} from '../BaseIntegrationConnector.js';
import type {
    ICompanyIntegrationEntityMap,
    ICompanyIntegrationFieldMap,
} from '../entity-types.js';
import type {
    DefaultFieldMapping,
    EntityMapSyncResult,
    ExternalRecord,
    SyncResult,
} from '../types.js';
import {
    AssertSyncUserSeesEveryChange,
    BuildCompositeWatermarkWhereClause,
    CoalesceRecordChanges,
    PlanPeerEntityOrder,
} from './ChangeSetPlanner.js';
import { PeerSyncApplier } from './PeerSyncApplier.js';
import { ComputePairingID, SchemaPlanner } from './SchemaPlanner.js';
import { DEFAULT_PEER_SYNC_CONFIG } from './types.js';
import type {
    IPeerSyncDuplicateCandidateFinder,
    IPeerSyncSchemaEvolutionRunner,
    IPeerSyncTransport,
    IPeerSyncVectorIndexer,
    PeerApplyRecordResult,
    PeerChangeCursor,
    PeerDatabaseEngine,
    PeerDeferredFKUpdate,
    PeerManifest,
    PeerRecordChangeEntry,
    PeerSyncConfiguration,
    SchemaReconciliationPlan,
} from './types.js';

interface OutboundMapping {
    localID: string;
    remoteID: string;
}

interface OutboundMapContext {
    rv: RunView;
    md: IMetadataProvider;
    entityMap: ICompanyIntegrationEntityMap;
    contextUser: UserInfo;
}

/**
 * Dependency injection overrides for `MemberJunctionConnector` (used in multi-instance
 * pipelines and deterministic unit tests).
 */
export interface MemberJunctionConnectorDependencies {
    Transport?: IPeerSyncTransport;
    LocalInstanceID?: string;
    LocalInstanceName?: string;
    LocalMJCoreVersion?: string;
    LocalDatabaseEngine?: PeerDatabaseEngine;
    DuplicateFinder?: IPeerSyncDuplicateCandidateFinder;
    VectorIndexer?: IPeerSyncVectorIndexer;
    SchemaEvolutionRunner?: IPeerSyncSchemaEvolutionRunner;
    MetadataProvider?: IMetadataProvider;
    RunViewProvider?: IRunViewProvider;
}

/**
 * First-class MemberJunction-to-MemberJunction connector (`MemberJunctionConnector`).
 *
 * Implements the 4-phase MJ Peer Sync architecture:
 * 1. Handshake & Symmetric Pairing ID (`ComputePairingID`)
 * 2. Schema Fingerprint Comparison & Drift Policy Enforcement (`SchemaPlanner`)
 * 3. Dependency-Ordered Pull with Two-Pass Nullable FK Cycle Breaking & 5-Step Hybrid Identity Gate
 * 4. Dependency-Ordered Push with Change Set Coalescing & Loop-Preventing `SyncContext`
 */
@RegisterClass(BaseIntegrationConnector, 'MemberJunctionConnector')
export class MemberJunctionConnector extends BaseIntegrationConnector {
    private deps: MemberJunctionConnectorDependencies;
    private readonly schemaPlanner = new SchemaPlanner();
    private readonly applier = new PeerSyncApplier();

    constructor(deps?: MemberJunctionConnectorDependencies) {
        super();
        this.deps = deps ?? {};
    }

    /**
     * Configures optional runtime dependencies (transport, duplicate detector, vector indexer, providers).
     */
    public ConfigureDependencies(deps: MemberJunctionConnectorDependencies): void {
        this.deps = { ...this.deps, ...deps };
    }

    public override get IntegrationName(): string {
        return 'MemberJunction Peer Sync';
    }

    public override get SupportsGet(): boolean {
        return true;
    }

    public override get SupportsCreate(): boolean {
        return true;
    }

    public override get SupportsUpdate(): boolean {
        return true;
    }

    public override get SupportsDelete(): boolean {
        return true;
    }

    public override get MonotonicWatermark(): boolean {
        return true;
    }

    public override get DiscoveryIsAuthoritative(): boolean {
        return true;
    }

    /**
     * Phase 1 Handshake: verifies connectivity to the remote MemberJunction peer
     * and validates `PeerManifest`.
     */
    public async TestConnection(
        companyIntegration: MJCompanyIntegrationEntity,
        _contextUser: UserInfo
    ): Promise<ConnectionTestResult> {
        try {
            const peerConfig = this.parsePeerConfiguration(companyIntegration);
            const transport = this.resolveTransport(peerConfig);
            const manifest = await transport.GetManifest();
            return {
                Success: true,
                Message:
                    `Connected to MJ peer '${manifest.InstanceName}' ` +
                    `(InstanceID=${manifest.InstanceID}, Engine=${manifest.DatabaseEngine}, Core=${manifest.MJCoreVersion})`,
                ServerVersion: manifest.MJCoreVersion,
            };
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            return {
                Success: false,
                Message: `Failed to connect to MJ peer: ${msg}`,
            };
        }
    }

    /**
     * Discovers sync-eligible entities exposed by the remote MemberJunction peer.
     */
    public async DiscoverObjects(
        companyIntegration: MJCompanyIntegrationEntity,
        _contextUser: UserInfo
    ): Promise<ExternalObjectSchema[]> {
        const peerConfig = this.parsePeerConfiguration(companyIntegration);
        const transport = this.resolveTransport(peerConfig);
        const manifest = await transport.GetManifest();
        const fingerprints = await transport.GetSchemaFingerprint(manifest.AllowedEntityNames);

        return fingerprints.map(fp => ({
            Name: fp.EntityName,
            Label: fp.EntityName,
            Description: `MemberJunction entity ${fp.BaseTable} (${fp.SchemaName}.${fp.BaseView})`,
            SupportsIncrementalSync: fp.TrackRecordChanges,
            SupportsWrite: true,
        }));
    }

    /**
     * Discovers fields on a specific remote MemberJunction entity via its schema fingerprint.
     */
    public async DiscoverFields(
        companyIntegration: MJCompanyIntegrationEntity,
        objectName: string,
        _contextUser: UserInfo
    ): Promise<ExternalFieldSchema[]> {
        const peerConfig = this.parsePeerConfiguration(companyIntegration);
        const transport = this.resolveTransport(peerConfig);
        const fingerprints = await transport.GetSchemaFingerprint([objectName]);
        const fp = fingerprints[0];
        if (!fp) {
            return [];
        }

        return fp.Fields.map(f => ({
            Name: f.Name,
            Label: f.Name,
            DataType: f.SQLFullType || f.Type,
            IsRequired: !f.AllowsNull && f.DefaultValue == null && !f.IsPrimaryKey,
            AllowsNull: f.AllowsNull,
            IsPrimaryKey: f.IsPrimaryKey,
            IsUniqueKey: f.IsPrimaryKey,
            IsReadOnly: f.Name.startsWith('__mj_'),
            IsForeignKey: f.RelatedEntityName != null,
            ForeignKeyTarget: f.RelatedEntityName,
            MaxLength: f.MaxLength,
            Precision: f.Precision,
            Scale: f.Scale,
            DefaultValue: f.DefaultValue,
        }));
    }

    /**
     * Returns 1:1 same-name field mappings when both peers share the MJ entity.
     */
    public override GetDefaultFieldMappings(
        _objectName: string,
        entityName: string
    ): DefaultFieldMapping[] {
        const md = this.deps.MetadataProvider ?? Metadata.Provider;
        const entityInfo = md.EntityByName(entityName);
        if (!entityInfo) return [];

        return entityInfo.Fields.filter(
            f => !f.IsPrimaryKey && !f.ReadOnly && !f.Name.startsWith('__mj_')
        ).map(f => ({
            SourceFieldName: f.Name,
            DestinationFieldName: f.Name,
            IsKeyField: false,
            IsRequired: !f.AllowsNull && !f.HasDefaultValue,
        }));
    }

    /**
     * Standard single-object `FetchChanges` implementation for callers that invoke
     * `FetchChanges` directly outside `RunPipeline`.
     */
    public async FetchChanges(ctx: FetchContext): Promise<FetchBatchResult> {
        const peerConfig = this.parsePeerConfiguration(ctx.CompanyIntegration);
        const transport = this.resolveTransport(peerConfig);
        const manifest = await transport.GetManifest();
        const localInstanceID = this.resolveLocalInstanceID(peerConfig);
        const pairingID = ComputePairingID(localInstanceID, manifest.InstanceID);
        const cursor = this.parseCursorWatermark(ctx.WatermarkValue);

        const response = await transport.FetchChangeBatch({
            PairingID: pairingID,
            RequesterInstanceID: localInstanceID,
            EntityName: ctx.ObjectName,
            SinceCursor: cursor,
            BatchSize: ctx.BatchSize || peerConfig.BatchSize,
        });

        const records: ExternalRecord[] = response.Changes.map(change => ({
            ExternalID: change.SourceRecordID,
            ObjectType: change.EntityName,
            Fields: change.RecordData,
            ModifiedAt: new Date(change.LatestChangedAt),
            IsDeleted: change.Operation === 'Delete',
        }));

        return {
            Records: records,
            HasMore: response.HasMore,
            NewWatermarkValue: response.NextCursor
                ? JSON.stringify(response.NextCursor)
                : ctx.WatermarkValue ?? undefined,
        };
    }

    /**
     * Whole-run Peer Sync pipeline invoked by `IntegrationEngine.executeEntityMaps`.
     *
     * Executes:
     * 1. Handshake & Symmetric Pairing ID
     * 2. Schema Fingerprint Reconciliation & Drift Policy Enforcement
     * 3. Dependency-Ordered Pull (Tarjan SCC + Two-Pass Nullable FK Deferral)
     * 4. Dependency-Ordered Push (Coalesced `MJ: Record Changes` where `Source <> 'Sync'`)
     */
    public async RunPipeline(context: ConnectorPipelineContext): Promise<SyncResult> {
        const md = this.deps.MetadataProvider ?? Metadata.Provider;
        const peerConfig = this.parsePeerConfiguration(context.CompanyIntegration);
        const transport = this.resolveTransport(peerConfig);
        const localManifest = this.buildLocalManifest(peerConfig, context.EntityMaps);
        const remoteManifest = await transport.GetManifest();
        const pairingID = ComputePairingID(localManifest.InstanceID, remoteManifest.InstanceID);

        // Phase 2: Schema Fingerprint Comparison & Reconciliation
        const activeMaps = context.EntityMaps.filter(
            em => em.SyncEnabled && em.Status === 'Active'
        );
        const entityNames = activeMaps.map(em => em.Entity || em.ExternalObjectName);
        const localFingerprints = this.schemaPlanner.ExtractLocalSchemaFingerprints(
            entityNames,
            md
        );
        const remoteFingerprints = await transport.GetSchemaFingerprint(
            activeMaps.map(em => em.ExternalObjectName || em.Entity)
        );

        const schemaPlan = this.schemaPlanner.BuildReconciliationPlan(
            localManifest,
            remoteManifest,
            localFingerprints,
            remoteFingerprints
        );

        await this.enforceSchemaDriftPolicy(
            schemaPlan,
            peerConfig,
            context.ContextUser
        );

        const blockedSet = new Set(schemaPlan.BlockedEntities.map(n => n.toLowerCase()));
        const eligibleMaps = activeMaps.filter(
            em => !blockedSet.has((em.Entity || em.ExternalObjectName).toLowerCase())
        );

        // Plan entity-level dependency order via Tarjan SCC + two-pass nullable FK cycle breaking
        const dependencyPlan = PlanPeerEntityOrder(
            eligibleMaps.map(em => em.EntityID),
            md
        );

        if (dependencyPlan.UnresolvableCycles.length > 0) {
            throw new Error(
                `Unresolvable non-nullable foreign key cycle detected across entities: ` +
                dependencyPlan.UnresolvableCycles.map(c => c.join(' -> ')).join('; ')
            );
        }

        const mapByNormEntityID = new Map<string, ICompanyIntegrationEntityMap>();
        for (const em of eligibleMaps) {
            mapByNormEntityID.set(NormalizeUUID(em.EntityID), em);
        }

        const orderedMaps: ICompanyIntegrationEntityMap[] = [];
        for (const entityID of dependencyPlan.OrderedEntityIDs) {
            const em = mapByNormEntityID.get(NormalizeUUID(entityID));
            if (em) orderedMaps.push(em);
        }

        const deferredFieldsByEntityID = new Map<string, string[]>();
        for (const edge of dependencyPlan.DeferredNullableFields) {
            const normFrom = NormalizeUUID(edge.FromEntityID);
            const list = deferredFieldsByEntityID.get(normFrom) ?? [];
            list.push(edge.FieldName);
            deferredFieldsByEntityID.set(normFrom, list);
        }

        const entityMapResults: EntityMapSyncResult[] = [];
        let totalProcessed = 0;
        let totalCreated = 0;
        let totalUpdated = 0;
        let totalDeleted = 0;
        let totalErrored = 0;
        let totalSkipped = 0;

        // Phase 3 & 4: Dependency-Ordered Pull & Push (Pass 1 + Pass 2 Deferred FKs)
        const localIntegrationID = context.CompanyIntegration.IntegrationID || undefined;
        const allPullDeferredFKs: Array<{
            entityMap: ICompanyIntegrationEntityMap;
            mapResult: EntityMapSyncResult;
            updates: PeerDeferredFKUpdate[];
        }> = [];
        const pushedMapResults: EntityMapSyncResult[] = [];
        const entityErrorMessages: string[] = [];

        const totalOrderedMaps = orderedMaps.length;
        for (let mapIdx = 0; mapIdx < totalOrderedMaps; mapIdx++) {
            const entityMap = orderedMaps[mapIdx];
            if (context.AbortSignal?.aborted) break;

            const entityLabel = entityMap.ExternalObjectName || entityMap.Entity || entityMap.ID;
            context.OnProgress?.({
                EntityMapIndex: mapIdx,
                TotalEntityMaps: totalOrderedMaps,
                RecordsProcessedInCurrentMap: 0,
                TotalRecordsInCurrentMap: 0,
                PercentComplete: totalOrderedMaps > 0 ? Math.round((mapIdx / totalOrderedMaps) * 100) : 0,
                EntityMapID: entityMap.ID,
                EntityName: entityLabel,
                MapStarted: true,
            });

            const effectiveDirection = context.SyncDirection ?? entityMap.SyncDirection;
            const shouldPull =
                effectiveDirection === 'Pull' || effectiveDirection === 'Bidirectional';
            const shouldPush =
                effectiveDirection === 'Push' || effectiveDirection === 'Bidirectional';

            const mapResult: EntityMapSyncResult = {
                EntityMapID: entityMap.ID,
                ExternalObjectName: entityMap.ExternalObjectName,
                EntityName: entityMap.Entity,
                Success: true,
                RecordsProcessed: 0,
                RecordsCreated: 0,
                RecordsUpdated: 0,
                RecordsDeleted: 0,
                RecordsErrored: 0,
                RecordsSkipped: 0,
            };

            const fieldMaps = context.FieldMapsByEntityMapID.get(entityMap.ID) ?? [];

            // No field maps at all means the default same-name mapping, which does pull.
            const pullWritesNothing = fieldMaps.length > 0 && !HasPullEligibleFieldMaps(fieldMaps);
            if (shouldPull && pullWritesNothing) {
                // Fetching anyway would create rows holding only a key, and apply the peer's deletes.
                console.warn(
                    `[MemberJunctionConnector] ENTITY_MAP_HAS_NO_PULL_FIELD_MAPS: every active field map of '${entityLabel}' ` +
                    `is push-only (DestToSource), so its pull was skipped without fetching. Set a field map to SourceToDest or Both to pull it.`
                );
            } else if (shouldPull) {
                const pullOutcome = await this.pullEntityChanges(
                    entityMap,
                    fieldMaps,
                    deferredFieldsByEntityID.get(NormalizeUUID(entityMap.EntityID)) ?? [],
                    localIntegrationID,
                    pairingID,
                    localManifest.InstanceID,
                    remoteManifest.InstanceID,
                    context.Run.ID,
                    context.FullSync,
                    peerConfig,
                    transport,
                    context.ContextUser,
                    md
                );

                mapResult.RecordsProcessed += pullOutcome.processed;
                mapResult.RecordsCreated += pullOutcome.created;
                mapResult.RecordsUpdated += pullOutcome.updated;
                mapResult.RecordsDeleted += pullOutcome.deleted;
                mapResult.RecordsErrored += pullOutcome.errored;
                mapResult.RecordsSkipped += pullOutcome.skipped;
                if (pullOutcome.errored > 0) {
                    mapResult.Success = false;
                }
                if (pullOutcome.deferredFKs.length > 0) {
                    allPullDeferredFKs.push({
                        entityMap,
                        mapResult,
                        updates: pullOutcome.deferredFKs,
                    });
                }
                context.OnProgress?.({
                    EntityMapIndex: mapIdx,
                    TotalEntityMaps: totalOrderedMaps,
                    RecordsProcessedInCurrentMap: pullOutcome.processed,
                    TotalRecordsInCurrentMap: pullOutcome.processed,
                    PercentComplete: totalOrderedMaps > 0 ? Math.round(((mapIdx + (shouldPush ? 0.5 : 1)) / totalOrderedMaps) * 100) : 100,
                    EntityMapID: entityMap.ID,
                    EntityName: entityLabel,
                    Phase: 'Pull',
                    RecordsCreatedInCurrentMap: pullOutcome.created,
                    RecordsUpdatedInCurrentMap: pullOutcome.updated,
                    RecordsDeletedInCurrentMap: pullOutcome.deleted,
                    RecordsSkippedInCurrentMap: pullOutcome.skipped,
                    RecordsErroredInCurrentMap: pullOutcome.errored,
                });
            }

            const pushRefusal = shouldPush ? this.pushRefusal(entityMap, context.ContextUser, md) : null;
            if (pushRefusal) {
                mapResult.RecordsErrored += 1;
                mapResult.Success = false;
                entityErrorMessages.push(pushRefusal);
            } else if (shouldPush) {
                pushedMapResults.push(mapResult);
                const pushOutcome = await this.pushEntityChanges(
                    entityMap,
                    pairingID,
                    localManifest.InstanceID,
                    context.Run.ID,
                    context.FullSync,
                    peerConfig,
                    transport,
                    context.ContextUser,
                    md
                );

                mapResult.RecordsProcessed += pushOutcome.processed;
                mapResult.RecordsCreated += pushOutcome.created;
                mapResult.RecordsUpdated += pushOutcome.updated;
                mapResult.RecordsDeleted += pushOutcome.deleted;
                mapResult.RecordsErrored += pushOutcome.errored;
                mapResult.RecordsSkipped += pushOutcome.skipped;
                if (pushOutcome.errored > 0) {
                    mapResult.Success = false;
                }
                context.OnProgress?.({
                    EntityMapIndex: mapIdx,
                    TotalEntityMaps: totalOrderedMaps,
                    RecordsProcessedInCurrentMap: pushOutcome.processed,
                    TotalRecordsInCurrentMap: pushOutcome.processed,
                    PercentComplete: totalOrderedMaps > 0 ? Math.min(Math.round(((mapIdx + 1) / totalOrderedMaps) * 100), 100) : 100,
                    EntityMapID: entityMap.ID,
                    EntityName: entityLabel,
                    Phase: 'Push',
                    RecordsCreatedInCurrentMap: pushOutcome.created,
                    RecordsUpdatedInCurrentMap: pushOutcome.updated,
                    RecordsDeletedInCurrentMap: pushOutcome.deleted,
                    RecordsSkippedInCurrentMap: pushOutcome.skipped,
                    RecordsErroredInCurrentMap: pushOutcome.errored,
                });
            }

            totalProcessed += mapResult.RecordsProcessed;
            totalCreated += mapResult.RecordsCreated;
            totalUpdated += mapResult.RecordsUpdated;
            totalDeleted += mapResult.RecordsDeleted;
            totalErrored += mapResult.RecordsErrored;
            totalSkipped += mapResult.RecordsSkipped;
            entityMapResults.push(mapResult);

            context.OnProgress?.({
                EntityMapIndex: mapIdx,
                TotalEntityMaps: totalOrderedMaps,
                RecordsProcessedInCurrentMap: mapResult.RecordsProcessed,
                TotalRecordsInCurrentMap: mapResult.RecordsProcessed,
                PercentComplete: totalOrderedMaps > 0 ? Math.min(Math.round(((mapIdx + 1) / totalOrderedMaps) * 100), 100) : 100,
                EntityMapID: entityMap.ID,
                EntityName: entityLabel,
                RecordsCreatedInCurrentMap: mapResult.RecordsCreated,
                RecordsUpdatedInCurrentMap: mapResult.RecordsUpdated,
                RecordsDeletedInCurrentMap: mapResult.RecordsDeleted,
                RecordsSkippedInCurrentMap: mapResult.RecordsSkipped,
                RecordsErroredInCurrentMap: mapResult.RecordsErrored,
                MapCompleted: true,
            });
        }

        // Pass 2 of Two-Pass Nullable FK Cycle Breaking on Inbound Pull
        const deferredErrorMessages: string[] = [];
        for (const item of allPullDeferredFKs) {
            const deferredResult = await this.applier.ApplyDeferredForeignKeys(
                item.updates,
                {
                    PairingID: pairingID,
                    OriginInstanceID: remoteManifest.InstanceID,
                    RunID: context.Run.ID,
                },
                {
                    CompanyIntegrationID: context.CompanyIntegration.ID,
                    IntegrationID: localIntegrationID,
                    EntityMap: item.entityMap,
                    PreservePrimaryKeys: peerConfig.PreservePrimaryKeys,
                    DuplicateThreshold: peerConfig.DuplicateThreshold,
                    PotentialMatchThreshold: peerConfig.PotentialMatchThreshold,
                    ContextUser: context.ContextUser,
                    MetadataProvider: md,
                    RunViewProvider: this.deps.RunViewProvider,
                }
            );
            if (deferredResult.errorCount > 0) {
                item.mapResult.RecordsErrored += deferredResult.errorCount;
                item.mapResult.Success = false;
                totalErrored += deferredResult.errorCount;
                deferredErrorMessages.push(...deferredResult.errors);
            }
        }

        // Pass 2 of Two-Pass Nullable FK Cycle Breaking on Outbound Push
        if (pushedMapResults.length > 0 && !context.AbortSignal?.aborted) {
            const pushDeferredResult = await transport.FlushDeferredForeignKeys({
                PairingID: pairingID,
                OriginInstanceID: localManifest.InstanceID,
                RunID: context.Run.ID,
            });
            if (pushDeferredResult.errorCount > 0) {
                totalErrored += pushDeferredResult.errorCount;
                deferredErrorMessages.push(...pushDeferredResult.errors);

                let attributedCount = 0;
                if (pushDeferredResult.errorsByEntityName) {
                    for (const [remoteEntityName, count] of Object.entries(pushDeferredResult.errorsByEntityName)) {
                        if (count <= 0) continue;
                        const matchingMapResult = pushedMapResults.find(
                            mr =>
                                (mr.ExternalObjectName || mr.EntityName).toLowerCase() ===
                                    remoteEntityName.toLowerCase() ||
                                mr.EntityName.toLowerCase() === remoteEntityName.toLowerCase()
                        );
                        if (matchingMapResult) {
                            matchingMapResult.RecordsErrored += count;
                            matchingMapResult.Success = false;
                            attributedCount += count;
                        }
                    }
                }
                const unattributedCount = pushDeferredResult.errorCount - attributedCount;
                if (unattributedCount > 0) {
                    pushedMapResults[0].RecordsErrored += unattributedCount;
                    pushedMapResults[0].Success = false;
                }
            }
        }

        const errorMessages = [...entityErrorMessages, ...deferredErrorMessages];
        return {
            Success: totalErrored === 0,
            ErrorMessage: errorMessages.length > 0 ? errorMessages.join('; ') : undefined,
            RunID: context.Run.ID,
            RecordsProcessed: totalProcessed,
            RecordsCreated: totalCreated,
            RecordsUpdated: totalUpdated,
            RecordsDeleted: totalDeleted,
            RecordsErrored: totalErrored,
            RecordsSkipped: totalSkipped,
            Errors: [],
            EntityMapResults: entityMapResults,
        };
    }

    private async pullEntityChanges(
        entityMap: ICompanyIntegrationEntityMap,
        fieldMaps: ICompanyIntegrationFieldMap[],
        deferredFieldNames: string[],
        integrationID: string | undefined,
        pairingID: string,
        localInstanceID: string,
        remoteInstanceID: string,
        runID: string,
        fullSync: boolean,
        peerConfig: PeerSyncConfiguration,
        transport: IPeerSyncTransport,
        contextUser: UserInfo,
        md: IMetadataProvider
    ): Promise<{
        processed: number;
        created: number;
        updated: number;
        deleted: number;
        errored: number;
        skipped: number;
        deferredFKs: PeerDeferredFKUpdate[];
    }> {
        let cursor = fullSync
            ? null
            : await this.loadCompositeWatermark(entityMap.ID, 'Pull', contextUser);

        let processed = 0;
        let created = 0;
        let updated = 0;
        let deleted = 0;
        let errored = 0;
        let skipped = 0;
        const deferredFKs: PeerDeferredFKUpdate[] = [];

        let hasMore = true;
        let pageGuard = 0;
        while (hasMore && pageGuard++ < 1000) {
            const batchResponse = await transport.FetchChangeBatch({
                PairingID: pairingID,
                RequesterInstanceID: localInstanceID,
                EntityName: entityMap.ExternalObjectName || entityMap.Entity,
                SinceCursor: cursor,
                BatchSize: peerConfig.BatchSize,
            });

            if (batchResponse.Changes.length > 0) {
                const { Response: applyRes, DeferredFKUpdates } = await this.applier.ApplyBatch(
                    {
                        PairingID: pairingID,
                        SenderInstanceID: remoteInstanceID,
                        RunID: runID,
                        EntityName: entityMap.Entity,
                        Changes: batchResponse.Changes,
                        PreservePrimaryKeys: peerConfig.PreservePrimaryKeys,
                    },
                    {
                        CompanyIntegrationID: entityMap.CompanyIntegrationID,
                        IntegrationID: integrationID,
                        EntityMap: entityMap,
                        FieldMaps: fieldMaps.length > 0 ? fieldMaps : undefined,
                        DeferredFieldNames: deferredFieldNames,
                        PreservePrimaryKeys: peerConfig.PreservePrimaryKeys,
                        DuplicateThreshold: peerConfig.DuplicateThreshold,
                        PotentialMatchThreshold: peerConfig.PotentialMatchThreshold,
                        DuplicateFinder: this.deps.DuplicateFinder,
                        VectorIndexer: this.deps.VectorIndexer,
                        ContextUser: contextUser,
                        MetadataProvider: md,
                        RunViewProvider: this.deps.RunViewProvider,
                    }
                );

                processed += batchResponse.Changes.length;
                created += applyRes.CreatedCount;
                updated += applyRes.UpdatedCount;
                deleted += applyRes.DeletedCount;
                errored += applyRes.ErrorCount + applyRes.ConflictCount;
                skipped += applyRes.SkippedCount + applyRes.QuarantinedCount;
                deferredFKs.push(...DeferredFKUpdates);

                if (applyRes.ErrorCount === 0 && batchResponse.NextCursor) {
                    cursor = batchResponse.NextCursor;
                    await this.saveCompositeWatermark(
                        entityMap.ID,
                        'Pull',
                        cursor,
                        batchResponse.Changes.length,
                        contextUser,
                        md
                    );
                }
            } else if (batchResponse.NextCursor) {
                cursor = batchResponse.NextCursor;
            }

            hasMore = batchResponse.HasMore && batchResponse.Changes.length > 0;
        }

        return { processed, created, updated, deleted, errored, skipped, deferredFKs };
    }

    /**
     * The reason the run cannot push `entityMap`'s changes, or null when it can. The sync user must
     * see every change row of the entity, so its change history can be paged.
     */
    private pushRefusal(entityMap: ICompanyIntegrationEntityMap, contextUser: UserInfo, md: IMetadataProvider): string | null {
        const localEntity = md.EntityByID(entityMap.EntityID);
        if (!localEntity) {
            return null;
        }
        try {
            AssertSyncUserSeesEveryChange(localEntity, contextUser);
            return null;
        } catch (err) {
            return err instanceof Error ? err.message : String(err);
        }
    }

    private async pushEntityChanges(
        entityMap: ICompanyIntegrationEntityMap,
        pairingID: string,
        localInstanceID: string,
        runID: string,
        fullSync: boolean,
        peerConfig: PeerSyncConfiguration,
        transport: IPeerSyncTransport,
        contextUser: UserInfo,
        md: IMetadataProvider
    ): Promise<{
        processed: number;
        created: number;
        updated: number;
        deleted: number;
        errored: number;
        skipped: number;
    }> {
        const localEntity = md.EntityByID(entityMap.EntityID);
        if (!localEntity) {
            throw new Error(`Entity '${entityMap.Entity}' not found in local metadata.`);
        }
        AssertSyncUserSeesEveryChange(localEntity, contextUser);
        const rv = this.deps.RunViewProvider ? new RunView(this.deps.RunViewProvider) : RunView.FromMetadataProvider(md);
        let cursor = fullSync
            ? null
            : await this.loadCompositeWatermark(entityMap.ID, 'Push', contextUser, rv);

        let processed = 0;
        let created = 0;
        let updated = 0;
        let deleted = 0;
        let errored = 0;
        let skipped = 0;

        const batchSize = Math.max(1, peerConfig.BatchSize || 500);
        let hasMore = true;
        let pageGuard = 0;

        while (hasMore && pageGuard++ < 1000) {
            const whereClause = BuildCompositeWatermarkWhereClause(
                entityMap.EntityID,
                cursor
            );
            const rawChangesResult = await rv.RunView<PeerRecordChangeEntry>({
                EntityName: 'MJ: Record Changes',
                ExtraFilter: whereClause,
                OrderBy: 'ChangedAt ASC, ID ASC',
                MaxRows: batchSize + 1,
                SkipTotalRowCount: true, // the extra row alone tells us whether another page exists
                ResultType: 'simple',
                BypassCache: true,
            }, contextUser);

            if (!rawChangesResult.Success) {
                throw new Error(
                    `Failed to query local MJ: Record Changes for '${entityMap.Entity}': ${rawChangesResult.ErrorMessage}`
                );
            }

            hasMore = rawChangesResult.Results.length > batchSize;
            const windowRows = hasMore
                ? rawChangesResult.Results.slice(0, batchSize)
                : rawChangesResult.Results;

            if (windowRows.length === 0) {
                break;
            }

            const lastRow = windowRows[windowRows.length - 1];
            const nextCursor: PeerChangeCursor = {
                ChangedAt: lastRow.ChangedAt,
                ChangeID: lastRow.ID,
            };

            const coalesced = CoalesceRecordChanges(windowRows);
            if (coalesced.length > 0) {
                const applyRes = await transport.ApplyChangeBatch({
                    PairingID: pairingID,
                    SenderInstanceID: localInstanceID,
                    RunID: runID,
                    EntityName: entityMap.ExternalObjectName || entityMap.Entity,
                    Changes: coalesced,
                    PreservePrimaryKeys: peerConfig.PreservePrimaryKeys,
                });

                processed += coalesced.length;
                created += applyRes.CreatedCount;
                updated += applyRes.UpdatedCount;
                deleted += applyRes.DeletedCount;
                errored += applyRes.ErrorCount + applyRes.ConflictCount;
                skipped += applyRes.SkippedCount + applyRes.QuarantinedCount;

                await this.saveOutboundMappings(applyRes.Results, { rv, md, entityMap, contextUser });

                if (applyRes.ErrorCount === 0) {
                    cursor = nextCursor;
                    await this.saveCompositeWatermark(
                        entityMap.ID,
                        'Push',
                        cursor,
                        coalesced.length,
                        contextUser,
                        md,
                        rv
                    );
                }
            } else {
                cursor = nextCursor;
                await this.saveCompositeWatermark(
                    entityMap.ID,
                    'Push',
                    cursor,
                    0,
                    contextUser,
                    md,
                    rv
                );
            }
        }

        return { processed, created, updated, deleted, errored, skipped };
    }

    private async enforceSchemaDriftPolicy(
        plan: SchemaReconciliationPlan,
        peerConfig: PeerSyncConfiguration,
        contextUser: UserInfo
    ): Promise<void> {
        if (plan.OverallVerdict === 'Identical' || plan.OverallVerdict === 'CompatibleSuperset') {
            return;
        }

        if (peerConfig.SchemaDriftPolicy === 'Strict') {
            throw new Error(
                `Schema drift detected under Strict policy (verdict=${plan.OverallVerdict}): ` +
                plan.EntityResults.filter(r => r.Verdict !== 'Identical')
                    .map(r => `${r.EntityName} (${r.Verdict})`)
                    .join(', ')
            );
        }

        if (peerConfig.SchemaDriftPolicy === 'AdditiveAutoEvolve') {
            if (plan.BlockedEntities.length > 0) {
                throw new Error(
                    `Incompatible schema drift blocked sync on entities: ${plan.BlockedEntities.join(', ')}`
                );
            }
            if (plan.AutoEvolvableEntities.length > 0 && this.deps.SchemaEvolutionRunner) {
                const evolved = await this.deps.SchemaEvolutionRunner.ApplyAdditivePlan(
                    plan,
                    contextUser
                );
                if (!evolved.Success) {
                    throw new Error(
                        `Additive schema evolution failed: ${evolved.ErrorMessage ?? 'unknown error'}`
                    );
                }
            }
        }
    }

    private async loadCompositeWatermark(
        entityMapID: string,
        direction: 'Pull' | 'Push',
        contextUser: UserInfo,
        rv = new RunView(this.deps.RunViewProvider ?? null)
    ): Promise<PeerChangeCursor | null> {
        const res = await rv.RunView<{ WatermarkValue: string | null }>({
            EntityName: 'MJ: Company Integration Sync Watermarks',
            ExtraFilter: `EntityMapID='${entityMapID}' AND Direction='${direction}'`,
            Fields: ['WatermarkValue'],
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
            BypassCache: true,
        }, contextUser);

        if (!res.Success && direction === 'Push') {
            throw new Error(`Could not read peer push watermark: ${res.ErrorMessage}`);
        }
        if (!res.Success || res.Results.length === 0) {
            return null;
        }
        return this.parseCursorWatermark(res.Results[0].WatermarkValue);
    }

    private async saveCompositeWatermark(
        entityMapID: string,
        direction: 'Pull' | 'Push',
        cursor: PeerChangeCursor,
        recordsSyncedDelta: number,
        contextUser: UserInfo,
        md: IMetadataProvider,
        rv = new RunView(this.deps.RunViewProvider ?? null)
    ): Promise<void> {
        const existing = await rv.RunView<{ ID: string; RecordsSynced: number }>({
            EntityName: 'MJ: Company Integration Sync Watermarks',
            ExtraFilter: `EntityMapID='${entityMapID}' AND Direction='${direction}'`,
            Fields: ['ID', 'RecordsSynced'],
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
            BypassCache: true,
        }, contextUser);

        if (!existing.Success && direction === 'Push') {
            throw new Error(`Could not read peer push watermark: ${existing.ErrorMessage}`);
        }
        const wm = await md.GetEntityObject<MJCompanyIntegrationSyncWatermarkEntity>(
            'MJ: Company Integration Sync Watermarks',
            contextUser
        );

        if (existing.Success && existing.Results.length > 0) {
            if (!await wm.InnerLoad(CompositeKey.FromID(existing.Results[0].ID)) && direction === 'Push') {
                throw new Error(`Could not load peer push watermark: ${wm.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
            wm.WatermarkType = 'Cursor';
            wm.WatermarkValue = JSON.stringify(cursor);
            wm.LastSyncAt = new Date();
            wm.RecordsSynced = (existing.Results[0].RecordsSynced ?? 0) + recordsSyncedDelta;
        } else {
            wm.NewRecord();
            wm.EntityMapID = entityMapID;
            wm.Direction = direction;
            wm.WatermarkType = 'Cursor';
            wm.WatermarkValue = JSON.stringify(cursor);
            wm.LastSyncAt = new Date();
            wm.RecordsSynced = recordsSyncedDelta;
        }
        if (!await wm.Save() && direction === 'Push') {
            throw new Error(`Could not save peer push watermark: ${wm.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
    }

    /** Only the reads are batched. Finish each write in peer response order before moving the cursor. */
    private async saveOutboundMappings(results: PeerApplyRecordResult[], context: OutboundMapContext): Promise<void> {
        const mappings: OutboundMapping[] = [];
        for (const result of results) {
            if (result.DestinationRecordID && (result.Status === 'Created' || result.Status === 'Updated')) {
                mappings.push({ localID: result.SourceRecordID, remoteID: result.DestinationRecordID });
            }
        }
        for (let start = 0; start < mappings.length; start += RecordMapBatch.ChunkSize) {
            const chunk = mappings.slice(start, start + RecordMapBatch.ChunkSize);
            const existing = await this.readOutboundChunk(chunk, context);
            for (const mapping of chunk) {
                // An absent entry means the database must resolve the key against earlier writes.
                const match = existing.get(mapping.remoteID);
                const row = match === undefined ? await this.readOutboundMapping(mapping.remoteID, context) : match;
                if (!row || !UUIDsEqual(row.EntityRecordID, mapping.localID)) {
                    await this.writeOutboundMapping(mapping, row?.ID, context);
                }
            }
        }
    }

    /** Exact text identifies a row. A null entry is a confirmed miss. Never infer database collation from casing. */
    private async readOutboundChunk(
        chunk: OutboundMapping[], context: OutboundMapContext
    ): Promise<Map<string, ExistingRecordMap | null>> {
        const { rv, md, entityMap, contextUser } = context;
        if (!(md instanceof DatabaseProviderBase)) return new Map();
        const keys = chunk.map(m => m.remoteID);
        const result = await RecordMapBatch.ReadChunk(
            rv, md.Dialect, entityMap.CompanyIntegrationID, entityMap.EntityID, keys, contextUser
        );
        if (!result.Success) throw new Error(`Could not read peer record maps: ${result.ErrorMessage}`);

        const matches = new Map<string, ExistingRecordMap | null>();
        const seen = new Set<string>();
        const repeated = new Set<string>();
        for (const key of keys) {
            // Folding is only a reason to re-read, never evidence that two opaque keys are equal.
            const folded = key.trimEnd().toLowerCase();
            if (seen.has(folded)) repeated.add(folded);
            seen.add(folded);
            matches.set(key, null);
        }
        for (const row of result.Results) {
            // A different spelling or multiple matches cannot be assigned reliably by an IN query.
            if (matches.get(row.ExternalSystemRecordID) !== null) return new Map();
            matches.set(row.ExternalSystemRecordID, row);
        }
        // A database can also equate accents, widths or ignorable characters. When an apparent
        // miss could alias a different text key, repeat the original ordered reads before inserting.
        if (matches.size > 1 && result.Results.length < matches.size && keys.some(key => /[^\x20-\x7E]/u.test(key))) {
            return new Map();
        }
        for (const key of keys) {
            if (repeated.has(key.trimEnd().toLowerCase())) matches.delete(key);
        }
        return matches;
    }

    private async readOutboundMapping(remoteID: string, context: OutboundMapContext): Promise<Pick<ExistingRecordMap, 'ID' | 'EntityRecordID'> | null> {
        const { rv, md, entityMap, contextUser } = context;
        const literal = md instanceof DatabaseProviderBase
            ? QuoteTextLiteral(remoteID, md.Dialect)
            : `'${EscapeSQLString(remoteID)}'`;
        const existing = await rv.RunView<Pick<ExistingRecordMap, 'ID' | 'EntityRecordID'>>({
            EntityName: 'MJ: Company Integration Record Maps',
            ExtraFilter:
                `CompanyIntegrationID='${EscapeSQLString(entityMap.CompanyIntegrationID)}' ` +
                `AND EntityID='${EscapeSQLString(entityMap.EntityID)}' ` +
                `AND ExternalSystemRecordID=${literal}`,
            Fields: ['ID', 'EntityRecordID'],
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
            BypassCache: true,
        }, contextUser);
        if (!existing.Success) throw new Error(`Could not read peer record map: ${existing.ErrorMessage}`);
        return existing.Results[0] ?? null;
    }

    private async writeOutboundMapping(mapping: OutboundMapping, existingID: string | undefined, context: OutboundMapContext): Promise<void> {
        const { md, contextUser, entityMap } = context;
        const recordMap = await md.GetEntityObject<MJCompanyIntegrationRecordMapEntity>(
            'MJ: Company Integration Record Maps',
            contextUser
        );
        if (existingID) {
            if (!await recordMap.InnerLoad(CompositeKey.FromID(existingID))) {
                throw new Error(`Could not load peer record map: ${recordMap.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
        } else {
            recordMap.NewRecord();
            recordMap.CompanyIntegrationID = entityMap.CompanyIntegrationID;
            recordMap.EntityID = entityMap.EntityID;
            recordMap.ExternalSystemRecordID = mapping.remoteID;
        }
        recordMap.EntityRecordID = mapping.localID;
        if (!await recordMap.Save()) {
            throw new Error(`Could not save peer record map: ${recordMap.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
    }

    private parseCursorWatermark(raw: string | null): PeerChangeCursor | null {
        if (!raw || raw.trim().length === 0) return null;
        try {
            const parsed = JSON.parse(raw) as Partial<PeerChangeCursor>;
            if (typeof parsed.ChangedAt === 'string' && typeof parsed.ChangeID === 'string') {
                return {
                    ChangedAt: parsed.ChangedAt,
                    ChangeID: parsed.ChangeID,
                };
            }
        } catch {
            // Legacy timestamp watermark fallback
        }
        return {
            ChangedAt: raw,
            ChangeID: '',
        };
    }

    private parsePeerConfiguration(
        companyIntegration: MJCompanyIntegrationEntity
    ): PeerSyncConfiguration {
        const rawConfig = companyIntegration.Configuration;
        let parsed: Partial<PeerSyncConfiguration> = {};
        if (rawConfig && rawConfig.trim().length > 0) {
            try {
                parsed = JSON.parse(rawConfig) as Partial<PeerSyncConfiguration>;
            } catch {
                parsed = {};
            }
        }

        return {
            ...DEFAULT_PEER_SYNC_CONFIG,
            ...parsed,
            PeerGraphQLUrl:
                parsed.PeerGraphQLUrl ||
                companyIntegration.ExternalSystemID ||
                DEFAULT_PEER_SYNC_CONFIG.PeerGraphQLUrl,
        };
    }

    private resolveTransport(_peerConfig: PeerSyncConfiguration): IPeerSyncTransport {
        if (this.deps.Transport) {
            return this.deps.Transport;
        }
        throw new Error(
            'MemberJunctionConnector requires an injected IPeerSyncTransport (e.g., InProcessPeerSyncTransport). ' +
            'Network GraphQL transport, MJServer Remote Operations, Credentials-backed API key binding, ' +
            'and target-entity RLS read projection ship in Phase 1b.'
        );
    }

    private resolveLocalInstanceID(peerConfig: PeerSyncConfiguration): string {
        const configuredID =
            this.deps.LocalInstanceID?.trim() ||
            peerConfig.PeerInstanceID?.trim() ||
            process.env['MJ_DEPLOYMENT_ID']?.trim();
        if (!configuredID) {
            throw new Error(
                'MemberJunctionConnector requires a configured local deployment ID via ' +
                'deps.LocalInstanceID, PeerSyncConfiguration.PeerInstanceID, or MJ_DEPLOYMENT_ID.'
            );
        }
        return configuredID;
    }

    private buildLocalManifest(
        peerConfig: PeerSyncConfiguration,
        entityMaps: ICompanyIntegrationEntityMap[]
    ): PeerManifest {
        return {
            InstanceID: this.resolveLocalInstanceID(peerConfig),
            InstanceName: this.deps.LocalInstanceName ?? 'Local MJ Instance',
            MJCoreVersion: this.deps.LocalMJCoreVersion ?? resolveInstalledMJCoreVersion(),
            DatabaseEngine: this.deps.LocalDatabaseEngine ?? 'SQLServer',
            ServerTimestamp: new Date().toISOString(),
            SupportedCapabilities: [
                'SchemaFingerprint',
                'ChangeCoalescing',
                'ThreeWayMerge',
                'HybridIdentityGate',
                'DoorbellWebhook',
            ],
            AllowedEntityNames: entityMaps.map(em => em.Entity || em.ExternalObjectName),
        };
    }
}

let cachedMJCoreVersion: string | null = null;
function resolveInstalledMJCoreVersion(): string {
    if (cachedMJCoreVersion) {
        return cachedMJCoreVersion;
    }
    try {
        const req = createRequire(import.meta.url);
        const pkg = req('@memberjunction/core/package.json') as { version?: string };
        cachedMJCoreVersion = pkg.version || '6.3.0';
    } catch {
        cachedMJCoreVersion = '6.3.0';
    }
    return cachedMJCoreVersion;
}
