import {
    DatabaseProviderBase,
    LogError,
    Metadata,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import type { MJCompanyIntegrationEntity, MJIntegrationEntity } from '@memberjunction/core-entities';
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

/** Default maximum byte size downloaded from MJ File Storage per flat-file input (50 MiB). */
const DEFAULT_MAX_STORED_FILE_BYTES = 50 * 1024 * 1024;

/** Loads file text or binary bytes from MJ File Storage for a flat-file source descriptor. */
export type FlatFileStoredContentLoader = (
    source: FlatFileSourceDescriptor,
    contextUser: UserInfo
) => Promise<{ ContentText?: string; ContentBytes?: Uint8Array }>;

/** Options for {@link CreateMJFileStorageContentLoader}. */
export interface FlatFileStorageLoaderOptions {
    /** Maximum bytes permitted per downloaded file (defaults to 50 MiB). */
    MaxFileBytes?: number;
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
 * Verifies that `companyIntegrationID` exists, is readable by `contextUser`, and belongs to the
 * Flat File Import integration so callers cannot pollute SaaS connectors' Configuration, Runs,
 * Record Maps, or Entity Maps.
 */
export async function AssertCompanyIntegrationIsFlatFile(
    companyIntegrationID: string,
    contextUser: UserInfo,
    provider?: IMetadataProvider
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

    const integrationName = (ci.Integration ?? '').trim().toLowerCase();
    if (integrationName.includes('flat file')) {
        return;
    }

    if (ci.IntegrationID) {
        const integration = await md.GetEntityObject<MJIntegrationEntity>('MJ: Integrations', contextUser);
        if (integration && (await integration.Load(ci.IntegrationID))) {
            const nameLower = (integration.Name ?? '').trim().toLowerCase();
            const classLower = (integration.ClassName ?? '').trim().toLowerCase();
            if (nameLower.includes('flat file') || classLower === 'flatfileintegrationconnector') {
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
                JSON.stringify(payload.SourceSheets, null, 2),
                '</untrusted_source_sheets>',
                '',
                '## Target MemberJunction Entities',
                JSON.stringify(payload.TargetEntities, null, 2),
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
            // Also populate data variables in case a customized prompt template references them directly.
            promptParams.data = {
                SourceSheetsJson: JSON.stringify(payload.SourceSheets, null, 2),
                TargetEntitiesJson: JSON.stringify(payload.TargetEntities, null, 2),
                ExpectedJsonSchema: payload.ExpectedJsonSchema,
            };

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

        const bytes = await downloadBoundedStorageBytes(driver, storagePath, source.FileName, metaSize, maxFileBytes);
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
 * `ContentText`/`ContentBase64`/`ContentBytes`) via MJ File Storage before parsing.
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

    const loader = contentLoader ?? CreateMJFileStorageContentLoader(loaderOptions);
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
        resolved.push({
            ...file,
            ContentText: loaded.ContentText,
            ContentBytes: loaded.ContentBytes,
        });
    }
    return resolved;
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

async function downloadBoundedStorageBytes(
    driver: Awaited<ReturnType<typeof FileStorageEngine.Instance.GetDriver>>,
    storagePath: string,
    fileName: string,
    metaSize: number | undefined,
    maxFileBytes: number
): Promise<Uint8Array> {
    // When HEAD metadata did not provide size and the driver supports range streaming, cap bytes read in flight.
    if (metaSize === undefined && driver.SupportsStreaming && typeof driver.GetObjectStream === 'function') {
        const streamResult = await driver.GetObjectStream({
            fullPath: storagePath,
            Range: { Start: 0, End: maxFileBytes },
        });
        const chunks: Uint8Array[] = [];
        let total = 0;
        for await (const rawChunk of streamResult.Stream) {
            const chunk =
                rawChunk instanceof Uint8Array
                    ? rawChunk
                    : Buffer.from(String(rawChunk));
            total += chunk.byteLength;
            if (total > maxFileBytes) {
                if (typeof streamResult.Stream.destroy === 'function') {
                    streamResult.Stream.destroy();
                }
                throw new Error(
                    `Flat file '${fileName}' exceeds the maximum allowed size (${maxFileBytes} bytes).`
                );
            }
            chunks.push(chunk);
        }
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const c of chunks) {
            merged.set(c, offset);
            offset += c.byteLength;
        }
        return merged;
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

    if (!IsSafeStorageObjectKey(storagePath)) {
        reject();
    }

    // Also decode iteratively (up to 3 rounds) so double/triple percent-encoded traversals
    // (e.g. `%252e%252e/etc/passwd`) or malformed percent escapes cannot slip past single-pass checks.
    let current = storagePath;
    for (let round = 0; round < 3; round++) {
        if (hasUnsafePathCharacteristics(current)) {
            reject();
        }
        let decoded: string;
        try {
            decoded = decodeURIComponent(current);
        } catch {
            reject();
            return;
        }
        if (decoded === current) {
            break;
        }
        current = decoded;
    }
    if (hasUnsafePathCharacteristics(current)) {
        reject();
    }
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
