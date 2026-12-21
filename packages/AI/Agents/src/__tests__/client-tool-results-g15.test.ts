import { describe, expect, it } from 'vitest';
import { FormatClientToolResults } from '../client-tool-results.js';

describe('FormatClientToolResults · G15 preserves safe structured Result on failure', () => {
    it('includes safe CompletionEvidence status and NextStep when Success is false', () => {
        const formatted = FormatClientToolResults(
            [
                {
                    ToolName: 'browser_AchieveGoal',
                    Success: false,
                    ErrorMessage: 'Validation rejected the change.',
                    Result: {
                        SchemaVersion: 1,
                        Status: 'unverified_no_change',
                        NextStep: 'ask_user',
                        EffectState: 'none',
                    },
                },
            ],
            -1
        );

        expect(formatted).toContain('failed');
        expect(formatted).toContain('unverified_no_change');
        expect(formatted).toContain('ask_user');
    });
});
