/**
 * `ComputeQueryExtraction`: whether a parameter passed straight to a composed query
 * (`{{query:"Path/Child(X=X)"}}`) is required. The composed query's own parameter row decides; the
 * argument alone does not. Each test saves its queries bottom-up, so every composed query is read
 * with the parameter rows its own extraction produced, as a save of the composing query reads them.
 */
import { describe, it, expect } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import { ComputeQueryExtraction } from '../custom/query-extraction/extractQuery';
import type { CompositionCandidate } from '../custom/query-extraction/compositionTargets';
import type { QueryExtractionInput, QueryExtractionResult, QueryExtractionMode } from '../custom/query-extraction/extractionTypes';

const USER = { ID: 'user-1', Email: 'u@example.com', UserRoles: [] } as Pick<UserInfo, 'ID' | 'Email' | 'UserRoles'> as UserInfo;
const CATEGORY = 'Golden-Queries/Membership';

/** The child of the production case: `Division` is optional, used only inside `{% if %}`. */
const TERMS_SQL = 'SELECT t.ID FROM dbo.Terms t WHERE 1 = 1 {% if Division %} AND t.Division = {{ Division | sqlString }} {% endif %}';
/** The same child with `Division` required. */
const TERMS_REQUIRED_SQL = 'SELECT t.ID FROM dbo.Terms t WHERE t.Division = {{ Division | sqlString }}';
const MEMBERS_SQL = `SELECT m.ID FROM {{query:"${CATEGORY}/Terms(Division=Division)"}} m`;

/** A query saved earlier in the test, as a later save reads it. */
interface SavedQuery {
    readonly Candidate: CompositionCandidate;
    readonly Result: QueryExtractionResult;
}

async function extract(name: string, sql: string, saved: readonly SavedQuery[], mode: QueryExtractionMode = 'Save'): Promise<QueryExtractionResult> {
    const input: QueryExtractionInput = {
        QueryID: `q-${name}`, QueryName: name, QueryPath: `${CATEGORY}/${name}`, SQL: sql, Platform: 'sqlserver', Mode: mode,
        IsExternal: false, KnownParameters: [], ContextUser: USER, Entities: [], Queries: saved.map(s => s.Candidate), Describe: null,
    };
    return ComputeQueryExtraction(input);
}

/** Extracts a query and records it with the parameter rows its facts give. */
async function save(name: string, sql: string, saved: readonly SavedQuery[]): Promise<SavedQuery> {
    const result = await extract(name, sql, saved);
    expect(result.Refusal, `${name} was refused`).toBeNull();
    const candidate: CompositionCandidate = {
        ID: `q-${name}`, Name: name, CategoryPath: CATEGORY, Reusable: true,
        QueryParameters: result.Parameters.map(p => ({
            Name: p.Name, Type: p.Type ?? 'string', IsRequired: p.IsRequired, IsServerSet: false,
            SampleValue: null, Description: null, Query: name,
        })),
        QueryDependencies: (result.Dependencies ?? []).map(d => ({ DependsOnQueryID: d.DependsOnQueryID })),
    };
    return { Candidate: candidate, Result: result };
}

function requiredness(result: QueryExtractionResult): Record<string, boolean> {
    return Object.fromEntries(result.Parameters.map(p => [p.Name, p.IsRequired]));
}

