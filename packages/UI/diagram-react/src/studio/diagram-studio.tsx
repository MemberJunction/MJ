/**
 * L2R React 19 Diagram Studio shell composing L1R components and L2R hooks.
 * Accepts injected resolvers and emits controlled intents — zero Router or singleton coupling.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
    DiagramIdsEqual,
    type ApplyErdSchemaRefresh,
    type DiagramDocument,
    type ErdLiveDiagramOperation,
    type ErdMetadataSnapshot,
    type ProjectedLiveNodeIdentity,
} from '@memberjunction/diagram-core';
import {
    LiveBindingPicker,
    LiveRecordPreviewCard,
    MJDiagramCanvas,
    SchemaDriftBanner,
    SchemaEntityPicker,
    type MJDiagramCanvasHandle,
    type SchemaPickerGroup,
} from '../index.js';
import {
    useErdSchemaDrift,
    type ErdMetadataSnapshotResolver,
} from './use-erd-schema-drift.js';
import {
    useLiveDiagramBindings,
    type LiveDiagramBindingResolver,
} from './use-live-diagram-bindings.js';

/** Props for L2R {@link MJDiagramStudio}. */
export interface MJDiagramStudioProps {
    Document: DiagramDocument;
    BaseRevision?: string;
    ReadOnly?: boolean;
    Schemas?: readonly SchemaPickerGroup[];
    ErdMetadataResolver?: ErdMetadataSnapshotResolver | null;
    LiveBindingResolver?: LiveDiagramBindingResolver | null;
    OnOperationRequested?: (op: ErdLiveDiagramOperation, snapshot?: ErdMetadataSnapshot | null) => void;
    OnAddEntitiesRequested?: (entityIds: readonly string[]) => void;
    OnOpenRecordRequested?: (entityName: string, recordId: string) => void;
    OnExportRequested?: (format: 'svg' | 'mermaid' | 'json') => void;
    OnShowGridChangeRequested?: (showGrid: boolean) => void;
}

