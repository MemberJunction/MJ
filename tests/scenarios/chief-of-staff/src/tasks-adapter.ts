import {
    BaseEntity,
    CompositeKey,
    DatabaseProviderBase,
    RunView,
    type UserInfo,
} from '@memberjunction/core';
import {
    MJTaskEntity,
    MJTaskTypeEntity,
    MJTranscriptEntity,
    MJTranscriptSegmentEntity,
    MJTranscriptionRunEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString } from '@memberjunction/global';
import type {
    ExecutivePersona,
    ParsedVttTranscript,
    ScenarioMeetingFixture,
    ScenarioTaskSeed,
} from './types';
import { SimulatedDayDate } from '../fixtures/world-model';

/** Simple typed row shape for checking installed optional entities. */
interface EntityPresenceRow {
    ID: string;
    Name: string;
    SchemaName: string;
    BaseTable: string;
}

/** Simple typed row shape for reading `MJ_BizApps_Tasks: Meeting Notes` under RLS. */
export interface BizAppsMeetingNoteSummaryRow {
    ID: string;
    MeetingID: string;
    Scope: string;
    OwnerUserID: string | null;
    Kind: string | null;
    Body: string | null;
}

/** Explicit result wrapper for RLS-verified Meeting Notes queries (never fails open). */
export interface BizAppsMeetingNotesQueryResult {
    success: boolean;
    errorMessage: string;
    rows: BizAppsMeetingNoteSummaryRow[];
}

/** Simple typed row shape for reading `MJ_BizApps_Tasks: Tasks` rows. */
export interface BizAppsTaskSummaryRow {
    ID: string;
    Name: string;
    Status: string;
    Priority: string;
    PercentComplete: number;
}

/** Strongly-typed payload for creating/updating optional `Person` rows via `BaseEntity.SetMany`. */
interface BizAppsPersonRecordPayload {
    FirstName?: string;
    LastName?: string;
    Email?: string;
    Title?: string;
    Status?: string;
    LinkedUserID?: string;
    SupervisorPersonID?: string | null;
}

/** Strongly-typed payload for creating/updating optional `MJ_BizApps_Tasks: Tasks` rows via `BaseEntity.SetMany`. */
interface BizAppsTaskRecordPayload {
    Name?: string;
    Description?: string;
    TypeID?: string;
    Status?: 'Open' | 'InProgress' | 'Blocked' | 'Completed';
    Priority?: 'Low' | 'Medium' | 'High' | 'Critical';
    StartedAt?: Date;
    DueAt?: Date;
    HoursEstimated?: number;
    PercentComplete?: number;
    Sequence?: number;
    CreatedByPersonID?: string | null;
    RollupWeight?: number;
    Visibility?: 'Organization' | 'Private';
    BlockedReason?: string | null;
}

/** Strongly-typed payload for creating optional `MJ_BizApps_Tasks: Meetings` rows via `BaseEntity.SetMany`. */
interface BizAppsMeetingRecordPayload {
    Name: string;
    Description: string;
    Status: string;
    StartsAt: Date;
    EndsAt: Date;
    TimeZone: string;
    LocationType: string;
    Location: string;
    OrganizerPersonID: string;
    Visibility: 'Private' | 'Standard';
    ActualStartedAt: Date;
    ActualEndedAt: Date;
    CreatedByPersonID: string;
    TranscriptFetchStatus: string;
    TranscriptFetchAttempts: number;
}

/** Strongly-typed payload for creating optional `MJ_BizApps_Tasks: Meeting Transcripts` rows via `BaseEntity.SetMany`. */
interface BizAppsMeetingTranscriptRecordPayload {
    MeetingID: string;
    TranscriptID: string;
    IsPrimary: boolean;
    LinkedByUserID: string;
    LinkedAt: Date;
}

/** Strongly-typed payload for creating optional `MJ_BizApps_Tasks: Meeting Notes` rows via `BaseEntity.SetMany`. */
interface BizAppsMeetingNoteRecordPayload {
    MeetingID: string;
    Kind: string;
    Body: string;
    Source: string;
    Status: string;
    Scope: 'Private' | 'Shared';
    OwnerUserID: string;
    TranscriptID: string;
    PublishedAt?: Date;
    PublishedByUserID?: string;
}

/** Strongly-typed payload for creating optional `MJ_BizApps_Tasks: Meeting Decisions` rows via `BaseEntity.SetMany`. */
interface BizAppsMeetingDecisionRecordPayload {
    MeetingID: string;
    MeetingNoteID: string;
    TranscriptSegmentID: string | null;
    Title: string;
    DecisionText: string;
    Rationale: string;
    OwnerPersonID: string | null;
    OwnerUserID: string;
    Scope: 'Shared' | 'Private';
    Status: string;
    DecidedAt: Date;
    PassageRef: string;
}

