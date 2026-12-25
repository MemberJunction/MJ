/**
 * Thin Angular-layer facade delegating bounded Myers line/sequence diff to
 * `@memberjunction/artifacts-core` (L0). Preserves `@memberjunction/ng-artifacts`
 * public exports with zero duplicated diff logic.
 */

import {
  ComputeBoundedSequenceDiff as CoreComputeBoundedSequenceDiff,
  ComputeLineDiff as CoreComputeLineDiff,
  type LineDiffLine as CoreLineDiffLine,
  type LineDiffResult as CoreLineDiffResult,
  type SequenceDiffOp as CoreSequenceDiffOp,
} from '@memberjunction/artifacts-core';

export type SequenceDiffOp = CoreSequenceDiffOp;
export type LineDiffLine = CoreLineDiffLine;
export type LineDiffResult = CoreLineDiffResult;

export const ComputeBoundedSequenceDiff = CoreComputeBoundedSequenceDiff;
export const ComputeLineDiff = CoreComputeLineDiff;
