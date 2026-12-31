/**
 * Authoritative L0 catalog descriptors for all 13 display modalities and public `--mj-display-*` tokens.
 */

import { BUILT_IN_VIEW_TYPE_NAMES, type BuiltInViewTypeName } from '../types/display-config.js';
import { VIEW_TYPE_CONFIG_SCHEMAS } from '../types/view-type-config-schemas.js';

/** Catalog descriptor for one display modality. */
export interface DisplayModalityDescriptor {
  Name: BuiltInViewTypeName;
  DriverClass: string;
  Summary: string;
  SupportsDrillDown: boolean;
  ConfigKeys: readonly string[];
}

/** Catalog descriptor for a utility/wrapper display component (e.g. `Exportable`). */
export interface DisplayWrapperDescriptor {
  Name: string;
  Summary: string;
  Props: readonly string[];
}

/** Public `--mj-display-*` design token descriptor. */
export interface DisplayTokenDescriptor {
  Name: string;
  FallsBackTo: string;
  Description: string;
}

const DRILLDOWN_SUPPORTED = new Set<BuiltInViewTypeName>(['Chart', 'Pivot', 'Map', 'Cluster', 'TagCloud', 'Graph']);

/** All 13 built-in display modality descriptors sorted deterministically by name. */
export const DISPLAY_MODALITY_DESCRIPTORS: readonly DisplayModalityDescriptor[] = [...BUILT_IN_VIEW_TYPE_NAMES]
  .sort((a, b) => a.localeCompare(b))
  .map((name) => {
    const schema = VIEW_TYPE_CONFIG_SCHEMAS[name];
    return {
      Name: schema.ViewType,
      DriverClass: schema.DriverClass,
      Summary: schema.Summary,
      SupportsDrillDown: DRILLDOWN_SUPPORTED.has(name),
      ConfigKeys: schema.Properties.map((p) => p.Name).sort((a, b) => a.localeCompare(b)),
    };
  });

/** Wrapper displays available alongside the 13 built-in display modalities. */
export const DISPLAY_WRAPPER_DESCRIPTORS: readonly DisplayWrapperDescriptor[] = [
  {
    Name: 'Exportable',
    Summary: 'Wraps a hand-built table or chart with the standard display export menu (CSV, Excel, PNG).',
    Props: ['Columns', 'GetImage', 'GetRows', 'Id', 'Kind', 'Label', 'Placement', 'Rows', 'ShowExport'],
  },
];

