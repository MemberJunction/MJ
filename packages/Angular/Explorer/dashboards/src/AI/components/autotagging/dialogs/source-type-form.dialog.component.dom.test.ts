import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output, forwardRef } from '@angular/core';
import { ControlValueAccessor, FormsModule, NG_VALUE_ACCESSOR } from '@angular/forms';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CompositeKey, IMetadataProvider } from '@memberjunction/core';
import {
    KnowledgeHubMetadataEngine,
    MJContentFileTypeEntity,
    MJContentSourceEntity,
    MJContentSourceTypeEntity,
    MJContentTypeEntity,
    MJEntityDocumentEntity,
} from '@memberjunction/core-entities';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { CreateFakeProvider, Query, QueryAll, RenderComponentFixture, Capture } from '@memberjunction/ng-test-utils';
import type { TreeBranchConfig, TreeLeafConfig } from '@memberjunction/ng-trees';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import { ClassifySourceTypeFormDialogComponent } from './source-type-form.dialog.component';

const SOURCE_TYPE_ENTITY_ID = '11111111-1111-1111-1111-111111111111';
const CONTENT_TYPE_ID = '22222222-2222-2222-2222-222222222222';
const CONTENT_FILE_TYPE_ID = '33333333-3333-3333-3333-333333333333';
const ENTITY_ID = '44444444-4444-4444-4444-444444444444';
const ENTITY_NAME = 'MJ: Entities';
const CANON_DOC_ID = '55555555-5555-5555-5555-555555555551';
const SEARCH_DOC_ID = '55555555-5555-5555-5555-555555555552';
const INACTIVE_SEARCH_DOC_ID = '55555555-5555-5555-5555-555555555553';
const VECTOR_INDEX_ID = '66666666-6666-6666-6666-666666666666';
const VECTOR_DB_ID = '77777777-7777-7777-7777-777777777777';

@Component({
    standalone: true,
    selector: 'mj-tree-dropdown',
    template: '',
})
class StubTreeDropdownComponent {
    @Input() BranchConfig: TreeBranchConfig | null = null;
    @Input() LeafConfig: TreeLeafConfig | null = null;
    @Input() SelectionMode = 'single';
    @Input() SelectableTypes = 'leaf';
    @Input() Placeholder = '';
    @Input() Clearable = false;
    @Input() Value: CompositeKey | null = null;
    @Output() ValueChange = new EventEmitter<CompositeKey | CompositeKey[] | null>();
}

