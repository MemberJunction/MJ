/**
 * Pure L0 declarative diagram specification types and SVG Data Contract constants
 * relocated into `@memberjunction/diagram-core/presets` (§3.4).
 *
 * Covers the four declarative presets:
 * - `workflow`: Actor swimlanes, tasks, decisions, and branch/error edges
 * - `lifecycle`: State groups, stepped states, and transitions
 * - `sequence`: Participant lifelines, chronological messages, and phase bands
 * - `dataflow`: Processing stages, services/stores, and data-labeled flows
 */

export type DeclarativeDiagramKind = 'workflow' | 'lifecycle' | 'sequence' | 'dataflow';

export const DECLARATIVE_DIAGRAM_KINDS: readonly DeclarativeDiagramKind[] = ['workflow', 'lifecycle', 'sequence', 'dataflow'];

/** Contract version emitted on the root `<svg data-mj-diagram="1">`. */
export const DECLARATIVE_DIAGRAM_CONTRACT_VERSION = '1';

export type DeclarativeDiagramLaneRole = 'default' | 'exceptions' | 'waiting' | 'terminal';

export interface DeclarativeDiagramLane {
    id: string; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    label: string; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    sublabel?: string; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    role?: DeclarativeDiagramLaneRole; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
}

export type DeclarativeDiagramNodeKind =
    | 'start'
    | 'end'
    | 'task'
    | 'decision'
    | 'state'
    | 'waiting'
    | 'success'
    | 'error'
    | 'database'
    | 'external'
    | 'participant';

export interface DeclarativeDiagramNode {
    id: string; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    label: string; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    sublabel?: string; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    detail?: string; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    lane?: string; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    kind?: DeclarativeDiagramNodeKind; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    step?: string; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    col?: number; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    row?: number; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
}

export type DeclarativeDiagramEdgeRole = 'default' | 'branch' | 'error' | 'return' | 'emphasis' | 'conditional';

export interface DeclarativeDiagramEdge {
    id?: string; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    from: string; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    to: string; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    label?: string; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    data?: string; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    role?: DeclarativeDiagramEdgeRole; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    phase?: string; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
}

export interface DeclarativeDiagramPhase {
    id: string; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    label: string; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    fromMessage: number; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    toMessage: number; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
}

export type DeclarativeDiagramCardTone = 'accent' | 'success' | 'warning' | 'error' | 'neutral';

export interface DeclarativeDiagramCard {
    id: string; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    title: string; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    body?: string; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    items?: string[]; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    nodes?: string[]; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    tone?: DeclarativeDiagramCardTone; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
}

export interface DeclarativeDiagramSpec {
    kind: DeclarativeDiagramKind; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    title: string; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    subtitle?: string; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    lanes: DeclarativeDiagramLane[]; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    nodes: DeclarativeDiagramNode[]; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    edges: DeclarativeDiagramEdge[]; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    phases?: DeclarativeDiagramPhase[]; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    mainPath?: string[]; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    cards?: DeclarativeDiagramCard[]; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
}

export interface DeclarativeDiagramDiagnostic {
    Code: string;
    Severity: 'error' | 'warning';
    Path: string;
    Message: string;
    Fix: string;
}

export type DeclarativeDiagramValidationResult =
    | { Valid: true; Spec: DeclarativeDiagramSpec; Warnings: DeclarativeDiagramDiagnostic[] }
    | { Valid: false; Diagnostics: DeclarativeDiagramDiagnostic[] };

/**
 * Shared base CSS for `<svg class="mjd" data-mj-diagram="1">`. Preserved byte-for-byte
 * for S02 golden compatibility.
 */
