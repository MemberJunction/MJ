import type { BlockRecord, FrozenBlockSnapshot } from './document-blocks.js';
import {
    ValidateProjectedFrozenDiagramScene,
    type ProjectedFrozenDiagramScene,
} from '../diagram/project-for-freeze.js';

type SnapshotData = Pick<FrozenBlockSnapshot, 'Rows' | 'Columns' | 'TotalRowCount'>;

export interface SnapshotComparison {
    AddedRows: number;
    RemovedRows: number;
    ModifiedCells: number;
    UnchangedRows: number;
    SampleDiffs: Array<{
        Kind: 'added' | 'removed' | 'modified';
        RowLabel: string;
        Summary: string;
    }>;
    LiveRowCount: number;
    FrozenRowCount: number;
    SchemaChanged: boolean;
    Complete: boolean;
}

/** Keep the inline drift preview short while still counting every change. */
const sampleLimit = 6;

/** Prefer the full primary key. Never overwrite a duplicate or treat an arbitrary first column as a key. */
function keyedRows(rows: BlockRecord[], keys: string[]): Map<string, BlockRecord> | null {
    if (!keys.length) return null;
    const result = new Map<string, BlockRecord>();
    for (const row of rows) {
        const parts = keys.map(key => row[key]);
        if (parts.some(value => value == null)) return null;
        const key = JSON.stringify(parts);
        if (result.has(key)) return null;
        result.set(key, row);
    }
    return result;
}

function positionalRows(rows: BlockRecord[]): Map<string, BlockRecord> {
    return new Map(rows.map((row, index) => [`Row ${index + 1}`, row]));
}

/** Compare hidden navigation fields from both projections, but never let them
 * change the identity of a row with a declared primary key. */
function comparisonFields(frozen: SnapshotData, live: SnapshotData, primaryKeys: readonly string[]) {
    const keys = new Set(primaryKeys);
    const navigation = new Set<string>();
    for (const data of [frozen, live]) {
        for (const column of data.Columns) {
            if (column.IsPrimaryKey) keys.add(column.Name);
            if (column.RecordIDFieldName) navigation.add(column.RecordIDFieldName);
        }
        for (const row of data.Rows) {
            for (const field of Object.keys(row)) {
                if (/^(id|recordid)$/i.test(field)) navigation.add(field);
            }
        }
    }
    return { keys: keys.size ? [...keys] : [...navigation], navigation: [...navigation] };
}

function hasCompleteCoverage(data: SnapshotData, keys: string[], navigation: string[]): boolean {
    return data.Rows.length === data.TotalRowCount && data.Columns.length > 0 &&
        new Set(data.Columns.map(column => column.Name)).size === data.Columns.length &&
        data.Rows.every(row => data.Columns.every(column => Object.hasOwn(row, column.Name)) &&
            navigation.every(field => Object.hasOwn(row, field)) &&
            keys.every(key => Object.hasOwn(row, key) && row[key] != null));
}

/** Compare only the two viewer-projected datasets. A partial comparison cannot establish equivalence. */
export function CompareSnapshotRows(frozen: SnapshotData, live: SnapshotData, primaryKeys: readonly string[] = []): SnapshotComparison {
    const liveFields = new Map(live.Columns.map(column => [column.Name, column]));
    const shared = frozen.Columns.filter(column => liveFields.has(column.Name));
    const { keys, navigation } = comparisonFields(frozen, live, primaryKeys);
    const compared = [...new Set([...shared.map(column => column.Name), ...keys, ...navigation])];
    const frozenIndex = keyedRows(frozen.Rows, keys);
    const liveIndex = keyedRows(live.Rows, keys);
    const before = frozenIndex && liveIndex ? frozenIndex : positionalRows(frozen.Rows);
    const after = frozenIndex && liveIndex ? liveIndex : positionalRows(live.Rows);
    const result: SnapshotComparison = {
        AddedRows: 0, RemovedRows: 0, ModifiedCells: 0, UnchangedRows: 0, SampleDiffs: [],
        LiveRowCount: live.Rows.length, FrozenRowCount: frozen.Rows.length,
        SchemaChanged: shared.length !== frozen.Columns.length || shared.length !== live.Columns.length ||
            shared.some(column => {
                const current = liveFields.get(column.Name);
                return column.Type !== current?.Type || column.RecordIDFieldName !== current?.RecordIDFieldName ||
                    Boolean(column.IsPrimaryKey) !== Boolean(current?.IsPrimaryKey);
            }),
        Complete: hasCompleteCoverage(frozen, keys, navigation) && hasCompleteCoverage(live, keys, navigation),
    };
    const sample = (Kind: SnapshotComparison['SampleDiffs'][number]['Kind'], RowLabel: string, Summary: string): void => {
        if (result.SampleDiffs.length < sampleLimit) result.SampleDiffs.push({ Kind, RowLabel, Summary });
    };
    for (const [key, row] of after) {
        const previous = before.get(key);
        if (!previous) {
            result.AddedRows++;
            sample('added', key, 'Added since the snapshot was frozen.');
            continue;
        }
        const changed = compared.filter(name => JSON.stringify(previous[name]) !== JSON.stringify(row[name]));
        if (changed.length) {
            result.ModifiedCells += changed.length;
            sample('modified', key, changed.join(', '));
        } else {
            result.UnchangedRows++;
        }
    }
    for (const key of before.keys()) {
        if (after.has(key)) continue;
        result.RemovedRows++;
        sample('removed', key, 'Absent from current results.');
    }
    return result;
}

