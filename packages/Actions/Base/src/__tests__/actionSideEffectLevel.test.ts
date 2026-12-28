import { describe, it, expect } from 'vitest';
import {
    ACTION_SIDE_EFFECT_LEVELS,
    IsActionSideEffectLevel,
    IsReadOnlyAction,
    ResolveActionSideEffectLevel,
} from '../actionSideEffectLevel.js';

describe('ActionSideEffectLevel classification', () => {
    it('exports all three valid side-effect levels', () => {
        expect(ACTION_SIDE_EFFECT_LEVELS).toEqual(['read', 'write-recoverable', 'irreversible']);
        expect(IsActionSideEffectLevel('read')).toBe(true);
        expect(IsActionSideEffectLevel('write-recoverable')).toBe(true);
        expect(IsActionSideEffectLevel('irreversible')).toBe(true);
        expect(IsActionSideEffectLevel('unknown')).toBe(false);
    });

    it('honors explicit sideEffectLevel from ConfigObject and Config_ JSON', () => {
        expect(ResolveActionSideEffectLevel({ ConfigObject: { sideEffectLevel: 'read' } })).toBe('read');
        expect(IsReadOnlyAction({ ConfigObject: { sideEffectLevel: 'read' } })).toBe(true);

        expect(ResolveActionSideEffectLevel({ Config_: JSON.stringify({ sideEffectLevel: 'irreversible' }) })).toBe(
            'irreversible',
        );
        expect(IsReadOnlyAction({ Config_: JSON.stringify({ sideEffectLevel: 'irreversible' }) })).toBe(false);
    });

    it('forces irreversible when disallowWhenTainted is true, even if Verb is a read verb', () => {
        expect(
            ResolveActionSideEffectLevel({
                ConfigObject: { Verb: 'Get', disallowWhenTainted: true },
            }),
        ).toBe('irreversible');
        expect(
            IsReadOnlyAction({
                ConfigObject: { Verb: 'Search', disallowWhenTainted: true },
            }),
        ).toBe(false);
    });

    it('denies explicit reads that disallow tainted input in both configuration formats', () => {
        const sensitive = { sideEffectLevel: 'read', disallowWhenTainted: true };
        expect(ResolveActionSideEffectLevel({ ConfigObject: sensitive })).toBe('irreversible');
        expect(IsReadOnlyAction({ Config_: JSON.stringify(sensitive) })).toBe(false);
        expect(ResolveActionSideEffectLevel({
            ConfigObject: { ...sensitive, sideEffectLevel: 'write-recoverable' },
        })).toBe('write-recoverable');
    });

    it('classifies integration read verbs as read when not tainted-disallowed', () => {
        for (const verb of ['Get', 'List', 'Search', 'Find', 'Query']) {
            expect(ResolveActionSideEffectLevel({ ConfigObject: { Verb: verb } })).toBe('read');
            expect(IsReadOnlyAction({ ConfigObject: { Verb: verb } })).toBe(true);
        }
    });

    it('fails closed to write-recoverable for mutating verbs, missing config, or malformed JSON', () => {
        expect(ResolveActionSideEffectLevel({ ConfigObject: { Verb: 'Create' } })).toBe('write-recoverable');
        expect(ResolveActionSideEffectLevel({ ConfigObject: { Verb: 'Update' } })).toBe('write-recoverable');
        expect(ResolveActionSideEffectLevel({ ConfigObject: { Verb: 'Delete' } })).toBe('write-recoverable');
        expect(ResolveActionSideEffectLevel({})).toBe('write-recoverable');
        expect(ResolveActionSideEffectLevel(null)).toBe('write-recoverable');
        expect(ResolveActionSideEffectLevel(undefined)).toBe('write-recoverable');
        expect(ResolveActionSideEffectLevel({ Config_: '{malformed-json' })).toBe('write-recoverable');
        expect(IsReadOnlyAction({})).toBe(false);
    });
});
