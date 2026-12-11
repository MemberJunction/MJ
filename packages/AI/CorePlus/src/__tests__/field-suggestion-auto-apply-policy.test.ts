import { describe, expect, it } from 'vitest';
import type { MJAIAgentUserPolicyEntity } from '@memberjunction/core-entities';
import {
    AgentUserPolicyEngine,
    ApplyDefaultAgentUserPolicyValues,
    DEFAULT_AGENT_USER_POLICY_POSTURE,
    DoesFieldNameMatchAutoApplyChangeType,
    EvaluateFieldSuggestionAutoApplyPolicy,
} from '../index';

function makePolicy(overrides?: Partial<MJAIAgentUserPolicyEntity>): MJAIAgentUserPolicyEntity {
    const base: Partial<MJAIAgentUserPolicyEntity> = {
        ID: '10000000-0000-4000-8000-000000000001',
        AgentID: '20000000-0000-4000-8000-000000000001',
        UserID: '30000000-0000-4000-8000-000000000001',
        Status: 'Active',
        OnboardingStatus: 'Completed',
        CoordinationMode: 'Autonomous',
        DefaultDataAccessMode: 'UserCeiling',
        EmailChannelMode: 'DraftOnly',
        CalendarChannelMode: 'ProposeWithApproval',
        PhoneChannelMode: 'Disabled',
        MessagingChannelMode: 'Enabled',
        AllowInterAgentCoordination: true,
        RequireApprovalForExternalComms: true,
        RequireApprovalForFinancials: true,
        RequireApprovalForDestructiveActions: true,
        AutoApproveAmountThreshold: null,
        AutoApplyOwnTaskSuggestions: false,
        AutoApplyConfidenceThreshold: null,
        AutoApplyAllowedChangeTypes: null,
        AutoApplyAllowedChangeTypesObject: null,
        MonitorOwnMailbox: false,
        MonitorAgentMailbox: false,
        EntityAccessRules: null,
        EntityAccessRulesObject: null,
        ActionPolicyRules: null,
        ActionPolicyRulesObject: null,
        ...overrides,
    };
    return base as MJAIAgentUserPolicyEntity;
}

