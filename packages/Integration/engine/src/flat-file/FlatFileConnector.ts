import type { UserInfo } from '@memberjunction/core';
import type { MJCompanyIntegrationEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import {
    FormatEscapedCompositeKey,
    ParseFlatFileInputAsync,
    type FlatFileColumnDataType,
    type FlatFileFormat,
    type FlatFileParsedSheet,
    type FlatFileParseInput,
    type FlatFileRow,
} from '@memberjunction/integration-engine-base';
import {
    BaseIntegrationConnector,
    type ConnectionTestResult,
    type ExternalFieldSchema,
    type ExternalObjectSchema,
    type FetchBatchResult,
    type FetchContext,
} from '../BaseIntegrationConnector.js';
import { ComputeContentHash } from '../ContentHash.js';
import type { ExternalRecord } from '../types.js';

/** Configuration key on CompanyIntegration.Configuration holding flat-file source descriptors. */
export const FLAT_FILE_SOURCES_CONFIG_KEY = 'flatFileSources';

/** Default page size returned by FetchChanges when ctx.BatchSize is unset or non-positive. */
const DEFAULT_FLAT_FILE_FETCH_BATCH_SIZE = 500;

/** Minimum generous string width emitted during field discovery to prevent truncation. */
const MIN_DISCOVERED_STRING_WIDTH = 64;

/**
 * Declarative descriptor of a flat-file source stored in `CompanyIntegration.Configuration`
 * or supplied directly in memory.
 */
export interface FlatFileSourceDescriptor {
    /** Original file name (e.g. 'customers.csv', 'orders.xlsx'). */
    FileName: string;
    /** Optional explicit format override ('csv' | 'tsv' | 'xlsx'). */
    Format?: FlatFileFormat;
    /** Optional delimiter override for delimited text files. */
    Delimiter?: string;
    /** Optional logical sheet name for delimited text files. */
    SheetName?: string;
    /** Whether delimited input contains a header row (defaults to true). */
    HasHeaderRow?: boolean;
    /** Optional ordered column names composing deterministic ExternalIDs for fetched rows. */
    KeyColumns?: string[];
    /** Inline UTF-8 text payload for CSV/TSV sources. */
    ContentText?: string;
    /** Inline Base64-encoded binary payload (for XLSX or binary-encoded CSV/TSV). */
    ContentBase64?: string;
    /** Inline binary bytes (in-memory only; not JSON-serializable). */
    ContentBytes?: Uint8Array;
    /** Opaque storage path/URI resolved via {@link FlatFileContentLoader} (e.g. MJ File Storage). */
    StoragePath?: string;
    /** Optional MJ File Storage Account ID used when loading {@link StoragePath}. */
    StorageAccountID?: string;
    /** Optional MJ File Storage Account name used when loading {@link StoragePath}. */
    StorageAccountName?: string;
}

/**
 * Injectable loader callback resolving a {@link FlatFileSourceDescriptor} (such as a StoragePath
 * in MJ File Storage or an object-store key) into text or binary bytes.
 */
export type FlatFileContentLoader = (
    descriptor: FlatFileSourceDescriptor,
    companyIntegration: MJCompanyIntegrationEntity,
    contextUser: UserInfo
) => Promise<{ ContentText?: string; ContentBytes?: Uint8Array }>;

/**
 * Resolved sheet paired with its originating source descriptor and canonical object name.
 */
interface ResolvedFlatFileSheet {
    ObjectName: string;
    Sheet: FlatFileParsedSheet;
    Descriptor: FlatFileSourceDescriptor;
}

/**
 * Generic flat-file integration connector for CSV, TSV, and XLSX sources.
 *
 * Exposes parsed flat-file sheets as standard MJ Integration objects/fields and supports
 * paginated `FetchChanges` with deterministic external IDs (composite key columns or
 * content-hash fallback) so repeated imports remain idempotent.
 */
@RegisterClass(BaseIntegrationConnector, 'FlatFileIntegrationConnector')
export class FlatFileIntegrationConnector extends BaseIntegrationConnector {
    private static defaultContentLoader?: FlatFileContentLoader;

    /**
     * Registers a process-wide fallback content loader (for example, backed by MJ FileStorageEngine)
     * so `StoragePath` sources resolve automatically on the `IntegrationEngine.RunSync` path even when
     * no per-instance loader was passed to the constructor.
     */
    public static RegisterDefaultContentLoader(loader: FlatFileContentLoader | undefined): void {
        FlatFileIntegrationConnector.defaultContentLoader = loader;
    }

    /** Returns the currently registered process-wide fallback content loader, if any. */
    public static GetDefaultContentLoader(): FlatFileContentLoader | undefined {
        return FlatFileIntegrationConnector.defaultContentLoader;
    }

    private contentLoader?: FlatFileContentLoader;
    private inMemorySources: FlatFileSourceDescriptor[] = [];
    private inMemoryVersion = 0;

    constructor(
        contentLoader?: FlatFileContentLoader,
        inMemorySources?: readonly FlatFileSourceDescriptor[]
    ) {
        super();
        this.contentLoader = contentLoader;
        if (inMemorySources) {
            this.inMemorySources = [...inMemorySources];
            this.inMemoryVersion = 1;
        }
    }

    /** Canonical integration name for this connector. */
    public override get IntegrationName(): string {
        return 'Flat File Import';
    }

    /** Flat-file sources are pull-only imports (no outbound writes). */
    public get SupportsWrite(): boolean {
        return false;
    }

    /** Flat-file sources do not expose source watermarks; content hashes provide idempotency. */
    public get SupportsIncrementalSync(): boolean {
        return false;
    }

    /** Replaces the in-memory flat-file sources inspected by this connector instance. */
    public SetInMemorySources(sources: readonly FlatFileSourceDescriptor[]): void {
        this.inMemorySources = [...sources];
        this.inMemoryVersion++;
        this.invalidateSheetCache();
    }

    /** Configures an injectable loader callback for resolving external file references. */
    public SetContentLoader(loader: FlatFileContentLoader | undefined): void {
        this.contentLoader = loader;
        this.invalidateSheetCache();
    }

    /**
     * Verifies that at least one configured or in-memory flat-file source can be loaded and parsed.
     */
    public async TestConnection(
        companyIntegration: MJCompanyIntegrationEntity,
        contextUser: UserInfo
    ): Promise<ConnectionTestResult> {
        try {
            const descriptors = this.resolveSourceDescriptors(companyIntegration);
            if (descriptors.length === 0) {
                return {
                    Success: false,
                    Message: 'No flat-file sources configured on CompanyIntegration.Configuration or supplied in memory.',
                };
            }
            // Always bypass cached sheets on TestConnection so storage availability and ACLs are checked live.
            const sheets = await this.loadAllSheets(descriptors, companyIntegration, contextUser, true);
            if (sheets.length === 0) {
                return {
                    Success: false,
                    Message: 'Configured flat-file sources produced zero worksheets.',
                };
            }
            const totalRows = sheets.reduce((sum, entry) => sum + entry.Sheet.RowCount, 0);
            return {
                Success: true,
                Message: `Verified ${sheets.length} sheet(s) across ${descriptors.length} file(s) (${totalRows} row(s)).`,
                ServerVersion: 'flat-file-1.0',
            };
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return {
                Success: false,
                Message: `Flat-file connection check failed: ${message}`,
            };
        }
    }

    /**
     * Discovers all sheets across configured/in-memory flat files as {@link ExternalObjectSchema} entries.
     */
    public async DiscoverObjects(
        companyIntegration: MJCompanyIntegrationEntity,
        contextUser: UserInfo
    ): Promise<ExternalObjectSchema[]> {
        const descriptors = this.resolveSourceDescriptors(companyIntegration);
        const resolvedSheets = await this.loadAllSheets(descriptors, companyIntegration, contextUser, true);

        return resolvedSheets.map(entry => ({
            Name: entry.ObjectName,
            Label: entry.Sheet.SheetName,
            Description: `Flat file '${entry.Sheet.FileName}' (${entry.Sheet.Format.toUpperCase()}, ${entry.Sheet.RowCount} row(s))`,
            SupportsIncrementalSync: false,
            SupportsWrite: false,
        }));
    }

    /**
     * Discovers profiled columns for a specific flat-file sheet as {@link ExternalFieldSchema} entries.
     */
    public async DiscoverFields(
        companyIntegration: MJCompanyIntegrationEntity,
        objectName: string,
        contextUser: UserInfo
    ): Promise<ExternalFieldSchema[]> {
        const descriptors = this.resolveSourceDescriptors(companyIntegration);
        const resolvedSheets = await this.loadAllSheets(descriptors, companyIntegration, contextUser, false);
        const matched = this.findSheetByObjectName(resolvedSheets, objectName);
        if (!matched) {
            throw new Error(`Flat-file object '${objectName}' was not found among configured sources.`);
        }

        const keyColumnSet = new Set(
            (matched.Descriptor.KeyColumns ?? []).map(col => col.trim().toLowerCase())
        );

        return matched.Sheet.Columns.map(col => {
            const isConfiguredKey = keyColumnSet.has(col.Name.trim().toLowerCase());
            const isProvablyUnique =
                col.NonNullCount > 0 &&
                col.NullCount === 0 &&
                col.DistinctCount === col.NonNullCount;

            const isStringLike =
                col.InferredType === 'string' || col.InferredType === 'email' || col.InferredType === 'uuid';
            const field: ExternalFieldSchema = {
                Name: col.Name,
                Label: col.Name,
                DataType: mapInferredTypeToExternalDataType(col.InferredType),
                IsRequired: false,
                AllowsNull: true,
                IsUniqueKey: isProvablyUnique,
                IsReadOnly: true,
                MaxLength:
                    isStringLike && col.MaxLength > 0
                        ? Math.max(col.MaxLength * 2, MIN_DISCOVERED_STRING_WIDTH)
                        : null,
            };
            if (isConfiguredKey) {
                field.IsPrimaryKey = true;
            }
            return field;
        });
    }

    /**
     * Fetches a paginated batch of {@link ExternalRecord} entries from the named flat-file sheet.
     */
    public async FetchChanges(ctx: FetchContext): Promise<FetchBatchResult> {
        const descriptors = this.resolveSourceDescriptors(ctx.CompanyIntegration);
        const offset = Math.max(0, ctx.CurrentOffset ?? 0);
        // Refresh from source at offset 0 so updated storage files are never hidden behind a stale instance cache;
        // reuse the parsed sheet across subsequent paginated calls (offset > 0) for the same user/config.
        const resolvedSheets = await this.loadAllSheets(
            descriptors,
            ctx.CompanyIntegration,
            ctx.ContextUser,
            offset === 0
        );
        const matched = this.findSheetByObjectName(resolvedSheets, ctx.ObjectName);
        if (!matched) {
            throw new Error(`Flat-file object '${ctx.ObjectName}' was not found among configured sources.`);
        }

        const totalRows = matched.Sheet.Rows.length;
        const batchSize =
            ctx.BatchSize && ctx.BatchSize > 0 ? ctx.BatchSize : DEFAULT_FLAT_FILE_FETCH_BATCH_SIZE;
        const slice = matched.Sheet.Rows.slice(offset, offset + batchSize);
        const keyColumns = matched.Descriptor.KeyColumns ?? [];

        const records: ExternalRecord[] = slice.map((row, idx) =>
            this.buildExternalRecord(row, matched.ObjectName, keyColumns, offset + idx)
        );

        const nextOffset = offset + slice.length;
        const hasMore = nextOffset < totalRows;

        return {
            Records: records,
            HasMore: hasMore,
            NextOffset: hasMore ? nextOffset : undefined,
            SourceTotalRecords: totalRows,
        };
    }

    private resolveSourceDescriptors(
        companyIntegration: MJCompanyIntegrationEntity
    ): FlatFileSourceDescriptor[] {
        if (this.inMemorySources.length > 0) {
            return this.inMemorySources;
        }
        return ParseFlatFileSourcesFromConfig(companyIntegration.Configuration);
    }

    /** Maximum age in milliseconds for cached parsed sheets on a connector instance so updated storage files are re-read. */
    private static readonly sheetCacheTtlMs = 30_000;

    private cachedSheetsKey: string | null = null;
    private cachedSheets: ResolvedFlatFileSheet[] | null = null;
    private cachedSheetsAt = 0;

    private invalidateSheetCache(): void {
        this.cachedSheetsKey = null;
        this.cachedSheets = null;
        this.cachedSheetsAt = 0;
    }

    private async loadAllSheets(
        descriptors: readonly FlatFileSourceDescriptor[],
        companyIntegration: MJCompanyIntegrationEntity,
        contextUser: UserInfo,
        bypassCache: boolean = false
    ): Promise<ResolvedFlatFileSheet[]> {
        const userScope = contextUser?.ID ?? '';
        const sourceScope =
            this.inMemorySources.length > 0
                ? `mem:v${this.inMemoryVersion}:${this.inMemorySources.length}`
                : companyIntegration.Configuration ?? '';
        const cacheKey = `${userScope}::${companyIntegration.ID ?? ''}::${sourceScope}`;
        if (
            !bypassCache &&
            this.cachedSheets &&
            this.cachedSheetsKey === cacheKey &&
            Date.now() - this.cachedSheetsAt < FlatFileIntegrationConnector.sheetCacheTtlMs
        ) {
            return this.cachedSheets;
        }
        const parsedPairs: Array<{ Descriptor: FlatFileSourceDescriptor; Sheets: FlatFileParsedSheet[] }> = [];
        for (const descriptor of descriptors) {
            const parseInput = await this.materializeParseInput(descriptor, companyIntegration, contextUser);
            const sheets = await ParseFlatFileInputAsync(parseInput);
            parsedPairs.push({ Descriptor: descriptor, Sheets: sheets });
        }

        const sheetNameCounts = new Map<string, number>();
        for (const pair of parsedPairs) {
            for (const sheet of pair.Sheets) {
                const lower = sheet.SheetName.toLowerCase();
                sheetNameCounts.set(lower, (sheetNameCounts.get(lower) ?? 0) + 1);
            }
        }

        const resolved: ResolvedFlatFileSheet[] = [];
        for (const pair of parsedPairs) {
            for (const sheet of pair.Sheets) {
                const duplicateName = (sheetNameCounts.get(sheet.SheetName.toLowerCase()) ?? 0) > 1;
                const objectName = duplicateName ? `${sheet.FileName}::${sheet.SheetName}` : sheet.SheetName;
                resolved.push({
                    ObjectName: objectName,
                    Sheet: sheet,
                    Descriptor: pair.Descriptor,
                });
            }
        }
        this.cachedSheetsKey = cacheKey;
        this.cachedSheets = resolved;
        this.cachedSheetsAt = Date.now();
        return resolved;
    }

    private async materializeParseInput(
        descriptor: FlatFileSourceDescriptor,
        companyIntegration: MJCompanyIntegrationEntity,
        contextUser: UserInfo
    ): Promise<FlatFileParseInput> {
        let contentText = descriptor.ContentText;
        let contentBytes = descriptor.ContentBytes;

        if (contentText === undefined && contentBytes === undefined && descriptor.ContentBase64) {
            contentBytes = DecodeBase64ToUint8Array(descriptor.ContentBase64);
        }

        const activeLoader = this.contentLoader ?? FlatFileIntegrationConnector.defaultContentLoader;
        if (contentText === undefined && contentBytes === undefined && activeLoader) {
            const loaded = await activeLoader(descriptor, companyIntegration, contextUser);
            contentText = loaded.ContentText;
            contentBytes = loaded.ContentBytes;
        }

        if (contentText === undefined && contentBytes === undefined) {
            throw new Error(
                `Flat-file source '${descriptor.FileName}' has no ContentText, ContentBytes, ContentBase64, or resolved content loader.`
            );
        }

        const isZipMagic =
            contentBytes !== undefined &&
            contentBytes.length >= 4 &&
            contentBytes[0] === 0x50 &&
            contentBytes[1] === 0x4b &&
            contentBytes[2] === 0x03 &&
            contentBytes[3] === 0x04;
        const resolvedFormat: FlatFileFormat | undefined =
            descriptor.Format ?? (isZipMagic ? 'xlsx' : undefined);

        return {
            FileName: descriptor.FileName,
            ContentText: contentText,
            ContentBytes: contentBytes,
            Format: resolvedFormat,
            Delimiter: descriptor.Delimiter,
            SheetName: descriptor.SheetName,
            HasHeaderRow: descriptor.HasHeaderRow,
        };
    }

    private findSheetByObjectName(
        sheets: readonly ResolvedFlatFileSheet[],
        objectName: string
    ): ResolvedFlatFileSheet | undefined {
        const lower = objectName.trim().toLowerCase();
        const exact = sheets.find(s => s.ObjectName.toLowerCase() === lower);
        if (exact) {
            return exact;
        }
        // Match explicit 'FileName::SheetName' keys (as written by SyncFlatFileLayoutToEntityMaps) even when sheet names are unique.
        const qualified = sheets.find(
            s => `${s.Sheet.FileName}::${s.Sheet.SheetName}`.toLowerCase() === lower
        );
        if (qualified) {
            return qualified;
        }
        // Match slice/layout-disambiguated keys emitted by SyncFlatFileLayoutToEntityMaps:
        // 'SheetName::SliceID', 'FileName::SheetName::SliceID', or 4-segment 'FileName::SheetName::SliceID::LayoutID'.
        let candidatePrefix = lower;
        for (let stripped = 0; stripped < 3; stripped++) {
            const lastSepIdx = candidatePrefix.lastIndexOf('::');
            if (lastSepIdx <= 0) {
                break;
            }
            candidatePrefix = candidatePrefix.slice(0, lastSepIdx);
            const byDisambiguatedBase = sheets.find(
                s =>
                    s.ObjectName.toLowerCase() === candidatePrefix ||
                    `${s.Sheet.FileName}::${s.Sheet.SheetName}`.toLowerCase() === candidatePrefix
            );
            if (byDisambiguatedBase) {
                return byDisambiguatedBase;
            }
        }
        // Bare sheet name fallback only when unambiguous across all configured sources.
        const bySheet = sheets.filter(s => s.Sheet.SheetName.toLowerCase() === lower);
        if (bySheet.length > 1) {
            const candidates = bySheet.map(s => `${s.Sheet.FileName}::${s.Sheet.SheetName}`).join(', ');
            throw new Error(
                `Flat-file object '${objectName}' is ambiguous across multiple files (${candidates}). Qualify with 'FileName::SheetName'.`
            );
        }
        return bySheet[0];
    }

    private buildExternalRecord(
        row: FlatFileRow,
        objectName: string,
        keyColumns: readonly string[],
        rowIndex: number
    ): ExternalRecord {
        const fields: Record<string, unknown> = { ...row };
        const externalId = computeConnectorExternalId(row, keyColumns, objectName, rowIndex);

        return {
            ExternalID: externalId,
            ObjectType: objectName,
            Fields: fields,
        };
    }
}

/**
 * Decodes a Base64 string into a `Uint8Array` (Node-safe Buffer decoding).
 */
export function DecodeBase64ToUint8Array(base64: string): Uint8Array {
    const buf = Buffer.from(base64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

/**
 * Extracts `flatFileSources` descriptors from a `CompanyIntegration.Configuration` JSON string.
 */
export function ParseFlatFileSourcesFromConfig(
    configJson: string | null | undefined
): FlatFileSourceDescriptor[] {
    if (!configJson || configJson.trim().length === 0) {
        return [];
    }
    try {
        const parsed: unknown = JSON.parse(configJson);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return [];
        }
        const record = parsed as Record<string, unknown>;
        const rawSources = record[FLAT_FILE_SOURCES_CONFIG_KEY];
        if (!Array.isArray(rawSources)) {
            return [];
        }
        const result: FlatFileSourceDescriptor[] = [];
        for (const item of rawSources) {
            const descriptor = parseSingleSourceDescriptor(item);
            if (descriptor) {
                result.push(descriptor);
            }
        }
        return result;
    } catch {
        return [];
    }
}

function parseSingleSourceDescriptor(item: unknown): FlatFileSourceDescriptor | null {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
        return null;
    }
    const candidate = item as Record<string, unknown>;
    const fileName = typeof candidate['FileName'] === 'string' ? candidate['FileName'].trim() : '';
    if (fileName.length === 0) {
        return null;
    }
    const rawFormat = candidate['Format'];
    const format: FlatFileFormat | undefined =
        rawFormat === 'csv' || rawFormat === 'tsv' || rawFormat === 'xlsx' ? rawFormat : undefined;
    const rawKeyCols = candidate['KeyColumns'];
    const keyColumns = Array.isArray(rawKeyCols)
        ? rawKeyCols
              .filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
              .map(c => c.trim())
        : undefined;

    return {
        FileName: fileName,
        Format: format,
        Delimiter: typeof candidate['Delimiter'] === 'string' ? candidate['Delimiter'] : undefined,
        SheetName: typeof candidate['SheetName'] === 'string' ? candidate['SheetName'] : undefined,
        HasHeaderRow: typeof candidate['HasHeaderRow'] === 'boolean' ? candidate['HasHeaderRow'] : undefined,
        KeyColumns: keyColumns,
        ContentText: typeof candidate['ContentText'] === 'string' ? candidate['ContentText'] : undefined,
        ContentBase64: typeof candidate['ContentBase64'] === 'string' ? candidate['ContentBase64'] : undefined,
        StoragePath: typeof candidate['StoragePath'] === 'string' ? candidate['StoragePath'] : undefined,
        StorageAccountID:
            typeof candidate['StorageAccountID'] === 'string' ? candidate['StorageAccountID'] : undefined,
        StorageAccountName:
            typeof candidate['StorageAccountName'] === 'string' ? candidate['StorageAccountName'] : undefined,
    };
}

function computeConnectorExternalId(
    row: FlatFileRow,
    keyColumns: readonly string[],
    objectName: string,
    rowIndex: number
): string {
    if (keyColumns.length > 0) {
        const parts: string[] = [];
        let allPresent = true;
        for (const col of keyColumns) {
            const val = lookupRowValueCaseInsensitive(row, col);
            if (val === null || val === undefined || String(val).trim().length === 0) {
                allPresent = false;
                break;
            }
            parts.push(String(val).trim());
        }
        if (allPresent && parts.length > 0) {
            return FormatEscapedCompositeKey(parts);
        }
    }

    const hash = ComputeContentHash(row);
    return hash.length > 0 ? hash : `${objectName}:${rowIndex + 1}`;
}

function lookupRowValueCaseInsensitive(row: FlatFileRow, columnName: string): unknown {
    if (Object.prototype.hasOwnProperty.call(row, columnName)) {
        return row[columnName];
    }
    const target = columnName.trim().toLowerCase();
    for (const [k, v] of Object.entries(row)) {
        if (k.trim().toLowerCase() === target) {
            return v;
        }
    }
    return undefined;
}

function mapInferredTypeToExternalDataType(inferred: FlatFileColumnDataType): string {
    switch (inferred) {
        case 'integer':
            return 'integer';
        case 'number':
        case 'currency':
            return 'decimal';
        case 'boolean':
            return 'boolean';
        case 'date':
            return 'date';
        case 'datetime':
            return 'datetime';
        case 'uuid':
            return 'uuid';
        case 'email':
        case 'string':
        default:
            return 'string';
    }
}
