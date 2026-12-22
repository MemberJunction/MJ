import 'reflect-metadata';
import { describe, it, expect } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import { ResolverBase } from '../generic/ResolverBase.js';

class Probe extends ResolverBase {
    /** Asks whether an untracked entity with complete client OldValues must load the stored row. */
    public MustLoad(entityName: string): boolean {
        return this.MustLoadTruthFromDatabase(
            new EntityInfo({ EntityFields: [], Name: entityName, TrackRecordChanges: false }),
            { OldValues___: [{ Key: 'Status', Value: null }] },
            false,
            false
        );
    }
}

describe('ResolverBase.MustLoadTruthFromDatabase for entities with owner checks on stored values', () => {
    it('always loads a task, so its workflow rule compares against the stored row', () => {
        expect(new Probe().MustLoad('MJ: Tasks')).toBe(true);
    });

    it('always loads a resource permission, so its grant rule compares against the stored row', () => {
        expect(new Probe().MustLoad('MJ: Resource Permissions')).toBe(true);
    });

    it('always loads a user routine, so its owner rule compares against the stored row', () => {
        expect(new Probe().MustLoad('MJ: User Routines')).toBe(true);
    });

    it.each(['MJ: Task Dependencies', 'MJ: Task Types', 'MJ: AI Agent Requests'])('always loads %s, so its task-graph rule compares against the stored row', (name) => {
        expect(new Probe().MustLoad(name)).toBe(true);
    });

    it('always loads a conversation message, so its authorship rule compares against the stored row', () => {
        expect(new Probe().MustLoad('MJ: Conversation Details')).toBe(true);
    });
});
