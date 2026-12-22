import {
    BuildValidatedHostRecordWhereClause,
    LogError,
    Metadata,
    RunView,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    MJTranscriptEntity,
    MJTranscriptionRunEntity,
    MJTranscriptSegmentEntity,
    TRANSCRIPT_ENTITY_NAME,
    type MJTranscriptEntity_ITranscriptMetadata,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import type { ParsedTranscript } from './transcript-parsing.js';

const TRANSCRIPTION_RUN_ENTITY_NAME = 'MJ: Transcription Runs' as const;
const TRANSCRIPT_SEGMENT_ENTITY_NAME = 'MJ: Transcript Segments' as const;
/** Matches SQL column `Transcript.Title nvarchar(255)`. */
const MAX_PERSISTED_TITLE_LENGTH = 255;
const SAFE_SCHEMA_IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

type SqlCapableTranscriptProvider = IMetadataProvider & {
    PlatformKey?: string;
    ExecuteSQL<T = Record<string, unknown>>(
        query: string,
        parameters?: unknown[],
        options?: { description?: string; ignoreLogging?: boolean; isMutation?: boolean },
        contextUser?: UserInfo
    ): Promise<T[]>;
};

function asSqlCapableProvider(provider: IMetadataProvider | undefined): SqlCapableTranscriptProvider | undefined {
    const candidate = (provider ?? Metadata.Provider) as Partial<SqlCapableTranscriptProvider> | undefined;
    return candidate && typeof candidate.ExecuteSQL === 'function'
        ? (candidate as SqlCapableTranscriptProvider)
        : undefined;
}

function resolveCoreSchema(provider: SqlCapableTranscriptProvider): string {
    const configured = provider.ConfigData?.MJCoreSchemaName?.trim();
    return configured && SAFE_SCHEMA_IDENTIFIER_RE.test(configured) ? configured : '__mj';
}

/**
 * Thrown fail-closed when transcript retrieval or persistence authorization checks fail
 * (F22 participant/identity check or F25 host record read authorization check).
 */
export class TranscriptAuthorizationError extends Error {
    public readonly Code: 'NOT_MEETING_PARTICIPANT' | 'HOST_RECORD_NOT_READABLE';

    constructor(
        message: string,
        code: 'NOT_MEETING_PARTICIPANT' | 'HOST_RECORD_NOT_READABLE' = 'NOT_MEETING_PARTICIPANT'
    ) {
        super(message);
        this.name = 'TranscriptAuthorizationError';
        this.Code = code;
    }
}

/**
 * Persistence seam allowing {@link BaseTranscriptSource} to write normalized `MJ: Transcripts`,
 * `MJ: Transcription Runs`, and `MJ: Transcript Segments` idempotently (injectable for unit tests).
 */
export interface ITranscriptPersistenceStore {
    FindExistingByExternalKey(
        meetingProviderId: string | null,
        externalTranscriptKey: string,
        contextUser: UserInfo
    ): Promise<ExistingTranscriptLookupResult | null>;

    PersistTranscript(input: PersistTranscriptInput): Promise<PersistedTranscriptRecord>;

    /**
     * Optional pre-deduplication hook verifying `contextUser` Read access on `(hostEntityId, hostRecordId)` (F25/F26).
     */
    VerifyHostRecordReadAccess?(
        hostEntityId: string | null,
        hostRecordId: string | null,
        contextUser: UserInfo | undefined
    ): Promise<void>;
}

export interface ExistingTranscriptLookupResult {
    TranscriptID: string;
    TranscriptionRunID: string | null;
    OwnerUserID: string;
    Status: MJTranscriptEntity['Status'];
    CanCallerRead: boolean;
    SegmentCount: number;
    WordCount: number;
    DurationMs: number | null;
    Speakers: string[];
    PlainText: string;
}

export interface PersistTranscriptInput {
    /** Optional existing owner-owned `Failed` transcript ID to resume non-destructively with `RunNumber + 1`. */
    ExistingFailedTranscriptID?: string | null;
    Title: string;
    SourceKind: MJTranscriptEntity['SourceKind'];
    OwnerUserID: string;
    /** Calling user context required to verify Read authorization on any supplied HostEntityID/HostRecordID (F25). */
    ContextUser?: UserInfo;
    MeetingProviderID: string | null;
    ExternalTranscriptKey: string | null;
    HostEntityID: string | null;
    HostRecordID: string | null;
    LanguageCode: string | null;
    ProviderName: string;
    Parsed: ParsedTranscript;
    DurationMs: number | null;
    Metadata: MJTranscriptEntity_ITranscriptMetadata;
}

export interface PersistedTranscriptRecord {
    TranscriptID: string;
    TranscriptionRunID: string;
    SegmentCount: number;
    WordCount: number;
    DurationMs: number | null;
}

function truncateTitle(value: string | null | undefined, fallback: string): string {
    const cleaned = (value ?? '').trim() || fallback;
    return cleaned.length > MAX_PERSISTED_TITLE_LENGTH
        ? cleaned.slice(0, MAX_PERSISTED_TITLE_LENGTH)
        : cleaned;
}

/**
 * Default {@link ITranscriptPersistenceStore} writing `MJ: Transcripts`, `MJ: Transcription Runs`,
 * and `MJ: Transcript Segments` under `System` authority while validating caller readability via
 * a caller-scoped `RunView` before ever returning another owner's existing transcript row.
 */
export class DefaultTranscriptPersistenceStore implements ITranscriptPersistenceStore {
    private static readonly transcriptClaimQueues = new Map<string, Promise<void>>();
    private readonly metadataProvider?: IMetadataProvider;

    constructor(metadataProvider?: IMetadataProvider) {
        this.metadataProvider = metadataProvider;
    }

    /** Serializes in-process claim and failure transitions for the same transcript ID. */
    private async withTranscriptClaimLock<T>(transcriptId: string, fn: () => Promise<T>): Promise<T> {
        const key = transcriptId.trim().toLowerCase();
        const previous = DefaultTranscriptPersistenceStore.transcriptClaimQueues.get(key) ?? Promise.resolve();
        let release!: () => void;
        const next = new Promise<void>((resolve) => {
            release = resolve;
        });
        const tail = previous.then(() => next);
        DefaultTranscriptPersistenceStore.transcriptClaimQueues.set(key, tail);
        await previous;
        try {
            return await fn();
        } finally {
            release();
            if (DefaultTranscriptPersistenceStore.transcriptClaimQueues.get(key) === tail) {
                DefaultTranscriptPersistenceStore.transcriptClaimQueues.delete(key);
            }
        }
    }

    public async FindExistingByExternalKey(
        meetingProviderId: string | null,
        externalTranscriptKey: string,
        contextUser: UserInfo
    ): Promise<ExistingTranscriptLookupResult | null> {
        const systemUser = UserCache.Instance.GetSystemUser();
        if (!systemUser) {
            throw new Error('System user is unavailable in UserCache for transcript deduplication lookup.');
        }

        const rv = this.createRunView();
        const providerClause = meetingProviderId
            ? `MeetingProviderID = '${EscapeSQLString(meetingProviderId)}'`
            : 'MeetingProviderID IS NULL';
        const filter =
            `${providerClause} AND ExternalTranscriptKey = '${EscapeSQLString(externalTranscriptKey)}'`;
        const existingResult = await rv.RunView<MJTranscriptEntity>(
            {
                EntityName: TRANSCRIPT_ENTITY_NAME,
                ExtraFilter: filter,
                MaxRows: 1,
                ResultType: 'entity_object',
            },
            systemUser
        );

        if (!existingResult.Success || existingResult.Results.length === 0) {
            return null;
        }

        const existing = existingResult.Results[0];
        const isOwner = UUIDsEqual(existing.OwnerUserID, contextUser.ID);
        let canCallerRead = isOwner;

        if (!canCallerRead) {
            // Verify Native DB RLS / ResourcePermission access strictly as contextUser.
            const callerCheck = await rv.RunView<MJTranscriptEntity>(
                {
                    EntityName: TRANSCRIPT_ENTITY_NAME,
                    ExtraFilter: `ID = '${EscapeSQLString(existing.ID)}'`,
                    MaxRows: 1,
                    ResultType: 'entity_object',
                },
                contextUser
            );
            canCallerRead = callerCheck.Success && callerCheck.Results.length > 0;
        }

        if (!canCallerRead) {
            return {
                TranscriptID: existing.ID,
                TranscriptionRunID: existing.ActiveTranscriptionRunID ?? null,
                OwnerUserID: existing.OwnerUserID,
                Status: existing.Status,
                CanCallerRead: false,
                SegmentCount: 0,
                WordCount: 0,
                DurationMs: null,
                Speakers: [],
                PlainText: '',
            };
        }

        // Only completed `Ready` transcripts with an active run have finalized segments to return.
        if (existing.Status !== 'Ready' || !existing.ActiveTranscriptionRunID) {
            return {
                TranscriptID: existing.ID,
                TranscriptionRunID: existing.ActiveTranscriptionRunID ?? null,
                OwnerUserID: existing.OwnerUserID,
                Status: existing.Status,
                CanCallerRead: true,
                SegmentCount: 0,
                WordCount: 0,
                DurationMs: null,
                Speakers: [],
                PlainText: '',
            };
        }

        // Load active run segments strictly for the authorized reader.
        const segFilter =
            `TranscriptID = '${EscapeSQLString(existing.ID)}' ` +
            `AND TranscriptionRunID = '${EscapeSQLString(existing.ActiveTranscriptionRunID)}'`;
        const segResult = await rv.RunView<MJTranscriptSegmentEntity>(
            {
                EntityName: TRANSCRIPT_SEGMENT_ENTITY_NAME,
                ExtraFilter: segFilter,
                OrderBy: 'Sequence ASC',
                ResultType: 'entity_object',
            },
            systemUser
        );

        const segments = segResult.Success ? segResult.Results : [];
        const speakers: string[] = [];
        const seenSpeakers = new Set<string>();
        const lines: string[] = [];
        for (const seg of segments) {
            const label = seg.SpeakerLabel?.trim() || null;
            if (label) {
                const key = label.toLowerCase();
                if (!seenSpeakers.has(key)) {
                    seenSpeakers.add(key);
                    speakers.push(label);
                }
                lines.push(`${label}: ${seg.Text}`);
            } else {
                lines.push(seg.Text);
            }
        }

        return {
            TranscriptID: existing.ID,
            TranscriptionRunID: existing.ActiveTranscriptionRunID,
            OwnerUserID: existing.OwnerUserID,
            Status: existing.Status,
            CanCallerRead: true,
            SegmentCount: existing.SegmentCount,
            WordCount: existing.WordCount,
            DurationMs: existing.DurationMs ?? null,
            Speakers: speakers,
            PlainText: lines.join('\n'),
        };
    }

    public async PersistTranscript(input: PersistTranscriptInput): Promise<PersistedTranscriptRecord> {
        const systemUser = UserCache.Instance.GetSystemUser();
        if (!systemUser) {
            throw new Error('System user is unavailable in UserCache for persisting transcript records.');
        }

        const md = this.metadataProvider ?? new Metadata();

        // F25: Verify caller Read permission on any supplied HostEntityID / HostRecordID BEFORE
        // creating or updating any MJ: Transcripts record under System authority.
        const hostEntityId = input.HostEntityID?.trim() || null;
        const hostRecordId = input.HostRecordID?.trim() || null;
        if (hostEntityId || hostRecordId) {
            await this.verifyHostRecordReadAccess(md, hostEntityId, hostRecordId, input.ContextUser);
        }

        const transcript = await md.GetEntityObject<MJTranscriptEntity>(
            TRANSCRIPT_ENTITY_NAME,
            systemUser
        );

        let nextRunNumber = 1;
        if (input.ExistingFailedTranscriptID?.trim()) {
            const existingId = input.ExistingFailedTranscriptID.trim();
            await this.claimFailedTranscriptForProcessing(transcript, existingId, input, systemUser);

            // Compute MAX(RunNumber) + 1 only after winning the atomic Failed -> Processing claim.
            const rv = this.createRunView();
            const priorRuns = await rv.RunView<MJTranscriptionRunEntity>(
                {
                    EntityName: TRANSCRIPTION_RUN_ENTITY_NAME,
                    ExtraFilter: `TranscriptID = '${EscapeSQLString(transcript.ID)}'`,
                    OrderBy: 'RunNumber DESC',
                    MaxRows: 1,
                    ResultType: 'entity_object',
                },
                systemUser
            );
            const highestRun = priorRuns.Success && priorRuns.Results.length > 0 ? priorRuns.Results[0].RunNumber : 0;
            nextRunNumber = Math.max(1, highestRun + 1);
        } else {
            transcript.NewRecord();
            transcript.Title = truncateTitle(input.Title, 'Meeting Transcript');
            transcript.SourceKind = input.SourceKind;
            transcript.OwnerUserID = input.OwnerUserID;
            // Always Private by default — sharing is always an explicit act by the owner.
            transcript.VisibilityScope = 'Private';
            transcript.MeetingProviderID = input.MeetingProviderID;
            transcript.ExternalTranscriptKey = input.ExternalTranscriptKey;
            if (hostEntityId && hostRecordId) {
                transcript.HostEntityID = hostEntityId;
                transcript.HostRecordID = hostRecordId;
            }
            transcript.LanguageCode = input.LanguageCode;
            transcript.Status = 'Processing';
            transcript.DurationMs = input.DurationMs;
            transcript.SegmentCount = 0;
            transcript.WordCount = 0;
            transcript.MetadataJSON = JSON.stringify(input.Metadata);

            const savedTranscript = await transcript.Save();
            if (!savedTranscript) {
                throw new Error(
                    `Failed to save MJ: Transcripts record: ${transcript.LatestResult?.Message ?? 'Unknown error'}`
                );
            }
        }

        const run = await md.GetEntityObject<MJTranscriptionRunEntity>(
            TRANSCRIPTION_RUN_ENTITY_NAME,
            systemUser
        );
        run.NewRecord();
        run.TranscriptID = transcript.ID;
        run.RunNumber = nextRunNumber;
        run.RunKind = 'Import';
        run.ExecutionLocation = 'ExternalProvider';
        run.ProviderName = input.ProviderName;
        const diarizationMethod: MJTranscriptionRunEntity['DiarizationMethod'] =
            input.Parsed.Speakers.length > 0 ? 'ProviderLabels' : 'None';
        run.DiarizationMethod = diarizationMethod;
        run.Status = 'Running';
        run.StartedAt = new Date();
        run.SegmentCount = 0;

        const savedRun = await run.Save();
        if (!savedRun) {
            await this.markTranscriptFailed(transcript, systemUser);
            throw new Error(
                `Failed to create MJ: Transcription Runs record: ${run.LatestResult?.Message ?? 'Unknown error'}`
            );
        }

        try {
            const segments = input.Parsed.Segments;
            for (let i = 0; i < segments.length; i++) {
                const seg = segments[i];
                const segEntity = await md.GetEntityObject<MJTranscriptSegmentEntity>(
                    TRANSCRIPT_SEGMENT_ENTITY_NAME,
                    systemUser
                );
                segEntity.NewRecord();
                segEntity.TranscriptID = transcript.ID;
                segEntity.TranscriptionRunID = run.ID;
                segEntity.Sequence = i;
                segEntity.StartMs = Math.max(0, Math.round(seg.StartMs));
                segEntity.EndMs = Math.max(segEntity.StartMs, Math.round(seg.EndMs));
                segEntity.AudioChannel = 'External';
                segEntity.SpeakerKey = seg.SpeakerKey;
                segEntity.SpeakerLabel = seg.Speaker;
                segEntity.Text = seg.Text;
                segEntity.IsFinal = true;

                const savedSeg = await segEntity.Save();
                if (!savedSeg) {
                    throw new Error(
                        `Failed to create MJ: Transcript Segments row #${i}: ${segEntity.LatestResult?.Message ?? 'Unknown error'}`
                    );
                }
            }

            run.Status = 'Completed';
            run.CompletedAt = new Date();
            run.SegmentCount = segments.length;
            const completedRun = await run.Save();
            if (!completedRun) {
                throw new Error(
                    `Failed to mark MJ: Transcription Runs completed: ${run.LatestResult?.Message ?? 'Unknown error'}`
                );
            }

            const finalDurationMs = input.DurationMs ?? input.Parsed.DurationMs;
            transcript.ActiveTranscriptionRunID = run.ID;
            transcript.SegmentCount = segments.length;
            transcript.WordCount = input.Parsed.WordCount;
            transcript.DurationMs = finalDurationMs;
            transcript.Status = 'Ready';
            const finalizedTranscript = await transcript.Save();
            if (!finalizedTranscript) {
                throw new Error(
                    `Failed to finalize MJ: Transcripts record: ${transcript.LatestResult?.Message ?? 'Unknown error'}`
                );
            }

            return {
                TranscriptID: transcript.ID,
                TranscriptionRunID: run.ID,
                SegmentCount: segments.length,
                WordCount: input.Parsed.WordCount,
                DurationMs: finalDurationMs,
            };
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            run.Status = 'Failed';
            run.CompletedAt = new Date();
            run.ErrorMessage = msg.slice(0, 2000);
            await run.Save().catch((e) => LogError(`Failed to update TranscriptionRun error status: ${e}`));
            await this.markTranscriptFailed(transcript, systemUser);
            throw error;
        }
    }

    private createRunView(): RunView {
        return this.metadataProvider ? RunView.FromMetadataProvider(this.metadataProvider) : new RunView();
    }

    /**
     * F25: Public entry point allowing `BaseTranscriptSource` to verify `(HostEntityID, HostRecordID)`
     * Read authorization before deduplication short-circuiting as well as inside `PersistTranscript`.
     */
    public async VerifyHostRecordReadAccess(
        hostEntityId: string | null,
        hostRecordId: string | null,
        contextUser: UserInfo | undefined
    ): Promise<void> {
        const trimmedEntityId = hostEntityId?.trim() || null;
        const trimmedRecordId = hostRecordId?.trim() || null;
        if (!trimmedEntityId && !trimmedRecordId) {
            return;
        }
        const md = this.metadataProvider ?? new Metadata();
        await this.verifyHostRecordReadAccess(md, trimmedEntityId, trimmedRecordId, contextUser);
    }

    /**
     * F25: Verifies fail-closed that `contextUser` has Read permission on the specific
     * `(HostEntityID, HostRecordID)` record before linking a transcript to it.
     */
    private async verifyHostRecordReadAccess(
        md: IMetadataProvider | Metadata,
        hostEntityId: string | null,
        hostRecordId: string | null,
        contextUser: UserInfo | undefined
    ): Promise<void> {
        if (!hostEntityId || !hostRecordId) {
            throw new TranscriptAuthorizationError(
                'HostEntityID and HostRecordID must both be provided when linking a transcript to a host record.',
                'HOST_RECORD_NOT_READABLE'
            );
        }
        if (!IsValidUUID(hostEntityId)) {
            throw new TranscriptAuthorizationError(
                'Unable to link transcript: HostEntityID must be a valid UUID.',
                'HOST_RECORD_NOT_READABLE'
            );
        }
        if (!contextUser || !contextUser.ID?.trim()) {
            throw new TranscriptAuthorizationError(
                'Authenticated contextUser is required to verify Read access on the host record.',
                'HOST_RECORD_NOT_READABLE'
            );
        }

        const entityInfo =
            typeof md.EntityByID === 'function'
                ? md.EntityByID(hostEntityId)
                : (md.Entities ?? []).find((e) => UUIDsEqual(e.ID, hostEntityId));
        if (!entityInfo || typeof entityInfo.GetUserPermisions !== 'function') {
            throw new TranscriptAuthorizationError(
                'Unable to link transcript: target host entity was not found or cannot be verified.',
                'HOST_RECORD_NOT_READABLE'
            );
        }

        const perms = entityInfo.GetUserPermisions(contextUser);
        if (!perms?.CanRead) {
            throw new TranscriptAuthorizationError(
                `Access denied: caller lacks Read permission on host entity '${entityInfo.Name}'.`,
                'HOST_RECORD_NOT_READABLE'
            );
        }

        const maybeQuoter = md as { QuoteIdentifier?: (name: string) => string };
        const quoteIdentifier =
            typeof maybeQuoter.QuoteIdentifier === 'function'
                ? (name: string) => maybeQuoter.QuoteIdentifier!(name)
                : undefined;
        const extraFilter = BuildValidatedHostRecordWhereClause(entityInfo, hostRecordId, quoteIdentifier);
        if (!extraFilter) {
            throw new TranscriptAuthorizationError(
                'Unable to link transcript: HostRecordID does not match the target host entity primary key structure.',
                'HOST_RECORD_NOT_READABLE'
            );
        }

        const pkFieldNames = entityInfo.PrimaryKeys.map((pk) => pk.Name);
        const rv = this.createRunView();
        const check = await rv.RunView(
            {
                EntityName: entityInfo.Name,
                ExtraFilter: extraFilter,
                Fields: pkFieldNames.length > 0 ? pkFieldNames : undefined,
                MaxRows: 1,
                ResultType: 'simple',
            },
            contextUser
        );

        if (!check.Success || check.Results.length === 0) {
            throw new TranscriptAuthorizationError(
                `Access denied: caller cannot read the specified host record on '${entityInfo.Name}'.`,
                'HOST_RECORD_NOT_READABLE'
            );
        }
    }

    /** Atomically transitions an owner-owned `Failed` transcript to `Processing`. */
    private async claimFailedTranscriptForProcessing(
        transcript: MJTranscriptEntity,
        existingId: string,
        input: PersistTranscriptInput,
        systemUser: UserInfo
    ): Promise<void> {
        await this.withTranscriptClaimLock(existingId, async () => {
            const loaded = await transcript.Load(existingId);
            if (!loaded) {
                throw new Error(
                    `Failed to load existing MJ: Transcripts '${existingId}' for retry.`
                );
            }
            if (!UUIDsEqual(transcript.OwnerUserID, input.OwnerUserID) || transcript.Status !== 'Failed') {
                throw new Error(
                    `Refusing to resume MJ: Transcripts '${transcript.ID}': record is not a Failed transcript owned by the caller.`
                );
            }

            const nextTitle = truncateTitle(input.Title, transcript.Title || 'Meeting Transcript');
            const nextLanguageCode = input.LanguageCode ?? transcript.LanguageCode;
            const nextMetadataJson = JSON.stringify(input.Metadata);

            const sqlProvider = asSqlCapableProvider(this.metadataProvider);
            if (sqlProvider) {
                const schema = resolveCoreSchema(sqlProvider);
                const rows = sqlProvider.PlatformKey === 'postgresql'
                    ? await sqlProvider.ExecuteSQL<{ ID?: string }>(
                        `UPDATE ${schema}."Transcript"
                         SET "Title" = $1,
                             "LanguageCode" = $2,
                             "Status" = 'Processing',
                             "DurationMs" = $3,
                             "MetadataJSON" = $4
                         WHERE "ID" = $5
                           AND "OwnerUserID" = $6
                           AND "Status" = 'Failed'
                         RETURNING "ID"`,
                        [nextTitle, nextLanguageCode, input.DurationMs, nextMetadataJson, existingId, input.OwnerUserID],
                        { description: 'TranscriptPersistenceStore.ClaimFailed(pg)', ignoreLogging: true, isMutation: true },
                        systemUser
                    )
                    : await sqlProvider.ExecuteSQL<{ ID?: string }>(
                        `DECLARE @Out TABLE ([ID] UNIQUEIDENTIFIER);
                         UPDATE [${schema}].[Transcript]
                         SET [Title] = ?,
                             [LanguageCode] = ?,
                             [Status] = 'Processing',
                             [DurationMs] = ?,
                             [MetadataJSON] = ?
                         OUTPUT INSERTED.[ID] INTO @Out
                         WHERE [ID] = ?
                           AND [OwnerUserID] = ?
                           AND [Status] = 'Failed';
                         SELECT [ID] FROM @Out;`,
                        [nextTitle, nextLanguageCode, input.DurationMs, nextMetadataJson, existingId, input.OwnerUserID],
                        { description: 'TranscriptPersistenceStore.ClaimFailed(mssql)', ignoreLogging: true, isMutation: true },
                        systemUser
                    );

                if (!Array.isArray(rows) || rows.length === 0) {
                    throw new Error(
                        `Refusing to resume MJ: Transcripts '${existingId}': record is no longer a Failed transcript owned by the caller.`
                    );
                }

                await transcript.Load(existingId);
                return;
            }

            transcript.Title = nextTitle;
            transcript.LanguageCode = nextLanguageCode;
            transcript.Status = 'Processing';
            transcript.DurationMs = input.DurationMs;
            transcript.MetadataJSON = nextMetadataJson;
            const saved = await transcript.Save();
            if (!saved) {
                throw new Error(
                    `Failed to save MJ: Transcripts record: ${transcript.LatestResult?.Message ?? 'Unknown error'}`
                );
            }
        });
    }

    private async markTranscriptFailed(transcript: MJTranscriptEntity, systemUser: UserInfo): Promise<void> {
        try {
            const sqlProvider = asSqlCapableProvider(this.metadataProvider);
            if (sqlProvider) {
                const schema = resolveCoreSchema(sqlProvider);
                if (sqlProvider.PlatformKey === 'postgresql') {
                    await sqlProvider.ExecuteSQL<{ ID?: string }>(
                        `UPDATE ${schema}."Transcript"
                         SET "Status" = 'Failed'
                         WHERE "ID" = $1
                           AND "Status" = 'Processing'
                           AND "ActiveTranscriptionRunID" IS NULL
                         RETURNING "ID"`,
                        [transcript.ID],
                        { description: 'TranscriptPersistenceStore.MarkFailed(pg)', ignoreLogging: true, isMutation: true },
                        systemUser
                    );
                } else {
                    await sqlProvider.ExecuteSQL<{ ID?: string }>(
                        `DECLARE @Out TABLE ([ID] UNIQUEIDENTIFIER);
                         UPDATE [${schema}].[Transcript]
                         SET [Status] = 'Failed'
                         OUTPUT INSERTED.[ID] INTO @Out
                         WHERE [ID] = ?
                           AND [Status] = 'Processing'
                           AND [ActiveTranscriptionRunID] IS NULL;
                         SELECT [ID] FROM @Out;`,
                        [transcript.ID],
                        { description: 'TranscriptPersistenceStore.MarkFailed(mssql)', ignoreLogging: true, isMutation: true },
                        systemUser
                    );
                }
                return;
            }

            await this.withTranscriptClaimLock(transcript.ID, async () => {
                const md = this.metadataProvider ?? new Metadata();
                const fresh = await md.GetEntityObject<MJTranscriptEntity>(TRANSCRIPT_ENTITY_NAME, systemUser);
                const loaded = await fresh.Load(transcript.ID);
                if (!loaded || fresh.Status !== 'Processing' || fresh.ActiveTranscriptionRunID) {
                    return;
                }
                fresh.Status = 'Failed';
                await fresh.Save();
            });
        } catch (error) {
            LogError(`Failed to mark MJ: Transcripts '${transcript.ID}' as Failed: ${error}`);
        }
    }
}
