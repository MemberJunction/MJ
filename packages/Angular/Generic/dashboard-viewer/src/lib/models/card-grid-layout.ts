/**
 * Thin Angular-layer facade over `@memberjunction/dashboards-core`'s Card Grid layout engine.
 * Injects Angular `BaseDashboardPart` self-headed detection via `ClassFactory` while delegating
 * all pure Card Grid resolution, validation, override, persistence, and geometry logic to L0.
 */

import type { IMetadataProvider } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import type { JsonValue, WidgetSizeClass } from '@memberjunction/interactive-component-types';
import {
    AddCardGridUserPart as CoreAddCardGridUserPart,
    AddCardGridUserWidget as CoreAddCardGridUserWidget,
    ApplyCardGridPlacementOverride as CoreApplyCardGridPlacementOverride,
    ApplyCardGridReorderOrder as CoreApplyCardGridReorderOrder,
    CARD_GRID_DRAG_ACTIVATION_THRESHOLD_PX as CORE_CARD_GRID_DRAG_ACTIVATION_THRESHOLD_PX,
    CARD_GRID_DRAG_SWAP_HYSTERESIS_PX as CORE_CARD_GRID_DRAG_SWAP_HYSTERESIS_PX,
    CARD_GRID_EDGE_SCROLL_ZONE_PX as CORE_CARD_GRID_EDGE_SCROLL_ZONE_PX,
    CARD_GRID_MAX_HEIGHT_ROWS as CORE_CARD_GRID_MAX_HEIGHT_ROWS,
    CARD_GRID_MIN_COL_SPAN as CORE_CARD_GRID_MIN_COL_SPAN,
    CARD_GRID_MIN_HEIGHT_ROWS as CORE_CARD_GRID_MIN_HEIGHT_ROWS,
    CARD_GRID_RESIZE_ROW_SPANS as CORE_CARD_GRID_RESIZE_ROW_SPANS,
    CARD_GRID_RESIZE_SNAP_SPANS as CORE_CARD_GRID_RESIZE_SNAP_SPANS,
    ClearCardGridUserOverrides as CoreClearCardGridUserOverrides,
    ComputeAutoFitColSpanForBesideDrop as CoreComputeAutoFitColSpanForBesideDrop,
    ComputeEdgeAutoScrollDelta as CoreComputeEdgeAutoScrollDelta,
    ComputeLandingZoneRenderIndex as CoreComputeLandingZoneRenderIndex,
    ComputeMicroRowSpanFromHeightPx as CoreComputeMicroRowSpanFromHeightPx,
    ComputeReorderedPlacementIds as CoreComputeReorderedPlacementIds,
    ComputeRowRebalanceColSpans as CoreComputeRowRebalanceColSpans,
    ComputeStartNewRowForDrop as CoreComputeStartNewRowForDrop,
    DEFAULT_CARD_GRID_COL_SPAN as CORE_DEFAULT_CARD_GRID_COL_SPAN,
    DEFAULT_CARD_GRID_COLUMNS as CORE_DEFAULT_CARD_GRID_COLUMNS,
    DEFAULT_CARD_GRID_GAP_PX as CORE_DEFAULT_CARD_GRID_GAP_PX,
    DEFAULT_CARD_GRID_LAYOUT_WIDTH as CORE_DEFAULT_CARD_GRID_LAYOUT_WIDTH,
    DEFAULT_CARD_GRID_ROW_SPAN as CORE_DEFAULT_CARD_GRID_ROW_SPAN,
    DEFAULT_CARD_GRID_ROW_UNIT_PX as CORE_DEFAULT_CARD_GRID_ROW_UNIT_PX,
    DEFAULT_DATA_VIEW_COL_SPAN as CORE_DEFAULT_DATA_VIEW_COL_SPAN,
    DEFAULT_DATA_VIEW_HEIGHT_PX as CORE_DEFAULT_DATA_VIEW_HEIGHT_PX,
    FormatColSpanLabel as CoreFormatColSpanLabel,
    FormatPlacementDimensionsLabel as CoreFormatPlacementDimensionsLabel,
    GetCardGridResizeSnapSpans as CoreGetCardGridResizeSnapSpans,
    IsBuiltInDataViewPartType as CoreIsBuiltInDataViewPartType,
    IsCardGridLayoutWidth as CoreIsCardGridLayoutWidth,
    LoadCardGridUserOverrides as CoreLoadCardGridUserOverrides,
    MAX_CARD_GRID_HEIGHT_PX as CORE_MAX_CARD_GRID_HEIGHT_PX,
    MIN_CARD_GRID_HEIGHT_PX as CORE_MIN_CARD_GRID_HEIGHT_PX,
    NormalizeCardGridHeightPx as CoreNormalizeCardGridHeightPx,
    RemoveCardGridUserWidget as CoreRemoveCardGridUserWidget,
    ResetCardGridToDefault as CoreResetCardGridToDefault,
    ResolveGridDropTargetFromPoint as CoreResolveGridDropTargetFromPoint,
    ResolveLayeredCardGridLayout as CoreResolveLayeredCardGridLayout,
    ResolvePlacementSizeClass as CoreResolvePlacementSizeClass,
    SaveCardGridUserOverrides as CoreSaveCardGridUserOverrides,
    SetCardGridUserLayoutWidth as CoreSetCardGridUserLayoutWidth,
    SnapColSpanFromRatio as CoreSnapColSpanFromRatio,
    SnapColSpanFromWidth as CoreSnapColSpanFromWidth,
    SnapHeightPx as CoreSnapHeightPx,
    SnapRowSpanFromHeight as CoreSnapRowSpanFromHeight,
    StepColSpanPreset as CoreStepColSpanPreset,
    StepHeightPx as CoreStepHeightPx,
    StepRowSpanPreset as CoreStepRowSpanPreset,
    UpdateCardGridUserPlacementConfig as CoreUpdateCardGridUserPlacementConfig,
    ValidateCardGridLayout as CoreValidateCardGridLayout,
    type AddCardGridUserPartOptions as CoreAddCardGridUserPartOptions,
    type AddCardGridUserWidgetOptions as CoreAddCardGridUserWidgetOptions,
    type AddCardGridUserWidgetResult as CoreAddCardGridUserWidgetResult,
    type CardGridBaseLayout as CoreCardGridBaseLayout,
    type CardGridDropRowIntent as CoreCardGridDropRowIntent,
    type CardGridDropTargetResolution as CoreCardGridDropTargetResolution,
    type CardGridEditingLayerScope as CoreCardGridEditingLayerScope,
    type CardGridItemHitRect as CoreCardGridItemHitRect,
    type CardGridLayerOrigin as CoreCardGridLayerOrigin,
    type CardGridLayoutConfig as CoreCardGridLayoutConfig,
    type CardGridLayoutWidth as CoreCardGridLayoutWidth,
    type CardGridPlacement as CoreCardGridPlacement,
    type CardGridPlacementConfig as CoreCardGridPlacementConfig,
    type CardGridRoleLayout as CoreCardGridRoleLayout,
    type CardGridRowMember as CoreCardGridRowMember,
    type CardGridRowRebalanceResult as CoreCardGridRowRebalanceResult,
    type CardGridUserOverrides as CoreCardGridUserOverrides,
    type CardGridUserPlacementOverride as CoreCardGridUserPlacementOverride,
    type CardGridValidationContext as CoreCardGridValidationContext,
    type CardGridValidationIssue as CoreCardGridValidationIssue,
    type CardGridValidationResult as CoreCardGridValidationResult,
    type CardGridWidgetDescriptor as CoreCardGridWidgetDescriptor,
    type CardGridWidgetRef as CoreCardGridWidgetRef,
    type RemoveCardGridUserWidgetResult as CoreRemoveCardGridUserWidgetResult,
    type ResetCardGridResult as CoreResetCardGridResult,
    type ResolveCardGridLayoutOptions as CoreResolveCardGridLayoutOptions,
    type ResolvedCardGridLayout as CoreResolvedCardGridLayout,
    type ResolvedCardGridPlacement as CoreResolvedCardGridPlacement,
    type UpdateCardGridUserPlacementConfigInput as CoreUpdateCardGridUserPlacementConfigInput,
} from '@memberjunction/dashboards-core';
import { BaseDashboardPart } from '../parts/base-dashboard-part';
import type { WidgetDiscoveryMetadata, WidgetUserSettingsStore } from './widget-discovery';

