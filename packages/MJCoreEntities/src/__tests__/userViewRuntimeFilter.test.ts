import { describe, expect, it } from 'vitest';
import { ComputeUserViewFingerprintAsync } from '../custom/approvals';
import { RUNTIME_COMPILED_VIEW_WHERE_CLAUSE } from '../custom/MJUserViewEntityExtended';

describe('ComputeUserViewFingerprintAsync — runtime-compiled FilterState', () => {
    const staticBase = {
        EntityID: '10000000-0000-0000-0000-000000000001',
        WhereClause: "[Name] = 'Alice'",
        CustomWhereClause: false,
        SmartFilterWhereClause: null,
        Properties: null,
        AlternateBaseView: null,
    };

    it('produces the exact same fingerprint on static views whether FilterState is omitted or supplied', async () => {
        const withoutFilterState = await ComputeUserViewFingerprintAsync(staticBase);
        const withStaticFilterState = await ComputeUserViewFingerprintAsync({
            ...staticBase,
            FilterState: JSON.stringify({
                logic: 'and',
                filters: [{ field: 'Name', operator: 'eq', value: 'Alice' }],
            }),
        });
        expect(withStaticFilterState).toBe(withoutFilterState);
    });

    it('changes the fingerprint when a runtime-compiled FilterState changes (while WhereClause stays 1 = 0)', async () => {
        const filterA = JSON.stringify({
            logic: 'and',
            filters: [
                {
                    related: { kind: 'reverse', relatedEntity: 'MJ: User Roles', joinField: 'UserID' },
                    quantifier: 'any',
                    where: { logic: 'and', filters: [{ field: 'Role', operator: 'eq', value: 'Admin' }] },
                },
            ],
        });
        const filterB = JSON.stringify({
            logic: 'and',
            filters: [
                {
                    related: { kind: 'reverse', relatedEntity: 'MJ: User Roles', joinField: 'UserID' },
                    quantifier: 'any',
                    where: { logic: 'and', filters: [{ field: 'Role', operator: 'eq', value: 'Developer' }] },
                },
            ],
        });

        const fpA = await ComputeUserViewFingerprintAsync({
            ...staticBase,
            WhereClause: RUNTIME_COMPILED_VIEW_WHERE_CLAUSE,
            FilterState: filterA,
        });
        const fpASame = await ComputeUserViewFingerprintAsync({
            ...staticBase,
            WhereClause: RUNTIME_COMPILED_VIEW_WHERE_CLAUSE,
            FilterState: filterA,
        });
        const fpB = await ComputeUserViewFingerprintAsync({
            ...staticBase,
            WhereClause: RUNTIME_COMPILED_VIEW_WHERE_CLAUSE,
            FilterState: filterB,
        });

        expect(fpA).toBe(fpASame);
        expect(fpA).not.toBe(fpB);
    });

    it('keeps WhereClause fail-closed constant as 1 = 0', () => {
        expect(RUNTIME_COMPILED_VIEW_WHERE_CLAUSE).toBe('1 = 0');
    });
});
