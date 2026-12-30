import {
    DatabaseProviderBase,
    LogError,
    Metadata,
    WellKnownUserSource,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import type {
    MJCompanyIntegrationEntity,
    MJCompanyIntegrationRunEntity,
    MJIntegrationEntity,
} from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { AIPromptParams, type MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { AIEngine } from '@memberjunction/aiengine';
import {
    FLAT_FILE_DIRECT_RUN_TYPE,
    FlatFileConcurrentRunError,
    FlatFileImportCancelledError,
    FlatFileIntegrationConnector,
    FlatFileRetryValidationError,
    FlatFileRunOwnershipLostError,
    type FlatFileAiSuggestionProvider,
    type FlatFileInputFile,
    type FlatFileSourceDescriptor,
} from '@memberjunction/integration-engine';
import {
    FileStorageEngine,
    IsSafeStorageObjectKey,
    StorageAccessEvaluator,
    StorageAccountAccessDeniedError,
    TrackedFileAccessDeniedError,
} from '@memberjunction/storage';

/** Default `MJ: AI Prompts` name executed for semantic flat-file column mapping. */
export const FLAT_FILE_COLUMN_MAPPING_PROMPT_NAME = 'Flat File Column Mapping';

/** Canonical `MJ: Integrations` ID for the built-in Flat File Import connector. */
export const FLAT_FILE_INTEGRATION_ID = 'FE2F3E69-96D2-4D83-893D-7DE42AFDFED5';

/** Default maximum byte size downloaded from MJ File Storage per flat-file input and in aggregate (50 MiB). */
const DEFAULT_MAX_STORED_FILE_BYTES = 50 * 1024 * 1024;

/** Maximum compressed byte size downloaded for a single `.xlsx` workbook (matches SpreadsheetEngine's 15 MiB ZIP cap). */
const MAX_STORED_XLSX_BYTES = 15 * 1024 * 1024;

/** Maximum character length allowed for the AI column-mapping user data message before progressive trimming / heuristic fallback. */
const MAX_AI_PROMPT_USER_MESSAGE_CHARS = 100_000;

/** Typed error thrown when a flat-file action denies access to a resource, integration, or run lineage. */
export class FlatFileAccessDeniedError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'FlatFileAccessDeniedError';
    }
}

/** Typed error thrown when a flat-file action receives an invalid parameter, storage path, or oversized payload. */
export class FlatFileInvalidInputError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'FlatFileInvalidInputError';
    }
}

function isEntityPermissionErrorMessage(message: string): boolean {
    const lower = message.toLowerCase();
    return (
        lower.includes('does not have permission to') ||
        lower.includes('does not have read permission') ||
        lower.includes('lacks permission')
    );
}

/**
 * Classifies an error caught by a flat-file action into its documented ResultCode and safe caller message,
 * logging full details server-side for genuinely unexpected failures without leaking raw driver internals.
 */
export function ClassifyFlatFileActionError(
    error: unknown,
    actionLabel: string
): { ResultCode: 'ACCESS_DENIED' | 'INVALID_PARAMETER' | 'UNEXPECTED_ERROR'; Message: string } {
    const rawMessage = error instanceof Error ? error.message : String(error);

    if (
        error instanceof StorageAccountAccessDeniedError ||
        error instanceof TrackedFileAccessDeniedError ||
        error instanceof FlatFileAccessDeniedError ||
        rawMessage.startsWith('Access denied:') ||
        isEntityPermissionErrorMessage(rawMessage)
    ) {
        return {
            ResultCode: 'ACCESS_DENIED',
            Message:
                error instanceof StorageAccountAccessDeniedError || error instanceof TrackedFileAccessDeniedError
                    ? 'Access denied to the requested file storage account or file.'
                    : isEntityPermissionErrorMessage(rawMessage) && !rawMessage.startsWith('Access denied:')
                      ? 'Access denied: insufficient permissions to access the requested resource.'
                      : rawMessage,
        };
    }

    const lowerMsg = rawMessage.toLowerCase();
    if (
        error instanceof FlatFileConcurrentRunError ||
        error instanceof FlatFileRetryValidationError ||
        (error instanceof FlatFileInvalidInputError && !(error instanceof BoundedDownloadAbortError && error.IsCancelled)) ||
        rawMessage.startsWith('Malformed delimited file:') ||
        rawMessage.startsWith('Invalid delimited text delimiter') ||
        rawMessage.startsWith('XLSX workbook') ||
        rawMessage.startsWith('Failed to parse XLSX') ||
        lowerMsg.includes('end of central directory') ||
        lowerMsg.includes('invalid or truncated zip') ||
        lowerMsg.includes('invalid or truncated local zip header') ||
        lowerMsg.includes('truncated zip') ||
        lowerMsg.includes('truncated compressed payload for zip entry') ||
        lowerMsg.includes('zip entry size mismatch') ||
        lowerMsg.includes('corrupt zip') ||
        lowerMsg.includes('zip crc-32') ||
        lowerMsg.includes('unsupported zip compression') ||
        lowerMsg.includes('exceeds maximum entry limit') ||
        lowerMsg.includes('truncated deflate') ||
        lowerMsg.includes('invalid deflate') ||
        lowerMsg.includes('invalid huffman') ||
        lowerMsg.includes('huffman tree in deflate stream') ||
        lowerMsg.includes('corrupt stored deflate') ||
        lowerMsg.includes('spreadsheet import rejected:') ||
        lowerMsg.includes('spreadsheet rejected:') ||
        lowerMsg.includes('requires contentbytes to parse xlsx format') ||
        rawMessage.includes('exceeds the maximum allowed size') ||
        rawMessage.includes('exceeds the remaining allowed payload budget') ||
        rawMessage.includes('exceeds maximum allowed') ||
        rawMessage.includes('exceeds maximum compressed XLSX size') ||
        rawMessage.includes('exceeding the safe in-memory grid limit')
    ) {
        return {
            ResultCode: 'INVALID_PARAMETER',
            Message: rawMessage,
        };
    }

    if (
        error instanceof FlatFileImportCancelledError ||
        (error instanceof BoundedDownloadAbortError && error.IsCancelled) ||
        (error instanceof Error && error.name === 'AbortError')
    ) {
        LogError(`[${actionLabel}] Cancelled: ${rawMessage}`);
        return {
            ResultCode: 'UNEXPECTED_ERROR',
            Message: 'The flat file import operation was cancelled.',
        };
    }

    if (error instanceof FlatFileRunOwnershipLostError) {
        LogError(`[${actionLabel}] Run ownership lost: ${rawMessage}`);
        return {
            ResultCode: 'UNEXPECTED_ERROR',
            Message: 'The flat file import lost its active run lease before completion. Check run history before retrying.',
        };
    }

    LogError(`[${actionLabel}] Unexpected error: ${rawMessage}`);
    return {
        ResultCode: 'UNEXPECTED_ERROR',
        Message: 'An unexpected error occurred while processing the flat file import. Check server logs for details.',
    };
}

