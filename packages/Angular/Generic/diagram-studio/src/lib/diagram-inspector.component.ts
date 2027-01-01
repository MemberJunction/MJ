import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import {
    DiagramIdsEqual,
    type DiagramAlignment,
    type DiagramAnnotation,
    type DiagramDistributionAxis,
    type DiagramDocument,
    type DiagramEdge,
    type DiagramEdgeLineStyle,
    type DiagramEdgeRouting,
    type DiagramGroup,
    type DiagramLayoutDirection,
    type DiagramMarkerKind,
    type DiagramNode,
    type DiagramOperation,
    type DiagramSelection,
    type DiagramShapeKind,
} from '@memberjunction/diagram-core';

const INSPECTOR_SHAPE_KINDS: ReadonlyArray<{ Value: DiagramShapeKind; Label: string }> = [
    { Value: 'process', Label: 'Process' }, { Value: 'decision', Label: 'Decision' },
    { Value: 'start-end', Label: 'Start / End' }, { Value: 'subprocess', Label: 'Subprocess' },
    { Value: 'data', Label: 'Data I/O' }, { Value: 'database', Label: 'Database' },
    { Value: 'document', Label: 'Document' }, { Value: 'actor', Label: 'Actor' },
    { Value: 'manual-operation', Label: 'Manual Step' }, { Value: 'note', Label: 'Note' },
    { Value: 'sticky', Label: 'Sticky Note' }, { Value: 'callout', Label: 'Callout' },
    { Value: 'page-reference', Label: 'Page Link' }, { Value: 'lifeline', Label: 'Lifeline' },
    { Value: 'table', Label: 'Table' }, { Value: 'card', Label: 'Data Card' },
];

const INSPECTOR_ACCENT_TOKENS: ReadonlyArray<{ Value: string; Label: string }> = [
    { Value: 'var(--mj-brand-primary)', Label: 'Brand Primary' },
    { Value: 'var(--mj-status-info)', Label: 'Info' },
    { Value: 'var(--mj-status-success)', Label: 'Success' },
    { Value: 'var(--mj-status-warning)', Label: 'Warning' },
    { Value: 'var(--mj-status-error)', Label: 'Error' },
    { Value: 'var(--mj-text-violet)', Label: 'Violet' },
];

/**
 * Controlled L2A inspector panel for the active selection or document settings inside `<mj-diagram-studio>`.
 * Emits typed `DiagramOperation[]` intents without mutating the input document directly.
 */
