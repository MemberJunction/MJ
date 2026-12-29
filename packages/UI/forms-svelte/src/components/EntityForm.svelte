<script lang="ts">
  import { untrack } from 'svelte';
  import type { BaseEntity, CompositeKey, IMetadataProvider, UserInfo } from '@memberjunction/core';
  import {
    ResolveFormCollapsibleSections,
    ResolveFormShowToolbar,
    ResolveFormWidthMode,
    type AfterDeleteFormEventArgs,
    type AfterSaveFormEventArgs,
    type DeclarativeFormContribution,
    type FormConfigSpec,
    type FormPanelSlot,
    type FormRelatedSectionSchema,
    type RelatedViewContribution,
  } from '@memberjunction/forms-core';
  import {
    MJFormChromeController,
    MJFormContributionEngine,
    MJFormController,
    type MJFormChromeSnapshot,
    type MJFormStateSnapshot,
  } from '@memberjunction/entity-forms-core';
  import DeclarativeFormContributionHost from './DeclarativeFormContributionHost.svelte';
  import FormField from './FormField.svelte';
  import FormSection from './FormSection.svelte';

  interface EntityFormProps {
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
    OnDismiss?: () => void;
  }

  let {
    EntityName,
    PrimaryKey,
    Record,
    NewRecordValues,
    Provider,
    ContextUser,
    Mode,
    Config,
    Contributions = [],
    OnSaved,
    OnDeleted,
    OnNavigate,
    OnDismiss,
  }: EntityFormProps = $props();

  let controller = $state.raw<MJFormController | null>(null);
  let chromeCtrl = $state.raw<MJFormChromeController | null>(null);
  let snap = $state.raw<MJFormStateSnapshot | null>(null);
  let chrome = $state.raw<MJFormChromeSnapshot | null>(null);

  const entityKey = $derived(Record?.EntityInfo.Name ?? EntityName ?? '');
  const winners = $derived(
    MJFormContributionEngine.ResolveWinners(
      entityKey,
      MJFormContributionEngine.FromDeclarative(Contributions),
      entityKey ? MJFormContributionEngine.ReadUserHiddenPanelKeys(entityKey) : [],
    ),
  );
  const replacements = $derived(MJFormContributionEngine.CollectReplacements(winners));
  const effectiveConfig = $derived<FormConfigSpec>(
    replacements.HiddenSectionKeys.length === 0
      ? Config ?? {}
      : {
          ...Config,
          HiddenSectionKeys: Array.from(
            new Set([...(Config?.HiddenSectionKeys ?? []), ...replacements.HiddenSectionKeys]),
          ),
        },
  );

  // Recreate controller ONLY when Provider or ContextUser changes (untrack config/contributions/callbacks)
  $effect(() => {
    const activeProvider = Provider;
    const activeUser = ContextUser;
    const initialConfig = untrack(() => effectiveConfig);
    const initialClaimed = untrack(() => replacements.ClaimedFieldsMap);

    const ctrl = new MJFormController({
      Provider: activeProvider,
      ContextUser: activeUser,
      Config: initialConfig,
      ClaimedFields: initialClaimed,
    });
    const ch = new MJFormChromeController(ctrl, { PersistPreferences: false });
    controller = ctrl;
    chromeCtrl = ch;
    snap = ctrl.GetSnapshot();
    chrome = ch.GetSnapshot();

    const unsubForm = ctrl.Subscribe(() => (snap = ctrl.GetSnapshot()));
    const unsubChrome = ch.Subscribe(() => (chrome = ch.GetSnapshot()));

    return () => {
      unsubChrome();
      unsubForm();
      ch.Destroy();
      ctrl.Destroy();
      controller = null;
      chromeCtrl = null;
    };
  });

  // Wire event callbacks independently without destroying the controller
  $effect(() => {
    const ctrl = controller;
    if (!ctrl) return;
    const unsubSaved = OnSaved ? ctrl.On('AfterSave', OnSaved) : null;
    const unsubDeleted = OnDeleted ? ctrl.On('AfterDelete', OnDeleted) : null;
    return () => {
      unsubSaved?.();
      unsubDeleted?.();
    };
  });

  // Absorb Config and Contribution visibility updates in place (preserves unsaved edits)
  $effect(() => {
    const ctrl = controller;
    if (!ctrl) return;
    ctrl.UpdateConfig(effectiveConfig);
    ctrl.UpdateFieldVisibility([], replacements.ClaimedFieldsMap);
  });

  // Load / Bind / CreateNew reactively when identity props change
  $effect(() => {
    const ctrl = controller;
    if (!ctrl) return;
    const startEdit = Mode === 'edit' ? true : Mode === 'read' ? false : undefined;
    if (Record) {
      ctrl.BindRecord(Record, startEdit);
    } else if (EntityName && PrimaryKey) {
      void ctrl.Load(EntityName, PrimaryKey, startEdit);
    } else if (EntityName) {
      void ctrl.CreateNew(EntityName, NewRecordValues);
    }
    return () => {
      ctrl.CancelPendingLoads();
    };
  });

  // Prefetch related counts ONLY when saved record identity or related-section count changes (never on keystrokes)
  const prefetchKey = $derived(
    snap?.Record && snap.Record.IsSaved && snap.Schema && snap.Schema.RelatedSections.length > 0
      ? `${snap.EntityName}|${snap.RecordId}|${snap.Schema.RelatedSections.length}`
      : '',
  );

  $effect(() => {
    const ch = chromeCtrl;
    if (ch && prefetchKey) {
      void ch.PrefetchRelatedCounts();
    }
  });

  const showToolbar = $derived(ResolveFormShowToolbar(effectiveConfig));
  const collapsible = $derived(ResolveFormCollapsibleSections(effectiveConfig));
  const widthMode = $derived(ResolveFormWidthMode(effectiveConfig));

  function slotWinners(slot: FormPanelSlot) {
    return winners.filter((w) => w.Slot === slot && w.Declarative);
  }

  function toRelatedContribution(rel: FormRelatedSectionSchema): RelatedViewContribution {
    return {
      Kind: 'related-view',
      Key: rel.SectionKey,
      Title: rel.RelatedEntityDisplayName,
      Slot: 'after-fields',
      RelatedEntityName: rel.RelatedEntityName,
      JoinField: rel.JoinField,
    };
  }

  const nonEmptyFieldSections = $derived(
    chrome ? chrome.VisibleFieldSections.filter((s) => s.Fields.some((f) => !f.ClaimedByContribution)) : [],
  );

  const allNavItems = $derived(
    chrome && snap?.Schema
      ? [
          ...nonEmptyFieldSections.map((s) => ({ Key: s.Key, Label: s.Name, Count: undefined as number | undefined })),
          ...chrome.VisibleRelatedSections.map((r) => ({
            Key: r.SectionKey,
            Label: r.RelatedEntityDisplayName,
            Count: r.ShowCount ? chrome?.SectionCounts[r.SectionKey] : undefined,
          })),
          ...(chrome.ShowSystemSection && snap.Schema.SystemSection
            ? [{ Key: snap.Schema.SystemSection.Key, Label: snap.Schema.SystemSection.Name, Count: undefined as number | undefined }]
            : []),
        ]
      : [],
  );

  const isLeftNav = $derived(Boolean(chrome && chrome.LayoutMode === 'left-nav' && allNavItems.length > 1));
