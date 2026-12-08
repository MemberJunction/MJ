import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ClassifyRowLevelSecurityFilterForPlatform } from '../rlsFilterClassifier';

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

const APPLICATION_SETTING_SCHEMA = {
    SchemaName: '__mj',
    BaseTable: 'ApplicationSetting',
    BaseView: 'vwApplicationSettings',
    BaseTableColumns: ['ID', 'ApplicationID', 'Name', 'Value', 'Comments', '__mj_CreatedAt', '__mj_UpdatedAt'],
    ViewOnlyColumns: ['Application'],
};

describe('Slice 10 Canon Application Settings RLS filter classification', () => {
    const records = JSON.parse(readFileSync(FILTER_PATH, 'utf8')) as RlsFilterMetadataRecord[];

    it('parses cleanly on both SQL Server and PostgreSQL without syntax diagnostics or forbidden functions', () => {
        expect(records).toHaveLength(1);
        const filter = records[0];
        const variants = JSON.parse(filter.fields.PlatformVariants) as {
            FilterText: { postgresql?: string };
        };
        const pgSql = variants.FilterText.postgresql;
        expect(pgSql, 'PostgreSQL PlatformVariants.FilterText.postgresql must be defined').toBeTruthy();

        const sqlResult = ClassifyRowLevelSecurityFilterForPlatform(
            filter.fields.FilterText,
            'sqlserver',
            APPLICATION_SETTING_SCHEMA,
        );
        const pgResult = ClassifyRowLevelSecurityFilterForPlatform(
            pgSql!,
            'postgresql',
            APPLICATION_SETTING_SCHEMA,
        );

        expect(sqlResult.Reasons.filter((r) => r.includes('could not be parsed') || r.includes('forbidden'))).toEqual([]);
        expect(pgResult.Reasons.filter((r) => r.includes('could not be parsed') || r.includes('forbidden'))).toEqual([]);
        expect(sqlResult.Tokens).toEqual(['UserID']);
        expect(pgResult.Tokens).toEqual(['UserID']);
    });
});
