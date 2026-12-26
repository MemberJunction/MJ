import { describe, expect, it } from 'vitest';
import { FindUnmarkedColumnNames, HasQualifiedMarker, ListColumnMarkers, ReplaceColumnMarkers } from '../../index.js';

describe('column markers', () => {
    const sql = "STUFF({{ Application }}, 1, 0, {{Role}}) + {{Application}} + '{{}}'";

    it('lists each marked name once', () => {
        expect(ListColumnMarkers(sql)).toEqual(['Application', 'Role']);
        expect(ListColumnMarkers('1 + 1')).toEqual([]);
    });

    it('takes a name without the spaces and line breaks around it, and no blank name', () => {
        expect(ListColumnMarkers('{{ \t My Col \n }} + {{ }} + {{\t\n}}')).toEqual(['My Col']);
    });

    it('replaces every marker without reading $ in the replacement', () => {
        const result = ReplaceColumnMarkers(sql, column => `e.[$&${column}]`);
        expect(result).toEqual({ IsValid: true, Reason: null, SQL: "STUFF(e.[$&Application], 1, 0, e.[$&Role]) + e.[$&Application] + '{{}}'" });
    });

    it('fails and names every marker it cannot replace', () => {
        const result = ReplaceColumnMarkers('{{A}} + {{B}} + {{C}}', column => (column === 'B' ? 'b' : null));
        expect(result).toEqual({ IsValid: false, SQL: null, Reason: 'it marks columns that do not exist: A, C' });
    });
});

describe('HasQualifiedMarker', () => {
    it.each([['"Cat".{{Name}}', true], ['c . {{Name}}', true], ["'Mr. ' + {{Name}}", false], ['c.Name + {{Name}}', false]])('%s: %s', (sql, qualified) => {
        expect(HasQualifiedMarker(sql)).toBe(qualified);
    });
});

describe('FindUnmarkedColumnNames', () => {
    const columns = ['Name', 'Role', 'My Col', 'A.B', ''];

    it('finds whole words in any case, quoted or not', () => {
        expect(FindUnmarkedColumnNames("dbo.f(NAME) + '[role]' + [my col]", columns)).toEqual(['Name', 'Role', 'My Col']);
    });

    it('ignores marked names and parts of longer words', () => {
        expect(FindUnmarkedColumnNames('{{Name}} + {{ Role }} + RoleID + LastName + Name_2 + AxB + Nameé', columns)).toEqual([]);
    });
});
