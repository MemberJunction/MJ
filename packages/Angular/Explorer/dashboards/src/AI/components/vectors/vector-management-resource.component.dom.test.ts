import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { EMPTY } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import {
    KnowledgeHubMetadataEngine,
    MJEntityDocumentEntity,
    MJVectorDatabaseEntity,
    MJVectorIndexEntity,
} from '@memberjunction/core-entities';
import { ActivityService, NavigationService } from '@memberjunction/ng-shared';
import {
    CreateFakeProvider,
    Query,
    QueryAll,
    RenderComponentFixture,
    StubEmptyStateComponent,
    StubLoadingComponent,
} from '@memberjunction/ng-test-utils';
import {
    MJAlertComponent,
    MJPageBodyComponent,
    MJPageHeaderComponent,
    MJPageLayoutComponent,
    MJViewToggleComponent,
} from '@memberjunction/ng-ui-components';
import { KPICardComponent } from '../widgets/kpi-card.component';
import { VectorManagementResourceComponent } from './vector-management-resource.component';

const VECTOR_DB_ID = '11111111-1111-1111-1111-111111111111';
const VECTOR_INDEX_ID = '22222222-2222-2222-2222-222222222222';
const EMBEDDING_MODEL_ID = '33333333-3333-3333-3333-333333333333';
const CANON_DOC_ID = '44444444-4444-4444-4444-444444444441';
const DB_ONLY_DOC_ID = '44444444-4444-4444-4444-444444444442';
const INDEXED_DOC_ID = '44444444-4444-4444-4444-444444444443';

@Component({
    standalone: true,
    selector: 'mj-code-editor',
    template: '',
})
class StubCodeEditorComponent {
    @Input('value') Value = '';
    @Input('language') Language = '';
    @Input('readonly') Readonly = false;
    @Input('lineWrapping') LineWrapping = false;
    @Output('change') Change = new EventEmitter<string>();
}

interface EntityDocumentSeed {
    ID: string;
    Entity: string;
    EntityID: string;
    Name: string;
    Type: string;
    Status: MJEntityDocumentEntity['Status'];
    VectorIndexID: string | null;
    VectorDatabaseID: string | null;
}

function defineOwnValues<T extends object>(target: T, values: Record<string, unknown>): T {
    for (const [key, value] of Object.entries(values)) {
        Object.defineProperty(target, key, {
            value,
            writable: true,
            enumerable: true,
            configurable: true,
        });
    }
    return target;
}

function makeEntityDocument(seed: EntityDocumentSeed): MJEntityDocumentEntity {
    const doc: MJEntityDocumentEntity = Object.create(MJEntityDocumentEntity.prototype);
    return defineOwnValues(doc, {
        ID: seed.ID,
        Entity: seed.Entity,
        EntityID: seed.EntityID,
        Name: seed.Name,
        Type: seed.Type,
        Status: seed.Status,
        VectorIndexID: seed.VectorIndexID,
        VectorDatabaseID: seed.VectorDatabaseID,
        TemplateID: '',
        AIModelID: EMBEDDING_MODEL_ID,
    });
}

function makeVectorDatabase(): MJVectorDatabaseEntity {
    const db: MJVectorDatabaseEntity = Object.create(MJVectorDatabaseEntity.prototype);
    return defineOwnValues(db, { ID: VECTOR_DB_ID, Name: 'Pinecone' });
}

function makeVectorIndex(): MJVectorIndexEntity {
    const idx: MJVectorIndexEntity = Object.create(MJVectorIndexEntity.prototype);
    return defineOwnValues(idx, {
        ID: VECTOR_INDEX_ID,
        Name: 'mj-search-index',
        VectorDatabaseID: VECTOR_DB_ID,
        EmbeddingModelID: EMBEDDING_MODEL_ID,
        EmbeddingModel: 'text-embedding-3-small',
    });
}

const CANON_DOC = (): MJEntityDocumentEntity => makeEntityDocument({
    ID: CANON_DOC_ID,
    Entity: 'MJ: Graph Concepts',
    EntityID: '55555555-5555-5555-5555-555555555551',
    Name: 'Graph Concepts (Canon)',
    Type: 'Canon',
    Status: 'Active',
    VectorIndexID: null,
    VectorDatabaseID: null,
});

const DB_ONLY_DOC = (): MJEntityDocumentEntity => makeEntityDocument({
    ID: DB_ONLY_DOC_ID,
    Entity: 'MJ: Users',
    EntityID: '55555555-5555-5555-5555-555555555552',
    Name: 'Users (No Index Yet)',
    Type: 'Search',
    Status: 'Active',
    VectorIndexID: null,
    VectorDatabaseID: VECTOR_DB_ID,
});

const INDEXED_DOC = (): MJEntityDocumentEntity => makeEntityDocument({
    ID: INDEXED_DOC_ID,
    Entity: 'MJ: Entities',
    EntityID: '55555555-5555-5555-5555-555555555553',
    Name: 'Entities (Search)',
    Type: 'Search',
    Status: 'Active',
    VectorIndexID: VECTOR_INDEX_ID,
    VectorDatabaseID: VECTOR_DB_ID,
});

let restoreEngine: (() => void) | null = null;

function seedEngines(documents: MJEntityDocumentEntity[]): void {
    const kh = KnowledgeHubMetadataEngine.Instance;
    const prevDocs = Reflect.get(kh, '_entityDocuments');
    const idIndexes = Reflect.get(kh, '_idIndexes');
    Reflect.set(kh, '_entityDocuments', documents);
    if (idIndexes instanceof Map) idIndexes.clear();

    vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'Config').mockResolvedValue(undefined);
    vi.spyOn(AIEngineBase.Instance, 'EnsureLoaded').mockResolvedValue(undefined);
    vi.spyOn(AIEngineBase.Instance, 'VectorDatabases', 'get').mockReturnValue([makeVectorDatabase()]);
    vi.spyOn(AIEngineBase.Instance, 'VectorIndexes', 'get').mockReturnValue([makeVectorIndex()]);

    restoreEngine = () => {
        Reflect.set(kh, '_entityDocuments', prevDocs);
        if (idIndexes instanceof Map) idIndexes.clear();
    };
}

