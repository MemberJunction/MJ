import { useEffect, useMemo, useState } from 'react';
import { RunView } from '@memberjunction/core';
import type { DisplayRecord, IDataFieldSchema, IDatasetSchema } from '@memberjunction/display-core';
import { DataGrid } from '@memberjunction/display-react';
import type {
  DeclarativeFormContribution,
  FormRelatedSectionSchema,
  RelatedViewContribution,
} from '@memberjunction/forms-core';
import {
  BuildRelatedSectionViewParams,
  MJFormContributionEngine,
  type MJFormController,
  type MJFormStateSnapshot,
} from '@memberjunction/entity-forms-core';
import { FormField } from './FormField.js';
import { FormSection } from './FormSection.js';

const DEFAULT_RELATED_VIEW_MAX_ROWS = 50; // Sensible preview row cap for embedded related-view contributions

export interface DeclarativeFormContributionHostProps {
  Contribution: DeclarativeFormContribution;
  Controller: MJFormController;
  Snapshot: MJFormStateSnapshot;
  /** Optional rich relationship metadata (for EntityKeyField / ManyToMany support). */
  RelatedSection?: FormRelatedSectionSchema;
  /** When true, omits the outer FormSection wrapper (used when parent already wraps in FormSection). */
  Frameless?: boolean;
  OnNavigate?: (entityName: string, recordId: string) => void;
}

function RelatedViewContributionBody(props: {
  Contribution: RelatedViewContribution;
  RelatedSection?: FormRelatedSectionSchema;
  Controller: MJFormController;
  Snapshot: MJFormStateSnapshot;
  OnNavigate?: (entityName: string, recordId: string) => void;
}) {
  const { Contribution, RelatedSection, Controller, Snapshot, OnNavigate } = props;
  const [rows, setRows] = useState<DisplayRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const schema: IDatasetSchema | null = useMemo(() => {
    const entityInfo = Controller.Provider.EntityByName(Contribution.RelatedEntityName);
    if (!entityInfo) return null;
    const fields: IDataFieldSchema[] = entityInfo.Fields.filter((f) => f.DefaultInView || f.IsPrimaryKey)
      .sort((a, b) => a.Sequence - b.Sequence)
      .map((f) => ({
        Name: f.Name,
        DisplayName: f.DisplayNameOrName,
        DataType:
          f.TSType === 'number'
            ? 'number'
            : f.TSType === 'boolean'
              ? 'boolean'
              : f.TSType === 'Date'
                ? 'datetime'
                : 'string',
        IsKey: f.IsPrimaryKey,
      }));
    return {
      Name: entityInfo.Name,
      DisplayName: entityInfo.DisplayNameOrName,
      KeyFields: entityInfo.PrimaryKeys.map((pk) => pk.Name),
      Fields: fields,
    };
  }, [Controller.Provider, Contribution.RelatedEntityName]);

  const relEntityName = Contribution.RelatedEntityName;
  const relJoinField = Contribution.JoinField;
  const relExtraFilter = Contribution.ExtraFilter ?? RelatedSection?.Filter;
  const relMaxRows = Contribution.MaxRows ?? DEFAULT_RELATED_VIEW_MAX_ROWS;
  const relKeyField = RelatedSection?.EntityKeyField;
  const relType = RelatedSection?.RelationshipType ?? 'OneToMany';
  const relJoinView = RelatedSection?.JoinView;
  const relJoinEntityJoinField = RelatedSection?.JoinEntityJoinField;
  const relJoinEntityInverseJoinField = RelatedSection?.JoinEntityInverseJoinField;
  const isSavedRecord = Boolean(Snapshot.Record?.IsSaved);
  const recordId = Snapshot.RecordId;
  const entityName = Snapshot.EntityName;

  useEffect(() => {
    const activeRecord = Controller.GetSnapshot().Record;
    if (!activeRecord || !activeRecord.IsSaved || !recordId) {
      setLoading(false);
      setRows([]);
      return;
    }

    const viewParams = BuildRelatedSectionViewParams(
      {
        RelatedEntityName: relEntityName,
        JoinField: relJoinField,
        EntityKeyField: relKeyField,
        RelationshipType: relType,
        JoinView: relJoinView,
        JoinEntityJoinField: relJoinEntityJoinField,
        JoinEntityInverseJoinField: relJoinEntityInverseJoinField,
        Filter: relExtraFilter,
      },
      activeRecord,
      Controller.Provider,
      relMaxRows,
    );
    if (!viewParams) {
      setLoading(false);
      setRows([]);
      return;
    }

    let canceled = false;
    setLoading(true);
    setError(null);

    const rv = RunView.FromMetadataProvider(Controller.Provider);
    void rv
      .RunView<DisplayRecord>(
        {
          ...viewParams,
          ResultType: 'simple',
        },
        Controller.ContextUser ?? undefined,
      )
      .then((res) => {
        if (canceled) return;
        setLoading(false);
        if (!res.Success) {
          setError(res.ErrorMessage || `Failed to load ${Contribution.RelatedEntityName}`);
          setRows([]);
          return;
        }
        setRows(res.Results ?? []);
      })
      .catch((err: unknown) => {
        if (canceled) return;
        setLoading(false);
        setError(err instanceof Error ? err.message : String(err));
      });

    return () => {
      canceled = true;
    };
  }, [Controller, entityName, isSavedRecord, recordId, relEntityName, relJoinField, relKeyField, relType, relJoinView, relJoinEntityJoinField, relJoinEntityInverseJoinField, relExtraFilter, relMaxRows]);

  if (!Snapshot.Record || !Snapshot.Record.IsSaved) {
    return <div className="mj-form-field-help">Save the record to view related {Contribution.Title}.</div>;
  }
  if (loading) {
    return <div className="mj-form-field-help">Loading {Contribution.Title}…</div>;
  }
  if (error) {
    return <div className="mj-form-field-error">{error}</div>;
  }

  return (
    <div data-mj-ui-layer="L2R" data-mj-ui-name="DeclarativeRelatedView">
      <DataGrid
        Data={rows}
        Schema={schema}
        KeyField={schema?.KeyFields?.[0]}
        ReadOnly={true}
        AriaLabel={Contribution.Title}
        EmptyLabel={`No ${Contribution.Title} records found.`}
        OnAfterRowActivate={(args) => {
          const pkName = schema?.KeyFields?.[0];
          const recordId = pkName ? String(args.Record[pkName] ?? args.RowKey) : args.RowKey;
          if (recordId && Controller.Navigate(Contribution.RelatedEntityName, recordId)) {
            OnNavigate?.(Contribution.RelatedEntityName, recordId);
          }
        }}
      />
    </div>
  );
}

