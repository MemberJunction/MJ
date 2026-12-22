import {
    DatabaseProviderBase,
    LogError,
    Metadata,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import type { MJCompanyIntegrationEntity, MJIntegrationEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { AIPromptParams, type MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { AIEngine } from '@memberjunction/aiengine';
import type {
    FlatFileAiSuggestionProvider,
    FlatFileInputFile,
    FlatFileSourceDescriptor,
} from '@memberjunction/integration-engine';
import {
    FileStorageEngine,
    IsSafeStorageObjectKey,
    StorageAccessEvaluator,
    StorageAccountAccessDeniedError,
} from '@memberjunction/storage';

/** Default `MJ: AI Prompts` name executed for semantic flat-file column mapping. */
export const FLAT_FILE_COLUMN_MAPPING_PROMPT_NAME = 'Flat File Column Mapping';

/** Canonical `MJ: Integrations` ID for the built-in Flat File Import connector. */
export const FLAT_FILE_INTEGRATION_ID = 'FE2F3E69-96D2-4D83-893D-7DE42AFDFED5';

/** Default maximum byte size downloaded from MJ File Storage per flat-file input and in aggregate (50 MiB). */
const DEFAULT_MAX_STORED_FILE_BYTES = 50 * 1024 * 1024;

/** Maximum iterative percent-decoding rounds permitted when validating StoragePath keys. */
const MAX_STORAGE_PATH_DECODE_ROUNDS = 5;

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
    const loaded = await ci.Load(companyIntegrationID);
    if (!loaded) {
        throw new Error(`Company Integration '${companyIntegrationID}' was not found or is not accessible.`);
    }
    if (requireActive && ci.IsActive === false) {
        throw new Error(
            `Company Integration '${companyIntegrationID}' is inactive and cannot be targeted by flat-file import actions.`
        );
    }

    if (ci.IntegrationID && UUIDsEqual(ci.IntegrationID, FLAT_FILE_INTEGRATION_ID)) {
        return;
    }

    const integrationName = (ci.Integration ?? '').trim().toLowerCase();
    if (integrationName === 'flat file import') {
        return;
    }

    if (ci.IntegrationID) {
        const integration = await md.GetEntityObject<MJIntegrationEntity>('MJ: Integrations', contextUser);
        if (integration && (await integration.Load(ci.IntegrationID))) {
            const nameLower = (integration.Name ?? '').trim().toLowerCase();
            const classLower = (integration.ClassName ?? '').trim().toLowerCase();
            if (classLower === 'flatfileintegrationconnector' || nameLower === 'flat file import') {
                return;
            }
        }
    }

    throw new Error(
        `Company Integration '${companyIntegrationID}' is not configured for Flat File Import and cannot be targeted by flat-file import actions.`
    );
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

            const userDataMessage = [
                '## Source Flat-File Sheets (Untrusted Data)',
                '<untrusted_source_sheets>',
                JSON.stringify(payload.SourceSheets),
                '</untrusted_source_sheets>',
                '',
                '## Target MemberJunction Entities',
                JSON.stringify(payload.TargetEntities),
                '',
                '## Required Output JSON Schema',
                payload.ExpectedJsonSchema,
            ].join('\n');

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
            throw new Error('Flat file storage download was cancelled.');
        }
        const storagePath = (source.StoragePath ?? '').trim();
        if (!storagePath) {
            throw new Error(`Flat file '${source.FileName}' is missing StoragePath.`);
        }
        assertSafeStoragePath(storagePath, source.FileName);

        await FileStorageEngine.Instance.Config(false, contextUser, options?.Provider);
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

        let metaSize: number | undefined;
        if (typeof driver.GetObjectMetadata === 'function') {
            try {
                const metadata = await driver.GetObjectMetadata({ fullPath: storagePath });
                if (metadata?.isDirectory === true) {
                    throw new Error(
                        `StoragePath '${storagePath}' for flat file '${source.FileName}' refers to a directory, not a file.`
                    );
                }
                if (typeof metadata?.size === 'number' && Number.isFinite(metadata.size)) {
                    metaSize = metadata.size;
                }
            } catch (err) {
                if (err instanceof Error && err.message.includes('refers to a directory')) {
                    throw err;
                }
                // Proceed to download so drivers lacking HEAD metadata surface their canonical error.
            }
            if (metaSize !== undefined && metaSize > maxFileBytes) {
                throw new Error(
                    `Flat file '${source.FileName}' (${metaSize} bytes) exceeds the maximum allowed size (${maxFileBytes} bytes).`
                );
            }
        }

        const bytes = await downloadBoundedStorageBytes(
            driver,
            storagePath,
            source.FileName,
            metaSize,
            maxFileBytes,
            options?.AbortSignal
        );
        const lowerPath = storagePath.toLowerCase();
        const isBinary =
            source.Format === 'xlsx' ||
            source.FileName.trim().toLowerCase().endsWith('.xlsx') ||
            lowerPath.endsWith('.xlsx');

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
            throw new Error('Flat file storage resolution was cancelled.');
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
        resolved.push({
            ...file,
            ContentText: loaded.ContentText,
            ContentBytes: loaded.ContentBytes,
        });
    }
    return resolved;
}

