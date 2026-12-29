/**
 * Thin Angular-layer facade delegating MJ Docs context-menu construction to
 * `@memberjunction/artifacts-core` (L0).
 */

import {
  BuildDocsContextMenu as CoreBuildDocsContextMenu,
  type DocsBlockConvertTarget as CoreDocsBlockConvertTarget,
  type DocsCalloutType as CoreDocsCalloutType,
  type DocsContextMenuCommand as CoreDocsContextMenuCommand,
  type DocsContextMenuSnapshot as CoreDocsContextMenuSnapshot,
  type DocsContextTarget as CoreDocsContextTarget,
  type DocsFormatSnippetKind as CoreDocsFormatSnippetKind,
  type DocsLiveRecordLinkContext as CoreDocsLiveRecordLinkContext,
  type DocsTableAlignment as CoreDocsTableAlignment,
  type DocsViewModeSnapshot as CoreDocsViewModeSnapshot,
} from '@memberjunction/artifacts-core';

export type DocsTableAlignment = CoreDocsTableAlignment;
export type DocsCalloutType = CoreDocsCalloutType;
export type DocsFormatSnippetKind = CoreDocsFormatSnippetKind;
export type DocsBlockConvertTarget = CoreDocsBlockConvertTarget;
export type DocsViewModeSnapshot = CoreDocsViewModeSnapshot;
export type DocsContextMenuCommand = CoreDocsContextMenuCommand;
export type DocsLiveRecordLinkContext = CoreDocsLiveRecordLinkContext;
export type DocsContextTarget = CoreDocsContextTarget;
export type DocsContextMenuSnapshot = CoreDocsContextMenuSnapshot;
export const BuildDocsContextMenu = CoreBuildDocsContextMenu;