@Component({
    selector: 'mj-diagram-inspector',
    standalone: true,
    imports: [MJButtonDirective],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <div class="mj-di" data-testid="diagram-inspector">
            @if (SelectedNode; as node) {
                <div class="mj-di__section">
                    <div class="mj-di__heading"><i class="fa-solid fa-vector-square"></i><span>Shape Properties</span></div>
                    <label class="mj-di__field"><span class="mj-di__label">Label</span>
                        <input type="text" class="mj-di__input" data-testid="inspector-node-label" [value]="node.Label" [disabled]="ReadOnly || node.Locked" (change)="OnNodeLabelChange(node, $event)" />
                    </label>
                    <label class="mj-di__field"><span class="mj-di__label">Subtitle</span>
                        <input type="text" class="mj-di__input" data-testid="inspector-node-subtitle" [value]="node.Subtitle ?? ''" [disabled]="ReadOnly || node.Locked" (change)="OnNodeSubtitleChange(node, $event)" />
                    </label>
                    <label class="mj-di__field"><span class="mj-di__label">Shape Kind</span>
                        <select class="mj-di__select" data-testid="inspector-node-kind" [value]="node.Kind" [disabled]="ReadOnly || node.Locked" (change)="OnNodeKindChange(node, $event)">
                            @for (item of ShapeKinds; track item.Value) { <option [value]="item.Value" [selected]="item.Value === node.Kind">{{ item.Label }}</option> }
                        </select>
                    </label>
                    <label class="mj-di__field"><span class="mj-di__label">Accent Token</span>
                        <select class="mj-di__select" data-testid="inspector-node-accent" [value]="node.AccentColor ?? 'var(--mj-brand-primary)'" [disabled]="ReadOnly || node.Locked" (change)="OnNodeAccentChange(node, $event)">
                            @for (tok of AccentTokens; track tok.Value) { <option [value]="tok.Value" [selected]="tok.Value === (node.AccentColor ?? 'var(--mj-brand-primary)')">{{ tok.Label }}</option> }
                        </select>
                    </label>
                    <div class="mj-di__coords"><span>X: {{ node.Position.X }}</span><span>Y: {{ node.Position.Y }}</span><span>W: {{ node.Size.Width }}</span><span>H: {{ node.Size.Height }}</span></div>
                    <div class="mj-di__actions">
                        <button type="button" mjButton variant="outline" size="sm" data-testid="inspector-duplicate-btn" [disabled]="ReadOnly" (click)="DuplicateRequested.emit()">
                            <i class="fa-solid fa-clone"></i> Duplicate
                        </button>
                        <button type="button" mjButton variant="outline" size="sm" data-testid="inspector-toggle-node-lock" [disabled]="ReadOnly" (click)="ToggleNodeLock(node)">
                            <i class="fa-solid" [class.fa-lock]="node.Locked" [class.fa-lock-open]="!node.Locked"></i> {{ node.Locked ? 'Unlock' : 'Lock' }}
                        </button>
                        <button type="button" mjButton variant="danger" size="sm" data-testid="inspector-delete-node" [disabled]="ReadOnly || node.Locked" (click)="DeleteNode(node)">
                            <i class="fa-solid fa-trash"></i> Delete
                        </button>
                    </div>
                    @if (SelectedNodeCount >= 2) {
                        <div class="mj-di__arrange" data-testid="inspector-arrange-section">
                            <span class="mj-di__label">Arrange ({{ SelectedNodeCount }} shapes)</span>
                            <div class="mj-di__arrange-grid">
                                <button type="button" mjButton variant="outline" size="sm" data-testid="inspector-align-left" [disabled]="ReadOnly" (click)="AlignRequested.emit('left')">Left</button>
                                <button type="button" mjButton variant="outline" size="sm" data-testid="inspector-align-center" [disabled]="ReadOnly" (click)="AlignRequested.emit('center-x')">Center</button>
                                <button type="button" mjButton variant="outline" size="sm" data-testid="inspector-align-right" [disabled]="ReadOnly" (click)="AlignRequested.emit('right')">Right</button>
                                <button type="button" mjButton variant="outline" size="sm" data-testid="inspector-align-top" [disabled]="ReadOnly" (click)="AlignRequested.emit('top')">Top</button>
                                <button type="button" mjButton variant="outline" size="sm" data-testid="inspector-align-middle" [disabled]="ReadOnly" (click)="AlignRequested.emit('center-y')">Middle</button>
                                <button type="button" mjButton variant="outline" size="sm" data-testid="inspector-align-bottom" [disabled]="ReadOnly" (click)="AlignRequested.emit('bottom')">Bottom</button>
                            </div>
                            <div class="mj-di__actions">
                                <button type="button" mjButton variant="outline" size="sm" data-testid="inspector-distribute-horizontal" [disabled]="ReadOnly || SelectedNodeCount < 3" (click)="DistributeRequested.emit('horizontal')">Distribute H</button>
                                <button type="button" mjButton variant="outline" size="sm" data-testid="inspector-distribute-vertical" [disabled]="ReadOnly || SelectedNodeCount < 3" (click)="DistributeRequested.emit('vertical')">Distribute V</button>
                            </div>
                        </div>
                    }
                </div>
            } @else if (SelectedEdge; as edge) {
                <div class="mj-di__section">
                    <div class="mj-di__heading"><i class="fa-solid fa-arrow-right-long"></i><span>Connector Properties</span></div>
                    <label class="mj-di__field"><span class="mj-di__label">Label</span>
                        <input type="text" class="mj-di__input" data-testid="inspector-edge-label" [value]="edge.Label ?? ''" [disabled]="ReadOnly" (change)="OnEdgeLabelChange(edge, $event)" />
                    </label>
                    <label class="mj-di__field"><span class="mj-di__label">Routing</span>
                        <select class="mj-di__select" data-testid="inspector-edge-routing" [value]="edge.Routing ?? Document?.DefaultRouting ?? 'orthogonal'" [disabled]="ReadOnly" (change)="OnEdgeRoutingChange(edge, $event)">
                            <option value="orthogonal">Orthogonal</option><option value="curved">Curved</option><option value="straight">Straight</option>
                        </select>
                    </label>
                    <label class="mj-di__field"><span class="mj-di__label">Line Style</span>
                        <select class="mj-di__select" data-testid="inspector-edge-style" [value]="edge.LineStyle ?? 'solid'" [disabled]="ReadOnly" (change)="OnEdgeLineStyleChange(edge, $event)">
                            <option value="solid">Solid</option><option value="dashed">Dashed</option><option value="dotted">Dotted</option>
                        </select>
                    </label>
                    <label class="mj-di__field"><span class="mj-di__label">End Marker</span>
                        <select class="mj-di__select" data-testid="inspector-edge-marker" [value]="edge.EndMarker ?? 'arrow'" [disabled]="ReadOnly" (change)="OnEdgeEndMarkerChange(edge, $event)">
                            <option value="arrow">Arrow</option><option value="open-arrow">Open Arrow</option><option value="diamond">Diamond</option><option value="circle">Circle</option><option value="none">None</option>
                        </select>
                    </label>
                    <div class="mj-di__actions">
                        <button type="button" mjButton variant="danger" size="sm" data-testid="inspector-delete-edge" [disabled]="ReadOnly" (click)="DeleteEdge(edge)"><i class="fa-solid fa-trash"></i> Delete</button>
                    </div>
                </div>
            } @else if (SelectedGroup; as group) {
                <div class="mj-di__section">
                    <div class="mj-di__heading"><i class="fa-solid fa-object-group"></i><span>Group / Lane</span></div>
                    <label class="mj-di__field"><span class="mj-di__label">Heading</span>
                        <input type="text" class="mj-di__input" data-testid="inspector-group-label" [value]="group.Label" [disabled]="ReadOnly || group.Locked" (change)="OnGroupLabelChange(group, $event)" />
                    </label>
                    <div class="mj-di__actions">
                        <button type="button" mjButton variant="outline" size="sm" data-testid="inspector-toggle-group-collapse" [disabled]="ReadOnly || group.Locked" (click)="ToggleGroupCollapse(group)">
                            <i class="fa-solid" [class.fa-expand]="group.Collapsed" [class.fa-compress]="!group.Collapsed"></i> {{ group.Collapsed ? 'Expand' : 'Collapse' }}
                        </button>
                        <button type="button" mjButton variant="outline" size="sm" data-testid="inspector-ungroup" [disabled]="ReadOnly || group.Locked" (click)="Ungroup(group)">Ungroup</button>
                    </div>
                </div>
            } @else if (SelectedAnnotation; as note) {
                <div class="mj-di__section">
                    <div class="mj-di__heading"><i class="fa-solid fa-note-sticky"></i><span>Annotation</span></div>
                    <label class="mj-di__field"><span class="mj-di__label">Text</span>
                        <textarea class="mj-di__textarea" rows="4" data-testid="inspector-annotation-text" [value]="note.Text" [disabled]="ReadOnly || note.Locked" (change)="OnAnnotationTextChange(note, $event)"></textarea>
                    </label>
                    <div class="mj-di__actions">
                        <button type="button" mjButton variant="danger" size="sm" data-testid="inspector-delete-annotation" [disabled]="ReadOnly || note.Locked" (click)="DeleteAnnotation(note)"><i class="fa-solid fa-trash"></i> Delete</button>
                    </div>
                </div>
            } @else if (Document; as doc) {
                <div class="mj-di__section">
                    <div class="mj-di__heading"><i class="fa-solid fa-sliders"></i><span>Diagram Settings</span></div>
                    <label class="mj-di__field"><span class="mj-di__label">Title</span>
                        <input type="text" class="mj-di__input" data-testid="inspector-doc-title" [value]="doc.Title" [disabled]="ReadOnly" (change)="OnDocTitleChange($event)" />
                    </label>
                    <label class="mj-di__field"><span class="mj-di__label">Layout Direction</span>
                        <select class="mj-di__select" data-testid="inspector-doc-direction" [value]="doc.Direction ?? 'vertical'" [disabled]="ReadOnly" (change)="OnDocDirectionChange($event)">
                            <option value="vertical">Top to Bottom (TB)</option><option value="horizontal">Left to Right (LR)</option>
                        </select>
                    </label>
                    <label class="mj-di__field"><span class="mj-di__label">Default Routing</span>
                        <select class="mj-di__select" data-testid="inspector-doc-routing" [value]="doc.DefaultRouting ?? 'orthogonal'" [disabled]="ReadOnly" (change)="OnDocRoutingChange($event)">
                            <option value="orthogonal">Orthogonal</option><option value="curved">Curved</option><option value="straight">Straight</option>
                        </select>
                    </label>
                    <label class="mj-di__field"><span class="mj-di__label">Canvas Grid</span>
                        <select class="mj-di__select" data-testid="inspector-doc-show-grid" [value]="EffectiveShowGrid ? 'on' : 'off'" (change)="OnDocShowGridChange($event)">
                            <option value="on">Visible</option><option value="off">Hidden</option>
                        </select>
                    </label>
                    <label class="mj-di__field"><span class="mj-di__label">Theme Appearance</span>
                        <select class="mj-di__select" data-testid="inspector-doc-appearance" [value]="Appearance" (change)="OnAppearanceSelect($event)">
                            <option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option>
                        </select>
                    </label>
                </div>
            }
        </div>
    `,
    styles: [`
        .mj-di { display: flex; flex-direction: column; gap: 12px; padding: 12px; color: var(--mj-text-primary); font-size: 13px; }
        .mj-di__section { display: flex; flex-direction: column; gap: 10px; }
        .mj-di__heading { display: flex; align-items: center; gap: 8px; font-weight: 600; color: var(--mj-text-primary); padding-bottom: 6px; border-bottom: 1px solid var(--mj-border-subtle); }
        .mj-di__field { display: flex; flex-direction: column; gap: 4px; }
        .mj-di__label { font-size: 11px; font-weight: 600; color: var(--mj-text-secondary); }
        .mj-di__input, .mj-di__select, .mj-di__textarea { width: 100%; box-sizing: border-box; padding: 6px 8px; border-radius: 6px; border: 1px solid var(--mj-border-default); background: var(--mj-bg-surface); color: var(--mj-text-primary); font-size: 13px; }
        .mj-di__input:focus, .mj-di__select:focus, .mj-di__textarea:focus { outline: 2px solid var(--mj-border-focus); outline-offset: 1px; }
        .mj-di__coords { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px 8px; padding: 6px 8px; border-radius: 6px; background: var(--mj-bg-surface-sunken); color: var(--mj-text-muted); font-size: 11px; }
        .mj-di__actions { display: flex; flex-wrap: wrap; gap: 8px; padding-top: 4px; }
        .mj-di__arrange { display: flex; flex-direction: column; gap: 6px; padding-top: 8px; border-top: 1px solid var(--mj-border-subtle); }
        .mj-di__arrange-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 4px; }
    `],
})
export class DiagramInspectorComponent {
    private _document: DiagramDocument | null = null;
    private _selection: DiagramSelection = { NodeIDs: [], EdgeIDs: [], GroupIDs: [], AnnotationIDs: [] };
    private _readOnly = false;
    private _appearance: 'system' | 'light' | 'dark' = 'system';
    private _showGrid: boolean | null = null;

    public readonly ShapeKinds = INSPECTOR_SHAPE_KINDS;
    public readonly AccentTokens = INSPECTOR_ACCENT_TOKENS;

    @Input() public set Document(value: DiagramDocument | null) { this._document = value; }
    public get Document(): DiagramDocument | null { return this._document; }

    @Input() public set Selection(value: DiagramSelection | null) { this._selection = value ?? { NodeIDs: [], EdgeIDs: [], GroupIDs: [], AnnotationIDs: [] }; }
    public get Selection(): DiagramSelection { return this._selection; }

    @Input() public set ReadOnly(value: boolean) { this._readOnly = Boolean(value); }
    public get ReadOnly(): boolean { return this._readOnly; }

    @Input() public set Appearance(value: 'system' | 'light' | 'dark') { this._appearance = value ?? 'system'; }
    public get Appearance(): 'system' | 'light' | 'dark' { return this._appearance; }

    @Input() public set ShowGrid(value: boolean | null) { this._showGrid = value === null || value === undefined ? null : Boolean(value); }
    public get ShowGrid(): boolean | null { return this._showGrid; }

    public get EffectiveShowGrid(): boolean {
        return this._showGrid ?? (this._document?.ShowGrid ?? true);
    }

    @Output() public readonly OperationsRequested = new EventEmitter<readonly DiagramOperation[]>();
    @Output() public readonly AppearanceChanged = new EventEmitter<'system' | 'light' | 'dark'>();
    @Output() public readonly ShowGridChanged = new EventEmitter<boolean>();
    @Output() public readonly DuplicateRequested = new EventEmitter<void>();
    @Output() public readonly AlignRequested = new EventEmitter<DiagramAlignment>();
    @Output() public readonly DistributeRequested = new EventEmitter<DiagramDistributionAxis>();

    public get SelectedNodeCount(): number {
        return this._selection.NodeIDs.length;
    }

    public get SelectedNode(): DiagramNode | null {
        const id = this._selection.NodeIDs[0];
        return id && this._document ? (this._document.Nodes.find((n) => DiagramIdsEqual(n.ID, id)) ?? null) : null;
    }

    public get SelectedEdge(): DiagramEdge | null {
        if (this.SelectedNode) return null;
        const id = this._selection.EdgeIDs[0];
        return id && this._document ? (this._document.Edges.find((e) => DiagramIdsEqual(e.ID, id)) ?? null) : null;
    }

    public get SelectedGroup(): DiagramGroup | null {
        if (this.SelectedNode || this.SelectedEdge) return null;
        const id = this._selection.GroupIDs[0];
        return id && this._document ? (this._document.Groups.find((g) => DiagramIdsEqual(g.ID, id)) ?? null) : null;
    }

    public get SelectedAnnotation(): DiagramAnnotation | null {
        if (this.SelectedNode || this.SelectedEdge || this.SelectedGroup) return null;
        const id = this._selection.AnnotationIDs?.[0];
        return id && this._document ? ((this._document.Annotations ?? []).find((a) => DiagramIdsEqual(a.ID, id)) ?? null) : null;
    }

    public OnNodeLabelChange(node: DiagramNode, event: Event): void { this.emitOps([{ Type: 'update_node', NodeID: node.ID, Changes: { Label: (event.target as HTMLInputElement).value } }]); }
    public OnNodeSubtitleChange(node: DiagramNode, event: Event): void { this.emitOps([{ Type: 'update_node', NodeID: node.ID, Changes: { Subtitle: (event.target as HTMLInputElement).value } }]); }
    public OnNodeKindChange(node: DiagramNode, event: Event): void { this.emitOps([{ Type: 'update_node', NodeID: node.ID, Changes: { Kind: (event.target as HTMLSelectElement).value as DiagramShapeKind } }]); }
    public OnNodeAccentChange(node: DiagramNode, event: Event): void { this.emitOps([{ Type: 'update_node', NodeID: node.ID, Changes: { AccentColor: (event.target as HTMLSelectElement).value } }]); }
    public ToggleNodeLock(node: DiagramNode): void { this.emitOps([{ Type: 'update_node', NodeID: node.ID, Changes: { Locked: !node.Locked } }]); }
    public DeleteNode(node: DiagramNode): void { this.emitOps([{ Type: 'delete_node', NodeID: node.ID, CascadeEdges: true }]); }
    public OnEdgeLabelChange(edge: DiagramEdge, event: Event): void { this.emitOps([{ Type: 'update_edge', EdgeID: edge.ID, Changes: { Label: (event.target as HTMLInputElement).value } }]); }
    public OnEdgeRoutingChange(edge: DiagramEdge, event: Event): void { this.emitOps([{ Type: 'update_edge', EdgeID: edge.ID, Changes: { Routing: (event.target as HTMLSelectElement).value as DiagramEdgeRouting } }]); }
    public OnEdgeLineStyleChange(edge: DiagramEdge, event: Event): void { this.emitOps([{ Type: 'update_edge', EdgeID: edge.ID, Changes: { LineStyle: (event.target as HTMLSelectElement).value as DiagramEdgeLineStyle } }]); }
    public OnEdgeEndMarkerChange(edge: DiagramEdge, event: Event): void { this.emitOps([{ Type: 'update_edge', EdgeID: edge.ID, Changes: { EndMarker: (event.target as HTMLSelectElement).value as DiagramMarkerKind } }]); }
    public DeleteEdge(edge: DiagramEdge): void { this.emitOps([{ Type: 'delete_edge', EdgeID: edge.ID }]); }
    public OnGroupLabelChange(group: DiagramGroup, event: Event): void { this.emitOps([{ Type: 'update_group', GroupID: group.ID, Changes: { Label: (event.target as HTMLInputElement).value } }]); }
    public ToggleGroupCollapse(group: DiagramGroup): void { this.emitOps([{ Type: 'update_group', GroupID: group.ID, Changes: { Collapsed: !group.Collapsed } }]); }
    public Ungroup(group: DiagramGroup): void { this.emitOps([{ Type: 'delete_group', GroupID: group.ID, Mode: 'ungroup' }]); }
    public OnAnnotationTextChange(note: DiagramAnnotation, event: Event): void { this.emitOps([{ Type: 'update_annotation', AnnotationID: note.ID, Changes: { Text: (event.target as HTMLTextAreaElement).value } }]); }
    public DeleteAnnotation(note: DiagramAnnotation): void { this.emitOps([{ Type: 'delete_annotation', AnnotationID: note.ID }]); }
    public OnDocTitleChange(event: Event): void { this.emitOps([{ Type: 'update_document', Changes: { Title: (event.target as HTMLInputElement).value } }]); }
    public OnDocDirectionChange(event: Event): void { this.emitOps([{ Type: 'update_document', Changes: { Direction: (event.target as HTMLSelectElement).value as DiagramLayoutDirection } }]); }
    public OnDocRoutingChange(event: Event): void { this.emitOps([{ Type: 'update_document', Changes: { DefaultRouting: (event.target as HTMLSelectElement).value as DiagramEdgeRouting } }]); }
    public OnDocShowGridChange(event: Event): void {
        const selectEl = event.target as HTMLSelectElement;
        const nextShowGrid = selectEl.value === 'on';
        if (this.ShowGridChanged.observed) {
            this.ShowGridChanged.emit(nextShowGrid);
        } else {
            this.emitOps([{ Type: 'update_document', Changes: { ShowGrid: nextShowGrid } }]);
        }
        // Keep the native <select> synchronized with authoritative state if a controlled host declines the change.
        selectEl.value = this.EffectiveShowGrid ? 'on' : 'off';
    }
    public OnAppearanceSelect(event: Event): void { this.AppearanceChanged.emit((event.target as HTMLSelectElement).value as 'system' | 'light' | 'dark'); }

    private emitOps(ops: readonly DiagramOperation[]): void {
        if (this._readOnly) return;
        this.OperationsRequested.emit(ops);
    }
}
