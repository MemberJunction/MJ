import { describe, it, expect } from 'vitest';
import { ParseSubAgentOutputTarget } from '../sub-agent-output-mapping';

describe('ParseSubAgentOutputTarget', () => {
    it('reads a string entry as a path merged by update', () => {
        expect(ParseSubAgentOutputTarget('design.title')).toEqual({ Target: { To: 'design.title', Merge: 'update' } });
    });

    it('reads the object form, defaulting merge to update', () => {
        expect(ParseSubAgentOutputTarget({ to: 'deps', merge: 'replace' })).toEqual({ Target: { To: 'deps', Merge: 'replace' } });
        expect(ParseSubAgentOutputTarget({ to: 'deps', merge: 'update' })).toEqual({ Target: { To: 'deps', Merge: 'update' } });
        expect(ParseSubAgentOutputTarget({ to: 'deps' })).toEqual({ Target: { To: 'deps', Merge: 'update' } });
        expect(ParseSubAgentOutputTarget({ to: '*', merge: 'replace' })).toEqual({ Target: { To: '*', Merge: 'replace' } });
    });

    it('refuses entries it cannot use, saying why', () => {
        expect(ParseSubAgentOutputTarget('').Error).toContain('empty');
        expect(ParseSubAgentOutputTarget(42).Error).toContain('path string or an object');
        expect(ParseSubAgentOutputTarget(null).Error).toContain('path string or an object');
        expect(ParseSubAgentOutputTarget(['deps']).Error).toContain('path string or an object');
        expect(ParseSubAgentOutputTarget({ merge: 'replace' }).Error).toContain('"to"');
        expect(ParseSubAgentOutputTarget({ to: 'deps', merge: 'overwrite' }).Error).toContain('"overwrite"');
        expect(ParseSubAgentOutputTarget({ to: 'deps[]', merge: 'replace' }).Error).toContain('[]');
    });

    it('keeps the [] append suffix for update entries', () => {
        expect(ParseSubAgentOutputTarget('codeAnalysis[]')).toEqual({ Target: { To: 'codeAnalysis[]', Merge: 'update' } });
        expect(ParseSubAgentOutputTarget({ to: 'codeAnalysis[]' }).Target?.Merge).toBe('update');
    });
});