</script>

<div
  class="mj-form-shell"
  data-mj-ui-layer="L2S"
  data-mj-ui-name="EntityForm"
  data-entity-name={snap?.EntityName ?? ''}
  data-width-mode={widthMode}
  data-edit-mode={snap?.EditMode ? 'true' : 'false'}
>
  {#if !snap || snap.IsLoading}
    <div class="mj-form-loading" role="status">Loading {EntityName ?? 'record'}…</div>
  {:else if snap.LoadError}
    <div class="mj-form-error-state" role="alert">{snap.LoadError}</div>
  {:else if snap.Schema && snap.Record && controller && chrome && chromeCtrl}
    {#if showToolbar}
      <header class="mj-form-toolbar">
        <div class="mj-form-toolbar-title-group">
          <div>
            <h2 class="mj-form-toolbar-title">{snap.RecordDisplayName || snap.Schema.DisplayName}</h2>
            <span class="mj-form-toolbar-subtitle">{snap.Schema.DisplayName}</span>
          </div>
          {#if snap.IsDirty}
            <span class="mj-form-badge mj-form-badge-dirty">Unsaved changes</span>
          {/if}
        </div>
        <div class="mj-form-toolbar-actions">
          <input
            type="search"
            class="mj-form-search-input"
            placeholder="Filter sections & fields…"
            value={chrome.SearchQuery}
            oninput={(e) => chromeCtrl?.SetSearchQuery((e.currentTarget as HTMLInputElement).value)}
          />
          <button
            type="button"
            class="mj-form-btn"
            onclick={() =>
              chromeCtrl?.SetLayoutMode(chrome?.LayoutMode === 'left-nav' ? 'accordion' : 'left-nav')}
          >
            {chrome.LayoutMode === 'left-nav' ? 'Accordion' : 'Left Nav'}
          </button>
          {#if !snap.EditMode && snap.Permissions.CanEdit}
            <button
              type="button"
              class="mj-form-btn mj-form-btn-primary"
              onclick={() => controller?.SetEditMode(true)}
            >
              Edit
            </button>
          {/if}
          {#if snap.EditMode}
            <button
              type="button"
              class="mj-form-btn mj-form-btn-primary"
              disabled={snap.IsSaving}
              onclick={() => void controller?.Save()}
            >
              {snap.IsSaving ? 'Saving…' : 'Save'}
            </button>
            <button
              type="button"
              class="mj-form-btn"
              disabled={snap.IsSaving}
              onclick={() => controller?.Cancel()}
            >
              Cancel
            </button>
          {/if}
          {#if !snap.IsNewRecord && snap.Permissions.CanDelete}
            <button
              type="button"
              class="mj-form-btn mj-form-btn-danger"
              disabled={snap.IsDeleting}
              onclick={() => void controller?.Delete()}
            >
              {snap.IsDeleting ? 'Deleting…' : 'Delete'}
            </button>
          {/if}
          {#if OnDismiss}
            <button type="button" class="mj-form-btn" onclick={OnDismiss}>Close</button>
          {/if}
        </div>
      </header>
    {/if}

    <div class="mj-form-body">
      {#each slotWinners('header') as winner (winner.ContributionKey)}
        {#if winner.Declarative}
          <DeclarativeFormContributionHost Contribution={winner.Declarative} Controller={controller} Snapshot={snap} {OnNavigate} />
        {/if}
      {/each}
      {#each slotWinners('top-area') as winner (winner.ContributionKey)}
        {#if winner.Declarative}
          <DeclarativeFormContributionHost Contribution={winner.Declarative} Controller={controller} Snapshot={snap} {OnNavigate} />
        {/if}
      {/each}

      {#if snap.ValidationErrors.length > 0}
        <div class="mj-form-validation-banner" role="alert">
          <h3 class="mj-form-validation-banner-title">
            Please resolve {snap.ValidationErrors.length} validation issue{snap.ValidationErrors.length === 1 ? '' : 's'}:
          </h3>
          <ul class="mj-form-validation-list">
            {#each snap.ValidationErrors as err, idx (`${err.Source}-${idx}`)}
              <li><strong>{err.Source}:</strong> {err.Message}</li>
            {/each}
          </ul>
        </div>
      {/if}

      {#each slotWinners('before-fields') as winner (winner.ContributionKey)}
        {#if winner.Declarative}
          <DeclarativeFormContributionHost Contribution={winner.Declarative} Controller={controller} Snapshot={snap} {OnNavigate} />
        {/if}
      {/each}

      <div class={isLeftNav ? 'mj-form-layout-left-nav' : 'mj-form-sections-stack'}>
        {#if isLeftNav}
          <nav class="mj-form-nav-rail" aria-label="Form sections">
            {#each allNavItems as item (item.Key)}
              <button
                type="button"
                class="mj-form-nav-item"
                aria-current={item.Key === chrome.ActiveSectionKey ? 'true' : undefined}
                onclick={() => chromeCtrl?.ActivateSection(item.Key)}
              >
                <span>{item.Label}</span>
                {#if item.Count !== undefined}
                  <span class="mj-form-badge">{item.Count}</span>
                {/if}
              </button>
            {/each}
          </nav>
        {/if}

        <div class="mj-form-sections-stack">
          {#each nonEmptyFieldSections.filter((s) => !isLeftNav || s.Key === chrome?.ActiveSectionKey) as section (section.Key)}
            <FormSection
              SectionKey={section.Key}
              Title={section.Name}
              Subtitle={section.Description}
              Expanded={chrome.ExpandedSections[section.Key] ?? section.DefaultExpanded}
              Collapsible={collapsible}
              OnToggle={(key) => chromeCtrl?.ToggleSection(key)}
            >
              <div class="mj-form-field-grid">
                {#each section.Fields.filter((f) => !f.ClaimedByContribution) as field (field.Name)}
                  <FormField Controller={controller} FieldName={field.Name} {OnNavigate} />
                {/each}
              </div>
            </FormSection>
          {/each}

          {#each slotWinners('after-fields') as winner (winner.ContributionKey)}
            {#if winner.Declarative}
              <DeclarativeFormContributionHost Contribution={winner.Declarative} Controller={controller} Snapshot={snap} {OnNavigate} />
            {/if}
          {/each}

          {#each chrome.VisibleRelatedSections.filter((r) => !isLeftNav || r.SectionKey === chrome?.ActiveSectionKey) as rel (rel.SectionKey)}
            <FormSection
              SectionKey={rel.SectionKey}
              Title={rel.RelatedEntityDisplayName}
              Expanded={chrome.ExpandedSections[rel.SectionKey] ?? false}
              Collapsible={collapsible}
              Count={rel.ShowCount ? chrome.SectionCounts[rel.SectionKey] : undefined}
              OnToggle={(key) => chromeCtrl?.ToggleSection(key)}
            >
              <DeclarativeFormContributionHost
                Contribution={toRelatedContribution(rel)}
                RelatedSection={rel}
                Frameless={true}
                Controller={controller}
                Snapshot={snap}
                {OnNavigate}
              />
            </FormSection>
          {/each}

          {#each slotWinners('after-related') as winner (winner.ContributionKey)}
            {#if winner.Declarative}
              <DeclarativeFormContributionHost Contribution={winner.Declarative} Controller={controller} Snapshot={snap} {OnNavigate} />
            {/if}
          {/each}

          {#if chrome.ShowSystemSection && snap.Schema.SystemSection && (!isLeftNav || chrome.ActiveSectionKey === snap.Schema.SystemSection.Key)}
            <FormSection
              SectionKey={snap.Schema.SystemSection.Key}
              Title={snap.Schema.SystemSection.Name}
              Expanded={chrome.ExpandedSections[snap.Schema.SystemSection.Key] ?? false}
              Collapsible={collapsible}
              OnToggle={(key) => chromeCtrl?.ToggleSection(key)}
            >
              <div class="mj-form-field-grid">
                {#each snap.Schema.SystemSection.Fields as field (field.Name)}
                  <FormField Controller={controller} FieldName={field.Name} {OnNavigate} />
                {/each}
              </div>
            </FormSection>
          {/if}

          {#each slotWinners('after-everything') as winner (winner.ContributionKey)}
            {#if winner.Declarative}
              <DeclarativeFormContributionHost Contribution={winner.Declarative} Controller={controller} Snapshot={snap} {OnNavigate} />
            {/if}
          {/each}
        </div>
      </div>
    </div>
  {/if}
</div>
