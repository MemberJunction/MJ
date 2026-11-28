import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { BaseEnginePropertyConfig, BaseEntity, BaseEntityEvent, CompositeFilterDescriptor } from '@memberjunction/core';
import type { MJAIAgentNoteEntity } from '@memberjunction/core-entities';
import type { MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import { AIEngineBase } from '../BaseAIEngine';

class TestableBaseAIEngine extends AIEngineBase {
    public capturedConfigs: Array<Partial<BaseEnginePropertyConfig>> | null = null;
    public refreshTriggerCount = 0;

    public setLoadedCache(agents: MJAIAgentEntityExtended[], notes: MJAIAgentNoteEntity[]): void {
        (this as unknown as { _loaded: boolean })._loaded = true;
        (this as unknown as { _agents: MJAIAgentEntityExtended[] })._agents = agents;
        (this as unknown as { _agentNotes: MJAIAgentNoteEntity[] })._agentNotes = notes;
        (this as unknown as { _metadataConfigs: BaseEnginePropertyConfig[] })._metadataConfigs = [
            {
                PropertyName: '_agentNotes',
                EntityName: 'MJ: AI Agent Notes',
                CacheLocal: true,
                AutoRefresh: true,
                Filter: AIEngineBase['INJECTABLE_NOTE_FILTER'],
                IncludeBinaryFields: 'DatabaseProviderOnly',
                EntityType: undefined,
                ResultType: 'entity_object',
            } as BaseEnginePropertyConfig,
        ];
    }

    public getAgentNotesConfigFilter(): CompositeFilterDescriptor {
        return (AIEngineBase as unknown as { INJECTABLE_NOTE_FILTER: CompositeFilterDescriptor }).INJECTABLE_NOTE_FILTER;
    }

    public async simulateNoteEvent(event: BaseEntityEvent): Promise<boolean> {
        return this.HandleIndividualBaseEntityEvent(event);
    }

    protected override async Load(
        configs: Array<Partial<BaseEnginePropertyConfig>>,
        _provider: unknown,
        _forceRefresh?: boolean,
        _contextUser?: unknown
    ): Promise<void> {
        this.capturedConfigs = configs;
    }

    protected override async cloneEntityForCache(source: BaseEntity): Promise<BaseEntity | null> {
        return source;
    }

    protected override triggerDebouncedRefresh(): void {
        this.refreshTriggerCount += 1;
    }

    protected override savedRowIsComplete(_event: BaseEntityEvent): boolean {
        return true;
    }
}

function makeMockNote(
    id: string,
    agentId: string,
    status: MJAIAgentNoteEntity['Status'],
    noteText = `note-${id}`
): MJAIAgentNoteEntity {
    const record: Record<string, unknown> = {
        ID: id,
        AgentID: agentId,
        Status: status,
        Note: noteText,
        Type: 'Preference',
        UserID: 'user-1',
        CompanyID: 'company-1',
    };
    const mock = {
        ...record,
        PrimaryKey: {
            ToString: () => id,
            Equals: (other: { ToString: () => string }) => other.ToString() === id,
        },
        EntityInfo: { Name: 'MJ: AI Agent Notes' },
        ProviderToUse: {},
        GetAll: () => ({ ...record, Status: mock.Status, AgentID: mock.AgentID, Note: mock.Note }),
        Clone: async () => makeMockNote(id, mock.AgentID as string, mock.Status, mock.Note),
        BindProvider: vi.fn(),
        __mj_CreatedAt: new Date('2026-01-01T00:00:00Z'),
    };
    return mock as unknown as MJAIAgentNoteEntity;
}

function makeMockAgent(id: string): MJAIAgentEntityExtended {
    return {
        ID: id,
        Name: `Agent-${id}`,
        Notes: [],
    } as unknown as MJAIAgentEntityExtended;
}

describe('AIEngineBase _agentNotes startup filter & in-place cache updates', () => {
    let engine: TestableBaseAIEngine;

    beforeEach(() => {
        engine = new TestableBaseAIEngine();
    });

    it('configures _agentNotes preload with a structured Status OR filter for Active and Provisional only', async () => {
        await engine.Config(false);
        const notesConfig = engine.capturedConfigs?.find(c => c.PropertyName === '_agentNotes');
        expect(notesConfig).toBeDefined();
        expect(notesConfig?.Filter).toEqual({
            logic: 'or',
            filters: [
                { field: 'Status', operator: 'eq', value: 'Active' },
                { field: 'Status', operator: 'eq', value: 'Provisional' },
            ],
        });
    });

    it('updates _agentNotes and agent.Notes in place across status transitions and deletes without triggering full reloads', async () => {
        const agent = makeMockAgent('agent-1');
        const initialActive = makeMockNote('note-1', 'agent-1', 'Active', 'Initial active note');
        agent.Notes.push(initialActive);
        engine.setLoadedCache([agent], [initialActive]);

        // 1. Save a Pending note -> ignored (not added to cache), no full reload
        const pendingNote = makeMockNote('note-2', 'agent-1', 'Pending', 'Tainted pending note');
        await engine.simulateNoteEvent({
            type: 'save',
            saveSubType: 'create',
            baseEntity: pendingNote as unknown as BaseEntity,
        });
        expect(engine.AgentNotes.map(n => n.ID)).toEqual(['note-1']);
        expect(agent.Notes.map(n => n.ID)).toEqual(['note-1']);
        expect(engine.refreshTriggerCount).toBe(0);

        // 2. Promote Pending note -> Provisional -> inserted into _agentNotes and agent.Notes in place
        pendingNote.Status = 'Provisional';
        await engine.simulateNoteEvent({
            type: 'save',
            saveSubType: 'update',
            baseEntity: pendingNote as unknown as BaseEntity,
        });
        expect(engine.AgentNotes.map(n => n.ID)).toEqual(['note-1', 'note-2']);
        expect(agent.Notes.map(n => n.ID)).toEqual(['note-1', 'note-2']);
        expect(engine.refreshTriggerCount).toBe(0);

        // 3. Archive active note -> evicted from _agentNotes and agent.Notes in place
        initialActive.Status = 'Archived';
        await engine.simulateNoteEvent({
            type: 'save',
            saveSubType: 'update',
            baseEntity: initialActive as unknown as BaseEntity,
        });
        expect(engine.AgentNotes.map(n => n.ID)).toEqual(['note-2']);
        expect(agent.Notes.map(n => n.ID)).toEqual(['note-2']);
        expect(engine.refreshTriggerCount).toBe(0);

        // 4. Delete provisional note -> removed from _agentNotes and agent.Notes in place
        await engine.simulateNoteEvent({
            type: 'delete',
            baseEntity: pendingNote as unknown as BaseEntity,
        });
        expect(engine.AgentNotes).toEqual([]);
        expect(agent.Notes).toEqual([]);
        expect(engine.refreshTriggerCount).toBe(0);
    });
});
