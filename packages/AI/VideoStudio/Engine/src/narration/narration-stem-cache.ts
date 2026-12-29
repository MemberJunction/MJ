/**
 * @fileoverview Durable content-addressed narration speech stem cache backed by `MJ: Files`.
 *
 * Keys speech stems by their SHA-256 content digest (`narration-stem-<digest>.mp3`) and persists
 * duration, spoken text, prompt-run ID, and word timings inside `MJ: Files.Description`.
 *
 * Security invariant: every lookup queries `MJ: Files` and reads stored bytes strictly as
 * `ContextUser` (never elevated to system user), so a caller can only reuse speech stems whose
 * backing `MJ: Files` record and storage account they are explicitly authorized to read.
 *
 * @module @memberjunction/video-studio
 */

import {
    type IMetadataProvider,
    type IRunViewProvider,
    RunView,
    type UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString } from '@memberjunction/global';
import type { NarrationWordTiming } from '@memberjunction/video-studio-core';
import { ReadStoredFileWithType, StoreFile } from '../storage.js';

/** Deterministic filename prefix for content-addressed speech stems stored in `MJ: Files`. */
export const NARRATION_STEM_FILE_PREFIX = 'narration-stem-' as const;

/** Structured metadata marker stored in `MJ: Files.Description` for durable stem recovery. */
export const NARRATION_STEM_METADATA_MARKER = 'MJ_NARRATION_STEM_V1:' as const;

/** Maximum recent candidate rows checked per digest lookup in `MJ: Files`. */
const MAX_STEM_LOOKUP_CANDIDATES = 5; // Small scan window to tolerate legacy rows without metadata

/**
 * Cached synthesized narration stem stored and retrieved by content hash (`Digest`).
 */
export interface CachedNarrationStem {
    Digest: string;
    MimeType: string;
    Data: Buffer;
    DurationSeconds: number;
    FileID?: string;
    PromptRunID?: string;
    SpokenText?: string;
    WordTimings?: NarrationWordTiming[];
}

/**
 * Pluggable content-addressed speech stem cache keyed by `ComputeNarrationStemDigest`.
 * Reuse across renders guarantees unchanged narration lines incur 0 redundant TTS calls.
 */
export interface NarrationStemCache {
    Get(digest: string): Promise<CachedNarrationStem | undefined> | CachedNarrationStem | undefined;
    Set(digest: string, stem: CachedNarrationStem): Promise<void> | void;
}

/** Metadata envelope persisted inside `MJ: Files.Description` alongside a narration stem audio file. */
export interface StoredNarrationStemMetadata {
    Digest: string;
    DurationSeconds: number;
    PromptRunID?: string;
    SpokenText?: string;
    WordTimings?: NarrationWordTiming[];
}

/** Configuration options for {@link StoredFileNarrationStemCache}. */
export interface StoredFileNarrationStemCacheOptions {
    /** Authenticated caller whose `MJ: Files` RLS and storage-account read rights govern reuse. */
    ContextUser: UserInfo;
    /** Optional scoped metadata provider. */
    Provider?: IMetadataProvider;
    /** Optional `MJ: File Storage Accounts` ID used when `Set` uploads an unstored stem. */
    StorageAccountID?: string;
    /** Optional `MJ: Artifacts` ID for governed uploads via `Set`. */
    ArtifactID?: string;
    /** Optional `MJ: AI Agent Runs` ID for governed uploads via `Set`. */
    AgentRunID?: string;
}

interface StoredStemFileProjection {
    ID: string;
    Name?: string | null;
    Description?: string | null;
    ContentType?: string | null;
    Status?: string | null;
}

/**
 * Returns the deterministic `MJ: Files.Name` for a 64-character SHA-256 stem digest.
 */
export function FormatNarrationStemFileName(digest: string): string {
    const clean = (digest ?? '').trim().toLowerCase().replace(/[^a-f0-9]/g, '');
    return `${NARRATION_STEM_FILE_PREFIX}${clean}.mp3`;
}

/**
 * Formats an `MJ: Files.Description` value embedding structured stem metadata (`DurationSeconds`,
 * `WordTimings`, `SpokenText`, `PromptRunID`, `Digest`) after an optional human-readable prefix.
 */