/** Loads file text or binary bytes from MJ File Storage for a flat-file source descriptor. */
export type FlatFileStoredContentLoader = (
    source: FlatFileSourceDescriptor,
    contextUser: UserInfo
) => Promise<{ ContentText?: string; ContentBytes?: Uint8Array }>;

/** Options for {@link CreateMJFileStorageContentLoader} and {@link ResolveStoredFlatFileInputs}. */
export interface FlatFileStorageLoaderOptions {
    /** Maximum bytes permitted per downloaded file (defaults to 50 MiB). */
    MaxFileBytes?: number;
    /** Maximum aggregate bytes permitted across all inline and stored files in one request (defaults to 50 MiB). */
    MaxTotalBytes?: number;
    /** Optional request-scoped metadata provider forwarded from `RunActionParams.Provider`. */
    Provider?: IMetadataProvider;
    /** Optional cancellation signal forwarded from `RunActionParams.AbortSignal`. */
    AbortSignal?: AbortSignal;
}

/** Options for {@link CreateMJFlatFileAiSuggestionProvider}. */
export interface FlatFileAiPromptProviderOptions {
    /** Optional override for the `MJ: AI Prompts` name (defaults to `Flat File Column Mapping`). */
    PromptName?: string;
    /** Optional credential scope forwarded from the calling `RunActionParams`. */
    CredentialScope?: AIPromptParams['CredentialScope'];
    /** Optional request-scoped metadata provider forwarded from `RunActionParams.Provider`. */
    Provider?: IMetadataProvider;
    /** Optional cancellation signal forwarded from `RunActionParams.AbortSignal`. */
    CancellationToken?: AbortSignal;
}

async function loadEntitySafely(
    entity: { Load(id: string): Promise<boolean> },
    id: string,
    deniedMessage: string
): Promise<boolean> {
    try {
        return await entity.Load(id);
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (isEntityPermissionErrorMessage(msg)) {
            throw new FlatFileAccessDeniedError(deniedMessage);
        }
        throw err;
    }
}

/**
 * Verifies that `companyIntegrationID` exists, is active (when `requireActive` is true), is
 * readable by `contextUser`, and belongs to the canonical Flat File Import integration so callers
 * cannot target inactive connections or pollute SaaS connectors' Configuration, Runs, or Maps.
 */
export async function AssertCompanyIntegrationIsFlatFile(
    companyIntegrationID: string,
    contextUser: UserInfo,
    provider?: IMetadataProvider,
    requireActive: boolean = true
): Promise<void> {
    const md = provider ?? new Metadata();
    const ci = await md.GetEntityObject<MJCompanyIntegrationEntity>('MJ: Company Integrations', contextUser);
    if (!ci) {
        throw new Error(`Could not verify Company Integration '${companyIntegrationID}'.`);
    }
    const loaded = await loadEntitySafely(
        ci,
        companyIntegrationID,
        `Company Integration '${companyIntegrationID}' was not found or is not accessible.`
    );
    if (!loaded) {
        throw new FlatFileAccessDeniedError(
            `Company Integration '${companyIntegrationID}' was not found or is not accessible.`
        );
    }
    if (requireActive && ci.IsActive === false) {
        throw new FlatFileInvalidInputError(
            `Company Integration '${companyIntegrationID}' is inactive and cannot be targeted by flat-file import actions.`
        );
    }

    if (ci.IntegrationID && UUIDsEqual(ci.IntegrationID, FLAT_FILE_INTEGRATION_ID)) {
        return;
    }

    const driverClassLower = (ci.DriverClassName ?? '').trim().toLowerCase();
    if (driverClassLower === 'flatfileintegrationconnector') {
        return;
    }

    if (!driverClassLower && ci.IntegrationID) {
        const integration = await md.GetEntityObject<MJIntegrationEntity>('MJ: Integrations', contextUser);
        if (
            integration &&
            (await loadEntitySafely(
                integration,
                ci.IntegrationID,
                `Company Integration '${companyIntegrationID}' is not accessible.`
            ))
        ) {
            const classLower = (integration.ClassName ?? '').trim().toLowerCase();
            if (classLower === 'flatfileintegrationconnector') {
                return;
            }
        }
    }

    throw new FlatFileAccessDeniedError(
        `Company Integration '${companyIntegrationID}' is not configured for Flat File Import and cannot be targeted by flat-file import actions.`
    );
}

