<script lang="ts">
  import { RunView } from '@memberjunction/core';
  import type {
    DeclarativeFormContribution,
    FormRelatedSectionSchema,
  } from '@memberjunction/forms-core';
  import {
    BuildRelatedSectionViewParams,
    MJFormContributionEngine,
    type MJFormController,
    type MJFormStateSnapshot,
  } from '@memberjunction/entity-forms-core';
  import FormField from './FormField.svelte';
  import FormSection from './FormSection.svelte';

  const DEFAULT_RELATED_MAX_ROWS = 50; // Sensible preview row cap for embedded related views

  interface DeclarativeContributionHostProps {
    Contribution: DeclarativeFormContribution;
    Controller: MJFormController;
    Snapshot: MJFormStateSnapshot;
    RelatedSection?: FormRelatedSectionSchema;
    Frameless?: boolean;
    OnNavigate?: (entityName: string, recordId: string) => void;
  }

  let {
    Contribution,
    Controller,
    Snapshot,
    RelatedSection,
    Frameless = false,
    OnNavigate,
  }: DeclarativeContributionHostProps = $props();
  let expanded = $state(true);

  let relatedRows = $state.raw<Record<string, unknown>[]>([]);
  let relatedColumns = $state.raw<Array<{ Name: string; DisplayName: string }>>([]);
  let relatedPkField = $state<string | null>(null);
  let relatedLoading = $state(false);
  let relatedError = $state<string | null>(null);

  const kpiItems = $derived(
    Contribution.Kind === 'kpi-strip' && Snapshot.Record && Snapshot.Schema
      ? MJFormContributionEngine.EvaluateKpiStrip(
          Contribution.Items,
          Snapshot.Record,
          Snapshot.Schema,
          Controller.ContextUser,
        )
      : [],
  );

  const embeddedSummary = $derived(
    Contribution.Kind === 'embedded-display' && Snapshot.Record && Snapshot.Schema
      ? Contribution.TemplateText ??
          (Contribution.FieldNames ?? [])
            .map((name) => {
              const val = MJFormContributionEngine.ReadFormattedFieldValue(
                name,
                Snapshot.Record!,
                Snapshot.Schema!,
                Controller.ContextUser,
              );
              return val !== null ? `${name}: ${val}` : null;
            })
            .filter((part): part is string => part !== null)
            .join(' · ')
      : '',
  );

  const isRelatedView = $derived(Contribution.Kind === 'related-view');
  const relEntityName = $derived(Contribution.Kind === 'related-view' ? Contribution.RelatedEntityName : '');
  const relJoinField = $derived(Contribution.Kind === 'related-view' ? Contribution.JoinField : '');
  const relExtraFilter = $derived(
    Contribution.Kind === 'related-view' ? (Contribution.ExtraFilter ?? RelatedSection?.Filter) : undefined,
  );
  const relMaxRows = $derived(
    Contribution.Kind === 'related-view' ? (Contribution.MaxRows ?? DEFAULT_RELATED_MAX_ROWS) : DEFAULT_RELATED_MAX_ROWS,
  );
  const relRecordId = $derived(Snapshot.RecordId);
  const relIsSaved = $derived(Boolean(Snapshot.Record?.IsSaved));

  $effect(() => {
    if (!isRelatedView || !relEntityName || !relIsSaved || !relRecordId) {
      relatedLoading = false;
      relatedRows = [];
      return;
    }

    const activeRecord = Controller.GetSnapshot().Record;
    if (!activeRecord || !activeRecord.IsSaved) {
      relatedLoading = false;
      relatedRows = [];
      return;
    }

    const targetEntity = Controller.Provider.EntityByName(relEntityName);
    if (targetEntity) {
      relatedPkField = targetEntity.PrimaryKeys.length === 1 ? (targetEntity.FirstPrimaryKey?.Name ?? null) : null;
      relatedColumns = targetEntity.Fields.filter((f) => f.DefaultInView || f.IsPrimaryKey)
        .sort((a, b) => a.Sequence - b.Sequence)
        .slice(0, 6)
        .map((f) => ({ Name: f.Name, DisplayName: f.DisplayNameOrName }));
    }

    const viewParams = BuildRelatedSectionViewParams(
      {
        RelatedEntityName: relEntityName,
        JoinField: relJoinField,
        EntityKeyField: RelatedSection?.EntityKeyField,
        RelationshipType: RelatedSection?.RelationshipType ?? 'OneToMany',
        JoinView: RelatedSection?.JoinView,
        JoinEntityJoinField: RelatedSection?.JoinEntityJoinField,
        JoinEntityInverseJoinField: RelatedSection?.JoinEntityInverseJoinField,
        Filter: relExtraFilter,
      },
      activeRecord,
      Controller.Provider,
      relMaxRows,
    );

    if (!viewParams) {
      relatedLoading = false;
      relatedRows = [];
      return;
    }

    let canceled = false;
    relatedLoading = true;
    relatedError = null;

    const rv = RunView.FromMetadataProvider(Controller.Provider);
    void rv
      .RunView<Record<string, unknown>>(
        { ...viewParams, ResultType: 'simple' },
        Controller.ContextUser ?? undefined,
      )
      .then((res) => {
        if (canceled) return;
        relatedLoading = false;
        if (!res.Success) {
          relatedError = res.ErrorMessage || `Failed to load ${relEntityName}`;
          relatedRows = [];
          return;
        }
        relatedRows = res.Results ?? [];
      })
      .catch((err: unknown) => {
        if (canceled) return;
        relatedLoading = false;
        relatedError = err instanceof Error ? err.message : String(err);
      });

    return () => {
      canceled = true;
    };
  });
