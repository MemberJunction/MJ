import { describe, it, expect } from 'vitest';
import {
    BuildInitialRoomAwarenessFraming,
    BuildRoomRosterContextNote,
    DedupeRoomHumans,
} from '../room-roster-context';

describe('room-roster-context', () => {
    describe('BuildInitialRoomAwarenessFraming', () => {
        it('names the agent, its role, and the agents already present, with no tool names', () => {
            const text = BuildInitialRoomAwarenessFraming({ Name: 'Sage', Role: 'Research' }, [{ Name: 'Demo', Role: 'Demos' }, { Name: 'Scout' }]);
            expect(text).toContain('You are Sage. Your role / specialty: Research.');
            expect(text).toContain('Other AI agents already in this room: Demo (Demos); Scout.');
            expect(text).toContain('one-on-one');
            expect(text).not.toContain('i_am_addressed');
            expect(text).not.toContain('yield_turn');
        });

        it('omits the other-agents line for a solo agent', () => {
            expect(BuildInitialRoomAwarenessFraming({ Name: 'Sage' }, [])).not.toContain('Other AI agents');
        });
    });

    describe('BuildRoomRosterContextNote', () => {
        it('returns null when nobody else is in the room', () => {
            expect(BuildRoomRosterContextNote({ Self: { Name: 'Sage' }, OtherAgents: [], Humans: [] })).toBeNull();
        });

        it('omits the multi-party guidance for a plain one-on-one', () => {
            const note = BuildRoomRosterContextNote({ Self: { Name: 'Sage' }, OtherAgents: [], Humans: [{ Identity: 'a', DisplayName: 'Alice' }] });
            expect(note).toContain('People: Alice.');
            expect(note).not.toContain('Listen naturally');
        });

        it('deduplicates humans and includes the guidance when the room is shared', () => {
            const note = BuildRoomRosterContextNote({
                Self: { Name: 'Sage' },
                OtherAgents: [{ Name: 'Demo', Role: 'Demos' }],
                Humans: [{ Identity: 'a', DisplayName: 'Alice' }, { Identity: 'A', DisplayName: 'Alice again' }],
            });
            expect(note).toContain('People: Alice.');
            expect(note).toContain('Other AI agents: Demo (Demos).');
            expect(note).toContain('Listen naturally');
        });
    });

    it('DedupeRoomHumans drops blank identities', () => {
        expect(DedupeRoomHumans([{ Identity: ' ', DisplayName: 'x' }, { Identity: 'b', DisplayName: 'B' }])).toEqual([{ Identity: 'b', DisplayName: 'B' }]);
    });
});