/**
 * Verifies that `retryOfRunID` exists, is readable by `contextUser`, belongs to
 * `companyIntegrationID`, is in a retryable terminal status (`Failed` or `Cancelled`), has valid
 * flat-file `ConfigData`, and did not change `ExternalKeyColumns` relative to the prior run.
 */
export async function AssertRetryRunBelongsToIntegration(
    retryOfRunID: string,
    companyIntegrationID: string,
    contextUser: UserInfo,
    provider?: IMetadataProvider,
    expectedExternalKeySignature?: string
): Promise<void> {
    const md = provider ?? new Metadata();
    const run = await md.GetEntityObject<MJCompanyIntegrationRunEntity>(
        'MJ: Company Integration Runs',
        contextUser
    );
    if (!run) {
        throw new FlatFileAccessDeniedError(`Could not verify RetryOfRunID '${retryOfRunID}'.`);
    }
    const loaded = await loadEntitySafely(
        run,
        retryOfRunID,
        `RetryOfRunID '${retryOfRunID}' was not found or is not accessible.`
    );
    if (!loaded) {
        throw new FlatFileAccessDeniedError(
            `RetryOfRunID '${retryOfRunID}' was not found or is not accessible.`
        );
    }
    if (!run.CompanyIntegrationID || !UUIDsEqual(run.CompanyIntegrationID, companyIntegrationID)) {
        throw new FlatFileAccessDeniedError(
            `RetryOfRunID '${retryOfRunID}' does not belong to Company Integration '${companyIntegrationID}'.`
        );
    }
    const statusLower = (run.Status ?? '').trim().toLowerCase();
    if (statusLower !== 'failed' && statusLower !== 'cancelled' && statusLower !== 'canceled') {
        throw new FlatFileRetryValidationError(
            retryOfRunID,
            `RetryOfRunID '${retryOfRunID}' has status '${run.Status}' and cannot be retried. Only Failed or Cancelled runs can be retried.`
        );
    }
    if (!run.ConfigData || run.ConfigData.trim().length === 0) {
        throw new FlatFileRetryValidationError(
            retryOfRunID,
            `RetryOfRunID '${retryOfRunID}' is not a direct flat-file import run (missing ConfigData metadata) and cannot be retried via flat-file import.`
        );
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(run.ConfigData);
    } catch {
        throw new FlatFileRetryValidationError(
            retryOfRunID,
            `RetryOfRunID '${retryOfRunID}' has malformed ConfigData metadata and cannot be safely retried.`
        );
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new FlatFileRetryValidationError(
            retryOfRunID,
            `RetryOfRunID '${retryOfRunID}' has invalid ConfigData metadata and cannot be safely retried.`
        );
    }
    const obj = parsed as Record<string, unknown>;
    const runType = typeof obj['RunType'] === 'string' ? obj['RunType'].trim() : '';
    if (runType !== FLAT_FILE_DIRECT_RUN_TYPE) {
        throw new FlatFileRetryValidationError(
            retryOfRunID,
            `RetryOfRunID '${retryOfRunID}' is not a direct flat-file import run (RunType='${runType || 'none'}') and cannot be retried via flat-file import.`
        );
    }
    const priorSig =
        typeof obj['ExternalKeySignature'] === 'string'
            ? obj['ExternalKeySignature']
            : null;
    if (expectedExternalKeySignature && priorSig && priorSig !== expectedExternalKeySignature) {
        throw new FlatFileRetryValidationError(
            retryOfRunID,
            `Retry mapping changed ExternalKeyColumns or row-expansion suffix relative to run '${retryOfRunID}'. Restore the original key columns or run a fresh import to avoid duplicate records.`
        );
    }
}

/**
 * Creates a live {@link FlatFileAiSuggestionProvider} backed by MemberJunction's
 * `MJ: AI Prompts` catalog and {@link AIPromptRunner}. Keeps static instructions in the system
 * prompt template (for KV cache stability and prompt-injection isolation) and passes untrusted
 * flat-file sheet metadata in a trailing `role: 'user'` conversation message. Fails soft
 * (returning `''` so deterministic heuristics run cleanly) when unavailable or on error.
 */
export function CreateMJFlatFileAiSuggestionProvider(
    options?: FlatFileAiPromptProviderOptions
): FlatFileAiSuggestionProvider {
    const promptName = (options?.PromptName ?? FLAT_FILE_COLUMN_MAPPING_PROMPT_NAME).trim().toLowerCase();

    return async (payload, contextUser) => {
        if (options?.CancellationToken?.aborted) {
            return '';
        }
        try {
            await AIEngine.Instance.Config(false, contextUser, options?.Provider);
            const prompt: MJAIPromptEntityExtended | undefined = AIEngine.Instance.Prompts.find(
                p => p.Name.trim().toLowerCase() === promptName && p.Status === 'Active'
            );
            if (!prompt) {
                return '';
            }

            const userDataMessage = buildBoundedAiPromptUserMessage(payload);
            if (!userDataMessage) {
                return '';
            }

            const promptParams = new AIPromptParams();
            promptParams.prompt = prompt;
            promptParams.contextUser = contextUser;
            promptParams.CredentialScope = options?.CredentialScope;
            if (options?.Provider instanceof DatabaseProviderBase) {
                promptParams.provider = options.Provider;
            }
            promptParams.cancellationToken = options?.CancellationToken;
            // Disable Nunjucks HTML escaping so JSON quotes are never corrupted to &quot;.
            promptParams.templateAutoescape = false;
            promptParams.templateMessageRole = 'system';
            // Prevent customer flat-file cell samples in conversationMessages from being logged to MJ: AI Prompt Runs.Messages.
            promptParams.OmitResultAndMessagesInRunLog = true;
            promptParams.conversationMessages = [{ role: 'user', content: userDataMessage }];

            const runner = new AIPromptRunner();
            const result = await runner.ExecutePrompt<Record<string, unknown>>(promptParams);
            if (!result.success || result.result === null || result.result === undefined) {
                if (result.errorMessage) {
                    LogError(`[FlatFileAiSuggestionProvider] Prompt '${prompt.Name}' failed: ${result.errorMessage}`);
                }
                return '';
            }
            return typeof result.result === 'string' ? result.result : JSON.stringify(result.result);
        } catch (err) {
            LogError(
                `[FlatFileAiSuggestionProvider] Unexpected prompt error: ${
                    err instanceof Error ? err.message : String(err)
                }`
            );
            return '';
        }
    };
}

