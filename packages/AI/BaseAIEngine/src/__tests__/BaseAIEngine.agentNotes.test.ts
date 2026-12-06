import { describe, it, expect, beforeEach } from 'vitest';
import {
    BaseEnginePropertyConfig,
    BaseEntityEvent,
    EntityInfo,
    type BaseEntity,
    type CompositeFilterDescriptor,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import { MJAIAgentNoteEntity } from '@memberjunction/core-entities';
import { MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import { AIEngineBase } from '../BaseAIEngine';

const NOTE_ENTITY_INFO = new EntityInfo({
    Name: 'MJ: AI Agent Notes',
    Fields: [
        { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
        { Name: 'AgentID', Type: 'uniqueidentifier', AllowUpdateAPI: true },
        { Name: 'Status', Type: 'nvarchar', AllowUpdateAPI: true },
        { Name: 'Note', Type: 'nvarchar', AllowUpdateAPI: true },
        { Name: 'Type', Type: 'nvarchar', AllowUpdateAPI: true },
        { Name: 'UserID', Type: 'uniqueidentifier', AllowUpdateAPI: true },
        { Name: 'CompanyID', Type: 'uniqueidentifier', AllowUpdateAPI: true },
        { Name: '__mj_CreatedAt', Type: 'datetimeoffset' },
    ],
});

const AGENT_ENTITY_INFO = new EntityInfo({
    Name: 'MJ: AI Agents',
    Fields: [
        { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
        { Name: 'Name', Type: 'nvarchar', AllowUpdateAPI: true },
    ],
});

class TestableBaseAIEngine extends AIEngineBase {
    public capturedConfigs: Array<Partial<BaseEnginePropertyConfig>> | null = null;
    public refreshTriggerCount = 0;

    public setLoadedCache(agents: MJAIAgentEntityExtended[], notes: MJAIAgentNoteEntity[]): void {
        this._agents = agents;
        this._agentNotes = notes;
        Reflect.set(this, '_loaded', true);
        Reflect.set(this, '_metadataConfigs', [
            new BaseEnginePropertyConfig({
                Type: 'entity',
                PropertyName: '_agentNotes',
                EntityName: 'MJ: AI Agent Notes',
                CacheLocal: true,
                AutoRefresh: true,
                Filter: AIEngineBase.INJECTABLE_NOTE_FILTER,
                IncludeBinaryFields: 'DatabaseProviderOnly',
                ResultType: 'entity_object',
            }),
        ]);
    }

    public getAgentNotesConfigFilter(): CompositeFilterDescriptor {
        return AIEngineBase.INJECTABLE_NOTE_FILTER;
    }

    public async simulateNoteEvent(event: BaseEntityEvent): Promise<boolean> {
        return this.HandleIndividualBaseEntityEvent(event);
    }

    protected override async Load(
        configs: Array<Partial<BaseEnginePropertyConfig>>,
        _provider: IMetadataProvider,
        _forceRefresh?: boolean,
        _contextUser?: UserInfo
    ): Promise<void> {
        this.capturedConfigs = configs;
    }

    protected override async cloneEntityForCache(source: BaseEntity): Promise<BaseEntity | null> {
        return source;
    }

    protected override DebounceIndividualBaseEntityEvent(_event: BaseEntityEvent): Promise<boolean> {
        this.refreshTriggerCount += 1;
        return Promise.resolve(true);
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
    const note = new MJAIAgentNoteEntity(NOTE_ENTITY_INFO);
    note.ID = id;
    note.AgentID = agentId;
    note.Status = status;
    note.Note = noteText;
    note.Type = 'Preference';
    note.UserID = 'user-1';
    note.CompanyID = 'company-1';
    Reflect.set(note, '__mj_CreatedAt', new Date('2026-01-01T00:00:00Z'));
    return note;
}

function makeMockAgent(id: string): MJAIAgentEntityExtended {
    const agent = new MJAIAgentEntityExtended(AGENT_ENTITY_INFO);
    agent.ID = id;
    agent.Name = `Agent-${id}`;
    return agent;
}

function makeNoteEvent(
    type: 'save' | 'delete',
    baseEntity: MJAIAgentNoteEntity,
    saveSubType?: 'create' | 'update'
): BaseEntityEvent {
    const event = new BaseEntityEvent();
    event.type = type;
    event.saveSubType = saveSubType;
    event.baseEntity = baseEntity;
    event.payload = null;
    return event;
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
        await engine.simulateNoteEvent(makeNoteEvent('save', pendingNote, 'create'));
        expect(engine.AgentNotes.map(n => n.ID)).toEqual(['note-1']);
        expect(agent.Notes.map(n => n.ID)).toEqual(['note-1']);
        expect(engine.refreshTriggerCount).toBe(0);

        // 2. Promote Pending note -> Provisional -> inserted into _agentNotes and agent.Notes in place
        pendingNote.Status = 'Provisional';
        await engine.simulateNoteEvent(makeNoteEvent('save', pendingNote, 'update'));
        expect(engine.AgentNotes.map(n => n.ID)).toEqual(['note-1', 'note-2']);
        expect(agent.Notes.map(n => n.ID)).toEqual(['note-1', 'note-2']);
        expect(engine.refreshTriggerCount).toBe(0);

        // 3. Archive active note -> evicted from _agentNotes and agent.Notes in place
        initialActive.Status = 'Archived';
        await engine.simulateNoteEvent(makeNoteEvent('save', initialActive, 'update'));
        expect(engine.AgentNotes.map(n => n.ID)).toEqual(['note-2']);
        expect(agent.Notes.map(n => n.ID)).toEqual(['note-2']);
        expect(engine.refreshTriggerCount).toBe(0);

        // 4. Delete provisional note -> removed from _agentNotes and agent.Notes in place
        await engine.simulateNoteEvent(makeNoteEvent('delete', pendingNote));
        expect(engine.AgentNotes).toEqual([]);
        expect(agent.Notes).toEqual([]);
        expect(engine.refreshTriggerCount).toBe(0);
    });
});
