import { describe, it, expect } from 'vitest';
import { DefaultInvocationModeForAgentType } from '../agent-invocation-mode';

describe('DefaultInvocationModeForAgentType', () => {
    it('keeps a Flow out of chat, whatever the casing of its type name', () => {
        expect(DefaultInvocationModeForAgentType('Flow')).toBe('Sub-Agent');
        expect(DefaultInvocationModeForAgentType(' flow ')).toBe('Sub-Agent');
    });

    it('leaves every other type open to both', () => {
        expect(DefaultInvocationModeForAgentType('Loop')).toBe('Any');
        expect(DefaultInvocationModeForAgentType('Realtime')).toBe('Any');
        expect(DefaultInvocationModeForAgentType('Workflow')).toBe('Any');
    });

    it('defaults to Any when the type is not known yet', () => {
        expect(DefaultInvocationModeForAgentType(null)).toBe('Any');
        expect(DefaultInvocationModeForAgentType(undefined)).toBe('Any');
        expect(DefaultInvocationModeForAgentType('')).toBe('Any');
    });
});
