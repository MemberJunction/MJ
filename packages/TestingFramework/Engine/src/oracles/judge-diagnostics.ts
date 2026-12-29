/**
 * @fileoverview Shared typed diagnostic builders for drivers and judge oracles.
 * Emits {@link BenchmarkDiagnosticInfo} directly from structured AI error info,
 * model metadata, and judge outcomes so downstream classifiers never have to
 * probe untyped `oracle.details` records or guess from assertion prose.
 * @module @memberjunction/testing-engine
 */

import type { AIErrorInfo } from '@memberjunction/ai';
import { UUIDsEqual } from '@memberjunction/global';
import { RubricPromptExecutionError } from '@memberjunction/rubrics';
import type { BenchmarkDiagnosticInfo } from '../types';

/** Expected model identity supplied by a driver or judge oracle config. */
export interface ExpectedModelRef {
    Id?: string;
    Name?: string;
    ApiName?: string;
}

/** Actual model identity returned by an AI runner. */
export interface ActualModelRef {
    Id?: string | null;
    Name?: string | null;
}

/** Extracts structured provider status and error type from {@link AIErrorInfo}. */
export function BuildErrorInfoDiagnostics(
    errorInfo?: Pick<AIErrorInfo, 'httpStatusCode' | 'errorType'>,
): Partial<BenchmarkDiagnosticInfo> | undefined {
    if (!errorInfo) {
        return undefined;
    }
    const diag: Partial<BenchmarkDiagnosticInfo> = {};
    if (typeof errorInfo.httpStatusCode === 'number' && Number.isFinite(errorInfo.httpStatusCode)) {
        diag.HttpStatusCode = errorInfo.httpStatusCode;
    }
    if (typeof errorInfo.errorType === 'string' && errorInfo.errorType.trim().length > 0) {
        diag.AIErrorType = errorInfo.errorType.trim();
    }
    return Object.keys(diag).length > 0 ? diag : undefined;
}

/**
 * Compares requested and actual model metadata and emits `ExpectedModel` / `ActualModel`
 * when a model substitution occurred (using case-insensitive UUID equality when both IDs
 * exist, avoiding false positives between display Name and APIName or SQL/PG UUID casing).
 */
export function BuildModelSubstitutionDiagnostics(
    expected?: ExpectedModelRef,
    actual?: ActualModelRef,
): Partial<BenchmarkDiagnosticInfo> | undefined {
    if (!expected || !actual) {
        return undefined;
    }
    const expectedId = expected.Id?.trim();
    const expectedName = expected.Name?.trim();
    const expectedApiName = expected.ApiName?.trim();
    const actualId = actual.Id?.trim();
    const actualName = actual.Name?.trim();

    if (!expectedId && !expectedName && !expectedApiName) {
        return undefined;
    }
    if (!actualId && !actualName) {
        return undefined;
    }

    if (expectedId && actualId) {
        if (UUIDsEqual(expectedId, actualId)) {
            return undefined;
        }
        return {
            ExpectedModel: expectedName || expectedApiName || expectedId,
            ActualModel: actualName || actualId,
        };
    }

    if (actualName) {
        const lowerActual = actualName.toLowerCase();
        const matchesName = expectedName && expectedName.toLowerCase() === lowerActual;
        const matchesApiName = expectedApiName && expectedApiName.toLowerCase() === lowerActual;
        if (matchesName || matchesApiName) {
            return undefined;
        }
        return {
            ExpectedModel: expectedName || expectedApiName || expectedId,
            ActualModel: actualName,
        };
    }

    return undefined;
}

/** Merges multiple partial diagnostic objects, returning `undefined` when all are empty. */
export function MergeDiagnostics(
    ...parts: Array<Partial<BenchmarkDiagnosticInfo> | undefined>
): BenchmarkDiagnosticInfo | undefined {
    const merged: BenchmarkDiagnosticInfo = {};
    for (const part of parts) {
        if (!part) {
            continue;
        }
        if (merged.HttpStatusCode === undefined && part.HttpStatusCode !== undefined) {
            merged.HttpStatusCode = part.HttpStatusCode;
        }
        if (merged.AIErrorType === undefined && part.AIErrorType !== undefined) {
            merged.AIErrorType = part.AIErrorType;
        }
        if (merged.ExpectedModel === undefined && part.ExpectedModel !== undefined) {
            merged.ExpectedModel = part.ExpectedModel;
        }
        if (merged.ActualModel === undefined && part.ActualModel !== undefined) {
            merged.ActualModel = part.ActualModel;
        }
        if (merged.JudgeError === undefined && part.JudgeError !== undefined) {
            merged.JudgeError = part.JudgeError;
        }
        if (part.MalformedJudgeOutput === true) {
            merged.MalformedJudgeOutput = true;
        }
        if (part.IsExecutionError === true) {
            merged.IsExecutionError = true;
        }
    }
    return Object.keys(merged).length > 0 ? merged : undefined;
}

/** Builds typed {@link BenchmarkDiagnosticInfo} from an exception thrown inside a judge oracle. */
export function ExtractJudgeErrorDiagnostics(
    error: unknown,
    judgeErrorMessage: string,
    expectedModel?: ExpectedModelRef,
): BenchmarkDiagnosticInfo {
    if (error instanceof RubricPromptExecutionError) {
        const modelDiag = BuildModelSubstitutionDiagnostics(
            expectedModel ?? (error.ExpectedModel ? { Id: error.ExpectedModel, Name: error.ExpectedModel } : undefined),
            error.ActualModel ? { Id: error.ActualModel, Name: error.ActualModel } : undefined,
        );
        return MergeDiagnostics(
            BuildErrorInfoDiagnostics(error.ErrorInfo),
            modelDiag,
            { JudgeError: judgeErrorMessage, IsExecutionError: true },
        ) ?? { JudgeError: judgeErrorMessage, IsExecutionError: true };
    }
    const isSyntaxError = error instanceof SyntaxError;
    return {
        JudgeError: judgeErrorMessage,
        IsExecutionError: true,
        ...(isSyntaxError ? { MalformedJudgeOutput: true } : {}),
    };
}
