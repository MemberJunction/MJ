import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider } from '@memberjunction/core';
import {
    KnowledgeHubMetadataEngine,
    MJContentFileTypeEntity,
    MJContentSourceEntity,
    MJContentTypeEntity,
    MJEntityDocumentEntity,
} from '@memberjunction/core-entities';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { Capture, CreateFakeProvider, Query, QueryAll, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { MJButtonDirective, MJDialogActionsComponent, MJDialogComponent, MJSwitchComponent } from '@memberjunction/ng-ui-components';
import { ClassifySetupWizardComponent } from './classify-setup-wizard.component';

const SOURCE_TYPE_ENTITY_ID = '11111111-1111-1111-1111-111111111111';
const CONTENT_TYPE_ID = '22222222-2222-2222-2222-222222222222';
const CONTENT_FILE_TYPE_ID = '33333333-3333-3333-3333-333333333333';
const ENTITY_ID = '44444444-4444-4444-4444-444444444444';
const ENTITY_NAME = 'Contacts';
const CANON_DOC_ID = '55555555-5555-5555-5555-555555555551';
const SEARCH_DOC_ID = '55555555-5555-5555-5555-555555555552';
const CREATED_SOURCE_ID = '88888888-8888-8888-8888-888888888888';
const VECTOR_INDEX_ID = '66666666-6666-6666-6666-666666666666';
const VECTOR_DB_ID = '77777777-7777-7777-7777-777777777777';

@Component({
    standalone: true,
    selector: 'classify-seed-taxonomy',
    template: '',
})
class StubSeedTaxonomyComponent {
    @Input() SourceID: string | null = null;
    @Input() Provider: IMetadataProvider | null = null;
    @Output() Accepted = new EventEmitter<{ Created: number }>();
}

interface EntityDocumentSeed {
    ID: string;
    Entity: string;
    Name: string;
    Status: MJEntityDocumentEntity['Status'];
    VectorIndexID: string | null;
    VectorDatabaseID: string | null;
    __mj_CreatedAt: Date;
}

interface RecordedContentSource {
    Entity: MJContentSourceEntity;
    SaveSpy: ReturnType<typeof vi.fn>;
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
        EntityID: ENTITY_ID,
        Name: seed.Name,
        Status: seed.Status,
        VectorIndexID: seed.VectorIndexID,
        VectorDatabaseID: seed.VectorDatabaseID,
        __mj_CreatedAt: seed.__mj_CreatedAt,
    });
}

function makeContentType(): MJContentTypeEntity {
    const ct: MJContentTypeEntity = Object.create(MJContentTypeEntity.prototype);
    return defineOwnValues(ct, { ID: CONTENT_TYPE_ID, Name: 'Default Content Type' });
}

function makeContentFileType(): MJContentFileTypeEntity {
    const ft: MJContentFileTypeEntity = Object.create(MJContentFileTypeEntity.prototype);
    return defineOwnValues(ft, { ID: CONTENT_FILE_TYPE_ID, Name: 'Plain Text' });
}

function makeFakeContentSource(): RecordedContentSource {
    const saveSpy = vi.fn().mockResolvedValue(true);
    const entity: MJContentSourceEntity = Object.create(MJContentSourceEntity.prototype);
    defineOwnValues(entity, {
        ID: CREATED_SOURCE_ID,
        Name: '',
        ContentSourceTypeID: '',
        ContentTypeID: '',
        ContentFileTypeID: '',
        EntityID: null,
        EntityDocumentID: null,
        URL: '',
        ConfigurationObject: {},
        LatestResult: null,
        NewRecord: vi.fn(),
        Load: vi.fn().mockResolvedValue(true),
        Save: saveSpy,
    });
    return { Entity: entity, SaveSpy: saveSpy };
}

const CANON_DOC = (): MJEntityDocumentEntity => makeEntityDocument({
    ID: CANON_DOC_ID,
    Entity: ENTITY_NAME,
    Name: 'Contacts Canon',
    Status: 'Active',
    VectorIndexID: null,
    VectorDatabaseID: null,
    __mj_CreatedAt: new Date('2026-01-01T00:00:00Z'),
});

const SEARCH_DOC = (): MJEntityDocumentEntity => makeEntityDocument({
    ID: SEARCH_DOC_ID,
    Entity: ENTITY_NAME,
    Name: 'Contacts Search',
    Status: 'Active',
    VectorIndexID: VECTOR_INDEX_ID,
    VectorDatabaseID: VECTOR_DB_ID,
    __mj_CreatedAt: new Date('2026-02-01T00:00:00Z'),
});

let restoreEngine: (() => void) | null = null;

function seedKnowledgeHubEngine(entityDocuments: MJEntityDocumentEntity[]): void {
    const engine = KnowledgeHubMetadataEngine.Instance;
    const prevDocs = Reflect.get(engine, '_entityDocuments');
    const prevContentTypes = Reflect.get(engine, '_contentTypes');
    const prevFileTypes = Reflect.get(engine, '_contentFileTypes');
    const idIndexes = Reflect.get(engine, '_idIndexes');

    Reflect.set(engine, '_entityDocuments', entityDocuments);
    Reflect.set(engine, '_contentTypes', [makeContentType()]);
    Reflect.set(engine, '_contentFileTypes', [makeContentFileType()]);
    if (idIndexes instanceof Map) idIndexes.clear();

    restoreEngine = () => {
        Reflect.set(engine, '_entityDocuments', prevDocs);
        Reflect.set(engine, '_contentTypes', prevContentTypes);
        Reflect.set(engine, '_contentFileTypes', prevFileTypes);
        if (idIndexes instanceof Map) idIndexes.clear();
    };
}

