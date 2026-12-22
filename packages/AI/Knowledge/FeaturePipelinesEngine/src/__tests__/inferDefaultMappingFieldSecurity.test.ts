/**
 * A record process runs as a system identity, so its default prompt mapping sees every field, and
 * what the model writes back lands in fields other users read. The default mapping must therefore
 * leave out any field that field-level security restricts for any role, as the index-time rule does
 * for embeddings. An explicit field list or input mapping is the administrator's choice and is kept.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { EntityInfo, FieldPermissionAccess, type IMetadataProvider } from '@memberjunction/core';
import type { DataFeatureSpec } from '@memberjunction/feature-pipelines';
import type { RecordProcessorContext, RecordRef } from '@memberjunction/record-set-processor-base';
import type { MJEntityDocumentEntity } from '@memberjunction/core-entities';
import { EntityDocumentCache, EntityDocumentTemplateParser } from '@memberjunction/entity-documents';
import { InferProcessor } from '../processors/InferProcessor';

const HR_ROLE = 'A0000000-0000-0000-0000-000000000001';
const STAFF_ROLE = 'A0000000-0000-0000-0000-000000000002';
const ENTITY_ID = 'E-Employees';

const EMPLOYEES = new EntityInfo({
    ID: ENTITY_ID, Name: 'Employees', SchemaName: 'dbo', BaseTable: 'Employee', BaseView: 'vwEmployees', EnableFieldLevelSecurity: true,
    Permissions: [HR_ROLE, STAFF_ROLE].map((RoleID) => ({ EntityID: ENTITY_ID, RoleID, CanRead: true })),
    Fields: [['ID', [HR_ROLE, STAFF_ROLE]], ['Title', [HR_ROLE, STAFF_ROLE]], ['Salary', [HR_ROLE]]].map(([name, roles], i) => ({
        ID: `F-${name}`, EntityID: ENTITY_ID, Sequence: i + 1, Name: name, Entity: 'Employees', Type: 'nvarchar', IsPrimaryKey: name === 'ID',
        EntityFieldPermissions: (roles as string[]).map((RoleID) => ({
            ID: `P-${name}-${RoleID}`, EntityFieldID: `F-${name}`, RoleID, ReadAccess: FieldPermissionAccess.Allow, UpdateAccess: 'No Access', CreateAccess: 'No Access',
        })),
    })),
});

class PromptDataProbe extends InferProcessor {
    public PromptData(record: RecordRef, ctx: RecordProcessorContext): Promise<Record<string, unknown>> {
        return this.buildPromptData(record, ctx);
    }
}

const provider = { EntityByID: (id: string) => (id === ENTITY_ID ? EMPLOYEES : null) } as Pick<IMetadataProvider, 'EntityByID'>;
const context = { Provider: provider, EntityID: ENTITY_ID } as unknown as RecordProcessorContext;
const record: RecordRef = { EntityID: ENTITY_ID, RecordID: 'e1', Record: { ID: 'e1', Title: 'Engineer', Salary: 250000 } };

describe('InferProcessor default mapping: field-level security', () => {
    it('leaves a field restricted for any role out of the default prompt data', async () => {
        const data = await new PromptDataProbe('prompt-1', undefined, undefined, null).PromptData(record, context);

        expect(data).toEqual({ record: { ID: 'e1', Title: 'Engineer' } });
    });

    it('keeps a restricted field an explicit Context.Fields list names', async () => {
        const spec = { Context: { Fields: ['Title', 'Salary'] } } as DataFeatureSpec;
        const data = await new PromptDataProbe('prompt-1', undefined, spec, null).PromptData(record, context);

        expect(data).toEqual({ record: { ID: 'e1', Title: 'Engineer', Salary: 250000 } });
    });
});

/** Captures the record values the context document is rendered from. */
class ContextDocumentProbe extends PromptDataProbe {
    public RenderedFrom: Record<string, unknown> | null = null;

    protected override CreateContextDocumentParser(): EntityDocumentTemplateParser {
        const probe = this;
        return {
            resolveDocumentTemplateText: async () => 'Title ${Title} Pay ${Salary}',
            Parse: async (_template: string, _entityID: string, values: Record<string, unknown>) => {
                probe.RenderedFrom = values;
                return 'rendered';
            },
        } as unknown as EntityDocumentTemplateParser;
    }
}

