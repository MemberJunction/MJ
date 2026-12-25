/**
 * Thin Angular-layer facade delegating MJ Slides context-menu construction to
 * `@memberjunction/artifacts-core` (L0).
 */

import {
  BuildSlidesContextMenu as CoreBuildSlidesContextMenu,
  ComputeSlidesMenuAriaLabel as CoreComputeSlidesMenuAriaLabel,
  SerializeSlideToMarkdown as CoreSerializeSlideToMarkdown,
  type SlidesContextMenuCommand as CoreSlidesContextMenuCommand,
  type SlidesContextMenuSnapshot as CoreSlidesContextMenuSnapshot,
  type SlidesContextMenuZone as CoreSlidesContextMenuZone,
  type SlidesJumpTargetSummary as CoreSlidesJumpTargetSummary,
} from '@memberjunction/artifacts-core';

export type SlidesContextMenuZone = CoreSlidesContextMenuZone;
export type SlidesContextMenuCommand = CoreSlidesContextMenuCommand;
export type SlidesJumpTargetSummary = CoreSlidesJumpTargetSummary;
export type SlidesContextMenuSnapshot = CoreSlidesContextMenuSnapshot;
export const ComputeSlidesMenuAriaLabel = CoreComputeSlidesMenuAriaLabel;
export const SerializeSlideToMarkdown = CoreSerializeSlideToMarkdown;
export const BuildSlidesContextMenu = CoreBuildSlidesContextMenu;
