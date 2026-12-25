import { useEffect, useMemo } from 'react';
import type { BaseEntity, CompositeKey, IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
  ComputeSectionIndicator,
  IsFieldValueEmpty,
  ResolveFormCollapsibleSections,
  ResolveFormShowToolbar,
  ResolveFormWidthMode,
  type AfterDeleteFormEventArgs,
  type AfterSaveFormEventArgs,
  type DeclarativeFormContribution,
  type FormConfigSpec,
  type FormNotificationPayload,
  type FormPanelSlot,
  type FormRelatedSectionSchema,
  type FormSectionSchema,
  type RelatedViewContribution,
} from '@memberjunction/forms-core';
import {
  MJFormContributionEngine,
  type MJFormController,
} from '@memberjunction/entity-forms-core';
import {
  UseMJFormChromeController,
  UseMJFormController,
} from '../hooks/use-mj-form-controller.js';
import { DeclarativeFormContributionHost } from './DeclarativeFormContributionHost.js';
import { FormField } from './FormField.js';
import { FormSection } from './FormSection.js';

export interface EntityFormProps {
  EntityName?: string;
  PrimaryKey?: string | CompositeKey | null;
  Record?: BaseEntity | null;
  NewRecordValues?: Record<string, unknown>;
  Provider?: IMetadataProvider;
  ContextUser?: UserInfo | null;
  Mode?: 'read' | 'edit';
  Config?: FormConfigSpec;
  Contributions?: readonly DeclarativeFormContribution[];
  OnSaved?: (args: AfterSaveFormEventArgs) => void;
  OnDeleted?: (args: AfterDeleteFormEventArgs) => void;
  OnNavigate?: (entityName: string, recordId: string) => void;
  OnNotification?: (payload: FormNotificationPayload) => void;
  OnControllerReady?: (controller: MJFormController) => void;
  OnDismiss?: () => void;
  ClassName?: string;
}

/**
 * L2R zero-codegen React Entity Form rendering any MemberJunction entity
 * with metadata-driven sections, Field-Level Security, accordion/left-nav chrome,
 * live FK pickers, declarative contributions, and related-entity grids.
 */