/**
 * Creates a {@link FlatFileStoredContentLoader} backed by MemberJunction's {@link FileStorageEngine}
 * and {@link StorageAccessEvaluator}. Enforces object-key safety (`IsSafeStorageObjectKey`),
 * storage account Read authorization (`AssertAccountAccess`), active-provider checks, and
 * tracked `MJ: Files` row readability (`AssertTrackedObjectsReadable`) before downloading bytes.
 */
export function CreateMJFileStorageContentLoader(
    options?: FlatFileStorageLoaderOptions
): FlatFileStoredContentLoader {
    const maxFileBytes = options?.MaxFileBytes ?? DEFAULT_MAX_STORED_FILE_BYTES;
    return async (source: FlatFileSourceDescriptor, contextUser: UserInfo) => {
        if (options?.AbortSignal?.aborted) {
            throw new FlatFileImportCancelledError('Flat file storage download was cancelled.');
        }
        const storagePath = (source.StoragePath ?? '').trim();
        if (!storagePath) {
            throw new FlatFileInvalidInputError(`Flat file '${source.FileName}' is missing StoragePath.`);
        }
        assertSafeStoragePath(storagePath, source.FileName);

        // Warm FileStorageEngine using the system user when available so a cold-start unprivileged
        // caller cannot poison the process-wide account cache; ACL checks below strictly enforce contextUser.
        const configUser = await resolveStorageEngineWarmupUser(contextUser, options?.Provider);
        await FileStorageEngine.Instance.Config(false, configUser, options?.Provider);
        const resolvedAccount = resolveStorageAccountForSource(source);
        if (!resolvedAccount || resolvedAccount.provider.IsActive === false) {
            // Return the canonical access-denied error so callers cannot probe account existence.
            throw new StorageAccountAccessDeniedError();
        }
        const { account } = resolvedAccount;

        // Enforce account-level Read ACL BEFORE acquiring the process-wide cached storage driver.
        await StorageAccessEvaluator.Instance.AssertAccountAccess(
            account.ID,
            contextUser,
            'Read',
            options?.Provider
        );

        const driver = await FileStorageEngine.Instance.GetDriver(account.ID, contextUser);

        // Enforce tracked MJ: Files row-level Read ACL BEFORE reading metadata or bytes.
        await StorageAccessEvaluator.Instance.AssertTrackedObjectsReadable(
            account.ProviderID,
            [storagePath],
            contextUser,
            options?.Provider,
            driver
        );

        const lowerPath = storagePath.toLowerCase();
        const declaredXlsx =
            source.Format === 'xlsx' ||
            (source.Format === undefined &&
                (source.FileName.trim().toLowerCase().endsWith('.xlsx') || lowerPath.endsWith('.xlsx')));

        let metaSize: number | undefined;
        let metaContentType: string | undefined;
        if (typeof driver.GetObjectMetadata === 'function') {
            try {
                const metadata = await driver.GetObjectMetadata({ fullPath: storagePath });
                if (metadata?.isDirectory === true) {
                    throw new FlatFileInvalidInputError(
                        `StoragePath '${storagePath}' for flat file '${source.FileName}' refers to a directory, not a file.`
                    );
                }
                if (typeof metadata?.size === 'number' && Number.isFinite(metadata.size) && metadata.size >= 0) {
                    metaSize = metadata.size;
                }
                if (typeof metadata?.contentType === 'string') {
                    metaContentType = metadata.contentType.split(';')[0].trim().toLowerCase();
                }
            } catch (err) {
                if (err instanceof FlatFileInvalidInputError) {
                    throw err;
                }
                // Only proceed to streaming download when the driver supports streaming; non-streaming drivers
                // depend on HEAD metadata for pre-download size checks and should surface their real error.
                if (!(driver.SupportsStreaming && typeof driver.GetObjectStream === 'function')) {
                    throw err;
                }
            }
        }

        const isGoogleSheetExport = metaContentType === 'application/vnd.google-apps.spreadsheet';
        const isXlsxMime =
            metaContentType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
        if (isGoogleSheetExport && (source.Format === 'csv' || source.Format === 'tsv')) {
            throw new FlatFileInvalidInputError(
                `Flat file '${source.FileName}' is a Google Workspace spreadsheet (exported as XLSX) and cannot be parsed with explicit Format '${source.Format}'.`
            );
        }
        if (isXlsxMime && (source.Format === 'csv' || source.Format === 'tsv')) {
            throw new FlatFileInvalidInputError(
                `Flat file '${source.FileName}' has XLSX content type and cannot be parsed with explicit Format '${source.Format}'.`
            );
        }
        const effectiveMaxFileBytes =
            declaredXlsx || isGoogleSheetExport || isXlsxMime
                ? Math.min(maxFileBytes, MAX_STORED_XLSX_BYTES)
                : maxFileBytes;

        if (metaSize !== undefined && metaSize > effectiveMaxFileBytes) {
            throw new FlatFileInvalidInputError(
                `Flat file '${source.FileName}' (${metaSize} bytes) exceeds the maximum allowed size (${effectiveMaxFileBytes} bytes).`
            );
        }

        const rejectZipMagicFormat =
            source.Format === 'csv' || source.Format === 'tsv' ? source.Format : undefined;
        const bytes = await downloadBoundedStorageBytes(
            driver,
            storagePath,
            source.FileName,
            metaSize,
            effectiveMaxFileBytes,
            options?.AbortSignal,
            isGoogleSheetExport,
            rejectZipMagicFormat
        );
        const hasZipMagic =
            bytes.byteLength >= 4 &&
            bytes[0] === 0x50 &&
            bytes[1] === 0x4b &&
            bytes[2] === 0x03 &&
            bytes[3] === 0x04;
        if (hasZipMagic && rejectZipMagicFormat) {
            throw new FlatFileInvalidInputError(
                `Flat file '${source.FileName}' contains binary ZIP/XLSX data and cannot be parsed with explicit Format '${rejectZipMagicFormat}'.`
            );
        }
        const isBinary =
            declaredXlsx || isGoogleSheetExport || isXlsxMime || (source.Format === undefined && hasZipMagic);
        if (isBinary && bytes.byteLength > MAX_STORED_XLSX_BYTES) {
            throw new FlatFileInvalidInputError(
                `Flat file '${source.FileName}' (${bytes.byteLength} bytes) exceeds maximum compressed XLSX size (${MAX_STORED_XLSX_BYTES} bytes).`
            );
        }

        return isBinary
            ? { ContentBytes: bytes }
            : { ContentText: new TextDecoder('utf-8').decode(bytes) };
    };
}