/** Seeded task record IDs across MJ Core (`MJ: Tasks`) and optional `MJ_BizApps_Tasks: Tasks`. */
export interface SeededTaskHandle {
    key: string;
    coreTaskId: string;
    bizAppsTaskId: string | null;
    name: string;
}

/** Seeded meeting & transcript record IDs across MJ Core and optional `MJ_BizApps_Tasks`. */
export interface SeededMeetingTranscriptHandle {
    meetingKey: string;
    transcriptId: string;
    transcriptionRunId: string;
    segmentIdsBySequence: Record<number, string>;
    bizAppsMeetingId: string | null;
    bizAppsPrivateNoteId: string | null;
    bizAppsSharedNoteId: string | null;
    bizAppsDecisionIds: string[];
}

interface TrackedCreatedRecord {
    entityName: string;
    id: string;
}

interface TrackedSupervisorRestore {
    entityName: string;
    personId: string;
    previousSupervisorPersonId: string | null;
}

/** Reads the single-column primary key value of a saved `BaseEntity` without dynamic `.Get()`. */
function extractSavedRecordId(entity: BaseEntity): string {
    const firstPair = entity.PrimaryKey?.KeyValuePairs?.[0];
    const value = firstPair?.Value;
    if (value == null || String(value).trim().length === 0) {
        throw new Error(`Saved entity "${entity.EntityInfo?.Name ?? 'unknown'}" did not expose a primary key value.`);
    }
    return String(value);
}

/**
 * Dual-mode Tasks & Meetings persistence adapter.
 *
 * Always writes core MJ entities (`MJ: Tasks`, `MJ: Transcripts`, `MJ: Transcript Segments`,
 * `MJ: Transcription Runs`) using strongly-typed generated entity classes. When the optional
 * `MJ_BizApps_Tasks` schema is installed in the target database, also seeds companion
 * `MJ_BizApps_Tasks: Tasks`, `Meetings`, `Meeting Notes`, `Meeting Decisions`, and
 * `Meeting Transcripts` rows strictly through MemberJunction's `BaseEntity` layer (zero raw SQL DML)
 * so entity validation, record change tracking, triggers, and cache invalidation execute normally.
 */
export class ScenarioTasksAndMeetingsAdapter {
    private readonly provider: DatabaseProviderBase;
    private readonly adminUser: UserInfo;
    private bizAppsInstalled: boolean | null = null;
    private bizAppsPersonEntityName: string | null = null;
    private bizAppsTaskTypeEntityName: string | null = null;
    private bizAppsDefaultTaskTypeId: string | null = null;
    private bizAppsDefaultPersonByEmail = new Map<string, string>();
    private coreTaskTypeId: string | null = null;
    private defaultEnvironmentId: string | null = null;
    private readonly createdRecords: TrackedCreatedRecord[] = [];
    private readonly supervisorRestores: TrackedSupervisorRestore[] = [];

    public constructor(provider: DatabaseProviderBase, adminUser: UserInfo) {
        this.provider = provider;
        this.adminUser = adminUser;
    }

    /** Detects whether `MJ_BizApps_Tasks` entities are installed in the target database. */
    public async IsBizAppsTasksInstalled(): Promise<boolean> {
        if (this.bizAppsInstalled !== null) {
            return this.bizAppsInstalled;
        }
        const rv = RunView.FromMetadataProvider(this.provider);
        const res = await rv.RunView<EntityPresenceRow>(
            {
                EntityName: 'MJ: Entities',
                ExtraFilter:
                    "Name IN ('MJ_BizApps_Tasks: Tasks', 'MJ_BizApps_Tasks: Meetings', 'MJ_BizApps_Tasks: Meeting Notes', 'MJ_BizApps_Tasks: Meeting Decisions', 'MJ_BizApps_Tasks: Meeting Transcripts') OR (SchemaName = '__mj_BizAppsCommon' AND BaseTable = 'Person') OR (SchemaName = '__mj_BizAppsTasks' AND BaseTable = 'TaskType')",
                Fields: ['ID', 'Name', 'SchemaName', 'BaseTable'],
                ResultType: 'simple',
                BypassCache: true,
            },
            this.adminUser
        );
        if (!res.Success) {
            throw new Error(`Failed checking optional MJ_BizApps_Tasks entities: ${res.ErrorMessage}`);
        }
        const requiredNames = new Set([
            'MJ_BizApps_Tasks: Tasks',
            'MJ_BizApps_Tasks: Meetings',
            'MJ_BizApps_Tasks: Meeting Notes',
            'MJ_BizApps_Tasks: Meeting Decisions',
            'MJ_BizApps_Tasks: Meeting Transcripts',
        ]);
        let foundRequired = 0;
        for (const row of res.Results) {
            if (requiredNames.has(row.Name)) {
                foundRequired += 1;
            }
            if (row.SchemaName === '__mj_BizAppsCommon' && row.BaseTable === 'Person') {
                this.bizAppsPersonEntityName = row.Name;
            }
            if (row.SchemaName === '__mj_BizAppsTasks' && row.BaseTable === 'TaskType') {
                this.bizAppsTaskTypeEntityName = row.Name;
            }
        }
        const installed =
            foundRequired === requiredNames.size &&
            this.bizAppsPersonEntityName !== null &&
            this.bizAppsTaskTypeEntityName !== null;
        this.bizAppsInstalled = installed;
        return installed;
    }

