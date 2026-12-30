/**
 * L1R React 19 non-blocking Schema Drift banner (`⚠ N changes — Refresh Schema`)
 * with expandable column + FK diff summary and leftmost primary Refresh Schema button.
 */
import { useState } from 'react';
import {
    CollectDriftAffectedEntityIds,
    type ErdPageDrift,
} from '@memberjunction/diagram-core';

/** Props for {@link SchemaDriftBanner}. */
export interface SchemaDriftBannerProps {
    Drift: ErdPageDrift;
    EntityNamesById?: Readonly<Record<string, string>>;
    ComparableEntityIDs?: readonly string[];
    OnRefreshSchema: (entityIds: readonly string[]) => void;
    OnDismiss?: () => void;
}

/** Pure L1R controlled Schema Drift banner for Editable Custom ERDs. */
export function SchemaDriftBanner(props: SchemaDriftBannerProps) {
    const [expanded, setExpanded] = useState(false);
    const totalChanges = props.Drift.Columns.length + props.Drift.ForeignKeys.length;
    if (totalChanges === 0) {
        return null;
    }

    const affectedEntityIds = CollectDriftAffectedEntityIds(props.Drift, props.ComparableEntityIDs);
    const firstEntityLabel =
        affectedEntityIds.length === 1
            ? (props.EntityNamesById?.[affectedEntityIds[0]!] ?? affectedEntityIds[0])
            : `${affectedEntityIds.length} entities`;

    const summaryText =
        props.Drift.Columns.length > 0 && props.Drift.ForeignKeys.length > 0
            ? `${props.Drift.Columns.length} column & ${props.Drift.ForeignKeys.length} FK changes across ${firstEntityLabel}`
            : props.Drift.Columns.length > 0
              ? `${props.Drift.Columns.length} column change${props.Drift.Columns.length === 1 ? '' : 's'} in ${firstEntityLabel}`
              : `${props.Drift.ForeignKeys.length} FK change${props.Drift.ForeignKeys.length === 1 ? '' : 's'} across ${firstEntityLabel}`;

    return (
        <div className="mj-schema-drift-banner" role="status" aria-live="polite">
            <div className="mj-schema-drift-bar">
                <span className="mj-schema-drift-summary">⚠ {summaryText} — Refresh Schema</span>
                <div className="mj-schema-drift-actions">
                    <button
                        type="button"
                        className="mj-btn mj-btn--primary"
                        disabled={affectedEntityIds.length === 0}
                        onClick={() => props.OnRefreshSchema(affectedEntityIds)}
                    >
                        Refresh Schema
                    </button>
                    <button type="button" className="mj-btn" onClick={() => setExpanded((v) => !v)}>
                        {expanded ? 'Hide Details' : 'Preview Diff'}
                    </button>
                    {props.OnDismiss ? (
                        <button type="button" className="mj-btn" onClick={props.OnDismiss}>
                            Dismiss
                        </button>
                    ) : null}
                </div>
            </div>
            {expanded ? (
                <ul className="mj-schema-drift-details">
                    {props.Drift.Columns.map((c, idx) => {
                        const fieldName = c.Delta.Kind === 'added' ? c.Delta.After.Name : c.Delta.Before.Name;
                        const entityLabel = props.EntityNamesById?.[c.EntityID] ?? c.EntityID;
                        return (
                            <li key={`col-${c.EntityID}-${idx}`}>
                                <strong>{entityLabel}</strong>: {c.Delta.Kind} column <code>{fieldName}</code>
                            </li>
                        );
                    })}
                    {props.Drift.ForeignKeys.map((fkDelta, idx) => {
                        const fk = fkDelta.Kind === 'added' ? fkDelta.After : fkDelta.Before;
                        const childLabel = props.EntityNamesById?.[fk.ChildEntityID] ?? fk.ChildEntityID;
                        const parentLabel = props.EntityNamesById?.[fk.ParentEntityID] ?? fk.ParentEntityID;
                        return (
                            <li key={`fk-${fk.RelationshipID}-${idx}`}>
                                <strong>{childLabel} → {parentLabel}</strong>: {fkDelta.Kind} foreign key{' '}
                                <code>{fk.Name ?? fk.RelationshipID}</code>
                            </li>
                        );
                    })}
                </ul>
            ) : null}
        </div>
    );
}
