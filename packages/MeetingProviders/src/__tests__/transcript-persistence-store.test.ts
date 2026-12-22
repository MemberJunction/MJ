import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { UserCache } from '@memberjunction/generic-database-provider';
import { DefaultTranscriptPersistenceStore, type PersistTranscriptInput } from '../base/transcript-persistence-store.js';

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const SYSTEM_USER = { ID: '00000000-0000-0000-0000-000000000001', Name: 'System', Email: 'sys@example.com' } as UserInfo;
const CALLER_USER = { ID: OWNER_ID, Name: 'Alice', Email: 'alice@example.com' } as UserInfo;

interface SimTranscriptRow {
    ID: string;
    Title: string;
    SourceKind: string;
    OwnerUserID: string;
    VisibilityScope: string;
    LanguageCode: string | null;
    Status: 'Pending' | 'Streaming' | 'Processing' | 'Ready' | 'Failed' | 'Archived';
    DurationMs: number | null;
    SegmentCount: number;
    WordCount: number;
    ActiveTranscriptionRunID: string | null;
    MetadataJSON: string | null;
}

interface SimRunRow {
    ID: string;
    TranscriptID: string;
    RunNumber: number;
    Status: string;
}

function makePersistInput(transcriptId: string, text: string): PersistTranscriptInput {
    return {
        ExistingFailedTranscriptID: transcriptId,
        Title: 'Weekly Sync',
        SourceKind: 'ExternalImport',
        OwnerUserID: OWNER_ID,
        ContextUser: CALLER_USER,
        MeetingProviderID: null,
        ExternalTranscriptKey: 'ext-key-1',
        HostEntityID: null,
        HostRecordID: null,
        LanguageCode: 'en',
        ProviderName: 'Zoom',
        DurationMs: 5000,
        Metadata: {},
        Parsed: {
            Segments: [
                {
                    StartMs: 0,
                    EndMs: 5000,
                    Speaker: 'Alice',
                    SpeakerKey: 'alice',
                    Text: text,
                },
            ],
            Speakers: ['Alice'],
            PlainText: `Alice: ${text}`,
            WordCount: text.split(/\s+/).length,
            DurationMs: 5000,
        },
    };
}

