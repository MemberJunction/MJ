/**
 * Browser bundle entry for `@memberjunction/react-test-harness` `Target: 'displays'` mode.
 *
 * Bundles a single React 19.1.0 + ReactDOM 19.1.0 instance shared across:
 * - `window.React` (mutable copy so harness `React.createElement` instrumentation works)
 * - `window.ReactDOM` (combines `react-dom` + `react-dom/client` so `createRoot` & `createPortal` live together)
 * - `window.__mjPrimitivesRegistry` (all 17 host UI primitives from `@memberjunction/ui-primitives-core/component-spec`)
 * - `window.__mjPureDisplayWidgets` (all 15 pure L1R display widgets from `@memberjunction/display-react`)
 */
import * as ReactModule from 'react';
import * as ReactDOMModule from 'react-dom';
import * as ReactDOMClientModule from 'react-dom/client';
import { CreateUIPrimitiveRegistry } from '@memberjunction/ui-primitives-core/component-spec';
import {
  DataGrid,
  CardGallery,
  KanbanBoard,
  ChartDisplay,
  PivotTable,
  TimelineFeed,
  GanttChart,
  CalendarDisplay,
  MapDisplay,
  ClusterScatter,
  WordCloud,
  GraphDisplay,
  HierarchyTree,
  TreeView,
  RecordCard,
} from '@memberjunction/display-react';

const g = globalThis as Record<string, unknown>;

// Mutable shallow copies so harness instrumentation (`window.React.createElement = ...`)
// works without mutating frozen ESM module namespace objects, while preserving the single
// shared React 19 dispatcher/internals instance used by every bundled primitive & display widget.
g['React'] = Object.assign({}, ReactModule);
g['ReactDOM'] = Object.assign({}, ReactDOMModule, ReactDOMClientModule);
g['__mjPrimitivesRegistry'] = Object.freeze(CreateUIPrimitiveRegistry());
g['__mjPureDisplayWidgets'] = Object.freeze({
  DataGrid,
  CardGallery,
  KanbanBoard,
  ChartDisplay,
  PivotTable,
  TimelineFeed,
  GanttChart,
  CalendarDisplay,
  MapDisplay,
  ClusterScatter,
  WordCloud,
  GraphDisplay,
  HierarchyTree,
  TreeView,
  RecordCard,
});