/**
 * L2R host rendering cross-framework `DeclarativeFormContribution` descriptors
 * (`kpi-strip`, `field-group`, `related-view`, and `embedded-display`) with strict FLS.
 */
export function DeclarativeFormContributionHost(props: DeclarativeFormContributionHostProps) {
  const { Contribution, RelatedSection, Frameless = false, Controller, Snapshot, OnNavigate } = props;
  const [expanded, setExpanded] = useState(true);

  if (!Snapshot.Record || !Snapshot.Schema) {
    return null;
  }

  if (Contribution.Kind === 'kpi-strip') {
    const items = MJFormContributionEngine.EvaluateKpiStrip(
      Contribution.Items,
      Snapshot.Record,
      Snapshot.Schema,
      Controller.ContextUser,
    );
    return (
      <div
        className="mj-form-kpi-strip"
        data-mj-ui-layer="L2R"
        data-mj-ui-name="DeclarativeFormContributionHost"
        data-contribution-key={Contribution.Key}
        role="region"
        aria-label={Contribution.Title}
      >
        {items.map((item) => (
          <div key={item.Key} className="mj-form-kpi-card" data-tone={item.Tone}>
            <span className="mj-form-kpi-label">{item.Label}</span>
            <span className="mj-form-kpi-value">{item.DisplayValue}</span>
          </div>
        ))}
      </div>
    );
  }

  if (Contribution.Kind === 'field-group') {
    const body = (
      <div
        className="mj-form-field-grid"
        data-columns={Contribution.Columns ?? 2}
        data-mj-ui-layer="L2R"
        data-mj-ui-name="DeclarativeFieldGroup"
      >
        {Contribution.FieldNames.map((fieldName) => (
          <FormField
            key={fieldName}
            Controller={Controller}
            FieldName={fieldName}
            OnNavigate={OnNavigate}
          />
        ))}
      </div>
    );
    if (Frameless) return body;
    return (
      <FormSection
        SectionKey={Contribution.Key}
        Title={Contribution.Title}
        Subtitle={Contribution.Subtitle}
        Expanded={expanded}
        OnToggle={() => setExpanded((prev) => !prev)}
      >
        {body}
      </FormSection>
    );
  }

  if (Contribution.Kind === 'related-view') {
    const body = (
      <RelatedViewContributionBody
        Contribution={Contribution}
        RelatedSection={RelatedSection}
        Controller={Controller}
        Snapshot={Snapshot}
        OnNavigate={OnNavigate}
      />
    );
    if (Frameless) return body;
    return (
      <FormSection
        SectionKey={Contribution.Key}
        Title={Contribution.Title}
        Subtitle={Contribution.Subtitle}
        Expanded={expanded}
        OnToggle={() => setExpanded((prev) => !prev)}
      >
        {body}
      </FormSection>
    );
  }

  // Embedded display: strictly enforce FLS through MJFormContributionEngine.ReadFormattedFieldValue
  const summaryText =
    Contribution.TemplateText ??
    (Contribution.FieldNames ?? [])
      .map((name) => {
        const formatted = MJFormContributionEngine.ReadFormattedFieldValue(
          name,
          Snapshot.Record!,
          Snapshot.Schema!,
          Controller.ContextUser,
        );
        return formatted !== null ? `${name}: ${formatted}` : null;
      })
      .filter((part): part is string => part !== null)
      .join(' · ');

  const embeddedBody = (
    <div
      className="mj-form-field-value"
      data-mj-ui-layer="L2R"
      data-mj-ui-name="DeclarativeEmbeddedDisplay"
    >
      {summaryText || '—'}
    </div>
  );

  if (Frameless) return embeddedBody;
  return (
    <FormSection
      SectionKey={Contribution.Key}
      Title={Contribution.Title}
      Subtitle={Contribution.Subtitle}
      Expanded={expanded}
      OnToggle={() => setExpanded((prev) => !prev)}
    >
      {embeddedBody}
    </FormSection>
  );
}