function stubNotifications(): void {
    const notifications: MJNotificationService = Object.create(MJNotificationService.prototype);
    notifications.CreateSimpleNotification = vi.fn();
    vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue(notifications);
}

function buildProvider(record: MJContentSourceEntity): IMetadataProvider {
    const provider = CreateFakeProvider({
        entities: [{ ID: ENTITY_ID, Name: ENTITY_NAME }],
    });
    Object.assign(provider, {
        GetEntityObject: vi.fn().mockResolvedValue(record),
    });
    return provider;
}

const flush = () => new Promise<void>(resolve => setTimeout(resolve, 0));

function renderWizard(opts: {
    documents: MJEntityDocumentEntity[];
    step: ClassifySetupWizardComponent['CurrentStep'];
    explicitDocID?: string;
}) {
    stubNotifications();
    seedKnowledgeHubEngine(opts.documents);
    const recorded = makeFakeContentSource();
    const provider = buildProvider(recorded.Entity);

    const fixture = RenderComponentFixture(ClassifySetupWizardComponent, {
        declarations: [ClassifySetupWizardComponent],
        imports: [
            CommonModule,
            FormsModule,
            MJButtonDirective,
            MJDialogComponent,
            MJDialogActionsComponent,
            MJSwitchComponent,
            StubSeedTaxonomyComponent,
        ],
        inputs: { Provider: provider },
        setup: (instance) => {
            instance.Visible = true;
            instance.CurrentStep = opts.step;
            instance.SourceName = 'Contacts Source';
            instance.SourceTypeOptions = [{ ID: SOURCE_TYPE_ENTITY_ID, Name: 'Entity' }];
            instance.SourceTypeID = SOURCE_TYPE_ENTITY_ID;
            instance.EntityOptions = [{ ID: ENTITY_ID, Name: ENTITY_NAME }];
            instance.EntityID = ENTITY_ID;
            instance.EntityDocID = opts.explicitDocID ?? '';
        },
    });

    return { fixture, recorded };
}

function findButtonByText(fixture: ReturnType<typeof renderWizard>['fixture'], label: string): HTMLButtonElement {
    const btn = QueryAll(fixture, 'button').find(b => b.textContent?.includes(label)) as HTMLButtonElement | undefined;
    expect(btn).toBeDefined();
    return btn!;
}

describe('ClassifySetupWizardComponent default entity document (DOM)', () => {
    afterEach(() => {
        restoreEngine?.();
        restoreEngine = null;
        vi.restoreAllMocks();
    });

    it('renders and saves the preferred (vector-indexed) document instead of the first cached document on Finish', async () => {
        // Put the non-indexed Canon doc FIRST (and older) so picking docs[0] selects the wrong document.
        const { fixture, recorded } = renderWizard({
            documents: [CANON_DOC(), SEARCH_DOC()],
            step: 'review',
        });
        const createdEvents = Capture(fixture.componentInstance.Created);

        const reviewText = Query(fixture, '.wiz-review')?.textContent ?? '';
        expect(reviewText).toContain('Contacts Search');
        expect(reviewText).not.toContain('Contacts Canon');

        findButtonByText(fixture, 'Create source').click();
        await flush();

        expect(recorded.SaveSpy).toHaveBeenCalledTimes(1);
        expect(recorded.Entity.EntityDocumentID).toBe(SEARCH_DOC_ID);
        expect(createdEvents).toEqual([{ SourceID: CREATED_SOURCE_ID }]);
    });

    it('persists the preferred document when advancing from the entity step into taxonomy via Next', async () => {
        const { fixture, recorded } = renderWizard({
            documents: [CANON_DOC(), SEARCH_DOC()],
            step: 'entity',
        });

        findButtonByText(fixture, 'Next').click();
        await flush();

        expect(recorded.SaveSpy).toHaveBeenCalledTimes(1);
        expect(recorded.Entity.EntityDocumentID).toBe(SEARCH_DOC_ID);
        expect(fixture.componentInstance.CurrentStep).toBe('taxonomy');
        expect(fixture.componentInstance.PendingSourceID).toBe(CREATED_SOURCE_ID);
    });

    it('picks the preferred document regardless of cache order', async () => {
        const { fixture, recorded } = renderWizard({
            documents: [SEARCH_DOC(), CANON_DOC()],
            step: 'review',
        });

        findButtonByText(fixture, 'Create source').click();
        await flush();

        expect(recorded.SaveSpy).toHaveBeenCalledTimes(1);
        expect(recorded.Entity.EntityDocumentID).toBe(SEARCH_DOC_ID);
    });

    it('preserves an explicit EntityDocID choice on review and Finish', async () => {
        const { fixture, recorded } = renderWizard({
            documents: [CANON_DOC(), SEARCH_DOC()],
            step: 'review',
            explicitDocID: CANON_DOC_ID,
        });

        const reviewText = Query(fixture, '.wiz-review')?.textContent ?? '';
        expect(reviewText).toContain('Contacts Canon');

        findButtonByText(fixture, 'Create source').click();
        await flush();

        expect(recorded.SaveSpy).toHaveBeenCalledTimes(1);
        expect(recorded.Entity.EntityDocumentID).toBe(CANON_DOC_ID);
    });

    it('shows a dash and stores null when the selected entity has no active documents', async () => {
        const { fixture, recorded } = renderWizard({
            documents: [],
            step: 'review',
        });

        const rows = QueryAll(fixture, '.wiz-review-row');
        const docRow = rows.find(r => r.textContent?.includes('Entity document'));
        expect(docRow?.querySelector('strong')?.textContent?.trim()).toBe('—');

        findButtonByText(fixture, 'Create source').click();
        await flush();

        expect(recorded.SaveSpy).toHaveBeenCalledTimes(1);
        expect(recorded.Entity.EntityDocumentID).toBeNull();
    });
});