export const DECLARATIVE_DIAGRAM_CSS = `
.mjd{--bg:var(--mj-bg-surface,#fff);--ink:var(--mj-text-primary,#1f2328);--muted:var(--mj-text-muted,#59636e);--line:var(--mj-border-strong,#8c959f);--grid:var(--mj-border-default,#d1d9e0);--node:var(--mj-bg-surface,#fff);--stroke:var(--mj-border-strong,#8c959f);--lane:var(--mj-bg-surface-card,#f6f8fa);--lane-alt:var(--mj-bg-surface-sunken,#eff2f5);--lane-exc:var(--mj-status-error-bg,#fff5f4);--lane-wait:var(--mj-status-warning-bg,#fffbeb);--accent:var(--mj-brand-primary,#0969da);--accent-tint:color-mix(in srgb,var(--accent) 12%,var(--bg));--success:var(--mj-status-success,#1a7f37);--success-tint:var(--mj-status-success-bg,#dafbe1);--warn:var(--mj-status-warning,#9a6700);--warn-tint:var(--mj-status-warning-bg,#fff8c5);--error:var(--mj-status-error,#cf222e);--error-tint:var(--mj-status-error-bg,#ffebe9);font-family:system-ui,-apple-system,Segoe UI,sans-serif}
.mjd .bg{fill:var(--bg)}
.mjd .title{fill:var(--ink);font-size:18px;font-weight:650}
.mjd .subtitle{fill:var(--muted);font-size:13px}
.mjd .lane rect{fill:var(--lane);stroke:var(--grid)}
.mjd .lane.alt rect{fill:var(--lane-alt)}
.mjd .lane[data-lane-role=exceptions] rect,.mjd .lane[data-lane-role=terminal] rect{fill:var(--lane-exc)}
.mjd .lane[data-lane-role=waiting] rect{fill:var(--lane-wait)}
.mjd .lane line{stroke:var(--grid)}
.mjd .lane text{fill:var(--muted);font-size:11.5px;font-weight:650;letter-spacing:.05em;text-transform:uppercase}
.mjd .lifeline{stroke:var(--grid);stroke-width:1.5;stroke-dasharray:5 5}
.mjd .seq-dot{fill:var(--accent);stroke:var(--bg);stroke-width:1.5}
.mjd .node rect,.mjd .node polygon{fill:var(--node);stroke:var(--stroke);stroke-width:1.25}
.mjd .node[data-main-path] rect,.mjd .node[data-main-path] polygon{fill:var(--accent-tint);stroke:var(--accent);stroke-width:2}
.mjd .node[data-node-kind=success] rect{fill:var(--success-tint);stroke:var(--success);stroke-width:1.75}
.mjd .node[data-node-kind=waiting] rect{fill:var(--warn-tint);stroke:var(--warn);stroke-width:1.75}
.mjd .node[data-node-kind=error] rect{fill:var(--error-tint);stroke:var(--error);stroke-width:1.75}
.mjd .node rect.step-pill,.mjd .node[data-main-path] rect.step-pill,.mjd .node[data-node-kind] rect.step-pill{fill:var(--accent);stroke:none}
.mjd .node .step-txt{fill:var(--bg);font-size:10px;font-weight:700}
.mjd .node .lbl{fill:var(--ink);font-size:13.5px;font-weight:600}
.mjd .node .sub{fill:var(--muted);font-size:11.5px}
.mjd .edge path{fill:none;stroke:var(--line);stroke-width:1.5}
.mjd .edge[data-edge-role=error] path{stroke:var(--error);stroke-dasharray:5 4}
.mjd .edge[data-edge-role=return] path,.mjd .edge[data-edge-role=conditional] path{stroke:var(--line);stroke-dasharray:5 4}
.mjd .edge[data-main-path] path{stroke:var(--accent);stroke-width:2.5}
.mjd .edge[data-edge-role=return][data-main-path] path{stroke:var(--line);stroke-width:1.75;stroke-dasharray:5 4}
.mjd .edge text{fill:var(--muted);font-size:11.5px;paint-order:stroke;stroke:var(--bg);stroke-width:4px;stroke-linejoin:round}
.mjd .mk-line{fill:var(--line)} .mjd .mk-accent{fill:var(--accent)} .mjd .mk-error{fill:var(--error)}
.mjd .card rect{fill:var(--node);stroke:var(--grid)}
.mjd .card .bar{fill:var(--accent);stroke:none}
.mjd .card[data-card-tone=success] .bar{fill:var(--success)}
.mjd .card[data-card-tone=warning] .bar{fill:var(--warn)}
.mjd .card[data-card-tone=error] .bar{fill:var(--error)}
.mjd .card .ct{fill:var(--ink);font-size:13px;font-weight:600}
.mjd .card .cb{fill:var(--muted);font-size:12px}
.mjd .legend text{fill:var(--muted);font-size:11.5px}
`;
