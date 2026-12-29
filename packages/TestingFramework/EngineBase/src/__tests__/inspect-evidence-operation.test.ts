import { describe, expect, it } from 'vitest';
import {
    TESTING_INSPECT_EVIDENCE_OPERATION_KEY,
    TestingInspectEvidenceOperation,
} from '../inspect-evidence-operation';

describe('TestingInspectEvidenceOperation contract', () => {
    const op = new TestingInspectEvidenceOperation();

    it('declares canonical operation key, read scope, and tool exposure', () => {
        expect(op.OperationKey).toBe(TESTING_INSPECT_EVIDENCE_OPERATION_KEY);
        expect(op.OperationKey).toBe('Testing.InspectEvidence');
        expect(op.RequiredScope).toBe('testing:read');
        expect(op.ExposeAsAgentTool).toBe(true);
        expect(op.ExposeAsMCPTool).toBe(true);
    });

    it('disallows anonymous and scoped Magic Link sessions', () => {
        expect(op.DisallowMagicLinkScope).toBe(true);
    });

    it('fails closed in GetScopeResourceIds for missing, blank, or invalid UUIDs', () => {
        expect(op.GetScopeResourceIds({ SourceEntity: 'MJ: AI Agent Runs', SourceRunId: '' })).toEqual([]);
        expect(op.GetScopeResourceIds({ SourceEntity: 'MJ: AI Agent Runs', SourceRunId: '   ' })).toEqual([]);
        expect(op.GetScopeResourceIds({ SourceEntity: 'MJ: AI Agent Runs', SourceRunId: 'not-a-uuid' })).toEqual([]);
        expect(
            op.GetScopeResourceIds({
                SourceEntity: 'MJ: AI Agent Runs',
                SourceRunId: '11111111-1111-4111-8111-111111111111; DROP TABLE Users',
            }),
        ).toEqual([]);
    });

    it('returns the trimmed SourceRunId for valid UUIDs', () => {
        const id = '11111111-2222-4333-8444-555555555555';
        expect(
            op.GetScopeResourceIds({
                SourceEntity: 'MJ: AI Prompt Runs',
                SourceRunId: `  ${id}  `,
            }),
        ).toEqual([id]);
    });
});
