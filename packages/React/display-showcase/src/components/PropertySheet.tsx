import { useEffect, useState } from 'react';
import {
  ClampMasterDetailMaxDepth,
  CreateDefaultPivotValueRangeRule,
  DEFAULT_MASTER_DETAIL_MAX_DEPTH,
  DetectSelfReferencingFields,
  IsPivotColorScalePreset,
  IsPivotFormatApplyTo,
  IsPivotIconSetPreset,
  IsPivotRangeBasis,
  IsPivotSemanticTone,
  MAX_MASTER_DETAIL_DEPTH_LIMIT,
  PIVOT_COLOR_SCALE_OPTIONS,
  PIVOT_ICON_SET_OPTIONS,
  PIVOT_PRESET_ICONS,
  PIVOT_SEMANTIC_TONE_OPTIONS,
  ResolveEffectiveDetailLayout,
  VIEW_TYPE_CONFIG_SCHEMAS,
  type BuiltInViewTypeName,
  type GridDetailPanelConfig,
  type GridMasterDetailSlotConfig,
  type PivotColumnFormatRule,
  type PivotValueRangeRule,
  type IDatasetSchema,
  type IDisplayConfiguration,
  type IFieldDisplayOverride,
  type SortDirection,
  type ViewConfigPropertyDescriptor,
} from '@memberjunction/display-core';
import type { ShowcaseEventRecord } from './DisplayStage.js';
import { ParseDisplayConfigurationJson } from '../lib/display-config-state.js';

export type PropertySheetTab = 'view' | 'universal' | 'json' | 'events';

export interface PropertySheetProps {
  ActiveViewType: BuiltInViewTypeName;
  DisplayConfig: IDisplayConfiguration;
  ActiveViewConfig: Record<string, unknown>;
  Schema: IDatasetSchema | null;
  Events: readonly ShowcaseEventRecord[];
  CancelBeforeEvents: boolean;
  OnUpdateViewProperty: (propertyName: string, value: unknown) => void;
  OnUpdateUniversalSearch: (searchText: string) => void;
  OnUpdateUniversalSort: (field: string, direction: SortDirection) => void;
  OnUpsertFieldOverride: (fieldName: string, patch: Partial<Omit<IFieldDisplayOverride, 'fieldName'>>) => void;
  OnApplySmartDefaults: () => void;
  OnReplaceFullConfig: (nextConfig: IDisplayConfiguration) => void;
  OnToggleCancelBeforeEvents: (cancel: boolean) => void;
  OnClearEvents: () => void;
}

const CHART_VARIANT_PRESETS: ReadonlyArray<{
  Label: string;
  Patch: Record<string, unknown>;
}> = [
  { Label: 'Bar', Patch: { chartType: 'bar', orientation: 'vertical', stacked: false } },
  { Label: 'H-Bar', Patch: { chartType: 'bar', orientation: 'horizontal', stacked: false } },
  { Label: 'Stacked Bar', Patch: { chartType: 'bar', orientation: 'vertical', stacked: true } },
  { Label: 'Line', Patch: { chartType: 'line', stacked: false } },
  { Label: 'Area', Patch: { chartType: 'area', stacked: false } },
  { Label: 'Pie', Patch: { chartType: 'pie' } },
  { Label: 'Donut', Patch: { chartType: 'donut' } },
  { Label: 'Scatter', Patch: { chartType: 'scatter' } },
  { Label: 'Combo', Patch: { chartType: 'combo' } },
];

interface PropertyFieldEditorProps {
  Descriptor: ViewConfigPropertyDescriptor;
  Value: unknown;
  FieldNames: readonly string[];
  OnChange: (nextValue: unknown) => void;
}