export function FormatNarrationStemDescription(
    stem: Pick<CachedNarrationStem, 'Digest' | 'DurationSeconds' | 'PromptRunID' | 'SpokenText' | 'WordTimings'>,
    humanPrefix?: string,
): string {
    const payload: StoredNarrationStemMetadata = {
        Digest: stem.Digest,
        DurationSeconds: stem.DurationSeconds,
        ...(stem.PromptRunID ? { PromptRunID: stem.PromptRunID } : {}),
        ...(stem.SpokenText ? { SpokenText: stem.SpokenText } : {}),
        ...(stem.WordTimings && stem.WordTimings.length > 0 ? { WordTimings: stem.WordTimings } : {}),
    };
    const encoded = `${NARRATION_STEM_METADATA_MARKER}${JSON.stringify(payload)}`;
    return humanPrefix?.trim() ? `${humanPrefix.trim()}\n${encoded}` : encoded;
}

function isValidWordTiming(entry: unknown): entry is NarrationWordTiming {
    if (!entry || typeof entry !== 'object') {
        return false;
    }
    const candidate = entry as Record<string, unknown>;
    return (
        typeof candidate.Word === 'string' &&
        typeof candidate.StartSeconds === 'number' &&
        Number.isFinite(candidate.StartSeconds) &&
        typeof candidate.EndSeconds === 'number' &&
        Number.isFinite(candidate.EndSeconds)
    );
}

/**
 * Parses and validates the structured stem metadata envelope embedded in `MJ: Files.Description`.
 * Returns `null` when missing, malformed, or mismatched with `expectedDigest`.
 */
export function ParseNarrationStemDescription(
    description: string | null | undefined,
    expectedDigest: string,
): StoredNarrationStemMetadata | null {
    if (typeof description !== 'string') {
        return null;
    }
    const markerIndex = description.indexOf(NARRATION_STEM_METADATA_MARKER);
    if (markerIndex < 0) {
        return null;
    }
    const jsonText = description.slice(markerIndex + NARRATION_STEM_METADATA_MARKER.length).trim();
    if (!jsonText) {
        return null;
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(jsonText);
    } catch {
        return null;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return null;
    }
    const record = parsed as Record<string, unknown>;
    if (
        typeof record.Digest !== 'string' ||
        record.Digest.trim().toLowerCase() !== expectedDigest.trim().toLowerCase()
    ) {
        return null;
    }
    if (
        typeof record.DurationSeconds !== 'number' ||
        !Number.isFinite(record.DurationSeconds) ||
        record.DurationSeconds <= 0
    ) {
        return null;
    }

    const rawTimings = Array.isArray(record.WordTimings) ? record.WordTimings : undefined;
    const validTimings = rawTimings ? rawTimings.filter(isValidWordTiming) : undefined;

    return {
        Digest: record.Digest.trim().toLowerCase(),
        DurationSeconds: record.DurationSeconds,
        ...(typeof record.PromptRunID === 'string' && record.PromptRunID.trim()
            ? { PromptRunID: record.PromptRunID.trim() }
            : {}),
        ...(typeof record.SpokenText === 'string' && record.SpokenText.trim()
            ? { SpokenText: record.SpokenText }
            : {}),
        ...(validTimings && validTimings.length > 0 ? { WordTimings: validTimings } : {}),
    };
}

/**
 * Durable user-scoped {@link NarrationStemCache} backed by `MJ: Files` and `FileStorageEngine`.
 *
 * Queries `MJ: Files` and downloads audio bytes strictly as `ContextUser` so cross-user privacy
 * and RLS boundaries are enforced automatically.
 */
export class StoredFileNarrationStemCache implements NarrationStemCache {
    private readonly contextUser: UserInfo;
    private readonly provider?: IMetadataProvider;
    private readonly storageAccountId?: string;
    private readonly artifactId?: string;
    private readonly agentRunId?: string;
    private readonly localEntries = new Map<string, CachedNarrationStem>();

    public constructor(options: StoredFileNarrationStemCacheOptions) {
        this.contextUser = options.ContextUser;
        this.provider = options.Provider;
        this.storageAccountId = options.StorageAccountID;
        this.artifactId = options.ArtifactID;
        this.agentRunId = options.AgentRunID;
    }

