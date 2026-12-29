/**
 * L1R React 19 pure controlled Schema/Entity picker for adding authorized entities
 * onto an editable ERD page without mutating existing layout.
 * Primary action button is always leftmost per MJ dialog convention.
 */
import { useMemo } from 'react';
import { CanonicalDiagramKey } from '@memberjunction/diagram-core';

/** Single authorized entity entry shown in {@link SchemaEntityPicker}. */
export interface SchemaPickerEntityItem {
    EntityID: string;
    EntityName: string;
    SchemaName: string;
    RowCountLabel?: string;
    FieldCount?: number;
}

/** Schema group shown in {@link SchemaEntityPicker}. */
export interface SchemaPickerGroup {
    SchemaName: string;
    AccentColor?: string;
    Entities: readonly SchemaPickerEntityItem[];
}

/** Props for {@link SchemaEntityPicker}. */
export interface SchemaEntityPickerProps {
    Schemas: readonly SchemaPickerGroup[];
    ExistingEntityIDs: readonly string[];
    SelectedEntityIDs: readonly string[];
    SearchQuery: string;
    OnSearchQueryChange: (query: string) => void;
    OnToggleEntity: (entityId: string) => void;
    OnToggleSchema: (schemaName: string, selectAll: boolean) => void;
    OnConfirmAdd: () => void;
    OnCancel?: () => void;
}

/** Pure L1R controlled picker for `+ Add from Schema / Entities`. */
export function SchemaEntityPicker(props: SchemaEntityPickerProps) {
    const existingSet = useMemo(
        () => new Set(props.ExistingEntityIDs.map((id) => CanonicalDiagramKey(id))),
        [props.ExistingEntityIDs],
    );
    const selectedSet = useMemo(
        () => new Set(props.SelectedEntityIDs.map((id) => CanonicalDiagramKey(id))),
        [props.SelectedEntityIDs],
    );

    const filteredSchemas = useMemo(() => {
        const q = props.SearchQuery.trim().toLowerCase();
        if (!q) return props.Schemas;
        return props.Schemas
            .map((group) => ({
                ...group,
                Entities: group.Entities.filter(
                    (e) =>
                        e.EntityName.toLowerCase().includes(q) ||
                        group.SchemaName.toLowerCase().includes(q),
                ),
            }))
            .filter((g) => g.Entities.length > 0);
    }, [props.Schemas, props.SearchQuery]);

    const pendingCount = useMemo(
        () => props.SelectedEntityIDs.filter((id) => !existingSet.has(CanonicalDiagramKey(id))).length,
        [props.SelectedEntityIDs, existingSet],
    );

    return (
        <section className="mj-schema-entity-picker" aria-label="Add from Schema / Entities">
            <header className="mj-schema-picker-header">
                <h3>Add from Schema / Entities</h3>
                <p>Auto-wires FKs · Preserves manual layout &amp; zones</p>
                <input
                    type="search"
                    value={props.SearchQuery}
                    onChange={(e) => props.OnSearchQueryChange(e.target.value)}
                    placeholder="Search entities or schemas..."
                    aria-label="Search entities or schemas"
                />
            </header>

            <div className="mj-schema-picker-list">
                {filteredSchemas.map((group) => {
                    const addable = group.Entities.filter((e) => !existingSet.has(CanonicalDiagramKey(e.EntityID)));
                    const selectedInGroup = addable.filter((e) => selectedSet.has(CanonicalDiagramKey(e.EntityID)));
                    const allSelected = addable.length > 0 && selectedInGroup.length === addable.length;
                    const partial = selectedInGroup.length > 0 && selectedInGroup.length < addable.length;

                    return (
                        <div key={group.SchemaName} className="mj-schema-picker-group">
                            <label className="mj-schema-picker-group-head">
                                <input
                                    type="checkbox"
                                    checked={allSelected}
                                    disabled={addable.length === 0}
                                    aria-checked={partial ? 'mixed' : allSelected}
                                    onChange={() => props.OnToggleSchema(group.SchemaName, !allSelected)}
                                />
                                <span>{group.SchemaName}</span>
                                <span className="mj-schema-picker-count">{group.Entities.length}</span>
                            </label>
                            <ul className="mj-schema-picker-entities">
                                {group.Entities.map((entity) => {
                                    const key = CanonicalDiagramKey(entity.EntityID);
                                    const alreadyOnPage = existingSet.has(key);
                                    const checked = alreadyOnPage || selectedSet.has(key);
                                    return (
                                        <li key={entity.EntityID}>
                                            <label className="mj-schema-picker-entity-row">
                                                <input
                                                    type="checkbox"
                                                    checked={checked}
                                                    disabled={alreadyOnPage}
                                                    onChange={() => props.OnToggleEntity(entity.EntityID)}
                                                />
                                                <span>{entity.EntityName}</span>
                                                {alreadyOnPage ? (
                                                    <span className="mj-schema-picker-badge">Already on page</span>
                                                ) : entity.RowCountLabel ? (
                                                    <span className="mj-schema-picker-meta">{entity.RowCountLabel}</span>
                                                ) : null}
                                            </label>
                                        </li>
                                    );
                                })}
                            </ul>
                        </div>
                    );
                })}
            </div>

            <footer className="mj-schema-picker-footer">
                <button
                    type="button"
                    className="mj-btn mj-btn--primary"
                    disabled={pendingCount === 0}
                    onClick={props.OnConfirmAdd}
                >
                    Add {pendingCount > 0 ? `${pendingCount} ` : ''}Selected
                </button>
                {props.OnCancel ? (
                    <button type="button" className="mj-btn" onClick={props.OnCancel}>
                        Cancel
                    </button>
                ) : null}
            </footer>
        </section>
    );
}