// Local constant bindings delegating canonical values from @memberjunction/dashboards-core
export const DEFAULT_CARD_GRID_COLUMNS = CORE_DEFAULT_CARD_GRID_COLUMNS;
export const DEFAULT_CARD_GRID_GAP_PX = CORE_DEFAULT_CARD_GRID_GAP_PX;
export const DEFAULT_CARD_GRID_ROW_SPAN = CORE_DEFAULT_CARD_GRID_ROW_SPAN;
export const DEFAULT_CARD_GRID_COL_SPAN = CORE_DEFAULT_CARD_GRID_COL_SPAN;
export const DEFAULT_DATA_VIEW_COL_SPAN = CORE_DEFAULT_DATA_VIEW_COL_SPAN;
export const DEFAULT_DATA_VIEW_HEIGHT_PX = CORE_DEFAULT_DATA_VIEW_HEIGHT_PX;
export const DEFAULT_CARD_GRID_LAYOUT_WIDTH: CardGridLayoutWidth = CORE_DEFAULT_CARD_GRID_LAYOUT_WIDTH;
export const CARD_GRID_MIN_COL_SPAN = CORE_CARD_GRID_MIN_COL_SPAN;
export const CARD_GRID_RESIZE_SNAP_SPANS: readonly number[] = CORE_CARD_GRID_RESIZE_SNAP_SPANS;
export const DEFAULT_CARD_GRID_ROW_UNIT_PX = CORE_DEFAULT_CARD_GRID_ROW_UNIT_PX;
export const CARD_GRID_MIN_HEIGHT_ROWS = CORE_CARD_GRID_MIN_HEIGHT_ROWS;
export const CARD_GRID_MAX_HEIGHT_ROWS = CORE_CARD_GRID_MAX_HEIGHT_ROWS;
export const MIN_CARD_GRID_HEIGHT_PX = CORE_MIN_CARD_GRID_HEIGHT_PX;
export const MAX_CARD_GRID_HEIGHT_PX = CORE_MAX_CARD_GRID_HEIGHT_PX;
export const CARD_GRID_RESIZE_ROW_SPANS: readonly number[] = CORE_CARD_GRID_RESIZE_ROW_SPANS;
export const CARD_GRID_DRAG_ACTIVATION_THRESHOLD_PX = CORE_CARD_GRID_DRAG_ACTIVATION_THRESHOLD_PX;
export const CARD_GRID_DRAG_SWAP_HYSTERESIS_PX = CORE_CARD_GRID_DRAG_SWAP_HYSTERESIS_PX;
export const CARD_GRID_EDGE_SCROLL_ZONE_PX = CORE_CARD_GRID_EDGE_SCROLL_ZONE_PX;

