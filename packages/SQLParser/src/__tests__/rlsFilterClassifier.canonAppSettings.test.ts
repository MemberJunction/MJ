import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ClassifyRowLevelSecurityFilterForPlatform, type RLSFilterCatalog, type RLSFilterEntitySchema } from '../rlsFilterClassifier';

interface RlsFilterMetadataRecord {
    readonly fields: {
        readonly Name: string;
        readonly Description: string;
        readonly FilterText: string;
        readonly PlatformVariants: string;
    };
    readonly primaryKey: {
        readonly ID: string;
    };
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../..');
const FILTER_PATH = path.join(
    REPO_ROOT,
    'metadata/row-level-security-filters/.canon-application-settings-rls-filters.json',
);

const APPLICATION_SETTING_SCHEMA: RLSFilterEntitySchema = {
    EntityName: 'MJ: Application Settings',
    SchemaName: '__mj',
    BaseTable: 'ApplicationSetting',
    BaseView: 'vwApplicationSettings',
    BaseTableColumns: ['ID', 'ApplicationID', 'Name', 'Value', 'Comments', '__mj_CreatedAt', '__mj_UpdatedAt'],
    ViewOnlyColumns: ['Application'],
    ColumnTypes: {
        id: 'uuid',
        applicationid: 'uuid',
        name: 'text',
        value: 'text',
        comments: 'text',
    },
};

const FILTER_CATALOG: RLSFilterCatalog = {
    DefaultSchema: '__mj',
    Entities: [
        APPLICATION_SETTING_SCHEMA,
        {
            EntityName: 'MJ: Users',
            SchemaName: '__mj',
            BaseTable: 'User',
            BaseView: 'vwUsers',
            BaseTableColumns: ['ID', 'Name', 'Type', 'IsActive', 'Email'],
            ViewOnlyColumns: [],
            ColumnTypes: { id: 'uuid', name: 'text', type: 'text', isactive: 'boolean', email: 'text' },
        },
        {
            EntityName: 'MJ: User Roles',
            SchemaName: '__mj',
            BaseTable: 'UserRole',
            BaseView: 'vwUserRoles',
            BaseTableColumns: ['ID', 'UserID', 'RoleID'],
            ViewOnlyColumns: ['User', 'Role'],
            ColumnTypes: { id: 'uuid', userid: 'uuid', roleid: 'uuid' },
        },
        {
            EntityName: 'MJ: Roles',
            SchemaName: '__mj',
            BaseTable: 'Role',
            BaseView: 'vwRoles',
            BaseTableColumns: ['ID', 'Name', 'Description'],
            ViewOnlyColumns: [],
            ColumnTypes: { id: 'uuid', name: 'text', description: 'text' },
        },
    ],
};

describe('Slice 10 Canon Application Settings RLS filter classification', () => {
    const records = JSON.parse(readFileSync(FILTER_PATH, 'utf8')) as RlsFilterMetadataRecord[];

    it('classifies as Native on both SQL Server and PostgreSQL without syntax diagnostics or forbidden functions', () => {
        expect(records).toHaveLength(1);
        const filter = records[0];
        const variants = JSON.parse(filter.fields.PlatformVariants) as {
            FilterText: { postgresql?: string };
        };
        const pgSql = variants.FilterText.postgresql;
        expect(pgSql, 'PostgreSQL PlatformVariants.FilterText.postgresql must be defined').toBeTruthy();
        expect(pgSql).toContain("E' \\t\\n\\r\\f\\x0b\\u00a0'");

        const sqlResult = ClassifyRowLevelSecurityFilterForPlatform(
            filter.fields.FilterText,
            'sqlserver',
            APPLICATION_SETTING_SCHEMA,
            FILTER_CATALOG,
        );
        const pgResult = ClassifyRowLevelSecurityFilterForPlatform(
            pgSql!,
            'postgresql',
            APPLICATION_SETTING_SCHEMA,
            FILTER_CATALOG,
        );

        expect(sqlResult.Layer, `SQL Server classification reasons: ${sqlResult.Reasons.join('; ')}`).toBe('Native');
        expect(pgResult.Layer, `PostgreSQL classification reasons: ${pgResult.Reasons.join('; ')}`).toBe('Native');
        expect(sqlResult.Reasons.filter((r) => r.includes('could not be parsed') || r.includes('forbidden'))).toEqual([]);
        expect(pgResult.Reasons.filter((r) => r.includes('could not be parsed') || r.includes('forbidden'))).toEqual([]);
        expect(sqlResult.Tokens).toEqual(['UserID']);
        expect(pgResult.Tokens).toEqual(['UserID']);
    });
});
