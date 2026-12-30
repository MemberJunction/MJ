import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import type { IMetadataProvider } from '@memberjunction/core';
import type { MJArtifactVersionEntity } from '@memberjunction/core-entities';
import {
    CanonicalDiagramKey,
    ImportDiagramFromJson,
    type DiagramDocument,
} from '@memberjunction/diagram-core';
import type { IArtifactVersionDiffViewer } from '../base-artifact-viewer.component';

/** Single structural change item between two diagram versions (§5.1). */
export interface DiagramDiffEntry {
    Key: string;
    Category: 'page' | 'layer' | 'group' | 'node' | 'edge' | 'annotation' | 'document';
    Status: 'added' | 'removed' | 'modified' | 'unchanged';
    Label: string;
    Details: string;
}

/** Computed structural diff summary across two DiagramDocuments. */
export interface DiagramStructuralDiffResult {
    Added: number;
    Removed: number;
    Modified: number;
    Unchanged: number;
    Entries: DiagramDiffEntry[];
}

/** Pure structural diff calculator keyed by canonical ID, page, geometry, text, and ports (§5.1). */
export function ComputeDiagramStructuralDiff(
    baseDoc: DiagramDocument,
    targetDoc: DiagramDocument,
): DiagramStructuralDiffResult {
    const entries: DiagramDiffEntry[] = [];

    const compareMap = <T extends { ID: string }>(
        category: DiagramDiffEntry['Category'],
        baseItems: readonly T[],
        targetItems: readonly T[],
        describe: (item: T) => string,
        summarizeDelta: (a: T, b: T) => string | null,
    ): void => {
        const baseByKey = new Map<string, T>();
        for (const item of baseItems) baseByKey.set(CanonicalDiagramKey(item.ID), item);
        const targetByKey = new Map<string, T>();
        for (const item of targetItems) targetByKey.set(CanonicalDiagramKey(item.ID), item);

        const allKeys = Array.from(new Set([...baseByKey.keys(), ...targetByKey.keys()])).sort();
        for (const key of allKeys) {
            const b = baseByKey.get(key);
            const t = targetByKey.get(key);
            if (!b && t) {
                entries.push({ Key: `${category}:${key}`, Category: category, Status: 'added', Label: describe(t), Details: 'Added' });
            } else if (b && !t) {
                entries.push({ Key: `${category}:${key}`, Category: category, Status: 'removed', Label: describe(b), Details: 'Removed' });
            } else if (b && t) {
                const delta = summarizeDelta(b, t);
                entries.push({
                    Key: `${category}:${key}`,
                    Category: category,
                    Status: delta ? 'modified' : 'unchanged',
                    Label: describe(t),
                    Details: delta ?? 'Unchanged',
                });
            }
        }
    };

    if (baseDoc.Title !== targetDoc.Title || baseDoc.Direction !== targetDoc.Direction || baseDoc.DefaultRouting !== targetDoc.DefaultRouting) {
        const parts: string[] = [];
        if (baseDoc.Title !== targetDoc.Title) parts.push(`Title: "${baseDoc.Title}" → "${targetDoc.Title}"`);
        if (baseDoc.Direction !== targetDoc.Direction) parts.push(`Direction: ${baseDoc.Direction ?? 'default'} → ${targetDoc.Direction ?? 'default'}`);
        if (baseDoc.DefaultRouting !== targetDoc.DefaultRouting) parts.push(`Routing: ${baseDoc.DefaultRouting ?? 'default'} → ${targetDoc.DefaultRouting ?? 'default'}`);
        entries.push({
            Key: 'document:meta',
            Category: 'document',
            Status: 'modified',
            Label: targetDoc.Title || 'Diagram Settings',
            Details: parts.join(' · '),
        });
    }

    compareMap(
        'page',
        baseDoc.Pages ?? [],
        targetDoc.Pages ?? [],
        (p) => p.Name,
        (a, b) => (a.Name !== b.Name || a.Order !== b.Order ? `Name/Order changed (${a.Name} → ${b.Name})` : null),
    );

    compareMap(
        'group',
        baseDoc.Groups,
        targetDoc.Groups,
        (g) => g.Label || g.ID,
        (a, b) => {
            const changes: string[] = [];
            if (a.Label !== b.Label) changes.push(`Label: "${a.Label}" → "${b.Label}"`);
            if (a.Position.X !== b.Position.X || a.Position.Y !== b.Position.Y) {
                changes.push(`Pos: (${a.Position.X},${a.Position.Y}) → (${b.Position.X},${b.Position.Y})`);
            }
            if (a.Size.Width !== b.Size.Width || a.Size.Height !== b.Size.Height) {
                changes.push(`Size: ${a.Size.Width}×${a.Size.Height} → ${b.Size.Width}×${b.Size.Height}`);
            }
            return changes.length > 0 ? changes.join(' · ') : null;
        },
    );

    compareMap(
        'node',
        baseDoc.Nodes,
        targetDoc.Nodes,
        (n) => n.Label || n.ID,
        (a, b) => {
            const changes: string[] = [];
            if (a.Label !== b.Label) changes.push(`Label: "${a.Label}" → "${b.Label}"`);
            if (a.Kind !== b.Kind) changes.push(`Kind: ${a.Kind} → ${b.Kind}`);
            if (a.PageID !== b.PageID) changes.push(`Page: ${a.PageID ?? ''} → ${b.PageID ?? ''}`);
            if (a.Position.X !== b.Position.X || a.Position.Y !== b.Position.Y) {
                changes.push(`Pos: (${a.Position.X},${a.Position.Y}) → (${b.Position.X},${b.Position.Y})`);
            }
            if (a.Size.Width !== b.Size.Width || a.Size.Height !== b.Size.Height) {
                changes.push(`Size: ${a.Size.Width}×${a.Size.Height} → ${b.Size.Width}×${b.Size.Height}`);
            }
            if (JSON.stringify(a.Ports) !== JSON.stringify(b.Ports)) {
                changes.push(`Ports: ${a.Ports.length} → ${b.Ports.length}`);
            }
            return changes.length > 0 ? changes.join(' · ') : null;
        },
    );

    compareMap(
        'edge',
        baseDoc.Edges,
        targetDoc.Edges,
        (e) => e.Label || `${e.SourceNodeID} → ${e.TargetNodeID}`,
        (a, b) => {
            const changes: string[] = [];
            if ((a.Label ?? '') !== (b.Label ?? '')) changes.push(`Label: "${a.Label ?? ''}" → "${b.Label ?? ''}"`);
            if (a.SourceNodeID !== b.SourceNodeID || a.TargetNodeID !== b.TargetNodeID) {
                changes.push('Endpoints changed');
            }
            if (a.Routing !== b.Routing) changes.push(`Routing: ${a.Routing ?? 'default'} → ${b.Routing ?? 'default'}`);
            return changes.length > 0 ? changes.join(' · ') : null;
        },
    );

    compareMap(
        'annotation',
        baseDoc.Annotations ?? [],
        targetDoc.Annotations ?? [],
        (a) => a.Text || a.ID,
        (a, b) => (a.Text !== b.Text || a.Position.X !== b.Position.X || a.Position.Y !== b.Position.Y ? 'Text/Position changed' : null),
    );

    return {
        Added: entries.filter((e) => e.Status === 'added').length,
        Removed: entries.filter((e) => e.Status === 'removed').length,
        Modified: entries.filter((e) => e.Status === 'modified').length,
        Unchanged: entries.filter((e) => e.Status === 'unchanged').length,
        Entries: entries,
    };
}