    /** Creates an optional external-app entity record strictly via `BaseEntity` (`NewRecord` + `SetMany` + `Save`). */
    private async createEntityViaBaseEntity<TPayload extends object>(
        entityName: string,
        payload: TPayload
    ): Promise<string> {
        const entity = await this.provider.GetEntityObject<BaseEntity>(entityName, this.adminUser);
        entity.NewRecord();
        entity.SetMany(payload);
        if (!(await entity.Save())) {
            throw new Error(
                `Failed saving ${entityName}: ${entity.LatestResult?.CompleteMessage ?? 'unknown error'}`
            );
        }
        const id = extractSavedRecordId(entity);
        this.createdRecords.push({ entityName, id });
        return id;
    }

    /** Updates an existing optional external-app entity record strictly via `BaseEntity` (`InnerLoad` + `SetMany` + `Save`). */
    private async updateEntityViaBaseEntity<TPayload extends object>(
        entityName: string,
        id: string,
        patch: TPayload
    ): Promise<void> {
        const entity = await this.provider.GetEntityObject<BaseEntity>(entityName, this.adminUser);
        if (!(await entity.InnerLoad(CompositeKey.FromID(id)))) {
            throw new Error(`Failed loading ${entityName} (${id}) for update.`);
        }
        entity.SetMany(patch);
        if (!(await entity.Save())) {
            throw new Error(
                `Failed updating ${entityName} (${id}): ${entity.LatestResult?.CompleteMessage ?? 'unknown error'}`
            );
        }
    }

    /** Resolves an active core `MJ: Task Types` ID and default `MJ: Environments` ID. */
    private async ensureCoreTaskDefaults(): Promise<{ taskTypeId: string; environmentId: string }> {
        if (this.coreTaskTypeId && this.defaultEnvironmentId) {
            return {
                taskTypeId: this.coreTaskTypeId,
                environmentId: this.defaultEnvironmentId,
            };
        }
        const rv = RunView.FromMetadataProvider(this.provider);

        const envRes = await rv.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Environments',
                Fields: ['ID'],
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            this.adminUser
        );
        if (!envRes.Success || envRes.Results.length === 0) {
            throw new Error(`No MJ: Environments row found: ${envRes.ErrorMessage}`);
        }
        const environmentId = envRes.Results[0].ID;
        this.defaultEnvironmentId = environmentId;

        const ttRes = await rv.RunView<MJTaskTypeEntity>(
            {
                EntityName: 'MJ: Task Types',
                MaxRows: 1,
                ResultType: 'entity_object',
                BypassCache: true,
            },
            this.adminUser
        );
        if (!ttRes.Success) {
            throw new Error(`Failed loading MJ: Task Types: ${ttRes.ErrorMessage}`);
        }
        let taskTypeId: string;
        if (ttRes.Results.length > 0) {
            taskTypeId = ttRes.Results[0].ID;
        } else {
            const created = await this.provider.GetEntityObject<MJTaskTypeEntity>(
                'MJ: Task Types',
                this.adminUser
            );
            created.NewRecord();
            created.Name = 'Executive Initiative';
            created.Description = 'Strategic executive task tracked by Chief of Staff';
            if (!(await created.Save())) {
                throw new Error(
                    `Failed creating MJ: Task Types row: ${created.LatestResult?.CompleteMessage ?? 'unknown'}`
                );
            }
            this.createdRecords.push({ entityName: 'MJ: Task Types', id: created.ID });
            taskTypeId = created.ID;
        }
        this.coreTaskTypeId = taskTypeId;