describe('DefaultTranscriptPersistenceStore concurrent Failed-transcript resume', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(SYSTEM_USER);
    });

    it('serializes concurrent Failed-transcript resumes on an entity-only provider so Ready is never clobbered', async () => {
        const dbTranscript: SimTranscriptRow = {
            ID: 'tr-failed-1',
            Title: 'Weekly Sync',
            SourceKind: 'ExternalImport',
            OwnerUserID: OWNER_ID,
            VisibilityScope: 'Private',
            LanguageCode: 'en',
            Status: 'Failed',
            DurationMs: null,
            SegmentCount: 0,
            WordCount: 0,
            ActiveTranscriptionRunID: null,
            MetadataJSON: null,
        };
        const dbRuns: SimRunRow[] = [{ ID: 'run-1', TranscriptID: 'tr-failed-1', RunNumber: 1, Status: 'Failed' }];
        let runSeq = 1;
        let loadCount = 0;
        let worker1FinalizedResolve!: () => void;
        const worker1Finalized = new Promise<void>((r) => {
            worker1FinalizedResolve = r;
        });

        const createEntityObject = async <T>(entityName: string): Promise<T> => {
            if (entityName === 'MJ: Transcripts') {
                let loadOrder = 0;
                return {
                    ID: '',
                    Title: '',
                    SourceKind: 'ExternalImport',
                    OwnerUserID: '',
                    VisibilityScope: 'Private',
                    LanguageCode: null as string | null,
                    Status: 'Pending' as SimTranscriptRow['Status'],
                    DurationMs: null as number | null,
                    SegmentCount: 0,
                    WordCount: 0,
                    ActiveTranscriptionRunID: null as string | null,
                    MetadataJSON: null as string | null,
                    LatestResult: { Message: '' },
                    NewRecord() {},
                    async Load(id: string) {
                        if (id !== dbTranscript.ID) return false;
                        loadOrder = ++loadCount;
                        Object.assign(this, dbTranscript);
                        // If worker 2 loaded concurrently before worker 1 saved, delay worker 2 until worker 1 finalizes Ready
                        if (loadOrder === 2 && this.Status === 'Failed') {
                            await worker1Finalized;
                        }
                        return true;
                    },
                    async Save() {
                        dbTranscript.Title = this.Title;
                        dbTranscript.LanguageCode = this.LanguageCode;
                        dbTranscript.Status = this.Status;
                        dbTranscript.DurationMs = this.DurationMs;
                        dbTranscript.SegmentCount = this.SegmentCount;
                        dbTranscript.WordCount = this.WordCount;
                        dbTranscript.ActiveTranscriptionRunID = this.ActiveTranscriptionRunID;
                        dbTranscript.MetadataJSON = this.MetadataJSON;
                        if (this.Status === 'Ready') {
                            worker1FinalizedResolve();
                        }
                        return true;
                    },
                } as unknown as T;
            }
            if (entityName === 'MJ: Transcription Runs') {
                return {
                    ID: '',
                    TranscriptID: '',
                    RunNumber: 0,
                    Status: 'Running',
                    LatestResult: { Message: '' },
                    NewRecord() {
                        this.ID = `run-${++runSeq}`;
                    },
                    async Save() {
                        const existing = dbRuns.find((r) => r.ID === this.ID);
                        if (existing) {
                            existing.Status = this.Status;
                        } else {
                            dbRuns.push({
                                ID: this.ID,
                                TranscriptID: this.TranscriptID,
                                RunNumber: this.RunNumber,
                                Status: this.Status,
                            });
                        }
                        return true;
                    },
                } as unknown as T;
            }
            return {
                NewRecord() {},
                async Save() {
                    return true;
                },
            } as unknown as T;
        };

        const mockProvider = {
            GetEntityObject: createEntityObject,
            RunView: async () => {
                // Yield to let a second worker attempt Load before first worker saves Processing
                await new Promise<void>((r) => setTimeout(r, 15));
                const sorted = [...dbRuns].sort((a, b) => b.RunNumber - a.RunNumber);
                return { Success: true, Results: sorted.slice(0, 1) };
            },
        } as unknown as IMetadataProvider;

        const store = new DefaultTranscriptPersistenceStore(mockProvider);
        const [r1, r2] = await Promise.allSettled([
            store.PersistTranscript(makePersistInput('tr-failed-1', 'worker one text')),
            store.PersistTranscript(makePersistInput('tr-failed-1', 'worker two text')),
        ]);

        const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
        const rejected = [r1, r2].filter((r) => r.status === 'rejected');
        expect(fulfilled).toHaveLength(1);
        expect(rejected).toHaveLength(1);
        expect(dbTranscript.Status).toBe('Ready');
        expect(dbTranscript.ActiveTranscriptionRunID).toBeTruthy();
    });

    it('uses atomic SQL CAS across two separate store instances so concurrent resume cannot clobber Ready transcript', async () => {
        const dbTranscript: SimTranscriptRow = {
            ID: 'tr-sql-failed-1',
            Title: 'Weekly Sync',
            SourceKind: 'ExternalImport',
            OwnerUserID: OWNER_ID,
            VisibilityScope: 'Private',
            LanguageCode: 'en',
            Status: 'Failed',
            DurationMs: null,
            SegmentCount: 0,
            WordCount: 0,
            ActiveTranscriptionRunID: null,
            MetadataJSON: null,
        };
        const dbRuns: SimRunRow[] = [{ ID: 'run-1', TranscriptID: 'tr-sql-failed-1', RunNumber: 1, Status: 'Failed' }];
        let runSeq = 1;
        let loadCount = 0;
        let worker1FinalizedResolve!: () => void;
        const worker1Finalized = new Promise<void>((r) => {
            worker1FinalizedResolve = r;
        });

        const makeSqlProvider = () =>
            ({
                PlatformKey: 'postgresql',
                ConfigData: { MJCoreSchemaName: '__mj' },
                GetEntityObject: async <T>(entityName: string): Promise<T> => {
                    if (entityName === 'MJ: Transcripts') {
                        let myLoadNum = 0;
                        return {
                            ID: '',
                            Title: '',
                            SourceKind: 'ExternalImport',
                            OwnerUserID: '',
                            VisibilityScope: 'Private',
                            LanguageCode: null as string | null,
                            Status: 'Pending' as SimTranscriptRow['Status'],
                            DurationMs: null as number | null,
                            SegmentCount: 0,
                            WordCount: 0,
                            ActiveTranscriptionRunID: null as string | null,
                            MetadataJSON: null as string | null,
                            LatestResult: { Message: '' },
                            NewRecord() {},
                            async Load(id: string) {
                                if (id !== dbTranscript.ID) return false;
                                myLoadNum = ++loadCount;
                                Object.assign(this, dbTranscript);
                                return true;
                            },
                            async Save() {
                                if (myLoadNum === 2 && this.Status === 'Processing') {
                                    await worker1Finalized;
                                }
                                dbTranscript.Title = this.Title;
                                dbTranscript.LanguageCode = this.LanguageCode;
                                dbTranscript.Status = this.Status;
                                dbTranscript.DurationMs = this.DurationMs;
                                dbTranscript.SegmentCount = this.SegmentCount;
                                dbTranscript.WordCount = this.WordCount;
                                dbTranscript.ActiveTranscriptionRunID = this.ActiveTranscriptionRunID;
                                dbTranscript.MetadataJSON = this.MetadataJSON;
                                if (this.Status === 'Ready') {
                                    worker1FinalizedResolve();
                                }
                                return true;
                            },
                        } as unknown as T;
                    }
                    if (entityName === 'MJ: Transcription Runs') {
                        return {
                            ID: '',
                            TranscriptID: '',
                            RunNumber: 0,
                            Status: 'Running',
                            LatestResult: { Message: '' },
                            NewRecord() {
                                this.ID = `run-${++runSeq}`;
                            },
                            async Save() {
                                const existing = dbRuns.find((r) => r.ID === this.ID);
                                if (existing) {
                                    existing.Status = this.Status;
                                } else {
                                    dbRuns.push({
                                        ID: this.ID,
                                        TranscriptID: this.TranscriptID,
                                        RunNumber: this.RunNumber,
                                        Status: this.Status,
                                    });
                                }
                                return true;
                            },
                        } as unknown as T;
                    }
                    return {
                        NewRecord() {},
                        async Save() {
                            return true;
                        },
                    } as unknown as T;
                },
                RunView: async () => {
                    const sorted = [...dbRuns].sort((a, b) => b.RunNumber - a.RunNumber);
                    return { Success: true, Results: sorted.slice(0, 1) };
                },
                ExecuteSQL: async (query: string, params: unknown[] = []) => {
                    const normalized = query.replace(/\s+/g, ' ').trim();
                    if (normalized.includes('UPDATE ') && normalized.includes('Transcript') && normalized.includes("'Processing'")) {
                        const [title, lang, duration, meta, id, owner] = params as [
                            string,
                            string | null,
                            number | null,
                            string | null,
                            string,
                            string,
                        ];
                        if (
                            dbTranscript.ID !== id ||
                            dbTranscript.OwnerUserID.toLowerCase() !== owner.toLowerCase() ||
                            dbTranscript.Status !== 'Failed'
                        ) {
                            return [];
                        }
                        dbTranscript.Title = title;
                        dbTranscript.LanguageCode = lang;
                        dbTranscript.DurationMs = duration;
                        dbTranscript.MetadataJSON = meta;
                        dbTranscript.Status = 'Processing';
                        return [{ ID: dbTranscript.ID }];
                    }
                    if (normalized.includes('UPDATE ') && normalized.includes('Transcript') && normalized.includes("'Failed'")) {
                        const [id] = params as [string];
                        if (
                            dbTranscript.ID !== id ||
                            dbTranscript.Status !== 'Processing' ||
                            dbTranscript.ActiveTranscriptionRunID !== null
                        ) {
                            return [];
                        }
                        dbTranscript.Status = 'Failed';
                        return [{ ID: dbTranscript.ID }];
                    }
                    return [];
                },
            }) as unknown as IMetadataProvider;

        // Two separate store instances simulating two MJAPI servers sharing one database
        const store1 = new DefaultTranscriptPersistenceStore(makeSqlProvider());
        const store2 = new DefaultTranscriptPersistenceStore(makeSqlProvider());

        const [r1, r2] = await Promise.allSettled([
            store1.PersistTranscript(makePersistInput('tr-sql-failed-1', 'server one')),
            store2.PersistTranscript(makePersistInput('tr-sql-failed-1', 'server two')),
        ]);

        const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
        const rejected = [r1, r2].filter((r) => r.status === 'rejected');
        expect(fulfilled).toHaveLength(1);
        expect(rejected).toHaveLength(1);
        expect(dbTranscript.Status).toBe('Ready');
        expect(dbTranscript.ActiveTranscriptionRunID).toBeTruthy();
    });
});
