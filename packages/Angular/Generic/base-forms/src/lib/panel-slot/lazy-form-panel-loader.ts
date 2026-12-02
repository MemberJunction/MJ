import { InjectionToken } from '@angular/core';

/**
 * Loads the code-split chunks that register `BaseFormPanel`s for one entity.
 *
 * `<mj-form-panel-slot>` discovers panels from the registrations already in the class factory, matched on their
 * `metadata.entity`. A panel declared in a lazily loaded chunk is not registered until that chunk is imported, so a
 * form opened before anything else imports it (a deep link, a reload) would show none of its panels. A host that
 * splits panels into lazy chunks provides this loader, and `<mj-entity-form-host>` awaits it before mounting a form.
 *
 * The lookup is by the entity a registration declares in its `metadata.entity` (plus the entity-agnostic `'*'`),
 * never by the spelling of its registration key. Explorer's loader reads that entity from the generated lazy config,
 * which records it only when the decorator spells it as a string literal.
 */
export interface LazyFormPanelLoader {
    /**
     * Imports every lazily loaded chunk that registers a form panel for `entityName`, or for every entity (`'*'`).
     * Resolves once they are registered. Rejects only when every such chunk failed to load.
     */
    LoadFormPanelsForEntity(entityName: string): Promise<void>;
}

/**
 * The application's {@link LazyFormPanelLoader}. Optional: a host without lazily loaded panel chunks provides none,
 * and the form host then mounts with the panels already registered.
 */
export const LAZY_FORM_PANEL_LOADER = new InjectionToken<LazyFormPanelLoader>('LazyFormPanelLoader');