/** Safe structural comparison between two already-projected frozen/live Diagram or Workflow scenes (§2.7.3). */
export interface DiagramSceneComparison {
    Valid: boolean;
    SourceTypeChanged: boolean;
    PageChanged: boolean;
    VersionChanged: boolean;
    AddedNodes: number;
    RemovedNodes: number;
    ModifiedNodes: number;
    AddedEdges: number;
    RemovedEdges: number;
    AddedGroups: number;
    RemovedGroups: number;
    CardMaskDelta: number;
    ErrorMessage?: string;
}

/**
 * Compares two validated `ProjectedFrozenDiagramScene` payloads structurally without ever
 * accessing unprojected raw source documents or live KPI card results (§2.7.3).
 */
export function CompareDiagramFrozenScenes(
    frozenScene: string | ProjectedFrozenDiagramScene | null | undefined,
    liveScene: string | ProjectedFrozenDiagramScene | null | undefined,
): DiagramSceneComparison {
    const empty: DiagramSceneComparison = {
        Valid: false,
        SourceTypeChanged: false,
        PageChanged: false,
        VersionChanged: false,
        AddedNodes: 0,
        RemovedNodes: 0,
        ModifiedNodes: 0,
        AddedEdges: 0,
        RemovedEdges: 0,
        AddedGroups: 0,
        RemovedGroups: 0,
        CardMaskDelta: 0,
    };
    const left = ValidateProjectedFrozenDiagramScene(frozenScene);
    if (!left.Valid || !left.Scene) {
        return { ...empty, ErrorMessage: left.ErrorMessage ?? 'Frozen scene is invalid.' };
    }
    const right = ValidateProjectedFrozenDiagramScene(liveScene);
    if (!right.Valid || !right.Scene) {
        return { ...empty, ErrorMessage: right.ErrorMessage ?? 'Live scene is invalid.' };
    }
    const f = left.Scene;
    const l = right.Scene;
    const frozenNodes = new Map(f.Nodes.map((n) => [n.SceneID, n]));
    const liveNodes = new Map(l.Nodes.map((n) => [n.SceneID, n]));
    let addedNodes = 0;
    let removedNodes = 0;
    let modifiedNodes = 0;
    for (const [id, node] of liveNodes) {
        const prev = frozenNodes.get(id);
        if (!prev) {
            addedNodes++;
        } else if (prev.Label !== node.Label || prev.Kind !== node.Kind || JSON.stringify(prev.Bounds) !== JSON.stringify(node.Bounds)) {
            modifiedNodes++;
        }
    }
    for (const id of frozenNodes.keys()) {
        if (!liveNodes.has(id)) removedNodes++;
    }
    return {
        Valid: true,
        SourceTypeChanged: f.SourceType !== l.SourceType,
        PageChanged: f.PageID !== l.PageID,
        VersionChanged: f.SourceVersionID !== l.SourceVersionID,
        AddedNodes: addedNodes,
        RemovedNodes: removedNodes,
        ModifiedNodes: modifiedNodes,
        AddedEdges: Math.max(0, l.Edges.length - f.Edges.length),
        RemovedEdges: Math.max(0, f.Edges.length - l.Edges.length),
        AddedGroups: Math.max(0, l.Groups.length - f.Groups.length),
        RemovedGroups: Math.max(0, f.Groups.length - l.Groups.length),
        CardMaskDelta: l.CardMasks.length - f.CardMasks.length,
    };
}