// Type aliases preserving @memberjunction/ng-dashboard-viewer's public TypeScript surface
export type CardGridLayoutWidth = CoreCardGridLayoutWidth;
export type CardGridWidgetRef = CoreCardGridWidgetRef;
export type CardGridPlacementConfig = CoreCardGridPlacementConfig;
export type CardGridPlacement = CoreCardGridPlacement;
export type CardGridBaseLayout = CoreCardGridBaseLayout;
export type CardGridRoleLayout = CoreCardGridRoleLayout;
export type CardGridUserPlacementOverride = CoreCardGridUserPlacementOverride;
export type CardGridUserOverrides = CoreCardGridUserOverrides;
export type AddCardGridUserWidgetOptions = CoreAddCardGridUserWidgetOptions;
export type AddCardGridUserWidgetResult = CoreAddCardGridUserWidgetResult;
export type AddCardGridUserPartOptions = CoreAddCardGridUserPartOptions;
export type UpdateCardGridUserPlacementConfigInput = CoreUpdateCardGridUserPlacementConfigInput;
export type RemoveCardGridUserWidgetResult = CoreRemoveCardGridUserWidgetResult;
export type CardGridLayoutConfig = CoreCardGridLayoutConfig;
export type ResolveCardGridLayoutOptions = CoreResolveCardGridLayoutOptions;
export type CardGridLayerOrigin = CoreCardGridLayerOrigin;
export type CardGridEditingLayerScope = CoreCardGridEditingLayerScope;
export type ResolvedCardGridPlacement = CoreResolvedCardGridPlacement;
export type ResolvedCardGridLayout = CoreResolvedCardGridLayout;
export type ResetCardGridResult = CoreResetCardGridResult;
export type CardGridWidgetDescriptor = CoreCardGridWidgetDescriptor;
export type CardGridValidationContext = CoreCardGridValidationContext;
export type CardGridValidationIssue = CoreCardGridValidationIssue;
export type CardGridValidationResult = CoreCardGridValidationResult;
export type CardGridItemHitRect = CoreCardGridItemHitRect;
export type CardGridDropRowIntent = CoreCardGridDropRowIntent;
export type CardGridDropTargetResolution = CoreCardGridDropTargetResolution;
export type CardGridRowMember = CoreCardGridRowMember;
export type CardGridRowRebalanceResult = CoreCardGridRowRebalanceResult;