/**
 * Resolves any {@link FlatFileInputFile} entries that supply `StoragePath` (without inline
 * `ContentText`/`ContentBase64`/`ContentBytes`) via MJ File Storage before parsing, enforcing
 * a shared aggregate byte ceiling across all inline and stored files in the request.
 */
export async function ResolveStoredFlatFileInputs(
    files: readonly FlatFileInputFile[],
    contextUser: UserInfo,
    contentLoader?: FlatFileStoredContentLoader,
    loaderOptions?: FlatFileStorageLoaderOptions
): Promise<FlatFileInputFile[]> {
    const needsStorage = files.some(
        f => f.StoragePath && f.ContentText === undefined && f.ContentBase64 === undefined && !f.ContentBytes
    );
    if (!needsStorage) {
        return [...files];
    }

    const maxFileBytes = loaderOptions?.MaxFileBytes ?? DEFAULT_MAX_STORED_FILE_BYTES;
    const maxTotalBytes = loaderOptions?.MaxTotalBytes ?? DEFAULT_MAX_STORED_FILE_BYTES;
    let totalBytes = 0;
    for (const file of files) {
        totalBytes += estimateInlineFileBytes(file);
        if (totalBytes > maxTotalBytes) {
            throw new Error(
                `Aggregate flat-file payload exceeds the maximum allowed size (${maxTotalBytes} bytes).`
            );
        }
    }

    const resolved: FlatFileInputFile[] = [];
    for (const file of files) {
        if (loaderOptions?.AbortSignal?.aborted) {
            throw new FlatFileImportCancelledError('Flat file storage resolution was cancelled.');
        }
        if (file.ContentText !== undefined || file.ContentBase64 !== undefined || file.ContentBytes) {
            resolved.push(file);
            continue;
        }
        if (!file.StoragePath) {
            resolved.push(file);
            continue;
        }
        const remainingBudget = maxTotalBytes - totalBytes;
        if (remainingBudget <= 0) {
            throw new Error(
                `Aggregate flat-file payload exceeds the maximum allowed size (${maxTotalBytes} bytes) before loading '${file.FileName}'.`
            );
        }
        const fileLimit = Math.min(maxFileBytes, remainingBudget);
        const loader =
            contentLoader ??
            CreateMJFileStorageContentLoader({
                ...loaderOptions,
                MaxFileBytes: fileLimit,
            });
        const loaded = await loader(
            {
                FileName: file.FileName,
                Format: file.Format,
                Delimiter: file.Delimiter,
                SheetName: file.SheetName,
                HasHeaderRow: file.HasHeaderRow,
                StoragePath: file.StoragePath,
                StorageAccountID: file.StorageAccountID,
                StorageAccountName: file.StorageAccountName,
            },
            contextUser
        );
        const loadedBytes =
            loaded.ContentBytes !== undefined
                ? loaded.ContentBytes.byteLength
                : loaded.ContentText !== undefined
                  ? Buffer.byteLength(loaded.ContentText, 'utf8')
                  : 0;
        if (loadedBytes > fileLimit) {
            throw new Error(
                `Flat file '${file.FileName}' (${loadedBytes} bytes) exceeds the remaining allowed payload budget (${fileLimit} bytes).`
            );
        }
        totalBytes += loadedBytes;
        if (totalBytes > maxTotalBytes) {
            throw new Error(
                `Aggregate flat-file payload (${totalBytes} bytes) exceeds the maximum allowed size (${maxTotalBytes} bytes).`
            );
        }
        const inferredXlsxFromZip =
            file.Format === undefined &&
            loaded.ContentBytes !== undefined &&
            loaded.ContentBytes.byteLength >= 4 &&
            loaded.ContentBytes[0] === 0x50 &&
            loaded.ContentBytes[1] === 0x4b &&
            loaded.ContentBytes[2] === 0x03 &&
            loaded.ContentBytes[3] === 0x04;
        const inferredXlsxFromStoragePath =
            file.Format === undefined && file.StoragePath.trim().toLowerCase().endsWith('.xlsx');
        resolved.push({
            ...file,
            Format: inferredXlsxFromZip || inferredXlsxFromStoragePath ? 'xlsx' : file.Format,
            ContentText: loaded.ContentText,
            ContentBytes: loaded.ContentBytes,
        });
    }
    return resolved;
}

