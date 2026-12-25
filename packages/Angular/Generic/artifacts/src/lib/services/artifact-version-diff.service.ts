/**
 * Thin `@Injectable()` Angular wrapper delegating all structural artifact version diffing
 * (JSON, Git text, Docs, Slides, Sheets, ComponentSpec, and Query/Data) to
 * `ArtifactVersionDiffEngine` in `@memberjunction/artifacts-core` (L0).
 */

import { Injectable } from '@angular/core';
import { NormalizeToTables } from '@memberjunction/core';
import {
  BuildComponentCompleteCode,
  type ComponentSpec,
} from '@memberjunction/interactive-component-types';
import {
  GetDefaultArtifactVersionDiffEngine,
  type ComponentCodeUnitDiff as CoreComponentCodeUnitDiff,
  type ComponentEntityReqDiffItem as CoreComponentEntityReqDiffItem,
  type ComponentLibraryDiffItem as CoreComponentLibraryDiffItem,
  type ComponentQueryReqDiffItem as CoreComponentQueryReqDiffItem,
  type ComponentSpecVisualDiffResult as CoreComponentSpecVisualDiffResult,
  type DiffStatusKind as CoreDiffStatusKind,
  type DocsDiffBlockCategory as CoreDocsDiffBlockCategory,
  type DocsVisualDiffBlock as CoreDocsVisualDiffBlock,
  type DocsVisualDiffResult as CoreDocsVisualDiffResult,
  type GitDiffChunkGroup as CoreGitDiffChunkGroup,
  type GitDiffSplitRow as CoreGitDiffSplitRow,
  type GitDiffUnifiedLine as CoreGitDiffUnifiedLine,
  type GitTextDiffResult as CoreGitTextDiffResult,
  type PropertyDeltaItem as CorePropertyDeltaItem,
  type QueryColumnSchemaDelta as CoreQueryColumnSchemaDelta,
  type QueryTableDiffItem as CoreQueryTableDiffItem,
  type QueryVisualDiffResult as CoreQueryVisualDiffResult,
  type SlideRegionDiffItem as CoreSlideRegionDiffItem,
  type SlidesVisualDiffResult as CoreSlidesVisualDiffResult,
  type SlideVisualDiffItem as CoreSlideVisualDiffItem,
  type SpreadsheetCellDiffEntry as CoreSpreadsheetCellDiffEntry,
  type SpreadsheetGridDiffRow as CoreSpreadsheetGridDiffRow,
  type SpreadsheetSheetDiffItem as CoreSpreadsheetSheetDiffItem,
  type SpreadsheetVisualDiffResult as CoreSpreadsheetVisualDiffResult,
  type StructuralJsonDiffItem as CoreStructuralJsonDiffItem,
  type StructuralJsonDiffResult as CoreStructuralJsonDiffResult,
} from '@memberjunction/artifacts-core';

export type DiffStatusKind = CoreDiffStatusKind;
export type PropertyDeltaItem = CorePropertyDeltaItem;
export type StructuralJsonDiffItem = CoreStructuralJsonDiffItem;
export type StructuralJsonDiffResult = CoreStructuralJsonDiffResult;
export type GitDiffUnifiedLine = CoreGitDiffUnifiedLine;
export type GitDiffSplitRow = CoreGitDiffSplitRow;
export type GitDiffChunkGroup = CoreGitDiffChunkGroup;
export type GitTextDiffResult = CoreGitTextDiffResult;
export type DocsDiffBlockCategory = CoreDocsDiffBlockCategory;
export type DocsVisualDiffBlock = CoreDocsVisualDiffBlock;
export type DocsVisualDiffResult = CoreDocsVisualDiffResult;
export type SlideRegionDiffItem = CoreSlideRegionDiffItem;
export type SlideVisualDiffItem = CoreSlideVisualDiffItem;
export type SlidesVisualDiffResult = CoreSlidesVisualDiffResult;
export type SpreadsheetCellDiffEntry = CoreSpreadsheetCellDiffEntry;
export type SpreadsheetGridDiffRow = CoreSpreadsheetGridDiffRow;
export type SpreadsheetSheetDiffItem = CoreSpreadsheetSheetDiffItem;
export type SpreadsheetVisualDiffResult = CoreSpreadsheetVisualDiffResult;
export type ComponentCodeUnitDiff = CoreComponentCodeUnitDiff;
export type ComponentLibraryDiffItem = CoreComponentLibraryDiffItem;
export type ComponentEntityReqDiffItem = CoreComponentEntityReqDiffItem;
export type ComponentQueryReqDiffItem = CoreComponentQueryReqDiffItem;
export type ComponentSpecVisualDiffResult = CoreComponentSpecVisualDiffResult<ComponentSpec>;
export type QueryColumnSchemaDelta = CoreQueryColumnSchemaDelta;
export type QueryTableDiffItem = CoreQueryTableDiffItem;
export type QueryVisualDiffResult = CoreQueryVisualDiffResult;

@Injectable({
  providedIn: 'root',
})
export class ArtifactVersionDiffService {
  private readonly engine = GetDefaultArtifactVersionDiffEngine();

  public ComputeStructuralJsonDiff(
    baseContent: string | null | undefined,
    targetContent: string | null | undefined,
  ): StructuralJsonDiffResult {
    return this.engine.ComputeStructuralJsonDiff(baseContent, targetContent);
  }

  public ComputeGitTextDiff(
    baseContent: string | null | undefined,
    targetContent: string | null | undefined,
    autoFormatJson = true,
  ): GitTextDiffResult {
    return this.engine.ComputeGitTextDiff(baseContent, targetContent, autoFormatJson);
  }

  public ComputeDocsVisualDiff(
    baseMd: string | null | undefined,
    targetMd: string | null | undefined,
  ): DocsVisualDiffResult {
    return this.engine.ComputeDocsVisualDiff(baseMd, targetMd);
  }

  public ComputeSlidesVisualDiff(
    baseRaw: string | null | undefined,
    targetRaw: string | null | undefined,
  ): SlidesVisualDiffResult {
    return this.engine.ComputeSlidesVisualDiff(baseRaw, targetRaw);
  }

  public ComputeSpreadsheetVisualDiff(
    baseRaw: string | null | undefined,
    targetRaw: string | null | undefined,
  ): SpreadsheetVisualDiffResult {
    return this.engine.ComputeSpreadsheetVisualDiff(baseRaw, targetRaw);
  }

  public ComputeComponentSpecDiff(
    baseRaw: string | null | undefined,
    targetRaw: string | null | undefined,
  ): ComponentSpecVisualDiffResult {
    return this.engine.ComputeComponentSpecDiff<ComponentSpec>(baseRaw, targetRaw, {
      BuildComponentCompleteCode: (spec) => BuildComponentCompleteCode(spec),
    });
  }

  public ComputeQueryDataDiff(
    baseRaw: string | null | undefined,
    targetRaw: string | null | undefined,
  ): QueryVisualDiffResult {
    return this.engine.ComputeQueryDataDiff(baseRaw, targetRaw, {
      NormalizeToTables: (raw, defaultTitle) => NormalizeToTables(raw, defaultTitle),
    });
  }
}
