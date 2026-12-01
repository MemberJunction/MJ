import { describe, it, expect, beforeEach } from 'vitest';
import type { MJAIAgentNoteEntity } from '@memberjunction/core-entities';
import { AIEngine, NoteEmbeddingMetadata } from '../AIEngine';
import type { NoteMatchResult } from '../types/NoteMatchResult';

class ScopeTestAIEngine extends AIEngine {
    public mockNotes: MJAIAgentNoteEntity[] = [];
    public mockInheritanceChain: Array<{ ID: string }> = [];

    public override get AgentNotes(): MJAIAgentNoteEntity[] {
        return this.mockNotes;
    }

    public override GetAgentInheritanceChain(_agentID: string): never[] {
        return this.mockInheritanceChain as never[];
    }

    public invokeComposeNoteFilters(
        agentId?: string,
        userId?: string,
        companyId?: string,
        additionalFilter?: (metadata: NoteEmbeddingMetadata) => boolean
    ): (metadata: NoteEmbeddingMetadata) => boolean {
        return this.composeNoteFilters(agentId, userId, companyId, additionalFilter);
    }

    public invokeFallbackGetNotesFromCache(
        agentId?: string,
        userId?: string,
        companyId?: string,
        topK: number = 10,
        additionalFilter?: (metadata: NoteEmbeddingMetadata) => boolean
    ): NoteMatchResult[] {
        return this.fallbackGetNotesFromCache(agentId, userId, companyId, topK, additionalFilter);
    }
}

function makeNoteEntity(
    id: string,
    overrides: Partial<{
        AgentID: string | null;
        UserID: string | null;
        CompanyID: string | null;
        Status: MJAIAgentNoteEntity['Status'];
        Type: string;
        Note: string;
        __mj_CreatedAt: Date;
    }> = {}
): MJAIAgentNoteEntity {
    return {
        ID: id,
        AgentID: null,
        UserID: null,
        CompanyID: null,
        Status: 'Active',
        Type: 'Preference',
        Note: `note-${id}`,
        __mj_CreatedAt: new Date('2026-01-01T00:00:00Z'),
        ...overrides,
    } as MJAIAgentNoteEntity;
}

function makeMetadata(
    id: string,
    overrides: Partial<NoteEmbeddingMetadata> = {}
): NoteEmbeddingMetadata {
    return {
        id,
        agentId: null,
        userId: null,
        companyId: null,
        type: 'Preference',
        noteText: `note-${id}`,
        noteEntity: makeNoteEntity(id, {
            AgentID: overrides.agentId ?? null,
            UserID: overrides.userId ?? null,
            CompanyID: overrides.companyId ?? null,
        }),
        ...overrides,
    };
}