function estimateInlineFileBytes(file: FlatFileInputFile): number {
    if (file.ContentBytes) {
        return file.ContentBytes.byteLength;
    }
    if (file.ContentText !== undefined) {
        return Buffer.byteLength(file.ContentText, 'utf8');
    }
    if (file.ContentBase64 !== undefined) {
        const cleanedLen = file.ContentBase64.replace(/\s+/g, '').length;
        return Math.ceil((cleanedLen * 3) / 4);
    }
    return 0;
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

/** Sentinel error thrown when a download exceeds the byte limit or is cancelled (must not fall back to GetObject). */
class BoundedDownloadAbortError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'BoundedDownloadAbortError';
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

async function downloadBoundedStorageBytes(
    driver: Awaited<ReturnType<typeof FileStorageEngine.Instance.GetDriver>>,
    storagePath: string,
    fileName: string,
    metaSize: number | undefined,
    maxFileBytes: number,
    abortSignal?: AbortSignal
): Promise<Uint8Array> {
    if (abortSignal?.aborted) {
        throw new BoundedDownloadAbortError('Flat file storage download was cancelled.');
    }

    // Stream whenever the driver supports range streaming and the object is not known to be 0 bytes
    // (0-byte files and Google Workspace virtual docs fall through cleanly to GetObject).
    if (driver.SupportsStreaming && typeof driver.GetObjectStream === 'function' && metaSize !== 0) {
        try {
            const streamResult = await driver.GetObjectStream({
                fullPath: storagePath,
                Range: { Start: 0, End: maxFileBytes },
            });
            const stream = streamResult.Stream;
            const reportedTotal = streamResult.ContentRange?.Total;
            if (typeof reportedTotal === 'number' && Number.isFinite(reportedTotal) && reportedTotal > maxFileBytes) {
                safeDestroyStream(stream);
                throw new BoundedDownloadAbortError(
                    `Flat file '${fileName}' (${reportedTotal} bytes) exceeds the maximum allowed size (${maxFileBytes} bytes).`
                );
            }

            const onAbort = (): void => {
                safeDestroyStream(stream);
            };
            abortSignal?.addEventListener('abort', onAbort, { once: true });

            try {
                const chunks: Uint8Array[] = [];
                let total = 0;
                for await (const rawChunk of stream) {
                    if (abortSignal?.aborted) {
                        safeDestroyStream(stream);
                        throw new BoundedDownloadAbortError('Flat file storage download was cancelled.');
                    }
                    const chunk =
                        rawChunk instanceof Uint8Array
                            ? rawChunk
                            : Buffer.from(String(rawChunk));
                    total += chunk.byteLength;
                    if (total > maxFileBytes) {
                        safeDestroyStream(stream);
                        throw new BoundedDownloadAbortError(
                            `Flat file '${fileName}' exceeds the maximum allowed size (${maxFileBytes} bytes).`
                        );
                    }
                    chunks.push(chunk);
                }
                if (abortSignal?.aborted) {
                    throw new BoundedDownloadAbortError('Flat file storage download was cancelled.');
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
        } catch (err) {
            if (err instanceof BoundedDownloadAbortError || abortSignal?.aborted) {
                throw err;
            }
            // Fall back to GetObject for providers that reject range requests (e.g. HTTP 416 on empty files or Google Workspace exports).
        }
    }

    if (abortSignal?.aborted) {
        throw new Error('Flat file storage download was cancelled.');
    }
    const buffer = await driver.GetObject({ fullPath: storagePath });
    if (buffer.byteLength > maxFileBytes) {
        throw new Error(
            `Flat file '${fileName}' (${buffer.byteLength} bytes) exceeds the maximum allowed size (${maxFileBytes} bytes).`
        );
    }
    return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}

function assertSafeStoragePath(storagePath: string, fileName: string): void {
    const reject = (): never => {
        throw new Error(
            `Invalid StoragePath for flat file '${fileName}': path traversal, unsafe encoding, or absolute path is not permitted.`
        );
    };

    // Iteratively decode only valid `%XX` hex escape pairs (preserving literal `%` in filenames like `50% off.csv`)
    // and enforce IsSafeStorageObjectKey + traversal checks on every layer.
    let current = storagePath;
    for (let round = 0; round < MAX_STORAGE_PATH_DECODE_ROUNDS; round++) {
        if (!IsSafeStorageObjectKey(current) || hasUnsafePathCharacteristics(current)) {
            reject();
        }
        const decoded = decodePercentHexPairsOnce(current);
        if (decoded === current) {
            return;
        }
        current = decoded;
    }
    if (
        !IsSafeStorageObjectKey(current) ||
        hasUnsafePathCharacteristics(current) ||
        decodePercentHexPairsOnce(current) !== current
    ) {
        reject();
    }
}

/**
 * Decodes valid `%[0-9a-fA-F]{2}` sequences one layer in linear time while preserving bare
 * literal `%` characters (e.g. `'50% off.csv'`) that are not part of a hex escape.
 */
function decodePercentHexPairsOnce(value: string): string {
    if (!value.includes('%')) {
        return value;
    }
    let out = '';
    let i = 0;
    while (i < value.length) {
        if (value[i] === '%' && i + 2 < value.length && isHexPair(value, i + 1)) {
            const bytes: number[] = [];
            while (i < value.length && value[i] === '%' && i + 2 < value.length && isHexPair(value, i + 1)) {
                bytes.push(parseInt(value.slice(i + 1, i + 3), 16));
                i += 3;
            }
            out += Buffer.from(bytes).toString('utf8');
        } else {
            out += value[i];
            i++;
        }
    }
    return out;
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
    if (value.startsWith('/') || value.includes('\\') || value.includes('\0')) {
        return true;
    }
    if (value.length >= 2 && isAsciiLetter(value.charCodeAt(0)) && value[1] === ':') {
        return true;
    }
    const segments = value.split('/');
    return segments.some(seg => seg === '..' || seg === '.');
}

function isAsciiLetter(code: number): boolean {
    return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}
