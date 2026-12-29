import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { DuplicateDetectionOptions, DuplicateDetectionProgress, PotentialDuplicateRequest } from '@memberjunction/core';

const publishMock = vi.fn();
const globalStore: Record<string, unknown> = {
    ___SINGLETON__PubSubManager: {
        Publish: (...args: unknown[]) => publishMock(...args),
    },
};

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return {
        ...actual,
        RegisterClass: () => (target: unknown) => target,
        GetGlobalObjectStore: () => globalStore,
    };
});

const runViewMock = vi.fn();
const logErrorMock = vi.fn();
const logStatusMock = vi.fn();

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        LogError: (...args: unknown[]) => logErrorMock(...args),
        LogStatus: (...args: unknown[]) => logStatusMock(...args),
    };
});

const superSaveMock = vi.fn(async () => true);
const loadMock = vi.fn(async () => true);

vi.mock('@memberjunction/core-entities', () => {
    class MockMJDuplicateRunEntity {
        public ID = 'run-1';
        public EntityID = 'entity-1';
        public EntityDocumentID = 'doc-1';
        public IsSaved = true;
        public SourceListID: string | null = null;
        public SourceViewID: string | null = null;
        public Validate(): { Success: boolean; Errors: unknown[] } {
            return { Success: true, Errors: [] };
        }
        public async ValidateAsync(): Promise<{ Success: boolean; Errors: unknown[] }> {
            return { Success: true, Errors: [] };
        }
        public GetFieldByName(_name: string): { Dirty: boolean } {
            return { Dirty: true };
        }
        public EndedAt: Date | null = null;
        public ProcessingStatus: 'Complete' | 'Failed' | 'In Progress' | 'Pending' = 'In Progress';
        public ProcessingErrorMessage: string | null = null;
        public ContextCurrentUser: unknown = { ID: 'user-1' };
        public ProviderToUse: unknown = {};
        public get RunViewProviderToUse(): { RunView: (...args: unknown[]) => unknown } {
            return { RunView: (...args: unknown[]) => runViewMock(...args) };
        }
        public async Save(options?: unknown): Promise<boolean> {
            return superSaveMock(options);
        }
        public async Load(id: string): Promise<boolean> {
            return loadMock(id);
        }
    }
    return {
        MJDuplicateRunEntity: MockMJDuplicateRunEntity,
        MJEntityDocumentEntity: class {},
    };
});

const getDuplicateRecordsMock = vi.fn();
vi.mock('@memberjunction/ai-vector-dupe', () => ({
    DuplicateRecordDetector: class {
        public GetDuplicateRecords(req: PotentialDuplicateRequest, user: unknown): Promise<unknown> {
            return getDuplicateRecordsMock(req, user);
        }
    },
}));

import { CheckRunEntityDocument, CheckRunSourceScope, CheckRunSourceView, MJDuplicateRunEntityServer, PickDuplicateDetectionDocument } from '../custom/MJDuplicateRunEntityServer.server';

describe('PickDuplicateDetectionDocument', () => {
    it('prefers a Record Duplicate document over a newer Search document', () => {
        const picked = PickDuplicateDetectionDocument([
            { ID: 'search-doc', Type: 'Search', VectorIndexID: 'index-1' },
            { ID: 'dupe-doc', Type: 'Record Duplicate', VectorIndexID: 'index-1' },
        ]);
        expect(picked?.ID).toBe('dupe-doc');
    });

    it('takes the newest of several Record Duplicate documents (the list is newest first)', () => {
        const picked = PickDuplicateDetectionDocument([
            { ID: 'newer', Type: 'Record Duplicate', VectorIndexID: 'index-1' },
            { ID: 'older', Type: 'Record Duplicate', VectorIndexID: 'index-1' },
        ]);
        expect(picked?.ID).toBe('newer');
    });

    it('falls back to the newest document of any type when none is Record Duplicate', () => {
        const picked = PickDuplicateDetectionDocument([
            { ID: 'search-newest', Type: 'Search', VectorIndexID: 'index-1' },
            { ID: 'search-older', Type: 'Search', VectorIndexID: 'index-1' },
        ]);
        expect(picked?.ID).toBe('search-newest');
    });

    it('passes over a newer document that has no vector index, such as a Canon one', () => {
        const picked = PickDuplicateDetectionDocument([
            { ID: 'canon-doc', Type: 'Canon', VectorIndexID: null },
            { ID: 'search-doc', Type: 'Search', VectorIndexID: 'index-1' },
        ]);
        expect(picked?.ID).toBe('search-doc');
    });

    it('returns null when the entity has no active document', () => {
        expect(PickDuplicateDetectionDocument([])).toBeNull();
    });
});

