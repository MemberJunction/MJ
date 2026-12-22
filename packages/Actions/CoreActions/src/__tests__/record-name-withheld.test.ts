/**
 * Record-name template columns (D-11) in the agent data-policy guard and the user-view validators.
 *
 * A record-name template column is withheld from a user who may not read a value the template
 * reaches. The entity here has NO field-level security of its own, so only its effective denied
 * set (`GetEffectiveDeniedReadFields`) names the column, exactly as a real template entity reports
 * it for such a user. Each test fails if its call site reads `GetDeniedReadFields` instead.
 */
import { describe, expect, it } from 'vitest';
import { EntityInfo, UserInfo } from '@memberjunction/core';
import type { RunActionParams } from '@memberjunction/actions-base';
import { AgentDataPolicyGuard } from '../custom/crud/agent-data-policy-guard';
import { CollectDeniedReadFieldNames } from '../custom/views/user-view-validation';

const ENTITY_ID = 'E0000000-0000-0000-0000-0000000000A1';

function entityActions(withhold: boolean): EntityInfo {
    const info = new EntityInfo({
        ID: ENTITY_ID,
        Name: 'Entity Actions',
        SchemaName: '__mj',
        BaseTable: 'EntityAction',
        BaseView: 'vwEntityActions',
        Fields: [
            { ID: 'ea-f1', EntityID: ENTITY_ID, Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'ea-f2', EntityID: ENTITY_ID, Sequence: 2, Name: 'Label', Type: 'nvarchar' },
            { ID: 'ea-f3', EntityID: ENTITY_ID, Sequence: 3, Name: 'RecordName', Type: 'nvarchar', IsVirtual: true },
        ],
    });
    if (withhold) {
        Object.defineProperty(info, 'HasRecordNameWithheldFieldsSurface', { get: () => true, configurable: true });
        info.GetRecordNameWithheldFields = () => new Set(['recordname']);
    }
    return info;
}

const user = new UserInfo(undefined, { ID: 'U-RESTRICTED', Email: 'restricted@example.com', Type: 'User' });

function getRecordsParams(): RunActionParams {
    return { Action: { ID: 'act-get', Name: 'Get Records' }, Params: [], ContextUser: user, Filters: [] } as unknown as RunActionParams;
}

describe('AgentDataPolicyGuard: withheld record-name template columns', () => {
    it('the fixture withholds the column through the effective set only', () => {
        const info = entityActions(true);
        expect(info.FieldLevelSecurityApplies).toBe(false);
        expect(info.GetDeniedReadFields(user).size).toBe(0);
        expect([...info.GetEffectiveDeniedReadFields(user)]).toEqual(['recordname']);
    });

    it('IsFieldReadDeniedForCaller treats a withheld template column as read-denied', () => {
        const ask = (info: EntityInfo) => AgentDataPolicyGuard.IsFieldReadDeniedForCaller({ fieldName: 'RecordName', entityInfo: info, contextUser: user });
        expect(ask(entityActions(false))).toBe(false);
        expect(ask(entityActions(true))).toBe(true);
    });

    it('ScreenGetRecordsClauses refuses an ordinal sort when a template column is withheld', () => {
        const screen = (info: EntityInfo) => AgentDataPolicyGuard.ScreenGetRecordsClauses({
            params: getRecordsParams(),
            entityInfo: info,
            evalState: { Active: false },
            orderBy: '3',
        });
        expect(screen(entityActions(false))).toBeNull();
        const refused = screen(entityActions(true));
        expect(refused?.ResultCode).toBe('PERMISSION_DENIED');
        expect(refused?.Message).toContain('field-masking guard');
    });

    it('ScreenGetRecordsClauses refuses a filter that names a withheld template column', () => {
        const screen = (info: EntityInfo) => AgentDataPolicyGuard.ScreenGetRecordsClauses({
            params: getRecordsParams(),
            entityInfo: info,
            evalState: { Active: false },
            filter: "RecordName LIKE 'S%'",
        });
        expect(screen(entityActions(false))).toBeNull();
        expect(screen(entityActions(true))?.Message).toContain('RecordName');
    });
});

describe('CollectDeniedReadFieldNames: withheld record-name template columns', () => {
    it('includes a withheld template column, so view validation scrubs and refuses it', () => {
        expect(CollectDeniedReadFieldNames(entityActions(false), user).size).toBe(0);
        expect([...CollectDeniedReadFieldNames(entityActions(true), user)]).toEqual(['recordname']);
    });
});
