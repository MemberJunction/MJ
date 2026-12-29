import { describe, expect, it } from 'vitest';
import { AgentCommandName } from '../agent-command-name.js';

describe('AgentCommandName', () => {
    it('lower-cases the name and joins words with one hyphen', () => {
        expect(AgentCommandName('Query Builder')).toBe('query-builder');
        expect(AgentCommandName('Marketing Agent')).toBe('marketing-agent');
    });

    it('changes each run of other characters to one hyphen', () => {
        expect(AgentCommandName('Demo -- Flow / Agent!')).toBe('demo-flow-agent');
        expect(AgentCommandName('IT: Test Agent')).toBe('it-test-agent');
    });

    it('trims hyphens at the start and end', () => {
        expect(AgentCommandName('  (Sage)  ')).toBe('sage');
    });

    it('keeps digits', () => {
        expect(AgentCommandName('Agent 2 Go')).toBe('agent-2-go');
    });

    it('gives an empty string for a name with no letter or digit', () => {
        expect(AgentCommandName('***')).toBe('');
        expect(AgentCommandName('')).toBe('');
    });

    it('drops letters outside a-z', () => {
        expect(AgentCommandName('Café Bot')).toBe('caf-bot');
    });
});
