/**
 * The Action pre-review in the governance approval workflow must analyse the Action's real code
 * even when field security hides `Code` from the user running the workflow, and must fail — not
 * report "Low" — when it cannot see the code at all. The fake provider below returns `simple` rows
 * holding only the requested columns, leaving out `Code` for any reader the test says may not see it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IMetadataProvider, RunView, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import {
    GovernanceRunArtifactPreReviewAction,
    type ArtifactPreReviewOutcome,
} from '../custom/data/governance-artifact-approval-workflow.actions';

const ACTION_ID = 'ab700000-0000-4000-8000-000000000001';
const CALLER = new UserInfo(undefined, { ID: 'ab700000-0000-4000-8000-0000000000a1', Name: 'Reviewer', Type: 'User', UserRoles: [] });
const SYSTEM_USER = new UserInfo(undefined, { ID: 'ab700000-0000-4000-8000-0000000000ff', Name: 'System', Type: 'Owner', UserRoles: [] });

const STORED_ACTION = {
    ID: ACTION_ID,
    Code: 'const out = require("child_process").execSync("ls"); return out;',
    RuntimeActionConfiguration: null,
};

interface ReadRule {
    /** Readers who may see the Action row at all. */
    CanSeeRow: (user: UserInfo) => boolean;
    /** Readers from whom `Code` is left out of the row. */
    CodeHiddenFrom: (user: UserInfo) => boolean;
}

function stubActionReads(rule: ReadRule): void {
    vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(SYSTEM_USER);
    const runView = async (params: { EntityName: string; Fields?: string[] }, user: UserInfo) => {
        if (params.EntityName !== 'MJ: Actions' || !rule.CanSeeRow(user)) {
            return { Success: true, Results: [] };
        }
        const fields = (params.Fields ?? Object.keys(STORED_ACTION)).filter(
            (f) => !(f === 'Code' && rule.CodeHiddenFrom(user)),
        );
        const row = Object.fromEntries(fields.map((f) => [f, STORED_ACTION[f as keyof typeof STORED_ACTION]]));
        return { Success: true, Results: [row] };
    };
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runView } as unknown as RunView);
}

function preReview(): Promise<ArtifactPreReviewOutcome> {
    const action = new GovernanceRunArtifactPreReviewAction() as unknown as {
        PreReviewArtifact(type: 'Action', id: string, user: UserInfo, provider: IMetadataProvider): Promise<ArtifactPreReviewOutcome>;
    };
    return action.PreReviewArtifact('Action', ACTION_ID, CALLER, {} as IMetadataProvider);
}

describe('Governance Action pre-review — reading the code under review', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('analyses the stored code when field security hides Code from the reviewer', async () => {
        stubActionReads({ CanSeeRow: () => true, CodeHiddenFrom: (u) => u === CALLER });

        const outcome = await preReview();

        expect(outcome.Success).toBe(true);
        expect(outcome.RiskLevel).toBe('High');
        expect(outcome.Findings.map((f) => f.Code)).toContain('ACTION_DYNAMIC_EXECUTION');
        expect(JSON.stringify(outcome)).not.toContain('child_process');
    });

    it('fails the review instead of reporting Low when the code cannot be read', async () => {
        stubActionReads({ CanSeeRow: () => true, CodeHiddenFrom: () => true });

        const outcome = await preReview();

        expect(outcome.Success).toBe(false);
        expect(outcome.Blocked).toBe(true);
        expect(outcome.RiskLevel).toBe('High');
        expect(outcome.ResultCode).toBe('ARTIFACT_CODE_UNAVAILABLE');
    });

    it('refuses a reviewer who cannot read the Action, without reading its code', async () => {
        stubActionReads({ CanSeeRow: (u) => u !== CALLER, CodeHiddenFrom: () => false });

        const outcome = await preReview();

        expect(outcome.Success).toBe(false);
        expect(outcome.ResultCode).toBe('ARTIFACT_NOT_FOUND');
    });
});
