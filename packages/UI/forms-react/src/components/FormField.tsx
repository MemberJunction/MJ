import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import {
  FormatDateInputValue,
  IsSafeCssColor,
  type FormFieldSchema,
} from '@memberjunction/forms-core';
import type { MJFormController } from '@memberjunction/entity-forms-core';
import { UseMJFieldController } from '../hooks/use-mj-form-controller.js';

const BLUR_CLOSE_DELAY_MS = 150; // Allows option mousedown click to register before closing dropdown

export interface FormFieldProps {
  Controller: MJFormController;
  FieldName: string;
  OnNavigate?: (entityName: string, recordId: string) => void;
}

/**
 * L1R/L2R React field renderer supporting all 16 canonical `FormEditorKind`s,
 * read vs edit mode transitions, Field-Level Security, dirty dot, inline validation,
 * and debounced Foreign-Key autocomplete.
 */
export function FormField(props: FormFieldProps) {
  const { Controller, FieldName, OnNavigate } = props;
  const { FieldController, Descriptor, LookupState } = UseMJFieldController(Controller, FieldName);
  const inputId = useId();
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [fkInputText, setFkInputText] = useState<string | null>(null);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const blurTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (blurTimerRef.current) {
        clearTimeout(blurTimerRef.current);
      }
    };
  }, []);

  const fkRecordId =
    Descriptor && Descriptor.Field.EditorKind === 'fk-autocomplete' && !Descriptor.IsEmpty
      ? String(Descriptor.RawValue)
      : '';
  const fkNeedsResolution =
    Boolean(fkRecordId) &&
    Descriptor?.FormattedValue === fkRecordId &&
    Boolean(Descriptor?.Field.RelatedEntityName);

  useEffect(() => {
    if (fkNeedsResolution && fkRecordId) {
      void FieldController.ResolveForeignKeyDisplayName(fkRecordId);
    }
  }, [FieldController, fkNeedsResolution, fkRecordId]);

  if (!Descriptor || !Descriptor.CanRead || Descriptor.Field.Hidden) {
    return null;
  }

  const { Field, RawValue, FormattedValue, EffectiveReadOnly, IsDirty, IsEmpty, Errors, LinkHref, ForeignKeyTarget } =
    Descriptor;
  const hasError = Errors.length > 0;
  const errorId = `${inputId}-error`;

  const handleNavigateFk = () => {
    if (!ForeignKeyTarget) return;
    const allowed = Controller.Navigate(ForeignKeyTarget.EntityName, ForeignKeyTarget.RecordId);
    if (allowed) {
      OnNavigate?.(ForeignKeyTarget.EntityName, ForeignKeyTarget.RecordId);
    }
  };

  const handleFkKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (!dropdownOpen) {
      if (event.key === 'ArrowDown') {
        setDropdownOpen(true);
        void FieldController.SearchForeignKey(fkInputText ?? '');
      }
      return;
    }
    if (event.key === 'Escape') {
      event.stopPropagation();
      setDropdownOpen(false);
      setFkInputText(null);
      setHighlightedIndex(-1);
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setHighlightedIndex((prev) =>
        LookupState.Options.length > 0 ? Math.min(prev + 1, LookupState.Options.length - 1) : -1,
      );
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setHighlightedIndex((prev) => Math.max(prev - 1, 0));
      return;
    }
    if (event.key === 'Enter' && highlightedIndex >= 0) {
      const selected = LookupState.Options[highlightedIndex];
      if (selected) {
        event.preventDefault();
        FieldController.SetValue(selected.RecordId, selected.DisplayText);
        setFkInputText(null);
        setDropdownOpen(false);
        setHighlightedIndex(-1);
      }
    }
  };

  const renderReadValue = () => {
    if (IsEmpty) {
      return <span className="mj-form-field-value mj-form-field-value-empty">—</span>;
    }
    if (ForeignKeyTarget) {
      return (
        <div className="mj-form-field-value">
          <button
            type="button"
            className="mj-form-fk-link"
            onClick={handleNavigateFk}
            data-testid={`fk-link-${Field.Name}`}
          >
            <span>{ForeignKeyTarget.DisplayText}</span>
          </button>
        </div>
      );
    }
    if (Field.EditorKind === 'color') {
      const safeColor = IsSafeCssColor(RawValue) ? String(RawValue).trim() : undefined;
      return (
        <div className="mj-form-field-value mj-form-color-swatch">
          {safeColor && <span className="mj-form-color-chip" style={{ backgroundColor: safeColor }} />}
          <span>{FormattedValue}</span>
        </div>
      );
    }
    if (LinkHref) {
      return (
        <div className="mj-form-field-value">
          <a
            href={LinkHref}
            target={Field.LinkType === 'url' ? '_blank' : undefined}
            rel={Field.LinkType === 'url' ? 'noopener noreferrer' : undefined}
            className="mj-form-fk-link"
          >
            {FormattedValue}
          </a>
        </div>
      );
    }
    if (Field.EditorKind === 'code' || Field.EditorKind === 'html' || Field.EditorKind === 'markdown') {
      return <pre className="mj-form-field-value mj-form-field-code">{FormattedValue}</pre>;
    }
    return <div className="mj-form-field-value">{FormattedValue}</div>;
  };

  const renderEditControl = (field: FormFieldSchema) => {
    if (field.EditorKind === 'checkbox') {
      return (
        <label className="mj-form-checkbox-row" htmlFor={inputId}>
          <input
            id={inputId}
            type="checkbox"
            checked={Boolean(RawValue)}
            aria-invalid={hasError || undefined}
            aria-describedby={hasError ? errorId : undefined}
            onChange={(e) => FieldController.SetValue(e.target.checked)}
          />
          <span>{Boolean(RawValue) ? 'Yes' : 'No'}</span>
        </label>
      );
    }

    if (field.EditorKind === 'dropdown' && field.Options && field.Options.length > 0) {
      return (
        <select
          id={inputId}
          className="mj-form-field-select"
          value={RawValue === null || RawValue === undefined ? '' : String(RawValue)}
          aria-invalid={hasError || undefined}
          aria-describedby={hasError ? errorId : undefined}
          onChange={(e) => FieldController.SetValue(e.target.value === '' ? null : e.target.value)}
        >
          {!field.Required && <option value="">— Select —</option>}
          {field.Options.map((opt) => (
            <option key={opt.Value} value={opt.Value}>
              {opt.Label}
            </option>
          ))}
        </select>
      );
    }

    if (field.EditorKind === 'fk-autocomplete') {
      const displayInput = fkInputText !== null ? fkInputText : FormattedValue;
      return (
        <div className="mj-form-fk-picker">
          <input
            id={inputId}
            type="text"
            role="combobox"
            aria-expanded={dropdownOpen}
            aria-autocomplete="list"
            aria-invalid={hasError || undefined}
            aria-describedby={hasError ? errorId : undefined}
            className="mj-form-field-input"
            placeholder={`Search ${field.RelatedEntityName ?? field.DisplayName}…`}
            value={displayInput}
            onFocus={() => {
              if (blurTimerRef.current) {
                clearTimeout(blurTimerRef.current);
                blurTimerRef.current = null;
              }
              setDropdownOpen(true);
              if (LookupState.Options.length === 0) {
                void FieldController.SearchForeignKey(fkInputText ?? '');
              }
            }}
            onBlur={() => {
              blurTimerRef.current = setTimeout(() => {
                setDropdownOpen(false);
                setFkInputText(null);
                setHighlightedIndex(-1);
                blurTimerRef.current = null;
              }, BLUR_CLOSE_DELAY_MS);
            }}
            onKeyDown={handleFkKeyDown}
            onChange={(e) => {
              const nextQuery = e.target.value;
              setFkInputText(nextQuery);
              setDropdownOpen(true);
              setHighlightedIndex(-1);
              if (nextQuery.trim().length === 0) {
                FieldController.SetValue(null);
              }
              FieldController.ScheduleForeignKeySearch(nextQuery);
            }}
          />
          {dropdownOpen && (
            <div className="mj-form-fk-dropdown" role="listbox" aria-label={`${field.DisplayName} options`}>
              {LookupState.IsSearching && (
                <div className="mj-form-fk-option">Searching…</div>
              )}
              {!LookupState.IsSearching && LookupState.Error && (
                <div className="mj-form-field-error">{LookupState.Error}</div>
              )}
              {!LookupState.IsSearching && !LookupState.Error && LookupState.Options.length === 0 && (
                <div className="mj-form-fk-option">No matching records</div>
              )}
              {LookupState.Options.map((option, idx) => (
                <button
                  key={option.RecordId}
                  type="button"
                  role="option"
                  aria-selected={idx === highlightedIndex}
                  className="mj-form-fk-option"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    FieldController.SetValue(option.RecordId, option.DisplayText);
                    setFkInputText(null);
                    setDropdownOpen(false);
                    setHighlightedIndex(-1);
                  }}
                >
                  <span>{option.DisplayText}</span>
                  {option.Subtitle && <span className="mj-form-fk-option-sub">{option.Subtitle}</span>}
                </button>
              ))}
            </div>
          )}
        </div>
      );
    }

    if (
      field.EditorKind === 'textarea' ||
      field.EditorKind === 'code' ||
      field.EditorKind === 'html' ||
      field.EditorKind === 'markdown'
    ) {
      const isCodeLike = field.EditorKind !== 'textarea';
      return (
        <textarea
          id={inputId}
          className={`mj-form-field-textarea${isCodeLike ? ' mj-form-field-code' : ''}`}
          value={RawValue === null || RawValue === undefined ? '' : String(RawValue)}
          maxLength={field.MaxLength}
          placeholder={field.Placeholder}
          aria-invalid={hasError || undefined}
          aria-describedby={hasError ? errorId : undefined}
          onChange={(e) => FieldController.SetValue(e.target.value)}
        />
      );
    }

    if (field.EditorKind === 'date' || field.EditorKind === 'datetime') {
      return (
        <input
          id={inputId}
          type={field.EditorKind === 'date' ? 'date' : 'datetime-local'}
          className="mj-form-field-input"
          value={FormatDateInputValue(RawValue, field.EditorKind)}
          aria-invalid={hasError || undefined}
          aria-describedby={hasError ? errorId : undefined}
          onChange={(e) => FieldController.SetValue(e.target.value)}
        />
      );
    }

    if (field.EditorKind === 'number' || field.EditorKind === 'currency') {
      return (
        <input
          id={inputId}
          type="number"
          step={field.DecimalPlaces !== undefined && field.DecimalPlaces > 0 ? 'any' : '1'}
          className="mj-form-field-input"
          value={RawValue === null || RawValue === undefined ? '' : String(RawValue)}
          min={field.MinValue}
          max={field.MaxValue}
          aria-invalid={hasError || undefined}
          aria-describedby={hasError ? errorId : undefined}
          onChange={(e) => FieldController.SetValue(e.target.value)}
        />
      );
    }

    if (field.EditorKind === 'color') {
      const safeHex = typeof RawValue === 'string' && /^#[0-9a-fA-F]{6}$/.test(RawValue.trim()) ? RawValue.trim() : '';
      return (
        <div className="mj-form-color-swatch">
          <input
            id={inputId}
            type="color"
            value={safeHex}
            onChange={(e) => FieldController.SetValue(e.target.value)}
          />
          <input
            type="text"
            className="mj-form-field-input"
            value={RawValue === null || RawValue === undefined ? '' : String(RawValue)}
            onChange={(e) => FieldController.SetValue(e.target.value)}
          />
        </div>
      );
    }

    return (
      <input
        id={inputId}
        type={field.LinkType === 'email' ? 'email' : field.LinkType === 'url' ? 'url' : 'text'}
        className="mj-form-field-input"
        value={RawValue === null || RawValue === undefined ? '' : String(RawValue)}
        maxLength={field.MaxLength}
        placeholder={field.Placeholder}
        aria-invalid={hasError || undefined}
        aria-describedby={hasError ? errorId : undefined}
        onChange={(e) => FieldController.SetValue(e.target.value)}
      />
    );
  };

  return (
    <div
      className="mj-form-field"
      data-mj-ui-layer="L1R"
      data-mj-ui-name="FormField"
      data-field-name={Field.Name}
      data-span={Field.ColumnSpan}
      data-invalid={hasError ? 'true' : 'false'}
    >
      <div className="mj-form-field-label-row">
        <label className="mj-form-field-label" htmlFor={EffectiveReadOnly ? undefined : inputId}>
          {Field.DisplayName}
        </label>
        {Field.Required && !EffectiveReadOnly && (
          <span className="mj-form-field-required" aria-hidden="true">*</span>
        )}
        {IsDirty && (
          <span className="mj-form-field-dirty-dot" title="Modified" aria-label="Modified" />
        )}
      </div>
      {EffectiveReadOnly ? renderReadValue() : renderEditControl(Field)}
      {Field.Description && !hasError && (
        <span className="mj-form-field-help">{Field.Description}</span>
      )}
      {hasError && (
        <div id={errorId} className="mj-form-field-error" role="alert">
          {Errors.map((err) => err.Message).join('; ')}
        </div>
      )}
    </div>
  );
}