/**
 * L3A structural version comparison viewer implementing {@link IArtifactVersionDiffViewer} (§5.1).
 */
@Component({
    selector: 'mj-diagram-diff',
    standalone: true,
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <div class="mj-ddiff" data-testid="diagram-structural-diff">
            @if (ErrorMessage) {
                <div class="mj-ddiff__error" role="alert">{{ ErrorMessage }}</div>
            } @else if (Diff; as diff) {
                <div class="mj-ddiff__bar">
                    <div class="mj-ddiff__chips">
                        <span class="mj-ddiff__chip mj-ddiff__chip--add">+{{ diff.Added }} added</span>
                        <span class="mj-ddiff__chip mj-ddiff__chip--del">−{{ diff.Removed }} removed</span>
                        <span class="mj-ddiff__chip mj-ddiff__chip--mod">~{{ diff.Modified }} modified</span>
                        <span class="mj-ddiff__chip">{{ diff.Unchanged }} unchanged</span>
                    </div>
                    <label class="mj-ddiff__filter">
                        <input
                            type="checkbox"
                            [checked]="ChangedOnly"
                            (change)="ChangedOnly = !ChangedOnly"
                        />
                        <span>Changed only</span>
                    </label>
                </div>

                <table class="mj-ddiff__table">
                    <thead>
                        <tr>
                            <th scope="col">Category</th>
                            <th scope="col">Element</th>
                            <th scope="col">Status</th>
                            <th scope="col">Changes</th>
                        </tr>
                    </thead>
                    <tbody>
                        @for (entry of VisibleEntries; track entry.Key) {
                            <tr [attr.data-diff-status]="entry.Status">
                                <td>{{ entry.Category }}</td>
                                <td>{{ entry.Label }}</td>
                                <td>{{ entry.Status }}</td>
                                <td>{{ entry.Details }}</td>
                            </tr>
                        }
                    </tbody>
                </table>
            }
        </div>
    `,
    styles: [`
        .mj-ddiff {
            display: flex;
            flex-direction: column;
            gap: 10px;
            padding: 12px;
            color: var(--mj-text-primary);
            font-size: 13px;
        }
        .mj-ddiff__bar {
            display: flex;
            align-items: center;
            justify-content: space-between;
            flex-wrap: wrap;
            gap: 8px;
        }
        .mj-ddiff__chips {
            display: flex;
            gap: 6px;
            flex-wrap: wrap;
        }
        .mj-ddiff__chip {
            padding: 2px 8px;
            border-radius: 999px;
            font-size: 11px;
            font-weight: 600;
            background: var(--mj-bg-surface-card);
            border: 1px solid var(--mj-border-default);
        }
        .mj-ddiff__chip--add {
            background: var(--mj-status-success-bg);
            color: var(--mj-status-success-text);
        }
        .mj-ddiff__chip--del {
            background: var(--mj-status-error-bg);
            color: var(--mj-status-error-text);
        }
        .mj-ddiff__chip--mod {
            background: var(--mj-status-warning-bg);
            color: var(--mj-status-warning-text);
        }
        .mj-ddiff__filter {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            font-size: 12px;
            color: var(--mj-text-secondary);
        }
        .mj-ddiff__table {
            width: 100%;
            border-collapse: collapse;
            font-size: 12px;
        }
        .mj-ddiff__table th,
        .mj-ddiff__table td {
            padding: 6px 8px;
            text-align: left;
            border-bottom: 1px solid var(--mj-border-subtle);
        }
        .mj-ddiff__error {
            padding: 8px;
            border-radius: 6px;
            background: var(--mj-status-error-bg);
            color: var(--mj-status-error-text);
        }
    `],
})
export class DiagramDiffComponent implements IArtifactVersionDiffViewer {
    private _baseVersion!: MJArtifactVersionEntity;
    private _targetVersion!: MJArtifactVersionEntity;

    @Input() public Provider?: IMetadataProvider | null = null;

    public Diff: DiagramStructuralDiffResult | null = null;
    public ErrorMessage: string | null = null;
    public ChangedOnly = true;

    @Input()
    public set BaseVersion(value: MJArtifactVersionEntity) {
        this._baseVersion = value;
        this.recompute();
    }
    public get BaseVersion(): MJArtifactVersionEntity {
        return this._baseVersion;
    }

    @Input()
    public set TargetVersion(value: MJArtifactVersionEntity) {
        this._targetVersion = value;
        this.recompute();
    }
    public get TargetVersion(): MJArtifactVersionEntity {
        return this._targetVersion;
    }

    public get VisibleEntries(): readonly DiagramDiffEntry[] {
        if (!this.Diff) return [];
        return this.ChangedOnly
            ? this.Diff.Entries.filter((e) => e.Status !== 'unchanged')
            : this.Diff.Entries;
    }

    private recompute(): void {
        if (!this._baseVersion?.Content || !this._targetVersion?.Content) {
            this.Diff = null;
            this.ErrorMessage = null;
            return;
        }
        try {
            const baseDoc = ImportDiagramFromJson(this._baseVersion.Content);
            const targetDoc = ImportDiagramFromJson(this._targetVersion.Content);
            this.Diff = ComputeDiagramStructuralDiff(baseDoc, targetDoc);
            this.ErrorMessage = null;
        } catch (err) {
            this.Diff = null;
            this.ErrorMessage = err instanceof Error ? err.message : 'Unable to parse diagram versions for diff.';
        }
    }
}
