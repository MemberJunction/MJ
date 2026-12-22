/**
 * @fileoverview Database telemetry source readers for the Canon Health Scorecard
 * (Wave 7 / Slice 3): graph-scoped `MJ: AI Agent Context Items` metrics and latest
 * frozen visibility security test results from `MJ: Test Runs` (`IT211`).
 *
 * @module @memberjunction/core-actions
 */

import { RunView, type IMetadataProvider, type RunViewParams, type UserInfo } from '@memberjunction/core';
import { ComputeCanonCitationShareFromEvents } from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDSet, UUIDsEqual } from '@memberjunction/global';

const CONTEXT_ITEMS_ENTITY = 'MJ: AI Agent Context Items';
const TESTS_ENTITY = 'MJ: Tests';
const TEST_RUNS_ENTITY = 'MJ: Test Runs';

const CONTEXT_ITEMS_CONCEPT_BATCH_SIZE = 200; // Bounds SQL IN clause size across SQL Server and PostgreSQL when scoping context items to one graph
const FROZEN_VISIBILITY_TEST_NAME_PREFIX = 'IT211 - ';

/** Aggregated context-item usage metrics scoped strictly to one graph's approved concepts. */
export interface GraphContextItemMetrics {
    readonly UnusedMemberCount: number;
    readonly CitationShare: number | null;
    readonly CitationSampleSize: number;
}

/** Latest completed frozen visibility test (`IT211`) outcome read from `MJ: Test Runs`. */
export interface FrozenVisibilityTestMeasurement {
    readonly LeakCount: number;
    readonly TestRunID: string;
    readonly TestName: string;
    readonly Status: string;
    readonly PassedChecks: number | null;
    readonly FailedChecks: number | null;
    readonly TotalChecks: number | null;
    readonly CompletedAt: string | null;
}

/**
 * Loads `MJ: AI Agent Context Items` within the scorecard window filtered strictly to
 * `approvedConceptIds` (batched `[GraphConceptID] IN (...)` so no other graph's telemetry is
 * scanned). Throws when a database read fails.
 */
export async function LoadGraphContextItemMetrics(
    approvedConceptIds: readonly string[],
    cutoffIso: string,
    evaluationUser: UserInfo,
    provider: IMetadataProvider,
): Promise<GraphContextItemMetrics> {
    const approvedSet = new UUIDSet();
    const uniqueConceptIds: string[] = [];
    for (const rawId of approvedConceptIds) {
        if (typeof rawId !== 'string') {
            continue;
        }
        const trimmed = rawId.trim();
        if (trimmed.length === 0 || approvedSet.Has(trimmed)) {
            continue;
        }
        approvedSet.Add(trimmed);
        uniqueConceptIds.push(trimmed);
    }

    if (
        uniqueConceptIds.length === 0 ||
        typeof provider.EntityByName !== 'function' ||
        !provider.EntityByName(CONTEXT_ITEMS_ENTITY)
    ) {
        return {
            UnusedMemberCount: uniqueConceptIds.length,
            CitationShare: null,
            CitationSampleSize: 0,
        };
    }

    const rv = RunView.FromMetadataProvider(provider);
    const batchParams: RunViewParams[] = [];
    for (let i = 0; i < uniqueConceptIds.length; i += CONTEXT_ITEMS_CONCEPT_BATCH_SIZE) {
        const batch = uniqueConceptIds.slice(i, i + CONTEXT_ITEMS_CONCEPT_BATCH_SIZE);
        const inList = batch.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        batchParams.push({
            EntityName: CONTEXT_ITEMS_ENTITY,
            ExtraFilter: `[GraphConceptID] IN (${inList}) AND [__mj_CreatedAt] >= '${EscapeSQLString(cutoffIso)}'`,
            Fields: ['GraphConceptID', 'EventType'],
            ResultType: 'simple',
            IgnoreMaxRows: true,
        });
    }

    type ContextItemRow = {
        GraphConceptID: string | null;
        EventType: string | null;
    };
    const batchResults =
        batchParams.length === 1
            ? [await rv.RunView<ContextItemRow>(batchParams[0], evaluationUser)]
            : await rv.RunViews<ContextItemRow>(batchParams, evaluationUser);

    const usedIds = new UUIDSet();
    let injectedApproved = 0;
    let citedApproved = 0;

    for (const ctxRes of batchResults) {
        if (!ctxRes.Success) {
            throw new Error(
                `LoadGraphContextItemMetrics failed reading ${CONTEXT_ITEMS_ENTITY}: ${ctxRes.ErrorMessage || 'unknown error'}`,
            );
        }
        for (const item of ctxRes.Results ?? []) {
            if (!item.GraphConceptID || !approvedSet.Has(item.GraphConceptID)) {
                continue;
            }
            if (item.EventType === 'Injected' || item.EventType === 'Cited') {
                usedIds.Add(item.GraphConceptID);
            }
            if (item.EventType === 'Injected') {
                injectedApproved += 1;
            } else if (item.EventType === 'Cited') {
                citedApproved += 1;
            }
        }
    }

    const unusedMemberCount = uniqueConceptIds.filter((id) => !usedIds.Has(id)).length;
    const { CitationShare: citationShare, SampleSize: totalSupplied } = ComputeCanonCitationShareFromEvents(
        injectedApproved,
        citedApproved,
    );

    return {
        UnusedMemberCount: unusedMemberCount,
        CitationShare: citationShare,
        CitationSampleSize: totalSupplied,
    };
}

