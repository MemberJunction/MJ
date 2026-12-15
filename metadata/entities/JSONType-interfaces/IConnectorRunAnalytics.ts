/**
 * What the connector did during one sync run (`CompanyIntegrationRun.AnalyticsJSON`).
 *
 * Written one time by the integration engine when the run ends. It holds counts, durations, error
 * codes and metadata IDs. It holds no URL, no record ID, no query text and no record data.
 */
export interface IConnectorRunAnalytics {
    Http: IConnectorRunAnalyticsHttp;
    /** One entry for each object and direction that the run synced. */
    Objects: IConnectorRunAnalyticsObject[];
    /** Cause of the run failure, or of the first object error. Null when nothing failed. */
    FailureCause: ConnectorRunFailureCause | null;
    Drift: IConnectorRunAnalyticsDrift[];
    /** Names of source objects that the connector does not declare. */
    UndeclaredObjectNames: string[];
    UndeclaredObjectCount: number;
    /** Version of the connector package that ran. Null when it cannot be read. */
    ConnectorVersion: string | null;
    /** What started the run. */
    Trigger: 'Scheduled' | 'Manual' | 'Webhook' | null;
}

/** Who is responsible for a failure. Only `connector` counts against the connector. */
export type ConnectorRunFailureCause = 'credential' | 'vendor' | 'configuration' | 'platform' | 'connector' | 'unknown';

/** The HTTP calls of the run to the vendor API. */
export interface IConnectorRunAnalyticsHttp {
    Calls: number;
    /** Number of calls for each HTTP status code. Status 0 is a call that got no response. */
    StatusCodes: Record<string, number>;
    Retries: number;
    RateLimitHits: number;
    RetryAfterSeen: number;
    AuthFailures: number;
    ResponseTimeP50Ms: number | null;
    ResponseTimeP95Ms: number | null;
}

/** The result of one object in one direction. */
export interface IConnectorRunAnalyticsObject {
    /** Name of the object in the source system. */
    ObjectName: string;
    /** Fixed ID of the declared `MJ: Integration Objects` record, the same on every install. Null when the connector does not declare the object. */
    ObjectID: string | null;
    Mode: 'Full' | 'Incremental';
    Direction: 'Pull' | 'Push';
    DurationMs: number;
    RecordsCreated: number;
    RecordsUpdated: number;
    RecordsDeleted: number;
    RecordsSkipped: number;
    RecordsErrored: number;
    /** True when the object stopped before all its records were read. */
    Incomplete: boolean;
    /** Number of errors for each sync error code. */
    ErrorClasses: Record<string, number>;
    /** Cause of the first error, or null when the object had no error. */
    FailureCause: ConnectorRunFailureCause | null;
}

/** Differences between the declared metadata of an object and what the source returned. */
export interface IConnectorRunAnalyticsDrift {
    ObjectID: string;
    /** Names of source fields that the connector does not declare. */
    UndeclaredFieldNames: string[];
    UndeclaredFieldCount: number;
    /** IDs of declared `MJ: Integration Object Fields` that the source did not return. */
    MissingDeclaredFieldIDs: string[];
}