function estimateInlineFileBytes(file: FlatFileInputFile): number {
    let total = 0;
    if (file.ContentBytes) {
        total += file.ContentBytes.byteLength;
    }
    if (file.ContentText !== undefined) {
        total += Buffer.byteLength(file.ContentText, 'utf8');
    }
    if (file.ContentBase64 !== undefined) {
        let nonWsCount = 0;
        const b64 = file.ContentBase64;
        for (let i = 0; i < b64.length; i++) {
            const code = b64.charCodeAt(i);
            if (code !== 32 && code !== 9 && code !== 10 && code !== 13) {
                nonWsCount++;
            }
        }
        total += Math.ceil((nonWsCount * 3) / 4);
    }
    return total;
}

function resolveStorageAccountForSource(source: FlatFileSourceDescriptor) {
    if (source.StorageAccountID) {
        return FileStorageEngine.Instance.ResolveStorageAccount(source.StorageAccountID);
    }
    if (source.StorageAccountName) {
        const byName = FileStorageEngine.Instance.GetAccountByName(source.StorageAccountName);
        return byName ? FileStorageEngine.Instance.ResolveStorageAccount(byName.ID) : null;
    }
    return FileStorageEngine.Instance.ResolveStorageAccount();
}

function formatAiPromptUserMessage(
    sourceSheets: unknown,
    targetEntities: unknown,
    expectedJsonSchema: string
): string {
    return [
        '## Source Flat-File Sheets (Untrusted Data)',
        '<untrusted_source_sheets>',
        JSON.stringify(sourceSheets),
        '</untrusted_source_sheets>',
        '',
        '## Target MemberJunction Entities',
        JSON.stringify(targetEntities),
        '',
        '## Required Output JSON Schema',
        expectedJsonSchema,
    ].join('\n');
}

function buildBoundedAiPromptUserMessage(
    payload: Parameters<FlatFileAiSuggestionProvider>[0]
): string | null {
    const full = formatAiPromptUserMessage(
        payload.SourceSheets,
        payload.TargetEntities,
        payload.ExpectedJsonSchema
    );
    if (full.length <= MAX_AI_PROMPT_USER_MESSAGE_CHARS) {
        return full;
    }

    // Pass 1: drop sample values to preserve full column and entity schema.
    const noSamples = payload.SourceSheets.map(sheet => ({
        ...sheet,
        Columns: sheet.Columns.map(col => ({ ...col, SampleValues: [] })),
    }));
    const withoutSamplesMsg = formatAiPromptUserMessage(
        noSamples,
        payload.TargetEntities,
        payload.ExpectedJsonSchema
    );
    if (withoutSamplesMsg.length <= MAX_AI_PROMPT_USER_MESSAGE_CHARS) {
        return withoutSamplesMsg;
    }

    // Pass 2: progressively reduce target entities to stay strictly under the character budget.
    let entityCap = Math.min(payload.TargetEntities.length, 20);
    while (entityCap >= 1) {
        const compactMsg = formatAiPromptUserMessage(
            noSamples,
            payload.TargetEntities.slice(0, entityCap),
            payload.ExpectedJsonSchema
        );
        if (compactMsg.length <= MAX_AI_PROMPT_USER_MESSAGE_CHARS) {
            return compactMsg;
        }
        entityCap = Math.floor(entityCap / 2);
    }
    return null;
}

async function resolveStorageEngineWarmupUser(
    contextUser: UserInfo,
    provider?: IMetadataProvider
): Promise<UserInfo> {
    try {
        const md = provider ?? Metadata.Provider;
        if (md) {
            const systemUser = await WellKnownUserSource.Instance.GetSystemUser(md);
            if (systemUser) {
                return systemUser;
            }
        }
    } catch {
        // Fall back to caller contextUser when system user lookup is unavailable (e.g. unit tests).
    }
    return contextUser;
}

/** Sentinel error thrown when a download exceeds the byte limit or is cancelled. */
class BoundedDownloadAbortError extends FlatFileInvalidInputError {
    public readonly IsCancelled: boolean;
    constructor(message: string, isCancelled: boolean = false) {
        super(message);
        this.name = 'BoundedDownloadAbortError';
        this.IsCancelled = isCancelled;
    }
}

function safeDestroyStream(stream: { destroy?: () => void; on?: (event: string, fn: () => void) => unknown }): void {
    if (typeof stream.on === 'function') {
        stream.on('error', () => {
            // Absorb post-destroy stream errors so Node never raises an unhandled error event.
        });
    }
    if (typeof stream.destroy === 'function') {
        stream.destroy();
    }
}

function isRangeStreamUnsupportedError(error: unknown): boolean {
    const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();
    return (
        msg.includes('416') ||
        msg.includes('invalidrange') ||
        msg.includes('range not satisfiable') ||
        msg.includes('range not supported') ||
        msg.includes('unsupported range')
    );
}

