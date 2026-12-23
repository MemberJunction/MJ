import { describe, expect, it } from 'vitest';
import {
    AttachRunawayCheckpointToRunData,
    BuildCheckpointTrustStatePatch,
    ExtractRunawayCheckpointFromRunData,
    RUNAWAY_CHECKPOINT_SCHEMA_VERSION,
    ValidateRunawayCheckpoint,
    type RunawayCheckpointState,
    type RunawayCheckpointTrustState,
    type RunawayJsonObject,
} from '../runaway-governance';
import { BuildTaskSecurityEnvelope } from '../task-graph/task-security-envelope';

function createBaseCheckpoint(trustState?: RunawayCheckpointTrustState): RunawayCheckpointState {
    return {
        SchemaVersion: RUNAWAY_CHECKPOINT_SCHEMA_VERSION,
        CheckpointID: 'cp-item-1',
        AgentRunID: 'run-item-1',
        AgentID: 'agent-item-1',
        AgentName: 'SampleAgent',
        UserID: 'user-a',
        RoutineID: null,
        PausedAtISO: '2026-01-01T00:00:00.000Z',
        PausedAtMs: 1_767_225_600_000,
        PauseReason: 'BudgetExceeded',
        Summary: 'Paused after budget threshold',
        CompletedStepCount: 2,
        CompletedStepIDs: ['step-1', 'step-2'],
        CompletedPromptTurns: 2,
        CompletedNodeIDs: ['node-1'],
        ConversationMessages: [{ Role: 'user', Content: 'Process item-1' }],
        InFlightPayload: { item: 'item-1' },
        Scratchpad: { notes: 'working', tasks: [] },
        NextStepSummary: 'Continue',
        PendingStepDecision: null,
        LoopCursor: null,
        Evidence: { RecentStepSummaries: [] },
        CumulativeLedger: {
            RunCostUsd: 0.25,
            RunWallClockMs: 1000,
            RunTokens: 500,
            RoutineCostUsd: 0,
            RoutineWallClockMs: 0,
            UserDailyCostUsd: 0.25,
            UserDailyWallClockMs: 1000,
            PausedWallClockMs: 0,
            PausedIntervals: [],
            DayBucketUTC: '2026-01-01',
            DayBoundaryTimezone: 'UTC',
            AsOfISO: '2026-01-01T00:00:00.000Z',
        },
        HumanApproval: { Status: 'Pending' },
        ...BuildCheckpointTrustStatePatch(trustState),
    };
}

