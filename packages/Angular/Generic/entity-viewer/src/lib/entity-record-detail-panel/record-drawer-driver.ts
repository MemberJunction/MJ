import { EventEmitter } from '@angular/core';
import { EntityInfo, IMetadataProvider } from '@memberjunction/core';
import {
  NavigateToRelatedEvent,
  OpenForeignKeyRecordEvent,
  OpenRelatedRecordEvent,
} from '../entity-record-detail-panel/entity-record-detail-panel.component';

/** ClassFactory registration key resolved by `<mj-view-workspace>` for rich record drawers. */
export const RECORD_DRAWER_DRIVER_KEY = 'RecordDrawerDriver';

/**
 * Abstract ClassFactory slot contract for extensible record inspector drawers hosted inside
 * `<mj-view-workspace>`. Higher-layer packages (for example `@memberjunction/ng-base-forms`)
 * can register a subclass under `RECORD_DRAWER_DRIVER_KEY`; when none is registered,
 * `<mj-view-workspace>` falls back cleanly to `<mj-entity-record-detail-panel>`.
 */
export abstract class BaseRecordDrawerDriver {
  /** Metadata provider used for provider-scoped entity loads and lookups. */
  public Provider: IMetadataProvider | null = null;

  /** Entity metadata for the selected record. */
  public Entity: EntityInfo | null = null;

  /** Active record payload currently inspected in the drawer. */
  public Record: Record<string, unknown> | null = null;

  /** Loaded records from the current grid/viewer enabling Next/Previous keyboard stepping. */
  public Records: Array<NonNullable<BaseRecordDrawerDriver['Record']>> = [];

  /** Request to close the drawer. */
  public readonly Close = new EventEmitter<void>();

  /** Request to open the full record form/tab. */
  public readonly OpenRecord = new EventEmitter<Record<string, unknown>>();

  /** Request to navigate to a related entity list. */
  public readonly NavigateToRelated = new EventEmitter<NavigateToRelatedEvent>();

  /** Request to open a specific related record. */
  public readonly OpenRelatedRecord = new EventEmitter<OpenRelatedRecordEvent>();

  /** Request to open a referenced foreign key record. */
  public readonly OpenForeignKeyRecord = new EventEmitter<OpenForeignKeyRecordEvent>();

  /** Emitted after quick-edit save or field-suggestion acceptance so the host grid stays synchronized. */
  public readonly RecordMutated = new EventEmitter<{ Record: NonNullable<BaseRecordDrawerDriver['Record']> }>();
}