describe('ComputeQueryExtraction: a parameter passed straight to a composed query', () => {
    it('is optional when the composed query treats it as optional', async () => {
        const terms = await save('Terms', TERMS_SQL, []);
        const members = await save('MembersOnDate', MEMBERS_SQL, [terms]);

        expect(requiredness(terms.Result)).toEqual({ Division: false });
        expect(requiredness(members.Result)).toEqual({ Division: false });
    });

    it('is required when the composed query requires it', async () => {
        const terms = await save('Terms', TERMS_REQUIRED_SQL, []);
        const members = await save('MembersOnDate', MEMBERS_SQL, [terms]);

        expect(requiredness(members.Result)).toEqual({ Division: true });
    });

    it('is required when the composed parameter row was set required by hand', async () => {
        const terms = await save('Terms', TERMS_SQL, []);
        const manual: SavedQuery = {
            ...terms,
            Candidate: { ...terms.Candidate, QueryParameters: terms.Candidate.QueryParameters.map(p => ({ ...p, IsRequired: true })) },
        };
        const members = await save('MembersOnDate', MEMBERS_SQL, [manual]);

        expect(requiredness(members.Result)).toEqual({ Division: true });
    });

    it('is optional when the composed parameter is server-set', async () => {
        const terms = await save('Terms', TERMS_REQUIRED_SQL, []);
        const serverSet: SavedQuery = {
            ...terms,
            Candidate: { ...terms.Candidate, QueryParameters: terms.Candidate.QueryParameters.map(p => ({ ...p, IsServerSet: true })) },
        };
        const members = await save('MembersOnDate', MEMBERS_SQL, [serverSet]);

        expect(requiredness(members.Result)).toEqual({ Division: false });
    });

    it('stays required when the query also writes it outside every conditional', async () => {
        const terms = await save('Terms', TERMS_SQL, []);
        const sql = `${MEMBERS_SQL} WHERE m.Division = {{ Division | sqlString }}`;
        const members = await save('MembersOnDate', sql, [terms]);

        expect(requiredness(members.Result)).toEqual({ Division: true });
    });

    it('is required when it feeds any required composed parameter, of several', async () => {
        const optional = await save('Terms', TERMS_SQL, []);
        const required = await save('Dues', 'SELECT d.ID FROM dbo.Dues d WHERE d.Division = {{ Div | sqlString }}', []);
        const sql = `SELECT m.ID FROM {{query:"${CATEGORY}/Terms(Division=Division)"}} m JOIN {{query:"${CATEGORY}/Dues(Div=Division)"}} d ON d.ID = m.ID`;
        const members = await save('MembersOnDate', sql, [optional, required]);

        expect(requiredness(members.Result)).toEqual({ Division: true });
    });

    it('resolves a chain of pass-throughs one level at a time', async () => {
        for (const [childSql, expected] of [[TERMS_SQL, false], [TERMS_REQUIRED_SQL, true]] as const) {
            const terms = await save('Terms', childSql, []);
            const members = await save('MembersOnDate', MEMBERS_SQL, [terms]);
            const sql = `SELECT r.ID FROM {{query:"${CATEGORY}/MembersOnDate(Division=Division)"}} r`;
            const report = await save('Report', sql, [terms, members]);

            expect(requiredness(report.Result), childSql).toEqual({ Division: expected });
        }
    });

    it('lets a query compose a pass-through without passing it, when the chain below never requires it', async () => {
        const terms = await save('Terms', TERMS_SQL, []);
        const members = await save('MembersOnDate', MEMBERS_SQL, [terms]);
        const result = await extract('Report', `SELECT r.ID FROM {{query:"${CATEGORY}/MembersOnDate"}} r`, [terms, members]);

        expect(result.Refusal).toBeNull();
        expect(result.Messages.join('\n')).not.toContain('MJQ_COMPOSITION_MISSING_ARGUMENT');
    });

    it('still refuses leaving out a pass-through that the chain below requires', async () => {
        const terms = await save('Terms', TERMS_REQUIRED_SQL, []);
        const members = await save('MembersOnDate', MEMBERS_SQL, [terms]);
        const result = await extract('Report', `SELECT r.ID FROM {{query:"${CATEGORY}/MembersOnDate"}} r`, [terms, members]);

        expect(result.Refusal).toContain('MJQ_COMPOSITION_MISSING_ARGUMENT');
    });

    it('is optional, with a note, when the composed query cannot be read', async () => {
        const result = await extract('MembersOnDate', MEMBERS_SQL, [], 'Refresh');

        expect(requiredness(result)).toEqual({ Division: false });
        expect(result.Messages.join('\n')).toContain('"Division" is passed to "Golden-Queries/Membership/Terms", which could not be read, so it is recorded as optional.');
    });

    it('reports a composition cycle and does not loop', async () => {
        const terms = await save('Terms', TERMS_SQL, []);
        const members = await save('MembersOnDate', MEMBERS_SQL, [terms]);
        const looped: SavedQuery = {
            ...terms,
            Candidate: { ...terms.Candidate, QueryDependencies: [{ DependsOnQueryID: members.Candidate.ID }] },
        };
        const result = await extract('MembersOnDate', MEMBERS_SQL, [looped, members]);

        expect(result.Refusal).toContain('MJQ_COMPOSITION_CYCLE');
        expect(requiredness(result)).toEqual({ Division: false });
    });
});
