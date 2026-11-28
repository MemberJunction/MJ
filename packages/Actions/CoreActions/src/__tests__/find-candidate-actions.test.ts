import { describe, it, expect, vi, beforeEach } from 'vitest';
import { UserInfo } from '@memberjunction/core';
import type { ActionParam, RunActionParams } from '@memberjunction/actions-base';
import type { MJActionEntity } from '@memberjunction/core-entities';

interface MockSystemActionRecord {
    ID: string;
    Name: string;
    Description: string;
    Category: string;
    Status: MJActionEntity['Status'];
    Type: MJActionEntity['Type'];
    CodeApprovalStatus: MJActionEntity['CodeApprovalStatus'];
    DriverClass: string;
}

const searchEntityMock = vi.fn();
const systemActionsState: MockSystemActionRecord[] = [];

vi.mock('@memberjunction/global', () => ({
    RegisterClass: () => <T>(target: T) => target,
    NormalizeUUID: (v: string | null | undefined) => String(v ?? '').toLowerCase(),
    UUIDsEqual: (a: string | null | undefined, b: string | null | undefined) =>
        String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase(),
}));

vi.mock('@memberjunction/actions-base', () => ({}));
vi.mock('@memberjunction/ai-core-plus', () => ({}));
vi.mock('@memberjunction/core-entities', () => ({}));

vi.mock('@memberjunction/actions', () => ({
    BaseAction: class BaseAction {},
}));

vi.mock('@memberjunction/core', () => ({
    LogError: vi.fn(),
    UserInfo: class MockUserInfo {
        public ID: string;
        constructor(_provider: null, data: { ID: string }) {
            this.ID = data.ID;
        }
    },
    RunView: class RunView {
        public async RunView(): Promise<{ Success: boolean; Results: MockSystemActionRecord[] }> {
            return { Success: true, Results: [] };
        }
    },
    Metadata: { get Provider() { return { SearchEntity: searchEntityMock }; } },
}));

vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: {
        Instance: {
            Config: vi.fn().mockResolvedValue(undefined),
            get SystemActions() { return systemActionsState; },
        },
    },
}));

import { FindCandidateActionsAction } from '../custom/ai/find-candidate-actions.action';

class TestableFindCandidateActionsAction extends FindCandidateActionsAction {
    public RunForTest(params: RunActionParams) {
        return this.InternalRunAction(params);
    }
}

function buildRunActionParams(inputParams: Array<{ Name: string; Value: string; Type: ActionParam['Type'] }>): RunActionParams {
    return {
        Action: {} as MJActionEntity,
        Filters: [],
        Params: inputParams as ActionParam[],
        ContextUser: new UserInfo(null, { ID: 'user-1' }),
    };
}

describe('FindCandidateActionsAction CodeApprovalStatus Gate', () => {
    beforeEach(() => {
        searchEntityMock.mockReset();
        systemActionsState.length = 0;
    });

    it('excludes Pending/Rejected Generated and Runtime actions while retaining Approved and Custom actions', async () => {
        systemActionsState.push(
            { ID: 'gen-pending', Name: 'Gen Pending', Description: 'pending gen', Category: 'Utility', Status: 'Active', Type: 'Generated', CodeApprovalStatus: 'Pending', DriverClass: 'D1' },
            { ID: 'rt-rejected', Name: 'Runtime Rejected', Description: 'rejected rt', Category: 'Utility', Status: 'Active', Type: 'Runtime', CodeApprovalStatus: 'Rejected', DriverClass: 'D2' },
            { ID: 'rt-approved', Name: 'Runtime Approved', Description: 'approved rt', Category: 'Utility', Status: 'Active', Type: 'Runtime', CodeApprovalStatus: 'Approved', DriverClass: 'D3' },
            { ID: 'gen-approved', Name: 'Gen Approved', Description: 'approved gen', Category: 'Utility', Status: 'Active', Type: 'Generated', CodeApprovalStatus: 'Approved', DriverClass: 'D4' },
            { ID: 'custom-act', Name: 'Custom Action', Description: 'built-in custom', Category: 'Utility', Status: 'Active', Type: 'Custom', CodeApprovalStatus: 'Pending', DriverClass: 'D5' },
        );

        searchEntityMock.mockResolvedValue([
            { recordId: 'gen-pending', score: 0.99, matchType: 'semantic', components: {}, entityRecordDocumentId: 'e1' },
            { recordId: 'rt-rejected', score: 0.95, matchType: 'semantic', components: {}, entityRecordDocumentId: 'e2' },
            { recordId: 'rt-approved', score: 0.90, matchType: 'semantic', components: {}, entityRecordDocumentId: 'e3' },
            { recordId: 'gen-approved', score: 0.85, matchType: 'semantic', components: {}, entityRecordDocumentId: 'e4' },
            { recordId: 'custom-act', score: 0.80, matchType: 'semantic', components: {}, entityRecordDocumentId: 'e5' },
        ]);

        const action = new TestableFindCandidateActionsAction();
        const result = await action.RunForTest(
            buildRunActionParams([
                { Name: 'TaskDescription', Value: 'run task', Type: 'Input' },
                { Name: 'MaxResults', Value: '2', Type: 'Input' },
            ])
        );

        expect(result.Success).toBe(true);
        const parsed = JSON.parse(result.Message);
        // Filtering happens BEFORE .slice(0, MaxResults=2), so Approved items fill both slots
        expect(parsed.matchCount).toBe(2);
        expect(parsed.allMatches.map((m: { actionId: string }) => m.actionId)).toEqual(['rt-approved', 'gen-approved']);
    });

    it('returns NO_ACTIONS_FOUND when only unapproved Generated/Runtime actions match', async () => {
        systemActionsState.push(
            { ID: 'rt-pending', Name: 'Runtime Pending', Description: 'unapproved', Category: 'Utility', Status: 'Active', Type: 'Runtime', CodeApprovalStatus: 'Pending', DriverClass: 'D1' },
        );
        searchEntityMock.mockResolvedValue([
            { recordId: 'rt-pending', score: 0.95, matchType: 'semantic', components: {}, entityRecordDocumentId: 'e1' },
        ]);

        const action = new TestableFindCandidateActionsAction();
        const result = await action.RunForTest(
            buildRunActionParams([{ Name: 'TaskDescription', Value: 'run unapproved', Type: 'Input' }])
        );

        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('NO_ACTIONS_FOUND');
    });
});
