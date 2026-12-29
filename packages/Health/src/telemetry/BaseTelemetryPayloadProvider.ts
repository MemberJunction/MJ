import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { ConsentTier } from './BaseTelemetrySink';
import type { TelemetryFieldType, TelemetryFieldValue } from './TelemetrySchemaDsl';

/** The schema of one table in a payload section: each field mapped to its shareable shape. */
export type TelemetryTableSchema = Readonly<Record<string, TelemetryFieldType>>;

/** One shareable row. */
export type TelemetryRow = Readonly<Record<string, TelemetryFieldValue>>;

/** The time window and identity a provider collects rows for. */
export interface TelemetryCollectionRequest {
    /** Rows at or after this time: the section's watermark. Null when the section has no watermark. */
    From: Date | null;
    /** Rows strictly before this time. The send job uses the start of the current UTC hour. */
    ToExclusive: Date;
    ContextUser: UserInfo;
    Provider?: IMetadataProvider;
}

/**
 * A payload section that a package outside `@memberjunction/health` adds to the shared package.
 * Register a subclass with `@RegisterClass(BaseTelemetryPayloadProvider, '<SectionKey>')`.
 */
export abstract class BaseTelemetryPayloadProvider {
    /** Unique key of the section in the payload. */
    public abstract readonly SectionKey: string;
    /** Version of the table schemas. Raise it when a schema changes. */
    public abstract readonly SchemaVersion: number;
    /** The lowest consent tier at which the section is built. */
    public abstract readonly RequiredConsentTier: Exclude<ConsentTier, 'Off'>;
    /** The schema of each table in the section. */
    public abstract readonly Tables: Readonly<Record<string, TelemetryTableSchema>>;
    /** Collects the rows of each table for the window. */
    public abstract CollectRows(request: TelemetryCollectionRequest): Promise<Record<string, TelemetryRow[]>>;
}

/** One provider section as it appears in the payload. */
export interface TelemetryPayloadSectionData {
    SchemaVersion: number;
    WindowEndIso: string;
    Tables: Record<string, readonly TelemetryRow[]>;
    /** Rows that failed validation and were left out. */
    DroppedRowCount: number;
}