    public async Get(digest: string): Promise<CachedNarrationStem | undefined> {
        const normalizedDigest = (digest ?? '').trim().toLowerCase();
        if (!normalizedDigest || !this.contextUser?.ID) {
            return undefined;
        }

        const localHit = this.localEntries.get(normalizedDigest);
        if (localHit) {
            return cloneCachedStem(localHit);
        }

        const candidates = await this.findReadableStemFiles(normalizedDigest);
        for (const row of candidates) {
            const hydrated = await this.tryHydrateStemCandidate(row, normalizedDigest);
            if (hydrated) {
                this.localEntries.set(normalizedDigest, cloneCachedStem(hydrated));
                return hydrated;
            }
        }
        return undefined;
    }

    public async Set(digest: string, stem: CachedNarrationStem): Promise<void> {
        const normalizedDigest = (digest ?? '').trim().toLowerCase();
        if (!normalizedDigest) {
            return;
        }
        let persistedFileId = stem.FileID;
        if (!persistedFileId && this.contextUser?.ID && stem.Data?.byteLength > 0) {
            try {
                persistedFileId = await StoreFile({
                    Content: Buffer.from(stem.Data),
                    FileName: FormatNarrationStemFileName(normalizedDigest),
                    MimeType: stem.MimeType || 'audio/mpeg',
                    Description: FormatNarrationStemDescription(
                        { ...stem, Digest: normalizedDigest },
                        `Cached AI-synthesized narration stem ${normalizedDigest.slice(0, 12)}`,
                    ),
                    ContextUser: this.contextUser,
                    StorageAccountID: this.storageAccountId,
                    ArtifactID: this.artifactId,
                    AgentRunID: this.agentRunId,
                    Provider: this.provider,
                });
            } catch {
                // Non-fatal: retain in per-instance cache even if durable storage is unavailable.
            }
        }

        this.localEntries.set(
            normalizedDigest,
            cloneCachedStem({
                ...stem,
                Digest: normalizedDigest,
                ...(persistedFileId ? { FileID: persistedFileId } : {}),
            }),
        );
    }

    private async findReadableStemFiles(normalizedDigest: string): Promise<StoredStemFileProjection[]> {
        try {
            const fileName = FormatNarrationStemFileName(normalizedDigest);
            const rv = new RunView(this.provider as unknown as IRunViewProvider);
            const res = await rv.RunView<StoredStemFileProjection>(
                {
                    EntityName: 'MJ: Files',
                    ExtraFilter: `Name = '${EscapeSQLString(fileName)}' AND Status = 'Uploaded'`,
                    OrderBy: '__mj_CreatedAt DESC',
                    Fields: ['ID', 'Name', 'Description', 'ContentType', 'Status'],
                    MaxRows: MAX_STEM_LOOKUP_CANDIDATES,
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                },
                this.contextUser,
            );
            if (!res.Success || !Array.isArray(res.Results)) {
                return [];
            }
            return res.Results;
        } catch {
            return [];
        }
    }

    private async tryHydrateStemCandidate(
        row: StoredStemFileProjection,
        normalizedDigest: string,
    ): Promise<CachedNarrationStem | undefined> {
        if (!row?.ID?.trim()) {
            return undefined;
        }
        const meta = ParseNarrationStemDescription(row.Description, normalizedDigest);
        if (!meta) {
            return undefined;
        }
        try {
            const stored = await ReadStoredFileWithType(row.ID, this.contextUser, this.provider);
            if (!stored.Bytes || stored.Bytes.byteLength === 0) {
                return undefined;
            }
            return {
                Digest: normalizedDigest,
                MimeType: stored.ContentType || row.ContentType || 'audio/mpeg',
                Data: Buffer.from(stored.Bytes),
                DurationSeconds: meta.DurationSeconds,
                FileID: row.ID,
                ...(meta.PromptRunID ? { PromptRunID: meta.PromptRunID } : {}),
                ...(meta.SpokenText ? { SpokenText: meta.SpokenText } : {}),
                ...(meta.WordTimings ? { WordTimings: structuredClone(meta.WordTimings) } : {}),
            };
        } catch {
            return undefined;
        }
    }
}

function cloneCachedStem(stem: CachedNarrationStem): CachedNarrationStem {
    return {
        ...stem,
        Data: Buffer.from(stem.Data),
        ...(stem.WordTimings ? { WordTimings: structuredClone(stem.WordTimings) } : {}),
    };
}
