import { expect, it } from 'vitest';
import {
    ApplyWorkflowDraftOperation, ComputeWorkflowDraftDiff, CreateWorkflowDraft,
    HasWorkflowDraftSchema, ValidateWorkflowDraftStructure, WorkflowKey,
} from '../index.js';

// Frozen projections of the shipped graphs before diagram configuration.
// CorePlus checks the live seeds. These retain the original geometry even after migration.
// Step tuples contain ID, name, type, start flag, x, y, width and height.
// Path tuples contain ID, source and target step indices, priority and condition.
const graphs = [
    {
        name: 'Schema Documentation Sweep',
        steps: [
            ['3BE5522D-3BC5-45B0-9E39-DB3B30714BA2', 'Find undocumented fields', 'Action', true, 80, 80, 220, 80],
            ['3DE62130-AA87-41A5-AABF-ED936FC450F1', 'Propose a description for each field', 'ForEach', false, 380, 80, 220, 80],
            ['F7EE2A1A-01A5-4592-95ED-DD4A8A974F5D', 'Approve the proposed descriptions', 'Human', false, 680, 80, 220, 80],
        ],
        paths: [
            ['0000A923-0586-4175-A8FD-3192EA66FF02', 0, 1, 100, null],
            ['C546274A-30B7-427A-B765-6ACB1A4D0088', 1, 2, 100, null],
        ],
    },
    {
        name: 'Content Pipeline',
        steps: [
            ['1E9F8F35-9523-4739-B01C-2025246703D9', 'Research: broad', 'Action', true, 80, 40, 200, 80],
            ['F98FD583-6CD3-4E41-BF00-C2A097478465', 'Research: focused', 'Action', false, 80, 180, 200, 80],
            ['6D5CCA48-833D-46EF-A30D-4DC821F58CE1', 'Draft the piece', 'Prompt', false, 380, 110, 200, 80],
            ['8B9721A0-3184-465B-B50F-2985E66BCF04', 'Review against brand rules', 'While', false, 660, 110, 220, 80],
            ['C6CA3D22-CF83-4C53-A2A9-9AE29140F99E', 'Close out: approved', 'Prompt', false, 960, 40, 200, 80],
            ['BC28C6F7-3035-4981-8224-64C573806680', 'Close out: gave up', 'Prompt', false, 960, 180, 200, 80],
        ],
        paths: [
            ['F3F2BAF1-4A77-490D-922D-8E5F4BDEC8D8', 0, 1, 100, null],
            ['30BF8477-8297-4C35-A6EE-33FC0C5E05CD', 1, 2, 100, null],
            ['EE251343-A1BA-4F75-BC73-50EC1F695918', 2, 3, 100, null],
            ['C024E6C9-A595-4AAA-BBF5-4864427F7751', 3, 4, 200, 'payload.brandOK === true'],
            ['41C2AEE5-E5CF-48E3-AFED-C08AC0D30393', 3, 5, 100, 'payload.brandOK !== true'],
        ],
    },
    {
        name: 'User Onboarding Flow Agent',
        steps: [
            ['AF1A0DE4-E0DB-4290-A316-FB1CB35FEF11', 'Check Users Permission', 'Action', true, 280, -60, 200, 80],
            ['AE444D5A-0CDC-41B2-A369-3BA12A7E1AAA', 'Check User Roles Permission', 'Action', false, 170, 220, 200, 80],
            ['B6431F43-41DA-4405-9EF5-C98F21409FA6', 'Check Employees Permission', 'Action', false, -380, 400, 200, 80],
            ['620AD7B8-8BA8-4615-AF66-6BB38F1B5DDB', 'Permission Denied - Users', 'Prompt', false, 720, 320, 200, 80],
            ['8DE19F37-02DF-4717-A8FA-98085F62FE2D', 'Permission Denied - Roles', 'Prompt', false, 520, 500, 200, 80],
            ['CB7B4615-1CCB-403F-B406-25F51130D703', 'Permission Denied - Employees', 'Prompt', false, 630, 40, 200, 80],
            ['3DB38E5E-FB94-401C-94AB-0B2D7E18302C', 'Collect User Information', 'Prompt', false, 40, 580, 200, 80],
            ['286C4DE2-133C-42CD-9BA9-96F46156AF95', 'Validate User Data', 'Action', false, 40, 760, 200, 80],
            ['5A421648-5261-4A49-862D-465C71F5A87E', 'Create Employee Record', 'Action', false, 500, 960, 200, 80],
            ['8297F22F-76CC-4C2F-B3E7-3650CC25AFDE', 'Create User Record', 'Action', false, -20, 1100, 200, 80],
            ['5A977380-2AA5-4119-A329-4450FC603025', 'Assign User Roles', 'Action', false, 80, 1300, 200, 80],
            ['D4F0E61E-9E0C-420D-9F92-6CECF0884C81', 'Prepare Welcome Email', 'Prompt', false, 20, 1500, 200, 80],
            ['EA96D877-DEDB-4C7F-9ADC-CB74E6C2A291', 'Send Email', 'Action', false, 240, 1700, 200, 80],
            ['23157416-28D0-422A-AF69-6E4D46E0E212', 'Email Already Exists', 'Prompt', false, -320, 1000, 200, 80],
        ],
        paths: [
            ['7B8F1886-2D38-45A8-A7C6-AF0034F9CABE', 0, 1, 1, 'payload.permissions.users.canCreate == true && payload.permissions.users.canUpdate == true'],
            ['E74798B9-6059-4095-B0CD-372179DA94DF', 0, 3, 2, 'payload.permissions.users.canCreate != true || payload.permissions.users.canUpdate != true'],
            ['D82281A7-A7D6-4E31-B651-0FC125027EF2', 1, 2, 1, 'payload.permissions.userRoles.canCreate == true'],
            ['7168F0F1-EBBD-43CA-9A3A-7708D487899B', 1, 4, 2, 'payload.permissions.userRoles.canCreate != true'],
            ['46D56803-999B-4800-8161-434F59204D40', 2, 6, 1, 'true'],
            ['CA2BC3FA-6688-46A9-90DE-D92925EB76C1', 6, 7, 1, 'payload.confirmed == true'],
            ['80E2D6D5-D2F8-41DF-A169-3E2383416916', 7, 8, 1, 'payload.emailIsUnique == true && payload.userData.isEmployee == true'],
            ['48CBE3C2-B9D1-49DC-AF70-61767F464B21', 7, 9, 2, 'payload.emailIsUnique == true && payload.userData.isEmployee != true'],
            ['81CABE7B-2917-475E-A125-6D9DBFEBCE94', 7, 13, 3, 'payload.emailIsUnique == false'],
            ['71865532-8C3E-438D-9273-10F05FD241C3', 8, 9, 1, 'true'],
            ['7D146602-75C0-40BA-8768-BDAFAFA8D906', 9, 10, 1, 'payload.createdUserID != null'],
            ['5A6B3110-6D40-408D-9EC9-25E03057B158', 10, 11, 1, 'payload.assignedRoleCount > 0'],
            ['CB3A4C77-30C9-44FE-A31F-BF18FB889229', 11, 12, 1, 'payload.prepared == true'],
        ],
    },
] as const;