async function readBoundedStreamResult(
    streamResult: Awaited<ReturnType<NonNullable<Awaited<ReturnType<typeof FileStorageEngine.Instance.GetDriver>>['GetObjectStream']>>>,
    fileName: string,
    maxFileBytes: number,
    abortSignal?: AbortSignal,
    rejectZipMagicFormat?: 'csv' | 'tsv'
): Promise<Uint8Array> {
    const stream = streamResult.Stream;
    const reportedTotal = streamResult.ContentRange?.Total;
    if (typeof reportedTotal === 'number' && Number.isFinite(reportedTotal) && reportedTotal > maxFileBytes) {
        safeDestroyStream(stream);
        throw new BoundedDownloadAbortError(
            `Flat file '${fileName}' (${reportedTotal} bytes) exceeds the maximum allowed size (${maxFileBytes} bytes).`
        );
    }

    if (abortSignal?.aborted) {
        safeDestroyStream(stream);
        throw new BoundedDownloadAbortError('Flat file storage download was cancelled.', true);
    }

    const onAbort = (): void => {
        safeDestroyStream(stream);
    };
    abortSignal?.addEventListener('abort', onAbort, { once: true });

    try {
        const chunks: Uint8Array[] = [];
        let total = 0;
        const head4 = new Uint8Array(4);
        let headLen = 0;
        try {
            for await (const rawChunk of stream) {
                if (abortSignal?.aborted) {
                    safeDestroyStream(stream);
                    throw new BoundedDownloadAbortError('Flat file storage download was cancelled.', true);
                }
                const chunk =
                    rawChunk instanceof Uint8Array
                        ? rawChunk
                        : Buffer.from(String(rawChunk));
                if (rejectZipMagicFormat && headLen < 4 && chunk.byteLength > 0) {
                    const take = Math.min(4 - headLen, chunk.byteLength);
                    head4.set(chunk.subarray(0, take), headLen);
                    headLen += take;
                    if (
                        headLen === 4 &&
                        head4[0] === 0x50 &&
                        head4[1] === 0x4b &&
                        head4[2] === 0x03 &&
                        head4[3] === 0x04
                    ) {
                        safeDestroyStream(stream);
                        throw new FlatFileInvalidInputError(
                            `Flat file '${fileName}' contains binary ZIP/XLSX data and cannot be parsed with explicit Format '${rejectZipMagicFormat}'.`
                        );
                    }
                }
                total += chunk.byteLength;
                if (total > maxFileBytes) {
                    safeDestroyStream(stream);
                    throw new BoundedDownloadAbortError(
                        `Flat file '${fileName}' exceeds the maximum allowed size (${maxFileBytes} bytes).`
                    );
                }
                chunks.push(chunk);
            }
        } catch (streamErr) {
            if (streamErr instanceof BoundedDownloadAbortError || streamErr instanceof FlatFileInvalidInputError) {
                throw streamErr;
            }
            if (abortSignal?.aborted) {
                throw new BoundedDownloadAbortError('Flat file storage download was cancelled.', true);
            }
            throw streamErr;
        }
        if (abortSignal?.aborted) {
            throw new BoundedDownloadAbortError('Flat file storage download was cancelled.', true);
        }
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const c of chunks) {
            merged.set(c, offset);
            offset += c.byteLength;
        }
        return merged;
    } finally {
        abortSignal?.removeEventListener('abort', onAbort);
    }
}