</script>

{#snippet relatedBody()}
  <div data-mj-ui-layer="L2S" data-mj-ui-name="DeclarativeRelatedView">
    {#if !relIsSaved}
      <div class="mj-form-field-help">Save the record to view related {Contribution.Title}.</div>
    {:else if relatedLoading}
      <div class="mj-form-field-help">Loading {Contribution.Title}…</div>
    {:else if relatedError}
      <div class="mj-form-field-error">{relatedError}</div>
    {:else if relatedRows.length === 0}
      <div class="mj-form-field-help">No {Contribution.Title} records found.</div>
    {:else}
      <div class="mj-form-related-table-wrap">
        <table class="mj-form-related-table" aria-label={Contribution.Title}>
          <thead>
            <tr>
              {#each relatedColumns as col (col.Name)}
                <th>{col.DisplayName}</th>
              {/each}
            </tr>
          </thead>
          <tbody>
            {#each relatedRows as row, idx (relatedPkField ? String(row[relatedPkField] ?? idx) : idx)}
              <tr
                onclick={() => {
                  const idVal = relatedPkField ? String(row[relatedPkField] ?? '') : '';
                  if (idVal && Controller.Navigate(relEntityName, idVal)) {
                    OnNavigate?.(relEntityName, idVal);
                  }
                }}
              >
                {#each relatedColumns as col (col.Name)}
                  <td>{row[col.Name] === null || row[col.Name] === undefined ? '—' : String(row[col.Name])}</td>
                {/each}
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </div>
{/snippet}

{#if Snapshot.Record && Snapshot.Schema}
  {#if Contribution.Kind === 'kpi-strip'}
    <div
      class="mj-form-kpi-strip"
      data-mj-ui-layer="L2S"
      data-mj-ui-name="DeclarativeFormContributionHost"
      data-contribution-key={Contribution.Key}
      role="region"
      aria-label={Contribution.Title}
    >
      {#each kpiItems as item (item.Key)}
        <div class="mj-form-kpi-card" data-tone={item.Tone}>
          <span class="mj-form-kpi-label">{item.Label}</span>
          <span class="mj-form-kpi-value">{item.DisplayValue}</span>
        </div>
      {/each}
    </div>
  {:else if Contribution.Kind === 'field-group'}
    {#if Frameless}
      <div class="mj-form-field-grid" data-columns={Contribution.Columns ?? 2}>
        {#each Contribution.FieldNames as fieldName (fieldName)}
          <FormField {Controller} FieldName={fieldName} {OnNavigate} />
        {/each}
      </div>
    {:else}
      <FormSection
        SectionKey={Contribution.Key}
        Title={Contribution.Title}
        Subtitle={Contribution.Subtitle}
        Expanded={expanded}
        OnToggle={() => (expanded = !expanded)}
      >
        <div class="mj-form-field-grid" data-columns={Contribution.Columns ?? 2}>
          {#each Contribution.FieldNames as fieldName (fieldName)}
            <FormField {Controller} FieldName={fieldName} {OnNavigate} />
          {/each}
        </div>
      </FormSection>
    {/if}
  {:else if Contribution.Kind === 'related-view'}
    {#if Frameless}
      {@render relatedBody()}
    {:else}
      <FormSection
        SectionKey={Contribution.Key}
        Title={Contribution.Title}
        Subtitle={Contribution.Subtitle}
        Expanded={expanded}
        OnToggle={() => (expanded = !expanded)}
      >
        {@render relatedBody()}
      </FormSection>
    {/if}
  {:else}
    {#if Frameless}
      <div class="mj-form-field-value" data-mj-ui-layer="L2S" data-mj-ui-name="DeclarativeEmbeddedDisplay">
        {embeddedSummary || '—'}
      </div>
    {:else}
      <FormSection
        SectionKey={Contribution.Key}
        Title={Contribution.Title}
        Subtitle={Contribution.Subtitle}
        Expanded={expanded}
        OnToggle={() => (expanded = !expanded)}
      >
        <div class="mj-form-field-value" data-mj-ui-layer="L2S" data-mj-ui-name="DeclarativeEmbeddedDisplay">
          {embeddedSummary || '—'}
        </div>
      </FormSection>
    {/if}
  {/if}
{/if}
