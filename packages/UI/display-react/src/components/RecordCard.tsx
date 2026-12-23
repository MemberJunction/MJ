/**
 * Pure L1R `RecordCard` widget powered by `CardTemplateEngine` & `FieldFormatterEngine`.
 */

import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import {
  CardTemplateEngine,
  FieldFormatterEngine,
  type CardTemplate,
  type DisplayRecord,
  type IDatasetSchema,
} from '@memberjunction/display-core';
import { ReadFieldText, ReadFieldValue } from '../core/record-utils.js';

/** Props for the standalone `RecordCard` component. */
export interface RecordCardProps {
  Record: DisplayRecord;
  RecordKey: string;
  Schema?: IDatasetSchema | null;
  Template?: CardTemplate | null;
  Selected?: boolean;
  ShowQuickActions?: boolean;
  ClassName?: string;
  Style?: CSSProperties;
  AriaLabel?: string;
  RenderCardBody?: (record: DisplayRecord, template: CardTemplate | null) => ReactNode;
  RenderCardActions?: (record: DisplayRecord, recordKey: string) => ReactNode;
  OnActivate?: (record: DisplayRecord, recordKey: string) => void;
  OnToggleSelect?: (record: DisplayRecord, recordKey: string) => void;
}

/** Accessible, theme-safe record card powered by L0 `CardTemplateEngine`. */
export function RecordCard(props: RecordCardProps) {
  const {
    Record,
    RecordKey,
    Schema,
    Template,
    Selected = false,
    ShowQuickActions = true,
    ClassName,
    Style,
    AriaLabel,
    RenderCardBody,
    RenderCardActions,
    OnActivate,
    OnToggleSelect,
  } = props;

  const resolvedTemplate = Template ?? CardTemplateEngine.GenerateTemplate(Schema);
  const title = CardTemplateEngine.GetCombinedTitle(Record, resolvedTemplate) || RecordKey;
  const initials = CardTemplateEngine.GetInitials(title);
  const avatarBg = CardTemplateEngine.ComputeRecordColor(RecordKey);
  const subtitle = resolvedTemplate?.SubtitleField ? ReadFieldText(Record, resolvedTemplate.SubtitleField) : '';
  const description = resolvedTemplate?.DescriptionField ? ReadFieldText(Record, resolvedTemplate.DescriptionField) : '';
  const badge = resolvedTemplate?.BadgeField ? ReadFieldText(Record, resolvedTemplate.BadgeField) : '';

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      OnActivate?.(Record, RecordKey);
    } else if (event.key === ' ') {
      event.preventDefault();
      if (OnToggleSelect) OnToggleSelect(Record, RecordKey);
      else OnActivate?.(Record, RecordKey);
    }
  };

  return (
    <article
      className={`mj-record-card${Selected ? ' mj-record-card--selected' : ''}${ClassName ? ` ${ClassName}` : ''}`}
      style={Style}
      role="button"
      tabIndex={0}
      aria-label={AriaLabel ?? title}
      aria-pressed={Selected}
      onClick={() => OnActivate?.(Record, RecordKey)}
      onKeyDown={handleKeyDown}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
          <span
            className="mj-record-card-avatar"
            style={{
              background: `color-mix(in srgb, ${avatarBg} 22%, var(--mj-bg-surface))`,
              border: `1px solid color-mix(in srgb, ${avatarBg} 45%, transparent)`,
            }}
            aria-hidden="true"
          >
            {initials}
          </span>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {title}
            </div>
            {subtitle && (
              <div style={{ fontSize: '0.75rem', color: 'var(--mj-display-text-muted)' }}>{subtitle}</div>
            )}
          </div>
        </div>
        {badge && <span className="mj-display-badge">{badge}</span>}
      </div>

      {RenderCardBody ? (
        RenderCardBody(Record, resolvedTemplate)
      ) : (
        <>
          {description && (
            <p style={{ margin: 0, fontSize: '0.8125rem', color: 'var(--mj-display-text-muted)' }}>{description}</p>
          )}
          {resolvedTemplate && resolvedTemplate.DisplayFields.length > 0 && (
            <dl style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '4px 10px', margin: 0, fontSize: '0.75rem' }}>
              {resolvedTemplate.DisplayFields.map((field) => {
                const rawVal = ReadFieldValue(Record, field.Name);
                const formatted = FieldFormatterEngine.FormatDisplayValue(rawVal, {
                  Name: field.Name,
                  DataType: field.Type === 'number' ? 'number' : field.Type === 'boolean' ? 'boolean' : field.Type === 'date' ? 'date' : 'string',
                });
                return (
                  <div key={field.Name} style={{ display: 'contents' }}>
                    <dt style={{ color: 'var(--mj-display-text-muted)' }}>{field.Label}</dt>
                    <dd style={{ margin: 0, textAlign: 'right', fontWeight: 500 }}>{formatted}</dd>
                  </div>
                );
              })}
            </dl>
          )}
        </>
      )}

      {(OnToggleSelect || (ShowQuickActions && RenderCardActions)) && (
        <div
          style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}
          onClick={(e) => e.stopPropagation()}
        >
          {OnToggleSelect ? (
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.75rem' }}>
              <input
                type="checkbox"
                checked={Selected}
                aria-label={`Select ${title}`}
                onChange={() => OnToggleSelect(Record, RecordKey)}
              />
              Select
            </label>
          ) : (
            <span />
          )}
          {ShowQuickActions && RenderCardActions?.(Record, RecordKey)}
        </div>
      )}
    </article>
  );
}