describe('InferProcessor context document: field-level security on the record\'s own fields', () => {
    const spec = { Context: { EntityDocumentID: 'doc-1' } } as DataFeatureSpec;

    function stubDocumentCache(): void {
        vi.spyOn(EntityDocumentCache.Instance, 'Refresh').mockResolvedValue(undefined);
        vi.spyOn(EntityDocumentCache.Instance, 'GetDocument').mockReturnValue({ ID: 'doc-1' } as unknown as MJEntityDocumentEntity);
    }

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('renders the document without a field restricted for any role', async () => {
        stubDocumentCache();
        const processor = new ContextDocumentProbe('prompt-1', undefined, spec, null);

        const data = await processor.PromptData(record, context);

        expect(data.context).toBe('rendered');
        expect(processor.RenderedFrom).toEqual({ ID: 'e1', Title: 'Engineer' });
    });

    it('renders the document without a field the run user is denied', async () => {
        stubDocumentCache();
        vi.spyOn(EMPLOYEES, 'GetDeniedReadFields').mockReturnValue(new Set(['title']));
        const runUser = { ID: 'run-user' } as unknown as RecordProcessorContext['ContextUser'];
        const processor = new ContextDocumentProbe('prompt-1', undefined, spec, null);

        await processor.PromptData(record, { ...context, ContextUser: runUser } as RecordProcessorContext);

        expect(processor.RenderedFrom).toEqual({ ID: 'e1' });
    });
});

describe('InferProcessor context document: withheld record-name template columns', () => {
    const TEMPLATE_ENTITY_ID = 'E-EntityActions';
    /**
     * A template entity with no field security of its own: its `RecordName` column is withheld from
     * the run user, as a real template entity reports it for a user denied a value the template
     * reaches. Only the effective denied set names the column.
     */
    function entityActions(withhold: boolean): EntityInfo {
        const info = new EntityInfo({
            ID: TEMPLATE_ENTITY_ID, Name: 'Entity Actions', SchemaName: '__mj', BaseTable: 'EntityAction', BaseView: 'vwEntityActions',
            Fields: ['ID', 'Label', 'RecordName'].map((name, i) => ({
                ID: `FT-${name}`, EntityID: TEMPLATE_ENTITY_ID, Sequence: i + 1, Name: name, Entity: 'Entity Actions', Type: 'nvarchar',
                IsPrimaryKey: name === 'ID', IsVirtual: name === 'RecordName',
            })),
        });
        if (withhold) {
            Object.defineProperty(info, 'HasRecordNameWithheldFieldsSurface', { get: () => true, configurable: true });
            info.GetRecordNameWithheldFields = () => new Set(['recordname']);
        }
        return info;
    }
    const spec = { Context: { EntityDocumentID: 'doc-1', Fields: ['Label', 'RecordName'] } } as DataFeatureSpec;
    const templateRecord: RecordRef = { EntityID: TEMPLATE_ENTITY_ID, RecordID: 'ea1', Record: { ID: 'ea1', Label: 'shown', RecordName: 'Secret Action Name' } };
    const runUser = { ID: 'run-user' } as unknown as RecordProcessorContext['ContextUser'];

    async function renderedFrom(info: EntityInfo): Promise<Record<string, unknown> | null> {
        vi.spyOn(EntityDocumentCache.Instance, 'Refresh').mockResolvedValue(undefined);
        vi.spyOn(EntityDocumentCache.Instance, 'GetDocument').mockReturnValue({ ID: 'doc-1' } as unknown as MJEntityDocumentEntity);
        const templateProvider = { EntityByID: (id: string) => (id === TEMPLATE_ENTITY_ID ? info : null) } as Pick<IMetadataProvider, 'EntityByID'>;
        const ctx = { Provider: templateProvider, EntityID: TEMPLATE_ENTITY_ID, ContextUser: runUser } as unknown as RecordProcessorContext;
        const processor = new ContextDocumentProbe('prompt-1', undefined, spec, null);
        await processor.PromptData(templateRecord, ctx);
        return processor.RenderedFrom;
    }

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('renders the document without a template column withheld from the run user, even when Context.Fields names it', async () => {
        const withheld = entityActions(true);
        expect(withheld.FieldLevelSecurityApplies).toBe(false);
        expect(await renderedFrom(withheld)).not.toHaveProperty('RecordName');
        expect(await renderedFrom(entityActions(false))).toHaveProperty('RecordName', 'Secret Action Name');
    });
});