const flush = () => new Promise<void>(resolve => setTimeout(resolve, 0));

async function renderVectors(documents: MJEntityDocumentEntity[]) {
    seedEngines(documents);
    const provider = CreateFakeProvider({ runViewResults: () => [] });

    const fixture = RenderComponentFixture(VectorManagementResourceComponent, {
        declarations: [VectorManagementResourceComponent, KPICardComponent],
        imports: [
            CommonModule,
            FormsModule,
            MJAlertComponent,
            MJPageBodyComponent,
            MJPageHeaderComponent,
            MJPageLayoutComponent,
            MJViewToggleComponent,
            StubLoadingComponent,
            StubEmptyStateComponent,
            StubCodeEditorComponent,
        ],
        inputs: { Provider: provider },
        providers: [
            {
                provide: NavigationService,
                useValue: {
                    QueryParamChanged$: EMPTY,
                    ResourceReattached$: EMPTY,
                    ObserveTabQueryParams: () => EMPTY,
                    IsTabShowingResource: vi.fn(() => true),
                    UpdateTabQueryParams: vi.fn(),
                    SetAgentContext: vi.fn(),
                    SetAgentClientTools: vi.fn(),
                    OpenNavItemByName: vi.fn().mockResolvedValue(undefined),
                },
            },
            {
                provide: ActivityService,
                useValue: {
                    Start: vi.fn(() => 'activity-1'),
                    Complete: vi.fn(),
                },
            },
        ],
    });

    for (let i = 0; i < 3; i++) {
        await flush();
    }
    fixture.detectChanges();
    return fixture;
}

function rowForDocument(fixture: Awaited<ReturnType<typeof renderVectors>>, documentName: string): HTMLTableRowElement {
    const row = QueryAll(fixture, 'table.sync-table tbody tr').find(
        tr => tr.querySelector('.document-name')?.textContent?.trim() === documentName
    ) as HTMLTableRowElement | undefined;
    expect(row).toBeDefined();
    return row!;
}

describe('VectorManagementResourceComponent Schedule button state and reason (DOM)', () => {
    afterEach(() => {
        restoreEngine?.();
        restoreEngine = null;
        vi.restoreAllMocks();
    });

    it('disables the Schedule button with an explanatory title for a document that has no vector index', async () => {
        const fixture = await renderVectors([CANON_DOC(), INDEXED_DOC()]);
        const row = rowForDocument(fixture, 'Graph Concepts (Canon)');

        const scheduleBtn = row.querySelector('button.schedule-btn') as HTMLButtonElement | null;
        const syncBtn = row.querySelector('button.sync-btn') as HTMLButtonElement | null;
        const editBtn = row.querySelector('button.edit-btn') as HTMLButtonElement | null;

        expect(scheduleBtn).not.toBeNull();
        expect(scheduleBtn!.disabled).toBe(true);
        expect(scheduleBtn!.title).toBe('This document has no vector index, so a sync cannot be scheduled');
        expect(scheduleBtn!.title).not.toBe('Schedule recurring sync');

        scheduleBtn!.click();
        fixture.detectChanges();
        expect(fixture.componentInstance.ShowScheduleSyncDialog).toBe(false);
        expect(Query(fixture, '.schedule-dialog')).toBeNull();

        expect(syncBtn).not.toBeNull();
        expect(syncBtn!.disabled).toBe(true);
        expect(syncBtn!.title).toBe('This document has no vector index, so it cannot be synced from here');

        expect(editBtn).not.toBeNull();
        expect(editBtn!.disabled).toBe(false);
    });

    it('also disables the Schedule button with the explanatory title when a document has a vector database but no vector index', async () => {
        const fixture = await renderVectors([DB_ONLY_DOC()]);
        const row = rowForDocument(fixture, 'Users (No Index Yet)');
        const scheduleBtn = row.querySelector('button.schedule-btn') as HTMLButtonElement | null;

        expect(scheduleBtn).not.toBeNull();
        expect(scheduleBtn!.disabled).toBe(true);
        expect(scheduleBtn!.title).toBe('This document has no vector index, so a sync cannot be scheduled');
    });

    it('enables the Schedule button with the standard title and opens the schedule dialog for a document with a vector index', async () => {
        const fixture = await renderVectors([CANON_DOC(), INDEXED_DOC()]);
        const row = rowForDocument(fixture, 'Entities (Search)');

        const scheduleBtn = row.querySelector('button.schedule-btn') as HTMLButtonElement | null;
        const syncBtn = row.querySelector('button.sync-btn') as HTMLButtonElement | null;

        expect(scheduleBtn).not.toBeNull();
        expect(scheduleBtn!.disabled).toBe(false);
        expect(scheduleBtn!.title).toBe('Schedule recurring sync');

        expect(syncBtn).not.toBeNull();
        expect(syncBtn!.disabled).toBe(false);
        expect(syncBtn!.title).toBe('Sync now');

        scheduleBtn!.click();
        fixture.detectChanges();

        expect(fixture.componentInstance.ShowScheduleSyncDialog).toBe(true);
        const dialog = Query(fixture, '.schedule-dialog');
        expect(dialog).not.toBeNull();
        expect(dialog!.textContent).toContain('Schedule Vector Sync');
        expect(dialog!.textContent).toContain('MJ: Entities');
    });
});
