import { LogError, type UserInfo } from '@memberjunction/core';
import { AIPromptParams, type MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { AIEngine } from '@memberjunction/aiengine';
import type {
    FlatFileAiSuggestionProvider,
    FlatFileInputFile,
    FlatFileSourceDescriptor,
} from '@memberjunction/integration-engine';
import { FileStorageEngine } from '@memberjunction/storage';

/** Default `MJ: AI Prompts` name executed for semantic flat-file column mapping. */
export const FLAT_FILE_COLUMN_MAPPING_PROMPT_NAME = 'Flat File Column Mapping';

/** Default maximum byte size downloaded from MJ File Storage per flat-file input (50 MiB). */
const DEFAULT_MAX_STORED_FILE_BYTES = 50 * 1024 * 1024;

/** Maximum iterative URL-decoding passes applied when checking StoragePath for traversal sequences. */
const MAX_URL_DECODE_PASSES = 5;

/** Loads file text or binary bytes from MJ File Storage for a flat-file source descriptor. */
export type FlatFileStoredContentLoader = (
    source: FlatFileSourceDescriptor,
    contextUser: UserInfo
) => Promise<{ ContentText?: string; ContentBytes?: Uint8Array }>;

/** Options for {@link CreateMJFileStorageContentLoader}. */
export interface FlatFileStorageLoaderOptions {
    /** Maximum bytes permitted per downloaded file (defaults to 50 MiB). */
    MaxFileBytes?: number;
}

/** Options for {@link CreateMJFlatFileAiSuggestionProvider}. */
export interface FlatFileAiPromptProviderOptions {
    /** Optional override for the `MJ: AI Prompts` name (defaults to `Flat File Column Mapping`). */
    PromptName?: string;
    /** Optional credential scope forwarded from the calling `RunActionParams`. */
    CredentialScope?: AIPromptParams['CredentialScope'];
}

/**
 * Creates a live {@link FlatFileAiSuggestionProvider} backed by MemberJunction's
 * `MJ: AI Prompts` catalog and {@link AIPromptRunner}. Fails soft (returning `''` so
 * deterministic heuristics run cleanly) when the prompt is not configured or execution fails.
 */
export function CreateMJFlatFileAiSuggestionProvider(
    options?: FlatFileAiPromptProviderOptions
): FlatFileAiSuggestionProvider {
    const promptName = (options?.PromptName ?? FLAT_FILE_COLUMN_MAPPING_PROMPT_NAME).trim().toLowerCase();

    return async (payload, contextUser) => {
        try {
            await AIEngine.Instance.Config(false, contextUser);
            const prompt: MJAIPromptEntityExtended | undefined = AIEngine.Instance.Prompts.find(
                p => p.Name.trim().toLowerCase() === promptName && p.Status === 'Active'
            );
            if (!prompt) {
                return '';
            }

            const promptParams = new AIPromptParams();
            promptParams.prompt = prompt;
            promptParams.contextUser = contextUser;
            promptParams.CredentialScope = options?.CredentialScope;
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
 * Creates a {@link FlatFileContentLoader} backed by MemberJunction's {@link FileStorageEngine}.
 * Resolves `StorageAccountID`, `StorageAccountName`, or the default active storage account,
 * checks path safety, and downloads the object bytes through the provider driver.
 */
export function CreateMJFileStorageContentLoader(
    options?: FlatFileStorageLoaderOptions
): FlatFileStoredContentLoader {
    const maxFileBytes = options?.MaxFileBytes ?? DEFAULT_MAX_STORED_FILE_BYTES;
    return async (source: FlatFileSourceDescriptor, contextUser: UserInfo) => {
        const storagePath = (source.StoragePath ?? '').trim();
        if (!storagePath) {
            throw new Error(`Flat file '${source.FileName}' is missing StoragePath.`);
        }
        assertSafeStoragePath(storagePath, source.FileName);

        await FileStorageEngine.Instance.Config(false, contextUser);
        const account = resolveStorageAccountForSource(source);
        if (!account) {
            throw new Error(
                `No active MJ File Storage account found to load '${source.FileName}' from '${storagePath}'.`
            );
        }

        const driver = await FileStorageEngine.Instance.GetDriver(account.ID, contextUser);
        if (typeof driver.GetObjectMetadata === 'function') {
            let metaSize: number | undefined;
            try {
                const metadata = await driver.GetObjectMetadata({ fullPath: storagePath });
                if (typeof metadata?.size === 'number' && Number.isFinite(metadata.size)) {
                    metaSize = metadata.size;
                }
            } catch {
                // Proceed to GetObject so drivers lacking HEAD metadata or returning 404 surface their canonical error.
            }
            if (metaSize !== undefined && metaSize > maxFileBytes) {
                throw new Error(
                    `Flat file '${source.FileName}' (${metaSize} bytes) exceeds the maximum allowed size (${maxFileBytes} bytes).`
                );
            }
        }
        const buffer = await driver.GetObject({ fullPath: storagePath });
        if (buffer.byteLength > maxFileBytes) {
            throw new Error(
                `Flat file '${source.FileName}' (${buffer.byteLength} bytes) exceeds the maximum allowed size (${maxFileBytes} bytes).`
            );
        }
        const bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
        const isBinary =
            source.Format === 'xlsx' || source.FileName.trim().toLowerCase().endsWith('.xlsx');

        return isBinary
            ? { ContentBytes: new Uint8Array(bytes) }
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
    contentLoader?: FlatFileStoredContentLoader
): Promise<FlatFileInputFile[]> {
    const needsStorage = files.some(
        f => f.StoragePath && f.ContentText === undefined && f.ContentBase64 === undefined && !f.ContentBytes
    );
    if (!needsStorage) {
        return [...files];
    }

    const loader = contentLoader ?? CreateMJFileStorageContentLoader();
    const resolved: FlatFileInputFile[] = [];
    for (const file of files) {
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
        return FileStorageEngine.Instance.GetAccountById(source.StorageAccountID) ?? null;
    }
    if (source.StorageAccountName) {
        return FileStorageEngine.Instance.GetAccountByName(source.StorageAccountName) ?? null;
    }
    return FileStorageEngine.Instance.ResolveStorageAccount()?.account ?? null;
}

function assertSafeStoragePath(storagePath: string, fileName: string): void {
    const candidates: string[] = [storagePath];
    let current = storagePath;
    for (let pass = 0; pass < MAX_URL_DECODE_PASSES; pass++) {
        let decoded: string;
        try {
            decoded = decodeURIComponent(current);
        } catch {
            // Invalid percent-encoding: stop decoding and validate collected candidates.
            break;
        }
        if (decoded === current) {
            break;
        }
        candidates.push(decoded);
        current = decoded;
        if (pass === MAX_URL_DECODE_PASSES - 1) {
            try {
                if (decodeURIComponent(current) !== current) {
                    throw new Error(
                        `Invalid StoragePath for flat file '${fileName}': excessive URL encoding is not permitted.`
                    );
                }
            } catch (err) {
                if (err instanceof Error && err.message.includes('excessive URL encoding')) {
                    throw err;
                }
            }
        }
    }

    for (const candidate of candidates) {
        const normalized = candidate.replace(/\\/g, '/');
        const hasNull = normalized.includes('\0');
        const isAbsolute = normalized.startsWith('/');
        const hasWindowsDrive =
            normalized.length >= 2 &&
            isAsciiLetter(normalized.charCodeAt(0)) &&
            normalized[1] === ':';
        const segments = normalized.split('/');
        if (hasNull || isAbsolute || hasWindowsDrive || segments.some(seg => seg === '..')) {
            throw new Error(
                `Invalid StoragePath for flat file '${fileName}': path traversal or absolute path is not permitted.`
            );
        }
    }
}

function isAsciiLetter(code: number): boolean {
    return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}
