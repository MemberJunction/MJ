import { IMetadataProvider, RunView, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import {
    ArtifactMetadataEngine,
    MJArtifactEntity,
    MJArtifactVersionEntity,
    MJFileEntity,
    MJNotetakerNoteEntity,
    MJNotetakerNoteEntity_INotetakerNoteCitation,
    MJNotetakerSessionEntity,
    MJNotetakerSessionParticipantEntity,
    MJNotetakerTypeEntity,
    MJTranscriptEntity,
    MJTranscriptionRunEntity,
    MJTranscriptSegmentEntity,
} from '@memberjunction/core-entities';
import { AIPromptParams, MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { AIPromptRunner, AISpeechToTextRunner } from '@memberjunction/ai-prompts';
import { SpeechTranscriptSegment } from '@memberjunction/ai';
import { FileStorageEngine } from '@memberjunction/storage';
import { EscapeSQLString, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import {
    NOTETAKER_NOTE_ENTITY,
    NOTETAKER_SESSION_ENTITY,
    NOTETAKER_TRANSCRIPTION_RUN_ENTITY,
    NOTETAKER_TRANSCRIPT_ENTITY,
    NOTETAKER_TRANSCRIPT_SEGMENT_ENTITY,
    NOTETAKER_TYPE_ENTITY,
    type INotetakerAudioStorageAdapter,
    type INotetakerEnhancementAdapter,
    type INotetakerSpeechToTextAdapter,
    type NotetakerLoadedSegment,
    type NotetakerLoadedTemplate,
    type NotetakerLoadedType,
    type PublishNotetakerNoteResult,
} from './notetaker-types';
import { VerifyNotetakerCallerCanReadHostRecord } from './notetaker-validation';
import { DEFAULT_STT_WINDOW_MAX_BYTES, SplitPcm16WavIntoWindows } from './notetaker-audio';

/** Preferred Artifact Type names when publishing a NotetakerNote as an MJ Doc (`ADV-2`), matching built-in `metadata/artifact-types/` names. */
export const PREFERRED_NOTE_ARTIFACT_TYPE_NAMES: readonly string[] = Object.freeze([
    'Markdown Document',
    'MJ Doc',
    'Markdown',
    'Document',
    'Generic Text',
    'Text',
]);

const EMAIL_REGEX = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
/** Default built-in AI Prompt name used by `CreateDefaultNotetakerEnhancementAdapter` when a `NotetakerType` omits `EnhancementPromptID`. */
export const DEFAULT_NOTETAKER_ENHANCEMENT_PROMPT_NAME = 'Notetaker: Enhance Meeting Notes';

/**
 * Redacts all email addresses consistently in a single pass, returning a map for output restoration.
 */
export function RedactNotetakerEmails(
    text: string,
    extraEmails: ReadonlyArray<string | null | undefined> = []
): { Redacted: string; TokenToEmail: Map<string, string> } {
    const emailToToken = new Map<string, string>();
    const tokenToEmail = new Map<string, string>();
    let seq = 0;

    const getToken = (rawEmail: string): string => {
        const lower = rawEmail.trim().toLowerCase();
        const existing = emailToToken.get(lower);
        if (existing) return existing;
        seq += 1;
        const token = `[REDACTED_EMAIL_${seq}]`;
        emailToToken.set(lower, token);
        tokenToEmail.set(token, rawEmail.trim());
        return token;
    };

    for (const candidate of extraEmails) {
        if (candidate && candidate.includes('@')) {
            getToken(candidate);
        }
    }

    const redacted = text.replace(EMAIL_REGEX, (match) => getToken(match));
    return { Redacted: redacted, TokenToEmail: tokenToEmail };
}

/** Restores email placeholders produced by {@link RedactNotetakerEmails}. */
export function RestoreNotetakerEmails(text: string, tokenToEmail: ReadonlyMap<string, string>): string {
    let out = text;
    for (const [token, email] of tokenToEmail.entries()) {
        out = out.replaceAll(token, () => email);
    }
    return out;
}

/**
 * Default STT adapter backed by {@link AISpeechToTextRunner}.
 * Automatically downsamples and splits meeting-length WAV buffers into `<= 20 MiB` windows,
 * offsetting each window's returned segments by the exact sample-derived window start time.
 */
export function CreateDefaultNotetakerSttAdapter(
    runnerFactory: () => Pick<AISpeechToTextRunner, 'RunSpeechToText'> = () => new AISpeechToTextRunner(),
    maxWindowBytes: number = DEFAULT_STT_WINDOW_MAX_BYTES
): INotetakerSpeechToTextAdapter {
    return {
        TranscribeAudio: async (params) => {
            const windows = SplitPcm16WavIntoWindows(params.AudioData, maxWindowBytes);
            const runner = runnerFactory();
            const texts: string[] = [];
            const mergedSegments: SpeechTranscriptSegment[] = [];
            let totalDurationSeconds = 0;
            let anyDuration = false;
            let lastPromptRunId: string | null = null;
            let lastDriverClass: string | null = null;
            let lastModelId: string | null = null;
            let usedLocalInference = false;
            let diarizationMethod: 'CloudDiarization' | 'LocalDiarization' | 'None' = 'None';

            for (let i = 0; i < windows.length; i++) {
                const win = windows[i];
                const res = await runner.RunSpeechToText({
                    audioData: win.WavBytes,
                    fileName: windows.length > 1 ? `part-${i}-${params.FileName}` : params.FileName,
                    Diarize: params.Diarize,
                    SpeakerCountHint: params.SpeakerCountHint,
                    language: params.LanguageCode,
                    ContextUser: params.ContextUser,
                });
                if (!res.Success) {
                    return {
                        Success: false,
                        Transcript: '',
                        ErrorMessage: res.ErrorMessage ?? `STT failed on audio window ${i + 1}/${windows.length}.`,
                    };
                }
                if (res.Transcript?.trim()) {
                    texts.push(res.Transcript.trim());
                }
                if (typeof res.DurationSeconds === 'number' && res.DurationSeconds > 0) {
                    totalDurationSeconds += res.DurationSeconds;
                    anyDuration = true;
                }
                if (res.PromptRunID) {
                    lastPromptRunId = res.PromptRunID;
                }
                if (res.DriverClass) {
                    lastDriverClass = res.DriverClass;
                }
                if (res.ModelID) {
                    lastModelId = res.ModelID;
                }
                if (
                    res.ExecutionLocation === 'Local' ||
                    res.SpeechResult?.ExecutionLocation === 'Local' ||
                    res.DriverClass === 'LocalWhisperSpeechToText'
                ) {
                    usedLocalInference = true;
                }
                if (res.DiarizationMethod && res.DiarizationMethod !== 'None') {
                    diarizationMethod = res.DiarizationMethod;
                }
                if (res.Segments && res.Segments.length > 0) {
                    for (const seg of res.Segments) {
                        const speakerKey =
                            windows.length > 1 && seg.SpeakerKey
                                ? `W${i}_${seg.SpeakerKey}`
                                : seg.SpeakerKey;
                        mergedSegments.push({
                            ...seg,
                            SpeakerKey: speakerKey,
                            SpeakerLabel: seg.SpeakerLabel ?? speakerKey,
                            StartMs: seg.StartMs + win.StartOffsetMs,
                            EndMs: Math.max(seg.StartMs + win.StartOffsetMs, seg.EndMs + win.StartOffsetMs),
                            Words: seg.Words?.map((w) => ({
                                ...w,
                                StartMs: w.StartMs + win.StartOffsetMs,
                                EndMs: Math.max(w.StartMs + win.StartOffsetMs, w.EndMs + win.StartOffsetMs),
                            })),
                        });
                    }
                } else if (res.Transcript?.trim()) {
                    mergedSegments.push({
                        StartMs: win.StartOffsetMs,
                        EndMs: win.StartOffsetMs + win.DurationMs,
                        Text: res.Transcript.trim(),
                        IsFinal: true,
                    });
                }
            }

            const isLocal = usedLocalInference || diarizationMethod === 'LocalDiarization';
            return {
                Success: true,
                Transcript: texts.join(' '),
                DurationSeconds: anyDuration ? totalDurationSeconds : undefined,
                Segments: mergedSegments.length > 0 ? mergedSegments : undefined,
                DiarizationMethod: diarizationMethod,
                ExecutionLocation: isLocal ? 'LocalServer' : 'Cloud',
                ProviderName: lastDriverClass || 'AISpeechToTextRunner',
                AIModelID: lastModelId,
                AIPromptRunID: lastPromptRunId,
            };
        },
    };
}

/**
 * Default enhancement adapter executing the configured `NotetakerType.EnhancementPromptID` through
 * {@link AIPromptRunner}. Fails explicitly when no `EnhancementPromptID` is configured rather than
 * silently fabricating non-AI output under `Kind = 'Enhanced'`.
 */
export function CreateDefaultNotetakerEnhancementAdapter(
    provider: IMetadataProvider,
    promptRunnerFactory: () => Pick<AIPromptRunner, 'ExecutePrompt'> = () => new AIPromptRunner()
): INotetakerEnhancementAdapter {
    return {
        EnhanceNotes: async (params) => {
            const systemUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? params.ContextUser;
            let promptEntity: MJAIPromptEntityExtended | null = null;

            if (params.EnhancementPromptID) {
                const candidate = await provider.GetEntityObject<MJAIPromptEntityExtended>('MJ: AI Prompts', systemUser);
                if (!(await candidate.Load(params.EnhancementPromptID))) {
                    return {
                        Success: false,
                        MarkdownBody: '',
                        ErrorMessage: `Configured EnhancementPromptID '${params.EnhancementPromptID}' could not be loaded.`,
                    };
                }
                promptEntity = candidate;
            } else if (typeof (provider as { RunView?: unknown }).RunView === 'function') {
                // Graceful fallback for databases where Standard Notetaker predates EnhancementPromptID wiring
                const rv = RunView.FromMetadataProvider(provider);
                const fallbackRes = await rv.RunView<MJAIPromptEntityExtended>(
                    {
                        EntityName: 'MJ: AI Prompts',
                        ExtraFilter: `Name = '${EscapeSQLString(DEFAULT_NOTETAKER_ENHANCEMENT_PROMPT_NAME)}' AND Status = 'Active'`,
                        MaxRows: 1,
                        ResultType: 'entity_object',
                    },
                    systemUser
                );
                if (fallbackRes.Success && fallbackRes.Results.length > 0) {
                    promptEntity = fallbackRes.Results[0];
                }
            }

            if (!promptEntity) {
                return {
                    Success: false,
                    MarkdownBody: '',
                    ErrorMessage:
                        'No EnhancementPromptID is configured on the NotetakerType; configure an AI Prompt or supply a custom INotetakerEnhancementAdapter.',
                };
            }

            const promptParams = new AIPromptParams();
            promptParams.prompt = promptEntity;
            promptParams.contextUser = params.ContextUser;
            promptParams.templateAutoescape = false;
            promptParams.data = {
                SessionTitle: params.SessionTitle,
                TemplateName: params.TemplateName,
                TemplateSectionsMarkdown: params.TemplateSectionsMarkdown,
                TemplatePromptInstructions: params.TemplatePromptInstructions,
                ScratchpadMarkdown: params.ScratchpadMarkdown,
                ScratchpadAnchors: params.ScratchpadAnchors,
                TranscriptChunks: params.TranscriptChunks,
                DomainContext: params.DomainContext,
                LiveCallCardContext: params.LiveCallCardContext ?? null,
            };

            const runner = promptRunnerFactory();
            const result = await runner.ExecutePrompt(promptParams);
            if (!result.success) {
                return {
                    Success: false,
                    MarkdownBody: '',
                    AIPromptRunID: result.promptRun?.ID ?? null,
                    ErrorMessage: result.errorMessage ?? 'AI prompt execution failed during note enhancement.',
                };
            }
            const body = (result.rawResult ?? '').trim();
            if (!body) {
                return {
                    Success: false,
                    MarkdownBody: '',
                    AIPromptRunID: result.promptRun?.ID ?? null,
                    ErrorMessage: 'AI prompt returned an empty note body.',
                };
            }
            return {
                Success: true,
                MarkdownBody: body,
                AIPromptRunID: result.promptRun?.ID ?? null,
            };
        },
    };
}

/** Default retained-audio storage adapter writing WAV bytes to MJ Storage (`MJ: Files`), with rollback delete support. */
export function CreateDefaultNotetakerAudioStorageAdapter(provider: IMetadataProvider): INotetakerAudioStorageAdapter {
    return {
        StoreRetainedAudio: async (params) => {
            const engine = FileStorageEngine.Instance;
            await engine.Config(false, params.ContextUser);
            const accounts = [...engine.AccountsWithProviders].sort((a, b) =>
                a.account.Name.localeCompare(b.account.Name)
            );
            const account = accounts[0];
            if (!account) {
                throw new Error('No File Storage Account is configured to store retained notetaker audio.');
            }
            const storageProvider = await engine.GetDriver(account.account.ID, params.ContextUser);
            const objectKey = `notetaker/${params.SessionID}/${params.FileName}`;
            const putOk = await storageProvider.PutObject(objectKey, params.WavBytes, 'audio/wav');
            if (!putOk) {
                throw new Error(`Failed to upload retained audio to storage key '${objectKey}'.`);
            }
            const file = await provider.GetEntityObject<MJFileEntity>('MJ: Files', params.ContextUser);
            file.Name = params.FileName;
            file.ProviderID = account.provider.ID;
            file.ProviderKey = objectKey;
            file.ContentType = 'audio/wav';
            file.Status = 'Uploaded';
            if (!(await file.Save())) {
                await storageProvider.DeleteObject(objectKey).catch(() => false);
                throw new Error(`Failed to create MJ: Files record: ${file.LatestResult?.CompleteMessage || file.LatestResult?.Message || 'Save failed'}`);
            }
            return { FileID: file.ID };
        },
        DeleteRetainedAudio: async (fileId, contextUser) => {
            const file = await provider.GetEntityObject<MJFileEntity>('MJ: Files', contextUser);
            if (!(await file.Load(fileId))) return;
            if (file.ProviderKey) {
                const engine = FileStorageEngine.Instance;
                await engine.Config(false, contextUser);
                const match = engine.AccountsWithProviders.find((a) => UUIDsEqual(a.provider.ID, file.ProviderID));
                if (match) {
                    const driver = await engine.GetDriver(match.account.ID, contextUser);
                    await driver.DeleteObject(file.ProviderKey);
                }
            }
            await file.Delete();
        },
    };
}

export function FindNearestNotetakerSegment(
    segments: ReadonlyArray<{ ID: string; StartMs: number; EndMs: number }>,
    timestampMs: number
): { ID: string; StartMs: number; EndMs: number } | null {
    if (segments.length === 0) return null;
    let best = segments[0];
    let bestDist = Math.abs(best.StartMs - timestampMs);
    for (const seg of segments) {
        if (timestampMs >= seg.StartMs && timestampMs <= seg.EndMs) {
            return seg;
        }
        const dist = Math.min(Math.abs(seg.StartMs - timestampMs), Math.abs(seg.EndMs - timestampMs));
        if (dist < bestDist) {
            best = seg;
            bestDist = dist;
        }
    }
    return best;
}

export function ChunkNotetakerTranscriptBounded(
    text: string,
    maxChunkChars: number,
    maxChunks: number
): { Chunks: string[]; Truncated: boolean; IncludedLineCount: number } {
    if (!text.trim()) return { Chunks: [], Truncated: false, IncludedLineCount: 0 };
    const lines = text.split('\n');
    const chunks: string[] = [];
    let current = '';
    let includedLines = 0;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (current.length > 0 && current.length + line.length + 1 > maxChunkChars) {
            chunks.push(current);
            if (chunks.length >= maxChunks) {
                return { Chunks: chunks, Truncated: true, IncludedLineCount: includedLines };
            }
            current = line;
            includedLines += 1;
        } else {
            current = current ? `${current}\n${line}` : line;
            includedLines += 1;
        }
    }
    if (current.trim() && chunks.length < maxChunks) {
        chunks.push(current);
    }
    return { Chunks: chunks, Truncated: false, IncludedLineCount: includedLines };
}

export function FormatNotetakerTemplateSections(template: NotetakerLoadedTemplate | null): string {
    const sections = template?.SectionsJSONObject;
    if (!Array.isArray(sections) || sections.length === 0) {
        return '';
    }
    const sorted = [...sections].sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
    return sorted.map((s) => `## ${s.heading}\n${s.instructions}`).join('\n\n');
}

export function BuildDefaultNotetakerCitations(
    segments: ReadonlyArray<NotetakerLoadedSegment>,
    transcriptionRunId: string,
    includedSegmentCount?: number
): MJNotetakerNoteEntity_INotetakerNoteCitation[] {
    if (segments.length === 0) return [];
    const usableCount =
        typeof includedSegmentCount === 'number' && includedSegmentCount > 0
            ? Math.min(segments.length, includedSegmentCount)
            : segments.length;
    const first = segments[0];
    const last = segments[usableCount - 1];
    return [
        {
            citationKey: 'c1',
            startSegmentId: first.ID,
            endSegmentId: last.ID,
            transcriptionRunId,
            startMs: first.StartMs,
            endMs: last.EndMs,
        },
    ];
}

export function FormatNotetakerMs(ms: number): string {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

/** Normalized assembled segment ready for `MJ: Transcript Segments` persistence. */
export interface AssembledNotetakerSegment {
    AudioChannel: MJTranscriptSegmentEntity['AudioChannel'];
    StartMs: number;
    EndMs: number;
    SpeakerKey: string | null;
    SpeakerLabel: string | null;
    SpeakerUserID: string | null;
    SpeakerEntityID: string | null;
    SpeakerRecordID: string | null;
    Text: string;
    Confidence: number | null;
    WordsJSON: string | null;
}

/**
 * Persists `MJ: Transcripts`, `MJ: Transcription Runs` (allocating monotonic `RunNumber = max + 1`
 * on retries), and `MJ: Transcript Segments` with every `Save()` checked.
 */
export async function PersistAssembledNotetakerTranscript(params: {
    Provider: IMetadataProvider;
    Session: MJNotetakerSessionEntity;
    SystemUser: UserInfo;
    ContextUser?: UserInfo;
    Segments: ReadonlyArray<AssembledNotetakerSegment>;
    DurationMs: number;
    ExecutionLocation: MJTranscriptionRunEntity['ExecutionLocation'];
    ProviderName: string;
    AIModelID: string | null;
    AIPromptRunID: string | null;
    DiarizationMethod: MJTranscriptionRunEntity['DiarizationMethod'];
    StartedAt: Date;
    CompletedAt: Date;
}): Promise<{
    TranscriptID: string;
    TranscriptionRunID: string;
    RunNumber: number;
    WordCount: number;
    SavedSegments: Array<{ ID: string; StartMs: number; EndMs: number }>;
}> {
    const { Provider, Session, SystemUser, Segments } = params;
    const transcript = await Provider.GetEntityObject<MJTranscriptEntity>(NOTETAKER_TRANSCRIPT_ENTITY, SystemUser);
    const isExistingTranscript = Boolean(Session.TranscriptID && (await transcript.Load(Session.TranscriptID)));
    if (isExistingTranscript) {
        transcript.Status = 'Processing';
    } else {
        if (Session.HostEntityID || Session.HostRecordID) {
            if (!params.ContextUser) {
                throw new Error('ContextUser is required to verify host record read authorization before persisting a linked transcript.');
            }
            // F25 defense-in-depth: verify caller Read access before copying host links onto MJ: Transcripts.
            await VerifyNotetakerCallerCanReadHostRecord(
                Provider,
                Session.HostEntityID ?? null,
                Session.HostRecordID ?? null,
                params.ContextUser
            );
        }
        transcript.Title = Session.Title ?? 'Meeting Transcript';
        transcript.SourceKind = 'Notetaker';
        transcript.OwnerUserID = Session.OwnerUserID;
        transcript.VisibilityScope = Session.VisibilityScope;
        transcript.HostEntityID = Session.HostEntityID;
        transcript.HostRecordID = Session.HostRecordID;
        transcript.Status = 'Processing';
    }
    if (!(await transcript.Save())) {
        throw new Error(`Failed to save Transcript: ${transcript.LatestResult?.CompleteMessage || transcript.LatestResult?.Message || 'Save returned false'}`);
    }

    // Allocate monotonic RunNumber = MAX(RunNumber) + 1 so retries never collide on UQ_TranscriptionRun_Transcript_RunNumber
    let nextRunNumber = 1;
    if (isExistingTranscript) {
        const rv = RunView.FromMetadataProvider(Provider);
        const existingRuns = await rv.RunView<Pick<MJTranscriptionRunEntity, 'RunNumber'>>(
            {
                EntityName: NOTETAKER_TRANSCRIPTION_RUN_ENTITY,
                ExtraFilter: `TranscriptID = '${EscapeSQLString(transcript.ID)}'`,
                Fields: ['RunNumber'],
                OrderBy: 'RunNumber DESC',
                MaxRows: 1,
                ResultType: 'simple',
            },
            SystemUser
        );
        if (!existingRuns.Success) {
            throw new Error(`Could not query existing TranscriptionRuns: ${existingRuns.ErrorMessage}`);
        }
        if (existingRuns.Results.length > 0) {
            nextRunNumber = Number(existingRuns.Results[0].RunNumber) + 1;
        }
    }

    const run = await Provider.GetEntityObject<MJTranscriptionRunEntity>(NOTETAKER_TRANSCRIPTION_RUN_ENTITY, SystemUser);
    run.TranscriptID = transcript.ID;
    run.RunNumber = nextRunNumber;
    run.RunKind = nextRunNumber > 1 ? 'Retranscription' : 'Initial';
    run.ExecutionLocation = params.ExecutionLocation;
    run.ProviderName = params.ProviderName;
    run.AIModelID = params.AIModelID;
    run.AIPromptRunID = params.AIPromptRunID;
    run.DiarizationMethod = params.DiarizationMethod;
    run.Status = 'Running';
    run.StartedAt = params.StartedAt;
    if (!(await run.Save())) {
        throw new Error(`Failed to save TranscriptionRun: ${run.LatestResult?.CompleteMessage || run.LatestResult?.Message || 'Save returned false'}`);
    }

    let wordCount = 0;
    const savedSegments: Array<{ ID: string; StartMs: number; EndMs: number }> = [];
    try {
        for (let i = 0; i < Segments.length; i++) {
            const item = Segments[i];
            wordCount += item.Text.split(/\s+/).filter(Boolean).length;
            const segEntity = await Provider.GetEntityObject<MJTranscriptSegmentEntity>(
                NOTETAKER_TRANSCRIPT_SEGMENT_ENTITY,
                SystemUser
            );
            segEntity.TranscriptID = transcript.ID;
            segEntity.TranscriptionRunID = run.ID;
            segEntity.Sequence = i;
            segEntity.StartMs = item.StartMs;
            segEntity.EndMs = item.EndMs;
            segEntity.AudioChannel = item.AudioChannel;
            segEntity.SpeakerKey = item.SpeakerKey;
            segEntity.SpeakerLabel = item.SpeakerLabel;
            segEntity.SpeakerUserID = item.SpeakerUserID;
            segEntity.SpeakerEntityID = item.SpeakerEntityID;
            segEntity.SpeakerRecordID = item.SpeakerRecordID;
            segEntity.Text = item.Text;
            segEntity.Confidence = item.Confidence;
            segEntity.WordsJSON = item.WordsJSON;
            segEntity.IsFinal = true;
            if (!(await segEntity.Save())) {
                throw new Error(`Failed to save TranscriptSegment #${i}: ${segEntity.LatestResult?.CompleteMessage || segEntity.LatestResult?.Message || 'Save failed'}`);
            }
            savedSegments.push({ ID: segEntity.ID, StartMs: item.StartMs, EndMs: item.EndMs });
        }

        run.Status = 'Completed';
        run.SegmentCount = Segments.length;
        run.CompletedAt = params.CompletedAt;
        if (!(await run.Save())) {
            throw new Error(`Failed to finalize TranscriptionRun: ${run.LatestResult?.CompleteMessage || run.LatestResult?.Message || 'Save returned false'}`);
        }

        transcript.ActiveTranscriptionRunID = run.ID;
        transcript.SegmentCount = Segments.length;
        transcript.WordCount = wordCount;
        transcript.DurationMs = params.DurationMs;
        transcript.Status = 'Ready';
        if (!(await transcript.Save())) {
            throw new Error(`Failed to finalize Transcript: ${transcript.LatestResult?.CompleteMessage || transcript.LatestResult?.Message || 'Save returned false'}`);
        }
    } catch (err) {
        run.Status = 'Failed';
        run.ErrorMessage = err instanceof Error ? err.message : String(err);
        await run.Save().catch(() => false);
        throw err;
    }

    return {
        TranscriptID: transcript.ID,
        TranscriptionRunID: run.ID,
        RunNumber: nextRunNumber,
        WordCount: wordCount,
        SavedSegments: savedSegments,
    };
}

/**
 * Publishes a `NotetakerNote` as an MJ Doc (`MJ: Artifacts`) delegated to `MJ: Notetaker Sessions`,
 * resolving a valid `ArtifactTypeID` and monotonically incrementing `ArtifactVersion.VersionNumber`
 * on republishes (`ADV-2`).
 */
export async function PublishNotetakerNoteToArtifactRecord(params: {
    Provider: IMetadataProvider;
    SystemUser: UserInfo;
    Note: MJNotetakerNoteEntity;
    Session: MJNotetakerSessionEntity;
}): Promise<PublishNotetakerNoteResult> {
    const { Provider, SystemUser, Note, Session } = params;
    const sessionEntityInfo = Provider.Entities.find((e) => e.Name === NOTETAKER_SESSION_ENTITY);
    if (!sessionEntityInfo) {
        throw new Error(`Entity metadata for '${NOTETAKER_SESSION_ENTITY}' not found.`);
    }

    const artifact = await Provider.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', SystemUser);
    const existingArtifact = Boolean(Note.ArtifactID && (await artifact.Load(Note.ArtifactID)));
    if (existingArtifact) {
        artifact.Name = Note.Title ?? Session.Title ?? 'Meeting Notes';
    } else {
        const artifactTypeId = await resolveNoteArtifactTypeId(Provider, SystemUser);
        artifact.Name = Note.Title ?? Session.Title ?? 'Meeting Notes';
        artifact.TypeID = artifactTypeId;
        artifact.UserID = Session.OwnerUserID;
        artifact.DelegateEntityID = sessionEntityInfo.ID;
        artifact.DelegateRecordID = Session.ID;
    }
    if (!(await artifact.Save())) {
        throw new Error(`Failed to save Artifact: ${artifact.LatestResult?.CompleteMessage || artifact.LatestResult?.Message || 'Save returned false'}`);
    }

    let nextArtifactVersion = 1;
    if (existingArtifact) {
        const rv = RunView.FromMetadataProvider(Provider);
        const verRes = await rv.RunView<Pick<MJArtifactVersionEntity, 'VersionNumber'>>(
            {
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: `ArtifactID = '${EscapeSQLString(artifact.ID)}'`,
                Fields: ['VersionNumber'],
                OrderBy: 'VersionNumber DESC',
                MaxRows: 1,
                ResultType: 'simple',
            },
            SystemUser
        );
        if (!verRes.Success) {
            throw new Error(`Failed to query existing Artifact Versions: ${verRes.ErrorMessage}`);
        }
        if (verRes.Results.length > 0) {
            nextArtifactVersion = Number(verRes.Results[0].VersionNumber) + 1;
        }
    }

    const version = await Provider.GetEntityObject<MJArtifactVersionEntity>('MJ: Artifact Versions', SystemUser);
    version.ArtifactID = artifact.ID;
    version.VersionNumber = nextArtifactVersion;
    version.Name = Note.Title ?? 'Enhanced Notes';
    version.Content = Note.MarkdownBody;
    version.ContentMode = 'Text';
    version.UserID = Session.OwnerUserID;
    if (!(await version.Save())) {
        throw new Error(`Failed to save Artifact Version: ${version.LatestResult?.CompleteMessage || version.LatestResult?.Message || 'Save returned false'}`);
    }

    if (!Note.ArtifactID || !UUIDsEqual(Note.ArtifactID, artifact.ID)) {
        Note.ArtifactID = artifact.ID;
        if (!(await Note.Save())) {
            throw new Error(`Failed to link ArtifactID on NotetakerNote: ${Note.LatestResult?.CompleteMessage || Note.LatestResult?.Message || 'Save returned false'}`);
        }
    }

    return {
        NoteID: Note.ID,
        ArtifactID: artifact.ID,
        DelegateEntityID: sessionEntityInfo.ID,
        DelegateRecordID: Session.ID,
    };
}

/** Minimal shape of an Artifact Type row evaluated when resolving the target type for a published Notetaker note. */
export interface NoteArtifactTypeCandidate {
    ID: string;
    Name: string;
    ContentType?: string | null;
    IsEnabled?: boolean | null;
}

/**
 * Selects the best compatible Artifact Type ID from candidate rows:
 * 1. Exact case-insensitive name match in {@link PREFERRED_NOTE_ARTIFACT_TYPE_NAMES} order
 *    (`'Markdown Document'` first — MJ's canonical MJ Doc type),
 * 2. Fallback to `ContentType === 'text/markdown'`,
 * 3. Fallback to `ContentType === 'text/*'` or `'text/plain'`.
 */
export function SelectNoteArtifactTypeId(candidates: ReadonlyArray<NoteArtifactTypeCandidate>): string | null {
    const enabled = candidates.filter((c) => Boolean(c?.ID) && c.IsEnabled !== false);
    if (enabled.length === 0) {
        return null;
    }
    for (const preferred of PREFERRED_NOTE_ARTIFACT_TYPE_NAMES) {
        const lower = preferred.toLowerCase();
        const match = enabled.find((c) => (c.Name ?? '').trim().toLowerCase() === lower);
        if (match?.ID) {
            return match.ID;
        }
    }
    const mdMime = enabled.find((c) => (c.ContentType ?? '').trim().toLowerCase() === 'text/markdown');
    if (mdMime?.ID) {
        return mdMime.ID;
    }
    const textMime = enabled.find((c) => {
        const ct = (c.ContentType ?? '').trim().toLowerCase();
        return ct === 'text/*' || ct === 'text/plain';
    });
    return textMime?.ID ?? null;
}

async function resolveNoteArtifactTypeId(provider: IMetadataProvider, systemUser: UserInfo): Promise<string> {
    // 1. Prefer ArtifactMetadataEngine's in-memory cache to avoid redundant RunView DB round-trips.
    const cachedTypes = await loadCachedArtifactTypes(provider, systemUser);
    const cachedMatch = SelectNoteArtifactTypeId(cachedTypes);
    if (cachedMatch) {
        return cachedMatch;
    }

    // 2. Fallback to a narrow RunView against MJ: Artifact Types (e.g. cold cache or isolated unit tests).
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<NoteArtifactTypeCandidate>(
        {
            EntityName: 'MJ: Artifact Types',
            Fields: ['ID', 'Name', 'ContentType', 'IsEnabled'],
            ResultType: 'simple',
        },
        systemUser
    );
    if (!res.Success) {
        throw new Error(`Failed to resolve Artifact Type for notetaker publish: ${res.ErrorMessage}`);
    }
    const resolved = SelectNoteArtifactTypeId(res.Results ?? []);
    if (resolved) {
        return resolved;
    }
    throw new Error(
        `No compatible Artifact Type (${PREFERRED_NOTE_ARTIFACT_TYPE_NAMES.join(', ')}) found in MJ: Artifact Types.`
    );
}

async function loadCachedArtifactTypes(
    provider: IMetadataProvider,
    systemUser: UserInfo
): Promise<ReadonlyArray<NoteArtifactTypeCandidate>> {
    try {
        const engine =
            typeof ArtifactMetadataEngine.GetProviderInstance === 'function'
                ? (ArtifactMetadataEngine.GetProviderInstance<ArtifactMetadataEngine>(
                      provider,
                      ArtifactMetadataEngine
                  ) as ArtifactMetadataEngine)
                : ArtifactMetadataEngine.Instance;
        if (!engine) {
            return [];
        }
        if (!engine.Loaded) {
            await engine.Config(false, systemUser, provider);
        }
        return engine.ArtifactTypes ?? [];
    } catch {
        return [];
    }
}

/** Loads a `MJ: Notetaker Types` row by ID or Code. */
export async function LoadNotetakerTypeRecord(
    provider: IMetadataProvider,
    typeId: string | undefined,
    typeCode: string | undefined,
    systemUser: UserInfo
): Promise<NotetakerLoadedType> {
    const rv = RunView.FromMetadataProvider(provider);
    const filter = typeId && IsValidUUID(typeId)
        ? `ID = '${EscapeSQLString(typeId)}'`
        : `Code = '${EscapeSQLString((typeCode || 'Standard').trim())}'`;
    const res = await rv.RunView<MJNotetakerTypeEntity>(
        {
            EntityName: NOTETAKER_TYPE_ENTITY,
            ExtraFilter: filter,
            MaxRows: 1,
            ResultType: 'entity_object',
        },
        systemUser
    );
    if (!res.Success || res.Results.length === 0) {
        throw new Error(`NotetakerType not found (${filter}).`);
    }
    return res.Results[0];
}

/** Atomically increments `VersionNumber`, clears prior `IsCurrent`, and persists the new `MJ: Notetaker Notes` row. */
export async function PersistVersionedNotetakerNote(params: {
    Provider: IMetadataProvider;
    SystemUser: UserInfo;
    Session: MJNotetakerSessionEntity;
    TemplateID: string | null;
    NoteKind: MJNotetakerNoteEntity['Kind'];
    Title: string;
    MarkdownBody: string;
    Citations: ReadonlyArray<MJNotetakerNoteEntity_INotetakerNoteCitation>;
    AIPromptRunID: string | null;
}): Promise<{ Note: MJNotetakerNoteEntity; VersionNumber: number }> {
    const { Provider, SystemUser, Session, TemplateID, NoteKind, Title, MarkdownBody, Citations, AIPromptRunID } = params;
    const rv = RunView.FromMetadataProvider(Provider);
    const priorNotesRes = await rv.RunView<MJNotetakerNoteEntity>(
        {
            EntityName: NOTETAKER_NOTE_ENTITY,
            ExtraFilter:
                `NotetakerSessionID = '${EscapeSQLString(Session.ID)}' ` +
                `AND Kind = '${EscapeSQLString(NoteKind)}'`,
            OrderBy: 'VersionNumber DESC',
            MaxRows: 50,
            ResultType: 'entity_object',
        },
        SystemUser
    );
    if (!priorNotesRes.Success) {
        throw new Error(`Failed to load prior NotetakerNotes: ${priorNotesRes.ErrorMessage}`);
    }
    const priorNotes = priorNotesRes.Results ?? [];
    const nextVersion = priorNotes.length > 0 ? Math.max(...priorNotes.map((n) => n.VersionNumber)) + 1 : 1;
    for (const prior of priorNotes) {
        if (prior.IsCurrent) {
            prior.IsCurrent = false;
            if (!(await prior.Save())) {
                throw new Error(
                    `Failed to clear IsCurrent on prior NotetakerNote '${prior.ID}': ${
                        prior.LatestResult?.CompleteMessage || prior.LatestResult?.Message || 'Save returned false'
                    }`
                );
            }
        }
    }

    const note = await Provider.GetEntityObject<MJNotetakerNoteEntity>(NOTETAKER_NOTE_ENTITY, SystemUser);
    note.NotetakerSessionID = Session.ID;
    note.TemplateID = TemplateID;
    note.Kind = NoteKind;
    note.Title = Title.slice(0, 255);
    note.MarkdownBody = MarkdownBody;
    note.CitationsJSON = JSON.stringify(Citations);
    note.AIPromptRunID = AIPromptRunID;
    note.VersionNumber = nextVersion;
    note.IsCurrent = true;
    if (!(await note.Save())) {
        throw new Error(`Failed to save NotetakerNote: ${note.LatestResult?.CompleteMessage || note.LatestResult?.Message || 'Save returned false'}`);
    }
    return { Note: note, VersionNumber: nextVersion };
}

/** Maps raw STT segments for one channel (`Mic`, `System`, or `Mixed`) into normalized `AssembledNotetakerSegment` entries. */
export function MapSttSegmentsForChannel(params: {
    Channel: MJTranscriptSegmentEntity['AudioChannel'];
    RawSegments: ReadonlyArray<SpeechTranscriptSegment>;
    OwnerUserID: string;
    OwnerDisplayName: string;
    ParticipantBySpeakerKey: ReadonlyMap<string, MJNotetakerSessionParticipantEntity>;
}): AssembledNotetakerSegment[] {
    const { Channel, RawSegments, OwnerUserID, OwnerDisplayName, ParticipantBySpeakerKey } = params;
    const isMicTrack = Channel === 'Mic';
    const out: AssembledNotetakerSegment[] = [];
    for (const seg of RawSegments) {
        const text = seg.Text.trim();
        if (!text) continue;
        if (isMicTrack) {
            out.push({
                AudioChannel: 'Mic',
                StartMs: seg.StartMs,
                EndMs: Math.max(seg.StartMs, seg.EndMs),
                SpeakerKey: 'MIC_OWNER',
                SpeakerLabel: OwnerDisplayName || 'Owner',
                SpeakerUserID: OwnerUserID,
                SpeakerEntityID: null,
                SpeakerRecordID: null,
                Text: text,
                Confidence: seg.Confidence ?? null,
                WordsJSON: seg.Words ? JSON.stringify(seg.Words) : null,
            });
        } else {
            const speakerKey = seg.SpeakerKey ?? 'SPEAKER_00';
            const mapped = ParticipantBySpeakerKey.get(speakerKey.toLowerCase());
            out.push({
                AudioChannel: Channel,
                StartMs: seg.StartMs,
                EndMs: Math.max(seg.StartMs, seg.EndMs),
                SpeakerKey: speakerKey,
                SpeakerLabel: mapped?.DisplayName ?? seg.SpeakerLabel ?? speakerKey,
                SpeakerUserID: mapped?.UserID ?? null,
                SpeakerEntityID: mapped?.ParticipantEntityID ?? null,
                SpeakerRecordID: mapped?.ParticipantRecordID ?? null,
                Text: text,
                Confidence: seg.Confidence ?? null,
                WordsJSON: seg.Words ? JSON.stringify(seg.Words) : null,
            });
        }
    }
    return out;
}
