import { describe, it, expect } from 'vitest';
import { EntityFieldInfo, EntityInfo, GeneratedFormSectionType } from '@memberjunction/core';
import { AngularClientGeneratorBase, AngularFormSectionInfo } from '../Angular/angular-codegen';

/**
 * A field alone in its form section hides its label, because the panel title names it. The
 * record-name template column has no Category, so it lands alone in the generic "Details" panel;
 * hiding its label there left a bare, unexplained value on every adopter's form.
 */
class TestableAngularGenerator extends AngularClientGeneratorBase {
    public SectionHTML(entity: EntityInfo, section: AngularFormSectionInfo): string {
        return this.generateSectionHTMLForAngular(entity, section);
    }
}

const ENTITY_ID = 'E1';

function field(name: string, sequence: number, extra?: Record<string, unknown>): EntityFieldInfo {
    return new EntityFieldInfo({
        ID: `F-${name}`,
        EntityID: ENTITY_ID,
        Name: name,
        DisplayName: name,
        Type: 'nvarchar',
        Length: 200,
        Sequence: sequence,
        AllowsNull: true,
        IncludeInGeneratedForm: true,
        GeneratedFormSection: 'Details',
        Status: 'Active',
        ...extra,
    });
}

function buildEntity(fields: EntityFieldInfo[], recordNameTemplate: string | null): EntityInfo {
    const entity = new EntityInfo({
        ID: ENTITY_ID, Name: 'Widget Links', BaseTable: 'WidgetLink', BaseView: 'vwWidgetLinks',
        SchemaName: '__mj', Status: 'Active', RecordNameTemplate: recordNameTemplate,
    });
    Object.defineProperty(entity, 'Fields', { value: fields, configurable: true });
    return entity;
}

function detailsSection(): AngularFormSectionInfo {
    const section = new AngularFormSectionInfo();
    section.Type = GeneratedFormSectionType.Details;
    section.Name = 'Details';
    return section;
}

function showLabelFor(html: string, fieldName: string): string | undefined {
    const block = html.split('<mj-form-field').find((b) => b.includes(`FieldName="${fieldName}"`));
    return block?.match(/\[ShowLabel\]="(true|false)"/)?.[1];
}

describe('AngularClientGeneratorBase — record-name template column label', () => {
    it('shows the label on a template column that is alone in its section', () => {
        const entity = buildEntity([field('RecordName', 1, { IsVirtual: true, ReadOnly: true })], '{Code}');
        const html = new TestableAngularGenerator().SectionHTML(entity, detailsSection());
        expect(showLabelFor(html, 'RecordName')).toBe('true');
    });

    it('still hides the label of any other field alone in its section', () => {
        const entity = buildEntity([field('Notes', 1)], '{Code}');
        const html = new TestableAngularGenerator().SectionHTML(entity, detailsSection());
        expect(showLabelFor(html, 'Notes')).toBe('false');
    });

    it('hides the label of a virtual RecordName field when the entity has no template', () => {
        const entity = buildEntity([field('RecordName', 1, { IsVirtual: true, ReadOnly: true })], null);
        const html = new TestableAngularGenerator().SectionHTML(entity, detailsSection());
        expect(showLabelFor(html, 'RecordName')).toBe('false');
    });

    it('uses RecordName_Virtual when the entity owns a physical RecordName column', () => {
        const entity = buildEntity([
            field('RecordName', 1, { GeneratedFormSection: 'Category', Category: 'Main' }),
            field('RecordName_Virtual', 2, { IsVirtual: true, ReadOnly: true }),
        ], '{Code}');
        const section = detailsSection();
        const html = new TestableAngularGenerator().SectionHTML(entity, section);
        expect((section.Fields ?? []).map((f) => f.Name)).toEqual(['RecordName_Virtual']);
        expect(showLabelFor(html, 'RecordName_Virtual')).toBe('true');
    });
});
