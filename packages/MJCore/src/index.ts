import { BaseEntity } from "./generic/baseEntity";
import { Metadata } from "./generic/metadata";
import { RunQuery } from "./generic/runQuery";
import { RunReport } from "./generic/runReport";
import { RunView } from "./views/runView";

export * from "./generic/metadata";
export * from "./generic/baseInfo";
export * from "./generic/baseEngine";
export * from "./views/runView";
export * from "./generic/runReport";
export * from "./generic/runQuery";
export * from "./generic/queryResultEnricher";
export * from "./generic/interfaces";
export * from "./generic/scoring/ReciprocalRankFusion";
export * from "./generic/baseEntity";
export * from "./generic/remoteEventRow";
export * from "./generic/BaseEntitySaveQueue";
export * from "./generic/EntityFieldRules";
export * from "./generic/applicationInfo";
export * from "./generic/providerBase";
export * from "./generic/PublicOperationError";
export * from "./generic/limitsConfig";
export * from "./generic/baseRemotableOperation";
export * from "./generic/remoteOperationDispatch";
export * from "./generic/entityInfo";
export * from "./generic/externalDataSourceTypes";
export * from "./generic/externalDataSourceReadRouter";
export * from "./generic/securityInfo";
export * from "./generic/constraintErrorRedaction";
export * from "./generic/systemUserLookup";
export * from "./generic/unboundedServerRead";
export * from "./generic/recordChangePayloadMask";
export * from "./generic/entityValueFieldSecurity";
export * from "./generic/protectedEncryptedFields";
export * from "./generic/transactionGroup";
export * from "./generic/util";
export * from "./generic/logging";
export * from "./generic/queryInfo";
export * from "./generic/queryInfoInterfaces";
export * from "./generic/queryExecutionSpec";
export * from "./generic/querySQLFilters";
export * from "./generic/runQuerySQLFilterImplementations";
export * from "./generic/libraryInfo";
export * from "./generic/QueryCacheConfig";
export * from "./generic/QueryCache";

export * from "./generic/explorerNavigationItem";
export * from "./generic/compositeKey";
export * from "./generic/authEvaluator";
export * from "./generic/metadataUtil";
export * from "./generic/authTypes";
export * from "./generic/graphqlTypeNames";

export * from "./generic/platformSQL";
export * from "./generic/platformVariants";
export * from "./generic/databaseProviderBase";
export * from "./generic/baseEngineRegistry";
export * from "./generic/localCacheManager";
export * from "./generic/RegisterForStartup";
export * from "./generic/telemetryManager";
export * from "./generic/InMemoryLocalStorageProvider";
export * from "./generic/dataHooks";
export * from "./generic/recordReadability";
export * from "./generic/column-descriptors";
export * from "./generic/data-table";
export * from "./generic/data-snapshot";
export * from "./generic/permissionInterfaces";

export function SetProvider(provider) {
    Metadata.Provider = provider; // global-provider-ok: this IS the global provider setter
    BaseEntity.Provider = provider;
    RunView.Provider = provider;
    RunReport.Provider = provider;
    RunQuery.Provider = provider;
}

