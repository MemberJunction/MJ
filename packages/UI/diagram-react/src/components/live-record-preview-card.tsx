/**
 * L1R React 19 pure controlled Live Record Preview card rendering projected
 * display cells, explicit FLS `[Restricted by FLS]` badges, and Layer 2 decorations.
 */
import type { BindingKey, DisplayCell } from '@memberjunction/diagram-core';

/** Props for {@link LiveRecordPreviewCard}. */
export interface LiveRecordPreviewCardProps {
    EntityName: string;
    BindingKey: BindingKey;
    Title: string;
    Subtitle?: string;
    Cells: Readonly<Record<string, DisplayCell>>;
    Pinned: boolean;
    ZoneName?: string;
    ManualLinks?: readonly string[];
    Frozen?: boolean;
    OnOpenRecord?: () => void;
    OnTogglePin?: () => void;
    OnSnapToParent?: () => void;
    OnClose?: () => void;
}

/** Pure L1R controlled preview card for an inspected live record. */
export function LiveRecordPreviewCard(props: LiveRecordPreviewCardProps) {
    const entries = Object.entries(props.Cells);
    return (
        <aside className="mj-live-record-preview" aria-label={`Live record preview: ${props.Title}`}>
            <header className="mj-live-preview-header">
                <span className="mj-live-preview-entity">{props.EntityName}</span>
                {props.OnClose ? (
                    <button type="button" aria-label="Close preview" onClick={props.OnClose}>
                        Close
                    </button>
                ) : null}
            </header>

            <div className="mj-live-preview-identity">
                <h3>{props.Title}</h3>
                {props.Subtitle ? <p>{props.Subtitle}</p> : null}
                <code>{props.BindingKey}</code>
                <div className="mj-live-preview-security" role="status">
                    {props.Frozen ? 'Signed snapshot' : 'Live via RunView'} · RLS/FLS Verified
                </div>
            </div>

            <dl className="mj-live-preview-fields">
                {entries.map(([slot, cell]) => (
                    <div key={slot} className="mj-live-preview-row">
                        <dt>{slot}</dt>
                        <dd>
                            {cell.Kind === 'restricted' ? (
                                <span className="mj-fls-restricted-mask">[Restricted by FLS]</span>
                            ) : (
                                cell.Text
                            )}
                        </dd>
                    </div>
                ))}
            </dl>

            <div className="mj-live-preview-decorations">
                <div>Pinned Position: <strong>{props.Pinned ? 'Yes' : 'No'}</strong></div>
                <div>Zone Membership: <strong>{props.ZoneName ?? 'None'}</strong></div>
                <div>Manual Dotted Links: <strong>{props.ManualLinks?.length ? props.ManualLinks.join(', ') : 'None'}</strong></div>
            </div>

            <footer className="mj-live-preview-actions">
                {props.OnOpenRecord ? (
                    <button type="button" className="mj-btn mj-btn--primary" onClick={props.OnOpenRecord}>
                        Open Record
                    </button>
                ) : null}
                {props.OnTogglePin ? (
                    <button type="button" className="mj-btn" onClick={props.OnTogglePin}>
                        {props.Pinned ? 'Unpin Position' : 'Pin Position'}
                    </button>
                ) : null}
                {props.Pinned && props.OnSnapToParent ? (
                    <button type="button" className="mj-btn" onClick={props.OnSnapToParent}>
                        Snap to new manager
                    </button>
                ) : null}
            </footer>
        </aside>
    );
}