/** Full L2R React 19 Studio surface with Editable ERD + Live Data Binding parity. */
export function MJDiagramStudio(props: MJDiagramStudioProps) {
    const canvasRef = useRef<MJDiagramCanvasHandle | null>(null);
    const activePageId = props.Document.Pages?.[0]?.ID ?? 'page_default';
    const activeLayerId =
        props.Document.Layers?.find((l) => DiagramIdsEqual(l.PageID, activePageId) && !l.Locked)?.ID ??
        props.Document.Layers?.[0]?.ID ??
        'layer_default';

    const [searchQuery, setSearchQuery] = useState('');
    const [selectedPickerIds, setSelectedPickerIds] = useState<string[]>([]);
    const [paused, setPaused] = useState(false);
    const [selectedRenderNodeId, setSelectedRenderNodeId] = useState<string | null>(null);
    const [livePickerOpen, setLivePickerOpen] = useState(false);
    const [localShowGridOverride, setLocalShowGridOverride] = useState<boolean | null>(null);

    const canPersistGrid = !props.ReadOnly && Boolean(props.OnShowGridChangeRequested);

    useEffect(() => {
        setLocalShowGridOverride(null);
    }, [props.Document.ID, props.Document.ShowGrid, canPersistGrid]);

    const effectiveShowGrid = canPersistGrid
        ? (props.Document.ShowGrid ?? true)
        : (localShowGridOverride ?? (props.Document.ShowGrid ?? true));

    const handleToggleGrid = (): void => {
        const nextShowGrid = !effectiveShowGrid;
        if (canPersistGrid) {
            props.OnShowGridChangeRequested!(nextShowGrid);
        } else {
            const docDefault = props.Document.ShowGrid ?? true;
            setLocalShowGridOverride(nextShowGrid === docDefault ? null : nextShowGrid);
        }
    };

    const hasLiveBindings = useMemo(
        () =>
            props.Document.Groups.some((g) => Boolean(g.Binding)) ||
            props.Document.Nodes.some((n) => n.Card?.Kind === 'LiveEntityRecord'),
        [props.Document.Groups, props.Document.Nodes],
    );

    const driftState = useErdSchemaDrift({
        Document: props.Document,
        PageID: activePageId,
        BaseRevision: props.BaseRevision ?? 'rev-0',
        Resolver: props.ErdMetadataResolver ?? null,
    });

    const liveState = useLiveDiagramBindings({
        Document: props.Document,
        Resolver: props.LiveBindingResolver ?? null,
        Paused: paused,
    });

    const existingEntityIds = useMemo(
        () =>
            props.Document.Nodes.filter(
                (n) => Boolean(n.ErdBinding) && DiagramIdsEqual(n.PageID ?? activePageId, activePageId),
            ).map((n) => n.ErdBinding!.EntityID),
        [activePageId, props.Document.Nodes],
    );

    const entityNamesById = useMemo(() => {
        const map: Record<string, string> = {};
        for (const n of props.Document.Nodes) {
            if (n.ErdBinding) map[n.ErdBinding.EntityID] = n.ErdBinding.EntityName;
        }
        return map;
    }, [props.Document.Nodes]);

    const inspectedIdentity: ProjectedLiveNodeIdentity | null = useMemo(() => {
        if (!selectedRenderNodeId) return null;
        return liveState.ProjectedNodeIdentityByRenderNodeId.get(selectedRenderNodeId) ?? null;
    }, [liveState.ProjectedNodeIdentityByRenderNodeId, selectedRenderNodeId]);

    const handleRefreshSchema = (entityIds: readonly string[]): void => {
        const op: ApplyErdSchemaRefresh | null = driftState.BuildRefreshOperation(entityIds);
        if (op) {
            props.OnOperationRequested?.(op, driftState.Snapshot);
        }
    };

    const handleToggleEntity = (entityId: string): void => {
        setSelectedPickerIds((prev) =>
            prev.some((id) => DiagramIdsEqual(id, entityId))
                ? prev.filter((id) => !DiagramIdsEqual(id, entityId))
                : [...prev, entityId],
        );
    };

    const handleToggleSchema = (schemaName: string): void => {
        const group = props.Schemas?.find((s) => s.SchemaName === schemaName);
        if (!group) return;
        const addableIds = group.Entities.filter(
            (e) => !existingEntityIds.some((ex) => DiagramIdsEqual(ex, e.EntityID)),
        ).map((e) => e.EntityID);
        if (addableIds.length === 0) return;

        setSelectedPickerIds((prev) => {
            const allSelected = addableIds.every((id) => prev.some((p) => DiagramIdsEqual(p, id)));
            if (allSelected) {
                return prev.filter((p) => !addableIds.some((id) => DiagramIdsEqual(id, p)));
            }
            const next = [...prev];
            for (const id of addableIds) {
                if (!next.some((p) => DiagramIdsEqual(p, id))) next.push(id);
            }
            return next;
        });
    };

    const handleAddSelected = (): void => {
        if (selectedPickerIds.length === 0) return;
        props.OnAddEntitiesRequested?.(selectedPickerIds);
        setSelectedPickerIds([]);
    };

    const inspectedHandle = useMemo(() => {
        if (!inspectedIdentity) return null;
        return (
            props.Document.Nodes.find(
                (n) =>
                    n.BoundRecordHandle &&
                    DiagramIdsEqual(n.BoundRecordHandle.PageID, inspectedIdentity.PageID) &&
                    DiagramIdsEqual(n.BoundRecordHandle.OwnerID, inspectedIdentity.OwnerID) &&
                    n.BoundRecordHandle.BindingKey === inspectedIdentity.BindingKey,
            ) ?? null
        );
    }, [inspectedIdentity, props.Document.Nodes]);

    const availableEntityNames = useMemo(
        () => (props.Schemas ?? []).flatMap((s) => s.Entities.map((e) => e.EntityName)),
        [props.Schemas],
    );

    return (
        <div className="mj-diagram-studio" data-preset={props.Document.Preset ?? 'diagram'}>
            <header className="mj-diagram-studio-toolbar">
                <div className="mj-diagram-studio-title">
                    <strong>{props.Document.Title ?? 'Diagram Studio'}</strong>
                    {hasLiveBindings ? (
                        <span className="mj-live-pill">
                            {paused ? 'Paused' : 'Live Data'} · {liveState.LiveRecordCount} records
                            {liveState.FlsGuardActive ? ' · FLS Guard Active' : ''}
                        </span>
                    ) : null}
                </div>
                <div className="mj-diagram-studio-actions">
                    {!props.ReadOnly ? (
                        <button
                            type="button"
                            className="mj-btn mj-btn--primary"
                            onClick={() => setLivePickerOpen(true)}
                        >
                            + Add Live Data
                        </button>
                    ) : null}
                    {hasLiveBindings ? (
                        <>
                            <button type="button" className="mj-btn" onClick={liveState.RefreshNow}>
                                Refresh Now
                            </button>
                            <button type="button" className="mj-btn" onClick={() => setPaused((v) => !v)}>
                                {paused ? 'Resume Live' : 'Pause Live'}
                            </button>
                        </>
                    ) : null}
                    <button
                        type="button"
                        className={`mj-btn${effectiveShowGrid ? ' mj-btn--selected' : ''}`}
                        aria-pressed={effectiveShowGrid}
                        aria-label="Grid"
                        title={effectiveShowGrid ? 'Hide grid' : 'Show grid'}
                        data-testid="react-studio-grid-toggle"
                        onClick={handleToggleGrid}
                    >
                        Grid
                    </button>
                    <button type="button" className="mj-btn" onClick={() => canvasRef.current?.FitToView()}>
                        Fit View
                    </button>
                    {props.OnExportRequested ? (
                        <>
                            <button
                                type="button"
                                className="mj-btn"
                                onClick={() => props.OnExportRequested?.('svg')}
                            >
                                Export SVG
                            </button>
                            <button
                                type="button"
                                className="mj-btn"
                                onClick={() => props.OnExportRequested?.('mermaid')}
                            >
                                Export Mermaid
                            </button>
                        </>
                    ) : null}
                </div>
            </header>

            {driftState.Drift && !driftState.Dismissed ? (
                <SchemaDriftBanner
                    Drift={driftState.Drift}
                    EntityNamesById={entityNamesById}
                    ComparableEntityIDs={driftState.Snapshot?.ComparableEntityIDs}
                    OnRefreshSchema={handleRefreshSchema}
                    OnDismiss={driftState.DismissCurrentDrift}
                />
            ) : null}

            <div className="mj-diagram-studio-body">
                {props.Document.Preset === 'erd' && props.Schemas && props.Schemas.length > 0 ? (
                    <aside className="mj-diagram-studio-sidebar">
                        <SchemaEntityPicker
                            Schemas={props.Schemas}
                            ExistingEntityIDs={existingEntityIds}
                            SelectedEntityIDs={selectedPickerIds}
                            SearchQuery={searchQuery}
                            OnSearchQueryChange={setSearchQuery}
                            OnToggleEntity={handleToggleEntity}
                            OnToggleSchema={handleToggleSchema}
                            OnConfirmAdd={handleAddSelected}
                        />
                    </aside>
                ) : null}

                <main className="mj-diagram-studio-stage">
                    <MJDiagramCanvas
                        ref={canvasRef}
                        Document={liveState.RenderDocument}
                        ReadOnly={props.ReadOnly}
                        Controlled={true}
                        ShowToolbar={false}
                        ShowPalette={false}
                        ShowMinimap={true}
                        ShowGrid={canPersistGrid ? undefined : (localShowGridOverride ?? undefined)}
                        OnElementActivated={(args) => {
                            if (args.Kind !== 'node') return;
                            if (liveState.ProjectedNodeIdentityByRenderNodeId.has(args.ElementID)) {
                                setSelectedRenderNodeId(args.ElementID);
                            } else {
                                setSelectedRenderNodeId(null);
                            }
                        }}
                    />
                </main>

                {inspectedIdentity ? (
                    <aside className="mj-diagram-studio-inspector">
                        {(() => {
                            const sep = inspectedIdentity.BindingKey.indexOf('::');
                            const entityName = sep > 0 ? inspectedIdentity.BindingKey.slice(0, sep) : 'Entity';
                            const titleCell = inspectedIdentity.Member.Cells['TitleField'] ?? Object.values(inspectedIdentity.Member.Cells)[0];
                            const subtitleCell = inspectedIdentity.Member.Cells['SubtitleField'];
                            return (
                        <LiveRecordPreviewCard
                            EntityName={entityName}
                            BindingKey={inspectedIdentity.BindingKey}
                            Title={titleCell?.Kind === 'value' ? titleCell.Text : entityName}
                            Subtitle={subtitleCell?.Kind === 'value' ? subtitleCell.Text : undefined}
                            Cells={inspectedIdentity.Member.Cells}
                            Pinned={inspectedHandle?.LayoutPin === 'user'}
                            OnOpenRecord={() => {
                                const sep = inspectedIdentity.BindingKey.indexOf('::');
                                if (sep > 0) {
                                    props.OnOpenRecordRequested?.(
                                        inspectedIdentity.BindingKey.slice(0, sep),
                                        inspectedIdentity.BindingKey.slice(sep + 2),
                                    );
                                }
                            }}
                            OnTogglePin={() => {
                                const key = inspectedIdentity.BindingKey;
                                if (inspectedHandle?.LayoutPin === 'user') {
                                    props.OnOperationRequested?.({
                                        Kind: 'ClearBoundRecordPin',
                                        PageID: inspectedIdentity.PageID,
                                        OwnerID: inspectedIdentity.OwnerID,
                                        BindingKey: key,
                                    });
                                } else {
                                    const renderNode = liveState.RenderDocument.Nodes.find((n) =>
                                        DiagramIdsEqual(n.ID, inspectedIdentity.RenderNodeID),
                                    );
                                    props.OnOperationRequested?.({
                                        Kind: 'UpsertBoundRecordPin',
                                        PageID: inspectedIdentity.PageID,
                                        OwnerID: inspectedIdentity.OwnerID,
                                        BindingKey: key,
                                        Position: renderNode?.Position ?? { X: 120, Y: 120 },
                                    });
                                }
                            }}
                            OnClose={() => setSelectedRenderNodeId(null)}
                        />
                            );
                        })()}
                    </aside>
                ) : null}
            </div>

            <LiveBindingPicker
                PageID={activePageId}
                LayerID={activeLayerId}
                Open={livePickerOpen}
                AvailableEntityNames={availableEntityNames}
                OnConfirm={(op) => {
                    setLivePickerOpen(false);
                    props.OnOperationRequested?.(op);
                }}
                OnCancel={() => setLivePickerOpen(false)}
            />
        </div>
    );
}