describe('AIEngine Note Scope Isolation', () => {
    let engine: ScopeTestAIEngine;

    beforeEach(() => {
        engine = new ScopeTestAIEngine();
    });

    describe('composeNoteFilters — omitted dimensions never act as wildcards', () => {
        it('rejects company-scoped notes when caller omits companyId', () => {
            const filter = engine.invokeComposeNoteFilters('agent-1', 'user-1', undefined);
            expect(filter(makeMetadata('org', { agentId: 'agent-1', userId: 'user-1', companyId: 'company-A' }))).toBe(false);
            expect(filter(makeMetadata('global-company', { agentId: 'agent-1', userId: 'user-1', companyId: null }))).toBe(true);
        });

        it('rejects user-scoped notes when caller omits userId', () => {
            const filter = engine.invokeComposeNoteFilters('agent-1', undefined, 'company-A');
            expect(filter(makeMetadata('user', { agentId: 'agent-1', userId: 'user-1', companyId: 'company-A' }))).toBe(false);
            expect(filter(makeMetadata('shared-user', { agentId: 'agent-1', userId: null, companyId: 'company-A' }))).toBe(true);
        });

        it('rejects agent-scoped notes when caller omits agentId', () => {
            const filter = engine.invokeComposeNoteFilters(undefined, 'user-1', 'company-A');
            expect(filter(makeMetadata('agent', { agentId: 'agent-1', userId: 'user-1', companyId: 'company-A' }))).toBe(false);
            expect(filter(makeMetadata('shared-agent', { agentId: null, userId: 'user-1', companyId: 'company-A' }))).toBe(true);
        });

        it('only accepts fully unscoped notes when all three caller dimensions are omitted', () => {
            const filter = engine.invokeComposeNoteFilters(undefined, undefined, undefined);
            expect(filter(makeMetadata('all-null'))).toBe(true);
            expect(filter(makeMetadata('has-agent', { agentId: 'agent-1' }))).toBe(false);
            expect(filter(makeMetadata('has-user', { userId: 'user-1' }))).toBe(false);
            expect(filter(makeMetadata('has-company', { companyId: 'company-A' }))).toBe(false);
        });

        it('rejects scoped notes when any two caller dimensions are omitted (only one provided)', () => {
            const agentOnly = engine.invokeComposeNoteFilters('agent-1', undefined, undefined);
            expect(agentOnly(makeMetadata('a-only', { agentId: 'agent-1' }))).toBe(true);
            expect(agentOnly(makeMetadata('a-user', { agentId: 'agent-1', userId: 'user-1' }))).toBe(false);
            expect(agentOnly(makeMetadata('a-company', { agentId: 'agent-1', companyId: 'company-A' }))).toBe(false);

            const userOnly = engine.invokeComposeNoteFilters(undefined, 'user-1', undefined);
            expect(userOnly(makeMetadata('u-only', { userId: 'user-1' }))).toBe(true);
            expect(userOnly(makeMetadata('u-agent', { agentId: 'agent-1', userId: 'user-1' }))).toBe(false);
            expect(userOnly(makeMetadata('u-company', { userId: 'user-1', companyId: 'company-A' }))).toBe(false);

            const companyOnly = engine.invokeComposeNoteFilters(undefined, undefined, 'company-A');
            expect(companyOnly(makeMetadata('c-only', { companyId: 'company-A' }))).toBe(true);
            expect(companyOnly(makeMetadata('c-agent', { agentId: 'agent-1', companyId: 'company-A' }))).toBe(false);
            expect(companyOnly(makeMetadata('c-user', { userId: 'user-1', companyId: 'company-A' }))).toBe(false);
        });

        it('treats empty-string and null caller dimensions identically to omitted (never wildcarding)', () => {
            const emptyFilter = engine.invokeComposeNoteFilters('', '', '');
            expect(emptyFilter(makeMetadata('all-null'))).toBe(true);
            expect(emptyFilter(makeMetadata('has-agent', { agentId: 'agent-1' }))).toBe(false);
            expect(emptyFilter(makeMetadata('has-user', { userId: 'user-1' }))).toBe(false);
            expect(emptyFilter(makeMetadata('has-company', { companyId: 'company-A' }))).toBe(false);

            const nullFilter = engine.invokeComposeNoteFilters(
                null as unknown as string | undefined,
                null as unknown as string | undefined,
                'company-A'
            );
            expect(nullFilter(makeMetadata('c-only', { companyId: 'company-A' }))).toBe(true);
            expect(nullFilter(makeMetadata('c-user', { userId: 'user-1', companyId: 'company-A' }))).toBe(false);
            expect(nullFilter(makeMetadata('c-agent', { agentId: 'agent-1', companyId: 'company-A' }))).toBe(false);
        });

        it('allows matching UUIDs case-insensitively and inherited org notes from ancestor agents', () => {
            engine.mockInheritanceChain = [{ ID: 'PARENT-AGENT' }, { ID: 'child-agent' }];
            const filter = engine.invokeComposeNoteFilters('CHILD-AGENT', 'USER-1', 'COMPANY-A');

            expect(filter(makeMetadata('direct', { agentId: 'child-agent', userId: 'user-1', companyId: 'company-a' }))).toBe(true);
            expect(filter(makeMetadata('ancestor-org', { agentId: 'parent-agent', userId: null, companyId: 'company-a' }))).toBe(true);
            expect(filter(makeMetadata('ancestor-other-user', { agentId: 'parent-agent', userId: 'user-2', companyId: 'company-a' }))).toBe(false);
            expect(filter(makeMetadata('ancestor-user-when-same-user', { agentId: 'parent-agent', userId: 'user-1', companyId: 'company-a' }))).toBe(false);
            expect(filter(makeMetadata('wrong-company', { agentId: 'child-agent', userId: 'user-1', companyId: 'company-b' }))).toBe(false);
        });
    });

    describe('fallbackGetNotesFromCache — mirrors composeNoteFilters and enforces injectable statuses', () => {
        beforeEach(() => {
            engine.mockInheritanceChain = [{ ID: 'agent-parent' }, { ID: 'agent-child' }];
            engine.mockNotes = [
                makeNoteEntity('global', { AgentID: null, UserID: null, CompanyID: null, Status: 'Active' }),
                makeNoteEntity('agent-only', { AgentID: 'agent-child', UserID: null, CompanyID: null, Status: 'Provisional' }),
                makeNoteEntity('user-only', { AgentID: null, UserID: 'user-1', CompanyID: null, Status: 'Active' }),
                makeNoteEntity('company-only', { AgentID: null, UserID: null, CompanyID: 'company-a', Status: 'Active' }),
                makeNoteEntity('full-scope', { AgentID: 'agent-child', UserID: 'user-1', CompanyID: 'company-a', Status: 'Active' }),
                makeNoteEntity('other-company', { AgentID: 'agent-child', UserID: 'user-1', CompanyID: 'company-b', Status: 'Active' }),
                makeNoteEntity('other-user', { AgentID: 'agent-child', UserID: 'user-2', CompanyID: 'company-a', Status: 'Active' }),
                makeNoteEntity('ancestor-org', { AgentID: 'agent-parent', UserID: null, CompanyID: 'company-a', Status: 'Active' }),
                makeNoteEntity('pending-note', { AgentID: 'agent-child', UserID: 'user-1', CompanyID: 'company-a', Status: 'Pending' }),
            ];
        });

        it('rejects notes carrying a companyId when caller omits companyId', () => {
            const ids = engine.invokeFallbackGetNotesFromCache('agent-child', 'user-1', undefined).map(r => r.note.ID);
            expect(ids).not.toContain('company-only');
            expect(ids).not.toContain('full-scope');
            expect(ids).not.toContain('ancestor-org');
            expect(ids).toEqual(expect.arrayContaining(['global', 'agent-only', 'user-only']));
        });

        it('rejects notes carrying a userId when caller omits userId', () => {
            const ids = engine.invokeFallbackGetNotesFromCache('agent-child', undefined, 'company-a').map(r => r.note.ID);
            expect(ids).not.toContain('user-only');
            expect(ids).not.toContain('full-scope');
            expect(ids).not.toContain('other-user');
            expect(ids).toEqual(expect.arrayContaining(['global', 'agent-only', 'company-only', 'ancestor-org']));
        });

        it('rejects notes carrying an agentId when caller omits agentId', () => {
            const ids = engine.invokeFallbackGetNotesFromCache(undefined, 'user-1', 'company-a').map(r => r.note.ID);
            expect(ids).not.toContain('agent-only');
            expect(ids).not.toContain('full-scope');
            expect(ids).not.toContain('ancestor-org');
            expect(ids).toEqual(expect.arrayContaining(['global', 'user-only', 'company-only']));
        });

        it('returns full scoped slice plus inherited org notes and excludes Pending/other tenants when all dimensions are provided', () => {
            const ids = engine.invokeFallbackGetNotesFromCache('agent-child', 'user-1', 'company-a').map(r => r.note.ID);
            expect(ids).toEqual(
                expect.arrayContaining(['global', 'agent-only', 'user-only', 'company-only', 'full-scope', 'ancestor-org'])
            );
            expect(ids).not.toContain('other-company');
            expect(ids).not.toContain('other-user');
            expect(ids).not.toContain('pending-note');
        });
    });
});