describe('CheckRunEntityDocument', () => {
    it('accepts a document of the run\'s entity, comparing IDs case-insensitively', () => {
        expect(CheckRunEntityDocument({ EntityID: 'ENTITY-1', Name: 'People dupes' }, 'entity-1')).toBeNull();
    });

    it('rejects a document of another entity', () => {
        expect(CheckRunEntityDocument({ EntityID: 'entity-2', Name: 'Orgs dupes' }, 'entity-1'))
            .toBe('Entity Document "Orgs dupes" belongs to a different entity than this duplicate run');
    });
});

describe('MJDuplicateRunEntityServer', () => {
    beforeEach(() => {
        publishMock.mockReset();
        runViewMock.mockReset();
        logErrorMock.mockReset();
        logStatusMock.mockReset();
        superSaveMock.mockClear();
        loadMock.mockClear();
        getDuplicateRecordsMock.mockReset();
        delete globalStore['___MJDuplicateRunDetectionInFlight'];
        delete globalStore['___PipelineProgressRunOwners'];
        delete globalStore['___PipelineProgressRunOwnersRegister'];
        delete globalStore['___PipelineProgressRunOwnersClear'];
    });

    it('registers StartedByUserID and clears it on completion in the shared PipelineProgress owner registry (F-6, F-4)', async () => {
        const registerSpy = vi.fn();
        const clearSpy = vi.fn();
        globalStore['___PipelineProgressRunOwnersRegister'] = registerSpy;
        globalStore['___PipelineProgressRunOwnersClear'] = clearSpy;
        runViewMock.mockResolvedValue({
            Success: true,
            Results: [{ ID: 'doc-1', EntityID: 'entity-1', PotentialMatchThreshold: 0.75, AbsoluteMatchThreshold: 0.92 }],
        });
        getDuplicateRecordsMock.mockResolvedValue({ Status: 'Success', PotentialDuplicateResult: [] });

        const run = new MJDuplicateRunEntityServer();
        const validRunId = 'f2a00352-0000-4000-8000-000000000099';
        const startedById = '11111111-0000-4000-8000-000000000099';
        Object.assign(run, { ID: validRunId, StartedByUserID: startedById });
        await (run as unknown as { runDetectionAsync: () => Promise<void> }).runDetectionAsync();

        expect(registerSpy).toHaveBeenCalledWith(validRunId, startedById);
        expect(clearSpy).toHaveBeenCalledWith(validRunId);
        const publishedPayloads = publishMock.mock.calls.map(c => c[1] as { OwnerUserID?: string });
        expect(publishedPayloads[0].OwnerUserID).toBe(startedById);
    });

    it('clears the registered PipelineProgress owner in finally when duplicate detection fails (F-4)', async () => {
        const registerSpy = vi.fn();
        const clearSpy = vi.fn();
        globalStore['___PipelineProgressRunOwnersRegister'] = registerSpy;
        globalStore['___PipelineProgressRunOwnersClear'] = clearSpy;
        runViewMock.mockResolvedValue({
            Success: true,
            Results: [{ ID: 'doc-1', EntityID: 'entity-1', PotentialMatchThreshold: 0.75, AbsoluteMatchThreshold: 0.92 }],
        });
        getDuplicateRecordsMock.mockResolvedValue({
            Status: 'Error',
            ErrorMessage: 'Vector index unavailable',
            PotentialDuplicateResult: [],
        });

        const run = new MJDuplicateRunEntityServer();
        const validRunId = 'f2a00352-0000-4000-8000-000000000100';
        const startedById = '11111111-0000-4000-8000-000000000100';
        Object.assign(run, { ID: validRunId, StartedByUserID: startedById });
        await (run as unknown as { runDetectionAsync: () => Promise<void> }).runDetectionAsync();

        expect(registerSpy).toHaveBeenCalledWith(validRunId, startedById);
        expect(clearSpy).toHaveBeenCalledWith(validRunId);
        expect(run.ProcessingStatus).toBe('Failed');
        expect(run.ProcessingErrorMessage).toBe('Vector index unavailable');
    });

    it('marks run as Failed with ProcessingErrorMessage and emits error when detector returns Status === Error', async () => {
        runViewMock.mockResolvedValue({
            Success: true,
            Results: [{ ID: 'doc-1', EntityID: 'entity-1', PotentialMatchThreshold: 0.75, AbsoluteMatchThreshold: 0.92 }],
        });
        getDuplicateRecordsMock.mockResolvedValue({
            Status: 'Error',
            ErrorMessage: 'No active Entity Document found for ID doc-1',
            PotentialDuplicateResult: [],
        });

        const run = new MJDuplicateRunEntityServer();
        await (run as unknown as { runDetectionAsync: () => Promise<void> }).runDetectionAsync();

        expect(run.ProcessingStatus).toBe('Failed');
        expect(run.ProcessingErrorMessage).toBe('No active Entity Document found for ID doc-1');
        expect(run.EndedAt).toBeInstanceOf(Date);
        expect(loadMock).toHaveBeenCalledWith('run-1');
        expect(superSaveMock).toHaveBeenCalledTimes(1);

        const publishedPayloads = publishMock.mock.calls.map(c => c[1] as { Stage: string; CurrentItem?: string });
        expect(publishedPayloads[publishedPayloads.length - 1]).toMatchObject({
            Stage: 'error',
            CurrentItem: 'No active Entity Document found for ID doc-1',
        });
    });

    it('runs on the document the run names, with that document\'s thresholds', async () => {
        runViewMock.mockResolvedValue({
            Success: true,
            Results: [{ ID: 'doc-1', EntityID: 'entity-1', PotentialMatchThreshold: 0.94, AbsoluteMatchThreshold: 0.97 }],
        });
        getDuplicateRecordsMock.mockResolvedValue({ Status: 'Success', PotentialDuplicateResult: [] });

        const run = new MJDuplicateRunEntityServer();
        await (run as unknown as { runDetectionAsync: () => Promise<void> }).runDetectionAsync();

        const query = runViewMock.mock.calls[0][0] as { EntityName: string; ExtraFilter: string };
        expect(query.ExtraFilter).toBe("ID='doc-1'");
        const request = getDuplicateRecordsMock.mock.calls[0][0] as PotentialDuplicateRequest;
        const options = request.Options as DuplicateDetectionOptions;
        expect(request.EntityDocumentID).toBe('doc-1');
        expect(options.PotentialMatchThreshold).toBe(0.94);
        expect(options.AbsoluteMatchThreshold).toBe(0.97);
    });

    it('fails the run without detecting when its document belongs to another entity', async () => {
        runViewMock.mockResolvedValue({
            Success: true,
            Results: [{ ID: 'doc-1', EntityID: 'entity-2', Name: 'Orgs dupes', PotentialMatchThreshold: 0.9, AbsoluteMatchThreshold: 0.99 }],
        });

        const run = new MJDuplicateRunEntityServer();
        await (run as unknown as { runDetectionAsync: () => Promise<void> }).runDetectionAsync();

        expect(getDuplicateRecordsMock).not.toHaveBeenCalled();
        expect(run.ProcessingStatus).toBe('Failed');
        expect(run.ProcessingErrorMessage).toBe('Entity Document "Orgs dupes" belongs to a different entity than this duplicate run');
    });

    it('fails the run when its document no longer exists', async () => {
        runViewMock.mockResolvedValue({ Success: true, Results: [] });

        const run = new MJDuplicateRunEntityServer();
        await (run as unknown as { runDetectionAsync: () => Promise<void> }).runDetectionAsync();

        expect(getDuplicateRecordsMock).not.toHaveBeenCalled();
        expect(run.ProcessingStatus).toBe('Failed');
        expect(run.ProcessingErrorMessage).toBe('Entity Document doc-1 was not found');
    });

    it('gives a new run without a document the entity\'s Record Duplicate document on save', async () => {
        runViewMock.mockResolvedValue({
            Success: true,
            Results: [
                { ID: 'search-doc', Type: 'Search' },
                { ID: 'dupe-doc', Type: 'Record Duplicate' },
            ],
        });

        const run = new MJDuplicateRunEntityServer();
        Object.assign(run, { IsSaved: false, EntityDocumentID: null, EndedAt: new Date() });
        await run.Save();

        const query = runViewMock.mock.calls[0][0] as { ExtraFilter: string };
        expect(query.ExtraFilter).toBe("EntityID='entity-1' AND Status='Active'");
        expect(run.EntityDocumentID).toBe('dupe-doc');
        expect(superSaveMock).toHaveBeenCalledTimes(1);
    });

    it('keeps the document a new run names and looks nothing up', async () => {
        const run = new MJDuplicateRunEntityServer();
        Object.assign(run, { IsSaved: false, EntityDocumentID: 'picked-doc', EndedAt: new Date() });
        await run.Save();

        expect(runViewMock).not.toHaveBeenCalled();
        expect(run.EntityDocumentID).toBe('picked-doc');
    });

    it('maps Embedding and Querying to extract and Matching/Merging to autotag without premature complete', async () => {
        runViewMock.mockResolvedValue({
            Success: true,
            Results: [{ ID: 'doc-1', EntityID: 'entity-1', PotentialMatchThreshold: 0.70, AbsoluteMatchThreshold: 0.95 }],
        });

        getDuplicateRecordsMock.mockImplementation(async (req: PotentialDuplicateRequest) => {
            const onProgress = (req.Options as DuplicateDetectionOptions).OnProgress!;
            const phases: Array<DuplicateDetectionProgress['Phase']> = [
                'Loading',
                'Embedding',
                'Querying',
                'Matching',
                'Merging',
            ];
            phases.forEach((phase, idx) => {
                onProgress({
                    Phase: phase,
                    TotalRecords: 10,
                    ProcessedRecords: idx + 1,
                    MatchesFound: 0,
                    ElapsedMs: 100,
                });
            });
            return { Status: 'Success', PotentialDuplicateResult: [] };
        });

        const run = new MJDuplicateRunEntityServer();
        await (run as unknown as { runDetectionAsync: () => Promise<void> }).runDetectionAsync();

        const stages = publishMock.mock.calls.map(c => (c[1] as { Stage: string }).Stage);
        // Initial 'extract', then Loading('extract'), Embedding('extract'), Querying('extract'),
        // Matching('autotag'), Merging('autotag'), and finally terminal 'complete'
        expect(stages).toEqual([
            'extract',
            'extract',
            'extract',
            'extract',
            'autotag',
            'autotag',
            'complete',
        ]);
    });

    // #5200: a run can scan one saved view.
    it('passes the run\'s source view to the detector as ViewID', async () => {
        runViewMock.mockResolvedValue({
            Success: true,
            Results: [{ ID: 'doc-1', EntityID: 'entity-1', PotentialMatchThreshold: 0.8, AbsoluteMatchThreshold: 0.95 }],
        });
        getDuplicateRecordsMock.mockResolvedValue({ Status: 'Success', PotentialDuplicateResult: [] });

        const run = new MJDuplicateRunEntityServer();
        run.SourceViewID = 'view-1';
        await (run as unknown as { runDetectionAsync: () => Promise<void> }).runDetectionAsync();

        const request = getDuplicateRecordsMock.mock.calls[0][0] as PotentialDuplicateRequest;
        expect(request.ViewID).toBe('view-1');
        expect(request.ListID).toBeUndefined();
    });

    it('refuses a run that names both a list and a view', () => {
        const run = new MJDuplicateRunEntityServer();
        run.SourceListID = 'list-1';
        run.SourceViewID = 'view-1';
        const result = run.Validate();
        expect(result.Success).toBe(false);
    });

    it('refuses a view of another entity, and accepts one of the run\'s entity', async () => {
        const run = new MJDuplicateRunEntityServer();
        run.SourceViewID = 'view-1';
        runViewMock.mockResolvedValueOnce({ Success: true, Results: [{ ID: 'view-1', Name: 'Orgs view', EntityID: 'entity-2' }] });
        expect((await run.ValidateAsync()).Success).toBe(false);
        runViewMock.mockResolvedValueOnce({ Success: true, Results: [{ ID: 'view-1', Name: 'People view', EntityID: 'ENTITY-1' }] });
        expect((await run.ValidateAsync()).Success).toBe(true);
    });

    it('refuses a view it cannot find', async () => {
        const run = new MJDuplicateRunEntityServer();
        run.SourceViewID = 'gone';
        runViewMock.mockResolvedValueOnce({ Success: true, Results: [] });
        expect((await run.ValidateAsync()).Success).toBe(false);
    });
});

describe('run source checks', () => {
    it('CheckRunSourceScope allows the whole entity, a list, or a view, but not a list and a view', () => {
        expect(CheckRunSourceScope({ SourceListID: null, SourceViewID: null })).toBeNull();
        expect(CheckRunSourceScope({ SourceListID: 'l', SourceViewID: null })).toBeNull();
        expect(CheckRunSourceScope({ SourceListID: null, SourceViewID: 'v' })).toBeNull();
        expect(CheckRunSourceScope({ SourceListID: 'l', SourceViewID: 'v' })).toMatch(/not both/);
    });

    it('CheckRunSourceView compares entity IDs case-insensitively', () => {
        expect(CheckRunSourceView({ EntityID: 'E-1', Name: 'v' }, 'e-1')).toBeNull();
        expect(CheckRunSourceView({ EntityID: 'e-2', Name: 'Other view' }, 'e-1')).toMatch(/different entity/);
    });
});