function isCompiledWidgetSelfHeaded(widgetRef: CardGridWidgetRef): boolean {
    const className = widgetRef.compiledWidgetClassName?.trim();
    if (!className) return false;
    try {
        const reg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseDashboardPart, className);
        if (!reg) return false;
        const regMeta = (reg.Metadata as { widgetDiscovery?: WidgetDiscoveryMetadata } | undefined)?.widgetDiscovery;
        const ctorMeta = (reg.SubClass as { WidgetDiscoveryMetadata?: WidgetDiscoveryMetadata } | undefined)?.WidgetDiscoveryMetadata;
        return (regMeta?.SelfHeaded ?? ctorMeta?.SelfHeaded) === true;
    } catch {
        return false;
    }
}

export function IsCardGridLayoutWidth(value: JsonValue | undefined): value is CardGridLayoutWidth {
    return CoreIsCardGridLayoutWidth(value);
}

export function IsBuiltInDataViewPartType(partTypeName: string | null | undefined): boolean {
    return CoreIsBuiltInDataViewPartType(partTypeName);
}

export function ResolveLayeredCardGridLayout(
    config: CardGridLayoutConfig | null | undefined,
    options: ResolveCardGridLayoutOptions = {},
): ResolvedCardGridLayout {
    return CoreResolveLayeredCardGridLayout(config, {
        ...options,
        resolveSelfHeaded: options.resolveSelfHeaded ?? isCompiledWidgetSelfHeaded,
    });
}

export function ResetCardGridToDefault(
    config: CardGridLayoutConfig | null | undefined,
    options: Omit<ResolveCardGridLayoutOptions, 'userOverrides'> & { existingOverrides?: CardGridUserOverrides | null } = {},
): ResetCardGridResult {
    return CoreResetCardGridToDefault(config, {
        ...options,
        resolveSelfHeaded: options.resolveSelfHeaded ?? isCompiledWidgetSelfHeaded,
    });
}

export function AddCardGridUserWidget(
    config: CardGridLayoutConfig | null | undefined,
    currentOverrides: CardGridUserOverrides | null | undefined,
    widgetMetadata: WidgetDiscoveryMetadata,
    options: AddCardGridUserWidgetOptions = {},
): AddCardGridUserWidgetResult {
    return CoreAddCardGridUserWidget(config, currentOverrides, widgetMetadata, options);
}

export function AddCardGridUserPart(
    config: CardGridLayoutConfig | null | undefined,
    currentOverrides: CardGridUserOverrides | null | undefined,
    options: AddCardGridUserPartOptions,
): AddCardGridUserWidgetResult {
    return CoreAddCardGridUserPart(config, currentOverrides, options);
}

export function UpdateCardGridUserPlacementConfig(
    config: CardGridLayoutConfig | null | undefined,
    currentOverrides: CardGridUserOverrides | null | undefined,
    placementId: string,
    update: UpdateCardGridUserPlacementConfigInput,
    userRoleIds?: readonly string[],
): { Overrides: CardGridUserOverrides; Applied: boolean; Reason?: string } {
    return CoreUpdateCardGridUserPlacementConfig(config, currentOverrides, placementId, update, userRoleIds);
}

export function RemoveCardGridUserWidget(
    currentOverrides: CardGridUserOverrides | null | undefined,
    placementId: string,
): RemoveCardGridUserWidgetResult {
    return CoreRemoveCardGridUserWidget(currentOverrides, placementId);
}

export function ApplyCardGridPlacementOverride(
    config: CardGridLayoutConfig | null | undefined,
    currentOverrides: CardGridUserOverrides | null | undefined,
    patch: CardGridUserPlacementOverride,
    userRoleIds?: readonly string[],
): { Overrides: CardGridUserOverrides; Applied: boolean; Reason?: string } {
    return CoreApplyCardGridPlacementOverride(config, currentOverrides, patch, userRoleIds);
}

