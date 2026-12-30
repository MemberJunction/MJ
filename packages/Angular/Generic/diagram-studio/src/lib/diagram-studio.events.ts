/**
 * Canonical L2A Before* / After* cancelable event argument classes for
 * `<mj-diagram-studio>`. Follows `guides/UI_LAYERING_GUIDE.md` §6.
 */
import type {
    ApplyErdSchemaRefresh,
    BindingKey,
    DiagramDocument,
    DiagramOperation,
    DisplayCell,
    ErdLiveDiagramOperation,
} from '@memberjunction/diagram-core';

/** Authorized schema group item passed down into `<mj-diagram-studio>`. */
export interface DiagramStudioSchemaEntityOption {
    EntityID: string;
    EntityName: string;
    SchemaName: string;
    RowCountLabel?: string;
    HasDrift?: boolean;
    DriftCount?: number;
}

/** Schema group passed to the `+ Add from Schema / Entities` drawer. */
export interface DiagramStudioSchemaGroup {
    SchemaName: string;
    AccentToken?: string;
    Entities: readonly DiagramStudioSchemaEntityOption[];
}

/** Scoped live-record identifier carrying full `(PageID, OwnerID, BindingKey)` (H9). */
export interface DiagramStudioScopedRecordTarget {
    PageID: string;
    OwnerID: string;
    BindingKey: BindingKey;
}

/** Inspected live record preview DTO passed into `<mj-diagram-studio>`. */
export interface DiagramStudioLiveRecordPreview {
    PageID?: string;
    OwnerID?: string;
    EntityName: string;
    RecordID: string;
    BindingKey: BindingKey;
    Title: string;
    Subtitle?: string;
    Cells: Readonly<Record<string, DisplayCell>>;
    Pinned: boolean;
    ZoneName?: string;
    ManualLinks?: readonly string[];
}

/** Layer visibility toggles emitted to host without mutating persisted documents (H8). */
export interface DiagramStudioVisibilityState {
    ShowZones: boolean;
    ShowManualLinks: boolean;
    ShowAnnotations: boolean;
}

/** Supported export formats exposed by the Studio toolbar. */
export type DiagramStudioExportFormat = 'vsdx' | 'drawio' | 'mermaid' | 'svg' | 'png' | 'json';

/** Base cancelable event args class for `<mj-diagram-studio>`. */
export class CancellableDiagramStudioEventArgs {
    public Cancel = false;
    public CancelReason?: string;
}

/** Fired synchronously BEFORE adding selected schema entities to an ERD page. */
export class BeforeAddSchemaEntitiesEventArgs extends CancellableDiagramStudioEventArgs {
    public constructor(
        public readonly PageID: string,
        public readonly EntityIDs: readonly string[],
    ) {
        super();
    }
}

/** Fired AFTER adding selected schema entities is accepted. */
export class AfterAddSchemaEntitiesEventArgs {
    public constructor(
        public readonly PageID: string,
        public readonly EntityIDs: readonly string[],
    ) {}
}

/** Fired synchronously BEFORE applying an explicit ERD schema refresh operation. */
export class BeforeApplySchemaRefreshEventArgs extends CancellableDiagramStudioEventArgs {
    public constructor(public readonly Operation: ApplyErdSchemaRefresh) {
        super();
    }
}

/** Fired AFTER an ERD schema refresh intent is accepted. */
export class AfterApplySchemaRefreshEventArgs {
    public constructor(public readonly Operation: ApplyErdSchemaRefresh) {}
}

/** Fired synchronously BEFORE exporting a diagram. */
export class BeforeExportDiagramEventArgs extends CancellableDiagramStudioEventArgs {
    public constructor(
        public readonly Format: DiagramStudioExportFormat,
        public readonly Document: DiagramDocument,
    ) {
        super();
    }
}

/** Fired AFTER a diagram export request is accepted. */
export class AfterExportDiagramEventArgs {
    public constructor(
        public readonly Format: DiagramStudioExportFormat,
        public readonly Document: DiagramDocument,
    ) {}
}

/** Intent emitted when the user asks to navigate to a live entity record. */
export class DiagramStudioRecordNavigationEventArgs {
    public constructor(
        public readonly EntityName: string,
        public readonly RecordID: string,
        public readonly BindingKey: BindingKey,
    ) {}
}

/** Intent emitted when the user requests a controlled diagram operation. */
export class DiagramStudioOperationEventArgs {
    public readonly Operations: readonly DiagramOperation[] = [];
    public readonly ExpectedRevision = '';
    public readonly Reason = 'erd-live';
    public constructor(
        public readonly Operation: ErdLiveDiagramOperation,
        public readonly ProposedDocument?: DiagramDocument,
    ) {}
}