it.each(graphs)('keeps $name topology and diagnostics intact when moving its start', ({ name, steps, paths }) => {
    const draft = CreateWorkflowDraft({ Name: name });
    for (const [id, Name, StepType, StartingStep, PositionX, PositionY, Width, Height] of steps) {
        const step = { Name, StepType, StartingStep, PositionX, PositionY, Width, Height };
        const loop = StepType === 'ForEach' ? { collectionPath: 'payload.fields', maxIterations: 5 }
            : StepType === 'While' ? { condition: 'payload.brandOK !== true', maxIterations: 3 } : undefined;
        draft.StepsByID[WorkflowKey(id)] = loop ? { ...step, LoopBodyType: 'Prompt', Configuration: loop } : step;
    }
    const key = (index: number) => WorkflowKey(steps[index]![0]);
    paths.forEach(([id, from, to, Priority, condition], Sequence) => {
        draft.PathsByID[WorkflowKey(id)] = {
            OriginStepID: key(from), DestinationStepID: key(to), Priority, Sequence, Condition: condition ?? undefined,
        };
    });
    expect(HasWorkflowDraftSchema(draft)).toBe(true);
    const before = ValidateWorkflowDraftStructure(draft);
    expect(before).toEqual(name === 'User Onboarding Flow Agent' ? [{
        Key: 'cb7b4615-1ccb-403f-b406-25f51130d703', Code: 'Unreachable', Severity: 'error',
        Message: 'Step cannot be reached from the start.',
    }] : []);
    const StepID = key(0);
    expect(draft.StepsByID[StepID]?.StartingStep).toBe(true);
    const moved = ApplyWorkflowDraftOperation(draft, {
        Type: 'update_step', StepID, ExpectedRevision: draft.Revision, Changes: { PositionY: 0 },
    });
    expect(ComputeWorkflowDraftDiff(draft, moved)).toEqual([{
        Section: 'StepsByID', Key: StepID, Kind: 'Changed', Field: 'PositionY',
        Before: steps[0][5], After: 0,
    }]);
    expect(ValidateWorkflowDraftStructure(moved)).toEqual(before);
});
