/**
 * Thin Angular-layer facade over `@memberjunction/dashboards-core`'s layout miniature preview builder.
 */
import {
    BuildDashboardLayoutPreview as CoreBuildDashboardLayoutPreview,
    type DashboardLayoutPreviewGroup as CoreDashboardLayoutPreviewGroup,
    type DashboardLayoutPreviewNode as CoreDashboardLayoutPreviewNode,
    type DashboardLayoutPreviewPanel as CoreDashboardLayoutPreviewPanel,
} from '@memberjunction/dashboards-core';

export type DashboardLayoutPreviewGroup = CoreDashboardLayoutPreviewGroup;
export type DashboardLayoutPreviewPanel = CoreDashboardLayoutPreviewPanel;
export type DashboardLayoutPreviewNode = CoreDashboardLayoutPreviewNode;

export function BuildDashboardLayoutPreview(uiConfigDetails: string | null | undefined): DashboardLayoutPreviewNode | null {
    return CoreBuildDashboardLayoutPreview(uiConfigDetails);
}
