import { describe, expect, it } from 'vitest';
import {
    ApplyWorkflowDraftOperation as apply,
    ApplyWorkflowDraftOperations,
    ComputeWorkflowDraftDiff,
    CreateWorkflowDraft,
    DetectWorkflowDraftConflicts,
    ValidateWorkflowDraftStructure,
    type WorkflowDraftDocument,
    type WorkflowDraftOperation,
} from '../index.js';

const empty = CreateWorkflowDraft({ Name: 'ICF' });
const add: WorkflowDraftOperation = {
    Type: 'add_step',
    ExpectedRevision: 0,
    StepID: 'cup',
    Step: { Name: 'Cup', StepType: 'Human', StartingStep: true },
};
const draft = ApplyWorkflowDraftOperations(empty, [
    add,
    { ...add, StepID: 'score', Step: { ...add.Step, Name: 'Score', StartingStep: false }, ExpectedRevision: 1 },
    {
        Type: 'connect_steps',
        ExpectedRevision: 2,
        PathID: 'path',
        Path: { OriginStepID: 'cup', DestinationStepID: 'score', Priority: 1 },
    },
]);

describe('workflow edits', () => {
    it('applies a batch without mutating its inputs and checks each revision', () => {
        expect(empty.StepsByID).toEqual({});
        expect(draft.Revision).toBe(3);
        expect(ValidateWorkflowDraftStructure(draft)).toEqual([]);
        expect(() => apply(draft, add)).toThrow(/revision/);
        expect(() => apply(draft, { ...add, ExpectedRevision: 3 })).toThrow(/Duplicate/);
    });
    it.each(['__proto__', 'constructor', '', 'a.b'])('refuses unsafe identity %s', (StepID) => {
        expect(() => apply(empty, { ...add, StepID })).toThrow(/key/);
    });
    it('normalizes persisted keys without folding temporary names', () => {
        const StepID = 'B6E077D0-A24E-4219-97C1-68B2046B0A02';
        expect(apply(empty, { ...add, StepID }).StepsByID[StepID.toLowerCase()]).toEqual(add.Step);
        expect(apply(empty, { ...add, StepID: 'ICF' }).StepsByID.ICF).toEqual(add.Step);
    });
    it('inserts tied paths in an explicit order, then removes them independently', () => {
        const next = apply(draft, {
            Type: 'connect_steps',
            ExpectedRevision: 3,
            PathID: 'second',
            Path: { ...draft.PathsByID.path!, Sequence: 0 },
        });
        expect(next.PathsByID.path?.Sequence).toBe(1);
        const edited = apply(next, {
            Type: 'update_path',
            ExpectedRevision: 4,
            PathID: 'second',
            Changes: { Condition: 'succeeded' },
        });
        expect(edited.PathsByID.second?.Condition).toBe('succeeded');
        expect(apply(edited, { Type: 'remove_path', ExpectedRevision: 5, PathID: 'second' }).PathsByID.second).toBeUndefined();
    });
    it('cleans incident edges and fixture references', () => {
        const pinned = apply(draft, {
            Type: 'set_fixture',
            ExpectedRevision: 3,
            StepID: 'cup',
            Fixture: { FixtureID: 'coffee', SchemaVersion: 1, Provenance: 'Synthetic' },
        });
        const removed = apply(pinned, { Type: 'remove_step', ExpectedRevision: 4, StepID: 'cup' });
        expect(removed.PathsByID).toEqual({});
        expect(removed.FixtureRefsByStepID).toEqual({});
        expect(pinned.FixtureRefsByStepID.cup).toBeDefined();
    });
    it('adds and removes schedule triggers', () => {
        const scheduled = apply(draft, {
            Type: 'set_trigger',
            TriggerID: 'daily',
            ExpectedRevision: 3,
            Trigger: { Type: 'Schedule', Cron: '0 8 * * *' },
        });
        expect(apply(scheduled, { Type: 'remove_trigger', TriggerID: 'daily', ExpectedRevision: 4 }).TriggersByID).toEqual({});
    });
    it('detects overlapping changes while independent fields commute', () => {
        const edit = (Name: string) => apply(draft, { Type: 'update_step', StepID: 'cup', ExpectedRevision: 3, Changes: { Name } });
        const mapping = apply(draft, {
            Type: 'set_mapping',
            StepID: 'cup',
            ExpectedRevision: 3,
            Field: 'ActionInputMapping',
            Mapping: { Bean: 'payload.Bean' },
        });
        expect(DetectWorkflowDraftConflicts(draft, edit('ICF'), mapping)).toEqual([]);
        expect(DetectWorkflowDraftConflicts(draft, edit('ICF'), edit('ICF'))).toEqual([]);
        expect(DetectWorkflowDraftConflicts(draft, edit('ICF'), edit('Coffee'))).toHaveLength(1);
    });
    it('diffs all semantic sections and ignores metadata and property insertion order', () => {
        const next = apply(draft, { Type: 'set_agent_fields', Changes: { Description: 'Claire Dubois' }, ExpectedRevision: 3 });
        next.Base.AgentID = 'icf';
        next.Notifications = { Condition: 'Always', Recipients: [] };
        next.StepsByID.cup!.PositionX = 5;
        next.PathsByID.path!.Priority = 9;
        expect(ComputeWorkflowDraftDiff(draft, next).map((d) => d.Section)).toEqual([
            'Agent',
            'StepsByID',
            'PathsByID',
            'Notifications',
        ]);
        expect(ComputeWorkflowDraftDiff(next, structuredClone(next))).toEqual([]);
    });
    it('flags simultaneous insertions into the same outgoing path position', () => {
        const connect = (PathID: string) =>
            apply(draft, {
                Type: 'connect_steps',
                ExpectedRevision: 3,
                PathID,
                Path: { OriginStepID: 'cup', DestinationStepID: 'score', Priority: 2 },
            });
        expect(DetectWorkflowDraftConflicts(draft, connect('a'), connect('b'))).toHaveLength(1);
    });
    it('compares UUID references without case noise', () => {
        const id = 'b6e077d0-a24e-4219-97c1-68b2046b0a02';
        expect(
            ComputeWorkflowDraftDiff(
                CreateWorkflowDraft({ Name: 'ICF', CategoryID: id }),
                CreateWorkflowDraft({ Name: 'ICF', CategoryID: id.toUpperCase() })
            )
        ).toEqual([]);
    });
    it.each<[string, (d: WorkflowDraftDocument) => void]>([
        [
            'Trigger',
            (d) => {
                d.TriggersByID.daily = { Type: 'Schedule', Cron: '' };
            },
        ],
        [
            'IncompleteChoice',
            (d) => {
                Object.assign(d.StepsByID.cup!, { StepType: 'Decision', Configuration: { questions: { bean: { kind: 'Choice' } } } });
            },
        ],
        [
            'Configuration',
            (d) => {
                d.StepsByID.cup!.Configuration = '[]';
            },
        ],
        [
            'MissingStart',
            (d) => {
                d.StepsByID.cup!.StartingStep = false;
            },
        ],
        [
            'DuplicateStart',
            (d) => {
                d.StepsByID.score!.StartingStep = true;
            },
        ],
        [
            'DanglingPath',
            (d) => {
                delete d.StepsByID.score;
            },
        ],
        [
            'Unreachable',
            (d) => {
                d.PathsByID = {};
            },
        ],
        [
            'Unsupported',
            (d) => {
                d.Losses = ['Missing step'];
            },
        ],
        [
            'EmptyLoop',
            (d) => {
                d.StepsByID.score!.StepType = 'While';
            },
        ],
        [
            'IncompleteChoice',
            (d) => {
                d.StepsByID.cup!.StepType = 'Choice';
            },
        ],
    ])('reports %s', (code, mutate) => {
        const copy = structuredClone(draft);
        mutate(copy);
        expect(ValidateWorkflowDraftStructure(copy).map((i) => i.Code)).toContain(code);
    });
});