@Component({
    standalone: true,
    selector: 'mj-switch',
    template: '',
    providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => StubSwitchComponent), multi: true }],
})
class StubSwitchComponent implements ControlValueAccessor {
    public writeValue(): void {}
    public registerOnChange(): void {}
    public registerOnTouched(): void {}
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

function makeEntitySourceType(): MJContentSourceTypeEntity {
    const st: MJContentSourceTypeEntity = Object.create(MJContentSourceTypeEntity.prototype);
    return defineOwnValues(st, {
        ID: SOURCE_TYPE_ENTITY_ID,
        Name: 'Entity',
        ConfigurationObject: {
            RequiresContentType: false,
            RequiredFields: [
                { Key: 'EntityID', Label: 'Entity', Type: 'entity-picker', Required: true },
                { Key: 'EntityDocumentID', Label: 'Entity Document', Type: 'entity-doc-picker', DependsOnField: 'EntityID', Required: false },
            ],
        },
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
        ID: '88888888-8888-8888-8888-888888888888',
        Name: '',
        ContentSourceTypeID: '',
        ContentTypeID: '',
        ContentFileTypeID: '',
        EntityID: null,
        EntityDocumentID: null,
        URL: '',
        ConfigurationObject: {},
        EmbeddingModelID: null,
        VectorIndexID: null,
        LatestResult: null,
        NewRecord: vi.fn(),
        InnerLoad: vi.fn().mockResolvedValue(true),
        Save: saveSpy,
    });
    return { Entity: entity, SaveSpy: saveSpy };
}

const CANON_DOC = (): MJEntityDocumentEntity => makeEntityDocument({
    ID: CANON_DOC_ID,
    Entity: ENTITY_NAME,
    Name: 'Entities (Canon)',
    Status: 'Active',
    VectorIndexID: null,
    VectorDatabaseID: null,
    __mj_CreatedAt: new Date('2026-01-01T00:00:00Z'),
});

const SEARCH_DOC = (): MJEntityDocumentEntity => makeEntityDocument({
    ID: SEARCH_DOC_ID,
    Entity: ENTITY_NAME,
    Name: 'Entities (Search)',
    Status: 'Active',
    VectorIndexID: VECTOR_INDEX_ID,
    VectorDatabaseID: VECTOR_DB_ID,
    __mj_CreatedAt: new Date('2026-02-01T00:00:00Z'),
});

const INACTIVE_SEARCH_DOC = (): MJEntityDocumentEntity => makeEntityDocument({
    ID: INACTIVE_SEARCH_DOC_ID,
    Entity: ENTITY_NAME,
    Name: 'Entities (Inactive Search)',
    Status: 'Inactive',
    VectorIndexID: VECTOR_INDEX_ID,
    VectorDatabaseID: VECTOR_DB_ID,
    __mj_CreatedAt: new Date('2026-01-15T00:00:00Z'),
});

let restoreEngine: (() => void) | null = null;

function seedKnowledgeHubEngine(entityDocuments: MJEntityDocumentEntity[]): void {
    const engine = KnowledgeHubMetadataEngine.Instance;
    const prevDocs = Reflect.get(engine, '_entityDocuments');
    const prevSourceTypes = Reflect.get(engine, '_contentSourceTypes');
    const prevContentTypes = Reflect.get(engine, '_contentTypes');
    const prevFileTypes = Reflect.get(engine, '_contentFileTypes');
    const idIndexes = Reflect.get(engine, '_idIndexes');

    Reflect.set(engine, '_entityDocuments', entityDocuments);
    Reflect.set(engine, '_contentSourceTypes', [makeEntitySourceType()]);
    Reflect.set(engine, '_contentTypes', [makeContentType()]);
    Reflect.set(engine, '_contentFileTypes', [makeContentFileType()]);
    if (idIndexes instanceof Map) idIndexes.clear();

    restoreEngine = () => {
        Reflect.set(engine, '_entityDocuments', prevDocs);
        Reflect.set(engine, '_contentSourceTypes', prevSourceTypes);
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

function renderEntitySourceForm(opts: {
    documents: MJEntityDocumentEntity[];
    explicitDocID?: string;
}) {
    stubNotifications();
    seedKnowledgeHubEngine(opts.documents);
    const recorded = makeFakeContentSource();
    const provider = buildProvider(recorded.Entity);

    const fixture = RenderComponentFixture(ClassifySourceTypeFormDialogComponent, {
        declarations: [ClassifySourceTypeFormDialogComponent],
        imports: [CommonModule, FormsModule, MJButtonDirective, StubSwitchComponent, StubTreeDropdownComponent],
        inputs: { Provider: provider },
        setup: (instance) => {
            instance.FormMode = 'add-source';
            instance.SourceTypeOptions = [{ ID: SOURCE_TYPE_ENTITY_ID, Name: 'Entity' }];
            instance.FormSourceName = 'Entity Classification Source';
            instance.FormSourceTypeID = SOURCE_TYPE_ENTITY_ID;
            instance.FormSourceSpecificConfig = {
                EntityID: ENTITY_ID,
                ...(opts.explicitDocID ? { EntityDocumentID: opts.explicitDocID } : {}),
            };
        },
    });

    return { fixture, recorded };
}

function clickSaveButton(fixture: ReturnType<typeof renderEntitySourceForm>['fixture']): void {
    const saveButton = QueryAll(fixture, 'button.at-primary-btn').find(
        btn => btn.textContent?.includes('Save')
    ) as HTMLButtonElement | undefined;
    expect(saveButton).toBeDefined();
    saveButton!.click();
}

describe('ClassifySourceTypeFormDialogComponent SaveSource default entity document (DOM)', () => {
    afterEach(() => {
        restoreEngine?.();
        restoreEngine = null;
        vi.restoreAllMocks();
    });

    it('uses the entity preferred (vector-indexed) document instead of the first cached document when none is chosen', async () => {
        // Put the non-indexed Canon doc FIRST (and older) so picking docs[0] selects the wrong document.
        const { fixture, recorded } = renderEntitySourceForm({
            documents: [CANON_DOC(), SEARCH_DOC()],
        });
        const savedEvents = Capture(fixture.componentInstance.Saved);

        expect(Query(fixture, '.at-slide-panel')).not.toBeNull();
        clickSaveButton(fixture);
        await flush();

        expect(recorded.SaveSpy).toHaveBeenCalledTimes(1);
        expect(recorded.Entity.EntityID).toBe(ENTITY_ID);
        expect(recorded.Entity.EntityDocumentID).toBe(SEARCH_DOC_ID);
        expect(savedEvents).toEqual([{ kind: 'source' }]);
    });

    it('picks the preferred document regardless of cache order', async () => {
        const { fixture, recorded } = renderEntitySourceForm({
            documents: [SEARCH_DOC(), CANON_DOC()],
        });

        clickSaveButton(fixture);
        await flush();

        expect(recorded.SaveSpy).toHaveBeenCalledTimes(1);
        expect(recorded.Entity.EntityDocumentID).toBe(SEARCH_DOC_ID);
    });

    it('preserves an explicit EntityDocumentID selection instead of replacing it with the preferred document', async () => {
        const { fixture, recorded } = renderEntitySourceForm({
            documents: [CANON_DOC(), SEARCH_DOC()],
            explicitDocID: CANON_DOC_ID,
        });

        clickSaveButton(fixture);
        await flush();

        expect(recorded.SaveSpy).toHaveBeenCalledTimes(1);
        expect(recorded.Entity.EntityDocumentID).toBe(CANON_DOC_ID);
    });

    it('falls back to an active non-indexed document when the only indexed document is inactive', async () => {
        const { fixture, recorded } = renderEntitySourceForm({
            documents: [INACTIVE_SEARCH_DOC(), CANON_DOC()],
        });

        clickSaveButton(fixture);
        await flush();

        expect(recorded.SaveSpy).toHaveBeenCalledTimes(1);
        expect(recorded.Entity.EntityDocumentID).toBe(CANON_DOC_ID);
    });

    it('stores null EntityDocumentID when the selected entity has no active documents', async () => {
        const { fixture, recorded } = renderEntitySourceForm({
            documents: [],
        });

        clickSaveButton(fixture);
        await flush();

        expect(recorded.SaveSpy).toHaveBeenCalledTimes(1);
        expect(recorded.Entity.EntityDocumentID).toBeNull();
    });
});
