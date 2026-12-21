import { describe, it, expect } from 'vitest';
import { ParseDeclaredRelationReferenceRows, type DeclaredRelationReferenceRow } from '../declaredRelationReferences';

const row = (overrides: Partial<DeclaredRelationReferenceRow>): DeclaredRelationReferenceRow => ({
    RelSchema: '__mj',
    RelObject: 'vwAIUsageFacts',
    Readable: 1,
    RefSchema: null,
    RefObject: null,
    ...overrides,
});

describe('ParseDeclaredRelationReferenceRows', () => {
    it('groups what each relation reads, once each, keyed schema.object lowercased', () => {
        const parsed = ParseDeclaredRelationReferenceRows([
            row({ RefSchema: '__mj', RefObject: 'vwAIPromptRuns' }),
            row({ RefSchema: '__mj', RefObject: 'vwAIAgentRunSteps' }),
            row({ RefSchema: '__mj', RefObject: 'vwAIAgentRunSteps' }),
            row({ RelSchema: 'app', RelObject: 'vwOther', RefSchema: 'app', RefObject: 'Thing' }),
        ]);
        expect(parsed.get('__mj.vwaiusagefacts')).toEqual([
            { SchemaName: '__mj', ObjectName: 'vwAIPromptRuns' },
            { SchemaName: '__mj', ObjectName: 'vwAIAgentRunSteps' },
        ]);
        expect(parsed.get('app.vwother')).toEqual([{ SchemaName: 'app', ObjectName: 'Thing' }]);
    });

    it('records a readable relation that reads nothing as an empty list', () => {
        expect(ParseDeclaredRelationReferenceRows([row({ Readable: true })]).get('__mj.vwaiusagefacts')).toEqual([]);
    });

    it('leaves out a relation the catalog could not be read for, even if another row for it was readable', () => {
        const parsed = ParseDeclaredRelationReferenceRows([
            row({ Readable: 0 }),
            row({ RelObject: 'vwOther', RefSchema: '__mj', RefObject: 'vwUsers' }),
            row({ RelObject: 'vwOther', Readable: null }),
        ]);
        expect(parsed.size).toBe(0);
    });

    it('keeps a cross-database or schemaless reference in a form that can never match an entity view', () => {
        const parsed = ParseDeclaredRelationReferenceRows([
            row({ RefDatabase: 'OtherDb', RefSchema: '__mj', RefObject: 'vwAIPromptRuns' }),
            row({ RefSchema: null, RefObject: 'AIPromptRun' }),
        ]);
        expect(parsed.get('__mj.vwaiusagefacts')).toEqual([
            { SchemaName: 'OtherDb.__mj', ObjectName: 'vwAIPromptRuns' },
            { SchemaName: '', ObjectName: 'AIPromptRun' },
        ]);
    });
});
