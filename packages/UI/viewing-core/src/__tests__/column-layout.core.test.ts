import { describe, it, expect } from 'vitest';
import { EntityFieldInfo, EntityInfo } from '@memberjunction/core';
import { ColumnLayoutEngine } from '@memberjunction/display-core';
import { EntitySchemaAdapter } from '../schema/entity-schema.adapter.js';
import { ColumnLayoutCore } from '../utils/column-layout.core.js';

function makeField(init: Partial<EntityFieldInfo> & { Name: string }): EntityFieldInfo {
  return new EntityFieldInfo({
    DisplayName: init.Name,
    IsPrimaryKey: false,
    DefaultInView: true,
    TSType: 'string',
    Type: 'nvarchar',
    Length: 200,
    ...init,
  });
}

describe('ColumnLayoutCore', () => {
  describe('GetFieldPriority', () => {
    it('does not demote SQL Server nvarchar(255) (510 bytes) or nvarchar(500) (1000 bytes) to memo priority 90', () => {
      const nvarchar255 = makeField({ Name: 'Department', Type: 'nvarchar', Length: 510 });
      const nvarchar500 = makeField({ Name: 'SummaryLine', Type: 'nvarchar', Length: 1000 });
      const nchar255 = makeField({ Name: 'FixedCode', Type: 'nchar', Length: 510 });

      expect(ColumnLayoutCore.GetFieldPriority(nvarchar255)).toBe(40);
      expect(ColumnLayoutCore.GetFieldPriority(nvarchar500)).toBe(40);
      expect(ColumnLayoutCore.GetFieldPriority(nchar255)).toBe(40);
    });

    it('still demotes true long memos (nvarchar(max), varchar > 500, nvarchar > 1000 bytes) to priority 90', () => {
      const nvarcharMax = makeField({ Name: 'Bio', Type: 'nvarchar', Length: -1, SQLFullType: 'nvarchar(max)' });
      const nvarchar1000Chars = makeField({ Name: 'Notes', Type: 'nvarchar', Length: 2000 });
      const varchar600 = makeField({ Name: 'Comments', Type: 'varchar', Length: 600 });

      expect(ColumnLayoutCore.GetFieldPriority(nvarcharMax)).toBe(90);
      expect(ColumnLayoutCore.GetFieldPriority(nvarchar1000Chars)).toBe(90);
      expect(ColumnLayoutCore.GetFieldPriority(varchar600)).toBe(90);
    });

    it('ranks Email, Tel/Phone, URL/Website, JobTitle, and Organization contact fields ahead of generic text and memos', () => {
      const primaryEmail = makeField({ Name: 'PrimaryEmail', Type: 'nvarchar', Length: 1000, ExtendedType: 'Email' });
      const email = makeField({ Name: 'Email', Type: 'nvarchar', Length: 510, ExtendedType: 'Email' });
      const primaryPhone = makeField({ Name: 'PrimaryPhone', Type: 'nvarchar', Length: 1000, ExtendedType: 'Tel' });
      const website = makeField({ Name: 'Website', Type: 'nvarchar', Length: 2000, ExtendedType: 'URL' });
      const jobTitle = makeField({ Name: 'CurrentJobTitle', Type: 'nvarchar', Length: 510 });
      const orgName = makeField({ Name: 'CurrentOrganizationName', Type: 'nvarchar', Length: 510 });

      expect(ColumnLayoutCore.GetFieldPriority(primaryEmail)).toBeLessThan(40);
      expect(ColumnLayoutCore.GetFieldPriority(email)).toBeLessThan(40);
      expect(ColumnLayoutCore.GetFieldPriority(primaryPhone)).toBeLessThan(40);
      expect(ColumnLayoutCore.GetFieldPriority(website)).toBeLessThan(40);
      expect(ColumnLayoutCore.GetFieldPriority(jobTitle)).toBeLessThan(40);
      expect(ColumnLayoutCore.GetFieldPriority(orgName)).toBeLessThan(40);
    });

    it('does not misclassify unrelated substrings (Hotel, Satellite, EmailDomain) as contact fields', () => {
      const satellite = makeField({ Name: 'SatelliteCode', Type: 'nvarchar', Length: 100 });
      const hotel = makeField({ Name: 'HotelTier', Type: 'nvarchar', Length: 100 });
      const emailDomain = makeField({ Name: 'EmailDomain', Type: 'nvarchar', Length: 510 });
      const orgId = makeField({
        Name: 'CurrentOrganizationID',
        Type: 'uniqueidentifier',
        Length: 16,
        RelatedEntityID: 'C70448F9-9792-41D7-A82C-784B66429D54',
      });

      expect(ColumnLayoutCore.GetFieldPriority(satellite)).toBe(40);
      expect(ColumnLayoutCore.GetFieldPriority(hotel)).toBe(40);
      expect(ColumnLayoutCore.GetFieldPriority(emailDomain)).toBe(40);
      expect(ColumnLayoutCore.GetFieldPriority(orgId)).toBe(60);
    });

    it('always ranks __mj_ system audit columns last (priority 100), including Date columns', () => {
      const createdAt = makeField({ Name: '__mj_CreatedAt', Type: 'datetimeoffset', TSType: 'Date', Length: 10 });
      expect(ColumnLayoutCore.GetFieldPriority(createdAt)).toBe(100);
    });
  });

  describe('SortFieldsByImportance', () => {
    it('orders People default view fields in natural directory order', () => {
      const fields: EntityFieldInfo[] = [
        makeField({ Name: 'Status', Type: 'nvarchar', Length: 100, Sequence: 16 }),
        makeField({ Name: 'PrimaryPhone', Type: 'nvarchar', Length: 1000, ExtendedType: 'Tel', Sequence: 41 }),
        makeField({ Name: 'DisplayName', Type: 'nvarchar', Length: 500, IsNameField: true, Sequence: 20 }),
        makeField({ Name: 'PrimaryEmail', Type: 'nvarchar', Length: 1000, ExtendedType: 'Email', Sequence: 40 }),
        makeField({ Name: 'Title', Type: 'nvarchar', Length: 400, Sequence: 8 }),
        makeField({ Name: 'CurrentOrganizationName', Type: 'nvarchar', Length: 510, Sequence: 43 }),
      ];

      const sortedNames = ColumnLayoutCore.SortFieldsByImportance(fields).map((f) => f.Name);
      expect(sortedNames).toEqual([
        'DisplayName',
        'Title',
        'CurrentOrganizationName',
        'PrimaryEmail',
        'PrimaryPhone',
        'Status',
      ]);
    });

    it('orders Organizations default view fields in natural directory order', () => {
      const fields: EntityFieldInfo[] = [
        makeField({ Name: 'Status', Type: 'nvarchar', Length: 100, Sequence: 13 }),
        makeField({ Name: 'PrimaryAddressCity', Type: 'nvarchar', Length: 200, Sequence: 29 }),
        makeField({ Name: 'PrimaryAddressCountry', Type: 'nvarchar', Length: 200, Sequence: 32 }),
        makeField({ Name: 'Website', Type: 'nvarchar', Length: 2000, ExtendedType: 'URL', Sequence: 6 }),
        makeField({ Name: 'PrimaryPhone', Type: 'nvarchar', Length: 1000, Sequence: 37 }),
        makeField({ Name: 'OrganizationType', Type: 'nvarchar', Length: 200, Sequence: 19 }),
        makeField({ Name: 'Name', Type: 'nvarchar', Length: 510, IsNameField: true, Sequence: 2 }),
      ];

      const sortedNames = ColumnLayoutCore.SortFieldsByImportance(fields).map((f) => f.Name);
      expect(sortedNames).toEqual([
        'Name',
        'OrganizationType',
        'Website',
        'PrimaryPhone',
        'PrimaryAddressCity',
        'PrimaryAddressCountry',
        'Status',
      ]);
    });
  });

  describe('GetDefaultFieldsFallback', () => {
    it('includes nvarchar(255) (510 bytes) and nvarchar(500) (1000 bytes) while excluding long non-unbounded text', () => {
      const entity = new EntityInfo({ ID: 'e-test', Name: 'Test Entity' });
      Object.defineProperty(entity, 'Fields', {
        value: [
          makeField({ Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', Length: 16, DefaultInView: false }),
          makeField({ Name: 'ShortLabel', Type: 'nvarchar', Length: 510, DefaultInView: false }),
          makeField({ Name: 'MediumLabel', Type: 'nvarchar', Length: 1000, DefaultInView: false }),
          makeField({ Name: 'VeryLongText', Type: 'nvarchar', Length: 2000, DefaultInView: false }),
        ],
        configurable: true,
      });

      const names = ColumnLayoutCore.GetDefaultFieldsFallback(entity).map((f) => f.Name);
      expect(names).toEqual(['ShortLabel', 'MediumLabel']);
    });
  });
});

describe('EntitySchemaAdapter + ColumnLayoutEngine integration', () => {
  it('keeps DisplayName (IsNameField) as sole title role when an entity also has a job Title field', () => {
    const entity = new EntityInfo({ ID: 'e-people', Name: 'MJ_BizApps_Common: People' });
    Object.defineProperty(entity, 'Fields', {
      value: [
        makeField({ Name: 'Title', Type: 'nvarchar', Length: 400, Sequence: 8, DefaultInView: true }),
        makeField({ Name: 'Status', Type: 'nvarchar', Length: 100, Sequence: 16, DefaultInView: true }),
        makeField({ Name: 'DisplayName', Type: 'nvarchar', Length: 500, Sequence: 20, IsNameField: true, DefaultInView: true }),
        makeField({ Name: 'PrimaryEmail', Type: 'nvarchar', Length: 1000, Sequence: 40, ExtendedType: 'Email', DefaultInView: true }),
        makeField({ Name: 'PrimaryPhone', Type: 'nvarchar', Length: 1000, Sequence: 41, ExtendedType: 'Tel', DefaultInView: true }),
        makeField({ Name: 'CurrentOrganizationName', Type: 'nvarchar', Length: 510, Sequence: 43, DefaultInView: true }),
      ],
      configurable: true,
    });

    const schema = EntitySchemaAdapter.FromEntity(entity);
    const displayNameField = schema.Fields.find((f) => f.Name === 'DisplayName');
    const titleField = schema.Fields.find((f) => f.Name === 'Title');
    expect(displayNameField?.SemanticRole).toBe('title');
    expect(titleField?.SemanticRole).toBeUndefined();

    const visible = ColumnLayoutEngine.ResolveDefaultVisibleFields(schema.Fields);
    const sorted = ColumnLayoutEngine.SortFieldsByImportance(visible);
    expect(sorted.map((f) => f.Name)).toEqual([
      'DisplayName',
      'Title',
      'CurrentOrganizationName',
      'PrimaryEmail',
      'PrimaryPhone',
      'Status',
    ]);
  });
});
