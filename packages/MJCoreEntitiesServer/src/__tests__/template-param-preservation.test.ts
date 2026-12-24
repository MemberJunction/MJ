import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import nunjucks from 'nunjucks';
import { describe, it, expect } from 'vitest';
import { ApplyExtractedTemplateParamUpdates } from '../custom/MJTemplateContentEntityServer.server';
import { ParseTemplateParameters } from '../custom/template-extraction/parser';
import type { MergedTemplateParameter } from '../custom/template-extraction/types';

const REPO_ROOT = resolve(__dirname, '../../../..');
const USER_VIEWS_TEMPLATE_PATH = resolve(REPO_ROOT, 'metadata/entity-documents/templates/mj-user-views-search.njk');
const QUERIES_TEMPLATE_PATH = resolve(REPO_ROOT, 'metadata/entity-documents/templates/mj-queries-search.njk');
const QUERIES_TEMPLATE_METADATA_PATH = resolve(REPO_ROOT, 'metadata/templates/.queries-search-template.json');

describe('ApplyExtractedTemplateParamUpdates', () => {
    it('preserves Entity param type and curated description when AST extraction infers Array', () => {
        const existingParam = {
            Type: 'Entity' as const,
            IsRequired: false,
            DefaultValue: null,
            Description: 'Query fields belonging to this query, used to index field names and descriptions for search.',
        };
        const extracted: MergedTemplateParameter = {
            name: 'QueryFields',
            type: 'Array',
            isRequired: false,
            defaultValue: null,
            description: "Template array parameter 'QueryFields'",
            isSystemVariable: false,
        };

        const changed = ApplyExtractedTemplateParamUpdates(existingParam, extracted);

        expect(changed).toBe(false);
        expect(existingParam.Type).toBe('Entity');
        expect(existingParam.Description).toBe(
            'Query fields belonging to this query, used to index field names and descriptions for search.'
        );
    });

    it('preserves Record param type and curated description when AST extraction infers Object', () => {
        const existingParam = {
            Type: 'Record' as const,
            IsRequired: true,
            DefaultValue: null,
            Description: 'Primary entity record bound to this document.',
        };
        const extracted: MergedTemplateParameter = {
            name: 'Entity',
            type: 'Object',
            isRequired: true,
            defaultValue: null,
            description: "Template object parameter 'Entity'",
            isSystemVariable: false,
        };

        const changed = ApplyExtractedTemplateParamUpdates(existingParam, extracted);

        expect(changed).toBe(false);
        expect(existingParam.Type).toBe('Record');
        expect(existingParam.Description).toBe('Primary entity record bound to this document.');
    });

    it('updates IsRequired and DefaultValue on Entity params without changing Type', () => {
        const existingParam = {
            Type: 'Entity' as const,
            IsRequired: true,
            DefaultValue: null as string | null,
            Description: 'Curated description',
        };
        const extracted: MergedTemplateParameter = {
            name: 'QueryFields',
            type: 'Array',
            isRequired: false,
            defaultValue: '[]',
            description: "Template array parameter 'QueryFields'",
            isSystemVariable: false,
        };

        const changed = ApplyExtractedTemplateParamUpdates(existingParam, extracted);

        expect(changed).toBe(true);
        expect(existingParam.Type).toBe('Entity');
        expect(existingParam.IsRequired).toBe(false);
        expect(existingParam.DefaultValue).toBe('[]');
        expect(existingParam.Description).toBe('Curated description');
    });

    it('fills Description on an Entity param when existing Description is empty', () => {
        const existingParam = {
            Type: 'Entity' as const,
            IsRequired: false,
            DefaultValue: null,
            Description: null as string | null,
        };
        const extracted: MergedTemplateParameter = {
            name: 'QueryFields',
            type: 'Array',
            isRequired: false,
            defaultValue: null,
            description: 'Related query field rows',
            isSystemVariable: false,
        };

        const changed = ApplyExtractedTemplateParamUpdates(existingParam, extracted);

        expect(changed).toBe(true);
        expect(existingParam.Type).toBe('Entity');
        expect(existingParam.Description).toBe('Related query field rows');
    });

    it('still updates Type and Description for non-entity params (Scalar/Array/Object)', () => {
        const existingParam = {
            Type: 'Scalar' as const,
            IsRequired: true,
            DefaultValue: null,
            Description: 'Old description',
        };
        const extracted: MergedTemplateParameter = {
            name: 'Items',
            type: 'Array',
            isRequired: false,
            defaultValue: null,
            description: 'List of items',
            isSystemVariable: false,
        };

        const changed = ApplyExtractedTemplateParamUpdates(existingParam, extracted);

        expect(changed).toBe(true);
        expect(existingParam.Type).toBe('Array');
        expect(existingParam.IsRequired).toBe(false);
        expect(existingParam.Description).toBe('List of items');
    });
});