/** Registered public `--mj-display-*` CSS custom properties matching `styles/display-tokens.css`. */
export const DISPLAY_PUBLIC_TOKENS: readonly DisplayTokenDescriptor[] = [
  { Name: '--mj-display-accent', FallsBackTo: '--mj-brand-primary', Description: 'Primary interactive accent color across displays.' },
  { Name: '--mj-display-bg', FallsBackTo: '--mj-bg-surface', Description: 'Default display container background.' },
  { Name: '--mj-display-bg-elevated', FallsBackTo: '--mj-bg-surface-elevated', Description: 'Elevated header/drawer/popover surface.' },
  { Name: '--mj-display-bg-subtle', FallsBackTo: '--mj-bg-surface-sunken', Description: 'Recessed canvas/lane background.' },
  { Name: '--mj-display-border', FallsBackTo: '--mj-border-default', Description: 'Standard display divider/border.' },
  { Name: '--mj-display-border-strong', FallsBackTo: '--mj-border-strong', Description: 'High-contrast border and connector stroke.' },
  { Name: '--mj-display-calendar-event-bg', FallsBackTo: '--mj-brand-primary', Description: 'Default calendar event pill fill.' },
  { Name: '--mj-display-cluster-hull-fill', FallsBackTo: '--mj-brand-primary', Description: 'Convex hull polygon fill tint.' },
  { Name: '--mj-display-gantt-bar-bg', FallsBackTo: '--mj-brand-primary', Description: 'Default Gantt task bar fill.' },
  { Name: '--mj-display-gantt-bar-progress-bg', FallsBackTo: '--mj-brand-primary', Description: 'Completed progress segment inside a Gantt bar.' },
  { Name: '--mj-display-gantt-baseline-bg', FallsBackTo: '--mj-text-muted', Description: 'Planned baseline ghost bar fill.' },
  { Name: '--mj-display-gantt-critical-bg', FallsBackTo: '--mj-status-error', Description: 'Critical path task bar fill.' },
  { Name: '--mj-display-gantt-critical-link', FallsBackTo: '--mj-status-error', Description: 'Critical path dependency arrow stroke.' },
  { Name: '--mj-display-gantt-holiday-bg', FallsBackTo: '--mj-text-muted', Description: 'Non-working weekend/holiday band shading.' },
  { Name: '--mj-display-gantt-milestone-bg', FallsBackTo: '--mj-status-warning', Description: 'Zero-duration milestone diamond fill.' },
  { Name: '--mj-display-gantt-resource-over-bg', FallsBackTo: '--mj-status-error', Description: 'Over-allocated resource load strip background.' },
  { Name: '--mj-display-gantt-summary-bg', FallsBackTo: '--mj-text-secondary', Description: 'WBS parent summary bar fill.' },
  { Name: '--mj-display-gantt-today-line', FallsBackTo: '--mj-status-info', Description: 'Vertical Today reference line color.' },
  { Name: '--mj-display-graph-edge', FallsBackTo: '--mj-border-strong', Description: 'Default graph edge connector stroke.' },
  { Name: '--mj-display-graph-edge-active', FallsBackTo: '--mj-brand-primary', Description: 'Highlighted/selected graph edge stroke.' },
  { Name: '--mj-display-graph-node-bg', FallsBackTo: '--mj-bg-surface-elevated', Description: 'Default graph node fill.' },
  { Name: '--mj-display-graph-node-border', FallsBackTo: '--mj-border-default', Description: 'Default graph node border.' },
  { Name: '--mj-display-grid-detail-bg', FallsBackTo: '--mj-bg-surface-sunken', Description: 'Master-detail expanded row slot background.' },
  { Name: '--mj-display-grid-footer-bg', FallsBackTo: '--mj-bg-surface-elevated', Description: 'Sticky totals footer background.' },
  { Name: '--mj-display-grid-row-bg-hover', FallsBackTo: '--mj-brand-primary', Description: 'Hovered grid row highlight.' },
  { Name: '--mj-display-hierarchy-link', FallsBackTo: '--mj-border-strong', Description: 'Hierarchy tree connector stroke.' },
  { Name: '--mj-display-hierarchy-node-active', FallsBackTo: '--mj-brand-primary', Description: 'Selected/focused hierarchy node accent.' },
  { Name: '--mj-display-hierarchy-node-match', FallsBackTo: '--mj-status-warning', Description: 'Search-matched hierarchy node highlight.' },
  { Name: '--mj-display-kanban-lane-bg', FallsBackTo: '--mj-bg-surface-sunken', Description: 'Kanban column/swimlane track background.' },
  { Name: '--mj-display-kanban-wip-over-bg', FallsBackTo: '--mj-status-error', Description: 'Over-WIP column header background.' },
  { Name: '--mj-display-kanban-wip-over-border', FallsBackTo: '--mj-status-error', Description: 'Over-WIP column header border.' },
  { Name: '--mj-display-map-pin-bg', FallsBackTo: '--mj-brand-primary', Description: 'Default map pin color.' },
  { Name: '--mj-display-pivot-heatmap-high', FallsBackTo: '--mj-brand-primary', Description: 'Maximum-intensity pivot heatmap tint.' },
  { Name: '--mj-display-pivot-subtotal-bg', FallsBackTo: '--mj-brand-primary', Description: 'Pivot hierarchy subtotal row fill.' },
  { Name: '--mj-display-radius', FallsBackTo: '--mj-radius-md', Description: 'Default display border radius.' },
  { Name: '--mj-display-tag-color-primary', FallsBackTo: '--mj-brand-primary', Description: 'Primary tag cloud accent color.' },
  { Name: '--mj-display-text', FallsBackTo: '--mj-text-primary', Description: 'Primary foreground text color.' },
  { Name: '--mj-display-text-muted', FallsBackTo: '--mj-text-muted', Description: 'Secondary/muted caption text color.' },
  { Name: '--mj-display-transition-ms', FallsBackTo: '0ms', Description: 'Animation duration token honoring prefers-reduced-motion.' },
];