export function SetCardGridUserLayoutWidth(
    config: CardGridLayoutConfig | null | undefined,
    currentOverrides: CardGridUserOverrides | null | undefined,
    layoutWidth: CardGridLayoutWidth,
    userRoleIds?: readonly string[],
): CardGridUserOverrides {
    return CoreSetCardGridUserLayoutWidth(config, currentOverrides, layoutWidth, userRoleIds);
}

export function ResolvePlacementSizeClass(
    placement: Pick<CardGridPlacement, 'colSpan' | 'rowSpan'>,
    totalColumns: number = DEFAULT_CARD_GRID_COLUMNS,
): WidgetSizeClass {
    return CoreResolvePlacementSizeClass(placement, totalColumns);
}

export function ValidateCardGridLayout(
    layout: CardGridLayoutConfig | null | undefined,
    context: CardGridValidationContext,
): CardGridValidationResult {
    return CoreValidateCardGridLayout(layout, context);
}

export function LoadCardGridUserOverrides(
    dashboardId: string | null | undefined,
    provider?: IMetadataProvider | null,
    overrideStore?: WidgetUserSettingsStore | null,
): Promise<CardGridUserOverrides> {
    return CoreLoadCardGridUserOverrides(dashboardId, provider, overrideStore);
}

export function SaveCardGridUserOverrides(
    dashboardId: string | null | undefined,
    overrides: CardGridUserOverrides,
    provider?: IMetadataProvider | null,
    overrideStore?: WidgetUserSettingsStore | null,
): Promise<boolean> {
    return CoreSaveCardGridUserOverrides(dashboardId, overrides, provider, overrideStore);
}

export function ClearCardGridUserOverrides(
    dashboardId: string | null | undefined,
    placementIdsToCleanup: readonly string[],
    provider?: IMetadataProvider | null,
    overrideStore?: WidgetUserSettingsStore | null,
): Promise<boolean> {
    return CoreClearCardGridUserOverrides(dashboardId, placementIdsToCleanup, provider, overrideStore);
}

export function GetCardGridResizeSnapSpans(columns: number = DEFAULT_CARD_GRID_COLUMNS): readonly number[] {
    return CoreGetCardGridResizeSnapSpans(columns);
}

export function SnapColSpanFromRatio(ratio: number, columns: number = DEFAULT_CARD_GRID_COLUMNS): number {
    return CoreSnapColSpanFromRatio(ratio, columns);
}

export function SnapColSpanFromWidth(
    targetWidthPx: number,
    gridWidthPx: number,
    columns: number = DEFAULT_CARD_GRID_COLUMNS,
): number {
    return CoreSnapColSpanFromWidth(targetWidthPx, gridWidthPx, columns);
}

export function StepColSpanPreset(
    currentColSpan: number,
    direction: -1 | 1,
    columns: number = DEFAULT_CARD_GRID_COLUMNS,
): number {
    return CoreStepColSpanPreset(currentColSpan, direction, columns);
}

export function NormalizeCardGridHeightPx(
    value: number | null | undefined,
    rowUnitPx: number = DEFAULT_CARD_GRID_ROW_UNIT_PX,
): number | null {
    return CoreNormalizeCardGridHeightPx(value, rowUnitPx);
}

export function SnapHeightPx(
    targetHeightPx: number,
    rowUnitPx: number = DEFAULT_CARD_GRID_ROW_UNIT_PX,
): number {
    return CoreSnapHeightPx(targetHeightPx, rowUnitPx);
}

export function StepHeightPx(
    currentHeightPx: number | null,
    direction: -1 | 1,
    fallbackCurrentPx?: number,
    rowUnitPx: number = DEFAULT_CARD_GRID_ROW_UNIT_PX,
): number {
    return CoreStepHeightPx(currentHeightPx, direction, fallbackCurrentPx, rowUnitPx);
}

export function ComputeMicroRowSpanFromHeightPx(
    heightPx: number,
    gapPx: number = DEFAULT_CARD_GRID_GAP_PX,
    rowUnitPx: number = DEFAULT_CARD_GRID_ROW_UNIT_PX,
): number {
    return CoreComputeMicroRowSpanFromHeightPx(heightPx, gapPx, rowUnitPx);
}