describe('FieldSuggestionAutoApplyPolicy & AgentUserPolicyEngine non-widening', () => {
    const engine = AgentUserPolicyEngine.Instance;

    describe('defaults', () => {
        it('keeps AutoApplyOwnTaskSuggestions and mailbox monitoring OFF by default', () => {
            expect(DEFAULT_AGENT_USER_POLICY_POSTURE.AutoApplyOwnTaskSuggestions).toBe(false);
            expect(DEFAULT_AGENT_USER_POLICY_POSTURE.AutoApplyConfidenceThreshold).toBeNull();
            expect(DEFAULT_AGENT_USER_POLICY_POSTURE.AutoApplyAllowedChangeTypes).toBeNull();
            expect(DEFAULT_AGENT_USER_POLICY_POSTURE.MonitorOwnMailbox).toBe(false);
            expect(DEFAULT_AGENT_USER_POLICY_POSTURE.MonitorAgentMailbox).toBe(false);

            const blank = {} as MJAIAgentUserPolicyEntity;
            ApplyDefaultAgentUserPolicyValues(blank);
            expect(blank.AutoApplyOwnTaskSuggestions).toBe(false);
            expect(blank.MonitorOwnMailbox).toBe(false);
            expect(blank.MonitorAgentMailbox).toBe(false);
        });
    });

    describe('EvaluateFieldSuggestionAutoApplyPolicy', () => {
        it('fails closed when policy is missing, non-Active, auto-apply is off, or target is not own task', () => {
            expect(
                EvaluateFieldSuggestionAutoApplyPolicy({
                    policy: null,
                    isOwnTask: true,
                    confidence: 0.99,
                    changeType: 'Status',
                }).allowed
            ).toBe(false);

            const pausedPolicy = makePolicy({
                Status: 'Paused',
                AutoApplyOwnTaskSuggestions: true,
                AutoApplyConfidenceThreshold: 0.85,
                AutoApplyAllowedChangeTypesObject: [{ changeType: 'Status' }],
            });
            expect(
                EvaluateFieldSuggestionAutoApplyPolicy({
                    policy: pausedPolicy,
                    isOwnTask: true,
                    confidence: 0.95,
                    changeType: 'Status',
                }).allowed
            ).toBe(false);

            const offPolicy = makePolicy({
                AutoApplyOwnTaskSuggestions: false,
                AutoApplyConfidenceThreshold: 0.85,
                AutoApplyAllowedChangeTypesObject: [{ changeType: 'Status' }],
            });
            expect(
                EvaluateFieldSuggestionAutoApplyPolicy({
                    policy: offPolicy,
                    isOwnTask: true,
                    confidence: 0.95,
                    changeType: 'Status',
                }).allowed
            ).toBe(false);

            const enabledPolicy = makePolicy({
                AutoApplyOwnTaskSuggestions: true,
                AutoApplyConfidenceThreshold: 0.85,
                AutoApplyAllowedChangeTypesObject: [{ changeType: 'Status' }],
            });
            expect(
                EvaluateFieldSuggestionAutoApplyPolicy({
                    policy: enabledPolicy,
                    isOwnTask: false,
                    confidence: 0.99,
                    changeType: 'Status',
                }).allowed
            ).toBe(false);
        });

        it('NEVER falls back to monetary AutoApproveAmountThreshold when AutoApplyConfidenceThreshold is null', () => {
            const policyWithMoneyThresholdOnly = makePolicy({
                AutoApproveAmountThreshold: 0.5,
                AutoApplyOwnTaskSuggestions: true,
                AutoApplyConfidenceThreshold: null,
                AutoApplyAllowedChangeTypesObject: [{ changeType: 'DueDate' }],
            });
            const result = EvaluateFieldSuggestionAutoApplyPolicy({
                policy: policyWithMoneyThresholdOnly,
                isOwnTask: true,
                confidence: 0.99,
                changeType: 'DueDate',
            });
            expect(result.allowed).toBe(false);
            expect(result.effectiveThreshold).toBeNull();
        });

        it('enforces changeType allowlist, entityNames filter, per-rule minConfidence, and confidence bounds', () => {
            const policy = makePolicy({
                AutoApplyOwnTaskSuggestions: true,
                AutoApplyConfidenceThreshold: 0.85,
                AutoApplyAllowedChangeTypes: JSON.stringify([
                    { changeType: 'Status', entityNames: ['MJ: Tasks'] },
                    { changeType: 'Complete', minConfidence: 0.95 },
                ]),
                AutoApplyAllowedChangeTypesObject: null,
            });

            // Disallowed changeType
            expect(
                engine.EvaluateFieldSuggestionAutoApplyPolicy({
                    policy,
                    isOwnTask: true,
                    confidence: 0.99,
                    changeType: 'Assignee',
                    entityName: 'MJ: Tasks',
                }).allowed
            ).toBe(false);

            // Wrong entityName for Status
            expect(
                engine.EvaluateFieldSuggestionAutoApplyPolicy({
                    policy,
                    isOwnTask: true,
                    confidence: 0.92,
                    changeType: 'Status',
                    entityName: 'CRM: Deals',
                }).allowed
            ).toBe(false);

            // Matching entityName and confidence >= 0.85 with verified confidence
            const statusAllowed = engine.EvaluateFieldSuggestionAutoApplyPolicy({
                policy,
                isOwnTask: true,
                confidence: 0.85,
                confidenceVerified: true,
                changeType: 'status',
                entityName: 'MJ: Tasks',
            });
            expect(statusAllowed.allowed).toBe(true);
            expect(statusAllowed.effectiveThreshold).toBe(0.85);
            expect(statusAllowed.matchedChangeType).toBe('Status');

            // Complete requires per-rule minConfidence 0.95 (0.90 is rejected)
            const completeLow = engine.EvaluateFieldSuggestionAutoApplyPolicy({
                policy,
                isOwnTask: true,
                confidence: 0.9,
                confidenceVerified: true,
                changeType: 'Complete',
            });
            expect(completeLow.allowed).toBe(false);
            expect(completeLow.effectiveThreshold).toBe(0.95);

            // Complete with 0.96 is allowed
            const completeHigh = engine.EvaluateFieldSuggestionAutoApplyPolicy({
                policy,
                isOwnTask: true,
                confidence: 0.96,
                confidenceVerified: true,
                changeType: 'Complete',
            });
            expect(completeHigh.allowed).toBe(true);
            expect(completeHigh.effectiveThreshold).toBe(0.95);
        });

        it('refuses unverified caller confidence and enforces FieldName <-> ChangeType correspondence', () => {
            const policy = makePolicy({
                AutoApplyOwnTaskSuggestions: true,
                AutoApplyConfidenceThreshold: 0.85,
                AutoApplyAllowedChangeTypesObject: [
                    { changeType: 'Status', entityNames: ['MJ: Tasks'] },
                    { changeType: 'DueDate', entityNames: ['MJ: Tasks'] },
                    { changeType: 'Complete', entityNames: ['MJ: Tasks'] },
                ],
            });

            // 1. Unverified (false) OR omitted/undefined confidenceVerified fails closed even when >= threshold
            const unverified = EvaluateFieldSuggestionAutoApplyPolicy({
                policy,
                isOwnTask: true,
                confidence: 0.99,
                confidenceVerified: false,
                changeType: 'Status',
                fieldName: 'Status',
                entityName: 'MJ: Tasks',
            });
            expect(unverified.allowed).toBe(false);
            expect(unverified.reason).toMatch(/server-verified confidence provenance/i);

            const omittedVerified = EvaluateFieldSuggestionAutoApplyPolicy({
                policy,
                isOwnTask: true,
                confidence: 0.99,
                changeType: 'Status',
                fieldName: 'Status',
                entityName: 'MJ: Tasks',
            });
            expect(omittedVerified.allowed).toBe(false);
            expect(omittedVerified.reason).toMatch(/server-verified confidence provenance/i);

            const undefinedVerified = EvaluateFieldSuggestionAutoApplyPolicy({
                policy,
                isOwnTask: true,
                confidence: 0.99,
                confidenceVerified: undefined,
                changeType: 'Status',
                fieldName: 'Status',
                entityName: 'MJ: Tasks',
            });
            expect(undefinedVerified.allowed).toBe(false);
            expect(undefinedVerified.reason).toMatch(/server-verified confidence provenance/i);

            // 2. Mismatched fieldName for allowlisted changeType fails closed
            const mismatchedField = EvaluateFieldSuggestionAutoApplyPolicy({
                policy,
                isOwnTask: true,
                confidence: 0.99,
                confidenceVerified: true,
                changeType: 'Status',
                fieldName: 'AssignedToUserID',
                entityName: 'MJ: Tasks',
            });
            expect(mismatchedField.allowed).toBe(false);
            expect(mismatchedField.reason).toMatch(/does not correspond to allowed changeType/i);

            // 3. Canonical field aliases match and allow with verified confidence
            expect(DoesFieldNameMatchAutoApplyChangeType('DueAt', 'DueDate')).toBe(true);
            expect(DoesFieldNameMatchAutoApplyChangeType('PercentComplete', 'Complete')).toBe(true);
            expect(DoesFieldNameMatchAutoApplyChangeType('AssignedToUserID', 'Status')).toBe(false);
            expect(DoesFieldNameMatchAutoApplyChangeType('BudgetAmount', 'DueDate')).toBe(false);

            const verifiedDueAt = EvaluateFieldSuggestionAutoApplyPolicy({
                policy,
                isOwnTask: true,
                confidence: 0.92,
                confidenceVerified: true,
                changeType: 'DueDate',
                fieldName: 'DueAt',
                entityName: 'MJ: Tasks',
            });
            expect(verifiedDueAt.allowed).toBe(true);
        });
    });

    describe('IntersectPolicies & DetectAgentPolicyWidening', () => {
        it('intersects auto-apply and mailbox fields using strictest-wins semantics', () => {
            const parentPolicy = makePolicy({
                AutoApplyOwnTaskSuggestions: true,
                AutoApplyConfidenceThreshold: 0.9,
                AutoApplyAllowedChangeTypesObject: [
                    { changeType: 'Status', minConfidence: 0.9, entityNames: ['MJ: Tasks', 'MJ: Milestones'] },
                    { changeType: 'DueDate' },
                ],
                MonitorOwnMailbox: true,
                MonitorAgentMailbox: false,
            });
            const childPolicy = makePolicy({
                AutoApplyOwnTaskSuggestions: true,
                AutoApplyConfidenceThreshold: 0.8,
                AutoApplyAllowedChangeTypesObject: [
                    { changeType: 'Status', minConfidence: 0.85, entityNames: ['MJ: Tasks'] },
                    { changeType: 'Complete', minConfidence: 0.95 },
                ],
                MonitorOwnMailbox: false,
                MonitorAgentMailbox: true,
            });

            const combined = engine.IntersectPolicies([parentPolicy, childPolicy]);
            expect(combined).not.toBeNull();
            expect(combined!.AutoApplyOwnTaskSuggestions).toBe(true);
            expect(combined!.AutoApplyConfidenceThreshold).toBe(0.9);
            expect(combined!.AutoApplyAllowedChangeTypesObject).toEqual([
                { changeType: 'Status', minConfidence: 0.9, entityNames: ['MJ: Tasks'] },
            ]);
            expect(combined!.MonitorOwnMailbox).toBe(false);
            expect(combined!.MonitorAgentMailbox).toBe(false);
        });

        it('blocks agent self-widening of auto-apply and mailbox monitoring fields while allowing narrowing', () => {
            const baselinePolicy = makePolicy({
                AutoApplyOwnTaskSuggestions: false,
                AutoApplyConfidenceThreshold: 0.9,
                AutoApplyAllowedChangeTypesObject: [
                    { changeType: 'Status', minConfidence: 0.9, entityNames: ['MJ: Tasks'] },
                ],
                MonitorOwnMailbox: false,
                MonitorAgentMailbox: false,
            });
            const baseline = engine.SnapshotPolicy(baselinePolicy);

            const widened = makePolicy({
                AutoApplyOwnTaskSuggestions: true,
                AutoApplyConfidenceThreshold: 0.75,
                AutoApplyAllowedChangeTypesObject: [
                    { changeType: 'Status', minConfidence: 0.8, entityNames: ['MJ: Tasks', 'CRM: Deals'] },
                    { changeType: 'Complete', minConfidence: 0.9 },
                ],
                MonitorOwnMailbox: true,
                MonitorAgentMailbox: true,
            });
            const violations = engine.DetectAgentPolicyWidening(baseline, widened);
            expect(violations.some((v) => v.includes('AutoApplyOwnTaskSuggestions'))).toBe(true);
            expect(violations.some((v) => v.includes('AutoApplyConfidenceThreshold'))).toBe(true);
            expect(violations.some((v) => v.includes("entry 'Complete'"))).toBe(true);
            expect(violations.some((v) => v.includes('minConfidence'))).toBe(true);
            expect(violations.some((v) => v.includes("entity 'CRM: Deals'"))).toBe(true);
            expect(violations.some((v) => v.includes('MonitorOwnMailbox'))).toBe(true);
            expect(violations.some((v) => v.includes('MonitorAgentMailbox'))).toBe(true);

            // Narrowing (raising threshold, tightening minConfidence, keeping switches off) is allowed
            const narrowed = makePolicy({
                AutoApplyOwnTaskSuggestions: false,
                AutoApplyConfidenceThreshold: 0.95,
                AutoApplyAllowedChangeTypesObject: [
                    { changeType: 'Status', minConfidence: 0.95, entityNames: ['MJ: Tasks'] },
                ],
                MonitorOwnMailbox: false,
                MonitorAgentMailbox: false,
            });
            expect(engine.DetectAgentPolicyWidening(baseline, narrowed)).toEqual([]);
        });

        it('ADV-1: catches adding a low per-rule minConfidence to a rule that inherited policy-level (or null) threshold', () => {
            // Case 1: Baseline rule has no minConfidence (inherits policy threshold 0.9)
            const inheritedBaseline = engine.SnapshotPolicy(
                makePolicy({
                    AutoApplyOwnTaskSuggestions: true,
                    AutoApplyConfidenceThreshold: 0.9,
                    AutoApplyAllowedChangeTypesObject: [{ changeType: 'Status' }],
                })
            );
            const loweredViaRule = makePolicy({
                AutoApplyOwnTaskSuggestions: true,
                AutoApplyConfidenceThreshold: 0.9,
                AutoApplyAllowedChangeTypesObject: [{ changeType: 'Status', minConfidence: 0.05 }],
            });
            const v1 = engine.DetectAgentPolicyWidening(inheritedBaseline, loweredViaRule);
            expect(v1.some((v) => v.includes('effective minConfidence'))).toBe(true);

            // Case 2: Fail-closed baseline (policy threshold null, rule has no minConfidence)
            const nullThresholdBaseline = engine.SnapshotPolicy(
                makePolicy({
                    AutoApplyOwnTaskSuggestions: true,
                    AutoApplyConfidenceThreshold: null,
                    AutoApplyAllowedChangeTypesObject: [{ changeType: 'Status' }],
                })
            );
            const bypassedNullViaRule = makePolicy({
                AutoApplyOwnTaskSuggestions: true,
                AutoApplyConfidenceThreshold: null,
                AutoApplyAllowedChangeTypesObject: [{ changeType: 'Status', minConfidence: 0.0 }],
            });
            const v2 = engine.DetectAgentPolicyWidening(nullThresholdBaseline, bypassedNullViaRule);
            expect(v2.some((v) => v.includes('effective minConfidence'))).toBe(true);

            // Case 3: Wildcard entityNames narrowing ('MJ: *' -> 'MJ: Tasks') is allowed
            const wildcardBaseline = engine.SnapshotPolicy(
                makePolicy({
                    AutoApplyOwnTaskSuggestions: true,
                    AutoApplyConfidenceThreshold: 0.9,
                    AutoApplyAllowedChangeTypesObject: [{ changeType: 'Status', entityNames: ['MJ: *'] }],
                })
            );
            const narrowedWildcard = makePolicy({
                AutoApplyOwnTaskSuggestions: true,
                AutoApplyConfidenceThreshold: 0.9,
                AutoApplyAllowedChangeTypesObject: [{ changeType: 'Status', entityNames: ['MJ: Tasks'] }],
            });
            expect(engine.DetectAgentPolicyWidening(wildcardBaseline, narrowedWildcard)).toEqual([]);
        });

        it('ADV-2 & ADV-5: policy-chain intersection uses effective thresholds (never weaker than parent) and wildcard-aware entityNames', () => {
            const parent = makePolicy({
                AutoApplyOwnTaskSuggestions: true,
                AutoApplyConfidenceThreshold: 0.9,
                AutoApplyAllowedChangeTypesObject: [
                    { changeType: 'Status', entityNames: ['MJ: *'] }, // effective threshold 0.9
                ],
            });
            const child = makePolicy({
                AutoApplyOwnTaskSuggestions: true,
                AutoApplyConfidenceThreshold: 0.9,
                AutoApplyAllowedChangeTypesObject: [
                    { changeType: 'Status', minConfidence: 0.5, entityNames: ['MJ: Tasks'] },
                ],
            });

            const combined = engine.IntersectPolicies([parent, child]);
            expect(combined).not.toBeNull();
            expect(combined!.AutoApplyAllowedChangeTypesObject).toEqual([
                { changeType: 'Status', minConfidence: 0.9, entityNames: ['MJ: Tasks'] },
            ]);
            // Confidence 0.7 must NOT auto-apply against the intersected policy
            expect(
                EvaluateFieldSuggestionAutoApplyPolicy({
                    policy: combined,
                    isOwnTask: true,
                    confidence: 0.7,
                    changeType: 'Status',
                    entityName: 'MJ: Tasks',
                }).allowed
            ).toBe(false);

            // Parent with null threshold drops rule even if child sets minConfidence
            const nullParent = makePolicy({
                AutoApplyOwnTaskSuggestions: true,
                AutoApplyConfidenceThreshold: null,
                AutoApplyAllowedChangeTypesObject: [{ changeType: 'Status' }],
            });
            const combinedFailClosed = engine.IntersectPolicies([nullParent, child]);
            expect(combinedFailClosed!.AutoApplyAllowedChangeTypesObject).toEqual([]);
        });
    });
});
