/**
 * L1R React 19 controlled modal for adding a Live Entity Card (`LiveEntityRecord`)
 * or Dynamic Live Group (`DynamicDataGroup`) to any Diagram (H12).
 * Primary action button is strictly leftmost.
 */
import { useState } from 'react';
import {
    CreateDiagramId,
    type ErdLiveDiagramOperation,
    type LayoutMode,
} from '@memberjunction/diagram-core';

/** Props for {@link LiveBindingPicker}. */
export interface LiveBindingPickerProps {
    PageID: string;
    LayerID: string;
    Open: boolean;
    AvailableEntityNames?: readonly string[];
    OnConfirm: (op: ErdLiveDiagramOperation) => void;
    OnCancel: () => void;
}

/** Modal allowing authors to create a live record card or dynamic hierarchy group. */
export function LiveBindingPicker(props: LiveBindingPickerProps) {
    const [mode, setMode] = useState<'group' | 'record'>('group');
    const [entityName, setEntityName] = useState(
        props.AvailableEntityNames?.[0] ?? 'MJ_BizApps_Common: People',
    );
    const [recordId, setRecordId] = useState('');
    const [label, setLabel] = useState('Live Org Hierarchy');
    const [titleField, setTitleField] = useState('DisplayName');
    const [subtitleField, setSubtitleField] = useState('Title');
    const [relationField, setRelationField] = useState('SupervisorPersonID');
    const [layoutMode, setLayoutMode] = useState<LayoutMode>('org-tree');
    const [validationError, setValidationError] = useState<string | null>(null);

    if (!props.Open) return null;

    const handleSubmit = (): void => {
        const cleanEntity = entityName.trim();
        const cleanTitle = titleField.trim();
        if (!cleanEntity || !cleanTitle) {
            setValidationError('Entity Name and Title Field are required.');
            return;
        }
        if (mode === 'record') {
            const cleanRecordId = recordId.trim();
            if (!cleanRecordId) {
                setValidationError('Record ID is required for a standalone Live Entity Card.');
                return;
            }
            setValidationError(null);
            props.OnConfirm({
                Kind: 'InsertLiveEntityRecord',
                PageID: props.PageID,
                LayerID: props.LayerID,
                NodeID: CreateDiagramId('live_card'),
                Position: { X: 140, Y: 140 },
                Size: { Width: 252, Height: 158 },
                Label: label.trim() || cleanEntity,
                Binding: {
                    Kind: 'LiveEntityRecord',
                    EntityName: cleanEntity,
                    RecordID: cleanRecordId,
                    TemplateSpec: {
                        TitleField: cleanTitle,
                        SubtitleField: subtitleField.trim() || undefined,
                    },
                    RefreshMode: { Kind: 'on-open' },
                },
            });
            return;
        }

        const cleanRel = relationField.trim();
        if (!cleanRel) {
            setValidationError('Relation Field (e.g. SupervisorPersonID) is required for a Dynamic Live Group.');
            return;
        }
        setValidationError(null);
        props.OnConfirm({
            Kind: 'InsertDynamicDataGroup',
            PageID: props.PageID,
            LayerID: props.LayerID,
            GroupID: CreateDiagramId('live_group'),
            Position: { X: 60, Y: 60 },
            Size: { Width: 880, Height: 540 },
            Label: label.trim() || `${cleanEntity} (Live)`,
            Subtitle: 'Live RunView · RLS + FLS Protected',
            Binding: {
                Kind: 'DynamicDataGroup',
                Source: {
                    Kind: 'RunView',
                    EntityName: cleanEntity,
                },
                RelationRule: {
                    Kind: 'SelfForeignKey',
                    Field: cleanRel,
                },
                LayoutMode: layoutMode,
                TemplateSpec: {
                    TitleField: cleanTitle,
                    SubtitleField: subtitleField.trim() || undefined,
                },
                RefreshMode: { Kind: 'on-open' },
            },
        });
    };

    return (
        <div className="mj-live-picker-backdrop" role="dialog" aria-modal="true" aria-label="Add Live Data Binding">
            <div className="mj-live-picker-modal">
                <header className="mj-live-picker-header">
                    <strong>Add Live Data Binding</strong>
                    <button type="button" className="mj-btn" onClick={props.OnCancel} aria-label="Close">
                        ✕
                    </button>
                </header>
                <div className="mj-live-picker-body">
                    <div className="mj-live-picker-tabs" role="tablist">
                        <button
                            type="button"
                            role="tab"
                            aria-selected={mode === 'group'}
                            className={`mj-btn ${mode === 'group' ? 'mj-btn--primary' : ''}`}
                            onClick={() => setMode('group')}
                        >
                            Dynamic Hierarchy Group
                        </button>
                        <button
                            type="button"
                            role="tab"
                            aria-selected={mode === 'record'}
                            className={`mj-btn ${mode === 'record' ? 'mj-btn--primary' : ''}`}
                            onClick={() => setMode('record')}
                        >
                            Single Live Record Card
                        </button>
                    </div>
                    <label className="mj-live-picker-field">
                        <span>Label</span>
                        <input type="text" value={label} onChange={(e) => setLabel(e.target.value)} />
                    </label>
                    <label className="mj-live-picker-field">
                        <span>Entity Name</span>
                        <input type="text" value={entityName} onChange={(e) => setEntityName(e.target.value)} />
                    </label>
                    {mode === 'record' ? (
                        <label className="mj-live-picker-field">
                            <span>Record ID</span>
                            <input
                                type="text"
                                value={recordId}
                                placeholder="UUID of record"
                                onChange={(e) => setRecordId(e.target.value)}
                            />
                        </label>
                    ) : (
                        <>
                            <label className="mj-live-picker-field">
                                <span>Parent FK Field</span>
                                <input
                                    type="text"
                                    value={relationField}
                                    onChange={(e) => setRelationField(e.target.value)}
                                />
                            </label>
                            <label className="mj-live-picker-field">
                                <span>Layout Mode</span>
                                <select
                                    value={layoutMode}
                                    onChange={(e) => setLayoutMode(e.target.value as LayoutMode)}
                                >
                                    <option value="org-tree">Org Chart Tree</option>
                                    <option value="account-map">Account Map</option>
                                    <option value="deal-tree">Deal Tree</option>
                                    <option value="grid">Grid</option>
                                </select>
                            </label>
                        </>
                    )}
                    <label className="mj-live-picker-field">
                        <span>Title Field</span>
                        <input type="text" value={titleField} onChange={(e) => setTitleField(e.target.value)} />
                    </label>
                    <label className="mj-live-picker-field">
                        <span>Subtitle Field</span>
                        <input type="text" value={subtitleField} onChange={(e) => setSubtitleField(e.target.value)} />
                    </label>
                    {validationError ? (
                        <div className="mj-live-picker-error" role="alert">
                            {validationError}
                        </div>
                    ) : null}
                </div>
                <footer className="mj-live-picker-footer">
                    <button type="button" className="mj-btn mj-btn--primary" onClick={handleSubmit}>
                        {mode === 'group' ? 'Add Live Group' : 'Add Live Card'}
                    </button>
                    <button type="button" className="mj-btn" onClick={props.OnCancel}>
                        Cancel
                    </button>
                </footer>
            </div>
        </div>
    );
}