async function downloadBoundedStorageBytes(
    driver: Awaited<ReturnType<typeof FileStorageEngine.Instance.GetDriver>>,
    storagePath: string,
    fileName: string,
    metaSize: number | undefined,
    maxFileBytes: number,
    abortSignal?: AbortSignal,
    isGoogleSheetExport: boolean = false,
    rejectZipMagicFormat?: 'csv' | 'tsv'
): Promise<Uint8Array> {
    if (abortSignal?.aborted) {
        throw new BoundedDownloadAbortError('Flat file storage download was cancelled.', true);
    }

    const callGetObject = async (): Promise<Buffer> => {
        try {
            const buf = await driver.GetObject({ fullPath: storagePath });
            if (abortSignal?.aborted) {
                throw new BoundedDownloadAbortError('Flat file storage download was cancelled.', true);
            }
            return buf;
        } catch (err) {
            if (err instanceof BoundedDownloadAbortError) {
                throw err;
            }
            if (abortSignal?.aborted) {
                throw new BoundedDownloadAbortError('Flat file storage download was cancelled.', true);
            }
            throw err;
        }
    };

    const callGetObjectStream = async (
        params: Parameters<NonNullable<typeof driver.GetObjectStream>>[0]
    ): Promise<Awaited<ReturnType<NonNullable<typeof driver.GetObjectStream>>>> => {
        try {
            const streamRes = await driver.GetObjectStream!(params);
            if (abortSignal?.aborted) {
                safeDestroyStream(streamRes.Stream);
                throw new BoundedDownloadAbortError('Flat file storage download was cancelled.', true);
            }
            return streamRes;
        } catch (err) {
            if (err instanceof BoundedDownloadAbortError) {
                throw err;
            }
            if (abortSignal?.aborted) {
                throw new BoundedDownloadAbortError('Flat file storage download was cancelled.', true);
            }
            throw err;
        }
    };

    // Google Workspace native spreadsheets (application/vnd.google-apps.spreadsheet) cannot be read via
    // GetObjectStream — GoogleDriveFileStorage requires GetObject (which exports to XLSX bytes).
    if (isGoogleSheetExport) {
        const buffer = await callGetObject();
        if (buffer.byteLength > maxFileBytes) {
            throw new FlatFileInvalidInputError(
                `Flat file '${fileName}' (${buffer.byteLength} bytes) exceeds the maximum allowed size (${maxFileBytes} bytes).`
            );
        }
        return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    }

    if (driver.SupportsStreaming && typeof driver.GetObjectStream === 'function') {
        if (metaSize === 0) {
            // 0-byte objects and virtual cloud exports (e.g. Google Sheets) use an unranged bounded stream
            // so chunk-by-chunk ceiling enforcement still protects Node heap without triggering HTTP 416.
            const streamResult = await callGetObjectStream({ fullPath: storagePath });
            return readBoundedStreamResult(streamResult, fileName, maxFileBytes, abortSignal, rejectZipMagicFormat);
        }

        try {
            const streamResult = await callGetObjectStream({
                fullPath: storagePath,
                Range: { Start: 0, End: maxFileBytes },
            });
            return await readBoundedStreamResult(
                streamResult,
                fileName,
                maxFileBytes,
                abortSignal,
                rejectZipMagicFormat
            );
        } catch (err) {
            if (err instanceof BoundedDownloadAbortError || err instanceof FlatFileInvalidInputError) {
                throw err;
            }
            if (abortSignal?.aborted) {
                throw new BoundedDownloadAbortError('Flat file storage download was cancelled.', true);
            }
            if (isRangeStreamUnsupportedError(err)) {
                // Retry once via an unranged bounded stream (never falling back to unbounded GetObject).
                const streamResult = await callGetObjectStream({ fullPath: storagePath });
                return readBoundedStreamResult(
                    streamResult,
                    fileName,
                    maxFileBytes,
                    abortSignal,
                    rejectZipMagicFormat
                );
            }
            // Do not fall back to unbounded GetObject on 404/403/500/network/mid-stream errors.
            throw err;
        }
    }

    if (abortSignal?.aborted) {
        throw new BoundedDownloadAbortError('Flat file storage download was cancelled.', true);
    }
    if (metaSize === undefined) {
        throw new FlatFileInvalidInputError(
            `Unable to verify file size for '${fileName}' before download on a non-streaming storage provider.`
        );
    }
    if (metaSize > maxFileBytes) {
        throw new FlatFileInvalidInputError(
            `Flat file '${fileName}' (${metaSize} bytes) exceeds the maximum allowed size (${maxFileBytes} bytes).`
        );
    }
    const buffer = await callGetObject();
    if (buffer.byteLength > maxFileBytes) {
        throw new FlatFileInvalidInputError(
            `Flat file '${fileName}' (${buffer.byteLength} bytes) exceeds the maximum allowed size (${maxFileBytes} bytes).`
        );
    }
    return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}

function assertSafeStoragePath(storagePath: string, fileName: string): void {
    const reject = (): never => {
        throw new FlatFileInvalidInputError(
            `Invalid StoragePath for flat file '${fileName}': path traversal, URL encoding/query delimiters, or absolute path is not permitted.`
        );
    };

    const trimmed = storagePath.trim();
    if (trimmed.length === 0) {
        reject();
    }
    // Reject any percent-encoded hex escape (%XX) outright (still permitting literal '%' like '50% off.csv')
    // and URL query/fragment delimiters ('?', '#') so URL-interpolating drivers (e.g. SharePoint Graph API)
    // cannot decode/strip paths differently from AssertTrackedObjectsReadable's exact MJ: Files ProviderKey lookup.
    if (containsPercentHexEscape(trimmed) || trimmed.includes('?') || trimmed.includes('#')) {
        reject();
    }
    if (!IsSafeStorageObjectKey(trimmed) || hasUnsafePathCharacteristics(trimmed)) {
        reject();
    }
}

function containsPercentHexEscape(value: string): boolean {
    for (let i = 0; i < value.length - 2; i++) {
        if (value[i] === '%' && isHexPair(value, i + 1)) {
            return true;
        }
    }
    return false;
}

function isHexPair(text: string, offset: number): boolean {
    return isHexCode(text.charCodeAt(offset)) && isHexCode(text.charCodeAt(offset + 1));
}

function isHexCode(code: number): boolean {
    return (
        (code >= 48 && code <= 57) ||
        (code >= 65 && code <= 70) ||
        (code >= 97 && code <= 102)
    );
}

function hasUnsafePathCharacteristics(value: string): boolean {
    const trimmed = value.trim();
    if (
        trimmed.startsWith('/') ||
        value.startsWith('/') ||
        value.includes('\\') ||
        value.includes('\0')
    ) {
        return true;
    }
    if (trimmed.length >= 2 && isAsciiLetter(trimmed.charCodeAt(0)) && trimmed[1] === ':') {
        return true;
    }
    const segments = trimmed.split('/');
    return segments.some(seg => seg === '..' || seg === '.');
}

function isAsciiLetter(code: number): boolean {
    return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

// Register the MJ FileStorageEngine-backed content loader as FlatFileIntegrationConnector's
// process-wide fallback so StoragePath sources work out-of-the-box on IntegrationEngine.RunSync
// whenever @memberjunction/integration-actions is loaded on the server.
if (!FlatFileIntegrationConnector.GetDefaultContentLoader()) {
    const defaultStorageLoader = CreateMJFileStorageContentLoader();
    FlatFileIntegrationConnector.RegisterDefaultContentLoader(
        async (source, _companyIntegration, contextUser) => defaultStorageLoader(source, contextUser)
    );
}