describe('Entity Document Search Templates', () => {
    const env = new nunjucks.Environment(null, { autoescape: false });

    it('renders mj-user-views-search.njk with Category and ViewType names from a realistic UserView record', () => {
        const template = readFileSync(USER_VIEWS_TEMPLATE_PATH, 'utf8');
        const userViewRecord = {
            Name: 'Active Enterprise Accounts',
            Entity: 'Accounts',
            Category: 'Executive Dashboards',
            ViewType: 'Gantt',
            Description: 'Tracks renewal schedules across enterprise accounts.',
            SmartFilterPrompt: 'Status is Active and Segment is Enterprise',
            GridState: 'Name, Owner, RenewalDate',
        };

        const rendered = env.renderString(template, userViewRecord);

        expect(rendered).toContain('User View: Active Enterprise Accounts');
        expect(rendered).toContain('(Entity: Accounts)');
        expect(rendered).toContain('Category: Executive Dashboards');
        expect(rendered).toContain('View Type: Gantt');
        expect(rendered).toContain('Tracks renewal schedules across enterprise accounts.');
        expect(rendered).toContain('Filter: Status is Active and Segment is Enterprise');
        expect(rendered).toContain('Columns: Name, Owner, RenewalDate');
    });

    it('omits Category and View Type segments when those nullable names are null', () => {
        const template = readFileSync(USER_VIEWS_TEMPLATE_PATH, 'utf8');
        const rendered = env.renderString(template, {
            Name: 'Uncategorized Contacts',
            Entity: 'Contacts',
            Category: null,
            ViewType: null,
            Description: null,
            SmartFilterPrompt: null,
            GridState: null,
        });

        expect(rendered).toContain('User View: Uncategorized Contacts (Entity: Contacts)');
        expect(rendered).not.toContain('Category:');
        expect(rendered).not.toContain('View Type:');
    });

    it('declares QueryFields as an Entity param in metadata and survives parser re-extraction', () => {
        const template = readFileSync(QUERIES_TEMPLATE_PATH, 'utf8');
        const metadataJson = JSON.parse(readFileSync(QUERIES_TEMPLATE_METADATA_PATH, 'utf8')) as {
            primaryKey: { ID: string };
            relatedEntities: {
                'MJ: Template Params': Array<{
                    fields: {
                        Name: string;
                        Type: 'Entity';
                        EntityID: string;
                        LinkedParameterField: string;
                        IsRequired: boolean;
                        Description: string;
                    };
                }>;
            };
        };

        expect(metadataJson.primaryKey.ID).toBe('AD776974-8C0A-4304-9400-0E4571C44607');
        const queryFieldsMeta = metadataJson.relatedEntities['MJ: Template Params'].find(
            (p) => p.fields.Name === 'QueryFields'
        );
        expect(queryFieldsMeta).toBeDefined();
        expect(queryFieldsMeta?.fields.Type).toBe('Entity');
        expect(queryFieldsMeta?.fields.EntityID).toBe('@lookup:MJ: Entities.Name=MJ: Query Fields');
        expect(queryFieldsMeta?.fields.LinkedParameterField).toBe('QueryID');

        // Confirm the parser still extracts QueryFields as Array from the {% for %} loop
        const parsed = ParseTemplateParameters(template);
        const extracted = parsed.parameters.find((p) => p.name === 'QueryFields');
        expect(extracted?.type).toBe('Array');

        // Confirm re-extraction preserves the Entity binding
        const existingParam = {
            Type: queryFieldsMeta!.fields.Type,
            IsRequired: queryFieldsMeta!.fields.IsRequired,
            DefaultValue: null as string | null,
            Description: queryFieldsMeta!.fields.Description,
        };
        const changed = ApplyExtractedTemplateParamUpdates(existingParam, {
            name: extracted!.name,
            type: extracted!.type,
            isRequired: extracted!.isRequired,
            defaultValue: extracted!.DefaultValue,
            description: "Template array parameter 'QueryFields'",
            isSystemVariable: extracted!.IsSystemVariable,
        });
        expect(changed).toBe(false);
        expect(existingParam.Type).toBe('Entity');
    });

    it('renders mj-queries-search.njk with Category, ViewType, DisplayState, and QueryFields names/descriptions', () => {
        const template = readFileSync(QUERIES_TEMPLATE_PATH, 'utf8');
        const rendered = env.renderString(template, {
            Name: 'Quarterly Pipeline by Stage',
            Category: 'Revenue Ops',
            ViewType: 'Hierarchy',
            UserQuestion: 'What is our open pipeline grouped by stage?',
            Description: 'Aggregates open opportunities by stage and owner.',
            DisplayState: '{"enabledViewTypeIds":["hierarchy"]}',
            QueryFields: [
                { Name: 'StageName', Description: 'Sales pipeline stage' },
                { Name: 'TotalAmount', Description: 'Sum of opportunity amount' },
                { Name: 'OpportunityCount', Description: null },
            ],
        });

        expect(rendered).toContain('Quarterly Pipeline by Stage');
        expect(rendered).toContain('Category: Revenue Ops');
        expect(rendered).toContain('View Type: Hierarchy');
        expect(rendered).toContain('DisplayState: {"enabledViewTypeIds":["hierarchy"]}');
        expect(rendered).toContain('Fields: StageName (Sales pipeline stage), TotalAmount (Sum of opportunity amount), OpportunityCount');
    });
});