export function SnapRowSpanFromHeight(
    targetHeightPx: number,
    rowUnitPx: number = DEFAULT_CARD_GRID_ROW_UNIT_PX,
    gapPx: number = DEFAULT_CARD_GRID_GAP_PX,
): number {
    return CoreSnapRowSpanFromHeight(targetHeightPx, rowUnitPx, gapPx);
}

export function StepRowSpanPreset(currentRowSpan: number, direction: -1 | 1): number {
    return CoreStepRowSpanPreset(currentRowSpan, direction);
}

export function FormatColSpanLabel(colSpan: number, columns: number = DEFAULT_CARD_GRID_COLUMNS): string {
    return CoreFormatColSpanLabel(colSpan, columns);
}

export function FormatPlacementDimensionsLabel(
    colSpan: number,
    rowSpan: number,
    columns: number = DEFAULT_CARD_GRID_COLUMNS,
    options: { heightPx?: number | null; includeWidthSuffix?: boolean; alwaysShowRows?: boolean } = {},
): string {
    return CoreFormatPlacementDimensionsLabel(colSpan, rowSpan, columns, options);
}

export function ResolveGridDropTargetFromPoint(
    itemRects: readonly CardGridItemHitRect[],
    containerWidth: number,
    clientX: number,
    clientY: number,
    draggedPlacementId: string | null = null,
): CardGridDropTargetResolution {
    return CoreResolveGridDropTargetFromPoint(itemRects, containerWidth, clientX, clientY, draggedPlacementId);
}

export function ComputeRowRebalanceColSpans(
    rowMembers: readonly CardGridRowMember[],
    draggedId: string,
    draggedColSpan: number,
    columns: number = DEFAULT_CARD_GRID_COLUMNS,
    minColSpan: number = CARD_GRID_MIN_COL_SPAN,
): CardGridRowRebalanceResult {
    return CoreComputeRowRebalanceColSpans(rowMembers, draggedId, draggedColSpan, columns, minColSpan);
}

export function ComputeAutoFitColSpanForBesideDrop(
    targetColSpan: number,
    draggedColSpan: number,
    rowIntent: CardGridDropRowIntent,
    columns: number = DEFAULT_CARD_GRID_COLUMNS,
): number | null {
    return CoreComputeAutoFitColSpanForBesideDrop(targetColSpan, draggedColSpan, rowIntent, columns);
}

export function ComputeStartNewRowForDrop(
    nextOrderedIds: readonly string[],
    draggedId: string,
    rowIntent: CardGridDropRowIntent,
    currentStartNewRowMap: Readonly<Record<string, boolean>>,
    targetPlacementId: string | null = null,
    position: 'before' | 'after' | null = null,
): Record<string, boolean> {
    return CoreComputeStartNewRowForDrop(
        nextOrderedIds,
        draggedId,
        rowIntent,
        currentStartNewRowMap,
        targetPlacementId,
        position,
    );
}

export function ComputeLandingZoneRenderIndex(
    orderedIds: readonly string[],
    draggedId: string | null,
    targetIndex: number | null,
): number | null {
    return CoreComputeLandingZoneRenderIndex(orderedIds, draggedId, targetIndex);
}

export function ComputeEdgeAutoScrollDelta(
    clientY: number,
    containerTop: number,
    containerBottom: number,
    zonePx: number = CARD_GRID_EDGE_SCROLL_ZONE_PX,
): number {
    return CoreComputeEdgeAutoScrollDelta(clientY, containerTop, containerBottom, zonePx);
}

export function ComputeReorderedPlacementIds(
    orderedIds: readonly string[],
    draggedId: string,
    targetIndex: number,
): string[] {
    return CoreComputeReorderedPlacementIds(orderedIds, draggedId, targetIndex);
}

export function ApplyCardGridReorderOrder(
    config: CardGridLayoutConfig | null | undefined,
    currentOverrides: CardGridUserOverrides | null | undefined,
    orderedIds: readonly string[],
    userRoleIds?: readonly string[],
    startNewRowOverrides?: Readonly<Record<string, boolean>>,
    colSpanOverrides?: Readonly<Record<string, number>>,
): { Overrides: CardGridUserOverrides; Applied: boolean } {
    return CoreApplyCardGridReorderOrder(
        config,
        currentOverrides,
        orderedIds,
        userRoleIds,
        startNewRowOverrides,
        colSpanOverrides,
    );
}