export function EntityForm(props: EntityFormProps) {
  const {
    EntityName,
    PrimaryKey,
    Record,
    NewRecordValues,
    Provider,
    ContextUser,
    Mode,
    Config,
    Contributions,
    OnSaved,
    OnDeleted,
    OnNavigate,
    OnNotification,
    OnControllerReady,
    OnDismiss,
    ClassName,
  } = props;

  const resolvedContributions = useMemo(() => {
    if (!Contributions || Contributions.length === 0) return [];
    const candidates = MJFormContributionEngine.FromDeclarative(Contributions);
    const entityKey = Record?.EntityInfo.Name ?? EntityName ?? '';
    const hiddenKeys = entityKey ? MJFormContributionEngine.ReadUserHiddenPanelKeys(entityKey) : [];
    return MJFormContributionEngine.ResolveWinners(entityKey, candidates, hiddenKeys);
  }, [Contributions, EntityName, Record]);

  const replacements = useMemo(
    () => MJFormContributionEngine.CollectReplacements(resolvedContributions),
    [resolvedContributions],
  );

  const effectiveConfig = useMemo<FormConfigSpec>(() => {
    const baseHidden = Config?.HiddenSectionKeys ?? [];
    if (replacements.HiddenSectionKeys.length === 0) {
      return Config ?? {};
    }
    return {
      ...Config,
      HiddenSectionKeys: Array.from(new Set([...baseHidden, ...replacements.HiddenSectionKeys])),
    };
  }, [Config, replacements.HiddenSectionKeys]);

  const { Controller, Snapshot } = UseMJFormController({
    EntityName,
    PrimaryKey,
    Record,
    NewRecordValues,
    Provider,
    ContextUser,
    Mode,
    Config: effectiveConfig,
    ClaimedFields: replacements.ClaimedFieldsMap,
  });

  const { ChromeController, ChromeSnapshot } = UseMJFormChromeController(Controller, {
    PersistPreferences: false,
  });

  useEffect(() => {
    OnControllerReady?.(Controller);
  }, [Controller, OnControllerReady]);

  useEffect(() => {
    const unsubs: Array<() => void> = [];
    if (OnSaved) unsubs.push(Controller.On('AfterSave', OnSaved));
    if (OnDeleted) unsubs.push(Controller.On('AfterDelete', OnDeleted));
    if (OnNotification) unsubs.push(Controller.On('Notification', OnNotification));
    return () => {
      for (const unsub of unsubs) unsub();
    };
  }, [Controller, OnSaved, OnDeleted, OnNotification]);

  useEffect(() => {
    if (Snapshot.Record && Snapshot.Record.IsSaved && Snapshot.Schema && Snapshot.Schema.RelatedSections.length > 0) {
      void ChromeController.PrefetchRelatedCounts();
    }
  }, [ChromeController, Snapshot.Record, Snapshot.RecordId, Snapshot.Schema]);

  const showToolbar = ResolveFormShowToolbar(effectiveConfig);
  const collapsible = ResolveFormCollapsibleSections(effectiveConfig);
  const widthMode = ResolveFormWidthMode(effectiveConfig);

  const contributionsBySlot = useMemo(() => {
    const map = new Map<FormPanelSlot, DeclarativeFormContribution[]>();
    for (const winner of resolvedContributions) {
      if (!winner.Declarative) continue;
      const list = map.get(winner.Slot) ?? [];
      list.push(winner.Declarative);
      map.set(winner.Slot, list);
    }
    return map;
  }, [resolvedContributions]);

  const renderSlotContributions = (slot: FormPanelSlot) => {
    const items = contributionsBySlot.get(slot);
    if (!items || items.length === 0) return null;
    return items.map((contrib) => (
      <DeclarativeFormContributionHost
        key={contrib.Key}
        Contribution={contrib}
        Controller={Controller}
        Snapshot={Snapshot}
        OnNavigate={OnNavigate}
      />
    ));
  };

  const dirtySet = useMemo(() => new Set(Snapshot.DirtyFields), [Snapshot.DirtyFields]);

  const renderFieldSection = (section: FormSectionSchema) => {
    // Exclude fields claimed by contributions from native sections (while keeping them in schema for contributions)
    const nativeFields = section.Fields.filter((f) => !f.ClaimedByContribution);
    if (nativeFields.length === 0) return null;

    const filledSet = new Set<string>();
    const reqEmptySet = new Set<string>();
    if (Snapshot.Record) {
      for (const f of nativeFields) {
        const val = Snapshot.Record.Get(f.Name);
        if (IsFieldValueEmpty(val)) {
          if (f.Required) reqEmptySet.add(f.Name);
        } else {
          filledSet.add(f.Name);
        }
      }
    }

    const indicator = ComputeSectionIndicator({
      SectionKey: section.Key,
      FieldNames: nativeFields.map((f) => f.Name),
      DirtyFieldNames: dirtySet,
      RequiredEmptyFieldNames: reqEmptySet,
      FilledFieldNames: filledSet,
      Errors: Snapshot.ValidationErrors,
    });

    return (
      <FormSection
        key={section.Key}
        SectionKey={section.Key}
        Title={section.Name}
        Subtitle={section.Description}
        Expanded={ChromeSnapshot.ExpandedSections[section.Key] ?? section.DefaultExpanded}
        Collapsible={collapsible}
        DirtyCount={indicator.DirtyCount}
        ErrorCount={indicator.ErrorCount}
        OnToggle={(key) => ChromeController.ToggleSection(key)}
      >
        <div className="mj-form-field-grid">
          {nativeFields.map((field) => (
            <FormField
              key={field.Name}
              Controller={Controller}
              FieldName={field.Name}
              OnNavigate={OnNavigate}
            />
          ))}
        </div>
      </FormSection>
    );
  };

  const renderRelatedSection = (rel: FormRelatedSectionSchema) => {
    const relContribution: RelatedViewContribution = {
      Kind: 'related-view',
      Key: rel.SectionKey,
      Title: rel.RelatedEntityDisplayName,
      Slot: 'after-fields',
      RelatedEntityName: rel.RelatedEntityName,
      JoinField: rel.JoinField,
    };
    const count = ChromeSnapshot.SectionCounts[rel.SectionKey];
    const expanded = ChromeSnapshot.ExpandedSections[rel.SectionKey] ?? false;

    return (
      <FormSection
        key={rel.SectionKey}
        SectionKey={rel.SectionKey}
        Title={rel.RelatedEntityDisplayName}
        Expanded={expanded}
        Collapsible={collapsible}
        Count={rel.ShowCount ? count : undefined}
        OnToggle={(key) => ChromeController.ToggleSection(key)}
      >
        <DeclarativeFormContributionHost
          Contribution={relContribution}
          RelatedSection={rel}
          Frameless={true}
          Controller={Controller}
          Snapshot={Snapshot}
          OnNavigate={OnNavigate}
        />
      </FormSection>
    );
  };

  if (Snapshot.IsLoading) {
    return (
      <div
        className={`mj-form-shell ${ClassName ?? ''}`.trim()}
        data-mj-ui-layer="L2R"
        data-mj-ui-name="EntityForm"
      >
        <div className="mj-form-loading" role="status">
          Loading {EntityName ?? 'record'}…
        </div>
      </div>
    );
  }

  if (Snapshot.LoadError) {
    return (
      <div
        className={`mj-form-shell ${ClassName ?? ''}`.trim()}
        data-mj-ui-layer="L2R"
        data-mj-ui-name="EntityForm"
      >
        <div className="mj-form-error-state" role="alert">
          <strong>Unable to load form:</strong> {Snapshot.LoadError}
        </div>
      </div>
    );
  }

  if (!Snapshot.Schema || !Snapshot.Record) {
    return null;
  }

  const allNavItems: Array<{ Key: string; Label: string; Count?: number }> = [
    ...ChromeSnapshot.VisibleFieldSections.filter((s) => s.Fields.some((f) => !f.ClaimedByContribution)).map((s) => ({ Key: s.Key, Label: s.Name })),
    ...ChromeSnapshot.VisibleRelatedSections.map((r) => ({
      Key: r.SectionKey,
      Label: r.RelatedEntityDisplayName,
      Count: r.ShowCount ? ChromeSnapshot.SectionCounts[r.SectionKey] : undefined,
    })),
    ...(ChromeSnapshot.ShowSystemSection && Snapshot.Schema.SystemSection
      ? [{ Key: Snapshot.Schema.SystemSection.Key, Label: Snapshot.Schema.SystemSection.Name }]
      : []),
  ];

  const isLeftNav = ChromeSnapshot.LayoutMode === 'left-nav' && allNavItems.length > 1;
  const activeKey = ChromeSnapshot.ActiveSectionKey;

  const sectionsToRender = isLeftNav
    ? ChromeSnapshot.VisibleFieldSections.filter((s) => s.Key === activeKey)
    : ChromeSnapshot.VisibleFieldSections;

  const relatedToRender = isLeftNav
    ? ChromeSnapshot.VisibleRelatedSections.filter((r) => r.SectionKey === activeKey)
    : ChromeSnapshot.VisibleRelatedSections;

  const showSystemNow =
    ChromeSnapshot.ShowSystemSection &&
    Snapshot.Schema.SystemSection &&
    (!isLeftNav || activeKey === Snapshot.Schema.SystemSection.Key);

  return (
    <div
      className={`mj-form-shell ${ClassName ?? ''}`.trim()}
      data-mj-ui-layer="L2R"
      data-mj-ui-name="EntityForm"
      data-entity-name={Snapshot.EntityName}
      data-width-mode={widthMode}
      data-edit-mode={Snapshot.EditMode ? 'true' : 'false'}
    >
      {showToolbar && (
        <header className="mj-form-toolbar" data-testid="mj-form-toolbar">
          <div className="mj-form-toolbar-title-group">
            <div>
              <h2 className="mj-form-toolbar-title">{Snapshot.RecordDisplayName || Snapshot.Schema.DisplayName}</h2>
              <span className="mj-form-toolbar-subtitle">{Snapshot.Schema.DisplayName}</span>
            </div>
            {Snapshot.IsDirty && (
              <span className="mj-form-badge mj-form-badge-dirty" data-testid="mj-form-dirty-badge">
                Unsaved changes
              </span>
            )}
          </div>
          <div className="mj-form-toolbar-actions">
            <input
              type="search"
              className="mj-form-search-input"
              placeholder="Filter sections & fields…"
              aria-label="Filter sections and fields"
              value={ChromeSnapshot.SearchQuery}
              onChange={(e) => ChromeController.SetSearchQuery(e.target.value)}
            />
            <button
              type="button"
              className="mj-form-btn"
              onClick={() =>
                ChromeController.SetLayoutMode(
                  ChromeSnapshot.LayoutMode === 'left-nav' ? 'accordion' : 'left-nav',
                )
              }
            >
              {ChromeSnapshot.LayoutMode === 'left-nav' ? 'Accordion' : 'Left Nav'}
            </button>
            {!Snapshot.EditMode && Snapshot.Permissions.CanEdit && (
              <button
                type="button"
                className="mj-form-btn mj-form-btn-primary"
                onClick={() => Controller.SetEditMode(true)}
                data-testid="mj-form-edit-btn"
              >
                Edit
              </button>
            )}
            {Snapshot.EditMode && (
              <>
                <button
                  type="button"
                  className="mj-form-btn mj-form-btn-primary"
                  disabled={Snapshot.IsSaving}
                  onClick={() => void Controller.Save()}
                  data-testid="mj-form-save-btn"
                >
                  {Snapshot.IsSaving ? 'Saving…' : 'Save'}
                </button>
                <button
                  type="button"
                  className="mj-form-btn"
                  disabled={Snapshot.IsSaving}
                  onClick={() => Controller.Cancel()}
                  data-testid="mj-form-cancel-btn"
                >
                  Cancel
                </button>
              </>
            )}
            {!Snapshot.IsNewRecord && Snapshot.Permissions.CanDelete && (
              <button
                type="button"
                className="mj-form-btn mj-form-btn-danger"
                disabled={Snapshot.IsDeleting}
                onClick={() => void Controller.Delete()}
                data-testid="mj-form-delete-btn"
              >
                {Snapshot.IsDeleting ? 'Deleting…' : 'Delete'}
              </button>
            )}
            {OnDismiss && (
              <button
                type="button"
                className="mj-form-btn"
                onClick={OnDismiss}
                data-testid="mj-form-close-btn"
              >
                Close
              </button>
            )}
          </div>
        </header>
      )}

      <div className="mj-form-body">
        {renderSlotContributions('header')}
        {renderSlotContributions('top-area')}

        {Snapshot.ValidationErrors.length > 0 && (
          <div className="mj-form-validation-banner" role="alert" data-testid="mj-form-validation-banner">
            <h3 className="mj-form-validation-banner-title">
              Please resolve {Snapshot.ValidationErrors.length} validation issue
              {Snapshot.ValidationErrors.length === 1 ? '' : 's'}:
            </h3>
            <ul className="mj-form-validation-list">
              {Snapshot.ValidationErrors.map((err, idx) => (
                <li key={`${err.Source}-${idx}`}>
                  <strong>{err.Source}:</strong> {err.Message}
                </li>
              ))}
            </ul>
          </div>
        )}

        {renderSlotContributions('before-fields')}

        <div className={isLeftNav ? 'mj-form-layout-left-nav' : 'mj-form-sections-stack'}>
          {isLeftNav && (
            <nav className="mj-form-nav-rail" aria-label="Form sections">
              {allNavItems.map((item) => (
                <button
                  key={item.Key}
                  type="button"
                  className="mj-form-nav-item"
                  aria-current={item.Key === activeKey ? 'true' : undefined}
                  onClick={() => ChromeController.ActivateSection(item.Key)}
                >
                  <span>{item.Label}</span>
                  {item.Count !== undefined && <span className="mj-form-badge">{item.Count}</span>}
                </button>
              ))}
            </nav>
          )}

          <div className="mj-form-sections-stack">
            {sectionsToRender.map(renderFieldSection)}
            {renderSlotContributions('after-fields')}
            {relatedToRender.map(renderRelatedSection)}
            {renderSlotContributions('after-related')}
            {showSystemNow && Snapshot.Schema.SystemSection && renderFieldSection(Snapshot.Schema.SystemSection)}
            {renderSlotContributions('after-everything')}
          </div>
        </div>
      </div>
    </div>
  );
}