/**
 * Reads the latest completed `MJ: Test Runs` record for the frozen visibility security test suite
 * (`IT211`) so the scorecard can report a real measured `Visibility Leaks` count whenever `IT211`
 * has been recorded in this database. Returns `null` when no completed `IT211` run exists.
 */
export async function LoadLatestFrozenVisibilityTestResult(
    evaluationUser: UserInfo,
    provider: IMetadataProvider,
): Promise<FrozenVisibilityTestMeasurement | null> {
    if (
        typeof provider.EntityByName !== 'function' ||
        !provider.EntityByName(TESTS_ENTITY) ||
        !provider.EntityByName(TEST_RUNS_ENTITY)
    ) {
        return null;
    }

    const rv = RunView.FromMetadataProvider(provider);
    const testsRes = await rv.RunView<{ ID: string; Name: string }>(
        {
            EntityName: TESTS_ENTITY,
            ExtraFilter: `[Name] LIKE '${EscapeSQLString(FROZEN_VISIBILITY_TEST_NAME_PREFIX)}%'`,
            Fields: ['ID', 'Name'],
            MaxRows: 5,
            ResultType: 'simple',
        },
        evaluationUser,
    );
    if (!testsRes.Success) {
        throw new Error(
            `LoadLatestFrozenVisibilityTestResult failed reading ${TESTS_ENTITY}: ${testsRes.ErrorMessage || 'unknown error'}`,
        );
    }
    const matchingTests = Array.isArray(testsRes.Results) ? testsRes.Results : [];
    if (matchingTests.length === 0) {
        return null;
    }

    const testIdsIn = matchingTests.map((t) => `'${EscapeSQLString(t.ID)}'`).join(', ');
    const runsRes = await rv.RunView<{
        ID: string;
        TestID: string;
        Test?: string | null;
        Status: string;
        PassedChecks: number | null;
        FailedChecks: number | null;
        TotalChecks: number | null;
        CompletedAt: Date | string | null;
    }>(
        {
            EntityName: TEST_RUNS_ENTITY,
            ExtraFilter: `[TestID] IN (${testIdsIn}) AND [Status] IN ('Passed', 'Failed', 'Error', 'Timeout')`,
            OrderBy: 'CompletedAt DESC, __mj_CreatedAt DESC',
            MaxRows: 1,
            Fields: ['ID', 'TestID', 'Test', 'Status', 'PassedChecks', 'FailedChecks', 'TotalChecks', 'CompletedAt'],
            ResultType: 'simple',
            BypassCache: true,
        },
        evaluationUser,
    );
    if (!runsRes.Success) {
        throw new Error(
            `LoadLatestFrozenVisibilityTestResult failed reading ${TEST_RUNS_ENTITY}: ${runsRes.ErrorMessage || 'unknown error'}`,
        );
    }
    const latest = Array.isArray(runsRes.Results) ? runsRes.Results[0] : undefined;
    if (!latest || (latest.Status !== 'Passed' && latest.Status !== 'Failed')) {
        return null;
    }

    const failedChecks = typeof latest.FailedChecks === 'number' && Number.isFinite(latest.FailedChecks)
        ? latest.FailedChecks
        : null;
    const passedChecks = typeof latest.PassedChecks === 'number' && Number.isFinite(latest.PassedChecks)
        ? latest.PassedChecks
        : null;
    const totalChecks = typeof latest.TotalChecks === 'number' && Number.isFinite(latest.TotalChecks)
        ? latest.TotalChecks
        : null;
    const leakCount =
        latest.Status === 'Passed' && (failedChecks === null || failedChecks === 0)
            ? 0
            : Math.max(1, failedChecks ?? 1);
    const matchedTestName =
        latest.Test?.trim() ||
        matchingTests.find((t) => UUIDsEqual(t.ID, latest.TestID))?.Name ||
        'IT211';

    return {
        LeakCount: leakCount,
        TestRunID: latest.ID,
        TestName: matchedTestName,
        Status: latest.Status,
        PassedChecks: passedChecks,
        FailedChecks: failedChecks,
        TotalChecks: totalChecks,
        CompletedAt:
            latest.CompletedAt instanceof Date
                ? latest.CompletedAt.toISOString()
                : typeof latest.CompletedAt === 'string'
                  ? latest.CompletedAt
                  : null,
    };
}