        return {
            taskTypeId,
            environmentId,
        };
    }

    /** Ensures `MJ_BizApps_Common` Person rows exist for scenario users when `bizapps-tasks` is installed. */
    private async ensureBizAppsPersonId(
        persona: ExecutivePersona,
        userId: string,
        supervisorPersonId?: string | null
    ): Promise<string | null> {
        if (!this.bizAppsPersonEntityName) {
            return null;
        }
        const entityName = this.bizAppsPersonEntityName;
        const key = persona.email.trim().toLowerCase();
        const cached = this.bizAppsDefaultPersonByEmail.get(key);
        if (cached) {
            if (supervisorPersonId !== undefined) {
                const alreadyCreatedByAdapter = this.createdRecords.some(
                    (r) => r.entityName === entityName && r.id === cached
                );
                const alreadyTrackedRestore = this.supervisorRestores.some(
                    (r) => r.entityName === entityName && r.personId === cached
                );
                if (!alreadyCreatedByAdapter && !alreadyTrackedRestore) {
                    const rv = RunView.FromMetadataProvider(this.provider);
                    const curRes = await rv.RunView<{ SupervisorPersonID: string | null }>(
                        {
                            EntityName: entityName,
                            ExtraFilter: `ID = '${EscapeSQLString(cached)}'`,
                            Fields: ['SupervisorPersonID'],
                            MaxRows: 1,
                            ResultType: 'simple',
                            BypassCache: true,
                        },
                        this.adminUser
                    );
                    if (!curRes.Success) {
                        throw new Error(`Failed reading current SupervisorPersonID for ${cached}: ${curRes.ErrorMessage}`);
                    }
                    this.supervisorRestores.push({
                        entityName,
                        personId: cached,
                        previousSupervisorPersonId: curRes.Results[0]?.SupervisorPersonID ?? null,
                    });
                }
                await this.updateEntityViaBaseEntity<BizAppsPersonRecordPayload>(entityName, cached, {
                    SupervisorPersonID: supervisorPersonId,
                });
            }
            return cached;
        }

        const rv = RunView.FromMetadataProvider(this.provider);
        const existing = await rv.RunView<{ ID: string; SupervisorPersonID: string | null }>(
            {
                EntityName: entityName,
                ExtraFilter: `LOWER(Email) = '${EscapeSQLString(key)}' OR LinkedUserID = '${EscapeSQLString(userId)}'`,
                Fields: ['ID', 'SupervisorPersonID'],
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            this.adminUser
        );
        if (!existing.Success) {
            throw new Error(`Failed querying ${entityName} for ${persona.email}: ${existing.ErrorMessage}`);
        }
        if (existing.Results.length > 0 && existing.Results[0]?.ID) {
            const found = existing.Results[0];
            this.bizAppsDefaultPersonByEmail.set(key, found.ID);
            if (supervisorPersonId !== undefined && found.SupervisorPersonID !== supervisorPersonId) {
                this.supervisorRestores.push({
                    entityName,
                    personId: found.ID,
                    previousSupervisorPersonId: found.SupervisorPersonID ?? null,
                });
                await this.updateEntityViaBaseEntity<BizAppsPersonRecordPayload>(entityName, found.ID, {
                    SupervisorPersonID: supervisorPersonId,
                });
            }
            return found.ID;
        }

        const personId = await this.createEntityViaBaseEntity<BizAppsPersonRecordPayload>(entityName, {
            FirstName: persona.firstName,
            LastName: persona.lastName,
            Email: persona.email,
            Title: persona.title,
            Status: 'Active',
            LinkedUserID: userId,
            SupervisorPersonID: supervisorPersonId ?? null,
        });
        this.bizAppsDefaultPersonByEmail.set(key, personId);
        return personId;
    }

    /** Links all direct reports under CEO Alex Mercer in `Person.SupervisorPersonID` so org-chart RLS grants CEO visibility. */
    public async EnsureExecutiveOrgChart(
        personas: Record<ExecutivePersona['key'], ExecutivePersona>,
        userIdsByKey: Record<ExecutivePersona['key'], string>
    ): Promise<void> {
        if (!(await this.IsBizAppsTasksInstalled())) {
            return;
        }
        const ceoPersonId = await this.ensureBizAppsPersonId(personas.ceo, userIdsByKey.ceo, null);
        for (const key of ['vpEng', 'vpSales', 'headProduct', 'vpOps'] as const) {
            await this.ensureBizAppsPersonId(personas[key], userIdsByKey[key], ceoPersonId);
        }
        // Explicitly ensure non-CEO observer Taylor Brooks has NO supervisor link under CEO
        await this.ensureBizAppsPersonId(personas.nonCeoObserver, userIdsByKey.nonCeoObserver, null);
    }

    private async ensureBizAppsTaskTypeId(): Promise<string> {
        if (this.bizAppsDefaultTaskTypeId) {
            return this.bizAppsDefaultTaskTypeId;
        }
        if (!this.bizAppsTaskTypeEntityName) {
            throw new Error('BizApps TaskType entity name was not resolved.');
        }
        const rv = RunView.FromMetadataProvider(this.provider);
        const res = await rv.RunView<{ ID: string }>(
            {
                EntityName: this.bizAppsTaskTypeEntityName,
                ExtraFilter: 'IsActive = 1',
                OrderBy: 'Name ASC',
                Fields: ['ID'],
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            this.adminUser
        );
        if (!res.Success || res.Results.length === 0 || !res.Results[0]?.ID) {
            throw new Error(`No active ${this.bizAppsTaskTypeEntityName} row found: ${res.ErrorMessage}`);
        }
        const resolvedId = res.Results[0].ID;
        this.bizAppsDefaultTaskTypeId = resolvedId;
        return resolvedId;
    }

    /** Seeds one Q2 task into `MJ: Tasks` and (when installed) `MJ_BizApps_Tasks: Tasks`. */
    public async SeedTask(params: {
        seed: ScenarioTaskSeed;
        ownerPersona: ExecutivePersona;
        ownerUserId: string;
        baseDateUtc: Date;
        runMarker: string;
    }): Promise<SeededTaskHandle> {
        const { taskTypeId, environmentId } = await this.ensureCoreTaskDefaults();
        const dueAt = SimulatedDayDate(params.baseDateUtc, params.seed.dueDay, 17);
        const startedAt = SimulatedDayDate(params.baseDateUtc, 1, 14);

        const coreTask = await this.provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', this.adminUser);
        coreTask.NewRecord();
        coreTask.Name = params.seed.name;
        coreTask.Description = `${params.seed.description} [${params.runMarker}]`;
        coreTask.TypeID = taskTypeId;
        coreTask.EnvironmentID = environmentId;
        coreTask.UserID = params.ownerUserId;
        coreTask.Status = params.seed.initialStatus;
        coreTask.PercentComplete = params.seed.initialPercentComplete;
        coreTask.StartedAt = startedAt;
        coreTask.DueAt = dueAt;
        if (!(await coreTask.Save())) {
            throw new Error(
                `Failed saving MJ: Tasks (${params.seed.key}): ${coreTask.LatestResult?.CompleteMessage ?? 'unknown'}`
            );
        }
        this.createdRecords.push({ entityName: 'MJ: Tasks', id: coreTask.ID });

        let bizAppsTaskId: string | null = null;
        if (await this.IsBizAppsTasksInstalled()) {
            const btTypeId = await this.ensureBizAppsTaskTypeId();
            const personId = await this.ensureBizAppsPersonId(params.ownerPersona, params.ownerUserId);
            bizAppsTaskId = await this.createEntityViaBaseEntity<BizAppsTaskRecordPayload>(
                'MJ_BizApps_Tasks: Tasks',
                {
                    Name: params.seed.name,
                    Description: `${params.seed.description} [${params.runMarker}]`,
                    TypeID: btTypeId,
                    Status: params.seed.bizAppsStatus,
                    Priority: params.seed.bizAppsPriority,
                    StartedAt: startedAt,
                    DueAt: dueAt,
                    HoursEstimated: params.seed.hoursEstimated,
                    PercentComplete: params.seed.initialPercentComplete,
                    Sequence: 1,
                    CreatedByPersonID: personId,
                    RollupWeight: 1.0,
                    Visibility: 'Organization',
                }
            );
        }

        return {
            key: params.seed.key,
            coreTaskId: coreTask.ID,
            bizAppsTaskId,
            name: params.seed.name,
        };
    }

    /**
     * Updates non-Field-Suggestion-owned columns on a `MJ_BizApps_Tasks: Tasks` companion row
     * through `BaseEntity` (`Load` + `SetMany` + `Save`), preserving record changes and cache coherence.
     */
    public async UpdateBizAppsTaskState(params: {
        bizAppsTaskId: string | null;
        status?: 'Open' | 'InProgress' | 'Blocked' | 'Completed';
        percentComplete?: number;
        dueAt?: Date;
        blockedReason?: string | null;
    }): Promise<void> {
        if (!params.bizAppsTaskId || !(await this.IsBizAppsTasksInstalled())) {
            return;
        }
        const patch: BizAppsTaskRecordPayload = {};
        if (params.status !== undefined) {
            patch.Status = params.status;
        }
        if (params.percentComplete !== undefined) {
            patch.PercentComplete = Math.round(params.percentComplete);
        }
        if (params.dueAt !== undefined) {
            patch.DueAt = params.dueAt;
        }
        if (params.blockedReason !== undefined) {
            patch.BlockedReason = params.blockedReason;
        }
        if (Object.keys(patch).length === 0) {
            return;
        }
        await this.updateEntityViaBaseEntity<BizAppsTaskRecordPayload>(
            'MJ_BizApps_Tasks: Tasks',
            params.bizAppsTaskId,
            patch
        );
    }

    /**
     * Ingests a parsed WebVTT meeting transcript into `MJ: Transcripts`, `MJ: Transcription Runs`,
     * and `MJ: Transcript Segments`, and (when `bizapps-tasks` is installed) links it to
     * `MJ_BizApps_Tasks: Meetings`, `Meeting Transcripts`, `Meeting Notes` (Private + Shared),
     * and `Meeting Decisions` with segment-level evidence links via `BaseEntity`.
     */
    public async IngestMeetingTranscript(params: {
        meeting: ScenarioMeetingFixture;
        parsedVtt: ParsedVttTranscript;
        ceoUser: UserInfo;
        personas: Record<ExecutivePersona['key'], ExecutivePersona>;
        userIdsByKey: Record<ExecutivePersona['key'], string>;
        baseDateUtc: Date;
        runMarker: string;
    }): Promise<SeededMeetingTranscriptHandle> {
        const startsAt = SimulatedDayDate(params.baseDateUtc, params.meeting.day, params.meeting.meetingHourUtc);
        const endsAt = new Date(startsAt.getTime() + params.meeting.durationMinutes * 60 * 1000);

        const transcript = await this.provider.GetEntityObject<MJTranscriptEntity>(
            'MJ: Transcripts',
            this.adminUser
        );
        transcript.NewRecord();
        transcript.Title = `${params.meeting.title} (Day ${params.meeting.day})`;
        transcript.SourceKind = 'Notetaker';
        transcript.OwnerUserID = params.ceoUser.ID;
        transcript.VisibilityScope = params.meeting.visibilityScope;
        transcript.LanguageCode = 'en-US';
        transcript.DurationMs = params.parsedVtt.durationMs;
        transcript.SegmentCount = params.parsedVtt.segments.length;
        transcript.WordCount = params.parsedVtt.totalWordCount;
        transcript.Status = 'Ready';
        transcript.ExternalTranscriptKey = `${params.runMarker}:${params.meeting.key}`;
        transcript.MetadataJSON = JSON.stringify({
            scenarioRunMarker: params.runMarker,
            simulatedDay: params.meeting.day,
            fileName: params.meeting.fileName,
            speakers: params.parsedVtt.speakers,
        });
        if (!(await transcript.Save())) {
            throw new Error(
                `Failed saving MJ: Transcripts (${params.meeting.key}): ${transcript.LatestResult?.CompleteMessage ?? 'unknown'}`
            );
        }
        this.createdRecords.push({ entityName: 'MJ: Transcripts', id: transcript.ID });

        const run = await this.provider.GetEntityObject<MJTranscriptionRunEntity>(
            'MJ: Transcription Runs',
            this.adminUser
        );
        run.NewRecord();
        run.TranscriptID = transcript.ID;
        run.ProviderName = 'ScenarioMockMeetingNotetaker';
        run.Status = 'Completed';
        run.StartedAt = startsAt;
        run.CompletedAt = endsAt;
        run.SegmentCount = params.parsedVtt.segments.length;
        if (!(await run.Save())) {
            throw new Error(
                `Failed saving MJ: Transcription Runs (${params.meeting.key}): ${run.LatestResult?.CompleteMessage ?? 'unknown'}`
            );
        }
        this.createdRecords.push({ entityName: 'MJ: Transcription Runs', id: run.ID });

        transcript.ActiveTranscriptionRunID = run.ID;
        if (!(await transcript.Save())) {
            throw new Error(
                `Failed updating ActiveTranscriptionRunID on MJ: Transcripts (${params.meeting.key}): ${transcript.LatestResult?.CompleteMessage ?? 'unknown'}`
            );
        }

        const segmentIdsBySequence: Record<number, string> = {};
        for (const seg of params.parsedVtt.segments) {
            const matchedPersona = Object.values(params.personas).find(
                (p) => p.fullName.toLowerCase() === seg.speakerLabel.toLowerCase()
            );
            const segEntity = await this.provider.GetEntityObject<MJTranscriptSegmentEntity>(
                'MJ: Transcript Segments',
                this.adminUser
            );
            segEntity.NewRecord();
            segEntity.TranscriptID = transcript.ID;
            segEntity.TranscriptionRunID = run.ID;
            segEntity.Sequence = seg.sequence;
            segEntity.StartMs = seg.startMs;
            segEntity.EndMs = seg.endMs;
            segEntity.AudioChannel = 'Mixed';
            segEntity.SpeakerKey = seg.speakerKey;
            segEntity.SpeakerLabel = seg.speakerLabel;
            if (matchedPersona) {
                segEntity.SpeakerUserID = params.userIdsByKey[matchedPersona.key];
            }
            segEntity.Text = seg.text;
            segEntity.Confidence = 0.98;
            segEntity.IsFinal = true;
            if (!(await segEntity.Save())) {
                throw new Error(
                    `Failed saving MJ: Transcript Segments (${params.meeting.key} #${seg.sequence}): ${segEntity.LatestResult?.CompleteMessage ?? 'unknown'}`
                );
            }
            this.createdRecords.push({ entityName: 'MJ: Transcript Segments', id: segEntity.ID });
            segmentIdsBySequence[seg.sequence] = segEntity.ID;
        }

        let bizAppsMeetingId: string | null = null;
        let bizAppsPrivateNoteId: string | null = null;
        let bizAppsSharedNoteId: string | null = null;
        const bizAppsDecisionIds: string[] = [];

        if (await this.IsBizAppsTasksInstalled()) {
            const ceoPersonId = await this.ensureBizAppsPersonId(params.personas.ceo, params.ceoUser.ID);
            if (ceoPersonId) {
                const meetingVisibility = params.meeting.visibilityScope === 'Private' ? 'Private' : 'Standard';
                bizAppsMeetingId = await this.createEntityViaBaseEntity<BizAppsMeetingRecordPayload>(
                    'MJ_BizApps_Tasks: Meetings',
                    {
                        Name: `${params.meeting.title} (Day ${params.meeting.day})`,
                        Description: `Scenario executive meeting [${params.runMarker}]`,
                        Status: 'Completed',
                        StartsAt: startsAt,
                        EndsAt: endsAt,
                        TimeZone: 'UTC',
                        LocationType: 'Virtual',
                        Location: 'Virtual Conference Room',
                        OrganizerPersonID: ceoPersonId,
                        Visibility: meetingVisibility,
                        ActualStartedAt: startsAt,
                        ActualEndedAt: endsAt,
                        CreatedByPersonID: ceoPersonId,
                        TranscriptFetchStatus: 'Completed',
                        TranscriptFetchAttempts: 1,
                    }
                );

                // Link core __mj.Transcript into MJ_BizApps_Tasks: Meeting Transcripts
                await this.createEntityViaBaseEntity<BizAppsMeetingTranscriptRecordPayload>(
                    'MJ_BizApps_Tasks: Meeting Transcripts',
                    {
                        MeetingID: bizAppsMeetingId,
                        TranscriptID: transcript.ID,
                        IsPrimary: true,
                        LinkedByUserID: params.ceoUser.ID,
                        LinkedAt: endsAt,
                    }
                );

                // Seed Private meeting note (if provided) verifying owner-only Private scope
                if (params.meeting.privateNoteContent) {
                    bizAppsPrivateNoteId = await this.createEntityViaBaseEntity<BizAppsMeetingNoteRecordPayload>(
                        'MJ_BizApps_Tasks: Meeting Notes',
                        {
                            MeetingID: bizAppsMeetingId,
                            Kind: 'Notes',
                            Body: params.meeting.privateNoteContent,
                            Source: 'AI',
                            Status: 'Draft',
                            Scope: 'Private',
                            OwnerUserID: params.ceoUser.ID,
                            TranscriptID: transcript.ID,
                        }
                    );
                }

                // Seed Shared published meeting note
                bizAppsSharedNoteId = await this.createEntityViaBaseEntity<BizAppsMeetingNoteRecordPayload>(
                    'MJ_BizApps_Tasks: Meeting Notes',
                    {
                        MeetingID: bizAppsMeetingId,
                        Kind: 'Summary',
                        Body: params.meeting.sharedNoteContent,
                        Source: 'AI',
                        Status: 'Final',
                        Scope: 'Shared',
                        OwnerUserID: params.ceoUser.ID,
                        TranscriptID: transcript.ID,
                        PublishedAt: endsAt,
                        PublishedByUserID: params.ceoUser.ID,
                    }
                );

                // Seed structured Meeting Decisions citing exact TranscriptSegmentID + PassageRef
                for (const dec of params.meeting.decisions) {
                    const ownerPersona = params.personas[dec.ownerKey];
                    const ownerUserId = params.userIdsByKey[dec.ownerKey];
                    const ownerPersonId = await this.ensureBizAppsPersonId(ownerPersona, ownerUserId);
                    const segId = segmentIdsBySequence[dec.segmentSequence] ?? null;
                    const decisionId = await this.createEntityViaBaseEntity<BizAppsMeetingDecisionRecordPayload>(
                        'MJ_BizApps_Tasks: Meeting Decisions',
                        {
                            MeetingID: bizAppsMeetingId,
                            MeetingNoteID: bizAppsSharedNoteId,
                            TranscriptSegmentID: segId,
                            Title: dec.title,
                            DecisionText: dec.decisionText,
                            Rationale: dec.rationale,
                            OwnerPersonID: ownerPersonId,
                            OwnerUserID: ownerUserId,
                            Scope: 'Shared',
                            Status: 'Confirmed',
                            DecidedAt: endsAt,
                            PassageRef: dec.passageRef,
                        }
                    );
                    bizAppsDecisionIds.push(decisionId);
                }
            }
        }

        return {
            meetingKey: params.meeting.key,
            transcriptId: transcript.ID,
            transcriptionRunId: run.ID,
            segmentIdsBySequence,
            bizAppsMeetingId,
            bizAppsPrivateNoteId,
            bizAppsSharedNoteId,
            bizAppsDecisionIds,
        };
    }

    /**
     * Queries `MJ_BizApps_Tasks: Meeting Notes` under a specific caller (`ceoUser` or `nonCeoUser`)
     * to verify RLS. Explicitly returns `{ success, errorMessage, rows }` so callers never fail open.
     */
    public async QueryBizAppsMeetingNotesAsUser(
        meetingId: string,
        caller: UserInfo
    ): Promise<BizAppsMeetingNotesQueryResult> {
        if (!(await this.IsBizAppsTasksInstalled())) {
            return { success: true, errorMessage: '', rows: [] };
        }
        const rv = RunView.FromMetadataProvider(this.provider);
        const res = await rv.RunView<BizAppsMeetingNoteSummaryRow>(
            {
                EntityName: 'MJ_BizApps_Tasks: Meeting Notes',
                ExtraFilter: `MeetingID='${EscapeSQLString(meetingId)}'`,
                Fields: ['ID', 'MeetingID', 'Scope', 'OwnerUserID', 'Kind', 'Body'],
                ResultType: 'simple',
                BypassCache: true,
            },
            caller
        );
        return {
            success: res.Success,
            errorMessage: res.ErrorMessage ?? '',
            rows: res.Success ? res.Results : [],
        };
    }

    /**
     * Deletes every record created by this adapter in reverse dependency order and restores
     * any pre-existing `Person.SupervisorPersonID` mutations.
     */
    public async CleanupCreatedRecords(): Promise<string[]> {
        const errors: string[] = [];

        // Restore pre-existing supervisor links first
        for (const restore of [...this.supervisorRestores].reverse()) {
            try {
                await this.updateEntityViaBaseEntity<BizAppsPersonRecordPayload>(
                    restore.entityName,
                    restore.personId,
                    { SupervisorPersonID: restore.previousSupervisorPersonId }
                );
            } catch (err) {
                errors.push(`Restore ${restore.entityName} (${restore.personId}): ${String(err)}`);
            }
        }

        // Clear ActiveTranscriptionRunID before deleting transcription runs so FK checks succeed
        for (const rec of this.createdRecords) {
            if (rec.entityName === 'MJ: Transcripts') {
                try {
                    const tr = await this.provider.GetEntityObject<MJTranscriptEntity>(
                        'MJ: Transcripts',
                        this.adminUser
                    );
                    if (await tr.Load(rec.id)) {
                        tr.ActiveTranscriptionRunID = null;
                        if (!(await tr.Save())) {
                            errors.push(
                                `Clear ActiveTranscriptionRunID (${rec.id}): ${tr.LatestResult?.CompleteMessage ?? 'unknown'}`
                            );
                        }
                    }
                } catch (err) {
                    errors.push(`Clear ActiveTranscriptionRunID (${rec.id}): ${String(err)}`);
                }
            }
        }

        for (const rec of [...this.createdRecords].reverse()) {
            try {
                const entity = await this.provider.GetEntityObject<BaseEntity>(rec.entityName, this.adminUser);
                if (await entity.InnerLoad(CompositeKey.FromID(rec.id))) {
                    const deleted = await entity.Delete();
                    if (!deleted) {
                        errors.push(
                            `Delete ${rec.entityName} (${rec.id}): ${entity.LatestResult?.CompleteMessage ?? 'unknown'}`
                        );
                    }
                }
            } catch (err) {
                errors.push(`Delete ${rec.entityName} (${rec.id}): ${String(err)}`);
            }
        }

        this.createdRecords.length = 0;
        this.supervisorRestores.length = 0;
        return errors;
    }
}