describe('ValidateRunawayCheckpoint trust state hydration', () => {
    it('preserves UntrustedExternalSender, ParentRunTainted, SecurityEnvelope, and TaintedSources across serialization and re-persistence', () => {
        const envelope = BuildTaskSecurityEnvelope({
            BoundActionParams: {
                '00000000-0000-0000-0000-000000000001': { tenant: 'org-a' },
            },
            AudienceReaderUserIDs: ['user-a', 'user-b'],
            RunScope: {
                PrimaryScopeEntityName: 'Accounts',
                PrimaryScopeRecordID: 'acct-1',
                SecondaryScopes: { region: 'us-east' },
                SearchScopeIDs: ['scope-1'],
            },
            CallerTenantContext: {
                TenantID: 'tenant-a',
                Source: 'header',
            },
            IsRunTainted: true,
            UntrustedExternalSender: true,
        });
        expect(envelope).toBeDefined();

        const checkpoint = createBaseCheckpoint({
            UntrustedExternalSender: true,
            ParentRunTainted: true,
            SecurityEnvelope: envelope,
            TaintedSources: [
                { stepNumber: 1, sourceName: 'action:fetch-item', trustLevel: 'Untrusted' },
                { stepNumber: 2, sourceName: 'client-tool:read-note', trustLevel: 'SemiTrusted' },
            ],
        });

        const persistedData = AttachRunawayCheckpointToRunData(null, checkpoint);
        const hydrated = ExtractRunawayCheckpointFromRunData(persistedData);

        expect(hydrated).not.toBeNull();
        expect(hydrated?.UntrustedExternalSender).toBe(true);
        expect(hydrated?.ParentRunTainted).toBe(true);
        expect(hydrated?.SecurityEnvelope).toEqual(envelope);
        expect(hydrated?.TaintedSources).toEqual([
            { stepNumber: 1, sourceName: 'action:fetch-item', trustLevel: 'Untrusted' },
            { stepNumber: 2, sourceName: 'client-tool:read-note', trustLevel: 'SemiTrusted' },
        ]);

        // Re-persisting after approval update keeps trust fields intact
        const approved: RunawayCheckpointState = {
            ...hydrated!,
            HumanApproval: {
                ...hydrated!.HumanApproval,
                Status: 'Approved',
                ApprovedByUserID: 'user-a',
            },
        };
        const repersistedData = AttachRunawayCheckpointToRunData(persistedData, approved);
        const rehydrated = ExtractRunawayCheckpointFromRunData(repersistedData);
        expect(rehydrated?.HumanApproval.Status).toBe('Approved');
        expect(rehydrated?.UntrustedExternalSender).toBe(true);
        expect(rehydrated?.ParentRunTainted).toBe(true);
        expect(rehydrated?.SecurityEnvelope).toEqual(envelope);
        expect(rehydrated?.TaintedSources).toEqual(checkpoint.TaintedSources);
    });

    it('keeps optional trust fields absent when not present on persisted checkpoint', () => {
        const checkpoint = createBaseCheckpoint();
        const persistedData = AttachRunawayCheckpointToRunData(null, checkpoint);
        const hydrated = ExtractRunawayCheckpointFromRunData(persistedData);

        expect(hydrated).not.toBeNull();
        expect(hydrated?.UntrustedExternalSender).toBeUndefined();
        expect(hydrated?.ParentRunTainted).toBeUndefined();
        expect(hydrated?.SecurityEnvelope).toBeUndefined();
        expect(hydrated?.TaintedSources).toBeUndefined();
    });

    it('returns null when persisted SecurityEnvelope is malformed', () => {
        const base = JSON.parse(JSON.stringify(createBaseCheckpoint())) as RunawayJsonObject;

        expect(ValidateRunawayCheckpoint({ ...base, SecurityEnvelope: 'not-an-object' })).toBeNull();
        expect(
            ValidateRunawayCheckpoint({
                ...base,
                SecurityEnvelope: { Version: 99, IsRunTainted: true },
            })
        ).toBeNull();
        expect(
            ValidateRunawayCheckpoint({
                ...base,
                SecurityEnvelope: { Version: 1, IsRunTainted: true, UnexpectedField: 'x' },
            })
        ).toBeNull();
        expect(
            ValidateRunawayCheckpoint({
                ...base,
                SecurityEnvelope: { Version: 1, IsRunTainted: 'yes' },
            })
        ).toBeNull();
    });

    it('returns null when persisted trust flags or TaintedSources entries are malformed', () => {
        const base = JSON.parse(JSON.stringify(createBaseCheckpoint())) as RunawayJsonObject;

        expect(ValidateRunawayCheckpoint({ ...base, UntrustedExternalSender: 'yes' })).toBeNull();
        expect(ValidateRunawayCheckpoint({ ...base, ParentRunTainted: 1 })).toBeNull();
        expect(ValidateRunawayCheckpoint({ ...base, TaintedSources: 'not-an-array' })).toBeNull();
        expect(
            ValidateRunawayCheckpoint({
                ...base,
                TaintedSources: [{ stepNumber: 1, sourceName: 'action:fetch-item', trustLevel: 'Trusted' }],
            })
        ).toBeNull();
        expect(
            ValidateRunawayCheckpoint({
                ...base,
                TaintedSources: [{ stepNumber: 1, sourceName: '', trustLevel: 'Untrusted' }],
            })
        ).toBeNull();
    });
});
