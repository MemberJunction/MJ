/**
 * Unit, differential, invariant, and Blocking DesignQualityGate AST tests for
 * {@link RecordSetStateTransitions} and {@link RecordSetProcessor}.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    ArraySource,
    IProcessRunTracker,
    ProcessCursor,
    ProcessRunSummary,
    RecordRef,
    RecordResult,
    RunCounts,
    RunHandle,
} from '@memberjunction/record-set-processor-base';
import { RecordSetProcessor } from '../RecordSetProcessor';
import { NoOpTracker } from '../trackers/NoOpTracker';
import { WatermarkService, type WatermarkDecision } from '../watermark/WatermarkService';
import {
    ApplyBatchOutcome,
    BuildProcessRunSummary,
    ComputeBatchRequestSize,
    ComputeWaveSize,
    EvaluateCircuitBreaker,
    EvaluateStopDecision,
    NormalizeRunOptions,
    ResolveFinalRunOutcome,
    ResolveWriteBackFields,
    ShouldAdvanceWatermark,
    ShouldReadWatermarks,
    type RunTallyState,
} from '../RecordSetStateTransitions';

const USER = {} as UserInfo;
const PROVIDER = {} as IMetadataProvider;
const ZERO_COUNTS: RunCounts = { Processed: 0, Success: 0, Error: 0, Skipped: 0 };
const ZERO_TALLY: RunTallyState = { WatermarkSkipped: 0, RejectedInvalid: 0 };

const makeRecs = (n: number): RecordRef[] =>
    Array.from({ length: n }, (_, i) => ({ EntityID: 'E', RecordID: `r${i}` }));

const createAbortOnSaveTracker = (
    runId: string,
    controller: AbortController,
    abortReason: string,
    saved: Array<{ ID: string; Status: RecordResult['Status'] }>
): IProcessRunTracker => ({
    BeginRun: async () => ({ ProcessRunID: runId }),
    RecordResult: async (_h, rec, res) => {
        saved.push({ ID: rec.RecordID, Status: res.Status });
        if (rec.RecordID === 'r0') {
            controller.abort(abortReason);
        }
    },
    Checkpoint: async () => true,
    CompleteRun: async () => undefined,
    LoadResumeCursor: async () => undefined,
});

function countExecutableStatements(node: ts.Node): number {
    let count = 0;
    const visit = (n: ts.Node): void => {
        if (
            ts.isStatement(n) &&
            !ts.isBlock(n) &&
            !ts.isEmptyStatement(n) &&
            !ts.isInterfaceDeclaration(n) &&
            !ts.isTypeAliasDeclaration(n)
        ) {
            count++;
        }
        ts.forEachChild(n, visit);
    };
    visit(node);
    return count;
}

function computeCognitiveComplexity(fnNode: ts.FunctionLikeDeclarationBase): number {
    let score = 0;
    const walk = (n: ts.Node, nesting: number): void => {
        let inc = 0;
        let nestInc = 0;
        if (
            ts.isIfStatement(n) ||
            ts.isForStatement(n) ||
            ts.isForInStatement(n) ||
            ts.isForOfStatement(n) ||
            ts.isWhileStatement(n) ||
            ts.isDoStatement(n) ||
            ts.isCatchClause(n) ||
            ts.isSwitchStatement(n) ||
            ts.isConditionalExpression(n)
        ) {
            inc = 1 + nesting;
            nestInc = 1;
        } else if (
            ts.isBinaryExpression(n) &&
            (n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
                n.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
                n.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
        ) {
            inc = 1;
        } else if ((ts.isArrowFunction(n) || ts.isFunctionExpression(n)) && n !== fnNode) {
            nestInc = 1;
        }
        score += inc;
        ts.forEachChild(n, (child) => {
            if (ts.isIfStatement(n) && child === n.elseStatement) {
                score += 1;
                if (ts.isIfStatement(child)) {
                    ts.forEachChild(child, (grand) => walk(grand, nesting + 1));
                } else {
                    walk(child, nesting + 1);
                }
                return;
            }
            walk(child, nesting + nestInc);
        });
    };
    if (fnNode.body) {
        walk(fnNode.body, 0);
    }
    return score;
}

function analyzeFileFunctions(filePath: string): {
    SourceFile: ts.SourceFile;
    TotalStatements: number;
    TotalCognitive: number;
    Functions: Array<{ Name: string; Cognitive: number; Statements: number; Node: ts.FunctionLikeDeclarationBase }>;
} {
    const sourceText = fs.readFileSync(filePath, 'utf8');
    const sourceFile = ts.createSourceFile(path.basename(filePath), sourceText, ts.ScriptTarget.Latest, true);
    const functions: Array<{ Name: string; Cognitive: number; Statements: number; Node: ts.FunctionLikeDeclarationBase }> = [];
    let totalCognitive = 0;

    const visit = (n: ts.Node): void => {
        if ((ts.isMethodDeclaration(n) || ts.isFunctionDeclaration(n)) && n.name && n.body) {
            const cognitive = computeCognitiveComplexity(n);
            const statements = countExecutableStatements(n.body);
            totalCognitive += cognitive;
            functions.push({ Name: n.name.getText(sourceFile), Cognitive: cognitive, Statements: statements, Node: n });
        }
        ts.forEachChild(n, visit);
    };
    visit(sourceFile);

    return {
        SourceFile: sourceFile,
        TotalStatements: countExecutableStatements(sourceFile),
        TotalCognitive: totalCognitive,
        Functions: functions,
    };
}

function normalizedExecutableTokens(filePath: string): string[] {
    const text = fs.readFileSync(filePath, 'utf8');
    const sf = ts.createSourceFile(path.basename(filePath), text, ts.ScriptTarget.Latest, true);
    const tokens: string[] = [];
    const collect = (n: ts.Node): void => {
        if (ts.isImportDeclaration(n) || ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n)) {
            return;
        }
        if (n.getChildCount(sf) === 0) {
            if (ts.isIdentifier(n)) {
                tokens.push('ID');
            } else if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) {
                tokens.push('STR');
            } else if (ts.isNumericLiteral(n)) {
                tokens.push('NUM');
            } else {
                const raw = n.getText(sf).trim();
                if (raw.length > 0) {
                    tokens.push(raw);
                }
            }
            return;
        }
        for (const child of n.getChildren(sf)) {
            collect(child);
        }
    };
    collect(sf);
    return tokens;
}

describe('RecordSetStateTransitions (pure zero-I/O state machine)', () => {
    describe('ApplyBatchOutcome', () => {
        it('tallies Succeeded, Skipped, Failed, RejectedInvalid, and WatermarkSkipped immutably', () => {
            const inputCounts: RunCounts = { Processed: 1, Success: 1, Error: 0, Skipped: 0 };
            const inputTally: RunTallyState = { WatermarkSkipped: 0, RejectedInvalid: 0 };

            const next = ApplyBatchOutcome({
                Counts: inputCounts,
                Tally: inputTally,
                WatermarkSkippedCount: 2,
                RunSignalAborted: false,
                DryRun: false,
                RecordProcessID: 'RP-1',
                EntityID: 'E-1',
                Items: [
                    {
                        Record: { EntityID: 'E-1', RecordID: 'r1', DeliveryID: 'del-1', Attempt: 2 },
                        Result: { Status: 'Succeeded' },
                        HasResult: true,
                        FallbackDurationMs: 12,
                        BasisHash: 'hash-r1',
                    },
                    {
                        Record: { EntityID: 'E-1', RecordID: 'r2' },
                        Result: { Status: 'Failed', FailureKind: 'RejectedInvalid', ErrorMessage: 'invalid' },
                        HasResult: true,
                        FallbackDurationMs: 8,
                        BasisHash: 'hash-r2',
                    },
                    {
                        Record: { EntityID: 'E-1', RecordID: 'r3' },
                        Result: { Status: 'Skipped', DurationMs: 0 },
                        HasResult: true,
                        FallbackDurationMs: 5,
                        BasisHash: 'hash-r3',
                    },
                ],
            });

            // Input state remains untouched (pure transition)
            expect(inputCounts).toEqual({ Processed: 1, Success: 1, Error: 0, Skipped: 0 });
            expect(inputTally).toEqual({ WatermarkSkipped: 0, RejectedInvalid: 0 });

            expect(next.Counts).toEqual({ Processed: 6, Success: 2, Error: 1, Skipped: 3 });
            expect(next.Tally).toEqual({ WatermarkSkipped: 2, RejectedInvalid: 1 });
            expect(next.Settled).toHaveLength(3);
            expect(next.Settled[0]).toMatchObject({
                AdvanceWatermark: true,
                Result: { Status: 'Succeeded', DurationMs: 12, DeliveryID: 'del-1', AttemptCount: 2 },
            });
            expect(next.Settled[1].AdvanceWatermark).toBe(false);
            expect(next.Settled[2].AdvanceWatermark).toBe(false);
        });

        it('suppresses missing and failed results when RunSignalAborted is true while keeping Succeeded/Skipped', () => {
            const next = ApplyBatchOutcome({
                Counts: ZERO_COUNTS,
                Tally: ZERO_TALLY,
                WatermarkSkippedCount: 0,
                RunSignalAborted: true,
                DryRun: false,
                RecordProcessID: 'RP-1',
                EntityID: 'E-1',
                Items: [
                    {
                        Record: { EntityID: 'E-1', RecordID: 'r1' },
                        Result: { Status: 'Succeeded' },
                        HasResult: true,
                        FallbackDurationMs: 1,
                        BasisHash: 'h1',
                    },
                    {
                        Record: { EntityID: 'E-1', RecordID: 'r2' },
                        Result: { Status: 'Failed', ErrorMessage: 'aborted mid-flight' },
                        HasResult: true,
                        FallbackDurationMs: 1,
                        BasisHash: 'h2',
                    },
                    {
                        Record: { EntityID: 'E-1', RecordID: 'r3' },
                        Result: undefined,
                        HasResult: false,
                        FallbackDurationMs: 1,
                    },
                ],
            });

            expect(next.Counts).toEqual({ Processed: 1, Success: 1, Error: 0, Skipped: 0 });
            expect(next.Settled.map((s) => s.Record.RecordID)).toEqual(['r1']);
        });

        it('downgrades per-record lease/cancel aborts to Skipped without incrementing Error', () => {
            const controller = new AbortController();
            controller.abort('LeaseLost');

            const next = ApplyBatchOutcome({
                Counts: ZERO_COUNTS,
                Tally: ZERO_TALLY,
                WatermarkSkippedCount: 0,
                RunSignalAborted: false,
                Items: [
                    {
                        Record: { EntityID: 'E-1', RecordID: 'r0', Signal: controller.signal, DeliveryID: 'del-0' },
                        HasResult: false,
                        FallbackDurationMs: 99,
                        PreStartRecordAborted: true,
                    },
                    {
                        Record: { EntityID: 'E-1', RecordID: 'r1', Signal: controller.signal, DeliveryID: 'del-1' },
                        Result: { Status: 'Failed', ErrorMessage: 'cancelled' },
                        HasResult: true,
                        FallbackDurationMs: 10,
                    },
                ],
            });

            expect(next.Counts).toEqual({ Processed: 2, Success: 0, Error: 0, Skipped: 2 });
            expect(next.Settled[0].Result).toMatchObject({ Status: 'Skipped', DurationMs: 0, DeliveryID: 'del-0' });
            expect(next.Settled[1].Result).toMatchObject({ Status: 'Skipped', DurationMs: 10, DeliveryID: 'del-1' });
        });
    });

    describe('EvaluateCircuitBreaker', () => {
        it('uses attempted = Processed - WatermarkSkipped and strictly exceeds threshold', () => {
            expect(
                EvaluateCircuitBreaker({
                    Counts: { Processed: 27, Success: 0, Error: 2, Skipped: 25 },
                    WatermarkSkipped: 25,
                    ErrorThresholdPercent: 20,
                })
            ).toMatchObject({
                Tripped: true,
                Attempted: 2,
                ErrorRatePercent: 100,
                ErrorMessage: 'Circuit breaker: error rate 100.0% of 2 attempted records exceeded 20%',
            });

            // Boundary: 1/5 = 20.0% is NOT > 20%
            expect(
                EvaluateCircuitBreaker({
                    Counts: { Processed: 5, Success: 4, Error: 1, Skipped: 0 },
                    WatermarkSkipped: 0,
                    ErrorThresholdPercent: 20,
                })
            ).toMatchObject({ Tripped: false, Attempted: 5, ErrorRatePercent: 20 });

            // Zero attempted never divides by zero
            expect(
                EvaluateCircuitBreaker({
                    Counts: { Processed: 5, Success: 0, Error: 0, Skipped: 5 },
                    WatermarkSkipped: 5,
                    ErrorThresholdPercent: 0,
                })
            ).toEqual({ Tripped: false, Attempted: 0, ErrorRatePercent: 0 });
        });
    });

    describe('EvaluateStopDecision', () => {
        it('holds cursor on SignalAborted and formats Error/string/default reasons', () => {
            expect(
                EvaluateStopDecision({
                    SignalAborted: true,
                    SignalReason: new Error('lease lost'),
                })
            ).toEqual({
                ShouldStop: true,
                ShouldAdvanceCursor: false,
                Status: 'Paused',
                ErrorMessage: 'Stopped: lease lost',
            });

            expect(
                EvaluateStopDecision({
                    SignalAborted: true,
                    SignalReason: 'shutting down',
                })
            ).toMatchObject({
                ShouldStop: true,
                ShouldAdvanceCursor: false,
                Status: 'Paused',
                ErrorMessage: 'Stopped: shutting down',
            });

            expect(
                EvaluateStopDecision({
                    SignalAborted: true,
                })
            ).toMatchObject({
                ShouldStop: true,
                ShouldAdvanceCursor: false,
                Status: 'Paused',
                ErrorMessage: 'Stopped: stop signal',
            });
        });

        it('handles OnBeforeBatch refusal, Checkpoint false, OnAfterBatch refusal, and continue', () => {
            expect(
                EvaluateStopDecision({
                    SignalAborted: false,
                    BeforeBatchVerdict: { Continue: false, Reason: 'daily spend ceiling' },
                })
            ).toEqual({
                ShouldStop: true,
                ShouldAdvanceCursor: false,
                Status: 'Paused',
                ErrorMessage: 'Auto-paused: daily spend ceiling',
            });

            expect(
                EvaluateStopDecision({
                    SignalAborted: false,
                    CheckpointContinue: false,
                })
            ).toEqual({
                ShouldStop: true,
                ShouldAdvanceCursor: true,
                Status: 'Paused',
            });

            expect(
                EvaluateStopDecision({
                    SignalAborted: false,
                    CheckpointContinue: true,
                    AfterBatchVerdict: { Continue: false, Reason: 'cost cap' },
                })
            ).toEqual({
                ShouldStop: true,
                ShouldAdvanceCursor: true,
                Status: 'Paused',
                ErrorMessage: 'Auto-paused: cost cap',
            });

            expect(
                EvaluateStopDecision({
                    SignalAborted: false,
                    CheckpointContinue: true,
                    AfterBatchVerdict: { Continue: true },
                })
            ).toEqual({
                ShouldStop: false,
                ShouldAdvanceCursor: true,
            });
        });

        it('uses default auto-pause messages when BeforeBatchVerdict or AfterBatchVerdict Reason is empty string', () => {
            expect(
                EvaluateStopDecision({
                    SignalAborted: false,
                    BeforeBatchVerdict: { Continue: false, Reason: '' },
                })
            ).toEqual({
                ShouldStop: true,
                ShouldAdvanceCursor: false,
                Status: 'Paused',
                ErrorMessage: 'Auto-paused: pre-batch gate refused',
            });

            expect(
                EvaluateStopDecision({
                    SignalAborted: false,
                    CheckpointContinue: true,
                    AfterBatchVerdict: { Continue: false, Reason: '' },
                })
            ).toEqual({
                ShouldStop: true,
                ShouldAdvanceCursor: true,
                Status: 'Paused',
                ErrorMessage: 'Auto-paused: budget exceeded',
            });
        });
    });

    describe('ShouldAdvanceWatermark & ShouldReadWatermarks', () => {
        it('only advances watermarks for Succeeded non-DryRun records with BasisHash, RecordProcessID, and EntityID', () => {
            expect(
                ShouldAdvanceWatermark({
                    Status: 'Succeeded',
                    DryRun: false,
                    BasisHash: 'h1',
                    RecordProcessID: 'RP-1',
                    EntityID: 'E-1',
                })
            ).toBe(true);

            expect(
                ShouldAdvanceWatermark({
                    Status: 'Succeeded',
                    DryRun: true,
                    BasisHash: 'h1',
                    RecordProcessID: 'RP-1',
                    EntityID: 'E-1',
                })
            ).toBe(false);

            expect(
                ShouldAdvanceWatermark({
                    Status: 'Failed',
                    DryRun: false,
                    BasisHash: 'h1',
                    RecordProcessID: 'RP-1',
                    EntityID: 'E-1',
                })
            ).toBe(false);

            expect(
                ShouldAdvanceWatermark({
                    Status: 'Skipped',
                    DryRun: false,
                    BasisHash: 'h1',
                    RecordProcessID: 'RP-1',
                    EntityID: 'E-1',
                })
            ).toBe(false);

            expect(
                ShouldAdvanceWatermark({
                    Status: 'Succeeded',
                    DryRun: false,
                    BasisHash: undefined,
                    RecordProcessID: 'RP-1',
                    EntityID: 'E-1',
                })
            ).toBe(false);
        });

        it('reads watermarks only when RecordProcessID & EntityID exist and (SkipUnchanged || !DryRun)', () => {
            expect(ShouldReadWatermarks({ RecordProcessID: 'RP', EntityID: 'E', SkipUnchanged: false, DryRun: false })).toBe(true);
            expect(ShouldReadWatermarks({ RecordProcessID: 'RP', EntityID: 'E', SkipUnchanged: true, DryRun: true })).toBe(true);
            expect(ShouldReadWatermarks({ RecordProcessID: 'RP', EntityID: 'E', SkipUnchanged: false, DryRun: true })).toBe(false);
            expect(ShouldReadWatermarks({ RecordProcessID: undefined, EntityID: 'E', SkipUnchanged: true })).toBe(false);
        });
    });

    describe('Wave/concurrency/final-outcome helpers', () => {
        it('clamps ComputeBatchRequestSize and ComputeWaveSize safely', () => {
            expect(ComputeBatchRequestSize(10, undefined, 50)).toBe(10);
            expect(ComputeBatchRequestSize(10, 15, 10)).toBe(5);
            expect(ComputeBatchRequestSize(10, 15, 15)).toBe(0);
            expect(ComputeBatchRequestSize(10, 15, 20)).toBe(0);

            expect(ComputeWaveSize(undefined)).toBe(1);
            expect(ComputeWaveSize(0)).toBe(1);
            expect(ComputeWaveSize(4.9)).toBe(4);
        });

        it('applies FailRunOnRecordError only when Completed with errors', () => {
            expect(
                ResolveFinalRunOutcome({
                    Status: 'Completed',
                    Counts: { Processed: 10, Success: 9, Error: 1, Skipped: 0 },
                    Tally: { WatermarkSkipped: 0, RejectedInvalid: 1 },
                    FailRunOnRecordError: true,
                })
            ).toEqual({
                Status: 'Failed',
                ErrorMessage: '1 of 10 attempted records failed (1 rejected by output constraints)',
            });

            expect(
                ResolveFinalRunOutcome({
                    Status: 'Failed',
                    ErrorMessage: 'Circuit breaker tripped',
                    Counts: { Processed: 2, Success: 0, Error: 2, Skipped: 0 },
                    Tally: ZERO_TALLY,
                    FailRunOnRecordError: true,
                })
            ).toEqual({
                Status: 'Failed',
                ErrorMessage: 'Circuit breaker tripped',
            });
        });
    });
});

describe('Differential & tla-ts Invariant Verification against RecordSetProcessor', () => {
    afterEach(() => vi.restoreAllMocks());

    it('Invariant 1 (Concurrency & MaxRecords): wave batching never exceeds MaxRecords and matches pure ComputeBatchRequestSize', async () => {
        const requestedSizes: number[] = [];
        let cursor = 0;
        const totalItems = 17;
        const batchSize = 4;
        const maxRecords = 10;

        const source = {
            Describe: () => ({ SourceType: 'Array' as const, EntityID: 'E' }),
            NextBatch: async (_c: ProcessCursor | undefined, reqSize: number) => {
                requestedSizes.push(reqSize);
                const slice = makeRecs(totalItems).slice(cursor, cursor + reqSize);
                cursor += slice.length;
                return {
                    Records: slice,
                    NextCursor: { Offset: cursor },
                    Exhausted: cursor >= totalItems,
                };
            },
        };

        const result = await RecordSetProcessor.Instance.Process({
            Source: source,
            Processor: {
                MaxConcurrentBatches: 3,
                ProcessRecord: async () => ({ Status: 'Succeeded' }),
                ProcessBatch: async (batch) => batch.map(() => ({ Status: 'Succeeded' })),
            },
            Tracker: new NoOpTracker(),
            ContextUser: USER,
            Provider: PROVIDER,
            BatchSize: batchSize,
            MaxRecords: maxRecords,
        });

        expect(result.Status).toBe('Completed');
        expect(result.Processed).toBe(maxRecords);
        let simulatedConsumed = 0;
        for (const reqSize of requestedSizes) {
            expect(reqSize).toBe(ComputeBatchRequestSize(batchSize, maxRecords, simulatedConsumed));
            simulatedConsumed += reqSize;
        }
        expect(simulatedConsumed).toBe(maxRecords);
    });

    it('Invariant 2 (Non-resumable Cancel/Stop): Signal abort mid-wave holds resume cursor and leaves unreached records ready', async () => {
        const controller = new AbortController();
        const checkpoints: ProcessCursor[] = [];
        const tracker: IProcessRunTracker = {
            BeginRun: async () => ({ ProcessRunID: 'R1' }),
            RecordResult: async () => undefined,
            Checkpoint: async (_h: RunHandle, c: ProcessCursor) => {
                checkpoints.push(c);
                return true;
            },
            CompleteRun: async () => undefined,
            LoadResumeCursor: async () => undefined,
        };

        const result = await RecordSetProcessor.Instance.Process({
            Source: new ArraySource(makeRecs(6), 'E'),
            Processor: {
                MaxConcurrentBatches: 2,
                ProcessRecord: async () => ({ Status: 'Succeeded' }),
                ProcessBatch: async (batch) => {
                    if (batch[0].RecordID === 'r0') {
                        controller.abort('operator cancelled');
                        return new Map([[batch[0].RecordID, { Status: 'Succeeded' }]]);
                    }
                    return new Map();
                },
            },
            Tracker: tracker,
            ContextUser: USER,
            Provider: PROVIDER,
            BatchSize: 3,
            Signal: controller.signal,
        });

        expect(result.Status).toBe('Paused');
        expect(result.ErrorMessage).toBe('Stopped: operator cancelled');
        expect(checkpoints).toHaveLength(0);
    });

    it('Invariant 3 (Watermark Safety): watermark updates match ShouldAdvanceWatermark across Succeeded/Failed/Skipped and DryRun', async () => {
        vi.spyOn(WatermarkService.Instance, 'CheckBatchWatermarks').mockImplementation(async (p) =>
            new Map<string, WatermarkDecision>(p.Records.map((r) => [r.RecordID, { ShouldSkip: false, BasisHash: `h-${r.RecordID}` }]))
        );
        const updatedIds: string[] = [];
        vi.spyOn(WatermarkService.Instance, 'UpdateWatermark').mockImplementation(async (p) => {
            updatedIds.push(p.RecordID);
        });

        const outcomes: Record<string, RecordResult> = {
            r0: { Status: 'Succeeded' },
            r1: { Status: 'Failed', ErrorMessage: 'err' },
            r2: { Status: 'Skipped' },
            r3: { Status: 'Succeeded' },
        };

        const realRun = await RecordSetProcessor.Instance.Process({
            Source: new ArraySource(makeRecs(4), 'E'),
            Processor: { ProcessRecord: async (r) => outcomes[r.RecordID] },
            Tracker: new NoOpTracker(),
            ContextUser: USER,
            Provider: PROVIDER,
            BatchSize: 4,
            ErrorThresholdPercent: 100,
            RecordProcessID: 'RP-1',
            EntityID: 'E',
        });

        expect(realRun.Status).toBe('Completed');
        expect(updatedIds.sort()).toEqual(['r0', 'r3']);
        for (const id of Object.keys(outcomes)) {
            expect(updatedIds.includes(id)).toBe(
                ShouldAdvanceWatermark({
                    Status: outcomes[id].Status,
                    DryRun: false,
                    BasisHash: `h-${id}`,
                    RecordProcessID: 'RP-1',
                    EntityID: 'E',
                })
            );
        }
    });

    it('Invariant 4 (Deterministic Breaker): multi-wave and single-batch runs produce identical breaker verdicts', async () => {
        const statuses: RecordResult[] = [
            { Status: 'Succeeded' },
            { Status: 'Failed', ErrorMessage: 'e1' },
            { Status: 'Succeeded' },
            { Status: 'Failed', ErrorMessage: 'e2' },
            { Status: 'Succeeded' },
            { Status: 'Succeeded' },
        ];
        const runWith = (batchSize: number, maxConcurrentBatches: number) =>
            RecordSetProcessor.Instance.Process({
                Source: new ArraySource(makeRecs(statuses.length), 'E'),
                Processor: {
                    MaxConcurrentBatches: maxConcurrentBatches,
                    ProcessRecord: async (r) => statuses[Number(r.RecordID.slice(1))],
                    ProcessBatch: async (batch) => batch.map((r) => statuses[Number(r.RecordID.slice(1))]),
                },
                Tracker: new NoOpTracker(),
                ContextUser: USER,
                Provider: PROVIDER,
                BatchSize: batchSize,
                ErrorThresholdPercent: 25,
            });

        const singleWave = await runWith(6, 1);
        const multiWave = await runWith(2, 3);
        expect(multiWave.Status).toBe(singleWave.Status);
        expect(multiWave.ErrorMessage).toBe(singleWave.ErrorMessage);
        expect(multiWave.Error).toBe(singleWave.Error);
        expect(multiWave.Success).toBe(singleWave.Success);
    });

    it('Invariant 5 (Gate ordering): circuit breaker and budget gate evaluate cleanly on the same batch', async () => {
        const summaries: ProcessRunSummary[] = [];
        const tracker: IProcessRunTracker = {
            BeginRun: async () => ({ ProcessRunID: 'R2' }),
            RecordResult: async () => undefined,
            Checkpoint: async () => true,
            CompleteRun: async (_h: RunHandle, s: ProcessRunSummary) => {
                summaries.push(s);
            },
            LoadResumeCursor: async () => undefined,
        };

        // When OnAfterBatch pauses, it stops as Paused before the breaker trips on the same wave
        const budgetFirst = await RecordSetProcessor.Instance.Process({
            Source: new ArraySource(makeRecs(4), 'E'),
            Processor: { ProcessRecord: async () => ({ Status: 'Failed', ErrorMessage: 'bad' }) },
            Tracker: tracker,
            ContextUser: USER,
            Provider: PROVIDER,
            BatchSize: 2,
            ErrorThresholdPercent: 10,
            OnAfterBatch: async () => ({ Continue: false, Reason: 'budget exhausted' }),
        });

        expect(budgetFirst.Status).toBe('Paused');
        expect(budgetFirst.ErrorMessage).toContain('budget exhausted');
        expect(summaries[0].Status).toBe('Paused');
    });

    it('normalizes run options cleanly', () => {
        const normalized = NormalizeRunOptions({});
        expect(normalized.BatchSize).toBe(100);
        expect(normalized.MaxConcurrency).toBe(1);
        expect(normalized.ErrorThresholdPercent).toBe(20);
        expect(normalized.DelayMs).toBe(0);
        expect(normalized.ShouldResume).toBe(true);
        expect(ResolveWriteBackFields({ GetWriteBackFields: () => ['A'] })).toEqual(['A']);
        expect(ResolveWriteBackFields({ getWriteBackFields: () => ['B'] })).toEqual(['B']);
        expect(ResolveWriteBackFields({ OutputMapping: { fields: { C: '$.C' } } })).toEqual(['C']);
        expect(ResolveWriteBackFields({})).toBeUndefined();

        const startTime = new Date('2026-01-01T00:00:00Z');
        const endTime = new Date('2026-01-01T00:01:00Z');
        const built = BuildProcessRunSummary({
            RecordProcessID: 'RP-1',
            DryRun: true,
            Status: 'Completed',
            Counts: { Processed: 2, Success: 1, Error: 1, Skipped: 0 },
            Tally: { WatermarkSkipped: 0, RejectedInvalid: 1 },
            Total: 2,
            StartTime: startTime,
            EndTime: endTime,
            CollectedResults: [{ Status: 'Succeeded' }, { Status: 'Failed', FailureKind: 'RejectedInvalid' }],
            Processor: {
                FailRunOnRecordError: true,
                BuildRunSummary: (ctx) => ({ ResultSummary: { Status: ctx.Status }, WouldRefuse: 'needs activation' }),
            },
        });
        expect(built).toMatchObject({
            Status: 'Failed',
            ErrorMessage: '1 of 2 attempted records failed (1 rejected by output constraints)',
            ResultSummary: { Status: 'Failed' },
            WouldRefuse: 'needs activation',
        });
    });

    it('Regression (ProcessBatch run abort during RecordResult): leaves subsequent Failed/missing records unsettled and stops at [1,1,0,0]', async () => {
        const runController = new AbortController();
        const saved: Array<{ ID: string; Status: RecordResult['Status'] }> = [];
        const tracker = createAbortOnSaveTracker('R-ABORT-SAVE', runController, 'abort during save', saved);

        const result = await RecordSetProcessor.Instance.Process({
            Source: new ArraySource(makeRecs(3), 'E'),
            Processor: {
                ProcessRecord: async () => ({ Status: 'Succeeded' }),
                ProcessBatch: async () =>
                    new Map<string, RecordResult>([
                        ['r0', { Status: 'Succeeded' }],
                        ['r1', { Status: 'Failed', ErrorMessage: 'cancelled mid-save' }],
                        // r2 intentionally omitted (missing result)
                    ]),
            },
            Tracker: tracker,
            ContextUser: USER,
            Provider: PROVIDER,
            BatchSize: 3,
            Signal: runController.signal,
        });

        expect(result.Status).toBe('Paused');
        expect(result.ErrorMessage).toBe('Stopped: abort during save');
        expect([result.Processed, result.Success, result.Error, result.Skipped]).toEqual([1, 1, 0, 0]);
        expect(saved).toEqual([{ ID: 'r0', Status: 'Succeeded' }]);
    });

    it('Regression (ProcessBatch lease loss during RecordResult): settles subsequent aborted record as Skipped with Error=0', async () => {
        const r1Controller = new AbortController();
        const saved: Array<{ ID: string; Status: RecordResult['Status'] }> = [];
        const tracker = createAbortOnSaveTracker('R-LEASE-SAVE', r1Controller, 'LeaseLost', saved);

        const batchRecords: RecordRef[] = [
            { EntityID: 'E', RecordID: 'r0' },
            { EntityID: 'E', RecordID: 'r1', Signal: r1Controller.signal },
        ];
        const result = await RecordSetProcessor.Instance.Process({
            Source: new ArraySource(batchRecords, 'E'),
            Processor: {
                ProcessRecord: async () => ({ Status: 'Succeeded' }),
                ProcessBatch: async () =>
                    new Map<string, RecordResult>([
                        ['r0', { Status: 'Succeeded' }],
                        ['r1', { Status: 'Failed', ErrorMessage: 'lease lost during save' }],
                    ]),
            },
            Tracker: tracker,
            ContextUser: USER,
            Provider: PROVIDER,
            BatchSize: 2,
            ErrorThresholdPercent: 10,
        });

        expect(result.Status).toBe('Completed');
        expect([result.Processed, result.Success, result.Error, result.Skipped]).toEqual([2, 1, 0, 1]);
        expect(saved).toEqual([
            { ID: 'r0', Status: 'Succeeded' },
            { ID: 'r1', Status: 'Skipped' },
        ]);
    });

    it('Regression (RecordResult throws mid-batch): does not count unsaved subsequent records or skipped watermark rows', async () => {
        const trackerFailBatch: IProcessRunTracker = {
            BeginRun: async () => ({ ProcessRunID: 'R-THROW-BATCH' }),
            RecordResult: async (_h, rec) => {
                if (rec.RecordID === 'r0') {
                    throw new Error('persist failure on r0');
                }
            },
            Checkpoint: async () => true,
            CompleteRun: async () => undefined,
            LoadResumeCursor: async () => undefined,
        };

        const batchErrRun = await RecordSetProcessor.Instance.Process({
            Source: new ArraySource(makeRecs(3), 'E'),
            Processor: {
                ProcessRecord: async () => ({ Status: 'Succeeded' }),
                ProcessBatch: async (batch) => batch.map(() => ({ Status: 'Succeeded' })),
            },
            Tracker: trackerFailBatch,
            ContextUser: USER,
            Provider: PROVIDER,
            BatchSize: 3,
        });

        expect(batchErrRun.Status).toBe('Failed');
        expect(batchErrRun.Processed).toBe(1);
        expect(batchErrRun.Success).toBe(1);

        vi.spyOn(WatermarkService.Instance, 'CheckBatchWatermarks').mockImplementation(async (p) =>
            new Map<string, WatermarkDecision>(p.Records.map((r) => [r.RecordID, { ShouldSkip: true }]))
        );
        const skipErrRun = await RecordSetProcessor.Instance.Process({
            Source: new ArraySource(makeRecs(3), 'E'),
            Processor: { ProcessRecord: async () => ({ Status: 'Succeeded' }) },
            Tracker: trackerFailBatch,
            ContextUser: USER,
            Provider: PROVIDER,
            BatchSize: 3,
            RecordProcessID: 'RP-1',
            EntityID: 'E',
            SkipUnchanged: true,
        });

        expect(skipErrRun.Status).toBe('Failed');
        expect(skipErrRun.Processed).toBe(1);
        expect(skipErrRun.Skipped).toBe(1);
    });

    it('Regression (OnBeforeBatch on aborted run): skips OnBeforeBatch when Signal is already aborted', async () => {
        const controller = new AbortController();
        controller.abort('already stopped');
        const onBeforeBatch = vi.fn(async () => ({ Continue: true }));

        const preAborted = await RecordSetProcessor.Instance.Process({
            Source: new ArraySource(makeRecs(3), 'E'),
            Processor: { ProcessRecord: async () => ({ Status: 'Succeeded' }) },
            Tracker: new NoOpTracker(),
            ContextUser: USER,
            Provider: PROVIDER,
            Signal: controller.signal,
            OnBeforeBatch: onBeforeBatch,
        });

        expect(preAborted.Status).toBe('Paused');
        expect(preAborted.ErrorMessage).toBe('Stopped: already stopped');
        expect(onBeforeBatch).not.toHaveBeenCalled();
    });

    it('Regression (empty GateVerdict.Reason): falls back to default Auto-paused messages in Process', async () => {
        const beforePaused = await RecordSetProcessor.Instance.Process({
            Source: new ArraySource(makeRecs(2), 'E'),
            Processor: { ProcessRecord: async () => ({ Status: 'Succeeded' }) },
            Tracker: new NoOpTracker(),
            ContextUser: USER,
            Provider: PROVIDER,
            OnBeforeBatch: async () => ({ Continue: false, Reason: '' }),
        });
        expect(beforePaused.Status).toBe('Paused');
        expect(beforePaused.ErrorMessage).toBe('Auto-paused: pre-batch gate refused');

        const afterPaused = await RecordSetProcessor.Instance.Process({
            Source: new ArraySource(makeRecs(4), 'E'),
            Processor: { ProcessRecord: async () => ({ Status: 'Succeeded' }) },
            Tracker: new NoOpTracker(),
            ContextUser: USER,
            Provider: PROVIDER,
            BatchSize: 2,
            OnAfterBatch: async () => ({ Continue: false, Reason: '' }),
        });
        expect(afterPaused.Status).toBe('Paused');
        expect(afterPaused.ErrorMessage).toBe('Auto-paused: budget exceeded');
    });
});

describe('Blocking DesignQualityGate AST Assertions (REQ-1.1.1 & REQ-1.1.2)', () => {
    const srcDir = path.resolve(__dirname, '..');
    const processorPath = path.join(srcDir, 'RecordSetProcessor.ts');
    const transitionsPath = path.join(srcDir, 'RecordSetStateTransitions.ts');

    it('keeps every production function at Cognitive Complexity <= 15 and reduces total Cognitive Complexity below baseline (231)', () => {
        const procStats = analyzeFileFunctions(processorPath);
        const transStats = analyzeFileFunctions(transitionsPath);
        const allFns = [...procStats.Functions, ...transStats.Functions];

        expect(allFns.length).toBeGreaterThan(0);
        for (const fn of allFns) {
            expect(fn.Cognitive, `${fn.Name} cognitive complexity exceeded 15`).toBeLessThanOrEqual(15);
        }

        const combinedCognitive = procStats.TotalCognitive + transStats.TotalCognitive;
        expect(combinedCognitive).toBeLessThan(231);
    });

    it('keeps combined executable AST statements <= 1.15x baseline (<= 330)', () => {
        const procStats = analyzeFileFunctions(processorPath);
        const transStats = analyzeFileFunctions(transitionsPath);
        const combinedStatements = procStats.TotalStatements + transStats.TotalStatements;
        expect(combinedStatements).toBeLessThanOrEqual(330);
    });

    it('has zero single-caller private wrapper/parameter-bag bloat in RecordSetProcessor.ts', () => {
        const procStats = analyzeFileFunctions(processorPath);
        const sourceText = fs.readFileSync(processorPath, 'utf8');

        for (const fn of procStats.Functions) {
            const isPrivate = fn.Node.modifiers?.some((m) => m.kind === ts.SyntaxKind.PrivateKeyword) === true;
            if (!isPrivate) {
                continue;
            }
            const callMatches = sourceText.match(new RegExp(`this\\.${fn.Name}\\b`, 'g')) ?? [];
            if (callMatches.length <= 1) {
                expect(fn.Node.parameters.length, `Single-caller private method ${fn.Name} has >= 5 parameters`).toBeLessThan(5);
                expect(fn.Statements, `Single-caller private method ${fn.Name} has <= 3 trivial statements`).toBeGreaterThan(3);
            }
        }
    });

    it('introduces zero duplicated >= 40-token logic blocks across touched production files', () => {
        const windowSize = 40;
        const procTokens = normalizedExecutableTokens(processorPath);
        const transTokens = normalizedExecutableTokens(transitionsPath);
        const seen = new Map<string, string>();

        const scan = (tokens: string[], label: string): void => {
            for (let i = 0; i <= tokens.length - windowSize; i++) {
                const key = tokens.slice(i, i + windowSize).join(' ');
                const prior = seen.get(key);
                if (prior && !prior.startsWith(`${label}:`)) {
                    throw new Error(`Cross-file duplicated >=40-token block at ${prior} and ${label}:${i}`);
                }
                if (prior) {
                    const prevIdx = Number(prior.split(':')[1]);
                    if (i - prevIdx >= windowSize) {
                        throw new Error(`Intra-file duplicated >=40-token block at ${prior} and ${label}:${i}`);
                    }
                } else {
                    seen.set(key, `${label}:${i}`);
                }
            }
        };

        scan(procTokens, 'RecordSetProcessor');
        scan(transTokens, 'RecordSetStateTransitions');
    });

    it('delegates EvaluateCircuitBreaker, EvaluateStopDecision, and ShouldAdvanceWatermark from RecordSetProcessor.ts', () => {
        const processorText = fs.readFileSync(processorPath, 'utf8');
        const sf = ts.createSourceFile(path.basename(processorPath), processorText, ts.ScriptTarget.Latest, true);
        const identifiers = new Set<string>();
        const collectIds = (n: ts.Node): void => {
            if (ts.isIdentifier(n)) {
                identifiers.add(n.text);
            }
            ts.forEachChild(n, collectIds);
        };
        collectIds(sf);

        for (const sym of ['RecordSetProcessor', 'EvaluateCircuitBreaker', 'EvaluateStopDecision', 'ShouldAdvanceWatermark']) {
            expect(identifiers.has(sym), `Expected symbol '${sym}' in RecordSetProcessor.ts`).toBe(true);
        }
    });

    it('exports only PascalCase symbols from RecordSetStateTransitions.ts with no camelCase aliases and no committed *.tla.ts files', () => {
        const transStats = analyzeFileFunctions(transitionsPath);
        const exportedFunctions = transStats.Functions.filter((fn) =>
            fn.Node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
        );
        const names = exportedFunctions.map((f) => f.Name);
        expect(names).toEqual(
            expect.arrayContaining([
                'ApplyBatchOutcome',
                'EvaluateCircuitBreaker',
                'EvaluateStopDecision',
                'ShouldAdvanceWatermark',
            ])
        );
        for (const name of names) {
            expect(name[0]).toBe(name[0].toUpperCase());
        }

        const pkgRoot = path.resolve(srcDir, '..');
        const findTlaFiles = (dir: string): string[] => {
            const found: string[] = [];
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                if (entry.name === 'node_modules' || entry.name === 'dist') continue;
                const full = path.join(dir, entry.name);
                if (entry.isDirectory()) found.push(...findTlaFiles(full));
                else if (entry.name.endsWith('.tla.ts')) found.push(full);
            }
            return found;
        };
        expect(findTlaFiles(pkgRoot)).toEqual([]);
    });
});
