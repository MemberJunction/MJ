import { describe, it, expect } from 'vitest';
import {
    ResolveGeminiLiveProfile,
    ResolveGeminiThinkingLevel,
    GEMINI_LIVE_FALLBACK_PROFILE,
    GEMINI_LIVE_MODEL_PROFILES,
    IsGeminiLiveModelVersionOf,
} from '../geminiLiveProfiles';

/**
 * Gemini 4 Live (`gemini-4-live`, December 2026). Every fact below was probed against the live Developer API on
 * 2026-12-02: the 1007 closes are what a wrong fact costs a user.
 */
describe('gemini-4-live profile', () => {
    it('resolves to its own row, not the conservative fallback', () => {
        const p = ResolveGeminiLiveProfile('gemini-4-live');
        expect(p.MatchPrefix).toBe('gemini-4-live');
        // thinkingLevel MINIMAL, LOW, MEDIUM and HIGH all open a session; thinkingBudget is refused.
        expect(p.SupportsThinkingLevel).toBe(true);
        expect(p.AllowedThinkingLevels).toEqual(['minimal', 'low', 'medium', 'high']);
        // 1007 "Request contains an invalid argument." on enableAffectiveDialog.
        expect(p.AffectiveDialogRemoved).toBe(true);
        // 1007 "Explicitly disabling proactive audio is not supported for this model."
        expect(p.ProactiveAudioAlwaysOn).toBe(true);
        expect(p.SupportsInboundVideo).toBe(true);
        expect(p.MaxInboundVideoRate).toBe(1);
    });

    it('at its default (minimal) thinking keeps 3.8 Live behaviour: BLOCKING tools legal, turnComplete means idle', () => {
        for (const level of [undefined, 'minimal'] as const) {
            const p = ResolveGeminiLiveProfile('gemini-4-live', 'developer', level);
            expect(p.Tooling).toEqual({ SupportsBlockingExecution: true, SupportsScheduling: true });
            expect(p.IdleSignal).toBe('turnComplete');
        }
    });

    it('above minimal thinking refuses BLOCKING and scheduling, and only interactionStatus IDLE means idle', () => {
        // BLOCKING + thinkingLevel HIGH closes with 1007 "BLOCKING function calls are not supported for this model.";
        // LOW and HIGH send turnComplete with interactionStatus IN_PROGRESS before the final turnComplete + IDLE.
        for (const level of ['low', 'medium', 'high'] as const) {
            const p = ResolveGeminiLiveProfile('gemini-4-live', 'developer', level);
            expect(p.Tooling).toEqual({ SupportsBlockingExecution: false, SupportsScheduling: false });
            expect(p.IdleSignal).toBe('interactionStatus');
        }
    });

    it('a thinking level never changes a model without deep-thinking facts', () => {
        expect(ResolveGeminiLiveProfile('gemini-3.8-live', 'developer', 'high')).toBe(ResolveGeminiLiveProfile('gemini-3.8-live'));
    });
});

describe('a model id takes a row only for its own id or a version of it', () => {
    it.each([
        ['gemini-3.1-flash-live-preview', 'gemini-3.1-flash-live'],
        ['gemini-4-live-preview-12-2026', 'gemini-4-live'],
        ['gemini-3.8-live-001', 'gemini-3.8-live'],
        ['gemini-4-live-latest', 'gemini-4-live'],
        ['gemini-3.8-live-extended-thinking', 'gemini-3.8-live-extended-thinking'],
    ])('%s is a version of %s', (id, row) => {
        expect(ResolveGeminiLiveProfile(id).MatchPrefix).toBe(row);
    });

    it.each(['gemini-4-live-translate', 'gemini-3.8-live-translate', 'gemini-4-live-extended-thinking'])(
        '%s is a different model, so it gets the fallback, never its stem row\'s facts',
        (id) => {
            expect(ResolveGeminiLiveProfile(id).MatchPrefix).toBe(GEMINI_LIVE_FALLBACK_PROFILE.MatchPrefix);
        }
    );
});

describe('the profile table itself', () => {
    // Pairwise on the predicate, not through the resolver: the resolver takes the FIRST matching row, so a version row
    // listed before its stem resolves to itself and would hide the conflict.
    const conflicts = (rows: readonly { MatchPrefix: string }[]): string[] =>
        rows.flatMap((row) => rows.filter((other) => other !== row && IsGeminiLiveModelVersionOf(row.MatchPrefix, other.MatchPrefix)).map((other) => `${row.MatchPrefix} is a version of ${other.MatchPrefix}`));

    it('has no row whose id is a version of another row, so every model id takes at most one row', () => {
        expect(conflicts(GEMINI_LIVE_MODEL_PROFILES)).toEqual([]);
    });

    it('finds a conflict whatever order the rows are listed in', () => {
        const stem = { MatchPrefix: 'gemini-4-live' };
        const version = { MatchPrefix: 'gemini-4-live-preview' };
        expect(conflicts([version, stem])).toEqual(['gemini-4-live-preview is a version of gemini-4-live']);
        expect(conflicts([stem, version])).toEqual(['gemini-4-live-preview is a version of gemini-4-live']);
    });

    it('does not read a sibling whose name starts with a version word as a version', () => {
        for (const id of ['gemini-4-live-express', 'gemini-4-live-expert', 'gemini-4-live-previewer', 'gemini-4-live-latestmodel']) {
            expect(ResolveGeminiLiveProfile(id).MatchPrefix, id).toBe('');
        }
        for (const id of ['gemini-4-live-exp', 'gemini-4-live-exp-01-2027', 'gemini-4-live-preview', 'gemini-4-live-preview.2', 'gemini-4-live-latest', 'gemini-4-live-001']) {
            expect(ResolveGeminiLiveProfile(id).MatchPrefix, id).toBe('gemini-4-live');
        }
    });
});

describe('the fallback sends nothing a known model refuses', () => {
    it('says a thinking level was dropped because the model has no row, not because the model refuses one', () => {
        const { Level, Warning } = ResolveGeminiThinkingLevel('high', ResolveGeminiLiveProfile('gemini-9-live'));
        expect(Level).toBeUndefined();
        expect(Warning).toContain('no row in the Gemini Live profile table');
        expect(Warning).not.toContain('documents that thinkingConfig must be omitted');
    });

    it('drops affective dialogue when any known model has it removed', () => {
        const anyRemoved = GEMINI_LIVE_MODEL_PROFILES.some((p) => p.AffectiveDialogRemoved);
        expect(anyRemoved).toBe(true);
        expect(GEMINI_LIVE_FALLBACK_PROFILE.AffectiveDialogRemoved).toBe(true);
    });

    it('sends no thinking level, which every known model accepts', () => {
        expect(GEMINI_LIVE_FALLBACK_PROFILE.SupportsThinkingLevel).toBe(false);
    });
});