function PropertyFieldEditor(props: PropertyFieldEditorProps) {
  const { Descriptor, Value, FieldNames, OnChange } = props;
  const inputId = `prop-${Descriptor.Name}`;

  if (Descriptor.Type === 'boolean') {
    return (
      <div className="showcase-prop-group">
        <label className="showcase-checkbox-label" htmlFor={inputId}>
          <input
            id={inputId}
            type="checkbox"
            checked={Boolean(Value)}
            onChange={(e) => OnChange(e.target.checked)}
          />
          <span>{Descriptor.Name}</span>
        </label>
        <p className="showcase-prop-desc">{Descriptor.Description}</p>
      </div>
    );
  }

  if (Descriptor.Type === 'string' && Descriptor.Enum && Descriptor.Enum.length > 0) {
    return (
      <div className="showcase-prop-group">
        <label className="showcase-label" htmlFor={inputId}>
          {Descriptor.Name}
        </label>
        <select
          id={inputId}
          className="showcase-select"
          value={typeof Value === 'string' ? Value : ''}
          onChange={(e) => OnChange(e.target.value || (Descriptor.Nullable ? null : ''))}
        >
          <option value="">(default)</option>
          {Descriptor.Enum.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
        <p className="showcase-prop-desc">{Descriptor.Description}</p>
      </div>
    );
  }

  if (Descriptor.Type === 'string' && Descriptor.IsFieldReference) {
    return (
      <div className="showcase-prop-group">
        <label className="showcase-label" htmlFor={inputId}>
          {Descriptor.Name}
        </label>
        <select
          id={inputId}
          className="showcase-select"
          value={typeof Value === 'string' ? Value : ''}
          onChange={(e) => OnChange(e.target.value || (Descriptor.Nullable ? null : ''))}
        >
          <option value="">(none)</option>
          {FieldNames.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <p className="showcase-prop-desc">{Descriptor.Description}</p>
      </div>
    );
  }

  if (Descriptor.Type === 'number') {
    return (
      <div className="showcase-prop-group">
        <label className="showcase-label" htmlFor={inputId}>
          {Descriptor.Name}
        </label>
        <input
          id={inputId}
          className="showcase-input"
          type="number"
          min={Descriptor.Min}
          max={Descriptor.Max}
          step={Descriptor.Integer ? 1 : 'any'}
          value={typeof Value === 'number' ? Value : ''}
          onChange={(e) => {
            const raw = e.target.value;
            OnChange(raw === '' ? (Descriptor.Nullable ? null : undefined) : Number(raw));
          }}
        />
        <p className="showcase-prop-desc">{Descriptor.Description}</p>
      </div>
    );
  }

  if (Descriptor.Type === 'string[]') {
    const joined = Array.isArray(Value) ? Value.join(', ') : '';
    return (
      <div className="showcase-prop-group">
        <label className="showcase-label" htmlFor={inputId}>
          {Descriptor.Name} (comma-separated)
        </label>
        <input
          id={inputId}
          className="showcase-input"
          type="text"
          value={joined}
          onChange={(e) => {
            const next = e.target.value
              .split(',')
              .map((part) => part.trim())
              .filter(Boolean);
            OnChange(next);
          }}
        />
        <p className="showcase-prop-desc">{Descriptor.Description}</p>
      </div>
    );
  }

  if (Descriptor.Type === 'string') {
    return (
      <div className="showcase-prop-group">
        <label className="showcase-label" htmlFor={inputId}>
          {Descriptor.Name}
        </label>
        <input
          id={inputId}
          className="showcase-input"
          type="text"
          value={typeof Value === 'string' ? Value : ''}
          onChange={(e) => OnChange(e.target.value || (Descriptor.Nullable ? null : ''))}
        />
        <p className="showcase-prop-desc">{Descriptor.Description}</p>
      </div>
    );
  }

  return null;
}

/**
 * Live Display Property Sheet editing canonical camelCase `IDisplayConfiguration`:
 * View Config (schema-driven), Universal Settings, raw JSON round-trip, and Event Log.
 */
interface PivotRulesEditorProps {
  ActiveViewConfig: Record<string, unknown>;
  OnUpdateViewProperty: (propertyName: string, value: unknown) => void;
}

function PivotConditionalRulesEditor(props: PivotRulesEditorProps) {
  const { ActiveViewConfig, OnUpdateViewProperty } = props;
  const columnRules: PivotColumnFormatRule[] = Array.isArray(ActiveViewConfig['columnRules'])
    ? (ActiveViewConfig['columnRules'] as PivotColumnFormatRule[])
    : [];
  const valueRanges: PivotValueRangeRule[] = Array.isArray(ActiveViewConfig['valueRanges'])
    ? (ActiveViewConfig['valueRanges'] as PivotValueRangeRule[])
    : [];

  const updateColumnRule = (idx: number, patch: Partial<PivotColumnFormatRule>) => {
    const next = columnRules.map((r, i) => (i === idx ? { ...r, ...patch } : r));
    OnUpdateViewProperty('columnRules', next);
  };

  const updateValueRange = (idx: number, patch: Partial<PivotValueRangeRule>) => {
    const next = valueRanges.map((r, i) => (i === idx ? { ...r, ...patch } : r));
    OnUpdateViewProperty('valueRanges', next);
  };

  return (
    <div className="showcase-prop-group" data-testid="showcase-pivot-cf-rules">
      <div className="showcase-header-actions">
        <span className="showcase-label">Per-Column Overrides ({columnRules.length})</span>
        <button
          type="button"
          className="showcase-btn showcase-btn-sm"
          onClick={() => OnUpdateViewProperty('columnRules', [...columnRules, { columnKey: '', tone: 'warning' }])}
          data-testid="showcase-add-pivot-col-rule"
        >
          + Column Rule
        </button>
      </div>
      {columnRules.map((rule, idx) => (
        <div key={`col-rule-${idx}`} className="showcase-prop-group" data-testid="showcase-pivot-col-rule">
          <div className="showcase-header-actions">
            <input
              type="text"
              className="showcase-input"
              placeholder="Column key (e.g. Gold)"
              aria-label="Column key"
              value={rule.columnKey ?? ''}
              onChange={(e) => updateColumnRule(idx, { columnKey: e.target.value.trim() || undefined })}
            />
            <button
              type="button"
              className="showcase-btn showcase-btn-sm"
              onClick={() => OnUpdateViewProperty('columnRules', columnRules.filter((_, i) => i !== idx))}
            >
              Remove
            </button>
          </div>
          <select
            className="showcase-select"
            aria-label="Column tone"
            value={rule.tone ?? 'brand'}
            onChange={(e) => updateColumnRule(idx, { tone: IsPivotSemanticTone(e.target.value) ? e.target.value : 'brand' })}
          >
            {PIVOT_SEMANTIC_TONE_OPTIONS.map((t) => (
              <option key={t.Value} value={t.Value}>{t.Label}</option>
            ))}
          </select>
          <select
            className="showcase-select"
            aria-label="Column scale override"
            value={rule.colorScale ?? ''}
            onChange={(e) => updateColumnRule(idx, { colorScale: IsPivotColorScalePreset(e.target.value) ? e.target.value : undefined })}
          >
            <option value="">(inherit colorScale)</option>
            {PIVOT_COLOR_SCALE_OPTIONS.map((sc) => (
              <option key={sc.Value} value={sc.Value}>{sc.Label}</option>
            ))}
          </select>
          <select
            className="showcase-select"
            aria-label="Column icon set override"
            value={rule.iconSet ?? ''}
            onChange={(e) => updateColumnRule(idx, { iconSet: IsPivotIconSetPreset(e.target.value) ? e.target.value : undefined })}
          >
            <option value="">(inherit iconSet)</option>
            {PIVOT_ICON_SET_OPTIONS.map((ic) => (
              <option key={ic.Value} value={ic.Value}>{ic.Label}</option>
            ))}
          </select>
        </div>
      ))}

      <div className="showcase-header-actions">
        <span className="showcase-label">Value Range Rules ({valueRanges.length})</span>
        <button
          type="button"
          className="showcase-btn showcase-btn-sm"
          onClick={() =>
            OnUpdateViewProperty('valueRanges', [
              ...valueRanges,
              CreateDefaultPivotValueRangeRule(valueRanges.length),
            ])
          }
          data-testid="showcase-add-pivot-range-rule"
        >
          + Range Rule
        </button>
      </div>
      {valueRanges.map((rule, idx) => (
        <div key={`range-rule-${idx}`} className="showcase-prop-group" data-testid="showcase-pivot-range-rule">
          <div className="showcase-header-actions">
            <input
              type="number"
              className="showcase-input"
              placeholder="Min"
              aria-label="Range min"
              value={rule.min ?? ''}
              onChange={(e) => updateValueRange(idx, { min: e.target.value === '' ? null : Number(e.target.value) })}
            />
            <input
              type="number"
              className="showcase-input"
              placeholder="Max"
              aria-label="Range max"
              value={rule.max ?? ''}
              onChange={(e) => updateValueRange(idx, { max: e.target.value === '' ? null : Number(e.target.value) })}
            />
            <button
              type="button"
              className="showcase-btn showcase-btn-sm"
              onClick={() => OnUpdateViewProperty('valueRanges', valueRanges.filter((_, i) => i !== idx))}
            >
              Remove
            </button>
          </div>
          <select
            className="showcase-select"
            aria-label="Range basis"
            value={rule.basis ?? 'value'}
            onChange={(e) => updateValueRange(idx, { basis: IsPivotRangeBasis(e.target.value) ? e.target.value : 'value' })}
          >
            <option value="value">Raw Value</option>
            <option value="percent">Percent (0-100%)</option>
          </select>
          <select
            className="showcase-select"
            aria-label="Range tone"
            value={rule.tone}
            onChange={(e) => updateValueRange(idx, { tone: IsPivotSemanticTone(e.target.value) ? e.target.value : 'brand' })}
          >
            {PIVOT_SEMANTIC_TONE_OPTIONS.map((t) => (
              <option key={t.Value} value={t.Value}>{t.Label}</option>
            ))}
          </select>
          <select
            className="showcase-select"
            aria-label="Range icon"
            value={rule.icon ?? ''}
            onChange={(e) => updateValueRange(idx, { icon: e.target.value || undefined })}
          >
            {PIVOT_PRESET_ICONS.map((ic) => (
              <option key={ic.Value} value={ic.Value}>{ic.Label}</option>
            ))}
          </select>
          <select
            className="showcase-select"
            aria-label="Range applyTo"
            value={rule.applyTo ?? 'both'}
            onChange={(e) => updateValueRange(idx, { applyTo: IsPivotFormatApplyTo(e.target.value) ? e.target.value : 'both' })}
          >
            <option value="both">Both (Cell & Bar)</option>
            <option value="cell">Cell Heatmap Only</option>
            <option value="bar">Data Bar Only</option>
          </select>
        </div>
      ))}
    </div>
  );
}

export function PropertySheet(props: PropertySheetProps) {
  const {
    ActiveViewType,
    DisplayConfig,
    ActiveViewConfig,
    Schema,
    Events,
    CancelBeforeEvents,
    OnUpdateViewProperty,
    OnUpdateUniversalSearch,
    OnUpdateUniversalSort,
    OnUpsertFieldOverride,
    OnApplySmartDefaults,
    OnReplaceFullConfig,
    OnToggleCancelBeforeEvents,
    OnClearEvents,
  } = props;

  const [tab, setTab] = useState<PropertySheetTab>('view');
  const [jsonDraft, setJsonDraft] = useState('');
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [copiedNotice, setCopiedNotice] = useState(false);

  const schemaDescriptor = VIEW_TYPE_CONFIG_SCHEMAS[ActiveViewType];
  const fieldNames = (Schema?.Fields ?? []).map((f) => f.Name);
  const currentSort = DisplayConfig.universalSettings?.sort?.[0];
  const selfRefFields = DetectSelfReferencingFields(Schema);
  const gridMasterDetail = (ActiveViewConfig['masterDetail'] as GridMasterDetailSlotConfig | undefined) ?? {
    enabled: true,
  };
  const gridDetailPanels: readonly GridDetailPanelConfig[] = gridMasterDetail.panels ?? [];

  const updateMasterDetail = (patch: Partial<GridMasterDetailSlotConfig>) => {
    OnUpdateViewProperty('masterDetail', {
      ...gridMasterDetail,
      ...patch,
    });
  };

  useEffect(() => {
    if (tab === 'json') {
      setJsonDraft(JSON.stringify(DisplayConfig, null, 2));
      setJsonError(null);
    }
  }, [tab, DisplayConfig]);

  const handleApplyJson = () => {
    const result = ParseDisplayConfigurationJson(jsonDraft);
    if (result.Error || !result.Config) {
      setJsonError(result.Error ?? 'Invalid configuration JSON.');
      return;
    }
    setJsonError(null);
    OnReplaceFullConfig(result.Config);
  };

  const handleCopyJson = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(DisplayConfig, null, 2));
      setCopiedNotice(true);
      setTimeout(() => setCopiedNotice(false), 1800);
    } catch {
      setCopiedNotice(false);
    }
  };

  return (
    <aside
      id="showcase-property-sheet"
      className="showcase-sheet"
      aria-label="Display property sheet"
      data-testid="property-sheet"
    >
      <div className="showcase-sheet-header">
        <h2 className="showcase-sheet-title">Display Property Sheet</h2>
        <button
          type="button"
          className="showcase-btn showcase-btn-sm"
          disabled={!Schema}
          onClick={OnApplySmartDefaults}
          data-testid="apply-smart-defaults-btn"
        >
          Smart Defaults
        </button>
      </div>

      <div className="showcase-sheet-tabs" role="tablist" aria-label="Property sheet sections">
        {(
          [
            ['view', ActiveViewType],
            ['universal', 'Universal'],
            ['json', 'JSON'],
            ['events', `Events (${Events.length})`],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className="showcase-sheet-tab"
            onClick={() => setTab(id)}
            data-testid={`sheet-tab-${id}`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="showcase-sheet-body">
        {tab === 'view' ? (
          <>
            {ActiveViewType === 'Grid' ? (
              <div className="showcase-prop-group" data-testid="showcase-master-detail-section">
                <span className="showcase-label">Row Expansion (Master-Detail)</span>
                <label className="showcase-checkbox-label">
                  <input
                    type="checkbox"
                    checked={gridMasterDetail.enabled !== false}
                    onChange={(e) => updateMasterDetail({ enabled: e.target.checked })}
                  />
                  <span>Enable Expandable Rows</span>
                </label>
                <div className="showcase-header-actions">
                  <button
                    type="button"
                    className="showcase-btn showcase-btn-sm"
                    onClick={() =>
                      updateMasterDetail({
                        enabled: true,
                        panels: [
                          ...gridDetailPanels,
                          { id: `overview-${Date.now()}`, type: 'record-overview', title: 'Record Overview', columns: 3 },
                        ],
                      })
                    }
                  >
                    + Record Overview
                  </button>
                  {selfRefFields.map((match) => (
                    <button
                      key={match.FieldName}
                      type="button"
                      className="showcase-btn showcase-btn-sm"
                      onClick={() =>
                        updateMasterDetail({
                          enabled: true,
                          panels: [
                            ...gridDetailPanels.filter((p) => p.type !== 'self-hierarchy' || p.parentKeyField !== match.FieldName),
                            {
                              id: `self-${match.FieldName.toLowerCase()}`,
                              type: 'self-hierarchy',
                              title: `Child Rows (${match.FieldName})`,
                              parentKeyField: match.FieldName,
                            },
                          ],
                        })
                      }
                    >
                      + Recursive Tree ({match.FieldName})
                    </button>
                  ))}
                </div>
                <div className="showcase-prop-row">
                  <select
                    className="showcase-select"
                    aria-label="Detail panel layout"
                    value={ResolveEffectiveDetailLayout(gridMasterDetail)}
                    onChange={(e) => updateMasterDetail({ layout: e.target.value === 'tabbed' ? 'tabbed' : 'stacked' })}
                  >
                    <option value="stacked">Stacked Layout</option>
                    <option value="tabbed">Tabbed Layout</option>
                  </select>
                  <input
                    type="number"
                    className="showcase-input"
                    aria-label="Max nesting depth"
                    min={1}
                    max={MAX_MASTER_DETAIL_DEPTH_LIMIT}
                    value={ClampMasterDetailMaxDepth(gridMasterDetail.maxDepth ?? DEFAULT_MASTER_DETAIL_MAX_DEPTH)}
                    onChange={(e) => updateMasterDetail({ maxDepth: ClampMasterDetailMaxDepth(Number(e.target.value)) })}
                  />
                </div>
              </div>
            ) : null}

            {ActiveViewType === 'Chart' ? (
              <div className="showcase-prop-group">
                <span className="showcase-label">9 Chart Variants</span>
                <div className="showcase-header-actions">
                  {CHART_VARIANT_PRESETS.map((preset) => (
                    <button
                      key={preset.Label}
                      type="button"
                      className="showcase-btn showcase-btn-sm"
                      onClick={() => {
                        for (const [k, v] of Object.entries(preset.Patch)) {
                          OnUpdateViewProperty(k, v);
                        }
                      }}
                    >
                      {preset.Label}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {schemaDescriptor.Properties
              .filter((p) => ['string', 'boolean', 'number', 'string[]'].includes(p.Type))
              .map((prop) => (
                <PropertyFieldEditor
                  key={`${ActiveViewType}-${prop.Name}`}
                  Descriptor={prop}
                  Value={ActiveViewConfig[prop.Name]}
                  FieldNames={fieldNames}
                  OnChange={(nextValue) => {
                    OnUpdateViewProperty(prop.Name, nextValue);
                    if (ActiveViewType === 'Pivot' && prop.Name === 'colorScale') {
                      OnUpdateViewProperty('colorByColumn', nextValue === 'distinct-columns');
                    } else if (ActiveViewType === 'Pivot' && prop.Name === 'colorByColumn') {
                      OnUpdateViewProperty('colorScale', nextValue ? 'distinct-columns' : 'brand');
                    }
                  }}
                />
              ))}
            {ActiveViewType === 'Pivot' ? (
              <PivotConditionalRulesEditor
                ActiveViewConfig={ActiveViewConfig}
                OnUpdateViewProperty={OnUpdateViewProperty}
              />
            ) : null}
          </>
        ) : null}

        {tab === 'universal' ? (
          <>
            <div className="showcase-prop-group">
              <label className="showcase-label" htmlFor="universal-search-input">
                searchText
              </label>
              <input
                id="universal-search-input"
                className="showcase-input"
                type="search"
                value={DisplayConfig.universalSettings?.searchText ?? ''}
                onChange={(e) => OnUpdateUniversalSearch(e.target.value)}
                placeholder="Filter rows across every modality..."
                data-testid="universal-search-input"
              />
              <p className="showcase-prop-desc">
                Persisted in universalSettings.searchText and preserved across all 13 view switches.
              </p>
            </div>

            <div className="showcase-prop-group">
              <label className="showcase-label" htmlFor="universal-sort-field">
                sort[0].field
              </label>
              <select
                id="universal-sort-field"
                className="showcase-select"
                value={currentSort?.field ?? ''}
                onChange={(e) => OnUpdateUniversalSort(e.target.value, currentSort?.direction ?? 'asc')}
                data-testid="universal-sort-field"
              >
                <option value="">(unsorted)</option>
                {fieldNames.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
              <label className="showcase-label" htmlFor="universal-sort-dir">
                sort[0].direction
              </label>
              <select
                id="universal-sort-dir"
                className="showcase-select"
                value={currentSort?.direction ?? ''}
                onChange={(e) => {
                  const val = e.target.value;
                  const dir: SortDirection = val === 'asc' || val === 'desc' ? val : null;
                  OnUpdateUniversalSort(currentSort?.field ?? '', dir);
                }}
              >
                <option value="">none</option>
                <option value="asc">asc</option>
                <option value="desc">desc</option>
              </select>
            </div>

            <div className="showcase-prop-group">
              <span className="showcase-label">fieldOverrides</span>
              {!Schema ? (
                <p className="showcase-prop-desc">Load a live Entity or Query to customize field overrides.</p>
              ) : (
                Schema.Fields.map((field) => {
                  const override = DisplayConfig.universalSettings?.fieldOverrides?.find(
                    (entry) => entry.fieldName === field.Name,
                  );
                  return (
                    <div key={field.Name} className="showcase-prop-row">
                      <label className="showcase-checkbox-label">
                        <input
                          type="checkbox"
                          checked={!override?.hidden}
                          onChange={(e) => OnUpsertFieldOverride(field.Name, { hidden: !e.target.checked })}
                        />
                        <span>{field.Name}</span>
                      </label>
                      <select
                        aria-label={`Format override for ${field.Name}`}
                        className="showcase-select"
                        style={{ width: 112 }}
                        value={override?.format?.kind ?? ''}
                        onChange={(e) => {
                          const kind = e.target.value;
                          OnUpsertFieldOverride(field.Name, {
                            format: kind
                              ? { kind: kind as NonNullable<IFieldDisplayOverride['format']>['kind'] }
                              : undefined,
                          });
                        }}
                      >
                        <option value="">auto</option>
                        <option value="currency">currency</option>
                        <option value="percent">percent</option>
                        <option value="decimal">decimal</option>
                        <option value="integer">integer</option>
                        <option value="date">date</option>
                        <option value="datetime">datetime</option>
                      </select>
                    </div>
                  );
                })
              )}
            </div>
          </>
        ) : null}

        {tab === 'json' ? (
          <div className="showcase-prop-group">
            <span className="showcase-label">Canonical camelCase IDisplayConfiguration</span>
            <p className="showcase-prop-desc">
              Exact shape persisted in MJ: User Views.DisplayState and MJ: Queries.DisplayState.
            </p>
            <textarea
              className="showcase-textarea"
              rows={22}
              value={jsonDraft}
              onChange={(e) => setJsonDraft(e.target.value)}
              aria-label="IDisplayConfiguration JSON"
              data-testid="config-json-textarea"
            />
            {jsonError ? (
              <p className="showcase-prop-desc" role="alert">
                Invalid JSON: {jsonError}
              </p>
            ) : null}
            <div className="showcase-header-actions">
              <button
                type="button"
                className="showcase-btn"
                data-variant="primary"
                onClick={handleApplyJson}
                data-testid="apply-json-btn"
              >
                Apply JSON
              </button>
              <button
                type="button"
                className="showcase-btn"
                onClick={() => void handleCopyJson()}
              >
                {copiedNotice ? 'Copied!' : 'Copy'}
              </button>
            </div>
          </div>
        ) : null}

        {tab === 'events' ? (
          <>
            <div className="showcase-prop-group">
              <label className="showcase-checkbox-label">
                <input
                  type="checkbox"
                  checked={CancelBeforeEvents}
                  onChange={(e) => OnToggleCancelBeforeEvents(e.target.checked)}
                  data-testid="cancel-before-events-toggle"
                />
                <span>Cancel all Before* events (args.Cancel = true)</span>
              </label>
              <div className="showcase-prop-row">
                <p className="showcase-prop-desc">
                  Demonstrates synchronous L0 MJCancellableEventArgs containment.
                </p>
                <button
                  type="button"
                  className="showcase-btn showcase-btn-sm"
                  onClick={OnClearEvents}
                >
                  Clear
                </button>
              </div>
            </div>
            {Events.length === 0 ? (
              <p className="showcase-prop-desc">Interact with the active widget to inspect fired events.</p>
            ) : (
              Events.map((event) => (
                <div
                  key={event.ID}
                  className="showcase-event-entry"
                  data-canceled={event.Canceled ? 'true' : 'false'}
                >
                  <span className="showcase-event-name">
                    {event.Widget}.{event.EventName}
                  </span>
                  <span>{event.Detail}</span>
                  <span className="showcase-event-meta">
                    {event.Timestamp} · {event.Cancelable ? (event.Canceled ? 'CANCELED' : 'cancelable') : 'notification'}
                  </span>
                </div>
              ))
            )}
          </>
        ) : null}
      </div>
    </aside>
  );
}
